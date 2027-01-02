import { initState, setupEventListeners, updateHistoryState, resetSearchState, applyShortcutEnabled, showVideo } from './modules/events.js';
import { renderHistory } from './modules/history-renderer.js';
import { initGallery } from './modules/gallery.js';
import { initVideos } from './modules/videos.js';
import { initTooltips } from './modules/tooltip.js';
import { initKeyboard } from './modules/keyboard.js';
import { initColorPicker } from './modules/color-picker.js';
import { elements } from './modules/dom.js';
import { keycapFor, applyLayoutMap } from './modules/accelerator.js';
// Bölüm başlığı özetleri: değerler kontrollere yazıldıktan SONRA kuruluyor.
import { initSummaries } from './modules/settings-ui.js';

// Ses giriş aygıtlarını doldurur. Liste her yüklemede tazeleniyor: kulaklık takılıp
// çıkarıldığında aygıtlar gelip gidiyor ve kalıcı bir liste yanıltıcı olurdu.
async function fillMicDevices(selected) {
    const sel = elements.micDeviceSelect;
    if (!sel || !window.api.listAudioInputs) return;
    const devices = await window.api.listAudioInputs();
    // "Sistem varsayılanı" KALICI ve ilk sırada: seçilirse kimlik saklanmıyor,
    // böylece seçim kulaklığı kendiliğinden takip ediyor.
    sel.innerHTML = '';
    const def = document.createElement('option');
    def.value = '';
    const current = devices.find((d) => d.is_default);
    def.textContent = current ? `Sistem varsayılanı (${current.name})` : 'Sistem varsayılanı';
    sel.appendChild(def);
    for (const d of devices) {
        const o = document.createElement('option');
        o.value = d.id;
        o.textContent = d.name;
        sel.appendChild(o);
    }
    // Kayıtlı aygıt artık takılı değilse varsayılana düşülüyor — boş bir seçim
    // göstermek yerine gerçekte ne kullanılacağını göstermek doğru.
    sel.value = devices.some((d) => d.id === selected) ? selected : '';
}

(async () => {
    // 1. Load Initial Data
    const history = await window.api.getHistory();
    const settings = await window.api.getSettings();

    // 2. Initialize State
    initState(history);

    // 3. UI Setup from Settings
    elements.maxItemsInput.value = settings.maxItems;
    elements.quickPasteCountInput.value = settings.quickPasteCount;
    if (settings.appVersion && elements.aboutVersion) {
        elements.aboutVersion.textContent = `CopyBoard v${settings.appVersion}`;
    }
    elements.themeSelect.value = (window.api.theme && window.api.theme.mode) || 'dark';
    elements.languageSelect.value = (window.api.i18n && window.api.i18n.lang) || 'tr';
    elements.autostartCheck.checked = settings.autoStart;
    // Windows'a özgü; macOS ve Electron bu ayarı bildirmiyor. Gizlemek yetmezdi: ayar
    // araması her satırın `hidden`ını kendisi yazıyor.
    if (settings.showTaskbarIcon == null) elements.taskbarRow.remove();
    else elements.taskbarCheck.checked = settings.showTaskbarIcon;
    if (settings.printScreenKey == null) elements.printScreenRow.remove();
    else elements.printScreenSelect.value = settings.printScreenKey;
    elements.incognitoCheck.checked = settings.clipboardPaused || false;
    elements.widgetCheck.checked = settings.showWidget;
    elements.widgetTransparentCheck.checked = settings.widgetTransparent;
    // Chosen in-window rather than through the OS colour panel — see modules/color-picker.js.
    initColorPicker(settings.widgetColor || '#8957e5', (hex) => window.api.setWidgetColor(hex));
    elements.widgetOpacityInput.value = settings.widgetOpacity !== undefined ? settings.widgetOpacity : 100;
    elements.widgetScaleInput.value = settings.widgetScale !== undefined ? settings.widgetScale : 100;

    // Formatting Helpers for Shortcuts
    const isMac = navigator.platform.toUpperCase().indexOf('MAC') >= 0;
    // Bindings on keys Electron can't name are stored as their physical code
    // (…+IntlBackslash). Ask the OS what this keyboard actually prints on those, so the
    // field reads Cmd + " rather than Cmd + IntlBackslash.
    try { applyLayoutMap(await navigator.keyboard.getLayoutMap()); } catch (e) { /* fallbacks */ }
    function format(s) {
        return s ? s.split('+').map(k => {
            if (k === 'CommandOrControl') return isMac ? 'Cmd' : 'Ctrl';
            if (k === 'Control') return 'Ctrl';
            if (k === 'Option') return 'Option';
            return keycapFor(k);
        }).join(' + ') : '';
    }

    elements.shortcutInput.value = format(settings.globalShortcut);
    elements.imageShortcutInput.value = format(settings.globalShortcutImage);
    elements.ocrShortcutInput.value = format(settings.globalShortcutOcr);
    elements.colorShortcutInput.value = format(settings.globalShortcutColor);
    elements.scrollShortcutInput.value = format(settings.globalShortcutScroll);
    elements.videoShortcutInput.value = format(settings.globalShortcutVideo);
    elements.pasteShortcutInput.value = format(settings.globalShortcutPaste);
    elements.fullShortcutInput.value = format(settings.globalShortcutFull);
    if (settings.videoQuality) elements.videoQualitySelect.value = settings.videoQuality;
    fillMicDevices(settings.audioMicDevice || '');
    // Özetler kontrollerin değerinden okunuyor; ayarlar YAZILDIKTAN sonra kurulmalı.
    initSummaries();

    const enabled = settings.shortcutsEnabled || {};
    Object.keys(elements.shortcutToggles).forEach(k => applyShortcutEnabled(k, enabled[k] !== false));

    // The status bar spells out the delete shortcut, and its modifier differs per platform.
    document.querySelectorAll('.kbd-mod').forEach(el => { el.textContent = isMac ? '⌘' : 'Ctrl'; });

    // 4. Setup Listeners. Keyboard first: it picks up its selection from the
    // 'list:rendered' event, so subscribing after the first render would leave the list
    // with no cursor until something re-rendered it.
    initKeyboard();
    setupEventListeners();
    initGallery();
    initVideos();
    initTooltips(); // native title tooltips are invisible in an always-on-top window

    // 5. Render Initial History
    renderHistory(history.history || [], history.favorites || [], 'all');
})();

// IPC Event Listeners
window.api.onUpdateHistory((history) => {
    updateHistoryState(history);
});

// Yeni bir kayıt yapıldığında liste kendiliğinden tazelensin — kullanıcı paneli
// kapatıp açmak zorunda kalmasın.
if (window.api.onUpdateVideos) {
    window.api.onUpdateVideos((list) => {
        import('./modules/videos.js').then((m) => m.setVideos(list));
    });
}

if (window.api.onShowVideo) window.api.onShowVideo(showVideo);

// Düğme görev çubuğundan da kapatılabiliyor (sağ tık → Pencereyi kapat); anahtar ona uysun.
if (window.api.onTaskbarIconRemoved) {
    window.api.onTaskbarIconRemoved(() => { elements.taskbarCheck.checked = false; });
}

window.api.onResetView(() => {
    import('./modules/modals.js').then(({ resetView }) => {
        resetView();
        resetSearchState();
    });
});
