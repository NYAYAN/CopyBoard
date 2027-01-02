// GEÇİCİ: 30 küçük resimli şerit, görüntüleyicinin gerçek sayfasında ve kendi koduyla, WebKit'in kendisinde.
// Kutular resim kadar mı, üst üste binen var mı, ekrandaki resim şeritte görünüyor mu?  Kullanım: serit30 <viewer.html>
import AppKit
import WebKit

setbuf(stdout, nil)
let page = URL(fileURLWithPath: CommandLine.arguments[1])
let root = page.deletingLastPathComponent().deletingLastPathComponent()
let began = Date()
func say(_ s: String) { print(String(format: "[%5.1f] ", -began.timeIntervalSinceNow) + s) }
let standIn = """
(function () {
  const hub = new Map();
  const o = { platform: 'darwin', theme: { mode: 'dark', resolved: 'dark' }, i18n: { lang: 'tr', dict: {} }, sendDebugLog() {} };
  window.api = new Proxy(o, { get: (t, n) => (n in t || typeof n !== 'string') ? t[n] : (t[n] = /^on[A-Z]/.test(n)
    ? (cb) => { if (!hub.has(n)) hub.set(n, []); hub.get(n).push(cb); return () => {}; }
    : () => Promise.resolve()) });
  window.tell = (n, ...a) => (hub.get(n) || []).forEach((cb) => cb(...a));
  window.hatalar = [];
  window.addEventListener('error', (e) => hatalar.push(String(e.message)));
})();
"""
let setUp = """
window.boya = (w, h, i, tur) => {
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const x = c.getContext('2d'); x.fillStyle = 'hsl(' + i * 47 + ' 70% 60%)'; x.fillRect(0, 0, w, h);
  for (let k = 0; k < 900; k++) { x.fillStyle = 'hsl(' + k * 31 + ' 60% 50%)'; x.fillRect(Math.random() * w, Math.random() * h, 5, 5); }
  return c.toDataURL(tur, 0.8);
};
window.liste = Array.from({ length: 30 }, (_, i) => {
  const [w, h] = [[360, 245], [360, 203], [245, 245], [100, 80], [360, 50]][i % 5];
  return { id: 'x' + i, thumb: boya(w, h, i, 'image/jpeg') };
});
window.buyuk = boya(1280, 840, 3, 'image/png');
window.ac = (aktif, bekle) => {
  const basla = performance.now(); window.son = 0;
  tell('onViewerList', liste);
  const resimler = [...strip.querySelectorAll('img')];
  window.hazir = resimler.filter((r) => r.complete && r.naturalWidth).length;
  for (const r of resimler) r.addEventListener('load', () => { window.son = performance.now() - basla; });
  setTimeout(() => tell('onViewerImage', { id: aktif, dataUrl: buyuk, w: 1280, h: 840, size: 9000, timestamp: Date.now(), pos: 1, total: 30 }), bekle);
};
window.sonuc = () => {
  const k = [...strip.querySelectorAll('.strip-item')].map((e) => [e.getBoundingClientRect(), e.querySelector('img').getBoundingClientRect()]);
  const kotu = k.filter(([a, b], i) => Math.abs(a.width - b.width) > 0.6 || (i && Math.abs(a.left - k[i - 1][0].right - 6) > 0.6)).length;
  const a = strip.querySelector('.active')?.getBoundingClientRect(), s = strip.getBoundingClientRect();
  const gorunur = !!a && a.left >= s.left - 1 && a.right <= s.right + 1;
  return (kotu ? '✗' : '✓') + ' kutusu resmi kadar olmayan ' + kotu + '/' + k.length + ' (ilk beşi ' + k.slice(0, 5).map(([a, b]) => a.width.toFixed(0) + '/' + b.width.toFixed(0)).join(' ') + ')'
    + ' · ' + (gorunur ? '✓' : '✗') + ' ekrandaki resim şeritte ' + (gorunur ? 'görünüyor' : 'GÖRÜNMÜYOR') + ' (kaydırma ' + Math.round(strip.scrollLeft) + '/' + (strip.scrollWidth - strip.clientWidth) + ')'
    + ' · küçük resimler ' + Math.round(son) + ' ms sonra geldi, hemen hazır ' + hazir + (hatalar.length ? ' HATA ' + hatalar.join(' / ') : '');
};
0
"""

final class Runner: NSObject, NSApplicationDelegate, WKNavigationDelegate {
    var window: NSWindow!
    var web: WKWebView!
    /// Kaçıncı resim açılıyor, listeden ne kadar sonra (uygulama arada dosyayı okuyor).
    var plans: [(String, Int)] = [("x24", 0), ("x24", 10), ("x24", 60), ("x0", 30)]

    func applicationDidFinishLaunching(_ note: Notification) {
        let settings = WKWebViewConfiguration()
        settings.userContentController.addUserScript(WKUserScript(source: standIn, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        web = WKWebView(frame: NSRect(x: 0, y: 0, width: 902, height: 653), configuration: settings)
        web.navigationDelegate = self
        window = NSWindow(contentRect: NSRect(x: 60, y: 60, width: 902, height: 653), styleMask: [.borderless], backing: .buffered, defer: false)
        window.contentView = web
        window.orderFrontRegardless()
        web.loadFileURL(page, allowingReadAccessTo: root)
    }

    func webView(_ view: WKWebView, didFinish navigation: WKNavigation!) {
        guard !plans.isEmpty else { exit(0) }
        let (id, wait) = plans.removeFirst()
        view.evaluateJavaScript(setUp + "; ac('\(id)', \(wait)); 0") { _, error in
            if let error = error { say("✗ hata: \(error)") }
            DispatchQueue.main.asyncAfter(deadline: .now() + 1.6) {
                view.evaluateJavaScript("sonuc()") { value, error in
                    say("30'luk şerit, \(id), resim \(wait) ms sonra: \(value as? String ?? "\(String(describing: error))")")
                    if self.plans.isEmpty { exit(0) }
                    view.loadFileURL(page, allowingReadAccessTo: root)
                }
            }
        }
    }
}

let application = NSApplication.shared
application.setActivationPolicy(.accessory)
let runner = Runner()
application.delegate = runner
DispatchQueue.main.asyncAfter(deadline: .now() + 50) { say("✗ 30'luk şerit: süre doldu"); exit(1) }
application.run()
