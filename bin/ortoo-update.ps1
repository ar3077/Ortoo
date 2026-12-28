# ortoo-update.ps1 - runs an update's Setup.exe for Ortoo (Help > Check for updates..., Install).
# Ortoo downloads the Setup.exe, checks its SHA-256, copies this script to <data>\updates (Setup
# replaces {app}\bin while it runs) and starts it outside its own job, hidden, with ORTOO_SETTINGS
# naming <data>\settings.json:
#
#   powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "<data>\updates\ortoo-update.ps1"
#       -Setup "<data>\updates\Ortoo-<v>-Setup.exe" -Version "<v>" -Data "<data>" -App "<app>" -From "<old v>"
#
# One at a time: a second launcher (started late, after Install again) exits 0 at once and leaves
# Setup and result.json to the first (<data>\updates\update.lock, held until step 3); one that finds
# <app>\version.txt already naming the version runs no Setup (result.json exit 0).
# 0. Writes <data>\updates\pending.json { version, from, at } (Setup may stop and restart the old
#    Ortoo before step 2: that Ortoo waits for result.json).
# 1. Runs Setup /VERYSILENT /SUPPRESSMSGBOXES /NORESTART /LOG="<data>\updates\setup-<v>.log"
#    /DATADIR="<data>" (a test build's data folder; a release's is always %LOCALAPPDATA%\Ortoo and it
#    ignores /DATADIR) and waits for it. Setup stops this station's Ortoo first (the old install's Stop). A silent Setup
#    never starts the new Ortoo; when it fails after its Stop, it starts the old one again.
# 2. Writes <data>\updates\result.json { version, from, exit, at, log } (UTF-8, no BOM; "error"
#    too when Setup could not be run: exit -1), then deletes pending.json. The Ortoo that starts
#    next reads it: one line.
# 3. Starts Ortoo (<app>\bin\ortoo-start.ps1 -NoBrowser -NoPageBox -Answer no -KeepModemOff: a modem
#    that was off before the update stays off; an older Start without -KeepModemOff, as a failed
#    update leaves it, without it), but only if none
#    runs on this data folder (port.txt's pid alive and a node process): after a failed update the
#    old Ortoo may be running again, and a second one is never started. When that can't be told
#    (port.txt unreadable), or result.json could not be written, Ortoo is started all the same.
#    What it did goes in <data>\updates\update.log (Setup's exit; started, or why not).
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
$null = [IO.Directory]::CreateDirectory($updates) # [brackets] in a path are no wildcards here
$log = Join-Path $updates "setup-$Version.log"
$utf8 = New-Object Text.UTF8Encoding $false
$pending = Join-Path $updates 'pending.json'

# Written to a .tmp file first, then moved: the Ortoo reading it never sees half of it.
function Write-JsonFile([string]$file, $value) {
    $tmp = "$file.tmp"
    [IO.File]::WriteAllText($tmp, ($value | ConvertTo-Json), $utf8)
    Move-Item -LiteralPath $tmp -Destination $file -Force
}

# <data>\updates\update.log: what it did (for a report).
function Write-UpdateLog([string]$text) {
    try { [IO.File]::AppendAllText((Join-Path $updates 'update.log'), ((Get-Date).ToUniversalTime().ToString('o') + " update to ${Version}: $text`r`n"), $utf8) } catch { }
}

# One launcher at a time.
try { $lock = [IO.File]::Open((Join-Path $updates 'update.lock'), 'OpenOrCreate', 'ReadWrite', 'None') } catch {
    Write-UpdateLog 'another launcher runs (update.lock): left to it'
    exit 0
}
# The version already installed (a launcher started late, after another one did the update): no Setup.
$installed = $false
try { $installed = ([IO.File]::ReadAllText((Join-Path $App 'version.txt'))).StartsWith("Ortoo $Version ") } catch { }
if ($installed) { Write-UpdateLog "Ortoo $Version is installed already: Setup not run" }

# 0. pending.json
try {
    Write-JsonFile $pending ([ordered]@{ version = $Version; from = $From; at = (Get-Date).ToUniversalTime().ToString('o') })
} catch { }

# 1. Setup, silent. Not Start-Process -Wait: it also waits for every process Setup starts (an old
# Ortoo started again would hold it).
$exit = -1
$err = $null
if ($installed) { $exit = 0 } else {
    try {
        $p = Start-Process -FilePath $Setup -ArgumentList @('/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART', "/LOG=`"$log`"", "/DATADIR=`"$Data`"") -WindowStyle Hidden -PassThru
        $null = $p.Handle # keeps the exit code readable after the process ends
        $p.WaitForExit()
        $exit = $p.ExitCode
    } catch {
        $err = $_.Exception.Message
    }
    Write-UpdateLog ("Setup exit $exit" + $(if ($err) { " ($err)" } else { '' }))
}

# 2. result.json
$result = [ordered]@{ version = $Version; from = $From; exit = $exit; at = (Get-Date).ToUniversalTime().ToString('o'); log = $log }
if ($err) { $result.error = $err }
try { Write-JsonFile (Join-Path $updates 'result.json') $result } catch { }
try { [IO.File]::Delete($pending) } catch { }

# 3. Ortoo, unless one runs on this data folder (not known: started).
# port.txt's pid (0: none).
function Get-PortPid {
    $f = Join-Path $Data 'port.txt'
    if (-not (Test-Path -LiteralPath $f)) { return 0 }
    $parts = ([IO.File]::ReadAllText($f)).Trim() -split '\s+'
    $id = 0
    if ($parts.Count -lt 2 -or -not [int]::TryParse($parts[1], [ref]$id)) { return 0 }
    return $id
}
function Test-OrtooRunning([int]$id) {
    if ($id -le 0) { return $false }
    $proc = Get-Process -Id $id -ErrorAction SilentlyContinue
    return [bool]($proc -and $proc.ProcessName -eq 'node')
}
# The lock is not needed for Start (it refuses a second Ortoo itself): a launcher started late finds
# the update done (version.txt) and runs no Setup.
$lock.Close()
$running = $false
$id = 0
$why = 'no Ortoo running'
try {
    $id = Get-PortPid
    if ($id -gt 0) { $why = "pid $id is not an Ortoo running" }
    $running = Test-OrtooRunning $id
} catch { $running = $false; $why = "not known whether an Ortoo runs ($($_.Exception.Message))" }
if (-not $running) {
    Write-UpdateLog "${why}: Ortoo started"
    $start = Join-Path $App 'bin\ortoo-start.ps1'
    $ps = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
    # An older Start (the old install, after a failed update) has no -KeepModemOff. Its param block is
    # not an advanced one, so it would only ignore it; given only to a Start that names it all the
    # same, in case a later Start gets [CmdletBinding()] (that one would refuse an unknown switch).
    $keep = @()
    try { if ([IO.File]::ReadAllText($start).Contains('KeepModemOff')) { $keep = @('-KeepModemOff') } } catch { }
    & $ps -NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File $start -NoBrowser -NoPageBox -Answer no @keep | Out-Null
} else {
    Write-UpdateLog "Ortoo runs on this data folder (pid $id): not started"
}
exit 0
