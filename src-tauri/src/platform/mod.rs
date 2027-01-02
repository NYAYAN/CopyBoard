//! İşletim sistemine özgü, Tauri'nin kapsamadığı davranışlar.
//!
//! Her modül `cfg` ile korunuyor ve dışarıya AYNI imzayı sunuyor; çağıran taraf
//! `#[cfg]` yazmıyor. Desteklenmeyen platformda çağrılar sessizce başarısız olur
//! (`Err`) — bu davranışlar iyileştirme, ön koşul değil.

#[cfg(target_os = "macos")]
pub mod macos;

#[cfg(target_os = "windows")]
pub mod windows;

/// Electron `BrowserWindow.setAlwaysOnTop(win, level)` seviyeleri.
///
/// Tauri'nin `set_always_on_top(true)`'su macOS'ta yalnız `NSFloatingWindowLevel` (3)
/// verir; CopyBoard'un overlay'i, widget'ı, toast'ı ve hızlı yapıştırı bunun çok
/// üstünde durmak zorunda.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum WindowLevel {
    /// Electron `'screen-saver'` — widget, toast, hızlı yapıştır, ana pencere.
    ScreenSaver,
    /// Electron `'pop-up-menu'` — yakalama overlay'i.
    PopUpMenu,
}

impl WindowLevel {
    /// macOS `NSWindow.level` karşılığı.
    pub fn ns_level(self) -> isize {
        match self {
            WindowLevel::ScreenSaver => 1000, // NSScreenSaverWindowLevel
            WindowLevel::PopUpMenu => 101,    // NSPopUpMenuWindowLevel
        }
    }
}

/// `f`'yi kendi autorelease pool'u içinde çalıştırır; macOS dışında doğrudan çağırır.
///
/// ## Neden var — SONSUZ DÖNGÜLÜ arka plan thread'leri için ŞART
///
/// `std::thread` ile açılan bir thread'in autorelease pool'u yok. Objective-C'ye ilk
/// dokunduğunda çalışma zamanı ona ÖRTÜK bir pool kuruyor ve o pool ancak THREAD
/// BİTİNCE boşalıyor. Hiç bitmeyen bir yoklama döngüsünde bu, her turda üretilen
/// her otomatik-bırakılan nesnenin süreç ömrü boyunca birikmesi demek.
///
/// Ölçüldü (4 gün açık kalan release, `heap`): 52.460.975 `NSConcreteValue`
/// (2,5 GB) ve onları tutan 103.898 `@autoreleasepool content` sayfası (426 MB);
/// toplam ~3 GB'ın %95'i sıkıştırılmış — bir kez ayrılmış, bir daha dokunulmamış.
/// Kaynak, 30 ms'de bir pencere sorgusu yapan isabet testi döngüsüydü. Etkinlik
/// Monitörü 3,2 GB gösteriyordu; RSS yalnız 25 MB olduğu için `ps` göremiyordu.
///
/// Kural: sonsuz döngüde Objective-C'ye (tao/wry pencere çağrıları dahil) dokunan
/// her arka plan thread'i, HER TURUNU buna sarmalı.
pub fn autoreleasepool<T>(f: impl FnOnce() -> T) -> T {
    #[cfg(target_os = "macos")]
    {
        objc2::rc::autoreleasepool(|_| f())
    }
    #[cfg(not(target_os = "macos"))]
    {
        f()
    }
}

/// Pencereyi verilen seviyeye çıkarır. macOS dışında `always_on_top` zaten yeterli.
pub fn set_window_level(window: &tauri::WebviewWindow, level: WindowLevel) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        macos::set_ns_level(window, level.ns_level())
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = level;
        window.set_always_on_top(true).map_err(|e| e.to_string())
    }
}

/// Pencerenin TÜM masaüstlerinde ve tam ekran uygulamaların ÜSTÜNDE görünmesi.
///
/// Tauri'nin `set_visible_on_all_workspaces` çağrısı macOS'ta `fullScreenAuxiliary`
/// bayrağını set etmiyor (tauri#11488), bu yüzden `collectionBehavior` elle yazılıyor.
pub fn join_all_spaces(window: &tauri::WebviewWindow) -> Result<(), String> {
    window
        .set_visible_on_all_workspaces(true)
        .map_err(|e| e.to_string())?;
    #[cfg(target_os = "macos")]
    {
        macos::set_join_all_spaces(window)?;
    }
    Ok(())
}

/// Pencereyi odak almayan bir panele çevirir ki TAM EKRAN uygulamaların üstünde de
/// görünebilsin. `join_all_spaces` tek başına macOS'ta buna yetmiyor (ayrıntı:
/// `macos::make_nonactivating_panel`). Diğer platformlarda karşılığı yok, no-op.
pub fn make_nonactivating_panel(window: &tauri::WebviewWindow) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        macos::make_nonactivating_panel(window)
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = window;
        Ok(())
    }
}

/// Pencere kullanıcının o an baktığı masaüstünde mi? Space kavramı yalnız macOS'ta
/// var; diğer platformlarda — ve sorulamazsa — `true`.
pub fn is_on_active_space(window: &tauri::WebviewWindow) -> bool {
    #[cfg(target_os = "macos")]
    {
        macos::is_on_active_space(window).unwrap_or(true)
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = window;
        true
    }
}

/// Pencerenin EKRAN YAKALAMA kimliği (macOS'ta CGWindowID). Yalnız macOS'ta
/// anlamlı; başka platformda `None` — Windows'ta overlay `WDA_EXCLUDEFROMCAPTURE`
/// ile zaten karelere hiç girmiyor.
pub fn capture_window_id(window: &tauri::WebviewWindow) -> Option<u32> {
    #[cfg(target_os = "macos")]
    {
        match macos::window_id(window) {
            Ok(id) => Some(id),
            Err(e) => {
                log::warn!("{}: CGWindowID okunamadı: {e}", window.label());
                None
            }
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = window;
        None
    }
}

/// Pencereyi diğer (aynı seviyedeki) pencerelerin ÖNÜNE getirir.
///
/// Electron her `setAlwaysOnTop(…, 'screen-saver', 1)` çağrısının ardından `moveTop()`
/// da çağırıyordu — seviyeyi ayarlamak pencereyi aynı seviyedeki diğer topmost
/// pencerelerin önüne GETİRMİYOR. Bu olmadan widget, toast ve hızlı yapıştır başka bir
/// topmost pencerenin altında kalabiliyor.
pub fn order_front(window: &tauri::WebviewWindow) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        macos::order_front(window)
    }
    #[cfg(target_os = "windows")]
    {
        // `set_always_on_top(true)` tao'da bayrak FARKI olarak uygulanıyor: pencere
        // zaten topmost ise hiçbir şey gönderilmiyor, yani `moveTop()` karşılığı
        // değildi. `SetWindowPos(HWND_TOPMOST, SWP_NOACTIVATE)` topmost bandın
        // EN ÖNÜNE taşıyor — odağa dokunmadan.
        windows::order_front(window)
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        window.set_always_on_top(true).map_err(|e| e.to_string())
    }
}

/// Pencereyi ODAK ÇALMADAN gösterir — Electron `showInactive()`.
///
/// Tauri'nin `show()`u macOS'ta `makeKeyAndOrderFront`, Windows'ta aktive eden bir
/// `ShowWindow` yapıyor. Widget gibi yüzen bir araç kullanıcının yazdığı alandan odağı
/// almamalı: açılışta, ayardan açılınca ve her yakalama bitiminde odak kayboluyordu.
pub fn show_inactive(window: &tauri::WebviewWindow) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        macos::show_inactive(window)
    }
    #[cfg(target_os = "windows")]
    {
        windows::show_inactive(window)
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        window.show().map_err(|e| e.to_string())
    }
}

/// OS görünümü koyu mu — PENCERE OLMADAN. İlk pencere kurulurken `Window::theme()`
/// soracak bir pencere yok; `theme: 'system'` ilk karede doğru renkle açılabilsin diye
/// OS'a doğrudan soruluyor. Bilinemiyorsa `None`.
pub fn os_prefers_dark_hint() -> Option<bool> {
    #[cfg(target_os = "macos")]
    {
        macos::os_prefers_dark_hint()
    }
    #[cfg(target_os = "windows")]
    {
        windows::theme::os_prefers_dark()
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        None
    }
}

/// macOS'ta Dock simgesini gizler (Electron `app.dock.hide()`).
pub fn hide_dock(app: &tauri::AppHandle) {
    #[cfg(target_os = "macos")]
    {
        let _ = app.set_activation_policy(tauri::ActivationPolicy::Accessory);
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = app;
    }
}

/// Uygulamayı öne getirir (Electron `app.focus({ steal: true })`).
///
/// Dock gizli olduğu için (accessory app) `show()` + `focus()` tek başına CopyBoard'u
/// aktif uygulama yapmaya yetmez ve yeni pencere odağı hemen kaybedebilir.
pub fn activate_app() {
    #[cfg(target_os = "macos")]
    {
        macos::activate_ignoring_other_apps();
    }
}

/// Sol fare düğmesi basılı mı? Yakalama overlay'inin odak izleyicisi sürükleme
/// sürerken odağı DEĞİŞTİRMEMEK için soruyor. Windows'ta odak modeli farklı
/// (fare olayları key'e bakmadan imlecin altındaki pencereye gidiyor) ve izleyici
/// orada koşmuyor; `false` yeterli.
pub fn left_mouse_down() -> bool {
    #[cfg(target_os = "macos")]
    {
        macos::left_mouse_down()
    }
    #[cfg(not(target_os = "macos"))]
    {
        false
    }
}

// ── Pano ─────────────────────────────────────────────────────────────────────
// Her iki platformda da aynı üç soru: değişti mi, gizli mi, metni ne.

/// Pano her değiştiğinde artan sayaç. Değişmediyse içeriği okumaya gerek yok.
pub fn clipboard_change_count() -> i64 {
    #[cfg(target_os = "macos")]
    { macos::pasteboard::change_count() }
    #[cfg(target_os = "windows")]
    { windows::clipboard_formats::change_count() }
    #[cfg(all(unix, not(target_os = "macos")))]
    { 0 }
}

/// İçerik bir parola yöneticisi tarafından "geçmişe alma" diye işaretlenmiş mi?
///
/// Metni OKUMADAN ÖNCE sorulur. Tespit çalışmıyorsa `false` döner — yani yakalamaya
/// devam ederiz. Bu bilinçli bir seçim: desteklenmeyen bir yapı, korumayı kaybeder
/// ama pano geçmişini komple bozmaz.
pub fn clipboard_is_concealed() -> bool {
    #[cfg(target_os = "macos")]
    { macos::pasteboard::is_concealed() }
    #[cfg(target_os = "windows")]
    { windows::clipboard_formats::is_concealed() }
    #[cfg(all(unix, not(target_os = "macos")))]
    { false }
}

pub fn clipboard_read_text() -> Option<String> {
    clipboard_try_read_text().ok().flatten()
}

/// Panoyu o an başka bir program açık tutuyor; içerik okunamadı.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ClipboardBusy;

/// `clipboard_read_text`, ama "panoda metin yok" ile "okunamadı"yı ayırarak. Kilitlenen
/// bir pano yalnız Windows'ta var.
pub fn clipboard_try_read_text() -> Result<Option<String>, ClipboardBusy> {
    #[cfg(target_os = "macos")]
    { Ok(macos::pasteboard::read_text()) }
    #[cfg(target_os = "windows")]
    { windows::clipboard::read_text().map_err(|_| ClipboardBusy) }
    #[cfg(all(unix, not(target_os = "macos")))]
    { Ok(arboard::Clipboard::new().ok().and_then(|mut c| c.get_text().ok())) }
}

/// Pano yazımını doğru thread'de koşturur.
///
/// macOS'ta NSPasteboard AppKit'e dokunuyor → ana thread. Windows'ta ise ÇAĞIRANIN
/// thread'i (komutlar `async`, yani worker): pano başka bir programdayken yazım 1,5 sn'ye
/// kadar bekliyor ve ana thread'de beklemek bütün pencereleri ve kısayolları dondururdu.
pub fn on_clipboard_thread(app: &tauri::AppHandle, write: impl FnOnce() + Send + 'static) {
    #[cfg(target_os = "windows")]
    {
        let _ = app;
        write();
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = app.run_on_main_thread(write);
    }
}

/// Metni panoya yazar. Sonuç yok sayılmamalı: yazılamadıysa panoda hâlâ ESKİ içerik
/// durur ve "kopyalandı" demek kullanıcıya yanlış şeyi yapıştırtır.
pub fn clipboard_write_text(text: &str) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    { if macos::pasteboard::write_text(text) { Ok(()) } else { Err("pano yazımı reddetti".into()) } }
    #[cfg(target_os = "windows")]
    { windows::clipboard::write_text(text) }
    #[cfg(all(unix, not(target_os = "macos")))]
    { arboard::Clipboard::new().and_then(|mut c| c.set_text(text.to_string())).map_err(|e| e.to_string()) }
}

/// Panoya PNG görseli yazar.
///
/// macOS'ta veri olarak (`NSPasteboard.setData`), bkz. `macos::pasteboard::write_png`
/// — arboard'ın NSImage yolu her kopyada piksel tamponunu süreçte bırakıyordu.
/// Windows'ta da kendi yolumuz: arboard'ın yazımı uzun resimlerde yarıda kalıyordu
/// (bkz. `windows::clipboard`).
pub fn clipboard_write_png(png: &[u8]) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    { macos::pasteboard::write_png(png) }
    #[cfg(target_os = "windows")]
    { windows::clipboard::write_png(png) }
    #[cfg(all(unix, not(target_os = "macos")))]
    { clipboard_write_png_arboard(png) }
}

/// arboard yolu: Linux'ta üretim; macOS'ta yalnız sızıntı testinin kontrol kolu
/// (`commands::capture::pano_gorsel_sizinti_testleri`).
#[cfg(any(all(unix, not(target_os = "macos")), all(test, target_os = "macos")))]
pub fn clipboard_write_png_arboard(png: &[u8]) -> Result<(), String> {
    let img = image::load_from_memory(png).map_err(|e| format!("görüntü çözülemedi: {e}"))?;
    let rgba = img.to_rgba8();
    let (w, h) = (rgba.width() as usize, rgba.height() as usize);
    arboard::Clipboard::new()
        .and_then(|mut c| {
            c.set_image(arboard::ImageData {
                width: w,
                height: h,
                bytes: std::borrow::Cow::Owned(rgba.into_raw()),
            })
        })
        .map_err(|e| format!("panoya yazılamadı: {e}"))
}

// ── Yapıştırma ───────────────────────────────────────────────────────────────

/// Odaktaki uygulamaya Cmd/Ctrl+V gönderir.
pub fn send_paste() {
    #[cfg(target_os = "macos")]
    macos::paste::send_paste();
    #[cfg(target_os = "windows")]
    windows::paste::send_paste();
}

/// Yapıştırılacak uygulamayı hatırla (macOS'ta anlamlı).
pub fn note_front_app() {
    #[cfg(target_os = "macos")]
    macos::paste::note_front_app();
    #[cfg(target_os = "windows")]
    windows::paste::note_front_app();
}

/// Öndeki hâlâ `from` ise klavyeyi ondan önceki pencereye bırakır.
///
/// `own`: açık duran normal penceremiz. Önceki pencere o da olabilir; o zaman başka bir
/// uygulama onun önüne fırlamamalı.
pub fn give_focus_back(from: &tauri::WebviewWindow, own: Option<&tauri::WebviewWindow>) {
    #[cfg(target_os = "windows")]
    windows::give_focus_back(from, own);
    #[cfg(target_os = "macos")]
    {
        let _ = from;
        // Hangisinin önce geldiği burada bilinmiyor; penceremiz açıksa dokunma.
        if own.is_none() {
            macos::paste::give_focus_back();
        }
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    let _ = (from, own);
}

/// Yapıştırma için gereken izin var mı? macOS dışında her zaman `true`.
pub fn can_paste(prompt: bool) -> bool {
    #[cfg(target_os = "macos")]
    { macos::permissions::is_trusted_accessibility(prompt) }
    #[cfg(not(target_os = "macos"))]
    { let _ = prompt; true }
}

/// Uyku/ekran-kilidi bildirimlerini bağlar (Electron `powerMonitor`).
pub fn install_power_observers(app: &tauri::AppHandle) {
    #[cfg(target_os = "macos")]
    macos::power::install(app);
    #[cfg(target_os = "windows")]
    windows::power::install(app);
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    let _ = app;
}

// ── Sentetik fare tekerleği (kaydırmalı yakalamada otomatik kaydırma) ────────
//
// Sayfayı UYGULAMA çeviriyor: eşleştirici kare başına bölgenin ~%42'sinden fazla
// kaymayı izleyemiyor ve bunu kullanıcıdan "yavaş kaydır" diye istemek görünmez bir
// beceri talebiydi (A18). Tekerleği biz çevirince adım bizim denetimimizde.
//
// ⚠ KOORDİNAT UZAYI platforma göre değişiyor ve çağıran taraf bunu bilmek zorunda:
// Windows'ta `GetCursorPos` FİZİKSEL piksel, macOS'ta `CGEvent` MANTIKSAL nokta
// veriyor. [`screen_rect`] dönüşümü tek yerde tutuyor.

/// Bir pencerenin istemci alanı, imleçle aynı uzayda.
pub enum Client {
    Gone,
    Hidden,
    /// `scale`: pencerenin bir mantıksal pikseli o uzayda kaç birim.
    Shown { x: f64, y: f64, scale: f64 },
}

/// İmlecin ekran konumu — platformun kendi uzayında (bkz. yukarıdaki uyarı).
pub fn cursor_pos() -> Option<(f64, f64)> {
    #[cfg(target_os = "windows")]
    { windows::scroll::cursor_pos() }
    #[cfg(target_os = "macos")]
    { macos::scroll::cursor_pos() }
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    { None }
}

pub fn set_cursor_pos(x: f64, y: f64) -> bool {
    #[cfg(target_os = "windows")]
    { windows::scroll::set_cursor_pos(x, y) }
    #[cfg(target_os = "macos")]
    { macos::scroll::set_cursor_pos(x, y) }
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    { let _ = (x, y); false }
}

/// Tekerleği `notches` tık çevirir. POZİTİF = yukarı, NEGATİF = aşağı.
///
/// Bir tıkın kaç piksel ettiği uygulamaya ve kullanıcı ayarına bağlı; çağıran taraf
/// bunu ÖLÇÜP adımını ona göre kuruyor (bkz. autoscroll.js). İşaretin
/// macOS'ta ters çıkma ihtimali de aynı ölçümle kapanıyor: ilk adım kıpırdatmazsa
/// ters yön deneniyor.
pub fn scroll_wheel(notches: i32) {
    #[cfg(target_os = "windows")]
    { windows::scroll::wheel(notches) }
    #[cfg(target_os = "macos")]
    { macos::scroll::wheel(notches) }
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    { let _ = notches; }
}

/// Ses giriş aygıtları. macOS dışında boş — orada seçim henüz yazılmadı.
pub fn audio_inputs() -> Vec<serde_json::Value> {
    #[cfg(target_os = "macos")]
    {
        macos::audio_devices::list()
            .into_iter()
            .filter_map(|d| serde_json::to_value(d).ok())
            .collect()
    }
    #[cfg(not(target_os = "macos"))]
    { Vec::new() }
}
