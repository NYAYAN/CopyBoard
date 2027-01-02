//! Yakalama overlay'i — monitör başına bir tam ekran pencere.
//!
//! Çok monitörde HER ekran karartılıyor ki kullanıcı hangisinde isterse orada seçim
//! yapabilsin (seçimin kendisi tek monitörde kalıyor).
//!
//! Tam ekran boyutu monitörün TAMAMI, çalışma alanı değil: menü çubuğu ve Dock da
//! karartmanın altında kalmalı, yoksa hem gerçek çubuk hem de yakalanan görüntüdeki
//! çubuk aynı anda görünür.
//!
//! macOS'ta pencere oturumla doğup oturumla ölüyor ([`create`]). Windows'ta bir kez
//! kurulup saklanıyor (bkz. `windows::capture_pool`); burada ortak tarif duruyor.

use crate::geom::MonitorInfo;
use crate::platform::WindowLevel;

/// Overlay pencere etiketlerinin ön eki — `close_all` bununla tarıyor.
pub const PREFIX: &str = "capture-";

pub fn label_for(index: usize) -> String {
    format!("{PREFIX}{index}")
}

/// Kip → hangi HTML. `color`, `snipper`'ı saf bir renk seçici olarak yeniden kullanıyor
/// (karartma yok, seçim yok, araç çubuğu yok — tıkla ve o pikselin hex'i panoya gitsin).
pub(super) fn url_for(mode: &str) -> &'static str {
    match mode {
        "ocr" => "ocr/ocr.html",
        "video" => "recorder/recorder.html",
        "scroll" => "scroller/scroller.html",
        _ => "snipper/snipper.html",
    }
}

/// Video kaydı ve kaydırmalı yakalama CANLI masaüstünü okuyor; overlay'in seçim çerçevesi,
/// araç çubuğu ve HUD'ı aksi hâlde sonuca film olurdu. Kullanıcıya görünür kalırken her
/// türlü ekran yakalamadan dışlanıyor.
pub(super) fn is_content_protected(mode: &str) -> bool {
    matches!(mode, "video" | "scroll")
}

/// Pencerenin kendisi: yerleştirilmemiş, oturuma yazılmamış.
pub(super) fn build_window(
    app: &tauri::AppHandle,
    label: &'static str,
    url: &'static str,
    monitor: &MonitorInfo,
    content_protected: bool,
) -> Result<tauri::WebviewWindow, String> {
    super::build(
        app,
        super::WindowSpec {
            label,
            url,
            width: monitor.width,
            height: monitor.height,
            transparent: true,
            decorations: false,
            resizable: false,
            shadow: false,
            skip_taskbar: true,
            focusable: true,
            always_on_top: true,
            level: Some(WindowLevel::PopUpMenu),
            all_spaces: true,
            // Kurulumda veriliyor, yakalama başlarken değil — arada bir karenin
            // overlay'i yakalayabileceği bir pencere kalmasın.
            content_protected,
            background: Some((0, 0, 0, 0)),
            visible: false,
            // Kayıt ve kaydırmalı yakalama sürerken overlay araç çubuğu dışında geçirgen;
            // kullanıcı alttaki uygulamaya tıklayınca CopyBoard etkinliğini kaybediyor.
            // Kapalıyken AppKit, etkin olmayan pencereye ilk tıkı pencereyi etkinleştirmeye
            // harcıyor ve sayfaya iletmiyordu: kullanıcı "Durdur'a iki kez basınca duruyor"
            // diyordu (`--qa-capture=recstop`).
            accept_first_mouse: true,
            ..Default::default()
        },
    )
}

#[cfg(not(target_os = "windows"))]
pub fn create(
    app: &tauri::AppHandle,
    mode: &str,
    index: usize,
    monitor: &MonitorInfo,
) -> Result<tauri::WebviewWindow, String> {
    let label = label_for(index);

    // ── BAYAT İSABET ALANI KAYDINI SİL ───────────────────────────────────────
    //
    // İsabet alanları PENCERE ETİKETİNE göre kaydediliyor ve overlay'ler hep aynı
    // etiketi kullanıyor (`capture-0`, `capture-1`). Kaydedici durdurulunca bilerek
    // `setHitAreas([])` bildiriyor — "her yeri geçirgen yap", kullanıcı alttaki
    // uygulamayla çalışabilsin diye. O kayıt oturum kapanınca ORTADA KALIYOR.
    //
    // Sonuç: bir sonraki ekran görüntüsü ya da OCR overlay'i aynı etiketle açılıyor,
    // `snipper.js` ve `ocr.js` isabet alanı HİÇ bildirmediği için bayat kayıt
    // yürürlükte kalıyor ve yoklayıcı pencereyi tıklama geçirgen yapıyor. Kullanıcı
    // karartmayı ve çerçeveyi görüyor ama fare hiçbir şey yapmıyor; tıklama da
    // hareket de altındaki uygulamaya geçiyor. Kullanıcının bildirdiği "bir kere
    // tıklamadan alan seçemiyorum" ve "büyüteç fareyi takip etmiyor" bu.
    //
    // Yoklayıcı pencere yok olduğunda kaydı kendisi siliyor, ama imleç kıpırdamazsa
    // tam denetimi 300 ms'ye kadar atlıyor — kapanış ile yeni oturum arası o
    // pencereye sığdığında kayıt yeni pencereye miras kalıyor. Yarış buradan.
    // Yeni overlay kurulurken silmek yarışı tamamen kapatıyor.
    crate::windows::hit_test::clear(app, &label);
    // Etiketler `&'static str` isteyen bir alanda tutuluyor; overlay sayısı monitör
    // sayısıyla sınırlı ve oturum boyunca yeniden kullanılıyor.
    let leaked: &'static str = Box::leak(label.clone().into_boxed_str());

    let window = build_window(app, leaked, url_for(mode), monitor, is_content_protected(mode))?;

    // Monitörün TAM alanına yerleştir (çalışma alanı değil) — hedef monitörün KENDİ
    // ölçeğiyle, fiziksel piksel cinsinden (karışık DPI, bkz. geom::physical_rect).
    if let Err(e) = crate::geom::place_on_monitor(&window, monitor) {
        log::warn!("{leaked}: overlay konumlandırılamadı: {e}");
    }
    crate::capture::remember_overlay(app, &label, monitor);
    Ok(window)
}
