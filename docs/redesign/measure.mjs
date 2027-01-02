// Ölçüm: önizlemedeki bütün sahneleri görünmeyen Edge'de açar ve sayar.
//
//   node docs/redesign/measure.mjs            taşma: 2 tema × 2 dil × 3 ölçek
//   node docs/redesign/measure.mjs contrast   yakalama çubukları, bembeyaz ve simsiyah üstünde
//   … version=before                          aynısı eski hâlde
//   … only=main,toast/video                   yalnız bu bölümler ya da durumlar
//   … scales=1,2                              yalnız bu ölçekler
//   … opt=frame:white                         önizlemedeki bir seçenekle
//
// Taşma: bir yazının kendi kutusundan, pencereden ya da onu kesen bir öğeden dışarı çıkması,
// iki yazının ya da iki düğmenin üst üste binmesi. Üç noktayla kısalan kullanıcı içeriği
// (panodaki metin) hata değil; uygulamanın kendi yazısı kısalıyorsa hata.
import { readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { serve } from './serve.mjs';
import { launch } from './kit/edge.mjs';
import './kit/scenes.js';

const { sections } = globalThis.KitScenes;
const words = process.argv.slice(2);
const arg = Object.fromEntries(words.filter((w) => w.includes('=')).map((w) => { const i = w.indexOf('='); return [w.slice(0, i), w.slice(i + 1)]; }));
const contrast = words.includes('contrast');
const only = arg.only ? arg.only.split(',') : null;
const version = arg.version || 'after';
const PAGES = Number(arg.pages) || 4;
const SCALES = (arg.scales || '1,1.5,2').split(',').map(Number);
const started = Date.now();

// Edge kapandıktan sonra da bir süre dosya tutabiliyor; silinemeyen geçici klasör sonraki
// çalıştırmada gider. Adındaki süreç yaşıyorsa o ölçüm hâlâ sürüyordur.
const PROFILE = 'copyboard-measure-';
for (const name of readdirSync(tmpdir()).filter((n) => n.startsWith(PROFILE))) {
    try { process.kill(parseInt(name.slice(PROFILE.length), 10), 0); continue; } catch { /* süreç yok */ }
    try { rmSync(path.join(tmpdir(), name), { recursive: true, force: true }); } catch { /* sonrakine */ }
}

const all = sections.flatMap((section) => section.scenes.map((scene) => ({ section, scene, name: `${section.id}/${scene.id}` })))
    .filter((s) => !only || only.includes(s.section.id) || only.includes(s.name));

// ── Sayfanın içinde çalışanlar ─────────────────────────────────────────────────
// Kendi kendine yeten iki fonksiyon; kaynakları sayfaya gönderiliyor.

function overflow() {
    const win = document.querySelector('iframe').contentWindow, doc = win.document;
    const W = win.innerWidth, H = win.innerHeight, SLACK = 1.5;
    const styles = new Map();
    const css = (el) => styles.get(el) || (styles.set(el, win.getComputedStyle(el)), styles.get(el));
    const seen = new Map();
    const visible = (el) => {
        if (!el || el === doc.documentElement) return true;
        if (!seen.has(el)) {
            const s = css(el);
            seen.set(el, s.display !== 'none' && s.visibility !== 'hidden' && Number(s.opacity) > 0.01 && visible(el.parentElement));
        }
        return seen.get(el);
    };
    const label = (el) => {
        const name = (e) => e.tagName.toLowerCase() + (e.id ? '#' + e.id : e.classList.length ? '.' + [...e.classList].slice(0, 2).join('.') : '');
        return (el.parentElement && !el.id ? name(el.parentElement) + ' > ' : '') + name(el);
    };
    const problems = [];
    const report = (kind, el, text, by) => problems.push({ kind, at: label(el), text: text.replace(/\s+/g, ' ').slice(0, 50), by: by === undefined ? undefined : Math.round(by * 10) / 10 });

    // Öğeyi kesen ataların ortak alanı ve içinde durduğu kaydırma alanı. Kaydırma alanının
    // dışında kalan kesilmiş değildir, kaydırınca görünür. `body` sayılmıyor: onun kesmesi
    // pencerenin kendisine geçiyor.
    function cutter(el) {
        const box = { left: -1e6, top: -1e6, right: 1e6, bottom: 1e6, dots: false, scroller: null };
        let freeX = false, freeY = false, position = 'static';
        for (let e = el; e && e !== doc.body && e !== doc.documentElement; e = e.parentElement) {
            const s = css(e);
            // Mutlak konumlu bir öğeyi yalnız konumlu ataları keser.
            if (position === 'absolute' && s.position === 'static' && s.transform === 'none') continue;
            position = s.position;
            if (s.overflowX !== 'visible' || s.overflowY !== 'visible') {
                const r = e.getBoundingClientRect();
                const scrollX = /auto|scroll/.test(s.overflowX) && e.scrollWidth > e.clientWidth + 1;
                const scrollY = /auto|scroll/.test(s.overflowY) && e.scrollHeight > e.clientHeight + 1;
                if (scrollX || scrollY) box.scroller = box.scroller || r;
                if (!scrollX && !freeX && s.overflowX !== 'visible') { box.left = Math.max(box.left, r.left); box.right = Math.min(box.right, r.right); }
                if (!scrollY && !freeY && s.overflowY !== 'visible') { box.top = Math.max(box.top, r.top); box.bottom = Math.min(box.bottom, r.bottom); }
                freeX = freeX || scrollX;
                freeY = freeY || scrollY;
                if (s.textOverflow === 'ellipsis' || s.webkitLineClamp !== 'none') box.dots = true;
            }
            if (position === 'fixed') break;
        }
        const v = box.scroller || { left: -1e6, top: -1e6, right: 1e6, bottom: 1e6 };
        box.seen = { left: Math.max(box.left, v.left), top: Math.max(box.top, v.top), right: Math.min(box.right, v.right), bottom: Math.min(box.bottom, v.bottom) };
        return box;
    }

    const FLOATING = '.modal-overlay, .modal, dialog, [role=menu], .overlay-tooltip, .btn-tooltip, .history-tooltip, .undo-bar, .color-group, .loupe, .toolbar, .hud, .preview, .selection-box, .text-input-container, .strip, .draw-bar, #color-popover, .tb-tools, .drop-panel';
    const texts = [];
    const walker = doc.createTreeWalker(doc.body, 4);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const el = node.parentElement, text = node.nodeValue.trim();
        if (!text || !visible(el) || /^(SCRIPT|STYLE|OPTION|TEXTAREA)$/.test(el.tagName) || el.closest('.kit-point')) continue;
        const range = doc.createRange();
        range.selectNodeContents(node);
        const rects = [...range.getClientRects()].filter((r) => r.width > 0.5 && r.height > 0.5);
        if (!rects.length) continue;
        const r = {
            left: Math.min(...rects.map((x) => x.left)), right: Math.max(...rects.map((x) => x.right)),
            top: Math.min(...rects.map((x) => x.top)), bottom: Math.max(...rects.map((x) => x.bottom))
        };
        const cut = cutter(el), size = parseFloat(css(el).fontSize), loose = size * 0.35;
        if (cut.scroller && (r.bottom < cut.scroller.top || r.top > cut.scroller.bottom || r.right < cut.scroller.left || r.left > cut.scroller.right)) continue;
        const wide = Math.max(cut.left - r.left, r.right - cut.right), tall = Math.max(cut.top - r.top, r.bottom - cut.bottom) - loose;
        if (wide > SLACK) report(cut.dots ? 'kısaldı' : 'kesildi (en)', el, text, wide);
        else if (tall > SLACK) report(cut.dots ? 'kısaldı' : 'kesildi (boy)', el, text, tall);
        if (!cut.scroller) {
            const off = Math.max(-r.left, r.right - W, -r.top - loose, r.bottom - H - loose);
            if (off > SLACK && wide <= SLACK) report('pencere dışında', el, text, off);
        }
        // En yakın görünen kutu: düğme, etiket, kart.
        for (let e = el, i = 0; e && i < 4 && e !== doc.body; e = e.parentElement, i++) {
            const s = css(e), painted = !/^rgba\(0, 0, 0, 0\)$|^transparent$/.test(s.backgroundColor) || parseFloat(s.borderTopWidth) > 0;
            if (!painted || s.display === 'inline') continue;
            const b = e.getBoundingClientRect(), out = Math.max(b.left - r.left, r.right - b.right, b.top - r.top - loose, r.bottom - b.bottom - loose);
            if (out > SLACK && wide <= SLACK && !/auto|scroll/.test(s.overflowY + s.overflowX)) report('kutusundan taşıyor', el, text, out);
            break;
        }
        const x = (Math.max(r.left, cut.seen.left, 0) + Math.min(r.right, cut.seen.right, W)) / 2, y = (Math.max(r.top, cut.seen.top) + Math.min(r.bottom, cut.seen.bottom)) / 2;
        const hit = doc.elementFromPoint(x, y);
        // Tıklama geçiren yazıların üstünde başka öğe görünebilir; onlar da sayılsın.
        const top = !hit || hit === el || el.contains(hit) || hit.contains(el) || css(el).pointerEvents === 'none';
        if (top) texts.push({ el, text, rects, seen: cut.seen });
        // Satırların başını, ortasını ya da sonunu örten başka bir öğe var mı? Bilerek üste
        // açılanlar (pencere, menü, ipucu, büyüteç) sayılmıyor.
        if (css(el).pointerEvents !== 'none') covered: for (const line of rects) {
            const a = { left: Math.max(line.left, cut.seen.left), right: Math.min(line.right, cut.seen.right), top: Math.max(line.top, cut.seen.top), bottom: Math.min(line.bottom, cut.seen.bottom) };
            if (a.right - a.left < 4 || a.bottom - a.top < size * 0.6) continue;
            for (const x of [a.left + 1, (a.left + a.right) / 2, a.right - 1]) {
                const cover = doc.elementFromPoint(x, (a.top + a.bottom) / 2);
                if (!cover || cover === doc.body || cover === el || el.contains(cover) || cover.contains(el) || cover.closest(FLOATING) || cover.tagName === 'CANVAS') continue;
                report('üstü örtülü', el, text.slice(0, 30) + ' ← ' + label(cover));
                break covered;
            }
        }
    }
    for (let i = 0; i < texts.length; i++) for (let j = i + 1; j < texts.length; j++) {
        const a = texts[i], b = texts[j];
        if (a.el === b.el || a.el.contains(b.el) || b.el.contains(a.el)) continue;
        for (const p of a.rects) for (const q of b.rects) {
            const w = Math.min(p.right, q.right, a.seen.right, b.seen.right) - Math.max(p.left, q.left, a.seen.left, b.seen.left);
            const h = Math.min(p.bottom, q.bottom, a.seen.bottom, b.seen.bottom) - Math.max(p.top, q.top, a.seen.top, b.seen.top) - 4;
            if (w > 2 && h > 2) { report('üst üste yazı', a.el, a.text.slice(0, 22) + ' ↔ ' + b.text.slice(0, 22), Math.min(w, h)); break; }
        }
    }

    // Kutusuna sığmayan alan yazıları ve açılır listeler.
    const pen = doc.createElement('canvas').getContext('2d');
    for (const el of doc.querySelectorAll('input:not([type=checkbox]):not([type=range]):not([type=color]), select, textarea')) {
        if (!visible(el) || !el.getClientRects().length) continue;
        const s = css(el), r = el.getBoundingClientRect();
        const text = el.tagName === 'SELECT' ? (el.selectedOptions[0] || {}).text || '' : el.value || el.placeholder || '';
        if (!text) continue;
        pen.font = `${s.fontWeight} ${s.fontSize} ${s.fontFamily}`;
        const arrow = el.tagName === 'SELECT' ? 16 : 0;
        const room = r.width - parseFloat(s.paddingLeft) - parseFloat(s.paddingRight) - 2 * parseFloat(s.borderLeftWidth) - arrow;
        const need = Math.max(...text.split('\n').map((l) => pen.measureText(l).width));
        if (need > room + SLACK) report('alana sığmıyor', el, text, need - room);
    }

    // Düğmeler ve çubuklar: ekranda mı, birbirine biniyor mu?
    const parts = [...doc.querySelectorAll('button, select, input, .toolbar, .instruction, .hud, .loupe, .preview, .dimensions-label, .overlay-tooltip, .btn-tooltip, .text-drag-handle')]
        .filter((el) => visible(el) && el.getClientRects().length && !el.closest('.kit-point'));
    const boxes = [];
    for (const el of parts) {
        const r = el.getBoundingClientRect(), cut = cutter(el);
        if (r.width < 1 || cut.scroller) continue;
        const off = Math.max(-r.left, r.right - W, -r.top, r.bottom - H);
        if (off > SLACK) report('öğe pencere dışında', el, el.textContent.trim(), off);
        if (/^(BUTTON|SELECT|INPUT)$/.test(el.tagName) && css(el).pointerEvents !== 'none') boxes.push({ el, r });
    }
    const panelOf = (el) => { const p = el.closest('.drop-panel'); return p && css(p).position !== 'static' ? p : null; };
    for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
        const a = boxes[i], b = boxes[j];
        if (panelOf(a.el) !== panelOf(b.el)) continue; // açılan liste bilerek üstte
        if (a.el.contains(b.el) || b.el.contains(a.el) || a.el.closest('.modal, dialog') !== b.el.closest('.modal, dialog')) continue;
        // Alanın içindeki düğme (aramayı temizle): yazıya yer kalıp kalmadığı yukarıda ölçüldü.
        if (a.el.parentElement === b.el.parentElement && (a.el.tagName === 'INPUT' || b.el.tagName === 'INPUT')) continue;
        const w = Math.min(a.r.right, b.r.right) - Math.max(a.r.left, b.r.left), h = Math.min(a.r.bottom, b.r.bottom) - Math.max(a.r.top, b.r.top);
        if (w > 2 && h > 2) report('üst üste düğme', a.el, label(a.el) + ' ↔ ' + label(b.el), Math.min(w, h));
    }
    // Çubuklar, ipucu, sayaç, ölçü etiketi, büyüteç: hiçbiri ötekini örtmesin.
    const floats = parts.filter((el) => el.matches('.toolbar, .instruction, .hud, .preview, .dimensions-label, .loupe, .text-drag-handle') || /^(text-ok|text-cancel)$/.test(el.id));
    for (let i = 0; i < floats.length; i++) for (let j = i + 1; j < floats.length; j++) {
        const a = floats[i].getBoundingClientRect(), b = floats[j].getBoundingClientRect();
        const w = Math.min(a.right, b.right) - Math.max(a.left, b.left), h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
        if (w > 1 && h > 1) report('üst üste çubuk', floats[i], label(floats[i]) + ' ↔ ' + label(floats[j]), Math.min(w, h));
    }
    return { texts: texts.length, parts: parts.length, problems };
}

function readability(screen) {
    const win = document.querySelector('iframe').contentWindow, doc = win.document;
    const css = (el) => win.getComputedStyle(el);
    const pen = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
    const rgba = (text) => {
        pen.clearRect(0, 0, 1, 1);
        const m = /rgba?\(([^)]+)\)/.exec(text);
        if (m) { const v = m[1].split(/[ ,/]+/).map(Number); return [v[0], v[1], v[2], v.length > 3 ? v[3] : 1]; }
        pen.fillStyle = text;
        pen.fillRect(0, 0, 1, 1);
        const d = pen.getImageData(0, 0, 1, 1).data;
        return [d[0], d[1], d[2], d[3] / 255];
    };
    const over = (top, under) => [0, 1, 2].map((i) => top[i] * top[3] + under[i] * (1 - top[3]));
    const light = (c) => { const f = c.map((v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * f[0] + 0.7152 * f[1] + 0.0722 * f[2]; };
    const ratio = (a, b) => { const x = light(a), y = light(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
    const visible = (el) => { for (let e = el; e; e = e.parentElement) { const s = css(e); if (s.display === 'none' || s.visibility === 'hidden' || Number(s.opacity) < 0.05) return false; } return true; };
    // Öğenin arkasındaki renk: kendi atalarının zeminleri, en altta ekranın kendisi.
    const behind = (el) => {
        const chain = [];
        for (let e = el; e && e !== doc.body; e = e.parentElement) { const c = rgba(css(e).backgroundColor); if (c[3] > 0) chain.push(c); if (c[3] === 1) break; }
        return chain.reverse().reduce((under, c) => over(c, under), screen);
    };
    const fade = (el) => { let o = 1; for (let e = el; e && e !== doc.body; e = e.parentElement) o *= Number(css(e).opacity); return o; };
    const SURFACES = '.toolbar, .instruction, .hud, .loupe, .preview, .dimensions-label, .anchor-label, .overlay-tooltip, .text-btn, .text-drag-handle, .draw-bar, .color-group, .drop-panel, .color-tag';
    const found = [];
    const add = (kind, el, name) => {
        if (el.closest(':disabled')) return; // kullanılamayan düğme soluk olmalı
        const back = behind(el), ink = rgba(css(el).color);
        ink[3] *= fade(el);
        found.push({ kind, name, value: Math.round(ratio(over(ink, back), back) * 100) / 100 });
    };
    for (const surface of doc.querySelectorAll(SURFACES)) {
        if (!visible(surface)) continue;
        const walker = doc.createTreeWalker(surface, 4);
        for (let n = walker.nextNode(); n; n = walker.nextNode()) if (n.nodeValue.trim() && visible(n.parentElement) && n.parentElement.getClientRects().length) add('yazı', n.parentElement, n.nodeValue.trim().slice(0, 40));
        for (const svg of surface.querySelectorAll('svg')) if (visible(svg) && svg.getClientRects().length) add('simge', svg, (svg.closest('button, [id]') || surface).id || surface.className);
    }
    const bars = [...doc.querySelectorAll('.toolbar, .instruction, .hud, .loupe-info, .preview')].filter((b) => visible(b) && b.getClientRects().length)
        .map((b) => { const r = b.getBoundingClientRect(), f = document.querySelector('iframe').getBoundingClientRect(); return { name: b.className, x: r.left + f.left, y: r.top + f.top, width: r.width, height: r.height, color: behind(b).map(Math.round) }; });
    return { found, bars };
}

// ── Sürme ──────────────────────────────────────────────────────────────────────
const server = await serve(0);
const origin = `http://localhost:${server.address().port}`;
async function withEdge(scale, run) {
    const profile = path.join(tmpdir(), `${PROFILE}${process.pid}-${scale}`);
    const edge = await launch({ profile, scale, size: [1500, 1100] });
    try { return await run(edge); } finally {
        await edge.close();
        try { rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* Edge bir dosyayı geç bırakabiliyor */ }
    }
}
async function share(edge, jobs, work) {
    const queue = jobs.slice();
    await Promise.all(Array.from({ length: PAGES }, async () => {
        const page = await edge.page();
        for (let job; (job = queue.shift());) {
            try { await work(page, job); } catch (e) { failures.push(`${job.name}: ${e.message}`); }
        }
    }));
}
const failures = [];
const address = (job, more) => `${origin}/stage.html?${new URLSearchParams({ section: job.section.id, state: job.scene.id, version, opt: arg.opt || '', ...more })}`;
const THEME = (theme) => `document.querySelector('iframe').contentDocument.documentElement.dataset.theme = '${theme}'`;

try {
    if (!contrast) {
        const rows = new Map();
        let checks = 0, texts = 0;
        await Promise.all(SCALES.map((scale) => withEdge(scale, (edge) => share(edge, all.flatMap((s) => ['tr', 'en'].map((lang) => ({ ...s, lang }))), async (page, job) => {
            await page.goto(address(job, { lang: job.lang, scale, theme: 'dark', bg: 'light' }));
            const failed = await page.evaluate('window.info.failed');
            if (failed) failures.push(`${job.name} ${job.lang} %${scale * 100}: ${failed.split('\n')[0]}`);
            for (const theme of ['dark', 'light']) {
                await page.evaluate(THEME(theme));
                const r = await page.evaluate(`(${overflow})()`);
                checks++;
                texts += r.texts;
                for (const p of r.problems) {
                    const key = [job.name, p.kind, p.at, p.text].join(' | ');
                    const row = rows.get(key) || rows.set(key, { where: new Set(), by: 0 }).get(key);
                    row.where.add(`${job.lang} %${scale * 100} ${theme === 'dark' ? 'koyu' : 'açık'}`);
                    row.by = Math.max(row.by, p.by || 0);
                }
            }
        }))));
        const list = [...rows].map(([key, r]) => ({ key, kind: key.split(' | ')[1], by: r.by, where: [...r.where].sort() })).sort((a, b) => a.key.localeCompare(b.key));
        const dots = list.filter((r) => r.kind === 'kısaldı'), bad = list.filter((r) => r.kind !== 'kısaldı');
        console.log(`${all.length} sahne, ${checks} ölçüm, ${texts} yazı (${version})`);
        console.log(`\nTaşan, kesilen, üst üste binen: ${bad.length}`);
        for (const r of bad) console.log(`  ${r.key}  (${r.by} px; ${r.where.length === SCALES.length * 4 ? 'hepsinde' : r.where.join(', ')})`);
        console.log(`\nÜç noktayla kısalan: ${dots.length}`);
        for (const r of dots) console.log(`  ${r.key}  (${r.where.length === SCALES.length * 4 ? 'hepsinde' : r.where.join(', ')})`);
        if (arg.json) writeFileSync(arg.json, JSON.stringify(list, null, 1));
        process.exitCode = bad.length || failures.length ? 1 : 0;
    } else {
        const scenes = all.filter((s) => /^(snipper|color|recorder|scroller|ocr)$/.test(s.section.id));
        const jobs = scenes.flatMap((s) => ['white', 'black'].flatMap((bg) => ['dark', 'light'].map((theme) => ({ ...s, bg, theme }))));
        const worst = new Map(), model = [];
        let count = 0;
        await withEdge(1, (edge) => share(edge, jobs, async (page, job) => {
            await page.goto(address(job, { lang: 'tr', scale: 1, theme: job.theme, bg: job.bg }));
            const { found, bars } = await page.evaluate(`(${readability})(${job.bg === 'white' ? '[255,255,255]' : '[0,0,0]'})`);
            for (const f of found) {
                count++;
                const key = `${f.kind} | ${f.name}`, where = `${job.name}, ${job.bg === 'white' ? 'beyaz' : 'siyah'} üstünde, ${job.theme === 'dark' ? 'koyu' : 'açık'} tema`;
                if (!worst.has(key) || worst.get(key).value > f.value) worst.set(key, { ...f, where });
            }
            // Hesaplanan zemin ekrandaki piksele uyuyor mu?
            for (const bar of bars) {
                const png = (await page.shot({ x: Math.round(bar.x), y: Math.round(bar.y), width: Math.round(bar.width), height: Math.round(bar.height) })).toString('base64');
                const seen = await page.evaluate(`(async () => {
                    const b = await createImageBitmap(await (await fetch('data:image/png;base64,${png}')).blob());
                    const c = document.createElement('canvas'); c.width = b.width; c.height = b.height;
                    const g = c.getContext('2d'); g.drawImage(b, 0, 0);
                    const d = g.getImageData(0, 0, c.width, c.height).data, n = new Map();
                    for (let i = 0; i < d.length; i += 4) { const k = d[i] + ',' + d[i + 1] + ',' + d[i + 2]; n.set(k, (n.get(k) || 0) + 1); }
                    return [...n].sort((a, b) => b[1] - a[1])[0][0].split(',').map(Number);
                })()`);
                model.push({ name: `${job.name} ${job.bg} ${job.theme} .${bar.name}`, off: Math.max(...seen.map((v, i) => Math.abs(v - bar.color[i]))), seen, color: bar.color });
            }
        }));
        const LIMIT = { yazı: 4.5, simge: 3 };
        const list = [...worst.values()].sort((a, b) => a.value / LIMIT[a.kind] - b.value / LIMIT[b.kind]);
        const bad = list.filter((f) => f.value < LIMIT[f.kind]);
        console.log(`${scenes.length} sahne, bembeyaz ve simsiyah üstünde, iki temada: ${count} yazı ve simge (${version})`);
        console.log(`Sınırın altında (yazı 4,5; simge 3): ${bad.length}`);
        for (const f of bad) console.log(`  ${f.value}  ${f.kind} "${f.name}"  ${f.where}`);
        for (const kind of ['yazı', 'simge']) {
            const low = list.filter((f) => f.kind === kind).sort((a, b) => a.value - b.value).slice(0, 5);
            console.log(`\nEn düşük beş ${kind}:`);
            for (const f of low) console.log(`  ${f.value}  "${f.name}"  ${f.where}`);
        }
        const far = model.filter((m) => m.off > 6);
        console.log(`\nHesaplanan zemin ile ekrandaki piksel: ${model.length} çubuk, en büyük fark ${Math.max(...model.map((m) => m.off))}/255`);
        for (const m of far.slice(0, 12)) console.log(`  ${m.name}: hesap ${m.color}, ekran ${m.seen}`);
        process.exitCode = bad.length || failures.length ? 1 : 0;
    }
} finally {
    server.close();
    if (failures.length) console.log('\nAçılamayan: ' + failures.length + '\n  ' + failures.slice(0, 20).join('\n  '));
    console.log(`\n${((Date.now() - started) / 1000).toFixed(0)} sn`);
}
