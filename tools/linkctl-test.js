// linkctl-test.js — the link controls' server side (stop-ui-proposal-v2, stage 1):
// cancelCall / disconnect (with the fallback) / force / stopFile(id), their
// endpoints, state.transfers and state.closing. POST /api/abort stays as it was
// (stop-test.js is its full check; abort-compat here only the basics).
//
//   node tools/linkctl-test.js [workdir] [--only name,name]
//
// Scripted fake VardeFM N0LNK (7900/7901, dead KISS 7909, HTTP 3411), peer K1PER,
// with short Stop timers (LT below). mock-net N3LO / W6ABC / K6DEF (7920 / 7930 /
// 7940, HTTP 3414-3416) for the relay hand-off. Fake VARA FM (7910/7911) for
// vara-actions, against server.js at 7f47821 (HTTP 3413) and now (HTTP 3412).
//
// VardeFM (fake):
//   file-stop-tx      state.transfers / state.transfer carry the row's deliveryId;
//                     POST /api/file/stop {id} during our data burst: today's gap path,
//                     ABORT in the ACK slot, closing.mode 'gap' with that id, no
//                     DISCONNECT, the row "Cancelled" (parked)
//   file-stop-rx      the peer's file: the same, from our ACK; the row "Stopped by
//                     you" (warn), not "Incomplete, discarded" (Q10)
//   rx-stopped-by     the peer's file cut by Force disconnect: "Stopped by you";
//                     by /api/abort (as before): "Incomplete, discarded"
//   force-names       our file cut by Force disconnect: "<file>: cancelled (Force
//                     disconnect)"; by its own Stop or /api/abort: "(Stop)" (stage 4)
//   busy-409          CQ / Broadcast while calling: "Link is connecting. Wait for it, or
//                     Cancel call."; while disconnecting: "... or use Force disconnect."
//   file-stop-late    a file already sent (awaiting its ACK), or an id not in flight:
//                     409, nothing sent, the link stays up
//   cancel-call       POST /api/call/cancel while calling: ABORT at once, "Call to K1PER
//                     cancelled"; idle: 409; the queue's call: ABORT, the item stays queued,
//                     its line "call cancelled (Cancel call)"
//   disconnect-idle   POST /api/disconnect: one DISCONNECT, no ABORT, closing 'disconnect'
//                     by 'operator', "Disconnecting from K1PER…"
//   disconnect-waits  a file of ours going, then its ACK awaited: closing 'wait' (says
//                     which), no DISCONNECT until the ACK; then at once; row delivered
//   disconnect-ack-cap  the ACK never comes: DISCONNECT at CONFIRM_TIMEOUT_MS (30 s)
//                     after the file was sent; row "no confirmation"
//   disconnect-no-reply  DISCONNECT unanswered, the peer not heard: the fallback ABORT at
//                     STOP_DISCONNECT_MAX_MS (today's /api/disconnect has none);
//                     closing 'fallback', timedOut
//   disconnect-text   40 kB of text queued: DISCONNECT, and while our BUFFER keeps
//                     falling no ABORT past STOP_DISCONNECT_CAP_MS (Q3: it all goes)
//   force-second-press  a second /api/disconnect, or {force:true}, while disconnecting:
//                     closing 'force', ABORT at once on a clear channel
//   force-guard-ptt   force with our PTT on, the peer heard ~1 s before its PTT OFF: no
//                     ABORT during it, nor within STOP_AFTER_OWN_TX_MS of its PTT OFF
//   force-dead-ptt    ... the peer not heard for STOP_SN_WAIT_MS: ABORT at that PTT OFF
//   force-dead-gap    force 580 ms after our PTT OFF, the peer not heard for STOP_SN_WAIT_MS (T5b's click):
//                     ABORT at once
//   force-guard-heard ... the peer heard 1.6 s before: ABORT only STOP_AFTER_OWN_TX_MS
//                     after our PTT OFF
//   call-after-abort  a live link aborted (Force), a call 1 s later (VardeFM holds it
//                     while its Disc repeats): ABORT only at callTimeoutMs + the rest of
//                     the abort wait (ORTOO_ABORT_WAIT_*_MS), "No answer"
//   call-after-abort-cancel  Cancel call during that wait: ABORT at once, no later one
//   call-no-recent-abort  the abort wait over, or only a call aborted (no live link):
//                     ABORT at callTimeoutMs, as before
//   queue-after-abort the queue's call 2 s after the ABORT: the same longer timeout
//   via-after-abort   a 1-Via link aborted, a 1-Via call: 47 s + the rest of its wait
//   via2-after-abort  a 2-Via link aborted, a 2-Via call: 71 s + the rest of its wait
//   incoming-abort    an incoming link aborted, its route not known (a VIA may not
//                     have come yet): the 2-Via wait, the worst case
//   drain-abort       the queue's call ends (DISCONNECTED), Cancel in the drain: its
//                     ABORT has no Disc exchange; the next call 24 s, as before
//   force-no-sn-guard the modem reconnected, no SN on it (stock VardeFM): force 580 ms
//                     after our PTT OFF: the guard, ABORT STOP_AFTER_OWN_TX_MS after it
//   force-guard-busy  force with the channel BUSY: ABORT just after BUSY OFF
//   force-in-gap      force during a file Stop's gap wait, our ACK on the air: never
//                     during our PTT; no DISCONNECT
//   drain-nothing     in the drain after DISCONNECTED: closing 'drain'; force, file stop
//                     and cancel call are 409, nothing sent
//   abort-compat      /api/abort: {ok:true} only, DISCONNECT when idle; a second
//                     /api/abort with our PTT on: ABORT at once (unguarded, as before)
// mock-net:
//   file-stop-relay   W6ABC relaying N3LO's file to K6DEF: its row's Stop: ABORT (no
//                     DISCONNECT), the item back in W6ABC's queue
// VARA FM (fake):
//   vara-actions      the received file's Stop: its row "Stopped by you" (7f47821:
//                     "Incomplete, discarded"); each new action sends what today's matching one sent at 7f47821:
//                     cancel call = Stop while calling, file stop and force = Stop on a
//                     live link, Disconnect (also twice) = the dialog's Disconnect;
//                     command / data bytes and log lines identical; after
//                     STOP_DISCONNECT_MAX_MS unanswered: closing.timedOut, nothing sent

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const zlib = require('zlib');
const { spawn, execFileSync } = require('child_process');
const { startMockNet } = require('./mock-net');
const { fakeVara, fakeVarde } = require('./fake-modems');

const REPO = path.join(__dirname, '..');
const SERVER_JS = path.join(REPO, 'server.js');
const BASELINE_REV = '7f47821'; // before stage 1 (VARA FM reference)
const DEAD_KISS = 7909;
// Short Stop timers (as stop-test's N0FBK).
const LT = { MAX: 4000, BUSY: 1500, SN: 3000, AFTER_TX: 1000, EXTEND: 2000, CAP: 10000 };
const LT_ENV = {
  ORTOO_STOP_DISCONNECT_MAX_MS: String(LT.MAX), ORTOO_STOP_ABORT_BUSY_WAIT_MS: String(LT.BUSY), ORTOO_STOP_SN_WAIT_MS: String(LT.SN),
  ORTOO_STOP_AFTER_OWN_TX_MS: String(LT.AFTER_TX), ORTOO_STOP_DISCONNECT_EXTEND_MS: String(LT.EXTEND), ORTOO_STOP_DISCONNECT_CAP_MS: String(LT.CAP),
  ORTOO_ABORT_WAIT_DIRECT_MS: '8000', ORTOO_ABORT_WAIT_1VIA_MS: '10000', ORTOO_ABORT_WAIT_2VIA_MS: '12000',
};
const CONFIRM_MS = 30000; // server.js CONFIRM_TIMEOUT_MS
const FX = { call: 'N0LNK', port: 7900, http: 3411, kissPort: DEAD_KISS, env: LT_ENV };
const VMAX = 1500; // ORTOO_STOP_DISCONNECT_MAX_MS on the VARA FM servers (timedOut)
const VNEW = { call: 'V0ARA', name: 'V0ARA-now', port: 7910, http: 3412, kissPort: DEAD_KISS, env: { ORTOO_STOP_DISCONNECT_MAX_MS: String(VMAX) } };
const VOLD = { call: 'V0ARA', name: 'V0ARA-before', port: 7910, http: 3413, kissPort: DEAD_KISS, env: { ORTOO_STOP_DISCONNECT_MAX_MS: String(VMAX) } };
const A = { call: 'N3LO', port: 7920, http: 3414, env: LT_ENV };
const B = { call: 'W6ABC', port: 7930, http: 3415, env: LT_ENV };
const D = { call: 'K6DEF', port: 7940, http: 3416, env: LT_ENV };

const args = process.argv.slice(2);
const onlyArg = args.indexOf('--only');
const only = onlyArg !== -1 ? args[onlyArg + 1].split(',') : null;
const want = (n) => !only || only.includes(n);
const workdir = args.find((a, i) => !a.startsWith('--') && args[i - 1] !== '--only')
  || fs.mkdtempSync(path.join(os.tmpdir(), 'ortoo-linkctl-test-'));

const t0 = Date.now();
const out = (...p) => console.log(`[${String(((Date.now() - t0) / 1000).toFixed(1)).padStart(6)} s]`, ...p);
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
const sleepUntil = (at) => sleep(Math.max(0, at - Date.now()));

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
    kissHost: '127.0.0.1', kissPort: st.kissPort || st.port + 2,
  }, null, 2));
  st.logs = [];
  st.rows = new Map();
  st.state = null;
  st.closings = []; // { at, mode, closing }: each change of state.closing (mode, timedOut)
  st.lastClosing = undefined;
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
function onState(st, d) {
  st.state = d;
  const c = d.closing || null;
  const key = c ? `${c.mode}${c.timedOut ? '+timedOut' : ''}` : 'none';
  if (key !== st.lastClosing) { st.lastClosing = key; st.closings.push({ at: Date.now(), mode: c ? c.mode : 'none', closing: c }); }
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
const sendFileRaw = (st, name, data, to, vias = []) => api(st, 'POST', '/api/sendfile', data, {
  'Content-Type': 'application/octet-stream', 'X-Filename': encodeURIComponent(name),
  ...(to ? { 'X-To': to } : {}), ...(vias[0] ? { 'X-Via1': vias[0] } : {}), ...(vias[1] ? { 'X-Via2': vias[1] } : {}),
});
const post = (st, p, body = {}) => api(st, 'POST', p, body);
const legacyStop = (st) => post(st, '/api/abort');
const fileStop = (st, id) => post(st, '/api/file/stop', { id });
const disconnect = (st, body = {}) => post(st, '/api/disconnect', body);
const force = (st) => post(st, '/api/disconnect', { force: true });
const cancelCall = (st) => post(st, '/api/call/cancel');
const logsSince = (st, since, re = /./) => st.logs.filter((l) => l.at >= since && re.test(l.text));
const idle = (st) => st.state && st.state.session === 'idle';
const online = (st) => !!st.state && st.state.vara === 'online' && !!st.state.modem;
const connectedTo = (st, peer) => st.state && st.state.session === 'connected' && st.state.peer === peer;
const fmtLines = (ls) => ls.map((l) => `"${l.text}"`).join(' | ');
const rowOf = (st, name, dir = 'tx') => [...st.rows.values()].find((e) => e.name === name && e.dir === dir) || null;
const secs = (ms) => (ms === null || ms === undefined ? 'never' : `${(ms / 1000).toFixed(2)} s`);
const modesSince = (st, since) => st.closings.filter((c) => c.at >= since).map((c) => `${c.mode}${c.closing && c.closing.timedOut ? '+timedOut' : ''}`);
const res = (r) => `${r.status} ${r.txt}`;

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
    await waitFor(() => online(FX) && FX.state.modem.name === 'VardeFM', 20000, 'N0LNK online on VardeFM');
    await sleep(1500);
  }
  return fv;
}
async function fakeLink(f) {
  await waitFor(() => idle(FX), 15000, 'N0LNK idle');
  await sleep(2500); // the previous ABORT's settle time
  f.reset();
  const r = await api(FX, 'POST', '/api/connect', { callsign: 'K1PER' });
  if (r.status !== 200) throw new Error(`connect: ${res(r)}`);
  await waitFor(() => f.calling, 3000, 'CONNECT');
  f.connected(FX.call, 'K1PER');
  await waitFor(() => connectedTo(FX, 'K1PER'), 3000, 'N0LNK connected');
  await sleep(800);
}
// Force disconnect on the idle live link: ABORT at once (clear channel). Its time.
async function abortLive(f) {
  const t = Date.now();
  const r = await force(FX);
  if (r.status !== 200) throw new Error(`force: ${res(r)}`);
  await waitFor(() => abortLines(f, t).length, 3000, 'ABORT');
  await waitFor(() => idle(FX), 5000, 'N0LNK idle');
  return abortLines(f, t)[0].at;
}
// Connect to K1PER (via `vias`) and wait for its CONNECT; its time.
async function callNow(f, vias = []) {
  const n = f.connects.length;
  const r = await api(FX, 'POST', '/api/connect', { callsign: 'K1PER', via1: vias[0], via2: vias[1] });
  if (r.status !== 200) throw new Error(`connect: ${res(r)}`);
  await waitFor(() => f.connects.length > n, 3000, 'CONNECT');
  return f.connects[f.connects.length - 1].at;
}
// Our ABORT of the call `due` ms after CONNECT c0 (none before due - 500), and the "No answer" line.
async function checkCallTimeout(f, c0, due, why) {
  await sleepUntil(c0 + due - 500);
  const early = abortLines(f, c0)[0];
  check(!early, `no ABORT within ${secs(due - 500)} of CONNECT (${early ? `ABORT ${secs(early.at - c0)} after it` : 'none'})`);
  await waitFor(() => abortLines(f, c0).length, 3000, 'ABORT').catch(() => null);
  const a = abortLines(f, c0)[0];
  check(a && a.at - c0 >= due - 500 && a.at - c0 <= due + 1500, `ABORT ${a ? secs(a.at - c0) : 'never'} after CONNECT (wanted ${secs(due)}: ${why})`);
  await waitFor(() => idle(FX), 5000, 'N0LNK idle').catch(() => null);
  const line = logsSince(FX, c0, /No answer from K1PER/);
  check(line.length === 1, `log: ${fmtLines(logsSince(FX, c0))}`);
}
async function fakeDone(f) {
  f.ended = true;
  f.holdBuffer = false;
  f.down();
  await waitFor(() => idle(FX), 15000, 'N0LNK idle').catch(() => null);
}
const frameChunks = (name, size, per, seed) => {
  const payload = zlib.deflateRawSync(Buffer.concat([Buffer.from(`${name}#`, 'utf8'), noise(size, seed)]));
  const frame = Buffer.concat([Buffer.from(`${payload.length}#`, 'latin1'), payload]);
  const outc = [];
  for (let i = 0; i < frame.length; i += per) outc.push(frame.subarray(i, i + per));
  return outc;
};
const pttOns = (f) => f.events.filter((e) => e.kind === 'pttOn').length;
const lastPttOff = (f) => { const e = f.events.filter((x) => x.kind === 'pttOff').pop(); return e ? e.at : null; };
const slotText = (a) => (a ? `${a.sinceDecode} ms after the peer's burst was decoded, ${a.inSlot ? 'in the ACK slot' : `not in the ACK slot${a.ptt ? ' (our PTT on)' : ''}`}` : 'no ABORT');
const discsSince = (f, s0) => f.disconnects.filter((t) => t >= s0).length;
// After our ABORT of a live link, VardeFM (PR #80) holds a CONNECT until the abort's
// Disc exchange ends: N0LNK's ORTOO_ABORT_WAIT_*_MS (short here; 60 / 60 / 97 s by
// default). callTimeoutMs(0 / 1 / 2 Vias): 24 / 47 / 71 s.
const AW = { DIRECT: 8000, VIA1: 10000, VIA2: 12000 };
const CALL_MS = [24000, 47000, 71000];
const abortLines = (f, since) => f.lines.filter((x) => x.at >= since && /^ABORT\b/.test(x.l));
// The modem's Disc repeats after the ABORT: PTT only (Ortoo starts nothing on them).
const discBursts = async (f, ms) => {
  const end = Date.now() + ms;
  while (Date.now() < end && !f.linked) { f.pttOn(); await sleep(600); f.pttOff(); await sleep(1400); }
};
// A burst of the peer's decoded: the peer heard (stop-test's peerSn).
const peerSn = (f) => { f.lastDecode = Date.now(); f.slotEnd = f.lastDecode + 200; f.say('SN 15.0'); f.mark('decode'); };
const ackFor = (name, data) => `\x01ACK ${zlib.crc32(data).toString(16).padStart(8, '0')} ${data.length} ${name}`;

async function run() {
  const fakeNames = ['file-stop-tx', 'file-stop-rx', 'file-stop-late', 'cancel-call', 'disconnect-idle', 'disconnect-waits', 'disconnect-ack-cap',
    'disconnect-no-reply', 'disconnect-text', 'force-second-press', 'force-guard-ptt', 'force-guard-busy', 'force-in-gap',
    'force-dead-ptt', 'force-dead-gap', 'force-guard-heard', 'force-no-sn-guard',
    'call-after-abort', 'call-after-abort-cancel', 'call-no-recent-abort', 'queue-after-abort', 'via-after-abort',
    'via2-after-abort', 'incoming-abort', 'drain-abort', 'drain-nothing', 'abort-compat', 'rx-stopped-by', 'force-names', 'busy-409'];

  await scenario('file-stop-tx', 'our file going: state.transfers has its row; its Stop takes today\'s gap path (ABORT in the ACK slot)', async () => {
    const f = await fakeStation();
    await fakeLink(f);
    f.holdBuffer = true;
    const name = 'tx-stop.bin';
    const r = await sendFileRaw(FX, name, noise(60000, 13));
    check(r.status === 200, `sendfile: ${res(r)}`);
    await waitFor(() => f.pending > 20000 && FX.state.buffer > 0, 5000, 'the file in the modem buffer');
    const row = rowOf(FX, name);
    const t = FX.state.transfers;
    check(row && Array.isArray(t) && t.length === 1 && t[0].deliveryId === row.id && t[0].direction === 'tx' && t[0].name === name,
      `state.transfers ${JSON.stringify(t)} (row ${row && row.id})`);
    check(FX.state.transfer && row && FX.state.transfer.deliveryId === row.id, `state.transfer ${JSON.stringify(FX.state.transfer)}`);
    check(FX.state.closing === null, `closing while linked: ${JSON.stringify(FX.state.closing)}`);
    const script = f.txScript();
    try {
      await waitFor(() => pttOns(f) >= 2 && f.ptt, 15000, 'our 2nd data burst on the air');
      await sleep(300);
      const s0 = Date.now();
      const s = await fileStop(FX, row.id);
      check(s.status === 200 && s.json && s.json.mode === 'gap', `POST /api/file/stop: ${res(s)}`);
      await sleep(30);
      const gap = FX.closings.filter((c) => c.at >= s0 && c.mode === 'gap')[0];
      check(gap && gap.closing.deliveryId === row.id && gap.closing.by === 'file-stop', `closing: ${JSON.stringify(gap && gap.closing)}`);
      await waitFor(() => f.abort || discsSince(f, s0), 8000, 'ABORT or DISCONNECT');
      check(f.abort && f.abort.inSlot && f.abort.sinceDecode <= 100, `ABORT ${secs(f.abort && f.abort.at - s0)} after Stop: ${slotText(f.abort)}`);
      check(!discsSince(f, s0), 'no DISCONNECT');
      await waitFor(() => idle(FX), 5000, 'idle');
      check(logsSince(FX, s0, /^Stopping: waiting for a gap from K1PER(…|\.\.\.)$/).length === 1, `log: ${fmtLines(logsSince(FX, s0))}`);
      await waitFor(() => (rowOf(FX, name) || {}).parked, 3000, 'parked').catch(() => null);
      const after = rowOf(FX, name);
      check(after && after.parked && after.status === 'cancelled', `row: ${after && after.status}, parked ${after && after.parked}`);
      check(logsSince(FX, s0, /: cancelled \(/).map((l) => l.text).join(' | ') === `${name}: cancelled (Stop)`,
        `message line: ${fmtLines(logsSince(FX, s0, /: cancelled \(/))} (wanted "${name}: cancelled (Stop)")`);
      check(Array.isArray(FX.state.transfers) && FX.state.transfers.length === 0 && FX.state.closing === null,
        `idle: transfers ${JSON.stringify(FX.state.transfers)}, closing ${JSON.stringify(FX.state.closing)}`);
    } finally { await fakeDone(f); await script; }
  });

  await scenario('file-stop-rx', 'the peer\'s file coming in: its row in state.transfers; its Stop: ABORT in the ACK slot', async () => {
    const f = await fakeStation();
    await fakeLink(f);
    const script = f.rxScript(frameChunks('rx-stop.bin', 40000, 1500, 11));
    try {
      await waitFor(() => pttOns(f) >= 2 && f.ptt, 15000, 'our 2nd ACK on the air');
      await sleep(100);
      const t = FX.state.transfers || [];
      const row = t[0] && FX.rows.get(t[0].deliveryId);
      check(t.length === 1 && t[0].direction === 'rx' && row && row.dir === 'rx', `state.transfers ${JSON.stringify(t)}, row ${row && `${row.dir} ${row.status}`}`);
      const s0 = Date.now();
      const s = await fileStop(FX, t[0] && t[0].deliveryId);
      check(s.status === 200 && s.json && s.json.mode === 'gap', `POST /api/file/stop: ${res(s)}`);
      await waitFor(() => f.abort || discsSince(f, s0), 8000, 'ABORT or DISCONNECT');
      check(f.abort && f.abort.inSlot && f.abort.sinceDecode <= 100, `ABORT ${secs(f.abort && f.abort.at - s0)} after Stop: ${slotText(f.abort)}`);
      check(!discsSince(f, s0), 'no DISCONNECT');
      await waitFor(() => idle(FX), 5000, 'idle');
      check(modesSince(FX, s0)[0] === 'gap', `closing modes: ${modesSince(FX, s0).join(' -> ')}`);
      // The row settles at the drain's end (finishDrain, <= DRAIN_MAX_MS after DISCONNECTED).
      await waitFor(() => row && (FX.rows.get(row.id) || {}).status !== 'receiving', 4000, 'the row settled').catch(() => null);
      const after = row && FX.rows.get(row.id);
      check(after && after.status === 'stoppedbyyou' && after.text === 'Stopped by you' && after.tone === 'warn',
        `row: ${after && `${after.status} "${after.text}" (${after.tone})`} (wanted "Stopped by you", warn)`);
    } finally { await fakeDone(f); await script; }
  });

  await scenario('rx-stopped-by', 'the peer\'s file cut: Force disconnect -> "Stopped by you"; /api/abort (as before) -> "Incomplete, discarded"', async () => {
    for (const [how, want] of [['force', ['stoppedbyyou', 'Stopped by you', 'warn']], ['abort', ['incomplete', '✗ Incomplete, discarded', 'fail']]]) {
      const f = await fakeStation();
      await fakeLink(f);
      const script = f.rxScript(frameChunks(`rx-${how}-by.bin`, 40000, 1500, how === 'force' ? 41 : 43));
      try {
        await waitFor(() => (FX.state.transfers || []).some((t) => t.direction === 'rx'), 15000, 'receiving');
        await sleep(300);
        const id = FX.state.transfers.find((t) => t.direction === 'rx').deliveryId;
        const s = how === 'force' ? await force(FX) : await legacyStop(FX);
        check(s.status === 200, `${how === 'force' ? 'Force disconnect' : '/api/abort'}: ${res(s)}`);
        await waitFor(() => idle(FX), 10000, 'idle');
        await waitFor(() => (FX.rows.get(id) || {}).status !== 'receiving', 4000, 'the row settled').catch(() => null);
        const row = FX.rows.get(id);
        check(row && row.status === want[0] && row.text === want[1] && row.tone === want[2],
          `${how}: row ${row && `${row.status} "${row.text}" (${row.tone})`} (wanted "${want[1]}", ${want[2]})`);
      } finally { await fakeDone(f); await script; }
    }
  });

  await scenario('force-names', 'our file cut: Force disconnect -> "cancelled (Force disconnect)"; its Stop, /api/abort -> "cancelled (Stop)"', async () => {
    for (const [how, word] of [['force', 'Force disconnect'], ['abort', 'Stop']]) {
      const f = await fakeStation();
      await fakeLink(f);
      f.holdBuffer = true;
      const name = `tx-${how}-names.bin`;
      const r = await sendFileRaw(FX, name, noise(60000, how === 'force' ? 17 : 19));
      check(r.status === 200, `sendfile: ${res(r)}`);
      await waitFor(() => f.pending > 20000 && FX.state.buffer > 0, 5000, 'the file in the modem buffer');
      const script = f.txScript();
      try {
        await waitFor(() => pttOns(f) >= 2 && f.ptt, 15000, 'our 2nd data burst on the air');
        await sleep(300);
        const s0 = Date.now();
        const s = how === 'force' ? await force(FX) : await legacyStop(FX);
        check(s.status === 200, `${how === 'force' ? 'Force disconnect' : '/api/abort'}: ${res(s)}`);
        await waitFor(() => idle(FX), 10000, 'idle');
        await waitFor(() => (rowOf(FX, name) || {}).parked, 3000, 'parked').catch(() => null);
        const row = rowOf(FX, name);
        check(row && row.parked && row.status === 'cancelled', `${how}: row ${row && row.status}, parked ${row && row.parked}`);
        const lines = logsSince(FX, s0, /: cancelled \(/).map((l) => l.text);
        check(lines.join(' | ') === `${name}: cancelled (${word})`, `${how}: message line ${JSON.stringify(lines)} (wanted "${name}: cancelled (${word})")`);
      } finally { await fakeDone(f); await script; }
    }
  });

  await scenario('busy-409', 'CQ / Broadcast while calling or disconnecting: 409 naming Cancel call / Force disconnect', async () => {
    const CONNECTING = 'Link is connecting. Wait for it, or Cancel call.';
    const DISCONNECTING = 'Link is disconnecting. Wait for it to finish, or use Force disconnect.';
    const both = async (want, when) => {
      for (const [p, body] of [['/api/cq', {}], ['/api/broadcast', { text: 'hello all' }]]) {
        const a = await post(FX, p, body);
        check(a.status === 409 && a.json && a.json.error === want, `${when}: ${p}: ${res(a)} (wanted 409 "${want}")`);
      }
    };
    const f = await fakeStation();
    await waitFor(() => idle(FX), 15000, 'idle');
    await sleep(2500);
    f.reset();
    await post(FX, '/api/connect', { callsign: 'K1PER' });
    await waitFor(() => f.calling && FX.state.session === 'connecting', 3000, 'calling');
    await both(CONNECTING, 'calling');
    await cancelCall(FX);
    await fakeLink(f);
    try {
      f.answerDisconnect = false;
      await disconnect(FX);
      await waitFor(() => FX.state.session === 'disconnecting', 3000, 'disconnecting');
      await both(DISCONNECTING, 'disconnecting');
    } finally { f.answerDisconnect = true; await force(FX).catch(() => null); await fakeDone(f); }
  });

  await scenario('file-stop-late', 'a file already sent, or an id not in flight: 409, nothing sent, the link stays up', async () => {
    const f = await fakeStation();
    await fakeLink(f);
    try {
      const name = 'late.json';
      const r = await sendFileRaw(FX, name, Buffer.from(JSON.stringify({ late: 1 })));
      check(r.status === 200, `sendfile: ${res(r)}`);
      await waitFor(() => (rowOf(FX, name) || {}).status === 'awaiting', 5000, 'awaiting its ACK');
      const s0 = Date.now();
      const a = await fileStop(FX, rowOf(FX, name).id);
      const b = await fileStop(FX, 'no-such-row');
      const c = await post(FX, '/api/file/stop', {});
      check(a.status === 409 && b.status === 409 && c.status === 409, `sent file: ${res(a)}; unknown id: ${res(b)}; no id: ${res(c)}`);
      f.holdBuffer = true;
      await sendFileRaw(FX, 'going.bin', noise(30000, 5));
      await waitFor(() => (FX.state.transfers || []).length === 1, 3000, 'a file going');
      const d = await fileStop(FX, rowOf(FX, name).id);
      check(d.status === 409, `while another file goes, the sent one's id: ${res(d)}`);
      await sleep(800);
      check(!f.abort && !discsSince(f, s0), `nothing sent (${f.abort ? 'ABORT' : ''}${discsSince(f, s0) ? ' DISCONNECT' : ''})`);
      check(connectedTo(FX, 'K1PER') && FX.state.closing === null && (FX.state.transfers || []).length === 1,
        `still linked: ${FX.state.session}, closing ${JSON.stringify(FX.state.closing)}, transfers ${(FX.state.transfers || []).length}`);
    } finally { await fakeDone(f); }
  });

  await scenario('cancel-call', 'Cancel call: ABORT at once (ours and the queue\'s call), 409 when not calling', async () => {
    const f = await fakeStation();
    await waitFor(() => idle(FX), 15000, 'idle');
    await sleep(2500);
    f.reset();
    const n = await cancelCall(FX);
    check(n.status === 409, `idle: ${res(n)}`);
    await api(FX, 'POST', '/api/connect', { callsign: 'K1PER' });
    await waitFor(() => f.calling, 3000, 'CONNECT');
    await sleep(500);
    let s0 = Date.now();
    const r = await cancelCall(FX);
    check(r.status === 200, `calling: ${res(r)}`);
    await waitFor(() => f.find(/^ABORT$/, s0), 1000, 'ABORT').catch(() => null);
    const ab = f.find(/^ABORT$/, s0);
    check(ab && ab.at - s0 <= 300, `ABORT ${secs(ab && ab.at - s0)} after Cancel call`);
    await waitFor(() => idle(FX), 2000, 'idle').catch(() => null);
    check(idle(FX) && logsSince(FX, s0, /^Call to K1PER cancelled$/).length === 1, `idle, log: ${fmtLines(logsSince(FX, s0))}`);
    check(!f.count(/^DISCONNECT$/, s0), 'no DISCONNECT');
    // The queue's call (store-and-forward, not linked).
    await sleep(2500);
    const name = 'queued.json';
    const q = await sendFileRaw(FX, name, Buffer.from(JSON.stringify({ q: 1 })), 'K1PER');
    check(q.status === 200, `queued sendfile to K1PER: ${res(q)}`);
    const callAt = Date.now();
    await waitFor(() => f.calling && f.connects.some((c) => c.at >= callAt), 20000, 'the queue\'s CONNECT');
    await sleep(300);
    s0 = Date.now();
    const r2 = await cancelCall(FX);
    check(r2.status === 200, `the queue calling: ${res(r2)}`);
    await waitFor(() => f.find(/^ABORT$/, s0), 1000, 'ABORT').catch(() => null);
    const ab2 = f.find(/^ABORT$/, s0);
    check(ab2 && ab2.at - s0 <= 300, `ABORT ${secs(ab2 && ab2.at - s0)} after Cancel call`);
    await sleep(1000);
    const row = rowOf(FX, name);
    check(row && row.status === 'queued', `the item stays queued: ${row && `${row.status} "${row.text}"`}`);
    const qLines = logsSince(FX, s0, /call cancelled \(Cancel call\)|stopped by the operator/);
    check(qLines.length === 1 && /: call cancelled \(Cancel call\); next try at /.test(qLines[0].text),
      `the queue's line: ${fmtLines(qLines)} (wanted "...: call cancelled (Cancel call); next try at ...")`);
    if (row) await post(FX, '/api/relay/cancel', { id: row.id });
  });

  await scenario('disconnect-idle', 'Disconnect, nothing going: one DISCONNECT, closing \'disconnect\' by the operator', async () => {
    const f = await fakeStation();
    await fakeLink(f);
    try {
      const s0 = Date.now();
      const r = await disconnect(FX);
      check(r.status === 200 && r.json && r.json.mode === 'disconnect', `POST /api/disconnect: ${res(r)}`);
      await waitFor(() => idle(FX), 5000, 'idle');
      check(discsSince(f, s0) === 1 && !f.abort, `DISCONNECT ${discsSince(f, s0)}, ABORT ${f.abort ? 1 : 0}`);
      const first = FX.closings.filter((c) => c.at >= s0)[0];
      check(first && first.mode === 'disconnect' && first.closing.by === 'operator' && !first.closing.timedOut, `closing: ${JSON.stringify(first && first.closing)}`);
      check(modesSince(FX, s0).pop() === 'none', `closing modes: ${modesSince(FX, s0).join(' -> ')}`);
      check(logsSince(FX, s0, /^Disconnecting from K1PER(…|\.\.\.)$/).length === 1 && logsSince(FX, s0, /^Disconnected from K1PER$/).length === 1,
        `log: ${fmtLines(logsSince(FX, s0))}`);
    } finally { await fakeDone(f); }
  });

  await scenario('disconnect-waits', 'Disconnect with our file going: waits for it and its ACK (closing \'wait\'), then DISCONNECT', async () => {
    const f = await fakeStation();
    await fakeLink(f);
    try {
      f.holdBuffer = true;
      const name = 'wait.bin'; const data = noise(60000, 21);
      await sendFileRaw(FX, name, data);
      await waitFor(() => f.pending > 20000 && FX.state.buffer > 0, 5000, 'the file in the modem buffer');
      const s0 = Date.now();
      const r = await disconnect(FX);
      check(r.status === 200 && r.json && r.json.mode === 'wait', `POST /api/disconnect: ${res(r)}`);
      await sleep(100);
      const c1 = FX.state.closing;
      check(c1 && c1.mode === 'wait' && c1.by === 'operator' && /wait\.bin/.test(c1.why || ''), `closing: ${JSON.stringify(c1)}`);
      await sleep(1500);
      check(!discsSince(f, s0) && !f.abort && connectedTo(FX, 'K1PER'), `while it goes: DISCONNECT ${discsSince(f, s0)}, session ${FX.state.session}`);
      f.holdBuffer = false;
      f.ackAll(); // everything of ours acknowledged: the file is sent, its ACK awaited
      await waitFor(() => (rowOf(FX, name) || {}).status === 'awaiting', 3000, 'awaiting').catch(() => null);
      await sleep(1200);
      const c2 = FX.state.closing;
      check(c2 && c2.mode === 'wait' && /confirmation/.test(c2.why || '') && /K1PER/.test(c2.why || ''), `closing: ${JSON.stringify(c2)}`);
      check(!discsSince(f, s0), `awaiting the ACK: DISCONNECT ${discsSince(f, s0)}`);
      const ackAt = Date.now();
      f.sendChat(ackFor(name, data));
      await waitFor(() => discsSince(f, s0), 3000, 'DISCONNECT').catch(() => null);
      const at = f.disconnects.find((t) => t >= s0);
      check(at && at - ackAt <= 1200, `DISCONNECT ${secs(at && at - ackAt)} after the ACK`);
      await waitFor(() => idle(FX), 5000, 'idle').catch(() => null);
      check((rowOf(FX, name) || {}).status === 'delivered' && !f.abort, `row ${(rowOf(FX, name) || {}).status}, ABORT ${f.abort ? 1 : 0}`);
    } finally { await fakeDone(f); }
  });

  await scenario('disconnect-ack-cap', 'Disconnect awaiting an ACK that never comes: DISCONNECT at 30 s after the file was sent', async () => {
    const f = await fakeStation();
    await fakeLink(f);
    try {
      const name = 'cap.json';
      await sendFileRaw(FX, name, Buffer.from(JSON.stringify({ cap: 1 })));
      await waitFor(() => (rowOf(FX, name) || {}).status === 'awaiting', 5000, 'awaiting');
      const sentAt = Date.now();
      const s0 = Date.now();
      const r = await disconnect(FX);
      check(r.status === 200 && r.json && r.json.mode === 'wait', `POST /api/disconnect: ${res(r)}`);
      await sleepUntil(sentAt + CONFIRM_MS - 1500);
      check(!discsSince(f, s0) && FX.state.closing && FX.state.closing.mode === 'wait', `${secs(Date.now() - sentAt)}: DISCONNECT ${discsSince(f, s0)}, closing ${JSON.stringify(FX.state.closing)}`);
      await waitFor(() => discsSince(f, s0), 5000, 'DISCONNECT').catch(() => null);
      const at = f.disconnects.find((t) => t >= s0);
      check(at && at - sentAt >= CONFIRM_MS - 300 && at - sentAt <= CONFIRM_MS + 1500, `DISCONNECT ${secs(at && at - sentAt)} after the file was sent (wanted ${secs(CONFIRM_MS)})`);
      await waitFor(() => idle(FX), 5000, 'idle').catch(() => null);
      check((rowOf(FX, name) || {}).status === 'noconfirm', `row ${(rowOf(FX, name) || {}).status}`);
    } finally { await fakeDone(f); }
  });

  await scenario('disconnect-no-reply', 'Disconnect unanswered, the peer not heard: the fallback ABORT at STOP_DISCONNECT_MAX_MS', async () => {
    const f = await fakeStation();
    await fakeLink(f);
    try {
      f.answerDisconnect = false;
      const s0 = Date.now();
      await disconnect(FX);
      await sleepUntil(s0 + LT.MAX - 500);
      check(discsSince(f, s0) === 1 && !f.abort && FX.state.closing && FX.state.closing.mode === 'disconnect' && !FX.state.closing.timedOut,
        `${secs(Date.now() - s0)}: DISCONNECT ${discsSince(f, s0)}, ABORT ${f.abort ? 1 : 0}, closing ${JSON.stringify(FX.state.closing)}`);
      await waitFor(() => f.abort, LT.MAX + 3000, 'ABORT').catch(() => null);
      check(f.abort && f.abort.at - s0 >= LT.MAX - 100 && f.abort.at - s0 <= LT.MAX + 700, `ABORT ${secs(f.abort && f.abort.at - s0)} after Disconnect (wanted ${secs(LT.MAX)})`);
      await waitFor(() => idle(FX), 3000, 'idle').catch(() => null);
      check(modesSince(FX, s0).some((m) => m === 'fallback+timedOut'), `closing modes: ${modesSince(FX, s0).join(' -> ')}`);
      check(logsSince(FX, s0, /^Link aborted \(no reply to disconnect\)$/).length === 1 && discsSince(f, s0) === 1, `log: ${fmtLines(logsSince(FX, s0))}`);
    } finally { await fakeDone(f); }
  });

  await scenario('disconnect-text', 'Disconnect with 40 kB of text queued: no ABORT past the cap while our BUFFER keeps falling', async () => {
    const f = await fakeStation();
    await fakeLink(f);
    try {
      f.holdBuffer = true;
      f.answerDisconnect = false;
      const r = await post(FX, '/api/send', { text: 'q'.repeat(40000) });
      check(r.status === 200, `send: ${res(r)}`);
      await waitFor(() => f.pending > 30000 && FX.state.buffer > 30000, 3000, 'the text in the modem');
      const s0 = Date.now();
      const d = await disconnect(FX);
      check(d.status === 200 && d.json && d.json.mode === 'disconnect', `POST /api/disconnect: ${res(d)}`);
      // The modem sends it all first (VardeFM's DISCONNECT): the peer heard, our BUFFER down every 1.5 s.
      while (Date.now() - s0 < LT.CAP + 4000 && !f.abort) {
        await sleep(1500);
        f.pending = Math.max(100, f.pending - 2000);
        f.lastDecode = Date.now(); f.slotEnd = f.lastDecode + 200;
        f.say('SN 15.0');
        f.say(`BUFFER ${f.pending}`);
      }
      check(!f.abort, `no ABORT ${secs(Date.now() - s0)} after Disconnect (cap ${secs(LT.CAP)}; ${f.abort ? `ABORT at ${secs(f.abort.at - s0)}` : 'none'})`);
      check(discsSince(f, s0) === 1, `one DISCONNECT (${discsSince(f, s0)})`);
      f.pending = 0; f.say('BUFFER 0');
      f.down();
      await waitFor(() => idle(FX), 3000, 'idle').catch(() => null);
      check(!f.abort && logsSince(FX, s0, /^Disconnected from K1PER$/).length === 1, `log: ${fmtLines(logsSince(FX, s0))}`);
    } finally { await fakeDone(f); }
  });

  const twoPresses = async (label, second) => {
    const f = await fakeStation();
    await fakeLink(f);
    try {
      f.answerDisconnect = false;
      const s0 = Date.now();
      await disconnect(FX);
      await sleep(300);
      const s1 = Date.now();
      const r = await second();
      check(r.status === 200 && r.json && r.json.mode === 'force', `${label}: ${res(r)}`);
      await waitFor(() => f.abort, 1500, 'ABORT').catch(() => null);
      check(f.abort && f.abort.at - s1 <= 150, `${label}: ABORT ${secs(f.abort && f.abort.at - s1)} after it (clear channel, no PTT)`);
      await waitFor(() => idle(FX), 3000, 'idle').catch(() => null);
      check(modesSince(FX, s0).includes('force') && discsSince(f, s0) === 1, `closing modes: ${modesSince(FX, s0).join(' -> ')}; DISCONNECT ${discsSince(f, s0)}`);
      check(logsSince(FX, s1, /^Link aborted$/).length === 1, `log: ${fmtLines(logsSince(FX, s1))}`);
    } finally { await fakeDone(f); }
  };
  await scenario('force-second-press', 'a second Disconnect, or {force:true}, while disconnecting: ABORT at once on a clear channel', async () => {
    await twoPresses('second POST /api/disconnect', () => disconnect(FX));
    await twoPresses('POST /api/disconnect {force:true}', () => force(FX));
  });

  await scenario('force-guard-ptt', 'force with our PTT on, the peer heard ~1 s before its PTT OFF: no ABORT during it, nor within STOP_AFTER_OWN_TX_MS of PTT OFF', async () => {
    const f = await fakeStation();
    await fakeLink(f);
    try {
      f.answerDisconnect = false;
      await disconnect(FX);
      await sleep(200);
      peerSn(f); // the peer heard: the guard applies
      f.pttOn();
      await sleep(100);
      const s1 = Date.now();
      const r = await force(FX);
      check(r.status === 200 && r.json && r.json.mode === 'force', `force: ${res(r)}`);
      await sleep(700);
      check(!f.abort, `our PTT on: ${f.abort ? `ABORT ${secs(f.abort.at - s1)}` : 'no ABORT'}`);
      f.pttOff();
      const offAt = Date.now();
      await waitFor(() => f.abort, LT.AFTER_TX + 3000, 'ABORT').catch(() => null);
      check(f.abort && !f.abort.ptt && f.abort.at - offAt >= LT.AFTER_TX - 100 && f.abort.at - offAt <= LT.AFTER_TX + 400,
        `ABORT ${f.abort ? `${f.abort.at - offAt} ms after our PTT OFF` : 'never'} (wanted ${LT.AFTER_TX}: the peer heard, no answer to our burst)`);
    } finally { await fakeDone(f); }
  });

  await scenario('force-guard-busy', 'force with the channel BUSY: ABORT just after BUSY OFF', async () => {
    const f = await fakeStation();
    await fakeLink(f);
    try {
      f.answerDisconnect = false;
      await disconnect(FX);
      await sleep(200);
      f.busyOn();
      await sleep(200);
      await force(FX);
      await sleep(600);
      check(!f.abort, `BUSY: ${f.abort ? 'ABORT' : 'no ABORT'}`);
      const offAt = Date.now();
      f.busyOff();
      await waitFor(() => f.abort, 2000, 'ABORT').catch(() => null);
      check(f.abort && f.abort.at >= offAt && f.abort.at - offAt <= 150, `ABORT ${f.abort ? `${f.abort.at - offAt} ms after BUSY OFF` : 'never'}`);
    } finally { await fakeDone(f); }
  });

  await scenario('force-in-gap', 'force during a file Stop\'s gap wait, our ACK on the air: never during our PTT', async () => {
    const f = await fakeStation();
    await fakeLink(f);
    const script = f.rxScript(frameChunks('rx-force.bin', 60000, 1500, 31));
    try {
      await waitFor(() => pttOns(f) >= 2 && f.ptt, 15000, 'our 2nd ACK on the air');
      await sleep(50);
      const t = (FX.state.transfers || [])[0];
      const s0 = Date.now();
      await fileStop(FX, t && t.deliveryId);
      await sleep(30);
      const r = await force(FX);
      check(r.status === 200 && r.json && r.json.mode === 'force', `force: ${res(r)}`);
      await waitFor(() => f.abort, 8000, 'ABORT').catch(() => null);
      const off = f.abort && f.events.filter((e) => e.kind === 'pttOff' && e.at <= f.abort.at).pop();
      check(f.abort && !f.abort.ptt && (f.abort.inSlot || (off && f.abort.at - off.at >= LT.AFTER_TX - 100)),
        `ABORT ${secs(f.abort && f.abort.at - s0)} after Stop: ${slotText(f.abort)}${off ? `, ${f.abort.at - off.at} ms after our last PTT OFF` : ''}`);
      check(!discsSince(f, s0), 'no DISCONNECT');
      check(modesSince(FX, s0).slice(0, 2).join(',') === 'gap,force', `closing modes: ${modesSince(FX, s0).join(' -> ')}`);
    } finally { await fakeDone(f); await script; }
  });

  // The peer not heard for STOP_SN_WAIT_MS (T5b, 29 Nov: N3LO-7's radio off): no
  // STOP_AFTER_OWN_TX_MS wait after our PTT OFF; still never during our PTT.
  await scenario('force-dead-ptt', 'force with our PTT on, the peer not heard for STOP_SN_WAIT_MS: no ABORT during it; ABORT at its PTT OFF', async () => {
    const f = await fakeStation();
    await fakeLink(f);
    try {
      peerSn(f); // an SN on this modem connection (VardeFM with session SN)...
      await sleep(LT.SN); // ... then none within LT.SN: the peer unheard on purpose
      f.answerDisconnect = false;
      await disconnect(FX);
      await sleep(200);
      f.pttOn();
      await sleep(100);
      const s1 = Date.now();
      const r = await force(FX);
      check(r.status === 200 && r.json && r.json.mode === 'force', `force: ${res(r)}`);
      await sleep(700);
      check(!f.abort, `our PTT on: ${f.abort ? `ABORT ${secs(f.abort.at - s1)}` : 'no ABORT'}`);
      f.pttOff();
      const offAt = Date.now();
      await waitFor(() => f.abort, LT.AFTER_TX + 3000, 'ABORT').catch(() => null);
      check(f.abort && !f.abort.ptt && f.abort.at >= offAt && f.abort.at - offAt <= 150,
        `ABORT ${f.abort ? `${f.abort.at - offAt} ms after our PTT OFF` : 'never'} (wanted at it: the peer not heard)`);
    } finally { await fakeDone(f); }
  });

  await scenario('force-dead-gap', 'force 580 ms after our PTT OFF, the peer not heard for STOP_SN_WAIT_MS (T5b\'s click): ABORT at once', async () => {
    const f = await fakeStation();
    await fakeLink(f);
    try {
      peerSn(f); // an SN on this modem connection (VardeFM with session SN)...
      await sleep(LT.SN); // ... then none within LT.SN: the peer unheard on purpose
      f.answerDisconnect = false;
      await disconnect(FX);
      await sleep(200);
      f.pttOn();
      await sleep(800);
      f.pttOff();
      const offAt = Date.now();
      await sleepUntil(offAt + 580);
      const s1 = Date.now();
      const r = await force(FX);
      check(r.status === 200 && r.json && r.json.mode === 'force', `force: ${res(r)}`);
      await waitFor(() => f.abort, LT.AFTER_TX + 3000, 'ABORT').catch(() => null);
      check(f.abort && !f.abort.ptt && f.abort.at >= s1 && f.abort.at - s1 <= 150,
        `ABORT ${f.abort ? `${f.abort.at - s1} ms after Force, ${f.abort.at - offAt} ms after our PTT OFF` : 'never'} (wanted at once: the peer not heard)`);
    } finally { await fakeDone(f); }
  });

  await scenario('force-guard-heard', 'force 580 ms after our PTT OFF, the peer heard 1.6 s before: ABORT only STOP_AFTER_OWN_TX_MS after that PTT OFF', async () => {
    const f = await fakeStation();
    await fakeLink(f);
    try {
      f.answerDisconnect = false;
      await disconnect(FX);
      await sleep(200);
      peerSn(f);
      const snAt = Date.now();
      await sleep(200);
      f.pttOn();
      await sleep(800);
      f.pttOff();
      const offAt = Date.now();
      await sleepUntil(offAt + 580);
      const r = await force(FX);
      check(r.status === 200 && r.json && r.json.mode === 'force', `force: ${res(r)}`);
      await waitFor(() => f.abort, LT.AFTER_TX + 3000, 'ABORT').catch(() => null);
      check(f.abort && !f.abort.ptt && f.abort.at - offAt >= LT.AFTER_TX - 100 && f.abort.at - offAt <= LT.AFTER_TX + 400,
        `ABORT ${f.abort ? `${f.abort.at - offAt} ms after our PTT OFF, the peer heard ${offAt - snAt} ms before it` : 'never'} (wanted ${LT.AFTER_TX}: the guard)`);
    } finally { await fakeDone(f); }
  });

  await scenario('force-no-sn-guard', 'the modem reconnected, no SN on it (stock VardeFM): force 580 ms after our PTT OFF: ABORT only STOP_AFTER_OWN_TX_MS after it', async () => {
    const f = await fakeStation();
    f.kick(); // a new modem connection: no SN line on it
    await waitFor(() => !online(FX), 5000, 'N0LNK offline');
    await waitFor(() => online(FX) && FX.state.modem.name === 'VardeFM', 20000, 'N0LNK back on VardeFM');
    await sleep(1500);
    await fakeLink(f);
    try {
      f.answerDisconnect = false;
      await disconnect(FX);
      await sleep(200);
      f.pttOn();
      await sleep(800);
      f.pttOff();
      const offAt = Date.now();
      await sleepUntil(offAt + 580);
      const r = await force(FX);
      check(r.status === 200 && r.json && r.json.mode === 'force', `force: ${res(r)}`);
      await waitFor(() => f.abort, LT.AFTER_TX + 3000, 'ABORT').catch(() => null);
      check(f.abort && !f.abort.ptt && f.abort.at - offAt >= LT.AFTER_TX - 100 && f.abort.at - offAt <= LT.AFTER_TX + 400,
        `ABORT ${f.abort ? `${f.abort.at - offAt} ms after our PTT OFF` : 'never'} (wanted ${LT.AFTER_TX}: no SN on this modem connection, the guard)`);
    } finally { await fakeDone(f); }
  });

  await scenario('call-after-abort', 'a live link aborted (Force), a call 1 s later, the modem\'s Disc repeats for 8 s: no ABORT before 24 s + the rest of the abort wait; then ABORT, "No answer"', async () => {
    const f = await fakeStation();
    await fakeLink(f);
    try {
      const ab = await abortLive(f);
      await sleepUntil(ab + 1000);
      const c0 = await callNow(f);
      await discBursts(f, 8000);
      await checkCallTimeout(f, c0, CALL_MS[0] + (ab + AW.DIRECT - c0), '24 s + the abort wait left at CONNECT');
    } finally { await fakeDone(f); }
  });

  await scenario('call-after-abort-cancel', 'Cancel call during that wait: ABORT at once, "Call to K1PER cancelled", no later ABORT', async () => {
    const f = await fakeStation();
    await fakeLink(f);
    try {
      const ab = await abortLive(f);
      await sleepUntil(ab + 1000);
      const c0 = await callNow(f);
      await sleep(2000);
      const s1 = Date.now();
      const r = await api(FX, 'POST', '/api/call/cancel', {});
      check(r.status === 200, `cancel call: ${res(r)}`);
      await waitFor(() => abortLines(f, s1).length, 2000, 'ABORT').catch(() => null);
      const a = abortLines(f, s1)[0];
      check(a && a.at - s1 <= 300, `ABORT ${a ? `${a.at - s1} ms` : 'never'} after Cancel call (wanted at once)`);
      await waitFor(() => idle(FX), 5000, 'N0LNK idle').catch(() => null);
      check(logsSince(FX, s1, /^Call to K1PER cancelled$/).length === 1, `log: ${fmtLines(logsSince(FX, s1))}`);
      await sleepUntil(c0 + CALL_MS[0] + (ab + AW.DIRECT - c0) + 1000);
      check(abortLines(f, s1).length === 1, `no later ABORT (${abortLines(f, s1).length} in all)`);
    } finally { await fakeDone(f); }
  });

  await scenario('call-no-recent-abort', 'a) the abort wait over; b) only a call aborted (no live link): the call times out at 24 s, as before', async () => {
    const f = await fakeStation();
    await fakeLink(f);
    try {
      // a) a call after the abort wait has run out
      const ab = await abortLive(f);
      await sleepUntil(ab + AW.DIRECT + 500);
      let c0 = await callNow(f);
      await checkCallTimeout(f, c0, CALL_MS[0], 'a) the abort wait over: 24 s');
      await sleep(2500);
      // b) a call cancelled (ABORT while calling, no Disc exchange), then a call at once
      await callNow(f);
      await sleep(1000);
      await api(FX, 'POST', '/api/call/cancel', {});
      await waitFor(() => idle(FX), 5000, 'N0LNK idle');
      await sleep(1500); // the cancelled call's DISCONNECTED first (it would end the next call)
      c0 = await callNow(f);
      await checkCallTimeout(f, c0, CALL_MS[0], 'b) no live link aborted: 24 s');
    } finally { await fakeDone(f); }
  });

  await scenario('queue-after-abort', 'a live link aborted, then our file queued for K1PER: the queue calls 2 s after the ABORT; its timeout 24 s + the rest of the abort wait, "No answer"', async () => {
    const f = await fakeStation();
    await fakeLink(f);
    const name = 'queued-after-abort.bin';
    try {
      const ab = await abortLive(f);
      const n = f.connects.length;
      const r = await sendFileRaw(FX, name, noise(2000, 23), 'K1PER');
      check(r.status === 200, `sendfile to K1PER: ${res(r)}`);
      await waitFor(() => f.connects.length > n, 8000, 'the queue\'s CONNECT');
      const c0 = f.connects[f.connects.length - 1].at;
      check(c0 - ab >= 1900 && c0 - ab <= 4000, `the queue called ${secs(c0 - ab)} after the ABORT (ABORT_SETTLE_MS 2 s)`);
      await checkCallTimeout(f, c0, CALL_MS[0] + (ab + AW.DIRECT - c0), '24 s + the abort wait left at CONNECT');
    } finally {
      const row = rowOf(FX, name);
      if (row) await api(FX, 'POST', '/api/relay/cancel', { id: row.id }).catch(() => null);
      await fakeDone(f);
    }
  });

  await scenario('via-after-abort', 'a 1-Via link aborted, a 1-Via call 1 s later: no ABORT before 47 s + the rest of its abort wait', async () => {
    const f = await fakeStation();
    await waitFor(() => idle(FX), 15000, 'N0LNK idle');
    await sleep(2500);
    f.reset();
    try {
      await callNow(f, ['W1DIG']);
      f.connected(FX.call, 'K1PER');
      await waitFor(() => connectedTo(FX, 'K1PER'), 3000, 'N0LNK connected');
      check((FX.state.route || []).join(',') === 'W1DIG', `route ${JSON.stringify(FX.state.route)}`);
      await sleep(800);
      const ab = await abortLive(f);
      await sleepUntil(ab + 1000);
      const c0 = await callNow(f, ['W1DIG']);
      await checkCallTimeout(f, c0, CALL_MS[1] + (ab + AW.VIA1 - c0), '47 s + the 1-Via abort wait left at CONNECT');
    } finally { await fakeDone(f); }
  });

  await scenario('via2-after-abort', 'a 2-Via link aborted, a 2-Via call 1 s later: no ABORT before 71 s + the rest of its abort wait', async () => {
    const f = await fakeStation();
    await waitFor(() => idle(FX), 15000, 'N0LNK idle');
    await sleep(2500);
    f.reset();
    try {
      await callNow(f, ['W1DIG', 'W2DIG']);
      f.connected(FX.call, 'K1PER');
      await waitFor(() => connectedTo(FX, 'K1PER'), 3000, 'N0LNK connected');
      check((FX.state.route || []).join(',') === 'W1DIG,W2DIG', `route ${JSON.stringify(FX.state.route)}`);
      await sleep(800);
      const ab = await abortLive(f);
      await sleepUntil(ab + 1000);
      const c0 = await callNow(f, ['W1DIG', 'W2DIG']);
      await checkCallTimeout(f, c0, CALL_MS[2] + (ab + AW.VIA2 - c0), '71 s + the 2-Via abort wait left at CONNECT');
    } finally { await fakeDone(f); }
  });

  await scenario('incoming-abort', 'K1PER called us (route unknown), we abort (Force), a direct call 1 s later: 24 s + the rest of the 2-Via wait (the worst case)', async () => {
    const f = await fakeStation();
    await waitFor(() => idle(FX), 15000, 'N0LNK idle');
    await sleep(2500);
    f.reset();
    try {
      f.linked = true;
      f.say(`CONNECTED K1PER ${FX.call} NARROW`);
      await waitFor(() => connectedTo(FX, 'K1PER'), 3000, 'N0LNK connected (incoming)');
      check(!(FX.state.route || []).length, `route ${JSON.stringify(FX.state.route)} (not known)`);
      await sleep(800);
      const ab = await abortLive(f);
      await sleepUntil(ab + 1000);
      const c0 = await callNow(f);
      await checkCallTimeout(f, c0, CALL_MS[0] + (ab + AW.VIA2 - c0), '24 s + the 2-Via abort wait left at CONNECT');
    } finally { await fakeDone(f); }
  });

  await scenario('drain-abort', 'the queue\'s call ends (DISCONNECTED), Cancel in the drain (ABORT, no Disc exchange): a call 3 s later times out at 24 s', async () => {
    const f = await fakeStation();
    await waitFor(() => idle(FX), 15000, 'N0LNK idle');
    await sleep(2500);
    f.reset();
    const name = 'drain-abort.bin';
    try {
      const r = await sendFileRaw(FX, name, noise(2000, 29), 'K1PER');
      check(r.status === 200, `sendfile to K1PER: ${res(r)}`);
      await waitFor(() => f.calling, 8000, 'the queue\'s CONNECT');
      await sleep(1000);
      f.calling = false;
      f.say('DISCONNECTED');
      await waitFor(() => FX.state.session === 'disconnecting', 400, 'draining').catch(() => null);
      const s1 = Date.now();
      const row = rowOf(FX, name);
      const c = await api(FX, 'POST', '/api/relay/cancel', { id: row && row.id });
      check(c.status === 200, `cancel in the drain: ${res(c)}`);
      check(abortLines(f, s1).length === 1, `ABORT for the cancel (${abortLines(f, s1).length})`);
      await waitFor(() => idle(FX), 5000, 'N0LNK idle');
      await sleepUntil(s1 + 3000);
      const c0 = await callNow(f);
      await checkCallTimeout(f, c0, CALL_MS[0], 'no live link aborted: 24 s');
    } finally {
      const row = rowOf(FX, name);
      if (row) await api(FX, 'POST', '/api/relay/cancel', { id: row.id }).catch(() => null);
      await fakeDone(f);
    }
  });

  await scenario('drain-nothing', 'the drain after DISCONNECTED: closing \'drain\'; force, file stop, cancel call: 409, nothing sent', async () => {
    const f = await fakeStation();
    await fakeLink(f);
    const s0 = Date.now();
    f.down();
    await waitFor(() => FX.state.closing && FX.state.closing.mode === 'drain', 400, 'closing drain').catch(() => null);
    check(FX.state.closing && FX.state.closing.mode === 'drain', `closing: ${JSON.stringify(FX.state.closing)}`);
    const a = await force(FX); const b = await fileStop(FX, 'x'); const c = await cancelCall(FX);
    check(a.status === 409 && b.status === 409 && c.status === 409, `force ${res(a)}; file stop ${res(b)}; cancel call ${res(c)}`);
    await waitFor(() => idle(FX), 3000, 'idle').catch(() => null);
    check(!f.count(/^(ABORT|DISCONNECT)$/, s0), `sent: ${f.lines.filter((x) => x.at >= s0).map((x) => x.l).join(', ') || 'nothing'}`);
  });

  await scenario('abort-compat', '/api/abort as before: {ok:true}; DISCONNECT when idle; a 2nd one with our PTT on: ABORT at once', async () => {
    const f = await fakeStation();
    await fakeLink(f);
    try {
      let s0 = Date.now();
      const r = await legacyStop(FX);
      check(r.status === 200 && r.txt === '{"ok":true}', `POST /api/abort: ${res(r)}`);
      await waitFor(() => idle(FX), 5000, 'idle');
      check(discsSince(f, s0) === 1 && !f.abort, `DISCONNECT ${discsSince(f, s0)}, ABORT ${f.abort ? 1 : 0}`);
      await fakeLink(f);
      f.answerDisconnect = false;
      s0 = Date.now();
      await legacyStop(FX);
      await sleep(200);
      f.pttOn();
      await sleep(100);
      const s1 = Date.now();
      await legacyStop(FX);
      await waitFor(() => f.abort, 1000, 'ABORT').catch(() => null);
      check(f.abort && f.abort.ptt && f.abort.at - s1 <= 150, `2nd /api/abort: ABORT ${secs(f.abort && f.abort.at - s1)} after it, PTT ${f.abort && f.abort.ptt ? 'on' : 'off'} (forced, as before)`);
      f.pttOff();
    } finally { await fakeDone(f); }
  });

  if (fakeNames.some(want)) await stopOrtoo(FX);

  // ---- mock-net: a relay hand-off ----
  await scenario('file-stop-relay', 'W6ABC relaying N3LO\'s file to K6DEF: its row\'s Stop: ABORT, no DISCONNECT, back in the queue', async () => {
    const mockLog = [];
    const cmdLog = [];
    const mock = startMockNet({
      control: 0, rate: 4000, airScale: 0.25,
      stations: { N3LO: A.port, W6ABC: B.port, K6DEF: D.port },
      hear: [['N3LO', 'W6ABC'], ['W6ABC', 'K6DEF']],
    }, { quiet: true });
    mock.events.on('log', (line) => {
      mockLog.push(line);
      const m = /^\+\s*[\d.]+ s {2}(\S+)\s+> (.*)$/.exec(line);
      if (m) cmdLog.push({ at: Date.now(), call: m[1], l: m[2].trim() });
    });
    try {
      for (const st of [A, B, D]) startOrtoo(st);
      await waitFor(() => [A, B, D].every(online), 20000, 'Ortoo servers online');
      await sleep(1500);
      const name = 'relayed.bin';
      const r = await sendFileRaw(A, name, noise(150000, 41), 'K6DEF', ['W6ABC']);
      check(r.status === 200, `N3LO sendfile to K6DEF via W6ABC: ${res(r)}`);
      const t = await waitFor(() => B.state.session === 'connected' && B.state.peer === 'K6DEF'
        && (B.state.transfers || []).find((x) => x.direction === 'tx' && x.done > 0), 120000, 'W6ABC sending it to K6DEF');
      const row = B.rows.get(t.deliveryId);
      check(row && row.dir === 'relay', `W6ABC's row: ${row && `${row.dir} ${row.status}`}`);
      const s0 = Date.now();
      const s = await fileStop(B, t.deliveryId);
      check(s.status === 200 && s.json && s.json.mode === 'gap', `POST /api/file/stop on W6ABC: ${res(s)}`);
      await waitFor(() => B.state.session === 'idle', 15000, 'W6ABC idle');
      const sent = cmdLog.filter((c) => c.call === 'W6ABC' && c.at >= s0 && /^(ABORT|DISCONNECT)$/.test(c.l)).map((c) => c.l);
      check(sent.join(',') === 'ABORT', `W6ABC sent: ${sent.join(', ') || 'nothing'}`);
      await waitFor(() => (B.rows.get(t.deliveryId) || {}).status === 'rqueued', 5000, 'back in the queue').catch(() => null);
      const after = B.rows.get(t.deliveryId);
      check(after && after.status === 'rqueued', `W6ABC's row after: ${after && `${after.status} "${after.text}"`}`);
      for (const st of [A, B]) for (const d of st.rows.values()) if (['queued', 'rqueued'].includes(d.status)) await post(st, '/api/relay/cancel', { id: d.id }).catch(() => {});
    } finally {
      await Promise.all([A, B, D].map(stopOrtoo));
      mock.stop();
      fs.writeFileSync(path.join(workdir, 'mock-net.log'), `${mockLog.join('\n')}\n`);
    }
  });

  // ---- VARA FM: each action as today's matching one ----
  await scenario('vara-actions', 'VARA FM: cancel call / file stop / force / Disconnect send what Stop / Disconnect sent at 7f47821', async () => {
    const git = (...a) => execFileSync('git', a, { cwd: REPO, encoding: 'utf8' }).trim();
    const dir = path.join(workdir, `baseline-${BASELINE_REV}`);
    for (const fl of git('ls-tree', '-r', '--name-only', BASELINE_REV).split('\n').filter(Boolean)) {
      if (!/^(server\.js|deliveries\.js|relay-store\.js|form-loader\.js|package\.json|settings\.default\.json|public\/|forms\/)/.test(fl)) continue;
      const to = path.join(dir, fl);
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.writeFileSync(to, execFileSync('git', ['show', `${BASELINE_REV}:${fl}`], { cwd: REPO }));
    }
    const f = fakeVara(VNEW.port);
    // now: true = the new actions; false = what today's page sends for the same press.
    const runOnce = async (st, serverJs, now) => {
      f.reset();
      startOrtoo(st, serverJs);
      await waitFor(() => online(st), 20000, `${st.name} online`);
      await sleep(1500);
      const answers = [];
      // The paths differ by design (new action vs today's); the answers' status codes must not.
      const step = async (p, body) => { const r = await api(st, 'POST', p, body); answers.push(r.status); return r; };
      const settleIdle = async () => { await waitFor(() => idle(st), 3000, 'idle').catch(() => null); await sleep(2500); };
      const linked = async () => {
        await step('/api/connect', { callsign: 'K1ABC' });
        await waitFor(() => f.calling, 3000, 'CONNECT');
        f.calling = false; f.linked = true;
        f.say('CONNECTED V0ARA K1ABC NARROW');
        await waitFor(() => st.state.session === 'connected', 3000, 'connected');
        await sleep(500);
      };
      const idOf = (dir) => { const t = (st.state.transfers || []).find((x) => x.direction === dir); return t && t.deliveryId; };
      let timedOut = null;
      // calling: Cancel call | Stop
      await step('/api/connect', { callsign: 'K1ABC' });
      await waitFor(() => f.calling, 3000, 'CONNECT');
      await sleep(500);
      await step(now ? '/api/call/cancel' : '/api/abort', {});
      await settleIdle();
      // connected, idle: Disconnect | the dialog's Disconnect
      await linked();
      await step('/api/disconnect', {});
      await settleIdle();
      // Disconnect twice, the modem not answering, then force | Stop
      await linked();
      f.ignoreDisconnect = true;
      await step('/api/disconnect', {});
      await sleep(VMAX + 600);
      if (now) timedOut = st.state.closing;
      await step('/api/disconnect', {});
      await sleep(300);
      await step(now ? '/api/disconnect' : '/api/abort', now ? { force: true } : {});
      f.ignoreDisconnect = false;
      await settleIdle();
      // data queued, BUSY: force | Stop
      await linked();
      await step('/api/send', { text: 'queued text' });
      f.say('BUFFER 500');
      f.say('BUSY ON');
      await sleep(300);
      await step(now ? '/api/disconnect' : '/api/abort', now ? { force: true } : {});
      f.say('BUSY OFF');
      await settleIdle();
      // sending a file: its Stop | Stop
      await linked();
      await sendFileRaw(st, 'vara-out.bin', noise(3000, 3));
      f.say('BUFFER 2000');
      f.say('BUSY ON');
      await sleep(300);
      await step(now ? '/api/file/stop' : '/api/abort', now ? { id: idOf('tx') } : {});
      f.say('BUSY OFF');
      await settleIdle();
      // receiving a file: its Stop | Stop
      await linked();
      f.sendData(Buffer.concat([Buffer.from('5000#', 'latin1'), noise(1200, 5)]));
      await waitFor(() => st.state.transfer && st.state.transfer.direction === 'rx', 3000, 'receiving').catch(() => null);
      await sleep(200);
      const rxRowId = idOf('rx') || ([...st.rows.values()].filter((x) => x.dir === 'rx').pop() || {}).id;
      await step(now ? '/api/file/stop' : '/api/abort', now ? { id: idOf('rx') } : {});
      await settleIdle();
      // a live link aborted (force | Stop), a call right after it, then Cancel call | Stop
      await linked();
      await step(now ? '/api/disconnect' : '/api/abort', now ? { force: true } : {});
      await waitFor(() => idle(st), 3000, 'idle').catch(() => null);
      await sleep(1500); // the ABORT's DISCONNECTED first (it would end the call)
      await step('/api/connect', { callsign: 'K1ABC' });
      await waitFor(() => f.calling, 3000, 'CONNECT').catch(() => null);
      await sleep(500);
      await step(now ? '/api/call/cancel' : '/api/abort', {});
      await settleIdle();
      await sleep(500);
      const rxRow = st.rows.get(rxRowId) || {};
      const rec = {
        rxRow: `${rxRow.status} "${rxRow.text}" (${rxRow.tone})`,
        cmd: f.lines.map((x) => x.l),
        data: Buffer.concat(f.data).toString('hex'),
        log: st.logs.filter((l) => l.kind !== 'sys' || !/KISS/.test(l.text)).map((l) => `${l.kind}${l.tone ? `/${l.tone}` : ''}: ${l.text}`),
        answers,
        timedOut,
      };
      await stopOrtoo(st);
      f.kick();
      await sleep(500);
      return rec;
    };
    try {
      const a = await runOnce(VOLD, path.join(dir, 'server.js'), false);
      const b = await runOnce(VNEW, SERVER_JS, true);
      for (const k of ['cmd', 'data', 'log', 'answers']) {
        const same = JSON.stringify(a[k]) === JSON.stringify(b[k]);
        check(same, `${k}: ${same ? `identical (${Array.isArray(a[k]) ? `${a[k].length} entries` : `${a[k].length} chars`})` : `differ\n      before: ${JSON.stringify(a[k])}\n      now:    ${JSON.stringify(b[k])}`}`);
      }
      check(a.rxRow === 'incomplete "✗ Incomplete, discarded" (fail)' && b.rxRow === 'stoppedbyyou "Stopped by you" (warn)',
        `the received file's row after its Stop: before ${a.rxRow}, now ${b.rxRow}`);
      check(b.timedOut && b.timedOut.mode === 'disconnect' && b.timedOut.timedOut === true,
        `Disconnect unanswered ${secs(VMAX + 600)}: closing ${JSON.stringify(b.timedOut)} (only the label; nothing sent)`);
    } finally { f.stop(); }
  });
}

async function main() {
  let fatal = null;
  try { await run(); } catch (err) { fatal = err; }
  finished = true;
  await Promise.all([FX, A, B, D, VNEW, VOLD].map(stopOrtoo));
  if (fv) fv.stop();
  console.log('');
  for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name.padEnd(20)} ${r.title}  (${r.secs} s)`);
  if (fatal) console.log(`ERROR ${fatal.stack}`);
  const passed = results.filter((r) => r.ok).length;
  console.log(`\n${passed} passed, ${results.length - passed} failed (of ${results.length})${!fatal && passed === results.length ? ' - ALL PASS' : ''}`);
  console.log(`logs: ${workdir}`);
  process.exit(!fatal && passed === results.length ? 0 : 1);
}
main();
