// Unit tests for what the image editor knows about the marks on a picture.
//
// Run with:  npm test
//
// What matters: undo and redo lead back to exactly what was there, a mark stays on the spot
// of the picture it was drawn on when the picture is cut or turned, a click finds the mark the
// eye would pick, and a handle pulls only what it is on. See src/renderer/viewer/marks.js.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import vm from 'node:vm';

const viewer = path.join(path.dirname(fileURLToPath(import.meta.url)), '../src/renderer/viewer');
const page = {};
page.window = page;
vm.runInNewContext(await readFile(path.join(viewer, 'marks.js'), 'utf8'), page);
const M = page.ViewerMarks;

// Objects made inside the vm have another realm's prototypes; compare plain copies.
const plain = (v) => JSON.parse(JSON.stringify(v));
const same = (a, b) => assert.deepEqual(plain(a), plain(b));

const INK = { color: '#ff3b30', size: 4 };
const pen = (...points) => ({ tool: 'pen', ...INK, points });
const drag = (tool, from, to) => ({ tool, ...INK, from, to });
const text = (x, y, w = 100, h = 20) => ({ tool: 'text', ...INK, x, y, w, h, text: 'abc', turn: 0 });
const number = (x, y, n = 1) => ({ tool: 'number', ...INK, x, y, r: 12, n, turn: 0 });
const ALL = [
    pen([10, 20], [30, 60], [50, 40]), { ...pen([5, 5], [90, 5]), tool: 'highlight' },
    drag('rect', [20, 30], [120, 90]), drag('circle', [200, 40], [140, 100]),
    drag('arrow', [60, 150], [20, 110]), drag('blur', [150, 120], [220, 170]), text(40, 130), number(170, 30),
];

// ── Steps ───────────────────────────────────────────────────────────────────

test('undo and redo walk the same steps back and forth', () => {
    const marks = [pen([1, 1], [2, 2]), drag('rect', [5, 5], [9, 9]), number(20, 20)];
    let doc = M.start();
    const seen = [plain(doc.now)];
    marks.forEach((_, i) => {
        doc = M.change(doc, { marks: marks.slice(0, i + 1) });
        seen.push(plain(doc.now));
    });
    for (let i = seen.length - 2; i >= 0; i--) { doc = M.undo(doc); same(doc.now, seen[i]); }
    for (let i = 1; i < seen.length; i++) { doc = M.redo(doc); same(doc.now, seen[i]); }
});

test('there is nothing before the first step and nothing after the last', () => {
    const empty = M.start();
    assert.equal(M.undo(empty), empty);
    assert.equal(M.redo(empty), empty);
    const one = M.change(empty, { marks: [number(1, 1)] });
    assert.equal(M.redo(one), one);
});

test('a new step after undo drops what could have been redone', () => {
    let doc = M.change(M.start(), { marks: [number(1, 1)] });
    doc = M.change(M.undo(doc), { marks: [number(5, 5)] });
    assert.equal(doc.next.length, 0);
    assert.equal(M.redo(doc), doc);
    assert.equal(doc.now.marks[0].x, 5);
});

test('clearing, cutting and turning can be undone like a stroke', () => {
    const drawn = M.change(M.start(), { marks: ALL });
    const cleared = M.change(drawn, { marks: [], view: M.turn(M.whole(300, 200)) });
    same(M.undo(cleared).now, { marks: ALL, view: null });
});

// ── Where the marks are ─────────────────────────────────────────────────────

test('moving a mark moves its bounds by as much, whatever the mark', () => {
    for (const m of ALL) {
        const [x, y, w, h] = M.bounds(m);
        same(M.bounds(M.shift(m, 7, -3)), [x + 7, y - 3, w, h]);
    }
});

test('the original is left as it was', () => {
    const before = plain(ALL);
    for (const m of ALL) { M.shift(m, 5, 5); M.turnMark(m, 200); }
    same(ALL, before);
});

test('four quarter turns bring a mark back to where it was', () => {
    for (const m of ALL) {
        let turned = m, size = [300, 200];
        for (let i = 0; i < 4; i++) { turned = M.turnMark(turned, size[1]); size = [size[1], size[0]]; }
        same(turned, m);
    }
});

test('a turned mark covers the turned place, the written ones too', () => {
    const height = 200;
    for (const m of ALL) {
        const [x, y, w, h] = M.bounds(m);
        same(M.bounds(M.turnMark(m, height)), [height - y - h, x, h, w]);
    }
});

// ── Which mark is clicked ───────────────────────────────────────────────────

test('a line is found on the line and beside it, not further away', () => {
    const line = pen([0, 0], [100, 0]);
    assert.equal(M.markAt([line], [50, 5], 4), line);
    assert.equal(M.markAt([line], [50, 7], 4), null);
    assert.equal(M.markAt([line], [110, 0], 4), null);
});

test('a single dot can be picked up again', () => {
    const dot = pen([10, 10]);
    assert.equal(M.markAt([dot], [12, 11], 2), dot);
});

test('a highlighter is found across its whole width', () => {
    const wide = { ...pen([0, 50], [100, 50]), tool: 'highlight' };
    assert.equal(M.markAt([wide], [50, 59], 0), wide);
    assert.equal(M.markAt([wide], [50, 61], 0), null);
});

test('the one on top wins where two lines cross', () => {
    const below = pen([0, 50], [100, 50]), above = pen([50, 0], [50, 100]);
    assert.equal(M.markAt([below, above], [50, 50], 2), above);
    assert.equal(M.markAt([above, below], [50, 50], 2), below);
});

test('a frame is its line: what it is around can still be pressed', () => {
    for (const tool of ['rect', 'circle']) {
        const frame = drag(tool, [0, 0], [100, 100]), within = number(50, 50, 1);
        assert.equal(M.markAt([frame], [1, 50], 2), frame);
        assert.equal(M.markAt([frame], [50, 50], 2), null);
        assert.equal(M.markAt([within, frame], [50, 50], 2), within);
    }
});

test('what is filled is found anywhere on it', () => {
    const patch = drag('blur', [0, 0], [100, 100]);
    assert.equal(M.markAt([patch], [50, 50], 2), patch);
    assert.equal(M.markAt([patch], [120, 50], 2), null);
});

test('the box around a mark is as large as what was drawn', () => {
    const arrow = drag('arrow', [0, 0], [100, 50]);
    assert.ok(M.inside(arrow, [80, 10]));
    assert.ok(!M.inside(arrow, [80, 60]));
});

test('the corner of the box around a circle is not the circle', () => {
    const circle = drag('circle', [0, 0], [100, 100]);
    assert.equal(M.markAt([circle], [3, 3], 2), null);
    assert.equal(M.markAt([circle], [50, 1], 2), circle);
    assert.equal(M.markAt([circle], [15, 15], 2), circle);
});

test('an arrow has no inside', () => {
    const arrow = drag('arrow', [0, 0], [100, 100]);
    assert.equal(M.markAt([arrow], [50, 50], 2), arrow);
    assert.equal(M.markAt([arrow], [80, 20], 2), null);
});

// ── Numbers ─────────────────────────────────────────────────────────────────

test('numbers go on from the highest one that is there', () => {
    assert.equal(M.nextNumber([]), 1);
    assert.equal(M.nextNumber([number(0, 0, 1), pen([0, 0]), number(0, 0, 2)]), 3);
    assert.equal(M.nextNumber([number(0, 0, 3)]), 4);
});

test('the digit is readable on every ink on the bar', () => {
    const light = ['#ff9f0a', '#ffd60a', '#32d74b', '#ffffff'], dark = ['#ff3b30', '#0a84ff', '#000000', '#8b5cf6'];
    for (const hex of light) assert.equal(M.inkOn(hex), '#000000', hex);
    for (const hex of dark) assert.equal(M.inkOn(hex), '#ffffff', hex);
});

// ── Another size ────────────────────────────────────────────────────────────

const WAYS = [-1, 0, 1].flatMap((x) => [-1, 0, 1].map((y) => [x, y])).filter(([x, y]) => x || y);
const near = (a, b, slack = 1e-9) => assert.ok(a.every((v, i) => Math.abs(v - b[i]) <= slack), `${a} instead of ${b}`);

test('a handle takes its own sides along, and what is opposite to it stays', () => {
    for (const m of ALL.filter((one) => M.handles(one) === 'box')) {
        const [x, y, w, h] = M.bounds(m);
        for (const way of WAYS) {
            const by = [w / 4, h / 4], grown = by.map((v, i) => v * Math.abs(way[i]));
            const got = M.bounds(M.stretch(m, way, by.map((v, i) => v * way[i])));
            near(got, [x - (way[0] < 0 ? grown[0] : 0), y - (way[1] < 0 ? grown[1] : 0), w + grown[0], h + grown[1]]);
        }
    }
});

test('resizing leaves the width of the line alone', () => {
    for (const m of ALL.filter((one) => M.handles(one) === 'box')) assert.equal(M.stretch(m, [1, 1], [50, 50]).size, m.size);
});

test('pulled past the opposite side a mark is mirrored', () => {
    const arrowish = pen([0, 0], [10, 40], [100, 50]);
    same(M.stretch(arrowish, [1, 0], [-200, 0]).points, [[0, 0], [-10, 40], [-100, 50]]);
});

test('a mark is never pressed so flat that it cannot be pulled apart again', () => {
    for (const way of WAYS.filter(([x]) => x)) {
        const flat = M.stretch(drag('rect', [20, 30], [120, 90]), way, [-100 * way[0], 0], { least: 8 });
        assert.equal(Math.abs(flat.to[0] - flat.from[0]), 8);
    }
    // One that was smaller to begin with is not blown up by touching it.
    const small = M.stretch(drag('rect', [20, 30], [23, 90]), [1, 1], [0, 0], { least: 8 });
    same([small.from, small.to], [[20, 30], [23, 90]]);
});

test('with Shift the corners keep the shape', () => {
    const m = drag('rect', [0, 0], [200, 50]);
    for (const way of WAYS.filter(([x, y]) => x && y)) {
        const got = M.stretch(m, way, [40 * way[0], -5], { keep: true });
        const w = Math.abs(got.to[0] - got.from[0]), h = Math.abs(got.to[1] - got.from[1]);
        assert.ok(Math.abs(w / h - 4) < 1e-9 && w > 200, `${w} × ${h}`);
    }
    // A side has only one way to go.
    same(M.stretch(m, [1, 0], [40, 7], { keep: true }).to, [240, 50]);
});

test('every mark shows the handles that do something', () => {
    const shown = Object.fromEntries(ALL.map((m) => [m.tool, M.handles(m)]));
    assert.deepEqual(shown, {
        pen: 'box', highlight: 'across', rect: 'box', circle: 'box', arrow: 'ends', blur: 'box', text: 'corners', number: 'corners',
    });
    assert.equal(M.handles(pen([5, 5], [5, 90])), 'down');
    assert.equal(M.handles(pen([5, 5])), 'none');
    assert.equal(M.handles(pen([5, 5], [5, 5])), 'none');
});

test('a corner dragged along the diagonal changes the size by as much', () => {
    for (const way of WAYS.filter(([x, y]) => x && y)) {
        assert.ok(Math.abs(M.growth([30, 40], way, [30 * way[0], 40 * way[1]]) - 2) < 1e-9);
        assert.ok(Math.abs(M.growth([30, 40], way, [-15 * way[0], -20 * way[1]]) - 0.5) < 1e-9);
        assert.equal(M.growth([30, 40], way, [40 * way[0], -30 * way[1]]), 1, 'sideways is no growth');
    }
});

test('what is written grows away from the corner opposite to the handle, whichever way up', () => {
    const corner = ([x, y, w, h], [a, b]) => [a < 0 ? x : x + w, b < 0 ? y : y + h];
    for (const way of WAYS.filter(([x, y]) => x && y)) {
        for (let turn = 0; turn < 4; turn++) {
            const was = { ...text(40, 130), turn }, still = way.map((v) => -v);
            const got = M.pin({ ...was, w: was.w * 1.7, h: was.h * 1.7 }, was, way);
            near(corner(M.bounds(got), still), corner(M.bounds(was), still));
        }
        const was = number(170, 30), got = M.pin({ ...was, r: 40 }, was, way), still = way.map((v) => -v);
        near(corner(M.bounds(got), still), corner(M.bounds(was), still));
    }
});

test('of a mark that runs off the picture only what can be seen counts', () => {
    const m = drag('blur', [-50, 20], [60, 300]);
    same(M.onPicture(m, 200, 100), [0, 20, 60, 80]);
    same(M.onPicture(drag('blur', [10, 10], [20, 20]), 200, 100), [10, 10, 10, 10]);
    const [, , w, h] = M.onPicture(drag('blur', [250, 20], [300, 60]), 200, 100);
    assert.ok(!w || !h, 'nothing of it is left');
});

// ── The part of the file that is shown ──────────────────────────────────────

// Where a pixel of the file ends up on the picture as shown.
const shown = (v, [x, y]) => {
    const [a, b, c, d, e, f] = M.matrix(v);
    const px = x - v.x, py = y - v.y;
    return [a * px + c * py + e, b * px + d * py + f];
};

test('the picture fills its canvas exactly, whichever way it is turned', () => {
    let v = { x: 30, y: 10, w: 120, h: 80, turn: 0 };
    for (let i = 0; i < 4; i++) {
        const corners = [[30, 10], [150, 10], [30, 90], [150, 90]].map((p) => shown(v, p));
        const [w, h] = M.sizeOf(v);
        assert.equal(Math.min(...corners.map((p) => p[0])), 0);
        assert.equal(Math.min(...corners.map((p) => p[1])), 0);
        assert.equal(Math.max(...corners.map((p) => p[0])), w);
        assert.equal(Math.max(...corners.map((p) => p[1])), h);
        v = M.turn(v);
    }
    assert.equal(v.turn, 0);
});

test('a mark stays on its pixel of the file through cuts and turns in any order', () => {
    const spot = [140, 90]; // in the file, inside every cut below
    for (let order = 0; order < 32; order++) {
        let v = M.whole(300, 200), mark = number(...spot);
        for (let step = 0; step < 5; step++) {
            if (order >> step & 1) {
                mark = M.turnMark(mark, M.sizeOf(v)[1]);
                v = M.turn(v);
            } else {
                // Keep the middle: a tenth off every side.
                const [w, h] = M.sizeOf(v), rect = [w / 10, h / 10, w * 0.8, h * 0.8];
                mark = M.shift(mark, -rect[0], -rect[1]);
                v = M.cut(v, rect);
            }
            const [x, y] = shown(v, spot);
            assert.ok(Math.abs(x - mark.x) < 1e-9 && Math.abs(y - mark.y) < 1e-9, `order ${order}, step ${step}`);
        }
    }
});
