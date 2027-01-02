// Vertical scroll-capture stitching.
//
// The user picks a region, then scrolls the app underneath it themselves while we sample
// that region ~20 times a second. Each frame overlaps the previous one; this module works
// out BY HOW MUCH and reports which rows of the new frame are content we haven't seen yet.
// The caller owns the pixels (canvas tiles); everything here is pure arithmetic over row
// profiles, which is what makes it testable without a DOM.
//
// Matching is done on a ROW PROFILE rather than the pixels: each row is reduced to ~64
// sampled luma values, so a 1200x800 frame becomes 51KB instead of 3.8MB and an offset
// search is a 1-D sequence match instead of 2-D template matching. Only the profile of the
// base frame is retained, never the frame itself.
//
// Four things make real pages hard, and each has a defence here:
//   - Sticky headers/footers don't move with the content. Left in the match band they bias
//     every score toward "no scroll"; appended blindly they stripe the output with repeats.
//     measureStatic() finds them and both the band and the append window exclude them.
//   - Repetitive content (tables, lists) matches equally well at several offsets. The
//     runner-up test rejects those frames unless the scroll velocity from the last commit
//     picks a clear winner.
//   - Scrolling faster than the region is tall leaves no overlap at all. That frame is
//     rejected and the base is HELD, so the capture recovers as soon as the content comes
//     back into range instead of silently splicing across the gap.
//   - A frame can be caught while the page is being painted: new rows above some line, the
//     picture before below it. Next to a whole frame it is left out at once. Often only the
//     frame AFTER it can tell (confirm); what the half painted one gave is taken back then,
//     so nothing has to wait for the check.

export const DEFAULTS = {
    // Row profile
    sampleCols: 64,
    leftMarginPct: 0.02,     // window chrome / focus rings hug the left edge
    rightMarginPct: 0.05,    // the scrollbar lives here and moves at its OWN rate — sampling
    // it injects a column of noise into every row

    // Offset search
    coarseRowStep: 4,        // coarse sweep granularity (rows AND candidate offsets)
    coarseColStep: 2,
    refineSeeds: 3,          // coarse peaks re-scored at full resolution
    minOverlapRows: 48,      // rows that must still overlap for a match to mean anything
    maxScrollPct: 0.5,       // a frame that moved more than half the band is not trustworthy
    minScroll: 3,            // below this the frame is treated as "not scrolled yet"

    // Confidence
    acceptScore: 12,         // mean per-sample luma difference; a true match sits near 0-3

    // ── Uzlaşı (consensus) ──────────────────────────────────────────────────────
    // Ortalama fark, bölgenin bir kısmı KAYMA DIŞI değiştiğinde (dönen banner, geç
    // yüklenen görsel, reklam, video) çöküyor: o satırlar her aday ofsete büyük bir hata
    // ekliyor. Ölçüldü (2026-09-11, kullanıcı bildirimi hepsiburada.com + sentetik):
    // bölgenin %10'u böyleyse yakalama duruyor, %20'sinde ilk kareden başka hiçbir şey
    // yakalanmıyor. Üstelik sorun yalnız eşikte değil SIRALAMADA: doğru ofset aday
    // listesine bile giremiyordu.
    //
    // İkinci bir ölçüt: dokulu satırların kaçı BİREBİR uyuşuyor? Doğru ofsette kayan
    // içerik neredeyse sıfır farkla uyuşuyor; değişen şerit hiçbir ofsette uyuşmuyor ve
    // uzlaşıyı yalnız SEYRELTİYOR — ortalamanın aksine zehirlemiyor. Ölçüm: doğru
    // ofsette dokulu satırların %66'sı (bölgenin %20'si banner iken %41'i) uyuşuyor,
    // yanlış adaylarda %0.
    //
    // ⚠ Payda, örtüşen satırlar DEĞİL karenin TÜM dokulu satırları. Aksi hâlde az
    // örtüşen sahte bir ofset, elindeki 50 satırın hepsi uyuştuğu için %100 alır ve
    // gerçek eşleşmeyi döver (`overlapPenalty` yorumundaki tuzağın aynısı). Bu payda
    // uzlaşıyı "bu karedeki kanıtın ne kadarını açıklıyor" hâline getiriyor: hem
    // uyuşmayı hem örtüşmeyi birlikte ödüllendiriyor.
    /// Bir satırın "uyuştu" sayılması için satır başına ortalama fark eşiği.
    agreeScore: 6,
    /// Bir satırın "dokulu" sayılması için kolonlar arası ortalama mutlak sapma eşiği.
    /// Boş (düz) satır ne lehte ne aleyhte kanıt taşıyor; sayılmıyor.
    rowEnergyMin: 4,
    /// Bu kadar dokulu satır yoksa uzlaşı gürültülü olur; karar eski hâline (ortalama)
    /// bırakılıyor.
    minInformativeRows: 32,
    /// Ortalama eşiği aşsa bile bu uzlaşıya ulaşan aday kabul ediliyor.
    ///
    /// Düşük görünüyor ama ölçüm aralığı çok geniş: doğru ofsetin uzlaşısı bölgenin
    /// %30'u değişirken 0,16'ya kadar iniyor (kalan kanıt o kadar), yanlış adaylar ise
    /// her seviyede 0,00'da kalıyor. Eşik bu uçurumun içinde duruyor.
    minConsensus: 0.1,
    /// Uzlaşı bu oranda öndeyse belirsizlik çözülmüş sayılıyor.
    consensusEdge: 1.6,
    ambiguityRatio: 0.75,    // best must beat the runner-up by 25% to stand on its own
    hintTolerance: 24,       // when ambiguous, how far from the last offset a candidate may sit
    // Scores are means, so a large offset is judged on the handful of rows that still
    // overlap — and a handful of rows agree by accident far too easily. Left uncorrected
    // this hands every tie to the largest offset on the board: on a page ending in a list
    // or a flat background, a 450px phantom scroll matched on 50 rows beat the true 50px
    // scroll matched on 450. The penalty prices in how much evidence a candidate actually
    // rests on, which costs a true match almost nothing and breaks ties toward more overlap.
    overlapPenalty: 6,

    // Sticky chrome
    stickyTolerance: 3,      // per-sample luma difference still counted as "unchanged"
    stickyMinScroll: 8,      // never judge staticness off a frame that barely moved
    maxStickyPct: 0.35,      // a "header" larger than this is a misread, not chrome
    // No re-measuring after the capture starts: the strip is bookkept in units of the moving
    // band, so revising the band's height mid-capture would displace everything already in it.

    // Output bounds — a runaway page must not take the app down with it. RGBA in memory is
    // 4 bytes a pixel and composing the final image needs a second copy, so the area cap is
    // set in pixels rather than rows: 50MP is ~200MB accumulated, ~400MB at the moment of
    // export. Tall-and-narrow captures get more rows than wide ones, which is the right way
    // round for a scroll capture.
    //
    // The row cap is a canvas limit rather than a memory one. 16384 is the largest side
    // every GPU Chromium runs on can back with a texture; past it the canvas falls off the
    // hardware path and, on some drivers, comes back blank — which would turn a long
    // capture the user just spent a minute on into an empty image.
    maxPixels: 50e6,
    maxHeight: 16384,
    // Width of the image the caller is actually building, when that differs from the width
    // of the frames fed in here. The renderer matches on a narrow strip downscaled from the
    // crop — same rows, ~20x less pixel readback per frame — so the frames it pushes are
    // ~128px wide while the output is the full region. Left unset the cap would be computed
    // from the strip and let the real image grow twenty times past its budget.
    outputWidth: 0
};

// Evenly spaced sample columns, edges excluded (see leftMarginPct/rightMarginPct).
function pickColumns(width, o) {
    const left = Math.floor(width * o.leftMarginPct);
    const right = Math.max(left + 1, Math.ceil(width * (1 - o.rightMarginPct)));
    const span = right - left;
    const n = Math.max(1, Math.min(o.sampleCols, span));
    const cols = new Int32Array(n);
    for (let i = 0; i < n; i++) {
        cols[i] = left + Math.min(span - 1, Math.floor((i + 0.5) * span / n));
    }
    return cols;
}

// Box-average groups of `rowStep` rows into one, keeping every `colStep`-th sample.
//
// Averaging rather than skipping is the whole point. A sweep over skipped rows only ever
// tests offsets that are multiples of the step, so a 37px scroll is never a candidate and
// the coarse pass reports a trough somewhere else entirely. Averaged rows blur across the
// step, so the coarse trough lands within half a step of the true offset whatever it is,
// and the full-resolution refinement below finishes the job.
function downsample(profile, rowStep, colStep) {
    const s = profile.cols;
    const outCols = Math.ceil(s / colStep);
    const outRows = Math.floor(profile.height / rowStep);
    const data = new Uint8Array(outRows * outCols);

    for (let y = 0; y < outRows; y++) {
        const dst = y * outCols;
        for (let c = 0, i = 0; c < s; c += colStep, i++) {
            let sum = 0;
            for (let r = 0; r < rowStep; r++) sum += profile.data[(y * rowStep + r) * s + c];
            data[dst + i] = (sum / rowStep) | 0;
        }
    }
    return { height: outRows, cols: outCols, data };
}

// Reduce a frame to one luma value per sampled column per row, plus the coarse level the
// offset search sweeps first.
// `frame` is anything ImageData-shaped: { width, height, data } with RGBA bytes.
export function buildProfile(frame, opts = {}) {
    const o = { ...DEFAULTS, ...opts };
    const { width, height, data } = frame;
    const cols = pickColumns(width, o);
    const s = cols.length;
    const out = new Uint8Array(height * s);

    for (let y = 0; y < height; y++) {
        const rowBase = y * width * 4;
        const dst = y * s;
        for (let i = 0; i < s; i++) {
            const p = rowBase + cols[i] * 4;
            // Rec.601 luma with integer weights — (77R + 150G + 29B) >> 8.
            out[dst + i] = (data[p] * 77 + data[p + 1] * 150 + data[p + 2] * 29) >> 8;
        }
    }

    const profile = { height, cols: s, data: out };
    profile.coarse = downsample(profile, o.coarseRowStep, o.coarseColStep);
    return profile;
}

// Mean |difference| between cur.row[y] and base.row[y + offset] across the band.
// Sub-stepping rows/columns is what makes the coarse sweep affordable.
//
// The offset is SIGNED: positive means the content moved up the screen (the user scrolled
// down the page), negative means it moved down (scrolled up). Both rows have to stay inside
// the band, which is what the two clamps below express — for a negative offset the usable
// range starts further down instead of ending further up.
function bandScore(base, cur, offset, top, bottom, rowStep, colStep) {
    const s = cur.cols;
    const a = cur.data, b = base.data;
    const yStart = offset < 0 ? top - offset : top;
    const yEnd = offset < 0 ? bottom : bottom - offset;
    let sum = 0, count = 0;

    for (let y = yStart; y < yEnd; y += rowStep) {
        const ai = y * s, bi = (y + offset) * s;
        for (let i = 0; i < s; i += colStep) {
            const d = a[ai + i] - b[bi + i];
            sum += d < 0 ? -d : d;
            count++;
        }
    }
    return count ? sum / count : Infinity;
}

/// Satır başına doku: kolonların satır ortalamasından ortalama mutlak sapması.
/// Düz (boş) satırda ~0, metin/görsel satırında belirgin.
function rowEnergies(profile) {
    if (profile.energies) return profile.energies;
    const s = profile.cols, h = profile.height, d = profile.data;
    const out = new Float32Array(h);
    for (let y = 0; y < h; y++) {
        const i0 = y * s;
        let sum = 0;
        for (let i = 0; i < s; i++) sum += d[i0 + i];
        const mean = sum / s;
        let dev = 0;
        for (let i = 0; i < s; i++) {
            const t = d[i0 + i] - mean;
            dev += t < 0 ? -t : t;
        }
        out[y] = dev / s;
    }
    return (profile.energies = out);
}

/// Bir ofsetin iki ölçüsü tek geçişte: ortalama fark (eski ölçüt) ve uzlaşı
/// (bkz. DEFAULTS). `informativeTotal` payda — karenin TÜM dokulu satır sayısı.
function offsetStats(base, cur, offset, top, bottom, energy, informativeTotal, o) {
    const s = cur.cols;
    const a = cur.data, b = base.data;
    const yStart = offset < 0 ? top - offset : top;
    const yEnd = offset < 0 ? bottom : bottom - offset;
    let sum = 0, count = 0, agree = 0;

    for (let y = yStart; y < yEnd; y++) {
        const ai = y * s, bi = (y + offset) * s;
        let rowSum = 0;
        for (let i = 0; i < s; i++) {
            const d = a[ai + i] - b[bi + i];
            rowSum += d < 0 ? -d : d;
        }
        sum += rowSum;
        count += s;
        if (energy[y] >= o.rowEnergyMin && rowSum / s <= o.agreeScore) agree++;
    }
    return {
        score: count ? sum / count : Infinity,
        consensus: informativeTotal >= o.minInformativeRows ? agree / informativeTotal : null,
    };
}

// Mean |difference| between cur.row[y] and base.row[y + offset]. With no offset it is the test
// for "this row did not move".
function rowDistance(base, cur, y, offset = 0) {
    const s = cur.cols;
    const ai = y * s, bi = (y + offset) * s;
    let sum = 0;
    for (let i = 0; i < s; i++) {
        const d = cur.data[ai + i] - base.data[bi + i];
        sum += d < 0 ? -d : d;
    }
    return sum / s;
}

// The largest scroll a band of this height can still be matched across.
function maxShiftOf(bandRows, o) {
    return Math.min(Math.floor(bandRows * o.maxScrollPct), bandRows - o.minOverlapRows);
}

// How far the content moved between two profiles, as a ranked candidate list.
//
// Coarse sweep over the averaged pyramid level first, then the few most promising troughs
// re-scored at full row/column resolution. Refining more than one trough matters: a
// near-tie at 1/4 resolution routinely reorders once every row is compared, and taking the
// coarse winner on faith would lock in the wrong offset on repetitive content.
// Candidates are RANKED on the overlap-adjusted score but report their RAW one: ranking is
// a judgement about which reading is most likely, while the caller's accept and ambiguity
// tests are judgements about how well the pixels actually agree, and the penalty has no
// business in those.
export function findOffset(base, cur, band, opts = {}) {
    const o = { ...DEFAULTS, ...opts };
    const { top, bottom } = band;
    const bandRows = bottom - top;
    const maxShift = maxShiftOf(bandRows, o);
    if (maxShift < o.minScroll) return { candidates: [], reason: 'band-too-short' };

    const prior = (d) => o.overlapPenalty * (Math.abs(d) / bandRows);

    // Uzlaşı için doku haritaları ve paydalar (bir kez).
    const energyFull = rowEnergies(cur);
    let infoFull = 0;
    for (let y = top; y < bottom; y++) if (energyFull[y] >= o.rowEnergyMin) infoFull++;
    const energyCoarse = rowEnergies(cur.coarse);

    // Aday sıralaması: uzlaşı VARSA ve anlamlıysa önce ona, sonra ortalamaya bakılıyor.
    // Uzlaşısı olmayan (dokusuz) kareler eski davranışta kalıyor.
    const better = (x, y) => {
        const cx = x.consensus, cy = y.consensus;
        if (cx != null && cy != null && Math.abs(cx - cy) > 0.02) return cy - cx;
        return x.rank - y.rank;
    };

    const step = o.coarseRowStep;
    const cTop = Math.ceil(top / step);
    const cBottom = Math.floor(bottom / step);
    const cMax = Math.floor(maxShift / step);

    // Both directions: scrolling UP is a negative offset, and searching only the positive
    // half is what made an upward capture match nothing at all.
    // Kaba tarama paydası kaba piramitte (satırlar 1/`step` kadar).
    let infoCoarse = 0;
    for (let y = cTop; y < cBottom; y++) if (energyCoarse[y] >= o.rowEnergyMin) infoCoarse++;

    const coarse = [];
    for (let dc = -cMax; dc <= cMax; dc++) {
        const d = dc * step;
        const st = offsetStats(base.coarse, cur.coarse, dc, cTop, cBottom, energyCoarse, infoCoarse, o);
        coarse.push({ d, rank: st.score + prior(d), consensus: st.consensus });
    }
    coarse.sort(better);

    // Seeds must be genuinely distinct offsets, not three points on the same trough.
    const seeds = [];
    for (const c of coarse) {
        if (seeds.some(s => Math.abs(s - c.d) <= step)) continue;
        seeds.push(c.d);
        if (seeds.length >= o.refineSeeds) break;
    }

    const candidates = [];
    for (const seed of seeds) {
        const lo = Math.max(-maxShift, seed - step);
        const hi = Math.min(maxShift, seed + step);
        let best = null;
        for (let d = lo; d <= hi; d++) {
            const st = offsetStats(base, cur, d, top, bottom, energyFull, infoFull, o);
            const cand = { offset: d, score: st.score, rank: st.score + prior(d), consensus: st.consensus };
            if (!best || better(cand, best) < 0) best = cand;
        }
        candidates.push(best);
    }
    candidates.sort(better);
    return { candidates, reason: null };
}

// Rows at the top and bottom that did NOT move even though the content did — sticky chrome.
// Only meaningful when the caller already knows the frame scrolled (see stickyMinScroll):
// on a still frame every row is "unchanged" and this would call the whole region a header.
export function measureStatic(base, cur, opts = {}) {
    const o = { ...DEFAULTS, ...opts };
    const h = cur.height;

    let header = 0;
    while (header < h && rowDistance(base, cur, header) <= o.stickyTolerance) header++;

    let footer = 0;
    while (header + footer < h && rowDistance(base, cur, h - 1 - footer) <= o.stickyTolerance) footer++;

    const cap = Math.floor(h * o.maxStickyPct);
    return { header: Math.min(header, cap), footer: Math.min(footer, cap) };
}

// The rows of `cur` that `base` shows as well, `offset` further down, and that can tell anything
// at all; and which of them agree. Only rows `from`..`to` of `cur` when those are given.
function compareRows(base, cur, offset, { top, bottom }, o, from = top, to = bottom) {
    const inBase = rowEnergies(base), inCur = rowEnergies(cur);
    const rows = [], agrees = [];
    let good = 0;
    for (let y = Math.max(from, top - offset); y < Math.min(to, bottom - offset); y++) {
        if (Math.max(inCur[y], inBase[y + offset]) < o.rowEnergyMin) continue;
        const same = rowDistance(base, cur, y, offset) <= o.agreeScore;
        rows.push(y);
        agrees.push(same);
        if (same) good++;
    }
    return { rows, agrees, good };
}

// Where does `cur` have these rows of `base`? Returns the offset, NaN when it has them nowhere.
// `around` is where to look, `except` the one offset known to be wrong. A couple of dozen rows
// are enough to tell, and most places are ruled out by the first few.
function findRows(base, rows, cur, { top, bottom }, around, except, o) {
    const step = Math.ceil(rows.length / 24);
    const probe = rows.filter((_, i) => i % step === 0);
    const reach = maxShiftOf(bottom - top, o);
    let where = NaN, most = 0;
    for (let d = around - reach; d <= around + reach; d++) {
        if (d === except) continue;
        let seen = 0, same = 0;
        for (const y of probe) {
            if (y - d < top || y - d >= bottom) continue;
            seen++;
            if (rowDistance(base, cur, y - d, d) <= o.agreeScore) same++;
            else if (seen - same > probe.length * 0.2) break;
        }
        if (seen < probe.length / 3 || same < seen * 0.8 || same / seen <= most) continue;
        where = d;
        most = same / seen;
    }
    return where;
}

// Do the two frames show ONE picture of the page, `offset` apart? A frame can be caught while the
// page is being painted: the rows on one side of some line are new, those on the other side still
// belong to the picture before (or are blank, not painted at all yet). Against any whole frame
// the two sides then lie at different offsets.
//
// Returns null when the frames agree, otherwise the rows of `base` that `cur` contradicts, and
//   upper  — whether they are above the line or below it;
//   old    — `cur` still has the picture before it there, the one `lastAt` rows from the base;
//   blank  — `base` has nothing there;
//   offset — where else `cur` has them (NaN: nowhere).
// Which of the two is the half painted one may take a third frame to tell, see confirm. What
// merely changes on its own, a video or a highlight under the pointer, is none of these.
function otherHalf(base, cur, offset, lastAt, band, o) {
    const { rows, agrees, good } = compareRows(base, cur, offset, band, o);

    // The line that best parts the rows that agree from those that do not, either way up.
    const n = rows.length;
    let best = good, first = 0, last = 0, stray = 0;      // rows[first..last) are contradicted
    for (let i = 0, above = 0; i < n; above += agrees[i++]) {
        const below = good - above;
        if (above + (n - i) - below > best) { best = above + (n - i) - below; first = i; last = n; stray = below; }
        if (i - above + below > best) { best = i - above + below; first = 0; last = i; stray = above; }
    }
    const odd = last - first;
    if (!odd || stray > odd * 0.4 || good - stray < (n - odd) * 0.6 || n - odd < o.minInformativeRows / 2) return null;

    const half = { from: rows[first] + offset, to: rows[last - 1] + offset + 1, upper: !first, offset: NaN };
    const written = writtenRows(base, half, o);
    half.blank = written.length < odd * 0.2;
    half.old = lastAt !== offset && share(base, cur, lastAt, band, o, rows[first], rows[last - 1] + 1) >= 0.8;
    if (!half.blank) half.offset = findRows(base, written, cur, band, offset, offset, o);
    return half.old || half.blank || !Number.isNaN(half.offset) ? half : null;
}

// Which part of those rows agrees; NaN when there are none to compare.
function share(base, cur, offset, band, o, from, to) {
    const { rows, good } = compareRows(base, cur, offset, band, o, from, to);
    return rows.length ? good / rows.length : NaN;
}

// The rows of `from`..`to` that have something on them.
function writtenRows(profile, { from, to }, o) {
    const energies = rowEnergies(profile);
    return Array.from({ length: to - from }, (_, i) => from + i).filter((y) => energies[y] >= o.rowEnergyMin);
}

// Incremental stitcher. Feed it frames; it tells you which rows to keep and at which end.
//
// The captured page is tracked as an INTERVAL in absolute page coordinates rather than as a
// pile of rows growing downward. That is what makes direction fall out for free: whichever
// end of the interval a new frame sticks out of is the end its new rows belong to. Scrolling
// down extends the bottom, scrolling up extends the top, and scrolling back over ground
// already captured adds nothing at all. The origin is arbitrary — it is the content top of
// the first committed frame.
//
// Decisions:
//   'need-more' — first frame, nothing to compare against yet
//   'idle'      — matched, but the content hasn't moved far enough to commit; with `half` it
//                 has, but the frame looks half painted and was left out. The whole one follows
//                 at once. Should nothing follow, push the same frame once more, with `again`: a
//                 picture that stays is no half painted one. `rest` names the ends of the strip
//                 whose sticky rows should be taken from this frame instead: the page stands
//                 where they were taken, and what was blank then is painted now.
//   'seen'      — moved, and every row of it is already captured (scrolled back over)
//   'append'    — take `add.height` rows from THIS frame starting at `add.top`, and put them
//                 at `add.side` ('bottom' or 'top') of what you have. On the very first
//                 commit `base` additionally gives the rows to seed the strip with, taken
//                 from the PREVIOUS frame.
//   'reject'    — no confident match; the base is held so the capture can recover
//   'full'      — the output cap was reached; stop capturing
//
// Any of them may carry `undo`: the frame before turned out to be half painted. Its `base` and
// `add` have to be taken off the strip again, and the frame before THAT one is the base again,
// `offset` further back. It comes first: the rest of the decision already builds on it.
//
// Sticky chrome is NOT part of the strip. The caller places the header above it and the
// footer below it once, when composing — see headerHeight/footerHeight. Baking the header
// into the strip would strand it in the middle of the image the moment anything is
// prepended above it.
//
// The base frame advances on a commit or a 'seen'. It is HELD on idle and reject: holding
// means a crawl too slow to commit accumulates into a measurable offset instead of reading
// as a permanent standstill, and a flick too fast to match can still re-match once the user
// scrolls back into range.
export function createStitcher(opts = {}) {
    const o = { ...DEFAULTS, ...opts };

    let baseProfile = null;
    let width = 0;            // width of the frames being pushed
    let outWidth = 0;         // width of the image the caller is building — what the cap sees
    let frameHeight = 0;
    let commits = 0;
    let started = false;             // has anything been written to the output yet?
    let lastOffset = 0;              // scroll velocity hint for the ambiguity tie-break
    let sticky = { header: 0, footer: 0 };
    let stickyKnown = false;
    let gaps = 0;                    // rejections after the capture started = possible loss
    let halves = 0;                  // half painted frames seen through
    let lastAt = 0;                  // where the last frame was, seen from the base; NaN: unknown
    let unproven = null;             // what the base frame changed, until a later one confirms it

    // Absolute coordinates. `pos` is where the CURRENT base frame's content top sits;
    // [capLo, capHi) is everything captured so far.
    let pos = 0;
    let capLo = 0;
    let capHi = 0;

    const contentTop = () => sticky.header;
    const contentBottom = () => frameHeight - sticky.footer;
    const bandHeight = () => contentBottom() - contentTop();
    const chromeRows = () => sticky.header + sticky.footer;
    const capturedRows = () => capHi - capLo;
    const reach = () => Math.max(0, maxShiftOf(matchBand().bottom - matchBand().top, o));

    // Conservative middle band until sticky chrome has been measured: chrome sits at the
    // very edges, so the middle is clean even when we don't yet know how deep it goes.
    function matchBand() {
        if (!stickyKnown) {
            return {
                top: Math.floor(frameHeight * 0.15),
                bottom: Math.ceil(frameHeight * 0.85)
            };
        }
        return { top: contentTop(), bottom: contentBottom() };
    }

    // Chrome is counted against the budget because the caller adds it to the final image.
    function remainingRows() {
        const used = capturedRows() + chromeRows();
        const byHeight = o.maxHeight - used;
        const byPixels = outWidth ? Math.floor(o.maxPixels / outWidth) - used : byHeight;
        return Math.max(0, Math.min(byHeight, byPixels));
    }

    const decide = (status, extra = {}) => ({
        status, offset: 0, score: Infinity, base: null, add: null, undo: null, rest: [], reason: null,
        sticky, ...extra
    });

    // Everything a frame changes when it becomes the base.
    const save = () => ({ baseProfile, pos, capLo, capHi, commits, started, lastOffset, sticky, stickyKnown });
    const restore = (s) => {
        ({ baseProfile, pos, capLo, capHi, commits, started, lastOffset, sticky, stickyKnown } = s);
    };

    // The rows in which a frame can contradict the base. Sticky rows cannot; but what the FIRST
    // two frames called sticky may be the old half of a half painted one, so there the new
    // frame has a say as well.
    function provenBand(profile) {
        if (unproven.was.started) return matchBand();
        const again = measureStatic(unproven.was.baseProfile, profile, o);
        return {
            top: Math.min(sticky.header, again.header),
            bottom: frameHeight - Math.min(sticky.footer, again.footer)
        };
    }

    // Do these rows differ from the base only where that was still blank? Elsewhere it is the page
    // that has moved, by less than the rows between the bars can tell.
    function filledIn(profile, from, to) {
        const energies = rowEnergies(baseProfile);
        let filled = false;
        for (let y = from; y < to; y++) {
            if (rowDistance(baseProfile, profile, y) <= o.stickyTolerance) continue;
            if (energies[y] >= o.rowEnergyMin) return false;
            filled = true;
        }
        return filled;
    }

    // The base has not been confirmed yet and this frame is the one that can do it; `found` is
    // where it lies seen from the base. The witness is the frame before the base, known to be
    // whole. Returns `found`, corrected if need be, and
    //   proven — the base was whole, this frame shows the same rows;
    //   undo   — the base was half painted: the offset counts from the witness;
    //   half   — this frame is: the rest of it still is the picture before it.
    // Without any of them the base stands and this frame may still be anything: two frames of a
    // page that shifts its layout as it scrolls contradict each other as well. The next one tells.
    // `again`: this is the last frame once more, so it is a whole one.
    function confirm(profile, found, expected, again) {
        const { was, gave } = unproven;
        const witness = was.baseProfile;
        const band = provenBand(profile);
        const agree = (base, cur, offset, from, to) => share(base, cur, offset, band, o, from, to);
        // A sticky bar is no other half: it has not moved since the witness either.
        const bar = (from, to) => agree(witness, baseProfile, 0, from, to) >= 0.8;
        const halfAt = (d) => {
            const half = otherHalf(baseProfile, profile, d, lastAt, band, o);
            if (half && half.offset === 0 && bar(half.from, half.to)) return null;
            return half && half.old && !lastAt && bar(half.from - d, half.to - d) ? null : half;
        };

        let half = null;
        if (!found.reason) {
            half = halfAt(found.offset);
            if (!half && !(agree(witness, profile, gave.offset + found.offset) < 0.3)) {
                return { ...found, proven: agree(baseProfile, profile, found.offset) >= 0.9 };
            }
            // A page is painted from the top down. Either only the top of this frame is new, or
            // all but the bottom. (Not if the page is back where the witness was: what is old
            // then is the base's own other half. And where the base is blank, it rather was the
            // base that had not been painted yet.)
            const back = Math.abs(gave.offset + found.offset - lastAt) <= 2;
            const unfinished = half && (found.offset === lastAt ? half.upper && !half.blank : half.old && !half.upper && !back);
            if (unfinished && !again) return { ...found, half: true };
        }

        // Something is wrong. There are only a few places the frame can be at, and the witness
        // knows the right one; if it is none of them, the frame is looked for in the witness.
        let place = null, most = 0.6, tied = false;
        const ask = (d) => {
            const part = agree(witness, profile, gave.offset + d);
            if (place !== null && Math.abs(d - place) > 2 && part > most * 0.8) tied = true;
            if (part > most) { place = d; most = part; }
        };
        [found.offset, half ? half.offset : NaN, ...(found.candidates || []).map((c) => c.offset)].forEach(ask);
        if (place === null && unproven.searches++ < 3) {
            ask(locate(witness, profile, expected + gave.offset, band).offset - gave.offset);
        }
        // Rows that repeat fit the witness in several places too: still ambiguous.
        if (place === null || (found.reason && tied)) return found;

        if (found.reason || place !== found.offset) half = halfAt(place);
        const stands = half ? standsWith(half, place) : !(agree(baseProfile, profile, place) < 0.3);
        if (!stands) return { offset: gave.offset + place, undo: gave };
        return { offset: place, half: !!half && half.old && !again };

        // The frames contradict each other. Is it the base that is right?
        function standsWith(half, place) {
            const told = (from, to) => agree(witness, baseProfile, gave.offset, from, to);
            const own = told(half.from, half.to);
            if (own < 0.8 || told(band.top, half.from) < 0.8 || told(half.to, band.bottom) < 0.8) return false;
            if (own >= 0.8) return true;
            // Rows the witness cannot have seen yet, if the base is right. Blank, or in the
            // witness after all: they still belong to an older picture.
            if (half.blank) return false;
            if (!Number.isNaN(findRows(baseProfile, writtenRows(baseProfile, half, o), witness, band, 0, NaN, o))) return false;
            if (Number.isNaN(half.offset)) return true;
            // Otherwise by the order of painting: the upper part of a half painted frame is the
            // newer one, so it is the part further on.
            return half.upper ? Math.abs(half.offset) > Math.abs(place) : Math.abs(place) > Math.abs(half.offset);
        }
    }

    // How far the frame is from the base: { offset, score }, or why that cannot be told.
    //
    // `hint`: çağıranın BEKLEDİĞİ ofset. Otomatik kaydırmada tekerleği biz çevirdiğimiz için ne
    // kadar kaydığını yaklaşık biliyoruz; belirsiz bir karede bu bilgi tahmin değil DOĞRULAMA
    // sağlıyor.
    //
    // Neden gerekli: belirsizlik çözümü `lastOffset`e yaslanıyor ve o son BİRLEŞİMDEN kalma.
    // Bir ret geldiğinde taban tutuluyor, gerçek ofset büyümeye devam ediyor ve artık hiçbir
    // aday `lastOffset`in yakınında olmuyor → her kare reddediliyor, taban bir daha ilerlemiyor.
    function locate(base, profile, expected, band) {
        const { candidates, reason } = findOffset(base, profile, band, o);
        if (!candidates.length) return { reason: reason || 'no-candidates' };

        const best = candidates[0];
        const runnerUp = candidates[1];

        // Ortalama eşiği aşsa bile dokulu satırların yeterlisi birebir uyuşuyorsa kabul:
        // bölgedeki değişen şerit ortalamayı şişiriyor ama uzlaşıyı zehirlemiyor.
        if (best.score > o.acceptScore && !(best.consensus >= o.minConsensus)) {
            return { reason: 'no-match', score: best.score };
        }

        // Several offsets fit about as well — repetitive content. Scrolling is continuous, so
        // the offset near the last committed one is the honest reading (its SIGN included,
        // which is most of what rules out a mirror-image match); with no history to lean on,
        // refuse rather than guess.
        // Uzlaşı açık ara öndeyse belirsizlik yok: ortalamalar gürültü yüzünden
        // birbirine yaklaşmış olabilir ama birebir uyuşan satır sayısı yalan söylemiyor.
        const decisiveByConsensus = best.consensus != null && best.consensus >= o.minConsensus
            && best.consensus >= ((runnerUp && runnerUp.consensus) || 0) * o.consensusEdge;
        if (decisiveByConsensus || !runnerUp || best.score < runnerUp.score * o.ambiguityRatio) return { ...best, candidates };

        const viable = candidates.filter(c => c.score <= o.acceptScore);
        const hint = Number.isFinite(expected) && expected !== 0 ? expected : null;
        let near;
        if (hint !== null) {
            // Dışarıdan gelen ipucu ÖLÇÜLMÜŞ bir beklenti, o yüzden "yakında tam bir aday olsun"
            // şartı aranmıyor: pencereye düşenlerin ipucuna EN YAKINI seçiliyor. Tolerans
            // ipucuyla ölçekleniyor.
            const tol = Math.max(o.hintTolerance, Math.abs(hint) * 0.35);
            near = viable
                .filter(c => Math.abs(c.offset - hint) <= tol)
                .sort((a, b) => Math.abs(a.offset - hint) - Math.abs(b.offset - hint));
        } else {
            near = lastOffset
                ? viable.filter(c => Math.abs(c.offset - lastOffset) <= o.hintTolerance)
                : [];
            if (near.length > 1) near = [];
        }
        return { ...(near[0] || { reason: 'ambiguous', offset: best.offset, score: best.score }), candidates };
    }

    // `opts.hint`: the offset the caller expects, when it knows one (see locate).
    // `opts.again`: nothing has followed the last frame, and this is the same one once more.
    function push(frame, opts = {}) {
        const profile = buildProfile(frame, o);

        if (!baseProfile) {
            width = frame.width;
            outWidth = o.outputWidth || frame.width;
            frameHeight = frame.height;
            baseProfile = profile;
            return decide('need-more', { offset: 0, score: 0 });
        }
        if (frame.width !== width || frame.height !== frameHeight) {
            // The region is fixed for the lifetime of a capture; a size change means the
            // caller handed us frames from two different crops.
            return decide('reject', { reason: 'size-changed' });
        }

        let chosen = locate(baseProfile, profile, opts.hint, matchBand());
        if (unproven) chosen = confirm(profile, chosen, opts.hint || 0, opts.again);
        if (chosen.reason) {
            lastAt = NaN;
            if (started && chosen.score !== undefined) gaps++;
            return decide('reject', { reason: chosen.reason, offset: chosen.offset || 0, score: chosen.score ?? Infinity });
        }
        lastAt = chosen.offset;
        if ((chosen.half || chosen.undo) && !opts.again) halves++;
        // A half painted frame is left out: the base stays a whole one. Only near the base,
        // though: the next frame has to be within reach of it.
        if (chosen.half && Math.abs(chosen.offset) <= reach() / 2) {
            return decide('idle', { offset: chosen.offset, half: true });
        }
        const undo = chosen.undo || null;
        if (undo) restore(unproven.was);
        if (undo || chosen.proven) unproven = null;
        const was = save();

        const magnitude = Math.abs(chosen.offset);

        // Sticky chrome is measured once, on the frame that starts the capture, and then
        // frozen. Everything below counts in units of the moving band, so a band that
        // changed height mid-capture would silently displace every row committed after it.
        if (!started && magnitude >= o.stickyMinScroll) {
            sticky = measureStatic(baseProfile, profile, o);
            stickyKnown = true;
        }

        // Not enough motion to commit — hold the base so the offset keeps accumulating.
        // Committing before sticky chrome is known would fix the strip's geometry to a band
        // we have not measured yet, so a first match that barely moved waits too.
        if (magnitude < o.minScroll || (!started && !stickyKnown)) {
            const rest = [];
            if (started && !chosen.offset && !chosen.score) {
                if (pos === capLo && filledIn(profile, 0, sticky.header)) rest.push('top');
                if (pos + bandHeight() === capHi && filledIn(profile, contentBottom(), frameHeight)) rest.push('bottom');
            }
            return decide('idle', { offset: chosen.offset, score: chosen.score, undo, rest });
        }

        const cTop = contentTop();
        const H = bandHeight();
        let room = remainingRows();
        let full = false;
        let baseRange = null;

        if (!started) {
            // Seed the strip with the base frame's whole moving band.
            const take = Math.min(H, room);
            if (take < H) full = true;
            baseRange = { top: cTop, height: take };
            pos = 0;
            capLo = 0;
            capHi = take;
            room -= take;
        }

        const newPos = pos + chosen.offset;
        let add = null;

        // A frame is the width of the band, and after the seed the interval is at least that
        // wide, so it can stick out of AT MOST one end.
        if (newPos + H > capHi) {
            const gain = (newPos + H) - capHi;
            const take = Math.min(gain, room);
            if (take < gain) full = true;
            if (take > 0) {
                // Rows adjacent to the strip come first, so a clamped take drops from the far
                // end and what is kept still joins on cleanly.
                add = { top: cTop + (capHi - newPos), height: take, side: 'bottom' };
                capHi += take;
                room -= take;
            }
        } else if (newPos < capLo) {
            const gain = capLo - newPos;
            const take = Math.min(gain, room);
            if (take < gain) full = true;
            if (take > 0) {
                // Prepending, so the rows adjacent to the strip are at the BOTTOM of the new
                // range — those are the ones to keep.
                add = { top: cTop + (capLo - newPos) - take, height: take, side: 'top' };
                capLo -= take;
                room -= take;
            }
        }

        pos = newPos;
        baseProfile = profile;
        lastOffset = chosen.offset;
        lastAt = 0;
        unproven = { was, gave: { offset: chosen.offset, base: baseRange, add }, searches: 0 };

        if (!baseRange && !add) {
            // No new rows, for one of two very different reasons: the frame stayed inside
            // ground already captured ('seen' — the base still advances, because we know
            // where we are), or there WAS new content and the cap left no room for it, which
            // has to surface as 'full' or the caller would never learn to stop.
            return decide(full ? 'full' : 'seen', { offset: chosen.offset, score: chosen.score, undo });
        }

        commits++;
        started = true;
        return decide(full ? 'full' : 'append', {
            offset: chosen.offset,
            score: chosen.score,
            base: baseRange,
            add,
            undo
        });
    }

    return {
        push,
        get width() { return outWidth; },
        // Rows in the strip. The composed image is this plus headerHeight + footerHeight.
        get height() { return capturedRows(); },
        get commits() { return commits; },
        get sticky() { return sticky; },
        get gaps() { return gaps; },
        // Half painted frames that were seen through: left out, or their rows taken back.
        get halves() { return halves; },
        // How far the content may move between two frames and still be matched, in rows. The
        // automatic scroll keeps what it has sent but not yet seen below this (autoscroll.js).
        get reach() { return reach(); },
        get started() { return started; },
        // Sticky chrome, placed once by the caller: the header above the strip and the footer
        // below it, so a page with pinned bars still begins and ends on them. Each has to come
        // from the frame that gave that end of the strip: rows that merely LOOKED unchanged
        // (blank ones at the top of a page) are content, and in any other frame they are the
        // content of some other place.
        get headerHeight() { return sticky.header; },
        get footerHeight() { return sticky.footer; },
        get remainingRows() { return remainingRows(); }
    };
}
