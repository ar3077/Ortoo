@echo off
rem Leave the stick first: this window's folder would keep the stick in use.
rem One line: cmd doesn't read this file (on the stick) again; exit 0 / 1 as the script.
cd /d "%SystemRoot%"
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0update-station.ps1" %* && exit /b 0 || exit /b 1
