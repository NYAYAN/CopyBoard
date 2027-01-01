//! Kullanıcının çalıştığı pencere.
//!
//! Görev çubuğuna ya da tepsi simgesine tıklandığı anda ön plan kabuğa, oradan da menüyü
//! açan bize geçiyor; "az önce nereye yazıyordu" artık sorulamıyor. Z düzeni de cevap
//! değil: her zaman üstte duran bir araç en tepede görünüyor. Windows her ön plan
//! değişimini bildiriyor, son birkaçı burada duruyor.
//!
//! Hangisinin kullanıcının penceresi olduğuna bildirim geldiğinde değil, sorulduğunda
//! bakılıyor: yeni açılan bir pencere öne geçtiğini ekranda görünmeden önce bildirebiliyor.
//! O anda elenince klavye bir önceki pencereye dönüyordu.

use std::sync::Mutex;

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

/// Öne geçenler, en yenisi başta. Kabuğun yüzeyleri de giriyor; hepsi arka arkaya açılsa da
/// kullanıcının penceresini dışarı itemiyorlar.
static RECENT: Mutex<Vec<isize>> = Mutex::new(Vec::new());
const KEPT: usize = 16;

/// İzlemeyi başlatır. Ana thread'den, açılışta bir kez: bildirimler onun kuyruğuna düşüyor.
pub fn watch() {
    // SAFETY: geri çağrı yalnız kısa bir listeye yazıyor; kanca süreçle birlikte ölüyor.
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
    push(&mut RECENT.lock().unwrap_or_else(|e| e.into_inner()), hwnd.0 as isize);
}

fn push(recent: &mut Vec<isize>, hwnd: isize) {
    recent.retain(|h| *h != hwnd);
    recent.insert(0, hwnd);
    recent.truncate(KEPT);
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
    // SAFETY: saf sorgu.
    let front = unsafe { GetForegroundWindow() };
    if is_app_window(front) {
        return Some(front.0 as isize);
    }
    let recent = RECENT.lock().unwrap_or_else(|e| e.into_inner()).clone();
    recent.into_iter().find(|h| {
        let hwnd = HWND(*h as *mut core::ffi::c_void);
        // SAFETY: saf sorgu.
        is_app_window(hwnd) && !unsafe { IsIconic(hwnd) }.as_bool()
    })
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn one_son_gecen_basta_bir_pencere_bir_kez() {
        let mut recent = Vec::new();
        for h in [1, 2, 1, 3] {
            push(&mut recent, h);
        }
        assert_eq!(recent, [3, 1, 2]);
    }

    #[test]
    fn kabuk_yuzeyleri_kullanicinin_penceresini_itemiyor() {
        let mut recent = Vec::new();
        push(&mut recent, 1);
        for h in 2..=KEPT as isize {
            push(&mut recent, h);
        }
        assert_eq!(recent.last(), Some(&1));
        push(&mut recent, 99);
        assert_eq!(recent.len(), KEPT, "liste büyüyüp gitmiyor");
    }
}
