# update-station.ps1 - update this station's Ortoo (and VardeFM if it changed)
# from the USB stick. Run it FROM THE STICK: double-click update-station.cmd in
# <stick>:\OrtooBundle. It never touches start-modem.ps1, settings.json or logs.
# Nothing it starts, and not its own window, keeps the stick in use: at the end
# it says "You can remove the stick now" and closes after 10 s (any key sooner).
# The summary is added to C:\OrtooBundle\update-log.txt.
#
# Test parameters (the defaults are a real station; tools/bundle-test.js uses them):
#   -Dst (the station's bundle folder), -Ports (stopped if listening; 3000, 8300),
#   -NoStart (don't ask to start), -Answers y,n,... (the Y/N answers, in order),
#   -NoWait (no countdown, no "Esc closes" wait)
param(
    [string]$Dst = 'C:\OrtooBundle',
    [string[]]$Ports = @('3000', '8300'),
    [switch]$NoStart,
    [string[]]$Answers = @(),
    [switch]$NoWait
)

$ErrorActionPreference = 'Stop'
$Src = $PSScriptRoot                      # e.g. D:\OrtooBundle (the stick)
# Test mode (tools/bundle-test.js): a vardefm.exe is a text file "vardefm <version>";
# ORTOO_BUNDLE_BROWSER is started instead of the browser (none if not set).
$TestMode = $env:ORTOO_BUNDLE_TEST -eq '1'
$portList = @($Ports | ForEach-Object { $_ -split ',' } | Where-Object { $_ } | ForEach-Object { [int]$_ })
$answerQueue = New-Object 'System.Collections.Generic.Queue[string]'
foreach ($a in $Answers) { foreach ($x in ($a -split ',')) { $answerQueue.Enqueue($x) } }
$summary = New-Object 'System.Collections.Generic.List[string]'

# Not on the stick: anything started from here inherits this folder.
Set-Location -LiteralPath $env:SystemRoot
[Environment]::CurrentDirectory = $env:SystemRoot

function Say($msg, $color = 'White') { Write-Host $msg -ForegroundColor $color }
function Note($msg, $color = 'White') { Say $msg $color; $summary.Add($msg) }
function Clear-Typed { try { if (-not [Console]::IsInputRedirected) { $Host.UI.RawUI.FlushInputBuffer() } } catch { } }

# A stop: only Esc closes, so the message stays on screen; typing is shown back.
function Wait-Close($title) {
    if ($NoWait -or [Console]::IsInputRedirected) { return }
    try { $Host.UI.RawUI.WindowTitle = "$title (Esc closes)" } catch { }
    Say 'Press Esc to close this window.' 'Cyan'
    Clear-Typed
    $typed = ''
    $last = Get-Date
    while ($true) {
        if ($Host.UI.RawUI.KeyAvailable) {
            $k = $Host.UI.RawUI.ReadKey('NoEcho,IncludeKeyDown,IncludeKeyUp')
            if (-not $k.KeyDown) { continue }
            if ($k.VirtualKeyCode -eq 27) { return }
            $c = $k.Character
            if ($c -eq "`r") { $typed += ' ' } elseif ([int]$c -ge 32) { $typed += $c }
            $last = Get-Date
        } elseif ($typed -and ((Get-Date) - $last).TotalMilliseconds -gt 500) {
            Say ("This window doesn't run commands. You typed: " + $typed.Trim()) 'Yellow'
            Say 'Press Esc to close this window.' 'Cyan'
            $typed = ''
        } else {
            Start-Sleep -Milliseconds 50
        }
    }
}

function Fail($msg) { Say "STOPPED: $msg" 'Red'; Wait-Close 'Ortoo update - STOPPED'; exit 1 }

# y / yes / n / no only; anything else is asked again.
function AskYes($q) {
    while ($true) {
        if ($Answers.Count) {
            if (-not $answerQueue.Count) { Fail "No answer left for: $q" }
            $a = $answerQueue.Dequeue()
            Say "$q (y/n) $a"
        } else {
            Clear-Typed
            $a = Read-Host "$q (y/n)"
            if ($null -eq $a) { Fail "No answer for: $q" }
        }
        $t = $a.Trim().ToLowerInvariant()
        if ($t -eq 'y' -or $t -eq 'yes') { return $true }
        if ($t -eq 'n' -or $t -eq 'no') { return $false }
        Say "Please answer y, yes, n or no (you typed: $a)" 'Yellow'
    }
}

function ModemText($exe) { if ($TestMode) { Get-Content $exe -First 1 } else { (& $exe --version) | Select-Object -First 1 } }

# The end: the stick is free; close after 10 s, or at once on any key.
function Close-Countdown {
    Say 'You can remove the stick now.' 'Green'
    if ($NoWait) { exit 0 }
    Clear-Typed   # a key pressed during the start-up waits doesn't close it unread
    for ($i = 10; $i -gt 0; $i--) {
        Write-Host "`rClosing in $i s (any key closes it now) " -NoNewline
        $until = (Get-Date).AddSeconds(1)
        while ((Get-Date) -lt $until) {
            if (-not [Console]::IsInputRedirected -and [Console]::KeyAvailable) { [void][Console]::ReadKey($true); Write-Host ''; exit 0 }
            Start-Sleep -Milliseconds 100
        }
    }
    Write-Host ''
    exit 0
}

Say '=== Ortoo station update ===' 'Cyan'
function SamePath($a, $b) { [IO.Path]::GetFullPath($a).TrimEnd('\') -ieq [IO.Path]::GetFullPath($b).TrimEnd('\') }
if ($TestMode -and ((SamePath $Dst 'C:\OrtooBundle') -or $portList -contains 3000 -or $portList -contains 8300)) {
    Fail 'Test mode: give -Dst and -Ports away from the real ones.'
}

# 1. Sanity checks
if ($Src.TrimEnd('\') -ieq $Dst.TrimEnd('\')) { Fail "Run this from the USB stick, not from $Dst." }
if (-not (Test-Path "$Src\Ortoo\server.js")) { Fail "No Ortoo\server.js next to this script ($Src)." }
if (-not (Test-Path "$Dst\Ortoo")) { Fail "$Dst\Ortoo not found. For a new station copy the whole bundle instead." }
Set-Location -LiteralPath $Dst
[Environment]::CurrentDirectory = $Dst

$newBuild = Get-Content "$Src\README.txt" -First 1
$oldBuild = Get-Content "$Dst\README.txt" -First 1 -ErrorAction SilentlyContinue
Say "This station: $oldBuild"
Say "Stick:        $newBuild" 'Yellow'
if ($newBuild -eq $oldBuild) {
    if (-not (AskYes 'Same build already installed. Update anyway?')) { Say 'Nothing changed.'; Close-Countdown }
}

# 2. Stop the modem and Ortoo if they are running (found by their ports and path)
$procIds = @()
$procIds += Get-NetTCPConnection -LocalPort $portList -State Listen -ErrorAction SilentlyContinue |
    Select-Object -ExpandProperty OwningProcess
$procIds += Get-CimInstance Win32_Process -Filter "Name='vardefm.exe'" |
    Where-Object { $_.ExecutablePath -like "$Dst\*" } | Select-Object -ExpandProperty ProcessId
$procIds = $procIds | Where-Object { $_ } | Sort-Object -Unique
if ($procIds) {
    Say 'Still running:' 'Yellow'
    foreach ($procId in $procIds) {
        $p = Get-Process -Id $procId -ErrorAction SilentlyContinue
        if ($p) { Say ("  {0} (Id {1})" -f $p.ProcessName, $p.Id) }
    }
    if (-not (AskYes 'Stop them now?')) { Fail 'Close the modem and Ortoo windows, then run this again.' }
    $procIds | ForEach-Object { Stop-Process -Id $_ -Force -ErrorAction SilentlyContinue }
    Start-Sleep -Seconds 2
}

# 3. Back up the current Ortoo folder (Ortoo-backup-MMdd, then b, c, ...)
$base = "$Dst\Ortoo-backup-" + (Get-Date -Format 'MMdd')
$backup = $base
foreach ($suffix in 'b', 'c', 'd', 'e', 'f') {
    if (-not (Test-Path $backup)) { break }
    $backup = $base + $suffix
}
if (Test-Path $backup) { Fail "Too many backups today ($base...). Delete some first." }
Say "Backing up to $backup ..."
Copy-Item "$Dst\Ortoo" $backup -Recurse

# 4. Copy the new Ortoo files (/E, never /MIR: keeps settings.json, logs, queue)
Say 'Copying Ortoo ...'
robocopy "$Src\Ortoo" "$Dst\Ortoo" /E /R:2 /W:2 /NFL /NDL /NJH /NJS | Out-Null
if ($LASTEXITCODE -ge 8) { Fail "robocopy failed (code $LASTEXITCODE). The backup is in $backup." }
Copy-Item "$Src\README.txt" "$Dst\README.txt" -Force

# 5. Modem: copy only if it is different
$modemChanged = $false
if ((Get-FileHash "$Src\vardefm.exe").Hash -ne (Get-FileHash "$Dst\vardefm.exe").Hash) {
    Say 'New vardefm.exe on the stick: copying ...' 'Yellow'
    Copy-Item "$Dst\vardefm.exe" "$Dst\vardefm-previous.exe" -Force
    Copy-Item "$Src\vardefm.exe" "$Dst\vardefm.exe" -Force
    $modemChanged = $true
}
if (-not (Test-Path "$Dst\vcruntime140.dll") -and (Test-Path "$Src\vcruntime140.dll")) {
    Copy-Item "$Src\vcruntime140.dll" "$Dst\" -Force
}

# 6. Check
Say ''
Note '=== Done ===' 'Green'
Note ("Ortoo:  " + (Get-Content "$Dst\README.txt" -First 1))
Note ("Modem:  " + (ModemText "$Dst\vardefm.exe") + $(if ($modemChanged) { '  (updated)' } else { '  (unchanged)' }))
Note "Backup: $backup"
Note 'start-modem.ps1 was not touched.'

# 7. Restart (all in the station folder, so none of them holds the stick)
if (-not $NoStart -and (AskYes 'Start the modem and Ortoo now?')) {
    Start-Process "$Dst\start-modem.cmd" -WorkingDirectory $Dst
    Start-Sleep -Seconds 4
    Start-Process "$Dst\start-ortoo.cmd" -WorkingDirectory $Dst
    Start-Sleep -Seconds 4
    if (-not $TestMode) { Start-Process 'http://localhost:3000' -WorkingDirectory $Dst }
    elseif ($env:ORTOO_BUNDLE_BROWSER) { Start-Process $env:ORTOO_BUNDLE_BROWSER -WorkingDirectory $Dst }
    Note 'Started. In the browser press Ctrl+R (or Ctrl+F5) once.' 'Cyan'
}

# 8. The summary to update-log.txt, then close
$summary.Add('You can remove the stick now.')
$log = "=== " + (Get-Date -Format 'yyyy-MM-dd HH:mm:ss') + " update from $Src ===`r`n" + ($summary -join "`r`n") + "`r`n`r`n"
try { [IO.File]::AppendAllText("$Dst\update-log.txt", $log) } catch { Say "Could not write $Dst\update-log.txt: $($_.Exception.Message)" 'Yellow' }
Close-Countdown
