// leveltest-test.js - "Send level test bursts" (Settings > Audio Level Check): a short Broadcast
// at once, then every 10 s, for 15 s / 30 s / 1 min, direct (no Vias), for the OTHER station's
// level check; the receiver folds them into one line with the last burst's S/N
// (levelbursts-proposal, answers Q1-Q6). (0.1.9 part 3, item 2) That line is in the Comms
// Monitor (GET /api/monitor: kind BCST, levelTest: true, "Level test from N3LO: burst 3 of 4,
// S/N 18.5 dB"), not in the messages, not a line per copy, not in the chat log file.
//
//   node tools/leveltest-test.js [workdir] [--only name,name]
//
// mock-net (stations 10200-10230) with Ortoo servers on HTTP 3531-3534; scratch ports and
// folders only: your settings.json is never touched, no server points at KISS port 8100.
//   N3LO   the sender, ORTOO_LEVELTEST_EVERY_MS=500 (a 30 s run: 4 bursts in 1.5 s)
//   K1ABC  the receiver (hears N3LO and K9XYZ), saveLog on
//   K9XYZ  a sender for the long runs, ORTOO_LEVELTEST_EVERY_MS=2000 (1 min: 7 bursts in 12 s)
//   K2NOS  a receiver of N3LO's whose modem answers WRONG to UNPROTO SN (no S/N)
//
// The 10 s interval scales to ORTOO_LEVELTEST_EVERY_MS; the count still comes from the duration:
// floor(seconds / 10) + 1, the end at seconds x (every / 10 s).
//
//   counts     seconds 15 / 30 / 60: 2 / 4 / 7 frames, "n/2", "n/4", "n/7"; 20, 0, "abc" or
//              none: 400, nothing sent
//   at-once    the first frame within 300 ms of the POST (before one interval)
//   send       30 s with N3LO's Broadcast Vias ['N0VIA']: 4 UI frames to ALL, no digis,
//              "Level test 1/4 from N3LO" .. "4/4"; the Vias unchanged; N3LO's log: the start and
//              "ended: 4 of 4 sent." sys lines only, no tx line; 4 LEVELTEST debug lines;
//              state.levelTest null after
//   fold       K1ABC: ONE Comms Monitor line from N3LO, updated in place (same id) to "Level
//              test from N3LO: burst 4 of 4, S/N 18.5 dB", kind BCST, its S/N 18.5, marked
//              levelTest: true; no line per burst copy; no line in the messages; Heard counts the
//              4; nothing in the chat log file
//   fold-sn    (Q3) the S/N is the LAST burst's: K9XYZ's run, the S/N changed after burst 2 ->
//              the monitor line ends with the new one; the S/N line before its frame (setUnprotoSnOrder
//              'before') is matched too; K2NOS (no UNPROTO SN): "S/N -"; the line's time is the
//              latest burst's (4 s after burst 2's), not the first's
//   fold-new   a second run: a second monitor line; "Level test 1/4 from N3LO" sent by K9XYZ (the
//              source is not the named call) is an ordinary Broadcast (a message line and its own
//              monitor line), not marked levelTest; so is a typed "Level test, burst 1 of 2, S/N
//              30.0 dB"
//   fold-dup   (review 1) a burst heard twice (two direct copies, written raw into N3LO's KISS
//              port: 1/3, 1/3, 3/3, burst 2 missed): ONE monitor line, "Level test from N3LO: burst 3
//              of 3 (2 heard), S/N ...": the copy
//              neither splits the run nor counts as a burst heard
//   refuse     linked N3LO <-> K1ABC: 409 "Not while linked to K1ABC. Disconnect first.";
//              connecting: linkBusyText; no KISS port: 409 noKissText; nothing sent
//   stop       Stop after 2 frames (K9XYZ): "Level test stopped (you clicked Stop): 2 of 4
//              sent.", no frame after
//   dialog     the starting tab's /api/levels { on: false }: stops, "(dialog closed)"
//   keepalive  1 min run; the tab stops its keepalives: stopped 6-8 s later, "(dialog closed)";
//              another tab holding the dialog open does not keep it going
//   session    K1ABC connects to K9XYZ mid-run: stops at once, "(link with K1ABC)"
//   offline    K9XYZ's modem connection replaced mid-run: stops, "(modem offline)"
//   busy       N3LO's channel busy (setForcedBusy) for the whole run: every frame still handed
//              to the modem at its time; K1ABC gets all 4 once the channel is clear
//
// Prints PASS/FAIL per scenario; exits 0 only if all pass.

'use strict';

const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');
const { startMockNet } = require('./mock-net');

const REPO = path.join(__dirname, '..');
const SERVER_JS = path.join(REPO, 'server.js');
const args = process.argv.slice(2);
const onlyArg = args.indexOf('--only');
const only = onlyArg !== -1 ? args[onlyArg + 1].split(',') : null;
const workdir = args.find((a, i) => !a.startsWith('--') && args[i - 1] !== '--only')
  || fs.mkdtempSync(path.join(os.tmpdir(), 'ortoo-leveltest-test-'));

const t0 = Date.now();
const out = (...p) => console.log(`[${String(((Date.now() - t0) / 1000).toFixed(1)).padStart(6)} s]`, ...p);
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });

async function waitFor(fn, ms, what) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out after ${Math.round(ms / 1000)} s waiting for ${what}`);
    await sleep(50);
  }
}
const becomes = (fn, ms) => waitFor(fn, ms, '').then(() => true, () => false);

const results = [];
let checks = [];
const check = (ok, what) => { checks.push({ ok: !!ok, what }); out(`   ${ok ? 'ok  ' : 'FAIL'} ${what}`); };
const scenarios = [];
const scenario = (name, title, fn) => scenarios.push({ name, title, fn });

// ------------------------------------------------------------ Ortoo servers --

let finished = false;
const procs = [];

function startOrtoo(st) {
  st.dir = path.join(workdir, st.call);
  st.files = path.join(st.dir, 'files');
  fs.mkdirSync(st.files, { recursive: true });
  st.settingsPath = path.join(st.dir, 'settings.json');
  fs.writeFileSync(st.settingsPath, JSON.stringify({
    callsign: st.call, varaHost: '127.0.0.1', varaCmdPort: st.port, varaDataPort: st.port + 1,
    httpPort: st.http, listen: true, modem: 'auto', saveLog: !!st.saveLog, autoDisconnectAfterFile: false,
    downloadDir: st.files, kissHost: '127.0.0.1', kissPort: st.port + 2, // never 8100
    broadcastVias: st.vias || [],
  }, null, 2));
  st.logs = [];
  st.state = null;
  const outFile = fs.openSync(path.join(st.dir, 'server.out'), 'a');
  st.proc = spawn(process.execPath, [SERVER_JS], {
    env: { ...process.env, ORTOO_SETTINGS: st.settingsPath, PORT: String(st.http), ...(st.env || {}) },
    stdio: ['ignore', outFile, outFile],
    windowsHide: true,
  });
  procs.push(st);
  st.watching = true;
  watch(st);
}

function watch(st) {
  const retry = () => { if (!finished && st.proc && st.watching) setTimeout(() => watch(st), 300); };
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
        if (ev[1] === 'init') { st.state = d.state; st.logs = d.log.slice(); }
        if (ev[1] === 'state') st.state = d;
        if (ev[1] === 'log') st.logs.push({ ...d, updates: 0 });
        if (ev[1] === 'logupdate') {
          const k = st.logs.findIndex((l) => l.id === d.id);
          if (k !== -1) st.logs[k] = { ...d, updates: st.logs[k].updates + 1 };
        }
      }
    });
    res.on('end', retry);
    res.on('error', retry);
  });
  req.on('error', retry);
}

function stopOrtoo(st) {
  st.watching = false;
  if (st.proc) { st.proc.kill(); st.proc = null; }
  return sleep(300);
}

function api(st, method, p, body) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const req = http.request({
      host: '127.0.0.1', port: st.http, path: p, method,
      headers: { ...(data ? { 'Content-Length': data.length } : {}), 'Content-Type': 'application/json' },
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

const debugText = (st) => { try { return fs.readFileSync(path.join(st.dir, 'ortoo-debug.log'), 'utf8'); } catch { return ''; } };
const debugLines = (st, re) => debugText(st).split(/\r?\n/).filter((l) => re.test(l));
const idle = (st) => st.state && st.state.session === 'idle';
const chatLog = (st) => {
  const d = path.join(st.files, 'Logs');
  try { return fs.readdirSync(d).map((f) => fs.readFileSync(path.join(d, f), 'utf8')).join(''); } catch { return ''; }
};

// ============================================================ the stations ==

const N3LO = { call: 'N3LO', port: 10200, http: 3531, env: { ORTOO_LEVELTEST_EVERY_MS: '500' } };
const K1ABC = { call: 'K1ABC', port: 10210, http: 3532, saveLog: true };
const K9XYZ = { call: 'K9XYZ', port: 10220, http: 3533, env: { ORTOO_LEVELTEST_EVERY_MS: '2000' } };
const K2NOS = { call: 'K2NOS', port: 10230, http: 3534 };
const ALL = [N3LO, K1ABC, K9XYZ, K2NOS];

let mock = null;
const mockLog = [];
const kissIn = []; // frames handed to a modem's KISS port: { from, text, held, at }
async function ensureMock() {
  if (mock) return;
  mock = startMockNet({
    control: 0, rate: 4000, airScale: 0.25,
    stations: Object.fromEntries(ALL.map((s) => [s.call, s.port])),
    hear: [['N3LO', 'K1ABC'], ['K9XYZ', 'K1ABC'], ['N3LO', 'K2NOS']],
    versions: Object.fromEntries(ALL.map((s) => [s.call, 'VardeFM 0.3.2-ortoo.6'])),
    noUnprotoSn: ['K2NOS'],
    snr: { 'N3LO|K1ABC': 18.5, 'K9XYZ|K1ABC': 18.5 },
  }, { quiet: true });
  mock.events.on('log', (l) => mockLog.push({ at: Date.now(), l }));
  mock.events.on('kiss', (k) => kissIn.push({ ...k, at: Date.now() }));
  N3LO.vias = ['N0VIA'];
  for (const st of ALL) startOrtoo(st);
  await waitFor(() => ALL.every((s) => s.state && s.state.vara === 'online' && s.state.kiss === 'online'), 30000, 'Ortoo servers and their KISS ports online');
  await sleep(1500);
}

// The level test frames `call` handed to its modem since index i0: { k, n, digis, held, at }.
const TEST_FRAME_RE = /^(\S+?)>ALL(,[^:]*)?: Level test (\d+)\/(\d+) from (\S+)$/;
const testFrames = (call, i0 = 0) => kissIn.slice(i0).filter((x) => x.from === call).map((x) => {
  const m = TEST_FRAME_RE.exec(x.text);
  return m ? { k: Number(m[3]), n: Number(m[4]), named: m[5], digis: m[2] || '', held: x.held, at: x.at, text: x.text } : null;
}).filter(Boolean);

// A tab of the dialog: its keepalive, as the page posts it every 2 s.
function tab(st, id) {
  let timer = null;
  return {
    id,
    open() { api(st, 'POST', '/api/levels', { id, on: true }); clearInterval(timer); timer = setInterval(() => api(st, 'POST', '/api/levels', { id, on: true }).catch(() => {}), 2000); },
    quiet() { clearInterval(timer); timer = null; },   // keepalives stop (a frozen tab)
    close() { clearInterval(timer); timer = null; return api(st, 'POST', '/api/levels', { id, on: false }); },
  };
}
const start = (st, t, seconds) => api(st, 'POST', '/api/leveltest', { id: t.id, action: 'start', seconds });
const stopTest = (st, t) => api(st, 'POST', '/api/leveltest', { id: t.id, action: 'stop' });
const sysSince = (st, n0, re) => st.logs.slice(n0).filter((l) => l.kind === 'sys' && re.test(l.text));
const ENDED_RE = /^Level test (ended|stopped)/;
const waitEnd = (st, n0, ms) => waitFor(() => sysSince(st, n0, ENDED_RE)[0], ms, 'the end line').catch(() => null);
// (0.1.9 part 3) A run's Comms Monitor line(s) from `from` after monitor id m0; the highest id now.
const monitorOf = async (st) => { const r = await api(st, 'GET', '/api/monitor'); return Array.isArray(r.json) ? r.json : []; };
const monMax = async (st) => (await monitorOf(st)).reduce((m, e) => Math.max(m, e.id), 0);
const levelLines = async (st, from, m0 = 0) => (await monitorOf(st)).filter((e) => e.id > m0 && e.levelTest === true && e.text.startsWith(`Level test from ${from}: `));
// Per-copy monitor lines of level test frames ("N3LO: Level test 2/4 from N3LO"): none any more.
const copyLines = async (st, from, m0 = 0) => (await monitorOf(st)).filter((e) => e.id > m0 && new RegExp(`^${from}: Level test \\d+/\\d+ from ${from}$`).test(e.text));
// Message lines about level tests (the old "Level test, burst ..." and the frames' own text).
const msgLines = (st, n0 = 0) => st.logs.slice(n0).filter((l) => l.kind === 'rx' && /^Level test/.test(l.text));

// ================================================================ sending ==

scenario('counts', 'seconds 15 / 30 / 60: 2 / 4 / 7 frames ("n/2" .. "n/7"); other seconds: 400, nothing sent', async () => {
  await ensureMock();
  const t = tab(N3LO, 'tab-counts');
  t.open();
  try {
    for (const [secs, n] of [[15, 2], [30, 4], [60, 7]]) {
      const i0 = kissIn.length;
      const l0 = N3LO.logs.length;
      const r = await start(N3LO, t, secs);
      check(r.status === 200, `${secs} s: POST ${r.status} ${r.json && r.json.error ? r.json.error : ''}`);
      await waitEnd(N3LO, l0, 8000);
      await sleep(300);
      const fs2 = testFrames('N3LO', i0);
      check(fs2.length === n && fs2.every((f, i) => f.k === i + 1 && f.n === n && f.named === 'N3LO'),
        `${secs} s: ${n} frames "1/${n}" .. "${n}/${n}" (${fs2.map((f) => `${f.k}/${f.n}`).join(' ') || 'none'})`);
    }
    for (const bad of [20, 0, 'abc', undefined]) {
      const i0 = kissIn.length;
      const r = await api(N3LO, 'POST', '/api/leveltest', { id: t.id, action: 'start', ...(bad === undefined ? {} : { seconds: bad }) });
      await sleep(700);
      check(r.status === 400 && testFrames('N3LO', i0).length === 0 && !N3LO.state.levelTest, `seconds ${JSON.stringify(bad)}: 400 (${r.status} ${r.json && r.json.error}), nothing sent`);
    }
  } finally { await t.close(); }
});

scenario('at-once', 'the first frame within 300 ms of the POST', async () => {
  await ensureMock();
  const t = tab(N3LO, 'tab-atonce');
  t.open();
  try {
    const i0 = kissIn.length;
    const l0 = N3LO.logs.length;
    const at = Date.now();
    await start(N3LO, t, 15);
    const first = await waitFor(() => testFrames('N3LO', i0)[0], 2000, 'the first frame').catch(() => null);
    check(first && first.k === 1 && first.at - at <= 300, `the first frame after ${first ? first.at - at : '-'} ms ("${first ? first.text : ''}")`);
    await waitEnd(N3LO, l0, 5000);
  } finally { await t.close(); }
});

scenario('send', '30 s: 4 UI frames to ALL, no digis though the Broadcast Vias are N0VIA; two sys lines, no tx line; 4 debug lines', async () => {
  await ensureMock();
  const vias0 = (await api(N3LO, 'GET', '/api/settings')).json.broadcastVias;
  check(JSON.stringify(vias0) === '["N0VIA"]', `N3LO's Broadcast Vias: ${JSON.stringify(vias0)}`);
  const t = tab(N3LO, 'tab-send');
  t.open();
  try {
    const i0 = kissIn.length;
    const l0 = N3LO.logs.length;
    const d0 = debugLines(N3LO, /LEVELTEST /).length;
    const r = await start(N3LO, t, 30);
    check(r.status === 200, `POST: ${r.status}`);
    await waitFor(() => N3LO.state.levelTest, 1000, 'state.levelTest').catch(() => null);
    const end = await waitEnd(N3LO, l0, 8000);
    await sleep(300);
    const fr = testFrames('N3LO', i0);
    check(fr.length === 4 && fr.every((f, i) => f.k === i + 1 && f.n === 4 && f.digis === ''), `4 frames, no digis: ${fr.map((f) => f.text).join(' | ')}`);
    const vias1 = (await api(N3LO, 'GET', '/api/settings')).json.broadcastVias;
    check(JSON.stringify(vias1) === '["N0VIA"]', `the Broadcast Vias unchanged: ${JSON.stringify(vias1)}`);
    const sys = N3LO.logs.slice(l0).filter((l) => l.kind === 'sys');
    const tx = N3LO.logs.slice(l0).filter((l) => l.kind === 'tx');
    check(sys.length === 2
      && sys[0].text === 'Level test: a short Broadcast every 10 s for 30 s (4 bursts, direct, no Vias), so other stations can set their levels.'
      && end && end.text === 'Level test ended: 4 of 4 sent.', `sys lines: ${sys.map((l) => `"${l.text}"`).join(' | ')}`);
    check(tx.length === 0, `no tx line (${tx.length})`);
    const dbg = debugLines(N3LO, /LEVELTEST \d+\/\d+ > KISS \d+ bytes: [0-9a-f]+$/).slice(d0);
    check(dbg.length === 4, `4 debug lines "LEVELTEST k/4 > KISS ..." (${dbg.length})`);
    check(N3LO.state.levelTest === null, `state.levelTest ${JSON.stringify(N3LO.state.levelTest)}`);
  } finally { await t.close(); }
});

// ============================================================== receiving ==

scenario('fold', 'K1ABC: ONE Comms Monitor line, updated in place to "Level test from N3LO: burst 4 of 4, S/N 18.5 dB"; no message line, no line per copy; Heard counts 4; nothing in the chat log file', async () => {
  await ensureMock();
  const t = tab(N3LO, 'tab-fold');
  t.open();
  try {
    // The earlier scenarios' bursts may still be on the air (the modem queues them): wait until
    // K1ABC's count of N3LO has not changed for 2 s.
    const heardN3LO = async () => ((await api(K1ABC, 'GET', '/api/heard')).json.find((e) => e.callsign === 'N3LO') || { count: 0 }).count;
    let last = -1;
    let since = Date.now();
    await waitFor(async () => { const c = await heardN3LO(); if (c !== last) { last = c; since = Date.now(); } return Date.now() - since >= 2000; }, 20000, 'a quiet channel');
    const b0 = K1ABC.logs.length;
    const m0 = await monMax(K1ABC);
    const h0 = ((await api(K1ABC, 'GET', '/api/heard')).json.find((e) => e.callsign === 'N3LO') || { count: 0 }).count;
    const l0 = N3LO.logs.length;
    const f0 = chatLog(K1ABC).length;
    await start(N3LO, t, 30);
    // Its line as it changes: the texts seen per id (in place = one id, several texts).
    const seen = new Map();
    const want = 'Level test from N3LO: burst 4 of 4, S/N 18.5 dB';
    await becomes(async () => {
      for (const e of await levelLines(K1ABC, 'N3LO', m0)) { if (!seen.has(e.id)) seen.set(e.id, new Set()); seen.get(e.id).add(e.text); }
      return [...seen.values()].some((x) => x.has(want));
    }, 10000);
    await waitEnd(N3LO, l0, 8000);
    const ls = await levelLines(K1ABC, 'N3LO', m0);
    check(ls.length === 1 && ls[0].text === want && ls[0].kind === 'BCST' && ls[0].db === 18.5, `one monitor line: ${ls.map((l) => `${l.kind} "${l.text}" S/N ${l.db}`).join(' | ') || 'none'}`);
    check(seen.size === 1 && [...seen.values()][0].size >= 2, `updated in place: one id, texts seen ${JSON.stringify([...seen.values()].map((x) => [...x]))}`);
    check(ls[0] && ls[0].levelTest === true, `marked levelTest: true (${ls[0] ? ls[0].levelTest : 'no line'})`);
    const copies = await copyLines(K1ABC, 'N3LO', m0);
    check(copies.length === 0, `no monitor line per burst copy (${copies.map((l) => l.text).join(' | ') || 'none'})`);
    check(msgLines(K1ABC, b0).length === 0, `no line in the messages (${msgLines(K1ABC, b0).map((l) => l.text).join(' | ') || 'none'})`);
    const h1 = ((await api(K1ABC, 'GET', '/api/heard')).json.find((e) => e.callsign === 'N3LO') || { count: 0 }).count;
    check(h1 - h0 === 4, `Heard: N3LO counted ${h1 - h0} more`);
    await sleep(3000); // past the run's end (its last S/N, and when the line went to the file before)
    const inFile = chatLog(K1ABC).slice(f0).split(/\r?\n/).filter((l) => l.includes('Level test'));
    check(inFile.length === 0, `nothing in the chat log file: ${inFile.map((l) => `"${l}"`).join(' | ') || 'none'}`);
  } finally { await t.close(); }
});

scenario('fold-sn', '(Q3) the S/N of the LAST burst; a line before its frame matched too; no UNPROTO SN: "S/N -"', async () => {
  await ensureMock();
  const t = tab(K9XYZ, 'tab-foldsn');
  t.open();
  try {
    // K9XYZ: 4 bursts 2 s apart; the S/N changed after burst 2.
    // Each run's last burst gets up to 15 s: under a full suite's load it can come late (f1211).
    mock.setSnr('K9XYZ', 'K1ABC', 18.5);
    const b0 = await monMax(K1ABC);
    const l0 = K9XYZ.logs.length;
    await start(K9XYZ, t, 30);
    const two = await becomes(async () => (await levelLines(K1ABC, 'K9XYZ', b0)).some((l) => l.text === 'Level test from K9XYZ: burst 2 of 4, S/N 18.5 dB'), 6000);
    check(two, `burst 2: ${(await levelLines(K1ABC, 'K9XYZ', b0)).map((l) => `"${l.text}"`).join(' | ')}`);
    const at2 = ((await levelLines(K1ABC, 'K9XYZ', b0))[0] || {}).ts;
    mock.setSnr('K9XYZ', 'K1ABC', 7);
    await waitEnd(K9XYZ, l0, 12000);
    const want = 'Level test from K9XYZ: burst 4 of 4, S/N 7.0 dB';
    await becomes(async () => (await levelLines(K1ABC, 'K9XYZ', b0)).some((l) => l.text === want), 15000);
    let ls = await levelLines(K1ABC, 'K9XYZ', b0);
    check(ls.length === 1 && ls[0].text === want, `the last burst's S/N: ${ls.map((l) => `"${l.text}"`).join(' | ')}`);
    // (0.1.9 release prep, item 1) The line's time is the latest burst's, not the first: burst 4
    // came 4 s after burst 2 (2 s apart here).
    check(ls[0] && at2 && ls[0].ts - at2 >= 3000 && ls[0].ts <= ls[0].at, `the time is the latest burst's: burst 2 at ${at2}, now ${ls[0] ? ls[0].ts : '-'} (+${ls[0] && at2 ? ls[0].ts - at2 : '-'} ms)`);
    mock.setSnr('K9XYZ', 'K1ABC', 18.5);
    // The UNPROTO SN line before its frame.
    mock.setUnprotoSnOrder('before');
    try {
      const b1 = await monMax(K1ABC);
      const k1 = await monMax(K2NOS);
      const n1 = N3LO.logs.length;
      const ta = tab(N3LO, 'tab-foldsn-a');
      ta.open();
      await start(N3LO, ta, 15);
      await waitEnd(N3LO, n1, 6000);
      await ta.close();
      const w2 = 'Level test from N3LO: burst 2 of 2, S/N 18.5 dB';
      await becomes(async () => (await levelLines(K1ABC, 'N3LO', b1)).some((l) => l.text === w2), 15000);
      ls = await levelLines(K1ABC, 'N3LO', b1);
      check(ls.length === 1 && ls[0].text === w2, `S/N line before its frame: ${ls.map((l) => `"${l.text}"`).join(' | ') || 'none'}`);
      // K2NOS heard that run too, with no UNPROTO SN.
      await becomes(async () => (await levelLines(K2NOS, 'N3LO', k1)).some((l) => /burst 2 of 2/.test(l.text)), 15000);
      const nos = await levelLines(K2NOS, 'N3LO', k1);
      const last = nos[nos.length - 1];
      check(last && last.text === 'Level test from N3LO: burst 2 of 2, S/N -' && last.db === null, `K2NOS (no UNPROTO SN): "${last ? last.text : 'none'}" S/N ${last ? last.db : '-'}`);
    } finally { mock.setUnprotoSnOrder('after'); }
  } finally { await t.close(); }
});

scenario('fold-new', 'a second run: a second line; "Level test 1/4 from N3LO" sent by K9XYZ: an ordinary Broadcast line', async () => {
  await ensureMock();
  const t = tab(N3LO, 'tab-foldnew');
  t.open();
  try {
    const b0 = await monMax(K1ABC);
    for (let run = 0; run < 2; run++) {
      const l0 = N3LO.logs.length;
      await start(N3LO, t, 15);
      await waitEnd(N3LO, l0, 6000);
      await sleep(1500);
    }
    const ls = await levelLines(K1ABC, 'N3LO', b0);
    check(ls.length === 2 && ls.every((l) => /^Level test from N3LO: burst 2 of 2, S\/N /.test(l.text)), `two runs, two monitor lines: ${ls.map((l) => `"${l.text}"`).join(' | ')}`);
    const k0 = K1ABC.logs.length;
    const km = await monMax(K1ABC);
    const r = await api(K9XYZ, 'POST', '/api/broadcast', { text: 'Level test 1/4 from N3LO' });
    check(r.status === 200, `K9XYZ's Broadcast: ${r.status}`);
    const got = await becomes(() => K1ABC.logs.slice(k0).some((l) => l.kind === 'rx' && l.peer === 'K9XYZ'), 6000);
    const lines = K1ABC.logs.slice(k0).filter((l) => l.kind === 'rx' && l.peer === 'K9XYZ');
    check(got && lines.length === 1 && lines[0].text === 'Level test 1/4 from N3LO', `K9XYZ's line as sent: ${lines.map((l) => `"${l.text}"`).join(' | ') || 'none'}`);
    check((await levelLines(K1ABC, 'N3LO', km)).length === 0 && (await levelLines(K1ABC, 'K9XYZ', km)).length === 0, 'not folded');
    check((await monitorOf(K1ABC)).some((e) => e.id > km && e.kind === 'BCST' && e.text === 'K9XYZ: Level test 1/4 from N3LO' && !e.levelTest), 'its own monitor line, as for any Broadcast');
    check(lines[0] && !('levelTest' in lines[0]), `not marked levelTest (${lines[0] ? lines[0].levelTest : 'no line'})`);
    // A typed Broadcast that reads like a folded line: as sent, not marked (no bars in the page).
    const j0 = K1ABC.logs.length;
    const look = 'Level test, burst 1 of 2, S/N 30.0 dB';
    check((await api(K9XYZ, 'POST', '/api/broadcast', { text: look })).status === 200, 'K9XYZ\'s look-alike Broadcast sent');
    await becomes(() => K1ABC.logs.slice(j0).some((l) => l.kind === 'rx' && l.peer === 'K9XYZ'), 6000);
    const like = K1ABC.logs.slice(j0).filter((l) => l.kind === 'rx' && l.peer === 'K9XYZ');
    check(like.length === 1 && like[0].text === look && !('levelTest' in like[0]), `the look-alike: ${like.map((l) => `"${l.text}" levelTest ${l.levelTest}`).join(' | ') || 'none'}`);
  } finally { await t.close(); }
});

// One KISS data frame (type 0, unescaped): a UI frame dest/src, no digis, with the text.
function ax25Addr(call, last) {
  const m = /^([A-Z0-9]+)(?:-(\d+))?$/.exec(call);
  const b = Buffer.alloc(7);
  const base = m[1].padEnd(6, ' ');
  for (let i = 0; i < 6; i++) b[i] = base.charCodeAt(i) << 1;
  b[6] = 0x60 | (Number(m[2] || 0) << 1) | (last ? 1 : 0);
  return b;
}
function kissUi(dest, src, text) {
  const f = Buffer.concat([Buffer.from([0]), ax25Addr(dest, false), ax25Addr(src, true), Buffer.from([0x03, 0xf0]), Buffer.from(text, 'utf8')]);
  const o = [0xc0];
  for (const b of f) { if (b === 0xc0) o.push(0xdb, 0xdc); else if (b === 0xdb) o.push(0xdb, 0xdd); else o.push(b); }
  o.push(0xc0);
  return Buffer.from(o);
}

scenario('fold-dup', '(review 1) a burst heard twice, another missed: one line, "burst 3 of 3 (2 heard)"', async () => {
  await ensureMock();
  const b0 = await monMax(K1ABC);
  const sock = net.createConnection({ host: '127.0.0.1', port: N3LO.port + 2 });
  sock.on('error', () => {});
  await new Promise((r) => { sock.once('connect', r); });
  try {
    for (const k of [1, 1, 3]) {
      sock.write(kissUi('ALL', 'N3LO', `Level test ${k}/3 from N3LO`));
      await sleep(1500);
    }
    await becomes(async () => (await levelLines(K1ABC, 'N3LO', b0)).some((l) => /burst 3 of 3/.test(l.text)), 5000);
    const ls = await levelLines(K1ABC, 'N3LO', b0);
    check(ls.length === 1 && /^Level test from N3LO: burst 3 of 3 \(2 heard\), S\/N /.test(ls[0].text), `one monitor line, "burst 3 of 3 (2 heard)": ${ls.map((l) => `"${l.text}"`).join(' | ') || 'none'}`);
  } finally { sock.destroy(); }
});

// ============================================================== refusals ==

scenario('refuse', 'linked: 409 "Not while linked to K1ABC. Disconnect first."; connecting: linkBusyText; no KISS: noKissText; nothing sent', async () => {
  await ensureMock();
  const t = tab(N3LO, 'tab-refuse');
  t.open();
  try {
    await waitFor(() => idle(N3LO) && idle(K1ABC), 15000, 'both idle');
    const i0 = kissIn.length;
    // Connecting: N3LO calls a station nobody hears.
    await api(N3LO, 'POST', '/api/connect', { callsign: 'W0NONE' });
    await waitFor(() => N3LO.state.session === 'connecting', 5000, 'calling');
    let r = await start(N3LO, t, 15);
    check(r.status === 409 && r.json && r.json.error === 'Link is connecting. Wait for it, or Cancel call.', `connecting: ${r.status} "${r.json && r.json.error}"`);
    await api(N3LO, 'POST', '/api/call/cancel', {});
    await waitFor(() => idle(N3LO), 15000, 'idle');
    // Linked.
    await api(N3LO, 'POST', '/api/connect', { callsign: 'K1ABC' });
    await waitFor(() => N3LO.state.session === 'connected', 15000, 'linked');
    r = await start(N3LO, t, 15);
    check(r.status === 409 && r.json && r.json.error === 'Not while linked to K1ABC. Disconnect first.', `linked: ${r.status} "${r.json && r.json.error}"`);
    await api(N3LO, 'POST', '/api/disconnect', {});
    await waitFor(() => idle(N3LO), 20000, 'idle');
    // No KISS port.
    mock.setKiss('N3LO', false);
    await waitFor(() => N3LO.state.kiss !== 'online', 5000, 'KISS gone');
    r = await start(N3LO, t, 15);
    check(r.status === 409 && r.json && r.json.error === 'Not available on VardeFM (no KISS port answering at 127.0.0.1:10202)', `no KISS: ${r.status} "${r.json && r.json.error}"`);
    mock.setKiss('N3LO', true);
    await waitFor(() => N3LO.state.kiss === 'online', 20000, 'KISS back');
    await sleep(500);
    check(testFrames('N3LO', i0).length === 0 && !N3LO.state.levelTest, `nothing sent (${testFrames('N3LO', i0).length} frames)`);
  } finally { await t.close(); }
});

// ================================================================= stops ==

scenario('stop', 'Stop after 2 frames: "Level test stopped (you clicked Stop): 2 of 4 sent.", no frame after', async () => {
  await ensureMock();
  const t = tab(K9XYZ, 'tab-stop');
  t.open();
  try {
    const i0 = kissIn.length;
    const l0 = K9XYZ.logs.length;
    await start(K9XYZ, t, 30);
    await waitFor(() => testFrames('K9XYZ', i0).length >= 2, 5000, '2 frames');
    const r = await stopTest(K9XYZ, t);
    check(r.status === 200, `Stop: ${r.status}`);
    const end = await waitEnd(K9XYZ, l0, 2000);
    check(end && end.text === 'Level test stopped (you clicked Stop): 2 of 4 sent.', `"${end ? end.text : 'no end line'}"`);
    await sleep(4500);
    check(testFrames('K9XYZ', i0).length === 2 && !K9XYZ.state.levelTest, `no frame after (${testFrames('K9XYZ', i0).length} frames)`);
  } finally { await t.close(); }
});

scenario('dialog', 'the starting tab closes its dialog: stopped, "(dialog closed)"', async () => {
  await ensureMock();
  const t = tab(K9XYZ, 'tab-dialog');
  t.open();
  const i0 = kissIn.length;
  const l0 = K9XYZ.logs.length;
  await start(K9XYZ, t, 30);
  await waitFor(() => testFrames('K9XYZ', i0).length >= 1, 3000, 'a frame');
  await t.close();
  const end = await waitEnd(K9XYZ, l0, 2000);
  check(end && end.text === 'Level test stopped (dialog closed): 1 of 4 sent.', `"${end ? end.text : 'no end line'}"`);
  await sleep(2500);
  check(testFrames('K9XYZ', i0).length === 1, `no frame after (${testFrames('K9XYZ', i0).length})`);
});

scenario('keepalive', 'the tab stops its keepalives: stopped 6-8 s later, "(dialog closed)"; another tab with the dialog open does not keep it going', async () => {
  await ensureMock();
  const t = tab(K9XYZ, 'tab-keep');
  const other = tab(K9XYZ, 'tab-other');
  t.open();
  other.open();
  try {
    const l0 = K9XYZ.logs.length;
    await start(K9XYZ, t, 60);
    await sleep(500);
    t.quiet();
    const q = Date.now();
    const end = await waitEnd(K9XYZ, l0, 12000);
    const after = Date.now() - q;
    check(end && /^Level test stopped \(dialog closed\): \d of 7 sent\.$/.test(end.text) && after >= 5000 && after <= 8500,
      `after ${after} ms: "${end ? end.text : 'no end line'}"`);
  } finally { t.quiet(); await other.close(); }
});

scenario('session', 'K1ABC connects to K9XYZ mid-run: stopped at once, "(link with K1ABC)"', async () => {
  await ensureMock();
  await waitFor(() => idle(K9XYZ) && idle(K1ABC), 20000, 'both idle');
  const t = tab(K9XYZ, 'tab-session');
  t.open();
  try {
    const i0 = kissIn.length;
    const l0 = K9XYZ.logs.length;
    await start(K9XYZ, t, 60);
    await waitFor(() => testFrames('K9XYZ', i0).length >= 1, 3000, 'a frame');
    await api(K1ABC, 'POST', '/api/connect', { callsign: 'K9XYZ' });
    await waitFor(() => K9XYZ.state.session !== 'idle', 15000, 'the link');
    const linkAt = Date.now();
    const end = await waitEnd(K9XYZ, l0, 3000);
    check(end && /^Level test stopped \(link with K1ABC\): \d of 7 sent\.$/.test(end.text) && Date.now() - linkAt < 1000, `"${end ? end.text : 'no end line'}"`);
    check(!K9XYZ.state.levelTest, 'state.levelTest null');
    await api(K1ABC, 'POST', '/api/disconnect', {});
    await waitFor(() => idle(K9XYZ) && idle(K1ABC), 20000, 'both idle').catch(() => null);
  } finally { await t.close(); }
});

scenario('offline', 'K9XYZ\'s modem connection replaced mid-run: stopped, "(modem offline)"', async () => {
  await ensureMock();
  await waitFor(() => idle(K9XYZ), 20000, 'idle');
  const t = tab(K9XYZ, 'tab-offline');
  t.open();
  try {
    const i0 = kissIn.length;
    const l0 = K9XYZ.logs.length;
    await start(K9XYZ, t, 60);
    await waitFor(() => testFrames('K9XYZ', i0).length >= 1, 3000, 'a frame');
    const intruder = net.createConnection({ host: '127.0.0.1', port: K9XYZ.port }); // mock-net: "command port replaced"
    intruder.on('error', () => {});
    await waitFor(() => K9XYZ.state.vara !== 'online', 5000, 'modem connection lost');
    const end = await waitEnd(K9XYZ, l0, 2000);
    check(end && /^Level test stopped \(modem offline\): \d of 7 sent\.$/.test(end.text), `"${end ? end.text : 'no end line'}"`);
    intruder.destroy();
    await waitFor(() => K9XYZ.state.vara === 'online' && K9XYZ.state.kiss === 'online', 25000, 'back online');
  } finally { await t.close(); }
});

scenario('busy', 'N3LO\'s channel busy for the whole run: each frame still handed over at its time; K1ABC gets all 4 once clear', async () => {
  await ensureMock();
  const t = tab(N3LO, 'tab-busy');
  t.open();
  try {
    const i0 = kissIn.length;
    const b0 = await monMax(K1ABC);
    const l0 = N3LO.logs.length;
    mock.setForcedBusy('N3LO', true);
    const at = Date.now();
    await start(N3LO, t, 30);
    await waitEnd(N3LO, l0, 6000);
    await sleep(200);
    const fr = testFrames('N3LO', i0);
    const late = fr.map((f, i) => f.at - at - i * 500);
    check(fr.length === 4 && late.every((d) => d >= -100 && d <= 400), `4 frames at 0 / 0.5 / 1 / 1.5 s while busy (late by ${late.join(', ')} ms)`);
    await sleep(1000);
    mock.setForcedBusy('N3LO', false);
    const got = await becomes(async () => (await levelLines(K1ABC, 'N3LO', b0)).some((l) => /^Level test from N3LO: burst 4 of 4/.test(l.text)), 8000);
    check(got, `once clear, K1ABC has burst 4 of 4: ${(await levelLines(K1ABC, 'N3LO', b0)).map((l) => `"${l.text}"`).join(' | ') || 'none'}`);
  } finally { mock.setForcedBusy('N3LO', false); await t.close(); }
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
  for (const st of procs) await stopOrtoo(st);
  if (mock) {
    fs.writeFileSync(path.join(workdir, 'mock-net.log'), `${mockLog.map((x) => x.l).join('\n')}\n`);
    mock.stop();
  }
  console.log('');
  for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name.padEnd(12)} ${r.title}  (${r.secs} s)`);
  const passed = results.filter((r) => r.ok).length;
  console.log(`\n${passed} passed, ${results.length - passed} failed (of ${results.length})${passed === results.length ? ' - ALL PASS' : ''}`);
  console.log(`logs: ${workdir}`);
  process.exit(passed === results.length ? 0 : 1);
})();
