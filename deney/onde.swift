// Kullanıcının önünde duran uygulamanın yerine geçer: yazı alanı olan bir pencere, istenirse
// tam ekran (kendi masaüstünde) ya da tekerlekle kayan bir sayfa. Durumunu saniyede on kez dosyaya
// yazıyor; driver.swift odağın kaçıp kaçmadığını, yapıştırılan metnin gelip gelmediğini ve
// içeriğin ekrandaki yerini oradan okuyor.
//
// --full-screen, --second-display, --text <pencerede hazır duracak yazı>, --page <sayfa.png>
import AppKit

let arguments = CommandLine.arguments
func option(_ name: String) -> String? {
    arguments.firstIndex(of: name).flatMap { $0 + 1 < arguments.count ? arguments[$0 + 1] : nil }
}

/// Kayan sayfa (bkz. scroll-page.mjs): üst çubuğu sabit, kalanı altından kayıyor.
final class PageView: NSView {
    let image: CGImage
    let bar: CGFloat = 40
    let step: CGFloat = 40
    var scrolled: CGFloat = 0

    init(_ path: String) {
        let file = CGImageSourceCreateWithURL(URL(fileURLWithPath: path) as CFURL, nil)!
        image = CGImageSourceCreateImageAtIndex(file, 0, nil)!
        super.init(frame: .zero)
    }
    required init?(coder: NSCoder) { nil }

    override var isFlipped: Bool { true }
    override var isOpaque: Bool { true }
    override var acceptsFirstResponder: Bool { true }

    override func scrollWheel(with event: NSEvent) {
        let moved = scrolled - (event.scrollingDeltaY * step).rounded()
        scrolled = min(max(0, moved), CGFloat(image.height) - bounds.height)
        needsDisplay = true
    }

    override func draw(_ dirtyRect: NSRect) {
        guard let context = NSGraphicsContext.current?.cgContext else { return }
        context.interpolationQuality = .none
        /// Sayfanın `top`tan başlayan `height` satırı, pencerenin `y`sine.
        func put(_ top: CGFloat, _ height: CGFloat, at y: CGFloat) {
            let rows = CGRect(x: 0, y: top, width: CGFloat(image.width), height: height)
            guard let part = image.cropping(to: rows) else { return }
            context.saveGState()
            context.translateBy(x: 0, y: y + height) // CGImage aşağıdan yukarı çiziliyor
            context.scaleBy(x: 1, y: -1)
            context.draw(part, in: CGRect(origin: .zero, size: rows.size))
            context.restoreGState()
        }
        put(0, bar, at: 0)
        put(bar + scrolled, bounds.height - bar, at: bar)
    }
}

final class FrontApp: NSObject, NSApplicationDelegate {
    var window: NSWindow!
    var text: NSTextView?
    var losses = 0
    var magnified = 0.0 // iki parmakla büyütme: gelenlerin toplamı
    var magnifyEvents = 0

    /// Yapıştırılan resimler.
    var images: Int {
        guard let storage = text?.textStorage else { return 0 }
        var n = 0
        storage.enumerateAttribute(.attachment, in: NSRange(location: 0, length: storage.length)) { value, _, _ in
            if value != nil { n += 1 }
        }
        return n
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        // Cmd+V'yi AppKit menüden buluyor; menüsüz uygulamada yapıştırma çalışmaz.
        let menu = NSMenu()
        let appItem = NSMenuItem()
        appItem.submenu = NSMenu(title: "FrontApp")
        menu.addItem(appItem)
        let editItem = NSMenuItem()
        let edit = NSMenu(title: "Edit")
        edit.addItem(withTitle: "Paste", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
        editItem.submenu = edit
        menu.addItem(editItem)
        NSApp.mainMenu = menu

        window = NSWindow(
            contentRect: NSRect(x: 60, y: 60, width: 900, height: 560),
            styleMask: [.titled, .closable, .miniaturizable, .resizable],
            backing: .buffered,
            defer: false)
        window.title = "Sinama penceresi"
        window.collectionBehavior = [.fullScreenPrimary]
        window.isReleasedWhenClosed = false
        if let page = option("--page") {
            window.contentView = PageView(page)
            // En üste: seçimin altındaki düğmeler Dock'un üstüne gelirse Dock, simgenin adını
            // pencerenin üstünde gösterip bırakıyor ve etiket yakalanan resme giriyor.
            window.setFrameTopLeftPoint(NSPoint(x: 60, y: NSScreen.screens[0].visibleFrame.maxY))
        } else {
            let scroll = NSTextView.scrollableTextView()
            let field = scroll.documentView as! NSTextView
            field.isRichText = arguments.contains("--rich")
            field.importsGraphics = arguments.contains("--rich")
            field.isContinuousSpellCheckingEnabled = false // kırmızı alt çizgi, çizimin kırmızısıyla karışmasın
            field.font = NSFont.systemFont(ofSize: 26)
            if let ready = option("--text") { field.string = "\n" + ready } // başlık çubuğundan uzakta, ikinci satırda
            window.contentView = scroll
            text = field
        }
        if arguments.contains("--second-display"), NSScreen.screens.count > 1 {
            let s = NSScreen.screens[1].visibleFrame
            window.setFrame(
                NSRect(x: s.minX + 60, y: s.minY + 60, width: min(900, s.width - 120), height: min(560, s.height - 120)),
                display: true)
        }
        window.makeKeyAndOrderFront(nil)
        window.makeFirstResponder(text ?? window.contentView)
        NSApp.activate(ignoringOtherApps: true)

        if arguments.contains("--full-screen") {
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.8) { self.window.toggleFullScreen(nil) }
        }
        NSEvent.addLocalMonitorForEvents(matching: [.magnify]) { event in
            self.magnified += Double(event.magnification)
            self.magnifyEvents += 1
            return event
        }
        Timer.scheduledTimer(withTimeInterval: 0.1, repeats: true) { _ in self.writeState() }
    }

    func applicationDidResignActive(_ notification: Notification) { losses += 1 }

    func writeState() {
        let content = window.contentView!
        let area = window.convertToScreen(content.convert(content.bounds, to: nil))
        let top = NSScreen.screens[0].frame.maxY - area.maxY // fare olayları yukarıdan sayıyor
        let state: [String: Any] = [
            "active": NSApp.isActive,
            "key": window.isKeyWindow,
            "fullScreen": window.styleMask.contains(.fullScreen),
            "text": text?.string ?? "",
            "losses": losses,
            "magnified": magnified,
            "magnifyEvents": magnifyEvents,
            "images": images,
            "view": [area.minX, top, area.width, area.height],
        ]
        if let data = try? JSONSerialization.data(withJSONObject: state) {
            try? data.write(to: URL(fileURLWithPath: "/tmp/copyboard-e2e-front.json"), options: .atomic)
        }
    }
}

let application = NSApplication.shared
application.setActivationPolicy(.regular)
let delegate = FrontApp()
application.delegate = delegate
application.run()
