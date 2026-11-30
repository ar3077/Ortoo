# rebuild-bundle.ps1 - DEV PC ONLY. Rebuild C:\OrtooBundle from Ortoo's current
# git commit (and the fork's release vardefm.exe if you say so), then copy the
# bundle to the USB stick. Double-click rebuild-bundle.cmd in C:\OrtooBundle.
#
# The master copy of this script, update-station and the README text is in the
# Ortoo repo (bundle/). They are taken from the commit being built:
# rebuild-bundle.ps1, update-station.ps1 and update-station.cmd into the bundle
# (never rebuild-bundle.cmd, it is running; never start-modem.ps1, it holds the
# station's settings), and README.txt = bundle/README.txt with line 1 "Built from
# Ortoo <hash>, VardeFM <version>" and the modem line set; every other byte (BOM,
# line ends) as in the repo.
#
# Test parameters (the defaults are the dev PC; tools/bundle-test.js uses them):
#   -Bundle, -Stick (the bundle folder on the stick), -Repo, -ForkExe,
#   -Answers y,n,... (the Y/N answers, in order), -NoWait (no "Esc closes" wait)
param(
    [string]$Bundle = 'C:\OrtooBundle',
    [string]$Stick = '',
    [string]$Repo = 'C:\apps\Ortoo',
    [string]$ForkExe = 'C:\apps\vardeFM\target\release\vardefm.exe',
    [string[]]$Answers = @(),
    [switch]$NoWait
)

$ErrorActionPreference = 'Stop'
$StickLabel = 'ESD-ISO'
# Test mode (tools/bundle-test.js): a vardefm.exe is a text file "vardefm <version>".
$TestMode = $env:ORTOO_BUNDLE_TEST -eq '1'
$answerQueue = New-Object 'System.Collections.Generic.Queue[string]'
foreach ($a in $Answers) { foreach ($x in ($a -split ',')) { $answerQueue.Enqueue($x) } }
$latin1 = [Text.Encoding]::GetEncoding(28591)   # bytes <-> chars one to one
$ModemLine = [regex]'(?m)^([ \t]*vardefm\.exe[ \t]+the VardeFM )(\S+)'

function Say($msg, $color = 'White') { Write-Host $msg -ForegroundColor $color }

# Typing waiting in the window (a paste meant for another window) is dropped
# before a question, so it can't answer it.
function Clear-Typed { try { if (-not [Console]::IsInputRedirected) { $Host.UI.RawUI.FlushInputBuffer() } } catch { } }

# The end: only Esc closes. Anything else typed or pasted is shown back, so a
# command pasted here by mistake isn't lost.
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

function Fail($msg) { Say "STOPPED: $msg" 'Red'; Wait-Close 'Ortoo rebuild - STOPPED'; exit 1 }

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

function ModemVersion($exe) {   # "vardefm 0.3.2-ortoo.4" -> "0.3.2-ortoo.4"
    $text = if ($TestMode) { Get-Content $exe -First 1 } else { & $exe --version }
    (($text | Select-Object -First 1) -split '\s+')[-1]
}

# A file of the commit, its exact bytes (PowerShell pipes would re-encode them).
function GitBytes($spec) {
    $psi = New-Object Diagnostics.ProcessStartInfo 'git', "cat-file blob $spec"
    $psi.WorkingDirectory = $Repo
    $psi.UseShellExecute = $false
    $psi.RedirectStandardOutput = $true
    $psi.CreateNoWindow = $true
    $p = [Diagnostics.Process]::Start($psi)
    $ms = New-Object IO.MemoryStream
    $p.StandardOutput.BaseStream.CopyTo($ms)
    $p.WaitForExit()
    if ($p.ExitCode -ne 0) { Fail "git cat-file blob $spec failed (is it committed?)." }
    , $ms.ToArray()
}

Say '=== Rebuild Ortoo bundle ===' 'Cyan'
function SamePath($a, $b) { [IO.Path]::GetFullPath($a).TrimEnd('\') -ieq [IO.Path]::GetFullPath($b).TrimEnd('\') }
if ($TestMode -and ((SamePath $Bundle 'C:\OrtooBundle') -or (SamePath $Repo 'C:\apps\Ortoo') -or -not $Stick)) {
    Fail 'Test mode: give -Bundle, -Repo and -Stick away from the real ones.'
}
if (-not (Test-Path "$Repo\.git")) { Fail "This is for the dev PC only ($Repo not found). On a station use update-station.cmd." }
if ($PSScriptRoot.TrimEnd('\') -ine $Bundle.TrimEnd('\')) { Fail "Run this from $Bundle on the dev PC, not from $PSScriptRoot." }

# 1. Ortoo repo state
Push-Location $Repo
try {
    $head = (git rev-parse --short=7 HEAD).Trim()
    $headFull = (git rev-parse HEAD).Trim()
    Say ("Ortoo HEAD: " + (git log -1 --oneline))

    # The README text first: a broken one stops before anything changes.
    $readmeText = GitBytes "${headFull}:bundle/README.txt"
    $hasBom = $readmeText.Length -ge 3 -and $readmeText[0] -eq 0xEF -and $readmeText[1] -eq 0xBB -and $readmeText[2] -eq 0xBF
    $skip = if ($hasBom) { 3 } else { 0 }
    $readmeBody = $latin1.GetString($readmeText, $skip, $readmeText.Length - $skip)
    $modemLines = $ModemLine.Matches($readmeBody).Count
    if ($modemLines -ne 1) {
        Fail "bundle/README.txt has $modemLines modem lines ('  vardefm.exe        the VardeFM <version>'), wanted 1. Fix it in the repo and commit."
    }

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

    # 3b. The bundle's scripts from the commit (not rebuild-bundle.cmd: it is running)
    foreach ($f in 'rebuild-bundle.ps1', 'update-station.ps1', 'update-station.cmd') {
        [IO.File]::WriteAllBytes("$Bundle\$f", (GitBytes "${headFull}:bundle/$f"))
    }
    Say 'Scripts from the commit: rebuild-bundle.ps1, update-station.ps1, update-station.cmd'

    # 4. Fresh Ortoo from git (tracked files only, no node_modules, no bundle/)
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
if ((Test-Path $ForkExe) -and ((Get-FileHash $ForkExe).Hash -ne (Get-FileHash "$Bundle\vardefm.exe").Hash)) {
    $forkVer = ModemVersion $ForkExe
    Say "Fork release exe differs: bundle $modemVer, fork $forkVer" 'Yellow'
    if (AskYes 'Put the fork build into the bundle?') {
        Copy-Item $ForkExe "$Bundle\vardefm.exe" -Force
        $modemVer = ModemVersion "$Bundle\vardefm.exe"
    }
}

# 6. README: the repo's text, line 1 and the modem line set (byte for byte otherwise)
$nl = $readmeBody.IndexOf("`n")
$eol = if ($nl -gt 0 -and $readmeBody[$nl - 1] -eq "`r") { "`r`n" } else { "`n" }
$line1 = "Built from Ortoo $head, VardeFM $modemVer"
$body = $ModemLine.Replace($readmeBody, [Text.RegularExpressions.MatchEvaluator] { param($m) $m.Groups[1].Value + $modemVer }, 1)
$bom = if ($hasBom) { [byte[]](0xEF, 0xBB, 0xBF) } else { [byte[]]@() }
[IO.File]::WriteAllBytes("$Bundle\README.txt", [byte[]]($bom + $latin1.GetBytes("$line1$eol$body")))
Say "README line 1: $line1"
Say ("README modem line: " + $ModemLine.Match($body).Value.Trim())

# 7. Copy to the stick (its old Ortoo folder is removed first, so deleted files go too)
if (-not $Stick) {
    do {
        $vol = Get-Volume | Where-Object { $_.DriveType -eq 'Removable' -and $_.FileSystemLabel -eq $StickLabel -and $_.DriveLetter }
        if (-not $vol) {
            if (-not (AskYes "Stick '$StickLabel' not found. Plug it in and try again?")) {
                Say "Bundle is rebuilt in $Bundle, but NOT copied to the stick." 'Yellow'
                Wait-Close 'Ortoo rebuild - NOT on the stick'
                exit 0
            }
        }
    } until ($vol)
    $Stick = "$($vol.DriveLetter):\OrtooBundle"
}
Say "Copying to $Stick ..."
if (Test-Path "$Stick\Ortoo") { Remove-Item "$Stick\Ortoo" -Recurse -Force }
robocopy $Bundle $Stick /E /R:2 /W:2 /NFL /NDL /NJH /NJS | Out-Null
if ($LASTEXITCODE -ge 8) { Fail "robocopy to the stick failed (code $LASTEXITCODE)." }

# 8. Check
Say ''
Say '=== Done ===' 'Green'
Say ("Bundle: " + (Get-Content "$Bundle\README.txt" -First 1))
Say ("Stick:  " + (Get-Content "$Stick\README.txt" -First 1))
Say ("Stick modem: vardefm " + (ModemVersion "$Stick\vardefm.exe"))
Say "Backup: $backup"
Wait-Close 'Ortoo rebuild - DONE'
exit 0
