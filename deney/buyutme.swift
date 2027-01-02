// GEÇİCİ: görüntüleyicinin gerçek sayfasında, WebKit'in kendisinde: büyütürken imlecin altındaki yer
// yerinde kalıyor mu?  Kullanım: buyutme <viewer.html>   (fare olayı gönderme izni gerekir)
import AppKit
import WebKit

setbuf(stdout, nil)
let page = URL(fileURLWithPath: CommandLine.arguments[1])
let root = page.deletingLastPathComponent().deletingLastPathComponent()
let began = Date()
func say(_ s: String) { print(String(format: "[%5.1f] ", -began.timeIntervalSinceNow) + s) }
func pause(_ s: Double) { Thread.sleep(forTimeInterval: s) }

// Uygulama yokken sayfa ayağa kalksın: bilinmeyen `on…` bir olay kaydı, gerisi sessiz bir çağrı.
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
window.hazirla = (w, h) => {
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, w, h);
  const url = c.toDataURL('image/png');
  tell('onViewerList', [{ id: 'a', thumb: url }, { id: 'b', thumb: url }]);
  tell('onViewerImage', { id: 'a', dataUrl: url, w, h, size: 9000, timestamp: Date.now(), pos: 1, total: 2 });
  window.yer = () => stage.scrollLeft.toFixed(0) + ',' + stage.scrollTop.toFixed(0);
  window.kayit = [];
  stage.addEventListener('wheel', (e) => {
    window.simdi = { x: e.clientX.toFixed(0), y: e.clientY.toFixed(0), d: e.deltaY.toFixed(1), iptal: e.cancelable, once: yer() };
  }, { capture: true, passive: true });
  stage.addEventListener('wheel', (e) => {
    const k = window.simdi; k.sonra = yer(); k.durdu = e.defaultPrevented; kayit.push(k);
    requestAnimationFrame(() => { k.kare = yer(); });
    setTimeout(() => { k.gec = yer(); }, 40);
  }, { passive: true });
  return 'hazır';
};
window.nokta = (fx, fy) => { const r = img.getBoundingClientRect(); return (r.left + fx * r.width) + ' ' + (r.top + fy * r.height); };
window.sonuc = (ax, ay, fx, fy) => {
  const r = img.getBoundingClientRect();
  const en = [stage.scrollWidth - stage.clientWidth, stage.scrollHeight - stage.clientHeight];
  const sapma = [r.left + fx * r.width - ax, r.top + fy * r.height - ay];
  const dogru = [stage.scrollLeft + sapma[0], stage.scrollTop + sapma[1]].map((v, i) => Math.min(en[i], Math.max(0, v)));
  const eksik = [dogru[0] - stage.scrollLeft, dogru[1] - stage.scrollTop].map(Math.round);
  return (Math.abs(eksik[0]) <= 2 && Math.abs(eksik[1]) <= 2 ? '✓' : '✗') + ' yakınlık ' + document.getElementById('zoom-btn').textContent.trim()
    + ', kaydırma ' + yer() + ' (en çok ' + en.map(Math.round) + '), olması gereken ' + dogru.map(Math.round) + ', imleçten kaçan ' + eksik
    + (hatalar.length ? ' HATA ' + hatalar.join(' / ') : '');
};
window.olaylar = () => kayit.map((k, i) => '#' + (i + 1) + ' (' + k.x + ',' + k.y + ') d=' + k.d + (k.iptal ? '' : ' iptalsiz') + (k.durdu ? '' : ' durmadı')
  + ' önce ' + k.once + ' sonra ' + k.sonra + ' kare ' + k.kare + ' geç ' + k.gec).join(' | ');
0
"""

/// viewer.js'teki setZoom, yalnız kaydırmanın yapılışı değişik.
func zoomWith(_ move: String) -> String {
    """
    setZoom = function (next, anchor) {
      const fit = fitScale();
      let target = 0;
      if (next !== 0) {
        const clamped = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, next));
        target = Math.abs(clamped - fit) < fit * 0.01 ? 0 : clamped;
      }
      if (target === zoom) return;
      commitText();
      const before = img.getBoundingClientRect();
      const ax = anchor ? anchor.x : before.left + before.width / 2, ay = anchor ? anchor.y : before.top + before.height / 2;
      const fx = before.width ? (ax - before.left) / before.width : 0.5, fy = before.height ? (ay - before.top) / before.height : 0.5;
      zoom = target;
      applyZoom();
      const go = () => {
        const r = img.getBoundingClientRect();
        const left = stage.scrollLeft + r.left + fx * r.width - ax, top = stage.scrollTop + r.top + fy * r.height - ay;
        \(move)
        layoutCanvas();
      };
      if (zoom) go();
    };0
    """
}
let plain = "stage.scrollLeft = left; stage.scrollTop = top;"
let variants: [(String, String)] = [
    ("bugünkü", "0"),
    ("scrollTo", zoomWith("stage.scrollTo({ left, top, behavior: 'instant' });")),
    ("bir kare sonra yeniden", zoomWith("\(plain) if (!go.ikinci) { go.ikinci = true; requestAnimationFrame(go); }")),
    ("kaydırma kapalıyken", "(() => { const s = document.createElement('style'); s.textContent = '.stage.zoomed { overflow: hidden !important; }'; document.head.append(s); })();0"),
]

let source = CGEventSource(stateID: .hidSystemState)
func move(_ p: CGPoint) {
    for i in 0...4 {
        CGEvent(mouseEventSource: source, mouseType: .mouseMoved, mouseCursorPosition: CGPoint(x: p.x - CGFloat(4 - i), y: p.y), mouseButton: .left)?.post(tap: .cghidEventTap)
        pause(0.02)
    }
    pause(0.2)
}
func wheel(_ p: CGPoint) {
    for _ in 1...5 {
        let e = CGEvent(scrollWheelEvent2Source: source, units: .pixel, wheelCount: 1, wheel1: 25, wheel2: 0, wheel3: 0)
        e?.flags = .maskCommand
        e?.location = p
        e?.post(tap: .cghidEventTap)
        pause(0.06)
    }
}
func pinch(_ amount: Double, _ p: CGPoint) {
    func post(_ phase: Int64, _ part: Double) {
        guard let e = CGEvent(source: source) else { return }
        e.type = CGEventType(rawValue: 29)!
        e.location = p
        e.setIntegerValueField(CGEventField(rawValue: 110)!, value: 8)
        e.setIntegerValueField(CGEventField(rawValue: 132)!, value: phase)
        e.setDoubleValueField(CGEventField(rawValue: 113)!, value: part)
        e.post(tap: .cghidEventTap)
        pause(0.06)
    }
    post(1, 0)
    for _ in 1...6 { post(2, amount / 6) }
    post(4, 0)
}
func click(_ p: CGPoint) {
    for type in [CGEventType.leftMouseDown, .leftMouseUp] {
        let e = CGEvent(mouseEventSource: source, mouseType: type, mouseCursorPosition: p, mouseButton: .left)
        e?.setIntegerValueField(.mouseEventClickState, value: 1)
        e?.post(tap: .cghidEventTap)
        pause(0.07)
    }
}

final class Runner: NSObject, NSApplicationDelegate, WKNavigationDelegate {
    var web: WKWebView!
    var window: NSWindow!
    let loaded = DispatchSemaphore(value: 0)

    func applicationDidFinishLaunching(_ note: Notification) {
        let settings = WKWebViewConfiguration()
        settings.userContentController.addUserScript(WKUserScript(source: standIn, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        web = WKWebView(frame: NSRect(x: 0, y: 0, width: 902, height: 653), configuration: settings)
        web.navigationDelegate = self
        window = NSWindow(contentRect: NSRect(x: 40, y: 50, width: 902, height: 653), styleMask: [.borderless], backing: .buffered, defer: false)
        window.contentView = web
        window.orderFrontRegardless()
        NSApp.activate(ignoringOtherApps: true)
        Thread.detachNewThread { self.run() }
    }
    func webView(_ view: WKWebView, didFinish navigation: WKNavigation!) { loaded.signal() }

    func js(_ code: String) -> String {
        let done = DispatchSemaphore(value: 0)
        var out = ""
        DispatchQueue.main.async {
            self.web.evaluateJavaScript(code) { value, error in
                out = error.map { "HATA \(($0 as NSError).userInfo["WKJavaScriptExceptionMessage"] ?? $0)" } ?? "\(value ?? "")"
                done.signal()
            }
        }
        done.wait()
        return out
    }

    func run() {
        for (name, patch) in variants {
            for gesture in ["uydurma tekerlek", "Cmd+tekerlek", "iki parmak", "tıklama"] {
                if name != "bugünkü" && (gesture == "uydurma tekerlek" || gesture == "tıklama") { continue }
                DispatchQueue.main.async { self.web.loadFileURL(page, allowingReadAccessTo: root) }
                loaded.wait()
                let ready = [js(patch), js(setUp), js("hazirla(1280, 840)")]
                if ready.contains(where: { $0.hasPrefix("HATA") }) { say("hazırlanamadı: \(ready)") }
                pause(0.6)
                let (fx, fy) = (0.7, 0.6)
                let at = js("nokta(\(fx), \(fy))").split(separator: " ").compactMap { Double($0) }
                guard at.count == 2 else { say("\(name): nokta yok"); continue }
                let frame = DispatchQueue.main.sync { self.window.frame }
                let height = CGDisplayBounds(CGMainDisplayID()).height
                let p = CGPoint(x: frame.minX + at[0], y: height - frame.maxY + at[1])
                move(p)
                switch gesture {
                case "Cmd+tekerlek": wheel(p)
                case "iki parmak": pinch(0.9, p)
                case "tıklama": click(p)
                default:
                    for _ in 1...5 {
                        _ = js("stage.dispatchEvent(new WheelEvent('wheel', { deltaY: -25, metaKey: true, clientX: \(at[0]), clientY: \(at[1]), bubbles: true, cancelable: true }));0")
                        pause(0.06)
                    }
                }
                pause(0.5)
                say("büyütme · \(name) · \(gesture): " + js("sonuc(\(at[0]), \(at[1]), \(fx), \(fy))"))
                if name == "bugünkü" || name == "scrollTo" { say("    " + js("olaylar()")) }
            }
        }
        exit(0)
    }
}

let application = NSApplication.shared
application.setActivationPolicy(.accessory)
let runner = Runner()
application.delegate = runner
DispatchQueue.main.asyncAfter(deadline: .now() + 75) { say("✗ büyütme: süre doldu"); exit(1) }
application.run()
