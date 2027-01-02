#!/bin/bash
# Önceki sürümü GitHub'ın Mac'inde açar, kendini sınanan sürüme güncelletir ve yeni sürümü
# gerçek tuş ve fareyle dener (driver.swift). Hazırlığı prepare.mjs yapmış olmalı.
#
# Sınama araçlarına ve uygulamaya macOS izinlerini veritabanına yazarak veriyor. Bu yalnız
# GitHub'ın makinelerinde mümkün (SIP kapalı) ve yalnız orada istenir.
#
# Kullanım: test/e2e/macos/run.sh <iş klasörü> <sonuç klasörü>
set -u
if [ "${GITHUB_ACTIONS:-}" != true ]; then
  echo "Bu betik makinenin izin veritabanını değiştiriyor: yalnız GitHub Actions makinesinde koşar." >&2
  exit 2
fi
export LANG=en_US.UTF-8
HERE=$(cd "$(dirname "$0")" && pwd)
REPO=$(cd "$HERE/../../.." && pwd)
WORK=$1; OUT=$2
BUNDLE_ID=com.nurullahyayan.copyboard.tauri
mkdir -p "$OUT"

die() { echo "::error::$*"; exit 1; }

# Pencere boyutları sürücüye kaynaktan: tasarım değişince sınama kendiliğinden uyuyor.
size_of() { # <dosya> <genişlik sabiti> <yükseklik sabiti>
  local v
  v=$(for name in "$2" "$3"; do sed -nE "s/^const $name: f64 = ([0-9]+)\.0;.*/\1/p" "$REPO/src-tauri/src/windows/$1.rs"; done | paste -sd x -)
  [[ "$v" =~ ^[0-9]+x[0-9]+$ ]] && echo "$v"
}
PICKER_SIZE=$(size_of quickpaste W H) || die "quickpaste.rs içinde W ve H bulunamadı"
MAIN_SIZE=$(size_of main_window WIDTH HEIGHT) || die "main_window.rs içinde WIDTH ve HEIGHT bulunamadı"
TOAST_SIZE=$(size_of toast WIDTH HEIGHT) || die "toast.rs içinde WIDTH ve HEIGHT bulunamadı"
export PICKER_SIZE MAIN_SIZE TOAST_SIZE

echo "::group::Ortam"
sw_vers; uname -m; csrutil status || true
echo "pencereler: seçici $PICKER_SIZE, ana $MAIN_SIZE, bildirim $TOAST_SIZE"
echo "::endgroup::"

echo "::group::Araçlar"
swiftc -O "$HERE/driver.swift" -o "$WORK/driver" || die "driver.swift derlenmedi"
clang -fobjc-arc -framework Foundation -framework CoreGraphics "$HERE/second-display.m" -o "$WORK/second-display" \
  || die "second-display.m derlenmedi"
export SECOND_DISPLAY="$WORK/second-display" STAND_IN_LOG="$WORK/stand-in.log"
export PAGE="$WORK/page.png" SCROLL_PAGE="$HERE/../scroll-page.mjs"
mkdir -p "$WORK/FrontApp.app/Contents/MacOS"
swiftc -O "$HERE/front-app.swift" -o "$WORK/FrontApp.app/Contents/MacOS/FrontApp" || die "front-app.swift derlenmedi"
# Kimliğinde "copyboard" geçmemeli: uygulama onu kendisi sanar ve yapıştırmaz (paste.rs `is_self`).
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

echo "::group::Kurulu sürüm ($E2E_OLD)"
tar xzf "$WORK"/previous/*.app.tar.gz -C /Applications || die "önceki sürüm açılamadı"
APP=/Applications/CopyBoard.app
/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$APP/Contents/Info.plist"
echo "::endgroup::"

echo "::group::DMG"
# Elle kuranlar DMG'yi alıyor; içindeki uygulama güncellemeyle gelenin aynısı olmalı. Sürücü
# karşılaştırıyor. DMG lisans onayı soruyor: `yes` onaylıyor, PAGER metni beklemeden geçiyor.
mkdir -p "$WORK/dmg"
yes | PAGER=cat hdiutil attach -nobrowse -readonly -mountpoint "$WORK/dmg" "$WORK"/release/*.dmg > /dev/null \
  || die "DMG açılmadı"
DMG_CDHASH=$(codesign -dvvv "$WORK/dmg/CopyBoard.app" 2>&1 | sed -n 's/^CDHash=//p')
echo "DMG'deki uygulama: ${DMG_CDHASH:-imzasız}"
hdiutil detach "$WORK/dmg" > /dev/null
export DMG_CDHASH
echo "::endgroup::"

echo "::group::İzinler"
DB="/Library/Application Support/com.apple.TCC/TCC.db"
# client_type: 0 uygulama kimliği, 1 dosya yolu.
for service in kTCCServiceAccessibility kTCCServicePostEvent kTCCServiceListenEvent kTCCServiceScreenCapture; do
  for client in "$BUNDLE_ID|0" "$WORK/driver|1" "/bin/bash|1" "/opt/hca/hosted-compute-agent|1"; do
    sudo sqlite3 "$DB" "INSERT OR REPLACE INTO access (service,client,client_type,auth_value,auth_reason,auth_version,indirect_object_identifier,flags) VALUES('$service','${client%|*}',${client#*|},2,4,1,'UNUSED',0);" \
      || die "izin yazılamadı ($service): macOS'un izin veritabanı değişmiş olabilir"
  done
done
# macOS 15+: izin olsa da ilk yakalamada bir hatırlatma çıkıyor; önceden onaylı sayılsın.
APPROVALS="$HOME/Library/Group Containers/group.com.apple.replayd/ScreenCaptureApprovals.plist"
mkdir -p "$(dirname "$APPROVALS")"
for client in "$BUNDLE_ID" "$APP/Contents/MacOS/copyboard" "$APP" "$WORK/driver" /opt/hca/hosted-compute-agent /bin/bash; do
  defaults write "$APPROVALS" "$client" -date "3024-01-01 00:00:00 +0000"
done
killall cfprefsd replayd 2>/dev/null
sudo killall tccd 2>/dev/null; killall tccd 2>/dev/null
sleep 2
echo "::endgroup::"

"$WORK/driver" "$APP" "$WORK/FrontApp.app" "$OUT" "$E2E_OLD" "$E2E_NEW" 2>&1 | tee "$OUT/driver.txt"
status=${PIPESTATUS[0]}

echo "::group::Uygulamanın günlüğü"
LOG="$HOME/Library/Logs/$BUNDLE_ID/copyboard.log"
[ -f "$LOG" ] && cp "$LOG" "$OUT/" && tail -80 "$LOG"
cat "$WORK/stand-in.log"; cp "$WORK/stand-in.log" "$OUT/"
echo "::endgroup::"
for dir in "$HOME/Library/Logs/DiagnosticReports" /Library/Logs/DiagnosticReports; do
  cp "$dir"/*opy*oard* "$OUT/" 2>/dev/null
done
exit "$status"
