# ortoo-still-running.ps1 - the box Ortoo shows when its last page (window) closed while it keeps
# running (server.js, "still running box"; p018 step 1). Ortoo runs it hidden, one at a time, and
# ends it when a page comes back. It stops nothing itself: Ortoo reads the answer and acts (Stop
# Ortoo goes through the same checks and questions as the page's Stop Ortoo button). Open Ortoo
# opens Ortoo here, as Start Ortoo does (Open-OrtooPage). The answer is one output line:
#
#   answer=<open|stop|leave|close|wait|force|ok|shutdown> dontshow=<0|1>
#
#   -Mode ask       "Ortoo is still running, and your station is still on the air.": Open Ortoo
#                   (the default button), Stop Ortoo, Leave it running, and a "Don't show this
#                   again" tick box. The X or Esc: close (as Leave it running; the tick
#                   box still counts). -ModemOff (Modem off V1; the server passes it while the
#                   modem is off): "Ortoo is still running. The modem is off: your station is not
#                   on the air.", the same buttons (Get-OrtooStillText).
#   -Mode question  -Text (Stop's question, as the page asks it): Wait (default) or Stop anyway.
#   -Mode message   -Text (why Stop cannot run now): OK.
# -Port: Ortoo's HTTP port (for Open Ortoo). -ParentPid: Ortoo's process, -ParentStart: its start
# time as Node has it (ms since 1970, 0 = not checked: a little after Windows started it); gone
# before or while the box is open (or that pid now another program's, started more than 2 s after
# it): the box closes, "answer=close". Windows shutting down: no box, "answer=shutdown".
# Never waits for anything else: unanswered, the box stays until a page comes back or Ortoo ends.
# Tests: -Answer <answer> [-DontShow] answers without a window; ORTOO_TEST_SHUTTING_DOWN=1 acts as
# a shutdown; ORTOO_TEST_OPEN_LOG / ORTOO_TEST_EDGE as for Start (Open-OrtooPage);
# ORTOO_TEST_PARENT_ONLY=1: only the check for Ortoo gone, "parent=gone" or "parent=alive", no box.
# ORTOO_TEST_TEXT_ONLY=1: only the box's words, "text=<words>", no box.
# Exit code: 0; 2 for a wrong -Mode or -Answer.

param([string]$Mode = 'ask', [int]$Port = 0, [int]$ParentPid = 0, [double]$ParentStart = 0, [string]$Text = '', [string]$Answer, [switch]$DontShow, [switch]$ModemOff)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'ortoo-common.ps1')
Set-OrtooUtf8Output

$answers = @{ ask = @('open', 'stop', 'leave', 'close'); question = @('wait', 'force', 'close'); message = @('ok', 'close') }
if (-not $answers.ContainsKey($Mode)) { [Console]::Error.WriteLine("ortoo-still-running.ps1: unknown -Mode '$Mode'"); exit 2 }
$given = $PSBoundParameters.ContainsKey('Answer')
if ($given -and ($answers[$Mode] -notcontains $Answer)) { [Console]::Error.WriteLine("ortoo-still-running.ps1: -Answer '$Answer' is not one of $($answers[$Mode] -join ', ')"); exit 2 }

function Write-Answer([string]$A, [bool]$Dont) { [Console]::Out.WriteLine("answer=$A dontshow=$(if ($Dont) { 1 } else { 0 })") }

function Test-ParentGone {
    if ($ParentPid -le 0) { return $false }
    try {
        $p = Get-Process -Id $ParentPid -ErrorAction Stop
        if ($p.HasExited) { return $true }
        if ($ParentStart -gt 0) {
            $ms = ($p.StartTime.ToUniversalTime() - [datetime]'1970-01-01').TotalMilliseconds
            if ($ms - $ParentStart -gt 2000) { return $true }   # started after Ortoo: the pid is another program's now
        }
        return $false
    } catch { return $true }
}

function Test-ShuttingDown {
    if ($env:ORTOO_TEST_SHUTTING_DOWN -eq '1') { return $true }
    try {
        Add-Type -Name W -Namespace OrtooStill -MemberDefinition '[DllImport("user32.dll")] public static extern int GetSystemMetrics(int index);'
        return [OrtooStill.W]::GetSystemMetrics(0x2000) -ne 0   # SM_SHUTTINGDOWN
    } catch { return $false }
}

# Open Ortoo: as Start Ortoo opens it (its own window, or the browser). A failure is said, and the
# answer stands (Ortoo keeps running either way).
function Open-Ortoo {
    try {
        $paths = Get-OrtooPaths
        [Console]::Out.WriteLine((Open-OrtooPage $paths $Port))
    } catch { [Console]::Out.WriteLine("Ortoo could not be opened: $($_.Exception.Message)") }
}

if (Test-ShuttingDown) { Write-Answer 'shutdown' $false; exit 0 }
if ($given) {
    if ($Answer -eq 'open') { Open-Ortoo }
    Write-Answer $Answer ([bool]$DontShow)
    exit 0
}
$words = if ($Mode -eq 'ask') { Get-OrtooStillText -ModemOff:$ModemOff } else { $Text }
if ($env:ORTOO_TEST_TEXT_ONLY -eq '1') { [Console]::Out.WriteLine("text=$words"); exit 0 }
if ($env:ORTOO_TEST_PARENT_ONLY -eq '1') { [Console]::Out.WriteLine("parent=$(if (Test-ParentGone) { 'gone' } else { 'alive' })"); exit 0 }
if (Test-ParentGone) { Write-Answer 'close' $false; exit 0 }

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
[System.Windows.Forms.Application]::EnableVisualStyles()

$script:result = 'close'
$font = [System.Drawing.SystemFonts]::MessageBoxFont
$form = New-Object System.Windows.Forms.Form -Property @{
    Text = 'Ortoo'; TopMost = $true; StartPosition = 'CenterScreen'; FormBorderStyle = 'FixedDialog'
    MaximizeBox = $false; MinimizeBox = $false; ShowInTaskbar = $true; KeyPreview = $true
    AutoSize = $true; AutoSizeMode = 'GrowAndShrink'; Font = $font
}
$stack = New-Object System.Windows.Forms.FlowLayoutPanel -Property @{ FlowDirection = 'TopDown'; AutoSize = $true; WrapContents = $false; Padding = New-Object System.Windows.Forms.Padding(16, 16, 8, 12) }
$label = New-Object System.Windows.Forms.Label -Property @{
    Text = $words; AutoSize = $true; MaximumSize = New-Object System.Drawing.Size(440, 0)
    Margin = New-Object System.Windows.Forms.Padding(0, 0, 0, 12)
}
$stack.Controls.Add($label)
$tick = $null
if ($Mode -eq 'ask') {
    $tick = New-Object System.Windows.Forms.CheckBox -Property @{ Text = "Don't show this again"; AutoSize = $true; Margin = New-Object System.Windows.Forms.Padding(0, 0, 0, 12) }
    $stack.Controls.Add($tick)
}
$row = New-Object System.Windows.Forms.FlowLayoutPanel -Property @{ FlowDirection = 'LeftToRight'; AutoSize = $true; WrapContents = $false }
function Add-Button([string]$Caption, [string]$Result) {
    $b = New-Object System.Windows.Forms.Button -Property @{ Text = $Caption; AutoSize = $true; MinimumSize = New-Object System.Drawing.Size(96, 30); Margin = New-Object System.Windows.Forms.Padding(0, 0, 8, 0) }
    $b.Tag = $Result
    $b.Add_Click({ param($s, $e) $script:result = [string]$s.Tag; $form.Close() })
    $row.Controls.Add($b)
    $b
}
switch ($Mode) {
    'ask' {
        $first = Add-Button 'Open Ortoo' 'open'
        [void](Add-Button 'Stop Ortoo' 'stop')
        [void](Add-Button 'Leave it running' 'leave')
        $form.AcceptButton = $first
    }
    'question' {
        $first = Add-Button 'Wait' 'wait'
        [void](Add-Button 'Stop anyway' 'force')
        $form.AcceptButton = $first
        $form.CancelButton = $first
    }
    'message' {
        $first = Add-Button 'OK' 'ok'
        $form.AcceptButton = $first
        $form.CancelButton = $first
    }
}
$stack.Controls.Add($row)
$form.Controls.Add($stack)
# Esc in the ask box: as its X (Leave it running; a ticked "Don't show this again" is saved).
$form.Add_KeyDown({ param($s, $e) if ($e.KeyCode -eq 'Escape' -and $Mode -eq 'ask') { $script:result = 'close'; $form.Close() } })
$form.Add_Shown({ $form.Activate(); $first.Focus() })
# Windows shutting down: the box closes (never holds the shutdown up).
$form.Add_FormClosing({ param($s, $e) if ($e.CloseReason -eq 'WindowsShutDown') { $script:result = 'shutdown' } })
# Ortoo gone while the box is open: it closes.
$timer = New-Object System.Windows.Forms.Timer -Property @{ Interval = 1000 }
$timer.Add_Tick({ if (Test-ParentGone) { $script:result = 'close'; $form.Close() } })
$timer.Start()
# Ortoo starts this hidden, and Windows applies that to the first window the process shows: a
# 1x1 transparent owner takes it (as Ortoo's folder picker does), so the box itself shows, on top.
$owner = New-Object System.Windows.Forms.Form -Property @{
    TopMost = $true; ShowInTaskbar = $false; FormBorderStyle = 'None'; Opacity = 0
    StartPosition = 'Manual'; Size = New-Object System.Drawing.Size(1, 1); Location = New-Object System.Drawing.Point(0, 0)
}
$owner.Show()
[Console]::Out.WriteLine('box: shown')   # (tests: a window was shown)
[void]$form.ShowDialog($owner)
$owner.Close()
$timer.Stop()
$dont = ($null -ne $tick) -and $tick.Checked -and ($script:result -ne 'shutdown')
if ($script:result -eq 'open') { Open-Ortoo }
Write-Answer $script:result $dont
exit 0
