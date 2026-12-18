# hand-start.ps1 - the by-hand update check: starts the INSTALLED test build ("Ortoo Test")
# with the update check pointed at serve-fake.js on this PC, and its Setup really run:
#
#   powershell -NoProfile -ExecutionPolicy Bypass -File hand-start.ps1
#
# It sets, for this Start only:
#   ORTOO_UPDATE_API=http://127.0.0.1:7999   (-Api; only 127.0.0.1 or localhost)
#   ORTOO_UPDATE_AS=a=0.1.1,b=0.1.2          (-As; build a says 0.1.1, build b 0.1.2)
#   ORTOO_UPDATE_REAL_SETUP=1                (Install runs the downloaded Setup)
#   ORTOO_SETTINGS=<data>\settings.json      (the test build's data folder)
# and clears ORTOO_UPDATE_CMD; then runs <app>\bin\ortoo-start.ps1 (-NoBrowser if given).
# The install folder and data folder come from the test AppId's uninstall entry (HKCU), or
# -App / -Data. It refuses (exit 1) a copy that is not a test build. Exit: Start's.

param(
    [string]$Api = 'http://127.0.0.1:7999',
    [string]$As = 'a=0.1.1,b=0.1.2',
    [switch]$NoBrowser,
    [string]$App,
    [string]$Data
)

$ErrorActionPreference = 'Stop'
function Stop-Hand([string]$Why) {
    [Console]::Error.WriteLine("hand-start.ps1: $Why")
    exit 1
}

$key = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\{8B79FD9B-CCD9-4BE4-9E1A-453C86CACD01}_is1'
if (-not $App -or -not $Data) {
    $entry = Get-ItemProperty -LiteralPath $key -ErrorAction SilentlyContinue
    if (-not $entry) { Stop-Hand 'Ortoo Test is not installed (no uninstall entry for the test AppId); give -App and -Data' }
    if (-not $App) { $App = $entry.InstallLocation }
    if (-not $Data) { $Data = $entry.'Inno Setup CodeFile: DataDir' }
    if (-not $Data) { $Data = Join-Path $env:LOCALAPPDATA 'Ortoo Test' }
}
$App = $App.TrimEnd('\')
$Data = $Data.TrimEnd('\')

if ($Api -notmatch '^http://(127\.0\.0\.1|localhost)(:\d+)?/?$') {
    Stop-Hand "-Api $Api is not on this PC: give http://127.0.0.1:<port>"
}
$versionFile = Join-Path $App 'version.txt'
if (-not (Test-Path -LiteralPath $versionFile)) { Stop-Hand "no version.txt in $App" }
$first = [string](Get-Content -LiteralPath $versionFile -TotalCount 1)
$version = if ($first -match '^Ortoo (\S+) ') { $Matches[1] } else { '' }
if ($version -notmatch '-dev\+[0-9a-f]{12}\.[A-Za-z0-9-]+$') {
    Stop-Hand "$App is not a test build ($first)"
}
$start = Join-Path $App 'bin\ortoo-start.ps1'
if (-not (Test-Path -LiteralPath $start)) { Stop-Hand "no $start" }

$env:ORTOO_UPDATE_API = $Api
$env:ORTOO_UPDATE_AS = $As
$env:ORTOO_UPDATE_REAL_SETUP = '1'
$env:ORTOO_SETTINGS = Join-Path $Data 'settings.json'
Remove-Item -LiteralPath Env:ORTOO_UPDATE_CMD -ErrorAction SilentlyContinue

Write-Output "Ortoo Test $version in $App, data $Data"
Write-Output "ORTOO_UPDATE_API=$Api ORTOO_UPDATE_AS=$As ORTOO_UPDATE_REAL_SETUP=1"
if ($NoBrowser) { & $start -NoBrowser } else { & $start }
exit $LASTEXITCODE
