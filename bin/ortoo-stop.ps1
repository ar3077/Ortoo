# ortoo-stop.ps1 - "Stop Ortoo": stops what "Start Ortoo" started, the same way as Ctrl+C in each
# window: Ortoo first (it ends a link with DISCONNECT and saves Deliveries, the relay queue and its
# debug log), then the modem (it releases PTT itself and exits).
#
#   powershell -NoProfile -ExecutionPolicy Bypass -File ortoo-stop.ps1 [-Quiet]
#
# Each one gets a real console Ctrl+C and 5 seconds to end. Only a process still running after that
# is ended by force; for the modem that comes with a warning, because a modem ended by force can't
# release PTT (a CM108 / AIOC interface can stay keyed).
# What it stops: the processes in the data folder's run.json, while they are still the same
# processes. Without a usable run.json: the Ortoo named by the data folder's port.txt (running this
# layout's server.js) and the modem listening on station.json's cmdPort. Nothing else; the USB-stick
# bundle's Ortoo or modem is only reported.
# The report goes to the output; without -Quiet it is also shown in a message box.
# Exit code: 0 stopped by Ctrl+C (or nothing was running), 1 something had to be ended by force,
# 2 something could not be stopped.

param([switch]$Quiet)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'ortoo-common.ps1')

$report = New-Object 'System.Collections.Generic.List[string]'
function Say([string]$Line) { $report.Add($Line); [Console]::Out.WriteLine($Line) }   # not the pipeline: functions here return codes

function Show-Report([int]$Code) {
    if ($Quiet) { return }
    Add-Type -AssemblyName System.Windows.Forms
    $icon = if ($Code -eq 0) { 'Information' } else { 'Warning' }
    [void][Windows.Forms.MessageBox]::Show(($report -join "`r`n"), 'Stop Ortoo', 'OK', $icon)
}

# Ctrl+C, 5 s, then by force. Returns 0 / 1 / 2 as the exit code.
function Stop-OrtooProcess([string]$Role, $Proc, [string]$Found) {
    $id = $Proc.Id
    $null = $Proc.Handle   # keeps the exit code readable after the process has gone
    $why = Send-OrtooCtrlC $id
    $sent = if ($why) { "Ctrl+C could not be sent ($why)" } else { 'Ctrl+C sent' }
    $t0 = Get-Date
    if ($Proc.WaitForExit(5000)) {
        Say ("{0} pid {1} ({2}): {3}; exited (code {4}) after {5:N1} s" -f $Role, $id, $Found, $sent, $Proc.ExitCode, ((Get-Date) - $t0).TotalSeconds)
        return 0
    }
    try { Stop-Process -Id $id -Force } catch { }
    $gone = $Proc.WaitForExit(3000)
    Say ("{0} pid {1} ({2}): {3}; still running after 5 s: {4}" -f $Role, $id, $Found, $sent, $(if ($gone) { 'killed' } else { 'could NOT be ended' }))
    if ($Role -eq 'modem') {
        Say 'WARNING: the modem did not stop by itself and was ended by force. Check the radio is NOT transmitting. CM108 / AIOC interface: unplug its USB plug to release PTT.'
    }
    if ($gone) { 1 } else { 2 }
}

# Without run.json: Ortoo by port.txt ("<port> <pid>"), if that pid runs this layout's server.js.
function Find-OrtooByPortFile($Paths) {
    $f = Join-Path $Paths.DataDir 'port.txt'
    if (-not (Test-Path -LiteralPath $f -PathType Leaf)) { return $null }
    if ((Get-Content -LiteralPath $f -TotalCount 1) -notmatch '^\d+ (\d+)\s*$') { return $null }
    $id = [int]$Matches[1]
    $w = Get-CimInstance Win32_Process -Filter "ProcessId=$id" -ErrorAction SilentlyContinue
    if (-not $w -or $w.Name -ne 'node.exe' -or -not $w.CommandLine -or
        $w.CommandLine.IndexOf($Paths.Server, [StringComparison]::OrdinalIgnoreCase) -lt 0) { return $null }
    Get-Process -Id $id -ErrorAction SilentlyContinue
}

# Without run.json: the vardefm.exe listening on station.json's cmdPort (the installed layout's own
# modem\vardefm.exe only; never a USB-stick bundle's).
function Find-ModemByStation($Paths) {
    $f = Join-Path $Paths.DataDir 'station.json'
    if (-not (Test-Path -LiteralPath $f -PathType Leaf)) { return $null }
    try { $st = ([IO.File]::ReadAllText($f) -replace '^\uFEFF', '') | ConvertFrom-Json } catch { return $null }
    $port = 0
    if (-not $st -or -not [int]::TryParse([string]$st.cmdPort, [ref]$port) -or $port -le 0) { return $null }
    $owners = @(Get-NetTCPConnection -State Listen -LocalPort $port -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess -Unique)
    foreach ($id in $owners) {
        $p = Get-Process -Id $id -ErrorAction SilentlyContinue
        if (-not $p -or $p.ProcessName -ne 'vardefm' -or -not $p.Path) { continue }
        if ($p.Path -match '\\OrtooBundle\\') { continue }
        if ($Paths.Layout -eq 'installed' -and -not [string]::Equals($p.Path, $Paths.Vardefm, [StringComparison]::OrdinalIgnoreCase)) { continue }
        return $p
    }
    $null
}

$code = 0
try {
    $paths = Get-OrtooPaths
} catch {
    Say "Stop Ortoo: $($_.Exception.Message)"
    Show-Report 2
    exit 2
}

$run = Read-OrtooRun $paths
if ($OrtooRunError) { Say $OrtooRunError }
$targets = @()
foreach ($role in 'ortoo', 'modem') {
    $found = $null
    $entry = if ($run) { $run.$role } else { $null }
    $r = Resolve-OrtooRunEntry $entry
    if ($r -and $r.State -eq 'running') {
        $found = [pscustomobject]@{ Role = $role; Proc = $r.Process; How = 'run.json' }
    } elseif ($r) {
        Say ("{0} pid {1} (run.json): {2}; left alone" -f $role, $r.Pid, $(if ($r.State -eq 'gone') { 'not running' } else { "that pid is another process now ($($r.Why))" }))
    }
    if (-not $found) {
        $p = if ($role -eq 'ortoo') { Find-OrtooByPortFile $paths } else { Find-ModemByStation $paths }
        if ($p) { $found = [pscustomobject]@{ Role = $role; Proc = $p; How = $(if ($role -eq 'ortoo') { 'port.txt' } else { 'station.json cmdPort' }) } }
    }
    if ($found) { $targets += $found }
}

if (-not $targets) { Say 'Ortoo is not running.' }
foreach ($t in $targets) {   # Ortoo first, then the modem
    $c = Stop-OrtooProcess $t.Role $t.Proc $t.How
    if ($c -gt $code) { $code = $c }
}

if ($code -lt 2) { Remove-OrtooRun $paths }
# A port.txt left by an Ortoo that was ended by force (Ortoo removes its own on Ctrl+C).
$pf = Join-Path $paths.DataDir 'port.txt'
if ((Test-Path -LiteralPath $pf -PathType Leaf) -and (Get-Content -LiteralPath $pf -TotalCount 1) -match '^\d+ (\d+)\s*$' -and
    -not (Get-Process -Id ([int]$Matches[1]) -ErrorAction SilentlyContinue)) {
    Remove-Item -LiteralPath $pf -Force
}

# The USB-stick bundle (DECISIONS 2b #8): reported, never stopped.
$stopped = @($targets | ForEach-Object { $_.Proc.Id })
Get-CimInstance Win32_Process -Filter "Name='vardefm.exe' OR Name='node.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $stopped -notcontains $_.ProcessId -and (([string]$_.ExecutablePath -match '\\OrtooBundle\\') -or ([string]$_.CommandLine -match '\\OrtooBundle\\')) } |
    ForEach-Object { Say ("Not stopped: the USB-stick bundle's {0} (pid {1}) is running; stop it with Ctrl+C in its own window." -f $(if ($_.Name -eq 'node.exe') { 'Ortoo' } else { 'modem' }), $_.ProcessId) }

Show-Report $code
exit $code
