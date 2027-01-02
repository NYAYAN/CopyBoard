
// ═════ GÖRÜNTÜLEYİCİ DENEMESİ (geçici) ═══════════════════════════════════════════════════
// deney.sh bunu driver.swift'in işlevlerinin altına ekliyor; oradaki sıra koşmuyor.
//
// Kullanım: surucu <CopyBoard.app> <FrontApp.app> <sonuç klasörü> <aşama> <sürüm>
//   yazi  3.3.1: çizerken düğme yazıları maviye boyanıyor mu (düzeltilmiş hata; karşı deneme)
//   menu  3.4.0: sağ tıkta menü çıkıyor mu, işaretli pencere taşınıyor mu (karşı deneme)
//   tam   sekiz madde, sonra görüntüleyicinin öbür araçları
//   tasi  yalnız iki pencerenin üst çubuğundan taşınması

let stageName = oldVersion
let version = newVersion

extension Key {
    static let a: CGKeyCode = 0
    static let s: CGKeyCode = 1
    static let z: CGKeyCode = 6
    static let c: CGKeyCode = 8
    static let delete: CGKeyCode = 51
    static let shift: CGKeyCode = 56
    static let left: CGKeyCode = 123
    static let right: CGKeyCode = 124
}

func saveChecks() {
    guard let json = try? JSONSerialization.data(withJSONObject: checks, options: [.prettyPrinted]) else { return }
    try? json.write(to: URL(fileURLWithPath: output + "/results.json"))
}

func near(_ a: CGFloat, _ b: CGFloat, _ slack: CGFloat = 3) -> Bool { abs(a - b) <= slack }

func show(_ r: CGRect?) -> String {
    guard let r = r else { return "yok" }
    return String(format: "(%.0f,%.0f) %.0fx%.0f", r.minX, r.minY, r.width, r.height)
}

// ── Ekran ────────────────────────────────────────────────────────────────────────────────

/// GitHub'ın ekranı 1024x768 açılıyor. Kullanıcınınkine benzesin: Retina varsa o, yoksa geniş.
func useLargeScreen() {
    let id = CGMainDisplayID()
    let all = [kCGDisplayShowDuplicateLowResolutionModes as String: true] as CFDictionary
    let modes = (CGDisplayCopyAllDisplayModes(id, all) as? [CGDisplayMode]) ?? []
    let names = Set(modes.map { "\($0.width)x\($0.height)@\($0.pixelWidth / max(1, $0.width))" })
    say("ekran modları: " + names.sorted().joined(separator: " "))
    let fits = modes.filter { $0.width >= 1280 && $0.width <= 1920 && $0.height >= 800 }
    let sharp = fits.filter { $0.pixelWidth == 2 * $0.width }
    let pool = sharp.isEmpty ? fits : sharp
    guard let best = pool.max(by: { $0.width * $0.height < $1.width * $1.height }) else { return }
    var config: CGDisplayConfigRef?
    guard CGBeginDisplayConfiguration(&config) == .success else { return }
    CGConfigureDisplayWithDisplayMode(config, id, best, nil)
    let result = CGCompleteDisplayConfiguration(config, .forSession)
    pause(2)
    say("ekran \(Int(screen.width))x\(Int(screen.height)) (\(best.pixelWidth)x\(best.pixelHeight) piksel), sonuç \(result.rawValue)")
}

/// Sahte Retina ekran (1440x900 nokta, 2880x1800 piksel), birinci ekran yapılmış: kullanıcıların
/// çoğunun Mac'i öyle, GitHub'ınki değil.
let retina = Process()
func useRetinaScreen() {
    let physical = CGMainDisplayID()
    retina.executableURL = URL(fileURLWithPath: environment["RETINA_DISPLAY"] ?? "")
    do { try retina.run() } catch { say("sahte ekran açılamadı: \(error)") }
    waitFor(12) { displays().count > 1 }
    pause(3)
    var ids = [CGDirectDisplayID](repeating: 0, count: 8)
    var found: UInt32 = 0
    CGGetActiveDisplayList(8, &ids, &found)
    guard let fake = ids.prefix(Int(found)).first(where: { $0 != physical }) else {
        check(false, "sahte Retina ekran kuruldu")
        return
    }
    var config: CGDisplayConfigRef?
    guard CGBeginDisplayConfiguration(&config) == .success else { return }
    CGConfigureDisplayOrigin(config, fake, 0, 0)
    CGConfigureDisplayOrigin(config, physical, 1440, 0)
    let result = CGCompleteDisplayConfiguration(config, .forSession)
    pause(3)
    let pixels = CGDisplayCopyDisplayMode(CGMainDisplayID())?.pixelWidth ?? 0
    check(
        CGMainDisplayID() == fake && pixels == 2 * Int(screen.width),
        "sahte Retina ekran birinci ekran: \(Int(screen.width))x\(Int(screen.height)) nokta, \(pixels) piksel geniş (sonuç \(result.rawValue))")
}

// ── Fare ─────────────────────────────────────────────────────────────────────────────────

/// Düğme, tıklama sayısı ve basılı tuşla. Gerçek farede tıklama sayısı hep var; sayfa (`detail`)
/// ve Tauri'nin pencere taşıması ona bakıyor.
func pointer(_ type: CGEventType, _ p: CGPoint, flags: CGEventFlags = [], button: CGMouseButton = .left, clicks: Int64 = 1) {
    let e = CGEvent(mouseEventSource: source, mouseType: type, mouseCursorPosition: p, mouseButton: button)
    e?.flags = flags
    if type != .mouseMoved { e?.setIntegerValueField(.mouseEventClickState, value: clicks) }
    e?.post(tap: .cghidEventTap)
}

/// İmleci bir insan gibi götürür: sayfa, yolun üstündeki öğelere girişi de görsün.
func glide(_ to: CGPoint) {
    let from = CGEvent(source: nil)?.location ?? to
    for i in 1...10 {
        let t = CGFloat(i) / 10
        pointer(.mouseMoved, CGPoint(x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t))
        pause(0.02)
    }
    pause(0.25)
}

func tap(_ p: CGPoint, times: Int = 1) {
    glide(p)
    for n in 1...times {
        pointer(.leftMouseDown, p, clicks: Int64(n))
        pause(0.07)
        pointer(.leftMouseUp, p, clicks: Int64(n))
        pause(0.08)
    }
    pause(0.3)
}

func shiftKey(_ down: Bool) {
    let e = CGEvent(keyboardEventSource: source, virtualKey: Key.shift, keyDown: down)
    e?.flags = down ? .maskShift : []
    e?.post(tap: .cghidEventTap)
    pause(0.06)
}

/// Basar, noktaların üstünden geçer, sonunda bırakır. `held`: düğme hâlâ basılıyken.
func pull(_ points: [CGPoint], shift: Bool = false, held: () -> Void = {}) {
    let flags: CGEventFlags = shift ? .maskShift : []
    glide(points[0])
    if shift { shiftKey(true) }
    pointer(.leftMouseDown, points[0], flags: flags)
    pause(0.15)
    for (a, b) in zip(points, points.dropFirst()) {
        for i in 1...14 {
            let t = CGFloat(i) / 14
            pointer(.leftMouseDragged, CGPoint(x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t), flags: flags)
            pause(0.02)
        }
    }
    pause(0.3)
    held()
    pointer(.leftMouseUp, points[points.count - 1], flags: flags)
    if shift { shiftKey(false) }
    pause(0.4)
}

/// Türkçe harfler de: tuşun yazdığı karakter olayın içinde gidiyor.
func typeText(_ text: String) {
    for letter in text {
        let units = Array(String(letter).utf16)
        for down in [true, false] {
            let e = CGEvent(keyboardEventSource: source, virtualKey: 0, keyDown: down)
            e?.flags = []
            e?.keyboardSetUnicodeString(stringLength: units.count, unicodeString: units)
            e?.post(tap: .cghidEventTap)
            pause(0.04)
        }
    }
}

/// İzleme dörtgeninde iki parmağın açılması (artı) ya da kapanması (eksi). Apple'ın belgelemediği
/// alanlar; olayın gerçekten bir uygulamaya ulaştığı önce sınama penceresinde ölçülüyor.
func pinch(_ amount: Double, at p: CGPoint) {
    glide(p)
    func post(_ phase: Int64, _ part: Double) {
        guard let e = CGEvent(source: source) else { return }
        e.type = CGEventType(rawValue: 29)!
        e.location = p
        e.setIntegerValueField(CGEventField(rawValue: 110)!, value: 8) // büyütme
        e.setIntegerValueField(CGEventField(rawValue: 132)!, value: phase) // 1 başladı, 2 sürüyor, 4 bitti
        e.setDoubleValueField(CGEventField(rawValue: 113)!, value: part)
        e.post(tap: .cghidEventTap)
        pause(0.03)
    }
    post(1, 0)
    for _ in 1...10 { post(2, amount / 10) }
    post(4, 0)
    pause(0.5)
}

func wheel(_ amount: Int32, at p: CGPoint, flags: CGEventFlags) {
    glide(p)
    for _ in 1...5 {
        let e = CGEvent(scrollWheelEvent2Source: source, units: .pixel, wheelCount: 1, wheel1: amount, wheel2: 0, wheel3: 0)
        e?.flags = flags
        e?.location = p
        e?.post(tap: .cghidEventTap)
        pause(0.05)
    }
    pause(0.4)
}

// ── Sayfadaki öğeler ─────────────────────────────────────────────────────────────────────

struct Item {
    let element: AXUIElement
    let id: String
    let role: String
    let label: String
    let classes: [String]
    let rect: CGRect
}

func label(_ e: AXUIElement) -> String {
    for name in [kAXDescriptionAttribute, kAXTitleAttribute, kAXValueAttribute] {
        if let text = attribute(e, name) as? String, !text.isEmpty { return text }
    }
    return ""
}

func collect(_ root: AXUIElement) -> [Item] {
    var found: [Item] = []
    var visited = 0
    func walk(_ e: AXUIElement, _ depth: Int) {
        visited += 1
        if depth > 40 || visited > 4000 { return }
        if let rect = frame(e) {
            found.append(Item(
                element: e,
                id: attribute(e, "AXDOMIdentifier") as? String ?? "",
                role: attribute(e, kAXRoleAttribute) as? String ?? "",
                label: label(e),
                classes: attribute(e, "AXDOMClassList") as? [String] ?? [],
                rect: rect))
        }
        for child in (attribute(e, kAXChildrenAttribute) as? [AXUIElement]) ?? [] { walk(child, depth + 1) }
    }
    walk(root, 0)
    return found
}

/// Uygulamanın, içinde bu kimlikte bir öğe olan penceresi.
func windowWith(_ id: String) -> AXUIElement? {
    let root = AXUIElementCreateApplication(pid)
    AXUIElementSetMessagingTimeout(root, 3)
    let all = (attribute(root, kAXWindowsAttribute) as? [AXUIElement]) ?? []
    return all.first { w in collect(w).contains { $0.id == id } }
}

var viewer: AXUIElement?
func page() -> [Item] { viewer.map { collect($0) } ?? [] }
func viewerFrame() -> CGRect { viewer.flatMap { frame($0) } ?? .zero }
func item(_ id: String) -> Item? { page().first { $0.id == id && $0.rect.width > 0 } }
func byId(_ id: String) -> CGRect? { item(id)?.rect }
func byLabel(_ text: String) -> CGRect? {
    page().first { $0.label == text && $0.rect.width > 0 && ($0.role == kAXButtonRole || $0.role == kAXCheckBoxRole) }?.rect
}

/// Öğeyi bekler; gelmezse düşen bir denetim ve sayfada olanları yazar.
func need(_ what: String, _ find: () -> CGRect?) -> CGRect? {
    var rect: CGRect?
    waitFor(6) {
        rect = find()
        return rect != nil
    }
    if rect == nil {
        check(false, "\(what) sayfada bulundu")
        let seen = page().filter { !$0.id.isEmpty || !$0.label.isEmpty }
        say("    sayfadakiler: " + seen.map { "\($0.role) #\($0.id) \"\($0.label.prefix(30))\" \(show($0.rect))" }.joined(separator: "; "))
    }
    return rect
}

@discardableResult
func press(button what: String, _ find: () -> CGRect?) -> Bool {
    guard let rect = need(what, find) else { return false }
    tap(center(rect))
    return true
}

/// Sayfada seçili (boyanmış) yazı.
func selectedText() -> String {
    guard let web = page().first(where: { $0.role == "AXWebArea" })?.element,
          let range = attribute(web, "AXSelectedTextMarkerRange") else { return "" }
    var value: CFTypeRef?
    guard AXUIElementCopyParameterizedAttributeValue(web, "AXStringForTextMarkerRange" as CFString, range, &value) == .success else { return "" }
    return value as? String ?? ""
}

// ── Pencereler: numaralarıyla ────────────────────────────────────────────────────────────

struct Numbered {
    let number: Int
    let owner: String
    let pid: pid_t
    let layer: Int
    let rect: CGRect
}

func numbered() -> [Numbered] {
    guard let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as? [[String: Any]] else { return [] }
    return list.compactMap { d in
        guard let number = d[kCGWindowNumber as String] as? Int,
              let owner = d[kCGWindowOwnerName as String] as? String,
              let owned = d[kCGWindowOwnerPID as String] as? Int,
              let layer = d[kCGWindowLayer as String] as? Int,
              let bounds = d[kCGWindowBounds as String] as? NSDictionary,
              let rect = CGRect(dictionaryRepresentation: bounds as CFDictionary) else { return nil }
        return Numbered(number: number, owner: owner, pid: pid_t(owned), layer: layer, rect: rect)
    }
}

/// `act`tan sonra ekrana gelen, `wanted`a uyan pencereler.
func newWindows(_ seconds: Double, _ act: () -> Void, _ wanted: (Numbered) -> Bool) -> [Numbered] {
    let known = Set(numbered().map { $0.number })
    act()
    var fresh: [Numbered] = []
    waitFor(seconds) {
        fresh = numbered().filter { !known.contains($0.number) && wanted($0) }
        return !fresh.isEmpty
    }
    return fresh
}

/// Görüntüleyicinin ekrandaki sırası (0 en önde) ve katmanı; ekranda değilse yok.
func viewerOnScreen() -> (index: Int, layer: Int)? {
    let r = viewerFrame()
    for (i, w) in windows().enumerated() where w.pid == pid && near(w.rect.minX, r.minX, 2) && near(w.rect.minY, r.minY, 2)
        && near(w.rect.width, r.width, 2) && near(w.rect.height, r.height, 2) {
        return (i, w.layer)
    }
    return nil
}
func frontIndex() -> Int { windows().firstIndex { $0.owner == "FrontApp" && $0.layer == 0 } ?? 999 }

// ── Ekran görüntüsünün pikselleri ────────────────────────────────────────────────────────

struct Shot {
    let path: String
    let width: Int
    let height: Int
    let scale: CGFloat
    let data: [UInt8]
}

func load(_ path: String, width points: CGFloat) -> Shot {
    let none = Shot(path: path, width: 0, height: 0, scale: 1, data: [])
    guard let file = CGImageSourceCreateWithURL(URL(fileURLWithPath: path) as CFURL, nil),
          let image = CGImageSourceCreateImageAtIndex(file, 0, nil),
          let space = CGColorSpace(name: CGColorSpace.sRGB) else { return none }
    let w = image.width
    let h = image.height
    var data = [UInt8](repeating: 0, count: w * h * 4)
    let drawn: Bool = data.withUnsafeMutableBytes { raw in
        guard let c = CGContext(
            data: raw.baseAddress, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4,
            space: space, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return false }
        c.draw(image, in: CGRect(x: 0, y: 0, width: w, height: h))
        return true
    }
    return drawn ? Shot(path: path, width: w, height: h, scale: CGFloat(w) / max(1, points), data: data) : none
}

/// Koşula uyan pikseller: kaç tane, ekranda hangi kutuda.
func scan(_ s: Shot, in area: CGRect, _ test: (Int, Int, Int, Int) -> Bool) -> (count: Int, box: CGRect) {
    let x0 = max(0, Int((area.minX * s.scale).rounded()))
    let x1 = min(s.width, Int((area.maxX * s.scale).rounded()))
    let y0 = max(0, Int((area.minY * s.scale).rounded()))
    let y1 = min(s.height, Int((area.maxY * s.scale).rounded()))
    var n = 0
    var minX = Int.max
    var minY = Int.max
    var maxX = -1
    var maxY = -1
    guard x0 < x1, y0 < y1 else { return (0, .zero) }
    s.data.withUnsafeBufferPointer { p in
        for y in y0..<y1 {
            var i = (y * s.width + x0) * 4
            for x in x0..<x1 {
                if test(Int(p[i]), Int(p[i + 1]), Int(p[i + 2]), i) {
                    n += 1
                    minX = min(minX, x)
                    maxX = max(maxX, x)
                    minY = min(minY, y)
                    maxY = max(maxY, y)
                }
                i += 4
            }
        }
    }
    if n == 0 { return (0, .zero) }
    return (n, CGRect(
        x: CGFloat(minX) / s.scale, y: CGFloat(minY) / s.scale,
        width: CGFloat(maxX - minX + 1) / s.scale, height: CGFloat(maxY - minY + 1) / s.scale))
}

/// Kırmızı kalemle çizilenin kutusu (#ff3b30).
func red(_ s: Shot, in area: CGRect) -> CGRect? {
    let hit = scan(s, in: area) { r, g, b, _ in r > 190 && g < 120 && b < 120 && r - g > 100 }
    return hit.count >= 12 ? hit.box : nil
}
/// Seçili yazının arkası: koyu ve açık temada, macOS'un mavisi.
func blue(_ s: Shot, in area: CGRect) -> Int {
    scan(s, in: area) { r, g, b, _ in b - r > 40 && b > g && b > 90 }.count
}
func changed(_ a: Shot, _ b: Shot, in area: CGRect) -> (count: Int, box: CGRect) {
    guard a.data.count == b.data.count, !a.data.isEmpty else { return (0, .zero) }
    return scan(b, in: area) { r, g, blue, i in
        let dr: Int = abs(r - Int(a.data[i]))
        let dg: Int = abs(g - Int(a.data[i + 1]))
        let db: Int = abs(blue - Int(a.data[i + 2]))
        return dr + dg + db > 45
    }
}

// ── Albüm: bakmak için, dört dört, yalnız pencere ────────────────────────────────────────

var album: [(name: String, image: CGImage)] = []

/// Ekran görüntüsü alır; pencerenin çevresini albüme koyar.
@discardableResult
func shot(_ name: String, around area: CGRect? = nil) -> Shot {
    let s = load(screenshot(name), width: screen.width)
    let region = (area ?? viewerFrame()).insetBy(dx: -14, dy: -14)
    if region.width > 60, let file = CGImageSourceCreateWithURL(URL(fileURLWithPath: s.path) as CFURL, nil),
       let full = CGImageSourceCreateImageAtIndex(file, 0, nil) {
        let crop = CGRect(
            x: region.minX * s.scale, y: region.minY * s.scale,
            width: region.width * s.scale, height: region.height * s.scale)
            .integral.intersection(CGRect(x: 0, y: 0, width: full.width, height: full.height))
        if let part = full.cropping(to: crop) { album.append((name: name, image: part)) }
    }
    return s
}

func writeAlbum() {
    let columns = 2
    let title = 30
    var number = 0
    for start in stride(from: 0, to: album.count, by: 4) {
        let group = Array(album[start..<min(start + 4, album.count)])
        let cellW = group.map { $0.image.width }.max() ?? 1
        let cellH = (group.map { $0.image.height }.max() ?? 1) + title
        let w = cellW * columns
        let h = cellH * ((group.count + columns - 1) / columns)
        guard let rep = NSBitmapImageRep(
            bitmapDataPlanes: nil, pixelsWide: w, pixelsHigh: h, bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true,
            isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0),
            let context = NSGraphicsContext(bitmapImageRep: rep) else { return }
        NSGraphicsContext.saveGraphicsState()
        NSGraphicsContext.current = context
        NSColor.white.setFill()
        NSRect(x: 0, y: 0, width: w, height: h).fill()
        for (i, entry) in group.enumerated() {
            let x = (i % columns) * cellW
            let top = h - (i / columns) * cellH
            NSString(string: entry.name).draw(
                at: NSPoint(x: x + 8, y: top - title + 5),
                withAttributes: [.font: NSFont.systemFont(ofSize: 18), .foregroundColor: NSColor.black])
            context.cgContext.draw(
                entry.image,
                in: CGRect(x: x, y: top - title - entry.image.height, width: entry.image.width, height: entry.image.height))
        }
        NSGraphicsContext.restoreGraphicsState()
        number += 1
        let png = rep.representation(using: .png, properties: [:])
        try? png?.write(to: URL(fileURLWithPath: output + "/sayfa-\(number).png"))
    }
    say("albüm: \(album.count) resim, \(number) sayfa")
}

// ── Adımlar ──────────────────────────────────────────────────────────────────────────────

func openApp() -> Bool {
    run("/usr/bin/open", ["-n", "-a", app, "--args", "--hidden"])
    let opened = waitFor(20) { appPid() != nil }
    check(opened, "\(version) açıldı (diskteki \(bundleVersion()))")
    pid = appPid() ?? 0
    pause(3)
    return opened
}

/// Eski sürüm açılışta güncellemeyi öneriyor; pencere en üstte duruyor, kapatılmalı.
func updateWindow() -> AXUIElement? {
    waitFor(40) { button("laterBtn") != nil }
    pause(1)
    return windowWith("laterBtn")
}
func closeUpdateWindow() {
    if let later = button("laterBtn") { tap(center(later)) }
    check(waitFor(4) { button("laterBtn") == nil }, "güncelleme penceresi \"Daha sonra\" ile kapandı")
}

/// Beyaz bir sayfanın bölgesini çekip galeriye koyar.
func putPicture(_ line: String) -> Bool {
    openFront(fullScreen: false, text: line)
    guard let v = front()["view"] as? [Double], v.count == 4 else {
        check(false, "resim: sınama penceresi açıldı")
        return false
    }
    let filed = inGallery()
    guard openOverlay("resim", Key.nine, on: screen) else {
        for line in appLog().split(separator: "\n").suffix(14) { say("    günlük: \(line.prefix(220))") }
        return false
    }
    pull([CGPoint(x: v[0] + 10, y: v[1] + 6), CGPoint(x: v[0] + 650, y: v[1] + 426)])
    pause(0.6)
    guard let copyButton = button("btn-copy", 8) else {
        check(false, "resim: Kopyala düğmesi bulundu")
        press(Key.esc)
        return false
    }
    tap(center(copyButton))
    let ok = waitFor(6) { inGallery() > filed }
    check(ok, "resim çekildi, galeriye girdi")
    pause(1.5)
    return ok
}

/// Option+V → Ekran Görüntüleri → Büyük Görüntüle.
func openViewer() -> Bool {
    press(Key.v, .maskAlternate)
    guard waitFor(5, { mainWindow() != nil }) else {
        check(false, "Option+V ana pencereyi açtı")
        return false
    }
    pause(0.8)
    if button("gallery-view-btn") == nil, let gallery = button("gallery-btn", 5) { tap(center(gallery)) }
    pause(0.8)
    guard let large = button("gallery-view-btn", 5) else {
        check(false, "galeri: Büyük Görüntüle düğmesi bulundu")
        return false
    }
    shot("0 galeri", around: mainWindow())
    tap(center(large))
    let opened = waitFor(10) {
        viewer = windowWith("copy-btn")
        return viewer != nil
    }
    check(opened, "Büyük Görüntüle görüntüleyiciyi açtı \(show(viewerFrame()))")
    pause(1.5)
    return opened
}

/// Pencereyi `p`den tutup sürükler; ne kadar taşındığını döner.
func dragWindow(_ window: AXUIElement, from p: CGPoint, by d: CGVector) -> CGVector {
    let before = frame(window) ?? .zero
    pull([p, CGPoint(x: p.x + d.dx, y: p.y + d.dy)])
    pause(0.6)
    let after = frame(window) ?? before
    return CGVector(dx: after.minX - before.minX, dy: after.minY - before.minY)
}
func followed(_ moved: CGVector, _ asked: CGVector) -> Bool { near(moved.dx, asked.dx, 14) && near(moved.dy, asked.dy, 14) }
func show(_ v: CGVector) -> String { String(format: "%+.0f, %+.0f", v.dx, v.dy) }

/// 1. Üst çubuğundan tutup taşımak: boş yerinden ve yazısından.
func moveViewer() {
    let asked = CGVector(dx: 130, dy: -70)
    guard let window = viewer, let crop = need("Kırp düğmesi", { byId("crop-btn") }) else { return }
    shot("1 once")
    let empty = CGPoint(x: crop.minX - 26, y: crop.midY)
    let first = dragWindow(window, from: empty, by: asked)
    shot("1 bos yerinden cekince")
    check(followed(first, asked), "1. görüntüleyici üst çubuğunun boş yerinden taşındı (istenen \(show(asked)), olan \(show(first)))")
    let w = viewerFrame()
    let back = CGVector(dx: -asked.dx, dy: -asked.dy)
    let second = dragWindow(window, from: CGPoint(x: w.minX + 40, y: w.minY + 22), by: back)
    check(followed(second, back), "1. görüntüleyici üst çubuğundaki ölçü yazısından taşındı (istenen \(show(back)), olan \(show(second)))")
    let painted = selectedText()
    check(painted.isEmpty, "1. sürüklerken yazı seçilmedi (\(painted.debugDescription))")
}

/// Basar basmaz çeker, bir insan gibi: istek ana sürece varana kadar imleç yol almış oluyor.
func grabAtOnce() {
    guard let w = viewer, let before = frame(w) else { return }
    let p = CGPoint(x: before.minX + 40, y: before.minY + 22)
    let asked = CGVector(dx: 150, dy: 60)
    glide(p)
    pointer(.leftMouseDown, p)
    for i in 1...15 {
        let t = CGFloat(i) / 15
        pause(0.008)
        pointer(.leftMouseDragged, CGPoint(x: p.x + asked.dx * t, y: p.y + asked.dy * t))
    }
    pause(0.2)
    pointer(.leftMouseUp, CGPoint(x: p.x + asked.dx, y: p.y + asked.dy))
    pause(0.5)
    let after = frame(w) ?? before
    let moved = CGVector(dx: after.minX - before.minX, dy: after.minY - before.minY)
    check(near(moved.dx, asked.dx, 45) && near(moved.dy, asked.dy, 25), "1. basar basmaz çekince de pencere geliyor (istenen \(show(asked)), olan \(show(moved)))")
}

/// Kısa dokunuş: düğme, istek ana sürece varmadan bırakılabiliyor. Pencere imlece yapışmamalı.
func briefTouches(_ name: String, _ w: AXUIElement, _ p: CGPoint) {
    let before = frame(w) ?? .zero
    var seen: [String] = []
    for held in [0.001, 0.006, 0.015, 0.04] {
        glide(p)
        pointer(.leftMouseDown, p)
        pause(held)
        pointer(.leftMouseUp, p)
        for i in 1...12 {
            let t = CGFloat(i) / 12
            pause(0.02)
            pointer(.mouseMoved, CGPoint(x: p.x + 90 * t, y: p.y + 70 * t))
        }
        pause(0.3)
        let now = frame(w) ?? .zero
        seen.append(String(format: "%.0f ms: %+.0f,%+.0f", held * 1000, now.minX - before.minX, now.minY - before.minY))
        pause(0.6) // çift tık sayılmasın
    }
    check(frame(w) == before, "1. \(name): kısa dokunuştan sonra imlece yapışmıyor (\(seen.joined(separator: " · ")))")
}

/// Yazarken pencereyi çekmek: metin kutusu açık, klavye onda kalmalı.
func moveWhileTyping(_ bar: () -> CGPoint) {
    guard let window = viewer, let picture = need("resim", { byId("viewer-img") }) else { return }
    press(button: "Metin") { byLabel("Metin") }
    tap(at(0.30, 0.25, of: picture))
    typeText("ab")
    let asked = CGVector(dx: -60, dy: 40)
    let moved = dragWindow(window, from: bar(), by: asked)
    typeText("cd")
    pause(0.3)
    let box = page().first { ($0.role == kAXTextAreaRole || $0.role == kAXTextFieldRole) && $0.rect.width > 4 }
    let written = box.flatMap { attribute($0.element, kAXValueAttribute) as? String } ?? "kutu yok"
    shot("1 yazarken cekince")
    check(followed(moved, asked) && written == "abcd", "1. yazarken çekince kutu açık, klavye onda (yazılan \(written.debugDescription), olan \(show(moved)))")
    press(Key.esc)
    pause(0.4)
}

/// Menü açıkken çubuğa basmak yalnız menüyü kapatır; sonraki ilk tık yerine gider, sonraki çekiş taşır.
func dragWithMenuOpen(_ bar: () -> CGPoint) {
    guard let window = viewer else { return }
    press(button: "Daha fazla") { byId("more-btn") }
    let open = byId("pin-btn") != nil
    let first = dragWindow(window, from: bar(), by: CGVector(dx: 50, dy: 40))
    let closed = byId("pin-btn") == nil
    press(button: "Kırp") { byId("crop-btn") }
    pause(0.3)
    let cropping = pageText().contains("Kalacak alanı")
    press(Key.esc)
    pause(0.3)
    check(open && closed && cropping, "1. menü açıkken çubuktan çekmek menüyü kapattı, sonraki ilk tık yerine gitti (açıktı \(open), kapandı \(closed), kırpma \(cropping); pencere \(show(first)))")
    let asked = CGVector(dx: -50, dy: 30)
    let second = dragWindow(window, from: bar(), by: asked)
    check(followed(second, asked), "1. ardından çekince taşındı (istenen \(show(asked)), olan \(show(second)))")
}

/// Başka uygulama öndeyken, "Üstte tut" ile görünen pencere: ilk basış çekiyor mu?
func grabWhileInactive(_ bar: () -> CGPoint) {
    guard let window = viewer else { return }
    choosePin()
    guard let out = frontPoint() else {
        say("    sınama penceresinin görünen yeri yok, etkin olmayan pencere denenmedi")
        return choosePin()
    }
    tap(out)
    pause(0.5)
    let asked = CGVector(dx: -70, dy: 50)
    let first = dragWindow(window, from: bar(), by: asked)
    say("    başka uygulama öndeyken ilk çekiş: istenen \(show(asked)), olan \(show(first))")
    let back = CGVector(dx: 70, dy: -50)
    let second = dragWindow(window, from: bar(), by: back)
    check(followed(second, back), "1. başka uygulamadan dönünce ikinci çekiş taşıdı (istenen \(show(back)), olan \(show(second)))")
    choosePin()
}

/// Büyütülmüş pencereyi çekmek; ardından büyütme düğmesi.
func dragLarge(_ bar: () -> CGPoint) {
    guard let window = viewer else { return }
    let was = viewerFrame()
    press(button: "Tam ekran") { byId("max-btn") }
    pause(1)
    let full = viewerFrame()
    let moved = dragWindow(window, from: bar(), by: CGVector(dx: 60, dy: 90))
    say("    büyütülmüşken: \(show(was)) → \(show(full)), çekince \(show(moved)), sonra \(show(viewerFrame())), düğme \(item("max-btn")?.label ?? "?")")
    for n in 1...2 {
        press(button: "büyütme düğmesi") { byId("max-btn") }
        pause(1)
        say("    büyütme düğmesine \(n). basış: \(show(viewerFrame())), düğme \(item("max-btn")?.label ?? "?")")
    }
}

func moveMainWindow() {
    let asked = CGVector(dx: -120, dy: 60)
    press(Key.v, .maskAlternate)
    guard waitFor(5, { mainWindow() != nil }) else {
        check(false, "Option+V ana pencereyi açtı")
        return
    }
    pause(0.8)
    guard let window = windowWith("minimize-btn"), let hide = button("minimize-btn"), let w = frame(window) else {
        check(false, "ana pencerenin Gizle düğmesi bulundu")
        return
    }
    let left = button("gallery-btn") ?? hide
    let gap = left.minX - 18 - w.minX // çubuğun boş yeri, pencerenin soluna göre
    let bar = { CGPoint(x: (frame(window) ?? w).minX + gap, y: (frame(window) ?? w).minY + hide.midY - w.minY) }
    func searched() -> String {
        collect(window).first { $0.id == "search-input" }.flatMap { attribute($0.element, kAXValueAttribute) as? String } ?? "?"
    }
    if let search = button("search-input") { tap(center(search)) }
    typeText("ab")
    let moved = dragWindow(window, from: bar(), by: asked)
    shot("1 ana pencere cekince", around: w.union(frame(window) ?? w))
    check(followed(moved, asked), "1. ana pencere üst çubuğundan taşındı (istenen \(show(asked)), olan \(show(moved)))")
    typeText("c")
    check(searched() == "abc", "1. çekerken klavye arama kutusunda kaldı (\(searched().debugDescription))")
    for _ in 1...3 { press(Key.delete) }
    briefTouches("ana pencere", window, bar())
    let size = frame(window) ?? .zero
    pause(0.6)
    tap(bar(), times: 2)
    pause(0.8)
    check(frame(window) == size, "1. ana pencerede çift tık bir şey yapmadı (\(show(size)) → \(show(frame(window))))")
    if let gallery = button("gallery-btn") { tap(center(gallery)) }
    check(button("gallery-view-btn", 4) != nil, "1. ana pencere sürüklendikten sonra açık, düğmesi çalışıyor")
    press(Key.esc)
    pause(0.3)
    press(Key.esc)
    pause(0.3)
    if mainWindow() != nil { press(Key.esc) }
    waitFor(2) { mainWindow() == nil }
}

/// 2a. Resimden üst çubuğun yazılarına kadar çizer. Çubukta maviye dönen pikseller ve seçilen yazı.
func drawIntoToolbar(_ name: String) -> (painted: Int, selected: String, mark: CGRect?)? {
    guard let picture = need("resim", { byId("viewer-img") }), let copy = need("Kopyala düğmesi", { byId("copy-btn") }) else { return nil }
    let w = viewerFrame()
    let bar = CGRect(x: w.minX, y: w.minY, width: w.width, height: copy.maxY - w.minY + 8)
    let y = copy.midY
    let first = shot("\(name) once")
    var painted = 0
    var selected = ""
    let path = [
        at(0.30, 0.60, of: picture), CGPoint(x: copy.midX, y: y), CGPoint(x: w.midX, y: y), CGPoint(x: w.minX + 46, y: y),
    ]
    pull(path) {
        let held = shot("\(name) cizerken, dugme basili")
        painted = blue(held, in: bar) - blue(first, in: bar)
        selected = selectedText()
    }
    let after = shot("\(name) birakinca")
    painted = max(painted, blue(after, in: bar) - blue(first, in: bar))
    if selected.isEmpty { selected = selectedText() }
    return (painted, selected, red(after, in: picture))
}

/// 2b. Yazı seçtirebilecek öbür hareketler: koyu boşluktan, yazıdan yazıya, çift tık, Cmd+A.
/// Her biri için çubukta maviye dönen piksel ve sayfada seçilen yazı.
func selectingGestures(_ name: String) -> [(what: String, painted: Int, selected: String)] {
    guard let picture = need("resim", { byId("viewer-img") }), let copy = need("Kopyala düğmesi", { byId("copy-btn") }) else { return [] }
    let w = viewerFrame()
    let bar = CGRect(x: w.minX, y: w.minY, width: w.width, height: copy.maxY - w.minY + 8)
    let badge = CGPoint(x: w.minX + 40, y: copy.midY)
    let beside = CGPoint(x: picture.minX - 30, y: picture.midY)
    var results: [(what: String, painted: Int, selected: String)] = []
    func measure(_ what: String, _ act: () -> Void) {
        glide(CGPoint(x: w.midX - 60, y: copy.midY)) // imleç çubuktayken rengi değişen düğme, farka girmesin
        let first = load(screenshot("\(name) \(what) once"), width: screen.width)
        act()
        let after = shot("\(name) \(what)")
        results.append((what: what, painted: blue(after, in: bar) - blue(first, in: bar), selected: selectedText()))
        tap(beside) // seçimi bırakır
    }
    measure("bosluktan cubuga") { pull([beside, badge]) }
    measure("yazidan yaziya") { pull([badge, CGPoint(x: badge.x + 110, y: badge.y)]) }
    measure("cift tik") { tap(badge, times: 2) }
    measure("Cmd+A") { press(Key.a, .maskCommand); pause(0.4) }
    for r in results { say("    \(r.what): mavi piksel \(r.painted), seçilen \(r.selected.prefix(80).debugDescription)") }
    return results
}

/// 2. Çizerken yazı boyanmasın; "ğüş" yazılınca resimde kalsın.
func drawAndWrite(_ picture: CGRect) {
    press(button: "Kare") { byLabel("Kare") }
    if let r = drawIntoToolbar("2 ust cubuga kadar") {
        check(r.mark != nil, "2. kare resme çizildi \(show(r.mark))")
        check(r.painted < 150 && r.selected.isEmpty, "2. çizerken düğme yazıları boyanmadı (mavi piksel \(r.painted), seçilen \(r.selected.debugDescription))")
    }
    press(Key.z, .maskCommand)
    pause(0.5)
    let cleared = red(shot("2 geri alinca"), in: picture)
    check(cleared == nil, "2. Cmd+Z kareyi geri aldı \(show(cleared))")

    press(button: "Metin") { byLabel("Metin") }
    tap(at(0.64, 0.50, of: picture))
    typeText("ğüş")
    pause(0.3)
    shot("2 yazarken")
    press(Key.enter)
    pause(0.6)
    let s = shot("2 Enter'dan sonra")
    let right = rightPart(picture)
    let words = red(s, in: right)
    check(words != nil, "2. yazı Enter'dan sonra resimde \(show(words))")
    let seen = enlargedText(s.path, (words ?? right).insetBy(dx: -18, dy: -14), "2 yazi buyutulmus")
    say("    okunan: \(seen)")
    check(seen.contains("ğüş"), "2. yazı \"ğüş\" olarak okunuyor (\(seen))")
}

/// Ekran görüntüsünün küçük bir parçasını altı kat büyütüp okur: 14 piksellik yazı olduğu gibi okunmuyor.
func enlargedText(_ path: String, _ region: CGRect, _ name: String) -> String {
    guard let file = CGImageSourceCreateWithURL(URL(fileURLWithPath: path) as CFURL, nil),
          let full = CGImageSourceCreateImageAtIndex(file, 0, nil) else { return "?" }
    let scale = CGFloat(full.width) / screen.width
    let crop = CGRect(x: region.minX * scale, y: region.minY * scale, width: region.width * scale, height: region.height * scale).integral
    guard let part = full.cropping(to: crop) else { return "?" }
    let times = 6 / scale
    let w = Int(CGFloat(part.width) * times), h = Int(CGFloat(part.height) * times)
    guard let c = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(),
                            bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue) else { return "?" }
    c.interpolationQuality = .high
    c.draw(part, in: CGRect(x: 0, y: 0, width: w, height: h))
    guard let image = c.makeImage() else { return "?" }
    album.append((name: name, image: image))
    let out = "\(path).buyuk.png"
    guard let to = CGImageDestinationCreateWithURL(URL(fileURLWithPath: out) as CFURL, "public.png" as CFString, 1, nil) else { return "?" }
    CGImageDestinationAddImage(to, image, nil)
    CGImageDestinationFinalize(to)
    let all = CGRect(x: 0, y: 0, width: w, height: h)
    return joined(texts(out, in: all, of: all))
}

func textBox() -> CGRect? {
    page().first { ($0.role == kAXTextAreaRole || $0.role == kAXTextFieldRole) && $0.rect.width > 4 }?.rect
}

/// 2c. Metin kutusunda Cmd+A ve Cmd+V; Mac'te bunlar uygulamanın menüsünden geliyor. Kutuda sağ tık
/// menüsü (kes, kopyala, yapıştır) bilerek duruyor.
func clipboardInTextBox(_ picture: CGRect) {
    NSPasteboard.general.clearContents()
    NSPasteboard.general.setString("panodan çğş", forType: .string)
    pause(0.8)
    press(button: "Seç ve taşı") { byLabel("Seç ve taşı") }
    press(button: "Metin") { byLabel("Metin") }
    tap(at(0.30, 0.25, of: picture))
    typeText("eski")
    press(Key.a, .maskCommand)
    pause(0.3)
    press(Key.v, .maskCommand)
    pause(0.5)
    if let box = textBox() {
        let opened = rightClick(center(box))
        shot("2 metin kutusunda sag tik")
        check(!opened.isEmpty, "5. metin kutusunda sağ tık menüsü duruyor (kes, kopyala, yapıştır)")
        if !opened.isEmpty {
            press(Key.esc)
            pause(0.5)
        }
    } else {
        check(false, "2. metin kutusu açık")
    }
    shot("2 metin kutusuna yapistirinca")
    press(Key.enter)
    pause(0.6)
    press(button: "Çizimler") { byId("marks-btn") }
    let names = rows().map { $0.name }
    check(names.contains("panodan çğş"), "2. metin kutusunda Cmd+A ve Cmd+V çalışıyor (\(names.joined(separator: ", ")))")
    press(button: "Çizimler") { byId("marks-btn") }
    press(Key.z, .maskCommand)
    pause(0.5)
}

/// Kare resmin solunda, yazı sağında: ikisi de kırmızı, ayrı ayrı ölçülüyor.
func leftPart(_ p: CGRect) -> CGRect { CGRect(x: p.minX, y: p.minY, width: p.width * 0.60, height: p.height) }
func rightPart(_ p: CGRect) -> CGRect { CGRect(x: p.minX + p.width * 0.60, y: p.minY, width: p.width * 0.40, height: p.height) }

/// 3. Seç, köşesinden boyutlandır, Shift'le oranını koru, taşı.
func selectAndResize(_ picture: CGRect) {
    press(button: "Kare") { byLabel("Kare") }
    let a = at(0.10, 0.42, of: picture)
    let b = at(0.32, 0.62, of: picture)
    pull([a, b])
    let left = leftPart(picture)
    let plain = shot("3 kare")
    guard let drawn = red(plain, in: left) else {
        check(false, "3. kare çizildi")
        return
    }
    check(near(drawn.minX, a.x, 5) && near(drawn.maxX, b.x, 5) && near(drawn.minY, a.y, 5) && near(drawn.maxY, b.y, 5),
          "3. kare farenin gittiği yerde \(show(drawn))")
    press(button: "Seç ve taşı") { byLabel("Seç ve taşı") }
    tap(CGPoint(x: drawn.minX + 2, y: drawn.midY))
    let picked = shot("3 secili")
    let framed = changed(plain, picked, in: drawn.insetBy(dx: -14, dy: -14))
    check(framed.count > 60, "3. tıklayınca çerçevesi ve tutamakları belirdi (\(framed.count) piksel, \(show(framed.box)))")

    // Tutamak, çizimin kutusundan 5 piksel dışarıdaki çerçevenin köşesinde.
    var corner = CGPoint(x: drawn.maxX + 5, y: drawn.maxY + 5)
    pull([corner, CGPoint(x: corner.x + 80, y: corner.y + 40)])
    let grown = red(shot("3 koseden buyudu"), in: left) ?? .zero
    check(near(grown.width, drawn.width + 80, 5) && near(grown.height, drawn.height + 40, 5) && near(grown.minX, drawn.minX),
          "3. köşesinden çekince boyutlandı (\(show(drawn)) → \(show(grown)))")

    corner = CGPoint(x: grown.maxX + 5, y: grown.maxY + 5)
    pull([corner, CGPoint(x: corner.x + 60, y: corner.y + 6)], shift: true)
    let kept = red(shot("3 Shift'le buyudu"), in: left) ?? .zero
    let before = grown.width / max(1, grown.height)
    let after = kept.width / max(1, kept.height)
    check(kept.width > grown.width + 30 && abs(after - before) < 0.05,
          String(format: "3. Shift basılıyken oranı korudu (%.3f → %.3f, \(show(kept)))", before, after))

    // Üst kenarın üçte birinden: köşelerde ve kenar ortalarında tutamak var.
    let grip = CGPoint(x: kept.minX + kept.width * 0.3, y: kept.minY + 2)
    pull([grip, CGPoint(x: grip.x + 22, y: grip.y - 14)])
    let moved = red(shot("3 tasindi"), in: left) ?? .zero
    check(near(moved.minX, kept.minX + 22, 4) && near(moved.minY, kept.minY - 14, 4) && near(moved.width, kept.width),
          "3. sürükleyince taşındı (\(show(moved)))")
}

/// Listedeki satırların silme düğmeleri, yukarıdan aşağıya.
func rows() -> [(name: String, drop: CGRect)] {
    let all = page()
    let drops = all.filter { $0.classes.contains("mark-drop") }.sorted { $0.rect.minY < $1.rect.minY }
    return drops.map { d in
        let take = all.first {
            $0.classes.contains("drop-item") && abs($0.rect.midY - d.rect.midY) < 6 && $0.rect.maxX <= d.rect.maxX + 4
        }
        return (name: take?.label ?? "?", drop: d.rect)
    }
}

/// 4. Çanta: satırın üstüne gelince çizim belirsin, × silsin, Cmd+Z geri getirsin.
func listOfMarks(_ picture: CGRect) {
    tap(at(0.5, 0.93, of: picture)) // seçili çizimi bırakır
    press(button: "Çizimler") { byId("marks-btn") }
    let open = shot("4 canta acik")
    let list = rows()
    say("    çanta: \(item("marks-btn")?.label ?? "?"); satırlar: " + list.map { "\($0.name) \(show($0.drop))" }.joined(separator: "; "))
    check(list.count == 2, "4. çantada iki çizim var (\(list.map { $0.name }.joined(separator: ", ")))")
    guard let words = list.first(where: { $0.name.contains("ğüş") }) ?? list.last else { return }
    let right = rightPart(picture)
    glide(CGPoint(x: words.drop.minX - 50, y: words.drop.midY))
    pause(0.4)
    let lit = changed(open, shot("4 satirin ustunde"), in: right)
    check(lit.count > 60, "4. satırın üstüne gelince resimde çerçevesi belirdi (\(lit.count) piksel, \(show(lit.box)))")
    tap(center(words.drop))
    let gone = red(shot("4 silince"), in: right)
    check(gone == nil && rows().count == 1, "4. × yazıyı sildi (resimde \(show(gone)), listede \(rows().count) satır)")
    press(Key.z, .maskCommand)
    pause(0.6)
    let back = red(shot("4 Cmd+Z"), in: right)
    check(back != nil && rows().count == 2, "4. Cmd+Z geri getirdi (resimde \(show(back)), listede \(rows().count) satır)")
    press(button: "Çizimler") { byId("marks-btn") }
}

/// Sağ tık; açılan menü pencereleri.
func rightClick(_ p: CGPoint) -> [Numbered] {
    let opened = newWindows(1.2, {
        glide(p)
        pointer(.rightMouseDown, p, button: .right)
        pause(0.07)
        pointer(.rightMouseUp, p, button: .right)
    }, { $0.pid == pid })
    pause(0.3)
    return opened.filter { $0.layer >= 25 && !has($0.rect, toastSize) }
}

/// 5. Sağ tıkta tarayıcının menüsü çıkmasın.
func rightClicks(_ places: [(String, CGPoint)], menu expected: Bool) {
    for (where_, p) in places {
        let opened = rightClick(p)
        if expected || !opened.isEmpty { shot("5 sag tik \(where_)") }
        let what = opened.map { "katman \($0.layer) \(show($0.rect))" }.joined(separator: ", ")
        check(opened.isEmpty != expected, "5. sağ tık, \(where_): menü \(opened.isEmpty ? "çıkmadı" : "çıktı (\(what))")")
        if !opened.isEmpty {
            press(Key.esc)
            pause(0.5)
        }
    }
}

func zoomLabel() -> String { item("zoom-btn")?.label ?? "?" }

/// Büyütme olayının bir uygulamaya ulaştığı, sınama penceresinde.
func pinchReachesApps() {
    guard let v = front()["view"] as? [Double], v.count == 4 else { return }
    let before = front()["magnified"] as? Double ?? 0
    pinch(0.5, at: CGPoint(x: v[0] + v[2] / 2, y: v[1] + v[3] / 2))
    let got = (front()["magnified"] as? Double ?? 0) - before
    say(String(format: "    sınama penceresine gelen büyütme: %.2f, olay \(front()["magnifyEvents"] ?? 0) (gönderilen 0,50)", got))
}

/// Büyütünce resmin imleç altındaki noktası ne kadar kaydı; sıfır olmalı.
func drift(_ before: CGRect, _ after: CGRect, at p: CGPoint) -> CGVector {
    let fx = (p.x - before.minX) / max(1, before.width), fy = (p.y - before.minY) / max(1, before.height)
    return CGVector(dx: after.minX + fx * after.width - p.x, dy: after.minY + fy * after.height - p.y)
}

/// 6. İki parmakla ve Cmd+tekerlekle büyütme.
func zoomByPinch(_ picture: CGRect) {
    let p = at(0.5, 0.25, of: picture)
    let start = (zoomLabel(), byId("viewer-img") ?? .zero)
    pinch(0.6, at: p)
    let larger = (zoomLabel(), byId("viewer-img") ?? .zero)
    shot("6 parmaklar acilinca")
    check(larger.1.width > start.1.width * 1.1, "6. iki parmağı açınca büyüdü (\(start.0) → \(larger.0), \(show(start.1)) → \(show(larger.1)))")
    // Resim pencereye sığdığı sürece ortada durur, altındaki yer kayar; ölçü ancak sığmadığı andan sonra anlamlı.
    pinch(0.2, at: p)
    let further = byId("viewer-img") ?? .zero
    let slid = drift(larger.1, further, at: p)
    check(further.width > larger.1.width * 1.05 && abs(slid.dx) < 8 && abs(slid.dy) < 8, "6. büyümüş resimde parmakların altındaki yer yerinde kaldı (kayma \(show(slid)))")
    pinch(-0.6, at: p)
    pinch(-0.6, at: p)
    let smaller = (zoomLabel(), byId("viewer-img") ?? .zero)
    shot("6 parmaklar kapaninca")
    check(smaller.1.width < max(larger.1.width, start.1.width) * 0.95, "6. kapatınca küçüldü (\(larger.0) → \(smaller.0))")
    press(Key.zero, .maskCommand)
    pause(0.5)
    let fit = zoomLabel()
    wheel(40, at: p, flags: .maskCommand)
    let wheeled = zoomLabel()
    check(wheeled != fit, "6. Cmd+tekerlek de büyüttü (\(fit) → \(wheeled))")
    press(Key.zero, .maskCommand)
    pause(0.5)
}

/// Sınama penceresinin, görüntüleyicinin örtmediği bir noktası.
func frontPoint() -> CGPoint? {
    guard let f = windows().first(where: { $0.owner == "FrontApp" && $0.layer == 0 })?.rect else { return nil }
    let v = viewerFrame()
    for y in stride(from: f.minY + 50, to: f.maxY - 20, by: 25) {
        for x in stride(from: f.minX + 20, to: f.maxX - 20, by: 25) where !v.insetBy(dx: -8, dy: -8).contains(CGPoint(x: x, y: y)) {
            return CGPoint(x: x, y: y)
        }
    }
    return nil
}

/// Dock'taki simgeler.
func dock() -> [(title: String, kind: String, rect: CGRect)] {
    guard let id = run("/usr/bin/pgrep", ["-x", "Dock"]).text.split(separator: "\n").first.flatMap({ pid_t($0) }) else { return [] }
    let root = AXUIElementCreateApplication(id)
    AXUIElementSetMessagingTimeout(root, 3)
    return collect(root).filter { $0.role == "AXDockItem" }.map {
        (title: $0.label, kind: attribute($0.element, kAXSubroleAttribute) as? String ?? "", rect: $0.rect)
    }
}

func choosePin() {
    press(button: "Daha fazla") { byId("more-btn") }
    shot("7 uc nokta menusu")
    press(button: "Üstte tut") { byId("pin-btn") }
    pause(0.4)
}

/// 7. Üstte tut, Küçült.
func pinAndMinimize() {
    guard let out = frontPoint() else {
        check(false, "7. sınama penceresinin görünen bir yeri var")
        return
    }
    let toolbar = { CGPoint(x: viewerFrame().minX + 40, y: viewerFrame().minY + 22) }
    tap(out)
    pause(0.5)
    let behind = viewerOnScreen()?.index ?? 999
    check(behind > frontIndex(), "7. Üstte tut kapalıyken başka uygulamaya tıklayınca arkada kaldı (sıra \(behind), öndeki \(frontIndex()))")
    // Öne almak: görünen bir yerine tıkla.
    if let v = viewer { AXUIElementPerformAction(v, kAXRaiseAction as CFString) }
    pause(0.3)
    tap(toolbar())
    pause(0.4)
    choosePin()
    say("    katman: \(viewerOnScreen()?.layer ?? -1)")
    tap(out)
    pause(0.6)
    let held = viewerOnScreen()
    shot("7 ustte tutarken baska uygulama onde", around: viewerFrame().union(windows().first { $0.owner == "FrontApp" && $0.layer == 0 }?.rect ?? viewerFrame()))
    check(frontHasFocus() && (held?.index ?? 999) < frontIndex(),
          "7. Üstte tut açıkken başka uygulamaya tıklayınca önde kaldı (sıra \(held?.index ?? 999), katman \(held?.layer ?? -1), öndeki \(frontIndex()), klavye öbür uygulamada \(frontHasFocus()))")
    tap(toolbar())
    minimizeAndBack()
    tap(toolbar())
    choosePin()
    let layer = viewerOnScreen()?.layer ?? -1
    check(layer == 0, "7. Üstte tut kapatılınca katmanı normale döndü (\(layer))")
}

func minimizeAndBack() {
    let was = viewerFrame()
    press(button: "Küçült") { byId("min-btn") }
    let gone = waitFor(5) { viewerOnScreen() == nil }
    pause(1.5)
    shot("7 kucultunce butun ekran", around: screen.insetBy(dx: 14, dy: 14))
    let minimized = viewer.flatMap { attribute($0, kAXMinimizedAttribute) as? Bool }
    check(gone, "7. Küçült pencereyi ekrandan indirdi (simge durumunda: \(minimized.map { "\($0)" } ?? "?"))")
    let icons = dock()
    say("    Dock: " + icons.map { "\($0.title.isEmpty ? "-" : $0.title) [\($0.kind)]" }.joined(separator: ", "))
    let mine = icons.first { $0.kind == "AXMinimizedWindowDockItem" }
    check(mine != nil, "7. Dock'ta simgesi var (\(mine?.title ?? "yok"))")
    if let mine = mine {
        tap(center(mine.rect))
        let back = waitFor(5) { viewerOnScreen() != nil }
        pause(0.8)
        shot("7 Dock'tan donunce")
        check(back && near(viewerFrame().width, was.width, 2), "7. Dock'taki simgesine tıklayınca geri geldi \(show(viewerFrame()))")
    }
    if viewerOnScreen() == nil {
        // Dock'tan gelmediyse: galeriden açınca gelmeli (A51); sınama da sürebilsin.
        say("    galeriden geri çağrılıyor: \(openViewer())")
    }
}

/// Kaydedilen ya da kopyalanan resimde çizimler, ekranda durdukları yerde mi?
func carriesMarks(_ path: String, _ what: String, like onScreen: (picture: CGRect, rect: CGRect?, words: CGRect?)) {
    let size = NSBitmapImageRep(data: FileManager.default.contents(atPath: path) ?? Data())
    let w = CGFloat(size?.pixelsWide ?? 0)
    let h = CGFloat(size?.pixelsHigh ?? 0)
    let s = load(path, width: w)
    let whole = CGRect(x: 0, y: 0, width: w, height: h)
    let scale = w / max(1, onScreen.picture.width)
    func expected(_ r: CGRect?) -> CGRect? {
        guard let r = r else { return nil }
        let x: CGFloat = (r.minX - onScreen.picture.minX) * scale
        let y: CGFloat = (r.minY - onScreen.picture.minY) * scale
        return CGRect(x: x, y: y, width: r.width * scale, height: r.height * scale)
    }
    func same(_ a: CGRect?, _ b: CGRect?) -> Bool {
        guard let a = a, let b = b else { return false }
        let slack = 4 * max(1, scale)
        return near(a.minX, b.minX, slack) && near(a.minY, b.minY, slack) && near(a.width, b.width, slack) && near(a.height, b.height, slack)
    }
    let rect = red(s, in: leftPart(whole))
    let words = red(s, in: rightPart(whole))
    check(same(rect, expected(onScreen.rect)), "8. \(what): kare aynı yerde (\(Int(w))x\(Int(h)) resim, olan \(show(rect)), ekrandaki \(show(expected(onScreen.rect))))")
    check(same(words, expected(onScreen.words)), "8. \(what): yazı aynı yerde (olan \(show(words)), ekrandaki \(show(expected(onScreen.words))))")
    say("    \(what), okunan: " + joined(texts(path, in: whole, of: whole)))
}

func picturesFolder() -> [String] {
    ((try? FileManager.default.contentsOfDirectory(atPath: NSHomeDirectory() + "/Pictures")) ?? []).filter { $0.hasSuffix(".png") }.sorted()
}

/// 8. Cmd+S ve Cmd+C.
func saveAndCopy(_ picture: CGRect) {
    let s = shot("8 kaydetmeden once")
    let onScreen = (picture: picture, rect: red(s, in: leftPart(picture)), words: red(s, in: rightPart(picture)))
    say("    ekranda kare \(show(onScreen.rect)), yazı \(show(onScreen.words))")
    let target = NSHomeDirectory() + "/Pictures/mac-deneme.png"
    try? FileManager.default.removeItem(atPath: target)
    let before = picturesFolder()
    let panel = newWindows(8, { press(Key.s, .maskCommand) }, { $0.rect.height > 150 && $0.rect.width > 250 })
    pause(1.5)
    shot("8 Cmd+S penceresi", around: screen.insetBy(dx: 14, dy: 14))
    check(!panel.isEmpty, "8. Cmd+S kaydetme penceresini açtı (" + panel.map { "\($0.owner) katman \($0.layer) \(show($0.rect))" }.joined(separator: "; ") + ")")
    if !panel.isEmpty {
        typeText("mac-deneme")
        pause(0.5)
        shot("8 ad yazilinca", around: screen.insetBy(dx: 14, dy: 14))
        press(Key.enter)
        let saved = waitFor(8) { FileManager.default.fileExists(atPath: target) }
        pause(0.8)
        shot("8 kaydedilince", around: screen.insetBy(dx: 14, dy: 14))
        check(saved, "8. Cmd+S: resim Resimler klasörüne kaydedildi (yeni: \(picturesFolder().filter { !before.contains($0) }.joined(separator: ", ")))")
        if saved {
            run("/bin/cp", [target, output + "/kaydedilen.png"])
            carriesMarks(target, "kaydedilen resim", like: onScreen)
        } else if numbered().contains(where: { n in panel.contains { $0.number == n.number } }) {
            press(Key.esc)
            pause(0.8)
        }
    }
    let changes = NSPasteboard.general.changeCount
    press(Key.c, .maskCommand)
    let copied = waitFor(6) { NSPasteboard.general.changeCount != changes && imageOnClipboard() != nil }
    pause(0.8)
    shot("8 Cmd+C", around: screen.insetBy(dx: 14, dy: 14))
    check(copied, "8. Cmd+C resmi panoya koydu")
    if let image = imageOnClipboard(), let png = image.representation(using: .png, properties: [:]) {
        let file = output + "/kopyalanan.png"
        try? png.write(to: URL(fileURLWithPath: file))
        carriesMarks(file, "kopyalanan resim", like: onScreen)
    }
    pasteElsewhere()
}

/// Kopyalanan resim başka bir uygulamaya Cmd+V ile yapışmalı.
func pasteElsewhere() {
    run("/usr/bin/pkill", ["-x", "FrontApp"])
    pause(1)
    try? FileManager.default.removeItem(atPath: frontStatePath)
    run("/usr/bin/open", ["-n", "-a", frontApp, "--args", "--rich"])
    waitFor(10) { frontHasFocus() }
    pause(0.8)
    press(Key.v, .maskCommand)
    let pasted = waitFor(5) { (front()["images"] as? Int ?? 0) == 1 }
    pause(0.5)
    shot("8 baska uygulamaya yapistirinca", around: windows().first { $0.owner == "FrontApp" && $0.layer == 0 }?.rect)
    check(pasted, "8. başka uygulamada Cmd+V resmi yapıştırdı (\(front()["images"] ?? 0))")
}

/// 10. Alttaki şeritte küçük resimler yan yana durmalı (macOS 15'te ilki ikincinin üstüne biniyordu).
func thumbs() -> [CGRect] {
    page().filter { $0.role == "AXImage" && $0.label == "küçük resim" }.map { $0.rect }.sorted { $0.minX < $1.minX }
}
func stripIsTidy(_ when: String) {
    let all = thumbs()
    if all.count == 1 && inGallery() == 1 { return say("    şerit: galeride tek resim, \(when) bakılacak bir şey yok") }
    let apart = zip(all, all.dropFirst()).allSatisfy { a, b in a.maxX <= b.minX + 1 }
    check(all.count > 1 && apart, "10. şeritteki küçük resimler üst üste binmiyor, \(when) (\(all.map { show($0) }.joined(separator: ", ")))")
}

// ── Öbür araçlar ─────────────────────────────────────────────────────────────────────────

func marksCount() -> String { item("marks-btn")?.label ?? "?" }
func pageText() -> String { page().filter { $0.role == "AXStaticText" }.map { $0.label }.joined(separator: " | ") }

func tour() {
    guard let v = viewer else { return }
    AXUIElementPerformAction(v, kAXRaiseAction as CFString)
    pause(0.3)
    tap(CGPoint(x: viewerFrame().minX + 40, y: viewerFrame().minY + 22))
    pause(0.5)
    // Kopyalayınca görüntüleyici yeni kayda geçti; üstünde çizim yok.
    say("    kopyadan sonra: \(marksCount()), üst çubuk: \(pageText().prefix(160))")
    stripIsTidy("kopyaladıktan sonra")
    guard let picture = need("resim", { byId("viewer-img") }) else { return }

    // Her araç kendi yerine.
    let strokes: [(String, CGPoint, CGPoint)] = [
        ("Kalem", at(0.06, 0.88, of: picture), at(0.20, 0.80, of: picture)),
        ("Fosforlu kalem", at(0.02, 0.12, of: picture), at(0.45, 0.12, of: picture)),
        ("Yuvarlak", at(0.66, 0.62, of: picture), at(0.80, 0.80, of: picture)),
        ("Ok", at(0.84, 0.90, of: picture), at(0.96, 0.62, of: picture)),
        ("Bulanıklaştır", at(0.50, 0.04, of: picture), at(0.80, 0.22, of: picture)),
    ]
    for (name, a, b) in strokes {
        press(button: name) { byLabel(name) }
        pull([a, b])
    }
    press(button: "Numara") { byLabel("Numara") }
    tap(at(0.90, 0.12, of: picture))
    tap(at(0.90, 0.34, of: picture))
    shot("9 butun araclar")
    check(marksCount().contains("(7)"), "9. yedi çizim sayıldı (\(marksCount()))")
    press(button: "Seç ve taşı") { byLabel("Seç ve taşı") }

    press(button: "Çizimler") { byId("marks-btn") }
    shot("9 cantada yedi cizim")
    say("    satırlar: " + rows().map { $0.name }.joined(separator: ", "))
    check(rows().count == 7, "9. çantada yedi satır (\(rows().count))")
    press(button: "Çizimler") { byId("marks-btn") }

    // Numarayı seç, köşesinden büyüt. Tutamağın yeri: daire + 5.
    let spot = at(0.90, 0.34, of: picture)
    let around = CGRect(x: spot.x - 34, y: spot.y - 34, width: 68, height: 68).intersection(picture)
    let small = red(shot("9 numara"), in: around) ?? .zero
    tap(spot)
    shot("9 numara secili")
    pull([CGPoint(x: small.maxX + 5, y: small.minY - 5), CGPoint(x: small.maxX + 17, y: small.minY - 17)])
    let big = red(shot("9 numara buyudu"), in: around) ?? .zero
    check(big.width > small.width + 6, "9. numara köşesinden büyüdü (\(show(small)) → \(show(big)))")
    press(Key.delete)
    pause(0.4)
    check(marksCount().contains("(6)"), "9. seçili çizimi Delete sildi (\(marksCount()))")

    // Renk: yuvarlağı seçip maviye boya. Renkler dar pencerede düğmelerinin içinde.
    let circle = CGRect(
        x: at(0.66, 0.62, of: picture).x - 4, y: at(0.66, 0.62, of: picture).y - 4,
        width: picture.width * 0.14 + 8, height: picture.height * 0.18 + 8)
    tap(at(0.66, 0.71, of: picture))
    if byLabel("Mavi") == nil { press(button: "Renkler") { byId("ink-btn") } }
    press(button: "Mavi") { byLabel("Mavi") }
    let painted = red(shot("9 maviye boyaninca"), in: circle)
    check(painted == nil, "9. seçili yuvarlak maviye boyandı (kalan kırmızı \(show(painted)))")
    tap(at(0.5, 0.97, of: picture)) // seçimi bırakır

    // Kırp.
    press(button: "Kırp") { byId("crop-btn") }
    pull([at(0.05, 0.05, of: picture), at(0.60, 0.70, of: picture)])
    shot("9 kirparken")
    press(Key.enter)
    pause(0.8)
    shot("9 kirpinca")
    say("    üst çubuk: \(pageText().prefix(120))")
    let cut = byId("viewer-img") ?? .zero
    check(near(cut.width / max(1, cut.height), picture.width * 0.55 / (picture.height * 0.65), 0.05), "9. kırpınca resmin oranı seçilen alanınki (\(show(cut)))")

    // Döndür.
    press(button: "Daha fazla") { byId("more-btn") }
    press(button: "Döndür") { byId("rotate-btn") }
    pause(0.6)
    press(Key.esc) // yalnız menüyü kapatır
    pause(0.4)
    shot("9 dondurunce")
    let turned = byId("viewer-img") ?? .zero
    check(turned.height > turned.width && viewerOnScreen() != nil, "9. döndürünce dik duruyor (\(show(turned)))")
    press(Key.z, .maskCommand)
    press(Key.z, .maskCommand)
    pause(0.8)
    let whole = byId("viewer-img") ?? .zero
    check(near(whole.width, picture.width, 2) && near(whole.height, picture.height, 2), "9. Cmd+Z iki kez: kırpma ve döndürme geri alındı (\(show(whole)))")

    // Renk kodu, yazı okuma.
    press(button: "Daha fazla") { byId("more-btn") }
    press(button: "Renk kodu al") { byId("color-btn") }
    glide(at(0.58, 0.92, of: picture))
    pause(0.4)
    shot("9 renk kodu")
    var changes = NSPasteboard.general.changeCount
    tap(at(0.58, 0.92, of: picture))
    waitFor(4) { NSPasteboard.general.changeCount != changes }
    let code = NSPasteboard.general.string(forType: .string) ?? ""
    check(code.lowercased().contains("#ffffff"), "9. renk kodu panoda (\(code))")
    changes = NSPasteboard.general.changeCount
    press(button: "Metin oku") { byId("read-btn") }
    waitFor(30) { NSPasteboard.general.changeCount != changes }
    let read = NSPasteboard.general.string(forType: .string) ?? ""
    check(read.contains("2468"), "9. Metin oku resimdeki yazıyı panoya koydu (\(read.debugDescription))")
    pause(0.5)

    // Karşılaştır.
    press(button: "Daha fazla") { byId("more-btn") }
    press(button: "Karşılaştır") { byId("compare-btn") }
    pause(0.4)
    let badges = page().filter { $0.classes.contains("pick-no") }
    say("    karşılaştırılabilecek resim: \(badges.count)")
    if badges.count > 1 {
        tap(center(badges[1].rect))
        shot("9 karsilastirma secimi")
        press(button: "Karşılaştır (başlat)") { byId("cmp-start") }
        pause(1.2)
        shot("9 karsilastirma")
        let heads = pageText()
        say("    karşılaştırırken sayfadaki yazılar: \(heads.prefix(200))")
        check(heads.components(separatedBy: " × ").count - 1 == 2, "9. karşılaştırmada iki resim yan yana")
        press(button: "Kapat (karşılaştırma)") { byId("cmp-exit") }
        pause(0.5)
        check(byId("viewer-img") != nil, "9. karşılaştırma kapandı, resim geri geldi")
    }

    // Pencere: büyüt, geri al, köşesinden boyutlandır.
    let was = viewerFrame()
    press(button: "Tam ekran") { byId("max-btn") }
    pause(1)
    let full = viewerFrame()
    shot("9 buyutunce", around: screen.insetBy(dx: 14, dy: 14))
    check(full.width > was.width + 100 && full.height > was.height + 50, "9. büyütünce ekranı kapladı (\(show(was)) → \(show(full)))")
    press(button: "Önceki boyut") { byId("max-btn") }
    pause(1)
    check(near(viewerFrame().width, was.width, 3), "9. ikinci basış eski boyuna döndürdü (\(show(viewerFrame())))")
    let small2 = viewerFrame()
    pull([CGPoint(x: small2.maxX - 1, y: small2.maxY - 1), CGPoint(x: small2.maxX - 121, y: small2.maxY - 61)])
    pause(0.6)
    shot("9 koseden kucultunce")
    let resized = viewerFrame()
    check(near(resized.width, small2.width - 120, 8) && near(resized.height, small2.height - 60, 8), "9. pencere köşesinden boyutlandı (\(show(small2)) → \(show(resized)))")

    // Gezinme, silme, kapatma.
    let here = pageText()
    press(Key.right)
    pause(1)
    let next = pageText()
    check(next != here, "9. → sonraki resme geçti")
    press(Key.left)
    pause(1)
    press(button: "Daha fazla") { byId("more-btn") }
    press(button: "Sil") { byId("delete-btn") }
    pause(0.5)
    shot("9 silme sorusu")
    press(button: "Vazgeç") { byId("ask-cancel") }
    pause(0.4)
    check(byId("ask-cancel") == nil, "9. Vazgeç soruyu kapattı")
    let filed = inGallery()
    press(button: "Daha fazla") { byId("more-btn") }
    press(button: "Sil") { byId("delete-btn") }
    pause(0.5)
    press(button: "Sil (soru)") { byId("ask-delete") }
    check(waitFor(4) { inGallery() == filed - 1 }, "9. Sil resmi galeriden kaldırdı (\(filed) → \(inGallery()))")
    pause(0.8)
    shot("9 silince")
    press(button: "Kapat") { byId("close-btn") }
    check(waitFor(4) { viewerOnScreen() == nil }, "9. × görüntüleyiciyi kapattı")
}

// ── Aşamalar ─────────────────────────────────────────────────────────────────────────────

func end() -> Never {
    writeAlbum()
    if retina.isRunning { retina.terminate() }
    let log = appLog()
    let bad = log.split(separator: "\n").filter { ($0.contains("ERROR") || $0.contains("[uncaught]") || $0.contains("[unhandled]")) && !$0.contains("favicon") }
    say("günlükte hata: \(bad.count)")
    for line in bad.suffix(8) { say("    \(line.prefix(260))") }
    finish()
}

func stageWriting() {
    guard updateWindow() != nil else {
        check(false, "güncelleme penceresi açıldı")
        return
    }
    closeUpdateWindow()
    guard putPicture("Deneme resmi 1357"), openViewer() else { return }
    press(button: "Çiz") { byId("draw-btn") }
    pause(0.4)
    guard let r = drawIntoToolbar("karsi deneme \(version)") else { return }
    say("    resimden çubuğa çizerken: mavi piksel \(r.painted), seçilen \(r.selected.debugDescription)")
    // Burada hatanın ÇIKMASI bekleniyor: sınamanın onu gördüğünün kanıtı.
    let other = selectingGestures("karsi deneme")
    let painting = other.filter { $0.painted > 40 || !$0.selected.isEmpty }.map { $0.what }
    check(!painting.isEmpty, "karşı deneme: \(version)'de sayfadaki yazılar seçilebiliyor (\(painting.joined(separator: ", ")))")
}

func stageMenu() {
    if let w = updateWindow(), let r = frame(w) {
        let asked = CGVector(dx: -150, dy: 60)
        let moved = dragWindow(w, from: CGPoint(x: r.maxX - 60, y: r.minY + 30), by: asked)
        shot("karsi deneme guncelleme penceresi", around: r.union(frame(w) ?? r))
        check(followed(moved, asked), "karşı deneme: taşıma işareti olan güncelleme penceresi aynı fareyle taşınıyor (istenen \(show(asked)), olan \(show(moved)))")
        closeUpdateWindow()
    } else {
        check(false, "güncelleme penceresi açıldı")
    }
    if inGallery() == 0, !putPicture("Deneme resmi 1357") { return }
    guard openViewer(), let picture = need("resim", { byId("viewer-img") }) else { return }
    rightClicks([("resimde (karşı deneme, \(version))", at(0.5, 0.5, of: picture))], menu: true)
}

func stageAll() {
    guard putPicture("Deneme resmi 2468") else { return }
    pinchReachesApps()
    guard openViewer() else { return }
    shot("0 acilinca")
    stripIsTidy("açılınca")
    moveViewer()
    saveChecks()
    guard var picture = need("resim", { byId("viewer-img") }) else { return }
    say("    resim ekranda \(show(picture)), yakınlık \(zoomLabel())")
    press(button: "Kalem") { byLabel("Kalem") }
    let painting = selectingGestures("2b").filter { $0.painted > 40 || !$0.selected.isEmpty }.map { $0.what }
    check(painting.isEmpty, "2. öbür hareketlerle de yazı seçilmiyor (seçilen: \(painting.joined(separator: ", ")))")
    drawAndWrite(picture)
    clipboardInTextBox(picture)
    saveChecks()
    selectAndResize(picture)
    saveChecks()
    listOfMarks(picture)
    saveChecks()
    let edge = red(load(screenshot("5 yerler"), width: screen.width), in: leftPart(picture)) ?? picture
    var places: [(String, CGPoint)] = [
        ("karede", CGPoint(x: edge.minX + 2, y: edge.midY)),
        ("resmin boş yerinde", at(0.5, 0.93, of: picture)),
        ("üst çubukta", CGPoint(x: viewerFrame().minX + 40, y: viewerFrame().minY + 22)),
    ]
    if let rail = byLabel("Kalem") { places.append(("araç düğmesinde", center(rail))) }
    if let first = thumbs().first { places.append(("alt şeritte", center(first))) }
    rightClicks(places, menu: false)
    saveChecks()
    zoomByPinch(picture)
    saveChecks()
    pinAndMinimize()
    saveChecks()
    picture = byId("viewer-img") ?? picture
    saveAndCopy(picture)
    saveChecks()
    tour()
    saveChecks()
    moveMainWindow()
}

func stageStrip() {
    if version != "3.5.0" && version != "isaretli" {
        guard updateWindow() != nil else {
            check(false, "güncelleme penceresi açıldı")
            return
        }
        closeUpdateWindow()
    }
    while inGallery() < 3 { guard putPicture("Deneme resmi \(inGallery() + 1)") else { return } }
    guard openViewer() else { return }
    pause(1)
    shot("10 serit")
    stripIsTidy("\(version), açılınca")
}

func stageMove() {
    if inGallery() == 0, !putPicture("Deneme resmi 2468") { return }
    guard openViewer() else { return }
    let bar = { CGPoint(x: viewerFrame().minX + 40, y: viewerFrame().minY + 22) }
    moveViewer()
    grabAtOnce()
    if let w = viewer { briefTouches("görüntüleyici", w, bar()) }
    moveWhileTyping(bar)
    dragWithMenuOpen(bar)
    grabWhileInactive(bar)
    saveChecks()
    // Çift tık: Mac'te başlık çubuğuna çift tıklamak pencereyi büyütür.
    let was = viewerFrame()
    tap(CGPoint(x: was.minX + 40, y: was.minY + 22), times: 2)
    pause(1)
    let full = viewerFrame()
    shot("1 cift tik", around: screen.insetBy(dx: 14, dy: 14))
    check(full.width > was.width + 100, "üst çubuğa çift tık görüntüleyiciyi büyüttü (\(show(was)) → \(show(full)))")
    tap(CGPoint(x: full.minX + 40, y: full.minY + 22), times: 2)
    pause(1)
    check(near(viewerFrame().width, was.width, 3), "ikinci çift tık eski boyuna döndürdü (\(show(viewerFrame())))")
    dragLarge(bar)
    press(button: "Kırp") { byId("crop-btn") }
    shot("1 dugme hala calisiyor")
    press(Key.esc)
    press(button: "Kapat") { byId("close-btn") }
    check(waitFor(4) { viewerOnScreen() == nil }, "üst çubuktaki düğmeler çalışıyor: × kapattı")
    moveMainWindow()
}

/// Çanta açılınca çizimlerin adları ekranda mı: sayfanın söylediği değil, ekran görüntüsünden okunan.
func stageBag() {
    if inGallery() == 0, !putPicture("Deneme resmi 2468") { return }
    guard openViewer(), let picture = need("resim", { byId("viewer-img") }) else { return }
    let drawn: [(String, CGPoint, CGPoint)] = [
        ("Kare", at(0.10, 0.42, of: picture), at(0.32, 0.62, of: picture)),
        ("Yuvarlak", at(0.66, 0.62, of: picture), at(0.80, 0.80, of: picture)),
        ("Ok", at(0.84, 0.90, of: picture), at(0.96, 0.62, of: picture)),
    ]
    for (name, a, b) in drawn {
        press(button: name) { byLabel(name) }
        pull([a, b])
    }
    press(button: "Seç ve taşı") { byLabel("Seç ve taşı") }
    press(button: "Çizimler") { byId("marks-btn") }
    for (when, wait) in [("açılınca", 0.0), ("1,5 sn sonra", 1.0), ("5 sn sonra", 3.0)] {
        pause(wait)
        let s = shot("4 canta \(when)")
        let drops = rows().map { $0.drop }
        guard let first = drops.first, let last = drops.last else {
            check(false, "4. çantada satır var")
            return
        }
        let words = joined(texts(s.path, in: CGRect(x: first.minX - 130, y: first.minY - 8, width: 122, height: last.maxY - first.minY + 16)))
        check(words.contains("Kare") && words.contains("Yuvarlak"), "4. çantadaki adlar ekranda, \(when) (okunan: \(words))")
    }
}

/// Güncelleme penceresi ve "Tüm sürüm notları": işaretleri eskiden de vardı, basışı artık onlar da bizden alıyor.
func stageUpdate() {
    guard let w = updateWindow() else { return check(false, "güncelleme penceresi açıldı") }
    func moves(_ name: String, _ w: AXUIElement, from p: CGPoint, _ dx: CGFloat, _ dy: CGFloat) {
        let asked = CGVector(dx: dx, dy: dy)
        let moved = dragWindow(w, from: p, by: asked)
        check(followed(moved, asked), "\(name) taşındı (istenen \(show(asked)), olan \(show(moved)))")
    }
    let corner = { (w: AXUIElement) -> CGPoint in CGPoint(x: (frame(w) ?? .zero).maxX - 70, y: (frame(w) ?? .zero).minY + 30) }
    guard let title = button("title") else { return check(false, "güncelleme penceresinin başlığı bulundu") }
    moves("güncelleme penceresi, yazısından", w, from: center(title), -150, 60)
    moves("güncelleme penceresi, başlığın boş yerinden", w, from: corner(w), 90, -40)
    shot("guncelleme penceresi", around: frame(w))
    guard let all = button("allNotesBtn", 3) else { return check(false, "\"Tüm sürüm notları\" bulundu") }
    tap(center(all))
    var notes: AXUIElement?
    waitFor(10) {
        notes = windowWith("versionList")
        return notes != nil
    }
    pause(1)
    guard let n = notes, let sub = button("subtitle", 2) else { return check(false, "sürüm notları penceresi açıldı") }
    say("    sürüm notları \(show(frame(n))), alt yazı \(show(sub))")
    moves("sürüm notları, başlığın boş yerinden", n, from: corner(n).applying(.init(translationX: -60, y: 0)), -120, 50)
    moves("sürüm notları, yazısından", n, from: CGPoint(x: (frame(n) ?? .zero).minX + 90, y: (frame(n) ?? .zero).minY + 26), 100, -30)
    shot("surum notlari", around: frame(n))
    if let close = collect(n).first(where: { $0.id == "closeBtn" }) { tap(center(close.rect)) }
    check(waitFor(4) { windowWith("versionList") == nil }, "sürüm notları × ile kapandı")
    closeUpdateWindow()
}

/// driver.swift'in kendi sırası; güncelleme adımı yok, paket doğrudan açılıyor.
func stageOrder() {
    copy(copiedBeforeUpdate)
    pause(3)
    openFront(fullScreen: true)
    check(frontIsFullScreen() && frontHasFocus(), "sınama uygulaması tam ekran ve önde")
    quickPaste("tam ekran", "tam ekrandan")
    openFront(fullScreen: false)
    quickPaste("masaüstü", "masaustunden")
    openMainWindow()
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
}

say("aşama \(stageName), sürüm \(version); hareketi azalt=\(NSWorkspace.shared.accessibilityDisplayShouldReduceMotion); izinler: erişilebilirlik=\(AXIsProcessTrusted()) olay=\(CGPreflightPostEventAccess()) ekran=\(CGPreflightScreenCaptureAccess())")
if environment["RETINA_DISPLAY"] != nil {
    useRetinaScreen()
} else if screen.width < 1280 {
    useLargeScreen()
}
say("ekran \(Int(screen.width))x\(Int(screen.height))")
if openApp() {
    switch stageName {
    case "yazi": stageWriting()
    case "menu": stageMenu()
    case "tasi": stageMove()
    case "serit": stageStrip()
    case "canta": stageBag()
    case "guncel": stageUpdate()
    case "sira": stageOrder()
    default: stageAll()
    }
}
end()
