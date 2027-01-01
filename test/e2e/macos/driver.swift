// CopyBoard'un macOS paketini DIŞARIDAN dener: gerçek tuş ve fare olayları; sonuç pencere
// listesinden, ekran görüntüsünden, panodan ve öndeki uygulamanın durumundan okunuyor.
// Uygulamanın içinde sınama kodu yok.
//
// Sıra kullanıcının yaşadığı sıra: kurulu sürüm açılıyor, kendini yeni sürüme güncelliyor,
// sonra yeni sürüm kullanılıyor.
//
// Pencereler boyutlarından tanınıyor (run.sh onları Rust kaynağından okuyup veriyor),
// düğmeler sayfadaki kimliklerinden. Bildirim penceresi erişilebilirlik ağacında yok; onun
// yazıları ve düğmeleri ekran görüntüsünden okunuyor.
//
// Kullanım (run.sh çağırıyor):
//   driver <CopyBoard.app> <FrontApp.app> <sonuç klasörü> <kurulu sürüm> <yeni sürüm>
import AVFoundation
import AppKit
import ApplicationServices
import CoreGraphics
import Foundation
import Vision

let arguments = CommandLine.arguments
let app = arguments[1]
let frontApp = arguments[2]
let output = arguments[3]
let oldVersion = arguments[4]
let newVersion = arguments[5]
let environment = ProcessInfo.processInfo.environment

let bundleId = "com.nurullahyayan.copyboard.tauri"
let logPath = NSHomeDirectory() + "/Library/Logs/\(bundleId)/copyboard.log"
let dataDir = NSHomeDirectory() + "/Library/Application Support/\(bundleId)"
let videosDir = dataDir + "/videos"
let frontStatePath = "/tmp/copyboard-e2e-front.json"

// ── Sonuçlar ─────────────────────────────────────────────────────────────────

var checks: [[String: Any]] = []
let startedAt = Date()

func say(_ text: String) {
    print(String(format: "[%6.1f] ", Date().timeIntervalSince(startedAt)) + text)
    fflush(stdout)
}

func check(_ ok: Bool, _ what: String) {
    checks.append(["ok": ok, "what": what])
    say((ok ? "✓ " : "✗ ") + what)
}

/// Sonucu yazar ve biter. `results.json` yalnız burada oluşuyor: yoksa sınama yarıda kalmıştır.
func finish() -> Never {
    check(appPid() == pid && pid != 0, "sınama boyunca çökmedi")
    let log = appLog()
    check(!log.contains("panele çevrilemedi"), "günlükte \"panele çevrilemedi\" uyarısı yok")
    check(!log.contains("Space'inde değil"), "günlükte \"kullanıcının Space'inde değil\" uyarısı yok")
    run("/bin/kill", ["\(pid)"])
    run("/usr/bin/pkill", ["-x", "FrontApp"])
    if secondDisplay.isRunning { secondDisplay.terminate() }
    let failed = checks.filter { !($0["ok"] as! Bool) }
    say("SONUÇ: \(checks.count - failed.count)/\(checks.count)")
    for f in failed { say("  ✗ \(f["what"] ?? "")") }
    let json = try! JSONSerialization.data(withJSONObject: checks, options: [.prettyPrinted])
    try! json.write(to: URL(fileURLWithPath: output + "/results.json"))
    exit(0)
}

// ── Beklemek, komut çalıştırmak ──────────────────────────────────────────────

func pause(_ seconds: Double) { Thread.sleep(forTimeInterval: seconds) }

@discardableResult
func waitFor(_ seconds: Double, _ condition: () -> Bool) -> Bool {
    let end = Date().addingTimeInterval(seconds)
    while Date() < end {
        if condition() { return true }
        pause(0.05)
    }
    return condition()
}

@discardableResult
func run(_ path: String, _ arguments: [String]) -> (ok: Bool, text: String) {
    let process = Process()
    process.executableURL = URL(fileURLWithPath: path)
    process.arguments = arguments
    let pipe = Pipe()
    process.standardOutput = pipe
    process.standardError = pipe
    do { try process.run() } catch { return (false, "çalışmadı: \(error)") }
    let data = pipe.fileHandleForReading.readDataToEndOfFile()
    process.waitUntilExit()
    return (process.terminationStatus == 0, String(data: data, encoding: .utf8) ?? "")
}

func copy(_ text: String) { run("/bin/bash", ["-c", "printf '%s' '\(text)' | pbcopy"]) }

// ── Uygulamanın durumu ───────────────────────────────────────────────────────

var pid: pid_t = 0

func appPid() -> pid_t? {
    run("/usr/bin/pgrep", ["-f", app + "/Contents/MacOS/"]).text.split(separator: "\n").first.flatMap { pid_t($0) }
}

func appLog() -> String { (try? String(contentsOfFile: logPath, encoding: .utf8)) ?? "" }
func count(_ text: String) -> Int { appLog().components(separatedBy: text).count - 1 }

func bundleVersion() -> String {
    run("/usr/libexec/PlistBuddy", ["-c", "Print :CFBundleShortVersionString", app + "/Contents/Info.plist"]).text
        .trimmingCharacters(in: .whitespacesAndNewlines)
}

/// macOS izinleri buna bağlıyor; güncellemeyle değişirse kullanıcının izinleri sıfırlanır.
func designatedRequirement() -> String {
    run("/usr/bin/codesign", ["-d", "-r-", app]).text
        .split(separator: "\n").first { $0.hasPrefix("designated") }.map(String.init) ?? ""
}

/// Öndeki uygulamanın (front-app.swift) saniyede on kez yazdığı durum.
func front() -> [String: Any] {
    guard let data = FileManager.default.contents(atPath: frontStatePath),
          let state = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return [:] }
    return state
}
func frontText() -> String { front()["text"] as? String ?? "" }
func frontLosses() -> Int { front()["losses"] as? Int ?? -1 }
func frontHasFocus() -> Bool { (front()["active"] as? Bool ?? false) && (front()["key"] as? Bool ?? false) }
func frontIsFullScreen() -> Bool { front()["fullScreen"] as? Bool ?? false }

// ── Pencereler ───────────────────────────────────────────────────────────────

struct Window {
    let owner: String
    let pid: pid_t
    let layer: Int
    let rect: CGRect
}

/// Yalnız O AN bakılan masaüstünde (Space) görünen pencereler; önden arkaya.
func windows() -> [Window] {
    guard let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as? [[String: Any]] else {
        return []
    }
    return list.compactMap { d in
        guard let owner = d[kCGWindowOwnerName as String] as? String,
              let pid = d[kCGWindowOwnerPID as String] as? Int,
              let layer = d[kCGWindowLayer as String] as? Int,
              let bounds = d[kCGWindowBounds as String] as? NSDictionary,
              let rect = CGRect(dictionaryRepresentation: bounds as CFDictionary) else { return nil }
        return Window(owner: owner, pid: pid_t(pid), layer: layer, rect: rect)
    }
}

/// Ana ekran. Hesaplanan: ikinci ekran bağlanınca çözünürlüğü değişiyor.
var screen: CGRect { CGDisplayBounds(CGMainDisplayID()) }

func displays() -> [CGRect] {
    var n: UInt32 = 0
    CGGetActiveDisplayList(0, nil, &n)
    var ids = [CGDirectDisplayID](repeating: 0, count: Int(n))
    CGGetActiveDisplayList(n, &ids, &n)
    return ids.map { CGDisplayBounds($0) }
}

/// "300x380" → boyut. run.sh veriyor.
func size(_ name: String) -> CGSize {
    let parts = (environment[name] ?? "").split(separator: "x").compactMap { Double($0) }
    guard parts.count == 2 else { fatalError("\(name) verilmedi") }
    return CGSize(width: parts[0], height: parts[1])
}
let pickerSize = size("PICKER_SIZE")
let mainSize = size("MAIN_SIZE")
let toastSize = size("TOAST_SIZE")

func appWindow(_ matches: (CGRect) -> Bool) -> CGRect? {
    windows().first { $0.pid == pid && matches($0.rect) }?.rect
}
func has(_ rect: CGRect, _ size: CGSize) -> Bool {
    abs(rect.width - size.width) < 2 && abs(rect.height - size.height) < 2
}
func picker() -> CGRect? { appWindow { has($0, pickerSize) } }
func mainWindow() -> CGRect? { appWindow { has($0, mainSize) } }
/// Bildirim yüksekliğini içeriğine göre alıyor (en çok 400, bkz. windows/toast.rs).
func toast() -> CGRect? { appWindow { abs($0.width - toastSize.width) < 2 && $0.height <= 400 } }
/// O ekranı kaplayan seçim penceresi.
func overlay(_ area: CGRect) -> CGRect? {
    appWindow { $0.width >= area.width - 1 && $0.height >= area.height - 60 && area.contains(center($0)) }
}

func center(_ r: CGRect) -> CGPoint { CGPoint(x: r.midX, y: r.midY) }

func listWindows(_ title: String) {
    say(title)
    for w in windows().prefix(14) {
        say("    \(w.owner) pid=\(w.pid) katman=\(w.layer) (\(Int(w.rect.minX)),\(Int(w.rect.minY))) \(Int(w.rect.width))x\(Int(w.rect.height))")
    }
}

// ── Tuş ve fare ──────────────────────────────────────────────────────────────

let source = CGEventSource(stateID: .hidSystemState)

enum Key {
    static let v: CGKeyCode = 9
    static let two: CGKeyCode = 19
    static let four: CGKeyCode = 21
    static let nine: CGKeyCode = 25
    static let eight: CGKeyCode = 28
    static let zero: CGKeyCode = 29
    static let enter: CGKeyCode = 36
    static let esc: CGKeyCode = 53
}

func press(_ key: CGKeyCode, _ flags: CGEventFlags = []) {
    for down in [true, false] {
        let e = CGEvent(keyboardEventSource: source, virtualKey: key, keyDown: down)
        e?.flags = flags
        e?.post(tap: .cghidEventTap)
        pause(0.06)
    }
}

func mouse(_ type: CGEventType, _ p: CGPoint) {
    let e = CGEvent(mouseEventSource: source, mouseType: type, mouseCursorPosition: p, mouseButton: .left)
    e?.flags = []
    e?.post(tap: .cghidEventTap)
}

/// İmleci götürür, bir insan kadar bekler, BİR KEZ tıklar. Düğme, imleç o anda neredeyse orada
/// bırakılıyor: "Başlat" basılınca imleci kaydırılacak bölgeye taşıyor, `p`de bırakmak onu geri
/// götürürdü (gerçek farede bırakma imleci taşımaz) ve uygulama kaydıramazdı.
func click(_ p: CGPoint) {
    mouse(.mouseMoved, p)
    pause(0.3)
    mouse(.leftMouseDown, p)
    pause(0.07)
    mouse(.leftMouseUp, CGEvent(source: nil)?.location ?? p)
}

func drag(_ from: CGPoint, _ to: CGPoint) {
    mouse(.mouseMoved, from)
    pause(0.2)
    mouse(.leftMouseDown, from)
    for i in 1...12 {
        let t = CGFloat(i) / 12
        mouse(.leftMouseDragged, CGPoint(x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t))
        pause(0.03)
    }
    pause(0.2) // bırakmadan önce duruyor: sayfa son adımı bir kare sonra işliyor
    mouse(.leftMouseUp, to)
}

/// Ekranın içindeki oransal nokta.
func at(_ x: CGFloat, _ y: CGFloat, of area: CGRect) -> CGPoint {
    CGPoint(x: area.minX + area.width * x, y: area.minY + area.height * y)
}

// ── Ekran görüntüsü ve üstündeki yazılar ─────────────────────────────────────

var shots = 0
@discardableResult
func screenshot(_ name: String, display: Int = 1) -> String {
    shots += 1
    let path = String(format: "%@/%02d-%@.png", output, shots, name.replacingOccurrences(of: " ", with: "-"))
    let result = run("/usr/sbin/screencapture", ["-x", "-D", "\(display)", path])
    if !FileManager.default.fileExists(atPath: path) { say("ekran görüntüsü alınamadı: \(result.text)") }
    return path
}

struct Text {
    let candidate: VNRecognizedText
    let region: CGRect
    let box: CGRect

    /// Görüntünün oransal kutusu → ekran noktaları.
    static func onScreen(_ b: CGRect, _ region: CGRect) -> CGRect {
        CGRect(
            x: region.minX + b.minX * region.width,
            y: region.minY + (1 - b.maxY) * region.height,
            width: b.width * region.width,
            height: b.height * region.height)
    }
}

/// Bölgedeki yazılar. Arayüz yazıları küçük; büyütülmeden okunmuyor.
func texts(_ path: String, in region: CGRect, of area: CGRect? = nil) -> [Text] {
    let area = area ?? screen
    guard let file = CGImageSourceCreateWithURL(URL(fileURLWithPath: path) as CFURL, nil),
          let full = CGImageSourceCreateImageAtIndex(file, 0, nil) else { return [] }
    let scale = CGFloat(full.width) / area.width
    let crop = CGRect(
        x: (region.minX - area.minX) * scale, y: (region.minY - area.minY) * scale,
        width: region.width * scale, height: region.height * scale).integral
    guard let part = full.cropping(to: crop) else { return [] }
    let zoom = max(1, 3 / scale)
    let w = Int(CGFloat(part.width) * zoom)
    let h = Int(CGFloat(part.height) * zoom)
    guard let context = CGContext(
        data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: 0,
        space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return [] }
    context.interpolationQuality = .high
    context.draw(part, in: CGRect(x: 0, y: 0, width: w, height: h))
    guard let image = context.makeImage() else { return [] }
    let request = VNRecognizeTextRequest()
    request.recognitionLevel = .accurate
    request.usesLanguageCorrection = false
    let languages = (try? request.supportedRecognitionLanguages()) ?? ["en-US"]
    request.recognitionLanguages = languages.contains("tr-TR") ? ["tr-TR", "en-US"] : ["en-US"]
    do { try VNImageRequestHandler(cgImage: image, options: [:]).perform([request]) } catch {
        say("yazı okunamadı: \(error)")
        return []
    }
    return (request.results ?? []).compactMap { result in
        guard let best = result.topCandidates(1).first else { return nil }
        return Text(candidate: best, region: region, box: Text.onScreen(result.boundingBox, region))
    }
}

func find(_ text: String, in list: [Text]) -> CGRect? {
    for t in list {
        guard let range = t.candidate.string.range(of: text, options: [.caseInsensitive, .diacriticInsensitive]) else { continue }
        if let box = try? t.candidate.boundingBox(for: range) { return Text.onScreen(box.boundingBox, t.region) }
        return t.box
    }
    return nil
}

func joined(_ list: [Text]) -> String { list.map { $0.candidate.string }.joined(separator: " | ") }

// ── Erişilebilirlik ağacı: düğmenin yeri ─────────────────────────────────────

func attribute(_ e: AXUIElement, _ name: String) -> CFTypeRef? {
    var value: CFTypeRef?
    return AXUIElementCopyAttributeValue(e, name as CFString, &value) == .success ? value : nil
}

func frame(_ e: AXUIElement) -> CGRect? {
    guard let p = attribute(e, kAXPositionAttribute), let s = attribute(e, kAXSizeAttribute),
          CFGetTypeID(p) == AXValueGetTypeID(), CFGetTypeID(s) == AXValueGetTypeID() else { return nil }
    var origin = CGPoint.zero
    var size = CGSize.zero
    AXValueGetValue(unsafeBitCast(p, to: AXValue.self), .cgPoint, &origin)
    AXValueGetValue(unsafeBitCast(s, to: AXValue.self), .cgSize, &size)
    return CGRect(origin: origin, size: size)
}

/// Uygulamanın düğmeleri: sayfadaki kimlik (WebKit `AXDOMIdentifier` ile veriyor) → yer.
func buttons() -> [(id: String, rect: CGRect)] {
    var found: [(id: String, rect: CGRect)] = []
    var visited = 0
    func walk(_ e: AXUIElement, _ depth: Int) {
        visited += 1
        if depth > 40 || visited > 4000 { return }
        if let role = attribute(e, kAXRoleAttribute) as? String, role == kAXButtonRole || role == kAXCheckBoxRole,
           let rect = frame(e), rect.width > 0 {
            found.append((id: attribute(e, "AXDOMIdentifier") as? String ?? "", rect: rect))
        }
        for child in (attribute(e, kAXChildrenAttribute) as? [AXUIElement]) ?? [] { walk(child, depth + 1) }
    }
    let root = AXUIElementCreateApplication(pid)
    AXUIElementSetMessagingTimeout(root, 3)
    walk(root, 0)
    return found
}

func button(_ id: String, _ seconds: Double = 0) -> CGRect? {
    var rect: CGRect?
    waitFor(seconds) {
        rect = buttons().first { $0.id == id }?.rect
        return rect != nil
    }
    if rect == nil && seconds > 0 { say("\(id) yok; düğmeler: " + buttons().map { "\($0.id) \($0.rect)" }.joined(separator: "; ")) }
    return rect
}

// ── Öndeki uygulama ──────────────────────────────────────────────────────────

func openFront(fullScreen: Bool, onSecond: Bool = false, text: String = "", page: String = "") {
    run("/usr/bin/pkill", ["-x", "FrontApp"])
    pause(1)
    try? FileManager.default.removeItem(atPath: frontStatePath)
    run("/usr/bin/open", ["-n", "-a", frontApp, "--args"]
        + (fullScreen ? ["--full-screen"] : []) + (onSecond ? ["--second-display"] : [])
        + (text.isEmpty ? [] : ["--text", text]) + (page.isEmpty ? [] : ["--page", page]))
    let ready = waitFor(15) { frontHasFocus() && (!fullScreen || frontIsFullScreen()) }
    pause(1.5) // masaüstü geçiş animasyonu
    say("öndeki uygulama: hazır=\(ready) tam ekran=\(frontIsFullScreen()) odak=\(frontHasFocus())")
}

// ── Sınamalar ────────────────────────────────────────────────────────────────

let copiedBeforeUpdate = "guncellemeden once kopyalandi"

/// Kurulu sürüm yeni sürümü öneriyor, "Güncelle"ye basılıyor, uygulama yeni sürümle geri
/// geliyor. Düğmenin kimliği KURULU sürümünki: o pencere değişirse bir sonraki yayında güncellenir.
func updateFromInstalled() -> Bool {
    run("/usr/bin/open", ["-n", "-a", app, "--args", "--hidden"])
    check(waitFor(20) { appPid() != nil }, "\(oldVersion) açıldı")
    pid = appPid() ?? 0
    let requirement = designatedRequirement()
    pause(3) // pano izleyicisi başlasın
    copy(copiedBeforeUpdate)

    // Uygulama açılıştan 5 sn sonra kanalı okuyup pencereyi kendisi açıyor.
    let offered = waitFor(60) { button("updateBtn") != nil }
    pause(1)
    let seen = texts(screenshot("guncelleme-penceresi"), in: screen)
    say("ekranda yazan: \(joined(seen))")
    check(offered && find(newVersion, in: seen) != nil, "\(oldVersion) açılışta \(newVersion) güncellemesini önerdi")
    guard let update = button("updateBtn") else {
        listWindows("güncelleme penceresi yok")
        return false
    }
    let oldPid = pid
    click(center(update))
    pause(2)
    screenshot("indiriliyor")
    // Paketi reddederse (imza tutmadı, yerine yazamadı) nedenini günlüğe yazıyor; beklenmesin.
    func refused() -> String? {
        appLog().split(separator: "\n").last { $0.contains("güncelleme indirilemedi") || $0.contains("güncelleme kurulamadı") }
            .map(String.init)
    }
    waitFor(180) { appLog().contains("sürüm \(newVersion) · binary") || refused() != nil }
    let reopened = appLog().contains("sürüm \(newVersion) · binary")
    let why = reopened ? "" : refused().map { " (\($0))" } ?? ""
    check(reopened, "güncelleme indi, imzası doğrulandı, uygulama \(newVersion) olarak yeniden açıldı\(why)")
    if !reopened { return false }
    waitFor(10) { (appPid() ?? oldPid) != oldPid }
    pid = appPid() ?? 0
    pause(8)
    check(bundleVersion() == newVersion, "diskteki paket artık \(bundleVersion())")
    check(appPid() == pid && pid != 0, "\(newVersion) 8 saniye sonra hâlâ çalışıyor")
    check(button("updateBtn") == nil, "\(newVersion) yeniden güncelleme önermiyor")

    let requests = (try? String(contentsOfFile: environment["STAND_IN_LOG"] ?? "", encoding: .utf8)) ?? ""
    check(
        requests.contains("200 GET /NYAYAN/CopyBoard/releases/download/tauri-v\(newVersion)/CopyBoard_\(newVersion)_"),
        "paket, yayınlanacağı adresten indi")
    let now = designatedRequirement()
    say(now)
    check(now == requirement && now.contains("certificate leaf"), "imza gereksinimi aynı: Ekran Kaydı ve Erişilebilirlik izinleri korunuyor")
    check(run("/usr/bin/codesign", ["--verify", "--deep", "--strict", app]).ok, "güncellenen paketin imzası geçerli")
    let hash = run("/usr/bin/codesign", ["-dvvv", app]).text.split(separator: "\n").first { $0.hasPrefix("CDHash=") }
    check(hash.map { $0.dropFirst("CDHash=".count) == environment["DMG_CDHASH"] ?? "" } ?? false, "DMG'deki uygulama da bunun aynısı")
    // Eklenti paketi geçici bir klasörde (0700) açıyor; öyle kalırsa başka kullanıcılar açamaz.
    let mode = run("/usr/bin/stat", ["-f", "%Lp", app]).text.trimmingCharacters(in: .whitespacesAndNewlines)
    check(mode == "755", "paketin klasör izni 755 (\(mode))")
    return true
}

/// Seçiciyi açar, ilk öğeye tıklar; metin öndeki uygulamaya gelmeli. Sonra aynı kısayol ve Esc
/// seçiciyi kapatmalı.
func quickPaste(_ place: String, _ text: String, on area: CGRect? = nil, display: Int = 1) {
    let area = area ?? screen
    copy(text)
    pause(2.5) // pano saniyede bir okunuyor
    mouse(.mouseMoved, at(0.35, 0.3, of: area))
    pause(0.3)
    let losses = frontLosses()
    let before = frontText()
    press(Key.v, [.maskCommand, .maskShift])
    let shown = waitFor(3) { picker().map { area.contains(center($0)) } ?? false }
    pause(0.4)
    screenshot("secici \(place)", display: display)
    check(shown, "\(place): Cmd+Shift+V seçiciyi bakılan ekranda gösterdi")
    if !shown { listWindows("\(place): ekrandaki pencereler") }
    check(frontHasFocus() && frontLosses() == losses, "\(place): öndeki uygulama odağını korudu")
    guard let p = picker() else {
        press(Key.esc)
        return
    }
    click(CGPoint(x: p.midX, y: p.minY + 62)) // ilk satır
    waitFor(4) { frontText() != before }
    check(frontText().contains(text), "\(place): ilk tıkta seçildi ve öndeki uygulamaya yapıştı")
    check(waitFor(2) { picker() == nil }, "\(place): seçince kapandı")

    let closers: [(String, () -> Void)] = [
        ("ikinci basış", { press(Key.v, [.maskCommand, .maskShift]) }),
        ("Esc", { press(Key.esc) }),
    ]
    for (what, close) in closers {
        press(Key.v, [.maskCommand, .maskShift])
        let open = waitFor(3) { picker() != nil }
        pause(0.3)
        close()
        check(open && waitFor(2) { picker() == nil }, "\(place): \(what) kapattı")
    }
}

func openMainWindow() {
    press(Key.v, .maskAlternate)
    check(waitFor(4) { mainWindow() != nil }, "Option+V ana pencereyi açtı")
    pause(0.8)
    let shot = screenshot("ana pencere")
    if let w = mainWindow() {
        let seen = texts(shot, in: w)
        say("ana pencerede yazan: \(joined(seen))")
        check(find(copiedBeforeUpdate, in: seen) != nil, "güncellemeden önce kopyalanan metin geçmişte duruyor")
    }
    press(Key.esc)
    check(waitFor(2) { mainWindow() == nil }, "Esc ana pencereyi kapattı")
}

/// Kısayolla seçim ekranını açar; açılmazsa düşen bir denetim yazar.
func openOverlay(_ what: String, _ key: CGKeyCode, on area: CGRect, display: Int = 1) -> Bool {
    mouse(.mouseMoved, center(area))
    pause(0.3)
    press(key, .maskAlternate)
    let shown = waitFor(8) { overlay(area) != nil }
    if !shown {
        screenshot("\(what) secim ekrani yok", display: display)
        listWindows("seçim ekranı yok")
        check(false, "\(what): seçim ekranı açıldı")
    }
    pause(1)
    return shown
}

/// macOS 15+ ilk ekran yakalamada hatırlatma çıkarabiliyor. run.sh önceden onaylıyor; yine de
/// çıkarsa burada kapansın, sınamalara karışmasın.
func passCaptureReminder() {
    guard openOverlay("ilk yakalama", Key.eight, on: screen) else { return }
    let seen = texts(screenshot("izin denetimi"), in: screen)
    if find("private window picker", in: seen) != nil || find("directly access your screen", in: seen) != nil,
       let allow = find("Allow", in: seen) {
        say("ekran kaydı hatırlatması çıktı, onaylanıyor")
        click(center(allow))
        pause(1.5)
    }
    press(Key.esc)
    check(waitFor(3) { overlay(screen) == nil }, "Esc seçim ekranını kapattı")
    pause(1)
}

func inGallery() -> Int {
    ((try? FileManager.default.contentsOfDirectory(atPath: dataDir + "/screenshots")) ?? []).filter { $0.hasSuffix(".png") }.count
}
/// "Kopyala"dan sonra: ekran kullanıcıya dönmeli, resim galeriye BİR KEZ girmeli.
func checkAfterCopy(_ what: String, _ galleryBefore: Int) {
    check(waitFor(3) { overlay(screen) == nil }, "\(what): seçim ekranı kapandı")
    pause(1)
    check(inGallery() - galleryBefore == 1, "\(what): galeriye bir kez eklendi (\(inGallery() - galleryBefore))")
}

func imageOnClipboard() -> NSBitmapImageRep? {
    let data = NSPasteboard.general.data(forType: .png) ?? NSPasteboard.general.data(forType: .tiff)
    return data.flatMap { NSBitmapImageRep(data: $0) }
}

/// Bölge seç → Kopyala: panoda tam o bölgenin resmi olmalı, karartması olmadan.
func takeScreenshot() {
    openFront(fullScreen: false)
    let before = NSPasteboard.general.changeCount
    let filed = inGallery()
    guard openOverlay("ekran görüntüsü", Key.nine, on: screen) else { return }
    drag(at(0.2, 0.3, of: screen), at(0.55, 0.6, of: screen))
    pause(0.6)
    screenshot("ekran goruntusu bolge")
    guard let copyButton = button("btn-copy", 8) else {
        check(false, "ekran görüntüsü: Kopyala düğmesi bulundu")
        press(Key.esc)
        return
    }
    click(center(copyButton))
    waitFor(6) { NSPasteboard.general.changeCount != before }
    let image = imageOnClipboard()
    let scale = CGFloat(CGDisplayCopyDisplayMode(CGMainDisplayID())?.pixelWidth ?? 0) / screen.width
    let expected = CGSize(width: screen.width * 0.35 * scale, height: screen.height * 0.3 * scale)
    let (w, h) = (image?.pixelsWide ?? 0, image?.pixelsHigh ?? 0)
    check(
        abs(CGFloat(w) - expected.width) <= 3 && abs(CGFloat(h) - expected.height) <= 3,
        "ekran görüntüsü: Kopyala, seçilen bölgeyi panoya koydu (\(w)x\(h))")
    // Bölge sınama penceresinin beyaz sayfası; seçim ekranının karartması karışsaydı gri çıkardı.
    let middle = image?.colorAt(x: w / 2, y: h / 2)?.usingColorSpace(.deviceRGB)?.brightnessComponent ?? 0
    check(middle > 0.95, String(format: "ekran görüntüsü: renkler doğru, karartma karışmamış (parlaklık %.2f)", middle))
    checkAfterCopy("ekran görüntüsü", filed)
}

/// `take` ekranın tamamını alıyor: pano ekran boyunda bir resim almalı.
func takeWholeScreen(_ what: String, _ take: () -> Bool) {
    openFront(fullScreen: false, text: what) // galeri bir öncekinin aynısı olan resmi atlıyor
    let before = NSPasteboard.general.changeCount
    let filed = inGallery()
    guard take() else { return }
    waitFor(8) { NSPasteboard.general.changeCount != before }
    let image = imageOnClipboard()
    let (w, h) = (image?.pixelsWide ?? 0, image?.pixelsHigh ?? 0)
    let mode = CGDisplayCopyDisplayMode(CGMainDisplayID())
    check(w > 0 && w == mode?.pixelWidth && h == mode?.pixelHeight, "\(what): ekranın tamamı panoda (\(w)x\(h))")
    checkAfterCopy(what, filed)
}

func takeWholeScreens() {
    takeWholeScreen("Option+Shift+0") {
        press(Key.zero, [.maskAlternate, .maskShift])
        return true
    }
    // Seçim ekranında ilk Enter bütün ekranı seçiyor, ikincisi kopyalıyor.
    takeWholeScreen("Option+9, Enter, Enter") {
        guard openOverlay("Option+9, Enter, Enter", Key.nine, on: screen) else { return false }
        press(Key.enter)
        pause(1)
        press(Key.enter)
        return true
    }
}

/// Ekrandaki yazı panoya metin olarak gelmeli: dil dosyaları pakette ve okunuyor.
func readText() {
    openFront(fullScreen: false, text: "Metin tarama 2468")
    guard openOverlay("metin okuma", Key.two, on: screen) else { return }
    guard let page = windows().first(where: { $0.owner == "FrontApp" && $0.layer == 0 })?.rect else {
        check(false, "metin okuma: sınama penceresi önde")
        press(Key.esc)
        return
    }
    let before = NSPasteboard.general.changeCount
    drag(CGPoint(x: page.minX + 3, y: page.minY + 40), CGPoint(x: page.minX + 560, y: page.minY + 130))
    waitFor(40) { NSPasteboard.general.changeCount != before }
    screenshot("metin okuma")
    let text = NSPasteboard.general.string(forType: .string) ?? ""
    check(text.contains("2468") && text.lowercased().contains("tarama"), "metin okuma: ekrandaki yazı panoya geldi (\(text.debugDescription))")
}

/// Bölge seç → Başlat: sayfayı uygulama kendisi kaydırıyor, sonuna varınca bitiriyor. Kopyalanan
/// resim, sayfanın satır satır aynısı olmalı.
func captureScrolling() {
    let what = "kaydırmalı yakalama"
    let margin = 10.0
    let page = environment["PAGE"] ?? ""
    openFront(fullScreen: false, page: page)
    guard let v = front()["view"] as? [Double], v.count == 4 else {
        check(false, "\(what): sayfa açıldı")
        return
    }
    let before = NSPasteboard.general.changeCount
    let filed = inGallery()
    let ended = count("kaydırma bitti")
    guard openOverlay(what, Key.four, on: screen) else { return }
    drag(CGPoint(x: v[0] + margin, y: v[1] + margin), CGPoint(x: v[0] + v[2] - margin, y: v[1] + v[3] - margin))
    pause(0.6)
    guard let start = button("btn-start", 8) else {
        check(false, "\(what): Başlat düğmesi bulundu")
        press(Key.esc)
        return
    }
    click(center(start))
    pause(2)
    screenshot("kaydirmali suruyor")
    let done = waitFor(60) { count("kaydırma bitti") > ended }
    let how = appLog().components(separatedBy: "kaydırma bitti: ").last?.split(separator: "\n").first ?? ""
    check(done, "\(what): kendisi kaydırdı ve bitirdi (\(done ? how : "bitmedi"))")
    pause(2) // araç çubuğu sonucun altına taşınıyor; düğmenin yeni yeri okunmalı
    let copyButton = done ? button("btn-copy", 8) : nil
    screenshot("kaydirmali sonuc")
    guard let copyButton else {
        check(false, "\(what): Kopyala düğmesi bulundu")
        press(Key.esc)
        return
    }
    click(center(copyButton))
    waitFor(30) { NSPasteboard.general.changeCount != before && toast() != nil }
    pause(0.6) // kart kayarak giriyor
    let card = toast() ?? screen
    let said = texts(screenshot("kaydirmali kopyalandi"), in: card)
    check(find("Resim Kopyaland", in: said) != nil, "\(what): \"Resim Kopyalandı\" dedi (\(joined(said)))")
    var result = (ok: false, text: "panoda resim yok")
    if let png = NSPasteboard.general.data(forType: .png) {
        let file = output + "/kaydirmali.png"
        try? png.write(to: URL(fileURLWithPath: file))
        result = run("/usr/bin/env", ["node", environment["SCROLL_PAGE"] ?? "", "compare", page, file, "\(Int(margin))"])
    }
    check(result.ok, "\(what): Kopyala, sayfanın tamamını panoya koydu (\(result.text.trimmingCharacters(in: .whitespacesAndNewlines)))")
    checkAfterCopy(what, filed)
}

/// Bir bölgeyi `seconds` saniye kaydeder; bildirim çıkınca yerini döner.
@discardableResult
func record(_ name: String, _ seconds: Double, on area: CGRect? = nil, display: Int = 1) -> CGRect? {
    let area = area ?? screen
    let saved = count("video kaydedildi")
    let started = count("kayıt motoru hazır")
    guard openOverlay(name, Key.eight, on: area, display: display) else { return nil }
    drag(at(0.2, 0.2, of: area), at(0.55, 0.55, of: area))
    pause(0.6)
    guard let start = button("btn-record", 8) else {
        check(false, "\(name): kayıt düğmesi bulundu")
        press(Key.esc)
        return nil
    }
    click(center(start))
    guard waitFor(15, { count("kayıt motoru hazır") > started }) else {
        screenshot("\(name) baslamadi", display: display)
        check(false, "\(name): kayıt başladı")
        press(Key.esc)
        return nil
    }
    pause(seconds)
    screenshot("\(name) suruyor", display: display)
    guard let stop = button("btn-stop", 5) else {
        check(false, "\(name): durdur düğmesi bulundu")
        press(Key.esc)
        return nil
    }
    click(center(stop))
    let stopped = Date()
    let done = waitFor(20) { count("video kaydedildi") > saved }
    let shown = waitFor(8) { toast().map { area.contains(center($0)) } ?? false }
    let took = String(format: "%.1f", Date().timeIntervalSince(stopped))
    check(done && shown, "\(name): kaydedildi ve bildirimi çıktı (Durdur'dan \(took) sn sonra)")
    pause(0.8) // kart kayarak giriyor
    return toast()
}

func recordVideos() {
    // Klasörde Göster
    openFront(fullScreen: false)
    if let card = record("kayıt 1", 3) {
        let seen = texts(screenshot("bildirim"), in: card)
        say("bildirimde yazan: \(joined(seen))")
        check(find("Video kaydedildi", in: seen) != nil && find("Videolar", in: seen) != nil, "bildirim: kaydedildiğini ve yerini söylüyor")
        if let folder = find("Klas", in: seen) {
            click(center(folder))
            let opened = waitFor(8) { windows().contains { $0.owner == "Finder" && $0.layer == 0 && $0.rect.height > 150 } }
            pause(1)
            screenshot("klasorde goster")
            check(opened, "Klasörde Göster: ilk tıkta Finder penceresi geldi")
            check(waitFor(3) { toast() == nil }, "Klasörde Göster: bildirim kapandı")
        } else {
            check(false, "bildirimde Klasörde Göster düğmesi var")
        }
    }

    // Oynat
    openFront(fullScreen: false)
    if let card = record("kayıt 2", 2) {
        if let play = find("Oynat", in: texts(screenshot("bildirim 2"), in: card)) {
            click(center(play))
            let opened = waitFor(12) { windows().contains { $0.owner.contains("QuickTime") && $0.layer == 0 && $0.rect.height > 100 } }
            pause(1.5)
            screenshot("oynat")
            check(opened, "Oynat: ilk tıkta oynatıcı açıldı")
        } else {
            check(false, "bildirimde Oynat düğmesi var")
        }
        run("/usr/bin/pkill", ["-x", "QuickTime Player"])
    }

    // Kartın kendisi → ana pencere, Videolar
    openFront(fullScreen: false)
    if let card = record("kayıt 3", 2) {
        let line = find("Videolar", in: texts(screenshot("bildirim 3"), in: card))
        click(center(line ?? CGRect(x: card.midX, y: card.minY + 50, width: 2, height: 2)))
        let opened = waitFor(5) { mainWindow() != nil }
        pause(1.2)
        let shot = screenshot("karta tik")
        check(opened, "karta tıklama: ana pencere açıldı")
        if let w = mainWindow() {
            let seen = texts(shot, in: w)
            say("ana pencerede yazan: \(joined(seen))")
            check(find("Bugün", in: seen) != nil, "karta tıklama: Videolar'da kaydın zamanı yazıyor")
        }
        // Pencere etkinleştiyse Esc ona gider: önce Videolar'dan çıkar, sonra kapatır.
        press(Key.esc)
        pause(0.5)
        press(Key.esc)
        check(waitFor(2) { mainWindow() == nil }, "karta tıklama: ana pencere klavyeyi aldı (Esc kapattı)")
    }

    // Hareketsiz ekran: kareler seyrek geliyor, kayıt burada kayboluyordu (A30). Arka arkaya,
    // çünkü hata her kayıtta çıkmıyordu.
    openFront(fullScreen: false)
    for i in 1...5 { record("hareketsiz kayıt \(i)", 1.7) }

    openFront(fullScreen: true)
    if record("tam ekranda kayıt", 2) != nil {
        screenshot("bildirim tam ekran")
        check(
            windows().contains { $0.owner == "FrontApp" && $0.rect.height >= screen.height - 60 },
            "tam ekranda kayıt: bildirim tam ekran uygulamanın üstünde")
    }
}

/// Dosyayı baştan sona çözer: kare sayısı, süre, damgaların sırası.
func decode(_ path: String) -> (ok: Bool, what: String) {
    let asset = AVURLAsset(url: URL(fileURLWithPath: path))
    guard let track = asset.tracks(withMediaType: .video).first, let reader = try? AVAssetReader(asset: asset) else {
        return (false, "görüntü izi yok")
    }
    let frames = AVAssetReaderTrackOutput(
        track: track, outputSettings: [kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange])
    reader.add(frames)
    reader.startReading()
    var n = 0
    var last = -1.0
    var ordered = true
    while let sample = frames.copyNextSampleBuffer() {
        if CMSampleBufferGetNumSamples(sample) == 0 { continue }
        let t = CMSampleBufferGetPresentationTimeStamp(sample).seconds
        if t <= last { ordered = false }
        last = t
        n += 1
    }
    let seconds = asset.duration.seconds
    return (
        reader.status == .completed && n > 0 && ordered && seconds > 0.5,
        String(format: "%d kare, %.2f sn, sıralı=%@", n, seconds, "\(ordered)"))
}

func checkVideoFiles() {
    let files = ((try? FileManager.default.contentsOfDirectory(atPath: videosDir)) ?? []).filter { $0.hasSuffix(".mp4") }.sorted()
    var broken = 0
    for f in files {
        let (ok, what) = decode(videosDir + "/" + f)
        say("    \(ok ? "✓" : "✗") \(f): \(what)")
        if !ok { broken += 1 }
    }
    check(broken == 0 && !files.isEmpty, "\(files.count) video dosyasının hepsi baştan sona çözülüyor")
    let lost = count("kayıt durdurulamadı")
    check(lost == 0, "hiçbir kayıt kaybolmadı (kaydedilemeyen: \(lost))")
}

/// Tam ekran uygulama ikinci ekranda; seçici en son birincide açılmıştı.
let secondDisplay = Process()
func useSecondDisplay() {
    secondDisplay.executableURL = URL(fileURLWithPath: environment["SECOND_DISPLAY"] ?? "")
    do { try secondDisplay.run() } catch { say("ikinci ekran süreci açılamadı: \(error)") }
    waitFor(12) { displays().count > 1 }
    pause(4) // uygulama ekran değişikliğini işlesin
    say("ekranlar: \(displays())")
    guard let second = displays().first(where: { $0.origin != .zero }) else {
        check(false, "ikinci ekran kuruldu")
        return
    }
    openFront(fullScreen: true, onSecond: true)
    quickPaste("ikinci ekranda tam ekran", "ikinci ekrandan", on: second, display: 2)
    if record("ikinci ekranda kayıt", 2, on: second, display: 2) != nil { screenshot("bildirim ikinci ekran", display: 2) }
    openFront(fullScreen: true)
    quickPaste("iki ekranda, birincide tam ekran", "birinci ekrandan")
}

say("ekran \(Int(screen.width))x\(Int(screen.height)); izinler: erişilebilirlik=\(AXIsProcessTrusted()) olay=\(CGPreflightPostEventAccess()) ekran=\(CGPreflightScreenCaptureAccess())")

guard updateFromInstalled() else { finish() }
// Yeni açılan uygulamanın ilk işi tam ekranın üstünde açılmak: kullanıcının bildirdiği hâl (A29).
openFront(fullScreen: true)
check(frontIsFullScreen() && frontHasFocus(), "sınama uygulaması tam ekran ve önde")
quickPaste("tam ekran", "tam ekrandan")
openFront(fullScreen: false)
quickPaste("masaüstü", "masaustunden")
openMainWindow()
// Seçici masaüstünde kullanıldıktan sonra tam ekrana geçiliyor: gündelik sıra.
openFront(fullScreen: true)
quickPaste("sonradan tam ekran", "sonradan tam ekrandan")
passCaptureReminder()
takeScreenshot()
takeWholeScreens()
readText()
captureScrolling()
recordVideos()
useSecondDisplay()
checkVideoFiles()
finish()
