// GEÇİCİ: görüntüleyicinin gerçek sayfasında, WebKit'in kendisinde, şeridin yerleşimi.
// Kullanım: serit <viewer.html>
import AppKit
import WebKit

let page = URL(fileURLWithPath: CommandLine.arguments[1])
let root = page.deletingLastPathComponent().deletingLastPathComponent()

// viewer.js'in onViewerList'teki kodu: aynı sıra, aynı sınıflar. Resimler data: adresi, uygulamadaki gibi.
let build = """
(function (BICIM) {
  const strip = document.getElementById('viewer-strip');
  strip.innerHTML = '';
  for (let i = 0; i < 3; i++) {
    const c = document.createElement('canvas'); c.width = 210; c.height = 138;
    const x = c.getContext('2d'); x.fillStyle = ['#fff', '#8cf', '#fc8'][i]; x.fillRect(0, 0, 210, 138);
    const item = document.createElement('div'); item.className = 'strip-item'; item.dataset.id = i;
    const thumb = document.createElement('img'); thumb.src = c.toDataURL('image/jpeg'); thumb.alt = 'küçük resim';
    const badge = document.createElement('button'); badge.className = 'pick-no';
    if (BICIM === 'yuklenince') thumb.addEventListener('load', () => { item.style.width = thumb.getBoundingClientRect().width + 'px'; });
    item.append(thumb, badge);
    if (BICIM === 'once') thumb.decode().then(() => strip.appendChild(item)); else strip.appendChild(item);
  }
  if (BICIM === 'once') return;
  strip.querySelectorAll('.strip-item').forEach((el, i) => {
    el.classList.toggle('active', i === 0);
  });
  strip.querySelector('.active').scrollIntoView({ inline: 'center', block: 'nearest', behavior: 'smooth' });
})
"""
let measure = """
[...document.querySelectorAll('.strip-item')].map(e => {
  const a = e.getBoundingClientRect(), b = e.querySelector('img').getBoundingClientRect();
  return 'kutu ' + a.left.toFixed(0) + '+' + a.width.toFixed(1) + ' resim ' + b.width.toFixed(1);
}).join(' | ') + ' · hareketi azalt ' + matchMedia('(prefers-reduced-motion: reduce)').matches
"""
/// Ad, stil, yükleme biçimi: "" olduğu gibi · "yuklenince" kutuya ölçü verir · "once" resmi çözüp öyle ekler.
let variants: [(String, String, String)] = [
    ("bugünkü", "", ""),
    ("kutu width: max-content", ".strip-item { width: max-content !important; }", ""),
    ("kutu flex-basis: max-content", ".strip-item { flex-basis: max-content !important; }", ""),
    ("kutu min-width: max-content", ".strip-item { min-width: max-content !important; }", ""),
    ("kutu inline-flex", ".strip-item { display: inline-flex !important; }", ""),
    ("kutu grid", ".strip-item { display: grid !important; }", ""),
    ("resim inline-block", ".strip-item img { display: inline-block !important; vertical-align: top; }", ""),
    ("şerit block, kutu inline-block", ".strip { display: block !important; white-space: nowrap; } .strip-item { display: inline-block !important; }", ""),
    ("yüksekliği resim veriyor", ".strip-item { height: auto !important; } .strip-item img { height: 46px !important; }", ""),
    ("yüklenince kutuya ölçü", "", "yuklenince"),
    ("önce çözülüp sonra eklenen", "", "once"),
]

/// Yalnız ilk N tür: TUR_SAYISI.
let limit = Int(ProcessInfo.processInfo.environment["TUR_SAYISI"] ?? "") ?? 99

final class Runner: NSObject, NSApplicationDelegate, WKNavigationDelegate {
    var window: NSWindow?
    var web: WKWebView?
    var index = 0
    var late = false // sayfa pencere görünmeden mi doluyor (uygulama öyle yapıyor)

    func applicationDidFinishLaunching(_ note: Notification) { next() }

    func next() {
        window?.orderOut(nil)
        if index >= min(limit, variants.count) {
            if late { exit(0) }
            late = true
            index = 0
        }
        let view = WKWebView(frame: NSRect(x: 0, y: 0, width: 902, height: 653))
        view.navigationDelegate = self
        let w = NSWindow(contentRect: NSRect(x: 100, y: 100, width: 902, height: 653), styleMask: [.borderless], backing: .buffered, defer: false)
        w.contentView = view
        window = w
        web = view
        if !late { w.orderFrontRegardless() }
        view.loadFileURL(page, allowingReadAccessTo: root)
    }

    func webView(_ view: WKWebView, didFinish navigation: WKNavigation!) {
        let (name, css, way) = variants[index]
        let style = "(function(){const s=document.createElement('style');s.textContent=`\(css)`;document.head.append(s);})();"
        view.evaluateJavaScript(style + build + "('\(way)');0") { _, error in
            if let error = error { print("[  0.0] hata: \(error)") }
            if self.late { self.window?.orderFrontRegardless() }
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.9) {
                view.evaluateJavaScript(measure) { value, _ in
                    print("[  0.0] \(self.late ? "gizliyken dolan" : "açıkken dolan") · \(name): \(value as? String ?? "?")")
                    fflush(stdout)
                    self.index += 1
                    self.next()
                }
            }
        }
    }
}

let application = NSApplication.shared
application.setActivationPolicy(.accessory)
let runner = Runner()
application.delegate = runner
DispatchQueue.main.asyncAfter(deadline: .now() + 60) { print("[ 60.0] ✗ süre doldu"); exit(1) }
application.run()
