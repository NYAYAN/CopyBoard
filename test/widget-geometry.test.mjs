// Unit tests for the floating widget's page maths.
//
// Run with:  npm test
//
// Two properties matter: the button stays where it is while the size changes, and the
// history list stays where it is while its contents change. See
// src/renderer/widget/geometry.js.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import vm from 'node:vm';

const widget = path.join(path.dirname(fileURLToPath(import.meta.url)), '../src/renderer/widget');
const page = {};
page.window = page;
vm.runInNewContext(await readFile(path.join(widget, 'geometry.js'), 'utf8'), page);
const G = page.WidgetGeometry;
const css = await readFile(path.join(widget, 'widget.css'), 'utf8');

// Objects made inside the vm have another realm's prototypes; compare plain copies.
const plain = (v) => JSON.parse(JSON.stringify(v));
const list = (names) => [...names].map((id) => ({ id }));

// The 48px disc in its 68px column, as the page measures it.
const button = (side, up) => {
    const c = G.center(side, up);
    return { x: c.x - 24, y: c.y - 24, w: 48, h: 48 };
};

test('the clickable disc grows around one point, wherever the layout puts it', () => {
    for (const side of ['left', 'right']) {
        for (const up of [false, true]) {
            for (const scale of [0.5, 0.8, 1, 1.37, 1.5]) {
                const v = G.view({ side, up, ax: 612, ay: 90, scale, dpr: 1 }, { devicePixelRatio: 1 });
                const c = G.area(v, button(side, up), true);
                assert.equal(c.kind, 'circle');
                for (const [got, want] of [[c.cx, 612], [c.cy, 90], [c.r, 24 * scale]]) {
                    assert.ok(Math.abs(got - want) < 1e-9, `${side} ${up} ${scale}: ${got} != ${want}`);
                }
            }
        }
    }
});

test('the panel opens away from the screen edge and scales with the button', () => {
    const panel = { x: 0, y: 10, w: 350, h: 400 }; // .history-panel on the right side
    const v = G.view({ side: 'right', up: false, ax: 612, ay: 54, scale: 1.5, dpr: 1 }, { devicePixelRatio: 1 });
    assert.deepEqual(plain(G.area(v, panel)), { kind: 'rect', x: 36, y: 15, w: 525, h: 600 });
});

test("Windows' text size setting does not move the button", () => {
    // 125% text: WebView2 reports 1.25 on a 100% screen, but the window keeps its size.
    const v = G.view({ side: 'right', up: false, ax: 612, ay: 54, scale: 1, dpr: 1 }, { devicePixelRatio: 1.25 });
    assert.equal(v.k, 0.8);
    // A press on the middle of the disc, in the page's own pixels.
    assert.deepEqual(plain(G.fromCenter(v, { clientX: 612 * 0.8, clientY: 54 * 0.8 })), { gx: 0, gy: 0 });
});

test('without a reported layout the button sits in the corner of the window', () => {
    const at = (side, up) => {
        const v = G.view({ side, up }, { innerWidth: 418, innerHeight: 404, devicePixelRatio: 2 });
        return [v.ax, v.ay, v.scale, v.k];
    };
    assert.deepEqual(at('right', false), [384, 36, 1, 1]);
    assert.deepEqual(at('left', false), [34, 36, 1, 1]);
    assert.deepEqual(at('right', true), [384, 368, 1, 1]);
});

test('the list keeps its place when its contents change', () => {
    const before = list('abcdefghij');
    const at = (row, extra = 0) => row * G.ROW + extra;
    // Row d is at the top of the view, 11px of it already scrolled off.
    const keep = (after) => G.keepScroll(before, list(after), at(3, 11));
    assert.equal(keep('abcdefghij'), at(3, 11), 'nothing changed');
    assert.equal(keep('Xabcdefghij'), at(4, 11), 'something was copied');
    assert.equal(keep('dabcefghij'), at(0, 11), 'the top row was copied again: it is first now');
    assert.equal(keep('abcdefhij'), at(3, 11), 'a row further down was deleted');
    assert.equal(keep('bcdefghij'), at(2, 11), 'a row above was deleted');
    assert.equal(keep('abcefghij'), at(3, 11), 'the top row was deleted: the next one takes its place');
    assert.equal(keep('abc'), at(2, 11), 'everything below is gone: stay at the end');
    assert.equal(keep('XYZ'), 0, 'a different list');
});

test('a list at its beginning stays there, so a new copy is seen', () => {
    assert.equal(G.keepScroll(list('abc'), list('Xabc'), 0), 0);
    assert.equal(G.keepScroll(list('abc'), list('Xabc'), 6), 0);
});

test('an item that was put back is scrolled into view, and only if needed', () => {
    const items = list('abcdefghijklmnopqrst');
    const height = 300;
    assert.equal(G.showRow(items, 'k', 200, height), 200, 'already visible');
    assert.equal(G.showRow(items, 'c', 200, height), 2 * G.ROW, 'above the view');
    assert.equal(G.showRow(items, 't', 200, height), 20 * G.ROW - height, 'below the view');
    assert.equal(G.showRow(items, '?', 200, height), 200, 'not in the list');
});

test('a deleted item remembers what was around it', () => {
    const items = list('abc');
    assert.deepEqual(plain(G.neighbours(items, 'b')), { above: 'a', below: 'c' });
    assert.deepEqual(plain(G.neighbours(items, 'a')), { above: null, below: 'b' });
    assert.deepEqual(plain(G.neighbours(items, 'c')), { above: 'b', below: null });
    assert.deepEqual(plain(G.neighbours(items, '?')), { above: null, below: null });
});

test('the stylesheet agrees with the numbers', () => {
    const rule = (selector) => css.slice(css.indexOf(`\n${selector} {`)).split('}')[0];
    const c = G.center('right', false);
    assert.match(rule('#stage'), new RegExp(`width: ${G.STAGE_W}px;\\s+height: ${G.STAGE_H}px;`));
    assert.match(rule('#stage'), new RegExp(`right: -${G.STAGE_W - c.x}px;\\s+top: -${c.y}px;`));
    assert.match(rule('.history-item'), new RegExp(`height: ${G.ROW}px;`));
    assert.match(rule('.widget-btn'), new RegExp(`width: ${2 * G.BUTTON_R}px;`));
});
