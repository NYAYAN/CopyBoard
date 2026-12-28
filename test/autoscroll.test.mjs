// Unit tests for the automatic scroll of the scroll capture (autoscroll.js).
//
// Run with:  npm test
//
// Each test plays a whole capture against a simulated application (scroll-sim.mjs) with the
// real stitcher deciding on real pixels, and then asks the only question that matters: does
// the picture hold every row of the page, once and in order? The old loop lost the page in
// most of the applications below and still reported success, with only the top of the page in
// the picture (checklist C7).

import test from 'node:test';
import assert from 'node:assert/strict';
import { BAR, capture, faults, makePage } from './scroll-sim.mjs';

const ROWS = 3000;
const HEIGHT = 540;
const page = makePage(ROWS);

function whole(options, { on = page, from = 0, to = ROWS } = {}) {
    const result = capture(on, { height: HEIGHT, ...options });
    assert.equal(faults(result.rows, from, to, on), '', `ended as "${result.done}" after ${result.ms} ms`);
    assert.equal(result.done, 'still', 'the capture ends by itself once the page stands still');
    assert.equal(result.lost, false);
    return result;
}

test('a page that answers at once is captured whole', () => {
    whole({ lag: 40 });
});

for (const lag of [250, 300, 600, 1000]) {
    test(`a page that answers ${lag} ms late is captured whole`, () => {
        whole({ lag });
    });
}

test('what is sent but not yet seen stays within what the stitcher can follow', () => {
    for (const options of [{ lag: 40 }, { lag: 300 }, { lag: 600 }, { px: 100, lag: 200 }, { px: 16, lag: 300 }]) {
        const { ahead } = whole(options);
        assert.ok(ahead > 0.1 && ahead <= 1, `${JSON.stringify(options)}: ${ahead.toFixed(2)} of the reach`);
    }
});

// Seen on GitHub's Macs: the first notch took 0.9 s to land. The old loop had turned round by
// then, took the late movement as proof that UP works and scrolled back to the top.
test('an application that is asleep at the start does not turn the capture round', () => {
    whole({ lag: 60, first: { n: 1, lag: 900 } });
    whole({ lag: 60, first: { n: 6, lag: 2400 } });
});

// The rows of a table look alike: 66 rows down, under a pinned bar, the stitcher reads the very
// first moving frame as 7 rows UP. Taken at its word, the capture ran back to the top.
test('a misread first frame does not turn the capture round', () => {
    const rows = 2145, height = 321;
    whole({ height, header: 69, px: 100, lag: 71, glide: 104, hitch: { every: 3003, ms: 293 }, seed: 5251 },
        { on: makePage(rows, { seed: 5251, table: true }), to: rows });
});

// Halfway down a page both ways answer. When the application wakes up so late that both have
// been tried, their sum says nothing; the first movement does.
test('having tried both ways does not turn the capture round', () => {
    for (const options of [{ swallow: 900, lag: 950 }, { swallow: 700, lag: 1000, px: 100 }]) {
        const { rows } = capture(page, { height: HEIGHT, start: 900, ...options });
        assert.equal(faults(rows, rows[0], ROWS), '');
        assert.ok(rows[0] >= 800, `began at row ${rows[0]}`);
    }
});

test('first notches that never arrive are sent again', () => {
    whole({ swallow: 650 });
    whole({ swallow: 2000 });
});

test('a page that keeps hitching is captured whole', () => {
    whole({ hitch: { every: 1500, ms: 220 } });
    whole({ hitch: { every: 900, ms: 400 } });
    whole({ hitch: { every: 3000, ms: 1000 }, lag: 150 });
});

test('a notch may be of any size, glide, or vary along the page', () => {
    whole({ px: 16 });
    whole({ px: 150 });
    whole({ px: 100, glide: 60 });
    whole({ px: 300, glide: 80 });
    // A spreadsheet scrolls by rows, and rows differ in height.
    whole({ px: (at) => (at % 900 < 450 ? 54 : 96), lag: 120 });
});

test('a page standing at its end is captured upwards', () => {
    whole({ start: ROWS - HEIGHT });
});

test('a wheel that runs the other way round is noticed', () => {
    whole({ inverted: true });
});

test('content that moves on its own does not stop the scroll', () => {
    whole({ live: { top: 200, rows: 60 } });
});

test('the page is found again after the user turned the wheel as well', () => {
    for (const nudge of [{ at: 1500, px: 700 }, { at: 1500, px: 1200 }, { at: 2000, px: -600 }]) {
        const { backs, gaps } = whole({ nudge });
        assert.ok(gaps > 0, 'the page was lost for a while');
        assert.ok(backs > 0, 'and had to be looked for');
    }
});

test('notches refused while the pointer is outside the region are not counted', () => {
    const { ahead } = whole({ away: { from: 1500, to: 3000 } });
    assert.ok(ahead <= 1);
});

// Blank rows at the top of a page look like a pinned bar: they are the same in the first two
// frames. The picture gets them from the frame that gave its top, where they are the page's
// own first rows; the last frame would put some other part of the page there (checklist C8).
test('blank rows at the top of the page stay the top of the picture', () => {
    for (const lag of [40, 300]) {
        const { headerHeight } = whole({ lag }, { on: makePage(ROWS, { blank: 140 }) });
        assert.ok(headerHeight > 50, 'the blank rows were taken for a pinned bar');
    }
});

// The stream can hand over a frame that is half the new picture and half the one before, or one
// whose new rows are still blank (see stitcher.js). What it gave is taken back.
test('frames caught half painted leave nothing behind in the picture', () => {
    // Every tenth frame, and now and then two in a row: far more than any machine was seen to do.
    for (const options of [{ torn: 0.1 }, { late: 0.1 }]) {
        for (const more of [{ lag: 300 }, { px: 100, glide: 100, header: 60 }, { start: ROWS - HEIGHT }]) {
            const runs = [1, 2, 3, 4].map((seed) => whole({ ...options, ...more, seed }));
            const [half, undone] = ['half', 'undone'].map((what) => runs.reduce((sum, run) => sum + run[what], 0));
            assert.ok(half > 0 && undone > 0, `${JSON.stringify({ ...options, ...more })}: ${half} half painted, ${undone} noticed`);
        }
        whole({ ...options, height: 700 }, { on: makePage(ROWS, { table: true }) });
    }
});

// The same in the places where it once went wrong all the same.
test('a half painted frame does no harm at the start, at the end or when only a few rows of it are new', () => {
    // The very first movement, going up: the frame matches nothing, and the capture went down.
    whole({ height: 666, lag: 115, fps: 23, start: Infinity, torn: 0.05, seed: 17044 },
        { on: makePage(5366, { seed: 17044 }), to: 5366 });
    // Rows still blank in what is taken for a pinned bar, where the stitcher does not look: at the
    // end of the page, and going up at its beginning.
    whole({ height: 750, px: 30, lag: 142, fps: 29, late: 0.2, seed: 41074 },
        { on: makePage(3398, { seed: 41074 }), to: 3398 });
    whole({ height: 459, px: 30, lag: 57, fps: 39, start: Infinity, late: 0.2, seed: 9141 },
        { on: makePage(4533, { seed: 9141 }), to: 4533 });
    // Going up, rows still blank: they have to be filled at once, two frames on it is too late.
    whole({ height: 435, lag: 152, fps: 28, start: Infinity, late: 0.2, seed: 21005 },
        { on: makePage(5002, { seed: 21005 }), to: 5002 });
    whole({ start: Infinity, torn: 0.2, seed: 6 });
    // One step of almost half the region.
    whole({ height: 660, px: 53, lag: 170, fps: 29, start: Infinity, torn: 0.2, seed: 25072 },
        { on: makePage(4112, { seed: 25072 }), to: 4112 });
});

// The first frame after such a bar can look half painted and be left out (see stitcher.js). When
// the page ends there no other frame comes: it is looked at once more, or its rows would be missing.
test('a bar that comes up near the end of the page does not cost the last rows', () => {
    const end = ROWS - HEIGHT;
    for (const left of [20, 60, 130]) {
        for (const px of [40, 53]) {
            for (const [start, from] of [[0, end - left], [end, left]]) {
                const { rows, done } = capture(page, { height: HEIGHT, px, start, bar: { from, rows: 48 } });
                assert.deepEqual([rows.length, done], [ROWS, 'still'], `from ${start}, ${px} px a notch, ${left} rows left`);
                assert.ok(rows.every((row, i) => row === i || row === BAR));
            }
        }
    }
});

test('when the page cannot be scrolled the user is told soon', () => {
    const deaf = capture(page, { height: HEIGHT, swallow: Infinity });
    assert.equal(deaf.done, 'manual');
    assert.ok(deaf.ms < 4500, `${deaf.ms} ms`);
    // One notch jumps further than two frames can overlap: nothing to be done but say so.
    const leaps = capture(page, { height: HEIGHT, px: 300 });
    assert.equal(leaps.done, 'manual');
    assert.ok(leaps.ms < 4500, `${leaps.ms} ms`);
});
