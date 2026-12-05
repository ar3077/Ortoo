@echo off
rem Ortoo Station Setup (runs ortoo-setup.ps1): call sign, sound devices, PTT and TX delay for this station.
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -File "%~dp0ortoo-setup.ps1" %*
