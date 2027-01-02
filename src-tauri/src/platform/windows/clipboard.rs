//! Windows panosuna yazma ve panodan metin okuma.
//!
//! ## Pano neden kendi penceremizle açılıyor
//!
//! `OpenClipboard(NULL)` panoyu KİLİTLEMİYOR. Pano penceresiz açılmışken penceresiz açan
//! ikinci biri de başarılı oluyor (aynı süreçteki başka bir thread de, başka bir program
//! da) ve pano ilk açanın elinden gidiyor; ilk açanın `SetClipboardData`'sı bundan sonra
//! 1418 ile düşüyor ("Thread does not have a clipboard open"). arboard hep penceresiz
//! açıyor ve üstüne, pano AÇIKKEN resmi PNG'ye kodluyor. Kaydırmalı yakalamanın
//! "Kopyala"sı bu yüzden hata veriyordu: 704×16360'lık bir resmin kodlanması saniyeye
//! yaklaşıyor, saniyede bir bakan kendi izleyicimiz (`clipboard::watcher`) de tam o
//! arada panoyu açıp elimizden alıyordu. Küçük ekran alıntılarında aynı aralık birkaç
//! milisaniye olduğu için hata görünmüyordu.
//!
//! Buradaki üç kural:
//! 1. Pano her zaman bir pencereyle açılır. O zaman ikinci açan ERROR_ACCESS_DENIED alır
//!    ve bekler; biz de başkasının panosunu elinden almayız.
//! 2. Veri pano açılmadan ÖNCE hazırlanır; pano yalnız bellek devredilirken açık durur.
//! 3. Pano o an başkasındaysa beklenir. arboard 25 ms'de vazgeçiyordu; uzak masaüstü ve
//!    Office panoyu bundan uzun tutabiliyor.

use std::time::{Duration, Instant};

use windows::core::{w, PCWSTR, PWSTR};
use windows::Win32::Foundation::{CloseHandle, GlobalFree, HANDLE, HGLOBAL, HWND};
use windows::Win32::Graphics::Gdi::{BITMAPV5HEADER, BI_BITFIELDS, LCS_GM_IMAGES};
use windows::Win32::System::DataExchange::{
    CloseClipboard, EmptyClipboard, GetClipboardData, GetOpenClipboardWindow,
    IsClipboardFormatAvailable, OpenClipboard, RegisterClipboardFormatW, SetClipboardData,
};
use windows::Win32::System::Memory::{GlobalAlloc, GlobalLock, GlobalSize, GlobalUnlock, GHND};
use windows::Win32::System::Threading::{
    OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION,
};
use windows::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DestroyWindow, GetWindowThreadProcessId, HWND_MESSAGE, WINDOW_EX_STYLE,
    WINDOW_STYLE,
};

const CF_UNICODETEXT: u32 = 13;
const CF_DIBV5: u32 = 17;
/// "sRGB" — `bV5CSType`. `windows` crate'inde sabiti yok.
const LCS_SRGB: u32 = 0x7352_4742;

/// Yazarken: kullanıcı "Kopyala" dedi, bir saniye beklemek hata göstermekten iyidir.
const WRITE_PATIENCE: Duration = Duration::from_millis(1500);
/// Okurken: izleyici ana thread'de okuyor ve bir saniye sonra zaten yeniden bakacak.
const READ_PATIENCE: Duration = Duration::from_millis(25);
const RETRY_INTERVAL: Duration = Duration::from_millis(5);

/// Panoyu kullanan başka biri var; içerik OKUNAMADI. "Panoda metin yok" demek değildir.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Busy;

/// Açık pano. Bırakılınca kapanır.
struct Open {
    /// Yalnız bu işlem boyunca yaşayan, mesaj kuyruğundan ibaret pencere. Kalıcı bir sahip
    /// pencere olmaz: pano sonradan boşaltılırken Windows sahibine `WM_DESTROYCLIPBOARD`
    /// GÖNDERİP cevap bekliyor ve mesaj pompalamayan bir worker thread'in penceresi
    /// panoyu boşaltan programı kilitlerdi.
    hwnd: HWND,
}

impl Open {
    fn new(patience: Duration) -> Result<Self, String> {
        let hwnd = unsafe {
            CreateWindowExW(
                WINDOW_EX_STYLE(0),
                w!("STATIC"),
                PCWSTR::null(),
                WINDOW_STYLE(0),
                0,
                0,
                0,
                0,
                Some(HWND_MESSAGE),
                None,
                None,
                None,
            )
        }
        .map_err(|e| format!("pano penceresi kurulamadı: {e}"))?;

        let start = Instant::now();
        let mut holder = None;
        loop {
            let Err(e) = (unsafe { OpenClipboard(Some(hwnd)) }) else {
                return Ok(Self { hwnd });
            };
            // Panoyu tutan, beklemenin sonunda çoğu zaman artık orada olmuyor.
            holder = open_clipboard_holder().or(holder);
            if start.elapsed() >= patience {
                unsafe {
                    let _ = DestroyWindow(hwnd);
                }
                log::debug!("pano {} ms'de açılamadı ({e}), tutan: {holder:?}", patience.as_millis());
                return Err(match holder {
                    Some(name) => format!("pano şu an başka bir programda açık ({name})"),
                    None => "pano şu an başka bir programda açık".to_string(),
                });
            }
            std::thread::sleep(RETRY_INTERVAL);
        }
    }
}

impl Drop for Open {
    fn drop(&mut self) {
        unsafe {
            let _ = CloseClipboard();
            let _ = DestroyWindow(self.hwnd);
        }
    }
}

/// Panoyu o an açık tutan programın dosya adı. Penceresiz açmışsa bilinemez.
fn open_clipboard_holder() -> Option<String> {
    unsafe {
        let hwnd = GetOpenClipboardWindow().ok()?;
        let mut pid = 0u32;
        GetWindowThreadProcessId(hwnd, Some(&mut pid));
        let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
        let mut buf = [0u16; 512];
        let mut len = buf.len() as u32;
        let named =
            QueryFullProcessImageNameW(process, PROCESS_NAME_WIN32, PWSTR(buf.as_mut_ptr()), &mut len);
        let _ = CloseHandle(process);
        named.ok()?;
        let path = String::from_utf16_lossy(&buf[..len as usize]);
        path.rsplit('\\').next().map(str::to_string)
    }
}

/// Panoya devredilecek bellek. Devredilmezse geri verilir.
struct Global(HGLOBAL);

impl Global {
    fn new(len: usize, fill: impl FnOnce(&mut [u8])) -> Result<Self, String> {
        // GHND: taşınabilir + sıfırlanmış. Pano taşınabilir bellek istiyor.
        let block = unsafe { GlobalAlloc(GHND, len.max(1)) }
            .map(Self)
            .map_err(|e| format!("{len} baytlık pano belleği ayrılamadı: {e}"))?;
        let ptr = unsafe { GlobalLock(block.0) } as *mut u8;
        if ptr.is_null() {
            return Err("pano belleği kilitlenemedi".into());
        }
        // SAFETY: blok en az `len` bayt, sıfırlanmış ve şu an yalnız bizde.
        fill(unsafe { std::slice::from_raw_parts_mut(ptr, len) });
        unsafe {
            // Kilit sayısı sıfıra inince FALSE + NO_ERROR dönüyor; hata değil.
            let _ = GlobalUnlock(block.0);
        }
        Ok(block)
    }
}

impl Drop for Global {
    fn drop(&mut self) {
        unsafe {
            let _ = GlobalFree(Some(self.0));
        }
    }
}

/// Panoyu boşaltıp verilen biçimleri SIRAYLA koyar. Sıra önemli: kimi program ilk
/// tanıdığı biçimi alıyor.
fn replace(items: Vec<(u32, Global)>) -> Result<(), String> {
    let _open = Open::new(WRITE_PATIENCE)?;
    unsafe { EmptyClipboard() }.map_err(|e| format!("pano boşaltılamadı: {e}"))?;
    for (format, block) in items {
        unsafe { SetClipboardData(format, Some(HANDLE(block.0 .0))) }
            .map_err(|e| format!("panoya yazılamadı: {e}"))?;
        // Bellek artık panonun.
        std::mem::forget(block);
    }
    Ok(())
}

/// Metni okur. `Ok(None)` → panoda metin yok ya da parola yöneticisi onu "geçmişe alma"
/// diye işaretlemiş.
pub fn read_text() -> Result<Option<String>, Busy> {
    let _open = Open::new(READ_PATIENCE).map_err(|_| Busy)?;
    // İzleyici işarete zaten bakıyor ama panoyu AÇMADAN: o bakış, yöneticinin metni koyup
    // işaretini henüz koymadığı ana denk gelebiliyor ve parola geçmişe düşüyordu. Pano
    // bize açıldıysa yazan bitirmiş demektir; kesin cevap burada.
    if super::clipboard_formats::is_concealed() {
        return Ok(None);
    }
    Ok(unsafe {
        if IsClipboardFormatAvailable(CF_UNICODETEXT).is_err() {
            return Ok(None);
        }
        let Ok(handle) = GetClipboardData(CF_UNICODETEXT) else {
            return Ok(None);
        };
        let block = HGLOBAL(handle.0);
        let ptr = GlobalLock(block) as *const u16;
        if ptr.is_null() {
            return Ok(None);
        }
        // SAFETY: `GlobalSize` bloğun gerçek boyutu; metin ilk sıfırda, yoksa blokla biter.
        let units = std::slice::from_raw_parts(ptr, GlobalSize(block) / 2);
        let end = units.iter().position(|&u| u == 0).unwrap_or(units.len());
        let text = String::from_utf16_lossy(&units[..end]);
        let _ = GlobalUnlock(block);
        Some(text)
    })
}

pub fn write_text(text: &str) -> Result<(), String> {
    let units: Vec<u16> = text.encode_utf16().chain(std::iter::once(0)).collect();
    let block = Global::new(units.len() * 2, |buf| {
        for (dst, unit) in buf.chunks_exact_mut(2).zip(&units) {
            dst.copy_from_slice(&unit.to_ne_bytes());
        }
    })?;
    replace(vec![(CF_UNICODETEXT, block)])
}

/// Resmi iki biçimde koyar: "PNG" (kayıpsız ve küçük; önce o) ve CF_DIBV5 (Word, Paint
/// gibi PNG'yi tanımayanlar; Windows CF_DIB ile CF_BITMAP'i ondan kendisi üretiyor).
///
/// Gelen baytlar zaten PNG ise panoya OLDUKLARI GİBİ gidiyor — yeniden kodlamak uzun bir
/// yakalamada saniyeler sürüyordu.
pub fn write_png(bytes: &[u8]) -> Result<(), String> {
    let image = image::load_from_memory(bytes).map_err(|e| format!("görüntü çözülemedi: {e}"))?;
    let png_block = if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        Global::new(bytes.len(), |buf| buf.copy_from_slice(bytes))?
    } else {
        let mut encoded = std::io::Cursor::new(Vec::new());
        image
            .write_to(&mut encoded, image::ImageFormat::Png)
            .map_err(|e| format!("görüntü PNG'ye çevrilemedi: {e}"))?;
        let encoded = encoded.into_inner();
        Global::new(encoded.len(), |buf| buf.copy_from_slice(&encoded))?
    };
    let dib_block = dib_v5(&image.into_rgba8())?;

    let png_format = unsafe { RegisterClipboardFormatW(w!("PNG")) };
    if png_format == 0 {
        return Err("\"PNG\" pano biçimi kaydedilemedi".into());
    }
    replace(vec![(png_format, png_block), (CF_DIBV5, dib_block)])
}

/// Panodaki resim. Uygulama resim okumuyor; yalnız kendini-sınama kipleri.
#[cfg(debug_assertions)]
pub fn read_image() -> Option<image::RgbaImage> {
    let bytes = read_block(unsafe { RegisterClipboardFormatW(w!("PNG")) })?;
    image::load_from_memory(&bytes).ok().map(|i| i.into_rgba8())
}

#[cfg(any(debug_assertions, test))]
fn read_block(format: u32) -> Option<Vec<u8>> {
    let _open = Open::new(WRITE_PATIENCE).ok()?;
    unsafe {
        let block = HGLOBAL(GetClipboardData(format).ok()?.0);
        let ptr = GlobalLock(block) as *const u8;
        if ptr.is_null() {
            return None;
        }
        // SAFETY: `GlobalSize` bloğun gerçek boyutu ve pano biz kapatana dek değişemez.
        let bytes = std::slice::from_raw_parts(ptr, GlobalSize(block)).to_vec();
        let _ = GlobalUnlock(block);
        Some(bytes)
    }
}

/// 32 bit BGRA, satırlar alttan üste. Eksi yükseklikle üstten alta da yazılabilirdi ama
/// Word ve WordPad öyle bir resmi yapıştıramıyor.
fn dib_v5(image: &image::RgbaImage) -> Result<Global, String> {
    let (width, height) = image.dimensions();
    let row = width as usize * 4;
    let pixels = row * height as usize;
    if pixels == 0 {
        return Err("görüntü boş".into());
    }
    let header_len = std::mem::size_of::<BITMAPV5HEADER>();
    let header = BITMAPV5HEADER {
        bV5Size: header_len as u32,
        bV5Width: width as i32,
        bV5Height: height as i32,
        bV5Planes: 1,
        bV5BitCount: 32,
        bV5Compression: BI_BITFIELDS,
        bV5SizeImage: pixels as u32,
        bV5RedMask: 0x00ff_0000,
        bV5GreenMask: 0x0000_ff00,
        bV5BlueMask: 0x0000_00ff,
        bV5AlphaMask: 0xff00_0000,
        bV5CSType: LCS_SRGB,
        bV5Intent: LCS_GM_IMAGES as u32,
        ..Default::default()
    };
    Global::new(header_len + pixels, |buf| {
        let (head, body) = buf.split_at_mut(header_len);
        // SAFETY: `header` düz bir C yapısı ve `head` tam onun boyunda.
        head.copy_from_slice(unsafe {
            std::slice::from_raw_parts((&header as *const BITMAPV5HEADER).cast::<u8>(), header_len)
        });
        for (dst, src) in body.chunks_exact_mut(row).rev().zip(image.as_raw().chunks_exact(row)) {
            for (d, s) in dst.chunks_exact_mut(4).zip(src.chunks_exact(4)) {
                d.copy_from_slice(&[s[2], s[1], s[0], s[3]]);
            }
        }
    })
}

#[cfg(test)]
mod tests {
    use super::super::clipboard_formats::{is_concealed, CONCEALED_FORMATS};
    use super::*;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::{Arc, Mutex};

    #[link(name = "user32")]
    extern "system" {
        fn CreateWindowStationW(name: PCWSTR, flags: u32, access: u32, security: *const u8) -> isize;
        fn SetProcessWindowStation(station: isize) -> i32;
    }
    const WINSTA_ALL_ACCESS: u32 = 0x37F;

    /// Pano, sürecin bağlı olduğu "pencere istasyonu"na ait. Test kendini ayrı bir süreçte
    /// yeniden çalıştırıp orada ekransız bir istasyona geçiyor; testi koşturanın panosu ne
    /// okunuyor ne de yazılıyor.
    ///
    /// Ad vermek yönetici yetkisi istiyor, adsız istasyon da oturum başına TEK: paralel
    /// koşan testler aynı panoyu paylaşırdı. Bu yüzden sırayla.
    fn on_private_clipboard(test: &str, body: fn()) {
        static ONE_AT_A_TIME: Mutex<()> = Mutex::new(());
        const CHILD: &str = "COPYBOARD_OZEL_PANO";
        if std::env::var_os(CHILD).is_some() {
            unsafe {
                let station = CreateWindowStationW(PCWSTR::null(), 0, WINSTA_ALL_ACCESS, std::ptr::null());
                assert!(station != 0 && SetProcessWindowStation(station) != 0, "ayrı pano kurulamadı");
            }
            // Ekran kilitliyken Windows hiçbir panoyu açtırmıyor, bunu da: o zaman sorun kodda
            // değil, ortamda. Mesaj bunu söylesin.
            if let Err(e) = replace(Vec::new()) {
                panic!("özel pano açılamadı; ekran kilitliyse kilidi açıp yeniden deneyin ({e})");
            }
            return body();
        }
        let _turn = ONE_AT_A_TIME.lock().unwrap_or_else(|e| e.into_inner());
        let out = std::process::Command::new(std::env::current_exe().unwrap())
            .args([&format!("platform::windows::clipboard::tests::{test}"), "--exact", "--nocapture"])
            .env(CHILD, "1")
            .output()
            .unwrap();
        let text = String::from_utf8_lossy(&out.stdout);
        assert!(
            out.status.success() && text.contains("1 passed"),
            "{text}\n{}",
            String::from_utf8_lossy(&out.stderr)
        );
    }

    fn sample(width: u32, height: u32) -> image::RgbaImage {
        image::RgbaImage::from_fn(width, height, |x, y| {
            image::Rgba([(x % 251) as u8, (y % 241) as u8, ((x * y) % 239) as u8, 255])
        })
    }

    fn png_of(image: &image::RgbaImage) -> Vec<u8> {
        let mut out = std::io::Cursor::new(Vec::new());
        image.write_to(&mut out, image::ImageFormat::Png).unwrap();
        out.into_inner()
    }

    /// Kaydırmalı yakalamanın hatası: panoyu penceresiz açıp duran biri (eski
    /// izleyicimiz, başka programlar) yazım sürerken panoyu elimizden alıyordu.
    #[test]
    fn yazarken_pano_elimizden_alinamaz() {
        on_private_clipboard("yazarken_pano_elimizden_alinamaz", || {
            let stop = Arc::new(AtomicBool::new(false));
            let flag = stop.clone();
            let thief = std::thread::spawn(move || {
                while !flag.load(Ordering::Acquire) {
                    unsafe {
                        if OpenClipboard(None).is_ok() {
                            let _ = CloseClipboard();
                        }
                    }
                    std::thread::yield_now();
                }
            });
            let image = sample(700, 900);
            let png = png_of(&image);
            for round in 0..25 {
                write_png(&png).unwrap_or_else(|e| panic!("{round}. kopya: {e}"));
            }
            stop.store(true, Ordering::Release);
            thief.join().unwrap();

            let stored = read_block(unsafe { RegisterClipboardFormatW(w!("PNG")) }).expect("PNG biçimi yok");
            assert_eq!(&stored[..png.len()], &png[..], "PNG olduğu gibi gitmedi");
            let dib = read_block(CF_DIBV5).expect("CF_DIBV5 biçimi yok");
            let header = std::mem::size_of::<BITMAPV5HEADER>();
            let row = 700 * 4;
            // İlk satır en alttaki; kanallar BGRA.
            let last = image.get_pixel(3, 899).0;
            assert_eq!(&dib[header + 12..header + 16], &[last[2], last[1], last[0], 255]);
            let first = image.get_pixel(3, 0).0;
            let top = header + row * 899 + 12;
            assert_eq!(&dib[top..top + 4], &[first[2], first[1], first[0], 255]);
        });
    }

    #[test]
    fn pano_baskasindayken_beklenir() {
        on_private_clipboard("pano_baskasindayken_beklenir", || {
            write_text("önce").unwrap();
            let (opened, wait) = std::sync::mpsc::channel();
            let other = std::thread::spawn(move || {
                let open = Open::new(WRITE_PATIENCE).unwrap();
                opened.send(()).unwrap();
                std::thread::sleep(Duration::from_millis(300));
                drop(open);
            });
            wait.recv().unwrap();
            // "Metin yok" değil "okunamadı": izleyici bu kopyayı bir sonraki turda alacak.
            assert_eq!(read_text(), Err(Busy));
            write_text("sonra").expect("meşgul pano beklenmeliydi");
            other.join().unwrap();
            assert_eq!(read_text(), Ok(Some("sonra".into())));
        });
    }

    #[test]
    fn metin_oldugu_gibi_gidip_gelir() {
        on_private_clipboard("metin_oldugu_gibi_gidip_gelir", || {
            assert_eq!(read_text(), Ok(None), "boş panoda metin olmamalı");
            let long = "uzun satır ğüşıöçİ\r\n".repeat(20_000);
            for text in ["düz", "Türkçe ğüşıöç İ 😀\r\niki satır\tsekme", "", long.as_str()] {
                write_text(text).unwrap();
                assert_eq!(read_text().unwrap().as_deref(), Some(text));
            }
            write_png(&png_of(&sample(4, 3))).unwrap();
            assert_eq!(read_text(), Ok(None), "resim kopyalanınca eski metin kalmamalı");
        });
    }

    /// "parola", UTF-16 ve sonunda sıfır: bir parola yöneticisinin koyduğu gibi.
    const PASSWORD: &[u8] = b"p\0a\0r\0o\0l\0a\0\0\0";

    fn block(bytes: &[u8]) -> Global {
        Global::new(bytes.len(), |buf| buf.copy_from_slice(bytes)).unwrap()
    }

    #[test]
    fn gizli_isaretli_metin_okunmaz() {
        on_private_clipboard("gizli_isaretli_metin_okunmaz", || {
            for name in CONCEALED_FORMATS {
                let marker = unsafe { RegisterClipboardFormatW(name) };
                replace(vec![(CF_UNICODETEXT, block(PASSWORD)), (marker, block(&[0; 4]))]).unwrap();
                assert_eq!(read_text(), Ok(None));
                write_text("sıradan").unwrap();
                assert_eq!(read_text(), Ok(Some("sıradan".into())), "işaret sonraki kopyaya taşındı");
            }
        });
    }

    /// Parolanın geçmişe düştüğü an: metin konmuş, işaret henüz konmamışken izleyicinin
    /// panoyu açmadan attığı bakış "gizli değil" diyor.
    #[test]
    fn isaret_metinden_sonra_gelse_de_okunmaz() {
        on_private_clipboard("isaret_metinden_sonra_gelse_de_okunmaz", || {
            let (text_put, wait_text) = std::sync::mpsc::channel();
            let (looked, wait_look) = std::sync::mpsc::channel();
            let manager = std::thread::spawn(move || {
                let put = |format: u32, block: Global| {
                    unsafe { SetClipboardData(format, Some(HANDLE(block.0 .0))) }.unwrap();
                    std::mem::forget(block);
                };
                let _open = Open::new(WRITE_PATIENCE).unwrap();
                unsafe { EmptyClipboard() }.unwrap();
                put(CF_UNICODETEXT, block(PASSWORD));
                text_put.send(()).unwrap();
                wait_look.recv().unwrap();
                put(unsafe { RegisterClipboardFormatW(CONCEALED_FORMATS[1]) }, block(&[0; 4]));
            });
            wait_text.recv().unwrap();
            assert!(!is_concealed(), "işaret henüz yokken var görünüyor; test o anı kuramadı");
            looked.send(()).unwrap();
            let read = loop {
                match read_text() {
                    Err(Busy) => continue,
                    read => break read,
                }
            };
            manager.join().unwrap();
            assert_eq!(read, Ok(None), "parola okundu");
        });
    }

    #[test]
    fn bozuk_resim_panoyu_bosaltmaz() {
        on_private_clipboard("bozuk_resim_panoyu_bosaltmaz", || {
            write_text("duruyor").unwrap();
            assert!(write_png(b"resim degil").unwrap_err().contains("çözülemedi"));
            assert_eq!(read_text(), Ok(Some("duruyor".into())));
        });
    }
}
