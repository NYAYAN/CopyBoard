// GEÇİCİ: büyütürken kaydırma WebKit'te neden ikinci adımda duruyor? Ölçüm ve türler kaydirma.js'te
// (aynısı görünmeyen Edge'de de koşuyor: buyutme-edge.mjs … kaydirma).  Kullanım: kaydirma <viewer.html>
import AppKit
import WebKit

setbuf(stdout, nil)
let page = URL(fileURLWithPath: CommandLine.arguments[1])
let root = page.deletingLastPathComponent().deletingLastPathComponent()
let script = try! String(contentsOf: URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("kaydirma.js"), encoding: .utf8)
let began = Date()
func say(_ s: String) { print(String(format: "[%5.1f] ", -began.timeIntervalSinceNow) + s) }
func pause(_ s: Double) { Thread.sleep(forTimeInterval: s) }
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

/// Yalnız ilk N tür: TUR_SAYISI.
let limit = Int(ProcessInfo.processInfo.environment["TUR_SAYISI"] ?? "") ?? 99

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
    func open() {
        DispatchQueue.main.async { self.web.loadFileURL(page, allowingReadAccessTo: root) }
        loaded.wait()
        let r = js(script)
        if r.hasPrefix("HATA") { say("kaydırma · \(r)") }
    }

    func run() {
        open()
        let names = js("turler.map((t) => t[0]).join('|')").split(separator: "|").map(String.init)
        for (i, name) in names.enumerated().prefix(limit) {
            open()
            _ = js("resimKoy(1280, 840)")
            pause(0.35)
            if js("turKur(\(i))") == "birden" { _ = js("adim(); adim(); adim()") } else {
                for _ in 1...3 { _ = js("adim()"); pause(0.06) }
            }
            pause(0.2)
            say("kaydırma · \(name) · hareketi azalt \(js("String(matchMedia('(prefers-reduced-motion: reduce)').matches)")): \(js("ozet()"))")
            for line in js("satirlar.join('\\n')").split(separator: "\n") { say("    kaydırma   \(line)") }
        }
        exit(0)
    }
}

let application = NSApplication.shared
application.setActivationPolicy(.accessory)
let runner = Runner()
application.delegate = runner
DispatchQueue.main.asyncAfter(deadline: .now() + 75) { say("✗ kaydırma: süre doldu"); exit(1) }
application.run()
