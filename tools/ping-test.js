// ping-test.js - Ping in the server (Ping stage 2; C:\temp\ping-proposal.txt and its
// DECISIONS 2026-12-16): POST /api/ping { target, via1, via2, force }, state.ping, a short
// Connect, the S/N exchange, a polite Disconnect, one result line in place of "S/N with X".
//
//   node tools/ping-test.js [workdir] [--only name,name]
//
// Scripted fake VardeFM N0PNG (7600/7601, dead KISS 7609, HTTP 3431) playing the called
// station K1PER (an Ortoo: its hello and report on the data port) or K2NON (no Ortoo: nothing).
// Reply wait shortened: ORTOO_PING_REPLY_WAIT_MS=3000, ORTOO_PING_REPLY_PER_VIA_MS=2000 (so
// 3 / 5 / 7 s); the defaults (10 s + 8 s per Via) are checked in server.js's text.
//
//   defaults        PING_REPLY_WAIT_MS 10000 and 8000 per Via (envMs), callTimeoutMs for the call
//   refuse          400: no / a bad call sign, our own call; 409 in Connect's order, nothing sent,
//                   a "ping: refused" debug line each: linked ("Ping: not while connected to
//                   K1PER. Disconnect first."), calling ("Ping: not while calling K1PER."), the
//                   queue calling ("Ping: the queue is calling K1PER."), Via on VardeFM 0.3.1
//                   ("Not pinging K1PER via W6ABC: VardeFM 0.3.1 can't connect via other
//                   stations (needs VardeFM 0.3.2+).")
//   via-same        Connect and Ping: the target as a Via, or Via 1 = Via 2 (any case): 400 "The
//                   station you call can't also be a Via." / "Via 1 and Via 2 are the same
//                   station.", nothing sent; K1PER via K1PER-7 goes
//   offline         a station whose modem never answers: 409 "Ping: the modem is not connected."
//   direct          K1PER not known as an Ortoo yet: "Pinging K1PER…", CONNECT, state.ping
//                   calling -> measuring -> closing -> null (startedAt a number), our hello
//                   alone, their hello + report, our report BEFORE the DISCONNECT (one
//                   DISCONNECT, no ABORT, closing by 'ping'), "Disconnecting from K1PER…",
//                   "Disconnected from K1PER", then ONE line "Ping K1PER: I hear them 18.2 dB
//                   good, they hear me 19.5 dB good (direct)" and no "S/N with" line; not in
//                   Recent; Heard: both columns; "ping:" debug lines
//   remembered      the same peer again (now known): our hello and report in one write
//   no-report       K2NON (no Ortoo) sends nothing: DISCONNECT at the reply wait (3 s), "they
//                   hear me: not known (K2NON sent no S/N report: not running Ortoo?)"; K1PER
//                   (known) silent: "(no report came)"
//   no-sn           a modem with no SN lines (WRONG to UNPROTO SN ON): "I hear them: not known
//                   (this modem gives no S/N)"
//   via             via W6ABC: CONNECT ... VIA W6ABC; "Ping K1PER via W6ABC: I hear W6ABC 16.0 dB
//                   good, K1PER hears W6ABC 12.0 dB fair (last hop only)"; Heard: K1PER's "they
//                   hear me" not touched; no report: hang-up at 5 s; two Vias: "(last hops only;
//                   W6ABC to W6DEF not measured)", hang-up at 7 s
//   fail            no answer: "Ping K1PER: no answer (busy, out of range, or not listening)"
//                   (warn), no "No answer from" line; the channel busy all along: "Ping K1PER:
//                   channel busy, ping cancelled"; via: "Ping K1PER via W6ABC: no answer (W6ABC
//                   or K1PER not reachable, or its modem isn't running --digi)"; state.ping null
//   stopped         Cancel call while calling: ABORT, "Ping K1PER stopped" (no "Call to K1PER
//                   cancelled"); Stop (/api/abort) while measuring: "Ping K1PER stopped; I hear
//                   them 18.2 dB good, they hear me: not known (direct)"
//   force-stop      (on-air 12-16 (a)) Disconnect while a ping is linked: Force at once (mode
//                   'force', ABORT within 1 s once clear, no DISCONNECT), "Ping K1PER stopped; I
//                   hear them ..."; the channel busy: no ABORT until BUSY OFF; Stop (/api/abort):
//                   the same; a plain Connect's Disconnect still sends DISCONNECT (no ABORT)
//   sendfile-refused (R1) Send File while a ping runs (calling or linked; To another station, To the
//                   pinged one, or on the link): 409 "Not while pinging K1PER.", nothing queued or sent
//   peer-ends       the peer's Disc before its report: "Ping K1PER: they hung up; I hear them
//                   ..." (warn); the modem connection lost before any reading: "Ping K1PER: link
//                   lost before any reading"; after one: "Ping K1PER: link lost; I hear them ..."
//   other-station   while calling K1PER, K9XYZ's link comes up: "Ping K1PER cancelled: K9XYZ
//                   connected first", that link left up (no DISCONNECT), state.ping null
//   queue-held      a file for K1PER queued before the ping (Send File is refused during one, R1),
//                   its call cancelled, Retry during the ping: not called or sent on the ping link
//                   (still queued, a "relay: held: a ping" debug line); its tries and next try
//                   NOT moved
//   rx-file         K1PER sends us a file after its report: taken (delivered), then the hang-up
//   report-held     our data stuck in the modem (BUFFER > 0) holds our report: the hang-up sends
//                   it anyway (DISCONNECT lets queued data go first), 250 ms ahead of DISCONNECT
//   wrong-connect   (review 1) the modem answers WRONG to the ping's CONNECT: "Ping K1PER: the modem
//                   rejected the call" / via: "Ping K1PER via W6ABC: VardeFM rejected the call. ..."
//                   (fail), state.ping null; a plain Connect to K1PER after it is a plain link
//   disc-calling    (review 2) Disconnect while the ping calls: as Cancel call (ABORT, "Ping K1PER
//                   stopped", no "Disconnected from"), state.ping null, and the queue calls again
//   queue-next      (review 3) a queued item with a later next try: the ping neither calls it nor
//                   moves its next try
//   more-ends       (review 4, 5, 9) Ping right after an ABORT (its drain): "Ping: not while the
//                   last link is closing."; the modem connection lost while calling: "Ping K1PER:
//                   the modem connection was lost" (warn); Force while our DISCONNECT goes, and the
//                   modem connection lost then: the result as done, not "link lost"
//   connect-same    a plain Connect still ends with its "S/N with K1PER" line and goes in Recent
// mock-net (7700-7730, Ortoo HTTP 3432-3434; N3LO-7 a digipeater):
//   mock-direct     N3LO pings W6ABC, both Ortoo: the result line with both numbers, each word
//                   the one rule's (public/snr-band.js); W6ABC sees a plain link and its own
//                   "S/N with N3LO" line with TX known (our report came before the hang-up)
//   mock-via        N3LO pings K6DEF via N3LO-7: "I hear N3LO-7 ..., K6DEF hears N3LO-7 ...
//                   (last hop only)"
//   mock-leveltest  N3LO's level test running: 409 "Ping: not during the level test.", no CONNECT

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const zlib = require('zlib');
const { spawn } = require('child_process');
const { startMockNet } = require('./mock-net');
const { fakeVarde } = require('./fake-modems');
const { snrBand } = require('../public/snr-band.js');

const REPO = path.join(__dirname, '..');
const SERVER_JS = path.join(REPO, 'server.js');
const PING_ENV = { ORTOO_PING_REPLY_WAIT_MS: '3000', ORTOO_PING_REPLY_PER_VIA_MS: '2000' };
const WAIT = [3000, 5000, 7000];
const FX = { call: 'N0PNG', port: 7600, http: 3431, kissPort: 7609, env: PING_ENV };
const OFF = { call: 'N0OFF', port: 7650, http: 3435, kissPort: 7659, env: PING_ENV }; // nothing listens there
const A = { call: 'N3LO', port: 7700, http: 3432, env: PING_ENV };
const B = { call: 'W6ABC', port: 7710, http: 3433, env: PING_ENV };
const D = { call: 'K6DEF', port: 7730, http: 3434, env: PING_ENV };

const args = process.argv.slice(2);
const onlyArg = args.indexOf('--only');
const only = onlyArg !== -1 ? args[onlyArg + 1].split(',') : null;
const want = (n) => !only || only.includes(n);
const workdir = args.find((a, i) => !a.startsWith('--') && args[i - 1] !== '--only')
  || fs.mkdtempSync(path.join(os.tmpdir(), 'ortoo-ping-test-'));

const t0 = Date.now();
const out = (...p) => console.log(`[${String(((Date.now() - t0) / 1000).toFixed(1)).padStart(6)} s]`, ...p);
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });

// ----------------------------------------------------------------- Ortoo --

let finished = false;
function startOrtoo(st) {
  st.dir = path.join(workdir, st.call);
  st.files = path.join(st.dir, 'files');
  fs.mkdirSync(st.files, { recursive: true });
  st.settingsPath = path.join(st.dir, 'settings.json');
  fs.writeFileSync(st.settingsPath, JSON.stringify({
    callsign: st.call, varaHost: '127.0.0.1', varaCmdPort: st.port, varaDataPort: st.port + 1,
    httpPort: st.http, listen: true, modem: 'auto', saveLog: false, autoDisconnectAfterFile: false,
    downloadDir: st.files, relayFiles: true, kissHost: '127.0.0.1', kissPort: st.kissPort || st.port + 2,
  }, null, 2));
  st.logs = [];
  st.rows = new Map();
  st.state = null;
  st.states = []; // { at, session, ping, closing }
  const o = fs.openSync(path.join(st.dir, 'server.out'), 'a');
  st.proc = spawn(process.execPath, [SERVER_JS], {
    env: { ...process.env, ...(st.env || {}), ORTOO_SETTINGS: st.settingsPath, PORT: String(st.http), ORTOO_TIME_SCALE: '1' },
    stdio: ['ignore', o, o], windowsHide: true,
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
function onState(st, d) {
  st.state = d;
  st.states.push({ at: Date.now(), session: d.session, ping: d.ping === undefined ? 'missing' : d.ping, closing: d.closing });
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
        if (ev[1] === 'init') { onState(st, d.state); for (const e of d.deliveries || []) st.rows.set(e.id, e); }
        if (ev[1] === 'state') onState(st, d);
        if (ev[1] === 'log') st.logs.push({ ...d, at: Date.now() });
        if (ev[1] === 'delivery') st.rows.set(d.id, d);
        if (ev[1] === 'heard') st.heard = d;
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
      res.on('end', () => { let json = null; try { json = JSON.parse(txt); } catch { /* not JSON */ } resolve({ status: res.statusCode, json, txt }); });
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
const post = (st, p, body = {}) => api(st, 'POST', p, body);
const ping = (st, target, vias = [], extra = {}) => post(st, '/api/ping', { target, via1: vias[0], via2: vias[1], ...extra });
const logsSince = (st, since, re = /./) => st.logs.filter((l) => l.at >= since && re.test(l.text));
const fmtLines = (ls) => ls.map((l) => `"${l.text}"${l.tone ? ` (${l.tone})` : ''}`).join(' | ') || 'none';
const idle = (st) => st.state && st.state.session === 'idle';
const online = (st) => !!st.state && st.state.vara === 'online' && !!st.state.modem;
const res = (r) => `${r.status} ${r.txt}`;
const debugText = (st) => { try { return fs.readFileSync(path.join(st.dir, 'ortoo-debug.log'), 'latin1'); } catch { return ''; } };
const debugSince = (st, n0, re) => debugText(st).slice(n0).split(/\r?\n/).filter((l) => re.test(l));
// "21.3 dB good": the word is the one rule's for that number.
const worded = (num, word) => snrBand(Number(num)).word === word;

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
}

// ---- the scripted fake VardeFM ----
let fv = null;
async function fakeStation() {
  if (!fv) {
    fv = fakeVarde(FX.port, { goBox: false });
    startOrtoo(FX);
    await waitFor(() => online(FX) && FX.state.modem.name === 'VardeFM', 20000, 'N0PNG online on VardeFM');
    await sleep(1500);
  }
  return fv;
}
// Idle, settled, the fake reset; the data port watched for our first SNR report (its time).
async function fresh(f) {
  if (!idle(FX)) { await post(FX, '/api/abort'); await waitFor(() => idle(FX), 15000, 'N0PNG idle').catch(() => null); }
  await waitFor(() => idle(FX) && online(FX), 20000, 'N0PNG idle and online');
  await sleep(2500); // an ABORT's settle time
  f.reset();
  f.snrAt = 0; f.helloAt = 0;
  clearInterval(f.dataWatch);
  f.dataWatch = setInterval(() => {
    const t = Buffer.concat(f.data).toString('latin1');
    if (!f.helloAt && t.includes('\x01ORTOO 1')) f.helloAt = Date.now();
    if (!f.snrAt && /\x01SNR -?\d/.test(t)) f.snrAt = Date.now();
  }, 10);
}
// Drop the modem connection and wait for N0PNG to be back (offline first: the kick is not seen at once).
async function reconnect(f) {
  f.kick();
  await waitFor(() => !online(FX), 5000, 'N0PNG offline');
  await waitFor(() => online(FX) && idle(FX), 20000, 'N0PNG back online');
  await sleep(1500);
}
const dataText = (f) => Buffer.concat(f.data).toString('latin1');
// Ping, and wait for its CONNECT line at the fake; { r, at }.
async function pingNow(f, target, vias = [], extra = {}) {
  const n = f.connects.length;
  const r = await ping(FX, target, vias, extra);
  if (r.status !== 200) return { r, at: 0 };
  await waitFor(() => f.connects.length > n, 3000, 'CONNECT');
  return { r, at: f.connects[f.connects.length - 1].at };
}
// The called station answers: CONNECTED, an SN reading of its answer.
function answer(f, peer, sn = '18.2') {
  f.connected(FX.call, peer);
  setTimeout(() => f.say(`SN ${sn}`), 50);
  return Date.now();
}
// An Ortoo peer: once our hello is in, its hello + report (one burst: an SN line first).
async function ortooReply(f, { db = '19.5', sn = '17.9', after = 600 } = {}) {
  await waitFor(() => f.helloAt, 5000, 'our hello');
  await sleep(after);
  f.say(`SN ${sn}`);
  const rep = `\x01SNR ${db}`;
  f.sendData(Buffer.from(`9 \x01ORTOO 1\r${rep.length} ${rep}`, 'latin1'));
  return Date.now();
}
// "Pinging X…" first, then the ping's own line(s): [1] is the result.
// `call` known as an Ortoo here (settings.ortooPeers): if not yet, a plain Connect with its hello first.
async function makeKnown(f, call) {
  const known = () => api(FX, 'GET', '/api/settings').then((r) => (r.json.ortooPeers || []).includes(call));
  if (await known()) return;
  await fresh(f);
  await post(FX, '/api/connect', { callsign: call });
  await waitFor(() => f.calling, 3000, 'CONNECT');
  answer(f, call, '15.0');
  await ortooReply(f, { db: '15.0' });
  await waitFor(known, 3000, `${call} known as an Ortoo`);
  await sleep(500);
  await post(FX, '/api/disconnect');
  await waitFor(() => idle(FX), 10000, 'idle');
}
const pingLines = (st, since) => logsSince(st, since, /^Ping(ing)? /);
const discAfter = (f, since) => f.disconnects.filter((t) => t >= since);
const aborts = (f, since) => f.lines.filter((x) => x.at >= since && /^ABORT\b/.test(x.l));

async function run() {
  await scenario('defaults', 'server.js: the reply wait 10 s + 8 s per Via by default (ORTOO_PING_REPLY_WAIT_MS / _PER_VIA_MS for tests)', async () => {
    const src = fs.readFileSync(SERVER_JS, 'utf8');
    check(/const PING_REPLY_WAIT_MS = envMs\('ORTOO_PING_REPLY_WAIT_MS', 10000\);/.test(src), 'PING_REPLY_WAIT_MS = envMs(\'ORTOO_PING_REPLY_WAIT_MS\', 10000)');
    check(/const PING_REPLY_PER_VIA_MS = envMs\('ORTOO_PING_REPLY_PER_VIA_MS', 8000\);/.test(src), 'PING_REPLY_PER_VIA_MS = envMs(\'ORTOO_PING_REPLY_PER_VIA_MS\', 8000)');
  });

  await scenario('refuse', 'bad / own call 400; linked, calling, the queue calling, Via on 0.3.1: 409 with the texts, nothing sent', async () => {
    const f = await fakeStation();
    await fresh(f);
    const n0 = debugText(FX).length;
    for (const [body, code, re] of [[{}, 400, /^Invalid callsign$/], [{ target: 'N0/PNG' }, 400, /^Invalid callsign$/], [{ target: 'n0png' }, 400, /own call/i], [{ target: 'K1PER', via1: 'N0PNG' }, 400, /own call|Invalid/i]]) {
      const r = await post(FX, '/api/ping', body);
      check(r.status === code && r.json && re.test(r.json.error), `${JSON.stringify(body)}: ${res(r)}`);
    }
    // Linked (a plain Connect).
    await post(FX, '/api/connect', { callsign: 'K1PER' });
    await waitFor(() => f.calling, 3000, 'CONNECT');
    let r = await ping(FX, 'K1PER');
    check(r.status === 409 && r.json && r.json.error === 'Ping: not while calling K1PER.', `calling: ${res(r)}`);
    answer(f, 'K1PER');
    await waitFor(() => FX.state.session === 'connected', 3000, 'connected');
    r = await ping(FX, 'W6ABC');
    check(r.status === 409 && r.json && r.json.error === 'Ping: not while connected to K1PER. Disconnect first.', `linked: ${res(r)}`);
    f.down();
    await waitFor(() => idle(FX), 5000, 'idle');
    // The queue calling.
    await fresh(f);
    const q = await api(FX, 'POST', '/api/sendfile', Buffer.from('queued for K1PER\n'), { 'Content-Type': 'application/octet-stream', 'X-Filename': 'q.txt', 'X-To': 'K1PER' });
    check(q.status === 200 && q.json && q.json.queued, `a file queued for K1PER: ${res(q)}`);
    await waitFor(() => f.calling, 15000, 'the queue\'s CONNECT');
    r = await ping(FX, 'W6ABC');
    check(r.status === 409 && r.json && r.json.error === 'Ping: the queue is calling K1PER.', `queue calling: ${res(r)}`);
    await post(FX, '/api/call/cancel');
    for (const d of FX.rows.values()) if (['queued', 'rqueued'].includes(d.status)) await post(FX, '/api/relay/cancel', { id: d.id }).catch(() => {});
    // Via on VardeFM 0.3.1 (no CONNECT ... VIA).
    await fresh(f);
    f.version = 'VardeFM 0.3.1';
    f.kick();
    await waitFor(() => online(FX) && FX.state.modem.caps && !FX.state.modem.caps.nativeVia, 20000, 'N0PNG back on VardeFM 0.3.1');
    const c0 = f.connects.length;
    r = await ping(FX, 'K1PER', ['W6ABC']);
    check(r.status === 409 && r.json && r.json.error === 'Not pinging K1PER via W6ABC: VardeFM 0.3.1 can\'t connect via other stations (needs VardeFM 0.3.2+).', `Via on 0.3.1: ${res(r)}`);
    f.version = null;
    f.kick();
    await waitFor(() => online(FX) && FX.state.modem.caps && FX.state.modem.caps.nativeVia, 20000, 'N0PNG back on VardeFM 0.3.2');
    check(f.connects.length === c0, `no CONNECT for a refused ping (${f.connects.length - c0})`);
    check(debugSince(FX, n0, /ping: refused/).length >= 4, `"ping: refused" debug lines: ${debugSince(FX, n0, /ping: refused/).length}`);
    check(FX.state.ping === null, `state.ping null (${JSON.stringify(FX.state.ping)})`);
  });

  await scenario('via-same', 'Connect and Ping: the target as a Via, or Via 1 = Via 2: 400 with a short text, nothing sent', async () => {
    const f = await fakeStation();
    await fresh(f);
    const n0 = f.connects.length;
    for (const [p, key] of [['/api/connect', 'callsign'], ['/api/ping', 'target']]) {
      for (const [body, want] of [
        [{ [key]: 'K1PER', via1: 'K1PER' }, 'The station you call can\'t also be a Via.'],
        [{ [key]: 'K1PER', via1: 'W6ABC', via2: 'k1per' }, 'The station you call can\'t also be a Via.'],
        [{ [key]: 'K1PER', via1: 'W6ABC', via2: 'W6ABC' }, 'Via 1 and Via 2 are the same station.'],
      ]) {
        const r = await post(FX, p, body);
        check(r.status === 400 && r.json && r.json.error === want, `${p} ${JSON.stringify(body)}: ${res(r)}`);
      }
    }
    await sleep(500);
    check(f.connects.length === n0 && idle(FX), `nothing sent (${f.connects.length - n0} CONNECT), ${FX.state.session}`);
    // Different SSIDs are different stations.
    const ok = await post(FX, '/api/connect', { callsign: 'K1PER', via1: 'K1PER-7' });
    check(ok.status === 200, `K1PER via K1PER-7: ${res(ok)}`);
    await post(FX, '/api/call/cancel');
  });

  await scenario('offline', 'the modem not connected: 409 "Ping: the modem is not connected."', async () => {
    startOrtoo(OFF);
    try {
      await waitFor(() => OFF.state, 15000, 'N0OFF up');
      const r = await ping(OFF, 'K1PER');
      check(r.status === 409 && r.json && r.json.error === 'Ping: the modem is not connected.', `offline: ${res(r)}`);
      check(OFF.state.ping === null, `state.ping null on a station just started (${JSON.stringify(OFF.state.ping)})`);
    } finally { await stopOrtoo(OFF); }
  });

  await scenario('direct', 'K1PER (Ortoo, not known yet): the whole ping; one result line, no "S/N with"; not in Recent; state.ping phases', async () => {
    const f = await fakeStation();
    await fresh(f);
    const recent0 = JSON.stringify((await api(FX, 'GET', '/api/settings')).json.recentPaths || []);
    const n0 = debugText(FX).length;
    const s0 = Date.now();
    const st0 = FX.states.length;
    const { r, at: c0 } = await pingNow(f, 'K1PER');
    check(r.status === 200 && r.json && r.json.ok, `POST /api/ping: ${res(r)}`);
    check(f.connects.length && f.connects[f.connects.length - 1].l === 'CONNECT N0PNG K1PER', `the modem got "${f.connects.length && f.connects[f.connects.length - 1].l}"`);
    check(logsSince(FX, s0, /^Pinging K1PER(…|\.\.\.)$/).length === 1, `"Pinging K1PER…": ${fmtLines(logsSince(FX, s0, /^Pinging/))}`);
    const p1 = FX.state.ping;
    check(p1 && p1.target === 'K1PER' && Array.isArray(p1.vias) && p1.vias.length === 0 && p1.phase === 'calling' && typeof p1.startedAt === 'number' && Math.abs(p1.startedAt - c0) < 2000,
      `state.ping while calling: ${JSON.stringify(p1)}`);
    answer(f, 'K1PER', '18.2');
    await waitFor(() => FX.state.ping && FX.state.ping.phase === 'measuring', 3000, 'measuring');
    const helloOnly = await waitFor(() => f.helloAt, 3000, 'our hello').then(() => !/\x01SNR/.test(dataText(f)));
    check(helloOnly, `our hello alone first (not known as an Ortoo): ${JSON.stringify(dataText(f))}`);
    const rep = await ortooReply(f, { db: '19.5' });
    await waitFor(() => discAfter(f, s0).length, 6000, 'DISCONNECT');
    const d = discAfter(f, s0)[0];
    check(f.snrAt && f.snrAt < d, `our report (${JSON.stringify((dataText(f).match(/\x01SNR [\d.]+/) || [''])[0])}) before the DISCONNECT (${f.snrAt ? `${d - f.snrAt} ms before` : 'none'})`);
    check(d - rep >= 1000 && d - rep <= 2300, `DISCONNECT ${d - rep} ms after their report (a quiet 1.5 s first)`);
    check(d - c0 < WAIT[0] - 300, `DISCONNECT ${d - c0} ms after CONNECT: before the reply wait (${WAIT[0]} ms), the report ends it`);
    const closing = FX.states.slice(st0).map((x) => x.closing).filter(Boolean)[0];
    check(closing && closing.by === 'ping', `closing by 'ping' (${JSON.stringify(closing)})`);
    await waitFor(() => idle(FX) && pingLines(FX, s0).length, 6000, 'idle and the result');
    await sleep(500);
    check(discAfter(f, s0).length === 1 && !aborts(f, s0).length, `one DISCONNECT (${discAfter(f, s0).length}), no ABORT (${aborts(f, s0).length})`);
    const lines = pingLines(FX, s0);
    check(lines.length === 2 && lines[1].text === 'Ping K1PER: I hear them 18.2 dB good, they hear me 19.5 dB good (direct)' && !lines[1].tone,
      `the lines: ${fmtLines(lines)}`);
    check(!logsSince(FX, s0, /^S\/N with/).length, `no "S/N with" line (${fmtLines(logsSince(FX, s0, /^S\/N with/))})`);
    check(logsSince(FX, s0, /^Connected to K1PER/).length === 1 && logsSince(FX, s0, /^Disconnecting from K1PER(…|\.\.\.)$/).length === 1
      && logsSince(FX, s0, /^Disconnected from K1PER$/).length === 1, `the link lines: ${fmtLines(logsSince(FX, s0, /onnect/))}`);
    const phases = FX.states.slice(st0).map((x) => (x.ping && x.ping !== 'missing' ? x.ping.phase : String(x.ping))).filter((v, i, a) => i === 0 || v !== a[i - 1]);
    check(JSON.stringify(phases) === JSON.stringify(['calling', 'measuring', 'closing', 'null']), `state.ping phases: ${phases.join(' -> ')}`);
    const recent1 = JSON.stringify((await api(FX, 'GET', '/api/settings')).json.recentPaths || []);
    check(recent1 === recent0, `Recent unchanged (${recent1})`);
    const h = (FX.heard || []).find((x) => x.callsign === 'K1PER');
    check(h && h.snr && h.snr.db === 18.2 && h.theyHearMe && h.theyHearMe.db === 19.5, `Heard K1PER: ${JSON.stringify(h && { snr: h.snr, theyHearMe: h.theyHearMe })}`);
    check(h && h.lastOn === 'Ping', `Heard K1PER: last heard on "${h && h.lastOn}" (p018 round 2)`);
    const dbg = debugSince(FX, n0, /ping: /).join('\n');
    for (const re of [/ping: calling K1PER;/, /ping: linked to K1PER after \d+ ms; waiting up to 3000 ms/, /ping: K1PER's S\/N report in \(19\.5 dB\)/,
      /ping: done with K1PER; disconnecting/, /ping: result \(done\): RX 18\.2 dB good/, /ping: K1PER over \(result given \(done\)\)/]) {
      check(re.test(dbg), `debug line ${re}`);
    }
  });

  await scenario('remembered', 'K1PER again (now known as an Ortoo): our hello and first report in one write', async () => {
    const f = await fakeStation();
    await makeKnown(f, 'K1PER'); // (run alone: not known yet)
    await fresh(f);
    const s0 = Date.now();
    await pingNow(f, 'K1PER');
    answer(f, 'K1PER', '17.0');
    await waitFor(() => f.helloAt, 3000, 'our hello');
    await sleep(100);
    check(/\x01ORTOO 1[\s\S]*\x01SNR 17\.0/.test(dataText(f)) && f.snrAt - f.helloAt < 100, `hello and report together: ${JSON.stringify(dataText(f))}`);
    await ortooReply(f, { db: '14.0' });
    await waitFor(() => idle(FX) && pingLines(FX, s0).length >= 2, 8000, 'the result');
    check(pingLines(FX, s0)[1] && pingLines(FX, s0)[1].text === 'Ping K1PER: I hear them 17.9 dB good, they hear me 14.0 dB fair (direct)', `result: ${fmtLines(pingLines(FX, s0))}`);
  });

  await scenario('no-report', 'no report by the reply wait (3 s): hang up; K2NON (not known) "not running Ortoo?", K1PER (known) "no report came"', async () => {
    const f = await fakeStation();
    for (const [peer, why] of [['K2NON', '(K2NON sent no S/N report: not running Ortoo?)'], ['K1PER', '(no report came)']]) {
      await fresh(f);
      const s0 = Date.now();
      await pingNow(f, peer);
      const up = answer(f, peer, '12.4');
      await waitFor(() => discAfter(f, s0).length, WAIT[0] + 4000, 'DISCONNECT');
      const d = discAfter(f, s0)[0] - up;
      check(d >= WAIT[0] - 300 && d <= WAIT[0] + 1500, `${peer}: DISCONNECT ${d} ms after CONNECTED (reply wait ${WAIT[0]} ms)`);
      await waitFor(() => idle(FX) && pingLines(FX, s0).length >= 2, 6000, 'the result');
      const want = `Ping ${peer}: I hear them 12.4 dB fair, they hear me: not known ${why} (direct)`;
      check(pingLines(FX, s0)[1] && pingLines(FX, s0)[1].text === want, `${peer}: ${fmtLines(pingLines(FX, s0))} (want "${want}")`);
    }
  });

  await scenario('no-sn', 'a modem with no SN lines (stock VardeFM): "I hear them: not known (this modem gives no S/N)"', async () => {
    const f = await fakeStation();
    await fresh(f);
    f.wrongUnprotoSn = true;
    try {
      await reconnect(f);
      f.reset(); f.wrongUnprotoSn = true;
      const s0 = Date.now();
      await pingNow(f, 'K2NON');
      f.connected(FX.call, 'K2NON'); // no SN line at all
      await waitFor(() => idle(FX) && pingLines(FX, s0).length >= 2, WAIT[0] + 8000, 'the result');
      const want = 'Ping K2NON: I hear them: not known (this modem gives no S/N), they hear me: not known (K2NON sent no S/N report: not running Ortoo?) (direct)';
      check(pingLines(FX, s0)[1] && pingLines(FX, s0)[1].text === want, `${fmtLines(pingLines(FX, s0))} (want "${want}")`);
    } finally {
      f.wrongUnprotoSn = false;
      await reconnect(f).catch(() => null);
    }
  });

  await scenario('via', 'via W6ABC / W6ABC, W6DEF: CONNECT ... VIA; the last hop\'s names; Heard "they hear me" not touched; reply wait 5 / 7 s', async () => {
    const f = await fakeStation();
    await fresh(f);
    let s0 = Date.now();
    const h0 = JSON.stringify(((FX.heard || []).find((x) => x.callsign === 'K1PER') || {}).theyHearMe || null);
    await pingNow(f, 'K1PER', ['W6ABC']);
    check(f.connects[f.connects.length - 1].l === 'CONNECT N0PNG K1PER VIA W6ABC', `the modem got "${f.connects[f.connects.length - 1].l}"`);
    check(FX.state.ping && JSON.stringify(FX.state.ping.vias) === '["W6ABC"]', `state.ping.vias ${JSON.stringify(FX.state.ping && FX.state.ping.vias)}`);
    answer(f, 'K1PER', '16.0');
    await ortooReply(f, { db: '12.0', sn: '15.1' });
    await waitFor(() => idle(FX) && pingLines(FX, s0).length >= 2, 10000, 'the result');
    check(pingLines(FX, s0)[1] && pingLines(FX, s0)[1].text === 'Ping K1PER via W6ABC: I hear W6ABC 16.0 dB good, K1PER hears W6ABC 12.0 dB fair (last hop only)', `1 Via: ${fmtLines(pingLines(FX, s0))}`);
    const h1 = JSON.stringify(((FX.heard || []).find((x) => x.callsign === 'K1PER') || {}).theyHearMe || null);
    check(h1 === h0, `Heard K1PER "they hear me" not touched (${h0} -> ${h1})`);
    // No report: the wait per Via.
    for (const [vias, wait, tail] of [[['W6ABC'], WAIT[1], 'last hop only'], [['W6ABC', 'W6DEF'], WAIT[2], 'last hops only; W6ABC to W6DEF not measured']]) {
      await fresh(f);
      s0 = Date.now();
      await pingNow(f, 'K2NON', vias);
      const up = answer(f, 'K2NON', '9.0');
      await waitFor(() => discAfter(f, s0).length, wait + 4000, 'DISCONNECT');
      const d = discAfter(f, s0)[0] - up;
      check(d >= wait - 300 && d <= wait + 1500, `${vias.length} Via(s): DISCONNECT ${d} ms after CONNECTED (reply wait ${wait} ms)`);
      await waitFor(() => idle(FX) && pingLines(FX, s0).length >= 2, 6000, 'the result');
      const last = vias[vias.length - 1];
      const want = `Ping K2NON via ${vias.join(', ')}: I hear W6ABC 9.0 dB fair, K2NON hears ${last}: not known (K2NON sent no S/N report: not running Ortoo?) (${tail})`;
      check(pingLines(FX, s0)[1] && pingLines(FX, s0)[1].text === want, `${fmtLines(pingLines(FX, s0))} (want "${want}")`);
    }
  });

  await scenario('fail', 'no answer, the channel busy, no answer via W6ABC: "Ping ..." texts (warn), not the Connect ones; state.ping null', async () => {
    const f = await fakeStation();
    for (const [vias, busy, want] of [
      [[], false, 'Ping K1PER: no answer (busy, out of range, or not listening)'],
      [[], true, 'Ping K1PER: channel busy, ping cancelled'],
      [['W6ABC'], false, 'Ping K1PER via W6ABC: no answer (W6ABC or K1PER not reachable, or its modem isn\'t running --digi)'],
    ]) {
      await fresh(f);
      if (busy) { f.busyOn(); await sleep(300); }
      const s0 = Date.now();
      await pingNow(f, 'K1PER', vias);
      await sleep(800);
      f.calling = false; f.say('DISCONNECTED'); // the modem gave up
      await waitFor(() => idle(FX) && pingLines(FX, s0).length >= 2, 6000, 'the result').catch(() => null);
      f.busyOff(); // after the result: a BUSY OFF while calling would make it "no answer"
      const l = pingLines(FX, s0)[1];
      check(l && l.text === want && l.tone === 'warn', `${fmtLines(pingLines(FX, s0))} (want "${want}", warn)`);
      check(!logsSince(FX, s0, /^(No answer from|Channel busy, call to)/).length, `no Connect failure line (${fmtLines(logsSince(FX, s0, /^(No answer|Channel busy)/))})`);
      check(FX.state.ping === null, `state.ping null (${JSON.stringify(FX.state.ping)})`);
    }
  });

  await scenario('stopped', 'Cancel call while calling: "Ping K1PER stopped"; Stop while measuring: "Ping K1PER stopped; I hear them ..."', async () => {
    const f = await fakeStation();
    await fresh(f);
    let s0 = Date.now();
    await pingNow(f, 'K1PER');
    const c = await post(FX, '/api/call/cancel');
    check(c.status === 200, `cancel: ${res(c)}`);
    await waitFor(() => idle(FX) && pingLines(FX, s0).length >= 2, 4000, 'the result').catch(() => null);
    check(aborts(f, s0).length === 1, `ABORT sent (${aborts(f, s0).length})`);
    check(pingLines(FX, s0)[1] && pingLines(FX, s0)[1].text === 'Ping K1PER stopped' && !logsSince(FX, s0, /^Call to K1PER cancelled/).length, `cancel: ${fmtLines(logsSince(FX, s0))}`);
    check(FX.state.ping === null, `state.ping null (${JSON.stringify(FX.state.ping)})`);
    await fresh(f);
    s0 = Date.now();
    await pingNow(f, 'K1PER');
    answer(f, 'K1PER', '18.2');
    await waitFor(() => f.helloAt, 3000, 'our hello');
    await sleep(300);
    const a = await post(FX, '/api/abort');
    check(a.status === 200, `Stop: ${res(a)}`);
    await waitFor(() => idle(FX) && pingLines(FX, s0).length >= 2, 15000, 'the result');
    check(pingLines(FX, s0)[1] && pingLines(FX, s0)[1].text === 'Ping K1PER stopped; I hear them 18.2 dB good, they hear me: not known (direct)', `Stop: ${fmtLines(pingLines(FX, s0))}`);
    check(!logsSince(FX, s0, /^S\/N with/).length, 'no "S/N with" line');
  });

  await scenario('force-stop', '(on-air 12-16 (a)) Disconnect or Stop while a ping is linked: Force at once (ABORT once clear, no DISCONNECT); the channel busy: ABORT at BUSY OFF; a plain link keeps its polite DISCONNECT', async () => {
    const f = await fakeStation();
    await fresh(f);
    let s0 = Date.now();
    let n0 = debugText(FX).length;
    await pingNow(f, 'K1PER');
    answer(f, 'K1PER', '18.2');
    await waitFor(() => f.helloAt, 3000, 'our hello');
    await sleep(300);
    let t = Date.now();
    const d = await post(FX, '/api/disconnect');
    check(d.status === 200 && d.json.mode === 'force', `Disconnect: ${res(d)}`);
    await waitFor(() => idle(FX) && pingLines(FX, s0).length >= 2, 4000, 'the result').catch(() => null);
    let ab = aborts(f, t);
    check(ab.length === 1 && ab[0].at - t < 1000 && discAfter(f, s0).length === 0, `ABORT ${ab.length ? `${ab[0].at - t} ms after` : 'none'}, DISCONNECT ${discAfter(f, s0).length}`);
    check(pingLines(FX, s0)[1] && pingLines(FX, s0)[1].text === 'Ping K1PER stopped; I hear them 18.2 dB good, they hear me: not known (direct)', `the result: ${fmtLines(pingLines(FX, s0))}`);
    for (const re of [/ping: Disconnect by the operator while measuring/, /ping: Disconnect on the ping's link: Force disconnect \(ABORT once clear\)/, /path force-disconnect/]) {
      check(debugSince(FX, n0, re).length === 1, `debug: ${re}`);
    }
    check(FX.states.some((x) => x.at >= t && x.closing && x.closing.mode === 'force'), 'state.closing force on the way');
    // The channel busy: ABORT only at BUSY OFF, still no DISCONNECT.
    await fresh(f);
    s0 = Date.now();
    await pingNow(f, 'K1PER');
    answer(f, 'K1PER', '18.2');
    await waitFor(() => f.helloAt, 3000, 'our hello');
    await sleep(300);
    f.busyOn();
    t = Date.now();
    await post(FX, '/api/disconnect');
    await sleep(800);
    check(!aborts(f, t).length && !discAfter(f, t).length && FX.state.session === 'disconnecting' && FX.state.closing && FX.state.closing.mode === 'force',
      `busy: ABORT ${aborts(f, t).length}, DISCONNECT ${discAfter(f, t).length}, ${FX.state.session} ${JSON.stringify(FX.state.closing)}`);
    const off = Date.now();
    f.busyOff();
    await waitFor(() => idle(FX), 4000, 'idle').catch(() => null);
    ab = aborts(f, t);
    check(ab.length === 1 && ab[0].at >= off && !discAfter(f, t).length, `at BUSY OFF: ABORT ${ab.length ? `${ab[0].at - off} ms after` : 'none'}`);
    // Stop (/api/abort) while linked: the same.
    await fresh(f);
    s0 = Date.now();
    n0 = debugText(FX).length;
    await pingNow(f, 'K1PER');
    answer(f, 'K1PER', '18.2');
    await waitFor(() => f.helloAt, 3000, 'our hello');
    await sleep(300);
    t = Date.now();
    await post(FX, '/api/abort');
    await waitFor(() => idle(FX), 4000, 'idle').catch(() => null);
    ab = aborts(f, t);
    check(ab.length === 1 && ab[0].at - t < 1000 && !discAfter(f, t).length, `Stop: ABORT ${ab.length ? `${ab[0].at - t} ms after` : 'none'}, DISCONNECT ${discAfter(f, t).length}`);
    check(debugSince(FX, n0, /ping: Stop on the ping's link: Force disconnect \(ABORT once clear\)/).length === 1, 'debug: Stop on the ping\'s link');
    // A plain Connect: Disconnect stays polite (DISCONNECT, no ABORT).
    await fresh(f);
    await post(FX, '/api/connect', { callsign: 'K1PER' });
    await waitFor(() => f.calling, 3000, 'CONNECT');
    answer(f, 'K1PER', '18.2');
    await waitFor(() => FX.state.session === 'connected', 3000, 'connected');
    await sleep(300);
    t = Date.now();
    const pd = await post(FX, '/api/disconnect');
    await waitFor(() => idle(FX), 6000, 'idle').catch(() => null);
    check(pd.json && pd.json.mode === 'disconnect' && discAfter(f, t).length === 1 && !aborts(f, t).length, `plain link: ${res(pd)}, DISCONNECT ${discAfter(f, t).length}, ABORT ${aborts(f, t).length}`);
  });

  await scenario('sendfile-refused', '(R1) Send File while a ping runs, calling or linked, queued or on the link: 409 "Not while pinging K1PER.", nothing queued or sent', async () => {
    const f = await fakeStation();
    await fresh(f);
    const s0 = Date.now();
    const rows0 = FX.rows.size;
    await pingNow(f, 'K1PER');
    const send = (hdr) => api(FX, 'POST', '/api/sendfile', Buffer.from('hello file'), { 'Content-Type': 'application/octet-stream', 'X-Filename': 'a.txt', ...hdr });
    let r = await send({ 'X-To': 'K9XYZ' });
    check(r.status === 409 && r.json && r.json.error === 'Not while pinging K1PER.', `calling, To K9XYZ: ${res(r)}`);
    r = await send({ 'X-To': 'K1PER' });
    check(r.status === 409 && r.json && r.json.error === 'Not while pinging K1PER.', `calling, To K1PER: ${res(r)}`);
    answer(f, 'K1PER', '18.2');
    await waitFor(() => f.helloAt, 3000, 'our hello');
    const d0 = f.data.length;
    r = await send({});
    check(r.status === 409 && r.json && r.json.error === 'Not while pinging K1PER.', `linked, on the link: ${res(r)}`);
    r = await send({ 'X-To': 'K1PER' });
    check(r.status === 409 && r.json && r.json.error === 'Not while pinging K1PER.', `linked, To K1PER: ${res(r)}`);
    await sleep(300);
    check(FX.rows.size === rows0 && !Buffer.concat(f.data.slice(d0)).toString('latin1').includes('a.txt'), `nothing queued (${FX.rows.size - rows0} rows) or sent`);
    await waitFor(() => idle(FX) && pingLines(FX, s0).length >= 2, 15000, 'the ping over').catch(() => null);
    r = await send({ 'X-To': 'K9XYZ' });
    check(r.status !== 409 || (r.json && r.json.error !== 'Not while pinging K1PER.'), `after the ping: not refused for it (${res(r)})`);
    // Leave nothing queued for the scenarios after this one.
    if (FX.state.session === 'connecting') await post(FX, '/api/call/cancel');
    for (const d of FX.rows.values()) if (['queued', 'rqueued', 'calling'].includes(d.status)) await post(FX, '/api/relay/cancel', { id: d.id }).catch(() => {});
  });

  await scenario('peer-ends', 'the peer hangs up first: "they hung up; ..." (warn); the modem connection lost: "link lost before any reading" / "link lost; ..."', async () => {
    const f = await fakeStation();
    await fresh(f);
    let s0 = Date.now();
    await pingNow(f, 'K1PER');
    answer(f, 'K1PER', '18.2');
    await waitFor(() => f.helloAt, 3000, 'our hello');
    await f.peerDisc({ dataFirst: false });
    await waitFor(() => idle(FX) && pingLines(FX, s0).length >= 2, 6000, 'the result');
    let l = pingLines(FX, s0)[1];
    check(l && l.text === 'Ping K1PER: they hung up; I hear them 18.2 dB good, they hear me: not known (direct)' && l.tone === 'warn', `peer's Disc: ${fmtLines(pingLines(FX, s0))}`);
    await fresh(f);
    s0 = Date.now();
    await pingNow(f, 'K1PER');
    f.connected(FX.call, 'K1PER'); // no reading yet
    await sleep(100);
    f.kick();
    await waitFor(() => pingLines(FX, s0).length >= 2, 6000, 'the result');
    l = pingLines(FX, s0)[1];
    check(l && l.text === 'Ping K1PER: link lost before any reading' && l.tone === 'warn', `lost, no reading: ${fmtLines(pingLines(FX, s0))}`);
    await waitFor(() => online(FX) && idle(FX), 20000, 'online again');
    await fresh(f);
    s0 = Date.now();
    await pingNow(f, 'K1PER');
    answer(f, 'K1PER', '7.5');
    await waitFor(() => f.helloAt, 3000, 'our hello');
    f.kick();
    await waitFor(() => pingLines(FX, s0).length >= 2, 6000, 'the result');
    l = pingLines(FX, s0)[1];
    check(l && l.text === 'Ping K1PER: link lost; I hear them 7.5 dB poor, they hear me: not known (direct)' && l.tone === 'warn', `lost after a reading: ${fmtLines(pingLines(FX, s0))}`);
    await waitFor(() => online(FX) && idle(FX), 20000, 'online again');
    check(FX.state.ping === null, `state.ping null (${JSON.stringify(FX.state.ping)})`);
  });

  await scenario('other-station', 'calling K1PER, K9XYZ\'s link comes up: "Ping K1PER cancelled: K9XYZ connected first", that link left up', async () => {
    const f = await fakeStation();
    await fresh(f);
    const s0 = Date.now();
    await pingNow(f, 'K1PER');
    f.connected(FX.call, 'K9XYZ');
    await waitFor(() => FX.state.session === 'connected', 3000, 'connected');
    await sleep(WAIT[0] + 1500);
    check(pingLines(FX, s0)[1] && pingLines(FX, s0)[1].text === 'Ping K1PER cancelled: K9XYZ connected first' && pingLines(FX, s0).length === 2, `${fmtLines(pingLines(FX, s0))}`);
    check(FX.state.session === 'connected' && FX.state.peer === 'K9XYZ' && !discAfter(f, s0).length, `K9XYZ's link up, no DISCONNECT (${FX.state.session} ${FX.state.peer}, ${discAfter(f, s0).length})`);
    check(FX.state.ping === null, `state.ping null (${JSON.stringify(FX.state.ping)})`);
    f.down();
    await waitFor(() => idle(FX), 5000, 'idle');
    check(!logsSince(FX, s0, /^Ping K1PER: /).length && logsSince(FX, s0, /^S\/N with K9XYZ/).length === 1, `K9XYZ's link ends with its own S/N line: ${fmtLines(logsSince(FX, s0, /^(S\/N|Ping)/))}`);
  });

  // Send File is refused during a ping (R1), so the file is queued first: its call cancelled at
  // once (next try later), then Retry during the ping makes it due.
  await scenario('queue-held', 'a file for K1PER queued before the ping, made due (Retry) during it: not called or sent on the ping link; its next try not moved', async () => {
    const f = await fakeStation();
    await fresh(f);
    const q = await api(FX, 'POST', '/api/sendfile', Buffer.from('held during the ping\n'), { 'Content-Type': 'application/octet-stream', 'X-Filename': 'held.txt', 'X-To': 'K1PER' });
    check(q.status === 200 && q.json && q.json.queued, `queued: ${res(q)}`);
    await waitFor(() => f.connects.length, 8000, 'the queue\'s CONNECT');
    await post(FX, '/api/call/cancel'); // no PTT ON yet: ABORT at once
    await waitFor(() => idle(FX), 3000, 'idle');
    await sleep(1500); // ABORT_SETTLE_MS
    const row = [...FX.rows.values()].find((e) => e.name === 'held.txt');
    const relayItem = async () => { const j = (await api(FX, 'GET', '/api/relay')).json; const l = j && (j.items || j); return l && l.find && l.find((i) => i.name === 'held.txt'); };
    const a0 = ((await relayItem()) || {}).attempts;
    const n0 = debugText(FX).length;
    const s0 = Date.now();
    await pingNow(f, 'K1PER');
    const rt = await post(FX, '/api/relay/retry', { id: row && row.id });
    check(rt.status === 200, `Retry during the ping: ${res(rt)}`);
    answer(f, 'K1PER', '18.0');
    await ortooReply(f, { db: '18.0' });
    // Not idle(): the queue may call K1PER as soon as the ping is over.
    await waitFor(() => pingLines(FX, s0).length >= 2 && FX.state.ping === null, 10000, 'the result');
    await sleep(300);
    check(!/held\.txt|#/.test(dataText(f).replace(/\x01[^\r]*/g, '')), `nothing but control messages on the ping link: ${JSON.stringify(dataText(f)).slice(0, 200)}`);
    // After the ping the queue may call at once (our own new file goes at once): only after the ping's DISCONNECT.
    const r2 = row && FX.rows.get(row.id);
    check(r2 && ['queued', 'calling'].includes(r2.status), `the row queued or called after the ping (${r2 && r2.status})`);
    const later = f.connects.filter((c) => c.at >= s0).slice(1);
    check(later.every((c) => c.at > discAfter(f, s0)[0]), `the queue's call only after the ping's DISCONNECT (${later.length} call(s))`);
    check(debugSince(FX, n0, /relay: .*held: a ping/).length >= 1, `"relay: ... held: a ping" debug line (${debugSince(FX, n0, /relay: .*held/).length})`);
    const item = await relayItem();
    check(item && a0 === 1 && item.attempts === a0 && !(item.nextAt > Date.now() + 60000), `the item: ${JSON.stringify(item && { status: item.status, attempts: item.attempts, nextAt: item.nextAt })}, attempts before the ping ${a0}`);
    if (FX.state.session === 'connecting') await post(FX, '/api/call/cancel');
    for (const d of FX.rows.values()) if (['queued', 'rqueued', 'calling'].includes(d.status)) await post(FX, '/api/relay/cancel', { id: d.id }).catch(() => {});
  });

  await scenario('rx-file', 'K1PER sends a file on our ping link after its report: taken, then the hang-up', async () => {
    const f = await fakeStation();
    await fresh(f);
    const s0 = Date.now();
    await pingNow(f, 'K1PER');
    answer(f, 'K1PER', '18.0');
    await ortooReply(f, { db: '18.0' });
    const name = 'from-k1per.txt';
    const payload = zlib.deflateRawSync(Buffer.concat([Buffer.from(`${name}#`, 'utf8'), Buffer.from('x'.repeat(3000))]));
    const frame = Buffer.concat([Buffer.from(`${payload.length}#`, 'latin1'), payload]);
    await sleep(300);
    f.sendData(frame.subarray(0, 40));
    await sleep(2500); // longer than HANGUP_QUIET_MS: only the file coming in holds the hang-up
    check(!discAfter(f, s0).length, `no DISCONNECT while the file comes in (${discAfter(f, s0).length})`);
    f.sendData(frame.subarray(40));
    await waitFor(() => fs.existsSync(path.join(FX.files, name)), 5000, 'the file saved').catch(() => null);
    check(fs.existsSync(path.join(FX.files, name)), 'the file is saved');
    await waitFor(() => idle(FX) && pingLines(FX, s0).length >= 2, 10000, 'the result');
    check(pingLines(FX, s0)[1] && /^Ping K1PER: I hear them /.test(pingLines(FX, s0)[1].text) && discAfter(f, s0).length === 1, `then the hang-up: ${fmtLines(pingLines(FX, s0))}`);
  });

  await scenario('report-held', 'our data stuck in the modem (BUFFER > 0) holds our report; the hang-up sends it anyway, then DISCONNECT', async () => {
    const f = await fakeStation();
    await fresh(f);
    f.holdBuffer = true; // no BUFFER 0: our hello stays "in the modem"
    const s0 = Date.now();
    await pingNow(f, 'K3NEW');
    answer(f, 'K3NEW', '15.0');
    await ortooReply(f, { db: '13.0', sn: '14.0' });
    await sleep(800);
    check(!f.snrAt, `no report of ours while BUFFER > 0 (${JSON.stringify(dataText(f))})`);
    await waitFor(() => discAfter(f, s0).length, 6000, 'DISCONNECT');
    const d = discAfter(f, s0)[0];
    check(f.snrAt && d - f.snrAt >= 150, `our report before the DISCONNECT, with its head start (${f.snrAt ? `${d - f.snrAt} ms` : 'none'})`);
    f.holdBuffer = false;
    await waitFor(() => idle(FX) && pingLines(FX, s0).length >= 2, 6000, 'the result');
    check(pingLines(FX, s0)[1] && pingLines(FX, s0)[1].text === 'Ping K3NEW: I hear them 15.0 dB fair, they hear me 13.0 dB fair (direct)', `${fmtLines(pingLines(FX, s0))}`);
  });

  await scenario('wrong-connect', 'the modem answers WRONG to the ping\'s CONNECT (direct, via): a ping line, state.ping null; a Connect after it is plain', async () => {
    const f = await fakeStation();
    for (const [vias, want, tone] of [
      [[], 'Ping K1PER: the modem rejected the call', 'warn'],
      [['W6ABC'], 'Ping K1PER via W6ABC: VardeFM rejected the call. Check the Via call signs (Via needs VardeFM 0.3.2+). Ping and Connect via other stations are off until the modem reconnects.', 'fail'],
    ]) {
      await fresh(f);
      f.wrongConnect = true;
      const s0 = Date.now();
      const r = await ping(FX, 'K1PER', vias);
      check(r.status === 200, `ping: ${res(r)}`);
      await waitFor(() => idle(FX) && pingLines(FX, s0).length >= 2, 3000, 'the line').catch(() => null);
      f.wrongConnect = false;
      const l = pingLines(FX, s0)[1];
      check(l && l.text === want && l.tone === tone, `${fmtLines(logsSince(FX, s0))} (want "${want}", ${tone})`);
      check(FX.state.ping === null && idle(FX), `state.ping ${JSON.stringify(FX.state.ping)}, ${FX.state.session}`);
    }
    await reconnect(f); // Via back on
    await fresh(f);
    const s1 = Date.now();
    await post(FX, '/api/connect', { callsign: 'K1PER' });
    await waitFor(() => f.calling, 3000, 'CONNECT');
    answer(f, 'K1PER', '15.0');
    await sleep(WAIT[0] + 1500); // a stuck ping would hang up by now
    check(FX.state.session === 'connected' && !discAfter(f, s1).length, `the plain link stays up (${FX.state.session}, DISCONNECT ${discAfter(f, s1).length})`);
    await post(FX, '/api/disconnect');
    await waitFor(() => idle(FX), 10000, 'idle');
    await sleep(300);
    check(logsSince(FX, s1, /^S\/N with K1PER/).length === 1 && !pingLines(FX, s1).length, `${fmtLines(logsSince(FX, s1, /^(S\/N|Ping)/))}`);
  });

  await scenario('disc-calling', 'Disconnect while the ping calls: as Cancel call (ABORT, "Ping K1PER stopped"); then the queue calls again', async () => {
    const f = await fakeStation();
    await fresh(f);
    const s0 = Date.now();
    await pingNow(f, 'K1PER');
    const r = await post(FX, '/api/disconnect');
    check(r.status === 200, `disconnect: ${res(r)}`);
    await waitFor(() => idle(FX) && pingLines(FX, s0).length >= 2, 3000, 'the line').catch(() => null);
    check(aborts(f, s0).length === 1 && !discAfter(f, s0).length, `ABORT ${aborts(f, s0).length}, DISCONNECT ${discAfter(f, s0).length}`);
    check(pingLines(FX, s0)[1] && pingLines(FX, s0)[1].text === 'Ping K1PER stopped' && !logsSince(FX, s0, /^Disconnected from/).length, `${fmtLines(logsSince(FX, s0))}`);
    check(FX.state.ping === null, `state.ping ${JSON.stringify(FX.state.ping)}`);
    // Nothing left over (a Connect path) to hold the queue: a file for K2NON is called.
    await sleep(2500);
    const n = f.connects.length;
    const q = await api(FX, 'POST', '/api/sendfile', Buffer.from('after the ping\n'), { 'Content-Type': 'application/octet-stream', 'X-Filename': 'after.txt', 'X-To': 'K2NON' });
    check(q.status === 200 && q.json && q.json.queued, `queued: ${res(q)}`);
    await waitFor(() => f.connects.length > n, 8000, 'the queue\'s CONNECT').catch(() => null);
    check(f.connects.length > n && /K2NON/.test(f.connects[f.connects.length - 1].l), `the queue called K2NON (${f.connects.length - n})`);
    if (FX.state.session === 'connecting') await post(FX, '/api/call/cancel');
    for (const d of FX.rows.values()) if (['queued', 'calling'].includes(d.status)) await post(FX, '/api/relay/cancel', { id: d.id }).catch(() => {});
  });

  await scenario('queue-next', 'a queued item with a later next try: the ping neither calls it nor moves its next try', async () => {
    const f = await fakeStation();
    await fresh(f);
    const q = await api(FX, 'POST', '/api/sendfile', Buffer.from('later\n'), { 'Content-Type': 'application/octet-stream', 'X-Filename': 'later.txt', 'X-To': 'K1PER' });
    check(q.status === 200 && q.json && q.json.queued, `queued: ${res(q)}`);
    await waitFor(() => f.calling, 8000, 'the queue\'s CONNECT');
    await sleep(500);
    f.calling = false; f.say('DISCONNECTED'); // no answer: a next try later
    const itemOf = async () => ((await api(FX, 'GET', '/api/relay')).json.items || []).find((i) => i.name === 'later.txt');
    const before = await waitFor(async () => { const i = await itemOf(); return i && i.status === 'queued' && i.nextAt > Date.now() + 30000 && i; }, 5000, 'a later next try');
    await fresh(f);
    const s0 = Date.now();
    await pingNow(f, 'K1PER');
    answer(f, 'K1PER', '18.0');
    await ortooReply(f, { db: '18.0' });
    await waitFor(() => idle(FX) && pingLines(FX, s0).length >= 2, 10000, 'the result');
    await sleep(1500);
    const after = await itemOf();
    check(after && after.nextAt === before.nextAt && after.attempts === before.attempts && after.status === 'queued',
      `next try ${before.nextAt} -> ${after && after.nextAt}, attempts ${before.attempts} -> ${after && after.attempts}, ${after && after.status}`);
    check(f.connects.filter((c) => c.at >= s0).length === 1, `only the ping's CONNECT (${f.connects.filter((c) => c.at >= s0).length})`);
    for (const d of FX.rows.values()) if (['queued', 'calling'].includes(d.status)) await post(FX, '/api/relay/cancel', { id: d.id }).catch(() => {});
  });

  await scenario('more-ends', 'Ping in an ABORT\'s drain; the modem lost while calling; Force and the modem lost while our DISCONNECT goes: done', async () => {
    const f = await fakeStation();
    await fresh(f);
    // An ABORT's drain: idle, no peer, the link still closing.
    await pingNow(f, 'K1PER');
    await post(FX, '/api/call/cancel');
    const r = await ping(FX, 'K1PER');
    check(r.status === 409 && r.json && r.json.error === 'Ping: not while the last link is closing.', `ping in the drain: ${res(r)}`);
    // The modem connection lost while calling.
    await fresh(f);
    let s0 = Date.now();
    await pingNow(f, 'K1PER');
    f.kick();
    await waitFor(() => pingLines(FX, s0).length >= 2, 5000, 'the line').catch(() => null);
    let l = pingLines(FX, s0)[1];
    check(l && l.text === 'Ping K1PER: the modem connection was lost' && l.tone === 'warn', `lost while calling: ${fmtLines(pingLines(FX, s0))}`);
    check(FX.state.ping === null, `state.ping ${JSON.stringify(FX.state.ping)}`);
    await waitFor(() => online(FX) && idle(FX), 20000, 'online again');
    // Our DISCONNECT unanswered (closing), then Force: the result as done.
    for (const how of ['force', 'kick']) {
      await fresh(f);
      f.answerDisconnect = false;
      s0 = Date.now();
      await pingNow(f, 'K1PER');
      answer(f, 'K1PER', '18.2');
      await ortooReply(f, { db: '19.5' });
      await waitFor(() => discAfter(f, s0).length && FX.state.ping && FX.state.ping.phase === 'closing', 6000, 'our DISCONNECT');
      await sleep(300);
      if (how === 'force') {
        await post(FX, '/api/disconnect', { force: true });
        await waitFor(() => aborts(f, s0).length, 6000, 'ABORT').catch(() => null);
        f.linked = false; f.say('DISCONNECTED');
      } else f.kick();
      await waitFor(() => pingLines(FX, s0).length >= 2, 8000, 'the result').catch(() => null);
      l = pingLines(FX, s0)[1];
      check(l && l.text === 'Ping K1PER: I hear them 18.2 dB good, they hear me 19.5 dB good (direct)' && !l.tone, `${how} while closing: ${fmtLines(pingLines(FX, s0))}`);
      if (how === 'kick') await waitFor(() => online(FX) && idle(FX), 20000, 'online again');
    }
  });

  await scenario('connect-same', 'a plain Connect: its "S/N with K1PER" line and Recent as before', async () => {
    const f = await fakeStation();
    await fresh(f);
    const s0 = Date.now();
    await post(FX, '/api/connect', { callsign: 'K1PER' });
    await waitFor(() => f.calling, 3000, 'CONNECT');
    answer(f, 'K1PER', '15.0');
    await ortooReply(f, { db: '11.0' });
    await sleep(800);
    await post(FX, '/api/disconnect');
    await waitFor(() => idle(FX), 10000, 'idle');
    await sleep(300);
    check(logsSince(FX, s0, /^S\/N with K1PER: /).length === 1 && !pingLines(FX, s0).length, `${fmtLines(logsSince(FX, s0, /^(S\/N|Ping)/))}`);
    const recent = (await api(FX, 'GET', '/api/settings')).json.recentPaths || [];
    check(recent[0] && recent[0].target === 'K1PER', `Recent first: ${JSON.stringify(recent[0])}`);
    const hc = ((await api(FX, 'GET', '/api/heard')).json || []).find((x) => x.callsign === 'K1PER');
    check(hc && hc.lastOn === 'Connection', `Heard K1PER: last heard on "${hc && hc.lastOn}" (p018 round 2)`);
  });

  // ---- mock-net: real Ortoo stations ----
  if (['mock-direct', 'mock-via', 'mock-leveltest'].some(want)) {
    const mock = startMockNet({
      control: 0, rate: 4000, airScale: 0.25,
      stations: { N3LO: A.port, 'N3LO-7': 7720, W6ABC: B.port, K6DEF: D.port },
      versions: { N3LO: 'VardeFM 0.3.2-ortoo.1', 'N3LO-7': 'VardeFM 0.3.2-ortoo.1', W6ABC: 'VardeFM 0.3.2-ortoo.1', K6DEF: 'VardeFM 0.3.2-ortoo.1' },
      hear: [['N3LO', 'W6ABC'], ['N3LO', 'N3LO-7'], ['N3LO-7', 'K6DEF']],
      digi: ['N3LO-7'],
      snr: { 'N3LO|W6ABC': 21.3, 'N3LO|N3LO-7': 18.2, 'N3LO-7|K6DEF': 12.0 },
    }, { quiet: true });
    try {
      for (const st of [A, B, D]) startOrtoo(st);
      await waitFor(() => [A, B, D].every((s) => s.state && s.state.vara === 'online' && s.state.kiss === 'online'), 30000, 'mock-net stations online');
      await sleep(1000);
      const near = (v, top) => v <= top + 0.05 && v >= top - 3.5;
      await scenario('mock-direct', 'N3LO pings W6ABC (both Ortoo): both numbers, worded by the one rule; W6ABC: a plain link, its S/N line with TX known', async () => {
        const s0 = Date.now();
        const r = await ping(A, 'W6ABC');
        check(r.status === 200, `ping: ${res(r)}`);
        await waitFor(() => idle(A) && idle(B) && pingLines(A, s0).length >= 2, 40000, 'the result');
        await sleep(500);
        const l = pingLines(A, s0)[1];
        const m = l && /^Ping W6ABC: I hear them (-?[\d.]+) dB (good|fair|poor), they hear me (-?[\d.]+) dB (good|fair|poor) \(direct\)$/.exec(l.text);
        check(m && worded(m[1], m[2]) && worded(m[3], m[4]) && near(Number(m[1]), 21.3) && near(Number(m[3]), 21.3), `N3LO: ${fmtLines(pingLines(A, s0))}`);
        check(!logsSince(A, s0, /^S\/N with/).length, 'N3LO: no "S/N with" line');
        check(logsSince(B, s0, /^Incoming connection from N3LO\. Link established$/).length === 1 && !pingLines(B, s0).length, `W6ABC: ${fmtLines(logsSince(B, s0, /onnect|Ping/))}`);
        const sn = logsSince(B, s0, /^S\/N with N3LO: /);
        check(sn.length === 1 && /TX \(they heard me\) min [\d.]+/.test(sn[0].text), `W6ABC's S/N line, TX known: ${fmtLines(sn)}`);
      });
      await scenario('mock-via', 'N3LO pings K6DEF via N3LO-7: the last hop\'s names and numbers', async () => {
        const s0 = Date.now();
        const r = await ping(A, 'K6DEF', ['N3LO-7']);
        check(r.status === 200, `ping: ${res(r)}`);
        await waitFor(() => idle(A) && idle(D) && pingLines(A, s0).length >= 2, 60000, 'the result');
        const l = pingLines(A, s0)[1];
        const m = l && /^Ping K6DEF via N3LO-7: I hear N3LO-7 (-?[\d.]+) dB (good|fair|poor), K6DEF hears N3LO-7 (-?[\d.]+) dB (good|fair|poor) \(last hop only\)$/.exec(l.text);
        check(m && worded(m[1], m[2]) && worded(m[3], m[4]) && near(Number(m[1]), 18.2) && near(Number(m[3]), 12.0), `N3LO: ${fmtLines(pingLines(A, s0))}`);
      });
      await scenario('mock-leveltest', 'N3LO\'s level test running: 409 "Ping: not during the level test.", no CONNECT', async () => {
        const lt = await post(A, '/api/leveltest', { id: 'tab-ping', action: 'start', seconds: 15 });
        check(lt.status === 200, `level test: ${res(lt)}`);
        await waitFor(() => A.state.levelTest, 3000, 'state.levelTest');
        const s0 = Date.now();
        const r = await ping(A, 'W6ABC');
        check(r.status === 409 && r.json && r.json.error === 'Ping: not during the level test.', `ping: ${res(r)}`);
        await sleep(500);
        check(idle(A) && !logsSince(A, s0, /^Pinging/).length && A.state.ping === null, `nothing started (${A.state.session}, ${JSON.stringify(A.state.ping)})`);
        await post(A, '/api/leveltest', { id: 'tab-ping', action: 'stop' });
      });
    } finally {
      await Promise.all([A, B, D].map(stopOrtoo));
      mock.stop();
    }
  }
}

async function main() {
  let fatal = null;
  try { await run(); } catch (err) { fatal = err; }
  finished = true;
  if (fv) clearInterval(fv.dataWatch);
  await Promise.all([FX, OFF, A, B, D].map(stopOrtoo));
  if (fv) fv.stop();
  console.log('');
  for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name.padEnd(16)} ${r.title}  (${r.secs} s)`);
  if (fatal) console.log(`ERROR ${fatal.stack}`);
  const passed = results.filter((r) => r.ok).length;
  console.log(`\n${passed} passed, ${results.length - passed} failed (of ${results.length})${!fatal && passed === results.length ? ' - ALL PASS' : ''}`);
  console.log(`logs: ${workdir}`);
  process.exit(!fatal && passed === results.length ? 0 : 1);
}
main();
