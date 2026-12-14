# ortoo-install.ps1 - the installer's own steps (release step 2c). The installer (installer\ortoo.iss)
# runs it from its temporary folder ({tmp}\bin, next to ortoo-common.ps1 and ortoo-json.js), before
# or after it copies the files, with every path given; it never looks for an Ortoo layout and never
# uses ORTOO_SETTINGS:
#
#   powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File
#     "{tmp}\bin\ortoo-install.ps1" -Check|-Backup|-Migrate -Data "%LOCALAPPDATA%\Ortoo" ...
#
#   -Check   -Data <d> [-App <app>]
#            what keeps the installer from going on (as Station Setup's -Check): this data folder's
#            Ortoo (run.json, port.txt), any modem (vardefm.exe), the USB-stick bundle. Nothing is
#            stopped. Exit 0 nothing running, 2 something runs (named).
#   -Backup  -App <app> -Data <d> -NewVersion <ver>
#            before an update: <d>\backups\app-<old version> (app\, bin\, modem\, version.txt; not
#            node\) and <d>\backups\data-<yyyyMMdd-HHmmss>-before-<ver> (settings.json, station.json,
#            deliveries-*.json, relay-queue.json, relay-queue\, forms\; not the logs). Made as
#            "<name>.partial" and renamed only when everything is copied; the last 2 app and last 5
#            data backups are kept. Exit 0 done, 2 failed (nothing half-made, nothing pruned).
#   -Migrate -Bundle <C:\OrtooBundle> -Data <d> [-OldReceived <folder>] [-Node <node.exe>]
#            a first install on a USB-stick-bundle station: COPIES (never moves) <bundle>\Ortoo's
#            settings.json, deliveries-*.json, relay-queue.json, relay-queue\ and ortoo-debug.log(.old)
#            into <d>, through a staging folder "<d>.migrating" (nothing half-migrated). Not the
#            bundle's forms\: Ortoo ships the forms (app\forms), so none are copied.
#            settings.json without a downloadDir gets the bundle's old Received folder
#            (<profile>\Documents\Ortoo\Received, or -OldReceived) if it exists, through node
#            (ortoo-json.js), so received files stay where they were. A downloadDir inside the bundle
#            folder (C:\OrtooBundle\Received) is kept too, and MIGRATED.txt and the output say that
#            received files and chat logs stay there (nothing is moved). Then <bundle>\MIGRATED.txt
#            (or <d>\MIGRATED.txt if the bundle folder can't be written). station.json is not
#            written here: Station Setup imports start-modem.ps1. The bundle is not changed otherwise.
#            Exit 0 migrated, 1 nothing done (no bundle settings.json, or <d> has settings.json),
#            2 refused (the bundle runs) or failed.
#   -Swap    -App <app>
#            an install or update: the installer copies the new files into <app>\.new (the old install
#            untouched while it copies, so a Cancel or a failed copy leaves it as it was), then runs this.
#            File by file: every old file of Ortoo's in <app> (app\ bin\ modem\ node\, the top-level
#            files an install has, and the new files' top-level names; never Inno's unins000.* and
#            is-*.tmp or anything else of a user's) moved to <app>\.old\; .swap-in.txt (the new files'
#            paths) written; every new file from .new\ into its place; then .swap-done written and
#            .old, .new, .swap-in.txt and last .swap-done removed. A file that can't be moved (held
#            open without delete sharing) is retried for about 2 s; then every move is undone (the
#            old install as it was, .new as staged: Inno's rollback removes it). Exit 0 done, 2 failed
#            and put back (the file named), 3 not all put back (the next Setup's -Clean does). On a
#            failure, for Setup's own message: "Failed file: <path in app>" and "Reason: <why>", each
#            on a line of its own, when a file could not be moved. <why> by the Windows error code, not
#            its text (Windows' language): in-use (32, 33), access-denied (5), else "other: <the
#            message, first letter in lower case, no final '.'>". Tests only:
#            ORTOO_INSTALL_FAULT=swap-cut:<n> (a power cut after n new files), =undo-stuck (the
#            last move's undo fails: exit 3), =swap-nofile (fails before any file is moved), =swap-early (fails before -Swap's own try),
#            =nofile-stuck (fails after the first old file moved, not on a move, and that move's undo fails: exit 3, no file named).
#   -Clean   -App <app>
#            what an update that broke off (a power cut in -Swap) left: unless .swap-done says the
#            swap had finished, the new files listed in .swap-in.txt taken out and every file in .old\
#            put back (over a file there): the old install exactly; then .old, .new and the two marks
#            removed. Run before anything else of an install. Exit 0 done (or nothing to do), 2 failed.
# Output: what was done or why not, on stdout (the installer shows it).

param([switch]$Check, [switch]$Backup, [switch]$Migrate, [switch]$Swap, [switch]$Clean, [string]$Data, [string]$App, [string]$NewVersion,
    [string]$Bundle = 'C:\OrtooBundle', [string]$OldReceived, [string]$Node)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'ortoo-common.ps1')
Set-OrtooUtf8Output
# Tests only: -Migrate fails here, before its own checks, as a load or parse error would (exit 1).
if ($Migrate -and $env:ORTOO_INSTALL_FAULT -eq 'load') { throw 'test fault: -Migrate failed before its own checks' }

function Say([string]$Line) { [Console]::Out.WriteLine($Line) }
$inv = [Globalization.CultureInfo]::InvariantCulture

# A name part from a version: letters, digits, . - + only.
function ConvertTo-OrtooSafeName([string]$s) { $t = ($s -replace '[^A-Za-z0-9.+-]', '_'); if ($t) { $t } else { 'unknown' } }

# Every file under a folder (or the file itself): relative path -> length.
function Get-OrtooFileList([string]$Root) {
    $h = @{}
    if (Test-Path -LiteralPath $Root -PathType Leaf) { $h[''] = (Get-Item -LiteralPath $Root).Length; return $h }
    foreach ($f in @(Get-ChildItem -LiteralPath $Root -Recurse -Force -File)) { $h[$f.FullName.Substring($Root.Length)] = $f.Length }
    $h
}

# A file's SHA-256 (hex). .NET, not Get-FileHash: that comes from a module, which a PowerShell 5.1
# started from PowerShell 7 (its PSModulePath inherited) can't load.
function Get-OrtooSha256([string]$File) {
    $sha = [Security.Cryptography.SHA256]::Create()
    $s = [IO.File]::Open($File, 'Open', 'Read', 'Read')
    try { -join ($sha.ComputeHash($s) | ForEach-Object { $_.ToString('x2') }) } finally { $s.Close(); $sha.Dispose() }
}

# Copies a file or folder to Dest and checks every file arrived with its length (a throw if not).
function Copy-OrtooItem([string]$Src, [string]$Dest) {
    $isDir = Test-Path -LiteralPath $Src -PathType Container
    if ($isDir) { Copy-Item -LiteralPath $Src -Destination $Dest -Recurse -Force } else { Copy-Item -LiteralPath $Src -Destination $Dest -Force }
    $a = Get-OrtooFileList $Src
    $b = Get-OrtooFileList $Dest
    foreach ($k in $a.Keys) { if (-not $b.ContainsKey($k) -or $b[$k] -ne $a[$k]) { throw "$Src was not copied completely ($Dest$k)." } }
}

# This process and its parents (the installer, a PowerShell that runs this): never "something
# running" (Setup.exe run from C:\OrtooBundle has that folder on its command line).
function Get-OrtooSelfAndParents($All) {
    $ids = @{}
    $id = $PID
    while ($id -and -not $ids.ContainsKey([int]$id)) {
        $ids[[int]$id] = $true
        $p = $All | Where-Object { $_.ProcessId -eq $id } | Select-Object -First 1
        $id = if ($p) { $p.ParentProcessId } else { 0 }
    }
    $ids
}

# What the installer must not run beside, besides Get-OrtooRunning's rule: the stick bundle's programs
# (its node / vardefm, and a PowerShell or cmd running its start scripts: run from the bundle folder
# or naming it on the command line), and any program run from the install folder (App). An editor
# that merely has a bundle file open is not the bundle running. Each: What, Pid, Label.
function Get-OrtooInstallBusy([string]$BundlePath, [string]$AppPath) {
    $all = @(Get-CimInstance Win32_Process -ErrorAction SilentlyContinue)
    $skip = Get-OrtooSelfAndParents $all
    $bl = if ($BundlePath) { $BundlePath.TrimEnd('\').ToLowerInvariant() + '\' } else { $null }
    $al = if ($AppPath) { $AppPath.TrimEnd('\').ToLowerInvariant() + '\' } else { $null }
    foreach ($p in $all) {
        if ($skip.ContainsKey([int]$p.ProcessId)) { continue }
        $exe = ([string]$p.ExecutablePath).ToLowerInvariant()
        $cmd = ([string]$p.CommandLine).ToLowerInvariant()
        $name = ([string]$p.Name).ToLowerInvariant()
        $inBundle = ($cmd -match '\\ortoobundle\\') -or ($exe -match '\\ortoobundle\\') -or ($bl -and ($exe.StartsWith($bl) -or $cmd.Contains($bl)))
        if ($inBundle -and $name -in 'node.exe', 'vardefm.exe', 'powershell.exe', 'pwsh.exe', 'cmd.exe') {
            [pscustomobject]@{ What = "The USB-stick bundle ($name)"; Pid = [int]$p.ProcessId; Label = (Get-OrtooProcessLabel $p.ProcessId) }
        } elseif ($al -and $exe.StartsWith($al)) {
            [pscustomobject]@{ What = "A program of this install ($name)"; Pid = [int]$p.ProcessId; Label = (Get-OrtooProcessLabel $p.ProcessId) }
        }
    }
}

# Why a move failed, for Setup's message (orange4 c): by the Windows error code (the HRESULT's low
# 16 bits), so it reads the same in every Windows language.
# Known limits (left as they are): an exception with no message gives "other: " (Setup: "(other:)"); a file being deleted (delete pending) also fails with error 5, so it reads access-denied.
function Get-OrtooMoveReason($Ex) {
    $code = $Ex.HResult -band 0xFFFF
    if ($code -eq 32 -or $code -eq 33) { return 'in-use' }
    if ($code -eq 5) { return 'access-denied' }
    $t = ([string]$Ex.Message).Trim().TrimEnd('.')
    if ($t.Length -gt 0) { $t = $t.Substring(0, 1).ToLowerInvariant() + $t.Substring(1) }
    return "other: $t"
}

# A file moved, retried while something holds it without delete sharing (a scanner, an editor).
function Move-OrtooFileRetry([string]$From, [string]$To, [string]$Rel) {
    for ($i = 1; ; $i++) {
        try { [IO.File]::Move($From, $To); return }
        catch {
            $ex = if ($_.Exception.InnerException) { $_.Exception.InnerException } else { $_.Exception }
            $m = [string]$ex.Message
            if ($i -ge 8) {
                $script:moveFailRel = $Rel
                $script:moveFailWhy = Get-OrtooMoveReason $ex
                throw "$Rel`: $($m.Trim().TrimEnd('.'))"
            }
            Say "  $Rel can not be moved yet ($m); retrying."
            Start-Sleep -Milliseconds 250
        }
    }
}

# A folder made with its missing parents; each one made is added to Made (so it can be undone).
function New-OrtooDirTracked([string]$Dir, $Made) {
    if ([IO.Directory]::Exists($Dir)) { return }
    New-OrtooDirTracked ([IO.Path]::GetDirectoryName($Dir)) $Made
    $null = [IO.Directory]::CreateDirectory($Dir)
    $Made.Add($Dir)
}

# The empty folders under Root removed, deepest first (Root itself kept).
function Remove-OrtooEmptyDirs([string]$Root) {
    foreach ($d in @(Get-ChildItem -LiteralPath $Root -Recurse -Force -Directory | Sort-Object { $_.FullName.Length } -Descending)) {
        if (-not @(Get-ChildItem -LiteralPath $d.FullName -Force).Count) { try { [IO.Directory]::Delete($d.FullName) } catch { } }
    }
}

try {
    $modes = @($Check, $Backup, $Migrate, $Swap, $Clean | Where-Object { $_ })
    if ($modes.Count -ne 1) { Say 'Give one of -Check, -Backup, -Migrate, -Swap, -Clean.'; exit 2 }

    # ------------------------------------------------------------ -Swap -Clean --
    if ($Swap -or $Clean) {
        if (-not $App) { Say '-Swap and -Clean need -App; nothing was done.'; exit 2 }
        $App = [IO.Path]::GetFullPath($App).TrimEnd('\')
        $newDir = Join-Path $App '.new'
        $oldDir = Join-Path $App '.old'
        # Written before the first new file goes in (phase 2): the new files' paths, so -Clean can take
        # them out again after a power cut.
        $swapIn = Join-Path $App '.swap-in.txt'
        # Written once every new file is in place and removed last: a .old left then holds nothing to put back.
        $doneMark = Join-Path $App '.swap-done'
        # What an Ortoo install ever had at the top of {app}. Anything else there (Inno's unins000.* and
        # is-*.tmp, a user's own file) is never moved or removed.
        $owned = @{}
        foreach ($n in 'app', 'bin', 'modem', 'node', 'version.txt', 'ortoo.ico', 'LICENSE', 'QUICK-START.txt', 'README.txt', 'THIRD-PARTY-NOTICES.txt') { $owned[$n] = $true }
        # The empty folders left in Ortoo's own top-level folders removed (those too, if empty).
        $tidy = {
            foreach ($n in @($owned.Keys)) {
                $d = Join-Path $App $n
                if (-not (Test-Path -LiteralPath $d -PathType Container)) { continue }
                Remove-OrtooEmptyDirs $d
                if (-not @(Get-ChildItem -LiteralPath $d -Force).Count) { try { [IO.Directory]::Delete($d) } catch { } }
            }
        }
    }
    if ($Swap) {
        # Tests only: -Swap fails before it looks at anything (the outer catch's line, nothing moved).
        if ($env:ORTOO_INSTALL_FAULT -eq 'swap-early') { throw 'test fault: before the swap' }
        if (-not (Test-Path -LiteralPath $newDir -PathType Container)) { Say "Nothing staged: $newDir is not there; nothing was moved."; exit 2 }
        foreach ($x in $oldDir, $swapIn, $doneMark) { if (Test-Path -LiteralPath $x) { Say "$x is there from an earlier update (-Clean first); nothing was moved."; exit 2 } }
        $rel = { param($f, $root) $f.Substring($root.Length + 1) }
        # The new files' own top-level names are Ortoo's too.
        foreach ($top in @(Get-ChildItem -LiteralPath $newDir -Force)) { $owned[$top.Name] = $true }
        $oldFiles = @(foreach ($top in @(Get-ChildItem -LiteralPath $App -Force)) {
            if (-not $owned.ContainsKey($top.Name)) { continue }
            if ($top.PSIsContainer) { Get-ChildItem -LiteralPath $top.FullName -Recurse -Force -File } else { $top }
        })
        $newFiles = @(Get-ChildItem -LiteralPath $newDir -Recurse -Force -File)
        $newDirs = @(Get-ChildItem -LiteralPath $newDir -Recurse -Force -Directory)
        $moves = New-Object Collections.Generic.List[object]
        $made = New-Object Collections.Generic.List[string]
        try {
            # Tests only: -Swap fails before any file is moved (no "Failed file:" line).
            if ($env:ORTOO_INSTALL_FAULT -eq 'swap-nofile') { throw 'test fault: no file moved' }
            foreach ($f in $oldFiles) {
                $r = & $rel $f.FullName $App
                $to = Join-Path $oldDir $r
                New-OrtooDirTracked ([IO.Path]::GetDirectoryName($to)) $made
                Move-OrtooFileRetry $f.FullName $to $r
                $moves.Add(@($f.FullName, $to, $r))
                # Tests only: a failure that is not a move's, after one old file moved (its undo fails too).
                if ($env:ORTOO_INSTALL_FAULT -eq 'nofile-stuck') { throw 'test fault: after one move' }
            }
            [IO.File]::WriteAllText($swapIn, ((@($newFiles | ForEach-Object { & $rel $_.FullName $newDir }) -join "`r`n") + "`r`n"))
            foreach ($d in $newDirs) { New-OrtooDirTracked (Join-Path $App (& $rel $d.FullName $newDir)) $made }
            foreach ($f in $newFiles) {
                # Tests only: a power cut after <n> new files went in (no undo).
                if ($env:ORTOO_INSTALL_FAULT -eq "swap-cut:$($moves.Count - $oldFiles.Count)") { Say 'test fault: the swap was cut off'; exit 9 }
                $r = & $rel $f.FullName $newDir
                $to = Join-Path $App $r
                New-OrtooDirTracked ([IO.Path]::GetDirectoryName($to)) $made
                Move-OrtooFileRetry $f.FullName $to $r
                $moves.Add(@($f.FullName, $to, $r))
            }
        } catch {
            $why = ([string]$_.Exception.Message).Trim().TrimEnd('.')
            # Which file and why, before the undo's own moves (which can fail too) are tried.
            $failRel = $script:moveFailRel
            $failWhy = $script:moveFailWhy
            $stuck = @()
            for ($i = $moves.Count - 1; $i -ge 0; $i--) {
                $m = $moves[$i]
                # Tests only: the last move's undo fails (exit 3).
                if ($env:ORTOO_INSTALL_FAULT -in 'undo-stuck', 'nofile-stuck' -and $i -eq $moves.Count - 1) { $stuck += $m[2]; continue }
                try { Move-OrtooFileRetry $m[1] $m[0] $m[2] } catch { $stuck += $m[2] }
            }
            for ($i = $made.Count - 1; $i -ge 0; $i--) { try { [IO.Directory]::Delete($made[$i]) } catch { } }
            if ($failRel) { Say "Failed file: $failRel"; Say "Reason: $failWhy" }
            if ($stuck.Count) {
                Say "The new files could not be put in place: $why. Moving back failed too for: $($stuck -join ', ') (the old ones are in $oldDir, the new ones in $newDir; the next Setup puts the old ones back). Run Setup again."
                exit 3
            }
            try { if (Test-Path -LiteralPath $swapIn) { Remove-Item -LiteralPath $swapIn -Force } } catch { }
            Say "The new files could not be put in place: $why. The old install is back as it was."
            exit 2
        }
        try { [IO.File]::WriteAllText($doneMark, '') } catch { Say "Warning: $doneMark could not be written ($($_.Exception.Message))." }
        $left = $false
        foreach ($x in $oldDir, $newDir, $swapIn) {
            try { if (Test-Path -LiteralPath $x) { Remove-Item -LiteralPath $x -Recurse -Force } } catch { $left = $true; Say "Warning: $x could not be removed ($($_.Exception.Message)); the next Setup removes it." }
        }
        if (-not $left) { try { Remove-Item -LiteralPath $doneMark -Force } catch { } }
        & $tidy
        Say "The new files are in place ($($newFiles.Count) files)."
        exit 0
    }
    if ($Clean) {
        $back = 0
        $dropped = 0
        if (-not (Test-Path -LiteralPath $doneMark) -and (Test-Path -LiteralPath $oldDir -PathType Container)) {
            # A swap that broke off: every file in .old is the old install's. In phase 2 (.swap-in.txt) the
            # new files already in place are taken out first; then the old ones go back, over anything there.
            if (Test-Path -LiteralPath $swapIn -PathType Leaf) {
                foreach ($r in @([IO.File]::ReadAllLines($swapIn) | Where-Object { $_ })) {
                    $f = Join-Path $App $r
                    if (Test-Path -LiteralPath $f -PathType Leaf) { Remove-Item -LiteralPath $f -Force; $dropped++ }
                }
            }
            foreach ($f in @(Get-ChildItem -LiteralPath $oldDir -Recurse -Force -File)) {
                $r = $f.FullName.Substring($oldDir.Length + 1)
                $to = Join-Path $App $r
                $null = [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($to))
                if (Test-Path -LiteralPath $to) { Remove-Item -LiteralPath $to -Force }
                Move-OrtooFileRetry $f.FullName $to $r
                $back++
            }
        }
        foreach ($x in $oldDir, $newDir, $swapIn, $doneMark) {
            if (-not (Test-Path -LiteralPath $x)) { continue }
            try { Remove-Item -LiteralPath $x -Recurse -Force }
            catch { Say "What an earlier update left in $x could not be removed: $($_.Exception.Message)"; exit 2 }
        }
        if ($back -or $dropped) { & $tidy; Say "Put back $back file(s) of the old install from $oldDir, took out $dropped new one(s) (an update that broke off)." }
        Say 'Nothing is left of an earlier update.'
        exit 0
    }

    if (-not $Data) { Say 'No -Data: the data folder (%LOCALAPPDATA%\Ortoo) must be given; nothing was done.'; exit 2 }
    $Data = [IO.Path]::GetFullPath($Data)
    if ($App) { $App = [IO.Path]::GetFullPath($App) }
    $nodeExe = if ($Node) { $Node } elseif ($App -and (Test-Path -LiteralPath (Join-Path $App 'node\node.exe'))) { Join-Path $App 'node\node.exe' } else { $null }
    $vardefm = if ($App -and (Test-Path -LiteralPath (Join-Path $App 'modem\vardefm.exe'))) { Join-Path $App 'modem\vardefm.exe' } else { $null }
    # The paths ortoo-common.ps1's functions take (Get-OrtooPaths would look for a layout here).
    $paths = [pscustomobject]@{ Root = $App; Layout = 'installer'; Server = $null; Node = $nodeExe; Vardefm = $vardefm
        DataDir = $Data; Settings = (Join-Path $Data 'settings.json') }

    # ------------------------------------------------------------------ -Check --
    if ($Check) {
        $running = @(Get-OrtooRunning $paths)
        $seen = @{}
        foreach ($r in $running) { $seen[[int]$r.Pid] = $true }
        foreach ($b in @(Get-OrtooInstallBusy $Bundle $App)) { if (-not $seen.ContainsKey($b.Pid)) { $seen[$b.Pid] = $true; $running += $b } }
        if ($running.Count) {
            Say 'Ortoo can not be installed while these run (the sound card and PTT port are in use, and files would be in use):'
            foreach ($r in $running) { Say "  - $($r.What): $($r.Label)" }
            Say 'Stop them first (Stop Ortoo, or Ctrl+C in their windows; the USB-stick bundle: its two windows), then run Setup again.'
            exit 2
        }
        Say 'Nothing of Ortoo is running.'
        exit 0
    }

    # ----------------------------------------------------------------- -Backup --
    if ($Backup) {
        if (-not $App -or -not $NewVersion) { Say '-Backup needs -App and -NewVersion; nothing was done.'; exit 2 }
        if (-not (Test-Path -LiteralPath $App -PathType Container)) { Say "No earlier install in $App`: nothing to back up."; exit 0 }
        $old = 'unknown'
        try { if ([IO.File]::ReadAllText((Join-Path $App 'version.txt')) -match '^\s*Ortoo\s+(\S+)') { $old = $Matches[1] } } catch { }
        $bk = Join-Path $Data 'backups'
        $appName = 'app-' + (ConvertTo-OrtooSafeName $old)
        $dataName = 'data-' + [DateTime]::Now.ToString('yyyyMMdd-HHmmss', $inv) + '-before-' + (ConvertTo-OrtooSafeName $NewVersion)
        $made = @()
        try {
            $null = New-Item -ItemType Directory -Force -Path $bk
            foreach ($p in @(Get-ChildItem -LiteralPath $bk -Directory -Filter '*.partial')) { Remove-Item -LiteralPath $p.FullName -Recurse -Force }
            # The data files (only those there are).
            $items = @()
            if (Test-Path -LiteralPath $Data -PathType Container) {
                foreach ($n in 'settings.json', 'station.json', 'relay-queue.json', 'relay-queue', 'forms') { $f = Join-Path $Data $n; if (Test-Path -LiteralPath $f) { $items += $f } }
                $items += @(Get-ChildItem -LiteralPath $Data -File -Filter 'deliveries-*.json' | ForEach-Object { $_.FullName })
            }
            if ($items.Count) {
                $dp = Join-Path $bk "$dataName.partial"
                $made += $dp
                $null = New-Item -ItemType Directory -Path $dp
                foreach ($f in $items) { Copy-OrtooItem $f (Join-Path $dp (Split-Path -Leaf $f)) }
            }
            # The program (node\ is the pinned file from nodejs.org: not kept).
            $ap = Join-Path $bk "$appName.partial"
            $made += $ap
            $null = New-Item -ItemType Directory -Path $ap
            foreach ($n in 'app', 'bin', 'modem', 'version.txt') { $f = Join-Path $App $n; if (Test-Path -LiteralPath $f) { Copy-OrtooItem $f (Join-Path $ap $n) } }
        } catch {
            foreach ($p in $made) { if (Test-Path -LiteralPath $p) { Remove-Item -LiteralPath $p -Recurse -Force -ErrorAction SilentlyContinue } }
            Say "The backup failed, so the update did not go on: $($_.Exception.Message)"
            exit 2
        }
        # Everything copied: the final names, then the old ones pruned.
        if ($items.Count) { Rename-Item -LiteralPath (Join-Path $bk "$dataName.partial") -NewName $dataName; Say "Backed up the data files: $(Join-Path $bk $dataName)" }
        # From here the backup is complete: anything that goes wrong is a warning, never a failed update.
        $stamp = [DateTime]::Now.ToString('yyyyMMdd-HHmmss', $inv)
        $appPartial = Join-Path $bk "$appName.partial"
        $appFinal = Join-Path $bk $appName
        if (Test-Path -LiteralPath $appFinal) {
            # The same version again: the old copy moved aside first (removed below), so the new one
            # takes its name; if it can't be moved (a file in it open), the new one gets a time stamp.
            try { Rename-Item -LiteralPath $appFinal -NewName "$appName.replaced-$stamp" }
            catch { Say "Warning: the older $appName could not be moved aside ($($_.Exception.Message))."; $appName = "$appName-$stamp"; $appFinal = Join-Path $bk $appName }
        }
        Rename-Item -LiteralPath $appPartial -NewName $appName
        Say "Backed up Ortoo $old`: $appFinal"
        $gone = { param($x) try { Remove-Item -LiteralPath $x.FullName -Recurse -Force; Say "Removed the older backup $($x.Name)" } catch { Say "Warning: the older backup $($x.FullName) could not be removed ($($_.Exception.Message)); remove it by hand." } }
        $all = @(Get-ChildItem -LiteralPath $bk -Directory)
        foreach ($x in @($all | Where-Object { $_.Name -like 'app-*.replaced-*' })) { & $gone $x }
        foreach ($x in @($all | Where-Object { $_.Name -like 'app-*' -and $_.Name -notlike '*.partial' -and $_.Name -notlike '*.replaced-*' } | Sort-Object CreationTimeUtc -Descending | Select-Object -Skip 2)) { & $gone $x }
        foreach ($x in @($all | Where-Object { $_.Name -like 'data-*' -and $_.Name -notlike '*.partial' } | Sort-Object Name -Descending | Select-Object -Skip 5)) { & $gone $x }
        exit 0
    }

    # ---------------------------------------------------------------- -Migrate --
    if ($Migrate) {
        if (-not $Bundle) { Say '-Migrate needs -Bundle; nothing was done.'; exit 2 }
        $Bundle = [IO.Path]::GetFullPath($Bundle)
        $src = Join-Path $Bundle 'Ortoo'
        # Nothing to do (said with exit 1 whatever runs).
        if (-not (Test-Path -LiteralPath (Join-Path $src 'settings.json') -PathType Leaf)) { Say "Nothing to migrate: $src\settings.json is not there."; exit 1 }
        if (Test-Path -LiteralPath $paths.Settings) { Say "Not migrated: $($paths.Settings) is there already (this PC has Ortoo data); the bundle's data was left where it is."; exit 1 }
        # node.exe for the settings.json edit, checked before anything is made.
        if (-not $paths.Node -or -not (Test-Path -LiteralPath $paths.Node -PathType Leaf)) { Say "-Migrate needs -Node (the install's node.exe, for settings.json) or -App with node\node.exe; nothing was done."; exit 2 }
        # Never while the bundle runs (its files are in use, and both would send the relay queue).
        $busy = @(@(Get-OrtooBundleProcesses | ForEach-Object { [pscustomobject]@{ Pid = [int]$_.ProcessId; Label = (Get-OrtooProcessLabel $_.ProcessId) } }) + @(Get-OrtooInstallBusy $Bundle $null) |
            Where-Object { $_ } | Sort-Object Pid -Unique)
        if ($busy.Count) {
            Say 'Not migrated: the USB-stick bundle is running:'
            foreach ($b in $busy) { Say "  - $($b.Label)" }
            Say 'Stop it with Ctrl+C in its two windows, then run Setup again.'
            exit 2
        }
        $items = @()
        foreach ($n in 'settings.json', 'relay-queue.json', 'relay-queue', 'ortoo-debug.log', 'ortoo-debug.log.old') { $f = Join-Path $src $n; if (Test-Path -LiteralPath $f) { $items += Get-Item -LiteralPath $f -Force } }
        $items += @(Get-ChildItem -LiteralPath $src -File -Filter 'deliveries-*.json')
        # A debug log already in the data folder (the installed Ortoo ran once) is kept; the bundle's is not copied.
        $items = @($items | Where-Object { -not ($_.Name -like 'ortoo-debug.log*' -and (Test-Path -LiteralPath (Join-Path $Data $_.Name))) })
        $clash = @($items | Where-Object { Test-Path -LiteralPath (Join-Path $Data $_.Name) } | ForEach-Object { $_.Name })
        if ($clash.Count) { Say "Not migrated: $Data already has $($clash -join ', '). Move them away, then run Setup again."; exit 2 }
        $stage = "$Data.migrating"
        try {
            if (Test-Path -LiteralPath $stage) { Remove-Item -LiteralPath $stage -Recurse -Force }
            $null = New-Item -ItemType Directory -Path $stage
            foreach ($i in $items) { Copy-OrtooItem $i.FullName (Join-Path $stage $i.Name) }
            # Each file the same as the bundle's (SHA-256), before settings.json is touched.
            foreach ($i in $items) {
                $files = if ($i.PSIsContainer) { @(Get-ChildItem -LiteralPath $i.FullName -Recurse -Force -File) } else { @($i) }
                foreach ($f in $files) {
                    $to = Join-Path $stage ($i.Name + $f.FullName.Substring($i.FullName.Length))
                    if ((Get-OrtooSha256 $f.FullName) -ne (Get-OrtooSha256 $to)) { throw "$($f.FullName) was not copied correctly." }
                }
            }
            # downloadDir: the bundle ran without ORTOO_DOCUMENTS, so its default Received folder was
            # <profile>\Documents\Ortoo\Received; keep it there if settings.json does not name one.
            $note = $null
            $was = if ($OldReceived) { $OldReceived } else { Join-Path $env:USERPROFILE 'Documents\Ortoo\Received' }
            $staged = Join-Path $stage 'settings.json'
            $s = $null
            try { $s = ([IO.File]::ReadAllText($staged).TrimStart([char]0xFEFF)) | ConvertFrom-Json } catch { }
            if ($s -is [Management.Automation.PSCustomObject] -and -not ([string]$s.downloadDir).Trim() -and (Test-Path -LiteralPath $was -PathType Container)) {
                $e = Set-OrtooJsonFile $paths $staged ([ordered]@{ downloadDir = $was })
                if ($e) { throw "settings.json: downloadDir could not be set ($e)" }
                $note = "downloadDir set to $was (where the bundle put received files)"
            }
            # Where received files and chat logs go from now on: settings.json's downloadDir, else the
            # one set just above, else Ortoo's default. Inside the bundle folder (C:\OrtooBundle\Received):
            # said in MIGRATED.txt and the output, nothing moved (retiring the bundle would delete them).
            $recv = if ($s -is [Management.Automation.PSCustomObject] -and ([string]$s.downloadDir).Trim()) { ([string]$s.downloadDir).Trim() }
                elseif ($note) { $was } else { Join-Path ([Environment]::GetFolderPath('MyDocuments')) 'Ortoo\Received' }
            $recvInBundle = $null
            try {
                $recvFull = [IO.Path]::GetFullPath($recv).TrimEnd('\')
                $bundleFull = $Bundle.TrimEnd('\')
                if ($recvFull -ieq $bundleFull -or $recvFull.StartsWith($bundleFull + '\', [StringComparison]::OrdinalIgnoreCase)) { $recvInBundle = $recv }
            } catch { }
            # Into place: a new data folder is the staging folder renamed (one step); an existing one gets
            # the items one by one, settings.json LAST (it marks the data folder as migrated), and on a
            # failure the items already moved go back, so a rerun migrates again.
            if (-not (Test-Path -LiteralPath $Data)) {
                $null = New-Item -ItemType Directory -Force -Path (Split-Path -Parent $Data)
                Move-Item -LiteralPath $stage -Destination $Data
            } else {
                $moved = New-Object Collections.Generic.List[string]
                try {
                    foreach ($c in @(@(Get-ChildItem -LiteralPath $stage -Force) | Sort-Object { $_.Name -eq 'settings.json' }, Name)) {
                        if ($env:ORTOO_INSTALL_FAULT -eq "move:$($c.Name)") { throw "test fault: the move of $($c.Name) failed" }   # tests only
                        Move-Item -LiteralPath $c.FullName -Destination (Join-Path $Data $c.Name)
                        $moved.Add($c.Name)
                    }
                } catch {
                    $why = $_.Exception.Message
                    $stuck = @()
                    foreach ($n in @($moved | Sort-Object -Descending)) {
                        try { Move-Item -LiteralPath (Join-Path $Data $n) -Destination (Join-Path $stage $n) } catch { $stuck += $n }
                    }
                    if ($stuck.Count) { throw "$why; and these could not be moved back out of $Data`: $($stuck -join ', ') (remove them by hand before running Setup again)" }
                    throw $why
                }
                Remove-Item -LiteralPath $stage -Recurse -Force
            }
        } catch {
            if (Test-Path -LiteralPath $stage) { Remove-Item -LiteralPath $stage -Recurse -Force -ErrorAction SilentlyContinue }
            Say "The migration failed; nothing was copied into $Data`: $($_.Exception.Message)"
            exit 2
        }
        $list = foreach ($i in $items) {
            $size = if ($i.PSIsContainer) { (@(Get-ChildItem -LiteralPath $i.FullName -Recurse -Force -File | Measure-Object Length -Sum).Sum) } else { $i.Length }
            "  {0}{1}  ({2} bytes)" -f $i.Name, $(if ($i.PSIsContainer) { '\' } else { '' }), [long]$size
        }
        $text = @(
            "Migrated to the installed Ortoo on $([DateTime]::Now.ToString('yyyy-MM-dd HH:mm', $inv)) ($env:COMPUTERNAME$(if ($NewVersion) { ", Ortoo $NewVersion" })).",
            '',
            "Copied (not moved) from $src to $Data`:"
        ) + @($list) + @(
            $(if ($note) { "settings.json: $note." } else { $null }),
            $(if ($recvInBundle) { "Received files and chat logs stay in $recvInBundle (Settings > Chat Setup..., `"Save received files to`"). Keep that folder when you retire the bundle, or choose another folder there and move the files." } else { $null }),
            '',
            'Left here: everything else. This folder is the fallback until it is retired.',
            '',
            'DO NOT start start-modem / start-ortoo from here while the installed Ortoo is in use:',
            '  - the relay queue was COPIED, so queued items would be sent twice;',
            '  - both use ports 3000 / 8300 / 8100 and the same sound card and PTT.',
            'To go back to the bundle: Stop Ortoo (and uninstall it, or just do not start it), then start the',
            "bundle as before. Items queued since the migration are only in $Data."
        ) | Where-Object { $null -ne $_ }
        $body = ($text -join "`r`n") + "`r`n"
        $where = Join-Path $Bundle 'MIGRATED.txt'
        # The data is migrated: MIGRATED.txt failing anywhere is a warning, not a failed install.
        try { [IO.File]::WriteAllText($where, $body, (New-Object Text.UTF8Encoding $false)) }
        catch {
            $first = $_.Exception.Message
            $where = Join-Path $Data 'MIGRATED.txt'
            try { [IO.File]::WriteAllText($where, $body, (New-Object Text.UTF8Encoding $false)); Say "($Bundle could not be written: MIGRATED.txt is in $Data.)" }
            catch { $where = $null; Say "Warning: MIGRATED.txt could not be written in $Bundle ($first) nor in $Data ($($_.Exception.Message)); its text is below." }
        }
        Say $body
        if ($where) { Say "Written: $where" }
        exit 0
    }
} catch {
    Say "ortoo-install.ps1 failed: $($_.Exception.Message)"
    exit 2
}
