@echo off
rem Leave the stick first: this window's folder would keep the stick in use.
cd /d "%SystemRoot%"
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0update-station.ps1" %* & exit /b
