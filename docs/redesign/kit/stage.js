(function () {
    'use strict';
    const q = Object.fromEntries(new URLSearchParams(location.search));
    const p = { version: 'after', theme: 'dark', lang: 'tr', bg: 'light', ...q, scale: parseFloat(q.scale) || 1 };
    const section = KitScenes.sections.find((s) => s.id === p.section);
    const scene = section.scenes.find((s) => s.id === p.state);
    const handle = KitFrame.mount(document.body, section, scene, p);
    window.stage = handle;
    handle.ready.then((info) => {
        window.info = info;
        document.documentElement.dataset.stage = info.failed ? 'failed' : 'ready';
    });
})();
