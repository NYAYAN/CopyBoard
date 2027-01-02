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

function Test-Viewer {
    foreach ($i in 1..3) { New-Picture $i }
    if (-not (Open-Viewer)) { return }
    Save-Screenshot 'goruntuleyici'
    $crop = { Get-Rect 'crop-btn' }
    # Üst çubuğun boş yeri, üstündeki yazı ve taşımaması gereken yerler
    $r = & $crop; Test-Drag 'görüntüleyici: çubuğun boş yeri' { Get-Viewer } ($r.X - 30) ($r.Y + 14) 130 -50
    $w = Get-Viewer; Test-Drag 'görüntüleyici: çubuktaki yazı' { Get-Viewer } ($w.X + 40) ($w.Y + 22) -130 50
    $more = Get-Rect 'more-btn'; $copy = Get-Rect 'copy-btn'
    Say "    düğmelerin arası: … $(Show-Rect $more), Kopyala $(Show-Rect $copy)"
    Test-Drag 'görüntüleyici: düğmelerin arasındaki çizgi' { Get-Viewer } (($more.Right + $copy.Left) / 2) ($copy.Y + 14) 60 40 -Still
    # Menü açıkken menünün çizgisi
    Invoke-Click (Find-Element -Id more-btn); Start-Sleep 1
    $folder = Get-Rect 'folder-btn'; $delete = Get-Rect 'delete-btn'
    if ($folder -and $delete) {
        Test-Drag 'görüntüleyici: menünün içindeki çizgi' { Get-Viewer } ($folder.X + 60) (($folder.Bottom + $delete.Top) / 2) 50 40 -Still
        Save-Screenshot 'menu'
    } else { Add-Check $false 'menüdeki iki satır bulundu' }
    [Native]::Press($esc); Start-Sleep 1
    # Düğme hâlâ düğme
    Invoke-Click (Find-Element -Id crop-btn); Start-Sleep 1
    Add-Check (Test-Text 'Kalacak alanı') 'görüntüleyici: taşıdıktan sonra Kırp çalışıyor'
    [Native]::Press($esc); Start-Sleep 1
    # Çift tık
    $before = Get-Viewer
    [Ek]::CiftTik($before.X + 40, $before.Y + 22); Start-Sleep 2
    $big = [Native]::Windows($script:app.Id) | Where-Object { [Ek]::IsZoomed($_.Handle) } | Select-Object -First 1
    Save-Screenshot 'cift-tik'
    Add-Check ($null -ne $big) "görüntüleyici: çift tık büyüttü $(Show-Rect $before) → $(Show-Rect $big)"
    if ($big) {
        [Ek]::CiftTik($big.X + 60, $big.Y + 26); Start-Sleep 2
        $again = Get-Viewer
        Add-Check ($again -and $again.Width -eq $before.Width -and $again.Height -eq $before.Height) "görüntüleyici: ikinci çift tık geri aldı $(Show-Rect $again)"
    }
    # Alttaki küçük resimler
    $thumbs = @($automation::RootElement.FindAll('Children', (New-Condition $automation::ProcessIdProperty $script:app.Id)) |
        ForEach-Object { $_.FindAll('Descendants', (New-Condition $automation::NameProperty 'küçük resim')) } |
        ForEach-Object { $_.Current.BoundingRectangle } | Where-Object { -not $_.IsEmpty } | Sort-Object X)
    $gaps = @(for ($i = 1; $i -lt $thumbs.Count; $i++) { [Math]::Round($thumbs[$i].X - $thumbs[$i - 1].Right) })
    Add-Check ($thumbs.Count -ge 3 -and @($gaps | Where-Object { $_ -lt 4 -or $_ -gt 8 }).Count -eq 0) "alttaki küçük resimler yan yana: $(($thumbs | ForEach-Object { Show-Rect $_ }) -join ' ') · aralar $($gaps -join ',')"
    # Büyütme: imlecin altındaki yer yerinde kalmalı. Resim pencereye sığdığı sürece ortada durur; önce büyütülüyor.
    $p = Get-Rect 'viewer-img'; $x = [int]($p.X + $p.Width * 0.6); $y = [int]($p.Y + $p.Height * 0.4)
    [Ek]::Buyut($x, $y, 120) # bir kertik: 2,7 kat
    foreach ($n in 1..3) {
        $a = Get-Rect 'viewer-img'
        [Ek]::Buyut($x, $y, 30)
        $b = Get-Rect 'viewer-img'
        if (-not $a -or -not $b) { Add-Check $false 'büyütürken resmin yeri okundu'; break }
        $sx = [Math]::Round($b.X + ($x - $a.X) / $a.Width * $b.Width - $x); $sy = [Math]::Round($b.Y + ($y - $a.Y) / $a.Height * $b.Height - $y)
        Add-Check ($b.Width -gt $a.Width -and [Math]::Abs($sx) -le 4 -and [Math]::Abs($sy) -le 4) "büyütme ${n}: imlecin altındaki yer $sx,$sy kaydı ($(Show-Rect $a) → $(Show-Rect $b))"
    }
    Save-Screenshot 'buyutunce'
    Invoke-Click (Find-Element -Id close-btn)
    Add-Check (Wait-Until 4 { -not (Get-Viewer) }) 'görüntüleyici × ile kapandı'
}

function Test-MainBar {
    [Native]::Press($alt, $keyV)
    if (-not (Wait-Until 5 { Get-MainWindow })) { return Add-Check $false 'Alt+V ana pencereyi açtı' }
    Start-Sleep 1
    # Galeriden sonra pencere galeride açılıyor; arama kutusu geçmişte.
    $box = Find-Element -Id search-input
    if (-not $box) { $back = Find-Element -Id back-btn; if ($back) { Invoke-Click $back; $box = Wait-Element 4 -Id search-input } }
    if (-not $box) { Save-Screenshot 'arama-kutusu-yok'; return Add-Check $false 'ana pencerede arama kutusu bulundu' }
    Invoke-Click $box; [Native]::Press(0x41); [Native]::Press(0x42)
    $g = Get-Rect 'gallery-btn'
    if (-not $g) { $g = Get-Rect 'minimize-btn' }
    Test-Drag 'ana pencere: çubuğun boş yeri' { Get-MainWindow } ($g.X - 20) ($g.Y + 14) -140 -60
    [Native]::Press(0x43); Start-Sleep -Milliseconds 500
    $box = Find-Element -Id search-input
    $text = try { $box.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern).Current.Value } catch { '?' }
    Add-Check ($text -eq 'abc') "ana pencere: taşırken klavye arama kutusunda kaldı ($text)"
    $w = Get-MainWindow
    [Ek]::CiftTik($w.X + 150, $w.Y + 20); Start-Sleep 1
    $n = Get-MainWindow
    Add-Check ($n -and $n.X -eq $w.X -and $n.Y -eq $w.Y) "ana pencere: çift tık bir şey yapmadı $(Show-Rect $n)"
    Save-Screenshot 'ana-pencere'
    [Native]::Press($esc); Start-Sleep -Milliseconds 400; [Native]::Press($esc)
    if (Get-MainWindow) { [Native]::Press($esc) }
}

foreach ($test in 'Test-Viewer', 'Test-MainBar') {
    Say "== $test"
    try { & $test } catch { Save-Screenshot 'beklenmedik-hata'; Say $_.ScriptStackTrace; Add-Check $false "${test}: $($_.Exception.Message)"; [Native]::Press($esc) }
}
$script:app.Refresh()
Add-Check (-not $script:app.HasExited) 'deneme boyunca çökmedi'
$failed = @($checks | Where-Object { -not $_.ok })
Say "SONUÇ: $($checks.Count - $failed.Count)/$($checks.Count)"
foreach ($f in $failed) { Say "  ✗ $($f.what)" }
if (Test-Path $logFile) { Copy-Item $logFile $Out }
exit 0
