// datadir-test.js — Ortoo's data folder (the folder of ORTOO_SETTINGS), as the
// installer uses it: %LOCALAPPDATA%\Ortoo, which may not exist yet.
//
//   node tools/datadir-test.js [workdir] [--only name,name]
//
// missing-folder: ORTOO_SETTINGS points into a folder that does not exist (two
//   levels deep). The server creates it at startup: the debug log is written
//   there from the first line, and the first Settings save creates
//   settings.json in it.
//
// A missing settings file means the default modem ports (8300 / 8301, KISS
// 8100): the test holds those ports itself with silent listeners, so a scratch
// Ortoo can never reach a real modem on this PC. If one of them is already in
// use, the test stops and says so. HTTP 3521. The app folder's settings.json
// is hashed before and after and must not change.

'use strict';

const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const { spawn } = require('child_process');

const APP_DIR = path.join(__dirname, '..');
const SERVER_JS = path.join(APP_DIR, 'server.js');
const args = process.argv.slice(2);
const onlyAt = args.indexOf('--only');
const only = onlyAt >= 0 ? args.splice(onlyAt, 2)[1].split(',') : null;
const workdir = args[0] || fs.mkdtempSync(path.join(os.tmpdir(), 'ortoo-datadir-test-'));
const HTTP = 3521;
const MODEM_PORTS = [8300, 8301, 8100];
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
const t0 = Date.now();
const out = (...p) => console.log(`[${String(((Date.now() - t0) / 1000).toFixed(1)).padStart(5)} s]`, ...p);

const results = [];
let checks;
const check = (ok, what) => { checks.push(!!ok); out(`   ${ok ? 'ok  ' : 'FAIL'} ${what}`); };
async function scenario(name, title, fn) {
  if (only && !only.includes(name)) return;
  out(`--- ${name}: ${title}`);
  checks = [];
  try { await fn(); } catch (err) { check(false, `error: ${err.message}`); }
  results.push({ name, title, ok: checks.length > 0 && checks.every(Boolean) });
}

const hashOf = (f) => { try { return crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex'); } catch { return 'missing'; } };
const readText = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return null; } };

// Silent stand-ins on the default modem ports: accept, say nothing.
function holdPort(port) {
  return new Promise((resolve, reject) => {
    const srv = net.createServer((sock) => { sock.on('error', () => {}); });
    srv.once('error', (err) => reject(new Error(`port ${port} is in use (${err.code}): stop the modem or Ortoo using it, then run this again`)));
    srv.listen(port, '127.0.0.1', () => resolve(srv));
  });
}

function api(method, p, body) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const req = http.request({ host: '127.0.0.1', port: HTTP, path: p, method, timeout: 3000,
      headers: data ? { 'Content-Type': 'application/json', 'Content-Length': data.length } : {} }, (res) => {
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
    try { if ((await api('GET', '/api/state')).status === 200) return true; } catch { /* not yet */ }
    await sleep(200);
  }
  return false;
}

function startServer(settingsPath, name) {
  const logFile = path.join(workdir, `${name}.server.out`);
  const fd = fs.openSync(logFile, 'a');
  const proc = spawn(process.execPath, [SERVER_JS], {
    env: { ...process.env, ORTOO_SETTINGS: settingsPath, PORT: String(HTTP), ORTOO_DOCUMENTS: path.join(workdir, 'Documents') },
    stdio: ['ignore', fd, fd], windowsHide: true,
  });
  fs.closeSync(fd);
  proc.logFile = logFile;
  return proc;
}
function stopServer(proc) {
  return new Promise((resolve) => {
    if (!proc || proc.exitCode !== null) return resolve();
    const t = setTimeout(resolve, 3000);
    proc.once('exit', () => { clearTimeout(t); resolve(); });
    proc.kill();
  });
}

async function run() {
  await scenario('missing-folder', 'ORTOO_SETTINGS in a folder that does not exist: created at startup; debug log and the first Settings save land in it', async () => {
    const dir = path.join(workdir, 'LocalAppData', 'Ortoo');
    const settingsPath = path.join(dir, 'settings.json');
    fs.rmSync(path.dirname(dir), { recursive: true, force: true }); // a rerun in the same workdir
    check(!fs.existsSync(path.dirname(dir)), `the folder does not exist before the start (${dir})`);
    const proc = startServer(settingsPath, 'missing-folder');
    try {
      const up = await waitUp(15000);
      check(up, 'the server answers /api/state');
      check(fs.existsSync(dir) && fs.statSync(dir).isDirectory(), 'the server created the folder');
      const log = readText(path.join(dir, 'ortoo-debug.log'));
      check(log !== null && log.includes(`settings: ${settingsPath}`),
        `ortoo-debug.log is in the folder from the start (${log === null ? 'missing' : 'present, but without the "settings:" line'})`);
      const r = up ? await api('POST', '/api/settings', { callsign: 'N0TST' }).catch((err) => ({ status: 0, txt: err.message })) : { status: 0, txt: 'server not up' };
      check(r.status === 200, `the first Settings save answers 200 (${r.status} ${r.status === 200 ? '' : String(r.txt).slice(0, 120)})`);
      const saved = readText(settingsPath);
      let call = null;
      try { call = JSON.parse(saved).callsign; } catch { /* missing or not JSON */ }
      check(call === 'N0TST', `settings.json created in the folder with the new call sign (${saved === null ? 'missing' : `callsign ${call}`})`);
    } finally {
      await stopServer(proc);
    }
  });
}

async function main() {
  fs.mkdirSync(workdir, { recursive: true });
  const appSettings = path.join(APP_DIR, 'settings.json');
  const before = hashOf(appSettings);
  let fatal = null;
  const held = [];
  try {
    for (const p of MODEM_PORTS) held.push(await holdPort(p));
    await run();
  } catch (err) { fatal = err; }
  held.forEach((s) => s.close());
  if (hashOf(appSettings) !== before) results.push({ name: 'app-settings', title: 'the app folder\'s settings.json changed', ok: false });
  console.log('');
  for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name.padEnd(16)} ${r.title}`);
  if (fatal) console.log(`ERROR ${fatal.message}`);
  const passed = results.filter((r) => r.ok).length;
  console.log(`\n${passed} passed, ${results.length - passed} failed (of ${results.length})${!fatal && results.length && passed === results.length ? ' - ALL PASS' : ''}`);
  console.log(`logs: ${workdir}`);
  process.exit(!fatal && results.length && passed === results.length ? 0 : 1);
}
main();
