// datadir-test.js — Ortoo's data folder (the folder of ORTOO_SETTINGS), as the
// installer uses it: %LOCALAPPDATA%\Ortoo, which may not exist yet.
//
//   node tools/datadir-test.js [workdir] [--only name,name]
//
// missing-folder: ORTOO_SETTINGS points into a folder that does not exist (two
//   levels deep). The server creates it at startup: the debug log is written
//   there from the first line, and the first Settings save creates
//   settings.json in it.
// port-file: the server writes <data>\port.txt = "<port> <pid>" once it listens
//   (the Start script reads it). Its HTTP port is held by the test, so it moves
//   up one and the file must say so; a stale port.txt from an earlier run is
//   replaced. A real console Ctrl+C (tools/conpty-run.ps1) removes the file; a
//   port.txt that names another pid by then (a second server's) is left alone.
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

function api(method, p, body, port = HTTP) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const req = http.request({ host: '127.0.0.1', port, path: p, method, timeout: 3000,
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

async function waitUp(ms, port = HTTP) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try { if ((await api('GET', '/api/state', undefined, port)).status === 200) return true; } catch { /* not yet */ }
    await sleep(200);
  }
  return false;
}

// ctrlc: the server runs attached to a pseudoconsole (tools/conpty-run.ps1), so
// proc.ctrlc() sends it a real console Ctrl+C; proc.pid is then the helper's.
const CONPTY_RUN = path.join(__dirname, 'conpty-run.ps1');
function startServer(settingsPath, name, { ctrlc = false } = {}) {
  const logFile = path.join(workdir, `${name}.server.out`);
  const fd = fs.openSync(logFile, 'a');
  const cmd = ctrlc
    ? ['powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', CONPTY_RUN, process.execPath, SERVER_JS]]
    : [process.execPath, [SERVER_JS]];
  const proc = spawn(cmd[0], cmd[1], {
    env: { ...process.env, ORTOO_SETTINGS: settingsPath, PORT: String(HTTP), ORTOO_DOCUMENTS: path.join(workdir, 'Documents') },
    stdio: [ctrlc ? 'pipe' : 'ignore', fd, fd], windowsHide: true,
  });
  fs.closeSync(fd);
  proc.logFile = logFile;
  proc.exited = new Promise((resolve) => proc.once('exit', (code) => resolve(code)));
  if (ctrlc) proc.ctrlc = () => proc.stdin.write('ctrlc\n');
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
      const hasLine = log !== null && log.includes(`settings: ${settingsPath}`);
      check(hasLine,
        `ortoo-debug.log is in the folder from the start (${log === null ? 'missing' : hasLine ? 'present, with the "settings:" line' : 'present, but without the "settings:" line'})`);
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

  await scenario('port-file', 'port.txt in the data folder: "<port> <pid>" of the port actually used; removed by Ctrl+C unless another server\'s by then', async () => {
    const dir = path.join(workdir, 'portfile');
    const settingsPath = path.join(dir, 'settings.json');
    const portFile = path.join(dir, 'port.txt');
    const debugLog = path.join(dir, 'ortoo-debug.log');
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
    const busy = await holdPort(HTTP); // the server must move up to HTTP + 1
    const pidOf = () => { const m = /server start \(pid (\d+)/.exec(readText(debugLog) || ''); return m ? Number(m[1]) : null; };
    const parse = (t) => { const m = /^(\d+) (\d+)\r?\n?$/.exec(t || ''); return m ? { port: Number(m[1]), pid: Number(m[2]) } : null; };
    const other = `${HTTP + 7} 4\r\n`;
    for (const [round, last] of [['first', false], ['second', true]]) {
      fs.writeFileSync(portFile, '3999 1\r\n'); // stale, from an earlier run
      fs.rmSync(debugLog, { force: true });
      const proc = startServer(settingsPath, `port-file-${round}`, { ctrlc: true });
      try {
        const up = await waitUp(15000, HTTP + 1);
        check(up, `${round} start: the server answers on ${HTTP + 1} (${HTTP} is busy)`);
        const pid = pidOf();
        const text = readText(portFile);
        const pf = parse(text);
        check(pf && pf.port === HTTP + 1 && pid && pf.pid === pid, `${round} start: port.txt is "${HTTP + 1} ${pid}" (${JSON.stringify(text)})`);
        // Second round: by the time of the Ctrl+C the file names another server.
        if (last) fs.writeFileSync(portFile, other);
        proc.ctrlc();
        const code = await Promise.race([proc.exited, sleep(8000).then(() => 'timeout')]);
        check(code === 0, `${round}: Ctrl+C ends the server (exit ${code})`);
        const after = readText(portFile);
        if (last) check(after === other, `another server's port.txt is left alone (${JSON.stringify(after)})`);
        else check(after === null, `Ctrl+C removed port.txt (${after === null ? 'gone' : JSON.stringify(after)})`);
      } finally {
        await stopServer(proc);
      }
    }
    busy.close();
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
