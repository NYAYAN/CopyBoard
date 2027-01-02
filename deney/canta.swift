// GEÇİCİ: çanta düğmesi listeyi açınca çizimlerin adları ekranda gerçekten boyanıyor mu? Sayfanın
// söylediği değil, ekran görüntüsündeki pikseller sayılıyor.  Kullanım: canta <viewer.html>
// RETINA_DISPLAY varsa önce sahte Retina ekranı kurar. (Fare ve ekran görüntüsü izni gerekir.)
import AppKit
import WebKit

setbuf(stdout, nil)
let page = URL(fileURLWithPath: CommandLine.arguments[1])
let root = page.deletingLastPathComponent().deletingLastPathComponent()
let environment = ProcessInfo.processInfo.environment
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
  tell('onViewerList', [{ id: 'a', thumb: url }]);
  tell('onViewerImage', { id: 'a', dataUrl: url, w, h, size: 9000, timestamp: Date.now(), pos: 1, total: 1 });
  return 'hazır';
};
window.ciz = () => {
  const ink = { color: '#ff3b30', size: 4 };
  change({ marks: [
    { tool: 'rect', ...ink, from: [100, 400], to: [400, 560] }, { tool: 'circle', ...ink, from: [800, 500], to: [1000, 660] },
    { tool: 'arrow', ...ink, from: [1050, 740], to: [1200, 500] }, { tool: 'number', ...ink, x: 1100, y: 100, r: 26, n: 1, turn: 0 },
  ] });
  return String(doc.now.marks.length);
};
window.kucuk = (dpr, secenek) => (mark) => {
  const out = document.createElement('canvas');
  [out.width, out.height] = THUMB.map((v) => Math.round(v * dpr));
  const [x, y, w, h] = Marks.onPicture(mark, base.width, base.height);
  const s = Math.min(dpr, out.width * 0.76 / w, out.height * 0.76 / h), c = out.getContext('2d', secenek);
  c.setTransform(s, 0, 0, s, out.width / 2 - (x + w / 2) * s, out.height / 2 - (y + h / 2) * s);
  c.drawImage(img, 0, 0); c.drawImage(base, 0, 0);
  return out;
};
window.yerler = () => [...document.querySelectorAll('.mark-name')].map((e) => {
  const r = e.getBoundingClientRect(); return [r.left, r.top, r.width, r.height, e.textContent].join(',');
}).join(';');
0
"""
/// Ad, stil, çizimler kurulduktan sonra koşan kod, liste açıldıktan sonra koşan kod.
/// Yalnız ilk N tür: TUR_SAYISI.
let limit = Int(ProcessInfo.processInfo.environment["TUR_SAYISI"] ?? "") ?? 99
let variants: [(String, String, String, String)] = [
    ("bugünkü", "", "", ""),
    ("küçük resim yok", "", "markThumb = () => document.createElement('i');", ""),
    ("küçük resim 1x", "", "markThumb = kucuk(1);", ""),
    ("küçük resim 2x, resmi çizmeden", "", "markThumb = () => { const c = document.createElement('canvas'); c.width = 88; c.height = 60; return c; };", ""),
    ("küçük resim willReadFrequently", "", "markThumb = kucuk(devicePixelRatio, { willReadFrequently: true });", ""),
    ("küçük resim <img>", "", "{ const k = kucuk(devicePixelRatio); markThumb = (m) => { const i = new Image(44, 30); i.src = k(m).toDataURL(); return i; }; }", ""),
    ("küçük resmin köşesi ve gölgesi yok", ".mark-row canvas { border-radius: 0 !important; box-shadow: none !important; }", "", ""),
    ("satırlar önceden kurulu", "", "listMarks(); listMarks = () => {};", ""),
    ("satırlar açıldıktan iki kare sonra", "", "{ const l = listMarks; listMarks = () => requestAnimationFrame(() => requestAnimationFrame(l)); }", ""),
    ("açıldıktan sonra yeniden boyanan", "", "", "marksPanel.style.backgroundColor = 'rgb(34, 34, 37)';"),
    ("ad kendi katmanında", ".mark-name { will-change: transform; }", "", ""),
    ("satır ayrı yığında", ".mark-row .drop-item { position: relative; z-index: 0; }", "", ""),
    ("köşe yuvarlaması yok", ".drop-panel, .drop-item { border-radius: 0 !important; }", "", ""),
]

func useRetina() -> Process? {
    guard let tool = environment["RETINA_DISPLAY"] else { return nil }
    let p = Process()
    p.executableURL = URL(fileURLWithPath: tool)
    let physical = CGMainDisplayID()
    do { try p.run() } catch { say("sahte ekran açılamadı"); return nil }
    var fake: CGDirectDisplayID?
    for _ in 0..<60 where fake == nil {
        pause(0.2)
        var ids = [CGDirectDisplayID](repeating: 0, count: 8)
        var n: UInt32 = 0
        CGGetActiveDisplayList(8, &ids, &n)
        fake = ids.prefix(Int(n)).first { $0 != physical }
    }
    pause(2)
    var config: CGDisplayConfigRef?
    if let fake = fake, CGBeginDisplayConfiguration(&config) == .success {
        CGConfigureDisplayOrigin(config, fake, 0, 0)
        CGConfigureDisplayOrigin(config, physical, 1440, 0)
        CGCompleteDisplayConfiguration(config, .forSession)
    }
    pause(3)
    return p
}
let retina = useRetina()
let desk = CGDisplayBounds(CGMainDisplayID())
say("canta · ekran \(Int(desk.width))x\(Int(desk.height)) nokta, \(CGDisplayCopyDisplayMode(CGMainDisplayID())?.pixelWidth ?? 0) piksel geniş")

let source = CGEventSource(stateID: .hidSystemState)
func mouse(_ type: CGEventType, _ p: CGPoint) {
    let e = CGEvent(mouseEventSource: source, mouseType: type, mouseCursorPosition: p, mouseButton: .left)
    if type != .mouseMoved { e?.setIntegerValueField(.mouseEventClickState, value: 1) }
    e?.post(tap: .cghidEventTap)
}
func move(_ p: CGPoint) {
    for i in 0...6 { mouse(.mouseMoved, CGPoint(x: p.x - CGFloat(6 - i) * 3, y: p.y)); pause(0.02) }
}

/// Çerçevesiz pencere klavyeyi almaz, fare olaylarını da görmez; bu görsün.
final class KeyWindow: NSWindow { override var canBecomeKey: Bool { true } }

final class Runner: NSObject, NSApplicationDelegate, WKNavigationDelegate {
    var web: WKWebView!
    var window: NSWindow!
    let loaded = DispatchSemaphore(value: 0)
    var pictures = 0

    func applicationDidFinishLaunching(_ note: Notification) {
        let settings = WKWebViewConfiguration()
        settings.userContentController.addUserScript(WKUserScript(source: standIn, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        web = WKWebView(frame: NSRect(x: 0, y: 0, width: 902, height: 653), configuration: settings)
        web.navigationDelegate = self
        window = KeyWindow(contentRect: NSRect(x: 40, y: 50, width: 902, height: 653), styleMask: [.borderless], backing: .buffered, defer: false)
        window.contentView = web
        window.acceptsMouseMovedEvents = true
        window.makeKeyAndOrderFront(nil)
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

    /// Her adın kutusundaki parlak piksel sayısı, ekran görüntüsünden.
    func painted(_ origin: CGPoint, keep: Bool) -> String {
        pictures += 1
        let folder = environment["CIKTI"] ?? NSTemporaryDirectory()
        let file = "\(folder)/\(keep ? "sayfa" : "ara")-\(pictures).png"
        let p = Process()
        p.executableURL = URL(fileURLWithPath: "/usr/sbin/screencapture")
        p.arguments = ["-x", "-R\(Int(origin.x)),\(Int(origin.y)),902,653", file]
        try? p.run()
        p.waitUntilExit()
        guard let data = CGImageSourceCreateWithURL(URL(fileURLWithPath: file) as CFURL, nil),
              let image = CGImageSourceCreateImageAtIndex(data, 0, nil) else { return "ekran görüntüsü yok" }
        let w = image.width, h = image.height, scale = CGFloat(w) / 902
        var bytes = [UInt8](repeating: 0, count: w * h * 4)
        let c = CGContext(data: &bytes, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4, space: CGColorSpaceCreateDeviceRGB(),
                          bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)
        c?.draw(image, in: CGRect(x: 0, y: 0, width: w, height: h))
        return js("yerler()").split(separator: ";").map { row in
            let f = row.split(separator: ",", maxSplits: 4).map(String.init)
            guard f.count == 5, let x = Double(f[0]), let y = Double(f[1]), let rw = Double(f[2]), let rh = Double(f[3]) else { return "?" }
            var bright = 0
            for py in Int(y * scale)..<max(Int(y * scale), min(h, Int((y + rh) * scale))) {
                for px in Int(x * scale)..<max(Int(x * scale), min(w, Int((x + rw) * scale))) {
                    let i = (py * w + px) * 4
                    if Int(bytes[i]) + Int(bytes[i + 1]) + Int(bytes[i + 2]) > 420 { bright += 1 }
                }
            }
            return "\(f[4]) \(bright)\(bright < 8 ? " ✗" : "") (\(Int(rw))x\(Int(rh)))"
        }.joined(separator: ", ")
    }

    func run() {
        for (name, css, before, after) in variants.prefix(limit) {
            DispatchQueue.main.async { self.web.loadFileURL(page, allowingReadAccessTo: root) }
            loaded.wait()
            let ready = [js("(() => { const s = document.createElement('style'); s.textContent = `\(css)`; document.head.append(s); })();0"), js(setUp), js("hazirla(1280, 840)")]
            pause(0.5)
            let marks = js("ciz()")
            let patched = before.isEmpty ? "" : js(before + ";0")
            if patched.hasPrefix("HATA") { say("canta · \(name): \(patched)") }
            if ready.contains(where: { $0.hasPrefix("HATA") }) || marks != "4" { say("hazırlanamadı: \(ready) \(marks)") }
            pause(0.3)
            let frame = DispatchQueue.main.sync { self.window.frame }
            let origin = CGPoint(x: frame.minX, y: desk.height - frame.maxY)
            let at = js("(() => { const r = document.getElementById('marks-btn').getBoundingClientRect(); return (r.left + r.width / 2) + ' ' + (r.top + r.height / 2); })()")
                .split(separator: " ").compactMap { Double($0) }
            guard at.count == 2 else { say("düğme yok"); continue }
            let p = CGPoint(x: origin.x + at[0], y: origin.y + at[1])
            move(p)
            pause(0.15)
            mouse(.leftMouseDown, p)
            pause(0.06)
            mouse(.leftMouseUp, p)
            pause(0.35)
            if !after.isEmpty { _ = js(after + ";0"); pause(0.2) }
            say("canta · \(name) · hareketi azalt \(js("String(matchMedia('(prefers-reduced-motion: reduce)').matches)")) · açılınca: " + painted(origin, keep: name == "bugünkü"))
            let second = js("(() => { const r = document.querySelectorAll('.mark-row')[1].getBoundingClientRect(); return (r.left + 90) + ' ' + (r.top + r.height / 2); })()")
                .split(separator: " ").compactMap { Double($0) }
            if second.count == 2 { move(CGPoint(x: origin.x + second[0], y: origin.y + second[1])) }
            pause(0.3)
            say("canta · \(name) · fare 2. satırda (\(js("String(document.querySelectorAll('.mark-row')[1].matches(':hover'))"))): " + painted(origin, keep: name == "bugünkü"))
        }
        retina?.terminate()
        exit(0)
    }
}

let application = NSApplication.shared
application.setActivationPolicy(.accessory)
let runner = Runner()
application.delegate = runner
DispatchQueue.main.asyncAfter(deadline: .now() + 110) { say("✗ canta: süre doldu"); retina?.terminate(); exit(1) }
application.run()
