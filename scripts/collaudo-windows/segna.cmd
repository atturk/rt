@echo off
rem Doppio clic: scrive l'ora e una nota ("si blocca", "lento") accanto alle misure.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0rt-segna.ps1"
