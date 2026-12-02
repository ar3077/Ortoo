// snr-test.js — S/N readings (VardeFM CHAT ON / UNPROTO SN ON, server.js
// "S/N reports").
//
//   node tools/snr-test.js [workdir] [--only name,name]
//
// Three set-ups, none on the ports of a real modem (8100/8110, 8300-8311) or
// a real Ortoo (3000/3001):
//   - a fake single-station VardeFM (8650-8652) whose command and KISS ports
//     the test writes to itself, in any order: CRC matching of UNPROTO SN
//     readings to KISS frames (line before / after its frames, a repeated
//     identical CQ, digipeated frames, readings that match nothing); our
//     call's hello and first report at its first SN line, the hello alone
//     after HELLO_SN_WAIT_MS with no SN line, a routed call's VIA at
//     CONNECTED (hello-sn-wait); an SN line below -3 dB (a burst that did
//     not decode) not a reading, its hello still at it (sn-undecoded); a
//     modem that sends no SN lines: no wait at
//     all (no-sn-modem); as the called station, our hello + report and each
//     reply written at once, in the modem's reply slot: the freshness skip,
//     BUFFER and SN-line holds and their 30 ms wait for the data port, held
//     writes riding in a file's ACK write (reply-slot);
//   - mock-net (stations 8600-8640) with Ortoo servers on HTTP 3191-3195:
//     enabling the reports, broadcast readings through real digipeating,
//     session S/N and the Ortoo-to-Ortoo "they hear me" exchange (also on a
//     chat-only first contact), and a non-Ortoo peer (a raw data-port client)
//     that gets only our one hello when we call it, and nothing when it calls;
//     the hello's roles: only the caller sends it first, to a remembered peer
//     with its first report in one write at connect (no separate first
//     report; still ahead of a file sent at connect), the answerer replies
//     once (also with one side on the build before that, BASELINE_REV), in
//     the burst of its ACK when a file comes first; the reports' roles: only
//     the caller runs the 10 s timer, the answerer replies to each report
//     (also against BASELINE_REV on either end, and with a file in the way),
//     but not when its own last report is under 3 s old (SNR_REPLY_FRESH_MS);
//   - a fake VARA FM (8660-8662): nothing of this is ever sent to it.
// Prints PASS/FAIL per scenario; exits 0 only if all pass.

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
const BASELINE_REV = '0dffb7b'; // the last build where both ends of a call sent the hello at connect
const AFTER_FILE_QUIET_MS = 2000; // ORTOO_AFTER_FILE_QUIET_MS (first-quick): the 10 s would outlast the report timer
const args = process.argv.slice(2);
const onlyArg = args.indexOf('--only');
const only = onlyArg !== -1 ? args[onlyArg + 1].split(',') : null;
const workdir = args.find((a, i) => !a.startsWith('--') && args[i - 1] !== '--only')
  || fs.mkdtempSync(path.join(os.tmpdir(), 'ortoo-snr-test-'));

const t0 = Date.now();
const out = (...p) => console.log(`[${String(((Date.now() - t0) / 1000).toFixed(1)).padStart(6)} s]`, ...p);
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });

async function waitFor(fn, ms, what) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out after ${Math.round(ms / 1000)} s waiting for ${what}`);
    await sleep(100);
  }
}

// ------------------------------------------------------------ AX.25 / KISS --

// digis: [{ call, h }] or plain calls (H bit clear).
function ax25Addr(call, last, h = false) {
  const m = /^([A-Z0-9]+)(?:-(\d+))?$/.exec(call);
  const b = Buffer.alloc(7);
  const base = m[1].padEnd(6, ' ');
  for (let i = 0; i < 6; i++) b[i] = base.charCodeAt(i) << 1;
  b[6] = 0x60 | (Number(m[2] || 0) << 1) | (h ? 0x80 : 0) | (last ? 1 : 0);
  return b;
}
// A KISS data frame, type byte first, unescaped (what the CRC is taken over).
function uiFrame(dest, src, text, digis = []) {
  const ds = digis.map((d) => (typeof d === 'string' ? { call: d, h: false } : d));
  return Buffer.concat([
    Buffer.from([0]),
    ax25Addr(dest, false), ax25Addr(src, ds.length === 0),
    ...ds.map((d, i) => ax25Addr(d.call, i === ds.length - 1, d.h)),
    Buffer.from([0x03, 0xf0]), Buffer.from(text, 'utf8'),
  ]);
}
function kissEncode(frame) {
  const o = [0xc0];
  for (const b of frame) { if (b === 0xc0) o.push(0xdb, 0xdc); else if (b === 0xdb) o.push(0xdb, 0xdd); else o.push(b); }
  o.push(0xc0);
  return Buffer.from(o);
}
const crcOf = (frame) => zlib.crc32(frame).toString(16).toUpperCase().padStart(8, '0');

// --------------------------------------------------------------- scenarios --

const results = [];
let checks = [];
const check = (ok, what) => { checks.push({ ok: !!ok, what }); out(`   ${ok ? 'ok  ' : 'FAIL'} ${what}`); };
const scenarios = [];
const scenario = (name, title, fn) => scenarios.push({ name, title, fn });

// ------------------------------------------------------------ Ortoo servers --

let finished = false;
const procs = [];

function startOrtoo(st) {
  st.dir = path.join(workdir, st.name || st.call);
  st.files = path.join(st.dir, 'files');
  fs.mkdirSync(st.files, { recursive: true });
  st.settingsPath = path.join(st.dir, 'settings.json');
  fs.writeFileSync(st.settingsPath, JSON.stringify({
    callsign: st.call, varaHost: '127.0.0.1', varaCmdPort: st.port, varaDataPort: st.port + 1,
    httpPort: st.http, listen: true, modem: 'auto', saveLog: false, autoDisconnectAfterFile: false,
    downloadDir: st.files, kissHost: '127.0.0.1', kissPort: st.port + 2, // never 8100
    ...(st.extra || {}),
  }, null, 2));
  spawnOrtoo(st, SERVER_JS);
}

// Starts (again) the Ortoo of st with the settings.json it has now (its ortooPeers kept).
function spawnOrtoo(st, serverJs) {
  st.logs = [];
  st.state = null;
  st.gen = (st.gen || 0) + 1;
  const outFile = fs.openSync(path.join(st.dir, 'server.out'), 'a');
  st.proc = spawn(process.execPath, [serverJs], {
    env: { ...process.env, ORTOO_SETTINGS: st.settingsPath, PORT: String(st.http), ORTOO_AFTER_FILE_QUIET_MS: String(AFTER_FILE_QUIET_MS) },
    stdio: ['ignore', outFile, outFile],
    windowsHide: true,
  });
  if (!procs.includes(st)) procs.push(st);
  watch(st, st.gen);
}

function watch(st, gen) {
  const retry = () => { if (!finished && st.proc && st.gen === gen) setTimeout(() => watch(st, gen), 300); };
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
        if (st.gen !== gen) continue; // a watcher of a process since restarted
        if (ev[1] === 'init') { st.state = d.state; st.logs = d.log.slice(); }
        if (ev[1] === 'state') st.state = d;
        if (ev[1] === 'log') st.logs.push(d);
      }
    });
    res.on('end', retry);
    res.on('error', retry);
  });
  req.on('error', retry);
}

function stopOrtoo(st) {
  if (st.proc) { st.proc.kill(); st.proc = null; }
}

// The Ortoo of st on another build (serverJs), or back on this one; online again before it returns.
// forget: call signs taken out of its settings ortooPeers while it is down (a first contact again).
async function restartOrtoo(st, serverJs, { forget = [] } = {}) {
  const p = st.proc;
  stopOrtoo(st);
  if (p && p.exitCode === null) await new Promise((r) => { p.once('exit', r); });
  if (forget.length) {
    const cfg = savedSettings(st);
    cfg.ortooPeers = (cfg.ortooPeers || []).filter((c) => !forget.includes(c));
    fs.writeFileSync(st.settingsPath, JSON.stringify(cfg, null, 2));
  }
  spawnOrtoo(st, serverJs);
  await waitFor(() => st.state && st.state.vara === 'online' && st.state.kiss === 'online', 30000, `${st.call} online again`);
  await sleep(1000);
}

// server.js and what it loads at BASELINE_REV, in the workdir; returns its server.js.
let baselineJs = null;
function baselineServer() {
  if (baselineJs) return baselineJs;
  const dir = path.join(workdir, `baseline-${BASELINE_REV}`);
  const files = execFileSync('git', ['ls-tree', '-r', '--name-only', BASELINE_REV], { cwd: REPO, encoding: 'utf8' }).split('\n').filter(Boolean);
  for (const f of files) {
    if (!/^(server\.js|deliveries\.js|relay-store\.js|form-loader\.js|package\.json|settings\.default\.json|public\/|forms\/)/.test(f)) continue;
    const to = path.join(dir, f);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.writeFileSync(to, execFileSync('git', ['show', `${BASELINE_REV}:${f}`], { cwd: REPO }));
  }
  baselineJs = path.join(dir, 'server.js');
  return baselineJs;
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
const sysLines = (st, re) => st.logs.filter((l) => l.kind === 'sys' && re.test(l.text));
const heardOf = async (st, call) => ((await api(st, 'GET', '/api/heard')).json || []).find((h) => h.callsign === call) || null;
const savedSettings = (st) => JSON.parse(fs.readFileSync(st.settingsPath, 'utf8'));

// ===================================================== fake single VardeFM ==
//
// Command port: OK to everything, "VERSION VardeFM 0.3.2-ortoo.1" to VERSION (the fork with Via).
// The test writes UNPROTO SN lines and KISS frames itself, in the order it wants.

const FAKE = { call: 'N0CRC', port: 8650, http: 3196 };

// opts.wrong: commands answered WRONG instead of OK (stock VardeFM: UNPROTO SN ON).
function fakeVardeFM(opts = {}) {
  const fake = { cmdLines: [], cmd: null, kiss: null, dataSock: null, data: [], servers: [] };
  const srv = (port, onConn) => { const s = net.createServer(onConn).listen(port, '127.0.0.1'); fake.servers.push(s); };
  srv(FAKE.port, (sock) => {
    fake.cmd = sock;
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
        fake.cmdLines.push(l);
        sock.write(opts.wrong && opts.wrong.test(l) ? 'WRONG\r' : 'OK\r');
        if (/^VERSION$/i.test(l)) sock.write('VERSION VardeFM 0.3.2-ortoo.1\r');
      }
    });
  });
  // Data port: every write Ortoo makes, with its arrival time (hello-sn-wait).
  srv(FAKE.port + 1, (sock) => { fake.dataSock = sock; sock.on('error', () => {}); sock.on('data', (d) => fake.data.push({ at: Date.now(), text: d.toString('latin1') })); });
  srv(FAKE.port + 2, (sock) => { fake.kiss = sock; sock.on('error', () => {}); });
  fake.line = (l) => fake.cmd.write(`${l}\r`);
  fake.frame = (f) => fake.kiss.write(kissEncode(f));
  fake.stop = () => { for (const s of [fake.cmd, fake.kiss]) if (s) s.destroy(); fake.servers.forEach((s) => s.close()); };
  return fake;
}

scenario('crc-match', 'UNPROTO SN readings matched to KISS frames by CRC-32 (fake VardeFM)', async () => {
  const fake = fakeVardeFM();
  startOrtoo(FAKE);
  try {
    await waitFor(() => FAKE.state && FAKE.state.vara === 'online' && FAKE.state.kiss === 'online' && fake.kiss, 20000, 'N0CRC online with KISS');
    await waitFor(() => fake.cmdLines.includes('UNPROTO SN ON'), 5000, 'UNPROTO SN ON');
    check(fake.cmdLines.includes('CHAT ON') && fake.cmdLines.indexOf('CHAT ON') < fake.cmdLines.indexOf('UNPROTO SN ON'),
      `VardeFM gets CHAT ON, then UNPROTO SN ON (${fake.cmdLines.join(' | ')})`);
    const snr = (await api(FAKE, 'GET', '/api/snr')).json;
    check(snr.unprotoSn === 'on', `/api/snr unprotoSn = ${snr.unprotoSn}`);

    // 1) Line after its frame (VardeFM's own order).
    const f1 = uiFrame('CQ', 'W1AAA', '');
    fake.frame(f1);
    await sleep(300);
    fake.line(`UNPROTO SN 12.3 ${crcOf(f1)}`);
    // 2) Line before its frames, two frames in one burst, a FEND byte in one.
    const f2a = uiFrame('ALL', 'W2BBB', 'first line');
    const f2b = uiFrame('ALL', 'W2BBB', 'second À line'); // UTF-8 C3 80; plus a raw 0xC0 below
    const f2c = Buffer.concat([uiFrame('ALL', 'W2BBB', 'third '), Buffer.from([0xc0, 0xdb])]);
    fake.line(`UNPROTO SN 11.1 ${crcOf(f2a)} ${crcOf(f2b)} ${crcOf(f2c)}`);
    await sleep(500);
    fake.frame(f2a); fake.frame(f2b); fake.frame(f2c);
    await sleep(500);
    let h = await heardOf(FAKE, 'W1AAA');
    check(h && h.snr && h.snr.db === 12.3 && h.snr.kind === 'broadcast' && !h.snr.repeatedFrom, `line after its frame: W1AAA ${JSON.stringify(h && h.snr)}`);
    h = await heardOf(FAKE, 'W2BBB');
    check(h && h.snr && h.snr.db === 11.1, `line before its frames: W2BBB ${JSON.stringify(h && h.snr)}`);
    const dl = debugLog(FAKE);
    check(/S\/N: 12\.3 dB \(line after its frame, frame [0-9A-F]{8}\) W1AAA>CQ/.test(dl), 'debug: 12.3 dB matched "line after its frame"');
    check((dl.match(/S\/N: 11\.1 dB \(line before its frame/g) || []).length === 3, 'debug: all 3 frames of the burst matched "line before its frame" (FEND/FESC bytes unescaped before the CRC)');

    // 3) The same CQ twice in two bursts: two readings, two identical frames, oldest first.
    const cq = uiFrame('CQ', 'W3CCC', '');
    fake.line(`UNPROTO SN 7.0 ${crcOf(cq)}`);
    await sleep(200);
    fake.line(`UNPROTO SN 9.5 ${crcOf(cq)}`);
    await sleep(200);
    fake.frame(cq);
    await sleep(200);
    fake.frame(cq);
    await sleep(500);
    const order = [...debugLog(FAKE).matchAll(/S\/N: (\d+\.\d) dB \([^)]*\) W3CCC>CQ/g)].map((m) => m[1]);
    check(JSON.stringify(order) === '["7.0","9.5"]', `repeated CQ: first copy got 7.0, second 9.5 (got ${JSON.stringify(order)})`);
    h = await heardOf(FAKE, 'W3CCC');
    check(h && h.snr && h.snr.db === 9.5, `repeated CQ: W3CCC shows the later reading ${JSON.stringify(h && h.snr)}`);
    // ... and the other way: frame, frame, line, line.
    const cq2 = uiFrame('CQ', 'W3CCD', '');
    fake.frame(cq2); await sleep(100); fake.frame(cq2); await sleep(100);
    fake.line(`UNPROTO SN 3.3 ${crcOf(cq2)}`); await sleep(100);
    fake.line(`UNPROTO SN 4.4 ${crcOf(cq2)}`); await sleep(500);
    const order2 = [...debugLog(FAKE).matchAll(/S\/N: (\d+\.\d) dB \(line after its frame[^)]*\) W3CCD>CQ/g)].map((m) => m[1]);
    check(JSON.stringify(order2) === '["3.3","4.4"]', `repeated CQ, lines after: each frame matched once, in order (${JSON.stringify(order2)})`);

    // 4) Digipeated: the reading belongs to the last digipeater with the H bit set.
    const viaOne = uiFrame('ALL', 'W4DDD', 'via one', [{ call: 'W5EEE', h: true }, { call: 'W6FFF', h: false }]);
    const viaTwo = uiFrame('ALL', 'W4DDD', 'via two', [{ call: 'W5EEE', h: true }, { call: 'W6FFF', h: true }]);
    fake.frame(viaOne);
    fake.line(`UNPROTO SN 4.2 ${crcOf(viaOne)}`);
    await sleep(300);
    h = await heardOf(FAKE, 'W5EEE');
    check(h && h.snr && h.snr.db === 4.2 && h.snr.repeatedFrom === 'W4DDD', `W4DDD via W5EEE*,W6FFF: credited to W5EEE, repeating W4DDD ${JSON.stringify(h && h.snr)}`);
    check(h && h.count === 0, `W5EEE heard only as a digipeater: count ${h && h.count}`);
    fake.line(`UNPROTO SN 8.8 ${crcOf(viaTwo)}`);
    fake.frame(viaTwo);
    await sleep(300);
    h = await heardOf(FAKE, 'W6FFF');
    check(h && h.snr && h.snr.db === 8.8 && h.snr.repeatedFrom === 'W4DDD', `W4DDD via W5EEE*,W6FFF*: credited to W6FFF ${JSON.stringify(h && h.snr)}`);
    h = await heardOf(FAKE, 'W4DDD');
    check(h && !h.snr, `the originator W4DDD gets no reading (heard via ${h && h.path.join(',')})`);
    h = await heardOf(FAKE, 'W5EEE');
    check(h && h.snr.db === 4.2, 'W5EEE keeps its own reading');

    // 5) No match within 2 s either way: dropped.
    const lost = uiFrame('ALL', 'W7GGG', 'never matched');
    fake.line('UNPROTO SN 5.5 0BADC0DE');
    fake.frame(lost);
    await sleep(2600);
    fake.line(`UNPROTO SN 6.6 ${crcOf(lost)}`); // too late for the frame
    await sleep(2600);
    fake.frame(uiFrame('ALL', 'W8HHH', 'prune')); // any frame: expiry is checked on arrival
    await sleep(300);
    h = await heardOf(FAKE, 'W7GGG');
    check(h && !h.snr, `a reading 2.6 s after its frame is not credited ${JSON.stringify(h && h.snr)}`);
    const dl2 = debugLog(FAKE);
    check(/S\/N: 5\.5 dB for frame 0BADC0DE matched no KISS frame within 2 s; dropped/.test(dl2), 'debug: reading for a frame that never came, dropped');
    check(new RegExp(`S/N: 6\\.6 dB for frame ${crcOf(lost)} matched no KISS frame within 2 s; dropped`).test(dl2), 'debug: late reading dropped');
    check(!sysLines(FAKE, /Modem rejected|UNPROTO/).length, 'nothing about it in the display');
  } finally {
    stopOrtoo(FAKE);
    fake.stop();
  }
});

// The caller's hello to a remembered Ortoo peer goes with its first report, in
// one write, once the session's first SN line is in (VardeFM sends it right
// after CONNECTED: the connect burst's reading). With no SN line within
// HELLO_SN_WAIT_MS the hello goes alone; the report follows the first reading.
const HELLO_SN_WAIT_MS = 500;
const AT_ONCE_MS = 150;
// The 1 s S/N tick runs from the session's start (CONNECTED at t0): wait until
// `phase` ms into a tick period, so a write at the next tick would be well over
// AT_ONCE_MS late.
async function untilPhase(t0, phase) {
  const now = Date.now();
  const k = Math.ceil((now - t0 - phase) / 1000);
  await sleep(Math.max(0, t0 + phase + k * 1000 - now));
}
// A small file frame as Ortoo sends it ("<len>#<deflate of name#data>").
function fileOf(name, text) {
  const payload = zlib.deflateRawSync(Buffer.concat([Buffer.from(`${name}#`), Buffer.from(text)]));
  return Buffer.concat([Buffer.from(`${payload.length}#`), payload]);
}
// An SN line, and the start of a file on the data port right behind it (the
// same burst; the two ports come in no set order).
async function snThenFile(fake, sn, start) {
  fake.line(`SN ${sn}`);
  await new Promise((res) => setImmediate(res));
  fake.dataSock.write(start);
}
const tagsOf = (text) => [...text.matchAll(/(\d{1,6}) \x01([A-Z]+)/g)].map((m) => m[2]);
scenario('hello-sn-wait', 'our call to a remembered Ortoo peer: hello and first report in one write at its first SN line; no SN line: the hello alone after the wait (fake VardeFM)', async () => {
  const fake = fakeVardeFM();
  FAKE.extra = { ortooPeers: ['W1XYZ'] };
  const dl0 = debugLog(FAKE).length; // this run's part of the log
  startOrtoo(FAKE);
  try {
    await waitFor(() => FAKE.state && FAKE.state.vara === 'online' && fake.dataSock, 20000, 'N0CRC online');
    // A modem that sends SN lines (the fork; it answered OK to UNPROTO SN ON)
    // but none yet on this modem connection: our first call's hello still waits
    // for the session's first (no-sn-modem: stock, WRONG, sends none).
    await sleep(200);
    check(!/first SN line on this modem connection/.test(debugLog(FAKE).slice(dl0)), 'no SN line yet on this modem connection');
    const call = async () => {
      fake.data.length = 0;
      const r = await api(FAKE, 'POST', '/api/connect', { callsign: 'W1XYZ' });
      if (r.status !== 200) throw new Error(`connect: ${r.status}`);
      await waitFor(() => fake.cmdLines.some((l) => /^CONNECT N0CRC W1XYZ/.test(l)), 3000, 'CONNECT');
      fake.cmdLines.length = 0;
    };
    const hangUp = async () => {
      fake.line('DISCONNECTED');
      await waitFor(() => FAKE.state.session === 'idle', 5000, 'idle');
      await sleep(800);
    };

    // 1) CONNECTED, the SN line 40 ms later (as VardeFM): one write, hello then report, at the SN line.
    await call();
    fake.line('CONNECTED N0CRC W1XYZ NARROW');
    await sleep(40);
    const snAt = Date.now();
    fake.line('SN 17.5');
    await sleep(2500);
    const w = fake.data.filter((x) => x.text.includes('\x01'));
    check(w.length >= 1 && w[0].text.startsWith(HELLO_BYTES) && tagsOf(w[0].text).join(' ') === 'ORTOO SNR',
      `the first write holds the hello, then the report: ${JSON.stringify(w[0] && w[0].text)}`);
    check(w[0] && w[0].at >= snAt - 20 && w[0].at - snAt < 300, `it went at the SN line (+${w[0] ? w[0].at - snAt : '?'} ms)`);
    check(/\x01SNR 17\.5/.test(w[0] ? w[0].text : ''), 'the report carries that reading (17.5)');
    check(w.length === 1, `nothing else with \\x01 in the next 2.5 s: no separate first report (${w.length} writes)`);
    const rel1 = /S\/N: held write \(hello \+ report\) released by first SN line, \+(\d+) ms after it/.exec(debugLog(FAKE));
    check(rel1 && Number(rel1[1]) < AT_ONCE_MS, `debug log: what released it and when (${rel1 ? rel1[0] : 'no line'})`);
    await hangUp();

    // 2) No SN line at all: the hello alone after the wait; the report only after the first reading.
    await call();
    const upAt = Date.now();
    fake.line('CONNECTED N0CRC W1XYZ NARROW');
    await sleep(HELLO_SN_WAIT_MS + 700);
    const w2 = fake.data.filter((x) => x.text.includes('\x01'));
    check(w2.length === 1 && w2[0].text === HELLO_BYTES, `no SN line: the hello alone (${JSON.stringify(w2.map((x) => x.text))})`);
    check(w2[0] && w2[0].at - upAt >= HELLO_SN_WAIT_MS - 100 && w2[0].at - upAt < HELLO_SN_WAIT_MS + 500,
      `after the wait (+${w2[0] ? w2[0].at - upAt : '?'} ms, wanted ~${HELLO_SN_WAIT_MS})`);
    // The next SN line (a burst just received: the reply slot) sends the first
    // report at once, not the next 1 s tick: sent between two ticks, no BUFFER line.
    await untilPhase(upAt, 400);
    const sn2 = Date.now();
    fake.line('SN 12.0');
    await sleep(1500);
    const r2 = fake.data.filter((x) => /\x01SNR /.test(x.text));
    check(r2.length === 1 && /\x01SNR 12\.0/.test(r2[0].text) && r2[0].at - sn2 < AT_ONCE_MS,
      `then the report at the next SN line (${r2.map((x) => `+${x.at - sn2} ms`).join(', ') || 'none'}, wanted < ${AT_ONCE_MS})`);
    await hangUp();

    // 2b) Our call; the first SN line with the peer's file starting right behind
    // it: the hello goes (it must), our report not ahead of the file but with our ACK.
    await call();
    const c2b = Date.now();
    fake.line('CONNECTED N0CRC W1XYZ NARROW');
    await sleep(40);
    const f2b = fileOf('hello-sn.json', '{"hello":"sn"}\n');
    await snThenFile(fake, '17.0', f2b.subarray(0, 6));
    await sleep(600);
    const pre = fake.data.filter((x) => x.text.includes('\x01'));
    check(pre.flatMap((x) => tagsOf(x.text)).join(' ') === 'ORTOO', `a file's start right behind the SN line: the hello alone, no report ahead of the file (${pre.map((x) => `+${x.at - c2b} ms ${JSON.stringify(x.text)}`).join(', ') || 'none'})`);
    fake.dataSock.write(f2b.subarray(6));
    await sleep(1000);
    const post = fake.data.filter((x) => x.text.includes('\x01')).flatMap((x) => tagsOf(x.text));
    check(post.join(' ') === 'ORTOO ACK SNR', `then our ACK and the report (${post.join(' ')})`);
    await hangUp();

    // 2c) Our call; a whole file from the peer right behind the first SN line,
    // complete while our hello still waits (the 30 ms after the SN line): hello,
    // report and ACK in one write, and one report only (no second "with the ACK").
    await call();
    fake.line('CONNECTED N0CRC W1XYZ NARROW');
    await sleep(40);
    const f2c = fileOf('hello-ack.json', '{"hello":"ack"}\n');
    const t2c = Date.now();
    await snThenFile(fake, '17.0', f2c);
    await sleep(1500);
    const w2c = fake.data.filter((x) => x.at >= t2c && x.text.includes('\x01'));
    const snr2c = w2c.flatMap((x) => tagsOf(x.text)).filter((x) => x === 'SNR').length;
    check(snr2c === 1, `one report, not a second one with the ACK (${snr2c}: ${JSON.stringify(w2c.map((x) => x.text))})`);
    check(w2c.length === 1 && tagsOf(w2c[0].text).join(' ') === 'ORTOO SNR ACK', `hello, report and ACK in one write (${JSON.stringify(w2c.map((x) => x.text))})`);
    await hangUp();

    // 3) A routed call (VardeFM: the path only from our Connect dialog): the VIA
    // goes at CONNECTED, so the peer learns the route even if the session ends
    // at once; our held hello goes ahead of it. The report at the SN line.
    fake.data.length = 0;
    let r = await api(FAKE, 'POST', '/api/connect', { callsign: 'W1XYZ', via1: 'W2DIG', via2: '' });
    check(r.status === 200, `connect via W2DIG -> ${r.status}`);
    await waitFor(() => fake.cmdLines.some((l) => /^CONNECT N0CRC W1XYZ VIA W2DIG/.test(l)), 3000, 'CONNECT … VIA');
    fake.cmdLines.length = 0;
    const c3 = Date.now();
    fake.line('CONNECTED N0CRC W1XYZ NARROW');
    await sleep(300); // the VIA well before the SN line
    const sn3 = Date.now();
    fake.line('SN 9.5');
    await sleep(2500);
    const w3 = fake.data.filter((x) => x.text.includes('\x01'));
    const tags3 = w3.flatMap((x) => tagsOf(x.text));
    check(tags3.join(' ') === 'ORTOO VIA SNR', `routed: hello, VIA, report, in that order (${w3.map((x) => `+${x.at - c3} ms ${JSON.stringify(x.text)}`).join(', ') || 'none'})`);
    const via3 = w3.find((x) => /\x01VIA W2DIG/.test(x.text));
    check(via3 && via3.at < sn3, `the VIA names the path and goes at CONNECTED, before the SN line (+${via3 ? via3.at - c3 : '?'} ms)`);
    const rep3 = w3.find((x) => /\x01SNR 9\.5/.test(x.text));
    check(rep3 && rep3.at >= sn3 && rep3.at - sn3 < AT_ONCE_MS, `the report at the SN line (+${rep3 ? rep3.at - sn3 : '?'} ms)`);
    await hangUp();
  } finally {
    FAKE.extra = undefined;
    stopOrtoo(FAKE);
    fake.stop();
  }
});

// A VardeFM that sends no SN lines (stock builds): no SN line seen on this modem
// connection, so nothing waits for one: our call's hello at CONNECTED, an
// incoming call's hello at once when the caller's \x01 is in.
// The fork prints "SN x" for every burst whose header decoded, its payload or
// not (12-02 d2: Go Box "SN -10.8", nothing else). Below -3 dB no payload decodes
// (the lowest rate needs -2 dB): not a reading. The line still marks the burst:
// a held write goes at it as before.
scenario('sn-undecoded', 'an SN line below -3 dB (a burst that did not decode, fake VardeFM): not an RX reading (not in history, RX, reports or the S/N line); a held hello still goes at it', async () => {
  const fake = fakeVardeFM();
  FAKE.extra = { ortooPeers: ['W1XYZ'] };
  startOrtoo(FAKE);
  try {
    await waitFor(() => FAKE.state && FAKE.state.vara === 'online' && fake.dataSock, 20000, 'N0CRC online');
    await sleep(300);
    const dl0 = debugLog(FAKE).length;
    const l0 = FAKE.logs.length;
    fake.data.length = 0;
    const r = await api(FAKE, 'POST', '/api/connect', { callsign: 'W1XYZ' });
    if (r.status !== 200) throw new Error(`connect: ${r.status}`);
    await waitFor(() => fake.cmdLines.some((l) => /^CONNECT N0CRC W1XYZ/.test(l)), 3000, 'CONNECT');
    fake.line('CONNECTED N0CRC W1XYZ NARROW');
    await sleep(40);
    // 1) The first SN line is an undecoded burst's: our hello goes at it, with no report of -10.8.
    const snAt = Date.now();
    fake.line('SN -10.8');
    await sleep(1500);
    const w = fake.data.filter((x) => x.text.includes('\x01'));
    check(w.length >= 1 && w[0].text.startsWith(HELLO_BYTES) && w[0].at - snAt < AT_ONCE_MS + 100,
      `the hello at that SN line (${w.map((x) => `+${x.at - snAt} ms ${JSON.stringify(x.text)}`).join(', ') || 'none'})`);
    check(!fake.data.some((x) => /\x01SNR -10\.8/.test(x.text)), `no report of -10.8 (${JSON.stringify(fake.data.map((x) => x.text))})`);
    check(/S\/N: SN -10\.8 below -3 dB/.test(debugLog(FAKE).slice(dl0)), 'debug: "S/N: SN -10.8 below -3 dB …"');
    // 2) A real reading, then over 10 s on only an undecoded burst: RX is not -10.8.
    fake.line('SN 19.0');
    await sleep(11000);
    fake.line('SN -10.8');
    await sleep(1200);
    const hist = (await api(FAKE, 'GET', '/api/snr')).json.session;
    check(hist && hist.rx.length && !hist.rx.some((x) => x.db === -10.8), `/api/snr history: ${hist && hist.rx.map((x) => x.db).join(' ')}`);
    check(FAKE.state.snr && FAKE.state.snr.rx !== -10.8, `RX now: ${JSON.stringify(FAKE.state.snr)}`);
    fake.line('DISCONNECTED');
    await waitFor(() => FAKE.state.session === 'idle', 5000, 'idle');
    await sleep(500);
    const line = FAKE.logs.slice(l0).find((l) => /^S\/N with W1XYZ/.test(l.text));
    check(line && /RX \(I heard them\) min 19\.0 /.test(line.text) && !/-10\.8/.test(line.text), `the S/N line: ${line ? line.text : '(none)'}`);
  } finally {
    FAKE.extra = undefined;
    stopOrtoo(FAKE);
    fake.stop();
  }
});

scenario('no-sn-modem', 'a VardeFM that sends no SN lines (fake, WRONG to UNPROTO SN ON as stock): our hello at CONNECTED, and at once to a caller\'s hello; no 500 ms wait', async () => {
  const fake = fakeVardeFM({ wrong: /^UNPROTO SN ON$/ });
  FAKE.extra = { ortooPeers: ['W1XYZ'] };
  startOrtoo(FAKE);
  try {
    await waitFor(() => FAKE.state && FAKE.state.vara === 'online' && fake.dataSock, 20000, 'N0CRC online');
    await waitFor(async () => (await api(FAKE, 'GET', '/api/snr')).json.unprotoSn === 'unsupported', 5000, 'unprotoSn unsupported');
    const dl0 = debugLog(FAKE).length; // this modem connection's part of the log
    await sleep(300);
    // Our call.
    fake.data.length = 0;
    const r = await api(FAKE, 'POST', '/api/connect', { callsign: 'W1XYZ' });
    check(r.status === 200, `connect -> ${r.status}`);
    await waitFor(() => fake.cmdLines.some((l) => /^CONNECT N0CRC W1XYZ/.test(l)), 3000, 'CONNECT');
    let t = Date.now();
    fake.line('CONNECTED N0CRC W1XYZ NARROW');
    await sleep(1000);
    let w = fake.data.filter((x) => x.text.includes('\x01'));
    check(w.length === 1 && w[0].text === HELLO_BYTES && w[0].at - t < AT_ONCE_MS, `our call: the hello at CONNECTED (${w.map((x) => `+${x.at - t} ms ${JSON.stringify(x.text)}`).join(', ') || 'none'}, wanted < ${AT_ONCE_MS})`);
    fake.line('DISCONNECTED');
    await waitFor(() => FAKE.state.session === 'idle', 5000, 'idle');
    await sleep(800);
    // A call to us.
    fake.data.length = 0;
    fake.line('CONNECTED W1XYZ N0CRC NARROW');
    await waitFor(() => FAKE.state.session === 'connected', 3000, 'connected');
    await sleep(300);
    t = Date.now();
    fake.dataSock.write(`9 \x01ORTOO 1\r9 \x01SNR 12.5`);
    await sleep(1000);
    w = fake.data.filter((x) => x.text.includes('\x01'));
    check(w.length === 1 && w[0].text === HELLO_BYTES && w[0].at - t < AT_ONCE_MS, `a call to us: our hello at once (${w.map((x) => `+${x.at - t} ms ${JSON.stringify(x.text)}`).join(', ') || 'none'}, wanted < ${AT_ONCE_MS})`);
    check(!/first SN line on this modem connection/.test(debugLog(FAKE).slice(dl0)), 'no SN line on this modem connection');
    fake.line('DISCONNECTED');
    await waitFor(() => FAKE.state.session === 'idle', 5000, 'idle');
  } finally {
    FAKE.extra = undefined;
    stopOrtoo(FAKE);
    fake.stop();
  }
});

// The answerer writes at once, so its frames ride in the modem's reply slot
// right after the caller's burst: its hello and first report when the
// caller's first \x01 message is in (after the burst's SN line, if none yet),
// each reply when a report is in. Kept: no reply while its own report is under
// SNR_REPLY_FRESH_MS old; a reply held by data of ours in the modem goes the
// moment BUFFER 0 comes; a hello that comes with the start of a file rides in
// the file's ACK write (55a5c59), also from a caller not remembered yet, and
// when BUFFER 0 comes just before the data of the same burst.
scenario('reply-slot', 'a remembered Ortoo calls us (fake VardeFM): our hello + report, and each reply, written at once when its \\x01 is in; fresh skip; BUFFER hold; no SN yet: at the SN line; hello with a file: in the ACK write', async () => {
  const fake = fakeVardeFM();
  FAKE.extra = { ortooPeers: ['W1XYZ'] };
  const dl0 = debugLog(FAKE).length; // this run's part of the log
  startOrtoo(FAKE);
  const ours = (from) => fake.data.filter((x) => x.at >= from && x.text.includes('\x01'));
  let upAt = 0;
  const incoming = async (sn, from = 'W1XYZ') => {
    fake.data.length = 0;
    upAt = Date.now();
    fake.line(`CONNECTED ${from} N0CRC NARROW`);
    if (sn) { await sleep(40); fake.line(`SN ${sn}`); }
    await waitFor(() => FAKE.state.session === 'connected', 3000, 'connected');
    await sleep(300);
  };
  const hangUp = async () => {
    fake.line('DISCONNECTED');
    await waitFor(() => FAKE.state.session === 'idle', 5000, 'idle');
    await sleep(800);
  };
  try {
    await waitFor(() => FAKE.state && FAKE.state.vara === 'online' && fake.dataSock, 20000, 'N0CRC online');

    // 0) The first call to us on this modem connection (no SN line seen yet, but
    // the modem answered OK to UNPROTO SN ON): the caller's hello before its
    // burst's SN line: ours waits for it, hello and report in one write.
    await incoming(null);
    check(!/first SN line on this modem connection/.test(debugLog(FAKE).slice(dl0)), 'step 0: no SN line yet on this modem connection');
    let t0 = Date.now();
    fake.dataSock.write(`9 \x01ORTOO 1\r9 \x01SNR 12.5`);
    await sleep(200);
    check(!ours(t0).length, `step 0: no reading yet: we wait for the SN line (${ours(t0).map((x) => JSON.stringify(x.text)).join(', ')})`);
    const sn0 = Date.now();
    fake.line('SN 13.0');
    await sleep(1000);
    const w0 = ours(t0);
    check(w0.length === 1 && tagsOf(w0[0].text).join(' ') === 'ORTOO SNR' && w0[0].at - sn0 < AT_ONCE_MS,
      `step 0: hello and report at the SN line (${w0.map((x) => `+${x.at - sn0} ms ${JSON.stringify(x.text)}`).join(', ') || 'none'})`);
    await hangUp();

    // 1) The caller's hello + report: ours, one write, at once.
    await incoming('15.0');
    check(!ours(0).length, 'nothing from us before the caller\'s \\x01');
    let t = Date.now();
    fake.dataSock.write(`9 \x01ORTOO 1\r9 \x01SNR 12.5`);
    await sleep(1000);
    let w = ours(t);
    check(w.length === 1 && w[0].text.startsWith(HELLO_BYTES) && tagsOf(w[0].text).join(' ') === 'ORTOO SNR',
      `our hello and report in one write (${JSON.stringify(w.map((x) => x.text))})`);
    check(w[0] && w[0].at - t < AT_ONCE_MS, `at once (+${w[0] ? w[0].at - t : '?'} ms, wanted < ${AT_ONCE_MS})`);

    // 2) A periodic report over 3 s after ours: the reply at once (sent between
    // two 1 s ticks, so a reply at the next tick would be well over AT_ONCE_MS).
    await sleep(2600);
    await untilPhase(upAt, 400);
    t = Date.now();
    fake.line('SN 14.0');
    fake.dataSock.write('9 \x01SNR 11.0');
    await sleep(2500);
    w = ours(t);
    check(w.length === 1 && tagsOf(w[0].text).join(' ') === 'SNR' && w[0].at - t < AT_ONCE_MS,
      `the reply at once (${w.map((x) => `+${x.at - t} ms ${JSON.stringify(x.text)}`).join(', ') || 'none'})`);

    // 3) Another 1 s after our reply: fresh, no reply.
    t = Date.now();
    fake.dataSock.write('9 \x01SNR 10.0');
    await sleep(2500);
    check(!ours(t).length, `a report under 3 s after our own: no reply (${ours(t).length})`);

    // 4) Data of ours in the modem: the reply waits, and goes the moment BUFFER 0 comes.
    await sleep(1000);
    fake.line('BUFFER 120');
    await sleep(100);
    t = Date.now();
    fake.dataSock.write('9 \x01SNR 10.5');
    await sleep(2500);
    check(!ours(t).length, `BUFFER 120: no reply yet (${ours(t).length})`);
    const b0 = Date.now();
    fake.line('BUFFER 0');
    await sleep(1500);
    w = ours(b0);
    check(w.length === 1 && tagsOf(w[0].text).join(' ') === 'SNR' && w[0].at - b0 < AT_ONCE_MS,
      `then the reply at BUFFER 0 (${w.map((x) => `+${x.at - b0} ms`).join(', ') || 'none'})`);
    const rel4 = [...debugLog(FAKE).matchAll(/S\/N: held write \(reply\) released by BUFFER 0, \+(\d+) ms after it/g)].pop();
    check(rel4 && Number(rel4[1]) >= 25 && Number(rel4[1]) < AT_ONCE_MS, `debug log: released by BUFFER 0 after the data wait (${rel4 ? rel4[0] : 'no line'})`);
    await hangUp();

    // 5) No SN line yet when the caller's hello comes: ours at the SN line, hello and report in one write.
    await incoming(null);
    t = Date.now();
    fake.dataSock.write(`9 \x01ORTOO 1\r9 \x01SNR 12.5`);
    await sleep(200);
    check(!ours(t).length, `no reading yet: we wait for the SN line (${ours(t).length})`);
    const sn = Date.now();
    fake.line('SN 16.0');
    await sleep(1000);
    w = ours(t);
    check(w.length === 1 && tagsOf(w[0].text).join(' ') === 'ORTOO SNR' && w[0].at - sn < AT_ONCE_MS && /\x01SNR 16\.0/.test(w[0].text),
      `hello and report at the SN line (${w.map((x) => `+${x.at - sn} ms ${JSON.stringify(x.text)}`).join(', ') || 'none'})`);
    await hangUp();

    // 5b) No SN line within the wait: our hello alone; the next SN line sends the
    // report at once (between two 1 s ticks, no BUFFER line).
    await incoming(null);
    t = Date.now();
    fake.dataSock.write(`9 \x01ORTOO 1\r9 \x01SNR 12.5`);
    await sleep(HELLO_SN_WAIT_MS + 300);
    w = ours(t);
    check(w.length === 1 && tagsOf(w[0].text).join(' ') === 'ORTOO', `no reading in ${HELLO_SN_WAIT_MS} ms: our hello alone (${JSON.stringify(w.map((x) => x.text))})`);
    await untilPhase(upAt, 400);
    const sn5 = Date.now();
    fake.line('SN 13.0');
    await sleep(1500);
    w = ours(sn5);
    check(w.length === 1 && tagsOf(w[0].text).join(' ') === 'SNR' && w[0].at - sn5 < AT_ONCE_MS,
      `then the report at the next SN line (${w.map((x) => `+${x.at - sn5} ms`).join(', ') || 'none'}, wanted < ${AT_ONCE_MS})`);
    await hangUp();

    // 5c) No reading yet when the caller's hello comes; then the SN line with a
    // file's start right behind it: our hello and report wait for the file's ACK.
    const f5 = fileOf('slot-sn.json', '{"slot":"sn"}\n');
    await incoming(null);
    t = Date.now();
    fake.dataSock.write(`9 \x01ORTOO 1\r9 \x01SNR 12.5`);
    await sleep(200);
    await snThenFile(fake, '16.0', f5.subarray(0, 6));
    await sleep(600);
    check(!ours(t).length, `SN line, a file's start right behind it: nothing until the ACK (${JSON.stringify(ours(t).map((x) => x.text))})`);
    fake.dataSock.write(f5.subarray(6));
    await sleep(1000);
    w = ours(t);
    check(w.length === 1 && tagsOf(w[0].text).join(' ') === 'ACK ORTOO SNR', `ACK, hello and report in one write (${JSON.stringify(w.map((x) => x.text))})`);
    await hangUp();

    // 5d) Our hello went alone (no reading in 500 ms); the next SN line with a
    // file's start right behind it: the report waits for the file's ACK.
    await incoming(null);
    t = Date.now();
    fake.dataSock.write(`9 \x01ORTOO 1\r9 \x01SNR 12.5`);
    await sleep(HELLO_SN_WAIT_MS + 300);
    const t5 = Date.now();
    await snThenFile(fake, '13.0', f5.subarray(0, 6));
    await sleep(600);
    check(!ours(t5).length, `after a lone hello, SN line and a file's start: no report until the ACK (${JSON.stringify(ours(t5).map((x) => x.text))})`);
    fake.dataSock.write(f5.subarray(6));
    await sleep(1000);
    w = ours(t5);
    check(w.length === 1 && tagsOf(w[0].text).join(' ') === 'ACK SNR', `ACK and report in one write (${JSON.stringify(w.map((x) => x.text))})`);
    await hangUp();

    // 6) The caller's hello and the start of a file in one chunk: ours in the file's ACK write.
    await incoming('15.0');
    const data = Buffer.from('{"slot":"ack"}\n');
    const payload = zlib.deflateRawSync(Buffer.concat([Buffer.from('slot-ack.json#'), data]));
    const file = Buffer.concat([Buffer.from(`${payload.length}#`), payload]);
    t = Date.now();
    fake.dataSock.write(Buffer.concat([Buffer.from('9 \x01ORTOO 1\r', 'latin1'), file.subarray(0, 6)]));
    await sleep(600);
    check(!ours(t).length, `the file has begun: nothing until its ACK (${JSON.stringify(ours(t).map((x) => x.text))})`);
    fake.dataSock.write(file.subarray(6));
    await sleep(1000);
    w = ours(t);
    check(w.length === 1 && tagsOf(w[0].text).join(' ') === 'ACK ORTOO SNR', `ACK, hello and report in one write (${JSON.stringify(w.map((x) => x.text))})`);

    // 7) Later, a report (over 3 s after ours) and the start of a file in one chunk: the reply in the ACK's write.
    await sleep(3200);
    const file2 = Buffer.concat([Buffer.from(`${payload.length}#`), payload]);
    t = Date.now();
    fake.dataSock.write(Buffer.concat([Buffer.from('9 \x01SNR 11.5', 'latin1'), file2.subarray(0, 6)]));
    await sleep(600);
    check(!ours(t).length, `a report with a file's start: no reply until the ACK (${JSON.stringify(ours(t).map((x) => x.text))})`);
    fake.dataSock.write(file2.subarray(6));
    await sleep(1000);
    w = ours(t);
    check(w.length === 1 && tagsOf(w[0].text).join(' ') === 'ACK SNR', `ACK and reply in one write (${JSON.stringify(w.map((x) => x.text))})`);

    // 9) A reply held by data of ours; BUFFER 0, and right behind it (data port) the
    // start of a file in the same burst: the reply still rides in the ACK's write.
    await sleep(3200);
    fake.line('BUFFER 120');
    await sleep(100);
    t = Date.now();
    fake.dataSock.write('9 \x01SNR 10.5');
    await sleep(500);
    check(!ours(t).length, `BUFFER 120: no reply yet (${ours(t).length})`);
    fake.line('BUFFER 0');
    await new Promise((res) => setImmediate(res)); // the data right behind it, on the other port
    fake.dataSock.write(file2.subarray(0, 6));
    await sleep(600);
    check(!ours(t).length, `BUFFER 0 then a file's start right behind it: nothing until the ACK (${JSON.stringify(ours(t).map((x) => x.text))})`);
    fake.dataSock.write(file2.subarray(6));
    await sleep(1000);
    w = ours(t);
    check(w.length === 1 && tagsOf(w[0].text).join(' ') === 'ACK SNR', `ACK and the held reply in one write (${JSON.stringify(w.map((x) => x.text))})`);
    await hangUp();

    // 8) A caller not remembered yet: its hello and the start of a file in one
    // chunk: ours (hello, report) in the file's ACK write too.
    check(!savedSettings(FAKE).ortooPeers.includes('W2NEW'), 'W2NEW is not remembered');
    await incoming('15.0', 'W2NEW');
    t = Date.now();
    fake.dataSock.write(Buffer.concat([Buffer.from('9 \x01ORTOO 1\r', 'latin1'), file.subarray(0, 6)]));
    await sleep(600);
    check(!ours(t).length, `not remembered, the file has begun: nothing until its ACK (${JSON.stringify(ours(t).map((x) => x.text))})`);
    fake.dataSock.write(file.subarray(6));
    await sleep(1000);
    w = ours(t);
    check(w.length === 1 && tagsOf(w[0].text).join(' ') === 'ACK ORTOO SNR', `not remembered: ACK, hello and report in one write (${JSON.stringify(w.map((x) => x.text))})`);
    await hangUp();
  } finally {
    FAKE.extra = undefined;
    stopOrtoo(FAKE);
    fake.stop();
  }
});

// ============================================================ fake VARA FM ==

const VARA = { call: 'V0ARA', port: 8660, http: 3197 };

scenario('vara', 'VARA FM: no CHAT ON / UNPROTO SN ON, no \\x01 to the peer, no S/N display', async () => {
  const fake = { cmdLines: [], data: [], cmd: null, dataSock: null, kiss: null, servers: [] };
  const srv = (port, onConn) => { const s = net.createServer(onConn).listen(port, '127.0.0.1'); fake.servers.push(s); };
  srv(VARA.port, (sock) => {
    fake.cmd = sock;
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
        fake.cmdLines.push(l);
        sock.write('OK\r');
        if (/^VERSION$/i.test(l)) sock.write('VERSION VARA FM v4.4.0\r');
      }
    });
  });
  srv(VARA.port + 1, (sock) => { fake.dataSock = sock; sock.on('error', () => {}); sock.on('data', (d) => fake.data.push(d)); });
  srv(VARA.port + 2, (sock) => { fake.kiss = sock; sock.on('error', () => {}); });
  startOrtoo(VARA);
  try {
    await waitFor(() => VARA.state && VARA.state.vara === 'online' && VARA.state.kiss === 'online', 20000, 'V0ARA online with KISS');
    await sleep(1500);
    check(VARA.state.modem.name === 'VARA FM' && VARA.state.modem.caps.snr === false, `modem ${VARA.state.modem.label}, caps.snr ${VARA.state.modem.caps.snr}`);
    check(!fake.cmdLines.some((l) => /^(CHAT|UNPROTO)\b/i.test(l)), `commands sent: ${fake.cmdLines.join(' | ')}`);
    // A peer that IS remembered as Ortoo: still nothing on VARA FM.
    VARA.extra = { ortooPeers: ['K9XYZ'] };
    stopOrtoo(VARA);
    await sleep(500);
    fake.cmdLines.length = 0;
    startOrtoo(VARA);
    await waitFor(() => VARA.state && VARA.state.vara === 'online' && VARA.state.kiss === 'online' && fake.dataSock, 20000, 'V0ARA back online');
    fake.cmd.write('CONNECTED K9XYZ V0ARA NARROW\r');
    await waitFor(() => VARA.state.session === 'connected', 5000, 'session with K9XYZ');
    fake.dataSock.write('5 hello');
    fake.dataSock.write('8 \x01SNR 9.9'); // even if the peer sends one
    for (let i = 0; i < 4; i++) { fake.cmd.write('SN 12.0\r'); await sleep(500); }
    const f = uiFrame('CQ', 'W9III', '');
    fake.kiss.write(kissEncode(f));
    fake.cmd.write(`UNPROTO SN 10.0 ${crcOf(f)}\r`);
    await sleep(12000); // past one report interval
    check(VARA.state.snr === null, `state.snr ${JSON.stringify(VARA.state.snr)}`);
    const sent = Buffer.concat(fake.data);
    check(!sent.includes(1), `nothing with \\x01 on the data port (${sent.length} bytes: ${JSON.stringify(sent.toString('latin1').slice(0, 60))})`);
    check(!fake.cmdLines.some((l) => /^(CHAT|UNPROTO)\b/i.test(l)), `commands after reconnect: ${fake.cmdLines.join(' | ')}`);
    const h = await heardOf(VARA, 'W9III');
    check(h && !h.snr, `KISS frame on VARA FM: no S/N credited ${JSON.stringify(h && h.snr)}`);
    fake.cmd.write('DISCONNECTED\r');
    await waitFor(() => VARA.state.session === 'idle', 5000, 'idle');
    await sleep(300);
    check(!sysLines(VARA, /^S\/N with/).length, 'no "S/N with" line at disconnect');
  } finally {
    stopOrtoo(VARA);
    for (const sk of [fake.cmd, fake.dataSock, fake.kiss]) if (sk) sk.destroy();
    fake.servers.forEach((sv) => sv.close());
  }
});

// =============================================================== mock-net ==
//
//   N3LO (8600) <-> W6ABC (8610) <-> W6DEF (8620)
//   N3LO <-> K1NON (8630: not Ortoo, a raw data-port client)
//   N3LO <-> K2OLD (8640: Ortoo on an older VardeFM, WRONG to UNPROTO SN ON)

const N3LO = { call: 'N3LO', port: 8600, http: 3191 };
const W6ABC = { call: 'W6ABC', port: 8610, http: 3192 };
const W6DEF = { call: 'W6DEF', port: 8620, http: 3193 };
const K2OLD = { call: 'K2OLD', port: 8640, http: 3195 };
const NON = { call: 'K1NON', port: 8630 };
const MOCK_ORTOOS = [N3LO, W6ABC, W6DEF, K2OLD];
const SNR = { 'N3LO|W6ABC': 14.2, 'W6ABC|W6DEF': 6.4, 'N3LO|K1NON': 3.1, 'N3LO|K2OLD': 20 };

let mock = null;
const mockLog = [];
const dataLog = []; // every data-port write a station made: { at, from, to, text (latin1), n }
async function ensureMock() {
  if (mock) { await ensureIdle(); return; }
  mock = startMockNet({
    control: 0, rate: 4000, airScale: 0.25,
    stations: { N3LO: 8600, W6ABC: 8610, W6DEF: 8620, K1NON: 8630, K2OLD: 8640 },
    hear: [['N3LO', 'W6ABC'], ['W6ABC', 'W6DEF'], ['N3LO', 'K1NON'], ['N3LO', 'K2OLD']],
    snr: SNR, noUnprotoSn: ['K2OLD'],
  }, { quiet: true });
  mock.events.on('log', (l) => mockLog.push({ at: Date.now(), l }));
  mock.events.on('data', (d) => dataLog.push({ at: Date.now(), from: d.from, to: d.to, text: d.chunk.toString('latin1'), n: d.chunk.length }));
  for (const st of MOCK_ORTOOS) startOrtoo(st);
  await waitFor(() => MOCK_ORTOOS.every((s) => s.state && s.state.vara === 'online' && s.state.kiss === 'online'), 30000, 'Ortoo servers online with KISS');
  await sleep(1000);
}
// Every mock-net station idle before a scenario starts: one that a scenario before
// left linked (it failed half-way) is aborted, with a line saying so, so the
// leak shows but doesn't fail the next scenario too.
async function ensureIdle() {
  const linked = MOCK_ORTOOS.filter((s) => s.state && s.state.session !== 'idle');
  if (!linked.length) return;
  out(`   (left linked by the scenario before: ${linked.map((s) => `${s.call} ${s.state.session}${s.state.peer ? ` with ${s.state.peer}` : ''}`).join(', ')}; aborted)`);
  for (const s of linked) await api(s, 'POST', '/api/abort');
  await waitFor(() => MOCK_ORTOOS.every((s) => s.state && s.state.session === 'idle'), 20000, 'every mock-net station idle');
  await sleep(1000);
}
// Mock log lines since index i0 matching re.
const mockLines = (i0, re) => mockLog.slice(i0).filter((x) => re.test(x.l));

scenario('enable', 'VardeFM: CHAT ON and UNPROTO SN ON at connect; WRONG (older VardeFM) disables it quietly', async () => {
  await ensureMock();
  for (const st of MOCK_ORTOOS) {
    const cmds = mockLines(0, new RegExp(` ${st.call}\\s+> (CHAT|UNPROTO)`)).map((x) => x.l.replace(/^.*> /, ''));
    check(JSON.stringify(cmds) === '["CHAT ON","UNPROTO SN ON"]', `${st.call} sent ${JSON.stringify(cmds)}`);
  }
  check((await api(N3LO, 'GET', '/api/snr')).json.unprotoSn === 'on', 'N3LO: unprotoSn on');
  check((await api(K2OLD, 'GET', '/api/snr')).json.unprotoSn === 'unsupported', 'K2OLD: unprotoSn unsupported after WRONG');
  check(/UNPROTO SN ON rejected by VardeFM: no S\/N for received broadcasts/.test(debugLog(K2OLD)), 'K2OLD debug: rejected, noted');
  check(!sysLines(K2OLD, /rejected|UNPROTO|S\/N/i).length, `K2OLD display: nothing about it (${sysLines(K2OLD, /rejected/i).map((l) => l.text).join(' | ')})`);
});

scenario('broadcast', 'CQ / broadcast readings in Heard, digipeated copies credited to the digipeater', async () => {
  await ensureMock();
  // W6ABC calls CQ: N3LO hears it at 14.2, W6DEF at 6.4.
  let r = await api(W6ABC, 'POST', '/api/cq');
  check(r.status === 200, `W6ABC CQ -> ${r.status}`);
  await waitFor(async () => { const h = await heardOf(N3LO, 'W6ABC'); return h && h.snr; }, 10000, 'N3LO reading of W6ABC');
  let h = await heardOf(N3LO, 'W6ABC');
  check(h.snr.db === 14.2 && h.snr.kind === 'broadcast' && !h.snr.repeatedFrom, `N3LO hears W6ABC: ${JSON.stringify(h.snr)}`);
  await waitFor(async () => { const x = await heardOf(W6DEF, 'W6ABC'); return x && x.snr; }, 5000, 'W6DEF reading of W6ABC');
  h = await heardOf(W6DEF, 'W6ABC');
  check(h.snr.db === 6.4, `W6DEF hears W6ABC: ${h.snr.db}`);

  // Line before the frames this time (setUnprotoSnOrder): W6DEF calls CQ, W6ABC hears it at 6.4.
  mock.setUnprotoSnOrder('before');
  r = await api(W6DEF, 'POST', '/api/cq');
  await waitFor(async () => { const x = await heardOf(W6ABC, 'W6DEF'); return x && x.snr; }, 10000, 'W6ABC reading of W6DEF');
  h = await heardOf(W6ABC, 'W6DEF');
  check(h.snr.db === 6.4 && /line before its frame/.test(debugLog(W6ABC)), `mock line before frames: W6ABC hears W6DEF ${h.snr.db}`);
  mock.setUnprotoSnOrder('after');

  // N3LO broadcasts via W6ABC: W6ABC repeats it; W6DEF only hears the repeat.
  const k = await heardOf(K2OLD, 'N3LO');
  r = await api(N3LO, 'POST', '/api/broadcast', { text: 'snr via test', via1: 'W6ABC' });
  check(r.status === 200, `N3LO broadcast via W6ABC -> ${r.status}`);
  await waitFor(() => W6DEF.logs.some((l) => l.kind === 'rx' && l.text === 'snr via test'), 15000, 'W6DEF to get the repeat');
  await sleep(500);
  h = await heardOf(W6DEF, 'W6ABC');
  check(h.snr.db === 6.4 && h.snr.repeatedFrom === 'N3LO', `W6DEF: reading credited to W6ABC repeating N3LO ${JSON.stringify(h.snr)}`);
  h = await heardOf(W6DEF, 'N3LO');
  check(h && !h.snr && JSON.stringify(h.path) === '["W6ABC"]', `W6DEF: N3LO (heard via W6ABC) has no reading ${JSON.stringify(h && { snr: h.snr, path: h.path })}`);
  await waitFor(async () => { const x = await heardOf(N3LO, 'W6ABC'); return x && x.snr && x.snr.repeatedFrom === 'N3LO'; }, 5000, 'N3LO to hear its own frame repeated');
  h = await heardOf(N3LO, 'W6ABC');
  check(h.snr.db === 14.2, `N3LO hears W6ABC repeating N3LO's own frame: ${JSON.stringify(h.snr)}`);
  // K2OLD (no UNPROTO SN) shows the broadcast but has no reading.
  await waitFor(() => K2OLD.logs.some((l) => l.kind === 'rx' && l.text === 'snr via test'), 10000, 'K2OLD to show the broadcast');
  h = await heardOf(K2OLD, 'N3LO');
  check(h && !h.snr && (!k || h.count > k.count), `K2OLD: N3LO heard, no reading ${JSON.stringify(h && h.snr)}`);
});

// \x01 control messages written by `from` (null: anyone) since dataLog index d0:
// [{ at, from, tag, size }], size = bytes on the data port, "<count> " included.
function ctrlFrom(d0, from, tagRe) {
  const found = [];
  for (const d of dataLog.slice(d0)) {
    if (from && d.from !== from) continue;
    for (const m of d.text.matchAll(/(\d{1,6}) \x01([A-Z]+)/g)) {
      if (tagRe.test(m[2])) found.push({ at: d.at, from: d.from, tag: m[2], size: m[1].length + 1 + Number(m[1]) });
    }
  }
  return found;
}

async function connect(a, b) {
  const r = await api(a, 'POST', '/api/connect', { callsign: b.call });
  if (r.status !== 200) throw new Error(`connect ${a.call} -> ${b.call}: ${r.status} ${JSON.stringify(r.json)}`);
  await waitFor(() => a.state.session === 'connected' && (!b.http || b.state.session === 'connected'), 10000, `${a.call}-${b.call} link`);
}
async function disconnect(a, b) {
  await api(a, 'POST', '/api/disconnect');
  await waitFor(() => a.state.session === 'idle' && (!b.http || b.state.session === 'idle'), 20000, `${a.call}-${b.call} link down`);
  await sleep(300);
}

// The hello exactly as it goes on the data port: "<count> " + \x01ORTOO 1 + CR.
const HELLO_BYTES = '9 \x01ORTOO 1\r';

scenario('chat-first', 'first contact, chat only: our call sends the hello, the peer answers, S/N both ways, no file', async () => {
  await ensureMock();
  check(!savedSettings(N3LO).ortooPeers.includes('W6ABC') && !savedSettings(W6ABC).ortooPeers.includes('N3LO'), 'N3LO and W6ABC have never met');
  const d0 = dataLog.length;
  const l0 = [N3LO.logs.length, W6ABC.logs.length];
  await connect(N3LO, W6ABC);
  const upAt = Date.now();
  await waitFor(() => ctrlFrom(d0, 'W6ABC', /^ORTOO$/).length, 3000, 'W6ABC\'s hello');
  const helloN = ctrlFrom(d0, 'N3LO', /^ORTOO$/);
  const helloW = ctrlFrom(d0, 'W6ABC', /^ORTOO$/);
  check(helloN.length === 1 && helloN[0].at - upAt < 1000, `N3LO (the caller) sent its hello once, right at connect (+${helloN[0] ? helloN[0].at - upAt : '?'} ms)`);
  const first = dataLog.slice(d0).find((d) => d.from === 'N3LO');
  check(first && first.text.startsWith(HELLO_BYTES), `the hello's bytes: ${JSON.stringify(first && first.text.slice(0, 20))}`);
  check(helloW.length === 1 && helloW[0].at >= helloN[0].at, 'W6ABC (called) answered with its own hello, once, after N3LO\'s');
  // Chat only: a few lines each way, no file.
  for (const [st, t] of [[W6ABC, 'chat 1 from W6ABC'], [N3LO, 'chat 1 from N3LO'], [W6ABC, 'chat 2 from W6ABC'], [N3LO, 'chat 2 from N3LO']]) {
    await api(st, 'POST', '/api/send', { text: t });
    await sleep(1500);
  }
  await waitFor(() => N3LO.state.snr && N3LO.state.snr.tx !== null && W6ABC.state.snr && W6ABC.state.snr.tx !== null, 15000, 'TX known both ways');
  check(true, `TX known both ways without a file: N3LO ${N3LO.state.snr.tx}, W6ABC ${W6ABC.state.snr.tx}`);
  await sleep(12000); // past a 10 s report interval
  check(ctrlFrom(d0, 'N3LO', /^SNR$/).length >= 2 && ctrlFrom(d0, 'W6ABC', /^SNR$/).length >= 2,
    `periodic reports: N3LO sent ${ctrlFrom(d0, 'N3LO', /^SNR$/).length}, W6ABC ${ctrlFrom(d0, 'W6ABC', /^SNR$/).length}`);
  check(!ctrlFrom(d0, null, /^(ACK|NACK|FWD)$/).length && !dataLog.slice(d0).some((d) => /^\d+#/.test(d.text)), 'no file, no ACK: chat only');
  check(N3LO.logs.slice(l0[0]).filter((l) => l.kind === 'rx').map((l) => l.text).join('|') === 'chat 1 from W6ABC|chat 2 from W6ABC'
    && W6ABC.logs.slice(l0[1]).filter((l) => l.kind === 'rx').map((l) => l.text).join('|') === 'chat 1 from N3LO|chat 2 from N3LO',
  'chat shown on both sides, no control text (hello / SNR) shown as chat');
  const lastSnrFrom = (st) => { const m = [...debugLog(st).matchAll(/CTRL > SNR (\S+)/g)]; return m.length ? Number(m[m.length - 1][1]) : null; };
  check(/CTRL < ORTOO 1\r?\n/.test(debugLog(W6ABC)) && !/CTRL < ORTOO 1\r\r/.test(debugLog(W6ABC)), 'W6ABC read the hello as "ORTOO 1" (CR stripped)');
  await sleep(300);
  check(N3LO.state.snr.tx === lastSnrFrom(W6ABC) && W6ABC.state.snr.tx === lastSnrFrom(N3LO),
    `TX = what the peer reported: N3LO ${N3LO.state.snr.tx} (W6ABC sent ${lastSnrFrom(W6ABC)}), W6ABC ${W6ABC.state.snr.tx} (N3LO sent ${lastSnrFrom(N3LO)})`);
  check([11.2, 14.2].includes(N3LO.state.snr.tx), `N3LO TX ${N3LO.state.snr.tx} is one of the pair's readings`);
  const h = await heardOf(N3LO, 'W6ABC');
  check(h && h.theyHearMe && h.theyHearMe.db === N3LO.state.snr.tx && h.snr.kind === 'session', `N3LO Heard W6ABC: I hear them ${h && h.snr.db}, they hear me ${h && h.theyHearMe && h.theyHearMe.db}`);
  check(savedSettings(N3LO).ortooPeers.includes('W6ABC') && savedSettings(W6ABC).ortooPeers.includes('N3LO'), 'both remember each other (settings ortooPeers)');
  const sizes = ctrlFrom(d0, null, /^SNR$/).map((x) => x.size);
  check(sizes.length && sizes.every((n) => n <= 13), `SNR reports are tiny: ${[...new Set(sizes)].join(', ')} bytes`);

  await disconnect(N3LO, W6ABC);
  for (const [st, i] of [[N3LO, 0], [W6ABC, 1]]) {
    const line = st.logs.slice(l0[i]).filter((l) => /^S\/N with /.test(l.text));
    check(line.length === 1 && /^S\/N with (W6ABC|N3LO): /.test(line[0].text)
      && /RX \(I heard them\) min \d+\.\d \/ avg \d+\.\d \/ max \d+\.\d dB; TX \(they heard me\) min \d+\.\d \/ avg \d+\.\d \/ max \d+\.\d dB$/.test(line[0].text),
    `${st.call}: ${line.map((l) => l.text).join(' | ')}`);
  }
  const ln = N3LO.logs.slice(l0[0]).find((l) => /^S\/N with /.test(l.text));
  check(ln && /max 14\.2 dB; TX/.test(ln.text) && /RX \(I heard them\) min 1[1-4]\.\d/.test(ln.text), `N3LO RX within 11.2-14.2, max 14.2: ${ln && ln.text}`);
  const disc = N3LO.logs.slice(l0[0]).findIndex((l) => /^Disconnected from W6ABC/.test(l.text));
  check(disc !== -1 && N3LO.logs.slice(l0[0])[disc + 1] && /^S\/N with/.test(N3LO.logs.slice(l0[0])[disc + 1].text), 'the S/N line follows "Disconnected from W6ABC"');
  check(N3LO.state.snr === null, 'status bar S/N gone after disconnect');
});

scenario('session-known', 'remembered Ortoo peer: the caller\'s hello at connect, the answer after it, reports both ways; none while a file is in flight', async () => {
  await ensureMock();
  const d0 = dataLog.length;
  await connect(N3LO, W6ABC);
  await waitFor(() => ctrlFrom(d0, 'W6ABC', /^ORTOO$/).length, 5000, 'W6ABC\'s hello').catch(() => null);
  await sleep(500);
  const roles = helloRoles(d0, N3LO, W6ABC);
  check(roles.ok, `hellos: ${roles.what}`);
  await api(W6ABC, 'POST', '/api/send', { text: 'x' });
  await api(N3LO, 'POST', '/api/send', { text: 'y' });
  await waitFor(() => N3LO.state.snr.tx !== null && W6ABC.state.snr.tx !== null, 15000, 'TX known both ways without any file');
  check(true, `TX known: N3LO ${N3LO.state.snr.tx}, W6ABC ${W6ABC.state.snr.tx}`);

  // A ~40 KB file (random bytes: no compression) takes over 10 s at 4000 B/s.
  const big = require('crypto').randomBytes(40000);
  const f0 = dataLog.length;
  const r = await api(N3LO, 'POST', '/api/sendfile', big, { 'Content-Type': 'application/octet-stream', 'X-Filename': 'snr-big.bin' });
  check(r.status === 200, `40 KB file -> ${r.status}`);
  await waitFor(() => ctrlFrom(f0, 'W6ABC', /^ACK$/).length, 40000, 'W6ABC ACK');
  const fileAt = dataLog.slice(f0).find((d) => d.from === 'N3LO' && /^\d+#/.test(d.text));
  const ackAt = ctrlFrom(f0, 'W6ABC', /^ACK$/)[0].at;
  check(fileAt && ackAt - fileAt.at > 9000, `file on the link for ${fileAt ? ((ackAt - fileAt.at) / 1000).toFixed(1) : '?'} s`);
  // (+0.5 s: W6ABC only knows a file is coming once its header has arrived)
  const during = ctrlFrom(f0, null, /^SNR$/).filter((x) => x.at > fileAt.at + 500 && x.at < ackAt);
  check(!during.length, `no SNR report either way while the file was in flight (${during.map((x) => x.from).join(', ')})`);
  await sleep(1000);
  const afterAck = ctrlFrom(f0, 'W6ABC', /^SNR$/).filter((x) => x.at >= ackAt && x.at - ackAt < 500);
  check(afterAck.length === 1, 'W6ABC sent one SNR right with its ACK');
  // N3LO's periodic report, due while the file held it: released by the flush
  // after the chunk with the ACK (the reply slot), not at its next 1 s tick.
  // From N3LO's own debug log, in log order after "CTRL < ACK".
  const nlog = debugLog(N3LO);
  const ackIn = [...nlog.matchAll(/^\[([^\]]+)\] CTRL < ACK [^\r\n]*snr-big\.bin/gm)].pop();
  const rest = ackIn ? nlog.slice(ackIn.index) : '';
  const per = /^\[([^\]]+)\] CTRL > SNR /m.exec(rest);
  const perMs = ackIn && per ? Date.parse(per[1]) - Date.parse(ackIn[1]) : null;
  check(per && perMs < 100, `N3LO's held periodic report right after the ACK came in (+${perMs === null ? '?' : perMs} ms, wanted < 100)`);
  const rel = /S\/N: held write \(periodic\) released by ([^,]+), \+(\d+) ms after it/.exec(rest);
  check(rel && rel[1] === 'chunk', `debug log: ${rel ? rel[0] : 'no "held write (periodic)" line'}`);
  await disconnect(N3LO, W6ABC);
});

// The hello's roles on a call from caller to answerer since dataLog index d0: the
// caller's one hello at connect; nothing \x01 from the answerer before it; then
// exactly one hello from the answerer, written at once when the caller's is in:
// under REPLY_MAX_MS after the caller's write (mock-net's air time included).
// Times are data-port writes as mock-net saw them.
const REPLY_MAX_MS = 800;
// The answerer's reply to a report, from its own debug log ("CTRL <" to "CTRL >"):
// written at once, so well under this.
const REPLY_AT_ONCE_MS = 500;
function helloRoles(d0, caller, answerer) {
  const hc = ctrlFrom(d0, caller.call, /^ORTOO$/);
  const ha = ctrlFrom(d0, answerer.call, /^ORTOO$/);
  const firstA = ctrlFrom(d0, answerer.call, /./)[0];
  const gap = hc[0] && ha[0] ? ha[0].at - hc[0].at : null;
  const lo = 0;
  const hi = REPLY_MAX_MS;
  const firstIsHello = !!firstA && !!ha[0] && firstA.at === ha[0].at && firstA.tag === 'ORTOO';
  const ok = hc.length === 1 && ha.length === 1 && firstIsHello && gap >= lo && gap <= hi;
  return {
    ok,
    what: `${caller.call} (caller) sent ${hc.length}, ${answerer.call} (answerer) ${ha.length}; the answer `
      + `${gap === null ? 'missing' : `${gap} ms after the caller's`} (wanted ${lo}-${hi} ms)`
      + `${firstA && !firstIsHello ? `; ${answerer.call}'s first \\x01 was ${firstA.tag}` : ''}`,
  };
}

scenario('hello-answerer-waits', 'both remember each other: only the caller greets at connect; the answerer replies once, at once when the caller\'s hello is in', async () => {
  await ensureMock();
  await ensureKnown(N3LO, W6ABC);
  for (const [caller, answerer] of [[N3LO, W6ABC], [W6ABC, N3LO]]) {
    const d0 = dataLog.length;
    await connect(caller, answerer);
    const upAt = Date.now();
    await waitFor(() => ctrlFrom(d0, answerer.call, /^ORTOO$/).length, 5000, `${answerer.call}'s hello`).catch(() => null);
    await sleep(1500);
    const hc = ctrlFrom(d0, caller.call, /^ORTOO$/);
    check(hc.length && hc[0].at - upAt < 1000, `${caller.call} calls: its hello right at connect (+${hc[0] ? hc[0].at - upAt : '?'} ms)`);
    // The order as the answerer's own debug log has it, from the modem's
    // CONNECTED for this call on (one process, log order: a reply in the same ms as the
    // caller's hello is still after it; mock-net's and the answerer's clocks
    // are not compared).
    const alog = debugLog(answerer);
    const up = [...alog.matchAll(new RegExp(`CMD < CONNECTED ${caller.call} ${answerer.call} `, 'g'))].pop();
    const ev = up ? ctrlEvents(answerer).filter((e) => e.i > up.index) : [];
    const gotI = ev.findIndex((e) => e.dir === '<' && /^ORTOO/.test(e.text));
    const early = ev.filter((e, k) => e.dir === '>' && (gotI < 0 || k < gotI));
    check(up && gotI >= 0 && !early.length, `${answerer.call} sent nothing with \\x01 before the caller's hello was in (its own log: ${ev.slice(0, 4).map((e) => `CTRL ${e.dir} ${e.text}`).join(', ') || 'no CTRL lines'})`);
    const roles = helloRoles(d0, caller, answerer);
    check(roles.ok, roles.what);
    await disconnect(caller, answerer);
  }
});

// The caller's first data-port write since d0 and the \x01 tags in it.
const firstWrite = (d0, call) => { const w = dataLog.slice(d0).find((d) => d.from === call); return w ? { at: w.at, text: w.text, tags: tagsOf(w.text) } : null; };
// Both remember each other (a first contact once if not, e.g. with --only).
async function ensureKnown(a, b) {
  if (savedSettings(a).ortooPeers.includes(b.call) && savedSettings(b).ortooPeers.includes(a.call)) return;
  await connect(a, b);
  await waitFor(() => savedSettings(a).ortooPeers.includes(b.call) && savedSettings(b).ortooPeers.includes(a.call), 10000, `${a.call} and ${b.call} to remember each other`);
  await disconnect(a, b);
}

scenario('hello-with-report', 'both remember each other: the caller\'s hello and first report in one write at connect, no separate first report; the answerer has the report with the hello', async () => {
  await ensureMock();
  await ensureKnown(N3LO, W6ABC);
  for (const [caller, answerer] of [[N3LO, W6ABC], [W6ABC, N3LO]]) {
    const d0 = dataLog.length;
    const t0 = Date.now();
    await connect(caller, answerer);
    const upAt = Date.now();
    await waitFor(() => ctrlFrom(d0, answerer.call, /^ORTOO$/).length, 5000, `${answerer.call}'s hello`).catch(() => null);
    await sleep(6000); // well past where a separate first report went (BUFFER 0, then the next 1 s tick)
    const w = firstWrite(d0, caller.call);
    check(w && w.text.startsWith(HELLO_BYTES) && w.tags.join(' ') === 'ORTOO SNR',
      `${caller.call} (caller): its first write is the hello, then its report (${w ? w.tags.join(' ') || JSON.stringify(w.text.slice(0, 20)) : 'none'})`);
    check(w && w.at - upAt < 1000, `at connect (+${w ? w.at - upAt : '?'} ms)`);
    const reps = ctrlFrom(d0, caller.call, /^SNR$/).filter((x) => x.at - upAt < 7000);
    check(reps.length === 1 && w && reps[0].at === w.at, `${caller.call}: one SNR in the first 7 s, the one with its hello (${reps.map((x) => `+${x.at - upAt} ms`).join(', ') || 'none'})`);
    // The answerer got the report in the same burst as the hello (its debug log).
    const ev = ctrlEvents(answerer, t0, Date.now());
    const gotHello = ev.find((e) => e.dir === '<' && /^ORTOO/.test(e.text));
    const gotSnr = ev.find((e) => e.dir === '<' && /^SNR /.test(e.text));
    check(gotHello && gotSnr && gotSnr.at - gotHello.at >= 0 && gotSnr.at - gotHello.at < 100,
      `${answerer.call} (answerer): the report came with the hello (${gotHello && gotSnr ? `${gotSnr.at - gotHello.at} ms after it` : 'missing'})`);
    const roles = helloRoles(d0, caller, answerer);
    check(roles.ok, roles.what);
    await waitFor(() => txBothWays(caller, answerer), 10000, 'TX known both ways').catch(() => null);
    check(txBothWays(caller, answerer), `S/N both ways: ${txText(caller, answerer)}`);
    await disconnect(caller, answerer);
  }

  // Send File to a remembered peer while idle (the relay engine's call): the
  // file goes at connect, so the hello must still be the first thing out.
  await sleep(1000);
  const d0 = dataLog.length;
  const m0 = mockLog.length;
  const r = await api(N3LO, 'POST', '/api/sendfile', Buffer.from('{"snr":"hello first"}\n'), {
    'Content-Type': 'application/octet-stream', 'X-Filename': 'snr-hello-first.json', 'X-To': 'W6ABC', 'X-Via1': '', 'X-Via2': '',
  });
  check(r.status === 200, `Send File to W6ABC while idle -> ${r.status}`);
  await waitFor(() => mockLines(m0, / N3LO\s+> DISCONNECT$/).length, 30000, 'N3LO\'s hang-up');
  await waitFor(() => N3LO.state.session === 'idle' && W6ABC.state.session === 'idle', 10000, 'both idle');
  const out = dataLog.slice(d0).filter((d) => d.from === 'N3LO').map((d) => d.text).join('');
  const fileAt = out.search(/\d+#/);
  check(out.startsWith(HELLO_BYTES) && fileAt > 0, `N3LO's data: the hello first, then the file (${JSON.stringify(out.slice(0, 24))}…, file at byte ${fileAt})`);
  check(ctrlFrom(d0, 'W6ABC', /^ACK$/).length === 1, 'W6ABC ACKed the file');
});

scenario('hello-old-caller', `the caller on the build before (${BASELINE_REV}), the answerer new: the answerer still replies once, at once when its hello is in`, async () => {
  await ensureMock();
  await restartOrtoo(N3LO, baselineServer());
  try {
    const d0 = dataLog.length;
    await connect(N3LO, W6ABC);
    await waitFor(() => ctrlFrom(d0, 'W6ABC', /^ORTOO$/).length, 5000, 'W6ABC\'s hello').catch(() => null);
    await sleep(1500);
    const roles = helloRoles(d0, N3LO, W6ABC);
    check(roles.ok, roles.what);
    await waitFor(() => N3LO.state.snr && N3LO.state.snr.tx !== null && W6ABC.state.snr && W6ABC.state.snr.tx !== null, 20000, 'TX known both ways').catch(() => null);
    check(N3LO.state.snr && N3LO.state.snr.tx !== null && W6ABC.state.snr && W6ABC.state.snr.tx !== null,
      `S/N both ways: N3LO TX ${N3LO.state.snr && N3LO.state.snr.tx}, W6ABC TX ${W6ABC.state.snr && W6ABC.state.snr.tx}`);
    await disconnect(N3LO, W6ABC);
  } finally {
    await restartOrtoo(N3LO, SERVER_JS);
  }
});

scenario('hello-old-answerer', `the answerer on the build before (${BASELINE_REV}): it still greets at connect (known, unchanged); the new caller sends one hello, S/N both ways`, async () => {
  await ensureMock();
  await restartOrtoo(W6ABC, baselineServer());
  try {
    const d0 = dataLog.length;
    await connect(N3LO, W6ABC);
    const upAt = Date.now();
    await sleep(2500);
    const hc = ctrlFrom(d0, 'N3LO', /^ORTOO$/);
    const ha = ctrlFrom(d0, 'W6ABC', /^ORTOO$/);
    check(hc.length === 1 && hc[0].at - upAt < 1000, `N3LO (new caller): one hello, at connect (${hc.length})`);
    check(ha.length === 1, `W6ABC (old answerer): one hello (${ha.length}${ha[0] ? `, +${ha[0].at - upAt} ms` : ''}); the old build sends it at connect`);
    await waitFor(() => N3LO.state.snr && N3LO.state.snr.tx !== null && W6ABC.state.snr && W6ABC.state.snr.tx !== null, 20000, 'TX known both ways').catch(() => null);
    check(N3LO.state.snr && N3LO.state.snr.tx !== null && W6ABC.state.snr && W6ABC.state.snr.tx !== null,
      `S/N both ways: N3LO TX ${N3LO.state.snr && N3LO.state.snr.tx}, W6ABC TX ${W6ABC.state.snr && W6ABC.state.snr.tx}`);
    await disconnect(N3LO, W6ABC);
  } finally {
    await restartOrtoo(W6ABC, SERVER_JS);
  }
});

scenario('non-ortoo', 'a non-Ortoo peer: one hello when we call it, nothing more; nothing at all when it calls us; RX smoothing', async () => {
  await ensureMock();
  // K1NON: a raw VARA-style client, like VARA Chat on VardeFM.
  const peer = { lines: [], data: [] };
  peer.cmd = net.createConnection({ host: '127.0.0.1', port: NON.port });
  peer.dat = net.createConnection({ host: '127.0.0.1', port: NON.port + 1 });
  peer.cmd.setEncoding('latin1');
  let buf = '';
  peer.cmd.on('data', (d) => { buf += d; let i; while ((i = buf.search(/[\r\n]/)) !== -1) { const l = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (l) peer.lines.push(l); } });
  peer.dat.on('data', (d) => peer.data.push(d));
  for (const s of [peer.cmd, peer.dat]) s.on('error', () => {});
  await sleep(300);
  peer.cmd.write('MYCALL K1NON\rLISTEN ON\rCHAT ON\r');
  await sleep(300);
  let l0 = N3LO.logs.length;
  try {
    // 1. We call K1NON: exactly one hello, then never another \x01 byte.
    await connect(N3LO, NON);
    // RX: the connect bursts' reading (3.1 - 3), or none yet.
    check(N3LO.state.snr && [null, 0.1].includes(N3LO.state.snr.rx) && N3LO.state.snr.tx === null, `at connect: ${JSON.stringify(N3LO.state.snr)}`);
    peer.dat.write('11 hello there');
    await api(N3LO, 'POST', '/api/send', { text: 'hi K1NON' });
    await waitFor(() => N3LO.state.snr && N3LO.state.snr.rx === 3.1, 5000, 'N3LO RX 3.1');
    check(N3LO.logs.some((l) => l.kind === 'rx' && l.text === 'hello there'), 'K1NON\'s chat shown normally');
    await sleep(5000);
    check(N3LO.state.snr.rx === 3.1, `5 s after K1NON's data, after poll readings of 0.1: still the highest, ${N3LO.state.snr.rx}`);
    await sleep(7000);
    check(N3LO.state.snr.rx === 0.1, `12 s after: only polls in the last 10 s, ${N3LO.state.snr.rx}`);
    const hist = (await api(N3LO, 'GET', '/api/snr')).json.session;
    check(hist && hist.peer === 'K1NON' && hist.rx.length >= 4 && hist.rx.some((x) => x.db === 3.1) && hist.rx.some((x) => x.db === 0.1) && !hist.ortooPeer,
      `/api/snr history: ${hist && hist.rx.map((x) => x.db).join(' ')}, ortooPeer ${hist && hist.ortooPeer}`);
    await sleep(10000); // past two report intervals in all
    const got = Buffer.concat(peer.data).toString('latin1');
    check(got.split('\x01').length - 1 === 1 && got.startsWith(HELLO_BYTES), `K1NON got exactly one \\x01 message, the hello, first: ${JSON.stringify(got)}`);
    check(got === `${HELLO_BYTES}8 hi K1NON`, 'what a line-based client sees: the hello ends in CR, our chat line starts on its own line');
    check(N3LO.state.snr.rx !== null && N3LO.state.snr.tx === null, `N3LO: RX ${N3LO.state.snr.rx}, TX ${N3LO.state.snr.tx}`);
    check(peer.lines.some((l) => /^SN /.test(l)), 'K1NON\'s own modem did report SN to it (CHAT ON there)');
    await disconnect(N3LO, NON);
    let line = N3LO.logs.slice(l0).filter((l) => /^S\/N with K1NON/.test(l.text));
    check(line.length === 1 && /TX \(they heard me\) not known$/.test(line[0].text), `N3LO: ${line.map((l) => l.text).join(' | ')}`);
    check(!savedSettings(N3LO).ortooPeers.includes('K1NON'), `K1NON not remembered as Ortoo (${savedSettings(N3LO).ortooPeers.join(',')})`);

    // 2. K1NON calls us: not a single \x01 byte (we answer only once a caller proves itself).
    await sleep(1000);
    peer.data = [];
    l0 = N3LO.logs.length;
    peer.cmd.write('CONNECT K1NON N3LO\r');
    await waitFor(() => N3LO.state.session === 'connected' && N3LO.state.peer === 'K1NON', 10000, 'K1NON\'s call to N3LO');
    peer.dat.write('8 hi N3LO!');
    await api(N3LO, 'POST', '/api/send', { text: 'hello K1NON' });
    await sleep(12000); // past a report interval
    const got2 = Buffer.concat(peer.data).toString('latin1');
    check(!got2.includes('\x01') && got2 === '11 hello K1NON', `K1NON (caller) got no \\x01 bytes: ${JSON.stringify(got2)}`);
    await disconnect(N3LO, NON);
    line = N3LO.logs.slice(l0).filter((l) => /^S\/N with K1NON/.test(l.text));
    check(line.length === 1 && /TX \(they heard me\) not known$/.test(line[0].text), `N3LO (called): ${line.map((l) => l.text).join(' | ')}`);
  } finally {
    // A failure above can leave N3LO linked with K1NON: end that link first.
    if (N3LO.state && N3LO.state.session !== 'idle') {
      await api(N3LO, 'POST', '/api/abort').catch(() => {});
      await waitFor(() => N3LO.state.session === 'idle', 10000, 'N3LO idle after non-ortoo').catch(() => {});
    }
    peer.cmd.destroy();
    peer.dat.destroy();
  }
});

// Test-only (SNR_TEST_LEAVE_LINK=1, run with --only leave-link,ends): a scenario that
// ends with N3LO still linked, as a failing scenario can. The next one must not
// fail for it (ensureMock brings every mock-net station back to idle first).
if (process.env.SNR_TEST_LEAVE_LINK === '1') {
  scenario('leave-link', 'test-only: leaves N3LO linked with W6ABC, as a scenario that fails half-way can', async () => {
    await ensureMock();
    await connect(N3LO, W6ABC);
    check(N3LO.state.session === 'connected', 'N3LO left linked with W6ABC');
  });
}

const lineAfter = (logs, re) => { const i = logs.findIndex((l) => re.test(l.text)); return i === -1 ? null : logs[i + 1] || null; };

scenario('ends', 'the S/N line on every session end: Stop (abort), link lost, and DISCONNECTED on the other side', async () => {
  await ensureMock();
  // Stop with nothing queued: DISCONNECT, so "Disconnected from".
  let l0 = [N3LO.logs.length, W6ABC.logs.length];
  await connect(N3LO, W6ABC);
  await waitFor(() => [N3LO, W6ABC].every((s) => s.state.snr && s.state.snr.tx !== null && !s.state.buffer), 8000, 'first reports through');
  await sleep(300);
  let r = await api(N3LO, 'POST', '/api/abort');
  check(r.status === 200, `Stop, nothing queued -> ${r.status}`);
  await waitFor(() => N3LO.state.session === 'idle' && W6ABC.state.session === 'idle', 10000, 'both idle');
  await sleep(500);
  let next = lineAfter(N3LO.logs.slice(l0[0]), /^Disconnected from W6ABC$/);
  check(next && /^S\/N with W6ABC: RX \(I heard them\) min /.test(next.text), `N3LO after "Disconnected from W6ABC": ${next && next.text}`);

  // Stop with data queued: ABORT, so "Link aborted".
  await sleep(1000);
  l0 = [N3LO.logs.length, W6ABC.logs.length];
  await connect(N3LO, W6ABC);
  await waitFor(() => N3LO.state.snr && N3LO.state.snr.rx !== null, 5000, 'N3LO RX reading');
  r = await api(N3LO, 'POST', '/api/send', { text: 'q'.repeat(40000) });
  check(r.status === 200, `long line -> ${r.status}`);
  await waitFor(() => N3LO.state.buffer > 1000, 5000, 'data queued');
  r = await api(N3LO, 'POST', '/api/abort');
  check(r.status === 200, `Stop -> ${r.status}`);
  await waitFor(() => W6ABC.state.session === 'idle', 10000, 'W6ABC idle');
  await sleep(500);
  next = lineAfter(N3LO.logs.slice(l0[0]), /^Link aborted$/);
  check(next && /^S\/N with W6ABC: RX \(I heard them\) min /.test(next.text), `N3LO after "Link aborted": ${next && next.text}`);
  check(N3LO.logs.slice(l0[0]).filter((l) => /^S\/N with/.test(l.text)).length === 1, 'exactly one S/N line on N3LO');
  next = lineAfter(W6ABC.logs.slice(l0[1]), /^Disconnected from N3LO$/);
  check(next && /^S\/N with N3LO: /.test(next.text), `W6ABC after "Disconnected from N3LO": ${next && next.text}`);
  check(N3LO.state.snr === null, 'N3LO status bar S/N cleared');

  // Link lost on K2OLD: something else takes over its modem command port.
  l0 = [N3LO.logs.length, K2OLD.logs.length];
  await sleep(1000);
  await connect(N3LO, K2OLD);
  await waitFor(() => K2OLD.state.snr && K2OLD.state.snr.rx !== null, 5000, 'K2OLD RX reading');
  const intruder = net.createConnection({ host: '127.0.0.1', port: K2OLD.port });
  intruder.on('error', () => {});
  await waitFor(() => K2OLD.state.vara !== 'online', 5000, 'K2OLD to lose its modem link');
  await sleep(500);
  const k = K2OLD.logs.slice(l0[1]);
  const sn = k.findIndex((l) => /^S\/N with N3LO: RX \(I heard them\) min /.test(l.text));
  const problem = k.findIndex((l) => /closed the command connection/.test(l.text));
  check(sn !== -1 && problem !== -1 && sn === problem + 1, `K2OLD: S/N line right after the link-lost line (${k.slice(-3).map((l) => l.text).join(' | ')})`);
  await waitFor(() => N3LO.state.session === 'idle', 10000, 'N3LO idle');
  await sleep(500);
  next = lineAfter(N3LO.logs.slice(l0[0]), /^Disconnected from K2OLD$/);
  check(next && /^S\/N with K2OLD: /.test(next.text), `N3LO after "Disconnected from K2OLD": ${next && next.text}`);
  intruder.destroy();
  await waitFor(() => K2OLD.state.vara === 'online', 20000, 'K2OLD back online');
});

// SNR_REPLY_FRESH_MS: the answerer doesn't reply to a report that arrives while
// its own last SNR (with its hello, with an ACK, a reply, any) is under 3 s old.
// From the answerer's debug log, from..to: each report it got, the age of its own
// last SNR then, and whether it sent an SNR 0-0.6 s after (a reply). ok: no
// fresh report was answered. fresh: how many were fresh.
const SNR_REPLY_FRESH_MS = 3000;
function freshReplies(answerer, from, to) {
  const ev = ctrlEvents(answerer, from - 10000, to + 3000);
  const rows = [];
  for (const e of ev.filter((x) => x.dir === '<' && /^SNR /.test(x.text) && x.at >= from && x.at <= to)) {
    const last = ev.filter((x) => x.dir === '>' && /^SNR /.test(x.text) && x.i < e.i).pop();
    const age = last ? e.at - last.at : null;
    const reply = ev.find((x) => x.dir === '>' && /^SNR /.test(x.text) && x.i > e.i && x.at - e.at <= 600);
    rows.push({ fresh: age !== null && age < SNR_REPLY_FRESH_MS, age, reply: reply ? reply.at - e.at : null });
  }
  const bad = rows.filter((r) => r.fresh && r.reply !== null);
  return {
    ok: !bad.length,
    fresh: rows.filter((r) => r.fresh).length,
    stale: rows.filter((r) => !r.fresh),
    what: `${answerer.call}: reports got ${rows.map((r) => `[own SNR ${r.age === null ? 'none' : `${r.age} ms`} before; ${r.reply === null ? 'no reply' : `reply +${r.reply} ms`}]`).join(' ') || 'none'}`
      + `${bad.length ? `; ${bad.length} answered though its own report was under ${SNR_REPLY_FRESH_MS} ms old` : ''}`,
  };
}

scenario('first-quick', 'first contact, file then auto-disconnect: hello at connect, S/N both ways before the hang-up', async () => {
  await ensureMock();
  check(!savedSettings(W6DEF).ortooPeers.includes('W6ABC') && !savedSettings(W6ABC).ortooPeers.includes('W6DEF'), 'W6DEF and W6ABC have never met');
  let r = await api(W6DEF, 'POST', '/api/settings', { autoDisconnectAfterFile: true });
  check(r.status === 200, 'W6DEF: disconnect after my file is delivered');
  const d0 = dataLog.length;
  const m0 = mockLog.length;
  const l0 = [W6DEF.logs.length, W6ABC.logs.length];
  await connect(W6DEF, W6ABC);
  const upAt = Date.now();
  r = await api(W6DEF, 'POST', '/api/sendfile', Buffer.from('{"snr":"quick"}\n'), { 'Content-Type': 'application/octet-stream', 'X-Filename': 'snr-quick.json' });
  check(r.status === 200, `file -> ${r.status}`);
  await waitFor(() => W6DEF.state.session === 'idle' && W6ABC.state.session === 'idle', 20000, 'the automatic disconnect');
  const secs = (Date.now() - upAt) / 1000;
  check(secs < 8, `session over in ${secs.toFixed(1)} s, before any 10 s report timer`);
  await sleep(500);
  const ack = ctrlFrom(d0, 'W6ABC', /^ACK$/)[0];
  const defHello = ctrlFrom(d0, 'W6DEF', /^ORTOO$/)[0];
  const defSnr = ctrlFrom(d0, 'W6DEF', /^SNR$/)[0];
  const abcHello = ctrlFrom(d0, 'W6ABC', /^ORTOO$/)[0];
  const abcSnr = ctrlFrom(d0, 'W6ABC', /^SNR$/)[0];
  const disc = mockLines(m0, / W6DEF\s+> DISCONNECT$/)[0];
  const fileAt = dataLog.slice(d0).find((d) => d.from === 'W6DEF' && /\d+#/.test(d.text));
  check(ack && defHello && fileAt && defHello.at <= fileAt.at && defHello.at - upAt < 1000, `W6DEF (the caller): hello at connect, before the file (+${defHello ? defHello.at - upAt : '?'} ms)`);
  check(abcHello && abcSnr && abcHello.at >= defHello.at && abcSnr.at - ack.at < 300, `W6ABC: hello after W6DEF's, SNR by its ACK at the latest (${abcSnr ? abcSnr.at - ack.at : '?'} ms from the ACK)`);
  check(defSnr && disc && defSnr.at <= disc.at && disc.at >= abcSnr.at && disc.at - ack.at < AFTER_FILE_QUIET_MS + 2500,
    `W6DEF sent its SNR and hung up after W6ABC's report (+${disc ? disc.at - ack.at : '?'} ms after the ACK)`);
  check(disc && ack && disc.at - ack.at >= AFTER_FILE_QUIET_MS - 100, `the quiet time first (+${disc && ack ? disc.at - ack.at : '?'} ms, wanted ${AFTER_FILE_QUIET_MS})`);
  const fr = freshReplies(W6ABC, upAt - 1000, Date.now());
  check(fr.ok && fr.fresh >= 1, fr.what);
  check(W6DEF.logs.slice(l0[0]).some((l) => l.text === 'File delivered; disconnecting (Settings: disconnect after file)'), 'W6DEF logged "File delivered; disconnecting"');
  for (const [st, i, peer] of [[W6DEF, 0, 'W6ABC'], [W6ABC, 1, 'W6DEF']]) {
    const line = st.logs.slice(l0[i]).filter((l) => /^S\/N with /.test(l.text));
    check(line.length === 1 && new RegExp(`^S/N with ${peer}: RX \\(I heard them\\) min [\\d.]+ / avg [\\d.]+ / max [\\d.]+ dB; TX \\(they heard me\\) min [\\d.]+ `).test(line[0].text),
      `${st.call}: ${line.map((l) => l.text).join(' | ')}`);
  }
  await api(W6DEF, 'POST', '/api/settings', { autoDisconnectAfterFile: false });
});

// The first data-port write of st's since dataLog index d0 that holds its ACK,
// and the control tags in it in order (e.g. ['ACK', 'ORTOO', 'SNR']).
function ackWrite(d0, call) {
  const w = dataLog.slice(d0).find((d) => d.from === call && /\x01ACK /.test(d.text));
  return w ? { at: w.at, tags: [...w.text.matchAll(/(\d{1,6}) \x01([A-Z]+)/g)].map((m) => m[2]) } : null;
}

scenario('first-file-old-caller', `first contact, the caller on the build before (${BASELINE_REV}) sends a file: the answerer's hello and report in one write, at once when the old caller's hello is in (or in the ACK's write if the file came with it); the old caller's S/N line is complete`, async () => {
  await ensureMock();
  await restartOrtoo(W6ABC, SERVER_JS, { forget: ['W6DEF'] });
  await restartOrtoo(W6DEF, baselineServer(), { forget: ['W6ABC'] });
  try {
    check(!savedSettings(W6DEF).ortooPeers.includes('W6ABC') && !savedSettings(W6ABC).ortooPeers.includes('W6DEF'), 'W6DEF (old) and W6ABC (new) have never met');
    const d0 = dataLog.length;
    const l0 = W6DEF.logs.length;
    const lA = W6ABC.logs.length;
    const t0 = Date.now();
    await connect(W6DEF, W6ABC);
    const r = await api(W6DEF, 'POST', '/api/sendfile', Buffer.from('{"snr":"old caller"}\n'), { 'Content-Type': 'application/octet-stream', 'X-Filename': 'snr-old-caller.json' });
    check(r.status === 200, `file -> ${r.status}`);
    await waitFor(() => ctrlFrom(d0, 'W6ABC', /^ACK$/).length, 15000, 'W6ABC ACK').catch(() => null);
    await waitFor(() => W6DEF.state.snr && W6DEF.state.snr.tx !== null, 8000, 'W6DEF TX known').catch(() => null);
    await sleep(500);
    const w = ackWrite(d0, 'W6ABC');
    const hw = dataLog.slice(d0).find((d) => d.from === 'W6ABC' && /\x01ORTOO/.test(d.text));
    const helloIn = ctrlEvents(W6ABC, t0, Date.now()).find((e) => e.dir === '<' && /^ORTOO/.test(e.text));
    const atOnce = hw && helloIn && tagsOf(hw.text).join(' ') === 'ORTOO SNR' && hw.at - helloIn.at >= 0 && hw.at - helloIn.at < REPLY_AT_ONCE_MS;
    const withAck = w && w.tags.join(' ') === 'ACK ORTOO SNR';
    check(atOnce || withAck, `W6ABC: hello and report in one write, ${atOnce ? `at once (+${hw.at - helloIn.at} ms after the old caller's hello)` : withAck ? 'in the ACK\'s write' : `neither at once nor with the ACK (${hw ? `${tagsOf(hw.text).join(' ')} +${helloIn ? hw.at - helloIn.at : '?'} ms` : 'no hello'})`}`);
    const ha = ctrlFrom(d0, 'W6ABC', /^ORTOO$/);
    const sa = ctrlFrom(d0, 'W6ABC', /^SNR$/);
    check(ha.length === 1 && sa.length >= 1, `W6ABC sent ${ha.length} hello, ${sa.length} SNR`);
    const ackShown = W6DEF.logs.slice(l0).some((l) => /snr-old-caller\.json/.test(l.text) && /[Dd]elivered|confirmed/.test(l.text));
    check(ackShown, `W6DEF (old) shows the file delivered: ${W6DEF.logs.slice(l0).filter((l) => /snr-old-caller/.test(l.text)).map((l) => l.text).join(' | ')}`);
    check(W6DEF.state.snr && W6DEF.state.snr.tx !== null, `W6DEF (old) knows how W6ABC hears it: TX ${W6DEF.state.snr && W6DEF.state.snr.tx}`);
    await sleep(3000); // a reply to the old caller's first report would be out by now
    const fr = freshReplies(W6ABC, t0, Date.now());
    check(fr.ok && fr.fresh >= 1, fr.what);
    await disconnect(W6DEF, W6ABC);
    const lineA = W6ABC.logs.slice(lA).filter((l) => /^S\/N with /.test(l.text));
    check(lineA.length === 1 && /^S\/N with W6DEF: RX \(I heard them\) min [\d.]+ \/ avg [\d.]+ \/ max [\d.]+ dB; TX \(they heard me\) min [\d.]+ \/ avg [\d.]+ \/ max [\d.]+ dB$/.test(lineA[0].text),
      `W6ABC (new): ${lineA.map((l) => l.text).join(' | ') || 'no S/N line'}`);
    const line = W6DEF.logs.slice(l0).filter((l) => /^S\/N with /.test(l.text));
    check(line.length === 1 && /^S\/N with W6ABC: RX \(I heard them\) min [\d.]+ \/ avg [\d.]+ \/ max [\d.]+ dB; TX \(they heard me\) min [\d.]+ \/ avg [\d.]+ \/ max [\d.]+ dB$/.test(line[0].text),
      `W6DEF (old): ${line.map((l) => l.text).join(' | ') || 'no S/N line'}`);
  } finally {
    await restartOrtoo(W6DEF, SERVER_JS);
  }
});

// S/N report roles (server.js "S/N reports"): only the caller sends 'periodic'
// reports, every SNR_REPORT_MS; the answerer replies to each report it gets,
// once, at once (under REPLY_AT_ONCE_MS) when it arrives. Times come from the stations' own debug
// logs ("CTRL < SNR" when a report arrived, "CTRL > SNR" when one was sent).
const SNR_REPORT_MS = 10000;
function ctrlEvents(st, from = 0, to = Infinity) {
  const ev = [];
  for (const m of debugLog(st).matchAll(/^\[([^\]]+)\] CTRL ([<>]) ([^\r\n]*)/gm)) {
    const at = Date.parse(m[1]);
    if (at >= from && at <= to) ev.push({ at, i: m.index, dir: m[2], text: m[3] }); // i: log order (a reply can share its report's ms)
  }
  return ev;
}
// The answerer's SNRs, each paired with a report it got 0..REPLY_AT_ONCE_MS
// before. Reports from..to are judged; its SNRs up to 3 s later, so the last
// report's reply counts (and a reply to a report after `to` isn't unprompted).
// The SNR that goes with its hello is the reply to a report that came before
// it (an older caller reports at connect), else it isn't counted.
// A report that came while the answerer's own last SNR was under
// SNR_REPLY_FRESH_MS old gets no reply (and must not): a reply paired with it
// counts as unprompted, and it is never missing.
// unprompted: sent with no report to answer; missing: reports left unanswered.
function replyRoles(answerer, from, to) {
  const ev = ctrlEvents(answerer, from, to + 3000);
  const evOwn = ctrlEvents(answerer, from - 10000, to + 3000).filter((e) => e.dir === '>' && /^SNR /.test(e.text));
  const isFresh = (r) => { const last = evOwn.filter((e) => e.i < r.i).pop(); return !!last && r.at - last.at < SNR_REPLY_FRESH_MS; };
  const got = ev.filter((e) => e.dir === '<' && /^SNR /.test(e.text) && !isFresh(e));
  const freshN = ev.filter((e) => e.dir === '<' && /^SNR /.test(e.text) && e.at <= to && isFresh(e)).length;
  const sentAll = ev.filter((e) => e.dir === '>' && /^SNR /.test(e.text));
  const withHello = (e) => ev.some((p) => p.dir === '>' && /^ORTOO/.test(p.text) && e.at >= p.at && e.at - p.at < 50);
  const used = new Set();
  const gaps = [];
  const unprompted = [];
  for (const x of sentAll) {
    const hello = withHello(x);
    const g = got.filter((r) => !used.has(r) && r.i < x.i && x.at - r.at <= REPLY_AT_ONCE_MS).pop();
    if (g) { used.add(g); gaps.push(`${x.at - g.at}${hello ? ' (with its hello)' : ''}`); } else if (!hello) unprompted.push(Math.round((x.at - from) / 100) / 10);
  }
  const judged = got.filter((r) => r.at <= to);
  const missing = judged.filter((r) => !used.has(r)).map((r) => Math.round((r.at - from) / 100) / 10);
  return {
    ok: !unprompted.length && !missing.length && judged.length >= 2,
    what: `${answerer.call} got ${judged.length} reports to answer (+${freshN} under ${SNR_REPLY_FRESH_MS} ms after its own), sent ${sentAll.length} SNR: replies ${gaps.join(' / ') || '-'} ms after a report`
      + `${unprompted.length ? `; unprompted at +${unprompted.join(', +')} s` : ''}${missing.length ? `; unanswered reports from +${missing.join(', +')} s` : ''}`,
  };
}
// The caller's SNRs from..to: about SNR_REPORT_MS apart after its first, and
// none sent as an answer (0..REPLY_AT_ONCE_MS after a report it got).
function callerRoles(caller, from, to, { answers = true } = {}) {
  const ev = ctrlEvents(caller, from, to);
  const sent = ev.filter((e) => e.dir === '>' && /^SNR /.test(e.text));
  const got = ev.filter((e) => e.dir === '<' && /^SNR /.test(e.text));
  const gaps = sent.slice(1).map((s, i) => s.at - sent[i].at);
  const replies = answers ? sent.filter((s) => got.some((g) => s.at - g.at >= 0 && s.at - g.at <= REPLY_AT_ONCE_MS)) : [];
  return {
    ok: sent.length >= 2 && gaps.every((g) => g >= SNR_REPORT_MS - 1000 && g <= SNR_REPORT_MS + 2500) && !replies.length,
    what: `${caller.call} sent ${sent.length} SNR, ${gaps.map((g) => (g / 1000).toFixed(1)).join(' / ') || '-'} s apart`
      + `${replies.length ? `; ${replies.length} looked like answers to its peer's` : ''}`,
  };
}
const txBothWays = (a, b) => !!(a.state.snr && a.state.snr.tx !== null && b.state.snr && b.state.snr.tx !== null);
const txText = (a, b) => `${a.call} TX ${a.state.snr && a.state.snr.tx}, ${b.call} TX ${b.state.snr && b.state.snr.tx}`;

// A session caller -> answerer, a line each way, then quiet for secs: report roles.
async function idleSession(caller, answerer, secs) {
  await connect(caller, answerer);
  const from = Date.now();
  await api(caller, 'POST', '/api/send', { text: 'reports 1' });
  await sleep(1500);
  await api(answerer, 'POST', '/api/send', { text: 'reports 2' });
  await sleep(secs * 1000 - 1500);
  const to = Date.now();
  await sleep(3000); // the last report's reply
  return { from, to };
}

scenario('report-roles', 'idle session, 35 s: only the caller reports every 10 s; the answerer replies to each at once when it arrives, and sends none of its own', async () => {
  await ensureMock();
  const { from, to } = await idleSession(N3LO, W6ABC, 35);
  const c = callerRoles(N3LO, from, to);
  check(c.ok, c.what);
  const a = replyRoles(W6ABC, from, to);
  check(a.ok, a.what);
  check(txBothWays(N3LO, W6ABC), `S/N both ways: ${txText(N3LO, W6ABC)}`);
  await disconnect(N3LO, W6ABC);
});

scenario('report-old-caller', `the caller on the build before (${BASELINE_REV}, its own 10 s timer): the new answerer replies to each report, none of its own, no ping-pong`, async () => {
  await ensureMock();
  await restartOrtoo(N3LO, baselineServer());
  try {
    const { from, to } = await idleSession(N3LO, W6ABC, 30);
    const c = callerRoles(N3LO, from, to, { answers: false });
    check(c.ok, `old caller: ${c.what}`);
    const a = replyRoles(W6ABC, from, to);
    check(a.ok, a.what);
    check(txBothWays(N3LO, W6ABC), `S/N both ways: ${txText(N3LO, W6ABC)}`);
    await disconnect(N3LO, W6ABC);
  } finally {
    await restartOrtoo(N3LO, SERVER_JS);
  }
});

scenario('report-old-answerer', `the answerer on the build before (${BASELINE_REV}, its own 10 s timer): the new caller keeps to its timer and answers nothing, no ping-pong`, async () => {
  await ensureMock();
  await restartOrtoo(W6ABC, baselineServer());
  try {
    const { from, to } = await idleSession(N3LO, W6ABC, 30);
    // The two timers run independently, so a report of the caller's may by chance
    // come 1.5 s after the old answerer's: only the spacing tells.
    const c = callerRoles(N3LO, from, to, { answers: false });
    check(c.ok, `new caller: ${c.what}`);
    const old = ctrlEvents(W6ABC, from, to).filter((e) => e.dir === '>' && /^SNR /.test(e.text)).length;
    check(old >= 2 && old <= 5, `old answerer: ${old} SNR in 30 s (its own timer)`);
    check(txBothWays(N3LO, W6ABC), `S/N both ways: ${txText(N3LO, W6ABC)}`);
    await disconnect(N3LO, W6ABC);
  } finally {
    await restartOrtoo(W6ABC, SERVER_JS);
  }
});

scenario('report-reply-busy', 'a report, then at once a 40 KB file: one reply, at once when the report came alone (else held, in the ACK\'s write); none of its own', async () => {
  await ensureMock();
  await connect(N3LO, W6ABC);
  const from = Date.now();
  await api(N3LO, 'POST', '/api/send', { text: 'busy 1' });
  // N3LO's next report after its first, then at once a ~40 KB file (over 10 s at 4000 B/s).
  const d0 = dataLog.length;
  await waitFor(() => ctrlFrom(d0, 'N3LO', /^SNR$/).some((x) => x.at - from > 3000), 20000, 'a periodic report from N3LO');
  const rep = ctrlFrom(d0, 'N3LO', /^SNR$/).find((x) => x.at - from > 3000);
  const r = await api(N3LO, 'POST', '/api/sendfile', require('crypto').randomBytes(40000), { 'Content-Type': 'application/octet-stream', 'X-Filename': 'snr-busy.bin' });
  check(r.status === 200, `40 KB file right after N3LO's report (+${Date.now() - rep.at} ms) -> ${r.status}`);
  await waitFor(() => ctrlFrom(d0, 'W6ABC', /^ACK$/).length, 40000, 'W6ABC ACK');
  await sleep(4000);
  const ack = ctrlFrom(d0, 'W6ABC', /^ACK$/)[0];
  const nextRep = ctrlFrom(d0, 'N3LO', /^SNR$/).find((x) => x.at > ack.at);
  const until = nextRep ? nextRep.at + 1000 : Infinity; // a later report has a reply of its own
  // The reply goes at once when the report came on its own (Fix 2), or, when it
  // came in the same chunk as the file's start, is held and rides in the ACK's
  // write (reply-slot tests that case on a fake VardeFM). Either way: one reply,
  // and with the ACK at most the ACK's own report, in its write.
  const snrs = ctrlFrom(d0, 'W6ABC', /^SNR$/).filter((x) => x.at > rep.at && x.at < until);
  const beforeAck = snrs.filter((x) => x.at < ack.at);
  const withAck = snrs.filter((x) => x.at >= ack.at && x.at - ack.at < 50);
  const w = ackWrite(d0, 'W6ABC');
  const got = ctrlEvents(W6ABC, rep.at - 1000, ack.at).find((e) => e.dir === '<' && /^SNR /.test(e.text));
  const sentEv = got && ctrlEvents(W6ABC, rep.at - 1000, ack.at).find((e) => e.dir === '>' && /^SNR /.test(e.text) && e.i > got.i);
  const atOnce = beforeAck.length === 1 && got && sentEv && sentEv.at - got.at < REPLY_AT_ONCE_MS;
  const held = beforeAck.length === 0 && w && w.tags.join(' ') === 'ACK SNR';
  check((atOnce || held) && snrs.length === beforeAck.length + withAck.length && withAck.length <= 1,
    `W6ABC: ${atOnce ? `the reply at once (+${sentEv.at - got.at} ms after the report was in)` : held ? 'the reply held, in the ACK\'s write' : 'neither at once nor in the ACK\'s write'}; `
    + `SNR ${snrs.map((x) => `${x.at - ack.at} ms`).join(', ') || 'none'} from the ACK; ACK write ${w ? w.tags.join(' ') : 'none'}`);
  const evB = ctrlEvents(W6ABC, from - 5000, rep.at);
  const before = evB.filter((e, i) => e.at >= from && e.dir === '>' && /^SNR /.test(e.text)
    && !evB.slice(0, i).some((p) => p.dir === '>' && /^ORTOO/.test(p.text) && e.at - p.at < 50));
  check(!before.length, `W6ABC sent no SNR of its own before the file, its hello's aside (${before.length})`);
  await disconnect(N3LO, W6ABC);
});

scenario('report-reply-stale', 'the answerer\'s last report (with its ACK) over 3 s old: it still replies to the caller\'s next report, at once', async () => {
  await ensureMock();
  await connect(N3LO, W6ABC);
  const from = Date.now();
  await sleep(3000);
  const d0 = dataLog.length;
  const r = await api(N3LO, 'POST', '/api/sendfile', Buffer.from('{"snr":"stale"}\n'), { 'Content-Type': 'application/octet-stream', 'X-Filename': 'snr-stale.json' });
  check(r.status === 200, `small file -> ${r.status}`);
  await waitFor(() => ctrlFrom(d0, 'W6ABC', /^ACK$/).length, 15000, 'W6ABC ACK');
  const ackAt = Date.now();
  // N3LO's next report after the ACK, then time for the reply.
  await waitFor(() => ctrlEvents(W6ABC, ackAt + 3000, Infinity).some((e) => e.dir === '<' && /^SNR /.test(e.text)), 20000, 'N3LO\'s next report, over 3 s after the ACK');
  await sleep(3000);
  const ev = ctrlEvents(W6ABC, from - 5000, Date.now());
  const ackSnr = ev.filter((e) => e.dir === '>' && /^SNR /.test(e.text) && e.at >= ackAt - 2000 && e.at <= ackAt + 500).pop();
  const next = ev.find((e) => e.dir === '<' && /^SNR /.test(e.text) && e.at >= ackAt + 3000);
  const lastOwn = next && ev.filter((e) => e.dir === '>' && /^SNR /.test(e.text) && e.i < next.i).pop();
  const age = next && lastOwn ? next.at - lastOwn.at : null;
  check(ackSnr, `W6ABC reported with its ACK (${ackSnr ? ackSnr.text : 'none'})`);
  check(age !== null && age >= SNR_REPLY_FRESH_MS, `N3LO's next report came ${age} ms after W6ABC's own last SNR (wanted >= ${SNR_REPLY_FRESH_MS})`);
  const reply = next && ev.find((e) => e.dir === '>' && /^SNR /.test(e.text) && e.i > next.i && e.at - next.at <= REPLY_AT_ONCE_MS);
  check(reply, `W6ABC replied ${reply ? `${reply.at - next.at} ms` : 'nothing'} after it`);
  await disconnect(N3LO, W6ABC);
});

scenario('relay-call', 'Send File while not connected (relay engine call and hang-up): our SNR reaches the peer before DISCONNECT, every run', async () => {
  await ensureMock();
  // N3LO -> W6ABC three times, K2OLD -> N3LO once (a station with no UNPROTO SN),
  // then N3LO -> W6ABC twice with N3LO's BUFFER 0 coming 4 s late (as on air,
  // after the peer's ACK): the report is still held back by the "buffer not
  // empty" rule when the relay engine hangs up, so only the flush in
  // relayHangUp() can send it.
  const runs = [[N3LO, W6ABC], [N3LO, W6ABC], [N3LO, W6ABC], [K2OLD, N3LO], [N3LO, W6ABC, 4000], [N3LO, W6ABC, 4000]];
  for (const [i, [from, to, lag]] of runs.entries()) {
    await sleep(1000);
    mock.setBufferLag(from.call, lag || 0);
    const d0 = dataLog.length;
    const m0 = mockLog.length;
    const l0 = to.logs.length;
    const tRun = Date.now();
    const name = `snr-relay-${i + 1}.json`;
    const r = await api(from, 'POST', '/api/sendfile', Buffer.from(`{"snr":"relay ${i + 1}"}\n`), {
      'Content-Type': 'application/octet-stream', 'X-Filename': name, 'X-To': to.call, 'X-Via1': '', 'X-Via2': '',
    });
    check(r.status === 200, `run ${i + 1}: ${from.call} Send File to ${to.call} while idle -> ${r.status}`);
    await waitFor(() => mockLines(m0, new RegExp(` ${from.call}\\s+> CONNECT `)).length, 10000, `${from.call}'s call`);
    await waitFor(() => mockLines(m0, new RegExp(` ${from.call}\\s+> DISCONNECT$`)).length, 30000, `${from.call}'s hang-up`);
    await waitFor(() => from.state.session === 'idle' && to.state.session === 'idle', 10000, 'both idle');
    await sleep(300);
    const disc = mockLines(m0, new RegExp(` ${from.call}\\s+> DISCONNECT$`))[0];
    const ours = ctrlFrom(d0, from.call, /^SNR$/).filter((x) => x.at <= disc.at);
    const ack = ctrlFrom(d0, to.call, /^ACK$/)[0];
    check(ack && ours.length >= 1, `run ${i + 1}${lag ? ` (BUFFER 0 ${lag / 1000} s late)` : ''}: ${to.call} got ${from.call}'s SNR before its DISCONNECT (${ours.map((x) => `${x.at - disc.at} ms`).join(', ') || 'none'})`);
    if (lag) check(ours.length && disc.at - ours[ours.length - 1].at < 1000 && ours[ours.length - 1].at > ack.at + 1000, `run ${i + 1}: the report went at the hang-up, not with the ACK (${ours.length ? ours[ours.length - 1].at - ack.at : '?'} ms after the ACK)`);
    const line = to.logs.slice(l0).filter((l) => new RegExp(`^S/N with ${from.call}: `).test(l.text));
    check(line.length === 1 && /TX \(they heard me\) min [\d.]+ /.test(line[0].text), `run ${i + 1}: ${to.call}: ${line.map((l) => l.text).join(' | ')}`);
    const fr = freshReplies(to, tRun, Date.now());
    check(fr.ok && fr.fresh >= 1, `run ${i + 1}: ${fr.what}`);
    const fl = from.logs.filter((l) => l.text && l.text.includes(name));
    check(fl.length, `run ${i + 1}: ${from.call} sent ${name}`);
  }
  mock.setBufferLag(N3LO.call, 0);
});

// ------------------------------------------------------------------- run --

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
  for (const st of procs) stopOrtoo(st);
  await sleep(500);
  if (mock) {
    fs.writeFileSync(path.join(workdir, 'mock-net.log'), `${mockLog.map((x) => x.l).join('\n')}\n`);
    mock.stop();
  }
  console.log('');
  for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name.padEnd(14)} ${r.title}  (${r.secs} s)`);
  const passed = results.filter((r) => r.ok).length;
  console.log(`\n${passed} passed, ${results.length - passed} failed (of ${results.length})${passed === results.length ? ' - ALL PASS' : ''}`);
  console.log(`logs: ${workdir}`);
  process.exit(passed === results.length ? 0 : 1);
})();
