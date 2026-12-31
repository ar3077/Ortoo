// installer-test.js — the installer (release step 2c): installer\build-installer.ps1.
//
//   node tools/installer-test.js [workdir] [--only name,name]
//
// Needs Inno Setup 6's ISCC.exe (ORTOO_ISCC, else the per-user install in
// %LOCALAPPDATA%\Programs\Inno Setup 6): without it every scenario is SKIPPED. The
// build's own work goes to <workdir> (-WorkDir), never installer\payload or
// installer\output; only the Node zip cache is shared with real builds
// (installer\payload\cache, git-ignored), so the 30 MB download happens once.
// build, build-tag and the installer scenarios build the real installer\ortoo.iss;
// build-refused uses a minimal .iss of its own (written into the workdir, never run).
// Nothing is ever written into the VardeFM fork (C:\apps\vardeFM): its git status
// (--no-optional-locks: no index refresh) and target\dist are the same afterwards.
//
// build          build-installer.ps1 -Test on HEAD: Ortoo-<ver>-dev+<hash>-Setup.exe and its
//                .sha256; the payload: node\ = node.exe (v24.23.0, the bytes from the zip whose
//                SHA256 is pinned) + LICENSE; modem\ = the vardefm.exe given (0.3.2-ortoo.7: ORTOO_VARDEFM,
//                else the fork's target\dist one), LICENSE-MIT / -APACHE and cargo-about's
//                THIRD-PARTY-LICENSES.html from the fork's tag v0.3.2-ortoo.7, or (0.1.9) while it has
//                none, the pinned commit (build.log and THIRD-PARTY-NOTICES.txt say so); app\ = the
//                allowlist from HEAD with HEAD's forms\ whole (forms ship 3: K6OLI's LAXNORTHEAST
//                forms, their licence and pin file, forms.json unstripped; no "Stripped:" in build.log);
//                bin\ = HEAD's bin\, ASCII; README.txt and QUICK-START.txt when HEAD has the docs (a
//                WARNING in build.log when it has no docs\QUICK-START.md); version.txt; THIRD-PARTY-NOTICES.txt filled in;
//                build.log lists every input and payload file with its SHA256; the repo's git
//                status unchanged; installer\payload and installer\output git-ignored.
//                build.log says whether the fork's worktree is at its tag and clean (else a warning).
// build-crlf     a -Test build with git's core.autocrlf=false (GIT_CONFIG_COUNT/KEY_0/VALUE_0: git archive
//                then gives LF): the files a user may open in Notepad are pure CRLF all the same:
//                QUICK-START.txt, README.txt, LICENSE, app\LICENSE, THIRD-PARTY-NOTICES.txt,
//                modem\LICENSE-MIT / -APACHE, node\LICENSE (the zip's bytes), version.txt; their text
//                otherwise their source's; THIRD-PARTY-LICENSES.html and app\server.js left as they are.
// build-refused  refused, with nothing in the output (Setup files of an earlier build there are removed
//                first): a tag that does not exist, one named in another case (VARA-FM-LAST), a tag
//                whose package.json version differs (vara-fm-last), no .iss, no ISCC, a vardefm.exe of
//                another version, one that names vcruntime140 (not a static CRT), a cached Node zip
//                that is not the pinned one, a commit without installer\THIRD-PARTY-NOTICES.txt (the
//                template comes from the commit); (0.1.9) a release while the fork has no tag
//                v<modem version>, and one whose tag is not the pinned commit (a scratch clone).
// build-tag      a release build: a scratch clone of HEAD gets the tag v<version> and builds itself:
//                refused without docs\HOW-TO-START-UP.md, without docs\QUICK-START.md, and with either
//                not ASCII (5 release builds: each refused one still runs the steps before the docs,
//                nodejs.org's SHASUMS256.txt included, so it needs internet and takes minutes);
//                with both Ortoo-<version>-Setup.exe, README.txt, QUICK-START.txt,
//                no /DOrtooTest (the release .iss errors on it). SKIPPED unless the fork's worktree is
//                at its tag and clean (a release build refuses otherwise).
//
// iss-text       the .iss's texts the silent installs never show (runs without ISCC too): the uninstaller's
//                delete-the-data-folder question deletes "backups and debug logs" and says received files and
//                chat logs are kept either way; the finish page has one "Start Ortoo now", ticked whenever the
//                data folder has a station.json (an update, or a first install whose data folder an uninstall
//                kept; a migration writes none: Station Setup imports the bundle's values).
//                Without ISCC every other scenario is SKIPPED and the run exits 1: the installer is not tested.
//
// The installer itself (release step 2c stage 3), test builds only: AppId {8B79FD9B-...}, "Ortoo Test"
// in Apps & Features, the Start menu group "Ortoo Test", the desktop shortcuts "Start Ortoo Test" and
// "Stop Ortoo Test";
// /DIR, /DATADIR and /BUNDLE under <workdir>\inst. A real Ortoo (%LOCALAPPDATA%\Ortoo,
// %LOCALAPPDATA%\Programs\Ortoo, C:\OrtooBundle, the "Ortoo" Start menu group, the real AppId's entry)
// is compared before and after every scenario and never touched. The test install is removed at the
// end, also after a failure or Ctrl+C, and one left by an earlier run is removed first (its uninstaller
// only if it is under the temp folder). The modem runs only on VB-Cable with the fake rigctld.
// install-refused test build a, a first install whose -Migrate fails before its own checks (the test-only fault
//                ORTOO_INSTALL_FAULT=load: exit 1, as a load or parse error gives): Setup exit 7, "Refused: Your data
//                could not be copied ...", nothing installed or migrated, the bundle unchanged.
// install        test build a (-TestLabel a): the files = the payload; the shortcuts (powershell.exe
//                -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden, minimized, setting ORTOO_SETTINGS to the test's data folder,
//                ortoo.ico; the data folder through explorer.exe; "Ortoo Full Guide" -> README.txt and
//                "Ortoo Quick Start" -> QUICK-START.txt, no "Ortoo README"; the .iss's finish-page
//                "Read the Quick Start", ticked, first install only); the HKCU uninstall entry, with the data
//                folder for the uninstaller; the migration from a fake bundle (MIGRATED.txt); -Check and
//                -Migrate in the Setup log, no path with a trailing backslash.
// run-installed  the installed Start (its own node.exe and vardefm.exe) answers /api/state; the installed
//                Stop: exit 0, both by Ctrl+C, T 0 last. SKIPPED without VB-Cable.
// update         test build b while the station runs: the OLD Stop stops it (Ctrl+C, T 0, nothing
//                killed); backups\app-<a> and data-<time>-before-<b>; settings kept; a file not in b gone
//                ([InstallDelete]); the old "Ortoo README" shortcut gone ([InstallDelete]); a program that only has a file of {app} open is not closed and the
//                file is replaced (CloseApplications=no: the installer never closes a program).
// update-swap-stuck  (orange3 review 1) the swap fails and one undo move fails too (ORTOO_INSTALL_FAULT=undo-stuck:
//                exit 3): the message says not all was put back; the half-swapped install is NOT started
//                again; build b's -Clean then puts {app} back exactly.
// update-swap-nofile  (orange4 c) -Swap fails before any file is moved (ORTOO_INSTALL_FAULT=swap-nofile):
//                Setup's message is -Swap's own line ("back as it was" once), no "Close what holds it",
//                ends "Run Setup again."; exit 5; {app} as before; the stopped station started again.
// update-swap-nofile-stuck  (small item 1) -Swap fails after one old file moved, not on a move, and that
//                move's undo fails (ORTOO_INSTALL_FAULT=nofile-stuck: exit 3, no file named): the message says
//                "Run Setup again." once, and that not every old file could be put back; not started again;
//                build b's -Clean puts {app} back exactly.
// update-backup-refused  (orange3 C+D) a file of {app} held with no sharing: -Backup fails, Setup exits 7
//                with the reason said once ("did not go on" once), no backup left, {app} unchanged; the
//                station Setup stopped is started again ("Ortoo was started again.").
// update-swap-interactive  (orange3 G/E/F) the swap failing, interactive, driven through UI Automation
//                (tools\uia-drive.ps1, PowerShell 7; SKIPPED without pwsh.exe): Setup's own "Ortoo was not
//                updated: the file ... Close what holds it, then run Setup again." box, then Setup ends with
//                Inno's rollback: no Try again / Skip box, no finish page; {app} as before. Opens Setup's
//                windows on the desktop for about half a minute (no console).
// update-refused a "modem" in run.json the Ctrl+C can't reach (no console): the installed Stop exits 2,
//                Setup exits 7 with "Refused: Ortoo could not be stopped" and Stop's report; {app}
//                unchanged, no backup, the modem left running.
// update-refused-restart  (orange4 b) the station runs; run.json's modem replaced by a
//                stand-in the Ctrl+C cannot reach: Setup exit 7. The modem left: Ortoo itself started again,
//                "Ortoo itself was started again; the modem was still running." (or "could not be ...").
//                (Ortoo itself left: Stop ends it by force, so only iss-text has that text.) SKIPPED without
//                VB-Cable.
// update-check-refused  the fake bundle's node.exe runs (Stop only reports a bundle: exit 0): -Check exit 2,
//                Setup exit 7 ("Ortoo is still running"), {app} unchanged, no backup, it is left running.
// update-forced  a "modem" in run.json in a console of its own that ignores Ctrl+C: Stop ends it by force after
//                5 s (exit 1), Setup goes on ("Continue?" defaults to Yes when silent), the PTT warning logged.
// update-e2e     (update stage 3) Help > Check for updates..., Install, end to end, the real launcher and
//                Setup: build a installed again and running, acting as 0.1.1 (ORTOO_UPDATE_AS
//                a=0.1.1,b=0.1.2; ORTOO_UPDATE_REAL_SETUP=1, test builds only); the fake GitHub
//                (127.0.0.1:3561) serves build b's Setup.exe as release 0.1.2 with its real SHA-256;
//                POST /api/update/check and /install as the page sends them: b installed (version.txt,
//                the uninstall entry), b's Ortoo answering (started by the launcher), "Updated to Ortoo
//                0.1.2." in its messages, backups\app-<a> and data-<time>-before-<b>, the Setup.exe and
//                setup-0.1.2.log in <data>\updates (/DATADIR: this data folder), exactly one Ortoo.
//                Start's console windows open minimized, as in run-installed.
// update-e2e-held  the same from b to "0.1.3" (b's Setup.exe again) with {app}\bin\ortoo-start.ps1 held
//                open (the swap fails): Setup undoes it and starts the old Ortoo again; that Ortoo
//                waits for result.json (pending.json) and says "The update to 0.1.3 did not finish.
//                Ortoo 0.1.2 is as it was. Setup's log: ..."; the launcher starts no second one;
//                {app} as before.
// update-hand    the by-hand check's helpers: build a installed over b (as over new13 on the Go Box);
//                tools\update\serve-fake.js serves build b as 0.1.2 on 127.0.0.1:3561 and prints each
//                request; tools\update\hand-start.ps1 -NoBrowser -Api ... (the test install found through
//                its uninstall entry) starts it; Install: b installed and started, "Updated to Ortoo
//                0.1.2.", one Ortoo.
// desktop-tasks  build b again with /MERGETASKS="!desktopicon": both desktop shortcuts ("Start Ortoo Test",
//                "Stop Ortoo Test") gone, the Start menu group kept; again with "desktopicon": both back, each
//                with its script (the update keeps them in step with the box); the .iss's one checkbox
//                "Desktop shortcuts to start and stop Ortoo".
// update-killed-restart  (small item 6) the test station stopped first, then only a "modem" in run.json that
//                ignores Ctrl+C: Stop's only line is "...: killed" (exit 1); the copy fault stops the update;
//                Setup starts the old Ortoo again (StopStoppedSomething counts ": killed"), and it answers.
// uninstall-refused  Stop exit 2 (a "modem" the Ctrl+C can't reach): the uninstall is cancelled; {app}, the
//                entry and the group kept, the "modem" left running.
// uninstall      unins000.exe /VERYSILENT while the test station runs (VB-Cable; else idle): Stop first, both
//                by Ctrl+C, T 0 last; {app}, shortcuts, entry gone; the data folder (backups too), Received and
//                the bundle kept.
// uninstall-forced  build b installed again, then uninstalled with a "modem" that ignores Ctrl+C: Stop exit 1,
//                the uninstall goes on, "Stop Ortoo had to end something by force" and the PTT warning logged
//                (a box when not silent).
// unreadable-run  (0.1.9 part 3, item 3) build b installed again; run.json not readable: Stop exits 1 with
//                nothing ended by force. The update's "Continue with the update?" box and the uninstall's
//                "goes on" box (and its log line) say "Stop Ortoo could not tell whether the modem still
//                runs:", not "Stop Ortoo had to end something by force:".
// uninstall-fresh-delete  (orange3 K) build b installed fresh with a new data folder and no bundle, never
//                started; the uninstaller run interactively through UI Automation (PowerShell 7), "Also
//                delete ...?" answered Yes: the data folder (only Setup's marker and the uninstall's stop.log
//                in it) is deleted; no "does not look like an Ortoo data folder" box.
// uninstall-app-held  (orange3 I) build b installed again; a program whose current folder is {app} while it
//                is uninstalled: {app} is left empty; the uninstaller retries, then logs and says (a box when
//                not silent) "<app> could not be removed: a program still uses it ..."; removable afterwards.

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const net = require('net');
const http = require('http');
const { spawn, spawnSync } = require('child_process');
const { fakeGitHub, release } = require('./update/fake-github');

const REPO = path.join(__dirname, '..');
const ISS = path.join(REPO, 'installer', 'ortoo.iss'); // the build compiles the worktree's .iss
const BUILD_PS1 = path.join(REPO, 'installer', 'build-installer.ps1');
const ISCC = process.env.ORTOO_ISCC || path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Inno Setup 6', 'ISCC.exe');
const FORK = path.join(REPO, '..', 'vardeFM');
const FORK_VARDEFM = path.join(FORK, 'target', 'dist', 'vardefm.exe');
const CACHE = path.join(REPO, 'installer', 'payload', 'cache');
const NODE_VERSION = '24.23.0';
const NODE_ZIP = `node-v${NODE_VERSION}-win-x64.zip`;
const NODE_ZIP_SHA256 = '7f8cb5585b380e593928948c25f94dedea987f5f5a8d51fbbf3b2a1511cc8772';
const VARDEFM_VERSION = '0.3.2-ortoo.7';
// (0.1.9) The fork's commit for that version, pinned in build-installer.ps1 ($VardefmCommit): until the
// tag v<version> exists, a -Test build takes the licences from it (a release refuses without the tag).
const VARDEFM_COMMIT = 'ee699fe33a2410aed3022cd97843c9885720694b';
const FORK_TAG = `v${VARDEFM_VERSION}`;
// The modem every build is given (-Vardefm): ORTOO_VARDEFM, else the fork's target\dist one.
const MODEM_EXE = process.env.ORTOO_VARDEFM || FORK_VARDEFM;
// app\: these files, and HEAD's forms\ whole (forms ship 3: the LAXNORTHEAST forms ship).
// (p018 round 3) public/form-fill.js: added to a blank form (GET /forms/new/<file>).
const APP_ALLOWLIST = ['LICENSE', 'console-writer.js', 'deliveries.js', 'form-loader.js',
  'package.json', 'public/app.js', 'public/form-fill.js', 'public/index.html', 'public/snr-band.js', 'public/style.css', 'relay-store.js', 'server.js', 'settings.default.json'];
const HIS_FORMS_REPO = 'https://github.com/K6OLI/LAXNORTHEAST-FORMS';

const args = process.argv.slice(2);
const onlyAt = args.indexOf('--only');
const only = onlyAt >= 0 ? args.splice(onlyAt, 2)[1].split(',') : null;
const workdir = args[0] || fs.mkdtempSync(path.join(os.tmpdir(), 'ortoo-installer-test-'));
const t0 = Date.now();
const out = (...p) => console.log(`[${String(((Date.now() - t0) / 1000).toFixed(1)).padStart(5)} s]`, ...p);

const results = [];
let checks;
const check = (ok, what) => { checks.push(!!ok); out(`   ${ok ? 'ok  ' : 'FAIL'} ${what}`); };
class Skip extends Error {}
async function scenario(name, title, fn) {
  if (only && !only.includes(name)) return;
  out(`--- ${name}: ${title}`);
  checks = [];
  let skipped = null;
  try { await fn(); } catch (err) { if (err instanceof Skip) { skipped = err.message; out(`   SKIP ${skipped}`); } else check(false, `error: ${err.stack || err.message}`); }
  while (cleanups.length) { try { await cleanups.pop()(); } catch { /* best effort */ } }
  results.push({ name, title, skipped, ok: !skipped && checks.length > 0 && checks.every(Boolean) });
}

const readText = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return null; } };
const sha256 = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const noCr = (s) => (s == null ? s : s.replace(/\r/g, ''));
const git = (...a) => spawnSync('git', a, { cwd: REPO, encoding: 'utf8' });
const gitFork = (...a) => spawnSync('git', ['--no-optional-locks', '-C', FORK, ...a], { encoding: 'utf8' });
const isAscii = (buf) => buf.every((b) => b < 0x80);

// Every file under dir, as forward-slash paths relative to it.
function listFiles(dir, rel = '') {
  let r = [];
  let ents = [];
  try { ents = fs.readdirSync(path.join(dir, rel), { withFileTypes: true }); } catch { return r; }
  for (const e of ents) {
    const p = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) r = r.concat(listFiles(dir, p)); else r.push(p);
  }
  return r.sort();
}

// The build, as a person runs it: Windows PowerShell 5.1, -File. PSModulePath is not passed on, so a
// PowerShell 7 parent's module path can't break 5.1's cmdlets (Get-FileHash, stage 1).
function runBuild(buildArgs, timeoutMs = 900000, script = BUILD_PS1, extraEnv = {}) {
  if (!buildArgs.includes('-Vardefm')) buildArgs = [...buildArgs, '-Vardefm', MODEM_EXE];
  const env = { ...process.env, ...extraEnv };
  delete env.PSModulePath;
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, ...buildArgs],
    { encoding: 'utf8', env, timeout: timeoutMs, windowsHide: true });
  const text = `${r.stdout || ''}${r.stderr || ''}`;
  return { code: r.status, text };
}
const say = (text) => { for (const l of text.split(/\r?\n/).filter(Boolean).slice(-12)) out(`     | ${l}`); };

// A minimal .iss (never run): fails to compile unless the build passes the payload and the defines.
function minimalIss(dir, testBuild = true) {
  const f = path.join(dir, testBuild ? 'minimal.iss' : 'minimal-release.iss');
  fs.writeFileSync(f, [
    "; installer-test's minimal script: only proves that build-installer.ps1 hands ISCC the payload and",
    '; the defines. The real installer\\ortoo.iss is stage 3. Never run.',
    '#ifndef AppVersion', '  #error AppVersion not passed', '#endif',
    '#ifndef PayloadDir', '  #error PayloadDir not passed', '#endif',
    ...(testBuild ? ['#ifndef OrtooTest', '  #error OrtooTest not passed (a -Test build)', '#endif'] : ['#ifdef OrtooTest', '  #error OrtooTest passed to a release build', '#endif']),
    `#if NodeVersion != "${NODE_VERSION}"`, '  #error NodeVersion', '#endif',
    `#if VardefmVersion != "${VARDEFM_VERSION}"`, '  #error VardefmVersion', '#endif',
    '[Setup]',
    'AppId=OrtooInstallerTestBuildOnly',
    'AppName=Ortoo Build Test',
    'AppVersion={#AppVersion}',
    'DefaultDirName={localappdata}\\OrtooBuildTestNeverInstalled',
    'PrivilegesRequired=lowest',
    'DisableDirPage=yes',
    'DisableProgramGroupPage=yes',
    'Uninstallable=no',
    'Compression=lzma2/fast',
    'SolidCompression=yes',
    '[Files]',
    'Source: "{#PayloadDir}\\*"; DestDir: "{app}"; Flags: recursesubdirs ignoreversion',
    '',
  ].join('\r\n'));
  return f;
}

// node.exe's SHA256 inside the cached zip (the zip's own SHA256 is checked against the pin first).
function zipEntrySha256(zip, entry) {
  const ps = `$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.IO.Compression.FileSystem; $z=[IO.Compression.ZipFile]::OpenRead($env:OT_ZIP); try { $e=$z.GetEntry($env:OT_ENTRY); $s=$e.Open(); try { $h=[Security.Cryptography.SHA256]::Create().ComputeHash($s) } finally { $s.Dispose() }; -join ($h | ForEach-Object { $_.ToString('x2') }) } finally { $z.Dispose() }`;
  const env = { ...process.env, OT_ZIP: zip, OT_ENTRY: entry };
  delete env.PSModulePath;
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { encoding: 'utf8', env, windowsHide: true });
  return (r.stdout || '').trim();
}

function forkState() {
  const st = gitFork('status', '--porcelain', '--ignored');
  let dist = [];
  try { dist = fs.readdirSync(path.dirname(FORK_VARDEFM)).map((n) => { const s = fs.statSync(path.join(path.dirname(FORK_VARDEFM), n)); return `${n} ${s.size} ${s.mtimeMs}`; }).sort(); } catch { /* none */ }
  // target\ one level deep: a folder's mtime changes when an entry is added to it (cargo writing into
  // target\debug or target\release, for example). git status shows an ignored target\ only as "!! target/".
  let tgt = [];
  const T = path.join(FORK, 'target');
  try { tgt = fs.readdirSync(T).map((n) => `${n} ${fs.statSync(path.join(T, n)).mtimeMs}`).sort(); tgt.push(`. ${fs.statSync(T).mtimeMs}`); } catch { /* none */ }
  return `${st.stdout}\n${dist.join('\n')}\n${tgt.join('\n')}`;
}

// (0.1.9) The fork's tag for the modem's version (its commit), or '' while there is none; the commit the
// build takes the licences from (the tag's, else the pinned one), and how build.log names it.
const forkTagCommit = () => (gitFork('rev-parse', '--verify', '--quiet', `refs/tags/${FORK_TAG}^{commit}`).stdout || '').trim();
const forkRef = () => forkTagCommit() || VARDEFM_COMMIT;
const forkName = () => (forkTagCommit() ? FORK_TAG : `the pinned commit ${VARDEFM_COMMIT}`);
const reEsc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// The fork's worktree at the commit the build takes (the tag's, else the pinned one), nothing changed.
function forkAtRef() {
  const head = gitFork('rev-parse', 'HEAD').stdout.trim();
  return !!head && head === forkRef() && gitFork('status', '--porcelain').stdout.trim() === '';
}
// The fork's worktree as a release build wants it: HEAD at the modem's tag, nothing changed.
function forkAtTag() {
  const head = gitFork('rev-parse', 'HEAD').stdout.trim();
  const tag = gitFork('rev-parse', `v${VARDEFM_VERSION}^{commit}`).stdout.trim();
  return !!head && head === tag && gitFork('status', '--porcelain').stdout.trim() === '';
}

async function run() {
  await scenario('build', 'build-installer.ps1 -Test on HEAD: Setup.exe + .sha256; the payload (pinned Node, the fork\'s vardefm with its licences, the app\\ allowlist with the LAXNORTHEAST forms, bin\\ ASCII); version.txt, notices, build.log; nothing written to the repo or the fork', async () => {
    const wd = path.join(workdir, 'build');
    fs.mkdirSync(wd, { recursive: true });
    const head = git('rev-parse', 'HEAD').stdout.trim();
    const short = git('rev-parse', '--short=12', 'HEAD').stdout.trim();
    const pkgVersion = JSON.parse(git('show', 'HEAD:package.json').stdout).version;
    const ver = `${pkgVersion}-dev+${short}`;
    const repoBefore = git('status', '--porcelain', '--untracked-files=all').stdout;
    const forkBefore = forkState();

    const r = runBuild(['-Test', '-WorkDir', wd]);   // the real installer\ortoo.iss
    say(r.text);
    check(r.code === 0, `exit 0 (${r.code})`);
    // (fix2) ISCC compiles the -Test script without hints or warnings (it said: unused 'Result', line 669)
    const hints = r.text.split(/\r?\n/).filter((l) => /\[Hint\]|Warning: Line \d+/.test(l));
    check(hints.length === 0, `ISCC: no hints or warnings (${JSON.stringify(hints)})`);

    const outDir = path.join(wd, 'output');
    const setup = path.join(outDir, `Ortoo-${ver}-Setup.exe`);
    const outFiles = fs.existsSync(outDir) ? fs.readdirSync(outDir).sort() : [];
    check(JSON.stringify(outFiles) === JSON.stringify([`Ortoo-${ver}-Setup.exe`, `Ortoo-${ver}-Setup.exe.sha256`, 'build.log'].sort()), `output: Setup.exe, .sha256, build.log only (${JSON.stringify(outFiles)})`);
    const setupOk = fs.existsSync(setup) && fs.statSync(setup).size > 20 * 1024 * 1024 && fs.readFileSync(setup).subarray(0, 2).toString() === 'MZ';
    check(setupOk, 'Setup.exe: an exe over 20 MB');
    const shaLine = noCr(readText(`${setup}.sha256`) || '');
    check(setupOk && shaLine === `${sha256(setup)}  Ortoo-${ver}-Setup.exe\n`, `.sha256 = "<sha256>  <name>" and right (${JSON.stringify(shaLine)})`);

    const pay = path.join(wd, 'payload', 'files');
    const files = listFiles(pay);
    const top = fs.existsSync(pay) ? fs.readdirSync(pay).sort() : [];
    const docAtHead = git('cat-file', '-e', 'HEAD:docs/HOW-TO-START-UP.md').status === 0;
    const qsAtHead = git('cat-file', '-e', 'HEAD:docs/QUICK-START.md').status === 0;
    const wantTop = ['LICENSE', 'THIRD-PARTY-NOTICES.txt', 'app', 'bin', 'modem', 'node', 'ortoo.ico', 'version.txt'].concat(docAtHead ? ['README.txt'] : [], qsAtHead ? ['QUICK-START.txt'] : []).sort();
    check(JSON.stringify(top) === JSON.stringify(wantTop), `payload top level (${JSON.stringify(top)})`);
    const bLog = noCr(readText(path.join(outDir, 'build.log')) || '');
    if (qsAtHead) {
      check(noCr(readText(path.join(pay, 'QUICK-START.txt')) || '') === noCr(git('show', 'HEAD:docs/QUICK-START.md').stdout), 'QUICK-START.txt = HEAD\'s docs\\QUICK-START.md');
    } else {
      check(/WARNING: no docs\\QUICK-START\.md at this commit/.test(bLog), 'build.log: WARNING, no docs\\QUICK-START.md at this commit (a test build goes on)');
    }
    const leftOver = fs.existsSync(path.join(wd, 'payload')) ? fs.readdirSync(path.join(wd, 'payload')) : [];
    check(JSON.stringify(leftOver) === '["files"]', `nothing else left in the payload folder: no sources, no fork export (${JSON.stringify(leftOver)})`);

    // (fix2) a new install starts empty: no Deliveries, settings, station, heard or log files of a test run in
    // the payload, and settings.default.json names no calls (Recent, Ortoo peers, Broadcast Vias)
    const stray = files.filter((f) => /(^|\/)(deliveries-[^/]*\.json|settings\.json|station\.json|run\.json|port\.txt|relay[^/]*\.json)$|\.log$/i.test(f));
    check(stray.length === 0, `no data of a test run in the payload (${JSON.stringify(stray)})`);
    let defs = {}; try { defs = JSON.parse(fs.readFileSync(path.join(pay, 'app', 'settings.default.json'), 'utf8')); } catch { /* checked below */ }
    check(defs.callsign === 'N0CALL' && !['recentPaths', 'recentSendTo', 'ortooPeers', 'broadcastVias'].some((k) => Array.isArray(defs[k]) && defs[k].length), `settings.default.json: N0CALL, no saved calls (${JSON.stringify({ callsign: defs.callsign, recentPaths: defs.recentPaths, recentSendTo: defs.recentSendTo })})`);

    // node\
    const nodeFiles = files.filter((f) => f.startsWith('node/'));
    check(JSON.stringify(nodeFiles) === '["node/LICENSE","node/node.exe"]', `node\\ = node.exe + LICENSE (${JSON.stringify(nodeFiles)})`);
    const cachedZip = path.join(CACHE, NODE_ZIP);
    check(fs.existsSync(cachedZip) && sha256(cachedZip) === NODE_ZIP_SHA256, `the cached ${NODE_ZIP} is the pinned one`);
    const nodeExe = path.join(pay, 'node', 'node.exe');
    const want = fs.existsSync(cachedZip) ? zipEntrySha256(cachedZip, `node-v${NODE_VERSION}-win-x64/node.exe`) : 'none';
    check(fs.existsSync(nodeExe) && sha256(nodeExe) === want, `node.exe = the zip's (${want.slice(0, 12)}...)`);
    const nv = fs.existsSync(nodeExe) ? spawnSync(nodeExe, ['--version'], { encoding: 'utf8' }).stdout.trim() : '';
    check(nv === `v${NODE_VERSION}`, `node --version = v${NODE_VERSION} (${nv})`);

    // modem\
    const modemFiles = files.filter((f) => f.startsWith('modem/'));
    check(JSON.stringify(modemFiles) === JSON.stringify(['modem/LICENSE-APACHE', 'modem/LICENSE-MIT', 'modem/THIRD-PARTY-LICENSES.html', 'modem/vardefm.exe']), `modem\\ (${JSON.stringify(modemFiles)})`);
    const vexe = path.join(pay, 'modem', 'vardefm.exe');
    check(fs.existsSync(vexe) && sha256(vexe) === sha256(MODEM_EXE), `vardefm.exe = the one given (${MODEM_EXE})`);
    const vv = fs.existsSync(vexe) ? (spawnSync(vexe, ['--version'], { encoding: 'utf8' }).stdout || '').trim() : '';
    check(vv === `vardefm ${VARDEFM_VERSION}`, `vardefm --version (${vv})`);
    const forkTag = FORK_TAG;
    const hasTag = !!forkTagCommit();
    for (const lic of ['LICENSE-MIT', 'LICENSE-APACHE']) {
      check(noCr(readText(path.join(pay, 'modem', lic))) === noCr(gitFork('show', `${forkRef()}:${lic}`).stdout), `modem\\${lic} = the fork's at ${forkName()}`);
    }
    const tpl = readText(path.join(pay, 'modem', 'THIRD-PARTY-LICENSES.html')) || '';
    check(/Third-party licenses/.test(tpl) && /Apache License/.test(tpl) && (tpl.match(/<li/g) || []).length >= 5, `THIRD-PARTY-LICENSES.html from cargo-about (${tpl.length} chars)`);

    // app\: the allowlist and HEAD's forms\ whole, each file HEAD's (line ends aside). (forms ship 3)
    const headFormsFiles = git('ls-tree', '--name-only', 'HEAD', 'forms/').stdout.split('\n').filter(Boolean);
    const appWant = [...APP_ALLOWLIST, ...headFormsFiles].sort();
    const appFiles = files.filter((f) => f.startsWith('app/')).map((f) => f.slice(4));
    check(JSON.stringify(appFiles) === JSON.stringify(appWant), `app\\ = the allowlist and HEAD's forms\\ (${JSON.stringify(appFiles)})`);
    const differ = appWant.filter((f) => noCr(readText(path.join(pay, 'app', f)) || '') !== noCr(git('show', `HEAD:${f}`).stdout));
    check(differ.length === 0, `app\\ files = HEAD's, forms.json not stripped (${JSON.stringify(differ)})`);
    const headForms = JSON.parse(git('show', 'HEAD:forms/forms.json').stdout).forms;
    const lax = headForms.map((e) => `app/forms/${e.file}`);
    check(lax.length >= 6 && lax.every((f) => files.includes(f)) && ['app/forms/LICENSE-LAXNORTHEAST.txt', 'app/forms/LAXNORTHEAST-SOURCE.txt'].every((f) => files.includes(f)),
      `the LAXNORTHEAST forms ship: every forms.json file (${lax.length}), LICENSE-LAXNORTHEAST.txt, LAXNORTHEAST-SOURCE.txt`);
    check(!/Stripped:/.test(bLog) && !/LAXNORTHEAST forms must not ship/.test(bLog), 'build.log: nothing stripped');
    // (0.1.10 B) the built-in set's number comes from app\forms\approved.json
    check(files.includes('app/forms/approved.json'), 'app\\forms\\approved.json ships (the built-in forms\' set)');

    // bin\: HEAD's bin\, ASCII
    const binHead = git('ls-tree', '--name-only', 'HEAD', 'bin/').stdout.split('\n').filter(Boolean).sort();
    const binFiles = files.filter((f) => f.startsWith('bin/'));
    check(JSON.stringify(binFiles) === JSON.stringify(binHead), `bin\\ = HEAD's (${binFiles.length} files)`);
    check(binFiles.every((f) => isAscii(fs.readFileSync(path.join(pay, f))) && noCr(readText(path.join(pay, f))) === noCr(git('show', `HEAD:${f}`).stdout)), 'bin\\ files ASCII and HEAD\'s');

    // the root files
    check(fs.existsSync(path.join(pay, 'ortoo.ico')) && fs.readFileSync(path.join(pay, 'ortoo.ico')).equals(fs.readFileSync(path.join(REPO, 'assets', 'icon.ico'))), 'ortoo.ico = assets\\icon.ico');
    check(noCr(readText(path.join(pay, 'LICENSE'))) === noCr(git('show', 'HEAD:LICENSE').stdout), 'LICENSE = HEAD\'s');
    const vt = noCr(readText(path.join(pay, 'version.txt')) || '');
    const vre = new RegExp(`^Ortoo ${ver.replace(/[.+]/g, '\\$&')} \\(${head}\\), VardeFM ${VARDEFM_VERSION.replace(/\./g, '\\.')}, Node ${NODE_VERSION.replace(/\./g, '\\.')}, built \\d{4}-\\d\\d-\\d\\dT\\d\\d:\\d\\d:\\d\\dZ\\n$`);
    check(vre.test(vt), `version.txt (${JSON.stringify(vt)})`);
    const notices = readText(path.join(pay, 'THIRD-PARTY-NOTICES.txt')) || '';
    check(notices && isAscii(Buffer.from(notices, 'utf8')) && !/\{\{|\}\}/.test(notices) &&
      notices.includes(`Node.js ${NODE_VERSION}`) && notices.includes(`VardeFM ${VARDEFM_VERSION}`) && notices.includes(hasTag ? `tag ${forkTag} (commit ${forkRef()})` : `tag ${forkTag} (not tagged yet) (commit ${VARDEFM_COMMIT})`) &&
      notices.includes(head) && notices.includes('GPL-3.0-or-later') && notices.includes('MIT OR Apache-2.0') && notices.includes('THIRD-PARTY-LICENSES.html') && notices.includes('Rust standard library'),
    'THIRD-PARTY-NOTICES.txt: filled in, ASCII, the three parts with versions and sources');
    // (forms ship 3) The forms' entry: by Oliver K6OLI, MIT, his repo, the pinned commit.
    const pinCommit = (/^commit\s+([0-9a-f]{40})/m.exec(git('show', 'HEAD:forms/LAXNORTHEAST-SOURCE.txt').stdout) || [])[1];
    check(pinCommit && /LAXNORTHEAST forms/.test(notices) && notices.includes('By Oliver K6OLI') && notices.includes('License: MIT')
      && notices.includes('app\\forms\\LICENSE-LAXNORTHEAST.txt') && notices.includes(HIS_FORMS_REPO) && notices.includes(pinCommit.slice(0, 7)),
    `THIRD-PARTY-NOTICES.txt: the LAXNORTHEAST forms, by Oliver K6OLI, License: MIT, app\\forms\\LICENSE-LAXNORTHEAST.txt, ${HIS_FORMS_REPO}, commit ${pinCommit ? pinCommit.slice(0, 7) : '?'} (the pin file's)`);

    // build.log: the inputs, and every payload file with its SHA256
    const log = noCr(readText(path.join(outDir, 'build.log')) || '');
    const listed = new Map();
    for (const m of log.matchAll(/^([0-9a-f]{64}) {2}(.+)$/gm)) listed.set(m[2].trim(), m[1]);
    const unlisted = files.filter((f) => listed.get(`payload/${f}`) !== sha256(path.join(pay, f)));
    check(files.length > 0 && unlisted.length === 0, `build.log: every payload file with its SHA256 (missing or wrong: ${JSON.stringify(unlisted.slice(0, 5))})`);
    check(log.includes(`/DAppVersionNumeric=${pkgVersion} `), `build.log: ISCC gets /DAppVersionNumeric=${pkgVersion} (VersionInfoVersion must be numeric)`);
    check(log.includes(head) && log.includes(`${NODE_ZIP_SHA256}  ${NODE_ZIP}`) && log.toLowerCase().includes(`${sha256(MODEM_EXE)}  ${MODEM_EXE}`.toLowerCase()) &&
      /^ISCC version: Inno Setup \d+\.\d+\.\d+$/m.test(log) && /cargo-about 0\.\d+\.\d+/.test(log) && log.includes(forkRef()),
    'build.log: the commit, the Node zip, vardefm.exe, the fork commit taken, the ISCC and cargo-about versions');
    // (0.1.9) No tag v<version> in the fork yet: the pinned commit, said so.
    check(hasTag ? log.includes(`tag ${forkTag} = ${forkRef()}`) : new RegExp(`^VardeFM fork: .*, no tag ${reEsc(forkTag)} yet: the pinned commit ${VARDEFM_COMMIT} \\(a test build; a release needs the tag\\)$`, 'm').test(log),
      `build.log: ${hasTag ? `the fork's tag ${forkTag}` : `no tag ${forkTag} yet: the pinned commit ${VARDEFM_COMMIT.slice(0, 7)}`}`);

    const atRef = forkAtRef();
    check(atRef ? new RegExp(`^VardeFM fork worktree: at ${reEsc(forkName())}, clean$`, 'm').test(log) : new RegExp(`^WARNING: the VardeFM fork's worktree is not at ${reEsc(forkName())} or not clean`, 'm').test(log),
      `build.log: the fork's worktree ${atRef ? `at ${forkName()} and clean` : `NOT at ${forkName()}: a warning (a release build refuses)`}`);

    // nothing written where it must not be
    check(git('status', '--porcelain', '--untracked-files=all').stdout === repoBefore, "the repo's git status unchanged");
    check(forkState() === forkBefore, "the fork's git status and target\\dist unchanged");
    check(['installer/payload/cache/x.zip', 'installer/payload/files/x', 'installer/output/x.exe'].every((p) => git('check-ignore', '-q', '--no-index', p).status === 0), 'installer\\payload (and its cache) and installer\\output are git-ignored');
  });

  await scenario('build-crlf', 'the text files a user may open in Notepad ship pure CRLF whatever git\'s core.autocrlf says: a -Test build with core.autocrlf=false (git archive gives LF) still has QUICK-START.txt, README.txt, app\\forms\\LICENSE-LAXNORTHEAST.txt and LAXNORTHEAST-SOURCE.txt, LICENSE (both copies), THIRD-PARTY-NOTICES.txt, modem\\LICENSE-MIT / -APACHE, node\\LICENSE and version.txt pure CRLF, their text otherwise the same', async () => {
    const wd = path.join(workdir, 'build-crlf');
    fs.mkdirSync(wd, { recursive: true });
    // git 2.31+: GIT_CONFIG_COUNT/KEY_n/VALUE_n act as "git -c" for every git the build runs.
    const lfEnv = { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'core.autocrlf', GIT_CONFIG_VALUE_0: 'false' };
    const seen = (spawnSync('git', ['config', 'core.autocrlf'], { cwd: REPO, encoding: 'utf8', env: { ...process.env, ...lfEnv } }).stdout || '').trim();
    check(seen === 'false', `git sees core.autocrlf=false for the build (${JSON.stringify(seen)})`);
    const r = runBuild(['-Test', '-WorkDir', wd], 900000, BUILD_PS1, lfEnv);
    say(r.text);
    check(r.code === 0, `exit 0 (${r.code})`);
    const pay = path.join(wd, 'payload', 'files');
    const forkTag = forkRef(); // (0.1.9) the tag's commit, else the pinned one
    // Each file and its source text (null: checked otherwise below).
    const want = [
      ['LICENSE', git('show', 'HEAD:LICENSE').stdout],
      ['app/LICENSE', git('show', 'HEAD:LICENSE').stdout],
      ['THIRD-PARTY-NOTICES.txt', null],
      ['modem/LICENSE-MIT', gitFork('show', `${forkTag}:LICENSE-MIT`).stdout],
      ['modem/LICENSE-APACHE', gitFork('show', `${forkTag}:LICENSE-APACHE`).stdout],
      ['node/LICENSE', null],
      ['version.txt', null],
      // (review, forms ship) THIRD-PARTY-NOTICES points to the forms' licence: it and the pin file open in Notepad too.
      ['app/forms/LICENSE-LAXNORTHEAST.txt', git('show', 'HEAD:forms/LICENSE-LAXNORTHEAST.txt').stdout],
      ['app/forms/LAXNORTHEAST-SOURCE.txt', git('show', 'HEAD:forms/LAXNORTHEAST-SOURCE.txt').stdout],
    ];
    if (git('cat-file', '-e', 'HEAD:docs/QUICK-START.md').status === 0) want.push(['QUICK-START.txt', git('show', 'HEAD:docs/QUICK-START.md').stdout]);
    if (git('cat-file', '-e', 'HEAD:docs/HOW-TO-START-UP.md').status === 0) want.push(['README.txt', git('show', 'HEAD:docs/HOW-TO-START-UP.md').stdout]);
    for (const [f, srcText] of want) {
      const p = path.join(pay, f);
      if (!fs.existsSync(p)) { check(false, `${f}: missing`); continue; }
      const b = fs.readFileSync(p);
      let crlf = 0; let bareLf = 0; let bareCr = 0;
      for (let i = 0; i < b.length; i++) {
        if (b[i] === 13) { if (b[i + 1] === 10) { crlf++; i++; } else bareCr++; } else if (b[i] === 10) bareLf++;
      }
      check(crlf > 0 && bareLf === 0 && bareCr === 0, `${f}: pure CRLF (CRLF ${crlf}, bare LF ${bareLf}, bare CR ${bareCr})`);
      if (srcText != null) check(noCr(b.toString('utf8')) === noCr(srcText), `${f}: otherwise its source's text`);
    }
    // node\LICENSE is CRLF in the zip already: its bytes are the zip's, unchanged.
    const cachedZip = path.join(CACHE, NODE_ZIP);
    const nl = path.join(pay, 'node', 'LICENSE');
    const zipLic = fs.existsSync(cachedZip) ? zipEntrySha256(cachedZip, `node-v${NODE_VERSION}-win-x64/LICENSE`) : 'none';
    check(fs.existsSync(nl) && sha256(nl) === zipLic, `node\\LICENSE = the zip's bytes (${zipLic.slice(0, 12)}...)`);
    // The other files are left as they are: forms.json and the guides' sources are not touched.
    const html = path.join(pay, 'modem', 'THIRD-PARTY-LICENSES.html');
    const hb = fs.existsSync(html) ? fs.readFileSync(html) : Buffer.alloc(0);
    check(hb.includes(Buffer.from('\n')) && /[^\r]\n/.test(hb.toString('latin1')), 'THIRD-PARTY-LICENSES.html left as it is (bare LF lines still in it)');
    const sj = path.join(pay, 'app', 'server.js');
    check(fs.existsSync(sj) && !fs.readFileSync(sj).includes(Buffer.from('\r')), 'app\\server.js left as git archive gave it (LF with core.autocrlf=false)');
  });

  await scenario('build-refused', 'refused with nothing in the output: no such tag, a tag whose version differs, no .iss, no ISCC, a vardefm of another version or with a DLL CRT, a cached Node zip that is not the pinned one', async () => {
    const wd = path.join(workdir, 'refused');
    fs.mkdirSync(wd, { recursive: true });
    const iss = minimalIss(wd);
    const outDir = path.join(wd, 'output');
    // Setup files from an earlier build: any build run removes them first, so a refusal never sits next to one.
    fs.mkdirSync(outDir, { recursive: true });
    for (const n of ['Ortoo-0.0.1-Setup.exe', 'Ortoo-0.0.1-Setup.exe.sha256']) fs.writeFileSync(path.join(outDir, n), 'stale');
    const nothingOut = () => !fs.existsSync(outDir) || fs.readdirSync(outDir).filter((n) => n !== 'build.log').length === 0;
    const refused = (what, buildArgs, re) => {
      const r = runBuild(['-WorkDir', wd, ...buildArgs], 300000);
      say(r.text);
      check(r.code !== 0 && re.test(r.text) && nothingOut(), `${what}: refused (${r.code}), saying ${re}; nothing in the output`);
    };
    refused('a tag that does not exist', ['-Tag', 'v9.9.9-nope', '-Iss', iss], /v9\.9\.9-nope.*(not found|does not exist)/i);
    refused('a tag named in another case (VARA-FM-LAST)', ['-Tag', 'VARA-FM-LAST', '-Iss', iss], /VARA-FM-LAST.*not found/);
    refused('a tag whose package.json version differs', ['-Tag', 'vara-fm-last', '-Iss', iss], /vara-fm-last.*0\.1\.0|0\.1\.0.*vara-fm-last/);
    refused('no .iss', ['-Test', '-Iss', path.join(wd, 'nope.iss')], /nope\.iss/);
    refused('no ISCC', ['-Test', '-Iss', iss, '-Iscc', path.join(wd, 'nope', 'ISCC.exe')], /ISCC\.exe not found at .*nope\\ISCC\.exe/);
    // a commit without installer\THIRD-PARTY-NOTICES.txt: the template comes from the commit, not the worktree
    const added = git('log', '--diff-filter=A', '--format=%H', '--', 'installer/THIRD-PARTY-NOTICES.txt').stdout.trim().split('\n').pop();
    refused('a commit without the notices template', ['-Test', '-Commit', `${added}~1`, '-Iss', iss], /THIRD-PARTY-NOTICES\.txt.*(missing|not found)/i);
    // vardefm of another version: node.exe under that name answers "v24..." to --version
    const other = path.join(wd, 'other', 'vardefm.exe');
    fs.mkdirSync(path.dirname(other), { recursive: true });
    fs.copyFileSync(process.execPath, other);
    refused('a vardefm.exe of another version', ['-Test', '-Iss', iss, '-Vardefm', other], new RegExp(VARDEFM_VERSION.replace(/\./g, '\\.')));
    // the real one with "VCRUNTIME140.dll" appended (still runs: overlay data)
    const dll = path.join(wd, 'dllcrt', 'vardefm.exe');
    fs.mkdirSync(path.dirname(dll), { recursive: true });
    fs.writeFileSync(dll, Buffer.concat([fs.readFileSync(MODEM_EXE), Buffer.from('\0VCRUNTIME140.dll\0')]));
    refused('a vardefm.exe that names vcruntime140', ['-Test', '-Iss', iss, '-Vardefm', dll], /vcruntime140/i);
    // a cached zip that is not the pinned one: refused, not re-downloaded over
    const badCache = path.join(wd, 'badcache');
    fs.mkdirSync(badCache, { recursive: true });
    fs.writeFileSync(path.join(badCache, NODE_ZIP), 'not a zip');
    refused('a cached Node zip that is not the pinned one', ['-Test', '-Iss', iss, '-Cache', badCache], /SHA256/);
    check(readText(path.join(badCache, NODE_ZIP)) === 'not a zip', 'the bad cached zip left for a person to look at');
    // (0.1.9) A release still needs the fork's tag v<modem version> (a -Test build takes the pinned commit).
    const relIss = minimalIss(wd, false);
    if (!forkTagCommit()) refused(`a release while the fork has no tag ${FORK_TAG}`, ['-Tag', 'v0.1.8', '-Iss', relIss], new RegExp(`Tag ${reEsc(FORK_TAG)} not found in the VardeFM fork`));
    else check(true, `the fork has its tag ${FORK_TAG} now: the no-tag refusal is not tried`);
    // ... and its tag at the pinned commit: a scratch clone of the fork (shared objects: nothing written
    // into the fork) with the tag one commit before it.
    const fc = path.join(wd, 'fork-clone');
    const cl = spawnSync('git', ['clone', '-q', '--no-checkout', '--shared', FORK, fc], { encoding: 'utf8' });
    const otherCommit = spawnSync('git', ['-C', fc, 'rev-parse', `${VARDEFM_COMMIT}~1`], { encoding: 'utf8' }).stdout.trim();
    const tg = spawnSync('git', ['-C', fc, 'tag', '-f', FORK_TAG, otherCommit], { encoding: 'utf8' });
    check(cl.status === 0 && tg.status === 0 && /^[0-9a-f]{40}$/.test(otherCommit), `a scratch clone of the fork, ${FORK_TAG} at ${otherCommit.slice(0, 7)} (${(cl.stderr || '') + (tg.stderr || '')})`);
    refused(`a release with the fork's ${FORK_TAG} not at the pinned commit`, ['-Tag', 'v0.1.8', '-Iss', relIss, '-VardeFMRepo', fc], new RegExp(`BUILD STOPPED: The VardeFM fork's tag ${reEsc(FORK_TAG)} is commit ${otherCommit}, not the pinned ${VARDEFM_COMMIT}`)); // the refusal, not the -Test build's warning
  });

  // A release build needs a tag v<package.json version>: made in a scratch clone of HEAD (never in this repo),
  // whose own installer\build-installer.ps1 builds it (the script finds its repo as its parent folder).
  await scenario('build-tag', 'a release build (-Tag) in a scratch clone of HEAD: refused without either doc or with one not ASCII; with both Ortoo-<ver>-Setup.exe, README.txt, QUICK-START.txt, no OrtooTest, the fork checked at its tag', async () => {
    if (!forkAtTag()) throw new Skip(`the fork's worktree is not at v${VARDEFM_VERSION} or not clean (a release build refuses that)`);
    const wd = path.join(workdir, 'tag');
    const clone = path.join(wd, 'clone');
    fs.mkdirSync(wd, { recursive: true });
    const cl = spawnSync('git', ['clone', '-q', '--no-local', REPO, clone], { encoding: 'utf8' });
    if (cl.status !== 0) throw new Error(`git clone failed: ${cl.stderr}`);
    const g = (...a) => spawnSync('git', ['-C', clone, '-c', 'user.name=installer-test', '-c', 'user.email=installer-test@invalid', ...a], { encoding: 'utf8' });
    const ver = JSON.parse(readText(path.join(clone, 'package.json'))).version;
    const tag = `v${ver}`;
    const script = path.join(clone, 'installer', 'build-installer.ps1');
    const doc = path.join(clone, 'docs', 'HOW-TO-START-UP.md');
    const qs = path.join(clone, 'docs', 'QUICK-START.md');
    const DOC_TEXT = '# How to start up\n\ninstaller-test text\n';
    const QS_TEXT = 'ORTOO QUICK START\n\ninstaller-test quick start\n';
    const outOf = (w) => { try { return fs.readdirSync(path.join(w, 'output')).sort(); } catch { return []; } };
    // Commit the docs as given (null: no such file), tag, build; returns the build's result.
    let n = 0;
    const buildWith = (docText, qsText, what) => {
      for (const [file, text, rel] of [[doc, docText, 'docs/HOW-TO-START-UP.md'], [qs, qsText, 'docs/QUICK-START.md']]) {
        if (text === null) { if (fs.existsSync(file)) g('rm', '-q', rel); } else { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); g('add', rel); }
      }
      g('commit', '-q', '--allow-empty', '-m', `installer-test: ${what}`);
      g('tag', '-f', tag);
      const w = path.join(wd, `w${++n}`);
      const r = runBuild(['-Tag', tag, '-WorkDir', w, '-VardeFMRepo', FORK], 900000, script);
      say(r.text);
      return { ...r, w };
    };
    const refused = (r, re, what) => check(r.code !== 0 && re.test(r.text) && JSON.stringify(outOf(r.w)) === '["build.log"]', `${what}: refused (${re}), only build.log (${r.code}, ${JSON.stringify(outOf(r.w))})`);

    refused(buildWith(null, QS_TEXT, 'no HOW-TO-START-UP'), /HOW-TO-START-UP\.md is missing/, 'without docs\\HOW-TO-START-UP.md');
    refused(buildWith(DOC_TEXT, null, 'no QUICK-START'), /QUICK-START\.md is missing/, 'without docs\\QUICK-START.md');
    refused(buildWith(DOC_TEXT, 'ORTOO QUICK START — not ASCII\n', 'QUICK-START not ASCII'), /docs\\QUICK-START\.md must be ASCII/, 'a non-ASCII docs\\QUICK-START.md');
    refused(buildWith('# How to start up é\n', QS_TEXT, 'HOW-TO-START-UP not ASCII'), /docs\\HOW-TO-START-UP\.md must be ASCII/, 'a non-ASCII docs\\HOW-TO-START-UP.md');

    const r = buildWith(DOC_TEXT, QS_TEXT, 'both docs');
    const commit = g('rev-parse', 'HEAD').stdout.trim();
    const w2 = r.w;
    check(r.code === 0, `with both: exit 0 (${r.code})`);
    check(JSON.stringify(outOf(w2)) === JSON.stringify([`Ortoo-${ver}-Setup.exe`, `Ortoo-${ver}-Setup.exe.sha256`, 'build.log'].sort()), `output: Ortoo-${ver}-Setup.exe (${JSON.stringify(outOf(w2))})`);
    const pay = path.join(w2, 'payload', 'files');
    check(noCr(readText(path.join(pay, 'README.txt'))) === DOC_TEXT, 'README.txt = docs\\HOW-TO-START-UP.md');
    check(noCr(readText(path.join(pay, 'QUICK-START.txt'))) === QS_TEXT, 'QUICK-START.txt = docs\\QUICK-START.md');
    check(noCr(readText(path.join(pay, 'version.txt')) || '').startsWith(`Ortoo ${ver} (${commit}), `), `version.txt: Ortoo ${ver} (the tag's commit)`);
    const log = noCr(readText(path.join(w2, 'output', 'build.log')) || '');
    check(log.includes(`(tag ${tag})`) && !/OrtooTest/.test(log) && new RegExp(`^VardeFM fork worktree: at v${VARDEFM_VERSION.replace(/\./g, '\\.')}, clean$`, 'm').test(log), 'build.log: the tag, no /DOrtooTest, the fork at its tag and clean');
  });

  // ---------------------------------------------------------------- the installer itself --
  // Test builds only ("Ortoo Test": its own AppId, Start menu group and desktop shortcut name), with
  // /DIR, /DATADIR and /BUNDLE in the workdir. These scenarios build on each other (install, then
  // run-installed, update, update-refused, uninstall); each one SKIPs if the one before left no install.
  const IN = {
    root: INST_ROOT,   // non-ASCII on purpose (a user profile such as C:\Users\Mueller with the u-umlaut)
    get app() { return path.join(this.root, 'app'); },
    get data() { return path.join(this.root, 'data'); },
    get bundle() { return path.join(this.root, 'bundle'); },
    get received() { return path.join(this.root, 'received'); },
    a: null, b: null,   // the two test builds: { setup, version, payload }
    installed: false,
  };
  const setupArgs = (log) => ['/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART', `/DIR=${IN.app}`, `/DATADIR=${IN.data}`, `/BUNDLE=${IN.bundle}`, `/LOG=${log}`];

  // Test build a (made once) and the fake stick bundle (its settings on this test's scratch ports).
  const buildA = () => {
    if (!underTemp(IN.root)) throw new Skip(`the installer scenarios need a workdir under ${os.tmpdir()} (the cleanup only uninstalls from there)`);
    fs.mkdirSync(IN.root, { recursive: true });
    if (!IN.a) {
      IN.a = buildSetup('a');
      check(IN.a && fs.existsSync(IN.a.setup), `test build a: ${IN.a ? path.basename(IN.a.setup) : 'failed'}`);
    }
    return IN.a;
  };
  const makeBundle = () => {
    const bo = path.join(IN.bundle, 'Ortoo');
    if (fs.existsSync(path.join(bo, 'settings.json'))) return bo;
    fs.mkdirSync(path.join(bo, 'forms'), { recursive: true });
    fs.mkdirSync(IN.received, { recursive: true });
    fs.writeFileSync(path.join(bo, 'settings.json'), JSON.stringify({ callsign: 'N0INS', varaHost: '127.0.0.1', varaCmdPort: CMD, varaDataPort: CMD + 1,
      kissHost: '127.0.0.1', kissPort: KISS, httpPort: HTTP, listen: false, saveLog: false, downloadDir: IN.received }, null, 2));
    fs.writeFileSync(path.join(bo, 'deliveries-2026-12-01.json'), '[]');
    fs.writeFileSync(path.join(bo, 'relay-queue.json'), '[]');
    fs.writeFileSync(path.join(bo, 'forms', 'forms.json'), '{"forms": []}');
    fs.writeFileSync(path.join(IN.received, 'kept.txt'), 'received earlier');
    return bo;
  };

  await scenario('install-refused', 'a first install whose migration step fails before ortoo-install.ps1 gets to its own checks (exit 1, as a load or parse error gives): Setup refuses (exit 7); nothing installed, nothing migrated, the bundle unchanged', async () => {
    if (!buildA()) return;
    makeBundle();
    const bundleBefore = treeHashes(IN.bundle);
    const log = path.join(IN.root, 'setup-install-refused.log');
    // test-only fault (bin\ortoo-install.ps1): -Migrate throws before its try, as a failed dot-source would
    const r = await runSetup(IN.a.setup, setupArgs(log), { ORTOO_INSTALL_FAULT: 'load' });
    const setupLog = readText(log) || '';
    check(r.code === 7, `Setup exit 7, refused before installing (${r.code})`);
    check(/ortoo-install\.ps1 -Migrate\b[^\r\n]*: exit 1/.test(setupLog), 'Setup log: -Migrate exit 1 (the fault: it failed before its own checks)');
    check(/^.*Refused: Your data could not be copied from the USB-stick bundle/m.test(setupLog), 'Setup log: refused, "Your data could not be copied from the USB-stick bundle"');
    check(!fs.existsSync(path.join(IN.app, 'unins000.exe')) && Object.keys(regValues(TEST_KEY)).length === 0, 'nothing installed: no {app}\\unins000.exe, no uninstall entry');
    check(!fs.existsSync(path.join(IN.data, 'settings.json')), 'nothing migrated (no settings.json in the data folder)');
    check(JSON.stringify(treeHashes(IN.bundle)) === JSON.stringify(bundleBefore), 'the bundle unchanged (no MIGRATED.txt)');
    check(sameReal(), 'nothing of a real Ortoo touched');
    // if it did install (the bug), undo it so that install starts from nothing
    if (fs.existsSync(path.join(IN.app, 'unins000.exe')) || fs.existsSync(path.join(IN.data, 'settings.json'))) {
      await cleanupTestInstall();
      fs.rmSync(IN.app, { recursive: true, force: true });
      fs.rmSync(IN.data, { recursive: true, force: true });
      fs.rmSync(path.join(IN.bundle, 'MIGRATED.txt'), { force: true });
    }
  });

  await scenario('install', 'the test build installs into <tmp>\\app: the payload, the shortcuts ("Ortoo Test" group, desktop), the HKCU uninstall entry with the data folder, the migration from the fake bundle; nothing of a real Ortoo touched', async () => {
    if (!buildA()) return;
    const bo = makeBundle();
    const bundleBefore = treeHashes(IN.bundle);

    const log = path.join(IN.root, 'setup-install.log');
    const r = await runSetup(IN.a.setup, setupArgs(log));
    check(r.code === 0, `Setup exit 0 (${r.code})`);
    IN.installed = fs.existsSync(path.join(IN.app, 'unins000.exe'));
    const setupLog = readText(log) || '';

    // the files: exactly the payload (plus Inno's unins000.*)
    const want = treeHashes(IN.a.payload);
    const got = treeHashes(IN.app);
    const extra = Object.keys(got).filter((f) => !(f in want) && !/^unins000\.(exe|dat)$/.test(f));
    const missing = Object.keys(want).filter((f) => got[f] !== want[f]);
    check(Object.keys(want).length > 0 && missing.length === 0 && extra.length === 0, `{app} = the payload (missing or different: ${JSON.stringify(missing.slice(0, 5))}, extra: ${JSON.stringify(extra.slice(0, 5))})`);

    // the shortcuts
    const sc = shortcutsOf(path.join(START_MENU, TEST_GROUP));
    const psExe = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe').toLowerCase();
    // A test build's shortcuts set ORTOO_SETTINGS to its own data folder (the installed scripts would use
    // %LOCALAPPDATA%\Ortoo otherwise); a release's run the script with -File (installer\README.md).
    const psq = (s) => `'${s.replace(/'/g, "''")}'`;
    const psLink = (s, script) => s && s.Target.toLowerCase() === psExe &&
      s.Args.includes(`-Command "$env:ORTOO_SETTINGS=${psq(path.join(IN.data, 'settings.json'))}; & ${psq(path.join(IN.app, 'bin', script))}"`) &&
      /-ExecutionPolicy Bypass/.test(s.Args) && /-WindowStyle Hidden/.test(s.Args) && /-NoProfile/.test(s.Args) && s.Style === 7 &&
      s.Icon.toLowerCase().startsWith(path.join(IN.app, 'ortoo.ico').toLowerCase());
    // The guides: "Ortoo Full Guide" (README.txt, once "Ortoo README") and "Ortoo Quick Start" (QUICK-START.txt).
    const hasGuide = fs.existsSync(path.join(IN.a.payload, 'README.txt'));
    const hasQs = fs.existsSync(path.join(IN.a.payload, 'QUICK-START.txt'));
    const wantNames = ['Ortoo Station Setup.lnk', 'Ortoo data folder.lnk', 'Start Ortoo.lnk', 'Stop Ortoo.lnk']
      .concat(hasGuide ? ['Ortoo Full Guide.lnk'] : [], hasQs ? ['Ortoo Quick Start.lnk'] : []).sort();
    check(JSON.stringify(Object.keys(sc).sort()) === JSON.stringify(wantNames), `Start menu "${TEST_GROUP}": ${JSON.stringify(Object.keys(sc).sort())} (no "Ortoo README")`);
    check(hasQs, 'the payload has QUICK-START.txt (docs\\QUICK-START.md at HEAD)');
    check(hasGuide, 'the payload has README.txt (docs\\HOW-TO-START-UP.md at HEAD)');
    const docLink = (s, file) => !!s && path.resolve(s.Target).toLowerCase() === path.join(IN.app, file).toLowerCase() && !s.Args;
    if (hasGuide) check(docLink(sc['Ortoo Full Guide.lnk'], 'README.txt'), `"Ortoo Full Guide" -> {app}\\README.txt (${sc['Ortoo Full Guide.lnk'] ? sc['Ortoo Full Guide.lnk'].Target : 'none'})`);
    if (hasQs) check(docLink(sc['Ortoo Quick Start.lnk'], 'QUICK-START.txt'), `"Ortoo Quick Start" -> {app}\\QUICK-START.txt (${sc['Ortoo Quick Start.lnk'] ? sc['Ortoo Quick Start.lnk'].Target : 'none'})`);
    // The finish page's "Read the Quick Start" (a silent Setup skips postinstall entries, so it is read
    // from the .iss: ticked, first install only (NoStation), opened with the shell, before Station Setup).
    const runSection = ((readText(ISS) || '').split(/^\[Run\]\s*$/m)[1] || '').split(/^\[/m)[0];
    const runLines = runSection.split(/\r?\n/).filter((l) => /^Filename:/.test(l));
    const qsRun = runLines.findIndex((l) => /Description: "Read the Quick Start"/.test(l));
    const setupRun = runLines.findIndex((l) => /Description: "Open Ortoo Station Setup now"/.test(l));
    const q = runLines[qsRun] || '';
    check(qsRun >= 0 && qsRun < setupRun && /Filename: "\{app\}\\QUICK-START\.txt"/.test(q) && /\bshellexec\b/.test(q) && /\bpostinstall\b/.test(q) &&
      /\bskipifsilent\b/.test(q) && !/\bunchecked\b/.test(q) && /Check: NoStation\b/.test(q), `ortoo.iss [Run]: "Read the Quick Start" (${q.trim() || 'none'})`);
    check(psLink(sc['Start Ortoo.lnk'], 'ortoo-start.ps1') && psLink(sc['Stop Ortoo.lnk'], 'ortoo-stop.ps1') && psLink(sc['Ortoo Station Setup.lnk'], 'ortoo-setup.ps1'),
      'Start / Stop / Station Setup: powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -Command "$env:ORTOO_SETTINGS=<test data>; & {app}\\bin\\..." (a test build), minimized, ortoo.ico');
    const df = sc['Ortoo data folder.lnk'];
    check(df && /explorer\.exe$/i.test(df.Target) && df.Args.includes(IN.data), `"Ortoo data folder": explorer.exe "${IN.data}" (${df ? `${df.Target} ${df.Args}` : 'none'})`);
    const desks = shortcutsOf(DESKTOP);
    check(psLink(desks[`${TEST_DESKTOP}.lnk`], 'ortoo-start.ps1'), `desktop "${TEST_DESKTOP}" (ticked by default)`);
    check(psLink(desks[`${TEST_DESKTOP_STOP}.lnk`], 'ortoo-stop.ps1'), `desktop "${TEST_DESKTOP_STOP}": the same target as the Start menu's Stop Ortoo (ticked by default)`);
    IN.psLink = psLink;

    // Apps & Features
    const reg = regValues(TEST_KEY);
    check(reg.DisplayName === 'Ortoo Test' && reg.DisplayVersion === IN.a.version && path.resolve(reg.InstallLocation || 'x') === path.resolve(IN.app),
      `HKCU uninstall entry: ${reg.DisplayName}, ${reg.DisplayVersion}, ${reg.InstallLocation}`);
    check(reg['Inno Setup CodeFile: DataDir'] === IN.data, `the data folder kept for the uninstaller (${reg['Inno Setup CodeFile: DataDir']})`);
    check(!/\\$/.test(reg['Inno Setup CodeFile: DataDir'] || ''), 'no trailing backslash');

    // the migration (first install, the bundle has settings.json)
    check(readText(path.join(IN.data, 'settings.json')) === readText(path.join(bo, 'settings.json')) && fs.existsSync(path.join(IN.data, 'deliveries-2026-12-01.json')) &&
      fs.existsSync(path.join(IN.data, 'relay-queue.json')), 'migrated: settings, deliveries, relay queue in the data folder');
    check(!fs.existsSync(path.join(IN.data, 'forms')), '(forms ship 4) the bundle\'s forms\\ not copied (Ortoo ships them)');
    const bundleAfter = treeHashes(IN.bundle);
    check(fs.existsSync(path.join(IN.bundle, 'MIGRATED.txt')) && Object.keys(bundleBefore).every((f) => bundleAfter[f] === bundleBefore[f]), 'the bundle unchanged but MIGRATED.txt');
    const migFirst = (readText(path.join(IN.bundle, 'MIGRATED.txt')) || '').split(/\r?\n/)[0];
    check(migFirst.endsWith(`, Ortoo ${IN.a.version}).`), `MIGRATED.txt names the Ortoo version Setup installs (Setup passes -NewVersion) (${JSON.stringify(migFirst)})`);
    check(/ortoo-install\.ps1 -Check\b[^\r\n]*-Data "?[^\r\n]*data"?[^\r\n]*-Bundle[^\r\n]*: exit 0/i.test(setupLog) && /ortoo-install\.ps1 -Migrate\b[^\r\n]*: exit 0/.test(setupLog),
      'Setup log: ortoo-install.ps1 -Check and -Migrate, each exit 0');
    check(setupLog.includes(`Copied (not moved) from ${path.join(IN.bundle, 'Ortoo')} to ${IN.data}:`),
      'Setup log: the scripts\' output with the non-ASCII path intact (PowerShell writes UTF-8 when redirected)');
    check(!/-(Data|Bundle|App) "[^"]*\\"/.test(setupLog), 'Setup log: no -Data / -Bundle / -App path with a trailing backslash');
    check(sameReal(), 'nothing of a real Ortoo touched (%LOCALAPPDATA%\\Ortoo, %LOCALAPPDATA%\\Programs\\Ortoo, C:\\OrtooBundle, the "Ortoo" Start menu folder, the real uninstall entry)');
  });

  await scenario('run-installed', 'the installed layout runs: Start (its own node.exe and vardefm.exe, VB-Cable, the fake rigctld) answers /api/state; Stop: exit 0, the modem released PTT (T 0)', async () => {
    if (!IN.installed) throw new Skip('nothing installed (install did not run or failed)');
    const st = await startInstalled();
    check(st.started, `Start exit 0, run.json names {app}\\node\\node.exe and {app}\\modem\\vardefm.exe (${st.why || 'ok'})`);
    check(st.state && st.state.modem && st.state.modem.name === 'VardeFM', `Ortoo answers on ${HTTP}, linked to the modem`);
    const t = Date.now();
    const r = await runPs1(path.join(IN.app, 'bin', 'ortoo-stop.ps1'), ['-Quiet'], { ORTOO_SETTINGS: path.join(IN.data, 'settings.json') });
    say(r.text);
    check(r.code === 0 && /ortoo pid \d+ .*Ctrl\+C sent; exited/.test(r.text) && /modem pid \d+ .*Ctrl\+C sent; exited/.test(r.text), `Stop: exit 0, both by Ctrl+C (${r.code})`);
    const cmds = st.rig ? st.rig.cmds() : [];
    check(cmds.length > 0 && cmds[cmds.length - 1].line === 'T 0' && cmds[cmds.length - 1].at >= t, 'the modem released PTT itself: T 0 last, after Stop began');
    st.rig && st.rig.close();
  });

  await scenario('update', 'build b over build a while the test station runs: the OLD Stop stops it by Ctrl+C (T 0, nothing killed), backups made, data kept, files removed upstream gone, a program that only has a file of {app} open is not closed (no Restart Manager)', async () => {
    if (!IN.installed) throw new Skip('nothing installed (install did not run or failed)');
    IN.b = buildSetup('b');
    check(IN.b && fs.existsSync(IN.b.setup), `test build b: ${IN.b ? path.basename(IN.b.setup) : 'failed'}`);
    if (!IN.b) return;
    let st = null;
    try { st = await startInstalled(); } catch (err) { if (!(err instanceof Skip)) throw err; out(`   (no station: ${err.message})`); }
    if (st) check(st.started, `the test station runs (${st.why || 'ok'})`);
    // without VB-Cable the scenario's main point (the OLD Stop stopping a running station) is not tested:
    // reported as SKIPPED below when everything else passed, never as a plain PASS
    const noStation = !st;
    const settingsBefore = readText(path.join(IN.data, 'settings.json'));
    fs.writeFileSync(path.join(IN.app, 'app', 'removed-upstream.js'), '// not in build b');
    // The shortcut of the old name, as an install before the rename left it ("Ortoo README" -> "Ortoo Full Guide").
    const oldLnk = path.join(START_MENU, TEST_GROUP, 'Ortoo README.lnk');
    runPs1Text(`$l = (New-Object -ComObject WScript.Shell).CreateShortcut('${oldLnk.replace(/'/g, "''")}'); $l.TargetPath = '${path.join(IN.app, 'README.txt').replace(/'/g, "''")}'; $l.Save()`);
    check(fs.existsSync(oldLnk), 'the old "Ortoo README" shortcut placed in the test group');
    // an .exe: Inno's Restart Manager only looks at CloseApplicationsFilter's files (*.exe, *.dll, *.chm)
    // orange2 9: what an earlier update that broke off left behind: cleaned up first, never installed.
    fs.mkdirSync(path.join(IN.app, '.new', 'app'), { recursive: true });
    fs.writeFileSync(path.join(IN.app, '.new', 'app', 'stale.js'), '// left by a broken update');
    fs.mkdirSync(path.join(IN.app, '.old', 'bin'), { recursive: true });
    fs.writeFileSync(path.join(IN.app, '.old', 'bin', 'stale.ps1'), '# left by a broken update');
    const holder = await holdOpen(path.join(IN.app, 'modem', 'vardefm.exe'));
    const t = Date.now();
    const log = path.join(IN.root, 'setup-update.log');
    const r = await runSetup(IN.b.setup, setupArgs(log));
    const setupLog = readText(log) || '';
    check(r.code === 0, `Setup exit 0 (${r.code})`);
    if (st) {
      check(!alive(st.ortooPid) && !alive(st.modemPid), 'the station is stopped');
      check(/ortoo pid \d+ .*Ctrl\+C sent; exited/.test(setupLog) && /modem pid \d+ .*Ctrl\+C sent; exited/.test(setupLog) && !/killed|ended by force/i.test(setupLog),
        'Setup log: the old Stop stopped both by Ctrl+C, nothing killed');
      const cmds = st.rig.cmds();
      check(cmds.length > 0 && cmds[cmds.length - 1].line === 'T 0' && cmds[cmds.length - 1].at >= t, 'the modem released PTT itself: T 0 last, after Setup began');
      st.rig.close();
    }
    check(alive(holder.pid), 'a program with {app}\\modem\\vardefm.exe open is NOT closed (CloseApplications=no: the installer never closes or kills a program)');
    check(!/RestartManager/.test(setupLog), 'Setup log: the Restart Manager never used');
    holder.kill();
    const bk = path.join(IN.data, 'backups');
    const bks = fs.existsSync(bk) ? fs.readdirSync(bk) : [];
    check(bks.includes(`app-${IN.a.version}`) && fs.existsSync(path.join(bk, `app-${IN.a.version}`, 'app', 'server.js')), `backups\\app-${IN.a.version} (${JSON.stringify(bks)})`);
    check(bks.some((n) => n.startsWith('data-') && n.endsWith(`-before-${IN.b.version}`) && fs.existsSync(path.join(bk, n, 'settings.json'))), 'backups\\data-<time>-before-<new version> with settings.json');
    check(readText(path.join(IN.data, 'settings.json')) === settingsBefore, 'settings.json kept');
    check(!fs.existsSync(path.join(IN.app, 'app', 'removed-upstream.js')), 'a file not in build b is gone (the swap)');
    check(!fs.existsSync(path.join(IN.app, '.new')) && !fs.existsSync(path.join(IN.app, '.old')) && !fs.existsSync(path.join(IN.app, 'app', 'stale.js')) && !fs.existsSync(path.join(IN.app, 'bin', 'stale.ps1')),
      'a leftover {app}\.new / .old of a broken update cleaned up first, nothing of it installed; none left (orange2 9)');
    const scAfter = Object.keys(shortcutsOf(path.join(START_MENU, TEST_GROUP))).sort();
    check(!fs.existsSync(oldLnk) && scAfter.includes('Ortoo Full Guide.lnk') && scAfter.includes('Ortoo Quick Start.lnk'), `the old "Ortoo README" shortcut gone, Full Guide and Quick Start there (${JSON.stringify(scAfter)})`);
    check((readText(path.join(IN.app, 'version.txt')) || '').startsWith(`Ortoo ${IN.b.version} `), 'version.txt: build b');
    check(sha256(path.join(IN.app, 'modem', 'vardefm.exe')) === sha256(path.join(IN.b.payload, 'modem', 'vardefm.exe')) &&
      readText(path.join(IN.app, 'THIRD-PARTY-NOTICES.txt')) === readText(path.join(IN.b.payload, 'THIRD-PARTY-NOTICES.txt')), 'the files of build b in place, the one that was held open too');
    check(regValues(TEST_KEY).DisplayVersion === IN.b.version, 'the uninstall entry says build b');
    check(!fs.existsSync(path.join(IN.data, 'run.json')), 'no run.json left');
    check(!/-Migrate\b/.test(setupLog), 'no migration on an update');
    check(!/Starting the old Ortoo again/.test(setupLog), 'a finished update does not start the old Ortoo again (orange3 D)');
    check(sameReal(), 'nothing of a real Ortoo touched');
    if (noStation && checks.every(Boolean)) throw new Skip('the rest passed, but without VB-Cable no station ran, so the old Stop stopping it was not tested');
  });

  // orange2 9: an update that does not finish leaves the old install as it was, and it still runs.
  const oldStillRuns = async (label) => {
    let st = null;
    try { st = await startInstalled(); } catch (err) { if (!(err instanceof Skip)) throw err; out(`   (no station: ${err.message})`); return; }
    check(st.started, `${label}: the old install's Start works (${st.why || 'ok'})`);
    const r = await runPs1(path.join(IN.app, 'bin', 'ortoo-stop.ps1'), ['-Quiet'], { ORTOO_SETTINGS: path.join(IN.data, 'settings.json') });
    check(r.code === 0, `${label}: its Stop works (exit ${r.code})`);
    st.rig && st.rig.close();
  };
  const noStage = () => !fs.existsSync(path.join(IN.app, '.new')) && !fs.existsSync(path.join(IN.app, '.old'));
  // orange3 D: the test station running before an update that then does not finish (null without VB-Cable).
  const stationBefore = async () => {
    try {
      const st = await startInstalled();
      check(st.started, `the test station runs before the update (${st.why || 'ok'})`);
      return st.started ? st : null;
    } catch (err) { if (!(err instanceof Skip)) throw err; out(`   (no station: ${err.message})`); return null; }
  };
  // ... Setup stopped it and started the OLD one again (silent: no browser, no box, no question), then it stops.
  const restartedAfter = async (label, st, setupLog) => {
    if (!st) return;
    const state = await getJson(HTTP, '/api/state');
    let run = null;
    try { run = JSON.parse(readText(path.join(IN.data, 'run.json'))); } catch { /* none */ }
    const pid = run && run.ortoo && run.ortoo.pid;
    check(state && pid && pid !== st.ortooPid && /Starting the old Ortoo again/.test(setupLog) && /ortoo-start\.ps1 -NoBrowser -NoPageBox -Answer no/.test(setupLog),
      `${label}: Setup started the old Ortoo again (ortoo-start.ps1 -NoBrowser -NoPageBox -Answer no) (answers: ${!!state}; ortoo pid ${st.ortooPid} -> ${pid})`);
    const r = await runPs1(path.join(IN.app, 'bin', 'ortoo-stop.ps1'), ['-Quiet'], { ORTOO_SETTINGS: path.join(IN.data, 'settings.json') });
    check(r.code === 0, `${label}: it stops again (exit ${r.code})`);
    st.rig && st.rig.close();
  };

  await scenario('update-cancelled', 'an update stopped during the copy (a test-only fault, as Cancel there): Setup fails, {app} exactly as before (old version.txt), no .new / .old, the old install still starts and stops (orange2 9)', async () => {
    if (!IN.installed || !IN.b) throw new Skip('nothing installed, or no build b (install / update did not run)');
    const st = await stationBefore();
    const before = treeHashes(IN.app);
    const log = path.join(IN.root, 'setup-cancelled.log');
    const r = await runSetup(IN.b.setup, setupArgs(log), { ORTOO_TEST_FAIL_COPY: '1' });
    const setupLog = readText(log) || '';
    await restartedAfter('after the stopped update', st, setupLog);
    check(r.code !== 0 && /test fault: the copy stopped/.test(setupLog), `Setup failed during the copy (exit ${r.code}; the fault in its log: ${/test fault/.test(setupLog)})`);
    // Really during the copy: files had gone into {app}\.new before the fault.
    const at = setupLog.indexOf('test fault: the copy stopped');
    const copied = (setupLog.slice(0, at > 0 ? at : 0).match(/Dest filename: .*\\\.new\\/g) || []).length;
    check(copied >= 10, `the fault came after files were copied into {app}\\.new (${copied} before it)`);
    const after = treeHashes(IN.app);
    const diff = Object.keys({ ...before, ...after }).filter((k) => before[k] !== after[k]);
    check(diff.length === 0, `{app} exactly as before (${diff.length ? JSON.stringify(diff.slice(0, 6)) : 'no difference'})`);
    check((readText(path.join(IN.app, 'version.txt')) || '').startsWith(`Ortoo ${IN.b.version} `), 'version.txt: still the installed version');
    check(noStage(), 'no .new or .old left');
    await oldStillRuns('after the stopped update');
    check(sameReal(), 'nothing of a real Ortoo touched');
  });

  await scenario('update-swap-fails', 'a file of {app} held without delete sharing all through the update: the swap retries, then puts everything back; Setup fails with why; {app} as before; the old install still starts and stops (orange2 9)', async () => {
    if (!IN.installed || !IN.b) throw new Skip('nothing installed, or no build b (install / update did not run)');
    const st = await stationBefore();
    const before = treeHashes(IN.app);
    const lock = await lockNoShare(path.join(IN.app, 'bin', 'ortoo-start.ps1'));
    const log = path.join(IN.root, 'setup-swap-fails.log');
    const r = await runSetup(IN.b.setup, setupArgs(log));
    await lock.release();
    const setupLog = readText(log) || '';
    await restartedAfter('after the failed swap', st, setupLog);
    // ... and its message says so (orange3 D).
    if (st) check(/The update was undone: the installed Ortoo is as it was\. Ortoo was started again\./.test(swapBox(setupLog) || ''), `the message says "Ortoo was started again." (${JSON.stringify(swapBox(setupLog))})`);
    check(r.code !== 0 && /old install is back/i.test(setupLog) && /ortoo-start\.ps1/.test(setupLog), `Setup failed, its log says why and that the old install is back (exit ${r.code})`);
    // orange3 G/E/F: Setup's own message (logged, suppressed here), then a silent rollback: no Inno box.
    const box = swapBox(setupLog);
    check(box && /^Ortoo was not updated: the file bin\\ortoo-start\.ps1 in .* is open in another program\. /.test(box) && !/\(The process|in-use/.test(box) && /Close what holds it, then run Setup again\.$/.test(box) && !/retrying|\.\.|Abort/.test(box),
      `Setup's own message: the file named, "is open in another program" (no Windows text, orange4 c), "Close what holds it, then run Setup again.", no retry lines, no "..", no "Abort" (${box ? JSON.stringify(box.slice(0, 200)) : 'none'})`);
    check(!/Runtime error|Choose Abort/.test(setupLog), 'no Inno error box ("Runtime error", "Choose Abort") in the log');
    const after = treeHashes(IN.app);
    const diff = Object.keys({ ...before, ...after }).filter((k) => before[k] !== after[k]);
    check(diff.length === 0, `{app} exactly as before (${diff.length ? JSON.stringify(diff.slice(0, 6)) : 'no difference'})`);
    check(noStage(), 'no .new or .old left');
    await oldStillRuns('after the failed swap');
    check(sameReal(), 'nothing of a real Ortoo touched');
  });

  await scenario('update-swap-stuck', 'orange3 review 1: the swap fails and not every old file can be put back (a test-only fault: exit 3): Setup says so, and does NOT start the half-swapped install; the next -Clean puts it back exactly', async () => {
    if (!IN.installed || !IN.b) throw new Skip('nothing installed, or no build b (install / update did not run)');
    const st = await stationBefore();
    const before = treeHashes(IN.app);
    const lock = await lockNoShare(path.join(IN.app, 'bin', 'ortoo-start.ps1'));
    const log = path.join(IN.root, 'setup-swap-stuck.log');
    let r;
    try { r = await runSetup(IN.b.setup, setupArgs(log), { ORTOO_INSTALL_FAULT: 'undo-stuck' }); } finally { await lock.release(); }
    const setupLog = readText(log) || '';
    const box = swapBox(setupLog) || '';
    check(r.code !== 0 && /Moving back failed too/.test(setupLog), `Setup failed, -Swap exit 3 (not all put back) (exit ${r.code})`);
    check(/Not every old file could be put back: the next Setup does that first\./.test(box) && (!st || /Setup stopped Ortoo: start it from the Start menu after that\./.test(box)),
      `the message says not all was put back${st ? ', and to start Ortoo from the Start menu after that' : ''} (${JSON.stringify(box.slice(0, 240))})`);
    check(!/Starting the old Ortoo again/.test(setupLog), 'the half-swapped install is NOT started (not at the swap, not when Setup ends)');
    if (st) {
      check(!(await getJson(HTTP, '/api/state')), 'no Ortoo answers after Setup');
      st.rig && st.rig.close();
    }
    // The next Setup's first step (build b's -Clean) puts the old install back exactly.
    const c = await runPs1(path.join(IN.b.payload, 'bin', 'ortoo-install.ps1'), ['-Clean', '-App', IN.app]);
    const after = treeHashes(IN.app);
    const diff = Object.keys({ ...before, ...after }).filter((k) => before[k] !== after[k]);
    check(c.code === 0 && diff.length === 0 && noStage(), `-Clean: {app} exactly as before, no .new / .old (exit ${c.code}; ${diff.length ? JSON.stringify(diff.slice(0, 6)) : 'no difference'})`);
    check(sameReal(), 'nothing of a real Ortoo touched');
  });

  await scenario('update-swap-nofile', 'orange4 c (R4): the swap fails before any file is moved (a test-only fault): Setup\'s message is -Swap\'s own line, "back as it was" once, no "Close what holds it" (no file named), ends "Run Setup again."; the station Setup stopped is started again', async () => {
    if (!IN.installed || !IN.b) throw new Skip('nothing installed, or no build b (install / update did not run)');
    const st = await stationBefore();
    const before = treeHashes(IN.app);
    const log = path.join(IN.root, 'setup-swap-nofile.log');
    const r = await runSetup(IN.b.setup, setupArgs(log), { ORTOO_INSTALL_FAULT: 'swap-nofile' });
    const setupLog = readText(log) || '';
    const box = swapBox(setupLog) || '';
    await restartedAfter('after the failed swap (no file)', st, setupLog);
    check(r.code === 5 && /test fault: no file moved/.test(setupLog), `Setup exit 5, -Swap failed by the fault (exit ${r.code})`);
    check(/^Ortoo was not updated\. The new files could not be put in place: /.test(box) && (box.match(/back as it was/g) || []).length === 1 && !/The update was undone/.test(box) &&
      !/Close what holds it/.test(box) && /Run Setup again\.$/.test(box) && (!st || /Ortoo was started again\./.test(box)),
      `the message: -Swap's own line once ("back as it was" once), no "Close what holds it", ends "Run Setup again."${st ? ', "Ortoo was started again."' : ''} (${JSON.stringify(box.slice(0, 260))})`);
    const after = treeHashes(IN.app);
    const diff = Object.keys({ ...before, ...after }).filter((k) => before[k] !== after[k]);
    check(diff.length === 0 && noStage(), `{app} exactly as before, no .new / .old (${diff.length ? JSON.stringify(diff.slice(0, 6)) : 'no difference'})`);
    // (orange4 review 2) -Swap failing before its own try (the outer catch's "ortoo-install.ps1 failed: ..."):
    // that line does not say the old install is back, so the box does.
    const log2 = path.join(IN.root, 'setup-swap-early.log');
    const r2 = await runSetup(IN.b.setup, setupArgs(log2), { ORTOO_INSTALL_FAULT: 'swap-early' });
    const box2 = swapBox(readText(log2) || '') || '';
    check(r2.code === 5 && /^Ortoo was not updated\. ortoo-install\.ps1 failed: test fault: before the swap/.test(box2) &&
      (box2.match(/The update was undone: the installed Ortoo is as it was\./g) || []).length === 1 && /Run Setup again\.$/.test(box2),
      `-Swap failed outside its try: the box says once that the update was undone, ends "Run Setup again." (exit ${r2.code}) (${JSON.stringify(box2.slice(0, 220))})`);
    const after2 = treeHashes(IN.app);
    check(Object.keys({ ...before, ...after2 }).every((k) => before[k] === after2[k]) && noStage(), '{app} exactly as before after that too');
    check(sameReal(), 'nothing of a real Ortoo touched');
  });

  await scenario('update-swap-nofile-stuck', 'small item 1: -Swap fails after one old file moved, not on a move, and that move\'s undo fails too (a test-only fault: exit 3, no file named): the message says "Run Setup again." once and that not every old file could be put back; the half-swapped install is NOT started; the next -Clean puts it back exactly', async () => {
    if (!IN.installed || !IN.b) throw new Skip('nothing installed, or no build b (install / update did not run)');
    const st = await stationBefore();
    const before = treeHashes(IN.app);
    const log = path.join(IN.root, 'setup-swap-nofile-stuck.log');
    const r = await runSetup(IN.b.setup, setupArgs(log), { ORTOO_INSTALL_FAULT: 'nofile-stuck' });
    const setupLog = readText(log) || '';
    // The whole box: its first line up to the next time-stamped log line (swapBox stops at the
    // first line that ends "Run Setup again.", which would hide a second one).
    const raw = setupLog.split(/\r?\n/);
    const i0 = raw.findIndex((l) => /Ortoo was not updated[:.] /.test(l));
    let box = '';
    if (i0 >= 0) {
      const b = [raw[i0].replace(/^.*?Ortoo was not updated/, 'Ortoo was not updated')];
      for (let j = i0 + 1; j < raw.length && !/^\d{4}-\d\d-\d\d \d\d:/.test(raw[j]); j++) b.push(raw[j]);
      box = b.map((l) => l.trim()).filter(Boolean).join(' ');
    }
    check(r.code === 5 && /test fault: after one move/.test(setupLog) && /Moving back failed too/.test(setupLog) && !/Failed file: /.test(setupLog),
      `Setup exit 5, -Swap exit 3 by the fault, no file named (exit ${r.code})`);
    check(/^Ortoo was not updated\. The new files could not be put in place: test fault: after one move\./.test(box) && /Not every old file could be put back: the next Setup does that first\./.test(box) &&
      (box.match(/Run Setup again\./g) || []).length === 1 && /Run Setup again\.$/.test(box) && !/The update was undone/.test(box),
      `the message: -Swap's line, "Not every old file could be put back", "Run Setup again." once, at the end (${JSON.stringify(box.slice(0, 420))})`);
    check(!/Starting the old Ortoo again/.test(setupLog), 'the half-swapped install is NOT started (not at the swap, not when Setup ends)');
    if (st) {
      check(!(await getJson(HTTP, '/api/state')), 'no Ortoo answers after Setup');
      st.rig && st.rig.close();
    }
    // The next Setup's first step (build b's -Clean) puts the old install back exactly.
    const c = await runPs1(path.join(IN.b.payload, 'bin', 'ortoo-install.ps1'), ['-Clean', '-App', IN.app]);
    const after = treeHashes(IN.app);
    const diff = Object.keys({ ...before, ...after }).filter((k) => before[k] !== after[k]);
    check(c.code === 0 && diff.length === 0 && noStage(), `-Clean: {app} exactly as before, no .new / .old (exit ${c.code}; ${diff.length ? JSON.stringify(diff.slice(0, 6)) : 'no difference'})`);
    check(sameReal(), 'nothing of a real Ortoo touched');
  });

  await scenario('update-backup-refused','orange3 C+D: a file of {app} held with no sharing at all: the backup fails, Setup refuses (exit 7) and says so once; no backup left; {app} unchanged; the station it stopped is started again', async () => {
    if (!IN.installed || !IN.b) throw new Skip('nothing installed, or no build b (install / update did not run)');
    const st = await stationBefore();
    const before = treeHashes(IN.app);
    const bkBefore = fs.readdirSync(path.join(IN.data, 'backups')).sort();
    const lock = await lockNoShare(path.join(IN.app, 'app', 'LICENSE'), 'None');
    const log = path.join(IN.root, 'setup-backup-refused.log');
    let r;
    try { r = await runSetup(IN.b.setup, setupArgs(log)); } finally { await lock.release(); }
    const setupLog = readText(log) || '';
    await restartedAfter('after the refused backup', st, setupLog);
    // The refusal as logged (Refuse's "Refused: ..." up to Inno's own "PrepareToInstall failed").
    const refusal = (/Refused: [\s\S]*?(?=PrepareToInstall failed)/.exec(setupLog) || [''])[0];
    check(r.code === 7 && /LICENSE/.test(refusal), `Setup exit 7, refused with the file named (${r.code})`);
    check((refusal.match(/did not go on/g) || []).length === 1, `the refusal says "did not go on" once, not twice (orange3 C) (${JSON.stringify(refusal.replace(/\s+/g, ' ').slice(0, 220))})`);
    if (st) check(/Ortoo was started again\./.test(refusal), 'the refusal says "Ortoo was started again." (orange3 D)');
    check(JSON.stringify(treeHashes(IN.app)) === JSON.stringify(before), '{app} unchanged');
    check(JSON.stringify(fs.readdirSync(path.join(IN.data, 'backups')).sort()) === JSON.stringify(bkBefore), 'no backup left (the partial one removed)');
    check(sameReal(), 'nothing of a real Ortoo touched');
  });

  await scenario('update-swap-interactive', 'orange3 G/E/F: the same, interactive (UI Automation): Setup\'s own message names the file, then Setup ends: no Inno "Try again / Skip this file" box, no finish page; {app} exactly as before', async () => {
    if (!IN.installed || !IN.b) throw new Skip('nothing installed, or no build b (install / update did not run)');
    const before = treeHashes(IN.app);
    const lock = await lockNoShare(path.join(IN.app, 'bin', 'ortoo-start.ps1'));
    const log = path.join(IN.root, 'setup-swap-interactive.log');
    let u;
    try {
      u = await uiaDrive(IN.b.setup, [`/DIR=${IN.app}`, `/DATADIR=${IN.data}`, `/BUNDLE=${IN.bundle}`, `/LOG=${log}`], [
        { re: 'Ortoo was not updated', click: 'OK' },
        // Inno's own box (before orange3): taken down with Cancel installation, so the run ends.
        { re: 'Skip this file', click: 'Cancel installation' },
        { re: 'Click Finish to exit', click: 'Finish' },
        ...WIZARD_RULES,
      ]);
    } finally { await lock.release(); }
    // (UI Automation shows the box inside the wizard's window: the box's text only, first line to last.)
    const seenMsg = u.seen.find((t) => /Ortoo was not updated: the file bin\\ortoo-start\.ps1 /.test(t)) || '';
    const msg = (/Ortoo was not updated:[\s\S]*?run Setup again\./.exec(seenMsg) || [''])[0];
    check(!u.timedOut && msg && /is open in another program\./.test(msg) && !/\(The process|retrying|\.\./.test(msg), `Setup's own message seen ("is open in another program"), naming the file, ending "Close what holds it, then run Setup again." (${JSON.stringify(msg || seenMsg || 'none')})`);
    check(!u.seen.some((t) => /Skip this file|Try again|Runtime error/.test(t)), 'no Inno "Try again / Skip this file / Cancel installation" box (no Skip path)');
    check(!u.seen.some((t) => /Completing the|Click Finish to exit/.test(t)), 'no finish page after the failed update');
    const after = treeHashes(IN.app);
    const diff = Object.keys({ ...before, ...after }).filter((k) => before[k] !== after[k]);
    check(diff.length === 0, `{app} exactly as before (${diff.length ? JSON.stringify(diff.slice(0, 6)) : 'no difference'})`);
    check(noStage(), 'no .new or .old left');
    check(sameReal(), 'nothing of a real Ortoo touched');
  });

  await scenario('update-refused', 'the installed Stop exits 2 (a modem in run.json the Ctrl+C cannot reach): Setup refuses with Stop\'s report (exit 7), nothing copied, no backup, the modem left running', async () => {
    if (!IN.installed || !IN.b) throw new Skip('nothing installed, or no build b (install / update did not run)');
    const mark = path.join(IN.root, 'got-ctrlc.txt');
    const js = path.join(IN.root, 'stand-in.js');
    fs.writeFileSync(js, `process.on('SIGINT', () => require('fs').writeFileSync(${JSON.stringify(mark)}, String(Date.now())));\nsetInterval(() => {}, 1000);\n`);
    const p = spawn(process.execPath, [js], { detached: true, stdio: 'ignore', windowsHide: true });
    p.unref();
    cleanups.push(async () => { try { process.kill(p.pid); } catch { /* gone */ } });
    await sleep(500);
    const started = runPs1Text(`(Get-Process -Id ${p.pid}).StartTime.ToUniversalTime().ToString('o')`).trim();
    fs.writeFileSync(path.join(IN.data, 'run.json'), JSON.stringify({ modem: { pid: p.pid, started, exe: process.execPath } }));
    const appBefore = treeHashes(IN.app);
    const bkBefore = fs.readdirSync(path.join(IN.data, 'backups')).sort();
    const log = path.join(IN.root, 'setup-refused.log');
    const r = await runSetup(IN.b.setup, setupArgs(log));
    const setupLog = readText(log) || '';
    check(r.code === 7, `Setup exit 7, refused before installing (${r.code})`);
    check(/^.*Refused: Ortoo could not be stopped/m.test(setupLog) && /could not be sent/.test(setupLog) && /Ctrl\+C in the modem window/.test(setupLog),
      'Setup log: refused because Stop could not stop it, with Stop\'s report');
    check(JSON.stringify(treeHashes(IN.app)) === JSON.stringify(appBefore), '{app} unchanged');
    check(JSON.stringify(fs.readdirSync(path.join(IN.data, 'backups')).sort()) === JSON.stringify(bkBefore), 'no backup made');
    check(alive(p.pid) && !fs.existsSync(mark), 'the "modem" left running');
    try { process.kill(p.pid); } catch { /* gone */ }
    fs.rmSync(path.join(IN.data, 'run.json'), { force: true });
  });

  await scenario('update-refused-restart', 'orange4 b (R2): Stop stops one part and not the other (a stand-in in run.json the Ctrl+C cannot reach): the modem left -> Setup starts Ortoo itself again and says "Ortoo itself was started again; the modem was still running." (or that it could not) (Ortoo itself left running: by text only, iss-text)', async () => {
    if (!IN.installed || !IN.b) throw new Skip('nothing installed, or no build b (install / update did not run)');
    const runFile = path.join(IN.data, 'run.json');
    const startOf = (pid) => runPs1Text(`(Get-Process -Id ${pid}).StartTime.ToUniversalTime().ToString('o')`).trim();
    const refusalOf = (setupLog) => (/Refused: [\s\S]*?(?=PrepareToInstall failed)/.exec(setupLog) || [''])[0].replace(/\s+/g, ' ').replace(/\s*\d{4}-\d\d-\d\d \d\d:\d\d:\d\d\.\d+\s*$/, '');
    const stopAll = async () => { await runPs1(path.join(IN.app, 'bin', 'ortoo-stop.ps1'), ['-Quiet'], { ORTOO_SETTINGS: path.join(IN.data, 'settings.json') }); };

    // 1. The modem left: the real modem ended (test rig only), a stand-in in its place in run.json.
    let st = await stationBefore();
    if (!st) throw new Skip('no station (VB-Cable): the restart cannot be tested');
    let run = JSON.parse(readText(runFile));
    spawnSync('taskkill', ['/PID', String(run.modem.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    await sleep(500);
    const um = launchUnreachable('refused-restart-modem');
    await sleep(500);
    run.modem = { pid: um.pid, started: startOf(um.pid), exe: process.execPath };
    fs.writeFileSync(runFile, JSON.stringify(run));
    let log = path.join(IN.root, 'setup-refused-restart-modem.log');
    let r = await runSetup(IN.b.setup, setupArgs(log));
    let setupLog = readText(log) || '';
    let refusal = refusalOf(setupLog);
    const answers = !!(await getJson(HTTP, '/api/state'));
    check(r.code === 7 && /Ortoo could not be stopped/.test(refusal) && /Starting the old Ortoo again/.test(setupLog), `the modem left: Setup exit 7, "could not be stopped", Ortoo started again (${r.code})`);
    check(answers && /Ortoo itself was started again; the modem was still running\.$/.test(refusal.trim()),
      `Ortoo answers again, and the refusal's last line: "Ortoo itself was started again; the modem was still running." (answers: ${answers}) (${JSON.stringify(refusal.slice(-160))})`);
    check(!/Ortoo was started again\./.test(refusal), 'not the plain "Ortoo was started again."');
    try { process.kill(um.pid); } catch { /* gone */ }
    await sleep(300);
    await stopAll();
    fs.rmSync(runFile, { force: true });
    killUnder(IN.app);
    st.rig && st.rig.close();
    await sleep(1000);

    // 2. (orange4 review 1) run.json's Ortoo entry stale (a pid no longer running): Stop says "left alone",
    // finds the live Ortoo by port.txt and stops it; the modem is the stand-in. Ortoo itself was NOT left
    // running: it is started again, with the modem line.
    st = await stationBefore();
    if (!st) throw new Skip('no station the second time');
    run = JSON.parse(readText(runFile));
    spawnSync('taskkill', ['/PID', String(run.modem.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    await sleep(500);
    const um2 = launchUnreachable('refused-restart-stale');
    await sleep(500);
    const dead = spawnSync(process.execPath, ['-e', '0'], { windowsHide: true }).pid;
    run.modem = { pid: um2.pid, started: startOf(um2.pid), exe: process.execPath };
    run.ortoo = { ...run.ortoo, pid: dead };
    fs.writeFileSync(runFile, JSON.stringify(run));
    log = path.join(IN.root, 'setup-refused-restart-stale.log');
    r = await runSetup(IN.b.setup, setupArgs(log));
    setupLog = readText(log) || '';
    refusal = refusalOf(setupLog);
    const answers2 = !!(await getJson(HTTP, '/api/state'));
    check(r.code === 7 && /ortoo pid \d+ \(run\.json\): [^\r\n]*left alone/.test(setupLog) && /ortoo pid \d+ \(port\.txt\): [^\r\n]*exited/.test(setupLog),
      `a stale Ortoo entry: Stop says "left alone", stops the live Ortoo found by port.txt; Setup exit 7 (${r.code})`);
    check(answers2 && /Starting the old Ortoo again/.test(setupLog) && /Ortoo itself was started again; the modem was still running\.$/.test(refusal.trim()),
      `a stale entry is not "left running": Ortoo started again, "Ortoo itself was started again; the modem was still running." (answers: ${answers2}) (${JSON.stringify(refusal.slice(-160))})`);
    try { process.kill(um2.pid); } catch { /* gone */ }
    await sleep(300);
    await stopAll();
    fs.rmSync(runFile, { force: true });
    killUnder(IN.app);
    st.rig && st.rig.close();
    await sleep(1000);

    // (Ortoo itself left running, orange4 Q4: Stop ends an Ortoo it cannot reach by force after 5 s, so this
    // needs a process Stop cannot end at all (another user's, an elevated one): iss-text has its text.)
    check(sameReal(), 'nothing of a real Ortoo touched');
  });

  await scenario('update-check-refused', 'the stick bundle\'s Ortoo runs (Stop only reports the bundle, exit 0): ortoo-install.ps1 -Check exits 2 and Setup refuses (exit 7, "Ortoo is still running"); {app} unchanged, no backup, the bundle\'s program left running', async () => {
    if (!IN.installed || !IN.b) throw new Skip('nothing installed, or no build b (install / update did not run)');
    // a node.exe of the fake bundle (hard link, as scripts-test's stop-bundle): Stop does not stop it, -Check counts it
    const bnode = path.join(IN.bundle, 'node.exe');
    try { fs.linkSync(process.execPath, bnode); } catch { fs.copyFileSync(process.execPath, bnode); }
    // orange4 b: the test station runs too: Stop stops it, then -Check refuses (the bundle).
    const st = await stationBefore();
    if (st) cleanups.push(async () => { await runPs1(path.join(IN.app, 'bin', 'ortoo-stop.ps1'), ['-Quiet'], { ORTOO_SETTINGS: path.join(IN.data, 'settings.json') }); killUnder(IN.app); });
    const p = spawn(bnode, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', windowsHide: true });
    cleanups.push(async () => { try { p.kill(); } catch { /* gone */ } });
    await sleep(800);
    const appBefore = treeHashes(IN.app);
    const bkBefore = fs.readdirSync(path.join(IN.data, 'backups')).sort();
    const log = path.join(IN.root, 'setup-check-refused.log');
    const r = await runSetup(IN.b.setup, setupArgs(log));
    const setupLog = readText(log) || '';
    if (st) {
      const refusal = (/Refused: [\s\S]*?(?=PrepareToInstall failed)/.exec(setupLog) || [''])[0].replace(/\s+/g, ' ').replace(/\s*\d{4}-\d\d-\d\d \d\d:\d\d:\d\d\.\d+\s*$/, '').trim();
      const answers = !!(await getJson(HTTP, '/api/state'));
      check(answers && /Ortoo itself was started again; what is named above was still running\.$/.test(refusal),
        `Ortoo answers again, and the refusal's last line (orange4 b): "Ortoo itself was started again; what is named above was still running." (answers: ${answers}) (${JSON.stringify(refusal.slice(-170))})`);
      await runPs1(path.join(IN.app, 'bin', 'ortoo-stop.ps1'), ['-Quiet'], { ORTOO_SETTINGS: path.join(IN.data, 'settings.json') });
      killUnder(IN.app);
      st.rig && st.rig.close();
    }
    check(r.code === 7, `Setup exit 7, refused before installing (${r.code})`);
    check(/ortoo-stop\.ps1 -Quiet: exit 0/.test(setupLog) && /ortoo-install\.ps1 -Check\b[^\r\n]*: exit 2/.test(setupLog) && /^.*Refused: Ortoo is still running/m.test(setupLog), 'Setup log: Stop exit 0, then -Check exit 2, refused with "Ortoo is still running"');
    check(JSON.stringify(treeHashes(IN.app)) === JSON.stringify(appBefore), '{app} unchanged');
    check(JSON.stringify(fs.readdirSync(path.join(IN.data, 'backups')).sort()) === JSON.stringify(bkBefore), 'no backup made');
    check(alive(p.pid), 'the bundle\'s program left running');
    try { p.kill(); } catch { /* gone */ }
    await sleep(800);
    fs.rmSync(bnode, { force: true });
  });

  await scenario('update-killed-restart', 'small item 6: the installed Stop only ended something by force (a "modem" in run.json that ignores its Ctrl+C, killed after 5 s; nothing else running): that counts as stopped, so when the update then does not finish (the copy fault) Setup starts the old Ortoo again', async () => {
    if (!IN.installed || !IN.b) throw new Skip('nothing installed, or no build b (install / update did not run)');
    // The test station (VB-Cable, the fake rigctld), stopped again here: its rig stays up for the
    // restart; nothing of it runs when Setup's Stop looks.
    const st = await stationBefore();
    if (!st) throw new Skip('no test station (VB-Cable): the restart cannot be checked');
    cleanups.push(async () => { await runPs1(path.join(IN.app, 'bin', 'ortoo-stop.ps1'), ['-Quiet'], { ORTOO_SETTINGS: path.join(IN.data, 'settings.json') }); killUnder(IN.app); });
    const s0 = await runPs1(path.join(IN.app, 'bin', 'ortoo-stop.ps1'), ['-Quiet'], { ORTOO_SETTINGS: path.join(IN.data, 'settings.json') });
    check(s0.code === 0 && !(await getJson(HTTP, '/api/state')), `the station stopped before the update (exit ${s0.code})`);
    const s = launchIgnoringConsole('killed-restart');
    writeRunJsonModem(s.pid, s.exe, s.started);
    const log = path.join(IN.root, 'setup-killed-restart.log');
    const r = await runSetup(IN.b.setup, setupArgs(log), { ORTOO_TEST_FAIL_COPY: '1' });
    const setupLog = readText(log) || '';
    const stopLines = setupLog.split(/\r?\n/).filter((l) => /(ortoo|modem) pid \d+ /.test(l)).map((l) => l.replace(/^.*?((ortoo|modem) pid )/, '$1').trim());
    check(/ortoo-stop\.ps1 -Quiet: exit 1/.test(setupLog) && stopLines.length > 0 && stopLines.every((l) => /: killed/.test(l) && !/; exited/.test(l)),
      `Setup log: Stop exit 1, its only lines "...: killed" (${JSON.stringify(stopLines)})`);
    check(r.code !== 0 && /test fault: the copy stopped/.test(setupLog), `the update did not finish (the copy fault) (exit ${r.code})`);
    const state = await getJson(HTTP, '/api/state');
    check(/Starting the old Ortoo again/.test(setupLog) && /Ortoo was started again\./.test(setupLog) && !!state,
      `Setup started the old Ortoo again, and it answers (logged: ${/Starting the old Ortoo again/.test(setupLog)}; answers: ${!!state})`);
    const r2 = await runPs1(path.join(IN.app, 'bin', 'ortoo-stop.ps1'), ['-Quiet'], { ORTOO_SETTINGS: path.join(IN.data, 'settings.json') });
    check(r2.code === 0, `it stops again (exit ${r2.code})`);
    st.rig && st.rig.close();
    check(noStage(), 'no .new or .old left');
    check(sameReal(), 'nothing of a real Ortoo touched');
  });

  await scenario('update-forced', 'the installed Stop exits 1 (a "modem" in run.json that ignores its Ctrl+C is ended by force after 5 s): Setup goes on with the update (the "Continue?" question, default Yes when silent), Stop\'s PTT warning in the Setup log', async () => {
    if (!IN.installed || !IN.b) throw new Skip('nothing installed, or no build b (install / update did not run)');
    const s = launchIgnoringConsole('forced-update');
    writeRunJsonModem(s.pid, s.exe, s.started);
    const bkBefore = fs.readdirSync(path.join(IN.data, 'backups')).length;
    const log = path.join(IN.root, 'setup-forced.log');
    const r = await runSetup(IN.b.setup, setupArgs(log));
    const setupLog = readText(log) || '';
    check(r.code === 0, `Setup exit 0: the update went on (${r.code})`);
    check(/ortoo-stop\.ps1 -Quiet: exit 1/.test(setupLog) && /killed|ended by force/i.test(setupLog) && /PTT/.test(setupLog), 'Setup log: Stop exit 1, the "modem" ended by force, with the PTT warning');
    check(Number(readText(s.mark)) > 0 && !alive(s.pid), 'the "modem" got the Ctrl+C, ignored it, and was ended by force');
    check(/^SUMMARY: .*modem had to be ended by force/m.test(readText(path.join(IN.data, 'stop.log')) || ''), 'the installed Stop wrote its summary to <data>\\stop.log (the box points there)');
    check(stopBoxLogged(setupLog), 'Setup log: the "Continue with the update?" box (suppressed, logged) shows Stop\'s summary and "Details: <data>\\stop.log" (StopText)');
    check(fs.readdirSync(path.join(IN.data, 'backups')).length > bkBefore || /backup/i.test(setupLog), 'the update made its backups');
    check(regValues(TEST_KEY).DisplayVersion === IN.b.version && fs.existsSync(path.join(IN.app, 'bin', 'ortoo-stop.ps1')), 'build b installed');
  });


  // Update stage 3: Help > Check for updates..., Install, end to end with the real Setup. The fake
  // GitHub (tools\update\fake-github.js, 127.0.0.1) serves build b's Setup.exe as release 0.1.2 with its
  // real SHA-256; the installed test build acts as 0.1.1 (ORTOO_UPDATE_AS a=0.1.1,b=0.1.2) and runs its
  // real launcher (ORTOO_UPDATE_REAL_SETUP=1: test builds only). Nothing reaches the real GitHub.
  const e2eEnv = () => ({ ORTOO_UPDATE_API: `http://127.0.0.1:${GH}`, ORTOO_UPDATE_AS: `${labelOf(IN.a.version)}=0.1.1,${labelOf(IN.b.version)}=0.1.2`, ORTOO_UPDATE_REAL_SETUP: '1' });
  const postJson = (p, body) => new Promise((resolve) => {
    const data = JSON.stringify(body || {});
    const req = http.request({ host: '127.0.0.1', port: HTTP, path: p, method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) }, timeout: 30000 }, (res) => {
      let t = '';
      res.on('data', (c) => { t += c; });
      res.on('end', () => { let j = null; try { j = JSON.parse(t); } catch { /* not JSON */ } resolve({ status: res.statusCode, json: j, text: t }); });
    });
    req.on('timeout', () => req.destroy());
    req.on('error', (e) => resolve({ status: 0, json: null, text: e.message }));
    req.end(data);
  });
  // node.exe and vardefm.exe processes of the test install.
  const runningOf = () => {
    const d = IN.app.replace(/'/g, "''");
    const t = runPs1Text(`@(Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith('${d}\\', [StringComparison]::OrdinalIgnoreCase) } | ForEach-Object { $_.Name }) -join ','`);
    const names = t.trim().split(',').filter(Boolean).map((n) => n.toLowerCase());
    return { node: names.filter((n) => n === 'node.exe').length, modem: names.filter((n) => n === 'vardefm.exe').length };
  };
  const launcherRuns = () => {
    const t = runPs1Text("@(Get-CimInstance Win32_Process -Filter \"Name='powershell.exe'\" | Where-Object { $_.CommandLine -match 'ortoo-update\\.ps1' } | ForEach-Object ProcessId) -join ','");
    return t.trim().split(',').filter(Boolean).length;
  };
  const logLines = (st) => ((st && st.log) || []).map((l) => l.text);
  // The launcher gone (it runs Start synchronously, which waits for Ortoo and the modem): up to 30 s.
  const launcherGone = async () => { for (let i = 0; i < 60; i++) { if (launcherRuns() === 0) return 0; await sleep(500); } return launcherRuns(); };
  // (stage 3 review 1) what the update starts outside the test install's folder: the launcher
  // (<data>\updates\ortoo-update.ps1), Setup (<data>\updates\*.exe) and Setup's own children (setup.tmp
  // in %TEMP%): ended at the end of a scenario, before killUnder, so a late one starts no stray Ortoo.
  const killUpdate = () => {
    const u = path.join(IN.data, 'updates').replace(/'/g, "''");
    const t = runPs1Text(`$all = @(Get-CimInstance Win32_Process); $own = @($all | Where-Object { ($_.Name -eq 'powershell.exe' -and $_.CommandLine -and $_.CommandLine.IndexOf('${u}\\ortoo-update.ps1', [StringComparison]::OrdinalIgnoreCase) -ge 0) -or ($_.ExecutablePath -and $_.ExecutablePath.StartsWith('${u}\\', [StringComparison]::OrdinalIgnoreCase)) }); $ids = @($own | ForEach-Object ProcessId); $kids = @($all | Where-Object { $ids -contains $_.ParentProcessId } | ForEach-Object ProcessId); @($ids + $kids) -join ','`);
    for (const pid of t.trim().split(',').filter(Boolean).map(Number)) { try { process.kill(pid); } catch { /* gone */ } }
  };
  // Starts Install of version v on the running test station; resolves when its Ortoo (old or new) answers
  // again with a new pid in run.json, and lineRe is in its messages.
  const installAndWait = async (v, oldPid, lineRe) => {
    const c = await postJson('/api/update/check', {});
    const latest = c.json && c.json.update && c.json.update.latest;
    check(c.status === 200 && latest && latest.version === v && latest.newer, `the check finds ${v} (${c.status} ${c.text.slice(0, 160)})`);
    const r = await postJson('/api/update/install', { version: v });
    check(r.status === 202, `Install ${v}: 202 (${r.status} ${r.text.slice(0, 200)})`);
    if (r.status !== 202) return null;
    let st = null; let pid = null;
    for (let i = 0; i < 480; i++) { // up to 4 min
      await sleep(500);
      let run = null;
      try { run = JSON.parse(readText(path.join(IN.data, 'run.json'))); } catch { /* none now */ }
      pid = run && run.ortoo && run.ortoo.pid;
      if (!pid || pid === oldPid) continue;
      st = await getJson(HTTP, '/api/state');
      if (st && logLines(st).some((l) => lineRe.test(l))) break;
      st = null;
    }
    return st ? { st, pid } : null;
  };

  await scenario('update-e2e', 'update stage 3: Install in the running test build a (Help > Check for updates..., the API as the page uses it) with the real launcher and the real Setup of build b from the fake GitHub: b installed (version.txt, the uninstall entry), b\'s Ortoo answering, "Updated to Ortoo 0.1.2.", backups made, exactly one Ortoo', async () => {
    // Builds a and b (made here when install / update did not run), build a installed again (the
    // scenarios before leave b; a first install migrates the fake bundle's settings), the station stopped.
    if (!buildA()) return;
    if (!IN.b) {
      IN.b = buildSetup('b');
      check(IN.b && fs.existsSync(IN.b.setup), `test build b: ${IN.b ? path.basename(IN.b.setup) : 'failed'}`);
      if (!IN.b) return;
    }
    makeBundle();
    let r = await runSetup(IN.a.setup, setupArgs(path.join(IN.root, 'setup-e2e-a.log')));
    check(r.code === 0 && (readText(path.join(IN.app, 'version.txt')) || '').startsWith(`Ortoo ${IN.a.version} `), `build a installed again (exit ${r.code})`);
    IN.installed = fs.existsSync(path.join(IN.app, 'unins000.exe'));
    if (!IN.installed) return;
    const setupBytes = fs.readFileSync(IN.b.setup);
    const sha = crypto.createHash('sha256').update(setupBytes).digest('hex');
    const gh = await fakeGitHub(GH);
    cleanups.push(async () => gh.close());
    cleanups.push(async () => killUpdate());
    gh.reply = { status: 200, json: release('0.1.2', { base: `http://127.0.0.1:${GH}`, asset: { size: setupBytes.length, digest: `sha256:${sha}` } }) };
    gh.download = { bytes: setupBytes };
    try {
      const bk = path.join(IN.data, 'backups');
      const bksBefore = fs.existsSync(bk) ? fs.readdirSync(bk) : [];
      fs.rmSync(path.join(bk, `app-${IN.a.version}`), { recursive: true, force: true });
      const st = await startInstalled(e2eEnv());
      check(st.started, `build a runs, acting as 0.1.1 (${st.why || 'ok'})`);
      if (!st.started) return;
      const info = await getJson(HTTP, '/api/update');
      check(info && info.allowed && info.current === '0.1.1', `offered, current 0.1.1 (${JSON.stringify(info)})`);
      const done = await installAndWait('0.1.2', st.ortooPid, /^Updated to Ortoo 0\.1\.2\.$/);
      check(!!done, `b's Ortoo answers with a new pid and "Updated to Ortoo 0.1.2." in its messages (${done ? done.pid : 'not within 4 min'})`);
      const upd = path.join(IN.data, 'updates');
      check((readText(path.join(IN.app, 'version.txt')) || '').startsWith(`Ortoo ${IN.b.version} `), `version.txt: build b (${(readText(path.join(IN.app, 'version.txt')) || '').split(/\r?\n/)[0]})`);
      check(regValues(TEST_KEY).DisplayVersion === IN.b.version, `the uninstall entry says build b (${regValues(TEST_KEY).DisplayVersion})`);
      const info2 = await getJson(HTTP, '/api/update');
      check(info2 && info2.current === '0.1.2', `the Ortoo answering is b (current ${info2 && info2.current})`);
      const bks = fs.existsSync(bk) ? fs.readdirSync(bk) : [];
      check(bks.includes(`app-${IN.a.version}`) && bks.some((n) => !bksBefore.includes(n) && n.startsWith('data-') && n.endsWith(`-before-${IN.b.version}`)),
        `backups: app-${IN.a.version} and a new data-<time>-before-${IN.b.version} (${JSON.stringify(bks)})`);
      check(fs.existsSync(path.join(upd, 'Ortoo-0.1.2-Setup.exe')) && sha256(path.join(upd, 'Ortoo-0.1.2-Setup.exe')) === sha, 'the downloaded Setup.exe kept in <data>\\updates, its SHA-256 the build\'s');
      const slog = readText(path.join(upd, 'setup-0.1.2.log')) || '';
      check(/Data folder: .*data/.test(slog) && slog.includes(`Data folder: ${IN.data}`), `Setup's log in <data>\\updates, on this data folder (/DATADIR) (${(/Data folder: [^\r\n]*/.exec(slog) || ['none'])[0]})`);
      check(!fs.existsSync(path.join(upd, 'result.json')) && !fs.existsSync(path.join(upd, 'pending.json')), 'result.json and pending.json gone (read)');
      const left = await launcherGone();
      await sleep(2000);
      const n = runningOf();
      check(n.node === 1 && n.modem === 1 && left === 0, `exactly one Ortoo: ${n.node} node.exe, ${n.modem} vardefm.exe of the test install; the launcher gone within 30 s (${left} left)`);
      const ul = (readText(path.join(upd, 'update.log')) || '').trim().split(/\r?\n/).slice(-2).map((l) => l.replace(/^\S+ /, ''));
      check(ul[0] === 'update to 0.1.2: Setup exit 0' && /^update to 0\.1\.2: (no Ortoo running|pid \d+ is not an Ortoo running): Ortoo started$/.test(ul[1] || ''), `the launcher's update.log: Setup exit 0, it started Ortoo (${JSON.stringify(ul)})`);
      check(gh.requests.some((q) => q.path === '/repos/ar3077/Ortoo/releases/latest') && gh.requests.some((q) => /^\/cdn\//.test(q.path)), 'the check and the download went to the fake GitHub');
      r = await runPs1(path.join(IN.app, 'bin', 'ortoo-stop.ps1'), ['-Quiet'], { ORTOO_SETTINGS: path.join(IN.data, 'settings.json') });
      check(r.code === 0, `b's Stop: exit 0 (${r.code})`);
      st.rig && st.rig.close();
    } finally {
      killUpdate();
      await gh.close();
    }
    check(sameReal(), 'nothing of a real Ortoo touched');
  });

  await scenario('update-e2e-held', 'update stage 3: the same with a file of {app} held open (the swap fails): Setup undoes the update and starts the old Ortoo again; its line "The update to 0.1.3 did not finish. ... is as it was."; exactly one Ortoo; version.txt unchanged', async () => {
    if (!IN.installed || !IN.b) throw new Skip('nothing installed, or no build b (install / update did not run)');
    if (!(readText(path.join(IN.app, 'version.txt')) || '').startsWith(`Ortoo ${IN.b.version} `)) throw new Skip('build b is not installed (update-e2e did not finish)');
    const setupBytes = fs.readFileSync(IN.b.setup);
    const sha = crypto.createHash('sha256').update(setupBytes).digest('hex');
    const gh = await fakeGitHub(GH);
    cleanups.push(async () => gh.close());
    cleanups.push(async () => killUpdate());
    gh.reply = { status: 200, json: release('0.1.3', { base: `http://127.0.0.1:${GH}`, asset: { size: setupBytes.length, digest: `sha256:${sha}` } }) };
    gh.download = { bytes: setupBytes };
    let lock = null;
    try {
      const st = await startInstalled(e2eEnv());
      check(st.started, `build b runs, acting as 0.1.2 (${st.why || 'ok'})`);
      if (!st.started) return;
      const before = treeHashes(IN.app);
      lock = await lockNoShare(path.join(IN.app, 'bin', 'ortoo-start.ps1'));
      const log = path.join(IN.data, 'updates', 'setup-0.1.3.log');
      const line = `The update to 0.1.3 did not finish. Ortoo 0.1.2 is as it was. Setup's log: ${log}`;
      const done = await installAndWait('0.1.3', st.ortooPid, /^(The update to 0\.1\.3|Setup ended with code|Setup refused the update)/);
      await lock.release();
      lock = null;
      const lines = done ? logLines(done.st).filter((l) => /0\.1\.3|Setup/.test(l)) : [];
      check(done && lines.includes(line), `the old Ortoo answers again (new pid ${done ? done.pid : '-'}) with "${line}" (${JSON.stringify(lines)})`);
      const slog = readText(log) || '';
      check(/Starting the old Ortoo again/.test(slog), 'Setup\'s log: it started the old Ortoo again');
      const left = await launcherGone(); // the launcher: Setup's exit, result.json, no second Start
      await sleep(2000);
      const n = runningOf();
      check(n.node === 1 && n.modem === 1 && left === 0, `exactly one Ortoo: ${n.node} node.exe, ${n.modem} vardefm.exe; the launcher gone within 30 s (${left} left)`);
      const ul = (readText(path.join(IN.data, 'updates', 'update.log')) || '').trim().split(/\r?\n/).slice(-2).map((l) => l.replace(/^\S+ /, ''));
      check(ul[0] === 'update to 0.1.3: Setup exit 5' && ul[1] === `update to 0.1.3: Ortoo runs on this data folder (pid ${done && done.pid}): not started`,
        `the launcher's update.log: Setup exit 5; the old Ortoo (pid ${done && done.pid}) runs: not started (${JSON.stringify(ul)})`);
      const after = treeHashes(IN.app);
      const diff = Object.keys({ ...before, ...after }).filter((k) => before[k] !== after[k]);
      check(diff.length === 0 && (readText(path.join(IN.app, 'version.txt')) || '').startsWith(`Ortoo ${IN.b.version} `), `{app} as before, version.txt build b (${diff.length ? JSON.stringify(diff.slice(0, 6)) : 'no difference'})`);
      check(!fs.existsSync(path.join(IN.data, 'updates', 'result.json')) && !fs.existsSync(path.join(IN.data, 'updates', 'pending.json')), 'result.json and pending.json gone (read)');
      const r = await runPs1(path.join(IN.app, 'bin', 'ortoo-stop.ps1'), ['-Quiet'], { ORTOO_SETTINGS: path.join(IN.data, 'settings.json') });
      check(r.code === 0, `its Stop: exit 0 (${r.code})`);
      st.rig && st.rig.close();
    } finally {
      if (lock) await lock.release();
      killUpdate();
      await gh.close();
    }
    check(sameReal(), 'nothing of a real Ortoo touched');
  });

  await scenario('update-hand', 'the by-hand check\'s helpers on this PC: build a installed over b (as over new13 on the Go Box); tools\\update\\serve-fake.js serves build b\'s Setup.exe as 0.1.2 and prints each request; tools\\update\\hand-start.ps1 (the test install found through its uninstall entry) starts a; Install: b installed and started, "Updated to Ortoo 0.1.2.", one Ortoo', async () => {
    if (!IN.installed || !IN.b) throw new Skip('nothing installed, or no build b (install / update did not run)');
    let r = await runSetup(IN.a.setup, setupArgs(path.join(IN.root, 'setup-hand-a.log')));
    check(r.code === 0 && (readText(path.join(IN.app, 'version.txt')) || '').startsWith(`Ortoo ${IN.a.version} `), `build a installed over b (exit ${r.code})`);
    const serveFake = path.join(REPO, 'tools', 'update', 'serve-fake.js');
    const handStart = path.join(REPO, 'tools', 'update', 'hand-start.ps1');
    check(fs.existsSync(serveFake) && fs.existsSync(handStart), 'tools\\update\\serve-fake.js and hand-start.ps1 are there');
    if (!fs.existsSync(serveFake) || !fs.existsSync(handStart)) return;
    let printed = '';
    const fake = spawn(process.execPath, [serveFake, '--setup', IN.b.setup, '--version', '0.1.2', '--port', String(GH)], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    fake.stdout.on('data', (d) => { printed += d; });
    fake.stderr.on('data', (d) => { printed += d; });
    cleanups.push(async () => { try { fake.kill(); } catch { /* gone */ } });
    cleanups.push(async () => killUpdate());
    for (let i = 0; i < 40 && !/listening/i.test(printed); i++) await sleep(250);
    check(/listening on http:\/\/127\.0\.0\.1:3561/i.test(printed) && printed.includes(sha256(IN.b.setup)), `serve-fake.js: listening on 127.0.0.1:${GH}, the Setup.exe's SHA-256 shown (${JSON.stringify(printed.trim().split(/\r?\n/).slice(0, 3))})`);
    try {
      // The station as startInstalled sets it up (VB-Cable, PTT through the fake rigctld); then hand-start.ps1.
      for (const pt of [HTTP, CMD, CMD + 1, KISS, RIG]) if (!(await portFree(pt))) throw new Error(`port ${pt} is in use`);
      const dev = testDevices(path.join(IN.app, 'modem', 'vardefm.exe'));
      fs.writeFileSync(path.join(IN.data, 'station.json'), JSON.stringify({ version: 1, ...dev, ptt: `rigctld:127.0.0.1:${RIG}`, txDelay: 0.25, mode: 'narrow', cmdPort: CMD, kissPort: KISS, extraArgs: [] }, null, 2));
      const rig = fakeRigctld(RIG);
      cleanups.push(async () => killUnder(IN.app));
      r = await runPs1(handStart, ['-NoBrowser', '-Api', `http://127.0.0.1:${GH}`]);
      say(r.text);
      let run = null;
      try { run = JSON.parse(readText(path.join(IN.data, 'run.json'))); } catch { /* below */ }
      const pid = run && run.ortoo && run.ortoo.pid;
      check(r.code === 0 && pid, `hand-start.ps1: exit 0, Ortoo started (${r.code}, pid ${pid})`);
      if (!pid) return;
      let info = null;
      for (let i = 0; i < 40 && !(info && info.current); i++) { info = await getJson(HTTP, '/api/update'); await sleep(250); }
      check(info && info.allowed && info.current === '0.1.1', `build a acts as 0.1.1, offered (${JSON.stringify(info)})`);
      // No Setup.exe left in updates\ by an earlier scenario (update-e2e serves the same build b as
      // 0.1.2: Ortoo would use that verified file as is): the download must come from serve-fake.
      const upd = path.join(IN.data, 'updates');
      const stale = (fs.existsSync(upd) ? fs.readdirSync(upd) : []).filter((f) => /^Ortoo-.*-Setup\.exe$|\.part$/i.test(f));
      for (const f of stale) fs.rmSync(path.join(upd, f), { force: true });
      const leftOver = (fs.existsSync(upd) ? fs.readdirSync(upd) : []).filter((f) => /^Ortoo-.*-Setup\.exe$|\.part$/i.test(f));
      check(leftOver.length === 0, `updates\\ holds no Ortoo-*-Setup.exe or *.part before Install (deleted: ${JSON.stringify(stale)}; left: ${JSON.stringify(leftOver)})`);
      const done = await installAndWait('0.1.2', pid, /^Updated to Ortoo 0\.1\.2\.$/);
      check(!!done, `b's Ortoo answers with "Updated to Ortoo 0.1.2." (${done ? done.pid : 'not within 4 min'})`);
      check((readText(path.join(IN.app, 'version.txt')) || '').startsWith(`Ortoo ${IN.b.version} `), 'version.txt: build b');
      const left = await launcherGone();
      await sleep(2000);
      const n = runningOf();
      check(n.node === 1 && n.modem === 1 && left === 0, `exactly one Ortoo (${n.node} node.exe, ${n.modem} vardefm.exe; ${left} launcher left)`);
      check(/GET \/repos\/ar3077\/Ortoo\/releases\/latest -> 200/.test(printed) && /GET \/ar3077\/Ortoo\/releases\/download\/v0\.1\.2\/Ortoo-0\.1\.2-Setup\.exe -> 302/.test(printed) && /GET \/cdn\/v0\.1\.2\/Ortoo-0\.1\.2-Setup\.exe -> 200/.test(printed),
        `serve-fake.js printed each request: the check (200), the download (302), its redirect (200) (${JSON.stringify(printed.trim().split(/\r?\n/).slice(-4))})`);
      r = await runPs1(path.join(IN.app, 'bin', 'ortoo-stop.ps1'), ['-Quiet'], { ORTOO_SETTINGS: path.join(IN.data, 'settings.json') });
      check(r.code === 0, `b's Stop: exit 0 (${r.code})`);
      rig.close();
    } finally {
      killUpdate();
      try { fake.kill(); } catch { /* gone */ }
    }
    check(sameReal(), 'nothing of a real Ortoo touched');
  });

  await scenario('desktop-tasks', 'the desktop box unticked in an update: both desktop shortcuts (Start, Stop) removed, the Start menu group kept; ticked again: both back with their scripts; one checkbox for both', async () => {
    if (!IN.installed || !IN.b || !IN.psLink) throw new Skip('nothing installed, or no build b (install / update did not run)');
    const tasks = ((readText(ISS) || '').split(/^\[Tasks\]\s*$/m)[1] || '').split(/^\[/m)[0].split(/\r?\n/).filter((l) => /^Name:/.test(l));
    check(tasks.length === 1 && /^Name: desktopicon; Description: "Desktop shortcuts to start and stop Ortoo"; /.test(tasks[0]), `ortoo.iss [Tasks]: one box (${tasks.join(' | ')})`);
    const desk = () => { const d = shortcutsOf(DESKTOP); return { start: d[`${TEST_DESKTOP}.lnk`], stop: d[`${TEST_DESKTOP_STOP}.lnk`] }; };
    let r = await runSetup(IN.b.setup, [...setupArgs(path.join(IN.root, 'setup-untick.log')), '/MERGETASKS=!desktopicon']);
    let d = desk();
    check(r.code === 0 && !d.start && !d.stop, `unticked: Setup exit ${r.code}; desktop "${TEST_DESKTOP}" ${d.start ? 'still there' : 'gone'}, "${TEST_DESKTOP_STOP}" ${d.stop ? 'still there' : 'gone'}`);
    check(fs.existsSync(path.join(START_MENU, TEST_GROUP, 'Stop Ortoo.lnk')) && fs.existsSync(path.join(START_MENU, TEST_GROUP, 'Start Ortoo.lnk')), 'the Start menu group keeps Start / Stop Ortoo');
    r = await runSetup(IN.b.setup, [...setupArgs(path.join(IN.root, 'setup-retick.log')), '/MERGETASKS=desktopicon']);
    d = desk();
    check(r.code === 0 && IN.psLink(d.start, 'ortoo-start.ps1') && IN.psLink(d.stop, 'ortoo-stop.ps1'), `ticked again: Setup exit ${r.code}; both back with their scripts (${d.start ? 'start' : '-'} / ${d.stop ? 'stop' : '-'})`);
    check(sameReal(), 'nothing of a real Ortoo touched');
  });

  await scenario('uninstall-refused', 'the installed Stop exits 2 (a "modem" in run.json the Ctrl+C cannot reach): the uninstall is cancelled; {app}, the entry and the shortcuts kept, the "modem" left running', async () => {
    if (!IN.installed) throw new Skip('nothing installed');
    const s = launchUnreachable('uninstall-refused');
    await sleep(500);
    writeRunJsonModem(s.pid, process.execPath);
    const log = path.join(IN.root, 'uninstall-refused.log');
    const seen = await uninstallExpectCancel(IN.app, log, /Uninstall cancelled/);
    const ulog = readText(log) || '';
    check(seen, 'uninstall log: "Uninstall cancelled: Ortoo could not be stopped."');
    check(/could not be sent/.test(ulog), 'uninstall log: Stop\'s report');
    check(fs.existsSync(path.join(IN.app, 'unins000.exe')) && fs.existsSync(path.join(IN.app, 'bin', 'ortoo-stop.ps1')), '{app} kept');
    check(regValues(TEST_KEY).DisplayName === 'Ortoo Test' && fs.existsSync(path.join(START_MENU, TEST_GROUP)), 'the uninstall entry and the Start menu group kept');
    check(alive(s.pid) && !fs.existsSync(s.mark), 'the "modem" left running');
    try { process.kill(s.pid); } catch { /* gone */ }
    fs.rmSync(path.join(IN.data, 'run.json'), { force: true });
  });

  await scenario('uninstall', 'unins000.exe /VERYSILENT while the test station runs: Stop first (both by Ctrl+C, T 0 last); {app}, the shortcuts and the HKCU entry gone; the data folder (with backups), Received and the fake bundle kept', async () => {
    if (!IN.installed) throw new Skip('nothing installed');
    let st = null;
    try { st = await startInstalled(); } catch (err) { if (!(err instanceof Skip)) throw err; out(`   (no station: ${err.message})`); }
    if (st) check(st.started, `the test station runs (${st.why || 'ok'})`);
    // what the running station writes (logs, run.json, port.txt, settings.json's lastModem) is left out
    const steady = (h) => Object.fromEntries(Object.entries(h).filter(([k]) => !/^(logs\/|ortoo-debug\.log|run\.json$|port\.txt$|settings\.json$|stop\.log$)/.test(k))); // stop.log: the uninstaller's Stop appends to it (orange 3)
    const dataBefore = steady(treeHashes(IN.data));
    const bundleBefore = treeHashes(IN.bundle);
    const recBefore = treeHashes(IN.received);
    const log = path.join(IN.root, 'uninstall.log');
    const t = Date.now();
    const done = await uninstallTest(IN.app, log);
    check(done, 'the uninstaller finished');
    if (st) {
      const ulog = readText(log) || '';
      check(!alive(st.ortooPid) && !alive(st.modemPid), 'the station is stopped');
      check(/ortoo pid \d+ .*Ctrl\+C sent; exited/.test(ulog) && /modem pid \d+ .*Ctrl\+C sent; exited/.test(ulog) && !/killed|ended by force/i.test(ulog), 'uninstall log: Stop stopped both by Ctrl+C, nothing killed');
      const cmds = st.rig.cmds();
      check(cmds.length > 0 && cmds[cmds.length - 1].line === 'T 0' && cmds[cmds.length - 1].at >= t, 'the modem released PTT itself: T 0 last, after the uninstall began');
      st.rig.close();
    }
    const left = treeHashes(IN.app);
    check(Object.keys(left).length === 0, `{app} empty or gone (${JSON.stringify(Object.keys(left).slice(0, 5))})`);
    check(!fs.existsSync(path.join(START_MENU, TEST_GROUP)) && !fs.existsSync(path.join(DESKTOP, `${TEST_DESKTOP}.lnk`)) && !fs.existsSync(path.join(DESKTOP, `${TEST_DESKTOP_STOP}.lnk`)),
      `the Start menu group and both desktop shortcuts ("${TEST_DESKTOP}", "${TEST_DESKTOP_STOP}") gone`);
    check(Object.keys(regValues(TEST_KEY)).length === 0, 'the HKCU uninstall entry gone');
    check(JSON.stringify(steady(treeHashes(IN.data))) === JSON.stringify(dataBefore) && fs.existsSync(path.join(IN.data, 'settings.json')), 'the data folder kept as it was (a silent uninstall never deletes it)');
    check(JSON.stringify(treeHashes(IN.bundle)) === JSON.stringify(bundleBefore) && JSON.stringify(treeHashes(IN.received)) === JSON.stringify(recBefore), 'the fake bundle and Received untouched');
    check(/ortoo-stop\.ps1 -Quiet: exit 0/.test(readText(log) || ''), 'uninstall log: Stop ran first (for this data folder), exit 0');
    IN.installed = false;
    check(sameReal(), 'nothing of a real Ortoo touched');
  });

  await scenario('uninstall-forced', 'build b installed again, then uninstalled while a "modem" in run.json ignores its Ctrl+C: Stop ends it by force (exit 1), the uninstall goes on, and Stop\'s report with the PTT warning is shown (logged as "Stop Ortoo had to end something by force")', async () => {
    if (!IN.b) throw new Skip('no build b (update did not run)');
    const log0 = path.join(IN.root, 'setup-reinstall.log');
    const r0 = await runSetup(IN.b.setup, setupArgs(log0));
    IN.installed = fs.existsSync(path.join(IN.app, 'unins000.exe'));
    check(r0.code === 0 && IN.installed, `build b installed again (${r0.code})`);
    if (!IN.installed) return;
    const s = launchIgnoringConsole('forced-uninstall');
    writeRunJsonModem(s.pid, s.exe, s.started);
    // orange3 I: a file of the user's in {app} (Setup /DIR= into a folder of theirs): kept, and the folder
    // kept with it is not reported as one that could not be removed.
    fs.writeFileSync(path.join(IN.app, 'my-notes.txt'), 'mine');
    const log = path.join(IN.root, 'uninstall-forced.log');
    const done = await uninstallTest(IN.app, log);
    for (let i = 0; i < 60 && !/Log closed\./.test(readText(log) || ''); i++) await sleep(500);
    const ulog = readText(log) || '';
    check(done && Object.keys(regValues(TEST_KEY)).length === 0, 'the uninstall went on: the entry gone');
    check(fs.existsSync(path.join(IN.app, 'my-notes.txt')) && !/could not be removed/.test(ulog), `a file of the user's in {app} kept, and nothing said about the folder (orange3 I) (${(ulog.match(/^.*could not be removed.*$/m) || ['nothing said'])[0].trim()})`);
    fs.rmSync(path.join(IN.app, 'my-notes.txt'), { force: true });
    check(/ortoo-stop\.ps1 -Quiet: exit 1/.test(ulog) && Number(readText(s.mark)) > 0 && !alive(s.pid), 'Stop exit 1: the "modem" got the Ctrl+C, ignored it, and was ended by force');
    check(/^.*Stop Ortoo had to end something by force/m.test(ulog) && /PTT/.test(ulog), 'uninstall log: "Stop Ortoo had to end something by force", with Stop\'s PTT warning (shown in a box when not silent)');
    check(stopBoxLogged(ulog), 'uninstall log: the "goes on" box (suppressed, logged) shows Stop\'s summary and "Details: <data>\\stop.log" (StopText)');
    IN.installed = false;
    check(sameReal(), 'nothing of a real Ortoo touched');
  });

  // (0.1.9 part 3, item 3) Stop exits 1 also when run.json could not be read (no modem found: one may still
  // run): nothing was ended by force, so the boxes must not say so.
  await scenario('unreadable-run', 'build b installed again; run.json not readable: Stop exits 1 with nothing ended by force; the update\'s box and the uninstall\'s box and log line say "Stop Ortoo could not tell whether the modem still runs:", not "had to end something by force"', async () => {
    if (!IN.b) throw new Skip('no build b (update did not run)');
    const runFile = path.join(IN.data, 'run.json');
    const r0 = await runSetup(IN.b.setup, setupArgs(path.join(IN.root, 'setup-unreadable0.log')));
    IN.installed = fs.existsSync(path.join(IN.app, 'unins000.exe'));
    check(r0.code === 0 && IN.installed, `build b installed again (${r0.code})`);
    if (!IN.installed) return;
    const heading = 'Stop Ortoo could not tell whether the modem still runs:';
    const lines = (t) => t.split(/\r?\n/).map((l) => l.replace(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d\.\d+\s+/, '').trim());
    // The update (its Stop is the installed one: build b's)
    fs.writeFileSync(runFile, '{ not json');
    const log1 = path.join(IN.root, 'setup-unreadable.log');
    const r1 = await runSetup(IN.b.setup, setupArgs(log1));
    const l1 = readText(log1) || '';
    check(r1.code === 0, `Setup exit 0: the update went on (${r1.code})`);
    check(/ortoo-stop\.ps1 -Quiet: exit 1/.test(l1) && /run\.json could not be read, so Stop cannot tell whether the modem still runs/.test(l1), 'Setup log: Stop exit 1, its summary says run.json could not be read');
    check(lines(l1).some((l) => l.includes(heading)) && !/had to end something by force/.test(l1),
      `the update's box: "${heading}", not "Stop Ortoo had to end something by force:" (${(l1.match(/^.*(could not tell whether|had to end something by force).*$/m) || ['neither'])[0].trim()})`);
    // The uninstall
    fs.writeFileSync(runFile, '{ not json');
    const log2 = path.join(IN.root, 'uninstall-unreadable.log');
    const done = await uninstallTest(IN.app, log2);
    for (let i = 0; i < 60 && !/Log closed\./.test(readText(log2) || ''); i++) await sleep(500);
    const l2 = readText(log2) || '';
    check(done && Object.keys(regValues(TEST_KEY)).length === 0, 'the uninstall went on: the entry gone');
    check(/ortoo-stop\.ps1 -Quiet: exit 1/.test(l2) && /run\.json could not be read, so Stop cannot tell whether the modem still runs/.test(l2), 'uninstall log: Stop exit 1, its summary says run.json could not be read');
    check(/Stop Ortoo could not tell whether the modem still runs; the uninstall goes on\./.test(l2) && lines(l2).some((l) => l.includes(heading)) && !/had to end something by force/.test(l2),
      `the uninstall's log line and box: "${heading}", not "had to end something by force" (${(l2.match(/^.*(could not tell whether|had to end something by force).*$/m) || ['neither'])[0].trim()})`);
    fs.rmSync(runFile, { force: true });
    IN.installed = false;
    check(sameReal(), 'nothing of a real Ortoo touched');
  });

  await scenario('uninstall-fresh-delete', 'orange3 K: a fresh install never started (no bundle), then an interactive uninstall (UI Automation) with "Also delete ...?" Yes: the data folder is deleted, no "does not look like an Ortoo data folder" box', async () => {
    if (!IN.b) throw new Skip('no build b (update did not run)');
    const data = path.join(IN.root, 'data-fresh');
    const noBundle = path.join(IN.root, 'no-bundle');
    fs.mkdirSync(noBundle, { recursive: true });
    // A first install, not an update (an update's backup would make backups\ in the new data folder).
    if (IN.installed) { await uninstallTest(IN.app, null); IN.installed = false; }
    check(!fs.existsSync(path.join(IN.app, 'unins000.exe')) && Object.keys(regValues(TEST_KEY)).length === 0, 'no test install before the fresh one');
    const r0 = await runSetup(IN.b.setup, ['/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART', `/DIR=${IN.app}`, `/DATADIR=${data}`, `/BUNDLE=${noBundle}`, `/LOG=${path.join(IN.root, 'setup-fresh.log')}`]);
    IN.installed = fs.existsSync(path.join(IN.app, 'unins000.exe'));
    check(r0.code === 0 && IN.installed && fs.existsSync(data) && !fs.existsSync(path.join(data, 'settings.json')) && !fs.existsSync(path.join(data, 'station.json')),
      `installed, never started: the data folder has no settings.json / station.json (${r0.code}; ${fs.existsSync(data) ? JSON.stringify(fs.readdirSync(data)) : 'none'})`);
    if (!IN.installed) return;
    const u = await uiaDrive(path.join(IN.app, 'unins000.exe'), [`/LOG=${path.join(IN.root, 'uninstall-fresh.log')}`], [
      { re: 'Uninstall Ortoo Test\\?', click: 'Yes' },
      { re: 'completely remove', click: 'Yes' },
      { re: 'Also delete your Ortoo settings', click: 'Yes' },
      { re: 'does not look like an Ortoo data folder', click: 'OK' },
      { re: 'successfully removed', click: 'OK' },
    ], { procRe: '^_iu' });
    IN.installed = fs.existsSync(path.join(IN.app, 'unins000.exe'));
    check(!u.timedOut && u.clicks.includes('Yes') && Object.keys(regValues(TEST_KEY)).length === 0, `uninstalled (the entry gone; clicked ${JSON.stringify(u.clicks)})`);
    check(!u.seen.some((t) => /does not look like an Ortoo data folder/.test(t)), 'no "does not look like an Ortoo data folder" box');
    check(!fs.existsSync(data), `the data folder deleted (${fs.existsSync(data) ? JSON.stringify(fs.readdirSync(data)) : 'gone'})`);
    check(sameReal(), 'nothing of a real Ortoo touched');
  });

  await scenario('uninstall-app-held', 'orange3 I: a program whose current folder is {app} (a window open in it) while uninstalling: {app} is left empty; the uninstaller retries, then names the folder it could not remove', async () => {
    if (!IN.b) throw new Skip('no build b (update did not run)');
    if (IN.installed) { await uninstallTest(IN.app, null); IN.installed = false; }
    const r0 = await runSetup(IN.b.setup, setupArgs(path.join(IN.root, 'setup-held.log')));
    IN.installed = fs.existsSync(path.join(IN.app, 'unins000.exe'));
    check(r0.code === 0 && IN.installed, `installed (${r0.code})`);
    if (!IN.installed) return;
    const holder = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { cwd: IN.app, stdio: 'ignore', windowsHide: true });
    cleanups.push(async () => { try { holder.kill(); } catch { /* gone */ } });
    await sleep(500);
    const log = path.join(IN.root, 'uninstall-held.log');
    const done = await uninstallTest(IN.app, log);
    IN.installed = false;
    // unins000.exe is gone before usPostUninstall runs: wait for the uninstaller's last log line.
    for (let i = 0; i < 60 && !/Log closed\./.test(readText(log) || ''); i++) await sleep(500);
    const ulog = readText(log) || '';
    const left = fs.existsSync(IN.app) ? fs.readdirSync(IN.app) : null;
    check(done && left && left.length === 0, `uninstalled; {app} left, empty (${JSON.stringify(left)})`);
    const said = ulog.split(/\r?\n/).find((l) => /could not be removed/.test(l)) || '';
    check(said.includes(IN.app) && /still uses it/.test(said), `the uninstaller names the folder it could not remove (${said.trim() || 'nothing said'})`);
    try { holder.kill(); } catch { /* gone */ }
    await sleep(800);
    try { fs.rmdirSync(IN.app); } catch { /* checked below */ }
    check(!fs.existsSync(IN.app), '{app} removable once the program is gone');
    check(sameReal(), 'nothing of a real Ortoo touched');
  });
}

// ------------------------------------------------------------------ installer helpers --
// A Setup / uninstall log in which a (suppressed) box showed StopText (Inno logs a box's text): a
// line "Details: <...>\stop.log" after a blank line that follows Stop's summary (not one of RunPs's
// "  | " output lines).
function stopBoxLogged(log) {
  const lines = log.split(/\r?\n/).map((l) => l.replace(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d\.\d+\s+/, '').trim()); // a box's later lines: indented, no time
  return lines.some((l, i) => /^Details: .*\\stop\.log$/.test(l) && i >= 2 && lines[i - 1] === '' &&
    /modem had to be ended by force/.test(lines[i - 2]) && !/^\s*\|/.test(lines[i - 2]));
}
// orange3 F: the text of Setup's own "Ortoo was not updated" box in a Setup log (a suppressed box is
// logged: its first line after the time, the later ones indented), its lines joined by spaces; or null.
function swapBox(log) {
  const lines = log.split(/\r?\n/).map((l) => l.replace(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d\.\d+\s+/, '').trim());
  const i = lines.findIndex((l) => /^(Message box[^:]*: )?Ortoo was not updated[:.] /.test(l));   // (".": no file named, orange4 c)
  if (i < 0) return null;
  const box = [];
  for (let j = i; j < lines.length && box.length < 12; j++) {
    box.push(lines[j].replace(/^Message box[^:]*: /, ''));
    if (/[Rr]un Setup again\.$/.test(lines[j])) break;
  }
  return box.filter(Boolean).join(' ');
}
const HTTP = 3551;
const CMD = 8351;
const KISS = 8153;
const RIG = 4551;
const GH = 3561;   // the fake GitHub (update stage 3)
const labelOf = (v) => (/\.([a-z0-9]{1,16})$/.exec(v) || [])[1];   // a test build's -TestLabel
const TEST_APPID = '8B79FD9B-CCD9-4BE4-9E1A-453C86CACD01';
const REAL_APPID = 'A068DDBA-5DC6-4E60-B0E1-BF25A089BDA4';
const UNINST = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall';
const TEST_KEY = `${UNINST}\\{${TEST_APPID}}_is1`;
const REAL_KEY = `${UNINST}\\{${REAL_APPID}}_is1`;
const TEST_GROUP = 'Ortoo Test';
const TEST_DESKTOP = 'Start Ortoo Test';
const TEST_DESKTOP_STOP = 'Stop Ortoo Test';
const cleanups = [];
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (err) { return err.code === 'EPERM'; } };

function runPs1Text(script) {
  const env = { ...process.env };
  delete env.PSModulePath;
  const utf8 = `[Console]::OutputEncoding = New-Object Text.UTF8Encoding $false\n${script}`;   // non-ASCII paths intact
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(utf8, 'utf16le').toString('base64')],
    { encoding: 'utf8', env, windowsHide: true, timeout: 120000 });
  return r.stdout || '';
}
// Async (never spawnSync while the fake rigctld must answer: it runs in this process's event loop).
function runAsync(exe, argv, env, timeoutMs) {
  return new Promise((resolve) => {
    const p = spawn(exe, argv, { env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let text = '';
    p.stdout.on('data', (d) => { text += d; });
    p.stderr.on('data', (d) => { text += d; });
    const timer = setTimeout(() => { try { p.kill(); } catch { /* gone */ } }, timeoutMs);
    p.on('exit', (code) => { clearTimeout(timer); resolve({ code, text }); });
    p.on('error', (err) => { clearTimeout(timer); resolve({ code: null, text: String(err) }); });
  });
}
function runPs1(file, argv, extraEnv = {}) {
  const env = { ...process.env, ...extraEnv };
  delete env.PSModulePath;
  delete env.ORTOO_NODE;
  delete env.ORTOO_VARDEFM;
  return runAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', file, ...argv], env, 180000);
}
const FOLDERS = (() => { try { return JSON.parse(runPs1Text("[pscustomobject]@{ p = [Environment]::GetFolderPath('Programs'); d = [Environment]::GetFolderPath('DesktopDirectory') } | ConvertTo-Json -Compress")); } catch { return { p: '', d: '' }; } })();
const START_MENU = FOLDERS.p;
const DESKTOP = FOLDERS.d;

// name -> { Target, Args, Dir, Icon, Style } for each .lnk in a folder
function shortcutsOf(dir) {
  if (!fs.existsSync(dir)) return {};
  const t = runPs1Text(`$sh = New-Object -ComObject WScript.Shell; @(Get-ChildItem -LiteralPath '${dir.replace(/'/g, "''")}' -Filter *.lnk | ForEach-Object { $l = $sh.CreateShortcut($_.FullName); [pscustomobject]@{ Name = $_.Name; Target = $l.TargetPath; Args = $l.Arguments; Dir = $l.WorkingDirectory; Icon = $l.IconLocation; Style = $l.WindowStyle } }) | ConvertTo-Json -Compress`);
  const o = {};
  try { for (const s of [].concat(JSON.parse(t) || [])) o[s.Name] = s; } catch { /* none */ }
  return o;
}

// The values of a registry key ({} if it does not exist).
// Through PowerShell (UTF-8 out): reg.exe writes the OEM code page, which garbles a non-ASCII path.
function regValues(key) {
  const k = key.replace(/^HKCU\\/, 'HKCU:\\').replace(/'/g, "''");
  const t = runPs1Text(`$k = Get-Item -LiteralPath '${k}' -ErrorAction SilentlyContinue; if ($k) { $o = [ordered]@{}; foreach ($n in $k.GetValueNames()) { $o[$n] = [string]$k.GetValue($n) }; [pscustomobject]$o | ConvertTo-Json -Compress }`);
  try { return JSON.parse(t) || {}; } catch { return {}; }
}

// Every file under a folder: relative path -> SHA-256.
function treeHashes(root) {
  const o = {};
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p); else o[path.relative(root, p).replace(/\\/g, '/')] = sha256(p);
    }
  };
  if (fs.existsSync(root)) walk(root);
  return o;
}

// What a real Ortoo has on this PC: must be the same at the end of every installer scenario.
function realState() {
  const la = process.env.LOCALAPPDATA || '';
  const list = (d) => { try { return fs.readdirSync(d).filter((n) => !/^ortoo-debug\.log/.test(n)).map((n) => { const s = fs.statSync(path.join(d, n)); return `${n} ${s.size} ${s.mtimeMs}`; }).sort().join('|'); } catch { return '(none)'; } };
  return JSON.stringify({
    data: list(path.join(la, 'Ortoo')), app: list(path.join(la, 'Programs', 'Ortoo')),
    bundle: list('C:\\OrtooBundle'), bundleOrtoo: list('C:\\OrtooBundle\\Ortoo'),
    group: list(path.join(START_MENU, 'Ortoo')), desk: fs.existsSync(path.join(DESKTOP, 'Start Ortoo.lnk')), deskStop: fs.existsSync(path.join(DESKTOP, 'Stop Ortoo.lnk')),
    key: regValues(REAL_KEY),
  });
}
let REAL_BEFORE = null;
const sameReal = () => realState() === REAL_BEFORE;

// A test build: build-installer.ps1 -Test -TestLabel <label> into <workdir>\build-<label>.
function buildSetup(label) {
  const wd = path.join(workdir, `build-${label}`);
  const r = runBuild(['-Test', '-TestLabel', label, '-WorkDir', wd]);
  if (r.code !== 0) { say(r.text); return null; }
  const outDir = path.join(wd, 'output');
  const exe = fs.readdirSync(outDir).find((n) => /^Ortoo-.*-Setup\.exe$/.test(n));
  if (!exe) return null;
  return { setup: path.join(outDir, exe), version: /^Ortoo-(.*)-Setup\.exe$/.exec(exe)[1], payload: path.join(wd, 'payload', 'files') };
}

async function runSetup(exe, argv, extraEnv = {}) {
  const r = await runAsync(exe, argv, { ...process.env, ...extraEnv }, 600000);
  out(`   ${path.basename(exe)} ${argv.filter((a) => /^\/(VERY|DIR|DATA|BUNDLE)/.test(a)).join(' ')}: exit ${r.code}`);
  return { code: r.code };
}

// orange3: an interactive Setup / uninstaller driven through UI Automation (tools\uia-drive.ps1, under
// PowerShell 7: see its header). rules: [{ re, click }]. Returns { seen: [window texts], clicks: [names],
// exit, timedOut }. Its windows show on the desktop for the while (no console).
const UIA_PS1 = path.join(REPO, 'tools', 'uia-drive.ps1');
const PWSH = (() => { const r = spawnSync('pwsh.exe', ['-NoProfile', '-Command', '$PSVersionTable.PSVersion.Major'], { encoding: 'utf8', windowsHide: true }); return r.status === 0 && Number(String(r.stdout).trim()) >= 7 ? 'pwsh.exe' : null; })();
function uiaDrive(exe, argv, rules, { procRe = '', timeoutS = 300 } = {}) {
  if (!PWSH) throw new Skip('no PowerShell 7 (pwsh.exe): the interactive installer is driven through it (tools\\uia-drive.ps1)');
  return new Promise((resolve) => {
    const p = spawn(PWSH, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', UIA_PS1, '-Exe', exe, '-ProcRe', procRe || '', '-TimeoutS', String(timeoutS)],
      { env: { ...process.env, OT_UIA_RULES: JSON.stringify(rules), OT_UIA_ARGS: JSON.stringify(argv) }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    cleanups.push(async () => { try { p.kill(); } catch { /* gone */ } });
    let buf = '';
    p.stdout.on('data', (d) => { buf += d; });
    p.stderr.on('data', (d) => { buf += d; });
    p.on('exit', () => {
      const res = { seen: [], clicks: [], errors: [], exit: null, timedOut: true };
      for (const l of buf.split(/\r?\n/)) {
        let o = null;
        try { o = JSON.parse(l); } catch { if (l.trim()) res.errors.push(l.trim()); continue; }
        if (o.seen !== undefined) res.seen.push(String(o.seen).replace(/\r/g, ''));
        else if (o.click !== undefined) res.clicks.push(o.click);
        else if (o.error !== undefined) res.errors.push(o.error);
        else if (o.done) { res.exit = o.exit; res.timedOut = o.timedOut; }
      }
      out(`   uia-drive ${path.basename(exe)}: ${res.seen.length} windows seen, clicked ${JSON.stringify(res.clicks)}, exit ${res.exit}${res.timedOut ? ', TIMED OUT' : ''}`);
      resolve(res);
    });
  });
}
// The wizard's pages up to Install (the licence accepted; any page with Next).
const WIZARD_RULES = [
  { re: 'I do not accept the agreement', click: ['I accept the agreement', 'Next'] },
  { re: 'Ready to Install', click: 'Install' },
  { re: '^Setup - Ortoo Test', click: 'Next' },
];

// The uninstaller (it copies itself to %TEMP% and returns at once): run, then wait until the entry is gone.
async function uninstallTest(app, log) {
  const un = path.join(app, 'unins000.exe');
  if (!fs.existsSync(un)) return Object.keys(regValues(TEST_KEY)).length === 0;
  spawnSync(un, ['/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART', ...(log ? [`/LOG=${log}`] : [])], { windowsHide: true, timeout: 120000 });
  for (let i = 0; i < 240; i++) {
    if (!fs.existsSync(un) && Object.keys(regValues(TEST_KEY)).length === 0) { await sleep(500); return true; }
    await sleep(500);
  }
  return false;
}

// Remove a test install, also one left by an earlier run that failed: its uninstaller (only if it is
// under the temp folder), then whatever is left of the entry, the group and the desktop shortcut.
async function cleanupTestInstall() {
  const reg = regValues(TEST_KEY);
  const loc = reg.InstallLocation ? path.resolve(reg.InstallLocation) : null;
  let leftAlone = false;
  for (const app of [loc, IN_APP()].filter(Boolean)) {
    if (!underTemp(app)) { out(`   (cleanup: ${app} is not under ${os.tmpdir()}: left alone, its uninstall entry too)`); leftAlone = true; continue; }
    killUnder(app);
    await uninstallTest(app, null);
  }
  if (!leftAlone && Object.keys(regValues(TEST_KEY)).length) spawnSync('reg.exe', ['delete', TEST_KEY, '/f'], { windowsHide: true });
  if (!START_MENU || !DESKTOP) throw new Error('the Start menu / desktop folders could not be read');
  fs.rmSync(path.join(START_MENU, TEST_GROUP), { recursive: true, force: true });
  fs.rmSync(path.join(DESKTOP, `${TEST_DESKTOP}.lnk`), { force: true });
  fs.rmSync(path.join(DESKTOP, `${TEST_DESKTOP_STOP}.lnk`), { force: true });
}
const underTemp = (p) => path.resolve(p).toLowerCase().startsWith(path.resolve(os.tmpdir()).toLowerCase() + path.sep);
const INST_ROOT = path.join(workdir, 'inst-Müller');
const IN_APP = () => path.join(INST_ROOT, 'app');

// End every process whose exe is under a folder (the test station of a test install), and every
// powershell.exe running a script from it: a modem window whose modem ended with an error waits for
// Enter (run-modem.ps1), and its exe is System32's.
function killUnder(dir) {
  const d = dir.replace(/'/g, "''");
  const t = runPs1Text(`@(Get-CimInstance Win32_Process | Where-Object { ($_.ExecutablePath -and $_.ExecutablePath.StartsWith('${d}\\', [StringComparison]::OrdinalIgnoreCase)) -or ($_.Name -eq 'powershell.exe' -and $_.CommandLine -and $_.CommandLine.IndexOf('${d}\\', [StringComparison]::OrdinalIgnoreCase) -ge 0) } | ForEach-Object ProcessId) -join ','`);
  for (const pid of t.trim().split(',').filter(Boolean).map(Number)) { try { process.kill(pid); } catch { /* gone */ } }
}

// A program that has a file open (as an editor or a virus scanner can), sharing read, write and delete:
// node opens files that way. The path goes in the environment, not on its command line.
function holdOpen(file) {
  return new Promise((resolve) => {
    const p = spawn(process.execPath, ['-e', "const fs=require('fs');const fd=fs.openSync(process.env.OT_HOLD,'r');console.log('open');setInterval(()=>{},1000);"],
      { env: { ...process.env, OT_HOLD: file }, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
    cleanups.push(async () => { try { p.kill(); } catch { /* gone */ } });
    p.stdout.on('data', () => resolve({ pid: p.pid, kill: () => { try { p.kill(); } catch { /* gone */ } } }));
    p.on('exit', () => resolve({ pid: p.pid, kill: () => {} }));
  });
}

// A file held open with NO sharing by another process (a program or scanner that does not share
// delete): it can't be moved while held. The path goes in the environment.
// share 'None' (orange3 C): not even read (the backup's copy fails).
function lockNoShare(file, share = 'Read') {
  return new Promise((resolve) => {
    const p = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      "$f = [IO.File]::Open($env:OT_LOCK, 'Open', 'Read', $env:OT_SHARE); 'locked'; [Console]::In.ReadLine() | Out-Null; $f.Close()"],
    { env: { ...process.env, OT_LOCK: file, OT_SHARE: share }, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
    let t = '';
    const release = () => new Promise((r) => { p.on('exit', r); try { p.stdin.end('\n'); } catch { r(); } setTimeout(() => { try { p.kill(); } catch { /* gone */ } r(); }, 3000); });
    cleanups.push(async () => { try { p.kill(); } catch { /* gone */ } });
    p.stdout.on('data', (d) => { t += d; if (/locked/.test(t)) resolve({ release }); });
    p.on('exit', () => resolve({ release: async () => {} }));
  });
}

// A stand-in "modem" that ignores Ctrl+C (notes when one arrives in mark), in a console of its own as
// Start opens one (conhost.exe, minimized, PowerShell running the program; as scripts-test's
// launchConsole), so Stop can send it a Ctrl+C. Returns { conhost, wrapper, pid, exe, started }.
function launchIgnoringConsole(name) {
  const mark = path.join(INST_ROOT, `${name}-ctrlc.txt`);
  const js = path.join(INST_ROOT, `${name}.js`);
  fs.writeFileSync(js, `process.on('SIGINT', () => require('fs').writeFileSync(${JSON.stringify(mark)}, String(Date.now())));\nsetInterval(() => {}, 1000);\n`);
  const q = (s) => `'${String(s).replace(/'/g, "''")}'`;
  const env = { ...process.env, OT_CMD: `powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "& ${q(process.execPath)} ${q(js)}"`, OT_WANT: 'node.exe' };
  delete env.PSModulePath;
  const script = `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object Text.UTF8Encoding $false
Add-Type -Name H -Namespace OrtooInstTest -MemberDefinition '[DllImport("kernel32.dll")] public static extern bool SetConsoleCtrlHandler(System.IntPtr h, bool add);'
[OrtooInstTest.H]::SetConsoleCtrlHandler([IntPtr]::Zero, $false) | Out-Null
$c = Start-Process conhost.exe -ArgumentList $env:OT_CMD -WindowStyle Minimized -PassThru
for ($i = 0; $i -lt 150; $i++) {
  $all = @(Get-CimInstance Win32_Process -Property ProcessId, ParentProcessId, Name)
  $wrap = $all | Where-Object { $_.ParentProcessId -eq $c.Id -and $_.Name -eq 'powershell.exe' } | Select-Object -First 1
  if ($wrap) {
    $prog = $all | Where-Object { $_.ParentProcessId -eq $wrap.ProcessId -and $_.Name -eq $env:OT_WANT } | Select-Object -First 1
    if ($prog) {
      $gp = Get-Process -Id $prog.ProcessId
      [pscustomobject]@{ conhost = $c.Id; wrapper = $wrap.ProcessId; pid = $prog.ProcessId; exe = $gp.Path; started = $gp.StartTime.ToUniversalTime().ToString('o') } | ConvertTo-Json -Compress
      exit 0
    }
  }
  Start-Sleep -Milliseconds 100
}
Write-Error "no $env:OT_WANT under conhost $($c.Id)"
`;
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
    { encoding: 'utf8', env, windowsHide: true, timeout: 60000 });
  let info = null;
  try { info = JSON.parse(String(r.stdout).trim()); } catch { /* below */ }
  if (!info) throw new Error(`stand-in console not started: ${String(r.stderr || r.stdout).trim().slice(0, 300)}`);
  cleanups.push(async () => { for (const p of [info.pid, info.wrapper, info.conhost]) { try { process.kill(p); } catch { /* gone */ } } });
  return { ...info, mark };
}

// A stand-in "modem" the Ctrl+C can't reach (no console: node's detached = DETACHED_PROCESS), as
// scripts-test's stop-noconsole: Stop exits 2. Returns { pid, mark }.
function launchUnreachable(name) {
  const mark = path.join(INST_ROOT, `${name}-ctrlc.txt`);
  const js = path.join(INST_ROOT, `${name}.js`);
  fs.writeFileSync(js, `process.on('SIGINT', () => require('fs').writeFileSync(${JSON.stringify(mark)}, String(Date.now())));\nsetInterval(() => {}, 1000);\n`);
  const p = spawn(process.execPath, [js], { detached: true, stdio: 'ignore', windowsHide: true });
  p.unref();
  cleanups.push(async () => { try { process.kill(p.pid); } catch { /* gone */ } });
  return { pid: p.pid, mark };
}
function writeRunJsonModem(pid, exe, started) {
  const st = started || runPs1Text(`(Get-Process -Id ${pid}).StartTime.ToUniversalTime().ToString('o')`).trim();
  fs.writeFileSync(path.join(INST_ROOT, 'data', 'run.json'), JSON.stringify({ modem: { pid, started: st, exe } }));
}

// The uninstaller when it is expected to cancel (the entry stays): run it, then wait for its log line.
async function uninstallExpectCancel(app, log, line) {
  spawnSync(path.join(app, 'unins000.exe'), ['/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART', `/LOG=${log}`], { windowsHide: true, timeout: 120000 });
  for (let i = 0; i < 120; i++) {
    if (line.test(readText(log) || '')) { await sleep(2000); return true; }
    await sleep(500);
  }
  return false;
}

// Fake rigctld: logs each line, answers RPRT 0.
function fakeRigctld(port) {
  const lines = [];
  const srv = net.createServer((sock) => {
    let buf = '';
    sock.on('data', (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) { lines.push({ at: Date.now(), line: buf.slice(0, i).trim() }); buf = buf.slice(i + 1); sock.write('RPRT 0\n'); }
    });
    sock.on('error', () => {});
  });
  srv.listen(port, '127.0.0.1');
  cleanups.push(async () => srv.close());
  return { cmds: () => lines.slice(), close: () => srv.close() };
}
function getJson(port, p) {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port, path: p, timeout: 2000 }, (res) => {
      let t = '';
      res.on('data', (c) => { t += c; });
      res.on('end', () => { try { resolve(JSON.parse(t)); } catch { resolve(null); } });
    });
    req.on('timeout', () => req.destroy());
    req.on('error', () => resolve(null));
  });
}
function portFree(port) {
  return new Promise((resolve) => { const s = net.createServer(); s.once('error', () => resolve(false)); s.listen(port, '0.0.0.0', () => s.close(() => resolve(true))); });
}

// VB-Cable only: the modem plays audio when it transmits; never a real sound card (it may be the radio's).
function testDevices(vardefm) {
  const r = spawnSync(vardefm, ['devices'], { encoding: 'utf8', timeout: 30000, windowsHide: true });
  const d = { in: [], out: [] };
  let sec = null;
  for (const line of String(r.stdout || '').split(/\r?\n/)) {
    if (/^Audio input devices/.test(line)) sec = 'in';
    else if (/^Audio output devices/.test(line)) sec = 'out';
    else if (/^\S/.test(line)) sec = null;
    else if (sec && /^ {2}\S/.test(line)) d[sec].push(line.slice(2).trimEnd());
  }
  const audioIn = process.env.ORTOO_TEST_AUDIO_IN || d.in.find((n) => /^CABLE Output \(VB-Audio/.test(n));
  const audioOut = process.env.ORTOO_TEST_AUDIO_OUT || d.out.find((n) => /^CABLE Input \(VB-Audio/.test(n));
  if (!audioIn || !audioOut) throw new Skip('no VB-Cable listed (set ORTOO_TEST_AUDIO_IN / ORTOO_TEST_AUDIO_OUT to virtual devices)');
  return { audioIn, audioOut };
}

// The installed Start on the test data folder (station.json: VB-Cable, PTT through the fake rigctld).
async function startInstalled(extraEnv = {}) {
  for (const p of [HTTP, CMD, CMD + 1, KISS, RIG]) if (!(await portFree(p))) throw new Error(`port ${p} is in use: stop what uses it, then run this again`);
  const dev = testDevices(path.join(IN_APP(), 'modem', 'vardefm.exe'));
  fs.writeFileSync(path.join(INST_ROOT, 'data', 'station.json'), JSON.stringify({ version: 1, ...dev, ptt: `rigctld:127.0.0.1:${RIG}`, txDelay: 0.25, mode: 'narrow', cmdPort: CMD, kissPort: KISS, extraArgs: [] }, null, 2));
  const rig = fakeRigctld(RIG);
  cleanups.push(async () => killUnder(IN_APP()));
  const r = await runPs1(path.join(IN_APP(), 'bin', 'ortoo-start.ps1'), ['-NoBrowser', '-Answer', 'no', '-Timeout', '30'], { ORTOO_SETTINGS: path.join(INST_ROOT, 'data', 'settings.json'), ...extraEnv });
  say(r.text);
  let run = null;
  try { run = JSON.parse(readText(path.join(INST_ROOT, 'data', 'run.json'))); } catch { /* below */ }
  const app = IN_APP().toLowerCase();
  const ok = r.code === 0 && run && run.ortoo && run.modem && String(run.ortoo.exe).toLowerCase() === path.join(app, 'node', 'node.exe') &&
    String(run.modem.exe).toLowerCase() === path.join(app, 'modem', 'vardefm.exe');
  let state = null;
  for (let i = 0; i < 40 && ok; i++) { state = await getJson(HTTP, '/api/state'); if (state && state.state && state.state.modem) break; await sleep(500); }
  for (let i = 0; i < 20 && ok && !rig.cmds().length; i++) await sleep(250);
  return { started: ok, why: ok ? null : `exit ${r.code}, run.json ${JSON.stringify(run)}`, state: state && state.state, rig, ortooPid: run && run.ortoo && run.ortoo.pid, modemPid: run && run.modem && run.modem.pid };
}

// The .iss's texts a silent install never shows (the boxes, the finish page): read from the file.
async function issText() {
  await scenario('iss-text', 'the .iss texts a silent install never shows: the uninstaller\'s data-folder question; the finish page\'s "Start Ortoo now"', async () => {
    const iss = noCr(readText(ISS) || '');
    check(iss.length > 1000, `${ISS} read`);
    const q = (/MsgBox\('Also delete your Ortoo settings[\s\S]*?MB_DEFBUTTON2\)/.exec(iss) || [''])[0];
    check(/relay queue, backups and debug logs\?'/.test(q), `the question deletes "backups and debug logs" (not "logs": the chat logs are kept) (${(q.match(/'Also delete[^']*'/) || ['none'])[0]})`);
    check(/'Received files and chat logs are kept either way\.'/.test(q),
      `the delete-the-data-folder question: "Received files and chat logs are kept either way." (${(q.match(/'Received[^']*'/) || ['none'])[0]})`);
    // Winlink (Pat): Pat's profile (mail, settings, password) is <data>-Pat, outside the data folder: the
    // question says it is kept, and where, when it exists; nothing in the uninstaller deletes it.
    const uninst = (/^procedure CurUninstallStepChanged[\s\S]*?^end;$/m.exec(iss) || [''])[0];
    check(/\+ PatNote,/.test(q) && /if DirExists\(DataDirValue \+ '-Pat'\) then\s+PatNote := #13#10#13#10 \+ 'Winlink \(Pat\) mail, settings and password are kept either way, in ' \+ DataDirValue \+ '-Pat\.?'/.test(uninst),
      `the question adds "Winlink (Pat) mail, settings and password are kept either way, in <data>-Pat" when that folder exists (${(uninst.match(/PatNote := [^;]*/) || ['none'])[0]})`);
    check(!/-Pat'\)?\s*,\s*True/.test(iss) && !/DelTree\([^)]*-Pat/.test(iss), 'nothing deletes <data>-Pat');
    // orange3 K: Setup marks the data folder it uses (ortoo-data.txt), and the delete accepts the mark.
    const deletable = (/^function DataDirDeletable[\s\S]*?^end;$/m.exec(iss) || [''])[0];
    const steps = (/^procedure CurStepChanged[\s\S]*?^end;$/m.exec(iss) || [''])[0];
    check(/FileExists\(Dir \+ '\\ortoo-data\.txt'\)/.test(deletable) && /SaveStringToFile\(DataDirValue \+ '\\ortoo-data\.txt'/.test(steps),
      `the data folder's mark: written at ssPostInstall (CurStepChanged), accepted by DataDirDeletable (${deletable ? 'found' : 'none'})`);
    const runSection = (iss.split(/^\[Run\]\s*$/m)[1] || '').split(/^\[/m)[0];
    const starts = runSection.split('\n').filter((l) => /^Filename:/.test(l) && /Description: "Start Ortoo now"/.test(l));
    const s = starts[0] || '';
    check(starts.length === 1 && /\{code:PsArgs\|ortoo-start\.ps1\}/.test(s) && /\bpostinstall\b/.test(s) && /\bskipifsilent\b/.test(s) && /\bnowait\b/.test(s) &&
      !/\bunchecked\b/.test(s) && /Check: HasStation\s*$/.test(s),
      `[Run]: one "Start Ortoo now", ticked, Check: HasStation only (${starts.length} entries: ${starts.map((l) => (l.match(/Flags: [^;]*; Check: .*$/) || [l])[0]).join(' | ') || 'none'})`);
    // orange2 7+12: the finish page's Start passes -NoPageBox (no "already open" box behind the wizard / browser).
    check(/Parameters: "\{code:PsArgs\|ortoo-start\.ps1\} -NoPageBox\{code:KeepModemOffArg\}"/.test(s), `[Run]: its Start runs with -NoPageBox, and KeepModemOffArg (${(s.match(/Parameters: "[^"]*"/) || ['none'])[0]})`);
    // Modem off V1: the finish page's Start keeps a modem that was off off only if this Setup stopped Ortoo;
    // RestartOld passes -KeepModemOff only to an old Start that has it.
    const keepFn = (/^function KeepModemOffArg\(Param: String\): String;[\s\S]*?^end;$/m.exec(iss) || [''])[0];
    check(/if StoppedOrtoo then Result := ' -KeepModemOff'/.test(keepFn) && /Result := ''/.test(keepFn), `KeepModemOffArg: ' -KeepModemOff' only if StoppedOrtoo (${keepFn ? 'found' : 'none'})`);
    const restartFn = (/^function RestartOld: String;[\s\S]*?^end;$/m.exec(iss) || [''])[0];
    check(/if Pos\('KeepModemOff', Script\) > 0 then Args := Args \+ ' -KeepModemOff';/.test(restartFn), `RestartOld: -KeepModemOff only if the old Start has it (${restartFn ? 'found' : 'none'})`);
    // orange2 9: stage and swap. The payload into {app}\.new, version.txt last with the swap after it;
    // no [InstallDelete] of the four folders (that deleted the old install before the copy).
    const filesSec = (iss.split(/^\[Files\]\s*$/m)[1] || '').split(/^\[/m)[0];
    const fl = filesSec.split('\n').filter((l) => /^Source:/.test(l) && !/dontcopy/.test(l));
    const payload = fl.filter((l) => /\{#PayloadDir\}\\\*"/.test(l));
    const last = fl[fl.length - 2] || '';
    const guard = fl[fl.length - 1] || '';
    check(payload.length === 1 && /DestDir: "\{app\}\\\.new"/.test(payload[0]) && /Excludes: "\\version\.txt"/.test(payload[0]),
      `[Files]: the payload into {app}\\.new, without version.txt (${payload[0] || 'none'})`);
    check(/version\.txt"; DestDir: "\{app\}\\\.new"/.test(last) && /AfterInstall: SwapIn/.test(last), `[Files]: version.txt last, then SwapIn (${last})`);
    // An exception in AfterInstall is only shown (Setup goes on): a failed swap stops the copy through a
    // guard entry after it that fails (Inno's rollback, exit 5).
    check(/DestDir: "\{code:SwapFailedDir\}"/.test(guard) && /Check: SwapFailed$/.test(guard), `[Files]: the swap's guard entry last (${guard})`);
    const guardDir = (/^function SwapFailedDir[\s\S]*?^end;$/m.exec(iss) || [''])[0];
    // orange3 G/E/F: Abort in the guard's DestDir rolls back with no Inno box (no Try again / Skip);
    // SwapIn shows Setup's own message first.
    check(/^\s*Abort;/m.test(guardDir) && !/RaiseException/.test(guardDir), `the guard calls Abort (a silent rollback), it does not raise (${guardDir ? 'found' : 'none'})`);
    check(!/Choose Abort/.test(iss), 'no "Choose Abort" text (Inno\'s box is gone) (orange3 E)');
    const del = (iss.split(/^\[InstallDelete\]\s*$/m)[1] || '').split(/^\[/m)[0];
    check(!/\{app\}\\(app|bin|modem|node)"/.test(del), '[InstallDelete]: the old install is no longer deleted before the copy');
    const un = (iss.split(/^\[UninstallDelete\]\s*$/m)[1] || '').split(/^\[/m)[0];
    const unNames = [...un.matchAll(/Name: "\{app\}\\([^"]+)"/g)].map((m) => m[1]).sort();
    check(['.new', '.old', 'LICENSE', 'QUICK-START.txt', 'README.txt', 'THIRD-PARTY-NOTICES.txt', 'app', 'bin', 'modem', 'node', 'ortoo.ico', 'version.txt'].every((n) => unNames.includes(n)),
      `[UninstallDelete]: what the swap put in place (Inno's log names .new\\...) (${JSON.stringify(unNames)})`);
    const swap = (/^procedure SwapIn;[\s\S]*?^end;$/m.exec(iss) || [''])[0];
    check(/-Swap -App/.test(swap) && /SwapFailedValue := Code <> 0/.test(swap), `SwapIn runs ortoo-install.ps1 -Swap and keeps a failure for the guard (${swap ? 'found' : 'none'})`);
    const prep = (/^function PrepareToInstall[\s\S]*?^end;$/m.exec(iss) || [''])[0];
    check(/'-Clean -App '/.test(prep) && prep.indexOf('-Clean -App') < prep.indexOf('-Backup -App'), 'PrepareToInstall cleans a leftover .new / .old first (-Clean), before the backup');
    // orange4 a (2C): Inno's check lists (Select Additional Tasks, the finish page) size the box from a legacy
    // bitmap (stale or another monitor's DPI); a larger Offset by DPI keeps the box inside the list at 250 %.
    const iw = (/^procedure InitializeWizard;[\s\S]*?^end;$/m.exec(iss) || [''])[0];
    for (const list of ['TasksList', 'RunList']) {
      check(new RegExp(`WizardForm\\.${list}\\.Offset := ScaleX\\(4\\) \\+ \\(ScaleX\\(13\\) - 13\\);`).test(iw),
        `InitializeWizard: WizardForm.${list}.Offset := ScaleX(4) + (ScaleX(13) - 13) (4 at 100 %, 30 at 250 %) (${iw ? 'found' : 'no InitializeWizard'})`);
    }
    // orange4 b (R2): the restart's line says what was left running.
    for (const t of ['Ortoo itself was started again; the modem was still running.',
      'Ortoo itself could not be started again; the modem was still running. Start Ortoo from the Start menu once the modem is stopped.',
      'Ortoo itself was started again; what is named above was still running.',
      'Ortoo itself could not be started again; what is named above was still running. Start Ortoo from the Start menu once it is stopped.',
      'Ortoo itself was still running; Setup started nothing again.']) check(iss.includes(t), `the .iss has "${t}"`);
    // small item 3: the ssPostInstall box after a failed swap (not reachable: the guard aborts first) names no
    // file it may not have named: just "Run Setup again.".
    const post = (/'Setup did not finish: the new files were not put in place[\s\S]*?mbError/.exec(iss) || [''])[0];
    check(post && !/file named before/.test(post) && /'Run Setup again\.', mbError/.test(post),
      `ssPostInstall's failed-swap box ends "Run Setup again.", names no file (${JSON.stringify(post.replace(/\s+/g, ' ').slice(0, 200)) || 'none'})`);
    // Back from a refusal, then Install: PrepareToInstall runs again; what this Stop stops is started again too (orange3 review 3).
    check(/StoppedOrtoo := StopStoppedSomething\(Text\);\s*Restarted := False;/.test(prep), 'PrepareToInstall: each Stop resets Restarted (Back, then Install again, starts again what that Stop stopped)');
    // Exiting during the copy: the installed Ortoo stays as it was, but Setup may have stopped it (and made
    // backups): never "nothing is changed" (review 7).
    const exitMsg = (iss.match(/^ExitSetupMessage=.*$/m) || ['none'])[0];
    check(/stays as it was/.test(exitMsg) && /if Setup stopped it, Setup starts it again/.test(exitMsg) && !/nothing is changed/.test(exitMsg), `[Messages] ExitSetupMessage: the old install stays; if Setup stopped it, Setup starts it again (orange3 D) (${exitMsg})`);
    // Ignore in the swap guard's box: nothing offered on the finish page (it would run the OLD scripts,
    // e.g. the old ortoo-start.ps1 without -NoPageBox) (review 6).
    for (const fn of ['NoStation', 'HasStation']) {
      const body = (new RegExp(`^function ${fn}: Boolean;[\\s\\S]*?^end;$`, 'm').exec(iss) || [''])[0];
      check(/not SwapFailedValue/.test(body), `${fn} is false after a failed swap (${body ? 'found' : 'none'})`);
    }
    // orange 3: Stop's boxes show its SUMMARY line and "Details: <data>\stop.log", not its whole output.
    const fn = (/^function StopText\(const Text: String\): String;[\s\S]*?^end;$/m.exec(iss) || [''])[0];
    check(/'SUMMARY: '/.test(fn) && /'Details: ' \+ DataDirValue \+ '\\stop\.log'/.test(fn) && /Result := Text/.test(fn) && /FileExists\(DataDirValue \+ '\\stop\.log'\)/.test(fn),
      `StopText: the SUMMARY line + "Details: " + DataDirValue + "\\stop.log"; the whole output from a Stop without one (an older install's); "Details:" only when stop.log is there (review 9) (${fn ? 'found' : 'no function StopText'})`);
    const uses = iss.split('\n').filter((l) => /StopText\(Text\)/.test(l));
    check(uses.length === 4 && !/(by force|could not be stopped[^']*):' \+ #13#10#13#10 \+ Text \+/.test(iss), `the update's "Continue?" box and refusal, the uninstall's "goes on" and "not uninstalled" boxes use StopText(Text), none shows Stop's Text itself (${uses.length} uses)`);
    // (0.1.9 part 3, item 3) Stop's exit 1 after an unreadable run.json (nothing ended by force): its own
    // heading (StopHeading), in the update's and the uninstall's boxes and the uninstall's log line.
    const sh = (/^function StopHeading\(const \w+: String\): String;[\s\S]*?^end;$/m.exec(iss) || [''])[0];
    check(/'run\.json could not be read, so Stop cannot tell'/.test(sh) && /'ended by force'/.test(sh) && /'Stop Ortoo could not tell whether the modem still runs'/.test(sh) && /'Stop Ortoo had to end something by force'/.test(sh)
      && (iss.match(/StopHeading\(Text\) \+ ':' \+ #13#10#13#10 \+ StopText\(Text\)/g) || []).length === 2 && /Log\(StopHeading\(Text\) \+ '; the uninstall goes on\.'\)/.test(iss) && !/MsgBox\('Stop Ortoo had to end something by force:'/.test(iss),
      `StopHeading: "Stop Ortoo could not tell whether the modem still runs" when run.json could not be read and nothing was ended by force, else "Stop Ortoo had to end something by force"; the update's and the uninstall's exit-1 boxes and log line use it (${sh ? 'found' : 'no function StopHeading'})`);
    check(/'Stop Ortoo had to end something by force/.test(iss) && /(Refuse(AfterStop)?\(|S := )'Ortoo could not be stopped:/.test(iss) && /Log\(StopHeading\(Text\) \+ '; the uninstall goes on\.'\)/.test(iss),
      'the texts the Setup / uninstall logs are checked for are kept');
  });
}

async function main() {
  fs.mkdirSync(workdir, { recursive: true });
  let fatal = null;
  try {
    await issText();
    if (!fs.existsSync(ISCC)) {
      for (const n of ['build', 'build-crlf', 'build-refused', 'build-tag', 'install-refused', 'install', 'run-installed', 'update', 'update-cancelled', 'update-swap-fails', 'update-swap-stuck', 'update-swap-nofile', 'update-swap-nofile-stuck', 'update-backup-refused', 'update-swap-interactive', 'update-refused', 'update-refused-restart', 'update-check-refused', 'update-killed-restart', 'update-forced', 'update-e2e', 'update-e2e-held', 'update-hand', 'uninstall-refused', 'uninstall', 'uninstall-forced', 'unreadable-run', 'uninstall-fresh-delete', 'uninstall-app-held']) if (!only || only.includes(n)) results.push({ name: n, title: '', skipped: `no ISCC.exe at ${ISCC} (set ORTOO_ISCC)`, ok: false });
    } else {
      if (!fs.existsSync(MODEM_EXE)) throw new Error(`vardefm.exe not found at ${MODEM_EXE} (ORTOO_VARDEFM, else the fork's target\\dist)`);
      REAL_BEFORE = realState();
      await cleanupTestInstall();   // one left by an earlier run that failed
      await run();
    }
  } catch (err) { fatal = err; }
  while (cleanups.length) { try { await cleanups.pop()(); } catch { /* best effort */ } }
  try { await cleanupTestInstall(); } catch (err) { console.log(`cleanup: ${err.message}`); }
  if (REAL_BEFORE && !sameReal()) { console.log('ERROR something of a real Ortoo changed during the run (see realState())'); fatal = fatal || new Error('a real Ortoo changed'); }
  console.log('');
  for (const r of results) console.log(`${r.skipped ? 'SKIP' : r.ok ? 'PASS' : 'FAIL'}  ${r.name.padEnd(14)} ${r.title}${r.skipped ? ` (${r.skipped})` : ''}`);
  if (fatal) console.log(`ERROR ${fatal.message}`);
  const passed = results.filter((r) => r.ok).length;
  const skipped = results.filter((r) => r.skipped).length;
  const failed = results.length - passed - skipped;
  // Without ISCC only iss-text runs: the installer is not tested, so not a pass.
  const allOk = !fatal && passed > 0 && failed === 0 && fs.existsSync(ISCC);
  if (!fs.existsSync(ISCC)) console.log(`no ISCC.exe at ${ISCC}: the installer was not tested (exit 1)`);
  console.log(`\n${passed} passed, ${failed} failed, ${skipped} skipped (of ${results.length})${allOk ? (skipped ? ' - ALL RUN PASS' : ' - ALL PASS') : ''}`);
  console.log(`logs: ${workdir}`);
  process.exit(allOk ? 0 : 1);
}
// Interrupted (Ctrl+C on the test): end what it started and remove the test install before going.
process.on('SIGINT', async () => {
  while (cleanups.length) { try { await cleanups.pop()(); } catch { /* best effort */ } }
  try { await cleanupTestInstall(); } catch { /* best effort */ }
  process.exit(130);
});
main();
