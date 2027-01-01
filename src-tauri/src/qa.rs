//! `--qa`: hata ayıklama derlemesine özgü kendini-sınama.
//!
//! Rust tarafındaki kullanıcı akışlarını (kopyalama, favori, widget aç/kapa, hızlı
//! yapıştır, görüntüleyici, yakalama overlay'i, toast, tema) renderer'a hiç uğramadan
//! komut işleyicileri üzerinden sırayla çalıştırır ve her adımın SONUCUNU pencere/pano
//! durumundan okuyarak günlüğe yazar: `QA ✓ …` / `QA ✗ …`.
//!
//! Neden var: "kopyalandı diyor ama kopyalanmadı", "widget kapat/aç sonrası gelmiyor",
//! "büyük görüntüle çalışmıyor" gibi raporlarda hatanın renderer'da mı, komutta mı,
//! pencere katmanında mı olduğunu tek çalıştırmada ayırt etmek. Arayüz tıklamaları
//! ayrıca sınanır; bu harness tıklamanın ULAŞTIĞI yerin sağlam olduğunu kanıtlar.
//!
//! Yalnız `debug_assertions` altında derlenir; paketli sürümde yoktur.

#![cfg(debug_assertions)]

use std::sync::mpsc;
use std::time::Duration;

use tauri::Manager;

use crate::state::AppState;

/// Adımı ana thread'de çalıştırır ve dönmesini bekler.
pub(crate) fn on_main<T: Send + 'static>(app: &tauri::AppHandle, f: impl FnOnce(&tauri::AppHandle) -> T + Send + 'static) -> Option<T> {
    let (tx, rx) = mpsc::channel();
    let h = app.clone();
    if app.run_on_main_thread(move || { let _ = tx.send(f(&h)); }).is_err() {
        return None;
    }
    rx.recv_timeout(Duration::from_secs(5)).ok()
}

fn sleep(ms: u64) {
    std::thread::sleep(Duration::from_millis(ms));
}

fn visible(app: &tauri::AppHandle, label: &str) -> Option<bool> {
    app.get_webview_window(label).map(|w| w.is_visible().unwrap_or(false))
}

/// Ekranda kalan yakalama overlay'leri. Windows'ta pencereler oturumlar arasında gizli
/// yaşıyor (bkz. `windows::capture_pool`), orada ölçüt görünürlük.
fn open_overlays(app: &tauri::AppHandle) -> usize {
    app.webview_windows()
        .iter()
        .filter(|(l, _)| l.starts_with(crate::windows::capture::PREFIX))
        .filter(|(_, w)| !cfg!(target_os = "windows") || w.is_visible().unwrap_or(true))
        .count()
}

fn report(ok: bool, what: &str) {
    if ok { log::info!("QA ✓ {what}") } else { log::error!("QA ✗ {what}") }
}

pub fn run(app: tauri::AppHandle) {
    std::thread::Builder::new()
        .name("copyboard-qa".into())
        .spawn(move || {
            sleep(2500); // açılış otursun
            log::info!("QA başlıyor");
            let mut fails = 0usize;
            let mut check = |ok: bool, what: &str| { if !ok { fails += 1; } report(ok, what); };

            // ── 1. Kopyalama: copy_text panoya gerçekten yazıyor mu ──────────
            let probe = format!("QA-{}", std::process::id());
            let p = probe.clone();
            let after = on_main(&app, move |h| {
                crate::commands::clipboard::write_and_record(h, &p);
                crate::platform::clipboard_read_text()
            }).flatten();
            check(after.as_deref() == Some(probe.as_str()), &format!("copy_text panoya yazdı (okunan: {after:?})"));
            sleep(1500);
            let later = crate::platform::clipboard_read_text();
            check(later.as_deref() == Some(probe.as_str()), &format!("pano 1,5 sn sonra hâlâ aynı (okunan: {later:?})"));
            let in_hist = {
                let st = app.state::<AppState>();
                crate::clipboard::history::history(&st.store).iter()
                    .any(|i| i.get("content").and_then(|c| c.as_str()) == Some(probe.as_str()))
            };
            check(in_hist, "kopya geçmişe eklendi");

            // ── 2. Favori ekle / kaldır ───────────────────────────────────────
            let fav = serde_json::json!({ "content": format!("{probe}-fav"), "note": "qa" });
            let f2 = fav.clone();
            on_main(&app, move |h| crate::clipboard::history::add_favorite(h, &f2));
            let fav_id = {
                let st = app.state::<AppState>();
                crate::clipboard::history::favorites(&st.store).iter()
                    .find(|f| f.get("content") == fav.get("content"))
                    .and_then(|f| f.get("id").and_then(|i| i.as_str()).map(str::to_string))
            };
            check(fav_id.is_some(), "favori eklendi");
            if let Some(id) = fav_id {
                let id2 = id.clone();
                on_main(&app, move |h| crate::clipboard::history::remove_favorite(h, &id2));
                let gone = {
                    let st = app.state::<AppState>();
                    !crate::clipboard::history::favorites(&st.store).iter()
                        .any(|f| f.get("id").and_then(|i| i.as_str()) == Some(id.as_str()))
                };
                check(gone, "favori kaldırıldı");
            }
            // Deneme kaydını geçmişten de temizle.
            {
                let ids: Vec<String> = {
                    let st = app.state::<AppState>();
                    crate::clipboard::history::history(&st.store).iter()
                        .filter(|i| i.get("content").and_then(|c| c.as_str()) == Some(probe.as_str()))
                        .filter_map(|i| i.get("id").and_then(|v| v.as_str()).map(str::to_string)).collect()
                };
                for id in ids { on_main(&app, move |h| crate::clipboard::history::delete(h, &id)); }
            }

            // ── 3. Ana pencere göster / gizle ─────────────────────────────────
            on_main(&app, crate::windows::main_window::show);
            sleep(400);
            check(visible(&app, "main") == Some(true), "ana pencere show() sonrası görünür");
            on_main(&app, crate::windows::main_window::hide);
            sleep(300);
            check(visible(&app, "main") == Some(false), "ana pencere hide() sonrası gizli");

            // ── 4. Widget kapat / aç ──────────────────────────────────────────
            on_main(&app, |h| crate::windows::widget::toggle(h, false));
            sleep(800);
            check(app.get_webview_window("widget").is_none(), "widget kapatıldı (pencere yok)");
            on_main(&app, |h| crate::windows::widget::toggle(h, true));
            sleep(1500);
            check(visible(&app, "widget") == Some(true), "widget yeniden açıldı ve görünür");
            sleep(1200); // hit-test bir geçirgenlik değişimi yapsın
            check(visible(&app, "widget") == Some(true), "widget hit-test geçişinden sonra hâlâ görünür");

            // ── 5. Hızlı yapıştır aç / kapa ───────────────────────────────────
            on_main(&app, crate::windows::quickpaste::toggle);
            sleep(600);
            check(visible(&app, "quickpaste") == Some(true), "hızlı yapıştır açıldı");
            on_main(&app, crate::windows::quickpaste::toggle);
            sleep(300);
            check(visible(&app, "quickpaste") == Some(false), "hızlı yapıştır kapandı");

            // ── 6. Toast ──────────────────────────────────────────────────────
            on_main(&app, |h| crate::windows::toast::show(h, "QA toast", "info"));
            sleep(900);
            check(visible(&app, "toast") == Some(true), "toast görünür");

            // ── 7. Görüntüleyici ─────────────────────────────────────────────
            let first = {
                let st = app.state::<AppState>();
                crate::gallery::public_list(&st.store).first()
                    .and_then(|s| s.get("id").and_then(|i| i.as_str()).map(str::to_string))
            };
            match first {
                None => log::warn!("QA – galeri boş, görüntüleyici adımları atlandı"),
                Some(id) => {
                    let id2 = id.clone();
                    on_main(&app, move |h| crate::commands::viewer::open(h, &id2));
                    sleep(1200);
                    check(visible(&app, "viewer") == Some(true), "görüntüleyici açıldı ve görünür");
                    on_main(&app, crate::commands::viewer::minimize);
                    sleep(700);
                    let min = app.get_webview_window("viewer").and_then(|w| w.is_minimized().ok());
                    check(min == Some(true), &format!("görüntüleyici küçültüldü (is_minimized={min:?})"));
                    on_main(&app, |h| { if let Some(w) = h.get_webview_window("viewer") { let _ = w.unminimize(); } });
                    sleep(500);
                    on_main(&app, crate::commands::viewer::toggle_maximize);
                    sleep(700);
                    let max = app.get_webview_window("viewer").and_then(|w| w.is_maximized().ok());
                    check(max == Some(true), &format!("görüntüleyici büyütüldü (is_maximized={max:?})"));
                    on_main(&app, crate::commands::viewer::toggle_maximize);
                    sleep(500);
                    on_main(&app, |h| crate::commands::viewer::nav(h, "next"));
                    sleep(300);
                    on_main(&app, crate::commands::viewer::close);
                    sleep(800);
                    check(app.get_webview_window("viewer").is_none(), "görüntüleyici kapandı (pencere yok)");
                }
            }

            // ── 8. Yakalama overlay'i (draw) ──────────────────────────────────
            on_main(&app, |h| crate::capture::start(h, "draw"));
            sleep(2500);
            let overlays: Vec<String> = app.webview_windows().keys().filter(|l| l.starts_with("capture-")).cloned().collect();
            check(!overlays.is_empty(), &format!("yakalama overlay'i kuruldu ({overlays:?})"));
            let any_visible = overlays.iter().any(|l| visible(&app, l) == Some(true));
            check(any_visible, "en az bir overlay görünür (kare teslim edildi, snip_ready geldi)");
            on_main(&app, |h| crate::capture::close_all(h, None));
            sleep(800);
            check(open_overlays(&app) == 0, "overlay'ler kapandı");
            check(visible(&app, "widget") == Some(true), "yakalama sonrası widget geri geldi");
            let capturing = app.state::<AppState>().runtime.lock().unwrap().is_capturing;
            check(!capturing, "is_capturing bayrağı düştü");

            // ── 9. Video kaydı ve kaydırma akışı (motor düzeyinde) ────────────
            // Overlay/renderer'a uğramadan: kaydediciyi doğrudan başlat, ekranı
            // değiştir (WGC yalnız değişimde kare verir), durdur, dosyayı ölç.
            #[cfg(any(target_os = "macos", target_os = "windows"))]
            {
                let monitors = crate::geom::all_monitors(&app);
                match monitors.first().cloned() {
                    None => log::warn!("QA – monitör yok, kayıt adımları atlandı"),
                    Some(m) => {
                        let path = std::env::temp_dir().join("copyboard-qa-record.mp4");

                        // Hardened runtime'da mikrofon istemi ancak imza
                        // `audio-input` yetkisini taşıyorsa çıkıyor. Bu makinede izin
                        // bir kez verildikten sonra yetkisiz paket de çalışıyor gibi
                        // görünebilir — ama YENİ her kullanıcıda istem hiç çıkmaz.
                        // Bunu ancak imzanın kendisine bakmak yakalıyor. Paketsiz
                        // koşuda (`target/debug/copyboard`) imza yok, denetim atlanıyor.
                        #[cfg(target_os = "macos")]
                        {
                            let bundled = std::env::current_exe()
                                .map(|p| p.to_string_lossy().contains(".app/Contents/MacOS/"))
                                .unwrap_or(false);
                            if bundled {
                                check(
                                    crate::platform::macos::permissions::has_entitlement("com.apple.security.device.audio-input"),
                                    "imza mikrofon yetkisini taşıyor (com.apple.security.device.audio-input)",
                                );
                            } else {
                                log::warn!("QA – paketsiz koşu, imza yetkisi denetimi atlandı");
                            }
                        }

                        // Ses de açık: mikrofon + sistem sesi. Mikrofon açılamazsa (izin
                        // yok, aygıt yok) kayıt mikrofonsuz sürer; adım yine geçer ve
                        // mikrofonun kendisi aşağıda AYRICA ölçülür.
                        let started = crate::capture::recorder::start(
                            // Overlay açık değil; dışlanacak pencere yok.
                            &m, 100.0, 100.0, 640.0, 360.0, "high", true, true, "", &[], "qa".into(), path.clone(),
                        );
                        match started {
                            Err(e) => check(false, &format!("video kaydı başlatılamadı: {e}")),
                            Ok(mut rec) => {
                                check(true, "video kaydı başladı");
                                // Ekranda hareket üret: ana pencereyi birkaç kez göster/gizle.
                                for _ in 0..4 {
                                    on_main(&app, crate::windows::main_window::show);
                                    sleep(350);
                                    on_main(&app, crate::windows::main_window::hide);
                                    sleep(350);
                                }
                                match rec.stop() {
                                    Ok(p) => {
                                        let size = std::fs::metadata(&p).map(|m| m.len()).unwrap_or(0);
                                        check(size > 10_000, &format!("video dosyası yazıldı ({:.1} KB) → {}", size as f64 / 1024.0, p.display()));
                                    }
                                    Err(e) => check(false, &format!("video kaydı durdurulamadı: {e}")),
                                }
                                // Kayıt mikrofonsuz da başlayabildiği için "başladı" mikrofonu
                                // kanıtlamıyor: tamponların gerçekten geldiğini say.
                                #[cfg(target_os = "macos")]
                                {
                                    let n = rec.mic_buffers();
                                    if crate::platform::audio_inputs().is_empty() {
                                        log::warn!("QA – mikrofon aygıtı yok, mikrofon denetimi atlandı");
                                    } else {
                                        check(
                                            rec.mic_dropped.is_none() && n > 0,
                                            &format!(
                                                "mikrofon kayda girdi ({n} tampon; izin: {:?}, düşürülme: {:?})",
                                                crate::platform::macos::permissions::microphone_access(),
                                                rec.mic_dropped,
                                            ),
                                        );
                                    }
                                }
                            }
                        }

                        // Kaydırma akışı: Channel'a düşen kare sayısı.
                        let count = std::sync::Arc::new(std::sync::atomic::AtomicU32::new(0));
                        let c2 = count.clone();
                        let channel = tauri::ipc::Channel::<tauri::ipc::InvokeResponseBody>::new(move |body| {
                            if let tauri::ipc::InvokeResponseBody::Raw(b) = body {
                                if b.len() > 12 { c2.fetch_add(1, std::sync::atomic::Ordering::Relaxed); }
                            }
                            Ok(())
                        });
                        match crate::capture::scroll_stream::start(&m, 100.0, 100.0, 400.0, 300.0, 15, &[], channel) {
                            Err(e) => check(false, &format!("kaydırma akışı başlatılamadı: {e}")),
                            Ok(mut s) => {
                                for _ in 0..3 {
                                    on_main(&app, crate::windows::main_window::show);
                                    sleep(300);
                                    on_main(&app, crate::windows::main_window::hide);
                                    sleep(300);
                                }
                                s.stop();
                                let n = count.load(std::sync::atomic::Ordering::Relaxed);
                                check(n > 0, &format!("kaydırma akışı kare verdi ({n} kare)"));
                            }
                        }
                    }
                }
            }

            // ── 9d. Kaydırmalı yakalama ARAYÜZ akışı: seç → Başlat → HEMEN Bitir → tekrar Başlat (A12, C3) ──
            // Overlay'in kendi sayfasında sentetik fare olaylarıyla seçim yapılıyor, Enter ile
            // Başlat/Bitir tetikleniyor (araç çubuğu düğmeleriyle aynı yol). Sayfa durumunu
            // (body sınıfları) panoya yazıyor; JS hataları `[renderer] [error]` olarak günlükte.
            #[cfg(any(target_os = "macos", target_os = "windows"))]
            {
                use crate::capture::scroll_stream::ScrollState;
                let streaming = |app: &tauri::AppHandle| app.state::<ScrollState>().0.lock().unwrap().is_some();
                on_main(&app, |h| crate::capture::start(h, "scroll"));
                let mut up = false;
                for _ in 0..30 { sleep(100); if visible(&app, "capture-0") == Some(true) { up = true; break; } }
                check(up, "kaydırma overlay'i açıldı ve görünür");
                if up {
                    sleep(300);
                    let select = r#"(function () {
                        const ev = (t, x, y) => document.body.dispatchEvent(new MouseEvent(t, { bubbles: true, clientX: x, clientY: y, button: 0 }));
                        ev('mousedown', 300, 300); ev('mousemove', 600, 500); ev('mousemove', 900, 800); ev('mouseup', 900, 800);
                        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
                    })();"#;
                    on_main(&app, move |h| { if let Some(w) = h.get_webview_window("capture-0") { let _ = w.eval(select); } });
                    let mut started = false;
                    for _ in 0..30 { sleep(100); if streaming(&app) { started = true; break; } }
                    check(started, "Başlat: kaydırma akışı kuruldu (ScrollState dolu)");

                    // HEMEN Bitir — hiç kare/kaydırma yokken.
                    let finish = r#"document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
                        setTimeout(() => window.api.copyText('QA-SCROLL ' + document.body.className), 500);"#;
                    on_main(&app, move |h| { if let Some(w) = h.get_webview_window("capture-0") { let _ = w.eval(finish); } });
                    sleep(1500);
                    check(!streaming(&app), "hemen Bitir: akış bırakıldı (ScrollState boş)");
                    let got = crate::platform::clipboard_read_text().unwrap_or_default();
                    check(got.starts_with("QA-SCROLL") && got.contains("phase-select"),
                        &format!("hemen Bitir (0 kare): seçim evresine dönüldü (okunan: {got:?})"));
                    check(visible(&app, "capture-0") == Some(true), "hemen Bitir sonrası overlay hâlâ açık ve görünür");
                    check(app.state::<AppState>().runtime.lock().unwrap().is_capturing, "hemen Bitir sonrası oturum sürüyor (is_capturing)");

                    // Tekrar Başlat: aynı seçimle akış yeniden kurulabiliyor mu? Ekranı değiştir ki kare gelsin.
                    let again = "document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));";
                    on_main(&app, move |h| { if let Some(w) = h.get_webview_window("capture-0") { let _ = w.eval(again); } });
                    let mut restarted = false;
                    for _ in 0..30 { sleep(100); if streaming(&app) { restarted = true; break; } }
                    check(restarted, "tekrar Başlat: akış yeniden kuruldu");
                    for _ in 0..3 {
                        on_main(&app, crate::windows::main_window::show);
                        sleep(300);
                        on_main(&app, crate::windows::main_window::hide);
                        sleep(300);
                    }
                    let finish2 = r#"document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
                        setTimeout(() => window.api.copyText('QA-SCROLL2 ' + document.body.className), 500);"#;
                    on_main(&app, move |h| { if let Some(w) = h.get_webview_window("capture-0") { let _ = w.eval(finish2); } });
                    sleep(1500);
                    check(!streaming(&app), "ikinci Bitir: akış bırakıldı");
                    let got2 = crate::platform::clipboard_read_text().unwrap_or_default();
                    check(got2.starts_with("QA-SCROLL2") && (got2.contains("phase-select") || got2.contains("phase-review")),
                        &format!("ikinci Bitir: evre tutarlı (okunan: {got2:?})"));

                    on_main(&app, |h| crate::capture::close_all(h, None));
                    sleep(800);
                    check(open_overlays(&app) == 0, "kaydırma overlay'i kapandı");
                    check(!app.state::<AppState>().runtime.lock().unwrap().is_capturing, "kaydırma sonrası is_capturing düştü");
                    // Deneme pano kayıtlarını temizle.
                    let ids: Vec<String> = {
                        let st = app.state::<AppState>();
                        crate::clipboard::history::history(&st.store).iter()
                            .filter(|i| i.get("content").and_then(|c| c.as_str()).map(|c| c.starts_with("QA-SCROLL")).unwrap_or(false))
                            .filter_map(|i| i.get("id").and_then(|v| v.as_str()).map(str::to_string)).collect()
                    };
                    for id in ids { on_main(&app, move |h| crate::clipboard::history::delete(h, &id)); }
                }
            }

            // ── 9e. Video ARAYÜZ akışı: Kayıt düğmesi → kayıt gerçekten başlıyor mu (A13, B6) ──
            #[cfg(any(target_os = "macos", target_os = "windows"))]
            {
                use crate::capture::recorder::RecorderState;
                on_main(&app, |h| crate::capture::start(h, "video"));
                let mut up = false;
                for _ in 0..30 { sleep(100); if visible(&app, "capture-0") == Some(true) { up = true; break; } }
                check(up, "kaydedici overlay'i açıldı ve görünür");
                if up {
                    // Bölgeyi SEÇ. `applyDefaultSize()` yalnız TEK monitörde çalışıyor
                    // (`if (!multiMonitor)`), yani çok ekranlı makinede seçim yok ve
                    // `startRecording` ilk satırda sessizce dönüyor. Eskiden bu adım
                    // "kayıt başlamadı" diye düşüyordu ve sebebi ürün değil testti.
                    let secim = r#"(function () {
                        const ev = (t, x, y) => document.body.dispatchEvent(new MouseEvent(t, { bubbles: true, clientX: x, clientY: y, button: 0 }));
                        ev('mousedown', 200, 200); ev('mousemove', 500, 400); ev('mousemove', 800, 600); ev('mouseup', 800, 600);
                    })();"#;
                    on_main(&app, move |h| { if let Some(w) = h.get_webview_window("capture-0") { let _ = w.eval(secim); } });
                    sleep(600);
                    let click = "document.getElementById('btn-record').click();";
                    on_main(&app, move |h| { if let Some(w) = h.get_webview_window("capture-0") { let _ = w.eval(click); } });
                    let mut rec = false;
                    for _ in 0..40 { sleep(100); if app.state::<RecorderState>().0.lock().unwrap().is_some() { rec = true; break; } }
                    check(rec, "Kayıt düğmesi: kayıt başladı (RecorderState dolu)");
                    if rec {
                        // Arayüz de kayıt durumuna geçmiş olmalı: Kaydı Başlat gizli, Durdur ve sayaç görünür
                        // (A13: kayıt başlıyor ama düğme "Kaydı Başlat" kalıyordu).
                        // Mikrofon rozeti `recordStart`ın DÖNÜŞÜNDE kuruluyor, durum ise ondan
                        // önce doluyor: renderer cevabı işlesin diye kısa bir bekleme.
                        sleep(300);
                        let probe = r#"window.api.copyText('QA-REC ' + document.body.className
                            + ' record-hidden=' + document.getElementById('btn-record').classList.contains('hidden')
                            + ' stop-hidden=' + document.getElementById('btn-stop').classList.contains('hidden')
                            + ' timer-hidden=' + document.getElementById('timer').classList.contains('hidden')
                            + ' mic-badge-hidden=' + document.getElementById('mic-dropped').classList.contains('hidden')
                            + ' mic-tip=' + (document.getElementById('mic-dropped').dataset.tip || ''));"#;
                        on_main(&app, move |h| { if let Some(w) = h.get_webview_window("capture-0") { let _ = w.eval(probe); } });
                        sleep(700);
                        let ui = crate::platform::clipboard_read_text().unwrap_or_default();
                        check(
                            ui.starts_with("QA-REC") && ui.contains("is-recording") && ui.contains("record-hidden=true")
                                && ui.contains("stop-hidden=false") && ui.contains("timer-hidden=false"),
                            &format!("Kayıt düğmesi: arayüz kayıt durumuna geçti (okunan: {ui:?})"),
                        );
                        // Rozet motorun kararıyla birebir: mikrofon kayda girmiyorsa nedeniyle
                        // görünür, giriyorsa (ya da istenmediyse) görünmez.
                        #[cfg(target_os = "macos")]
                        {
                            use crate::capture::recorder::MicDrop;
                            let dropped = app.state::<RecorderState>().0.lock().unwrap().as_ref().and_then(|r| r.mic_dropped);
                            let tip_ok = match dropped {
                                Some(MicDrop::Permission) => ui.contains("Mikrofon izni verilmedi"),
                                Some(MicDrop::Failed) => ui.contains("Mikrofon sesi alınamadı"),
                                None => true,
                            };
                            check(
                                ui.contains(&format!("mic-badge-hidden={}", dropped.is_none())) && tip_ok,
                                &format!("Kayıt düğmesi: mikrofon rozeti motorla tutarlı (motor: {dropped:?}, okunan: {ui:?})"),
                            );
                        }
                        for _ in 0..3 {
                            on_main(&app, crate::windows::main_window::show);
                            sleep(300);
                            on_main(&app, crate::windows::main_window::hide);
                            sleep(300);
                        }
                        // Kaydetme panelini açmadan durdur: kaydı al, kapat, dosyayı ölç.
                        let taken = app.state::<RecorderState>().0.lock().unwrap().take();
                        if let Some(mut r) = taken {
                            match r.stop() {
                                Ok(p) => {
                                    let size = std::fs::metadata(&p).map(|m| m.len()).unwrap_or(0);
                                    check(size > 10_000, &format!("arayüzden başlatılan kayıt dosya yazdı ({:.1} KB)", size as f64 / 1024.0));
                                    let _ = std::fs::remove_file(&p);
                                }
                                Err(e) => check(false, &format!("arayüzden başlatılan kayıt durdurulamadı: {e}")),
                            }
                        }
                    }
                    on_main(&app, |h| crate::capture::close_all(h, None));
                    sleep(800);
                    check(open_overlays(&app) == 0, "kaydedici overlay'i kapandı");
                }
            }

            // ── 9f. Video: Durdur → KAYDETME PANELİ gerçekten açılıyor mu (A14) ──
            // 9e paneli atlıyordu (kaydı doğrudan alıp durduruyordu). Burada gerçek yol:
            // araç çubuğundaki Durdur → renderer `stopRecording` → `record_stop` → panel.
            // Panelin VARLIĞI Win32'den okunuyor: kendi sürecimize ait, görünür, sınıfı
            // "#32770" olan üst düzey pencere. Önde olup olmadığı da ayrı bir kontrol —
            // kullanıcının gördüğü hata "panel hiç gelmedi"ydi ve arkada açılmak buna eşit.
            #[cfg(target_os = "windows")]
            {
                use crate::capture::recorder::RecorderState;
                use windows::Win32::Foundation::{HWND, LPARAM, RECT, WPARAM};
                use windows::Win32::UI::WindowsAndMessaging::{
                    GetForegroundWindow, GetWindowRect, GetWindowThreadProcessId, PostMessageW, WM_CLOSE,
                };

                // Paneli arama işi `platform::windows` içinde: kaydetme bekçisi de aynı
                // sorguyu kullanıyor (panel açıkken susması gerekiyor).
                let find_dialog = || -> (Option<isize>, Vec<String>) {
                    (
                        crate::platform::windows::find_open_file_dialog(),
                        crate::platform::windows::visible_window_titles(),
                    )
                };

                on_main(&app, |h| crate::capture::start(h, "video"));
                let mut up = false;
                for _ in 0..30 { sleep(100); if visible(&app, "capture-0") == Some(true) { up = true; break; } }
                if !up {
                    check(false, "kaydetme paneli sınaması: kaydedici overlay'i açılmadı");
                } else {
                    sleep(400);
                    let click = "document.getElementById('btn-record').click();";
                    on_main(&app, move |h| { if let Some(w) = h.get_webview_window("capture-0") { let _ = w.eval(click); } });
                    let mut rec = false;
                    for _ in 0..40 { sleep(100); if app.state::<RecorderState>().0.lock().unwrap().is_some() { rec = true; break; } }
                    check(rec, "kaydetme paneli sınaması: kayıt başladı");
                    if rec {
                        // Uzun kayıtta durdurma süresi ölçülebilsin: COPYBOARD_QA_RECORD_SECS=60
                        let secs: u64 = std::env::var("COPYBOARD_QA_RECORD_SECS")
                            .ok().and_then(|v| v.parse().ok()).unwrap_or(2);
                        sleep(secs * 1000);
                        let t_stop = std::time::Instant::now();
                        let stop = "document.getElementById('btn-stop').click();";
                        on_main(&app, move |h| { if let Some(w) = h.get_webview_window("capture-0") { let _ = w.eval(stop); } });
                        // Sayfa BOŞALMALI: durdurunca seçim arayüzü + bayat ekran görüntüsü
                        // geri geliyordu ("ekran karardı, yeniden alan seçme geldi" — A14).
                        let blank = r#"setTimeout(() => window.api.copyText('QA-BLANK'
                            + ' canvas=' + getComputedStyle(document.getElementById('screen-canvas')).display
                            + ' overlay=' + getComputedStyle(document.getElementById('overlay')).display
                            + ' toolbar=' + document.getElementById('recorder-toolbar').classList.contains('hidden')), 400);"#;
                        on_main(&app, move |h| { if let Some(w) = h.get_webview_window("capture-0") { let _ = w.eval(blank); } });
                        sleep(1200);
                        let bl = crate::platform::clipboard_read_text().unwrap_or_default();
                        check(
                            bl.starts_with("QA-BLANK") && bl.contains("canvas=none") && bl.contains("overlay=none") && bl.contains("toolbar=true"),
                            &format!("Durdur sonrası overlay boşaltıldı (okunan: {bl:?})"),
                        );
                        let mut dlg = None;
                        let mut seen = Vec::new();
                        for _ in 0..150 {
                            sleep(100);
                            let (f, s) = find_dialog();
                            if f.is_some() { dlg = f; break; }
                            seen = s;
                        }
                        check(
                            dlg.is_some(),
                            &format!(
                                "Durdur → kaydetme paneli açıldı ({} sn kayıt, Durdur'dan {} ms sonra; görünen pencereler: {seen:?})",
                                secs, t_stop.elapsed().as_millis()
                            ),
                        );
                        if let Some(hwnd) = dlg {
                            let fg = unsafe { GetForegroundWindow() };
                            let mut fgpid = 0u32;
                            unsafe { GetWindowThreadProcessId(fg, Some(&mut fgpid)) };
                            check(fgpid == std::process::id(), &format!("kaydetme paneli ÖNDE (ön pencere pid={fgpid}, bizim pid={})", std::process::id()));
                            // Panel KAYDIN YAPILDIĞI monitörde mi? Overlay o monitörü tam
                            // kaplıyor, yani panelin merkezi onun dikdörtgeninde olmalı.
                            // Sahipsiz panel üç monitörde başka ekranda açılıyordu (A14).
                            let mut r = RECT::default();
                            let got = unsafe { GetWindowRect(HWND(hwnd as *mut core::ffi::c_void), &mut r) }.is_ok();
                            let (cx, cy) = ((r.left + r.right) / 2, (r.top + r.bottom) / 2);
                            let inside = app.get_webview_window("capture-0").and_then(|w| {
                                let p = w.outer_position().ok()?;
                                let s = w.outer_size().ok()?;
                                Some(cx >= p.x && cx < p.x + s.width as i32 && cy >= p.y && cy < p.y + s.height as i32)
                            }).unwrap_or(false);
                            check(got && inside, &format!("kaydetme paneli kaydın yapıldığı monitörde (panel merkezi {cx},{cy})"));
                            // İptal et: panel kapanınca geçici dosyanın yolu panoya gitmeli.
                            unsafe { let _ = PostMessageW(Some(HWND(hwnd as *mut core::ffi::c_void)), WM_CLOSE, WPARAM(0), LPARAM(0)); }
                            sleep(2000);
                            let cb = crate::platform::clipboard_read_text().unwrap_or_default();
                            check(
                                cb.contains("copyboard_kayit_") && cb.ends_with(".mp4"),
                                &format!("panel iptalinde geçici dosya yolu panoya kopyalandı (okunan: {cb:?})"),
                            );
                            if cb.ends_with(".mp4") { let _ = std::fs::remove_file(&cb); }
                            let ids: Vec<String> = {
                                let st = app.state::<AppState>();
                                crate::clipboard::history::history(&st.store).iter()
                                    .filter(|i| i.get("content").and_then(|c| c.as_str()).map(|c| c.contains("copyboard_kayit_") || c.starts_with("QA-BLANK")).unwrap_or(false))
                                    .filter_map(|i| i.get("id").and_then(|v| v.as_str()).map(str::to_string)).collect()
                            };
                            for id in ids { on_main(&app, move |h| crate::clipboard::history::delete(h, &id)); }
                        }
                    }
                    on_main(&app, |h| crate::capture::close_all(h, None));
                    sleep(800);
                }
            }

            // ── 9b. Renderer → IPC → komut (gerçek yol) ───────────────────────
            // Ana pencerenin sayfasında `window.api.copyText` çalıştırılıyor: invoke
            // gerçekten Rust'a ulaşıyor ve pano değişiyor mu? Tıklama olmadan, sayfa
            // içinden aynı yol.
            let ipc_probe = format!("QA-IPC-{}", std::process::id());
            let script = format!("window.api.copyText({});", serde_json::json!(ipc_probe));
            let evaluated = on_main(&app, move |h| {
                h.get_webview_window("main").map(|w| w.eval(&script).is_ok()).unwrap_or(false)
            }).unwrap_or(false);
            check(evaluated, "ana pencerede eval çalıştı");
            sleep(1200);
            let got = crate::platform::clipboard_read_text();
            check(got.as_deref() == Some(ipc_probe.as_str()), &format!("renderer → IPC → copy_text panoyu değiştirdi (okunan: {got:?})"));
            // Deneme kaydını temizle.
            {
                let ids: Vec<String> = {
                    let st = app.state::<AppState>();
                    crate::clipboard::history::history(&st.store).iter()
                        .filter(|i| i.get("content").and_then(|c| c.as_str()) == Some(ipc_probe.as_str()))
                        .filter_map(|i| i.get("id").and_then(|v| v.as_str()).map(str::to_string)).collect()
                };
                for id in ids { on_main(&app, move |h| crate::clipboard::history::delete(h, &id)); }
            }

            // ── 9b-2. Olay hedefleme: başka pencereye giden olay bu pencereye SIZMAMALI ──
            // Tauri'de `listen()` varsayılanı Any ve Any dinleyici her `emit_to`yu alıyor;
            // `api-tauri.js` bu yüzden kendi etiketini hedef veriyor. Çok monitörde
            // `capture-reset` seçimi başlatan overlay'e de gidip seçimi sıfırlıyordu (A11).
            {
                let evt_probe = format!("QA-EVT-{}", std::process::id());
                let script = format!(
                    "window.__qaEvt = 0; window.api.onCaptureReset(() => {{ window.__qaEvt++; window.api.copyText({} + '-' + window.__qaEvt); }});",
                    serde_json::json!(evt_probe)
                );
                on_main(&app, move |h| {
                    if let Some(w) = h.get_webview_window("main") {
                        let _ = w.eval(&script);
                    }
                });
                sleep(400);
                // Başka pencereye (widget) hedeflenen olay ana pencereye ulaşmamalı.
                let widget_up = on_main(&app, |h| h.get_webview_window("widget").is_some()).unwrap_or(false);
                on_main(&app, |h| crate::windows::emit_to(h, "widget", "capture-reset", ()));
                sleep(600);
                let leaked = crate::platform::clipboard_read_text()
                    .map(|t| t.starts_with(&evt_probe))
                    .unwrap_or(false);
                check(widget_up && !leaked, &format!("başka pencereye giden olay bu pencereye sızmadı (widget var: {widget_up})"));
                // Kendi etiketine hedeflenen olay ulaşmalı.
                on_main(&app, |h| crate::windows::emit_to(h, "main", "capture-reset", ()));
                sleep(600);
                let got = crate::platform::clipboard_read_text();
                check(got.as_deref() == Some(format!("{evt_probe}-1").as_str()), &format!("kendi etiketine giden olay ulaştı (okunan: {got:?})"));
                // Yayın (emit) herkese ulaşmalı — tema değişikliği ve kaydetme paneli bu yolu kullanıyor.
                on_main(&app, |h| crate::windows::emit_all(h, "capture-reset", ()));
                sleep(600);
                let got = crate::platform::clipboard_read_text();
                check(got.as_deref() == Some(format!("{evt_probe}-2").as_str()), &format!("yayın (emit) olayı ulaştı (okunan: {got:?})"));
                // Deneme kayıtlarını temizle.
                {
                    let ids: Vec<String> = {
                        let st = app.state::<AppState>();
                        crate::clipboard::history::history(&st.store).iter()
                            .filter(|i| i.get("content").and_then(|c| c.as_str()).map(|c| c.starts_with(&evt_probe)).unwrap_or(false))
                            .filter_map(|i| i.get("id").and_then(|v| v.as_str()).map(str::to_string)).collect()
                    };
                    for id in ids { on_main(&app, move |h| crate::clipboard::history::delete(h, &id)); }
                }
            }

            // ── 9c. Güncelleyici: elle kontrol HER ZAMAN bir toast'la yanıt vermeli ──
            // (pubkey boşsa uyarı; doluysa "güncelsiniz" ya da kanala ulaşılamadıysa hata).
            {
                let configured = crate::updater::is_configured(&app);
                tauri::async_runtime::block_on(crate::updater::check_manual(app.clone()));
                sleep(900);
                let toast_up = visible(&app, "toast") == Some(true);
                check(toast_up, &format!("güncelleyici elle kontrol yanıt verdi (pubkey {}, toast görünür)", if configured { "dolu" } else { "boş" }));
            }

            // ── 10. Tema ──────────────────────────────────────────────────────
            // ANA THREAD'de sorulmalı: `os_prefers_dark_hint` içeride
            // `MainThreadMarker::new()?` yapıyor ve başka bir thread'den çağrılınca
            // sessizce `None` dönüyor. Eskiden bu adım QA'nın kendi thread'inden
            // çağrılıp düşüyordu — ölçtüğü şey OS tercihi değil, hangi thread'de
            // olduğuydu.
            let os_dark = on_main(&app, |_| crate::platform::os_prefers_dark_hint()).flatten();
            log::info!("QA · OS koyu tema ipucu: {os_dark:?}");
            check(os_dark.is_some(), "OS tema tercihi okunabildi (ana thread'de)");

            // ── Temizlik: harness'ın panoya yazdığı HER ŞEY ───────────────────
            //
            // Adım adım temizlik eksik kalıyordu: `QA-SCROLL` siliniyordu ama
            // `QA-REC` ve `QA-EVT` kullanıcının geçmişinde kalıyordu (denetimde üç
            // artık bulundu). Tek bir süpürme daha güvenli — harness'ın yazdığı her
            // dize `QA-` ile başlıyor.
            let artiklar: Vec<String> = {
                let st = app.state::<AppState>();
                crate::clipboard::history::history(&st.store)
                    .iter()
                    .filter(|i| {
                        i.get("content")
                            .and_then(|c| c.as_str())
                            .map(|c| c.starts_with("QA-"))
                            .unwrap_or(false)
                    })
                    .filter_map(|i| i.get("id").and_then(|v| v.as_str()).map(str::to_string))
                    .collect()
            };
            if !artiklar.is_empty() {
                log::info!("QA · {} deneme pano kaydı temizleniyor", artiklar.len());
            }
            for id in artiklar {
                on_main(&app, move |h| crate::clipboard::history::delete(h, &id));
            }

            log::info!("QA bitti: {} başarısız adım", fails);
        })
        .expect("qa thread");
}
