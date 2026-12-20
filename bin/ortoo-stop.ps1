# ortoo-stop.ps1 - "Stop Ortoo": stops what "Start Ortoo" started, the same way as Ctrl+C in each
# window: Ortoo first (it ends a link with DISCONNECT and saves Deliveries, the relay queue and its
# debug log), then the modem (it releases PTT itself and exits).
#
#   powershell -NoProfile -ExecutionPolicy Bypass -File ortoo-stop.ps1 [-Quiet] [-ShowText]
#       [-BoxUnlessClean]
#
# Each one gets a real console Ctrl+C and 5 seconds to end. Only a process still running after that
# is ended by force; for the modem that comes with a warning, because a modem ended by force can't
# release PTT (a CM108 / AIOC interface can stay keyed). A modem the Ctrl+C can't reach at all is
# never ended by force: the operator is told to press Ctrl+C in its window.
# What it stops: the processes in the data folder's run.json, while they are still the same
# processes. Without a usable run.json: the Ortoo named by the data folder's port.txt (that pid
# listening on that port and running this layout's server.js) and this layout's vardefm.exe
# listening on station.json's cmdPort. Nothing else. The USB-stick bundle's Ortoo or modem is only
# reported; in the installed layout, a node.exe / vardefm.exe of this install still running at the
# end is reported too, and the exit code is then 2 (an installer must not go on).
# The report goes to the output, then one plain line, "SUMMARY: <what happened>"
# (Get-OrtooStopSummary), and both to <data>\stop.log (its last 200 lines kept). Without -Quiet a
# message box shows the summary; after a stop that did not go cleanly (exit 1 / 2) also the report
# and "Details: <data>\stop.log". -ShowText prints the box's text, each line as "BOX: <line>".
# -BoxUnlessClean (Ortoo's Settings > Stop Ortoo...: nobody may be looking): no box, and no BOX:
# lines, after a clean stop (exit 0); the box as usual after exit 1 / 2. The box is top-most (an
# owner form that is TopMost, as Setup's and Start's), so it does not open behind the browser.
# Exit code: 0 stopped by Ctrl+C (or nothing was running), 1 something had to be ended by force,
# 2 something could not be stopped (or Stop itself failed).

param([switch]$Quiet, [switch]$ShowText, [switch]$BoxUnlessClean)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'ortoo-common.ps1')
Set-OrtooUtf8Output

$report = New-Object 'System.Collections.Generic.List[string]'
function Say([string]$Line) { $report.Add($Line); [Console]::Out.WriteLine($Line) }   # not the pipeline: functions here return codes

# What happened to each (Get-OrtooStopSummary's words), for the summary.
$outcome = @{ ortoo = 'none'; modem = 'none' }
$leftover = $false
$bundle = $false
$failed = ''

function Show-Report([int]$Code, [string]$LogFile) {
    $details = @($report)
    $summary = Get-OrtooStopSummary -Ortoo $outcome.ortoo -Modem $outcome.modem -Leftover:$leftover -Bundle:$bundle -Failed $failed
    [Console]::Out.WriteLine("SUMMARY: $summary")
    if ($LogFile) { Add-OrtooStopLog $LogFile $Code $summary $details }
    if ($BoxUnlessClean -and $Code -eq 0) { return }
    $text = Get-OrtooStopBoxText -Summary $summary -Code $Code -Details $details -LogPath $LogFile
    if ($ShowText) { foreach ($l in ($text -split "`r`n")) { [Console]::Out.WriteLine("BOX: $l") } }
    if ($Quiet) { return }
    try {
        Add-Type -AssemblyName System.Windows.Forms
        $icon = if ($Code -eq 0) { 'Information' } else { 'Warning' }
        $owner = New-Object Windows.Forms.Form -Property @{ TopMost = $true; ShowInTaskbar = $false; Opacity = 0 }
        $owner.Show()
        try { [void][Windows.Forms.MessageBox]::Show($owner, $text, 'Stop Ortoo', 'OK', $icon) } finally { $owner.Dispose() }
    } catch { }
}

# Ctrl+C, 5 s, then by force. Returns 0 / 1 / 2 as the exit code.
function Stop-OrtooProcess([string]$Role, $Proc, [string]$Found) {
    $id = $Proc.Id
    $null = $Proc.Handle   # keeps the exit code readable, and the pid ours, until we are done
    $why = Send-OrtooCtrlC $id
    if ($why -and $Role -eq 'modem') {
        # Ended by force it could not release PTT: leave it to the operator.
        Say ("modem pid {0} ({1}): Ctrl+C could not be sent ({2}); left running. Press Ctrl+C in the modem window (ending it by force could leave the radio transmitting)." -f $id, $Found, $why)
        $outcome[$Role] = 'unreachable'
        return 2
    }
    $sent = if ($why) { "Ctrl+C could not be sent ($why)" } else { 'Ctrl+C sent' }
    # Send-OrtooCtrlC returns the moment the event is out: the time from here, in ms (most programs
    # end within a few ms), and the moment itself in UTC, as ortoo-debug.log and the modem log write it;
    # no time when no Ctrl+C went out ($why).
    $at = if ($why) { '' } else { ' (Ctrl+C at ' + [DateTime]::UtcNow.ToString('HH:mm:ss.fff', [Globalization.CultureInfo]::InvariantCulture) + 'Z)' }
    $watch = [Diagnostics.Stopwatch]::StartNew()
    if ($Proc.WaitForExit(5000)) {
        Say ("{0} pid {1} ({2}): {3}; exited (code {4}) after {5} ms{6}" -f $Role, $id, $Found, $sent, $Proc.ExitCode, [long]$watch.ElapsedMilliseconds, $at)
        # "released PTT" only for a modem that exited 0 (vardefm's own Ctrl+C exit); the exit code stays 0.
        $outcome[$Role] = if ($Role -eq 'modem' -and $Proc.ExitCode -ne 0) { 'exited' } else { 'ctrlc' }
        return 0
    }
    try { Stop-Process -Id $id -Force } catch { }
    $gone = $Proc.WaitForExit(3000)
    Say ("{0} pid {1} ({2}): {3}; still running after 5 s: {4}{5}" -f $Role, $id, $Found, $sent, $(if ($gone) { 'killed' } else { 'could NOT be ended' }), $at)
    $outcome[$Role] = if ($gone) { 'killed' } else { 'failed' }
    if ($Role -eq 'modem') {
        Say 'WARNING: the modem did not stop by itself and was ended by force. Check the radio is NOT transmitting. CM108 / AIOC interface: unplug its USB plug to release PTT.'
    }
    if ($gone) { 1 } else { 2 }
}

# Without run.json: Ortoo by port.txt, if that pid listens on that port and runs this layout's server.js.
function Find-OrtooByPortFile($Paths) {
    $pf = Read-OrtooPortFile $Paths
    if (-not $pf) { return $null }
    $w = Get-CimInstance Win32_Process -Filter "ProcessId=$($pf.Pid)" -ErrorAction SilentlyContinue
    if (-not $w -or $w.Name -ne 'node.exe' -or -not $w.CommandLine -or
        $w.CommandLine.IndexOf($Paths.Server, [StringComparison]::OrdinalIgnoreCase) -lt 0) { return $null }
    if (-not (Test-OrtooListening $pf.Port $pf.Pid)) { return $null }
    Get-Process -Id $pf.Pid -ErrorAction SilentlyContinue
}

# Without run.json: this layout's vardefm.exe (Get-OrtooPaths: installed {app}\modem, or the dev
# checkout's choice) listening on station.json's cmdPort. Never another build or a bundle's.
function Find-ModemByStation($Paths) {
    if (-not $Paths.Vardefm) { return $null }
    $f = Join-Path $Paths.DataDir 'station.json'
    try { $st = ([IO.File]::ReadAllText($f) -replace '^\uFEFF', '') | ConvertFrom-Json } catch { return $null }
    $port = 0
    if (-not $st -or -not [int]::TryParse([string]$st.cmdPort, [ref]$port) -or $port -le 0) { return $null }
    $owners = Get-OrtooPortOwners $port
    foreach ($id in $owners) {
        $exe = Get-OrtooExePath $id
        if ($exe -and [string]::Equals($exe, $Paths.Vardefm, [StringComparison]::OrdinalIgnoreCase)) {
            return Get-Process -Id $id -ErrorAction SilentlyContinue
        }
    }
    $null
}

$code = 0
$stopLog = ''
try {
    $paths = Get-OrtooPaths
    if ([IO.Directory]::Exists($paths.DataDir)) { $stopLog = Join-Path $paths.DataDir 'stop.log' }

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
    $pf = Read-OrtooPortFile $paths
    if ($pf -and -not (Get-Process -Id $pf.Pid -ErrorAction SilentlyContinue)) {
        try { Remove-Item -LiteralPath $pf.File -Force } catch { }
    }

    # Installed layout: anything of this install still running now was not stopped (another data
    # folder's, or one Stop could not find): say so, and never report success.
    if ($paths.Layout -eq 'installed') {
        $mine = @($paths.Node, $paths.Vardefm) | Where-Object { $_ }
        Get-CimInstance Win32_Process -Filter "Name='node.exe' OR Name='vardefm.exe'" -ErrorAction SilentlyContinue |
            Where-Object { $exe = $_.ExecutablePath; $exe -and ($mine | Where-Object { [string]::Equals($_, $exe, [StringComparison]::OrdinalIgnoreCase) }) } |
            ForEach-Object {
                Say ("Still running, not stopped: {0} pid {1} ({2}). It was not started by Start Ortoo for this data folder: stop it with Ctrl+C in its window." -f $(if ($_.Name -eq 'node.exe') { 'Ortoo' } else { 'modem' }), $_.ProcessId, $_.ExecutablePath)
                $script:leftover = $true
                $code = 2
            }
    }

    # The USB-stick bundle (DECISIONS 2b #8): reported, never stopped.
    Get-CimInstance Win32_Process -Filter "Name='vardefm.exe' OR Name='node.exe'" -ErrorAction SilentlyContinue |
        Where-Object { ([string]$_.ExecutablePath -match '\\OrtooBundle\\') -or ([string]$_.CommandLine -match '\\OrtooBundle\\') } |
        ForEach-Object {
            Say ("Not stopped: the USB-stick bundle's {0} (pid {1}) is running; stop it with Ctrl+C in its own window." -f $(if ($_.Name -eq 'node.exe') { 'Ortoo' } else { 'modem' }), $_.ProcessId)
            $script:bundle = $true
        }
} catch {
    Say "Stop Ortoo failed: $($_.Exception.Message)"
    $failed = $_.Exception.Message
    $code = 2
}

Show-Report $code $stopLog
exit $code
