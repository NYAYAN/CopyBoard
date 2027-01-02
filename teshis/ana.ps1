# GEÇİCİ: görüntüleyicinin ve ana pencerenin üst çubuğu, alttaki küçük resimler, büyütme; GitHub'ın Windows'unda gerçek fareyle.
# Kullanım: pencere.ps1 <sürüm adı> <açık|kapalı: Windows'un animasyon efektleri>
param([string]$Ad, [string]$Animasyon)
$ErrorActionPreference = 'Stop'
$kok = (Get-Location).Path
$env:E2E_OLD = '3.4.0'; $env:E2E_NEW = '3.5.0'
New-Item -ItemType Directory -Force "$env:RUNNER_TEMP/is" | Out-Null
$kaynak = Get-Content "$kok/test/e2e/windows/run.ps1" -Raw -Encoding utf8
$kesim = $kaynak.IndexOf('Say "ekran $($screen.Width)')
if ($kesim -lt 0) { throw 'run.ps1 değişmiş: kesme yeri yok' }
Set-Content "$kok/test/e2e/windows/ortak.ps1" $kaynak.Substring(0, $kesim) -Encoding utf8BOM
. "$kok/test/e2e/windows/ortak.ps1" "$env:RUNNER_TEMP/is" "$env:RUNNER_TEMP/sonuc"
Add-Type @'
using System; using System.Runtime.InteropServices; using System.Threading;
public static class Ek {
    [DllImport("user32.dll", SetLastError = true)] static extern bool SystemParametersInfo(uint a, uint p, IntPtr v, uint f);
    [DllImport("user32.dll", SetLastError = true)] static extern bool SystemParametersInfo(uint a, uint p, out int v, uint f);
    [DllImport("user32.dll")] static extern void mouse_event(uint f, int x, int y, uint d, UIntPtr e);
    [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
    static void Git(int x, int y) { SetCursorPos(x, y); mouse_event(1, 0, 0, 0, UIntPtr.Zero); }
    [DllImport("user32.dll")] static extern void keybd_event(byte vk, byte scan, uint f, UIntPtr e);
    [DllImport("user32.dll")] public static extern bool IsZoomed(IntPtr h);
    public static void Animasyon(bool on) { SystemParametersInfo(0x1043, 0, (IntPtr)(on ? 1 : 0), 3); }
    public static int Animasyon() { int v; SystemParametersInfo(0x1042, 0, out v, 0); return v; }
    public static void Bas(int x, int y, bool asagi) { Git(x, y); mouse_event(asagi ? 2u : 4u, 0, 0, 0, UIntPtr.Zero); }
    public static void CiftTik(int x, int y) {
        Git(x, y); Thread.Sleep(250);
        for (int i = 0; i < 2; i++) { mouse_event(2, 0, 0, 0, UIntPtr.Zero); Thread.Sleep(50); mouse_event(4, 0, 0, 0, UIntPtr.Zero); Thread.Sleep(70); }
    }
    /// Ctrl basılıyken tekerlek yukarı; bir kertik 120.
    public static void Buyut(int x, int y, uint adim) {
        Git(x, y); Thread.Sleep(200);
        keybd_event(0x11, 0x1D, 0, UIntPtr.Zero); Thread.Sleep(60);
        mouse_event(0x0800, 0, 0, adim, UIntPtr.Zero); Thread.Sleep(150);
        keybd_event(0x11, 0x1D, 2, UIntPtr.Zero); Thread.Sleep(400);
    }
}
'@
[Ek]::Animasyon($Animasyon -eq 'açık')
Start-Process (Get-ChildItem "$kok/paket" -Recurse -Filter *-setup.exe | Select-Object -First 1).FullName -ArgumentList '/S' -Wait
Start-Process $exe
$null = Wait-Until 20 { $script:app = Get-Process copyboard -ErrorAction SilentlyContinue | Select-Object -First 1; $null -ne $script:app }
Start-Sleep 6
Say "$Ad, kurulu $(Get-InstalledVersion) · ekran $($screen.Width)x$($screen.Height) · animasyonlar $(if ([Ek]::Animasyon()) { 'açık' } else { 'kapalı' })"

function Get-Viewer { Get-AppWindow { $_.Width -ge 470 -and $_.Width -lt $screen.Width - 1 -and $_.Height -ge 310 } }
function Get-Rect([string]$Id) { $e = Find-Element -Id $Id; if ($e) { $e.Current.BoundingRectangle } }
function Show-Rect($r) { if ($r) { '({0:n0},{1:n0}) {2:n0}x{3:n0}' -f $r.X, $r.Y, $r.Width, $r.Height } else { 'yok' } }
# Çeker ve pencerenin ne kadar gittiğini ölçer. Taşınmaması beklenen yer için $dx = $null.
function Test-Drag($what, [scriptblock]$window, $x, $y, $dx, $dy, [switch]$Still) {
    $before = & $window
    [Native]::Drag([int]$x, [int]$y, [int]($x + $dx), [int]($y + $dy))
    Start-Sleep -Milliseconds 600
    $after = & $window
    if (-not $before -or -not $after) { return Add-Check $false "${what}: pencere bulunamadı" }
    $gx = $after.X - $before.X; $gy = $after.Y - $before.Y
    $ok = if ($Still) { $gx -eq 0 -and $gy -eq 0 } else { [Math]::Abs($gx - $dx) -le 12 -and [Math]::Abs($gy - $dy) -le 12 }
    Add-Check $ok "$what $(if ($Still) { 'taşımıyor' } else { 'taşıyor' }) (çekilen $dx,$dy, giden $gx,$gy)"
}
function New-Picture($i) {
    Open-Front
    $before = Get-GalleryCount
    if (-not (Open-Overlay "resim $i" $key9)) { return }
    [Native]::Drag(200, 160, 200 + 420 + 60 * $i, 160 + 300)
    $copy = Wait-Element 8 -Id btn-copy
    if (-not $copy) { Add-Check $false "resim ${i}: Kopyala bulundu"; [Native]::Press($esc); return }
    Start-Sleep 1
    Invoke-Click (Find-Element -Id btn-copy)
    Add-Check (Wait-Until 6 { (Get-GalleryCount) -gt $before }) "resim $i galeriye girdi"
    Start-Sleep 2
}
function Open-Viewer {
    [Native]::Press($alt, $keyV)
    if (-not (Wait-Until 5 { Get-MainWindow })) { Add-Check $false 'Alt+V ana pencereyi açtı'; return $false }
    Start-Sleep 1
    Invoke-Click (Wait-Element 4 -Id gallery-btn)
    Start-Sleep 1
    $large = Wait-Element 5 -Id gallery-view-btn
    if (-not $large) { Save-Screenshot 'galeri'; Add-Check $false 'galeride Büyük Görüntüle bulundu'; return $false }
    Invoke-Click $large
    $open = Wait-Until 10 { (Get-Viewer) -and (Get-Rect 'copy-btn') }
    Add-Check $open "görüntüleyici açıldı $(Show-Rect (Get-Viewer))"
    Start-Sleep 2
    $open
}

# Ana pencere hangi adımda kayboluyor? Her adımdan sonra pencerenin yeri ve öndeki süreç.
function Open-Main {
    for ($n = 0; $n -lt 3 -and -not (Get-MainWindow); $n++) { [Native]::Press($alt, $keyV); $null = Wait-Until 3 { Get-MainWindow } }
    Start-Sleep 1
    $null = Wait-Element 3 -Id search-input
}
function Show-State($what) {
    $front = [Native]::ForegroundProcess()
    $name = if ($front) { (Get-Process -Id $front -ErrorAction SilentlyContinue).ProcessName }
    Say "    $what → ana pencere $(Show-Rect (Get-MainWindow)), öndeki süreç $name"
}
function Close-Main { foreach ($n in 1..3) { if (Get-MainWindow) { [Native]::Press($esc); Start-Sleep -Milliseconds 500 } } }

function Test-Plain {
    Open-Front; Open-Main; Show-State 'açıldı'
    $g = Get-Rect 'gallery-btn'; Say "    galeri düğmesi $(Show-Rect $g)"
    $x = [int]($g.X - 20); $y = [int]($g.Y + 14)
    Save-Screenshot 'once'
    [Native]::Move($x, $y); Start-Sleep -Milliseconds 300; Show-State 'imleç çubukta'
    [Ek]::Bas($x, $y, $true); Start-Sleep -Milliseconds 400; Show-State 'basıldı'
    foreach ($i in 1..6) { [Native]::Move($x - 20 * $i, $y - 10 * $i); Start-Sleep -Milliseconds 60 }
    Start-Sleep -Milliseconds 200; Show-State 'çekildi (-120,-60)'
    [Ek]::Bas($x - 120, $y - 60, $false); Start-Sleep -Milliseconds 600; Show-State 'bırakıldı'
    Save-Screenshot 'sonra'
    Add-Check ($null -ne (Get-MainWindow)) 'ana pencere çekildikten sonra ekranda'
    Close-Main
}
function Test-Typed {
    Open-Front; Open-Main; Show-State 'açıldı'
    Invoke-Click (Find-Element -Id search-input); Start-Sleep -Milliseconds 300; Show-State 'arama kutusuna tıklandı'
    [Native]::Press(0x41); [Native]::Press(0x42); Start-Sleep -Milliseconds 400; Show-State 'ab yazıldı'
    Save-Screenshot 'yazinca'
    $g = Get-Rect 'gallery-btn'; $before = Get-MainWindow
    if (-not $g -or -not $before) { Add-Check $false 'yazdıktan sonra pencere duruyor'; return }
    [Native]::Drag([int]($g.X - 20), [int]($g.Y + 14), [int]($g.X - 160), [int]($g.Y - 46)); Start-Sleep -Milliseconds 600; Show-State 'çekildi (-140,-60)'
    $after = Get-MainWindow
    Add-Check ($after -and $after.X - $before.X -eq -140 -and $after.Y - $before.Y -eq -60) "ana pencere taşındı $(Show-Rect $before) → $(Show-Rect $after)"
    [Native]::Press(0x43); Start-Sleep -Milliseconds 500
    $box = Find-Element -Id search-input
    $text = try { $box.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern).Current.Value } catch { '?' }
    Add-Check ($text -eq 'abc') "taşırken klavye arama kutusunda kaldı ($text)"
    $w = Get-MainWindow
    if ($w) {
        [Ek]::CiftTik($w.X + 150, $w.Y + 20); Start-Sleep 1; $n = Get-MainWindow
        Add-Check ($n -and $n.X -eq $w.X -and $n.Y -eq $w.Y -and $n.Width -eq $w.Width) "ana pencerede çift tık bir şey yapmadı $(Show-Rect $n)"
    }
    Close-Main
}

foreach ($test in 'Test-Plain', 'Test-Typed', 'Test-Plain') {
    Say "== $test"
    try { & $test } catch { Save-Screenshot 'beklenmedik-hata'; Say $_.ScriptStackTrace; Add-Check $false "${test}: $($_.Exception.Message)"; [Native]::Press($esc) }
}
Get-Content $logFile -Encoding utf8 -ErrorAction SilentlyContinue | Select-Object -Last 25 | ForEach-Object { Say "    günlük: $_" }
$script:app.Refresh()
Add-Check (-not $script:app.HasExited) 'deneme boyunca çökmedi'
$failed = @($checks | Where-Object { -not $_.ok })
Say "SONUÇ: $($checks.Count - $failed.Count)/$($checks.Count)"
foreach ($f in $failed) { Say "  ✗ $($f.what)" }
if (Test-Path $logFile) { Copy-Item $logFile $Out }
exit 0
