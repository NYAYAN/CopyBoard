// Unit tests for the canvases of the capture overlays.
//
// Run with:  npm test
//
// The property under test is that a canvas whose graphics memory vanished never covers the
// screen. Chromium paints such a canvas solid white and, once the memory is back, leaves it
// empty until the page draws on it again. See src/renderer/shared/canvas-guard.js.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import vm from 'node:vm';

const renderer = path.join(path.dirname(fileURLToPath(import.meta.url)), '../src/renderer');
const source = await readFile(path.join(renderer, 'shared/canvas-guard.js'), 'utf8');

function openPage(platform = 'win32') {
    let now = 0;
    const page = { api: { platform, sendDebugLog() {} }, performance: { now: () => now } };
    page.window = page;
    vm.runInNewContext(source, page);
    const newCanvas = (id) => {
        const canvas = Object.assign(new EventTarget(), { id, style: { visibility: '' }, options: null });
        canvas.getContext = (kind, options) => { canvas.options = options; return { kind }; };
        canvas.lose = () => canvas.dispatchEvent(new Event('contextlost'));
        canvas.restore = () => canvas.dispatchEvent(new Event('contextrestored'));
        return canvas;
    };
    return { guard: page.CanvasGuard, newCanvas, wait: (ms) => { now += ms; } };
}

test('a lost layer is out of sight until it is back, and then drawn again', () => {
    const { guard, newCanvas } = openPage();
    for (const watch of ['durable', 'redrawable']) {
        const canvas = newCanvas(watch);
        const drawn = [];
        // Drawing on a hidden layer is fine, but it must be visible in the same frame.
        guard[watch](canvas, () => drawn.push(canvas.style.visibility));
        canvas.lose();
        assert.equal(canvas.style.visibility, 'hidden', watch);
        assert.deepEqual(drawn, [], watch);
        canvas.restore();
        assert.deepEqual(drawn, [''], watch);
    }
});

test('the overlay counts as intact only when every layer is back', () => {
    const { guard, newCanvas } = openPage();
    const [picture, dim] = [newCanvas('screen'), newCanvas('overlay')];
    guard.durable(picture, () => {});
    guard.redrawable(dim, () => {});
    assert.equal(guard.intact(), true);
    picture.lose();
    dim.lose();
    dim.restore();
    assert.equal(guard.intact(), false);
    picture.restore();
    assert.equal(guard.intact(), true);
});

test('a layer that stays away past the browser\'s own attempts is given up on', () => {
    const { guard, newCanvas, wait } = openPage();
    const canvas = newCanvas('draw');
    guard.redrawable(canvas, () => {});
    wait(60_000);
    assert.equal(guard.hopeless(), false, 'nothing was lost');
    canvas.lose();
    wait(2_500); // the browser may still bring it back
    assert.equal(guard.hopeless(), false);
    wait(600);
    assert.equal(guard.hopeless(), true);
    canvas.restore();
    assert.equal(guard.hopeless(), false);
});

test('the picture is kept outside graphics memory, on Windows only', () => {
    for (const [platform, expected] of [['win32', true], ['darwin', false]]) {
        const { guard, newCanvas } = openPage(platform);
        const canvas = newCanvas('screen');
        assert.equal(guard.durable(canvas, () => {}).kind, '2d');
        assert.equal(canvas.options.willReadFrequently, expected, platform);
    }
});

// An overlay that draws its picture any other way turns white again.
test('every capture overlay uses it', async (t) => {
    for (const name of ['snipper', 'ocr', 'recorder', 'scroller']) {
        await t.test(name, async () => {
            const html = await readFile(path.join(renderer, `${name}/${name}.html`), 'utf8');
            const script = await readFile(path.join(renderer, `${name}/${name}.js`), 'utf8');
            const [guard, own] = ['shared/canvas-guard.js', `src="${name}.js"`].map((s) => html.indexOf(s));
            assert.ok(guard > 0 && own > guard, 'canvas-guard.js must be loaded before the page script');
            assert.match(script, /const ctx = CanvasGuard\.durable\(canvas, paintScreen\);/);
        });
    }
});
