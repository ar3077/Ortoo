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
// on ports 8500/8510/8520/8530 (KISS = +2) so it can run beside relay-test,
// plus K0STK (8540, hears nobody) whose Ortoo points at a dead KISS port
// (8549), like stock VardeFM.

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
  stations: { ...Object.fromEntries(STATIONS.map((s) => [s.call, s.port])), K0STK: 8540, 'W6ABC~2': 8550 }, // K0STK and W6ABC~2 hear nobody (until relay-twins)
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

// ---- Ortoo servers (one per station) ----

const TIME_SCALE = 1 / 60; // relay retries after 2 s instead of 2 min
// A station whose KISS port doesn't answer: like stock VardeFM (no KISS port).
const STOCK = { call: 'K0STK', port: 8540, http: 3185, kissPort: 8549 };
// A second station called W6ABC (relay-twins); its mock name is W6ABC~2.
const TWIN = { call: 'W6ABC~2', callsign: 'W6ABC', port: 8550, http: 3187 };
const ORTOOS = [...STATIONS, STOCK, TWIN];

function startOrtoo(st) {
  st.dir = path.join(workdir, st.call);
  st.files = path.join(st.dir, 'files');
  fs.mkdirSync(st.files, { recursive: true });
  st.settingsPath = path.join(st.dir, 'settings.json');
  fs.writeFileSync(st.settingsPath, JSON.stringify({
    callsign: st.callsign || st.call, varaHost: '127.0.0.1', varaCmdPort: st.port, varaDataPort: st.port + 1,
    httpPort: st.http, listen: true, modem: 'auto', saveLog: false, autoDisconnectAfterFile: false,
    downloadDir: st.files, relayFiles: true,
    kissHost: '127.0.0.1', kissPort: st.kissPort || kissPortOf(st), // never 8100
  }, null, 2));
  st.logs = [];
  st.state = null;
  const outFile = fs.openSync(path.join(st.dir, 'server.out'), 'a');
  st.proc = spawn(process.execPath, [SERVER_JS], {
    env: { ...process.env, ORTOO_SETTINGS: st.settingsPath, PORT: String(st.http), ORTOO_TIME_SCALE: String(TIME_SCALE) },
    stdio: ['ignore', outFile, outFile],
    windowsHide: true,
  });
  watch(st);
}

function watch(st) {
  const retry = () => { if (!finished) setTimeout(() => watch(st), 300); };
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
        if (ev[1] === 'init') { st.state = d.state; st.logs = d.log.slice(); } // lines written before we connected
        if (ev[1] === 'state') st.state = d;
        if (ev[1] === 'log') st.logs.push(d);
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

const debugLog = (st) => { try { return fs.readFileSync(path.join(st.dir, 'ortoo-debug.log'), 'utf8'); } catch { return ''; } };
const logHas = (st, re) => st.logs.find((l) => re.test(l.text)) || null;
const sysLines = (st, re) => st.logs.filter((l) => l.kind === 'sys' && re.test(l.text));
let ortoosUp = false;

async function ensureOrtoos() {
  if (ortoosUp) return;
  ortoosUp = true;
  for (const st of ORTOOS) startOrtoo(st);
  await waitFor(() => ORTOOS.every((s) => s.state && s.state.vara === 'online' && s.state.modem), 30000, 'all Ortoo servers online');
  await waitFor(() => STATIONS.every((s) => s.state.kiss === 'online'), 15000, 'KISS connected on the 4 stations');
}

// Frames on the air from one station since index b0, as "src>dest,digis: text".
const airFrom = (call, b0) => bursts.slice(b0).filter((b) => b.from === call).flatMap((b) => b.frames.map((f) => f.text));

// ---- Ortoo on VardeFM with a KISS port ----

scenario('probe', 'VardeFM: the KISS port is probed and connected; one line in the display', async () => {
  await ensureOrtoos();
  for (const st of STATIONS) {
    const line = sysLines(st, /KISS port .* connected: CQ and unconnected Broadcast available/);
    check(st.state.kiss === 'online' && line.length === 1, `${st.call}: KISS online, "${line[0] && line[0].text}"`);
  }
  check(STATIONS.every((s) => s.state.modem.caps.kiss === 'probe'), 'caps.kiss is "probe" on VardeFM');
  check(!STATIONS.some((s) => sysLines(s, /CQ and unconnected Broadcast not available/).length), 'no "not available" line on stations with a KISS port');
});

scenario('cq', 'CQ from N3LO goes out as a KISS frame; W6ABC shows it, W6DEF does not hear it', async () => {
  await ensureOrtoos();
  const b0 = bursts.length;
  const r = await api(A, 'POST', '/api/cq');
  check(r.status === 200 && r.json.via === 'kiss', `POST /api/cq -> ${r.status} via ${r.json && r.json.via}`);
  await waitFor(() => logHas(R1, /^CQ from N3LO$/), 10000, 'W6ABC to show the CQ');
  check(true, 'W6ABC: "CQ from N3LO"');
  const air = airFrom('N3LO', b0);
  check(air.length === 1 && /^N3LO>CQ: $/.test(air[0]), `on the air: ${JSON.stringify(air)}`);
  const cqHex = (kissIn.filter((k) => k.from === 'N3LO').pop() || {}).hex;
  check(cqHex === uiFrame('CQ', 'N3LO', '').toString('hex'), `KISS type 0, standard AX.25 (6-character addresses): ${cqHex}`);
  await sleep(1000);
  check(!logHas(R2, /CQ from N3LO/), 'W6DEF (out of range) did not show it');
});

let lastCqViaAt = 0; // last CQ via W6ABC (cq-via, own-repeat): relay-cq sends the same CQ again

scenario('cq-via', 'CQ via the Broadcast Vias: type 0, digipeater path W6ABC,W6DEF in the address field', async () => {
  await ensureOrtoos();
  await sleep(5000); // a CQ from the same station within 5 s isn't shown again (the "cq" scenario's)
  let r = await api(A, 'POST', '/api/settings', { broadcastVias: ['W6ABC', 'W6DEF'] });
  check(r.status === 200, 'Broadcast Vias saved on N3LO: W6ABC, W6DEF');
  const b0 = bursts.length;
  const k0 = kissIn.length;
  r = await api(A, 'POST', '/api/cq');
  lastCqViaAt = Date.now();
  check(r.status === 200 && JSON.stringify(r.json.digis) === '["W6ABC","W6DEF"]', `POST /api/cq -> ${r.status} ${JSON.stringify(r.json)}`);
  await waitFor(() => logHas(R1, /^CQ from N3LO via W6ABC W6DEF$/), 10000, 'W6ABC to show the CQ with its path');
  check(true, 'W6ABC: "CQ from N3LO via W6ABC W6DEF"');
  const sent = kissIn.slice(k0).filter((k) => k.from === 'N3LO');
  check(sent.length === 1 && sent[0].hex === uiFrame('CQ', 'N3LO', '', { digis: ['W6ABC', 'W6DEF'] }).toString('hex'),
    `frame = standard AX.25 type 0: ${sent[0] && sent[0].hex}`);
  check(JSON.stringify(airFrom('N3LO', b0)) === JSON.stringify(['N3LO>CQ,W6ABC,W6DEF: ']), `on the air: ${JSON.stringify(airFrom('N3LO', b0))} (no H bits: nobody has repeated it)`);
  check(!!logHas(A, /^CQ sent via W6ABC, W6DEF$/), 'N3LO: "CQ sent via W6ABC, W6DEF"');
  await api(A, 'POST', '/api/settings', { broadcastVias: [] });
});

scenario('bc-via', 'Broadcast with Via 1 / Via 2: type 0 frames with the path; 7-char call -> type 1, all 7 wide', async () => {
  await ensureOrtoos();
  const b0 = bursts.length;
  let r = await api(A, 'POST', '/api/broadcast', { text: 'via line one\nvia line two', via1: 'W6ABC', via2: 'W6DEF' });
  check(r.status === 200 && r.json.packets === 2, `POST /api/broadcast via W6ABC, W6DEF -> ${r.status}`);
  await waitFor(() => R1.logs.filter((l) => l.kind === 'rx' && /^via line (one|two)$/.test(l.text)).length === 2, 10000, 'W6ABC to show 2 lines');
  const rx = R1.logs.filter((l) => l.kind === 'rx' && /^via line/.test(l.text));
  check(rx.every((l) => l.peer === 'N3LO' && JSON.stringify(l.digis) === '["W6ABC","W6DEF"]'), `W6ABC shows them from N3LO with digis ${JSON.stringify(rx[0].digis)}`);
  check(JSON.stringify(airFrom('N3LO', b0)) === JSON.stringify(['N3LO>ALL,W6ABC,W6DEF: via line one', 'N3LO>ALL,W6ABC,W6DEF: via line two']),
    `on the air: ${JSON.stringify(airFrom('N3LO', b0))}`);
  check(!!logHas(A, /^Broadcast to ALL: 2 lines = 2 packets via KISS \(unconnected\), via W6ABC, W6DEF$/), 'N3LO: "Broadcast to ALL: … via W6ABC, W6DEF"');

  const k0 = kissIn.length;
  const b1 = bursts.length;
  r = await api(A, 'POST', '/api/broadcast', { text: 'wide path', via1: 'KD9ABCD' });
  check(r.status === 200, `via a 7-character call (KD9ABCD) -> ${r.status} ${r.json && r.json.error ? r.json.error : ''}`);
  await waitFor(() => logHas(R1, /^wide path$/), 10000, 'W6ABC to show the 7-wide frame');
  const sent = kissIn.slice(k0).filter((k) => k.from === 'N3LO');
  check(sent.length === 1 && sent[0].hex === uiFrame('ALL', 'N3LO', 'wide path', { digis: ['KD9ABCD'], type: 1 }).toString('hex'),
    `type 1, every address 7 wide: ${sent[0] && sent[0].hex.slice(0, 50)}…`);
  check(JSON.stringify(airFrom('N3LO', b1)) === JSON.stringify(['N3LO>ALL,KD9ABCD: wide path']), 'decodes as N3LO>ALL,KD9ABCD');
  const wl = logHas(R1, /^wide path$/);
  check(wl.peer === 'N3LO' && JSON.stringify(wl.digis) === '["KD9ABCD"]', `W6ABC decodes it: from ${wl.peer} via ${JSON.stringify(wl.digis)}`);

  r = await api(A, 'POST', '/api/broadcast', { text: 'me', via1: 'N3LO' });
  check(r.status === 400 && /own callsign/.test(r.json.error), `own call as Via -> ${r.status} "${r.json.error}"`);
});

// The Broadcast dialog's Send, byte for byte as public/app.js sends it:
// api('/api/broadcast', { text, via1, via2 }) = fetch POST, JSON, with the
// page's Origin. No /api/settings call: the broadcast alone must save the Vias.
scenario('bc-via-ui', 'dialog Send with Via 1 = N3LO-5: frame carries the via, Vias saved, CQ uses them', async () => {
  await ensureOrtoos();
  const origin = { Origin: `http://127.0.0.1:${A.http}` };
  let r = await api(A, 'POST', '/api/settings', { broadcastVias: [] }, origin);
  check(r.status === 200 && JSON.stringify(r.json.broadcastVias) === '[]', 'N3LO starts with no Broadcast Vias');
  const k0 = kissIn.length;
  r = await api(A, 'POST', '/api/broadcast', { text: 'Relay test 1', via1: 'n3lo-5 ', via2: '' }, origin);
  check(r.status === 200 && r.json.packets === 1, `POST /api/broadcast {via1: "n3lo-5 "} -> ${r.status} ${r.json && r.json.error ? r.json.error : ''}`);
  await waitFor(() => kissIn.slice(k0).some((k) => k.from === 'N3LO'), 5000, 'N3LO\'s KISS frame');
  const sent = kissIn.slice(k0).filter((k) => k.from === 'N3LO');
  const want = uiFrame('ALL', 'N3LO', 'Relay test 1', { digis: ['N3LO-5'] }).toString('hex');
  check(sent.length === 1 && sent[0].hex === want, `KISS frame N3LO>ALL,N3LO-5 (H bit clear, end bit on the via): ${sent[0] && sent[0].hex}`);
  check(sent.length === 1 && /^N3LO>ALL,N3LO-5: Relay test 1$/.test(sent[0].text), `decodes as ${sent[0] && sent[0].text}`);
  r = await api(A, 'GET', '/api/settings');
  check(JSON.stringify(r.json.broadcastVias) === '["N3LO-5"]', `GET /api/settings broadcastVias = ${JSON.stringify(r.json.broadcastVias)} (what the dialog shows on reopen)`);
  const onDisk = JSON.parse(fs.readFileSync(A.settingsPath, 'utf8')).broadcastVias;
  check(JSON.stringify(onDisk) === '["N3LO-5"]', `settings.json broadcastVias = ${JSON.stringify(onDisk)}`);

  const k1 = kissIn.length;
  r = await api(A, 'POST', '/api/cq', {}, origin);
  check(r.status === 200 && JSON.stringify(r.json.digis) === '["N3LO-5"]', `POST /api/cq uses the saved Vias -> ${JSON.stringify(r.json)}`);
  await waitFor(() => kissIn.slice(k1).some((k) => k.from === 'N3LO'), 5000, 'N3LO\'s CQ frame');
  const cq = kissIn.slice(k1).filter((k) => k.from === 'N3LO');
  check(cq.length === 1 && cq[0].hex === uiFrame('CQ', 'N3LO', '', { digis: ['N3LO-5'] }).toString('hex'), `CQ frame N3LO>CQ,N3LO-5: ${cq[0] && cq[0].hex}`);

  r = await api(A, 'POST', '/api/broadcast', { text: 'bad via', via1: 'N3LO/5' }, origin);
  check(r.status === 400 && /not a valid callsign/.test(r.json.error), `invalid Via refused, not dropped -> ${r.status} "${r.json && r.json.error}"`);
  r = await api(A, 'GET', '/api/settings');
  check(JSON.stringify(r.json.broadcastVias) === '["N3LO-5"]', 'a refused broadcast leaves the saved Vias alone');
  await api(A, 'POST', '/api/settings', { broadcastVias: [] }, origin);
  await sleep(5000); // a later CQ from N3LO within 5 s wouldn't be shown again
});

// (2h 0b) The CQ dialog's Send: POST /api/cq { via1, via2 }, as public/app.js
// sends it. Present (even ""), they are the path; sent, they are saved as the
// Broadcast Vias (one path for both); refused, nothing is saved. W9ZZZ / W8ZZZ
// are no station here: nobody repeats them.
scenario('cq-via-api', '(2h 0b) CQ with via1/via2: they are the path (empty = direct, Via 2 alone = one hop), saved after it goes; bad Via / own call: 400, nothing saved; linked: {} on the link, with via1/via2 409 (review 1), nothing saved', async () => {
  await ensureOrtoos();
  const origin = { Origin: `http://127.0.0.1:${A.http}` };
  const saved = async () => JSON.stringify((await api(A, 'GET', '/api/settings')).json.broadcastVias);
  const onDisk = () => JSON.stringify(JSON.parse(fs.readFileSync(A.settingsPath, 'utf8')).broadcastVias);
  const cqFrom = async (body, what) => {
    const k0 = kissIn.length;
    const r = await api(A, 'POST', '/api/cq', body, origin);
    if (r.status === 200) await waitFor(() => kissIn.slice(k0).some((k) => k.from === 'N3LO'), 5000, `N3LO's CQ frame (${what})`).catch(() => null);
    else await sleep(1000);
    return { r, sent: kissIn.slice(k0).filter((k) => k.from === 'N3LO') };
  };
  const cqHex = (digis) => uiFrame('CQ', 'N3LO', '', { digis }).toString('hex');
  let r = await api(A, 'POST', '/api/settings', { broadcastVias: ['W9ZZZ'] }, origin);
  check(r.status === 200 && await saved() === '["W9ZZZ"]', 'N3LO starts with Broadcast Vias ["W9ZZZ"]');

  let c = await cqFrom({ via1: 'w8zzz ', via2: '' }, 'via1 w8zzz');
  check(c.r.status === 200 && c.r.json.via === 'kiss' && JSON.stringify(c.r.json.digis) === '["W8ZZZ"]', `{via1: "w8zzz ", via2: ""} -> ${c.r.status} ${JSON.stringify(c.r.json)}`);
  check(c.sent.length === 1 && c.sent[0].hex === cqHex(['W8ZZZ']), `frame N3LO>CQ,W8ZZZ (not the saved W9ZZZ): ${c.sent.map((k) => k.text).join(' | ')}`);
  check(await saved() === '["W8ZZZ"]' && onDisk() === '["W8ZZZ"]', `saved after it went: GET ${await saved()}, settings.json ${onDisk()}`);
  await sleep(5000);

  c = await cqFrom({ via1: '', via2: '' }, 'both empty');
  check(c.r.status === 200 && JSON.stringify(c.r.json.digis) === '[]', `{via1: "", via2: ""} -> ${c.r.status} ${JSON.stringify(c.r.json)}`);
  check(c.sent.length === 1 && c.sent[0].hex === cqHex([]), `frame N3LO>CQ, no path (empty fields = direct, not the saved Vias): ${c.sent.map((k) => k.text).join(' | ')}`);
  check(await saved() === '[]' && onDisk() === '[]', `saved as cleared: GET ${await saved()}, settings.json ${onDisk()}`);
  await sleep(5000);

  c = await cqFrom({ via1: '', via2: 'W7ZZZ' }, 'Via 2 alone');
  check(c.r.status === 200 && c.sent.length === 1 && c.sent[0].hex === cqHex(['W7ZZZ']), `Via 2 alone -> one hop N3LO>CQ,W7ZZZ: ${c.r.status} ${c.sent.map((k) => k.text).join(' | ')}`);
  check(await saved() === '["W7ZZZ"]', `saved ${await saved()}`);
  await sleep(5000);

  c = await cqFrom({ via1: 'N3LO/5', via2: '' }, 'bad Via');
  check(c.r.status === 400 && /^Via "N3LO\/5" is not a valid callsign$/.test(c.r.json && c.r.json.error), `bad Via -> ${c.r.status} "${c.r.json && c.r.json.error}" (Broadcast's text)`);
  check(!c.sent.length && await saved() === '["W7ZZZ"]', `nothing sent (${c.sent.length}), saved unchanged ${await saved()}`);
  c = await cqFrom({ via1: 'W8ZZZ', via2: 'n3lo' }, 'own call');
  check(c.r.status === 400 && /^Your own callsign can't be a Via$/.test(c.r.json && c.r.json.error), `own call as Via 2 -> ${c.r.status} "${c.r.json && c.r.json.error}" (Broadcast's text)`);
  check(!c.sent.length && await saved() === '["W7ZZZ"]', `nothing sent (${c.sent.length}), saved unchanged ${await saved()}`);

  await api(A, 'POST', '/api/settings', { broadcastVias: ['W7ZZZ'] }, origin); // on its own
  c = await cqFrom({}, 'no via keys');
  check(c.r.status === 200 && c.sent.length === 1 && c.sent[0].hex === cqHex(['W7ZZZ']), `{} -> the saved Vias, as before: ${c.r.status} ${c.sent.map((k) => k.text).join(' | ')}`);
  await sleep(5000);

  await api(A, 'POST', '/api/settings', { broadcastVias: ['W7ZZZ'] }, origin); // this part on its own
  r = await api(A, 'POST', '/api/connect', { callsign: 'W6ABC' }, origin);
  await waitFor(() => A.state.session === 'connected', 20000, 'N3LO-W6ABC link').catch(() => null);
  check(A.state.session === 'connected', `linked to W6ABC (${r.status}, ${A.state.session})`);
  const k0 = kissIn.length;
  const cqDe = () => R1.logs.filter((l) => l.text === 'CQ DE N3LO K').length;
  const q0 = cqDe();
  // (review 1) The CQ dialog was opened before the link came up: its Send CQ (via1/via2
  // present) must not turn into a CQ to the one linked station.
  r = await api(A, 'POST', '/api/cq', { via1: 'W8ZZZ', via2: '' }, origin);
  check(r.status === 409 && /^Linked with W6ABC now: this CQ was not sent\./.test(r.json && r.json.error), `linked, {via1: "W8ZZZ"} (the dialog's Send CQ) -> 409, not sent: ${r.status} ${JSON.stringify(r.json)}`);
  await sleep(1500);
  check(cqDe() === q0 && !kissIn.slice(k0).some((k) => k.from === 'N3LO'), `nothing sent: no "CQ DE N3LO K" at W6ABC (${cqDe() - q0}), no KISS frame`);
  check(await saved() === '["W7ZZZ"]', `nothing saved: ${await saved()}`);
  r = await api(A, 'POST', '/api/cq', {}, origin);
  check(r.status === 200 && r.json.via === 'link', `linked, {} (CQ while linked) -> ${r.status} ${JSON.stringify(r.json)} (on the link)`);
  await waitFor(() => cqDe() > q0, 10000, 'W6ABC to get "CQ DE N3LO K"').catch(() => null);
  check(cqDe() === q0 + 1 && !kissIn.slice(k0).some((k) => k.from === 'N3LO'), 'W6ABC got "CQ DE N3LO K" on the link once; no KISS frame');
  check(await saved() === '["W7ZZZ"]', `linked CQ saves nothing: ${await saved()}`);
  await api(A, 'POST', '/api/disconnect', {}, origin);
  await waitFor(() => A.state.session === 'idle' && R1.state.session === 'idle', 20000, 'link down').catch(() => null);
  await api(A, 'POST', '/api/settings', { broadcastVias: [] }, origin);
  await sleep(5000);
});

scenario('broadcast', '3-line unconnected Broadcast from W6DEF reaches W6ABC and N3LO-5, line by line', async () => {
  await ensureOrtoos();
  const lines = ['Net tonight 20:00', 'Check-ins on 145.550', 'Ortoo / VardeFM test'];
  const b0 = bursts.length;
  const r = await api(R2, 'POST', '/api/broadcast', { text: lines.join('\n') });
  check(r.status === 200 && r.json.via === 'kiss' && r.json.packets === 3, `POST /api/broadcast -> ${r.status} ${JSON.stringify(r.json)}`);
  for (const st of [R1, B]) {
    await waitFor(() => lines.every((t) => st.logs.some((l) => l.kind === 'rx' && l.text === t && l.peer === 'W6DEF')), 15000, `${st.call} to show 3 lines`);
    const got = st.logs.filter((l) => l.kind === 'rx' && l.peer === 'W6DEF').map((l) => l.text);
    check(JSON.stringify(got.slice(-3)) === JSON.stringify(lines), `${st.call} shows the 3 lines in order, from W6DEF`);
  }
  const own = airFrom('W6DEF', b0).filter((t) => /^W6DEF>ALL: /.test(t)); // not W6DEF's repeats of other stations' frames
  check(JSON.stringify(own) === JSON.stringify(lines.map((t) => `W6DEF>ALL: ${t}`)), 'on the air: 3 UI frames to ALL, in order');
  check(!logHas(A, /Net tonight/), 'N3LO (out of range) did not get it');
});

// (p018 round 2) The Comms monitor: GET /api/monitor and the 'monitor' / 'monitor-sn' events.
scenario('monitor', 'the Comms monitor: our CQ and Broadcast as TX lines, heard ones as CQ / BCST with their S/N (filled in once the reading comes); Heard\'s "Last heard on"', async () => {
  await ensureOrtoos();
  const mon = async (st) => { const r = await api(st, 'GET', '/api/monitor'); return Array.isArray(r.json) ? r.json : []; };
  const a0 = (await mon(A)).length; const w0 = (await mon(R1)).length;
  check((await api(A, 'POST', '/api/cq')).status === 200, 'N3LO: CQ');
  await waitFor(async () => (await mon(R1)).slice(w0).some((l) => l.kind === 'CQ'), 10000, 'W6ABC: a CQ line');
  const tx = (await mon(A)).slice(a0).filter((l) => l.kind === 'TX');
  check(tx.length === 1 && tx[0].text === 'N3LO: CQ' && tx[0].db === null && Number.isInteger(tx[0].id) && typeof tx[0].ts === 'number', `N3LO: one TX line ${JSON.stringify(tx)}`);
  const cq = await waitFor(async () => (await mon(R1)).slice(w0).find((l) => l.kind === 'CQ' && l.db !== null), 8000, 'W6ABC: the CQ\'s S/N');
  check(cq.text === 'N3LO: CQ' && typeof cq.db === 'number', `W6ABC: ${JSON.stringify(cq)}`);
  const h = ((await api(R1, 'GET', '/api/heard')).json || []).find((x) => x.callsign === 'N3LO');
  check(h && h.lastOn === 'CQ', `W6ABC's Heard: N3LO last heard on "${h && h.lastOn}"`);
  // a broadcast from W6DEF: TX there, BCST at W6ABC
  const r0 = (await mon(R1)).length; const d0 = (await mon(R2)).length;
  check((await api(R2, 'POST', '/api/broadcast', { text: 'Monitor one\nMonitor two' })).status === 200, 'W6DEF: a 2-line Broadcast');
  const bc = await waitFor(async () => { const l = (await mon(R1)).slice(r0).filter((x) => x.kind === 'BCST'); return l.length >= 2 && l; }, 15000, 'W6ABC: 2 BCST lines');
  check(JSON.stringify(bc.map((l) => l.text)) === JSON.stringify(['W6DEF: Monitor one', 'W6DEF: Monitor two']), `W6ABC: ${JSON.stringify(bc.map((l) => l.text))}`);
  check(await waitFor(async () => (await mon(R1)).slice(r0).filter((x) => x.kind === 'BCST').every((l) => typeof l.db === 'number'), 8000, 'their S/N').then(() => true, () => false), 'W6ABC: both with their S/N');
  const dtx = (await mon(R2)).slice(d0).filter((l) => l.kind === 'TX').map((l) => l.text);
  check(JSON.stringify(dtx) === JSON.stringify(['W6DEF: Monitor one', 'W6DEF: Monitor two']), `W6DEF: its 2 TX lines ${JSON.stringify(dtx)}`);
  const hw = ((await api(R1, 'GET', '/api/heard')).json || []).find((x) => x.callsign === 'W6DEF');
  check(hw && hw.lastOn === 'Broadcast', `W6ABC's Heard: W6DEF last heard on "${hw && hw.lastOn}"`);
  const all = await mon(R1);
  check(all.every((l, i) => !i || (l.id > all[i - 1].id && l.ts >= all[i - 1].ts)), 'ids and times in order');
  const src = fs.readFileSync(SERVER_JS, 'utf8');
  check(/const MONITOR_MAX = 500;/.test(src), 'the last 500 lines kept (MONITOR_MAX), in memory only');
});

scenario('noack', 'files with KISS connected: only in-session ACK/NACK, zero UI frames on the air', async () => {
  await ensureOrtoos();
  // Earlier scenarios' digipeats may still be on their way; start on a quiet net.
  await waitFor(() => !kissIn.length || Date.now() - kissIn[kissIn.length - 1].at > 8000, 60000, 'no KISS traffic for 8 s');
  const k0 = kissIn.length;
  // 1. a .json file N3LO -> W6ABC, confirmed in the session
  const small = Buffer.from(`${JSON.stringify({ form: 'TEST', rows: Array.from({ length: 30 }, (_, i) => ({ i, t: `row ${i}` })) }, null, 2)}\n`);
  let r = await api(A, 'POST', '/api/sendfile', small, { 'Content-Type': 'application/octet-stream', 'X-Filename': 'noack-1.json', 'X-To': 'W6ABC' });
  check(r.status === 200, `send noack-1.json -> ${r.status}`);
  await waitFor(() => logHas(R1, /^Received file noack-1\.json .*confirmation sent/), 30000, 'W6ABC to confirm noack-1.json');
  check(true, 'W6ABC: "Received file noack-1.json … confirmation sent" (in session)');
  await waitFor(() => A.state.session === 'idle' && !A.state.relayQueue, 30000, 'N3LO done');
  // 2. a larger file, the path cut halfway: W6ABC's copy is incomplete (NACK INCOMPLETE path)
  const big = Buffer.from(Array.from({ length: 30000 }, () => Math.floor(Math.random() * 256)));
  r = await api(A, 'POST', '/api/sendfile', big, { 'Content-Type': 'application/octet-stream', 'X-Filename': 'noack-2.json', 'X-To': 'W6ABC' });
  check(r.status === 200, `send noack-2.json (30 KB) -> ${r.status}`);
  await waitFor(() => R1.state && R1.state.transfer && R1.state.transfer.direction === 'rx' && R1.state.transfer.done > 4000, 30000, 'W6ABC receiving');
  mock.setHear('N3LO', 'W6ABC', false);
  await waitFor(() => logHas(R1, /incomplete/i), 20000, 'W6ABC to report the incomplete file');
  check(true, `W6ABC: "${logHas(R1, /incomplete/i).text}"`);
  await sleep(1500);
  // (No KISS ACK / NACK path is left to guard: the frame count below is the check.)
  mock.setHear('N3LO', 'W6ABC', true);
  await waitFor(() => A.state.session === 'idle' && !A.state.relayQueue, 90000, 'N3LO to deliver noack-2.json after the path is back');
  check(!!logHas(R1, /^Received file noack-2\.json .*confirmation sent/), 'noack-2.json delivered and confirmed in session on the retry');
  // From the two file stations, or any ACK/NACK text from anyone (other stations
  // may still digipeat frames held while these links were on the air).
  const frames = kissIn.slice(k0).filter((k) => ['N3LO', 'W6ABC'].includes(k.from) || /\x08(N?ACK)\x08/.test(k.text));
  const others = kissIn.slice(k0).length - frames.length;
  if (others) out(`   (${others} digipeated frame(s) from other stations meanwhile, not counted)`);
  check(frames.length === 0, `UI frames written to any KISS port during the transfers: ${frames.length}${frames.length ? ` (${frames.map((f) => f.text).join(' | ')})` : ''}`);
});

// H bits set on the named digipeaters of a frame built by uiFrame() (type 0).
function withH(frame, digiIdx) {
  const f = Buffer.from(frame);
  for (const i of digiIdx) f[1 + 7 * (2 + i) + 6] |= 0x80;
  return f;
}

scenario('dedupe', 'receiver dedupe: a copy by another path is dropped; a 2nd copy by the same path is a 2nd identical line', async () => {
  await ensureOrtoos();
  // W6DEF hears W6ABC and N3LO-5. Stand-ins on their KISS ports play K1XYZ's
  // frame: as repeated by W6ABC, then by N3LO-5 (W6ABC* N3LO-5*), then W6ABC again.
  // Copies are counted per path: the N3LO-5 copy is the 1st by its path (1
  // shown: dropped); the second W6ABC copy is the 2nd by W6ABC's path, which
  // can't be told from the same line sent twice, so it is shown (the same-call
  // twin trade-off, see relay-twins).
  const [kr1, kb] = [await kissClient(R1), await kissClient(B)];
  const base = uiFrame('ALL', 'K1XYZ', 'dedupe test 1', { digis: ['W6ABC', 'N3LO-5'] });
  kr1.send(withH(base, [0]));
  await waitFor(() => logHas(R2, /^dedupe test 1$/), 10000, 'W6DEF to show the first copy');
  kb.send(withH(base, [0, 1]));
  await waitFor(() => /duplicate dropped, key \w+ K1XYZ>ALL,W6ABC\*,N3LO-5\*.*dedupe test 1/.test(debugLog(R2)), 15000, 'the N3LO-5 copy dropped in W6DEF\'s debug log');
  kr1.send(withH(base, [0]));
  await waitFor(() => R2.logs.filter((l) => l.text === 'dedupe test 1').length >= 2, 15000, 'W6DEF to show the second W6ABC copy');
  await sleep(500);
  const shown = R2.logs.filter((l) => l.text === 'dedupe test 1');
  check(shown.length === 2, `W6DEF shows it twice: the W6ABC copies (${shown.length}), not the N3LO-5 one`);
  const lines = debugLog(R2).split('\n').filter((l) => /duplicate dropped/.test(l) && /dedupe test 1/.test(l));
  check(lines.length === 1 && /this copy repeated by N3LO-5; first copy \d+ ms ago, repeated by W6ABC/.test(lines[0]), `debug: ${(lines[0] || '').replace(/^\[[^\]]+\] /, '')}`);
  check(/K1XYZ>ALL,W6ABC\*,N3LO-5 "dedupe test 1", key \w+: copy 2 by this path, shown again/.test(debugLog(R2)), 'debug: the second W6ABC copy "shown again"');
  // A different text is not a duplicate.
  kr1.send(withH(uiFrame('ALL', 'K1XYZ', 'dedupe test 2', { digis: ['W6ABC', 'N3LO-5'] }), [0]));
  await waitFor(() => logHas(R2, /^dedupe test 2$/), 10000, 'W6DEF to show a different line');
  check(true, 'a different line from the same station is shown');
  [kr1, kb].forEach((k) => k.close());
});

scenario('own-repeat', 'own frame heard back through a digipeater: "Broadcast repeated by W6ABC", not shown as received', async () => {
  await ensureOrtoos();
  // A stand-in on W6ABC's KISS port repeats N3LO's 3-line broadcast (H bit on W6ABC).
  const kr1 = await kissClient(R1);
  // Count only this scenario's lines: bc-via's broadcast is also repeated by
  // W6ABC, and the line is shown once per 30 s, so it may or may not be in the log.
  const a0 = A.logs.length;
  const lines = ['own one', 'own two', 'own three'];
  for (const t of lines) kr1.send(withH(uiFrame('ALL', 'N3LO', t, { digis: ['W6ABC'] }), [0]));
  await waitFor(() => A.logs.slice(a0).some((l) => /^Broadcast repeated by W6ABC$/.test(l.text)), 10000, 'N3LO to show "Broadcast repeated by W6ABC"');
  await sleep(1500);
  check(A.logs.slice(a0).filter((l) => /^Broadcast repeated by W6ABC$/.test(l.text)).length === 1, 'one "Broadcast repeated by W6ABC" line for the 3 frames');
  check(!A.logs.some((l) => l.kind === 'rx' && lines.includes(l.text)), 'not shown as a received broadcast');
  kr1.send(withH(uiFrame('CQ', 'N3LO', '', { digis: ['W6ABC'] }), [0]));
  lastCqViaAt = Date.now(); // 'CQ repeated by W6ABC' is shown once per 30 s: relay-cq waits for that too
  await waitFor(() => logHas(A, /^CQ repeated by W6ABC$/), 10000, 'N3LO to show "CQ repeated by W6ABC"');
  check(true, '"CQ repeated by W6ABC" for a repeated CQ');
  check(!logHas(A, /^CQ from N3LO/), 'own CQ not shown as "CQ from N3LO"');
  kr1.close();
});

// (p018 round 3) The Comms monitor lists every copy heard: a repeat by another path is a line of its
// own, with its path; "*" marks the digipeaters that had repeated that copy. The chat is unchanged.
scenario('monitor-copies', '(p018 round 3) the Comms monitor: every copy heard, a repeat by another path too, each with its path (* = repeated it) and S/N; our own frames heard back too; the chat still shows one', async () => {
  await ensureOrtoos();
  const mon = async (st) => { const r = await api(st, 'GET', '/api/monitor'); return Array.isArray(r.json) ? r.json : []; };
  const tag = `mon copy ${Date.now().toString(36).slice(-5)}`;
  const [kr1, kb] = [await kissClient(R1), await kissClient(B)];
  const base = uiFrame('ALL', 'K1XYZ', tag, { digis: ['W6ABC', 'N3LO-5'] });
  kr1.send(withH(base, [0]));
  await waitFor(() => logHas(R2, new RegExp(`^${tag}$`)), 10000, 'W6DEF to show the first copy');
  kb.send(withH(base, [0, 1]));
  const want = [`K1XYZ via W6ABC*,N3LO-5: ${tag}`, `K1XYZ via W6ABC*,N3LO-5*: ${tag}`];
  const got = await waitFor(async () => {
    const l = (await mon(R2)).filter((x) => x.text.endsWith(`: ${tag}`));
    return want.every((w) => l.some((x) => x.text === w)) && l;
  }, 15000, "W6DEF's monitor to list both copies").catch(() => null);
  check(!!got, `W6DEF's monitor: both copies, each with its path ${JSON.stringify(got ? got.map((x) => x.text) : null)}`);
  check(!!got && got.every((x) => x.kind === 'BCST'), 'each a BCST line');
  const sn = await waitFor(async () => {
    const l = (await mon(R2)).filter((x) => want.includes(x.text));
    return l.length >= 2 && l.every((x) => typeof x.db === 'number') && l;
  }, 8000, 'their S/N').catch(() => null);
  check(!!sn, `each copy with its own S/N ${JSON.stringify(sn ? sn.map((x) => x.db) : null)}`);
  await sleep(1000);
  check(R2.logs.filter((l) => l.text === tag).length === 1, 'the chat shows it once: the copy by another path is dropped there, as before');
  // a CQ, heard direct and then repeated by W6ABC: two lines; the chat one "CQ from K1XYZ"
  const c0 = (await mon(R2)).length; const l0 = R2.logs.length;
  kr1.send(uiFrame('CQ', 'K1XYZ', '', { digis: ['W6ABC'] }));
  await sleep(300);
  kr1.send(withH(uiFrame('CQ', 'K1XYZ', '', { digis: ['W6ABC'] }), [0]));
  const cq = await waitFor(async () => {
    const l = (await mon(R2)).slice(c0).filter((x) => x.kind === 'CQ' && /^K1XYZ /.test(x.text)).map((x) => x.text);
    return l.length >= 2 && l;
  }, 10000, "W6DEF's monitor: the two CQ copies").catch(() => null);
  check(JSON.stringify(cq) === JSON.stringify(['K1XYZ via W6ABC: CQ', 'K1XYZ via W6ABC*: CQ']), `two CQ lines, direct then repeated ${JSON.stringify(cq)}`);
  await sleep(1000);
  check(R2.logs.slice(l0).filter((l) => /^CQ from K1XYZ/.test(l.text)).length === 1, 'the chat: one "CQ from K1XYZ"');
  // our own broadcast heard back through W6ABC: in N3LO's monitor as heard, not in its chat
  const own = `${tag} own`;
  const m0 = (await mon(A)).length;
  kr1.send(withH(uiFrame('ALL', 'N3LO', own, { digis: ['W6ABC'] }), [0]));
  const o = await waitFor(async () => (await mon(A)).slice(m0).find((x) => x.text === `N3LO via W6ABC*: ${own}`), 10000, "N3LO's monitor: its own frame repeated").catch(() => null);
  check(!!o && o.kind === 'BCST', `N3LO's monitor: ${JSON.stringify(o)}`);
  check(!A.logs.some((l) => l.kind === 'rx' && l.text === own), "not in N3LO's chat as received");
  [kr1, kb].forEach((k) => k.close());
});

// ---- Relay broadcasts (digipeating) ----

const runId = Date.now().toString(36).slice(-4); // unique texts: the receiver dedupe keeps keys 60 s
const textFrom = (st, b0, re) => airFrom(st, b0).filter((t) => re.test(t));
const rxCount = (st, text) => st.logs.filter((l) => l.kind === 'rx' && l.text === text).length;

scenario('relay-cq', 'CQ via W6ABC,W6DEF: each repeats once after 1-3 s, H bits set in turn; N3LO-5 hears it', async () => {
  await ensureOrtoos();
  // The same CQ as cq-via's (a CQ has no text, so the same key): it must be
  // repeated and shown again once the 30 s dedupe window has passed.
  const wait = lastCqViaAt ? Math.max(0, lastCqViaAt + 31000 - Date.now()) : 5000;
  if (lastCqViaAt) out(`   (waiting ${Math.round(wait / 1000)} s: the last CQ via W6ABC was ${Math.round((Date.now() - lastCqViaAt) / 1000)} s ago)`);
  await sleep(wait);
  await api(A, 'POST', '/api/settings', { broadcastVias: ['W6ABC', 'W6DEF'] });
  const l0 = B.logs.length;
  const r0 = R1.logs.length;
  const a0 = A.logs.length;
  const b0 = bursts.length;
  const k0 = kissIn.length;
  const r = await api(A, 'POST', '/api/cq');
  check(r.status === 200, `N3LO: POST /api/cq via W6ABC, W6DEF -> ${r.status}`);
  await waitFor(() => B.logs.slice(l0).some((l) => /^CQ from N3LO via W6ABC W6DEF$/.test(l.text)), 20000, 'N3LO-5 to show the CQ');
  check(true, 'N3LO-5 (two hops away): "CQ from N3LO via W6ABC W6DEF"');
  await sleep(6000); // anything more would be a loop
  const air = bursts.slice(b0).flatMap((b) => b.frames.map((f) => `${b.from}: ${f.text}`)).filter((t) => /N3LO>CQ/.test(t));
  check(JSON.stringify(air) === JSON.stringify(['N3LO: N3LO>CQ,W6ABC,W6DEF: ', 'W6ABC: N3LO>CQ,W6ABC*,W6DEF: ', 'W6DEF: N3LO>CQ,W6ABC*,W6DEF*: ']),
    `on the air, in order, nothing more after 6 s: ${JSON.stringify(air)}`);
  const firstAir = bursts.slice(b0).find((b) => b.from === 'N3LO');
  const relayIn = kissIn.slice(k0).find((k) => k.from === 'W6ABC');
  const delay = relayIn.at - firstAir.at;
  check(delay >= 1000 && delay <= 3300, `W6ABC wrote its copy ${delay} ms after hearing it (1-3 s)`);
  check(relayIn.hex === withH(uiFrame('CQ', 'N3LO', '', { digis: ['W6ABC', 'W6DEF'] }), [0]).toString('hex'), 'W6ABC\'s copy is the frame byte for byte with its H bit set');
  check(R1.logs.slice(r0).some((l) => /^Repeated CQ from N3LO$/.test(l.text)), 'W6ABC: "Repeated CQ from N3LO"');
  check(A.logs.slice(a0).some((l) => /^CQ repeated by W6ABC$/.test(l.text)), 'N3LO: "CQ repeated by W6ABC" (again: the last one was over 30 s ago)');
  await api(A, 'POST', '/api/settings', { broadcastVias: [] });
});

scenario('relay-10', '10-line broadcast via W6ABC,W6DEF: N3LO-5 gets all 10 once, in order, byte-identical text', async () => {
  await ensureOrtoos();
  const lines = Array.from({ length: 10 }, (_, i) => `R${runId} line ${String(i + 1).padStart(2, '0')} of the relay test`);
  const b0 = bursts.length;
  const r = await api(A, 'POST', '/api/broadcast', { text: lines.join('\n'), via1: 'W6ABC', via2: 'W6DEF' });
  check(r.status === 200 && r.json.packets === 10, `N3LO: 10 lines via W6ABC, W6DEF -> ${r.status}`);
  await waitFor(() => lines.every((t) => rxCount(B, t) >= 1), 90000, 'N3LO-5 to show all 10 lines');
  await sleep(6000);
  const got = B.logs.filter((l) => l.kind === 'rx' && lines.includes(l.text));
  check(JSON.stringify(got.map((l) => l.text)) === JSON.stringify(lines), 'N3LO-5 shows the 10 lines once each, in order');
  check(got.every((l) => l.peer === 'N3LO' && JSON.stringify(l.digis) === '["W6ABC","W6DEF"]'), 'from N3LO via W6ABC, W6DEF');
  check(lines.every((t) => rxCount(R1, t) === 1) && lines.every((t) => rxCount(R2, t) === 1), 'W6ABC and W6DEF show each line once (repeats heard back are dropped)');
  const byW6DEF = textFrom('W6DEF', b0, new RegExp(`R${runId}`));
  check(JSON.stringify(byW6DEF) === JSON.stringify(lines.map((t) => `N3LO>ALL,W6ABC*,W6DEF*: ${t}`)), 'W6DEF repeated all 10, in order, both H bits set');
  check(textFrom('W6ABC', b0, new RegExp(`R${runId}`)).length === 10 && textFrom('N3LO-5', b0, /./).length === 0, 'W6ABC repeated each once; N3LO-5 (not in the path) none');
  const batches = R1.logs.filter((l) => /^Repeated broadcast from N3LO/.test(l.text)).map((l) => l.text);
  check(batches.length >= 1, `W6ABC's display: ${JSON.stringify(batches)}`);
});

scenario('relay-off', 'Relay broadcasts off at W6ABC: shown there, not repeated', async () => {
  await ensureOrtoos();
  let r = await api(R1, 'POST', '/api/settings', { relayBroadcasts: false });
  check(r.status === 200, 'W6ABC: Relay broadcasts off');
  const text = `R${runId} relay off`;
  r = await api(A, 'POST', '/api/broadcast', { text, via1: 'W6ABC', via2: 'W6DEF' });
  await waitFor(() => rxCount(R1, text) === 1, 10000, 'W6ABC to show it');
  await sleep(5000);
  check(rxCount(R2, text) === 0, 'W6DEF did not get it');
  check(/relay: not repeated \(Relay broadcasts is off\): N3LO>ALL,W6ABC,W6DEF "R\w+ relay off"/.test(debugLog(R1)), 'W6ABC debug: not repeated (Relay broadcasts is off)');
  r = await api(R1, 'POST', '/api/settings', { relayBroadcasts: true });
  const saved = JSON.parse(fs.readFileSync(R1.settingsPath, 'utf8'));
  check(r.status === 200 && saved.relayBroadcasts === true, 'back on, saved in its settings.json');
});

scenario('relay-session', 'a session starts while a repeat waits: held, repeated once after it (channel quiet 2 s)', async () => {
  await ensureOrtoos();
  const text = `R${runId} session`;
  const b0 = bursts.length;
  const k0 = kissIn.length;
  await api(A, 'POST', '/api/broadcast', { text, via1: 'W6ABC', via2: 'W6DEF' });
  await waitFor(() => rxCount(R1, text) === 1, 10000, 'W6ABC to show it');
  const r = await api(R1, 'POST', '/api/connect', { callsign: 'W6DEF' });
  check(r.status === 200, `W6ABC calls W6DEF at once -> ${r.status}`);
  await waitFor(() => R1.state.session === 'connected', 10000, 'W6ABC-W6DEF link');
  await sleep(3000);
  await api(R1, 'POST', '/api/disconnect', {});
  await waitFor(() => R1.state.session === 'idle' && R2.state.session === 'idle', 15000, 'link down');
  const downAt = Date.now();
  check(!kissIn.slice(k0).some((k) => k.from === 'W6ABC'), 'nothing written to W6ABC\'s KISS port during the session');
  await waitFor(() => rxCount(R2, text) >= 1, 15000, 'W6DEF to get the held repeat');
  await sleep(5000);
  const wrote = kissIn.slice(k0).filter((k) => k.from === 'W6ABC');
  check(wrote.length === 1 && wrote[0].at - downAt >= 1500, `W6ABC wrote it once, ${wrote[0] && ((wrote[0].at - downAt) / 1000).toFixed(1)} s after the session ended (channel quiet 2 s)`);
  check(textFrom('W6ABC', b0, new RegExp(text)).length === 1 && rxCount(R2, text) === 1, 'repeated once after the session; W6DEF shows it once');
  check(new RegExp(`relay: 1 frame\\(s\\) held until the session \\(\\w+\\) ends`).test(debugLog(R1)), 'W6ABC debug: "relay: 1 frame(s) held until the session … ends"');
});

scenario('relay-cancel', 'a copy with our slot already used arrives while ours waits: ours is cancelled', async () => {
  await ensureOrtoos();
  const ka = await kissClient(A); // stands in for K1XYZ and for another "W6ABC", both heard by W6ABC
  const text = `R${runId} cancel`;
  const k0 = kissIn.length;
  const orig = uiFrame('ALL', 'K1XYZ', text, { digis: ['W6ABC'] });
  // Both in one burst (frames within 0.3 s share one): the copy with W6ABC's
  // slot used reaches W6ABC right after the original, well inside its 1-3 s
  // repeat delay. Sent after the original was shown, it arrived ~1.4 s later
  // and lost to a short delay now and then.
  ka.send(orig);
  ka.send(withH(orig, [0]));
  await waitFor(() => rxCount(R1, text) === 1, 10000, 'W6ABC to show it');
  await sleep(5000);
  check(!kissIn.slice(k0).some((k) => k.from === 'W6ABC'), 'W6ABC wrote nothing to its KISS port');
  check(new RegExp(`relay: cancelled K1XYZ>ALL,W6ABC\\* "${text}", key \\w+: already repeated by W6ABC`).test(debugLog(R1)), 'W6ABC debug: "relay: cancelled … already repeated by W6ABC"');
  check(rxCount(R1, text) === 1, 'and shows it once');
  ka.close();
});

scenario('relay-twins', 'two stations named W6ABC: W6DEF shows each line once per repeat (both usually repeat: known trade-off)', async () => {
  await ensureOrtoos();
  for (const [a, b] of [['N3LO', 'W6ABC~2'], ['W6ABC~2', 'W6DEF'], ['W6ABC', 'W6ABC~2']]) mock.setHear(a, b, true);
  let cancels = 0;
  let both = 0;
  for (let i = 1; i <= 3; i++) {
    const text = `R${runId} twin ${i}`;
    const b0 = bursts.length;
    await api(A, 'POST', '/api/broadcast', { text, via1: 'W6ABC' });
    await waitFor(() => rxCount(R2, text) >= 1, 15000, `W6DEF to show twin ${i}`);
    await sleep(5000);
    const reps = textFrom('W6ABC', b0, new RegExp(text)).length + textFrom('W6ABC~2', b0, new RegExp(text)).length;
    const c = (`${debugLog(R1)}${debugLog(TWIN)}`.match(new RegExp(`relay: cancelled N3LO>ALL,W6ABC\\* "${text}"`, 'g')) || []).length;
    cancels += c;
    if (reps === 2) both++;
    // Two copies by the same path (W6ABC*) look like the same line sent twice: shown once per repeat.
    check(reps >= 1 && reps <= 2 && rxCount(R2, text) === reps, `twin ${i}: repeated ${reps} time(s), ${c} cancel(s); W6DEF shows it ${rxCount(R2, text)} time(s), once per repeat`);
  }
  check(true, `over 3 broadcasts: ${cancels} cancelled, ${both} repeated by both (a cancel needs the delays 1+ s apart, so both usually repeat; then receivers that hear only the twins show it twice)`);
  for (const [a, b] of [['N3LO', 'W6ABC~2'], ['W6ABC~2', 'W6DEF'], ['W6ABC', 'W6ABC~2']]) mock.setHear(a, b, false);
});

scenario('kiss-restart', 'W6ABC\'s KISS port closes mid-net and comes back: one line each way, CQ off/on, held repeat sent once', async () => {
  await ensureOrtoos();
  const l0 = R1.logs.length;
  const b0 = bursts.length;
  const text = `R${runId} restart`;
  await api(A, 'POST', '/api/broadcast', { text, via1: 'W6ABC', via2: 'W6DEF' });
  await waitFor(() => rxCount(R1, text) === 1, 10000, 'W6ABC to show it (its repeat now waits 1-3 s)');
  mock.setKiss('W6ABC', false);
  const downAt = Date.now();
  await waitFor(() => R1.state.kiss !== 'online', 5000, 'W6ABC to see its KISS port gone');
  let r = await api(R1, 'POST', '/api/cq');
  check(r.status === 409 && /no KISS port answering/.test(r.json.error), `KISS down: CQ -> ${r.status} "${r.json.error}"`);
  r = await api(R1, 'POST', '/api/broadcast', { text: 'while down' });
  check(r.status === 409, `KISS down: Broadcast -> ${r.status}`);
  await sleep(4000);
  check(/relay: KISS port down; 1 frame\(s\) held until it is back/.test(debugLog(R1)), 'W6ABC debug: the waiting repeat is held');
  mock.setKiss('W6ABC', true);
  const upAt = Date.now();
  await waitFor(() => R1.state.kiss === 'online', 15000, 'W6ABC to reconnect');
  check(Date.now() - upAt <= 11000, `reconnected ${((Date.now() - upAt) / 1000).toFixed(1)} s after the port came back (${((Date.now() - downAt) / 1000).toFixed(1)} s after it closed)`);
  await waitFor(() => rxCount(R2, text) >= 1, 15000, 'W6DEF to get the held repeat');
  await sleep(5000);
  const lines = R1.logs.slice(l0).filter((l) => l.kind === 'sys' && /KISS port/.test(l.text)).map((l) => l.text);
  check(lines.length === 2 && /^VardeFM KISS port 127\.0\.0\.1:8512 closed: CQ and unconnected Broadcast off until it is back$/.test(lines[0])
    && /^VardeFM KISS port 127\.0\.0\.1:8512 connected: CQ and unconnected Broadcast available$/.test(lines[1]), `display: ${JSON.stringify(lines)}`);
  check(textFrom('W6ABC', b0, new RegExp(text)).length === 1 && rxCount(R2, text) === 1, 'the held repeat went out once, W6DEF shows it once');
  r = await api(R1, 'POST', '/api/cq');
  check(r.status === 200, `KISS back: CQ -> ${r.status}`);
});

scenario('stock', 'VardeFM without a KISS port: CQ and Broadcast refused, one line, then quiet', async () => {
  await ensureOrtoos();
  const st = STOCK;
  await waitFor(() => /KISS: 127\.0\.0\.1:8549/.test(debugLog(st)), 15000, 'a failed probe in the debug log');
  await sleep(11000); // let at least one retry happen
  const tries = (debugLog(st).match(/KISS: connecting to 127\.0\.0\.1:8549/g) || []).length;
  const lines = sysLines(st, /KISS/);
  check(st.state.kiss !== 'online', `K0STK KISS state ${st.state.kiss}`);
  check(lines.length === 1 && /^No KISS port at 127\.0\.0\.1:8549 on VardeFM: CQ and unconnected Broadcast not available$/.test(lines[0].text),
    `one line after ${tries} probe(s): "${lines.map((l) => l.text).join(' | ')}"`);
  const cq = await api(st, 'POST', '/api/cq');
  check(cq.status === 409 && /no KISS port answering at 127\.0\.0\.1:8549/.test(cq.json.error), `CQ -> ${cq.status} "${cq.json.error}"`);
  const bc = await api(st, 'POST', '/api/broadcast', { text: 'hello' });
  check(bc.status === 409 && /no KISS port answering/.test(bc.json.error), `Broadcast -> ${bc.status} "${bc.json.error}"`);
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
  for (const st of ORTOOS) if (st.proc) st.proc.kill();
  await sleep(500);
  fs.writeFileSync(path.join(workdir, 'mock-net.log'), `${mockLog.join('\n')}\n`);
  mock.stop();
  console.log('');
  for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name.padEnd(14)} ${r.title}  (${r.secs} s)`);
  const passed = results.filter((r) => r.ok).length;
  console.log(`\n${passed} passed, ${results.length - passed} failed (of ${results.length})${passed === results.length ? ' - ALL PASS' : ''}`);
  console.log(`logs: ${workdir}`);
  process.exit(passed === results.length ? 0 : 1);
})();
