//! CopyBoard — Tauri sürümü.
//!
//! Electron sürümünün ana süreci (`src/main/**`, 3.704 satır) buraya taşınıyor.
//! Renderer (`src/renderer/**`) DEĞİŞMİYOR: `api-tauri.js` eski `window.api`
//! yüzeyini birebir taklit ediyor.
//!
//! Faz 1 kapsamı: iskelet, store + göç, i18n/tema, pencere fabrikası, ana pencere,
//! toast, çekirdek komutlar. Pano izleyici, kısayollar, tepsi, yakalama ve OCR
//! sonraki fazlarda.

pub mod capture;
pub mod clipboard;
pub mod commands;
#[cfg(debug_assertions)]
pub mod dbgtrace;
pub mod gallery;
pub mod geom;
pub mod i18n;
pub mod migrate;
pub mod ocr;
pub mod platform;
#[cfg(debug_assertions)]
pub mod qa;
#[cfg(debug_assertions)]
pub mod qa_capture;
#[cfg(all(debug_assertions, target_os = "windows"))]
mod qa_overlay;
pub mod shortcuts;
pub mod state;
pub mod store;
#[cfg(test)]
mod testutil;
pub mod theme;
pub mod tray;
pub mod updater;
mod videos;
#[cfg(all(debug_assertions, target_os = "windows"))]
mod widget_flash_test;
pub mod windows;

use tauri::Manager;

use crate::state::AppState;
use crate::store::Store;
use crate::windows::{main_window, toast};

/// Otomatik başlatmayla açıldığında pencere gösterilmez.
const HIDDEN_FLAG: &str = "--hidden";

pub fn run() {
    install_panic_hook();

    // Hata ayıklama harness'ları için ERKEN İŞARET.
    //
    // Tek örnek kilidi aşağıda İLK eklenti: başka bir CopyBoard açıkken bu süreç
    // var olanı öne getirip çıkıyor ve `setup` hiç çalışmıyor. Sonuç 0 baytlık bir
    // günlük oluyordu ve "koşu takıldı" gibi görünüyordu — iki kez saatler yedi.
    // Bu satır stdout'a ÖNCE düşüyor, yani boş günlük artık kendini açıklıyor.
    #[cfg(debug_assertions)]
    if std::env::args().any(|a| a.starts_with("--qa")) {
        println!(
            "QAC · başlatılıyor… (başka bir CopyBoard AÇIKSA tek-örnek kilidi bu koşuyu \
             sessizce düşürür ve aşağısı boş kalır)"
        );
    }

    tauri::Builder::default()
        // Tek örnek kilidi İLK eklenti: ikinci kopya, günlük dosyasına ya da başka
        // bir eklentiye dokunmadan var olanı öne getirip çıksın (eklenti belgesi de
        // bunu istiyor).
        .plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
            main_window::show(app);
        }))
        // Günlükleme. Olmadan `log::` çağrılarının tamamı sessizce yok oluyor —
        // ilk çalıştırmada tam olarak bu oldu ve pencerenin neden görünmediği
        // görünmez kaldı. Konsola VE dosyaya yazıyor; dosya, kullanıcıda çıkan
        // bir sorunu istemenin tek makul yolu.
        //
        // Dosya: macOS `~/Library/Logs/com.nurullahyayan.copyboard.tauri/copyboard.log`,
        // Windows `%LOCALAPPDATA%\com.nurullahyayan.copyboard.tauri\logs\copyboard.log`.
        .plugin(
            tauri_plugin_log::Builder::new()
                // Geliştirmede Debug, paketlenmiş sürümde Info: Debug seviyesi
                // pencere yerleşimi gibi ayrıntıları basıyor ve bunlar bir
                // kullanıcı günlüğünde gürültüden ibaret.
                .level(if cfg!(debug_assertions) {
                    log::LevelFilter::Debug
                } else {
                    log::LevelFilter::Info
                })
                // Eklentinin varsayılanı 40 KB ve dolunca dosyayı SİLİYOR; renderer'ın
                // warn/error'ları da buraya aktığı için "kullanıcıdan log iste" planı
                // birkaç yüz satıra sığıyordu. 4 MB, günlerce geçmiş demek.
                .max_file_size(4 * 1024 * 1024)
                .rotation_strategy(tauri_plugin_log::RotationStrategy::KeepOne)
                // Kullanıcının saatiyle: UTC damgaları, "saat 14:03'te oldu" ile
                // eşleştirmeyi zorlaştırıyordu.
                .timezone_strategy(tauri_plugin_log::TimezoneStrategy::UseLocal)
                .targets([
                    tauri_plugin_log::Target::new(tauri_plugin_log::TargetKind::Stdout),
                    tauri_plugin_log::Target::new(tauri_plugin_log::TargetKind::LogDir {
                        file_name: Some("copyboard".into()),
                    }),
                ])
                .build(),
        )
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        // Otomatik başlatmada pencere GÖSTERİLMEZ: kullanıcı oturum açtığında
        // ekranına bir pano penceresi fırlamamalı, uygulama tepsiye yerleşmeli.
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            Some(vec![HIDDEN_FLAG]),
        ))
        .invoke_handler(tauri::generate_handler![
            commands::core::get_history,
            commands::core::get_settings,
            commands::core::set_autostart,
            commands::core::set_show_taskbar_icon,
            commands::core::set_clipboard_paused,
            commands::core::close_window,
            commands::core::close_current_window,
            #[cfg(target_os = "macos")]
            commands::core::drag_window,
            commands::core::minimize_window,
            commands::core::toast_finished,
            commands::core::toast_resize,
            commands::core::debug_log,
            commands::core::set_language,
            commands::core::set_theme,
            commands::clipboard::copy_item,
            commands::clipboard::copy_text,
            commands::clipboard::delete_history_item,
            commands::clipboard::restore_history_item,
            commands::clipboard::clear_history,
            commands::clipboard::add_to_favorites,
            commands::clipboard::remove_from_favorites,
            commands::clipboard::set_item_note,
            commands::clipboard::reorder_history,
            commands::clipboard::reorder_favorites,
            commands::clipboard::set_max_items,
            commands::clipboard::set_quickpaste_count,
            commands::shortcuts::set_shortcut,
            commands::shortcuts::set_shortcut_enabled,
            commands::shortcuts::set_print_screen,
            commands::shortcuts::borrow_print_screen,
            capture::take_capture_frame,
            capture::share_capture_frame,
            capture::capture_retry,
            capture::snip_ready,
            capture::snip_shown,
            capture::capture_claim_monitor,
            capture::capture_select_full,
            capture::snip_close,
            commands::capture::snip_copy_image,
            commands::capture::snip_copy_buffer,
            commands::capture::snip_copy_color,
            commands::capture::snip_save_image,
            commands::capture::snip_save_buffer,
            commands::capture::ocr_process,
            commands::capture::set_ignore_mouse_events,
            commands::gallery::get_screenshots,
            commands::gallery::copy_screenshot,
            commands::gallery::delete_screenshot,
            commands::gallery::show_screenshot_file,
            commands::gallery::open_screenshot_folder,
            commands::gallery::screenshot_context_menu,
            commands::viewer::open_screenshot_viewer,
            commands::viewer::viewer_nav,
            commands::viewer::viewer_select,
            commands::viewer::viewer_close,
            commands::viewer::viewer_minimize,
            commands::viewer::viewer_toggle_maximize,
            commands::viewer::viewer_compare_images,
            commands::viewer::viewer_copy_annotated,
            commands::viewer::viewer_save_image,
            commands::viewer::viewer_set_on_top,
            commands::widget::widget_action,
            commands::widget::set_hit_areas,
            commands::widget::set_show_widget,
            commands::widget::set_widget_transparent,
            commands::widget::set_widget_color,
            commands::widget::set_widget_opacity,
            commands::widget::set_widget_scale,
            commands::widget::quickpaste_pick,
            commands::widget::quickpaste_dismiss,
            updater::check_for_updates,
            updater::download_update,
            updater::install_update,
            updater::open_release_notes,
            commands::ready::window_ready,
            commands::record::set_video_quality,
            commands::record::set_audio_mic,
            commands::record::set_audio_mic_device,
            commands::record::list_audio_inputs,
            commands::record::get_videos,
            commands::record::delete_video,
            commands::record::open_video,
            commands::record::reveal_video,
            commands::record::show_video,
            commands::record::set_audio_system,
            commands::record::get_audio_settings,
            commands::record::ensure_mic_permission,
            commands::record::record_start,
            commands::record::record_stop,
            commands::record::scroll_begin,
            commands::record::scroll_end,
            commands::record::auto_scroll_begin,
            commands::record::auto_scroll_step,
            commands::record::auto_scroll_end,
            commands::record::scroll_dump,
        ])
        // Pencerelerden açılan bağlam menüleri (galeri küçük resimleri) buraya düşüyor;
        // tepsi menüsünün kendi işleyicisi ayrı.
        .on_menu_event(|app, event| {
            commands::gallery::handle_context_menu(app, event.id().as_ref());
        })
        .setup(|app| {
            let handle = app.handle().clone();

            #[cfg(target_os = "windows")]
            platform::windows::taskbar::set_identity(&handle.config().identifier);

            // ── Veri dizini ve göç ───────────────────────────────────────────
            let data_dir = handle
                .path()
                .app_data_dir()
                .map_err(|e| format!("veri dizini belirlenemedi: {e}"))?;
            std::fs::create_dir_all(&data_dir).ok();

            let report = migrate::migrate_from_electron(&data_dir);
            if report.performed {
                log::info!(
                    "göç: {} geçmiş, {} favori, {} ekran görüntüsü kopyalandı",
                    report.history, report.favorites, report.screenshots_copied
                );
            } else {
                log::debug!("göç atlandı: {}", report.reason);
            }

            let store = Store::load(data_dir.join("config.json"));
            migrate::sanitize(&store);
            handle.manage(AppState::new(store));
            handle.manage(capture::CaptureState::default());
            handle.manage(windows::hit_test::Registry::default());
            #[cfg(any(target_os = "macos", target_os = "windows"))]
            {
                handle.manage(capture::recorder::RecorderState::default());
                handle.manage(capture::scroll_stream::ScrollState::default());
            }

            // ── Uygulama kabuğu ──────────────────────────────────────────────
            // Dock simgesi yok: CopyBoard bir tepsi uygulaması.
            platform::hide_dock(&handle);

            main_window::create_at_startup(&handle)?;
            tray::init(&handle)?;
            #[cfg(target_os = "windows")]
            {
                // Pencere kütüphanesi klavyeyi ham girdiye kaydediyor; bunu kullanan yok.
                // Windows böyle bir programın klavye kancasını, kendi penceresi öndeyken
                // atlıyor: ayarlardaki kutuda basılan Print Screen Windows'a gidiyordu.
                handle.set_device_event_filter(tauri::DeviceEventFilter::Always);
                platform::windows::foreground::watch();
                if handle.state::<AppState>().settings().show_taskbar_icon() {
                    platform::windows::taskbar::set_visible(&handle, true);
                }
            }
            shortcuts::register_all(&handle);
            sync_autostart(&handle);

            // Widget ayarda açıksa kur.
            if handle.state::<AppState>().settings().show_widget() {
                if let Err(e) = windows::widget::create(&handle) {
                    log::error!("widget kurulamadı: {e}");
                }
            }

            // Eski sürümlerden gelen bulanık küçük resimleri arka planda yenile.
            gallery::upgrade_thumbnails(&handle);
            videos::describe_missing(&handle);

            // Uyku / ekran kilidi: yoklamayı durdur, bekleyen yazmaları boşalt.
            platform::install_power_observers(&handle);

            // Monitör düzeni değişimlerini izle — widget ekran dışında kalmasın.
            windows::widget::start_display_watcher(&handle);

            // Hızlı yapıştır seçicisini ÖNCEDEN kur (gizli) ki ilk kısayol anında açsın.
            // Windows'ta her webview kurulumu ana thread'i tutuyor: seçici, yakalama
            // overlay'i ve bildirim açılış bittikten sonra, aralıklı kuruluyor.
            #[cfg(target_os = "windows")]
            windows::capture_pool::prewarm(&handle);
            #[cfg(not(target_os = "windows"))]
            if let Err(e) = windows::quickpaste::create(&handle) {
                log::error!("hızlı yapıştır önceden kurulamadı: {e}");
            }

            // Paketlenmiş sürümde sessiz açılış kontrolü. Gecikmeli ki açılışla yarışmasın.
            if !tauri::is_dev() {
                let h = handle.clone();
                tauri::async_runtime::spawn(async move {
                    tokio_sleep(5000).await;
                    updater::check_silent(h).await;
                });
            }

            // Pano izleyicisi en sonda: pencereler ve tepsi hazır olmadan bir kopya
            // gelirse yayın gidecek yer olmaz.
            let watcher = clipboard::watcher::start(handle.clone());
            handle.manage(watcher);

            // Otomatik başlatma dışında pencereyi göster. Kısa gecikme, Electron
            // sürümündeki 300 ms ile aynı: pencere kurulumu ile ilk gösterim
            // arasına bir kare koyuyor, yoksa boş bir pencere yanıp sönüyor.
            if !std::env::args().any(|a| a == HIDDEN_FLAG) {
                let h = handle.clone();
                std::thread::spawn(move || {
                    std::thread::sleep(std::time::Duration::from_millis(300));
                    let inner = h.clone();
                    let _ = h.run_on_main_thread(move || main_window::show(&inner));
                });
            }

            // Göç sessizce olmamalı: kullanıcı verisinin taşındığını görmeli, ve
            // eski sürümün verisinin DURDUĞUNU bilmeli. Pencerenin açılmasından
            // sonraya bırakılıyor — toast penceresi ilk kullanımda kuruluyor.
            if report.performed {
                let h = handle.clone();
                let (h_n, f_n, s_n) = (
                    report.history.to_string(),
                    report.favorites.to_string(),
                    report.screenshots_copied.to_string(),
                );
                let msg = i18n::t_vars(
                    &handle.state::<AppState>().store,
                    "Verileriniz aktarıldı: {history} geçmiş, {favorites} favori, {shots} ekran görüntüsü. Eski sürümün verileri olduğu yerde duruyor.",
                    &[("history", h_n.as_str()), ("favorites", f_n.as_str()), ("shots", s_n.as_str())],
                );
                std::thread::spawn(move || {
                    std::thread::sleep(std::time::Duration::from_millis(1200));
                    let inner = h.clone();
                    let _ = h.run_on_main_thread(move || toast::show(&inner, &msg, "success"));
                });
            }

            // Geliştirme kolaylığı: `--record-test` sabit bir bölgeyi 5 sn kaydedip
            // dosyayı raporlar — kaydetme paneline uğramadan, kayıt motorunun
            // uygulamaya entegre hâlini sınamak için.
            // `--record-test` ya da `--record-test=<kalite>[,<saniye>]` (ör. `ultra,60`).
            #[cfg(all(debug_assertions, any(target_os = "macos", target_os = "windows")))]
            if let Some(spec) = std::env::args().find_map(|a| {
                if a == "--record-test" { Some(String::new()) } else { a.strip_prefix("--record-test=").map(str::to_string) }
            }) {
                let h = handle.clone();
                std::thread::spawn(move || {
                    std::thread::sleep(std::time::Duration::from_millis(1200));
                    // Üçüncü parça ses kipi: `noaudio` | `sys` (varsayılan) | `mic` | `both`.
                    let mut parts = spec.split(',');
                    let quality = parts.next().filter(|q| !q.is_empty()).unwrap_or("high").to_string();
                    let secs: u64 = parts.next().and_then(|s| s.parse().ok()).unwrap_or(5);
                    let mode = parts.next().unwrap_or("sys");
                    let (with_mic, with_audio) = match mode {
                        "noaudio" => (false, false),
                        "mic" => (true, false),
                        "both" => (true, true),
                        _ => (false, true), // sys
                    };
                    let monitors = geom::all_monitors(&h);
                    let Some(m) = monitors.first().cloned() else {
                        // Ekran uykudayken monitör listesi BOŞ dönüyor. `exit` olmadan
                        // süreç sonsuza dek asılı kalıyordu — bir sonraki testte
                        // "takıldı" gibi görünen şey buydu.
                        println!("RECORD_TEST: monitör yok (ekran uykuda olabilir)");
                        h.exit(0);
                        return;
                    };
                    println!("RECORD_TEST: monitör[0] = {},{} {}x{} ölçek={}", m.x, m.y, m.width, m.height, m.scale);
                    let path = std::env::temp_dir().join(format!("copyboard-record-test-{quality}-{mode}.mp4"));
                    // Bölge monitöre SIĞDIRILIYOR: monitör[0] dikeyse (ör. 1080x1920)
                    // sabit 1280x720 taşıyor ve işleyici her kareyi atlıyordu —
                    // test "hiç kare gelmedi" diye düşerdi, kodlayıcıya hiç gelmeden.
                    let (mw, mh) = (m.width * m.scale, m.height * m.scale);
                    let (rw, rh) = ((mw - 200.0).min(1280.0).max(2.0), (mh - 200.0).min(720.0).max(2.0));
                    println!("RECORD_TEST: bölge 200,200 {rw}x{rh}");
                    let started = capture::recorder::start(
                        &m, 200.0, 200.0, rw, rh, &quality,
                        // Overlay açık değil; dışlanacak pencere yok.
                        with_mic, with_audio, "", &[], "test".into(), path.clone(),
                    );
                    match started {
                        Ok(mut rec) => {
                            println!("RECORD_TEST: başladı ({quality}, {secs} sn, ses={mode})");
                            std::thread::sleep(std::time::Duration::from_secs(secs));
                            match rec.stop() {
                                Ok(p) => {
                                    let size = std::fs::metadata(&p).map(|m| m.len()).unwrap_or(0);
                                    println!("RECORD_TEST: bitti {} ({:.2} MB)", p.display(), size as f64 / 1_048_576.0);
                                    // Dördüncü parça `save` ise GERÇEK kaydetme yolundan
                                    // geçir: dizine taşıma + galeriye ekleme.
                                    if parts.next() == Some("save") {
                                        commands::record::store_recording(&h, &p, "record-test.mp4");
                                        let n = videos::public_list(&h.state::<AppState>().store).len();
                                        println!("RECORD_TEST: galeride {n} video");
                                    }
                                }
                                Err(e) => println!("RECORD_TEST: durdurma hatası: {e}"),
                            }
                        }
                        Err(e) => println!("RECORD_TEST: başlatma hatası: {e}"),
                    }
                    h.exit(0);
                });
            }

            // Geliştirme kolaylığı: `--scroll-test=<sn>[,<monitör>[,<w>x<h>]]` kaydırmalı
            // yakalamayı GERÇEK arayüz akışından sürüyor: overlay açılıyor, sentetik fare
            // olaylarıyla bölge seçiliyor, Enter ile Başlat, `sn` saniye sonra Enter ile
            // Bitir. Kaydırmayı testin kendisi yapmıyor — ekranda kaydıran bir şey (tarayıcı
            // sayfası) olması gerekiyor. Amaç ölçüm: scroller.js saniyede bir "PERF kaydırma"
            // satırı yazıyor (kare/sn, örnek maliyeti, birleşim/ret, son ret sebebi).
            //
            // ⚠ Seçim koordinatları overlay sayfasının CSS pikselleri; ölçek ×1 monitörlerde
            // fiziksel piksele eşit. Ölçekli ekranda bölge küçük çıkar, ölçüm yine çalışır.
            #[cfg(all(debug_assertions, any(target_os = "macos", target_os = "windows")))]
            if let Some(spec) = std::env::args().find_map(|a| {
                if a == "--scroll-test" { Some(String::new()) } else { a.strip_prefix("--scroll-test=").map(str::to_string) }
            }) {
                let h = handle.clone();
                std::thread::spawn(move || {
                    let mut parts = spec.split(',');
                    let secs: u64 = parts.next().and_then(|s| s.parse().ok()).unwrap_or(8);
                    let idx: usize = parts.next().and_then(|s| s.parse().ok()).unwrap_or(0);
                    let size = parts.next().and_then(|s| {
                        let (w, hh) = s.split_once('x')?;
                        Some((w.trim().parse::<f64>().ok()?, hh.trim().parse::<f64>().ok()?))
                    });
                    // Dördüncü parça `<x>+<y>`: bölgenin sol üst köşesi (CSS px). Ölçümde
                    // bölgenin TAMAMININ kayan içeriğe düşmesi gerekiyor — kısmen boş bir
                    // bölgede birleştirici haklı olarak "idle" diyor ve ölçüm hiçbir şey
                    // söylemiyor (ilk denemede tam bu oldu).
                    let origin = parts.next().and_then(|s| {
                        let (x, y) = s.split_once('+')?;
                        Some((x.trim().parse::<f64>().ok()?, y.trim().parse::<f64>().ok()?))
                    });
                    std::thread::sleep(std::time::Duration::from_millis(1200));

                    let monitors = geom::all_monitors(&h);
                    let Some(m) = monitors.get(idx).cloned() else {
                        println!("SCROLL_TEST: monitör[{idx}] yok ({} monitör var)", monitors.len());
                        h.exit(0);
                        return;
                    };
                    let (rw, rh) = size.unwrap_or((m.width - 400.0, m.height - 300.0));
                    let (x0, y0) = origin.unwrap_or((200.0, 150.0));
                    let (x1, y1) = (x0 + rw.max(200.0), y0 + rh.max(300.0));
                    println!(
                        "SCROLL_TEST: monitör[{idx}] {}x{} @({},{}) → bölge {x0},{y0} {}x{}",
                        m.width, m.height, m.x, m.y, x1 - x0, y1 - y0
                    );

                    let label = format!("capture-{idx}");
                    { let h2 = h.clone(); let _ = h.run_on_main_thread(move || capture::start(&h2, "scroll")); }
                    let mut up = false;
                    for _ in 0..40 {
                        std::thread::sleep(std::time::Duration::from_millis(100));
                        if h.get_webview_window(&label).and_then(|w| w.is_visible().ok()) == Some(true) {
                            up = true;
                            break;
                        }
                    }
                    if !up {
                        println!("SCROLL_TEST: overlay açılmadı ({label})");
                        h.exit(0);
                        return;
                    }
                    std::thread::sleep(std::time::Duration::from_millis(400));

                    // `COPYBOARD_SCROLL_DUMP=<kare>`: eşleştiriciye giden profil akışını
                    // dosyaya döksün (gerçek sayfadan test fixture'ı üretmek için).
                    if let Ok(n) = std::env::var("COPYBOARD_SCROLL_DUMP") {
                        let js = format!("window.__cbDump = {};", n.parse::<u32>().unwrap_or(40));
                        let (l, hh) = (label.clone(), h.clone());
                        let _ = h.run_on_main_thread(move || {
                            if let Some(w) = hh.get_webview_window(&l) { let _ = w.eval(js); }
                        });
                        std::thread::sleep(std::time::Duration::from_millis(100));
                    }

                    // Seçim + Başlat: araç çubuğu düğmesiyle aynı yol (bkz. qa.rs 9d).
                    let select = format!(
                        r#"(function () {{
                            const ev = (t, x, y) => document.body.dispatchEvent(new MouseEvent(t, {{ bubbles: true, clientX: x, clientY: y, button: 0 }}));
                            ev('mousedown', {x0}, {y0}); ev('mousemove', {mx}, {my}); ev('mousemove', {x1}, {y1}); ev('mouseup', {x1}, {y1});
                            document.dispatchEvent(new KeyboardEvent('keydown', {{ key: 'Enter', bubbles: true }}));
                        }})();"#,
                        x0 = x0, y0 = y0, mx = (x0 + x1) / 2.0, my = (y0 + y1) / 2.0, x1 = x1, y1 = y1
                    );
                    { let (l, hh) = (label.clone(), h.clone()); let _ = h.run_on_main_thread(move || { if let Some(w) = hh.get_webview_window(&l) { let _ = w.eval(select); } }); }

                    let streaming = |h: &tauri::AppHandle| h.state::<capture::scroll_stream::ScrollState>().0.lock().unwrap().is_some();
                    let mut started = false;
                    for _ in 0..40 {
                        std::thread::sleep(std::time::Duration::from_millis(100));
                        if streaming(&h) { started = true; break; }
                    }
                    println!("SCROLL_TEST: başlat {} — şimdi {secs} sn kaydırılıyor", if started { "TAMAM" } else { "OLMADI" });
                    if !started {
                        h.exit(0);
                        return;
                    }

                    std::thread::sleep(std::time::Duration::from_secs(secs));
                    let finish = "document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));";
                    { let (l, hh) = (label.clone(), h.clone()); let _ = h.run_on_main_thread(move || { if let Some(w) = hh.get_webview_window(&l) { let _ = w.eval(finish); } }); }
                    std::thread::sleep(std::time::Duration::from_millis(1500));
                    println!("SCROLL_TEST: bitti (ölçümler günlükte: PERF kaydırma)");
                    h.exit(0);
                });
            }

            // Geliştirme kolaylığı: `--widget-race-test` widget sürüklemesinin BIRAKMA anını
            // üretiyor. Renderer bırakınca iki çağrıyı arka arkaya gönderiyor — son bir
            // `drag`, hemen ardından `drag-end` — ve `widget_action` async olduğu için ikisi
            // ayrı görevlerde, sırasız koşuyor. Düzenek widget'ı görev çubuğunun içine
            // sürükleyip bu çifti iki iş parçacığından AYNI ANDA gönderiyor ve sonucu
            // ölçüyor: widget çalışma alanında mı, sürükleme bitti mi?
            // Kullanıcının faresine dokunmuyor: imleç `DEBUG_CURSOR`dan okunuyor.
            #[cfg(debug_assertions)]
            if std::env::args().any(|a| a == "--widget-race-test") {
                let h = handle.clone();
                std::thread::spawn(move || {
                    use windows::widget;
                    std::thread::sleep(std::time::Duration::from_millis(2000));
                    if h.get_webview_window(widget::LABEL).is_none() {
                        println!("WIDGET_RACE: widget penceresi yok (gösterilmiyor olabilir)");
                        h.exit(0);
                        return;
                    }
                    let store = &h.state::<AppState>().store;
                    // ⚠ BÜTÜN widget anahtarları saklanıyor. İlk sürüm yalnız `widgetPos`'u
                    // geri yazıyordu; `drag-end` ise `widgetSide` ve `widgetDockParams`'ı da
                    // yazıyor. Düzenek gerçek ayar dosyasında çalıştığı için kullanıcının
                    // widget'ı ekranın ortasına taşındı (açılışta göreli konum başka monitöre
                    // uygulandı) ve tarafı ters döndü.
                    let widget_keys = ["widgetPos", "widgetSide", "widgetDockParams"];
                    let orig: Vec<(&str, Option<serde_json::Value>)> =
                        widget_keys.iter().map(|k| (*k, store.get_value(k))).collect();
                    let Some(m) = geom::primary_monitor(&h) else { h.exit(0); return };
                    // Dünya koordinatı (bkz. windows/widget_place.rs): Windows'ta fiziksel piksel.
                    let world = |m: &geom::MonitorInfo| if cfg!(target_os = "windows") { m.scale } else { 1.0 };
                    let u = world(&m);
                    let work_bottom = (m.work_y + m.work_height) * u;
                    println!(
                        "WIDGET_RACE: monitör {}x{} ×{u}, çalışma alanı altı y={work_bottom} (görev çubuğu {} px)",
                        m.width, m.height, m.y + m.height - m.work_y - m.work_height
                    );

                    let act = |h: &tauri::AppHandle, action: &str, id: u64| {
                        widget::handle_action(h, action, Some(serde_json::json!({ "id": id })));
                    };
                    let settle = || qa::on_main(&h, |_| ());
                    let place = |x: f64, y: f64| {
                        *widget::DEBUG_CURSOR.lock().unwrap() = Some((x, y));
                        qa::on_main(&h, move |h| widget::debug_drop_at(h, x, y));
                    };
                    let drag_to = |id: u64, x: f64, y: f64| {
                        *widget::DEBUG_CURSOR.lock().unwrap() = Some((x, y));
                        act(&h, "drag", id);
                        settle();
                    };
                    let button_bottom = || {
                        let (_, y, side) = widget::debug_button_rect(&h);
                        y + side
                    };
                    let (runs, mut stale, mut outside, mut mid_outside) = (40, 0, 0, 0);
                    for i in 0..runs {
                        // Gerçek renderer gibi her sürüklemeye benzersiz bir kimlik.
                        let id = 1_000_000 + i as u64;
                        // Başlangıç: çalışma alanının altından 150 px yukarıda, sağda.
                        let (sx, sy) = ((m.work_x + m.work_width - 300.0) * u, work_bottom - 150.0 * u);
                        place(sx, sy);
                        std::thread::sleep(std::time::Duration::from_millis(60));
                        drag_to(id, sx, sy);
                        // Görev çubuğunun İÇİNE: düğmenin ortası çalışma alanının 20 px altı.
                        drag_to(id, sx, sy + 170.0 * u);
                        // Sürüklemenin ORTASINDA widget nerede? Kullanıcının "yarısı kayboluyor"
                        // dediği an bu: parmak hâlâ basılıyken.
                        if button_bottom() > work_bottom + 0.5 { mid_outside += 1; }

                        // Bırakma anı: son hareket + drag-end, AYNI ANDA.
                        *widget::DEBUG_CURSOR.lock().unwrap() = Some((sx, sy + 176.0 * u));
                        let (a, b) = (h.clone(), h.clone());
                        let t1 = std::thread::spawn(move || act(&a, "drag", id));
                        let t2 = std::thread::spawn(move || act(&b, "drag-end", id));
                        let _ = (t1.join(), t2.join());
                        // Düzen değiştiyse pencere renderer'ın `relayout-ready` onayını bekliyor.
                        std::thread::sleep(std::time::Duration::from_millis(250));

                        if widget::debug_is_dragging() { stale += 1; }
                        if button_bottom() > work_bottom + 0.5 { outside += 1; }
                    }
                    println!(
                        "WIDGET_RACE: {runs} bırakmada — sürükleme ORTASINDA görev çubuğunda: {mid_outside}, bırakınca görev çubuğunda kaldı: {outside}, sürükleme bitmedi: {stale}"
                    );
                    // ── Monitörler arası sürükleme hâlâ çalışıyor mu? ──────────────────────
                    // Sürüklerken sıkıştırma, küçük adımlarla ilerleyen bir sürüklemeyi monitör
                    // kenarında HAPSETMEMELİ: 3 monitörlü kurulumda widget yan ekrana
                    // taşınabilmeli.
                    let monitors = geom::all_monitors(&h);
                    let right = monitors.iter()
                        .filter(|o| (o.x - (m.x + m.width)).abs() < 1.0)
                        .next()
                        .cloned();
                    match right {
                        None => println!("WIDGET_RACE: sağda bitişik monitör yok, geçiş sınaması atlandı"),
                        Some(r) => {
                            let id = 9_000_000u64;
                            let (sx, sy) = ((m.x + m.width - 400.0) * u, (m.work_y + 300.0) * u);
                            place(sx, sy);
                            // 60 adım × 15 px = 900 px sağa: kenarı ~500 px aşar.
                            for step in 0..=60 {
                                drag_to(id, sx + step as f64 * 15.0 * u, sy);
                            }
                            act(&h, "drag-end", id);
                            std::thread::sleep(std::time::Duration::from_millis(250));
                            let (x, _, side) = widget::debug_button_rect(&h);
                            let (x, left) = (x + side / 2.0, r.x * world(&r));
                            let crossed = x >= left;
                            println!(
                                "WIDGET_RACE: yan monitöre geçiş — düğmenin ortası x={x} (sağ monitör {left}'ten başlıyor): {}",
                                if crossed { "GEÇTİ" } else { "KENARDA TAKILDI" }
                            );
                        }
                    }

                    // Depoda silme yok; sınamadan önce hiç olmayan bir anahtar sınama
                    // değeriyle kalır (geliştirme makinesinde üçü de hep var).
                    for (k, v) in orig {
                        if let Some(v) = v { store.set(k, v); }
                    }
                    h.exit(0);
                });
            }

            // Geliştirme kolaylığı: `--widget-flash-test` widget açılıp kapanırken ve düzen
            // değişirken ekranı kare hızında okuyup düğmenin bir an yanlış yerde görünüp
            // görünmediğini ölçüyor (bkz. widget_flash_test.rs).
            #[cfg(all(debug_assertions, target_os = "windows"))]
            if std::env::args().any(|a| a == "--widget-flash-test") {
                widget_flash_test::run(handle.clone());
            }

            // Geliştirme kolaylığı: `--shot-save=<yol>[@<monitör>]` o monitörü PNG yazar.
            // Videodaki rengi, AYNI bölgenin bilinen-doğru still görüntüsüyle
            // karşılaştırmak için: renk bozulması varsa iki kaynak ayrışır.
            #[cfg(debug_assertions)]
            if let Some(out) = std::env::args().find_map(|a| a.strip_prefix("--shot-save=").map(std::path::PathBuf::from)) {
                let h = handle.clone();
                std::thread::spawn(move || {
                    std::thread::sleep(std::time::Duration::from_millis(1200));
                    let monitors = geom::all_monitors(&h);
                    // `yol@2` biçimi: hangi monitör? (Varsayılan 0.) Çok monitörlü
                    // hatalarda doğru ekrana bakabilmek için.
                    let (out, idx) = match out.to_string_lossy().rsplit_once('@') {
                        Some((p, n)) if n.parse::<usize>().is_ok() => {
                            (std::path::PathBuf::from(p), n.parse().unwrap())
                        }
                        _ => (out, 0usize),
                    };
                    match monitors.get(idx).and_then(|m| capture::screenshot::capture_monitor(m, 0)) {
                        Some(f) => {
                            let _ = if capture::screenshot::RAW {
                                image::save_buffer(&out, &f.bytes, f.width, f.height, image::ExtendedColorType::Rgba8)
                                    .map_err(std::io::Error::other)
                            } else {
                                std::fs::write(&out, &f.bytes)
                            };
                            println!("SHOT_SAVE: {}x{} -> {}", f.width, f.height, out.display());
                        }
                        None => println!("SHOT_SAVE: yakalanamadı"),
                    }
                    h.exit(0);
                });
            }

            // Geliştirme kolaylığı: `--ui-test` ana pencerede sekme geçişlerini GERÇEK
            // webview içinde sınar ve sonucu günlüğe yazar. Taklit köprüyle yapılan
            // test renderer'ı doğruluyor ama Tauri katmanını atlıyor; bu onu kapatıyor.
            #[cfg(debug_assertions)]
            if std::env::args().any(|a| a == "--ui-test" || a == "--ui-test=sil") {
                let silme_testi = std::env::args().any(|a| a == "--ui-test=sil");
                windows::main_window::UI_TEST_KEEP_VISIBLE.store(true, std::sync::atomic::Ordering::Relaxed);
                let h = handle.clone();
                std::thread::spawn(move || {
                    std::thread::sleep(std::time::Duration::from_millis(2500));
                    let inner = h.clone();
                    let _ = h.run_on_main_thread(move || {
                        windows::main_window::show(&inner);
                        // Test boyunca EN ÖNDE ve odaklı: başka bir pencere örterse
                        // WKWebView belgeyi "hidden" sayıyor ve zamanlayıcıları
                        // askıya alıyor — betikteki her `await` sonsuza dek bekliyor.
                        if let Some(w) = inner.get_webview_window(windows::main_window::LABEL) {
                            let _ = w.set_always_on_top(true);
                            let _ = w.set_focus();
                        }
                    });
                    std::thread::sleep(std::time::Duration::from_millis(1500));
                    let Some(w) = h.get_webview_window(windows::main_window::LABEL) else {
                        println!("UI_TEST: ana pencere yok");
                        h.exit(0);
                        return;
                    };
                    let script = r#"
(async () => {
 try {
  window.__UI_TEST_DELETE = __SILME__;
  const rapor = [];
  // Aşama izi: betik bir yerde ölürse en son hangi adıma geldiği görülsün.
  const t0 = performance.now();
  const step = (n) => window.api.sendDebugLog('UI_TEST adim: ' + n + ' [+' + Math.round(performance.now() - t0) + 'ms]');
  const app = document.querySelector('.app');
  const vis = (id) => { const e = document.getElementById(id); return e ? getComputedStyle(e).display : 'yok'; };
  // Bekleme setTimeout'a DAYANMIYOR. WKWebView, belge "hidden" sayıldığında (pencere
  // örtülü ya da odaksız) zamanlayıcıları kısıyor/askıya alıyor ve betik bir
  // `await`te sonsuza dek kalıyordu — ölçüldü: visibility=hidden iken sil düğmesinden
  // sonraki bekleme hiç dönmedi. MessageChannel mesajları bu kısıtlamaya girmiyor;
  // saat performance.now() ile tutuluyor.
  const tick = () => new Promise(r => { const c = new MessageChannel(); c.port1.onmessage = () => r(); c.port2.postMessage(0); });
  const bekle = async (ms) => { const t = performance.now() + ms; while (performance.now() < t) await tick(); };
  const kayit = (ad) => rapor.push(ad + ': view=' + app.dataset.view
      + ' galeri=' + vis('gallery-panel') + ' video=' + vis('videos-panel'));

  kayit('baslangic'); step('baslangic | visibility=' + document.visibilityState + ' hasFocus=' + document.hasFocus());

  // ── Pano geçmişi (asıl özellik) ──
  // Test başlamadan önce kabuk `pbcopy` ile benzersiz bir metin koyuyor; açılışta
  // izleyici onu yakalayıp listeye eklemeli.
  const marker = 'CB_UITEST_' + (window.__UI_TEST_MARKER || '');
  const rows = () => [...document.querySelectorAll('#history-list .row')];
  const satirBasi = rows().length;
  const markerVar = rows().some(r => r.textContent.includes(marker));
  // Arama: yalnız işaretli satır kalmalı
  const hq = document.getElementById('search-input');
  hq.value = marker; hq.dispatchEvent(new Event('input', {bubbles:true})); await bekle(300);
  const aramaSonuc = rows().length;
  hq.value = 'ZZZ_olmayan_' + Date.now(); hq.dispatchEvent(new Event('input', {bubbles:true})); await bekle(300);
  const bosArama = rows().length + '/' + (document.querySelector('#history-list .empty') ? 'bos-mesaji-var' : 'bos-mesaji-YOK');
  hq.value = ''; hq.dispatchEvent(new Event('input', {bubbles:true})); await bekle(300);
  // Favoriler: sekmeye geç, sayıyı al, ilk kaydı favorile, tekrar say
  const favTab = document.querySelector('[data-tab="favorites"]');
  const allTab = document.querySelector('[data-tab="all"]');
  favTab.click(); await bekle(300);
  const favOnce = rows().length;
  allTab.click(); await bekle(200);
  const ilk = rows()[0];
  let favSonra = 'satir yok';
  if (ilk) {
    const yildiz = ilk.querySelector('.action-btn.star');
    if (yildiz) { yildiz.click(); await bekle(400); }
    favTab.click(); await bekle(300);
    favSonra = rows().length + (yildiz ? '' : ' (yildiz dugmesi bulunamadi)');
    allTab.click(); await bekle(200);
  }
  step('gecmis-arama-favori tamam');
  // Tema: değiştir, DOM'a yansıdı mı bak, geri al.
  // Kullanıcının AYARI (select) okunup geri yazılıyor, çözümlenmiş data-theme değil:
  // ayar "sistem"ken data-theme "dark" görünür ve geri yazmak ayarı "koyu"ya çevirirdi.
  const html = document.documentElement;
  const temaSel = document.getElementById('theme-select');
  const ayarOnce = temaSel ? temaSel.value : 'system';
  const domOnce = html.dataset.theme || '';
  window.api.setTheme(domOnce === 'light' ? 'dark' : 'light'); await bekle(400);
  const domSonra = html.dataset.theme || '';
  window.api.setTheme(ayarOnce); await bekle(300);
  if (temaSel) temaSel.value = ayarOnce;
  const tema = domOnce + '->' + domSonra + (domOnce !== domSonra ? ' (degisti)' : ' (DEGISMEDI)') + ' ayar=' + ayarOnce;
  step('tema tamam');
  // NOT: burada bir satırı KOPYALAMA. `copy_item` ana pencereyi gizliyor ve
  // WKWebView gizli penceredeki JS zamanlayıcılarını askıya alıyor — sonraki her
  // `await bekle()` sonsuza dek bekliyor ve betik sessizce ölüyor. Bulundu:
  // aşama izi "kopya tamam"da durup rapor hiç gelmiyordu. Toast Rust tarafından
  // doğrudan tetiklenip doğrulanıyor.
  const gecmis = 'satir=' + satirBasi + ' marker_yakalandi=' + markerVar
               + ' arama=' + aramaSonuc + ' bos_arama=' + bosArama
               + ' favori=' + favOnce + '->' + favSonra + ' tema=' + tema;

  step('video sekmesine basiliyor');
  document.getElementById('videos-btn').click();  await bekle(400);
  step('video sekmesi acildi');
  kayit('VIDEO');
  const kart = document.querySelectorAll('#videos-grid .video-item').length;
  const bos  = document.querySelector('#videos-grid .empty-state') ? 'evet' : 'hayir';
  const kartlar = [...document.querySelectorAll('#videos-grid .video-item')];
  const dugme = [...(kartlar[0]?.querySelectorAll('.shot-actions button') || [])]
                  .map(b => b.dataset.act).join(',') || '(yok)';
  const izgara = getComputedStyle(document.getElementById('videos-grid')).gridTemplateColumns;
  const dikey  = kartlar[0] ? getComputedStyle(kartlar[0]).flexDirection : '(yok)';
  const arac   = ['videos-layout-1','videos-layout-2','videos-play-btn','videos-folder-btn']
                  .filter(id => document.getElementById(id)).length;
  // Tek sütuna geç: kart YATAY olmalı (yazı sağda), sonra iki sütuna dön.
  step('video olcumler alindi');
  let tekli = '(kart yok)';
  if (kartlar[0]) {
    // Test kullanıcının TERCİHİNİ bozmamalı: düğmelere basmak onu kalıcı yazıyor.
    // Önceki değer saklanıp sonunda geri konuyor (yoksa anahtar siliniyor).
    const LKEY = 'videosLayout.v2';
    // Önceki test sürümleri düğmelere basıp tercihi "2" olarak kalıcılaştırmıştı;
    // bayrak verilmişse o kirliliği temizle (anahtar silinir, varsayılan geri gelir).
    if (window.__UI_TEST_RESET_LAYOUT) localStorage.removeItem(LKEY);
    const onceki = localStorage.getItem(LKEY);
    document.getElementById('videos-layout-1').click(); await bekle(250);
    const k = document.querySelector('#videos-grid .video-item');
    const st = getComputedStyle(k);
    const thumb = k.querySelector('.video-thumb').getBoundingClientRect();
    const meta  = k.querySelector('.video-meta').getBoundingClientRect();
    tekli = 'display=' + st.display + ' sutun=' + st.gridTemplateColumns
          + ' yazi_sagda=' + (meta.left > thumb.right - 2);
    step('tek sutun olculdu');
    document.getElementById('videos-layout-2').click(); await bekle(250);
    if (onceki === null) localStorage.removeItem(LKEY); else localStorage.setItem(LKEY, onceki);
    step('duzen geri kondu');
    tekli += ' tercih_geri_kondu=' + (onceki === null ? 'silindi' : onceki);
  }
  // Sil düğmesine bas: ONAY diyaloğu açılmalı, silme HEMEN olmamalı.
  let onay = 'test yok';
  if (kartlar[0]) {
    const before = kartlar.length;
    step('sil tiklanacak | visibility=' + document.visibilityState + ' hidden=' + document.hidden
         + ' hasFocus=' + document.hasFocus());
    kartlar[0].querySelector('[data-act="delete"]').click();
    step('sil tiklandi | visibility=' + document.visibilityState + ' modalAcik='
         + (document.getElementById('confirm-modal') && !document.getElementById('confirm-modal').classList.contains('hidden')));
    await bekle(300);
    step('sil sonrasi bekleme bitti');
    const modal = document.getElementById('confirm-modal');
    const acik = modal && !modal.classList.contains('hidden');
    const kalan = document.querySelectorAll('#videos-grid .video-item').length;
    onay = 'diyalog=' + (acik ? 'acildi' : 'ACILMADI') + ' hemen_silmedi=' + (kalan === before);
    // ONAYLA ve gerçekten silindiğini gör. Test yalnız `--ui-test=sil` ile bunu yapar;
    // aksi hâlde iptal edilir ki kullanıcının kaydı gitmesin.
    if (location.search.includes('x') || window.__UI_TEST_DELETE) {
      document.getElementById('confirm-ok').click();
      await bekle(600);
      onay += ' onaydan_sonra=' + before + '->' + document.querySelectorAll('#videos-grid .video-item').length;
    } else {
      document.dispatchEvent(new KeyboardEvent('keydown', {key:'Escape', bubbles:true}));
      await bekle(300);
      onay += ' (iptal edildi)';
    }
  }
  step('video blogu tamam');
  document.getElementById('gallery-btn').click(); await bekle(300);
  kayit('RESIM');
  const shot = document.querySelectorAll('#gallery-grid .gallery-item').length;
  step('resim tamam');
  document.getElementById('settings-btn').click(); await bekle(300);
  kayit('AYARLAR');
  step('ayarlar acildi');
  // ── Ayarlar bölümü incelemesi ──
  const kartlar2 = [...document.querySelectorAll('.view-settings .card')];
  const acik = kartlar2.filter(c => c.querySelector('.card-head')?.getAttribute('aria-expanded') === 'true')
                       .map(c => c.dataset.section);
  const gorunur = () => [...document.querySelectorAll('.view-settings .set-row')]
                          .filter(r => r.offsetParent !== null).length;
  const ilkGorunur = gorunur();
  // Arama çalışıyor mu?
  const q = document.getElementById('settings-search');
  let arama = 'kutu yok';
  if (q) {
    q.value = 'mikrofon';
    q.dispatchEvent(new Event('input', {bubbles:true}));
    await bekle(350);
    arama = 'mikrofon -> ' + gorunur() + ' satir';
    q.value = 'zzzyok';
    q.dispatchEvent(new Event('input', {bubbles:true}));
    await bekle(350);
    arama += ' | eslesmeyen -> ' + gorunur() + ' satir'
           + ' bos_mesaji=' + ((() => { const e = document.getElementById('settings-no-match'); return e && !e.hidden ? 'var' : 'YOK'; })());
    q.value = '';
    q.dispatchEvent(new Event('input', {bubbles:true}));
    await bekle(300);
  }
  const ozet = kartlar2.map(c => c.dataset.section + '="'
                 + (c.querySelector('.card-sum')?.textContent || '') + '"').join(' ');
  const ayarBilgi = 'bolum=' + kartlar2.length + ' acik=[' + acik.join(',') + ']'
                  + ' gorunur_satir=' + ilkGorunur
                  + ' || OZETLER: ' + ozet
                  + ' || ARAMA: ' + arama;
  const mik = [...(document.getElementById('audio-mic-device')?.options || [])].map(o => o.textContent);
  const kal = [...(document.getElementById('video-quality')?.options || [])].map(o => o.textContent);

  window.api.sendDebugLog('UI_TEST ' + rapor.join(' | ')
     + ' || GECMIS: ' + gecmis
     + ' || video_kart=' + kart + ' bos_durum=' + bos + ' dugmeler=' + dugme
     + ' izgara=' + izgara + ' kart_yon=' + dikey + ' arac_dugme=' + arac
     + ' || TEKLI: ' + tekli
     + ' || SILME: ' + onay
     + ' ekran_goruntusu=' + shot
     + ' || AYARLAR: ' + ayarBilgi
     + ' || mikrofon=' + JSON.stringify(mik)
     + ' || kalite=' + JSON.stringify(kal));
 } catch (e) {
  window.api.sendDebugLog('UI_TEST HATA: ' + (e && e.stack ? e.stack : e));
 }
})();
"#;
                    // Pencere envanteri: hızlı yapıştır ve toast önceden kurulmuş olmalı,
                    // widget ayarına göre var/yok, ana pencere görünür.
                    let mut env: Vec<String> = Vec::new();
                    for label in ["main", "quickpaste", "widget", "toast", "viewer", "update"] {
                        env.push(match h.get_webview_window(label) {
                            Some(w) => format!("{label}={}", if w.is_visible().unwrap_or(false) { "gorunur" } else { "gizli" }),
                            None => format!("{label}=YOK"),
                        });
                    }
                    println!("UI_TEST pencereler: {}", env.join(" "));
                    let marker = std::env::var("COPYBOARD_UI_MARKER").unwrap_or_default();
                    let script = script
                        .replace("__SILME__", if silme_testi { "true" } else { "false" })
                        .replace("window.__UI_TEST_RESET_LAYOUT", if std::env::var("COPYBOARD_RESET_LAYOUT").is_ok() { "true" } else { "false" })
                        .replace("window.__UI_TEST_MARKER || ''", &format!("'{}'", marker.replace('\'', "")));
                    if let Err(e) = w.eval(&script) {
                        println!("UI_TEST: script çalıştırılamadı: {e}");
                    }
                    // Betik ayar bölümünü de yokluyor ve içinde beklemeler var; 2,5 sn yetmiyordu
                    // ve uygulama sonucu YAZMADAN kapanıyordu (çıktı hiç görünmedi).
                    // Betik büyüdü (geçmiş, tema, ayarlar, silme): 8 sn de yetmez oldu.
                    std::thread::sleep(std::time::Duration::from_millis(40000));

                    // Toast: doğrudan tetikle. Kopyalama bilerek toast GÖSTERMİYOR (satır
                    // yanıp sönüyor, pencere gizleniyor), o yüzden oradan test edilemez.
                    let inner = h.clone();
                    let _ = h.run_on_main_thread(move || windows::toast::show(&inner, "UI test", "info"));
                    std::thread::sleep(std::time::Duration::from_millis(900));
                    let toast = match h.get_webview_window("toast") {
                        Some(w) => if w.is_visible().unwrap_or(false) { "gorunur" } else { "kuruldu-gizli" },
                        None => "YOK",
                    };
                    // Hızlı yapıştır: göster, görünür mü bak, gizle.
                    let inner = h.clone();
                    let _ = h.run_on_main_thread(move || windows::quickpaste::show(&inner));
                    std::thread::sleep(std::time::Duration::from_millis(600));
                    let qp = h.get_webview_window("quickpaste")
                        .map(|w| if w.is_visible().unwrap_or(false) { "gorunur" } else { "GIZLI" })
                        .unwrap_or("YOK");
                    let inner = h.clone();
                    let _ = h.run_on_main_thread(move || windows::quickpaste::hide(&inner));
                    println!("UI_TEST pencere-davranis: toast={toast} hizli_yapistir_show={qp}");
                    h.exit(0);
                });
            }

            // Geliştirme kolaylığı: `--index-video=<yol>` bir videoyu galeri indeksine
            // ekler ve çıkarılan küçük resim/süre bilgisini yazar. Kaydetme paneline
            // uğramadan indeksleme yolunu sınamak için.
            #[cfg(debug_assertions)]
            if let Some(path) = std::env::args().find_map(|a| a.strip_prefix("--index-video=").map(std::path::PathBuf::from)) {
                let h = handle.clone();
                std::thread::spawn(move || {
                    let t0 = std::time::Instant::now();
                    videos::add(&h, &path);
                    let list = videos::public_list(&h.state::<AppState>().store);
                    match list.first() {
                        Some(v) => println!(
                            "INDEX_VIDEO: ad={} süre={:.2}sn {}x{} {:.1}MB küçükresim={} bayt ({:?})",
                            v["name"].as_str().unwrap_or(""),
                            v["duration"].as_f64().unwrap_or(0.0),
                            v["w"].as_u64().unwrap_or(0),
                            v["h"].as_u64().unwrap_or(0),
                            v["bytes"].as_u64().unwrap_or(0) as f64 / 1048576.0,
                            v["thumb"].as_str().unwrap_or("").len(),
                            t0.elapsed()
                        ),
                        None => println!("INDEX_VIDEO: indekse girmedi"),
                    }
                    h.exit(0);
                });
            }

            // Ölçüm: `--shot-test` birincil monitörü 12 kez yakalar (xcap; macOS'ta + PNG),
            // medyanı yazar ve çıkar. Release'te de çalışır — Electron'un desktopCapturer.getSources
            // + toPNG yoluyla aynı işi karşılaştırmak için (bkz. docs/PERF_WINDOWS.md).
            if std::env::args().any(|a| a == "--shot-test") {
                let h = handle.clone();
                std::thread::spawn(move || {
                    std::thread::sleep(std::time::Duration::from_millis(1200));
                    let monitors = geom::all_monitors(&h);
                    let Some(m) = monitors.first().cloned() else {
                        println!("SHOT_TEST: monitör yok");
                        h.exit(0);
                        return;
                    };
                    let mut times: Vec<f64> = Vec::new();
                    let (mut bytes, mut dims) = (0usize, (0u32, 0u32));
                    for _ in 0..12 {
                        let t = std::time::Instant::now();
                        if let Some(f) = capture::screenshot::capture_monitor(&m, 0) {
                            times.push(t.elapsed().as_secs_f64() * 1000.0);
                            bytes = f.bytes.len();
                            dims = (f.width, f.height);
                        }
                    }
                    let mut sorted = times.clone();
                    sorted.sort_by(|a, b| a.partial_cmp(b).unwrap());
                    let med = sorted.get(sorted.len() / 2).copied().unwrap_or(0.0);
                    println!(
                        "SHOT_TEST {}x{}: yakalama{} medyan {:.1} ms (ilk {:.1}), {} KB",
                        dims.0, dims.1, if capture::screenshot::RAW { "" } else { "+PNG" }, med, times.first().copied().unwrap_or(0.0), bytes / 1024
                    );
                    println!("  turlar (ms): {}", times.iter().map(|t| format!("{t:.0}")).collect::<Vec<_>>().join(", "));
                    h.exit(0);
                });
            }

            // Geliştirme kolaylığı: `--set-lang=en` — dil değişiminin GERÇEKTEN
            // uygulanıp uygulanmadığını sınamak için.
            #[cfg(debug_assertions)]
            if let Some(lang) = std::env::args().find_map(|a| a.strip_prefix("--set-lang=").map(str::to_string)) {
                let h = handle.clone();
                std::thread::spawn(move || {
                    std::thread::sleep(std::time::Duration::from_millis(2500));
                    let inner = h.clone();
                    let _ = h.run_on_main_thread(move || {
                        commands::core::apply_language(&inner, &lang);
                    });
                });
            }

            // HANGİ binary koşuyor? Bu oturumda iki kez, kullanıcının eski bir
            // paketi çalıştırdığı fark edilmeden saatler harcandı. Yol ve derleme
            // tarihi günlüğün başında dursun.
            {
                let yol = std::env::current_exe();
                let tarih = yol
                    .as_ref()
                    .ok()
                    .and_then(|p| std::fs::metadata(p).ok())
                    .and_then(|m| m.modified().ok())
                    .map(|t| {
                        let d = t.duration_since(std::time::UNIX_EPOCH).unwrap_or_default();
                        crate::migrate::iso_from_epoch(d.as_secs(), 0)
                    })
                    .unwrap_or_else(|| "?".into());
                log::info!(
                    "sürüm {} · binary {} · derleme {tarih} · webview {}",
                    app.package_info().version,
                    yol.map(|p| p.display().to_string()).unwrap_or_else(|_| "?".into()),
                    tauri::webview_version().unwrap_or_else(|_| "?".into())
                );
            }

            // Hata ayıklama derlemesinde ana thread bekçisi: kilitlenmeyi loga yazar.
            #[cfg(debug_assertions)]
            dbgtrace::start(handle.clone());

            // Geliştirme kolaylığı: `--qa` — Rust tarafındaki kullanıcı akışlarını
            // sırayla çalıştırıp sonuçlarını günlüğe yazan kendini-sınama (bkz. `qa.rs`).
            #[cfg(debug_assertions)]
            if std::env::args().any(|a| a == "--qa") {
                qa::run(handle.clone());
            }

            // Geliştirme kolaylığı: `--qa-update` — indir → imzayı doğrula → kur →
            // yeniden başlat zincirini diyaloğa basmadan koşturur (bkz. `updater.rs`).
            #[cfg(debug_assertions)]
            if std::env::args().any(|a| a == "--qa-update") {
                updater::qa_run(handle.clone());
            }

            // Geliştirme kolaylığı: `--qa-capture[=snip,color,ocr,scroll]` — FARE
            // gerektiren yakalama akışlarını (bölge seçimi, renk seçici, OCR,
            // kaydırmalı yakalama) ekrana bilinen bir desen basıp sürükleyerek ve
            // çıktının PİKSELLERİNİ okuyarak sınar (bkz. `qa_capture.rs`).
            #[cfg(debug_assertions)]
            if let Some(which) = std::env::args().find_map(|a| {
                if a == "--qa-capture" { Some(String::new()) } else { a.strip_prefix("--qa-capture=").map(str::to_string) }
            }) {
                qa_capture::run(handle.clone(), which);
            }

            // Geliştirme kolaylığı: `--copy-test=metin` — listeden kopyalamanın
            // (`copy_text` komutu) panoya GERÇEKTEN yazıp yazmadığını, geri okuyarak
            // sınar. Windows'ta "kopyalandı diyor ama yapıştırınca eski içerik geliyor"
            // raporunu yeniden üretmek için eklendi.
            #[cfg(debug_assertions)]
            if let Some(text) = std::env::args().find_map(|a| a.strip_prefix("--copy-test=").map(str::to_string)) {
                let h = handle.clone();
                std::thread::spawn(move || {
                    std::thread::sleep(std::time::Duration::from_millis(2000));
                    let inner = h.clone();
                    let t = text.clone();
                    let _ = h.run_on_main_thread(move || {
                        let before = platform::clipboard_read_text();
                        // `copy_text` komutu async; senkron gövdesi `write_and_record`.
                        commands::clipboard::write_and_record(&inner, &t);
                        let after = platform::clipboard_read_text();
                        log::info!(
                            "COPY_TEST: yazılan={t:?} · önce={before:?} · hemen sonra={after:?}"
                        );
                    });
                    std::thread::sleep(std::time::Duration::from_millis(1500));
                    let later = platform::clipboard_read_text();
                    log::info!("COPY_TEST: 1,5 sn sonra pano={later:?}");
                });
            }

            // Geliştirme kolaylığı: `--viewer` galerinin ilk kaydını görüntüleyicide açar.
            #[cfg(debug_assertions)]
            if std::env::args().any(|a| a == "--viewer") {
                let h = handle.clone();
                std::thread::spawn(move || {
                    std::thread::sleep(std::time::Duration::from_millis(900));
                    let inner = h.clone();
                    let _ = h.run_on_main_thread(move || {
                        let list = gallery::public_list(&inner.state::<AppState>().store);
                        if let Some(id) = list.first().and_then(|s| s.get("id")).and_then(|i| i.as_str()) {
                            commands::viewer::open(&inner, id);
                        } else {
                            log::warn!("galeri boş — görüntüleyici açılamadı");
                        }
                    });
                });
            }

            // Ölçüm: yakalama oturumunu göstermeden art arda koşturur (bkz. `qa_overlay`).
            #[cfg(all(debug_assertions, target_os = "windows"))]
            if let Some(spec) = std::env::args().find_map(|a| a.strip_prefix("--overlay-bench=").map(str::to_string)) {
                qa_overlay::bench(&handle, &spec);
            }

            // Geliştirme kolaylığı: `--capture=draw` ile yakalamayı elle tetikle.
            // Yalnız debug build'de — kısayola basmadan overlay'i sınamanın tek yolu.
            #[cfg(debug_assertions)]
            if let Some(mode) = std::env::args()
                .find_map(|a| a.strip_prefix("--capture=").map(str::to_string))
            {
                let h = handle.clone();
                std::thread::spawn(move || {
                    std::thread::sleep(std::time::Duration::from_millis(800));
                    let inner = h.clone();
                    let _ = h.run_on_main_thread(move || capture::start(&inner, &mode));
                });
            }

            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("CopyBoard başlatılamadı")
        .run(|app, event| {
            // `ExitRequested` VE `Exit` — ilki bir dinleyici tarafından iptal edilebiliyor
            // ve her çıkış yolunda tetiklenmiyor; `Exit` son sözü söylüyor. İkisi de
            // idempotent (`stop`/`flush` iki kez çağrılabilir).
            if matches!(
                event,
                tauri::RunEvent::ExitRequested { .. } | tauri::RunEvent::Exit
            ) {
                if let Some(w) = app.try_state::<clipboard::watcher::Watcher>() {
                    w.stop();
                }
                #[cfg(target_os = "macos")]
                platform::macos::hotkey_carbon::unregister_all();
                // Debounce penceresi içindeki son yazmayı diske indir — çıkışta
                // kaybolacak tek şey en yeni pano kaydı olurdu.
                if let Some(state) = app.try_state::<AppState>() {
                    state.store.flush();
                }
            }
        });
}

/// Panik hâlinde sessizce ölmek yerine kullanıcıya söyle. Electron sürümündeki
/// `process.on('uncaughtException')` + `dialog.showErrorBox` karşılığı.
fn install_panic_hook() {
    let default = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        let msg = info
            .payload()
            .downcast_ref::<&str>()
            .map(|s| s.to_string())
            .or_else(|| info.payload().downcast_ref::<String>().cloned())
            .unwrap_or_else(|| "bilinmeyen hata".into());
        let where_ = info
            .location()
            .map(|l| format!("{}:{}", l.file(), l.line()))
            .unwrap_or_default();
        eprintln!("[CopyBoard] BEKLENMEYEN HATA: {msg} ({where_})");
        default(info);
    }));
}

/// `std::thread::sleep`'in async karşılığı — Tauri'nin runtime'ını bloklamadan bekler.
async fn tokio_sleep(ms: u64) {
    let _ = tauri::async_runtime::spawn_blocking(move || {
        std::thread::sleep(std::time::Duration::from_millis(ms))
    })
    .await;
}

/// Kayıtlı `autoStart` ayarını işletim sistemine yansıtır. Ayar ile gerçek durum
/// birbirinden kayabilir (kullanıcı OS tarafından kaldırmış olabilir, ya da uygulama
/// bir kez paketlenmemiş çalışmıştır), bu yüzden her açılışta eşitleniyor.
fn sync_autostart(app: &tauri::AppHandle) {
    use tauri_plugin_autostart::ManagerExt;

    // Yalnız paketlenmiş uygulama (Electron `app.isPackaged`): `tauri dev`,
    // geliştiricinin makinesine `target/debug/copyboard --hidden`i oturum açılış
    // öğesi olarak yazıyordu.
    if tauri::is_dev() {
        return;
    }
    let want = app.state::<AppState>().settings().auto_start();
    let mgr = app.autolaunch();
    let have = mgr.is_enabled().unwrap_or(false);
    // İstenen AÇIK ise `enable()` her açılışta yeniden yazılıyor, "zaten açık" olsa
    // bile: macOS LaunchAgent plist'i MUTLAK yolu saklıyor ve `is_enabled()` yalnız
    // dosyanın varlığına bakıyor. Uygulama İndirilenler'den /Applications'a taşınınca
    // eski kayıt silinmiş bir binary'yi gösterip kalıyordu. Electron
    // `setLoginItemSettings`i her paketli açılışta yeniden uyguluyordu.
    if !want && !have {
        return;
    }
    let result = if want { mgr.enable() } else { mgr.disable() };
    if let Err(e) = result {
        log::warn!("otomatik başlatma ayarlanamadı: {e}");
    }
}

/// Toast'u herhangi bir yerden göstermek için kısayol.
pub fn show_toast(app: &tauri::AppHandle, message: &str, kind: &str) {
    toast::show(app, message, kind);
}

#[cfg(test)]
mod surum_testleri {
    /// Sürüm numarası ÜÇ dosyada ayrı ayrı duruyor ve hiçbir şey birbirini
    /// tutmalarını sağlamıyordu:
    ///
    /// - `Cargo.toml` → binary'nin sürümü (`CARGO_PKG_VERSION`)
    /// - `tauri.conf.json` → PAKETİN sürümü (Info.plist, MSI, güncelleyici
    ///   `latest.json` karşılaştırması bunu okuyor)
    /// - `package.json` → npm tarafı
    ///
    /// Kayarlarsa paketlenen uygulama ile depo farklı sürüm söyler; daha kötüsü,
    /// güncelleyici `tauri.conf.json`daki sürümü kıyasladığı için yayınlanan
    /// sürüm "zaten güncel" görünebilir. Elle üç dosya düzenlemek unutulmaya
    /// açık; bu test onu derleme zamanında yakalıyor.
    #[test]
    fn surum_numarasi_uc_dosyada_ayni() {
        let cargo = env!("CARGO_PKG_VERSION");
        let conf: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.conf.json")).expect("tauri.conf.json bozuk");
        let pkg: serde_json::Value =
            serde_json::from_str(include_str!("../../package.json")).expect("package.json bozuk");

        let conf_v = conf["version"].as_str().expect("tauri.conf.json'da version yok");
        let pkg_v = pkg["version"].as_str().expect("package.json'da version yok");

        assert_eq!(conf_v, cargo, "tauri.conf.json ({conf_v}) ile Cargo.toml ({cargo}) ayrışmış");
        assert_eq!(pkg_v, cargo, "package.json ({pkg_v}) ile Cargo.toml ({cargo}) ayrışmış");
    }
}
