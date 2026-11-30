# rebuild-bundle.ps1 - DEV PC ONLY. Rebuild C:\OrtooBundle from Ortoo's current
# git commit (and the fork's release vardefm.exe if you say so), then copy the
# bundle to the USB stick. Double-click rebuild-bundle.cmd in C:\OrtooBundle.

$ErrorActionPreference = 'Stop'
$Repo     = 'C:\apps\Ortoo'
$Bundle   = 'C:\OrtooBundle'
$ForkExe  = 'C:\apps\vardeFM\target\release\vardefm.exe'
$StickLabel = 'ESD-ISO'

function Say($msg, $color = 'White') { Write-Host $msg -ForegroundColor $color }
function Fail($msg) { Say "STOPPED: $msg" 'Red'; Read-Host 'Press Enter to close'; exit 1 }
function AskYes($q) { (Read-Host "$q (Y/N)") -match '^[Yy]' }
function ModemVersion($exe) { ((& $exe --version) -split '\s+')[-1] }   # "vardefm 0.3.2-ortoo.4" -> "0.3.2-ortoo.4"

Say '=== Rebuild Ortoo bundle ===' 'Cyan'
if (-not (Test-Path "$Repo\.git")) { Fail "This is for the dev PC only ($Repo not found). On a station use update-station.cmd." }
if ($PSScriptRoot.TrimEnd('\') -ine $Bundle) { Fail "Run this from $Bundle on the dev PC, not from $PSScriptRoot." }

# 1. Ortoo repo state
Push-Location $Repo
try {
    $head = (git rev-parse --short=7 HEAD).Trim()
    Say ("Ortoo HEAD: " + (git log -1 --oneline))
    $dirty = git status --short
    if ($dirty) {
        Say 'Working tree is NOT clean (these changes will NOT be in the bundle):' 'Yellow'
        $dirty | ForEach-Object { Say "  $_" }
        if (-not (AskYes 'Build from the last commit anyway?')) { Fail 'Commit or stash first.' }
    }

    # Old build from README line 1: "Built from Ortoo <hash>, VardeFM <ver>"
    $line1 = Get-Content "$Bundle\README.txt" -First 1
    Say "Bundle now: $line1"
    if ($line1 -match 'Ortoo ([0-9a-f]{7,})') {
        $old = $Matches[1]
        if ($old -eq $head -and -not (AskYes "Bundle is already $head. Rebuild anyway?")) { exit 0 }
        $deleted = git diff --name-status --diff-filter=D $old HEAD
        if ($deleted) {
            Say "Files deleted since $old (stations keep their old copies, because the update uses /E):" 'Yellow'
            $deleted | ForEach-Object { Say "  $_" }
            if (-not (AskYes 'Continue anyway?')) { Fail 'Stopped because of deleted files.' }
        }
    } else {
        Say 'Could not read the old hash from README line 1; skipping the deleted-files check.' 'Yellow'
    }

    # 2. Nothing may be running from the bundle
    $running = Get-CimInstance Win32_Process -Filter "Name='vardefm.exe'" |
        Where-Object { $_.ExecutablePath -like "$Bundle\*" }
    if ($running) {
        $running | ForEach-Object { Say ("  vardefm.exe from the bundle, Id " + $_.ProcessId) 'Yellow' }
        if (-not (AskYes 'Stop it?')) { Fail 'Stop the modem running from the bundle first.' }
        $running | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
        Start-Sleep -Seconds 2
    }

    # 3. Backup (C:\OrtooBundle-backup-MMdd, then b, c, ...)
    $base = "$Bundle-backup-" + (Get-Date -Format 'MMdd')
    $backup = $base
    foreach ($suffix in 'b', 'c', 'd', 'e', 'f') { if (-not (Test-Path $backup)) { break }; $backup = $base + $suffix }
    if (Test-Path $backup) { Fail "Too many backups today ($base...)." }
    Say "Backing up to $backup ..."
    Copy-Item $Bundle $backup -Recurse

    # 4. Fresh Ortoo from git (tracked files only, no node_modules)
    $zip = "$env:TEMP\ortoo-$head.zip"
    Say "git archive $head ..."
    git archive --format=zip -o $zip HEAD
    if ($LASTEXITCODE -ne 0) { Fail 'git archive failed.' }
} finally { Pop-Location }

Remove-Item "$Bundle\Ortoo" -Recurse -Force
Expand-Archive $zip "$Bundle\Ortoo"
Remove-Item $zip

# 5. Modem: offer the fork's release build if it differs
$modemVer = ModemVersion "$Bundle\vardefm.exe"
$modemChanged = $false
if ((Test-Path $ForkExe) -and ((Get-FileHash $ForkExe).Hash -ne (Get-FileHash "$Bundle\vardefm.exe").Hash)) {
    $forkVer = ModemVersion $ForkExe
    Say "Fork release exe differs: bundle $modemVer, fork $forkVer" 'Yellow'
    if (AskYes 'Put the fork build into the bundle?') {
        Copy-Item $ForkExe "$Bundle\vardefm.exe" -Force
        $modemVer = ModemVersion "$Bundle\vardefm.exe"
        $modemChanged = $true
    }
}

# 6. README line 1 (and line 7 by hand if the modem changed)
$readme = "$Bundle\README.txt"
$bytes = [IO.File]::ReadAllBytes($readme)
$isAscii = -not ($bytes | Where-Object { $_ -gt 0x7F } | Select-Object -First 1)
$newLine1 = "Built from Ortoo $head, VardeFM $modemVer"
if ($isAscii) {
    $text = [IO.File]::ReadAllText($readme)
    $text = [regex]::Replace($text, '^[^\r\n]*', $newLine1)
    [IO.File]::WriteAllText($readme, $text, (New-Object Text.ASCIIEncoding))
    Say "README line 1: $newLine1"
} else {
    Say "README has non-ASCII characters: set line 1 by hand to: $newLine1" 'Yellow'
    Start-Process notepad $readme -Wait
}
if ($modemChanged) {
    Say ("README line 7 now: " + (Get-Content $readme)[6]) 'Yellow'
    Say 'Modem changed: update line 7 in Notepad, Ctrl+S, close Notepad.' 'Yellow'
    Start-Process notepad $readme -Wait
}

# 7. Copy to the stick (its old Ortoo folder is removed first, so deleted files go too)
do {
    $vol = Get-Volume | Where-Object { $_.DriveType -eq 'Removable' -and $_.FileSystemLabel -eq $StickLabel -and $_.DriveLetter }
    if (-not $vol) {
        if (-not (AskYes "Stick '$StickLabel' not found. Plug it in and try again?")) {
            Say "Bundle is rebuilt in $Bundle, but NOT copied to the stick." 'Yellow'; Read-Host 'Press Enter to close'; exit 0
        }
    }
} until ($vol)
$Stick = "$($vol.DriveLetter):\OrtooBundle"
Say "Copying to $Stick ..."
if (Test-Path "$Stick\Ortoo") { Remove-Item "$Stick\Ortoo" -Recurse -Force }
robocopy $Bundle $Stick /E /R:2 /W:2 /NFL /NDL /NJH /NJS | Out-Null
if ($LASTEXITCODE -ge 8) { Fail "robocopy to the stick failed (code $LASTEXITCODE)." }

# 8. Check
Say ''
Say '=== Done ===' 'Green'
Say ("Bundle: " + (Get-Content "$Bundle\README.txt" -First 1))
Say ("Stick:  " + (Get-Content "$Stick\README.txt" -First 1))
Say ("Stick modem: " + (& "$Stick\vardefm.exe" --version))
Say "Backup: $backup"
Read-Host 'Press Enter to close'
