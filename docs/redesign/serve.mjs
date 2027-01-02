// Tasarım önizlemesinin yerel sunucusu. Bağımlılığı ve derlemesi yok:
//
//   node docs/redesign/serve.mjs          → http://localhost:4178
//
// /after/…  çalışma kopyasındaki src/renderer (şimdiki dosyalar, diskten)
// /before/… tasarımdan önceki src/renderer (git'ten okunuyor, depoda ikinci kopya yok)
// /kit/…    bu klasördeki düzenek
//
// Tek fark: sayfaların istediği shared/api-tauri.js yerine sahte köprü veriliyor. Yalnız bu
// bilgisayardan açılabiliyor (127.0.0.1).
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..', '..');
// Tasarım çalışmasının başladığı commit (3.3.1).
export const BASE = process.env.REDESIGN_BASE || 'ab601f1';
// "Sonra"nın okunduğu klasör; birleştirme denemesi buraya başka bir kopya veriyor.
const AFTER = process.env.REDESIGN_AFTER ? path.resolve(process.env.REDESIGN_AFTER) : ROOT;

const TYPES = {
    '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.mjs': 'text/javascript',
    '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.md': 'text/plain'
};
const KIT = ['data.js', 'paint.js', 'scenes.js', 'api.js', 'drive.js'];

const git = new Map();
function fromGit(file) {
    if (!git.has(file)) {
        git.set(file, new Promise((resolve, reject) => {
            execFile('git', ['show', `${BASE}:${file}`], { cwd: ROOT, encoding: 'buffer', maxBuffer: 32 << 20, windowsHide: true },
                (err, out) => (err ? reject(err) : resolve(out)));
        }));
    }
    return git.get(file);
}

// Klasörün dışına çıkan yol yok.
function inside(base, rel) {
    const full = path.normalize(path.join(base, rel));
    if (full !== base && !full.startsWith(base + path.sep)) throw new Error('yol dışarıda');
    return full;
}

const source = (version, file) => (version === 'before' ? fromGit(file) : readFile(inside(AFTER, file)));

async function bridge(version) {
    const dict = await source(version, 'src/shared/i18n/en.json');
    const [styles, ...parts] = await Promise.all(['options.css', ...KIT].map((name) => readFile(path.join(HERE, 'kit', name), 'utf8')));
    return `window.__KIT_VERSION = ${JSON.stringify(version)};\nwindow.__KIT_DICT = ${dict};\n`
        + `window.__KIT_OPTIONS = ${JSON.stringify(styles)};\n${parts.join('\n')}`;
}

async function answer(url) {
    const { pathname } = new URL(url, 'http://localhost');
    const file = decodeURIComponent(pathname);
    if (file === '/') return ['index.html', await readFile(path.join(HERE, 'index.html'))];
    const [, area, ...rest] = file.split('/');
    const rel = rest.join('/');
    if (area === 'before' || area === 'after') {
        if (rel === 'shared/api-tauri.js') return [rel, await bridge(area)];
        return [rel, await source(area, 'src/renderer/' + rel)];
    }
    return [file, await readFile(inside(HERE, file))];
}

export function serve(port = 4178) {
    const server = http.createServer(async (req, res) => {
        try {
            const [name, body] = await answer(req.url);
            res.writeHead(200, {
                'content-type': (TYPES[path.extname(name)] || 'application/octet-stream') + '; charset=utf-8',
                'cache-control': 'no-store'
            });
            res.end(body);
        } catch (e) {
            res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
            res.end('Bulunamadı: ' + req.url);
        }
    });
    return new Promise((resolve, reject) => {
        server.on('error', reject);
        server.listen(port, '127.0.0.1', () => resolve(server));
    });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const port = Number(process.argv[2] || process.env.PORT) || 4178;
    const address = `http://localhost:${port}`;
    try {
        await serve(port);
        console.log(`Tasarım önizlemesi: ${address}`);
    } catch (e) {
        if (e.code !== 'EADDRINUSE') throw e;
        const open = await fetch(address).then((r) => r.text()).then((page) => page.includes('CopyBoard tasarım önizlemesi'), () => false);
        console.log(open ? `Önizleme zaten açık: ${address}`
            : `${port} numaralı kapıyı başka bir program kullanıyor. Başka bir sayı ver: node docs/redesign/serve.mjs ${port + 1}`);
        process.exitCode = open ? 0 : 1;
    }
}
