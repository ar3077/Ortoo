// calls-test.js — outgoing calls that don't connect, and the store-and-forward
// queue around them (and our own call sign, refused): no-answer / channel-busy messages, the 24 s call timeout (direct; 47 / 71 s via 1 / 2 digis, see via-test.js),
// Stop while calling, busy attempts not counted, the 6 h cap, "next try at
// HH:MM (in N min)", Deliveries → Cancel / Retry now (a Retry-now call with
// no answer is not counted and keeps the schedule), and the Deliveries header
// (Cancelled is not counted under ✗), what the 6 h cap says an item went through
// ("never called", "1 call, none counted"), and a row made at startup for a queued
// item keeps the item's own time (row-time); a queued call the modem holds
// after our ABORT of a live link, then unanswered, counts (abort-hold-noanswer;
// a new link inside the hold ends it: abort-hold-newlink). busy-not-counted also checks the
// one debug line per failed queue call: "attempt N counted" / "not counted: BUSY at
// HH:MM:SS" / "not counted: Retry now".
//
//   node tools/calls-test.js [workdir] [--only name,name]
//
// Scratch ports only: mock-net 8800-8842 (+1 data, +2 KISS), a fake modem
// 8850/8851 (VardeFM that never answers), dead KISS port 8859, Ortoo HTTP
// 3151-3154 and 3156. Your settings.json is
// never touched and no server is pointed at KISS port 8100.
//
// mock-net: N3LO hears W6ABC and W6DEF; W6DEF hears W6GHI; N0CAP hears W6DEF.
// W6DEF and W6GHI are raw modem clients: their link is the "busy channel"
// (BUSY ON at N3LO and N0CAP), and W6DEF never listens, so a call to it gets
// no answer. N3LO, W6ABC and the fake-modem stations run at real time
// (callTimeoutMs(0) 24 s, retries 2, 5 … min); N0CAP at 1/2000 (6 h = 10.8 s).

'use strict';

const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');
const { startMockNet } = require('./mock-net');

const SERVER_JS = path.join(__dirname, '..', 'server.js');
const DEAD_KISS = 8859;
const A = { call: 'N3LO', port: 8800, http: 3151 };
const W = { call: 'W6ABC', port: 8810, http: 3152 };
const CAP = { call: 'N0CAP', port: 8840, http: 3153, scale: 1 / 2000 };
const SIL = { call: 'N0SIL', port: 8850, http: 3154, kissPort: DEAD_KISS };
const ORTOOS = [A, W, CAP, SIL];

const args = process.argv.slice(2);
const onlyArg = args.indexOf('--only');
const only = onlyArg !== -1 ? args[onlyArg + 1].split(',') : null;
const workdir = args.find((a, i) => !a.startsWith('--') && args[i - 1] !== '--only')
  || fs.mkdtempSync(path.join(os.tmpdir(), 'ortoo-calls-test-'));

const t0 = Date.now();
const out = (...p) => console.log(`[${String(((Date.now() - t0) / 1000).toFixed(1)).padStart(6)} s]`, ...p);
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });

// ------------------------------------------------------------- mock-net --

const mockLog = [];
const mock = startMockNet({
  control: 0,
  rate: 4000,
  airScale: 0.25,
  stations: { N3LO: A.port, W6ABC: W.port, W6DEF: 8820, W6GHI: 8830, N0CAP: CAP.port },
  hear: [['N3LO', 'W6ABC'], ['N3LO', 'W6DEF'], ['W6DEF', 'W6GHI'], ['N0CAP', 'W6DEF']],
}, { quiet: true });
mock.events.on('log', (l) => mockLog.push(l));
const airCalls = [];
mock.events.on('call', (c) => airCalls.push({ ...c, at: Date.now() }));

// A modem that never answers a call (CONNECT: OK, then nothing). ABORT while
// calling: OK + DISCONNECTED, as VardeFM and mock-net do.
function fakeModem(port, version) {
  const f = { lines: [], sock: null, calling: false, servers: [] };
  const srv = (p, onConn) => { const s = net.createServer(onConn).listen(p, '127.0.0.1'); f.servers.push(s); };
  const say = (l) => { if (f.sock) f.sock.write(`${l}\r`); };
  srv(port, (sock) => {
    f.sock = sock;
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
        say('OK');
        if (w === 'VERSION') say(`VERSION ${version}`);
        if (w === 'CONNECT') f.calling = true;
        if ((w === 'ABORT' || w === 'DISCONNECT') && f.calling) { f.calling = false; say('DISCONNECTED'); }
      }
    });
  });
  srv(port + 1, (sock) => { sock.on('error', () => {}); sock.resume(); });
  f.busy = (on) => say(on ? 'BUSY ON' : 'BUSY OFF');
  f.say = say;
  f.count = (re, since = 0) => f.lines.filter((x) => x.at >= since && re.test(x.l)).length;
  f.stop = () => f.servers.forEach((s) => s.close());
  return f;
}
const fakeSil = fakeModem(SIL.port, 'VardeFM fake-silent');

// Raw modem client (stands in for a station without Ortoo).
function cmdClient(port) {
  return new Promise((resolve, reject) => {
    const sock = net.createConnection({ host: '127.0.0.1', port });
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

// ----------------------------------------------------------------- Ortoo --

let finished = false;
function startOrtoo(st) {
  st.dir = path.join(workdir, st.call);
  st.files = path.join(st.dir, 'files');
  fs.mkdirSync(st.files, { recursive: true });
  st.settingsPath = path.join(st.dir, 'settings.json');
  if (!fs.existsSync(st.settingsPath)) {
    fs.writeFileSync(st.settingsPath, JSON.stringify({
      callsign: st.call, varaHost: '127.0.0.1', varaCmdPort: st.port, varaDataPort: st.port + 1,
      httpPort: st.http, listen: true, modem: 'auto', saveLog: false, autoDisconnectAfterFile: false,
      downloadDir: st.files, relayFiles: true,
      kissHost: '127.0.0.1', kissPort: st.kissPort || st.port + 2, // never 8100
    }, null, 2));
  }
  st.logs = st.logs || [];
  st.rows = st.rows || new Map();
  st.state = null;
  const o = fs.openSync(path.join(st.dir, 'server.out'), 'a');
  st.proc = spawn(process.execPath, [SERVER_JS], {
    env: { ...process.env, ORTOO_SETTINGS: st.settingsPath, PORT: String(st.http), ORTOO_TIME_SCALE: String(st.scale || 1) },
    stdio: ['ignore', o, o],
    windowsHide: true,
  });
  watch(st);
}
function stopOrtoo(st) {
  return new Promise((resolve) => {
    if (!st.proc || st.proc.exitCode !== null) { resolve(); return; }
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
        if (ev[1] === 'init') { st.state = d.state; for (const e of d.deliveries) st.rows.set(e.id, e); }
        if (ev[1] === 'state') st.state = d;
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
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out after ${Math.round(ms / 1000)} s waiting for ${what}`);
    await sleep(100);
  }
}
let fileSeq = 0;
async function sendFile(st, tag, to) {
  const name = `${String(++fileSeq).padStart(2, '0')}-${tag}.json`;
  const r = await api(st, 'POST', '/api/sendfile', Buffer.from(JSON.stringify({ test: tag, at: Date.now() })), {
    'Content-Type': 'application/octet-stream', 'X-Filename': encodeURIComponent(name), 'X-To': to,
  });
  if (r.status !== 200) throw new Error(`sendfile on ${st.call}: ${r.status} ${r.json && r.json.error}`);
  return name;
}
const rowOf = (st, name) => [...st.rows.values()].find((e) => e.name === name && e.dir === 'tx') || null;
const queueItem = async (st, name) => ((await api(st, 'GET', '/api/relay')).json.items || []).find((i) => i.name === name) || null;
const logsSince = (st, since, re = /./) => st.logs.filter((l) => l.at >= since && re.test(l.text));
const idle = (st) => st.state && st.state.session === 'idle';
const online = (st) => !!st.state && st.state.vara === 'online' && !!st.state.modem;
const fmtLines = (ls) => ls.map((l) => `"${l.text}"`).join(' | ');
// The station's debug log from `since` on: [{ at, text }].
function debugSince(st, since) {
  let txt = '';
  try { txt = fs.readFileSync(path.join(st.dir, 'ortoo-debug.log'), 'utf8'); } catch { return []; }
  return txt.split(/\r?\n/).map((l) => /^\[([^\]]+)\] (.*)$/.exec(l)).filter(Boolean)
    .map((m) => ({ at: Date.parse(m[1]), text: m[2] })).filter((l) => l.at >= since);
}
// The relay's one debug line per failed call: "relay: call to X failed: <reason>; attempt N counted"
// or "...; not counted: BUSY at HH:MM:SS" (UTC) / "...; not counted: Retry now".
const failedCallLines = (st, since, to) => debugSince(st, since).filter((l) => l.text.startsWith(`relay: call to ${to} failed: `));
const fmtDebug = (ls) => ls.map((l) => `"${l.text}"`).join(' | ') || '(none)';
const utcHms = (ms) => new Date(ms).toISOString().slice(11, 19);
const hmsDiff = (a, b) => { const s = (x) => x.split(':').reduce((t, v) => t * 60 + Number(v), 0); const d = Math.abs(s(a) - s(b)); return Math.min(d, 86400 - d); }; // wraps at midnight UTC
const NEXT_TRY_RE = /next try at \d\d:\d\d \(in (\d+) min\)/;

// ------------------------------------------------------------- scenarios --

const results = [];
let checks;
const check = (ok, what) => { checks.push({ ok: !!ok, what }); out(`   ${ok ? 'ok  ' : 'FAIL'} ${what}`); };
async function scenario(name, title, fn) {
  if (only && !only.includes(name)) return;
  out(`--- ${name}: ${title}`);
  checks = [];
  const s0 = Date.now();
  try { await fn(); } catch (err) { check(false, `error: ${err.message}`); }
  results.push({ name, title, ok: checks.length > 0 && checks.every((c) => c.ok), secs: Math.round((Date.now() - s0) / 1000) });
}

let def; let ghi; // raw W6DEF / W6GHI
async function busyLink(up) {
  if (up) {
    ghi.send('LISTEN ON');
    const n = def.lines.length;
    def.send('CONNECT W6DEF W6GHI');
    await waitFor(() => def.lines.slice(n).some((l) => /^CONNECTED/.test(l)), 5000, 'W6DEF-W6GHI link');
    await waitFor(() => A.state.busy && CAP.state.busy, 5000, 'BUSY ON at N3LO and N0CAP');
  } else {
    ghi.send('LISTEN OFF');
    const n = def.lines.length;
    def.send('DISCONNECT');
    await waitFor(() => def.lines.slice(n).includes('DISCONNECTED'), 15000, 'W6DEF-W6GHI link down');
    await waitFor(() => !A.state.busy && !CAP.state.busy, 5000, 'BUSY OFF');
  }
}
let lastBusyOff = 0; // N3LO: last BUSY seen (busy-not-counted looks 35 s back)
// makeDue: queue item name whose next try is moved to now in relay-queue.json
// while the server is stopped (its scheduled time "arrives" without the wait).
async function restart(st, makeDue) {
  await stopOrtoo(st);
  if (makeDue) {
    const f = path.join(st.dir, 'relay-queue.json');
    const q = JSON.parse(fs.readFileSync(f, 'utf8'));
    for (const i of q.items) if (i.name === makeDue) i.nextAt = Date.now();
    fs.writeFileSync(f, JSON.stringify(q, null, 1));
  }
  st.rows = new Map();
  st.state = null;
  startOrtoo(st);
  await waitFor(() => st.state && st.state.vara === 'online' && st.state.modem, 20000, `${st.call} back online`);
}

// The Deliveries header (public/app.js renderDeliverySummary), run on its own.
function deliverySummary(rows) {
  const src = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8').replace(/\r\n/g, '\n');
  const m = /\nfunction renderDeliverySummary\(\) \{[\s\S]*?\n\}\n/.exec(src);
  const els = { 'dl-summary': {}, 'dl-empty': {}, 'dl-count': {}, 'dl-head': {}, 'dl-older': {} }; // (p018 look) the count and the header's title
  const deliveries = new Map(rows.map((r, i) => [String(i), r]));
  // (p018 round 3) the rows shown (today's list: no search on) and the search's state
  new Function('$', 'deliveries', 'dlRows', 'dlOlder', 'dlFilter', 'dlSearching', `${m[0]}\nrenderDeliverySummary();`)((id) => els[id], deliveries, () => deliveries, 0, { q: '', station: '', dir: 'both', days: 'today' }, () => false);
  return els['dl-summary'].textContent;
}

async function run() {
  out(`workdir ${workdir}`);
  ORTOOS.forEach(startOrtoo);
  await waitFor(() => ORTOOS.every((s) => s.state && s.state.vara === 'online' && s.state.modem), 30000, 'all Ortoo servers online');
  out(`online: ${ORTOOS.map((s) => `${s.call}=${s.state.modem.name}`).join(', ')}`);
  def = await cmdClient(8820); def.send('MYCALL W6DEF'); def.send('LISTEN OFF'); // calls to W6DEF: no answer
  ghi = await cmdClient(8830); ghi.send('MYCALL W6GHI'); ghi.send('LISTEN OFF');
  await sleep(300);

  await scenario('dl-summary', 'Deliveries header: Cancelled is not counted under ✗ (shown on its own)', async () => {
    const { STATUS } = require('../deliveries');
    const row = (dir, status, reason) => { const [text, tone] = STATUS[status]({ reason, hop: 'W6DEF' }); return { dir, status, text, tone }; };
    const rows = [row('tx', 'delivered'), row('tx', 'cancelled'), row('tx', 'cancelled'), row('tx', 'undeliverable', 'no answer'), row('tx', 'noconfirm'), row('rx', 'saved')];
    let t = deliverySummary(rows);
    check(t === 'Sent 5 · ✓ 1 · ✗ 1 · ? 1 · Cancelled 2 · Received 1', `"${t}"`);
    t = deliverySummary(rows.filter((r) => r.status !== 'cancelled'));
    check(t === 'Sent 3 · ✓ 1 · ✗ 1 · ? 1 · Received 1', `no Cancelled rows: "${t}"`);
  });

  await scenario('manual-then-queue', 'failed manual Connect: one "No answer" line; a queued file still goes; no stale recent path', async () => {
    const s0 = Date.now();
    let r = await api(A, 'POST', '/api/connect', { callsign: 'W6DEF' });
    check(r.status === 200, 'Connect W6DEF sent (W6DEF is not listening)');
    await waitFor(() => A.state.session === 'connecting', 3000, 'N3LO connecting');
    await waitFor(() => idle(A), 15000, 'call ended');
    const lines = logsSince(A, s0).filter((l) => l.kind === 'sys');
    check(lines.some((l) => l.text === 'No answer from W6DEF (busy, out of range, or not listening)' && l.tone === 'warn'),
      `"No answer from W6DEF (busy, out of range, or not listening)" (${fmtLines(lines)})`);
    check(!lines.some((l) => /Disconnected from W6DEF/.test(l.text)), 'no "Disconnected from W6DEF" for a call that never connected');
    const q0 = Date.now();
    const name = await sendFile(A, 'after-fail', 'W6ABC');
    await waitFor(() => ['delivered', 'undeliverable'].includes((rowOf(A, name) || {}).status), 20000, 'queued file delivered');
    check(rowOf(A, name).status === 'delivered', `queued file to W6ABC delivered ${((Date.now() - q0) / 1000).toFixed(1)} s after Send File: "${rowOf(A, name).text}"`);
    await waitFor(() => idle(A) && idle(W), 15000, 'N3LO hung up');
    // W6DEF now calls N3LO: an incoming link must not be saved as N3LO's path to W6DEF.
    const n = def.lines.length;
    def.send('CONNECT W6DEF N3LO');
    await waitFor(() => def.lines.slice(n).some((l) => /^CONNECTED/.test(l)), 5000, 'W6DEF -> N3LO link');
    await waitFor(() => A.state.session === 'connected' && A.state.peer === 'W6DEF', 5000, 'N3LO connected with W6DEF');
    def.send('DISCONNECT');
    await waitFor(() => idle(A), 15000, 'W6DEF link down');
    r = await api(A, 'GET', '/api/settings');
    check(!(r.json.recentPaths || []).some((p) => p.target === 'W6DEF'), `no recent path to W6DEF (${JSON.stringify(r.json.recentPaths)})`);
  });

  await scenario('timeout-manual', 'manual Connect, no answer: ABORT at 24 s', async () => {
    const s0 = Date.now();
    await api(SIL, 'POST', '/api/connect', { callsign: 'K0XYZ' });
    await waitFor(() => fakeSil.count(/^ABORT$/, s0) > 0, 30000, 'ABORT from N0SIL');
    const abortAt = fakeSil.lines.find((x) => x.at >= s0 && x.l === 'ABORT').at;
    const secs = (abortAt - s0) / 1000;
    check(secs >= 23.5 && secs <= 25.5, `N0SIL (VardeFM) sent ABORT ${secs.toFixed(1)} s after CONNECT`);
    await waitFor(() => idle(SIL), 3000, 'N0SIL idle');
    const lines = logsSince(SIL, s0).filter((l) => l.kind === 'sys');
    check(lines.filter((l) => /No answer from K0XYZ \(busy, out of range, or not listening\)/.test(l.text)).length === 1
      && !lines.some((l) => /Disconnected|Link aborted/.test(l.text)), `one line: ${fmtLines(lines)}`);
  });

  await scenario('stop-calling', 'Stop while "Calling X…": ABORT, idle at once, nothing left over', async () => {
    const s0 = Date.now();
    await api(SIL, 'POST', '/api/connect', { callsign: 'K0STP' });
    await waitFor(() => SIL.state.session === 'connecting', 3000, 'N0SIL connecting');
    // The page's Stop button: enabled when the modem is online and the session is not idle (public/app.js renderState).
    check(SIL.state.vara === 'online' && SIL.state.session !== 'idle', `Stop enabled while calling (session ${SIL.state.session})`);
    await sleep(2000);
    const r = await api(SIL, 'POST', '/api/abort', {});
    check(r.status === 200 && fakeSil.count(/^ABORT$/, s0) === 1, 'POST /api/abort -> ABORT on the command port');
    await waitFor(() => idle(SIL) && SIL.state.peer === null, 2000, 'idle');
    check(true, 'session idle, no peer');
    await sleep(26000); // past callTimeoutMs(0): the stopped call's timer must be gone
    const lines = logsSince(SIL, s0).filter((l) => l.kind === 'sys' && !/^Calling /.test(l.text));
    check(lines.length === 1 && lines[0].text === 'Call to K0STP cancelled' && fakeSil.count(/^ABORT$/, s0) === 1,
      `only "Call to K0STP cancelled" (not "Link aborted"), no second ABORT or no-answer line (${fmtLines(lines)})`);
  });

  await scenario('timeout-queued', 'queued call, no answer: ABORT at 24 s, one line with "(in 2 min)"; Retry now with no answer: not counted, schedule kept; Cancel mid-call survives a restart', async () => {
    const s0 = Date.now();
    const name = await sendFile(SIL, 'silent', 'K0XYZ');
    await waitFor(() => fakeSil.count(/^CONNECT N0SIL K0XYZ$/, s0) === 1, 5000, 'N0SIL calls K0XYZ');
    await waitFor(() => (rowOf(SIL, name) || {}).status === 'calling', 3000, 'row "calling"');
    let r = await api(SIL, 'POST', '/api/relay/retry', { id: rowOf(SIL, name).id });
    check(r.status === 409, `Retry now while calling -> 409 "${r.json && r.json.error}"`);
    await waitFor(() => fakeSil.count(/^ABORT$/, s0) === 1, 30000, 'ABORT');
    const secs = (fakeSil.lines.find((x) => x.at >= s0 && x.l === 'ABORT').at - fakeSil.lines.find((x) => x.at >= s0 && /^CONNECT/.test(x.l)).at) / 1000;
    check(secs >= 23.5 && secs <= 25.5, `ABORT ${secs.toFixed(1)} s after the queued call's CONNECT`);
    await waitFor(async () => { const i = await queueItem(SIL, name); return i && i.status === 'queued' && i.attempts === 1; }, 3000, 'queued again, attempt 1');
    await sleep(1500);
    const lines = logsSince(SIL, s0).filter((l) => l.kind === 'sys' && !/queued for K0XYZ$/.test(l.text));
    const fail = lines.filter((l) => /No answer/.test(l.text));
    check(lines.length === 2 && /: calling K0XYZ…$/.test(lines[0].text) && fail.length === 1
      && new RegExp(`^${name.replace('.', '\\.')}: No answer from K0XYZ \\(busy, out of range, or not listening\\); next try at \\d\\d:\\d\\d \\(in 2 min\\)$`).test(fail[0].text),
    `one line after "calling": ${fmtLines(lines)}`);
    check(/^Queued for K0XYZ · next try at \d\d:\d\d \(in 2 min\)$/.test(rowOf(SIL, name).text), `Deliveries row: "${rowOf(SIL, name).text}"`);

    const sched = (await queueItem(SIL, name)).nextAt;
    const hhmm = /next try at (\d\d:\d\d)/.exec(rowOf(SIL, name).text)[1];

    // Retry now, no answer: not counted, and the next try stays where it was.
    let r0 = Date.now();
    r = await api(SIL, 'POST', '/api/relay/retry', { id: rowOf(SIL, name).id });
    check(r.status === 200, 'Retry now -> 200');
    await waitFor(() => fakeSil.count(/^CONNECT N0SIL K0XYZ$/, r0) === 1, 6000, 'call after Retry now');
    check((Date.now() - r0) < 6000, `called again ${((Date.now() - r0) / 1000).toFixed(1)} s after Retry now (next try was 2 min away)`);
    check(logsSince(SIL, r0, /: calling K0XYZ \(retry now\)…$/).length === 1, `announced as "(retry now)", not "attempt 2" (${fmtLines(logsSince(SIL, r0, /calling K0XYZ/))})`);
    await waitFor(() => fakeSil.count(/^ABORT$/, r0) === 1, 30000, 'ABORT for the Retry-now call');
    await waitFor(async () => { const i = await queueItem(SIL, name); return i && i.status === 'queued'; }, 3000, 'queued again');
    await sleep(500);
    const item = await queueItem(SIL, name);
    check(item.attempts === 1 && item.nextAt === sched, `not counted (attempts ${item.attempts}), next try unchanged (${item.nextAt === sched ? 'same time' : `moved by ${Math.round((item.nextAt - sched) / 1000)} s`})`);
    const rl = logsSince(SIL, r0, /No answer/);
    check(rl.length === 1 && new RegExp(`^${name.replace('.', '\\.')}: retry now: No answer from K0XYZ \\(busy, out of range, or not listening\\) \\(not counted\\); next try still at ${hhmm} \\(in [12] min\\)$`).test(rl[0].text),
      `one line: ${fmtLines(rl)}`);
    check(new RegExp(`^Queued for K0XYZ · next try at ${hhmm} \\(in [12] min\\)$`).test(rowOf(SIL, name).text), `row still at ${hhmm}: "${rowOf(SIL, name).text}"`);

    // Retry now again, then Cancel while it calls.
    r0 = Date.now();
    r = await api(SIL, 'POST', '/api/relay/retry', { id: rowOf(SIL, name).id });
    await waitFor(() => fakeSil.count(/^CONNECT N0SIL K0XYZ$/, r0) === 1, 6000, 'call after the second Retry now');
    await waitFor(() => (rowOf(SIL, name) || {}).status === 'calling', 3000, 'row "calling"');
    await sleep(1000);
    const c0 = Date.now();
    r = await api(SIL, 'POST', '/api/relay/cancel', { id: rowOf(SIL, name).id });
    check(r.status === 200, `Cancel during the call -> ${r.status}`);
    await waitFor(() => fakeSil.count(/^ABORT$/, c0) === 1, 2000, 'ABORT for the cancelled call');
    await waitFor(() => idle(SIL) && (rowOf(SIL, name) || {}).status === 'cancelled', 2000, 'idle, row cancelled');
    check(true, `ABORT sent, idle, row "${rowOf(SIL, name).text}"`);
    check(!(await queueItem(SIL, name)), 'gone from the queue');
    const qfile = JSON.parse(fs.readFileSync(path.join(SIL.dir, 'relay-queue.json'), 'utf8'));
    check(!qfile.items.some((i) => i.name === name), 'gone from relay-queue.json');
    check(logsSince(SIL, c0, new RegExp(`^${name.replace('.', '\\.')}: cancelled$`)).length === 1, `log line "${name}: cancelled"`);
    await sleep(2500);
    check(!logsSince(SIL, c0, /No answer|Disconnected/).length, 'no no-answer line for the cancelled call');

    await stopOrtoo(SIL);
    SIL.rows = new Map();
    const re0 = Date.now();
    startOrtoo(SIL);
    await waitFor(() => SIL.state && SIL.state.vara === 'online' && SIL.state.modem, 20000, 'N0SIL back online');
    await sleep(5000);
    check(!(await queueItem(SIL, name)) && SIL.state.relayQueue === 0, 'after a restart: still not queued (Relay queue 0)');
    check((rowOf(SIL, name) || {}).status === 'cancelled', `after a restart: row "${(rowOf(SIL, name) || {}).text}"`);
    check(fakeSil.count(/^CONNECT/, re0) === 0, 'after a restart: no call made');
  });

  // A queued item whose Deliveries row is gone (another day's file, or lost) gets
  // a new row at startup: with the item's own time, not the server's start (12-02).
  await scenario('row-time', 'a queued item 2 h old, its row gone: the row made at startup shows the item\'s time, not the restart\'s', async () => {
    const s0 = Date.now();
    const name = await sendFile(SIL, 'old', 'K0OLD');
    await waitFor(() => fakeSil.count(/^CONNECT N0SIL K0OLD$/, s0) === 1, 5000, 'N0SIL calls K0OLD');
    await stopOrtoo(SIL);
    const createdAt = Date.now() - 2 * 3600e3;
    const f = path.join(SIL.dir, 'relay-queue.json');
    const q = JSON.parse(fs.readFileSync(f, 'utf8'));
    for (const i of q.items) if (i.name === name) Object.assign(i, { status: 'queued', createdAt, nextAt: Date.now() + 3600e3 });
    fs.writeFileSync(f, JSON.stringify(q, null, 1));
    for (const d of fs.readdirSync(SIL.dir)) if (/^deliveries-.*\.json$/.test(d)) fs.unlinkSync(path.join(SIL.dir, d));
    SIL.rows = new Map();
    startOrtoo(SIL);
    await waitFor(() => SIL.state && SIL.state.vara === 'online' && SIL.state.modem && rowOf(SIL, name), 20000, 'N0SIL back online, the row there');
    const row = rowOf(SIL, name);
    check(row && Math.abs(row.ts - createdAt) < 1000, `the row's time: ${row ? new Date(row.ts).toISOString() : 'no row'} (wanted the item's, ${new Date(createdAt).toISOString()})`);
    check(row && row.status === 'queued', `the row: ${row ? row.status : 'none'}, in today's list`);
    const r = await api(SIL, 'POST', '/api/relay/cancel', { id: row.id });
    check(r.status === 200, `Cancel (cleanup) -> ${r.status}`);
  });

  await scenario('busy-manual', 'BUSY for the whole wait: "Channel busy, call to X cancelled"', async () => {
    fakeSil.busy(true);
    await waitFor(() => SIL.state.busy, 3000, 'N0SIL busy');
    const s0 = Date.now();
    await api(SIL, 'POST', '/api/connect', { callsign: 'K0BSY' });
    await waitFor(() => fakeSil.count(/^ABORT$/, s0) === 1, 30000, 'ABORT');
    await waitFor(() => idle(SIL), 3000, 'idle');
    const lines = logsSince(SIL, s0).filter((l) => l.kind === 'sys' && !/^Calling /.test(l.text));
    check(lines.length === 1 && lines[0].text === 'Channel busy, call to K0BSY cancelled', `one line: ${fmtLines(lines)}`);
    fakeSil.busy(false);
    await waitFor(() => !SIL.state.busy, 3000, 'N0SIL clear');
  });

  await scenario('busy-not-counted', 'queued call fails right after BUSY: not counted; later failures counted; "in N min"; Retry now after attempt 2 not counted; Cancel / Retry now refused while linked', async () => {
    await busyLink(true);
    const name = await sendFile(A, 'busy', 'W6DEF');
    const a0 = airCalls.length;
    await sleep(4000);
    check(!airCalls.slice(a0).some((c) => c.from === 'N3LO'), 'no call while the channel is busy');
    let item = await queueItem(A, name);
    check(item && item.status === 'queued' && item.attempts === 0, `queued, attempts ${item && item.attempts}`);
    const s0 = Date.now();
    await busyLink(false);
    lastBusyOff = Date.now();
    await waitFor(() => airCalls.slice(a0).some((c) => c.from === 'N3LO' && c.to === 'W6DEF'), 8000, 'N3LO calls W6DEF once clear');
    await waitFor(async () => { const i = await queueItem(A, name); return i && i.status === 'queued' && i.lastError; }, 10000, 'call failed');
    item = await queueItem(A, name);
    check(item.attempts === 0, `not counted (attempts ${item.attempts})`);
    await sleep(500);
    const lines = logsSince(A, s0).filter((l) => l.kind === 'sys' && !/^Calling|calling W6DEF/.test(l.text));
    check(lines.length === 1 && /: No answer from W6DEF \(busy, out of range, or not listening\); not counted: channel was busy; next try at \d\d:\d\d \(in 2 min\)$/.test(lines[0].text),
      `one line: ${fmtLines(lines)}`);
    check(/· next try at \d\d:\d\d \(in 2 min\)$/.test(rowOf(A, name).text), `row: "${rowOf(A, name).text}"`);
    {
      const d = failedCallLines(A, s0, 'W6DEF');
      const m = d.length === 1 && /; not counted: BUSY at (\d\d:\d\d:\d\d)$/.exec(d[0].text);
      check(m && /^relay: call to W6DEF failed: No answer from W6DEF /.test(d[0].text) && hmsDiff(m[1], utcHms(lastBusyOff)) <= 1,
        `debug, one line naming the BUSY (BUSY OFF at ${utcHms(lastBusyOff)} UTC): ${fmtDebug(d)}`);
    }

    out(`   (waiting until 36 s after BUSY OFF: ${Math.round((lastBusyOff + 36000 - Date.now()) / 1000)} s)`);
    await sleep(Math.max(0, lastBusyOff + 36000 - Date.now()));
    // Scheduled tries: N3LO stopped, the item's next try set to now, started again.
    for (const [n, mins] of [[1, 2], [2, 5]]) {
      const r0 = Date.now();
      await restart(A, name);
      await waitFor(async () => { const i = await queueItem(A, name); return i && i.status === 'queued' && i.attempts === n; }, 20000, `attempt ${n} counted`);
      await waitFor(() => rowOf(A, name) && rowOf(A, name).status === 'queued' && NEXT_TRY_RE.test(rowOf(A, name).text), 3000, 'row queued');
      await sleep(300);
      const l = logsSince(A, r0, /No answer from W6DEF/);
      const m = l.length === 1 && NEXT_TRY_RE.exec(l[0].text);
      check(m && Number(m[1]) === mins && !/not counted/.test(l[0].text), `counted (attempts ${n}): "${l[0] && l[0].text}"`);
      check(new RegExp(`· next try at \\d\\d:\\d\\d \\(in ${mins} min\\)$`).test(rowOf(A, name).text), `row: "${rowOf(A, name).text}"`);
      const d = failedCallLines(A, r0, 'W6DEF');
      check(d.length === 1 && new RegExp(`; attempt ${n} counted$`).test(d[0].text), `debug: ${fmtDebug(d)} (wanted "attempt ${n} counted")`);
    }
    // The live case: attempt 2 failed (next try in 5 min), then Retry now gets no answer.
    {
      const before = await queueItem(A, name);
      const hhmm = /next try at (\d\d:\d\d)/.exec(rowOf(A, name).text)[1];
      const r0 = Date.now();
      const r = await api(A, 'POST', '/api/relay/retry', { id: rowOf(A, name).id });
      check(r.status === 200, 'Retry now after attempt 2 -> 200');
      await waitFor(() => logsSince(A, r0, /retry now: No answer/).length, 12000, 'Retry-now call failed');
      await sleep(300);
      const item = await queueItem(A, name);
      const l = logsSince(A, r0, /No answer from W6DEF/);
      check(item.attempts === 2 && item.nextAt === before.nextAt, `not counted (attempts ${item.attempts}, not 3), next try unchanged (${item.nextAt === before.nextAt ? 'same' : 'MOVED'})`);
      check(logsSince(A, r0, /calling W6DEF \(retry now\)…$/).length === 1 && !logsSince(A, r0, /attempt 3/).length, 'announced as "(retry now)", not "attempt 3"');
      check(l.length === 1 && new RegExp(`: retry now: No answer from W6DEF \\(busy, out of range, or not listening\\) \\(not counted\\); next try still at ${hhmm} \\(in [45] min\\)$`).test(l[0].text), `"${l[0] && l[0].text}"`);
      check(new RegExp(`· next try at ${hhmm} \\(in [45] min\\)$`).test(rowOf(A, name).text), `row still at ${hhmm}: "${rowOf(A, name).text}"`);
      const d = failedCallLines(A, r0, 'W6DEF');
      check(d.length === 1 && /; not counted: Retry now$/.test(d[0].text), `debug: ${fmtDebug(d)} (wanted "not counted: Retry now")`);
    }

    // Linked with the next hop (it is not due for 5 min): both refused.
    const n = def.lines.length;
    def.send('CONNECT W6DEF N3LO');
    await waitFor(() => def.lines.slice(n).some((l) => /^CONNECTED/.test(l)), 5000, 'W6DEF -> N3LO link');
    await waitFor(() => A.state.session === 'connected' && A.state.peer === 'W6DEF', 5000, 'N3LO linked with W6DEF');
    const rc = await api(A, 'POST', '/api/relay/cancel', { id: rowOf(A, name).id });
    const rr = await api(A, 'POST', '/api/relay/retry', { id: rowOf(A, name).id });
    check(rc.status === 409 && rr.status === 409 && /Connected to W6DEF/.test(rc.json.error), `while linked with W6DEF: Cancel ${rc.status}, Retry now ${rr.status} "${rc.json.error}"`);
    def.send('DISCONNECT');
    await waitFor(() => idle(A), 15000, 'link down');
    const c0 = Date.now();
    const r = await api(A, 'POST', '/api/relay/cancel', { id: rowOf(A, name).id });
    await waitFor(() => (rowOf(A, name) || {}).status === 'cancelled', 3000, 'row cancelled');
    check(r.status === 200 && !(await queueItem(A, name)) && logsSince(A, c0, /: cancelled$/).length === 1, `Cancel while queued: row "${rowOf(A, name).text}", gone from the queue`);
  });

  // 0.3.2-ortoo.5 holds a CONNECT sent just after our ABORT of a live link while
  // it repeats its Disc (ABORT_WAIT_MS; 8 s here). The BUSY of that exchange is
  // not "the channel was busy": the real call after it, unanswered, counts.
  // Shared by the abort-hold scenarios: a file for K0OTH in the queue, due dueMs
  // after a restart with a HOLD_MS hold (over BUSY_LOOKBACK_MS, 35 s: the old
  // link's own BUSY before the ABORT is out of it); a live link to K0HLD, its last
  // BUSY, then Stop twice (DISCONNECT, unanswered here; then ABORT at once).
  const HOLD_MS = 40000;
  async function abortHold(tag, dueMs, fn, { linkBusy = true } = {}) {
    let s0 = Date.now();
    const name = await sendFile(SIL, tag, 'K0OTH');
    await waitFor(() => fakeSil.count(/^CONNECT N0SIL K0OTH/, s0) === 1, 5000, 'N0SIL calls K0OTH');
    await stopOrtoo(SIL);
    fakeSil.calling = false;
    const t0 = Date.now();
    const f = path.join(SIL.dir, 'relay-queue.json');
    const q = JSON.parse(fs.readFileSync(f, 'utf8'));
    for (const i of q.items) if (i.name === name) Object.assign(i, { status: 'queued', attempts: 0, nextAt: t0 + dueMs });
    fs.writeFileSync(f, JSON.stringify(q, null, 1));
    process.env.ORTOO_ABORT_WAIT_DIRECT_MS = String(HOLD_MS);
    try {
      SIL.rows = new Map(); SIL.state = null;
      startOrtoo(SIL);
      await waitFor(() => SIL.state && SIL.state.vara === 'online' && SIL.state.modem, 20000, 'N0SIL online (hold 40 s)');
    } finally { delete process.env.ORTOO_ABORT_WAIT_DIRECT_MS; }
    try {
      s0 = Date.now();
      await api(SIL, 'POST', '/api/connect', { callsign: 'K0HLD' });
      await waitFor(() => fakeSil.count(/^CONNECT N0SIL K0HLD/, s0) === 1, 3000, 'CONNECT K0HLD');
      fakeSil.calling = false;
      fakeSil.say('CONNECTED N0SIL K0HLD NARROW');
      await waitFor(() => SIL.state.session === 'connected', 3000, 'linked with K0HLD');
      await sleep(500);
      if (linkBusy) { fakeSil.busy(true); await sleep(600); fakeSil.busy(false); } // K0HLD's last burst on the link
      await sleep(500);
      s0 = Date.now();
      await api(SIL, 'POST', '/api/abort', {});
      await sleep(500);
      await api(SIL, 'POST', '/api/abort', {});
      await waitFor(() => fakeSil.count(/^ABORT$/, s0) === 1, 3000, 'ABORT');
      const abortAt = Date.now();
      check(abortAt < t0 + dueMs - 1000, `ABORT before the item is due (${((abortAt - t0) / 1000).toFixed(1)} s after the restart)`);
      await fn({ name, abortAt });
    } finally {
      const row = rowOf(SIL, name);
      if (row) await api(SIL, 'POST', '/api/relay/cancel', { id: row.id }).catch(() => null);
      fakeSil.calling = false;
      await restart(SIL); // back to the default hold
    }
  }
  // Go Box: its own BUSY ON ~185 ms before each PTT ON, BUSY OFF just after PTT OFF.
  const ownBurst = async (ms) => {
    fakeSil.busy(true); await sleep(185); fakeSil.say('PTT ON'); await sleep(ms);
    fakeSil.say('PTT OFF'); await sleep(20); fakeSil.busy(false);
  };
  const failLines = (since) => logsSince(SIL, since, /K0OTH/).filter((l) => l.kind === 'sys' && !/calling K0OTH/.test(l.text));

  await scenario('abort-hold-noanswer', 'Stop (ABORT) on a live link, the queue call inside the modem hold, our Disc repeat and the peer DiscAck BUSY there, then Go Box ConnectReqs (own BUSY around each) unanswered: counted (attempt 1), not "channel was busy"', async () => {
    await abortHold('hold', 10000, async ({ name, abortAt }) => {
      await waitFor(() => fakeSil.count(/^CONNECT N0SIL K0OTH/, abortAt) === 1, 15000, 'the queue calls K0OTH');
      const callAt = Date.now();
      check(callAt < abortAt + HOLD_MS - 6000, `the call inside the hold (${((callAt - abortAt) / 1000).toFixed(1)} s after the ABORT)`);
      // The hold: our modem repeats its Disc (our PTT: not the call yet), the peer's DiscAck.
      await sleep(400);
      await ownBurst(1900);
      await sleep(200);
      fakeSil.busy(true); await sleep(600); fakeSil.busy(false);
      // The hold's end: the ConnectReqs, unanswered; the modem gives up.
      await sleep(Math.max(0, abortAt + HOLD_MS - Date.now()));
      for (let i = 0; i < 2; i++) { await ownBurst(1900); await sleep(1200); }
      fakeSil.calling = false;
      fakeSil.say('DISCONNECTED');
      await sleep(2000);
      const item = await queueItem(SIL, name);
      const fail = failLines(callAt);
      check(item && item.attempts === 1, `attempt counted: ${item ? `attempts ${item.attempts}` : 'not in the queue'}`);
      check(fail.length === 1 && /No answer from K0OTH/.test(fail[0].text) && !/not counted/.test(fail[0].text) && /next try at \d\d:\d\d \(in 2 min\)$/.test(fail[0].text),
        `log: ${fmtLines(fail) || fmtLines(logsSince(SIL, callAt))}`);
    });
  });

  // A new link inside the ABORT's hold time ends the hold: that link's BUSY counts
  // again for the next failed call ("not counted: channel was busy").
  await scenario('abort-hold-newlink', 'Stop (ABORT) on a live link, then a new link (K0NEW calls us) inside the hold time, its BUSY; the queue call after it unanswered: not counted (channel was busy)', async () => {
    await abortHold('newlink', 9000, async ({ name, abortAt }) => {
      await sleep(500);
      fakeSil.say('CONNECTED K0NEW N0SIL NARROW');
      await waitFor(() => SIL.state.session === 'connected', 3000, 'linked with K0NEW');
      await sleep(300);
      fakeSil.busy(true); await sleep(600); fakeSil.busy(false); // K0NEW's burst
      await sleep(300);
      fakeSil.say('DISCONNECTED');
      await waitFor(() => SIL.state.session === 'idle', 3000, 'K0NEW link down');
      await waitFor(() => fakeSil.count(/^CONNECT N0SIL K0OTH/, abortAt) === 1, 15000, 'the queue calls K0OTH');
      const callAt = Date.now();
      await sleep(300);
      fakeSil.say('PTT ON'); await sleep(1900); fakeSil.say('PTT OFF'); await sleep(1200);
      fakeSil.calling = false;
      fakeSil.say('DISCONNECTED');
      await sleep(2000);
      const item = await queueItem(SIL, name);
      const fail = failLines(callAt);
      check(item && !item.attempts, `not counted: ${item ? `attempts ${item.attempts}` : 'not in the queue'}`);
      check(fail.length === 1 && /No answer from K0OTH.*; not counted: channel was busy; /.test(fail[0].text), `log: ${fmtLines(fail) || fmtLines(logsSince(SIL, callAt))}`);
    }, { linkBusy: false }); // only K0NEW's BUSY: the one this is about
  });

  await scenario('cap-6h', 'queued 6 h (10.8 s at 1/2000) with the channel never clear: undeliverable, with the reason', async () => {
    await busyLink(true);
    const s0 = Date.now();
    const a0 = airCalls.length;
    const name = await sendFile(CAP, 'cap', 'W6ABC');
    await waitFor(() => ['undeliverable', 'delivered'].includes((rowOf(CAP, name) || {}).status), 25000, 'undeliverable');
    const secs = (Date.now() - s0) / 1000;
    const row = rowOf(CAP, name);
    check(row.status === 'undeliverable' && /not delivered within 6 h of being queued \(never called\)/.test(row.text), `row: "${row.text}"`);
    check(secs >= 10 && secs <= 14, `after ${secs.toFixed(1)} s (6 h x 1/2000 = 10.8 s)`);
    check(!airCalls.slice(a0).some((c) => c.from === 'N0CAP'), 'never called (channel busy throughout)');
    check(!(await queueItem(CAP, name)), 'gone from the queue');
    await busyLink(false);
  });

  // An item whose one call wasn't counted (channel busy) reaches the 6 h cap: the
  // reason says it was called, not "(0 attempts)" (12-02).
  await scenario('cap-6h-tries', 'queued 6 h, its one call not counted (BUSY during it), the channel busy since: "(1 call, none counted; last: …)", not "(0 attempts)"', async () => {
    const s0 = Date.now();
    const a0 = airCalls.length;
    const name = await sendFile(CAP, 'cap2', 'W6DEF');
    await waitFor(() => airCalls.slice(a0).some((c) => c.from === 'N0CAP'), 5000, 'N0CAP calls W6DEF');
    await busyLink(true);
    await waitFor(() => ['undeliverable', 'delivered'].includes((rowOf(CAP, name) || {}).status), 60000, 'undeliverable');
    const row = rowOf(CAP, name);
    check(logsSince(CAP, s0, /not counted: channel was busy/).length === 1, `the call not counted: ${fmtLines(logsSince(CAP, s0))}`);
    check(row.status === 'undeliverable' && /not delivered within 6 h of being queued \(1 call, none counted; last: (No answer from|Channel busy, call to) W6DEF/.test(row.text), `row: "${row.text}"`);
    check(!(await queueItem(CAP, name)), 'gone from the queue');
    await busyLink(false);
  });

  // An item saved before calls/sends were kept (relay-queue.json from an older
  // build): its counted attempts still show, not "never called".
  await scenario('cap-6h-old-item', 'an item from an older build (2 attempts, no calls/sends fields) at the 6 h cap: "(2 attempts; last: …)", not "never called"', async () => {
    await busyLink(true);
    const name = await sendFile(CAP, 'cap3', 'W6ABC');
    await sleep(500);
    await stopOrtoo(CAP);
    const f = path.join(CAP.dir, 'relay-queue.json');
    const q = JSON.parse(fs.readFileSync(f, 'utf8'));
    for (const i of q.items) if (i.name === name) { Object.assign(i, { createdAt: Date.now() - 3600e3, attempts: 2, lastError: 'No answer from W6ABC (busy, out of range, or not listening)' }); delete i.calls; delete i.sends; }
    fs.writeFileSync(f, JSON.stringify(q, null, 1));
    CAP.rows = new Map(); CAP.state = null;
    startOrtoo(CAP);
    await waitFor(() => CAP.state && CAP.state.vara === 'online' && CAP.state.modem, 20000, 'N0CAP back online');
    await waitFor(() => ['undeliverable', 'delivered'].includes((rowOf(CAP, name) || {}).status), 20000, 'undeliverable');
    const row = rowOf(CAP, name);
    check(row && /not delivered within 6 h of being queued \(2 attempts; last: No answer from W6ABC/.test(row.text), `row: "${row && row.text}"`);
    await busyLink(false);
  });

  await scenario('own-call', 'own call sign: Connect refused at once (any case, with or without Via, SSID counts), and a queued call to what is now our call is not placed', async () => {
    let s0 = Date.now();
    for (const body of [{ callsign: 'N0SIL' }, { callsign: 'n0sil', via1: 'W6ABC' }]) {
      const r = await api(SIL, 'POST', '/api/connect', body);
      check(r.status === 400 && r.json.error === "That's your own call sign (N0SIL).", `Connect ${JSON.stringify(body)} -> ${r.status} "${r.json && r.json.error}"`);
    }
    const r2 = await api(A, 'POST', '/api/connect', { callsign: 'N3LO-5' });
    check(r2.status === 200, `N3LO calling N3LO-5 (another SSID) is fine -> ${r2.status}`);
    await api(A, 'POST', '/api/abort', {});
    await sleep(500);
    check(fakeSil.count(/^CONNECT/, s0) === 0 && idle(SIL), 'nothing sent to the modem, still idle');
    // Queued while the channel is busy, then our call sign becomes the To.
    await sleep(1000);
    fakeSil.busy(true);
    await waitFor(() => SIL.state.busy, 3000, 'N0SIL busy');
    s0 = Date.now();
    const name = await sendFile(SIL, 'own', 'K0OWN');
    let r = await api(SIL, 'POST', '/api/settings', { callsign: 'K0OWN' });
    check(r.status === 200, `callsign -> K0OWN: ${r.status}`);
    await waitFor(() => online(SIL) && SIL.state.mycall === 'K0OWN', 15000, 'K0OWN online');
    fakeSil.busy(false);
    await waitFor(() => ['undeliverable', 'delivered'].includes((rowOf(SIL, name) || {}).status), 15000, 'the queued file to give up');
    const lines = logsSince(SIL, s0, /own call sign/);
    check(rowOf(SIL, name).status === 'undeliverable' && lines.length >= 1 && lines.every((l) => l.text.includes("That's your own call sign (K0OWN).")),
      `row ${rowOf(SIL, name).status} "${rowOf(SIL, name).text}"; ${fmtLines(lines)}`);
    check(fakeSil.count(/^CONNECT/, s0) === 0, 'no CONNECT to ourselves');
    r = await api(SIL, 'POST', '/api/settings', { callsign: 'N0SIL' });
    await waitFor(() => online(SIL) && SIL.state.mycall === 'N0SIL', 15000, 'N0SIL again');
  });
}

async function main() {
  let fatal = null;
  try { await run(); } catch (err) { fatal = err; }
  finished = true;
  await Promise.all(ORTOOS.map(stopOrtoo));
  if (def) def.close();
  if (ghi) ghi.close();
  mock.stop(); fakeSil.stop();
  fs.writeFileSync(path.join(workdir, 'mock-net.log'), `${mockLog.join('\n')}\n`);
  console.log('');
  for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name.padEnd(18)} ${r.title}  (${r.secs} s)`);
  if (fatal) console.log(`ERROR ${fatal.stack}`);
  const passed = results.filter((r) => r.ok).length;
  console.log(`\n${passed} passed, ${results.length - passed} failed (of ${results.length})${!fatal && passed === results.length ? ' - ALL PASS' : ''}`);
  console.log(`logs: ${workdir}`);
  process.exit(!fatal && passed === results.length ? 0 : 1);
}
main();
