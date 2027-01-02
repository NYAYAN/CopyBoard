//! Windows'a özgü davranışlar: pano formatları, SendInput, Print Screen, güç bildirimleri, OS
//! teması ve odak çalmayan gösterim.

#![allow(dead_code)]

pub mod clipboard;
pub mod clipboard_formats;
pub mod foreground;
pub mod paste;
pub mod print_screen;
pub mod screens;
pub mod scroll;
pub mod power;
pub mod taskbar;
pub mod theme;

use super::Client;
use windows::core::BOOL;
use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
use windows::Win32::UI::WindowsAndMessaging::{
    EnumWindows, GetClassNameW, GetForegroundWindow, GetWindowTextW, GetWindowThreadProcessId,
    IsIconic, IsWindowVisible, SetForegroundWindow, SetWindowPos, HWND_TOPMOST, SWP_NOACTIVATE,
    SWP_NOMOVE, SWP_NOSIZE,
};

/// Ortak kabuk iletişim kutularının (Aç/Kaydet) pencere sınıfı.
const DIALOG_CLASS: &str = "#32770";

struct Scan {
    pid: u32,
    dialog: isize,
    titles: Vec<String>,
}

unsafe extern "system" fn scan_windows(h: HWND, l: LPARAM) -> BOOL {
    let scan = unsafe { &mut *(l.0 as *mut Scan) };
    let mut pid = 0u32;
    unsafe { GetWindowThreadProcessId(h, Some(&mut pid)) };
    if pid != scan.pid || !unsafe { IsWindowVisible(h) }.as_bool() {
        return BOOL(1);
    }
    let mut cls = [0u16; 64];
    let n = unsafe { GetClassNameW(h, &mut cls) };
    let class = String::from_utf16_lossy(&cls[..n.max(0) as usize]);
    let mut ttl = [0u16; 128];
    let m = unsafe { GetWindowTextW(h, &mut ttl) };
    scan.titles.push(format!("{class}/{}", String::from_utf16_lossy(&ttl[..m.max(0) as usize])));
    if class == DIALOG_CLASS && scan.dialog == 0 {
        scan.dialog = h.0 as isize;
    }
    BOOL(1)
}

fn scan() -> Scan {
    let mut s = Scan { pid: std::process::id(), dialog: 0, titles: Vec::new() };
    // SAFETY: geri çağrı yalnız `s`yi yazıyor ve `EnumWindows` dönene dek yaşıyor.
    unsafe {
        let _ = EnumWindows(Some(scan_windows), LPARAM(&mut s as *mut _ as isize));
    }
    s
}

/// Bu sürece ait, GÖRÜNÜR bir kabuk iletişim kutusu (Kaydet/Aç) var mı — varsa HWND'i.
///
/// Kaydetme paneli bekçisi bunu soruyor: panel gerçekten açıksa (kullanıcı klasör
/// seçiyor olabilir) bekçi susmalı, yoksa panel açılamamış demektir.
pub fn find_open_file_dialog() -> Option<isize> {
    let s = scan();
    (s.dialog != 0).then_some(s.dialog)
}

/// Bu sürecin görünür pencereleri, `sınıf/başlık` olarak — panel bulunamadığında
/// günlüğe/QA çıktısına ne olduğunu yazmak için.
pub fn visible_window_titles() -> Vec<String> {
    scan().titles
}

/// Bir pencerenin ekran dikdörtgeni (sol, üst, sağ, alt). Panel "açık ama görünmüyor"
/// dendiğinde nerede olduğunu günlüğe yazmak için.
pub fn window_rect(hwnd: isize) -> Option<(i32, i32, i32, i32)> {
    use windows::Win32::Foundation::RECT;
    use windows::Win32::UI::WindowsAndMessaging::GetWindowRect;
    let mut r = RECT::default();
    // SAFETY: saf sorgu; geçersiz tanıtıcıda hata döner.
    unsafe { GetWindowRect(HWND(hwnd as *mut core::ffi::c_void), &mut r) }.ok()?;
    Some((r.left, r.top, r.right, r.bottom))
}

/// Pencerenin istemci alanı, fiziksel piksel. Her thread'den, ana thread'i beklemeden.
pub fn client_of(hwnd: isize) -> Client {
    use windows::Win32::Foundation::POINT;
    use windows::Win32::Graphics::Gdi::ClientToScreen;
    use windows::Win32::UI::HiDpi::GetDpiForWindow;
    use windows::Win32::UI::WindowsAndMessaging::{IsWindow, USER_DEFAULT_SCREEN_DPI};
    let hwnd = HWND(hwnd as *mut core::ffi::c_void);
    let mut p = POINT::default();
    // SAFETY: saf sorgular; pencere arada kapanırsa başarısız dönüyorlar.
    unsafe {
        if !IsWindow(Some(hwnd)).as_bool() {
            return Client::Gone;
        }
        let dpi = GetDpiForWindow(hwnd);
        if !IsWindowVisible(hwnd).as_bool() || dpi == 0 || !ClientToScreen(hwnd, &mut p).as_bool() {
            return Client::Hidden;
        }
        let scale = dpi as f64 / USER_DEFAULT_SCREEN_DPI as f64;
        Client::Shown { x: p.x as f64, y: p.y as f64, scale }
    }
}

/// Pencereyi fiziksel dikdörtgene TEK çağrıda koyar ve topmost bandın önüne alır; odağa
/// dokunmaz. Ana thread'den çağrılmalı.
///
/// Konum ve boyut ayrı ayrı verilince arada yarım bir şekil ekrana çıkıyor. Sonuç da
/// okunuyor: pencere başka ölçekli bir ekrana geçerken `WM_DPICHANGED` bu çağrının İÇİNDE
/// işleniyor ve tao pencereyi kendi hesabıyla yeniden boyutlandırıyor.
pub fn place_topmost(
    window: &tauri::WebviewWindow,
    (x, y, w, h): (i32, i32, i32, i32),
) -> Result<(), String> {
    use windows::Win32::UI::WindowsAndMessaging::{ShowWindow, SW_SHOWNOACTIVATE};
    let hwnd = hwnd_of(window)?;
    // SAFETY: canlı HWND.
    unsafe {
        // Windows, bir ekran çıkınca oradaki pencereleri simge durumuna küçültebiliyor
        // (Ayarlar → Ekran). Görev çubuğunda düğmesi olmayan widget'ı kimse geri getiremez.
        if IsIconic(hwnd).as_bool() && IsWindowVisible(hwnd).as_bool() {
            let _ = ShowWindow(hwnd, SW_SHOWNOACTIVATE);
        }
        for _ in 0..2 {
            SetWindowPos(hwnd, Some(HWND_TOPMOST), x, y, w, h, SWP_NOACTIVATE)
                .map_err(|e| e.to_string())?;
            if window_rect(hwnd.0 as isize) == Some((x, y, x + w, y + h)) {
                break;
            }
        }
    }
    Ok(())
}

/// Tauri'nin `hwnd()`u KENDİ `windows` sürümünün (0.61) `HWND`ini veriyor; bu crate
/// 0.62 kullanıyor ve iki tip farklı. İkisi de aynı ham işaretçiyi sarıyor, o yüzden
/// işaretçi üzerinden çevriliyor.
pub(crate) fn hwnd_of(window: &tauri::WebviewWindow) -> Result<HWND, String> {
    window.hwnd().map(|h| HWND(h.0)).map_err(|e| e.to_string())
}

/// Windows'ta `always_on_top` zaten `HWND_TOPMOST` veriyor; ayrı bir seviye kavramı yok.
pub fn set_topmost(window: &tauri::WebviewWindow) -> Result<(), String> {
    window.set_always_on_top(true).map_err(|e| e.to_string())
}

/// Electron `showInactive()`: pencereyi aktive ETMEDEN göster.
///
/// ## ⚠ Neden ham `ShowWindow(SW_SHOWNOACTIVATE)` DEĞİL — ölçüldü
///
/// İlk hâli HWND'ye doğrudan `ShowWindow` çağırıyordu. tao pencere bayraklarını
/// kendi önbelleğinde tutuyor (`WindowFlags::VISIBLE`) ve HERHANGİ bir bayrak
/// değiştiğinde (`set_ignore_cursor_events` dahil) tüm bayrakları yeniden uyguluyor:
/// önbellek "görünmez" diyorsa `ShowWindow(SW_HIDE)` gönderiyor. Sonuç: widget
/// gösterildikten ~1 sn sonra hit-test ilk geçirgenlik değişimini yaptığında pencere
/// SESSİZCE KAYBOLUYORDU (2026-09-02'de Win32 `IsWindowVisible` ile doğrulandı).
///
/// Çözüm tao'nun kendi yolundan geçmek: `show()`.
///
/// ## `WS_EX_NOACTIVATE` YETMİYOR — ölçüldü (2026-12-24)
///
/// tao `SW_SHOW` gönderiyor ve o an önde BİZİM bir penceremiz varsa Windows, NOACTIVATE
/// taşıyan pencereyi bile etkinleştiriyor. Sahadaki karşılığı: seçim açıkken kısayola
/// yeniden basınca çıkan "İşlem devam ediyor..." bildirimi klavyeyi overlay'den alıyor,
/// overlay Esc'e sağır kalıyordu ("kısayol tutukluk yapıyor"). Etkinleştirme artık yalnız
/// bu gösterim sürerken, yalnız bu thread'de reddediliyor; pencereye sonradan tıklamak ya
/// da `set_focus` çağırmak eskisi gibi odak veriyor (widget'ın arama kutusu klavye istiyor).
pub fn show_inactive(window: &tauri::WebviewWindow) -> Result<(), String> {
    use windows::Win32::System::Threading::GetCurrentThreadId;
    use windows::Win32::UI::WindowsAndMessaging::{
        CallNextHookEx, SetWindowsHookExW, UnhookWindowsHookEx, HCBT_ACTIVATE, WH_CBT,
    };

    unsafe extern "system" fn refuse_activation(code: i32, w: WPARAM, l: LPARAM) -> LRESULT {
        if code == HCBT_ACTIVATE as i32 {
            return LRESULT(1);
        }
        unsafe { CallNextHookEx(None, code, w, l) }
    }

    let w = window.clone();
    window
        .run_on_main_thread(move || {
            // SAFETY: kanca yalnız bu thread'e takılıyor ve aynı blokta sökülüyor.
            let hook = unsafe {
                SetWindowsHookExW(WH_CBT, Some(refuse_activation), None, GetCurrentThreadId())
            };
            if let Err(e) = &hook {
                log::warn!("{}: odaksız gösterim kancası takılamadı: {e}", w.label());
            }
            // Ana thread'deyiz: `show()` kuyruğa girmeden burada tamamlanıyor.
            if let Err(e) = w.show() {
                log::warn!("{}: gösterilemedi: {e}", w.label());
            }
            if let Ok(hook) = hook {
                let _ = unsafe { UnhookWindowsHookEx(hook) };
            }
        })
        .map_err(|e| e.to_string())
}

/// Electron `moveTop()`: topmost bandın en önüne, odağa dokunmadan.
pub fn order_front(window: &tauri::WebviewWindow) -> Result<(), String> {
    let hwnd = hwnd_of(window)?;
    // SAFETY: canlı HWND; SetWindowPos thread bağımsız.
    unsafe {
        SetWindowPos(
            hwnd,
            Some(HWND_TOPMOST),
            0,
            0,
            0,
            0,
            // SWP_SHOWWINDOW YOK: gizli bir pencereyi öne almak onu göstermemeli.
            SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
        )
        .map_err(|e| e.to_string())
    }
}

/// Bir pencerenin göster/gizle animasyonunu kapatır.
///
/// tao "çerçevesiz" pencereye de `WS_CAPTION` veriyor (`WindowFlags::to_window_styles`),
/// yani DWM onu sıradan bir pencere sayıp gösterirken büyütüp belirginleştiriyor,
/// gizlerken solduruyor. Tam ekran overlay'de bu bir takılma gibi görünüyor; widget'ta
/// ise solan hayalet, hemen ardından alınan ekran görüntüsüne giriyor.
pub fn disable_transitions(window: &tauri::WebviewWindow) {
    use windows::Win32::Graphics::Dwm::DWMWA_TRANSITIONS_FORCEDISABLED;
    if let Err(e) = set_dwm_flag(window, DWMWA_TRANSITIONS_FORCEDISABLED, true) {
        log::debug!("{}: pencere animasyonu kapatılamadı: {e}", window.label());
    }
}

/// Pencereyi örter ya da örtüyü kaldırır. Örtülü pencere Windows'a göre GÖRÜNÜR: çiziliyor
/// ve birleştiriliyor. Yalnız ekrana gelmiyor, tıklamalar da altındakine geçiyor.
pub fn set_cloaked(window: &tauri::WebviewWindow, on: bool) -> Result<(), String> {
    set_dwm_flag(window, windows::Win32::Graphics::Dwm::DWMWA_CLOAK, on)
}

fn set_dwm_flag(
    window: &tauri::WebviewWindow,
    attribute: windows::Win32::Graphics::Dwm::DWMWINDOWATTRIBUTE,
    on: bool,
) -> Result<(), String> {
    let hwnd = hwnd_of(window)?;
    let value = BOOL::from(on);
    // SAFETY: canlı HWND; öznitelik BOOL bekliyor, boyut birlikte veriliyor.
    unsafe {
        windows::Win32::Graphics::Dwm::DwmSetWindowAttribute(
            hwnd,
            attribute,
            &value as *const BOOL as *const core::ffi::c_void,
            std::mem::size_of::<BOOL>() as u32,
        )
    }
    .map_err(|e| e.to_string())
}

/// Az önceki pencere değişikliği ekrana yansıyana dek bekler.
///
/// `ShowWindow(SW_HIDE)` hemen dönüyor ama DWM pencereyi ancak sonraki birleştirmede
/// siliyor. İki tur: ilki sürmekte olan birleştirmenin bitişi olabilir.
pub fn wait_for_composition() {
    for _ in 0..2 {
        // SAFETY: parametresiz; birleştirme kapalıysa (uzak oturum) hata döner, beklemez.
        if unsafe { windows::Win32::Graphics::Dwm::DwmFlush() }.is_err() {
            return;
        }
    }
}

/// Baytları sayfaya PAYLAŞILAN BELLEKLE verir; sayfa `chrome.webview`in
/// `sharedbufferreceived` olayını alıyor. Ana thread'den çağrılmalı.
///
/// WebView2 111'den eskiyse arayüz yok ve hata dönüyor; çağıranın başka yolu olmalı.
pub fn share_with_page(
    webview: &tauri::webview::PlatformWebview,
    bytes: &[u8],
) -> windows::core::Result<()> {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2Environment12, ICoreWebView2_17, COREWEBVIEW2_SHARED_BUFFER_ACCESS_READ_ONLY,
    };
    use windows::core::{w, Interface};
    // SAFETY: tampon tam bu boyda ayrılıyor, kopya onu aşmıyor. `Close` yalnız bizim
    // ucumuzu bırakıyor; bellek sayfa da `releaseBuffer` deyince gidiyor.
    unsafe {
        let environment: ICoreWebView2Environment12 = webview.environment().cast()?;
        let page: ICoreWebView2_17 = webview.controller().CoreWebView2()?.cast()?;
        let buffer = environment.CreateSharedBuffer(bytes.len() as u64)?;
        let mut memory = std::ptr::null_mut();
        buffer.Buffer(&mut memory)?;
        std::ptr::copy_nonoverlapping(bytes.as_ptr(), memory, bytes.len());
        page.PostSharedBufferToScript(&buffer, COREWEBVIEW2_SHARED_BUFFER_ACCESS_READ_ONLY, w!("{}"))?;
        buffer.Close()
    }
}

/// Pencere girdi alabiliyor mu? Yerli bir panel (Kaydet/Aç) açıkken sahibi DEVRE DIŞI.
pub fn is_enabled(window: &tauri::WebviewWindow) -> bool {
    use windows::Win32::UI::Input::KeyboardAndMouse::IsWindowEnabled;
    // SAFETY: saf sorgu.
    hwnd_of(window).map(|h| unsafe { IsWindowEnabled(h) }.as_bool()).unwrap_or(true)
}

/// Bkz. [`super::give_focus_back`].
pub fn give_focus_back(from: &tauri::WebviewWindow, own: Option<&tauri::WebviewWindow>) {
    let own = own.and_then(|w| hwnd_of(w).ok()).map(|h| h.0 as isize);
    let target = match (own, foreground::user_window()) {
        (Some(own), Some(user)) => Some(upper([own, user])),
        (own, user) => own.or(user),
    };
    if let Some(target) = target {
        hand_foreground_over(std::slice::from_ref(from), target);
    }
}

/// İki pencereden üstte duranı, yani sonra kullanılanı.
fn upper(pair: [isize; 2]) -> isize {
    unsafe extern "system" fn first(h: HWND, l: LPARAM) -> BOOL {
        let (pair, found) = unsafe { &mut *(l.0 as *mut ([isize; 2], isize)) };
        if pair.contains(&(h.0 as isize)) {
            *found = h.0 as isize;
            return BOOL(0);
        }
        BOOL(1)
    }
    let mut state = (pair, pair[1]);
    // SAFETY: geri çağrı bu çağrı boyunca çalışıyor, `state` de o sürece yaşıyor. Pencereler
    // üstten alta geliyor.
    let _ = unsafe { EnumWindows(Some(first), LPARAM(&mut state as *mut _ as isize)) };
    state.1
}

/// Ön planda verilen pencerelerden biri varsa, ön planı `target`e bırakır.
///
/// Etkin pencere gizlenince Windows sıradakini Z düzeninden seçiyor; o, kullanıcının
/// yazdığı pencere olmak zorunda değil (her zaman üstte duran bir araç araya giriyor).
pub fn hand_foreground_over(from: &[tauri::WebviewWindow], target: isize) {
    let hwnd = HWND(target as *mut core::ffi::c_void);
    // SAFETY: `target` bu arada kapanmış olabilir; önce soruluyor, sonuç yalnız bir bool.
    unsafe {
        let front = GetForegroundWindow();
        if !from.iter().any(|w| hwnd_of(w).is_ok_and(|h| h == front)) {
            return; // kullanıcı bu arada başka bir pencereye geçti
        }
        if IsWindowVisible(hwnd).as_bool() && !IsIconic(hwnd).as_bool() {
            let _ = SetForegroundWindow(hwnd);
        }
    }
}
