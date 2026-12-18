# ortoo-update.ps1 - runs an update's Setup.exe for Ortoo (Help > Check for updates..., Install).
# Ortoo downloads the Setup.exe, checks its SHA-256, copies this script to <data>\updates (Setup
# replaces {app}\bin while it runs) and starts it outside its own job, hidden, with ORTOO_SETTINGS
# naming <data>\settings.json:
#
#   powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "<data>\updates\ortoo-update.ps1"
#       -Setup "<data>\updates\Ortoo-<v>-Setup.exe" -Version "<v>" -Data "<data>" -App "<app>" -From "<old v>"
#
# One at a time: a second launcher (started late, after Install again) exits 0 at once and leaves
# Setup and result.json to the first (<data>\updates\update.lock, held while it runs).
# 0. Writes <data>\updates\pending.json { version, from, at } (Setup may stop and restart the old
#    Ortoo before step 2: that Ortoo waits for result.json).
# 1. Runs Setup /VERYSILENT /SUPPRESSMSGBOXES /NORESTART /LOG="<data>\updates\setup-<v>.log"
#    /DATADIR="<data>" (a test build's data folder; a release's is always %LOCALAPPDATA%\Ortoo and it
#    ignores /DATADIR) and waits for it. Setup stops this station's Ortoo first (the old install's Stop). A silent Setup
#    never starts the new Ortoo; when it fails after its Stop, it starts the old one again.
# 2. Writes <data>\updates\result.json { version, from, exit, at, log } (UTF-8, no BOM; "error"
#    too when Setup could not be run: exit -1), then deletes pending.json. The Ortoo that starts
#    next reads it: one line.
# 3. Starts Ortoo (<app>\bin\ortoo-start.ps1 -NoBrowser -NoPageBox -Answer no), but only if none
#    runs on this data folder (port.txt's pid alive and a node process): after a failed update the
#    old Ortoo may be running again, and a second one is never started. When that can't be told
#    (port.txt unreadable), or result.json could not be written, Ortoo is started all the same.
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

# One launcher at a time.
try { $lock = [IO.File]::Open((Join-Path $updates 'update.lock'), 'OpenOrCreate', 'ReadWrite', 'None') } catch { exit 0 }

# 0. pending.json
try {
    Write-JsonFile $pending ([ordered]@{ version = $Version; from = $From; at = (Get-Date).ToUniversalTime().ToString('o') })
} catch { }

# 1. Setup, silent. Not Start-Process -Wait: it also waits for every process Setup starts (an old
# Ortoo started again would hold it).
$exit = -1
$err = $null
try {
    $p = Start-Process -FilePath $Setup -ArgumentList @('/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART', "/LOG=`"$log`"", "/DATADIR=`"$Data`"") -WindowStyle Hidden -PassThru
    $null = $p.Handle # keeps the exit code readable after the process ends
    $p.WaitForExit()
    $exit = $p.ExitCode
} catch {
    $err = $_.Exception.Message
}

# 2. result.json
$result = [ordered]@{ version = $Version; from = $From; exit = $exit; at = (Get-Date).ToUniversalTime().ToString('o'); log = $log }
if ($err) { $result.error = $err }
try { Write-JsonFile (Join-Path $updates 'result.json') $result } catch { }
try { [IO.File]::Delete($pending) } catch { }

# 3. Ortoo, unless one runs on this data folder (not known: started).
function Test-OrtooRunning {
    $f = Join-Path $Data 'port.txt'
    if (-not (Test-Path -LiteralPath $f)) { return $false }
    $parts = ([IO.File]::ReadAllText($f)).Trim() -split '\s+'
    $id = 0
    if ($parts.Count -lt 2 -or -not [int]::TryParse($parts[1], [ref]$id)) { return $false }
    $proc = Get-Process -Id $id -ErrorAction SilentlyContinue
    return [bool]($proc -and $proc.ProcessName -eq 'node')
}
$running = $false
try { $running = Test-OrtooRunning } catch { $running = $false }
if (-not $running) {
    $start = Join-Path $App 'bin\ortoo-start.ps1'
    $ps = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
    & $ps -NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File $start -NoBrowser -NoPageBox -Answer no | Out-Null
}
$lock.Close()
exit 0
