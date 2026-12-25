//! `--overlay-bench=<tur>[,<ara ms>[,<kip>]]`: yakalama oturumunu GÖSTERMEDEN koşturur.
//!
//! Kısayola basılınca olanın aynısı: oturum açılıyor, ekran yakalanıyor, kare sayfaya
//! gidiyor, sayfa boyayıp "hazırım" diyor. Tam gösterilecekken ([`intercept`]) süre
//! yazılıp oturum kapatılıyor. Ekranda hiçbir şey belirmediği için makine kullanılırken
//! de koşulabiliyor.
//!
//! Tek ölçüm yanıltıyor: webview'ın her basışta yeniden kurulduğu sürümde medyan 356 ms,
//! en kötü tur 7,5 sn'ydi (bkz. `windows::capture_pool`). Bu yüzden çok tur ve en kötüsü.

use std::sync::{mpsc, Mutex};
use std::time::{Duration, Instant};

/// Bu sürede bitmeyen tur takılma sayılıyor.
const STALL: Duration = Duration::from_secs(3);

static WAITING: Mutex<Option<mpsc::Sender<()>>> = Mutex::new(None);

/// `capture::snip_ready` göstermeden hemen önce soruyor; `true` ise pencere gösterilmiyor.
pub fn intercept(app: &tauri::AppHandle) -> bool {
    let Some(tx) = WAITING.lock().unwrap().clone() else { return false };
    let _ = tx.send(());
    crate::capture::close_all(app, None);
    true
}

pub fn bench(app: &tauri::AppHandle, spec: &str) {
    let mut parts = spec.split(',');
    let rounds: usize = parts.next().and_then(|s| s.parse().ok()).unwrap_or(10);
    let gap = Duration::from_millis(parts.next().and_then(|s| s.parse().ok()).unwrap_or(400));
    let mode = parts.next().unwrap_or("draw").to_string();
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(4000)); // ön kurulum bitsin
        let (tx, rx) = mpsc::channel();
        *WAITING.lock().unwrap() = Some(tx);
        let (mut totals, mut blocked): (Vec<u128>, Vec<u128>) = (Vec::new(), Vec::new());
        for round in 1..=rounds {
            let pressed = Instant::now();
            let (busy_tx, busy_rx) = mpsc::channel();
            let (h, m) = (app.clone(), mode.clone());
            let _ = app.run_on_main_thread(move || {
                let t = Instant::now();
                crate::capture::start(&h, &m);
                let _ = busy_tx.send(t.elapsed().as_millis());
            });
            while rx.recv_timeout(STALL) == Err(mpsc::RecvTimeoutError::Timeout) {
                println!("OVERLAY_BENCH tur {round}: TAKILDI ({} ms)", pressed.elapsed().as_millis());
                if pressed.elapsed() > STALL * 6 {
                    println!("OVERLAY_BENCH tur {round}: bırakıldı");
                    app.exit(1);
                    return;
                }
            }
            let total = pressed.elapsed().as_millis();
            let busy = busy_rx.recv().unwrap_or(0);
            println!("OVERLAY_BENCH tur {round}: hazır +{total} ms, ana thread'i tuttuğu süre {busy} ms");
            totals.push(total);
            blocked.push(busy);
            std::thread::sleep(gap);
        }
        *WAITING.lock().unwrap() = None;
        println!("OVERLAY_BENCH BİTTİ ({mode}): hazır {} · ana thread {}", summary(totals), summary(blocked));
        app.exit(0);
    });
}

fn summary(mut v: Vec<u128>) -> String {
    v.sort_unstable();
    let at = |i: usize| v.get(i).copied().unwrap_or(0);
    format!("en kısa {} / medyan {} / en uzun {} ms", at(0), at(v.len() / 2), at(v.len().saturating_sub(1)))
}
