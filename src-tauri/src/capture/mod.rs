//! Ekran yakalama servisi — `src/main/services/capture-service.js`'in karşılığı.
//!
//! ## Sıra: overlay'ler ÖNCE
//!
//! Her monitörün overlay penceresi HEMEN açılıyor, böylece pencere kurulumu ve sayfa
//! yüklemesi yakalamalarla PARALEL yürüyor — karartma, yakala-sonra-yükle sırasının
//! toplamı yerine ikisinden geç olanı kadar sonra beliriyor. Overlay, kendi ekran
//! görüntüsü gelene dek tamamen şeffaf olduğu için, zaten ekranda olması yakalanan
//! görüntüyü kirletemiyor.
//!
//! Windows'ta pencereler oturumlar arasında YAŞIYOR (`windows::capture_pool`): basışta
//! kurulacak bir şey yok, yakalama hemen başlıyor ve overlay kare boyanınca gösteriliyor.
//!
//! ## Kare teslimi
//!
//! Electron `webContents.send('capture-screen', pngBuffer, …)` ile itiyordu. Tauri'nin
//! `emit`'i JSON serialize ediyor — 3,6 MB'lık bir PNG, ~15 MB'lık sayı dizisine
//! dönerdi. Bunun yerine METADATA itiliyor, renderer da kareyi `invoke` ile ÇEKİYOR
//! ([`take_capture_frame`]); `tauri::ipc::Response` ham bayt döndürüyor. Windows'ta kare
//! sıkıştırılmıyor ve paylaşılan bellekten geçiyor ([`share_capture_frame`]).
//! `api-tauri.js` bu iki adımı birleştirip `onCaptureScreen`'in eski imzasını koruyor.

// Video kaydı ve kaydırma akışı platform başına ayrı dosyada, AYNI modül adı ve aynı
// imzalarla: `commands/record.rs` hangi platformda olduğunu bilmiyor.
#[cfg(target_os = "macos")]
pub mod recorder;
#[cfg(target_os = "macos")]
pub mod mixer;
#[cfg(target_os = "macos")]
pub mod writer;
#[cfg(target_os = "windows")]
#[path = "recorder_win.rs"]
pub mod recorder;
/// Windows kaydının parçaları: MP4 yazıcı (Media Foundation) ve ses (WASAPI).
#[cfg(target_os = "windows")]
pub mod mf_reader;
#[cfg(target_os = "windows")]
pub mod mf_writer;
#[cfg(target_os = "windows")]
pub mod wasapi;
pub mod screenshot;
#[cfg(target_os = "macos")]
pub mod scroll_stream;
#[cfg(target_os = "windows")]
#[path = "scroll_stream_win.rs"]
pub mod scroll_stream;

use std::collections::{HashMap, HashSet};
use std::sync::Mutex;

use serde::Serialize;
use tauri::Manager;

use crate::geom;
use crate::state::AppState;

/// Aynı anda kaç monitör yakalanacak. Yeterince paralel ki karartma hızlı belirsin,
/// ama sınırlı ki tepe bellek monitör sayısıyla karesel büyümesin.
const CONCURRENCY: usize = 2;

/// Kayıt durdurmanın hangi aşamasında olduğumuz. Durdurma üç bloklayıcı adım
/// (yakalamayı kapat → sesi kapat → mux'u tamamla) ve biri takılırsa panel hiç
/// açılmıyor. Uzayan durdurmada gösterilen uyarı bunu SÖYLÜYOR ki kullanıcı günlüğe
/// bakmadan hangi adımda kalındığını iletebilsin.
static STOP_PHASE: std::sync::atomic::AtomicU8 = std::sync::atomic::AtomicU8::new(0);

pub fn set_stop_phase(phase: u8) {
    STOP_PHASE.store(phase, std::sync::atomic::Ordering::Release);
}

pub fn stop_phase_name() -> &'static str {
    match STOP_PHASE.load(std::sync::atomic::Ordering::Acquire) {
        1 => "ekran yakalama kapatılıyor",
        2 => "ses kapatılıyor",
        3 => "video dosyası yazılıyor",
        4 => "bitti",
        _ => "başlıyor",
    }
}

/// Ölçüm: son `begin` anı. `deliver` ve renderer'ın `snip-painted` bildirimi buna göre
/// "+ms" yazar (docs/PERF_WINDOWS.md). Yalnız günlük; davranışı etkilemez.
static CAPTURE_T0: Mutex<Option<std::time::Instant>> = Mutex::new(None);

pub fn elapsed_since_begin_ms() -> Option<u128> {
    CAPTURE_T0.lock().unwrap().map(|t| t.elapsed().as_millis())
}

#[derive(Default)]
pub struct CaptureState {
    /// Overlay etiketi → kapladığı monitör. `snip_ready` gösterimden sonra dikdörtgeni
    /// yeniden uygular ve gerçekleşen konumu günlükler (çok monitör tanısı).
    overlays: Mutex<HashMap<String, geom::MonitorInfo>>,
    /// Pencere etiketi → o pencereye ait kare.
    frames: Mutex<HashMap<String, screenshot::Frame>>,
    /// Pencere etiketi → kaç kez yeniden yakalama istendi.
    retries: Mutex<HashMap<String, u32>>,
    /// Pencere etiketi → sayfasıyla el sıkışmanın durumu. Bkz. [`deliver`].
    pages: Mutex<HashMap<String, Handshake>>,
    /// Bu oturumda kullanıcıya gerçekten gösterilen overlay'ler.
    shown: Mutex<HashSet<String>>,
    /// Oturum sayacı: `begin` ve `finish` artırıyor. Geç biten bir yakalama thread'i ya
    /// da bekçi kendi oturumu kapandıysa bunu görüp sonraki oturuma dokunmuyor.
    session: std::sync::atomic::AtomicU64,
    /// Odak izleyicisinin nesli. `start` artırıp kendi değerini izleyiciye veriyor,
    /// `finish` yine artırıyor; değer değişince izleyici çıkıyor. Bkz.
    /// [`follow_cursor_focus`].
    focus_gen: std::sync::atomic::AtomicU64,
}

/// Bir overlay sayfasıyla el sıkışmanın durumu — TEK kilit altında.
///
/// `ready` ile `pending` ayrı kilitlerdeydi: [`deliver`] "hazır değil" deyip kareyi
/// beklemeye koymadan hemen önce [`window_ready`] araya girebiliyordu. Kare o zaman
/// sonsuza dek bekliyor, overlay hiç açılmıyor ve her yeni basış "İşlem devam ediyor..."
/// diyordu.
#[derive(Default)]
struct Handshake {
    /// Pencerede yüklü olan (ya da yüklenmekte olan) HTML.
    #[cfg(target_os = "windows")]
    path: &'static str,
    /// O yüklenişin tam adresi. Pencere oturumlar arasında yaşadığı için ÖNCEKİ sayfanın
    /// geç kalan bildirimi ancak bununla ayırt ediliyor.
    #[cfg(target_os = "windows")]
    address: String,
    ready: bool,
    /// Renderer'ı dinleyicisini kurmadan ÖNCE hazırlanan karenin metadatası.
    pending: Option<CaptureMeta>,
}

/// Renderer'a itilen metadata. Kare AYRI çekiliyor.
#[derive(Serialize, Clone)]
pub struct CaptureMeta {
    pub mode: String,
    /// Electron'da video/kaydırma için `chromeMediaSourceId` idi. Tauri'de kaynak
    /// Rust tarafında, ama alan imza uyumu için korunuyor.
    #[serde(rename = "sourceId")]
    pub source_id: String,
    pub quality: String,
    pub width: u32,
    pub height: u32,
    #[serde(rename = "multiMonitor")]
    pub multi_monitor: bool,
    /// Kare ham RGBA mı, PNG mi (bkz. `screenshot::RAW`).
    pub raw: bool,
}

pub const MAX_RETRIES: u32 = 2;

/// Yakalamayı başlatır. `mode`: `draw` | `ocr` | `color` | `video` | `scroll` | `full`.
///
/// `full` seçim ekranını hiç açmıyor: farenin olduğu ekran doğruca panoya gidiyor.
pub fn start(app: &tauri::AppHandle, mode: &str) {
    // Windows'ta overlay oturumlar arasında yaşıyor; oturumun başı ve sonu
    // ([`close_all`]) AYNI thread'de sıraya girmeli. Widget düğmesi buraya async bir
    // komuttan geliyor.
    #[cfg(target_os = "windows")]
    {
        let (h, mode) = (app.clone(), mode.to_string());
        let _ = app.run_on_main_thread(move || begin(&h, &mode));
    }
    #[cfg(not(target_os = "windows"))]
    begin(app, mode);
}

fn begin(app: &tauri::AppHandle, mode: &str) {
    // ── macOS ekran kaydı izni ───────────────────────────────────────────────
    #[cfg(target_os = "macos")]
    if !crate::platform::macos::permissions::has_screen_recording() {
        request_screen_permission(app);
        return;
    }

    // ── Platform kapısı: overlay'e GİRMEDEN söyle ───────────────────────────
    // Video kaydı ve kaydırmalı yakalama macOS'ta ScreenCaptureKit, Windows'ta
    // Windows.Graphics.Capture ile var; başka platformda yok. Kapı olmadan kullanıcı
    // tüm ekranları karartıp bölge seçiyor, Kaydet'e basınca "desteklenmiyor" görürdü.
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    if matches!(mode, "video" | "scroll") {
        let store = &app.state::<AppState>().store;
        let msg = crate::i18n::t(store, if mode == "video" {
            "Video kaydı bu sürümde yalnız macOS'ta kullanılabilir."
        } else {
            "Kaydırmalı yakalama bu sürümde yalnız macOS'ta kullanılabilir."
        });
        crate::windows::toast::show(app, &msg, "warning");
        return;
    }
    // macOS: `SCRecordingOutput` 15 ister; 12.3–14.x'te bölge seçtirip sonra hata
    // vermek yerine baştan söyle. Windows: WGC yoksa (10 1903 öncesi) aynı kapı.
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    if mode == "video" && !recorder::is_supported() {
        let store = &app.state::<AppState>().store;
        let msg = crate::i18n::t(store, "Video kaydı macOS 15 veya üzeri gerektirir.");
        crate::windows::toast::show(app, &msg, "warning");
        return;
    }

    {
        let state = app.state::<AppState>();
        let mut rt = state.runtime.lock().unwrap();
        if rt.is_capturing {
            let open_mode = rt.last_mode.clone();
            drop(rt);
            // Ekranda bekleyen bir şey yok; süren çekim birazdan kendi bildirimini gösterecek.
            if open_mode == "full" {
                return;
            }
            #[cfg(target_os = "windows")]
            focus_open_overlay(app, &open_mode);
            crate::windows::toast::show(app, "İşlem devam ediyor...", "warning");
            return;
        }
        rt.is_capturing = true;
        rt.last_mode = mode.to_string();
    }
    *CAPTURE_T0.lock().unwrap() = Some(std::time::Instant::now());
    let session = app
        .state::<CaptureState>()
        .session
        .fetch_add(1, std::sync::atomic::Ordering::AcqRel)
        + 1;

    let monitors = geom::all_monitors(app);
    if monitors.is_empty() {
        finish(app);
        crate::windows::toast::show(app, "Ekran kaynakları alınamadı", "error");
        return;
    }
    let multi = monitors.len() > 1;
    if multi {
        let desc: Vec<String> = monitors
            .iter()
            .enumerate()
            .map(|(i, m)| {
                let (x, y, w, h) = geom::physical_rect(m);
                format!("{i}: ({x},{y}) {w}x{h} ×{:.2} {}", m.scale, m.name.as_deref().unwrap_or("?"))
            })
            .collect();
        log::info!("çok monitör yakalama: {}", desc.join(" | "));
    }

    if mode == "full" {
        grab_full_screen(app, monitors);
        return;
    }

    let grab = Grab {
        app: app.clone(),
        session,
        mode: mode.to_string(),
        quality: app.state::<AppState>().settings().video_quality(),
        labels: Vec::new(),
        monitors,
        #[cfg(target_os = "windows")]
        settle: false,
    };
    open_overlays(app, grab);

    // Çok monitörde odak imleci izlesin — kısayola bir ekranda basıp öteki
    // ekranda seçim yapmak için. Tek monitörde izleyecek bir şey yok.
    #[cfg(target_os = "macos")]
    if multi {
        let gen = app
            .state::<CaptureState>()
            .focus_gen
            .fetch_add(1, std::sync::atomic::Ordering::AcqRel)
            + 1;
        follow_cursor_focus(app.clone(), gen);
    }
}

/// Farenin olduğu ekranı seçim sormadan alır: panoya ve Ekran Görüntüleri'ne.
fn grab_full_screen(app: &tauri::AppHandle, monitors: Vec<geom::MonitorInfo>) {
    let index = geom::Pointer::read(app)
        .and_then(|p| monitors.iter().position(|m| p.is_on(m)))
        .unwrap_or(0);
    let hidden = hide_own_windows(app);
    let h = app.clone();
    std::thread::spawn(move || {
        if hidden {
            wait_until_hidden();
        }
        let frame = screenshot::capture_monitor(&monitors[index], index);
        if let (Some(f), Some(ms)) = (&frame, elapsed_since_begin_ms()) {
            log::info!("tüm ekran: {index}. ekran, {}x{}, +{ms} ms", f.width, f.height);
        }
        // Oturum resim sıkıştırılmadan bitiyor: widget geri gelsin, yeni yakalama beklemesin.
        let inner = h.clone();
        let _ = h.run_on_main_thread(move || finish(&inner));
        match frame.and_then(screenshot::Frame::into_png) {
            Some(png) => {
                crate::commands::capture::copy_and_file(&h, &png, "Tüm ekran kopyalandı.", "tüm ekran");
            }
            None => crate::windows::toast::show(
                &h,
                "Ekran görüntüsü alınamadı. Lütfen tekrar deneyin.",
                "error",
            ),
        }
    });
}

/// Widget ve bildirim yakalanan görüntüye girmemeli. `true`: biri ekrandaydı, silinmesi
/// beklenmeli.
fn hide_own_windows(app: &tauri::AppHandle) -> bool {
    use crate::windows::{toast, widget};
    let visible = [widget::LABEL, toast::LABEL].into_iter().any(|label| {
        app.get_webview_window(label).is_some_and(|w| w.is_visible().unwrap_or(false))
    });
    crate::windows::hide_if_open(app, widget::LABEL);
    toast::finished(app);
    visible
}

/// Az önce gizlenen pencerenin ekrandan silinmesini bekler.
fn wait_until_hidden() {
    #[cfg(target_os = "windows")]
    crate::platform::windows::wait_for_composition();
    // Seçim ekranı açılırken bu süre pencerelerin kurulmasıyla zaten geçiyor.
    #[cfg(not(target_os = "windows"))]
    std::thread::sleep(std::time::Duration::from_millis(120));
}

/// Overlay'leri hazırlar ve yakalamayı başlatır.
///
/// Windows'ta yakalama ÖNCE başlıyor: overlay hazır beklediği için pencere tarafının işi
/// yok denecek kadar az, ekran da basıldığı andaki hâliyle alınıyor. Ön kurulum
/// yetişmediyse pencere burada kurulurken kare arka planda çoktan hazır oluyor.
#[cfg(target_os = "windows")]
fn open_overlays(app: &tauri::AppHandle, mut grab: Grab) {
    use crate::windows::capture_pool as pool;
    pool::note_foreground();
    grab.settle = hide_own_windows(app);

    let (mode, session, monitors) = (grab.mode.clone(), grab.session, grab.monitors.clone());
    grab.labels = (0..monitors.len()).map(crate::windows::capture::label_for).collect();
    std::thread::spawn(move || grab.run());

    let mut ready = 0;
    for (i, m) in monitors.iter().enumerate() {
        match pool::acquire(app, &mode, i, m) {
            Ok(()) => ready += 1,
            Err(e) => log::error!("yakalama overlay'i hazırlanamadı ({i}): {e}"),
        }
    }
    if ready == 0 {
        close_all(app, None);
        crate::windows::toast::show(app, "Ekran görüntüsü alınamadı. Lütfen tekrar deneyin.", "error");
        return;
    }
    watch_opening(app, session);
}

#[cfg(not(target_os = "windows"))]
fn open_overlays(app: &tauri::AppHandle, mut grab: Grab) {
    hide_own_windows(app);

    // Overlay'leri ÖNCE aç — yükleme yakalamalarla paralel yürüsün.
    let monitors = grab.monitors.clone();
    let mode = grab.mode.clone();
    let mut labels = Vec::new();
    for (i, m) in monitors.iter().enumerate() {
        match crate::windows::capture::create(app, &mode, i, m) {
            Ok(w) => {
                // Electron oturumu pencerenin `closed` olayından bitiriyordu — yani
                // pencere NASIL kapanırsa kapansın. Portta yalnız `close_all` bitiriyordu;
                // webview çökerse ya da pencere başka yoldan yok olursa `is_capturing`
                // takılı kalıp yakalamayı KALICI olarak engelliyordu ("İşlem devam
                // ediyor...") ve widget geri gelmiyordu.
                let h = app.clone();
                let closing_label = w.label().to_string();
                w.on_window_event(move |ev| {
                    if matches!(ev, tauri::WindowEvent::Destroyed) {
                        // El sıkışma durumunu bırak — bir sonraki yakalama aynı
                        // etiketle taze bir pencere açıyor.
                        forget_window(&h, &closing_label);
                        // Son overlay gidince oturumu bitir; diğerleri hâlâ açıksa
                        // bekle (Electron da her monitörün overlay'i gidene dek bekliyordu).
                        let remaining = h
                            .webview_windows()
                            .keys()
                            .filter(|l| l.starts_with(crate::windows::capture::PREFIX))
                            .count();
                        if remaining == 0 {
                            finish(&h);
                        }
                    }
                });
                labels.push(w.label().to_string())
            }
            Err(e) => {
                log::error!("yakalama overlay'i kurulamadı ({i}): {e}");
                labels.push(String::new());
            }
        }
    }
    grab.labels = labels;

    // Yakalama arka planda: ana thread pencereleri çizmeye devam etsin.
    std::thread::spawn(move || grab.run());
}

/// Bir oturumun yakalama işi: her monitörü yakalayıp kareyi kendi overlay'ine verir.
struct Grab {
    app: tauri::AppHandle,
    session: u64,
    mode: String,
    quality: String,
    monitors: Vec<geom::MonitorInfo>,
    /// Monitör sırasıyla overlay etiketleri; kurulamayanınki boş.
    labels: Vec<String>,
    /// Az önce bir pencere gizlendi: ekrandan silinmesini bekle.
    #[cfg(target_os = "windows")]
    settle: bool,
}

impl Grab {
    fn run(self) {
        #[cfg(target_os = "windows")]
        if self.settle {
            wait_until_hidden();
        }
        let Grab { app: handle, session, mode, quality, monitors, labels, .. } = self;
        let multi = monitors.len() > 1;
        let mut any = false;
        for chunk_start in (0..monitors.len()).step_by(CONCURRENCY) {
            let end = (chunk_start + CONCURRENCY).min(monitors.len());
            let batch: Vec<_> = (chunk_start..end).collect();

            let results: Vec<_> = std::thread::scope(|s| {
                let handles: Vec<_> = batch
                    .iter()
                    .map(|&i| {
                        let m = monitors[i].clone();
                        s.spawn(move || (i, screenshot::capture_monitor(&m, i)))
                    })
                    .collect();
                handles.into_iter().filter_map(|h| h.join().ok()).collect()
            });

            for (i, frame) in results {
                let Some(label) = labels.get(i).filter(|l| !l.is_empty()) else { continue };
                match frame {
                    Some(f) => {
                        any = true;
                        deliver(&handle, session, label, f, &mode, &quality, multi);
                    }
                    #[cfg(target_os = "windows")]
                    None => drop_overlay(&handle, session, label),
                    #[cfg(not(target_os = "windows"))]
                    None => crate::windows::close_if_open(&handle, label),
                }
            }
        }

        if !any {
            let h = handle.clone();
            let _ = handle.run_on_main_thread(move || {
                if !is_current(&h, session) {
                    return;
                }
                close_all(&h, None);
                crate::windows::toast::show(&h, "Ekran görüntüsü alınamadı. Lütfen tekrar deneyin.", "error");
            });
        }
    }
}

/// Bu oturum hâlâ açık mı? macOS'ta her zaman `true`: orada `finish`, geç gelen bir
/// `Destroyed` ile YENİ oturumun içinde ikinci kez çalışabiliyor ve sayaç bunu bir
/// kapanış sanırdı; bayat kare zaten ölü pencereye gidiyor.
fn is_current(app: &tauri::AppHandle, session: u64) -> bool {
    !cfg!(target_os = "windows")
        || app.state::<CaptureState>().session.load(std::sync::atomic::Ordering::Acquire) == session
}

/// Kareyi sakla ve pencereye "hazır" de.
///
/// ## Yükleme yarışı
///
/// Overlay pencereleri yakalamayla PARALEL açılıyor (yukarıdaki "overlay'ler ÖNCE"
/// notu) — yani bu fonksiyon çağrıldığında pencerenin sayfası henüz yüklenmemiş,
/// `listen('capture-screen')` promise'i çözülmemiş olabilir. O durumda olay hiçbir
/// yere gitmez ve overlay donuk bir karartmadan ibaret kalır: kullanıcı seçim yapar,
/// hiçbir şey olmaz.
///
/// Electron'da bu yarış YOKTU: `webContents.send` ancak `did-finish-load`dan sonra
/// çağrılıyordu. Buradaki karşılığı genel `window_ready` el sıkışması — hazır
/// olmayan overlay'in metadatası bekletilip [`window_ready`] geldiğinde teslim
/// ediliyor. Kare zaten saklandığı için gecikmenin bir bedeli yok.
///
/// Pratikte yakalama (~30 ms) sayfa yüklemesinden (~100 ms) hızlı bitiyor, yani bu
/// yol NORMALDE devreye giriyor — ölçüldüğünde marj ~100 ms'ydi, yani makine
/// yüklüyken ters dönebilecek kadar dar. Windows'ta sayfa çoğu zaman önceden hazır;
/// bekleme yalnız kip değişince ve kapanıştan hemen sonraki basışta gerekiyor.
fn deliver(
    app: &tauri::AppHandle,
    session: u64,
    label: &str,
    frame: screenshot::Frame,
    mode: &str,
    quality: &str,
    multi: bool,
) {
    let meta = CaptureMeta {
        mode: mode.to_string(),
        source_id: label.to_string(),
        quality: quality.to_string(),
        width: frame.width,
        height: frame.height,
        multi_monitor: multi,
        raw: screenshot::RAW,
    };
    let state = app.state::<CaptureState>();
    log::debug!("kare teslim: {label} {}x{} ({} bayt)", frame.width, frame.height, frame.bytes.len());
    let now = {
        let mut pages = state.pages.lock().unwrap();
        // Denetim ve kayıt AYNI kilitte: `finish` sayacı artırıp ancak ondan sonra bu
        // kilidi alıyor. Araya kapanış girseydi bayat kare sonraki oturumda görünürdü.
        if !is_current(app, session) {
            log::info!("{label}: kare geldi ama oturum kapanmış — atıldı");
            return;
        }
        if let Some(ms) = elapsed_since_begin_ms() {
            log::info!("PERF kare teslim {label} +{ms} ms");
        }
        state.frames.lock().unwrap().insert(label.to_string(), frame);
        let page = pages.entry(label.to_string()).or_default();
        if page.ready {
            Some(meta)
        } else {
            page.pending = Some(meta);
            None
        }
    };
    if let Some(meta) = now {
        crate::windows::emit_to(app, label, "capture-screen", meta);
    }
}

/// Bir overlay renderer'ı dinleyicilerini kurdu. Kare hazırsa şimdi teslim edilir.
///
/// `address`: sayfanın kendi adresi (`location.pathname + location.search`).
pub fn window_ready(app: &tauri::AppHandle, label: &str, address: Option<&str>) {
    let pending = {
        let state = app.state::<CaptureState>();
        let mut pages = state.pages.lock().unwrap();
        let page = pages.entry(label.to_string()).or_default();
        #[cfg(target_os = "windows")]
        if address != Some(page.address.as_str()) {
            log::debug!("{label}: önceki sayfadan gelen 'hazır' yok sayıldı ({address:?})");
            return;
        }
        #[cfg(not(target_os = "windows"))]
        let _ = address;
        page.ready = true;
        page.pending.take()
    };
    if let Some(meta) = pending {
        log::debug!("{label}: kare bekliyordu, dinleyici kuruldu — şimdi teslim ediliyor");
        crate::windows::emit_to(app, label, "capture-screen", meta);
        return;
    }
    #[cfg(target_os = "windows")]
    crate::windows::capture_pool::rehearse(app, label);
}

/// Overlay kapandı — el sıkışma durumunu temizle ki sonraki yakalama taze başlasın.
pub fn forget_window(app: &tauri::AppHandle, label: &str) {
    // İsabet alanı kaydı da gitsin: pencere öldü, kaydı yaşamamalı (bkz.
    // `windows::capture::create` — bayat kayıt sonraki overlay'i sağır bırakıyordu).
    crate::windows::hit_test::clear(app, label);
    app.state::<CaptureState>().pages.lock().unwrap().remove(label);
}

// ── Kalıcı overlay'in oturum tarafı (Windows, bkz. `windows::capture_pool`) ───

/// Pencerenin sayfası değişiyor. Bekleyen kare KORUNUYOR: yakalama, sayfa değişmeden
/// önce bitmiş olabilir ve kare bu oturumun.
#[cfg(target_os = "windows")]
pub(crate) fn expect_page(app: &tauri::AppHandle, label: &str, path: &'static str, address: &str) {
    let state = app.state::<CaptureState>();
    let mut pages = state.pages.lock().unwrap();
    let page = pages.entry(label.to_string()).or_default();
    page.path = path;
    page.address = address.to_string();
    page.ready = false;
}

#[cfg(target_os = "windows")]
pub(crate) fn page_path(app: &tauri::AppHandle, label: &str) -> Option<&'static str> {
    app.state::<CaptureState>().pages.lock().unwrap().get(label).map(|p| p.path)
}

/// Bu adres yüklenmek istendi ve hâlâ "hazırım" demedi mi?
#[cfg(target_os = "windows")]
pub(crate) fn is_waiting_for(app: &tauri::AppHandle, label: &str, address: &str) -> bool {
    app.state::<CaptureState>()
        .pages
        .lock()
        .unwrap()
        .get(label)
        .is_some_and(|p| p.address == address && !p.ready)
}

#[cfg(target_os = "windows")]
pub(crate) fn is_page_ready(app: &tauri::AppHandle, label: &str) -> bool {
    app.state::<CaptureState>().pages.lock().unwrap().get(label).is_some_and(|p| p.ready)
}

#[cfg(target_os = "windows")]
pub(crate) fn is_active(app: &tauri::AppHandle) -> bool {
    app.state::<AppState>().runtime.lock().unwrap().is_capturing
}

/// Overlay ekrandaki oturumun parçası mı? Pencerenin varlığı artık bunu söylemiyor.
#[cfg(target_os = "windows")]
pub(crate) fn in_session(app: &tauri::AppHandle, label: &str) -> bool {
    app.state::<CaptureState>().overlays.lock().unwrap().contains_key(label)
}

/// Overlay ekrandaki oturumun parçasıysa kipi ve monitörü: yerine yenisi kurulacak.
#[cfg(target_os = "windows")]
pub(crate) fn session_overlay(app: &tauri::AppHandle, label: &str) -> Option<(String, geom::MonitorInfo)> {
    let monitor = app.state::<CaptureState>().overlays.lock().unwrap().get(label).cloned()?;
    let mode = app.state::<AppState>().runtime.lock().unwrap().last_mode.clone();
    Some((mode, monitor))
}

/// Yakalanamayan monitörün overlay'i oturumdan çıkıyor; kalan yoksa oturumu
/// [`Grab::run`] kapatıyor.
#[cfg(target_os = "windows")]
fn drop_overlay(app: &tauri::AppHandle, session: u64, label: &str) {
    let (h, label) = (app.clone(), label.to_string());
    let _ = app.run_on_main_thread(move || {
        if !is_current(&h, session) {
            return;
        }
        if h.state::<CaptureState>().overlays.lock().unwrap().remove(&label).is_some() {
            crate::windows::capture_pool::dismiss(&h, &label);
        }
    });
}

/// Pencere beklenmedik biçimde yok oldu. Oturumun son overlay'iyse oturum da bitmeli:
/// `is_capturing` takılı kalırsa yakalama KALICI olarak engelleniyor.
#[cfg(target_os = "windows")]
pub(crate) fn overlay_destroyed(app: &tauri::AppHandle, label: &str) {
    forget_window(app, label);
    let last = {
        let state = app.state::<CaptureState>();
        let mut overlays = state.overlays.lock().unwrap();
        overlays.remove(label).is_some() && overlays.is_empty()
    };
    if last {
        finish(app);
        crate::windows::toast::show(app, "Ekran görüntüsü alınamadı. Lütfen tekrar deneyin.", "error");
    }
}

/// Overlay bu sürede görünmezse oturum bırakılıyor.
#[cfg(target_os = "windows")]
const OPEN_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(8);

/// Sayfası bu sürede yüklenmeyen overlay, oturum sürerken BİR kez yeniden kuruluyor.
///
/// Sayfa normalde 0,8 sn dolmadan hazır, makine derleme yaparken bile (217 açılış,
/// 2026-12-25). Aynı gün açılıştan hemen sonraki üç basışta seçim ekranı gelmedi, günlüğe
/// göre sayfa hiç yüklenmemişti; 8 sn sonra "alınamadı" deniyordu. Kare saklı durduğu için
/// sayfa yenilenince kullanıcı hata değil kısa bir gecikme görüyor.
#[cfg(target_os = "windows")]
const PAGE_RETRY: std::time::Duration = std::time::Duration::from_secs(2);

/// Sayfa cevap vermezse (renderer çöktü, WebView2 takıldı) oturum hiç bitmiyordu: her
/// basış "İşlem devam ediyor..." diyor, kurtuluşu uygulamayı yeniden başlatmaktı.
///
/// Önce sayfa yenileniyor ([`PAGE_RETRY`]), o da olmazsa oturum bırakılıyor.
#[cfg(target_os = "windows")]
fn watch_opening(app: &tauri::AppHandle, session: u64) {
    let h = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(PAGE_RETRY);
        let (tx, rx) = std::sync::mpsc::channel();
        let inner = h.clone();
        let _ = h.run_on_main_thread(move || {
            let _ = tx.send(replace_deaf_overlays(&inner, session));
        });
        // Yenilenen pencereye de sürenin tamamı tanınıyor.
        let replaced = rx.recv().unwrap_or(false);
        std::thread::sleep(if replaced { OPEN_TIMEOUT } else { OPEN_TIMEOUT - PAGE_RETRY });
        let inner = h.clone();
        let _ = h.run_on_main_thread(move || {
            let state = inner.state::<CaptureState>();
            if !is_current(&inner, session) || !state.shown.lock().unwrap().is_empty() {
                return;
            }
            let labels: Vec<String> = state.overlays.lock().unwrap().keys().cloned().collect();
            let deaf = deaf_overlays(&inner);
            log::error!(
                "overlay {OPEN_TIMEOUT:?} içinde açılmadı (oturumdakiler {labels:?}, cevap vermeyenler \
                 {deaf:?}) — oturum bırakılıyor"
            );
            close_all(&inner, None);
            // Hepsi: "hazır" deyip de kareyi boyayamayan sayfa da bozuk.
            for l in &labels {
                crate::windows::capture_pool::rebuild(&inner, l);
            }
            crate::windows::toast::show(&inner, "Ekran görüntüsü alınamadı. Lütfen tekrar deneyin.", "error");
        });
    });
}

/// Oturumdaki overlay'lerden sayfası henüz "hazırım" dememiş olanlar.
#[cfg(target_os = "windows")]
fn deaf_overlays(app: &tauri::AppHandle) -> Vec<String> {
    let state = app.state::<CaptureState>();
    let labels: Vec<String> = state.overlays.lock().unwrap().keys().cloned().collect();
    let pages = state.pages.lock().unwrap();
    labels.into_iter().filter(|l| !pages.get(l).is_some_and(|p| p.ready)).collect()
}

/// Oturumun yüklenmemiş sayfalarını yeniler; yenilenen varsa `true`.
#[cfg(target_os = "windows")]
fn replace_deaf_overlays(app: &tauri::AppHandle, session: u64) -> bool {
    if !is_current(app, session) {
        return false;
    }
    let deaf = deaf_overlays(app);
    for label in &deaf {
        log::warn!("{label}: sayfa {PAGE_RETRY:?} içinde yüklenmedi — pencere oturum sürerken yenileniyor");
        crate::windows::capture_pool::replace(app, label);
    }
    !deaf.is_empty()
}

/// Overlay zaten açıkken yeniden basıldı: klavye odağı başka pencerede kalmışsa Esc ve
/// Enter ona ulaşmıyor, açık seçim "takılmış" görünüyordu. İmlecin ekranındaki overlay
/// öne alınıyor. Kayıtta ve kaydırmada DEĞİL: orada odak bilerek alttaki uygulamada.
#[cfg(target_os = "windows")]
fn focus_open_overlay(app: &tauri::AppHandle, mode: &str) {
    if matches!(mode, "video" | "scroll") {
        return;
    }
    let under_cursor = overlay_under_cursor(app);
    let label = {
        let state = app.state::<CaptureState>();
        let shown = state.shown.lock().unwrap();
        under_cursor.filter(|l| shown.contains(l)).or_else(|| shown.iter().next().cloned())
    };
    if let Some(w) = label.and_then(|l| app.get_webview_window(&l)) {
        let _ = w.set_focus();
    }
}

/// Farenin olduğu ekranı kaplayan overlay.
fn overlay_under_cursor(app: &tauri::AppHandle) -> Option<String> {
    let pointer = geom::Pointer::read(app)?; // kilitten ÖNCE, bkz. `follow_cursor_focus`
    let state = app.state::<CaptureState>();
    let overlays = state.overlays.lock().unwrap();
    overlays.iter().find(|(_, m)| pointer.is_on(m)).map(|(label, _)| label.clone())
}

#[cfg(target_os = "macos")]
pub(crate) fn request_screen_permission(app: &tauri::AppHandle) {
    use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};

    let handle = app.clone();
    app.dialog()
        .message(
            "CopyBoard ekran görüntüsü alabilmek için \"Ekran Kaydı\" iznine ihtiyaç duyar.\n\n\
             Sistem Ayarları > Gizlilik ve Güvenlik > Ekran Kaydı bölümünden uygulamaya izin verin.",
        )
        .title("Ekran Kaydı İzni Gerekli")
        .kind(MessageDialogKind::Warning)
        .buttons(MessageDialogButtons::OkCancelCustom("Ayarları Aç".into(), "İptal".into()))
        .show(move |open_settings| {
            if !open_settings {
                return;
            }
            // Sistemin kendi istem akışını da tetikle: kullanıcı listeye eklenmemişse
            // Ayarlar'ı açmak tek başına yetmiyor.
            crate::platform::macos::permissions::request_screen_recording();
            use tauri_plugin_opener::OpenerExt;
            let _ = handle.opener().open_url(
                "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture",
                None::<&str>,
            );
        });
}

/// Renderer'ın kareyi çektiği yer. Ham PNG baytları döner (JSON DEĞİL).
#[tauri::command]
pub fn take_capture_frame(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, CaptureState>,
) -> tauri::ipc::Response {
    let mut frames = state.frames.lock().unwrap();
    // Ham kare 4K'da 33 MB; sayfa aldıktan sonra oturum boyunca (video kaydında
    // dakikalarca) tutmanın anlamı yok. İkinci bir istek boş dönerse sayfa yeni kare istiyor.
    let bytes = if screenshot::RAW {
        frames.remove(window.label()).map(|f| f.bytes)
    } else {
        frames.get(window.label()).map(|f| f.bytes.clone())
    }
    .unwrap_or_default();
    log::debug!(
        "kare çekildi: {} → {} bayt (önbellekteki etiketler: {:?})",
        window.label(), bytes.len(), frames.keys().collect::<Vec<_>>()
    );
    drop(frames);
    tauri::ipc::Response::new(bytes)
}

/// Ham kareyi sayfaya paylaşılan bellekle verir (Windows). `false`: olmadı, kare yerinde
/// duruyor ve sayfa [`take_capture_frame`]e düşüyor.
///
/// O yol WebView2'nin özel protokolünden geçiyor ve 1920×1200'lük ham kareyi (9 MB)
/// ~110 ms'de taşıyor (ölçüldü, 2026-12-24) — sıkıştırmamanın kazancını geri alırdı.
/// Paylaşılan bellekte iki kopya var, o kadar.
#[tauri::command]
pub async fn share_capture_frame(window: tauri::WebviewWindow) -> bool {
    #[cfg(target_os = "windows")]
    {
        let (app, label) = (window.app_handle().clone(), window.label().to_string());
        let frames = || app.state::<CaptureState>().inner().frames.lock().unwrap();
        let Some(frame) = frames().remove(&label) else { return false };
        let (tx, rx) = std::sync::mpsc::channel();
        let asked = window.with_webview(move |webview| {
            let shared = crate::platform::windows::share_with_page(&webview, &frame.bytes);
            let _ = tx.send((shared, frame));
        });
        if asked.is_err() {
            return false;
        }
        match rx.recv_timeout(std::time::Duration::from_secs(2)) {
            Ok((Ok(()), _)) => true,
            Ok((Err(e), frame)) => {
                log::warn!("{label}: kare paylaşılan bellekle verilemedi: {e}");
                frames().insert(label, frame);
                false
            }
            Err(_) => false,
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = window;
        false
    }
}

/// Overlay kullanılamaz bir görüntü aldı (boş, ya da çözülemeyen bir PNG).
/// Hata göstermek yerine kendini onarıyor: o monitörü yeniden yakalayıp gönderiyor.
/// Overlay yalnız kullanılabilir bir görüntü geldikten sonra görünür olduğu için
/// yeniden denemeler kullanıcıya görünmüyor.
#[tauri::command]
pub async fn capture_retry(app: tauri::AppHandle, window: tauri::WebviewWindow) {
    let label = window.label().to_string();
    let session = app.state::<CaptureState>().session.load(std::sync::atomic::Ordering::Acquire);
    // Penceresi yaşamaya devam ettiği için kapanmış bir oturumun sayfası da isteyebiliyor.
    #[cfg(target_os = "windows")]
    if !in_session(&app, &label) {
        return;
    }
    let count = {
        let state = app.state::<CaptureState>();
        let mut retries = state.retries.lock().unwrap();
        let c = retries.entry(label.clone()).or_insert(0);
        *c += 1;
        *c
    };
    if count > MAX_RETRIES {
        close_all(&app, None);
        crate::windows::toast::show(&app, "Ekran görüntüsü alınamadı. Lütfen tekrar deneyin.", "error");
        return;
    }

    let Some(index) = label.rsplit('-').next().and_then(|s| s.parse::<usize>().ok()) else { return };
    let monitors = geom::all_monitors(&app);
    let Some(m) = monitors.get(index).cloned() else { return };
    let multi = monitors.len() > 1;
    let state = app.state::<AppState>();
    let mode = state.runtime.lock().unwrap().last_mode.clone();
    let quality = state.settings().video_quality();

    // Yeniden yakalamada overlay'in KENDİSİ görüntüye girmemeli.
    let _ = window.hide();

    let handle = app.clone();
    std::thread::spawn(move || match screenshot::capture_monitor(&m, index) {
        Some(frame) => deliver(&handle, session, &label, frame, &mode, &quality, multi),
        None => {
            let h = handle.clone();
            let _ = handle.run_on_main_thread(move || {
                if !is_current(&h, session) {
                    return;
                }
                close_all(&h, None);
                crate::windows::toast::show(&h, "Ekran görüntüsü alınamadı. Lütfen tekrar deneyin.", "error");
            });
        }
    });
}

/// Overlay kullanılabilir bir görüntü aldı → göster.
#[tauri::command]
pub async fn snip_ready(window: tauri::WebviewWindow, page: Option<String>) {
    // ── SIRA: önce uygulamayı öne al, SONRA göster ve odakla ────────────────
    //
    // Kullanıcı bildirdi: "ekran görüntüsü, kaydırmalı, video ve OCR'da doğrudan
    // alan seçemiyorum; bir kere tıkladıktan sonra seçebiliyorum." Dördü de
    // buradan geçiyor.
    //
    // İki ayrı sebep vardı ve ikisi de ölçüldü (`--qa-capture=firstclick`,
    // uygulama bilerek arka plana atılarak):
    //
    // 1. Bu komut gövdesi async runtime'da, yani ANA THREAD DIŞINDA koşuyor.
    //    Oradan yapılan `set_focus()` overlay'i gerçekten öne almıyordu:
    //    ilk sürüklemede 0 mousedown, seçim kutusu 0×0.
    // 2. Etkinleştirme pencere GÖSTERİLDİKTEN sonra yapılınca arada bir yarış
    //    kalıyordu: dört kipten üçü geçiyor, biri (hangisi olduğu değişiyor)
    //    hâlâ tıklamayı yutuyordu. Uygulama pencere belirmeden ÖNCE öne
    //    alınınca pencere zaten aktif bir uygulamada açılıyor.
    //
    // CopyBoard Dock'u gizli bir yardımcı uygulama (`ActivationPolicy::Accessory`),
    // bu yüzden `show()` + `set_focus()` tek başına onu aktif uygulama yapmıyor —
    // ana pencere de aynı sebeple `activate_app()` çağırıyor
    // (bkz. `main_window::show`).
    let app = window.app_handle().clone();
    #[cfg(target_os = "windows")]
    if !accepts_ready(&app, window.label(), page.as_deref()) {
        log::info!("{}: kapanmış oturumdan gelen 'görüntü hazır' yok sayıldı", window.label());
        return;
    }
    #[cfg(not(target_os = "windows"))]
    let _ = page;

    // ── ODAK, İMLECİN BULUNDUĞU EKRANDAKİ overlay'e ─────────────────────────
    //
    // Çok monitörde her ekran için bir overlay açılıyor ve her biri hazır olunca
    // odak istiyordu. macOS'ta aynı anda YALNIZ BİR pencere key olabilir, yani en
    // son hazır olan kazanıyordu — hangisi olduğu yükleme sırasına bağlı, yani
    // rastgele. Key OLMAYAN pencere `mouseMoved` hiç almıyor ve ilk tıklama da
    // pencereyi key yapmaya harcanıyor.
    //
    // Kullanıcının bildirdiği tam olarak buydu ve HARİCİ monitörde çalışıyordu:
    // büyüteç fareyi takip etmiyor, sürükleme işlemiyor, bir kere tıklayınca
    // düzeliyor. Ölçüm (`--qa-capture=firstclick`, iki monitörde): imleç harici
    // ekranın üstündeyken o overlay'e ulaşan fare olayı sayısı SIFIR, dahili
    // ekranda 12.
    //
    // Doğru davranış: kullanıcı imlecinin olduğu ekranla etkileşecek, odak oraya
    // gitmeli. Diğer overlay yalnız gösteriliyor — seçim ona kayarsa
    // `claimCaptureMonitor` zaten devreye giriyor.
    let cursor = crate::geom::cursor_position(&app);
    let bu_ekranda = {
        let state = app.state::<CaptureState>();
        let overlays = state.overlays.lock().unwrap();
        match cursor {
            Some((cx, cy)) => {
                let benim = overlays.get(window.label()).map(|m| m.contains(cx, cy)).unwrap_or(false);
                // İmleç HİÇBİR bilinen overlay'in ekranında değilse (ekranlar arası
                // boşluk, yuvarlama, henüz kaydedilmemiş overlay) eski davranışa dön:
                // odağı iste. Yoksa hiçbir overlay key olmaz, uygulama hiç etkinleşmez
                // ve karartma tamamen sağır kalır.
                benim || !overlays.values().any(|m| m.contains(cx, cy))
            }
            // Konum bilinmiyorsa eski davranış: odağı iste.
            None => true,
        }
    };

    log::info!(
        "ODAK kararı {}: imleç {:?}, bu overlay'in ekranı {:?} → odak {}",
        window.label(),
        cursor.map(|(x, y)| (x.round(), y.round())),
        app.state::<CaptureState>()
            .overlays
            .lock()
            .unwrap()
            .get(window.label())
            .map(|m| (m.x.round(), m.y.round(), m.width.round(), m.height.round())),
        if bu_ekranda { "İSTENİYOR" } else { "istenmiyor" }
    );

    let target = window.clone();
    // Yalnız tanı bloğu kullanıyor; sürüm derlemesinde bağlanmıyor ki
    // "kullanılmayan değişken" uyarısı çıkmasın. Tanı `focus_state` üzerinden
    // NSWindow okuyor, yani macOS'a özgü: cfg'si bloğunkiyle BİREBİR aynı kalmalı.
    #[cfg(all(debug_assertions, target_os = "macos"))]
    let probe = window.clone();
    let _ = app.run_on_main_thread(move || {
        #[cfg(target_os = "windows")]
        {
            // Ana thread'e gelene dek oturum kapanmış olabilir; pencere artık yok
            // olmadığı için göstermek ölü bir karartma bırakırdı.
            let app = target.app_handle();
            if !in_session(app, target.label()) {
                return;
            }
            crate::windows::capture_pool::before_show(app, &target);
            app.state::<CaptureState>().shown.lock().unwrap().insert(target.label().to_string());
            #[cfg(debug_assertions)]
            if crate::qa_overlay::intercept(app) {
                return;
            }
            crate::windows::capture_pool::present(app, &target, bu_ekranda);
        }
        #[cfg(not(target_os = "windows"))]
        if bu_ekranda {
            // ── SIRA ÖNEMLİ: activate ÖNCE, show SONRA ──────────────────────
            //
            // `c212c82` bu üçlünün sırasını farkında olmadan değiştirdi
            // (`show` → `activate`) ve YERLİ KAYDETME PANELİNİ bozdu: panel
            // açılıyor ama Return'ü almıyor, `save_file` geri çağrısı hiç
            // koşmuyordu. tao `makeKeyAndOrderFront`u uygulama AKTİF DEĞİLKEN
            // çağrıldığında bir "window activation hack"e bağlıyor
            // (tao-0.35.3, platform_impl/macos/window.rs:631 yorumu) ve panelin
            // sahibi olan pencere o yolda klavye odağını alamıyor.
            //
            // Ölçüldü (`--qa-capture=save`): eski sırayla dosya çıkıyor, yeni
            // sırayla 10 saniye boyunca çıkmıyor. Sıra geri alındı.
            crate::platform::activate_app();
            let _ = target.show();
            let _ = target.set_focus();
            return;
        }
        // ── `show()` KEY'İ ÇALIYOR ──────────────────────────────────────────
        //
        // tao'nun `set_visible(true)`'su `makeKeyAndOrderFront:` çağırıyor
        // (tao-0.35.3, platform_impl/macos/window.rs:670). Yani `show()` pencereyi
        // KEY YAPIYOR — odağı istemesek bile. Yukarıdaki `bu_ekranda` kararı
        // `set_focus`'u tutuyordu ama `show()`'u tutmuyordu, dolayısıyla hiçbir
        // şeyi düzeltmiyordu.
        //
        // Overlay'ler ayrı ayrı hazır oluyor (her biri kendi `snip_ready`sini
        // çağırıyor), yani EN SON boyanan overlay key oluyor — imleç nerede olursa
        // olsun. Bu makinede en son boyanan hep dahili ekranınki (3600x2338 fiziksel,
        // harici 3440x1440'tan büyük), o yüzden hata HARİCİ monitörde her seferinde
        // çıkıyor ve dahili ekranda hiç çıkmıyor.
        //
        // Ölçüm (`--qa-capture=solo`, imleç harici monitörde):
        //   A) iki overlay açık          → capture-0=KEY, capture-1'e ulaşan olay 0
        //   B) capture-0 kapatıldı        → capture-1=KEY, ulaşan olay 12
        // Yani sebep ikincil ekran DEĞİL, iki pencere arasındaki key yarışı.
        //
        // Çözüm: imlecin OLMADIĞI ekranın overlay'i key'e dokunmadan gösteriliyor.
        // `orderFrontRegardless` uygulama aktif olmasa da pencereyi öne alıyor
        // (overlay'ler PopUpMenu seviyesinde ve arka plandan açılıyor), ve
        // `is_visible()` doğrudan NSWindow'u okuduğu için Tauri tarafında durum
        // farkı doğmuyor.
        #[cfg(target_os = "macos")]
        if crate::platform::macos::order_front(&target).is_ok() {
            return;
        }
        #[cfg(not(target_os = "windows"))]
        let _ = target.show();
    });

    // ── Tanı: pencere gerçekten key oldu mu? ────────────────────────────────
    //
    // Key OLMAYAN bir pencere `mouseMoved` de almıyor — kullanıcının "renk
    // göstergesi fareyi takip etmiyor" dediği belirti bu, ve ilk tıklama pencereyi
    // uyandırmaya harcanıyor. Sağlıklıyken SUSAR; yalnız pencere ilk yarım saniyede
    // key olamazsa uyarı yazar, yani bir dahaki bildirimde günlükte cevap hazır olur.
    // Yalnız odağı İSTEYEN overlay için: diğerinin key olmaması artık BEKLENEN
    // durum ve her yakalamada bir uyarı yazmak günlüğü kirletip bir dahaki
    // tanıyı yanlış yöne sürer.
    #[cfg(all(debug_assertions, target_os = "macos"))]
    if bu_ekranda {
        let h = probe.app_handle().clone();
        std::thread::spawn(move || {
            let t0 = std::time::Instant::now();
            let mut gec = false;
            for _ in 0..10 {
                let w = probe.clone();
                let (tx, rx) = std::sync::mpsc::channel();
                let _ = h.run_on_main_thread(move || {
                    let _ = tx.send(crate::platform::macos::focus_state(&w));
                });
                match rx.recv_timeout(std::time::Duration::from_secs(2)) {
                    Ok(Ok((true, true))) => {
                        if gec {
                            log::warn!(
                                "ODAK {}: pencere ancak {}ms sonra key oldu — ilk hareket/tıklama yutulmuş olabilir",
                                probe.label(),
                                t0.elapsed().as_millis()
                            );
                        }
                        return;
                    }
                    Ok(Ok(_)) => gec = true,
                    _ => return,
                }
                std::thread::sleep(std::time::Duration::from_millis(50));
            }
            log::warn!("ODAK {}: pencere 500ms içinde key OLAMADI", probe.label());
        });
    }
    // Karışık DPI güvencesi + tanı: gösterim sırasında gelen DPI değişimi pencereyi
    // yeniden boyutlandırmış olabilir; hedef dikdörtgeni yeniden uygula ve gerçekleşen
    // konum/boyutu günlüğe yaz (çok monitörde "seçim yapılamıyor" raporları için).
    let app = window.app_handle().clone();
    let target = app.state::<CaptureState>().overlays.lock().unwrap().get(window.label()).cloned();
    if let Some(m) = target {
        if let Err(e) = geom::place_on_monitor(&window, &m) {
            log::warn!("{}: yeniden yerleştirme başarısız: {e}", window.label());
        }
        let (x, y, w, h) = geom::physical_rect(&m);
        let got_pos = window.outer_position().map(|p| (p.x, p.y)).unwrap_or((i32::MIN, i32::MIN));
        let got_size = window.inner_size().map(|s| (s.width, s.height)).unwrap_or((0, 0));
        log::info!(
            "overlay {}: hedef fiziksel ({x},{y}) {w}x{h} ×{:.2} → gerçek konum {:?} boyut {:?}",
            window.label(), m.scale, got_pos, got_size
        );
    }
}

/// `snip_ready` bu oturumun sayfasından mı geliyor? Pencere oturumlar arasında yaşadığı
/// için kapanmış bir oturumun sayfası da bunu gönderebiliyor.
#[cfg(target_os = "windows")]
fn accepts_ready(app: &tauri::AppHandle, label: &str, address: Option<&str>) -> bool {
    in_session(app, label)
        && app
            .state::<CaptureState>()
            .pages
            .lock()
            .unwrap()
            .get(label)
            .is_some_and(|p| address == Some(p.address.as_str()))
}

/// Sayfa, penceresi gösterildikten sonra bir kare çizdi (Windows, bkz.
/// `windows::capture_pool::painted`).
#[tauri::command]
pub async fn snip_shown(window: tauri::WebviewWindow) {
    #[cfg(target_os = "windows")]
    {
        let (app, label) = (window.app_handle().clone(), window.label().to_string());
        if let (true, Some(ms)) = (in_session(&app, &label), elapsed_since_begin_ms()) {
            log::info!("PERF ilk gösterimde kare {label} +{ms} ms");
        }
        let _ = window
            .app_handle()
            .run_on_main_thread(move || crate::windows::capture_pool::painted(&app, &label));
    }
    #[cfg(not(target_os = "windows"))]
    let _ = window;
}

/// Bir monitörde yeni seçim başladı → DİĞER monitörlere seçimlerini temizlemelerini
/// söyle. Overlay'ler açık, karanlık VE etkileşimli kalıyor, böylece yalnız en son
/// seçim var oluyor ve kullanıcı serbestçe başka monitörde yeniden seçebiliyor.
#[tauri::command]
pub async fn capture_claim_monitor(app: tauri::AppHandle, window: tauri::WebviewWindow) {
    for (label, w) in app.webview_windows() {
        if label.starts_with(crate::windows::capture::PREFIX) && label != window.label() {
            let _ = w.emit_to(&label, "capture-reset", ());
        }
    }
}

/// Birden çok ekran varken seçim yapılmadan Enter'a basıldı: farenin olduğu ekranın tamamı
/// seçilecek. Tuş, klavye odağı hangi overlay'deyse ona geliyor; Windows'ta o başka bir ekran
/// olabiliyor. Odak da oraya gidiyor ki kopyalayan ikinci Enter doğru sayfaya ulaşsın.
#[tauri::command]
pub async fn capture_select_full(app: tauri::AppHandle, window: tauri::WebviewWindow) {
    let label = overlay_under_cursor(&app).unwrap_or_else(|| window.label().to_string());
    if label != window.label() {
        if let Some(w) = app.get_webview_window(&label) {
            let _ = w.set_focus();
        }
    }
    crate::windows::emit_to(&app, &label, "capture-select-full", ());
}

#[tauri::command]
pub async fn snip_close(app: tauri::AppHandle) {
    close_all(&app, None);
}

/// Her monitörün overlay'ini kapatır. `keep` verilirse o pencere hayatta kalır —
/// video kaydı bir monitörde başladığında diğerlerinin gitmesi gerekiyor.
///
/// Windows'ta pencereler GİZLENİYOR (bkz. `windows::capture_pool`) ve iş ana thread'de
/// sıraya giriyor: çağıranların çoğu bir tokio thread'i, araya giren yeni bir basış yarı
/// kapanmış bir oturumla karşılaşmamalı.
#[cfg(target_os = "windows")]
pub fn close_all(app: &tauri::AppHandle, keep: Option<&str>) {
    let (h, keep) = (app.clone(), keep.map(str::to_string));
    let _ = app.run_on_main_thread(move || {
        let labels = dismissable(&h, keep.as_deref());
        crate::windows::capture_pool::give_foreground_back(&h, &labels);
        for label in &labels {
            crate::windows::capture_pool::dismiss(&h, label);
        }
        finish(&h);
    });
}

/// Oturumdaki overlay'ler, `keep` hariç.
#[cfg(target_os = "windows")]
fn dismissable(app: &tauri::AppHandle, keep: Option<&str>) -> Vec<String> {
    let state = app.state::<CaptureState>();
    let overlays = state.overlays.lock().unwrap();
    overlays.keys().filter(|l| Some(l.as_str()) != keep).cloned().collect()
}

#[cfg(not(target_os = "windows"))]
pub fn close_all(app: &tauri::AppHandle, keep: Option<&str>) {
    let labels: Vec<String> = app
        .webview_windows()
        .keys()
        .filter(|l| l.starts_with(crate::windows::capture::PREFIX))
        .cloned()
        .collect();
    for label in labels {
        if Some(label.as_str()) == keep {
            continue;
        }
        crate::windows::close_if_open(app, &label);
    }
    finish(app);
}

/// AÇIK yakalama overlay'lerinin ekran-yakalama kimlikleri.
///
/// Video kaydı ve kaydırmalı yakalama filtresinden YALNIZ bunlar çıkarılıyor:
/// karartma, seçim çerçevesi, HUD ve araç çubuğu sonuca film olmasın.
///
/// Önceden ayıklama başlığa bakıyordu ("CopyBoard" geçen her pencere). Uygulamanın
/// HER penceresinin başlığı bu (`windows::build`), yani filtre overlay'i değil
/// uygulamanın tamamını siliyordu: kullanıcı CopyBoard'un kendi geçmiş listesini,
/// galerisini ya da ayarlar panelini ne kaydedebiliyor ne de kaydırmalı
/// yakalayabiliyordu. Kimlik başlıktan hem daha dar hem daha kesin — kullanıcının
/// başlığında "CopyBoard" geçen kendi penceresi de artık akışa giriyor.
pub fn overlay_window_ids(app: &tauri::AppHandle) -> Vec<u32> {
    app.webview_windows()
        .iter()
        .filter(|(label, _)| label.starts_with(crate::windows::capture::PREFIX))
        .filter_map(|(_, w)| crate::platform::capture_window_id(w))
        .collect()
}

/// Bir pencere HARİÇ diğer overlay'leri kapatır — video/kaydırma tek monitörde
/// sürerken diğerlerinin gitmesi gerekiyor. Oturumu BİTİRMEZ.
#[cfg(target_os = "windows")]
pub fn close_all_except(app: &tauri::AppHandle, keep: &str) {
    let (h, keep) = (app.clone(), keep.to_string());
    let _ = app.run_on_main_thread(move || {
        for label in dismissable(&h, Some(&keep)) {
            h.state::<CaptureState>().overlays.lock().unwrap().remove(&label);
            crate::windows::capture_pool::dismiss(&h, &label);
        }
    });
}

#[cfg(not(target_os = "windows"))]
pub fn close_all_except(app: &tauri::AppHandle, keep: &str) {
    let labels: Vec<String> = app
        .webview_windows()
        .keys()
        .filter(|l| l.starts_with(crate::windows::capture::PREFIX) && l.as_str() != keep)
        .cloned()
        .collect();
    for label in labels {
        crate::windows::close_if_open(app, &label);
    }
}

/// Yakalama oturumu bitti: bayrağı düşür, widget'ı geri getir, kare önbelleğini boşalt,
/// ve canlı kalmış her akışı/kısayolu bırak.
///
/// Electron'da kaydırma evresinin global Escape'i pencerenin `closed` olayına da
/// bağlıydı — dosyanın kendi yorumu şart koşuyordu: "evreden çıkan HER yol — bitiş,
/// iptal, pencere kapandı, çıkış — onu bırakır". Akış artık Rust tarafında yaşadığı
/// için pencerenin kapanması onu KENDİLİĞİNDEN durdurmuyor; teardown buraya taşındı.
/// Çok monitörde ODAK İMLECİ İZLİYOR.
///
/// `snip_ready` odağı imlecin o an bulunduğu ekranın overlay'ine veriyor. Ama
/// kullanıcı kısayola bir ekranda basıp SEÇİMİ ÖTEKİ ekranda yapabiliyor; öteki
/// overlay key değil. Ölçüm (`--qa-capture=cross`, iki yönde de): öteki ekrana
/// geçince sayfaya ulaşan fare hareketi 0, ilk sürüklemenin `mousedown`'ı bile
/// ulaşmıyor, seçim kutusu 0x0 — "önce bir tıkla" hatası çapraz-monitörde aynen
/// duruyordu. Aynı şey harness'ta da çıktı: önceki akış imleci harici ekranda
/// bırakınca dahili ekrandaki ilk sürükleme yutuluyor, `pointer`/`stalehit`
/// rastgele düşüyordu.
///
/// İzleyici 40 ms'de bir imleci yokluyor; başka bir overlay'in ekranına geçtiyse
/// o pencereye `set_focus`. `windows::hit_test` ile aynı model. Yalnız çok
/// monitörde ve yalnız oturum açıkken koşuyor: `finish` nesli artırıyor ve overlay
/// haritasını boşaltıyor, ikisi de izleyiciyi bitiriyor.
///
/// Sol düğme BASILIYKEN dokunmuyor: sürükleme sürerken key'i değiştirmek
/// sürüklenen pencereye blur gönderir. Sürükleme öteki ekranda biterse düğme
/// bırakılır bırakılmaz odak imlecin ekranına geçer; kullanıcı araç çubuğu için
/// geri döndüğünde de 40 ms içinde geri gelir — el hareketinden hızlı.
#[cfg(target_os = "macos")]
fn follow_cursor_focus(app: tauri::AppHandle, gen: u64) {
    use std::sync::atomic::Ordering;
    let spawned = std::thread::Builder::new()
        .name("copyboard-overlay-focus".into())
        .spawn(move || {
            let mut current: Option<String> = None;
            loop {
                std::thread::sleep(std::time::Duration::from_millis(40));
                let cs = app.state::<CaptureState>();
                if cs.focus_gen.load(Ordering::Acquire) != gen {
                    return;
                }
                // İmleç kilitten ÖNCE okunuyor. `cursor_position` ana thread'e gidip
                // yanıtı BEKLİYOR; kilit tutulurken beklenirse, aynı kilidi ana
                // thread'de bekleyen `finish` ile karşılıklı kilitlenme oluyor ve
                // uygulama donuyordu (`close_all` ana thread'den de çağrılıyor, ör.
                // kayıt sırasında global Escape). Tauri 2.12'de `primary_monitor` da
                // ana thread'e gittiği için yarış 2 koşunun 2'sinde tuttu (`sample`
                // yığınlarıyla doğrulandı); 2.11'de pencere daha dar ama vardı.
                let Some((cx, cy)) = geom::cursor_position(&app) else { continue };
                let target = {
                    let overlays = cs.overlays.lock().unwrap();
                    if overlays.is_empty() {
                        return;
                    }
                    overlays.iter().find(|(_, m)| m.contains(cx, cy)).map(|(l, _)| l.clone())
                };
                let Some(label) = target else { continue };
                if current.as_deref() == Some(label.as_str()) {
                    continue;
                }
                if crate::platform::left_mouse_down() {
                    continue;
                }
                let Some(w) = app.get_webview_window(&label) else { continue };
                // Henüz gösterilmemiş pencereye `set_focus` işe yaramaz (tao görünür
                // değilse hiçbir şey yapmıyor); bir sonraki turda tekrar dene.
                if !w.is_visible().unwrap_or(false) {
                    continue;
                }
                log::info!("odak imleci izledi: {} → {label}", current.as_deref().unwrap_or("(başlangıç)"));
                current = Some(label);
                let _ = app.run_on_main_thread(move || {
                    let _ = w.set_focus();
                });
            }
        });
    if let Err(e) = spawned {
        log::warn!("overlay odak izleyicisi başlatılamadı: {e}");
    }
}

/// Overlay hangi monitörü kaplıyor — `snip_ready` yeniden yerleştirme ve tanı için.
pub fn remember_overlay(app: &tauri::AppHandle, label: &str, m: &geom::MonitorInfo) {
    app.state::<CaptureState>().overlays.lock().unwrap().insert(label.to_string(), m.clone());
}

pub fn finish(app: &tauri::AppHandle) {
    // Kaydırma akışı + onun global Escape'i
    crate::commands::record::teardown_streams(app);
    {
        let state = app.state::<AppState>();
        state.runtime.lock().unwrap().is_capturing = false;
    }
    let cs = app.state::<CaptureState>();
    // Sayaç ÖNCE: bundan sonra `deliver` kare kaydedemiyor (bkz. oradaki kilit notu).
    cs.session.fetch_add(1, std::sync::atomic::Ordering::AcqRel);
    // Pencere yaşamaya devam ediyor; sahipsiz kalan metadata sonraki oturuma sızmasın.
    #[cfg(target_os = "windows")]
    for page in cs.pages.lock().unwrap().values_mut() {
        page.pending = None;
    }
    cs.frames.lock().unwrap().clear();
    cs.retries.lock().unwrap().clear();
    cs.overlays.lock().unwrap().clear();
    cs.shown.lock().unwrap().clear();
    // Odak izleyicisini durdur (overlay haritasının boşalması da durduruyor;
    // ikisi birden, izleyici hangisini önce görürse).
    cs.focus_gen.fetch_add(1, std::sync::atomic::Ordering::AcqRel);
    // Kaydetme paneli overlay'le birlikte gittiyse kilidi de bırak.
    crate::commands::capture::reset_save_guard();

    if app.state::<AppState>().settings().show_widget() {
        // Odak ÇALMADAN geri getir: kullanıcı yakalamadan sonra yazdığı yere dönüyor.
        crate::windows::widget::show_inactive(app);
    }
}

use tauri::Emitter;
