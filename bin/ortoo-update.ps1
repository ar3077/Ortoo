# ortoo-update.ps1 - runs an update's Setup.exe for Ortoo (Help > Check for updates..., Install).
# Ortoo downloads the Setup.exe, checks its SHA-256, copies this script to <data>\updates (Setup
# replaces {app}\bin while it runs) and starts it outside its own job, hidden, with ORTOO_SETTINGS
# naming <data>\settings.json:
#
#   powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "<data>\updates\ortoo-update.ps1"
#       -Setup "<data>\updates\Ortoo-<v>-Setup.exe" -Version "<v>" -Data "<data>" -App "<app>" -From "<old v>"
#
# 1. Runs Setup /VERYSILENT /SUPPRESSMSGBOXES /NORESTART /LOG="<data>\updates\setup-<v>.log" and
#    waits for it. Setup stops this station's Ortoo first (the old install's Stop). A silent Setup
#    never starts the new Ortoo; when it fails after its Stop, it starts the old one again.
# 2. Writes <data>\updates\result.json { version, from, exit, at, log } (UTF-8, no BOM; "error"
#    too when Setup could not be run: exit -1). The Ortoo that starts next reads it: one line.
# 3. Starts Ortoo (<app>\bin\ortoo-start.ps1 -NoBrowser -NoPageBox -Answer no), but only if none
#    runs on this data folder (port.txt's pid alive and a node process): after a failed update the
#    old Ortoo may be running again, and a second one is never started.
# Exit code: 0 (what happened is in result.json).

param(
    [Parameter(Mandatory = $true)][string]$Setup,
    [Parameter(Mandatory = $true)][string]$Version,
    [Parameter(Mandatory = $true)][string]$Data,
    [Parameter(Mandatory = $true)][string]$App,
    [string]$From = ''
)
$ErrorActionPreference = 'Stop'

$updates = Join-Path $Data 'updates'
if (-not (Test-Path -LiteralPath $updates)) { New-Item -ItemType Directory -Path $updates | Out-Null }
$log = Join-Path $updates "setup-$Version.log"

# 1. Setup, silent. Not Start-Process -Wait: it also waits for every process Setup starts (an old
# Ortoo started again would hold it).
$exit = -1
$err = $null
try {
    $p = Start-Process -FilePath $Setup -ArgumentList @('/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART', "/LOG=`"$log`"") -WindowStyle Hidden -PassThru
    $null = $p.Handle # keeps the exit code readable after the process ends
    $p.WaitForExit()
    $exit = $p.ExitCode
} catch {
    $err = $_.Exception.Message
}

# 2. result.json
$result = [ordered]@{ version = $Version; from = $From; exit = $exit; at = (Get-Date).ToUniversalTime().ToString('o'); log = $log }
if ($err) { $result.error = $err }
[IO.File]::WriteAllText((Join-Path $updates 'result.json'), ($result | ConvertTo-Json), (New-Object Text.UTF8Encoding $false))

# 3. Ortoo, unless one runs on this data folder.
function Test-OrtooRunning {
    $f = Join-Path $Data 'port.txt'
    if (-not (Test-Path -LiteralPath $f)) { return $false }
    $parts = ([IO.File]::ReadAllText($f)).Trim() -split '\s+'
    $id = 0
    if ($parts.Count -lt 2 -or -not [int]::TryParse($parts[1], [ref]$id)) { return $false }
    $proc = Get-Process -Id $id -ErrorAction SilentlyContinue
    return [bool]($proc -and $proc.ProcessName -eq 'node')
}
if (-not (Test-OrtooRunning)) {
    $start = Join-Path $App 'bin\ortoo-start.ps1'
    $ps = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
    & $ps -NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File $start -NoBrowser -NoPageBox -Answer no | Out-Null
}
exit 0
