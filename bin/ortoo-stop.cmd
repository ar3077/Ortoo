@echo off
rem Stop Ortoo (runs ortoo-stop.ps1): Ctrl+C to Ortoo, then to the modem.
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -File "%~dp0ortoo-stop.ps1" %*
