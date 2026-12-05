# ortoo-common.ps1 - shared by ortoo-start.ps1, ortoo-stop.ps1 and ortoo-setup.ps1 (dot-sourced:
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
#    "modem": {"pid": 1240, "started": "...", "exe": "C:\\...\\vardefm.exe"}}
# started = the process's StartTime in UTC, round-trip format. An entry counts only while that pid
# is still the process with that start time and exe: a pid Windows has given to another program
# since is never touched.

$OrtooBin = $PSScriptRoot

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

# station.json (in the data folder; written by Station Setup, read by Start and run-modem.ps1):
#   {"version": 1, "audioIn": "...", "audioOut": "...", "ptt": "rts:COM5", "txDelay": 0.25,
#    "mode": "narrow", "cmdPort": 8300, "kissPort": 8100, "txGain": 1.0, "extraArgs": []}
# audioIn / audioOut / ptt are needed; the rest has defaults (txGain absent or null: no --tx-gain).
# Returns File, Text (as read), Station (parsed) and Error (the reason it can't be used, or $null).
function Read-OrtooStation($Paths) {
    $f = Join-Path $Paths.DataDir 'station.json'
    $r = [pscustomobject]@{ File = $f; Text = $null; Station = $null; Error = $null }
    if (-not (Test-Path -LiteralPath $f -PathType Leaf)) {
        $r.Error = "This station is not set up yet ($f is missing). Run Ortoo Station Setup first."
        return $r
    }
    try {
        $r.Text = [IO.File]::ReadAllText($f)
        $r.Station = ($r.Text -replace '^\uFEFF', '') | ConvertFrom-Json
    } catch {
        $r.Error = "$f could not be read ($($_.Exception.Message)). Run Ortoo Station Setup to write it again."
        return $r
    }
    $missing = @('audioIn', 'audioOut', 'ptt' | Where-Object { -not ([string]$r.Station.$_).Trim() })
    if ($missing) { $r.Error = "$f has no $($missing -join ', '). Run Ortoo Station Setup first."; return $r }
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

# vardefm's arguments for this station: modem --mode --audio-in --audio-out --ptt --txdelay --port
# --kiss-port [--tx-gain] [extraArgs...].
function Get-OrtooModemArgs($Station) {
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

# "vardefm.exe, pid 1234 (C:\...\vardefm.exe)" for messages.
function Get-OrtooProcessLabel([int]$Id) {
    $w = Get-CimInstance Win32_Process -Filter "ProcessId=$Id" -ErrorAction SilentlyContinue
    if (-not $w) { return "pid $Id" }
    if ($w.ExecutablePath) { "$($w.Name), pid $Id ($($w.ExecutablePath))" } else { "$($w.Name), pid $Id" }
}

# "vardefm devices", parsed: In, Out (audio device names as listed), Cm108 (device paths), Serial
# (port names), Error ($null, or why the list could not be read).
function Get-OrtooDevices([string]$Vardefm) {
    $r = [pscustomobject]@{ In = @(); Out = @(); Cm108 = @(); Serial = @(); Error = $null }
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
    $in = New-Object Collections.Generic.List[string]; $o = New-Object Collections.Generic.List[string]
    $cm = New-Object Collections.Generic.List[string]; $se = New-Object Collections.Generic.List[string]
    $sec = $null
    foreach ($line in ($text -split "`r?`n")) {
        if ($line -match '^Audio input devices') { $sec = $in }
        elseif ($line -match '^Audio output devices') { $sec = $o }
        elseif ($line -match '^CM108') { $sec = $cm }
        elseif ($line -match '^Serial ports') { $sec = $se }
        elseif ($line -match '^\S') { $sec = $null }
        elseif ($null -ne $sec -and $line -match '^  (\S.*?)\s*$' -and $Matches[1] -notmatch '^(none found|cannot list)') {
            $item = $Matches[1]
            if ([object]::ReferenceEquals($sec, $cm)) { if ($item -match '  path: (.+)$') { $cm.Add($Matches[1]) } } else { $sec.Add($item) }
        }
    }
    $r.In = $in.ToArray(); $r.Out = $o.ToArray(); $r.Cm108 = $cm.ToArray(); $r.Serial = $se.ToArray()
    $r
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

# run.json for these processes (role -> Process; $null roles left out).
function Write-OrtooRun($Paths, $Procs) {
    $o = [ordered]@{}
    foreach ($role in 'ortoo', 'modem') {
        if (-not $Procs[$role]) { continue }
        $s = Get-OrtooProcessStamp $Procs[$role].Id
        if ($s) { $o[$role] = [ordered]@{ pid = $s.pid; started = $s.started; exe = $s.exe } }
    }
    Write-OrtooFile (Get-OrtooRunPath $Paths) ($o | ConvertTo-Json -Depth 3)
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

