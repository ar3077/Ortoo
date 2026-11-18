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
//   sending-file      sending a file: no DISCONNECT; ABORT on the first SN line after
//                     Stop (a burst from the peer just decoded), BUSY or not
//   data-queued       text still in the modem buffer: the same
//   receiving-file    receiving a file, the channel BUSY throughout: the same
//   second-stop       Stop again while disconnecting: ABORT just after BUSY OFF
//   second-stop-stuck ... BUSY never clears: ABORT STOP_ABORT_BUSY_WAIT_MS after the 2nd Stop
//   disconnect-button Stop while the Disconnect button's DISCONNECT is going: as second-stop
//   relay-hangup      Stop while the queue's hang-up DISCONNECT is going: as second-stop
//                     (the hang-up sends its one DISCONNECT, unchanged)
//   calling           Stop before CONNECTED: ABORT at once, as before
//   defaults          a server with no ORTOO_STOP_* overrides: 10 s, then 3 s
// VardeFM (scripted fake modem, timing from the on-air logs; Go Box N0GBX reports
// BUSY for its own transmissions: ON ~185 ms before PTT ON, OFF ~9 ms after PTT OFF,
// then a blip ~50 ms after; Beelink N0BLK doesn't):
//   rx-slot-gobox     receiving a file, Stop during our ACK: "Stopping: waiting for a gap
//                     from X…", ABORT on the next SN, in the ACK slot (after the peer's
//                     burst is decoded, before our ACK keys); the debug log has the ms
//   rx-slot-beelink   the same on the Beelink
//   tx-slot-gobox     sending a file, Stop during our data burst: ABORT on the SN of the
//                     peer's ACK, before our next burst keys
//   tx-slot-beelink   the same on the Beelink
//   second-stop-sn    a second Stop while waiting for that SN: forced, ABORT at once on a
//                     clear channel (else after the BUSY wait)
//   rx-quiet          receiving, the peer gone quiet (no SN): DISCONNECT at
//                     STOP_SN_WAIT_MS (default 6 s), "Disconnecting from X…", no ABORT
//   tx-quiet          our data queued, the peer quiet, the channel BUSY: no DISCONNECT;
//                     after STOP_SN_WAIT_MS, ABORT just after BUSY OFF
//   own-busy-pre-ptt  BUSY wait (2nd Stop): a BUSY ON followed by our PTT ON within 300 ms
//                     is ours: ABORT at that PTT ON, not at BUSY OFF or the wait's end
//   own-busy-post-ptt BUSY wait: a BUSY ON within 300 ms after our PTT OFF is ours: ABORT at once
//   peer-busy-cap     ... still on 400 ms after PTT OFF: the peer's: ABORT just after BUSY OFF
// VARA FM (fake modem):
//   vara-same         Stop while calling, connected idle, data queued, sending a file,
//                     receiving a file, and during Disconnect: the same command / data
//                     bytes, log lines and API answers as server.js at 69643fb, and
//                     each Stop's ABORT at once
//
//   node tools/stop-test.js [workdir] [--only name,name]
//
// Scratch ports only: mock-net 9700 / 9710 / 9720 (+1 data, +2 KISS), fake VARA FM
// 9750/9751, fake VardeFM 9760/9761 (Go Box) and 9770/9771 (Beelink), dead KISS port
// 9759, Ortoo HTTP 3311-3317. Your settings.json is never
// touched and no server is pointed at KISS port 8100.
//
// mock-net: N3LO hears W6ABC, W6ABC hears K6DEF. N3LO and W6ABC run with
// ORTOO_STOP_DISCONNECT_MAX_MS=4000 and ORTOO_STOP_ABORT_BUSY_WAIT_MS=1500; K6DEF
// with neither (10000 / 3000). The mock's opt-in switches: setIgnoreDisconnect (a
// peer that missed the Disc) and setForcedBusy (BUSY ON while the peer transmits).
// N0GBX runs with those two and ORTOO_STOP_SN_WAIT_MS=2000; N0BLK with none (6 s).

'use strict';

const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');
const http = require('http');
const zlib = require('zlib');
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
const SN_MS = 2000;   // ORTOO_STOP_SN_WAIT_MS for N0GBX
const GB = { call: 'N0GBX', port: 9760, http: 3316, kissPort: DEAD_KISS, goBox: true, env: { ...STOP_ENV, ORTOO_STOP_SN_WAIT_MS: String(SN_MS) } };
const BL = { call: 'N0BLK', port: 9770, http: 3317, kissPort: DEAD_KISS, goBox: false }; // defaults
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
const inLog = [];  // { at, call, l }: lines the mock modem sent them
const mock = startMockNet({
  control: 0,
  rate: 4000,
  airScale: 0.25,
  stations: { N3LO: A.port, W6ABC: B.port, K6DEF: D.port },
  hear: [['N3LO', 'W6ABC'], ['W6ABC', 'K6DEF']],
}, { quiet: true });
mock.events.on('log', (line) => {
  mockLog.push(line);
  const m = /^\+\s*[\d.]+ s {2}(\S+)\s+([<>]) (.*)$/.exec(line);
  if (m) (m[2] === '>' ? cmdLog : inLog).push({ at: Date.now(), call: m[1], l: m[3].trim() });
});
const cmds = (st, re, since = 0) => cmdLog.filter((c) => c.call === st.call && c.at >= since && re.test(c.l));
const firstAt = (st, re, since) => { const c = cmds(st, re, since)[0]; return c ? c.at : null; };
const firstIn = (st, re, since) => { const c = inLog.find((x) => x.call === st.call && x.at >= since && re.test(x.l)); return c ? c.at : null; };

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

// Scripted fake VardeFM: plays a session's bursts with the on-air timing and
// says whether an ABORT's Disc would reach the peer. VardeFM sends the ABORT's
// one Disc at its next turn (vardefm-link lib.rs abort / poll): in the ACK
// slot (a peer burst decoded, our answer not keyed yet) the peer is listening;
// during or after our own burst it is about to transmit, and misses it.
//   goBox: BUSY ON ~185 ms before each PTT ON, OFF 9 ms after PTT OFF, and a blip
//   from 50 to 120 ms after PTT OFF (the Go Box logs); else no BUSY of our own.
const TURN_MS = 200;      // decode -> our answer keys (VardeFM turnaround 0.2 s)
const PEER_TURN_MS = 250; // our PTT OFF -> the peer's burst starts
const PEER_DATA_MS = 1000; const PEER_ACK_MS = 450; const OUR_ACK_MS = 450; const OUR_DATA_MS = 1000;
function fakeVarde(port, { goBox }) {
  const f = { lines: [], data: [], sock: null, dataSock: null, calling: false, linked: false, servers: [], events: [] };
  const srv = (p, onConn) => { const s = net.createServer(onConn).listen(p, '127.0.0.1'); f.servers.push(s); };
  f.say = (l) => { if (f.sock && !f.sock.destroyed) f.sock.write(`${l}\r`); };
  f.mark = (kind) => f.events.push({ kind, at: Date.now() });
  f.reset = () => {
    Object.assign(f, { lines: [], data: [], events: [], ended: false, abort: null, disconnects: [], answerDisconnect: true,
      holdBuffer: false, pending: 0, lastDecode: 0, slotEnd: 0, ptt: false, busy: false });
  };
  f.reset();
  f.busyOn = () => { if (!f.busy) { f.busy = true; f.say('BUSY ON'); f.mark('busyOn'); } };
  f.busyOff = () => { if (f.busy) { f.busy = false; f.say('BUSY OFF'); f.mark('busyOff'); } };
  f.pttOn = () => { f.ptt = true; f.say('PTT ON'); f.mark('pttOn'); };
  f.pttOff = () => { f.ptt = false; f.say('PTT OFF'); f.mark('pttOff'); };
  // End of the link as VardeFM reports it; any burst of ours ends with it.
  f.down = () => {
    f.ended = true;
    if (f.ptt) f.pttOff();
    f.busyOff();
    if (f.linked) { f.linked = false; f.say('DISCONNECTED'); }
  };
  srv(port, (sock) => {
    if (f.sock) f.sock.destroy();
    f.sock = sock;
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
        const at = Date.now();
        f.lines.push({ l, at });
        const w = l.split(/\s+/)[0].toUpperCase();
        f.say('OK');
        if (w === 'VERSION') { f.say('VERSION VardeFM 0.3.2-ortoo.1'); continue; }
        if (w === 'CONNECT') f.calling = true;
        if (w === 'ABORT') {
          if (!f.abort && f.linked) {
            // Where the Disc lands: in the ACK slot only if no burst of ours started since the last decode.
            const ours = f.events.filter((e) => e.kind === 'pttOn' && e.at >= f.lastDecode).length;
            const inSlot = f.lastDecode > 0 && at >= f.lastDecode && at < f.slotEnd && ours === 0 && !f.ptt;
            f.abort = { at, inSlot, sinceDecode: at - f.lastDecode, ptt: f.ptt };
          }
          f.calling = false;
          f.down();
        }
        if (w === 'DISCONNECT') {
          f.disconnects.push(at);
          if (f.calling) { f.calling = false; f.say('DISCONNECTED'); } else if (f.linked && f.answerDisconnect) setTimeout(() => f.down(), 300);
        }
      }
    });
  });
  srv(port + 1, (sock) => {
    if (f.dataSock) f.dataSock.destroy();
    f.dataSock = sock;
    sock.on('error', () => {});
    sock.on('data', (d) => {
      f.data.push(Buffer.from(d));
      f.pending += d.length;
      f.say(`BUFFER ${f.pending}`);
      // Not a file transfer: Ortoo's own short messages go out at once.
      if (!f.holdBuffer) setTimeout(() => { if (!f.holdBuffer) { f.pending = 0; f.say('BUFFER 0'); } }, 150);
    });
  });
  f.sendData = (b) => { if (f.dataSock && !f.dataSock.destroyed) f.dataSock.write(b); };
  f.connected = (me, peer) => { f.calling = false; f.linked = true; f.say(`CONNECTED ${me} ${peer} NARROW`); };
  // The peer sends us `chunks` (one per burst); we ACK each. Runs until the link
  // ends, the chunks run out, or `quietAfter` bursts (then the peer goes quiet).
  f.rxScript = async (chunks, { quietAfter = Infinity } = {}) => {
    let n = 0;
    while (!f.ended && n < chunks.length && n < quietAfter) {
      f.busyOn();                                   // the peer's data burst
      await sleep(PEER_DATA_MS);
      if (f.ended) return;
      f.sendData(chunks[n++]);
      f.lastDecode = Date.now(); f.slotEnd = f.lastDecode + TURN_MS;
      f.say('SN 15.0'); f.mark('decode');
      f.busyOff();
      if (goBox) { await sleep(20); if (f.ended) return; f.busyOn(); }
      await sleepUntil(f.slotEnd);
      if (f.ended) return;
      f.pttOn();                                    // our ACK
      await sleep(OUR_ACK_MS);
      if (f.ended) return;
      f.pttOff();
      await f.ownTail();
      await sleep(PEER_TURN_MS - (goBox ? 120 : 0)); // the peer keys its next burst
    }
  };
  // We send: our data burst, the peer's ACK (decoded: SN, BUFFER down), our next burst.
  f.txScript = async ({ quietAfter = Infinity, per = 2000 } = {}) => {
    let n = 0;
    while (!f.ended && f.pending > 0 && n < quietAfter) {
      if (goBox) { f.busyOn(); await sleep(185); if (f.ended) return; }
      f.pttOn();                                    // our data burst
      await sleep(OUR_DATA_MS);
      if (f.ended) return;
      f.pttOff();
      await f.ownTail();
      await sleep(PEER_TURN_MS - (goBox ? 120 : 0));
      if (f.ended) return;
      f.busyOn();                                   // the peer's ACK
      await sleep(PEER_ACK_MS);
      if (f.ended) return;
      n++;
      f.pending = Math.max(1, f.pending - per);     // never 0: the file isn't finished here
      f.lastDecode = Date.now(); f.slotEnd = f.lastDecode + TURN_MS;
      f.say('SN 15.0'); f.mark('decode');
      f.say(`BUFFER ${f.pending}`);
      f.busyOff();
      await sleepUntil(f.slotEnd - (goBox ? 185 : 0));
    }
  };
  // Go Box: BUSY OFF 9 ms after PTT OFF, then a blip from 50 to 120 ms.
  f.ownTail = async () => {
    if (!goBox) return;
    await sleep(9); f.busyOff();
    await sleep(41); if (f.ended) return; f.busyOn();
    await sleep(70); f.busyOff();
  };
  f.count = (re, since = 0) => f.lines.filter((x) => x.at >= since && re.test(x.l)).length;
  f.find = (re, since = 0) => f.lines.find((x) => x.at >= since && re.test(x.l)) || null;
  f.stop = () => { if (f.sock) f.sock.destroy(); if (f.dataSock) f.dataSock.destroy(); f.servers.forEach((s) => s.close()); };
  return f;
}

// ----------------------------------------------------------------- Ortoo --

let finished = false;
const fakeVardes = {}; // call -> fakeVarde, started on first use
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

  // A file going either way, or our data queued: ABORT on the first SN after
  // Stop (a burst from the peer just decoded), BUSY or not; nothing before it.
  const abortOnSn = async (label, wait) => {
    mock.setForcedBusy('N3LO', true);
    await sleep(200);
    const s0 = Date.now();
    await stop(A);
    await sleep(50);
    // Before the first SN after Stop: nothing sent, and "disconnecting" (an SN may come at once).
    const snBy = firstIn(A, /^SN /, s0);
    check(snBy !== null || A.state.session === 'disconnecting', `just after Stop: session ${A.state.session}${snBy !== null ? ' (an SN came already)' : ''}`);
    await waitFor(() => idle(A), wait, 'N3LO idle');
    const sn = firstIn(A, /^SN /, s0);
    const early = cmds(A, /^(DISCONNECT|ABORT)$/, s0).filter((c) => sn === null || c.at < sn);
    check(early.length === 0, `before that SN: ${early.map((c) => c.l).join(', ') || 'nothing sent'}`);
    const at = firstAt(A, /^ABORT$/, s0);
    check(sn !== null && at !== null && at >= sn && at - sn <= 150,
      `${label}: first SN ${secs(sn && sn - s0)} after Stop, ABORT ${secs(at && at - s0)} (wanted on the SN; BUSY on throughout)`);
    check(cmds(A, /^DISCONNECT$/, s0).length === 0, 'no DISCONNECT');
    return s0;
  };

  await scenario('sending-file', 'sending a file: no DISCONNECT; ABORT on the first SN after Stop, BUSY or not', async () => {
    await link();
    const r = await sendFileRaw(A, 'big-out.bin', noise(200000, 7));
    check(r.status === 200, `sendfile: ${r.status}`);
    await waitFor(() => A.state.buffer > 0 && A.state.transfer, 5000, 'N3LO sending');
    await abortOnSn('sending a file', 5000); // mock-net: the sender gets an SN every 3 s
  });

  await scenario('data-queued', 'text still in the modem buffer: no DISCONNECT; ABORT on the first SN after Stop', async () => {
    await link();
    const r = await api(A, 'POST', '/api/send', { text: 'q'.repeat(40000) });
    check(r.status === 200, `send: ${r.status}`);
    await waitFor(() => A.state.buffer > 0, 5000, 'BUFFER > 0');
    await abortOnSn('data queued', 5000);
  });

  await scenario('receiving-file', 'receiving a file, the channel BUSY throughout: ABORT on the first SN after Stop', async () => {
    await link();
    const r = await sendFileRaw(B, 'big-in.bin', noise(300000, 9));
    check(r.status === 200, `W6ABC sendfile: ${r.status}`);
    await waitFor(() => A.state.transfer && A.state.transfer.direction === 'rx' && A.state.transfer.done > 0, 8000, 'N3LO receiving');
    const s0 = await abortOnSn('receiving a file', 4000); // the receiver gets an SN every second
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

  // ---- scripted fake VardeFM (Go Box N0GBX / Beelink N0BLK), peer K1PER ----
  const fakeStation = async (st) => {
    if (!fakeVardes[st.call]) {
      fakeVardes[st.call] = fakeVarde(st.port, { goBox: st.goBox });
      startOrtoo(st);
      await waitFor(() => online(st) && st.state.modem.name === 'VardeFM', 20000, `${st.call} online on VardeFM`);
      await sleep(1500);
    }
    return fakeVardes[st.call];
  };
  const fakeLink = async (st, f) => {
    await waitFor(() => idle(st), 15000, `${st.call} idle`);
    f.reset();
    const r = await api(st, 'POST', '/api/connect', { callsign: 'K1PER' });
    if (r.status !== 200) throw new Error(`connect: ${r.status} ${r.json && r.json.error}`);
    await waitFor(() => f.calling, 3000, 'CONNECT');
    f.connected(st.call, 'K1PER');
    await waitFor(() => connectedTo(st, 'K1PER'), 3000, `${st.call} connected`);
    await sleep(800); // link-up chatter out of the way
  };
  const fakeDone = async (st, f) => {
    f.ended = true;
    f.down();
    await waitFor(() => idle(st), 15000, `${st.call} idle`).catch(() => null);
  };
  // A VARA Chat file frame, cut into one chunk per burst.
  const frameChunks = (name, size, per, seed) => {
    const payload = zlib.deflateRawSync(Buffer.concat([Buffer.from(`${name}#`, 'utf8'), noise(size, seed)]));
    const frame = Buffer.concat([Buffer.from(`${payload.length}#`, 'latin1'), payload]);
    const out = [];
    for (let i = 0; i < frame.length; i += per) out.push(frame.subarray(i, i + per));
    return out;
  };
  const pttOns = (f) => f.events.filter((e) => e.kind === 'pttOn').length;
  // The message area shows the wait; the debug log has the ms from the SN line to the ABORT.
  const checkSlotLines = (st, s0) => {
    check(logsSince(st, s0, /^Stopping: waiting for a gap from K1PER(…|\.\.\.)$/).length === 1, `log: ${fmtLines(logsSince(st, s0))}`);
    const dbg = fs.readFileSync(path.join(st.dir, 'server.out'), 'utf8').split(/\r?\n/).filter((l) => /ABORT \d+ ms after the SN line/.test(l)).pop() || '';
    check(/ABORT \d+ ms after the SN line/.test(dbg), `debug: ${dbg.replace(/^\[[^\]]+\] /, '') || 'no "ms after the SN line" line'}`);
  };
  const slotText = (a) => (a ? `${a.sinceDecode} ms after the peer's burst was decoded, ${a.inSlot ? 'in the ACK slot' : `not in the ACK slot${a.ptt ? ' (our PTT on)' : ''}`}` : 'no ABORT');

  for (const st of [GB, BL]) {
    const kind = st.goBox ? 'gobox' : 'beelink';
    await scenario(`rx-slot-${kind}`, `receiving a file (${st.goBox ? 'Go Box' : 'Beelink'}), Stop during our ACK: ABORT on the next SN, in the ACK slot`, async () => {
      const f = await fakeStation(st);
      await fakeLink(st, f);
      const script = f.rxScript(frameChunks(`rx-${kind}.bin`, 40000, 1500, 11));
      try {
        await waitFor(() => pttOns(f) >= 2 && f.ptt, 15000, 'our 2nd ACK on the air');
        await sleep(100);
        check(st.state.transfer && st.state.transfer.direction === 'rx', `receiving: ${JSON.stringify(st.state.transfer)}`);
        const s0 = Date.now();
        await stop(st);
        await waitFor(() => f.abort || f.disconnects.some((t) => t >= s0), 8000, 'ABORT or DISCONNECT');
        check(f.abort && f.abort.inSlot && f.abort.sinceDecode <= 100, `ABORT ${secs(f.abort && f.abort.at - s0)} after Stop: ${slotText(f.abort)}`);
        check(!f.disconnects.some((t) => t >= s0), 'no DISCONNECT');
        await waitFor(() => idle(st), 5000, `${st.call} idle`);
        checkSlotLines(st, s0);
      } finally { await fakeDone(st, f); await script; }
    });
  }

  for (const st of [GB, BL]) {
    const kind = st.goBox ? 'gobox' : 'beelink';
    await scenario(`tx-slot-${kind}`, `sending a file (${st.goBox ? 'Go Box' : 'Beelink'}), Stop during our data burst: ABORT on the SN of the peer's ACK`, async () => {
      const f = await fakeStation(st);
      await fakeLink(st, f);
      f.holdBuffer = true;
      const r = await sendFileRaw(st, `tx-${kind}.bin`, noise(60000, 13));
      check(r.status === 200, `sendfile: ${r.status}`);
      await waitFor(() => f.pending > 20000 && st.state.buffer > 0, 5000, 'the file in the modem buffer');
      const script = f.txScript();
      try {
        await waitFor(() => pttOns(f) >= 2 && f.ptt, 15000, 'our 2nd data burst on the air');
        await sleep(300);
        const s0 = Date.now();
        await stop(st);
        await waitFor(() => f.abort || f.disconnects.some((t) => t >= s0), 8000, 'ABORT or DISCONNECT');
        check(f.abort && f.abort.inSlot && f.abort.sinceDecode <= 100, `ABORT ${secs(f.abort && f.abort.at - s0)} after Stop: ${slotText(f.abort)}`);
        check(!f.disconnects.some((t) => t >= s0), 'no DISCONNECT');
        await waitFor(() => idle(st), 5000, `${st.call} idle`);
        checkSlotLines(st, s0);
      } finally { await fakeDone(st, f); await script; }
    });
  }

  await scenario('second-stop-sn', 'receiving (Beelink), a second Stop while waiting for the gap: forced, ABORT at once on a clear channel', async () => {
    const st = BL;
    const f = await fakeStation(st);
    await fakeLink(st, f);
    const script = f.rxScript(frameChunks('rx-2nd.bin', 40000, 1500, 23));
    try {
      await waitFor(() => pttOns(f) >= 2 && f.ptt, 15000, 'our 2nd ACK on the air');
      await sleep(50);
      const s0 = Date.now();
      await stop(st);
      await sleep(100);
      check(!f.abort && !f.disconnects.some((t) => t >= s0) && showsDisconnecting(st, 'K1PER')
        && logsSince(st, s0, /^Stopping: waiting for a gap from K1PER(…|\.\.\.)$/).length === 1,
      `first Stop: ${f.abort ? 'ABORT' : 'nothing sent'}, session ${st.state.session}, log: ${fmtLines(logsSince(st, s0))}`);
      const s1 = Date.now();
      await stop(st); // our ACK still on the air; no BUSY (Beelink)
      await waitFor(() => f.abort, 3000, 'ABORT');
      check(f.abort.at - s1 <= 100 && f.abort.ptt, `ABORT ${f.abort.at - s1} ms after the 2nd Stop (wanted at once; forced, so not in the ACK slot: ${slotText(f.abort)})`);
      check(!f.disconnects.some((t) => t >= s0), 'no DISCONNECT');
      await waitFor(() => idle(st), 5000, `${st.call} idle`);
    } finally { await fakeDone(st, f); await script; }
  });

  await scenario('rx-quiet', 'receiving, the peer quiet (no SN): DISCONNECT at STOP_SN_WAIT_MS (default 6 s), no ABORT', async () => {
    const st = BL; // no ORTOO_STOP_* overrides
    const f = await fakeStation(st);
    await fakeLink(st, f);
    try {
      await f.rxScript(frameChunks('rx-quiet.bin', 40000, 1500, 17), { quietAfter: 2 });
      check(st.state.transfer && st.state.transfer.direction === 'rx', `receiving, then the peer quiet: ${JSON.stringify(st.state.transfer)}`);
      await sleep(300);
      const s0 = Date.now();
      await stop(st);
      await sleep(5500);
      check(!f.abort && !f.disconnects.some((t) => t >= s0) && showsDisconnecting(st, 'K1PER'),
        `${secs(Date.now() - s0)}: ${f.abort ? 'ABORT' : 'no ABORT'}, ${f.disconnects.filter((t) => t >= s0).length} DISCONNECT, session ${st.state.session}`);
      await waitFor(() => f.abort || f.disconnects.some((t) => t >= s0), 3000, 'DISCONNECT');
      const dAt = f.disconnects.find((t) => t >= s0);
      check(dAt && dAt - s0 >= 5900 && dAt - s0 <= 6600 && !f.abort, `DISCONNECT ${secs(dAt && dAt - s0)} after Stop (wanted 6 s), ${f.abort ? 'and an ABORT' : 'no ABORT'}`);
      await waitFor(() => idle(st), 5000, `${st.call} idle`);
      check(logsSince(st, s0, DISC_LINE('K1PER')).length === 1 && logsSince(st, s0, /^Disconnected from K1PER$/).length === 1 && !logsSince(st, s0, /Link aborted/).length,
        `log: ${fmtLines(logsSince(st, s0))}`);
    } finally { await fakeDone(st, f); }
  });

  await scenario('tx-quiet', 'our data queued, the peer quiet, BUSY: no DISCONNECT; ABORT just after BUSY OFF, past STOP_SN_WAIT_MS', async () => {
    const st = GB;
    const f = await fakeStation(st);
    await fakeLink(st, f);
    try {
      f.holdBuffer = true;
      const r = await sendFileRaw(st, 'tx-quiet.bin', noise(60000, 19));
      check(r.status === 200, `sendfile: ${r.status}`);
      await waitFor(() => f.pending > 20000 && st.state.buffer > 0, 5000, 'the file in the modem buffer');
      await f.txScript({ quietAfter: 1 }); // one burst and its ACK, then the peer is quiet
      f.busyOn(); // someone else's signal (no PTT of ours)
      await sleep(200);
      const s0 = Date.now();
      await stop(st);
      const offAt = s0 + SN_MS + 500;
      await sleepUntil(offAt);
      check(!f.abort && !f.disconnects.some((t) => t >= s0) && st.state.session === 'disconnecting',
        `${secs(Date.now() - s0)}, BUSY: ${f.abort ? 'ABORT' : 'no ABORT'}, ${f.disconnects.filter((t) => t >= s0).length} DISCONNECT, session ${st.state.session}`);
      const off = Date.now();
      f.busyOff();
      await waitFor(() => f.abort, 3000, 'ABORT');
      check(f.abort.at >= off && f.abort.at - off <= 150, `ABORT ${secs(f.abort.at - s0)} after Stop; BUSY OFF at ${secs(off - s0)} (wanted just after it)`);
      check(!f.disconnects.some((t) => t >= s0), 'no DISCONNECT');
    } finally { await fakeDone(st, f); }
  });

  // B: the BUSY waits ignore BUSY of our own transmission (Go Box). Each uses a
  // second Stop while disconnecting (the modem doesn't answer DISCONNECT).
  const secondStopSetup = async (st, f) => {
    await fakeLink(st, f);
    f.answerDisconnect = false;
    const s0 = Date.now();
    await stop(st);
    await sleep(300);
    check(f.disconnects.some((t) => t >= s0) && !f.abort && showsDisconnecting(st, 'K1PER'), `first Stop: DISCONNECT, session ${st.state.session}`);
  };

  await scenario('own-busy-pre-ptt', 'BUSY ON, then our PTT ON 185 ms later: ours; ABORT at that PTT ON', async () => {
    const st = GB;
    const f = await fakeStation(st);
    try {
      await secondStopSetup(st, f);
      const t1 = Date.now();
      f.busyOn();
      await sleep(50);
      await stop(st); // the second Stop, BUSY on
      await sleepUntil(t1 + 185);
      const pttAt = Date.now();
      if (!f.ended) f.pttOn();
      await sleep(2000);
      if (!f.ended) { f.pttOff(); await sleep(9); f.busyOff(); }
      await waitFor(() => f.abort, 3000, 'ABORT');
      check(f.abort.at >= pttAt && f.abort.at - pttAt <= 100,
        `ABORT ${f.abort.at - pttAt} ms after our PTT ON (wanted at it: the BUSY was ours), ${f.abort.at - t1} ms after BUSY ON`);
    } finally { await fakeDone(st, f); }
  });

  await scenario('own-busy-post-ptt', 'BUSY ON 50 ms after our PTT OFF: ours; ABORT at once', async () => {
    const st = GB;
    const f = await fakeStation(st);
    try {
      await secondStopSetup(st, f);
      f.pttOn();
      await sleep(500);
      f.pttOff();
      const off = Date.now();
      await sleepUntil(off + 50);
      f.busyOn();
      await sleepUntil(off + 70);
      const s1 = Date.now();
      await stop(st); // the second Stop, BUSY on
      await sleepUntil(off + 350);
      if (!f.ended) f.busyOff();
      await waitFor(() => f.abort, 3000, 'ABORT');
      check(f.abort.at - s1 <= 100, `ABORT ${f.abort.at - s1} ms after the 2nd Stop (wanted at once: the BUSY was ours; it ended ${off + 350 - s1} ms after)`);
    } finally { await fakeDone(st, f); }
  });

  await scenario('peer-busy-cap', 'BUSY ON 50 ms after our PTT OFF, still on 400 ms after: the peer\'s; ABORT just after BUSY OFF', async () => {
    const st = GB;
    const f = await fakeStation(st);
    try {
      await secondStopSetup(st, f);
      f.pttOn();
      await sleep(500);
      f.pttOff();
      const off = Date.now();
      await sleepUntil(off + 50);
      f.busyOn();
      await sleepUntil(off + 450);
      await stop(st); // the second Stop, BUSY on for 400 ms
      await sleepUntil(off + 1300);
      check(!f.abort, `no ABORT while that BUSY lasts (${f.abort ? `ABORT at ${f.abort.at - off} ms after PTT OFF` : 'none'})`);
      const busyOffAt = Date.now();
      f.busyOff();
      await waitFor(() => f.abort, 3000, 'ABORT');
      check(f.abort.at >= busyOffAt && f.abort.at - busyOffAt <= 150, `ABORT ${f.abort.at - busyOffAt} ms after BUSY OFF (wanted just after it)`);
    } finally { await fakeDone(st, f); }
  });

  await scenario('vara-same','VARA FM: Stop in every state sends what it sent at 69643fb, ABORT at once', async () => {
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
  await Promise.all([A, B, D, GB, BL, VNEW, VOLD].map(stopOrtoo));
  mock.stop();
  Object.values(fakeVardes).forEach((x) => x.stop());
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
