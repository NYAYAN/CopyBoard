// Bir sahneyi ekrana koyar: arkada sahte masaüstü, üstünde sayfanın kendisi (iframe).
// Galeri (index.html) ve tek sahnelik sayfa (stage.html) aynı kodu kullanıyor.
(function (root) {
    'use strict';

    const PAD = 28; // pencerelerin çevresinde görünen masaüstü payı

    // Aynı zemin çok karede geçiyor: bir kez çizilip adresi saklanıyor.
    const desks = new Map();
    function desk(kind, w, h, scale, lang) {
        const key = [kind, w, h, scale, lang].join();
        if (!desks.has(key)) {
            desks.set(key, new Promise((resolve) => {
                root.KitPaint.paint(kind, w, h, scale, lang).toBlob((b) => resolve(URL.createObjectURL(b)), 'image/png');
            }));
        }
        return desks.get(key);
    }

    function urlOf(page, p) {
        const q = new URLSearchParams();
        for (const name of ['section', 'state', 'theme', 'lang', 'bg', 'scale', 'opt', 'color', 'focus', 'quiet']) if (p[name]) q.set(name, p[name]);
        return `/${p.version}/${page}?${q}`;
    }

    // `zoom`: gerçek ekran ölçeği yerine geçen büyütme. Ölçek %150 iken sayfa 1,5 kat sıkışık
    // bir alana diziliyor ve 1,5 kat büyük gösteriliyor; ekrandaki piksel boyu gerçeğiyle aynı.
    function mount(host, section, scene, p, { zoom = 1 } = {}) {
        const [w, h] = root.KitScenes.viewOf(section, scene, p.scale);
        const screen = root.KitScenes.isScreen(section, scene);
        const pad = screen ? 0 : PAD;
        const full = { w: w + pad * 2, h: h + pad * 2 };

        const layer = document.createElement('div');
        layer.className = 'desk';
        Object.assign(layer.style, {
            position: 'absolute', left: 0, top: 0, width: full.w + 'px', height: full.h + 'px',
            transformOrigin: '0 0', transform: `scale(${zoom})`, backgroundSize: '100% 100%'
        });
        desk(p.bg, full.w, full.h, screen ? p.scale : 1, p.lang).then((url) => { layer.style.backgroundImage = `url(${url})`; });

        const frame = document.createElement('iframe');
        frame.title = `${section.title}: ${scene.title}`;
        // Çerçevenin renk düzeni sayfanınkiyle aynı olmazsa saydam pencere opak çiziliyor.
        Object.assign(frame.style, {
            position: 'absolute', left: pad + 'px', top: pad + 'px', width: w + 'px', height: h + 'px',
            border: 0, colorScheme: p.theme, background: 'transparent'
        });
        if (!screen && !section.glass) Object.assign(frame.style, { boxShadow: '0 12px 40px rgba(0,0,0,.35)', borderRadius: '8px' });
        const src = urlOf(section.page, { ...p, section: section.id, state: scene.id });
        frame.src = src;
        layer.append(frame);
        host.append(layer);

        const listeners = [];
        const ready = new Promise((resolve) => listeners.push(resolve));
        const receive = (e) => {
            if (e.source !== frame.contentWindow || !e.data || !e.data.kit) return;
            if (e.data.type === 'ready') {
                const f = e.data.focus;
                const info = { failed: e.data.failed, focus: { x: f.x + pad, y: f.y + pad, w: f.w, h: f.h }, full };
                listeners.forEach((run) => run(info));
            } else if (e.data.type === 'resize' && !screen) {
                frame.style.height = e.data.height + 'px';
            } else if (handle.onmessage) handle.onmessage(e.data);
        };
        root.addEventListener('message', receive);

        const handle = {
            frame, layer, full, ready, onmessage: null,
            zoom: (z) => { layer.style.transform = `scale(${z})`; },
            place: (x, y) => { layer.style.left = x + 'px'; layer.style.top = y + 'px'; },
            reload: () => { frame.src = src; },
            onready: (run) => listeners.push(run),
            dispose: () => {
                root.removeEventListener('message', receive);
                frame.src = 'about:blank';
                layer.remove();
            }
        };
        return handle;
    }

    root.KitFrame = { mount, PAD };
})(window);
