// stop-test.js — Stop during a connected VardeFM session, and VARA FM's Stop unchanged.
//
// VardeFM (mock-net):
//   idle-disconnect   connected, nothing queued: Stop -> DISCONNECT, no ABORT,
//                     "disconnecting" with the peer ("Disconnecting from X…"), then
//                     the usual "Disconnected from X"
//   awaiting-ack      a file sent, its ACK not back yet: counts as idle (DISCONNECT);
//                     the file's row ends as it does on any disconnect today (linklost)
//   in-time           DISCONNECTED in time: no ABORT ever later, even into a new session
//   no-reply          the peer never answers DISCONNECT: ABORT at STOP_DISCONNECT_MAX_MS,
//                     "Link aborted (no reply to disconnect)"
//   no-reply-busy     ... with the channel BUSY at that point: ABORT just after BUSY OFF
//   no-reply-stuck    ... BUSY never clears: ABORT at STOP_DISCONNECT_MAX_MS + STOP_ABORT_BUSY_WAIT_MS
//   sending-file      sending a file: no DISCONNECT; ABORT just after BUSY OFF
//   data-queued       text still in the modem buffer: the same
//   receiving-file    receiving a file, the peer keeps the channel BUSY: ABORT at
//                     STOP_ABORT_BUSY_WAIT_MS anyway
//   second-stop       Stop again while disconnecting: ABORT just after BUSY OFF
//   second-stop-stuck ... BUSY never clears: ABORT STOP_ABORT_BUSY_WAIT_MS after the 2nd Stop
//   disconnect-button Stop while the Disconnect button's DISCONNECT is going: as second-stop
//   relay-hangup      Stop while the queue's hang-up DISCONNECT is going: as second-stop
//                     (the hang-up sends its one DISCONNECT, unchanged)
//   calling           Stop before CONNECTED: ABORT at once, as before
//   defaults          a server with no ORTOO_STOP_* overrides: 10 s, then 3 s
// VARA FM (fake modem):
//   vara-same         Stop while calling, connected idle, data queued, sending a file,
//                     receiving a file, and during Disconnect: the same command / data
//                     bytes, log lines and API answers as server.js at 69643fb, and
//                     each Stop's ABORT at once
//
//   node tools/stop-test.js [workdir] [--only name,name]
//
// Scratch ports only: mock-net 9700 / 9710 / 9720 (+1 data, +2 KISS), fake VARA FM
// 9750/9751, dead KISS port 9759, Ortoo HTTP 3311-3315. Your settings.json is never
// touched and no server is pointed at KISS port 8100.
//
// mock-net: N3LO hears W6ABC, W6ABC hears K6DEF. N3LO and W6ABC run with
// ORTOO_STOP_DISCONNECT_MAX_MS=4000 and ORTOO_STOP_ABORT_BUSY_WAIT_MS=1500; K6DEF
// with neither (10000 / 3000). The mock's opt-in switches: setIgnoreDisconnect (a
// peer that missed the Disc) and setForcedBusy (BUSY ON while the peer transmits).

'use strict';

const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');
const http = require('http');
const { spawn, execFileSync } = require('child_process');
const { startMockNet } = require('./mock-net');

const REPO = path.join(__dirname, '..');
const SERVER_JS = path.join(REPO, 'server.js');
const BASELINE_REV = '69643fb'; // server.js before this change (VARA FM reference)
const DEAD_KISS = 9759;
const MAX_MS = 4000;  // ORTOO_STOP_DISCONNECT_MAX_MS for N3LO / W6ABC
const BUSY_MS = 1500; // ORTOO_STOP_ABORT_BUSY_WAIT_MS for N3LO / W6ABC
const STOP_ENV = { ORTOO_STOP_DISCONNECT_MAX_MS: String(MAX_MS), ORTOO_STOP_ABORT_BUSY_WAIT_MS: String(BUSY_MS) };
const A = { call: 'N3LO', port: 9700, http: 3311, env: STOP_ENV };
const B = { call: 'W6ABC', port: 9710, http: 3312, env: STOP_ENV };
const D = { call: 'K6DEF', port: 9720, http: 3315 }; // defaults
const VNEW = { call: 'V0ARA', name: 'V0ARA-now', port: 9750, http: 3313, kissPort: DEAD_KISS };
const VOLD = { call: 'V0ARA', name: 'V0ARA-before', port: 9750, http: 3314, kissPort: DEAD_KISS };

const args = process.argv.slice(2);
const onlyArg = args.indexOf('--only');
const only = onlyArg !== -1 ? args[onlyArg + 1].split(',') : null;
const want = (n) => !only || only.includes(n);
const workdir = args.find((a, i) => !a.startsWith('--') && args[i - 1] !== '--only')
  || fs.mkdtempSync(path.join(os.tmpdir(), 'ortoo-stop-test-'));

const t0 = Date.now();
const out = (...p) => console.log(`[${String(((Date.now() - t0) / 1000).toFixed(1)).padStart(6)} s]`, ...p);
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
const sleepUntil = (at) => sleep(Math.max(0, at - Date.now()));

// Deterministic incompressible bytes (the file frame is deflated).
function noise(n, seed = 1) {
  const b = Buffer.alloc(n);
  let a = seed >>> 0;
  for (let i = 0; i < n; i++) {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    b[i] = (t ^ (t >>> 14)) & 0xff;
  }
  return b;
}

// ------------------------------------------------------------- mock-net --

const mockLog = [];
const cmdLog = []; // { at, call, l }: commands the Ortoo servers sent their mock modem
const mock = startMockNet({
  control: 0,
  rate: 4000,
  airScale: 0.25,
  stations: { N3LO: A.port, W6ABC: B.port, K6DEF: D.port },
  hear: [['N3LO', 'W6ABC'], ['W6ABC', 'K6DEF']],
}, { quiet: true });
mock.events.on('log', (line) => {
  mockLog.push(line);
  const m = /^\+\s*[\d.]+ s {2}(\S+)\s+> (.*)$/.exec(line);
  if (m) cmdLog.push({ at: Date.now(), call: m[1], l: m[2].trim() });
});
const cmds = (st, re, since = 0) => cmdLog.filter((c) => c.call === st.call && c.at >= since && re.test(c.l));
const firstAt = (st, re, since) => { const c = cmds(st, re, since)[0]; return c ? c.at : null; };

// Fake VARA FM: no OK before VERSION; CONNECT -> calling; the test says
// CONNECTED; ABORT / DISCONNECT -> DISCONNECTED (unless ignoreDisconnect).
function fakeVara(port) {
  const f = { lines: [], data: [], sock: null, dataSock: null, calling: false, linked: false, ignoreDisconnect: false, servers: [] };
  const srv = (p, onConn) => { const s = net.createServer(onConn).listen(p, '127.0.0.1'); f.servers.push(s); };
  f.say = (l) => { if (f.sock && !f.sock.destroyed) f.sock.write(`${l}\r`); };
  srv(port, (sock) => {
    if (f.sock) f.sock.destroy();
    f.sock = sock;
    f.calling = false;
    f.linked = false;
    let buf = '';
    sock.setEncoding('latin1');
    sock.on('error', () => {});
    sock.on('data', (d) => {
      buf += d;
      let i;
      while ((i = buf.search(/[\r\n]/)) !== -1) {
        const l = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (!l) continue;
        f.lines.push({ l, at: Date.now() });
        const w = l.split(/\s+/)[0].toUpperCase();
        if (w === 'VERSION') { f.say('VERSION VARA FM v4.4.0'); continue; }
        f.say('OK');
        if (w === 'CONNECT') f.calling = true;
        if (w === 'DISCONNECT' && f.ignoreDisconnect && f.linked) continue;
        if ((w === 'ABORT' || w === 'DISCONNECT') && (f.calling || f.linked)) { f.calling = false; f.linked = false; f.say('DISCONNECTED'); }
      }
    });
  });
  srv(port + 1, (sock) => {
    if (f.dataSock) f.dataSock.destroy();
    f.dataSock = sock;
    sock.on('error', () => {});
    sock.on('data', (d) => f.data.push(Buffer.from(d)));
  });
  f.sendData = (buf) => { if (f.dataSock && !f.dataSock.destroyed) f.dataSock.write(buf); };
  f.count = (re, since = 0) => f.lines.filter((x) => x.at >= since && re.test(x.l)).length;
  f.find = (re, since = 0) => f.lines.find((x) => x.at >= since && re.test(x.l)) || null;
  f.kick = () => { if (f.sock) f.sock.destroy(); if (f.dataSock) f.dataSock.destroy(); };
  f.reset = () => { f.lines = []; f.data = []; f.ignoreDisconnect = false; };
  f.stop = () => { f.kick(); f.servers.forEach((s) => s.close()); };
  return f;
}

// ----------------------------------------------------------------- Ortoo --

let finished = false;
function startOrtoo(st, serverJs = SERVER_JS) {
  st.dir = path.join(workdir, st.name || st.call);
  st.files = path.join(st.dir, 'files');
  fs.mkdirSync(st.files, { recursive: true });
  st.settingsPath = path.join(st.dir, 'settings.json');
  fs.writeFileSync(st.settingsPath, JSON.stringify({
    callsign: st.call, varaHost: '127.0.0.1', varaCmdPort: st.port, varaDataPort: st.port + 1,
    httpPort: st.http, listen: true, modem: 'auto', saveLog: false, autoDisconnectAfterFile: false,
    downloadDir: st.files, relayFiles: true,
    kissHost: '127.0.0.1', kissPort: st.kissPort || st.port + 2, // never 8100
  }, null, 2));
  st.logs = [];
  st.rows = new Map();
  st.state = null;
  const o = fs.openSync(path.join(st.dir, 'server.out'), 'a');
  st.proc = spawn(process.execPath, [serverJs], {
    env: { ...process.env, ...(st.env || {}), ORTOO_SETTINGS: st.settingsPath, PORT: String(st.http), ORTOO_TIME_SCALE: '1' },
    stdio: ['ignore', o, o],
    windowsHide: true,
  });
  watch(st);
}
function stopOrtoo(st) {
  return new Promise((resolve) => {
    if (!st.proc || st.proc.exitCode !== null || st.proc.signalCode !== null) { resolve(); return; }
    st.proc.once('exit', () => resolve());
    st.proc.kill();
  });
}
function watch(st) {
  const gen = (st.gen = (st.gen || 0) + 1);
  const retry = () => { if (!finished && st.gen === gen) setTimeout(() => { if (st.gen === gen) watch(st); }, 300); };
  const req = http.get({ host: '127.0.0.1', port: st.http, path: '/api/events' }, (res) => {
    let buf = '';
    res.setEncoding('utf8');
    res.on('data', (chunk) => {
      buf += chunk;
      let i;
      while ((i = buf.indexOf('\n\n')) !== -1) {
        const block = buf.slice(0, i);
        buf = buf.slice(i + 2);
        const ev = /^event: (.*)$/m.exec(block);
        const data = /^data: (.*)$/m.exec(block);
        if (!ev || !data) continue;
        const d = JSON.parse(data[1]);
        if (ev[1] === 'init') { st.state = d.state; for (const e of d.deliveries || []) st.rows.set(e.id, e); }
        if (ev[1] === 'state') st.state = d;
        if (ev[1] === 'log') st.logs.push({ ...d, at: Date.now() });
        if (ev[1] === 'delivery') st.rows.set(d.id, d);
      }
    });
    res.on('end', retry);
    res.on('error', retry);
  });
  req.on('error', retry);
}
function api(st, method, p, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : Buffer.isBuffer(body) ? body : Buffer.from(JSON.stringify(body));
    const req = http.request({
      host: '127.0.0.1', port: st.http, path: p, method,
      headers: { ...(data ? { 'Content-Length': data.length } : {}), ...(Buffer.isBuffer(body) ? {} : { 'Content-Type': 'application/json' }), ...headers },
    }, (res) => {
      let txt = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { txt += c; });
      res.on('end', () => { let json = null; try { json = JSON.parse(txt); } catch { /* not JSON */ } resolve({ status: res.statusCode, json }); });
    });
    req.on('error', reject);
    req.end(data);
  });
}
async function waitFor(fn, ms, what) {
  const end = Date.now() + ms;
  for (;;) {
    let v;
    try { v = await fn(); } catch { v = false; }
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out after ${Math.round(ms / 1000)} s waiting for ${what}`);
    await sleep(50);
  }
}
const sendFileRaw = (st, name, data, to) => api(st, 'POST', '/api/sendfile', data, {
  'Content-Type': 'application/octet-stream', 'X-Filename': encodeURIComponent(name), ...(to ? { 'X-To': to } : {}),
});
const stop = (st) => api(st, 'POST', '/api/abort', {});
const logsSince = (st, since, re = /./) => st.logs.filter((l) => l.at >= since && re.test(l.text));
const idle = (st) => st.state && st.state.session === 'idle';
const online = (st) => !!st.state && st.state.vara === 'online' && !!st.state.modem;
const connectedTo = (st, peer) => st.state && st.state.session === 'connected' && st.state.peer === peer;
const fmtLines = (ls) => ls.map((l) => `"${l.text}"`).join(' | ');
const rowOf = (st, name) => [...st.rows.values()].find((e) => e.name === name && e.dir === 'tx') || null;
const secs = (ms) => (ms === null ? 'never' : `${(ms / 1000).toFixed(2)} s`);
const DISC_LINE = (peer) => new RegExp(`^Disconnecting from ${peer}(…|\\.\\.\\.)$`);
// What the page shows: "Disconnecting from X…" while disconnecting with a peer;
// Stop stays enabled (public/app.js renderState: online and not idle).
const showsDisconnecting = (st, peer) => st.state.session === 'disconnecting' && st.state.peer === peer && online(st);

// ------------------------------------------------------------- scenarios --

const results = [];
let checks;
const check = (ok, what) => { checks.push({ ok: !!ok, what }); out(`   ${ok ? 'ok  ' : 'FAIL'} ${what}`); };
async function scenario(name, title, fn) {
  if (!want(name)) return;
  out(`--- ${name}: ${title}`);
  checks = [];
  const s0 = Date.now();
  try { await fn(); } catch (err) { check(false, `error: ${err.message}`); }
  results.push({ name, title, ok: checks.length > 0 && checks.every((c) => c.ok), secs: Math.round((Date.now() - s0) / 1000) });
  await settle();
}

// Back to a quiet start: switches off, every link down (by ABORT if need be).
async function settle() {
  for (const st of [A, B, D]) { mock.setForcedBusy(st.call, false); mock.setIgnoreDisconnect(st.call, false); }
  for (const st of [A, B, D]) {
    if (!st.proc || !st.state) continue;
    if (!idle(st)) { await stop(st).catch(() => {}); }
  }
  try { await waitFor(() => [A, B, D].every((s) => !s.proc || idle(s)), 20000, 'all idle'); } catch (err) { out(`   (settle: ${err.message})`); }
  await sleep(2500); // the ABORT settle time, and the queue's holdoff
}

// A calls B (or caller calls callee) and both are connected.
async function link(caller = A, callee = B) {
  await waitFor(() => idle(caller) && idle(callee), 15000, 'both idle');
  const r = await api(caller, 'POST', '/api/connect', { callsign: callee.call });
  if (r.status !== 200) throw new Error(`connect: ${r.status} ${r.json && r.json.error}`);
  await waitFor(() => connectedTo(caller, callee.call) && connectedTo(callee, caller.call), 10000, `${caller.call} <-> ${callee.call}`);
  await sleep(800); // link-up chatter (S/N hello) out of the way
}

// The ABORT after a Stop whose channel was BUSY: none before `busyOffAt`, one shortly after.
function checkAbortAfterBusyOff(st, s0, busyOffAt, label) {
  const at = firstAt(st, /^ABORT$/, s0);
  check(at !== null && at >= busyOffAt && at <= busyOffAt + 700,
    `${label}: ABORT ${secs(at && at - s0)} after Stop; BUSY OFF at ${secs(busyOffAt - s0)} (wanted just after it)`);
}

async function run() {
  const vardeNames = ['idle-disconnect', 'awaiting-ack', 'in-time', 'no-reply', 'no-reply-busy', 'no-reply-stuck', 'sending-file',
    'data-queued', 'receiving-file', 'second-stop', 'second-stop-stuck', 'disconnect-button', 'relay-hangup', 'calling', 'defaults'];
  if (vardeNames.some(want)) {
    startOrtoo(A);
    startOrtoo(B);
    if (want('defaults')) startOrtoo(D);
    await waitFor(() => online(A) && online(B) && (!want('defaults') || online(D)), 20000, 'Ortoo servers online');
    await sleep(1500);
  }

  await scenario('idle-disconnect', 'connected, nothing queued: Stop sends DISCONNECT, not ABORT', async () => {
    await link();
    const s0 = Date.now();
    const r = await stop(A);
    check(r.status === 200, `POST /api/abort: ${r.status}`);
    await sleep(400);
    check(cmds(A, /^DISCONNECT$/, s0).length === 1, `DISCONNECT sent (${cmds(A, /^DISCONNECT$/, s0).length})`);
    check(cmds(A, /^ABORT$/, s0).length === 0, `no ABORT (${cmds(A, /^ABORT$/, s0).length})`);
    check(showsDisconnecting(A, 'W6ABC'), `session ${A.state.session}, peer ${A.state.peer} (page: "Disconnecting from W6ABC…", Stop enabled)`);
    check(logsSince(A, s0, DISC_LINE('W6ABC')).length === 1, `log: ${fmtLines(logsSince(A, s0))}`);
    await waitFor(() => idle(A), 8000, 'N3LO idle');
    check(logsSince(A, s0, /^Disconnected from W6ABC$/).length === 1 && !logsSince(A, s0, /Link aborted/).length,
      `then: ${fmtLines(logsSince(A, s0))}`);
    check(cmds(A, /^ABORT$/, s0).length === 0, 'still no ABORT');
  });

  await scenario('awaiting-ack', 'a file sent, its ACK not back: counts as idle (DISCONNECT); its row as on any disconnect', async () => {
    await link();
    mock.drop({ from: 'W6ABC', to: 'N3LO', match: '\x01ACK', count: 1 }); // the ACK is lost: N3LO keeps waiting
    const name = 'ack-wait.json';
    const r = await sendFileRaw(A, name, Buffer.from(JSON.stringify({ test: 'ack-wait' })));
    check(r.status === 200, `sendfile: ${r.status}`);
    await waitFor(() => (rowOf(A, name) || {}).status && A.state.buffer === 0 && !A.state.transfer, 8000, 'the file sent');
    await waitFor(() => mockLog.some((l) => /DROP {4}W6ABC -> N3LO/.test(l)), 8000, 'the ACK dropped');
    const before = rowOf(A, name).status;
    const s0 = Date.now();
    await stop(A);
    await sleep(400);
    check(cmds(A, /^DISCONNECT$/, s0).length === 1 && cmds(A, /^ABORT$/, s0).length === 0,
      `DISCONNECT ${cmds(A, /^DISCONNECT$/, s0).length}, ABORT ${cmds(A, /^ABORT$/, s0).length} (row was "${before}")`);
    await waitFor(() => idle(A), 8000, 'N3LO idle');
    check(rowOf(A, name).status === 'linklost', `row after the disconnect: ${rowOf(A, name).status}`);
  });

  await scenario('in-time', 'DISCONNECTED in time: no ABORT ever, not even into the next session', async () => {
    await link();
    const s0 = Date.now();
    await stop(A);
    await waitFor(() => idle(A) && idle(B), 8000, 'both idle');
    check(cmds(A, /^DISCONNECT$/, s0).length === 1, `DISCONNECT sent (${cmds(A, /^DISCONNECT$/, s0).length})`);
    await sleep(1500);
    await link(); // a new session at once
    await sleepUntil(s0 + MAX_MS + BUSY_MS + 2000);
    check(cmds(A, /^ABORT$/, s0).length === 0, `no ABORT ${secs(Date.now() - s0)} on (${cmds(A, /^ABORT$/, s0).length})`);
    check(connectedTo(A, 'W6ABC'), `the new session still up (${A.state.session})`);
    await api(A, 'POST', '/api/disconnect', {});
    await waitFor(() => idle(A), 8000, 'N3LO idle');
  });

  await scenario('no-reply', 'the peer never answers DISCONNECT: ABORT at STOP_DISCONNECT_MAX_MS', async () => {
    mock.setIgnoreDisconnect('N3LO', true);
    await link();
    const s0 = Date.now();
    await stop(A);
    await sleepUntil(s0 + MAX_MS - 500);
    check(cmds(A, /^DISCONNECT$/, s0).length === 1 && cmds(A, /^ABORT$/, s0).length === 0 && showsDisconnecting(A, 'W6ABC'),
      `${secs(Date.now() - s0)}: DISCONNECT ${cmds(A, /^DISCONNECT$/, s0).length}, ABORT ${cmds(A, /^ABORT$/, s0).length}, session ${A.state.session}`);
    await waitFor(() => idle(A), MAX_MS + 5000, 'N3LO idle');
    const at = firstAt(A, /^ABORT$/, s0);
    check(at !== null && at - s0 >= MAX_MS - 100 && at - s0 <= MAX_MS + 700, `ABORT ${secs(at && at - s0)} after Stop (wanted ${secs(MAX_MS)})`);
    check(logsSince(A, s0, /^Link aborted \(no reply to disconnect\)$/).length === 1, `log: ${fmtLines(logsSince(A, s0))}`);
  });

  await scenario('no-reply-busy', 'no reply, the channel BUSY then: ABORT just after BUSY OFF', async () => {
    mock.setIgnoreDisconnect('N3LO', true);
    await link();
    const s0 = Date.now();
    await stop(A);
    await sleepUntil(s0 + MAX_MS - 1000);
    mock.setForcedBusy('N3LO', true);
    await sleepUntil(s0 + MAX_MS + 800);
    check(cmds(A, /^ABORT$/, s0).length === 0, `no ABORT while BUSY (${secs(Date.now() - s0)})`);
    const offAt = Date.now();
    mock.setForcedBusy('N3LO', false);
    await waitFor(() => idle(A), 5000, 'N3LO idle');
    checkAbortAfterBusyOff(A, s0, offAt, 'no reply, then BUSY');
  });

  await scenario('no-reply-stuck', 'no reply, BUSY never clears: ABORT at MAX + BUSY wait', async () => {
    mock.setIgnoreDisconnect('N3LO', true);
    await link();
    const s0 = Date.now();
    await stop(A);
    await sleepUntil(s0 + MAX_MS - 1000);
    mock.setForcedBusy('N3LO', true);
    await waitFor(() => idle(A), MAX_MS + BUSY_MS + 5000, 'N3LO idle');
    const at = firstAt(A, /^ABORT$/, s0);
    check(at !== null && at - s0 >= MAX_MS + BUSY_MS - 100 && at - s0 <= MAX_MS + BUSY_MS + 700,
      `ABORT ${secs(at && at - s0)} after Stop (wanted ${secs(MAX_MS + BUSY_MS)})`);
  });

  await scenario('sending-file', 'sending a file: no DISCONNECT; ABORT just after BUSY OFF', async () => {
    await link();
    const r = await sendFileRaw(A, 'big-out.bin', noise(200000, 7));
    check(r.status === 200, `sendfile: ${r.status}`);
    await waitFor(() => A.state.buffer > 0 && A.state.transfer, 5000, 'N3LO sending');
    mock.setForcedBusy('N3LO', true);
    await sleep(200);
    const s0 = Date.now();
    await stop(A);
    await sleep(1000);
    check(cmds(A, /^(DISCONNECT|ABORT)$/, s0).length === 0 && A.state.session === 'disconnecting',
      `while BUSY: ${cmds(A, /^(DISCONNECT|ABORT)$/, s0).map((c) => c.l).join(', ') || 'nothing sent'}, session ${A.state.session}`);
    const offAt = Date.now();
    mock.setForcedBusy('N3LO', false);
    await waitFor(() => idle(A), 5000, 'N3LO idle');
    checkAbortAfterBusyOff(A, s0, offAt, 'sending a file');
    check(cmds(A, /^DISCONNECT$/, s0).length === 0, 'no DISCONNECT');
  });

  await scenario('data-queued', 'text still in the modem buffer: no DISCONNECT; ABORT just after BUSY OFF', async () => {
    await link();
    const r = await api(A, 'POST', '/api/send', { text: 'q'.repeat(40000) });
    check(r.status === 200, `send: ${r.status}`);
    await waitFor(() => A.state.buffer > 0, 5000, 'BUFFER > 0');
    mock.setForcedBusy('N3LO', true);
    await sleep(200);
    const s0 = Date.now();
    await stop(A);
    await sleep(1000);
    check(A.state.buffer > 0 && cmds(A, /^(DISCONNECT|ABORT)$/, s0).length === 0 && A.state.session === 'disconnecting',
      `while BUSY (BUFFER ${A.state.buffer}): ${cmds(A, /^(DISCONNECT|ABORT)$/, s0).map((c) => c.l).join(', ') || 'nothing sent'}, session ${A.state.session}`);
    const offAt = Date.now();
    mock.setForcedBusy('N3LO', false);
    await waitFor(() => idle(A), 5000, 'N3LO idle');
    checkAbortAfterBusyOff(A, s0, offAt, 'data queued');
    check(cmds(A, /^DISCONNECT$/, s0).length === 0, 'no DISCONNECT');
  });

  await scenario('receiving-file', 'receiving a file, the channel BUSY throughout: ABORT at STOP_ABORT_BUSY_WAIT_MS', async () => {
    await link();
    const r = await sendFileRaw(B, 'big-in.bin', noise(300000, 9));
    check(r.status === 200, `W6ABC sendfile: ${r.status}`);
    await waitFor(() => A.state.transfer && A.state.transfer.direction === 'rx' && A.state.transfer.done > 0, 8000, 'N3LO receiving');
    mock.setForcedBusy('N3LO', true);
    await sleep(200);
    const s0 = Date.now();
    await stop(A);
    await sleep(BUSY_MS - 400);
    check(cmds(A, /^(DISCONNECT|ABORT)$/, s0).length === 0 && A.state.session === 'disconnecting',
      `${secs(Date.now() - s0)}: ${cmds(A, /^(DISCONNECT|ABORT)$/, s0).map((c) => c.l).join(', ') || 'nothing sent'}, session ${A.state.session}`);
    await waitFor(() => idle(A), BUSY_MS + 5000, 'N3LO idle');
    const at = firstAt(A, /^ABORT$/, s0);
    check(at !== null && at - s0 >= BUSY_MS - 100 && at - s0 <= BUSY_MS + 700, `ABORT ${secs(at && at - s0)} after Stop (wanted ${secs(BUSY_MS)}, BUSY all along)`);
    check(cmds(A, /^DISCONNECT$/, s0).length === 0, 'no DISCONNECT');
    // Logged when the drain after DISCONNECTED ends (~0.5 s after the ABORT), as before.
    await waitFor(() => logsSince(A, s0, /incomplete/).length, 3000, 'the incomplete-file line').catch(() => null);
    check(logsSince(A, s0, /incomplete/).length >= 1, `the incoming file: ${fmtLines(logsSince(A, s0, /big-in|incoming|incomplete/i))}`);
  });

  await scenario('second-stop', 'Stop again while disconnecting: ABORT just after BUSY OFF', async () => {
    mock.setIgnoreDisconnect('N3LO', true);
    await link();
    const s0 = Date.now();
    await stop(A);
    await sleep(300);
    mock.setForcedBusy('N3LO', true);
    await sleep(500);
    const s1 = Date.now();
    await stop(A);
    await sleep(700);
    check(cmds(A, /^ABORT$/, s0).length === 0 && showsDisconnecting(A, 'W6ABC'),
      `after the 2nd Stop, BUSY: ABORT ${cmds(A, /^ABORT$/, s0).length}, session ${A.state.session}`);
    const offAt = Date.now();
    mock.setForcedBusy('N3LO', false);
    await waitFor(() => idle(A), 5000, 'N3LO idle');
    checkAbortAfterBusyOff(A, s1, offAt, 'second Stop');
    check(cmds(A, /^DISCONNECT$/, s0).length === 1, `one DISCONNECT (${cmds(A, /^DISCONNECT$/, s0).length})`);
    check(firstAt(A, /^ABORT$/, s0) - s0 < MAX_MS, 'before the 10 s fallback would have');
  });

  await scenario('second-stop-stuck', 'Stop again while disconnecting, BUSY never clears: ABORT at STOP_ABORT_BUSY_WAIT_MS', async () => {
    mock.setIgnoreDisconnect('N3LO', true);
    await link();
    const s0 = Date.now();
    await stop(A);
    await sleep(300);
    mock.setForcedBusy('N3LO', true);
    await sleep(300);
    const s1 = Date.now();
    await stop(A);
    await waitFor(() => idle(A), BUSY_MS + 5000, 'N3LO idle');
    const at = firstAt(A, /^ABORT$/, s0);
    check(at !== null && at - s1 >= BUSY_MS - 100 && at - s1 <= BUSY_MS + 700, `ABORT ${secs(at && at - s1)} after the 2nd Stop (wanted ${secs(BUSY_MS)})`);
  });

  await scenario('disconnect-button', 'Stop while the Disconnect button\'s DISCONNECT is going: as a second Stop', async () => {
    mock.setIgnoreDisconnect('N3LO', true);
    await link();
    const s0 = Date.now();
    const r = await api(A, 'POST', '/api/disconnect', {});
    check(r.status === 200, `POST /api/disconnect: ${r.status}`);
    await sleep(300);
    mock.setForcedBusy('N3LO', true);
    await sleep(300);
    const s1 = Date.now();
    await stop(A);
    await sleep(700);
    check(cmds(A, /^ABORT$/, s0).length === 0 && showsDisconnecting(A, 'W6ABC'),
      `after Stop, BUSY: ABORT ${cmds(A, /^ABORT$/, s0).length}, session ${A.state.session}`);
    const offAt = Date.now();
    mock.setForcedBusy('N3LO', false);
    await waitFor(() => idle(A), 5000, 'N3LO idle');
    checkAbortAfterBusyOff(A, s1, offAt, 'Stop during Disconnect');
    check(cmds(A, /^DISCONNECT$/, s0).length === 1, `only the button's DISCONNECT (${cmds(A, /^DISCONNECT$/, s0).length})`);
  });

  await scenario('relay-hangup', 'Stop while the queue\'s hang-up DISCONNECT is going: as a second Stop', async () => {
    mock.setIgnoreDisconnect('N3LO', true);
    const name = 'hangup.json';
    const s0 = Date.now();
    const r = await sendFileRaw(A, name, Buffer.from(JSON.stringify({ test: 'hangup' })), 'W6ABC');
    check(r.status === 200, `sendfile to W6ABC (queued): ${r.status}`);
    await waitFor(() => cmds(A, /^DISCONNECT$/, s0).length > 0, 40000, 'the hang-up DISCONNECT');
    check(A.state.session === 'disconnecting' && cmds(A, /^ABORT$/, s0).length === 0, `hang-up: session ${A.state.session}`);
    mock.setForcedBusy('N3LO', true);
    await sleep(300);
    const s1 = Date.now();
    await stop(A);
    await sleep(700);
    check(cmds(A, /^ABORT$/, s0).length === 0 && showsDisconnecting(A, 'W6ABC'),
      `after Stop, BUSY: ABORT ${cmds(A, /^ABORT$/, s0).length}, session ${A.state.session}`);
    const offAt = Date.now();
    mock.setForcedBusy('N3LO', false);
    await waitFor(() => idle(A), 5000, 'N3LO idle');
    checkAbortAfterBusyOff(A, s1, offAt, 'Stop during the hang-up');
    check(cmds(A, /^DISCONNECT$/, s0).length === 1, `only the hang-up's DISCONNECT (${cmds(A, /^DISCONNECT$/, s0).length})`);
  });

  await scenario('calling', 'Stop before CONNECTED: ABORT at once, as before', async () => {
    await waitFor(() => idle(A), 5000, 'N3LO idle');
    const r = await api(A, 'POST', '/api/connect', { callsign: 'K0NON' });
    check(r.status === 200, `connect K0NON: ${r.status}`);
    await sleep(800);
    const s0 = Date.now();
    await stop(A);
    const at = firstAt(A, /^ABORT$/, s0);
    check(at !== null && at - s0 <= 300, `ABORT ${secs(at && at - s0)} after Stop`);
    check(idle(A) || await waitFor(() => idle(A), 300, 'idle').catch(() => false), `idle at once (${A.state.session})`);
    await sleep(1000);
    check(cmds(A, /^DISCONNECT$/, s0).length === 0 && cmds(A, /^ABORT$/, s0).length === 1, `one ABORT, no DISCONNECT`);
    check(logsSince(A, s0, /^Call to K0NON cancelled$/).length === 1 && !logsSince(A, s0, /Link aborted|Disconnect/).length,
      `log: ${fmtLines(logsSince(A, s0))}`);
  });

  await scenario('defaults', 'no ORTOO_STOP_* overrides: ABORT at 10 s with no reply; 3 s after a 2nd Stop while BUSY', async () => {
    mock.setIgnoreDisconnect('K6DEF', true);
    await link(D, B);
    let s0 = Date.now();
    await stop(D);
    await waitFor(() => idle(D), 16000, 'K6DEF idle');
    let at = firstAt(D, /^ABORT$/, s0);
    check(at !== null && at - s0 >= 9900 && at - s0 <= 10700, `no reply: ABORT ${secs(at && at - s0)} after Stop (wanted 10 s)`);
    await settle();
    mock.setIgnoreDisconnect('K6DEF', true);
    await link(D, B);
    s0 = Date.now();
    await stop(D);
    await sleep(300);
    mock.setForcedBusy('K6DEF', true);
    await sleep(300);
    const s1 = Date.now();
    await stop(D);
    await waitFor(() => idle(D), 8000, 'K6DEF idle');
    at = firstAt(D, /^ABORT$/, s0);
    check(at !== null && at - s1 >= 2900 && at - s1 <= 3700, `2nd Stop, BUSY: ABORT ${secs(at && at - s1)} after it (wanted 3 s)`);
  });

  await scenario('vara-same', 'VARA FM: Stop in every state sends what it sent at 69643fb, ABORT at once', async () => {
    const git = (...a) => execFileSync('git', a, { cwd: REPO, encoding: 'utf8' }).trim();
    const dir = path.join(workdir, `baseline-${BASELINE_REV}`);
    for (const f of git('ls-tree', '-r', '--name-only', BASELINE_REV).split('\n').filter(Boolean)) {
      if (!/^(server\.js|deliveries\.js|relay-store\.js|form-loader\.js|package\.json|settings\.default\.json|public\/|forms\/)/.test(f)) continue;
      const to = path.join(dir, f);
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.writeFileSync(to, execFileSync('git', ['show', `${BASELINE_REV}:${f}`], { cwd: REPO }));
    }
    const f = fakeVara(VNEW.port);
    const runOnce = async (st, serverJs) => {
      f.reset();
      startOrtoo(st, serverJs);
      await waitFor(() => online(st), 20000, `${st.name} online`);
      await sleep(1500);
      const answers = [];
      const late = []; // ms from each Stop to its ABORT
      const step = async (p, body) => { const r = await api(st, 'POST', p, body); answers.push(`${p} ${r.status} ${JSON.stringify(r.json)}`); };
      const stopNow = async (label) => {
        const at = Date.now();
        await step('/api/abort', {});
        await waitFor(() => f.find(/^ABORT$/, at), 3000, `${label}: ABORT`).catch(() => null);
        const a = f.find(/^ABORT$/, at);
        late.push(`${label}: ${a ? a.at - at : 'none'}`);
        await waitFor(() => idle(st), 3000, `${label}: idle`).catch(() => null);
        await sleep(2500);
      };
      const linked = async () => {
        await step('/api/connect', { callsign: 'K1ABC' });
        await waitFor(() => f.calling, 3000, 'CONNECT');
        f.calling = false; f.linked = true;
        f.say('CONNECTED V0ARA K1ABC NARROW');
        await waitFor(() => st.state.session === 'connected', 3000, 'connected');
        await sleep(500);
      };
      // calling
      await step('/api/connect', { callsign: 'K1ABC' });
      await waitFor(() => f.calling, 3000, 'CONNECT');
      await sleep(500);
      await stopNow('calling');
      // connected, idle
      await linked();
      await stopNow('connected idle');
      // connected, data queued, BUSY
      await linked();
      await step('/api/send', { text: 'queued text' });
      f.say('BUFFER 500');
      f.say('BUSY ON');
      await sleep(300);
      await stopNow('data queued');
      f.say('BUSY OFF');
      // sending a file, BUSY
      await linked();
      const sf = await sendFileRaw(st, 'vara-out.bin', noise(3000, 3));
      answers.push(`/api/sendfile ${sf.status} ${JSON.stringify(sf.json)}`);
      f.say('BUFFER 2000');
      f.say('BUSY ON');
      await sleep(300);
      await stopNow('sending a file');
      f.say('BUSY OFF');
      // receiving a file, BUSY
      await linked();
      f.sendData(Buffer.concat([Buffer.from('5000#', 'latin1'), noise(1200, 5)]));
      await waitFor(() => st.state.transfer && st.state.transfer.direction === 'rx', 3000, 'receiving').catch(() => null);
      f.say('BUSY ON');
      await sleep(300);
      await stopNow('receiving a file');
      f.say('BUSY OFF');
      // during Disconnect (the modem doesn't answer it)
      await linked();
      f.ignoreDisconnect = true;
      await step('/api/disconnect', {});
      await sleep(500);
      await stopNow('during Disconnect');
      await sleep(1000);
      const rec = {
        cmd: f.lines.map((x) => x.l),
        data: Buffer.concat(f.data).toString('hex'),
        log: st.logs.filter((l) => l.kind !== 'sys' || !/KISS/.test(l.text)).map((l) => `${l.kind}${l.tone ? `/${l.tone}` : ''}: ${l.text}`),
        answers,
        late,
      };
      await stopOrtoo(st);
      f.kick();
      await sleep(500);
      return rec;
    };
    try {
      const a = await runOnce(VOLD, path.join(dir, 'server.js'));
      const b = await runOnce(VNEW, SERVER_JS);
      for (const k of ['cmd', 'data', 'log', 'answers']) {
        const same = JSON.stringify(a[k]) === JSON.stringify(b[k]);
        check(same, `${k}: ${same ? `identical (${Array.isArray(a[k]) ? `${a[k].length} entries` : `${a[k].length} chars`})` : `differ\n      before: ${JSON.stringify(a[k])}\n      now:    ${JSON.stringify(b[k])}`}`);
      }
      const ok = (r) => r.late.length === 6 && r.late.every((x) => { const n = Number(x.split(': ')[1]); return n >= 0 && n <= 300; });
      check(ok(a) && ok(b), `ABORT after each Stop (ms) before: ${a.late.join(', ')}; now: ${b.late.join(', ')}`);
      check(b.cmd.filter((l) => l === 'ABORT').length === 6 && b.cmd.filter((l) => l === 'DISCONNECT').length === 1,
        `now: ${b.cmd.filter((l) => l === 'ABORT').length} ABORT, ${b.cmd.filter((l) => l === 'DISCONNECT').length} DISCONNECT (the button's)`);
    } finally { f.stop(); }
  });
}

async function main() {
  let fatal = null;
  try { await run(); } catch (err) { fatal = err; }
  finished = true;
  await Promise.all([A, B, D, VNEW, VOLD].map(stopOrtoo));
  mock.stop();
  fs.writeFileSync(path.join(workdir, 'mock-net.log'), `${mockLog.join('\n')}\n`);
  console.log('');
  for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name.padEnd(18)} ${r.title}  (${r.secs} s)`);
  if (fatal) console.log(`ERROR ${fatal.stack}`);
  const passed = results.filter((r) => r.ok).length;
  console.log(`\n${passed} passed, ${results.length - passed} failed (of ${results.length})${!fatal && passed === results.length ? ' - ALL PASS' : ''}`);
  console.log(`logs: ${workdir}`);
  process.exit(!fatal && passed === results.length ? 0 : 1);
}
main();
