//! Kullanıcının çalıştığı pencere.
//!
//! Görev çubuğuna ya da tepsi simgesine tıklandığı anda ön plan kabuğa, oradan da menüyü
//! açan bize geçiyor; "az önce nereye yazıyordu" artık sorulamıyor. Z düzeni de cevap
//! değil: her zaman üstte duran bir araç en tepede görünüyor. Windows her ön plan
//! değişimini bildiriyor, sonuncusu burada duruyor.

use std::sync::atomic::{AtomicIsize, Ordering};

use windows::Win32::Foundation::HWND;
use windows::Win32::Graphics::Dwm::{DwmGetWindowAttribute, DWMWA_CLOAKED};
use windows::Win32::UI::Accessibility::{SetWinEventHook, HWINEVENTHOOK};
use windows::Win32::UI::Input::KeyboardAndMouse::{SendInput, INPUT, INPUT_MOUSE};
use windows::Win32::UI::WindowsAndMessaging::{
    AllowSetForegroundWindow, GetClassNameW, GetForegroundWindow, GetWindowLongW,
    GetWindowThreadProcessId, IsIconic, IsWindowVisible, SetForegroundWindow, ASFW_ANY,
    EVENT_SYSTEM_FOREGROUND, GWL_EXSTYLE, WINEVENT_OUTOFCONTEXT, WINEVENT_SKIPOWNPROCESS,
    WS_EX_TOOLWINDOW,
};

/// Araç penceresi biçemi taşımayan kabuk yüzeyleri: Başlat/Arama/bildirimler, Alt+Tab ve
/// görev görünümü, geçiş anındaki ara pencere.
const SHELL_CLASSES: [&str; 3] =
    ["Windows.UI.Core.CoreWindow", "XamlExplorerHostIslandWindow", "ForegroundStaging"];

static LAST: AtomicIsize = AtomicIsize::new(0);

/// İzlemeyi başlatır. Ana thread'den, açılışta bir kez: bildirimler onun kuyruğuna düşüyor.
pub fn watch() {
    // SAFETY: geri çağrı yalnız bir atomik yazıyor; kanca süreçle birlikte ölüyor.
    let hook = unsafe {
        remember(GetForegroundWindow());
        SetWinEventHook(
            EVENT_SYSTEM_FOREGROUND,
            EVENT_SYSTEM_FOREGROUND,
            None,
            Some(on_foreground),
            0,
            0,
            WINEVENT_OUTOFCONTEXT | WINEVENT_SKIPOWNPROCESS,
        )
    };
    if hook.is_invalid() {
        log::warn!("ön plan izlenemiyor — menüden sonra odak kullanıcının penceresine dönemeyebilir");
    }
}

unsafe extern "system" fn on_foreground(
    _hook: HWINEVENTHOOK,
    _event: u32,
    hwnd: HWND,
    _object: i32,
    _child: i32,
    _thread: u32,
    _time: u32,
) {
    remember(hwnd);
}

fn remember(hwnd: HWND) {
    if is_app_window(hwnd) {
        LAST.store(hwnd.0 as isize, Ordering::Release);
    }
}

/// Başka bir uygulamaya ait, ekranda duran, kullanıcının yazabileceği bir pencere mi?
fn is_app_window(hwnd: HWND) -> bool {
    if hwnd.is_invalid() {
        return false;
    }
    let (mut pid, mut cloaked, mut class) = (0u32, 0u32, [0u16; 64]);
    // SAFETY: saf sorgular; pencere bu arada kapanmış olabilir, o zaman başarısız dönüyorlar.
    let class_len = unsafe {
        if !IsWindowVisible(hwnd).as_bool()
            || GetWindowLongW(hwnd, GWL_EXSTYLE) as u32 & WS_EX_TOOLWINDOW.0 != 0
        {
            return false;
        }
        GetWindowThreadProcessId(hwnd, Some(&mut pid));
        let _ = DwmGetWindowAttribute(
            hwnd,
            DWMWA_CLOAKED,
            &mut cloaked as *mut u32 as *mut core::ffi::c_void,
            std::mem::size_of::<u32>() as u32,
        );
        GetClassNameW(hwnd, &mut class)
    };
    let class = String::from_utf16_lossy(&class[..class_len.max(0) as usize]);
    pid != std::process::id() && cloaked == 0 && !SHELL_CLASSES.contains(&class.as_str())
}

/// Kullanıcının çalıştığı pencere: öndeki, öndeki biz ya da kabuksa en son çalıştığı.
pub fn user_window() -> Option<isize> {
    // SAFETY: saf sorgular.
    unsafe {
        let front = GetForegroundWindow();
        if is_app_window(front) {
            return Some(front.0 as isize);
        }
        let last = HWND(LAST.load(Ordering::Acquire) as *mut core::ffi::c_void);
        (is_app_window(last) && !IsIconic(last).as_bool()).then_some(last.0 as isize)
    }
}

/// Ön planı kullanıcının penceresine bırakır; zaten ondaysa işlemsiz.
pub fn give_to_user() {
    let Some(target) = user_window() else { return };
    let hwnd = HWND(target as *mut core::ffi::c_void);
    // SAFETY: pencere bu arada kapandıysa çağrı yalnız `false` dönüyor.
    unsafe {
        if GetForegroundWindow() != hwnd && !SetForegroundWindow(hwnd).as_bool() {
            log::debug!("ön plan kullanıcının penceresine bırakılamadı");
        }
    }
}

/// Öne çıkma iznini bize kazandırır. Windows bu izni son girdiyi alan sürece tanıyor; boş bir
/// fare olayı son girdiyi bizim yapıyor (PowerToys'un da yolu), imleç kıpırdamıyor.
pub fn earn_right() {
    let nothing = INPUT { r#type: INPUT_MOUSE, ..Default::default() };
    // SAFETY: tek ve geçerli bir INPUT.
    unsafe { SendInput(&[nothing], std::mem::size_of::<INPUT>() as i32) };
}

/// Birazdan açılacak programa öne çıkma izni verir.
///
/// Bildirim etkinleşmeyen bir pencere, tıklamasını da WebView2'nin süreci alıyor; izin bizde
/// olmayınca oynatıcı ya da klasör kullanıcının penceresinin arkasında açılabiliyor.
pub fn let_next_app_in_front() {
    earn_right();
    // SAFETY: yalnız izin veriyor.
    if let Err(e) = unsafe { AllowSetForegroundWindow(ASFW_ANY) } {
        log::debug!("ön plan izni verilemedi: {e}");
    }
}
