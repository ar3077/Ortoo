// relay-air-test.js — multi-line Broadcast relayed by Ortoo stations on VardeFM,
// on mock-net with its air model on (config.air: sensing delay, busy hold,
// half duplex, collisions; tools/mock-net.js) and real air time.
//
//   node tools/relay-air-test.js [workdir] [--only name,name] [--seed n]
//
// One Ortoo per station (node -r tools/seed-random.js server.js, each with its
// own settings file and folders in workdir), driven through the HTTP API. The
// mock's clear-channel waits and each Ortoo's Math.random are seeded (--seed,
// default 1), so a run repeats; timing between processes can still move a
// near-tie either way.
//
// Stations (mock-net ports 9600-9650, KISS = +2; HTTP 3281-3284):
//   N3LO  W6ABC  K6XYZ  N3LO-5    Ortoo, Relay broadcasts on (the default)
//   K1AAA K1BBB                   no Ortoo: the test drives their command ports
//                                 (other traffic: a session W6ABC hears)
// Who hears whom is set per case:
//   one-via     N3LO - W6ABC - N3LO-5: 10 rounds of 5 distinct 77-character lines Via W6ABC
//   two-via     N3LO - W6ABC - K6XYZ - N3LO-5: 5 rounds of 5 lines Via W6ABC, K6XYZ
//   identical   one-via path, one round of 5 short lines (one burst) with "----" twice
//   faint-held  one-via path, and N3LO-5 hears N3LO faintly (3 dB); a K1AAA-K1BBB
//               session that W6ABC hears holds W6ABC's repeat for about 45 s
//   session-hold  one-via path (W6ABC also hears K6XYZ): W6ABC starts a session
//               with K6XYZ while it holds lines; a short one (6 s: all lines
//               repeated after it) and a long one (35 s: the lines held longer
//               than 30 s are dropped, the ones that arrive after it repeated)
// Reported per case: overlapping bursts, bursts lost (and why), lines missing at
// N3LO-5, lines shown there more than once.
//
// The originator's count ("Broadcast repeated by W6ABC: n of m packets", updated
// in place) is checked in every case: n is what it heard W6ABC repeat.
//
// check(ok, what, N) marks a check "expected to fail until commit N" (prints
// "xfail" / "XPASS", doesn't count against the suite). None are left.

'use strict';

const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');
const { startMockNet } = require('./mock-net');

const SERVER_JS = path.join(__dirname, '..', 'server.js');
const SEED_JS = path.join(__dirname, 'seed-random.js');
const LINE_BYTES = 77; // UI_MAX_INFO in server.js: one line = one packet

const args = process.argv.slice(2);
const argOf = (name) => { const i = args.indexOf(name); return i !== -1 ? args[i + 1] : null; };
const only = argOf('--only') ? argOf('--only').split(',') : null;
const SEED = Number(argOf('--seed') || 1);
const workdir = args.find((a, i) => !a.startsWith('--') && !['--only', '--seed'].includes(args[i - 1]))
  || fs.mkdtempSync(path.join(os.tmpdir(), 'ortoo-relay-air-test-'));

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

// ------------------------------------------------------------------- mock --

const ORTOOS = [
  { call: 'N3LO', port: 9600, http: 3281 },
  { call: 'W6ABC', port: 9610, http: 3282 },
  { call: 'K6XYZ', port: 9620, http: 3283 },
  { call: 'N3LO-5', port: 9630, http: 3284 },
];
const [A, D1, D2, B] = ORTOOS;
const OTHERS = [{ call: 'K1AAA', port: 9640 }, { call: 'K1BBB', port: 9650 }];
const ALL_CALLS = [...ORTOOS, ...OTHERS].map((s) => s.call);
const FAINT_DB = 3;

const mockLog = [];
const mock = startMockNet({
  control: 0,
  rate: 4000,
  airScale: 1,
  seed: SEED,
  air: { senseMs: 150, holdMs: 150, halfDuplex: true, collide: true },
  stations: Object.fromEntries([...ORTOOS, ...OTHERS].map((s) => [s.call, s.port])),
  hear: [],
  snr: { 'N3LO|N3LO-5': FAINT_DB },
}, { quiet: true });
mock.events.on('log', (l) => mockLog.push(l));
const bursts = [];  // { from, to, lost, start, at, frames }
const losses = [];  // { from, at, why, t }
let lastAirAt = 0;
mock.events.on('log', (l) => { if (/ BURST /.test(l)) lastAirAt = Date.now(); });
mock.events.on('burst', (b) => { bursts.push({ ...b, at: Date.now() }); lastAirAt = Date.now(); });
mock.events.on('burstlost', (e) => losses.push({ ...e, t: Date.now() }));

// Exactly these pairs hear each other; every other pair doesn't.
function topology(pairs) {
  const want = new Set(pairs.map((p) => [...p].sort().join('|')));
  for (let i = 0; i < ALL_CALLS.length; i++) {
    for (let j = i + 1; j < ALL_CALLS.length; j++) {
      mock.setHear(ALL_CALLS[i], ALL_CALLS[j], want.has([ALL_CALLS[i], ALL_CALLS[j]].sort().join('|')));
    }
  }
}

// A raw command-port client (K1AAA / K1BBB).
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

// ------------------------------------------------------------------ Ortoo --

let finished = false;

function startOrtoo(st) {
  st.dir = path.join(workdir, st.call);
  st.files = path.join(st.dir, 'files');
  fs.mkdirSync(st.files, { recursive: true });
  st.settingsPath = path.join(st.dir, 'settings.json');
  fs.writeFileSync(st.settingsPath, JSON.stringify({
    callsign: st.call, varaHost: '127.0.0.1', varaCmdPort: st.port, varaDataPort: st.port + 1,
    httpPort: st.http, listen: true, modem: 'auto', saveLog: false, autoDisconnectAfterFile: false,
    downloadDir: st.files, relayFiles: false, relayBroadcasts: true,
    kissHost: '127.0.0.1', kissPort: st.port + 2, // never 8100
  }, null, 2));
  st.logs = [];
  st.state = null;
  const outFile = fs.openSync(path.join(st.dir, 'server.out'), 'a');
  st.proc = spawn(process.execPath, ['-r', SEED_JS, SERVER_JS], {
    env: { ...process.env, ORTOO_SETTINGS: st.settingsPath, PORT: String(st.http), ORTOO_RANDOM_SEED: `${SEED}:${st.call}` },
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
        if (ev[1] === 'init') { st.state = d.state; st.logs = d.log.slice(); }
        if (ev[1] === 'state') st.state = d;
        if (ev[1] === 'log') st.logs.push({ ...d, t: Date.now() });
        if (ev[1] === 'logupdate') { const l = st.logs.find((x) => x.id === d.id); if (l) Object.assign(l, d, { updatedAt: Date.now() }); }
      }
    });
    res.on('end', retry);
    res.on('error', retry);
  });
  req.on('error', retry);
}

function api(st, method, p, body) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const req = http.request({
      host: '127.0.0.1', port: st.http, path: p, method,
      headers: data ? { 'Content-Length': data.length, 'Content-Type': 'application/json' } : {},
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

let ortoosUp = false;
async function ensureOrtoos() {
  if (ortoosUp) return;
  ortoosUp = true;
  for (const st of ORTOOS) startOrtoo(st);
  await waitFor(() => ORTOOS.every((s) => s.state && s.state.vara === 'online' && s.state.modem && s.state.kiss === 'online'), 30000, 'all Ortoo servers online with KISS');
}

// ----------------------------------------------------------------- checks --

const results = [];
const table = [];   // per case: { name, rounds, lines, overlaps, lost, missing, dups, order }
let checks = [];
const check = (ok, what, xfail) => {
  checks.push({ ok: !!ok, what, xfail: xfail || null });
  const tag = ok ? (xfail ? 'XPASS' : 'ok   ') : (xfail ? 'xfail' : 'FAIL ');
  out(`   ${tag} ${what}${xfail ? `  [expected to fail until commit ${xfail}]` : ''}`);
};

const scenarios = [];
const scenario = (name, title, fn) => scenarios.push({ name, title, fn });

// A 77-byte line, distinct per case / round / line.
const FILL = ' the quick brown fox jumps over the lazy dog 0123456789 ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const longLine = (tag, round, i) => `${tag} r${String(round).padStart(2, '0')} line ${i}:${FILL}`.slice(0, LINE_BYTES);

const rxAt = (st, since) => st.logs.filter((l) => l.kind === 'rx' && l.t >= since);

// Waits until nothing has been on the air for `quietMs` (all repeats done).
async function airQuiet(since, quietMs, maxMs) {
  await waitFor(() => Date.now() - since > 5000 && Date.now() - Math.max(lastAirAt, since) > quietMs, maxMs, `the air to be quiet for ${quietMs / 1000} s`);
}

// Burst pairs that overlapped in time, since index b0 (each pair once).
function overlapsSince(b0) {
  const bs = bursts.slice(b0).filter((b) => b.start);
  let n = 0;
  for (let i = 0; i < bs.length; i++) for (let j = i + 1; j < bs.length; j++) {
    if (bs[i].from !== bs[j].from && bs[i].start < bs[j].at && bs[j].start < bs[i].at) n++;
  }
  return n;
}

// How long after `before`'s last burst ended `after`'s first burst started, in ms
// (negative: they were interleaved), or null if either sent nothing.
function gapAfter(r, before, after) {
  const bs = bursts.slice(r.b0, r.b1);
  const starts = bs.filter((b) => b.from === after).map((b) => b.start);
  const ends = bs.filter((b) => b.from === before).map((b) => b.at);
  return starts.length && ends.length ? Math.min(...starts) - Math.max(...ends) : null;
}
function gapCheck(rounds, before, after) {
  const gaps = rounds.map((r) => gapAfter(r, before, after));
  check(gaps.every((g) => g !== null && g >= 2000),
    `${after}'s first repeat started at least 2 s after ${before}'s last burst ended, every round (gaps ${gaps.map((g) => (g === null ? '-' : (g / 1000).toFixed(1))).join(', ')} s)`);
}

// One broadcast and what N3LO-5 made of it.
async function round({ lines, vias, hold }) {
  const since = Date.now();
  const b0 = bursts.length;
  const l0 = losses.length;
  const r = await api(A, 'POST', '/api/broadcast', { text: lines.join('\n'), via1: vias[0] || '', via2: vias[1] || '' });
  check(r.status === 200 && r.json.packets === lines.length, `N3LO: ${lines.length} lines via ${vias.join(', ')} -> ${r.status} ${r.json && (r.json.error || `${r.json.packets} packets`)}`);
  if (hold) await hold(); // held repeats go out after it: quiet is counted from its end
  await airQuiet(Date.now(), 8000, 180000);
  const shown = rxAt(B, since).filter((l) => lines.includes(l.text)).map((l) => l.text);
  const counts = new Map(lines.map((t) => [t, 0]));
  for (const t of shown) counts.set(t, counts.get(t) + 1);
  // Lines that appear more than once in the broadcast itself must be shown that often.
  const wanted = new Map();
  for (const t of lines) wanted.set(t, (wanted.get(t) || 0) + 1);
  const missing = [...wanted].reduce((n, [t, w]) => n + Math.max(0, w - counts.get(t)), 0);
  const dups = [...wanted].reduce((n, [t, w]) => n + Math.max(0, counts.get(t) - w), 0);
  const firstShown = [];
  for (const t of shown) if (!firstShown.includes(t)) firstShown.push(t);
  const order = JSON.stringify(firstShown) === JSON.stringify([...new Set(lines)].filter((t) => firstShown.includes(t)));
  const lost = losses.slice(l0);
  const countLines = A.logs.filter((l) => l.kind === 'sys' && l.t >= since && /^Broadcast repeated by /.test(l.text)).map((l) => l.text);
  const overlaps = overlapsSince(b0);
  out(`     round: ${bursts.slice(b0).length} bursts (${bursts.slice(b0).map((b) => `${b.from}:${b.frames.length}`).join(' ')}), ${overlaps} overlapping, `
    + `${lost.length} lost (${lost.map((x) => `${x.from}->${x.at} ${x.why}`).join('; ') || 'none'}); N3LO-5: ${missing} missing, ${dups} shown twice${order ? '' : ', OUT OF ORDER'}`);
  out(`     N3LO: ${JSON.stringify(countLines)}`);
  return { since, b0, b1: bursts.length, lines, shown, missing, dups, order, overlaps, lost, counts: countLines };
}

function summarize(name, rounds) {
  const sum = (k) => rounds.reduce((n, r) => n + r[k], 0);
  const lost = rounds.flatMap((r) => r.lost);
  const why = {};
  for (const l of lost) { const k = `${l.from}->${l.at} ${/collision/.test(l.why) ? 'collision' : 'half duplex'}`; why[k] = (why[k] || 0) + 1; }
  const row = {
    name, rounds: rounds.length,
    overlaps: sum('overlaps'), lost: lost.length, lostWhy: Object.entries(why).map(([k, v]) => `${k} ×${v}`).join(', ') || '-',
    missing: sum('missing'), dups: sum('dups'), outOfOrder: rounds.filter((r) => !r.order).length,
    linesSent: rounds.reduce((n, r) => n + r.lines.length, 0),
  };
  table.push(row);
  return row;
}

// --------------------------------------------------------------- scenarios --

const ONE_VIA = [[A.call, D1.call], [D1.call, B.call]];

// The originator's count lines for each round are exactly `want` (one per digipeater it heard).
function countCheck(rounds, want) {
  const got = rounds.map((r) => JSON.stringify(r.counts));
  check(got.every((g) => g === JSON.stringify(want)), `N3LO shows ${JSON.stringify(want)} after every round (${[...new Set(got)].join(' / ')})`);
}

scenario('one-via', 'N3LO -> W6ABC -> N3LO-5: 10 rounds of 5 distinct 77-character lines', async () => {
  await ensureOrtoos();
  topology(ONE_VIA);
  check(longLine('1V', 1, 1).length === LINE_BYTES, `each line is ${LINE_BYTES} bytes (one packet, 2 per level-0 burst)`);
  const rounds = [];
  for (let n = 1; n <= 10; n++) {
    out(`   round ${n}/10`);
    rounds.push(await round({ lines: [1, 2, 3, 4, 5].map((i) => longLine('1V', n, i)), vias: [D1.call] }));
  }
  const row = summarize('one-via', rounds);
  countCheck(rounds, ['Broadcast repeated by W6ABC: 5 of 5 packets']);
  check(row.overlaps === 0, `no overlapping bursts (${row.overlaps}; lost: ${row.lostWhy})`);
  check(row.missing === 0 && row.dups === 0 && row.outOfOrder === 0,
    `N3LO-5 shows all ${row.linesSent} lines once, in order (${row.missing} missing, ${row.dups} twice, ${row.outOfOrder} rounds out of order)`);
  gapCheck(rounds, A.call, D1.call);
});

scenario('two-via', 'N3LO -> W6ABC -> K6XYZ -> N3LO-5 (each hears only its neighbours): 5 rounds of 5 lines', async () => {
  await ensureOrtoos();
  topology([[A.call, D1.call], [D1.call, D2.call], [D2.call, B.call]]);
  const rounds = [];
  for (let n = 1; n <= 5; n++) {
    out(`   round ${n}/5`);
    rounds.push(await round({ lines: [1, 2, 3, 4, 5].map((i) => longLine('2V', n, i)), vias: [D1.call, D2.call] }));
  }
  const row = summarize('two-via', rounds);
  countCheck(rounds, ['Broadcast repeated by W6ABC: 5 of 5 packets']); // N3LO doesn't hear K6XYZ
  check(rounds.every((r) => rxAt(B, r.since).filter((l) => r.lines.includes(l.text)).every((l) => JSON.stringify(l.digis) === JSON.stringify([D1.call, D2.call]))),
    'what N3LO-5 shows came via W6ABC, K6XYZ');
  check(row.overlaps === 0, `no overlapping bursts (${row.overlaps}; lost: ${row.lostWhy})`);
  check(row.missing === 0 && row.dups === 0 && row.outOfOrder === 0,
    `N3LO-5 shows all ${row.linesSent} lines once, in order (${row.missing} missing, ${row.dups} twice, ${row.outOfOrder} rounds out of order)`);
  gapCheck(rounds, A.call, D1.call);
  gapCheck(rounds, D1.call, D2.call);
});

scenario('identical', 'one round with "----" twice (5 short lines, one burst each way): both shown at N3LO-5', async () => {
  await ensureOrtoos();
  topology(ONE_VIA);
  const lines = ['Net report from N3LO', '----', 'Two new members this week', '----', '73 de N3LO'];
  const r = await round({ lines, vias: [D1.call] });
  summarize('identical', [r]);
  const fromA = bursts.slice(r.b0).filter((b) => b.from === A.call).flatMap((b) => b.frames);
  const fromD1 = bursts.slice(r.b0).filter((b) => b.from === D1.call).flatMap((b) => b.frames);
  check(fromA.filter((f) => /: ----$/.test(f.text)).length === 2, `N3LO sent "----" twice (${fromA.length} frames in ${bursts.slice(r.b0).filter((b) => b.from === A.call).length} burst(s))`);
  check(r.overlaps === 0, 'nothing overlapped (one burst each way), so only the dedupe is tested here');
  check(fromD1.filter((f) => /: ----$/.test(f.text)).length === 2, `W6ABC repeated "----" twice (${fromD1.filter((f) => /: ----$/.test(f.text)).length})`);
  check(r.missing === 0 && r.dups === 0 && JSON.stringify(r.shown) === JSON.stringify(lines), `N3LO-5 shows all 5 lines in order, "----" twice (shown: ${JSON.stringify(r.shown)})`);
  const atD1 = rxAt(D1, r.since).filter((l) => lines.includes(l.text)).map((l) => l.text);
  check(JSON.stringify(atD1) === JSON.stringify(lines), `W6ABC shows them the same way (${atD1.length} lines)`);
  countCheck([r], ['Broadcast repeated by W6ABC: 5 of 5 packets']);
});

scenario('faint-held', 'N3LO-5 also hears N3LO faintly; W6ABC\'s repeat held about 45 s by a session it hears', async () => {
  await ensureOrtoos();
  topology([...ONE_VIA, [A.call, B.call], [D1.call, 'K1AAA'], ['K1AAA', 'K1BBB']]);
  const [ca, cb] = [await cmdClient(OTHERS[0]), await cmdClient(OTHERS[1])];
  cb.send('MYCALL K1BBB'); cb.send('LISTEN ON');
  ca.send('MYCALL K1AAA');
  await sleep(300);
  ca.send('CONNECT K1AAA K1BBB');
  await waitFor(() => ca.lines.some((l) => /^CONNECTED/.test(l)), 5000, 'the K1AAA-K1BBB session');
  await waitFor(() => D1.state && D1.state.busy, 3000, 'W6ABC to report the channel busy');
  check(true, 'K1AAA-K1BBB session up; W6ABC hears it (busy)');
  const lines = [1, 2, 3, 4, 5].map((i) => longLine('FH', 1, i));
  let downAt = 0;
  const r = await round({
    lines, vias: [D1.call],
    hold: async () => {
      await sleep(45000);
      ca.send('DISCONNECT');
      await waitFor(() => ca.lines.some((l) => l === 'DISCONNECTED'), 15000, 'the session to end');
      downAt = Date.now();
    },
  });
  summarize('faint-held', [r]);
  countCheck([r], ['Broadcast repeated by W6ABC: 5 of 5 packets']);
  const firstDirect = rxAt(B, r.since).find((l) => lines.includes(l.text));
  const relayed = bursts.slice(r.b0).filter((b) => b.from === D1.call && b.to.includes(B.call));
  const lateBy = firstDirect && relayed.length ? Math.round((relayed[0].at - firstDirect.t) / 1000) : null;
  check(lines.every((t) => r.shown.includes(t)), 'N3LO-5 shows all 5 lines (the direct copies)');
  check(relayed.length > 0 && relayed[0].start >= downAt - 1000, `W6ABC's repeat went out only after the session ended, ${lateBy} s after N3LO-5 showed the first direct copy`);
  check(r.dups === 0 && r.order, `no line shown twice at N3LO-5, in order (${r.dups} shown twice; the relayed copies came ${lateBy} s later, a relayed copy is dropped for 120 s)`);
  [ca, cb].forEach((c) => c.close());
});

const debugLog = (st) => { try { return fs.readFileSync(path.join(st.dir, 'ortoo-debug.log'), 'utf8'); } catch { return ''; } };
const kissFromSince = [];
mock.events.on('kiss', (k) => kissFromSince.push({ ...k, at: Date.now() }));

scenario('session-hold', 'W6ABC starts a session while it holds lines: held, then repeated after it (6 s) or dropped past 30 s (35 s)', async () => {
  await ensureOrtoos();
  topology([...ONE_VIA, [D1.call, D2.call]]);
  const rounds = [];
  for (const [tag, ms] of [['SH', 6000], ['SL', 35000]]) {
    const lines = [1, 2, 3, 4, 5].map((i) => longLine(tag, 1, i));
    let up = 0;
    let down = 0;
    const r = await round({
      lines, vias: [D1.call],
      hold: async () => {
        await waitFor(() => D1.logs.some((l) => l.kind === 'rx' && l.text === lines[0]), 15000, 'W6ABC to show line 1');
        const c = await api(D1, 'POST', '/api/connect', { callsign: D2.call });
        check(c.status === 200, `W6ABC holds line 1 and calls K6XYZ -> ${c.status}`);
        await waitFor(() => D1.state.session === 'connected', 10000, 'W6ABC-K6XYZ session');
        up = Date.now();
        await sleep(ms);
        await api(D1, 'POST', '/api/disconnect', {});
        await waitFor(() => D1.state.session === 'idle' && D2.state.session === 'idle', 15000, 'the session to end');
        down = Date.now();
      },
    });
    rounds.push(r);
    const during = kissFromSince.filter((k) => k.from === D1.call && k.at >= up && k.at <= down).length;
    const reps = bursts.slice(r.b0).filter((b) => b.from === D1.call);
    check(during === 0 && !reps.some((b) => b.start < down), `${ms / 1000} s session: W6ABC wrote nothing to its KISS port during it (${during}), and sent no repeat before it ended`);
    const firstRep = reps.length ? Math.min(...reps.map((b) => b.start)) : null;
    check(firstRep !== null && firstRep - down >= 2000, `its first repeat started ${firstRep === null ? '-' : ((firstRep - down) / 1000).toFixed(1)} s after the session ended (at least 2 s)`);
    gapCheck([r], A.call, D1.call);
    if (ms < 30000) {
      check(r.missing === 0 && r.dups === 0 && r.order, `N3LO-5 shows all 5 lines once, in order (${r.missing} missing, ${r.dups} twice)`);
      countCheck([r], ['Broadcast repeated by W6ABC: 5 of 5 packets']);
    } else {
      const dropped = (debugLog(D1).match(new RegExp(`relay: dropped N3LO>ALL,W6ABC "${tag} r01 line \\d[^"]*": held \\d+ s \\(by a session(?: or repeats)?\\), more than 30 s`, 'g')) || []).length;
      const relayed = reps.flatMap((b) => b.frames.map((f) => f.text.replace(/^[^:]*: /, '')));
      check(dropped >= 1 && relayed.length === 5 - dropped && relayed.every((t) => lines.slice(dropped).includes(t)),
        `the ${dropped} line(s) held more than 30 s were dropped (W6ABC debug), the ${relayed.length} that came after the session were repeated`);
      check(r.dups === 0 && r.order && r.missing === dropped, `N3LO-5 shows the repeated ones once, in order (${r.missing} missing = the dropped ones)`);
      countCheck([r], [`Broadcast repeated by W6ABC: ${5 - dropped} of 5 packets`]);
      const line = A.logs.find((l) => r.counts.length && l.text === r.counts[0]);
      check(line && line.updatedAt, 'that line was updated in place as the copies came in (one line, not one per copy)');
    }
  }
  summarize('session-hold', rounds);
});

// ------------------------------------------------------------------- run --

(async () => {
  out(`workdir ${workdir}, seed ${SEED}`);
  for (const sc of scenarios) {
    if (only && !only.includes(sc.name)) continue;
    out(`--- ${sc.name}: ${sc.title}`);
    checks = [];
    const s0 = Date.now();
    try {
      await sc.fn();
    } catch (err) {
      checks.push({ ok: false, what: `error: ${err.message}` });
      out(`   FAIL  error: ${err.message}`);
    }
    const hard = checks.filter((c) => !c.xfail);
    const xfails = checks.filter((c) => c.xfail && !c.ok).length;
    const xpass = checks.filter((c) => c.xfail && c.ok).length;
    results.push({ name: sc.name, title: sc.title, ok: hard.length > 0 && hard.every((c) => c.ok), xfails, xpass, secs: Math.round((Date.now() - s0) / 1000) });
  }
  finished = true;
  for (const st of ORTOOS) if (st.proc) st.proc.kill();
  await sleep(500);
  fs.writeFileSync(path.join(workdir, 'mock-net.log'), `${mockLog.join('\n')}\n`);
  mock.stop();
  console.log('');
  console.log('case         rounds  lines  overlapping  bursts lost (why)                                   missing  shown twice  out of order');
  for (const t of table) {
    console.log(`${t.name.padEnd(12)} ${String(t.rounds).padStart(6)} ${String(t.linesSent).padStart(6)} ${String(t.overlaps).padStart(12)}  ${`${t.lost}: ${t.lostWhy}`.padEnd(50)} ${String(t.missing).padStart(8)} ${String(t.dups).padStart(12)} ${String(t.outOfOrder).padStart(13)}`);
  }
  console.log('');
  for (const r of results) {
    const extra = [r.xfails ? `${r.xfails} expected failure(s)` : '', r.xpass ? `${r.xpass} XPASS` : ''].filter(Boolean).join(', ');
    console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name.padEnd(12)} ${r.title}  (${r.secs} s)${extra ? `  [${extra}]` : ''}`);
  }
  const passed = results.filter((r) => r.ok).length;
  console.log(`\n${passed} passed, ${results.length - passed} failed (of ${results.length})${passed === results.length ? ' - ALL PASS' : ''}`);
  console.log(`logs: ${workdir}`);
  process.exit(passed === results.length ? 0 : 1);
})();
