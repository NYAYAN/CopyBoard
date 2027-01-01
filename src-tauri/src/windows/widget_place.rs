//! Widget'ın yeri ve penceresinin şekli. Yalnız hesap: sistem çağrısı yok, hepsi sınanıyor.
//!
//! ## Kayıt ve yer ayrı şeyler
//!
//! [`Record`], kullanıcının widget'ı BIRAKTIĞI yer: hangi ekran, neresi, kenara yapışık mı.
//! Yalnız bırakınca yazılıyor. Widget'ın şu an duracağı yer ([`Place`]) her seferinde
//! kayıttan, takılı ekranlardan ve ölçekten hesaplanıyor ([`Saved::resolve`]). Ekran çıkınca
//! kalan ekrana geliyor; geri takılınca kayıt değişmediği için kendiliğinden dönüyor. Eskiden
//! geçici yer kaydın üstüne yazılıyordu ve widget bir daha dönmüyordu.
//!
//! ## Yer, yuvarlağın ORTASI
//!
//! Ölçek değişince ortası yerinde kalıyor (kenara yapışıksa kenara uzaklığı), yani düğme
//! olduğu yerde büyüyor. Köşeyi sabit tutan eski hesap onu %50 ile %150 arasında 34 px sağa,
//! 36 px aşağı kaydırıyordu.
//!
//! ## Dünya koordinatı
//!
//! Bütün ekranların paylaştığı TEK uzay: Windows'ta fiziksel piksel, macOS'ta nokta.
//! Mantıksal piksel Windows'ta böyle bir uzay değil: her ekranın köşesi kendi ölçeğine
//! bölünüyor, ölçekler farklıysa alanlar üst üste biniyor ve bırakılan widget öbür ekrana
//! atlıyordu. [`Screen::unit`], bir mantıksal pikselin o ekranda kaç dünya birimi olduğu.

use serde_json::{json, Value};

/// Düğme sütununun yarısı: 68 × 72 px, ortasında 48 px'lik yuvarlak (`widget.css`).
const HALF_W: f64 = 34.0;
const HALF_H: f64 = 36.0;
/// Geçmiş panelinin eni.
const PANEL_W: f64 = 350.0;
/// İçerik yuvarlağın ortasından panelin açıldığı yana bu kadar uzanıyor.
const REACH_W: f64 = HALF_W + PANEL_W;
/// Geçmiş paneli: 10 px ofset + 400 px panel + 10 px pay. En uzun içerik bu.
const REACH_H: f64 = 420.0 - HALF_H;
/// Menü sütunu: 70 px ofset + 6 × 42 px öğe + 5 × 12 px boşluk = 382, artı alt pay.
const MENU_H: f64 = 404.0 - HALF_H;

/// Kenara bu kadar yakın bırakılan widget yapışıyor; yapışınca kenarla arada kalan pay.
const SNAP: f64 = 60.0;
const MARGIN: f64 = 10.0;

/// Pencere en az bu ölçeğe yetecek büyüklükte (ayardaki kaydırıcının üst ucu): boyut
/// değişirken pencereye dokunulmuyor, yalnız içindeki çizim büyüyor. Fazlası saydam ve
/// tıklama-geçirgen (bkz. `hit_test.rs`).
const ROOM: f64 = 1.5;
/// Kenara yapışık düğme büyürken ortası içeri kayıyor: %50'den %150'ye 34 px yana, 36 px
/// aşağı ya da yukarı. Pencerede bu kadar pay var ki o da pencereye dokunmadan olsun.
const SLACK: f64 = 36.0;

pub type Point = (f64, f64);

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Area {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

impl Area {
    fn contains(&self, (x, y): Point) -> bool {
        x >= self.x && x < self.x + self.w && y >= self.y && y < self.y + self.h
    }

    fn distance2(&self, (x, y): Point) -> f64 {
        let dx = (self.x - x).max(x - (self.x + self.w)).max(0.0);
        let dy = (self.y - y).max(y - (self.y + self.h)).max(0.0);
        dx * dx + dy * dy
    }
}

/// Takılı bir ekran, dünya koordinatında.
#[derive(Clone, Debug, PartialEq)]
pub struct Screen {
    pub area: Area,
    /// Görev çubuğu / menü çubuğu düşülmüş alan.
    pub work: Area,
    /// Bir mantıksal piksel kaç dünya birimi: Windows'ta ekranın ölçeği, macOS'ta 1.
    pub unit: f64,
    /// Sistemin verdiği ad: Windows'ta `\\.\DISPLAY2`, macOS'ta "LG HDR 4K".
    pub name: Option<String>,
    /// Ekranın kendisini tanıtan kimlik (yalnız Windows): modeli ve takılı olduğu giriş.
    /// `\\.\DISPLAY2` gibi adlar takıp çıkarınca el değiştirebiliyor, bu değiştirmiyor.
    pub key: Option<String>,
}

fn primary(screens: &[Screen]) -> Option<usize> {
    screens
        .iter()
        .position(|m| m.area.x == 0.0 && m.area.y == 0.0)
        .or_else(|| (!screens.is_empty()).then_some(0))
}

/// `p`nin içinde durduğu ekran; hiçbirinde değilse en yakını.
fn nearest(screens: &[Screen], p: Point) -> Option<usize> {
    // Sınırdaki nokta iki ekrana da sıfır uzaklıkta, ama yalnız birinin içinde.
    screens.iter().position(|m| m.area.contains(p)).or_else(|| {
        (0..screens.len()).min_by(|&a, &b| {
            screens[a].area.distance2(p).total_cmp(&screens[b].area.distance2(p))
        })
    })
}

/// Kimliğin model kısmı: `\\?\DISPLAY#DEL41A8#5&2b5f…` → `\\?\DISPLAY#DEL41A8`.
fn model(key: &str) -> &str {
    key.match_indices('#').nth(1).map_or(key, |(i, _)| &key[..i])
}

/// Bir eksende ekranın iki ucu: sol/sağ ya da üst/alt.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum End {
    Near,
    Far,
}

/// Kaydın bir ekseni.
#[derive(Clone, Copy, Debug, PartialEq)]
struct Axis {
    /// Yapışık olduğu uç. Yapışık widget ölçek ve ekran değişince de yapışık kalıyor.
    dock: Option<End>,
    /// Yapışık değilse: ortasının çalışma alanındaki göreli yeri (0..1).
    at: f64,
}

/// Bir eksende yuvarlağın ortasının durabileceği aralık.
struct Span {
    start: f64,
    len: f64,
    half: f64,
    unit: f64,
    near: f64,
    far: f64,
}

impl Span {
    fn new(start: f64, len: f64, half: f64, unit: f64) -> Self {
        let near = start + MARGIN * unit + half;
        let far = (start + len - MARGIN * unit - half).max(near);
        Self { start, len, half, unit, near, far }
    }

    fn clamp(&self, v: f64) -> f64 {
        v.clamp(self.near, self.far)
    }

    /// `v` şu an bir uçta mı duruyor?
    fn axis(&self, v: f64, tolerance: f64) -> Axis {
        let dock = if v - self.near <= tolerance {
            Some(End::Near)
        } else if self.far - v <= tolerance {
            Some(End::Far)
        } else {
            None
        };
        Axis { dock, at: (v - self.start) / self.len.max(1.0) }
    }

    /// Kullanıcı `v`ye bıraktı: kenara yakınsa yapışıyor, dışarıdaysa içeri alınıyor.
    fn drop_at(&self, v: f64) -> Axis {
        let snap = SNAP * self.unit;
        let v = if (v - self.half - self.start).abs() < snap {
            self.near
        } else if (v + self.half - self.start - self.len).abs() < snap {
            self.far
        } else {
            self.clamp(v)
        };
        self.axis(v, 0.5 * self.unit)
    }

    fn place(&self, a: Axis) -> f64 {
        match a.dock {
            Some(End::Near) => self.near,
            Some(End::Far) => self.far,
            None => self.clamp(self.start + a.at * self.len),
        }
    }
}

fn spans(work: &Area, s: f64, unit: f64) -> (Span, Span) {
    (
        Span::new(work.x, work.w, HALF_W * s * unit, unit),
        Span::new(work.y, work.h, HALF_H * s * unit, unit),
    )
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Side {
    Left,
    Right,
}

impl Side {
    pub fn as_str(self) -> &'static str {
        match self {
            Side::Left => "left",
            Side::Right => "right",
        }
    }
}

/// Widget'ın duracağı yer.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Place {
    /// Yuvarlağın ortası (dünya).
    pub center: Point,
    /// Ekranın hangi yarısında: panel öbür yana açılıyor.
    pub side: Side,
    /// Altta geçmiş paneline yer yok: paneller yukarı açılıyor.
    pub up: bool,
    pub unit: f64,
}

/// Sürüklenirken yuvarlağın ortası: imlecin istediği yer, o ekranın çalışma alanında.
///
/// Sıkıştırma yalnız bırakınca yapılırsa sürüklenen düğmenin yarısı görev çubuğunun altına
/// giriyor. Ekran SIKIŞTIRILMAMIŞ yerden seçiliyor; yoksa widget kenarda hapsoluyor ve yan
/// ekrana hiç geçemiyor. `unit`: düğme sürükleme boyunca BAŞLADIĞI ekranın ölçeğinde çiziliyor.
pub fn follow(screens: &[Screen], raw: Point, s: f64, unit: f64) -> Point {
    let Some(i) = nearest(screens, raw) else { return raw };
    let (x, y) = spans(&screens[i].work, s, unit);
    (x.clamp(raw.0), y.clamp(raw.1))
}

/// Kullanıcının widget'ı bıraktığı yer.
#[derive(Clone, Debug, PartialEq)]
pub struct Record {
    x: Axis,
    y: Axis,
    name: Option<String>,
    key: Option<String>,
    /// Bırakıldığı andaki dünya koordinatı. Ekranı takılı değilken en yakını bundan bulunuyor.
    center: Point,
}

impl Record {
    /// Widget `raw`a bırakıldı.
    pub fn drop_at(screens: &[Screen], raw: Point, s: f64) -> Option<(Self, &Screen)> {
        let m = &screens[nearest(screens, raw)?];
        let (x, y) = spans(&m.work, s, m.unit);
        Some((Self::on(m, x.drop_at(raw.0), y.drop_at(raw.1), s), m))
    }

    fn on(m: &Screen, x: Axis, y: Axis, s: f64) -> Self {
        let mut r = Self { x, y, name: m.name.clone(), key: m.key.clone(), center: (0.0, 0.0) };
        r.center = r.place_on(m, s).center;
        r
    }

    pub fn place_on(&self, m: &Screen, s: f64) -> Place {
        let (x, y) = spans(&m.work, s, m.unit);
        let center = (x.place(self.x), y.place(self.y));
        Place {
            center,
            side: if center.0 < m.work.x + m.work.w / 2.0 { Side::Left } else { Side::Right },
            up: m.work.y + m.work.h - center.1 < REACH_H * s * m.unit,
            unit: m.unit,
        }
    }

    /// Kaydın ekranı takılıysa o, değilse bırakıldığı yere en yakın olan.
    fn screen(&self, screens: &[Screen]) -> Option<usize> {
        if let Some(key) = &self.key {
            if let Some(i) = screens.iter().position(|m| m.key.as_ref() == Some(key)) {
                return Some(i);
            }
            // Aynı ekran başka bir girişe takılmış olabilir: modeli aynı ve tekse o.
            let mut same = (0..screens.len())
                .filter(|&i| screens[i].key.as_deref().map(model) == Some(model(key)));
            if let (Some(i), None) = (same.next(), same.next()) {
                return Some(i);
            }
        } else if self.name.is_some() {
            let named = |m: &&Screen| m.name == self.name;
            let hit = screens
                .iter()
                .filter(named)
                .find(|m| m.area.contains(self.center))
                .or_else(|| screens.iter().find(named));
            if let Some(hit) = hit {
                return screens.iter().position(|m| std::ptr::eq(m, hit));
            }
        }
        nearest(screens, self.center)
    }

    fn from_json(dock: &Value) -> Option<Self> {
        let num = |k: &str| dock.get(k)?.as_f64();
        let text = |k: &str| dock.get(k)?.as_str().map(str::to_string);
        let end = |k: &str| match dock.get(k)?.as_str()? {
            "near" => Some(End::Near),
            "far" => Some(End::Far),
            _ => None,
        };
        Some(Self {
            x: Axis { dock: end("dockX"), at: num("atX")? },
            y: Axis { dock: end("dockY"), at: num("atY")? },
            name: text("displayName"),
            key: text("displayKey"),
            center: (num("worldX")?, num("worldY")?),
        })
    }

    /// Ayar dosyasındaki hâli: `widgetPos` ve `widgetDockParams`.
    ///
    /// `widgetPos`, `relX`, `relY`, `side` ve `displayName` 3.3.1 ve öncesinin okuduğu biçimde
    /// (düğme sütununun sol üst köşesi, ekranın kendi ölçeğiyle): eski sürüme dönen kullanıcı
    /// widget'ını yerinde bulsun.
    pub fn to_store(&self, m: &Screen, s: f64) -> (Value, Value) {
        let p = self.place_on(m, s);
        let corner = |v: f64, half: f64| (v / m.unit - half * s).round();
        let (x, y) = (corner(p.center.0, HALF_W), corner(p.center.1, old_half_h(p.up)));
        let rel = |v: f64, start: f64, len: f64| {
            (v - start / m.unit) / (len / m.unit - 2.0 * HALF_W * s).max(1.0)
        };
        let end = |a: Axis| a.dock.map(|e| if e == End::Near { "near" } else { "far" });
        (
            json!({ "x": x, "y": y }),
            json!({
                "relX": rel(x, m.work.x, m.work.w),
                "relY": rel(y, m.work.y, m.work.h),
                "side": p.side.as_str(),
                "displayName": self.name,
                "displayKey": self.key,
                "dockX": end(self.x),
                "dockY": end(self.y),
                "atX": self.x.at,
                "atY": self.y.at,
                "worldX": self.center.0,
                "worldY": self.center.1,
            }),
        )
    }
}

/// 3.3.1 ve öncesinde sütun 68 px boyundaydı: ortası aşağı açılırken üstten 36, yukarı
/// açılırken 32 px.
fn old_half_h(up: bool) -> f64 {
    if up { 32.0 } else { HALF_H }
}

/// 3.3.1 ve öncesinin kaydı.
#[derive(Clone, Debug, PartialEq)]
pub struct OldRecord {
    pos: Option<Point>,
    rel: Option<Point>,
    name: Option<String>,
}

impl OldRecord {
    /// Bugünkü ekranlardaki karşılığı. `true`: ekranı kesin belli.
    fn read_on(&self, screens: &[Screen], s: f64) -> Option<(usize, Record, bool)> {
        // Eski konum, içinde durduğu ekranın KENDİ ölçeğiyle yazılmış; hangi ekran olduğu
        // bilinmeden dünyaya çevrilemiyor.
        let on = |m: &Screen| self.pos.map(|(x, y)| (x * m.unit, y * m.unit));
        let inside = |m: &Screen| on(m).is_some_and(|p| m.area.contains(p));
        let named = |m: &Screen| self.name.is_none() || m.name == self.name;
        let find = |f: &dyn Fn(&Screen) -> bool| screens.iter().position(f);
        let sure = find(&|m| named(m) && inside(m));
        let index = sure
            .or_else(|| self.name.as_ref().and_then(|_| find(&named)))
            .or_else(|| find(&inside))
            .or_else(|| {
                let far = |i: usize| on(&screens[i]).map_or(0.0, |p| screens[i].area.distance2(p));
                (0..screens.len()).min_by(|&a, &b| far(a).total_cmp(&far(b)))
            })?;

        let m = &screens[index];
        let u = m.unit;
        let (wx, wy, ww, wh) = (m.work.x / u, m.work.y / u, m.work.w / u, m.work.h / u);
        let size = 2.0 * HALF_W * s;
        let (x, y) = match self.rel {
            Some((rx, ry)) => (wx + rx * (ww - size).max(1.0), wy + ry * (wh - size).max(1.0)),
            None => self.pos?,
        };
        let up = wy + wh - y < 420.0 * s;
        let center = ((x + HALF_W * s) * u, (y + old_half_h(up) * s) * u);
        // Eski kayıt konumu tam piksele yuvarlıyordu; yapışıklık da onun payıyla okunuyor.
        let (sx, sy) = spans(&m.work, s, u);
        let record = Record::on(m, sx.axis(center.0, 1.5 * u), sy.axis(center.1, 1.5 * u), s);
        Some((index, record, sure.is_some()))
    }
}

/// Ayar dosyasında ne yazıyor?
#[derive(Clone, Debug, PartialEq)]
pub enum Saved {
    New(Record),
    Old(OldRecord),
    /// Widget hiç taşınmamış.
    Nothing,
}

impl Saved {
    pub fn read(pos: Option<Value>, dock: Option<Value>) -> Self {
        if let Some(r) = dock.as_ref().and_then(Record::from_json) {
            return Saved::New(r);
        }
        let pair = |v: Option<&Value>, x: &str, y: &str| {
            Some((v?.get(x)?.as_f64()?, v?.get(y)?.as_f64()?))
        };
        let old = OldRecord {
            pos: pair(pos.as_ref(), "x", "y"),
            rel: pair(dock.as_ref(), "relX", "relY"),
            name: dock.as_ref().and_then(|d| d.get("displayName")?.as_str().map(str::to_string)),
        };
        if old.pos.is_none() && old.rel.is_none() { Saved::Nothing } else { Saved::Old(old) }
    }

    /// Widget şu an nerede durmalı? Ekran yoksa (hepsi uykuda) `None`.
    pub fn resolve(&self, screens: &[Screen], s: f64) -> Option<Place> {
        let (i, record) = match self {
            Saved::New(r) => (r.screen(screens)?, r.clone()),
            Saved::Old(o) => o.read_on(screens, s).map(|(i, r, _)| (i, r))?,
            Saved::Nothing => {
                // İlk açılış: birincil ekranın sağ kenarı, yukarıdan 100 px.
                let i = primary(screens)?;
                let m = &screens[i];
                let (x, y) = spans(&m.work, s, m.unit);
                let top = m.work.y + (100.0 + HALF_H * s) * m.unit;
                (i, Record::on(m, x.axis(x.far, 0.0), y.axis(y.clamp(top), 0.0), s))
            }
        };
        Some(record.place_on(&screens[i], s))
    }

    /// Eski kaydın yeni biçimi. Ekranı kesin belli değilse `None`: o an takılı olmayan bir
    /// ekranın yeri başka bir ekranınkiyle ezilmesin.
    pub fn upgrade<'a>(&self, screens: &'a [Screen], s: f64) -> Option<(Record, &'a Screen)> {
        let Saved::Old(old) = self else { return None };
        let (i, record, sure) = old.read_on(screens, s)?;
        sure.then(|| (record, &screens[i]))
    }
}

/// Widget'ta ne açık? Aşağı açılan düzende pencerenin boyu buna bağlı.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Open {
    Closed,
    Menu,
    History,
}

impl Open {
    /// İçerik yuvarlağın ortasından aşağı ne kadar uzanıyor.
    fn depth(self) -> f64 {
        match self {
            Open::Closed => HALF_H,
            Open::Menu => MENU_H,
            Open::History => REACH_H,
        }
    }
}

/// Pencerenin şekli. Değişince sayfanın da içeriğini yeni yere koyması gerekiyor.
#[derive(Clone, Copy, Debug, PartialEq)]
struct Shape {
    side: Side,
    up: bool,
    unit: f64,
    room: f64,
}

impl Shape {
    fn of(p: &Place, s: f64) -> Self {
        Self { side: p.side, up: p.up, unit: p.unit, room: s.max(ROOM) }
    }

    /// Boyu, sayfa pikseli.
    ///
    /// Yukarı açılan düzende pencere HEP uzun. Açarken büyütülseydi üst kenarı da taşınırdı;
    /// sayfa pencerenin sol üst köşesine bağlı ve yeni şekle birkaç kare geç çiziliyor, düğme
    /// her açılışta bir an ~340 px yukarıda görünürdü. Aşağı açılanda üst kenar sabit, pencere
    /// aşağı uzuyor ve kapalıyken kısa.
    fn size(&self, open: Open) -> (f64, f64) {
        let h = if self.up { REACH_H + HALF_H } else { HALF_H + open.depth() };
        ((REACH_W + HALF_W) * self.room + SLACK, h * self.room + SLACK)
    }

    /// Yuvarlağın ortasının pencere içindeki ilk yeri, sayfa pikseli.
    fn anchor(&self) -> Point {
        let x = match self.side {
            Side::Left => HALF_W * self.room,
            Side::Right => REACH_W * self.room + SLACK,
        };
        let y = if self.up { REACH_H * self.room + SLACK } else { HALF_H * self.room };
        (x, y)
    }

    /// Ortası `(ax, ay)`de duran içerik `s` ölçeğinde pencereye sığıyor mu?
    fn fits(&self, (ax, ay): Point, s: f64) -> bool {
        const E: f64 = 0.5; // pencere tam piksele oturuyor
        let (w, h) = self.size(Open::Closed);
        let (left, right) = match self.side {
            Side::Left => (HALF_W, REACH_W),
            Side::Right => (REACH_W, HALF_W),
        };
        let above = if self.up { REACH_H } else { HALF_H };
        s <= self.room
            && ax + E >= left * s
            && w - ax + E >= right * s
            && ay + E >= above * s
            && h - ay + E >= HALF_H * s
    }
}

/// Sayfaya giden düzen (`widget-layout`).
#[derive(Clone, Debug, PartialEq, serde::Serialize)]
pub struct Layout {
    pub side: &'static str,
    pub up: bool,
    /// Pencere ŞEKİL DEĞİŞTİRECEK ama henüz dokunulmadı: sayfa içeriği gizleyip bu düzeni
    /// uygulayacak ve `relayout-ready` diyecek; pencere ancak o zaman yeni şekline giriyor.
    pub relayout: bool,
    /// Pencerenin (şimdiki ya da birazdan olacak) boyu; sayfa içeriği buna ulaşınca açıyor.
    pub h: f64,
    /// Yuvarlağın ortasının pencere içindeki yeri.
    pub ax: f64,
    pub ay: f64,
    pub scale: f64,
    /// Yukarıdaki sayıların bir pikseli kaç fiziksel piksel. macOS'ta yok: orada sayfanın
    /// pikseli zaten nokta.
    pub dpr: Option<f64>,
}

/// Widget'ın penceresi: nerede, ne şekilde ve düğme içinin neresinde.
#[derive(Clone, Debug)]
pub struct Canvas {
    place: Place,
    s: f64,
    open: Open,
    shape: Shape,
    /// Pencerenin sol üst köşesi (dünya, tam sayı).
    origin: Point,
    /// Yuvarlağın ortasının pencere içindeki yeri, pencere tam piksele OTURTULMADAN önceki
    /// hâliyle: taşınırken bundan hesaplanıyor ki yuvarlama her bırakışta birikmesin.
    home: Point,
    /// Şekil değişecek, sayfanın onayı bekleniyor; pencere hâlâ eski şeklinde.
    waiting: bool,
}

impl Canvas {
    pub fn new(place: Place, s: f64, open: Open) -> Self {
        let shape = Shape::of(&place, s);
        let mut c =
            Self { place, s, open, shape, origin: (0.0, 0.0), home: shape.anchor(), waiting: false };
        c.carry();
        c
    }

    pub fn place(&self) -> Place {
        self.place
    }

    pub fn is_waiting(&self) -> bool {
        self.waiting
    }

    /// Pencereyi düğmeyle birlikte götür: içindeki yeri aynı kalıyor.
    fn carry(&mut self) {
        let u = self.shape.unit;
        let (cx, cy) = self.place.center;
        self.origin = ((cx - self.home.0 * u).round(), (cy - self.home.1 * u).round());
    }

    /// Yuvarlağın ortası pencerenin neresinde, sayfa pikseli.
    fn anchor(&self) -> Point {
        let u = self.shape.unit;
        let (cx, cy) = self.place.center;
        ((cx - self.origin.0) / u, (cy - self.origin.1) / u)
    }

    /// Pencerenin dikdörtgeni (dünya).
    pub fn rect(&self) -> Area {
        let (w, h) = self.shape.size(self.open);
        let u = self.shape.unit;
        Area { x: self.origin.0, y: self.origin.1, w: (w * u).round(), h: (h * u).round() }
    }

    /// Yeni yer ya da ölçek.
    ///
    /// * Yalnız yer değiştiyse pencere düğmeyle birlikte taşınıyor.
    /// * Ölçek değiştiyse pencere YERİNDE kalıyor, düğme içinde büyüyor. Pencerenin sol ya da
    ///   üst kenarı oynasaydı düğme, sayfa yeni yere geç çizdiği için titrer ve kırpılırdı.
    /// * Taraf, yön ya da ekranın ölçeği değiştiyse şekil değişecek: önce sayfa hazırlanıyor
    ///   (bkz. [`Layout::relayout`] ve [`Canvas::ready`]).
    pub fn update(&mut self, place: Place, s: f64) {
        let scaled = s != self.s;
        self.place = place;
        self.s = s;
        if self.waiting {
            return; // sayfa hazır olunca en son istenen yer uygulanacak
        }
        if Shape::of(&place, s) != self.shape {
            self.waiting = true;
        } else if !scaled {
            self.carry();
        } else if self.shape.fits(self.anchor(), s) {
            self.home = self.anchor();
        } else {
            self.waiting = true;
        }
    }

    /// Sayfa içeriği gizledi: pencere yeni şekline girebilir.
    pub fn ready(&mut self, open: Open) {
        if self.waiting {
            *self = Self::new(self.place, self.s, open);
        } else {
            self.open = open;
        }
    }

    pub fn set_open(&mut self, open: Open) {
        self.open = open;
    }

    /// Sürükleme: yalnız pencerenin yeri değişiyor. Taraf ve yön bırakınca hesaplanıyor;
    /// sürüklerken şekil değiştirmek düğmeyi her eşikte bir an yanlış yerde gösterirdi.
    pub fn slide(&mut self, center: Point) {
        self.place.center = center;
        self.carry();
    }

    pub fn layout(&self) -> Layout {
        let next;
        let c = if self.waiting {
            next = Self::new(self.place, self.s, self.open);
            &next
        } else {
            self
        };
        let (ax, ay) = c.anchor();
        Layout {
            side: c.shape.side.as_str(),
            up: c.shape.up,
            relayout: self.waiting,
            h: c.shape.size(c.open).1,
            ax,
            ay,
            scale: c.s,
            dpr: cfg!(target_os = "windows").then_some(c.shape.unit),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const LAPTOP: &str = r"\\?\DISPLAY#AUO1234#4&1&0&UID8388688#{e6f07b5f}";
    const DELL: &str = r"\\?\DISPLAY#DEL41A8#5&2b5f1b4b&0&UID4353#{e6f07b5f}";
    const SCALES: [f64; 7] = [0.5, 0.64, 0.8, 1.0, 1.2, 1.37, 1.5];

    /// Fiziksel dikdörtgen; görev çubuğu altta, 48 mantıksal piksel.
    fn screen(n: u32, key: Option<&str>, (x, y, w, h): (f64, f64, f64, f64), unit: f64) -> Screen {
        Screen {
            area: Area { x, y, w, h },
            work: Area { x, y, w, h: h - 48.0 * unit },
            unit,
            name: Some(format!(r"\\.\DISPLAY{n}")),
            key: key.map(str::to_string),
        }
    }

    fn laptop() -> Screen {
        screen(1, Some(LAPTOP), (0.0, 0.0, 1920.0, 1200.0), 1.0)
    }

    fn dell() -> Screen {
        screen(2, Some(DELL), (1920.0, 0.0, 2560.0, 1440.0), 1.0)
    }

    fn drop_at(screens: &[Screen], raw: Point, s: f64) -> Saved {
        Saved::New(Record::drop_at(screens, raw, s).unwrap().0)
    }

    fn close(a: Point, b: Point) -> bool {
        (a.0 - b.0).abs() < 1e-6 && (a.1 - b.1).abs() < 1e-6
    }

    /// Düğme sütunu (68 × 72) çalışma alanının içinde, kenarlardan en az 10 px uzakta mı?
    fn inside(p: &Place, m: &Screen, s: f64) -> bool {
        let (hw, hh) = ((HALF_W * s + MARGIN) * p.unit, (HALF_H * s + MARGIN) * p.unit);
        let ((x, y), w) = (p.center, &m.work);
        x - hw > w.x - 1e-6 && x + hw < w.x + w.w + 1e-6 && y - hh > w.y - 1e-6 && y + hh < w.y + w.h + 1e-6
    }

    // ── Boyut değişimi (A36) ────────────────────────────────────────────────────────

    #[test]
    fn boyut_degisince_ortasi_yerinde_pencere_kipirdamiyor() {
        let screens = [laptop()];
        for raw in [(700.0, 300.0), (1300.0, 420.0), (1300.0, 900.0)] {
            let saved = drop_at(&screens, raw, 1.0);
            let start = saved.resolve(&screens, 1.0).unwrap();
            assert_eq!(start.center, raw);
            let mut c = Canvas::new(start, 1.0, Open::Closed);
            let rect = c.rect();
            for s in SCALES {
                let mut p = saved.resolve(&screens, s).unwrap();
                assert!(close(p.center, raw), "ölçek {s}: {:?}", p.center);
                // Yön, kaydırıcı durunca değişiyor (bkz. `widget::update_scale`).
                p.up = start.up;
                c.update(p, s);
                assert!(!c.is_waiting(), "ölçek {s}");
                assert_eq!(c.rect(), rect, "ölçek {s}");
                let l = c.layout();
                assert!(close((rect.x + l.ax, rect.y + l.ay), raw), "ölçek {s}");
                assert_eq!(l.scale, s);
            }
        }
    }

    #[test]
    fn kenara_yapisik_widget_her_boyutta_yapisik_pencere_kipirdamiyor() {
        let screens = [laptop()];
        let (w, h) = (1920.0, 1152.0);
        for from in SCALES {
            // Dört kenar ve dört köşe.
            for (x, y) in [(5.0, 500.0), (w, 500.0), (900.0, 5.0), (900.0, h), (0.0, 0.0), (w, 0.0), (0.0, h), (w, h)] {
                let saved = drop_at(&screens, (x, y), from);
                let mut c = Canvas::new(saved.resolve(&screens, from).unwrap(), from, Open::Closed);
                let rect = c.rect();
                for s in SCALES {
                    let mut p = saved.resolve(&screens, s).unwrap();
                    let (hw, hh) = (HALF_W * s + MARGIN, HALF_H * s + MARGIN);
                    if x == 5.0 || x == 0.0 { assert!((p.center.0 - hw).abs() < 1e-6) }
                    if x == w { assert!((p.center.0 + hw - w).abs() < 1e-6) }
                    if y == 5.0 || y == 0.0 { assert!((p.center.1 - hh).abs() < 1e-6) }
                    if y == h { assert!((p.center.1 + hh - h).abs() < 1e-6) }
                    p.up = c.place().up;
                    c.update(p, s);
                    assert!(!c.is_waiting(), "({x},{y}) {from} → {s}: pencereye dokunmadan sığmadı");
                    assert_eq!(c.rect(), rect, "({x},{y}) {from} → {s}");
                }
            }
        }
    }

    #[test]
    fn hicbir_boyutta_ekrandan_tasmiyor() {
        let m = laptop();
        let screens = [m.clone()];
        for from in SCALES {
            for (ix, iy) in (0..12).flat_map(|x| (0..9).map(move |y| (x, y))) {
                let raw = (ix as f64 * 175.0 - 5.0, iy as f64 * 150.0 - 5.0);
                let saved = drop_at(&screens, raw, from);
                for s in SCALES {
                    let p = saved.resolve(&screens, s).unwrap();
                    assert!(inside(&p, &m, s), "{raw:?} {from} → {s}: {:?}", p.center);
                }
            }
        }
    }

    #[test]
    fn acik_panel_her_boyutta_pencerenin_icinde() {
        for (side, up) in [(Side::Left, false), (Side::Left, true), (Side::Right, false), (Side::Right, true)] {
            for s in [0.5, 1.0, 1.5, 2.0] {
                for unit in [1.0, 1.25, 1.5] {
                    let p = Place { center: (900.3, 500.7), side, up, unit };
                    for (open, depth) in [(Open::Closed, 36.0), (Open::Menu, 368.0), (Open::History, 384.0)] {
                        let (r, l) = (Canvas::new(p, s, open).rect(), Canvas::new(p, s, open).layout());
                        let (w, h) = (r.w / unit, r.h / unit);
                        let (left, right) = if side == Side::Left { (34.0, 384.0) } else { (384.0, 34.0) };
                        let (above, below) = if up { (depth, 36.0) } else { (36.0, depth) };
                        let ok = l.ax + 1.0 >= left * s && w - l.ax + 1.0 >= right * s
                            && l.ay + 1.0 >= above * s && h - l.ay + 1.0 >= below * s;
                        assert!(ok, "{side:?} yukarı={up} ölçek={s} birim={unit} {open:?}: {l:?} {w}x{h}");
                    }
                }
            }
        }
    }

    // ── Açma, kapama, bırakma (A20) ─────────────────────────────────────────────────

    #[test]
    fn acma_kapama_dugmeyi_oynatmiyor() {
        let screens = [laptop()];
        // Aşağı düzende pencerenin üst kenarı sabit, yukarı düzende pencere hiç değişmiyor.
        for (raw, up) in [((900.0, 300.0), false), ((900.0, 1100.0), true)] {
            for s in SCALES {
                let p = drop_at(&screens, raw, s).resolve(&screens, s).unwrap();
                assert_eq!(p.up, up);
                let mut c = Canvas::new(p, s, Open::Closed);
                let (closed, l) = (c.rect(), c.layout());
                for open in [Open::Menu, Open::History, Open::Closed] {
                    c.set_open(open);
                    let r = c.rect();
                    assert_eq!((r.x, r.y, r.w), (closed.x, closed.y, closed.w));
                    assert_eq!((c.layout().ax, c.layout().ay), (l.ax, l.ay));
                    if up { assert_eq!(r, closed) }
                }
            }
        }
    }

    #[test]
    fn gorev_cubuguna_birakilan_widget_ustune_oturuyor() {
        for unit in [1.0, 1.25, 1.5] {
            let m = screen(1, None, (0.0, 0.0, 1920.0, 1200.0), unit);
            for s in SCALES {
                for y in [1200.0, 1190.0, m.work.h + 1.0, m.work.h - 20.0] {
                    let p = drop_at(std::slice::from_ref(&m), (900.0, y), s).resolve(std::slice::from_ref(&m), s).unwrap();
                    let bottom = p.center.1 + HALF_H * s * unit;
                    assert!((m.work.h - bottom - MARGIN * unit).abs() < 1e-6, "ölçek {s}×{unit}, y={y}");
                    assert!(p.up, "paneller görev çubuğunun üstünde yukarı açılmalı");
                    // Sürüklerken de altına girmiyor.
                    let shown = follow(std::slice::from_ref(&m), (900.0, y), s, unit);
                    assert!(shown.1 + HALF_H * s * unit <= m.work.h + 1e-6);
                }
            }
        }
    }

    #[test]
    fn suruklenen_pencere_duzeni_bozmadan_dugmeyi_izliyor() {
        let screens = [laptop()];
        let p = drop_at(&screens, (900.0, 300.0), 0.8).resolve(&screens, 0.8).unwrap();
        let mut c = Canvas::new(p, 0.8, Open::Closed);
        let before = c.layout();
        let (size, from) = (c.rect(), c.rect());
        for i in 1..=400 {
            c.slide((900.4 + i as f64, 300.0));
            let r = c.rect();
            assert_eq!((r.w, r.h), (size.w, size.h));
            assert!((r.x - from.x - i as f64 - 0.4).abs() <= 0.5 + 1e-9, "{i}. adımda pencere geride kaldı");
        }
        // Bırakınca yalnız yer değişiyor: yuvarlama payı dışında düğme pencerede aynı yerde.
        for i in 0..200 {
            c.slide((700.0 + i as f64 * 1.37, 300.0));
            c.update(c.place(), 0.8);
        }
        let after = c.layout();
        assert!((after.ax - before.ax).abs() <= 0.51 && (after.ay - before.ay).abs() <= 0.51, "{before:?} {after:?}");
    }

    #[test]
    fn sekil_degisince_once_sayfa_hazirlaniyor() {
        let screens = [laptop()];
        let at = |raw: Point| drop_at(&screens, raw, 1.0).resolve(&screens, 1.0).unwrap();
        let mut c = Canvas::new(at((900.0, 300.0)), 1.0, Open::Closed);
        let old = c.rect();
        c.update(at((900.0, 1100.0)), 1.0);
        // Sayfa hazır olana dek pencere eski şeklinde; giden düzen yenisi.
        assert!(c.is_waiting() && c.rect() == old);
        let l = c.layout();
        assert!(l.relayout && l.up);
        c.ready(Open::Closed);
        assert!(!c.is_waiting());
        assert_eq!(c.layout(), Layout { relayout: false, ..l.clone() });
        assert_eq!((c.rect().x + l.ax, c.rect().y + l.ay), (900.0, 1106.0), "alt kenara yapışık");
        // Beklerken gelen yeni istek: en sonuncusu uygulanıyor.
        c.update(at((900.0, 300.0)), 1.0);
        c.update(at((1500.0, 300.0)), 1.0);
        c.ready(Open::Menu);
        assert_eq!(c.place().center, (1500.0, 300.0));
        assert_eq!(c.layout().side, "right");
    }

    // ── Ekran çıkarma ve takma (A41) ────────────────────────────────────────────────

    #[test]
    fn ekran_cikinca_kalana_geliyor_takilinca_eski_yerine_donuyor() {
        let (a, b) = (laptop(), dell());
        let both = [a.clone(), b.clone()];
        for (raw, s) in [((4470.0, 500.0), 0.8), ((3000.0, 700.0), 1.0), ((1960.0, 1400.0), 1.5)] {
            let saved = drop_at(&both, raw, s);
            let home = saved.resolve(&both, s).unwrap();
            assert!(b.area.contains(home.center));
            // Yalnız dizüstü; harici ekran birincilken çıkınca dizüstünün köşesi de değişiyor.
            for alone in [a.clone(), screen(1, Some(LAPTOP), (0.0, 0.0, 1536.0, 960.0), 1.25)] {
                let away = saved.resolve(std::slice::from_ref(&alone), s).unwrap();
                assert!(inside(&away, &alone, s), "{raw:?}: {:?}", away.center);
            }
            assert_eq!(saved.resolve(&both, s).unwrap(), home, "takılınca eski yerine dönmeli");
        }
    }

    #[test]
    fn uc_ekrandan_biri_cikinca_en_yakin_kalana_geliyor() {
        let (a, b) = (laptop(), dell());
        let c = screen(3, Some(r"\\?\DISPLAY#GSM5B08#7&1&0&UID1"), (4480.0, 0.0, 1920.0, 1080.0), 1.0);
        let saved = drop_at(&[a.clone(), b.clone(), c.clone()], (4600.0, 400.0), 1.0);
        let left = [a, b.clone()];
        assert!(b.area.contains(saved.resolve(&left, 1.0).unwrap().center));
    }

    #[test]
    fn ekran_adi_el_degistirse_de_kendi_ekraninda() {
        let (a, b) = (laptop(), dell());
        let saved = drop_at(&[a.clone(), b.clone()], (3000.0, 700.0), 1.0);
        let home = saved.resolve(&[a.clone(), b.clone()], 1.0).unwrap();
        // Takılınca adlar değişmiş: DISPLAY2 artık dizüstü.
        let swapped = [Screen { name: b.name.clone(), ..a.clone() }, Screen { name: a.name.clone(), ..b.clone() }];
        assert_eq!(saved.resolve(&swapped, 1.0).unwrap(), home);
        // Aynı model başka bir girişte ve sol tarafta: yine o ekran.
        let moved = Screen {
            key: Some(DELL.replace("UID4353", "UID4357")),
            ..screen(5, None, (-2560.0, 0.0, 2560.0, 1440.0), 1.0)
        };
        let p = saved.resolve(&[a, moved.clone()], 1.0).unwrap();
        assert!(close((p.center.0 + 2560.0, p.center.1), (home.center.0 - 1920.0, home.center.1)));
    }

    #[test]
    fn olcekleri_farkli_ekranlarda_birakilan_ekranda_kaliyor() {
        // Denetimde 20 bırakmanın 4-5'i öbür ekrana atlıyordu.
        let setups = [
            [screen(1, None, (0.0, 0.0, 1920.0, 1080.0), 1.0), screen(2, None, (1920.0, 0.0, 1920.0, 1200.0), 1.5)],
            [screen(2, None, (1920.0, 0.0, 1920.0, 1200.0), 1.5), screen(1, None, (0.0, 0.0, 1920.0, 1080.0), 1.0)],
            [screen(1, None, (0.0, 0.0, 1920.0, 1200.0), 1.5), screen(2, None, (1920.0, 0.0, 1920.0, 1080.0), 1.0)],
            [screen(1, None, (0.0, 0.0, 1920.0, 1080.0), 1.0), screen(2, None, (0.0, 1080.0, 1920.0, 1200.0), 1.25)],
        ];
        for screens in &setups {
            for m in screens {
                for (fx, fy) in (0..=10).flat_map(|x| (0..=10).map(move |y| (x as f64 / 10.0, y as f64 / 10.0))) {
                    let raw = (m.area.x + (m.area.w - 1.0) * fx, m.area.y + (m.area.h - 1.0) * fy);
                    let (r, on) = Record::drop_at(screens, raw, 1.0).unwrap();
                    assert_eq!(on.name, m.name, "{raw:?}");
                    assert_eq!(r.name, m.name);
                    let p = Saved::New(r).resolve(screens, 1.0).unwrap();
                    assert!(inside(&p, m, 1.0), "{raw:?}: {:?}", p.center);
                    assert_eq!(p.unit, m.unit);
                }
            }
        }
    }

    // ── Kayıt ───────────────────────────────────────────────────────────────────────

    #[test]
    fn kayit_dosyadan_ayni_donuyor() {
        let screens = [laptop(), dell()];
        for raw in [(1900.0, 300.0), (2700.0, 1430.0), (900.0, 600.0), (0.0, 0.0)] {
            for s in SCALES {
                let (r, m) = Record::drop_at(&screens, raw, s).unwrap();
                let (pos, dock) = r.to_store(m, s);
                assert_eq!(Saved::read(Some(pos), Some(dock)), Saved::New(r));
            }
        }
    }

    #[test]
    fn yeni_kaydi_eski_surum_de_yerinde_okuyor() {
        let screens = [laptop()];
        for raw in [(1900.0, 300.0), (900.0, 1190.0), (900.0, 600.0)] {
            for s in SCALES {
                let (r, m) = Record::drop_at(&screens, raw, s).unwrap();
                let here = r.place_on(m, s).center;
                let (pos, dock) = r.to_store(m, s);
                // 3.3.1'in kendi hesabı: sol üst köşe = alan + göreli × (alan − 68s).
                let n = |v: &Value, k: &str| v[k].as_f64().unwrap();
                let x = n(&dock, "relX") * (1920.0 - 68.0 * s);
                let y = n(&dock, "relY") * (1152.0 - 68.0 * s);
                assert!((x - n(&pos, "x")).abs() < 1e-6 && (y - n(&pos, "y")).abs() < 1e-6);
                let up = 1152.0 - y < 420.0 * s;
                let old = (x + 34.0 * s, y + if up { 32.0 } else { 36.0 } * s);
                assert!((old.0 - here.0).abs() <= 0.51 && (old.1 - here.1).abs() <= 0.51, "{raw:?} {s}: {old:?} {here:?}");
            }
        }
    }

    fn old(pos: (f64, f64), rel: Option<(f64, f64)>, name: Option<&str>) -> Saved {
        let mut dock = json!({ "side": "right" });
        if let Some((x, y)) = rel {
            dock["relX"] = json!(x);
            dock["relY"] = json!(y);
        }
        if let Some(n) = name {
            dock["displayName"] = json!(n);
        }
        Saved::read(Some(json!({ "x": pos.0, "y": pos.1 })), Some(dock))
    }

    #[test]
    fn eski_surumun_kaydi_yerinde_aciliyor() {
        let screens = [laptop()];
        // Kullanıcının widget'ı: %80, sağ kenarda.
        let s = 0.8;
        let rel = (1856.0 / (1920.0 - 54.4), 278.0 / (1152.0 - 54.4));
        let saved = old((1856.0, 278.0), Some(rel), Some(r"\\.\DISPLAY1"));
        let p = saved.resolve(&screens, s).unwrap();
        assert!((p.center.0 - (1920.0 - 10.0 - 27.2)).abs() < 1e-6, "sağ kenara yapışık okunmalı: {:?}", p.center);
        assert!((p.center.1 - (278.0 + 28.8)).abs() < 1e-6);
        // Boyutu eskisinde değiştirip hiç taşımamış olsa da yapışık.
        assert!((saved.resolve(&screens, 1.5).unwrap().center.0 - (1920.0 - 10.0 - 51.0)).abs() < 1e-6);
        // Görev çubuğunun üstünde, yukarı açılan düzende.
        let y = 1152.0 - 10.0 - 68.0;
        let low = old((900.0, y), Some((900.0 / 1852.0, y / 1084.0)), Some(r"\\.\DISPLAY1"));
        let p = low.resolve(&screens, 1.0).unwrap();
        assert!(p.up && (p.center.1 - (y + 32.0)).abs() < 1e-6 && (p.center.0 - 934.0).abs() < 1e-6);
        // Göreli konumu olmayan en eski kayıt.
        assert_eq!(old((900.0, 300.0), None, None).resolve(&screens, 1.0).unwrap().center, (934.0, 336.0));
    }

    #[test]
    fn eski_kayit_yalniz_ekrani_belliyse_yenileniyor() {
        let (a, b) = (laptop(), dell());
        let rel = |x: f64, y: f64| Some(((x - 1920.0) / (2560.0 - 68.0), y / (1392.0 - 68.0)));
        let saved = old((4402.0, 500.0), rel(4402.0, 500.0), Some(r"\\.\DISPLAY2"));
        let both = [a.clone(), b.clone()];
        let (r, m) = saved.upgrade(&both, 1.0).unwrap();
        assert_eq!((m.name.clone(), r.key.as_deref()), (b.name.clone(), Some(DELL)));
        assert_eq!(Saved::New(r).resolve(&both, 1.0), saved.resolve(&both, 1.0));
        // Ekranı takılı değilken yenilenmiyor: takılınca dönebilsin.
        let alone = [a.clone()];
        assert!(saved.upgrade(&alone, 1.0).is_none());
        assert!(inside(&saved.resolve(&alone, 1.0).unwrap(), &a, 1.0));
        // Yeni kayıt ve hiç taşınmamış widget'ta yapılacak iş yok.
        assert!(drop_at(&both, (900.0, 300.0), 1.0).upgrade(&both, 1.0).is_none());
        assert!(Saved::Nothing.upgrade(&both, 1.0).is_none());
    }

    #[test]
    fn ilk_acilis_ve_ekransiz_an() {
        assert_eq!(Saved::read(None, None), Saved::Nothing);
        assert_eq!(Saved::read(None, Some(json!({ "side": "right" }))), Saved::Nothing);
        let p = Saved::Nothing.resolve(&[dell(), laptop()], 1.0).unwrap();
        assert_eq!((p.center, p.side), ((1920.0 - 44.0, 136.0), Side::Right));
        // Bütün ekranlar uykudayken yer hesaplanamıyor; widget olduğu yerde kalmalı.
        assert!(Saved::Nothing.resolve(&[], 1.0).is_none());
        assert!(drop_at(&[laptop()], (900.0, 300.0), 1.0).resolve(&[], 1.0).is_none());
    }

    #[test]
    fn olculer_sayfayla_ayni() {
        // `widget.css`teki sahne: 418 × 420, ortası sağdan 34 ve üstten 36 px.
        assert_eq!((REACH_W + HALF_W, REACH_H + HALF_H), (418.0, 420.0));
        let css = include_str!("../../../src/renderer/widget/widget.css");
        for rule in ["width: 418px;", "height: 420px;", "right: -34px;", "top: -36px;"] {
            assert!(css.contains(rule), "widget.css: `{rule}` yok");
        }
    }
}
