// digiact-test.js - a digipeater's repeats shown, and the station asks before sending on top of
// them (digi-indicator-proposal, design 1b: the running modem's log "rpt" lines; 12-13 on air:
// N3LO-7 repeated a whole Go Box -> N3LO-5 session and its page showed nothing).
//
//   node tools/digiact-test.js [workdir] [--only name,name]
//
// mock-net (stations 10300-10340) with Ortoo servers on HTTP 3551-3555; scratch ports and data
// folders only: your settings.json, %LOCALAPPDATA%\Ortoo and its logs are never touched. Each
// digipeater station has run.json naming a live modem pid (this test's) with digi on, and a
// logs\modem-*.txt the test appends lines to, as run-modem.ps1 writes them ("HH:mm:ss.fffZ " and
// the modem's line). ORTOO_MODEM_LOG_MS=300, ORTOO_DIGI_QUIET_MS=3000, TZ America/Los_Angeles.
//   N3LO-7   digi on (the 12-13 station)
//   W7LNG    digi on, ORTOO_DIGI_QUIET_MS=120000 (the "1 min" end line, ended by a modem change)
//   W7QUI    digi on, a log with no tx/rpt lines (a modem run with --quiet)
//   N0DIG    run.json digi off
//   K1ABC    a plain station
//
// Part 1, detection:
//   fork-format   the fork's Report::log_line at the tag the installer ships (git show, read only,
//                 when the fork is next to this repo) still writes "rpt" / "tx " and "air <s> s" as
//                 the lines below; its radio.rs prints them unless --quiet
//   idle-repeat   the 12-13 line ("16:11:37.173Z  1554.17s rpt ConnectReq BPSK 1/2 ... air 1.99 s",
//                 the time made now) and a PTT pair: ONE "Repeating for other stations (digipeater)",
//                 state.digiActive count 1; 5 more: no second line, count 6
//   ended         3 s with no rpt line: "Repeating ended: 6 repeats over <s> s" (from the lines'
//                 times and the last one's air), digiActive null
//   own-tx        "tx " lines (our own bursts) and their PTT pairs: nothing
//   old-lines     the 12-13 line as it was (16:11:37Z) and a line 10 s old: nothing
//   long          W7LNG: a line 65 s old and one now: the start line; run.json names another modem:
//                 "Repeating ended: 2 repeats over 1 min 9 s" at once
//   no-digi       N0DIG: rpt lines: nothing, no debug line about repeats
//   quiet-modem   W7QUI: PTT pairs, no tx/rpt lines: ONE debug line (--quiet?), no digiActive
//   cross-check   N3LO-7: a PTT ON with no line within 3 s: a debug line; a "tx " line with nothing
//                 of ours going: a debug line
//
// Prints PASS/FAIL per scenario; exits 0 only if all pass.

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn, spawnSync } = require('child_process');
const { startMockNet } = require('./mock-net');

const REPO = path.join(__dirname, '..');
const SERVER_JS = path.join(REPO, 'server.js');
const args = process.argv.slice(2);
const onlyArg = args.indexOf('--only');
const only = onlyArg !== -1 ? args[onlyArg + 1].split(',') : null;
const workdir = args.find((a, i) => !a.startsWith('--') && args[i - 1] !== '--only')
  || fs.mkdtempSync(path.join(os.tmpdir(), 'ortoo-digiact-test-'));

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

const results = [];
let checks = [];
const check = (ok, what) => { checks.push({ ok: !!ok, what }); out(`   ${ok ? 'ok  ' : 'FAIL'} ${what}`); };
const scenarios = [];
const scenario = (name, title, fn) => scenarios.push({ name, title, fn });

const TEST_TZ = 'America/Los_Angeles';
const START_LINE = 'Repeating for other stations (digipeater)';
const ENDED_RE = /^Repeating ended: (\d+) repeats? over (?:(\d+) min )?(\d+) s$/;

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
    httpPort: st.http, listen: true, modem: 'auto', saveLog: false, autoDisconnectAfterFile: false,
    downloadDir: st.files, kissHost: '127.0.0.1', kissPort: st.port + 2, // never 8100
  }, null, 2));
  if (st.run) writeRun(st, st.run);
  if (st.logName) st.log = newLog(st, st.logName);
  st.logs = [];
  st.state = null;
  const outFile = fs.openSync(path.join(st.dir, 'server.out'), 'a');
  st.proc = spawn(process.execPath, [SERVER_JS], {
    env: { ...process.env, ORTOO_SETTINGS: st.settingsPath, PORT: String(st.http), ORTOO_MODEM_LOG_MS: '300', ORTOO_DIGI_QUIET_MS: '3000', TZ: TEST_TZ, ...(st.env || {}) },
    stdio: ['ignore', outFile, outFile],
    windowsHide: true,
  });
  procs.push(st);
  st.watching = true;
  watch(st);
}
function writeRun(st, run) { fs.writeFileSync(path.join(st.dir, 'run.json'), JSON.stringify(run, null, 2)); }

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
      headers: { ...(data ? { 'Content-Length': data.length } : {}), 'Content-Type': 'application/json', ...headers },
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
const sysLines = (st, re) => st.logs.filter((l) => l.kind === 'sys' && re.test(l.text));
const startLines = (st) => sysLines(st, /^Repeating for other stations/);
const endLines = (st) => sysLines(st, /^Repeating ended/);

// --------------------------------------------------------- the modem log --
// Lines as run-modem.ps1 writes them: "HH:mm:ss.fffZ " + the modem's line. The modem's burst line
// (vardefm-engine engine.rs Report::log_line): "{time_s:8.2}s {rpt|tx } {kind:<10} {level:<9} cw
// {ncw:>2} {bytes:>5} B (resent {:>4}) retry {} air {air_s:.2} s".
const utcStamp = (ms) => `${new Date(ms).toISOString().slice(11, 23)}Z`;
let engineT = 1554.17;
function burstLine(at, verb, kind, air, level = 'QPSK 1/2') {
  engineT += 3.1;
  return `${utcStamp(at)} ${engineT.toFixed(2).padStart(8)}s ${verb === 'rpt' ? 'rpt' : 'tx '} ${kind.padEnd(10)} ${level.padEnd(9)} cw  1   120 B (resent    0) retry 0 air ${air.toFixed(2)} s`;
}
// The 12-13 N3LO-7 line as the operator copied it ("..." is theirs: the middle of the line).
const REAL_1213 = '16:11:37.173Z  1554.17s rpt ConnectReq BPSK 1/2 ... air 1.99 s';
const real1213At = (ms) => `${utcStamp(ms)}${REAL_1213.slice(13)}`;

const RUN_PID = process.pid; // a live pid: run.json's modem "runs" while this test does
const digiRun = (call, pid = RUN_PID) => ({ modem: { pid }, station: { mode: 'narrow', txDelay: 0.25, digi: true, digiCall: call } });
function newLog(st, name) {
  fs.mkdirSync(path.join(st.dir, 'logs'), { recursive: true });
  const f = path.join(st.dir, 'logs', name);
  fs.writeFileSync(f, [
    `--- Ortoo modem log, 2026-12-13 08:10:00 -08:00 (times below in UTC): vardefm.exe modem --digi ${st.call}`,
    `${utcStamp(Date.now() - 60000)} VardeFM narrow mode`,
    `${utcStamp(Date.now() - 60000)}   digi     : repeating for ${st.call}`,
    '',
  ].join('\r\n'));
  return f;
}
const append = (f, lines) => fs.appendFileSync(f, `${lines.join('\r\n')}\r\n`);

// One burst as the modem keys it and logs it: PTT ON, the log line, PTT OFF after onMs.
async function burst(st, line, onMs = 250) {
  mock.setPtt(st.call, true);
  append(st.log, [line]);
  await sleep(onMs);
  mock.setPtt(st.call, false);
}

// ============================================================ the stations ==

const N3LO7 = { call: 'N3LO-7', port: 10300, http: 3551, run: digiRun('N3LO-7'), logName: 'modem-20261213-081000.txt' };
const W7LNG = { call: 'W7LNG', port: 10310, http: 3552, run: digiRun('W7LNG'), logName: 'modem-20261213-081000.txt', env: { ORTOO_DIGI_QUIET_MS: '120000' } };
const W7QUI = { call: 'W7QUI', port: 10320, http: 3553, run: digiRun('W7QUI'), logName: 'modem-20261213-081000.txt' };
const N0DIG = { call: 'N0DIG', port: 10330, http: 3554, run: { modem: { pid: RUN_PID }, station: { mode: 'narrow', txDelay: 0.25, digi: false } }, logName: 'modem-20261213-081000.txt' };
const K1ABC = { call: 'K1ABC', port: 10340, http: 3555 };
const ALL = [N3LO7, W7LNG, W7QUI, N0DIG, K1ABC];

let mock = null;
const mockLog = [];
async function ensureMock() {
  if (mock) return;
  mock = startMockNet({
    control: 0, rate: 4000, airScale: 0.25,
    stations: Object.fromEntries(ALL.map((s) => [s.call, s.port])),
    hear: [['N3LO-7', 'K1ABC']],
    versions: Object.fromEntries(ALL.map((s) => [s.call, 'VardeFM 0.3.2-ortoo.6'])),
  }, { quiet: true });
  mock.events.on('log', (l) => mockLog.push({ at: Date.now(), l }));
  for (const st of ALL) startOrtoo(st);
  await waitFor(() => ALL.every((s) => s.state && s.state.vara === 'online'), 30000, 'Ortoo servers online');
  await waitFor(() => [N3LO7, W7LNG, W7QUI].every((s) => s.state.digi === s.call), 8000, 'state.digi on the digipeaters');
  await sleep(1000);
}

// ============================================================ Part 1 ==

scenario('fork-format', 'the fork still logs "rpt" / "tx " bursts as these lines (Report::log_line), and prints them unless --quiet', async () => {
  const ps = fs.readFileSync(path.join(REPO, 'installer', 'build-installer.ps1'), 'utf8');
  const ver = /\$VardefmVersion = '([^']+)'/.exec(ps)[1];
  const fork = path.join(REPO, '..', 'vardeFM');
  if (!fs.existsSync(path.join(fork, '.git'))) { check(true, `no fork at ${fork}: the lines as written here (the 12-13 line: "${REAL_1213}")`); return; }
  const show = (p) => spawnSync('git', ['--no-optional-locks', '-C', fork, 'show', `v${ver}:${p}`], { encoding: 'utf8' });
  const eng = show('crates/vardefm-engine/src/engine.rs');
  check(eng.status === 0, `git show v${ver}:crates/vardefm-engine/src/engine.rs`);
  check(eng.stdout.includes('"{time_s:8.2}s {} {:<10} {:<9} cw {:>2} {:>5} B (resent {:>4}) retry {} air {air_s:.2} s"')
    && eng.stdout.includes('if *repeat { "rpt" } else { "tx " }'), `v${ver}: Report::log_line writes "{time_s:8.2}s rpt|tx  {kind:<10} ... air {air_s:.2} s"`);
  const radio = show('crates/vardefm-tnc/src/radio.rs');
  check(radio.status === 0 && /if cfg\.verbose \|\| l\.contains\("failed"\) \|\| l\.contains\("watchdog"\) \{\s*println!\("\{l\}"\);/.test(radio.stdout), `v${ver}: radio.rs prints the engine's lines when verbose`);
  const cli = show('crates/vardefm-cli/src/main.rs');
  check(cli.status === 0 && /verbose: !quiet,/.test(cli.stdout), `v${ver}: verbose unless --quiet`);
  const sample = burstLine(Date.now(), 'rpt', 'Data', 4.25);
  check(/^\d\d:\d\d:\d\d\.\d{3}Z {1,}\d+\.\d\ds rpt Data {7}QPSK 1\/2 {2}cw {2}1 {3}120 B \(resent {4}0\) retry 0 air 4\.25 s$/.test(sample), `the test's line: "${sample}"`);
});

scenario('idle-repeat', 'the 12-13 line (time now) and a PTT pair: one start line, digiActive count 1; 5 more: no second line, count 6', async () => {
  await ensureMock();
  const st = N3LO7;
  check(!st.state.digiActive && !startLines(st).length, `before: nothing (digiActive ${JSON.stringify(st.state.digiActive)})`);
  st.firstAt = Date.now();
  await burst(st, real1213At(st.firstAt));
  await waitFor(() => st.state.digiActive, 3000, 'digiActive').catch(() => null);
  await sleep(200);
  const ls = startLines(st);
  check(ls.length === 1 && ls[0].text === START_LINE, `one line: ${ls.map((l) => `"${l.text}"`).join(' | ') || 'none'}`);
  check(st.state.digiActive && st.state.digiActive.count === 1, `state.digiActive ${JSON.stringify(st.state.digiActive)}`);
  for (let i = 0; i < 5; i++) {
    await sleep(250);
    st.lastAt = Date.now();
    st.lastAir = i === 4 ? 4.25 : 0.85;
    await burst(st, burstLine(st.lastAt, 'rpt', i % 2 ? 'Ack' : 'Data', st.lastAir));
  }
  await waitFor(() => st.state.digiActive && st.state.digiActive.count === 6, 3000, 'count 6').catch(() => null);
  check(startLines(st).length === 1, `still one start line (${startLines(st).length})`);
  check(st.state.digiActive && st.state.digiActive.count === 6, `count 6: ${JSON.stringify(st.state.digiActive)}`);
});

scenario('ended', '3 s with no rpt line: "Repeating ended: 6 repeats over <s> s", digiActive null', async () => {
  await ensureMock();
  const st = N3LO7;
  await waitFor(() => st.state.digiActive === null, 6000, 'digiActive null').catch(() => null);
  await sleep(200);
  // From the first line's time to the last one's, plus that burst's air time.
  const want = `Repeating ended: 6 repeats over ${Math.round((st.lastAt + st.lastAir * 1000 - st.firstAt) / 1000)} s`;
  const ls = endLines(st);
  check(ls.length === 1 && ls[0].text === want, `"${want}": ${ls.map((l) => `"${l.text}"`).join(' | ') || 'none'}`);
  check(st.state.digiActive === null, `digiActive ${JSON.stringify(st.state.digiActive)}`);
  check(debugLines(st, /^.*digi: repeating ended: 6 repeats/).length === 1, 'debug: "digi: repeating ended: 6 repeats ..."');
});

scenario('own-tx', '"tx " lines (our own bursts) and their PTT pairs: nothing', async () => {
  await ensureMock();
  const st = N3LO7;
  const s0 = startLines(st).length;
  for (const k of ['ConnectReq', 'Data', 'Ack']) await burst(st, burstLine(Date.now(), 'tx', k, 1.2));
  await sleep(1500);
  check(!st.state.digiActive && startLines(st).length === s0, `nothing (digiActive ${JSON.stringify(st.state.digiActive)}, ${startLines(st).length - s0} lines)`);
});

scenario('old-lines', 'the 12-13 line as it was (16:11:37Z) and a line 10 s old: nothing', async () => {
  await ensureMock();
  const st = N3LO7;
  const s0 = startLines(st).length;
  const now = new Date();
  const real = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 16, 11, 37, 173);
  if (Math.abs(Date.now() - real) < 120000) { check(true, 'within 2 min of 16:11:37Z: the 12-13 line would be fresh now; only the 10 s old line'); }
  else append(st.log, [REAL_1213]);
  append(st.log, [burstLine(Date.now() - 10000, 'rpt', 'Data', 4.25)]);
  await sleep(1500);
  check(!st.state.digiActive && startLines(st).length === s0, `nothing (digiActive ${JSON.stringify(st.state.digiActive)}, ${startLines(st).length - s0} lines)`);
});

scenario('long', 'W7LNG: a line 65 s old and one now: the start line; run.json names another modem: "... 2 repeats over 1 min 9 s" at once', async () => {
  await ensureMock();
  const st = W7LNG;
  const now = Date.now();
  append(st.log, [burstLine(now - 65000, 'rpt', 'ConnectReq', 1.99, 'BPSK 1/2')]);
  await burst(st, burstLine(now, 'rpt', 'Data', 4.25));
  await waitFor(() => st.state.digiActive && st.state.digiActive.count === 2, 3000, 'count 2').catch(() => null);
  check(startLines(st).length === 1 && st.state.digiActive && st.state.digiActive.count === 2, `start line, count 2: ${JSON.stringify(st.state.digiActive)}`);
  const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 120000)'], { stdio: 'ignore', windowsHide: true });
  try {
    writeRun(st, digiRun('W7LNG', child.pid));
    await waitFor(() => endLines(st).length, 3000, 'the end line').catch(() => null);
    const ls = endLines(st);
    check(ls.length === 1 && ls[0].text === 'Repeating ended: 2 repeats over 1 min 9 s', `at once: ${ls.map((l) => `"${l.text}"`).join(' | ') || 'none'}`);
    check(st.state.digiActive === null, `digiActive ${JSON.stringify(st.state.digiActive)}`);
  } finally { child.kill(); writeRun(st, digiRun('W7LNG')); }
});

scenario('no-digi', 'N0DIG (run.json digi off): rpt lines: nothing, no debug line about repeats', async () => {
  await ensureMock();
  const st = N0DIG;
  for (let i = 0; i < 3; i++) await burst(st, burstLine(Date.now(), 'rpt', 'Data', 4.25));
  await sleep(1500);
  check(!st.state.digiActive && !startLines(st).length, `nothing (digiActive ${JSON.stringify(st.state.digiActive)})`);
  check(!debugLines(st, /digi: /).length, `no "digi:" debug line (${debugLines(st, /digi: /)[0] || 'none'})`);
});

scenario('quiet-modem', 'W7QUI: PTT pairs, no tx/rpt lines in its log: one debug line (--quiet?), no digiActive', async () => {
  await ensureMock();
  const st = W7QUI;
  for (let i = 0; i < 3; i++) {
    mock.setPtt(st.call, true);
    await sleep(250);
    mock.setPtt(st.call, false);
    await sleep(300);
  }
  await sleep(4000);
  check(!st.state.digiActive && !startLines(st).length, 'no digiActive, no line');
  const d = debugLines(st, /modem log: PTT ON with no tx\/rpt line in .*modem-20261213-081000\.txt \(--quiet\?\): repeats can't be shown/);
  check(d.length === 1, `one debug line: ${d[0] || debugLines(st, /modem log|digi: /).pop() || 'none'}`);
});

scenario('cross-check', 'N3LO-7: a PTT ON with no line within 3 s: a debug line; a "tx " line with nothing of ours going: a debug line', async () => {
  await ensureMock();
  const st = N3LO7;
  const on = Date.now();
  mock.setPtt(st.call, true);
  await sleep(250);
  mock.setPtt(st.call, false);
  await sleep(4000);
  const d1 = debugLines(st, /digi: cross-check: PTT ON at \S+Z with no tx\/rpt line in the modem log within 3 s/);
  check(d1.length === 1, `PTT ON with no line: ${d1[0] || 'none'}`);
  check(d1.length === 1 && d1[0].includes(`PTT ON at ${new Date(on).toISOString().slice(11, 19)}`), 'the PTT ON\'s time (UTC, to the second)');
  const TX_RE = /digi: cross-check: a tx line at \S+Z with nothing of ours going \(no link, call, abort hold or KISS write\): Data/;
  const n0 = debugLines(st, TX_RE).length; // own-tx's lines came with nothing of ours going too
  append(st.log, [burstLine(Date.now(), 'tx', 'Data', 1.2)]);
  await sleep(1500);
  const d2 = debugLines(st, TX_RE).slice(n0);
  check(d2.length === 1, `tx line with nothing of ours: ${d2[0] || 'none'}`);
  check(!st.state.digiActive, 'no digiActive from either');
});

// ================================================================ run ==

(async () => {
  out(`workdir ${workdir}`);
  try {
    for (const s of scenarios) {
      if (only && !only.includes(s.name)) continue;
      out(`--- ${s.name}: ${s.title}`);
      checks = [];
      const st = Date.now();
      try { await s.fn(); } catch (err) { check(false, `error: ${err.stack || err.message}`); }
      results.push({ name: s.name, title: s.title, ok: checks.length > 0 && checks.every((c) => c.ok), s: Math.round((Date.now() - st) / 1000) });
    }
  } finally {
    finished = true;
    for (const st of procs) { st.watching = false; if (st.proc) st.proc.kill(); }
    if (mock) mock.stop();
  }
  console.log('');
  for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name.padEnd(12)} ${r.title}  (${r.s} s)`);
  const passed = results.filter((r) => r.ok).length;
  console.log(`${passed} passed, ${results.length - passed} failed (of ${results.length})${passed === results.length ? ' - ALL PASS' : ''}`);
  console.log(`logs: ${workdir}`);
  process.exit(passed === results.length ? 0 : 1);
})();
