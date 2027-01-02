//! Kısayol komutları.
//!
//! Yedi ayrı kanal yerine tek bir komut da olabilirdi, ama `preload.js`'in yüzeyi
//! birebir korunuyor (`setShortcut`, `setImageShortcut`, …) — `api-tauri.js` bunları
//! tek bir komuta indiriyor.

use crate::state::ShortcutKey;

#[tauri::command]
pub async fn set_shortcut(app: tauri::AppHandle, key: String, accelerator: String) {
    let Some(k) = ShortcutKey::from_name(&key) else {
        log::warn!("bilinmeyen kısayol anahtarı: {key}");
        return;
    };
    crate::shortcuts::update(&app, k, &accelerator);
}

#[tauri::command]
pub async fn set_shortcut_enabled(app: tauri::AppHandle, key: String, enabled: bool) {
    let Some(k) = ShortcutKey::from_name(&key) else {
        log::warn!("bilinmeyen kısayol anahtarı: {key}");
        return;
    };
    crate::shortcuts::set_enabled(&app, k, enabled);
}

/// `action`: `off` | `draw` | `full`. Dönen değer aynı biçimde: tuşun artık yaptığı.
#[tauri::command]
pub async fn set_print_screen(app: tauri::AppHandle, action: String) -> &'static str {
    let tool = ShortcutKey::from_name(&action)
        .filter(|k| matches!(k, ShortcutKey::Draw | ShortcutKey::Full));
    crate::shortcuts::set_print_screen(&app, tool).map_or("off", ShortcutKey::as_str)
}

#[tauri::command]
pub async fn borrow_print_screen(app: tauri::AppHandle, borrow: bool) {
    crate::shortcuts::borrow_print_screen(&app, borrow);
}
