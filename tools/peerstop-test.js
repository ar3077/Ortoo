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
//   lost-queued       retries out mid-transfer (DISCONNECTED 1.2 s after our PTT
//                     OFF, no SN): retried and counted as today ("link
//                     disconnected; next try at …"), never "awaiting"
//   lost-direct       ... on the link: "✗ Not completed: link lost", no "sent,
//                     waiting" line, no "? no confirmation"
//   own-disconnect    a file fully ACKed (BUFFER 0 while connected), then our
//                     Disconnect, answered SN + DISCONNECTED with no PTT: today's
//                     "? No confirmation (link lost)", not "Stopped by"
//   acked-delivered   fully ACKed and confirmed, then the peer's Disc: "✓ Delivered"
//                     stays, not "Stopped by", no call
//   acked-noconfirm   fully ACKed, not confirmed, then the peer's Disc: today's
//                     "? No confirmation (link lost)", not "Stopped by"
//   relayed           a file we relay for K1ORG, stopped by K1PER: undeliverable at
//                     once ("stopped by K1PER"), the notice goes back to K1ORG (we
//                     call K1ORG), K1PER isn't called again
//   max-age           a parked (Stopped by) file still goes undeliverable after
//                     QUEUE_MAX_AGE_MS (ORTOO_TIME_SCALE 0.0005: 10.8 s)
//   ui                the page: header "… · Cancelled 1 · Stopped 1 · …", neither
//                     counted under ✗ or ?, Retry now on both rows (headless Edge)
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
// HTTP 3318-3322; CDP 9212. Each scenario runs on a fresh Ortoo (its own
// settings, Deliveries and queue). Your settings.json is never touched.

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const zlib = require('zlib');
const { spawn, execFileSync } = require('child_process');
const { fakeVara, fakeVarde, sleep } = require('./fake-modems');

const REPO = path.join(__dirname, '..');
const SERVER_JS = path.join(REPO, 'server.js');
const BASELINE_REV = 'c798c10'; // server.js before this change (VARA FM reference)
const DEAD_KISS = 9759;
const CDP = 9212;
const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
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
const sendFileRaw = (st, name, data, to) => api(st, 'POST', '/api/sendfile', data, {
  'Content-Type': 'application/octet-stream', 'X-Filename': encodeURIComponent(name), ...(to ? { 'X-To': to } : {}),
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
async function queueTo(st, f, name, data) {
  f.holdBuffer = true;
  f.autoAnswer = new Set([PEER]);
  const r = await sendFileRaw(st, name, data, PEER);
  check(r.status === 200 && r.json && r.json.queued, `queued for ${PEER}: ${r.status} ${JSON.stringify(r.json)}`);
  await waitFor(() => connectedTo(st, PEER), 15000, `${st.call} calls ${PEER} and is connected`);
  f.autoAnswer = null;
  await waitFor(() => f.pending > 20000 && st.state.buffer > 0 && st.state.transfer, 8000, 'the file in the modem buffer');
}
// We call K1PER, then send a file on that link.
async function directTo(st, f, name, data) {
  const r0 = await api(st, 'POST', '/api/connect', { callsign: PEER });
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
async function checkRetryNow(st, f, name, frame) {
  const row = rowOf(st, name);
  if (!row) { check(false, 'Retry now: no row'); return; }
  const s1 = Date.now();
  if (frame) { f.autoAnswer = new Set([PEER]); f.holdBuffer = true; }
  const dataFrom = f.data.length;
  const r = await retryNow(st, row);
  check(r.status === 200, `Retry now: ${r.status} ${JSON.stringify(r.json)}`);
  const called = await waitFor(() => f.connects.some((c) => c.at >= s1 && c.peer === PEER), 8000, `CONNECT ${PEER}`).catch(() => false);
  check(called, `Retry now calls ${PEER}: ${called ? 'yes' : 'no CONNECT'}`);
  if (!frame || !called) return;
  const sent = await waitFor(() => Buffer.concat(f.data.slice(dataFrom)).includes(frame), 8000, 'the frame again').catch(() => false);
  check(sent, `the same file frame (${frame.length} bytes) sent again: ${sent ? 'yes' : 'no'}`);
}

async function run() {
  const STOPPED = (name) => new RegExp(`^${esc(name)}: stopped by ${PEER} \\(about [\\d.]+ of [\\d.]+ KB acknowledged\\); not retried\\. Retry now is in Deliveries\\.$`);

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

  await scenario('own-disconnect', 'fully ACKed, then our Disconnect (SN, DISCONNECTED, no PTT): today\'s "? No confirmation (link lost)"', async () => {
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
    await afterEnd(st);
    const row = rowOf(st, name);
    check(row && row.status === 'linklost', `row: ${fmtRow(st, row)}`);
    check(!logsSince(st, s0, /stopped by/i).length, `no "stopped by": ${fmtLines(logsSince(st, s0))}`);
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

  await scenario('relayed', 'a file we relay for K1ORG, stopped by K1PER: undeliverable at once, the notice goes back to K1ORG', async () => {
    const st = P; const f = await fresh(st, 'relayed');
    const name = 'relay-me.bin'; const data = noise(60000, 56);
    // K1ORG calls us and hands over the file for K1PER, relayed by us.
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
    await f.txScript({ quietAfter: 2 });
    const s0 = Date.now();
    await f.peerDisc();
    await afterEnd(st);
    const row = rowOf(st, name, 'relay');
    check(row && row.status === 'rfailed' && /stopped by K1PER/.test(row.reason || row.text), `row: ${fmtRow(st, row)}, reason ${row && JSON.stringify(row.reason)}`);
    check(logsSince(st, s0, new RegExp(`^Relay: ${esc(name)} undeliverable \\(stopped by ${PEER}\\); notice goes back to K1ORG$`)).length === 1,
      `log: ${fmtLines(logsSince(st, s0))}`);
    const back = await waitFor(() => f.connects.some((c) => c.at >= s0 && c.peer === 'K1ORG'), 10000, 'CONNECT K1ORG').catch(() => false);
    check(back, `the notice goes back: ${back ? 'CONNECT K1ORG' : 'no call to K1ORG'}`);
    const again = f.connects.filter((c) => c.at >= s0 && c.peer === PEER);
    check(!again.length, `${PEER} not called again: ${again.length} CONNECT`);
  });

  await scenario('max-age', 'a parked file still goes undeliverable after QUEUE_MAX_AGE_MS (10.8 s here)', async () => {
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
    check(!f.connects.some((c) => c.at >= s0), `no call meanwhile: ${f.connects.filter((c) => c.at >= s0).length}`);
  });

  await scenario('ui', 'the page: "Cancelled 1 · Stopped 1" in the header (not under ✗ or ?), Retry now on both rows', async () => {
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
    } finally { page.close(); }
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
async function openEdge(httpPort) {
  const edge = spawn(EDGE, ['--headless=new', '--disable-gpu', `--remote-debugging-port=${CDP}`, `--user-data-dir=${path.join(workdir, 'edge')}`, 'about:blank'], { stdio: 'ignore' });
  let ws; let id = 0;
  const pend = new Map();
  await waitFor(async () => {
    const p = (await (await fetch(`http://127.0.0.1:${CDP}/json/list`)).json()).find((t) => t.type === 'page');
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
  await waitFor(() => evalIn("typeof deliveries !== 'undefined' && deliveries.size >= 2 && !!document.getElementById('dl-summary').textContent"), 20000, 'the page with its Deliveries');
  await sleep(500);
  return { eval: evalIn, close: () => { try { ws.close(); } catch { /* gone */ } edge.kill(); } };
}

async function main() {
  out(`workdir ${workdir}`);
  let fatal = null;
  try { await run(); } catch (err) { fatal = err; }
  finished = true;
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
