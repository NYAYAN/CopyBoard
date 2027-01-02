const t = (s, v) => (typeof window !== 'undefined' && window.CopyBoardI18n ? window.CopyBoardI18n.t(s, v) : s);
// Large screenshot viewer: shows one full-resolution capture in its own resizable
// window. The main process sends 'viewer-list' (filmstrip thumbnails) and
// 'viewer-image' (data URL + meta) on open and on every navigation.
//
// The stage also carries an annotation layer: a canvas parked on top of the rendered
// image at the image's NATIVE pixel size, so what gets copied is marked up at full
// resolution rather than at whatever size the window happens to be. Annotations are
// kept as vector ops, not pixels (marks.js) — that's what makes undo cheap and lets each
// image keep its own drawing while the user pages through the gallery.

const stage = document.getElementById('viewer-stage');
const img = document.getElementById('viewer-img');
const canvas = document.getElementById('viewer-canvas');
const ctx = canvas.getContext('2d');
const title = document.getElementById('viewer-title');
const strip = document.getElementById('viewer-strip');
const prevBtn = document.getElementById('nav-prev');
const nextBtn = document.getElementById('nav-next');
const cropBtn = document.getElementById('crop-btn');
const toolGroup = document.getElementById('tool-group');
const inkBtn = document.getElementById('ink-btn');
const inkNow = document.getElementById('ink-now');
const colorGroup = document.getElementById('color-group');
const sizeGroup = document.getElementById('size-group');
const sizeBtn = document.getElementById('size-btn');
const sizeNow = document.getElementById('size-now');
const sizePanel = document.getElementById('size-panel');
const undoBtn = document.getElementById('undo-btn');
const redoBtn = document.getElementById('redo-btn');
const clearBtn = document.getElementById('clear-btn');
const drawFrame = document.getElementById('draw-frame');
const pickLayer = document.getElementById('pick');
const pickFrame = document.getElementById('pick-frame');
const marksBtn = document.getElementById('marks-btn');
const marksCount = document.getElementById('marks-count');
const marksPanel = document.getElementById('marks-panel');
const textWrap = document.getElementById('text-wrap');
const textInput = document.getElementById('text-input');
const cropBar = document.getElementById('crop-bar');
const colorTag = document.getElementById('color-tag');
const deleteAsk = document.getElementById('delete-ask');
const copyLabel = document.getElementById('copy-label');
const zoomBtn = document.getElementById('zoom-btn');
const zoomLabel = document.getElementById('zoom-label');
const zoomOutBtn = document.getElementById('zoom-out');
const zoomInBtn = document.getElementById('zoom-in');
const minBtn = document.getElementById('min-btn');
const maxBtn = document.getElementById('max-btn');

let shotId = null;
let shot = null;   // what main sent about it: the file as a data URL, its size, its time
let stripKey = ''; // id fingerprint of the rendered strip — skip rebuilds when unchanged

// Committed marks are rasterised once onto an offscreen canvas, so dragging a mark only
// repaints that mark instead of the whole stack.
const base = document.createElement('canvas');
const bctx = base.getContext('2d');

const COLORS = ['#ff3b30', '#ff9f0a', '#ffd60a', '#32d74b', '#0a84ff', '#ffffff', '#000000'];
const COLOR_NAMES = ['Kırmızı', 'Turuncu', 'Sarı', 'Yeşil', 'Mavi', 'Beyaz', 'Siyah'];
const SIZES = { thin: 2, med: 3.5, thick: 6, max: 10 };
const FONT_STACK = '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
// The selection frame and its size label, the same as on the capture overlays.
const { token, pixelate, dropdown } = window.CopyBoardCaptureUI;
const Marks = window.ViewerMarks;
const MIN_CROP = 5; // image px — anything smaller is a click, not a selection

let doc = Marks.start(); // the drawing on the picture on screen, and the way back and forth
const docs = new Map();  // shot id -> its doc, so ←/→ doesn't throw a drawing away
let active = null;   // the mark being drawn, or the crop region being dragged
let selected = null; // the mark picked up with the pointer
let moving = null;   // while `selected` is being dragged, or one of its handles: see grasp()
let pointed = null;  // the mark whose line in the list is under the pointer
let crop = null;     // [x, y, w, h] in image px: copy this region instead of the whole shot
let textAt = null;   // image-space anchor of the open text box

// What a press on the picture does: 'draw', 'crop', 'color' or, with nothing in hand, null: the
// pointer picks up a mark, and where there is none the picture zooms. Cropping and picking a
// colour end by themselves, and go back to drawing if that is where they came from.
let mode = null;
let modeAfter = null;

let tool = 'pen'; // in hand while drawing; otherwise the one that was last
let sizeKey = 'med';
const inks = { mark: COLORS[0], highlight: COLORS[2] }; // a highlighter starts out yellow
let likeLast = false; // a number was resized: the next is as large as the last, until a size is chosen
const inkKey = () => (tool === 'highlight' ? 'highlight' : 'mark');

function fmtTime(iso) {
    try {
        return new Date(iso).toLocaleString('tr-TR', {
            day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit'
        });
    } catch (e) {
        return '';
    }
}

// PNG weight on disk, in the same decimal notation as the rest of the UI.
function fmtSize(bytes) {
    if (typeof bytes !== 'number' || bytes < 0) return '';
    if (bytes < 1024) return bytes + ' B';
    const kb = bytes / 1024;
    // Compare the ROUNDED value, or 1048575 B prints as "1024 KB".
    if (Math.round(kb) < 1024) return Math.round(kb) + ' KB';
    return (kb / 1024).toFixed(1).replace('.', ',') + ' MB';
}

// Title bar: dimensions and file size as chips (what you'd actually check before
// pasting), then the capture time and the position in the gallery.
function renderTitle() {
    title.innerHTML = '';
    const part = (cls, text) => {
        if (!text) return;
        const el = document.createElement('span');
        el.className = cls;
        el.textContent = text;
        title.appendChild(el);
    };
    const { view } = doc.now;
    const [w, h] = view ? Marks.sizeOf(view) : [shot.w, shot.h];
    part('ti-chip ti-dim', `${w} × ${h}`);
    if (!view) part('ti-chip', fmtSize(shot.size)); // the file's weight, not the cut-out part's
    part('ti-time', fmtTime(shot.timestamp));
    if (shot.pos && shot.total) part('ti-chip ti-pos', `${shot.pos} / ${shot.total}`);
}

// ── Zoom ─────────────────────────────────────────────────────────────────────
// zoom === 0 means "fit the window" (the CSS does it); any other value is an explicit
// scale, applied as a pixel width so the stage can scroll around it. The annotation
// canvas needs no special handling — layoutCanvas() tracks the image's rendered box,
// whatever produced it.
const ZOOM_MAX = 8;
const ZOOM_MIN = 0.1;
const ZOOM_STEP = 1.25;
let zoom = 0;

// The stage's own gutter, taken off the element rather than repeated here. clientWidth
// counts padding, so every "how much room is there" question has to subtract it — get
// that wrong and fit mode reports a scale the picture cannot actually reach.
const STAGE_PAD = parseFloat(getComputedStyle(stage).paddingTop) || 0;
const stageRoom = () => ({
    w: stage.clientWidth - STAGE_PAD * 2,
    h: stage.clientHeight - STAGE_PAD * 2
});

// What fit mode is actually showing right now — the number the % readout compares
// against, and the scale the zoom snaps back to when it lands on top of it.
function fitScale() {
    if (!img.naturalWidth) return 1;
    const room = stageRoom();
    return Math.min(1, room.w / img.naturalWidth, room.h / img.naturalHeight);
}

const currentScale = () => (zoom || fitScale());

function applyZoom() {
    if (zoom) {
        stage.classList.add('zoomed');
        img.style.width = Math.round(img.naturalWidth * zoom) + 'px';
        img.style.height = 'auto';
    } else {
        stage.classList.remove('zoomed');
        img.style.width = '';
        img.style.height = '';
    }
    // Below fit, a click makes the picture BIGGER — the zoom-out cursor would lie.
    stage.classList.toggle('shrunk', !!zoom && zoom < fitScale());
    layoutCanvas();
    paint(); // crop chrome is sized in inverse display scale
    updateZoomLabel();
}

// anchor: a viewport point to keep still (the cursor), so zooming goes where you look.
function setZoom(next, anchor) {
    const fit = fitScale();
    let target;
    if (next === 0) {
        target = 0; // an explicit "fit the window"
    } else {
        const clamped = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, next));
        // Landing on fit IS fit: don't leave a scrollable stage showing exactly what
        // fitting shows. Passing through it, in either direction, is allowed.
        target = Math.abs(clamped - fit) < fit * 0.01 ? 0 : clamped;
    }
    if (target === zoom) return;
    commitText(); // the box does not move with the picture

    const before = img.getBoundingClientRect();
    const ax = anchor ? anchor.x : before.left + before.width / 2;
    const ay = anchor ? anchor.y : before.top + before.height / 2;
    // Where the anchor sits on the image itself, 0..1
    const fx = before.width ? (ax - before.left) / before.width : 0.5;
    const fy = before.height ? (ay - before.top) / before.height : 0.5;

    zoom = target;
    applyZoom();

    if (zoom) {
        const after = img.getBoundingClientRect();
        stage.scrollLeft += (after.left + fx * after.width) - ax;
        stage.scrollTop += (after.top + fy * after.height) - ay;
        layoutCanvas();
    }
}

// The header readout. Derived from the scale we asked for, never measured off the
// element box: with object-fit: contain the box can be larger than the painted image,
// and an early cut of this read 124% on an image that was plainly fitted.
function updateZoomLabel() {
    const scale = scaleNow();
    if (zoomingGrid()) {
        // Three things can be true of a grid: every pane fitted (fit is a different
        // percentage in each, so the word IS the readout), every pane on one scale, or —
        // once a single picture has been zoomed on its own — no shared number at all.
        const g = gridZoom();
        zoomLabel.textContent = g === null ? t('Karışık') : g ? Math.round(g * 100) + '%' : t('Sığdır');
        zoomBtn.classList.toggle('on', g !== 0); // lit unless every pane is fitted
    } else {
        zoomLabel.textContent = Math.round(scale * 100) + '%';
        zoomBtn.classList.toggle('on', !!zoom); // lit only while the zoom is the user's
    }
    zoomOutBtn.disabled = scale <= ZOOM_MIN * 1.001;
    zoomInBtn.disabled = scale >= ZOOM_MAX * 0.999;
}

// One zoom control, two things it can be pointed at: the stage's single picture, or every
// pane of the comparison at once. Everything that zooms — the ± buttons, the readout, the
// keys, ctrl+wheel, a click on a picture — goes through these three, so this is the only
// place that has to know which of the two is on screen.
const zoomingGrid = () => cmpState === 'show';
const manualZoom = () => (zoomingGrid() ? (gridZoom() || 0) : zoom);
// Where a ± step starts from in the grid: pane 1, the leftmost one. When the panes hold
// different scales there is no other honest choice, and stepping from it lands them all on
// the same one — which is what the control that moves them together is for.
const scaleNow = () => (zoomingGrid() ? paneScale(picked.find(id => cmpPanes.has(id))) : currentScale());
const zoomTo = (next, anchor) => (zoomingGrid() ? setCompareZoom(next, anchor) : setZoom(next, anchor));

// The buttons act on one picture on the stage and on every pane in the grid, so the
// tooltips are swapped with the mode. Written through t() rather than read off the markup:
// this runs before shared/i18n.js has translated the document.
function setZoomScopeTips(grid) {
    const out = grid ? t('Tümünü uzaklaştır') : t('Uzaklaştır (Ctrl/Cmd −)');
    const zin = grid ? t('Tümünü yakınlaştır') : t('Yakınlaştır (Ctrl/Cmd +)');
    zoomOutBtn.title = zoomOutBtn.ariaLabel = out;
    zoomInBtn.title = zoomInBtn.ariaLabel = zin;
    zoomBtn.title = grid ? t('Tümü: gerçek boyut (%100) — tekrar tıkla: sığdır')
        : t('Gerçek boyut (%100) — tekrar tıkla: sığdır');
}

// Click still toggles the two useful extremes — fit and actual size.
function toggleActualSize(anchor) {
    zoomTo(manualZoom() ? 0 : 1, anchor);
}

// The header button always goes to 1:1 first, whatever the current scale — that's the
// number on it. Only when 1:1 is already on screen does it hand back fit.
function zoomButtonClick() {
    zoomTo(Math.abs(scaleNow() - 1) < 0.005 ? 0 : 1);
}

function updateZoomable() {
    const room = stageRoom();
    stage.classList.toggle('zoomable', img.naturalWidth > room.w || img.naturalHeight > room.h);
}

function markActiveThumb() {
    let current = null;
    strip.querySelectorAll('.strip-item').forEach(el => {
        const on = el.dataset.id === shotId;
        el.classList.toggle('active', on);
        if (on) current = el;
    });
    if (current) current.scrollIntoView({ inline: 'center', block: 'nearest', behavior: 'smooth' });
}

// ── Annotation geometry ──────────────────────────────────────────────────────

// Stroke weights are relative to the image's own resolution: a "medium" line has to
// read the same on a 400px snip and on a 4K capture.
function unit() {
    return Math.max(1, Math.min(img.naturalWidth, img.naturalHeight) / 500);
}

function strokeWidth(key = sizeKey) {
    return SIZES[key] * unit();
}

const textPx = (size) => Math.round(size * 4);

// Rendered pixels per image pixel — the text box mirrors the canvas font through it.
function displayScale() {
    const r = img.getBoundingClientRect();
    return img.naturalWidth ? r.width / img.naturalWidth : 1;
}

// Keep the canvas exactly over the rendered image. Offsets are content-relative (the
// stage scrolls when zoomed), so they survive scrolling without being recomputed.
function layoutCanvas() {
    const ir = img.getBoundingClientRect();
    const sr = stage.getBoundingClientRect();
    const box = {
        left: (ir.left - sr.left + stage.scrollLeft) + 'px',
        top: (ir.top - sr.top + stage.scrollTop) + 'px',
        width: ir.width + 'px',
        height: ir.height + 'px'
    };
    Object.assign(canvas.style, box);
    Object.assign(drawFrame.style, box); // the frame tracks the same box
    Object.assign(pickLayer.style, { // and this one the gutter around it too
        left: (ir.left - sr.left + stage.scrollLeft - STAGE_PAD) + 'px',
        top: (ir.top - sr.top + stage.scrollTop - STAGE_PAD) + 'px',
        width: (ir.width + STAGE_PAD * 2) + 'px',
        height: (ir.height + STAGE_PAD * 2) + 'px'
    });
    layoutPick();
    layoutCropBar();
}

function pointAt(e) {
    const r = canvas.getBoundingClientRect();
    return [
        (e.clientX - r.left) * (canvas.width / r.width),
        (e.clientY - r.top) * (canvas.height / r.height)
    ];
}

function rectOf(s) {
    return [
        Math.min(s.from[0], s.to[0]), Math.min(s.from[1], s.to[1]),
        Math.abs(s.to[0] - s.from[0]), Math.abs(s.to[1] - s.from[1])
    ];
}

function drawArrow(c, s) {
    const [fx, fy] = s.from, [tx, ty] = s.to;
    const hl = Math.max(10, s.size * 3.5), a = Math.atan2(ty - fy, tx - fx);
    c.beginPath();
    c.moveTo(fx, fy);
    c.lineTo(tx, ty);
    c.lineTo(tx - hl * Math.cos(a - Math.PI / 6), ty - hl * Math.sin(a - Math.PI / 6));
    c.moveTo(tx, ty);
    c.lineTo(tx - hl * Math.cos(a + Math.PI / 6), ty - hl * Math.sin(a + Math.PI / 6));
    c.stroke();
}

function drawShape(c, s) {
    c.save();
    c.lineCap = 'round';
    c.lineJoin = 'round';
    c.strokeStyle = c.fillStyle = s.color;
    c.lineWidth = Marks.lineWidth(s);

    if (s.points) {
        // One path and one stroke, so a see-through line is not darker where it crosses itself.
        if (s.tool === 'highlight') { c.globalAlpha = 0.4; c.lineCap = 'butt'; }
        c.beginPath();
        s.points.forEach((p, i) => (i ? c.lineTo(p[0], p[1]) : c.moveTo(p[0], p[1])));
        if (s.points.length === 1) c.lineTo(s.points[0][0] + 0.1, s.points[0][1]); // a click leaves a dot
        c.stroke();
    } else if (s.tool === 'text') {
        const px = textPx(s.size);
        c.translate(s.x, s.y);
        c.rotate(s.turn * Math.PI / 2);
        c.font = px + 'px ' + FONT_STACK;
        c.textBaseline = 'top';
        s.text.split('\n').forEach((line, i) => c.fillText(line, 0, i * px * 1.25));
    } else if (s.tool === 'number') {
        c.translate(s.x, s.y);
        c.rotate(s.turn * Math.PI / 2);
        c.beginPath();
        c.arc(0, 0, s.r, 0, 2 * Math.PI);
        c.fill();
        c.fillStyle = Marks.inkOn(s.color);
        c.font = `600 ${s.r * (s.n > 9 ? 1 : 1.25)}px ${FONT_STACK}`;
        c.textAlign = 'center';
        // Centred on the digits themselves; the font's own middle leaves them a little high.
        const m = c.measureText(s.n);
        c.fillText(s.n, 0, (m.actualBoundingBoxAscent - m.actualBoundingBoxDescent) / 2);
    } else {
        const [x, y, w, h] = rectOf(s);
        if (s.tool === 'rect') c.strokeRect(x, y, w, h);
        else if (s.tool === 'circle') {
            c.beginPath();
            c.ellipse(x + w / 2, y + h / 2, w / 2, h / 2, 0, 0, 2 * Math.PI);
            c.stroke();
        } else if (s.tool === 'arrow') drawArrow(c, s);
        else if (s.tool === 'blur' && w >= 1 && h >= 1) {
            pixelate(c, [img, c.canvas], rectFromDrag(s), s.block); // what is drawn there goes too
        }
    }
    c.restore();
}

// A mark with the given line width. What is written is as large as its width says.
function sized(mark, size) {
    if (mark.tool === 'number') return { ...mark, size, r: size * 3 + unit() * 4 };
    if (mark.tool !== 'text') return { ...mark, size };
    const px = textPx(size), lines = mark.text.split('\n');
    ctx.save();
    ctx.font = px + 'px ' + FONT_STACK;
    const w = Math.max(...lines.map(line => ctx.measureText(line).width));
    ctx.restore();
    return { ...mark, size, w, h: lines.length * px * 1.25 };
}

// ── The mark in hand ─────────────────────────────────────────────────────────

// In px on screen: between a mark and the frame around it; a side of that frame with room for
// three handles; one with room to press between two of them; and the least that keeps two apart.
const PICK_GAP = 5, ROOMY = 76, CRAMPED = 34, FLAT = 24;

// The frame around the mark that was picked up, with its handles, or around the one the list
// points at. It goes around what can be seen of it: a handle outside the picture would be out
// of reach.
function layoutPick() {
    const mark = pointed || (moving ? moved() : selected);
    pickLayer.hidden = !mark;
    canvas.style.cursor = (moving && moving.cursor) || '';
    if (!mark) return;
    const s = displayScale();
    const [x, y, w, h] = Marks.onPicture(mark, base.width, base.height).map(v => v * s);
    const left = STAGE_PAD + x - PICK_GAP, top = STAGE_PAD + y - PICK_GAP;
    const wide = w + PICK_GAP * 2, high = h + PICK_GAP * 2;
    Object.assign(pickFrame.style, { left: left + 'px', top: top + 'px', width: wide + 'px', height: high + 'px' });
    pickFrame.dataset.handles = pointed ? 'none' : Marks.handles(mark);
    pickFrame.classList.toggle('narrow', wide < ROOMY);
    pickFrame.classList.toggle('short', high < ROOMY);
    pickFrame.classList.toggle('tiny', Math.max(wide, high) < CRAMPED || Math.min(wide, high) < FLAT);
    if (mark.tool !== 'arrow') return;
    for (const end of pickFrame.querySelectorAll('.end')) {
        const at = shownAt(mark[end.dataset.end]);
        end.style.left = (STAGE_PAD + at[0] * s - left) + 'px';
        end.style.top = (STAGE_PAD + at[1] * s - top) + 'px';
    }
}

// A point of a mark, or the nearest one that is still on the picture.
const shownAt = (p) => [base.width, base.height].map((most, i) => Math.max(0, Math.min(p[i], most)));

// What a press at p takes hold of: the mark that was picked up or, with `handle`, one of its
// handles. An edge or an end that lies outside the picture comes to where its handle is shown;
// what is written would change its size by that, so it is left as it is.
function grasp(p, handle) {
    if (!handle) return { press: p, from: p, to: p };
    const { end } = handle.dataset, way = end ? null : handle.dataset.way.split(',').map(Number);
    const [x, y, w, h] = Marks.bounds(selected);
    const real = end ? selected[end] : [way[0] < 0 ? x : x + w, way[1] < 0 ? y : y + h];
    const shown = Marks.handles(selected) === 'corners' ? real : shownAt(real);
    const from = p.map((v, i) => v + real[i] - shown[i]);
    return { press: p, from, to: p, end, way, cursor: getComputedStyle(handle).cursor };
}

// The mark as it is being dragged: to another place, or by a handle to another size.
function moved() {
    const { press, from, to, end, way, keep } = moving;
    if (to === press) return selected; // not dragged yet
    const drag = [to[0] - from[0], to[1] - from[1]];
    if (end) return { ...selected, [end]: selected[end].map((v, i) => v + drag[i]) };
    if (!way) return Marks.shift(selected, ...drag);
    if (Marks.handles(selected) !== 'corners') {
        return Marks.stretch(selected, way, drag, { keep, least: 8 / displayScale() });
    }
    const times = Marks.growth(Marks.bounds(selected).slice(2), way, drag);
    const size = selected.tool === 'number' ? (selected.r * times - unit() * 4) / 3 : selected.size * times;
    return Marks.pin(sized(selected, Math.max(unit(), size)), selected, way);
}

// ── Crop region ──────────────────────────────────────────────────────────────

// Chrome (border, readout) is drawn in image pixels but has to LOOK the same size
// whatever the zoom, so everything is scaled by the inverse of the display scale.
function drawCropOverlay(c, rect) {
    const [x, y, w, h] = rect;
    const px = 1 / displayScale();
    c.save();
    c.fillStyle = token('--capture-dim');
    c.beginPath();
    c.rect(0, 0, canvas.width, canvas.height);
    c.rect(x, y, w, h);
    c.fill('evenodd'); // dim everything except the selection
    if (w >= 1 && h >= 1) {
        // Two tones, just outside the region; along an edge of the picture there is no
        // outside, so there the frame comes in.
        const x0 = Math.max(0, x - 3 * px), y0 = Math.max(0, y - 3 * px);
        const x1 = Math.min(canvas.width, x + w + 3 * px), y1 = Math.min(canvas.height, y + h + 3 * px);
        const ring = (colour, inset, width) => {
            c.strokeStyle = colour;
            c.lineWidth = width * px;
            c.strokeRect(x0 + inset * px, y0 + inset * px, x1 - x0 - 2 * inset * px, y1 - y0 - 2 * inset * px);
        };
        ring(token('--capture-halo'), 0.5, 1);
        ring(token('--capture-line'), 2, 2);

        const label = `${Math.round(w)} × ${Math.round(h)}`;
        const pad = 8 * px, bh = 23 * px, r = 6 * px;
        c.font = `600 ${12 * px}px ${FONT_STACK}`;
        const bw = c.measureText(label).width + pad * 2;
        const lx = Math.max(0, Math.min(x - 2 * px, canvas.width - bw));
        const above = y - bh - 9 * px;
        const ly = above < 0 ? y + 12 * px : above; // flip inside at the top edge
        c.fillStyle = token('--capture-tag');
        c.beginPath();
        c.moveTo(lx + r, ly);
        c.arcTo(lx + bw, ly, lx + bw, ly + bh, r);
        c.arcTo(lx + bw, ly + bh, lx, ly + bh, r);
        c.arcTo(lx, ly + bh, lx, ly, r);
        c.arcTo(lx, ly, lx + bw, ly, r);
        c.fill();
        c.fillStyle = token('--capture-tag-text');
        c.textBaseline = 'middle';
        c.fillText(label, lx + pad, ly + bh / 2);
    }
    c.restore();
}

function rectFromDrag(s) {
    const [x, y, w, h] = rectOf(s);
    // The pointer keeps reporting past the image while captured — keep the region inside.
    const x0 = Math.round(Math.max(0, Math.min(x, canvas.width)));
    const y0 = Math.round(Math.max(0, Math.min(y, canvas.height)));
    return [x0, y0, Math.round(Math.min(w, canvas.width - x0)), Math.round(Math.min(h, canvas.height - y0))];
}

function setCrop(rect) {
    crop = rect && rect[2] >= MIN_CROP && rect[3] >= MIN_CROP ? rect : null;
    copyLabel.textContent = crop ? t('Alanı Kopyala') : t('Kopyala');
    layoutCropBar();
    paint();
}

// Park the action bar just under the selection, right-aligned, always inside the image.
function layoutCropBar() {
    stage.classList.toggle('cropped', !!crop);
    if (!crop) { cropBar.hidden = true; return; }
    cropBar.hidden = false;
    const [x, y, w, h] = crop;
    const s = displayScale();
    const ir = img.getBoundingClientRect(), sr = stage.getBoundingClientRect();
    const ox = ir.left - sr.left + stage.scrollLeft;
    const oy = ir.top - sr.top + stage.scrollTop;
    const gap = 8;
    let left = ox + (x + w) * s - cropBar.offsetWidth;
    let top = oy + (y + h) * s + gap;
    if (top + cropBar.offsetHeight > oy + ir.height) top = oy + (y + h) * s - cropBar.offsetHeight - gap;
    cropBar.style.left = Math.max(ox, Math.min(left, ox + ir.width - cropBar.offsetWidth)) + 'px';
    cropBar.style.top = Math.max(oy, top) + 'px';
}

// Keeps the region and lets go of the rest of the picture.
function applyCrop() {
    if (!crop) return;
    const [x, y, w, h] = crop;
    const marks = doc.now.marks.map(m => Marks.shift(m, -x, -y));
    change({ view: Marks.cut(view(), crop), marks: marks.filter(m => Marks.onPicture(m, w, h).every((v, i) => i < 2 || v > 0)) });
}

// Visible layer = everything committed + whatever is being dragged right now.
function paint() {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(base, 0, 0);
    if (active && active.tool !== 'crop') drawShape(ctx, active);
    if (moving) drawShape(ctx, moved());
    layoutPick();
    const region = active && active.tool === 'crop' ? rectFromDrag(active) : crop;
    if (region) drawCropOverlay(ctx, region);
}

// Rebuild the committed layer from the marks (undo, clear, image swap). One that is being
// dragged is drawn by paint(), where it is going.
function repaint() {
    bctx.clearRect(0, 0, base.width, base.height);
    for (const m of doc.now.marks) if (!moving || m !== selected) drawShape(bctx, m);
    undoBtn.disabled = !doc.past.length;
    redoBtn.disabled = !doc.next.length;
    clearBtn.disabled = !edited();
    syncMarks();
    paint();
}

// ── Steps ────────────────────────────────────────────────────────────────────
// Everything done to a picture is a step (marks.js): a mark drawn, moved or deleted, the
// picture cut or turned. The file itself is never touched.

const view = () => doc.now.view || Marks.whole(base.width, base.height);
const edited = () => doc.now.marks.length > 0 || !!doc.now.view;

// To another state of this picture, forwards or back.
function go(next) {
    if (next === doc || active || moving) return;
    const was = doc.now.view;
    doc = next;
    docs.set(shotId, doc);
    if (!doc.now.marks.includes(selected)) selected = null;
    syncInks();
    if (doc.now.view === was) repaint();
    else showPicture();
}

const change = (patch) => go(Marks.change(doc, patch));
const addMark = (mark) => change({ marks: [...doc.now.marks, mark] });
const undo = () => go(Marks.undo(doc));
const redo = () => go(Marks.redo(doc));

// The mark that was picked up becomes `mark`, or goes when there is none.
function replaceSelected(mark) {
    const was = selected;
    change({ marks: doc.now.marks.flatMap(m => (m === was ? (mark ? [mark] : []) : [m])) });
    pick(mark || null);
}

function pick(mark) {
    selected = mark;
    syncInks();
    paint();
}

// Puts the picture on the stage the way `doc` has it: the file as it is, or the part of it
// that was kept, the way up it was turned. Its load event brings the canvas and the marks.
let loading = false;
let asked = 0;   // counts them, so one that took long does not replace a later one
let arrived = 0; // which of them the <img> holds
async function showPicture() {
    const mine = ++asked, { view: part } = doc.now;
    let src = shot.dataUrl;
    loading = true;
    if (crop) setCrop(null);
    if (part) {
        const file = new Image();
        await new Promise(done => { file.onload = file.onerror = done; file.src = src; });
        const out = document.createElement('canvas');
        [out.width, out.height] = Marks.sizeOf(part);
        const c = out.getContext('2d');
        c.imageSmoothingEnabled = false;
        c.setTransform(...Marks.matrix(part));
        c.drawImage(file, part.x, part.y, part.w, part.h, 0, 0, part.w, part.h);
        const png = await new Promise(done => out.toBlob(done));
        if (mine !== asked) return;
        if (!png) { // larger than a canvas may be: leave the picture as it was
            console.error(`[viewer] ${out.width} × ${out.height} could not be made`);
            loading = false;
            undo();
            return;
        }
        src = URL.createObjectURL(png);
    }
    const was = img.src;
    arrived = mine;
    img.src = src;
    if (was.startsWith('blob:')) URL.revokeObjectURL(was);
}

// Once the picture on the stage is the one `doc` describes.
async function settled() {
    while (loading) {
        await new Promise(done => ['load', 'error'].forEach(type => img.addEventListener(type, done, { once: true })));
    }
}

// ── The pointer: nothing in hand ─────────────────────────────────────────────
// It picks up what was drawn; a click anywhere else on the picture zooms. So the canvas takes
// the mouse only over a mark (.over). Everywhere else the picture under it does. While pictures
// are being chosen to compare, a click on this one zooms wherever it lands.

const atRest = () => !mode && !moving && cmpState === 'off';
let clickZooms = true;

stage.addEventListener('pointermove', (e) => {
    stage.classList.toggle('over', !!moving || (atRest() && !!markUnder(pointAt(e))));
});

// On the way down to the canvas: taking a colour there ends its mode, and that press is not
// one of these.
stage.addEventListener('pointerdown', (e) => {
    clickZooms = true;
    if (!atRest() || loading || e.button !== 0 || onScrollbar(e)) return;
    const p = pointAt(e), handle = e.target.closest('.resize-handle');
    const mark = handle ? selected : markUnder(p);
    clickZooms = !mark && !selected; // a press that lets go of a mark does only that
    pick(mark);
    stage.classList.toggle('over', !!mark); // a finger presses without having been over it
    if (!mark) return;
    canvas.setPointerCapture(e.pointerId);
    moving = grasp(p, handle);
    repaint();
}, true);

function onScrollbar(e) {
    const r = stage.getBoundingClientRect();
    return e.clientX >= r.left + stage.clientWidth || e.clientY >= r.top + stage.clientHeight;
}

// ── Drawing input ────────────────────────────────────────────────────────────

canvas.addEventListener('pointerdown', (e) => {
    if (!mode || loading || e.button !== 0) return;
    const p = pointAt(e);
    if (mode === 'color') { takeColor(p); return; }
    // preventDefault keeps the default focus shift from immediately blurring (and so
    // closing) the text box we're about to open.
    if (mode === 'draw' && tool === 'text') { e.preventDefault(); openTextBox(p, e); return; }
    commitText();
    canvas.setPointerCapture(e.pointerId);
    if (mode === 'crop') {
        cropBar.hidden = true; // out of the way until the drag lands
        active = { tool: 'crop', from: p, to: p };
    } else {
        const ink = { tool, color: inks[inkKey()], size: strokeWidth() };
        if (tool === 'pen' || tool === 'highlight') active = { ...ink, points: [p] };
        else if (tool === 'number') {
            const last = likeLast && doc.now.marks.filter(m => m.tool === 'number').pop();
            active = sized({ ...ink, x: p[0], y: p[1], n: Marks.nextNumber(doc.now.marks), turn: 0 }, (last || ink).size);
        } else active = { ...ink, from: p, to: p, block: 10 * unit() };
    }
    paint();
});

canvas.addEventListener('pointermove', (e) => {
    const p = pointAt(e);
    if (mode === 'color') { showColor(p, e); return; }
    if (moving) Object.assign(moving, { to: p, keep: e.shiftKey });
    else if (!active) return;
    else if (active.points) {
        // Shift draws a straight line: any way with the pen, along the writing with the
        // highlighter.
        if (e.shiftKey) active.points = [active.points[0], active.tool === 'pen' ? p : [p[0], active.points[0][1]]];
        else active.points.push(p);
    } else if (active.tool === 'number') {
        [active.x, active.y] = p; // placed where it is let go
    } else {
        // Shift locks a square / circle, same as the snipper.
        active.to = e.shiftKey && (active.tool === 'rect' || active.tool === 'circle') ? squared(active.from, p) : p;
    }
    paint();
});

function squared([x, y], p) {
    const dx = p[0] - x, dy = p[1] - y;
    const side = Math.max(Math.abs(dx), Math.abs(dy));
    return [x + (dx < 0 ? -side : side), y + (dy < 0 ? -side : side)];
}

// The mark under an image point. Thin lines are hard to hit: 6 screen px beside one will do.
// The one that was picked up can be taken by any part of the box it is shown in.
const markUnder = (p) => Marks.markAt(doc.now.marks, p, 6 / displayScale())
    || (selected && Marks.inside(selected, p) ? selected : null);

// Smaller than this on both sides is a click, not a drag. It would leave something too small
// to see, except with the pen (a dot) and the number (that is all it takes).
const CLICK = 3;
function isClick(s) {
    if (s.tool === 'pen' || s.tool === 'number') return false;
    const points = s.points || [s.from, s.to];
    return [0, 1].every(i => Math.max(...points.map(p => p[i])) - Math.min(...points.map(p => p[i])) < CLICK);
}

function endStroke() {
    if (moving) {
        const { press, to, way } = moving, mark = moved();
        const click = Math.hypot(to[0] - press[0], to[1] - press[1]) * displayScale() < CLICK;
        moving = null;
        if (click) { repaint(); return; }
        if (way && mark.tool === 'number') likeLast = true; // the numbers on a picture belong together
        replaceSelected(mark);
        return;
    }
    if (!active) return;
    const s = active;
    active = null;
    // Crop isn't an annotation — it never lands among the marks. A drag too small to be a
    // real selection reads as a click, which drops the region.
    if (s.tool === 'crop') setCrop(rectFromDrag(s));
    else if (isClick(s)) paint();
    else addMark(s);
}

canvas.addEventListener('pointerup', endStroke);
canvas.addEventListener('pointercancel', endStroke);
canvas.addEventListener('pointerleave', () => { colorTag.hidden = true; });

// ── Picking a colour ─────────────────────────────────────────────────────────
// Read from the picture itself, whatever is drawn over it.

const probe = document.createElement('canvas');
probe.width = probe.height = 1;
const probeCtx = probe.getContext('2d', { willReadFrequently: true });

function colorAt(p) {
    const at = (v, size) => Math.max(0, Math.min(Math.floor(v), size - 1));
    probeCtx.clearRect(0, 0, 1, 1);
    probeCtx.drawImage(img, at(p[0], img.naturalWidth), at(p[1], img.naturalHeight), 1, 1, 0, 0, 1, 1);
    const [r, g, b] = probeCtx.getImageData(0, 0, 1, 1).data;
    return '#' + [r, g, b].map(v => v.toString(16).padStart(2, '0')).join('');
}

function showColor(p, e) {
    const hex = colorAt(p);
    document.getElementById('color-tag-dot').style.background = hex;
    document.getElementById('color-tag-hex').textContent = hex;
    colorTag.hidden = false;
    // Below and right of the pointer, or on its other side where the window ends.
    const beside = (at, size, room) => (at + 18 + size > room - 4 ? at - 18 - size : at + 18);
    colorTag.style.left = beside(e.clientX, colorTag.offsetWidth, window.innerWidth) + 'px';
    colorTag.style.top = beside(e.clientY, colorTag.offsetHeight, window.innerHeight) + 'px';
}

function takeColor(p) {
    window.api.sendCopyColor(colorAt(p)); // main says "copied"
    setMode(modeAfter);
}

// ── Text tool ────────────────────────────────────────────────────────────────

// How much higher the canvas sets a line than the text box does: the canvas hangs it from
// the top of the letters, the box centres it in its 1.25em line. Asked of the engine, since
// WebKit and Chromium disagree about where "top" is. The box is raised by this, so what is
// typed stays where it is when it is drawn.
function textBoxLift(px) {
    const c = document.createElement('canvas').getContext('2d');
    c.font = px + 'px ' + FONT_STACK;
    const line = c.measureText('x');
    c.textBaseline = 'top';
    return (px * 1.25 - line.fontBoundingBoxAscent - line.fontBoundingBoxDescent) / 2
        + c.measureText('x').fontBoundingBoxAscent;
}

function openTextBox([x, y], e) {
    commitText();
    textAt = { x, y };
    const sr = stage.getBoundingClientRect();
    textInput.value = '';
    textWrap.style.left = (e.clientX - sr.left + stage.scrollLeft) + 'px';
    textWrap.style.top = (e.clientY - sr.top + stage.scrollTop) + 'px';
    textWrap.hidden = false;
    styleTextBox();
    textInput.focus();
}

// In the ink and the size on the rail, which may change while it is open.
function styleTextBox() {
    const px = Math.max(10, Math.round(textPx(strokeWidth()) * displayScale()));
    textInput.style.fontSize = px + 'px';
    textInput.style.marginTop = -(1 + textBoxLift(px)) + 'px'; // 1: the box's own padding
    textInput.style.color = inks.mark;
    fitTextBox();
}

// Grow with the content — nothing soft-wraps (wrap="off"), so the box matches the
// canvas render line for line.
function fitTextBox() {
    const { style } = textInput;
    style.width = style.height = 'auto'; // empty: room for the word that stands in it
    if (!textInput.value) return;
    style.width = '0px';
    style.width = (textInput.scrollWidth + 12) + 'px';
    style.height = textInput.scrollHeight + 'px';
}

function commitText() {
    if (!textAt) return;
    const at = textAt;
    const value = textInput.value.replace(/\s+$/, '');
    textAt = null;
    textWrap.hidden = true;
    if (!value) return;
    addMark(sized({ tool: 'text', color: inks.mark, ...at, text: value, turn: 0 }, strokeWidth()));
}

function cancelText() {
    textAt = null;
    textWrap.hidden = true;
}

textInput.addEventListener('input', fitTextBox);
textInput.addEventListener('blur', commitText); // not by choosing an ink or a size, see dropdown()

textInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); commitText(); }
    else if (e.key === 'Escape') { e.preventDefault(); cancelText(); }
});

// ── What is in hand ──────────────────────────────────────────────────────────

function setMode(next) {
    commitText();
    if (selected) pick(null);
    if (next === mode) return;
    if (crop) setCrop(null); // a region belongs to the cropping it was dragged in
    if (next === 'crop' || next === 'color') modeAfter = mode === 'draw' ? 'draw' : null;
    mode = next;
    document.body.dataset.mode = mode || ''; // the row under the picture goes by it (viewer.css)
    cropBtn.classList.toggle('active', mode === 'crop');
    drawFrame.hidden = mode !== 'draw' && mode !== 'crop';
    colorTag.hidden = true;
    stage.classList.toggle('drawing', !!mode);
    stage.classList.remove('over');
    syncTool();
    syncNav();
    layoutCanvas();
    paint();
}

// Where this shot sits in the gallery, kept so the nav state can be recomputed when
// drawing is toggled and not only when a new image arrives.
let navPos = { pos: 0, total: 0 };

// The ‹ › buttons and (in the keydown handler) the arrow keys are off while there is a tool in
// hand: the buttons lie on the picture, where a stroke may start, and mid-annotation a press
// on one is never a request to go somewhere else. The filmstrip is out of the way and stays;
// every picture keeps its own drawing, and the tool stays in hand for the next one.
function syncNav() {
    // The GRID locks paging for the same reason drawing does: there is no one picture for
    // the arrows to move. Picking is the opposite — it is a browsing mode, and stepping
    // through the gallery is how you find what belongs in the comparison.
    const held = !!mode || cmpState === 'show';
    prevBtn.disabled = held || !(navPos.pos > 1);
    nextBtn.disabled = held || !(navPos.pos && navPos.total && navPos.pos < navPos.total);
}

// ── Compare ──────────────────────────────────────────────────────────────────
// Two states, and the second toolbar row carries one of them at a time:
//   'pick'  the filmstrip becomes a multi-select; the single picture stays on the stage
//   'show'  the stage steps aside for a grid of everything picked
// Picking stays live while showing, so a shot can be added or dropped without leaving the
// comparison. The pick order IS the grid order, which the pane headers drag around, and
// the strip's badges mirror it — a reorder is visible in both places at once.
//
// The panes hold FULL-resolution images (main sends them on demand): comparing two
// screenshots at 360px thumbnail resolution answers nothing. That is also why the pick has
// a ceiling — every one of them is decoded at once, and a decoded 2560x1600 capture is
// ~16MB of bitmap whatever its PNG weighs. Five is where the eye gives up anyway: the
// widest layout puts them in one row, and a sixth pane is a sliver nobody compares.
const MAX_COMPARE = 5;

const compareBtn = document.getElementById('compare-btn');
const cmpbar = document.getElementById('cmpbar');
const cmpHint = document.getElementById('cmp-hint');
const cmpGrid = document.getElementById('cmp-grid');
const cmpSeg = document.getElementById('cmp-layout');
const cmpAddBtn = document.getElementById('cmp-add');
const cmpStartBtn = document.getElementById('cmp-start');
const cmpExitBtn = document.getElementById('cmp-exit');

const CMP_GRIP = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">'
    + '<circle cx="9" cy="5" r="1.5"/><circle cx="15" cy="5" r="1.5"/>'
    + '<circle cx="9" cy="12" r="1.5"/><circle cx="15" cy="12" r="1.5"/>'
    + '<circle cx="9" cy="19" r="1.5"/><circle cx="15" cy="19" r="1.5"/></svg>';
const CMP_X = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"'
    + ' stroke-linecap="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg>';

let cmpState = 'off';         // 'off' | 'pick' | 'show'
let picked = [];              // shot ids, in the order the grid draws them
let cmpLayout = 'row';        // 'row' (all, sideways — the default) | 'pair' (2 per screen) | 'quad' (4)
const cmpImages = new Map();  // id -> full-size payload from main
const cmpPanes = new Map();   // id -> pane element: a reorder MOVES nodes, so no img reloads
let cmpDrag = null;           // { id, pane, pointerId } while a pane is being dragged
let cmpNotice = '';           // outranks the count in the bar until the next pick lands
// A zoom per pane: id -> explicit scale (absent or 0 = fit that pane, which the CSS does).
// A gesture on a picture zooms that picture; the toolbar control moves all of them.
const cmpZoomById = new Map();
let cmpShotPad = null;        // .cmp-shot padding — read off the element, like STAGE_PAD

function setCompareState(next) {
    if (next === cmpState) return;
    // One mode at a time: a pen in hand belongs to the single picture on the stage.
    if (next !== 'off') setMode(null);
    cmpState = next;

    if (next === 'off') {
        picked = [];
        cmpImages.clear();
        cmpPanes.forEach(pane => pane.remove());
        cmpPanes.clear();
    } else if (!picked.length && shotId) {
        picked = [shotId]; // start from what the user is already looking at
    }

    cmpNotice = '';
    if (next !== 'show') cmpZoomById.clear(); // a comparison always opens fitted
    // Same three buttons, two scopes: one picture on the stage, every pane in the grid.
    // The tooltips have to say which, or the ± buttons look like they lost their mind the
    // first time a single pane was zoomed by hand.
    setZoomScopeTips(next === 'show');
    document.body.classList.toggle('comparing', next !== 'off');
    document.body.classList.toggle('cmp-showing', next === 'show');
    cmpbar.hidden = next === 'off';
    cmpGrid.hidden = next !== 'show';
    stage.hidden = next === 'show';
    strip.classList.toggle('picking', next !== 'off');

    syncNav();
    syncCompareBar();
    markPicked();
    if (next === 'show') renderCompare();
    // The stage was display:none, so its box is only measurable again now — and a window
    // resized meanwhile may have changed whether the picture even needs zooming.
    else { applyZoom(); updateZoomable(); }
}

function syncCompareBar() {
    if (cmpState === 'off') return;
    const n = picked.length;
    cmpStartBtn.disabled = n < 2;

    // The add button acts on the picture on the stage, so it has to say which way it will
    // go — and it is the only place that reports "this one is already in", which is the
    // thing you cannot tell by looking at the picture.
    const inCmp = !!shotId && picked.includes(shotId);
    cmpAddBtn.textContent = inCmp ? t('Karşılaştırmadan çıkar') : t('Karşılaştırmaya ekle');
    cmpAddBtn.classList.toggle('on', inCmp);
    cmpAddBtn.disabled = !shotId || (!inCmp && n >= MAX_COMPARE);

    // Without this the warning below would be wiped by whichever image read happens to
    // land next — the one thing the user needs to read is the one thing that flickers.
    cmpHint.textContent = cmpNotice ? cmpNotice : cmpState === 'show'
        ? t('{n} resim karşılaştırılıyor — sıralamak için başlığından sürükle.', { n })
        : n < 2
            ? t('Şeritten bir resme tıkla, büyük halini gör, sonra karşılaştırmaya ekle (en az 2).')
            : t('{n} resim eklendi. Yan yana koymak için Karşılaştır.', { n });
}

// The strip mirrors the grid: same numbers, same order.
function markPicked() {
    strip.querySelectorAll('.strip-item').forEach(el => {
        const at = picked.indexOf(el.dataset.id);
        el.classList.toggle('picked', at >= 0);
        const badge = el.querySelector('.pick-no');
        if (!badge) return;
        // Out: a + to press. In: where it sits in the grid.
        badge.textContent = at >= 0 ? String(at + 1) : '+';
        badge.title = badge.ariaLabel = at >= 0
            ? t('Karşılaştırmadan çıkar') : t('Karşılaştırmaya ekle');
    });
}

function togglePick(id) {
    const at = picked.indexOf(id);
    if (at >= 0) {
        picked.splice(at, 1);
        cmpImages.delete(id);
        dropPane(id);
    } else if (picked.length >= MAX_COMPARE) {
        // Say so where the count already is, rather than swallowing the click. It stays up
        // until the next pick actually lands.
        cmpNotice = t('En fazla {n} resim karşılaştırılabilir.', { n: MAX_COMPARE });
        syncCompareBar();
        return;
    } else {
        picked.push(id);
    }
    cmpNotice = '';
    markPicked();
    // One picture is not a comparison: fall back to picking rather than leaving a single
    // lonely pane in the grid.
    if (cmpState === 'show' && picked.length < 2) setCompareState('pick');
    else if (cmpState === 'show') renderCompare();
    else syncCompareBar();
}

// A pane and its zoom are dropped together, always. Three different things take a picture
// out of a comparison — the pane's own ×, its pick toggled off in the strip, the shot being
// deleted from the gallery — and a zoom left behind in the map comes back the next time
// that picture joins, against the rule that a comparison opens fitted.
function dropPane(id) {
    const pane = cmpPanes.get(id);
    if (pane) pane.remove();
    cmpPanes.delete(id);
    cmpZoomById.delete(id);
}

function buildPane(id) {
    const shot = cmpImages.get(id);
    const pane = document.createElement('div');
    pane.className = 'cmp-pane';
    pane.dataset.id = id;

    const head = document.createElement('div');
    head.className = 'cmp-head';
    head.title = t('Sürükleyerek sırasını değiştir');

    const grip = document.createElement('span');
    grip.className = 'cmp-grip';
    grip.innerHTML = CMP_GRIP;

    const no = document.createElement('span');
    no.className = 'cmp-no';

    const dim = document.createElement('span');
    dim.className = 'cmp-dim';
    dim.textContent = shot.w + ' × ' + shot.h + ' · ' + fmtTime(shot.timestamp);

    const drop = document.createElement('button');
    drop.className = 'cmp-drop';
    drop.title = t('Karşılaştırmadan çıkar');
    drop.setAttribute('aria-label', t('Karşılaştırmadan çıkar'));
    drop.innerHTML = CMP_X;
    drop.addEventListener('click', () => togglePick(id));

    head.append(grip, no, dim, drop);
    head.addEventListener('pointerdown', (e) => startPaneDrag(e, id));

    const holder = document.createElement('div');
    holder.className = 'cmp-shot';
    const im = document.createElement('img');
    im.src = shot.dataUrl;
    im.alt = t('Ekran görüntüsü');
    // Nothing can be measured before the decode, hence on load. A click on the picture
    // toggles fit ↔ 1:1 for THIS pane only — the same gesture the stage has, scoped to the
    // one picture under the cursor.
    im.addEventListener('load', () => { layoutPaneZoom(id); updateZoomLabel(); });
    im.addEventListener('click', (e) => setPaneZoom(id, paneZoom(id) ? 0 : 1, { x: e.clientX, y: e.clientY }));
    holder.appendChild(im);

    pane.append(head, holder);
    return pane;
}

// Nodes are MOVED into place (appendChild on an element already in the tree relocates it),
// which is what keeps a reorder from re-decoding every full-size image.
function layoutPanes() {
    picked.forEach((id, i) => {
        const pane = cmpPanes.get(id);
        if (!pane) return;
        pane.querySelector('.cmp-no').textContent = String(i + 1);
        cmpGrid.appendChild(pane);
    });
}

async function renderCompare() {
    const missing = picked.filter(id => !cmpImages.has(id));
    if (missing.length) {
        const got = await window.api.viewerCompareImages(missing);
        (got || []).forEach(s => cmpImages.set(s.id, s));
        if (cmpState !== 'show') return;      // the user left while the read was in flight
        // Only what THIS read asked for and did not get back is gone from the gallery.
        // Filtering the pick against the whole image map instead would throw away every id
        // added WHILE the read was in flight — each of those has its own render on the way,
        // and a handful of quick clicks on the strip used to wipe the selection that way.
        const gone = new Set(missing.filter(id => !cmpImages.has(id)));
        if (gone.size) {
            picked = picked.filter(id => !gone.has(id));
            if (picked.length < 2) { setCompareState('pick'); return; }
        }
    }
    // An id whose image has not landed yet is skipped, not faked: the render that fetched
    // it builds its pane.
    for (const id of picked) {
        if (!cmpPanes.has(id) && cmpImages.has(id)) cmpPanes.set(id, buildPane(id));
    }
    for (const id of [...cmpPanes.keys()]) {
        if (!picked.includes(id)) dropPane(id);
    }
    // Bound the map: a shot dropped mid-read can otherwise leave its megabytes behind.
    for (const id of [...cmpImages.keys()]) if (!picked.includes(id)) cmpImages.delete(id);
    layoutPanes();
    applyCompareLayout();
    syncCompareBar();
    markPicked();
}

// The pane height is computed rather than written as a percentage: a percentage row in a
// PADDED scroll container measures against the content box and the padding is then added
// on top, which would leave a permanent scrollbar around a grid that fits exactly. The
// numbers are read off the element, same as STAGE_PAD.
function applyCompareLayout() {
    cmpGrid.classList.remove('pair', 'quad', 'row');
    cmpGrid.classList.add(cmpLayout);
    cmpSeg.querySelectorAll('.cmp-mode').forEach(b => b.classList.toggle('active', b.dataset.layout === cmpLayout));

    const cs = getComputedStyle(cmpGrid);
    const pad = (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0);
    const gap = parseFloat(cs.rowGap) || 0;
    const rows = cmpLayout === 'quad' ? 2 : 1;
    const room = cmpGrid.clientHeight - pad; // clientHeight counts the padding
    // A floor, so a very short window still shows a usable pane instead of a sliver.
    const h = Math.max(140, Math.floor((room - gap * (rows - 1)) / rows));
    cmpGrid.style.setProperty('--cmp-pane-h', h + 'px');

    // The panes just changed size: fit means something else now, and so does the cursor.
    applyCompareZoom();
}

// ── Zooming the grid ─────────────────────────────────────────────────────────

// The room a pane leaves the picture. clientHeight counts the padding, so every "how much
// fits" question has to take it back off — the same correction stageRoom() makes. Read
// lazily because .cmp-shot does not exist until the first pane is built.
function paneRoom(holder) {
    if (cmpShotPad === null) cmpShotPad = parseFloat(getComputedStyle(holder).paddingTop) || 0;
    return { w: holder.clientWidth - cmpShotPad * 2, h: holder.clientHeight - cmpShotPad * 2 };
}

// Every pane holds ITS OWN zoom — 0 (or nothing) means "fit this pane", any other value is
// an explicit scale. They are separate pictures, and looking closely at one of them is the
// most ordinary thing to want in a comparison, so a gesture on a picture stays on that
// picture. Moving all of them at once is still one action, but a deliberate one: the
// toolbar control and the ± keys (setCompareZoom).
const paneZoom = (id) => cmpZoomById.get(id) || 0;

// What "sığdır" means for one picture in one pane.
function paneFit(pane) {
    const im = pane.querySelector('img');
    if (!im || !im.naturalWidth) return 1;
    const room = paneRoom(pane.querySelector('.cmp-shot'));
    return Math.min(1, room.w / im.naturalWidth, room.h / im.naturalHeight);
}

// What a pane is showing right now, fit included — the scale a ± step starts from.
function paneScale(id) {
    const pane = cmpPanes.get(id);
    return paneZoom(id) || (pane ? paneFit(pane) : 1);
}

// The grid's zoom when there IS one: the value every pane shares (0 = all fitted), or null
// while they hold different scales — which is now an ordinary state, not a glitch.
function gridZoom() {
    const ids = [...cmpPanes.keys()];
    if (!ids.length) return 0;
    const first = paneZoom(ids[0]);
    return ids.every(id => paneZoom(id) === first) ? first : null;
}

// Lay one pane out at its own zoom, holding still the thing its viewer is looking at: the
// point under the cursor when the cursor is over THIS pane, the middle of what it is
// showing otherwise. Without that second half, a pane moved by the toolbar (which moves
// every pane, cursor or no cursor) walks off to its own top-left corner.
function layoutPaneZoom(id, anchor) {
    const pane = cmpPanes.get(id);
    if (!pane) return;
    const holder = pane.querySelector('.cmp-shot');
    const im = holder.querySelector('img');
    if (!im.naturalWidth) return;
    const z = paneZoom(id);

    const hr = holder.getBoundingClientRect();
    const before = im.getBoundingClientRect();
    const over = anchor && anchor.x >= hr.left && anchor.x <= hr.right
        && anchor.y >= hr.top && anchor.y <= hr.bottom;
    const ax = over ? anchor.x : hr.left + holder.clientWidth / 2;
    const ay = over ? anchor.y : hr.top + holder.clientHeight / 2;
    // Clamped to the picture: in fit mode the pane's middle can sit in the letterbox, and
    // an anchor outside the image would aim the scroll past its edge.
    const clamp01 = (v) => Math.max(0, Math.min(1, v));
    const fx = clamp01(before.width ? (ax - before.left) / before.width : 0.5);
    const fy = clamp01(before.height ? (ay - before.top) / before.height : 0.5);

    if (z) {
        holder.classList.add('zoomed');
        im.style.width = Math.round(im.naturalWidth * z) + 'px';
    } else {
        holder.classList.remove('zoomed');
        im.style.width = '';
    }

    const fit = paneFit(pane);
    // Below 1:1 a click makes the picture bigger, above it smaller — the cursor says which.
    holder.classList.toggle('zoomable', (z || fit) < 0.995);
    holder.classList.toggle('shrunk', !!z && z < fit);

    if (z) {
        const after = im.getBoundingClientRect();
        holder.scrollLeft += (after.left + fx * after.width) - ax;
        holder.scrollTop += (after.top + fy * after.height) - ay;
    }
}

// One pane, one zoom. No snapping onto fit the way setZoom() does: 0 is how fit is asked
// for — a second click on the picture, the readout button, Cmd+0.
function setPaneZoom(id, next, anchor) {
    if (!cmpPanes.has(id)) return;
    const target = next === 0 ? 0 : Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, next));
    if (target === paneZoom(id)) return;
    cmpZoomById.set(id, target);
    layoutPaneZoom(id, anchor);
    updateZoomLabel();
}

// Re-lay every pane out at whatever zoom it already has: the panes changed SIZE (a layout
// switch, a resized window, the maximize inset), not their scales.
function applyCompareZoom(anchor) {
    for (const id of cmpPanes.keys()) layoutPaneZoom(id, anchor);
    updateZoomLabel();
}

// The toolbar's zoom control and the ± keys are the "all of them" half: one scale across
// the grid, which is what makes two pictures comparable at a glance. Panes already sitting
// on the target are left alone, so a no-op cannot scroll them.
function setCompareZoom(next, anchor) {
    const target = next === 0 ? 0 : Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, next));
    let changed = false;
    for (const id of cmpPanes.keys()) {
        if (paneZoom(id) === target) continue;
        cmpZoomById.set(id, target);
        layoutPaneZoom(id, anchor);
        changed = true;
    }
    if (changed) updateZoomLabel();
}

// ── Reordering the grid ──────────────────────────────────────────────────────
// Pointer events rather than HTML5 drag-and-drop: the panes hold multi-megabyte data URLs,
// and a native drag would ask the platform to build a drag image out of one of them. The
// dragged pane keeps the pointer (setPointerCapture), and the pane under the cursor is
// found by hit-testing, so the two never fight over the events.
function startPaneDrag(e, id) {
    if (e.button !== 0 || e.target.closest('.cmp-drop')) return;
    const pane = cmpPanes.get(id);
    if (!pane || picked.length < 2) return;
    e.preventDefault(); // no text selection dragging along with it
    cmpDrag = { id, pane, pointerId: e.pointerId };
    pane.classList.add('dragging');
    pane.setPointerCapture(e.pointerId);
}

document.addEventListener('pointermove', (e) => {
    if (!cmpDrag) return;
    const under = document.elementFromPoint(e.clientX, e.clientY);
    const target = under && under.closest('.cmp-pane');
    if (!target || target === cmpDrag.pane) return;
    const from = picked.indexOf(cmpDrag.id);
    const to = picked.indexOf(target.dataset.id);
    if (from < 0 || to < 0 || from === to) return;
    // Move-to-index, not swap: dragging one pane across three lands it after all three,
    // which is what a sorted row of images is expected to do.
    picked.splice(from, 1);
    picked.splice(to, 0, cmpDrag.id);
    layoutPanes();
    markPicked();
});

function endPaneDrag() {
    if (!cmpDrag) return;
    cmpDrag.pane.classList.remove('dragging');
    try { cmpDrag.pane.releasePointerCapture(cmpDrag.pointerId); } catch (err) { /* already gone */ }
    cmpDrag = null;
}

document.addEventListener('pointerup', endPaneDrag);
document.addEventListener('pointercancel', endPaneDrag);

// Ctrl/Cmd+wheel — and the trackpad pinch, which arrives as exactly that — zooms the pane
// under the cursor and only that one. A plain wheel is left alone: it scrolls the pane
// while the pane has somewhere to go, and the grid once it does not, both natively.
cmpGrid.addEventListener('wheel', (e) => {
    if (!(e.ctrlKey || e.metaKey)) return;
    e.preventDefault();
    const pane = e.target.closest('.cmp-pane');
    if (!pane) return; // the grid's own padding — nothing under the cursor to zoom
    const id = pane.dataset.id;
    setPaneZoom(id, paneScale(id) * Math.exp(-e.deltaY * 0.01), { x: e.clientX, y: e.clientY });
}, { passive: false });

compareBtn.addEventListener('click', () => setCompareState(cmpState === 'off' ? 'pick' : 'off'));
cmpAddBtn.addEventListener('click', () => { if (shotId) togglePick(shotId); });
cmpStartBtn.addEventListener('click', () => { if (picked.length >= 2) setCompareState('show'); });
cmpExitBtn.addEventListener('click', () => setCompareState('off'));

cmpSeg.addEventListener('click', (e) => {
    const btn = e.target.closest('.cmp-mode');
    if (!btn || btn.dataset.layout === cmpLayout) return;
    cmpLayout = btn.dataset.layout;
    applyCompareLayout();
    // The grid scrolls in a different axis per layout; start from the top of the new one.
    cmpGrid.scrollTo({ top: 0, left: 0 });
});

// ── Tools, inks and widths ───────────────────────────────────────────────────

const toolBtns = [...toolGroup.querySelectorAll('.tool')];
toolBtns.forEach((b, i) => { b.title = `${t(b.getAttribute('aria-label'))} (${i + 1})`; });

// What is in hand, kept for the next picture and the next time the window opens.
const STORE = 'viewerTools';

function remember() {
    try { localStorage.setItem(STORE, JSON.stringify({ tool, sizeKey, inks })); } catch (e) { /* a convenience */ }
}

function recall() {
    try {
        const was = JSON.parse(localStorage.getItem(STORE));
        if (was.tool !== 'select' && toolBtns.some(b => b.dataset.tool === was.tool)) tool = was.tool;
        if (was.sizeKey in SIZES) sizeKey = was.sizeKey;
        for (const key in inks) if (/^#[0-9a-f]{6}$/i.test(was.inks[key])) inks[key] = was.inks[key];
    } catch (e) { /* nothing kept yet */ }
}

// What comes first on the rail is the pointer: no tool at all.
function setTool(next) {
    if (next === 'select') { setMode(null); return; }
    tool = next;
    remember();
    setMode('draw');
    syncTool();
}

// Lit is what is in hand. While cropping or picking a colour that is neither a tool nor the
// pointer.
function syncTool() {
    const held = mode === 'draw' ? tool : mode ? '' : 'select';
    toolBtns.forEach(b => b.classList.toggle('active', b.dataset.tool === held));
    syncInks();
}

// The ink and the width on the rail are the tool's or, once a mark has been picked up, that
// mark's: choosing another one then changes the mark. A blurred patch has neither.
const inkTarget = () => (selected && selected.tool !== 'blur' ? selected : null);

function setInk(hex) {
    const mark = inkTarget();
    if (mark) replaceSelected({ ...mark, color: hex });
    else { inks[inkKey()] = hex; chosen(); }
    syncInks();
}

function setSize(key) {
    const mark = inkTarget();
    if (mark) replaceSelected(sized(mark, strokeWidth(key)));
    else { sizeKey = key; likeLast = false; chosen(); }
    syncInks();
}

// An ink or a width is chosen to draw with: the last tool comes to hand with it.
function chosen() {
    remember();
    if (mode !== 'draw') setMode('draw');
    else if (textAt) styleTextBox();
}

function syncInks() {
    const mark = inkTarget();
    const color = mark ? mark.color : inks[inkKey()];
    inkNow.style.background = color;
    const own = !COLORS.includes(color);
    swatches.forEach((b, i) => b.classList.toggle('active', COLORS[i] === color));
    customSwatch.classList.toggle('active', own);
    if (own) customInput.value = color;

    // A mark drawn on a picture of another size: the step its width is nearest to.
    const off = (key) => Math.abs(strokeWidth(key) - mark.size);
    const key = mark ? Object.keys(SIZES).reduce((a, b) => (off(b) < off(a) ? b : a)) : sizeKey;
    const writing = ['text', 'number'].includes(mark ? mark.tool : tool);
    sizeGroup.classList.toggle('sizes-writing', writing);
    sizeBtn.title = sizeBtn.ariaLabel = writing ? t('Büyüklük') : t('Kalınlık');
    sizeNow.className = 'stroke ' + key;
    sizePanel.querySelectorAll('.size').forEach(b => b.classList.toggle('active', b.dataset.size === key));
}

const swatches = COLORS.map((c, i) => {
    const b = document.createElement('button');
    b.className = 'color-dot swatch';
    b.style.background = c; // via the CSSOM: the CSP blocks style ATTRIBUTES, not this
    b.title = b.ariaLabel = t(COLOR_NAMES[i]);
    b.addEventListener('click', () => { setInk(c); closeInks(); });
    colorGroup.appendChild(b);
    return b;
});

const customSwatch = document.createElement('label');
customSwatch.className = 'color-dot swatch custom';
customSwatch.title = t('Özel renk');
const customInput = document.createElement('input');
customInput.type = 'color';
customInput.value = '#8b5cf6';
// The picker reports every shade on the way. A mark takes the one it ends on, as one step.
customInput.addEventListener('input', () => { if (!inkTarget()) setInk(customInput.value); });
customInput.addEventListener('change', () => { if (inkTarget()) setInk(customInput.value); });
customSwatch.addEventListener('click', () => { if (!inkTarget()) setInk(customInput.value); });
customSwatch.appendChild(customInput);
colorGroup.appendChild(customSwatch);

const closeInks = dropdown(inkBtn, colorGroup);
const closeSizes = dropdown(sizeBtn, sizePanel);

recall();
syncTool();

// Taking a tool leaves the focus where it is: the next keys are for the picture.
toolGroup.addEventListener('mousedown', (e) => e.preventDefault());
// Pressing the tool in hand puts it down, as on the capture screen. The second press of a
// double click is not meant that way.
toolGroup.addEventListener('click', (e) => {
    const btn = e.target.closest('.tool');
    if (btn && e.detail < 2) setTool(btn.classList.contains('active') ? 'select' : btn.dataset.tool);
});
sizePanel.addEventListener('click', (e) => {
    const btn = e.target.closest('.size');
    if (!btn) return;
    setSize(btn.dataset.size);
    closeSizes();
});

// Cropping ends with the region kept; without one it just ends.
function endCrop() {
    applyCrop();
    setMode(modeAfter);
}
const leaveMode = () => setMode(mode === 'draw' ? null : modeAfter);

cropBtn.addEventListener('click', () => (mode === 'crop' ? leaveMode() : setMode('crop')));
document.getElementById('color-btn').addEventListener('click', () => setMode('color'));
document.getElementById('done-btn').addEventListener('click', () => (mode === 'crop' ? endCrop() : leaveMode()));
undoBtn.addEventListener('click', undo);
redoBtn.addEventListener('click', redo);
clearBtn.addEventListener('click', () => { commitText(); change({ marks: [], view: null }); });
document.getElementById('rotate-btn').addEventListener('click', () => {
    commitText();
    const [, height] = Marks.sizeOf(view());
    const turned = Marks.turn(view());
    const untouched = !turned.turn && turned.w === shot.w && turned.h === shot.h; // all the way round
    change({ view: untouched ? null : turned, marks: doc.now.marks.map(m => Marks.turnMark(m, height)) });
});

// ── The list of what is drawn ────────────────────────────────────────────────
// The topmost comes first. Pointing at a line shows on the picture which one it is, pressing
// it picks that one up.

const MARK_NAMES = {
    pen: 'Kalem', highlight: 'Fosforlu kalem', rect: 'Kare', circle: 'Yuvarlak', arrow: 'Ok', blur: 'Bulanık alan',
};
const THUMB = [44, 30]; // as in viewer.css

function markName(mark) {
    if (mark.tool === 'text') return mark.text.trim().split('\n')[0];
    return mark.tool === 'number' ? t('Numara {n}', { n: mark.n }) : t(MARK_NAMES[mark.tool]);
}

// The mark on its spot of the picture: what it points at tells more than what it is.
function markThumb(mark) {
    const out = document.createElement('canvas'), dpr = window.devicePixelRatio || 1;
    [out.width, out.height] = THUMB.map(v => Math.round(v * dpr));
    const [x, y, w, h] = Marks.onPicture(mark, base.width, base.height);
    const s = Math.min(dpr, out.width * 0.76 / w, out.height * 0.76 / h); // not larger than it is
    const c = out.getContext('2d');
    c.imageSmoothingQuality = 'high';
    c.setTransform(s, 0, 0, s, out.width / 2 - (x + w / 2) * s, out.height / 2 - (y + h / 2) * s);
    c.drawImage(img, 0, 0);
    c.drawImage(base, 0, 0);
    // Its line once more, or there would be nothing left of it this small.
    if (Marks.handles(mark) !== 'corners' && mark.tool !== 'blur') drawShape(c, { ...mark, size: Math.max(mark.size, 1.6 * dpr / s) });
    return out;
}

const listOpen = () => marksPanel.classList.contains('open');

function point(mark) {
    pointed = listOpen() ? mark : null; // it takes a moment to fade, pointer and all
    layoutPick();
}

function markRow(mark) {
    const row = document.createElement('div'), take = document.createElement('button'), name = document.createElement('span');
    row.className = 'mark-row';
    take.className = 'drop-item';
    take.classList.toggle('active', mark === selected);
    name.className = 'mark-name';
    name.textContent = markName(mark);
    take.append(markThumb(mark), name);
    take.addEventListener('click', () => takeMark(mark));
    const drop = document.createElement('button');
    drop.className = 'mark-drop';
    drop.title = drop.ariaLabel = t('Sil');
    drop.innerHTML = CMP_X;
    drop.addEventListener('click', () => dropMark(mark));
    for (const type of ['pointerenter', 'focusin']) row.addEventListener(type, () => point(mark));
    for (const type of ['pointerleave', 'focusout']) row.addEventListener(type, () => point(null));
    row.append(take, drop);
    return row;
}

function listMarks() {
    pointed = null; // its line is about to go
    const rows = doc.now.marks.map(markRow).reverse();
    if (!rows.length) {
        const none = document.createElement('p');
        none.className = 'marks-none';
        none.textContent = t('Bu resimde çizim yok');
        rows.push(none);
    }
    marksPanel.replaceChildren(...rows);
}

function syncMarks() {
    const n = doc.now.marks.length;
    marksCount.textContent = n || '';
    marksBtn.title = marksBtn.ariaLabel = n ? `${t('Çizimler')} (${n})` : t('Çizimler');
    if (listOpen()) listMarks();
}

// Picked up, whatever was in hand before, and brought into view.
function takeMark(mark) {
    closeMarks();
    setMode(null);
    pick(mark);
    pickFrame.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

function dropMark(mark) {
    const rows = () => [...marksPanel.querySelectorAll('.mark-row')];
    const at = rows().findIndex(row => row.contains(document.activeElement));
    change({ marks: doc.now.marks.filter(m => m !== mark) });
    if (!doc.now.marks.length) closeMarks();
    else if (at >= 0) (rows()[at] || rows()[at - 1]).querySelector('button').focus(); // on with the keyboard
}

const closeMarks = dropdown(marksBtn, marksPanel, (open) => {
    if (open) { commitText(); listMarks(); return; } // what is being written is on the picture too
    pointed = null;
    layoutPick();
});
marksPanel.addEventListener('keydown', (e) => {
    if (e.key !== 'Delete' && e.key !== 'Backspace') return;
    e.stopPropagation(); // not the one that is picked up
    e.target.closest('.mark-row').querySelector('.mark-drop').click();
});

// ── Copy, save, read ─────────────────────────────────────────────────────────

// The picture as it leaves the window: what is on the stage, or the chosen region of it.
function flatten(withMarks) {
    const [x, y, w, h] = crop || [0, 0, base.width, base.height];
    const out = document.createElement('canvas');
    out.width = w;
    out.height = h;
    const octx = out.getContext('2d');
    octx.drawImage(img, x, y, w, h, 0, 0, w, h);
    if (withMarks) octx.drawImage(base, x, y, w, h, 0, 0, w, h);
    return out.toDataURL('image/png');
}

// Untouched image → let the main process copy the original PNG straight off disk.
// Edited or a region of it → flatten image + annotations instead.
async function copyCurrent() {
    commitText();
    if (!shotId) return;
    await settled();
    if (!edited() && !crop) { window.api.copyScreenshot(shotId); return; }
    window.api.viewerCopyAnnotated(flatten(true));

    // The marks have just been BAKED into a new gallery entry, so they stop being a
    // pending edit on this one. Leaving them here meant the same drawing existed twice —
    // flattened into the copy, and still floating on the original — and the second one
    // came back the moment the viewer landed on the original again. That is what made
    // deleting look like it had removed the wrong picture: you deleted the copy, the
    // viewer moved to the neighbour (the original), and your drawing reappeared on it.
    // On the stage it stays: main swaps the viewer to the copy, which looks the same.
    docs.delete(shotId);

    // The edit is done and filed, so drop the tools (and the selection with them) rather
    // than hanging them over a fresh image.
    setMode(null);
}

// To a file of the user's choosing. The gallery and the drawing stay as they are.
async function saveCurrent() {
    commitText();
    if (!shotId) return;
    await settled();
    window.api.viewerSaveImage(edited() || crop ? flatten(true) : shot.dataUrl);
}

// The writing in the picture, without what was drawn over it. Main says what came of it.
async function readText() {
    commitText();
    if (!shotId) return;
    await settled();
    window.api.sendOCR(flatten(false));
}

// ── Main-process traffic ─────────────────────────────────────────────────────

window.api.onViewerList((list) => {
    // Forget the drawings of shots that no longer exist, so the map cannot outlive the
    // gallery and resurrect marks onto something that replaced them.
    const live = new Set((list || []).map(s => s.id));
    for (const id of [...docs.keys()]) if (!live.has(id)) docs.delete(id);

    // A shot that no longer exists cannot stay in the comparison either — deleting one
    // from inside the viewer is the ordinary way this happens.
    if (cmpState !== 'off' && picked.some(id => !live.has(id))) {
        picked = picked.filter(id => live.has(id));
        for (const id of [...cmpImages.keys()]) if (!live.has(id)) cmpImages.delete(id);
        for (const id of [...cmpPanes.keys()]) if (!live.has(id)) dropPane(id);
        if (cmpState === 'show' && picked.length < 2) setCompareState('pick');
        else if (cmpState === 'show') renderCompare();
        else syncCompareBar();
    }

    const key = (list || []).map(s => s.id).join(',');
    if (key === stripKey) { markActiveThumb(); markPicked(); return; } // same set — keep DOM, avoid flicker
    stripKey = key;
    strip.innerHTML = '';
    (list || []).forEach(s => {
        // Wrapped: the pick badge needs somewhere to sit, and an <img> has no room for one
        // (no pseudo-elements on replaced content).
        const item = document.createElement('div');
        item.className = 'strip-item';
        item.dataset.id = s.id;
        const thumb = document.createElement('img');
        thumb.addEventListener('load', () => {
            item.style.setProperty('--ratio', thumb.naturalWidth / thumb.naturalHeight);
            markActiveThumb(); // the row has just grown: bring the one on screen back into view
        });
        thumb.src = s.thumb;
        thumb.alt = t('küçük resim');
        const badge = document.createElement('button');
        badge.className = 'pick-no';
        item.append(thumb, badge);
        // A click SHOWS the shot — that is what the strip has always done, and picking needs
        // it most: a 68px thumbnail is not something you can choose from. Putting a shot IN
        // the comparison is its own click, on the badge (or on the bar's button, for the one
        // already on screen). Once the grid is up there is no stage left to show anything
        // on, so there the click toggles instead.
        item.addEventListener('click', () => {
            if (cmpState === 'show') togglePick(s.id);
            else window.api.viewerSelect(s.id);
        });
        badge.addEventListener('click', (e) => {
            e.stopPropagation(); // the badge picks; the thumbnail underneath navigates
            togglePick(s.id);
        });
        strip.appendChild(item);
    });
    markActiveThumb();
    markPicked();
});

window.api.onViewerImage((data) => {
    // The same shot is re-sent whenever its gallery position shifts (an annotated copy
    // adds an entry). Only a genuinely different image resets the drawing.
    shot = data;
    if (data.id !== shotId) {
        shotId = data.id;
        stage.classList.remove('zoomed');
        cancelText();
        active = moving = selected = null;
        doc = docs.get(shotId) || Marks.start();
        showPicture();
    }

    renderTitle();

    navPos = { pos: data.pos, total: data.total };
    syncNav();
    markActiveThumb();
    // A different picture means a different answer to "is this one in the comparison?".
    syncCompareBar();
});

// While the window is maximized its frame overhangs the work area, so the content comes in
// by whatever main measured (see sendWindowState in screenshot-handlers.js) — and the
// maximize button turns into a restore button.
window.api.onViewerWindowState((s) => {
    const inset = (s && s.inset) || {};
    const root = document.documentElement.style;
    for (const side of ['top', 'right', 'bottom', 'left']) {
        root.setProperty('--inset-' + side, Math.max(0, inset[side] || 0) + 'px');
    }
    const maximized = !!(s && s.maximized);
    document.body.classList.toggle('maximized', maximized);
    const label = maximized ? t('Önceki boyut') : t('Tam ekran');
    maxBtn.title = label;
    maxBtn.setAttribute('aria-label', label);
    // Everything on screen just changed size.
    if (cmpState === 'show') { applyCompareLayout(); return; }
    applyZoom();
    updateZoomable();
});

img.addEventListener('load', () => {
    if (arrived !== asked) return; // another one is already on its way
    loading = false;
    // Assigning width/height wipes the bitmap, so the marks are replayed right after.
    canvas.width = base.width = img.naturalWidth;
    canvas.height = base.height = img.naturalHeight;
    zoom = 0; // a new image starts fitted
    applyZoom();
    updateZoomable();
    layoutCanvas();
    repaint();
    renderTitle(); // a cut or a turn changed the dimensions
});
img.addEventListener('error', () => { if (arrived === asked) loading = false; });

window.addEventListener('resize', () => {
    // The grid is the only thing on screen while comparing, and its pane height is in px,
    // so it is ours to redo. The stage is display:none — measuring it would only produce
    // zeroes for fit mode and the canvas box.
    if (cmpState === 'show') { applyCompareLayout(); return; }
    commitText();
    // Resizing moves fit onto the current scale often enough that leaving a manual
    // zoom there would mean scrollbars around a picture that already fits. Only the
    // coincidence collapses — a deliberate zoom-out below fit is left alone.
    if (zoom && Math.abs(zoom - fitScale()) < fitScale() * 0.01) {
        zoom = 0;
        applyZoom();
    }
    updateZoomable();
    layoutCanvas();
    updateZoomLabel(); // the fit percentage moves with the window
});
// Safety net for anything the explicit calls miss. Kept in a variable on purpose:
// an observer nobody holds a reference to gets garbage-collected and silently stops.
const imgObserver = new ResizeObserver(layoutCanvas);
imgObserver.observe(img);

// Click toggles fit ↔ actual size, anchored where you clicked. Not while drawing, nor on a
// mark — the canvas owns the pointer then.
img.addEventListener('click', (e) => { if (clickZooms) toggleActualSize({ x: e.clientX, y: e.clientY }); });
zoomBtn.addEventListener('click', zoomButtonClick);
zoomOutBtn.addEventListener('click', () => zoomTo(scaleNow() / ZOOM_STEP));
zoomInBtn.addEventListener('click', () => zoomTo(scaleNow() * ZOOM_STEP));

// Trackpad pinch arrives as a wheel event with ctrlKey set; Cmd/Ctrl+wheel is the
// mouse equivalent. A plain wheel keeps scrolling the zoomed image.
stage.addEventListener('wheel', (e) => {
    if (!(e.ctrlKey || e.metaKey)) return;
    e.preventDefault();
    const step = Math.exp(-e.deltaY * 0.01); // smooth, and symmetric in both directions
    setZoom(currentScale() * step, { x: e.clientX, y: e.clientY });
}, { passive: false });

prevBtn.addEventListener('click', () => window.api.viewerNav('prev'));
nextBtn.addEventListener('click', () => window.api.viewerNav('next'));

document.getElementById('copy-btn').addEventListener('click', copyCurrent);
document.getElementById('save-btn').addEventListener('click', saveCurrent);
document.getElementById('read-btn').addEventListener('click', readText);
document.getElementById('crop-apply').addEventListener('click', endCrop);
document.getElementById('crop-copy').addEventListener('click', copyCurrent);
document.getElementById('crop-cancel').addEventListener('click', () => setCrop(null));

// Behind "…". Turning is pressed until the picture is the right way up, so it leaves the
// menu open.
const closeMenu = dropdown(document.getElementById('more-btn'), document.getElementById('tb-tools'));
document.getElementById('tb-tools').addEventListener('click', (e) => {
    if (e.target.closest('.drop-item:not(#rotate-btn)')) closeMenu();
});
document.getElementById('folder-btn').addEventListener('click', () => {
    if (shotId) window.api.showScreenshotFile(shotId);
});
const pinBtn = document.getElementById('pin-btn');
pinBtn.addEventListener('click', () => {
    const on = pinBtn.classList.toggle('active');
    pinBtn.setAttribute('aria-pressed', String(on));
    window.api.viewerSetOnTop(on);
});
document.getElementById('delete-btn').addEventListener('click', () => { if (shotId) deleteAsk.showModal(); });
document.getElementById('ask-cancel').addEventListener('click', () => deleteAsk.close());
// Main decides what the viewer lands on afterwards: the next shot, or the window closes
// when that was the last one.
document.getElementById('ask-delete').addEventListener('click', () => {
    deleteAsk.close();
    window.api.deleteScreenshot(shotId);
});

minBtn.addEventListener('click', () => window.api.viewerMinimize());
maxBtn.addEventListener('click', () => window.api.viewerToggleMaximize());
document.getElementById('close-btn').addEventListener('click', () => window.api.viewerClose());

document.addEventListener('keydown', (e) => {
    // The text box and the question own their keys.
    if (e.target === textInput || e.target === customInput || deleteAsk.open) return;
    const mod = e.metaKey || e.ctrlKey;
    // Esc unwinds one step at a time — closing the window would take the drawing, or the
    // comparison just assembled, with it.
    if (e.key === 'Escape') {
        if (active || moving) { active = moving = null; repaint(); layoutCropBar(); } // let go of it
        else if (selected) pick(null);
        else if (crop) setCrop(null);
        else if (mode) leaveMode();
        else if (cmpState === 'show') setCompareState('pick'); // back to the picker, not out
        else if (cmpState === 'pick') setCompareState('off');
        else window.api.viewerClose();
        return;
    }
    if (active || moving) return; // halfway through a stroke Esc is the only key
    // Zoom is the one thing that works in both modes — on the stage's picture, or on every
    // pane of the grid (zoomTo picks which). '=' is what Cmd++ reports unshifted.
    if (mod && (e.key === '+' || e.key === '=')) { e.preventDefault(); zoomTo(scaleNow() * ZOOM_STEP); return; }
    if (mod && e.key === '-') { e.preventDefault(); zoomTo(scaleNow() / ZOOM_STEP); return; }
    if (mod && e.key === '0') { e.preventDefault(); zoomTo(0); return; }
    if (mod && e.key === '1') { e.preventDefault(); zoomTo(1); return; }
    // Paging works wherever there is one picture on the stage — including a pick, which is
    // exactly when you want to walk the gallery. Not while drawing (see syncNav) or with a
    // mark picked up, and not over the grid, which has no current shot to move.
    if (!mode && !selected && cmpState !== 'show' && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
        window.api.viewerNav(e.key === 'ArrowLeft' ? 'prev' : 'next');
        return;
    }
    // Everything below acts on THE current shot — undo, copy — and none of that means
    // anything while a grid of four is on screen.
    if (cmpState !== 'off') return;
    if (mod) {
        const act = {
            z: e.shiftKey ? redo : undo, y: redo, c: copyCurrent, s: saveCurrent,
        }[e.key.toLowerCase()];
        if (act) { e.preventDefault(); act(); }
        return;
    }
    if (mode === 'crop' && e.key === 'Enter' && crop && !e.target.closest('button')) { endCrop(); return; }
    const btn = toolBtns[e.key - 1]; // 1…9, in the order they stand on the rail
    if (btn) setTool(btn.dataset.tool);
    else if (selected && (e.key === 'Delete' || e.key === 'Backspace')) replaceSelected(null);
});
