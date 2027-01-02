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

enum Event: String { case current = "o anki olay", made = "kurulan basış", other = "uygulama olayı" }
struct Case { let name: String; let level: Int; let active: Bool; let event: Event; let delay: Double; var wait = 0.15; var released = false }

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

let source = CGEventSource(stateID: .hidSystemState)
func mouse(_ type: CGEventType, _ p: CGPoint) {
    let e = CGEvent(mouseEventSource: source, mouseType: type, mouseCursorPosition: p, mouseButton: .left)
    if type != .mouseMoved { e?.setIntegerValueField(.mouseEventClickState, value: 1) }
    e?.post(tap: .cghidEventTap)
}

final class Runner: NSObject, NSApplicationDelegate, WKScriptMessageHandler {
    var window: Bare!
    var now = cases[0]
    var seen = "sayfa basışı görmedi"

    func applicationDidFinishLaunching(_ note: Notification) {
        let settings = WKWebViewConfiguration()
        settings.userContentController.add(self, name: "tasi")
        let web = WKWebView(frame: NSRect(x: 0, y: 0, width: 350, height: 400), configuration: settings)
        window = Bare(contentRect: NSRect(x: 400, y: 200, width: 350, height: 400), styleMask: [.borderless], backing: .buffered, defer: false)
        window.contentView = web
        web.loadHTMLString("""
        <body style="margin:0;background:#223;color:#fff">Başlık<script>
        document.addEventListener('mousedown', (e) => { e.preventDefault(); webkit.messageHandlers.tasi.postMessage(e.detail); });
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
        }
    }

    func onMain<T>(_ work: @escaping () -> T) -> T { DispatchQueue.main.sync(execute: work) }

    func run() {
        pause(1)
        let height = CGDisplayBounds(CGMainDisplayID()).height
        for plan in cases {
            now = plan
            seen = "sayfa basışı görmedi"
            onMain {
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
                say("taşıma · \(d == (0, 0) ? "✓ yapışmadı" : "✗ İMLECE YAPIŞTI") \(plan.name), \(plan.event.rawValue): imleç -120,+60 gitti, pencere \(d.0),\(d.1) · \(seen)")
                continue
            }
            let after = onMain { self.window.frame }
            let moved = (Int(after.minX - was.minX), Int(was.minY - after.minY))
            let good = abs(moved.0 + 120) <= 14 && abs(moved.1 - 60) <= 14
            say("taşıma · \(good ? "✓" : "✗") \(plan.name), \(plan.event.rawValue): istenen -120,+60, olan \(moved.0),\(moved.1) · \(seen)")
        }
        exit(0)
    }
}

let application = NSApplication.shared
application.setActivationPolicy(.accessory)
let runner = Runner()
application.delegate = runner
DispatchQueue.main.asyncAfter(deadline: .now() + 60) { say("✗ taşıma: süre doldu"); exit(1) }
application.run()
