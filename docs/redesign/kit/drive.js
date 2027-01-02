// Sürücü: sayfayı katalogdaki duruma getirir. Fare ve klavye olaylarını SAYFANIN İÇİNDE
// üretiyor (bilgisayarın gerçek faresine dokunmuyor); sayfaların kendi kodu çalışıyor, yani
// görünen şey uygulamanın aynısı. İş bitince galeriye "hazır" ve ilgilenilen yer bildiriliyor.
(function () {
    'use strict';

    const kit = window.Kit;
    const { emit } = kit;
    const W = () => window.innerWidth;
    const H = () => window.innerHeight;
    const $ = (sel) => document.querySelector(sel);

    // requestAnimationFrame değil: arka plandaki sekmede hiç çalışmıyor.
    const wait = (ms = 30) => new Promise((r) => kit.native.setTimeout(r, ms));
    async function until(test, ms = 4000) {
        const end = Date.now() + ms;
        while (!test()) {
            if (Date.now() > end) throw new Error('beklenen durum gelmedi: ' + test);
            await wait(20);
        }
    }

    // ── Fare ───────────────────────────────────────────────────────────────────
    // Uydurma bir işaretçi yakalanamaz (NotFoundError); gerçek kullanıcı dokununca yakalama
    // olduğu gibi çalışmalı, o yüzden kaldırılmıyor, yalnız hatası yutuluyor.
    for (const name of ['setPointerCapture', 'releasePointerCapture']) {
        const real = Element.prototype[name];
        Element.prototype[name] = function (id) { try { return real.call(this, id); } catch { return undefined; } };
    }
    const at = (x, y) => document.elementFromPoint(x, y) || document.body;
    function fire(el, type, x, y, extra) {
        const Kind = type.startsWith('pointer') ? PointerEvent : MouseEvent;
        return el.dispatchEvent(new Kind(type, {
            bubbles: !/enter|leave/.test(type), cancelable: true, composed: true, view: window,
            clientX: x, clientY: y, screenX: x, screenY: y, button: 0,
            buttons: /up|click|enter|over/.test(type) ? 0 : 1, pointerId: 77, isPrimary: true,
            detail: type === 'click' ? 1 : 0, ...extra
        }));
    }
    const cursor = document.createElement('div');
    cursor.className = 'kit-point';
    cursor.style.cssText = 'position:fixed;width:22px;height:22px;margin:-11px 0 0 -11px;pointer-events:none;z-index:99999;display:none';
    const point = (x, y) => {
        cursor.style.left = x + 'px';
        cursor.style.top = y + 'px';
        cursor.style.display = 'block';
    };
    function drawCursor() {
        const NS = 'http://www.w3.org/2000/svg';
        const svg = document.createElementNS(NS, 'svg');
        svg.setAttribute('viewBox', '0 0 22 22');
        for (const [color, width] of [['#000', 3], ['#fff', 1.2]]) {
            const p = document.createElementNS(NS, 'path');
            p.setAttribute('d', 'M11 1v7M11 14v7M1 11h7M14 11h7');
            p.setAttribute('stroke', color);
            p.setAttribute('stroke-width', width);
            svg.append(p);
        }
        cursor.append(svg);
        document.body.append(cursor);
        window.addEventListener('pointermove', (e) => { if (e.isTrusted) cursor.style.display = 'none'; }, true);
    }

    function move(x, y) {
        const el = at(x, y);
        fire(el, 'pointermove', x, y);
        fire(el, 'mousemove', x, y);
    }
    function press(x, y, el = at(x, y)) {
        fire(el, 'pointerdown', x, y);
        fire(el, 'mousedown', x, y);
    }
    function release(x, y, el = at(x, y)) {
        fire(el, 'pointerup', x, y);
        fire(el, 'mouseup', x, y);
    }
    async function drag(x0, y0, x1, y1, { hold = false, via = [] } = {}) {
        move(x0, y0);
        press(x0, y0);
        const stops = [[x0, y0], ...via, [x1, y1]];
        for (let i = 1; i < stops.length; i++) {
            for (let k = 1; k <= 6; k++) {
                move(stops[i - 1][0] + ((stops[i][0] - stops[i - 1][0]) * k) / 6, stops[i - 1][1] + ((stops[i][1] - stops[i - 1][1]) * k) / 6);
                await wait(4);
            }
        }
        if (!hold) release(x1, y1);
        await wait();
    }
    async function click(sel) {
        const el = typeof sel === 'string' ? $(sel) : sel;
        const r = el.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2;
        press(x, y, el);
        release(x, y, el);
        fire(el, 'click', x, y);
        await wait();
    }
    // Uydurma olay `:hover`u açmıyor: `:hover` kuralları bir sınıfla da geçerli oluyor. Gerçek
    // fare gelince iz siliniyor.
    let widened = false;
    function mark(el) {
        const widen = (owner) => {
            for (const rule of owner.cssRules) {
                const name = rule.selectorText || '';
                if (name.includes(':hover') && !name.includes('not(:hover')) rule.selectorText = name + ', ' + name.replaceAll(':hover', '.kit-hover');
                else if (!name && rule.cssRules) widen(rule);
            }
        };
        if (!widened) for (const sheet of document.styleSheets) widen(sheet);
        widened = true;
        for (let n = el; n; n = n.parentElement) n.classList.add('kit-hover');
        window.addEventListener('pointermove', function clear(e) {
            if (!e.isTrusted) return;
            document.querySelectorAll('.kit-hover').forEach((n) => n.classList.remove('kit-hover'));
            window.removeEventListener('pointermove', clear, true);
        }, true);
    }
    async function hover(sel, ms = 700) {
        const el = typeof sel === 'string' ? $(sel) : sel;
        mark(el);
        const r = el.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2;
        fire(el, 'mouseenter', x, y);
        fire(el, 'mouseover', x, y);
        await wait(ms);
    }
    const key = (k, extra) => (document.activeElement || document.body).dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...extra }));
    function type(el, text) {
        el.value = text;
        el.dispatchEvent(new Event('input', { bubbles: true }));
    }

    // ── Yakalama pencereleri ───────────────────────────────────────────────────
    async function capture(mode = 'draw', multi = false) {
        const c = window.KitPaint.paint(kit.bg, W(), H(), kit.scale, kit.lang);
        const image = c.getContext('2d').getImageData(0, 0, c.width, c.height);
        const ready = new Promise((r) => kit.waiters.push(r));
        emit('onCaptureScreen', image, mode, 'monitor-1', 'high', c.width, c.height, multi);
        await ready;
        await wait(60);
    }
    // Bölge, ekranın oranlarıyla.
    const area = (x0, y0, x1, y1) => [x0 * W(), y0 * H(), x1 * W(), y1 * H()].map(Math.round);
    // "Tüm ekran" düğmesi, seçim başlayınca ipucunun gizlenmesi ve bütün ekran seçilince
    // çubuğun alt ortada durması bu dalda yok: onları başka bir oturum ekliyor, tasarım
    // yerlerini hazır tutuyor. Burada yerlerine duruyorlar ki son hâl görülsün. Birleşince
    // sayfada `#btn-full` olacak ve bu blok hiçbir şey yapmayacak.
    function standIn() {
        const hint = $('.instruction:not(.color-hint)');
        if (kit.version !== 'after' || !location.pathname.includes('/snipper/') || $('#btn-full') || !hint) return;
        const text = document.createElement('span');
        text.textContent = hint.textContent;
        const button = document.createElement('button');
        button.type = 'button';
        button.id = 'btn-full';
        button.className = 'instruction-btn';
        button.innerHTML = '<svg viewBox="0 0 24 24" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">'
            + '<path d="M8 3H5a2 2 0 0 0-2 2v3m18 0V5a2 2 0 0 0-2-2h-3m0 18h3a2 2 0 0 0 2-2v-3M3 16v3a2 2 0 0 0 2 2h3"/></svg>'
            + `<span>${kit.lang === 'en' ? 'Full screen' : 'Tüm ekran'}</span><kbd>Enter</kbd>`;
        hint.replaceChildren(text, button);
        const bar = $('#toolbar');
        const settle = () => {
            const box = $('#selection-box').getBoundingClientRect();
            const shown = bar.style.display === 'flex';
            document.body.classList.toggle('selected', shown);
            if (!shown || box.width < W() - 2 || box.height < H() - 2) return;
            const top = `${H() - bar.offsetHeight - 64}px`, right = `${Math.round((W() - bar.offsetWidth) / 2)}px`;
            if (bar.style.top !== top) bar.style.top = top;
            if (bar.style.right !== right) bar.style.right = right;
        };
        new MutationObserver(settle).observe(bar, { attributes: true, attributeFilter: ['style'] });
        const all = () => {
            press(0, 0, $('#screen-canvas'));
            move(W(), H());
            release(W(), H());
        };
        button.addEventListener('mousedown', (e) => { e.preventDefault(); e.stopPropagation(); });
        button.addEventListener('click', all);
        document.addEventListener('keydown', (e) => { if (e.key === 'Enter' && bar.style.display !== 'flex') all(); });
    }

    // Üretilmiş büyüteç eski sürümde adsız bir div.
    const tagLoupe = () => document.querySelectorAll('body > div').forEach((d) => { if (d.style.zIndex === '10000') d.classList.add('loupe'); });

    const snipper = {
        async empty() { await capture(); },
        async aim() {
            await capture();
            const [x, y] = area(0.4, 0.42, 0, 0);
            move(x, y);
            point(x, y);
        },
        async dragging() {
            await capture();
            const [a, b, c, d] = area(0.3, 0.3, 0.62, 0.62);
            await drag(a, b, c, d, { hold: true });
            point(c, d);
        },
        async selected() {
            await capture();
            await drag(...area(0.24, 0.26, 0.7, 0.66));
        },
        async draw() {
            await snipper.selected();
            const [a, b, c, d] = area(0.24, 0.26, 0.7, 0.66);
            const w = c - a, h = d - b;
            const tool = (name) => click(`[data-tool="${name}"]`);
            await tool('rect');
            await drag(a + w * 0.06, b + h * 0.1, a + w * 0.42, b + h * 0.36);
            await tool('arrow');
            await drag(a + w * 0.78, b + h * 0.2, a + w * 0.46, b + h * 0.27);
            await click('#color-toggle');
            await click('.color-dot[data-color="#0a84ff"]');
            await tool('circle');
            await drag(a + w * 0.1, b + h * 0.52, a + w * 0.34, b + h * 0.82);
            await click('.color-dot[data-color="#32d74b"]');
            await tool('pen');
            await drag(a + w * 0.44, b + h * 0.74, a + w * 0.7, b + h * 0.7, {
                via: [[a + w * 0.5, b + h * 0.6], [a + w * 0.55, b + h * 0.78], [a + w * 0.61, b + h * 0.6], [a + w * 0.66, b + h * 0.76]]
            });
            await tool('blur');
            await drag(a + w * 0.74, b + h * 0.46, a + w * 0.96, b + h * 0.7);
            await wait(300);
        },
        async palette() {
            await snipper.selected();
            await click('#color-toggle');
            await wait(250);
        },
        async paletteup() {
            await capture();
            await drag(...area(0.24, 0.2, 0.7, 0.9));
            await click('#color-toggle');
            await wait(250);
        },
        async widths() {
            await snipper.selected();
            if ($('#size-btn')) await click('#size-btn');
            await wait(250);
        },
        async widthsup() {
            await capture();
            await drag(...area(0.24, 0.2, 0.7, 0.9));
            if ($('#size-btn')) await click('#size-btn');
            await wait(250);
        },
        async text() {
            await snipper.selected();
            await click('[data-tool="text"]');
            const [x, y] = area(0.3, 0.36, 0, 0);
            press(x, y);
            release(x, y);
            await wait(40);
            type($('#text-input'), kit.lang === 'en' ? 'Check this total' : 'Bu toplamı kontrol et');
        },
        async tip() {
            await snipper.selected();
            await hover('[data-tool="arrow"]');
        },
        async top() {
            await capture();
            await drag(...area(0.3, 0, 0.66, 0.24));
        },
        async small() {
            await capture();
            const [x, y] = area(0.45, 0.42, 0, 0);
            await drag(x, y, x + 46, y + 22);
        },
        async bottom() {
            await capture();
            await drag(...area(0.3, 0.66, 0.68, 0.995));
        },
        async tall() {
            await capture();
            await drag(...area(0.24, 0, 0.76, 0.999));
        },
        async full() {
            await capture();
            const button = $('#btn-full');
            if (button) await click(button);
            else await drag(0, 0, W() - 1, H() - 1);
        },
        async color() {
            await capture('color');
            const [x, y] = area(0.42, 0.44, 0, 0);
            move(x, y);
            point(x, y);
        },
        async 'color-corner'() {
            await capture('color');
            move(W() - 40, H() - 36);
            point(W() - 40, H() - 36);
        },
        async 'color-copied'() {
            await snipper.aim();
            key('c');
        }
    };

    const recorder = {
        async hint() { await capture('video', true); },
        async ready() { await capture('video'); },
        async bar() { await capture('video'); },
        async dragging() {
            await capture('video', true);
            const [a, b, c, d] = area(0.28, 0.26, 0.66, 0.66);
            await drag(a, b, c, d, { hold: true });
            point(c, d);
        },
        async tall() {
            await capture('video', true);
            await drag(...area(0.2, 0, 0.8, 0.999));
        },
        async recording() {
            await capture('video', true);
            await drag(...area(0.22, 0.14, 0.76, 0.72));
            await click('#btn-record');
            await wait(120);
            kit.freeze();
            $('#timer').textContent = '01:24';
        },
        async recbar() { await recorder.recording(); },
        async micdrop() { await recorder.recording(); },
        async preparing() {
            await recorder.recording();
            await click('#btn-stop');
        }
    };

    const scroller = {
        async empty() { await capture('scroll'); },
        async selected() {
            await capture('scroll');
            await drag(...area(0.3, 0.12, 0.7, 0.78));
        },
        async live() { await scroller.selected(); },
        async tall() {
            await capture('scroll');
            await drag(...area(0.26, 0.015, 0.74, 0.985));
        },
        async toosmall() {
            await capture('scroll');
            const [x, y] = area(0.4, 0.4, 0, 0);
            await drag(x, y, x + 90, y + 60);
            await click('#btn-start');
        },
        async begin() {
            await scroller.selected();
            await click('#btn-start');
            await until(() => document.body.classList.contains('phase-capture'));
            await wait(120);
        },
        // Elle kaydırma: her adımda bir kare, birleştirici işlesin diye araları açık.
        async steps(list) {
            for (const dy of list) {
                kit.page.show(kit.page.y + dy * kit.page.rect.h);
                await wait(70);
            }
        },
        async capture() {
            await scroller.begin();
            await until(() => /\d/.test($('#hud-stats')?.textContent || ''), 6000).catch(() => {});
            await wait(1600);
            kit.freeze();
        },
        // Aşağısı yok: uygulama önce aşağıyı deniyor, 1,5 saniye sonra yukarı çeviriyor.
        async upward() { await scroller.capture(); },
        async fast() {
            await scroller.begin();
            await scroller.steps([0.12, 0.14, 0.14, 0.16, 0.42]);
            kit.freeze();
        },
        async lost() {
            await scroller.begin();
            await scroller.steps([0.12, 0.14, 0.14, 0.16, 1.7, 1.2, 1.3, 1.1]);
            await wait(120);
            kit.freeze();
        },
        async talllost() {
            await scroller.tall();
            await click('#btn-start');
            await until(() => document.body.classList.contains('phase-capture'));
            await wait(120);
            await scroller.steps([0.12, 0.14, 0.14, 0.16, 1.7, 1.2, 1.3, 1.1]);
            await wait(120);
            kit.freeze();
        },
        async ending() {
            await scroller.begin();
            await scroller.steps([0.12, 0.14, 0.14, 0.16, 0.14]);
            await wait(1450);
            kit.freeze();
        },
        async review() {
            await scroller.begin();
            await scroller.steps([0.12, 0.2, 0.2, 0.2, 0.2, 0.2, 0.2]);
            await click('#btn-finish');
            await until(() => document.body.classList.contains('phase-review'), 6000);
            await wait(200);
        },
        async reviewwarn() {
            await scroller.begin();
            await scroller.steps([0.12, 0.14, 0.14, 0.16, 1.7, 1.2, 1.3, 1.1]);
            await wait(120);
            await click('#btn-finish');
            await until(() => document.body.classList.contains('phase-review'), 6000);
            await wait(200);
        }
    };

    const ocr = {
        async empty() { await capture('ocr'); },
        async dragging() {
            await capture('ocr');
            const [a, b, c, d] = area(0.3, 0.3, 0.7, 0.5);
            await drag(a, b, c, d, { hold: true });
            point(c, d);
        }
    };

    const viewer = {
        async view(id = 's1') {
            emit('onViewerList', kit.strip());
            kit.showShot(id);
            emit('onViewerWindowState', { maximized: false, inset: {} });
            await until(() => $('#viewer-img').naturalWidth > 0);
            await wait(120);
        },
        spot(x, y) {
            const r = $('#viewer-canvas').getBoundingClientRect();
            return [r.left + r.width * x, r.top + r.height * y];
        },
        // Eski sürümde araçlar "Çiz"in altında duruyor.
        async open() {
            await viewer.view();
            if ($('#draw-btn')) await click('#draw-btn');
        },
        async draw() {
            await viewer.open();
            const line = async (tool, a, b, c, d, more) => {
                await click(`#tool-group [data-tool="${tool}"]`);
                await drag(...viewer.spot(a, b), ...viewer.spot(c, d), more);
            };
            await line('rect', 0.25, 0.14, 0.62, 0.3);
            await line('arrow', 0.86, 0.2, 0.65, 0.24);
            await click('#color-group .swatch:nth-child(5)');
            await line('circle', 0.24, 0.46, 0.44, 0.7);
            await click('#color-group .swatch:nth-child(4)');
            await click('#size-group [data-size="thick"]');
            await line('pen', 0.5, 0.64, 0.74, 0.6, { via: [viewer.spot(0.56, 0.5), viewer.spot(0.6, 0.68), viewer.spot(0.66, 0.5), viewer.spot(0.7, 0.66)] });
            if (!$('#redo-btn')) return; // eski sürüm
            await click('#size-group [data-size="med"]');
            await line('highlight', 0.245, 0.845, 0.5, 0.845);
            await click('#tool-group [data-tool="number"]');
            await click('#color-group .swatch:nth-child(1)');
            for (const [x, y] of [[0.25, 0.14], [0.27, 0.49], [0.5, 0.64]]) {
                const [px, py] = viewer.spot(x, y);
                press(px, py);
                release(px, py);
            }
            await wait();
        },
        async widths() {
            await viewer.open();
            await click('#tool-group [data-tool="pen"]');
            if ($('#size-btn')) await click('#size-btn');
            await wait(250);
        },
        async select() {
            await viewer.draw();
            if (!$('#redo-btn')) return;
            await click('#tool-group [data-tool="select"]');
            await drag(...viewer.spot(0.24, 0.58), ...viewer.spot(0.28, 0.6));
        },
        // Dördüncü satırın üstündeyken: resimde o çizimin çerçevesi çıkıyor.
        async marks() {
            await viewer.draw();
            if (!$('#marks-btn')) return;
            await click('#marks-btn');
            await wait(250);
            const row = $('#marks-panel .mark-row:nth-child(4)').getBoundingClientRect();
            fire($('#marks-panel .mark-row:nth-child(4)'), 'pointerenter', row.left + 130, row.top + row.height / 2);
        },
        async nomarks() {
            await viewer.view();
            if ($('#marks-btn')) await click('#marks-btn');
            await wait(250);
        },
        async lowmarks() { await viewer.marks(); },
        async crop() {
            await viewer.view();
            if ($('#crop-btn')) await click('#crop-btn');
            else {
                await click('#draw-btn');
                await click('#tool-group [data-tool="crop"]');
            }
            await drag(...viewer.spot(0.26, 0.2), ...viewer.spot(0.7, 0.62));
        },
        async menu() {
            await viewer.view();
            await click('#more-btn');
            await wait(250);
        },
        async color() {
            await viewer.view();
            if (!$('#color-btn')) return;
            await click('#color-btn');
            const [x, y] = viewer.spot(0.44, 0.5);
            move(x, y);
            point(x, y);
        },
        async ask() {
            await viewer.view();
            if ($('#delete-ask')) await click('#delete-btn');
            await wait(100);
        },
        async text() {
            await viewer.open();
            await click('#tool-group [data-tool="text"]');
            const [x, y] = viewer.spot(0.36, 0.44);
            press(x, y);
            release(x, y);
            await wait(40);
            type($('#text-input'), kit.lang === 'en' ? 'Check this total' : 'Bu toplamı kontrol et');
        },
        async pick() {
            await viewer.view();
            await click('#compare-btn');
            await click('.strip-item:nth-child(2) .pick-no');
            await click('.strip-item:nth-child(3) .pick-no');
        },
        async grid() {
            await viewer.pick();
            await click('#cmp-start');
            await wait(400);
        },
        async narrow() { await viewer.view(); },
        async narrowmenu() {
            await viewer.view();
            await wait(200);
            await click('#more-btn');
        },
        async narrowdraw() {
            await viewer.open();
            await click('#tool-group [data-tool="arrow"]');
        },
        async narrowinks() {
            await viewer.narrowdraw();
            if ($('#ink-btn')) await click('#ink-btn');
            await wait(250);
        },
        async tallnarrow() { await viewer.narrowdraw(); },
        async middle() { await viewer.narrowinks(); },
        async lowwidths() { await viewer.widths(); },
        async low() { await viewer.narrowmenu(); }
    };

    const openOnly = async (name) => {
        for (const card of document.querySelectorAll('#settings-panel [data-section]')) {
            const head = card.querySelector('.card-head');
            if (!head) continue;
            if ((head.getAttribute('aria-expanded') === 'true') !== (card.dataset.section === name)) await click(head);
        }
        const card = $(`#settings-panel [data-section="${name}"]`);
        await wait(320);
        if (card) card.scrollIntoView({ block: 'start' });
        await wait(60);
    };
    const main = {
        async ready() { await until(() => $('#history-list').children.length > 0); await wait(80); },
        async list() { await main.ready(); },
        async favorites() { await main.ready(); await click('[data-tab="favorites"]'); await wait(120); },
        async search() { await main.ready(); type($('#search-input'), 'orn'); await wait(250); },
        async noresult() { await main.ready(); type($('#search-input'), 'zzz'); await wait(250); },
        async empty() { await main.ready(); },
        async gallery() { await main.ready(); await click('#gallery-btn'); await wait(300); },
        async 'gallery-empty'() { await main.gallery(); },
        async videos() { await main.ready(); await click('#videos-btn'); await wait(300); },
        async 'gallery-single'() { await main.gallery(); await click('#gallery-layout-1'); await wait(120); },
        async 'videos-single'() { await main.videos(); await click('#videos-layout-1'); await wait(120); },
        async 'videos-empty'() { await main.videos(); },
        async settings() { await main.ready(); await click('#settings-btn'); await openOnly(''); $('#settings-panel').scrollTop = 0; },
        async color() { await main.section('widget'); await click('#widget-color-btn'); await wait(200); },
        async section(name) { await main.ready(); await click('#settings-btn'); await openOnly(name); },
        async confirm() {
            await main.section('about');
            await click('#clear-history-btn');
            await wait(250);
        },
        async note() {
            await main.favorites();
            await click('#history-list [data-act="note"]');
            await wait(250);
        },
        async noteedit() {
            await main.note();
            const edit = $('#edit-note-btn');
            if (edit && edit.offsetParent) await click(edit);
            await wait(120);
        }
    };
    for (const name of ['appearance', 'clipboard', 'shortcuts', 'widget', 'video', 'general', 'about']) {
        main['set-' + name] = () => main.section(name);
    }
    main['set-color'] = main.color;

    const quickpaste = {
        async full() {
            emit('onQuickPasteShow', { count: 20 });
            kit.freeze();
            await wait(120);
        }
    };
    quickpaste.empty = quickpaste.full;

    const rows = () => document.querySelectorAll('#history-items .history-item');
    const widget = {
        async closed({ side = 'right', up = false, transparent = false } = {}) {
            emit('onWidgetConfig', { color: kit.color || '#8957e5', opacity: 100, transparent });
            emit('onWidgetLayout', { side, up, relayout: false, h: H() });
            await wait(60);
            document.body.classList.remove('layout-pending');
        },
        async transparent() { await widget.closed({ transparent: true }); },
        async colors() { await widget.closed(); },
        async open(options) {
            await widget.closed(options);
            await click('#widget-main');
            await wait(600);
        },
        async tip() {
            await widget.open();
            await hover('#btn-screenshot', 500);
        },
        async panel(options) {
            await widget.open(options);
            await click('#btn-snippet');
            await wait(450);
        },
        async empty() { await widget.panel(); },
        async favorites() { await widget.panel(); await click('#tab-favorites'); await wait(60); },
        async actions() {
            await widget.panel();
            mark(rows()[2].querySelector('.action-btn'));
        },
        async undo() {
            await widget.panel();
            await click(rows()[1].querySelector('.del'));
            await wait(60);
        },
        async left() { await widget.panel({ side: 'left' }); }
    };

    // Metinler uygulamanınkiler; İngilizcesini sayfa kendi sözlüğünden buluyor.
    const say = (kind, text) => async () => {
        emit('onShowToast', text, kind);
        await wait(420);
        kit.freeze();
        $('#progress').style.transition = 'none';
        $('#progress').style.width = '62%';
    };
    const toast = {
        success: say('success', 'Metin Kopyalandı.'),
        info: say('info', 'Video hazırlanıyor… Bitince Videolar bölümüne eklenecek.'),
        warning: say('warning', 'İşlem devam ediyor...'),
        error: say('error', 'Otomatik yapıştırma için Erişilebilirlik izni gerekli. Öğe panoya kopyalandı — Cmd+V ile yapıştırabilirsiniz.'),
        async video() {
            const v = window.KitData.videos[0];
            emit('onShowToast', 'Video kaydedildi', 'success', { id: v.id, file: v.file, thumb: kit.thumbOf('light', 960, 540), duration: v.duration, bytes: v.bytes });
            await wait(420);
            kit.freeze();
            $('#progress').style.transition = 'none';
            $('#progress').style.width = '62%';
        }
    };

    const info = () => ({
        currentVersion: '3.3.0', version: '3.4.0', changelog: window.KitData.changelog.slice(0, 2), releaseNotes: window.KitData.changelog[0].notes
    });
    const update = {
        async available() { emit('onUpdateInfo', info()); await wait(150); },
        async downloading() {
            await update.available();
            emit('onDownloadProgress', { percent: 63.4, transferred: 15.6e6, total: 24.6e6, bytesPerSecond: 5.2e6 });
            await wait(300);
            kit.freeze();
        },
        async ready() {
            await update.downloading();
            kit.thaw();
            emit('onUpdateDownloaded');
            await wait(120);
            kit.freeze();
        },
        async error() {
            await update.available();
            emit('onUpdateError', 'error sending request for url (https://github.com/NYAYAN/CopyBoard/releases/download/tauri-v3.4.0/CopyBoard_3.4.0_x64-setup.exe): operation timed out');
            await wait(150);
        }
    };

    const notes = {
        async notes() {
            emit('onReleaseNotesInfo', { currentVersion: '3.3.1', version: '3.4.0', changelog: window.KitData.changelog, releaseNotes: '' });
            await wait(150);
        }
    };
    notes['notes-small'] = notes.notes;

    const DRIVERS = { snipper, color: snipper, recorder, scroller, ocr, viewer, main, quickpaste, widget, toast, update, notes };

    function focusRect(selectors) {
        const list = selectors ? [...document.querySelectorAll(selectors)] : [];
        const rects = list.map((el) => el.getBoundingClientRect()).filter((r) => r.width > 0 && r.height > 0);
        if (!rects.length) return { x: 0, y: 0, w: W(), h: H() };
        const x = Math.min(...rects.map((r) => r.left)), y = Math.min(...rects.map((r) => r.top));
        return { x, y, w: Math.max(...rects.map((r) => r.right)) - x, h: Math.max(...rects.map((r) => r.bottom)) - y };
    }

    async function run() {
        const root = document.documentElement;
        try {
            drawCursor();
            await (document.fonts ? document.fonts.ready : null);
            const go = (DRIVERS[kit.section] || {})[kit.state];
            if (!go) throw new Error(`durum yok: ${kit.section}/${kit.state}`);
            standIn();
            await go();
            // Resim ve ölçüm, yarıda kalmış bir geçişe denk gelmesin.
            const moving = document.getAnimations().filter((a) => a.effect && a.effect.getComputedTiming().endTime !== Infinity);
            await Promise.race([wait(700), Promise.allSettled(moving.map((a) => a.finished))]);
            tagLoupe();
            root.dataset.kit = 'ready';
        } catch (e) {
            root.dataset.kit = 'failed';
            root.dataset.kitError = String((e && e.stack) || e);
            console.error('[önizleme]', e);
        }
        const section = window.KitScenes.sections.find((s) => s.id === kit.section);
        const scene = section && section.scenes.find((s) => s.id === kit.state);
        kit.focus = () => focusRect(kit.focusOn || (scene && scene.focus));
        kit.tell({ type: 'ready', failed: root.dataset.kitError || '', focus: kit.focus() });
    }

    // Sayfanın kendi betikleri dinleyicilerini kurduktan sonra.
    window.addEventListener('load', () => kit.native.setTimeout(run, 30));
})();
