# ortoo-modem.ps1 - Modem off V1: turns this station's modem off or on while Ortoo keeps running.
# Ortoo's server runs it (Settings > Stop Ortoo... > "Modem off only"; "Turn modem on") outside its
# job, hidden, as it runs Stop:
#
#   powershell -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File ortoo-modem.ps1 -Off|-On -Id <id>
#       [-Timeout <s>] [-MutexWait <s>] [-StartBy <s>]
#
# (review F2) It keeps inside the server's wait (30 s off, 60 s on): Start's mutex -MutexWait s at most
# (10), and -On starts no modem after -StartBy s from its start (35), then -Timeout s (20) for it to listen.
#
# -Off: the modem run.json names, stopped exactly as Stop Ortoo stops it (Stop-OrtooRunProcess): a
#   real Ctrl+C (vardefm releases PTT and exits) and 5 s; still running then, it is ended by force,
#   with the warning (a CM108 / AIOC interface can stay keyed). A modem the Ctrl+C can't reach is
#   never ended by force: "Press Ctrl+C in the modem window", and it counts as still on (exit 2).
#   run.json then names Ortoo only. The report goes to stop.log, as Stop's does ("Modem off: ...").
# -On: the modem as Start Ortoo starts it: one at a time with Start (its named mutex); Ortoo must
#   be the one run.json names; its ports (station.json's cmdPort, cmdPort + 1, kissPort) free, else
#   the program holding one is named (such as VARAFM.exe); "vardefm devices" must list the station's
#   sound devices and PTT port; then run-modem.ps1 in its own console (conhost, minimized), until the
#   modem listens on cmdPort. run.json gets it beside Ortoo. A modem that stops at once: the reason
#   from its log (logs\modem-*.txt), such as a PTT COM port another program holds. A modem that does
#   not listen in time is stopped again (as -Off), so nothing runs that Ortoo counts as off. (review F3)
#   Ortoo ended meanwhile (a Stop from the Start menu, which does not wait for this script): the
#   modem is stopped again, so none runs without Ortoo.
# The result: <data>\modem-power.json {id, op, code, summary, details, at} (UTF-8, no BOM), which
# Ortoo waits for (id: its request's), and the same lines on the output.
# Exit code (and code): -Off 0 stopped by Ctrl+C (or none was running), 1 ended by force, 2 still
# running, or run.json could not be read (the modem not found), or this script failed; -On 0 the modem is on, 1 not started (the reason in summary),
# 2 this script failed.

param([switch]$Off, [switch]$On, [string]$Id = '', [int]$Timeout = 20, [int]$MutexWait = 10, [int]$StartBy = 35)
$began = Get-Date

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'ortoo-common.ps1')
Set-OrtooUtf8Output

$report = New-Object 'System.Collections.Generic.List[string]'
function Say([string]$Line) { $report.Add($Line); [Console]::Out.WriteLine($Line) }   # not the pipeline: functions here return results

$op = if ($On) { 'on' } else { 'off' }
$code = 2
$summary = ''
$paths = $null

function New-Result([int]$Code, [string]$Summary) { [pscustomobject]@{ Code = $Code; Summary = $Summary } }

# Ortoo's entry and the modem's, from run.json.
function Get-RunState {
    $run = Read-OrtooRun $paths
    if ($OrtooRunError) { Say $OrtooRunError }
    $o = Resolve-OrtooRunEntry $(if ($run) { $run.ortoo } else { $null })
    $m = Resolve-OrtooRunEntry $(if ($run) { $run.modem } else { $null })
    [pscustomobject]@{
        Ortoo = $(if ($o -and $o.State -eq 'running') { $o.Process } else { $null })
        Modem = $(if ($m -and $m.State -eq 'running') { $m.Process } else { $null })
        ModemEntry = $m
        OrtooEntry = $o
        Run = $run
        RunError = [bool]$OrtooRunError
    }
}

# run.json with Ortoo only (no modem, no station block). (round 2, review F6) Never removed while
# Ortoo may run: an Ortoo entry that does not resolve (another start time or program, as after a
# clock change) is kept as it was, and a run.json that cannot be read is left alone; removed only
# when it names no Ortoo, or one that is gone.
function Write-RunWithoutModem($State) {
    if ($State.Ortoo) { Write-OrtooRun $paths @{ ortoo = $State.Ortoo; modem = $null }; return }
    if ($State.RunError) { Say 'run.json left as it is (it could not be read)'; return }
    $e = $State.OrtooEntry
    if ($e -and $e.State -ne 'gone') {
        Say "run.json: Ortoo's entry (pid $($e.Pid): $($e.Why)) kept as it was"
        $keep = [ordered]@{ ortoo = $State.Run.ortoo }
        Write-OrtooFile (Get-OrtooRunPath $paths) ($keep | ConvertTo-Json -Depth 3)
        return
    }
    Remove-OrtooRun $paths
}

# The modem turned off. Returns New-Result.
function Stop-Modem($State) {
    # (0.1.9, review R1) run.json unreadable: the modem cannot be found, and may still run. Never "not
    # running"; exit 2, so Ortoo counts it as still on. run.json is left as it is.
    if ($State.RunError) {
        Say 'run.json left as it is (it could not be read)'
        return (New-Result 2 (Get-OrtooModemOffSummary 'unreadable'))
    }
    if (-not $State.Modem) {
        $e = $State.ModemEntry
        if ($e) { Say ("modem pid {0} (run.json): {1}; left alone" -f $e.Pid, $(if ($e.State -eq 'gone') { 'not running' } else { "that pid is another process now ($($e.Why))" })) }
        Write-RunWithoutModem $State
        return (New-Result 0 (Get-OrtooModemOffSummary 'none'))
    }
    $r = Stop-OrtooRunProcess 'modem' $State.Modem 'run.json' ${function:Say}
    if ($r.Code -lt 2) { Write-RunWithoutModem $State }
    New-Result $r.Code (Get-OrtooModemOffSummary $r.Outcome)
}

# Why a modem started at Since stopped: its newest log since then (run-modem.ps1 writes it).
function Get-ModemStopReason([DateTime]$Since) {
    $dir = Join-Path $paths.DataDir 'logs'
    $f = Get-ChildItem -LiteralPath $dir -Filter 'modem-*.txt' -ErrorAction SilentlyContinue |
        Where-Object { $_.LastWriteTime -ge $Since.AddSeconds(-2) } | Sort-Object LastWriteTime | Select-Object -Last 1
    if (-not $f) { return '' }
    try { Get-OrtooModemLogReason ([IO.File]::ReadAllLines($f.FullName)) } catch { '' }
}

# The modem turned on. Returns New-Result.
function Start-Modem($State) {
    if (-not $State.Ortoo) {
        return (New-Result 1 'Ortoo is not running from Start Ortoo (run.json does not name it): start the modem with Start Ortoo.')
    }
    if ($State.Modem) { Say "modem pid $($State.Modem.Id): already running"; return (New-Result 0 'The modem is on.') }
    if (-not $paths.Vardefm) { return (New-Result 1 "vardefm.exe was not found ($($paths.Layout) layout, $($paths.Root)).") }
    $read = Read-OrtooStation $paths
    if ($read.Error) { return (New-Result 1 "$($read.Error)") }
    $b = Get-OrtooBundleProcesses | Select-Object -First 1
    if ($b) {
        $what = if ($b.Name -eq 'node.exe') { 'Ortoo' } else { 'modem' }
        return (New-Result 1 "the USB-stick bundle's $what is running ($(Get-OrtooProcessLabel $b.ProcessId -NoPid)). Stop it with Ctrl+C in its window first.")
    }
    $digiWhy = Get-OrtooDigiProblem $read.Station (Get-OrtooCallsign $paths)
    if ($digiWhy) { return (New-Result 1 "$digiWhy") }
    foreach ($p in (Get-OrtooModemPorts $read.Station)) {
        $owners = Get-OrtooPortOwners $p.Port
        if ($owners) {
            $who = ($owners | ForEach-Object { Get-OrtooProcessLabel $_ }) -join '; '
            $whoBox = ($owners | ForEach-Object { Get-OrtooProcessLabel $_ -NoPid }) -join '; '
            Say "Port $($p.Port), $($p.What), is in use by $who."
            return (New-Result 1 "port $($p.Port), which the modem needs, is in use by $whoBox. Close that program, then turn the modem on again.")
        }
    }
    $dev = Get-OrtooDevices $paths.Vardefm
    if ($dev.Error) { return (New-Result 1 "the modem's device list could not be read. $($dev.Error)") }
    $chk = Test-OrtooStationDevices $read.Station $dev
    $missing = @($chk.Missing)
    $renamed = @($chk.Renamed)
    if ($missing.Count) {
        $portsNow = if ($chk.PortMissing) { " COM ports now: $(Get-OrtooSerialPortsText @($dev.Serial) (Get-OrtooSerialNames))." } else { '' }
        return (New-Result 1 ("the radio interface is not plugged in, or Windows gave it a new name. Not found: $($missing -join '; ').$portsNow " +
            'Plug it into the same USB port as before, or run Ortoo Station Setup to choose it again.'))
    }
    if ($renamed.Count) {
        $list = ($renamed | ForEach-Object { "$($_.What): '$($_.Was)' is now '$($_.Now)'" }) -join '; '
        return (New-Result 1 "Windows gave the radio interface a new name ($list). Stop Ortoo, then Start Ortoo: Start offers to save the new name.")
    }

    # (review F2) Not after -StartBy: the server's wait would be over before the modem listens.
    $took = ((Get-Date) - $began).TotalSeconds
    if ($took -ge $StartBy) { return (New-Result 1 "Turn modem on took too long before the modem could start (more than $StartBy s): try again.") }
    if ($State.Ortoo.HasExited) { return (New-Result 1 'Ortoo is not running any more: start the modem with Start Ortoo.') }

    # As Start: the console inherits Ctrl+C on, the data folder, the Documents folder, the same programs.
    $null = Initialize-OrtooConsole
    $null = [OrtooConsole]::CtrlCOn()
    $env:ORTOO_SETTINGS = $paths.Settings
    $env:ORTOO_DOCUMENTS = [Environment]::GetFolderPath('MyDocuments')
    if ($paths.Layout -eq 'dev') { $env:ORTOO_NODE = $paths.Node; $env:ORTOO_VARDEFM = $paths.Vardefm }
    $runStation = Get-OrtooRunStation $read.Station (Get-OrtooCallsign $paths)
    $since = Get-Date
    $m = Start-OrtooConsole 'run-modem.ps1' 'vardefm.exe' $Timeout
    if ($m.Error) {
        $late = Stop-OrtooStartedConsole $m 'vardefm.exe'
        if ($late) {
            # Came up after all: stopped again, so nothing runs that Ortoo counts as off.
            Say "modem pid $($late.Id): came up late (console $($m.Conhost)); stopped again"
            $null = Stop-OrtooRunProcess 'modem' $late 'came up late' ${function:Say}
        }
        return (New-Result 1 "the modem did not start ($($m.Error); console $($m.Conhost)). If its window stayed open, it says why.")
    }
    Say "modem pid $($m.Pid): started (console $($m.Conhost))"
    Write-OrtooRun $paths @{ ortoo = $State.Ortoo; modem = $m.Process } $runStation
    $cmdPort = [int](Get-OrtooStationValue $read.Station 'cmdPort')
    $end = (Get-Date).AddSeconds($Timeout)
    $up = $false
    while (-not $m.Process.HasExited -and (Get-Date) -lt $end) {
        if (Test-OrtooListening $cmdPort $m.Pid) { $up = $true; break }
        Start-Sleep -Milliseconds 200
    }
    # Its audio and PTT may fail just after it listens: a moment more.
    if ($up) { $null = $m.Process.WaitForExit(1500) }
    if ($m.Process.HasExited) {
        Write-RunWithoutModem $State
        $why = Get-ModemStopReason $since
        if ($why) { $why = " $why" }
        return (New-Result 1 "the modem stopped at once (exit code $($m.Process.ExitCode)):$why Its window says why.")
    }
    if (-not $up) {
        Say "the modem does not listen on port $cmdPort after $Timeout s: stopped again"
        $r = Stop-OrtooRunProcess 'modem' $m.Process 'started now' ${function:Say}
        if ($r.Code -lt 2) { Write-RunWithoutModem $State }
        return (New-Result 1 "the modem did not listen on port $cmdPort within $Timeout s and was stopped again. See its window.")
    }
    # (review F3) Ortoo ended while the modem started (Stop does not wait for this script): stopped again.
    if ($State.Ortoo.HasExited) {
        Say "Ortoo pid $($State.Ortoo.Id): ended while the modem started; the modem is stopped again"
        $r = Stop-OrtooRunProcess 'modem' $m.Process 'started now' ${function:Say}
        if ($r.Code -lt 2) {
            Remove-OrtooRun $paths
            return (New-Result 1 'Ortoo stopped while the modem started, so the modem was stopped again.')
        }
        return (New-Result 1 "Ortoo stopped while the modem started, and the modem could not be stopped. $(Get-OrtooModemOffSummary $r.Outcome)")
    }
    New-Result 0 'The modem is on.'
}

$stopLog = ''
try {
    if ($On -eq $Off) { throw 'give -Off or -On.' }
    $paths = Get-OrtooPaths
    if ([IO.Directory]::Exists($paths.DataDir)) { $stopLog = Join-Path $paths.DataDir 'stop.log' }
    # One at a time with Start Ortoo (and another Modem off / Turn modem on) for this data folder.
    $mutex = Get-OrtooStartMutex $paths
    try { $mine = $mutex.WaitOne($MutexWait * 1000) } catch [Threading.AbandonedMutexException] { $mine = $true }
    if (-not $mine) {
        $code = if ($On) { 1 } else { 2 }
        $summary = 'Start Ortoo for this station is busy: try again in a moment.'
    } else {
        try {
            $state = @(Get-RunState)[-1]
            # The last thing each returns is its result (anything a call let out comes before it).
            $res = @($(if ($On) { Start-Modem $state } else { Stop-Modem $state }))[-1]
            $code = [int]$res.Code
            $summary = [string]$res.Summary
        } finally { try { $mutex.ReleaseMutex() } catch { } }
    }
} catch {
    $code = 2
    $summary = "Modem $op failed: $($_.Exception.Message)"
    Say $summary
}

[Console]::Out.WriteLine("SUMMARY: $summary")
$details = [string[]]@($report)
if ($stopLog) { Add-OrtooStopLog $stopLog $code $(if ($On) { "Turn modem on: $summary" } else { "Modem off: $summary" }) $details }
try {
    if ($paths -and [IO.Directory]::Exists($paths.DataDir)) {
        $o = [ordered]@{ id = $Id; op = $op; code = $code; summary = $summary; details = $details; at = [DateTime]::UtcNow.ToString('o') }
        Write-OrtooFile (Join-Path $paths.DataDir 'modem-power.json') ($o | ConvertTo-Json -Depth 3)
    }
} catch { [Console]::Out.WriteLine("modem-power.json was not written: $($_.Exception.Message)") }
exit $code
