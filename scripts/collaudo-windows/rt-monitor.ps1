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

# Un clic nella finestra attiva la "Selezione" (QuickEdit) e sospende lo script senza avvisi: la spegniamo.
try {
    Add-Type -Namespace RtMon -Name Con -MemberDefinition @'
[DllImport("kernel32.dll")] public static extern IntPtr GetStdHandle(int h);
[DllImport("kernel32.dll")] public static extern bool GetConsoleMode(IntPtr h, out uint m);
[DllImport("kernel32.dll")] public static extern bool SetConsoleMode(IntPtr h, uint m);
'@
    $hIn = [RtMon.Con]::GetStdHandle(-10); $modo = [uint32]0
    if ([RtMon.Con]::GetConsoleMode($hIn, [ref]$modo)) { [void][RtMon.Con]::SetConsoleMode($hIn, (($modo -band 0xFFFFFFBF) -bor 0x80)) }
} catch {}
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
$wSis = Apri "sistema.csv" "ora,cpu_pct,cpu_frequenza_pct,ram_libera_mb,ram_impegnata_mb,ram_impegnabile_mb,pagine_sec,disco_occupato_pct,disco_coda,disco_lettura_mbs,disco_scrittura_mbs,spazio_libero_dati_gb,processi_rt,cpu_rt_pct,ram_rt_mb"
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
# Leggero: Get-Process (veloce) per CPU e RAM di tutti; WMI solo per i processi NUOVI (riga di
# comando, una volta sola) e per i pochi processi di RT (I/O, thread, handle).
$prev = @{}       # pid -> ticks CPU (100 ns) / byte letti / byte scritti
$pInfo = @{}       # pid -> @{nome; padre; exe; cmd; ruolo; inizio}
$tPrev = Get-Date
$fine = if ($Durata -gt 0) { (Get-Date).AddMinutes($Durata) } else { [datetime]::MaxValue }
$drive = (Split-Path $dataDir -Qualifier)
$giro = 0; $libero = ""
$propCim = @("ProcessId", "ParentProcessId", "Name", "ExecutablePath", "CommandLine")

function Scopri($nuovi, $adesso) {
    if ($nuovi.Count -eq 0) { return }
    try {
        if ($nuovi.Count -gt 15) { $cim = Get-CimInstance Win32_Process -Property $propCim }
        else { $cim = Get-CimInstance Win32_Process -Filter (($nuovi | ForEach-Object { "ProcessId=$_" }) -join " OR ") -Property $propCim }
    } catch { $cim = @() }
    $trovati = @{}
    foreach ($p in $cim) { $trovati[[int]$p.ProcessId] = $p }
    foreach ($id in $nuovi) {
        $p = $trovati[$id]
        if ($p) {
            $script:pInfo[$id] = @{ nome = $p.Name; padre = $p.ParentProcessId; cmd = $p.CommandLine; ruolo = (Ruolo $p); inizio = $adesso }
        } else {
            $script:pInfo[$id] = @{ nome = ""; padre = ""; cmd = ""; ruolo = $null; inizio = $adesso }
        }
    }
}

try {
    while ((Get-Date) -lt $fine) {
        $ora = Ora
        $adesso = Get-Date
        $dt = [math]::Max(0.2, ($adesso - $tPrev).TotalSeconds)
        $tPrev = $adesso
        $giro++

        $gp = @(Get-Process -ErrorAction SilentlyContinue)
        $visti = @{}
        $nuovi = New-Object System.Collections.Generic.List[int]
        foreach ($p in $gp) { $visti[$p.Id] = $p; if (-not $pInfo.ContainsKey($p.Id)) { $nuovi.Add($p.Id) } }
        Scopri $nuovi $adesso
        foreach ($id in $nuovi) {
            $i = $pInfo[$id]
            if ($i.ruolo -and $giro -gt 1) {
                $wEve.WriteLine(("{0},avvio,{1},{2},{3},{4},,{5}" -f $ora, $id, $i.padre, $i.ruolo, $i.nome, (Csv $i.cmd)))
            }
        }

        # I/O, thread e handle solo per i processi di RT (pochi): una query WMI filtrata
        $rtIds = @($visti.Keys | Where-Object { $pInfo[$_].ruolo })
        $cimRt = @{}
        if ($rtIds.Count -gt 0) {
            try {
                foreach ($c in Get-CimInstance Win32_Process -Filter (($rtIds | ForEach-Object { "ProcessId=$_" }) -join " OR ") -Property ProcessId,ThreadCount,HandleCount,PrivatePageCount,ReadTransferCount,WriteTransferCount) {
                    $cimRt[[int]$c.ProcessId] = $c
                }
            } catch {}
        }

        $altri = New-Object System.Collections.Generic.List[object]
        $cpuRt = 0.0; $ramRt = 0.0; $nRt = 0
        foreach ($p in $gp) {
            $id = $p.Id
            $t = 0.0
            try { $tp = $p.TotalProcessorTime; if ($tp) { $t = [double]$tp.Ticks } } catch {}
            $cpu = 0.0
            if ($prev.ContainsKey($id)) { $cpu = [math]::Max(0, ($t - $prev[$id].t) / 1e7 / $dt / $cores * 100) }
            $stato = @{ t = $t; r = 0.0; w = 0.0 }
            $i = $pInfo[$id]
            if ($i -and $i.ruolo) {
                $c = $cimRt[$id]
                $rd = 0.0; $wr = 0.0; $thr = ""; $hnd = ""; $priv = ""
                if ($c) {
                    $stato.r = [double]$c.ReadTransferCount; $stato.w = [double]$c.WriteTransferCount
                    if ($prev.ContainsKey($id)) {
                        $rd = [math]::Max(0, ($stato.r - $prev[$id].r) / 1MB / $dt)
                        $wr = [math]::Max(0, ($stato.w - $prev[$id].w) / 1MB / $dt)
                    }
                    $thr = $c.ThreadCount; $hnd = $c.HandleCount; $priv = N ($c.PrivatePageCount/1MB) 0
                }
                $nRt++; $cpuRt += $cpu; $ramRt += $p.WorkingSet64 / 1MB
                $wPro.WriteLine(("{0},{1},{2},{3},{4},{5},{6},{7},{8},{9},{10},{11},{12}" -f $ora, $id, $i.padre, $i.ruolo, $i.nome,
                    (N $cpu), (N ($p.WorkingSet64/1MB) 0), $priv, $thr, $hnd, (N $rd 2), (N $wr 2), (Csv $i.cmd)))
            } elseif ($id -gt 4) {
                $altri.Add([pscustomobject]@{ id = $id; nome = $p.ProcessName; cpu = $cpu; ram = $p.WorkingSet64 / 1MB })
            }
            $prev[$id] = $stato
        }
        foreach ($id in @($pInfo.Keys)) {
            if (-not $visti.ContainsKey($id)) {
                $i = $pInfo[$id]
                if ($i.ruolo) {
                    $wEve.WriteLine(("{0},fine,{1},{2},{3},{4},{5},{6}" -f $ora, $id, $i.padre, $i.ruolo, $i.nome, (N (($adesso - $i.inizio).TotalSeconds) 0), (Csv $i.cmd)))
                }
                $pInfo.Remove($id); $prev.Remove($id)
            }
        }
        foreach ($a in ($altri | Sort-Object cpu -Descending | Select-Object -First 3)) {
            if ($a.cpu -ge 1) { $wAlt.WriteLine(("{0},{1},{2},{3},{4}" -f $ora, $a.id, $a.nome, (N $a.cpu), (N $a.ram 0))) }
        }

        # Sistema (classi WMI con nomi uguali in ogni lingua)
        $cpuTot = ""; $cpuFreq = ""; $ramLib = ""; $ramImp = ""; $ramLim = ""; $pag = ""; $dOcc = ""; $dCoda = ""; $dL = ""; $dS = ""
        try { $cpuTot = (Get-CimInstance Win32_PerfFormattedData_PerfOS_Processor -Filter "Name='_Total'" -Property PercentProcessorTime).PercentProcessorTime } catch {}
        # Frequenza effettiva in % della nominale (oltre 100 = turbo, sotto ~80 sotto carico = rallenta, es. per calore)
        try { $cpuFreq = (Get-CimInstance Win32_PerfFormattedData_Counters_ProcessorInformation -Filter "Name='_Total'" -Property PercentProcessorPerformance).PercentProcessorPerformance } catch {}
        try {
            $m = Get-CimInstance Win32_PerfFormattedData_PerfOS_Memory -Property AvailableMBytes,CommittedBytes,CommitLimit,PagesPersec
            $ramLib = $m.AvailableMBytes; $ramImp = N ($m.CommittedBytes/1MB) 0; $ramLim = N ($m.CommitLimit/1MB) 0; $pag = $m.PagesPersec
        } catch {}
        try {
            $d = Get-CimInstance Win32_PerfFormattedData_PerfDisk_PhysicalDisk -Filter "Name='_Total'" -Property PercentDiskTime,CurrentDiskQueueLength,DiskReadBytesPersec,DiskWriteBytesPersec
            $dOcc = [math]::Min(100, [double]$d.PercentDiskTime); $dCoda = $d.CurrentDiskQueueLength
            $dL = N ($d.DiskReadBytesPersec/1MB) 2; $dS = N ($d.DiskWriteBytesPersec/1MB) 2
        } catch {}
        if ($giro % 15 -eq 1) { try { $libero = N ((Get-CimInstance Win32_LogicalDisk -Filter "DeviceID='$drive'").FreeSpace/1GB) 2 } catch {} }
        $wSis.WriteLine(("{0},{1},{2},{3},{4},{5},{6},{7},{8},{9},{10},{11},{12},{13},{14}" -f $ora, $cpuTot, $cpuFreq, $ramLib, $ramImp, $ramLim, $pag,
            $dOcc, $dCoda, $dL, $dS, $libero, $nRt, (N $cpuRt), (N $ramRt 0)))

        $spesa = ((Get-Date) - $adesso).TotalSeconds
        $attesa = $Intervallo - $spesa
        if ($attesa -gt 0) { Start-Sleep -Milliseconds ([int]($attesa * 1000)) }
    }
} finally {
    foreach ($w in @($wSis, $wPro, $wAlt, $wEve)) { if ($w) { $w.Close() } }
    Write-Host "RT monitor fermato. Misure in $sessione"
}
