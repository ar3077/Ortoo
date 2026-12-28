# ortoo-start.ps1 - "Start Ortoo": starts the modem and Ortoo for this station, each in a console
# window of its own (conhost.exe, minimized; run-modem.ps1 / run-ortoo.ps1), then opens Ortoo (its
# own window, or the browser: settings.json openIn, Open-OrtooPage), unless a page of Ortoo's is open already (GET /api/pages; an old tab gets 6 s to
# reconnect): then a box says so (one at a time; it closes by itself after 15 s), and no second tab
# opens. Two Starts at once (a double click): only one of them decides about the tab. The shortcut:
#
#   powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "<bin>\ortoo-start.ps1"
#
# Steps: station.json (Station Setup writes it) must be there and complete (if not, it offers to
# open Ortoo Station Setup). What run.json names and is still running is left as it is (a second
# Start only opens the browser; with one of the two gone, only that one is started). Before the modem starts: its ports (station.json's cmdPort,
# cmdPort + 1, kissPort) must be free - a modem Start did not start (the USB-stick bundle's, one
# run by hand) holding them is a refusal - and "vardefm devices" must list the station's sound
# devices and PTT port. A sound device whose name changed only in Windows' "N- " prefix (another
# USB port) is offered to be saved under its new name (DECISIONS 2b #4). Before Ortoo starts: an
# Ortoo started another way on this data folder (its port.txt) is a refusal, and so is the USB-stick
# bundle's Ortoo or modem running at all. One Start at a time per data folder (a named mutex): a
# second click waits for the first, then finds what it started. A console Start gives up on is
# ended, so nothing runs that run.json does not name. run.json is written
# as each one starts; Ortoo's port comes from its port.txt (it moves up from 3000 if that is in use).
#
# Problems go to a message box (and the output); a device not plugged in to a box with "Open Station
# Setup" and "Cancel" (0.1.9 part 3). For tests: -Answer yes|no answers the question
# and turns every message box off; -NoBrowser; -Timeout <s> for each wait (default 20).
# -NoPageBox: no "Its page is already open" box (Station Setup's "Start Ortoo now?" and the
# installer's finish page: started from a background process, the box would open behind other
# windows, and the operator is looking at the page anyway).
# The modem off mark (Modem off V1: settings.json "modemOff": true, set by Ortoo's "Modem off only",
# kept over restarts): a Start with Ortoo not running turns the modem on again (the mark cleared),
# also after a full Stop, a crash or a PC restart. -KeepModemOff (only the update, the installer and
# Station Setup, after they stopped a running Ortoo): the mark kept, Ortoo started without the modem
# and without its port and device checks (another program, such as VARA FM, may hold them). A Start
# while Ortoo runs with the mark set only opens the page.
# Exit code: 0 Ortoo is running (started, or was already), 1 not started (the reason given),
# 2 Start itself failed.

param([switch]$NoBrowser, [int]$Timeout = 20, [ValidateSet('yes', 'no')][string]$Answer, [switch]$NoPageBox, [switch]$KeepModemOff)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'ortoo-common.ps1')
$Unattended = $PSBoundParameters.ContainsKey('Answer')

function Say([string]$Line) { [Console]::Out.WriteLine($Line) }
function Tell([string]$Text) {
    Say $Text
    if ($Unattended) { return }
    try {
        Add-Type -AssemblyName System.Windows.Forms
        [void][Windows.Forms.MessageBox]::Show($Text, 'Start Ortoo', 'OK', 'Warning')
    } catch { }
}
# An information box (orange3 J): one at a time (a named mutex: a Start while another Start's box is
# open shows none), and it closes by itself after 15 s (MessageBoxTimeout). ORTOO_START_BOX_SECONDS
# sets that time, for tests only.
function Inform([string]$Text) {
    Say $Text
    if ($Unattended) { return }
    $boxLock = New-Object Threading.Mutex($false, 'Local\OrtooStartBox')
    $mine = $false
    try { $mine = $boxLock.WaitOne(0) } catch [Threading.AbandonedMutexException] { $mine = $true }
    if (-not $mine) { Say "(another Start's box is open: no second box)"; $boxLock.Dispose(); return }
    try {
        $seconds = 15
        if ($env:ORTOO_START_BOX_SECONDS -match '^\d+$') { $seconds = [int]$env:ORTOO_START_BOX_SECONDS }
        Add-Type -AssemblyName System.Windows.Forms
        Add-Type -Name Box -Namespace OrtooStart -MemberDefinition '[DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int MessageBoxTimeoutW(System.IntPtr owner, string text, string caption, uint type, ushort lang, uint ms);'
        # On top (an owner that is): a box behind the browser looks like nothing happened.
        $owner = New-Object Windows.Forms.Form -Property @{ TopMost = $true; ShowInTaskbar = $false; Opacity = 0 }
        $owner.Show()
        # MB_OK | MB_ICONINFORMATION. An OK-only box that times out returns IDOK too (not 32000, as
        # documented elsewhere): open for its whole time = closed by itself.
        $watch = [Diagnostics.Stopwatch]::StartNew()
        try { $null = [OrtooStart.Box]::MessageBoxTimeoutW($owner.Handle, $Text, 'Start Ortoo', 0x40, 0, [uint32]($seconds * 1000)) } finally { $owner.Dispose() }
        if ($watch.ElapsedMilliseconds -ge ($seconds * 1000 - 250)) { Say "(the box closed by itself after $seconds s)" }
    } catch { } finally {
        try { $boxLock.ReleaseMutex() } catch { }
        $boxLock.Dispose()
    }
}
function Ask([string]$Text) {
    if ($Unattended) { Say "$Text`r`n(answer: $Answer)"; return ($Answer -eq 'yes') }
    Add-Type -AssemblyName System.Windows.Forms
    $a = [Windows.Forms.MessageBox]::Show($Text, 'Start Ortoo', 'YesNo', 'Question')
    Say "$Text`r`n(answer: $a)"
    $a -eq 'Yes'
}

# Ortoo Station Setup, opened now (hidden PowerShell: Setup shows its own dialog). Tests:
# ORTOO_TEST_SETUP_LOG gets "setup: <ortoo-setup.ps1>" instead; -Answer alone opens nothing.
function Open-Setup {
    $setup = Join-Path $OrtooBin 'ortoo-setup.ps1'
    if ($env:ORTOO_TEST_SETUP_LOG) { [IO.File]::AppendAllText($env:ORTOO_TEST_SETUP_LOG, "setup: $setup`r`n"); Say "Ortoo Station Setup opened: $setup"; return }
    if ($Unattended) { Say "(-Answer: Ortoo Station Setup not opened: $setup)"; return }
    Start-Process -FilePath (Get-OrtooPowerShell) -ArgumentList @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', ('"' + $setup + '"')) -WindowStyle Hidden
}

# (0.1.9 part 3, item 1) A refusal that Station Setup can mend: a warning box with "Open Station
# Setup" (the default) and "Cancel" (also the X and Esc). $true for Open Station Setup. -Answer
# yes|no answers it without a window.
function Ask-Setup([string]$Text) {
    Say $Text
    if ($Unattended) {
        Say "(buttons: Open Station Setup | Cancel; answer: $(if ($Answer -eq 'yes') { 'Open Station Setup' } else { 'Cancel' }))"
        return ($Answer -eq 'yes')
    }
    $script:setupChoice = $false
    try {
        Add-Type -AssemblyName System.Windows.Forms
        Add-Type -AssemblyName System.Drawing
        [System.Windows.Forms.Application]::EnableVisualStyles()
        $font = [System.Drawing.SystemFonts]::MessageBoxFont
        $form = New-Object System.Windows.Forms.Form -Property @{
            Text = 'Start Ortoo'; TopMost = $true; StartPosition = 'CenterScreen'; FormBorderStyle = 'FixedDialog'
            MaximizeBox = $false; MinimizeBox = $false; ShowInTaskbar = $true; AutoSize = $true; AutoSizeMode = 'GrowAndShrink'; Font = $font
        }
        $stack = New-Object System.Windows.Forms.FlowLayoutPanel -Property @{ FlowDirection = 'TopDown'; AutoSize = $true; WrapContents = $false; Padding = New-Object System.Windows.Forms.Padding(16, 16, 16, 12) }
        $top = New-Object System.Windows.Forms.FlowLayoutPanel -Property @{ FlowDirection = 'LeftToRight'; AutoSize = $true; WrapContents = $false; Margin = New-Object System.Windows.Forms.Padding(0, 0, 0, 14) }
        $icon = New-Object System.Windows.Forms.PictureBox -Property @{ Image = [System.Drawing.SystemIcons]::Warning.ToBitmap(); SizeMode = 'AutoSize'; Margin = New-Object System.Windows.Forms.Padding(0, 0, 12, 0) }
        $label = New-Object System.Windows.Forms.Label -Property @{ Text = $Text; AutoSize = $true; MaximumSize = New-Object System.Drawing.Size(460, 0) }
        $top.Controls.Add($icon); $top.Controls.Add($label)
        $row = New-Object System.Windows.Forms.FlowLayoutPanel -Property @{ FlowDirection = 'RightToLeft'; AutoSize = $true; WrapContents = $false; Anchor = 'Right' }
        $cancel = New-Object System.Windows.Forms.Button -Property @{ Text = 'Cancel'; AutoSize = $true; MinimumSize = New-Object System.Drawing.Size(96, 30); DialogResult = 'Cancel' }
        $open = New-Object System.Windows.Forms.Button -Property @{ Text = 'Open Station Setup'; AutoSize = $true; MinimumSize = New-Object System.Drawing.Size(96, 30); DialogResult = 'OK'; Margin = New-Object System.Windows.Forms.Padding(0, 3, 8, 3) }
        $row.Controls.Add($cancel); $row.Controls.Add($open)
        $stack.Controls.Add($top); $stack.Controls.Add($row)
        $form.Controls.Add($stack)
        $form.AcceptButton = $open
        $form.CancelButton = $cancel
        $form.Add_Shown({ $form.Activate(); $open.Focus() })
        # The shortcut runs Start hidden, and Windows applies that to the first window the process
        # shows: a 1x1 transparent owner takes it (as in ortoo-still-running.ps1), so the box shows.
        $owner = New-Object System.Windows.Forms.Form -Property @{
            TopMost = $true; ShowInTaskbar = $false; FormBorderStyle = 'None'; Opacity = 0
            StartPosition = 'Manual'; Size = New-Object System.Drawing.Size(1, 1); Location = New-Object System.Drawing.Point(0, 0)
        }
        $owner.Show()
        try { $script:setupChoice = ($form.ShowDialog($owner) -eq 'OK') } finally { $owner.Close(); $form.Dispose() }
    } catch { }
    Say "(answer: $(if ($script:setupChoice) { 'Open Station Setup' } else { 'Cancel' }))"
    $script:setupChoice
}

$roleName = @{ modem = 'modem'; ortoo = 'Ortoo' }

# The devices station.json names, checked against "vardefm devices". Returns $true to go on.
function Test-Devices($Read, $Vardefm) {
    $dev = Get-OrtooDevices $Vardefm
    if ($dev.Error) { Tell "Not started: the modem's device list could not be read. $($dev.Error)"; return $false }
    $chk = Test-OrtooStationDevices $Read.Station $dev
    $missing = @($chk.Missing)
    $renamed = @($chk.Renamed)
    # The COM ports there are, by their Windows names (which one is the interface now?).
    $portsNow = if ($chk.PortMissing) { "COM ports now: $(Get-OrtooSerialPortsText @($dev.Serial) (Get-OrtooSerialNames)).`r`n`r`n" } else { '' }
    if ($missing.Count) {
        $text = "Not started: the radio interface is not plugged in, or Windows gave it a new name.`r`n`r`n" +
            "Not found: $($missing -join '; ').`r`n`r`n" + $portsNow +
            "Plug it into the same USB port as before, or run Ortoo Station Setup to choose it again."
        if (Ask-Setup $text) { Open-Setup }
        return $false
    }
    if ($renamed.Count) {
        $lines = ($renamed | ForEach-Object { "  $($_.What): '$($_.Was)' is now '$($_.Now)'" }) -join "`r`n"
        $q = "Windows gave the radio interface a new name (was it plugged into another USB port?):`r`n`r`n$lines`r`n`r`n" +
            "Save the new name and start Ortoo?`r`n`r`nIf you do, redo the Audio Level Check afterwards (Ortoo: Settings, Audio Level Check...): Windows may have set other levels for it."
        if (-not (Ask $q)) { Say 'Not started: the new name was not saved.'; return $false }
        $r = $Read
        foreach ($x in $renamed) {
            Set-OrtooStationString $r $x.Key $x.Now
            $r = Read-OrtooStation $Paths
            if ($r.Error) { throw $r.Error }
        }
        Say "station.json saved with the new name."
    }
    $true
}

# Ortoo's port, once it answers: port.txt names this pid and /api/state answers. 0 if it stops,
# -1 if it doesn't answer in time.
function Wait-Ortoo($Proc) {
    $end = (Get-Date).AddSeconds($Timeout)
    while ((Get-Date) -lt $end) {
        $pf = Read-OrtooPortFile $Paths
        if ($pf -and $pf.Pid -eq $Proc.Id -and (Test-OrtooHttp $pf.Port)) { return $pf.Port }
        if ($Proc.HasExited) { return 0 }
        Start-Sleep -Milliseconds 200
    }
    -1
}

$code = 0
try {
    $Paths = Get-OrtooPaths
    if (-not $Paths.Node) { Tell "Not started: node.exe was not found ($($Paths.Layout) layout, $($Paths.Root))."; exit 1 }
    if (-not $Paths.Vardefm) { Tell "Not started: vardefm.exe was not found ($($Paths.Layout) layout, $($Paths.Root))."; exit 1 }
    $null = New-Item -ItemType Directory -Force -Path $Paths.DataDir
    $read = Read-OrtooStation $Paths
    if ($read.Error) {
        # Not set up (station.json missing, or without audioIn / audioOut / ptt): offer Ortoo Station
        # Setup. A station.json that can't be read is not offered it: Setup won't overwrite it.
        if ($read.NeedsSetup -and (Ask "Not started: $($read.Error)`r`n`r`nOpen it now?")) {
            Open-Setup
        } elseif (-not $read.NeedsSetup) { Tell "Not started: $($read.Error)" }
        exit 1
    }

    # One Start at a time per data folder (a second click while the first is busy): the second
    # waits, then finds what the first started in run.json.
    $key = Get-OrtooDataKey $Paths
    $mutex = Get-OrtooStartMutex $Paths
    try { $mine = $mutex.WaitOne(120000) } catch [Threading.AbandonedMutexException] { $mine = $true }
    if (-not $mine) { Tell 'Not started: another Start Ortoo for this station is still busy (2 minutes). Try again.'; exit 1 }

    # What is running already (run.json, still the same processes).
    $run = Read-OrtooRun $Paths
    if ($OrtooRunError) { Say $OrtooRunError }
    $procs = @{ ortoo = $null; modem = $null }
    foreach ($role in 'modem', 'ortoo') {
        $r = Resolve-OrtooRunEntry $(if ($run) { $run.$role } else { $null })
        if ($r -and $r.State -eq 'running') { $procs[$role] = $r.Process; Say ("{0} pid {1}: already running" -f $roleName[$role], $r.Pid) }
    }

    # The modem off mark (settings.json "modemOff"; Ortoo sets it at Modem off only).
    $setNow = Read-OrtooSettings $Paths
    $markOff = $setNow -and ($setNow.modemOff -eq $true)
    # Kept off: Ortoo runs with the mark (a Start then only opens the page), or -KeepModemOff. A modem
    # that runs all the same is never "off".
    $keepOff = $markOff -and -not $procs.modem -and ($procs.ortoo -or $KeepModemOff)
    $needModem = -not $procs.modem -and -not $keepOff
    if ($keepOff -and $procs.ortoo) { Say 'The modem is off (Modem off in Ortoo): only the page is opened.' }
    elseif ($keepOff) { Say '-KeepModemOff: the modem stays off (Modem off in Ortoo); Ortoo starts without it.' }

    # Refusals, before anything starts.
    if ($needModem -or -not $procs.ortoo) {
        # The USB-stick bundle (its own data folder: it holds none of our ports while its modem is
        # off, yet its Ortoo would link to our modem and send the same relay queue).
        $b = Get-OrtooBundleProcesses | Select-Object -First 1
        if ($b) {
            $what = if ($b.Name -eq 'node.exe') { 'Ortoo' } else { 'modem' }
            Tell ("Not started: the USB-stick bundle's $what is running ($(Get-OrtooProcessLabel $b.ProcessId)). " +
                'Running both would use the radio twice and send queued items twice. Stop it with Ctrl+C in its window first.')
            exit 1
        }
    }
    if ($needModem) {
        # A digipeater (station.json "digi": true) needs a call sign vardefm takes for --digi.
        $digiWhy = Get-OrtooDigiProblem $read.Station (Get-OrtooCallsign $Paths)
        if ($digiWhy) { Tell "Not started: $digiWhy"; exit 1 }
        foreach ($p in (Get-OrtooModemPorts $read.Station)) {
            $owners = Get-OrtooPortOwners $p.Port
            if ($owners) {
                # The box in plain words (Ten 3): the program may be a normal window (VARA FM), so no
                # Ctrl+C; its pid and the port's role in station.json go to the output only.
                $who = ($owners | ForEach-Object { Get-OrtooProcessLabel $_ }) -join '; '
                $whoBox = ($owners | ForEach-Object { Get-OrtooProcessLabel $_ -NoPid }) -join '; '
                Say "Port $($p.Port), $($p.What), is in use by $who, which Start Ortoo did not start for this station."
                Tell "Not started: port $($p.Port), which the modem needs, is in use by $whoBox. Close that program, then start Ortoo again."
                exit 1
            }
        }
    }
    if (-not $procs.ortoo) {
        $pf = Read-OrtooPortFile $Paths
        $w = if ($pf) { Get-CimInstance Win32_Process -Filter "ProcessId=$($pf.Pid)" -ErrorAction SilentlyContinue } else { $null }
        if ($w -and $w.Name -eq 'node.exe' -and (Test-OrtooListening $pf.Port $pf.Pid)) {
            Tell ("Not started: an Ortoo that Start Ortoo did not start is already running on this station's data folder: $(Get-OrtooProcessLabel $pf.Pid), http://localhost:$($pf.Port)/. " +
                'Two would send the relay queue twice. Stop it first (Ctrl+C in its window).')
            exit 1
        }
    }
    if ($needModem -and -not (Test-Devices $read $Paths.Vardefm)) { exit 1 }
    # Ortoo not running, the mark set, no -KeepModemOff: the modem is turned on again (the rule: a
    # Start by the operator always starts the modem); Ortoo reads the mark when it starts.
    if ($markOff -and -not $keepOff -and -not $procs.ortoo) {
        $e = Set-OrtooJsonFile $Paths $Paths.Settings ([ordered]@{ modemOff = $false })
        if ($e) { Tell "Not started: the modem was off (Modem off in Ortoo) and settings.json could not be changed to turn it on: $e"; exit 1 }
        Say 'The modem was off: Start turns it on (settings.json "modemOff" cleared).'
    }

    # The consoles inherit this: Ctrl+C on, the data folder, the Documents folder, the same programs.
    Initialize-OrtooConsole
    $null = [OrtooConsole]::CtrlCOn()
    $env:ORTOO_SETTINGS = $Paths.Settings
    $env:ORTOO_DOCUMENTS = [Environment]::GetFolderPath('MyDocuments')
    if ($Paths.Layout -eq 'dev') { $env:ORTOO_NODE = $Paths.Node; $env:ORTOO_VARDEFM = $Paths.Vardefm }

    # A console Start gives up on is ended (nothing may run that run.json does not name); a program
    # that still runs in it after that is recorded after all.
    function Close-Console($R, [string]$Role, [string]$Want) {
        $late = Stop-OrtooStartedConsole $R $Want
        if ($late) {
            $procs[$Role] = $late
            Write-OrtooRun $Paths $procs $runStation
            Say ("{0} pid {1}: came up late and still runs (console {2}); in run.json: Stop Ortoo stops it" -f $roleName[$Role], $late.Id, $R.Conhost)
        }
    }
    $modemNote = ''
    $runStation = $null   # run.json's station block: set for a modem started now, else run.json's kept
    if ($needModem) {
        # What run-modem.ps1 reads in a moment (station.json, a new device name saved above included).
        $runStation = Get-OrtooRunStation (Read-OrtooStation $Paths).Station (Get-OrtooCallsign $Paths)
        $m = Start-OrtooConsole 'run-modem.ps1' 'vardefm.exe' $Timeout
        if ($m.Error) {
            Close-Console $m 'modem' 'vardefm.exe'
            Tell "Not started: the modem did not start ($($m.Error); console $($m.Conhost)). If its window stayed open, it says why."
            exit 1
        }
        Say "modem pid $($m.Pid): started (console $($m.Conhost))"
        $procs.modem = $m.Process
        Write-OrtooRun $Paths $procs $runStation
        $cmdPort = [int](Get-OrtooStationValue $read.Station 'cmdPort')
        $end = (Get-Date).AddSeconds($Timeout)
        while (-not (Test-OrtooListening $cmdPort $m.Pid)) {
            if ($m.Process.HasExited) { Tell "Not started: the modem stopped at once (exit code $($m.Process.ExitCode)). Its window says why."; exit 1 }
            if ((Get-Date) -gt $end) { Tell "Not started: the modem does not listen on port $cmdPort after $Timeout s. See its window (Stop Ortoo stops it)."; exit 1 }
            Start-Sleep -Milliseconds 200
        }
    }
    if ($procs.modem) { $modemNote = ' The modem is running: Stop Ortoo stops it.' }
    if (-not $procs.ortoo) {
        $o = Start-OrtooConsole 'run-ortoo.ps1' 'node.exe' $Timeout
        if ($o.Error) {
            Close-Console $o 'ortoo' 'node.exe'
            Tell "Ortoo did not start ($($o.Error); console $($o.Conhost)). If its window stayed open, it says why.$modemNote"
            exit 1
        }
        Say "Ortoo pid $($o.Pid): started (console $($o.Conhost))"
        $procs.ortoo = $o.Process
        Write-OrtooRun $Paths $procs $runStation
    }

    $port = Wait-Ortoo $procs.ortoo
    if ($port -eq 0) { Tell "Ortoo stopped at once. Its window says why.$modemNote"; exit 1 }
    if ($port -lt 0) { Tell "Ortoo runs, but does not answer after $Timeout s. See its window (Stop Ortoo stops it)."; exit 1 }
    # The modem may have died while Ortoo was starting (an audio or PTT error after it listened).
    if ($procs.modem.HasExited) {
        Tell "Ortoo is running (http://localhost:$port/), but the modem stopped (exit code $($procs.modem.ExitCode)). Its window says why; Stop Ortoo, fix it, then Start Ortoo again."
        exit 1
    }
    $url = "http://localhost:$port/"
    Say "Ortoo is running: $url"
    # Everything is started: the next Start need not wait for this one's page wait or box (a Start
    # that finds another one deciding about the tab skips that step: below).
    try { $mutex.ReleaseMutex() } catch { }
    # One Start at a time decides about the tab (p014 f): a double click's two Starts would each wait
    # 6 s for a page side by side, see none, and open two tabs. One that finds another Start in this
    # step leaves the tab to it (no box either). Released before the box (the box has its own
    # one-at-a-time lock); a Start that died holding it leaves it abandoned, which counts as free.
    # Only a Start that can open the browser takes it: a hidden -NoBrowser one (Station Setup without
    # Save, the updater, the installer) must not make the operator's Start skip (p014 f review).
    # ORTOO_START_PAGE_LOCK_TEST=1 (tests only): a -NoBrowser Start takes it too.
    $opensTab = (-not $NoBrowser) -or ($env:ORTOO_START_PAGE_LOCK_TEST -eq '1')
    $pageLock = New-Object Threading.Mutex($false, "Local\OrtooStartPage-$key")
    $pageMine = $false
    if ($opensTab) { try { $pageMine = $pageLock.WaitOne(0) } catch [Threading.AbandonedMutexException] { $pageMine = $true } }
    if ($opensTab -and -not $pageMine) {
        Say 'Another Start is opening the page: no new tab.'
        $pageLock.Dispose()
    } else {
        try {
            # A new tab only if no page is open. An old tab (after a restart, or Station Setup)
            # reconnects by itself within a few seconds: 6 s for it, asked every 500 ms (Wait-OrtooPage).
            $page = Wait-OrtooPage $port 6
            if ($page -eq 'open') { Say 'A page is already open: no new tab.' }
            else {
                if ($page -eq 'no-answer') { Say "Ortoo did not answer $($url)api/pages (6 s): opening the browser." }
                else { Say 'No page is open (waited 6 s): opening the browser.' }
                if ($NoBrowser) { Say '(-NoBrowser: the browser was not opened)' } else { Say (Open-OrtooPage $Paths $port) }
            }
        } finally {
            if ($pageMine) { try { $pageLock.ReleaseMutex() } catch { } }
            $pageLock.Dispose()
        }
        if ($page -eq 'open') {
            if ($NoPageBox) { Say '(-NoPageBox: no box)' } else { Inform 'Ortoo is running. Its page is already open in your browser.' }
        }
    }
} catch {
    Tell "Start Ortoo failed: $($_.Exception.Message)"
    $code = 2
}
exit $code
