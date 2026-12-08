# uia-drive.ps1 - drives an interactive installer / uninstaller through UI Automation, for
# installer-test (the boxes and pages a silent run never shows).
#
#   pwsh -NoProfile -ExecutionPolicy Bypass -File uia-drive.ps1 -Exe <exe> [-ProcRe <regex>] [-TimeoutS <s>]
#
# PowerShell 7 (pwsh): Windows PowerShell 5.1's UI Automation client sees Inno's buttons as panes
# with no Invoke pattern, and none at all in a task dialog. The program's arguments come in
# $env:OT_UIA_ARGS, a JSON array of strings (no quoting through a command line).
#
# Rules come in $env:OT_UIA_RULES: a JSON array of { "re": "<regex on a window's text>",
# "click": "<a control's name>" or [<names>, in order] }. Every 300 ms each top-level window of the program (the started
# process, its descendants, and any process whose name matches -ProcRe: Inno's uninstaller runs a
# copy of itself from %TEMP%) is read: its title and the names of its controls. The first rule
# whose regex matches a window's text clicks (invokes, selects or toggles) the named control.
# Output, one JSON object per line:
#   {"seen": <window text>, "controls": [<names>]}   each time a window's text changes
#   {"click": <name>, "on": <window text>}           each action
#   {"done": true, "exit": <code or null>, "timedOut": <bool>}
# Opens the program's own windows on the desktop; no console.

param([Parameter(Mandatory = $true)][string]$Exe, [string]$ProcRe = '', [int]$TimeoutS = 180)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
Add-Type -Name W -Namespace OrtooUia -MemberDefinition '[DllImport("user32.dll")] public static extern bool PostMessage(System.IntPtr h, int m, System.IntPtr w, System.IntPtr l);'
[Console]::OutputEncoding = New-Object Text.UTF8Encoding $false

function Out-Json($o) { [Console]::Out.WriteLine(($o | ConvertTo-Json -Compress -Depth 4)) }

# (Windows PowerShell 5.1: ConvertFrom-Json gives a JSON array as ONE object; foreach unrolls it.)
$rules = @()
if ($env:OT_UIA_RULES) { foreach ($r in (ConvertFrom-Json $env:OT_UIA_RULES)) { $rules += $r } }
$argv = @()
if ($env:OT_UIA_ARGS) { foreach ($a in (ConvertFrom-Json $env:OT_UIA_ARGS)) { $argv += [string]$a } }

$psi = New-Object Diagnostics.ProcessStartInfo
$psi.FileName = $Exe
$psi.Arguments = (@($argv | ForEach-Object { if ($_ -match '[\s"]') { '"' + ($_ -replace '"', '\"') + '"' } else { $_ } }) -join ' ')
$psi.UseShellExecute = $true   # no handle inheritance: the program never holds this script's output open
$proc = [Diagnostics.Process]::Start($psi)
$known = New-Object 'Collections.Generic.HashSet[int]'
$null = $known.Add($proc.Id)

$UIA = [Windows.Automation.AutomationElement]
$TS = [Windows.Automation.TreeScope]
$last = @{}
$deadline = (Get-Date).AddSeconds($TimeoutS)
$quietSince = $null
$timedOut = $false

function Get-Text($w) {
    $names = New-Object Collections.Generic.List[string]
    $names.Add([string]$w.Current.Name)
    foreach ($e in $w.FindAll($TS::Descendants, [Windows.Automation.Condition]::TrueCondition)) {
        $n = [string]$e.Current.Name
        if ($n) { $names.Add($n) }
    }
    return $names
}

function Invoke-Named($w, [string]$name) {
    foreach ($e in $w.FindAll($TS::Descendants, [Windows.Automation.Condition]::TrueCondition)) {
        if ([string]$e.Current.Name -ne $name -or -not $e.Current.IsEnabled) { continue }
        # (Windows PowerShell 5.1 does not fill TryGetCurrentPattern's out parameter.)
        $has = @($e.GetSupportedPatterns() | ForEach-Object { $_.ProgrammaticName })
        if ($has -contains 'InvokePatternIdentifiers.Pattern') { $e.GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern).Invoke(); return $true }
        if ($has -contains 'SelectionItemPatternIdentifiers.Pattern') { $e.GetCurrentPattern([Windows.Automation.SelectionItemPattern]::Pattern).Select(); return $true }
        if ($has -contains 'TogglePatternIdentifiers.Pattern') { $e.GetCurrentPattern([Windows.Automation.TogglePattern]::Pattern).Toggle(); return $true }
        # No pattern (seen while a window is still coming up): a native button gets BM_CLICK, posted (a click can run a modal box).
        $h = [IntPtr][int]$e.Current.NativeWindowHandle
        if ($h -ne [IntPtr]::Zero) { $null = [OrtooUia.W]::PostMessage($h, 0x00F5, [IntPtr]::Zero, [IntPtr]::Zero); return $true }
    }
    return $false
}

while ($true) {
    if ((Get-Date) -gt $deadline) {
        $timedOut = $true
        foreach ($p in @(Get-CimInstance Win32_Process -Property ProcessId, Name)) {
            if ($known.Contains([int]$p.ProcessId) -or ($ProcRe -and $p.Name -match $ProcRe)) { try { Stop-Process -Id $p.ProcessId -Force } catch { } }
        }
        break
    }
    # The program's processes: the started one, its descendants, and -ProcRe's.
    $all = @(Get-CimInstance Win32_Process -Property ProcessId, ParentProcessId, Name)
    $grew = $true
    while ($grew) {
        $grew = $false
        foreach ($p in $all) { if ($known.Contains([int]$p.ParentProcessId) -and $known.Add([int]$p.ProcessId)) { $grew = $true } }
    }
    $alive = @($all | Where-Object { $known.Contains([int]$_.ProcessId) -or ($ProcRe -and $_.Name -match $ProcRe) })
    if (-not $alive.Count) {
        if (-not $quietSince) { $quietSince = Get-Date }
        if (((Get-Date) - $quietSince).TotalSeconds -ge 3) { break }
        Start-Sleep -Milliseconds 300
        continue
    }
    $quietSince = $null
    foreach ($p in $alive) {
        $cond = New-Object Windows.Automation.PropertyCondition($UIA::ProcessIdProperty, [int]$p.ProcessId)
        foreach ($w in $UIA::RootElement.FindAll($TS::Children, $cond)) {
            try {
                $names = Get-Text $w
                $text = ($names -join "`n")
                $key = [string]$w.Current.NativeWindowHandle
                if ($last[$key] -ne $text) { $last[$key] = $text; Out-Json @{ seen = $text; controls = @($names | Select-Object -Skip 1) } }
                foreach ($r in $rules) {
                    if ($text -match $r.re) {
                        foreach ($c in @($r.click)) {
                            if (Invoke-Named $w $c) { Out-Json @{ click = $c; on = $text }; Start-Sleep -Milliseconds 400 }
                        }
                        Start-Sleep -Milliseconds 300
                        break
                    }
                }
            } catch { Out-Json @{ error = [string]$_ } }
        }
    }
    Start-Sleep -Milliseconds 300
}
$code = $null
try { if ($proc.HasExited) { $code = $proc.ExitCode } } catch { }
Out-Json @{ done = $true; exit = $code; timedOut = $timedOut }
