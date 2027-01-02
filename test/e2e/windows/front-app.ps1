# Kullanıcının önünde duran uygulamanın yerine geçer: yazı alanı olan bir pencere; -Page
# verilirse tekerlekle kayan bir sayfa (bkz. scroll-page.mjs). Durumunu saniyede on kez dosyaya
# yazıyor; run.ps1 odağın kaçıp kaçmadığını, yapıştırılan metnin gelip gelmediğini ve içeriğin
# ekrandaki yerini oradan okuyor.
param([Parameter(Mandatory)][string]$State, [string]$Text = '', [string]$Page = '')
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
Add-Type -Namespace E2e -Name User32 -MemberDefinition '[DllImport("user32.dll")] public static extern System.IntPtr GetForegroundWindow();'

$form = New-Object System.Windows.Forms.Form -Property @{
    Text = 'Sinama penceresi'; StartPosition = 'Manual'; Left = 60; Top = 50; Width = 900; Height = 600
}
if ($Page) {
    # Sayfanın üst çubuğu sabit, kalanı altından kayıyor. Tek seferde çiziliyor (PictureBox çift
    # tamponlu): yarım çizilmiş bir kare yakalansaydı suç birleştirmede sanılırdı.
    $image = New-Object System.Drawing.Bitmap ([System.Drawing.Image]::FromFile($Page))
    $bar = 40; $step = 40
    $script:scrolled = 0
    $form.ClientSize = New-Object System.Drawing.Size $image.Width, 560
    $view = New-Object System.Windows.Forms.PictureBox -Property @{ Dock = 'Fill' }
    $view.Add_Paint({
        $g = $_.Graphics
        $g.InterpolationMode = 'NearestNeighbor'; $g.PixelOffsetMode = 'Half'
        $g.DrawImage($image, (New-Object System.Drawing.Rectangle 0, 0, $image.Width, $bar), 0, 0, $image.Width, $bar, 'Pixel')
        $rest = $view.Height - $bar
        $g.DrawImage($image, (New-Object System.Drawing.Rectangle 0, $bar, $image.Width, $rest), 0, $bar + $script:scrolled, $image.Width, $rest, 'Pixel')
    })
    $form.Add_MouseWheel({
        $script:scrolled = [int][Math]::Clamp($script:scrolled - $_.Delta / 120 * $step, 0, $image.Height - $view.Height)
        $view.Invalidate()
    })
} else {
    $view = New-Object System.Windows.Forms.TextBox -Property @{
        Multiline = $true; Dock = 'Fill'; BorderStyle = 'None'
        Font = New-Object System.Drawing.Font 'Segoe UI', 20
        Text = if ($Text) { "`r`n$Text" } else { '' } # başlık çubuğundan uzakta, ikinci satırda
    }
    $form.Add_Shown({ $view.SelectionStart = $view.TextLength; $view.Focus() })
}
$form.Controls.Add($view)
$script:losses = 0
$form.Add_Deactivate({ $script:losses++ })
# Tıklanıp öne gelene dek üstte: arka plandan açılan pencere başkalarının altında kalabiliyor.
$form.TopMost = $true
$form.Add_Activated({ $form.TopMost = $false })

$timer = New-Object System.Windows.Forms.Timer -Property @{ Interval = 100 }
$timer.Add_Tick({
    $area = $view.RectangleToScreen($view.ClientRectangle)
    $now = @{
        active = [E2e.User32]::GetForegroundWindow() -eq $form.Handle
        losses = $script:losses; text = $view.Text; x = $form.Left; y = $form.Top
        view = @{ x = $area.X; y = $area.Y; width = $area.Width; height = $area.Height }
    } | ConvertTo-Json -Compress
    try { [IO.File]::WriteAllText("$State.new", $now); [IO.File]::Move("$State.new", $State, $true) } catch { }
})
$timer.Start()
[System.Windows.Forms.Application]::Run($form)
