// via-test.js — Connect via other stations on VardeFM 0.3.2+ (native
// digipeating: CONNECT <me> <target> VIA <d1> [<d2>], the middle stations
// running `vardefm modem --digi`), and everything around it.
//
//   node tools/via-test.js [workdir] [--only name,name]
//
// Scenarios:
//   caps-version   nativeVia from the VERSION reply (x.y.z as numbers, >= 0.3.2),
//                  Modem = Auto and Modem = VardeFM; no reply; Send File's
//                  store-and-forward still on with 0.3.2
//   command-text   the exact CONNECT … VIA line for one and two Vias (lower case typed)
//   routed         mock-net N3LO → N3LO-7 (digi) → N3LO-5, and via N3LO-7, W6DIG:
//                  "Connected to N3LO-5 via …", route in the state, chat both
//                  ways, Recent saved with its Vias, N3LO-5 not counted as heard
//   timeout-hops   a VardeFM 0.3.2 that never answers: ABORT at 24 / 47 / 71 s
//                  for 0 / 1 / 2 Vias (the modem's own window + 5 s), with the wording
//   wrong-via      WRONG to a Via call: idle, the wording, Recent untouched, Via
//                  off until the modem reconnects (409, no CONNECT), direct still works
//   no-answer-via  via a station that isn't a digipeater: the no-answer wording
//   older          VardeFM 0.3.1 and "mock-net": API refuses a Via (no CONNECT on
//                  the air) with "needs VardeFM 0.3.2+"; in the page (headless
//                  Edge) Connect's Via 1 / 2 are disabled with that hint, and
//                  enabled on 0.3.2
//   heard-recent   in N3LO's page: Connect → Recent fills Vias only from VardeFM
//                  connects ("(digipeated)"; a VARA FM-era path: "(target only)"),
//                  a Heard row with a relay path fills the target only, and the
//                  Connect Via / Send File Via notes say which is which
//   snr-labels     routed S/N is the last hop's: "RX 12.0 dB (N3LO-7) / TX 9.0 dB
//                  (last hop)" with tooltips, "S/N with … via … (last hop)" at both
//                  ends, Heard's reading credited to the digipeater (repeatedFrom),
//                  the called side told the path by \x01VIA and its CONNECTED
//                  credit taken back; also with two digipeaters
//   own-call       N3LO-5 calling N3LO-5 (with or without Via) / Send File To N3LO-5:
//                  refused in the page and the API, nothing on the air (VARA FM: vara-same)
//   relay-032      Send File via an Ortoo relay with every station on 0.3.2:
//                  delivered with its receipt, no CONNECT … VIA on the air
//   vara-same      a fake VARA FM gets exactly the same command and data bytes,
//                  log lines and API answers from this server.js as from the one
//                  before Via on VardeFM (git: the parent of the first commit
//                  with "nativeVia"), for direct / Via / WRONG / Stop
//
// Scratch ports only: mock-net 9400-9472 (+1 data, +2 KISS), fake modems
// 9500-9551, dead KISS port 9599, Ortoo HTTP 3261-3272, CDP 9251. Your
// settings.json is never touched and no server is pointed at KISS port 8100.

'use strict';

const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');
const http = require('http');
const { spawn, execFileSync } = require('child_process');
const { startMockNet } = require('./mock-net');

const REPO = path.join(__dirname, '..');
const SERVER_JS = path.join(REPO, 'server.js');
const CDP = 9251;
const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const DEAD_KISS = 9599;

const args = process.argv.slice(2);
const onlyArg = args.indexOf('--only');
const only = onlyArg !== -1 ? args[onlyArg + 1].split(',') : null;
const workdir = args.find((a, i) => !a.startsWith('--') && args[i - 1] !== '--only')
  || fs.mkdtempSync(path.join(os.tmpdir(), 'ortoo-via-test-'));
fs.mkdirSync(workdir, { recursive: true });
const want = (name) => !only || only.includes(name);

const t0 = Date.now();
const out = (...p) => console.log(`[${String(((Date.now() - t0) / 1000).toFixed(1)).padStart(6)} s]`, ...p);
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });

// ------------------------------------------------------------- stations --

// mock-net stations with an Ortoo
// N3LO's settings start with a Recent path from VARA FM days (untagged, Vias = VARA digipeaters).
const N3LO = { call: 'N3LO', port: 9400, http: 3261, extra: { recentPaths: [{ target: 'K1VAR', vias: ['W6VAR'] }] } };
const N5 = { call: 'N3LO-5', port: 9420, http: 3262 };
const OLD = { call: 'K2OLD', port: 9440, http: 3263 };
const REL = { call: 'W6REL', port: 9460, http: 3264 };
const MOK = { call: 'K7MOK', port: 9470, http: 3265 };
// fake modems (VardeFM 0.3.2 that never answers a call, one that answers WRONG
// to any VIA, one whose VERSION reply the test sets, a VARA FM)
const FV0 = { call: 'N0SIL', port: 9500, http: 3266, kissPort: DEAD_KISS };
const FV1 = { call: 'N1SIL', port: 9510, http: 3267, kissPort: DEAD_KISS };
const FV2 = { call: 'N2SIL', port: 9520, http: 3268, kissPort: DEAD_KISS };
const FW = { call: 'K9LIE', port: 9530, http: 3269, kissPort: DEAD_KISS };
const FC = { call: 'K0VER', port: 9540, http: 3270, kissPort: DEAD_KISS };
const VNEW = { call: 'V0ARA', name: 'V0ARA-new', port: 9550, http: 3271, kissPort: DEAD_KISS };
const VOLD = { call: 'V0ARA', name: 'V0ARA-old', port: 9550, http: 3272, kissPort: DEAD_KISS };

const mockLog = [];
const mock = startMockNet({
  control: 0,
  rate: 4000,
  airScale: 0.25,
  stations: {
    N3LO: N3LO.port, 'N3LO-7': 9410, 'N3LO-5': N5.port, W6DIG: 9430, K2OLD: OLD.port, W6NOD: 9450, W6REL: REL.port, K7MOK: MOK.port,
  },
  versions: {
    N3LO: 'VardeFM 0.3.2-ortoo.1', 'N3LO-7': 'VardeFM 0.3.2-ortoo.1', 'N3LO-5': 'VardeFM 0.3.2', W6DIG: 'VardeFM 0.3.2',
    K2OLD: 'VardeFM 0.3.1', W6NOD: 'VardeFM 0.3.2', W6REL: 'VardeFM 0.3.2-ortoo.1',
  }, // K7MOK: "VardeFM mock-net"
  digi: ['N3LO-7', 'W6DIG'],
  hear: [
    ['N3LO', 'N3LO-7'], ['N3LO-7', 'N3LO-5'], ['N3LO-7', 'W6DIG'], ['W6DIG', 'N3LO-5'],
    ['N3LO', 'W6NOD'], ['W6NOD', 'N3LO-5'], ['N3LO', 'W6REL'], ['W6REL', 'N3LO-5'],
    ['K2OLD', 'N3LO-7'], ['K7MOK', 'N3LO-7'],
  ],
}, { quiet: true });
mock.events.on('log', (l) => mockLog.push(l));
const airCalls = [];
mock.events.on('call', (c) => airCalls.push({ ...c, at: Date.now() }));
const airLinks = [];
mock.events.on('connected', (c) => airLinks.push({ ...c, at: Date.now() }));

// A fake VardeFM / VARA FM command port. opts.version: VERSION reply (null:
// none); opts.via: 'silent' (CONNECT: OK, then nothing) or 'wrong' (WRONG to
// any CONNECT … VIA). ABORT / DISCONNECT while calling: DISCONNECTED.
// opts.vara: VARA FM-style (no OK before VERSION; CONNECTED etc. from the test).
function fakeModem(port, opts) {
  const f = { lines: [], data: [], sock: null, calling: false, servers: [], versions: 0, ...opts };
  const srv = (p, onConn) => { const s = net.createServer(onConn).listen(p, '127.0.0.1'); f.servers.push(s); };
  f.say = (l) => { if (f.sock && !f.sock.destroyed) f.sock.write(`${l}\r`); };
  srv(port, (sock) => {
    if (f.sock) f.sock.destroy();
    f.sock = sock;
    f.calling = false;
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
        if (w === 'VERSION') {
          f.versions++;
          if (f.version === null) continue; // no reply at all
          if (!f.vara) f.say('OK');
          f.say(`VERSION ${f.version}`);
          continue;
        }
        if (w === 'CONNECT' && f.via === 'wrong' && /\sVIA\s/i.test(l)) { f.say('WRONG'); continue; }
        f.say('OK');
        if (w === 'CONNECT') f.calling = true;
        if ((w === 'ABORT' || w === 'DISCONNECT') && (f.calling || f.linked)) { f.calling = false; f.linked = false; f.say('DISCONNECTED'); }
      }
    });
  });
  srv(port + 1, (sock) => {
    f.dataSock = sock;
    sock.on('error', () => {});
    sock.on('data', (d) => f.data.push(Buffer.from(d)));
  });
  f.count = (re, since = 0) => f.lines.filter((x) => x.at >= since && re.test(x.l)).length;
  f.find = (re, since = 0) => f.lines.find((x) => x.at >= since && re.test(x.l)) || null;
  f.kick = () => { if (f.sock) f.sock.destroy(); };
  f.reset = () => { f.lines = []; f.data = []; f.versions = 0; };
  f.stop = () => { if (f.sock) f.sock.destroy(); if (f.dataSock) f.dataSock.destroy(); f.servers.forEach((s) => s.close()); };
  return f;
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
    kissHost: '127.0.0.1', kissPort: st.kissPort || st.port + 2, // never 8100
    ...(st.extra || {}),
  }, null, 2));
  st.logs = [];
  st.rows = new Map();
  st.state = null;
  st.settings = null;
  const o = fs.openSync(path.join(st.dir, 'server.out'), 'a');
  st.proc = spawn(process.execPath, [serverJs], {
    env: { ...process.env, ORTOO_SETTINGS: st.settingsPath, PORT: String(st.http), ORTOO_TIME_SCALE: String(st.scale || 1) },
    stdio: ['ignore', o, o],
    windowsHide: true,
  });
  watch(st);
}
function stopOrtoo(st) {
  return new Promise((resolve) => {
    if (!st.proc || st.proc.exitCode !== null || st.proc.signalCode !== null) { resolve(); return; }
    st.gen = (st.gen || 0) + 1; // no more reconnects of the event stream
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
        if (ev[1] === 'init') { st.state = d.state; st.settings = d.settings; for (const e of d.deliveries) st.rows.set(e.id, e); }
        if (ev[1] === 'state') st.state = d;
        if (ev[1] === 'settings') st.settings = d;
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
    await sleep(100);
  }
}
const online = (st) => st.state && st.state.vara === 'online' && st.state.modem;
const idle = (st) => st.state && st.state.session === 'idle';
const logsSince = (st, since, re = /./) => st.logs.filter((l) => l.at >= since && re.test(l.text));
const fmtLines = (ls) => ls.map((l) => `"${l.text}"`).join(' | ');
const heardOf = async (st, call) => ((await api(st, 'GET', '/api/heard')).json || []).find((h) => h.callsign === call) || null;

// ------------------------------------------------------------------ CDP --

let ws = null; let cdpId = 0;
const pend = new Map();
function send(method, params = {}) {
  return new Promise((res) => {
    const i = ++cdpId;
    pend.set(i, res);
    ws.send(JSON.stringify({ id: i, method, params }));
  });
}
async function evalIn(expr) {
  const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(`eval: ${JSON.stringify(r.exceptionDetails).slice(0, 300)}`);
  return r.result.value;
}
let edge = null;
async function startEdge() {
  edge = spawn(EDGE, ['--headless=new', '--disable-gpu', `--remote-debugging-port=${CDP}`, `--user-data-dir=${path.join(workdir, 'edge')}`, 'about:blank'], { stdio: 'ignore' });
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
  await send('Page.enable');
  await send('Runtime.enable');
}
async function openPage(st) {
  await send('Page.navigate', { url: `http://127.0.0.1:${st.http}/` });
  await waitFor(() => evalIn(`typeof openConnect === 'function' && !!state.modem && state.modem.name === 'VardeFM' && settings.callsign === ${JSON.stringify(st.call)}`), 20000, `${st.call}'s page`);
}
// Opens Connect as the menu does and reads Via 1 / Via 2.
const connectVias = () => evalIn(`(() => { document.querySelectorAll('dialog').forEach((d) => { if (d.open) d.close(); }); openConnect();
  const r = ['via1', 'via2'].map((id) => { const i = document.getElementById(id); return { disabled: i.disabled, title: i.closest('label').title, value: i.value }; });
  document.getElementById('dlg-connect').close(); return r; })()`);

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

// The server.js from before Via on VardeFM, with the files it needs, for vara-same.
function baselineServer() {
  const git = (...a) => execFileSync('git', a, { cwd: REPO, encoding: 'utf8' }).trim();
  const first = git('log', '--format=%H', '--reverse', '-S', 'nativeVia', '--', 'server.js').split('\n').filter(Boolean)[0];
  const rev = first ? `${first}~1` : 'HEAD';
  const sha = git('rev-parse', '--short', rev);
  const dir = path.join(workdir, `baseline-${sha}`);
  for (const f of git('ls-tree', '-r', '--name-only', rev).split('\n').filter(Boolean)) {
    if (!/^(server\.js|deliveries\.js|relay-store\.js|form-loader\.js|package\.json|settings\.default\.json|public\/|forms\/)/.test(f)) continue;
    const to = path.join(dir, f);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.writeFileSync(to, execFileSync('git', ['show', `${rev}:${f}`], { cwd: REPO }));
  }
  return { file: path.join(dir, 'server.js'), sha };
}

const fakes = {};
let baseline = null;

async function run() {
  // Fakes and servers needed by the selected scenarios.
  const need = new Set();
  const use = (names, sts) => { if (names.some(want)) sts.forEach((s) => need.add(s)); };
  use(['routed', 'no-answer-via', 'older', 'relay-032', 'heard-recent', 'snr-labels', 'own-call'], [N3LO, N5]);
  use(['older'], [OLD, MOK]);
  use(['relay-032'], [REL]);
  use(['command-text', 'timeout-hops'], [FV0, FV1, FV2]);
  use(['wrong-via'], [FW]);
  use(['caps-version'], [FC]);
  if (need.has(FV0)) for (const st of [FV0, FV1, FV2]) fakes[st.call] = fakeModem(st.port, { version: 'VardeFM 0.3.2', via: 'silent' });
  if (need.has(FW)) fakes[FW.call] = fakeModem(FW.port, { version: 'VardeFM 0.3.2-ortoo.1', via: 'wrong' });
  if (need.has(FC)) fakes[FC.call] = fakeModem(FC.port, { version: 'VardeFM 0.3.1', via: 'silent' });
  for (const st of need) startOrtoo(st);
  await waitFor(() => [...need].every(online), 30000, 'Ortoo servers online');
  if (['older', 'heard-recent', 'snr-labels', 'own-call'].some(want)) await startEdge();

  await scenario('caps-version', 'nativeVia from the VERSION reply (x.y.z >= 0.3.2, as numbers), Auto and manual VardeFM, no reply', async () => {
    const f = fakes[FC.call];
    // [VERSION reply, Modem setting, expected nativeVia]. Each step changes the
    // Modem setting, which reconnects at once.
    const steps = [
      ['VardeFM 0.3.1', 'VardeFM', false], ['VardeFM 0.3.2', 'auto', true], ['VardeFM 0.3.2-ortoo.1', 'VardeFM', true],
      ['VardeFM 0.4.0', 'auto', true], ['VardeFM 0.10.0', 'VardeFM', true], ['VardeFM 1.0.0', 'auto', true],
      ['VardeFM 0.2.9', 'VardeFM', false], ['VardeFM mock-net', 'auto', false], ['VardeFM 0.3.10', 'VardeFM', true],
      ['VardeFM 0.3.2', 'auto', true],
    ];
    for (const [reply, modem, expect] of steps) {
      f.version = reply;
      const v0 = f.versions;
      // Same Modem setting as now: kick the command port instead (reconnect after 5 s).
      if ((FC.modemSetting || 'auto') === modem) f.kick();
      else { const r = await api(FC, 'POST', '/api/settings', { modem }); if (r.status !== 200) throw new Error(`settings: ${r.status}`); }
      FC.modemSetting = modem;
      await waitFor(() => f.versions > v0 && online(FC) && FC.state.modem.label === reply, 15000, `detection of "${reply}"`);
      const m = FC.state.modem;
      check(m.name === 'VardeFM' && m.caps.nativeVia === expect,
        `"${reply}" (Modem ${modem === 'auto' ? 'Auto' : 'VardeFM'}): nativeVia ${m.caps.nativeVia}, version ${JSON.stringify(m.version)}`);
      if (reply === 'VardeFM 0.3.2-ortoo.1') check(m.version === '0.3.2', `"0.3.2-ortoo.1" parsed as x.y.z ${m.version}`);
    }
    const c = FC.state.modem.caps;
    check(c.via === false && c.ackInSession === true, `0.3.2: via ${c.via}, ackInSession ${c.ackInSession} (store-and-forward Send File still on)`);
    // No VERSION reply at all.
    f.version = null;
    let v0 = f.versions;
    let r = await api(FC, 'POST', '/api/settings', { modem: 'VardeFM' });
    FC.modemSetting = 'VardeFM';
    await waitFor(() => r.status === 200 && f.versions > v0 && online(FC), 15000, 'detection with no reply (manual)');
    check(FC.state.modem.name === 'VardeFM' && FC.state.modem.caps.nativeVia === false && FC.state.modem.version === null,
      `no reply, Modem VardeFM: nativeVia ${FC.state.modem.caps.nativeVia}`);
    v0 = f.versions;
    r = await api(FC, 'POST', '/api/settings', { modem: 'auto' });
    FC.modemSetting = 'auto';
    await waitFor(() => r.status === 200 && f.versions > v0 && online(FC), 15000, 'detection with no reply (auto)');
    check(FC.state.modem.name === 'VARA FM' && FC.state.modem.how === 'assumed', `no reply, Modem Auto: assumed ${FC.state.modem.name} (as before)`);
    check(f.count(/^CONNECT/) === 0, 'never probed with a CONNECT');
  });

  await scenario('command-text', 'CONNECT … VIA sent as typed (CAPS), one and two Vias; direct unchanged', async () => {
    const f = fakes[FV0.call];
    for (const [body, line] of [
      [{ callsign: 'k1abc', via1: 'n3lo-7', via2: '' }, 'CONNECT N0SIL K1ABC VIA N3LO-7'],
      [{ callsign: 'K1ABC', via1: 'N3LO-7', via2: 'w6dig' }, 'CONNECT N0SIL K1ABC VIA N3LO-7 W6DIG'],
      [{ callsign: 'K1ABC', via1: '', via2: 'W6DIG' }, 'CONNECT N0SIL K1ABC VIA W6DIG'],
      [{ callsign: 'K1ABC' }, 'CONNECT N0SIL K1ABC'],
    ]) {
      const s0 = Date.now();
      const r = await api(FV0, 'POST', '/api/connect', body);
      await waitFor(() => f.count(/^CONNECT/, s0) === 1, 3000, 'CONNECT');
      const sent = f.find(/^CONNECT/, s0).l;
      check(r.status === 200 && sent === line, `${JSON.stringify(body)} -> "${sent}"`);
      const via = [body.via1, body.via2].filter(Boolean).map((v) => v.toUpperCase());
      await waitFor(() => logsSince(FV0, s0, /^Calling /).length, 3000, '"Calling …"');
      check(logsSince(FV0, s0, /^Calling /).some((l) => l.text === `Calling K1ABC${via.length ? ` via ${via.join(', ')}` : ''}…`), `log: ${fmtLines(logsSince(FV0, s0, /^Calling /))}`);
      await api(FV0, 'POST', '/api/abort', {});
      await waitFor(() => idle(FV0), 3000, 'idle');
      // The aborted call's DISCONNECTED starts a 0.5 s drain; a call placed
      // before it ends is reset to idle by it (an older race, not about Via).
      await sleep(1000);
    }
  });

  await scenario('routed', 'N3LO → N3LO-5 via N3LO-7 (and via N3LO-7, W6DIG): connected, chat both ways, Recent, no heard credit', async () => {
    for (const vias of [['N3LO-7'], ['N3LO-7', 'W6DIG']]) {
      const s0 = Date.now();
      const h0 = await heardOf(N3LO, 'N3LO-5');
      const r = await api(N3LO, 'POST', '/api/connect', { callsign: 'N3LO-5', via1: vias[0], via2: vias[1] || '' });
      check(r.status === 200, `POST /api/connect via ${vias.join(', ')} -> ${r.status}`);
      await waitFor(() => N3LO.state.session === 'connected' && N5.state.session === 'connected', 10000, 'both connected');
      const link = airLinks.find((l) => l.at >= s0);
      check(link && link.from === 'N3LO' && link.to === 'N3LO-5' && link.via.join(',') === vias.join(','), `on the air: ${JSON.stringify(link)}`);
      const want1 = `Connected to N3LO-5 via ${vias.join(', ')} (NARROW)`;
      check(logsSince(N3LO, s0, /^Connected to /).some((l) => l.text === want1), `N3LO: "${want1}" (${fmtLines(logsSince(N3LO, s0, /^Connected/))})`);
      check(JSON.stringify(N3LO.state.route) === JSON.stringify(vias), `N3LO state.route ${JSON.stringify(N3LO.state.route)}`);
      const p = (N3LO.settings.recentPaths || [])[0];
      check(p && p.target === 'N3LO-5' && p.vias.join(',') === vias.join(',') && p.modem === 'VardeFM', `Recent: ${JSON.stringify(p)}`);
      // Chat both ways over the routed link.
      await api(N3LO, 'POST', '/api/send', { text: `hello via ${vias.join(' ')}` });
      await waitFor(() => logsSince(N5, s0).some((l) => l.kind === 'rx' && l.text.includes(`hello via ${vias.join(' ')}`)), 10000, 'N3LO-5 gets the line');
      await api(N5, 'POST', '/api/send', { text: 'and back' });
      await waitFor(() => logsSince(N3LO, s0).some((l) => l.kind === 'rx' && l.text.includes('and back')), 10000, 'N3LO gets the answer');
      check(true, 'chat both ways');
      const h = await heardOf(N3LO, 'N3LO-5');
      check(!h || h.count === (h0 ? h0.count : 0), `N3LO-5 not counted as heard at N3LO (${h ? `count ${h.count}, path ${JSON.stringify(h.path)}` : 'not listed'})`);
      await api(N3LO, 'POST', '/api/disconnect', {});
      await waitFor(() => idle(N3LO) && idle(N5), 15000, 'link down');
      check(JSON.stringify(N3LO.state.route) === '[]', 'route cleared when idle');
      await sleep(500);
    }
  });

  await scenario('timeout-hops', 'VardeFM 0.3.2 that never answers: ABORT at 24 / 47 / 71 s for 0 / 1 / 2 Vias, with the wording', async () => {
    const cases = [
      [FV0, {}, 24, 'No answer from K0XYZ (busy, out of range, or not listening)'],
      [FV1, { via1: 'N3LO-7' }, 47, 'No answer from K0XYZ via N3LO-7 (K0XYZ or N3LO-7 not reachable, or its modem isn\'t running --digi)'],
      [FV2, { via1: 'N3LO-7', via2: 'W6DIG' }, 71, 'No answer from K0XYZ via N3LO-7, W6DIG (K0XYZ, N3LO-7 or W6DIG not reachable, or their modems aren\'t running --digi)'],
    ];
    const s0 = Date.now();
    await Promise.all(cases.map(([st, via]) => api(st, 'POST', '/api/connect', { callsign: 'K0XYZ', ...via })));
    await Promise.all(cases.map(async ([st, , secs, text]) => {
      const f = fakes[st.call];
      await waitFor(() => f.count(/^ABORT$/, s0) > 0, (secs + 6) * 1000, `ABORT from ${st.call}`);
      const at = (f.find(/^ABORT$/, s0).at - f.find(/^CONNECT/, s0).at) / 1000;
      check(at >= secs - 0.5 && at <= secs + 1.5, `${st.call}: ABORT ${at.toFixed(1)} s after CONNECT (expected ${secs} s)`);
      await waitFor(() => idle(st), 3000, `${st.call} idle`);
      const lines = logsSince(st, s0).filter((l) => l.kind === 'sys' && !/^Calling /.test(l.text));
      check(lines.length === 1 && lines[0].text === text && lines[0].tone === 'warn', `${st.call}: ${fmtLines(lines)}`);
    }));
  });

  await scenario('wrong-via', 'WRONG to a Via call: idle, the wording, Recent untouched, Via off until the modem reconnects', async () => {
    const f = fakes[FW.call];
    check(FW.state.modem.caps.nativeVia === true, 'K9LIE says 0.3.2-ortoo.1: nativeVia on');
    const recent0 = JSON.stringify(FW.settings.recentPaths || []);
    let s0 = Date.now();
    let r = await api(FW, 'POST', '/api/connect', { callsign: 'N3LO-5', via1: 'N3LO-7' });
    await waitFor(() => idle(FW) && logsSince(FW, s0, /rejected/).length, 3000, 'idle after WRONG');
    const want1 = 'VardeFM rejected the call to N3LO-5 via N3LO-7. Check the Via call signs (Via needs VardeFM 0.3.2+). Connect via other stations is off until the modem reconnects.';
    const lines = logsSince(FW, s0).filter((l) => l.kind === 'sys' && !/^Calling /.test(l.text));
    check(r.status === 200 && lines.length === 1 && lines[0].text === want1 && lines[0].tone === 'fail', `one line: ${fmtLines(lines)}`);
    check(FW.state.session === 'idle' && FW.state.peer === null && FW.state.modem.caps.nativeVia === false, `idle, nativeVia ${FW.state.modem.caps.nativeVia}`);
    check(JSON.stringify(FW.settings.recentPaths || []) === recent0, 'Recent unchanged');
    await sleep(1000);
    check(!logsSince(FW, s0, /Modem rejected the command/).length && f.count(/^ABORT$/, s0) === 0, 'no ABORT, nothing else rejected');
    // Again: refused here, no CONNECT sent.
    s0 = Date.now();
    r = await api(FW, 'POST', '/api/connect', { callsign: 'N3LO-5', via1: 'N3LO-7' });
    check(r.status === 409 && /needs VardeFM 0\.3\.2\+/.test(r.json.error) && f.count(/^CONNECT/, s0) === 0, `second Via call: ${r.status} "${r.json && r.json.error}", no CONNECT`);
    // Direct still goes out.
    s0 = Date.now();
    r = await api(FW, 'POST', '/api/connect', { callsign: 'N3LO-5' });
    await waitFor(() => f.count(/^CONNECT K9LIE N3LO-5$/, s0) === 1, 3000, 'direct CONNECT');
    check(r.status === 200, 'direct call still sent');
    await api(FW, 'POST', '/api/abort', {});
    await waitFor(() => idle(FW), 3000, 'idle');
    // The modem reconnects: VERSION again, nativeVia on again.
    const v0 = f.versions;
    f.kick();
    await waitFor(() => f.versions > v0 && online(FW), 15000, 'K9LIE back online');
    check(FW.state.modem.caps.nativeVia === true, `after the reconnect: nativeVia ${FW.state.modem.caps.nativeVia}`);
  });

  await scenario('no-answer-via', 'via a station whose modem isn\'t a digipeater: DISCONNECTED, the wording, no Recent', async () => {
    const s0 = Date.now();
    const recent0 = JSON.stringify(N3LO.settings.recentPaths || []);
    await api(N3LO, 'POST', '/api/connect', { callsign: 'N3LO-5', via1: 'W6NOD' });
    await waitFor(() => idle(N3LO) && logsSince(N3LO, s0, /^No answer/).length, 15000, 'no answer');
    const lines = logsSince(N3LO, s0).filter((l) => l.kind === 'sys' && !/^Calling /.test(l.text));
    const want1 = 'No answer from N3LO-5 via W6NOD (N3LO-5 or W6NOD not reachable, or its modem isn\'t running --digi)';
    check(lines.length === 1 && lines[0].text === want1 && lines[0].tone === 'warn', `one line: ${fmtLines(lines)}`);
    check(JSON.stringify(N3LO.settings.recentPaths || []) === recent0, 'Recent unchanged');
    check(airCalls.some((c) => c.at >= s0 && c.from === 'N3LO' && c.via.join() === 'W6NOD'), 'the call went out via W6NOD');
  });

  await scenario('older', 'VardeFM 0.3.1 / "mock-net": Via refused (no CONNECT on the air), fields disabled with "Needs VardeFM 0.3.2+"; enabled on 0.3.2', async () => {
    for (const [st, ver] of [[OLD, '0.3.1'], [MOK, null]]) {
      check(st.state.modem.caps.nativeVia === false && st.state.modem.version === ver, `${st.call}: "${st.state.modem.label}", nativeVia ${st.state.modem.caps.nativeVia}`);
      const s0 = Date.now();
      const r = await api(st, 'POST', '/api/connect', { callsign: 'N3LO-5', via1: 'N3LO-7' });
      const which = ver ? `VardeFM ${ver}` : 'VardeFM';
      const want1 = `Not calling N3LO-5 via N3LO-7: ${which} can't connect via other stations (needs VardeFM 0.3.2+). To relay a file, use Send File → Via; for chat, connect directly.`;
      check(r.status === 409 && r.json.error === want1, `${st.call}: ${r.status} "${r.json && r.json.error}"`);
      await sleep(500);
      check(!airCalls.some((c) => c.at >= s0 && c.from === st.call) && idle(st), `${st.call}: nothing on the air, still idle`);
      await openPage(st);
      const v = await connectVias();
      const hint = `Needs VardeFM 0.3.2+${ver ? ` (this is ${ver})` : ''}. To relay a file, use Send File → Via`;
      check(v.every((x) => x.disabled && x.title === hint && x.value === ''), `${st.call} page: Via 1 / 2 ${JSON.stringify(v)}`);
    }
    await openPage(N3LO);
    const v = await connectVias();
    check(v.every((x) => !x.disabled && x.title === ''), `N3LO page (0.3.2-ortoo.1): Via 1 / 2 enabled ${JSON.stringify(v)}`);
  });

  // N3LO calls N3LO-5 through `vias`; resolves once both ends are connected.
  const routedCall = async (vias) => {
    const r = await api(N3LO, 'POST', '/api/connect', { callsign: 'N3LO-5', via1: vias[0], via2: vias[1] || '' });
    if (r.status !== 200) throw new Error(`connect via ${vias}: ${r.status} ${r.json && r.json.error}`);
    await waitFor(() => N3LO.state.session === 'connected' && N5.state.session === 'connected', 10000, 'both connected');
  };
  const hangUp = async () => {
    await api(N3LO, 'POST', '/api/disconnect', {});
    await waitFor(() => idle(N3LO) && idle(N5), 15000, 'link down');
    await sleep(1000);
  };
  // "… RX (…) min a / avg b / max c dB; TX (…) min d / avg e / max f dB": the maxima,
  // which must be the last hop's S/N (a reading is that, or 3 dB lower on an idle poll).
  const maxima = (t) => [...t.matchAll(/max (-?[\d.]+) dB/g)].map((m) => Number(m[1]));
  const lastHop = (t, rx, tx) => { const [a, b] = maxima(t); return a <= rx && a >= rx - 3 && b <= tx && b >= tx - 3; };
  const recentLabels = () => evalIn("[...document.querySelectorAll('#recent-path option')].map((o) => o.textContent)");
  const pickRecent = (label) => evalIn(`(() => { const s = document.getElementById('recent-path'); const o = [...s.options].find((x) => x.textContent === ${JSON.stringify(label)}); s.value = o.value; s.dispatchEvent(new Event('change'));
    return ['target', 'via1', 'via2'].map((id) => document.getElementById(id).value); })()`);

  await scenario('heard-recent', 'VardeFM 0.3.2: Heard fills the target only, Recent fills Vias only from VardeFM connects, Connect Via vs Send File Via wording', async () => {
    for (const vias of [['N3LO-7'], ['N3LO-7', 'W6DIG']]) { await routedCall(vias); await hangUp(); }
    await openPage(N3LO);
    await evalIn("document.querySelectorAll('dialog').forEach((d) => { if (d.open) d.close(); }); document.getElementById('m-connect').click()");
    const labels = await recentLabels();
    check(JSON.stringify(labels) === JSON.stringify(['', 'N3LO-5 via N3LO-7, W6DIG (digipeated)', 'N3LO-5 via N3LO-7 (digipeated)', 'K1VAR (target only)']), `Connect → Recent: ${JSON.stringify(labels)}`);
    let got = await pickRecent('N3LO-5 via N3LO-7, W6DIG (digipeated)');
    check(JSON.stringify(got) === '["N3LO-5","N3LO-7","W6DIG"]', `a VardeFM connect fills target and Vias: ${JSON.stringify(got)}`);
    got = await pickRecent('K1VAR (target only)');
    check(JSON.stringify(got) === '["K1VAR","",""]', `a VARA FM-era path fills the target only: ${JSON.stringify(got)}`);
    const note = await evalIn("(() => { const n = document.getElementById('connect-via-note'); return { hidden: n.hidden, text: n.textContent }; })()");
    check(!note.hidden && /vardefm modem --digi/.test(note.text) && /no Ortoo needed/.test(note.text) && /Send File → Via/.test(note.text), `Connect Via note: ${JSON.stringify(note)}`);
    await evalIn("document.getElementById('dlg-connect').close(); document.getElementById('m-sendfile').click()");
    const sf = await evalIn("(() => { const n = document.getElementById('sf-via-note'); return { shown: !document.getElementById('sf-route').hidden, text: n.textContent }; })()");
    check(sf.shown && /Ortoo stations with relaying on/.test(sf.text) && /stored and forwarded/.test(sf.text) && /nothing special is needed on their modem/.test(sf.text), `Send File Via note: ${JSON.stringify(sf)}`);
    await evalIn("document.getElementById('dlg-sendfile').close()");
    // A station heard through an Ortoo relay ("Relay broadcasts"): Heard's row fills the target only.
    await evalIn("document.getElementById('m-heard').click()");
    await sleep(1000); // the dialog's own reload of the list first
    await evalIn(`(() => { const now = new Date().toISOString();
      heard = [{ callsign: 'W6FAR', firstHeard: now, lastHeard: now, count: 1, lastInfo: 'CQ', path: ['W6REL'], snr: null, theyHearMe: null }]; renderHeard(); })()`);
    const hint = await evalIn("document.getElementById('heard-hint').textContent");
    check(/target only: paths heard here are Ortoo relays, not digipeaters/.test(hint), `Heard hint: "${hint}"`);
    await evalIn("document.querySelector('#heard-body tr .when').click()");
    got = await evalIn("[document.getElementById('dlg-connect').open, ...['target', 'via1', 'via2'].map((id) => document.getElementById(id).value)]");
    check(JSON.stringify(got) === '[true,"W6FAR","",""]', `Heard row W6FAR (path W6REL): Connect ${JSON.stringify(got)}`);
    await evalIn("document.querySelectorAll('dialog').forEach((d) => { if (d.open) d.close(); })");
  });

  await scenario('snr-labels', 'routed S/N is the last hop\'s: status bar, tooltips, summary lines, Heard credit to the digipeater; the called side learns the path (\\x01VIA)', async () => {
    mock.setSnr('N3LO', 'N3LO-7', 12);
    mock.setSnr('N3LO-7', 'N3LO-5', 9);
    mock.setSnr('N3LO', 'N3LO-5', 20); // they don't hear each other; a wrong pairing would show 20
    const h0 = await heardOf(N5, 'N3LO');
    const p0 = await heardOf(N3LO, 'N3LO-5');
    const s0 = Date.now();
    await openPage(N3LO);
    await routedCall(['N3LO-7']);
    await waitFor(() => JSON.stringify(N5.state.route) === '["N3LO-7"]', 5000, 'N3LO-5 to learn the path');
    check(logsSince(N5, s0).some((l) => l.text === 'N3LO is connected via N3LO-7 (S/N shown is the last hop)'), `N3LO-5: ${fmtLines(logsSince(N5, s0).filter((l) => l.kind === 'sys'))}`);
    for (let i = 0; i < 3; i++) {
      await api(N3LO, 'POST', '/api/send', { text: `ping ${i}` });
      await api(N5, 'POST', '/api/send', { text: `pong ${i}` });
      await sleep(700);
    }
    await waitFor(() => N3LO.state.snr && N3LO.state.snr.tx !== null && N3LO.state.snr.rx !== null && N5.state.snr && N5.state.snr.tx !== null, 20000, 'S/N both ways');
    const bar = await evalIn("['snr-rx', 'snr-tx'].map((id) => ({ text: document.getElementById(id).textContent, title: document.getElementById(id).title }))");
    // Values: the last hop's (a reading, or 3 dB lower on an idle poll), never the 20 dB direct pairing.
    const dbOf = (t) => Number((/(-?[\d.]+) dB/.exec(t) || [])[1]);
    const near = (t, v) => dbOf(t) <= v && dbOf(t) >= v - 3;
    check(/^RX [\d.]+ dB \(N3LO-7\)$/.test(bar[0].text) && near(bar[0].text, 12) && /N3LO-7 \(digipeater\) repeating N3LO-5/.test(bar[0].title), `N3LO status bar RX: ${JSON.stringify(bar[0])}`);
    check(/^TX [\d.]+ dB \(last hop\)$/.test(bar[1].text) && near(bar[1].text, 9) && /How well N3LO-5 hears N3LO-7's repeat of you \(last hop\)/.test(bar[1].title), `N3LO status bar TX: ${JSON.stringify(bar[1])}`);
    const d1 = await heardOf(N3LO, 'N3LO-7');
    check(d1 && d1.snr && d1.snr.kind === 'session' && d1.snr.repeatedFrom === 'N3LO-5' && d1.snr.db <= 12 && d1.snr.db >= 9, `N3LO Heard: N3LO-7 ${JSON.stringify(d1 && d1.snr)}`);
    const p = await heardOf(N3LO, 'N3LO-5');
    check(JSON.stringify(p) === JSON.stringify(p0) || (p && (!p0 || p.count === p0.count) && !p.theyHearMe), `N3LO Heard: N3LO-5 not credited (${JSON.stringify(p)})`);
    const d5 = await heardOf(N5, 'N3LO-7');
    check(d5 && d5.snr && d5.snr.repeatedFrom === 'N3LO' && d5.snr.db <= 9 && d5.snr.db >= 6, `N3LO-5 Heard: N3LO-7 ${JSON.stringify(d5 && d5.snr)}`);
    const h = await heardOf(N5, 'N3LO');
    check(JSON.stringify(h && { c: h.count, p: h.path }) === JSON.stringify(h0 && { c: h0.count, p: h0.path }) && (!h || !h.theyHearMe || JSON.stringify(h.theyHearMe) === JSON.stringify(h0.theyHearMe)),
      `N3LO-5 Heard: N3LO's CONNECTED credit taken back (${h ? `count ${h.count}` : 'not listed'}, before ${h0 ? `count ${h0.count}` : 'not listed'})`);
    const l0 = Date.now();
    await hangUp();
    const a = logsSince(N3LO, l0, /^S\/N with /);
    const b = logsSince(N5, l0, /^S\/N with /);
    check(a.length === 1 && /^S\/N with N3LO-5 via N3LO-7 \(last hop\): RX \(I heard N3LO-7\) min .* dB; TX \(N3LO-5 heard N3LO-7\) min .* dB$/.test(a[0].text) && lastHop(a[0].text, 12, 9), `N3LO: ${fmtLines(a)}`);
    check(b.length === 1 && /^S\/N with N3LO via N3LO-7 \(last hop\): RX \(I heard N3LO-7\) min .* dB; TX \(N3LO heard N3LO-7\) min .* dB$/.test(b[0].text) && lastHop(b[0].text, 9, 12), `N3LO-5: ${fmtLines(b)}`);
    // Two digipeaters: RX names the one next to us, TX the peer's neighbour.
    mock.setSnr('N3LO-7', 'W6DIG', 6);
    mock.setSnr('W6DIG', 'N3LO-5', 7);
    const m0 = Date.now();
    await routedCall(['N3LO-7', 'W6DIG']);
    await waitFor(() => JSON.stringify(N5.state.route) === '["W6DIG","N3LO-7"]', 5000, 'N3LO-5 to learn the path');
    await api(N3LO, 'POST', '/api/send', { text: 'two hops' });
    await waitFor(() => N3LO.state.snr && N3LO.state.snr.tx !== null && N5.state.snr && N5.state.snr.tx !== null, 20000, 'S/N both ways');
    const bar2 = await evalIn("['snr-rx', 'snr-tx'].map((id) => document.getElementById(id).textContent)");
    check(/^RX [\d.]+ dB \(N3LO-7\)$/.test(bar2[0]) && /^TX [\d.]+ dB \(last hop\)$/.test(bar2[1]), `N3LO status bar, two digis: ${JSON.stringify(bar2)}`);
    await hangUp();
    const a2 = logsSince(N3LO, m0, /^S\/N with /);
    const b2 = logsSince(N5, m0, /^S\/N with /);
    check(a2.length === 1 && /^S\/N with N3LO-5 via N3LO-7, W6DIG \(last hop\): RX \(I heard N3LO-7\) .*; TX \(N3LO-5 heard W6DIG\) .* dB$/.test(a2[0].text) && lastHop(a2[0].text, 12, 7), `N3LO: ${fmtLines(a2)}`);
    check(b2.length === 1 && /^S\/N with N3LO via W6DIG, N3LO-7 \(last hop\): RX \(I heard W6DIG\) .*; TX \(N3LO heard N3LO-7\) .* dB$/.test(b2[0].text) && lastHop(b2[0].text, 7, 12), `N3LO-5: ${fmtLines(b2)}`);
  });

  await scenario('own-call', 'N3LO-5 calling N3LO-5 (any case, with or without Via) and Send File To N3LO-5: refused at once, in the page and the API, nothing on the air', async () => {
    const own = "That's your own call sign (N3LO-5).";
    const s0 = Date.now();
    for (const body of [{ callsign: 'N3LO-5' }, { callsign: 'n3lo-5', via1: 'N3LO-7' }, { callsign: 'N3LO-5', via1: 'N3LO-7', via2: 'W6DIG' }]) {
      const r = await api(N5, 'POST', '/api/connect', body);
      check(r.status === 400 && r.json.error === own, `API Connect ${JSON.stringify(body)} -> ${r.status} "${r.json && r.json.error}"`);
    }
    const r = await api(N5, 'POST', '/api/sendfile', Buffer.from('x'), { 'Content-Type': 'application/octet-stream', 'X-Filename': 'own.txt', 'X-To': 'n3lo-5' });
    check(r.status === 400 && r.json.error === own, `API Send File To "n3lo-5" -> ${r.status} "${r.json && r.json.error}"`);
    await openPage(N5);
    const ui = await evalIn(`(async () => { document.querySelectorAll('dialog').forEach((d) => { if (d.open) d.close(); }); openConnect();
      document.getElementById('target').value = 'n3lo-5'; document.getElementById('via1').value = 'N3LO-7';
      document.getElementById('form-connect').requestSubmit(); await new Promise((r) => setTimeout(r, 300));
      const e = document.getElementById('connect-error'); const c = { open: document.getElementById('dlg-connect').open, error: e.hidden ? '' : e.textContent };
      document.getElementById('dlg-connect').close();
      openSendFile(); const dt = new DataTransfer(); dt.items.add(new File(['x'], 'own.txt')); const fi = document.getElementById('sf-file'); fi.files = dt.files; fi.dispatchEvent(new Event('change'));
      document.getElementById('sf-to').value = 'N3LO-5'; document.getElementById('form-sendfile').requestSubmit(); await new Promise((r) => setTimeout(r, 300));
      const f = document.getElementById('sf-error'); const s = { open: document.getElementById('dlg-sendfile').open, error: f.hidden ? '' : f.textContent };
      document.getElementById('dlg-sendfile').close(); return { c, s }; })()`);
    check(ui.c.open && ui.c.error === own, `page Connect to "n3lo-5" via N3LO-7: ${JSON.stringify(ui.c)}`);
    check(ui.s.open && ui.s.error === own, `page Send File To N3LO-5: ${JSON.stringify(ui.s)}`);
    await sleep(500);
    check(!airCalls.some((c) => c.at >= s0 && c.from === 'N3LO-5') && idle(N5), 'nothing on the air from N3LO-5, still idle');
    check(![...N5.rows.values()].some((e) => e.name === 'own.txt'), 'nothing queued or listed in Deliveries');
  });

  await scenario('relay-032', 'Send File via an Ortoo relay, every station on 0.3.2: delivered with its receipt, no CONNECT … VIA', async () => {
    const s0 = Date.now();
    const name = 'via-test-relay.txt';
    const r = await api(N3LO, 'POST', '/api/sendfile', Buffer.from('relayed on 0.3.2\n'), {
      'Content-Type': 'application/octet-stream', 'X-Filename': encodeURIComponent(name), 'X-To': 'N3LO-5', 'X-Via1': 'W6REL', 'X-Via2': '',
    });
    check(r.status === 200, `POST /api/sendfile To N3LO-5 Via W6REL -> ${r.status} ${r.json && r.json.error ? r.json.error : ''}`);
    const row = () => [...N3LO.rows.values()].find((e) => e.name === name && e.dir === 'tx');
    await waitFor(() => row() && ['rdelivered', 'undeliverable'].includes(row().status), 90000, 'the receipt');
    check(row().status === 'rdelivered', `N3LO's row: ${row().status} "${row().text || ''}"`);
    check(fs.existsSync(path.join(N5.files, name)), 'N3LO-5 saved the file');
    const calls = airCalls.filter((c) => c.at >= s0);
    check(calls.length > 0 && calls.every((c) => c.via.length === 0), `hops called directly: ${calls.map((c) => `${c.from}->${c.to}${c.via.length ? ` via ${c.via}` : ''}`).join(', ')}`);
  });

  await scenario('vara-same', 'VARA FM: the same command / data bytes, log lines and API answers as before Via on VardeFM', async () => {
    baseline = baselineServer();
    out(`   baseline server.js from ${baseline.sha}`);
    const f = fakeModem(VNEW.port, { version: 'VARA FM v4.4.0', vara: true });
    const runOnce = async (st, serverJs) => {
      f.reset();
      startOrtoo(st, serverJs);
      await waitFor(() => online(st), 20000, `${st.name} online`);
      await sleep(1500);
      const answers = [];
      const step = async (p, body) => { const r = await api(st, 'POST', p, body); answers.push(`${p} ${r.status} ${JSON.stringify(r.json)}`); };
      const connected = async (line) => { await waitFor(() => f.calling, 3000, 'CONNECT'); f.calling = false; f.linked = true; f.say(line); await waitFor(() => st.state.session === 'connected', 3000, 'connected'); };
      // direct
      await step('/api/connect', { callsign: 'K1ABC' });
      await connected('CONNECTED V0ARA K1ABC NARROW');
      await step('/api/send', { text: 'hello direct' });
      await sleep(500);
      await step('/api/disconnect', {});
      await waitFor(() => idle(st), 3000, 'idle');
      // via two digipeaters
      await step('/api/connect', { callsign: 'K1ABC', via1: 'w6xyz', via2: 'W6UVW' });
      await connected('CONNECTED V0ARA K1ABC via W6XYZ W6UVW NARROW');
      await step('/api/send', { text: 'hello via' });
      await sleep(500);
      await step('/api/disconnect', {});
      await waitFor(() => idle(st), 3000, 'idle');
      // WRONG to a Via call
      await step('/api/connect', { callsign: 'K1ABC', via1: 'W6XYZ' });
      await waitFor(() => f.calling, 3000, 'CONNECT');
      f.calling = false;
      f.say('WRONG');
      await waitFor(() => idle(st), 3000, 'idle after WRONG');
      // Via call stopped by the operator (no ABORT of our own before that)
      await step('/api/connect', { callsign: 'K1ABC', via1: 'W6XYZ' });
      await sleep(3000);
      await step('/api/abort', {});
      await waitFor(() => idle(st), 3000, 'idle after Stop');
      await sleep(1000);
      const rec = {
        cmd: f.lines.map((x) => x.l),
        data: Buffer.concat(f.data).toString('hex'),
        log: st.logs.filter((l) => l.kind !== 'sys' || !/KISS/.test(l.text)).map((l) => `${l.kind}${l.tone ? `/${l.tone}` : ''}: ${l.text}`),
        answers,
        // Recent entries now carry the modem they were made on (compared apart).
        recent: JSON.stringify((st.settings.recentPaths || []).map(({ target, vias }) => ({ target, vias }))),
        recentModems: (st.settings.recentPaths || []).map((p) => p.modem || null),
      };
      await stopOrtoo(st);
      f.kick();
      return rec;
    };
    try {
      const a = await runOnce(VOLD, baseline.file);
      const b = await runOnce(VNEW, SERVER_JS);
      for (const k of ['cmd', 'data', 'log', 'answers', 'recent']) {
        const same = JSON.stringify(a[k]) === JSON.stringify(b[k]);
        check(same, `${k}: ${same ? `identical (${Array.isArray(a[k]) ? `${a[k].length} entries` : `${a[k].length} chars`})` : `differ\n      before: ${JSON.stringify(a[k])}\n      now:    ${JSON.stringify(b[k])}`}`);
      }
      // Own call on VARA FM: refused the same way, nothing sent (not part of the comparison above).
      f.reset();
      startOrtoo(VNEW, SERVER_JS);
      await waitFor(() => online(VNEW), 20000, 'V0ARA online');
      await sleep(500);
      const own = await api(VNEW, 'POST', '/api/connect', { callsign: 'v0ara', via1: 'W6XYZ' });
      await sleep(500);
      check(own.status === 400 && own.json.error === "That's your own call sign (V0ARA)." && f.count(/^CONNECT/) === 0,
        `VARA FM, Connect to "v0ara": ${own.status} "${own.json && own.json.error}", ${f.count(/^CONNECT/)} CONNECT sent`);
      await stopOrtoo(VNEW);
      check(b.recentModems.length === 2 && b.recentModems.every((m) => m === 'VARA FM'), `Recent entries tagged ${JSON.stringify(b.recentModems)}`);
      check(b.cmd.includes('CONNECT V0ARA K1ABC VIA W6XYZ W6UVW') && b.cmd.filter((l) => l === 'ABORT').length === 1,
        'the Via CONNECT went out, and the only ABORT is the operator\'s Stop');
    } finally { f.stop(); }
  });
}

async function main() {
  let fatal = null;
  try { await run(); } catch (err) { fatal = err; }
  finished = true;
  await Promise.all([N3LO, N5, OLD, REL, MOK, FV0, FV1, FV2, FW, FC, VNEW, VOLD].map(stopOrtoo));
  if (ws) ws.close();
  if (edge) edge.kill();
  mock.stop();
  for (const f of Object.values(fakes)) f.stop();
  fs.writeFileSync(path.join(workdir, 'mock-net.log'), `${mockLog.join('\n')}\n`);
  console.log('');
  for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name.padEnd(14)} ${r.title}  (${r.secs} s)`);
  if (fatal) console.log(`ERROR ${fatal.stack}`);
  const passed = results.filter((r) => r.ok).length;
  console.log(`\n${passed} passed, ${results.length - passed} failed (of ${results.length})${!fatal && passed === results.length ? ' - ALL PASS' : ''}`);
  console.log(`logs: ${workdir}`);
  process.exit(!fatal && passed === results.length ? 0 : 1);
}
main();
