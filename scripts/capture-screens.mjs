// README'deki görselleri yeniden üretir:  npm run screenshots
//
// Uygulamanın gerçek sayfalarını, tasarım önizlemesinin örnek verisiyle (docs/redesign/kit)
// görünmeyen Edge'de açar ve docs/screenshots/ klasörüne yazar. Kimsenin panosu, görüntüleri
// ya da ayarları okunmaz. Ekranın piksel yoğunluğundan bağımsız: kareler hep iki kat.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { serve } from '../docs/redesign/serve.mjs';
import { launch } from '../docs/redesign/kit/edge.mjs';
import '../docs/redesign/kit/scenes.js';

const OUT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'docs', 'screenshots');
const DARK = 'radial-gradient(120% 120% at 30% 0%, #2a2a33 0%, #14141a 60%, #0d0d11 100%)';
const LIGHT = 'radial-gradient(120% 120% at 30% 0%, #ffffff 0%, #eceaf3 60%, #ddd9e8 100%)';

// Dosya adı, önizlemedeki sahne (docs/redesign/kit/scenes.js) ve varsa farkı.
// `around`: kare yalnız bu öğelerin çevresi · `at`: fare burada (yoksa sahnenin koyduğu yerde).
const SCREENS = [
    ['01-pano-gecmisi', 'main/list'],
    ['02-favoriler', 'main/favorites'],
    ['03-not', 'main/note'],
    ['04-ekran-goruntuleri-galerisi', 'main/gallery'],
    ['05-ayarlar', 'main/settings'],
    ['06-kisayol-ayarlari', 'main/set-shortcuts'],
    ['07-acik-tema', 'main/list', { theme: 'light' }],
    ['08-ekran-alintisi', 'snipper/draw'],
    ['09-ocr', 'ocr/dragging'],
    ['10-renk-secici', 'color/color', { at: [382, 400] }], // turuncu çubuk: boş beyazda aracın ne yaptığı anlaşılmıyor
    ['11-video-kaydi', 'recorder/ready'],
    ['12-kaydirmali-yakalama', 'scroller/selected'],
    ['13-goruntuleyici', 'viewer/draw'],
    ['14-yuzen-arac', 'widget/open', { around: '#widget-main, #widget-menu .menu-item' }],
    ['15-yuzen-arac-pano', 'widget/panel'],
    ['16-hizli-yapistir', 'quickpaste/full'],
    ['17-guncelleme', 'update/available'],
    ['18-bildirim', 'toast/success']
];

const server = await serve(0);
const origin = `http://127.0.0.1:${server.address().port}`;
const profile = mkdtempSync(path.join(tmpdir(), 'copyboard-screens-'));
const edge = await launch({ profile, scale: 2, size: [1400, 1000] });
const failures = [];

async function shoot(page, [name, scene, { theme = 'dark', around, at } = {}]) {
    const [section, state] = scene.split('/');
    await page.goto(`${origin}/stage.html?${new URLSearchParams({ section, state, theme, lang: 'tr', bg: 'light', scale: 2, version: 'after' })}`);
    if (at) {
        await page.mouse('mouseMoved', ...at);
        await page.evaluate(`Object.assign(window.stage.frame.contentDocument.querySelector('.kit-point').style, { left: '${at[0]}px', top: '${at[1]}px', display: 'block' })`);
    }
    // Pencereler nötr bir zeminde, yakalama ekranları önizlemenin sahte masaüstünde.
    const clip = await page.evaluate(`(async () => {
        if (window.info.failed) throw new Error(window.info.failed);
        const { frame, layer } = window.stage, box = frame.getBoundingClientRect(), pad = box.left;
        if (pad) layer.style.background = ${JSON.stringify(theme === 'light' ? LIGHT : DARK)};
        let r = { x: 0, y: 0, width: box.width + pad * 2, height: box.height + pad * 2 };
        layer.style.height = r.height + 'px';
        const parts = ${JSON.stringify(around || '')} && [...frame.contentDocument.querySelectorAll(${JSON.stringify(around || '')})].map((e) => e.getBoundingClientRect());
        if (parts) {
            const x = pad + Math.min(...parts.map((p) => p.left)) - 24, y = pad + Math.min(...parts.map((p) => p.top)) - 24;
            r = { x, y, width: pad + Math.max(...parts.map((p) => p.right)) + 24 - x, height: pad + Math.max(...parts.map((p) => p.bottom)) + 24 - y };
        }
        await document.fonts.ready;
        await new Promise((go) => requestAnimationFrame(() => requestAnimationFrame(go)));
        return r;
    })()`);
    writeFileSync(path.join(OUT, name + '.png'), await page.shot(clip));
    console.log(`  ${name}.png  ${Math.round(clip.width * 2)}×${Math.round(clip.height * 2)}`);
}

try {
    const queue = [...SCREENS];
    await Promise.all([1, 2, 3].map(async () => {
        const page = await edge.page();
        for (let job; (job = queue.shift());) {
            await shoot(page, job).catch((e) => failures.push(`${job[0]}: ${e.message.split('\n')[0]}`));
        }
    }));
} finally {
    await edge.close();
    server.close();
    try { rmSync(profile, { recursive: true, force: true }); } catch { /* Edge bir süre tutabiliyor; geçici klasörde */ }
}
if (failures.length) {
    console.error(`\nÇekilemeyen (${failures.length}), eski hâli duruyor:\n  ${failures.join('\n  ')}`);
    process.exitCode = 1;
}
