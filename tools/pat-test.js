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
//   /api/settings can't set it.
// profile: Pat runs in its own profile outside the data folder (<data>-Pat:
//   XDG_CONFIG_HOME, XDG_DATA_HOME, XDG_STATE_HOME, XDG_CACHE_HOME there), even
//   for "pat version"; <profile>\config\pat exists before Pat first runs (else
//   Pat moves an old %USERPROFILE%\.wl2k mailbox into it); PAT_ variables of
//   Ortoo's own environment never reach Pat.

'use strict';

const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');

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
async function startServer(env = {}) {
  const logFile = path.join(workdir, 'server.out');
  const fd = fs.openSync(logFile, 'a');
  const proc = spawn(process.execPath, [SERVER_JS], {
    env: { ...process.env, ORTOO_SETTINGS: SETTINGS, PORT: String(HTTP), ORTOO_DOCUMENTS: path.join(workdir, 'Documents'),
      PAT_MYCALL: 'W0RONG', PAT_HTTPADDR: '0.0.0.0:8080', // the user's own: must not reach Ortoo's Pat
      NODE_OPTIONS: `--require "${FAKE_PAT.replace(/\\/g, '/')}"`, HTTP_PROXY: 'http://127.0.0.1:9', HTTPS_PROXY: 'http://127.0.0.1:9', ...env },
    stdio: ['ignore', fd, fd], windowsHide: true,
  });
  fs.closeSync(fd);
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
      check(secs < 12, `answered in ${secs.toFixed(1)} s (under 12)`);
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
  } finally {
    await stopServer();
    for (const s of held) s.close();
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
