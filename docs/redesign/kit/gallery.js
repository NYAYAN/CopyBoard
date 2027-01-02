// Önizleme sayfası: bütün sahneler yan yana, üstteki düğmelerle hepsi birden değişiyor.
// Kareler canlı sayfa olduğu için yalnız ekrana yakın olanlar açık tutuluyor.
(function () {
    'use strict';

    const { sections, options, viewOf, isScreen } = window.KitScenes;
    const { mount, PAD } = window.KitFrame;
    const $ = (id) => document.getElementById(id);
    const el = (tag, props, ...children) => {
        const node = Object.assign(document.createElement(tag), props);
        node.append(...children);
        return node;
    };

    if (location.protocol === 'file:') {
        document.body.classList.add('is-offline');
        $('offline').hidden = false;
        return;
    }

    const VIEW = { id: 'view', title: 'Göster', values: [['both', 'Yan yana'], ['before', 'Önce'], ['after', 'Sonra']] };
    const SWITCHES = [
        VIEW,
        { id: 'theme', title: 'Tema', values: [['dark', 'Koyu'], ['light', 'Açık']] },
        { id: 'bg', title: 'Arkadaki görüntü', values: [['light', 'Açık'], ['dark', 'Koyu'], ['photo', 'Fotoğraf'], ['white', 'Beyaz'], ['black', 'Siyah']] },
        { id: 'lang', title: 'Dil', values: [['tr', 'Türkçe'], ['en', 'English']] },
        { id: 'scale', title: 'Ölçek', values: [['1', '%100'], ['1.5', '%150'], ['2', '%200']] },
        { id: 'area', title: 'Yakalama ekranları', values: [['close', 'Yakından'], ['whole', 'Bütün ekran']] }
    ];

    // ── Durum: adreste duruyor, sayfa yenilenince kalıyor ──────────────────────
    const state = { view: innerWidth >= 1000 ? 'both' : 'after', theme: 'dark', bg: 'light', lang: 'tr', scale: '1', area: 'close' };
    for (const o of options) state[o.id] = o.values.find((v) => v.pick).id;
    const allowed = Object.fromEntries([...SWITCHES.map((s) => [s.id, s.values.map(([v]) => v)]), ...options.map((o) => [o.id, o.values.map((v) => v.id)])]);
    const initial = { ...state };
    for (const [name, value] of new URLSearchParams(location.search)) if (allowed[name] && allowed[name].includes(value)) state[name] = value;
    function keepAddress() {
        const q = new URLSearchParams(Object.entries(state).filter(([name, value]) => value !== initial[name]));
        history.replaceState(null, '', (q.size ? '?' + q : location.pathname) + location.hash);
    }

    // Sayfaya gönderilen seçenekler; kararı verilmiş olanların önerileni gönderilmiyor, o zaten kodda.
    const optOf = (chosen) => options.filter((o) => !o.values.find((v) => v.id === chosen[o.id]).pick).map((o) => `${o.id}:${chosen[o.id]}`).join();

    function radios({ id, title, values }, current, change, group = id) {
        const box = el('div');
        for (const [value, label] of values) {
            const input = el('input', { type: 'radio', name: group, value, checked: value === current });
            input.addEventListener('change', () => change(value));
            box.append(el('label', {}, input, label));
        }
        return el('fieldset', { className: 'switch' }, el('legend', { textContent: title }), box);
    }

    // ── Kareler ────────────────────────────────────────────────────────────────
    let shots = [];
    const params = (version, extra) => ({
        version, theme: state.theme, lang: state.lang, bg: state.bg, scale: Number(state.scale), opt: optOf(state), ...extra
    });

    function sizeOf(section, scene, custom = {}) {
        const [w, h] = viewOf(section, scene, Number(state.scale));
        if (!isScreen(section, scene)) return { full: [w + PAD * 2, h + PAD * 2], size: [w + PAD * 2, h + PAD * 2] };
        const crop = custom.crop || scene.crop;
        const whole = custom.whole || (!custom.crop && (scene.whole || state.area === 'whole'));
        return { full: [w, h], size: whole ? [w, h] : [Math.min(w, crop[0]), Math.min(h, crop[1])] };
    }

    // `room`: karenin sığacağı en.
    function makeShot(section, scene, version, room, { custom, extra, open } = {}) {
        const { full, size } = sizeOf(section, scene, custom);
        const zoom = Math.min(Number(state.scale), room / size[0]);
        const host = el(open ? 'button' : 'div', { className: 'shot' });
        if (open) {
            host.type = 'button';
            host.setAttribute('aria-label', `${scene.title}: büyüt ve dene`);
            host.addEventListener('click', open);
        }
        host.style.width = size[0] * zoom + 'px';
        host.style.height = size[1] * zoom + 'px';
        const shot = { host, section, scene, full, size, zoom, at: (custom && custom.at) || [0.5, 0.5], params: params(version, extra), handle: null, near: false };
        host.shot = shot;
        shots.push(shot);
        return host;
    }

    function place(shot, { focus }) {
        const [w, h] = shot.size, [fw, fh] = shot.full;
        const clamp = (v, max) => Math.max(0, Math.min(max, v));
        const x = clamp(focus.x + focus.w / 2 - w * shot.at[0], fw - w), y = clamp(focus.y + focus.h / 2 - h * shot.at[1], fh - h);
        shot.handle.place(-Math.round(x * shot.zoom), -Math.round(y * shot.zoom));
    }

    // Aynı anda en çok üç sayfa açılıyor; ekrana en yakın olan önce.
    let busy = 0;
    function pump() {
        while (busy < 3) {
            const middle = innerHeight / 2;
            const away = (s) => Math.abs(s.host.getBoundingClientRect().top + s.host.offsetHeight / 2 - middle);
            const next = shots.filter((s) => s.near && !s.handle).sort((a, b) => away(a) - away(b))[0];
            if (!next) return;
            busy++;
            load(next).finally(() => { busy--; pump(); });
        }
    }
    async function load(shot) {
        const handle = shot.handle = mount(shot.host, shot.section, shot.scene, { ...shot.params, quiet: 1 }, { zoom: shot.zoom });
        const info = await Promise.race([handle.ready, new Promise((r) => setTimeout(r, 15000)), new Promise((r) => { shot.stop = r; })]);
        if (shot.handle !== handle) return;
        if (info) place(shot, info);
        shot.host.classList.toggle('failed', !info || !!info.failed);
        shot.host.classList.add('ready');
    }
    function unload(shot) {
        if (!shot.handle) return;
        shot.handle.dispose();
        shot.handle = null;
        shot.host.classList.remove('ready', 'failed');
        if (shot.stop) shot.stop();
    }
    const watcher = new IntersectionObserver((entries) => {
        for (const e of entries) {
            const shot = e.target.shot;
            shot.near = e.isIntersecting;
            if (!shot.near) unload(shot);
        }
        pump();
    }, { rootMargin: '500px 0px' });

    // ── Sayfanın kurulması ─────────────────────────────────────────────────────
    function choiceCard(option, room) {
        const section = sections.find((s) => s.id === option.section), scene = section.scenes.find((s) => s.id === option.scene);
        const tiles = el('div', { className: 'tiles' });
        let columns = option.values.length;
        const width = () => Math.floor((room - 16 * (columns - 1)) / columns);
        while (columns > 1 && width() < option.narrow) columns--;
        // Küçültmektense dar kesiliyor: çizginin kalınlığı ancak gerçek boyda kıyaslanıyor.
        const crop = [Math.max(option.least, Math.min(option.crop[0], width() / Number(state.scale))), option.crop[1]];
        for (const value of option.values) {
            const input = el('input', { type: 'radio', name: 'choice-' + option.id, checked: state[option.id] === value.id });
            input.addEventListener('change', () => set(option.id, value.id));
            const title = el('span', {}, input, value.title);
            if (value.pick) title.append(el('em', { textContent: 'Seçtiğin' }));
            const label = el('label', { className: 'option' }, makeShot(section, scene, 'after', width(), {
                custom: { crop, whole: value.whole, at: option.at }, extra: { opt: optOf({ ...state, [option.id]: value.id }), focus: value.whole ? '' : option.focus }
            }), title, el('small', { textContent: value.note }));
            label.style.width = label.firstChild.style.width;
            tiles.append(label);
        }
        const play = el('button', { type: 'button', className: 'plain', textContent: 'Seçili olanı büyüt ve dene' });
        play.addEventListener('click', () => openStage(section, scene, 'after'));
        return el('div', { className: 'choice' }, el('h3', { textContent: option.title }), el('p', { textContent: option.about }), tiles, play);
    }

    function sceneTile(section, scene, room) {
        const versions = state.view === 'both' ? ['before', 'after'] : [state.view];
        const pair = el('div', { className: 'pair' });
        for (const version of versions) {
            const figure = el('figure');
            const open = (color) => () => openStage(section, scene, version, color);
            if (scene.each) {
                const strip = el('div', { className: 'strip' });
                const small = (viewOf(section, scene, 1)[0] + PAD * 2) * Number(state.scale);
                const columns = Math.max(3, Math.min(6, Math.floor((room / versions.length - 12) / (small + 4))));
                strip.style.gridTemplateColumns = `repeat(${columns}, auto)`;
                for (const color of scene.each) strip.append(makeShot(section, scene, version, (room / versions.length - 12) / columns - 4, { extra: { color }, open: open(color) }));
                figure.append(strip);
            } else figure.append(makeShot(section, scene, version, (room - 12 * (versions.length - 1)) / versions.length, { open: open() }));
            if (versions.length > 1) figure.append(el('figcaption', { textContent: version === 'before' ? 'Önce' : 'Sonra' }));
            pair.append(figure);
        }
        return el('article', { className: 'tile', id: `${section.id}-${scene.id}` }, el('h3', { textContent: scene.title }), pair);
    }

    function build() {
        watcher.disconnect();
        shots.forEach(unload);
        shots = [];
        const main = $('content');
        const style = getComputedStyle(main);
        const room = main.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
        const choices = (id, title, about, list) => el('section', { id }, el('h2', { textContent: title }), el('p', { textContent: about }),
            el('div', { className: 'choices' }, ...list.map((option) => choiceCard(option, room - 34))));
        main.replaceChildren(...sections.map((section) => {
            const tiles = el('div', { className: 'tiles' });
            for (const scene of section.scenes) tiles.append(sceneTile(section, scene, room));
            return el('section', { id: section.id }, el('h2', { textContent: section.title }), el('p', { textContent: section.about }), tiles);
        }), choices('secilenler', 'Karar verdiklerin', 'Seçtiklerin uygulamanın kodunda. Fikrini değiştirirsen öteki hâlleri buradan deneyebilirsin.', options));
        for (const shot of shots) watcher.observe(shot.host);
    }

    // Değişiklikten sonra bakılan yer yerinde kalsın: karelerin boyu değişince sayfa kayıyor.
    function set(name, value) {
        state[name] = value;
        keepAddress();
        const edge = $('content').getBoundingClientRect().left + 30;
        const seen = [...document.querySelectorAll('.tile, .choice')].find((n) => n.getBoundingClientRect().bottom > innerHeight * 0.35 && n.getBoundingClientRect().left < edge);
        const index = seen && [...document.querySelectorAll('.tile, .choice')].indexOf(seen);
        const top = seen && seen.getBoundingClientRect().top;
        build();
        if (seen) scrollBy(0, document.querySelectorAll('.tile, .choice')[index].getBoundingClientRect().top - top);
    }

    for (const s of SWITCHES) $('switches').append(radios(s, state[s.id], (value) => set(s.id, value)));
    for (const s of sections) $('nav').append(el('a', { href: '#' + s.id }, s.title, el('span', { textContent: s.scenes.length })));
    $('nav').append(el('a', { href: '#secilenler' }, 'Karar verdiklerin', el('span', { textContent: options.length })));
    $('nav').append(el('a', { href: '/NOTLAR.md', target: '_blank' }, 'Notlar'));

    // ── Büyük hâl: sayfa burada gerçekten kullanılabiliyor ─────────────────────
    const SAYS = {
        sendCopyImage: 'Kopyala: uygulamada resim panoya gider ve ekran kapanır.',
        sendSaveImage: 'Kaydet: uygulamada dosya penceresi açılır.',
        sendCopyColor: 'Renk kodu kopyalandı: uygulamada panoya gider.',
        sendCopyBuffer: 'Kopyala: uygulamada uzun resim panoya gider.',
        sendSaveBuffer: 'Kaydet: uygulamada dosya penceresi açılır.',
        sendOCR: 'Uygulamada yazı okunur ve panoya gider.',
        closeSnipper: 'Kapat: uygulamada yakalama ekranı kapanır.',
        copyScreenshot: 'Kopyala: uygulamada resim panoya gider.',
        viewerCopyAnnotated: 'Kopyala: düzenlenen resim uygulamada panoya gider, galeriye ayrı bir resim olarak girer.',
        viewerSaveImage: 'Kaydet: uygulamada dosya penceresi açılır.',
        viewerSetOnTop: 'Üstte tut: uygulamada pencere öbür pencerelerin önünde kalır.',
        showScreenshotFile: 'Klasörde Göster: uygulamada resmin klasörü açılır.',
        deleteScreenshot: 'Sil: uygulamada resim diskten silinir.',
        viewerClose: 'Kapat: uygulamada görüntüleyici kapanır.',
        recordStop: 'Durdur: uygulamada video hazırlanıp kaydedilir.',
        quickPastePick: 'Uygulamada bu kayıt yazdığın yere yapıştırılır.',
        installUpdate: 'Uygulamada yeni sürüm kurulur.'
    };
    const stage = $('stage');
    const flat = sections.flatMap((section) => section.scenes.map((scene) => ({ section, scene })));
    let shown = null;
    function openStage(section, scene, version, color = '') {
        shown = { section, scene, version, color };
        if (!stage.open) stage.showModal();
        drawStage();
    }
    function closeHandle() {
        if (shown && shown.handle) shown.handle.dispose();
        $('stage-body').replaceChildren();
    }
    function drawStage() {
        closeHandle();
        const { section, scene, version, color } = shown;
        $('stage-title').textContent = `${section.title}: ${scene.title}`;
        $('stage-version').replaceChildren(radios({ title: '', values: [['before', 'Önce'], ['after', 'Sonra']] }, version, (v) => { shown.version = v; drawStage(); }, 'stage-version'));
        $('stage-note').textContent = 'Bu kare canlı: içinde tıklayıp sürükleyebilirsin. Pano, dosya ve kayıt sahte.';
        const { full } = sizeOf(section, scene, { whole: true });
        const body = $('stage-body');
        const zoom = Math.min(Number(state.scale), (body.clientWidth - 24) / full[0], isScreen(section, scene) ? 9 : Math.max(1, (body.clientHeight - 24) / full[1]));
        const host = el('div');
        host.style.width = full[0] * zoom + 'px';
        host.style.height = full[1] * zoom + 'px';
        host.className = 'shot live';
        body.append(host);
        const handle = shown.handle = mount(host, section, scene, params(version, color ? { color } : {}), { zoom });
        handle.onready(() => host.classList.add('ready'));
        handle.onmessage = (m) => {
            if (m.type === 'call' && SAYS[m.name]) $('stage-note').textContent = SAYS[m.name];
            if (m.type === 'again') setTimeout(() => { if (shown && shown.handle === handle) { host.classList.remove('ready'); handle.reload(); } }, 500);
        };
    }
    function step(by) {
        const at = flat.findIndex((f) => f.scene === shown.scene && f.section === shown.section);
        const next = flat[(at + by + flat.length) % flat.length];
        openStage(next.section, next.scene, shown.version);
    }
    $('stage-again').addEventListener('click', drawStage);
    $('stage-prev').addEventListener('click', () => step(-1));
    $('stage-next').addEventListener('click', () => step(1));
    $('stage-close').addEventListener('click', () => stage.close());
    stage.addEventListener('click', (e) => { if (e.target === stage) stage.close(); });
    stage.addEventListener('close', () => { closeHandle(); shown = null; });

    // ── Açılış ─────────────────────────────────────────────────────────────────
    const top = document.querySelector('.top');
    const keepTop = () => document.documentElement.style.setProperty('--top', top.offsetHeight + 'px');
    new ResizeObserver(keepTop).observe(top);
    let width = innerWidth, later = 0;
    addEventListener('resize', () => {
        if (innerWidth === width) return;
        width = innerWidth;
        clearTimeout(later);
        later = setTimeout(build, 200);
    });
    build();
    // Gözlemci sonradan haber veriyor; adresteki bölüme gitmeden önce üst şeridin boyu bilinmeli.
    keepTop();
    if (location.hash) document.querySelector(location.hash)?.scrollIntoView();

    // Ölçüm betiği ve meraklısı için.
    window.gallery = {
        state, set,
        open: (section, scene, version = 'after') => {
            const s = sections.find((x) => x.id === section);
            openStage(s, s.scenes.find((x) => x.id === scene), version);
        },
        pending: () => shots.filter((s) => s.near && !s.host.classList.contains('ready')).length
            + document.querySelectorAll('#stage-body .shot:not(.ready)').length,
        failed: () => shots.filter((s) => s.host.classList.contains('failed')).length
    };
})();
