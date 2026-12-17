// cancel-test.js - the pending cancel (C:\temp\ping-stop-report.txt section 3, option B, DECIDED):
// once a PTT ON has been seen since our CONNECT, Cancel call (or Disconnect while calling) does not
// ABORT at once: state.cancelPending; nothing on the data port, no retries by the queue;
// CONNECTED from the called station -> ABORT at once ("Call to X cancelled (it answered; link
// closed)", no hello, no "Connected to", not in Recent); the call fails -> "Call to X cancelled";
// the answer window from our PTT OFF passes -> ABORT. The window: min(3.5 s + 4.5 s per digi,
// VardeFM's own connect retry wait (vardefm-link connect_wait_s: 1.2 s + per digi 2 bursts + 0.9 s)
// less 0.1 s + 0.2 s per digi); a busy channel at its end: ABORT at BUSY OFF (+100 ms for a
// CONNECTED). A retry's PTT ON: the window once more from its PTT OFF; a second retry: ABORT.
// A second press: ABORT at once.
//
//   node tools/cancel-test.js [workdir] [--only name,name]
//
// Scripted fake VardeFM N0CAN (7980/7981, dead KISS 7989, HTTP 3446): our ConnectReq bursts are
// played as PTT ON / OFF, 1000 ms each, so the windows are 1.1 s direct, 3.8 s via 1, 6.5 s via 2.
//
//   no-ptt          no PTT ON yet: ABORT at once (mode 'idle'), "Call to K1PER cancelled", no pending
//   answered-direct pressed during our burst: mode 'cancelling', state.cancelPending { target,
//                   vias, since, until, extended }; the channel busy at the window's end (1.1 s):
//                   held; BUSY OFF + CONNECTED: ABORT at once, nothing on the data port, no
//                   "Connected to", "Call to K1ANS cancelled (it answered; link closed)", not in
//                   Recent, state.cancelPending null; debug lines
//   answered-via    via W6ABC: CONNECTED 3.0 s after our PTT OFF (inside 3.8 s): ABORT then, not
//                   before; via W6ABC, W6DEF: no ABORT at 4.5 s (past 1 Via's window), CONNECTED
//                   at 5.5 s (inside 6.5 s): ABORT then
//   call-fails      the modem gives up (DISCONNECTED) in the window: "Call to K1PER cancelled", no
//                   "No answer" line, no ABORT
//   window-passes   direct: ABORT 1.1 s after our PTT OFF, "Call to K1PER cancelled"; via W6ABC:
//                   3.8 s; pressed after the window: ABORT at once
//   retry-extend    a retry's PTT ON in the window: no ABORT until 1.1 s after ITS PTT OFF; a second
//                   retry's PTT ON: ABORT at once
//   second-press    Cancel call again while pending: ABORT at once; Disconnect while pending: the same
//   queue           the queue's call cancelled by Disconnect, the channel held busy 4 s past the
//                   window: no new CONNECT meanwhile, session 'connecting'; BUSY OFF: ABORT, the
//                   queue's "call cancelled (Disconnect); next try at" line; Cancel call, then
//                   Disconnect (the second press): the line names Disconnect
//   other-station   pending for K1PER, K9XYZ's CONNECTED: handled as today (the link with K9XYZ up,
//                   no ABORT), state.cancelPending null
//   busy-ends       BUSY OFF with no CONNECTED: ABORT 100 ms later; a busy channel: ABORT at the busy
//                   limit (ORTOO_CANCEL_BUSY_MAX_MS 3 s here), counted once from the hold's start;
//                   pressed after the window while busy: held, then CONNECTED -> ABORT
//   ends-otherwise  DISCONNECTED near the window's end: one "Call to K1PER cancelled", no ABORT,
//                   no "No answer"; /api/abort: ABORT and the line; the modem connection lost:
//                   pending over; after the answered ABORT the next CONNECT is held (abortWait)
//   ping            a ping pending: CONNECTED -> ABORT, "Ping K1PER stopped", no hello, state.ping
//                   null; the window passes -> "Ping K1PER stopped"
//
// Prints PASS/FAIL per scenario; exits 0 only if all pass.

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');
const { fakeVarde } = require('./fake-modems');

const REPO = path.join(__dirname, '..');
const SERVER_JS = path.join(REPO, 'server.js');
const FX = { call: 'N0CAN', port: 7980, http: 3446, kissPort: 7989, env: { ORTOO_PING_REPLY_WAIT_MS: '3000', ORTOO_CANCEL_BUSY_MAX_MS: '3000' } };

const args = process.argv.slice(2);
const onlyArg = args.indexOf('--only');
const only = onlyArg !== -1 ? args[onlyArg + 1].split(',') : null;
const want = (n) => !only || only.includes(n);
const workdir = args.find((a, i) => !a.startsWith('--') && args[i - 1] !== '--only')
  || fs.mkdtempSync(path.join(os.tmpdir(), 'ortoo-cancel-test-'));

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
  st.states.push({ at: Date.now(), session: d.session, ping: d.ping === undefined ? 'missing' : d.ping, closing: d.closing, cancelPending: d.cancelPending });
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
const logsSince = (st, since, re = /./) => st.logs.filter((l) => l.at >= since && re.test(l.text));
const fmtLines = (ls) => ls.map((l) => `"${l.text}"${l.tone ? ` (${l.tone})` : ''}`).join(' | ') || 'none';
const idle = (st) => st.state && st.state.session === 'idle';
const online = (st) => !!st.state && st.state.vara === 'online' && !!st.state.modem;
const res = (r) => `${r.status} ${r.txt}`;
const debugText = (st) => { try { return fs.readFileSync(path.join(st.dir, 'ortoo-debug.log'), 'latin1'); } catch { return ''; } };
const debugSince = (st, n0, re) => debugText(st).slice(n0).split(/\r?\n/).filter((l) => re.test(l));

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
    await waitFor(() => online(FX) && FX.state.modem.name === 'VardeFM', 20000, 'N0CAN online on VardeFM');
    await sleep(1500);
  }
  return fv;
}
async function fresh(f) {
  if (!idle(FX)) { await post(FX, '/api/abort'); await waitFor(() => idle(FX), 15000, 'idle').catch(() => null); }
  await waitFor(() => idle(FX) && online(FX), 20000, 'idle and online');
  await sleep(2500); // an ABORT's settle time
  f.reset();
}
const BURST = 1000;
const aborts = (f, since) => f.lines.filter((x) => x.at >= since && /^ABORT\b/.test(x.l));
const discs = (f, since) => f.lines.filter((x) => x.at >= since && /^DISCONNECT\b/.test(x.l));
// Call (Connect, or the given request), wait for its CONNECT; our ConnectReq: PTT ON at once, OFF after BURST.
async function callNow(f, body = { callsign: 'K1PER' }, p = '/api/connect') {
  const n = f.connects.length;
  const r = await post(FX, p, body);
  if (r.status !== 200) throw new Error(`${p}: ${res(r)}`);
  await waitFor(() => f.connects.length > n, 3000, 'CONNECT');
  return burst(f);
}
// One burst of ours: { on, off } (off: a promise of PTT OFF's time).
function burst(f, ms = BURST) {
  f.pttOn();
  const on = Date.now();
  const off = new Promise((r) => setTimeout(() => { f.pttOff(); r(Date.now()); }, ms));
  return { on, off };
}
const cancel = () => post(FX, '/api/call/cancel');
const stateHas = (st, since, fn) => st.states.some((x) => x.at >= since && fn(x));
const dataBytes = (f) => Buffer.concat(f.data).length;

async function run() {
  await scenario('no-ptt', 'no PTT ON seen yet: ABORT at once, as before', async () => {
    const f = await fakeStation();
    await fresh(f);
    const n = f.connects.length;
    await post(FX, '/api/connect', { callsign: 'K1PER' });
    await waitFor(() => f.connects.length > n, 3000, 'CONNECT');
    const t = Date.now();
    const r = await cancel();
    check(r.status === 200 && r.json && r.json.mode === 'idle', `cancel: ${res(r)}`);
    await waitFor(() => aborts(f, t).length && idle(FX), 2000, 'ABORT').catch(() => null);
    const ab = aborts(f, t);
    check(ab.length === 1 && ab[0].at - t < 300, `ABORT ${ab.length ? `${ab[0].at - t} ms after` : 'none'}`);
    await sleep(300);
    check(logsSince(FX, t, /^Call to K1PER cancelled$/).length === 1, `log: ${fmtLines(logsSince(FX, t))}`);
    check(!stateHas(FX, t, (x) => x.cancelPending), 'never pending');
  });

  await scenario('answered-direct', 'pressed during our burst: pending; busy at the window\'s end: held; CONNECTED: ABORT at once, no hello, not in Recent', async () => {
    const f = await fakeStation();
    await fresh(f);
    const n0 = debugText(FX).length;
    const b = await callNow(f, { callsign: 'K1ANS' });
    await sleep(400);
    const t = Date.now();
    const r = await cancel();
    check(r.status === 200 && r.json && r.json.mode === 'cancelling', `cancel during our burst: ${res(r)}`);
    await sleep(100);
    const cp = FX.state.cancelPending;
    check(cp && cp.target === 'K1ANS' && Array.isArray(cp.vias) && cp.vias.length === 0 && typeof cp.since === 'number' && cp.until === null && cp.extended === false,
      `state.cancelPending while our burst is on: ${JSON.stringify(cp)}`);
    check(FX.state.session === 'connecting', `session ${FX.state.session}`);
    const off = await b.off;
    await sleep(300);
    const cp2 = FX.state.cancelPending;
    check(cp2 && cp2.until && Math.abs(cp2.until - (off + 1100)) < 150, `until: our PTT OFF + 1100 ms (${cp2 && cp2.until ? cp2.until - off : 'none'})`);
    f.busyOn(); // the answer on its way
    await sleep(1200); // past the window
    check(!aborts(f, t).length && FX.state.session === 'connecting', `held while busy: ABORT ${aborts(f, t).length}, ${FX.state.session}`);
    const d0 = dataBytes(f);
    f.busyOff();
    const ca = Date.now();
    f.connected(FX.call, 'K1ANS');
    setTimeout(() => f.say('SN 18.0'), 5);
    await waitFor(() => aborts(f, t).length && idle(FX), 2000, 'ABORT').catch(() => null);
    const ab = aborts(f, t);
    check(ab.length === 1 && ab[0].at - ca < 150, `ABORT ${ab.length ? `${ab[0].at - ca} ms after CONNECTED` : 'none'}`);
    await sleep(600);
    check(dataBytes(f) === d0 && !discs(f, t).length, `nothing on the data port (${dataBytes(f) - d0} bytes), DISCONNECT ${discs(f, t).length}`);
    const ls = logsSince(FX, t);
    check(ls.some((l) => l.text === 'Call to K1ANS cancelled (it answered; link closed)') && !ls.some((l) => /^Connected to|^Call to K1ANS cancelled$|^Disconnected/.test(l.text)), `log: ${fmtLines(ls)}`);
    const st = await api(FX, 'GET', '/api/settings');
    check(!((st.json.recentPaths || []).some((p) => p.target === 'K1ANS')), 'not in Recent');
    check(FX.state.cancelPending === null && idle(FX), `after: ${JSON.stringify(FX.state.cancelPending)}, ${FX.state.session}`);
    for (const re of [/cancel: pending \(our call on the air since its PTT ON\): ABORT at once if K1ANS answers, else when the answer window ends/,
      /cancel: the answer window: 1100 ms from our PTT OFF \(direct; VardeFM retries after 1200 ms\)/,
      /cancel: channel busy at the window's end: ABORT at BUSY OFF unless CONNECTED/,
      /cancel: K1ANS answered: ABORT at once \(its Disc goes in our answer slot\)/]) {
      check(debugSince(FX, n0, re).length === 1, `debug: ${re}`);
    }
  });

  await scenario('answered-via', 'via 1 and 2 digis: CONNECTED late but inside the window: ABORT then, not before', async () => {
    const f = await fakeStation();
    for (const [vias, at, notBefore] of [[['W6ABC'], 3000, 2500], [['W6ABC', 'W6DEF'], 5500, 4500]]) {
      await fresh(f);
      const b = await callNow(f, { callsign: 'K1PER', via1: vias[0], via2: vias[1] });
      const off = await b.off;
      const t = Date.now();
      const r = await cancel();
      check(r.json && r.json.mode === 'cancelling', `via ${vias}: ${res(r)}`);
      // The digipeater repeats our ConnectReq.
      await sleep(400); f.busyOn(); await sleep(BURST); f.busyOff();
      await sleep(Math.max(0, off + notBefore - Date.now()));
      check(!aborts(f, t).length && FX.state.cancelPending, `via ${vias}: no ABORT ${notBefore} ms after our PTT OFF`);
      await sleep(Math.max(0, off + at - Date.now()));
      const ca = Date.now();
      f.connected(FX.call, 'K1PER');
      await waitFor(() => aborts(f, t).length, 2000, 'ABORT').catch(() => null);
      const ab = aborts(f, t);
      check(ab.length === 1 && ab[0].at >= ca && ab[0].at - ca < 150, `via ${vias}: ABORT ${ab.length ? `${ab[0].at - ca} ms after CONNECTED (${at} ms after our PTT OFF)` : 'none'}`);
      await sleep(300);
      check(logsSince(FX, t, /^Call to K1PER cancelled \(it answered; link closed\)$/).length === 1, `via ${vias}: ${fmtLines(logsSince(FX, t))}`);
    }
  });

  await scenario('call-fails', 'the modem gives up in the window: "Call to K1PER cancelled", no "No answer", no ABORT', async () => {
    const f = await fakeStation();
    await fresh(f);
    const b = await callNow(f, { callsign: 'K1PER', via1: 'W6ABC' });
    await b.off;
    const t = Date.now();
    await cancel();
    await sleep(500);
    f.calling = false; f.say('DISCONNECTED');
    await waitFor(() => idle(FX), 2000, 'idle').catch(() => null);
    await sleep(600);
    const ls = logsSince(FX, t);
    check(ls.some((l) => l.text === 'Call to K1PER cancelled') && !ls.some((l) => /^No answer|^Channel busy/.test(l.text)), `log: ${fmtLines(ls)}`);
    check(!aborts(f, t).length && FX.state.cancelPending === null, `ABORT ${aborts(f, t).length}, pending ${JSON.stringify(FX.state.cancelPending)}`);
  });

  await scenario('window-passes', 'no answer: ABORT at the window\'s end (direct 1.1 s, via 3.8 s); pressed after it: at once', async () => {
    const f = await fakeStation();
    for (const [vias, w] of [[[], 1100], [['W6ABC'], 3800]]) {
      await fresh(f);
      const n0 = debugText(FX).length;
      const b = await callNow(f, { callsign: 'K1PER', via1: vias[0] });
      const off = await b.off;
      const t = Date.now();
      await cancel();
      await waitFor(() => aborts(f, t).length, w + 3000, 'ABORT').catch(() => null);
      const ab = aborts(f, t);
      check(ab.length === 1 && ab[0].at - off >= w - 150 && ab[0].at - off <= w + 500, `${vias.length} Via(s): ABORT ${ab.length ? `${ab[0].at - off} ms after our PTT OFF` : 'none'} (window ${w})`);
      await sleep(400);
      check(logsSince(FX, t, /^Call to K1PER cancelled$/).length === 1 && idle(FX), `log: ${fmtLines(logsSince(FX, t))}`);
      // The window counts our burst as timed (PTT ON to OFF: a few ms over BURST): within 50 ms.
      const over = debugSince(FX, n0, /cancel: the answer window is over \((\d+) ms after our PTT OFF\): ABORT/);
      const ms = over.length ? Number(/\((\d+) ms/.exec(over[0])[1]) : -1;
      check(over.length === 1 && ms >= w && ms <= w + 50, `debug: the window is over (${ms} ms, ${w} wanted)`);
    }
    await fresh(f);
    const b = await callNow(f);
    await b.off;
    await sleep(1500);
    const t = Date.now();
    const r = await cancel();
    await waitFor(() => aborts(f, t).length, 1000, 'ABORT').catch(() => null);
    check(r.json && r.json.mode === 'idle' && aborts(f, t).length === 1 && aborts(f, t)[0].at - t < 300, `pressed after the window: ${res(r)}, ABORT ${aborts(f, t).length}`);
  });

  await scenario('retry-extend', 'a retry\'s PTT ON: the window once more from its PTT OFF; a second retry: ABORT at once', async () => {
    const f = await fakeStation();
    await fresh(f);
    const n0 = debugText(FX).length;
    let b = await callNow(f);
    await b.off;
    const t = Date.now();
    await cancel();
    await sleep(500);
    b = burst(f); // VardeFM's retry
    await sleep(100);
    check(FX.state.cancelPending && FX.state.cancelPending.extended === true, `extended: ${JSON.stringify(FX.state.cancelPending)}`);
    const off = await b.off;
    await sleep(800);
    check(!aborts(f, t).length, 'no ABORT 800 ms after the retry\'s PTT OFF');
    await waitFor(() => aborts(f, t).length, 3000, 'ABORT').catch(() => null);
    const ab = aborts(f, t);
    check(ab.length === 1 && ab[0].at - off >= 950 && ab[0].at - off <= 1600, `ABORT ${ab.length ? `${ab[0].at - off} ms after the retry's PTT OFF` : 'none'}`);
    check(debugSince(FX, n0, /cancel: a retry keyed \(PTT ON\): the window once more from its PTT OFF/).length === 1, 'debug: a retry');
    // A second retry: ABORT at once.
    await fresh(f);
    b = await callNow(f);
    await b.off;
    const t2 = Date.now();
    await cancel();
    await sleep(300);
    b = burst(f);
    await b.off;
    await sleep(300);
    const r2 = Date.now();
    b = burst(f);
    await waitFor(() => aborts(f, t2).length, 1000, 'ABORT').catch(() => null);
    const ab2 = aborts(f, t2);
    check(ab2.length === 1 && ab2[0].at - r2 < 200, `second retry: ABORT ${ab2.length ? `${ab2[0].at - r2} ms after its PTT ON` : 'none'}`);
    await b.off;
  });

  await scenario('second-press', 'pressed again while pending (Cancel call, or Disconnect): ABORT at once', async () => {
    const f = await fakeStation();
    for (const how of ['cancel', 'disconnect']) {
      await fresh(f);
      const b = await callNow(f, { callsign: 'K1PER', via1: 'W6ABC' });
      await b.off;
      const t = Date.now();
      const r1 = await (how === 'cancel' ? cancel() : post(FX, '/api/disconnect'));
      check(r1.json && r1.json.mode === 'cancelling', `${how}: ${res(r1)}`);
      await sleep(500);
      const t2 = Date.now();
      const r2 = await (how === 'cancel' ? cancel() : post(FX, '/api/disconnect'));
      await waitFor(() => aborts(f, t).length, 1000, 'ABORT').catch(() => null);
      const ab = aborts(f, t);
      check(r2.json && r2.json.mode === 'idle' && ab.length === 1 && ab[0].at - t2 < 300, `${how} again: ${res(r2)}, ABORT ${ab.length ? `${ab[0].at - t2} ms after` : 'none'}`);
      await sleep(300);
      check(logsSince(FX, t, /^Call to K1PER cancelled$/).length === 1 && idle(FX) && FX.state.cancelPending === null, `${how}: ${fmtLines(logsSince(FX, t))}`);
    }
  });

  await scenario('queue', 'the queue\'s call cancelled: no new CONNECT while pending; then its "call cancelled" line, naming the second press', async () => {
    const f = await fakeStation();
    await fresh(f);
    const name = 'pending-q.txt';
    const q = await api(FX, 'POST', '/api/sendfile', Buffer.from('queued file'), { 'Content-Type': 'application/octet-stream', 'X-Filename': name, 'X-To': 'K1PER' });
    check(q.status === 200, `queued: ${res(q)}`);
    await waitFor(() => f.connects.length, 8000, 'the queue\'s CONNECT');
    const b = burst(f);
    const off = await b.off;
    const t = Date.now();
    const n = f.connects.length;
    const r = await post(FX, '/api/disconnect');
    check(r.json && r.json.mode === 'cancelling', `Disconnect: ${res(r)}`);
    f.busyOn();
    await sleep(Math.max(0, off + 1100 + 2500 - Date.now())); // inside the 3 s busy limit (ORTOO_CANCEL_BUSY_MAX_MS)
    check(f.connects.length === n && FX.state.session === 'connecting' && !aborts(f, t).length, `held: ${f.connects.length - n} new CONNECT, ${FX.state.session}, ABORT ${aborts(f, t).length}`);
    f.busyOff();
    await waitFor(() => aborts(f, t).length, 1500, 'ABORT').catch(() => null);
    await sleep(500);
    const ql = logsSince(FX, t, /call cancelled/);
    check(aborts(f, t).length === 1 && ql.length === 1 && /: call cancelled \(Disconnect\); next try at /.test(ql[0].text), `ABORT ${aborts(f, t).length}, ${fmtLines(ql)}`);
    const row = [...FX.rows.values()].find((e) => e.name === name);
    if (row) await post(FX, '/api/relay/cancel', { id: row.id });
    // Cancel call, then Disconnect as the second press: the queue's line names the second (the button that ended it).
    await fresh(f);
    const name2 = 'pending-q2.txt';
    const q2 = await api(FX, 'POST', '/api/sendfile', Buffer.from('queued file 2'), { 'Content-Type': 'application/octet-stream', 'X-Filename': name2, 'X-To': 'K1PER' });
    check(q2.status === 200, `queued again: ${res(q2)}`);
    await waitFor(() => f.connects.length, 8000, 'the queue\'s CONNECT');
    await burst(f).off;
    const t2 = Date.now();
    const r1 = await cancel();
    await sleep(200);
    const r2 = await post(FX, '/api/disconnect');
    await waitFor(() => aborts(f, t2).length, 1500, 'ABORT').catch(() => null);
    await sleep(500);
    const ql2 = logsSince(FX, t2, /call cancelled/);
    check(r1.json && r1.json.mode === 'cancelling' && r2.json && r2.json.mode === 'idle' && ql2.length === 1 && /: call cancelled \(Disconnect\); next try at /.test(ql2[0].text),
      `Cancel call, then Disconnect: ${res(r1)}, ${res(r2)}, ${fmtLines(ql2)}`);
    const row2 = [...FX.rows.values()].find((e) => e.name === name2);
    if (row2) await post(FX, '/api/relay/cancel', { id: row2.id });
  });

  await scenario('other-station', 'pending for K1PER, K9XYZ connects: as today (its link up, no ABORT), the pending cancel over', async () => {
    const f = await fakeStation();
    await fresh(f);
    const b = await callNow(f, { callsign: 'K1PER', via1: 'W6ABC' });
    await b.off;
    const t = Date.now();
    await cancel();
    await sleep(500);
    f.connected(FX.call, 'K9XYZ');
    await waitFor(() => FX.state.session === 'connected', 2000, 'connected').catch(() => null);
    await sleep(500);
    check(FX.state.session === 'connected' && FX.state.peer === 'K9XYZ' && !aborts(f, t).length && FX.state.cancelPending === null,
      `${FX.state.session} ${FX.state.peer}, ABORT ${aborts(f, t).length}, pending ${JSON.stringify(FX.state.cancelPending)}`);
    await post(FX, '/api/disconnect', { force: true });
  });

  await scenario('busy-ends', 'the window ends busy, BUSY OFF with no CONNECTED: ABORT 100 ms later; a busy channel: ABORT at the busy limit (3 s here), not re-armed by each burst; pressed after the window while busy: held', async () => {
    const f = await fakeStation();
    await fresh(f);
    let b = await callNow(f);
    let off = await b.off;
    let t = Date.now();
    await cancel();
    f.busyOn();
    await sleep(Math.max(0, off + 1600 - Date.now()));
    const bo = Date.now();
    f.busyOff();
    await waitFor(() => aborts(f, t).length, 1000, 'ABORT').catch(() => null);
    let ab = aborts(f, t);
    check(ab.length === 1 && ab[0].at - bo >= 80 && ab[0].at - bo <= 300, `BUSY OFF, no CONNECTED: ABORT ${ab.length ? `${ab[0].at - bo} ms after BUSY OFF` : 'none'}`);
    await sleep(300);
    check(logsSince(FX, t, /^Call to K1PER cancelled$/).length === 1, `log: ${fmtLines(logsSince(FX, t))}`);
    // The busy limit, from the hold's start: bursts on and off (each under the limit) don't re-arm it.
    await fresh(f);
    b = await callNow(f);
    off = await b.off;
    t = Date.now();
    await cancel();
    f.busyOn();
    await sleep(Math.max(0, off + 1100 + 50 - Date.now()));
    const hold = Date.now();
    for (let i = 0; i < 4; i++) { await sleep(900); f.busyOff(); await sleep(30); f.busyOn(); }
    await waitFor(() => aborts(f, t).length, 3000, 'ABORT').catch(() => null);
    ab = aborts(f, t);
    check(ab.length === 1 && ab[0].at - hold >= 2800 && ab[0].at - hold <= 3400, `busy limit: ABORT ${ab.length ? `${ab[0].at - hold} ms after the hold began` : 'none'}`);
    f.busyOff();
    // Pressed after the window, the channel busy (the answer coming): held, then CONNECTED -> ABORT.
    await fresh(f);
    b = await callNow(f);
    off = await b.off;
    f.busyOn();
    await sleep(Math.max(0, off + 1500 - Date.now()));
    t = Date.now();
    const r = await cancel();
    check(r.json && r.json.mode === 'cancelling', `pressed late, busy: ${res(r)}`);
    await sleep(300);
    f.busyOff();
    const ca = Date.now();
    f.connected(FX.call, 'K1PER');
    await waitFor(() => aborts(f, t).length, 1000, 'ABORT').catch(() => null);
    ab = aborts(f, t);
    check(ab.length === 1 && ab[0].at >= ca, `then CONNECTED: ABORT ${ab.length ? `${ab[0].at - ca} ms after it` : 'none'}`);
  });

  await scenario('ends-otherwise', 'while pending: DISCONNECTED near the window\'s end (the drain): one "Call to K1PER cancelled", no ABORT, no "No answer"; /api/abort: ABORT, the line; the modem connection lost: pending over; the answered ABORT holds the next CONNECT', async () => {
    const f = await fakeStation();
    await fresh(f);
    let b = await callNow(f);
    let off = await b.off;
    let t = Date.now();
    await cancel();
    await sleep(Math.max(0, off + 900 - Date.now()));
    f.calling = false; f.say('DISCONNECTED');
    await sleep(1500);
    let ls = logsSince(FX, t);
    check(ls.filter((l) => l.text === 'Call to K1PER cancelled').length === 1 && !ls.some((l) => /^No answer|^Channel busy/.test(l.text)) && !aborts(f, t).length,
      `the modem gave up: ${fmtLines(ls)}, ABORT ${aborts(f, t).length}`);
    // Stop (/api/abort) while pending.
    await fresh(f);
    b = await callNow(f, { callsign: 'K1PER', via1: 'W6ABC' });
    await b.off;
    t = Date.now();
    await cancel();
    await sleep(300);
    await post(FX, '/api/abort');
    await waitFor(() => aborts(f, t).length && idle(FX), 1500, 'ABORT').catch(() => null);
    await sleep(300);
    check(aborts(f, t).length === 1 && logsSince(FX, t, /^Call to K1PER cancelled$/).length === 1 && FX.state.cancelPending === null, `Stop: ABORT ${aborts(f, t).length}, ${fmtLines(logsSince(FX, t))}`);
    // The modem connection lost while pending.
    await fresh(f);
    b = await callNow(f, { callsign: 'K1PER', via1: 'W6ABC' });
    await b.off;
    await cancel();
    await sleep(300);
    f.kick();
    await waitFor(() => !online(FX), 5000, 'offline').catch(() => null);
    await sleep(300);
    check(FX.state.cancelPending === null, `offline: pending ${JSON.stringify(FX.state.cancelPending)}`);
    await waitFor(() => online(FX) && idle(FX), 20000, 'online again');
    await sleep(1500);
    // The answered ABORT: VardeFM's Disc exchange may hold our next CONNECT (abortWait).
    await fresh(f);
    b = await callNow(f);
    await b.off;
    await cancel();
    await sleep(200);
    f.connected(FX.call, 'K1PER');
    await waitFor(() => idle(FX), 2000, 'idle').catch(() => null);
    await sleep(800);
    const n0 = debugText(FX).length;
    await post(FX, '/api/connect', { callsign: 'K1PER' });
    await sleep(300);
    check(debugSince(FX, n0, /call to K1PER: \d+ ms after our ABORT of a live link \(0 digipeater\(s\)\): the modem may hold the CONNECT/).length === 1, 'the next call: held for the Disc exchange (abortWait)');
    await cancel();
  });

  await scenario('ping', 'a ping pending: CONNECTED -> ABORT, "Ping K1PER stopped", no hello; the window passes -> "Ping K1PER stopped"', async () => {
    const f = await fakeStation();
    await fresh(f);
    let b = await callNow(f, { target: 'K1PER' }, '/api/ping');
    await b.off;
    let t = Date.now();
    await cancel();
    await sleep(300);
    const d0 = dataBytes(f);
    const ca = Date.now();
    f.connected(FX.call, 'K1PER');
    await waitFor(() => aborts(f, t).length, 1500, 'ABORT').catch(() => null);
    await sleep(500);
    let ls = logsSince(FX, t, /^Ping/);
    check(aborts(f, t).length === 1 && aborts(f, t)[0].at >= ca && aborts(f, t)[0].at - ca < 150 && dataBytes(f) === d0, `answered: ABORT ${aborts(f, t).length ? `${aborts(f, t)[0].at - ca} ms after CONNECTED` : 'none'}, ${dataBytes(f) - d0} bytes`);
    check(ls.length === 1 && ls[0].text === 'Ping K1PER stopped' && FX.state.ping === null, `answered: ${fmtLines(ls)}, state.ping ${JSON.stringify(FX.state.ping)}`);
    await fresh(f);
    b = await callNow(f, { target: 'K1PER' }, '/api/ping');
    const off = await b.off;
    t = Date.now();
    await cancel();
    await waitFor(() => aborts(f, t).length, 3000, 'ABORT').catch(() => null);
    check(aborts(f, t).length === 1 && aborts(f, t)[0].at - off >= 950, `window over: ABORT ${aborts(f, t).length ? `${aborts(f, t)[0].at - off} ms after our PTT OFF` : 'none'}`);
    await sleep(500);
    ls = logsSince(FX, t, /^Ping/);
    check(ls.length === 1 && ls[0].text === 'Ping K1PER stopped' && FX.state.ping === null, `window over: ${fmtLines(ls)}`);
  });
}

(async () => {
  out(`workdir ${workdir}`);
  try { await run(); } catch (err) { out(`run error: ${err.stack}`); }
  finished = true;
  if (fv) fv.stop();
  await stopOrtoo(FX);
  out('');
  for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name.padEnd(16)} ${r.title}  (${r.secs} s)`);
  const bad = results.filter((r) => !r.ok).length;
  console.log(`${results.length - bad} passed, ${bad} failed (of ${results.length})${bad ? '' : ' - ALL PASS'}`);
  process.exit(bad ? 1 : 0);
})();
