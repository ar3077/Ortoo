# ortoo-common.ps1 - shared by ortoo-start.ps1, ortoo-stop.ps1, ortoo-modem.ps1 and ortoo-setup.ps1 (dot-sourced:
#   . (Join-Path $PSScriptRoot 'ortoo-common.ps1')
# ). Windows PowerShell 5.1. Defines functions only; nothing runs when it is loaded.
#
# Layouts (from this folder's parent, the "root"):
#   installed  <root>\app\server.js     node = <root>\node\node.exe, vardefm = <root>\modem\vardefm.exe,
#                                         data folder %LOCALAPPDATA%\Ortoo
#   dev        <root>\server.js         (a checkout of the Ortoo repo) node = ORTOO_NODE or node on PATH,
#                                         vardefm = ORTOO_VARDEFM or the first found of <root>\modem\,
#                                         ..\vardeFM\target\dist\, ..\vardeFM\target\release\, PATH;
#                                         data folder = the repo folder, as when Ortoo is run by hand
# ORTOO_SETTINGS, if set, names the settings file in both layouts; the data folder is its folder.
#
# run.json (in the data folder), written by Start, read and removed by Stop:
#   {"ortoo": {"pid": 1234, "started": "2026-12-04T23:01:02.1234567Z", "exe": "C:\\...\\node.exe"},
#    "modem": {"pid": 1240, "started": "...", "exe": "C:\\...\\vardefm.exe"},
#    "station": {"audioIn": "...", "audioOut": "...", "ptt": "rts:COM5", "txDelay": 0.25, "mode": "narrow"}}
# station (with the modem only): what the modem was started with (Write-OrtooRun), for Ortoo's
# Settings > Station Setup....
# started = the process's StartTime in UTC, round-trip format. An entry counts only while that pid
# is still the process with that start time and exe: a pid Windows has given to another program
# since is never touched.

$OrtooBin = $PSScriptRoot

# Output read by a program (the installer, a test) goes out as UTF-8: Windows PowerShell writes redirected
# output in the OEM code page, which garbles a non-ASCII path (a user profile such as C:\Users\M<u-umlaut>ller).
# Only [Console]::Out is replaced; the console's own code page is left alone.
function Set-OrtooUtf8Output {
    if (-not [Console]::IsOutputRedirected) { return }
    $w = New-Object IO.StreamWriter([Console]::OpenStandardOutput(), (New-Object Text.UTF8Encoding $false))
    $w.AutoFlush = $true
    [Console]::SetOut($w)
}

function Get-OrtooPaths {
    $root = Split-Path -Parent $OrtooBin
    $p = [ordered]@{ Root = $root; Layout = $null; Server = $null; Node = $null; Vardefm = $null; DataDir = $null; Settings = $null }
    $firstFile = { param([string[]]$list) foreach ($f in $list) { if ($f -and (Test-Path -LiteralPath $f -PathType Leaf)) { return [IO.Path]::GetFullPath($f) } }; $null }
    $onPath = { param($name) $c = Get-Command $name -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1; if ($c) { $c.Source } else { $null } }
    if (Test-Path -LiteralPath (Join-Path $root 'app\server.js') -PathType Leaf) {
        $p.Layout = 'installed'
        $p.Server = Join-Path $root 'app\server.js'
        $p.Node = & $firstFile @(Join-Path $root 'node\node.exe')
        $p.Vardefm = & $firstFile @(Join-Path $root 'modem\vardefm.exe')
    } elseif (Test-Path -LiteralPath (Join-Path $root 'server.js') -PathType Leaf) {
        $p.Layout = 'dev'
        $p.Server = Join-Path $root 'server.js'
        $p.Node = & $firstFile @($env:ORTOO_NODE)
        if (-not $p.Node) { $p.Node = & $onPath 'node.exe' }
        $fork = Join-Path (Split-Path -Parent $root) 'vardeFM\target'
        $p.Vardefm = & $firstFile @($env:ORTOO_VARDEFM, (Join-Path $root 'modem\vardefm.exe'),
            (Join-Path $fork 'dist\vardefm.exe'), (Join-Path $fork 'release\vardefm.exe'))
        if (-not $p.Vardefm) { $p.Vardefm = & $onPath 'vardefm.exe' }
    } else {
        throw "Ortoo's files were not found: neither $root\app\server.js nor $root\server.js exists."
    }
    if ($env:ORTOO_SETTINGS) {
        $p.Settings = [IO.Path]::GetFullPath($env:ORTOO_SETTINGS)
        $p.DataDir = Split-Path -Parent $p.Settings
    } else {
        $p.DataDir = if ($p.Layout -eq 'installed') { Join-Path $env:LOCALAPPDATA 'Ortoo' } else { $root }
        $p.Settings = Join-Path $p.DataDir 'settings.json'
    }
    [pscustomobject]$p
}

# A process's exe path, read through CIM: Get-Process's .Path reads the main module, which a 32-bit
# PowerShell (what a 32-bit installer starts as powershell.exe) can't do for a 64-bit node.exe or
# vardefm.exe ($null there).
function Get-OrtooExePath([int]$Id) {
    $w = Get-CimInstance Win32_Process -Filter "ProcessId=$Id" -ErrorAction SilentlyContinue
    if ($w) { $w.ExecutablePath } else { $null }
}

# A process's identity as run.json holds it, or $null (gone, or not readable).
function Get-OrtooProcessStamp([int]$Id) {
    $proc = Get-Process -Id $Id -ErrorAction SilentlyContinue
    if (-not $proc) { return $null }
    try { [pscustomobject]@{ pid = $proc.Id; started = $proc.StartTime.ToUniversalTime().ToString('o'); exe = (Get-OrtooExePath $Id); process = $proc } }
    catch { $null }
}

function Get-OrtooRunPath($Paths) { Join-Path $Paths.DataDir 'run.json' }

# run.json as an object, or $null (missing or not readable: the reason in $script:OrtooRunError).
function Read-OrtooRun($Paths) {
    $script:OrtooRunError = $null
    $f = Get-OrtooRunPath $Paths
    if (-not (Test-Path -LiteralPath $f -PathType Leaf)) { return $null }
    try { return ([IO.File]::ReadAllText($f) -replace '^\uFEFF', '') | ConvertFrom-Json }
    catch { $script:OrtooRunError = "run.json could not be read: $($_.Exception.Message)"; return $null }
}

function Remove-OrtooRun($Paths) {
    $f = Get-OrtooRunPath $Paths
    if (Test-Path -LiteralPath $f) { Remove-Item -LiteralPath $f -Force }
}

# A start time as UTC ticks (a string in round-trip format, or a DateTime: PowerShell 7's
# ConvertFrom-Json turns such strings into dates).
function ConvertTo-OrtooTicks($Value) {
    if ($Value -is [DateTime]) { return $Value.ToUniversalTime().Ticks }
    try { return [DateTime]::Parse([string]$Value, [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::RoundtripKind).ToUniversalTime().Ticks }
    catch { return $null }
}

# One run.json entry checked against the running processes:
#   State 'running' (Process = it), 'gone' (no such pid), 'stale' (the pid is another process now:
#   other start time or exe), or $null for no entry.
function Resolve-OrtooRunEntry($Entry) {
    if (-not $Entry -or -not $Entry.pid) { return $null }
    $id = [int]$Entry.pid
    if (-not (Get-Process -Id $id -ErrorAction SilentlyContinue)) { return [pscustomobject]@{ State = 'gone'; Pid = $id; Process = $null; Why = 'not running' } }
    $now = Get-OrtooProcessStamp $id
    if (-not $now) { return [pscustomobject]@{ State = 'stale'; Pid = $id; Process = $null; Why = 'its start time cannot be read' } }
    $want = ConvertTo-OrtooTicks $Entry.started
    if ($null -eq $want -or $want -ne (ConvertTo-OrtooTicks $now.started)) {
        return [pscustomobject]@{ State = 'stale'; Pid = $id; Process = $null; Why = "started $($now.started), not $($Entry.started)" }
    }
    if (-not $now.exe -or -not $Entry.exe -or -not [string]::Equals([IO.Path]::GetFullPath([string]$Entry.exe), $now.exe, [StringComparison]::OrdinalIgnoreCase)) {
        return [pscustomobject]@{ State = 'stale'; Pid = $id; Process = $null; Why = "it is $($now.exe), not $($Entry.exe)" }
    }
    [pscustomobject]@{ State = 'running'; Pid = $id; Process = $now.process; Why = '' }
}

# A real console Ctrl+C to the console process Id runs in: the same CTRL_C_EVENT as a person pressing
# Ctrl+C in that window, sent to every process on that console (Ortoo: SIGINT; vardefm: releases PTT
# and exits). A process can be attached to one console only, so a hidden helper PowerShell detaches
# from its own, attaches to the target's, ignores the event itself and sends it.
# Returns '' when sent, else the reason.
$OrtooCtrlCSource = @'
using System; using System.Runtime.InteropServices;
public static class OrtooCtrlC {
  [DllImport("kernel32.dll")] static extern bool FreeConsole();
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool AttachConsole(uint pid);
  [DllImport("kernel32.dll")] static extern bool SetConsoleCtrlHandler(IntPtr h, bool add);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool GenerateConsoleCtrlEvent(uint ev, uint group);
  public static int Send(uint pid) {
    FreeConsole();
    SetConsoleCtrlHandler(IntPtr.Zero, true);           // this helper ignores the event itself
    if (!AttachConsole(pid)) return 2;                   // no such process, or it has no console
    bool sent = GenerateConsoleCtrlEvent(0, 0);          // CTRL_C_EVENT to every process on the console
    FreeConsole();
    Console.Out.WriteLine(sent ? "sent" : "failed");     // at once: the caller's wait starts here
    Console.Out.Flush();
    return sent ? 0 : 3;
  }
}
'@

function Send-OrtooCtrlC([int]$Id) {
    $script = "`$ProgressPreference = 'SilentlyContinue'`r`nAdd-Type -TypeDefinition @'`r`n$OrtooCtrlCSource`r`n'@`r`n[Environment]::Exit([OrtooCtrlC]::Send($Id))"
    $si = New-Object Diagnostics.ProcessStartInfo (Get-OrtooPowerShell)
    $si.Arguments = '-NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand ' +
        [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($script))
    $si.UseShellExecute = $false
    $si.CreateNoWindow = $true
    $si.RedirectStandardOutput = $true
    $si.RedirectStandardError = $true   # its PowerShell noise stays out of our report
    try { $h = [Diagnostics.Process]::Start($si) } catch { return "the Ctrl+C helper did not start: $($_.Exception.Message)" }
    # The helper prints "sent" the moment the event is out; its own exit can take seconds more, and
    # the caller's 5 s count must start at the Ctrl+C.
    $null = $h.StandardError.ReadToEndAsync()
    $line = $h.StandardOutput.ReadLineAsync()
    if (-not $line.Wait(30000)) { try { $h.Kill() } catch { }; return 'the Ctrl+C helper did not finish' }
    if ($line.Result -eq 'sent') { return '' }
    $null = $h.WaitForExit(10000)
    switch ($h.ExitCode) {
        0 { '' }   # sent, but the "sent" line was lost
        2 { 'its console could not be reached' }
        3 { 'Windows did not send the Ctrl+C' }
        default { "the Ctrl+C helper failed (exit $($h.ExitCode))" }
    }
}

# Stops one process as Stop Ortoo does (ortoo-stop.ps1; ortoo-modem.ps1 -Off the same way): a real
# Ctrl+C and 5 s to end. Still running then: ended by force, and for the modem a warning (a modem
# ended by force can't release PTT: a CM108 / AIOC interface can stay keyed). A modem the Ctrl+C
# can't reach at all is never ended by force: the operator is told to press Ctrl+C in its window.
# Role: 'ortoo' or 'modem'; Found: how it was found (for the report); Say: a scriptblock that takes
# each report line. Returns Code (0 exited after its Ctrl+C, 1 ended by force, 2 still running) and
# Outcome (Get-OrtooStopSummary's words: ctrlc, exited, killed, failed, unreachable).
function Stop-OrtooRunProcess([string]$Role, $Proc, [string]$Found, [scriptblock]$Say) {
    $id = $Proc.Id
    $null = $Proc.Handle   # keeps the exit code readable, and the pid ours, until we are done
    $why = Send-OrtooCtrlC $id
    if ($why -and $Role -eq 'modem') {
        # Ended by force it could not release PTT: leave it to the operator.
        $null = & $Say ("modem pid {0} ({1}): Ctrl+C could not be sent ({2}); left running. Press Ctrl+C in the modem window (ending it by force could leave the radio transmitting)." -f $id, $Found, $why)
        return [pscustomobject]@{ Code = 2; Outcome = 'unreachable' }
    }
    $sent = if ($why) { "Ctrl+C could not be sent ($why)" } else { 'Ctrl+C sent' }
    # Send-OrtooCtrlC returns the moment the event is out: the time from here, in ms (most programs
    # end within a few ms), and the moment itself in UTC, as ortoo-debug.log and the modem log write it;
    # no time when no Ctrl+C went out ($why).
    $at = if ($why) { '' } else { ' (Ctrl+C at ' + [DateTime]::UtcNow.ToString('HH:mm:ss.fff', [Globalization.CultureInfo]::InvariantCulture) + 'Z)' }
    $watch = [Diagnostics.Stopwatch]::StartNew()
    if ($Proc.WaitForExit(5000)) {
        $null = & $Say ("{0} pid {1} ({2}): {3}; exited (code {4}) after {5} ms{6}" -f $Role, $id, $Found, $sent, $Proc.ExitCode, [long]$watch.ElapsedMilliseconds, $at)
        # "released PTT" only for a modem that exited 0 (vardefm's own Ctrl+C exit); the exit code stays 0.
        $outcome = if ($Role -eq 'modem' -and $Proc.ExitCode -ne 0) { 'exited' } else { 'ctrlc' }
        return [pscustomobject]@{ Code = 0; Outcome = $outcome }
    }
    try { Stop-Process -Id $id -Force } catch { }
    $gone = $Proc.WaitForExit(3000)
    $null = & $Say ("{0} pid {1} ({2}): {3}; still running after 5 s: {4}{5}" -f $Role, $id, $Found, $sent, $(if ($gone) { 'killed' } else { 'could NOT be ended' }), $at)
    if ($Role -eq 'modem') {
        $null = & $Say 'WARNING: the modem did not stop by itself and was ended by force. Check the radio is NOT transmitting. CM108 / AIOC interface: unplug its USB plug to release PTT.'
    }
    if ($gone) { [pscustomobject]@{ Code = 1; Outcome = 'killed' } } else { [pscustomobject]@{ Code = 2; Outcome = 'failed' } }
}

# Modem off's one-line summary (ortoo-modem.ps1 -Off; Ortoo shows it): Modem is Stop-OrtooRunProcess's
# outcome, or 'none' (no modem was running). The same words as Stop's summary for the modem.
function Get-OrtooModemOffSummary([string]$Modem) {
    $check = 'Check the radio is NOT transmitting. CM108 / AIOC interface: unplug its USB plug to release PTT.'
    switch ($Modem) {
        'ctrlc' { 'The modem stopped and released PTT.' }
        'exited' { "The modem ended with an error after its Ctrl+C. $check" }
        'killed' { "The modem had to be ended by force. $check" }
        'failed' { "The modem did not end, even by force. Press Ctrl+C in the modem window. $check" }
        'unreachable' { 'The modem could not be sent its Ctrl+C. Press Ctrl+C in the modem window (ending it by force could leave the radio transmitting).' }
        'unreadable' { 'run.json could not be read, so the modem could not be found: it may still be running. Press Ctrl+C in the modem window.' }
        default { 'The modem was not running.' }
    }
}

# The still running box's words (bin\ortoo-still-running.ps1, -Mode ask). ModemOff (Modem off V1): the
# server passes it while the modem is off: the station is not on the air then.
function Get-OrtooStillText([switch]$ModemOff) {
    if ($ModemOff) { 'Ortoo is still running. The modem is off: your station is not on the air.' }
    else { 'Ortoo is still running, and your station is still on the air.' }
}

# Stop's one-line summary (its box, its "SUMMARY: " line, stop.log). Ortoo / Modem: what happened to
# each: none (not running), ctrlc (exited after its Ctrl+C; the modem: with exit code 0), exited (the
# modem exited after its Ctrl+C with an error code), killed (ended by force), failed (still running
# even after the force), unreachable (no Ctrl+C could be sent, left running: the modem).
# Leftover: something of this install still running that Stop did not start. Bundle: the USB-stick
# bundle's Ortoo or modem is running (reported, not stopped). Failed: Stop itself failed (the reason;
# made one line). "released PTT" only when the modem exited 0 after its Ctrl+C (vardefm releases PTT
# on Ctrl+C); a modem ended by force, or with an error, always gets the check-the-radio sentence,
# whatever else went wrong (the installer's boxes show only this line). ModemWasOff (Modem off V1):
# settings.json "modemOff" was set; with no modem found and Ortoo stopped, "The modem was off." is added.
function Get-OrtooStopSummary([string]$Ortoo = 'none', [string]$Modem = 'none', [switch]$Leftover, [switch]$Bundle, [string]$Failed = '', [switch]$ModemWasOff,
    [switch]$RunUnreadable) {
    $released = 'The modem stopped and released PTT.'
    # (0.1.9 part 2, item 1) run.json not readable and no modem found: one may still run.
    $unread = 'run.json could not be read, so Stop cannot tell whether the modem still runs: press Ctrl+C in the modem window.'
    $check = 'Check the radio is NOT transmitting. CM108 / AIOC interface: unplug its USB plug to release PTT.'
    $modemError = "The modem ended with an error after its Ctrl+C. $check"
    $Failed = ([string]$Failed -replace '\s*[\r\n]+\s*', ' ').Trim()
    $done = ($Ortoo -in 'ctrlc', 'killed', 'none') -and ($Modem -in 'ctrlc', 'exited', 'killed', 'none') -and -not $Leftover
    # Stop failed after what it stopped stopped cleanly: say what happened, then that.
    $after = $Failed -and (($Ortoo -ne 'none') -or ($Modem -ne 'none')) -and ($Ortoo -in 'ctrlc', 'none') -and ($Modem -in 'ctrlc', 'none')
    if ($done -and (-not $Failed -or $after)) {
        if ($Modem -eq 'killed') {
            $who = switch ($Ortoo) { 'ctrlc' { 'Ortoo stopped, but the modem had' } 'killed' { 'Ortoo and the modem had' } default { 'The modem had' } }
            $s = "$who to be ended by force. $check"
        } else {
            $s = switch ($Ortoo) {
                'ctrlc' { 'Ortoo stopped.' }
                'killed' { 'Ortoo had to be ended by force, so it may not have saved its last changes.' }
                default { 'Ortoo was not running.' }
            }
            if ($Modem -eq 'ctrlc') { $s += " $released" } elseif ($Modem -eq 'exited') { $s += " $modemError" }
            elseif ($Modem -eq 'none' -and $RunUnreadable) { $s += " $unread" }
            elseif ($Modem -eq 'none' -and $ModemWasOff -and $Ortoo -ne 'none') { $s += ' The modem was off.' }
        }
        if ($after) { $s += " Stop then failed ($Failed)." }
    } else {
        $why = if ($Failed) {
            "Stop failed ($Failed)."
        } elseif ($Modem -eq 'unreachable') {
            'the modem could not be sent its Ctrl+C. Press Ctrl+C in the modem window (ending it by force could leave the radio transmitting).'
        } elseif ($Modem -eq 'failed') {
            "the modem did not end, even by force. Press Ctrl+C in its window. $check"
        } elseif ($Ortoo -eq 'failed') {
            'it did not end, even by force. Press Ctrl+C in its window.'
        } else {
            'an Ortoo or modem of this install that was not started for this data folder is still running. Press Ctrl+C in its window.'
        }
        $s = "Ortoo could not be stopped: $why"
        if ($Modem -eq 'none' -and $RunUnreadable) { $s += " $unread" }
        if ($Modem -eq 'killed') { $s += " The modem had to be ended by force. $check" } elseif ($Modem -eq 'exited') { $s += " $modemError" }
    }
    if ($Bundle) { $s += " The USB-stick bundle's Ortoo or modem is running and was not stopped: press Ctrl+C in its own window." }
    $s
}

# What Stop's box shows: the summary alone after a clean stop (Code 0); otherwise the summary, a
# blank line, the detail lines and, with a log, a blank line and "Details: <LogPath>".
function Get-OrtooStopBoxText([string]$Summary, [int]$Code, [string[]]$Details, [string]$LogPath) {
    if ($Code -eq 0) { return $Summary }
    $lines = @($Summary, '') + @($Details)
    if ($LogPath) { $lines += @('', "Details: $LogPath") }
    $lines -join "`r`n"
}

# Appends Stop's report to <data>\stop.log ("=== yyyy-MM-dd HH:mm:ss exit N ===", the SUMMARY line,
# the detail lines) and keeps its last 200 lines. Never fails Stop.
function Add-OrtooStopLog([string]$File, [int]$Code, [string]$Summary, [string[]]$Details) {
    try {
        $old = @()
        if ([IO.File]::Exists($File)) { $old = @([IO.File]::ReadAllLines($File)) }
        $head = '=== ' + (Get-Date).ToString('yyyy-MM-dd HH:mm:ss', [Globalization.CultureInfo]::InvariantCulture) + " exit $Code ==="
        $new = @($head, "SUMMARY: $Summary") + @($Details)
        $all = @($old) + $new
        if ($all.Count -gt 200) { $all = $all[($all.Count - 200)..($all.Count - 1)] }
        [IO.File]::WriteAllLines($File, [string[]]$all)
    } catch { }
}

# station.json (in the data folder; written by Station Setup, read by Start and run-modem.ps1):
#   {"version": 1, "audioIn": "...", "audioOut": "...", "ptt": "rts:COM5", "txDelay": 0.25,
#    "mode": "narrow", "cmdPort": 8300, "kissPort": 8100, "digi": false, "txGain": 1.0, "extraArgs": []}
# audioIn / audioOut / ptt are needed; the rest has defaults (txGain absent or null: no --tx-gain;
# digi absent: false). digi true: the modem is a digipeater for settings.json's call sign, taken
# at each start (Get-OrtooModemArgs), so a call sign changed later is never left behind.
# Returns File, Text (as read), Station (parsed) and Error (the reason it can't be used, or $null).
function Read-OrtooStation($Paths) {
    $f = Join-Path $Paths.DataDir 'station.json'
    $r = [pscustomobject]@{ File = $f; Text = $null; Station = $null; Error = $null; NeedsSetup = $false }
    if (-not (Test-Path -LiteralPath $f -PathType Leaf)) {
        $r.Error = "This station is not set up yet ($f is missing). Run Ortoo Station Setup first."
        $r.NeedsSetup = $true
        return $r
    }
    try {
        $r.Text = [IO.File]::ReadAllText($f)
        $r.Station = ($r.Text -replace '^\uFEFF', '') | ConvertFrom-Json
    } catch {
        $r.Error = "$f could not be read ($($_.Exception.Message)): fix it or delete it, then run Ortoo Station Setup."
        return $r
    }
    $missing = @('audioIn', 'audioOut', 'ptt' | Where-Object { -not ([string]$r.Station.$_).Trim() })
    if ($r.Station -isnot [Management.Automation.PSCustomObject]) { $r.Error = "$f does not hold a JSON object: fix it or delete it, then run Ortoo Station Setup."; return $r }
    if ($missing) { $r.Error = "$f has no $($missing -join ', '). Run Ortoo Station Setup first."; $r.NeedsSetup = $true; return $r }
    foreach ($k in 'cmdPort', 'kissPort') {
        $v = $r.Station.$k
        if ($null -eq $v -or ($k -eq 'kissPort' -and [string]$v -eq 'off')) { continue }
        $n = 0
        if (-not [int]::TryParse([string]$v, [ref]$n) -or $n -lt 1 -or $n -gt 65534) { $r.Error = "$f has a bad $k ($v)."; return $r }
    }
    # Numbers as vardefm takes them (a hand edit must fail here, with its name, not in the modem's window).
    $inv = [Globalization.CultureInfo]::InvariantCulture
    $num = { param($v) $d = 0.0; if ([double]::TryParse([string]$v, [Globalization.NumberStyles]::Float, $inv, [ref]$d)) { $d } else { $null } }
    $td = $r.Station.txDelay
    if ($null -ne $td -and [string]$td -ne '') {
        $d = & $num $td
        if ($null -eq $d -or $d -lt 0 -or $d -gt 5) { $r.Error = "$f has a bad txDelay ($td): seconds, such as 0.25."; return $r }
    }
    $tg = $r.Station.txGain
    if ($null -ne $tg -and [string]$tg -ne '') {
        $d = & $num $tg
        if ($null -eq $d -or $d -le 0 -or $d -gt 10) { $r.Error = "$f has a bad txGain ($tg): a number such as 1.0, or null for none."; return $r }
    }
    $mode = $r.Station.mode
    if ($null -ne $mode -and [string]$mode -ne '' -and [string]$mode -notin 'narrow', 'wide') { $r.Error = "$f has a bad mode ($mode): narrow or wide."; return $r }
    $dg = $r.Station.digi
    if ($null -ne $dg -and $dg -isnot [bool]) { $r.Error = "$f has a bad digi ($dg): true or false."; return $r }
    $r
}

# The USB-stick bundle's Ortoo (node.exe) and modem (vardefm.exe) running now (DECISIONS 2b #8:
# never stopped by these scripts; Start refuses while they run).
function Get-OrtooBundleProcesses {
    @(Get-CimInstance Win32_Process -Filter "Name='vardefm.exe' OR Name='node.exe'" -ErrorAction SilentlyContinue |
        Where-Object { ([string]$_.ExecutablePath -match '\\OrtooBundle\\') -or ([string]$_.CommandLine -match '\\OrtooBundle\\') })
}

# Windows PowerShell by its full path (a bare powershell.exe is searched for in the current folder
# first). conhost.exe is 64-bit, so System32 is the real one for it; a 32-bit caller gets SysWOW64's.
function Get-OrtooPowerShell { Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe' }

# A station.json value, or its default.
function Get-OrtooStationValue($Station, [string]$Name) {
    $defaults = @{ mode = 'narrow'; txDelay = 0.25; cmdPort = 8300; kissPort = 8100 }
    $v = $Station.$Name
    if ($null -eq $v -or [string]$v -eq '') { $defaults[$Name] } else { $v }
}

# '' if vardefm takes this call sign for --digi, else why not (without "Not started"). vardefm's rule
# (host.rs valid_call): 3-7 letters and digits, no SSID or -1 to -15 with no leading 0 (its -T / -R
# are not call signs Ortoo takes). Ortoo's own rule (Test-OrtooCallsign) allows -0 to -99.
function Test-OrtooDigiCall([string]$Call) {
    $c = ([string]$Call).Trim()
    if (-not $c -or $c -ieq 'N0CALL') { return "the digipeater needs this station's call sign" }
    if ($c -notmatch '^[A-Za-z0-9]{3,7}(-([1-9]|1[0-5]))?$') { return "the modem takes a digipeater's call sign with no SSID or with -1 to -15, not $($c.ToUpperInvariant())" }
    ''
}

# Station Setup's Save with Digipeater ticked: '' if the modem takes this call sign for --digi, else
# the box's text (Test-OrtooCallsign has taken the call sign already).
function Get-OrtooSetupDigiProblem([string]$Call) {
    $why = Test-OrtooDigiCall $Call
    if ($why) { "Digipeater: $why. Change the call sign, or untick Digipeater." } else { '' }
}

# Station Setup's question at Save for a digipeater on vox ('' for a PTT line). PROTOCOL.md 3.4:
# a repeat goes out 0.2 s after the burst, and --hop-margin does not cover a VOX hang.
function Get-OrtooDigiVoxQuestion([string]$Ptt) {
    if ($Ptt -ine 'vox') { return '' }
    'Digipeater with VOX: the modem repeats 0.2 s after each burst ends, and a VOX that is slow to key up, or still keyed from the last burst (its hang time), spoils the repeats. A PTT line (RTS, DTR or CM108) is better for a digipeater. Save anyway?'
}

# Station Setup's info line when Digipeater is ticked.
function Get-OrtooDigiInfo([string]$Call) {
    $c = ([string]$Call).Trim().ToUpperInvariant()
    if (-not $c) { $c = '<call sign>' }
    "Digipeater: the modem repeats the sessions other stations route through $c (Connect ... Via $c). Ortoo works as before. Use a PTT line, not VOX."
}

# A notes box's text (Station Setup, p015 C) with one line kept up to date: every line that starts
# with $Prefix taken out; with $On, $Line in place of the first of them (at the end if there was
# none). Every other line stays, in its order.
function Set-OrtooInfoLine([string]$Text, [string]$Prefix, [string]$Line, [bool]$On) {
    $out = New-Object Collections.Generic.List[string]
    $placed = $false
    if ($Text) {
        foreach ($l in ($Text -split "`r?`n")) {
            if (-not $l.StartsWith($Prefix, [StringComparison]::Ordinal)) { $out.Add($l); continue }
            if ($On -and -not $placed) { $out.Add($Line); $placed = $true }
        }
    }
    if ($On -and -not $placed) { $out.Add($Line) }
    $out -join "`r`n"
}

# Station Setup's Digipeater note (Get-OrtooDigiInfo) for $Call: one line while ticked, none when not.
function Set-OrtooDigiInfoLine([string]$Text, [string]$Call, [bool]$On) {
    Set-OrtooInfoLine $Text 'Digipeater: the modem repeats the sessions ' (Get-OrtooDigiInfo $Call) $On
}

# extraArgs' own --digi (a hand edit, as the bundle ran it): then Start adds none.
function Test-OrtooExtraDigi($Station) {
    [bool](@($Station.extraArgs) | Where-Object { [string]$_ -match '^--digi(=|$)' })
}

# Why Start can't run this station's modem as a digipeater ('' if it can, or digi is off, or
# extraArgs has its own --digi): Start's refusal, and run-modem.ps1's, after "Not started: ".
function Get-OrtooDigiProblem($Station, [string]$Call) {
    if ($Station.digi -ne $true -or (Test-OrtooExtraDigi $Station)) { return '' }
    $why = Test-OrtooDigiCall $Call
    if (-not $why) { return '' }
    if ($why -match 'needs') { "$why. Open Ortoo Station Setup and enter it." }
    else { "$why. Change the call sign in Ortoo Station Setup, or turn Digipeater off there." }
}

# The --digi call signs in a vardefm argument list (--digi X, --digi=X; comma lists kept), upper
# case, joined with ','; '' for none.
function Get-OrtooDigiCalls([string[]]$ModemArgs) {
    $calls = @()
    for ($i = 0; $i -lt $ModemArgs.Count; $i++) {
        $a = [string]$ModemArgs[$i]
        if ($a -eq '--digi' -and $i + 1 -lt $ModemArgs.Count) { $calls += [string]$ModemArgs[$i + 1]; $i++ }
        elseif ($a -match '^--digi=(.*)$') { $calls += $Matches[1] }
    }
    (($calls | Where-Object { $_ }) -join ',').ToUpperInvariant()
}

# vardefm's arguments for this station: modem --mode --audio-in --audio-out --ptt --txdelay --port
# --kiss-port [--tx-gain] [--digi <Call>] [extraArgs...]. --digi when station.json's digi is true,
# with Call (settings.json's call sign, Get-OrtooCallsign), unless extraArgs has its own --digi;
# throws Get-OrtooDigiProblem's reason if Call won't do (Start refuses before that).
function Get-OrtooModemArgs($Station, [string]$Call = '') {
    $inv = [Globalization.CultureInfo]::InvariantCulture
    $a = @('modem',
        '--mode', [string](Get-OrtooStationValue $Station 'mode'),
        '--audio-in', [string]$Station.audioIn,
        '--audio-out', [string]$Station.audioOut,
        '--ptt', [string]$Station.ptt,
        '--txdelay', ([double](Get-OrtooStationValue $Station 'txDelay')).ToString($inv),
        '--port', [string](Get-OrtooStationValue $Station 'cmdPort'),
        '--kiss-port', [string](Get-OrtooStationValue $Station 'kissPort'))
    if ($null -ne $Station.txGain -and [string]$Station.txGain -ne '') { $a += '--tx-gain', ([double]$Station.txGain).ToString($inv) }
    if ($Station.digi -eq $true -and -not (Test-OrtooExtraDigi $Station)) {
        $why = Get-OrtooDigiProblem $Station $Call
        if ($why) { throw $why }
        $a += '--digi', $Call.Trim().ToUpperInvariant()
    }
    foreach ($x in @($Station.extraArgs)) { if ($null -ne $x -and [string]$x -ne '') { $a += [string]$x } }
    , $a
}

# The call sign in settings.json ('' if none, or N0CALL).
function Get-OrtooCallsign($Paths) {
    try {
        $s = ([IO.File]::ReadAllText($Paths.Settings) -replace '^\uFEFF', '') | ConvertFrom-Json
        $c = ([string]$s.callsign).Trim().ToUpperInvariant()
        if ($c -and $c -ne 'N0CALL') { return $c }
    } catch { }
    ''
}

# The console run-modem.ps1 / run-ortoo.ps1 run in (DECISIONS 2b #2): QuickEdit off, so a click in
# the window can't start a selection that pauses the program's output (and with it the program);
# and the window restored when it has something to show.
$OrtooConsoleSource = @'
using System; using System.Runtime.InteropServices;
public static class OrtooConsole {
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern IntPtr CreateFileW(string name, uint access, uint share, IntPtr sa, uint disposition, uint flags, IntPtr template);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
  [DllImport("kernel32.dll")] static extern bool GetConsoleMode(IntPtr h, out uint mode);
  [DllImport("kernel32.dll")] static extern bool SetConsoleMode(IntPtr h, uint mode);
  [DllImport("kernel32.dll")] static extern IntPtr GetConsoleWindow();
  [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr w, int cmd);
  const uint ENABLE_QUICK_EDIT_MODE = 0x40, ENABLE_EXTENDED_FLAGS = 0x80;
  // The console's input mode with QuickEdit off; -1 if it could not be set.
  public static long QuickEditOff() {
    IntPtr h = CreateFileW("CONIN$", 0xC0000000, 3, IntPtr.Zero, 3, 0, IntPtr.Zero);   // read/write, shared, existing
    if (h == new IntPtr(-1)) return -1;
    try {
      uint mode;
      if (!GetConsoleMode(h, out mode)) return -1;
      uint want = (mode & ~ENABLE_QUICK_EDIT_MODE) | ENABLE_EXTENDED_FLAGS;
      return SetConsoleMode(h, want) ? (long)want : -1L;
    } finally { CloseHandle(h); }
  }
  public static void Restore() { IntPtr w = GetConsoleWindow(); if (w != IntPtr.Zero) ShowWindow(w, 9); }   // SW_RESTORE
  [DllImport("kernel32.dll")] static extern bool SetConsoleCtrlHandler(IntPtr h, bool add);
  // Clears the "ignore Ctrl+C" flag a process inherits from its parent (a script or installer may
  // have it set): the consoles Start opens inherit it in turn, and Ctrl+C would never reach them.
  public static bool CtrlCOn() { return SetConsoleCtrlHandler(IntPtr.Zero, false); }
}
'@
function Initialize-OrtooConsole {
    if (-not ('OrtooConsole' -as [type])) { Add-Type -TypeDefinition $OrtooConsoleSource }
}

# "<port> <pid>" from the data folder's port.txt (written by Ortoo), or $null.
function Read-OrtooPortFile($Paths) {
    $f = Join-Path $Paths.DataDir 'port.txt'
    try { $line = [IO.File]::ReadAllText($f) } catch { return $null }
    if ($line -notmatch '^(\d+) (\d+)\s*$') { return $null }
    [pscustomobject]@{ Port = [int]$Matches[1]; Pid = [int]$Matches[2]; File = $f }
}

function Test-OrtooListening([int]$Port, [int]$Id) {
    [bool](Get-NetTCPConnection -State Listen -LocalPort $Port -ErrorAction SilentlyContinue | Where-Object { $_.OwningProcess -eq $Id })
}

# The pids listening on a TCP port.
function Get-OrtooPortOwners([int]$Port) {
    @(Get-NetTCPConnection -State Listen -LocalPort $Port -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess -Unique)
}

# "vardefm.exe, pid 1234 (C:\...\vardefm.exe)" for messages. -NoPid: "vardefm.exe (C:\...\vardefm.exe)",
# for a box the operator reads (the pid goes to the output).
function Get-OrtooProcessLabel([int]$Id, [switch]$NoPid) {
    $w = Get-CimInstance Win32_Process -Filter "ProcessId=$Id" -ErrorAction SilentlyContinue
    if (-not $w) { return $(if ($NoPid) { 'a program that has ended or that Windows does not show' } else { "pid $Id" }) }
    $name = if ($NoPid) { $w.Name } else { "$($w.Name), pid $Id" }
    if ($w.ExecutablePath) { "$name ($($w.ExecutablePath))" } else { $name }
}

# Start's lock: one Start at a time per data folder (a named mutex); ortoo-modem.ps1 takes it too,
# so Modem off / Turn modem on and a Start never work on the modem at once. Key: the data folder's.
function Get-OrtooDataKey($Paths) {
    $sha = New-Object Security.Cryptography.SHA1Managed
    -join ($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($Paths.DataDir.ToLowerInvariant())) | ForEach-Object { $_.ToString('x2') })
}
function Get-OrtooStartMutex($Paths) { New-Object Threading.Mutex($false, "Local\OrtooStart-$(Get-OrtooDataKey $Paths)") }

# The ports the modem will listen on (station.json's cmdPort, cmdPort + 1, kissPort unless "off"),
# with what they are.
function Get-OrtooModemPorts($Station) {
    $cmd = [int](Get-OrtooStationValue $Station 'cmdPort')
    $list = @([pscustomobject]@{ Port = $cmd; What = "the modem's command port (cmdPort in station.json)" },
        [pscustomobject]@{ Port = $cmd + 1; What = "the modem's data port (cmdPort + 1)" })
    $kiss = [string](Get-OrtooStationValue $Station 'kissPort')
    if ($kiss -ne 'off') { $list += [pscustomobject]@{ Port = [int]$kiss; What = "the modem's KISS port (kissPort in station.json)" } }
    $list
}

# Why a modem stopped at once, from the lines of its log (logs\modem-*.txt, each line with its time
# of day, "HH:mm:ss.fffZ "): the last line with an error in it (cannot / error / failed), else the
# last line; '' for none. A serial port that can't be opened because another program holds it
# (vardefm: "cannot open serial port COM5: Access is denied.") is named: VARA FM uses the same port.
function Get-OrtooModemLogReason([string[]]$Lines) {
    $text = @($Lines | Where-Object { $_ -notmatch '^--- Ortoo modem log' } | ForEach-Object { ($_ -replace '^\d\d:\d\d:\d\d\.\d{3}Z ?', '').Trim() } | Where-Object { $_ })
    if (-not $text.Count) { return '' }
    $err = @($text | Where-Object { $_ -match 'cannot |error|failed' })
    $line = if ($err.Count) { $err[-1] } else { $text[-1] }
    $m = [regex]::Match($line, 'serial port (COM\d+)')
    if ($m.Success -and $line -match 'denied|in use|busy') { $line += " $($m.Groups[1].Value) is in use by another program, such as VARA FM: close it, then turn the modem on again." }
    $line
}

# "vardefm devices" output parsed: In, Out (audio device names as listed, each once, in the order
# listed: Windows can list one device several times), Cm108 (device paths), Cm108Info (Path, Label:
# manufacturer and product), Serial (port names: vardefm lists a USB port as "COM3  USB 10c4:ea60
# <product>", the name first, so only the first word is taken; Go Box new7). Section headers start
# in column 0, items are indented two spaces; "none found" / "cannot list ..." are not items.
function ConvertFrom-OrtooDeviceList([string]$Text) {
    $in = New-Object Collections.Generic.List[string]; $o = New-Object Collections.Generic.List[string]
    $cm = New-Object Collections.Generic.List[object]; $se = New-Object Collections.Generic.List[string]
    $sec = $null
    foreach ($line in ($Text -split "`r?`n")) {
        if ($line -match '^Audio input devices') { $sec = $in }
        elseif ($line -match '^Audio output devices') { $sec = $o }
        elseif ($line -match '^CM108') { $sec = $cm }
        elseif ($line -match '^Serial ports') { $sec = $se }
        elseif ($line -match '^\S') { $sec = $null }
        elseif ($null -ne $sec -and $line -match '^  (\S.*?)\s*$' -and $Matches[1] -notmatch '^(none found|cannot list)') {
            $item = $Matches[1]
            if ([object]::ReferenceEquals($sec, $cm)) {
                if ($item -match '^(?:[0-9a-fA-F]{4}:[0-9a-fA-F]{4} )?(.*?)\s+path: (.+)$') { $cm.Add([pscustomobject]@{ Path = $Matches[2]; Label = $Matches[1].Trim() }) }
            } elseif ([object]::ReferenceEquals($sec, $se)) { $sec.Add(($item -split '\s+')[0]) }
            else { $sec.Add($item) }
        }
    }
    [pscustomobject]@{ In = (Get-OrtooDistinct $in.ToArray()); Out = (Get-OrtooDistinct $o.ToArray()); Cm108 = @($cm | ForEach-Object { $_.Path })
        Cm108Info = $cm.ToArray(); Serial = (Get-OrtooDistinct $se.ToArray()); Error = $null }
}

# "vardefm devices", run and parsed (ConvertFrom-OrtooDeviceList); Error: $null, or why the list
# could not be read (the lists are then empty).
function Get-OrtooDevices([string]$Vardefm) {
    $r = [pscustomobject]@{ In = @(); Out = @(); Cm108 = @(); Cm108Info = @(); Serial = @(); Error = $null }
    try {
        $si = New-Object Diagnostics.ProcessStartInfo $Vardefm, 'devices'
        $si.UseShellExecute = $false
        $si.CreateNoWindow = $true
        $si.RedirectStandardOutput = $true
        $si.RedirectStandardError = $true
        $si.StandardOutputEncoding = [Text.Encoding]::UTF8
        $si.StandardErrorEncoding = [Text.Encoding]::UTF8
        $p = [Diagnostics.Process]::Start($si)
        $out = $p.StandardOutput.ReadToEndAsync()
        $err = $p.StandardError.ReadToEndAsync()
        if (-not $p.WaitForExit(30000)) { try { $p.Kill() } catch { }; $r.Error = '"vardefm devices" did not finish within 30 s.'; return $r }
        if ($p.ExitCode -ne 0) { $r.Error = "`"vardefm devices`" failed (exit code $($p.ExitCode)): $($err.Result.Trim())"; return $r }
        $text = $out.Result
    } catch { $r.Error = "`"vardefm devices`" could not be run: $($_.Exception.Message)"; return $r }
    ConvertFrom-OrtooDeviceList $text
}

# The one listed device whose name differs from Want only in Windows' "N- " prefix ("Speakers
# (2- USB Audio Device)" -> "Speakers (3- USB Audio Device)", or the prefix added / dropped), or
# $null if there is none or more than one (DECISIONS 2b #4).
function Find-OrtooRenamedDevice([string]$Want, [string[]]$List) {
    $norm = { param($n) ([string]$n -replace '(^|\()\d+- ', '$1').ToLowerInvariant() }
    $w = & $norm $Want
    $c = @($List | Where-Object { $_ -ine $Want -and (& $norm $_) -eq $w } | Sort-Object -Unique)
    if ($c.Count -eq 1) { $c[0] } else { $null }
}

# The devices station.json names, checked against Devices (ConvertFrom-OrtooDeviceList), as Start
# checks them before starting the modem. Missing: what is not there ("audio input '<name>'", "PTT
# port COM3", "PTT interface (CM108) <path>"); Renamed: { Key, What, Was, Now } for an audio device
# whose name differs only in Windows' "N- " prefix (Find-OrtooRenamedDevice); PortMissing: whether
# the PTT's COM port is missing (Start then lists the ports there are).
function Test-OrtooStationDevices($Station, $Devices) {
    $missing = @()
    $renamed = @()
    $portMissing = $false
    foreach ($k in 'audioIn', 'audioOut') {
        $want = [string]$Station.$k
        $list = if ($k -eq 'audioIn') { @($Devices.In) } else { @($Devices.Out) }
        $what = if ($k -eq 'audioIn') { 'audio input' } else { 'audio output' }
        if ($list | Where-Object { $_ -ieq $want }) { continue }
        $now = Find-OrtooRenamedDevice $want $list
        if ($now) { $renamed += [pscustomobject]@{ Key = $k; What = $what; Was = $want; Now = $now } }
        else { $missing += "$what '$want'" }
    }
    $ptt = [string]$Station.ptt
    if ($ptt -match '^-?(rts|dtr):(.+)$') {
        $port = $Matches[2]
        if (-not (@($Devices.Serial) | Where-Object { $_ -ieq $port })) { $missing += "PTT port $port"; $portMissing = $true }
    } elseif ($ptt -match '^cm108(:\d+)?(@(.+))?$') {
        $at = $Matches[3]
        if ($at) { if (-not (@($Devices.Cm108) | Where-Object { $_ -ieq $at })) { $missing += "PTT interface (CM108) $at" } }
        elseif (-not @($Devices.Cm108).Count) { $missing += 'PTT interface (CM108)' }
    }
    [pscustomobject]@{ Missing = $missing; Renamed = $renamed; PortMissing = $portMissing }
}

# A JSON string literal.
function ConvertTo-OrtooJsonString([string]$Value) {
    $sb = New-Object Text.StringBuilder '"'
    foreach ($ch in $Value.ToCharArray()) {
        if ($ch -eq '"') { [void]$sb.Append('\"') }
        elseif ($ch -eq '\') { [void]$sb.Append('\\') }
        elseif ([int]$ch -lt 32) { [void]$sb.AppendFormat('\u{0:x4}', [int]$ch) }
        else { [void]$sb.Append($ch) }
    }
    [void]$sb.Append('"')
    $sb.ToString()
}

# Writes text to a file in the data folder: UTF-8 (a BOM only if asked), a temp file then a rename.
function Write-OrtooFile([string]$File, [string]$Text, [bool]$Bom = $false) {
    $tmp = "$File.tmp"
    [IO.File]::WriteAllText($tmp, $Text, (New-Object Text.UTF8Encoding $Bom))
    Move-Item -LiteralPath $tmp -Destination $File -Force
}

# Sets one string value of station.json in its text (Read-OrtooStation's result), so every other
# byte (hand edits, order, spacing) stays as it is.
function Set-OrtooStationString($Read, [string]$Key, [string]$Value) {
    $rx = '("' + [regex]::Escape($Key) + '"\s*:\s*)"(?:[^"\\]|\\.)*"'
    $m = [regex]::Matches($Read.Text, $rx)
    if ($m.Count -ne 1) { throw "$($Read.File): `"$Key`" was not found once." }
    $text = $Read.Text.Substring(0, $m[0].Index) + $m[0].Groups[1].Value + (ConvertTo-OrtooJsonString $Value) + $Read.Text.Substring($m[0].Index + $m[0].Length)
    $bytes = [IO.File]::ReadAllBytes($Read.File)
    $bom = $bytes.Length -ge 3 -and $bytes[0] -eq 0xEF -and $bytes[1] -eq 0xBB -and $bytes[2] -eq 0xBF
    Write-OrtooFile $Read.File ($text -replace '^\uFEFF', '') $bom
}

# run.json for these processes (role -> Process; $null roles left out). With the modem, a station
# block: what it was started with (Station: Get-OrtooRunStation's, for a modem started now; $null
# keeps run.json's, the modem already running), for Ortoo's Settings > Station Setup....
function Write-OrtooRun($Paths, $Procs, $Station = $null) {
    $o = [ordered]@{}
    foreach ($role in 'ortoo', 'modem') {
        if (-not $Procs[$role]) { continue }
        $s = Get-OrtooProcessStamp $Procs[$role].Id
        if ($s) { $o[$role] = [ordered]@{ pid = $s.pid; started = $s.started; exe = $s.exe } }
    }
    if ($o.Contains('modem')) {
        if (-not $Station) { $old = Read-OrtooRun $Paths; if ($old -and $old.station) { $Station = $old.station } }
        if ($Station) { $o.station = $Station }
    }
    Write-OrtooFile (Get-OrtooRunPath $Paths) ($o | ConvertTo-Json -Depth 3)
}

# What a modem started now is started with: station.json's audioIn, audioOut, ptt, txDelay, mode,
# the defaults filled in (as run-modem.ps1 does); digi: whether it runs as a digipeater (its own
# "digi" or extraArgs' --digi), and digiCall, the call(s) it repeats for, when it does. Call:
# settings.json's call sign, as run-modem.ps1 reads it.
function Get-OrtooRunStation($Station, [string]$Call = '') {
    $s = [ordered]@{}
    foreach ($k in 'audioIn', 'audioOut', 'ptt', 'txDelay', 'mode') { $s[$k] = Get-OrtooStationValue $Station $k }
    $calls = ''
    try { $calls = Get-OrtooDigiCalls (Get-OrtooModemArgs $Station $Call) } catch { }
    $s.digi = [bool]$calls
    if ($calls) { $s.digiCall = $calls }
    $s
}

# conhost.exe; a 32-bit PowerShell (as a 32-bit installer starts it) sees System32 as SysWOW64,
# which has none: Sysnative is the real System32 there.
function Get-OrtooConhost {
    if ([Environment]::Is64BitOperatingSystem -and -not [Environment]::Is64BitProcess) { Join-Path $env:SystemRoot 'Sysnative\conhost.exe' }
    else { Join-Path $env:SystemRoot 'System32\conhost.exe' }
}

# Opens a console as the shortcuts' consoles are opened: conhost.exe (never Windows Terminal),
# minimized, running PowerShell with bin\<Script>; waits until the program (Want: its exe name)
# runs under it. Returns Conhost, Wrapper, Pid, Process, Error.
function Start-OrtooConsole([string]$Script, [string]$Want, [int]$Seconds = 20) {
    $r = [pscustomobject]@{ Conhost = $null; Wrapper = $null; Pid = $null; Process = $null; Error = $null }
    $cmd = '"' + (Get-OrtooPowerShell) + '" -NoProfile -ExecutionPolicy Bypass -File "' + (Join-Path $OrtooBin $Script) + '"'
    $c = Start-Process -FilePath (Get-OrtooConhost) -ArgumentList $cmd -WindowStyle Minimized -PassThru
    $r.Conhost = $c.Id
    $end = (Get-Date).AddSeconds($Seconds)
    while ((Get-Date) -lt $end) {
        $wrap = Get-CimInstance Win32_Process -Filter "ParentProcessId=$($c.Id) AND Name='powershell.exe'" -ErrorAction SilentlyContinue | Select-Object -First 1
        if ($wrap) {
            $r.Wrapper = $wrap.ProcessId
            $prog = Get-CimInstance Win32_Process -Filter "ParentProcessId=$($wrap.ProcessId) AND Name='$Want'" -ErrorAction SilentlyContinue | Select-Object -First 1
            if ($prog) {
                $r.Pid = [int]$prog.ProcessId
                $r.Process = Get-Process -Id $r.Pid -ErrorAction SilentlyContinue
                if ($r.Process) { $null = $r.Process.Handle; return $r }
            }
            if (-not (Get-Process -Id $wrap.ProcessId -ErrorAction SilentlyContinue)) { $r.Error = 'its window closed at once'; return $r }
        } elseif ($c.HasExited) { $r.Error = 'its window closed at once'; return $r }
        Start-Sleep -Milliseconds 100
    }
    $r.Error = "$Want did not start within $Seconds s"
    $r
}

# Ends a console Start gave up on (Start-OrtooConsole's result), so no program runs that run.json
# does not name: a Ctrl+C to it (its PowerShell stops; a program already started gets it too and
# ends by itself), up to 10 s. Returns the Process of a program (Want) still running in it after
# that, or $null.
function Stop-OrtooStartedConsole($R, [string]$Want) {
    $end = (Get-Date).AddSeconds(10)
    $sent = $false
    while ((Get-Date) -lt $end) {
        if (-not (Get-Process -Id $R.Conhost -ErrorAction SilentlyContinue)) { return $null }
        $wrap = Get-CimInstance Win32_Process -Filter "ParentProcessId=$($R.Conhost) AND Name='powershell.exe'" -ErrorAction SilentlyContinue | Select-Object -First 1
        if ($wrap -and -not $sent) { $null = Send-OrtooCtrlC $wrap.ProcessId; $sent = $true }
        if (-not $wrap -and $sent) { return $null }
        Start-Sleep -Milliseconds 200
    }
    $wrap = Get-CimInstance Win32_Process -Filter "ParentProcessId=$($R.Conhost) AND Name='powershell.exe'" -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($wrap) {
        $prog = Get-CimInstance Win32_Process -Filter "ParentProcessId=$($wrap.ProcessId) AND Name='$Want'" -ErrorAction SilentlyContinue | Select-Object -First 1
        if ($prog) { return Get-Process -Id $prog.ProcessId -ErrorAction SilentlyContinue }
    }
    $null
}

# How many of Ortoo's pages are open on this port (GET /api/pages: the clients of /api/events), or
# -1 if it does not answer within TimeoutMs.
function Get-OrtooPageCount([int]$Port, [int]$TimeoutMs = 3000) {
    try {
        $q = [Net.HttpWebRequest]::Create("http://127.0.0.1:$Port/api/pages")
        $q.Proxy = $null
        $q.Timeout = $TimeoutMs
        $resp = $q.GetResponse()
        try { $body = (New-Object IO.StreamReader $resp.GetResponseStream()).ReadToEnd() } finally { $resp.Close() }
        [int](($body | ConvertFrom-Json).pages)
    } catch { -1 }
}

# Whether a page of Ortoo's is open on this port, asking every 500 ms for up to Seconds (an old
# tab reconnects by itself: Chromium retries its event stream about every 3 s, Firefox about every
# 5 s; a sleeping tab may not, and gets a second tab). Each request gets at most the time left, so
# a hung one does not stretch the wait. Returns 'open', 'none', or 'no-answer' (/api/pages never
# answered).
function Wait-OrtooPage([int]$Port, [int]$Seconds = 6) {
    $watch = [Diagnostics.Stopwatch]::StartNew()
    $limit = $Seconds * 1000
    $answered = $false
    while ($true) {
        $left = $limit - $watch.ElapsedMilliseconds
        $n = Get-OrtooPageCount $Port ([int][Math]::Max(200, [Math]::Min(3000, $left)))
        if ($n -gt 0) { return 'open' }
        if ($n -ge 0) { $answered = $true }
        $left = $limit - $watch.ElapsedMilliseconds
        if ($left -le 0) { return $(if ($answered) { 'none' } else { 'no-answer' }) }
        Start-Sleep -Milliseconds ([int][Math]::Min(500, $left))   # the last ask at the end of the wait
    }
}

# Ortoo answers GET /api/state on this port (no proxy).
function Test-OrtooHttp([int]$Port) {
    try {
        $q = [Net.HttpWebRequest]::Create("http://127.0.0.1:$Port/api/state")
        $q.Proxy = $null
        $q.Timeout = 3000
        $resp = $q.GetResponse()
        $ok = [int]$resp.StatusCode -eq 200
        $resp.Close()
        $ok
    } catch { $false }
}

# ---------------------------------------------------------------- Station Setup --
# (ortoo-setup.ps1's logic, here so it is tested without the dialog.)

# One argument as Windows programs parse their command line (quotes, backslashes before quotes).
function ConvertTo-OrtooArgument([string]$s) {
    if ($s -ne '' -and $s -notmatch '[\s"]') { return $s }
    $b = New-Object Text.StringBuilder '"'
    $bs = 0
    foreach ($ch in $s.ToCharArray()) {
        if ($ch -eq [char]92) { $bs++; continue }
        if ($ch -eq [char]34) { [void]$b.Append([char]92, 2 * $bs + 1).Append([char]34); $bs = 0; continue }
        if ($bs) { [void]$b.Append([char]92, $bs); $bs = 0 }
        [void]$b.Append($ch)
    }
    [void]$b.Append([char]92, 2 * $bs).Append([char]34)
    $b.ToString()
}

# Each string once (exactly the same string), in the order first listed.
function Get-OrtooDistinct([string[]]$List) {
    $seen = New-Object 'Collections.Generic.HashSet[string]' ([StringComparer]::Ordinal)
    , @($List | Where-Object { $null -ne $_ -and $seen.Add($_) })
}

# Windows' own names of the COM ports (Device Manager's, Win32_PnPEntity "<name> (COMn)"), from
# lines "<Name>|<PNPDeviceID>": a hashtable COMn -> Name (without " (COMn)"), Bluetooth (the name
# says Bluetooth, or the device is under BTHENUM: a Bluetooth serial link, not a radio interface).
function ConvertFrom-OrtooSerialNames([string[]]$Lines) {
    $h = @{}
    foreach ($l in @($Lines)) {
        $parts = ([string]$l).Trim() -split '\|', 2
        if ($parts[0] -notmatch '^(.*\S)\s*\((COM\d+)\)$') { continue }
        $name = $Matches[1]
        $port = $Matches[2].ToUpperInvariant()
        $id = if ($parts.Count -gt 1) { [string]$parts[1] } else { '' }
        $h[$port] = [pscustomobject]@{ Name = $name; Bluetooth = [bool](($name -match 'Bluetooth') -or ($id -like 'BTHENUM\*')) }
    }
    $h
}

# The COM ports' Windows names (ConvertFrom-OrtooSerialNames) from Query (default: Win32_PnPEntity),
# run in a runspace of its own: one that fails, or takes over TimeoutMs (a hung WMI), gives none
# (an empty hashtable), and the PTT list shows the bare port names.
function Get-OrtooSerialNames([scriptblock]$Query = $null, [int]$TimeoutMs = 3000) {
    if (-not $Query) {
        $Query = { Get-CimInstance Win32_PnPEntity -Filter "Name LIKE '%(COM%'" -ErrorAction Stop | ForEach-Object { "$($_.Name)|$($_.PNPDeviceID)" } }
    }
    $ps = $null
    try {
        $ps = [PowerShell]::Create()
        $null = $ps.AddScript($Query.ToString())
        $run = $ps.BeginInvoke()
        if (-not $run.AsyncWaitHandle.WaitOne($TimeoutMs)) {
            $null = $ps.BeginStop($null, $null)   # not waited for: a hung query must not hold Setup
            $ps = $null
            return @{}
        }
        $out = @($ps.EndInvoke($run) | ForEach-Object { [string]$_ })
        ConvertFrom-OrtooSerialNames $out
    } catch {
        @{}
    } finally {
        if ($ps) { $ps.Dispose() }
    }
}

# Ports for a message: "COM5 (<Windows name>), COM7" (Names: Get-OrtooSerialNames), or "none".
function Get-OrtooSerialPortsText([string[]]$Ports, $Names) {
    $l = @(foreach ($p in @($Ports | Where-Object { $_ })) {
        $n = if ($Names) { $Names[$p] } else { $null }
        if ($n) { "$p ($($n.Name)$(if ($n.Bluetooth) { ' - not a radio interface' }))" } else { $p }
    })
    if ($l.Count) { $l -join ', ' } else { 'none' }
}

# The PTT choices for these devices (ConvertFrom-OrtooDeviceList): Value (what --ptt gets), Label,
# Text (what the drop-down shows: the value first, then the label in brackets).
#   rts:COMn / dtr:COMn per serial port, labelled with its Windows name when Names
#   (Get-OrtooSerialNames) has it: "(Digirig and others)" beside a CP210x (RTS); a Bluetooth link
#   "- not a radio interface", listed last; cm108 for one CM108-type device, cm108@<path> per device
#   when there are several (labelled with the product); vox.
function Get-OrtooPttChoices($Devices, $Names = $null) {
    $c = New-Object Collections.Generic.List[object]
    $add = { param($v, $l) $c.Add([pscustomobject]@{ Value = $v; Label = $l; Text = "$v   ($l)" }) }
    $bluetooth = New-Object Collections.Generic.List[object]
    foreach ($p in @($Devices.Serial)) {
        $n = if ($Names) { $Names[[string]$p] } else { $null }
        if (-not $n) {
            & $add "rts:$p" "RTS on $p"
            & $add "dtr:$p" "DTR on $p"
        } elseif ($n.Bluetooth) {
            $bluetooth.Add([pscustomobject]@{ Port = $p; Name = $n.Name })
        } else {
            $digirig = if ($n.Name -match 'CP210x') { ' (Digirig and others)' } else { '' }
            & $add "rts:$p" "RTS on ${p}: $($n.Name)$digirig"
            & $add "dtr:$p" "DTR on ${p}: $($n.Name)"
        }
    }
    $cm = @($Devices.Cm108Info)
    if ($cm.Count -eq 1) { & $add 'cm108' "CM108 / AIOC: $($cm[0].Label)" }
    elseif ($cm.Count -gt 1) { foreach ($d in $cm) { & $add "cm108@$($d.Path)" $d.Label } }
    & $add 'vox' 'vox: the interface keys the radio when it hears audio'
    foreach ($b in $bluetooth) {
        & $add "rts:$($b.Port)" "RTS on $($b.Port): $($b.Name) - not a radio interface"
        & $add "dtr:$($b.Port)" "DTR on $($b.Port): $($b.Name) - not a radio interface"
    }
    $c.ToArray()
}

# A PTT drop-down text back to the value: the text up to the first space (a choice's Text, or
# what the operator typed, e.g. rigctld:127.0.0.1:4532).
function ConvertFrom-OrtooPttText([string]$Text) {
    $t = ([string]$Text).Trim()
    if ($t -match '^(\S+)') { $Matches[1] } else { '' }
}

# Setup's hint for PTT vox / none (Test PTT is off then), or ''. At most once per dialog: Shown =
# whether it has been given already (the dialog keeps that; switching back to vox adds nothing).
function Get-OrtooPttHint([string]$Ptt, [bool]$Shown) {
    if ($Shown -or $Ptt -notmatch '^(vox|none)$') { return '' }
    'PTT vox: VardeFM keys nothing, so Test PTT is off; use Test tone (the interface keys the radio on the audio).'
}

# Save's question for a PTT on a port Windows names Bluetooth (a serial link to a phone or headset,
# not a radio interface); '' for any other PTT, or without the port names (Get-OrtooSerialNames).
# Label: the PTT as the operator sees it in the list.
function Get-OrtooPttBluetoothQuestion([string]$Ptt, $Names, [string]$Label) {
    if (-not $Names -or $Ptt -notmatch '^-?(rts|dtr):(COM\d+)$') { return '' }
    $n = $Names[$Matches[2].ToUpperInvariant()]
    if (-not $n -or -not $n.Bluetooth) { return '' }
    "PTT: $Label. This port is not a radio interface. Save anyway?"
}

# How wide a list opens: its longest item (in Font) and the scrollbar, at least Min (the box's
# width), at most Max (pixels). Set-OrtooDropDownWidth: on a ComboBox, from its own items and font,
# at most its screen's width (long PTT and device names are cut off in a list as wide as the box).
function Get-OrtooDropDownWidth([string[]]$Items, $Font, [int]$Min, [int]$Max) {
    Add-Type -AssemblyName System.Windows.Forms
    $w = 0
    foreach ($i in @($Items)) { $w = [Math]::Max($w, [Windows.Forms.TextRenderer]::MeasureText([string]$i, $Font).Width) }
    if ($w) { $w += [Windows.Forms.SystemInformation]::VerticalScrollBarWidth + 8 }
    [Math]::Min($Max, [Math]::Max($Min, $w))
}
function Set-OrtooDropDownWidth($Box) {
    $max = [Windows.Forms.Screen]::FromControl($Box).WorkingArea.Width - 40
    $Box.DropDownWidth = Get-OrtooDropDownWidth @($Box.Items | ForEach-Object { [string]$_ }) $Box.Font $Box.Width $max
}

# The mouse wheel over a closed list or a number box changes it without a click: Windows sends the
# wheel to the control under the pointer, focused or not (Orange: a touchpad scroll over Station
# Setup's PTT box picked a Bluetooth port). Set-OrtooNoWheel drops the wheel on these controls and
# all their parts (a ComboBox's edit box, a NumericUpDown's text box and arrows); an open list
# still scrolls, and the keys still work.
function Set-OrtooNoWheel([object[]]$Controls) {
    Add-Type -AssemblyName System.Windows.Forms
    if (-not ('OrtooNoWheel' -as [type])) {
        Add-Type -ReferencedAssemblies System.Windows.Forms -TypeDefinition @'
using System; using System.Collections.Generic; using System.Runtime.InteropServices; using System.Windows.Forms;
public class OrtooNoWheel : NativeWindow {
    public static int Passed, Dropped;
    static readonly List<OrtooNoWheel> keep = new List<OrtooNoWheel>();
    delegate bool EnumProc(IntPtr h, IntPtr l);
    [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr p, EnumProc f, IntPtr l);
    readonly Control owner;
    OrtooNoWheel(Control owner, IntPtr h) { this.owner = owner; AssignHandle(h); }
    protected override void WndProc(ref Message m) {
        if (m.Msg == 0x020A || m.Msg == 0x020E) {   // WM_MOUSEWHEEL, WM_MOUSEHWHEEL
            ComboBox cb = owner as ComboBox;
            if (cb == null || !cb.DroppedDown) { Dropped++; return; }
            Passed++;
        }
        base.WndProc(ref m);
    }
    public static void Apply(Control c) { Apply(c, c); }
    static void Apply(Control owner, Control c) {
        c.HandleCreated += (s, e) => Hook(owner, c);
        if (c.IsHandleCreated) Hook(owner, c);
        foreach (Control k in c.Controls) Apply(owner, k);
    }
    static void Hook(Control owner, Control c) {
        lock (keep) {
            keep.RemoveAll(w => w.Handle == IntPtr.Zero);
            keep.Add(new OrtooNoWheel(owner, c.Handle));
            // Native parts that are no Control of their own (a ComboBox's edit box).
            EnumChildWindows(c.Handle, (h, l) => { if (Control.FromHandle(h) == null) keep.Add(new OrtooNoWheel(owner, h)); return true; }, IntPtr.Zero);
        }
    }
}
'@
    }
    foreach ($c in $Controls) { [OrtooNoWheel]::Apply($c) }
}

# '' if vardefm takes this --ptt value, else the reason. Devices (ConvertFrom-OrtooDeviceList), if
# given: the reason's examples are this PC's own (its COM ports, its CM108 device), else the forms.
# Which values are taken does not depend on Devices (a port not plugged in now is still a value).
function Test-OrtooPtt([string]$Ptt, $Devices = $null) {
    if (-not $Ptt) { return 'No PTT chosen.' }
    if ($Ptt -match '^(none|vox|cm108(:\d+)?(@\S+)?|-?(rts|dtr):\S+|rigctld(:\S+)?|gpio:\d+)$') { return '' }
    if ($Devices -and -not $Devices.Error) {   # a list that could not be read: the forms
        $ex = New-Object Collections.Generic.List[string]
        if (-not @($Devices.Serial).Count) { $ex.Add('rts:<COM port>') }
        foreach ($c in @(Get-OrtooPttChoices $Devices)) {
            $v = if ($c.Value -like 'cm108@*') { 'cm108@<path>' } else { $c.Value }
            if (-not $ex.Contains($v)) { $ex.Add($v) }
        }
        $ex.Add('rigctld:<host>:<port>')
        $list = $ex -join ', '
    } else { $list = 'rts:<COM port>, dtr:<COM port>, cm108, cm108@<path>, vox, rigctld:<host>:<port>' }
    "'$Ptt' is not a PTT setting vardefm takes (e.g. $list)."
}

# A device name as the station has it (full, or a part, as the stick bundle's start-modem.ps1 told
# operators to write) resolved to the ONE full listed name it matches, by vardefm's own rule: the
# exact name in any case, else the one name containing it. Name '' when it matches none or
# several (Why says which), or when Want is empty (Why $null).
function Resolve-OrtooDeviceName([string]$Want, [string[]]$List, [string]$What = 'audio device') {
    $w = ([string]$Want).Trim()
    $r = [pscustomobject]@{ Name = ''; Why = $null }
    if (-not $w) { return $r }
    $names = Get-OrtooDistinct $List
    $exact = @($names | Where-Object { $_ -ieq $w })
    if ($exact.Count -ge 1) { $r.Name = $exact[0]; return $r }
    $wl = $w.ToLowerInvariant()
    $part = @($names | Where-Object { $_.ToLowerInvariant().Contains($wl) })
    if ($part.Count -eq 1) { $r.Name = $part[0]; return $r }
    if ($part.Count -gt 1) { $r.Why = "'$w' matches several ${What}s ($($part -join '; ')): choose one."; return $r }
    $r.Why = "'$w' is not listed now (is it plugged in?)"
    $renamed = Find-OrtooRenamedDevice $w $names
    if ($renamed) { $r.Why += "; Windows lists '$renamed' (another USB port?): choose it, then redo the Audio Level Check in Ortoo." }
    else { $r.Why += '.' }
    $r
}

# The stick bundle's start-modem.ps1 (C:\OrtooBundle): its settings block ($AudioIn, $AudioOut,
# $Ptt, $TxDelay, $Mode, $CmdPort, $KissPort) as station.json values, the device names resolved
# against Devices (Resolve-OrtooDeviceName). Unset ('CHANGE_ME', 'rts:COMx') or unusable values
# are left empty (or at the default) with a note. $null if the file is not there. Names (the COM
# ports' Windows names, Get-OrtooSerialNames), if given: a $Ptt on a port Windows names Bluetooth is
# not taken (not a radio interface), with a note.
# Returns Values (ordered: audioIn, audioOut, ptt, txDelay, mode, cmdPort, kissPort, digi) and Notes.
# digi is always false: start-modem.ps1 has no setting for it (a --digi typed by hand is not read).
function Import-OrtooBundleStation([string]$File, $Devices, $Names = $null) {
    if (-not $File -or -not (Test-Path -LiteralPath $File -PathType Leaf)) { return $null }
    $text = [IO.File]::ReadAllText($File)
    $notes = New-Object Collections.Generic.List[string]
    $get = {
        param($n)
        $rx = '(?m)^[ \t]*\$' + $n + '[ \t]*=[ \t]*(?:''((?:[^'']|'''')*)''|"([^"]*)"|([^\s#;]+))'
        $m = [regex]::Match($text, $rx, 'IgnoreCase')
        if (-not $m.Success) { return $null }
        if ($m.Groups[1].Success) { return $m.Groups[1].Value -replace "''", "'" }
        if ($m.Groups[2].Success) { return $m.Groups[2].Value }
        $m.Groups[3].Value
    }
    $v = [ordered]@{ audioIn = ''; audioOut = ''; ptt = ''; txDelay = 0.25; mode = 'narrow'; cmdPort = 8300; kissPort = 8100; digi = $false }
    foreach ($k in @(@('audioIn', 'AudioIn', 'Audio input', @($Devices.In)), @('audioOut', 'AudioOut', 'Audio output', @($Devices.Out)))) {
        $raw = [string](& $get $k[1])
        if (-not $raw.Trim() -or $raw -eq 'CHANGE_ME') { $notes.Add("$($k[2]): `$$($k[1]) is not set in start-modem.ps1."); continue }
        $res = Resolve-OrtooDeviceName $raw $k[3] $k[2].ToLowerInvariant()
        $v[$k[0]] = $res.Name
        if ($res.Why) { $notes.Add("$($k[2]) from start-modem.ps1: $($res.Why)") }
    }
    $ptt = ([string](& $get 'Ptt')).Trim()
    if (-not $ptt -or $ptt -match 'COMx') { $notes.Add('PTT: $Ptt is not set in start-modem.ps1.') }
    elseif (Test-OrtooPtt $ptt $Devices) { $notes.Add("PTT from start-modem.ps1: $(Test-OrtooPtt $ptt $Devices)") }
    else {
        $btPort = if ($Names -and $ptt -match '^-?(rts|dtr):(COM\d+)$') { $Matches[2].ToUpperInvariant() } else { '' }
        $bt = if ($btPort) { $Names[$btPort] } else { $null }
        if ($bt -and $bt.Bluetooth) {
            $notes.Add("PTT from start-modem.ps1: $btPort is now '$($bt.Name)', a Bluetooth link, not a radio interface: choose the PTT.")
        } else {
            $v.ptt = $ptt
            if ($ptt -match '^-?(rts|dtr):(.+)$' -and -not (@($Devices.Serial) | Where-Object { $_ -ieq $Matches[2] })) {
                $notes.Add("PTT from start-modem.ps1: $($Matches[2]) is not listed now (is the interface plugged in?).")
            }
        }
    }
    $inv = [Globalization.CultureInfo]::InvariantCulture
    $td = [string](& $get 'TxDelay')
    $d = 0.0
    if ($td -and [double]::TryParse($td, [Globalization.NumberStyles]::Float, $inv, [ref]$d) -and $d -ge 0 -and $d -le 5) { $v.txDelay = $d }
    elseif ($td) { $notes.Add("TX delay from start-modem.ps1 ('$td') is not 0-5 s: 0.25 used.") }
    $mode = [string](& $get 'Mode')
    if ($mode -in 'narrow', 'wide') { $v.mode = $mode.ToLowerInvariant() } elseif ($mode) { $notes.Add("Mode from start-modem.ps1 ('$mode') is not narrow or wide: narrow used.") }
    foreach ($k in @(@('cmdPort', 'CmdPort'), @('kissPort', 'KissPort'))) {
        $p = [string](& $get $k[1])
        $n = 0
        if ($k[0] -eq 'kissPort' -and $p -eq 'off') { $v.kissPort = 'off' }
        elseif ([int]::TryParse($p, [ref]$n) -and $n -ge 1 -and $n -le 65534) { $v[$k[0]] = $n }
        elseif ($p) { $notes.Add("`$$($k[1]) in start-modem.ps1 ('$p') is not a port: $($v[$k[0]]) used.") }
    }
    [pscustomobject]@{ Values = $v; Notes = $notes.ToArray() }
}

# What Station Setup opens with: Source 'station.json' (its audioIn / audioOut / ptt / txDelay; the
# names resolved), else 'bundle' (Import-OrtooBundleStation), else 'none' (blanks, txDelay 0.25).
# Callsign from settings.json ('' for none or N0CALL). Notes: what the operator should look at.
# Names: the COM ports' Windows names, for the import (Import-OrtooBundleStation).
function Get-OrtooSetupValues($Paths, $Devices, [string]$BundleFile = 'C:\OrtooBundle\start-modem.ps1', $Names = $null) {
    $r = [pscustomobject]@{ Source = 'none'; Callsign = (Get-OrtooCallsign $Paths); Values = $null; Notes = @() }
    $notes = New-Object Collections.Generic.List[string]
    # A new station (no station.json, no bundle): Digipeater on (p014 a). A station.json without
    # "digi" stays off below, as Start takes it: an existing station never becomes a digipeater.
    $blank = [ordered]@{ audioIn = ''; audioOut = ''; ptt = ''; txDelay = 0.25; digi = $true }
    $file = Join-Path $Paths.DataDir 'station.json'
    if (Test-Path -LiteralPath $file -PathType Leaf) {
        $st = $null
        try { $st = ([IO.File]::ReadAllText($file).TrimStart([char]0xFEFF)) | ConvertFrom-Json } catch { }
        if ($st -is [Management.Automation.PSCustomObject]) {
            $r.Source = 'station.json'
            $v = [ordered]@{ audioIn = ''; audioOut = ''; ptt = ([string]$st.ptt).Trim(); txDelay = 0.25; digi = ($st.digi -eq $true) }
            foreach ($k in @(@('audioIn', 'Audio input', @($Devices.In)), @('audioOut', 'Audio output', @($Devices.Out)))) {
                $res = Resolve-OrtooDeviceName ([string]$st.($k[0])) $k[2] $k[1].ToLowerInvariant()
                $v[$k[0]] = $res.Name
                if ($res.Why) { $notes.Add("$($k[1]): $($res.Why)") }
            }
            $d = 0.0
            if ([double]::TryParse([string]$st.txDelay, [Globalization.NumberStyles]::Float, [Globalization.CultureInfo]::InvariantCulture, [ref]$d) -and $d -ge 0 -and $d -le 5) { $v.txDelay = $d }   # as Start takes it
            $r.Values = $v
            $r.Notes = $notes.ToArray()
            return $r
        }
        $notes.Add("$file is not a JSON object: fix it or delete it, or Save will refuse to change it.")
        $blank.digi = $false   # it is there: an existing station, never a digipeater by itself (p014 a)
    }
    $imp = Import-OrtooBundleStation $BundleFile $Devices $Names
    if ($imp) {
        $r.Source = 'bundle'
        $r.Values = $imp.Values
        $notes.Add("Read from $BundleFile (the USB-stick bundle): check each value, then Save.")
        foreach ($n in $imp.Notes) { $notes.Add($n) }
    } else { $r.Values = $blank }
    $r.Notes = $notes.ToArray()
    $r
}

# '' if this is a call sign Ortoo takes (as server.js's CALLSIGN_RE), else the reason.
function Test-OrtooCallsign([string]$Call) {
    $c = ([string]$Call).Trim()
    if (-not $c) { return "Enter this station's call sign." }
    if ($c -ieq 'N0CALL') { return "N0CALL is only the placeholder: enter this station's call sign." }
    if ($c -cnotmatch '^[A-Za-z0-9]{3,7}(-[0-9]{1,2})?$') { return "'$c' is not a call sign Ortoo takes: 3-7 letters and digits, with an optional -SSID such as -7." }
    ''
}

# A value as JSON (strings, numbers, true / false, null, arrays, ordered dictionaries).
function ConvertTo-OrtooJsonValue($Value) {
    if ($null -eq $Value) { return 'null' }
    if ($Value -is [bool]) { if ($Value) { return 'true' } else { return 'false' } }
    if ($Value -is [string]) { return ConvertTo-OrtooJsonString $Value }
    if ($Value -is [double] -or $Value -is [single] -or $Value -is [decimal]) { return ([double]$Value).ToString('R', [Globalization.CultureInfo]::InvariantCulture) }
    if ($Value -is [int] -or $Value -is [long] -or $Value -is [int16] -or $Value -is [byte]) { return ([long]$Value).ToString([Globalization.CultureInfo]::InvariantCulture) }
    if ($Value -is [Collections.IDictionary]) {
        return '{' + ((@($Value.Keys) | ForEach-Object { (ConvertTo-OrtooJsonString ([string]$_)) + ': ' + (ConvertTo-OrtooJsonValue $Value[$_]) }) -join ', ') + '}'
    }
    if ($Value -is [Collections.IEnumerable]) { return '[' + ((@($Value) | ForEach-Object { ConvertTo-OrtooJsonValue $_ }) -join ', ') + ']' }
    ConvertTo-OrtooJsonString ([string]$Value)
}

# Sets keys of a JSON file through node (bin\ortoo-json.js): every other key, array and escape stays
# as it is. New: the object a missing file starts as. Returns '' or the reason it was not written.
function Set-OrtooJsonFile($Paths, [string]$File, $Set, $New = $null) {
    if (-not $Paths.Node) { return "node.exe was not found ($($Paths.Layout) layout): $File was not changed." }
    try {
        $si = New-Object Diagnostics.ProcessStartInfo $Paths.Node, ((ConvertTo-OrtooArgument (Join-Path $OrtooBin 'ortoo-json.js')) + ' ' + (ConvertTo-OrtooArgument $File))
        $si.UseShellExecute = $false
        $si.CreateNoWindow = $true
        $si.RedirectStandardOutput = $true
        $si.RedirectStandardError = $true
        $si.StandardErrorEncoding = New-Object Text.UTF8Encoding $false
        $si.EnvironmentVariables['ORTOO_JSON_SET'] = ConvertTo-OrtooJsonValue $Set
        $si.EnvironmentVariables['ORTOO_JSON_NEW'] = if ($null -ne $New) { ConvertTo-OrtooJsonValue $New } else { '{}' }
        $p = [Diagnostics.Process]::Start($si)
        $err = $p.StandardError.ReadToEndAsync()
        $null = $p.StandardOutput.ReadToEndAsync()
        if (-not $p.WaitForExit(30000)) { try { $p.Kill() } catch { }; return "$File was not written: node did not finish within 30 s." }
        if ($p.ExitCode -ne 0) { $e = $err.Result.Trim(); return $(if ($e) { $e } else { "$File was not written (node exit code $($p.ExitCode))." }) }
        ''
    } catch { "$File was not written: $($_.Exception.Message)" }
}

# station.json with these values set (Values: an ordered dictionary of station.json keys; Setup's
# page gives audioIn, audioOut, ptt, txDelay, the import also mode, cmdPort, kissPort). Every other
# key (hand edits: mode, ports, txGain, extraArgs ...) stays. A new file gets every key, in order.
# Returns '' or the reason.
function Save-OrtooStation($Paths, $Values) {
    $new = [ordered]@{ version = 1; audioIn = ''; audioOut = ''; ptt = ''; txDelay = 0.25; mode = 'narrow'; cmdPort = 8300; kissPort = 8100; digi = $false; txGain = $null; extraArgs = @() }
    Set-OrtooJsonFile $Paths (Join-Path $Paths.DataDir 'station.json') $Values $new
}

# The call sign into settings.json (upper case), nothing else changed; a missing file becomes
# {"callsign": "..."} (Ortoo merges its defaults in). Returns '' or the reason.
function Set-OrtooCallsign($Paths, [string]$Call) {
    $why = Test-OrtooCallsign $Call
    if ($why) { return $why }
    Set-OrtooJsonFile $Paths $Paths.Settings ([ordered]@{ callsign = $Call.Trim().ToUpperInvariant() })
}

# Ortoo's settings.json as an object (read only), or $null.
function Read-OrtooSettings($Paths) {
    try { ([IO.File]::ReadAllText($Paths.Settings).TrimStart([char]0xFEFF)) | ConvertFrom-Json } catch { $null }
}

# Where Ortoo would look for the modem (settings.json's varaCmdPort, varaDataPort, kissPort; Ortoo's
# defaults 8300 / 8301 / 8100 if not set) against where this station's modem listens (station.json's
# cmdPort, cmdPort + 1, kissPort; kissPort "off", a port that is not a number, and a modem on another
# PC (settings.json's varaHost / kissHost not this PC) not compared). Returns the differences: Key
# (settings.json's), Settings (its value), Station (the value that would match).
function Compare-OrtooPorts($Paths, $Station) {
    $s = Read-OrtooSettings $Paths
    $have = { param($k, $d) $n = 0; if ($s -and [int]::TryParse([string]$s.$k, [ref]$n)) { $n } else { $d } }
    # A modem on another PC (varaHost / kissHost not this one) is not this station.json's modem.
    $local = { param($k) $h = if ($s) { ([string]$s.$k).Trim() } else { '' }; $h -eq '' -or $h -in '127.0.0.1', 'localhost', '::1', '[::1]' }
    $want = [ordered]@{}
    $n = 0
    if ((& $local 'varaHost') -and [int]::TryParse([string](Get-OrtooStationValue $Station 'cmdPort'), [ref]$n)) { $want.varaCmdPort = $n; $want.varaDataPort = $n + 1 }
    if ((& $local 'kissHost') -and [int]::TryParse([string](Get-OrtooStationValue $Station 'kissPort'), [ref]$n)) { $want.kissPort = $n }   # "off" (or not a number): not compared
    $dflt = @{ varaCmdPort = 8300; varaDataPort = 8301; kissPort = 8100 }
    $out = New-Object Collections.Generic.List[object]
    foreach ($k in $want.Keys) {
        $now = & $have $k $dflt[$k]
        if ($now -ne $want[$k]) { $out.Add([pscustomobject]@{ Key = $k; Settings = $now; Station = $want[$k] }) }
    }
    $out.ToArray()
}

# settings.json's modem ports set to match station.json (Compare-OrtooPorts). Returns '' or the reason.
function Set-OrtooSettingsPorts($Paths, $Station) {
    $set = [ordered]@{}
    foreach ($d in (Compare-OrtooPorts $Paths $Station)) { $set[$d.Key] = [int]$d.Station }
    if (-not $set.Count) { return '' }
    Set-OrtooJsonFile $Paths $Paths.Settings $set
}

# What keeps Station Setup from opening (DECISIONS 2b #7): this station's Ortoo (run.json, or the
# Ortoo port.txt names), any modem at all (vardefm.exe: the sound card and COM port are in use), the
# USB-stick bundle's Ortoo or modem. Each: What, Pid, Label, Stop ($true if Stop Ortoo would stop it).
function Get-OrtooRunning($Paths) {
    $out = New-Object Collections.Generic.List[object]
    $seen = @{}
    $add = { param($what, $id, $stop) if (-not $seen.ContainsKey([int]$id)) { $seen[[int]$id] = 1; $out.Add([pscustomobject]@{ What = $what; Pid = [int]$id; Label = (Get-OrtooProcessLabel $id); Stop = $stop }) } }
    $run = Read-OrtooRun $Paths
    foreach ($role in 'ortoo', 'modem') {
        $e = Resolve-OrtooRunEntry $(if ($run) { $run.$role } else { $null })
        if ($e -and $e.State -eq 'running') { & $add $(if ($role -eq 'ortoo') { 'Ortoo' } else { 'The modem' }) $e.Pid $true }
    }
    $pf = Read-OrtooPortFile $Paths
    if ($pf) {
        $w = Get-CimInstance Win32_Process -Filter "ProcessId=$($pf.Pid)" -ErrorAction SilentlyContinue
        if ($w -and $w.Name -eq 'node.exe' -and (Test-OrtooListening $pf.Port $pf.Pid)) { & $add 'Ortoo' $pf.Pid $true }
    }
    foreach ($b in (Get-OrtooBundleProcesses)) { & $add $(if ($b.Name -eq 'node.exe') { "The USB-stick bundle's Ortoo" } else { "The USB-stick bundle's modem" }) $b.ProcessId $false }
    $st = Read-OrtooStation $Paths
    $cmd = 0
    if ($st.Station -and -not $st.Error) { $cmd = [int](Get-OrtooStationValue $st.Station 'cmdPort') }
    foreach ($v in @(Get-CimInstance Win32_Process -Filter "Name='vardefm.exe'" -ErrorAction SilentlyContinue)) {
        # Stop stops a modem it did not start only if it is this install's vardefm on station.json's cmdPort.
        $ours = $Paths.Vardefm -and [string]::Equals([string]$v.ExecutablePath, $Paths.Vardefm, [StringComparison]::OrdinalIgnoreCase) -and $cmd -and (Test-OrtooListening $cmd $v.ProcessId)
        & $add 'A modem (vardefm.exe)' $v.ProcessId $ours
    }
    $out.ToArray()
}

# A program in a hidden console of its own (Stop-OrtooTone's Ctrl+C reaches it there alone), its output
# collected. Ctrl+C is turned on first: this process may have inherited "ignore Ctrl+C" (Setup run by
# an installer), and the program would inherit it and never stop by itself.
function Start-OrtooHidden([string]$Exe, [string[]]$Arguments) {
    Initialize-OrtooConsole
    $null = [OrtooConsole]::CtrlCOn()
    $si = New-Object Diagnostics.ProcessStartInfo $Exe, (($Arguments | ForEach-Object { ConvertTo-OrtooArgument $_ }) -join ' ')
    $si.UseShellExecute = $false
    $si.CreateNoWindow = $true            # a console of its own, without a window: a Ctrl+C reaches it alone
    $si.RedirectStandardOutput = $true
    $si.RedirectStandardError = $true
    $si.StandardOutputEncoding = New-Object Text.UTF8Encoding $false
    $si.StandardErrorEncoding = New-Object Text.UTF8Encoding $false
    $p = [Diagnostics.Process]::Start($si)
    $null = $p.Handle
    [pscustomobject]@{ Process = $p; Out = $p.StandardOutput.ReadToEndAsync(); Err = $p.StandardError.ReadToEndAsync() }
}

# What a program started by Start-OrtooHidden wrote (stdout, then stderr), once it has ended.
function Get-OrtooToneOutput($Run) {
    $t = @()
    foreach ($x in $Run.Out, $Run.Err) { try { if ($x.Wait(3000)) { $t += $x.Result.Trim() } } catch { } }
    (@($t | Where-Object { $_ }) -join "`r`n")
}

# Test PTT: vardefm ptt-test --ptt <ptt> --seconds <s> (it keys, waits, releases). Code, Output.
function Invoke-OrtooPttTest([string]$Vardefm, [string]$Ptt, [double]$Seconds = 2) {
    $r = Start-OrtooHidden $Vardefm @('ptt-test', '--ptt', $Ptt, '--seconds', $Seconds.ToString([Globalization.CultureInfo]::InvariantCulture))
    if (-not $r.Process.WaitForExit([int](($Seconds + 30) * 1000))) {
        $null = Stop-OrtooTone $r
    }
    [pscustomobject]@{ Code = $r.Process.ExitCode; Output = (Get-OrtooToneOutput $r) }
}

# Test tone: vardefm tone --audio-out <out> --ptt <ptt> --seconds <s>, in a hidden console of its
# own (Stop-OrtooTone sends it a Ctrl+C there; it releases PTT and exits).
# Returns Process, Out, Err (Get-OrtooToneOutput once it has ended).
function Start-OrtooTone([string]$Vardefm, [string]$AudioOut, [string]$Ptt, [double]$Seconds = 10) {
    Start-OrtooHidden $Vardefm @('tone', '--audio-out', $AudioOut, '--ptt', $Ptt, '--seconds', $Seconds.ToString([Globalization.CultureInfo]::InvariantCulture))
}

# Station Setup's Test tone lengths in seconds; the first is the default. 10 s checks that the radio
# keys and passes audio; 30 / 60 s leave time to set the level on an SDR (HOW-TO-START-UP).
function Get-OrtooToneLengths { @(10, 30, 60) }

# The "this transmits" question before a Test tone, naming its length.
function Get-OrtooToneQuestion([string]$AudioOut, [string]$Ptt, [int]$Seconds) {
    "Test tone transmits a 1000 Hz tone on '$AudioOut' for $Seconds seconds (PTT: $Ptt). Stop ends it early.`r`n`r`nIs the radio on a dummy load or a clear frequency?"
}

# Stops a tone (or a PTT test) early: Ctrl+C, then 5 s for it to release PTT and end by itself; only
# then is it ended by force (with the stuck-PTT warning). Returns '' or what went wrong.
function Stop-OrtooTone($Run) {
    $p = $Run.Process
    if ($p.HasExited) { return '' }
    $why = Send-OrtooCtrlC $p.Id
    if ($p.WaitForExit(5000)) { return '' }
    try { $p.Kill() } catch { }
    $null = $p.WaitForExit(3000)
    $sent = if ($why) { "the Ctrl+C could not be sent ($why)" } else { 'it did not stop after Ctrl+C' }
    "The test was ended by force ($sent). Check the radio is NOT transmitting; a CM108 / AIOC interface: unplug its USB plug to release PTT."
}

# Opening Ortoo (p018 step 1): settings.json's "openIn" ("browser", or "window": missing = window).
# Its own window is Microsoft Edge's app mode (--app=, no tabs, no address bar, the normal Edge
# profile), with ?window=app so the page writes its one line "Closing this window does not stop
# Ortoo..."; without Edge, or with "my browser", the default browser as before.
# Tests: ORTOO_TEST_EDGE names the Edge to find (a missing path: none); ORTOO_TEST_OPEN_LOG: each
# open is a line "edge|<exe>|<args>" or "browser|<url>" there instead, and nothing opens.
function Find-OrtooEdge {
    if ($null -ne $env:ORTOO_TEST_EDGE) {
        if ($env:ORTOO_TEST_EDGE -and (Test-Path -LiteralPath $env:ORTOO_TEST_EDGE -PathType Leaf)) { return $env:ORTOO_TEST_EDGE }
        return $null
    }
    foreach ($k in @('HKCU:\Software\Microsoft\Windows\CurrentVersion\App Paths\msedge.exe',
            'HKLM:\Software\Microsoft\Windows\CurrentVersion\App Paths\msedge.exe',
            'HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\App Paths\msedge.exe')) {
        try {
            $v = [string](Get-ItemProperty -LiteralPath $k -ErrorAction Stop).'(default)'
            $v = $v.Trim('"')
            if ($v -and (Test-Path -LiteralPath $v -PathType Leaf)) { return $v }
        } catch { }
    }
    foreach ($d in @(${env:ProgramFiles(x86)}, $env:ProgramFiles, $env:LOCALAPPDATA)) {
        if (-not $d) { continue }
        $f = Join-Path $d 'Microsoft\Edge\Application\msedge.exe'
        if (Test-Path -LiteralPath $f -PathType Leaf) { return $f }
    }
    $null
}

function Get-OrtooOpenIn($Paths) {
    try {
        $s = ([IO.File]::ReadAllText($Paths.Settings) -replace '^\uFEFF', '') | ConvertFrom-Json
        if ([string]$s.openIn -eq 'browser') { return 'browser' }
    } catch { }
    'window'
}

function Invoke-OrtooOpen([string]$Kind, [string]$Target, [string]$Arguments = '') {
    if ($env:ORTOO_TEST_OPEN_LOG) {
        $line = if ($Kind -eq 'edge') { "edge|$Target|$Arguments" } else { "browser|$Target" }
        [IO.File]::AppendAllText($env:ORTOO_TEST_OPEN_LOG, "$line`r`n")
        return
    }
    if ($Kind -eq 'edge') { Start-Process -FilePath $Target -ArgumentList $Arguments } else { Start-Process $Target }
}

# Opens Ortoo on this port as settings.json says; returns the line saying how.
function Open-OrtooPage($Paths, [int]$Port) {
    $url = "http://localhost:$Port/"
    $how = Get-OrtooOpenIn $Paths
    $edge = if ($how -eq 'window') { Find-OrtooEdge } else { $null }
    if ($edge) {
        Invoke-OrtooOpen 'edge' $edge "--app=$($url)?window=app"
        return 'Opening Ortoo in its own window (Edge).'
    }
    Invoke-OrtooOpen 'browser' $url
    if ($how -eq 'browser') { return 'Opening Ortoo in the browser (Settings: my browser).' }
    'Edge was not found: opening Ortoo in the browser.'
}
