// Simulates an application whose page the automatic scroll is driving, on a virtual clock.
//
// The parts under test are the real ones: the stitcher decides on real pixels and the
// automatic scroll sees only those decisions, exactly as in scroller.js. What is simulated is
// everything that varies between machines and applications and that a developer's own PC
// never shows: how late the page answers, how it hitches, whether the first wheel events
// arrive at all, whether a notch jumps or glides.

import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

// The app ships as "type": "commonjs"; a data: URL forces ESM parsing (see stitcher.test.mjs).
async function load(file) {
    const at = path.join(path.dirname(fileURLToPath(import.meta.url)), '../src/renderer/scroller', file);
    return import('data:text/javascript;base64,' + (await readFile(at)).toString('base64'));
}
export const { createStitcher } = await load('stitcher.js');
export const { createAutoScroll } = await load('autoscroll.js');

export function random(seed) {
    let a = seed;
    return () => {
        a = (a + 0x6D2B79F5) | 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

const WIDTH = 128;               // the strip scroller.js matches on (PROFILE_W)

/// A page of text: lines of strokes a few rows tall with gaps between them, so neighbouring
/// rows look alike the way real ones do. `blank` leaves that many empty rows at the top;
/// `table` makes every line the same but for its last cells, like a list of records.
export function makePage(rows, { seed = 1, blank = 0, table = false } = {}) {
    const rnd = random(seed);
    const data = new Uint8Array(rows * WIDTH).fill(245);
    const line = (at, tall, from) => {
        for (let x = from; x < WIDTH - 6; x += 2) {
            if (rnd() < 0.15) continue;                       // a space
            for (let y = 0; y < tall;) {
                const run = 1 + Math.floor(rnd() * 3), v = 40 + Math.floor(rnd() * 200);
                for (const stop = Math.min(tall, y + run); y < stop; y++) {
                    if (at + y < rows) data.fill(v, (at + y) * WIDTH + x, (at + y) * WIDTH + x + 2);
                }
            }
        }
    };
    if (table) {
        const [tall, pitch, first] = [11, 24, blank + 6];
        line(first, tall, 4);
        for (let at = first + pitch; at < rows; at += pitch) {
            for (let y = 0; y < tall && at + y < rows; y++) {
                data.copyWithin((at + y) * WIDTH, (first + y) * WIDTH, (first + y + 1) * WIDTH);
                data.fill(245, (at + y) * WIDTH + 96, (at + y + 1) * WIDTH);
            }
            line(at, tall, 96);
        }
    } else {
        for (let at = blank; at < rows; at += 14 + Math.floor(rnd() * 14)) line(at, 9 + Math.floor(rnd() * 4), 4 + Math.floor(rnd() * 20));
    }
    return { rows, data };
}

const TICK_MS = 60;              // scroller.js AUTO_TICK_MS
const IDLE_FINISH_MS = 2500;
const COMMIT_STALL_MS = 12000;
const STALL_GIVEUP_MS = 8000;
const LEFT_OUT_MS = 150;

/// What `rows` says where a bar covered the page.
export const BAR = -2;

/// Runs one capture and returns what the picture would be made of: `rows`, the page row
/// behind every picture row, and `ahead`, the most the page still had to move (pixels sent
/// but not on screen yet) as a share of what the stitcher could follow at that moment.
///
///   height    rows in the region            start     where the page stands at the beginning
///   px        pixels per notch, or f(y)     fps       how often the page repaints
///   lag       ms from the wheel to the page answering, or f(t)
///   first     { n, lag }: the first n notches all arrive this long after the first one
///   swallow   notches sent in the first so many ms never arrive
///   hitch     { every, ms }: the application stands still this long, over and over
///   glide     ms a notch takes to settle (smooth scrolling); 0 jumps
///   header    sticky rows at the top        live      { top, rows } changing on their own
///   bar       { from, rows }: once the page has come to `from`, a bar covers the last rows of
///             the region (they come out as BAR)
///   away      { from, to }: the pointer is outside the region, nothing is sent
///   nudge     { at, px }: the user turns the wheel themselves, once
///   inverted  the wheel runs the other way round
///   torn      share of the movements the stream catches half painted: the rows above some line
///             are new, those below it still the picture before; it can happen several times running
///   late      share of the movements whose new rows are still blank in the first frame
export function capture(page, {
    height = 540, start = 0, px = 40, lag = 40, fps = 30, first = null, swallow = 0, hitch = null,
    glide = 0, header = 0, bar = null, live = null, away = null, nudge = null, inverted = false, torn = 0, late = 0,
    seed = 1, limit = 120000,
    auto: make = createAutoScroll, trace = null
} = {}) {
    const rnd = random(seed);
    const end = Math.max(0, page.rows - height);
    const lagAt = typeof lag === 'function' ? lag : () => lag;
    const pxAt = typeof px === 'function' ? px : () => px;
    const hitched = (t) => hitch && t > hitch.every && t % hitch.every < hitch.ms;

    let goal = Math.min(start, end), place = goal, shown = -1, whole = true, at = null, sampled = 0, leftOut = false;
    let queue = [], arrival = 0, sentCount = 0, began = 0;

    const stitcher = createStitcher();
    const auto = make({ height, reach: () => stitcher.reach, now: 0 });
    const strip = [];                 // page row per picture row
    // The base frame and the frames that gave the two ends, each with the one before it.
    let baseAt = [], top = [], bottom = [];
    let moved = 0, progressed = 0, motion = 0, lost = false, backs = 0, ahead = 0, half = 0;

    // `rows` is the page row behind every row of the region, -1 where nothing is painted yet.
    const draw = (rows) => {
        const data = new Uint8ClampedArray(WIDTH * height * 4);
        for (let r = 0; r < height; r++) {
            const own = live && r >= live.top && r < live.top + live.rows;
            for (let x = 0; x < WIDTH; x++) {
                const v = r < header ? 40 + r % 7 * 9 + (x % 5) * 11 : own ? Math.floor(rnd() * 256)
                    : rows[r] === BAR ? 90 + (r - height + bar.rows) * 3 % 40 + (x % 7) * 13
                    : rows[r] < 0 ? 245 : page.data[rows[r] * WIDTH + x];
                const p = (r * WIDTH + x) * 4;
                data[p] = data[p + 1] = data[p + 2] = v;
                data[p + 3] = 255;
            }
        }
        return { width: WIDTH, height, data };
    };
    const rowsOf = (rows, from, count) => rows.slice(from, from + count);
    const view = (y, old) => {
        const covered = bar && (start > bar.from ? y <= bar.from : y >= bar.from) ? height - bar.rows : height;
        const rows = Array.from({ length: height }, (_, r) => (r < covered ? y + r : BAR));
        whole = true;
        if (old < 0 || old === y) return rows;
        const dice = torn || late ? rnd() : 1;
        if (dice >= torn + late) return rows;
        whole = false;
        const line = dice < torn ? Math.floor(rnd() * height) : height - Math.abs(y - old);
        if (dice < torn) return rows.map((row, r) => (r < line ? row : old + r));
        return rows.map((row, r) => ((y > old ? r >= line : r < height - line) ? -1 : row));
    };

    const phase = Math.floor(rnd() * TICK_MS), frameMs = 1000 / fps;
    let nextFrame = Math.floor(rnd() * frameMs), done = null, t = 0;
    for (; !done && t < limit; t++) {
        if (nudge && t === nudge.at) queue.push({ at: arrival = Math.max(arrival, t), px: nudge.px });
        // The application: takes the wheel events that have arrived, then moves.
        if (!hitched(t)) {
            while (queue.length && queue[0].at <= t) {
                goal = Math.min(end, Math.max(0, goal + queue.shift().px));
            }
            if (!glide || Math.abs(goal - place) < 0.5) place = goal;
            else place += (goal - place) * (1 - Math.exp(-4 / glide));
        }
        // The capture stream: a frame only when the picture has changed.
        if (t >= nextFrame) {
            nextFrame += frameMs;
            const y = Math.round(place);
            const fresh = !hitched(t) && (y !== shown || live || !whole);
            // Nothing followed the frame that was left out: the same one once more (scroller.js).
            if (fresh || (leftOut && t - sampled > LEFT_OUT_MS)) {
                if (fresh) {
                    at = view(y, shown);
                    shown = y;
                    if (!whole) half++;
                }
                sampled = t;
                const decision = stitcher.push(draw(at), { hint: auto.failed ? 0 : auto.hint(t), again: !fresh });
                leftOut = !!decision.half;
                if (!auto.failed) auto.frame(decision, t);
                if (decision.undo) {
                    const { base, add } = decision.undo;
                    if (base) strip.length = 0;
                    else if (add?.side === 'top') { strip.splice(0, add.height); top.shift(); }
                    else if (add) { strip.length -= add.height; bottom.shift(); }
                    baseAt.shift();
                }
                if (decision.base) {
                    strip.push(...rowsOf(baseAt[0], decision.base.top, decision.base.height));
                    top = [baseAt[0]];
                    bottom = [baseAt[0]];
                }
                if (decision.add) {
                    const rows = rowsOf(at, decision.add.top, decision.add.height);
                    if (decision.add.side === 'top') { strip.unshift(...rows); top = [at, top[0]]; }
                    else { strip.push(...rows); bottom = [at, bottom[0]]; }
                }
                for (const side of decision.rest) (side === 'top' ? top : bottom)[0] = at;
                if (['need-more', 'seen', 'append', 'full'].includes(decision.status)) baseAt = [at, baseAt[0]];
                if ((decision.offset !== 0 || decision.status === 'reject') && !motion) motion = t;
                if (decision.status !== 'idle' && decision.status !== 'need-more') moved = t;
                if (decision.base || decision.add) progressed = t;
                lost = decision.status === 'reject';
                if (trace) trace(`${t} kare y=${y}${whole ? '' : ' YARIM'} ${decision.undo ? 'GERİ ' + decision.undo.offset + ' ' : ''}${decision.status} ${decision.offset} ${decision.reason || ''} [${auto.stage} px=${auto.pxPerNotch?.toFixed?.(1)} yön=${auto.dir}]`);
            }
        }
        if (t % TICK_MS === phase) {
            const n = auto.next(t);
            if (n && !(away && t >= away.from && t < away.to)) {
                sentCount += Math.abs(n);
                if (auto.stage === 'seek') backs++;
                if (!began) began = t;
                // Wheel events never overtake each other.
                arrival = Math.max(arrival, t + lagAt(t), first && sentCount <= first.n ? began + first.lag : 0);
                if (t >= swallow) {
                    for (let i = 0; i < Math.abs(n); i++) {
                        queue.push({ at: arrival, px: -Math.sign(n) * (inverted ? -1 : 1) * pxAt(goal) });
                    }
                }
                auto.sent(n, t);
                if (auto.stage === 'run') {
                    const due = queue.reduce((sum, q) => sum + q.px, 0) + goal - shown;
                    const room = due > 0 ? end - shown : shown;      // the page stops at its ends
                    ahead = Math.max(ahead, Math.min(Math.abs(due), room) / stitcher.reach);
                }
                if (trace) trace(`${t} tık ${n} [${auto.stage}]`);
            }
        }
        if (t % 250 === 0 && !stitcher.started && motion && t - motion > STALL_GIVEUP_MS) done = 'nothing';
        if (stitcher.started) {
            if (t - moved > IDLE_FINISH_MS + (auto.latency || 0)) done = 'still';
            else if (t - progressed > COMMIT_STALL_MS) done = 'stalled';
        }
        if (auto.failed) done = 'manual';
    }
    const { headerHeight, footerHeight } = stitcher;
    if (strip.length) {
        // The sticky rows go over the ends of the strip, from the frame that gave each end.
        strip.unshift(...rowsOf(top[0], 0, headerHeight));
        strip.push(...rowsOf(bottom[0], height - footerHeight, footerHeight));
        // What the pinned bar covers is no row of the page: it counts on from the row below.
        for (let r = header - 1; r >= 0; r--) strip[r] = strip[r + 1] - 1;
    }
    return { rows: strip, done: done || 'limit', ms: t, lost, backs, ahead, half, undone: stitcher.halves, headerHeight, gaps: stitcher.gaps };
}

/// What is wrong with a captured strip, in words; '' when it shows page rows `from`..`to`, each
/// once and in order. A last movement of one or two pixels is below what the stitcher commits,
/// so a gliding page may stop that far from its very end. With `page` rows count as the same
/// when they look the same: one blank row is as good as another.
export function faults(rows, from, to, page = null) {
    if (!rows.length) return 'nothing was captured';
    const look = (row) => (row < 0 ? new Uint8Array(WIDTH).fill(245) : page.data.subarray(row * WIDTH, (row + 1) * WIDTH));
    const known = rows.findIndex((row) => row >= 0);
    const first = Math.min(from + 2, Math.max(from, rows[known] - known));
    for (let i = 0; i < rows.length; i++) {
        const due = first + i;
        if (rows[i] === due || (page && due < page.rows && look(rows[i]).every((v, x) => v === look(due)[x]))) continue;
        return `picture row ${i} shows page row ${rows[i]} instead of ${due}`;
    }
    const last = first + rows.length - 1;
    if (last > to - 1 || last < to - 3) return `rows ${first}-${last} instead of ${from}-${to - 1}`;
    return '';
}
