// pat-test.js: Winlink (Pat) from Ortoo's menu bar, internet only. Never
// contacts Winlink: Pat is tools/fake-pat.js in a copy of node.exe (see there),
// and HTTP_PROXY / HTTPS_PROXY point at a dead local port all the same.
//
//   node tools/pat-test.js [workdir] [--only name,name]
//
// The modem ports in the test's settings (9970 / 9971, KISS 9972) are held by
// silent listeners, so this Ortoo never reaches a real modem. HTTP 3570.
// Data folder <workdir>\data; Pat's profile is then <workdir>\data-Pat.
//
// path-*: POST /api/pat/path { path } sets Settings' pat.exe: only a file named
//   pat.exe that answers "pat version"; refused (and never run) from another
//   site's page, a Host that is not this computer, another computer
//   (ORTOO_TEST_LOCAL_ADDRESS, see path-remote), or not as JSON. POST
//   /api/settings can't set it. A pat.exe Windows does not start (spawn
//   UNKNOWN), run or read (EPERM), or no longer there: a short text without
//   the path ("Windows did not start this pat.exe." / "This pat.exe is
//   missing.", then "Windows security may have blocked (removed) it: see
//   Windows Security > Protection history. The rest of Ortoo works."); the
//   path and the error code go to the debug log (path-blocked, path-denied,
//   path-gone). Open: "Windows did not start Pat. ..." (open-blocked); gone:
//   "Pat is missing. ... Your Pat settings and mail are safe." (open-gone).
//   Browse as the path (browse-blocked). A pat.exe that runs but answers
//   wrongly, or crashes, keeps its own reason.
// profile: Pat runs in its own profile outside the data folder (<data>-Pat:
//   XDG_CONFIG_HOME, XDG_DATA_HOME, XDG_STATE_HOME, XDG_CACHE_HOME there), even
//   for "pat version"; <profile>\config\pat exists before Pat first runs (else
//   Pat moves an old %USERPROFILE%\.wl2k mailbox into it); PAT_ variables of
//   Ortoo's own environment never reach Pat.
// open-*: POST /api/pat/open starts Pat once ("pat.exe http --addr
//   127.0.0.1:<free port>", PAT_VARAFM_ADDR=127.0.0.1:1 every start,
//   PAT_MYCALL = Ortoo's call without the SSID only while Pat has no
//   config.json), waits for Pat's /api/status, answers its /ui address and
//   writes the chat line; then the same Pat again; one Pat for two clicks at
//   once; an Ortoo ended hard ends its Pat too; a Pat <profile>\ortoo-pat.json
//   names that answers is used, not a second one;
//   Pat's passwords never reach Ortoo's settings, state or logs; a crash, a
//   port taken (once: another port; always: given up) or no answer shows
//   Pat's last line and leaves no Pat; no pat.exe: needPath with the
//   Releases page. Refused as path-* is.
// browse-*: POST /api/pat/browse (Browse for pat.exe...): the picked file is
//   checked and saved as path-* does; cancelled: nothing changes; refused as
//   path-* is. The picker is ORTOO_TEST_PAT_PICK (tests only: a file holding
//   the "picked" path, empty for Cancel), never a real dialog here.
// stop-* / update-*: Stop Ortoo (POST /api/stop; ORTOO_STOP_CMD a stub that
//   records its run) and Install (POST /api/update/install; a fake GitHub and
//   ORTOO_UPDATE_CMD, as update-test): Pat idle: ended, no question; Pat
//   connected or dialing: 409 { patBusy } naming the station, nothing run, Pat
//   untouched; again with patForce: POST /api/disconnect to Pat, its end
//   awaited (ORTOO_PAT_DISCONNECT_WAIT_MS, 2 s here, when Pat never
//   disconnects), Pat ended, then Stop / the update; meanwhile Winlink is
//   refused ("stopping"). stop-race: two Stops at once while Pat answers
//   slowly: one runs. update-race: during Install's wait for Pat, a check by
//   hand starts nothing, Winlink and a second Install are refused.
// path-next: pat.exe changed while Pat runs (Settings > Winlink (Pat)...): saved, the answer and
//   GET /api/pat say nextStart (the running Pat keeps going; the new one at Pat's next start);
//   Open keeps the running Pat; back to its own pat.exe: nextStart false.
// open-first/open-again also: not saved once yet (Pat wrote its default config.json): the url
//   is Pat's settings page /ui/config; GET /api/pat saved false.
// open-saved: config.json changed after Pat wrote it (garbage: never read): saved, /ui;
//   { config: true } (Settings > Winlink (Pat)... > Pat's settings): /ui/config all the same.
// saved-before: a config.json there before Ortoo first started Pat: /ui; a fresh profile:
//   /ui/config; saved, then a new Pat: /ui.
// setup-*: Station Setup's Change... (POST /api/station-setup; ORTOO_SETUP_CMD
//   a stub) as Stop: Pat idle: ended, Setup started; connected: 409 { patBusy }
//   ("Opening Station Setup ends that connection."), nothing started; with
//   patForce: disconnect, Pat ended, then Setup.
// update-race also: Change... during Install's wait for Pat is refused (review 3).
// setup-race: two Change... at once while Pat answers slowly: one Setup, one 409.
// adopt-exit: a Pat found through ortoo-pat.json (not Ortoo's child) is left
//   running when Ortoo stops (Ctrl+C), its record kept: its pid is never
//   killed unless that Pat still answers (Stop: ended).
// ortoo-ctrlc: Ortoo stopped with a console Ctrl+C ends its Pat (one that
//   ignores the Ctrl+C itself, as Pat during a session does).

'use strict';

const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');
const http = require('http');
const { spawn, spawnSync } = require('child_process');
const { fakeGitHub, release } = require('./update/fake-github');
const crypto = require('crypto');

const APP_DIR = path.join(__dirname, '..');
const SERVER_JS = path.join(APP_DIR, 'server.js');
const FAKE_PAT = path.join(__dirname, 'fake-pat.js');
const args = process.argv.slice(2);
const onlyAt = args.indexOf('--only');
const only = onlyAt >= 0 ? args.splice(onlyAt, 2)[1].split(',') : null;
const workdir = args[0] || fs.mkdtempSync(path.join(os.tmpdir(), 'ortoo-pat-test-'));
const HTTP = 3570;
const MODEM_PORTS = [9970, 9971, 9972];
const DATA = path.join(workdir, 'data');
const PICK = path.join(workdir, 'pick.txt'); // what the test picker "picks" (ORTOO_TEST_PAT_PICK)
const SETTINGS = path.join(DATA, 'settings.json');
const PAT_HOME = path.join(workdir, 'data-Pat');
const CALL = 'N3LO-4';
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
const t0 = Date.now();
const out = (...p) => console.log(`[${String(((Date.now() - t0) / 1000).toFixed(1)).padStart(5)} s]`, ...p);

const results = [];
let checks;
const check = (ok, what) => { checks.push(!!ok); out(`   ${ok ? 'ok  ' : 'FAIL'} ${what}`); return !!ok; };
async function scenario(name, title, fn) {
  if (only && !only.includes(name)) return;
  out(`--- ${name}: ${title}`);
  checks = [];
  try { await fn(); } catch (err) { check(false, `error: ${err.stack}`); }
  results.push({ name, title, ok: checks.length > 0 && checks.every(Boolean) });
}

// true once fn() is truthy within ms, else false.
async function becomes(fn, ms) {
  const end = Date.now() + ms;
  for (;;) { try { if (await fn()) return true; } catch { /* not yet */ } if (Date.now() > end) return false; await sleep(100); }
}
const readText = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return null; } };
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
const pidAlive = (pid) => { try { process.kill(pid, 0); return true; } catch (err) { return err.code === 'EPERM'; } };

// A folder with a copy of node.exe named `name` that plays Pat as behaviour says.
function fakePat(folder, behaviour = {}, name = 'pat.exe') {
  const dir = path.join(workdir, folder);
  fs.mkdirSync(dir, { recursive: true });
  const exe = path.join(dir, name);
  if (!fs.existsSync(exe)) fs.copyFileSync(process.execPath, exe);
  fs.writeFileSync(path.join(dir, 'behaviour.json'), JSON.stringify(behaviour));
  return { dir, exe, runs: () => (readText(path.join(dir, 'runs.log')) || '').split('\n').filter(Boolean).map((l) => JSON.parse(l)),
    status: (s) => fs.writeFileSync(path.join(dir, 'status.json'), JSON.stringify(s)) };
}

function holdPort(port) {
  return new Promise((resolve, reject) => {
    const srv = net.createServer((sock) => { sock.on('error', () => {}); });
    srv.once('error', (err) => reject(new Error(`port ${port} is in use (${err.code}): stop what uses it, then run this again`)));
    srv.listen(port, '127.0.0.1', () => resolve(srv));
  });
}

// opts: headers (merged over the JSON ones), localAddress, raw (body as is), timeout.
function api(method, p, body, opts = {}) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : Buffer.from(opts.raw ? body : JSON.stringify(body));
    const headers = { ...(data ? { 'Content-Type': 'application/json', 'Content-Length': data.length } : {}), ...(opts.headers || {}) };
    const req = http.request({ host: '127.0.0.1', port: opts.port || HTTP, path: p, method, timeout: opts.timeout || 20000, headers,
      ...(opts.localAddress ? { localAddress: opts.localAddress } : {}) }, (res) => {
      let txt = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { txt += c; });
      res.on('end', () => { let json = null; try { json = JSON.parse(txt); } catch { /* not JSON */ } resolve({ status: res.statusCode, json, txt }); });
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    req.end(data);
  });
}

async function waitUp(ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try { if ((await api('GET', '/api/state', undefined, { timeout: 2000 })).status === 200) return true; } catch { /* not yet */ }
    await sleep(200);
  }
  return false;
}

function writeSettings(extra = {}) {
  fs.mkdirSync(DATA, { recursive: true });
  const old = readJson(SETTINGS) || {};
  fs.writeFileSync(SETTINGS, JSON.stringify({ callsign: CALL, varaCmdPort: MODEM_PORTS[0], varaDataPort: MODEM_PORTS[1], kissPort: MODEM_PORTS[2],
    downloadDir: path.join(workdir, 'Received'), checkUpdates: false, ...old, ...extra }, null, 2));
}

let server = null;
const CONPTY_RUN = path.join(__dirname, 'conpty-run.ps1');
async function startServer(env = {}, { ctrlc = false } = {}) {
  const logFile = path.join(workdir, 'server.out');
  const fd = fs.openSync(logFile, 'a');
  const cmd = ctrlc
    ? ['powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', CONPTY_RUN, process.execPath, SERVER_JS]]
    : [process.execPath, [SERVER_JS]];
  const proc = spawn(cmd[0], cmd[1], {
    env: { ...process.env, ORTOO_SETTINGS: SETTINGS, PORT: String(HTTP), ORTOO_DOCUMENTS: path.join(workdir, 'Documents'),
      ORTOO_PAT_START_WAIT_MS: '3000', ORTOO_TEST_PAT_PICK: PICK, ORTOO_PAT_DISCONNECT_WAIT_MS: '2000',
      PAT_MYCALL: 'W0RONG', PAT_HTTPADDR: '0.0.0.0:8080', // the user's own: must not reach Ortoo's Pat
      NODE_OPTIONS: `--require "${FAKE_PAT.replace(/\\/g, '/')}"`, HTTP_PROXY: 'http://127.0.0.1:9', HTTPS_PROXY: 'http://127.0.0.1:9', ...env },
    stdio: [ctrlc ? 'pipe' : 'ignore', fd, fd], windowsHide: true,
    cwd: workdir, // so path-bad's relative "good\\pat.exe" names a real pat.exe from Ortoo's folder
  });
  fs.closeSync(fd);
  if (ctrlc) proc.ctrlc = () => proc.stdin.write('ctrlc\n');
  proc.exited = new Promise((resolve) => proc.once('exit', (code) => resolve(code)));
  server = proc;
  if (!await waitUp(15000)) throw new Error('Ortoo did not start (see server.out)');
  return proc;
}
function stopServer() {
  const proc = server;
  server = null;
  return new Promise((resolve) => {
    if (!proc || proc.exitCode !== null) return resolve();
    const t = setTimeout(resolve, 3000);
    proc.once('exit', () => { clearTimeout(t); resolve(); });
    proc.kill();
  });
}
const settingsNow = async () => (await api('GET', '/api/settings')).json || {};
const logTexts = async () => (((await api('GET', '/api/state')).json || {}).log || []).map((l) => l.text || '');
const httpRuns = (fp) => fp.runs().filter((r) => r.args && r.args[0] === 'http');
const open = () => api('POST', '/api/pat/open', {});
// pat.exe that Windows will not start or read (as when Windows security blocks it): the reason says so.
// Short texts, no path: the path and the error code go to the debug log (debugHas).
const BLOCKED = /Windows security may have (?:blocked|removed) it: see Windows Security > Protection history\./;
const HELP_B = 'Windows security may have blocked it: see Windows Security > Protection history. The rest of Ortoo works.';
const HELP_R = 'Windows security may have removed it: see Windows Security > Protection history. The rest of Ortoo works.';
const PATH_START = `Windows did not start this pat.exe. ${HELP_B}`;
const PATH_GONE = `This pat.exe is missing. ${HELP_R}`;
const OPEN_START = `Windows did not start Pat. ${HELP_B}`;
const GONE = 'Pat is missing. Windows security may have removed it: see Windows Security > Protection history. Get Pat again, or choose another pat.exe. Your Pat settings and mail are safe.';
const debugHas = (...words) => { const t = readText(path.join(DATA, 'ortoo-debug.log')) || ''; return t.split('\n').some((l) => words.every((w) => l.includes(w))); };
const NOT_EXE = 'not an exe (as a blocked or damaged pat.exe)';
function unrunnable(folder) {
  const dir = path.join(workdir, folder);
  fs.mkdirSync(dir, { recursive: true });
  const exe = path.join(dir, 'pat.exe');
  fs.writeFileSync(exe, NOT_EXE);
  return exe;
}
const icacls = (exe, ...a) => spawnSync('icacls', [exe, ...a], { encoding: 'utf8', windowsHide: true });
async function gone(pid, ms = 4000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (!pidAlive(pid)) return true; await sleep(100); }
  return !pidAlive(pid);
}
// Ends every fake Pat still running from these folders (between scenarios).
async function endPats(...fps) {
  for (const fp of fps) for (const r of httpRuns(fp)) if (pidAlive(r.pid)) { try { process.kill(r.pid); } catch { /* gone */ } await gone(r.pid); }
}
const patUp = (port) => api('GET', '/api/status', undefined, { port, timeout: 2000 }).then((r) => r.status === 200, () => false);

async function run() {
  out(`workdir ${workdir}`);
  const held = [];
  for (const p of MODEM_PORTS) held.push(await holdPort(p));
  writeSettings();
  await startServer();
  try {
    const good = fakePat('good');
    const other = fakePat('other');
    const named = fakePat('named', {}, 'notpat.exe');
    const garbage = fakePat('garbage', { version: 'garbage' });
    const hang = fakePat('hang', { version: 'hang' });

    await scenario('open-nopath', 'no pat.exe yet: needPath and the Releases page, nothing run', async () => {
      const r = await open();
      check(r.status === 409, `409 (${r.status} ${r.txt.slice(0, 200)})`);
      check(r.json && r.json.needPath === true, 'needPath: true');
      check(r.json && r.json.releases === 'https://github.com/la5nta/pat/releases', `the Releases page (${r.json && r.json.releases})`);
    });

    await scenario('path-ok', 'a pat.exe that answers "pat version" is saved', async () => {
      const r = await api('POST', '/api/pat/path', { path: good.exe });
      check(r.status === 200, `200 (${r.status} ${r.txt.slice(0, 200)})`);
      check(r.json && r.json.path === good.exe, `answers the path (${r.json && r.json.path})`);
      check((await settingsNow()).patPath === good.exe, 'GET /api/settings: patPath is that pat.exe');
      check((readJson(SETTINGS) || {}).patPath === good.exe, 'settings.json has it');
      const runs = good.runs();
      check(runs.length === 1 && JSON.stringify(runs[0].args) === '["version"]', `run once as "pat version" (${JSON.stringify(runs.map((x) => x.args))})`);
    });

    await scenario('profile', "Pat's own profile outside the data folder, even for \"pat version\"", async () => {
      const r = good.runs()[0] || { env: {} };
      const want = { XDG_CONFIG_HOME: 'config', XDG_DATA_HOME: 'data', XDG_STATE_HOME: 'state', XDG_CACHE_HOME: 'cache' };
      for (const [k, sub] of Object.entries(want)) check(r.env[k] === path.join(PAT_HOME, sub), `${k} = ${path.join(PAT_HOME, sub)} (${r.env[k]})`);
      const rel = path.relative(DATA, PAT_HOME);
      check(rel.startsWith('..'), `the profile is not inside the data folder (${PAT_HOME})`);
      check(r.configDirExisted === true, '<profile>\\config\\pat existed before Pat ran (no .wl2k migration)');
      check(!('PAT_MYCALL' in r.env) && !('PAT_HTTPADDR' in r.env), `no PAT_ variable from Ortoo's environment (${JSON.stringify(r.env)})`);
      check(r.cwd && path.resolve(r.cwd).toLowerCase() === PAT_HOME.toLowerCase(), `run in the profile folder (${r.cwd})`);
    });

    await scenario('path-name', 'a file not named pat.exe is refused, and never run', async () => {
      const r = await api('POST', '/api/pat/path', { path: named.exe });
      check(r.status === 400, `400 (${r.status} ${r.txt.slice(0, 200)})`);
      check(r.json && /pat\.exe/.test(r.json.error || ''), `the reason names pat.exe (${r.json && r.json.error})`);
      check(named.runs().length === 0, 'notpat.exe was not run');
      check((await settingsNow()).patPath === good.exe, 'patPath unchanged');
    });

    await scenario('path-garbage', 'a pat.exe that answers something else is refused', async () => {
      const r = await api('POST', '/api/pat/path', { path: garbage.exe });
      check(r.status === 400, `400 (${r.status} ${r.txt.slice(0, 200)})`);
      check(r.json && /pat version/i.test(r.json.error || ''), `the reason says it did not answer "pat version" (${r.json && r.json.error})`);
      check((await settingsNow()).patPath === good.exe, 'patPath unchanged');
    });

    await scenario('path-hang', 'a pat.exe that never answers is refused in time, and ended', async () => {
      const s = Date.now();
      const r = await api('POST', '/api/pat/path', { path: hang.exe });
      const secs = (Date.now() - s) / 1000;
      check(r.status === 400, `400 (${r.status} ${r.txt.slice(0, 200)})`);
      check(secs < 16, `answered in ${secs.toFixed(1)} s (under 16: PAT_VERSION_MS 10 s)`);
      const runs = hang.runs();
      await sleep(500);
      check(runs.length === 1 && !pidAlive(runs[0].pid), `its process is gone (${runs.map((x) => `${x.pid} ${pidAlive(x.pid) ? 'alive' : 'gone'}`).join(', ')})`);
      check((await settingsNow()).patPath === good.exe, 'patPath unchanged');
    });

    await scenario('path-bad', 'missing, relative, a folder, empty: refused', async () => {
      for (const p of [path.join(workdir, 'none', 'pat.exe'), 'pat.exe', 'good\\pat.exe', good.dir, '', 42]) {
        const r = await api('POST', '/api/pat/path', { path: p });
        check(r.status === 400, `${JSON.stringify(p)}: 400 (${r.status} ${r.txt.slice(0, 160)})`);
      }
      check((await settingsNow()).patPath === good.exe, 'patPath unchanged');
    });

    await scenario('path-blocked', 'a pat.exe Windows does not start (spawn UNKNOWN): Windows security may have blocked it', async () => {
      const exe = unrunnable('blocked');
      const r = await api('POST', '/api/pat/path', { path: exe });
      const e = (r.json && r.json.error) || '';
      check(r.status === 400, `400 (${r.status} ${r.txt.slice(0, 200)})`);
      check(e === PATH_START, `"${PATH_START}" (${e})`);
      check(debugHas(exe, 'UNKNOWN'), 'the path and the error code in the debug log');
      check(!/did not answer/.test(e), 'not "did not answer"');
      check((await settingsNow()).patPath === good.exe, 'patPath unchanged');
    });

    await scenario('path-denied', 'a pat.exe Windows does not let Ortoo run or read (EPERM): Windows security may have blocked it', async () => {
      const d = fakePat('denied');
      const u = process.env.USERNAME;
      const a = icacls(d.exe, '/deny', `${u}:(RX)`);
      try {
        check(a.status === 0, `run and read denied (icacls ${a.status} ${(a.stdout || '').trim().slice(0, 80)})`);
        const r = await api('POST', '/api/pat/path', { path: d.exe });
        const e = (r.json && r.json.error) || '';
        check(r.status === 400 && e === PATH_START, `400, "${PATH_START}" (${r.status} ${e})`);
        check(debugHas(d.exe, 'EPERM'), 'the path and EPERM in the debug log');
      } finally { icacls(d.exe, '/remove:d', u); }
      check(d.runs().length === 0, 'it never ran');
      check((await settingsNow()).patPath === good.exe, 'patPath unchanged');
    });

    await scenario('path-gone', 'a pat.exe no longer there: Windows security may have blocked it', async () => {
      const exe = path.join(workdir, 'none', 'pat.exe');
      const r = await api('POST', '/api/pat/path', { path: exe });
      const e = (r.json && r.json.error) || '';
      check(r.status === 400 && e === PATH_GONE, `400, "${PATH_GONE}" (${r.status} ${e})`);
      check(debugHas(exe), 'the path in the debug log');
      const g = await api('POST', '/api/pat/path', { path: garbage.exe });
      check(!BLOCKED.test((g.json && g.json.error) || ''), `a pat.exe that runs but answers something else: its own reason, not "blocked" (${g.json && g.json.error})`);
    });

    await scenario('path-settings', 'POST /api/settings does not set patPath', async () => {
      const r = await api('POST', '/api/settings', { patPath: other.exe, fontSize: (await settingsNow()).fontSize });
      check(r.status === 200, `200 (${r.status})`);
      check((await settingsNow()).patPath === good.exe, 'patPath unchanged');
      check(other.runs().length === 0, 'that pat.exe was not run');
    });

    await scenario('path-origin', "another site's page: refused, pat.exe never run", async () => {
      const r = await api('POST', '/api/pat/path', { path: other.exe }, { headers: { Origin: 'http://evil.example' } });
      check(r.status === 403, `403 (${r.status} ${r.txt.slice(0, 160)})`);
      const n = await api('POST', '/api/pat/path', { path: other.exe }, { headers: { Origin: 'null' } });
      check(n.status === 403, `Origin null: 403 (${n.status})`);
      check(other.runs().length === 0, 'not run');
      check((await settingsNow()).patPath === good.exe, 'patPath unchanged');
    });

    await scenario('path-host', 'a Host that is not this computer (DNS rebinding): refused, never run', async () => {
      const h = `evil.example:${HTTP}`;
      const r = await api('POST', '/api/pat/path', { path: other.exe }, { headers: { Host: h, Origin: `http://${h}` } });
      check(r.status === 403, `Host and Origin ${h}: 403 (${r.status} ${r.txt.slice(0, 160)})`);
      const r2 = await api('POST', '/api/pat/path', { path: other.exe }, { headers: { Host: h } });
      check(r2.status === 403, `Host ${h}, no Origin: 403 (${r2.status})`);
      const ok = await api('POST', '/api/pat/path', { path: good.exe }, { headers: { Host: `localhost:${HTTP}`, Origin: `http://localhost:${HTTP}` } });
      check(ok.status === 200, `Host localhost:${HTTP} (the page by that name): 200 (${ok.status} ${ok.txt.slice(0, 160)})`);
      check(other.runs().length === 0, 'not run');
      check((await settingsNow()).patPath === good.exe, 'patPath unchanged');
    });

    await scenario('path-remote', 'a request from another computer: refused, never run', async () => {
      // This PC can't connect from another loopback address (127.0.0.2: EACCES), so Ortoo is
      // restarted with ORTOO_TEST_LOCAL_ADDRESS=127.0.0.9 (tests only; it can only narrow what is
      // this computer): the test's 127.0.0.1 is then another computer's address.
      await stopServer();
      await startServer({ ORTOO_TEST_LOCAL_ADDRESS: '127.0.0.9' });
      try {
        const r = await api('POST', '/api/pat/path', { path: other.exe });
        check(r.status === 403, `403 (${r.status} ${r.txt.slice(0, 160)})`);
        check(other.runs().length === 0, 'not run');
        check((await settingsNow()).patPath === good.exe, 'patPath unchanged');
      } finally {
        await stopServer();
        await startServer();
      }
    });

    await scenario('path-form', 'not sent as JSON (a form of another site could): refused, never run', async () => {
      const r = await api('POST', '/api/pat/path', `{"path":${JSON.stringify(other.exe)}}`, { raw: true, headers: { 'Content-Type': 'text/plain' } });
      check(r.status === 415, `text/plain: 415 (${r.status} ${r.txt.slice(0, 160)})`);
      check(other.runs().length === 0, 'not run');
      check((await settingsNow()).patPath === good.exe, 'patPath unchanged');
    });

    const crash = fakePat('crash', { http: 'crash' });
    const once = fakePat('once', { http: 'portTakenOnce' });
    const taken = fakePat('taken', { http: 'portTaken' });
    const hung = fakePat('hung', { http: 'hang' });
    const stubborn = fakePat('stubborn', { ignoreCtrlC: true });
    const cfgFile = path.join(PAT_HOME, 'config', 'pat', 'config.json');
    let first = null;

    await scenario('open-first', 'first start: Pat on a free 127.0.0.1 port, the variables, the chat line', async () => {
      const r = await open();
      check(r.status === 200, `200 (${r.status} ${r.txt.slice(0, 300)})`);
      const port = r.json && r.json.port;
      // Not saved once yet (Pat wrote its default config.json at this start): Pat's settings page.
      check(r.json && r.json.url === `http://127.0.0.1:${port}/ui/config`, `url http://127.0.0.1:<port>/ui/config, not saved yet (${r.json && r.json.url})`);
      const g = await api('GET', '/api/pat');
      check(g.json && g.json.saved === false, `GET /api/pat: saved false (${g.txt.slice(0, 200)})`);
      const runs = httpRuns(good);
      check(runs.length === 1, `one "pat http" run (${runs.length})`);
      const x = runs[0] || { args: [], env: {} };
      first = x;
      check(JSON.stringify(x.args) === JSON.stringify(['http', '--addr', `127.0.0.1:${port}`]), `args http --addr 127.0.0.1:${port} (${JSON.stringify(x.args)})`);
      check(x.env.PAT_VARAFM_ADDR === '127.0.0.1:1', `PAT_VARAFM_ADDR=127.0.0.1:1 (${x.env.PAT_VARAFM_ADDR})`);
      check(x.env.PAT_MYCALL === 'N3LO', `PAT_MYCALL=N3LO, Ortoo's ${CALL} without the SSID (${x.env.PAT_MYCALL})`);
      check(x.env.XDG_CONFIG_HOME === path.join(PAT_HOME, 'config') && x.env.XDG_STATE_HOME === path.join(PAT_HOME, 'state'), 'the profile\'s XDG folders');
      check(!('PAT_HTTPADDR' in x.env), 'no PAT_HTTPADDR from Ortoo\'s environment');
      check(await patUp(port), `Pat answers on 127.0.0.1:${port}`);
      const want = `Winlink (Pat) opened on 127.0.0.1:${port}, internet only. Ortoo keeps the modem.`;
      check((await logTexts()).includes(want), `chat line "${want}"`);
    });

    await scenario('open-again', 'a second click: the same Pat, nothing started', async () => {
      const r = await open();
      check(r.status === 200 && first && r.json.port === Number(first.args[2].split(':')[1]), `200, the same port (${r.status} ${r.txt.slice(0, 160)})`);
      check(httpRuns(good).length === 1, `still one run (${httpRuns(good).length})`);
      check(r.json && /\/ui\/config$/.test(r.json.url), `still Pat's settings page: not saved yet (${r.json && r.json.url})`);
    });

    await scenario('open-saved', "saved once (config.json changed after Pat wrote it; Ortoo never reads it): Pat's main page", async () => {
      check(fs.existsSync(cfgFile), 'Pat wrote its config.json');
      await sleep(50);
      fs.writeFileSync(cfgFile, 'not JSON: Ortoo must not read it, only see that it changed');
      const g = await api('GET', '/api/pat');
      check(g.json && g.json.saved === true, `GET /api/pat: saved (${g.txt.slice(0, 200)})`);
      const r = await open();
      check(r.status === 200 && r.json && r.json.url === `http://127.0.0.1:${r.json.port}/ui`, `url .../ui (${r.status} ${r.txt.slice(0, 160)})`);
      const c = await api('POST', '/api/pat/open', { config: true });
      check(c.status === 200 && c.json && c.json.url === `http://127.0.0.1:${r.json.port}/ui/config`, `{ config: true } (Pat's settings): .../ui/config, the same Pat (${c.status} ${c.txt.slice(0, 160)})`);
    });

    await scenario('open-two', 'Pat gone, two clicks at once: one new Pat', async () => {
      process.kill(first.pid);
      check(await gone(first.pid), 'the first Pat ended (by the test)');
      const [a, b] = await Promise.all([open(), open()]);
      check(a.status === 200 && b.status === 200, `both 200 (${a.status}, ${b.status} ${b.txt.slice(0, 160)})`);
      check(a.json && b.json && a.json.port === b.json.port, `the same port (${a.json && a.json.port}, ${b.json && b.json.port})`);
      check(httpRuns(good).length === 2, `one more run (${httpRuns(good).length} in all)`);
    });

    await scenario('open-hard-end', 'Ortoo ended hard: its Pat ends too (a child in libuv\'s job object)', async () => {
      const before = httpRuns(good);
      const pid = before[before.length - 1].pid;
      const rec = readJson(path.join(PAT_HOME, 'ortoo-pat.json'));
      check(rec && rec.pid === pid, `<profile>\\ortoo-pat.json names Pat (${JSON.stringify(rec)})`);
      await stopServer(); // TerminateProcess: no shutdown handler runs
      check(await gone(pid), 'Pat ended with Ortoo');
      await startServer();
      const r = await open();
      check(r.status === 200, `a click starts a new Pat (${r.status} ${r.txt.slice(0, 160)})`);
      check(httpRuns(good).length === before.length + 1, `one new run (${httpRuns(good).length - before.length})`);
    });

    await scenario('open-adopt', 'a Pat that ortoo-pat.json names and that answers (another Ortoo of this data folder): used, no second one', async () => {
      await endPats(good);
      await stopServer();
      const port = 3579;
      const own = spawn(good.exe, ['http', '--addr', `127.0.0.1:${port}`], { env: { ...process.env, NODE_OPTIONS: `--require "${FAKE_PAT.replace(/\\/g, '/')}"` }, stdio: 'ignore', windowsHide: true });
      let up = false;
      for (let i = 0; i < 50 && !up; i++) { up = await patUp(port); if (!up) await sleep(100); }
      fs.writeFileSync(path.join(PAT_HOME, 'ortoo-pat.json'), JSON.stringify({ pid: own.pid, port, exe: good.exe }));
      await startServer();
      const n = httpRuns(good).length;
      const r = await open();
      check(r.status === 200 && r.json.port === port, `200, port ${port} (${r.status} ${r.txt.slice(0, 160)})`);
      check(httpRuns(good).length === n, `no new run (${httpRuns(good).length - n})`);
      const g = await api('GET', '/api/pat');
      check(g.json && g.json.path === good.exe && g.json.nextStart === false, `its pat.exe from the record: nextStart false (${g.txt.slice(0, 200)})`);
      // A record whose Pat is gone: forgotten, a new Pat started.
      own.kill();
      await gone(own.pid);
      const r2 = await open();
      check(r2.status === 200 && r2.json.port !== port, `Pat gone: a new one (${r2.status} ${r2.txt.slice(0, 160)})`);
      check(httpRuns(good).length === n + 1, `one new run (${httpRuns(good).length - n})`);
      const rec = readJson(path.join(PAT_HOME, 'ortoo-pat.json')) || {};
      check(rec.exe === good.exe && rec.port === r2.json.port, `ortoo-pat.json names its pat.exe (${JSON.stringify(rec)})`);
    });

    await scenario('open-config', 'with a config.json: no PAT_MYCALL; its passwords reach nothing of Ortoo\'s', async () => {
      await endPats(good);
      fs.writeFileSync(cfgFile, JSON.stringify({ mycall: 'N3LO', secure_login_password: 'PW-MARK-7731',
        auxiliary_addresses: [{ address: 'AUX-MARK-5521', password: 'AUXPW-MARK-9917' }] }));
      const r = await open();
      check(r.status === 200, `200 (${r.status} ${r.txt.slice(0, 200)})`);
      const runs = httpRuns(good);
      const x = runs[runs.length - 1] || { env: {} };
      check(!('PAT_MYCALL' in x.env), `no PAT_MYCALL (${x.env.PAT_MYCALL})`);
      check(x.env.PAT_VARAFM_ADDR === '127.0.0.1:1', 'PAT_VARAFM_ADDR=127.0.0.1:1 again');
      const texts = [JSON.stringify((await api('GET', '/api/state')).json), JSON.stringify(await settingsNow()), readText(path.join(workdir, 'server.out')) || ''];
      for (const f of fs.readdirSync(DATA)) { const t = readText(path.join(DATA, f)); if (t !== null) texts.push(t); }
      const all = texts.join('\n');
      for (const m of ['PW-MARK-7731', 'AUX-MARK-5521', 'AUXPW-MARK-9917']) check(!all.includes(m), `${m} in none of state, settings, server output, data folder files`);
    });

    // Sets Settings' pat.exe through the API (it must pass the check).
    const usePat = async (fp) => { await endPats(good, crash, once, taken, hung, stubborn); const r = await api('POST', '/api/pat/path', { path: fp.exe }); if (r.status !== 200) throw new Error(`could not set ${fp.exe}: ${r.txt}`); };

    await scenario('saved-before', "a config.json there before Ortoo ever started Pat (copied from another Pat): saved, Pat's main page", async () => {
      await endPats(good, crash, once, taken, hung, stubborn);
      await stopServer();
      fs.rmSync(PAT_HOME, { recursive: true, force: true });
      fs.mkdirSync(path.dirname(cfgFile), { recursive: true });
      fs.writeFileSync(cfgFile, JSON.stringify({ mycall: 'N3LO' }));
      await startServer();
      const r = await open();
      check(r.status === 200 && r.json && /\/ui$/.test(r.json.url), `url .../ui (${r.status} ${r.txt.slice(0, 160)})`);
      const n = httpRuns(good).length;
      // And a fresh profile again: Pat writes its default, not saved: .../ui/config.
      await endPats(good);
      await stopServer();
      fs.rmSync(PAT_HOME, { recursive: true, force: true });
      await startServer();
      const r2 = await open();
      check(r2.status === 200 && r2.json && /\/ui\/config$/.test(r2.json.url) && httpRuns(good).length === n + 1, `fresh: .../ui/config (${r2.txt.slice(0, 160)})`);
      await sleep(50);
      fs.writeFileSync(cfgFile, JSON.stringify({ mycall: 'N3LO', locator: 'FN20' }));
      await endPats(good);
      const r3 = await open();
      check(r3.status === 200 && r3.json && /\/ui$/.test(r3.json.url), `saved, then a new Pat: .../ui (${r3.txt.slice(0, 160)})`);
      // A Pat that writes no config.json at its start: none there, not saved: .../ui/config.
      const nocfg = fakePat('nocfg', { writeConfig: false });
      await endPats(good);
      await stopServer();
      fs.rmSync(PAT_HOME, { recursive: true, force: true });
      await startServer();
      await api('POST', '/api/pat/path', { path: nocfg.exe });
      const r4 = await open();
      check(r4.status === 200 && r4.json && /\/ui\/config$/.test(r4.json.url) && !fs.existsSync(cfgFile), `no config.json at all: .../ui/config (${r4.txt.slice(0, 160)})`);
      const g4 = await api('GET', '/api/pat');
      check(g4.json && g4.json.saved === false, `saved false (${g4.txt.slice(0, 160)})`);
      await endPats(nocfg);
      await api('POST', '/api/pat/path', { path: good.exe });
    });

    await scenario('path-next', 'pat.exe changed while Pat runs: saved, nextStart; the running Pat is kept', async () => {
      await usePat(good);
      const g0 = await api('GET', '/api/pat');
      check(g0.status === 200 && g0.json && g0.json.path === good.exe && g0.json.nextStart === false, `GET /api/pat, no Pat: { path, nextStart: false } (${g0.status} ${g0.txt.slice(0, 200)})`);
      const o = await open();
      check(o.status === 200, `open (${o.status})`);
      const g1 = await api('GET', '/api/pat');
      check(g1.json && g1.json.nextStart === false, `Pat runs from it: nextStart false (${g1.txt.slice(0, 200)})`);
      const r = await api('POST', '/api/pat/path', { path: other.exe });
      check(r.status === 200 && r.json && r.json.path === other.exe && r.json.nextStart === true, `another pat.exe: 200 nextStart (${r.status} ${r.txt.slice(0, 200)})`);
      const g2 = await api('GET', '/api/pat');
      check(g2.json && g2.json.path === other.exe && g2.json.nextStart === true, `GET: the new path, nextStart (${g2.txt.slice(0, 200)})`);
      const o2 = await open();
      check(o2.status === 200 && o.json && o2.json && o2.json.port === o.json.port, `Open: the same Pat (${o.json && o.json.port} / ${o2.json && o2.json.port})`);
      check(httpRuns(other).length === 0, 'the new pat.exe not started');
      const u = await api('POST', '/api/pat/path', { path: good.exe.toUpperCase() });
      check(u.status === 200 && u.json && u.json.nextStart === false, `the running one in capitals: nextStart false (Windows paths) (${u.status} ${u.txt.slice(0, 200)})`);
      const b = await api('POST', '/api/pat/path', { path: good.exe });
      check(b.status === 200 && b.json && b.json.nextStart === false, `back to the running one: nextStart false (${b.txt.slice(0, 200)})`);
      await endPats(good, other);
    });

    await scenario('open-crash', 'Pat crashes at start: its last line, no Pat left', async () => {
      await usePat(crash);
      const r = await open();
      check(r.status === 500, `500 (${r.status})`);
      check(r.json && /panic: fake crash/.test(r.json.error || ''), `Pat's last line (${r.json && r.json.error})`);
      check((await logTexts()).some((t) => /panic: fake crash/.test(t)), 'and in the chat');
      const runs = httpRuns(crash);
      check(runs.length === 1 && !pidAlive(runs[0].pid), 'one run, gone');
    });

    await scenario('open-taken-once', 'Pat exits 0 with "port taken" once: another port, Pat runs', async () => {
      await usePat(once);
      const r = await open();
      check(r.status === 200, `200 (${r.status} ${r.txt.slice(0, 200)})`);
      check(httpRuns(once).length === 2, `two runs (${httpRuns(once).length})`);
      check(r.json && await patUp(r.json.port), 'Pat answers');
    });

    await scenario('open-taken', 'Pat says "port taken" every time: given up after 3, its line shown', async () => {
      await usePat(taken);
      const r = await open();
      check(r.status === 500, `500 (${r.status})`);
      check(r.json && /Only one usage/.test(r.json.error || ''), `Pat's line (${r.json && r.json.error})`);
      check(httpRuns(taken).length === 3, `three runs (${httpRuns(taken).length})`);
    });

    await scenario('open-hang', 'Pat never answers: given up (ORTOO_PAT_START_WAIT_MS 3 s), Pat ended', async () => {
      await usePat(hung);
      const s0 = Date.now();
      const r = await open();
      const secs = (Date.now() - s0) / 1000;
      check(r.status === 500, `500 (${r.status} ${r.txt.slice(0, 200)})`);
      check(secs >= 2.5 && secs < 9, `after about 3 s (${secs.toFixed(1)} s)`);
      check(r.json && /starting/.test(r.json.error || ''), `Pat's last line (${r.json && r.json.error})`);
      const runs = httpRuns(hung);
      check(runs.length === 1 && await gone(runs[0].pid), 'Pat ended');
    });

    await scenario('open-refused', "another site's page, Host, computer, not JSON: refused, nothing started", async () => {
      await usePat(good);
      const n = httpRuns(good).length;
      const o = await api('POST', '/api/pat/open', {}, { headers: { Origin: 'http://evil.example' } });
      check(o.status === 403, `Origin evil.example: 403 (${o.status})`);
      const h = await api('POST', '/api/pat/open', {}, { headers: { Host: `evil.example:${HTTP}` } });
      check(h.status === 403, `Host evil.example: 403 (${h.status})`);
      const f = await api('POST', '/api/pat/open', '{}', { raw: true, headers: { 'Content-Type': 'text/plain' } });
      check(f.status === 415, `text/plain: 415 (${f.status})`);
      await stopServer();
      await startServer({ ORTOO_TEST_LOCAL_ADDRESS: '127.0.0.9' });
      const c = await open();
      check(c.status === 403, `another computer: 403 (${c.status})`);
      await stopServer();
      await startServer();
      check(httpRuns(good).length === n, `nothing started (${httpRuns(good).length - n} runs)`);
    });

    await scenario('open-gone', 'pat.exe no longer there: needPath, with the reason', async () => {
      await usePat(once);
      await endPats(once);
      fs.rmSync(once.exe);
      const r = await open();
      check(r.status === 409 && r.json && r.json.needPath === true, `409 needPath (${r.status} ${r.txt.slice(0, 200)})`);
      check(r.json && r.json.error === GONE, `"${GONE}" (${r.json && r.json.error})`);
      check(debugHas(once.exe, 'ENOENT'), 'the path and the error code in the debug log');
    });

    await scenario('open-blocked', 'pat.exe set, then Windows does not start it (spawn UNKNOWN): 500, Windows security may have blocked it', async () => {
      const b = fakePat('blk');
      await usePat(b);
      await endPats(b);
      fs.writeFileSync(b.exe, NOT_EXE);
      const r = await open();
      const e = (r.json && r.json.error) || '';
      check(r.status === 500 && !(r.json && r.json.needPath), `500 (${r.status} ${r.txt.slice(0, 200)})`);
      check(e === OPEN_START, `"${OPEN_START}" (${e})`);
      check(debugHas(b.exe, 'UNKNOWN'), 'the path and the error code in the debug log');
      check((await logTexts()).some((t) => t === OPEN_START), 'and in the chat');
      const c = await (async () => { await usePat(crash); return open(); })();
      check(c.status === 500 && !BLOCKED.test((c.json && c.json.error) || ''), `a Pat that starts and crashes: its own line, not "blocked" (${c.json && c.json.error})`);
    });

    await scenario('browse-ok', 'Browse: the picked pat.exe is checked and saved', async () => {
      await usePat(good);
      fs.writeFileSync(PICK, other.exe);
      const r = await api('POST', '/api/pat/browse', {});
      check(r.status === 200 && r.json && r.json.path === other.exe, `200, the path (${r.status} ${r.txt.slice(0, 200)})`);
      check((await settingsNow()).patPath === other.exe, 'patPath is the picked pat.exe');
      check(other.runs().some((x) => x.args[0] === 'version'), 'it was checked with "pat version"');
    });

    await scenario('browse-cancel', 'Browse cancelled: path null, nothing changes', async () => {
      fs.writeFileSync(PICK, '');
      const r = await api('POST', '/api/pat/browse', {});
      check(r.status === 200 && r.json && r.json.path === null, `200, path null (${r.status} ${r.txt.slice(0, 200)})`);
      check((await settingsNow()).patPath === other.exe, 'patPath unchanged');
    });

    await scenario('browse-bad', 'Browse picks a file not named pat.exe, or one that does not answer: refused', async () => {
      fs.writeFileSync(PICK, named.exe);
      const r = await api('POST', '/api/pat/browse', {});
      check(r.status === 400, `notpat.exe: 400 (${r.status} ${r.txt.slice(0, 200)})`);
      fs.writeFileSync(PICK, garbage.exe);
      const g = await api('POST', '/api/pat/browse', {});
      check(g.status === 400, `garbage: 400 (${g.status} ${g.txt.slice(0, 200)})`);
      check((await settingsNow()).patPath === other.exe, 'patPath unchanged');
      check(!BLOCKED.test((g.json && g.json.error) || ''), 'garbage: not "blocked"');
    });

    await scenario('browse-blocked', 'Browse picks a pat.exe Windows does not start: 400, Windows security may have blocked it (not "Could not open the picker")', async () => {
      const exe = unrunnable('blocked-pick');
      fs.writeFileSync(PICK, exe);
      const r = await api('POST', '/api/pat/browse', {});
      const e = (r.json && r.json.error) || '';
      check(r.status === 400, `400 (${r.status} ${r.txt.slice(0, 200)})`);
      check(e === PATH_START, `"${PATH_START}" (${e})`);
      check(debugHas(exe, 'UNKNOWN'), 'the path and the error code in the debug log');
      check((await settingsNow()).patPath === other.exe, 'patPath unchanged');
    });

    await scenario('browse-refused', "Browse from another site's page or Host, not as JSON: refused", async () => {
      fs.writeFileSync(PICK, good.exe);
      const o = await api('POST', '/api/pat/browse', {}, { headers: { Origin: 'http://evil.example' } });
      check(o.status === 403, `Origin evil.example: 403 (${o.status})`);
      const h = await api('POST', '/api/pat/browse', {}, { headers: { Host: `evil.example:${HTTP}` } });
      check(h.status === 403, `Host evil.example: 403 (${h.status})`);
      const f = await api('POST', '/api/pat/browse', '{}', { raw: true, headers: { 'Content-Type': 'text/plain' } });
      check(f.status === 415, `text/plain: 415 (${f.status})`);
      check((await settingsNow()).patPath === other.exe, 'patPath unchanged');
    });

    await scenario('ortoo-ctrlc', 'Ortoo stopped with a console Ctrl+C ends its Pat (one that ignores Ctrl+C)', async () => {
      await usePat(stubborn);
      await stopServer();
      const proc = await startServer({}, { ctrlc: true });
      const r = await open();
      check(r.status === 200, `Pat started (${r.status} ${r.txt.slice(0, 160)})`);
      const runs = httpRuns(stubborn);
      const pid = runs.length ? runs[runs.length - 1].pid : 0;
      proc.ctrlc();
      const code = await Promise.race([proc.exited, sleep(8000).then(() => 'still running')]);
      check(code !== 'still running', `Ortoo exited (${code})`);
      check(pid && await gone(pid), `Pat (pid ${pid}) ended with Ortoo`);
      check(!fs.existsSync(path.join(PAT_HOME, 'ortoo-pat.json')), 'ortoo-pat.json removed');
      server = null;
      await startServer();
    });

    // ---- Stop Ortoo and update (step e) ----
    const STUB = path.join(workdir, 'stop-stub.js');
    const STUB_LOG = path.join(workdir, 'stop-stub.log');
    const STOP_PS1 = path.join(workdir, 'ortoo-stop.ps1');
    fs.writeFileSync(STUB, `require('fs').appendFileSync(${JSON.stringify(STUB_LOG)}, JSON.stringify({ t: Date.now(), argv: process.argv.slice(2) }) + '\\n');\n`);
    fs.writeFileSync(STOP_PS1, '# never run: ORTOO_STOP_CMD stands in\r\n');
    const stubRuns = () => (readText(STUB_LOG) || '').split('\n').filter(Boolean).map((l) => JSON.parse(l));
    const SETUP_STUB = path.join(workdir, 'setup-stub.js');
    const SETUP_LOG = path.join(workdir, 'setup-stub.log');
    const SETUP_PS1 = path.join(workdir, 'ortoo-setup.ps1');
    fs.writeFileSync(SETUP_STUB, `require('fs').appendFileSync(${JSON.stringify(SETUP_LOG)}, JSON.stringify({ t: Date.now(), argv: process.argv.slice(2) }) + '\\n');\n`);
    fs.writeFileSync(SETUP_PS1, '# never run: ORTOO_SETUP_CMD stands in\r\n');
    const setupRuns = () => (readText(SETUP_LOG) || '').split('\n').filter(Boolean).map((l) => JSON.parse(l));
    // A fresh Ortoo that Start "started" (run.json names it), with Pat (pat) running in `status`.
    async function stopReady(fp, status, env = {}) {
      await endPats(good, crash, once, taken, hung, stubborn, fp);
      await stopServer();
      fs.rmSync(STUB_LOG, { force: true });
      fs.rmSync(SETUP_LOG, { force: true });
      fp.status({ connected: false, dialing: false, remote_addr: '' });
      const proc = await startServer({ ORTOO_STOP_CMD: STUB, ORTOO_STOP_PS1: STOP_PS1, ORTOO_SETUP_CMD: SETUP_STUB, ORTOO_SETUP_PS1: SETUP_PS1, ...env });
      fs.writeFileSync(path.join(DATA, 'run.json'), JSON.stringify({ ortoo: { pid: proc.pid, started: new Date().toISOString(), exe: process.execPath } }));
      const r = await api('POST', '/api/pat/path', { path: fp.exe });
      if (r.status !== 200) throw new Error(`pat.exe not set: ${r.txt}`);
      const o = await open();
      if (o.status !== 200) throw new Error(`Pat did not open: ${o.txt}`);
      fp.status(status);
      const runs = httpRuns(fp);
      return runs[runs.length - 1].pid;
    }
    const disconnects = (fp) => fp.runs().filter((x) => x.disconnect);
    const quiet = fakePat('quiet', {});
    const deaf = fakePat('deaf', { disconnectClears: false });

    await scenario('stop-idle', 'Stop Ortoo with Pat idle: no question, Pat ended, then Stop', async () => {
      const pid = await stopReady(quiet, { connected: false, dialing: false });
      const r = await api('POST', '/api/stop', {});
      check(r.status === 202, `202 (${r.status} ${r.txt.slice(0, 200)})`);
      check(await gone(pid), 'Pat ended');
      check(disconnects(quiet).length === 0, 'no disconnect sent (not in a session)');
      check(await becomes(() => stubRuns().length === 1, 3000), 'Stop ran');
    });

    await scenario('stop-busy', 'Stop Ortoo with Pat connected: asked first; then disconnect, Pat ended, Stop', async () => {
      const n0 = disconnects(quiet).length;
      const pid = await stopReady(quiet, { connected: true, dialing: false, remote_addr: 'W1AW-10' });
      const r = await api('POST', '/api/stop', {});
      check(r.status === 409 && r.json && r.json.patBusy === true, `409 patBusy (${r.status} ${r.txt.slice(0, 200)})`);
      check(r.json && /Winlink \(Pat\)/.test(r.json.error) && /W1AW-10/.test(r.json.error), `the reason names Winlink (Pat) and W1AW-10 (${r.json && r.json.error})`);
      await sleep(300);
      check(stubRuns().length === 0 && pidAlive(pid) && disconnects(quiet).length === n0, 'nothing run, Pat untouched');
      const f = await api('POST', '/api/stop', { patForce: true });
      check(f.status === 202, `patForce: 202 (${f.status} ${f.txt.slice(0, 200)})`);
      const d = disconnects(quiet);
      check(d.length === n0 + 1, `POST /api/disconnect sent to Pat once (${d.length - n0})`);
      check(await gone(pid), 'Pat ended');
      check(await becomes(() => stubRuns().length === 1, 3000), 'Stop ran');
      const st = stubRuns()[0];
      check(st && d.length && d[d.length - 1].t < st.t, 'the disconnect before Stop');
      const o = await open();
      check(o.status === 409 && /stopping/i.test(o.txt), `Winlink while stopping: 409 (${o.status} ${o.txt.slice(0, 160)})`);
    });

    await scenario('stop-dialing', 'Stop Ortoo with Pat dialing: asked first', async () => {
      await stopReady(quiet, { connected: false, dialing: true });
      const r = await api('POST', '/api/stop', {});
      check(r.status === 409 && r.json && r.json.patBusy === true, `409 patBusy (${r.status} ${r.txt.slice(0, 200)})`);
      check(r.json && /dialing/i.test(r.json.error), `the reason says dialing (${r.json && r.json.error})`);
    });

    await scenario('stop-deaf', 'Pat never disconnects: ended after ORTOO_PAT_DISCONNECT_WAIT_MS (2 s), then Stop', async () => {
      const pid = await stopReady(deaf, { connected: true, dialing: false, remote_addr: 'W1AW-10' });
      const s0 = Date.now();
      const f = await api('POST', '/api/stop', { patForce: true });
      const secs = (Date.now() - s0) / 1000;
      check(f.status === 202, `patForce: 202 (${f.status} ${f.txt.slice(0, 200)})`);
      check(secs >= 1.8 && secs < 8, `after about 2 s (${secs.toFixed(1)} s)`);
      check(disconnects(deaf).length === 1, 'disconnect sent once');
      check(await gone(pid), 'Pat ended');
      check(await becomes(() => stubRuns().length === 1, 3000), 'Stop ran');
    });

    await scenario('update-busy', 'Install with Pat connected: asked first; then disconnect, Pat ended, the update', async () => {
      const GH = 7985;
      const gh = await fakeGitHub(GH);
      try {
        const API = `http://127.0.0.1:${GH}`;
        const bytes = crypto.randomBytes(200000);
        gh.reply = { status: 200, json: release('0.1.2', { base: API, asset: { size: bytes.length, digest: `sha256:${crypto.createHash('sha256').update(bytes).digest('hex')}` } }) };
        gh.download = { bytes, mode: 'ok' };
        const n0 = disconnects(quiet).length;
        const pid = await stopReady(quiet, { connected: true, dialing: false, remote_addr: 'W1AW-10' },
          { ORTOO_UPDATE_API: API, ORTOO_UPDATE_AS: '0.1.1', ORTOO_UPDATE_TIMEOUT_MS: '1500', ORTOO_UPDATE_CMD: path.join(__dirname, 'update', 'fake-launcher.js') });
        const c = await api('POST', '/api/update/check', {});
        check(c.status === 200 && c.json.update && c.json.update.latest && c.json.update.latest.newer, `the check finds 0.1.2 (${c.status} ${c.txt.slice(0, 160)})`);
        const r = await api('POST', '/api/update/install', { version: '0.1.2' });
        check(r.status === 409 && r.json && r.json.patBusy === true, `409 patBusy (${r.status} ${r.txt.slice(0, 200)})`);
        check(r.json && /Winlink \(Pat\)/.test(r.json.error) && /W1AW-10/.test(r.json.error), `the reason (${r.json && r.json.error})`);
        await sleep(300);
        check(pidAlive(pid) && disconnects(quiet).length === n0, 'Pat untouched');
        const f = await api('POST', '/api/update/install', { version: '0.1.2', patForce: true });
        check(f.status === 202, `patForce: 202 (${f.status} ${f.txt.slice(0, 200)})`);
        check(disconnects(quiet).length === n0 + 1, 'disconnect sent once');
        check(await gone(pid), 'Pat ended');
      } finally { await gh.close(); }
    });

    const slow = fakePat('slow', { statusDelayMs: 800 });
    await scenario('stop-race', 'two Stops at once while Pat answers slowly: one runs, the other is refused', async () => {
      await stopReady(slow, { connected: false, dialing: false });
      const rs = await Promise.all([api('POST', '/api/stop', {}), api('POST', '/api/stop', {})]);
      const st = rs.map((r) => r.status).sort();
      check(JSON.stringify(st) === '[202,409]', `202 and 409 (${rs.map((r) => `${r.status} ${r.txt.slice(0, 80)}`).join(' / ')})`);
      await sleep(1500);
      check(stubRuns().length === 1, `Stop ran once (${stubRuns().length})`);
    });

    await scenario('setup-race', "two Change... at once while Pat answers slowly: one Setup, the other refused", async () => {
      await stopReady(slow, { connected: false, dialing: false });
      const rs = await Promise.all([api('POST', '/api/station-setup', {}), api('POST', '/api/station-setup', {})]);
      const st = rs.map((r) => r.status).sort();
      check(JSON.stringify(st) === '[202,409]', `202 and 409 (${rs.map((r) => `${r.status} ${r.txt.slice(0, 80)}`).join(' / ')})`);
      await sleep(1500);
      check(setupRuns().length === 1, `Setup ran once (${setupRuns().length})`);
    });

    await scenario('update-race', "during Install's wait for Pat: a check starts nothing; Winlink and a second Install refused", async () => {
      const GH = 7987;
      const gh = await fakeGitHub(GH);
      try {
        const API = `http://127.0.0.1:${GH}`;
        const bytes = crypto.randomBytes(200000);
        gh.reply = { status: 200, json: release('0.1.2', { base: API, asset: { size: bytes.length, digest: `sha256:${crypto.createHash('sha256').update(bytes).digest('hex')}` } }) };
        gh.download = { bytes, mode: 'ok' };
        const pid = await stopReady(deaf, { connected: true, dialing: false, remote_addr: 'W1AW-10' },
          { ORTOO_UPDATE_API: API, ORTOO_UPDATE_AS: '0.1.1', ORTOO_UPDATE_TIMEOUT_MS: '1500', ORTOO_UPDATE_CMD: path.join(__dirname, 'update', 'fake-launcher.js') });
        const c = await api('POST', '/api/update/check', {});
        check(c.status === 200 && c.json.update.latest.newer, `the check finds 0.1.2 (${c.status})`);
        const first = api('POST', '/api/update/install', { version: '0.1.2', patForce: true }); // waits 2 s for Pat
        await sleep(600);
        const asked = gh.requests.filter((r) => /releases\/latest/.test(r.path)).length;
        const c2 = await api('POST', '/api/update/check', {});
        check(c2.status === 200 && c2.json.update && c2.json.update.phase !== 'checking', `a check meanwhile: no new check (${c2.status} ${c2.json && c2.json.update && c2.json.update.phase})`);
        check(gh.requests.filter((r) => /releases\/latest/.test(r.path)).length === asked, 'GitHub not asked again');
        const o = await open();
        check(o.status === 409, `Winlink meanwhile: 409 (${o.status} ${o.txt.slice(0, 120)})`);
        const t2 = Date.now();
        const i2 = await api('POST', '/api/update/install', { version: '0.1.2', patForce: true });
        const s2 = (Date.now() - t2) / 1000;
        check(i2.status === 409 && s2 < 0.5, `a second Install: 409 at once, not after Pat's wait (${i2.status} in ${s2.toFixed(1)} s: ${i2.txt.slice(0, 120)})`);
        const ch = await api('POST', '/api/station-setup', { patForce: true });
        check(ch.status === 409 && setupRuns().length === 0, `Change... meanwhile: 409, no Setup (${ch.status} ${ch.txt.slice(0, 120)})`);
        const f = await first;
        check(f.status === 202, `the first Install: 202 (${f.status} ${f.txt.slice(0, 160)})`);
        check(await gone(pid), 'Pat ended');
      } finally { await gh.close(); }
    });

    await scenario('setup-idle', "Station Setup's Change... with Pat idle: no question, Pat ended, then Setup", async () => {
      const n0 = disconnects(quiet).length;
      const pid = await stopReady(quiet, { connected: false, dialing: false });
      const r = await api('POST', '/api/station-setup', {});
      check(r.status === 202, `202 (${r.status} ${r.txt.slice(0, 200)})`);
      check(await gone(pid), 'Pat ended');
      check(disconnects(quiet).length === n0, 'no disconnect sent');
      check(await becomes(() => setupRuns().length === 1, 3000), 'Setup started');
    });

    await scenario('setup-busy', "Change... with Pat connected: asked first; Change anyway: disconnect, Pat ended, Setup", async () => {
      const n0 = disconnects(quiet).length;
      const pid = await stopReady(quiet, { connected: true, dialing: false, remote_addr: 'W1AW-10' });
      const r = await api('POST', '/api/station-setup', {});
      check(r.status === 409 && r.json && r.json.patBusy === true, `409 patBusy (${r.status} ${r.txt.slice(0, 200)})`);
      check(r.json && r.json.error === 'Winlink (Pat) is connected to W1AW-10. Opening Station Setup ends that connection.', `the text (${r.json && r.json.error})`);
      await sleep(300);
      check(setupRuns().length === 0 && pidAlive(pid) && disconnects(quiet).length === n0, 'nothing started, Pat untouched');
      const t = await fetch(`http://127.0.0.1:${HTTP}/api/station-setup`, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify({ patForce: true }) });
      const tj = await t.json().catch(() => null);
      check(t.status === 409 && tj && tj.patBusy === true, `patForce not as JSON (a form): asked all the same (${t.status} ${JSON.stringify(tj)})`);
      check(setupRuns().length === 0 && pidAlive(pid), 'still nothing started');
      const f = await api('POST', '/api/station-setup', { patForce: true });
      check(f.status === 202, `patForce: 202 (${f.status} ${f.txt.slice(0, 200)})`);
      const d = disconnects(quiet);
      check(d.length === n0 + 1, `disconnect sent once (${d.length - n0})`);
      check(await gone(pid), 'Pat ended');
      check(await becomes(() => setupRuns().length === 1, 3000), 'Setup started');
      const st = setupRuns()[0];
      check(st && d.length && d[d.length - 1].t < st.t, 'the disconnect before Setup');
      const o = await open();
      check(o.status === 409, `Winlink while Setup opens: 409 (${o.status} ${o.txt.slice(0, 160)})`);
    });

    await scenario('adopt-exit', "a Pat found through ortoo-pat.json is left running when Ortoo stops; Stop ends it while it answers", async () => {
      await endPats(good, quiet, deaf, slow);
      await stopServer();
      const port = 3578;
      const own = spawn(good.exe, ['http', '--addr', `127.0.0.1:${port}`], { env: { ...process.env, NODE_OPTIONS: `--require "${FAKE_PAT.replace(/\\/g, '/')}"` }, stdio: 'ignore', windowsHide: true });
      let up = false;
      for (let i = 0; i < 50 && !up; i++) { up = await patUp(port); if (!up) await sleep(100); }
      fs.mkdirSync(PAT_HOME, { recursive: true }); // run alone (--only), no Pat has made it yet
      fs.writeFileSync(path.join(PAT_HOME, 'ortoo-pat.json'), JSON.stringify({ pid: own.pid, port }));
      const proc = await startServer({}, { ctrlc: true });
      await api('POST', '/api/pat/path', { path: good.exe });
      const r = await open();
      check(r.status === 200 && r.json.port === port, `found it (${r.status} ${r.txt.slice(0, 120)})`);
      proc.ctrlc();
      const code = await Promise.race([proc.exited, sleep(8000).then(() => 'still running')]);
      server = null;
      check(code !== 'still running', `Ortoo exited (${code})`);
      await sleep(500);
      check(pidAlive(own.pid), 'that Pat still runs (not ours to kill on exit)');
      const rec = readJson(path.join(PAT_HOME, 'ortoo-pat.json'));
      check(rec && rec.pid === own.pid, 'ortoo-pat.json kept');
      // A Stop-ready Ortoo again (as stopReady, but without ending any Pat): it finds the same Pat.
      fs.rmSync(STUB_LOG, { force: true });
      const p2 = await startServer({ ORTOO_STOP_CMD: STUB, ORTOO_STOP_PS1: STOP_PS1 });
      fs.writeFileSync(path.join(DATA, 'run.json'), JSON.stringify({ ortoo: { pid: p2.pid, started: new Date().toISOString(), exe: process.execPath } }));
      const n = httpRuns(good).length;
      const r2 = await open();
      check(r2.status === 200 && r2.json.port === port && httpRuns(good).length === n, `the same Pat found again (${r2.status} ${r2.txt.slice(0, 100)})`);
      const s = await api('POST', '/api/stop', {});
      check(s.status === 202 && await gone(own.pid), `Stop ends it while it answers (${s.status})`);
      try { own.kill(); } catch { /* gone */ }
    });
  } finally {
    await stopServer();
    for (const s of held) s.close();
    for (const d of fs.readdirSync(workdir)) { // no fake Pat left running
      for (const l of (readText(path.join(workdir, d, 'runs.log')) || '').split('\n').filter(Boolean)) {
        const r = JSON.parse(l);
        if (r.args && r.args[0] === 'http' && pidAlive(r.pid)) { try { process.kill(r.pid); } catch { /* gone */ } }
      }
    }
  }
}

run().catch((err) => { out(`ERROR ${err.stack}`); results.push({ name: 'run', title: err.message, ok: false }); }).finally(() => {
  console.log('');
  for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name.padEnd(16)} ${r.title}`);
  const passed = results.filter((r) => r.ok).length;
  console.log(`\n${passed} passed, ${results.length - passed} failed (of ${results.length})${passed === results.length && passed ? ' - ALL PASS' : ''}`);
  console.log(`workdir ${workdir}`);
  process.exit(passed === results.length && passed ? 0 : 1);
});
