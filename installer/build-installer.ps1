# build-installer.ps1 - builds Ortoo's per-user installer, Ortoo-<version>-Setup.exe (release step 2c).
#
#   powershell -NoProfile -ExecutionPolicy Bypass -File installer\build-installer.ps1 -Tag v0.1.10
#   powershell -NoProfile -ExecutionPolicy Bypass -File installer\build-installer.ps1 -Test [-Commit <rev>]
#     [-Vardefm <exe>] [-VardeFMRepo <dir>] [-Iscc <exe>] [-Iss <file>] [-WorkDir <dir>] [-Cache <dir>]
#
# -Tag      a release: the tag must exist and package.json at the tag must say the same version
#           ("v" + version). The worktree's state does not matter: the payload is the tag's files.
# -Test     a test build of a commit (default HEAD), version "<package.json version>-dev+<12-hex hash>",
#           ISCC gets /DOrtooTest=1 (the .iss makes it "Ortoo Test"). -TestLabel <a-z0-9> adds ".<label>" to the
#           version, for two test builds of one commit (installer-test's update).
# -Vardefm  the modem, default <VardeFMRepo>\target\dist\vardefm.exe; it must say "vardefm <pinned
#           version>" and be a static-CRT build (it must not name VCRUNTIME140 / api-ms-win-crt).
# -VardeFMRepo  the VardeFM fork, default ..\vardeFM next to this repo. Only read: its tag
#           v<pinned version> is exported (git archive) into the work folder, and cargo-about runs there.
#           The tag must be the pinned commit ($VardefmCommit) for a release. Until the tag exists, a -Test
#           build exports the pinned commit (build.log and THIRD-PARTY-NOTICES.txt say so); a release
#           refuses.
# -Iscc     Inno Setup 6's ISCC.exe, default: the per-user or all-users install, else PATH.
# -Iss      the Inno script, default installer\ortoo.iss.
# -WorkDir  where payload\ and output\ go, default installer\ (both git-ignored).
# -Cache    where the Node zip is kept between builds, default installer\payload\cache (git-ignored).
#
# Steps: the commit and version; the modem (version, static CRT); Node (the pinned zip, SHA256 against the
# pinned hash AND nodejs.org's SHASUMS256.txt; node.exe + LICENSE only); the Ortoo files from git archive
# (bin\ all, ASCII only; app\ the allowlist, forms\ whole: refused without a form forms.json lists, the
# LAXNORTHEAST forms' licence or their pin file);
# the fork's licences and cargo-about's THIRD-PARTY-LICENSES.html; THIRD-PARTY-NOTICES.txt and
# version.txt; the text files a user may open in Notepad made CRLF (refused if one is not); ISCC.
# Output: <WorkDir>\output\Ortoo-<version>-Setup.exe, its .sha256 and build.log (every input and
# payload file with its SHA256). Exit 0 built, 1 refused or failed (build.log says why; nothing
# but build.log is written to output\ then).

param(
    [string]$Tag, [switch]$Test, [string]$Commit = 'HEAD', [string]$TestLabel,
    [string]$Vardefm, [string]$VardeFMRepo, [string]$Iscc, [string]$Iss, [string]$WorkDir, [string]$Cache
)

$ErrorActionPreference = 'Stop'

# Pinned inputs: each bump is on purpose, with a release note line.
$NodeVersion = '24.23.0'
$NodeZipSha256 = '7f8cb5585b380e593928948c25f94dedea987f5f5a8d51fbbf3b2a1511cc8772'   # nodejs.org SHASUMS256.txt, 2026-11-30
$VardefmVersion = '0.3.2-ortoo.7'
$VardefmCommit = 'ee699fe33a2410aed3022cd97843c9885720694b'   # the fork's commit for it (its licences and notices)
# app\: Ortoo's runtime files (DECISIONS 2c #8). forms\ whole: K6OLI's LAXNORTHEAST forms ship (12-13,
# MIT; forms\LAXNORTHEAST-SOURCE.txt), #16 superseded.
$AppFiles = @('server.js', 'console-writer.js', 'deliveries.js', 'form-loader.js', 'relay-store.js',
    'package.json', 'settings.default.json', 'LICENSE', 'public', 'forms')

$here = $PSScriptRoot
$repo = Split-Path -Parent $here
if (-not $WorkDir) { $WorkDir = $here }
if (-not $Cache) { $Cache = Join-Path $here 'payload\cache' }
if (-not $Iss) { $Iss = Join-Path $here 'ortoo.iss' }
if (-not $VardeFMRepo) { $VardeFMRepo = Join-Path (Split-Path -Parent $repo) 'vardeFM' }
if (-not $Vardefm) { $Vardefm = Join-Path $VardeFMRepo 'target\dist\vardefm.exe' }
$payload = Join-Path $WorkDir 'payload'
$files = Join-Path $payload 'files'
$outDir = Join-Path $WorkDir 'output'
$building = Join-Path $outDir '.building'

$log = New-Object 'System.Collections.Generic.List[string]'
function Log([string]$Line) { $log.Add($Line); [Console]::Out.WriteLine($Line) }
function Stop-Build([string]$Why) { throw $Why }

function Get-Sha256([string]$File) {
    $s = [IO.File]::OpenRead($File)
    try { $h = [Security.Cryptography.SHA256]::Create().ComputeHash($s) } finally { $s.Dispose() }
    -join ($h | ForEach-Object { $_.ToString('x2') })
}

# A program's output and exit code; its stderr is output too (never an error record that stops the build).
function Invoke-Native([string]$Exe, [string[]]$ArgList, [string]$Cwd) {
    $ErrorActionPreference = 'Continue'
    if ($Cwd) { Push-Location -LiteralPath $Cwd }
    try { $o = @(& $Exe @ArgList 2>&1 | ForEach-Object { "$_" }); $code = $LASTEXITCODE }
    finally { if ($Cwd) { Pop-Location } }
    [pscustomobject]@{ Code = $code; Out = $o; Text = ($o -join "`n").Trim() }
}
# git, never writing to the repo it reads (no index refresh).
function Invoke-Git([string]$Dir, [string[]]$ArgList) { Invoke-Native 'git' (@('--no-optional-locks', '-C', $Dir) + $ArgList) }

function Remove-Tree([string]$Path) { if (Test-Path -LiteralPath $Path) { Remove-Item -LiteralPath $Path -Recurse -Force } }

function Expand-Tar([string]$Tar, [string]$Dest) {
    $null = New-Item -ItemType Directory -Force -Path $Dest
    $r = Invoke-Native (Join-Path $env:SystemRoot 'System32\tar.exe') @('-x', '-f', $Tar, '-C', $Dest)
    if ($r.Code -ne 0) { Stop-Build "tar could not unpack $Tar ($($r.Text))" }
    Remove-Item -LiteralPath $Tar -Force
}

function Test-Ascii([string]$File) { -not (@([IO.File]::ReadAllBytes($File) | Where-Object { $_ -ge 0x80 }).Count) }

# Latin-1 maps each byte to one char and back: text is changed only where a regex says so.
$Latin1 = [Text.Encoding]::GetEncoding(28591)
# Pure CRLF: at least one CRLF, no bare LF, no bare CR (a missing file is not).
function Test-Crlf([string]$File) {
    if (-not (Test-Path -LiteralPath $File)) { return $false }
    $t = $Latin1.GetString([IO.File]::ReadAllBytes($File))
    $t.Contains("`r`n") -and -not [regex]::IsMatch($t, '(?<!\r)\n|\r(?!\n)')
}

# "<exe> --version", stdin closed, at most 30 s: a wrong exe that waits for input or opens a window
# does not hang the build.
function Get-ExeVersion([string]$Exe) {
    $psi = New-Object Diagnostics.ProcessStartInfo
    $psi.FileName = $Exe
    $psi.Arguments = '--version'
    $psi.UseShellExecute = $false
    $psi.RedirectStandardInput = $true
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    $psi.CreateNoWindow = $true
    $p = [Diagnostics.Process]::Start($psi)
    try {
        $p.StandardInput.Close()
        $so = $p.StandardOutput.ReadToEndAsync()
        $se = $p.StandardError.ReadToEndAsync()
        if (-not $p.WaitForExit(30000)) { try { $p.Kill() } catch { }; Stop-Build "$Exe --version did not end within 30 s." }
        ($so.Result + $se.Result).Trim()
    } finally { $p.Dispose() }
}

# Two paths the same folder (any case, with or without a trailing backslash)?
function Test-SamePath([string]$A, [string]$B) {
    $a1 = [IO.Path]::GetFullPath($A).TrimEnd('\'); $b1 = [IO.Path]::GetFullPath($B).TrimEnd('\')
    [string]::Equals($a1, $b1, [StringComparison]::OrdinalIgnoreCase)
}

$code = 0
try {
    Log ("Ortoo installer build, {0:yyyy-MM-ddTHH:mm:ssZ}" -f [DateTime]::UtcNow)
    Log "Repo: $repo"
    Log "Work folder: $WorkDir"

    # Setup files of an earlier build go first, whatever happens next: output\ never holds one next to the
    # log of a build that stopped (or of another version), for someone to upload by mistake.
    if (Test-Path -LiteralPath $outDir) {
        Get-ChildItem -LiteralPath $outDir -File -Filter 'Ortoo-*-Setup.exe*' | ForEach-Object { Log "Removed from output: $($_.Name)"; Remove-Item -LiteralPath $_.FullName -Force }
    }
    Remove-Tree $building

    # 1. The commit and the version.
    if ([bool]$Tag -eq [bool]$Test) { Stop-Build 'Give -Tag <tag> (a release) or -Test [-Commit <rev>] (a test build).' }
    $rev = if ($Tag) { "refs/tags/$Tag" } else { $Commit }
    $r = Invoke-Git $repo @('rev-parse', '--verify', '--quiet', "$rev^{commit}")
    # A tag by its exact name: git finds a loose ref in any case on NTFS (V0.1.0 for v0.1.0).
    if ($r.Code -eq 0 -and $Tag -and -not ((Invoke-Git $repo @('for-each-ref', '--format=%(refname)', "refs/tags/$Tag")).Out -ccontains "refs/tags/$Tag")) { $r.Code = 1 }
    if ($r.Code -ne 0) { Stop-Build $(if ($Tag) { "Tag $Tag not found in $repo." } else { "Commit $Commit not found in $repo." }) }
    $commitId = $r.Text
    $r = Invoke-Git $repo @('show', "${commitId}:package.json")
    $pkgVersion = $null
    try { $pkgVersion = [string](($r.Out -join "`n") | ConvertFrom-Json).version } catch { }
    if (-not $pkgVersion) { Stop-Build "package.json at $rev has no version." }
    if ($Tag) {
        if ("v$pkgVersion" -cne $Tag) { Stop-Build "package.json at $Tag says version $($pkgVersion): the tag must be v$pkgVersion." }
        $version = $pkgVersion
    } else {
        $version = "$pkgVersion-dev+$($commitId.Substring(0, 12))"
        if ($TestLabel) {
            if ($TestLabel -cnotmatch '^[a-z0-9]{1,16}$') { Stop-Build "-TestLabel must be 1-16 of a-z, 0-9 ('$TestLabel')." }
            $version += ".$TestLabel"
        }
    }
    if ($TestLabel -and -not $Test) { Stop-Build '-TestLabel is for -Test builds only.' }
    # Inno's VersionInfoVersion (the exe's file version) must be numbers only.
    if ($pkgVersion -notmatch '^\d+\.\d+\.\d+$') { Stop-Build "package.json's version $pkgVersion is not X.Y.Z (the Setup.exe's file version needs one)." }
    Log "Ortoo $version, commit $commitId$(if ($Tag) { " (tag $Tag)" } else { ' (test build)' })"
    # The notices template is the commit's, like the files it describes (not the worktree's).
    $r = Invoke-Git $repo @('show', "${commitId}:installer/THIRD-PARTY-NOTICES.txt")
    if ($r.Code -ne 0) { Stop-Build "installer\THIRD-PARTY-NOTICES.txt is missing at $rev (the notices template)." }
    $noticesTemplate = ($r.Out -join "`r`n") + "`r`n"

    # 2. The tools: git-ignored output folders, the .iss, ISCC, cargo-about.
    foreach ($p in 'installer/payload/cache/x', 'installer/payload/files/x', 'installer/output/x') {
        if ((Invoke-Git $repo @('check-ignore', '-q', '--no-index', $p)).Code -ne 0) { Stop-Build ".gitignore must ignore installer/payload/ and installer/output/ ($p is not ignored)." }
    }
    if (-not (Test-Path -LiteralPath $Iss -PathType Leaf)) { Stop-Build "No Inno script at $Iss (installer\ortoo.iss is release step 2c stage 3; pass -Iss <file> until then)." }
    Log "Inno script: $Iss"
    if ($Iscc) {
        if (-not (Test-Path -LiteralPath $Iscc -PathType Leaf)) { Stop-Build "ISCC.exe not found at $Iscc." }
    } else {
        $Iscc = @((Join-Path $env:LOCALAPPDATA 'Programs\Inno Setup 6\ISCC.exe'),
            (Join-Path ${env:ProgramFiles(x86)} 'Inno Setup 6\ISCC.exe'),
            (Join-Path $env:ProgramFiles 'Inno Setup 6\ISCC.exe')) | Where-Object { Test-Path -LiteralPath $_ -PathType Leaf } | Select-Object -First 1
        if (-not $Iscc) { $c = Get-Command ISCC.exe -ErrorAction SilentlyContinue; if ($c) { $Iscc = $c.Source } }
        if (-not $Iscc) { Stop-Build 'ISCC.exe (Inno Setup 6) not found: install Inno Setup 6, or pass -Iscc <path>.' }
    }
    Log "ISCC: $Iscc (its version comes with the compile: ISCC.exe's file version says 0.0.0.0)"

    # The fork: its tag for the modem's version, and its worktree. The licences come from the tag, so the
    # exe must be built from it: a release refuses a fork whose HEAD is not the tag or has changes (the exe
    # in target\dist is built from the worktree); a test build only warns.
    # (0.1.9) The tag must be the pinned commit for a release (a test build warns). No tag yet: a test
    # build takes the pinned commit, and says so; a release refuses.
    $forkTag = "v$VardefmVersion"
    $r = Invoke-Git $VardeFMRepo @('rev-parse', '--verify', '--quiet', "refs/tags/$forkTag^{commit}")
    if ($r.Code -eq 0) {
        $forkCommit = $r.Text
        $forkName = $forkTag
        $forkTagText = $forkTag
        if ($forkCommit -ne $VardefmCommit) {
            if ($Tag) { Stop-Build "The VardeFM fork's tag $forkTag is commit $forkCommit, not the pinned $VardefmCommit (build-installer.ps1 `$VardefmCommit): check the tag, or pin its commit." }
            Log "WARNING: the VardeFM fork's tag $forkTag is commit $forkCommit, not the pinned $VardefmCommit."
        }
        Log "VardeFM fork: $VardeFMRepo, tag $forkTag = $forkCommit"
    } else {
        if ($Tag) { Stop-Build "Tag $forkTag not found in the VardeFM fork at $VardeFMRepo." }
        $r = Invoke-Git $VardeFMRepo @('rev-parse', '--verify', '--quiet', "$VardefmCommit^{commit}")
        if ($r.Code -ne 0) { Stop-Build "Tag $forkTag not found in the VardeFM fork at $VardeFMRepo, nor the pinned commit $VardefmCommit." }
        $forkCommit = $r.Text
        $forkName = "the pinned commit $forkCommit"
        $forkTagText = "$forkTag (not tagged yet)"
        Log "VardeFM fork: $VardeFMRepo, no tag $forkTag yet: the pinned commit $forkCommit (a test build; a release needs the tag)"
    }
    $forkHead = (Invoke-Git $VardeFMRepo @('rev-parse', 'HEAD')).Text
    $forkChanged = @((Invoke-Git $VardeFMRepo @('status', '--porcelain')).Out | Where-Object { $_.Trim() })
    if ($forkHead -eq $forkCommit -and -not $forkChanged.Count) { Log "VardeFM fork worktree: at $forkName, clean" }
    else {
        $why = "HEAD $forkHead, $($forkChanged.Count) changed or new files"
        if ($Tag) { Stop-Build "The VardeFM fork's worktree must be at $forkTag and clean for a release, with vardefm.exe built from it ($why)." }
        Log "WARNING: the VardeFM fork's worktree is not at $forkName or not clean ($why): vardefm.exe may not match the licences taken."
    }

    # 3. A clean payload (the cache is kept).
    foreach ($d in $files, (Join-Path $payload 'src'), (Join-Path $payload 'fork'), $building) { Remove-Tree $d }
    foreach ($f in 'src.tar', 'fork.tar', 'SHASUMS256.txt') { Remove-Tree (Join-Path $payload $f) }
    foreach ($d in $files, (Join-Path $files 'modem'), (Join-Path $files 'node'), (Join-Path $files 'app'), $Cache) { $null = New-Item -ItemType Directory -Force -Path $d }

    # 4. The modem: the pinned version, a static CRT. Run as the copy in the payload (nothing runs in the fork).
    if (-not (Test-Path -LiteralPath $Vardefm -PathType Leaf)) { Stop-Build "vardefm.exe not found at $Vardefm (build it in the fork, or pass -Vardefm <exe>)." }
    $vexe = Join-Path $files 'modem\vardefm.exe'
    Copy-Item -LiteralPath $Vardefm -Destination $vexe
    $said = Get-ExeVersion $vexe
    if ($said -cne "vardefm $VardefmVersion") { Stop-Build "$Vardefm says '$said', not 'vardefm $VardefmVersion' (the pinned modem version)." }
    $bytes = [Text.Encoding]::ASCII.GetString([IO.File]::ReadAllBytes($vexe))
    foreach ($dll in 'vcruntime140', 'api-ms-win-crt') {
        if ($bytes.IndexOf($dll, [StringComparison]::OrdinalIgnoreCase) -ge 0) { Stop-Build "$Vardefm names $dll`: not a static-CRT build (build the fork with crt-static)." }
    }
    $bytes = $null
    Log "Modem: vardefm $VardefmVersion, static CRT"
    Log ("{0}  {1}" -f (Get-Sha256 $Vardefm), $Vardefm)

    # 5. Node: the pinned zip (cached), its SHA256 = the pinned one = the one in nodejs.org's SHASUMS256.txt.
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
    $zipName = "node-v$NodeVersion-win-x64.zip"
    $zip = Join-Path $Cache $zipName
    $base = "https://nodejs.org/dist/v$NodeVersion"
    if (Test-Path -LiteralPath $zip) {
        $h = Get-Sha256 $zip
        if ($h -ne $NodeZipSha256) { Stop-Build "$zip has SHA256 $h, not the pinned $($NodeZipSha256): delete it (the next build downloads it again)." }
        Log "Node zip from the cache: $zip"
    } else {
        $part = "$zip.partial"
        Log "Downloading $base/$zipName"
        try { (New-Object Net.WebClient).DownloadFile("$base/$zipName", $part) } catch { Remove-Tree $part; Stop-Build "Could not download $base/$zipName ($($_.Exception.Message))." }
        $h = Get-Sha256 $part
        if ($h -ne $NodeZipSha256) { Remove-Tree $part; Stop-Build "The downloaded $zipName has SHA256 $h, not the pinned $NodeZipSha256." }
        Move-Item -LiteralPath $part -Destination $zip
    }
    $sums = Join-Path $payload 'SHASUMS256.txt'
    try { (New-Object Net.WebClient).DownloadFile("$base/SHASUMS256.txt", $sums) } catch { Stop-Build "Could not download $base/SHASUMS256.txt ($($_.Exception.Message))." }
    $line = @([IO.File]::ReadAllLines($sums) | Where-Object { $_ -match "^([0-9a-f]{64})\s+$([regex]::Escape($zipName))$" })
    Remove-Item -LiteralPath $sums -Force
    if ($line.Count -ne 1 -or ($line[0] -split '\s+')[0] -ne $NodeZipSha256) { Stop-Build "nodejs.org's SHASUMS256.txt does not list $zipName with the pinned SHA256 $NodeZipSha256 ($($line -join ' | '))." }
    Log "$NodeZipSha256  $zipName (pinned; the same in $base/SHASUMS256.txt)"
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $z = [IO.Compression.ZipFile]::OpenRead($zip)
    try {
        foreach ($n in 'node.exe', 'LICENSE') {
            $e = $z.GetEntry("node-v$NodeVersion-win-x64/$n")
            if (-not $e) { Stop-Build "$zipName has no $n." }
            [IO.Compression.ZipFileExtensions]::ExtractToFile($e, (Join-Path $files "node\$n"))
        }
    } finally { $z.Dispose() }
    $nodeExe = Join-Path $files 'node\node.exe'
    $said = Get-ExeVersion $nodeExe
    if ($said -cne "v$NodeVersion") { Stop-Build "node.exe from $zipName says '$said', not v$NodeVersion." }

    # 6. Ortoo's files, from the commit (git archive), never from the worktree.
    $src = Join-Path $payload 'src'
    $tar = Join-Path $payload 'src.tar'
    $r = Invoke-Git $repo @('archive', '--format=tar', '-o', $tar, $commitId)
    if ($r.Code -ne 0) { Stop-Build "git archive $commitId failed ($($r.Text))." }
    Expand-Tar $tar $src
    if (-not (Test-Path -LiteralPath (Join-Path $src 'bin'))) { Stop-Build "$rev has no bin\." }
    Copy-Item -LiteralPath (Join-Path $src 'bin') -Destination (Join-Path $files 'bin') -Recurse
    $notAscii = @(Get-ChildItem -LiteralPath (Join-Path $files 'bin') -File -Recurse | Where-Object { -not (Test-Ascii $_.FullName) } | ForEach-Object Name)
    if ($notAscii.Count) { Stop-Build "bin\ must be ASCII only (Windows PowerShell 5.1 reads a file without a BOM as ANSI): $($notAscii -join ', ')." }
    foreach ($a in $AppFiles) {
        $p = Join-Path $src $a
        if (-not (Test-Path -LiteralPath $p)) { Stop-Build "$a is missing at $rev (app\ allowlist)." }
        Copy-Item -LiteralPath $p -Destination (Join-Path $files "app\$a") -Recurse
    }
    $forms = Join-Path $files 'app\forms'
    # The forms ship as they are: every file forms.json lists, and the LAXNORTHEAST forms' licence
    # and pin file (forms\README.md).
    $formsList = $null
    try { $formsList = @(([IO.File]::ReadAllText((Join-Path $forms 'forms.json')).TrimStart([char]0xFEFF) | ConvertFrom-Json).forms) } catch { }
    if (-not $formsList -or -not $formsList.Count) { Stop-Build "app\forms\forms.json at $rev lists no forms (or could not be read)." }
    $missing = @(@($formsList | ForEach-Object { [string]$_.file }) + @('LICENSE-LAXNORTHEAST.txt', 'LAXNORTHEAST-SOURCE.txt') |
        Where-Object { -not $_ -or -not (Test-Path -LiteralPath (Join-Path $forms $_) -PathType Leaf) })
    if ($missing.Count) { Stop-Build "app\forms at $rev is missing: $($missing -join ', ') (the forms ship with Ortoo)." }
    Log "Forms: $($formsList.Count) in forms.json, all present, with LICENSE-LAXNORTHEAST.txt and LAXNORTHEAST-SOURCE.txt"
    Copy-Item -LiteralPath (Join-Path $src 'LICENSE') -Destination (Join-Path $files 'LICENSE')
    Copy-Item -LiteralPath (Join-Path $src 'assets\icon.ico') -Destination (Join-Path $files 'ortoo.ico')
    # The guides: docs\HOW-TO-START-UP.md becomes README.txt (the Full Guide), docs\QUICK-START.md
    # QUICK-START.txt. A release refuses without either, a test build warns. Each must be ASCII: they are
    # read in Notepad and served by Ortoo as they are.
    foreach ($g in @(@('HOW-TO-START-UP.md', 'README.txt'), @('QUICK-START.md', 'QUICK-START.txt'))) {
        $doc = Join-Path $src "docs\$($g[0])"
        if (Test-Path -LiteralPath $doc) {
            if (-not (Test-Ascii $doc)) { Stop-Build "docs\$($g[0]) must be ASCII (it becomes $($g[1]))." }
            Copy-Item -LiteralPath $doc -Destination (Join-Path $files $g[1])
        }
        elseif ($Tag) { Stop-Build "docs\$($g[0]) is missing at $Tag (it becomes $($g[1]))." }
        else { Log "WARNING: no docs\$($g[0]) at this commit: no $($g[1])." }
    }
    Remove-Tree $src

    # 7. The fork at the modem's tag, or the pinned commit (checked in step 2): its licences and the crates' (cargo-about), in
    # the work folder only.
    $fork = Join-Path $payload 'fork'
    $tar = Join-Path $payload 'fork.tar'
    $r = Invoke-Git $VardeFMRepo @('archive', '--format=tar', '-o', $tar, $forkCommit)
    if ($r.Code -ne 0) { Stop-Build "git archive $forkName in the fork failed ($($r.Text))." }
    Expand-Tar $tar $fork
    foreach ($n in 'LICENSE-MIT', 'LICENSE-APACHE') { Copy-Item -LiteralPath (Join-Path $fork $n) -Destination (Join-Path $files "modem\$n") }
    $cargo = Get-Command cargo.exe -ErrorAction SilentlyContinue
    if (-not $cargo) { $cargo = Get-Item -LiteralPath (Join-Path $env:USERPROFILE '.cargo\bin\cargo.exe') -ErrorAction SilentlyContinue }
    if (-not $cargo) { Stop-Build 'cargo.exe not found (cargo-about runs through it).' }
    $cargoExe = if ($cargo.Source) { $cargo.Source } else { $cargo.FullName }
    $r = Invoke-Native $cargoExe @('about', '--version')
    if ($r.Code -ne 0 -or $r.Text -notmatch '^cargo-about \d') { Stop-Build "cargo-about not found (cargo install cargo-about): $($r.Text)" }
    Log $r.Text
    $env:CARGO_TARGET_DIR = Join-Path $fork 'target'
    $html = Join-Path $files 'modem\THIRD-PARTY-LICENSES.html'
    $r = Invoke-Native $cargoExe @('about', 'generate', '-m', 'crates\vardefm-cli\Cargo.toml', 'about.hbs', '-o', $html) $fork
    if ($r.Code -ne 0 -or -not (Test-Path -LiteralPath $html)) { Stop-Build "cargo about generate failed (exit $($r.Code)): $($r.Text)" }
    Remove-Tree $fork

    # 8. THIRD-PARTY-NOTICES.txt (the commit's template, read in step 1) and version.txt.
    $t = $noticesTemplate.Replace('{{ORTOO_VERSION}}', $version).Replace('{{ORTOO_COMMIT}}', $commitId).Replace('{{NODE_VERSION}}', $NodeVersion).Replace('{{VARDEFM_VERSION}}', $VardefmVersion).Replace('{{VARDEFM_TAG}}', $forkTagText).Replace('{{VARDEFM_COMMIT}}', $forkCommit)
    if ($t -match '\{\{|\}\}') { Stop-Build "THIRD-PARTY-NOTICES.txt: a placeholder was not filled in ($([regex]::Match($t, '\{\{[^}]*\}\}').Value))." }
    [IO.File]::WriteAllText((Join-Path $files 'THIRD-PARTY-NOTICES.txt'), $t, (New-Object Text.ASCIIEncoding))
    if (-not (Test-Ascii (Join-Path $files 'THIRD-PARTY-NOTICES.txt')) -or $t -match '[^\x00-\x7F]') { Stop-Build 'THIRD-PARTY-NOTICES.txt must be ASCII.' }
    $built = [DateTime]::UtcNow.ToString('yyyy-MM-ddTHH:mm:ssZ', [Globalization.CultureInfo]::InvariantCulture)
    [IO.File]::WriteAllText((Join-Path $files 'version.txt'), "Ortoo $version ($commitId), VardeFM $VardefmVersion, Node $NodeVersion, built $built`r`n", (New-Object Text.ASCIIEncoding))

    # 8b. The text files a user may open in Notepad: CRLF whatever git archive gave (it follows the build
    # PC's core.autocrlf; Notepad before Windows 10 1809 shows an LF-only file as one line). Only a bare LF
    # becomes CRLF; every other byte stays (read and written as Latin-1, byte for byte). .html, .js,
    # .json and .ps1 are left as they are. Then each must be pure CRLF, or the build stops naming it.
    $crlfFiles = @('LICENSE', 'app\LICENSE', 'THIRD-PARTY-NOTICES.txt', 'modem\LICENSE-MIT', 'modem\LICENSE-APACHE', 'node\LICENSE', 'version.txt', 'QUICK-START.txt', 'README.txt',
        'app\forms\LICENSE-LAXNORTHEAST.txt', 'app\forms\LAXNORTHEAST-SOURCE.txt')   # both checked present above (forms ship)
    $crlfFiles = @($crlfFiles | Where-Object { ($_ -notin 'QUICK-START.txt', 'README.txt') -or (Test-Path -LiteralPath (Join-Path $files $_)) })   # a test build may have no guides
    foreach ($n in $crlfFiles) {
        $p = Join-Path $files $n
        if (-not (Test-Path -LiteralPath $p)) { continue }   # named by the check below
        $text = $Latin1.GetString([IO.File]::ReadAllBytes($p))
        $fixed = [regex]::Replace($text, '(?<!\r)\n', "`r`n")
        if ($fixed -cne $text) { [IO.File]::WriteAllBytes($p, $Latin1.GetBytes($fixed)) }
    }
    $notCrlf = @($crlfFiles | Where-Object { -not (Test-Crlf (Join-Path $files $_)) })
    if ($notCrlf.Count) { Stop-Build "These files must have CRLF line ends only (they open in Notepad): $($notCrlf -join ', ')." }

    # 9. The payload, every file with its SHA256.
    $left = @(Get-ChildItem -LiteralPath $payload -Force | Where-Object { -not (Test-SamePath $_.FullName $files) -and -not (Test-SamePath $_.FullName $Cache) } | ForEach-Object Name)
    if ($left.Count) { Stop-Build "Left in the payload folder: $($left -join ', ')." }
    Log 'Payload:'
    $root = (Resolve-Path -LiteralPath $files).Path.TrimEnd('\') + '\'
    foreach ($f in @(Get-ChildItem -LiteralPath $files -File -Recurse | Sort-Object FullName)) {
        Log ("{0}  payload/{1}" -f (Get-Sha256 $f.FullName), $f.FullName.Substring($root.Length).Replace('\', '/'))
    }

    # 10. ISCC, into output\.building; the Setup.exe moved into output\ only when it is complete.
    $name = "Ortoo-$version-Setup"
    $null = New-Item -ItemType Directory -Force -Path $building
    $isccArgs = @("/DAppVersion=$version", "/DAppVersionNumeric=$pkgVersion", "/DNodeVersion=$NodeVersion", "/DVardefmVersion=$VardefmVersion", "/DPayloadDir=$((Resolve-Path -LiteralPath $files).Path)")
    if ($Test) { $isccArgs += '/DOrtooTest=1' }
    $isccArgs += @("/O$building", "/F$name", $Iss)
    Log "ISCC $($isccArgs -join ' ')"
    $r = Invoke-Native $Iscc $isccArgs
    foreach ($l in $r.Out) { if ($l.Trim()) { Log "  | $l" } }
    $exe = Join-Path $building "$name.exe"
    # 6.3 or later: x64compatible and ExecAndCaptureOutput (the .iss needs both). Checked first, so an older
    # ISCC that fails on the .iss is named as the reason.
    $m = [regex]::Match(($r.Out -join "`n"), 'Compiler engine version: Inno Setup (\d+\.\d+\.\d+)')
    if ($m.Success -and [version]$m.Groups[1].Value -lt [version]'6.3.0') { Stop-Build "ISCC is Inno Setup $($m.Groups[1].Value): 6.3 or later is needed." }
    if ($r.Code -ne 0 -or -not (Test-Path -LiteralPath $exe)) { Stop-Build "ISCC failed (exit $($r.Code))." }
    if (-not $m.Success) { Stop-Build 'ISCC did not say its version ("Compiler engine version: Inno Setup X.Y.Z").' }
    Log "ISCC version: Inno Setup $($m.Groups[1].Value)"
    $final = Join-Path $outDir "$name.exe"
    Remove-Tree $final
    Move-Item -LiteralPath $exe -Destination $final
    Remove-Tree $building
    $h = Get-Sha256 $final
    [IO.File]::WriteAllText("$final.sha256", "$h  $name.exe`n", (New-Object Text.ASCIIEncoding))
    Log "Built: $final"
    Log "$h  $name.exe"
} catch {
    Log "BUILD STOPPED: $($_.Exception.Message)"
    try { Remove-Tree $building } catch { }
    $code = 1
}

try {
    $null = New-Item -ItemType Directory -Force -Path $outDir
    [IO.File]::WriteAllLines((Join-Path $outDir 'build.log'), $log, (New-Object Text.UTF8Encoding $false))
} catch { [Console]::Out.WriteLine("build.log could not be written: $($_.Exception.Message)"); $code = 1 }
exit $code
