import { elements } from './dom.js';
import * as videos from './videos.js';
import { hideModal, confirmAction, settleConfirm, resetView } from './modals.js';
import { renderHistory } from './history-renderer.js';
import { resetSelection } from './keyboard.js';
import { initSettingsUI, onSettingsShown, syncWidgetSection, revealWidgetSection } from './settings-ui.js';
import { isColorPopoverOpen, closeColorPopover } from './color-picker.js';
import {
    openNoteModal,
    closeNoteModal,
    showNoteEditMode,
    showNoteViewMode,
    getCurrentNoteItemId
} from './notes.js';
import { acceleratorFromEvent } from './accelerator.js';

// Runtime strings go through the shared dictionary; static markup is handled by
// shared/i18n.js at load. Guarded so the module still parses under Node (tests).
const t = (s, v) => (typeof window !== 'undefined' && window.CopyBoardI18n ? window.CopyBoardI18n.t(s, v) : s);

let state = {
    history: [],
    favorites: [],
    activeTab: 'all',
    searchQuery: ''
};

// When the window is hidden we defer the (expensive) full list re-render and flush it
// once on visibilitychange. State above is always kept current.
let pendingRender = false;

// Registered at module load (before the async startup IIFE's awaits) so a render deferred
// during startup is never missed when the window is first shown.
document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && pendingRender) {
        pendingRender = false;
        render();
    }
});

function render() {
    renderHistory(state.history, state.favorites, state.activeTab, state.searchQuery);
}

export function initState(data) {
    state.history = data.history || [];
    state.favorites = data.favorites || [];
}

export function updateHistoryState(data) {
    if (data && typeof data === 'object' && 'history' in data) {
        state.history = data.history || [];
        state.favorites = data.favorites || [];
    } else {
        state.history = Array.isArray(data) ? data : []; // fallback if old format received
    }
    if (document.visibilityState === 'hidden') {
        pendingRender = true;
        return;
    }
    render();
}

// Grey out (and lock) a shortcut input when its switch is off.
export function applyShortcutEnabled(key, enabled) {
    const input = elements.shortcutInputsByKey[key];
    if (input) input.classList.toggle('disabled', !enabled);
    const toggle = elements.shortcutToggles[key];
    if (toggle) toggle.checked = !!enabled;
}

// ── Views ────────────────────────────────────────────────────────────────────────
const VIEW_TITLES = { gallery: 'Ekran Görüntüleri', videos: 'Videolar', settings: 'Ayarlar' };

function showView(view) {
    elements.app.dataset.view = view;
    if (view !== 'history') {
        elements.viewTitle.textContent = t(VIEW_TITLES[view] || '');
    }
    if (view === 'settings') onSettingsShown();
    // Liste her açılışta tazeleniyor: video kaydı bu pencere kapalıyken yapılmış
    // olabilir ve dosyalar kullanıcının klasöründe, Finder'dan silinmiş olabilir.
    if (view === 'videos') videos.refresh();
    if (view === 'history') focusSearch();
}

// The "video saved" notification was clicked: that recording, selected.
export function showVideo(id) {
    resetView(); // an open dialog would sit on top of the section
    videos.select(id);
    showView('videos');
}

export function currentView() {
    return elements.app.dataset.view;
}

function focusSearch() {
    // Defer past the click/keystroke that got us here, or the field takes the focus and
    // then immediately loses it again to the element that was activated.
    requestAnimationFrame(() => {
        // The window can regain focus while a sub-view is open, and the search box is
        // inside the history view — focusing a display:none element silently does nothing
        // and would just steal focus from whatever the user was actually using.
        if (currentView() !== 'history') return;
        elements.searchInput.focus();
        elements.searchInput.select();
    });
}

// ── Search ───────────────────────────────────────────────────────────────────────
// A keystroke rebuilds every row, and maxItems goes up to 500. At typing speed that is
// several full rebuilds per second for a result the user hasn't finished asking for.
const SEARCH_DEBOUNCE_MS = 90;
let searchTimer = null;

function onSearchInput(value) {
    elements.searchClear.hidden = !value;
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
        state.searchQuery = value.trim();
        // A new result set is a new list; keeping the old cursor would leave it pointing
        // at whatever happens to be in that position now.
        resetSelection();
        render();
    }, SEARCH_DEBOUNCE_MS);
}

function clearSearch() {
    elements.searchInput.value = '';
    elements.searchClear.hidden = true;
    clearTimeout(searchTimer);
    state.searchQuery = '';
    resetSelection();
    render();
}

function setTab(tab) {
    if (state.activeTab === tab) return;
    state.activeTab = tab;
    elements.tabBtns.forEach(b => {
        const on = b.dataset.tab === tab;
        b.classList.toggle('active', on);
        b.setAttribute('aria-selected', String(on));
    });
    resetSelection();
    render();
}

export function setupEventListeners() {
    // Tabs. The old handler waited 150ms mid-fade before it rendered, so every switch
    // felt like a load; the list is rebuilt in single-digit milliseconds.
    elements.tabBtns.forEach(btn => {
        btn.addEventListener('click', () => setTab(btn.dataset.tab));
    });

    elements.searchInput.addEventListener('input', (e) => onSearchInput(e.target.value));
    elements.searchClear.addEventListener('click', () => {
        clearSearch();
        elements.searchInput.focus();
    });

    // Window controls
    elements.minimizeBtn.addEventListener('click', () => window.api.closeWindow());
    // Showing the window puts the caret in the search box: this window is summoned by a
    // shortcut, so the hands are already on the keyboard. (It used to blur instead.)
    window.addEventListener('focus', focusSearch);

    // Navigation
    elements.galleryBtn.addEventListener('click', () => showView('gallery'));
    if (elements.videosBtn) elements.videosBtn.addEventListener('click', () => showView('videos'));
    elements.settingsBtn.addEventListener('click', () => showView('settings'));
    elements.backBtn.addEventListener('click', () => showView('history'));

    initSettingsUI();

    // ── Note modal ───────────────────────────────────────────────────────────────
    elements.closeNoteBtn.addEventListener('click', closeNoteModal);
    elements.editNoteBtn.addEventListener('click', () => showNoteEditMode(elements.noteInput.value));

    // Copies the note itself, not the item it is attached to, and the window stays put
    // (see the 'copy-text' handler) — so the button confirms in place with the same 800ms
    // check swap the row copy button uses. The copy glyph is read back off the markup
    // rather than duplicated here, so the two can never drift apart.
    const noteCopyIcon = elements.copyNoteBtn.innerHTML;
    const noteCheckIcon = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>';
    let noteCopyTimer = null;
    elements.copyNoteBtn.addEventListener('click', () => {
        const text = elements.noteViewContent.textContent;
        if (!text) return;
        window.api.copyText(text);
        elements.copyNoteBtn.innerHTML = noteCheckIcon;
        elements.copyNoteBtn.classList.add('copied');
        clearTimeout(noteCopyTimer);
        noteCopyTimer = setTimeout(() => {
            elements.copyNoteBtn.innerHTML = noteCopyIcon;
            elements.copyNoteBtn.classList.remove('copied');
        }, 800);
    });

    elements.cancelNoteBtn.addEventListener('click', () => {
        // Notes are opened from the favorites tab, so look there first; fall back to history.
        const id = getCurrentNoteItemId();
        const item = state.favorites.find(i => i.id === id) || state.history.find(i => i.id === id);
        if (item && item.note) showNoteViewMode(item.note);
        else closeNoteModal();
    });

    elements.saveNoteBtn.addEventListener('click', () => {
        const id = getCurrentNoteItemId();
        if (!id) return;
        window.api.setItemNote(id, elements.noteInput.value.trim());
        closeNoteModal();
    });

    // ── Settings ─────────────────────────────────────────────────────────────────
    elements.updateBtn.addEventListener('click', () => {
        elements.updateBtn.classList.add('spinning');
        window.api.checkForUpdates();
        setTimeout(() => elements.updateBtn.classList.remove('spinning'), 3000);
    });

    // Main reloads every window (and rebuilds the tray) for language — each surface paints
    // its own strings at load, so there is no live re-render path to keep correct. Theme is
    // different: the stylesheets are token-driven, so main just tells every window to flip
    // data-theme — instant, and safe mid-capture.
    elements.themeSelect.addEventListener('change', (e) => window.api.setTheme(e.target.value));
    elements.languageSelect.addEventListener('change', (e) => window.api.setLanguage(e.target.value));
    elements.autostartCheck.addEventListener('change', (e) => window.api.setAutoStart(e.target.checked));
    elements.taskbarCheck.addEventListener('change', (e) => window.api.setShowTaskbarIcon(e.target.checked));
    elements.incognitoCheck.addEventListener('change', (e) => window.api.setClipboardPaused(e.target.checked));
    elements.videoQualitySelect.addEventListener('change', (e) => window.api.setVideoQuality(e.target.value));
    if (elements.micDeviceSelect) {
        elements.micDeviceSelect.addEventListener('change', (e) => window.api.setAudioMicDevice(e.target.value));
    }

    elements.widgetCheck.addEventListener('change', (e) => {
        window.api.setShowWidget(e.target.checked);
        revealWidgetSection(e.target.checked);
    });
    elements.widgetTransparentCheck.addEventListener('change', (e) => window.api.setWidgetTransparent(e.target.checked));
    elements.widgetOpacityInput.addEventListener('input', (e) => window.api.setWidgetOpacity(e.target.value));
    elements.widgetScaleInput.addEventListener('input', (e) => window.api.setWidgetScale(e.target.value));
    syncWidgetSection();

    elements.maxItemsInput.addEventListener('change', (e) => {
        const value = parseInt(e.target.value, 10);
        if (value > 0) window.api.setMaxItems(value);
    });
    elements.quickPasteCountInput.addEventListener('change', (e) => {
        const value = parseInt(e.target.value, 10);
        if (value > 0) window.api.setQuickPasteCount(value);
    });

    setupShortcutInput(elements.shortcutInput, (s) => window.api.setShortcut(s));
    setupShortcutInput(elements.imageShortcutInput, (s) => window.api.setImageShortcut(s));
    setupShortcutInput(elements.ocrShortcutInput, (s) => window.api.setOcrShortcut(s));
    setupShortcutInput(elements.colorShortcutInput, (s) => window.api.setColorShortcut(s));
    setupShortcutInput(elements.scrollShortcutInput, (s) => window.api.setScrollShortcut(s));
    setupShortcutInput(elements.videoShortcutInput, (s) => window.api.setVideoShortcut(s));
    setupShortcutInput(elements.pasteShortcutInput, (s) => window.api.setPasteShortcut(s));
    setupShortcutInput(elements.fullShortcutInput, (s) => window.api.setFullShortcut(s));
    setupPrintScreen();

    // Per-shortcut on/off. The binding itself is kept when switched off (the main process
    // just drops the OS registration), so the input keeps showing it — greyed out.
    Object.entries(elements.shortcutToggles).forEach(([key, toggle]) => {
        if (!toggle) return;
        toggle.addEventListener('change', (e) => {
            window.api.setShortcutEnabled(key, e.target.checked);
            applyShortcutEnabled(key, e.target.checked);
        });
    });

    // The shared confirm dialog: both buttons answer the pending confirmAction().
    elements.confirmCancel.addEventListener('click', () => settleConfirm(false));
    elements.confirmOk.addEventListener('click', () => settleConfirm(true));

    elements.clearBtn.addEventListener('click', async () => {
        const ok = await confirmAction({
            title: t('Geçmişi temizle'),
            text: t('Tüm geçmiş silinecek. Favorileriniz etkilenmez.'),
            confirmLabel: t('Sil')
        });
        if (ok) window.api.clearHistory();
    });

    // ── Global keys ──────────────────────────────────────────────────────────────
    // Escape unwinds one layer at a time instead of always dismissing the window: a modal,
    // then a sub-view, then the search text, and only then the window itself. List
    // navigation lives in keyboard.js.
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
            const openModal = document.querySelector('.modal-overlay:not(.hidden)');
            // The colour popover is the innermost layer, so it unwinds first.
            if (isColorPopoverOpen()) closeColorPopover();
            else if (openModal === elements.noteModal) closeNoteModal();
            // Not hideModal(): the confirm dialog has someone awaiting an answer, and
            // hiding it without one would leave that promise pending for good.
            else if (openModal === elements.confirmModal) settleConfirm(false);
            else if (openModal) hideModal(openModal);
            else if (currentView() !== 'history') showView('history');
            else if (elements.searchInput.value) clearSearch();
            else window.api.closeWindow();
            return;
        }

        // Video paneli kendi klavyesini yönetiyor (gezinme, oynat, klasörde göster,
        // sil). Escape yukarıda ele alındı, o yüzden buraya gelen her şey panelin.
        if (currentView() === 'videos' && videos.handleKey(e)) {
            e.preventDefault();
            return;
        }

        const mod = e.metaKey || e.ctrlKey;
        if (mod && e.key === ',') {
            e.preventDefault();
            showView(currentView() === 'settings' ? 'history' : 'settings');
            return;
        }
        if (mod && (e.key === '1' || e.key === '2')) {
            e.preventDefault();
            showView('history');
            setTab(e.key === '1' ? 'all' : 'favorites');
            return;
        }
        if (mod && (e.key === 'f' || e.key === 'F')) {
            e.preventDefault();
            showView('history');
            focusSearch();
            return;
        }

        const isMac = navigator.platform.toUpperCase().includes('MAC');
        if (e.altKey && (isMac ? e.code === 'KeyU' : e.key.toLowerCase() === 'u')) {
            window.api.checkForUpdates();
        }
    });
}

// Print Screen is Windows' own screenshot key, so handing it to one of our tools is asked
// about first. Moving it between our tools, or giving it back, is not.
function setupPrintScreen() {
    const select = elements.printScreenSelect;
    if (!select.isConnected) return; // not Windows
    let current = select.value;

    // The page never sees this key go down, so a box waiting for a shortcut borrows it from
    // whoever has it. So does the question: with the key still held down Windows' own tool would
    // open over it, and this window closes when it loses the focus.
    const boxes = Object.values(elements.shortcutInputsByKey);
    let asking = false;
    let turn = Promise.resolve(); // moving between two boxes gives back and borrows at once
    const borrow = (on) => { turn = turn.then(() => window.api.borrowPrintScreen(on)); };
    const ask = async (question) => {
        if (!boxes.includes(document.activeElement)) borrow(true);
        asking = true;
        const agreed = await confirmAction(question);
        asking = false;
        if (!agreed) borrow(false);
        return agreed;
    };

    const assign = async (action) => {
        const agreed = current !== 'off' || action === 'off' || await ask({
            title: t("Print Screen tuşu CopyBoard'a geçsin mi?"),
            text: t("Bu tuşu şu an Windows kullanıyor: basınca Ekran Alıntısı aracı açılıyor. Onaylarsanız artık o değil CopyBoard çalışacak, ekran görüntüsünü onunla alacaksınız. Tuşu istediğiniz an buradan Windows'a geri verebilirsiniz."),
            confirmLabel: t("CopyBoard'a ver"),
            tone: 'primary'
        });
        if (agreed) current = await window.api.setPrintScreen(action);
        select.value = current;
        if (agreed) select.focus(); // the key may have been asked for from a box further up
    };
    select.addEventListener('change', () => assign(select.value));

    // Pressing the key in a tool's shortcut box asks for the same thing.
    const tools = new Map([[elements.imageShortcutInput, 'draw'], [elements.fullShortcutInput, 'full']]);
    for (const box of boxes) {
        box.addEventListener('focus', () => borrow(true));
        box.addEventListener('blur', () => { if (!asking) borrow(false); });
    }
    window.api.onPrintScreen(() => {
        const box = document.activeElement;
        if (tools.has(box)) assign(tools.get(box));
        // The other tools don't take it: their boxes refuse it like any key they can't use.
        else if (boxes.includes(box)) box.dispatchEvent(new KeyboardEvent('keydown', { code: 'PrintScreen' }));
    });
}

function setupShortcutInput(element, callback) {
    const isMac = navigator.platform.toUpperCase().indexOf('MAC') >= 0;

    // Briefly show a hint in the input, then restore the current binding. Reading the
    // binding back off the element only works while no hint is up — two rejections in a
    // row would otherwise capture the first hint as the "binding" and leave the field
    // stuck on an error message.
    let hintTimer = null;
    let lastBinding = element.value;
    const flashHint = (msg) => {
        if (!hintTimer) lastBinding = element.value;
        element.value = msg;
        clearTimeout(hintTimer);
        hintTimer = setTimeout(() => { element.value = lastBinding; hintTimer = null; }, 1400);
    };

    element.addEventListener('keydown', (e) => {
        e.preventDefault();
        e.stopPropagation(); // recording a binding must not also trigger the global keys above

        const result = acceleratorFromEvent(e, isMac);
        if (result.ignore) return;
        if (result.error) { flashHint(result.error); return; }

        clearTimeout(hintTimer); // a pending restore would wipe the binding just accepted
        hintTimer = null;
        element.value = lastBinding = result.display;
        callback(result.accelerator);
    });
}

// The window was just re-shown: back to a clean "Tümü", no filter, cursor at the top.
// Written out rather than composed from clearSearch()+setTab(), which would render twice.
export function resetSearchState() {
    clearTimeout(searchTimer);
    elements.searchInput.value = '';
    elements.searchClear.hidden = true;
    state.searchQuery = '';
    state.activeTab = 'all';
    elements.tabBtns.forEach(b => {
        const on = b.dataset.tab === 'all';
        b.classList.toggle('active', on);
        b.setAttribute('aria-selected', String(on));
    });
    resetSelection();
    render();
}
