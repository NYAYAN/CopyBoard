// What has been drawn on a picture, as plain data: the marks, which part of the file is
// shown, and the steps back and forth between them. Nothing in here touches the page;
// test/viewer-marks.test.mjs checks it.
//
// Nothing is changed in place either. A step is a new { marks, view } sharing every mark it
// did not touch with the one before, so undo is going back to the previous one.
//
// A mark is one of
//   pen, highlight            { points }
//   rect, circle, arrow, blur { from, to }
//   text                      { x, y, w, h, text, turn }    x, y: the corner it was typed at
//   number                    { x, y, r, n, turn }          x, y: the middle
// with the tool, the colour and the line width (size), in pixels of the picture it is on.
// turn: quarter turns clockwise it has been given together with the picture.
(function () {
    // ── Steps ────────────────────────────────────────────────────────────────

    const start = () => ({ past: [], now: { marks: [], view: null }, next: [] });

    const change = (doc, patch) => ({ past: [...doc.past, doc.now], now: { ...doc.now, ...patch }, next: [] });

    function undo(doc) {
        if (!doc.past.length) return doc;
        return { past: doc.past.slice(0, -1), now: doc.past[doc.past.length - 1], next: [doc.now, ...doc.next] };
    }

    function redo(doc) {
        if (!doc.next.length) return doc;
        return { past: [...doc.past, doc.now], now: doc.next[0], next: doc.next.slice(1) };
    }

    // ── Marks ────────────────────────────────────────────────────────────────

    // A highlighter is a pen five times as wide.
    const lineWidth = (m) => m.size * (m.tool === 'highlight' ? 5 : 1);

    function place(m, move) {
        if (m.points) return { ...m, points: m.points.map(move) };
        if (m.from) return { ...m, from: move(m.from), to: move(m.to) };
        const [x, y] = move([m.x, m.y]);
        return { ...m, x, y };
    }

    const shift = (m, dx, dy) => place(m, ([x, y]) => [x + dx, y + dy]);

    // The picture, `height` tall, is given a quarter turn clockwise, and the mark with it.
    function turnMark(m, height) {
        const turned = place(m, ([x, y]) => [height - y, x]);
        return 'turn' in m ? { ...turned, turn: (m.turn + 1) % 4 } : turned;
    }

    // [x, y, w, h] around the mark, its line included.
    function bounds(m) {
        if (m.tool === 'number') return [m.x - m.r, m.y - m.r, m.r * 2, m.r * 2];
        if (m.tool === 'text') {
            const { x, y, w, h } = m;
            return [[x, y, w, h], [x - h, y, h, w], [x - w, y - h, w, h], [x, y - w, h, w]][m.turn];
        }
        const points = m.points || [m.from, m.to];
        const xs = points.map((p) => p[0]), ys = points.map((p) => p[1]);
        const half = m.tool === 'blur' ? 0 : lineWidth(m) / 2;
        const x = Math.min(...xs) - half, y = Math.min(...ys) - half;
        return [x, y, Math.max(...xs) + half - x, Math.max(...ys) + half - y];
    }

    // Distance from p to the line between a and b.
    function toLine([px, py], [ax, ay], [bx, by]) {
        const dx = bx - ax, dy = by - ay, long = dx * dx + dy * dy;
        const at = long ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / long)) : 0;
        return Math.hypot(px - ax - at * dx, py - ay - at * dy);
    }

    // Is p within the box around it?
    function inside(m, [px, py], slack = 0) {
        const [x, y, w, h] = bounds(m);
        return px >= x - slack && py >= y - slack && px <= x + w + slack && py <= y + h + slack;
    }

    // Is p on what was actually drawn? `slack` is how far beside a thin line still counts.
    function touches(m, p, slack) {
        const near = lineWidth(m) / 2 + slack;
        if (m.points) return m.points.some((point, i) => toLine(p, m.points[Math.max(0, i - 1)], point) <= near);
        if (m.tool === 'arrow') return toLine(p, m.from, m.to) <= near;
        if (m.tool === 'rect') {
            const [a, b] = [m.from, m.to], corners = [a, [b[0], a[1]], b, [a[0], b[1]]];
            return corners.some((corner, i) => toLine(p, corner, corners[(i + 1) % 4]) <= near);
        }
        if (m.tool === 'circle') {
            const rx = Math.abs(m.to[0] - m.from[0]) / 2, ry = Math.abs(m.to[1] - m.from[1]) / 2;
            const cx = (m.from[0] + m.to[0]) / 2, cy = (m.from[1] + m.to[1]) / 2;
            if (!rx || !ry) return toLine(p, m.from, m.to) <= near;
            // How far out p lies compared with the edge in the same direction.
            const out = Math.hypot((p[0] - cx) / rx, (p[1] - cy) / ry);
            const away = Math.hypot(p[0] - cx, p[1] - cy);
            return out > 0 && Math.abs(away - away / out) <= near;
        }
        return inside(m, p, slack);
    }

    // The mark under p, or null: the topmost one drawn there. A frame is only its line, so what
    // it is around can still be pressed.
    function markAt(marks, p, slack) {
        for (let i = marks.length - 1; i >= 0; i--) if (touches(marks[i], p, slack)) return marks[i];
        return null;
    }

    // ── Another size ─────────────────────────────────────────────────────────
    // `way` is where a handle stands on the box around the mark, across and down: -1 is left
    // or top, 1 right or bottom, 0 the middle. What is opposite to it stays where it is.
    // `drag` is how far it has been dragged, [x, y].

    // The middle of its line from where to where, across and down.
    const reach = (m) => [0, 1].map((i) => {
        const at = (m.points || [m.from, m.to]).map((p) => p[i]);
        return [Math.min(...at), Math.max(...at)];
    });

    // Which handles a mark has. What is written grows as a whole, so it has no sides to pull. A
    // straight line can only become longer, and a dot has no size but the width of its line.
    function handles(m) {
        if (m.tool === 'arrow') return 'ends';
        if (m.tool === 'text' || m.tool === 'number') return 'corners';
        const [wide, high] = reach(m).map(([a, b]) => b > a);
        return wide && high ? 'box' : wide ? 'across' : high ? 'down' : 'none';
    }

    // How many times as large a box of w × h becomes when it keeps its shape.
    function growth([w, h], way, drag) {
        const all = w * w + h * h;
        return all ? 1 + (w * way[0] * drag[0] + h * way[1] * drag[1]) / all : 1;
    }

    // Pulled past the opposite side it is mirrored. The line stays as wide as it was. `keep`:
    // the corners leave its shape alone. `least`: no flatter than this, or there would be
    // nothing left to pull apart again.
    function stretch(m, way, drag, { keep = false, least = 1 } = {}) {
        const ends = reach(m), long = ends.map(([a, b]) => b - a);
        const times = keep && way[0] && way[1] ? growth(long, way, drag) : null;
        const [across, down] = [0, 1].map((i) => {
            if (!way[i] || !long[i]) return (v) => v;
            const to = times === null ? long[i] + way[i] * drag[i] : long[i] * times;
            const full = Math.max(Math.abs(to), Math.min(least, long[i])) * (to < 0 ? -1 : 1);
            const still = ends[i][way[i] > 0 ? 0 : 1];
            return (v) => still + (v - still) * (full / long[i]);
        });
        return place(m, ([x, y]) => [across(x), down(y)]);
    }

    // m, which has another size than `was`, put where the handle's opposite corner was.
    function pin(m, was, way) {
        const a = bounds(was), b = bounds(m);
        return shift(m, ...[0, 1].map((i) => a[i] - b[i] + (way[i] < 0 ? a[i + 2] - b[i + 2] : 0)));
    }

    // The part of its box that lies on a picture of w × h.
    function onPicture(m, w, h) {
        const [x, y, wide, high] = bounds(m), within = (v, most) => Math.max(0, Math.min(v, most));
        const left = within(x, w), top = within(y, h);
        return [left, top, within(x + wide, w) - left, within(y + high, h) - top];
    }

    const nextNumber = (marks) => 1 + Math.max(0, ...marks.map((m) => m.n || 0));

    // Black or white, whichever is easier to read on `hex`.
    function inkOn(hex) {
        const [r, g, b] = [1, 3, 5].map((i) => {
            const v = parseInt(hex.slice(i, i + 2), 16) / 255;
            return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
        });
        return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.3 ? '#000000' : '#ffffff';
    }

    // ── Which part of the file is shown ──────────────────────────────────────
    // { x, y, w, h } in the file's own pixels, and how many quarter turns clockwise. One of
    // these says it all, however many cuts and turns led to it.

    const whole = (w, h) => ({ x: 0, y: 0, w, h, turn: 0 });
    const sizeOf = (v) => (v.turn % 2 ? [v.h, v.w] : [v.w, v.h]);

    // The canvas transform that puts the cut-out part of the file, with its corner at 0, 0,
    // the way up it is shown.
    const matrix = (v) => [
        [1, 0, 0, 1, 0, 0],
        [0, 1, -1, 0, v.h, 0],
        [-1, 0, 0, -1, v.w, v.h],
        [0, -1, 1, 0, 0, v.w],
    ][v.turn];

    // Keep only `rect`, which is measured on the picture as shown.
    function cut(v, [x, y, w, h]) {
        const [a, b, c, d, e, f] = matrix(v);
        const back = (px, py) => [a * (px - e) + b * (py - f), c * (px - e) + d * (py - f)];
        const p = back(x, y), q = back(x + w, y + h);
        return {
            x: v.x + Math.min(p[0], q[0]), y: v.y + Math.min(p[1], q[1]),
            w: Math.abs(p[0] - q[0]), h: Math.abs(p[1] - q[1]), turn: v.turn,
        };
    }

    const turn = (v) => ({ ...v, turn: (v.turn + 1) % 4 });

    window.ViewerMarks = {
        start, change, undo, redo,
        lineWidth, shift, turnMark, bounds, inside, markAt, nextNumber, inkOn,
        handles, growth, stretch, pin, onPicture,
        whole, sizeOf, matrix, cut, turn,
    };
})();
