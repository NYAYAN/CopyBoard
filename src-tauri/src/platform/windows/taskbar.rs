//! Görev çubuğundaki CopyBoard düğmesi: tıklayınca tepsi menüsünün aynısı açılıyor.
//!
//! CopyBoard bir tepsi uygulaması, pencereleri görev çubuğunda durmuyor; tepsi simgesini ise
//! Windows 11 varsayılan olarak `^` taşmasına saklıyor. Bu düğme işlemleri görünür yerde
//! tutuyor (kullanıcı isteği, 2026-12-24). Ayarlar → Genel'den kapatılabiliyor.
//!
//! ## Neden ham bir Win32 penceresi
//!
//! Görev çubuğu yalnız gerçek bir üst düzey pencereye düğme veriyor; Windows 11'de araç
//! penceresine `ITaskbarList::AddTab` ile düğme eklenemiyor (ölçüldü). Pencere hep simge
//! durumunda duruyor ve hiç açılmıyor: geri yükleme isteği (`WM_QUERYOPEN`) reddedilip
//! yerine menü açılıyor. İçinde webview yok — ek süreç de bellek de istemiyor.

use std::sync::atomic::{AtomicBool, AtomicIsize, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use tauri::menu::ContextMenu;
use tauri::Manager;
use windows::core::{w, HSTRING, PCWSTR};
use windows::Win32::Foundation::{HINSTANCE, HWND, LPARAM, LRESULT, POINT, RECT, WPARAM};
use windows::Win32::Graphics::Gdi::{
    GetMonitorInfoW, MonitorFromPoint, MONITORINFO, MONITOR_DEFAULTTONEAREST,
};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::UI::Shell::SetCurrentProcessExplicitAppUserModelID;
use windows::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DefWindowProcW, DestroyWindow, GetCursorPos, GetMenuItemCount, GetMenuItemID,
    GetSystemMetrics, LoadImageW, PostMessageW, RegisterClassExW, SetForegroundWindow,
    SetWindowPos, ShowWindow, TrackPopupMenuEx, HICON, HMENU, HWND_BOTTOM, IMAGE_ICON,
    LR_DEFAULTCOLOR, SC_CLOSE, SM_CXICON, SM_CXSMICON, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE,
    SW_SHOWMINNOACTIVE, SYSTEM_METRICS_INDEX, TPM_BOTTOMALIGN, TPM_CENTERALIGN, TPM_LEFTALIGN,
    TPM_NONOTIFY, TPM_RETURNCMD, TPM_RIGHTALIGN, TPM_TOPALIGN, TPM_VCENTERALIGN,
    TRACK_POPUP_MENU_FLAGS, WM_APP, WM_CLOSE, WM_NULL, WM_QUERYOPEN, WM_SYSCOMMAND, WNDCLASSEXW,
    WS_CAPTION, WS_EX_APPWINDOW, WS_MINIMIZEBOX, WS_SYSMENU,
};

use super::foreground;
use crate::state::AppState;

const CLASS: PCWSTR = w!("CopyBoardTaskbarButton");
/// tauri-build'in exe'ye gömdüğü uygulama simgesinin kaynak numarası.
const ICON_RESOURCE: usize = 32512;
/// Menüyü kapatan tıklama düğmenin kendisindeyse menü yeniden açılmasın.
const REOPEN_GUARD: Duration = Duration::from_millis(300);

const WM_OPEN_MENU: u32 = WM_APP + 1;
const WM_REMOVED: u32 = WM_APP + 2;

static APP: OnceLock<tauri::AppHandle> = OnceLock::new();
static BUTTON: AtomicIsize = AtomicIsize::new(0);
static MENU_OPEN: AtomicBool = AtomicBool::new(false);
static MENU_CLOSED_AT: Mutex<Option<Instant>> = Mutex::new(None);

/// Sürecin görev çubuğu kimliği. Kurucunun yazdığı Başlat menüsü kısayolu da bu kimliği
/// taşıyor; ikisi aynı olmazsa sabitlenen simge ile çalışan düğme YAN YANA iki simge olur.
/// İlk pencereden önce çağrılmalı.
pub fn set_identity(identifier: &str) {
    // SAFETY: süreç genelinde tek seferlik ayar; metin çağrı boyunca yaşıyor.
    if let Err(e) = unsafe { SetCurrentProcessExplicitAppUserModelID(&HSTRING::from(identifier)) } {
        log::warn!("görev çubuğu kimliği verilemedi: {e}");
    }
}

/// Düğmeyi gösterir ya da kaldırır. Herhangi bir thread'den.
pub fn set_visible(app: &tauri::AppHandle, visible: bool) {
    let _ = APP.set(app.clone());
    // Pencere, iletilerini işleyecek olan ana thread'de doğmalı.
    let _ = app.run_on_main_thread(move || {
        if !visible {
            remove();
        } else if let Err(e) = create() {
            log::error!("görev çubuğu düğmesi kurulamadı: {e}");
        }
    });
}

fn create() -> windows::core::Result<()> {
    if BUTTON.load(Ordering::Acquire) != 0 {
        return Ok(());
    }
    // SAFETY: sınıf ve pencere bu modülün; `window_proc` süreç boyunca yaşıyor.
    unsafe {
        let instance = HINSTANCE(GetModuleHandleW(None)?.0);
        let icon = |size: SYSTEM_METRICS_INDEX| {
            let px = GetSystemMetrics(size);
            let name = PCWSTR(ICON_RESOURCE as *const u16);
            LoadImageW(Some(instance), name, IMAGE_ICON, px, px, LR_DEFAULTCOLOR)
                .map(|h| HICON(h.0))
                .unwrap_or_default()
        };
        // Yeniden açılışta sınıf zaten kayıtlı; dönüş değeri o yüzden önemsiz.
        RegisterClassExW(&WNDCLASSEXW {
            cbSize: std::mem::size_of::<WNDCLASSEXW>() as u32,
            lpfnWndProc: Some(window_proc),
            hInstance: instance,
            hIcon: icon(SM_CXICON),
            hIconSm: icon(SM_CXSMICON),
            lpszClassName: CLASS,
            ..Default::default()
        });
        let hwnd = CreateWindowExW(
            WS_EX_APPWINDOW,
            CLASS,
            w!("CopyBoard"),
            WS_CAPTION | WS_SYSMENU | WS_MINIMIZEBOX,
            0,
            0,
            0,
            0,
            None,
            None,
            Some(instance),
            None,
        )?;
        BUTTON.store(hwnd.0 as isize, Ordering::Release);
        let _ = ShowWindow(hwnd, SW_SHOWMINNOACTIVE);
    }
    Ok(())
}

fn remove() {
    let raw = BUTTON.swap(0, Ordering::AcqRel);
    if raw != 0 {
        // SAFETY: pencereyi bu modül, bu thread'de kurdu.
        let _ = unsafe { DestroyWindow(HWND(raw as *mut core::ffi::c_void)) };
    }
}

/// Buradan iş YAPILMIYOR, yalnız kuyruğa bırakılıyor: ileti başka bir pencere çağrısının
/// içinden gelebiliyor, menü ise kendi modal döngüsünü çalıştırıyor.
unsafe extern "system" fn window_proc(hwnd: HWND, msg: u32, w: WPARAM, l: LPARAM) -> LRESULT {
    let post = |m: u32| {
        let _ = unsafe { PostMessageW(Some(hwnd), m, WPARAM(0), LPARAM(0)) };
        LRESULT(0)
    };
    match msg {
        // Düğmeye tıklandı (ya da Alt+Tab ile seçildi). 0 = "açılma".
        WM_QUERYOPEN => post(WM_OPEN_MENU),
        // Sağ tık → "Pencereyi kapat": alt dört bit Windows'un iç kullanımında.
        WM_SYSCOMMAND if w.0 as u32 & 0xFFF0 == SC_CLOSE => post(WM_REMOVED),
        WM_OPEN_MENU => {
            open_menu(hwnd);
            LRESULT(0)
        }
        WM_REMOVED => {
            removed_by_user();
            LRESULT(0)
        }
        // `taskkill`, kurulum araçları: "uygulama kapansın".
        WM_CLOSE => {
            if let Some(app) = APP.get() {
                app.exit(0);
            }
            LRESULT(0)
        }
        _ => unsafe { DefWindowProcW(hwnd, msg, w, l) },
    }
}

fn open_menu(hwnd: HWND) {
    let Some(app) = APP.get() else { return };
    if MENU_OPEN.swap(true, Ordering::AcqRel) {
        return; // menünün modal döngüsü ikinci isteği de dağıtıyor
    }
    let just_closed =
        MENU_CLOSED_AT.lock().unwrap().is_some_and(|at| at.elapsed() < REOPEN_GUARD);
    let mut chosen = None;
    if !just_closed {
        match crate::tray::build_menu(app) {
            Ok(menu) => chosen = track(hwnd, &menu),
            Err(e) => log::warn!("görev çubuğu menüsü kurulamadı: {e}"),
        }
        *MENU_CLOSED_AT.lock().unwrap() = Some(Instant::now());
    }
    MENU_OPEN.store(false, Ordering::Release);

    // Menü için öne geçen pencere Alt+Tab'da ikinci sıraya yerleşmesin.
    // SAFETY: canlı HWND; konum ve boyuta dokunulmuyor.
    let _ = unsafe {
        SetWindowPos(hwnd, Some(HWND_BOTTOM), 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE)
    };
    match chosen {
        Some(id) => crate::tray::handle_menu(app, &id),
        // Vazgeçildi: klavye görünmeyen bir pencerede kalmasın.
        None => foreground::give_to_user(),
    }
}

/// Menüyü gösterir, seçilen öğenin kimliğini döndürür. Menü kapanana dek dönmüyor.
fn track(hwnd: HWND, menu: &tauri::menu::Menu<tauri::Wry>) -> Option<String> {
    let hmenu = HMENU(menu.hpopupmenu().ok()? as *mut core::ffi::c_void);
    let (x, y, align) = anchor();
    // SAFETY: `menu` bu işlev boyunca yaşıyor, tanıtıcısı da onunla.
    unsafe {
        // Öne geçmeden açılan menü dışına tıklanınca kapanmıyor; sondaki boş ileti de aynı
        // belgelenmiş çözümün parçası (`TrackPopupMenuEx` açıklamaları).
        let _ = SetForegroundWindow(hwnd);
        let flags = align | TPM_RETURNCMD | TPM_NONOTIFY;
        let picked = TrackPopupMenuEx(hmenu, flags.0, x, y, hwnd, None).0 as u32;
        let _ = PostMessageW(Some(hwnd), WM_NULL, WPARAM(0), LPARAM(0));
        if picked == 0 {
            return None;
        }
        let at = (0..GetMenuItemCount(Some(hmenu))).find(|i| GetMenuItemID(hmenu, *i) == picked)?;
        menu.items().ok()?.get(at as usize).map(|item| item.id().as_ref().to_string())
    }
}

/// Menünün değeceği nokta ve yaslanacağı yön.
fn anchor() -> (i32, i32, TRACK_POPUP_MENU_FLAGS) {
    let mut cursor = POINT::default();
    let mut info =
        MONITORINFO { cbSize: std::mem::size_of::<MONITORINFO>() as u32, ..Default::default() };
    // SAFETY: çıktı parametreleri yerel; başarısızlıkta sıfırlar kalıyor.
    unsafe {
        let _ = GetCursorPos(&mut cursor);
        let _ = GetMonitorInfoW(MonitorFromPoint(cursor, MONITOR_DEFAULTTONEAREST), &mut info);
    }
    anchor_at(cursor, info.rcWork)
}

/// Görev çubuğu çalışma alanının DIŞINDA; imleç hangi kenarı aştıysa çubuk orada. Aşmadıysa
/// (klavyeyle seçildi, küçük önizlemeye tıklandı, çubuk kendini gizliyor) alt kenar.
fn anchor_at(cursor: POINT, work: RECT) -> (i32, i32, TRACK_POPUP_MENU_FLAGS) {
    if cursor.y < work.top {
        (cursor.x, work.top, TPM_CENTERALIGN | TPM_TOPALIGN)
    } else if cursor.x < work.left {
        (work.left, cursor.y, TPM_LEFTALIGN | TPM_VCENTERALIGN)
    } else if cursor.x >= work.right {
        (work.right, cursor.y, TPM_RIGHTALIGN | TPM_VCENTERALIGN)
    } else {
        (cursor.x, work.bottom, TPM_CENTERALIGN | TPM_BOTTOMALIGN)
    }
}

/// Kullanıcı düğmeyi görev çubuğundan kapattı. Uygulama çalışmaya devam ediyor; tercih
/// kalıcı ve geri dönüşü söyleniyor, yoksa düğme her açılışta geri gelirdi.
fn removed_by_user() {
    let Some(app) = APP.get() else { return };
    remove();
    let state = app.state::<AppState>();
    state.settings().set_show_taskbar_icon(false);
    crate::windows::emit_to(app, crate::windows::main_window::LABEL, "taskbar-icon-removed", ());
    let msg = crate::i18n::t(
        &state.store,
        "Görev çubuğu simgesi kaldırıldı. Ayarlar → Genel bölümünden geri açabilirsiniz.",
    );
    crate::windows::toast::show(app, &msg, "info");
}

#[cfg(test)]
mod tests {
    use super::*;

    const WORK: RECT = RECT { left: 0, top: 0, right: 1920, bottom: 1152 };

    #[test]
    fn menu_alttaki_cubugun_ustune_oturur() {
        let (x, y, align) = anchor_at(POINT { x: 700, y: 1180 }, WORK);
        assert_eq!((x, y), (700, 1152));
        assert_eq!(align, TPM_CENTERALIGN | TPM_BOTTOMALIGN);
    }

    #[test]
    fn imlec_cubukta_degilse_alt_kenar() {
        // Alt+Tab ile seçilince imleç ekranın herhangi bir yerinde olabilir.
        let (x, y, align) = anchor_at(POINT { x: 300, y: 200 }, WORK);
        assert_eq!((x, y), (300, 1152));
        assert_eq!(align, TPM_CENTERALIGN | TPM_BOTTOMALIGN);
    }

    #[test]
    fn yandaki_ve_ustteki_cubuk() {
        let left = RECT { left: 62, ..WORK };
        assert_eq!(anchor_at(POINT { x: 20, y: 400 }, left).0, 62);
        assert_eq!(anchor_at(POINT { x: 20, y: 400 }, left).2, TPM_LEFTALIGN | TPM_VCENTERALIGN);
        let right = RECT { right: 1858, ..WORK };
        assert_eq!(anchor_at(POINT { x: 1900, y: 400 }, right).0, 1858);
        assert_eq!(anchor_at(POINT { x: 1900, y: 400 }, right).2, TPM_RIGHTALIGN | TPM_VCENTERALIGN);
        let top = RECT { top: 48, ..WORK };
        assert_eq!(anchor_at(POINT { x: 900, y: 10 }, top).1, 48);
        assert_eq!(anchor_at(POINT { x: 900, y: 10 }, top).2, TPM_CENTERALIGN | TPM_TOPALIGN);
    }
}
