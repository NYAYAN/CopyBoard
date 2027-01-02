//! Kaydedilmiş videodan tek kare, süre ve boyut — Media Foundation Source Reader (Windows).
//!
//! macOS'ta aynı işi AVFoundation yapıyor (bkz. `videos::macos_probe`).
//!
//! Çözme YAZILIMLA: okuyucuya ekran kartı aygıtı verilmiyor, donanım dönüşümleri de
//! istenmiyor. Donanım kodlayıcısının sürücüye takılıp dönmediği makineler görüldü
//! (bkz. `mf_writer.rs`); bir küçük resim için aynı riske girilmiyor.

#![cfg(target_os = "windows")]

use windows::core::{GUID, HSTRING};
use windows::Win32::Media::MediaFoundation::*;
use windows::Win32::System::Com::StructuredStorage::PROPVARIANT;
use windows::Win32::System::Com::{CoInitializeEx, CoUninitialize, COINIT_MULTITHREADED};

use super::mf_writer::{HNS_PER_SEC, MF_VERSION_VALUE};

const VIDEO: u32 = MF_SOURCE_READER_FIRST_VIDEO_STREAM.0 as u32;
const ALL: u32 = MF_SOURCE_READER_ALL_STREAMS.0 as u32;
const SOURCE: u32 = MF_SOURCE_READER_MEDIASOURCE.0 as u32;

pub struct Clip {
    pub frame: image::RgbImage,
    pub seconds: f64,
    pub width: u32,
    pub height: u32,
}

/// Bloklar (büyük kayıtta birkaç yüz ms); arka plan thread'inden çağrılmalı.
pub fn probe(path: &std::path::Path) -> Result<Clip, String> {
    // SAFETY: COM ve MF bu thread'de açılıp kapanıyor; `read`in nesneleri ikisinden önce
    // bırakılıyor.
    unsafe {
        let com = CoInitializeEx(None, COINIT_MULTITHREADED);
        let clip = MFStartup(MF_VERSION_VALUE, MFSTARTUP_LITE)
            .map_err(|e| format!("MFStartup: {e}"))
            .and_then(|_| {
                let clip = read(path);
                let _ = MFShutdown();
                clip
            });
        if com.is_ok() {
            CoUninitialize();
        }
        clip
    }
}

unsafe fn read(path: &std::path::Path) -> Result<Clip, String> {
    unsafe {
        let mut attrs: Option<IMFAttributes> = None;
        MFCreateAttributes(&mut attrs, 1).map_err(|e| format!("MFCreateAttributes: {e}"))?;
        let attrs = attrs.ok_or("MFCreateAttributes boş döndü")?;
        // Çözücü YUV veriyor; RGB'ye çevirmeyi okuyucu üstlensin.
        attrs
            .SetUINT32(&MF_SOURCE_READER_ENABLE_VIDEO_PROCESSING, 1)
            .map_err(|e| e.to_string())?;
        let reader = MFCreateSourceReaderFromURL(&HSTRING::from(path.as_os_str()), &attrs)
            .map_err(|e| format!("MFCreateSourceReaderFromURL: {e}"))?;

        let duration = reader
            .GetPresentationAttribute(SOURCE, &MF_PD_DURATION)
            .ok()
            .and_then(|v| u64::try_from(&v).ok())
            .unwrap_or(0) as i64;
        let native = reader.GetNativeMediaType(VIDEO, 0).map_err(|e| format!("GetNativeMediaType: {e}"))?;
        let (width, height) = frame_size(&native)?;

        reader.SetStreamSelection(ALL, false).map_err(|e| e.to_string())?;
        reader.SetStreamSelection(VIDEO, true).map_err(|e| e.to_string())?;
        let rgb32 = MFCreateMediaType().map_err(|e| e.to_string())?;
        rgb32.SetGUID(&MF_MT_MAJOR_TYPE, &MFMediaType_Video).map_err(|e| e.to_string())?;
        rgb32.SetGUID(&MF_MT_SUBTYPE, &MFVideoFormat_RGB32).map_err(|e| e.to_string())?;
        reader
            .SetCurrentMediaType(VIDEO, None, &rgb32)
            .map_err(|e| format!("SetCurrentMediaType: {e}"))?;

        // Kare 1. saniyeden, kısa kayıtta ortadan (macOS ile aynı kural).
        let target = if duration > HNS_PER_SEC * 6 / 5 { HNS_PER_SEC } else { duration / 2 };
        let sample = sample_at(&reader, target)?;

        // Okuyucu çıktı biçimini ilk kareyle kesinleştiriyor, o yüzden şimdi soruluyor.
        let kind = reader.GetCurrentMediaType(VIDEO).map_err(|e| format!("GetCurrentMediaType: {e}"))?;
        let frame = to_rgb(&sample, &kind, width, height)?;
        Ok(Clip { frame, seconds: duration as f64 / HNS_PER_SEC as f64, width, height })
    }
}

/// `target` anındaki kare; kayıt daha önce bitiyorsa son kare.
///
/// Konumlanma yalnız ANAHTAR karelere oluyor, aradaki kareler tek tek okunuyor.
unsafe fn sample_at(reader: &IMFSourceReader, target: i64) -> Result<IMFSample, String> {
    unsafe {
        reader
            .SetCurrentPosition(&GUID::zeroed(), &PROPVARIANT::from(target))
            .map_err(|e| format!("SetCurrentPosition: {e}"))?;
        let ended = (MF_SOURCE_READERF_ENDOFSTREAM.0 | MF_SOURCE_READERF_ERROR.0) as u32;
        let mut last = None;
        loop {
            let (mut flags, mut at, mut sample) = (0u32, 0i64, None);
            reader
                .ReadSample(VIDEO, 0, None, Some(&mut flags), Some(&mut at), Some(&mut sample))
                .map_err(|e| format!("ReadSample: {e}"))?;
            let reached = sample.is_some() && at >= target;
            last = sample.or(last);
            if reached || flags & ended != 0 {
                return last.ok_or_else(|| "videoda kare yok".into());
            }
        }
    }
}

/// BGRX kareyi RGB'ye çevirir. H.264 kareyi 16'nın katına tamamlıyor; kayda ait olmayan
/// sağ/alt pikseller `width`×`height` ile atılıyor.
unsafe fn to_rgb(
    sample: &IMFSample,
    kind: &IMFMediaType,
    width: u32,
    height: u32,
) -> Result<image::RgbImage, String> {
    unsafe {
        let (full_w, full_h) = frame_size(kind)?;
        // Eksi adım: satırlar alttan üste.
        let stride = kind.GetUINT32(&MF_MT_DEFAULT_STRIDE).map_or(full_w as i32 * 4, |s| s as i32);
        let row_len = stride.unsigned_abs() as usize;
        let (w, h) = (width.min(full_w), height.min(full_h));

        let buffer = sample.ConvertToContiguousBuffer().map_err(|e| e.to_string())?;
        let (mut data, mut len) = (std::ptr::null_mut(), 0u32);
        buffer.Lock(&mut data, None, Some(&mut len)).map_err(|e| format!("Lock: {e}"))?;
        let frame = if row_len < w as usize * 4 || (len as usize) < row_len * full_h as usize {
            Err(format!("kare eksik: {len} bayt, {full_w}x{full_h}, adım {stride}"))
        } else {
            let pixels = std::slice::from_raw_parts(data, len as usize);
            let mut rgb = Vec::with_capacity(w as usize * h as usize * 3);
            for y in 0..h {
                let row = if stride < 0 { full_h - 1 - y } else { y } as usize * row_len;
                for px in pixels[row..row + w as usize * 4].chunks_exact(4) {
                    rgb.extend_from_slice(&[px[2], px[1], px[0]]);
                }
            }
            image::RgbImage::from_raw(w, h, rgb).ok_or_else(|| "kare boyutu tutmuyor".into())
        };
        let _ = buffer.Unlock();
        frame
    }
}

unsafe fn frame_size(kind: &IMFMediaType) -> Result<(u32, u32), String> {
    let packed = unsafe { kind.GetUINT64(&MF_MT_FRAME_SIZE) }.map_err(|e| format!("kare boyutu: {e}"))?;
    Ok(((packed >> 32) as u32, packed as u32))
}

#[cfg(test)]
mod tests {
    use super::super::mf_writer::MfWriter;
    use super::*;

    const FPS: i64 = 10;

    /// Dört köşesi dört renk; ilk 0,8 saniyesi siyah.
    fn write_clip(path: &std::path::Path, w: u32, h: u32, frames: i64) {
        let _ = std::fs::remove_file(path);
        let mut writer = MfWriter::new(path, w, h, FPS as u32, 8_000_000, None, false).unwrap();
        for n in 0..frames {
            let mut bgra = vec![0u8; (w * h * 4) as usize];
            if n >= 8 {
                for (i, px) in bgra.chunks_exact_mut(4).enumerate() {
                    let (x, y) = (i as u32 % w, i as u32 / w);
                    px.copy_from_slice(match (x < w / 2, y < h / 2) {
                        (true, true) => &[0, 0, 255, 255],     // sol üst kırmızı
                        (false, true) => &[0, 255, 0, 255],    // sağ üst yeşil
                        (true, false) => &[255, 0, 0, 255],    // sol alt mavi
                        (false, false) => &[255, 255, 255, 255], // sağ alt beyaz
                    });
                }
            }
            writer.write_video(&bgra, n * HNS_PER_SEC / FPS, HNS_PER_SEC / FPS).unwrap();
        }
        writer.finish().unwrap();
    }

    fn assert_color(img: &image::RgbImage, x: u32, y: u32, want: [u8; 3]) {
        let got = img.get_pixel(x, y).0;
        let far = got.iter().zip(want).any(|(g, w)| g.abs_diff(w) > 40);
        assert!(!far, "({x},{y}): beklenen {want:?}, gelen {got:?}");
    }

    /// 500 ve 1080, 16'nın katı DEĞİL: dolgu satırları kareye girmemeli.
    #[test]
    fn kare_sure_ve_boyut_okunuyor() {
        for (w, h) in [(500u32, 500u32), (1920, 1080), (642, 358)] {
            let path = std::env::temp_dir().join(format!("copyboard-test-okuma-{w}x{h}.mp4"));
            write_clip(&path, w, h, 20);
            let clip = probe(&path).unwrap_or_else(|e| panic!("{w}x{h}: {e}"));
            let _ = std::fs::remove_file(&path);

            assert_eq!((clip.width, clip.height), (w, h));
            assert_eq!(clip.frame.dimensions(), (w, h));
            assert!((clip.seconds - 2.0).abs() < 0.15, "{w}x{h}: süre {}", clip.seconds);
            assert_color(&clip.frame, 4, 4, [255, 0, 0]);
            assert_color(&clip.frame, w - 5, 4, [0, 255, 0]);
            assert_color(&clip.frame, 4, h - 2, [0, 0, 255]);
            assert_color(&clip.frame, w - 2, h - 2, [255, 255, 255]);
        }
    }

    #[test]
    fn tek_karelik_kayit_da_okunuyor() {
        let path = std::env::temp_dir().join("copyboard-test-okuma-tek.mp4");
        write_clip(&path, 320, 240, 1);
        let clip = probe(&path);
        let _ = std::fs::remove_file(&path);
        assert_eq!(clip.unwrap().frame.dimensions(), (320, 240));
    }

    #[test]
    fn video_olmayan_dosya_hata_donuyor() {
        let path = std::env::temp_dir().join("copyboard-test-okuma-bozuk.mp4");
        std::fs::write(&path, b"video degil").unwrap();
        let clip = probe(&path);
        let _ = std::fs::remove_file(&path);
        assert!(clip.is_err());
    }
}
