const t = (s, v) => (typeof window !== 'undefined' && window.CopyBoardI18n ? window.CopyBoardI18n.t(s, v) : s);
const mainBtn = document.getElementById('widget-main');
const menu = document.getElementById('widget-menu');
const btnSnippet = document.getElementById('btn-snippet');
const btnScreenshot = document.getElementById('btn-screenshot');
const btnOcr = document.getElementById('btn-ocr');
const btnVideo = document.getElementById('btn-video');
const btnScroll = document.getElementById('btn-scroll');
const btnOpenMain = document.getElementById('btn-open-main');
const anchor = document.getElementById('anchor');
const stage = document.getElementById('stage');
const historyPanel = document.getElementById('history-panel');
const historyItemsContainer = document.getElementById('history-items');
const undoBar = document.getElementById('undo-bar');
const btnUndo = document.getElementById('btn-undo');
const tabHistory = document.getElementById('tab-history');
const tabFavorites = document.getElementById('tab-favorites');

const widgetSearch = document.getElementById('widget-search');

// Monochrome SVGs for the history-row actions (matches the main-window icon set) and the
// list search predicate — both come from the shared classic script loaded before this one
// (see ../shared/render-utils.js and the <script> tag in widget.html). The widget's row
// actions use exactly the 4 shared icons, so ICONS is that shared set verbatim.
const { ICONS, matchesSearch, fold } = window.CopyBoardShared;
const G = window.WidgetGeometry;

// DISPLAY-only caps: rows and the hover tooltip clip what goes into the DOM — a copied
// item can be hundreds of KB. Copy/search always use the full in-memory item.content.
// Rows are single-line ellipsized, so ~300 chars covers any width.
const PREVIEW_CHARS = 220;
const TOOLTIP_CHARS = 500;
const TOOLTIP_DELAY_MS = 500;
// Shorter than the history-row delay: these are icon-only buttons, so the label is the
// only way to tell them apart and waiting half a second to find out is too slow.
const BTN_TOOLTIP_DELAY_MS = 300;

// Content classification, row-text clipping and time formatting are shared with the main
// window and the quick-paste picker (see ../shared/content-type.js) — three windows render
// rows of clipboard entries and they should not each have their own idea of what a URL
// looks like or how to write a timestamp.
const C = window.CopyBoardContent;

// The panel is 350px wide, so the row can't spell out a full date. It shows what the
// main window's day headings would otherwise have said: a clock time for today and
// yesterday, a weekday name this week, a date before that.
const formatMeta = (ts) => {
    if (!ts) return '';
    const d = new Date(ts);
    if (isNaN(d)) return '';
    const now = new Date();
    return C.shortTime(d, C.groupKey(d, now), now);
};

let isOpen = false;
let isHistoryOpen = false;
let isDragging = false;
let isPointerDown = false;
let collapseTimeout = null;
let historyTimeout = null;
let lastHistoryRequestId = 0;
let activeTab = 'history'; // 'history' | 'favorites'
let allHistoryItems = [];
let allFavoriteItems = [];
let favoritedContentsSet = new Set(); // rebuilt on data change, not per scroll frame
let searchQuery = '';
let currentOpacity = 1;
let lastDragEndTime = 0;
let scrollRaf = null;
let layout = { side: 'right', up: false }; // ana sürecin son bildirdiği düzen
let view = G.view(layout, window);         // onun bu sayfadaki karşılığı

// Opacity event listeners for main button
mainBtn.addEventListener('mouseenter', () => {
    mainBtn.style.opacity = '1';
});

mainBtn.addEventListener('mouseleave', () => {
    if (!isOpen && !isHistoryOpen && !isDragging) {
        mainBtn.style.opacity = currentOpacity.toString();
    }
});

// Only the visible round button is interactive: a click in the square corners around it
// belongs to the app underneath. A little slack, because the disc grows on hover.
function isOverMainButton(e) {
    const { gx, gy } = G.fromCenter(view, e);
    return Math.hypot(gx, gy) <= G.BUTTON_R * view.scale * 1.1;
}

// --- Tıklama geçirgenliği: karar Rust'ta, geometri burada -------------------
//
// Electron `setIgnoreMouseEvents(true, { forward: true })` sunuyordu — pencere
// tıklama-geçirgen oluyor AMA mousemove almaya devam ediyordu, ve widget bu iletilen
// hareketlerle imlecin bir düğmeye geldiğini görüp geçirgenliği kaldırıyordu.
//
// Tauri'de `forward` yok ve macOS'ta geçirgen bir pencere HİÇ mousemove almıyor.
// O modelle widget kalıcı olarak tıklanamaz kalıyordu.
//
// Yeni bölüşüm: burası yalnız YÜZEY GEOMETRİSİNİ bildiriyor (yuvarlak düğmeler +
// açık panel dikdörtgeni); imleci ana süreç yokluyor ve geçirgenliği o açıp kapatıyor.
// Kullanıcıya görünen davranış birebir aynı.

// Öğenin sahnedeki yeri. getBoundingClientRect değil: `zoom` altında ne döndürdüğü motora
// göre değişiyor, süren bir geçişin ara hâlini de veriyor.
function stageRect(el) {
    let x = 0, y = 0;
    for (let n = el; n && n !== stage; n = n.offsetParent) {
        x += n.offsetLeft + (n === el ? 0 : n.clientLeft);
        y += n.offsetTop + (n === el ? 0 : n.clientTop);
    }
    if (el.classList.contains('history-item')) y -= historyItemsContainer.scrollTop;
    return { x, y, w: el.offsetWidth, h: el.offsetHeight };
}

function collectHitAreas() {
    // Sürükleme/basılı tutma sırasında TÜM pencere yakalasın ki hareket kaybolmasın.
    if (isDragging || isPointerDown) return [{ kind: 'everything' }];
    // İçerik gizliyken (düzen geçişi) görünmeyen bir düğme tıklamayı yemesin.
    if (document.body.matches('.layout-pending, .relayout')) return [];

    const areas = [G.area(view, stageRect(mainBtn), true)];
    if (isHistoryOpen) areas.push(G.area(view, stageRect(historyPanel)));
    if (isOpen) {
        for (const b of menu.querySelectorAll('.menu-item')) areas.push(G.area(view, stageRect(b), true));
    }
    return areas;
}

// Tıklanabilir yüzeyi değiştiren her şey bunu çağırıyor; aynı karedekiler tek bildirim.
let reportPending = false;
function reportHitAreas() {
    if (reportPending) return;
    reportPending = true;
    requestAnimationFrame(() => {
        reportPending = false;
        window.api.setHitAreas(collectHitAreas(), { dpr: layout.dpr });
    });
}

// --- Tooltip ---
const tooltip = document.createElement('div');
tooltip.className = 'history-tooltip';
stage.appendChild(tooltip);
let tooltipTimeout = null;

function showTooltip(text, row) {
    clearTimeout(tooltipTimeout);
    const rect = stageRect(row);
    tooltip.textContent = text;
    tooltip.style.left = `${rect.x}px`;
    const above = rect.y - 10 - 190;
    if (above > 0) {
        tooltip.style.top = `${rect.y - 10}px`;
        tooltip.style.transform = 'translateY(-100%)';
    } else {
        tooltip.style.top = `${rect.y + rect.h + 10}px`;
        tooltip.style.transform = 'translateY(0)';
    }
    tooltip.classList.add('visible');
}

function hideTooltip() {
    clearTimeout(tooltipTimeout);
    tooltip.classList.remove('visible');
}

// --- Menu button tooltips ---
// The buttons carry aria-label rather than title on purpose: Chromium renders a native
// title tooltip in its own OS window at the normal window level, and this widget is
// pinned above that (screen-saver level), so the tooltip came up BEHIND the buttons.
// An in-page element lives inside the widget's own window and stays visible.
const btnTooltip = document.createElement('div');
btnTooltip.className = 'btn-tooltip';
stage.appendChild(btnTooltip);
let btnTooltipTimeout = null;

function positionBtnTooltip(btn) {
    const rect = stageRect(btn);
    const gap = 12, margin = 6;
    const w = btnTooltip.offsetWidth, h = btnTooltip.offsetHeight;

    // The button column hugs the widget's outer edge — there are only ~13px beyond it —
    // so the label points inward, and which way that is flips with the widget's side.
    const toRight = document.body.classList.contains('left-side');
    let left = toRight ? rect.x + rect.w + gap : rect.x - gap - w;
    left = Math.max(margin, Math.min(left, G.STAGE_W - w - margin));

    let top = rect.y + rect.h / 2 - h / 2;
    top = Math.max(margin, Math.min(top, G.STAGE_H - h - margin));

    btnTooltip.style.left = `${left}px`;
    btnTooltip.style.top = `${top}px`;
}

function showBtnTooltip(btn) {
    btnTooltip.textContent = btn.getAttribute('aria-label') || '';
    positionBtnTooltip(btn); // measurable while transparent, so it fades in already placed
    btnTooltip.classList.add('visible');
}

function hideBtnTooltip() {
    clearTimeout(btnTooltipTimeout);
    btnTooltip.classList.remove('visible');
}

document.querySelectorAll('.menu-item').forEach(btn => {
    btn.addEventListener('mouseenter', () => {
        clearTimeout(btnTooltipTimeout);
        btnTooltipTimeout = setTimeout(() => showBtnTooltip(btn), BTN_TOOLTIP_DELAY_MS);
    });
    btn.addEventListener('mouseleave', hideBtnTooltip);
    // The menu collapses on click; a lingering label would outlive the button.
    btn.addEventListener('click', hideBtnTooltip);
});

// --- Virtual Scroll ---
const ITEM_HEIGHT = G.ROW;
const BUFFER = 4;

function renderVirtualList(items, scrollTop) {
    const containerHeight = historyItemsContainer.clientHeight || 340;

    const visibleStart = Math.max(0, Math.floor(scrollTop / ITEM_HEIGHT) - BUFFER);
    const visibleEnd = Math.min(items.length, Math.ceil((scrollTop + containerHeight) / ITEM_HEIGHT) + BUFFER);
    const totalHeight = items.length * ITEM_HEIGHT;
    const offsetY = visibleStart * ITEM_HEIGHT;

    historyItemsContainer.innerHTML = '';

    if (offsetY > 0) {
        const spacer = document.createElement('div');
        spacer.style.height = `${offsetY}px`;
        historyItemsContainer.appendChild(spacer);
    }

    // Favorited-content lookup is rebuilt in renderHistory (on data change), not here
    const favoritedContents = favoritedContentsSet;

    for (let i = visibleStart; i < visibleEnd; i++) {
        const item = items[i];
        const isInFavoritesTab = activeTab === 'favorites';

        const div = document.createElement('div');
        div.className = 'history-item';

        // Leading glyph — or, for a colour, the colour itself. Same anatomy as the main
        // window's rows.
        const type = C.classify(item.content);
        const iconEl = document.createElement('span');
        iconEl.className = 'row-icon';
        const colour = type === 'color' ? C.cssColor(item.content) : null;
        if (colour) {
            const swatch = document.createElement('span');
            swatch.className = 'row-swatch';
            swatch.style.background = colour;
            iconEl.appendChild(swatch);
        } else {
            iconEl.innerHTML = C.iconFor(type);
        }
        div.appendChild(iconEl);

        const textEl = document.createElement('div');
        textEl.className = C.MONO_TYPES.has(type) ? 'history-item-text mono' : 'history-item-text';
        textEl.textContent = C.previewText(item.content, PREVIEW_CHARS);
        div.appendChild(textEl);

        // Trailing slot: the timestamp, replaced in place by the actions on hover.
        const trail = document.createElement('div');
        trail.className = 'row-trail';

        const metaEl = document.createElement('div');
        metaEl.className = 'history-item-meta';
        metaEl.textContent = formatMeta(item.timestamp);
        trail.appendChild(metaEl);

        // Row actions (favorite / copy / delete) — mirrors the main window's row
        const actions = document.createElement('div');
        actions.className = 'history-actions';

        const isFav = isInFavoritesTab || favoritedContents.has(item.content);
        const starBtn = document.createElement('button');
        starBtn.className = 'action-btn star-btn' + (isFav ? ' active' : '');
        starBtn.innerHTML = isFav ? ICONS.starFilled : ICONS.starOutline;
        starBtn.title = isInFavoritesTab ? t('Favorilerden Çıkar') : (isFav ? t('Zaten Favorilerde') : t('Favorilere Ekle'));
        starBtn.setAttribute('aria-label', starBtn.title);
        starBtn.onclick = (e) => {
            e.stopPropagation();
            hideTooltip();
            if (isInFavoritesTab) {
                window.api.removeFromFavorites(item.id);
                renderHistory(allHistoryItems, allFavoriteItems.filter(f => f.id !== item.id));
            } else if (!favoritedContents.has(item.content)) {
                // Add and let the main-process broadcast refresh the list with the REAL id.
                // (Previously inserted a fake '_local_'+Date.now() id that couldn't be removed
                // and desynced the widget from the store.)
                window.api.addToFavorites({ content: item.content, timestamp: item.timestamp });
            }
        };

        const copyBtn = document.createElement('button');
        copyBtn.className = 'action-btn';
        copyBtn.innerHTML = ICONS.copy;
        copyBtn.title = t('Kopyala');
        copyBtn.setAttribute('aria-label', t('Kopyala'));
        copyBtn.onclick = (e) => {
            e.stopPropagation();
            window.api.copyItem(item.content);
            closeAll();
        };

        actions.appendChild(starBtn);
        actions.appendChild(copyBtn);

        // Only the history tab gets a delete button. In favourites the star above it
        // already IS the removal control — the two were wired to the same call, so the
        // row carried the same action twice.
        if (!isInFavoritesTab) {
            const deleteBtn = document.createElement('button');
            deleteBtn.className = 'action-btn del';
            deleteBtn.innerHTML = ICONS.trash;
            deleteBtn.title = t('Sil');
            deleteBtn.setAttribute('aria-label', deleteBtn.title);
            deleteBtn.onclick = (e) => {
                e.stopPropagation();
                hideTooltip();
                window.api.deleteHistoryItem(item.id);
                offerUndo({ item, ...G.neighbours(allHistoryItems, item.id) });
                renderHistory(allHistoryItems.filter(h => h.id !== item.id), allFavoriteItems);
            };
            actions.appendChild(deleteBtn);
        }

        trail.appendChild(actions);
        div.appendChild(trail);

        div.addEventListener('click', () => {
            window.api.copyItem(item.content);
            closeAll();
        });

        div.addEventListener('mouseenter', () => {
            tooltipTimeout = setTimeout(() => {
                showTooltip(C.clip(item.content, TOOLTIP_CHARS), div);
            }, TOOLTIP_DELAY_MS);
        });
        div.addEventListener('mouseleave', () => {
            clearTimeout(tooltipTimeout);
            hideTooltip();
        });

        historyItemsContainer.appendChild(div);
    }

    const bottomHeight = totalHeight - offsetY - (visibleEnd - visibleStart) * ITEM_HEIGHT;
    if (bottomHeight > 0) {
        const spacer = document.createElement('div');
        spacer.style.height = `${bottomHeight}px`;
        historyItemsContainer.appendChild(spacer);
    }
}

let shownItems = []; // ekrandaki liste: sekmeye ve aramaya göre süzülmüş

// `fromTop`: yeni bir liste (açılış, sekme, arama). Yoksa aynı liste yenileniyor ve görünen
// satırlar yerinde kalıyor.
function renderHistory(history, favorites, fromTop = false) {
    allHistoryItems = history || [];
    allFavoriteItems = favorites || [];
    favoritedContentsSet = new Set(allFavoriteItems.map(f => f.content));

    let displayItems = activeTab === 'favorites' ? allFavoriteItems : allHistoryItems;

    // Apply Search Filter
    if (searchQuery) {
        // Folded, not lowercased: plain toLowerCase cannot match Turkish (see
        // CopyBoardShared.fold).
        const q = fold(searchQuery);
        displayItems = displayItems.filter(item => matchesSearch(item, q));
    }

    let top = fromTop ? 0 : G.keepScroll(shownItems, displayItems, historyItemsContainer.scrollTop);
    if (restoredId && displayItems.some(item => item.id === restoredId)) {
        top = G.showRow(displayItems, restoredId, top, historyItemsContainer.clientHeight - UNDO_BAR_H);
        restoredId = null;
    }
    shownItems = displayItems;
    hideTooltip();

    // Cancel any pending scroll render from a previous list
    if (scrollRaf) { cancelAnimationFrame(scrollRaf); scrollRaf = null; }

    if (displayItems.length === 0) {
        const msg = searchQuery ? t('Eşleşen sonuç bulunamadı') : (activeTab === 'favorites' ? t('Favori öğe yok') : t('Geçmiş boş'));
        // textContent, not an innerHTML string with an inline style: the message can
        // contain a search term, and the class carries the styling so the window needs no
        // 'unsafe-inline' in its CSP.
        historyItemsContainer.innerHTML = '';
        const empty = document.createElement('div');
        empty.className = 'history-empty';
        empty.textContent = msg;
        historyItemsContainer.appendChild(empty);
        return;
    }

    renderVirtualList(displayItems, top);
    historyItemsContainer.scrollTop = top;
}

historyItemsContainer.addEventListener('scroll', () => {
    hideTooltip();
    // Throttle re-renders to one per animation frame to avoid scroll jank
    if (scrollRaf || shownItems.length === 0) return;
    scrollRaf = requestAnimationFrame(() => {
        scrollRaf = null;
        renderVirtualList(shownItems, historyItemsContainer.scrollTop);
    });
}, { passive: true });

// --- Silmeyi geri alma ---
const UNDO_MS = 6000;
const UNDO_BAR_H = 46; // çubuk ve altındaki pay
let deleted = [];      // son silinen sonda; { item, above, below }
let restoredId = null; // geri istenen kayıt: liste gelince görünür olsun
let undoTimer = null;

function offerUndo(entry) {
    if (!window.api.restoreHistoryItem) return;
    deleted.push(entry);
    undoBar.hidden = false;
    armUndoTimer();
}

function dropUndo() {
    clearTimeout(undoTimer);
    deleted = [];
    undoBar.hidden = true;
}

function armUndoTimer() {
    clearTimeout(undoTimer);
    // İmleç üstündeyken kaybolmasın: basılan yer, altından çıkan satır olurdu.
    if (!undoBar.matches(':hover')) undoTimer = setTimeout(dropUndo, UNDO_MS);
}

undoBar.addEventListener('mouseenter', () => clearTimeout(undoTimer));
undoBar.addEventListener('mouseleave', () => { if (deleted.length) armUndoTimer(); });

// Sondan başa: her kaydın komşuları, silindiği andaki komşuları.
btnUndo.addEventListener('click', () => {
    const last = deleted.pop();
    if (!last) return;
    restoredId = last.item.id;
    window.api.restoreHistoryItem(last.item, last.above, last.below);
    if (deleted.length === 0) dropUndo();
});

async function loadHistory() {
    const requestId = ++lastHistoryRequestId;
    const data = await window.api.getHistory();
    if (requestId === lastHistoryRequestId) {
        renderHistory(data.history || [], data.favorites || [], true);
    }
}

// --- Search ---
widgetSearch.addEventListener('input', (e) => {
    searchQuery = e.target.value.trim();
    renderHistory(allHistoryItems, allFavoriteItems, true);
});

// --- Tab Switching ---
tabHistory.addEventListener('click', () => {
    if (activeTab === 'history') return;
    activeTab = 'history';
    tabHistory.classList.add('active');
    tabFavorites.classList.remove('active');
    renderHistory(allHistoryItems, allFavoriteItems, true);
});

tabFavorites.addEventListener('click', () => {
    if (activeTab === 'favorites') return;
    activeTab = 'favorites';
    tabFavorites.classList.add('active');
    tabHistory.classList.remove('active');
    renderHistory(allHistoryItems, allFavoriteItems, true);
});

// --- Menu Toggle ---
mainBtn.addEventListener('click', (e) => {
    if (!isOverMainButton(e)) return;
    if (isDragging || (Date.now() - lastDragEndTime < 200)) return;
    if (collapseTimeout) { clearTimeout(collapseTimeout); collapseTimeout = null; }

    isOpen = !isOpen;
    if (isOpen) {
        menu.classList.add('open');
        mainBtn.classList.add('active');
        mainBtn.style.opacity = '1';
        window.api.widgetAction('expand');
        reportHitAreas();
    } else {
        closeAll();
        giveFocusBack();
    }
});

// Widget'a tıklamak klavyeyi ona geçiriyor. Kullanıcının işi bitince yazdığı pencereye
// dönsün; başka yere tıkladıysa (`blur`) zaten oradadır.
function giveFocusBack() { window.api.widgetAction('focus-back'); }

function closeAll() {
    if (collapseTimeout) clearTimeout(collapseTimeout);
    if (historyTimeout) clearTimeout(historyTimeout);

    isOpen = false;
    isHistoryOpen = false;
    menu.classList.remove('open');
    mainBtn.classList.remove('active');
    historyPanel.classList.remove('open');
    hideTooltip();
    hideBtnTooltip();
    dropUndo();
    reportHitAreas();

    // Reset search
    searchQuery = '';
    widgetSearch.value = '';

    if (!mainBtn.matches(':hover')) {
        mainBtn.style.opacity = currentOpacity.toString();
    }

    collapseTimeout = setTimeout(() => {
        window.api.widgetAction('collapse');
        collapseTimeout = null;
    }, 300);
}

// --- Drag ---
// Sayfa yalnız sürüklemeyi ve düğmenin NERESİNDEN tutulduğunu bildiriyor; yeri ana süreç
// imleçten hesaplıyor.
//
// `id`: son 'drag' ile 'drag-end' ana süreçte SIRASIZ işlenebiliyor; kimlik, bitmiş bir
// sürüklemenin geç gelen isteğini ayıklamaya yarıyor (bkz. windows/widget.rs FINISHED_DRAG).
// Zaman damgası: webview yeniden yüklenince sayaç gibi sıfırlanıp eskileriyle çakışmıyor.
mainBtn.addEventListener('pointerdown', (down) => {
    if (down.button !== 0) return;
    const drag = { id: Date.now(), ...G.fromCenter(view, down) };
    let frame = null;
    isPointerDown = true;
    isDragging = false;
    reportHitAreas();

    // Capture pointer so we don't lose drag if mouse moves out of window
    mainBtn.setPointerCapture(down.pointerId);

    const send = () => {
        frame = null;
        window.api.widgetAction('drag', drag);
    };

    const onMove = (e) => {
        // Bırakma haberi kaybolduysa (pencere basılıyken gizlendi) düğmeye yapışma.
        if (!(e.buttons & 1)) return onEnd();
        const moved = Math.max(Math.abs(e.clientX - down.clientX), Math.abs(e.clientY - down.clientY));
        if (!isDragging && moved > 3) {
            isDragging = true;
            // Açık panelle sürüklenmesin: pencere sürüklenirken kapalı boyda tutuluyor ve
            // açık bir menü kırpılırdı. Bırakınca zaten kapatılıyordu.
            if (isOpen || isHistoryOpen) closeAll();
        }
        if (isDragging && frame === null) frame = requestAnimationFrame(send);
    };

    const onEnd = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onEnd);
        window.removeEventListener('pointercancel', onEnd);
        isPointerDown = false;
        if (frame !== null) {
            cancelAnimationFrame(frame);
            if (isDragging) send();
        }
        if (isDragging) {
            window.api.widgetAction('drag-end', drag);
            lastDragEndTime = Date.now();
            isDragging = false;
            // IMPORTANT: Reset renderer state so the panel doesn't think it's still open
            closeAll();
            giveFocusBack();
        }
        reportHitAreas();
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onEnd);
    window.addEventListener('pointercancel', onEnd);
});

// Tarayıcının kendi menüsü (Yenile, Farklı kaydet…) bu pencerede işe yaramıyor. Yazı
// kutusunda kes/kopyala/yapıştır için duruyor.
window.addEventListener('contextmenu', (e) => {
    if (e.target.closest('input')) return;
    e.preventDefault();
    if (!isOpen && !isHistoryOpen) giveFocusBack();
});

// --- Panel Toggle ---
btnSnippet.addEventListener('click', async () => {
    if (historyTimeout) { clearTimeout(historyTimeout); historyTimeout = null; }

    isHistoryOpen = !isHistoryOpen;
    reportHitAreas();
    if (isHistoryOpen) {
        mainBtn.style.opacity = '1';
        window.api.widgetAction('expand-history');
        await loadHistory();
        setTimeout(() => { if (isHistoryOpen) historyPanel.classList.add('open'); }, 10);
    } else {
        historyPanel.classList.remove('open');
        hideTooltip();
        dropUndo();
        historyTimeout = setTimeout(() => {
            if (!isHistoryOpen) window.api.widgetAction('collapse-history');
            historyTimeout = null;
        }, 300);
    }
});

btnScreenshot.addEventListener('click', () => window.api.widgetAction('capture-draw'));
btnOcr.addEventListener('click', () => window.api.widgetAction('capture-ocr'));
btnVideo.addEventListener('click', () => window.api.widgetAction('capture-video'));
btnScroll.addEventListener('click', () => window.api.widgetAction('capture-scroll'));
btnOpenMain.addEventListener('click', () => {
    window.api.widgetAction('open-list');
    closeAll();
});

window.addEventListener('blur', () => { if (isOpen) closeAll(); });

window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
        if (isOpen || isHistoryOpen) closeAll();
        giveFocusBack();
    }
});

window.api.onUpdateHistory((data) => {
    if (isHistoryOpen) {
        renderHistory(data.history || [], data.favorites || []);
    }
});

// --- Düzen: taraf (sol/sağ), yön (yukarı/aşağı), düğmenin yeri ve boyutu ---
//
// Boyut ayarı değişince ana süreç pencereye dokunmuyor; yuvarlağın yeni yeri ve ölçeği
// geliyor, ikisi aynı karede uygulanıyor. Pencerenin sol ya da üst kenarı oynasaydı düğme
// titrerdi: webview içeriği o köşeye bağlı ve yeni yere birkaç kare GEÇ çiziliyor.
//
// ⚠ Düzen değişince tıklanabilir yüzey de yer değiştiriyor. Bildirilmezse düğme görünen
// yerinde tıklanamıyor ve kendiliğinden düzelmiyor: pencere geçirgenken mousemove gelmiyor.
function applyLayout(next = layout) {
    layout = next;
    view = G.view(layout, window);
    document.body.classList.toggle('left-side', view.side === 'left');
    document.body.classList.toggle('up-side', !!view.up);
    if (layout.scale) {
        anchor.style.left = `${view.ax * view.k}px`;
        anchor.style.top = `${view.ay * view.k}px`;
        stage.style.zoom = view.scale * view.k;
    }
    reportHitAreas();
}
applyLayout();
window.addEventListener('resize', () => applyLayout());

// Ekranın ölçeği değişince sayfanın boyu aynı kalabiliyor, o zaman `resize` gelmiyor.
(function watchPixelRatio() {
    matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`).addEventListener('change', () => {
        applyLayout();
        watchPixelRatio();
    }, { once: true });
})();

// Electron ana süreci taraf ve yönü ayrı olaylarla yolluyor.
window.api.onWidgetSide((side) => applyLayout({ ...layout, side }));
window.api.onWidgetDirection((up) => applyLayout({ ...layout, up }));

// Tauri: hepsi tek olayda ('widget-layout') ve ŞEKİL DEĞİŞİMİ bu sayfanın onayını bekliyor.
//
// Pencerenin şekli düzene bağlı: yukarı modda pencere düğmenin üstüne doğru uzun (paneller
// orada açılıyor), aşağı modda düğmeden başlıyor; taraf da pencerenin düğmenin hangi yanına
// taştığını belirliyor. Webview içeriği pencerenin sol üst köşesine bağlı ve yeni şekle
// birkaç kare GEÇ çiziliyor — o karelerde düğme ~350 px yanda ya da yukarıda görünürdü.
// Bu yüzden değişim üç adımda: içerik gizlenir + yeni sınıflar uygulanır → gizli kare ekrana
// çıkınca ana süreç pencereyi yeni şekline sokar ('relayout-ready') → görünüm alanı yeni
// boya ulaşınca içerik geri gelir. Açılışta da ilk düzen gelene kadar içerik gizli
// (widget.html'deki `layout-pending`): varsayılan sağ/aşağı düzen, yukarı moddaki uzun
// pencerede düğmeyi ~350 px yukarıda çizerdi.
//
// Her gizleme bir emniyet süresiyle açılıyor: hiçbir olay kaybı widget'ı görünmez bırakmasın.
// Açılışta daha uzun: soğuk başlangıçta ilk düzen geç gelebilir ve erken açılmak, yukarı
// modda düğmeyi tam da önlenen yerde (~350 px yukarıda) gösterirdi.
const STARTUP_REVEAL_FALLBACK_MS = 1500;
const RELAYOUT_REVEAL_FALLBACK_MS = 700;
let layoutRevealTimer = null;
let layoutResizeWait = null;

function cancelLayoutResizeWait() {
    if (layoutResizeWait) window.removeEventListener('resize', layoutResizeWait);
    layoutResizeWait = null;
}

function revealLayout() {
    clearTimeout(layoutRevealTimer);
    layoutRevealTimer = null;
    cancelLayoutResizeWait();
    document.body.classList.remove('layout-pending', 'relayout');
    reportHitAreas();
}

function armLayoutRevealFallback(ms) {
    clearTimeout(layoutRevealTimer);
    layoutRevealTimer = setTimeout(revealLayout, ms);
}

// Görünüm alanı `h` boyuna ulaşınca (webview yeni şekle çiziyor) bir kare daha bekleyip aç.
// Yalnız taraf değiştiyse boy zaten aynı: taşınma ana süreçte bu olaydan ÖNCE yapıldı.
function revealWhenSized(h) {
    const sized = () => !(h > 0) || Math.abs(window.innerHeight / view.k - h) < 2;
    cancelLayoutResizeWait();
    if (sized()) {
        requestAnimationFrame(revealLayout);
        return;
    }
    layoutResizeWait = () => {
        if (!sized()) return;
        window.removeEventListener('resize', layoutResizeWait);
        layoutResizeWait = null;
        requestAnimationFrame(revealLayout);
    };
    window.addEventListener('resize', layoutResizeWait);
}

if (window.api.onWidgetLayout) {
    armLayoutRevealFallback(STARTUP_REVEAL_FALLBACK_MS); // ilk düzen hiç gelmezse de görünür ol
    window.api.onWidgetLayout((next) => {
        if (next.relayout) {
            // Önceki bir geçişin boy beklemesi bu gizlemeyi erken açmasın.
            cancelLayoutResizeWait();
            document.body.classList.add('relayout');
            applyLayout(next);
            armLayoutRevealFallback(RELAYOUT_REVEAL_FALLBACK_MS);
            // İki kare: ilki gizli kareyi çiziyor, ikincisi onun ekrana çıktığını garanti
            // ediyor. Pencere bundan ÖNCE şekil değiştirirse eski içerik yeni yerde görünür.
            let acked = false;
            const ack = () => {
                if (acked) return;
                acked = true;
                window.api.widgetAction('relayout-ready', {
                    state: isHistoryOpen ? 'history' : (isOpen ? 'expanded' : 'collapsed'),
                });
            };
            requestAnimationFrame(() => requestAnimationFrame(ack));
            setTimeout(ack, 150); // pencere gizliyken rAF durur; yine de ilerlesin
            return;
        }
        applyLayout(next);
        if (document.body.classList.contains('relayout')) {
            revealWhenSized(next.h);
        } else if (document.body.classList.contains('layout-pending')) {
            requestAnimationFrame(revealLayout);
        }
    });
} else {
    // Electron: düzen olayı yok, beklenecek bir şey yok.
    revealLayout();
}

// Update widget appearance
// The chosen colour, and what follows from it. White on the pale half of the presets is
// 1.9 to 2.8:1, under the 3:1 an icon needs, so there the icon is dark.
function applyColor(color) {
    const root = document.documentElement.style;
    root.setProperty('--primary', color);
    const hex = /^#([0-9a-f]{6})$/i.exec(color);
    if (!hex) return;
    const rgb = [0, 2, 4].map((i) => parseInt(hex[1].slice(i, i + 2), 16));
    const [r, g, b] = rgb.map((c) => (c / 255 <= 0.04045 ? c / 255 / 12.92 : ((c / 255 + 0.055) / 1.055) ** 2.4));
    const white = 1.05 / (0.2126 * r + 0.7152 * g + 0.0722 * b + 0.05);
    root.setProperty('--primary-rgb', rgb.join(', '));
    root.setProperty('--on-primary', white < 3 ? '#18181b' : '#fff');
}

window.api.onWidgetConfig((config) => {
    if (config.color) applyColor(config.color);

    const mainBtn = document.getElementById('widget-main');

    // Opacity formatting
    const opacityValue = config.opacity !== undefined ? config.opacity : 100;
    currentOpacity = opacityValue / 100;

    // Remove buggy container-wide opacity
    document.getElementById('widget-container').style.opacity = '';

    // Set immediate opacity on the main button if it's inactive
    if (!isOpen && !isHistoryOpen && !mainBtn.matches(':hover')) {
        mainBtn.style.opacity = currentOpacity.toString();
    } else {
        mainBtn.style.opacity = '1';
    }

    mainBtn.classList.toggle('see-through', !!config.transparent);
});
