// Unit tests for the scroll-capture stitcher.
//
// Run with:  npm test
//
// The property under test is that the rows the stitcher hands back, concatenated in the
// order it hands them back, reproduce the underlying page EXACTLY ONCE and IN ORDER — no
// duplicated strips, no skipped bands, no sticky chrome smeared through the middle. Every
// scenario below therefore replays synthetic frames and then checks the reconstructed page
// row sequence, which is a far stronger assertion than checking the detected offsets.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { brotliDecompressSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

// The app ships as "type": "commonjs", so Node would parse this ESM source as CJS and choke
// on `export`. Loading it through a data: URL forces ESM parsing without adding a nested
// package.json to the packaged app — same trick as accelerator.test.mjs. stitcher.js has no
// relative imports, which is what makes this the real module rather than a stand-in.
const MODULE_PATH = path.join(
    path.dirname(fileURLToPath(import.meta.url)),
    '../src/renderer/scroller/stitcher.js'
);
const source = await readFile(MODULE_PATH, 'utf8');
const { createStitcher, buildProfile, findOffset, measureStatic, DEFAULTS } =
    await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));

// ── Synthetic pages ────────────────────────────────────────────────────────────
// Deterministic PRNG so a failure is reproducible.
function mulberry32(seed) {
    let a = seed;
    return () => {
        a = (a + 0x6D2B79F5) | 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

// A tall "page". `detail` scales how much rows differ from each other: 1 is busy content,
// 0.05 is a near-uniform wall where every offset matches about as well as any other.
function makePage(width, height, { seed = 1, detail = 1 } = {}) {
    const rnd = mulberry32(seed);
    const data = new Uint8ClampedArray(width * height * 4);
    for (let y = 0; y < height; y++) {
        // One base tone per row plus per-pixel texture, so rows are distinguishable both
        // from their neighbours and from far-away rows.
        const tone = 128 + Math.floor((rnd() - 0.5) * 220 * detail);
        for (let x = 0; x < width; x++) {
            const p = (y * width + x) * 4;
            const v = Math.max(0, Math.min(255, tone + Math.floor((rnd() - 0.5) * 200 * detail)));
            data[p] = data[p + 1] = data[p + 2] = v;
            data[p + 3] = 255;
        }
    }
    return { width, height, data };
}

// A page whose rows repeat with a fixed period — a table or list, the classic case where
// several offsets score identically.
function makeRepeatingPage(width, height, period, { seed = 7 } = {}) {
    const tile = makePage(width, period, { seed });
    const data = new Uint8ClampedArray(width * height * 4);
    for (let y = 0; y < height; y++) {
        const src = (y % period) * width * 4;
        data.set(tile.data.subarray(src, src + width * 4), y * width * 4);
    }
    return { width, height, data };
}

// A solid band, used for sticky chrome.
function bandRow(width, value) {
    const row = new Uint8ClampedArray(width * 4);
    for (let x = 0; x < width; x++) {
        const p = x * 4;
        row[p] = row[p + 1] = row[p + 2] = value;
        row[p + 3] = 255;
    }
    return row;
}

// One frame of the capture region: page rows [scrollY, scrollY + height), with sticky
// chrome painted OVER the top and bottom the way a real pinned toolbar sits above content.
function viewport(page, scrollY, height, { header = 0, footer = 0, live = null } = {}) {
    const { width } = page;
    const data = new Uint8ClampedArray(width * height * 4);
    for (let y = 0; y < height; y++) {
        const src = Math.min(page.height - 1, scrollY + y) * width * 4;
        data.set(page.data.subarray(src, src + width * 4), y * width * 4);
    }
    for (let y = 0; y < header; y++) data.set(bandRow(width, 40 + y), y * width * 4);
    for (let y = 0; y < footer; y++) {
        data.set(bandRow(width, 200 - y), (height - 1 - y) * width * 4);
    }
    // A band that changes on its OWN: a rotating banner, a lazy-loaded image, an ad. It
    // sits at a fixed place in the region, does not scroll with the page, and its content
    // is unrelated from one frame to the next.
    if (live) {
        const rnd = mulberry32(scrollY + 7919);
        for (let y = live.top; y < Math.min(height, live.top + live.rows); y++) {
            for (let x = 0; x < width; x++) {
                const p = (y * width + x) * 4;
                const v = Math.floor(rnd() * 256);
                data[p] = data[p + 1] = data[p + 2] = v;
                data[p + 3] = 255;
            }
        }
    }
    return { width, height, data };
}

// ── Replay harness ─────────────────────────────────────────────────────────────
// Feeds a scroll sequence through the stitcher and reproduces what a caller would build:
// a strip of page row indices, extended at whichever end each decision names. Sticky chrome
// is deliberately NOT in the strip — the real caller lays it over the two ends when it
// composes — so every entry here is a content row and the assertions can be exact.
function replay(page, scrolls, frameHeight, chrome = {}, opts = {}) {
    const stitcher = createStitcher(opts);
    const rows = [];          // page row index per strip row, in page order
    const statuses = [];
    // Page row per frame row, for the frame the stitcher is matching against and the one that
    // was before it: that one is the base again when a half painted frame is taken back.
    let bases = [];
    let left = false;         // was the last frame left out as half painted?

    // Nothing follows the last frame: if it was left out, the caller shows it once more.
    for (const step of [...scrolls, scrolls.at(-1)]) {
        const again = statuses.length === scrolls.length;
        if (again && !left) break;
        const frame = viewport(page, step.y ?? step, frameHeight, chrome);
        const shown = Array.from({ length: frameHeight }, (_, y) => (step.y ?? step) + y);
        if (step.y !== undefined) paintHalf(frame, shown, page, step, chrome);
        const d = stitcher.push(frame, { again });
        statuses.push(d.status);
        left = !!d.half;

        if (d.undo) {
            const { base, add } = d.undo;
            if (base) rows.length = 0;
            else if (add) rows.splice(add.side === 'top' ? 0 : rows.length - add.height, add.height);
            bases.shift();
        }
        // `base` rows come from the PREVIOUS frame, which is why the caller has to keep it.
        if (d.base) rows.push(...bases[0].slice(d.base.top, d.base.top + d.base.height));
        if (d.add) {
            const added = shown.slice(d.add.top, d.add.top + d.add.height);
            if (d.add.side === 'top') rows.unshift(...added);
            else rows.push(...added);
        }

        // The stitcher advances its base on a commit and on 'seen'; it holds it otherwise.
        if (d.status === 'need-more' || d.status === 'seen' || d.base || d.add) bases = [shown, bases[0]];
        if (d.status === 'full') break;
    }
    return { stitcher, rows, statuses };
}

// A frame caught while the page was being painted, { y, old, line }: scrolled to `y`, but from row
// `line` down it still shows the picture before, scrolled to `old`. Without a `line` the old
// picture has been moved already and only the rows that came in are missing, still blank.
function paintHalf(frame, shown, page, { y, old, line }, chrome) {
    const before = viewport(page, old, frame.height, chrome);
    for (let r = 0; r < frame.height; r++) {
        const at = r * frame.width * 4, end = at + frame.width * 4;
        if (line === undefined ? r + y - old < 0 || r + y - old >= frame.height : r >= line) {
            if (line === undefined) frame.data.fill(255, at, end);
            else frame.data.set(before.data.subarray(at, end), at);
            shown[r] = line === undefined ? -1 : old + r;
        }
    }
}

// The strip must be strictly consecutive page rows: any repeat is a duplicated band, any
// jump is content the capture lost.
function assertContiguous(rows, label) {
    assert.ok(rows.length > 0, `${label}: nothing was captured`);
    for (let i = 1; i < rows.length; i++) {
        assert.equal(
            rows[i], rows[i - 1] + 1,
            `${label}: page rows jumped from ${rows[i - 1]} to ${rows[i]} at strip row ${i}`
        );
    }
    return rows;
}

// ── Tests ──────────────────────────────────────────────────────────────────────

test('buildProfile reduces each row to one luma sample per column', () => {
    const frame = makePage(200, 10);
    const p = buildProfile(frame);
    assert.equal(p.height, 10);
    assert.equal(p.cols, DEFAULTS.sampleCols);
    assert.equal(p.data.length, 10 * DEFAULTS.sampleCols);
});

test('buildProfile falls back to one sample per column on a narrow region', () => {
    // 20px wide leaves fewer usable columns than sampleCols once the edges are excluded.
    const p = buildProfile(makePage(20, 5));
    assert.ok(p.cols > 0 && p.cols <= 20, `unexpected column count ${p.cols}`);
    assert.equal(p.data.length, 5 * p.cols);
});

test('findOffset recovers a known scroll distance', () => {
    const page = makePage(300, 1200);
    const a = buildProfile(viewport(page, 100, 400));
    const b = buildProfile(viewport(page, 137, 400));
    const { candidates } = findOffset(a, b, { top: 0, bottom: 400 });
    assert.equal(candidates[0].offset, 37);
    assert.ok(candidates[0].score < DEFAULTS.acceptScore, `score ${candidates[0].score} too high`);
});

test('a phantom far offset does not beat the true one on periodic content', () => {
    // Regression. Scores are means, so a 450px offset is judged on the ~50 rows that still
    // overlap while the true 50px offset is judged on ~450. Where the tail of the region is
    // periodic, those few rows agree perfectly and the phantom used to win outright — the
    // stitcher then appended 450 rows of already-captured content and tore a hole in the
    // page. The overlap penalty is what keeps the honest reading on top.
    const page = makePage(300, 3000, { seed: 3 });
    const tile = makePage(300, 40, { seed: 11 });
    for (let y = 1200; y < 3000; y++) {
        const src = ((y - 1200) % 40) * 300 * 4;
        page.data.set(tile.data.subarray(src, src + 300 * 4), y * 300 * 4);
    }

    const base = buildProfile(viewport(page, 1150, 500));
    const cur = buildProfile(viewport(page, 1200, 500));
    const { candidates } = findOffset(base, cur, { top: 0, bottom: 500 });

    assert.equal(candidates[0].offset, 50, `ranked ${candidates.map(c => c.offset).join(', ')}`);
    assert.equal(candidates[0].score, 0, 'the true offset is an exact match');
});

test('measureStatic finds sticky chrome and ignores the moving body', () => {
    const page = makePage(300, 1200);
    const chrome = { header: 50, footer: 30 };
    const a = buildProfile(viewport(page, 100, 400, chrome));
    const b = buildProfile(viewport(page, 160, 400, chrome));
    const s = measureStatic(a, b);
    // The bands themselves are static; the first moving row may also happen to match, so
    // allow a little slack upward but never less than the real chrome.
    assert.ok(s.header >= 50 && s.header <= 60, `header ${s.header}`);
    assert.ok(s.footer >= 30 && s.footer <= 40, `footer ${s.footer}`);
});

test('a plain scroll stitches into one contiguous run of page rows', () => {
    const page = makePage(400, 4000);
    const frameH = 600;
    const scrolls = [];
    for (let y = 0; y <= 2400; y += 60) scrolls.push(y);

    const { rows, stitcher } = replay(page, scrolls, frameH);
    const content = assertContiguous(rows, 'plain scroll');

    assert.equal(content[0], 0, 'capture should begin at the first visible page row');
    assert.equal(content[content.length - 1], 2400 + frameH - 1, 'capture should reach the last visible row');
    assert.equal(stitcher.height, rows.length);
    assert.equal(stitcher.gaps, 0);
    assert.equal(stitcher.headerHeight, 0);
    assert.equal(stitcher.footerHeight, 0);
});

test('sticky header and footer appear once and never inside the content', () => {
    const page = makePage(400, 4000);
    const frameH = 600;
    const chrome = { header: 60, footer: 40 };
    const scrolls = [];
    for (let y = 0; y <= 1800; y += 70) scrolls.push(y);

    const { rows, stitcher } = replay(page, scrolls, frameH, chrome);

    assert.ok(stitcher.headerHeight >= 60, `header underestimated: ${stitcher.headerHeight}`);
    assert.ok(stitcher.footerHeight >= 40, `footer underestimated: ${stitcher.footerHeight}`);

    // The strip is pure content: the header band is a flat grey ramp, so a row of it that
    // leaked in would break contiguity. The caller adds the chrome back at the two ends.
    const content = assertContiguous(rows, 'sticky chrome');
    // Nothing above the header can be captured — it is painted over the page there.
    assert.ok(content[0] >= stitcher.headerHeight,
        `strip starts at page row ${content[0]}, inside the header band`);
});

// Reported by a user on a real shopping site (A19): the capture kept ONLY the first
// region. Measured cause: the match score was a plain mean over the whole region, so a
// band changing on its own added a large error to EVERY candidate offset — not just
// pushing the score past the accept threshold but ranking the wrong offset first, which
// kept the true one out of the candidate list entirely. A tenth of the region was enough
// to stop the capture; a fifth left nothing at all. The consensus criterion (how many
// textured rows agree EXACTLY) is what the matcher leans on there, because unrelated
// content agrees at no offset and only dilutes it.
test('a band that changes on its own does not stop the capture', () => {
    const page = makePage(300, 6000, { seed: 9 });
    const frameH = 800;
    const scrolls = [];
    for (let i = 0; i < 14; i++) scrolls.push(i * 120);

    for (const pct of [0.1, 0.2, 0.3]) {
        const live = { top: 60, rows: Math.round(frameH * pct) };
        const { rows } = replay(page, scrolls, frameH, { live });
        assertContiguous(rows, `%${pct * 100} changing band`);
        assert.ok(
            rows.length > frameH * 2,
            `%${pct * 100} changing band: expected the capture to keep going, got ${rows.length} rows`
        );
    }
});

// ── Real-page fixture ──────────────────────────────────────────────────────────
// Everything above is synthetic, and that gap cost us once: the stitcher passed every
// test in this file while a user's capture of a real shopping site kept only the first
// region (A19). This fixture is the profile stream the matcher ACTUALLY saw during a
// capture of hepsiburada.com — a page with rotating banners, lazy-loaded images and ads,
// which is the case the synthetic pages did not represent.
//
// Format: "CBSD" + u32 width + u32 height + u32 frame count, then one grayscale byte per
// profile pixel per frame. Regenerate with:
//   COPYBOARD_SCROLL_DUMP=40 copyboard --scroll-test=14,<monitor>,<w>x<h>,<x>+<y>
// then brotli the dumped .bin (the path is logged as "kaydırma dökümü").
const FIXTURE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures/scroll-hepsiburada.bin.br');

function fixtureFrames(bytes) {
    const dv = new DataView(bytes.buffer, bytes.byteOffset);
    assert.equal(String.fromCharCode(...bytes.subarray(0, 4)), 'CBSD', 'fixture header');
    const width = dv.getUint32(4, true);
    const height = dv.getUint32(8, true);
    const count = dv.getUint32(12, true);
    const per = width * height;
    const frames = [];
    for (let i = 0; i < count; i++) {
        const gray = bytes.subarray(16 + i * per, 16 + (i + 1) * per);
        const data = new Uint8ClampedArray(per * 4);
        for (let j = 0, p = 0; j < per; j++, p += 4) {
            data[p] = data[p + 1] = data[p + 2] = gray[j];
            data[p + 3] = 255;
        }
        frames.push({ width, height, data });
    }
    return frames;
}

test('a real page with moving content keeps being captured', async () => {
    const frames = fixtureFrames(brotliDecompressSync(await readFile(FIXTURE)));
    const stitcher = createStitcher({ outputWidth: 1400 });

    let rows = 0, commits = 0, streak = 0, worstStreak = 0;
    for (const frame of frames) {
        const d = stitcher.push(frame);
        if (d.base) rows += d.base.height;
        if (d.add) rows += d.add.height;
        if (d.base || d.add) { commits++; streak = 0; }
        else if (d.status === 'reject') { streak++; worstStreak = Math.max(worstStreak, streak); }
    }

    // The failure this fixture was recorded for is a STALL: once the matcher stops
    // agreeing with the page, the base is held and every later frame is refused the same
    // way, so the capture ends with the first region and a "couldn't follow" notice. On
    // this stream the old matcher stalls from frame 24 on (17 commits, 21 refusals).
    assert.ok(worstStreak < 6, `stalled: ${worstStreak} refusals in a row`);
    assert.ok(commits >= 25, `expected the capture to keep committing, got ${commits}`);
    assert.ok(rows > frames[0].height * 3, `expected a long strip, got ${rows} rows`);
});

test('a still screen never commits anything', () => {
    const page = makePage(300, 1500);
    const { rows, statuses, stitcher } = replay(page, [200, 200, 200, 200], 500);
    assert.equal(rows.length, 0);
    assert.equal(stitcher.started, false);
    assert.deepEqual(statuses, ['need-more', 'idle', 'idle', 'idle']);
});

test('a crawl too slow to commit accumulates instead of stalling', () => {
    // 2px a frame is below minScroll. Holding the base is what lets four of those add up
    // into one committable 8px step; advancing it each time would read as a standstill
    // forever and the capture would never start.
    const page = makePage(300, 1500);
    const { rows, stitcher } = replay(page, [100, 102, 104, 106, 108, 110, 112], 500);
    assert.ok(stitcher.started, 'the capture should eventually start');
    assertContiguous(rows, 'slow crawl');
});

test('repetitive content is refused rather than guessed at', () => {
    // Every offset that is a multiple of the period matches perfectly, so there is no
    // honest answer from a standing start.
    const page = makeRepeatingPage(300, 2000, 40);
    const a = buildProfile(viewport(page, 0, 500));
    const b = buildProfile(viewport(page, 80, 500));

    const stitcher = createStitcher();
    stitcher.push(viewport(page, 0, 500));
    const d = stitcher.push(viewport(page, 80, 500));

    assert.equal(d.status, 'reject');
    assert.equal(d.reason, 'ambiguous');
    assert.equal(stitcher.started, false);

    // Sanity: the ambiguity is real, not an artefact of the harness.
    const { candidates } = findOffset(a, b, { top: 0, bottom: 500 });
    assert.ok(candidates.length > 1);
    assert.ok(candidates[1].score <= DEFAULTS.acceptScore, 'the runner-up should be just as good');
});

test('scroll velocity carries the capture through a repetitive stretch', () => {
    // Distinctive content first, so the stitcher learns a scroll rate, then a table whose
    // rows repeat every 40px. Offsets 40 apart score identically there; the only thing that
    // separates them is that scrolling is continuous, and 50 is what the user has been
    // doing all along.
    const page = makePage(300, 3000, { seed: 3 });
    const tile = makePage(300, 40, { seed: 11 });
    for (let y = 1200; y < 3000; y++) {
        const src = ((y - 1200) % 40) * 300 * 4;
        page.data.set(tile.data.subarray(src, src + 300 * 4), y * 300 * 4);
    }

    const scrolls = [];
    for (let y = 0; y <= 2000; y += 50) scrolls.push(y);
    const { rows, stitcher } = replay(page, scrolls, 500);

    const content = assertContiguous(rows, 'repetitive stretch');
    assert.ok(
        content[content.length - 1] > 1400,
        `capture stalled at page row ${content[content.length - 1]} instead of crossing into the table`
    );
    assert.equal(stitcher.gaps, 0, 'the velocity hint should have resolved every frame');
});

test('a frame is matched well inside the sampling budget', () => {
    // A guard against algorithmic regressions, not a benchmark: sampling at ~20fps leaves
    // 50ms a frame, and everything else in the loop (crop, drawImage) has to fit too. The
    // bound is loose enough for a slow machine but would catch a full-resolution sweep
    // sneaking back into the coarse pass.
    const page = makePage(1200, 4000, { seed: 5 });
    const stitcher = createStitcher();
    stitcher.push(viewport(page, 0, 800));

    const frames = [];
    for (let i = 1; i <= 10; i++) frames.push(viewport(page, i * 60, 800));

    const started = process.hrtime.bigint();
    for (const f of frames) stitcher.push(f);
    const msPerFrame = Number(process.hrtime.bigint() - started) / 1e6 / frames.length;

    assert.ok(msPerFrame < 25, `push() took ${msPerFrame.toFixed(1)}ms a frame`);
});

test('scrolling past the region is rejected, and the capture recovers afterwards', () => {
    const page = makePage(400, 6000);
    const frameH = 500;
    // Steady scroll, one enormous flick that leaves no overlap at all, then steady again
    // from where the flick landed.
    const scrolls = [0, 60, 120, 180, 3000, 3060, 3120, 3180];

    const { rows, statuses, stitcher } = replay(page, scrolls, frameH);

    assert.ok(statuses.includes('reject'), 'the flick should be rejected, not spliced');
    assert.ok(stitcher.gaps >= 1, 'a rejection after the start must be counted as a possible gap');

    // Everything committed is still contiguous — the flick cost content, but the stitcher
    // reported it instead of welding two unrelated bands together.
    const content = rows.filter(r => r !== null);
    const jumps = content.filter((r, i) => i > 0 && r !== content[i - 1] + 1);
    assert.equal(jumps.length, 0, 'a gap was silently spliced into the output');
    assert.ok(content[content.length - 1] < 3000 + frameH, 'content past the flick should not be welded on');
});

// The automatic scroll sends no more than this ahead of what it has seen (autoscroll.js), so
// it has to be the truth: one row less is still followed, one row more is not.
test('reach is how far a frame may move and still be matched', () => {
    const page = makePage(128, 3000, { seed: 71 });
    for (const chrome of [{}, { header: 60, footer: 30 }]) {
        const stitcher = createStitcher();
        const at = (y) => stitcher.push(viewport(page, y, 540, chrome));
        assert.equal(stitcher.reach, 0, 'nothing is known before the first frame');
        at(0);
        const first = stitcher.reach;
        assert.equal(at(first + 1).status, 'reject');
        assert.equal(at(first).status, 'append');
        const second = stitcher.reach;
        assert.ok(second > first, 'the band widens once the pinned bars are known');
        assert.equal(at(first + second + 1).status, 'reject');
        assert.equal(at(first + second).status, 'append');
    }
});

// Seen on GitHub's Windows machines, two or three captures in a hundred frames apart: the stream
// hands over a frame whose upper part is the new picture and whose lower part is still the one
// before. The rows it brought were wrong, and the picture had a strip twice and lacked another.
// Only the next frame can tell; what the half painted one gave is then taken back.
test('a frame caught half painted leaves nothing behind', () => {
    const page = makePage(128, 4000, { seed: 23 });
    const frameH = 600;
    for (const chrome of [{}, { header: 60, footer: 40 }]) {
        // Two steps have to stay within reach: a frame that is mostly old counts as not moved.
        for (const step of [60, -60, 100, -100]) {
            for (const line of [30, 430, 555]) {
                // On the very first movement, in the middle, and on the last one: the page then
                // stands still, but its whole picture is one more frame.
                for (const torn of [1, 5, 10]) {
                    const start = step > 0 ? 0 : 3000;
                    const at = (i) => start + i * step;
                    const scrolls = [];
                    for (let i = 0; i <= 10; i++) scrolls.push(i === torn ? { y: at(i), old: at(i - 1), line } : at(i));
                    scrolls.push(at(10));

                    const label = `${JSON.stringify(chrome)}, step ${step}, line ${line}, frame ${torn}`;
                    const { rows, stitcher } = replay(page, scrolls, frameH, chrome);
                    assertContiguous(rows, label);
                    const top = Math.min(at(0), at(10)), bottom = Math.max(at(0), at(10)) + frameH;
                    assert.equal(rows[0], top + stitcher.headerHeight, `${label}: first row`);
                    assert.equal(rows.at(-1), bottom - stitcher.footerHeight - 1, `${label}: last row`);
                    assert.equal(stitcher.height, rows.length, `${label}: the stitcher and the strip disagree`);
                }
            }
        }
    }
});

test('two half painted frames in a row leave nothing behind either', () => {
    const page = makePage(128, 4000, { seed: 29 });
    const scrolls = [0, 70, 140, { y: 210, old: 140, line: 420 }, { y: 280, old: 210, line: 250 }, 350, 420, 420];
    const { rows, stitcher } = replay(page, scrolls, 600);
    assertContiguous(rows, 'two in a row');
    assert.equal(rows.length, 420 + 600);
    assert.equal(stitcher.halves, 2);
});

test('rows that were not painted yet are taken from the next frame', () => {
    const page = makePage(128, 4000, { seed: 31 });
    for (const step of [90, -90]) {
        const at = (i) => 1500 + i * step;
        const scrolls = [at(0), at(1), at(2), { y: at(3), old: at(2) }, at(4), { y: at(5), old: at(4) }, at(5)];
        const { rows, stitcher } = replay(page, scrolls, 600);
        assertContiguous(rows, `step ${step}`);
        assert.equal(rows.length, 5 * 90 + 600);
        assert.equal(stitcher.halves, 2);
    }
});

// A bar that comes up late at the bottom, going up: the next frame has it in the same place, just
// like a half painted one that still is the picture before it down there. It is left out, and at
// the end of the page nothing follows. The caller shows it once more; its rows must not be lost.
test('a frame that only looks half painted is taken at the second look', () => {
    const page = makePage(128, 4000, { seed: 41 });
    const bar = viewport(page, 3900, 48);
    const stitcher = createStitcher();
    const at = (y, { covered = true, again } = {}) => {
        const frame = viewport(page, y, 600);
        if (covered) frame.data.set(bar.data, 552 * 128 * 4);
        return stitcher.push(frame, { again });
    };
    for (const y of [240, 180, 120]) at(y, { covered: false });
    at(60);
    const first = at(0);
    assert.deepEqual([first.status, first.half, stitcher.height], ['idle', true, 780]);
    assert.deepEqual([at(0, { again: true }).status, stitcher.height], ['append', 840]);
    assert.deepEqual([at(0).status, stitcher.height], ['idle', 840]);
});

// Blank rows that did not change with the first movement count as a pinned bar, and what is under
// a bar is not compared. The caller puts those rows at the end of the picture, from the frame that
// gave that end: were they not painted yet in it, it has to take them from the next one.
test('sticky rows that were still blank are asked for again', () => {
    const page = makePage(128, 4000, { seed: 43 });
    const stitcher = createStitcher();
    const at = (y, { blank = 0 } = {}) => {
        const frame = viewport(page, y, 600);
        if (blank) frame.data.fill(255, (600 - blank) * 128 * 4);
        return stitcher.push(frame);
    };
    at(0, { blank: 20 });
    at(60, { blank: 20 });
    assert.equal(stitcher.footerHeight, 20);

    assert.equal(at(80, { blank: 20 }).status, 'append');
    const painted = at(80);
    assert.deepEqual([painted.status, painted.rest], ['idle', ['bottom']]);
    // Not when it is the page that moved, by a single row: they belong to some other place then.
    assert.deepEqual([at(81).status, at(81).rest], ['idle', []]);
    assert.deepEqual([at(140).status, at(140).rest], ['append', []]);
});

// Pinned bars stay behind when the page moves and a video changes under it: neither is the
// other half of a frame, and nothing may be taken back for them.
test('what does not move with the page is no half painted frame', () => {
    const page = makePage(128, 4000, { seed: 37 });
    const scrolls = [];
    for (let y = 0; y <= 1200; y += 60) scrolls.push(y);
    for (const chrome of [{ header: 60, footer: 40 }, { live: { top: 480, rows: 120 } }, { live: { top: 0, rows: 90 } },
        { header: 60, live: { top: 250, rows: 100 } }]) {
        const { rows, stitcher } = replay(page, scrolls, 600, chrome);
        assert.equal(stitcher.halves, 0, JSON.stringify(chrome));
        assertContiguous(rows, JSON.stringify(chrome));
    }
});

test('the output cap stops the capture instead of growing without bound', () => {
    const page = makePage(200, 20000);
    const frameH = 400;
    const scrolls = [];
    for (let y = 0; y <= 8000; y += 100) scrolls.push(y);

    // 200px wide x 1200 rows.
    const { rows, statuses, stitcher } = replay(page, scrolls, frameH, {}, { maxPixels: 200 * 1200 });

    assert.ok(statuses.includes('full'), 'the cap should surface as a full status');
    assert.equal(stitcher.height, 1200);
    assert.equal(rows.length, 1200);
    assertContiguous(rows, 'capped output');
});

test('scrolling UP captures the page just as well as scrolling down', () => {
    // The user starts at the bottom and scrolls upward. Content moves DOWN the screen, which
    // is a negative offset — searching only the positive half of the range made every frame
    // of an upward capture match nothing at all.
    const page = makePage(400, 4000);
    const frameH = 600;
    const scrolls = [];
    for (let y = 2400; y >= 0; y -= 60) scrolls.push(y);

    const { rows, stitcher, statuses } = replay(page, scrolls, frameH);
    const content = assertContiguous(rows, 'upward scroll');

    assert.ok(!statuses.includes('reject'), `upward frames were rejected: ${statuses.join(',')}`);
    // Rows arrive newest-first but the strip must still read in page order, top to bottom.
    assert.equal(content[0], 0, `strip starts at page row ${content[0]}, expected 0`);
    assert.equal(content[content.length - 1], 2400 + frameH - 1);
    assert.equal(stitcher.height, rows.length);
    assert.equal(stitcher.gaps, 0);
});

test('reversing direction mid-capture neither duplicates nor loses rows', () => {
    // Down, then back up past the start, then down again — the overshoot every trackpad
    // makes. Ground already captured must add nothing, and going past either end must extend
    // that end.
    const page = makePage(400, 4000);
    const frameH = 600;
    const scrolls = [1000, 1060, 1120, 1180, 1120, 1060, 1000, 940, 880, 940, 1000, 1240, 1300];

    const { rows, stitcher, statuses } = replay(page, scrolls, frameH);
    const content = assertContiguous(rows, 'direction reversal');

    assert.ok(statuses.includes('seen'), 'scrolling back over captured ground should report "seen"');
    // The strip must span exactly the union of everything visited.
    assert.equal(content[0], 880, `strip starts at ${content[0]}, expected the highest point reached`);
    assert.equal(content[content.length - 1], 1300 + frameH - 1,
        `strip ends at ${content[content.length - 1]}, expected the lowest point reached`);
    assert.equal(stitcher.gaps, 0);
});

test('a cap reached mid-strip clips the far end, keeping the seam intact', () => {
    // The cap used to be tested only where it landed on an exact multiple of the scroll
    // step, so the partial-take path never ran. Clipping the WRONG end of a partial take
    // splices a non-adjacent band onto the strip and tears the page at the very last seam.
    const page = makePage(200, 20000);
    const frameH = 400;
    const scrolls = [];
    for (let y = 0; y <= 8000; y += 100) scrolls.push(y);

    // 400 seed + n*100 never equals 1150, so the last append must be clipped.
    const { rows, statuses, stitcher } = replay(page, scrolls, frameH, {}, { maxPixels: 200 * 1150 });

    assert.ok(statuses.includes('full'), 'the cap should surface as a full status');
    assert.equal(stitcher.height, 1150);
    assert.equal(rows.length, 1150);
    assertContiguous(rows, 'clipped cap');
});

test('a region shorter than the minimum overlap is refused, not mis-stitched', () => {
    const page = makePage(300, 800);
    const stitcher = createStitcher();
    stitcher.push(viewport(page, 0, 40));
    const d = stitcher.push(viewport(page, 10, 40));
    assert.equal(d.status, 'reject');
    assert.equal(d.reason, 'band-too-short');
});
