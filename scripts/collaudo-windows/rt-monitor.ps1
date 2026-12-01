<#
  rt-monitor.ps1 - Misure dal vivo per il collaudo di RT su Windows.

  Ogni N secondi (predefinito 2) scrive, con data e ora al millisecondo:
    sistema.csv   CPU totale, RAM libera e impegnata, paginazione, disco (occupato %, coda, MB/s letti/scritti),
                  spazio libero sul disco della cartella dati
    processi.csv  ogni processo di RT (finestra, server/API, worker, ffmpeg, LibreOffice, Chromium, WebView2)
                  con ruolo, CPU %, RAM, thread, handle, MB/s letti/scritti
    altri.csv     i 3 processi NON di RT che usano piu' CPU (es. antivirus, Windows Update)
    eventi.csv    processi di RT che partono o finiscono (es. il worker che si chiude da solo)
  Con -Info scrive anche info-pc.txt (CPU, RAM, disco SSD/HDD, Windows, WebView2, antivirus).

  Funziona con Windows PowerShell 5.1 (Windows 10) senza moduli aggiuntivi e senza permessi di amministratore.
  Le classi WMI usate hanno nomi inglesi anche su Windows in italiano (Get-Counter invece no).

  Uso (da PowerShell):
    powershell -ExecutionPolicy Bypass -File rt-monitor.ps1 -Info
    powershell -ExecutionPolicy Bypass -File rt-monitor.ps1 -Intervallo 1 -Uscita C:\rt-collaudo
  Si ferma con Ctrl+C. Per segnare un momento ("adesso si blocca") usare rt-segna.ps1.
#>
param(
    [double]$Intervallo = 2,
    [string]$Uscita = (Join-Path $env:USERPROFILE "rt-collaudo"),
    [switch]$Info,
    [int]$Durata = 0   # minuti; 0 = finche' non si preme Ctrl+C
)

$ErrorActionPreference = "Continue"
$inv = [System.Globalization.CultureInfo]::InvariantCulture

function Ora { (Get-Date).ToString("yyyy-MM-dd HH:mm:ss.fff", $inv) }
function N([double]$x, [int]$dec = 1) { [math]::Round($x, $dec).ToString($inv) }
function Csv([string]$s) {
    if ($null -eq $s) { return "" }
    $s = $s -replace '[\r\n]+', ' '
    if ($s.Length -gt 300) { $s = $s.Substring(0, 300) }
    return '"' + ($s -replace '"', '""') + '"'
}

# --- Cartelle di RT -------------------------------------------------------------------------
$appDir = Join-Path $env:LOCALAPPDATA "Programs\RT"
$nuova = Join-Path $env:LOCALAPPDATA "RT"
$vecchia = Join-Path $env:USERPROFILE ".rt"
$dataDir = $null
foreach ($cand in @($nuova, $vecchia)) {
    $marker = Join-Path $cand "rt-data.json"
    if (Test-Path $marker) {
        $dataDir = $cand
        try {
            $loc = (Get-Content $marker -Raw | ConvertFrom-Json).location
            if ($loc) { $dataDir = [Environment]::ExpandEnvironmentVariables($loc) }
        } catch {}
        break
    }
}
if (-not $dataDir) { $dataDir = $nuova }
$logDir = Join-Path $dataDir "logs"

$sessione = Join-Path $Uscita (Get-Date -Format "yyyyMMdd-HHmmss")
New-Item -ItemType Directory -Force -Path $sessione | Out-Null
Set-Content -Path (Join-Path $Uscita "sessione-attuale.txt") -Value $sessione -Encoding UTF8

$cores = [Environment]::ProcessorCount
Write-Host "RT monitor: app in $appDir"
Write-Host "            dati in $dataDir (registri in $logDir)"
Write-Host "            misure in $sessione ogni $Intervallo s - Ctrl+C per fermare"

# --- Info sul PC (una volta) ----------------------------------------------------------------
if ($Info) {
    $f = Join-Path $sessione "info-pc.txt"
    $righe = New-Object System.Collections.Generic.List[string]
    $righe.Add("Raccolto: $(Ora)")
    try {
        $os = Get-CimInstance Win32_OperatingSystem
        $righe.Add("Windows: $($os.Caption) $($os.Version) build $($os.BuildNumber) $($os.OSArchitecture)")
        $righe.Add("RAM totale: $(N ($os.TotalVisibleMemorySize/1MB) 1) GB, libera ora: $(N ($os.FreePhysicalMemory/1MB) 1) GB")
        $righe.Add("File di paging (impegno max): $(N ($os.TotalVirtualMemorySize/1MB) 1) GB")
    } catch { $righe.Add("OS: errore $_") }
    try {
        foreach ($c in Get-CimInstance Win32_Processor) {
            $righe.Add("CPU: $($c.Name.Trim()) - $($c.NumberOfCores) core / $($c.NumberOfLogicalProcessors) thread, $($c.MaxClockSpeed) MHz")
        }
    } catch {}
    try {
        $cs = Get-CimInstance Win32_ComputerSystem
        $righe.Add("PC: $($cs.Manufacturer) $($cs.Model)")
    } catch {}
    try {
        foreach ($d in Get-PhysicalDisk) {
            $righe.Add("Disco: $($d.FriendlyName) - $($d.MediaType) $($d.BusType) $(N ($d.Size/1GB) 0) GB, salute $($d.HealthStatus)")
        }
    } catch { $righe.Add("Disco: Get-PhysicalDisk non disponibile") }
    try {
        foreach ($v in Get-CimInstance Win32_LogicalDisk -Filter "DriveType=3") {
            $righe.Add("Unita' $($v.DeviceID): libera $(N ($v.FreeSpace/1GB) 1) GB su $(N ($v.Size/1GB) 1) GB")
        }
    } catch {}
    try {
        foreach ($g in Get-CimInstance Win32_VideoController) { $righe.Add("Video: $($g.Name) driver $($g.DriverVersion)") }
    } catch {}
    foreach ($k in @("HKLM:\SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}",
                     "HKCU:\Software\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}")) {
        try { $pv = (Get-ItemProperty $k -ErrorAction Stop).pv; if ($pv) { $righe.Add("WebView2: $pv ($k)") } } catch {}
    }
    try {
        $mp = Get-MpComputerStatus -ErrorAction Stop
        $righe.Add("Defender: protezione in tempo reale $($mp.RealTimeProtectionEnabled), versione motore $($mp.AMEngineVersion)")
    } catch { $righe.Add("Defender: stato non leggibile (forse altro antivirus)") }
    try {
        foreach ($av in Get-CimInstance -Namespace root/SecurityCenter2 -ClassName AntivirusProduct -ErrorAction Stop) { $righe.Add("Antivirus: $($av.displayName)") }
    } catch {}
    try {
        $pp = (powercfg /getactivescheme) 2>$null
        if ($pp) { $righe.Add("Risparmio energia: $pp") }
    } catch {}
    $verFile = Join-Path $appDir "VERSION"
    if (Test-Path $verFile) { $righe.Add("RT installato: $((Get-Content $verFile -Raw).Trim())") } else { $righe.Add("RT: VERSION non trovato in $appDir") }
    $righe.Add("Cartella dati RT: $dataDir")
    foreach ($sub in @("models", "components", "browsers", "logs")) {
        $p = Join-Path $dataDir $sub
        if (Test-Path $p) {
            $mb = (Get-ChildItem $p -Recurse -File -ErrorAction SilentlyContinue | Measure-Object Length -Sum).Sum / 1MB
            $righe.Add("  $sub : $(N $mb 0) MB")
        }
    }
    $righe | Set-Content -Path $f -Encoding UTF8
    $righe | ForEach-Object { Write-Host "  $_" }
}

# --- File CSV -------------------------------------------------------------------------------
function Apri([string]$nome, [string]$intestazione) {
    $w = New-Object System.IO.StreamWriter((Join-Path $sessione $nome), $true, (New-Object System.Text.UTF8Encoding($false)))
    $w.AutoFlush = $true
    $w.WriteLine($intestazione)
    return $w
}
$wSis = Apri "sistema.csv" "ora,cpu_pct,ram_libera_mb,ram_impegnata_mb,ram_impegnabile_mb,pagine_sec,disco_occupato_pct,disco_coda,disco_lettura_mbs,disco_scrittura_mbs,spazio_libero_dati_gb,processi_rt,cpu_rt_pct,ram_rt_mb"
$wPro = Apri "processi.csv" "ora,pid,padre,ruolo,nome,cpu_pct,ram_mb,privata_mb,thread,handle,lettura_mbs,scrittura_mbs,riga_comando"
$wAlt = Apri "altri.csv" "ora,pid,nome,cpu_pct,ram_mb"
$wEve = Apri "eventi.csv" "ora,evento,pid,padre,ruolo,nome,durata_s,riga_comando"

# --- Ruolo di un processo di RT -------------------------------------------------------------
$appL = $appDir.ToLower(); $dataL = $dataDir.ToLower()
function Ruolo($p) {
    $exe = ("" + $p.ExecutablePath).ToLower()
    $cmd = ("" + $p.CommandLine).ToLower()
    $nome = ("" + $p.Name).ToLower()
    if ($nome -eq "msedgewebview2.exe") {
        if ($cmd -match "pythonw?\.exe") { return "finestra-webview2" }
        return $null
    }
    $diRt = ($exe.StartsWith($appL) -or $exe.StartsWith($dataL) -or $cmd.Contains("\bin\rt") -or $cmd.Contains("bin/rt"))
    if (-not $diRt) { return $null }
    if ($nome -match "^pythonw?\.exe$") {
        if ($cmd -match "desktop\s+--serve") { return "server-api" }
        if ($cmd -match "\s+worker(\s|$)") { return "worker" }
        if ($cmd -match "\s+desktop") { return "finestra" }
        if ($cmd -match "\s+web(\s|$)") { return "server-web" }
        return "python-altro"
    }
    if ($nome -match "ffmpeg") { return "ffmpeg" }
    if ($nome -match "^soffice") { return "libreoffice" }
    if ($nome -match "chrome|headless_shell") { return "chromium" }
    if ($nome -match "macparakeet") { return "macparakeet" }
    return "altro-rt"
}

# --- Ciclo di misura ------------------------------------------------------------------------
$prev = @{}       # pid -> @{t=cpu100ns; r=readBytes; w=writeBytes}
$vivi = @{}       # pid -> @{inizio; ruolo; nome; padre; cmd}
$tPrev = Get-Date
$fine = if ($Durata -gt 0) { (Get-Date).AddMinutes($Durata) } else { [datetime]::MaxValue }
$drive = (Split-Path $dataDir -Qualifier)

try {
    while ((Get-Date) -lt $fine) {
        $ora = Ora
        $adesso = Get-Date
        $dt = [math]::Max(0.2, ($adesso - $tPrev).TotalSeconds)
        $tPrev = $adesso

        try { $procs = Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,Name,ExecutablePath,CommandLine,KernelModeTime,UserModeTime,WorkingSetSize,PrivatePageCount,ThreadCount,HandleCount,ReadTransferCount,WriteTransferCount }
        catch { Start-Sleep -Seconds $Intervallo; continue }

        $visti = @{}
        $altri = New-Object System.Collections.Generic.List[object]
        $cpuRt = 0.0; $ramRt = 0.0; $nRt = 0
        foreach ($p in $procs) {
            $id = [int]$p.ProcessId
            $t = [double]$p.KernelModeTime + [double]$p.UserModeTime
            $r = [double]$p.ReadTransferCount; $w = [double]$p.WriteTransferCount
            $cpu = 0.0; $rd = 0.0; $wr = 0.0
            if ($prev.ContainsKey($id)) {
                $cpu = [math]::Max(0, ($t - $prev[$id].t) / 1e7 / $dt / $cores * 100)
                $rd = [math]::Max(0, ($r - $prev[$id].r) / 1MB / $dt)
                $wr = [math]::Max(0, ($w - $prev[$id].w) / 1MB / $dt)
            }
            $prev[$id] = @{ t = $t; r = $r; w = $w }
            $visti[$id] = $true
            $ruolo = Ruolo $p
            if ($ruolo) {
                $nRt++; $cpuRt += $cpu; $ramRt += $p.WorkingSetSize / 1MB
                $wPro.WriteLine(("{0},{1},{2},{3},{4},{5},{6},{7},{8},{9},{10},{11},{12}" -f $ora, $id, $p.ParentProcessId, $ruolo, $p.Name,
                    (N $cpu), (N ($p.WorkingSetSize/1MB) 0), (N ($p.PrivatePageCount/1MB) 0), $p.ThreadCount, $p.HandleCount,
                    (N $rd 2), (N $wr 2), (Csv $p.CommandLine)))
                if (-not $vivi.ContainsKey($id)) {
                    $vivi[$id] = @{ inizio = $adesso; ruolo = $ruolo; nome = $p.Name; padre = $p.ParentProcessId; cmd = $p.CommandLine }
                    $wEve.WriteLine(("{0},avvio,{1},{2},{3},{4},,{5}" -f $ora, $id, $p.ParentProcessId, $ruolo, $p.Name, (Csv $p.CommandLine)))
                }
            } elseif ($id -gt 4 -and $p.Name -ne "Idle") {
                $altri.Add([pscustomobject]@{ id = $id; nome = $p.Name; cpu = $cpu; ram = $p.WorkingSetSize / 1MB })
            }
        }
        foreach ($id in @($vivi.Keys)) {
            if (-not $visti.ContainsKey($id)) {
                $v = $vivi[$id]
                $wEve.WriteLine(("{0},fine,{1},{2},{3},{4},{5},{6}" -f $ora, $id, $v.padre, $v.ruolo, $v.nome, (N (($adesso - $v.inizio).TotalSeconds) 0), (Csv $v.cmd)))
                $vivi.Remove($id)
            }
        }
        foreach ($id in @($prev.Keys)) { if (-not $visti.ContainsKey($id)) { $prev.Remove($id) } }
        foreach ($a in ($altri | Sort-Object cpu -Descending | Select-Object -First 3)) {
            if ($a.cpu -ge 1) { $wAlt.WriteLine(("{0},{1},{2},{3},{4}" -f $ora, $a.id, $a.nome, (N $a.cpu), (N $a.ram 0))) }
        }

        # Sistema (classi WMI con nomi uguali in ogni lingua)
        $cpuTot = ""; $ramLib = ""; $ramImp = ""; $ramLim = ""; $pag = ""; $dOcc = ""; $dCoda = ""; $dL = ""; $dS = ""; $libero = ""
        try { $cpuTot = (Get-CimInstance Win32_PerfFormattedData_PerfOS_Processor -Filter "Name='_Total'").PercentProcessorTime } catch {}
        try {
            $m = Get-CimInstance Win32_PerfFormattedData_PerfOS_Memory
            $ramLib = $m.AvailableMBytes; $ramImp = N ($m.CommittedBytes/1MB) 0; $ramLim = N ($m.CommitLimit/1MB) 0; $pag = $m.PagesPersec
        } catch {}
        try {
            $d = Get-CimInstance Win32_PerfFormattedData_PerfDisk_PhysicalDisk -Filter "Name='_Total'"
            $dOcc = [math]::Min(100, [double]$d.PercentDiskTime); $dCoda = $d.CurrentDiskQueueLength
            $dL = N ($d.DiskReadBytesPersec/1MB) 2; $dS = N ($d.DiskWriteBytesPersec/1MB) 2
        } catch {}
        try { $libero = N ((Get-CimInstance Win32_LogicalDisk -Filter "DeviceID='$drive'").FreeSpace/1GB) 2 } catch {}
        $wSis.WriteLine(("{0},{1},{2},{3},{4},{5},{6},{7},{8},{9},{10},{11},{12},{13}" -f $ora, $cpuTot, $ramLib, $ramImp, $ramLim, $pag,
            $dOcc, $dCoda, $dL, $dS, $libero, $nRt, (N $cpuRt), (N $ramRt 0)))

        $spesa = ((Get-Date) - $adesso).TotalSeconds
        $attesa = $Intervallo - $spesa
        if ($attesa -gt 0) { Start-Sleep -Milliseconds ([int]($attesa * 1000)) }
    }
} finally {
    foreach ($w in @($wSis, $wPro, $wAlt, $wEve)) { if ($w) { $w.Close() } }
    Write-Host "RT monitor fermato. Misure in $sessione"
}
