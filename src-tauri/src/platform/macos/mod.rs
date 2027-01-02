//! macOS'a özgü AppKit köprüleri.
//!
//! ## ⚠ Bu dosyadaki TEK kural
//!
//! **AppKit'in her çağrısı ana thread'den yapılır.** Tauri komutları (async ve sync)
//! async runtime'ın worker thread'inde koşar; `NSWindow` API'lerinden birine oradan
//! dokunmak süreci SIGTRAP ile öldürür:
//!
//! ```text
//! asi: libsystem_c.dylib  "Must only be used from the main thread"
//!      AppKit -[NSWindow _applyWindowLevelWithTagUpdateNeeded:]
//! ```
//!
//! (Spike-1'de ölçüldü — bkz. `docs/TAURI_SPIKE_RESULTS.md`, BULGU S1-a.)
//!
//! Bu yüzden dışarıya açılan her fonksiyon gövdesini [`on_main`] içinde çalıştırır.
//! Yeni bir AppKit çağrısı eklerken bu sarmalayıcıyı ATLAMAYIN.

pub mod hotkey_carbon;
pub mod paste;
pub mod scroll;
pub mod permissions;
pub mod audio_devices;
pub mod pasteboard;
pub mod power;

use std::sync::OnceLock;

use objc2::rc::Retained;
use objc2::runtime::{AnyClass, AnyObject, Bool, ClassBuilder, Sel};
use objc2::{sel, ClassType};
use objc2_app_kit::{
    NSApplication, NSApplicationActivationOptions, NSEvent, NSEventModifierFlags, NSEventType,
    NSPanel, NSRunningApplication, NSWindow, NSWindowCollectionBehavior, NSWindowStyleMask,
};
use objc2_foundation::{MainThreadMarker, NSProcessInfo};

/// Kapanışı ana thread'de çalıştırır ve sonucunu geri getirir.
fn on_main<F, T>(window: &tauri::WebviewWindow, f: F) -> Result<T, String>
where
    F: FnOnce() -> T + Send + 'static,
    T: Send + 'static,
{
    let (tx, rx) = std::sync::mpsc::channel();
    window
        .run_on_main_thread(move || {
            let _ = tx.send(f());
        })
        .map_err(|e| format!("run_on_main_thread: {e}"))?;
    rx.recv_timeout(std::time::Duration::from_secs(3))
        .map_err(|e| format!("ana thread yanıt vermedi: {e}"))
}

/// Ham `NSWindow`'u güvenle ödünç alır. Pointer'ı closure DIŞINA taşımak yerine
/// pencereyi klonlayıp içeride çözüyoruz — `*mut c_void` `Send` değil.
fn with_ns_window<F, T>(window: &tauri::WebviewWindow, f: F) -> Result<T, String>
where
    F: FnOnce(&NSWindow) -> T + Send + 'static,
    T: Send + 'static,
{
    let w = window.clone();
    on_main(window, move || -> Result<T, String> {
        let ptr = w.ns_window().map_err(|e| e.to_string())?;
        if ptr.is_null() {
            return Err("ns_window() null döndü".into());
        }
        // SAFETY: Tauri bize canlı bir NSWindow pointer'ı veriyor ve bu blok ana
        // thread'de, pencere yaşarken koşuyor.
        let ns: Retained<NSWindow> =
            unsafe { Retained::retain(ptr.cast()) }.ok_or("NSWindow retain başarısız")?;
        Ok(f(&ns))
    })?
}

/// Pencerenin CGWindowID'si.
///
/// macOS'ta `NSWindow.windowNumber` ile CGWindowID AYNI sayıdır, yani
/// ScreenCaptureKit'in `SCWindow.window_id`'siyle doğrudan karşılaştırılabilir.
/// Yakalama filtresi overlay'i BAŞLIKLA değil bununla ayıklıyor: uygulamanın her
/// penceresinin başlığı "CopyBoard" (bkz. `windows::build`) ve başlığa bakan bir
/// filtre CopyBoard'un kendi arayüzünü de akıştan siliyordu.
pub fn window_id(window: &tauri::WebviewWindow) -> Result<u32, String> {
    let number = with_ns_window(window, |ns| ns.windowNumber())?;
    // AppKit ekran aygıtı olmayan pencereye 0 ya da negatif veriyor. 0'ı sessizce
    // `0u32`ye çevirmek en kötü sonucu doğururdu: liste dolu görünür ama hiçbir
    // SCWindow'la eşleşmez, yani overlay dışlanmadan akışa girer.
    if number <= 0 {
        return Err(format!("pencerenin ekran aygıtı yok (windowNumber={number})"));
    }
    u32::try_from(number).map_err(|_| format!("pencere numarası CGWindowID değil: {number}"))
}

/// Hata ayıklama ölçümü: uygulama AKTİF mi, pencere KEY mi?
///
/// "İlk tıklama yutuluyor" raporunda tahmin yürütmemek için. Bir pencere key
/// değilse `mouseMoved` hiç almıyor (kullanıcının "renk göstergesi fareyi takip
/// etmiyor" dediği şey) ve ilk tıklama pencereyi uyandırmaya harcanıyor.
#[cfg(debug_assertions)]
pub fn focus_state(window: &tauri::WebviewWindow) -> Result<(bool, bool), String> {
    let mtm = MainThreadMarker::new().ok_or("ana thread değil")?;
    let active = NSApplication::sharedApplication(mtm).isActive();
    let key = with_ns_window(window, |ns| ns.isKeyWindow())?;
    Ok((active, key))
}

/// Sol fare düğmesi şu an basılı mı — `NSEvent.pressedMouseButtons` bit 0.
///
/// Ana thread gerektirmiyor; yakalama overlay'inin odak izleyicisi
/// (`capture::follow_cursor_focus`) kendi thread'inden soruyor. Sürükleme
/// sürerken key pencereyi değiştirmek sürüklenen pencereye blur gönderir.
pub fn left_mouse_down() -> bool {
    NSEvent::pressedMouseButtons() & 1 == 1
}

/// Basılı farenin altındaki pencereyi fareyle birlikte taşır; düğme bırakılınca biter.
///
/// Tauri'nin hazır yolu (`start_dragging`) AppKit'e O ANKİ olayı veriyor. İstek sayfadan
/// geldiği için o olay çoğu zaman basış değil, olay döngüsünü uyandıran ve yeri (0, 0) olan
/// bir olay: ana pencerenin köşesi imlecin altına sıçrıyordu. Basışı burada biz kuruyoruz.
pub fn drag_window(window: &tauri::WebviewWindow) -> Result<(), String> {
    with_ns_window(window, |ns| {
        // Kısa bir dokunuşta düğme, istek buraya gelmeden bırakılmış oluyor. AppKit o
        // bırakılışı görmez ve pencere imlece yapışırdı.
        if !left_mouse_down() {
            return;
        }
        let press = NSEvent::mouseEventWithType_location_modifierFlags_timestamp_windowNumber_context_eventNumber_clickCount_pressure(
            NSEventType::LeftMouseDown,
            ns.mouseLocationOutsideOfEventStream(),
            NSEventModifierFlags::empty(),
            NSProcessInfo::processInfo().systemUptime(),
            ns.windowNumber(),
            None,
            0,
            1,
            1.0,
        );
        if let Some(press) = press {
            ns.performWindowDragWithEvent(&press);
        }
    })
}

/// Hata ayıklama: hangi NSWindow key ve uygulamanın YERLİ panelleri (NSSavePanel
/// gibi) ne durumda. Webview listesi bunları göstermiyor; kaydetme paneli Return'ü
/// almadığında panelin hiç açılmadığını, açıldığını ama key olmadığını ya da key
/// olduğu hâlde tepki vermediğini ayırt etmek için.
#[cfg(debug_assertions)]
pub fn key_window_debug() -> String {
    let Some(mtm) = MainThreadMarker::new() else { return "ana thread değil".into() };
    let app = NSApplication::sharedApplication(mtm);
    let key = match app.keyWindow() {
        Some(w) => format!("key={:?} \"{}\"", w.class(), w.title()),
        None => "key=YOK".to_string(),
    };
    let paneller: Vec<String> = app
        .windows()
        .iter()
        .filter(|w| format!("{:?}", w.class()).contains("Panel"))
        .map(|w| format!("{:?}(görünür={}, key={})", w.class(), w.isVisible(), w.isKeyWindow()))
        .collect();
    format!(
        "{key}; paneller: {}",
        if paneller.is_empty() { "yok".to_string() } else { paneller.join(" ") }
    )
}

/// Hata ayıklama: açık bir NSSavePanel varsa dosya adı alanının değeri.
///
/// Panel uzak bir görünüm (`openAndSavePanelService`); sentetik bir tuş vuruşunun
/// ona ULAŞTIĞINI kanıtlamanın tek ucuz yolu, adı yazmadan önce ve sonra okumak.
#[cfg(debug_assertions)]
pub fn save_panel_name() -> Option<String> {
    let mtm = MainThreadMarker::new()?;
    let app = NSApplication::sharedApplication(mtm);
    app.windows()
        .iter()
        .find_map(|w| w.downcast_ref::<objc2_app_kit::NSSavePanel>().map(|p| p.nameFieldStringValue().to_string()))
}

/// `NSWindow.level` — Electron'un `'screen-saver'` / `'pop-up-menu'` seviyeleri.
pub fn set_ns_level(window: &tauri::WebviewWindow, level: isize) -> Result<(), String> {
    with_ns_window(window, move |ns| ns.setLevel(level))
}

/// Tüm Space'lerde görün, tam ekran uygulamaların üstünde dur, Cmd+Tab döngüsüne girme.
pub fn set_join_all_spaces(window: &tauri::WebviewWindow) -> Result<(), String> {
    with_ns_window(window, |ns| {
        ns.setCollectionBehavior(
            NSWindowCollectionBehavior::CanJoinAllSpaces
                | NSWindowCollectionBehavior::FullScreenAuxiliary
                | NSWindowCollectionBehavior::IgnoresCycle,
        )
    })
}

/// [`make_nonactivating_panel`]'in pencereyi çevirdiği `NSPanel` alt sınıfı.
fn nonactivating_panel_class() -> &'static AnyClass {
    static CLASS: OnceLock<&'static AnyClass> = OnceLock::new();
    *CLASS.get_or_init(|| {
        // `TaoWindow` bu ikisini kendi `focusable` ivar'ından cevaplıyordu. Sınıf
        // değişince o yöntemler gidiyor; pencere odak almamaya devam etsin diye burada.
        extern "C-unwind" fn refuse(_this: &AnyObject, _cmd: Sel) -> Bool {
            Bool::NO
        }
        let mut builder = ClassBuilder::new(c"CopyBoardNonactivatingPanel", NSPanel::class())
            .expect("CopyBoardNonactivatingPanel süreçte bir kez tanımlanır");
        // SAFETY: İkisi de NSWindow'da `-(BOOL)` imzalı; `Bool` onun karşılığı.
        unsafe {
            builder.add_method(sel!(canBecomeKeyWindow), refuse as extern "C-unwind" fn(_, _) -> _);
            builder.add_method(sel!(canBecomeMainWindow), refuse as extern "C-unwind" fn(_, _) -> _);
        }
        builder.register()
    })
}

/// Pencereyi odak almayan bir `NSPanel`'e çevirir — başka bir uygulamanın TAM EKRAN
/// Space'inde görünebilmesinin yolu.
///
/// ## Neden
///
/// macOS, arka plandaki bir uygulamanın sıradan `NSWindow`'unu tam ekran bir uygulamanın
/// Space'ine almıyor; `CanJoinAllSpaces` + `FullScreenAuxiliary` tek başına yetmiyor.
/// Pencere "gösteriliyor" (`isVisible` = YES) ama kullanıcının baktığı yerde değil:
/// tam ekranda Cmd+Shift+V hızlı yapıştırı açmıyor gibi görünüyordu (kullanıcı raporu).
/// Spotlight benzeri araçlar bu yüzden `NonactivatingPanel` biçimli bir `NSPanel`
/// kullanıyor — Electron'un `type: 'panel'`ı da öyle. O biçim biti YALNIZ `NSPanel`
/// örneklerinde geçerli.
///
/// ## Nasıl
///
/// tao pencereyi kendi `NSWindow` alt sınıfıyla (`TaoWindow`) kuruyor, sınıf seçtirmiyor.
/// Nesnenin sınıfı `object_setClass` ile bir `NSPanel` alt sınıfına çevriliyor
/// (tauri-nspanel'in de yolu), ama yalnız güvenli olduğu bilinen durumda:
///
/// - Sınıf `TaoWindow` ya da onun KVO kılıfı (`NSKVONotifying_TaoWindow`) olmalı. WebKit
///   pencereyi KVO ile izlediği için webview'lı bir pencerede gerçek sınıf ikincisi.
///   Bilinmeyen bir sınıfın ivar düzenini ve ezdiği yöntemleri bilemeyiz.
/// - Yeni sınıfın örnek boyutu eskisinden BÜYÜK olamaz: nesne eski boyutta ayrıldı.
///   (`TaoWindow` bir `focusable` ivar'ı taşıyor, panel sınıfı hiç ivar eklemiyor.)
/// - `TaoWindow`'un ezdiği yöntemler: `canBecomeKeyWindow` / `canBecomeMainWindow`
///   panel sınıfında NO ile karşılanıyor; `sendEvent:` (pencereyi arka plandan sürükleme)
///   bu pencerelerde kullanılmıyor. Çevrilen pencerede tao'nun `set_focusable`ı
///   ÇAĞRILMAMALI — o, artık sınıfta olmayan ivar'a adıyla yazıyor.
///
/// Koşul tutmazsa pencereye dokunulmaz ve hata döner; eski davranış sürer.
pub fn make_nonactivating_panel(window: &tauri::WebviewWindow) -> Result<(), String> {
    with_ns_window(window, |ns| -> Result<(), String> {
        let panel = nonactivating_panel_class();
        let obj: &AnyObject = ns;
        let current = obj.class();
        if std::ptr::eq(current, panel) {
            return Ok(());
        }
        let base = if current.name().to_bytes().starts_with(b"NSKVONotifying_") {
            current.superclass()
        } else {
            Some(current)
        };
        if base.map(|c| c.name()) != Some(c"TaoWindow") {
            return Err(format!("beklenmeyen pencere sınıfı {:?}", current.name()));
        }
        if panel.instance_size() > current.instance_size() {
            return Err(format!(
                "panel sınıfı ({} bayt) pencereden ({} bayt) büyük",
                panel.instance_size(),
                current.instance_size()
            ));
        }
        // SAFETY: Ana thread'deyiz, pencere canlı; sınıf ve boyut yukarıda doğrulandı.
        unsafe { objc2::ffi::object_setClass(obj as *const AnyObject as *mut AnyObject, panel) };
        // NSPanel'in varsayılanı `hidesOnDeactivate = YES`. CopyBoard hemen her zaman
        // arka planda olduğu için panel kendiliğinden gizlenirdi; açıkça kapatılıyor.
        ns.setHidesOnDeactivate(false);
        ns.setStyleMask(ns.styleMask() | NSWindowStyleMask::NonactivatingPanel);
        Ok(())
    })?
}

/// Pencere, kullanıcının ŞU AN baktığı Space'te mi? Görünür bir pencere için bu,
/// "ekranda gerçekten görünüyor mu" demek; `isVisible` başka bir Space'te kalmış
/// pencereye de YES diyor.
pub fn is_on_active_space(window: &tauri::WebviewWindow) -> Result<bool, String> {
    with_ns_window(window, |ns| ns.isOnActiveSpace())
}

/// Pencereyi diğer pencerelerin üstüne getirir (Electron `moveTop()`).
pub fn order_front(window: &tauri::WebviewWindow) -> Result<(), String> {
    with_ns_window(window, |ns| ns.orderFrontRegardless())
}

/// Pencereyi ODAK ALMADAN gösterir (Electron `showInactive()`).
///
/// tao'nun `set_visible(true)`i `makeKeyAndOrderFront` çağırıyor — pencere key olur,
/// CopyBoard aktif uygulama olur, kullanıcının yazdığı alan odağı kaybeder.
/// `orderFrontRegardless` pencereyi görünür kılıp öne getirir ama key YAPMAZ.
pub fn show_inactive(window: &tauri::WebviewWindow) -> Result<(), String> {
    with_ns_window(window, |ns| ns.orderFrontRegardless())
}

/// OS görünümü koyu mu — pencere olmadan, `NSApp.effectiveAppearance` üzerinden.
/// Ana thread dışından çağrılırsa `None` (AppKit kuralı).
pub fn os_prefers_dark_hint() -> Option<bool> {
    // Ana thread dışından `None` dönüyor ve çağıran taraf bunu "okunamadı" sanıp
    // KOYU varsayıyor (`os_prefers_dark`: `unwrap_or(true)`) — açık temalı bir
    // makinede ilk pencere koyu açılırdı. Sessiz kalmasın.
    let Some(mtm) = MainThreadMarker::new() else {
        log::warn!("os_prefers_dark_hint ana thread dışından çağrıldı — tercih okunamadı");
        return None;
    };
    let app = NSApplication::sharedApplication(mtm);
    let name = app.effectiveAppearance().name();
    Some(name.to_string().contains("Dark"))
}

/// `vibrancy: 'under-window'` + `visualEffectState: 'active'` karşılığı.
pub fn apply_vibrancy(window: &tauri::WebviewWindow) -> Result<(), String> {
    let w = window.clone();
    on_main(window, move || {
        use window_vibrancy::{apply_vibrancy, NSVisualEffectMaterial, NSVisualEffectState};
        apply_vibrancy(
            &w,
            NSVisualEffectMaterial::UnderWindowBackground,
            Some(NSVisualEffectState::Active),
            None,
        )
        .map_err(|e| e.to_string())
    })?
}

/// `app.focus({ steal: true })`. Pencereye bağlı değil, ama yine de ana thread ister —
/// bu yüzden çağrı bir `dispatch_async`'e sarılıyor.
pub fn activate_ignoring_other_apps() {
    let Some(mtm) = MainThreadMarker::new() else {
        // Ana thread'de değiliz; AppKit'e dokunmak yasak (bkz. dosya başı).
        log::warn!("activate_app ana thread dışından çağrıldı — atlandı");
        return;
    };
    // ── Neden İKİ yol ────────────────────────────────────────────────────
    //
    // `activateIgnoringOtherApps` macOS 14'ten beri kullanımdan kalkmış durumda ve
    // yeni sürümlerde çoğu zaman YOK SAYILIYOR: sistem, arka plandaki bir uygulamanın
    // odağı kendiliğinden çalmasını engelliyor. Ölçümde bu, yakalama overlay'inin
    // aralıklı olarak aktif olamamasına yol açtı — kullanıcı ilk tıklamasını
    // pencereyi uyandırmaya harcıyordu ve fare imleci bile takip etmiyordu.
    //
    // Belgelenen güncel yol `NSRunningApplication.activate(options:)`. Eski çağrı
    // da bırakıldı: ikisi birlikte hem yeni hem eski sürümleri kapsıyor ve
    // ikisinin de yan etkisi yok.
    let running = NSRunningApplication::currentApplication();
    running.activateWithOptions(NSApplicationActivationOptions::ActivateAllWindows);

    let app = NSApplication::sharedApplication(mtm);
    #[allow(deprecated)]
    app.activateIgnoringOtherApps(true);
}

/// OS koyu temada mı? `theme: 'system'` bunun üzerine kurulu.
pub fn os_prefers_dark(window: &tauri::WebviewWindow) -> bool {
    window
        .theme()
        .map(|t| matches!(t, tauri::Theme::Dark))
        .unwrap_or(true)
}
