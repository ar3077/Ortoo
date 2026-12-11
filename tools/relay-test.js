// relay-test.js — end-to-end test of store-and-forward file relaying: starts
// tools/mock-net.js (in-process) and four Ortoo servers (node server.js),
// one per station, each with its own settings, ports and folders, then runs
// the scenarios below through Ortoo's HTTP API and prints PASS/FAIL per scenario.
//
//   node tools/relay-test.js [workdir] [--only name,name] [--keep]
//
// workdir (default: a new folder in the system temp dir) holds one folder per
// station: settings.json, ortoo-debug.log, deliveries, relay-queue, received
// files (files\) and the server's console output (server.out). Your own
// settings.json is never touched. Timers run 60x faster (ORTOO_TIME_SCALE):
// relay retries after 2, 5, 10, 20, 20 s and "no receipt yet" after 30 s.
//
// Network (mock-net default):  N3LO <-> W6ABC <-> W6DEF <-> N3LO-5
// 'nack-ack' has a sender of its own (W6SND, HTTP 3175) on a scripted fake
// VardeFM (8450), which plays the next hop's answers.

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const zlib = require('zlib');
const { spawn } = require('child_process');
const { startMockNet } = require('./mock-net');
const { fakeVarde } = require('./fake-modems');

const SERVER_JS = path.join(__dirname, '..', 'server.js');
const TIME_SCALE = 1 / 60;
const STATIONS = [
  { call: 'N3LO', port: 8400, http: 3171 },
  { call: 'W6ABC', port: 8410, http: 3172 },
  { call: 'W6DEF', port: 8420, http: 3173 },
  { call: 'N3LO-5', port: 8430, http: 3174 },
];
const [A, R1, R2, B] = STATIONS;

const args = process.argv.slice(2);
const keep = args.includes('--keep');
const onlyArg = args.indexOf('--only');
const only = onlyArg !== -1 ? args[onlyArg + 1].split(',') : null;
const workdir = args.find((a, i) => !a.startsWith('--') && args[i - 1] !== '--only')
  || fs.mkdtempSync(path.join(os.tmpdir(), 'ortoo-relay-test-'));

const t0 = Date.now();
const out = (...p) => console.log(`[${String(((Date.now() - t0) / 1000).toFixed(1)).padStart(6)} s]`, ...p);
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });

// ------------------------------------------------------------------- mock --

const mockLog = [];
const mock = startMockNet({
  control: 0,
  rate: 4000,
  stations: Object.fromEntries(STATIONS.map((s) => [s.call, s.port])),
  hear: [[A.call, R1.call], [R1.call, R2.call], [R2.call, B.call]],
}, { quiet: true });
mock.events.on('log', (l) => mockLog.push(l));
const calls = []; // { from, to, at }
mock.events.on('call', (c) => calls.push({ ...c, at: Date.now() }));

// ---------------------------------------------------------------- stations --

function setUpStation(st) {
  st.dir = path.join(workdir, st.call);
  st.files = path.join(st.dir, 'files');
  fs.mkdirSync(st.files, { recursive: true });
  st.settingsPath = path.join(st.dir, 'settings.json');
  fs.writeFileSync(st.settingsPath, JSON.stringify({
    callsign: st.call, varaHost: '127.0.0.1', varaCmdPort: st.port, varaDataPort: st.port + 1,
    httpPort: st.http, listen: true, modem: 'auto', saveLog: false, autoDisconnectAfterFile: false,
    downloadDir: st.files, relayFiles: true,
    kissHost: '127.0.0.1', kissPort: st.port + 2, // mock-net's KISS port, never the real modem's 8100
  }, null, 2));
  st.history = new Map(); // delivery id → [status, …]
  st.seen = new Map();    // delivery id → { status: { text, tip } } (relayrow)
  st.rows = new Map();    // delivery id → latest entry
  st.logs = [];           // display lines
  return st;
}
STATIONS.forEach(setUpStation);

function startOrtoo(st) {
  const outFile = fs.openSync(path.join(st.dir, 'server.out'), 'a');
  st.proc = spawn(process.execPath, [SERVER_JS], {
    env: { ...process.env, ORTOO_SETTINGS: st.settingsPath, PORT: String(st.http), ORTOO_TIME_SCALE: String(TIME_SCALE) },
    stdio: ['ignore', outFile, outFile],
    windowsHide: true,
  });
  st.proc.on('exit', (code, sig) => { if (!st.stopping) out(`!! ${st.call} server exited (${sig || code})`); });
  watch(st);
}

function stopOrtoo(st) {
  return new Promise((resolve) => {
    if (!st.proc || st.proc.exitCode !== null) { resolve(); return; }
    st.stopping = true;
    st.proc.once('exit', () => { st.stopping = false; resolve(); });
    st.proc.kill(); // like a crash: no clean shutdown
  });
}

// Live view of each station's display and Deliveries (SSE /api/events).
function watch(st) {
  const gen = (st.watchGen = (st.watchGen || 0) + 1);
  const retry = () => { if (st.watchGen === gen && !finished) setTimeout(() => { if (st.watchGen === gen) watch(st); }, 300); };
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
        if (ev[1] === 'init') { for (const e of d.deliveries) noteRow(st, e); st.state = d.state; }
        if (ev[1] === 'delivery') noteRow(st, d);
        if (ev[1] === 'state') st.state = d;
        if (ev[1] === 'log') st.logs.push(d);
      }
    });
    res.on('end', retry);
    res.on('error', retry);
  });
  req.on('error', retry);
}

function noteRow(st, e) {
  st.rows.set(e.id, e);
  const h = st.history.get(e.id) || [];
  if (h[h.length - 1] !== e.status) h.push(e.status);
  st.history.set(e.id, h);
  // Each status's text and tooltip as the row showed them (the sender's relay row).
  const s = st.seen.get(e.id) || {};
  s[e.status] = { text: e.text, tip: e.tip };
  st.seen.set(e.id, s);
}
const seenOf = (st, name, dir, status) => { const r = rowsNamed(st, name, dir)[0]; return r && st.seen.get(r.id) ? st.seen.get(r.id)[status] || null : null; };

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
    await sleep(250);
  }
}

const online = (st) => st.state && st.state.vara === 'online' && st.state.modem;
async function waitOnline(st) { await waitFor(() => online(st), 30000, `${st.call} online`); }

// All quiet: no links, nothing queued anywhere.
async function settle(ms = 90000) {
  await waitFor(() => STATIONS.every((s) => s.state && s.state.session === 'idle' && !s.state.relayQueue), ms, 'all stations idle with empty queues');
  await sleep(500);
}

// ----------------------------------------------------------------- helpers --

let fileSeq = 0;
function makeFile(tag) {
  const rows = Array.from({ length: 40 }, (_, i) => ({ seq: i + 1, call: `K${i % 10}T${String.fromCharCode(65 + (i % 26))}`, note: `${tag} line ${i} ${Math.random().toString(36).slice(2)}` }));
  const content = Buffer.from(`${JSON.stringify({ form: 'TEST', test: tag, sent: new Date().toISOString(), rows }, null, 2)}\n`);
  return { name: `${String(++fileSeq).padStart(2, '0')}-${tag}.json`, content };
}

async function sendFile(st, file, to, vias = []) {
  const r = await api(st, 'POST', '/api/sendfile', file.content, {
    'Content-Type': 'application/octet-stream',
    'X-Filename': encodeURIComponent(file.name), 'X-To': to, 'X-Via1': vias[0] || '', 'X-Via2': vias[1] || '',
  });
  if (r.status !== 200) throw new Error(`sendfile on ${st.call}: HTTP ${r.status} ${r.json && r.json.error}`);
  return r.json;
}

const rowsNamed = (st, name, dir) => [...st.rows.values()].filter((e) => e.name === name && (!dir || e.dir === dir));
const rowOf = (st, name, dir) => rowsNamed(st, name, dir)[0] || null;
const statusOf = (st, name, dir) => { const r = rowOf(st, name, dir); return r ? r.status : null; };
const historyOf = (st, name, dir) => { const r = rowOf(st, name, dir); return r ? st.history.get(r.id) : []; };
const receivedCopies = (st, file) => fs.readdirSync(st.files).filter((f) => {
  try { return fs.statSync(path.join(st.files, f)).isFile() && fs.readFileSync(path.join(st.files, f)).equals(file.content); } catch { return false; }
});
const logHas = (st, re, extra = () => true) => st.logs.find((l) => re.test(l.text) && extra(l)) || null;
const queueFiles = (st) => { try { return fs.readdirSync(path.join(st.dir, 'relay-queue')); } catch { return []; } };

// ---------------------------------------------------------------- scenarios --

const results = [];

async function scenario(name, title, fn) {
  if (only && !only.includes(name)) return;
  const checks = [];
  const check = (ok, what) => { checks.push({ ok: !!ok, what }); out(`   ${ok ? 'ok  ' : 'FAIL'} ${what}`); };
  out(`=== ${name}: ${title}`);
  const started = Date.now();
  try {
    await fn(check);
  } catch (err) {
    check(false, `error: ${err.message}`);
  }
  try { await settle(); } catch (err) { check(false, `afterwards: ${err.message}`); }
  results.push({ name, title, checks, secs: Math.round((Date.now() - started) / 1000) });
}

async function run() {
  out(`workdir ${workdir}`);
  STATIONS.forEach(startOrtoo);
  for (const st of STATIONS) await waitOnline(st);
  out(`all stations online: ${STATIONS.map((s) => `${s.call}=${s.state.modem.name}`).join(', ')}`);
  await settle();

  await scenario('direct', 'direct send, not connected (N3LO → W6ABC)', async (check) => {
    const f = makeFile('direct');
    await sendFile(A, f, R1.call);
    await waitFor(() => ['delivered', 'undeliverable'].includes(statusOf(A, f.name, 'tx')), 60000, 'N3LO delivered');
    const row = rowOf(A, f.name, 'tx');
    check(row.status === 'delivered' && row.tone === 'ok', `N3LO row green: "${row.text}"`);
    check(receivedCopies(R1, f).length === 1, 'W6ABC saved exactly one identical copy');
    check(statusOf(R1, f.name, 'rx') === 'saved', 'W6ABC Deliveries: received, confirmation sent');
    check(historyOf(A, f.name, 'tx').includes('calling'), `N3LO called W6ABC itself (${historyOf(A, f.name, 'tx').join(' → ')})`);
    const view = await api(R1, 'GET', `/api/deliveries/view?id=${encodeURIComponent(rowOf(R1, f.name, 'rx').id)}`);
    check(view.status === 200 && JSON.parse(view.json.text).test === 'direct', 'W6ABC quick view / forms viewer gets the file');
    await waitFor(() => A.state.session === 'idle', 15000, 'N3LO hung up');
    check(true, 'N3LO disconnected after the ACK');
  });

  await scenario('relay1', '1 relay (N3LO → W6DEF via W6ABC)', async (check) => {
    const f = makeFile('relay1');
    await sendFile(A, f, R2.call, [R1.call]);
    await waitFor(() => ['rdelivered', 'undeliverable', 'rejected'].includes(statusOf(A, f.name, 'tx')), 90000, 'N3LO receipt');
    const row = rowOf(A, f.name, 'tx');
    check(row.status === 'rdelivered' && row.tone === 'ok' && /^✓ Delivered to W6DEF via W6ABC \d\d:\d\d$/.test(row.text), `N3LO row green: "${row.text}"`);
    const h = historyOf(A, f.name, 'tx');
    check(h.includes('handed') && h.includes('relaying'), `N3LO showed Handed / Relaying first (${h.join(' → ')})`);
    // relayrow: the sender's row while the relay has it, and the hand-off line.
    const TIP1 = 'W6ABC now delivers it to W6DEF. It retries for up to 6 h and tells you if it can\'t. Retry now and Cancel are at W6ABC.';
    const rl = seenOf(A, f.name, 'tx', 'relaying');
    check(rl && rl.text === 'Relaying via W6ABC' && rl.tip === TIP1, `N3LO relaying: "${rl && rl.text}", tooltip "${rl && rl.tip}"`);
    const hd = seenOf(A, f.name, 'tx', 'handed');
    check(hd && hd.text === 'Handed to W6ABC ✓' && hd.tip === TIP1, `N3LO handed: "${hd && hd.text}" (unchanged), tooltip "${hd && hd.tip}"`);
    const line = logHas(A, new RegExp(`^${f.name.replace(/[.]/g, '\\.')} handed to W6ABC for relay to W6DEF`));
    check(line && line.text === `${f.name} handed to W6ABC for relay to W6DEF. W6ABC now delivers it and will tell you if it can't.`, `the hand-off line: "${line && line.text}"`);
    check(receivedCopies(R2, f).length === 1, 'W6DEF saved exactly one identical copy');
    const rx = rowOf(R2, f.name, 'rx');
    check(rx && rx.peer === 'N3LO' && rx.via.join() === 'W6ABC' && rx.status === 'saved', 'W6DEF Deliveries: from N3LO via W6ABC, saved');
    check(logHas(R2, /^Received file .* from N3LO via W6ABC, saved to /), 'W6DEF receive line says "from N3LO via W6ABC"');
    await settle(); // the receipt's own hop ACK (N3LO → W6ABC) may still be on its way
    const rel = rowOf(R1, f.name, 'relay');
    check(rel && rel.status === 'rpassed' && rel.tone === 'ok', `W6ABC relay row: "${rel && rel.text}"`);
  });

  await scenario('relay2', '2 relays (N3LO → N3LO-5 via W6ABC, W6DEF)', async (check) => {
    const f = makeFile('relay2');
    await sendFile(A, f, B.call, [R1.call, R2.call]);
    await waitFor(() => ['rdelivered', 'undeliverable', 'rejected'].includes(statusOf(A, f.name, 'tx')), 120000, 'N3LO receipt');
    const row = rowOf(A, f.name, 'tx');
    check(row.status === 'rdelivered' && /^✓ Delivered to N3LO-5 via W6ABC, W6DEF \d\d:\d\d$/.test(row.text), `N3LO row green: "${row.text}"`);
    const rl = seenOf(A, f.name, 'tx', 'relaying');
    const TIP2 = 'W6ABC now passes it to W6DEF, which delivers it to N3LO-5. Each retries for up to 6 h and tells you if it can\'t. Retry now and Cancel are at W6ABC.';
    check(rl && rl.text === 'Relaying via W6ABC, W6DEF' && rl.tip === TIP2, `relayrow, 2 Vias: "${rl && rl.text}", tooltip "${rl && rl.tip}"`);
    check(receivedCopies(B, f).length === 1, 'N3LO-5 saved exactly one identical copy');
    check(logHas(B, /^Received file .* from N3LO via W6ABC, W6DEF, saved to /), 'N3LO-5 receive line says "via W6ABC, W6DEF"');
    await settle();
    for (const st of [R1, R2]) {
      const rel = rowOf(st, f.name, 'relay');
      check(rel && rel.status === 'rpassed', `${st.call} relay row: "${rel && rel.text}" (${historyOf(st, f.name, 'relay').join(' → ')})`);
    }
    check(!queueFiles(R1).length && !queueFiles(R2).length, 'relay queue folders empty afterwards');
  });

  await scenario('connected', 'already linked with the first hop: uses that link', async (check) => {
    const r = await api(A, 'POST', '/api/connect', { callsign: R1.call });
    check(r.status === 200, 'N3LO connects to W6ABC by hand');
    await waitFor(() => A.state.session === 'connected', 15000, 'link up');
    const callsBefore = calls.filter((c) => c.from === A.call).length;
    const f = makeFile('connected');
    await sendFile(A, f, R2.call, [R1.call]);
    await waitFor(() => ['handed', 'relaying'].includes(statusOf(A, f.name, 'tx')), 30000, 'handed to W6ABC');
    check(calls.filter((c) => c.from === A.call).length === callsBefore, 'no new call: sent on the existing link');
    await sleep(1500);
    check(A.state.session === 'connected', 'the operator\'s link stays up (not ours to hang up)');
    await api(A, 'POST', '/api/disconnect', {});
    await waitFor(() => statusOf(A, f.name, 'tx') === 'rdelivered', 90000, 'receipt');
    check(true, `N3LO row green: "${rowOf(A, f.name, 'tx').text}"`);
    // Legacy: linked with To, no Via → sent at once on the link, ACK = delivered.
    await settle();
    await api(A, 'POST', '/api/connect', { callsign: R1.call });
    await waitFor(() => A.state.session === 'connected', 15000, 'link up');
    const g = makeFile('linked-direct');
    await sendFile(A, g, R1.call);
    await waitFor(() => statusOf(A, g.name, 'tx') === 'delivered', 30000, 'delivered');
    check(!historyOf(A, g.name, 'tx').includes('queued'), `linked with To, no Via: sent directly as before (${historyOf(A, g.name, 'tx').join(' → ')})`);
    await api(A, 'POST', '/api/disconnect', {});
  });

  await scenario('disabled', 'relay disabled → red NACK at the sender', async (check) => {
    await api(R1, 'POST', '/api/settings', { relayFiles: false });
    const f = makeFile('disabled');
    await sendFile(A, f, R2.call, [R1.call]);
    await waitFor(() => ['rejected', 'rdelivered', 'undeliverable'].includes(statusOf(A, f.name, 'tx')), 60000, 'N3LO result');
    const row = rowOf(A, f.name, 'tx');
    check(row.status === 'rejected' && row.tone === 'fail' && /RELAY DISABLED/.test(row.text), `N3LO row red: "${row.text}"`);
    check(logHas(A, /rejected by W6ABC: RELAY DISABLED/, (l) => l.tone === 'fail'), 'N3LO display line in red: "rejected by W6ABC: RELAY DISABLED"');
    check(logHas(R1, /Refused to relay a file from N3LO to W6DEF/), 'W6ABC display says it refused');
    check(receivedCopies(R2, f).length === 0 && !rowOf(R1, f.name), 'nothing stored at W6ABC or delivered to W6DEF');
    await api(R1, 'POST', '/api/settings', { relayFiles: true });
  });

  await scenario('unreachable', 'next hop unreachable → retries, then UNDELIVERABLE back at the origin', async (check) => {
    mock.setHear(R1.call, R2.call, false);
    const callsBefore = calls.length;
    const f = makeFile('unreachable');
    await sendFile(A, f, R2.call, [R1.call]);
    await waitFor(() => ['undeliverable', 'rdelivered'].includes(statusOf(A, f.name, 'tx')), 180000, 'N3LO result');
    const row = rowOf(A, f.name, 'tx');
    check(row.status === 'undeliverable' && row.tone === 'fail', `N3LO row red: "${row.text}"`);
    const tries = calls.slice(callsBefore).filter((c) => c.from === R1.call && c.to === R2.call);
    const gaps = tries.slice(1).map((c, i) => Math.round((c.at - tries[i].at) / 100) / 10);
    check(tries.length === 6, `W6ABC called W6DEF 6 times (got ${tries.length}; gaps ${gaps.join(', ')} s; expected about 2+2.5, 5+2.5, 10+2.5, 20+2.5, 20+2.5)`);
    check(row.text === '✗ Undeliverable: W6ABC: no answer (6 attempts)', `short reason from over the air, names the relay: "${row.text}"`);
    await settle(); // the notice's own hop ACK (N3LO → W6ABC) may still be on its way
    const rel = rowOf(R1, f.name, 'relay');
    check(rel && rel.notice === 'und' && rel.status === 'rpassed' && rel.tone === 'fail', `W6ABC relay row: "${rel && rel.text}"`);
    check(rel && /W6ABC: No answer from W6DEF \(busy, out of range, or not listening\) \(6 attempts\)/.test(rel.text), 'W6ABC keeps the full wording on its own row');
    const undSent = (fs.readFileSync(path.join(R1.dir, 'ortoo-debug.log'), 'utf8').match(/CTRL > UND \S+ .*/g) || []).pop() || '';
    check(/^CTRL > UND \S+ W6ABC: no answer \(6 attempts\)$/.test(undSent.trim()), `over the air: "${undSent.trim()}"`);
    check(logHas(R1, /undeliverable \(No answer from W6DEF \(busy, out of range, or not listening\) \(6 attempts\)\); notice goes back to N3LO/), 'W6ABC message pane: full wording');
    check(historyOf(R1, f.name, 'relay').some((s) => s === 'rqueued'), 'W6ABC row showed the queued state with the next try');
    mock.setHear(R1.call, R2.call, true);
  });

  await scenario('duplicate', 'duplicate FWD (W6ABC\'s ACK lost, N3LO sends again) → no double delivery', async (check) => {
    // W6ABC keeps the file (W6DEF out of reach) until N3LO's retransmission has
    // reached it, so the second copy really arrives before any receipt.
    mock.setHear(R1.call, R2.call, false);
    mock.drop({ from: R1.call, to: A.call, match: '\x01ACK', count: 1 });
    const f = makeFile('duplicate');
    await sendFile(A, f, R2.call, [R1.call]);
    await waitFor(() => ['handed', 'relaying', 'undeliverable', 'rejected'].includes(statusOf(A, f.name, 'tx')), 120000, 'N3LO handed (after a retry)');
    check(rowsNamed(R1, f.name, 'relay').length === 2, `W6ABC heard the FWD twice (${rowsNamed(R1, f.name, 'relay').map((e) => e.status).join(', ')})`);
    mock.setHear(R1.call, R2.call, true);
    await waitFor(() => ['rdelivered', 'undeliverable', 'rejected'].includes(statusOf(A, f.name, 'tx')), 180000, 'N3LO result');
    await settle();
    const row = rowOf(A, f.name, 'tx');
    check(row.status === 'rdelivered', `N3LO row green: "${row.text}" (${historyOf(A, f.name, 'tx').join(' → ')})`);
    check(logHas(A, /no confirmation from W6ABC; next try/), 'N3LO timed out waiting for the lost ACK and retried');
    check(logHas(R1, /was already relayed .* confirmed again, not delivered twice/), 'W6ABC: second copy confirmed, not relayed again');
    check(rowsNamed(R1, f.name, 'relay').filter((e) => e.status !== 'duplicate').length === 1, 'W6ABC relayed it once');
    check(receivedCopies(R2, f).length === 1 && rowsNamed(R2, f.name, 'rx').length === 1, 'W6DEF has exactly one copy');
  });

  // T5k: the relay dropped the FWD, NACKed, and saved what followed as its own
  // file, whose ACK can carry the announced name and bytes.
  await scenario('nack-ack', 'sender: NACK, then an ACK with the same name → still queued, not handed', async (check) => {
    const hop = 'K9NXT';
    const modem = fakeVarde(8450, { goBox: false });
    const S = setUpStation({ call: 'W6SND', port: 8450, http: 3175 });
    modem.autoAnswer = new Set([hop]);
    startOrtoo(S);
    try {
      await waitOnline(S);
      for (const midSend of [false, true]) {
        const when = midSend ? 'while sending' : 'after sending';
        const f = makeFile(midSend ? 'nack-sending' : 'nack-sent');
        const from = modem.data.length;
        const wire = () => Buffer.concat(modem.data.slice(from)).toString('latin1');
        const fwds = () => [...wire().matchAll(/\d+ \x01FWD (\S+) W6SND K9DST K9NXT(\d+#)?/g)];
        modem.holdBuffer = midSend;
        await sendFile(S, f, 'K9DST', [hop]);
        await waitFor(() => fwds().length === 1 && statusOf(S, f.name, 'tx') === (midSend ? 'sending' : 'awaiting'), 20000, `FWD and file out (${when})`);
        check(!!fwds()[0][2], `${when}: the frame is right behind its FWD`);

        const ack = `\x01ACK ${zlib.crc32(f.content).toString(16).padStart(8, '0')} ${f.content.length} ${f.name}`;
        const nack = '\x01NACK DECODE ERROR incoming file';
        modem.sendData(Buffer.from(`${nack.length} ${nack}${ack.length} ${ack}`, 'latin1'));
        await waitFor(() => logHas(S, /answered NACK DECODE ERROR; next try/, (l) => l.text.startsWith(f.name)), 5000, `NACK taken (${when})`);
        await sleep(500);
        const h = historyOf(S, f.name, 'tx');
        check(statusOf(S, f.name, 'tx') === 'queued' && !h.includes('handed'), `${when}: back in the queue, not handed (${h.join(' → ')})`);
        check(S.state.relayQueue === 1 && queueFiles(S).length === 1, `${when}: the queue still holds the file`);

        modem.holdBuffer = false;
        await waitFor(() => fwds().length === 2 && statusOf(S, f.name, 'tx') === 'awaiting', 30000, `the retry (${when})`);
        const [first, again] = fwds();
        check(again[1] === first[1] && !!again[2], `${when}: the retry has the same msgid, its frame right behind`);
        modem.sendChat(ack);
        await waitFor(() => historyOf(S, f.name, 'tx').includes('handed') && S.state.session === 'idle', 15000, `handed, then hung up (${when})`);
        check(!S.state.relayQueue, `${when}: handed by the retry's ACK, queue empty`);
      }
    } finally {
      S.watchGen++; // no more reconnects of its event stream
      await stopOrtoo(S);
      modem.stop();
    }
  });

  await scenario('restart', 'relay restarted mid-queue → still delivers', async (check) => {
    mock.setHear(R1.call, R2.call, false);
    const f = makeFile('restart');
    await sendFile(A, f, R2.call, [R1.call]);
    await waitFor(() => ['handed', 'relaying'].includes(statusOf(A, f.name, 'tx')), 30000, 'handed to W6ABC');
    await waitFor(() => calls.some((c) => c.from === R1.call && c.to === R2.call && c.at > Date.now() - 10000), 30000, 'W6ABC trying W6DEF');
    await sleep(3000);
    check(R1.state.relayQueue === 1 && queueFiles(R1).length === 1, 'W6ABC holds the file in its queue');
    await stopOrtoo(R1);
    out('   W6ABC killed');
    R1.state = null;
    startOrtoo(R1);
    await waitOnline(R1);
    check(R1.state.relayQueue === 1, 'after restart W6ABC still has it queued (Relay queue: 1)');
    const rel = rowOf(R1, f.name, 'relay');
    check(rel && rel.status === 'rqueued', `W6ABC Deliveries row after restart: "${rel && rel.text}"`);
    mock.setHear(R1.call, R2.call, true);
    await waitFor(() => ['rdelivered', 'undeliverable'].includes(statusOf(A, f.name, 'tx')), 120000, 'N3LO receipt');
    check(statusOf(A, f.name, 'tx') === 'rdelivered', `N3LO row green: "${rowOf(A, f.name, 'tx').text}"`);
    check(receivedCopies(R2, f).length === 1, 'W6DEF saved exactly one identical copy');
    check(queueFiles(R1).length === 0, 'W6ABC queue folder empty');
  });

  await scenario('late', 'receipt after the 30-min timeout (30 s here) → amber turns green', async (check) => {
    const f = makeFile('late');
    await sendFile(A, f, R2.call, [R1.call]);
    await waitFor(() => statusOf(A, f.name, 'tx') === 'relaying', 30000, 'N3LO relaying (link to W6ABC ended)');
    mock.setHear(A.call, R1.call, false);
    const cutAt = Date.now();
    await waitFor(() => statusOf(A, f.name, 'tx') === 'noreceipt', 60000, 'N3LO "no receipt yet"');
    const amber = rowOf(A, f.name, 'tx');
    check(amber.tone === 'warn' && amber.text === '? No receipt yet', `N3LO row amber: "${amber.text}" after ${Math.round((Date.now() - cutAt) / 1000)} s`);
    check(rowOf(R1, f.name, 'relay').notice === 'dlv', 'W6ABC holds the receipt, N3LO unreachable');
    mock.setHear(A.call, R1.call, true);
    await waitFor(() => statusOf(A, f.name, 'tx') === 'rdelivered', 90000, 'late receipt');
    const row = rowOf(A, f.name, 'tx');
    check(row.tone === 'ok', `N3LO row turned green: "${row.text}" (${historyOf(A, f.name, 'tx').join(' → ')})`);
  });
}

let finished = false;
async function main() {
  let fatal = null;
  try { await run(); } catch (err) { fatal = err; }
  finished = true;
  await Promise.all(STATIONS.map(stopOrtoo));
  mock.stop();
  fs.writeFileSync(path.join(workdir, 'mock-net.log'), mockLog.join('\n') + '\n');

  console.log('\n================ results ================');
  for (const r of results) {
    const pass = r.checks.every((c) => c.ok);
    console.log(`${pass ? 'PASS' : 'FAIL'}  ${r.name.padEnd(12)} ${r.title}  (${r.secs} s)`);
    for (const c of r.checks) if (!c.ok) console.log(`        FAIL ${c.what}`);
  }
  if (fatal) console.log(`ERROR ${fatal.stack}`);
  console.log(`\nlogs: ${workdir}`);
  const ok = !fatal && results.length && results.every((r) => r.checks.every((c) => c.ok));
  if (ok && !keep) { /* keep the folder anyway: it is small and useful */ }
  process.exit(ok ? 0 : 1);
}

main();
