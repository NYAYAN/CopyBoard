// Görünmeyen Edge'i sürer (Chrome DevTools Protocol). Bağımlılığı yok; Node'un kendi
// WebSocket'i yetiyor.
//
// ⚠ `msWindowTabManagerPublic` HER çalıştırmada kapatılmalı: açıkken görünmeyen her sayfa
// kullanıcının Alt+Tab listesinde kalıcı bir hayalet pencere bırakıyor. Ölçek de Edge
// başlatılırken verilmeli; CDP'nin `deviceScaleFactor`'ı yanlış sonuç veriyor.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, mkdirSync, rmSync } from 'node:fs';
import path from 'node:path';

const EDGE = [
    process.env.EDGE_PATH,
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'
].find((p) => p && existsSync(p));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function launch({ profile, scale = 1, size = [1400, 1000] }) {
    if (!EDGE) throw new Error('Edge bulunamadı; yolunu EDGE_PATH ile ver.');
    mkdirSync(profile, { recursive: true });
    const portFile = path.join(profile, 'DevToolsActivePort');
    rmSync(portFile, { force: true }); // yarım kalmış bir çalıştırmadan kalan, eski adresi verir
    const child = spawn(EDGE, [
        '--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`,
        '--disable-features=msWindowTabManagerPublic,CalculateNativeWinOcclusion,Translate',
        `--force-device-scale-factor=${scale}`, `--window-size=${size.join(',')}`,
        '--disable-gpu', '--force-color-profile=srgb', '--no-first-run', '--no-default-browser-check',
        // Aynı anda birkaç sayfa açık: arkada kalanlar yavaşlatılmasın.
        '--disable-renderer-backgrounding', '--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows',
        '--disable-extensions', '--disable-background-networking', '--disable-sync', '--mute-audio', 'about:blank'
    ], { stdio: 'ignore', windowsHide: true });
    let exited = false;
    child.on('exit', () => { exited = true; });

    let address = null;
    for (let i = 0; i < 150 && !address; i++) {
        await sleep(100);
        if (exited) throw new Error('Edge açılmadan kapandı');
        try {
            const [port, route] = readFileSync(portFile, 'utf8').split('\n');
            if (route) address = `ws://127.0.0.1:${port}${route.trim()}`;
        } catch { /* dosya henüz yazılmadı */ }
    }
    if (!address) { child.kill(); throw new Error('Edge bağlantı adresini yazmadı'); }

    const socket = new WebSocket(address);
    await new Promise((resolve, reject) => {
        socket.onopen = resolve;
        socket.onerror = () => { child.kill(); reject(new Error('Edge’e bağlanılamadı')); };
    });
    let serial = 0;
    const pending = new Map(), handlers = new Set();
    socket.onmessage = ({ data }) => {
        const m = JSON.parse(data);
        if (m.id && pending.has(m.id)) {
            const { resolve, reject } = pending.get(m.id);
            pending.delete(m.id);
            if (m.error) reject(new Error(m.error.message));
            else resolve(m.result);
        } else handlers.forEach((run) => run(m));
    };
    const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
        const id = ++serial;
        pending.set(id, { resolve, reject });
        socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    });

    async function page() {
        const { targetId } = await send('Target.createTarget', { url: 'about:blank', newWindow: true });
        const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
        const call = (method, params) => send(method, params, sessionId);
        await call('Page.enable');
        await call('Runtime.enable');
        const problems = [];
        handlers.add((m) => {
            if (m.sessionId !== sessionId) return;
            if (m.method === 'Runtime.exceptionThrown') problems.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
            if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') problems.push(m.params.args.map((a) => a.value || a.description).join(' '));
        });
        async function evaluate(expression) {
            const r = await call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true });
            if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
            return r.result.value;
        }
        return {
            call, evaluate, problems,
            goto: async (url, ready = '["ready","failed"].includes(document.documentElement.dataset.stage)', ms = 20000) => {
                problems.length = 0;
                await call('Page.navigate', { url });
                const end = Date.now() + ms;
                for (;;) {
                    await sleep(60);
                    if (await evaluate(`location.href !== 'about:blank' && document.readyState === 'complete' && !!(${ready})`).catch(() => false)) return;
                    if (Date.now() > end) throw new Error('sayfa hazır olmadı: ' + url);
                }
            },
            shot: async (clip) => Buffer.from((await call('Page.captureScreenshot', {
                format: 'png', ...(clip ? { clip: { scale: 1, ...clip } } : {})
            })).data, 'base64'),
            mouse: (type, x, y, more) => call('Input.dispatchMouseEvent', { type, x, y, button: 'none', ...more }),
            close: () => send('Target.closeTarget', { targetId })
        };
    }

    return {
        page,
        pid: child.pid,
        // Yalnız burada başlatılan Edge'i kapatır. Kendiliğinden kapanmazsa alt süreçleriyle
        // birlikte sonlandırır; yalnız ana süreci öldürmek ötekileri geride bırakıyordu.
        close: async () => {
            await Promise.race([send('Browser.close').catch(() => {}), sleep(1000)]);
            for (let i = 0; i < 25 && !exited; i++) await sleep(100);
            if (exited) return;
            if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
            else child.kill('SIGKILL');
        }
    };
}
