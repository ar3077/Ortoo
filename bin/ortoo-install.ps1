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
#            settings.json, deliveries-*.json, relay-queue.json, relay-queue\, ortoo-debug.log(.old)
#            and forms\ into <d>, through a staging folder "<d>.migrating" (nothing half-migrated).
#            settings.json without a downloadDir gets the bundle's old Received folder
#            (<profile>\Documents\Ortoo\Received, or -OldReceived) if it exists, through node
#            (ortoo-json.js), so received files stay where they were. Then <bundle>\MIGRATED.txt
#            (or <d>\MIGRATED.txt if the bundle folder can't be written). station.json is not
#            written here: Station Setup imports start-modem.ps1. The bundle is not changed otherwise.
#            Exit 0 migrated, 1 nothing done (no bundle settings.json, or <d> has settings.json),
#            2 refused (the bundle runs) or failed.
# Output: what was done or why not, on stdout (the installer shows it).

param([switch]$Check, [switch]$Backup, [switch]$Migrate, [string]$Data, [string]$App, [string]$NewVersion,
    [string]$Bundle = 'C:\OrtooBundle', [string]$OldReceived, [string]$Node)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'ortoo-common.ps1')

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

try {
    $modes = @($Check, $Backup, $Migrate | Where-Object { $_ })
    if ($modes.Count -ne 1) { Say 'Give one of -Check, -Backup, -Migrate.'; exit 2 }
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
        $appFinal = Join-Path $bk $appName
        if (Test-Path -LiteralPath $appFinal) { Remove-Item -LiteralPath $appFinal -Recurse -Force }   # the same version again: the newer copy
        Rename-Item -LiteralPath (Join-Path $bk "$appName.partial") -NewName $appName
        Say "Backed up Ortoo $old`: $appFinal"
        foreach ($x in @(Get-ChildItem -LiteralPath $bk -Directory -Filter 'app-*' | Where-Object { $_.Name -notlike '*.partial' } | Sort-Object CreationTimeUtc -Descending | Select-Object -Skip 2)) {
            Remove-Item -LiteralPath $x.FullName -Recurse -Force; Say "Removed the older backup $($x.Name)"
        }
        foreach ($x in @(Get-ChildItem -LiteralPath $bk -Directory -Filter 'data-*' | Where-Object { $_.Name -notlike '*.partial' } | Sort-Object Name -Descending | Select-Object -Skip 5)) {
            Remove-Item -LiteralPath $x.FullName -Recurse -Force; Say "Removed the older backup $($x.Name)"
        }
        exit 0
    }

    # ---------------------------------------------------------------- -Migrate --
    if ($Migrate) {
        if (-not $Bundle) { Say '-Migrate needs -Bundle; nothing was done.'; exit 2 }
        $Bundle = [IO.Path]::GetFullPath($Bundle)
        # Never while the bundle runs (its files are in use, and both would send the relay queue).
        $bundleLc = $Bundle.TrimEnd('\').ToLowerInvariant() + '\'
        $busy = @(Get-OrtooBundleProcesses) + @(Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object {
            ([string]$_.ExecutablePath).ToLowerInvariant().StartsWith($bundleLc) -or ([string]$_.CommandLine).ToLowerInvariant().Contains($bundleLc) })
        $busy = @($busy | Where-Object { $_ } | Sort-Object ProcessId -Unique)
        if ($busy.Count) {
            Say 'Not migrated: the USB-stick bundle is running:'
            foreach ($b in $busy) { Say "  - $(Get-OrtooProcessLabel $b.ProcessId)" }
            Say 'Stop it with Ctrl+C in its two windows, then run Setup again.'
            exit 2
        }
        $src = Join-Path $Bundle 'Ortoo'
        if (-not (Test-Path -LiteralPath (Join-Path $src 'settings.json') -PathType Leaf)) { Say "Nothing to migrate: $src\settings.json is not there."; exit 1 }
        if (Test-Path -LiteralPath $paths.Settings) { Say "Not migrated: $($paths.Settings) is there already (this PC has Ortoo data); the bundle's data was left where it is."; exit 1 }
        $items = @()
        foreach ($n in 'settings.json', 'relay-queue.json', 'relay-queue', 'ortoo-debug.log', 'ortoo-debug.log.old', 'forms') { $f = Join-Path $src $n; if (Test-Path -LiteralPath $f) { $items += Get-Item -LiteralPath $f -Force } }
        $items += @(Get-ChildItem -LiteralPath $src -File -Filter 'deliveries-*.json')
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
            # Into place: a new data folder is the staging folder renamed; an existing one gets its items.
            if (-not (Test-Path -LiteralPath $Data)) {
                $null = New-Item -ItemType Directory -Force -Path (Split-Path -Parent $Data)
                Move-Item -LiteralPath $stage -Destination $Data
            } else {
                foreach ($c in @(Get-ChildItem -LiteralPath $stage -Force)) { Move-Item -LiteralPath $c.FullName -Destination (Join-Path $Data $c.Name) }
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
        try { [IO.File]::WriteAllText($where, $body, (New-Object Text.UTF8Encoding $false)) }
        catch { $where = Join-Path $Data 'MIGRATED.txt'; [IO.File]::WriteAllText($where, $body, (New-Object Text.UTF8Encoding $false)); Say "($Bundle could not be written: MIGRATED.txt is in $Data.)" }
        Say $body
        Say "Written: $where"
        exit 0
    }
} catch {
    Say "ortoo-install.ps1 failed: $($_.Exception.Message)"
    exit 2
}
