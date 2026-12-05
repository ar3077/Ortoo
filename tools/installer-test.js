// installer-test.js — the installer (release step 2c): installer\build-installer.ps1.
//
//   node tools/installer-test.js [workdir] [--only name,name]
//
// Needs Inno Setup 6's ISCC.exe (ORTOO_ISCC, else the per-user install in
// %LOCALAPPDATA%\Programs\Inno Setup 6): without it every scenario is SKIPPED. The
// build's own work goes to <workdir> (-WorkDir), never installer\payload or
// installer\output; only the Node zip cache is shared with real builds
// (installer\payload\cache, git-ignored), so the 30 MB download happens once.
// The real installer\ortoo.iss is stage 3: until then "build" hands the build a
// minimal .iss of its own (written into the workdir, never run) that only proves
// the payload and the defines reach ISCC.
// Nothing is ever written into the VardeFM fork (C:\apps\vardeFM): its git status
// (--no-optional-locks: no index refresh) and target\dist are the same afterwards.
//
// build          build-installer.ps1 -Test on HEAD: Ortoo-<ver>-dev+<hash>-Setup.exe and its
//                .sha256; the payload: node\ = node.exe (v24.23.0, the bytes from the zip whose
//                SHA256 is pinned) + LICENSE; modem\ = the fork's dist vardefm.exe (0.3.2-ortoo.6),
//                LICENSE-MIT / -APACHE and cargo-about's THIRD-PARTY-LICENSES.html; app\ = the
//                allowlist from HEAD, no LAXNORTHEAST form (files, or entries in forms.json);
//                bin\ = HEAD's bin\, ASCII; version.txt; THIRD-PARTY-NOTICES.txt filled in;
//                build.log lists every input and payload file with its SHA256; the repo's git
//                status unchanged; installer\payload and installer\output git-ignored.
//                build.log says whether the fork's worktree is at its tag and clean (else a warning).
// build-refused  refused, with nothing in the output (Setup files of an earlier build there are removed
//                first): a tag that does not exist, one named in another case (VARA-FM-LAST), a tag
//                whose package.json version differs (vara-fm-last), no .iss, no ISCC, a vardefm.exe of
//                another version, one that names vcruntime140 (not a static CRT), a cached Node zip
//                that is not the pinned one, a commit without installer\THIRD-PARTY-NOTICES.txt (the
//                template comes from the commit).
// build-tag      a release build: a scratch clone of HEAD gets the tag v<version> and builds itself:
//                refused without docs\HOW-TO-START-UP.md; with it Ortoo-<version>-Setup.exe, README.txt,
//                no /DOrtooTest (the release .iss errors on it). SKIPPED unless the fork's worktree is
//                at its tag and clean (a release build refuses otherwise).

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const REPO = path.join(__dirname, '..');
const BUILD_PS1 = path.join(REPO, 'installer', 'build-installer.ps1');
const ISCC = process.env.ORTOO_ISCC || path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Inno Setup 6', 'ISCC.exe');
const FORK = path.join(REPO, '..', 'vardeFM');
const FORK_VARDEFM = path.join(FORK, 'target', 'dist', 'vardefm.exe');
const CACHE = path.join(REPO, 'installer', 'payload', 'cache');
const NODE_VERSION = '24.23.0';
const NODE_ZIP = `node-v${NODE_VERSION}-win-x64.zip`;
const NODE_ZIP_SHA256 = '7f8cb5585b380e593928948c25f94dedea987f5f5a8d51fbbf3b2a1511cc8772';
const VARDEFM_VERSION = '0.3.2-ortoo.6';
const APP_ALLOWLIST = ['LICENSE', 'console-writer.js', 'deliveries.js', 'form-loader.js', 'forms/README.md', 'forms/forms.json',
  'package.json', 'public/app.js', 'public/index.html', 'public/style.css', 'relay-store.js', 'server.js', 'settings.default.json'];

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
function runBuild(buildArgs, timeoutMs = 900000, script = BUILD_PS1) {
  const env = { ...process.env };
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

// The fork's worktree as a release build wants it: HEAD at the modem's tag, nothing changed.
function forkAtTag() {
  const head = gitFork('rev-parse', 'HEAD').stdout.trim();
  const tag = gitFork('rev-parse', `v${VARDEFM_VERSION}^{commit}`).stdout.trim();
  return !!head && head === tag && gitFork('status', '--porcelain').stdout.trim() === '';
}

async function run() {
  await scenario('build', 'build-installer.ps1 -Test on HEAD: Setup.exe + .sha256; the payload (pinned Node, the fork\'s vardefm with its licences, the app\\ allowlist without LAXNORTHEAST, bin\\ ASCII); version.txt, notices, build.log; nothing written to the repo or the fork', async () => {
    const wd = path.join(workdir, 'build');
    fs.mkdirSync(wd, { recursive: true });
    const iss = minimalIss(wd);
    const head = git('rev-parse', 'HEAD').stdout.trim();
    const short = git('rev-parse', '--short=12', 'HEAD').stdout.trim();
    const pkgVersion = JSON.parse(git('show', 'HEAD:package.json').stdout).version;
    const ver = `${pkgVersion}-dev+${short}`;
    const repoBefore = git('status', '--porcelain', '--untracked-files=all').stdout;
    const forkBefore = forkState();

    const r = runBuild(['-Test', '-WorkDir', wd, '-Iss', iss]);
    say(r.text);
    check(r.code === 0, `exit 0 (${r.code})`);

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
    const wantTop = ['LICENSE', 'THIRD-PARTY-NOTICES.txt', 'app', 'bin', 'modem', 'node', 'ortoo.ico', 'version.txt'].concat(docAtHead ? ['README.txt'] : []).sort();
    check(JSON.stringify(top) === JSON.stringify(wantTop), `payload top level (${JSON.stringify(top)})`);
    const leftOver = fs.existsSync(path.join(wd, 'payload')) ? fs.readdirSync(path.join(wd, 'payload')) : [];
    check(JSON.stringify(leftOver) === '["files"]', `nothing else left in the payload folder: no sources, no fork export (${JSON.stringify(leftOver)})`);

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
    check(fs.existsSync(vexe) && sha256(vexe) === sha256(FORK_VARDEFM), "vardefm.exe = the fork's target\\dist one");
    const vv = fs.existsSync(vexe) ? (spawnSync(vexe, ['--version'], { encoding: 'utf8' }).stdout || '').trim() : '';
    check(vv === `vardefm ${VARDEFM_VERSION}`, `vardefm --version (${vv})`);
    const forkTag = `v${VARDEFM_VERSION}`;
    for (const lic of ['LICENSE-MIT', 'LICENSE-APACHE']) {
      check(noCr(readText(path.join(pay, 'modem', lic))) === noCr(gitFork('show', `${forkTag}:${lic}`).stdout), `modem\\${lic} = the fork's at ${forkTag}`);
    }
    const tpl = readText(path.join(pay, 'modem', 'THIRD-PARTY-LICENSES.html')) || '';
    check(/Third-party licenses/.test(tpl) && /Apache License/.test(tpl) && (tpl.match(/<li/g) || []).length >= 5, `THIRD-PARTY-LICENSES.html from cargo-about (${tpl.length} chars)`);

    // app\: the allowlist, each file HEAD's (line ends aside); forms.json without the LAXNORTHEAST entries
    const appFiles = files.filter((f) => f.startsWith('app/')).map((f) => f.slice(4));
    check(JSON.stringify(appFiles) === JSON.stringify([...APP_ALLOWLIST].sort()), `app\\ = the allowlist (${JSON.stringify(appFiles)})`);
    const differ = APP_ALLOWLIST.filter((f) => f !== 'forms/forms.json' &&
      noCr(readText(path.join(pay, 'app', f))) !== noCr(git('show', `HEAD:${f}`).stdout));
    check(differ.length === 0, `app\\ files = HEAD's (${JSON.stringify(differ)})`);
    check(files.every((f) => !/LAXNORTHEAST/i.test(f)), 'no LAXNORTHEAST file anywhere in the payload');
    let forms = null;
    try { forms = JSON.parse(readText(path.join(pay, 'app', 'forms', 'forms.json'))); } catch { /* checked below */ }
    const headForms = JSON.parse(git('show', 'HEAD:forms/forms.json').stdout);
    check(forms && Array.isArray(forms.forms) && forms.forms.every((e) => !/LAXNORTHEAST/i.test(String(e.file))) &&
      forms.comment === headForms.comment &&
      JSON.stringify(forms.forms) === JSON.stringify(headForms.forms.filter((e) => !/LAXNORTHEAST/i.test(String(e.file)))),
    `forms.json: HEAD's, without the LAXNORTHEAST entries (${forms ? forms.forms.length : 'unreadable'} left)`);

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
      notices.includes(`Node.js ${NODE_VERSION}`) && notices.includes(`VardeFM ${VARDEFM_VERSION}`) && notices.includes(`tag ${forkTag}`) &&
      notices.includes(head) && notices.includes('GPL-3.0-or-later') && notices.includes('MIT OR Apache-2.0') && notices.includes('THIRD-PARTY-LICENSES.html') && notices.includes('Rust standard library'),
    'THIRD-PARTY-NOTICES.txt: filled in, ASCII, the three parts with versions and sources');

    // build.log: the inputs, and every payload file with its SHA256
    const log = noCr(readText(path.join(outDir, 'build.log')) || '');
    const listed = new Map();
    for (const m of log.matchAll(/^([0-9a-f]{64}) {2}(.+)$/gm)) listed.set(m[2].trim(), m[1]);
    const unlisted = files.filter((f) => listed.get(`payload/${f}`) !== sha256(path.join(pay, f)));
    check(files.length > 0 && unlisted.length === 0, `build.log: every payload file with its SHA256 (missing or wrong: ${JSON.stringify(unlisted.slice(0, 5))})`);
    check(log.includes(head) && log.includes(`${NODE_ZIP_SHA256}  ${NODE_ZIP}`) && log.includes(`${sha256(FORK_VARDEFM)}  ${FORK_VARDEFM}`) &&
      /^ISCC version: Inno Setup \d+\.\d+\.\d+$/m.test(log) && /cargo-about 0\.\d+\.\d+/.test(log) && log.includes(gitFork('rev-parse', `${forkTag}^{commit}`).stdout.trim()),
    'build.log: the commit, the Node zip, vardefm.exe, the fork tag\'s commit, the ISCC and cargo-about versions');

    const atTag = forkAtTag();
    check(atTag ? new RegExp(`^VardeFM fork worktree: at ${forkTag}, clean$`, 'm').test(log) : new RegExp(`^WARNING: the VardeFM fork's worktree is not at ${forkTag} or not clean`, 'm').test(log),
      `build.log: the fork's worktree ${atTag ? 'at the tag and clean' : 'NOT at the tag: a warning (a release build refuses)'}`);

    // nothing written where it must not be
    check(git('status', '--porcelain', '--untracked-files=all').stdout === repoBefore, "the repo's git status unchanged");
    check(forkState() === forkBefore, "the fork's git status and target\\dist unchanged");
    check(['installer/payload/cache/x.zip', 'installer/payload/files/x', 'installer/output/x.exe'].every((p) => git('check-ignore', '-q', '--no-index', p).status === 0), 'installer\\payload (and its cache) and installer\\output are git-ignored');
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
    fs.writeFileSync(dll, Buffer.concat([fs.readFileSync(FORK_VARDEFM), Buffer.from('\0VCRUNTIME140.dll\0')]));
    refused('a vardefm.exe that names vcruntime140', ['-Test', '-Iss', iss, '-Vardefm', dll], /vcruntime140/i);
    // a cached zip that is not the pinned one: refused, not re-downloaded over
    const badCache = path.join(wd, 'badcache');
    fs.mkdirSync(badCache, { recursive: true });
    fs.writeFileSync(path.join(badCache, NODE_ZIP), 'not a zip');
    refused('a cached Node zip that is not the pinned one', ['-Test', '-Iss', iss, '-Cache', badCache], /SHA256/);
    check(readText(path.join(badCache, NODE_ZIP)) === 'not a zip', 'the bad cached zip left for a person to look at');
  });

  // A release build needs a tag v<package.json version>: made in a scratch clone of HEAD (never in this repo),
  // whose own installer\build-installer.ps1 builds it (the script finds its repo as its parent folder).
  await scenario('build-tag', 'a release build (-Tag) in a scratch clone of HEAD: refused without docs\\HOW-TO-START-UP.md; with it Ortoo-<ver>-Setup.exe, README.txt, no OrtooTest, the fork checked at its tag', async () => {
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
    const iss = minimalIss(wd, false);
    const doc = path.join(clone, 'docs', 'HOW-TO-START-UP.md');
    if (fs.existsSync(doc)) { g('rm', '-q', 'docs/HOW-TO-START-UP.md'); g('commit', '-q', '-m', 'installer-test: no HOW-TO-START-UP'); }
    g('tag', '-f', tag);
    const w1 = path.join(wd, 'w1');
    let r = runBuild(['-Tag', tag, '-WorkDir', w1, '-Iss', iss, '-VardeFMRepo', FORK], 900000, script);
    say(r.text);
    const outOf = (w) => { try { return fs.readdirSync(path.join(w, 'output')).sort(); } catch { return []; } };
    check(r.code !== 0 && /HOW-TO-START-UP\.md is missing/.test(r.text) && JSON.stringify(outOf(w1)) === '["build.log"]', `without docs\\HOW-TO-START-UP.md: refused, only build.log (${r.code}, ${JSON.stringify(outOf(w1))})`);

    fs.mkdirSync(path.dirname(doc), { recursive: true });
    fs.writeFileSync(doc, '# How to start up\n\ninstaller-test text\n');
    g('add', 'docs/HOW-TO-START-UP.md');
    g('commit', '-q', '-m', 'installer-test: HOW-TO-START-UP');
    g('tag', '-f', tag);
    const commit = g('rev-parse', 'HEAD').stdout.trim();
    const w2 = path.join(wd, 'w2');
    r = runBuild(['-Tag', tag, '-WorkDir', w2, '-Iss', iss, '-VardeFMRepo', FORK], 900000, script);
    say(r.text);
    check(r.code === 0, `with it: exit 0 (${r.code})`);
    check(JSON.stringify(outOf(w2)) === JSON.stringify([`Ortoo-${ver}-Setup.exe`, `Ortoo-${ver}-Setup.exe.sha256`, 'build.log'].sort()), `output: Ortoo-${ver}-Setup.exe (${JSON.stringify(outOf(w2))})`);
    const pay = path.join(w2, 'payload', 'files');
    check(noCr(readText(path.join(pay, 'README.txt'))) === '# How to start up\n\ninstaller-test text\n', 'README.txt = docs\\HOW-TO-START-UP.md');
    check(noCr(readText(path.join(pay, 'version.txt')) || '').startsWith(`Ortoo ${ver} (${commit}), `), `version.txt: Ortoo ${ver} (the tag's commit)`);
    const log = noCr(readText(path.join(w2, 'output', 'build.log')) || '');
    check(log.includes(`(tag ${tag})`) && !/OrtooTest/.test(log) && new RegExp(`^VardeFM fork worktree: at v${VARDEFM_VERSION.replace(/\./g, '\\.')}, clean$`, 'm').test(log), 'build.log: the tag, no /DOrtooTest, the fork at its tag and clean');
  });
}

async function main() {
  fs.mkdirSync(workdir, { recursive: true });
  let fatal = null;
  try {
    if (!fs.existsSync(ISCC)) {
      for (const n of ['build', 'build-refused', 'build-tag']) if (!only || only.includes(n)) results.push({ name: n, title: '', skipped: `no ISCC.exe at ${ISCC} (set ORTOO_ISCC)`, ok: false });
    } else {
      if (!fs.existsSync(FORK_VARDEFM)) throw new Error(`vardefm.exe not found at ${FORK_VARDEFM}`);
      await run();
    }
  } catch (err) { fatal = err; }
  console.log('');
  for (const r of results) console.log(`${r.skipped ? 'SKIP' : r.ok ? 'PASS' : 'FAIL'}  ${r.name.padEnd(14)} ${r.title}${r.skipped ? ` (${r.skipped})` : ''}`);
  if (fatal) console.log(`ERROR ${fatal.message}`);
  const passed = results.filter((r) => r.ok).length;
  const skipped = results.filter((r) => r.skipped).length;
  const failed = results.length - passed - skipped;
  const allOk = !fatal && passed > 0 && failed === 0;
  console.log(`\n${passed} passed, ${failed} failed, ${skipped} skipped (of ${results.length})${allOk ? (skipped ? ' - ALL RUN PASS' : ' - ALL PASS') : ''}`);
  console.log(`logs: ${workdir}`);
  process.exit(allOk ? 0 : 1);
}
main();
