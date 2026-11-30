# update-station.ps1 - update this station's Ortoo (and VardeFM if it changed)
# from the USB stick. Run it FROM THE STICK: double-click update-station.cmd in
# <stick>:\OrtooBundle. It never touches start-modem.ps1, settings.json or logs.

$ErrorActionPreference = 'Stop'
$Src = $PSScriptRoot                      # e.g. D:\OrtooBundle (the stick)
$Dst = 'C:\OrtooBundle'                   # this station's bundle

function Say($msg, $color = 'White') { Write-Host $msg -ForegroundColor $color }
function Fail($msg) { Say "STOPPED: $msg" 'Red'; Read-Host 'Press Enter to close'; exit 1 }
function AskYes($q) { (Read-Host "$q (Y/N)") -match '^[Yy]' }

Say '=== Ortoo station update ===' 'Cyan'

# 1. Sanity checks
if ($Src.TrimEnd('\') -ieq $Dst) { Fail "Run this from the USB stick, not from $Dst." }
if (-not (Test-Path "$Src\Ortoo\server.js")) { Fail "No Ortoo\server.js next to this script ($Src)." }
if (-not (Test-Path "$Dst\Ortoo")) { Fail "$Dst\Ortoo not found. For a new station copy the whole bundle instead." }

$newBuild = Get-Content "$Src\README.txt" -First 1
$oldBuild = Get-Content "$Dst\README.txt" -First 1 -ErrorAction SilentlyContinue
Say "This station: $oldBuild"
Say "Stick:        $newBuild" 'Yellow'
if ($newBuild -eq $oldBuild) {
    if (-not (AskYes 'Same build already installed. Update anyway?')) { exit 0 }
}

# 2. Stop the modem and Ortoo if they are running (found by their ports and path)
$procIds = @()
$procIds += Get-NetTCPConnection -LocalPort 3000, 8300 -State Listen -ErrorAction SilentlyContinue |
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
Say '=== Done ===' 'Green'
Say ("Ortoo:  " + (Get-Content "$Dst\README.txt" -First 1))
Say ("Modem:  " + (& "$Dst\vardefm.exe" --version) + $(if ($modemChanged) { '  (updated)' } else { '  (unchanged)' }))
Say "Backup: $backup"
Say 'start-modem.ps1 was not touched.'

# 7. Restart
if (AskYes 'Start the modem and Ortoo now?') {
    Start-Process "$Dst\start-modem.cmd" -WorkingDirectory $Dst
    Start-Sleep -Seconds 4
    Start-Process "$Dst\start-ortoo.cmd" -WorkingDirectory $Dst
    Start-Sleep -Seconds 4
    Start-Process 'http://localhost:3000'
    Say 'Started. In the browser press Ctrl+F5 once.' 'Cyan'
}
Read-Host 'Press Enter to close'
