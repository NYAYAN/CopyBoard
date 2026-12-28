// Keeps the full-screen canvases of the capture overlays from turning white.
//
// Chromium holds a canvas in graphics memory, and that memory can vanish under a living page:
// the graphics process restarts after a driver reset, a driver update or a crash. Chromium
// then paints the canvas SOLID WHITE (with a tiny sad face in its top left corner), and once
// the memory is back it stays empty until the page draws on it again. On layers that cover the
// whole screen that was a white screen until the overlay was closed (A33).
//
// A PLAIN classic script (like overlay-tooltip.js): not every overlay is built from modules.
(function () {
    'use strict';

    const log = (message) => window.api?.sendDebugLog?.(message);
    // Lost canvas → since when.
    const lost = new Map();

    // Out of sight while it is lost, drawn again when it returns. `visibility` also makes
    // Chromium drop the white it has already painted.
    function redrawable(canvas, redraw) {
        canvas.addEventListener('contextlost', () => {
            lost.set(canvas, performance.now());
            canvas.style.visibility = 'hidden';
            log(`${canvas.id}: çizim yüzeyi silindi`);
        });
        canvas.addEventListener('contextrestored', () => {
            lost.delete(canvas);
            canvas.style.visibility = '';
            redraw();
            log(`${canvas.id}: çizim yüzeyi geri geldi, yeniden çizildi`);
        });
    }

    window.CanvasGuard = {
        redrawable,

        // For the captured picture: ordinary memory instead of graphics memory, so it stays
        // while the graphics process restarts (it is lost only when resized in that moment).
        // Painted once per capture, and opening the overlay takes just as long (measured at
        // 1920x1200 and 4K, 2026-12-28). The layers that change with every mouse move are too
        // slow that way. Only Chromium needs this.
        durable(canvas, redraw) {
            redrawable(canvas, redraw);
            return canvas.getContext('2d', { willReadFrequently: window.api?.platform === 'win32' });
        },

        // Is every layer what the page drew on it?
        intact: () => lost.size === 0,

        // Chromium stops trying to restore a canvas after 2.5 s. From then on only a new page
        // brings it back.
        hopeless: () => [...lost.values()].some((since) => performance.now() - since > 3000)
    };
})();
