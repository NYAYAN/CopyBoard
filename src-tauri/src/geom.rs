//! Monitör geometrisi — mantıksal (DIP) ve fiziksel piksel arasındaki TEK sınır.
//!
//! ## Neden ayrı bir modül
//!
//! Electron'un `screen` API'si her şeyi **mantıksal** piksel verir; `setBounds`/`getBounds`
//! de mantıksaldır. Tauri karışıktır ve Spike-1'de ölçüldü (BULGU S1-b):
//!
//! | API | Birim |
//! |---|---|
//! | `WebviewWindowBuilder::inner_size` / `position` | **mantıksal** |
//! | `Monitor::size()` / `position()` / `work_area()` | **fiziksel** |
//! | `Window::outer_position()` / `outer_size()` | **fiziksel** |
//! | `Window::set_position(LogicalPosition)` | tipin kendisi seçer |
//!
//! İkisini karıştırmak 2x ekranda widget'ı ekran dışına atan, toast'u yanlış monitörde
//! açan sınıf hatalar üretir. **Kural: monitör verisi okunur okunmaz mantıksala çevrilir;
//! fiziksele yalnız ekran YAKALAMA çağrılarında dönülür** (orada gerçekten piksel lazım).

use tauri::{LogicalSize, Monitor, PhysicalPosition};

/// Bir monitörün mantıksal koordinatlardaki hâli.
#[derive(Clone, Debug, PartialEq)]
pub struct MonitorInfo {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    /// Menü çubuğu / görev çubuğu düşülmüş kullanılabilir alan.
    pub work_x: f64,
    pub work_y: f64,
    pub work_width: f64,
    pub work_height: f64,
    pub scale: f64,
    /// OS'un verdiği monitör adı ("Built-in Retina Display", "LG HDR 4K"…).
    ///
    /// Electron'un `display.id`sinin karşılığı: widget hangi FİZİKSEL ekrana
    /// yerleştiyse orayı hatırlıyor. Tauri'de sayısal ekran kimliği yok, ad var.
    /// Adsız monitör (bazı sanal ekranlar) `None` — o zaman eşleştirme atlanıyor.
    pub name: Option<String>,
}

impl MonitorInfo {
    pub fn from(m: &Monitor) -> Self {
        let s = m.scale_factor();
        let size = m.size().to_logical::<f64>(s);
        let pos = m.position().to_logical::<f64>(s);
        let wa = m.work_area();
        let wpos = wa.position.to_logical::<f64>(s);
        let wsize = wa.size.to_logical::<f64>(s);
        Self {
            x: pos.x,
            y: pos.y,
            width: size.width,
            height: size.height,
            work_x: wpos.x,
            work_y: wpos.y,
            work_width: wsize.width,
            work_height: wsize.height,
            scale: s,
            name: m.name().cloned(),
        }
    }

    /// Ekran yakalama için: bu monitörün FİZİKSEL piksel boyutu.
    pub fn physical_size(&self) -> (u32, u32) {
        (
            (self.width * self.scale).round() as u32,
            (self.height * self.scale).round() as u32,
        )
    }

    pub fn contains(&self, x: f64, y: f64) -> bool {
        x >= self.x && x < self.x + self.width && y >= self.y && y < self.y + self.height
    }

    /// Bir dikdörtgenin bu monitörle kesişim alanı — "hangi monitördeyim" kararı için.
    fn overlap(&self, x: f64, y: f64, w: f64, h: f64) -> f64 {
        let ox = (self.x + self.width).min(x + w) - self.x.max(x);
        let oy = (self.y + self.height).min(y + h) - self.y.max(y);
        if ox <= 0.0 || oy <= 0.0 {
            0.0
        } else {
            ox * oy
        }
    }
}

pub fn all_monitors(app: &tauri::AppHandle) -> Vec<MonitorInfo> {
    app.available_monitors()
        .unwrap_or_default()
        .iter()
        .map(MonitorInfo::from)
        .collect()
}

pub fn primary_monitor(app: &tauri::AppHandle) -> Option<MonitorInfo> {
    app.primary_monitor()
        .ok()
        .flatten()
        .as_ref()
        .map(MonitorInfo::from)
        .or_else(|| all_monitors(app).into_iter().next())
}

/// İmlecin MANTIKSAL (nokta) konumu.
///
/// ## ⚠ Neden monitör TARAMASI yapılmıyor
///
/// İlk hâli, imlecin fiziksel konumunu monitörlerin fiziksel dikdörtgenleriyle
/// karşılaştırıp bulunan monitörün ölçeğine bölüyordu. Bu KARIŞIK DPI'lı kurulumda
/// yanlış: tao, imleç konumunu BİRİNCİL monitörün ölçeğiyle üretiyor, ama monitör
/// dikdörtgenleri her monitörün KENDİ ölçeğiyle üretiliyor — iki taraf aynı uzayda
/// değil. 2x bir dahili ekranın yanında 1x harici ekran varken döngü yanlış monitörle
/// eşleşip yanlış bölene düşüyordu; sonuç iki kat sapmış bir imleç konumu, yani
/// yanlış monitörde açılan toast ve yanlış yere konumlanan hızlı yapıştır.
///
/// macOS'ta doğru dönüşüm koşulsuz: `fiziksel / birincil_ölçek`.
///
/// ## Windows: monitör başına mantıksal uzay
///
/// Windows'ta global uzay FİZİKSEL pikseldir ve tao imleci de fiziksel verir; tek biçimli
/// bir "nokta" ızgarası yoktur. [`MonitorInfo::from`] her monitörü KENDİ ölçeğiyle
/// mantıksala indiriyor; imleç de içinde bulunduğu monitörün ölçeğiyle indirilirse iki
/// taraf aynı uzayda olur ve `monitor_nearest_point` doğru monitörü bulur. Birincil
/// ölçekle bölmek, %150 dizüstü + %100 harici kurulumda toast'ı ve hızlı yapıştırı
/// yanlış monitöre atıyordu. Aynı kural [`place`]te tersine uygulanıyor.
pub fn cursor_position(app: &tauri::AppHandle) -> Option<(f64, f64)> {
    let p: PhysicalPosition<f64> = app.cursor_position().ok()?;
    #[cfg(target_os = "windows")]
    {
        if let Ok(monitors) = app.available_monitors() {
            let hit = monitors.iter().find(|m| {
                let pos = m.position();
                let size = m.size();
                p.x >= pos.x as f64
                    && p.x < (pos.x + size.width as i32) as f64
                    && p.y >= pos.y as f64
                    && p.y < (pos.y + size.height as i32) as f64
            });
            if let Some(m) = hit {
                let s = m.scale_factor();
                return Some((p.x / s, p.y / s));
            }
        }
    }
    let scale = app
        .primary_monitor()
        .ok()
        .flatten()
        .map(|m| m.scale_factor())
        .unwrap_or(1.0);
    Some((p.x / scale, p.y / scale))
}

/// İmlecin yeri, "hangi ekranda?" sorusu için.
///
/// [`cursor_position`] ile [`MonitorInfo::contains`] Windows'ta karışık ölçekte İKİ ekranı
/// birden gösterebiliyor: her monitörün mantıksal uzayı kendi ölçeğinde ve bu uzaylar
/// örtüşüyor (bkz. [`physical_rect`]). Orada fiziksel piksel karşılaştırılıyor.
#[derive(Clone, Copy, Debug)]
pub struct Pointer {
    x: f64,
    y: f64,
}

impl Pointer {
    pub fn read(app: &tauri::AppHandle) -> Option<Self> {
        #[cfg(target_os = "windows")]
        let (x, y) = app.cursor_position().ok().map(|p| (p.x, p.y))?;
        #[cfg(not(target_os = "windows"))]
        let (x, y) = cursor_position(app)?;
        Some(Self { x, y })
    }

    pub fn is_on(&self, m: &MonitorInfo) -> bool {
        #[cfg(target_os = "windows")]
        {
            let (left, top, w, h) = physical_rect(m);
            let (dx, dy) = (self.x - left as f64, self.y - top as f64);
            (0.0..w as f64).contains(&dx) && (0.0..h as f64).contains(&dy)
        }
        #[cfg(not(target_os = "windows"))]
        m.contains(self.x, self.y)
    }
}

/// Electron `screen.getDisplayNearestPoint()` — nokta mantıksal koordinatta.
pub fn monitor_nearest_point(app: &tauri::AppHandle, x: f64, y: f64) -> Option<MonitorInfo> {
    let monitors = all_monitors(app);
    if monitors.is_empty() {
        return None;
    }
    if let Some(m) = monitors.iter().find(|m| m.contains(x, y)) {
        return Some(m.clone());
    }
    // Hiçbirinin içinde değil (monitörler arası boşluk / ekran dışı): en yakını.
    monitors
        .into_iter()
        .min_by(|a, b| {
            let da = dist_to_rect(x, y, a);
            let db = dist_to_rect(x, y, b);
            da.partial_cmp(&db).unwrap_or(std::cmp::Ordering::Equal)
        })
}

/// İmlecin bulunduğu monitör — toast ve hızlı yapıştır bunun üzerinde açılır.
pub fn monitor_at_cursor(app: &tauri::AppHandle) -> Option<MonitorInfo> {
    let (x, y) = cursor_position(app)?;
    monitor_nearest_point(app, x, y)
}

/// Electron `screen.getDisplayMatching(bounds)` — en çok kesişen monitör.
pub fn monitor_matching(app: &tauri::AppHandle, x: f64, y: f64, w: f64, h: f64) -> Option<MonitorInfo> {
    all_monitors(app)
        .into_iter()
        .max_by(|a, b| {
            a.overlap(x, y, w, h)
                .partial_cmp(&b.overlap(x, y, w, h))
                .unwrap_or(std::cmp::Ordering::Equal)
        })
}

fn dist_to_rect(x: f64, y: f64, m: &MonitorInfo) -> f64 {
    let dx = (m.x - x).max(0.0).max(x - (m.x + m.width));
    let dy = (m.y - y).max(0.0).max(y - (m.y + m.height));
    dx * dx + dy * dy
}

/// Pencereyi mantıksal (nokta) koordinatlara yerleştirir.
///
/// ## ⚠ İki tuzak, ikisi de ölçülerek bulundu
///
/// **1. Konum, pencere GÖRÜNÜR olduktan SONRA verilmeli.** Gizli bir pencereye
/// `set_position` uygulamak macOS'ta sessizce kayboluyor: `show()` kendi varsayılan
/// yerleşimini uyguluyor ve verilen koordinat yok sayılıyor.
///
/// > Ölçüldü: (2248, -1360) istendi; gizliyken verilince pencere macOS'un
/// > cascade konumunda (740, 283) açıldı, hiçbir hata dönmeden.
///
/// **2. Tip `Logical` olmalı, `Physical` DEĞİL.** macOS'un global pencere koordinat
/// uzayı NOKTA cinsindendir ve monitörler arasında tek biçimlidir — 2x bir ekranın
/// yanındaki 1x ekran aynı nokta ızgarasında yaşar. tao ise `Position`'ı platforma
/// vermeden önce **pencerenin O ANKİ ölçeğiyle** mantıksala çevirir. Bu yüzden
/// `PhysicalPosition` vermek, 2x ekranda doğmuş bir pencere için değeri İKİYE BÖLER.
///
/// > Ölçüldü: `PhysicalPosition(2248, -1360)` → pencere (1124, -680)'de.
/// > Tam olarak yarısı.
///
/// [`MonitorInfo`] zaten her şeyi noktaya çevirdiği için buraya gelen değerler
/// doğrudan kullanılabilir.
///
/// > **Windows notu.** Orada global uzay fiziksel pikseldir ve tao `LogicalPosition`ı
/// > pencerenin O ANKİ DPI'ıyla çevirir — pencere başka ölçekli bir monitöre taşınırken
/// > yanlış çarpan. Bu yüzden Windows'ta konum, hedef noktanın monitörünün ölçeğiyle
/// > FİZİKSELE çevrilip `PhysicalPosition` olarak veriliyor ([`cursor_position`]teki
/// > "monitör başına mantıksal uzay"ın tersi). Sıra da ters: ÖNCE konum (Windows
/// > `WM_DPICHANGED` gönderir, tao pencereyi yeni DPI'a oturtur), SONRA mantıksal
/// > boyut — o anda `scale_factor()` artık yeni monitörünkidir.
pub fn place(window: &tauri::WebviewWindow, x: f64, y: f64, w: f64, h: f64) -> Result<(), String> {
    place_anchored(window, x, y, w, h, x, y)
}

/// [`place`] gibi; ama Windows'ta mantıksal → fiziksel çevrimin ölçeği pencerenin sol üst
/// köşesinden değil `(ax, ay)` noktasının monitöründen alınıyor.
///
/// Widget için: pencere düğmeden büyük ve düğmenin yanına/yukarısına taşıyor, sol üst
/// köşesi komşu monitöre düşebiliyor; widget'ın koordinatları ise DÜĞMENİN monitörünün
/// mantıksal uzayında. Köşeden seçilen ölçek, karışık DPI'da düğmeyi kaydırırdı.
pub fn place_anchored(
    window: &tauri::WebviewWindow,
    x: f64,
    y: f64,
    w: f64,
    h: f64,
    ax: f64,
    ay: f64,
) -> Result<(), String> {
    let size = LogicalSize::new(w, h);

    #[cfg(target_os = "windows")]
    {
        use tauri::Manager;
        let scale = monitor_nearest_point(window.app_handle(), ax, ay)
            .map(|m| m.scale)
            .unwrap_or_else(|| window.scale_factor().unwrap_or(1.0));
        let pos = PhysicalPosition::new((x * scale).round() as i32, (y * scale).round() as i32);
        log::debug!("place({}): mantıksal ({x:.0},{y:.0}) ×{scale} → fiziksel {pos:?}", window.label());
        window
            .set_position(pos)
            .map_err(|e| format!("set_position({pos:?}): {e}"))?;
        return window
            .set_size(size)
            .map_err(|e| format!("set_size({size:?}): {e}"));
    }

    #[cfg(not(target_os = "windows"))]
    {
        // macOS'ta global uzay tek biçimli nokta ızgarası: çapaya gerek yok.
        let _ = (ax, ay);
        let pos = tauri::LogicalPosition::new(x, y);
        window
            .set_size(size)
            .map_err(|e| format!("set_size({size:?}): {e}"))?;
        window
            .set_position(pos)
            .map_err(|e| format!("set_position({pos:?}): {e}"))
    }
}

/// Bir monitörün TAMAMINI kaplayacak pencere (yakalama overlay'i) için FİZİKSEL dikdörtgen.
///
/// Windows'ta monitör başına mantıksal uzay tutarlı bir dünya uzayı DEĞİL (bkz.
/// [`cursor_position`] notu). [`place`] hedef ölçeği "bu noktayı içeren monitör"den
/// buluyor; karışık DPI'da ikinci monitörün mantıksal köşesi birincinin mantıksal
/// dikdörtgenine düşebilir (ör. %100 birincil 0..1920 + %150 ekran fiziksel x=1920 →
/// mantıksal x=1280) ve yanlış ölçekle çarpılan overlay BİRİNCİ monitörün üstüne
/// yerleşir: ikinci ekranda overlay yok, birincide iki overlay üst üste — seçim
/// yapılamaz. Hedef monitör bilindiğinde ölçek de bilinir; aramaya gerek yok.
pub fn physical_rect(m: &MonitorInfo) -> (i32, i32, u32, u32) {
    let (w, h) = m.physical_size();
    ((m.x * m.scale).round() as i32, (m.y * m.scale).round() as i32, w, h)
}

/// Pencereyi verilen monitörün tamamına yerleştirir. Windows'ta konum VE boyut fiziksel
/// verilir — `set_size(LogicalSize)` pencerenin o anki ölçeğine bağlı, ve gizli bir
/// pencere monitör değiştirirken bu ölçek geç güncellenebilir.
pub fn place_on_monitor(window: &tauri::WebviewWindow, m: &MonitorInfo) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        let (x, y, w, h) = physical_rect(m);
        let pos = PhysicalPosition::new(x, y);
        let size = tauri::PhysicalSize::new(w, h);
        window
            .set_position(pos)
            .map_err(|e| format!("set_position({pos:?}): {e}"))?;
        return window
            .set_size(size)
            .map_err(|e| format!("set_size({size:?}): {e}"));
    }
    #[cfg(not(target_os = "windows"))]
    place(window, m.x, m.y, m.width, m.height)
}

/// Bir dikdörtgeni monitörün kullanılabilir alanına sıkıştırır (Electron'daki
/// `ensureWidgetInBounds` ve quick-paste konumlandırmasının ortak parçası).
pub fn clamp_to_work_area(m: &MonitorInfo, x: f64, y: f64, w: f64, h: f64, margin: f64) -> (f64, f64) {
    let max_x = m.work_x + m.work_width - w - margin;
    let max_y = m.work_y + m.work_height - h - margin;
    (
        x.clamp(m.work_x + margin, max_x.max(m.work_x + margin)),
        y.clamp(m.work_y + margin, max_y.max(m.work_y + margin)),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mon(x: f64, y: f64, w: f64, h: f64, scale: f64) -> MonitorInfo {
        MonitorInfo {
            x, y, width: w, height: h,
            work_x: x, work_y: y + 25.0, work_width: w, work_height: h - 25.0,
            scale,
            name: None,
        }
    }

    #[test]
    fn overlay_dikdortgeni_monitorun_kendi_olcegiyle_hesaplanir() {
        // %100 birincil (0,0) 1920x1200 + %150 dizüstü ekranı fiziksel x=1920'de
        // (tao mantıksal x'i kendi ölçeğiyle verir: 1920/1.5 = 1280).
        let a = mon(0.0, 0.0, 1920.0, 1200.0, 1.0);
        let b = mon(1280.0, 0.0, 1280.0, 720.0, 1.5);
        assert_eq!(physical_rect(&a), (0, 0, 1920, 1200));
        assert_eq!(physical_rect(&b), (1920, 0, 1920, 1080));
        // Hatanın kaynağı: b'nin mantıksal köşesi a'nın mantıksal dikdörtgeninin İÇİNDE —
        // nokta araması a'yı (×1) seçer ve overlay fiziksel 1280'e, yani a'nın üstüne düşer.
        assert!(a.contains(b.x, b.y));
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn imlec_karisik_olcekte_tek_ekranda() {
        // Yukarıdaki kurulum. Fiziksel (1500, 300) yalnız birincilde; mantıksalı ise ikisinin
        // de içinde görünüyor.
        let a = mon(0.0, 0.0, 1920.0, 1200.0, 1.0);
        let b = mon(1280.0, 0.0, 1280.0, 720.0, 1.5);
        let p = Pointer { x: 1500.0, y: 300.0 };
        assert!(a.contains(p.x, p.y) && b.contains(p.x, p.y));
        assert!(p.is_on(&a) && !p.is_on(&b));
        let p = Pointer { x: 1920.0, y: 300.0 };
        assert!(!p.is_on(&a) && p.is_on(&b));
    }

    #[test]
    fn fiziksel_boyut_olcekle_carpilir() {
        // Spike-1'de ölçülen gerçek monitör: 1800x1169 mantıksal @2x → 3600x2338 fiziksel
        assert_eq!(mon(0.0, 0.0, 1800.0, 1169.0, 2.0).physical_size(), (3600, 2338));
        assert_eq!(mon(0.0, 0.0, 3440.0, 1440.0, 1.0).physical_size(), (3440, 1440));
    }

    #[test]
    fn nokta_iceren_monitor_bulunur() {
        let a = mon(0.0, 0.0, 1800.0, 1169.0, 2.0);
        let b = mon(-822.0, -1440.0, 3440.0, 1440.0, 1.0);
        assert!(a.contains(100.0, 100.0));
        assert!(!a.contains(-100.0, -100.0));
        assert!(b.contains(-100.0, -100.0));
    }

    #[test]
    fn kesisim_alani_en_cok_ortulen_monitoru_secer() {
        let a = mon(0.0, 0.0, 1000.0, 1000.0, 1.0);
        let b = mon(1000.0, 0.0, 1000.0, 1000.0, 1.0);
        // Pencere ağırlıklı olarak b'de
        assert!(b.overlap(900.0, 0.0, 400.0, 100.0) > a.overlap(900.0, 0.0, 400.0, 100.0));
    }

    #[test]
    fn calisma_alanina_sikistirma() {
        let m = mon(0.0, 0.0, 1000.0, 800.0, 1.0); // work: y=25, h=775
        // Sağ alta taşan pencere içeri çekilir
        let (x, y) = clamp_to_work_area(&m, 990.0, 790.0, 300.0, 380.0, 8.0);
        assert_eq!(x, 1000.0 - 300.0 - 8.0);
        assert_eq!(y, 25.0 + 775.0 - 380.0 - 8.0);
        // Sol üste taşan pencere de
        let (x, y) = clamp_to_work_area(&m, -50.0, -50.0, 300.0, 380.0, 8.0);
        assert_eq!(x, 8.0);
        assert_eq!(y, 33.0);
    }

    #[test]
    fn monitor_bilgisi_nokta_uzayinda_tek_bicimli() {
        // macOS'un global pencere uzayı NOKTA cinsinden ve monitörler arası tek
        // biçimli. MonitorInfo bunu koruyor: 2x ekran 1800x1169 nokta, yanındaki
        // 1x ekran 3440x1440 nokta — ikisi de aynı ızgarada.
        let builtin = mon(0.0, 0.0, 1800.0, 1169.0, 2.0);
        let external = mon(-822.0, -1440.0, 3440.0, 1440.0, 1.0);
        // Harici ekranın sağ alt köşesi, dahilinin sol üstünün solunda/üstünde
        assert!(external.x < builtin.x);
        assert!(external.y < builtin.y);
        // Fiziksel boyut yalnız YAKALAMA için; yerleşim hesabına karışmaz.
        assert_eq!(builtin.physical_size(), (3600, 2338));
        assert_eq!(external.physical_size(), (3440, 1440));
    }

    #[test]
    fn ekrandan_buyuk_pencere_sol_uste_yaslanir() {
        // Sıkıştırma aralığı ters dönerse clamp panik atardı — bu testin varlık sebebi
        let m = mon(0.0, 0.0, 400.0, 300.0, 1.0);
        let (x, y) = clamp_to_work_area(&m, 0.0, 0.0, 900.0, 900.0, 8.0);
        assert_eq!((x, y), (8.0, 33.0));
    }
}
