// peerstop-test.js — what happens to a file in flight when a VardeFM link ends:
// our own Stop, the peer's Stop (its Disc mid-transfer), or a link really lost.
// VARA FM unchanged.
//
// VardeFM (scripted fake modem, fake-modems.js; the peer is K1PER; timing from
// the on-air logs of 13 Nov, Go Box N3LO-4 / Beelink N3LO-5):
//   stop-queued       our Stop while sending a queued file: "✗ Cancelled", never
//                     "awaiting", log "<file>: cancelled (Stop)"; parked: no call
//                     by itself; Retry now calls K1PER again
//   stop-direct       our Stop while sending a file on the link: the same, and no
//                     "sent (…), waiting for confirmation" line; Retry now calls
//                     K1PER and sends the same file frame again
//   peer-stop-queued  the peer's Disc mid-transfer (SN, our DiscAck PTT +0.2 s
//                     ~0.62 s, DISCONNECTED +3 ms): "Stopped by K1PER" (amber),
//                     log "<file>: stopped by K1PER (about x of y KB acknowledged);
//                     not retried. Retry now is in Deliveries."; parked; Retry now
//   peer-stop-direct  ... on a file sent on the link; Retry now re-sends it
//   peer-stop-gobox   peer-stop-queued on a Go Box (its own BUSY around each PTT)
//   peer-stop-start   the peer's Disc before any ACK, our BUFFER still counting
//                     the link's hello: "0 of N bytes acknowledged", never -11
//   lost-queued       retries out mid-transfer (DISCONNECTED 1.2 s after our PTT
//                     OFF, no SN): retried and counted as today ("link
//                     disconnected; next try at …"), never "awaiting"
//   lost-direct       ... on the link: "✗ Not completed: link lost", no "sent,
//                     waiting" line, no "? no confirmation"
//   own-disconnect    a file fully ACKed (BUFFER 0 while connected), then our
//                     Disconnect: it waits for the file's ACK (stop-ui-proposal-v2
//                     Q4); none comes: "? No confirmation" at CONFIRM_TIMEOUT_MS,
//                     then the DISCONNECT, answered SN + DISCONNECTED with no PTT;
//                     never "Stopped by"
//   own-disconnect-unanswered  our Disconnect, the peer unheard over 20 s, our
//                     modem gives up 1.2 s after its last burst: "link end: ours,
//                     unanswered (…)" in the debug log (11-30 T8)
//   acked-delivered   fully ACKed and confirmed, then the peer's Disc: "✓ Delivered"
//                     stays, not "Stopped by", no call; debug "link end: peer
//                     (K1PER); no file going", not "lost"
//   acked-noconfirm   fully ACKed, not confirmed, then the peer's Disc: today's
//                     "? No confirmation (link lost)", not "Stopped by"
//   relayed           a file we relay for K1ORG, stopped by K1PER: undeliverable at
//                     once ("stopped by K1PER"), the notice goes back to K1ORG (we
//                     call K1ORG), K1PER isn't called again
//   stop-relayed      our Stop on a file we relay for K1ORG: retried as before, log
//                     "<file> (relay for K1ORG): stopped; next try at …. Cancel it
//                     in Deliveries to drop it.", no notice back
//   max-age           a parked (Stopped by) file still goes undeliverable after
//                     QUEUE_MAX_AGE_MS (ORTOO_TIME_SCALE 0.0005: 10.8 s), the
//                     reason "(1 call, sent once, none counted; stopped by K1PER)"
//   max-age-cancelled a parked Cancelled file (our Stop) at QUEUE_MAX_AGE_MS: only
//                     taken out of the queue; the row stays "✗ Cancelled" (no Retry
//                     now), no undeliverable line, nothing over the air
//   parked-restart   a Cancelled (our Stop, queued) and two Stopped by (queued, on
//                     the link) rows, then Ortoo restarted on the same
//                     relay-queue.json: no call by itself, the rows unchanged, Retry
//                     now on all three (Cancel too on the Stopped ones), Retry works
//   parked-cancel     Cancel on a Stopped by row (queued, on the link): taken out,
//                     "✗ Cancelled", log "<file>: cancelled", no call, Retry now 409
//   peer-stop-via     Send File Via R1VIA, stopped by R1VIA: "Stopped by R1VIA";
//                     Retry now calls R1VIA, the same FWD (msgid, path) and frame
//   peer-stop-digi    Connect Via R1DIG (CONNECT … VIA, nativeVia), the file on that
//                     link stopped by K1PER: "Stopped by K1PER"; Retry now calls
//                     "CONNECT … K1PER VIA R1DIG" and re-sends the frame
//   ui                the page: header "… · Cancelled 1 · Stopped 1 · …", neither
//                     counted under ✗ or ?, Retry now on both rows (headless Edge;
//                     each Edge is ended with every msedge.exe it started, by
//                     snapshot (tools/edge.js), and checked gone; no other
//                     Edge is touched)
// VARA FM (fake modem):
//   vara-same         a file on the link ended by our Stop, by the Disc pattern,
//                     by the retries-out pattern, and after its BUFFER 0: the same
//                     command / data bytes, log lines, API answers and rows as
//                     server.js at c798c10
//
//   node tools/peerstop-test.js [workdir] [--only name,name]
//
// Scratch ports only: fake VardeFM 9780/9781 (N0PST, Beelink), 9790/9791 (N0GST,
// Go Box), 9800/9801 (N0MAX); fake VARA FM 9810/9811; dead KISS port 9759; Ortoo
// HTTP 3318-3322; CDP 9212, 9222, … (one per page opened). Each scenario runs on a fresh Ortoo (its own
// settings, Deliveries and queue). Your settings.json is never touched.

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const zlib = require('zlib');
const { spawn, execFileSync } = require('child_process');
const { fakeVara, fakeVarde, sleep } = require('./fake-modems');
const { EDGE, launchEdge } = require('./edge');

const REPO = path.join(__dirname, '..');
const SERVER_JS = path.join(REPO, 'server.js');
const BASELINE_REV = 'c798c10'; // server.js before this change (VARA FM reference)
const DEAD_KISS = 9759;
const CDP = 9212;
const P = { call: 'N0PST', port: 9780, http: 3318, goBox: false, scale: '0.01' };
const G = { call: 'N0GST', port: 9790, http: 3319, goBox: true, scale: '0.01' };
const M = { call: 'N0MAX', port: 9800, http: 3320, goBox: false, scale: '0.0005' };
const VNEW = { call: 'V0ARA', name: 'V0ARA-now', port: 9810, http: 3321, scale: '1' };
const VOLD = { call: 'V0ARA', name: 'V0ARA-before', port: 9810, http: 3322, scale: '1' };
const PEER = 'K1PER';

const args = process.argv.slice(2);
const onlyArg = args.indexOf('--only');
const only = onlyArg !== -1 ? args[onlyArg + 1].split(',') : null;
const want = (n) => !only || only.includes(n);
const workdir = args.find((a, i) => !a.startsWith('--') && args[i - 1] !== '--only')
  || fs.mkdtempSync(path.join(os.tmpdir(), 'ortoo-peerstop-'));

const t0 = Date.now();
const out = (...p) => console.log(`[${String(((Date.now() - t0) / 1000).toFixed(1)).padStart(6)} s]`, ...p);

function noise(n, seed = 1) {
  const b = Buffer.alloc(n);
  let x = seed * 2654435761 >>> 0;
  for (let i = 0; i < n; i++) { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; b[i] = x & 0xff; }
  return b;
}
// The file frame as Ortoo puts it on the air (server.js encodeFileFrame).
function fileFrame(name, data) {
  const payload = zlib.deflateRawSync(Buffer.concat([Buffer.from(`${name}#`, 'utf8'), data]));
  return Buffer.concat([Buffer.from(`${payload.length}#`, 'latin1'), payload]);
}

// ----------------------------------------------------------------- Ortoo --

let finished = false;
const fakes = {}; // port -> fake modem
function startOrtoo(st, sub, serverJs = SERVER_JS) {
  st.dir = path.join(workdir, st.name || st.call, sub);
  st.files = path.join(st.dir, 'files');
  fs.mkdirSync(st.files, { recursive: true });
  st.settingsPath = path.join(st.dir, 'settings.json');
  fs.writeFileSync(st.settingsPath, JSON.stringify({
    callsign: st.call, varaHost: '127.0.0.1', varaCmdPort: st.port, varaDataPort: st.port + 1,
    httpPort: st.http, listen: true, modem: 'auto', saveLog: false, autoDisconnectAfterFile: false,
    downloadDir: st.files, relayFiles: true, kissHost: '127.0.0.1', kissPort: DEAD_KISS, // never 8100
  }, null, 2));
  st.logs = [];
  st.rows = new Map();
  st.hist = new Map(); // delivery id -> statuses in order
  st.state = null;
  const o = fs.openSync(path.join(st.dir, 'server.out'), 'a');
  st.proc = spawn(process.execPath, [serverJs], {
    env: { ...process.env, ORTOO_SETTINGS: st.settingsPath, PORT: String(st.http), ORTOO_TIME_SCALE: st.scale },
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
      if (st.gen !== gen) return;
      buf += chunk;
      let i;
      while ((i = buf.indexOf('\n\n')) !== -1) {
        const block = buf.slice(0, i);
        buf = buf.slice(i + 2);
        const ev = /^event: (.*)$/m.exec(block);
        const data = /^data: (.*)$/m.exec(block);
        if (!ev || !data) continue;
        const d = JSON.parse(data[1]);
        const row = (e) => {
          st.rows.set(e.id, e);
          const h = st.hist.get(e.id) || [];
          if (h[h.length - 1] !== e.status) h.push(e.status);
          st.hist.set(e.id, h);
        };
        if (ev[1] === 'init') { st.state = d.state; for (const e of d.deliveries || []) row(e); }
        if (ev[1] === 'state') st.state = d;
        if (ev[1] === 'log') st.logs.push({ ...d, at: Date.now() });
        if (ev[1] === 'delivery') row(d);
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
const sendFileRaw = (st, name, data, to, vias = []) => api(st, 'POST', '/api/sendfile', data, {
  'Content-Type': 'application/octet-stream', 'X-Filename': encodeURIComponent(name), ...(to ? { 'X-To': to } : {}),
  ...Object.fromEntries(vias.map((v, i) => [`X-Via${i + 1}`, v])),
});
const stop = (st) => api(st, 'POST', '/api/abort', {});
const retryNow = (st, row) => api(st, 'POST', '/api/relay/retry', { id: row.id });
const logsSince = (st, since, re = /./) => st.logs.filter((l) => l.at >= since && re.test(l.text));
const idle = (st) => st.state && st.state.session === 'idle';
const online = (st) => !!st.state && st.state.vara === 'online' && !!st.state.modem;
const connectedTo = (st, peer) => st.state && st.state.session === 'connected' && st.state.peer === peer;
const fmtLines = (ls) => ls.map((l) => `"${l.text}"`).join(' | ');
const rowOf = (st, name, dir = 'tx') => [...st.rows.values()].find((e) => e.name === name && e.dir === dir) || null;
const histOf = (st, row) => (row ? st.hist.get(row.id) || [] : []);
const fmtRow = (st, row) => (row ? `"${row.text}" (${row.status}, tone ${row.tone}; went ${histOf(st, row).join(' > ')})` : 'no row');
const pttOns = (f) => f.events.filter((e) => e.kind === 'pttOn').length;
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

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

// A fresh Ortoo on this station's fake VardeFM, online, nothing in its lists.
async function fresh(st, sub) {
  await stopOrtoo(st);
  if (!fakes[st.port]) fakes[st.port] = fakeVarde(st.port, { goBox: st.goBox });
  const f = fakes[st.port];
  f.reset();
  Object.assign(f, { calling: false, linked: false });
  f.reset2();
  startOrtoo(st, sub);
  await waitFor(() => online(st) && st.state.modem.name === 'VardeFM', 20000, `${st.call} online on VardeFM`);
  await sleep(1500);
  return f;
}

// A file queued for K1PER while idle: Ortoo calls, the fake answers, the file
// sits in the modem buffer.
// vias: Send File's Via (store-and-forward): the call goes to the first one.
async function queueTo(st, f, name, data, { vias = [] } = {}) {
  const hop = vias[0] || PEER;
  f.holdBuffer = true;
  f.autoAnswer = new Set([hop]);
  const r = await sendFileRaw(st, name, data, PEER, vias);
  check(r.status === 200 && r.json && r.json.queued, `queued for ${PEER}${vias.length ? ` via ${vias.join(', ')}` : ''}: ${r.status} ${JSON.stringify(r.json)}`);
  await waitFor(() => connectedTo(st, hop), 15000, `${st.call} calls ${hop} and is connected`);
  f.autoAnswer = null;
  await waitFor(() => f.pending > 20000 && st.state.buffer > 0 && st.state.transfer, 8000, 'the file in the modem buffer');
}
// We call K1PER (vias: Connect's Via, CONNECT … VIA), then send a file on that link.
async function directTo(st, f, name, data, { vias = [] } = {}) {
  const r0 = await api(st, 'POST', '/api/connect', { callsign: PEER, via1: vias[0], via2: vias[1] });
  if (r0.status !== 200) throw new Error(`connect: ${r0.status} ${r0.json && r0.json.error}`);
  await waitFor(() => f.calling, 3000, 'CONNECT');
  f.connected(st.call, PEER);
  await waitFor(() => connectedTo(st, PEER), 3000, `${st.call} connected`);
  await sleep(800); // link-up chatter out of the way
  f.holdBuffer = true;
  const r = await sendFileRaw(st, name, data);
  check(r.status === 200 && r.json && !r.json.queued, `sent on the link: ${r.status} ${JSON.stringify(r.json)}`);
  await waitFor(() => f.pending > 20000 && st.state.buffer > 0, 5000, 'the file in the modem buffer');
}
// Our Stop during the transfer: ABORT on the SN of the peer's ACK (50c1136).
async function ourStop(st, f) {
  const script = f.txScript();
  await waitFor(() => pttOns(f) >= 2 && f.ptt, 15000, 'our 2nd data burst on the air');
  await sleep(300);
  await stop(st);
  await waitFor(() => f.abort, 8000, 'ABORT');
  await script;
  await waitFor(() => idle(st), 8000, `${st.call} idle`);
  await sleep(500);
}
// The station's debug lines from `since` on (text after the timestamp).
function debugLines(st, since) {
  let txt = '';
  try { txt = fs.readFileSync(path.join(st.dir, 'ortoo-debug.log'), 'utf8'); } catch { return []; }
  return txt.split(/\r?\n/).map((l) => /^\[([^\]]+)\] (.*)$/.exec(l)).filter((m) => m && Date.parse(m[1]) >= since).map((m) => m[2]);
}
async function afterEnd(st) {
  await waitFor(() => idle(st), 8000, `${st.call} idle`);
  await sleep(800);
}

const FALSE_SENT = /sent \(.*\), waiting for confirmation/;
function checkNoFalseSent(st, s0, row) {
  check(!logsSince(st, s0, FALSE_SENT).length, `no "sent (…), waiting for confirmation" line: ${fmtLines(logsSince(st, s0, FALSE_SENT)) || 'none'}`);
  check(row && !histOf(st, row).includes('awaiting'), `never "awaiting": ${fmtRow(st, row)}`);
}
// Parked: no call of its own over `ms` (retry delays here: 1.2 s, then 3 s; holdoff ≤ 3 s).
async function checkParked(st, f, since, ms = 7000) {
  await sleep(ms);
  const calls = f.connects.filter((c) => c.at >= since);
  check(!calls.length, `no call by itself within ${ms / 1000} s: ${calls.length ? calls.map((c) => `CONNECT ${c.peer} at +${((c.at - since) / 1000).toFixed(1)} s`).join(', ') : 'none'}`);
  check(!logsSince(st, since, /next try at/).length, `no "next try" line: ${fmtLines(logsSince(st, since, /next try at/)) || 'none'}`);
}
// Retry now on the row: Ortoo calls K1PER; with `frame`, it sends that frame again.
// hop: the station called; line: what its CONNECT must look like.
async function checkRetryNow(st, f, name, frame, { hop = PEER, line = null } = {}) {
  const row = rowOf(st, name);
  if (!row) { check(false, 'Retry now: no row'); return; }
  const s1 = Date.now();
  if (frame) { f.autoAnswer = new Set([hop]); f.holdBuffer = true; }
  const dataFrom = f.data.length;
  const r = await retryNow(st, row);
  check(r.status === 200, `Retry now: ${r.status} ${JSON.stringify(r.json)}`);
  const called = await waitFor(() => f.connects.find((c) => c.at >= s1), 8000, 'CONNECT').catch(() => null);
  const ok = called && called.peer === hop && (!line || line.test(called.l));
  check(ok, `Retry now calls ${hop}${line ? ` (${line.source})` : ''}: ${called ? `"${called.l}"` : 'no CONNECT'}`);
  if (!frame || !called) return;
  const sent = await waitFor(() => Buffer.concat(f.data.slice(dataFrom)).includes(frame), 8000, 'the frame again').catch(() => false);
  check(sent, `the same file frame (${frame.length} bytes) sent again: ${sent ? 'yes' : 'no'}`);
}

async function run() {
  const STOPPED = (name, by = PEER) => new RegExp(`^${esc(name)}: stopped by ${by} \\(about [\\d.]+ of [\\d.]+ KB acknowledged\\); not retried\\. Retry now is in Deliveries\\.$`);

  await scenario('stop-queued', 'our Stop while sending a queued file: Cancelled, parked, Retry now', async () => {
    const st = P; const f = await fresh(st, 'stop-queued');
    const name = 'stop-q.bin';
    await queueTo(st, f, name, noise(60000, 31));
    const s0 = Date.now();
    await ourStop(st, f);
    const row = rowOf(st, name);
    check(row && row.status === 'cancelled', `row: ${fmtRow(st, row)}`);
    check(logsSince(st, s0, new RegExp(`^${esc(name)}: cancelled \\(Stop\\)$`)).length === 1, `log: ${fmtLines(logsSince(st, s0))}`);
    checkNoFalseSent(st, s0, row);
    await checkParked(st, f, Date.now());
    await checkRetryNow(st, f, name);
  });

  await scenario('stop-direct', 'our Stop while sending a file on the link: Cancelled, no "sent" line; Retry now re-sends it', async () => {
    const st = P; const f = await fresh(st, 'stop-direct');
    const name = 'stop-d.bin'; const data = noise(60000, 32);
    await directTo(st, f, name, data);
    const s0 = Date.now();
    await ourStop(st, f);
    const row = rowOf(st, name);
    check(row && row.status === 'cancelled', `row: ${fmtRow(st, row)}`);
    check(logsSince(st, s0, new RegExp(`^${esc(name)}: cancelled \\(Stop\\)$`)).length === 1, `log: ${fmtLines(logsSince(st, s0))}`);
    checkNoFalseSent(st, s0, row);
    await checkParked(st, f, Date.now(), 4000);
    await checkRetryNow(st, f, name, fileFrame(name, data));
  });

  const peerStop = async (st, sub, name, how) => {
    const f = await fresh(st, sub);
    const data = noise(60000, 40 + sub.length);
    if (how === 'queued') await queueTo(st, f, name, data); else await directTo(st, f, name, data);
    await f.txScript({ quietAfter: 2 });
    const s0 = Date.now();
    await f.peerDisc();
    await afterEnd(st);
    const row = rowOf(st, name);
    check(row && row.status === 'stopped' && row.text === `Stopped by ${PEER}` && row.tone === 'warn', `row: ${fmtRow(st, row)} (wanted "Stopped by ${PEER}", warn)`);
    check(logsSince(st, s0, STOPPED(name)).length === 1, `log: ${fmtLines(logsSince(st, s0))}`);
    checkNoFalseSent(st, s0, row);
    await checkParked(st, f, Date.now());
    await checkRetryNow(st, f, name, how === 'direct' ? fileFrame(name, data) : null);
  };
  await scenario('peer-stop-queued', 'the peer stops our queued file mid-transfer: "Stopped by K1PER", parked, Retry now',
    () => peerStop(P, 'peer-stop-queued', 'peer-q.bin', 'queued'));
  await scenario('peer-stop-direct', 'the peer stops our file on the link mid-transfer: "Stopped by K1PER", Retry now re-sends it',
    () => peerStop(P, 'peer-stop-direct', 'peer-d.bin', 'direct'));
  await scenario('peer-stop-gobox', 'the same on a Go Box (its own BUSY around each PTT)',
    () => peerStop(G, 'peer-stop-gobox', 'peer-g.bin', 'queued'));

  // The first BUFFER holds the link's hello as well (12-02: "-11 of 13156 bytes
  // acknowledged"): stopped before anything is ACKed, the counts say 0, never below.
  await scenario('peer-stop-start', 'the peer stops our queued file before any ACK, its BUFFER still counting our hello: "0 of N bytes acknowledged", never negative', async () => {
    const st = P; const f = await fresh(st, 'peer-stop-start');
    const name = 'peer-s.bin'; const data = noise(30000, 61);
    await queueTo(st, f, name, data);
    const size = st.state.transfer && st.state.transfer.size;
    check(size && f.pending > size, `the BUFFER (${f.pending}) is above the file's ${size} bytes on the wire (our hello in it too)`);
    const s0 = Date.now();
    await f.peerDisc({ dataFirst: false });
    await afterEnd(st);
    let dbg = '';
    try { dbg = fs.readFileSync(path.join(st.dir, 'ortoo-debug.log'), 'utf8'); } catch { /* none */ }
    const ack = /"peer-s\.bin" not finished \((-?\d+) of (\d+) bytes acknowledged\)/.exec(dbg);
    check(ack && ack[1] === '0' && +ack[2] === size, `debug: ${ack ? ack[0] : '(no "not finished" line)'} (wanted 0 of ${size})`);
    check(logsSince(st, s0, new RegExp(`^${esc(name)}: stopped by ${PEER} \\(about 0\\.0 of `)).length === 1, `log: ${fmtLines(logsSince(st, s0))}`);
  });

  await scenario('lost-queued', 'retries out mid-transfer, queued file: retried and counted as today, never "awaiting"', async () => {
    const st = P; const f = await fresh(st, 'lost-queued');
    const name = 'lost-q.bin';
    await queueTo(st, f, name, noise(60000, 51));
    await f.txScript({ quietAfter: 2 });
    const s0 = Date.now();
    await f.retriesOut();
    await afterEnd(st);
    const row = rowOf(st, name);
    check(logsSince(st, s0, new RegExp(`^${esc(name)}: link disconnected; next try at `)).length === 1, `log: ${fmtLines(logsSince(st, s0))}`);
    check(row && row.status === 'queued', `row: ${fmtRow(st, row)}`);
    checkNoFalseSent(st, s0, row);
    const called = await waitFor(() => f.connects.some((c) => c.at >= s0 && c.peer === PEER), 8000, 'the retry').catch(() => false);
    check(called, `retried: ${called ? `CONNECT ${PEER}` : 'no call'}`);
    check(!logsSince(st, s0, /stopped by|cancelled/i).length, `not "stopped" or "cancelled": ${fmtLines(logsSince(st, s0, /stopped by|cancelled/i)) || 'none'}`);
  });

  await scenario('lost-direct', 'retries out mid-transfer, file on the link: "✗ Not completed: link lost", no false "sent"', async () => {
    const st = P; const f = await fresh(st, 'lost-direct');
    const name = 'lost-d.bin';
    await directTo(st, f, name, noise(60000, 52));
    await f.txScript({ quietAfter: 2 });
    const s0 = Date.now();
    await f.retriesOut();
    await afterEnd(st);
    const row = rowOf(st, name);
    check(row && row.status === 'notcompleted' && row.text === '✗ Not completed: link lost', `row: ${fmtRow(st, row)}`);
    checkNoFalseSent(st, s0, row);
    check(!logsSince(st, s0, /no confirmation/).length, `no "no confirmation" line: ${fmtLines(logsSince(st, s0, /no confirmation/)) || 'none'}`);
    check(!logsSince(st, s0, /stopped by|cancelled/i).length, `not "stopped" or "cancelled": ${fmtLines(logsSince(st, s0, /stopped by|cancelled/i)) || 'none'}`);
  });

  await scenario('own-disconnect', 'fully ACKed, then our Disconnect: waits for the ACK (30 s), "? No confirmation", then DISCONNECT; not "Stopped by"', async () => {
    const st = P; const f = await fresh(st, 'own-disconnect');
    const name = 'own-disc.bin';
    await directTo(st, f, name, noise(60000, 53));
    await f.txScript({ quietAfter: 2 });
    f.ackAll();
    await waitFor(() => (rowOf(st, name) || {}).status === 'awaiting', 3000, 'awaiting').catch(() => null);
    const s0 = Date.now();
    f.discReplySn = true;
    const r = await api(st, 'POST', '/api/disconnect', {});
    check(r.status === 200, `Disconnect: ${r.status}`);
    await sleep(1000);
    check(!f.disconnects.some((t) => t >= s0) && st.state.session === 'connected', `awaiting the ACK: no DISCONNECT yet (session ${st.state.session})`);
    await waitFor(() => f.disconnects.some((t) => t >= s0), 35000, 'the DISCONNECT after the confirmation timeout');
    await afterEnd(st);
    const row = rowOf(st, name);
    check(row && row.status === 'noconfirm', `row: ${fmtRow(st, row)}`);
    check(!logsSince(st, s0, /stopped by/i).length, `no "stopped by": ${fmtLines(logsSince(st, s0))}`);
  });

  // 11-30 T8: our DISCONNECT, the peer long unheard; our modem retries it and gives
  // up by itself (DISCONNECTED ~1.2 s after our PTT OFF): ours, and the debug line says unanswered.
  await scenario('own-disconnect-unanswered', 'our Disconnect, the peer unheard for over 20 s; the modem gives up 1.2 s after its last burst: "link end: ours, unanswered (…)"', async () => {
    const st = P; const f = await fresh(st, 'own-disconnect-unanswered');
    const r0 = await api(st, 'POST', '/api/connect', { callsign: PEER });
    if (r0.status !== 200) throw new Error(`connect: ${r0.status} ${r0.json && r0.json.error}`);
    await waitFor(() => f.calling, 3000, 'CONNECT');
    f.connected(st.call, PEER);
    await waitFor(() => connectedTo(st, PEER), 3000, `${st.call} connected`);
    await sleep(500);
    f.say('SN 12.0'); // the peer's last decode
    await sleep(21000);
    f.answerDisconnect = false;
    const s0 = Date.now();
    const r = await api(st, 'POST', '/api/disconnect', {});
    check(r.status === 200, `Disconnect: ${r.status}`);
    await waitFor(() => f.disconnects.some((t) => t >= s0), 3000, 'DISCONNECT');
    f.pttOn(); await sleep(1000); f.pttOff();   // our modem sends the Disc, unanswered
    await sleep(1200);
    f.down();                                   // and gives up
    await afterEnd(st);
    const end = debugLines(st, s0).find((l) => /^link end: /.test(l));
    check(end && /^link end: ours, unanswered \(the modem gave up: the peer unheard for 2\d\.\d s, DISCONNECTED 1\.\d s after our PTT OFF\)/.test(end), `debug: ${end || '(no "link end" line)'}`);
  });

  await scenario('acked-delivered', 'fully ACKed and confirmed, then the peer\'s Disc: "✓ Delivered" stays', async () => {
    const st = P; const f = await fresh(st, 'acked-delivered');
    const name = 'acked-ok.bin'; const data = noise(60000, 54);
    await directTo(st, f, name, data);
    await f.txScript({ quietAfter: 2 });
    f.ackAll();
    await sleep(300);
    f.sendChat(`\x01ACK ${zlib.crc32(data).toString(16).padStart(8, '0')} ${data.length} ${name}`);
    await waitFor(() => (rowOf(st, name) || {}).status === 'delivered', 5000, 'delivered').catch(() => null);
    await sleep(500);
    const s0 = Date.now();
    await f.peerDisc({ dataFirst: false });
    await afterEnd(st);
    const row = rowOf(st, name);
    check(row && row.status === 'delivered', `row: ${fmtRow(st, row)}`);
    check(!logsSince(st, s0, /stopped by/i).length, `no "stopped by": ${fmtLines(logsSince(st, s0))}`);
    // No file of ours going: the Disc pattern is still the peer's end, not "lost" (12-02 answerers).
    const end = debugLines(st, s0).find((l) => /^link end: /.test(l));
    check(end && /^link end: peer \(K1PER\); no file going;/.test(end), `debug: ${end || '(no "link end" line)'}`);
    await sleep(4000);
    check(!f.connects.some((c) => c.at >= s0), `no call: ${f.connects.filter((c) => c.at >= s0).length}`);
  });

  await scenario('acked-noconfirm', 'fully ACKed, no confirmation, then the peer\'s Disc: today\'s "? No confirmation (link lost)"', async () => {
    const st = P; const f = await fresh(st, 'acked-noconfirm');
    const name = 'acked-nc.bin';
    await directTo(st, f, name, noise(60000, 55));
    await f.txScript({ quietAfter: 2 });
    f.ackAll();
    await waitFor(() => (rowOf(st, name) || {}).status === 'awaiting', 3000, 'awaiting').catch(() => null);
    await sleep(500);
    const s0 = Date.now();
    await f.peerDisc({ dataFirst: false });
    await afterEnd(st);
    const row = rowOf(st, name);
    check(row && row.status === 'linklost' && row.text === '? No confirmation (link lost)', `row: ${fmtRow(st, row)}`);
    check(!logsSince(st, s0, /stopped by/i).length, `no "stopped by": ${fmtLines(logsSince(st, s0))}`);
  });

  // K1ORG calls us and hands over a file for K1PER, relayed by us; then we call
  // K1PER and the file sits in the modem buffer.
  const relayIn = async (st, f, name, data) => {
    f.connected('K1ORG', st.call);
    await waitFor(() => connectedTo(st, 'K1ORG'), 3000, 'K1ORG connected');
    await sleep(800);
    f.sendChat(`\x01FWD K1ORG_20261118T210000Z_abc123 K1ORG ${PEER} ${st.call}`);
    await sleep(100);
    f.sendData(fileFrame(name, data));
    await waitFor(() => (rowOf(st, name, 'relay') || {}).status === 'rqueued', 8000, 'the relayed file queued for K1PER');
    await sleep(500);
    f.holdBuffer = true;
    f.autoAnswer = new Set([PEER]);
    f.down(); // K1ORG hangs up (nothing of ours in flight)
    await waitFor(() => connectedTo(st, PEER), 15000, `${st.call} calls ${PEER}`);
    f.autoAnswer = null;
    await waitFor(() => f.pending > 20000 && st.state.transfer, 8000, 'the file in the modem buffer');
  };

  await scenario('relayed', 'a file we relay for K1ORG, stopped by K1PER: undeliverable at once, the notice goes back to K1ORG', async () => {
    const st = P; const f = await fresh(st, 'relayed');
    const name = 'relay-me.bin'; const data = noise(60000, 56);
    await relayIn(st, f, name, data);
    await f.txScript({ quietAfter: 2 });
    const s0 = Date.now();
    await f.peerDisc();
    await afterEnd(st);
    const row = rowOf(st, name, 'relay');
    // As any relayed undeliverable (relay-test unreachable): rfailed, then the same row carries the notice back.
    const h = histOf(st, row);
    check(row && h.includes('rfailed') && !h.slice(h.indexOf('rfailed')).includes('rsending') && /stopped by K1PER/.test(row.reason || '')
      && row.notice === 'und' && row.hop === 'K1ORG', `row: ${fmtRow(st, row)}, reason ${row && JSON.stringify(row.reason)}, notice ${row && row.notice} for ${row && row.hop}`);
    check(logsSince(st, s0, new RegExp(`^Relay: ${esc(name)} undeliverable \\(stopped by ${PEER}\\); notice goes back to K1ORG$`)).length === 1,
      `log: ${fmtLines(logsSince(st, s0))}`);
    const back = await waitFor(() => f.connects.some((c) => c.at >= s0 && c.peer === 'K1ORG'), 10000, 'CONNECT K1ORG').catch(() => false);
    check(back, `the notice goes back: ${back ? 'CONNECT K1ORG' : 'no call to K1ORG'}`);
    const again = f.connects.filter((c) => c.at >= s0 && c.peer === PEER);
    check(!again.length, `${PEER} not called again: ${again.length} CONNECT`);
  });

  await scenario('stop-relayed', 'our Stop on a file we relay for K1ORG: retried as before, the log line says so; no notice back', async () => {
    const st = P; const f = await fresh(st, 'stop-relayed');
    const name = 'relay-stop.bin';
    await relayIn(st, f, name, noise(60000, 79));
    const s0 = Date.now();
    await ourStop(st, f);
    const line = new RegExp(`^${esc(name)} \\(relay for K1ORG\\): stopped; next try at \\d{2}:\\d{2} \\(in \\d+ min\\)\\. Cancel it in Deliveries to drop it\\.$`);
    check(logsSince(st, s0, line).length === 1, `log: ${fmtLines(logsSince(st, s0))}`);
    check(!logsSince(st, s0, /link disconnected; next try/).length, `not the plain "link disconnected" retry line: ${fmtLines(logsSince(st, s0, /link disconnected/)) || 'none'}`);
    const row = rowOf(st, name, 'relay');
    check(row && row.status === 'rqueued' && !row.notice, `row: ${fmtRow(st, row)}`);
    const called = await waitFor(() => f.connects.find((c) => c.at >= s0), 8000, 'the retry').catch(() => null);
    check(called && called.peer === PEER, `retried: ${called ? `"${called.l}"` : 'no call'}`);
    check(!f.connects.some((c) => c.at >= s0 && c.peer === 'K1ORG') && !logsSince(st, s0, /undeliverable|notice/i).length,
      `no notice back to K1ORG: ${fmtLines(logsSince(st, s0, /undeliverable|notice/i)) || 'none'}`);
  });

  await scenario('max-age','a parked file still goes undeliverable after QUEUE_MAX_AGE_MS (10.8 s here)', async () => {
    const st = M; const f = await fresh(st, 'max-age');
    const name = 'max-age.bin';
    const q0 = Date.now();
    await queueTo(st, f, name, noise(60000, 57));
    await f.txScript({ quietAfter: 1 });
    await f.peerDisc();
    await afterEnd(st);
    const s0 = Date.now();
    const row1 = rowOf(st, name);
    check(row1 && row1.status === 'stopped', `${((s0 - q0) / 1000).toFixed(1)} s after queueing: ${fmtRow(st, row1)}`);
    await waitFor(() => (rowOf(st, name) || {}).status === 'undeliverable', Math.max(1000, q0 + 16000 - Date.now()), 'undeliverable').catch(() => null);
    const row = rowOf(st, name);
    check(row && row.status === 'undeliverable' && /not delivered within 6 h/.test(row.reason || ''), `${((Date.now() - q0) / 1000).toFixed(1)} s after queueing: ${fmtRow(st, row)}, reason ${row && JSON.stringify(row.reason)}`);
    // It was called and sent once: not "(0 attempts)" (12-02).
    check(row && /\(1 call, sent once, none counted; stopped by K1PER\)$/.test(row.reason || ''), `what it went through: ${row && JSON.stringify(row.reason)}`);
    check(!f.connects.some((c) => c.at >= s0), `no call meanwhile: ${f.connects.filter((c) => c.at >= s0).length}`);
  });

  // Restart this station's Ortoo on the same settings dir (relay-queue.json, Deliveries kept).
  const restart = async (st, sub) => {
    await stopOrtoo(st);
    startOrtoo(st, sub);
    await waitFor(() => online(st) && st.state.modem.name === 'VardeFM', 20000, `${st.call} online again`);
  };
  // What a row shows in the page: status class and text, and its buttons.
  const pageRow = (page, st, name) => {
    const r = rowOf(st, name);
    return page.eval(`(() => { const li = document.querySelector('li[data-id="${r ? r.id : ''}"]'); if (!li) return 'no row';
      const s = li.querySelector('.status'); const btn = (c) => { const b = li.querySelector(c); return b ? (b.disabled ? 'disabled' : 'enabled') : 'none'; };
      return s.className + ' "' + s.textContent + '" retry ' + btn('.dl-retry') + ' cancel ' + btn('.dl-cancel'); })()`);
  };
  const PARKED3 = 'pr-cancel.bin cancelled, pr-stopq.bin stopped, pr-stopd.bin stopped';

  await scenario('parked-restart', 'parked rows survive a restart: no call by itself, still Retry now', async () => {
    const st = P; const f = await fresh(st, 'parked-restart');
    await queueTo(st, f, 'pr-cancel.bin', noise(60000, 71));
    await ourStop(st, f);
    await sleep(1500);
    await queueTo(st, f, 'pr-stopq.bin', noise(60000, 72));
    await f.txScript({ quietAfter: 1 });
    await f.peerDisc();
    await afterEnd(st);
    await sleep(1500);
    await directTo(st, f, 'pr-stopd.bin', noise(60000, 73));
    await f.txScript({ quietAfter: 1 });
    await f.peerDisc();
    await afterEnd(st);
    const statuses = () => ['pr-cancel.bin', 'pr-stopq.bin', 'pr-stopd.bin'].map((n) => `${n} ${(rowOf(st, n) || {}).status}`).join(', ');
    check(statuses() === PARKED3, `before the restart: ${statuses()}`);
    const s0 = Date.now();
    await restart(st, 'parked-restart');
    await sleep(8000);
    const calls = f.connects.filter((c) => c.at >= s0);
    check(!calls.length, `no call within 8 s of the restart: ${calls.map((c) => `"${c.l}"`).join(', ') || 'none'}`);
    check(statuses() === PARKED3, `after the restart: ${statuses()}`);
    const page = await openEdge(st.http, 3);
    try {
      const c = await pageRow(page, st, 'pr-cancel.bin');
      check(/status tone-fail "✗ Cancelled" retry enabled cancel none$/.test(c), `pr-cancel.bin: ${c}`);
      for (const n of ['pr-stopq.bin', 'pr-stopd.bin']) {
        const t = await pageRow(page, st, n);
        check(/status tone-warn "Stopped by K1PER" retry enabled cancel enabled$/.test(t), `${n}: ${t}`);
      }
    } finally { checkEdgeGone(await page.close()); }
    await checkRetryNow(st, f, 'pr-stopq.bin');
  });

  await scenario('parked-cancel', 'Cancel on a parked (Stopped by) row: taken out, row Cancelled, no call', async () => {
    const st = P; const f = await fresh(st, 'parked-cancel');
    for (const [name, how] of [['pc-q.bin', 'queued'], ['pc-d.bin', 'direct']]) {
      if (how === 'queued') await queueTo(st, f, name, noise(60000, 74)); else await directTo(st, f, name, noise(60000, 75));
      await f.txScript({ quietAfter: 1 });
      await f.peerDisc();
      await afterEnd(st);
      const row0 = rowOf(st, name);
      check(row0 && row0.status === 'stopped', `${name} (${how}) before Cancel: ${fmtRow(st, row0)}`);
      const s0 = Date.now();
      const r = await api(st, 'POST', '/api/relay/cancel', { id: row0 && row0.id });
      check(r.status === 200, `Cancel: ${r.status} ${JSON.stringify(r.json)}`);
      await sleep(300);
      const row = rowOf(st, name);
      check(row && row.status === 'cancelled' && row.text === '✗ Cancelled', `${name} after Cancel: ${fmtRow(st, row)}`);
      check(logsSince(st, s0, new RegExp(`^${esc(name)}: cancelled$`)).length === 1, `log: ${fmtLines(logsSince(st, s0))}`);
      const again = await retryNow(st, row || { id: '' });
      check(again.status === 409, `Retry now after Cancel: ${again.status} ${JSON.stringify(again.json)} (wanted 409: nothing queued)`);
      await checkParked(st, f, s0, 5000);
      await sleep(1000);
    }
  });

  await scenario('peer-stop-via', 'Send File Via R1VIA, stopped by R1VIA: Retry now calls R1VIA, the same FWD (msgid, path) and frame', async () => {
    const st = P; const f = await fresh(st, 'peer-stop-via');
    const name = 'via-q.bin'; const data = noise(60000, 76);
    const d0 = f.data.length;
    await queueTo(st, f, name, data, { vias: ['R1VIA'] });
    const fwdRe = new RegExp(`\\x01FWD (\\S+) ${st.call} ${PEER} R1VIA`);
    const m1 = fwdRe.exec(Buffer.concat(f.data.slice(d0)).toString('latin1'));
    check(m1, `first FWD: ${m1 ? `msgid ${m1[1]}, path R1VIA` : 'none'}`);
    await f.txScript({ quietAfter: 2 });
    const s0 = Date.now();
    await f.peerDisc();
    await afterEnd(st);
    const row = rowOf(st, name);
    check(row && row.status === 'stopped' && row.text === 'Stopped by R1VIA', `row: ${fmtRow(st, row)} (wanted "Stopped by R1VIA")`);
    check(logsSince(st, s0, STOPPED(name, 'R1VIA')).length === 1, `log: ${fmtLines(logsSince(st, s0))}`);
    await checkParked(st, f, Date.now(), 5000);
    const d1 = f.data.length;
    await checkRetryNow(st, f, name, fileFrame(name, data), { hop: 'R1VIA', line: new RegExp(`^CONNECT ${st.call} R1VIA$`) });
    const m2 = fwdRe.exec(Buffer.concat(f.data.slice(d1)).toString('latin1'));
    check(m1 && m2 && m2[1] === m1[1], `FWD again: ${m2 ? `msgid ${m2[1]}${m1 && m2[1] === m1[1] ? ' (the same)' : ' (different)'}, path R1VIA` : 'none'}`);
  });

  await scenario('peer-stop-digi', 'Connect Via R1DIG (CONNECT … VIA), the file on that link stopped by K1PER: "Stopped by K1PER"; Retry now calls via R1DIG', async () => {
    const st = P; const f = await fresh(st, 'peer-stop-digi');
    const name = 'digi-d.bin'; const data = noise(60000, 77);
    await directTo(st, f, name, data, { vias: ['R1DIG'] });
    const c1 = f.connects[f.connects.length - 1];
    check(c1 && c1.l === `CONNECT ${st.call} ${PEER} VIA R1DIG` && JSON.stringify(st.state.route) === '["R1DIG"]',
      `the call: "${c1 && c1.l}", route ${JSON.stringify(st.state.route)}`);
    await f.txScript({ quietAfter: 2 });
    const s0 = Date.now();
    await f.peerDisc();
    await afterEnd(st);
    const row = rowOf(st, name);
    check(row && row.status === 'stopped' && row.text === `Stopped by ${PEER}`, `row: ${fmtRow(st, row)} (wanted "Stopped by ${PEER}")`);
    check(logsSince(st, s0, STOPPED(name)).length === 1, `log: ${fmtLines(logsSince(st, s0))}`);
    await checkParked(st, f, Date.now(), 5000);
    await checkRetryNow(st, f, name, fileFrame(name, data), { line: new RegExp(`^CONNECT ${st.call} ${PEER} VIA R1DIG$`) });
  });

  await scenario('max-age-cancelled', 'a parked Cancelled file (our Stop) at QUEUE_MAX_AGE_MS: only taken out of the queue, row stays "✗ Cancelled"', async () => {
    const st = M; const f = await fresh(st, 'max-age-cancelled');
    const name = 'max-age-c.bin';
    const q0 = Date.now();
    await queueTo(st, f, name, noise(60000, 78));
    await ourStop(st, f);
    const s0 = Date.now();
    const row1 = rowOf(st, name);
    check(row1 && row1.status === 'cancelled' && row1.parked, `${((s0 - q0) / 1000).toFixed(1)} s after queueing: ${fmtRow(st, row1)}, parked ${row1 && row1.parked}`);
    await sleep(Math.max(1000, q0 + 16000 - Date.now()));
    const row = rowOf(st, name);
    check(row && row.status === 'cancelled' && row.text === '✗ Cancelled' && !row.parked,
      `${((Date.now() - q0) / 1000).toFixed(1)} s after queueing: ${fmtRow(st, row)}, parked ${row && row.parked} (wanted Cancelled, no longer parked)`);
    check(!logsSince(st, s0, /undeliverable|not delivered/i).length, `no undeliverable line: ${fmtLines(logsSince(st, s0, /undeliverable|not delivered/i)) || 'none'}`);
    check(!f.connects.some((c) => c.at >= s0), `nothing over the air (no call): ${f.connects.filter((c) => c.at >= s0).map((c) => `"${c.l}"`).join(', ') || 'none'}`);
    const again = await retryNow(st, row || { id: '' });
    check(again.status === 409, `out of the queue: Retry now ${again.status} ${JSON.stringify(again.json)} (wanted 409)`);
  });

  await scenario('ui','the page: "Cancelled 1 · Stopped 1" in the header (not under ✗ or ?), Retry now on both rows', async () => {
    if (!fs.existsSync(EDGE)) { check(false, `Edge not found at ${EDGE}`); return; }
    const st = P; const f = await fresh(st, 'ui');
    await queueTo(st, f, 'ui-cancel.bin', noise(60000, 58));
    await ourStop(st, f);
    await sleep(1500);
    await queueTo(st, f, 'ui-stop.bin', noise(60000, 59));
    await f.txScript({ quietAfter: 1 });
    await f.peerDisc();
    await afterEnd(st);
    const page = await openEdge(st.http);
    try {
      const summary = await page.eval("document.getElementById('dl-summary').textContent");
      check(summary === 'Sent 2 · ✓ 0 · ✗ 0 · ? 0 · Cancelled 1 · Stopped 1 · Received 0', `header: "${summary}"`);
      for (const [n, wanted] of [['ui-cancel.bin', /status tone-fail "✗ Cancelled" retry enabled$/], ['ui-stop.bin', /status tone-warn "Stopped by K1PER" retry enabled$/]]) {
        const r = rowOf(st, n);
        const b = await page.eval(`(() => { const li = document.querySelector('li[data-id="${r ? r.id : ''}"]'); if (!li) return 'no row';
          const s = li.querySelector('.status'); const b = li.querySelector('.dl-retry');
          return s.className + ' "' + s.textContent + '" retry ' + (b ? (b.disabled ? 'disabled' : 'enabled') : 'none'); })()`);
        check(wanted.test(b), `${n}: ${b}`);
      }
    } finally { checkEdgeGone(await page.close()); }
  });

  await scenario('vara-same', 'VARA FM: a file on the link ended four ways: the same as server.js at c798c10', async () => {
    const git = (...a) => execFileSync('git', a, { cwd: REPO, encoding: 'utf8' }).trim();
    const dir = path.join(workdir, `baseline-${BASELINE_REV}`);
    for (const p of git('ls-tree', '-r', '--name-only', BASELINE_REV).split('\n').filter(Boolean)) {
      if (!/^(server\.js|deliveries\.js|relay-store\.js|form-loader\.js|package\.json|settings\.default\.json|public\/|forms\/)/.test(p)) continue;
      const to = path.join(dir, p);
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.writeFileSync(to, execFileSync('git', ['show', `${BASELINE_REV}:${p}`], { cwd: REPO }));
    }
    const f = fakeVara(VNEW.port);
    const runOnce = async (st, serverJs) => {
      f.reset();
      startOrtoo(st, 'vara-same', serverJs);
      await waitFor(() => online(st), 20000, `${st.name} online`);
      await sleep(1500);
      const answers = [];
      const step = async (p, body) => { const r = await api(st, 'POST', p, body); answers.push(`${p} ${r.status} ${JSON.stringify(r.json)}`); };
      const linked = async () => {
        await waitFor(() => idle(st), 8000, 'idle').catch(() => null);
        await step('/api/connect', { callsign: 'K1ABC' });
        await waitFor(() => f.calling, 3000, 'CONNECT');
        f.calling = false; f.linked = true;
        f.say('CONNECTED V0ARA K1ABC NARROW');
        await waitFor(() => st.state.session === 'connected', 3000, 'connected');
        await sleep(500);
      };
      const sendOne = async (n, seed) => {
        const r = await sendFileRaw(st, n, noise(3000, seed));
        answers.push(`/api/sendfile ${r.status} ${JSON.stringify(r.json)}`);
        f.say('BUFFER 3000');
        await sleep(300);
        f.say('BUFFER 1500');
        await sleep(300);
      };
      const ended = async () => { await waitFor(() => idle(st), 5000, 'idle').catch(() => null); await sleep(2500); };
      const gone = () => { f.linked = false; f.say('DISCONNECTED'); };
      // 1. our Stop (ABORT), then BUFFER 0
      await linked(); await sendOne('v-stop.bin', 61);
      await step('/api/abort', {});
      await sleep(5); f.say('BUFFER 0'); await ended();
      // 2. the Disc pattern: SN, PTT ON +0.2 s, ~0.62 s, PTT OFF, DISCONNECTED +3 ms, BUFFER 0
      await linked(); await sendOne('v-disc.bin', 62);
      f.say('SN 13.2'); await sleep(205); f.say('PTT ON'); await sleep(624); f.say('PTT OFF'); await sleep(3);
      gone(); await sleep(3); f.say('BUFFER 0'); await ended();
      // 3. the retries-out pattern: PTT, 1.2 s, DISCONNECTED, BUFFER 0
      await linked(); await sendOne('v-lost.bin', 63);
      f.say('PTT ON'); await sleep(1000); f.say('PTT OFF'); await sleep(1200);
      gone(); await sleep(3); f.say('BUFFER 0'); await ended();
      // 4. sent (BUFFER 0 while connected), then the Disc pattern
      await linked(); await sendOne('v-sent.bin', 64);
      f.say('BUFFER 0'); await sleep(500);
      f.say('SN 13.2'); await sleep(205); f.say('PTT ON'); await sleep(624); f.say('PTT OFF'); await sleep(3);
      gone(); await ended();
      const rows = [...st.rows.values()].sort((a, b) => a.ts - b.ts).map((e) => `${e.name}: ${histOf(st, e).join(' > ')} / "${e.text}" ${e.tone}`);
      const rec = {
        cmd: f.lines.map((x) => x.l),
        data: Buffer.concat(f.data).toString('hex'),
        log: st.logs.filter((l) => l.kind !== 'sys' || !/KISS/.test(l.text)).map((l) => `${l.kind}${l.tone ? `/${l.tone}` : ''}: ${l.text}`),
        answers,
        rows,
      };
      await stopOrtoo(st);
      f.kick();
      await sleep(500);
      return rec;
    };
    try {
      const a = await runOnce(VOLD, path.join(dir, 'server.js'));
      const b = await runOnce(VNEW, SERVER_JS);
      for (const k of ['cmd', 'data', 'log', 'answers', 'rows']) {
        const same = JSON.stringify(a[k]) === JSON.stringify(b[k]);
        check(same, `${k}: ${same ? `identical (${Array.isArray(a[k]) ? `${a[k].length} entries` : `${a[k].length} chars`})` : `differ\n      before: ${JSON.stringify(a[k])}\n      now:    ${JSON.stringify(b[k])}`}`);
      }
      check(b.rows.length === 4, `rows: ${b.rows.join(' | ')}`);
    } finally { f.stop(); }
  });
}

// Headless Edge on this station's page (as sendfile-ui-test.js).
let edgeRuns = 0;
async function openEdge(httpPort, minRows = 2) {
  const cdp = CDP + 10 * edgeRuns; // a fresh port and profile each time
  const edge = launchEdge({ cdp, profile: path.join(workdir, `edge-${edgeRuns++}`) });
  let ws; let id = 0;
  const pend = new Map();
  await waitFor(async () => {
    const p = (await (await fetch(`http://127.0.0.1:${cdp}/json/list`)).json()).find((t) => t.type === 'page');
    if (!p) return false;
    ws = new WebSocket(p.webSocketDebuggerUrl);
    await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
    return true;
  }, 20000, 'Edge');
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.id && pend.has(m.id)) { pend.get(m.id)(m.result || { exceptionDetails: m.error }); pend.delete(m.id); }
  };
  const send = (method, params = {}) => new Promise((res) => { const i = ++id; pend.set(i, res); ws.send(JSON.stringify({ id: i, method, params })); });
  const evalIn = async (expr) => {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(`eval: ${JSON.stringify(r.exceptionDetails).slice(0, 300)}`);
    return r.result.value;
  };
  await send('Page.enable');
  await send('Runtime.enable');
  await send('Page.navigate', { url: `http://127.0.0.1:${httpPort}/` });
  await waitFor(() => evalIn(`typeof deliveries !== 'undefined' && deliveries.size >= ${minRows} && !!document.getElementById('dl-summary').textContent`), 20000, 'the page with its Deliveries');
  await sleep(500);
  // Ends this Edge: every msedge.exe that wasn't running before it was launched
  // (tools/edge.js); never any other Edge. Resolves to { started, left }: the
  // pids it ended and those still running after.
  const close = async () => {
    try { ws.close(); } catch { /* gone */ }
    return edge.close();
  };
  openEdges.add(close);
  return { eval: evalIn, close: async () => { openEdges.delete(close); return close(); } };
}
const openEdges = new Set(); // closes of pages still open (main ends them if a scenario didn't)
function checkEdgeGone({ started, left }) {
  check(!left.length, `Edge ended cleanly: ${started.length} process(es) of its own ended, ${left.length ? `still running: ${left.join(', ')}` : 'none left'}`);
}

async function main() {
  out(`workdir ${workdir}`);
  let fatal = null;
  try { await run(); } catch (err) { fatal = err; }
  finished = true;
  for (const close of [...openEdges]) await close().catch(() => null);
  await Promise.all([P, G, M, VNEW, VOLD].map(stopOrtoo));
  Object.values(fakes).forEach((x) => x.stop());
  console.log('');
  for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name.padEnd(17)} ${r.title}  (${r.secs} s)`);
  if (fatal) console.log(`ERROR ${fatal.stack}`);
  const passed = results.filter((r) => r.ok).length;
  console.log(`\n${passed} passed, ${results.length - passed} failed (of ${results.length})${!fatal && passed === results.length ? ' - ALL PASS' : ''}`);
  console.log(`logs: ${workdir}`);
  process.exit(!fatal && passed === results.length ? 0 : 1);
}
main();
