// Unit tests for how the capture overlay is brought on screen (Windows).
//
// Run with:  npm test
//
// The property under test is that the user never sees the overlay window's FIRST show. The
// window outlives a session, and showing it puts the last composited frame on screen — on the
// first show that is not the screenshot. So the app rehearses once while the window is cloaked,
// and the page has to tell a rehearsal from a real capture: announcing "ready" for a blank
// rehearsal frame would put an empty overlay in front of the user, and staying silent would
// keep a real one hidden. See windows/capture_pool.rs (`rehearse`, `present`).

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import vm from 'node:vm';

const source = await readFile(path.join(
    path.dirname(fileURLToPath(import.meta.url)),
    '../src/renderer/shared/api-tauri.js'
), 'utf8');

// Loads the bridge into a page stand-in: `calls` is what it told the app, `emit` delivers an
// event to it, `frame` runs one animation frame. `guard` plays canvas-guard.js; `storage` is
// what survives a reload.
function openPage({ platform = 'win32', label = 'capture-0', guard, storage = new Map(), selection = '' } = {}) {
    const calls = [];
    const listeners = new Map();
    const handlers = {};
    const style = {};
    let frames = [];
    let reloads = 0;
    const page = {
        __COPYBOARD_BOOT__: { platform, i18n: {}, theme: {} },
        __TAURI__: {
            core: { Channel: class {}, invoke: async (cmd) => { calls.push(cmd); } },
            event: { listen: async (name, handler) => { listeners.set(name, handler); } },
            webviewWindow: { getCurrentWebviewWindow: () => ({ label }) },
        },
        addEventListener(type, handler) { handlers[type] = handler; },
        getSelection: () => selection,
        document: { documentElement: { style }, addEventListener(type, handler) { handlers[type] = handler; } },
        location: { pathname: '/snipper/snipper.html', search: '?n=1', reload: () => { reloads++; } },
        sessionStorage: {
            getItem: (key) => storage.get(key) ?? null,
            setItem: (key, value) => storage.set(key, value),
            removeItem: (key) => storage.delete(key),
        },
        CanvasGuard: { intact: () => true, hopeless: () => false, ...guard },
        requestAnimationFrame: (cb) => frames.push(cb),
        ImageData: class { constructor(width, height) { Object.assign(this, { width, height }); } },
        console: { warn() {}, error() {}, log() {} },
    };
    page.window = page;
    vm.runInNewContext(source, page);
    return {
        api: page.api,
        calls,
        style,
        reloads: () => reloads,
        listens: (name) => listeners.has(name),
        emit: (name, payload) => listeners.get(name)({ payload }),
        frame: () => { const due = frames; frames = []; due.forEach((cb) => cb()); },
        handlers,
    };
}

// What snipper.js does with a frame: paint it, then announce it.
const paintAndAnnounce = (page, seen) => (image) => { seen.push(image); page.api.notifyReady(); };
const shows = (page) => page.calls.filter((c) => c === 'snip_ready' || c === 'snip_shown');
const capture = { mode: 'draw', width: 800, height: 600 };

test('a rehearsal paints a blank frame and never asks to be shown', () => {
    const page = openPage();
    const seen = [];
    page.api.onCaptureScreen(paintAndAnnounce(page, seen));
    page.emit('capture-rehearsal', [800, 600]);

    assert.deepEqual([seen[0].width, seen[0].height], [800, 600]);
    for (let i = 0; i < 3; i++) page.frame();
    assert.deepEqual(shows(page), [], 'reported before its frame could reach the screen');
    page.frame();
    assert.deepEqual(shows(page), ['snip_shown']);
});

test('a real capture is announced, also when it lands in the middle of a rehearsal', async () => {
    const page = openPage();
    let announce = () => {};
    // The rehearsal frame is still being painted when the real one arrives.
    page.api.onCaptureScreen(() => { announce = () => page.api.notifyReady(); });
    page.emit('capture-rehearsal', [800, 600]);
    await page.emit('capture-screen', capture);
    announce();
    assert.deepEqual(shows(page), ['snip_ready']);
});

test('nothing is painted before there is a screenshot to show', async () => {
    const page = openPage();
    page.api.onCaptureScreen(paintAndAnnounce(page, []));
    assert.equal(page.style.visibility, 'hidden');
    await page.emit('capture-screen', capture);
    assert.equal(page.style.visibility, '');
});

test('once on screen the whole page is repainted, then reported', () => {
    const page = openPage();
    page.api.onCaptureScreen(() => {});
    page.emit('capture-shown', null);
    assert.equal(page.style.opacity, '0.999');
    for (let i = 0; i < 4; i++) page.frame();
    assert.equal(page.style.opacity, '');
    assert.deepEqual(shows(page), ['snip_shown']);
});

test('a lost canvas holds the report back until it is drawn again', () => {
    let intact = false;
    const page = openPage({ guard: { intact: () => intact } });
    page.api.onCaptureScreen(() => {});
    page.emit('capture-shown', null);
    for (let i = 0; i < 10; i++) page.frame();
    assert.deepEqual(shows(page), [], 'the user would have seen an unfinished overlay');
    intact = true;
    for (let i = 0; i < 3; i++) page.frame();
    assert.deepEqual(shows(page), [], 'reported before the redrawn layer could reach the screen');
    page.frame();
    assert.deepEqual(shows(page), ['snip_shown']);
});

// What the user did by hand: close the white screen and capture again.
test('a page whose canvas never came back is replaced, and the new one asks for a picture', async () => {
    const storage = new Map();
    const settled = () => new Promise((resolve) => setImmediate(resolve));

    const broken = openPage({ storage, guard: { hopeless: () => true } });
    const seen = [];
    broken.api.onCaptureScreen(paintAndAnnounce(broken, seen));
    await settled();
    assert.equal(broken.calls.includes('capture_retry'), false);
    await broken.emit('capture-screen', capture);
    assert.deepEqual([broken.reloads(), seen.length, shows(broken)], [1, 0, []]);

    const fresh = openPage({ storage });
    fresh.api.onCaptureScreen(paintAndAnnounce(fresh, seen));
    await settled();
    // Only once it listens: a picture sent earlier would be lost.
    assert.deepEqual(fresh.calls.filter((c) => /^(window_ready|capture_retry)$/.test(c)), ['window_ready', 'capture_retry']);
    await fresh.emit('capture-screen', capture);
    assert.deepEqual([fresh.reloads(), seen.length, shows(fresh)], [0, 1, ['snip_ready']]);

    const next = openPage({ storage });
    next.api.onCaptureScreen(() => {});
    await settled();
    assert.equal(next.calls.includes('capture_retry'), false, 'asked again without a reason');
});

test('windows that are built for each use are left alone', async (t) => {
    for (const other of [{ platform: 'darwin' }, { label: 'widget' }]) {
        await t.test(JSON.stringify(other), async () => {
            const page = openPage({ ...other, guard: { hopeless: () => true } });
            page.api.onCaptureScreen(paintAndAnnounce(page, []));
            assert.equal(page.style.visibility, undefined);
            assert.equal(page.listens('capture-rehearsal'), false);
            await page.emit('capture-screen', capture);
            assert.deepEqual([page.reloads(), shows(page)], [0, ['snip_ready']]);
        });
    }
});

// "Save image as" on a picture that was drawn on saved it without what was drawn.
test('a right click brings up the browser\'s own menu only where there is text to work with', () => {
    const rightClick = (page, { writing = false } = {}) => {
        let shown = true;
        page.handlers.contextmenu({
            target: { closest: (selector) => (writing && selector === ':read-write' ? {} : null) },
            preventDefault: () => { shown = false; },
        });
        return shown;
    };
    assert.equal(rightClick(openPage()), false);
    assert.equal(rightClick(openPage(), { writing: true }), true);
    assert.equal(rightClick(openPage({ selection: 'copied from here' })), true);
});

// WebKit has no `-webkit-app-region: drag`, and Tauri's own listener makes the window jump.
test('a press on a marked bar moves the window on a Mac, and only that', () => {
    const moves = (mark, { platform = 'darwin', button = 0, detail = 1 } = {}) => {
        const page = openPage({ platform });
        let taken = false;
        page.handlers.mousedown?.({
            button,
            detail,
            target: { closest: () => (mark === null ? null : { dataset: { tauriDragRegion: mark } }) },
            preventDefault() {},
            stopImmediatePropagation: () => { taken = true; },
        });
        assert.equal(taken, page.calls.includes('drag_window'), 'Tauri hears of a press exactly when we leave it');
        return taken;
    };
    assert.equal(moves('deep'), true);
    assert.equal(moves(''), true);
    assert.equal(moves(undefined), false, 'a button');
    assert.equal(moves('false'), false, 'the space between the buttons');
    assert.equal(moves(null), false, 'the rest of the page');
    assert.equal(moves('deep', { button: 2 }), false);
    assert.equal(moves('deep', { detail: 2 }), false, 'a double click makes the window larger');
    assert.equal(moves('deep', { platform: 'win32' }), false, 'the browser does it there');
});
