@echo off
rem Stop Ortoo (runs ortoo-stop.ps1): Ctrl+C to Ortoo, then to the modem.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0ortoo-stop.ps1" %*
