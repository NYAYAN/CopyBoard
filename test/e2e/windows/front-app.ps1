# Kullanıcının önünde duran uygulamanın yerine geçer: yazı alanı olan bir pencere. Durumunu
# saniyede on kez dosyaya yazıyor; run.ps1 odağın kaçıp kaçmadığını ve yapıştırılan metnin
# gelip gelmediğini oradan okuyor.
param([Parameter(Mandatory)][string]$State, [string]$Text = '')
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
Add-Type -Namespace E2e -Name User32 -MemberDefinition '[DllImport("user32.dll")] public static extern System.IntPtr GetForegroundWindow();'

$form = New-Object System.Windows.Forms.Form -Property @{
    Text = 'Sinama penceresi'; StartPosition = 'Manual'; Left = 60; Top = 50; Width = 900; Height = 600
}
$page = New-Object System.Windows.Forms.TextBox -Property @{
    Multiline = $true; Dock = 'Fill'; BorderStyle = 'None'
    Font = New-Object System.Drawing.Font 'Segoe UI', 20
    Text = if ($Text) { "`r`n$Text" } else { '' } # başlık çubuğundan uzakta, ikinci satırda
}
$form.Controls.Add($page)
$script:losses = 0
$form.Add_Deactivate({ $script:losses++ })
$form.Add_Shown({ $page.SelectionStart = $page.TextLength; $page.Focus() })
# Tıklanıp öne gelene dek üstte: arka plandan açılan pencere başkalarının altında kalabiliyor.
$form.TopMost = $true
$form.Add_Activated({ $form.TopMost = $false })

$timer = New-Object System.Windows.Forms.Timer -Property @{ Interval = 100 }
$timer.Add_Tick({
    $now = @{
        active = [E2e.User32]::GetForegroundWindow() -eq $form.Handle
        losses = $script:losses; text = $page.Text; x = $form.Left; y = $form.Top
    } | ConvertTo-Json -Compress
    try { [IO.File]::WriteAllText("$State.new", $now); [IO.File]::Move("$State.new", $State, $true) } catch { }
})
$timer.Start()
[System.Windows.Forms.Application]::Run($form)
