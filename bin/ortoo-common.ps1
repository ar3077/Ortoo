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
    $si = New-Object Diagnostics.ProcessStartInfo 'powershell.exe'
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
    $r
}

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
      return SetConsoleMode(h, want) ? want : -1;
    } finally { CloseHandle(h); }
  }
  public static void Restore() { IntPtr w = GetConsoleWindow(); if (w != IntPtr.Zero) ShowWindow(w, 9); }   // SW_RESTORE
}
'@
function Initialize-OrtooConsole {
    if (-not ('OrtooConsole' -as [type])) { Add-Type -TypeDefinition $OrtooConsoleSource }
}

