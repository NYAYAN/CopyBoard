// ── Tanı: ilk fare olayı sayfaya NE ZAMAN ulaştı? ──────────────────────────
// "Fare hiçbir şey yapmıyor, bir kere tıklayınca düzeliyor" bildirimi için.
// Overlay hazır olduğu andan itibaren ölçülüyor ve oturum başına YALNIZ BİR
// satır yazılıyor; olay hiç gelmezse satır da hiç çıkmıyor — o da bir cevap.
(function () {
    let t0 = performance.now();
    let bildirildi = { mousemove: false, mousedown: false };
    const bildir = (tur) => {
        if (bildirildi[tur]) return;
        bildirildi[tur] = true;
        if (window.api && window.api.sendDebugLog) {
            window.api.sendDebugLog('ilk ' + tur + ' sayfaya ulaştı: +' + Math.round(performance.now() - t0) + ' ms');
        }
    };
    ['mousemove', 'mousedown'].forEach((tur) => {
        window.addEventListener(tur, () => bildir(tur), { capture: true, passive: true });
    });
    // Sayaç, görüntü gelip overlay GÖRÜNÜR olduğunda sıfırlanıyor: ondan öncesi
    // pencere gizliyken geçen süre ve ölçüme girmemeli.
    if (window.api && window.api.onCaptureScreen) {
        const orijinal = window.api.onCaptureScreen;
        window.api.onCaptureScreen = function (cb) {
            return orijinal.call(window.api, function () {
                t0 = performance.now();
                bildirildi = { mousemove: false, mousedown: false };
                // Her overlay kendini duyuruyor. Çok monitörde iki overlay açılıyor
                // ve hangisinin fare olayı ALMADIĞI ancak satırın YOKLUĞUNDAN
                // anlaşılıyor — o yüzden "hazırım" satırı şart.
                if (window.api && window.api.sendDebugLog) {
                    window.api.sendDebugLog('overlay hazır, fare bekleniyor');
                }
                return cb.apply(this, arguments);
            });
        };
    }
})();

const t = (s, v) => (typeof window !== 'undefined' && window.CopyBoardI18n ? window.CopyBoardI18n.t(s, v) : s);
const canvas = document.getElementById('screen-canvas');
const ctx = CanvasGuard.durable(canvas, paintScreen);
const overlayCanvas = document.getElementById('overlay-canvas');
const overlayCtx = overlayCanvas.getContext('2d');
const drawCanvas = document.getElementById('draw-canvas');
const drawCtx = drawCanvas.getContext('2d');
const selectionBox = document.getElementById('selection-box');
const toolbar = document.getElementById('toolbar');
const textInputContainer = document.getElementById('text-input-container');
const textInput = document.getElementById('text-input');
const textDragHandle = document.getElementById('text-drag-handle');

// Shared with the other overlays; the values are in ../shared/tokens.css.
const { token, watchBox, pixelate, dropdown } = window.CopyBoardCaptureUI;
const DIM = token('--capture-dim');
const DIM_IDLE = token('--capture-dim-idle');
watchBox(selectionBox, toolbar); // the frame, the handles and the size label are drawn by CSS

const state = {
    isSelecting: false, isDrawing: false, isMoving: false, isResizing: false, isDraggingText: false,
    isNarrowing: false, // dragging a smaller area out of a whole-screen selection
    multiMonitor: false,
    heldElsewhere: false, // another monitor made the latest selection
    activeHandle: null, resizeStartRect: null, selectionRect: null, activeTool: null,
    startX: 0, startY: 0, dragOffX: 0, dragOffY: 0, savedImageData: null,
    history: [], undone: [], // snapshots: before each stroke, after each one taken back
    dpr: window.devicePixelRatio || 1,
    scaleX: null,
    scaleY: null,
    selectedColor: '#ff3b30', // matches the first swatch in the palette
    size: 'med'
};

// The four widths to choose from: of a line, and of the letters the text tool writes. CSS px.
const SIZES = { thin: [2, 14], med: [3, 20], thick: [6, 30], max: [10, 44] };

// A capture targets a single monitor: when a selection starts on one monitor, the others
// clear theirs (reset to full dim) so only the latest selection exists — see the
// claimCaptureMonitor() call below and the onCaptureReset handler.

// Blur perf: throttle the recompute
let lastBlurTime = 0;
let lastBlurX = 0, lastBlurY = 0; // last pointer pos so mouseup can commit the release rect

// The decoded capture is kept for the lifetime of the overlay so the screen layer can be
// repainted at any time. Assigning canvas.width/height WIPES a canvas, and this window is
// transparent: once the screenshot was wiped the live desktop showed through, so the snip
// looked perfectly normal right up until the copy pasted as a black rectangle.
let screenBitmap = null;
let screenPainted = false;

// Paint the retained capture into the screen layer at its native resolution.
function paintScreen() {
    if (!screenBitmap) return false;
    ctx.imageSmoothingEnabled = false;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    // Raw pixels are written, never drawn as an image (see onCaptureScreen in api-tauri.js).
    if (screenBitmap instanceof ImageData) ctx.putImageData(screenBitmap, 0, 0);
    else ctx.drawImage(screenBitmap, 0, 0, canvas.width, canvas.height);
    screenPainted = true;
    return true;
}

// Dim + selection hole for the current selection (a lighter dim over everything when there
// is none: that the overlay is up has to show, and so does what there is to select).
// Colour-pick mode never dims: the whole point is judging the real colour on screen,
// and a 50% black wash would show the user something other than what they're copying.
function repaintOverlay() {
    if (state.colorMode) { clearOverlay(); return; }
    const r = state.selectionRect;
    if (r) { drawOverlay(r.x, r.y, r.w, r.h); return; }
    clearOverlay();
    overlayCtx.fillStyle = DIM_IDLE;
    overlayCtx.fillRect(0, 0, overlayCanvas.width, overlayCanvas.height);
}

// Hex of the captured pixel under a logical (CSS) point, read straight from the
// screenshot layer so it's the true colour — not the magnified loupe copy.
function sampleHexAt(cx, cy) {
    const sx = state.scaleX != null ? state.scaleX : state.dpr;
    const sy = state.scaleY != null ? state.scaleY : state.dpr;
    try {
        const d = ctx.getImageData(Math.round(cx * sx), Math.round(cy * sy), 1, 1).data;
        return '#' + [d[0], d[1], d[2]].map(v => v.toString(16).padStart(2, '0')).join('');
    } catch (e) {
        return ''; // readback can fail on exotic GPUs
    }
}

const snapshot = () => drawCtx.getImageData(0, 0, drawCanvas.width, drawCanvas.height);

function saveState() {
    state.history.push(snapshot());
    state.undone = []; // a new stroke: there is no way forward from it
    // Each entry is a full-canvas RGBA snapshot (~8MB at 1080p, ~33MB at 4K, ~132MB at
    // 8K), so cap the history by BYTES rather than a fixed count: up to 10 steps but at
    // most ~256MB total, never fewer than 3 steps.
    const bytesPerEntry = drawCanvas.width * drawCanvas.height * 4;
    const maxEntries = Math.max(3, Math.min(10, Math.floor(268435456 / bytesPerEntry)));
    while (state.history.length > maxEntries) state.history.shift();
    syncTools();
}

// A step back, or forward again. Together the two lists hold no more than saveState allows.
function step(from, to) {
    if (!from.length || state.isDrawing) return;
    to.push(snapshot());
    drawCtx.putImageData(from.pop(), 0, 0);
    syncTools();
}
const undo = () => step(state.history, state.undone);
const redo = () => step(state.undone, state.history);

function resizeCanvas() {
    const w = window.innerWidth;
    const h = window.innerHeight;
    const dpr = window.devicePixelRatio || 1;
    state.dpr = dpr;

    if (screenBitmap) {
        // A capture is loaded: the canvases stay at the capture's physical resolution and
        // only get restretched. Reassigning width/height here would wipe the screenshot AND
        // the user's annotations and invalidate every undo snapshot — all of it invisible
        // behind a transparent overlay, and only noticed once the copy pastes as black.
        [canvas, drawCanvas, overlayCanvas].forEach(c => {
            c.style.width = w + 'px';
            c.style.height = h + 'px';
        });
        state.scaleX = canvas.width / w;
        state.scaleY = canvas.height / h;
        initDrawCtx();
        repaintOverlay();
        return;
    }

    if (state.scaleX == null) state.scaleX = dpr;
    if (state.scaleY == null) state.scaleY = dpr;

    [canvas, drawCanvas, overlayCanvas].forEach(c => {
        c.width = w * dpr;
        c.height = h * dpr;
        c.style.width = w + 'px';
        c.style.height = h + 'px';
    });

    drawCtx.setTransform(1, 0, 0, 1, 0, 0);
    initDrawCtx();
}

function initDrawCtx() {
    drawCtx.lineCap = 'round';
    drawCtx.lineJoin = 'round';
    usePen();
}

// The chosen ink and width on the drawing layer.
function usePen() {
    const sx = state.scaleX != null ? state.scaleX : state.dpr;
    const sy = state.scaleY != null ? state.scaleY : state.dpr;
    const scale = (sx + sy) / 2;
    const [line, letter] = SIZES[state.size];

    drawCtx.strokeStyle = drawCtx.fillStyle = state.selectedColor;
    drawCtx.lineWidth = line * scale;
    drawCtx.font = (letter * scale) + "px Arial";
}

// Draw the dimming overlay with a clear "hole" for the selection area
function drawOverlay(selX, selY, selW, selH) {
    const sx = state.scaleX != null ? state.scaleX : state.dpr;
    const sy = state.scaleY != null ? state.scaleY : state.dpr;
    clearOverlay();
    overlayCtx.fillStyle = DIM;
    overlayCtx.fillRect(0, 0, overlayCanvas.width, overlayCanvas.height);
    // Whole pixels, like the box CSS puts the frame around: a hole that ends half way
    // through one leaves a grey hairline inside the frame.
    const x = Math.round(selX * sx), y = Math.round(selY * sy);
    overlayCtx.clearRect(x, y, Math.round((selX + selW) * sx) - x, Math.round((selY + selH) * sy) - y);
}

function clearOverlay() {
    overlayCtx.clearRect(0, 0, overlayCanvas.width, overlayCanvas.height);
}


window.addEventListener('resize', resizeCanvas);
resizeCanvas();

CanvasGuard.redrawable(overlayCanvas, repaintOverlay);
CanvasGuard.redrawable(drawCanvas, () => {
    initDrawCtx();
    const last = state.history.pop(); // predates the last stroke; that one is gone
    if (last) drawCtx.putImageData(last, 0, 0);
    syncTools();
});

// --- Preload Verification ---
if (!window.api) {
    alert('CRITICAL: window.api is UNDEFINED! Preload script failed to load.');
    // Abort: without the bridge nothing below works. Throwing stops the rest of the module
    // so we fail with one clear message instead of a cascade of TypeErrors.
    throw new Error('CopyBoard snipper: preload bridge (window.api) unavailable.');
}
console.log('window.api is available:', Object.keys(window.api));

// Another monitor started a selection → clear ours (back to full dim), stay interactive.
window.api.onCaptureReset(() => { resetUI(); state.heldElsewhere = true; });

// Enter was pressed on another monitor's overlay, with the pointer over this one.
window.api.onSelectFull?.(() => selectFullScreen());

// Ensure sharp pixel rendering
ctx.imageSmoothingEnabled = false;
drawCtx.imageSmoothingEnabled = false;

// --- Capture & Initialize Screen ---
window.api.onCaptureScreen((imageData, mode, sourceId, quality, captureWidth, captureHeight, multiMonitor) => {
    state.multiMonitor = !!multiMonitor;
    state.heldElsewhere = false;
    const logicalW = window.innerWidth;
    const logicalH = window.innerHeight;

    // captureWidth/Height are physical pixel dimensions from main process
    const physW = captureWidth || logicalW;
    const physH = captureHeight || logicalH;

    // Set all canvases to physical pixel resolution
    canvas.width = physW;
    canvas.height = physH;
    canvas.style.width = logicalW + 'px';
    canvas.style.height = logicalH + 'px';
    [drawCanvas, overlayCanvas].forEach(c => {
        c.width = physW;
        c.height = physH;
        c.style.width = logicalW + 'px';
        c.style.height = logicalH + 'px';
    });

    state.scaleX = physW / logicalW;
    state.scaleY = physH / logicalH;
    state.dpr = window.devicePixelRatio || 1;

    screenBitmap = null;
    screenPainted = false;
    // 'color' reuses this overlay as a pure eyedropper: no dim, no selection, no toolbar —
    // click anywhere to copy that pixel's hex.
    state.colorMode = (mode === 'color');
    document.body.classList.toggle('color-mode', state.colorMode);

    ctx.clearRect(0, 0, canvas.width, canvas.height);
    drawCtx.clearRect(0, 0, drawCanvas.width, drawCanvas.height);
    initDrawCtx(); // Ensure context properties are set after canvas.width/height resets them
    clearOverlay();
    resetUI();

    const finish = () => {
        repaintOverlay();
        document.body.classList.add('ready');
        window.api.notifyReady();
    };

    // An empty screen layer is invisible behind a transparent overlay — the live desktop
    // shows through, the user annotates and copies as usual, and the failure only surfaces
    // as a black rectangle in whatever they paste into. So an unusable screenshot must never
    // open the overlay. Self-heal: ask main to re-capture and re-send (this handler re-runs
    // with the fresh data). The window is still hidden at this point, so the retry is
    // invisible; main gives up after a few rounds with a toast + teardown.
    const fail = (reason) => {
        window.api.sendDebugLog('Snipper: capture unusable (' + reason + ') — requesting re-capture');
        window.api.retryCapture();
    };

    // From main: uncompressed pixels (Tauri on Windows) or a binary PNG buffer, decoded via
    // ImageBitmap (no base64/string round-trip).
    const rawPixels = imageData instanceof ImageData;
    if (rawPixels || (imageData && imageData.byteLength)) {
        const decoded = rawPixels
            ? Promise.resolve(imageData)
            : createImageBitmap(new Blob([imageData], { type: 'image/png' }));
        decoded.then((bmp) => {
            // Draw at native resolution — pixel-perfect like Snipping Tool. The bitmap is
            // kept (not closed) so resizeCanvas/getFinalImage can repaint from it.
            screenBitmap = bmp;
            paintScreen();
            finish();
            // Ölçüm: ilk boyanmış kare ekranda (docs/PERF_WINDOWS.md).
            requestAnimationFrame(() => { if (window.api.sendDebugLog) window.api.sendDebugLog('snip-painted'); });
        }).catch((err) => fail('çözümlenemedi: ' + ((err && err.message) || 'bilinmeyen hata')));
    } else if (typeof imageData === 'string' && imageData.length > 100) {
        // Legacy data-URL path, kept as a fallback.
        const img = new Image();
        img.onload = () => {
            screenBitmap = img;
            paintScreen();
            finish();
        };
        img.onerror = () => fail('görüntü yüklenemedi');
        img.src = imageData;
    } else {
        // Capture failed entirely. This shouldn't happen with the current capture-service.
        fail('boş görüntü verisi');
    }
});

function resetUI() {
    Object.assign(state, {
        isSelecting: false, isDrawing: false, isMoving: false, isResizing: false,
        isDraggingText: false, isNarrowing: false, selectionRect: null, activeTool: null, history: []
    });
    drawCtx.clearRect(0, 0, drawCanvas.width, drawCanvas.height);
    selectionBox.style.display = toolbar.style.display = textInputContainer.style.display = 'none';
    selectionBox.classList.add('hidden');
    startTools();
    // Show full-screen dim when no selection is active
    repaintOverlay(); // full dim, or nothing at all in colour-pick mode
    document.body.classList.remove('drawing', 'selecting', 'selected');
    document.querySelectorAll('.tool-btn').forEach(b => b.classList.remove('active'));
}

// The whole screen: the button in the hint, or Enter while nothing is selected yet.
function selectFullScreen() {
    if (state.colorMode || state.isSelecting || !screenPainted) return;
    claimMonitor();
    resetUI();
    showWholeScreen();
}

function showWholeScreen() {
    const w = window.innerWidth, h = window.innerHeight;
    state.isSelecting = state.isNarrowing = false;
    document.body.classList.remove('selecting');
    state.selectionRect = { x: 0, y: 0, w, h };
    selectionBox.style.left = selectionBox.style.top = '0px';
    selectionBox.style.width = w + 'px';
    selectionBox.style.height = h + 'px';
    selectionBox.style.display = 'block';
    selectionBox.classList.remove('hidden');
    drawOverlay(0, 0, w, h);
    updateDimensions(w, h);
    showToolbar({ left: 0, top: 0, right: w, bottom: h });
    hideLoupe();
}

function coversScreen(r) {
    return r.left <= 0 && r.top <= 0 && r.right >= window.innerWidth && r.bottom >= window.innerHeight;
}

// New selection here → the other monitors clear theirs.
function claimMonitor() {
    state.heldElsewhere = false;
    window.api.claimCaptureMonitor();
}


const dimensionsLabel = document.getElementById('dimensions-label');

function updateDimensions(w, h) {
    if (dimensionsLabel) {
        // Show physical pixel dimensions (what the final image will actually be)
        const sx = state.scaleX != null ? state.scaleX : state.dpr;
        const sy = state.scaleY != null ? state.scaleY : state.dpr;
        dimensionsLabel.textContent = `${Math.round(w * sx)} × ${Math.round(h * sy)}`;
    }
}

window.addEventListener('mousedown', (e) => {
    // Colour-pick mode: one click anywhere copies that pixel and ends the capture. Sampled
    // from the screenshot layer at click time, so it doesn't depend on the loupe having
    // been updated by a prior mousemove.
    if (state.colorMode) {
        e.preventDefault();
        const hex = sampleHexAt(e.clientX, e.clientY);
        if (hex) window.api.sendCopyColor(hex);
        else window.api.closeSnipper();
        return;
    }
    if (e.target.closest('.toolbar')) return;
    if (e.target.closest('#text-input-container')) {
        if (e.target === textDragHandle) {
            // Tutamağı sürüklemek bir metin seçimi başlatmasın. Textarea'nın KENDİSİ
            // için çağrılmıyor — orada varsayılan davranış odaklanma ve imleç yerleşimi.
            e.preventDefault();
            state.isDraggingText = true;
            const r = textInputContainer.getBoundingClientRect();
            state.dragOffX = e.clientX - r.left; state.dragOffY = e.clientY - r.top;
        }
        return;
    }

    // Buradan sonrası overlay üzerinde sürükleme: yeni seçim çizme, seçimi taşıma,
    // köşe tutamağından yeniden boyutlandırma. Varsayılan davranış bu üçünde de
    // METİN SEÇİMİ başlatmak; hızlı sürüklerken WebKit bunu mavi, sönümlenen bir
    // vurguyla boyuyor ve kullanıcıya "ekranın diğer yerleri mavi olup sönüyor"
    // diye görünüyor.
    //
    // CSS'teki `user-select: none` bunu zaten engelliyor, ama burada da kesiliyor:
    // `preventDefault()` motordan bağımsız çalışıyor ve seçimi hiç BAŞLATMIYOR —
    // CSS'e güvenmek, öneki desteklemeyen bir motorda sessizce çuvallamak demekti.
    // Araç çubuğu ve metin kutusu yukarıda zaten elendi, yani odaklanma bozulmuyor.
    e.preventDefault();

    if (state.selectionRect) {
        if (e.target.classList.contains('resize-handle')) {
            state.isResizing = true; state.activeHandle = e.target.dataset.handle;
            const b = selectionBox.getBoundingClientRect();
            state.resizeStartRect = { left: b.left, top: b.top, width: b.width, height: b.height };
            state.startX = e.clientX; state.startY = e.clientY;
            toolbar.style.display = 'none';
            document.body.classList.add('selecting');
            return;
        }
        if (state.activeTool) {
            const r = state.selectionRect;
            if (e.clientX < r.x || e.clientX > r.x + r.w || e.clientY < r.y || e.clientY > r.y + r.h) return;

            if (state.activeTool === 'text') {
                // Kutu ZATEN açıksa dışarı tıklamak onu TAŞIMASIN — yalnız sürükle
                // tutamacı (☰) taşır. Kullanıcı yazarken bir yere tıkladığında kutu
                // oraya fırlıyordu. Yeni bir kutu için önce Tamam/Enter ile onayla
                // (ya da İptal/Escape ile kapat), sonra tıkla.
                if (textInputContainer.style.display === 'flex') return;
                textInputContainer.style.left = e.clientX + 'px'; textInputContainer.style.top = (e.clientY - SIZES[state.size][1]) + 'px';
                textInputContainer.style.display = 'flex'; textInputContainer.classList.remove('hidden');
                styleTextBox();
                setTimeout(() => { textInput.focus(); adjustTextArea(); }, 0);
                return;
            }

            state.isDrawing = true; state.hasMoved = false; state.startX = e.clientX; state.startY = e.clientY;
            lastBlurX = state.startX; lastBlurY = state.startY; // reset so a click (no drag) never commits a stale blur rect
            const sx = state.scaleX != null ? state.scaleX : state.dpr;
            const sy = state.scaleY != null ? state.scaleY : state.dpr;
            
            if (state.activeTool === 'pen') { drawCtx.beginPath(); drawCtx.moveTo(state.startX * sx, state.startY * sy); }
            else state.savedImageData = drawCtx.getImageData(0, 0, drawCanvas.width, drawCanvas.height);
            return;
        }
        const r = selectionBox.getBoundingClientRect();
        // A selection as large as the screen has nowhere to go; dragging on it picks a
        // smaller area instead, and keeps what was already drawn.
        state.isNarrowing = coversScreen(r);
        if (e.target === selectionBox && !state.isNarrowing) {
            state.isMoving = true;
            state.dragOffX = e.clientX - r.left; state.dragOffY = e.clientY - r.top;
            toolbar.style.display = 'none';
            return;
        }
    }
    if (!state.activeTool) {
        claimMonitor();
        if (state.isNarrowing) {
            state.selectionRect = null;
            toolbar.style.display = 'none';
        } else resetUI();
        state.isSelecting = true;
        document.body.classList.add('selecting');
        // overlay-canvas will update in real-time via drawOverlay() in mousemove
        state.startX = e.clientX; state.startY = e.clientY;
        selectionBox.style.width = selectionBox.style.height = '0px';
        selectionBox.style.left = state.startX + 'px'; selectionBox.style.top = state.startY + 'px';
        selectionBox.style.display = 'block'; selectionBox.classList.remove('hidden');
        updateDimensions(0, 0);
    }
});

// Canlı yazı, çizilecek metinle AYNI renkte ve boyda olsun. CSS'te sabit beyaz duruyordu;
// kırmızı seçiliyken bile kutuda beyaz görünüp Enter'a basınca kırmızı çiziliyordu
// (kullanıcı bildirdi). Kutu açıkken renk ya da boy değişirse de buradan geçiyor.
const lineOf = (letter) => Math.round(letter * 1.2);
function styleTextBox() {
    const letter = SIZES[state.size][1];
    textInput.style.color = state.selectedColor;
    textInput.style.fontSize = letter + 'px';
    textInput.style.lineHeight = lineOf(letter) + 'px';
    textInput.style.minWidth = Math.max(200, letter * 5) + 'px'; // the word in an empty box
    adjustTextArea();
}

function adjustTextArea() {
    textInput.style.width = '0px';
    textInput.style.width = Math.min(800, textInput.scrollWidth) + 'px';
    textInput.style.height = 'auto';
    textInput.style.height = textInput.scrollHeight + 'px';
}
textInput.addEventListener('input', adjustTextArea);

window.addEventListener('mousemove', (e) => {
    if (state.isDraggingText) {
        const r = state.selectionRect;
        let x = Math.max(r.x, Math.min(e.clientX - state.dragOffX, r.x + r.w - textInputContainer.offsetWidth));
        let y = Math.max(r.y, Math.min(e.clientY - state.dragOffY, r.y + r.h - textInputContainer.offsetHeight));
        textInputContainer.style.left = x + 'px'; textInputContainer.style.top = y + 'px';
    } else if (state.isResizing) {
        let dx = e.clientX - state.startX, dy = e.clientY - state.startY;
        let { left, top, width, height } = state.resizeStartRect;
        if (state.activeHandle.includes('e')) width += dx;
        if (state.activeHandle.includes('s')) height += dy;
        if (state.activeHandle.includes('w')) { left += dx; width -= dx; }
        if (state.activeHandle.includes('n')) { top += dy; height -= dy; }
        if (width < 20) { if (state.activeHandle.includes('w')) left = state.resizeStartRect.left + state.resizeStartRect.width - 20; width = 20; }
        if (height < 20) { if (state.activeHandle.includes('n')) top = state.resizeStartRect.top + state.resizeStartRect.height - 20; height = 20; }
        selectionBox.style.width = width + 'px'; selectionBox.style.height = height + 'px';
        selectionBox.style.left = left + 'px'; selectionBox.style.top = top + 'px';
        updateDimensions(width, height);
        drawOverlay(left, top, width, height);
    } else if (state.isMoving) {
        const nx = Math.max(0, Math.min(e.clientX - state.dragOffX, window.innerWidth - selectionBox.offsetWidth));
        const ny = Math.max(0, Math.min(e.clientY - state.dragOffY, window.innerHeight - selectionBox.offsetHeight));
        selectionBox.style.left = nx + 'px';
        selectionBox.style.top = ny + 'px';
        drawOverlay(nx, ny, selectionBox.offsetWidth, selectionBox.offsetHeight);
    } else if (state.isSelecting) {
        const w = Math.abs(e.clientX - state.startX);
        const h = Math.abs(e.clientY - state.startY);
        const x = Math.min(e.clientX, state.startX);
        const y = Math.min(e.clientY, state.startY);
        selectionBox.style.width = w + 'px';
        selectionBox.style.height = h + 'px';
        selectionBox.style.left = x + 'px';
        selectionBox.style.top = y + 'px';
        updateDimensions(w, h);
        drawOverlay(x, y, w, h);
    } else if (state.isDrawing) {
        const sx = state.scaleX != null ? state.scaleX : state.dpr;
        const sy = state.scaleY != null ? state.scaleY : state.dpr;
        const scale = (sx + sy) / 2;
        if (!state.hasMoved) saveState(); // not for a click, which draws nothing
        state.hasMoved = true;
        drawCtx.save();
        usePen();

        const cp = new Path2D();
        cp.rect(state.selectionRect.x * sx, state.selectionRect.y * sy, state.selectionRect.w * sx, state.selectionRect.h * sy);
        drawCtx.clip(cp);

        if (state.activeTool === 'pen') {
            drawCtx.beginPath(); drawCtx.moveTo(state.startX * sx, state.startY * sy);
            drawCtx.lineTo(e.clientX * sx, e.clientY * sy); drawCtx.stroke();
            state.startX = e.clientX; state.startY = e.clientY;
        } else if (state.activeTool === 'blur') {
            lastBlurX = e.clientX; lastBlurY = e.clientY;
            let w = e.clientX - state.startX, h = e.clientY - state.startY;
            if (Math.abs(w) > 5 && Math.abs(h) > 5) {
                const now = performance.now();
                // Throttle the heavy blur recompute to ~60fps; on skipped frames keep
                // the previous preview (no clear) so it doesn't flicker.
                if (now - lastBlurTime >= 16) {
                    lastBlurTime = now;
                    drawCtx.putImageData(state.savedImageData, 0, 0);
                    applyBlur(Math.min(state.startX, e.clientX), Math.min(state.startY, e.clientY), Math.abs(w), Math.abs(h));
                }
            } else {
                drawCtx.putImageData(state.savedImageData, 0, 0);
            }
        } else {
            drawCtx.putImageData(state.savedImageData, 0, 0);
            let w = e.clientX - state.startX, h = e.clientY - state.startY;
            if (e.shiftKey && (state.activeTool === 'rect' || state.activeTool === 'circle')) {
                const s = Math.max(Math.abs(w), Math.abs(h));
                w = w < 0 ? -s : s; h = h < 0 ? -s : s;
            }
            if (state.activeTool === 'rect') drawCtx.strokeRect(state.startX * sx, state.startY * sy, w * sx, h * sy);
            else if (state.activeTool === 'circle') {
                drawCtx.beginPath(); drawCtx.ellipse((state.startX + w / 2) * sx, (state.startY + h / 2) * sy, Math.abs(w / 2) * sx, Math.abs(h / 2) * sy, 0, 0, 2 * Math.PI);
                drawCtx.stroke();
            } else if (state.activeTool === 'arrow') drawArrow(drawCtx, state.startX * sx, state.startY * sy, e.clientX * sx, e.clientY * sy, scale);
        }
        drawCtx.restore();
    }
});

window.addEventListener('mouseup', () => {
    if (state.isResizing || state.isMoving || state.isSelecting) {
        const r = selectionBox.getBoundingClientRect();
        if (state.isSelecting && (r.width < 10 || r.height < 10)) {
            if (state.isNarrowing) showWholeScreen(); // a click on it changes nothing
            else resetUI();
            return;
        }
        state.selectionRect = { x: r.left, y: r.top, w: r.width, h: r.height };
        showToolbar(r);
    }
    // Blur is throttled during drag; force the final (release) rectangle so the
    // committed/exported blur is never a stale frame.
    if (state.isDrawing && state.activeTool === 'blur' && state.savedImageData && state.selectionRect &&
        Math.abs(lastBlurX - state.startX) > 5 && Math.abs(lastBlurY - state.startY) > 5) {
        const sx = state.scaleX != null ? state.scaleX : state.dpr;
        const sy = state.scaleY != null ? state.scaleY : state.dpr;
        drawCtx.save();
        const cp = new Path2D();
        cp.rect(state.selectionRect.x * sx, state.selectionRect.y * sy, state.selectionRect.w * sx, state.selectionRect.h * sy);
        drawCtx.clip(cp);
        drawCtx.putImageData(state.savedImageData, 0, 0);
        applyBlur(Math.min(state.startX, lastBlurX), Math.min(state.startY, lastBlurY), Math.abs(lastBlurX - state.startX), Math.abs(lastBlurY - state.startY));
        drawCtx.restore();
    }
    state.isDraggingText = state.isResizing = state.isMoving = state.isSelecting = state.isDrawing = false;
    state.isNarrowing = false;
    document.body.classList.remove('selecting');
});

function showToolbar(r) {
    document.body.classList.add('selected');
    toolbar.style.display = 'flex';
    const whole = coversScreen(r);
    selectionBox.classList.toggle('whole', whole);
    if (whole) {
        // Nothing is outside the selection. Bottom centre, above where a taskbar sits: the
        // top right corner, where it would land otherwise, holds the captured window's own
        // buttons and tabs.
        toolbar.style.top = (window.innerHeight - toolbar.offsetHeight - 64) + 'px';
        toolbar.style.left = 'auto';
        toolbar.style.right = Math.round((window.innerWidth - toolbar.offsetWidth) / 2) + 'px';
        return;
    }
    let t = r.bottom + 10;
    // Calculate preferred left position (aligned to right of selection, or left if that's safer?)
    // Original logic was max(left, right - width). We keep that but clamp it.
    let l = Math.max(r.left, r.right - toolbar.offsetWidth);

    // Ensure it doesn't go off the right edge
    if (l + toolbar.offsetWidth > window.innerWidth) {
        l = window.innerWidth - toolbar.offsetWidth - 10;
    }
    // Ensure it doesn't go off the left edge
    if (l < 10) l = 10;

    if (t + toolbar.offsetHeight > window.innerHeight) t = r.top - toolbar.offsetHeight - 10;
    if (t < 10) t = 10; // Extra safety

    toolbar.style.top = t + 'px';

    // Calculate right position to anchor it
    const rightPos = window.innerWidth - (l + toolbar.offsetWidth);
    toolbar.style.left = 'auto';
    toolbar.style.right = rightPos + 'px';
}

function drawArrow(c, fx, fy, tx, ty, scale) {
    const hl = Math.max(10 * scale, c.lineWidth * 3.3), a = Math.atan2(ty - fy, tx - fx);
    c.beginPath(); c.moveTo(fx, fy); c.lineTo(tx, ty);
    c.lineTo(tx - hl * Math.cos(a - Math.PI / 6), ty - hl * Math.sin(a - Math.PI / 6));
    c.moveTo(tx, ty); c.lineTo(tx - hl * Math.cos(a + Math.PI / 6), ty - hl * Math.sin(a + Math.PI / 6));
    c.stroke();
}

function applyBlur(x, y, w, h) {
    const sx = state.scaleX != null ? state.scaleX : state.dpr;
    const sy = state.scaleY != null ? state.scaleY : state.dpr;
    const cw = Math.round(w * sx);
    const ch = Math.round(h * sy);
    if (cw < 1 || ch < 1) return;

    const scale = (sx + sy) / 2;
    const pixelSize = Math.max(2, Math.floor(10 * scale));

    pixelate(drawCtx, [canvas, drawCanvas], [x * sx, y * sy, cw, ch], pixelSize);
}

document.querySelectorAll('.tool-btn').forEach(b => b.addEventListener('click', () => {
    const t = b.dataset.tool;
    const isActive = state.activeTool === t;
    if (state.activeTool === 'text') { textInputContainer.style.display = 'none'; textInput.value = ''; }
    state.activeTool = isActive ? null : t;
    document.body.classList.toggle('drawing', !isActive);
    document.querySelectorAll('.tool-btn').forEach(btn => btn.classList.remove('active'));
    if (!isActive) b.classList.add('active');
    syncTools();
}));

// The screen layer is always opaque (it's a screenshot), so an all-transparent crop means
// the capture never made it onto the canvas. macOS pastes that as a solid black rectangle,
// so it must never reach the clipboard.
function isBlankCrop(tctx, w, h) {
    try {
        const pts = [[w >> 1, h >> 1], [0, 0], [w - 1, 0], [0, h - 1], [w - 1, h - 1]];
        return pts.every(([x, y]) => tctx.getImageData(Math.max(0, x), Math.max(0, y), 1, 1).data[3] === 0);
    } catch (e) {
        return false; // readback can fail on exotic GPUs — don't block the copy over it
    }
}

function getFinalImage() {
    if (!state.selectionRect) return null;
    // Repaint from the retained capture if anything cleared the screen layer since it landed.
    if (!screenPainted) paintScreen();
    const sx = state.scaleX != null ? state.scaleX : state.dpr;
    const sy = state.scaleY != null ? state.scaleY : state.dpr;
    const r = state.selectionRect;

    // Crop at NATIVE physical pixels. clipboard.writeImage emits a DIB sized by
    // (pixels / nativeImage.scaleFactor); snip-copy-v2 uses scaleFactor 1.0, so the
    // pasted/saved image is exactly cropW x cropH regardless of which monitor or DPI
    // captured it (matches Windows Snipping Tool). No primary-display compensation.
    const cropW = Math.round(r.w * sx);
    const cropH = Math.round(r.h * sy);

    const tc = document.createElement('canvas');
    tc.width = cropW;
    tc.height = cropH;
    const tctx = tc.getContext('2d');
    tctx.imageSmoothingEnabled = false;

    tctx.drawImage(canvas, r.x * sx, r.y * sy, cropW, cropH, 0, 0, cropW, cropH);
    tctx.drawImage(drawCanvas, r.x * sx, r.y * sy, cropW, cropH, 0, 0, cropW, cropH);

    if (isBlankCrop(tctx, cropW, cropH)) {
        throw new Error(t('Seçilen alanda ekran görüntüsü yok — kopyalansaydı siyah yapışırdı. ESC ile kapatıp tekrar deneyin.'));
    }

    return tc.toDataURL('image/png');
}

// Interacting buttons setup...
const buttons = {
    'btn-close': () => window.api.closeSnipper(),
    'btn-copy': () => {
        const d = safeGetImage();
        if (d) {
            window.api.sendDebugLog('Renderer: Sending Copy Request (PNG Quality)');
            window.api.sendCopyImage(d);
        }
    },
    'btn-save': () => { const d = safeGetImage(); if (d) window.api.sendSaveImage(d); },
    'btn-undo': undo,
    'btn-redo': redo
};

Object.entries(buttons).forEach(([id, action]) => {
    const btn = document.getElementById(id);
    if (!btn) return;
    btn.addEventListener('mousedown', (e) => {
        e.stopPropagation();
        try {
            action();
        } catch (err) {
            alert('Error: ' + err.message);
        }
    });
});

function safeGetImage() {
    try {
        const img = getFinalImage();
        if (!img) {
            alert('Selection empty! Please draw a box first.');
            return null;
        }
        return img;
    } catch (e) {
        alert('Resim oluşturulamadı: ' + e.message);
        return null;
    }
}

function hideTextBox() {
    textInputContainer.style.display = 'none';
    textInput.value = '';
}

// Metni seçili renkte, seçim dikdörtgenine kırpılmış olarak çiz. Enter ve "Tamam"
// düğmesi AYNI yolu kullanıyor — mantık tek yerde.
function commitText() {
    const v = textInput.value.trim();
    if (v) {
        saveState();
        const sx = state.scaleX != null ? state.scaleX : state.dpr;
        const sy = state.scaleY != null ? state.scaleY : state.dpr;
        const scale = (sx + sy) / 2;
        drawCtx.save();
        usePen();
        const cp = new Path2D(); cp.rect(state.selectionRect.x * sx, state.selectionRect.y * sy, state.selectionRect.w * sx, state.selectionRect.h * sy);
        drawCtx.clip(cp);
        // The box's padding, then the first baseline where CSS puts it in a line this high.
        const line = lineOf(SIZES[state.size][1]), m = drawCtx.measureText('x');
        const ir = textInput.getBoundingClientRect(), x = ir.left + 10;
        let y = ir.top + 3 + (line + (m.fontBoundingBoxAscent - m.fontBoundingBoxDescent) / scale) / 2;
        v.split('\n').forEach(l => { drawCtx.fillText(l, x * sx, y * sy); y += line; });
        drawCtx.restore();
    }
    hideTextBox();
}

textInput.addEventListener('keydown', (e) => {
    // Enter artık metni İŞLEMİYOR — textarea'da yeni satır ekliyor (varsayılan
    // davranış). Onay yalnız Tamam (✓) düğmesiyle. Escape ise hızlı iptal.
    // (Kullanıcı isteği: çok satırlı metin için Enter serbest kalsın.)
    if (e.key === 'Escape') {
        e.stopPropagation();
        hideTextBox();
    }
});

// Kutunun altındaki Tamam / İptal düğmeleri: kullanıcı Enter/Escape'i bilmese de
// görsel olarak onaylayıp iptal edebilsin. mousedown'da preventDefault — düğmeye
// basmak textarea'yı blur edip caret'i bozmasın ve overlay'in mousedown'ı
// (yeni seçim/çizim) tetiklenmesin.
const textOkBtn = document.getElementById('text-ok');
const textCancelBtn = document.getElementById('text-cancel');
[textOkBtn, textCancelBtn].forEach((b) => b && b.addEventListener('mousedown', (e) => { e.preventDefault(); e.stopPropagation(); }));
textOkBtn && textOkBtn.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); commitText(); });
textCancelBtn && textCancelBtn.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); hideTextBox(); });

// Arrow-key fine-tuning: arrows move the selection 1px, Shift+arrows resize it 1px
// (right/bottom edge), Ctrl multiplies the step by 10. Standard in snipping tools for
// pixel-precise adjustment that's hard with the mouse.
const ARROW_DELTAS = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };

function nudgeSelection(key, shiftKey, ctrlKey) {
    const [dx0, dy0] = ARROW_DELTAS[key];
    const step = ctrlKey ? 10 : 1;
    const dx = dx0 * step, dy = dy0 * step;
    const r = state.selectionRect;

    if (shiftKey) {
        r.w = Math.max(10, Math.min(r.w + dx, window.innerWidth - r.x));
        r.h = Math.max(10, Math.min(r.h + dy, window.innerHeight - r.y));
    } else {
        r.x = Math.max(0, Math.min(r.x + dx, window.innerWidth - r.w));
        r.y = Math.max(0, Math.min(r.y + dy, window.innerHeight - r.h));
    }

    selectionBox.style.left = r.x + 'px';
    selectionBox.style.top = r.y + 'px';
    selectionBox.style.width = r.w + 'px';
    selectionBox.style.height = r.h + 'px';
    drawOverlay(r.x, r.y, r.w, r.h);
    updateDimensions(r.w, r.h);
    showToolbar({ left: r.x, top: r.y, right: r.x + r.w, bottom: r.y + r.h });
}

// Enter confirms the selection: copy it (same as the ✓/copy button). With nothing selected
// it takes the whole screen, so Enter twice copies everything.
function confirmWithEnter() {
    if (state.selectionRect) buttons['btn-copy']();
    else if (state.colorMode || state.isSelecting || state.heldElsewhere) return;
    // The key reaches the overlay with the keyboard focus. On Windows that need not be the
    // screen the pointer is on, and only the main process can tell which one is.
    else if (state.multiMonitor) window.api.selectFullUnderCursor();
    else selectFullScreen();
}

const fullButton = document.getElementById('btn-full');
fullButton.addEventListener('mousedown', (e) => { e.preventDefault(); e.stopPropagation(); });
fullButton.addEventListener('click', selectFullScreen);

document.addEventListener('keydown', (e) => {
    // While typing an annotation, leave undo/copy/close to the textarea (and its own
    // Enter/Escape handler); don't trigger canvas undo, image copy, or window close.
    if (document.activeElement === textInput) return;
    if (e.key === 'Escape') window.api.closeSnipper();
    // Cmd on macOS, Ctrl elsewhere — accept either so Cmd+C/Cmd+Z work natively on Mac.
    const cmdOrCtrl = e.ctrlKey || e.metaKey;
    if (cmdOrCtrl && e.key.toLowerCase() === 'z') (e.shiftKey ? redo : undo)();
    if (cmdOrCtrl && e.key.toLowerCase() === 'y') redo();
    if (cmdOrCtrl && e.key.toLowerCase() === 'c') {
        e.preventDefault(); // Prevent default copy which might fail if nothing focusable
        buttons['btn-copy']();
    }
    // Plain C = color picker: copy the hex code under the loupe crosshair to the
    // clipboard (it also lands in the CopyBoard history). Only while the loupe is
    // visible, so it can't clash with Cmd/Ctrl+C image copy during annotation.
    if (!cmdOrCtrl && !e.altKey && e.key.toLowerCase() === 'c' && loupe.style.display === 'block' && loupeHex) {
        e.preventDefault();
        window.api.copyItem(loupeHex);
        flashCopied();
    }
    if (e.key === 'Enter') {
        e.preventDefault();
        if (!e.repeat) confirmWithEnter(); // a held key would select and copy in one go
    }
    if (state.selectionRect && ARROW_DELTAS[e.key]) {
        e.preventDefault(); // keep arrows from scrolling/moving focus
        nudgeSelection(e.key, e.shiftKey, e.ctrlKey);
    }
});

// ── Ink and width ──────────────────────────────────────────────────────────
// Both are kept for the next capture, which is a new page each time.
const colorDots = [...document.querySelectorAll('.color-dot')];
const sizeItems = [...document.querySelectorAll('.size')];
const sizeGroup = document.getElementById('size-group');
const sizeBtn = document.getElementById('size-btn');
const sizeNow = document.getElementById('size-now');
const currentColor = document.getElementById('current-color');
const undoBtn = document.getElementById('btn-undo');
const redoBtn = document.getElementById('btn-redo');
const closeColors = dropdown(document.getElementById('color-toggle'), document.getElementById('color-group'));
const closeSizes = dropdown(sizeBtn, document.getElementById('size-panel'));
const STORE = 'captureTools';

// What the bar says about the tools: the ink and the width in use, readable without opening
// anything, and whether there is a step to take back.
function syncTools() {
    const writing = state.activeTool === 'text';
    currentColor.style.background = state.selectedColor;
    colorDots.forEach(d => d.classList.toggle('active', d.dataset.color === state.selectedColor));
    sizeNow.className = 'stroke ' + state.size;
    sizeItems.forEach(b => b.classList.toggle('active', b.dataset.size === state.size));
    sizeGroup.classList.toggle('sizes-writing', writing);
    sizeBtn.dataset.tip = sizeBtn.ariaLabel = writing ? t('Büyüklük') : t('Kalınlık');
    undoBtn.disabled = !state.history.length;
    redoBtn.disabled = !state.undone.length;
}

function choose(patch) {
    Object.assign(state, patch);
    usePen();
    if (textInputContainer.style.display === 'flex') styleTextBox();
    syncTools();
    try {
        localStorage.setItem(STORE, JSON.stringify({ color: state.selectedColor, size: state.size }));
    } catch (e) { /* a convenience */ }
}

// For a new selection: nothing drawn yet, and the ink and the width as they were left, which
// may have been on another monitor.
function startTools() {
    closeColors();
    closeSizes();
    state.undone = [];
    try {
        const { color, size } = JSON.parse(localStorage.getItem(STORE));
        if (colorDots.some(d => d.dataset.color === color)) state.selectedColor = color;
        if (size in SIZES) state.size = size;
    } catch (e) { /* nothing kept yet */ }
    usePen();
    syncTools();
}

colorDots.forEach(d => {
    d.style.background = d.dataset.color;
    d.addEventListener('click', () => { choose({ selectedColor: d.dataset.color }); closeColors(); });
});
sizeItems.forEach(b => b.addEventListener('click', () => { choose({ size: b.dataset.size }); closeSizes(); }));
startTools();

// ── Loupe (pixel magnifier) ────────────────────────────────────────────────
// Zoomed view of the pixels around the cursor + physical coordinates + the color
// under the crosshair. Shown while picking/adjusting the region (before a selection
// exists, while dragging one out, and while resizing); hidden once the selection is
// settled so it never covers the toolbar/annotation phase.
const LOUPE_W = 136, LOUPE_H = 104; // the magnified area on screen (px), as in snipper.css
const LOUPE_ZOOM = 8;               // one pixel of the screen becomes 8

const loupe = document.getElementById('loupe');
const loupeCanvas = document.getElementById('loupe-canvas');
const loupeCtx = loupeCanvas.getContext('2d', { willReadFrequently: true });
const loupeSwatch = document.getElementById('loupe-swatch');
const loupeHexText = document.getElementById('loupe-hex');
const loupePos = document.getElementById('loupe-pos');
const LOUPE_LINE = token('--capture-line');
const LOUPE_HALO = token('--capture-halo');

let loupeHex = ''; // the colour under the crosshair right now
let loupeFlash = null;

// "Copied", in the hint's place, for a moment after pressing C.
function flashCopied() {
    clearTimeout(loupeFlash);
    loupe.classList.add('copied');
    loupeFlash = setTimeout(() => loupe.classList.remove('copied'), 900);
}

function hideLoupe() { loupe.style.display = 'none'; }

function updateLoupe(cx, cy) {
    // Visible while choosing/adjusting the region; hidden after it settles. In colour-pick
    // mode it IS the tool, so it stays up the whole time.
    const relevant = state.colorMode || !state.selectionRect || state.isSelecting || state.isResizing;
    if (!relevant || !document.body.classList.contains('ready')) { hideLoupe(); return; }

    const sx = state.scaleX != null ? state.scaleX : state.dpr;
    const sy = state.scaleY != null ? state.scaleY : state.dpr;
    const dpr = window.devicePixelRatio || 1;
    const px = Math.round(cx * sx), py = Math.round(cy * sy);

    // Drawn at the screen's own resolution, or a 150 % display blurs the pixels it is there
    // to show. The pixel under the pointer is the cell in the middle.
    const w = Math.round(LOUPE_W * dpr), h = Math.round(LOUPE_H * dpr);
    if (loupeCanvas.width !== w || loupeCanvas.height !== h) {
        loupeCanvas.width = w;
        loupeCanvas.height = h;
    }
    const left = Math.round((w - LOUPE_ZOOM) / 2), top = Math.round((h - LOUPE_ZOOM) / 2);
    const cols = Math.ceil(left / LOUPE_ZOOM), rows = Math.ceil(top / LOUPE_ZOOM);
    loupeCtx.imageSmoothingEnabled = false;
    loupeCtx.clearRect(0, 0, w, h); // past the edge of the screen: the loupe's own surface
    loupeCtx.drawImage(
        canvas,
        px - cols, py - rows, cols * 2 + 1, rows * 2 + 1,
        left - cols * LOUPE_ZOOM, top - rows * LOUPE_ZOOM,
        (cols * 2 + 1) * LOUPE_ZOOM, (rows * 2 + 1) * LOUPE_ZOOM
    );

    // The row and the column of that pixel, tinted, and the pixel itself in the two tones
    // of the selection frame.
    loupeCtx.globalAlpha = 0.28;
    loupeCtx.fillStyle = LOUPE_LINE;
    loupeCtx.fillRect(left, 0, LOUPE_ZOOM, h);
    loupeCtx.fillRect(0, top, left, LOUPE_ZOOM);
    loupeCtx.fillRect(left + LOUPE_ZOOM, top, w - left - LOUPE_ZOOM, LOUPE_ZOOM);
    loupeCtx.globalAlpha = 1;
    const line = Math.max(1, Math.round(dpr));
    loupeCtx.lineWidth = line;
    loupeCtx.strokeStyle = LOUPE_LINE;
    loupeCtx.strokeRect(left - line / 2, top - line / 2, LOUPE_ZOOM + line, LOUPE_ZOOM + line);
    loupeCtx.strokeStyle = LOUPE_HALO;
    loupeCtx.strokeRect(left - line * 1.5, top - line * 1.5, LOUPE_ZOOM + line * 3, LOUPE_ZOOM + line * 3);

    // Colour under the crosshair, read from the screenshot layer — the same source the
    // click copies from, so the label can never disagree with what lands on the clipboard.
    loupeHex = sampleHexAt(cx, cy);
    loupeSwatch.style.background = loupeHex || 'transparent';
    loupeHexText.textContent = loupeHex;
    loupePos.textContent = px + ', ' + py;

    // Offset from the cursor; flip to the other side near screen edges.
    loupe.style.display = 'block';
    const OFF = 22, EDGE = 8, boxW = loupe.offsetWidth, boxH = loupe.offsetHeight;
    loupe.style.left = (cx + OFF + boxW + EDGE > window.innerWidth ? cx - OFF - boxW : cx + OFF) + 'px';
    loupe.style.top = (cy + OFF + boxH + EDGE > window.innerHeight ? cy - OFF - boxH : cy + OFF) + 'px';
}

window.addEventListener('mousemove', (e) => {
    if (fullButton.contains(e.target)) hideLoupe(); // it would cover the button's label
    else updateLoupe(e.clientX, e.clientY);
}, { passive: true });
window.addEventListener('mouseup', () => { if (state.selectionRect) hideLoupe(); });


// Toolbar labels are drawn in-page — the native tooltip is invisible behind an
// always-on-top overlay. See ../shared/overlay-tooltip.js.
window.CopyBoardOverlayTooltip.init('.toolbar, .text-input-container');
