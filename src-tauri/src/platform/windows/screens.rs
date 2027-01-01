//! Takılı ekranlar, doğrudan Win32'den ve fiziksel pikselle.
//!
//! Tauri'nin `available_monitors`ı ana thread'in dışından çağrılınca ona ileti atıp cevabını
//! bekliyor. Buradakiler her thread'den ve beklemeden çalışıyor: ekran değişimini saniyede bir
//! yoklamak ve sürüklerken her karede sormak ucuz.

use windows::core::{BOOL, PCWSTR};
use windows::Win32::Foundation::{LPARAM, RECT};
use windows::Win32::Graphics::Gdi::{
    EnumDisplayDevicesW, EnumDisplayMonitors, GetMonitorInfoW, DISPLAY_DEVICEW, HDC, HMONITOR,
    MONITORINFO, MONITORINFOEXW,
};
use windows::Win32::UI::HiDpi::{GetDpiForMonitor, MDT_EFFECTIVE_DPI};
use windows::Win32::UI::WindowsAndMessaging::{
    EDD_GET_DEVICE_INTERFACE_NAME, USER_DEFAULT_SCREEN_DPI,
};

use crate::windows::widget_place::{Area, Screen};

pub fn all() -> Vec<Screen> {
    unsafe extern "system" fn each(m: HMONITOR, _: HDC, _: *mut RECT, out: LPARAM) -> BOOL {
        // SAFETY: `out`, aşağıdaki çağrı sürerken yaşayan vektör.
        unsafe { &mut *(out.0 as *mut Vec<HMONITOR>) }.push(m);
        BOOL(1)
    }
    let mut found: Vec<HMONITOR> = Vec::new();
    // SAFETY: geri çağrı yalnız `found`a yazıyor ve çağrı dönmeden bitiyor.
    let _ = unsafe {
        EnumDisplayMonitors(None, None, Some(each), LPARAM(&mut found as *mut _ as isize))
    };
    found.into_iter().filter_map(read).collect()
}

fn read(m: HMONITOR) -> Option<Screen> {
    let mut info = MONITORINFOEXW::default();
    info.monitorInfo.cbSize = std::mem::size_of::<MONITORINFOEXW>() as u32;
    let (mut dpi, mut dpi_y) = (USER_DEFAULT_SCREEN_DPI, USER_DEFAULT_SCREEN_DPI);
    // SAFETY: saf sorgular; ekran bu arada çıkmış olabilir, o zaman başarısız dönüyorlar.
    unsafe {
        if !GetMonitorInfoW(m, &mut info as *mut _ as *mut MONITORINFO).as_bool() {
            return None;
        }
        let _ = GetDpiForMonitor(m, MDT_EFFECTIVE_DPI, &mut dpi, &mut dpi_y);
    }
    let area = |r: RECT| Area {
        x: r.left as f64,
        y: r.top as f64,
        w: (r.right - r.left) as f64,
        h: (r.bottom - r.top) as f64,
    };
    Some(Screen {
        area: area(info.monitorInfo.rcMonitor),
        work: area(info.monitorInfo.rcWork),
        unit: dpi as f64 / USER_DEFAULT_SCREEN_DPI as f64,
        name: Some(text(&info.szDevice)),
        key: None,
    })
}

/// [`all`] + ekranların kimliği. Kimlik ayrı bir sorgu; yoklama onsuz çalışıyor.
pub fn identified() -> Vec<Screen> {
    let mut screens = all();
    for s in &mut screens {
        s.key = s.name.as_deref().and_then(id_of);
    }
    screens
}

fn id_of(name: &str) -> Option<String> {
    let name: Vec<u16> = name.encode_utf16().chain([0]).collect();
    let mut d = DISPLAY_DEVICEW {
        cb: std::mem::size_of::<DISPLAY_DEVICEW>() as u32,
        ..Default::default()
    };
    // SAFETY: `name` sıfırla bitiyor, `d`nin boyu içinde yazılı.
    let ok = unsafe {
        EnumDisplayDevicesW(PCWSTR(name.as_ptr()), 0, &mut d, EDD_GET_DEVICE_INTERFACE_NAME)
    };
    let id = text(&d.DeviceID);
    (ok.as_bool() && !id.is_empty()).then_some(id)
}

fn text(wide: &[u16]) -> String {
    String::from_utf16_lossy(&wide[..wide.iter().position(|&c| c == 0).unwrap_or(wide.len())])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn takili_ekranlar_okunuyor() {
        // Ekransız bir makinede liste boş olabilir; doluysa sayılar anlamlı olmalı.
        for s in identified() {
            assert!(s.area.w > 0.0 && s.area.h > 0.0, "{s:?}");
            assert!(s.work.w <= s.area.w && s.work.h <= s.area.h, "{s:?}");
            assert!((1.0..=5.0).contains(&s.unit), "{s:?}");
            assert!(s.name.as_deref().is_some_and(|n| n.starts_with(r"\\.\")), "{s:?}");
        }
    }
}
