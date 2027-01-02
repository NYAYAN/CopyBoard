# CopyBoard'un Windows paketini GitHub'ın makinesinde DIŞARIDAN dener: önceki sürümü kurar,
# kendini sınanan sürüme güncelletir, sonra yeni sürümü gerçek tuş ve fareyle kullanır. Sonuç
# pencere listesinden, erişilebilirlik ağacından, panodan ve diskteki dosyalardan okunuyor;
# uygulamanın içinde sınama kodu yok. Hazırlığı prepare.mjs yapmış olmalı.
#
# Pencereler boyutlarından tanınıyor (Rust kaynağından okunuyor), düğmeler sayfadaki
# kimliklerinden: WebView2 onları erişilebilirlik ağacına AutomationId olarak veriyor.
#
# Uygulamayı kuruyor, panoyu ve fareyi kullanıyor: yalnız GitHub Actions makinesinde.
#
# Kullanım: test/e2e/windows/run.ps1 <iş klasörü> <sonuç klasörü>
param([Parameter(Mandatory)][string]$Work, [Parameter(Mandatory)][string]$Out)
$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true') {
    throw 'Bu betik uygulamayı kurup fareyi ve panoyu kullanıyor: yalnız GitHub Actions makinesinde koşar.'
}
$repo = (Resolve-Path "$PSScriptRoot/../../..").Path
$oldVersion = $env:E2E_OLD
$newVersion = $env:E2E_NEW
$exe = "$env:LOCALAPPDATA\CopyBoard\copyboard.exe"
$logFile = "$env:LOCALAPPDATA\com.nurullahyayan.copyboard.tauri\logs\copyboard.log"
$videosDir = "$env:APPDATA\com.nurullahyayan.copyboard.tauri\videos"
$galleryDir = "$env:APPDATA\com.nurullahyayan.copyboard.tauri\screenshots"
New-Item -ItemType Directory -Force $Out | Out-Null

Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, System.Windows.Forms, System.Drawing
Add-Type @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

public class AppWindow { public IntPtr Handle; public int X, Y, Width, Height; }

public static class Native {
    [StructLayout(LayoutKind.Sequential)] struct RECT { public int Left, Top, Right, Bottom; }
    delegate bool EnumProc(IntPtr h, IntPtr l);
    [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc p, IntPtr l);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
    [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h, int a, out int v, int size);
    [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h, int a, out RECT v, int size);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr FindWindow(string c, string t);
    [DllImport("user32.dll")] static extern IntPtr SendMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
    [DllImport("user32.dll")] static extern int GetMenuItemCount(IntPtr menu);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetMenuString(IntPtr menu, uint i, StringBuilder s, int n, uint f);
    [DllImport("user32.dll")] static extern bool GetMenuItemRect(IntPtr h, IntPtr menu, uint i, out RECT r);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern uint GetClipboardSequenceNumber();
    [DllImport("user32.dll")] static extern bool OpenClipboard(IntPtr h);
    [DllImport("user32.dll")] static extern bool CloseClipboard();
    [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
    [DllImport("user32.dll")] static extern void mouse_event(uint f, int x, int y, uint d, UIntPtr e);
    [DllImport("user32.dll")] static extern void keybd_event(byte vk, byte scan, uint f, UIntPtr e);
    [DllImport("user32.dll")] static extern uint MapVirtualKey(uint code, uint type);
    const int DWMWA_EXTENDED_FRAME_BOUNDS = 9, DWMWA_CLOAKED = 14;
    const uint MN_GETHMENU = 0x01E1, MF_BYPOSITION = 0x400;

    /// Sürecin ekranda görünen üst düzey pencereleri, önden arkaya. Ölçü GÖRÜNEN çerçeve:
    /// gölgeli pencerede GetWindowRect görünmez kenarlıkları da sayıyor.
    public static List<AppWindow> Windows(int pid) {
        var list = new List<AppWindow>();
        EnumWindows((h, l) => {
            uint owner; GetWindowThreadProcessId(h, out owner);
            int cloaked; RECT r;
            if (owner == pid && IsWindowVisible(h) && !IsIconic(h)
                && (DwmGetWindowAttribute(h, DWMWA_CLOAKED, out cloaked, 4) != 0 || cloaked == 0)
                && (DwmGetWindowAttribute(h, DWMWA_EXTENDED_FRAME_BOUNDS, out r, 16) == 0 || GetWindowRect(h, out r))
                && r.Right > r.Left && r.Bottom > r.Top)
                list.Add(new AppWindow { Handle = h, X = r.Left, Y = r.Top, Width = r.Right - r.Left, Height = r.Bottom - r.Top });
            return true;
        }, IntPtr.Zero);
        return list;
    }

    /// Öndeki pencerenin süreci.
    public static int ForegroundProcess() { uint pid; GetWindowThreadProcessId(GetForegroundWindow(), out pid); return (int)pid; }

    public static bool MenuOpen() { var h = FindWindow("#32768", null); return h != IntPtr.Zero && IsWindowVisible(h); }

    /// Açık menüde adı böyle başlayan öğenin ortası; yoksa boş dizi.
    public static int[] MenuItem(string name) {
        var menu = SendMessage(FindWindow("#32768", null), MN_GETHMENU, IntPtr.Zero, IntPtr.Zero);
        for (uint i = 0; i < GetMenuItemCount(menu); i++) {
            var text = new StringBuilder(200); RECT r;
            GetMenuString(menu, i, text, text.Capacity, MF_BYPOSITION);
            if (text.ToString().StartsWith(name) && GetMenuItemRect(IntPtr.Zero, menu, i, out r))
                return new[] { (r.Left + r.Right) / 2, (r.Top + r.Bottom) / 2 };
        }
        return new int[0];
    }

    public static void Move(int x, int y) { SetCursorPos(x, y); mouse_event(1, 0, 0, 0, UIntPtr.Zero); }

    /// İmleci götürür, bir insan kadar bekler, BİR KEZ tıklar.
    public static void Click(int x, int y) {
        Move(x, y); Thread.Sleep(250);
        mouse_event(2, 0, 0, 0, UIntPtr.Zero); Thread.Sleep(60); mouse_event(4, 0, 0, 0, UIntPtr.Zero);
    }

    public static void Drag(int x1, int y1, int x2, int y2) {
        Move(x1, y1); Thread.Sleep(200);
        mouse_event(2, 0, 0, 0, UIntPtr.Zero);
        for (int i = 1; i <= 12; i++) { Move(x1 + (x2 - x1) * i / 12, y1 + (y2 - y1) * i / 12); Thread.Sleep(30); }
        Thread.Sleep(200); // bırakmadan önce duruyor: sayfa son adımı bir kare sonra işliyor
        mouse_event(4, 0, 0, 0, UIntPtr.Zero);
    }

    /// Tuşlar birlikte: sırayla basılıyor, tersinden bırakılıyor.
    public static void Press(params byte[] keys) {
        foreach (var k in keys) { keybd_event(k, (byte)MapVirtualKey(k, 0), 0, UIntPtr.Zero); Thread.Sleep(40); }
        for (int i = keys.Length - 1; i >= 0; i--) { keybd_event(keys[i], (byte)MapVirtualKey(keys[i], 0), 2, UIntPtr.Zero); Thread.Sleep(40); }
    }

    static Thread watcher;
    static volatile bool watching;
    static int looks;

    /// Panoya bakıp duran ikinci bir program: pano geçmişi, uzak masaüstü, Office böyle yapıyor.
    public static void WatchClipboard() {
        watching = true; looks = 0;
        watcher = new Thread(() => {
            while (watching) { if (OpenClipboard(IntPtr.Zero)) { looks++; CloseClipboard(); } Thread.Sleep(5); }
        }) { IsBackground = true };
        watcher.Start();
    }
    public static int StopWatching() { watching = false; watcher.Join(); return looks; }
}
'@
$ctrl = 0x11; $shift = 0x10; $alt = 0x12; $esc = 0x1B; $enter = 0x0D; $printScreen = 0x2C
$homeKey = 0x24; $keyV = 0x56; $key0 = 0x30; $key2 = 0x32; $key4 = 0x34; $key8 = 0x38; $key9 = 0x39
$screen = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds

# ── Sonuçlar ─────────────────────────────────────────────────────────────────
$checks = [System.Collections.Generic.List[object]]::new()
$clock = [Diagnostics.Stopwatch]::StartNew()
function Say($text) { '[{0,6:n1}] {1}' -f $clock.Elapsed.TotalSeconds, $text | Out-Host }
function Add-Check($ok, $what) {
    $checks.Add([ordered]@{ ok = [bool]$ok; what = $what })
    Say "$(if ($ok) { '✓' } else { '✗' }) $what"
}

# ── Beklemek, bulmak ─────────────────────────────────────────────────────────
function Wait-Until($seconds, [scriptblock]$condition) {
    $end = (Get-Date).AddSeconds($seconds)
    do { if (& $condition) { return $true }; Start-Sleep -Milliseconds 100 } while ((Get-Date) -lt $end)
    return $false
}
function Get-AppLog { if (Test-Path $logFile) { Get-Content $logFile -Raw -Encoding utf8 } else { '' } }
function Get-LogCount($text) { [regex]::Matches((Get-AppLog), [regex]::Escape($text)).Count }
function Get-InstalledVersion { (Get-Item $exe).VersionInfo.ProductVersion }

function Get-Size($file, $width, $height) {
    $source = Get-Content "$repo/src-tauri/src/windows/$file.rs" -Raw
    $v = foreach ($name in $width, $height) { if ($source -match "(?m)^const ${name}: f64 = (\d+)\.0;") { [int]$Matches[1] } }
    if (@($v).Count -ne 2) { throw "$file.rs içinde $width ve $height bulunamadı" }
    [pscustomobject]@{ Width = $v[0]; Height = $v[1] }
}
$pickerSize = Get-Size quickpaste W H
$mainSize = Get-Size main_window WIDTH HEIGHT
$toastSize = Get-Size toast WIDTH HEIGHT

function Get-AppWindow([scriptblock]$filter) { [Native]::Windows($script:app.Id) | Where-Object $filter | Select-Object -First 1 }
function Get-Picker { Get-AppWindow { [Math]::Abs($_.Width - $pickerSize.Width) -le 4 -and [Math]::Abs($_.Height - $pickerSize.Height) -le 4 } }
function Get-MainWindow { Get-AppWindow { [Math]::Abs($_.Width - $mainSize.Width) -le 4 -and [Math]::Abs($_.Height - $mainSize.Height) -le 4 } }
# Bildirim yüksekliğini içeriğine göre alıyor (en çok 400, bkz. windows/toast.rs).
function Get-Toast { Get-AppWindow { [Math]::Abs($_.Width - $toastSize.Width) -le 4 -and $_.Height -le 404 } }
function Get-Overlay { Get-AppWindow { $_.Width -ge $screen.Width - 1 -and $_.Height -ge $screen.Height - 1 } }
function Show-Windows($title) {
    Say $title
    foreach ($w in [Native]::Windows($script:app.Id)) { Say "    ($($w.X),$($w.Y)) $($w.Width)x$($w.Height)" }
}

$automation = [System.Windows.Automation.AutomationElement]
function New-Condition($property, $value) { New-Object System.Windows.Automation.PropertyCondition $property, $value }
# Uygulamanın pencerelerinde, sayfadaki kimliğiyle (ya da görünen adıyla) öğe.
function Find-Element([string]$Id, [string]$Name) {
    $wanted = if ($Id) { New-Condition $automation::AutomationIdProperty $Id } else { New-Condition $automation::NameProperty $Name }
    try {
        foreach ($w in $automation::RootElement.FindAll('Children', (New-Condition $automation::ProcessIdProperty $script:app.Id))) {
            foreach ($e in $w.FindAll('Descendants', $wanted)) { if (-not $e.Current.BoundingRectangle.IsEmpty) { return $e } }
        }
    } catch [System.Windows.Automation.ElementNotAvailableException] { }
}
# Yazısında bu geçen öğe. Listenin satırları tek öğe: adında saat da yazıyor. Tıklanacaksa
# ekranda yeri olan aranıyor (-OnScreen); aynı metin gizli bir pencerede de durabiliyor.
function Find-Text($fragment, [switch]$OnScreen) {
    try {
        foreach ($w in $automation::RootElement.FindAll('Children', (New-Condition $automation::ProcessIdProperty $script:app.Id))) {
            foreach ($e in $w.FindAll('Descendants', [System.Windows.Automation.Condition]::TrueCondition)) {
                if ($e.Current.Name -like "*$fragment*" -and -not ($OnScreen -and $e.Current.BoundingRectangle.IsEmpty)) { return $e }
            }
        }
    } catch [System.Windows.Automation.ElementNotAvailableException] { }
}
function Test-Text($fragment) { $null -ne (Find-Text $fragment) }
function Wait-Element($seconds, [string]$Id, [string]$Name, [string]$Text) {
    $script:element = $null
    $null = Wait-Until $seconds {
        $script:element = if ($Text) { Find-Text $Text -OnScreen } else { Find-Element -Id $Id -Name $Name }
        $null -ne $script:element
    }
    $script:element
}
function Invoke-Click($element) {
    $r = $element.Current.BoundingRectangle
    [Native]::Click([int]($r.X + $r.Width / 2), [int]($r.Y + $r.Height / 2))
}

# Pano o an başka bir programda olabiliyor; o zaman boş sayılıyor ve yeniden soruluyor.
function Get-ClipboardImage { try { [System.Windows.Forms.Clipboard]::GetImage() } catch [System.Runtime.InteropServices.ExternalException] { } }
function Get-ClipboardText { try { Get-Clipboard -Raw } catch { } }
# Seçim ekranı kapanırken sayfası yenileniyor ve yarıda kalan komut ikinci kez gönderilebiliyor
# (bkz. windows/capture_pool.rs `load_page`). Öyle olsaydı pano birazdan yeniden yazılırdı.
function Test-ClipboardStill {
    Start-Sleep -Milliseconds 300 # yazan işini bitirsin
    $before = [Native]::GetClipboardSequenceNumber()
    Start-Sleep 3
    $before -eq [Native]::GetClipboardSequenceNumber()
}

$shots = 0
function Save-Screenshot($name) {
    $script:shots++
    $image = New-Object System.Drawing.Bitmap $screen.Width, $screen.Height
    $g = [System.Drawing.Graphics]::FromImage($image)
    try { $g.CopyFromScreen($screen.Location, [System.Drawing.Point]::Empty, $screen.Size) } catch { Say "ekran görüntüsü alınamadı: $_" }
    $image.Save(('{0}\{1:00}-{2}.png' -f $Out, $script:shots, $name)); $g.Dispose(); $image.Dispose()
}

# ── Öndeki uygulama ──────────────────────────────────────────────────────────
$frontState = "$Work/front.json"
function Get-Front {
    foreach ($try in 1..5) {
        try { return Get-Content $frontState -Raw -Encoding utf8 -ErrorAction Stop | ConvertFrom-Json } catch { Start-Sleep -Milliseconds 50 }
    }
}
function Open-Front($text = '', $page = '') {
    if ($script:front -and -not $script:front.HasExited) { Stop-Process $script:front -Force; $script:front.WaitForExit() }
    Remove-Item $frontState -ErrorAction SilentlyContinue
    # -NoNewWindow: `-WindowStyle Hidden` formun kendisini de gizliyor.
    $script:front = Start-Process pwsh -PassThru -NoNewWindow -ArgumentList @(
        '-NoProfile', '-STA', '-File', "`"$PSScriptRoot/front-app.ps1`"", '-State', "`"$frontState`"", '-Text', "`"$text`"", '-Page', "`"$page`"")
    $null = Wait-Until 20 { Test-Path $frontState }
    # Arka plandaki sürecin penceresi kendiliğinden öne geçemiyor; kullanıcı gibi tıklanıyor.
    $w = Get-Front
    [Native]::Click($w.x + 400, $w.y + 400)
    $ready = Wait-Until 5 { (Get-Front).active }
    Say "öndeki uygulama: hazır=$ready"
}

# ── Sınamalar ────────────────────────────────────────────────────────────────
$copiedBeforeUpdate = 'guncellemeden once kopyalandi'

# Kurulu sürüm yeni sürümü öneriyor, "Güncelle"ye basılıyor, uygulama yeni sürümle geri geliyor.
# Düğmenin kimliği KURULU sürümünki: o pencere değişirse bir sonraki yayında güncellenir.
function Update-FromInstalled {
    Start-Process (Get-Item "$Work/previous/*-setup.exe").FullName -ArgumentList '/S' -Wait
    Add-Check ((Get-InstalledVersion) -like "$oldVersion*") "$oldVersion kuruldu"
    Start-Process $exe
    $null = Wait-Until 20 { $script:app = Get-Process copyboard -ErrorAction SilentlyContinue | Select-Object -First 1; $null -ne $script:app }
    Add-Check ($null -ne $script:app) "$oldVersion açıldı"
    Start-Sleep 3 # pano izleyicisi başlasın
    Set-Clipboard $copiedBeforeUpdate

    # Uygulama açılıştan 5 sn sonra kanalı okuyup pencereyi kendisi açıyor.
    $update = Wait-Element 60 -Id updateBtn
    Start-Sleep 1
    Save-Screenshot 'guncelleme-penceresi'
    Add-Check ($null -ne $update -and (Test-Text $newVersion)) "$oldVersion açılışta $newVersion güncellemesini önerdi"
    if (-not $update) { Show-Windows 'güncelleme penceresi yok'; return $false }
    $oldId = $script:app.Id
    Invoke-Click $update
    Start-Sleep 2
    Save-Screenshot 'indiriliyor'
    # Paketi reddederse (imza tutmadı, kurucu açılmadı) nedenini günlüğe yazıyor; beklenmesin.
    $refused = { [regex]::Match((Get-AppLog), 'güncelleme (indirilemedi|kurulamadı)[^\r\n]*').Value }
    $null = Wait-Until 180 { (Get-AppLog).Contains("sürüm $newVersion · binary") -or (& $refused) }
    $reopened = (Get-AppLog).Contains("sürüm $newVersion · binary")
    $why = if ($reopened) { '' } else { & $refused }
    Add-Check $reopened "güncelleme indi, imzası doğrulandı, uygulama $newVersion olarak yeniden açıldı$(if ($why) { " ($why)" })"
    if (-not $reopened) { return $false }
    $null = Wait-Until 10 { $script:app = Get-Process copyboard -ErrorAction SilentlyContinue | Where-Object Id -ne $oldId | Select-Object -First 1; $null -ne $script:app }
    if (-not $script:app) { return $false }
    Start-Sleep 8
    Add-Check ((Get-InstalledVersion) -like "$newVersion*") "diskteki sürüm artık $(Get-InstalledVersion)"
    Add-Check (-not $script:app.HasExited) "$newVersion 8 saniye sonra hâlâ çalışıyor"
    Add-Check ($null -eq (Find-Element -Id updateBtn)) "$newVersion yeniden güncelleme önermiyor"
    $requests = Get-Content "$Work/stand-in.log" -Raw
    Add-Check ($requests.Contains("200 GET /NYAYAN/CopyBoard/releases/download/tauri-v$newVersion/CopyBoard_${newVersion}_x64-setup.exe")) 'paket, yayınlanacağı adresten indi'
    return $true
}

# Görev çubuğundaki düğme (bildirim alanındaki simge değil).
function Find-TaskbarButton {
    $bar = $automation::RootElement.FindFirst('Children', (New-Condition $automation::ClassNameProperty 'Shell_TrayWnd'))
    if (-not $bar) { return }
    foreach ($b in $bar.FindAll('Descendants', (New-Condition $automation::ControlTypeProperty ([System.Windows.Automation.ControlType]::Button)))) {
        if ($b.Current.Name -like '*CopyBoard*' -and $b.Current.ClassName -notlike 'SystemTray*') { return $b }
    }
}
function Test-Taskbar {
    $null = Wait-Until 10 { $script:taskbar = Find-TaskbarButton; $null -ne $script:taskbar }
    Add-Check ($null -ne $script:taskbar) 'görev çubuğunda CopyBoard düğmesi var'
    if (-not $script:taskbar) { return }
    Invoke-Click $script:taskbar
    $open = Wait-Until 5 { [Native]::MenuOpen() }
    Start-Sleep 1
    Save-Screenshot 'gorev-cubugu-menusu'
    Add-Check $open 'görev çubuğundaki düğmeye tıklayınca menü açıldı'
    if (-not $open) { return }
    $item = [Native]::MenuItem('Ekran Görüntüsü Al')
    if ($item.Count -eq 0) { Add-Check $false 'menüde "Ekran Görüntüsü Al" var'; [Native]::Press($esc); return }
    [Native]::Click($item[0], $item[1])
    Add-Check (Wait-Until 6 { Get-Overlay }) 'menüden "Ekran Görüntüsü Al" seçim ekranını açtı'
    Start-Sleep 1
    [Native]::Press($esc)
    Add-Check (Wait-Until 3 { -not (Get-Overlay) }) 'Esc seçim ekranını kapattı'
}

# Seçiciyi açar, ilk öğeye tıklar; metin öndeki uygulamaya gelmeli. Sonra aynı kısayol ve Esc
# seçiciyi kapatmalı.
function Test-QuickPaste {
    Open-Front
    Set-Clipboard 'hizli yapistirdan'
    Start-Sleep -Milliseconds 2500 # pano saniyede bir okunuyor
    [Native]::Move([int]($screen.Width * 0.35), [int]($screen.Height * 0.3))
    $losses = (Get-Front).losses
    [Native]::Press($ctrl, $shift, $keyV)
    $shown = Wait-Until 3 { Get-Picker }
    Start-Sleep -Milliseconds 400
    Save-Screenshot 'secici'
    Add-Check $shown 'Ctrl+Shift+V seçiciyi gösterdi'
    if (-not $shown) { Show-Windows 'ekrandaki pencereler'; return }
    $now = Get-Front
    Add-Check ($now.active -and $now.losses -eq $losses) 'seçici açılınca öndeki uygulama odağını korudu'
    $p = Get-Picker
    [Native]::Click([int]($p.X + $p.Width / 2), $p.Y + 62) # ilk satır
    Add-Check (Wait-Until 4 { (Get-Front).text -like '*hizli yapistirdan*' }) 'ilk tıkta seçildi ve öndeki uygulamaya yapıştı'
    Add-Check (Wait-Until 2 { -not (Get-Picker) }) 'seçince kapandı'
    foreach ($close in 'ikinci basış', 'Esc') {
        [Native]::Press($ctrl, $shift, $keyV)
        $open = Wait-Until 3 { Get-Picker }
        Start-Sleep -Milliseconds 300
        if ($close -eq 'Esc') { [Native]::Press($esc) } else { [Native]::Press($ctrl, $shift, $keyV) }
        Add-Check ($open -and (Wait-Until 2 { -not (Get-Picker) })) "${close} seçiciyi kapattı"
    }
}

# Yüzen araçta satıra tıklamak onu kopyalıyor; ardından Ctrl+V yazılan yere gelmeli. Öndeki
# pencere yeni açılıyor: öne geçtiğini görünmeden önce bildiriyor ve 3.4.0'da klavye ondan
# önceki pencereye dönüyordu.
function Test-Widget {
    foreach ($copy in 'yuzen aractan', 'ondan sonraki kopya') { Set-Clipboard $copy; Start-Sleep -Milliseconds 2500 }
    Open-Front
    foreach ($id in 'widget-main', 'btn-snippet') {
        $button = Wait-Element 8 -Id $id
        if (-not $button) { Show-Windows 'ekrandaki pencereler'; Add-Check $false "yüzen araçta $id bulundu"; return }
        Invoke-Click $button
        Start-Sleep 1
    }
    Save-Screenshot 'yuzen-arac'
    $row = Wait-Element 5 -Text 'yuzen aractan'
    if (-not $row) { Add-Check $false 'yüzen aracın listesinde kopyalanan metin var'; return }
    Invoke-Click $row
    Add-Check (Wait-Until 3 { (Get-ClipboardText) -eq 'yuzen aractan' }) 'yüzen araçta satıra tıklayınca kopyalandı'
    Add-Check (Wait-Until 3 { (Get-Front).active }) 'klavye, yeni açılmış pencereye geri döndü'
    [Native]::Press($ctrl, $keyV)
    Add-Check (Wait-Until 3 { (Get-Front).text -like '*yuzen aractan*' }) 'ardından Ctrl+V yazılan yere yapıştırdı'
    $w = Get-Front
    [Native]::Click($w.x + 400, $w.y + 400) # araç kapansın
}

function Test-MainWindow {
    [Native]::Press($alt, $keyV)
    Add-Check (Wait-Until 4 { Get-MainWindow }) 'Alt+V ana pencereyi açtı'
    Start-Sleep 1
    Save-Screenshot 'ana-pencere'
    Add-Check (Test-Text $copiedBeforeUpdate) 'güncellemeden önce kopyalanan metin geçmişte duruyor'
    [Native]::Press($esc)
    Add-Check (Wait-Until 3 { -not (Get-MainWindow) }) 'Esc ana pencereyi kapattı'
}

# Kısayolla seçim ekranını açar; açılmazsa düşen bir denetim yazar.
function Open-Overlay($what, $key) {
    [Native]::Press($alt, $key)
    $shown = Wait-Until 8 { Get-Overlay }
    if (-not $shown) { Save-Screenshot "$what-secim-ekrani-yok"; Show-Windows 'seçim ekranı yok'; Add-Check $false "${what}: seçim ekranı açıldı" }
    Start-Sleep 1
    return $shown
}

function Get-GalleryCount { @(Get-ChildItem $galleryDir -Filter *.png -ErrorAction SilentlyContinue).Count }
# "Kopyala"dan sonra: ekran kullanıcıya dönmeli, resim panoya ve galeriye BİR KEZ gitmeli.
function Test-AfterCopy($what, $galleryBefore) {
    Add-Check (Wait-Until 3 { -not (Get-Overlay) }) "${what}: seçim ekranı kapandı"
    Add-Check (Test-ClipboardStill) "${what}: panoya bir kez yazıldı"
    $added = (Get-GalleryCount) - $galleryBefore
    Add-Check ($added -eq 1) "${what}: galeriye bir kez eklendi ($added)"
}

# Bölge seç → Kopyala: panoda tam o bölgenin resmi olmalı, karartması olmadan.
function Test-Screenshot {
    Open-Front
    Set-Clipboard 'bos'
    $gallery = Get-GalleryCount
    if (-not (Open-Overlay 'ekran görüntüsü' $key9)) { return }
    $x = [int]($screen.Width * 0.2); $y = [int]($screen.Height * 0.3)
    $w = [int]($screen.Width * 0.35); $h = [int]($screen.Height * 0.3)
    [Native]::Drag($x, $y, $x + $w, $y + $h)
    $copy = Wait-Element 8 -Id btn-copy
    if (-not $copy) { Add-Check $false 'ekran görüntüsü: Kopyala düğmesi bulundu'; [Native]::Press($esc); return }
    Invoke-Click $copy
    $null = Wait-Until 6 { $script:image = Get-ClipboardImage; $null -ne $script:image }
    $image = $script:image
    Add-Check ($image -and [Math]::Abs($image.Width - $w) -le 3 -and [Math]::Abs($image.Height - $h) -le 3) "ekran görüntüsü: Kopyala, seçilen bölgeyi panoya koydu ($($image.Width)x$($image.Height))"
    # Bölge sınama penceresinin beyaz sayfası; seçim ekranının karartması karışsaydı gri çıkardı.
    $light = if ($image) { $image.GetPixel([int]($image.Width / 2), [int]($image.Height / 2)).GetBrightness() } else { 0 }
    Add-Check ($light -gt 0.95) ('ekran görüntüsü: renkler doğru, karartma karışmamış (parlaklık {0:n2})' -f $light)
    Test-AfterCopy 'ekran görüntüsü' $gallery
}

# `$take` ekranın tamamını alıyor: pano ekran boyunda bir resim almalı.
function Test-WholeScreen($what, [scriptblock]$take) {
    Open-Front $what # galeri bir öncekinin aynısı olan resmi atlıyor: her seferinde başka yazı
    Set-Clipboard 'bos'
    $gallery = Get-GalleryCount
    & $take
    $script:image = $null
    $null = Wait-Until 8 { $script:image = Get-ClipboardImage; $null -ne $script:image }
    $image = $script:image
    Add-Check ($image -and $image.Width -eq $screen.Width -and $image.Height -eq $screen.Height) "${what}: ekranın tamamı panoda ($($image.Width)x$($image.Height))"
    Test-AfterCopy $what $gallery
}
# Seçim ekranında ilk Enter bütün ekranı seçiyor, ikincisi kopyalıyor.
function Confirm-WholeScreen { [Native]::Press($enter); Start-Sleep 1; [Native]::Press($enter) }

function Test-FullScreen {
    Test-WholeScreen 'Alt+0' { [Native]::Press($alt, $key0) }
    Test-WholeScreen 'Alt+9, Enter, Enter' { if (Open-Overlay 'Alt+9, Enter, Enter' $key9) { Confirm-WholeScreen } }
    Test-WholeScreen 'menüden Tüm Ekranı Al' {
        Invoke-Click (Find-TaskbarButton)
        $null = Wait-Until 5 { [Native]::MenuOpen() }
        Start-Sleep 1
        $item = [Native]::MenuItem('Tüm Ekranı Al')
        if ($item.Count) { [Native]::Click($item[0], $item[1]) } else { [Native]::Press($esc) }
    }
}

# Print Screen Windows'un tuşu: basınca yarım saniyede kendi alıntı aracı açılıp öne geçiyor.
# Tuş ona da gitseydi öndeki program CopyBoard olmazdı. Kutudayken bir ara gidiyordu: Windows
# kancamızı kendi penceremiz öndeyken atlıyordu (docs/CHECKLIST.md A47).
function Test-StaysOurs($what) {
    Start-Sleep -Milliseconds 1500
    $front = (Get-Process -Id ([Native]::ForegroundProcess()) -ErrorAction SilentlyContinue).ProcessName
    Add-Check ($front -eq 'copyboard') "${what}: Windows araya girmiyor (önde: $front)"
}
function Open-ShortcutSettings {
    [Native]::Press($alt, $keyV)
    $null = Wait-Until 4 { Get-MainWindow }
    Start-Sleep 1
    $settings = Wait-Element 5 -Id settings-btn
    if ($settings) { Invoke-Click $settings }
    Start-Sleep -Milliseconds 600
    # Açık bırakılan bölüm açık duruyor: başlığına bir daha basmak kapatırdı.
    if (-not (Find-Element -Id image-shortcut-input)) {
        $section = Wait-Element 5 -Id shortcuts-toggle
        if ($section) { Invoke-Click $section }
        Start-Sleep -Milliseconds 600
    }
}
function Close-MainWindow {
    [Native]::Press($esc); Start-Sleep -Milliseconds 500; [Native]::Press($esc)
    $null = Wait-Until 3 { -not (Get-MainWindow) }
}
# Kullanıcı gibi: tuş ayarlarda aracın kısayol kutusuna basılıyor, soru onaylanıyor, sonunda
# Windows'a geri bırakılıyor.
function Test-PrintScreen {
    Open-Front
    $gallery = Get-GalleryCount
    [Native]::Press($printScreen)
    $windowsTool = Wait-Until 6 { -not (Get-Front).active }
    Start-Sleep 1
    Save-Screenshot 'print-screen-windowsta'
    Say "Print Screen Windows'tayken kendi aracı açıldı: $windowsTool"
    Add-Check (-not (Get-Overlay) -and (Get-GalleryCount) -eq $gallery) 'Print Screen verilmeden CopyBoard onu almıyor'
    [Native]::Press($esc)
    $null = Wait-Until 5 { (Get-Front).active }

    Open-ShortcutSettings
    $box = Wait-Element 5 -Id image-shortcut-input
    if ($box) { Invoke-Click $box }
    Start-Sleep -Milliseconds 600
    [Native]::Press($printScreen)
    Test-StaysOurs 'Print Screen kısayol kutusunda'
    $give = Wait-Element 5 -Id confirm-ok
    Save-Screenshot 'print-screen-sorusu'
    Add-Check ($null -ne $give) 'Print Screen kısayol kutusunda: önce soruyor'
    if (-not $give) { Show-Windows 'soru yok'; Close-MainWindow; return }
    Invoke-Click $give
    Start-Sleep 1
    Save-Screenshot 'print-screen-verildi'
    Close-MainWindow

    # Enter'lar ancak seçim ekranı klavyeyi aldıysa işliyor.
    Test-WholeScreen 'Print Screen, Enter, Enter' {
        [Native]::Press($printScreen)
        $open = Wait-Until 8 { Get-Overlay }
        Add-Check $open 'Print Screen seçim ekranını açtı'
        Test-StaysOurs 'Print Screen'
        if ($open) { Confirm-WholeScreen }
    }

    Open-Front
    Open-ShortcutSettings
    $choice = Wait-Element 5 -Id print-screen-select
    # Listeyi tıklayarak aç, ilk seçenek ("Windows'a bırak"), seç. SetFocus olmuyor: pencere
    # odağı bir an kaybedip kapanıyor.
    if ($choice) { Invoke-Click $choice }
    Start-Sleep -Milliseconds 600
    foreach ($key in $homeKey, $enter) { [Native]::Press($key); Start-Sleep -Milliseconds 400 }
    Save-Screenshot 'print-screen-geri'
    Close-MainWindow
    Open-Front
    $gallery = Get-GalleryCount
    [Native]::Press($printScreen)
    $back = Wait-Until 6 { -not (Get-Front).active }
    Start-Sleep 1
    $ours = [bool](Get-Overlay)
    Add-Check (-not $ours -and (Get-GalleryCount) -eq $gallery -and $back -eq $windowsTool) "Print Screen Windows'a geri verildi (öne bir pencere geldi: $back, CopyBoard'unki: $ours)"
    [Native]::Press($esc)
    $null = Wait-Until 5 { (Get-Front).active }
}

# Ekrandaki yazı panoya metin olarak gelmeli: dil dosyaları pakette ve okunuyor.
function Test-ReadText {
    Open-Front 'Metin tarama 2468'
    Set-Clipboard 'bos'
    if (-not (Open-Overlay 'metin okuma' $key2)) { return }
    $f = Get-Front
    [Native]::Drag($f.x + 12, $f.y + 36, $f.x + 560, $f.y + 150)
    $null = Wait-Until 40 { $script:text = Get-ClipboardText; $script:text -and $script:text -ne 'bos' }
    Save-Screenshot 'metin-okuma'
    $text = $script:text
    Add-Check ($text -match '2468' -and $text -match 'tarama') "metin okuma: ekrandaki yazı panoya geldi ($text)"
    Add-Check (Test-ClipboardStill) 'metin okuma: bir kez çalıştı (pano sonradan değişmedi)'
}

# Bölge seç → Başlat: sayfayı uygulama kendisi kaydırıyor, sonuna varınca bitiriyor. Kopyalanan
# resim, sayfanın satır satır aynısı olmalı.
function Test-ScrollCapture {
    $what = 'kaydırmalı yakalama'; $margin = 10
    Open-Front -Page "$Work/page.png"
    Set-Clipboard 'bos'
    $gallery = Get-GalleryCount; $ended = Get-LogCount 'kaydırma bitti'
    if (-not (Open-Overlay $what $key4)) { return }
    $v = (Get-Front).view
    [Native]::Drag($v.x + $margin, $v.y + $margin, $v.x + $v.width - $margin, $v.y + $v.height - $margin)
    $start = Wait-Element 8 -Id btn-start
    if (-not $start) { Add-Check $false "${what}: Başlat düğmesi bulundu"; [Native]::Press($esc); return }
    Invoke-Click $start
    Start-Sleep 2
    Save-Screenshot 'kaydirmali-suruyor'
    $done = Wait-Until 60 { (Get-LogCount 'kaydırma bitti') -gt $ended }
    $how = if ($done) { @([regex]::Matches((Get-AppLog), 'kaydırma bitti: ([^\r\n]*)'))[-1].Groups[1].Value } else { 'bitmedi' }
    Add-Check $done "${what}: kendisi kaydırdı ve bitirdi ($how)"
    # Bitince araç çubuğu sonucun altına taşınıyor ama yeni yeri erişilebilirlik ağacına geç
    # yansıyor: hemen okunan yer "Kaydet"in üstüne düşüyordu.
    Start-Sleep 2
    $copy = if ($done) { Wait-Element 8 -Id btn-copy }
    Save-Screenshot 'kaydirmali-sonuc'
    if (-not $copy) { Add-Check $false "${what}: Kopyala düğmesi bulundu"; [Native]::Press($esc); return }

    # Kopyalarken panoya bakan ikinci bir program da var. Pano uzun resimde o arada elden
    # gidiyordu ve "Kopyala" hata veriyordu (A26).
    [Native]::WatchClipboard()
    Invoke-Click $copy
    $null = Wait-Until 30 { -not (Get-Overlay) }
    $said = Test-Text 'Resim Kopyalandı'
    Save-Screenshot 'kaydirmali-kopyalandi'
    Say "    bu sırada pano $([Native]::StopWatching()) kez açılıp kapatıldı"
    Add-Check $said "${what}: `"Resim Kopyalandı`" dedi"
    $file = "$Out/kaydirmali.png"
    $null = Wait-Until 6 { $script:image = Get-ClipboardImage; $null -ne $script:image }
    $same = 'panoda resim yok'
    if ($script:image) { $script:image.Save($file); $same = node "$PSScriptRoot/../scroll-page.mjs" compare "$Work/page.png" $file $margin }
    Add-Check ($script:image -and $LASTEXITCODE -eq 0) "${what}: Kopyala, sayfanın tamamını panoya koydu ($same)"
    Test-AfterCopy $what $gallery
}

# Bir bölgeyi `$seconds` saniye kaydeder; kaydedilip bildirimi çıktıysa $true.
function Test-Recording($name, $seconds) {
    $saved = Get-LogCount 'video kaydedildi'; $started = Get-LogCount 'kayıt motoru hazır'
    if (-not (Open-Overlay $name $key8)) { return $false }
    [Native]::Drag([int]($screen.Width * 0.2), [int]($screen.Height * 0.2), [int]($screen.Width * 0.55), [int]($screen.Height * 0.55))
    $start = Wait-Element 8 -Id btn-record
    if (-not $start) { Add-Check $false "${name}: kayıt düğmesi bulundu"; [Native]::Press($esc); return $false }
    Invoke-Click $start
    if (-not (Wait-Until 15 { (Get-LogCount 'kayıt motoru hazır') -gt $started })) {
        Save-Screenshot "$name-baslamadi"; Add-Check $false "${name}: kayıt başladı"; [Native]::Press($esc); return $false
    }
    Start-Sleep $seconds
    Save-Screenshot "$name-suruyor"
    $stop = Wait-Element 5 -Id btn-stop
    if (-not $stop) { Add-Check $false "${name}: durdur düğmesi bulundu"; [Native]::Press($esc); return $false }
    Invoke-Click $stop
    $clockStop = [Diagnostics.Stopwatch]::StartNew()
    $done = Wait-Until 25 { (Get-LogCount 'video kaydedildi') -gt $saved }
    $shown = Wait-Until 8 { Get-Toast }
    Add-Check ($done -and $shown) ("${name}: kaydedildi ve bildirimi çıktı (Durdur'dan {0:n1} sn sonra)" -f $clockStop.Elapsed.TotalSeconds)
    Start-Sleep 1 # kart kayarak giriyor
    return ($done -and $shown)
}

function Test-Videos {
    Open-Front
    if (Test-Recording 'kayit-1' 3) {
        Save-Screenshot 'bildirim'
        Add-Check ((Find-Element -Name 'Video kaydedildi') -and (Find-Element -Name 'Videolar bölümüne eklendi')) 'bildirim: kaydedildiğini ve yerini söylüyor'
        $folder = Find-Element -Name 'Klasörde Göster'
        if ($folder) {
            Invoke-Click $folder
            $explorer = New-Condition $automation::ClassNameProperty 'CabinetWClass'
            Add-Check (Wait-Until 15 { $automation::RootElement.FindFirst('Children', $explorer) }) 'Klasörde Göster: ilk tıkta klasör penceresi geldi'
            Start-Sleep 1
            Save-Screenshot 'klasorde-goster'
            Add-Check (Wait-Until 3 { -not (Get-Toast) }) 'Klasörde Göster: bildirim kapandı'
        } else { Add-Check $false 'bildirimde Klasörde Göster düğmesi var' }
    }

    # Kartın kendisi → ana pencere, Videolar
    Open-Front
    if (Test-Recording 'kayit-2' 2) {
        $line = Find-Element -Name 'Videolar bölümüne eklendi'
        if ($line) {
            Invoke-Click $line
            Add-Check (Wait-Until 5 { Get-MainWindow }) 'karta tıklama: ana pencere açıldı'
            Start-Sleep 1
            Save-Screenshot 'karta-tik'
            [Native]::Press($esc); Start-Sleep -Milliseconds 500; [Native]::Press($esc)
            Add-Check (Wait-Until 3 { -not (Get-MainWindow) }) 'karta tıklama: ana pencere klavyeyi aldı (Esc kapattı)'
        } else { Add-Check $false 'bildirim kartının yazısı bulundu' }
    }

    # Hareketsiz ekran: kareler seyrek geliyor. Arka arkaya, hata her kayıtta çıkmayabiliyor.
    Open-Front
    foreach ($i in 1..3) { $null = Test-Recording "hareketsiz-kayit-$i" 2 }

    $files = @(Get-ChildItem $videosDir -Filter *.mp4 -ErrorAction SilentlyContinue)
    $broken = 0
    foreach ($f in $files) {
        $info = node "$PSScriptRoot/../mp4-info.mjs" $f.FullName
        if ($LASTEXITCODE -ne 0) { $broken++ }
        Say "    $($f.Name): $info"
        Copy-Item $f.FullName $Out
    }
    Add-Check ($files.Count -gt 0 -and $broken -eq 0) "$($files.Count) video dosyasının hepsi eksiksiz"
    $lost = Get-LogCount 'kayıt durdurulamadı'
    Add-Check ($lost -eq 0) "hiçbir kayıt kaybolmadı (kaydedilemeyen: $lost)"
}

Say "ekran $($screen.Width)x$($screen.Height)"
try {
    if (Update-FromInstalled) {
        foreach ($test in 'Test-Taskbar', 'Test-QuickPaste', 'Test-Widget', 'Test-MainWindow', 'Test-Screenshot', 'Test-FullScreen', 'Test-PrintScreen', 'Test-ReadText', 'Test-ScrollCapture', 'Test-Videos') {
            # Birinin düşmesi ötekileri durdurmasın.
            try { & $test } catch { Save-Screenshot 'beklenmedik-hata'; Add-Check $false "${test}: $($_.Exception.Message)"; [Native]::Press($esc) }
        }
        $script:app.Refresh()
        Add-Check (-not $script:app.HasExited) 'sınama boyunca çökmedi'
    }
} catch {
    Say $_.ScriptStackTrace
    Add-Check $false "beklenmedik hata: $($_.Exception.Message)"
}
if ($script:front -and -not $script:front.HasExited) { Stop-Process $script:front -Force }
$failed = @($checks | Where-Object { -not $_.ok })
Say "SONUÇ: $($checks.Count - $failed.Count)/$($checks.Count)"
foreach ($f in $failed) { Say "  ✗ $($f.what)" }
ConvertTo-Json @($checks) | Set-Content "$Out/results.json" -Encoding utf8
Copy-Item "$Work/stand-in.log" $Out
if (Test-Path $logFile) {
    Copy-Item $logFile $Out
    '::group::Uygulamanın günlüğü'; Get-Content $logFile -Encoding utf8 -Tail 80; '::endgroup::'
}
exit 0
