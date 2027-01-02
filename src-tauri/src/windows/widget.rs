//! Yüzen kısayol aracı.
//!
//! Nerede duracağı ve penceresinin şekli [`super::widget_place`]te hesaplanıyor; burası o
//! hesabı pencereye ve sayfaya uyguluyor.
//!
//! Pencereye dokunan her iş ana thread'de ([`on_main`]): sayfanın istekleri ayrı worker'larda
//! koşuyor, ana thread onları sıraya sokuyor. Pencere KURAN işler (yakalama, liste, hızlı
//! yapıştır) ise çağıran worker'da kalıyor; ana thread'de WebView2'yi beklemek onu kilitlerdi.

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use tauri::Manager;

use super::widget_place::{follow, Area, Canvas, Open, Place, Point, Record, Saved, Screen, Side};
use crate::platform::{self, WindowLevel};
use crate::state::AppState;

pub const LABEL: &str = "widget";

/// Kullanıcının seçtiği boyut.
pub fn scale(app: &tauri::AppHandle) -> f64 {
    (app.state::<AppState>().settings().widget_scale() as f64 / 100.0).clamp(0.5, 3.0)
}

struct State {
    canvas: Canvas,
    drag: Option<Drag>,
}

struct Drag {
    id: u64,
    /// İmlecin düğmenin ortasına uzaklığı (dünya). Sürükleme boyunca aynı.
    grab: Point,
    /// İmlecin istediği yer. Ekranda duran, bunun çalışma alanına sığdırılmışı (bkz. [`follow`]).
    raw: Point,
    at: Instant,
}

impl State {
    /// Sürükleme sürüyor mu? Bırakma haberi kaybolduysa (sayfa çöktü) sonsuza dek değil.
    fn dragging(&self) -> bool {
        self.drag.as_ref().is_some_and(|d| d.at.elapsed() < Duration::from_secs(5))
    }
}

/// ⚠ Kilit altında sistem çağrısı yok: pencereyi taşımak pencere iletilerini de işletiyor.
static STATE: Mutex<Option<State>> = Mutex::new(None);

fn with_state<T>(f: impl FnOnce(&mut State) -> T) -> Option<T> {
    STATE.lock().unwrap().as_mut().map(f)
}

/// En son BİTEN sürüklemenin kimliği.
///
/// Sayfa bırakınca son bir `drag` ve hemen ardından `drag-end` gönderiyor; ikisi ayrı
/// worker'larda SIRASIZ koşuyor. Geç kalan `drag` biten sürüklemeyi yeniden başlatır, onu
/// bitirecek bir `drag-end` de bir daha gelmezdi (ölçüldü: 40 bırakmanın 3-12'si).
///
/// Ölçüt EŞİTLİK, sıra değil: sürüklemeler ardışık, geç gelebilecek tek ileti az önce biteninki.
/// Sıralı bir ölçüt, sayfa yeniden yüklenince bütün yeni sürüklemeleri yok sayabilirdi.
static FINISHED_DRAG: AtomicU64 = AtomicU64::new(0);

fn on_main(app: &tauri::AppHandle, f: impl FnOnce(&tauri::AppHandle) + Send + 'static) {
    let handle = app.clone();
    if let Err(e) = app.run_on_main_thread(move || f(&handle)) {
        log::warn!("widget işi ana thread'e verilemedi: {e}");
    }
}

/// Takılı ekranlar, dünya koordinatında. Kimlikleri boş; bkz. [`identified`].
#[cfg(target_os = "windows")]
fn screens(_app: &tauri::AppHandle) -> Vec<Screen> {
    platform::windows::screens::all()
}

/// Kimlikleriyle birlikte. Windows'ta ayrı bir sorgu, o yüzden her karede sorulmuyor.
#[cfg(target_os = "windows")]
fn identified(_app: &tauri::AppHandle) -> Vec<Screen> {
    platform::windows::screens::identified()
}

#[cfg(not(target_os = "windows"))]
fn screens(app: &tauri::AppHandle) -> Vec<Screen> {
    crate::geom::all_monitors(app)
        .into_iter()
        .map(|m| Screen {
            area: Area { x: m.x, y: m.y, w: m.width, h: m.height },
            work: Area { x: m.work_x, y: m.work_y, w: m.work_width, h: m.work_height },
            unit: 1.0,
            name: m.name,
            key: None,
        })
        .collect()
}

#[cfg(not(target_os = "windows"))]
use self::screens as identified;

/// İmleç, dünya koordinatında.
///
/// Konum sayfanın bildirdiği farktan değil buradan: macOS'ta `screenX/Y` pencerenin o anki
/// ekranına göre çözülüyor ve iki ekran arasında bir ekran boyu sıçrıyordu (tek sürüklemede
/// 362 ekran değişimi ölçüldü, widget yanlış ekranda kalıyordu).
fn cursor(app: &tauri::AppHandle) -> Option<Point> {
    #[cfg(debug_assertions)]
    if let Some(p) = *DEBUG_CURSOR.lock().unwrap() {
        return Some(p);
    }
    #[cfg(target_os = "windows")]
    {
        let _ = app;
        platform::cursor_pos()
    }
    #[cfg(not(target_os = "windows"))]
    crate::geom::cursor_position(app)
}

/// Widget'ın şu an durması gereken yer (bkz. [`Saved::resolve`]).
fn target(app: &tauri::AppHandle) -> Option<Place> {
    let (screens, s) = (identified(app), scale(app));
    let store = &app.state::<AppState>().store;
    let saved = Saved::read(store.get_value("widgetPos"), store.get_value("widgetDockParams"));
    if let Some((record, screen)) = saved.upgrade(&screens, s) {
        save(app, &record, screen, s);
        return Some(record.place_on(screen, s));
    }
    saved.resolve(&screens, s)
}

fn save(app: &tauri::AppHandle, record: &Record, screen: &Screen, s: f64) {
    let (pos, dock) = record.to_store(screen, s);
    let store = &app.state::<AppState>().store;
    store.set("widgetPos", pos);
    store.set("widgetSide", &dock["side"]);
    store.set("widgetDockParams", &dock);
}

fn put(window: &tauri::WebviewWindow, r: Area) {
    #[cfg(target_os = "windows")]
    let placed = platform::windows::place_topmost(
        window,
        (r.x as i32, r.y as i32, r.w as i32, r.h as i32),
    );
    #[cfg(not(target_os = "windows"))]
    let placed = crate::geom::place(window, r.x, r.y, r.w, r.h)
        .and_then(|()| platform::set_window_level(window, WindowLevel::ScreenSaver))
        .and_then(|()| platform::order_front(window));
    if let Err(e) = placed {
        log::warn!("widget yerleştirilemedi: {e}");
    }
}

/// Pencereyi hesaplanan yere koyar ve sayfaya düzeni bildirir. Ana thread'de.
fn apply(app: &tauri::AppHandle) {
    let Some(window) = app.get_webview_window(LABEL) else { return };
    let now = with_state(|st| (st.canvas.rect(), st.canvas.layout()));
    let Some((rect, layout)) = now else { return };
    put(&window, rect);
    super::emit_to(app, LABEL, "widget-layout", layout);
}

/// Sayfa (yeniden) yüklendi: her şey kapalı ve düzeni bilmiyor.
pub fn notify_layout(app: &tauri::AppHandle) {
    on_main(app, |app| {
        with_state(|st| st.canvas.ready(Open::Closed));
        apply(app);
    });
}

pub fn create(app: &tauri::AppHandle) -> Result<tauri::WebviewWindow, String> {
    // Ekran okunamıyorsa (hepsi uykuda) geçici bir yer; ekran gelince `relocate` düzeltiyor.
    const ASLEEP: Place =
        Place { center: (1154.0, 136.0), side: Side::Right, up: false, unit: 1.0 };
    let place = target(app).unwrap_or(ASLEEP);
    let canvas = Canvas::new(place, scale(app), Open::Closed);
    let size = canvas.rect();
    *STATE.lock().unwrap() = Some(State { canvas, drag: None });
    // Yeni sayfa aynı alanları bildirir; eski pencerenin kaydı duruyorsa değişmemiş sayılırdı.
    super::hit_test::clear(app, LABEL);

    let window = super::build(
        app,
        super::WindowSpec {
            label: LABEL,
            url: "widget/widget.html",
            width: size.w / place.unit,
            height: size.h / place.unit,
            transparent: true,
            decorations: false,
            resizable: false,
            shadow: false,
            skip_taskbar: true,
            always_on_top: true,
            level: Some(WindowLevel::ScreenSaver),
            all_spaces: true,
            background: Some((0, 0, 0, 0)),
            visible: false,
            ..Default::default()
        },
    )?;

    // Yakalamadan hemen önce gizleniyor; solarak giderse hayaleti görüntüye giriyor.
    #[cfg(target_os = "windows")]
    platform::windows::disable_transitions(&window);
    #[cfg(target_os = "windows")]
    rebuild_on_crash(app, &window);

    // Düzen burada da gidiyor ama sayfa henüz yüklenmemiş olabilir; asıl bildirim
    // `window_ready`de. Sayfa o zamana kadar içeriği gizli tutuyor (`layout-pending`).
    show_inactive(app);
    push_config(app);
    start_topmost_keeper(app);
    Ok(window)
}

/// Widget'ı ODAK ÇALMADAN gösterir ve yerine koyar: yüzen bir araç, kullanıcının yazdığı
/// yerden klavyeyi almamalı. `show()` iki sistemde de pencereyi etkinleştiriyor;
/// `focusable(false)` ise sürüklemeyi ve arama kutusunu bozardı.
///
/// Yer gösterdikten SONRA veriliyor: macOS gizli pencereye verilen konumu yok sayıyor, ekran
/// da pencere gizliyken değişmiş olabilir.
pub fn show_inactive(app: &tauri::AppHandle) {
    on_main(app, |app| {
        let Some(w) = app.get_webview_window(LABEL) else { return };
        if let Err(e) = platform::show_inactive(&w) {
            log::warn!("widget odak almadan gösterilemedi ({e}) — show() ile devam");
            let _ = w.show();
        }
        apply(app);
    });
}

pub fn toggle(app: &tauri::AppHandle, show: bool) {
    if show {
        if app.get_webview_window(LABEL).is_some() {
            show_inactive(app);
        } else if let Err(e) = create(app) {
            log::error!("widget kurulamadı: {e}");
        }
    } else {
        super::close_if_open(app, LABEL);
    }
}

/// Sayfanın süreci çökerse pencereyi yeniler: yerinde, kendiliğinden düzelmeyen koyu bir kutu
/// kalıyor, paneller yukarı açılırken 663×666 px.
///
/// Yenisi de hemen çöküyorsa (bozuk WebView2, bellek bitti) bu sonsuza dek sürerdi; o zaman
/// pencere yalnız kaldırılıyor, ayardan açınca kuruluyor.
#[cfg(target_os = "windows")]
fn rebuild_on_crash(app: &tauri::AppHandle, window: &tauri::WebviewWindow) {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        COREWEBVIEW2_PROCESS_FAILED_KIND, COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED,
        COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED,
    };
    use webview2_com::ProcessFailedEventHandler;

    const LOOP: Duration = Duration::from_secs(30);
    static LAST: Mutex<Option<Instant>> = Mutex::new(None);

    let app = app.clone();
    let hooked = window.with_webview(move |webview| {
        let handler = ProcessFailedEventHandler::create(Box::new(move |_, args| {
            let mut kind = COREWEBVIEW2_PROCESS_FAILED_KIND::default();
            if let Some(args) = &args {
                unsafe { args.ProcessFailedKind(&mut kind)? };
            }
            // Ötekileri (ekran kartı, yardımcılar) WebView2 kendisi yeniden başlatıyor.
            if !matches!(
                kind,
                COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED
                    | COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED
            ) {
                return Ok(());
            }
            let why = args.as_ref().map(super::capture_pool::exit_details).unwrap_or_default();
            let looping =
                LAST.lock().unwrap().replace(Instant::now()).is_some_and(|at| at.elapsed() < LOOP);
            log::error!(
                "widget: sayfanın süreci çöktü (tür {}, {why}) — pencere {}",
                kind.0,
                if looping { "kaldırılıyor" } else { "yenileniyor" }
            );
            // Webview kendi olayının içinden yok edilemez.
            let app = app.clone();
            std::thread::spawn(move || {
                let Some(window) = app.get_webview_window(LABEL) else { return };
                let _ = window.destroy();
                if !looping {
                    create_again(&app);
                }
            });
            Ok(())
        }));
        let mut token = 0;
        let added = unsafe {
            webview.controller().CoreWebView2().and_then(|w| w.add_ProcessFailed(&handler, &mut token))
        };
        if let Err(e) = added {
            log::warn!("widget: çökme bildirimi kurulamadı: {e}");
        }
    });
    if let Err(e) = hooked {
        log::warn!("widget: çökme bildirimi kurulamadı: {e}");
    }
}

/// Yok edilen pencerenin yerine yenisini kurar. Ana thread'den çağrılmamalı: bekliyor.
#[cfg(target_os = "windows")]
fn create_again(app: &tauri::AppHandle) {
    let started = Instant::now();
    // Etiket, pencere gerçekten gidince boşa çıkıyor. Yakalama sürerken de gösterilmemeli:
    // seçim ekranının üstünde dururdu.
    while app.get_webview_window(LABEL).is_some() || crate::capture::is_active(app) {
        if started.elapsed() > Duration::from_secs(600) {
            return;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    toggle(app, app.state::<AppState>().settings().show_widget());
}

/// Widget'ın üstte ve yerinde kalmasını periyodik olarak yeniden dayatır.
///
/// 10 sn yeterli: bu yalnız bir emniyet ağı, her gösterimde ve her değişimde zaten
/// dayatılıyor. İzleyicinin iki yoklaması arasında çıkıp takılan ekranı da bu topluyor.
fn start_topmost_keeper(app: &tauri::AppHandle) {
    static RUNNING: AtomicBool = AtomicBool::new(false);
    if RUNNING.swap(true, Ordering::AcqRel) {
        return;
    }
    let handle = app.clone();
    std::thread::spawn(move || loop {
        std::thread::sleep(Duration::from_secs(10));
        let h = handle.clone();
        let alive = handle
            .run_on_main_thread(move || {
                let Some(w) = h.get_webview_window(LABEL) else { return };
                if w.is_visible().unwrap_or(false) {
                    if let Some(rect) = with_state(|st| st.canvas.rect()) {
                        put(&w, rect);
                    }
                }
            })
            .is_ok();
        if !alive {
            RUNNING.store(false, Ordering::Release);
            break;
        }
    });
}

pub fn push_config(app: &tauri::AppHandle) {
    let s = app.state::<AppState>();
    let set = s.settings();
    super::emit_to(
        app,
        LABEL,
        "widget-config",
        serde_json::json!({
            "transparent": set.widget_transparent(),
            "color": set.widget_color(),
            "opacity": set.widget_opacity(),
        }),
    );
}

pub fn handle_action(app: &tauri::AppHandle, action: &str, data: Option<serde_json::Value>) {
    let data = data.unwrap_or_default();
    let open = |open: Open| {
        on_main(app, move |app| {
            with_state(|st| st.canvas.set_open(open));
            apply(app);
        })
    };
    match action {
        "expand" | "collapse-history" => open(Open::Menu),
        "expand-history" => open(Open::History),
        "collapse" => open(Open::Closed),
        // Sayfa içeriği gizledi ve yeni düzeni uyguladı: pencere yeni şekline girebilir.
        // Sayfa o anki durumunu da söylüyor ki açık bir panel kapalı boya sıkıştırılmasın.
        "relayout-ready" => {
            let open = match data["state"].as_str() {
                Some("expanded") => Open::Menu,
                Some("history") => Open::History,
                _ => Open::Closed,
            };
            on_main(app, move |app| {
                with_state(|st| st.canvas.ready(open));
                apply(app);
            });
        }
        "drag" | "drag-end" => {
            let id = data["id"].as_u64().unwrap_or(0);
            let grab = data["gx"].as_f64().zip(data["gy"].as_f64());
            let end = action == "drag-end";
            on_main(app, move |app| if end { finish_drag(app, id, grab) } else { drag(app, id, grab) });
        }
        "focus-back" => give_focus_back(app),
        "open-list" => crate::windows::main_window::show(app),
        "note-front-app" => platform::note_front_app(),
        "quickpaste" => super::quickpaste::toggle(app),
        "capture-draw" => crate::capture::start(app, "draw"),
        "capture-ocr" => crate::capture::start(app, "ocr"),
        "capture-video" => crate::capture::start(app, "video"),
        "capture-scroll" => crate::capture::start(app, "scroll"),
        other => log::warn!("bilinmeyen widget eylemi: {other}"),
    }
}

/// Kullanıcının widget'la işi bitti: klavye, widget'a tıklamadan önceki pencereye dönsün.
pub fn give_focus_back(app: &tauri::AppHandle) {
    let Some(window) = app.get_webview_window(LABEL) else { return };
    let viewer = app
        .get_webview_window(super::viewer::LABEL)
        .filter(|w| w.is_visible().unwrap_or(false));
    platform::give_focus_back(&window, viewer.as_ref());
}

/// `grab`: imlecin düğmenin ortasına uzaklığı, sayfa pikseli. Yoksa ilk olayda ölçülüyor.
fn drag(app: &tauri::AppHandle, id: u64, grab: Option<Point>) {
    let Some(window) = app.get_webview_window(LABEL) else { return };
    let Some(cursor) = cursor(app) else { return };
    let (screens, s) = (screens(app), scale(app));
    let rect = with_state(|st| {
        if id == FINISHED_DRAG.load(Ordering::Acquire) {
            return None; // bu sürükleme bitti, isteği geç geldi
        }
        let now = st.canvas.place();
        let grab = match (&st.drag, grab) {
            (Some(d), _) if d.id == id => d.grab,
            (_, Some((x, y))) => (x * now.unit, y * now.unit),
            (_, None) => (cursor.0 - now.center.0, cursor.1 - now.center.1),
        };
        let raw = (cursor.0 - grab.0, cursor.1 - grab.1);
        st.drag = Some(Drag { id, grab, raw, at: Instant::now() });
        if st.canvas.is_waiting() {
            return None; // şekil değişiyor; sayfa hazır olunca kalınan yerden sürer
        }
        // Sayfa sürükleme başlayınca açık menüyü kapatıyor; pencere de kapalı boyda.
        st.canvas.set_open(Open::Closed);
        st.canvas.slide(follow(&screens, raw, s, now.unit));
        Some(st.canvas.rect())
    });
    if let Some(rect) = rect.flatten() {
        put(&window, rect);
    }
}

fn finish_drag(app: &tauri::AppHandle, id: u64, grab: Option<Point>) {
    FINISHED_DRAG.store(id, Ordering::Release);
    let cursor = cursor(app);
    let raw = with_state(|st| {
        let unit = st.canvas.place().unit;
        // `drag`ların hepsi `drag-end`den sonraya kalmış olabilir.
        let now = || cursor.zip(grab).map(|((x, y), (gx, gy))| (x - gx * unit, y - gy * unit));
        st.drag.take().map(|d| d.raw).or_else(now)
    });
    if let Some(raw) = raw.flatten() {
        drop_at(app, raw);
    }
}

/// Kullanıcı widget'ı buraya bıraktı. Kaydın değiştiği tek yer.
fn drop_at(app: &tauri::AppHandle, raw: Point) {
    let (screens, s) = (identified(app), scale(app));
    let Some((record, screen)) = Record::drop_at(&screens, raw, s) else { return };
    let place = record.place_on(screen, s);
    log::info!(
        "widget bırakıldı: {:?} ({:.0},{:.0}) taraf={}",
        screen.name,
        place.center.0,
        place.center.1,
        place.side.as_str()
    );
    save(app, &record, screen, s);
    with_state(|st| st.canvas.update(place, s));
    apply(app);
}

/// Ekranlar ya da boyut değişti: widget'ı durması gereken yere getirir. Kayda dokunmuyor.
///
/// `turn`: panellerin açılacağı yön de yenilensin.
fn relocate(app: &tauri::AppHandle, turn: bool) {
    let Some(mut place) = target(app) else { return };
    let s = scale(app);
    let moved = with_state(|st| {
        if st.dragging() {
            return false; // bırakınca zaten yeni ekranlara göre yerleşecek
        }
        if !turn {
            place.up = st.canvas.place().up;
        }
        st.canvas.update(place, s);
        true
    });
    if moved == Some(true) {
        apply(app);
    }
}

/// Boyut ayarı değişti (kaydırıcı sürüklenirken adım adım geliyor).
///
/// Yön, kaydırıcı durunca yenileniyor: değişimi içeriği bir an gizliyor, büyürken olursa
/// widget göz kırpar.
pub fn update_scale(app: &tauri::AppHandle) {
    static STEP: AtomicU64 = AtomicU64::new(0);
    let step = STEP.fetch_add(1, Ordering::AcqRel) + 1;
    on_main(app, |app| relocate(app, false));
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        crate::tokio_sleep(350).await;
        if STEP.load(Ordering::Acquire) == step {
            on_main(&app, |app| relocate(app, true));
        }
    });
}

/// Ekran düzenini izler: ekran takılıp çıkınca, ölçeği ya da görev çubuğu değişince widget
/// yerini yeniden buluyor.
///
/// Olay değil yoklama: Tauri'de Electron'un `display-added/removed`ının karşılığı yok.
/// Windows'ta sorgu ana thread'i beklemiyor ve ucuz; macOS'ta bekliyor, orada daha seyrek.
pub fn start_display_watcher(app: &tauri::AppHandle) {
    static RUNNING: AtomicBool = AtomicBool::new(false);
    if RUNNING.swap(true, Ordering::AcqRel) {
        return;
    }
    let every = Duration::from_secs(if cfg!(target_os = "windows") { 1 } else { 3 });
    let app = app.clone();
    std::thread::spawn(move || {
        // Sonsuz döngü: her tur kendi pool'unda — bkz. `platform::autoreleasepool`.
        let mut last = platform::autoreleasepool(|| screens(&app));
        loop {
            std::thread::sleep(every);
            let now = platform::autoreleasepool(|| screens(&app));
            if now != last {
                log::info!("ekran düzeni değişti ({} ekran) — widget yerine konuyor", now.len());
                last = now;
                displays_changed(&app);
            }
        }
    });
}

/// Üç kez: Windows, ekran değişince pencereleri kendisi de taşıyor ve bu saniyeler sürebiliyor.
fn displays_changed(app: &tauri::AppHandle) {
    static ROUND: AtomicU64 = AtomicU64::new(0);
    let round = ROUND.fetch_add(1, Ordering::AcqRel) + 1;
    let app = app.clone();
    std::thread::spawn(move || {
        for wait in [500, 1500, 3000] {
            std::thread::sleep(Duration::from_millis(wait));
            if ROUND.load(Ordering::Acquire) != round {
                return; // daha yeni bir değişim var
            }
            on_main(&app, |app| {
                #[cfg(target_os = "windows")]
                super::capture_pool::refresh(app);
                relocate(app, true);
            });
        }
    });
}

// ── Sınama düzeneklerinin erişimi ────────────────────────────────────────────────────────
// `--widget-race-test`, `--widget-flash-test`, `--qa-capture=widgetdrag`.

/// İmlecin yerine geçen nokta (dünya): düzenek kullanıcının faresine dokunmadan sürüklesin.
#[cfg(debug_assertions)]
pub static DEBUG_CURSOR: Mutex<Option<Point>> = Mutex::new(None);

/// Düğmenin EKRANDAKİ yeri (sol üst köşe + kenar, dünya): hesaptan değil, pencerenin gerçek
/// köşesinden.
#[cfg(debug_assertions)]
pub fn debug_button_rect(app: &tauri::AppHandle) -> (f64, f64, f64) {
    let corner = app.get_webview_window(LABEL).and_then(|w| {
        let world = if cfg!(target_os = "windows") { 1.0 } else { w.scale_factor().ok()? };
        w.inner_position().ok().map(|p| (p.x as f64 / world, p.y as f64 / world))
    });
    let layout = with_state(|st| (st.canvas.layout(), st.canvas.place().unit));
    let (Some((x, y)), Some((l, unit))) = (corner, layout) else { return (0.0, 0.0, 0.0) };
    let half = 34.0 * l.scale;
    (x + (l.ax - half) * unit, y + (l.ay - half) * unit, 2.0 * half * unit)
}

/// Widget'ı ortası `(x, y)`ye bırakılmış gibi yerleştirir. Ana thread'den.
#[cfg(debug_assertions)]
pub fn debug_drop_at(app: &tauri::AppHandle, x: f64, y: f64) {
    drop_at(app, (x, y));
}

#[cfg(debug_assertions)]
pub fn debug_is_dragging() -> bool {
    with_state(|st| st.drag.is_some()) == Some(true)
}
