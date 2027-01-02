// GEÇİCİ: çerçevesiz pencereyi, içindeki WebKit sayfasına basılınca AppKit'e taşıtmak. Uygulamadaki yol:
// sayfa basışı ana sürece yolluyor, o da biraz sonra `performDrag(with:)` çağırıyor. Hangi olay verilirse
// pencere imlecin altından kaçıyor?  Kullanım: tasima   (fare olayı gönderme izni gerekir)
import AppKit
import WebKit

setbuf(stdout, nil)
let began = Date()
func say(_ s: String) { print(String(format: "[%5.1f] ", -began.timeIntervalSinceNow) + s) }
func pause(_ s: Double) { Thread.sleep(forTimeInterval: s) }

/// Çerçevesiz pencere normalde klavyeyi almaz; tao'nunki alıyor.
final class Bare: NSWindow {
    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { true }
}

/// wry'ın `accept_first_mouse` ayarı: arkadaki pencereye ilk basış sayfaya da ulaşsın mı?
final class Page: WKWebView {
    var takesFirst = false
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { takesFirst }
}

enum Event: String { case current = "o anki olay", made = "kurulan basış", other = "uygulama olayı" }
struct Case { let name: String; let level: Int; let active: Bool; let event: Event; let delay: Double; var wait = 0.15; var released = false; var onMove = false; var first = false; var finish = false }

let cases: [Case] = [
    Case(name: "normal katman, uygulama etkin", level: 0, active: true, event: .current, delay: 0.02),
    Case(name: "üst katman, uygulama etkin", level: 1000, active: true, event: .current, delay: 0.02),
    Case(name: "üst katman, başka uygulama etkin", level: 1000, active: false, event: .current, delay: 0.02),
    Case(name: "normal katman, başka uygulama etkin", level: 0, active: false, event: .current, delay: 0.02),
    Case(name: "normal katman, uygulama etkin", level: 0, active: true, event: .other, delay: 0.02),
    Case(name: "normal katman, uygulama etkin", level: 0, active: true, event: .made, delay: 0.02),
    Case(name: "üst katman, uygulama etkin", level: 1000, active: true, event: .made, delay: 0.02),
    Case(name: "üst katman, başka uygulama etkin", level: 1000, active: false, event: .made, delay: 0.02),
    Case(name: "geç kalan istek, hemen çekilince", level: 1000, active: true, event: .current, delay: 0.12, wait: 0.01),
    Case(name: "geç kalan istek, hemen çekilince", level: 1000, active: true, event: .made, delay: 0.12, wait: 0.01),
    // Bekçisiz: düğme çoktan bırakılmışken taşıma istenirse pencere imlece yapışıyor mu?
    Case(name: "düğme bırakıldıktan sonra gelen istek", level: 1000, active: true, event: .made, delay: 0.12, wait: 0.01, released: true),
    Case(name: "düğme bırakıldıktan sonra gelen istek", level: 0, active: true, event: .current, delay: 0.12, wait: 0.01, released: true),
]

/// Basınca değil, imleç basılıyken 4 px kıpırdayınca istenen taşıma: kısa ve çift tık taşımaya hiç değmiyor.
let onMove: [Case] = [
    Case(name: "kıpırdayınca istenen taşıma", level: 0, active: true, event: .made, delay: 0.005, onMove: true),
    Case(name: "kıpırdayınca istenen taşıma, hemen çekilince", level: 1000, active: true, event: .made, delay: 0.005, wait: 0.01, onMove: true),
    Case(name: "ardından bırakılış sayfaya elle bildiriliyor", level: 0, active: true, event: .made, delay: 0.005, finish: true),
    Case(name: "ardından bırakılış sayfaya elle bildiriliyor, hemen çekilince", level: 1000, active: true, event: .made, delay: 0.005, wait: 0.01, finish: true),
    Case(name: "başka uygulama etkin, ilk basış sayfaya ulaşıyor", level: 0, active: false, event: .made, delay: 0.005, first: true),
    Case(name: "başka uygulama etkin, ilk basış sayfaya ulaşıyor, kıpırdayınca", level: 0, active: false, event: .made, delay: 0.005, onMove: true, first: true),
]
/// Çift tık: taşıma yokken, basışta başlayınca, kıpırdayınca başlayınca sayfaya hangi olaylar geliyor?
let doubles: [(name: String, drag: String, event: Event, finish: Bool)] = [
    ("taşıma yok", "yok", .made, false), ("basışta taşıma", "basista", .made, false), ("basışta taşıma", "basista", .current, false),
    ("basışta taşıma, bırakılış elle", "basista", .made, true), ("kıpırdayınca taşıma", "kipirdayinca", .made, false),
]

let source = CGEventSource(stateID: .hidSystemState)
func mouse(_ type: CGEventType, _ p: CGPoint, clicks: Int64 = 1) {
    let e = CGEvent(mouseEventSource: source, mouseType: type, mouseCursorPosition: p, mouseButton: .left)
    if type != .mouseMoved { e?.setIntegerValueField(.mouseEventClickState, value: clicks) }
    e?.post(tap: .cghidEventTap)
}

final class Runner: NSObject, NSApplicationDelegate, WKScriptMessageHandler {
    var window: Bare!
    var now = cases[0]
    var web: Page!
    var seen = "sayfa basışı görmedi"

    func applicationDidFinishLaunching(_ note: Notification) {
        let settings = WKWebViewConfiguration()
        settings.userContentController.add(self, name: "tasi")
        web = Page(frame: NSRect(x: 0, y: 0, width: 350, height: 400), configuration: settings)
        window = Bare(contentRect: NSRect(x: 400, y: 200, width: 350, height: 400), styleMask: [.borderless], backing: .buffered, defer: false)
        window.contentView = web
        web.loadHTMLString("""
        <body style="margin:0;background:#223;color:#fff">Başlık<script>
        window.kip = 'basista'; window.olaylar = []; let bas = null;
        const iste = () => webkit.messageHandlers.tasi.postMessage(1);
        for (const ad of ['mousedown', 'mouseup', 'dblclick', 'contextmenu']) document.addEventListener(ad, (e) => olaylar.push(ad.replace('mouse', '') + e.detail), true);
        for (const ad of ['pointerdown', 'pointerup', 'pointercancel']) document.addEventListener(ad, () => olaylar.push(ad), true);
        document.addEventListener('mousedown', (e) => { if (e.detail !== 1) return; e.preventDefault(); if (kip === 'basista') iste(); else if (kip === 'kipirdayinca') bas = [e.clientX, e.clientY]; });
        document.addEventListener('mousemove', (e) => { if (bas && Math.hypot(e.clientX - bas[0], e.clientY - bas[1]) >= 4) { bas = null; iste(); } });
        document.addEventListener('mouseup', () => { bas = null; });
        </script></body>
        """, baseURL: nil)
        Thread.detachNewThread { self.run() }
    }

    func userContentController(_ c: WKUserContentController, didReceive message: WKScriptMessage) {
        let plan = now
        DispatchQueue.global().asyncAfter(deadline: .now() + plan.delay) { DispatchQueue.main.async { self.drag(plan) } }
    }

    func drag(_ plan: Case) {
        let current = NSApp.currentEvent
        let place = current.map { e in "(\(Int(e.locationInWindow.x)),\(Int(e.locationInWindow.y)))" } ?? "-"
        seen = "o anki olayın türü \(current.map { "\($0.type.rawValue)" } ?? "yok"), yeri \(place), penceresi \(current?.windowNumber ?? 0)/\(window.windowNumber), uygulama etkin \(NSApp.isActive)"
        switch plan.event {
        case .current:
            if let e = current { window.performDrag(with: e) }
        case .other:
            if let e = NSEvent.otherEvent(with: .applicationDefined, location: .zero, modifierFlags: [], timestamp: 0, windowNumber: 0, context: nil, subtype: 0, data1: 0, data2: 0) { window.performDrag(with: e) }
        case .made:
            if let e = NSEvent.mouseEvent(
                with: .leftMouseDown, location: window.mouseLocationOutsideOfEventStream, modifierFlags: [], timestamp: ProcessInfo.processInfo.systemUptime,
                windowNumber: window.windowNumber, context: nil, eventNumber: 0, clickCount: 1, pressure: 1) { window.performDrag(with: e) }
            if plan.finish, let up = NSEvent.mouseEvent(
                with: .leftMouseUp, location: window.mouseLocationOutsideOfEventStream, modifierFlags: [], timestamp: ProcessInfo.processInfo.systemUptime,
                windowNumber: window.windowNumber, context: nil, eventNumber: 0, clickCount: 1, pressure: 0) { window.sendEvent(up) }
        }
    }

    func onMain<T>(_ work: @escaping () -> T) -> T { DispatchQueue.main.sync(execute: work) }

    @discardableResult
    func js(_ code: String) -> String {
        let done = DispatchSemaphore(value: 0)
        var out = ""
        DispatchQueue.main.async {
            self.web.evaluateJavaScript(code) { value, error in
                out = error.map { "HATA \($0)" } ?? "\(value ?? "")"
                done.signal()
            }
        }
        done.wait()
        return out
    }

    /// Çift tık: 70 ms basılı, 80 ms arayla; sayfanın gördükleri.
    func doubleClicks(_ height: CGFloat) {
        for (name, drag, event, finish) in doubles {
            now = Case(name: name, level: 0, active: true, event: event, delay: 0.005, finish: finish)
            onMain {
                self.window.level = NSWindow.Level(rawValue: 0)
                self.window.setFrameOrigin(NSPoint(x: 400, y: 200))
                self.window.orderFrontRegardless()
                NSApp.activate(ignoringOtherApps: true)
                self.window.makeKey()
            }
            pause(0.7)
            js("kip = '\(drag)'; olaylar.length = 0; 0")
            let was = onMain { self.window.frame }
            let p = CGPoint(x: was.minX + 206, y: height - was.maxY + 19)
            for i in 0...6 { mouse(.mouseMoved, CGPoint(x: p.x - CGFloat(6 - i) * 4, y: p.y)); pause(0.02) }
            pause(0.3)
            for n in 1...2 {
                mouse(.leftMouseDown, p, clicks: Int64(n))
                pause(0.07)
                mouse(.leftMouseUp, p, clicks: Int64(n))
                pause(0.08)
            }
            pause(0.5)
            let seen = js("olaylar.join(' ')")
            say("çift tık · \(seen.contains("down2") && seen.contains("up2") ? "✓" : "✗") \(name), \(event.rawValue): sayfa \(seen.isEmpty ? "hiçbir şey" : seen) gördü")
        }
    }

    /// Bir işten sonra sayfanın ortasına düz bir basış: `pointerdown` geliyor mu? (Çizim onunla başlıyor.)
    func pressAfter(_ what: String, _ height: CGFloat) {
        js("kip = 'yok'; olaylar.length = 0; 0")
        let f = onMain { self.window.frame }
        let p = CGPoint(x: f.minX + 120, y: height - f.maxY + 250)
        for i in 0...6 { mouse(.mouseMoved, CGPoint(x: p.x - CGFloat(6 - i) * 4, y: p.y)); pause(0.02) }
        pause(0.15)
        mouse(.leftMouseDown, p)
        pause(0.08)
        mouse(.leftMouseUp, p)
        pause(0.3)
        let seen = js("olaylar.join(' ')")
        say("sonraki basış · \(seen.contains("pointerdown") ? "✓" : "✗ pointerdown YOK") \(what): sayfa \(seen.isEmpty ? "hiçbir şey" : seen) gördü")
    }

    /// Sağ tık menüsü açılıp Esc ile kapanınca.
    func pressAfterMenu(_ height: CGFloat) {
        js("kip = 'yok'; olaylar.length = 0; 0")
        let f = onMain { self.window.frame }
        let p = CGPoint(x: f.minX + 100, y: height - f.maxY + 200)
        mouse(.mouseMoved, p)
        pause(0.2)
        for type in [CGEventType.rightMouseDown, .rightMouseUp] {
            CGEvent(mouseEventSource: source, mouseType: type, mouseCursorPosition: p, mouseButton: .right)?.post(tap: .cghidEventTap)
            pause(0.07)
        }
        pause(0.6)
        for down in [true, false] { CGEvent(keyboardEventSource: source, virtualKey: 53, keyDown: down)?.post(tap: .cghidEventTap); pause(0.05) }
        pause(0.4)
        say("sağ tık · sayfa \(js("olaylar.join(' ')")) gördü")
        pressAfter("sağ tık menüsü Esc ile kapanınca", height)
    }

    func run() {
        pause(1)
        let height = CGDisplayBounds(CGMainDisplayID()).height
        doubleClicks(height)
        pressAfter("hiçbir şeyden sonra", height)
        pressAfterMenu(height)
        for plan in cases + onMove {
            now = plan
            js("kip = '\(plan.onMove ? "kipirdayinca" : "basista")'; olaylar.length = 0; 0")
            seen = "sayfa basışı görmedi"
            onMain {
                self.web.takesFirst = plan.first
                self.window.orderOut(nil)
                self.window.setFrameOrigin(NSPoint(x: 400, y: 200))
                self.window.level = NSWindow.Level(rawValue: plan.level)
                self.window.orderFrontRegardless()
                NSApp.activate(ignoringOtherApps: true)
                self.window.makeKey()
            }
            pause(0.5)
            if !plan.active {
                onMain { _ = NSWorkspace.shared.runningApplications.first { $0.bundleIdentifier == "com.apple.finder" }?.activate(options: [.activateIgnoringOtherApps]) }
                pause(0.5)
                onMain { self.window.orderFrontRegardless() }
                pause(0.2)
            }
            let was = onMain { self.window.frame }
            let p = CGPoint(x: was.minX + 206, y: height - was.maxY + 19)
            for i in 0...6 { mouse(.mouseMoved, CGPoint(x: p.x - CGFloat(6 - i) * 4, y: p.y)); pause(0.02) }
            pause(0.2)
            mouse(.leftMouseDown, p)
            pause(plan.wait)
            if plan.released {
                mouse(.leftMouseUp, p)
                pause(0.25)
            }
            for i in 1...14 {
                let t = CGFloat(i) / 14
                mouse(plan.released ? .mouseMoved : .leftMouseDragged, CGPoint(x: p.x - 120 * t, y: p.y + 60 * t))
                pause(0.02)
            }
            pause(0.3)
            let stuck = onMain { self.window.frame } // yapıştıysa bir tıkla bırakılır
            mouse(.leftMouseUp, CGPoint(x: p.x - 120, y: p.y + 60))
            pause(0.4)
            if plan.released {
                let d = (Int(stuck.minX - was.minX), Int(was.minY - stuck.minY))
                defer { pressAfter("\(plan.name), \(plan.event.rawValue)", height) }
                say("taşıma · \(d == (0, 0) ? "✓ yapışmadı" : "✗ İMLECE YAPIŞTI") \(plan.name), \(plan.event.rawValue): imleç -120,+60 gitti, pencere \(d.0),\(d.1) · \(seen)")
                continue
            }
            let after = onMain { self.window.frame }
            let moved = (Int(after.minX - was.minX), Int(was.minY - after.minY))
            let good = abs(moved.0 + 120) <= 14 && abs(moved.1 - 60) <= 14
            say("taşıma · \(good ? "✓" : "✗") \(plan.name), \(plan.event.rawValue): istenen -120,+60, olan \(moved.0),\(moved.1) · \(seen)")
            if plan.event == .made { say("    o sırada sayfa: \(js("olaylar.join(' ')"))") }
            if plan.event == .made, plan.active { pressAfter("\(plan.name), \(plan.event.rawValue)", height) }
        }
        exit(0)
    }
}

let application = NSApplication.shared
application.setActivationPolicy(.accessory)
let runner = Runner()
application.delegate = runner
DispatchQueue.main.asyncAfter(deadline: .now() + 90) { say("✗ taşıma: süre doldu"); exit(1) }
application.run()
