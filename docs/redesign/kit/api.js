// Sahte `window.api`: sayfalar uygulamadaymış gibi çalışsın diye. Gerçeği
// src/renderer/shared/api-tauri.js; sunucu onun yerine bu dosyaları veriyor.
//
// Pano, dosya, pencere, güncelleme... hiçbiri yok: çağrılar yalnız galeriye haber veriliyor.
(function () {
    'use strict';

    const q = new URLSearchParams(location.search);
    const kit = {
        section: q.get('section') || '',
        state: q.get('state') || '',
        theme: q.get('theme') === 'light' ? 'light' : 'dark',
        lang: q.get('lang') === 'en' ? 'en' : 'tr',
        bg: q.get('bg') || 'light',
        scale: parseFloat(q.get('scale')) || 1,
        color: q.get('color') || '',
        opt: q.get('opt') || '',
        focusOn: q.get('focus') || '',
        version: window.__KIT_VERSION
    };
    window.Kit = kit;

    // ── Seçenekler: yalnız yeni sürümde. Sayfanın betiklerinden önce, çünkü tuvale çizilen
    // renkler (büyüteç, kırpma çerçevesi) bir kez, açılışta okunuyor ─────────────────────
    if (kit.version === 'after' && kit.opt) {
        for (const pair of kit.opt.split(',')) {
            const [name, value] = pair.split(':');
            document.documentElement.setAttribute('data-opt-' + name, value);
        }
        const sheet = new CSSStyleSheet();
        sheet.replaceSync(window.__KIT_OPTIONS);
        document.adoptedStyleSheets = [sheet];
    }

    // ── Kareler aynı kökten geliyor: birinde seçilen kalem, düzen ötekine geçmesin ───────
    const kept = new Map();
    Object.assign(Storage.prototype, {
        getItem: (name) => (kept.has(name) ? kept.get(name) : null),
        setItem: (name, value) => { kept.set(name, String(value)); },
        removeItem: (name) => { kept.delete(name); }
    });

    // ── Galeride yan yana duran sayfalar birbirinin odağını çalmasın, galeriyi kaydırmasın ─
    if (parent !== window) {
        const quiet = q.get('quiet') === '1';
        const focus = HTMLElement.prototype.focus;
        HTMLElement.prototype.focus = function (options) { if (!quiet) focus.call(this, { ...options, preventScroll: true }); };
        Element.prototype.scrollIntoView = function (options) {
            let box = this.parentElement;
            while (box && !(box.scrollHeight > box.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(box).overflowY))) box = box.parentElement;
            if (!box) return;
            const a = this.getBoundingClientRect(), b = box.getBoundingClientRect();
            if ((options && options.block === 'start') || a.top < b.top) box.scrollTop += a.top - b.top;
            else if (a.bottom > b.bottom) box.scrollTop += a.bottom - b.bottom;
        };
    }

    // ── Durdurulabilen saat: bir durumun resmi, sayfa kendi kendine ilerlemeden kalsın ─
    const native = {
        setTimeout: window.setTimeout.bind(window),
        setInterval: window.setInterval.bind(window)
    };
    kit.native = native;
    let frozen = false;
    const held = [];
    window.setTimeout = (fn, ms, ...args) => native.setTimeout(() => {
        if (frozen) held.push(() => fn(...args));
        else fn(...args);
    }, ms);
    window.setInterval = (fn, ms, ...args) => native.setInterval(() => { if (!frozen) fn(...args); }, ms);
    kit.freeze = () => { frozen = true; };
    kit.thaw = () => {
        if (!frozen) return;
        frozen = false;
        held.splice(0).forEach((run) => native.setTimeout(run, 400));
    };
    // Kullanıcı sayfaya gerçekten dokunduğu anda saat yeniden işler.
    window.addEventListener('pointerdown', (e) => { if (e.isTrusted) kit.thaw(); }, true);

    // ── Olaylar ────────────────────────────────────────────────────────────────
    const hub = new Map();
    const on = (name) => (cb) => {
        if (!hub.has(name)) hub.set(name, []);
        hub.get(name).push(cb);
        return () => {};
    };
    kit.emit = (name, ...args) => (hub.get(name) || []).slice().forEach((cb) => cb(...args));
    kit.has = (name) => hub.has(name);

    const tell = (message) => { if (parent !== window) parent.postMessage({ kit: true, ...message }, '*'); };
    kit.tell = tell;
    const note = (name) => (...args) => {
        tell({ type: 'call', name, args: args.map((a) => (typeof a === 'string' && a.length < 200 ? a : null)) });
    };

    const D = window.KitData;
    const empty = /empty/.test(kit.state);
    kit.waiters = [];

    // ── Görüntüleyici ──────────────────────────────────────────────────────────
    const images = new Map();
    const canvasOf = (shot) => window.KitPaint.paint(shot.kind, shot.w, shot.h, 1, kit.lang);
    function shrink(source, w, h) {
        const c = document.createElement('canvas');
        c.width = w;
        c.height = h;
        const k = Math.max(w / source.width, h / source.height);
        const ctx = c.getContext('2d');
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(source, (w - source.width * k) / 2, 0, source.width * k, source.height * k);
        return c.toDataURL('image/jpeg', 0.85);
    }
    const fullOf = (id) => {
        if (!images.has(id)) images.set(id, canvasOf(D.shots.find((s) => s.id === id)).toDataURL('image/jpeg', 0.92));
        return images.get(id);
    };
    const thumbs = new Map();
    const thumbOf = (kind, w, h, key = kind) => {
        if (!kind) return '';
        if (!thumbs.has(key)) thumbs.set(key, shrink(window.KitPaint.paint(kind, w, h, 1, kit.lang), 360, Math.round((360 * h) / w)));
        return thumbs.get(key);
    };
    kit.showShot = (id) => {
        const at = D.shots.findIndex((s) => s.id === id);
        const s = D.shots[at];
        kit.current = id;
        kit.emit('onViewerImage', {
            id, dataUrl: fullOf(id), w: s.w, h: s.h, size: s.size, timestamp: s.timestamp, pos: at + 1, total: D.shots.length
        });
    };
    kit.strip = () => D.shots.map((s) => ({ id: s.id, thumb: thumbOf(s.kind, s.w, s.h, s.id) }));

    // ── Kaydırmalı yakalama: altındaki sahte uzun sayfa ────────────────────────
    const page = { strip: null, rect: null, feed: null, y: 0, layer: null };
    kit.page = page;
    page.show = (y) => {
        const ctx = page.strip.canvas.getContext('2d');
        page.y = Math.max(0, Math.min(Math.round(y), page.strip.height - page.rect.h));
        const frame = ctx.getImageData(0, page.y, page.rect.w, page.rect.h);
        if (page.layer) page.layer.getContext('2d').putImageData(frame, 0, 0);
        if (page.feed) page.feed(frame);
    };
    function openPage(rect) {
        page.rect = { ...rect, w: Math.round(rect.w), h: Math.round(rect.h) };
        page.strip = window.KitPaint.longPage(rect.w / kit.scale, kit.scale, kit.lang);
        const layer = document.createElement('canvas');
        layer.width = page.rect.w;
        layer.height = page.rect.h;
        layer.style.cssText = `position:fixed;z-index:-1;left:${rect.x / kit.scale}px;top:${rect.y / kit.scale}px;`
            + `width:${rect.w / kit.scale}px;height:${rect.h / kit.scale}px`;
        document.body.prepend(layer);
        page.layer = layer;
    }

    // Yakalama penceresi "kapanınca" önizlemede sahne baştan kurulsun.
    const again = (name) => () => {
        note(name)();
        tell({ type: 'again' });
    };

    // Liste düzenlenince uygulama yeni listeyi yayınlıyor; burada da öyle, silme ve geri alma
    // önizlemede gerçekten işlesin.
    const lists = { history: empty ? [] : D.history.slice(), favorites: empty ? [] : D.favorites.slice() };
    const publish = () => kit.emit('onUpdateHistory', { history: lists.history.slice(), favorites: lists.favorites.slice() });
    const drop = (name) => (id) => { lists[name] = lists[name].filter((item) => item.id !== id); publish(); };

    const target = {
        platform: 'win32',
        theme: { mode: kit.theme, resolved: kit.theme },
        i18n: { lang: kit.lang, dict: kit.lang === 'en' ? window.__KIT_DICT : {} },
        sendDebugLog: () => {},

        getHistory: async () => ({ history: lists.history.slice(), favorites: lists.favorites.slice() }),
        setPrintScreen: async (action) => action,
        deleteHistoryItem: drop('history'),
        removeFromFavorites: drop('favorites'),
        addToFavorites: (item) => { lists.favorites.unshift({ ...item, id: 'yeni-' + lists.favorites.length }); publish(); },
        restoreHistoryItem: (item, above, below) => {
            const at = lists.history.findIndex((x) => x.id === below), over = lists.history.findIndex((x) => x.id === above);
            lists.history.splice(at >= 0 ? at : over + 1, 0, item);
            publish();
        },
        getSettings: async () => ({ ...D.settings, ...window.__KIT_SETTINGS }),
        listAudioInputs: async () => D.microphones,
        getScreenshots: async () => (empty ? [] : D.shots.map((s) => ({ id: s.id, timestamp: s.timestamp, w: s.w, h: s.h, thumb: thumbOf(s.kind, s.w, s.h, s.id) }))),
        getVideos: async () => (empty ? [] : D.videos.map((v) => ({ ...v, thumb: thumbOf(v.kind, 960, 540, 'v' + v.kind) }))),
        copyScreenshot: (id) => { note('copyScreenshot')(id); kit.emit('onScreenshotCopied', id); },

        notifyReady: () => kit.waiters.splice(0).forEach((run) => run()),
        closeSnipper: again('closeSnipper'),
        sendCopyImage: again('sendCopyImage'),
        sendSaveImage: again('sendSaveImage'),
        sendCopyColor: again('sendCopyColor'),
        sendOCR: again('sendOCR'),
        sendCopyBuffer: again('sendCopyBuffer'),
        sendSaveBuffer: () => { note('sendSaveBuffer')(); native.setTimeout(() => kit.emit('onSaveDialogOpen'), 700); },
        getAudioSettings: async () => (/^(bar|recording|recbar|micdrop)$/.test(kit.state) ? { mic: true, system: true } : { mic: false, system: true }),
        recordStart: async () => ({ micDropped: kit.state === 'micdrop' ? 'failed' : null }),
        recordStop: () => { note('recordStop')(); if (kit.state !== 'preparing') native.setTimeout(() => tell({ type: 'again' }), 1600); },

        scrollBegin: async (rect, onFrame) => {
            openPage(rect);
            page.feed = onFrame;
            page.show(kit.state === 'upward' ? Infinity : 0);
            return true;
        },
        scrollEnd: () => { page.feed = null; },
        autoScrollBegin: async () => /^(capture|upward|live|selected)$/.test(kit.state),
        autoScrollStep: async (rect, notches) => {
            native.setTimeout(() => page.show(page.y - notches * 42 * kit.scale), 45);
            return true;
        },
        autoScrollEnd: () => {},

        viewerSelect: (id) => kit.showShot(id),
        viewerNav: (dir) => {
            const at = D.shots.findIndex((s) => s.id === kit.current) + (dir === 'prev' ? -1 : 1);
            if (D.shots[at]) kit.showShot(D.shots[at].id);
        },
        viewerCompareImages: async (ids) => ids.map((id) => {
            const s = D.shots.find((x) => x.id === id);
            return { id, dataUrl: fullOf(id), w: s.w, h: s.h, timestamp: s.timestamp };
        }),
        // Uygulamadaki gibi: düzenlenen resim galeriye kendi kaydı olarak giriyor, ekrana o geliyor.
        viewerCopyAnnotated: async (dataUrl) => {
            note('viewerCopyAnnotated')();
            const image = new Image();
            await new Promise((done) => { image.onload = done; image.src = dataUrl; });
            const id = 'copy' + D.shots.length;
            images.set(id, dataUrl);
            thumbs.set(id, shrink(image, 360, Math.round((360 * image.height) / image.width)));
            D.shots.unshift({ id, kind: id, w: image.width, h: image.height, size: Math.round(dataUrl.length * 0.75), timestamp: Date.now() });
            kit.emit('onViewerList', kit.strip());
            kit.showShot(id);
        },
        deleteScreenshot: (id) => {
            note('deleteScreenshot')();
            const at = D.shots.findIndex((s) => s.id === id);
            if (kit.section !== 'viewer' || at < 0 || D.shots.length < 2) return;
            D.shots.splice(at, 1);
            kit.emit('onViewerList', kit.strip());
            kit.showShot((D.shots[at] || D.shots[at - 1]).id);
        },
        viewerToggleMaximize: note('viewerToggleMaximize'),
        viewerClose: again('viewerClose'),

        toastResize: (height) => tell({ type: 'resize', height }),
        toastFinished: again('toastFinished'),
        quickPastePick: again('quickPastePick'),
        quickPasteDismiss: again('quickPasteDismiss'),
        widgetAction: (action) => {
            if (!/^(expand|collapse|drag|relayout)/.test(action)) note('widget:' + action)();
        },
        downloadUpdate: () => {
            note('downloadUpdate')();
            const total = 24.6e6;
            let done = 0;
            const timer = native.setInterval(() => {
                done = Math.min(total, done + 1.4e6);
                kit.emit('onDownloadProgress', { percent: (done / total) * 100, transferred: done, total, bytesPerSecond: 5.2e6 });
                if (done >= total) {
                    clearInterval(timer);
                    kit.emit('onUpdateDownloaded');
                }
            }, 160);
        },
        installUpdate: again('installUpdate'),
        closeWindow: again('closeWindow')
    };
    kit.thumbOf = thumbOf;

    // Bilinmeyen `on…` bir olay kaydı, gerisi sessiz bir çağrı.
    window.api = new Proxy(target, {
        get: (o, name) => (name in o || typeof name !== 'string' ? o[name] : (o[name] = /^on[A-Z]/.test(name) ? on(name) : note(name)))
    });
})();
