//! Tıklama geçirgenliği — pencere başına imleç isabet testi.
//!
//! ## Neden gerekli — BULGU F5-d
//!
//! Electron `setIgnoreMouseEvents(true, { forward: true })` sunuyordu: pencere
//! tıklama-geçirgen oluyor AMA `mousemove` olaylarını almaya DEVAM ediyordu. Hem widget
//! hem kaydedici bunun üzerine kuruluydu — geçirgen başla, iletilen hareketlerle
//! imlecin gerçek bir yüzeye geldiğini gör, geçirgenliği kaldır.
//!
//! Tauri'nin `set_ignore_cursor_events(bool)`'unda `forward` YOK ve macOS'ta
//! `ignoresMouseEvents = YES` mousemove'u da kesiyor. O modelle pencere geçirgen
//! başlıyor, bir daha hiç olay almıyor ve **kalıcı olarak tıklanamaz** kalıyor.
//!
//! Çözüm: karar renderer'dan buraya taşındı. Renderer yalnız GEOMETRİSİNİ bildiriyor,
//! imleci burası yokluyor ve geçirgenliği burası açıp kapatıyor. Kullanıcıya görünen
//! davranış birebir aynı.

use std::collections::HashMap;
use std::sync::{Condvar, Mutex};
use std::time::{Duration, Instant};

use tauri::Manager;

use crate::platform::{self, Client};

/// Bir pencerenin tıklanabilir yüzeyi. Koordinatlar CSS pikseli (renderer'ın
/// `getBoundingClientRect()` uzayı); sayfa başka bir birim kullanıyorsa bkz. [`Entry::dpr`].
#[derive(Clone, Debug, PartialEq, serde::Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum HitArea {
    /// Yuvarlak düğme.
    Circle { cx: f64, cy: f64, r: f64 },
    /// Dikdörtgen yüzey (panel, araç çubuğu).
    Rect { x: f64, y: f64, w: f64, h: f64 },
    /// Sürükleme/basılı tutma sırasında: TÜM pencere yakalasın ki hareket kaybolmasın.
    Everything,
}

impl HitArea {
    fn contains(&self, x: f64, y: f64) -> bool {
        match *self {
            HitArea::Circle { cx, cy, r } => {
                let (dx, dy) = (x - cx, y - cy);
                dx * dx + dy * dy <= r * r
            }
            HitArea::Rect { x: rx, y: ry, w, h } => x >= rx && x <= rx + w && y >= ry && y <= ry + h,
            HitArea::Everything => true,
        }
    }
}

/// `(x, y)`deki imleç, köşesi `(left, top)`ta duran ve bir pikseli `unit` birim tutan
/// pencerenin yüzeylerinden birinin üstünde mi?
fn hits(areas: &[HitArea], (x, y): (f64, f64), (left, top): (f64, f64), unit: f64) -> bool {
    areas.iter().any(|a| a.contains((x - left) / unit, (y - top) / unit))
}

#[derive(Clone)]
struct Entry {
    areas: Vec<HitArea>,
    /// Alanların bir pikseli kaç fiziksel piksel. `None`: pencerenin kendi ölçeği.
    dpr: Option<f64>,
    /// Yüzeye YENİ girildiğinde çağrılacak mı? (Hızlı Yapıştır'ın hedef uygulamayı
    /// hatırlaması buna bağlı — bkz. `platform::note_front_app`.)
    note_front_app: bool,
    /// Bu pencereye EN SON UYGULANAN geçirgenlik. Değişmediyse pencere sunucusuna
    /// gitmemek için.
    ///
    /// ## Neden kaydın İÇİNDE
    ///
    /// Eskiden izleyici thread'inin kendi `HashMap`'indeydi ve YALNIZ kayıt tamamen
    /// boşalınca temizleniyordu. Etiketler pencere ömründen uzun yaşıyor
    /// (`capture-0` her yakalamada yeniden kullanılıyor), yani yeni pencere eskinin
    /// kanısını miras alıyordu: `ignore` hesabı kanıyla aynı çıkıyor, tur atlanıyor
    /// ve `set_ignore_cursor_events` HİÇ çağrılmıyor — ama TAZE NSWindow varsayılan
    /// (tıklanabilir) durumda. Kanı "geçirgen" der, pencere tıklamayı yer.
    ///
    /// Ölçüldü (`--qa-capture=stalehit,through`): oturumda İKİNCİ video kaydında
    /// overlay 2 tıklamayı yiyor ve alttaki pencereye 0 tıklama ulaşıyor; ilk
    /// kayıtta 0 / 1. Kayıt `windows::capture::create`'deki `clear()` ile silindiği
    /// için kanı da kayıtla birlikte gidiyor ve ilk tur gerçek durumu uyguluyor.
    applied: Option<bool>,
    #[cfg(target_os = "windows")]
    hwnd: isize,
}

#[derive(Default)]
struct Entries {
    map: HashMap<String, Entry>,
    /// Son turdan beri değişen bir kayıt var: imleç kıpırdamasa da tur atılsın.
    changed: bool,
}

#[derive(Default)]
pub struct Registry(Mutex<Entries>, Condvar);

/// Renderer geometrisini bildirdi.
pub fn set_areas(
    window: &tauri::WebviewWindow,
    areas: Vec<HitArea>,
    dpr: Option<f64>,
    note_front_app: bool,
) {
    let app = window.app_handle();
    let reg = app.state::<Registry>();
    #[cfg(target_os = "windows")]
    let hwnd = platform::windows::hwnd_of(window).map_or(0, |h| h.0 as isize);
    {
        let mut entries = reg.0.lock().unwrap();
        let old = entries.map.get(window.label());
        // Sayfa her fare hareketinde bildiriyor, alanlar ise çoğunlukla aynı.
        if old.is_some_and(|e| e.areas == areas && e.dpr == dpr) {
            return;
        }
        // Aynı pencere geometrisini yeniden bildiriyorsa kanıyı koru; kayıt
        // silinmişse (yeni pencere, bkz. `Entry::applied`) `None` kalır ve ilk tur
        // gerçek durumu uygular.
        let applied = old.and_then(|e| e.applied);
        entries.map.insert(
            window.label().to_string(),
            Entry {
                areas,
                dpr,
                note_front_app,
                applied,
                #[cfg(target_os = "windows")]
                hwnd,
            },
        );
        entries.changed = true;
    }
    reg.1.notify_all();
    start_tracker(app);
}

pub fn clear(app: &tauri::AppHandle, label: &str) {
    app.state::<Registry>().0.lock().unwrap().map.remove(label);
}

/// Pencerenin geçirgenliği buranın DIŞINDA değiştirildi: kanı düşsün ki izleyici bir
/// sonraki turda gerçek durumu yeniden uygulasın (bkz. [`Entry::applied`]).
#[cfg(target_os = "windows")]
pub fn invalidate(app: &tauri::AppHandle, label: &str) {
    let reg = app.state::<Registry>();
    let mut entries = reg.0.lock().unwrap();
    if let Some(e) = entries.map.get_mut(label) {
        e.applied = None;
        entries.changed = true;
        reg.1.notify_all();
    }
}

/// İmleç, [`client`] ile aynı uzayda.
#[cfg(target_os = "windows")]
fn cursor(_app: &tauri::AppHandle) -> Option<(f64, f64)> {
    platform::cursor_pos()
}

#[cfg(target_os = "windows")]
fn client(_app: &tauri::AppHandle, _label: &str, e: &Entry) -> Client {
    platform::windows::client_of(e.hwnd)
}

#[cfg(not(target_os = "windows"))]
fn cursor(app: &tauri::AppHandle) -> Option<(f64, f64)> {
    crate::geom::cursor_position(app)
}

#[cfg(not(target_os = "windows"))]
fn client(app: &tauri::AppHandle, label: &str, _e: &Entry) -> Client {
    let Some(window) = app.get_webview_window(label) else { return Client::Gone };
    if !window.is_visible().unwrap_or(false) {
        return Client::Hidden;
    }
    match (window.inner_position(), window.scale_factor()) {
        (Ok(p), Ok(sf)) => {
            Client::Shown { x: p.x as f64 / sf, y: p.y as f64 / sf, scale: 1.0 }
        }
        _ => Client::Hidden,
    }
}

/// Kayıtlı tüm pencereler için imleci yoklayan TEK thread.
///
/// ## Boşta maliyet
///
/// Electron'da yoklama yoktu, `mousemove`u OS itiyordu. Karşılığı:
///
/// * **Kayıt boşken** (widget kapalı, kaydedici yok) thread uyuyor, hiç uyanmıyor.
/// * **İmleç kıpırdamadığında** yalnız imlecin yeri soruluyor. Pencereler, imleç ya da bir
///   sayfanın bildirdiği alanlar değişince soruluyor; bir de [`RECHECK`]te bir, çünkü imleç
///   sabitken PENCERE hareket edebiliyor.
/// * **İmleç bir süredir duruyorsa** yoklama da seyrekleşiyor.
///
/// Windows'ta bütün sorgular bu thread'de, doğrudan Win32'den. Tauri'ninkiler her birinde ana
/// thread'e ileti atıp cevabını bekliyor; turda dokuz tane oluyordu ve fare dururken bile bir
/// çekirdeğin %2,3'ünü yakıyordu (24 saatlik kurulu sürümde ölçüldü).
fn start_tracker(app: &tauri::AppHandle) {
    use std::sync::atomic::{AtomicBool, Ordering};
    static RUNNING: AtomicBool = AtomicBool::new(false);
    if RUNNING.swap(true, Ordering::AcqRel) {
        return;
    }
    let app = app.clone();
    std::thread::Builder::new()
        .name("copyboard-hit-test".into())
        .spawn(move || {
            let mut last: Option<(f64, f64)> = None;
            let mut moved = Instant::now();
            let mut checked: Option<Instant> = None;
            loop {
                // Her tur kendi pool'unda — bkz. `platform::autoreleasepool` (3 GB sızıntı).
                let cursor = platform::autoreleasepool(|| cursor(&app));
                let now = Instant::now();
                if cursor != last {
                    (last, moved, checked) = (cursor, now, None);
                }
                if checked.is_none_or(|at| now - at >= RECHECK) {
                    platform::autoreleasepool(|| check(&app, cursor));
                    checked = Some(now);
                }

                let reg = app.state::<Registry>();
                let entries = reg.0.lock().unwrap();
                let mut entries = if entries.map.is_empty() {
                    checked = None;
                    reg.1.wait_while(entries, |e| e.map.is_empty()).unwrap()
                } else {
                    let pause = pause(cursor.is_some(), now - moved);
                    reg.1.wait_timeout_while(entries, pause, |e| !e.changed).unwrap().0
                };
                if std::mem::take(&mut entries.changed) {
                    checked = None;
                }
            }
        })
        .expect("hit-test thread'i başlatılamadı");
}

/// İmleç dururken pencerelere en geç bu kadar arayla yeniden bakılıyor.
const RECHECK: Duration = Duration::from_millis(300);

/// İki yoklama arası. `still`: imleç ne zamandır duruyor.
fn pause(readable: bool, still: Duration) -> Duration {
    Duration::from_millis(match still {
        _ if !readable => 500, // ekran kilitli
        still if still > Duration::from_secs(2) => 100,
        _ => 30, // fareyi izleyecek kadar sık
    })
}

fn check(app: &tauri::AppHandle, cursor: Option<(f64, f64)>) {
    let reg = app.state::<Registry>();
    // Kilit yalnız kopya alınırken tutuluyor; pencere sorguları kilit altında yapılmamalı.
    let entries = reg.0.lock().unwrap().map.clone();
    for (label, e) in entries {
        // İSTEMCİ alanının kökeni, dış çerçevenin değil: renderer'ın CSS koordinatları
        // buradan başlıyor. Windows'ta gölgeli çerçevesiz pencerelerde dış dikdörtgen 8 px
        // sola/1 px yukarı taşıyor.
        let (corner, scale) = match client(app, &label, &e) {
            Client::Gone => {
                clear(app, &label);
                continue;
            }
            Client::Hidden => continue,
            Client::Shown { x, y, scale } => ((x, y), scale),
        };
        let over = cursor.is_some_and(|c| hits(&e.areas, c, corner, e.dpr.unwrap_or(scale)));
        let ignore = !over;
        if e.applied == Some(ignore) {
            continue;
        }

        let Some(window) = app.get_webview_window(&label) else { continue };
        if let Err(e) = window.set_ignore_cursor_events(ignore) {
            log::warn!("{label}: tıklama geçirgenliği ayarlanamadı: {e}");
            continue;
        }
        // Kanıyı UYGULADIKTAN sonra yaz. Kayıt bu arada silinmiş olabilir
        // (pencere kapandı, yeni oturum) — o zaman dokunma, yoksa taze
        // kaydın kanısını eski pencerenin durumuyla kirletiriz.
        if let Some(e) = reg.0.lock().unwrap().map.get_mut(&label) {
            e.applied = Some(ignore);
        }
        // Yakalama overlay'i INFO seviyesinde: sürüm derlemesinde DEBUG
        // yazılmıyor ve "fare hiçbir şey yapmıyor" bildirimlerinde tam da
        // bu satır gerekiyordu. Widget gibi diğerleri DEBUG'da kalıyor —
        // onlar sürekli geçirgenlik değiştiriyor, günlüğü doldururlardı.
        if label.starts_with(crate::windows::capture::PREFIX) {
            log::info!(
                "{label}: {} (isabet alanı sayısı: {})",
                if ignore { "GEÇİRGEN — fare olayları alta geçiyor" } else { "tıklanabilir" },
                e.areas.len()
            );
        } else {
            log::debug!("{label}: {}", if ignore { "geçirgen" } else { "tıklanabilir" });
        }
        // İmleç yüzeye YENİ indi: hâlâ ön uygulama DEĞİLİZ, yani bu,
        // kullanıcının hangi uygulamada yazdığını görebileceğimiz son an.
        if !ignore && e.note_front_app {
            platform::note_front_app();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn daire_isabet_testi() {
        let c = HitArea::Circle { cx: 34.0, cy: 34.0, r: 34.0 };
        assert!(c.contains(34.0, 34.0), "merkez içinde olmalı");
        assert!(c.contains(34.0, 1.0), "kenar içinde olmalı");
        assert!(!c.contains(0.0, 0.0), "köşe DIŞINDA olmalı — yuvarlak düğmenin anlamı bu");
        assert!(!c.contains(100.0, 34.0));
    }

    #[test]
    fn dikdortgen_isabet_testi() {
        let r = HitArea::Rect { x: 10.0, y: 20.0, w: 100.0, h: 50.0 };
        assert!(r.contains(10.0, 20.0));
        assert!(r.contains(110.0, 70.0));
        assert!(!r.contains(9.0, 20.0));
        assert!(!r.contains(111.0, 70.0));
    }

    #[test]
    fn everything_her_yeri_kapsiyor() {
        // Sürükleme sırasında hareket kaybolmamalı.
        let e = HitArea::Everything;
        assert!(e.contains(-1000.0, -1000.0));
        assert!(e.contains(0.0, 0.0));
    }

    #[test]
    fn bos_alan_listesi_hicbir_yeri_kapsamiyor() {
        assert!(!hits(&[], (5.0, 5.0), (0.0, 0.0), 1.0));
    }

    #[test]
    fn alanlar_pencerenin_kosesine_ve_olcegine_gore() {
        // %150 ekranda, köşesi (300, 200)de duran pencerede ortası (100, 40) olan düğme.
        let areas = [HitArea::Circle { cx: 100.0, cy: 40.0, r: 24.0 }];
        let at = |x: f64, y: f64| hits(&areas, (x, y), (300.0, 200.0), 1.5);
        assert!(at(450.0, 260.0), "ortası");
        assert!(at(450.0 + 35.0, 260.0) && !at(450.0 + 37.0, 260.0), "yarıçap 36 fiziksel piksel");
    }

    #[test]
    fn yoklama_imlec_durunca_seyrekliyor() {
        let ms = |readable, still| pause(readable, Duration::from_millis(still)).as_millis();
        assert_eq!((ms(true, 0), ms(true, 1900), ms(true, 2100)), (30, 30, 100));
        assert_eq!(ms(false, 0), 500, "ekran kilitliyken imleç okunamıyor");
    }
}
