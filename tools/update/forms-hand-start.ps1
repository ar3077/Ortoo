# forms-hand-start.ps1 - the by-hand forms update (0.1.10 B): starts the INSTALLED test build
# ("Ortoo Test") with the forms check pointed at serve-forms-fake.js on this PC:
#
#   powershell -NoProfile -ExecutionPolicy Bypass -File forms-hand-start.ps1
#
# It sets, for this Start only:
#   ORTOO_FORMS_API=http://127.0.0.1:7998    (-Api; only 127.0.0.1 or localhost)
#   ORTOO_UPDATE_START_MS=5000               (the startup check 5 s after the start, not 20 s)
#   ORTOO_SETTINGS=<data>\settings.json      (the test build's data folder)
# and clears ORTOO_UPDATE_API, ORTOO_UPDATE_AS, ORTOO_UPDATE_CMD and ORTOO_UPDATE_REAL_SETUP (no
# update check of releases from here); then runs <app>\bin\ortoo-start.ps1 (-NoBrowser if given).
# The install folder and data folder come from the test AppId's uninstall entry (HKCU), or -App /
# -Data. It refuses (exit 1) a copy that is not a test build: a release build never uses
# ORTOO_FORMS_API. It refuses too while that copy's Ortoo runs (a node.exe from <app> running
# <app>\app\server.js): Start would leave it running without the fake GitHub; stop it first (Stop
# Ortoo in its page). The fake GitHub run with that copy's node.exe (serve-forms-fake.js, as the
# by-hand steps do) is not Ortoo and does not count. Exit: Start's.

param(
    [string]$Api = 'http://127.0.0.1:7998',
    [switch]$NoBrowser,
    [string]$App,
    [string]$Data
)

$ErrorActionPreference = 'Stop'
function Stop-Hand([string]$Why) {
    [Console]::Error.WriteLine("forms-hand-start.ps1: $Why")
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
if ($version -notmatch '-dev\+[0-9a-f]{12}(\.[A-Za-z0-9-]+)?$') {
    Stop-Hand "$App is not a test build ($first)"
}
$start = Join-Path $App 'bin\ortoo-start.ps1'
if (-not (Test-Path -LiteralPath $start)) { Stop-Hand "no $start" }
# That copy's Ortoo: its node.exe with its app\server.js on the command line (not the fake GitHub,
# which may run with the same node.exe).
$server = Join-Path $App 'app\server.js'
$running = @(Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" -ErrorAction SilentlyContinue | Where-Object {
    $_.ExecutablePath -and $_.ExecutablePath.StartsWith("$App\", [StringComparison]::OrdinalIgnoreCase) -and
    $_.CommandLine -and $_.CommandLine.IndexOf($server, [StringComparison]::OrdinalIgnoreCase) -ge 0 })
if ($running.Count) {
    Stop-Hand "Ortoo Test is running (node.exe $($running[0].ProcessId) from $App): stop it first (Stop Ortoo in its page), then run this again"
}

$env:ORTOO_FORMS_API = $Api
$env:ORTOO_UPDATE_START_MS = '5000'
$env:ORTOO_SETTINGS = Join-Path $Data 'settings.json'
foreach ($n in 'ORTOO_UPDATE_API', 'ORTOO_UPDATE_AS', 'ORTOO_UPDATE_CMD', 'ORTOO_UPDATE_REAL_SETUP') {
    Remove-Item -LiteralPath "Env:$n" -ErrorAction SilentlyContinue
}

Write-Output "Ortoo Test $version in $App, data $Data"
Write-Output "ORTOO_FORMS_API=$Api ORTOO_UPDATE_START_MS=5000"
if ($NoBrowser) { & $start -NoBrowser } else { & $start }
exit $LASTEXITCODE
