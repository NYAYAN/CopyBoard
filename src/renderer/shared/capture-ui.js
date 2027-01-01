// What the capture overlays share besides their stylesheet (shared/capture.css).
//
// A PLAIN classic script, like overlay-tooltip.js: the snipper, the recorder and the OCR
// picker are not built from modules, and all four overlays need exactly this.
(function () {
    // A design value from tokens.css, for what is painted on a canvas and so never sees CSS.
    function token(name) {
        return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    }

    // The frame, the handles and the size label are drawn by the stylesheet around the
    // selection box. What CSS cannot know is where that box is on the screen: at an edge the
    // frame has to come inside to stay visible, and a small box has no room for everything.
    // The pages only move the box; this says how to draw it, whichever path moved it.
    const LABEL = { w: 104, h: 24 }; // the size label with "3840 × 2160" in it
    const SMALL = 76; // two corner dots and a side grip, not touching each other
    const TINY = 34;  // two corner dots

    // The size label takes the first of these places that is on the screen and clear of the
    // toolbar, which goes above the box, or into it, when there is no room under it. The names
    // are classes in capture.css; the plain place is above the box, at its left edge.
    function labelPlace(x, y, w, h, bar) {
        const above = y - LABEL.h - 9, low = y + h - LABEL.h - 14;
        const after = x + w + 12, before = x - LABEL.w - 12;
        const tall = h >= LABEL.h + 44, roomy = tall && w >= LABEL.w + 40;
        const places = [
            [[], x, above],
            [['label-end'], x + w - LABEL.w, above],
            roomy && [['label-inside'], x + 14, y + 14],
            roomy && [['label-inside', 'label-low'], x + 14, low],
            [['label-beside'], after, y],
            tall && [['label-beside', 'label-low'], after, low],
            [['label-beside', 'label-end'], before, y],
            tall && [['label-beside', 'label-end', 'label-low'], before, low],
            [['label-below'], x, y + h + 9],
        ].filter(Boolean);
        const b = bar ? bar.getBoundingClientRect() : { width: 0 }; // no size while it is hidden
        const free = ([, left, top]) => left >= 0 && top >= 0
            && left + LABEL.w <= window.innerWidth && top + LABEL.h <= window.innerHeight
            && !(b.width && left < b.right && left + LABEL.w > b.left && top < b.bottom && top + LABEL.h > b.top);
        return (places.find(free) || places[0])[0];
    }

    function mark(box, bar) {
        const x = parseFloat(box.style.left) || 0, y = parseFloat(box.style.top) || 0;
        const w = parseFloat(box.style.width) || 0, h = parseFloat(box.style.height) || 0;
        const right = window.innerWidth - (x + w), bottom = window.innerHeight - (y + h);
        const place = labelPlace(x, y, w, h, bar);
        const classes = {
            'at-top': y < 3, 'at-left': x < 3, 'at-right': right < 3, 'at-bottom': bottom < 3,
            narrow: w < SMALL, short: h < SMALL, tiny: w < TINY || h < TINY,
        };
        for (const name of ['label-end', 'label-inside', 'label-beside', 'label-below', 'label-low']) {
            classes[name] = place.includes(name);
        }
        for (const name in classes) box.classList.toggle(name, classes[name]);
    }

    function watchBox(box, bar) {
        const update = () => mark(box, bar);
        const observer = new MutationObserver(update);
        observer.observe(box, { attributes: true, attributeFilter: ['style'] });
        if (bar) observer.observe(bar, { attributes: true, attributeFilter: ['style', 'class'] });
        window.addEventListener('resize', update);
        update();
        return update; // for a page that reads the label's place right after moving the bar
    }

    // The first of `tops` where `el`, at `left`, is on the screen and clear of every rectangle
    // in `avoid`; null when there is no such place. For the notes that go next to the box:
    // near a screen edge the hint, the counters and the toolbar all want the same side of it.
    function freeTop(el, left, tops, avoid) {
        const w = el.offsetWidth, h = el.offsetHeight, edge = 10, gap = 8;
        const top = tops.find((y) => y >= edge && y + h <= window.innerHeight - edge && avoid.every((r) =>
            left >= r.right + gap || left + w <= r.left - gap || y >= r.bottom + gap || y + h <= r.top - gap));
        return top === undefined ? null : top;
    }

    // Hides what is in a region: every block of it becomes its own average. Drawn small and
    // then large again, which reads no pixels back and works in every engine (WebKit has no
    // blur for a canvas). The sources are as large as the canvas; its transform is left out.
    const blocks = document.createElement('canvas');
    function pixelate(c, sources, [x, y, w, h], size) {
        blocks.width = Math.max(1, Math.round(w / size));
        blocks.height = Math.max(1, Math.round(h / size));
        const small = blocks.getContext('2d');
        for (const source of sources) small.drawImage(source, x, y, w, h, 0, 0, blocks.width, blocks.height);
        c.save();
        c.setTransform(1, 0, 0, 1, 0, 0);
        c.imageSmoothingEnabled = false;
        c.drawImage(blocks, 0, 0, blocks.width, blocks.height, x, y, w, h);
        c.restore();
    }

    // Nothing else hears of this press, or of what follows from it.
    function swallow(press) {
        const types = ['mousedown', 'pointerup', 'mouseup', 'click'];
        const stop = (e) => {
            e.stopImmediatePropagation();
            e.preventDefault();
            if (e.type === 'pointerup') setTimeout(() => types.forEach((type) => window.removeEventListener(type, stop, true)));
        };
        stop(press);
        types.forEach((type) => window.addEventListener(type, stop, true));
    }

    // A button and the panel it opens: the inks, the line widths, "…". `turns` hears that it is
    // about to open or close, for a panel that is filled when it is wanted. Returns the function
    // that closes it, for the page to call once something has been chosen. The look is in
    // tools.css.
    function dropdown(button, panel, turns = () => {}) {
        const isOpen = () => panel.classList.contains('open');

        function set(open, byKey) {
            if (open === isOpen()) return;
            turns(open);
            // No room under the button: upwards.
            if (open) {
                panel.classList.toggle('up',
                    button.getBoundingClientRect().bottom + panel.offsetHeight + 20 > window.innerHeight);
            }
            const inside = panel.contains(document.activeElement);
            panel.classList.toggle('open', open);
            button.classList.toggle('open', open);
            button.setAttribute('aria-expanded', String(open));
            // Nothing to press in it is no reason to fail: the list of what is drawn can be empty.
            if (open && byKey) (panel.querySelector('.active') || panel.querySelector('button'))?.focus();
            else if (!open && inside) button.focus();
        }

        button.setAttribute('aria-haspopup', 'true');
        button.setAttribute('aria-expanded', 'false');
        button.addEventListener('click', (e) => set(!isOpen(), e.detail === 0)); // 0: not a pointer
        // Worked with the pointer it takes no focus: what is being typed stays open, and Enter
        // stays the page's.
        for (const el of [button, panel]) el.addEventListener('mousedown', (e) => e.preventDefault());

        // On the way down, so an open panel is dealt with before the page acts on the same
        // press or key: Esc closes the panel, not the window. A press beside it still works the
        // button it is on, but on the picture closing the panel is all it does: no stray dot.
        window.addEventListener('pointerdown', (e) => {
            if (!isOpen() || panel.contains(e.target) || button.contains(e.target)) return;
            set(false);
            if (!e.target.closest('button, label, input, textarea')) swallow(e);
        }, true);
        document.addEventListener('keydown', (e) => {
            if (!isOpen()) return;
            const step = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[e.key];
            if (e.key === 'Escape') set(false);
            else if (step) {
                const items = [...panel.querySelectorAll('button:not(:disabled), [tabindex]')].filter((el) => el.offsetParent);
                const at = items.indexOf(document.activeElement);
                items[at < 0 ? 0 : (at + step + items.length) % items.length]?.focus();
            } else return;
            e.preventDefault();
            e.stopPropagation();
        }, true);
        // Enter and space press the button that has the focus and mean nothing else.
        for (const el of [button, panel]) {
            el.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') e.stopPropagation(); });
        }
        return () => set(false);
    }

    window.CopyBoardCaptureUI = { token, watchBox, freeTop, pixelate, dropdown };
})();
