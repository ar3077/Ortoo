# ortoo-setup.ps1 - "Ortoo Station Setup": the station's call sign, sound devices, PTT and TX delay,
# in a dialog. The shortcut (and the installer, at the end of a first install):
#
#   powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "<bin>\ortoo-setup.ps1"
#
# It does not open while this station's Ortoo, any modem (vardefm.exe: the sound card and COM port
# are in use) or the USB-stick bundle runs (DECISIONS 2b #7): it offers Stop Ortoo (ortoo-stop.ps1
# -Quiet) for what Stop stops; if Stop exits 2, or something still runs, it stays closed.
# It opens with station.json's values, else those of the stick bundle's
# C:\OrtooBundle\start-modem.ps1, else blanks; a device name that is only a part of a listed name is
# replaced by the ONE full name it matches (several or none: left empty, the reason shown).
# "Digipeater: repeat for other stations" (station.json "digi"; on for a new station, off for a
# station.json without it and for the bundle's values): Start then runs the
# modem with --digi <call sign>. Save refuses a call sign the modem does not take for it (SSID -1 to
# -15 or none) and, with vox, asks first (default No).
# Save writes station.json (audioIn, audioOut, ptt, txDelay, digi; mode, cmdPort and kissPort too when
# they came from the bundle; every other key kept) and the call sign into settings.json, both
# through node (bin\ortoo-json.js). If settings.json's modem ports differ from station.json's, it
# says so and offers to set them to match.
# Test PTT runs "vardefm ptt-test" (2 s), Test tone "vardefm tone" (the "Test tone length" row: 10,
# 30 or 60 s, 10 by default), each after a "this transmits" question that names the length; Stop
# sends the test a Ctrl+C (it releases PTT itself). While a test runs, Save, Cancel and the length
# wait.
#
#   -Check      no dialog: exit 2 with the reason if something running keeps Setup closed, else 0.
#   -StopFirst  Stop what Stop stops without asking "Stop Ortoo now?" (Ortoo's Settings > Station
#               Setup... > Change... runs it so, having asked already). With -Check: Stop runs, its
#               report is printed ("Stop Ortoo: ..."), then the check.
# Setup stopped something (-StopFirst, or "Stop Ortoo now?" Yes) and then ends without Save
# (Cancel, the window's X, refused or failed after the stop): Start runs again at once, no question
# (ortoo-start.ps1 -NoBrowser -NoPageBox -KeepModemOff, hidden): Ortoo's open tab reconnects, and a
# modem that was off (Modem off V1) stays off. Nothing stopped ("Stop Ortoo now?" No, or nothing
# ran): nothing started.
# After Save the last box asks "Start Ortoo now?": Yes runs ortoo-start.ps1 (hidden, as its shortcut;
# -NoPageBox: no "already open" box; -KeepModemOff if this Setup stopped Ortoo).
# Exit code: 0 saved (or -Check: nothing running), 1 cancelled, 2 refused or failed.

param([switch]$Check, [switch]$StopFirst)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'ortoo-common.ps1')

function Say([string]$Line) { [Console]::Out.WriteLine($Line) }
$Title = 'Ortoo Station Setup'

# A box over the dialog when it is open; else on top of everything (an owner that is TopMost): Setup
# started by Ortoo's Change... is started by a background process, and its box would open behind
# the browser.
# Default: the button Enter presses (Button2 = No in a Yes/No box).
function Show-Box([string]$Text, [string]$Buttons = 'OK', [string]$Icon = 'Warning', [string]$Default = 'Button1') {
    Say $Text
    # For tests (tools\scripts-test.js): ORTOO_SETUP_TEST_STOP=yes or no answers "Stop Ortoo now?".
    if ($env:ORTOO_SETUP_TEST_STOP -in 'yes', 'no' -and $Text -like '*Stop Ortoo now?') { return $(if ($env:ORTOO_SETUP_TEST_STOP -eq 'yes') { 'Yes' } else { 'No' }) }
    if ($script:form -and $script:form.Visible) { return [string][Windows.Forms.MessageBox]::Show($script:form, $Text, $Title, $Buttons, $Icon, $Default) }
    $owner = New-Object Windows.Forms.Form -Property @{ TopMost = $true; ShowInTaskbar = $false; Opacity = 0 }
    $owner.Show()
    try { [string][Windows.Forms.MessageBox]::Show($owner, $Text, $Title, $Buttons, $Icon, $Default) } finally { $owner.Dispose() }
}

# Runs Stop (ortoo-stop.ps1 -Quiet -ShowText). Returns Code (its exit code) and Report: what Stop's own
# box would show ("BOX: " lines), else its raw output.
function Invoke-SetupStop {
    # Its own streams read here: with ErrorActionPreference Stop, a line on stderr through 2>&1
    # would end this script instead of being shown.
    $si = New-Object Diagnostics.ProcessStartInfo (Get-OrtooPowerShell), ('-NoProfile -NonInteractive -ExecutionPolicy Bypass -File ' + (ConvertTo-OrtooArgument (Join-Path $OrtooBin 'ortoo-stop.ps1')) + ' -Quiet -ShowText')
    $si.UseShellExecute = $false
    $si.CreateNoWindow = $true
    $si.RedirectStandardOutput = $true
    $si.RedirectStandardError = $true
    $sp = [Diagnostics.Process]::Start($si)
    $so = $sp.StandardOutput.ReadToEndAsync()
    $se = $sp.StandardError.ReadToEndAsync()
    $sp.WaitForExit()
    $report = (@($so.Result -split "`r?`n" | Where-Object { $_ -like 'BOX:*' } | ForEach-Object { $_ -replace '^BOX: ?', '' }) -join "`r`n").Trim()
    if (-not $report) { $report = (($so.Result.Trim(), $se.Result.Trim()) | Where-Object { $_ }) -join "`r`n" }
    [pscustomobject]@{ Code = $sp.ExitCode; Report = $report }
}

# Setup stopped this station (Change...'s -StopFirst, or "Stop Ortoo now?" Yes) and ends without
# Save: Start runs again at once, hidden as "Start Ortoo now?" runs it, -NoBrowser (Ortoo's open
# tab reconnects by itself) and -NoPageBox, no question (0.1.3 items 9, 9b). Then the exit code.
$script:stoppedForSetup = $false
function Exit-Setup([int]$Code) {
    if ($Code -ne 0 -and $script:stoppedForSetup) {
        try {
            $env:ORTOO_SETTINGS = $paths.Settings
            Start-Process -FilePath (Get-OrtooPowerShell) -WindowStyle Hidden -ArgumentList ('-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File ' + (ConvertTo-OrtooArgument (Join-Path $OrtooBin 'ortoo-start.ps1')) + ' -NoBrowser -NoPageBox -KeepModemOff')
            Say 'Station Setup ended without Save: Ortoo, stopped for it, starts again.'
        } catch { Say "Start Ortoo did not start: $($_.Exception.Message)" }
    }
    exit $Code
}

try {
    $paths = Get-OrtooPaths
    $running = @(Get-OrtooRunning $paths)
    $lines = { param($list) ($list | ForEach-Object { "  - $($_.What): $($_.Label)" }) -join "`r`n" }
    # -StopFirst stops nothing while something Stop will not stop also runs: Setup would stay closed
    # after all, with this station stopped for nothing.
    $foreign = @($running | Where-Object { -not $_.Stop })
    if ($Check) {
        if ($StopFirst -and -not $foreign.Count -and @($running | Where-Object { $_.Stop }).Count) {
            $st = Invoke-SetupStop
            Say "Stop Ortoo: $($st.Report)"
            if ($st.Code -eq 2) { Say 'Stop Ortoo could not stop everything.'; exit 2 }
            $running = @(Get-OrtooRunning $paths)
        }
        if ($running.Count) {
            Say "Station Setup stays closed while these run (the sound card and PTT port are in use; Ortoo would overwrite settings.json):"
            Say (& $lines $running)
            exit 2
        }
        Say 'Nothing is running: Station Setup can open.'
        exit 0
    }

    Add-Type -AssemblyName System.Windows.Forms
    Add-Type -AssemblyName System.Drawing
    [Windows.Forms.Application]::EnableVisualStyles()

    if ($running.Count) {
        $why = "Ortoo Station Setup can't open while these run:`r`n$(& $lines $running)`r`n`r`nThe sound card and PTT port are in use, and Ortoo would overwrite settings.json with its own copy."
        if ($StopFirst -and $foreign.Count) {
            $null = Show-Box "$why`r`n`r`nOrtoo was not stopped. Stop these with Ctrl+C in their windows, then use Change... again."
            exit 2
        }
        if (@($running | Where-Object { $_.Stop }).Count) {
            # -StopFirst: asked already (Ortoo's Change...).
            if (-not $StopFirst -and (Show-Box "$why`r`n`r`nStop Ortoo now?" 'YesNo' 'Question') -ne 'Yes') { exit 2 }
            $stoppable = @($running | Where-Object { $_.Stop }).Count
            $st = Invoke-SetupStop
            $stopCode = $st.Code
            $report = $st.Report
            $running = @(Get-OrtooRunning $paths)
            # What Stop stopped starts again if Setup ends without Save (Exit-Setup; items 9, 9b).
            $script:stoppedForSetup = @($running | Where-Object { $_.Stop }).Count -lt $stoppable
            if ($stopCode -eq 2) { $null = Show-Box "Stop Ortoo could not stop everything:`r`n$report`r`n`r`nStation Setup stays closed."; Exit-Setup 2 }
            if ($running.Count) {
                $null = Show-Box "Stop Ortoo:`r`n$report`r`n`r`nStill running:`r`n$(& $lines $running)`r`n`r`nStop it with Ctrl+C in its window, then open Station Setup again."
                Exit-Setup 2
            }
            if ($stopCode -eq 1) { $null = Show-Box "Stop Ortoo:`r`n$report" }
        } else {
            $null = Show-Box "$why`r`n`r`nStop it with Ctrl+C in its window, then open Station Setup again."
            exit 2
        }
    }

    $dev = if ($paths.Vardefm) { Get-OrtooDevices $paths.Vardefm } else { [pscustomobject]@{ In = @(); Out = @(); Cm108 = @(); Cm108Info = @(); Serial = @(); Error = "vardefm.exe was not found ($($paths.Layout) layout)." } }
    $names = Get-OrtooSerialNames   # the COM ports' Windows names, for the PTT list ({} if WMI fails or hangs)
    $init = Get-OrtooSetupValues $paths $dev -Names $names
    $stationFile = Join-Path $paths.DataDir 'station.json'

    # ---------------------------------------------------------------- the dialog --
    $form = New-Object Windows.Forms.Form
    $form.Text = $Title
    $form.AutoScaleDimensions = New-Object Drawing.SizeF 96, 96
    $form.AutoScaleMode = 'Dpi'
    $form.Font = New-Object Drawing.Font 'Segoe UI', 9
    $form.FormBorderStyle = 'FixedDialog'
    $form.MaximizeBox = $false
    $form.MinimizeBox = $false
    $form.StartPosition = 'CenterScreen'
    $form.ClientSize = New-Object Drawing.Size 600, 534
    $form.ShowInTaskbar = $true

    $y = 14
    function Add-Row([string]$Label, $Control, [int]$Width = 440) {
        $l = New-Object Windows.Forms.Label
        $l.Text = $Label
        $l.Location = New-Object Drawing.Point 14, ($script:y + 3)
        $l.AutoSize = $true
        $form.Controls.Add($l)
        $Control.Location = New-Object Drawing.Point 140, $script:y
        $Control.Width = $Width
        $form.Controls.Add($Control)
        $script:y += 32
    }

    $call = New-Object Windows.Forms.TextBox
    $call.CharacterCasing = 'Upper'
    $call.MaxLength = 10
    $call.Text = $init.Callsign
    Add-Row 'Call sign' $call 120

    $inBox = New-Object Windows.Forms.ComboBox
    $inBox.DropDownStyle = 'DropDown'
    Add-Row 'Audio input' $inBox
    $outBox = New-Object Windows.Forms.ComboBox
    $outBox.DropDownStyle = 'DropDown'
    Add-Row 'Audio output' $outBox
    $pttBox = New-Object Windows.Forms.ComboBox
    $pttBox.DropDownStyle = 'DropDown'
    Add-Row 'PTT' $pttBox

    $delay = New-Object Windows.Forms.NumericUpDown
    $delay.DecimalPlaces = 2
    $delay.Increment = [decimal]0.05
    $delay.Minimum = [decimal]0
    $delay.Maximum = [decimal]5          # as Start takes it (a slow radio may need more than 2 s)
    $delay.Value = [decimal]([math]::Min(5.0, [math]::Max(0.0, [double]$init.Values.txDelay)))
    Add-Row 'TX delay (seconds)' $delay 80

    $digiBox = New-Object Windows.Forms.CheckBox
    $digiBox.Text = 'Digipeater: repeat for other stations'
    $digiBox.Checked = [bool]$init.Values.digi
    Add-Row '' $digiBox 440

    # Test tone's length (Get-OrtooToneLengths; the first, 10 s, by default).
    $toneLen = New-Object Windows.Forms.ComboBox
    $toneLen.DropDownStyle = 'DropDownList'
    foreach ($s in Get-OrtooToneLengths) { [void]$toneLen.Items.Add("$s s") }
    $toneLen.SelectedIndex = 0
    Add-Row 'Test tone length' $toneLen 80
    # The wheel over these changes nothing unless a list is open (a touchpad scroll picked a PTT).
    Set-OrtooNoWheel @($inBox, $outBox, $pttBox, $delay, $toneLen)

    function Set-Items($Box, [string[]]$Items) {
        $keep = $Box.Text
        $Box.Items.Clear()
        foreach ($i in $Items) { [void]$Box.Items.Add($i) }
        $Box.Text = $keep
    }
    function Fill-Devices {
        Set-Items $inBox @($dev.In)
        Set-Items $outBox @($dev.Out)
        Set-Items $pttBox @(Get-OrtooPttChoices $dev $names | ForEach-Object { $_.Text })
        # The lists as wide as their longest item (a PTT label is long).
        foreach ($b in $inBox, $outBox, $pttBox) { Set-OrtooDropDownWidth $b }
    }
    $inBox.Text = [string]$init.Values.audioIn
    $outBox.Text = [string]$init.Values.audioOut
    $pttText = [string]$init.Values.ptt
    $match = @(Get-OrtooPttChoices $dev $names | Where-Object { $_.Value -ieq $pttText })
    $pttBox.Text = if ($match.Count) { $match[0].Text } else { $pttText }
    Fill-Devices

    $bx = 140
    function New-Button([string]$Text, [int]$Width = 100) {
        $b = New-Object Windows.Forms.Button
        $b.Text = $Text
        $b.Width = $Width
        $b.Height = 28
        $b.Location = New-Object Drawing.Point $script:bx, $script:y
        $script:bx += $Width + 8
        $form.Controls.Add($b)
        $b
    }
    $testPtt = New-Button 'Test PTT'
    $testTone = New-Button 'Test tone'
    $stopTest = New-Button 'Stop' 70
    $stopTest.Enabled = $false
    $refresh = New-Button 'Refresh devices' 120
    $y += 40

    $info = New-Object Windows.Forms.TextBox
    $info.Multiline = $true
    $info.ReadOnly = $true
    $info.ScrollBars = 'Vertical'
    $info.Location = New-Object Drawing.Point 14, $y
    $info.Size = New-Object Drawing.Size 572, 180
    $form.Controls.Add($info)
    function Add-Info([string]$Text) {
        if ($info.Text) { $info.AppendText("`r`n") }
        $info.AppendText(($Text -replace "`r?`n", "`r`n"))
    }
    # The Digipeater note (p015 C): one line while ticked, with the call sign in the box; none unticked.
    function Update-DigiInfo {
        $t = Set-OrtooDigiInfoLine $info.Text $call.Text $digiBox.Checked
        if ($t -cne $info.Text) { $info.Text = $t; $info.SelectionStart = $info.TextLength; $info.ScrollToCaret() }
    }

    $save = New-Object Windows.Forms.Button
    $save.Text = 'Save'
    $save.Size = New-Object Drawing.Size 90, 30
    $save.Location = New-Object Drawing.Point 400, 492
    $form.Controls.Add($save)
    $cancel = New-Object Windows.Forms.Button
    $cancel.Text = 'Cancel'
    $cancel.Size = New-Object Drawing.Size 90, 30
    $cancel.Location = New-Object Drawing.Point 496, 492
    $form.Controls.Add($cancel)
    $form.AcceptButton = $save
    $form.CancelButton = $cancel

    $src = switch ($init.Source) { 'station.json' { "Values from $stationFile." } 'bundle' { '' } default { 'No station.json yet: choose the devices and the PTT, then Save.' } }
    if ($src) { Add-Info $src }
    foreach ($n in @($init.Notes)) { Add-Info $n }
    # Opened ticked (a new station, p014 a): what Digipeater does, at once.
    Update-DigiInfo
    if ($dev.Error) { Add-Info "The device list could not be read: $($dev.Error) Type the names, or plug the interface in and press Refresh devices." }

    # A test (ptt-test or tone) running: its handle; a timer notices its end.
    $script:test = $null
    $script:result = 1
    $script:voxHintShown = $false   # the vox hint: once per dialog (Get-OrtooPttHint)
    $timer = New-Object Windows.Forms.Timer
    $timer.Interval = 250
    function Update-Buttons {
        $busy = $null -ne $script:test
        $ptt = ConvertFrom-OrtooPttText $pttBox.Text
        $testPtt.Enabled = -not $busy -and [bool]$paths.Vardefm -and $ptt -notmatch '^(vox|none)$'
        $testTone.Enabled = -not $busy -and [bool]$paths.Vardefm
        $toneLen.Enabled = -not $busy
        $stopTest.Enabled = $busy
        $hint = Get-OrtooPttHint $ptt $script:voxHintShown
        if ($hint) { Add-Info $hint; $script:voxHintShown = $true }
        $refresh.Enabled = -not $busy
        $save.Enabled = -not $busy
        $cancel.Enabled = -not $busy
    }
    $timer.Add_Tick({
        if ($script:test -and $script:test.Process.HasExited) {
            $t = $script:test
            $script:test = $null
            $timer.Stop()
            Add-Info (Get-OrtooToneOutput $t)
            Add-Info $(if ($t.Process.ExitCode -eq 0) { '(test done)' } else { "(the test failed: exit code $($t.Process.ExitCode))" })
            Update-Buttons
        }
    })
    $pttBox.Add_TextChanged({ Update-Buttons })
    $digiBox.Add_CheckedChanged({ Update-DigiInfo })
    $call.Add_TextChanged({ if ($digiBox.Checked) { Update-DigiInfo } })
    $testPtt.Add_Click({
        $ptt = ConvertFrom-OrtooPttText $pttBox.Text
        $bad = Test-OrtooPtt $ptt $script:dev
        if ($bad) { $null = Show-Box $bad; return }
        if ((Show-Box "Test PTT keys the transmitter ($ptt) for 2 seconds.`r`n`r`nIs the radio on a dummy load or a clear frequency?" 'YesNo' 'Question') -ne 'Yes') { return }
        Add-Info "--- Test PTT: vardefm ptt-test --ptt $ptt --seconds 2"
        try { $script:test = Start-OrtooHidden $paths.Vardefm @('ptt-test', '--ptt', $ptt, '--seconds', '2') } catch { Add-Info "Could not start: $($_.Exception.Message)"; return }
        Update-Buttons
        $timer.Start()
    })
    $testTone.Add_Click({
        $out = $outBox.Text.Trim()
        $ptt = ConvertFrom-OrtooPttText $pttBox.Text
        if (-not $out) { $null = Show-Box 'Choose the audio output first.'; return }
        $bad = Test-OrtooPtt $ptt $script:dev
        if ($bad) { $null = Show-Box $bad; return }
        $sec = @(Get-OrtooToneLengths)[$toneLen.SelectedIndex]
        if ((Show-Box (Get-OrtooToneQuestion $out $ptt $sec) 'YesNo' 'Question') -ne 'Yes') { return }
        Add-Info "--- Test tone: vardefm tone --audio-out `"$out`" --ptt $ptt --seconds $sec"
        try { $script:test = Start-OrtooTone $paths.Vardefm $out $ptt $sec } catch { Add-Info "Could not start: $($_.Exception.Message)"; return }
        Update-Buttons
        $timer.Start()
    })
    $stopTest.Add_Click({
        if (-not $script:test) { return }
        $form.Cursor = [Windows.Forms.Cursors]::WaitCursor
        $w = Stop-OrtooTone $script:test
        $form.Cursor = [Windows.Forms.Cursors]::Default
        if ($w) { Add-Info $w; $null = Show-Box $w }
    })
    $refresh.Add_Click({
        $form.Cursor = [Windows.Forms.Cursors]::WaitCursor
        $script:dev = Get-OrtooDevices $paths.Vardefm
        $script:names = Get-OrtooSerialNames
        Fill-Devices
        $form.Cursor = [Windows.Forms.Cursors]::Default
        if ($script:dev.Error) { Add-Info "The device list could not be read: $($script:dev.Error)" }
        else { Add-Info "Devices read again: $(@($script:dev.In).Count) input(s), $(@($script:dev.Out).Count) output(s), $(@($script:dev.Serial).Count) serial port(s), $(@($script:dev.Cm108).Count) CM108 device(s)." }
    })
    $form.Add_FormClosing({
        param($s, $e)
        # Windows signing out / shutting down, or Task Manager: let it close (vardefm releases PTT on
        # those events itself); the operator closing it waits for the test.
        if ($script:test -and $e.CloseReason -notin 'WindowsShutDown', 'TaskManagerClosing') { $e.Cancel = $true; Add-Info 'A test is running: Stop it first.' }
    })
    $cancel.Add_Click({ $script:result = 1; $form.Close() })

    $save.Add_Click({ try { Save-Station } catch { $null = Show-Box "Save failed: $($_.Exception.Message)" } })
    function Save-Station {
        $d = $script:dev
        # The call sign.
        $bad = Test-OrtooCallsign $call.Text
        if ($bad) { $null = Show-Box $bad; $call.Focus(); return }
        $bad = if ($digiBox.Checked) { Get-OrtooSetupDigiProblem $call.Text } else { '' }
        if ($bad) { $null = Show-Box $bad; $call.Focus(); return }
        # The devices: the full listed name (DECISIONS 2b #4).
        $values = [ordered]@{}
        foreach ($k in @(@('audioIn', $inBox, 'Audio input', @($d.In)), @('audioOut', $outBox, 'Audio output', @($d.Out)))) {
            $t = $k[1].Text.Trim()
            if (-not $t) { $null = Show-Box "Choose the $($k[2].ToLowerInvariant())."; $k[1].Focus(); return }
            $res = Resolve-OrtooDeviceName $t $k[3] $k[2].ToLowerInvariant()
            if ($res.Name) {
                if ($res.Name -cne $t) { $k[1].Text = $res.Name; Add-Info "$($k[2]): '$t' saved as the full name '$($res.Name)'." }
                $values[$k[0]] = $res.Name
            } else {
                if ((Show-Box "$($k[2]): $($res.Why)`r`n`r`nStart Ortoo will refuse to start the modem until the name is listed. Save '$t' anyway?" 'YesNo' 'Warning') -ne 'Yes') { $k[1].Focus(); return }
                $values[$k[0]] = $t
            }
        }
        $ptt = ConvertFrom-OrtooPttText $pttBox.Text
        $bad = Test-OrtooPtt $ptt $script:dev
        if ($bad) { $null = Show-Box $bad; $pttBox.Focus(); return }
        $btq = Get-OrtooPttBluetoothQuestion $ptt $script:names $pttBox.Text
        if ($btq -and (Show-Box $btq 'YesNo' 'Warning' 'Button2') -ne 'Yes') { $pttBox.Focus(); return }
        $dvq = if ($digiBox.Checked) { Get-OrtooDigiVoxQuestion $ptt } else { '' }
        if ($dvq -and (Show-Box $dvq 'YesNo' 'Warning' 'Button2') -ne 'Yes') { $pttBox.Focus(); return }
        $values.ptt = $ptt
        $values.txDelay = [double]$delay.Value
        $values.digi = [bool]$digiBox.Checked
        if ($init.Source -eq 'bundle' -and -not (Test-Path -LiteralPath $stationFile)) {
            foreach ($k in 'mode', 'cmdPort', 'kissPort') { $values[$k] = $init.Values[$k] }
        }
        # Nothing may have started meanwhile (Ortoo would overwrite settings.json).
        $now = @(Get-OrtooRunning $paths)
        if ($now.Count) { $null = Show-Box "Not saved: these run now:`r`n$(& $lines $now)`r`n`r`nStop Ortoo, then Save again."; return }
        $before = Read-OrtooStation $paths
        $e = Save-OrtooStation $paths $values
        if ($e) { $null = Show-Box "station.json was not saved: $e"; return }
        $e = Set-OrtooCallsign $paths $call.Text
        if ($e) { $null = Show-Box "station.json was saved, but the call sign was not: $e"; return }
        $after = Read-OrtooStation $paths
        $done = New-Object Collections.Generic.List[string]
        $done.Add("Saved: $stationFile and the call sign $($call.Text.Trim().ToUpperInvariant()) in $($paths.Settings).")
        if ($values.digi) { $done.Add("Digipeater on: the modem repeats for $($call.Text.Trim().ToUpperInvariant()).") }
        if ($after.Station -and -not $after.Error) {
            $diff = @(Compare-OrtooPorts $paths $after.Station)
            if ($diff.Count) {
                $list = ($diff | ForEach-Object { "  $($_.Key): $($_.Settings) in settings.json, the modem's is $($_.Station)" }) -join "`r`n"
                if ((Show-Box "Ortoo would not find the modem: settings.json and station.json name different ports.`r`n$list`r`n`r`nSet settings.json to match the modem?" 'YesNo' 'Question') -eq 'Yes') {
                    $e = Set-OrtooSettingsPorts $paths $after.Station
                    if ($e) { $null = Show-Box "settings.json's ports were not changed: $e" } else { $done.Add("settings.json's modem ports set to match station.json.") }
                } else { $done.Add('settings.json''s ports left as they are: Ortoo will not find the modem until they match.') }
            }
        }
        $changed = -not $before.Station -or [string]$before.Station.audioIn -cne $values.audioIn -or [string]$before.Station.audioOut -cne $values.audioOut
        if ($changed) { $done.Add('The sound devices are new or changed: do the Audio Level Check in Ortoo before going on air.') }
        $done.Add('Start Ortoo now?')
        $startNow = (Show-Box ($done -join "`r`n`r`n") 'YesNo' 'Question') -eq 'Yes'
        $script:result = 0
        $form.Close()
        if ($startNow) { Start-OrtooFromSetup }
    }
    # "Start Ortoo now?" Yes: Start as its shortcut runs it (hidden; it opens its own minimized
    # consoles and the browser), with this station's ORTOO_SETTINGS. -KeepModemOff only when this
    # Setup stopped Ortoo: a modem that was off then (Modem off V1) stays off.
    function Start-OrtooFromSetup {
        try {
            $env:ORTOO_SETTINGS = $paths.Settings
            $keep = if ($script:stoppedForSetup) { ' -KeepModemOff' } else { '' }
            Start-Process -FilePath (Get-OrtooPowerShell) -WindowStyle Hidden -ArgumentList ('-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File ' + (ConvertTo-OrtooArgument (Join-Path $OrtooBin 'ortoo-start.ps1')) + ' -NoPageBox' + $keep)
        } catch { $null = Show-Box "Start Ortoo did not start: $($_.Exception.Message)" }
    }

    Update-Buttons
    # To the front (started by Ortoo's Change..., a background process, it would open behind the browser).
    $form.Add_Shown({ $form.TopMost = $true; $form.Activate(); $form.TopMost = $false; $call.Focus() })
    # For tests (tools\scripts-test.js): ORTOO_SETUP_TEST_DIGI, steps split by ';' (on, off, call=<call>),
    # run once the dialog is shown; first and after each step one line "TESTDIGI <step>: <the notes box,
    # its lines joined by ' | '>" (the first step is "open").
    if ($env:ORTOO_SETUP_TEST_DIGI) {
        $form.Add_Shown({
            [Console]::Out.WriteLine('TESTDIGI open: ' + (($info.Text -split "`r`n") -join ' | '))
            foreach ($s in ($env:ORTOO_SETUP_TEST_DIGI -split ';')) {
                if ($s -eq 'on') { $digiBox.Checked = $true } elseif ($s -eq 'off') { $digiBox.Checked = $false } elseif ($s -like 'call=*') { $call.Text = $s.Substring(5) }
                [Console]::Out.WriteLine("TESTDIGI ${s}: " + (($info.Text -split "`r`n") -join ' | '))
            }
        })
    }
    # For tests (tools\scripts-test.js): ORTOO_SETUP_TEST_CLOSE=cancel or x ends the dialog 1 s after it
    # is shown, as its Cancel button or as the window's X (the form's Close).
    if ($env:ORTOO_SETUP_TEST_CLOSE -in 'cancel', 'x') {
        $closer = New-Object Windows.Forms.Timer
        $closer.Interval = 1000
        $closer.Add_Tick({ $closer.Stop(); if ($env:ORTOO_SETUP_TEST_CLOSE -eq 'cancel') { $cancel.PerformClick() } else { $form.Close() } })
        $form.Add_Shown({ $closer.Start() })
    }
    [void]$form.ShowDialog()
    $timer.Dispose()
    Exit-Setup $script:result
} catch {
    $m = "Ortoo Station Setup failed: $($_.Exception.Message)"
    Say $m
    if (-not $Check) { try { Add-Type -AssemblyName System.Windows.Forms; [void][Windows.Forms.MessageBox]::Show($m, $Title, 'OK', 'Error') } catch { } }
    Exit-Setup 2
}
