<#
  rt-schermo.ps1 - Cattura la finestra di RT quando cambia, per misurare quando le schermate appaiono davvero.
  Ogni ~500 ms: trova la finestra principale dei processi pythonw/python di Programs\RT, ne legge stato e
  posizione, cattura l'area (ridotta al 50%) e salva un PNG solo se e' cambiata rispetto alla precedente.
  Scrive schermo.csv (ora, titolo, stato, x, y, larghezza, altezza, file, percentuale di pixel cambiati)
  nella sessione indicata da sessione-attuale.txt, in una sottocartella "schermo".
  Uso: powershell -NoProfile -ExecutionPolicy Bypass -File rt-schermo.ps1 [-Intervallo 0.5] [-MaxMB 300] [-Durata minuti]
#>
param([double]$Intervallo = 0.5, [int]$MaxMB = 300, [int]$Durata = 0, [double]$Soglia = 0.3,
      [string]$Uscita = (Join-Path $env:USERPROFILE "rt-collaudo"))

Add-Type -AssemblyName System.Drawing
Add-Type -Namespace RtScr -Name W -MemberDefinition @'
[DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
[DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
[DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
[DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
[DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
public struct RECT { public int Left, Top, Right, Bottom; }
'@
[void][RtScr.W]::SetProcessDPIAware()

$inv = [System.Globalization.CultureInfo]::InvariantCulture
$corrente = Join-Path $Uscita "sessione-attuale.txt"
$sess = if (Test-Path $corrente) { (Get-Content $corrente -Raw).Trim() } else { $Uscita }
$dir = Join-Path $sess "schermo"
New-Item -ItemType Directory -Force -Path $dir | Out-Null
$csv = Join-Path $dir "schermo.csv"
if (-not (Test-Path $csv)) { "ora,titolo,stato,primo_piano,x,y,larghezza,altezza,file,pct_cambiati" | Out-File $csv -Encoding utf8 }
$prog = Join-Path $env:LOCALAPPDATA "Programs\RT"
$prev = $null; $prevStato = ""
$fine = if ($Durata -gt 0) { (Get-Date).AddMinutes($Durata) } else { [datetime]::MaxValue }
Write-Host "rt-schermo: catture in $dir (Ctrl+C per fermare)"

function Get-Campione([System.Drawing.Bitmap]$b) {
    # 64x40 campioni di luminosita' per confrontare velocemente due catture
    $out = New-Object 'int[]' (64 * 40)
    for ($y = 0; $y -lt 40; $y++) { for ($x = 0; $x -lt 64; $x++) {
        $c = $b.GetPixel([int](($x + 0.5) * $b.Width / 64), [int](($y + 0.5) * $b.Height / 40))
        $out[$y * 64 + $x] = [int](($c.R * 3 + $c.G * 6 + $c.B) / 10)
    } }
    return ,$out
}

while ((Get-Date) -lt $fine) {
    $t0 = Get-Date
    $ora = $t0.ToString("yyyy-MM-dd HH:mm:ss.fff", $inv)
    $p = Get-Process -Name pythonw, python -ErrorAction SilentlyContinue |
        Where-Object { $_.MainWindowHandle -ne [IntPtr]::Zero -and $_.Path -and $_.Path.StartsWith($prog, [StringComparison]::OrdinalIgnoreCase) } |
        Select-Object -First 1
    if (-not $p) {
        if ($prevStato -ne "assente") { "$ora,,assente,,,,,,," | Out-File $csv -Append -Encoding utf8; $prevStato = "assente"; $prev = $null }
    } else {
        $h = $p.MainWindowHandle
        $r = New-Object RtScr.W+RECT
        [void][RtScr.W]::GetWindowRect($h, [ref]$r)
        $stato = if ([RtScr.W]::IsIconic($h)) { "minimizzata" } elseif ([RtScr.W]::IsWindowVisible($h)) { "visibile" } else { "nascosta" }
        $fg = ([RtScr.W]::GetForegroundWindow() -eq $h)
        $w = $r.Right - $r.Left; $hh = $r.Bottom - $r.Top
        $titolo = ($p.MainWindowTitle -replace '[",\r\n]', ' ')
        if ($stato -ne "visibile" -or $w -le 0 -or $hh -le 0) {
            if ($stato -ne $prevStato) { "$ora,$titolo,$stato,$fg,$($r.Left),$($r.Top),$w,$hh,," | Out-File $csv -Append -Encoding utf8; $prevStato = $stato; $prev = $null }
        } else {
            try {
                $full = New-Object System.Drawing.Bitmap $w, $hh
                $g = [System.Drawing.Graphics]::FromImage($full)
                $g.CopyFromScreen($r.Left, $r.Top, 0, 0, $full.Size)
                $g.Dispose()
                $small = New-Object System.Drawing.Bitmap $full, ([int]($w / 2)), ([int]($hh / 2))
                $full.Dispose()
                $camp = Get-Campione $small
                $pct = 100.0
                if ($prev -and $prev.Length -eq $camp.Length) {
                    $diff = 0; for ($i = 0; $i -lt $camp.Length; $i++) { if ([math]::Abs($camp[$i] - $prev[$i]) -gt 12) { $diff++ } }
                    $pct = [math]::Round(100.0 * $diff / $camp.Length, 1)
                }
                if ($pct -ge $Soglia -or $stato -ne $prevStato) {
                    $nome = $t0.ToString("HHmmss.fff", $inv) + ".png"
                    $small.Save((Join-Path $dir $nome), [System.Drawing.Imaging.ImageFormat]::Png)
                    "$ora,$titolo,$stato,$fg,$($r.Left),$($r.Top),$w,$hh,$nome,$($pct.ToString($inv))" | Out-File $csv -Append -Encoding utf8
                    $prev = $camp; $prevStato = $stato
                    # limite di spazio: cancella le catture piu' vecchie
                    $tot = (Get-ChildItem $dir -Filter *.png | Measure-Object Length -Sum).Sum
                    if ($tot -gt $MaxMB * 1MB) { Get-ChildItem $dir -Filter *.png | Sort-Object Name | Select-Object -First 20 | Remove-Item -Force }
                }
                $small.Dispose()
            } catch { "$ora,$titolo,errore,$fg,,,,,,$($_.Exception.Message -replace ',', ' ')" | Out-File $csv -Append -Encoding utf8 }
        }
    }
    $attesa = $Intervallo - ((Get-Date) - $t0).TotalSeconds
    if ($attesa -gt 0) { Start-Sleep -Milliseconds ([int]($attesa * 1000)) }
}
