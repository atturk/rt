@echo off
rem Doppio clic: avvia le misure di RT (finestra da lasciare aperta; Ctrl+C per fermare).
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0rt-monitor.ps1" -Info
pause
