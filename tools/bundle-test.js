// bundle-test.js — the station bundle's scripts (bundle/rebuild-bundle.ps1,
// bundle/update-station.cmd/.ps1) in temp folders standing in for C:\OrtooBundle,
// the USB stick and the Ortoo repo. No real station, stick, modem or browser:
// ORTOO_BUNDLE_TEST=1 puts the scripts in test mode (a vardefm.exe is a text file
// "vardefm <version>"; ORTOO_BUNDLE_BROWSER is started instead of the browser).
//
//   node tools/bundle-test.js [workdir] [--only name,name]
//
// Scenarios:
//   readme-bom        rebuild from a temp repo whose bundle/README.txt is UTF-8 with
//                     BOM, LF: the bundle's README is that text with line 1 "Built
//                     from Ortoo <hash>, VardeFM <ver>" and the modem line (line 6,
//                     found by its content) set to the modem's version; every other
//                     byte as in the repo. The stick gets the same. The scripts come
//                     from the commit (never rebuild-bundle.cmd, never start-modem.ps1);
//                     Ortoo from the commit, without bundle/
//   readme-nobom      the same, no BOM
//   readme-crlf       the same, CRLF
//   readme-no-modem-line   no modem line in the README text: stops before changing
//                     anything (README, Ortoo, stick untouched)
//   readme-two-modem-lines two of them: the same
//   strict-prompts    y / yes / n / no only: "yep" or a pasted command is asked
//                     again (rebuild-bundle and update-station)
//   station-update    update-station.cmd from the stick folder: the modem, Ortoo and
//                     the browser start in the station folder; "You can remove the
//                     stick now", the stick folder can be renamed during the 10 s
//                     countdown, the window closes by itself; update-log.txt;
//                     settings.json kept, modem updated (version stub)
//   station-ports     stops what listens on -Ports only (test ports, never 3000 / 8300)
//   test-mode-guards  test mode with the real ports or without -Stick: stops before acting

const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');
const { spawn, execFileSync } = require('child_process');

const REPO = path.resolve(__dirname, '..');
const BUNDLE_SRC = path.join(REPO, 'bundle');
const args = process.argv.slice(2);
const onlyAt = args.indexOf('--only');
const only = onlyAt >= 0 ? args[onlyAt + 1].split(',') : null;
const workdir = (args[0] && !args[0].startsWith('--')) ? path.resolve(args[0]) : fs.mkdtempSync(path.join(os.tmpdir(), 'bundle-test-'));
fs.mkdirSync(workdir, { recursive: true });

const T0 = Date.now();
const out = (s) => console.log(`[${((Date.now() - T0) / 1000).toFixed(1).padStart(6)} s] ${s}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const BOM = Buffer.from([0xef, 0xbb, 0xbf]);
const MODEM_RE = /^(\s*vardefm\.exe\s+the VardeFM )(\S+)/m;
const same = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();

const results = [];
let checks;
const check = (ok, what) => { checks.push({ ok: !!ok, what }); out(`   ${ok ? 'ok  ' : 'FAIL'} ${what}`); };
async function scenario(name, title, fn) {
  if (only && !only.includes(name)) return;
  out(`--- ${name}: ${title}`);
  checks = [];
  const s0 = Date.now();
  try { await fn(); } catch (err) { check(false, `error: ${err.message}`); }
  results.push({ name, title, ok: checks.length > 0 && checks.every((c) => c.ok), secs: Math.round((Date.now() - s0) / 1000) });
}

// A script without the test mode would act on the real C:\OrtooBundle: never run it.
function hasTestMode(file) {
  const ok = /ORTOO_BUNDLE_TEST/.test(fs.readFileSync(file, 'utf8'));
  if (!ok) check(false, `${path.basename(file)} has no test mode (ORTOO_BUNDLE_TEST): not run (it would act on C:\\OrtooBundle)`);
  return ok;
}

// Without the PSModulePath inherited from a PowerShell 7 shell (as from Explorer): with it,
// Windows PowerShell 5.1 loads 7's Archive module and misses its own Utility module.
const baseEnv = () => { const e = { ...process.env }; for (const k of Object.keys(e)) if (k.toLowerCase() === 'psmodulepath') delete e[k]; return e; };
const testEnv = (extra = {}) => ({ ...baseEnv(), ORTOO_BUNDLE_TEST: '1', ...extra });

// Run a command; resolve { code, out, timedOut }. onOut(text so far) can react to output.
function run(cmd, argv, { cwd, env, timeoutMs = 90000, onOut } = {}) {
  return new Promise((resolve) => {
    const p = spawn(cmd, argv, { cwd, env: env || testEnv(), stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    let text = '';
    let timedOut = false;
    const add = (d) => { text += d.toString(); if (onOut) onOut(text, p); };
    p.stdout.on('data', add);
    p.stderr.on('data', add);
    const t = setTimeout(() => { timedOut = true; try { execFileSync('taskkill', ['/PID', String(p.pid), '/T', '/F'], { stdio: 'ignore' }); } catch { /* gone */ } }, timeoutMs);
    p.on('exit', (code) => { clearTimeout(t); setTimeout(() => resolve({ code, out: text, timedOut, endedAt: Date.now() }), 100); });
  });
}
const ps = (script, argv, opts) => run('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, ...argv], opts);
const tail = (s, n = 12) => s.trim().split(/\r?\n/).slice(-n).join(' | ');

const write = (file, data) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, data); };
const read = (file) => (fs.existsSync(file) ? fs.readFileSync(file) : null);
const modemStub = (ver) => `vardefm ${ver}\n`;
let seq = 0;
const freshDir = (name) => { const d = path.join(workdir, `${name}-${++seq}`); fs.mkdirSync(d, { recursive: true }); return d; };

// ---------------------------------------------------------------- rebuild --

const git = (cwd, ...a) => execFileSync('git', ['-c', 'user.name=bundle-test', '-c', 'user.email=bundle-test@example.invalid', '-c', 'core.autocrlf=false', ...a], { cwd, encoding: 'utf8' }).trim();

// A temp repo: bundle/ from this repo's working tree (README text = readme), two
// commits (the second deletes gone.txt). Returns { dir, old, head }.
function makeRepo(readme) {
  const dir = freshDir('repo');
  git(dir, 'init', '-q');
  write(path.join(dir, '.gitattributes'), fs.readFileSync(path.join(REPO, '.gitattributes')));
  for (const f of ['rebuild-bundle.cmd', 'rebuild-bundle.ps1', 'update-station.cmd', 'update-station.ps1']) {
    write(path.join(dir, 'bundle', f), fs.readFileSync(path.join(BUNDLE_SRC, f)));
  }
  write(path.join(dir, 'bundle', 'README.txt'), readme);
  write(path.join(dir, 'server.js'), '// old server\n');
  write(path.join(dir, 'gone.txt'), 'deleted in the next commit\n');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'one');
  const old = git(dir, 'rev-parse', '--short=7', 'HEAD');
  write(path.join(dir, 'server.js'), '// new server\n');
  fs.unlinkSync(path.join(dir, 'gone.txt'));
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'two');
  return { dir, old, head: git(dir, 'rev-parse', '--short=7', 'HEAD') };
}

// A dev-PC bundle built from `old`, with modem `ver`; rebuild-bundle.ps1 is this repo's.
function makeBundle(repo, readme, ver) {
  const root = freshDir('dev');
  const b = path.join(root, 'OrtooBundle');
  const body = readme.slice(readme.subarray(0, 3).equals(BOM) ? 3 : 0);
  write(path.join(b, 'README.txt'), Buffer.concat([BOM, Buffer.from(`Built from Ortoo ${repo.old}, VardeFM ${ver}\n`), body]));
  write(path.join(b, 'vardefm.exe'), modemStub(ver));
  write(path.join(b, 'rebuild-bundle.cmd'), '@echo off\nrem the running rebuild-bundle.cmd: never replaced\n');
  write(path.join(b, 'rebuild-bundle.ps1'), fs.readFileSync(path.join(BUNDLE_SRC, 'rebuild-bundle.ps1')));
  write(path.join(b, 'update-station.ps1'), '# an old update-station.ps1\n');
  write(path.join(b, 'update-station.cmd'), '@echo off\nrem an old update-station.cmd\n');
  write(path.join(b, 'start-modem.ps1'), "$AudioIn = 'station setting'\n");
  write(path.join(b, 'Ortoo', 'server.js'), '// the bundle before\n');
  const fork = path.join(root, 'fork', 'vardefm.exe');
  write(fork, modemStub('0.3.2-ortoo.9'));
  return { root, b, fork, stick: path.join(root, 'stick', 'OrtooBundle') };
}

function rebuild(repo, bundle, answers) {
  return ps(path.join(bundle.b, 'rebuild-bundle.ps1'), ['-Bundle', bundle.b, '-Stick', bundle.stick, '-Repo', repo.dir,
    '-ForkExe', bundle.fork, '-Answers', answers.join(','), '-NoWait'], { cwd: bundle.b });
}

// The README the bundle should get: the repo's text, line 1 added, the modem line set.
function expectedReadme(text, head, ver) {
  const bom = text.subarray(0, 3).equals(BOM);
  const body = text.slice(bom ? 3 : 0).toString('latin1');
  const nl = body.indexOf('\n');
  const eol = nl > 0 && body[nl - 1] === '\r' ? '\r\n' : '\n';
  const set = body.replace(MODEM_RE, (m, a) => `${a}${ver}`);
  return Buffer.concat([bom ? BOM : Buffer.alloc(0), Buffer.from(`Built from Ortoo ${head}, VardeFM ${ver}${eol}`, 'latin1'), Buffer.from(set, 'latin1')]);
}

// Which lines (1-based) differ between two buffers.
function linesDiffer(a, b) {
  const la = a.toString('latin1').split('\n'); const lb = b.toString('latin1').split('\n');
  const d = [];
  for (let i = 0; i < Math.max(la.length, lb.length); i++) if (la[i] !== lb[i]) d.push(i + 1);
  return d;
}

const REAL_README = () => fs.readFileSync(path.join(BUNDLE_SRC, 'README.txt'));
const noBom = (b) => (b.subarray(0, 3).equals(BOM) ? b.subarray(3) : b);
const crlf = (b) => Buffer.from(b.toString('latin1').replace(/\r?\n/g, '\r\n'), 'latin1');

async function readmeScenario(text) {
  if (!hasTestMode(path.join(BUNDLE_SRC, 'rebuild-bundle.ps1'))) return;
  const repo = makeRepo(text);
  const bundle = makeBundle(repo, REAL_README(), '0.3.2-ortoo.5');
  const r = await rebuild(repo, bundle, ['y', 'y']); // deleted files: continue; the fork's modem: yes
  check(r.code === 0 && !r.timedOut, `rebuild-bundle exit ${r.code}${r.timedOut ? ' (timed out)' : ''}: ${tail(r.out, 6)}`);
  const got = read(path.join(bundle.b, 'README.txt')) || Buffer.alloc(0);
  const want = expectedReadme(text, repo.head, '0.3.2-ortoo.9');
  check(got.equals(want), `README: ${got.equals(want) ? `the repo's text, line 1 and the modem line set (${got.length} bytes)` : `differs from the expected at lines ${linesDiffer(got, want).slice(0, 5).join(', ')}; line 1 "${got.toString('latin1').split('\n')[0]}"`}`);
  const fileLines = got.toString('latin1').split('\n');
  check(/^(\ufeff|\xef\xbb\xbf)?Built from Ortoo /.test(fileLines[0]) && MODEM_RE.test(fileLines[5] || ''), `line 1 "${(fileLines[0] || '').replace(/^\xef\xbb\xbf/, '')}", line 6 "${(fileLines[5] || '').trim()}"`);
  const repoLines = text.toString('latin1').replace(/^\xef\xbb\xbf/, '').split('\n');
  const changed = fileLines.slice(1).map((l, i) => (l === repoLines[i] ? 0 : i + 2)).filter(Boolean);
  check(changed.length <= 1 && changed.every((n) => n === 6), `against the repo's text, only line 6 changed after line 1 (${changed.join(', ') || 'none'})`);
  const stickReadme = read(path.join(bundle.stick, 'README.txt'));
  check(stickReadme && stickReadme.equals(got), 'the stick\'s README.txt the same');
  for (const f of ['rebuild-bundle.ps1', 'update-station.ps1', 'update-station.cmd']) {
    const ok = (read(path.join(bundle.b, f)) || Buffer.alloc(0)).equals(fs.readFileSync(path.join(repo.dir, 'bundle', f)));
    check(ok, `${f}: ${ok ? 'from the commit' : 'NOT the commit\'s'}`);
  }
  check(/never replaced/.test(read(path.join(bundle.b, 'rebuild-bundle.cmd')).toString()), 'rebuild-bundle.cmd untouched (it is running)');
  check(/station setting/.test(read(path.join(bundle.b, 'start-modem.ps1')).toString()), 'start-modem.ps1 untouched');
  check(read(path.join(bundle.b, 'vardefm.exe')).toString() === modemStub('0.3.2-ortoo.9'), 'the fork\'s vardefm.exe in the bundle');
  const o = path.join(bundle.b, 'Ortoo');
  check(/new server/.test(String(read(path.join(o, 'server.js')))) && !fs.existsSync(path.join(o, 'gone.txt')) && !fs.existsSync(path.join(o, 'bundle')),
    `Ortoo from the commit (server.js new, gone.txt gone, no bundle/): ${fs.existsSync(o) ? fs.readdirSync(o).join(', ') : 'missing'}`);
}

async function readmeStops(text, what) {
  if (!hasTestMode(path.join(BUNDLE_SRC, 'rebuild-bundle.ps1'))) return;
  const repo = makeRepo(text);
  const bundle = makeBundle(repo, REAL_README(), '0.3.2-ortoo.5');
  const before = read(path.join(bundle.b, 'README.txt'));
  const r = await rebuild(repo, bundle, ['y', 'y']);
  check(r.code !== 0 && !r.timedOut && /modem line/i.test(r.out), `rebuild-bundle stops (exit ${r.code}), naming the modem line: ${tail(r.out, 4)}`);
  check(read(path.join(bundle.b, 'README.txt')).equals(before), `README.txt untouched (${what})`);
  check(/the bundle before/.test(String(read(path.join(bundle.b, 'Ortoo', 'server.js')))), 'Ortoo untouched');
  check(!fs.existsSync(bundle.stick), 'nothing on the stick');
}

// ---------------------------------------------------------------- station --

// A station (C:\OrtooBundle) and a stick (<drive>:\OrtooBundle) with this repo's update-station.
function makeStation({ sameBuild = false } = {}) {
  const root = freshDir('st');
  const st = path.join(root, 'station', 'OrtooBundle');
  const stickRoot = path.join(root, 'stick');
  const stick = path.join(stickRoot, 'OrtooBundle');
  write(path.join(st, 'Ortoo', 'server.js'), '// station old\n');
  write(path.join(st, 'Ortoo', 'settings.json'), '{"callsign":"N0STA"}\n');
  write(path.join(st, 'README.txt'), Buffer.concat([BOM, Buffer.from('Built from Ortoo aaaaaaa, VardeFM 0.3.2-ortoo.5\nstation\n')]));
  write(path.join(st, 'vardefm.exe'), modemStub('0.3.2-ortoo.5'));
  for (const w of ['modem', 'ortoo']) write(path.join(st, `start-${w}.cmd`), `@echo off\r\necho %CD%> "%~dp0cwd-${w}.txt"\r\n`);
  write(path.join(stick, 'Ortoo', 'server.js'), '// stick new\n');
  write(path.join(stick, 'README.txt'), Buffer.concat([BOM, Buffer.from(`Built from Ortoo ${sameBuild ? 'aaaaaaa' : 'bbbbbbb'}, VardeFM 0.3.2-ortoo.${sameBuild ? 5 : 6}\nstick\n`)]));
  write(path.join(stick, 'vardefm.exe'), modemStub(sameBuild ? '0.3.2-ortoo.5' : '0.3.2-ortoo.6'));
  for (const f of ['update-station.cmd', 'update-station.ps1']) write(path.join(stick, f), fs.readFileSync(path.join(BUNDLE_SRC, f)));
  const browser = path.join(root, 'browser.cmd');
  write(browser, '@echo off\r\necho %CD%> "%~dp0cwd-browser.txt"\r\n');
  return { root, st, stick, stickRoot, browser };
}

// Like Explorer: cmd /c <stick>\update-station.cmd, with the stick folder as the current folder.
function updateStation(s, argv, opts = {}) {
  return run('cmd.exe', ['/c', path.join(s.stick, 'update-station.cmd'), '-Dst', s.st, ...argv],
    { cwd: s.stick, env: testEnv({ ORTOO_BUNDLE_BROWSER: s.browser }), ...opts });
}

async function freePort() {
  return new Promise((resolve) => { const srv = net.createServer(); srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => resolve(port)); }); });
}
function listener(port) {
  const p = spawn(process.execPath, ['-e', `require('net').createServer().listen(${port}, '127.0.0.1'); setInterval(() => {}, 1000)`], { stdio: 'ignore', windowsHide: true });
  p.exited = false;
  p.on('exit', () => { p.exited = true; });
  return p;
}

// ------------------------------------------------------------- scenarios --

async function runAll() {
  out(`workdir ${workdir}`);

  await scenario('readme-bom', 'README text UTF-8 with BOM, LF: line 1 and the modem line set, every other byte kept; scripts, Ortoo and the stick', () => readmeScenario(REAL_README()));
  await scenario('readme-nobom', 'README text without BOM: the same', () => readmeScenario(Buffer.from(noBom(REAL_README()))));
  await scenario('readme-crlf', 'README text with CRLF: the same, line 1 ends CRLF', () => readmeScenario(crlf(REAL_README())));
  await scenario('readme-no-modem-line', 'no modem line in the README text: stops before changing anything', () => {
    const t = REAL_README().toString('latin1').replace(/^\s*vardefm\.exe\s+the VardeFM \S+.*\n/m, '');
    return readmeStops(Buffer.from(t, 'latin1'), 'no modem line');
  });
  await scenario('readme-two-modem-lines', 'two modem lines in the README text: stops before changing anything', () => {
    const t = REAL_README().toString('latin1').replace(/^(\s*vardefm\.exe\s+the VardeFM \S+.*\n)/m, '$1$1');
    return readmeStops(Buffer.from(t, 'latin1'), 'two modem lines');
  });

  await scenario('strict-prompts', 'y / yes / n / no only: "yep" and a pasted command are asked again', async () => {
    if (!hasTestMode(path.join(BUNDLE_SRC, 'rebuild-bundle.ps1')) || !hasTestMode(path.join(BUNDLE_SRC, 'update-station.ps1'))) return;
    // rebuild-bundle: deleted files -> "yes"; the fork's modem -> "yep", "git status", "n"
    const repo = makeRepo(REAL_README());
    const bundle = makeBundle(repo, REAL_README(), '0.3.2-ortoo.5');
    const r = await rebuild(repo, bundle, ['yes', 'yep', 'git status --short', 'n']);
    const asked = (r.out.match(/answer y, yes, n or no/gi) || []).length;
    check(r.code === 0 && asked === 2, `rebuild-bundle: asked again ${asked} times (wanted 2), exit ${r.code}: ${tail(r.out, 4)}`);
    check(read(path.join(bundle.b, 'vardefm.exe')).toString() === modemStub('0.3.2-ortoo.5'), 'rebuild-bundle: "n" kept the bundle\'s modem ("yep" was not a yes)');
    // update-station: the same build -> "Update anyway?" "yep", "git push", "no"
    const s = makeStation({ sameBuild: true });
    const u = await updateStation(s, ['-Ports', String(await freePort()), '-NoStart', '-NoWait', '-Answers', 'yep,git push,no'], { timeoutMs: 40000 });
    const asked2 = (u.out.match(/answer y, yes, n or no/gi) || []).length;
    check(!u.timedOut && asked2 === 2, `update-station: asked again ${asked2} times (wanted 2)${u.timedOut ? ', timed out' : ''}: ${tail(u.out, 4)}`);
    check(/station old/.test(String(read(path.join(s.st, 'Ortoo', 'server.js')))), 'update-station: "no": nothing copied');
    // answers run out: stops, never waits for the keyboard
    const s2 = makeStation({ sameBuild: true });
    const u2 = await updateStation(s2, ['-Ports', String(await freePort()), '-NoStart', '-NoWait', '-Answers', 'maybe'], { timeoutMs: 40000 });
    check(!u2.timedOut && u2.code !== 0 && /No answer left/.test(u2.out), `answers run out: ${u2.timedOut ? 'waited (timed out)' : `exit ${u2.code}: ${tail(u2.out, 2)}`} (wanted a stop, "No answer left")`);
  });

  await scenario('test-mode-guards', 'test mode with the real ports (update-station) or no -Stick (rebuild-bundle): stops before acting', async () => {
    if (!hasTestMode(path.join(BUNDLE_SRC, 'update-station.ps1')) || !hasTestMode(path.join(BUNDLE_SRC, 'rebuild-bundle.ps1'))) return;
    // -Dst a temp station, -Ports left at 3000, 8300; the "n" answers stop it before any change even if the guard failed.
    const s = makeStation();
    const u = await run('cmd.exe', ['/c', path.join(s.stick, 'update-station.cmd'), '-Dst', s.st, '-NoStart', '-NoWait', '-Answers', 'n,n,n'],
      { cwd: s.stick, env: testEnv({ ORTOO_BUNDLE_BROWSER: s.browser }), timeoutMs: 40000 });
    check(u.code !== 0 && /Test mode/.test(u.out), `update-station with ports 3000, 8300: exit ${u.code}: ${tail(u.out, 2)}`);
    check(/station old/.test(String(read(path.join(s.st, 'Ortoo', 'server.js')))) && !fs.readdirSync(s.st).some((f) => /backup/.test(f)), 'the station untouched');
    // rebuild-bundle without -Stick: "n" to the deleted files stops it before the stick even if the guard failed.
    const repo = makeRepo(REAL_README());
    const bundle = makeBundle(repo, REAL_README(), '0.3.2-ortoo.5');
    const before = read(path.join(bundle.b, 'README.txt'));
    const r = await ps(path.join(bundle.b, 'rebuild-bundle.ps1'), ['-Bundle', bundle.b, '-Repo', repo.dir, '-ForkExe', bundle.fork, '-Answers', 'n', '-NoWait'], { cwd: bundle.b });
    check(r.code !== 0 && /Test mode/.test(r.out), `rebuild-bundle without -Stick: exit ${r.code}: ${tail(r.out, 2)}`);
    check(read(path.join(bundle.b, 'README.txt')).equals(before) && !fs.existsSync(`${bundle.b}-backup-${new Date().toISOString().slice(5, 7)}${new Date().toISOString().slice(8, 10)}`), 'the bundle untouched, no backup');
  });

  await scenario('station-update', 'update-station.cmd from the stick: modem, Ortoo and browser start in the station folder; the stick free during the countdown; closes by itself', async () => {
    if (!hasTestMode(path.join(BUNDLE_SRC, 'update-station.ps1'))) return;
    const s = makeStation();
    let msgAt = 0; let renamed = null;
    const u = await updateStation(s, ['-Ports', String(await freePort()), '-Answers', 'y'], {
      timeoutMs: 60000,
      onOut: (text) => {
        if (msgAt || !/You can remove the stick now/.test(text)) return;
        msgAt = Date.now();
        setTimeout(() => {
          try { fs.renameSync(s.stickRoot, `${s.stickRoot}-out`); fs.renameSync(`${s.stickRoot}-out`, s.stickRoot); renamed = 'ok'; } catch (err) { renamed = err.code || err.message; }
        }, 3000);
      },
    });
    check(msgAt > 0, `"You can remove the stick now" printed: ${tail(u.out, 5)}`);
    check(renamed === 'ok', `the stick folder renamed 3 s into the countdown: ${renamed}`);
    const closeS = msgAt ? (u.endedAt - msgAt) / 1000 : -1;
    check(!u.timedOut && closeS >= 9 && closeS <= 14, `the window closed by itself ${closeS.toFixed(1)} s after it (10 s countdown)${u.timedOut ? '; timed out' : ''}`);
    for (const [w, f] of [['modem', path.join(s.st, 'cwd-modem.txt')], ['Ortoo', path.join(s.st, 'cwd-ortoo.txt')], ['browser', path.join(s.root, 'cwd-browser.txt')]]) {
      const cwd = (read(f) || '').toString().trim();
      check(cwd && same(cwd, s.st), `${w} started in ${cwd || '(not started)'}`);
    }
    const log = String(read(path.join(s.st, 'update-log.txt')) || '');
    check(/Ortoo:\s+Built from Ortoo bbbbbbb/.test(log) && /Modem:\s+vardefm 0\.3\.2-ortoo\.6\s+\(updated\)/.test(log) && /You can remove the stick now/.test(log),
      `update-log.txt: ${log.trim().split(/\r?\n/).slice(-6).join(' | ') || '(none)'}`);
    check(/stick new/.test(String(read(path.join(s.st, 'Ortoo', 'server.js')))) && /N0STA/.test(String(read(path.join(s.st, 'Ortoo', 'settings.json')))),
      'Ortoo updated, settings.json kept');
    check(String(read(path.join(s.st, 'vardefm-previous.exe'))) === modemStub('0.3.2-ortoo.5') && String(read(path.join(s.st, 'vardefm.exe'))) === modemStub('0.3.2-ortoo.6'),
      'vardefm.exe updated, the old one kept as vardefm-previous.exe');
  });

  await scenario('station-ports', 'stops only what listens on -Ports (test ports; never 3000 / 8300)', async () => {
    if (!hasTestMode(path.join(BUNDLE_SRC, 'update-station.ps1'))) return;
    const [p1, p2] = [await freePort(), await freePort()];
    check(![p1, p2].some((p) => p === 3000 || p === 8300), `test ports ${p1}, ${p2}`);
    const a = listener(p1); const b = listener(p2);
    await sleep(1500);
    const s = makeStation();
    const u = await updateStation(s, ['-Ports', String(p1), '-NoStart', '-NoWait', '-Answers', 'y'], { timeoutMs: 40000 });
    await sleep(1000);
    check(!u.timedOut && u.code === 0, `update-station exit ${u.code}: ${tail(u.out, 4)}`);
    check(a.exited, `the listener on ${p1} (in -Ports) stopped`);
    check(!b.exited, `the listener on ${p2} (not in -Ports) still running`);
    for (const p of [a, b]) { try { p.kill(); } catch { /* gone */ } }
  });
}

async function main() {
  let fatal = null;
  try { await runAll(); } catch (err) { fatal = err; }
  console.log('');
  for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name.padEnd(22)} ${r.title}  (${r.secs} s)`);
  if (fatal) console.log(`ERROR ${fatal.stack}`);
  const passed = results.filter((r) => r.ok).length;
  console.log(`\n${passed} passed, ${results.length - passed} failed (of ${results.length})${!fatal && passed === results.length ? ' - ALL PASS' : ''}`);
  console.log(`logs: ${workdir}`);
  process.exit(!fatal && passed === results.length ? 0 : 1);
}
main();
