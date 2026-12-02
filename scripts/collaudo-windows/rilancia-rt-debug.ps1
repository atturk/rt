<#
  rilancia-rt-debug.ps1 - Chiude RT come "Esci" e lo riapre dal collegamento del desktop con la porta di
  debug di WebView2 attiva (solo per questo avvio), cosi' collaudo-ui.py puo' pilotare la finestra vera.
#>
param([int]$Porta = 9222)
$py = Join-Path $env:LOCALAPPDATA "Programs\RT\python\python.exe"
$prog = Join-Path $env:LOCALAPPDATA "Programs\RT"
# Esci: chiede al server di fermarsi (come il menu del vassoio)
$code = @"
import sys, os, secrets, urllib.request
sys.path.insert(0, r'$prog')
from rt.api import auth
s = auth.create_session(); c = secrets.token_urlsafe(24)
r = urllib.request.Request('http://127.0.0.1:8765/api/v1/system/quit', method='POST',
    headers={'Cookie': f'{auth.SESSION_COOKIE}={s}; {auth.CSRF_COOKIE}={c}', auth.CSRF_HEADER: c})
try: urllib.request.urlopen(r, timeout=5); print('quit ok')
except Exception as e: print('quit:', e)
"@
$tmp = Join-Path $env:TEMP "rt-quit.py"; Set-Content $tmp $code -Encoding UTF8
& $py -I $tmp
# /system/quit ferma server e worker ma non la finestra (W38): la chiudo come fa il menu del vassoio
Start-Sleep -Seconds 3
Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like "*Programs\RT\bin\rt*desktop*" -and $_.CommandLine -notlike "*--serve*" } |
    ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
$fine = (Get-Date).AddSeconds(30)
while ((Get-Date) -lt $fine -and (Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like "*Programs\RT\bin\rt*" })) { Start-Sleep -Milliseconds 500 }
$resti = Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like "*Programs\RT\bin\rt*" }
if ($resti) { Write-Host "Processi di RT ancora vivi: $($resti.ProcessId -join ', ')"; exit 1 }
# riapre dal collegamento del desktop con la variabile solo per questo processo
$lnk = Join-Path ([Environment]::GetFolderPath("Desktop")) "RT.lnk"
$sh = (New-Object -ComObject WScript.Shell).CreateShortcut($lnk)
$psi = New-Object System.Diagnostics.ProcessStartInfo $sh.TargetPath, $sh.Arguments
$psi.UseShellExecute = $false
$psi.WorkingDirectory = if ($sh.WorkingDirectory) { $sh.WorkingDirectory } else { $env:USERPROFILE }
$psi.EnvironmentVariables["WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS"] = "--remote-debugging-port=$Porta"
[void][System.Diagnostics.Process]::Start($psi)
Write-Host "RT riavviato alle $((Get-Date).ToString('HH:mm:ss.fff')) con debug sulla porta $Porta"
