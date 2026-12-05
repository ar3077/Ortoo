@echo off
rem Start Ortoo (runs ortoo-start.ps1): the modem and Ortoo, each in its own window, then the browser.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0ortoo-start.ps1" %*
