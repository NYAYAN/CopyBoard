//! Windows: yakalama overlay'leri KALICI — bir kez kurulur, sonra yalnız gösterilip gizlenir.
//!
//! ## Neden — ölçüldü (2026-12-24)
//!
//! wry her webview'ı ANA THREAD'de kuruyor ve WebView2 cevap verene dek orada bekliyor
//! (`webview2_com::wait_with_pump`). O sırada tao'nun olay kuyruğu servis edilmiyor:
//! basılan kısayollar birikiyor, pencere nihayet gelince hepsi birden işleniyor ve
//! kullanıcı yalnız "İşlem devam ediyor..." görüyordu. Overlay her yakalamada yeniden
//! kurulduğu için bu HER basışta olabiliyordu: 14 gizli kurulumda medyan 356 ms, en
//! uzunu 7,5 sn; sahadaki günlükte kare +23,9 ve +37,8 sn'de teslim edilmiş.
//!
//! Artık pencere, kullanıcı basmadan önce kuruluyor ([`prewarm`]). Basışta yapılan iş:
//! doğru sayfa yüklü mü bak, yerleştir, kareyi ver, göster. Oturum bitince pencere
//! gizleniyor ve sayfası tazeleniyor — görüntü belleği bırakılıyor, önceki oturumdan
//! durum kalmıyor.
//!
//! ## Bedeli
//!
//! Kapanan pencerenin kendiliğinden sıfırladığı her şey artık AÇIKÇA geri alınmalı:
//! tıklama geçirgenliği, içerik koruması, üstte olma ([`acquire`]) ve sayfanın el
//! sıkışması (`capture::Handshake`).
//!
//! Buradaki işlevler ana thread'de koşuyor; [`prewarm`] ve [`refresh`] kendileri devrediyor.

use std::collections::BTreeMap;
use std::sync::atomic::{AtomicBool, AtomicIsize, AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use tauri::{Manager, WebviewWindow};
use webview2_com::Microsoft::Web::WebView2::Win32::{
    COREWEBVIEW2_PROCESS_FAILED_KIND, COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED,
    COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED,
};
use webview2_com::ProcessFailedEventHandler;

use super::capture::{build_window, is_content_protected, label_for, url_for, PREFIX};
use crate::capture;
use crate::geom::{self, MonitorInfo};
use crate::platform::windows as os;

/// Boşta bekleyen overlay'in kipi: ekran görüntüsü (renk seçici de aynı sayfa).
const IDLE_MODE: &str = "draw";

/// Açılışta ana pencere belirip boyansın; ön kurulum onunla yarışmasın.
const PREWARM_DELAY: Duration = Duration::from_millis(800);
/// Ön kurulum adımları arasında kuyrukta bekleyen kısayollara bırakılan pay.
const STEP_GAP: Duration = Duration::from_millis(120);
/// Sayfa bu sürede "hazırım" demezse pencere bozulmuş sayılıyor.
const PAGE_TIMEOUT: Duration = Duration::from_secs(15);
/// Aynı overlay bu süre içinde ikinci kez çökerse hemen yenilenmiyor (bkz. [`rebuild_on_crash`]).
const CRASH_LOOP: Duration = Duration::from_secs(30);

/// Sayfa adreslerini birbirinden ayıran sayaç (bkz. [`next_address`]).
static PAGE_NO: AtomicU64 = AtomicU64::new(0);
/// Oturum başlarken kullanıcının çalıştığı pencere; 0 = yok.
static PREVIOUS_FRONT: AtomicIsize = AtomicIsize::new(0);
/// Yok edilip yeniden kurulacak overlay'ler.
static REBUILDING: Mutex<Vec<String>> = Mutex::new(Vec::new());
/// Aynısı, ama ekrandaki oturum sürerken (bkz. [`replace`]).
static REPLACING: Mutex<Vec<String>> = Mutex::new(Vec::new());
/// Overlay'lerin son çökme anı.
static CRASHES: Mutex<BTreeMap<String, Instant>> = Mutex::new(BTreeMap::new());

/// `/snipper/snipper.html?n=7`. Sorgu dizgesini varlık çözücü yok sayıyor; tek işi, aynı
/// sayfanın iki yüklenişini ayırt edilebilir kılmak.
fn next_address(path: &str) -> String {
    format!("/{path}?n={}", PAGE_NO.fetch_add(1, Ordering::Relaxed) + 1)
}

fn index_of(label: &str) -> Option<usize> {
    label.strip_prefix(PREFIX)?.parse().ok()
}

// ── Oturum ───────────────────────────────────────────────────────────────────

/// Oturum için overlay'i hazırlar: varsa yeniden kullanır, yoksa (ön kurulum henüz
/// yetişmediyse) şimdi kurar.
pub fn acquire(
    app: &tauri::AppHandle,
    mode: &str,
    index: usize,
    monitor: &MonitorInfo,
) -> Result<(), String> {
    let label = label_for(index);
    let path = url_for(mode);
    super::hit_test::clear(app, &label);

    let window = match app.get_webview_window(&label) {
        Some(w) => {
            if capture::page_path(app, &label) != Some(path) {
                load_page(app, &w, path);
            }
            w
        }
        None => build(app, index, path, monitor)?,
    };

    let set = |what: &str, r: Result<(), String>| {
        if let Err(e) = r {
            log::warn!("{label}: {what} ayarlanamadı: {e}");
        }
    };
    set("tıklanabilirlik", window.set_ignore_cursor_events(false).map_err(|e| e.to_string()));
    set(
        "içerik koruması",
        window.set_content_protected(is_content_protected(mode)).map_err(|e| e.to_string()),
    );
    // Kaydetme paneli açılırken indiriliyor; kaydetme başarılıysa geri kaldıran yok.
    set("üstte olma", window.set_always_on_top(true).map_err(|e| e.to_string()));
    set("konum", place(&window, monitor));
    capture::remember_overlay(app, &label, monitor);
    Ok(())
}

/// Göstermeden hemen önce. İsabet izleyicisi kendi thread'inden, oturum kapanırken
/// verdiği son kararı [`dismiss`]ten SONRA uygulatmış olabilir; pencere o hâlde
/// "görünüyor ama fare hiçbir şey yapmıyor" durumunda açılırdı.
pub fn before_show(app: &tauri::AppHandle, window: &WebviewWindow) {
    let _ = window.set_ignore_cursor_events(false);
    super::hit_test::invalidate(app, window.label());
}

/// Overlay'i oturumdan çıkarır: gizler ve sayfasını bir sonraki basış için tazeler.
pub fn dismiss(app: &tauri::AppHandle, label: &str) {
    super::hit_test::clear(app, label);
    let Some(window) = app.get_webview_window(label) else { return };

    // Yerli kaydetme paneli hâlâ açıksa sahibi olan bu pencere DEVRE DIŞI. Gizlemek
    // paneli ortada, overlay'i de sonraki oturumda tıklanamaz bırakırdı; pencereyle
    // birlikte paneli de kapatan eski yol doğru olan.
    if !os::is_enabled(&window) {
        rebuild(app, label);
        return;
    }
    if let Err(e) = window.hide() {
        log::warn!("{label}: gizlenemedi: {e}");
    }
    let _ = window.set_ignore_cursor_events(false);
    load_page(app, &window, url_for(IDLE_MODE));
}

/// Kullanıcının yazdığı pencere. Oturum bitince ön plan ona dönecek.
pub fn note_foreground() {
    PREVIOUS_FRONT.store(os::foreground::user_window().unwrap_or(0), Ordering::Release);
}

/// Ön plan hâlâ overlay'deyse yakalamadan önceki pencereye bırakır.
pub fn give_foreground_back(app: &tauri::AppHandle, labels: &[String]) {
    let target = PREVIOUS_FRONT.swap(0, Ordering::AcqRel);
    if target == 0 {
        return;
    }
    let overlays: Vec<WebviewWindow> =
        labels.iter().filter_map(|l| app.get_webview_window(l)).collect();
    os::hand_foreground_over(&overlays, target);
}

// ── Pencere ve sayfa ─────────────────────────────────────────────────────────

fn build(
    app: &tauri::AppHandle,
    index: usize,
    path: &'static str,
    monitor: &MonitorInfo,
) -> Result<WebviewWindow, String> {
    let started = Instant::now();
    let label = label_for(index);
    let address = next_address(path);
    // Tarif `&'static str` istiyor. Pencere monitör başına bir kez kuruluyor (ve ancak
    // bozulursa yeniden), yani bırakılan birkaç bayt birikmiyor.
    let leaked_label: &'static str = Box::leak(label.clone().into_boxed_str());
    let leaked_url: &'static str =
        Box::leak(address.trim_start_matches('/').to_string().into_boxed_str());

    capture::expect_page(app, &label, path, &address);
    let window = build_window(app, leaked_label, leaked_url, monitor, false)?;
    os::disable_transitions(&window);
    if let Err(e) = place(&window, monitor) {
        log::warn!("{label}: overlay konumlandırılamadı: {e}");
    }

    let (h, l) = (app.clone(), label.clone());
    window.on_window_event(move |event| match event {
        // Alt+F4 oturumu kapatsın, pencereyi değil.
        tauri::WindowEvent::CloseRequested { api, .. } => {
            api.prevent_close();
            capture::close_all(&h, None);
        }
        tauri::WindowEvent::Destroyed => {
            // İkisi de okunuyor: listede unutulan etiket bir daha yenilenemezdi.
            let (replacing, rebuilding) = (take(&REPLACING, &l), take(&REBUILDING, &l));
            if replacing && capture::in_session(&h, &l) {
                super::hit_test::clear(&h, &l);
                resume(&h, &l);
                return;
            }
            capture::overlay_destroyed(&h, &l);
            if replacing || rebuilding {
                refresh(&h);
            }
        }
        _ => {}
    });
    rebuild_on_crash(app, &window);

    log::info!("{label}: overlay kuruldu ({} ms)", started.elapsed().as_millis());
    watch_page(app, &label, address);
    Ok(window)
}

/// Yalnız gerekiyorsa taşır: aynı dikdörtgeni yeniden vermek sayfaya boşuna `resize` yollardı.
fn place(window: &WebviewWindow, monitor: &MonitorInfo) -> Result<(), String> {
    let (x, y, w, h) = geom::physical_rect(monitor);
    let in_place = window.outer_position().is_ok_and(|p| (p.x, p.y) == (x, y))
        && window.inner_size().is_ok_and(|s| (s.width, s.height) == (w, h));
    if in_place {
        return Ok(());
    }
    geom::place_on_monitor(window, monitor)
}

/// Sayfayı değiştirir ya da baştan yükler.
///
/// Açılış verisi `sessionStorage` üzerinden veriliyor: `initialization_script` pencere
/// kurulurken sabitlendi, o günkü dil ve temayı taşıyor (bkz. `windows::boot_script`).
/// `replace` — geçmiş girdisi birikmesin.
///
/// İlk satır yarıda kalan komutların İKİNCİ kez çalışmasını önlüyor. Kopyalama ve metin
/// tanıma oturumu kendi içinde kapatıyor, yani sayfa çoğu zaman cevap yoldayken terk
/// ediliyor. Tauri'nin köprüsü yarıda kesilen isteği "özel protokol çalışmıyor" sanıp aynı
/// komutu `postMessage` ile yeniden yolluyor (`tauri/scripts/ipc-protocol.js`): görüntü iki
/// kez kopyalanır, geç gelen ikinci `close_all` da yeni açılan oturumu kapatırdı.
fn load_page(app: &tauri::AppHandle, window: &WebviewWindow, path: &'static str) {
    let address = next_address(path);
    capture::expect_page(app, window.label(), path, &address);
    let boot = super::boot_payload(app, crate::commands::core::os_prefers_dark(app));
    let script = format!(
        "try {{ chrome.webview.postMessage = () => {{}}; }} catch (e) {{}} \
         try {{ sessionStorage.setItem('__COPYBOARD_BOOT__', JSON.stringify({boot})); }} catch (e) {{}} \
         location.replace('{address}');"
    );
    if let Err(e) = window.eval(script) {
        log::warn!("{}: sayfa değiştirilemedi: {e}", window.label());
    }
    watch_page(app, window.label(), address);
}

/// Boştaki sayfaları yeniden yükler (dil değişimi). Ekrandaki oturuma dokunmaz: onun
/// sayfası kapanırken zaten yenileniyor.
pub fn reload_idle(app: &tauri::AppHandle) {
    let h = app.clone();
    let _ = app.run_on_main_thread(move || {
        for (label, window) in h.webview_windows() {
            if index_of(&label).is_some() && !capture::in_session(&h, &label) {
                load_page(&h, &window, url_for(IDLE_MODE));
            }
        }
    });
}

/// Yüklenen sayfa hiç cevap vermezse (renderer çöktü, WebView2 takıldı) pencereyi yeniler —
/// kullanıcı bir sonraki basışında ölü bir pencereyle karşılaşmasın.
fn watch_page(app: &tauri::AppHandle, label: &str, address: String) {
    let (h, label) = (app.clone(), label.to_string());
    std::thread::spawn(move || {
        std::thread::sleep(PAGE_TIMEOUT);
        let inner = h.clone();
        let _ = h.run_on_main_thread(move || {
            // Oturum sürüyorsa karar `capture::watch_opening`in.
            if capture::is_waiting_for(&inner, &label, &address) && !capture::is_active(&inner) {
                log::warn!("{label}: sayfa {PAGE_TIMEOUT:?} içinde hazır olmadı — pencere yenileniyor");
                rebuild(&inner, &label);
            }
        });
    });
}

/// Sayfanın süreci çökerse pencereyi O AN yeniler. Kalıcı pencere kendiliğinden düzelmiyor:
/// bir sonraki basış ölü sayfadan cevap bekler, süre dolunca (`capture::OPEN_TIMEOUT`) boşa
/// giderdi. Çökme oturum ortasındaysa da ekranda Esc'e cevap vermeyen bir örtü kalırdı.
///
/// Yenisi de hemen çöküyorsa (bozuk WebView2, bellek bitti) bu sonsuza dek sürer ve ana
/// thread'i meşgul ederdi. O zaman pencere yalnız kaldırılıyor; basışta [`acquire`] kuruyor.
fn rebuild_on_crash(app: &tauri::AppHandle, window: &WebviewWindow) {
    let (h, label) = (app.clone(), window.label().to_string());
    let hooked = window.with_webview(move |webview| {
        let failed = label.clone();
        let handler = ProcessFailedEventHandler::create(Box::new(move |_, args| {
            let mut kind = COREWEBVIEW2_PROCESS_FAILED_KIND::default();
            if let Some(args) = args {
                unsafe { args.ProcessFailedKind(&mut kind)? };
            }
            // Ekran kartı ve yardımcı süreçleri WebView2 kendisi yeniden başlatıyor.
            if !matches!(
                kind,
                COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED
                    | COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED
            ) {
                return Ok(());
            }
            let looping = CRASHES
                .lock()
                .unwrap()
                .insert(failed.clone(), Instant::now())
                .is_some_and(|last| last.elapsed() < CRASH_LOOP);
            log::error!(
                "{failed}: sayfanın süreci çöktü (tür {}) — pencere {}",
                kind.0,
                if looping { "kaldırılıyor, basışta kurulacak" } else { "yenileniyor" }
            );
            // Webview kendi olayının içinden yok edilemez; ayrı thread işi kuyruğa bırakıyor.
            let (h, label) = (h.clone(), failed.clone());
            std::thread::spawn(move || {
                let inner = h.clone();
                let _ = h.run_on_main_thread(move || {
                    if !looping {
                        rebuild(&inner, &label);
                    } else if let Some(window) = inner.get_webview_window(&label) {
                        let _ = window.destroy();
                    }
                });
            });
            Ok(())
        }));
        let mut token = 0;
        let added = unsafe {
            webview.controller().CoreWebView2().and_then(|w| w.add_ProcessFailed(&handler, &mut token))
        };
        if let Err(e) = added {
            log::warn!("{label}: çökme bildirimi kurulamadı: {e}");
        }
    });
    if let Err(e) = hooked {
        log::warn!("{}: çökme bildirimi kurulamadı: {e}", window.label());
    }
}

/// Pencereyi yok eder; yenisi `Destroyed` geldikten sonra kuruluyor (etiket ancak o
/// zaman boşa çıkıyor).
pub fn rebuild(app: &tauri::AppHandle, label: &str) {
    destroy_and_note(app, label, &REBUILDING);
}

/// Sayfası takılan pencerenin yerine, oturum SÜRERKEN yenisini kurar. Bekleyen kare
/// `capture::Handshake`te duruyor ve yeni sayfa "hazırım" deyince ona veriliyor.
pub fn replace(app: &tauri::AppHandle, label: &str) {
    // Eski sayfa tam bu sırada "hazırım" diyebilir: kareyi alır, onunla birlikte yok olurdu.
    // Adresi silinen sayfanın sözü dinlenmiyor.
    if let Some(path) = capture::page_path(app, label) {
        capture::expect_page(app, label, path, "");
    }
    destroy_and_note(app, label, &REPLACING);
}

fn destroy_and_note(app: &tauri::AppHandle, label: &str, noted: &Mutex<Vec<String>>) {
    let Some(window) = app.get_webview_window(label) else { return };
    {
        let mut list = noted.lock().unwrap();
        if list.iter().any(|l| l == label) {
            return;
        }
        list.push(label.to_string());
    }
    // `destroy`: `close` kendi `CloseRequested` işleyicimize takılırdı.
    if let Err(e) = window.destroy() {
        log::error!("{label}: yok edilemedi: {e}");
        take(noted, label);
    }
}

/// Etiketi listeden çıkarır; oradaydıysa `true`.
fn take(list: &Mutex<Vec<String>>, label: &str) -> bool {
    let mut list = list.lock().unwrap();
    let before = list.len();
    list.retain(|l| l != label);
    list.len() != before
}

/// [`replace`]in ikinci yarısı: eski pencere yok oldu, yenisi aynı oturuma giriyor.
fn resume(app: &tauri::AppHandle, label: &str) {
    let (h, label) = (app.clone(), label.to_string());
    std::thread::spawn(move || {
        // Etiket, `Destroyed` işlendikten sonra boşa çıkıyor.
        std::thread::sleep(STEP_GAP);
        let inner = h.clone();
        let _ = h.run_on_main_thread(move || {
            let Some(index) = index_of(&label) else { return };
            // Oturum bu arada kapandıysa yenisi boşta beklemek için kuruluyor.
            let Some((mode, monitor)) = capture::session_overlay(&inner, &label) else {
                refresh(&inner);
                return;
            };
            if let Err(e) = acquire(&inner, &mode, index, &monitor) {
                log::error!("{label}: oturum sürerken yenilenemedi: {e}");
                capture::overlay_destroyed(&inner, &label);
            }
        });
    });
}

// ── Ön kurulum ───────────────────────────────────────────────────────────────

/// Kısayolların ihtiyaç duyduğu webview'ları kullanıcı basmadan ÖNCE kurar.
///
/// Her adım ana thread'i WebView2 cevap verene dek tutuyor; o yüzden tek seferde değil,
/// aralarında kuyruk işlensin diye birer birer.
pub fn prewarm(app: &tauri::AppHandle) {
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(PREWARM_DELAY);
        while step(&app, prepare_one) {}
        step(&app, |h| {
            if let Err(e) = super::quickpaste::create(h) {
                log::error!("hızlı yapıştır önceden kurulamadı: {e}");
            }
        });
        step(&app, super::toast::prepare);
        log::info!("ön kurulum bitti");
    });
}

/// Eksik overlay'leri kurar, sökülen monitörünkini kaldırır. Herhangi bir thread'den.
pub fn refresh(app: &tauri::AppHandle) {
    static RUNNING: AtomicBool = AtomicBool::new(false);
    if RUNNING.swap(true, Ordering::AcqRel) {
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(STEP_GAP);
        while step(&app, prepare_one) {}
        RUNNING.store(false, Ordering::Release);
    });
}

/// Eksik overlay'lerden BİRİNİ kurar; kurulacak başka kaldıysa `true`.
fn prepare_one(app: &tauri::AppHandle) -> bool {
    // Oturum sürerken dokunma: gereken pencereyi `acquire` kendisi kuruyor.
    if capture::is_active(app) {
        return false;
    }
    let monitors = geom::all_monitors(app);
    if monitors.is_empty() {
        return false; // ekran uykuda ya da kilitli
    }
    for (label, window) in app.webview_windows() {
        if index_of(&label).is_some_and(|i| i >= monitors.len()) {
            log::info!("{label}: monitörü artık yok — pencere kaldırılıyor");
            let _ = window.destroy();
        }
    }
    let missing: Vec<usize> = (0..monitors.len())
        .filter(|i| app.get_webview_window(&label_for(*i)).is_none())
        .collect();
    let Some(&i) = missing.first() else {
        for (i, m) in monitors.iter().enumerate() {
            if let Some(w) = app.get_webview_window(&label_for(i)) {
                let _ = place(&w, m);
            }
        }
        return false;
    };
    if let Err(e) = build(app, i, url_for(IDLE_MODE), &monitors[i]) {
        log::error!("yakalama overlay'i önceden kurulamadı ({i}): {e}");
        return false;
    }
    missing.len() > 1
}

/// İşi ana thread'de koşturup sonucunu bekler, ardından kuyruğa nefes payı bırakır.
fn step<T: Send + Default + 'static>(
    app: &tauri::AppHandle,
    work: impl FnOnce(&tauri::AppHandle) -> T + Send + 'static,
) -> T {
    let (tx, rx) = std::sync::mpsc::channel();
    let h = app.clone();
    let posted = app.run_on_main_thread(move || {
        let _ = tx.send(work(&h));
    });
    let out = if posted.is_ok() { rx.recv().unwrap_or_default() } else { T::default() };
    std::thread::sleep(STEP_GAP);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ayni_sayfanin_iki_yuklenisi_ayirt_edilir() {
        // Bayat `window_ready` ancak bununla eleniyor.
        let (a, b) = (next_address("snipper/snipper.html"), next_address("snipper/snipper.html"));
        assert_ne!(a, b);
        assert!(a.starts_with("/snipper/snipper.html?n="), "sayfa bunu `location`dan kuruyor: {a}");
    }

    #[test]
    fn not_edilen_etiket_bir_kez_okunur() {
        // Listede kalan etiket sonraki yenilemeyi sessizce engellerdi (`destroy_and_note`).
        let list = Mutex::new(vec!["capture-0".to_string(), "capture-1".to_string()]);
        assert!(take(&list, "capture-0"));
        assert!(!take(&list, "capture-0"));
        assert_eq!(*list.lock().unwrap(), ["capture-1"]);
    }

    #[test]
    fn etiketten_monitor_sirasi() {
        assert_eq!(index_of("capture-0"), Some(0));
        assert_eq!(index_of("capture-12"), Some(12));
        assert_eq!(index_of("widget"), None);
        assert_eq!(index_of("capture-"), None);
    }
}
