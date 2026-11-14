// broadcast-test.js — CQ and unconnected Broadcast over a VardeFM-style KISS
// port (the fork's Unproto bursts), on tools/mock-net.js.
//
//   node tools/broadcast-test.js [workdir] [--only name,name]
//
// "mock-*" scenarios talk to mock-net's KISS ports directly (no Ortoo) and
// check that the mock behaves like the fork. The others start one Ortoo server
// per station (node server.js, each with its own settings file and folders in
// workdir) and drive them through the HTTP API. Your own settings.json is never
// touched, and no server is ever pointed at KISS port 8100.
//
// Network: N3LO <-> W6ABC <-> W6DEF <-> N3LO-5 (mock-net's default chain),
// on ports 8500/8510/8520/8530 (KISS = +2) so it can run beside relay-test.

'use strict';

const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');
const { startMockNet } = require('./mock-net');

const SERVER_JS = path.join(__dirname, '..', 'server.js');
const AIR_SCALE = 0.25; // Unproto air time x0.25: same order of events, faster
const STATIONS = [
  { call: 'N3LO', port: 8500, http: 3181 },
  { call: 'W6ABC', port: 8510, http: 3182 },
  { call: 'W6DEF', port: 8520, http: 3183 },
  { call: 'N3LO-5', port: 8530, http: 3184 },
];
const [A, R1, R2, B] = STATIONS;
const kissPortOf = (st) => st.port + 2;

const args = process.argv.slice(2);
const onlyArg = args.indexOf('--only');
const only = onlyArg !== -1 ? args[onlyArg + 1].split(',') : null;
const workdir = args.find((a, i) => !a.startsWith('--') && args[i - 1] !== '--only')
  || fs.mkdtempSync(path.join(os.tmpdir(), 'ortoo-broadcast-test-'));

const t0 = Date.now();
const out = (...p) => console.log(`[${String(((Date.now() - t0) / 1000).toFixed(1)).padStart(6)} s]`, ...p);
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });

// ------------------------------------------------------------------- mock --

const mockLog = [];
const mock = startMockNet({
  control: 0,
  rate: 4000,
  airScale: AIR_SCALE,
  stations: Object.fromEntries(STATIONS.map((s) => [s.call, s.port])),
  hear: [[A.call, R1.call], [R1.call, R2.call], [R2.call, B.call]],
}, { quiet: true });
mock.events.on('log', (l) => mockLog.push(l));
const kissIn = [];  // frames written by a KISS client: { from, hex, text, held, at }
const bursts = [];  // bursts on the air: { from, to, level, ncw, size, frames, at }
const kissDrops = [];
mock.events.on('kiss', (k) => kissIn.push({ ...k, at: Date.now() }));
mock.events.on('burst', (b) => bursts.push({ ...b, at: Date.now() }));
mock.events.on('kissdrop', (d) => kissDrops.push(d));

// ------------------------------------------------------------ AX.25 / KISS --

function ax25Addr(call, last, width = 6, h = false) {
  const m = /^([A-Z0-9]+)(?:-(\d+))?$/.exec(call);
  const b = Buffer.alloc(width + 1);
  const base = m[1].padEnd(width, ' ');
  for (let i = 0; i < width; i++) b[i] = base.charCodeAt(i) << 1;
  b[width] = 0x60 | (Number(m[2] || 0) << 1) | (h ? 0x80 : 0) | (last ? 1 : 0);
  return b;
}
// One KISS data frame (type byte first, unescaped): UI frame dest/src/digis + text.
function uiFrame(dest, src, text, { digis = [], type = 0 } = {}) {
  const w = type === 1 ? 7 : 6;
  return Buffer.concat([
    Buffer.from([type]),
    ax25Addr(dest, false, w), ax25Addr(src, digis.length === 0, w),
    ...digis.map((d, i) => ax25Addr(d, i === digis.length - 1, w)),
    Buffer.from([0x03, 0xf0]), Buffer.isBuffer(text) ? text : Buffer.from(text, 'utf8'),
  ]);
}
function kissEncode(frame) {
  const o = [0xc0];
  for (const b of frame) { if (b === 0xc0) o.push(0xdb, 0xdc); else if (b === 0xdb) o.push(0xdb, 0xdd); else o.push(b); }
  o.push(0xc0);
  return Buffer.from(o);
}
function kissUnescape(buf) {
  const o = [];
  for (let i = 0; i < buf.length; i++) {
    if (buf[i] === 0xdb && i + 1 < buf.length) { o.push(buf[i + 1] === 0xdc ? 0xc0 : buf[i + 1] === 0xdd ? 0xdb : buf[i + 1]); i++; } else o.push(buf[i]);
  }
  return Buffer.from(o);
}

// A raw KISS client on a station's KISS port: .frames = frames received (unescaped).
function kissClient(st) {
  return new Promise((resolve, reject) => {
    const sock = net.createConnection({ host: '127.0.0.1', port: kissPortOf(st) });
    const c = { sock, frames: [], send: (f) => sock.write(kissEncode(f)), close: () => sock.destroy() };
    let buf = Buffer.alloc(0);
    sock.on('data', (d) => {
      buf = Buffer.concat([buf, d]);
      let end;
      while ((end = buf.indexOf(0xc0, 1)) !== -1) {
        const body = buf.subarray(buf[0] === 0xc0 ? 1 : 0, end);
        buf = buf.subarray(end);
        if (body.length) c.frames.push(kissUnescape(body));
      }
    });
    sock.once('connect', () => resolve(c));
    sock.once('error', reject);
  });
}

// A raw command-port client (stands in for Ortoo in the mock-only scenarios).
function cmdClient(st) {
  return new Promise((resolve, reject) => {
    const sock = net.createConnection({ host: '127.0.0.1', port: st.port });
    const c = { lines: [], send: (l) => sock.write(`${l}\r`), close: () => sock.destroy() };
    let buf = '';
    sock.setEncoding('latin1');
    sock.on('data', (d) => {
      buf += d;
      let i;
      while ((i = buf.search(/[\r\n]/)) !== -1) { const l = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (l) c.lines.push(l); }
    });
    sock.once('connect', () => resolve(c));
    sock.once('error', reject);
  });
}

async function waitFor(fn, ms, what) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out after ${Math.round(ms / 1000)} s waiting for ${what}`);
    await sleep(100);
  }
}

// --------------------------------------------------------------- scenarios --

const results = [];
let checks = [];
const check = (ok, what) => { checks.push({ ok: !!ok, what }); out(`   ${ok ? 'ok  ' : 'FAIL'} ${what}`); };
const sameFrames = (got, sent) => got.length === sent.length && got.every((f, i) => f.equals(sent[i]));

const scenarios = [];
const scenario = (name, title, fn) => scenarios.push({ name, title, fn });

// ---- the mock behaves like the fork ----

scenario('mock-batch', 'frames written together share one burst, arrive byte-identical, never echoed', async () => {
  const [ka, kb, kc] = [await kissClient(A), await kissClient(R1), await kissClient(R2)];
  const sent = [uiFrame('ALL', 'N3LO', 'one'), uiFrame('ALL', 'N3LO', Buffer.from([0x74, 0x77, 0x6f, 0x20, 0xc0, 0xdb, 0x20, 0x45, 0x53, 0x43])), uiFrame('CQ', 'N3LO', '', { type: 1 })];
  const b0 = bursts.length;
  sent.forEach((f) => ka.send(f));
  await waitFor(() => kb.frames.length >= 3, 8000, 'W6ABC to get 3 frames');
  await sleep(500);
  const mine = bursts.slice(b0).filter((b) => b.from === 'N3LO');
  check(mine.length === 1 && mine[0].frames.length === 3, `one burst with 3 frames (bursts: ${mine.map((b) => b.frames.length).join(', ')})`);
  check(sameFrames(kb.frames, sent), 'W6ABC got the 3 frames byte-identical, in order (type byte, FEND/FESC bytes included)');
  check(ka.frames.length === 0, 'not echoed to the sender');
  check(kc.frames.length === 0, 'W6DEF (does not hear N3LO) got nothing');
  [ka, kb, kc].forEach((k) => k.close());
});

scenario('mock-split', '10 frames of 100 bytes: 2 per level-0 burst (291 bytes), order kept', async () => {
  const [ka, kb] = [await kissClient(A), await kissClient(R1)];
  const sent = Array.from({ length: 10 }, (_, i) => uiFrame('ALL', 'N3LO', `line ${String(i + 1).padStart(2, '0')} `.padEnd(83, 'x')));
  check(sent[0].length === 100, `frame size ${sent[0].length} bytes`);
  const b0 = bursts.length;
  sent.forEach((f) => ka.send(f));
  await waitFor(() => kb.frames.length >= 10, 30000, 'W6ABC to get 10 frames');
  const mine = bursts.slice(b0).filter((b) => b.from === 'N3LO');
  check(mine.length === 5 && mine.every((b) => b.frames.length === 2 && b.level === 0 && b.size <= 291),
    `5 level-0 bursts of 2 frames (${mine.map((b) => `${b.frames.length}@L${b.level}/${b.size}B`).join(' ')})`);
  check(sameFrames(kb.frames, sent), 'all 10 arrived byte-identical, in order');
  [ka, kb].forEach((k) => k.close());
});

scenario('mock-size', 'a frame too big for level 0 goes at level 1; one over 727 bytes is dropped', async () => {
  const [ka, kb] = [await kissClient(A), await kissClient(R1)];
  const big = uiFrame('ALL', 'N3LO', 'b'.repeat(400));
  const huge = uiFrame('ALL', 'N3LO', 'h'.repeat(800));
  const b0 = bursts.length;
  const d0 = kissDrops.length;
  ka.send(huge);
  ka.send(big);
  await waitFor(() => kb.frames.length >= 1, 10000, 'W6ABC to get the 400-byte frame');
  await sleep(1500);
  const mine = bursts.slice(b0).filter((b) => b.from === 'N3LO');
  check(mine.length === 1 && mine[0].level === 1, `400-byte frame sent at level ${mine[0] && mine[0].level}`);
  check(kb.frames.length === 1 && kb.frames[0].equals(big), 'only the 400-byte frame arrived');
  check(kissDrops.slice(d0).some((d) => d.why === 'too long'), 'the 800-byte frame was dropped as too long');
  [ka, kb].forEach((k) => k.close());
});

scenario('mock-commands', 'KISS commands (TXDELAY etc.) are ignored; type 1 with data is sent', async () => {
  const [ka, kb] = [await kissClient(A), await kissClient(R1)];
  ka.send(Buffer.from([0x01, 0x20]));        // TXDELAY 32
  ka.send(Buffer.from([0x02, 0x3f]));        // P
  ka.send(Buffer.from([0xff]));              // Return
  const cq = uiFrame('CQ', 'N3LO', '', { type: 1 });
  ka.send(cq);
  await waitFor(() => kb.frames.length >= 1, 8000, 'W6ABC to get the CQ');
  await sleep(1500);
  check(kb.frames.length === 1 && kb.frames[0].equals(cq), `only the type-1 CQ arrived (${kb.frames.length} frame(s))`);
  [ka, kb].forEach((k) => k.close());
});

scenario('mock-hold', 'frames written during a session wait until it ends', async () => {
  const [ca, cb] = [await cmdClient(A), await cmdClient(R1)];
  ca.send('MYCALL N3LO'); cb.send('MYCALL W6ABC'); cb.send('LISTEN ON');
  ca.send('CONNECT N3LO W6ABC');
  await waitFor(() => ca.lines.some((l) => /^CONNECTED/.test(l)), 5000, 'N3LO-W6ABC link');
  const [ka, kb, kc] = [await kissClient(A), await kissClient(R1), await kissClient(R2)];
  const f = uiFrame('ALL', 'N3LO', 'written during the session');
  ka.send(f);
  await sleep(4000);
  check(kb.frames.length === 0, 'not sent while N3LO is in a session');
  check(kissIn.some((k) => k.from === 'N3LO' && k.held), 'mock log marks it held');
  ca.send('DISCONNECT');
  await waitFor(() => ca.lines.some((l) => l === 'DISCONNECTED'), 15000, 'link down');
  const downAt = Date.now();
  await waitFor(() => kb.frames.length >= 1, 8000, 'held frame after the session');
  check(kb.frames[0].equals(f), `sent after the session ended (${Date.now() - downAt} ms later)`);
  check(kc.frames.length === 0, 'W6DEF still got nothing');
  [ka, kb, kc, ca, cb].forEach((k) => k.close());
  await sleep(300);
});

scenario('mock-busy', 'a station that hears a session waits for it before sending', async () => {
  const [cb, cc] = [await cmdClient(R1), await cmdClient(R2)];
  cb.send('MYCALL W6ABC'); cc.send('MYCALL W6DEF'); cc.send('LISTEN ON');
  cb.send('CONNECT W6ABC W6DEF');
  await waitFor(() => cb.lines.some((l) => /^CONNECTED/.test(l)), 5000, 'W6ABC-W6DEF link');
  const [ka, kb] = [await kissClient(A), await kissClient(R1)];
  ka.send(uiFrame('ALL', 'N3LO', 'N3LO hears W6ABC busy'));
  await sleep(3000);
  check(kb.frames.length === 0, 'N3LO (hears W6ABC in a session) has not sent');
  cb.send('DISCONNECT');
  await waitFor(() => cb.lines.some((l) => l === 'DISCONNECTED'), 15000, 'link down');
  await waitFor(() => kb.frames.length >= 1, 8000, 'the frame after the channel cleared');
  check(true, 'sent once the channel was clear');
  [ka, kb, cb, cc].forEach((k) => k.close());
  await sleep(300);
});

scenario('mock-queue', 'more than 64 frames waiting: the oldest are dropped', async () => {
  const [ca, cb] = [await cmdClient(A), await cmdClient(R1)];
  ca.send('MYCALL N3LO'); cb.send('MYCALL W6ABC'); cb.send('LISTEN ON');
  ca.send('CONNECT N3LO W6ABC');
  await waitFor(() => ca.lines.some((l) => /^CONNECTED/.test(l)), 5000, 'N3LO-W6ABC link');
  const ka = await kissClient(A);
  const d0 = kissDrops.length;
  for (let i = 0; i < 70; i++) ka.send(uiFrame('ALL', 'N3LO', `q${i}`));
  await sleep(500);
  const st = mock.status().stations.find((s) => s.call === 'N3LO');
  check(st.unprotoQueued === 64, `64 frames waiting (${st.unprotoQueued})`);
  check(kissDrops.slice(d0).filter((d) => d.why === 'queue full').length === 6, '6 oldest dropped');
  // Clean up without putting 64 frames on the air: empty the mock's queue first.
  mock.stations.get('N3LO').uQueue.length = 0;
  mock.stations.get('N3LO').uBytes = 0;
  ca.send('ABORT');
  ka.close(); ca.close(); cb.close();
  await sleep(300);
});

// ------------------------------------------------------------------- run --

let finished = false;
(async () => {
  out(`workdir ${workdir}`);
  for (const sc of scenarios) {
    if (only && !only.includes(sc.name)) continue;
    out(`--- ${sc.name}: ${sc.title}`);
    checks = [];
    const s0 = Date.now();
    try {
      await sc.fn();
    } catch (err) {
      checks.push({ ok: false, what: `error: ${err.message}` });
      out(`   FAIL error: ${err.message}`);
    }
    results.push({ name: sc.name, title: sc.title, ok: checks.length > 0 && checks.every((c) => c.ok), secs: Math.round((Date.now() - s0) / 1000) });
  }
  finished = true;
  fs.writeFileSync(path.join(workdir, 'mock-net.log'), `${mockLog.join('\n')}\n`);
  mock.stop();
  console.log('');
  for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name.padEnd(14)} ${r.title}  (${r.secs} s)`);
  const passed = results.filter((r) => r.ok).length;
  console.log(`\n${passed} passed, ${results.length - passed} failed (of ${results.length})${passed === results.length ? ' - ALL PASS' : ''}`);
  console.log(`logs: ${workdir}`);
  process.exit(passed === results.length ? 0 : 1);
})();
