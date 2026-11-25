// afterfile-test.js — Settings: "Disconnect after my file is delivered"
// (autoDisconnectAfterFile).
//
//   node tools/afterfile-test.js [workdir] [--only name,name]
//
// VardeFM: a confirmed delivery of our file (sent by hand, or a direct queued
// file on a link we didn't place) starts one wait, re-checked every second,
// with no time limit. One polite DISCONNECT, with one log line, follows once
//   - nothing of ours is uploading, sending, awaiting its ACK, in the modem,
//     or queued and due for this peer,
//   - nothing of the peer's is coming in, announced (FWD) or partly received,
//   - AFTER_FILE_QUIET_MS (10 s) has passed since the delivery, the last chat
//     line either way and the last file start / end (control messages don't
//     count).
// The wait ends without one at the link's end, Stop, Disconnect, the setting
// turned off, or a later file of ours failing. A received file, a hand-off to
// a relay and a failed file never start it. Links the queue placed stay with
// relayHangUp. VARA FM stays byte for byte what it was at 1f946f3, on or off.
//
// A scripted fake VardeFM (7830, HTTP 3383; its peer is K1PER), mock-net for
// two Ortoo stations sending at once (7800 / 7810, HTTP 3381 / 3382) and a fake
// VARA FM with a KISS listener (7840-7842, HTTP 3385). All Ortoo servers but
// 'default-10s' run with ORTOO_AFTER_FILE_QUIET_MS=2000. A fresh server for
// every scenario. Scratch ports only; your settings.json is never touched.
// The checkbox and Help texts: sendfile-ui-test.js.

'use strict';

const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');
const http = require('http');
const zlib = require('zlib');
const { spawn, execFileSync } = require('child_process');
const { startMockNet } = require('./mock-net');
const { fakeVara, fakeVarde, sleep, sleepUntil } = require('./fake-modems');

const REPO = path.join(__dirname, '..');
const SERVER_JS = path.join(REPO, 'server.js');
const BASELINE_REV = '1f946f3'; // server.js before this change (VARA FM reference)
const QUIET = 2000;   // ORTOO_AFTER_FILE_QUIET_MS
const RECHECK = 1000; // the wait looks again every second
const LATE = 700;     // timers, sockets, the S/N report's head start
const FOREVER = QUIET + RECHECK + LATE + 500; // a wait that wasn't held would have ended by then
const STOP_MAX = 3000; // ORTOO_STOP_DISCONNECT_MAX_MS
const STOP_SN = 2000;  // ORTOO_STOP_SN_WAIT_MS: under STOP_MAX, as the defaults (6 s / 10 s), so an SN from before Stop never counts as "the peer heard" at the timeout
const DEAD_KISS = 7839;
const DONE = 'File delivered; disconnecting (Settings: disconnect after file)';
const OLD_LINE = /^Disconnecting automatically after file transfer/;
const ON = { autoDisconnectAfterFile: true };

const args = process.argv.slice(2);
const onlyArg = args.indexOf('--only');
const only = onlyArg !== -1 ? args[onlyArg + 1].split(',') : null;
const workdir = args.find((a, i) => !a.startsWith('--') && args[i - 1] !== '--only')
  || fs.mkdtempSync(path.join(os.tmpdir(), 'ortoo-afterfile-test-'));

const t0 = Date.now();
const out = (...p) => console.log(`[${String(((Date.now() - t0) / 1000).toFixed(1)).padStart(6)} s]`, ...p);
const secs = (ms) => `${(ms / 1000).toFixed(2)} s`;

async function waitFor(fn, ms, what) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out after ${secs(ms)} waiting for ${what}`);
    await sleep(40);
  }
}

// Deterministic incompressible bytes (file frames are deflated).
function noise(n, seed = 1) {
  const b = Buffer.alloc(n);
  let a = seed >>> 0;
  for (let i = 0; i < n; i++) {
    a = (Math.imul(a ^ (a >>> 13), 0x5bd1e995) + 0x6d2b79f5) >>> 0;
    b[i] = (a >>> 11) & 0xff;
  }
  return b;
}
const crcHex = (b) => zlib.crc32(b).toString(16).padStart(8, '0');
// A VARA Chat file frame.
function fileFrame(name, data) {
  const payload = zlib.deflateRawSync(Buffer.concat([Buffer.from(`${name}#`, 'utf8'), data]));
  return Buffer.concat([Buffer.from(`${payload.length}#`, 'latin1'), payload]);
}

// ----------------------------------------------------------------- Ortoo --

const stations = new Set();
let runs = 0;

// settings: on top of the usual ones. The setting itself is only there if given.
function startOrtoo({ call, port, http: httpPort, kissPort = DEAD_KISS, settings = {}, env = {}, serverJs = SERVER_JS }) {
  const st = { call, port, http: httpPort, logs: [], state: null };
  st.dir = path.join(workdir, `${String(++runs).padStart(2, '0')}-${call}`);
  st.files = path.join(st.dir, 'files');
  fs.mkdirSync(st.files, { recursive: true });
  const file = path.join(st.dir, 'settings.json');
  fs.writeFileSync(file, JSON.stringify({
    callsign: call, varaHost: '127.0.0.1', varaCmdPort: port, varaDataPort: port + 1,
    httpPort, listen: true, modem: 'auto', saveLog: false, downloadDir: st.files, relayFiles: true,
    kissHost: '127.0.0.1', kissPort, // never 8100
    ...settings,
  }, null, 2));
  const fullEnv = {
    ...process.env, ORTOO_AFTER_FILE_QUIET_MS: String(QUIET), ORTOO_STOP_DISCONNECT_MAX_MS: String(STOP_MAX), ORTOO_STOP_SN_WAIT_MS: String(STOP_SN),
    ORTOO_TIME_SCALE: '1', ...env, ORTOO_SETTINGS: file, PORT: String(httpPort),
  };
  for (const [k, v] of Object.entries(fullEnv)) if (v === null) delete fullEnv[k];
  const o = fs.openSync(path.join(st.dir, 'server.out'), 'a');
  st.proc = spawn(process.execPath, [serverJs], { env: fullEnv, stdio: ['ignore', o, o], windowsHide: true });
  fs.closeSync(o);
  stations.add(st);
  watch(st);
  return st;
}
function watch(st) {
  const retry = () => { if (!st.stopped) setTimeout(() => watch(st), 200); };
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
        if (ev[1] === 'init') st.state = d.state;
        if (ev[1] === 'state') st.state = d;
        if (ev[1] === 'log') st.logs.push({ ...d, at: Date.now() });
      }
    });
    res.on('error', () => {});
    res.on('close', retry);
  });
  req.on('error', retry);
  st.sse = req;
}
async function stopOrtoo(st) {
  if (st.stopped) return;
  st.stopped = true;
  stations.delete(st);
  if (st.sse) st.sse.destroy();
  if (st.proc.exitCode !== null || st.proc.signalCode !== null) return;
  await new Promise((resolve) => { st.proc.once('exit', resolve); st.proc.kill(); });
}
function request(st, method, p, headers = {}) {
  let req;
  const answer = new Promise((resolve, reject) => {
    req = http.request({ host: '127.0.0.1', port: st.http, path: p, method, headers }, (res) => {
      let txt = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { txt += c; });
      res.on('end', () => { let json = null; try { json = JSON.parse(txt); } catch { /* not JSON */ } resolve({ status: res.statusCode, json }); });
    });
    req.on('error', reject);
  });
  return { req, answer };
}
function api(st, method, p, body, headers = {}) {
  const raw = Buffer.isBuffer(body);
  const data = body === undefined ? null : raw ? body : Buffer.from(JSON.stringify(body));
  const { req, answer } = request(st, method, p, {
    ...(data ? { 'Content-Length': data.length, 'Content-Type': raw ? 'application/octet-stream' : 'application/json' } : {}), ...headers,
  });
  req.end(data);
  return answer;
}
async function must(promise, what) {
  const r = await promise;
  if (r.status !== 200) throw new Error(`${what}: ${r.status} ${r.json && r.json.error}`);
  return r;
}
const fileHeaders = (name, to = '', via = '') => ({ 'X-Filename': name, ...(to ? { 'X-To': to } : {}), ...(via ? { 'X-Via1': via } : {}) });
const online = (st) => !!st.state && st.state.vara === 'online' && !!st.state.modem;
const idle = (st) => !!st.state && st.state.session === 'idle';
const connected = (st) => !!st.state && st.state.session === 'connected';
const rowOf = async (st, name, dir = 'tx') => ((await api(st, 'GET', '/api/deliveries')).json || []).find((e) => e.name === name && e.dir === dir) || null;
const count = (st, test, since = 0) => st.logs.filter((l) => l.at >= since && (typeof test === 'string' ? l.text === test : test.test(l.text))).length;

// ------------------------------------------------------------- scenarios --

const results = [];
let checks;
const check = (ok, what) => { checks.push({ ok: !!ok, what }); out(`   ${ok ? 'ok  ' : 'FAIL'} ${what}`); return !!ok; };
async function scenario(name, title, fn) {
  if (only && !only.includes(name)) return;
  out(`--- ${name}: ${title}`);
  checks = [];
  const began = Date.now();
  try { await fn(); } catch (err) { check(false, `error: ${err.message}`); }
  for (const st of [...stations]) await stopOrtoo(st);
  results.push({ name, title, checks, ok: checks.length > 0 && checks.every((c) => c.ok), secs: Math.round((Date.now() - began) / 1000) });
  await sleep(300);
}

// One Ortoo (N0FAK) on a fake VardeFM; the test plays its peer, K1PER.
async function withVarde(fn, { settings = ON, env = {} } = {}) {
  const f = fakeVarde(7830, { goBox: false });
  const st = startOrtoo({ call: 'N0FAK', port: 7830, http: 3383, settings, env });
  try {
    await waitFor(() => online(st) && st.state.modem.name === 'VardeFM' && f.dataSock, 20000, 'N0FAK online on VardeFM');
    await sleep(500);
    await fn(rig(st, f));
  } finally {
    await stopOrtoo(st);
    f.stop();
  }
}

function rig(st, f) {
  const h = { st, f, since: Date.now(), sent: new Map() };
  h.post = (p, body = {}) => must(api(st, 'POST', p, body), p);
  h.discs = () => f.disconnects.filter((t) => t >= h.since);
  h.setting = (v) => h.post('/api/settings', { autoDisconnectAfterFile: v });
  h.idle = () => waitFor(() => idle(st), 15000, 'N0FAK idle');

  // by: 'us' (Connect) | 'peer' (K1PER calls). greet: K1PER is Ortoo and has reported its S/N.
  h.link = async ({ by = 'us', greet = true } = {}) => {
    await h.idle();
    const busy = f.busy;
    f.reset();
    f.busy = busy;
    h.since = Date.now();
    if (by === 'us') {
      await h.post('/api/connect', { callsign: 'K1PER' });
      await waitFor(() => f.calling, 3000, 'CONNECT');
      f.connected('N0FAK', 'K1PER');
    } else {
      f.connected('K1PER', 'N0FAK');
    }
    await waitFor(() => connected(st), 3000, 'connected');
    await h.greet(greet);
  };
  h.greet = async (greet = true) => {
    f.say('SN 15.0');
    if (greet) {
      f.sendChat('\x01ORTOO 1\r');
      await sleep(50);
      f.sendChat('\x01SNR 12.0');
    }
    await sleep(600); // link-up chatter out of the way
  };
  h.post_file = (name, data, to = '', via = '') => {
    h.sent.set(name, data);
    return must(api(st, 'POST', '/api/sendfile', data, fileHeaders(name, to, via)), `sendfile ${name}`);
  };
  h.awaiting = (name) => waitFor(async () => ((await rowOf(st, name)) || {}).status === 'awaiting', 6000, `${name} awaiting its ACK`);
  // Send File on the link, up to "waiting for confirmation".
  h.send = async (name, { to = '', via = '' } = {}) => {
    await h.post_file(name, noise(600, name.length), to, via);
    await h.awaiting(name);
  };
  h.ack = (name, { wrongCrc = false } = {}) => {
    const data = h.sent.get(name);
    const at = Date.now();
    f.sendChat(`\x01ACK ${wrongCrc ? '12345678' : crcHex(data)} ${data.length} ${name}`);
    return at;
  };
  h.nack = (name) => {
    const at = Date.now();
    f.sendChat(`\x01NACK DECODE ERROR ${name}`);
    return at;
  };
  // Our file, confirmed. Returns when the ACK went in.
  h.deliver = async (name = 'ours.bin') => {
    await h.send(name);
    return h.ack(name);
  };

  // No DISCONNECT until from + ms, and the link still up then.
  h.holds = async (from, ms, what) => {
    const n = h.discs().length;
    while (Date.now() < from + ms && h.discs().length === n) await sleep(40);
    const at = h.discs()[n];
    return check(n === 0 && at === undefined && connected(st),
      `${what}: ${h.discs().length ? `DISCONNECT ${secs(h.discs()[0] - from)} after` : connected(st) ? `still linked ${secs(Date.now() - from)} after` : `session ${st.state.session}`}`
      + ` (wanted none for ${secs(ms)})`);
  };
  // One DISCONNECT (never ABORT), min..max after `from`, and its one log line.
  h.closes = async (from, what, { min = QUIET - 100, max = QUIET + RECHECK + LATE } = {}) => {
    while (Date.now() < from + max + 500 && !h.discs().length) await sleep(40);
    await sleep(500);
    const d = h.discs();
    const timed = check(d.length === 1 && d[0] - from >= min && d[0] - from <= max,
      `${what}: ${d.length ? `${d.length} DISCONNECT, the first ${secs(d[0] - from)} after` : 'no DISCONNECT'} (wanted one, ${secs(min)} to ${secs(max)})`);
    const lines = st.logs.filter((l) => l.at >= h.since && (l.text === DONE || OLD_LINE.test(l.text))).map((l) => l.text);
    const logged = check(lines.length === 1 && lines[0] === DONE, `${what}: log ${JSON.stringify(lines)} (wanted the new line, once)`);
    const polite = check(!f.abort, `${what}: ${f.abort ? 'ABORT sent' : 'no ABORT'}`);
    return timed && logged && polite;
  };
  h.hangUp = async () => {
    if (!idle(st)) await api(st, 'POST', '/api/disconnect', {});
    await h.idle();
  };
  return h;
}

async function run() {
  // ---- when it fires

  await scenario('off', 'setting off (the default, no key in settings.json): never disconnects', () => withVarde(async (h) => {
    await h.link();
    const at = await h.deliver();
    if (!await h.holds(at, FOREVER, 'our file delivered')) return;
    check(count(h.st, DONE) + count(h.st, OLD_LINE) === 0, 'no disconnect line logged');
  }, { settings: {} }));

  await scenario('our-call', 'manual Connect + Send File: DISCONNECT once quiet after the delivery', () => withVarde(async (h) => {
    await h.link();
    const at = await h.deliver();
    await h.closes(at, 'our call, delivered');
    await h.idle();
  }));

  await scenario('peer-called', 'the peer called us: the same', () => withVarde(async (h) => {
    await h.link({ by: 'peer' });
    const at = await h.deliver();
    await h.closes(at, 'their call, delivered');
  }));

  await scenario('default-10s', 'no env override: 10 s', () => withVarde(async (h) => {
    await h.link();
    const at = await h.deliver();
    await h.closes(at, 'default quiet time', { min: 9900, max: 10000 + RECHECK + LATE });
  }, { env: { ORTOO_AFTER_FILE_QUIET_MS: null } }));

  await scenario('queued-direct', 'a queued file delivered on a link the peer placed', () => withVarde(async (h) => {
    h.f.busyOn(); // so the queue doesn't call
    await waitFor(() => h.st.state.busy, 3000, 'BUSY');
    await h.post_file('queued.bin', noise(600, 3), 'K1PER');
    await h.link({ by: 'peer' });
    h.f.busyOff();
    await h.awaiting('queued.bin');
    const at = h.ack('queued.bin');
    await h.closes(at, 'queued file, confirmed');
    check(h.f.connects.length === 0, `no call of ours (${h.f.connects.length})`);
  }));

  await scenario('received', 'a received file alone never starts it (no 15 s fallback)', () => withVarde(async (h) => {
    await h.link({ by: 'peer' });
    const at = Date.now();
    h.f.sendData(fileFrame('theirs.bin', noise(600, 4)));
    await waitFor(() => count(h.st, /^Received file theirs\.bin/), 5000, 'the file received');
    await h.holds(at, 17500, 'file received');
  }));

  await scenario('handed', 'a hand-off to a relay is not delivery', () => withVarde(async (h) => {
    await h.link();
    await h.send('handed.bin', { to: 'W6FAR', via: 'K1PER' });
    const at = h.ack('handed.bin');
    if (!await h.holds(at, FOREVER, 'handed over')) return;
    check((await rowOf(h.st, 'handed.bin')).status === 'handed', 'row: handed');
  }));

  await scenario('nack', 'NACK alone: stays connected', () => withVarde(async (h) => {
    await h.link();
    await h.send('nacked.bin');
    await h.holds(h.nack('nacked.bin'), FOREVER, 'NACK');
  }));

  await scenario('mismatch', 'checksum mismatch alone: stays connected', () => withVarde(async (h) => {
    await h.link();
    await h.send('mismatch.bin');
    await h.holds(h.ack('mismatch.bin', { wrongCrc: true }), FOREVER, 'mismatch');
  }));

  await scenario('timeout', 'no confirmation in 30 s: not delivered, stays connected', () => withVarde(async (h) => {
    await h.link();
    await h.send('silent.bin');
    const line = await waitFor(() => h.st.logs.find((l) => /no confirmation from K1PER/.test(l.text)), 33000, 'the confirmation timeout');
    await h.holds(line.at - 100, FOREVER, 'confirmation timeout'); // the line and a DISCONNECT reach the test in either order
  }));

  // ---- what holds the wait: ours

  await scenario('second-file', 'waits while a second file sends and awaits its ACK; 2 s quiet from that ACK', () => withVarde(async (h) => {
    await h.link();
    const first = await h.deliver('first.bin');
    if (!await h.holds(first, 600, 'just delivered')) return;
    h.f.holdBuffer = true;
    const started = Date.now();
    await h.post_file('second.bin', noise(600, 6));
    if (!await h.holds(started, FOREVER, 'second file sending')) return;
    h.f.holdBuffer = false;
    h.f.ackAll();
    await h.awaiting('second.bin');
    if (!await h.holds(Date.now(), FOREVER, 'second file awaiting its ACK')) return;
    await h.closes(h.ack('second.bin'), 'second file delivered');
  }));

  await scenario('two-in-flight', 'two files awaiting: only after the last ACK', () => withVarde(async (h) => {
    await h.link();
    await h.send('one.bin');
    await h.send('two.bin');
    if (!await h.holds(h.ack('one.bin'), FOREVER, 'first of two confirmed')) return;
    await h.closes(h.ack('two.bin'), 'both confirmed');
  }));

  await scenario('upload', 'waits while the page is still uploading a file', () => withVarde(async (h) => {
    await h.link();
    await h.send('before.bin');
    const data = noise(4000, 7);
    h.sent.set('upload.bin', data);
    const up = request(h.st, 'POST', '/api/sendfile', { ...fileHeaders('upload.bin'), 'Content-Length': data.length });
    up.answer.catch(() => {});
    up.req.write(data.subarray(0, 1000));
    await sleep(300);
    const held = await h.holds(h.ack('before.bin'), FOREVER, 'delivered, the next file uploading');
    up.req.end(data.subarray(1000));
    const r = await up.answer;
    if (!check(r.status === 200, `upload: ${r.status} ${r.json && r.json.error ? r.json.error : ''}`) || !held) return;
    await h.awaiting('upload.bin');
    await h.closes(h.ack('upload.bin'), 'uploaded file delivered');
  }));

  await scenario('upload-cancelled', 'an upload the page gave up on doesn\'t hold it for ever', () => withVarde(async (h) => {
    await h.link();
    await h.send('before.bin');
    const up = request(h.st, 'POST', '/api/sendfile', { ...fileHeaders('never.bin'), 'Content-Length': 4000 });
    up.answer.catch(() => {});
    up.req.write(noise(1000, 8));
    await sleep(300);
    const at = h.ack('before.bin');
    const held = await h.holds(at, FOREVER, 'uploading');
    up.req.destroy();
    if (!held) return;
    await h.closes(Date.now(), 'upload cancelled', { min: 0 });
  }));

  await scenario('buffer', 'waits, with no time limit, while our chat is still in the modem', () => withVarde(async (h) => {
    await h.link();
    const at = await h.deliver();
    if (!await h.holds(at, 500, 'just delivered')) return;
    h.f.holdBuffer = true;
    await h.post('/api/send', { text: 'still to go' });
    if (!await h.holds(at, 12000, 'chat in the modem buffer')) return;
    h.f.holdBuffer = false;
    const empty = Date.now();
    h.f.ackAll();
    await h.closes(empty, 'buffer empty, already quiet', { min: 0, max: RECHECK + LATE });
  }));

  await scenario('queue-item', 'waits while a queue item for this peer is in flight', () => withVarde(async (h) => {
    await h.link();
    const at = await h.deliver();
    if (!await h.holds(at, 500, 'just delivered')) return;
    await h.send('via-peer.bin', { to: 'W6FAR', via: 'K1PER' });
    if (!await h.holds(Date.now(), FOREVER, 'queue item in flight')) return;
    await h.closes(h.ack('via-peer.bin'), 'queue item handed over');
  }));

  await scenario('queue-due', 'waits for a queue item due for this peer that cannot start yet', () => withVarde(async (h) => {
    await h.link();
    const at = await h.deliver();
    if (!await h.holds(at, 500, 'just delivered')) return;
    const frame = fileFrame('coming.bin', noise(900, 9));
    h.f.sendData(frame.subarray(0, 300));
    await waitFor(() => h.st.state.transfer, 3000, 'receiving');
    await h.post_file('due.bin', noise(600, 10), 'W6FAR', 'K1PER');
    if (!await h.holds(Date.now(), FOREVER, 'receiving, a queue item due')) return;
    h.f.sendData(frame.subarray(300));
    await h.awaiting('due.bin');
    if (!await h.holds(Date.now(), FOREVER, 'then that item in flight')) return;
    await h.closes(h.ack('due.bin'), 'queue empty');
  }));

  await scenario('queue-other', 'an item for another station doesn\'t hold it', () => withVarde(async (h) => {
    h.f.busyOn(); // so the queue doesn't call
    await waitFor(() => h.st.state.busy, 3000, 'BUSY');
    await h.post_file('elsewhere.bin', noise(600, 11), 'W6FAR');
    await h.link({ by: 'peer' });
    const at = await h.deliver();
    await h.closes(at, 'another station\'s item queued');
  }));

  await scenario('queue-not-due', 'an item for this peer that is not due yet doesn\'t hold it', () => withVarde(async (h) => {
    await h.link();
    await h.send('later.bin', { to: 'W6FAR', via: 'K1PER' });
    h.nack('later.bin'); // back in the queue, next try in 2 min
    await waitFor(() => count(h.st, /^later\.bin: .*next try at/), 3000, 'the item put off');
    const at = await h.deliver();
    await h.closes(at, 'an item due in 2 min');
  }));

  await scenario('queue-parked', 'a parked item for this peer doesn\'t hold it', () => withVarde(async (h) => {
    await h.link();
    h.f.holdBuffer = true;
    await h.post_file('parked.bin', noise(3000, 12));
    await waitFor(() => h.st.state.buffer > 0, 3000, 'sending');
    await h.post('/api/abort');
    h.f.say('SN 15.0'); // the gap: ABORT
    await h.idle();
    await waitFor(async () => ((await api(h.st, 'GET', '/api/relay')).json.items || []).some((i) => i.status === 'parked'), 5000, 'the file parked');
    await sleep(2200); // the ABORT settle time
    await h.link();
    const at = await h.deliver();
    await h.closes(at, 'a parked item');
  }));

  // ---- what holds the wait: the peer's

  await scenario('incoming', 'two-way: waits for the file coming in; 2 s quiet from its end', () => withVarde(async (h) => {
    await h.link();
    const at = await h.deliver();
    if (!await h.holds(at, 1300, 'just delivered')) return;
    const frame = fileFrame('incoming.bin', noise(2000, 13));
    h.f.sendData(frame.subarray(0, 500));
    if (!await h.holds(at, FOREVER + 2000, 'a file coming in')) return;
    const end = Date.now();
    h.f.sendData(frame.subarray(500));
    await h.closes(end, 'the peer\'s file complete');
    check(fs.existsSync(path.join(h.st.files, 'incoming.bin')), 'the peer\'s file saved');
  }));

  await scenario('announced', 'waits for a relayed file announced (FWD), its data not started', () => withVarde(async (h) => {
    await h.link();
    const at = await h.deliver();
    if (!await h.holds(at, 500, 'just delivered')) return;
    h.f.sendChat('\x01FWD W6ORG_20261121T180000Z_abcdef W6ORG N0FAK K1PER*');
    if (!await h.holds(at, FOREVER + 1000, 'FWD, no data yet')) return;
    const end = Date.now();
    h.f.sendData(fileFrame('forwarded.bin', noise(500, 14)));
    await h.closes(end, 'forwarded file received');
  }));

  await scenario('partial', 'waits for a partly received message', () => withVarde(async (h) => {
    await h.link();
    const at = await h.deliver();
    if (!await h.holds(at, 1000, 'just delivered')) return;
    const part = Date.now();
    h.f.sendData(Buffer.from('20 hello', 'latin1'));
    if (!await h.holds(part, 4500, 'part of a message')) return; // shown as it is after 5 s
    const end = Date.now();
    h.f.sendData(Buffer.from(', how copy now?', 'latin1'));
    await h.closes(end, 'the message complete');
  }));

  await scenario('chat', 'a chat line either way restarts the quiet time', () => withVarde(async (h) => {
    await h.link();
    let from = await h.deliver();
    // Spaced so that one line not counted means a DISCONNECT before the next.
    const lines = [
      ['received line', () => h.f.sendChat('copy that')],
      ['our line', () => h.post('/api/send', { text: 'thanks' })],
      ['our CQ on the link', () => h.post('/api/cq')],
      ['our Broadcast on the link', () => h.post('/api/broadcast', { text: 'net at 1900' })],
      // No leading number: "73 for now" would be read as a message of 73 characters.
      ['received line, unframed', () => h.f.sendData(Buffer.from('bye for now\r', 'latin1'))],
      ['received line, no line end', () => h.f.sendData(Buffer.from('see you', 'latin1'))],
    ];
    let before = 'delivered';
    for (const [what, act] of lines) {
      if (!await h.holds(from, QUIET - 300, before)) return;
      from = Date.now();
      await act();
      before = what;
    }
    await h.closes(from, before, { max: QUIET + RECHECK + LATE + 1000 }); // shown 1 s after it came
  }));

  await scenario('control', 'hello, S/N and other control messages don\'t restart it', () => withVarde(async (h) => {
    await h.link();
    const at = await h.deliver();
    const msgs = ['\x01SNR 11.0', '\x01ORTOO 1\r', '\x01SNR 10.5'];
    let n = 0;
    const timer = setInterval(() => {
      h.f.say('SN 14.0');
      h.f.sendChat(msgs[n++ % msgs.length]);
    }, 450);
    try { await h.closes(at, 'control traffic throughout'); } finally { clearInterval(timer); }
  }));

  await scenario('first-report', 'after the wait for a first S/N report, the conditions are checked again', () => withVarde(async (h) => {
    await h.link({ greet: false }); // proven Ortoo only by its ACK, and never reports
    const at = await h.deliver();
    if (!await h.holds(at, QUIET + RECHECK + 200, 'waiting for the first report')) return;
    const frame = fileFrame('meanwhile.bin', noise(2000, 15));
    h.f.sendData(frame.subarray(0, 500));
    if (!await h.holds(at, 8000, 'a file started during that wait')) return;
    const end = Date.now();
    h.f.sendData(frame.subarray(500));
    await h.closes(end, 'that file complete');
  }));

  // ---- what ends the wait

  for (const [name, title, fail] of [
    ['later-nack', 'a later file NACKed', (h) => h.nack('later.bin')],
    ['later-mismatch', 'a later file with a checksum mismatch', (h) => h.ack('later.bin', { wrongCrc: true })],
    ['later-timeout', 'a later file with no confirmation', async (h) => {
      await waitFor(() => count(h.st, /no confirmation from K1PER/), 33000, 'the confirmation timeout');
      return Date.now();
    }],
  ]) {
    await scenario(name, `${title} cancels the wait; the next delivery starts it again`, () => withVarde(async (h) => {
      await h.link();
      const at = await h.deliver('good.bin');
      if (!await h.holds(at, 500, 'just delivered')) return;
      await h.send('later.bin');
      const failed = await fail(h);
      if (!await h.holds(failed, FOREVER, title)) return;
      await h.closes(await h.deliver('again.bin'), 'the next delivery');
    }));
  }

  await scenario('stop', 'Stop during the wait: ends it, then works as today', () => withVarde(async (h) => {
    await h.link();
    const at = await h.deliver();
    if (!await h.holds(at, 700, 'just delivered')) return;
    h.f.answerDisconnect = false;
    const s0 = Date.now();
    await h.post('/api/abort');
    await sleep(STOP_MAX - 500);
    check(h.discs().length === 1 && h.discs()[0] - s0 < 300, `${h.discs().length} DISCONNECT, Stop's own`);
    await waitFor(() => idle(h.st), 4000, 'idle');
    check(count(h.st, /^Disconnecting from K1PER/) === 1 && count(h.st, DONE) === 0, 'log: Stop\'s line, not the setting\'s');
    check(h.f.abort && h.f.abort.at - s0 >= STOP_MAX - 100, 'then ABORT after Stop\'s own time, as today');
  }));

  await scenario('disconnect', 'Disconnect during the wait: only the button\'s DISCONNECT', () => withVarde(async (h) => {
    await h.link();
    const at = await h.deliver();
    if (!await h.holds(at, 700, 'just delivered')) return;
    h.f.answerDisconnect = false;
    await h.post('/api/disconnect');
    await sleep(FOREVER);
    check(h.discs().length === 1, `${h.discs().length} DISCONNECT`);
    check(count(h.st, DONE) === 0, 'the setting\'s line not logged');
  }));

  await scenario('stop-during', 'the automatic DISCONNECT has no ABORT timer; Stop during it forces it', () => withVarde(async (h) => {
    await h.link();
    h.f.answerDisconnect = false;
    const at = await h.deliver();
    if (!await h.closes(at, 'delivered, the peer not answering')) return;
    await sleep(STOP_MAX + 1500);
    check(!h.f.abort, 'no ABORT by itself');
    const s0 = Date.now();
    await h.post('/api/abort');
    await waitFor(() => h.f.abort, 2000, 'ABORT after Stop');
    check(h.f.abort.at - s0 < 300, `ABORT ${secs(h.f.abort.at - s0)} after Stop`);
  }));

  await scenario('link-ended', 'the link ends during the wait: nothing carries into the next one', () => withVarde(async (h) => {
    await h.link();
    const at = await h.deliver();
    if (!await h.holds(at, 500, 'just delivered')) return;
    h.f.down();
    await h.link({ by: 'peer' });
    await h.holds(Date.now(), FOREVER, 'the next link');
  }));

  await scenario('modem-dropped', 'the modem drops during the wait: the same', () => withVarde(async (h) => {
    await h.link();
    const at = await h.deliver();
    if (!await h.holds(at, 500, 'just delivered')) return;
    h.f.linked = false;
    h.f.sock.destroy();
    h.f.dataSock.destroy();
    await waitFor(() => !online(h.st), 5000, 'offline');
    await waitFor(() => online(h.st) && !h.f.dataSock.destroyed, 20000, 'online again');
    await sleep(500);
    await h.link({ by: 'peer' });
    await h.holds(Date.now(), FOREVER, 'the next link');
  }));

  await scenario('turned-off', 'setting turned off cancels; on again waits for the next delivery', () => withVarde(async (h) => {
    await h.link();
    const at = await h.deliver('one.bin');
    if (!await h.holds(at, 500, 'just delivered')) return;
    await h.setting(false);
    if (!await h.holds(Date.now(), FOREVER, 'turned off')) return;
    await h.setting(true);
    if (!await h.holds(Date.now(), FOREVER, 'turned on again')) return;
    await h.closes(await h.deliver('two.bin'), 'the next delivery');
  }));

  await scenario('turned-off-briefly', 'off and straight back on still cancels', () => withVarde(async (h) => {
    await h.link();
    const at = await h.deliver();
    if (!await h.holds(at, 500, 'just delivered')) return;
    await h.setting(false);
    await h.setting(true);
    await h.holds(at, FOREVER, 'off and on within a second');
  }));

  // ---- links the queue placed

  for (const on of [false, true]) {
    await scenario(`queue-link-${on ? 'on' : 'off'}`, `a link the queue placed, setting ${on ? 'on' : 'off'}: relayHangUp as today, chat or not`, () => withVarde(async (h) => {
      h.f.autoAnswer = new Set(['K1PER']);
      h.since = Date.now();
      await h.post_file('placed.bin', noise(600, 16), 'K1PER');
      await waitFor(() => connected(h.st), 6000, 'the queue\'s call');
      await h.greet();
      await h.awaiting('placed.bin');
      const at = h.ack('placed.bin');
      await sleep(900);
      await h.post('/api/send', { text: 'chat does not count here' });
      await waitFor(() => h.discs().length, 5000, 'the hang-up');
      await sleep(1500);
      const d = h.discs();
      check(d.length === 1 && d[0] - at >= 1400 && d[0] - at <= 2500, `${d.length} DISCONNECT, ${secs(d[0] - at)} after the ACK (wanted one, about 1.5 s)`);
      check(count(h.st, DONE) + count(h.st, OLD_LINE) === 0, `${count(h.st, DONE) + count(h.st, OLD_LINE)} log line(s) from the setting (wanted none)`);
    }, { settings: { autoDisconnectAfterFile: on } }));
  }

  await scenario('queue-link-manual', 'a file sent by hand on such a link: relayHangUp closes it, not the setting', () => withVarde(async (h) => {
    h.f.autoAnswer = new Set(['K1PER']);
    h.since = Date.now();
    await h.post_file('placed.bin', noise(600, 17), 'K1PER');
    await waitFor(() => connected(h.st), 6000, 'the queue\'s call');
    await h.greet(); // reported already, or the wait for a first report would hide an immediate DISCONNECT
    await h.awaiting('placed.bin');
    h.ack('placed.bin');
    await sleep(200);
    await h.send('by-hand.bin');
    const at = h.ack('by-hand.bin');
    await waitFor(() => h.discs().length, 5000, 'the hang-up');
    await sleep(1500);
    const d = h.discs();
    check(d.length === 1 && d[0] - at >= 1400 && d[0] - at <= 2500, `${d.length} DISCONNECT, ${secs(d[0] - at)} after the ACK (wanted one, about 1.5 s)`);
    check(count(h.st, DONE) + count(h.st, OLD_LINE) === 0, `${count(h.st, DONE) + count(h.st, OLD_LINE)} log line(s) from the setting (wanted none)`);
  }));

  await scenario('two-way', 'two Ortoo stations, both on, files crossing: both delivered, then a hang-up', twoWay);
  await scenario('vara-same', 'VARA FM: byte for byte what it was at 1f946f3, setting off and on', varaSame);
}

async function twoWay() {
  const cmds = [];
  const mock = startMockNet({ control: 0, rate: 4000, airScale: 0.25, stations: { N3LO: 7800, W6ABC: 7810 }, hear: [['N3LO', 'W6ABC']] }, { quiet: true });
  mock.events.on('log', (line) => {
    const m = /^\+\s*[\d.]+ s {2}(\S+)\s+> (DISCONNECT|ABORT)$/.exec(line);
    if (m) cmds.push({ at: Date.now(), call: m[1], l: m[2] });
  });
  const A = startOrtoo({ call: 'N3LO', port: 7800, http: 3381, kissPort: 7802, settings: ON });
  const B = startOrtoo({ call: 'W6ABC', port: 7810, http: 3382, kissPort: 7812, settings: ON });
  try {
    await waitFor(() => online(A) && online(B), 20000, 'both online');
    await sleep(800);
    await must(api(A, 'POST', '/api/connect', { callsign: 'W6ABC' }), 'connect');
    await waitFor(() => connected(A) && connected(B), 10000, 'linked');
    await sleep(1000);
    const small = noise(2000, 18);
    const big = noise(30000, 19);
    await must(api(A, 'POST', '/api/sendfile', small, fileHeaders('small.bin')), 'N3LO sendfile');
    await must(api(B, 'POST', '/api/sendfile', big, fileHeaders('big.bin')), 'W6ABC sendfile');
    await waitFor(() => idle(A) && idle(B), 45000, 'the hang-up').catch((err) => check(false, err.message));
    const status = async (st, name) => ((await rowOf(st, name)) || {}).status;
    const saved = (st, name, data) => fs.existsSync(path.join(st.files, name)) && fs.readFileSync(path.join(st.files, name)).equals(data);
    check(await status(A, 'small.bin') === 'delivered' && saved(B, 'small.bin', small), `small.bin: ${await status(A, 'small.bin')}`);
    check(await status(B, 'big.bin') === 'delivered' && saved(A, 'big.bin', big), `big.bin: ${await status(B, 'big.bin')}`);
    const last = Math.max(0, ...[A, B].flatMap((st) => st.logs.filter((l) => /^(✓ Delivered|Received file)/.test(l.text)).map((l) => l.at)));
    check(cmds.length > 0 && cmds.every((c) => c.l === 'DISCONNECT'), `commands: ${cmds.map((c) => `${c.call} ${c.l}`).join(', ') || 'none'}`);
    check(cmds.length > 0 && cmds[0].at - last >= QUIET - 200, `first hang-up ${cmds.length ? secs(cmds[0].at - last) : 'never'} after the last file (wanted ${secs(QUIET)} of quiet)`);
    check(count(A, DONE) + count(B, DONE) > 0 && count(A, OLD_LINE) + count(B, OLD_LINE) === 0,
      `new line ${count(A, DONE) + count(B, DONE)}, old line ${count(A, OLD_LINE) + count(B, OLD_LINE)} (wanted the new one only)`);
  } finally {
    await stopOrtoo(A);
    await stopOrtoo(B);
    mock.stop();
  }
}

async function varaSame() {
  const git = (...a) => execFileSync('git', a, { cwd: REPO, encoding: 'utf8' }).trim();
  const base = path.join(workdir, `baseline-${BASELINE_REV}`);
  for (const f of git('ls-tree', '-r', '--name-only', BASELINE_REV).split('\n').filter(Boolean)) {
    if (!/^(server\.js|deliveries\.js|relay-store\.js|form-loader\.js|package\.json|settings\.default\.json|public\/|forms\/)/.test(f)) continue;
    const to = path.join(base, f);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.writeFileSync(to, execFileSync('git', ['show', `${BASELINE_REV}:${f}`], { cwd: REPO }));
  }
  const f = fakeVara(7840);
  let kiss = [];
  const kissSocks = new Set();
  const kissSrv = net.createServer((s) => {
    kissSocks.add(s);
    s.on('data', (d) => kiss.push(d));
    s.on('error', () => {});
    s.on('close', () => kissSocks.delete(s));
  }).listen(7842, '127.0.0.1');

  const runOnce = async (serverJs, on) => {
    f.reset();
    kiss = [];
    const st = startOrtoo({ call: 'V0ARA', port: 7840, http: 3385, kissPort: 7842, settings: { autoDisconnectAfterFile: on }, serverJs });
    await waitFor(() => online(st) && st.state.kiss === 'online', 20000, 'V0ARA online');
    await sleep(1000);
    const answers = [];
    const delays = [];
    const post = async (p, body, headers) => { const r = await api(st, 'POST', p, body, headers); answers.push(`${p} ${r.status} ${JSON.stringify(r.json)}`); };
    const link = async (incoming) => {
      if (!incoming) {
        await post('/api/connect', { callsign: 'K1ABC' });
        await waitFor(() => f.calling, 3000, 'CONNECT');
      }
      f.calling = false;
      f.linked = true;
      f.say(incoming ? 'CONNECTED K1ABC V0ARA NARROW' : 'CONNECTED V0ARA K1ABC NARROW');
      await waitFor(() => connected(st), 3000, 'connected');
      await sleep(300);
    };
    const after = async (what, from) => {
      await sleep(1000);
      const d = f.find(/^DISCONNECT$/, from);
      delays.push({ what, ms: d ? d.at - from : null });
      if (connected(st)) await post('/api/disconnect', {});
      await waitFor(() => idle(st), 5000, 'idle');
      await sleep(500);
    };
    // sent
    await link(false);
    await post('/api/sendfile', noise(700, 20), fileHeaders('out.bin'));
    f.say('BUFFER 700');
    await sleep(200);
    let at = Date.now();
    f.say('BUFFER 0');
    await after('sent', at);
    // sent just after chat both ways, the peer called
    await link(true);
    await post('/api/send', { text: 'here it comes' });
    f.sendData(Buffer.from('2 ok', 'latin1'));
    await sleep(200);
    await post('/api/sendfile', noise(700, 21), fileHeaders('chat.bin'));
    f.say('BUFFER 700');
    await sleep(200);
    at = Date.now();
    f.say('BUFFER 0');
    await after('sent after chat', at);
    // received (.json: ACK broadcast on KISS)
    for (const name of ['in.bin', 'in.json']) {
      await link(true);
      at = Date.now();
      f.sendData(fileFrame(name, name.endsWith('.json') ? Buffer.from('{"a":1}') : noise(700, 22)));
      await after(`received ${name}`, at);
    }
    // received while ours is still sending
    await link(false);
    await post('/api/sendfile', noise(2000, 23), fileHeaders('crossing.bin'));
    f.say('BUFFER 2000');
    await sleep(200);
    at = Date.now();
    f.sendData(fileFrame('crossed.bin', noise(700, 24)));
    await after('received while sending', at);

    const plain = (s) => s.split(st.files).join('<files>').replace(/\d{4}-\d\d-\d\d \d\d:\d\d/g, '<time>');
    const rec = {
      cmd: f.lines.map((x) => x.l),
      data: Buffer.concat(f.data).toString('hex'),
      kiss: Buffer.from(Buffer.concat(kiss).toString('latin1').replace(/\d{4}-\d\d-\d\d \d\d:\d\d/g, '<time>'), 'latin1').toString('hex'),
      log: st.logs.map((l) => `${l.kind}: ${plain(l.text)}`).filter((l) => !/KISS/.test(l)),
      answers,
      delays,
    };
    await stopOrtoo(st);
    f.kick();
    for (const s of kissSocks) s.destroy();
    await sleep(400);
    return rec;
  };
  try {
    for (const on of [false, true]) {
      const label = `setting ${on ? 'on' : 'off'}`;
      const before = await runOnce(path.join(base, 'server.js'), on);
      const now = await runOnce(SERVER_JS, on);
      for (const k of ['cmd', 'data', 'kiss', 'log', 'answers']) {
        const same = JSON.stringify(before[k]) === JSON.stringify(now[k]);
        check(same, `${label}, ${k}: ${same ? `identical (${before[k].length})` : `differ\n      before: ${JSON.stringify(before[k])}\n      now:    ${JSON.stringify(now[k])}`}`);
      }
      const asExpected = (r) => r.delays.every((d) => (on ? d.ms !== null && d.ms <= 300 : d.ms === null));
      check(asExpected(before) && asExpected(now),
        `${label}, automatic DISCONNECT (wanted ${on ? 'at once' : 'none'}): ${now.delays.map((d) => `${d.what} ${d.ms === null ? 'none' : `${d.ms} ms`}`).join(', ')}`);
    }
  } finally {
    f.stop();
    for (const s of kissSocks) s.destroy();
    kissSrv.close();
  }
}

async function main() {
  out(`workdir ${workdir}`);
  let fatal = null;
  try { await run(); } catch (err) { fatal = err; }
  for (const st of [...stations]) await stopOrtoo(st);
  console.log('');
  for (const r of results) {
    console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name.padEnd(19)} ${r.title}  (${r.secs} s)`);
    for (const c of r.checks.filter((x) => !x.ok)) console.log(`        FAIL ${c.what}`);
  }
  if (fatal) console.log(`ERROR ${fatal.stack}`);
  const passed = results.filter((r) => r.ok).length;
  const allPass = !fatal && results.length > 0 && passed === results.length;
  console.log(`\n${passed} passed, ${results.length - passed} failed (of ${results.length})${allPass ? ' - ALL PASS' : ''}`);
  console.log(`logs: ${workdir}`);
  process.exit(allPass ? 0 : 1);
}
main();
