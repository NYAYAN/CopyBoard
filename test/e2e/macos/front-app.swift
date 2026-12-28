// Kullanıcının önünde duran uygulamanın yerine geçer: yazı alanı olan bir pencere, istenirse
// tam ekran (kendi masaüstünde). Durumunu saniyede on kez dosyaya yazıyor; driver.swift odağın
// kaçıp kaçmadığını ve yapıştırılan metnin gelip gelmediğini oradan okuyor.
//
// --full-screen, --second-display, --text <pencerede hazır duracak yazı>
import AppKit

let arguments = CommandLine.arguments

final class FrontApp: NSObject, NSApplicationDelegate {
    var window: NSWindow!
    var text: NSTextView!
    var losses = 0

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
        let scroll = NSTextView.scrollableTextView()
        text = (scroll.documentView as! NSTextView)
        text.isRichText = false
        text.font = NSFont.systemFont(ofSize: 26)
        window.contentView = scroll
        if let i = arguments.firstIndex(of: "--text"), i + 1 < arguments.count {
            text.string = "\n" + arguments[i + 1] // başlık çubuğundan uzakta, ikinci satırda
        }
        if arguments.contains("--second-display"), NSScreen.screens.count > 1 {
            let s = NSScreen.screens[1].visibleFrame
            window.setFrame(
                NSRect(x: s.minX + 60, y: s.minY + 60, width: min(900, s.width - 120), height: min(560, s.height - 120)),
                display: true)
        }
        window.makeKeyAndOrderFront(nil)
        window.makeFirstResponder(text)
        NSApp.activate(ignoringOtherApps: true)

        if arguments.contains("--full-screen") {
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.8) { self.window.toggleFullScreen(nil) }
        }
        Timer.scheduledTimer(withTimeInterval: 0.1, repeats: true) { _ in self.writeState() }
    }

    func applicationDidResignActive(_ notification: Notification) { losses += 1 }

    func writeState() {
        let state: [String: Any] = [
            "active": NSApp.isActive,
            "key": window.isKeyWindow,
            "fullScreen": window.styleMask.contains(.fullScreen),
            "text": text.string,
            "losses": losses,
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
