#!/bin/bash
# GEÇİCİ: görüntüleyiciyi GitHub'ın Mac'inde gerçek fare ve tuşla dener (goruntuleyici.swift).
# Kullanım: deney.sh <aşama:sürüm:azami saniye>…  (paketler $RUNNER_TEMP/paket içinde)
set -u
[ "${GITHUB_ACTIONS:-}" = true ] || { echo "İzin veritabanını değiştiriyor: yalnız GitHub Actions makinesinde." >&2; exit 2; }
export LANG=en_US.UTF-8
HERE=$(cd "$(dirname "$0")" && pwd)
WORK=$RUNNER_TEMP/is; OUT=$RUNNER_TEMP/sonuc
BUNDLE_ID=com.nurullahyayan.copyboard.tauri
APP=/Applications/CopyBoard.app
LOG="$HOME/Library/Logs/$BUNDLE_ID/copyboard.log"
export PICKER_SIZE=300x380 MAIN_SIZE=350x550 TOAST_SIZE=320x100
ESKI="$HERE/../kaynak" YENI="$HERE/../yeni" # 3.5.0'ın ve düzeltilmiş hâlin kaynağı
export PAGE="$WORK/page.png" SCROLL_PAGE="$YENI/test/e2e/scroll-page.mjs" SECOND_DISPLAY="$WORK/second-display"
mkdir -p "$WORK/FrontApp.app/Contents/MacOS" "$OUT"
die() { echo "::error::$*"; exit 1; }

echo "::group::Araçlar"
sw_vers
sed '/^say("ekran /,$d' "$HERE/../test/e2e/macos/driver.swift" > "$WORK/surucu.swift"
# Açılıştan sonraki ilk yakalama bu makinelerde bazen çok gecikiyor: 8 yerine 40 saniye bekle, süresini yaz.
perl -0pi -e 's/let shown = waitFor\(8\) \{ overlay\(area\) != nil \}/let asked = Date()\n    let shown = waitFor(40) { overlay(area) != nil }\n    if -asked.timeIntervalSinceNow > 2.5 { say("    seçim ekranı \\(String(format: "%.1f", -asked.timeIntervalSinceNow)) sn sonra \\(shown ? "açıldı" : "hâlâ yok")") }/' "$WORK/surucu.swift"
grep -q 'waitFor(40) { overlay' "$WORK/surucu.swift" || echo "[  0.0] ✗ seçim ekranının bekleme süresi uzatılamadı"
cat "$HERE/goruntuleyici.swift" >> "$WORK/surucu.swift"
swiftc -O "$WORK/surucu.swift" -o "$WORK/driver" & a=$!
swiftc -O "$HERE/onde.swift" -o "$WORK/FrontApp.app/Contents/MacOS/FrontApp" & b=$!
if [ "${RETINA:-}" = 1 ]; then
  clang -fobjc-arc -framework Foundation -framework CoreGraphics "$HERE/retina.m" -o "$WORK/retina" || die "retina.m derlenmedi"
  export RETINA_DISPLAY="$WORK/retina"
fi
# Küçük deneyler: uygulamanın sayfası ya da pencere taşıma, WebKit'in ve AppKit'in kendisinde.
for d in hareket ${BIR_KEZ:-} ${DENEYLER:-}; do swiftc -O "$HERE/$d.swift" -o "$WORK/$d" || echo "[  0.0] ✗ $d.swift derlenmedi" & done
case " $*" in *" sira:"*)
  node "$SCROLL_PAGE" make "$PAGE"
  clang -fobjc-arc -framework Foundation -framework CoreGraphics "$YENI/test/e2e/macos/second-display.m" -o "$SECOND_DISPLAY" || die "second-display.m derlenmedi";;
esac
wait $a || die "sürücü derlenmedi"
wait $b || die "sınama penceresi derlenmedi"
wait
cat > "$WORK/FrontApp.app/Contents/Info.plist" <<'P'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>FrontApp</string>
<key>CFBundleIdentifier</key><string>e2e.front-app</string>
<key>CFBundleName</key><string>FrontApp</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleShortVersionString</key><string>1.0</string>
<key>NSHighResolutionCapable</key><true/>
</dict></plist>
P
codesign --force --sign - "$WORK/FrontApp.app"
echo "::endgroup::"

echo "::group::İzinler"
DB="/Library/Application Support/com.apple.TCC/TCC.db"
for service in kTCCServiceSystemPolicyAllFiles kTCCServiceAccessibility kTCCServicePostEvent kTCCServiceListenEvent kTCCServiceScreenCapture; do
  for client in "$BUNDLE_ID|0" "$WORK/driver|1" "$WORK/buyutme|1" "$WORK/tasima|1" "$WORK/canta|1" "/bin/bash|1" "/usr/bin/defaults|1" "/opt/hca/hosted-compute-agent|1"; do
    sudo sqlite3 "$DB" "INSERT OR REPLACE INTO access (service,client,client_type,auth_value,auth_reason,auth_version,indirect_object_identifier,flags) VALUES('$service','${client%|*}',${client#*|},2,4,1,'UNUSED',0);" || die "izin yazılamadı ($service)"
  done
done
APPROVALS="$HOME/Library/Group Containers/group.com.apple.replayd/ScreenCaptureApprovals.plist"
mkdir -p "$(dirname "$APPROVALS")"
for client in "$BUNDLE_ID" "$APP/Contents/MacOS/copyboard" "$APP" "$WORK/driver" /opt/hca/hosted-compute-agent /bin/bash; do
  defaults write "$APPROVALS" "$client" -date "3024-01-01 00:00:00 +0000"
done
killall cfprefsd replayd 2>/dev/null
sudo killall tccd 2>/dev/null; killall tccd 2>/dev/null
sleep 2
echo "::endgroup::"

# Aynı deney iki sayfayla: 3.5.0'ın sayfası (kusur ÇIKMALI) ve düzeltilmiş olan.
echo "[  0.0] geçiş süresi: 3.5.0 $(grep -o 'transition-duration: [^;]*' "$ESKI/src/renderer/shared/tokens.css"), yeni $(grep -o 'transition-duration: [^;]*' "$YENI/src/renderer/shared/tokens.css")"
deneyler() { # <ad> <src'nin bulunduğu klasör>
  for d in ${DENEYLER:-}; do
    echo "[  0.0] ######## deney: $d · $1"
    mkdir -p "$OUT/deney-$d-$3"; export CIKTI="$OUT/deney-$d-$3"
    "$WORK/$d" "$2/src/renderer/viewer/viewer.html" 2>&1 | grep '^\['
  done
}
echo "[  0.0] makinenin ayarı, hareketi azalt: $("$WORK/hareket") ($(defaults read com.apple.universalaccess reduceMotion 2>&1 | tail -1))"
export TUR_SAYISI=1
[ -n "${BIR_KEZ:-}" ] && { echo "[  0.0] ######## deney: $BIR_KEZ"; "$WORK/$BIR_KEZ" 2>&1 | grep '^\['; }
deneyler "3.5.0" "$ESKI" asil
deneyler "yeni" "$YENI" yeni
if [ "${HAREKET:-}" = kapat ]; then
  defaults write com.apple.universalaccess reduceMotion -bool false 2>&1 | tail -1
  [ "$("$WORK/hareket")" = açık ] && { /usr/libexec/PlistBuddy -c "Set :reduceMotion false" "$HOME/Library/Preferences/com.apple.universalaccess.plist" 2>&1 | tail -1; }
  killall cfprefsd 2>/dev/null; sleep 2
  echo "[  0.0] ayar kapatıldı, hareketi azalt: $("$WORK/hareket") ($(defaults read com.apple.universalaccess reduceMotion 2>&1 | tail -1))"
  deneyler "yeni, ayar kapalı" "$YENI" kapali
fi

for is in "$@"; do
  IFS=: read -r ad surum sure <<< "$is"
  paket=$surum; [ "$surum" = eskitilen ] && paket=isaretli
  arsiv="$RUNNER_TEMP/paket/CopyBoard_${paket}_aarch64.app.tar.gz"
  son="$OUT/$ad-$surum"; mkdir -p "$son"
  pkill -f "$APP/Contents/MacOS/" 2>/dev/null; sleep 1
  rm -rf "$APP"; tar xzf "$arsiv" -C /Applications || die "$arsiv açılamadı"
  xattr -dr com.apple.quarantine "$APP" 2>/dev/null
  if [ "$surum" = eskitilen ]; then # aynı paket, kendini 3.4.9 sanıyor: yayındaki 3.5.0'ı güncelleme diye öneriyor
    echo "[  0.0] sürüm yazısı $(grep -ao '3\.5\.0' "$APP/Contents/MacOS/copyboard" | wc -l | tr -d ' ') yerde değişti"
    LC_ALL=C perl -pi -e 's/3\.5\.0/3.4.9/g' "$APP/Contents/MacOS/copyboard"
    /usr/libexec/PlistBuddy -c 'Set :CFBundleShortVersionString 3.4.9' "$APP/Contents/Info.plist"
    codesign --force --sign - --preserve-metadata=entitlements,flags "$APP" 2>&1 | sed 's/^/[  0.0] /'
  fi
  rm -f "$LOG"
  echo "[  0.0] ######## $ad · $surum"
  ( "$WORK/driver" "$APP" "$WORK/FrontApp.app" "$son" "$ad" "$surum" 2>&1 | tee "$son/driver.txt" ) & d=$!
  for ((i = 0; i < sure; i++)); do kill -0 $d 2>/dev/null || break; sleep 1; done
  if kill -0 $d 2>/dev/null; then echo "[999.9] ✗ $ad · $surum: $sure saniyede bitmedi"; pkill -x driver; fi
  wait $d
  cp "$LOG" "$son/" 2>/dev/null
  [ -f "$son/sayfa-1.png" ] || echo "[999.9] albüm yok: sürücü yarıda kaldı"
done
cp "$HOME"/Library/Logs/DiagnosticReports/*opy*oard* "$HOME"/Library/Logs/DiagnosticReports/driver* "$OUT/" 2>/dev/null
exit 0
