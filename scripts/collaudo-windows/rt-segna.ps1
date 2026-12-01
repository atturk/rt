<#
  rt-segna.ps1 - Segna un momento del collaudo ("adesso si blocca", "clic su Nuova lezione").
  Scrive una riga con data e ora in segni.csv nella sessione di misura attuale.
  Uso: powershell -ExecutionPolicy Bypass -File rt-segna.ps1 "si e' bloccato dopo il clic su Esporta PDF"
  Senza testo chiede cosa scrivere.
#>
param([string]$Testo = "", [string]$Uscita = (Join-Path $env:USERPROFILE "rt-collaudo"))
if (-not $Testo) { $Testo = Read-Host "Cosa sta succedendo" }
$corrente = Join-Path $Uscita "sessione-attuale.txt"
$dir = if (Test-Path $corrente) { (Get-Content $corrente -Raw).Trim() } else { $Uscita }
New-Item -ItemType Directory -Force -Path $dir | Out-Null
$f = Join-Path $dir "segni.csv"
if (-not (Test-Path $f)) { "ora,nota" | Out-File $f -Encoding utf8 }
$ora = (Get-Date).ToString("yyyy-MM-dd HH:mm:ss.fff", [System.Globalization.CultureInfo]::InvariantCulture)
'{0},"{1}"' -f $ora, ($Testo -replace '"', '""') | Out-File $f -Append -Encoding utf8
Write-Host "Segnato alle $ora"
