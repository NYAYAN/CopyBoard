// GEÇİCİ: Mac'in "Hareketi azalt" ayarı açık mı?
import AppKit
print(NSWorkspace.shared.accessibilityDisplayShouldReduceMotion ? "açık" : "kapalı")
