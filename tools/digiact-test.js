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
//   idle-repeat   the 12-13 line ("16:11:37.173Z  1554.17s rpt ConnectReq BPSK 1/2  cw  1     0 B
//                 (resent    0) retry 0 air 1.99 s",
//                 the time made now) and a PTT pair: ONE "Repeating for other stations (digipeater)",
//                 state.digiActive count 1; 5 more: no second line, count 6
//   ended         3 s after the end of the last repeat (not before): "Repeating ended: 6 repeats over <s> s" (from the lines'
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
// Part 2, ask before sending on top of them (DIGI_QUIET_MS of the last rpt line):
//   ask-api       N3LO-7 repeating (an rpt line and a PTT pair every 0.8 s): POST /api/connect,
//                 /api/cq, /api/broadcast, /api/leveltest (start), /api/sendfile (a call) answer
//                 409 "Your station is repeating for other stations right now (last repeat N s
//                 ago). Sending now would interrupt them." with { repeating: { lastAgoS } }; nothing
//                 goes (no CONNECT, no KISS frame, no level test, no queued file), a debug line
//                 each; with force (X-Force: 1 for Send File) each goes; once quiet, Connect goes
//                 without it
//   ask-ping      (Ping stage 2) N3LO-7 repeating: POST /api/ping K1ABC -> the same 409, no
//                 CONNECT; { force: true } -> the ping goes (CONNECT K1ABC)
//   ask-cq-vias   (2h 0b) N3LO-7 repeating: CQ with { via1, via2 }: a bad Via or our own call ->
//                 400 (before the 409); a good path -> 409, nothing sent, the saved Broadcast Vias
//                 unchanged; force -> the CQ goes with that path, which is then saved
//   ask-box       the page (headless Edge, CDP 9391): CQ while repeating: the box, its text, Wait
//                 focused; Wait: no CQ; again, Send anyway: the CQ goes; Esc = Wait; Connect and
//                 Send File: Wait leaves their dialog open with what was typed and sends nothing.
//                 (2h 0b) CQ opens its dialog first; its Send CQ asks; Wait and Esc leave the CQ
//                 dialog open, Send anyway closes it
//
// Part 3, our own automatic traffic waits while repeating:
//   pump-holds    a file queued (Send anyway) while repeating: no call; its row "Waiting: your
//                 station is repeating"; a debug line; Retry now: still waiting, no call; no attempt
//                 counted; once quiet: called, delivered
//   relay-bc      K1ABC's Broadcast via N3LO-7 while N3LO-7 repeats for 4 s: not repeated then; after
//                 (quiet): repeated; one while it repeats for 35 s: dropped (held over 30 s)
//   leveltest-stop a level test running when repeating starts: "Level test stopped (your station is
//                 repeating for other stations): 1 of 4 sent."
//
// Part 4, the status bar (the page):
//   status-digi   repeating: the status bar's right end "Digipeater: repeating now ·", its tooltip
//                 "Repeating for other stations since <local time of the first> (<n> repeats). Ask
//                 before you send: they would be interrupted."; the TX dot lights on a repeat's PTT
//                 ON; quiet: "Digipeater: on ·" again, no such tooltip (the modem line: none, p018 round 2)
//
// Part 5, the review's findings:
//   quiet-from-end  the 30 s count from the end of the last repeat (line time + air), "last repeat
//                   N s ago" too
//   late-line       a repeat logged just before the quiet time, not read yet: the log is read before
//                   the run ends: one run, no end line in between
//   force-file      Send File, Send anyway: the file is called at once (pump-holds now queues its
//                   file on a busy channel, without the box)
//   refuse-order    a Broadcast refused anyway (too long, own call as Via): 400, not the 409 box
//
// Prints PASS/FAIL per scenario; exits 0 only if all pass.

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn, spawnSync } = require('child_process');
const { startMockNet } = require('./mock-net');
const { launchEdge } = require('./edge'); // headless Edge, closed by snapshot (never other Edges)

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
const ASK_RE = /^Your station is repeating for other stations right now \(last repeat (\d+) s ago\)\. Sending now would interrupt them\.$/;
const CDP = 9391;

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
// The 12-13 N3LO-7 line, verbatim from its modem log (run-modem.ps1's "HH:mm:ss.fffZ " and the
// modem's Report::log_line).
const REAL_1213 = '16:11:37.173Z  1554.17s rpt ConnectReq BPSK 1/2  cw  1     0 B (resent    0) retry 0 air 1.99 s';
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
const kissOut = []; // KISS frames a station wrote to its modem
const sentCmds = (call, i0, re) => mockLog.slice(i0).filter((x) => x.l.includes(`  ${call.padEnd(7)} > `) && re.test(x.l));
async function ensureMock() {
  if (mock) return;
  mock = startMockNet({
    control: 0, rate: 4000, airScale: 0.25,
    stations: Object.fromEntries(ALL.map((s) => [s.call, s.port])),
    hear: [['N3LO-7', 'K1ABC']],
    versions: Object.fromEntries(ALL.map((s) => [s.call, 'VardeFM 0.3.2-ortoo.6'])),
  }, { quiet: true });
  mock.events.on('log', (l) => mockLog.push({ at: Date.now(), l }));
  mock.events.on('kiss', (k) => kissOut.push({ at: Date.now(), ...k }));
  for (const st of ALL) startOrtoo(st);
  await waitFor(() => ALL.every((s) => s.state && s.state.vara === 'online'), 30000, 'Ortoo servers online');
  await waitFor(() => [N3LO7, W7LNG, W7QUI].every((s) => s.state.digi === s.call), 8000, 'state.digi on the digipeaters');
  await sleep(1000);
}

// (0.1.9) The fork ref the installer ships: its tag v<$VardefmVersion>, else $VardefmCommit (no tag yet).
function forkRefOf(ps, fork) {
  const v = /\$VardefmVersion = '([^']+)'/.exec(ps)[1];
  const c = (/\$VardefmCommit = '([0-9a-f]{40})'/.exec(ps) || [])[1];
  const tagged = spawnSync('git', ['--no-optional-locks', '-C', fork, 'rev-parse', '--verify', '--quiet', `refs/tags/v${v}^{commit}`], { encoding: 'utf8' }).status === 0;
  return tagged || !c ? `v${v}` : c;
}

// ============================================================ Part 1 ==

scenario('fork-format', 'the fork still logs "rpt" / "tx " bursts as these lines (Report::log_line), and prints them unless --quiet', async () => {
  const ps = fs.readFileSync(path.join(REPO, 'installer', 'build-installer.ps1'), 'utf8');
  const fork = path.join(REPO, '..', 'vardeFM');
  if (!fs.existsSync(path.join(fork, '.git'))) { check(true, `no fork at ${fork}: the lines as written here (the 12-13 line: "${REAL_1213}")`); return; }
  // (0.1.9) The tag v<version>, else (none yet) the fork commit build-installer.ps1 pins for it.
  const ver = forkRefOf(ps, fork);
  const show = (p) => spawnSync('git', ['--no-optional-locks', '-C', fork, 'show', `${ver}:${p}`], { encoding: 'utf8' });
  const eng = show('crates/vardefm-engine/src/engine.rs');
  check(eng.status === 0, `git show ${ver}:crates/vardefm-engine/src/engine.rs`);
  check(eng.stdout.includes('"{time_s:8.2}s {} {:<10} {:<9} cw {:>2} {:>5} B (resent {:>4}) retry {} air {air_s:.2} s"')
    && eng.stdout.includes('if *repeat { "rpt" } else { "tx " }'), `${ver}: Report::log_line writes "{time_s:8.2}s rpt|tx  {kind:<10} ... air {air_s:.2} s"`);
  const radio = show('crates/vardefm-tnc/src/radio.rs');
  check(radio.status === 0 && /if cfg\.verbose \|\| l\.contains\("failed"\) \|\| l\.contains\("watchdog"\) \{\s*println!\("\{l\}"\);/.test(radio.stdout), `${ver}: radio.rs prints the engine's lines when verbose`);
  const cli = show('crates/vardefm-cli/src/main.rs');
  check(cli.status === 0 && /verbose: !quiet,/.test(cli.stdout), `${ver}: verbose unless --quiet`);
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

scenario('ended', '3 s after the end of the last repeat (its time plus air): "Repeating ended: 6 repeats over <s> s", digiActive null; not before', async () => {
  await ensureMock();
  const st = N3LO7;
  const quietAt = st.lastAt + st.lastAir * 1000 + 3000; // (review 1) from the end of the last repeat
  await sleep(quietAt - 500 - Date.now());
  check(!!st.state.digiActive && !endLines(st).length, `0.5 s before the end's quiet time: still repeating (${JSON.stringify(st.state.digiActive)})`);
  await waitFor(() => st.state.digiActive === null, 3000, 'digiActive null').catch(() => null);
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

// ============================================================ Part 2 ==

// The modem repeating for others: an rpt line and a PTT pair every 0.8 s until stop().
function repeatLoop(st) {
  let on = true;
  (async () => { while (on) { await burst(st, burstLine(Date.now(), 'rpt', 'Data', 0.6), 200); await sleep(600); } })();
  return { stop: () => { on = false; } };
}
const kissFrom = (call, k0) => kissOut.slice(k0).filter((k) => k.from === call);
async function toIdle(st) {
  if (st.state.session !== 'idle') await api(st, 'POST', '/api/disconnect', { force: true }).catch(() => null);
  await waitFor(() => st.state.session === 'idle', 30000, `${st.call} idle`);
}

scenario('ask-api', 'repeating: the five sends answer 409 (the text, { repeating }), nothing goes; with force each goes; quiet: Connect goes without it', async () => {
  await ensureMock();
  const st = N3LO7;
  await waitFor(() => st.state.kiss === 'online' && st.state.session === 'idle' && !st.state.digiActive, 15000, 'KISS online, idle, not repeating');
  const rep = repeatLoop(st);
  try {
    await waitFor(() => st.state.digiActive, 4000, 'digiActive');
    const i0 = mockLog.length; const k0 = kissOut.length;
    const d0 = debugLines(st, /digi: .*: not sent, repeating for other stations/).length;
    const tries = [
      ['Connect', () => api(st, 'POST', '/api/connect', { callsign: 'K1ABC' })],
      ['CQ', () => api(st, 'POST', '/api/cq', {})],
      ['Broadcast', () => api(st, 'POST', '/api/broadcast', { text: 'hello all' })],
      ['level test', () => api(st, 'POST', '/api/leveltest', { id: 'tab-ask', action: 'start', seconds: 15 })],
      ['Send File', () => api(st, 'POST', '/api/sendfile', Buffer.from('ask test\n'), { 'Content-Type': 'application/octet-stream', 'X-Filename': 'ask.txt', 'X-To': 'K1ABC' })],
    ];
    for (const [what, go] of tries) {
      const r = await go();
      const ago = r.json && r.json.repeating ? r.json.repeating.lastAgoS : null;
      check(r.status === 409 && r.json && ASK_RE.test(r.json.error) && Number.isInteger(ago) && ago >= 0 && ago <= 3,
        `${what}: ${r.status} ${JSON.stringify(r.json)}`);
    }
    await sleep(1200);
    check(!sentCmds(st.call, i0, /> CONNECT /).length && !kissFrom(st.call, k0).length, `nothing on the air: CONNECT ${sentCmds(st.call, i0, /> CONNECT /).length}, KISS ${kissFrom(st.call, k0).length}`);
    check(!st.state.levelTest && !sysLines(st, /^Calling K1ABC/).length, `no level test (${JSON.stringify(st.state.levelTest)}), no call`);
    check(debugLines(st, /digi: .*: not sent, repeating for other stations \(last repeat \d+ s ago\)/).length - d0 === 5, 'a debug line for each');
    // Send anyway.
    const cq = await api(st, 'POST', '/api/cq', { force: true });
    await waitFor(() => kissFrom(st.call, k0).length >= 1, 3000, 'the CQ').catch(() => null);
    check(cq.status === 200 && kissFrom(st.call, k0).length === 1, `CQ force: ${cq.status}, ${kissFrom(st.call, k0).length} KISS write(s)`);
    const bc = await api(st, 'POST', '/api/broadcast', { text: 'hello all', force: true });
    check(bc.status === 200, `Broadcast force: ${bc.status} ${JSON.stringify(bc.json)}`);
    const lt = await api(st, 'POST', '/api/leveltest', { id: 'tab-ask', action: 'start', seconds: 15, force: true });
    check(lt.status === 200 && st.state && (await waitFor(() => st.state.levelTest, 2000, 'levelTest').catch(() => null)), `level test force: ${lt.status}`);
    await api(st, 'POST', '/api/leveltest', { id: 'tab-ask', action: 'stop' });
    const c = await api(st, 'POST', '/api/connect', { callsign: 'K1ABC', force: true });
    check(c.status === 200, `Connect force: ${c.status} ${JSON.stringify(c.json)}`);
    await waitFor(() => st.state.session === 'connected', 20000, 'connected').catch(() => null);
    check(st.state.session === 'connected', `linked to K1ABC (${st.state.session})`);
    await toIdle(st);
  } finally { rep.stop(); }
  await waitFor(() => st.state.digiActive === null, 6000, 'quiet');
  const c2 = await api(st, 'POST', '/api/connect', { callsign: 'K1ABC' });
  check(c2.status === 200, `quiet: Connect without force: ${c2.status} ${JSON.stringify(c2.json)}`);
  await waitFor(() => st.state.session === 'connected', 20000, 'connected').catch(() => null);
  await toIdle(st);
  // Send File with X-Force: queued for K1ABC (delivered later).
  const rep2 = repeatLoop(st);
  try {
    await waitFor(() => st.state.digiActive, 4000, 'digiActive');
    const sf = await api(st, 'POST', '/api/sendfile', Buffer.from('ask test\n'), { 'Content-Type': 'application/octet-stream', 'X-Filename': 'ask.txt', 'X-To': 'K1ABC', 'X-Force': '1' });
    check(sf.status === 200 && sf.json && sf.json.queued, `Send File X-Force: ${sf.status} ${JSON.stringify(sf.json)}`);
  } finally { rep2.stop(); }
  await waitFor(() => fs.existsSync(path.join(K1ABC.files, 'ask.txt')), 60000, 'K1ABC has ask.txt').catch(() => null);
  check(fs.existsSync(path.join(K1ABC.files, 'ask.txt')), 'the queued file reached K1ABC');
  await waitFor(() => st.state.session === 'idle', 30000, 'idle').catch(() => null);
});

scenario('ask-ping', '(Ping stage 2) repeating: Ping answers 409 (the text, { repeating }), no CONNECT; with force it goes', async () => {
  await ensureMock();
  const st = N3LO7;
  await waitFor(() => st.state.kiss === 'online' && st.state.session === 'idle' && !st.state.digiActive, 30000, 'KISS online, idle, not repeating');
  const rep = repeatLoop(st);
  try {
    await waitFor(() => st.state.digiActive, 4000, 'digiActive');
    const i0 = mockLog.length;
    const r = await api(st, 'POST', '/api/ping', { target: 'K1ABC' });
    const ago = r.json && r.json.repeating ? r.json.repeating.lastAgoS : null;
    check(r.status === 409 && r.json && ASK_RE.test(r.json.error) && Number.isInteger(ago) && ago >= 0 && ago <= 3, `Ping: ${r.status} ${JSON.stringify(r.json)}`);
    await sleep(1000);
    check(!sentCmds(st.call, i0, /> CONNECT /).length && st.state.session === 'idle' && !st.state.ping, `no CONNECT (${sentCmds(st.call, i0, /> CONNECT /).length}), ${st.state.session}, state.ping ${JSON.stringify(st.state.ping)}`);
    const f = await api(st, 'POST', '/api/ping', { target: 'K1ABC', force: true });
    check(f.status === 200, `Ping force: ${f.status} ${JSON.stringify(f.json)}`);
    await waitFor(() => sentCmds(st.call, i0, /> CONNECT \S+ K1ABC/).length, 3000, 'CONNECT').catch(() => null);
    check(sentCmds(st.call, i0, /> CONNECT \S+ K1ABC/).length === 1, `CONNECT K1ABC sent (${sentCmds(st.call, i0, /> CONNECT /).length})`);
  } finally { rep.stop(); }
  await toIdle(st);
});

// (2h 0b) The CQ dialog's Vias while repeating: a bad Via or our own call is refused first (400,
// as Broadcast); a good path gets the 409 and nothing is saved; Send anyway sends it and saves it.
// W9ZZZ / W8ZZZ are no station here.
scenario('ask-cq-vias', '(2h 0b) repeating: CQ {via1, via2}: bad Via / own call 400 (not 409); a good path 409, nothing sent or saved; force: sent with that path, saved', async () => {
  await ensureMock();
  const st = N3LO7;
  await waitFor(() => st.state.kiss === 'online' && st.state.session === 'idle' && !st.state.digiActive, 30000, 'KISS online, idle, not repeating');
  const saved = async () => JSON.stringify((await api(st, 'GET', '/api/settings')).json.broadcastVias);
  let r = await api(st, 'POST', '/api/settings', { broadcastVias: ['W9ZZZ'] });
  check(r.status === 200 && await saved() === '["W9ZZZ"]', 'N3LO-7 starts with Broadcast Vias ["W9ZZZ"]');
  const rep = repeatLoop(st);
  try {
    await waitFor(() => st.state.digiActive, 4000, 'digiActive');
    const k0 = kissOut.length;
    r = await api(st, 'POST', '/api/cq', { via1: 'N3LO/5', via2: '' });
    check(r.status === 400 && /is not a valid callsign/.test(r.json && r.json.error), `bad Via: 400 first (${r.status} ${JSON.stringify(r.json)})`);
    r = await api(st, 'POST', '/api/cq', { via1: 'W8ZZZ', via2: 'n3lo-7' });
    check(r.status === 400 && /own callsign can't be a Via/.test(r.json && r.json.error), `own call as Via: 400 first (${r.status} ${JSON.stringify(r.json)})`);
    r = await api(st, 'POST', '/api/cq', { via1: 'W8ZZZ', via2: '' });
    check(r.status === 409 && r.json && ASK_RE.test(r.json.error) && r.json.repeating, `a good path: 409 repeating (${r.status} ${JSON.stringify(r.json)})`);
    await sleep(1000);
    check(!kissFrom(st.call, k0).length && await saved() === '["W9ZZZ"]', `nothing sent (${kissFrom(st.call, k0).length}), saved unchanged ${await saved()}`);
    r = await api(st, 'POST', '/api/cq', { via1: 'W8ZZZ', via2: '', force: true });
    await waitFor(() => kissFrom(st.call, k0).length >= 1, 3000, 'the CQ').catch(() => null);
    const sent = kissFrom(st.call, k0);
    check(r.status === 200 && JSON.stringify(r.json.digis) === '["W8ZZZ"]' && sent.length === 1 && /^N3LO-7>CQ,W8ZZZ: ?$/.test(sent[0].text),
      `Send anyway: ${r.status} ${JSON.stringify(r.json)}, on the air ${JSON.stringify(sent.map((k) => k.text))}`);
    check(await saved() === '["W8ZZZ"]', `saved after it went: ${await saved()}`);
  } finally { rep.stop(); }
  await api(st, 'POST', '/api/settings', { broadcastVias: [] });
  await waitFor(() => !st.state.digiActive, 8000, 'quiet').catch(() => null);
});

// ============================================================ Part 3 ==

const rowsOf = async (st) => (await api(st, 'GET', '/api/deliveries')).json || [];
const WAITING = 'Waiting: your station is repeating';

scenario('pump-holds', 'a file queued (the channel busy) that is due while repeating: no call, "Waiting: your station is repeating", Retry now still waits, no attempt; quiet: called, delivered', async () => {
  await ensureMock();
  const st = N3LO7;
  await waitFor(() => st.state.session === 'idle' && !st.state.digiActive, 30000, 'idle, not repeating');
  // (review 3) Queued with no box: the channel is busy, so it isn't called; then repeating starts.
  mock.setForcedBusy(st.call, true);
  await waitFor(() => st.state.busy, 5000, 'busy');
  const i0 = mockLog.length;
  const sf = await api(st, 'POST', '/api/sendfile', Buffer.from('held\n'), { 'Content-Type': 'application/octet-stream', 'X-Filename': 'held.txt', 'X-To': 'K1ABC' });
  check(sf.status === 200, `queued (channel busy, not repeating yet): ${sf.status}`);
  const rep = repeatLoop(st);
  let row = null;
  try {
    await waitFor(() => st.state.digiActive, 4000, 'digiActive');
    mock.setForcedBusy(st.call, false);
    await waitFor(() => !st.state.busy, 5000, 'not busy');
    await sleep(3000);
    row = (await rowsOf(st)).find((d) => d.name === 'held.txt');
    check(!sentCmds(st.call, i0, /> CONNECT /).length, `no call while repeating (${sentCmds(st.call, i0, /> CONNECT /).length})`);
    check(row && row.text === WAITING, `its row: "${row && row.text}"`);
    check(debugLines(st, /relay: .*held\.txt.* held: repeating for other stations/).length === 1, 'one debug line');
    const rt = await api(st, 'POST', '/api/relay/retry', { id: row && row.id });
    await sleep(2000);
    const row2 = (await rowsOf(st)).find((d) => d.name === 'held.txt');
    check(rt.status === 200 && row2 && row2.text === WAITING && !sentCmds(st.call, i0, /> CONNECT /).length, `Retry now: ${rt.status}, still "${row2 && row2.text}", no call`);
    const q = JSON.parse(fs.readFileSync(path.join(st.dir, 'relay-queue.json'), 'utf8'));
    const item = (q.items || q).find ? (q.items || q).find((i) => i.name === 'held.txt') : null;
    check(item && !item.attempts, `no attempt counted (${item ? item.attempts : 'no item'})`);
  } finally { rep.stop(); }
  const i1 = mockLog.length;
  await waitFor(() => sentCmds(st.call, i1, /> CONNECT /).length, 15000, 'the call').catch(() => null);
  check(sentCmds(st.call, i1, /> CONNECT /).length >= 1, 'quiet: it calls');
  await waitFor(() => fs.existsSync(path.join(K1ABC.files, 'held.txt')), 60000, 'delivered').catch(() => null);
  check(fs.existsSync(path.join(K1ABC.files, 'held.txt')), 'delivered to K1ABC');
  await waitFor(() => st.state.session === 'idle', 30000, 'idle').catch(() => null);
});

scenario('relay-bc', 'K1ABC\'s Broadcast via N3LO-7 while it repeats: not repeated then; after: repeated; held over 30 s: dropped', async () => {
  await ensureMock();
  const st = N3LO7;
  await waitFor(() => st.state.session === 'idle' && !st.state.digiActive && K1ABC.state.kiss === 'online', 30000, 'idle, not repeating');
  // Short: held, then repeated.
  let rep = repeatLoop(st);
  try {
    await waitFor(() => st.state.digiActive, 4000, 'digiActive');
    const k0 = kissOut.length;
    const b = await api(K1ABC, 'POST', '/api/broadcast', { text: 'through the digi', via1: 'N3LO-7' });
    check(b.status === 200, `K1ABC's Broadcast via N3LO-7: ${b.status}`);
    await waitFor(() => debugLines(st, /relay: .*held until repeating for other stations ends/).length, 5000, 'held').catch(() => null);
    await sleep(3000);
    check(!kissFrom(st.call, k0).length, `not repeated while repeating (${kissFrom(st.call, k0).length})`);
    check(debugLines(st, /relay: .*held until repeating for other stations ends/).length >= 1, 'debug: held until repeating ends');
    rep.stop(); rep = null;
    await waitFor(() => kissFrom(st.call, k0).length, 15000, 'repeated').catch(() => null);
    check(kissFrom(st.call, k0).length === 1, `after: repeated (${kissFrom(st.call, k0).length})`);
  } finally { if (rep) rep.stop(); }
  // Long: dropped.
  await waitFor(() => !st.state.digiActive, 6000, 'quiet');
  rep = repeatLoop(st);
  try {
    await waitFor(() => st.state.digiActive, 4000, 'digiActive');
    const k0 = kissOut.length;
    const b = await api(K1ABC, 'POST', '/api/broadcast', { text: 'too long held', via1: 'N3LO-7' });
    check(b.status === 200, `K1ABC's second Broadcast: ${b.status}`);
    await sleep(34000);
    rep.stop(); rep = null;
    await sleep(8000);
    check(!kissFrom(st.call, k0).length, `held over 30 s: not repeated (${kissFrom(st.call, k0).length})`);
    check(debugLines(st, /relay: dropped .*too long held.*: held 3\d s/).length === 1 || debugLines(st, /relay: dropped .*held 3\d s/).length >= 1, `debug: dropped (${debugLines(st, /relay: dropped/).pop() || 'none'})`);
  } finally { if (rep) rep.stop(); }
});

scenario('leveltest-stop', 'a level test running when repeating starts: "Level test stopped (your station is repeating for other stations): 1 of 4 sent."', async () => {
  await ensureMock();
  const st = N3LO7;
  await waitFor(() => st.state.session === 'idle' && !st.state.digiActive, 30000, 'idle, not repeating');
  const r = await api(st, 'POST', '/api/leveltest', { id: 'tab-stop', action: 'start', seconds: 30 });
  check(r.status === 200, `started: ${r.status} ${JSON.stringify(r.json)}`);
  await sleep(1000);
  await burst(st, burstLine(Date.now(), 'rpt', 'Data', 2.1));
  await waitFor(() => !st.state.levelTest, 4000, 'stopped').catch(() => null);
  const want = 'Level test stopped (your station is repeating for other stations): 1 of 4 sent.';
  check(!st.state.levelTest && sysLines(st, /^Level test stopped/).some((l) => l.text === want), `"${want}": ${sysLines(st, /^Level test stopped/).map((l) => l.text).pop() || 'none'}`);
  await waitFor(() => !st.state.digiActive, 6000, 'quiet').catch(() => null);
});

// ------------------------------------------------------------------ CDP --
let edge = null; let ws = null; let cdpId = 0;
const pend = new Map();
function send(method, params = {}) {
  return new Promise((res) => { const i = ++cdpId; pend.set(i, res); ws.send(JSON.stringify({ id: i, method, params })); });
}
// userGesture: run it as a click or key press of the operator's (user activation).
async function evalIn(expr, userGesture = false) {
  const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true, userGesture });
  if (r.exceptionDetails) throw new Error(`eval: ${JSON.stringify(r.exceptionDetails).slice(0, 300)}`);
  return r.result.value;
}
async function ensureEdge(st) {
  if (!edge) {
    edge = launchEdge({ cdp: CDP, profile: path.join(workdir, 'edge') });
    await waitFor(async () => {
      try {
        const p = (await (await fetch(`http://127.0.0.1:${CDP}/json/list`)).json()).find((x) => x.type === 'page');
        if (!p) return false;
        ws = new WebSocket(p.webSocketDebuggerUrl);
        await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
        return true;
      } catch { return false; }
    }, 20000, 'Edge');
    ws.onmessage = (e) => {
      const m = JSON.parse(e.data);
      if (m.id && pend.has(m.id)) { pend.get(m.id)(m.result || { exceptionDetails: m.error }); pend.delete(m.id); }
    };
    await send('Page.enable'); await send('Runtime.enable'); await send('DOM.enable');
  }
  await send('Page.navigate', { url: `http://127.0.0.1:${st.http}/` });
  await waitFor(async () => { try { return await evalIn('typeof state === \'object\' && state.vara === \'online\' && state.kiss === \'online\''); } catch { return false; } }, 20000, 'the page online');
}
const box = () => evalIn(`(() => { const d = document.getElementById('dlg-repeating'); return d ? { open: d.open, text: document.getElementById('rp-text').textContent, focus: document.activeElement && document.activeElement.id } : null; })()`);
const pressEsc = async () => {
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
};

scenario('ask-box', 'the page: CQ while repeating: the box (text, Wait focused); Wait: no CQ; Send anyway: the CQ; Esc = Wait; Connect and Send File keep their dialog after Wait', async () => {
  await ensureMock();
  const st = N3LO7;
  await waitFor(() => st.state.session === 'idle' && !st.state.digiActive, 30000, 'idle, not repeating');
  await ensureEdge(st);
  const rep = repeatLoop(st);
  try {
    await waitFor(() => evalIn('!!state.digiActive'), 5000, 'the page: digiActive');
    // (2h 0b) CQ opens its dialog (Via 1 / Via 2); its Send CQ asks.
    const cqOpen = () => evalIn("(() => { const d = document.getElementById('dlg-cq'); return !!(d && d.open); })()");
    // Both clicks as the operator's (user activation): Chromium groups a modal dialog opened
    // without user activation with the one under it, and one Esc then closes both. A script
    // click has none, so the box would share the CQ dialog's group; a real click or Enter on
    // Send CQ has it, and Esc closes the box only.
    const cqSend = async () => {
      if (!(await cqOpen())) await evalIn("document.getElementById('m-cq').click()", true);
      await waitFor(cqOpen, 3000, 'the CQ dialog').catch(() => null);
      await evalIn("(() => { const b = document.getElementById('cq-send'); if (b) b.click(); return true; })()", true);
    };
    let k0 = kissOut.length;
    await cqSend();
    await waitFor(async () => (await box())?.open, 3000, 'the box').catch(() => null);
    let b = await box();
    check(b && b.open && ASK_RE.test(b.text) && b.focus === 'rp-wait', `CQ: the box ${JSON.stringify(b)}`);
    await evalIn("document.getElementById('rp-wait').click()");
    await sleep(800);
    b = await box();
    check(b && !b.open && !kissFrom(st.call, k0).length && await cqOpen(), `Wait: closed (${b && b.open}), no CQ (${kissFrom(st.call, k0).length}), the CQ dialog still open (${await cqOpen()})`);
    await cqSend();
    await waitFor(async () => (await box())?.open, 3000, 'the box');
    await evalIn("document.getElementById('rp-send').click()");
    await waitFor(() => kissFrom(st.call, k0).length, 3000, 'the CQ').catch(() => null);
    check(kissFrom(st.call, k0).length === 1 && !(await box()).open && !(await cqOpen()), `Send anyway: the CQ went (${kissFrom(st.call, k0).length}), the box and the CQ dialog closed`);
    k0 = kissOut.length;
    await cqSend();
    await waitFor(async () => (await box())?.open, 3000, 'the box');
    await pressEsc();
    await sleep(800);
    check(!(await box()).open && !kissFrom(st.call, k0).length && await cqOpen(), `Esc: the box closed, no CQ (${kissFrom(st.call, k0).length}), the CQ dialog still open`);
    await evalIn("document.getElementById('dlg-cq').close(), true");
    // Connect: Wait leaves the dialog open with the call typed.
    const i0 = mockLog.length;
    await evalIn("openConnect(), document.getElementById('target').value = 'K1ABC', document.getElementById('form-connect').requestSubmit(), true");
    await waitFor(async () => (await box())?.open, 3000, 'the box');
    await evalIn("document.getElementById('rp-wait').click()");
    await sleep(800);
    const cn = await evalIn("({ open: document.getElementById('dlg-connect').open, target: document.getElementById('target').value, err: document.getElementById('connect-error').hidden ? '' : document.getElementById('connect-error').textContent })");
    check(cn.open && cn.target === 'K1ABC' && !cn.err && !sentCmds(st.call, i0, /> CONNECT /).length, `Connect, Wait: ${JSON.stringify(cn)}, no CONNECT`);
    await evalIn("document.getElementById('dlg-connect').close()");
    // Send File: the same.
    await evalIn("document.getElementById('m-sendfile').click()");
    const f = path.join(workdir, 'box.txt');
    fs.writeFileSync(f, 'box test\n');
    const doc = await send('DOM.getDocument');
    const q = await send('DOM.querySelector', { nodeId: doc.root.nodeId, selector: '#sf-file' });
    await send('DOM.setFileInputFiles', { nodeId: q.nodeId, files: [f] });
    await evalIn("document.getElementById('sf-to').value = 'K1ABC', document.getElementById('sf-to').dispatchEvent(new Event('input')), true");
    await waitFor(() => evalIn("!document.getElementById('sf-send').disabled"), 3000, 'Send enabled');
    await evalIn("document.getElementById('sf-send').click()");
    await waitFor(async () => (await box())?.open, 3000, 'the box');
    await evalIn("document.getElementById('rp-wait').click()");
    await sleep(800);
    const sf = await evalIn("({ open: document.getElementById('dlg-sendfile').open, to: document.getElementById('sf-to').value, send: !document.getElementById('sf-send').disabled, err: document.getElementById('sf-error').hidden ? '' : document.getElementById('sf-error').textContent })");
    check(sf.open && sf.to === 'K1ABC' && sf.send && !sf.err, `Send File, Wait: ${JSON.stringify(sf)}`);
    await evalIn("document.getElementById('dlg-sendfile').close()");
  } finally { rep.stop(); }
});

// ============================================================ Part 4 ==

scenario('status-digi', 'the status bar: "Digipeater: repeating now" at its right end, with its tooltip, while repeating; the modem line says nothing of it (p018 round 2); the TX dot on a repeat; quiet: "Digipeater: on"', async () => {
  await ensureMock();
  const st = N3LO7;
  await waitFor(() => st.state.session === 'idle' && !st.state.digiActive, 30000, 'idle, not repeating');
  await ensureEdge(st);
  const bar = () => evalIn("({ line: document.getElementById('status').textContent, text: document.getElementById('st-flags').textContent, title: document.getElementById('st-flags').title, dot: document.getElementById('dot-rxtx').className, active: state.digiActive })");
  let b = await bar();
  check(/^Digipeater: on · /.test(b.text) && !/Repeating/.test(b.title) && !/Digipeater/.test(b.line), `before: "${b.text}", the modem line "${b.line}"`);
  const rep = repeatLoop(st);
  try {
    await waitFor(async () => (await bar()).active && (await bar()).active.count >= 3, 6000, 'three repeats');
    b = await bar();
    const since = await evalIn('new Date(state.digiActive.since).toTimeString().slice(0, 8)');
    const tip = `Repeating for other stations since ${since} (${b.active.count} repeats). Ask before you send: they would be interrupted.`;
    check(/^Digipeater: repeating now · /.test(b.text) && !/Digipeater/.test(b.line), `the status bar's right end: "${b.text}" (the modem line "${b.line}")`);
    check(b.title.includes(tip), `its tooltip: "${b.title}" (want "${tip}")`);
  } finally { rep.stop(); }
  await sleep(500);
  mock.setPtt(st.call, true);
  append(st.log, [burstLine(Date.now(), 'rpt', 'Data', 1.5)]);
  await waitFor(async () => /\btx\b/.test((await bar()).dot), 2000, 'TX dot').catch(() => null);
  b = await bar();
  check(/\btx\b/.test(b.dot), `the TX dot on the repeat's PTT ON: "${b.dot}"`);
  mock.setPtt(st.call, false);
  await waitFor(async () => !(await bar()).active, 6000, 'quiet').catch(() => null);
  b = await bar();
  check(/^Digipeater: on · /.test(b.text) && !/Repeating/.test(b.title), `quiet: "${b.text}", tooltip "${b.title}"`);
});

// ============================================================ Part 5 (review) ==

// (review 1) The 30 s count from the END of the last repeat (its line's time plus its air), as the
// guide says ("30 seconds after the last repeat"); "last repeat N s ago" too.
scenario('quiet-from-end', 'a repeat with air 2.5 s: still repeating 3.6 s after its start (quiet 3 s from its end); "last repeat 0 s ago" 1.2 s after its start; quiet by 6.5 s', async () => {
  await ensureMock();
  const st = N3LO7;
  await waitFor(() => st.state.session === 'idle' && !st.state.digiActive, 30000, 'idle, not repeating');
  const at = Date.now();
  await burst(st, burstLine(at, 'rpt', 'Data', 2.5), 250);
  await sleep(at + 1200 - Date.now());
  const r = await api(st, 'POST', '/api/cq', {});
  check(r.status === 409 && r.json && r.json.repeating && r.json.repeating.lastAgoS === 0 && /last repeat 0 s ago/.test(r.json.error),
    `CQ 1.2 s after the start of a 2.5 s repeat: 409, "last repeat 0 s ago" (${r.status} ${JSON.stringify(r.json)})`);
  await sleep(at + 3600 - Date.now());
  check(!!st.state.digiActive, `3.6 s after its start (1.1 s after its end): still repeating (${JSON.stringify(st.state.digiActive)})`);
  await sleep(at + 6500 - Date.now());
  check(st.state.digiActive === null, `6.5 s after its start: quiet (${JSON.stringify(st.state.digiActive)})`);
});

// (review 2) A repeat whose line is written just before the quiet time but not read yet: no end,
// no new start: the run goes on (the log is read before the run is ended).
scenario('late-line', 'a repeat logged 30 ms before the quiet time, before the next log read: one run, no "Repeating ended" in between, count 2', async () => {
  await ensureMock();
  const st = N3LO7;
  await waitFor(() => st.state.session === 'idle' && !st.state.digiActive, 30000, 'idle, not repeating');
  const s0 = startLines(st).length;
  const e0 = endLines(st).length;
  const at = Date.now();
  await burst(st, burstLine(at, 'rpt', 'Data', 0.5), 100);
  const quietAt = at + 500 + 3000;
  await sleep(quietAt - 30 - Date.now());
  append(st.log, [burstLine(Date.now(), 'rpt', 'Ack', 0.5)]);
  await sleep(1200);
  check(endLines(st).length === e0, `no "Repeating ended" in between (${endLines(st).slice(e0).map((l) => l.text).join(' | ')})`);
  check(startLines(st).length === s0 + 1, `one start line (${startLines(st).length - s0})`);
  check(st.state.digiActive && st.state.digiActive.count === 2, `one run, count 2 (${JSON.stringify(st.state.digiActive)})`);
  await waitFor(() => !st.state.digiActive, 8000, 'quiet').catch(() => null);
  const ls = endLines(st).slice(e0);
  check(ls.length === 1 && /^Repeating ended: 2 repeats/.test(ls[0].text), `then one end line: ${ls.map((l) => `"${l.text}"`).join(' | ') || 'none'}`);
});

// (review 3) Send anyway in Send File sends: the forced file is called at once, not held.
scenario('force-file', 'Send File, Send anyway (X-Force: 1) while repeating: called at once (still repeating), delivered', async () => {
  await ensureMock();
  const st = N3LO7;
  await waitFor(() => st.state.session === 'idle' && !st.state.digiActive && !st.state.busy, 30000, 'idle, not repeating');
  const rep = repeatLoop(st);
  try {
    await waitFor(() => st.state.digiActive, 4000, 'digiActive');
    const i0 = mockLog.length;
    const sf = await api(st, 'POST', '/api/sendfile', Buffer.from('forced\n'), { 'Content-Type': 'application/octet-stream', 'X-Filename': 'forced.txt', 'X-To': 'K1ABC', 'X-Force': '1' });
    check(sf.status === 200, `Send anyway: ${sf.status}`);
    await waitFor(() => sentCmds(st.call, i0, /> CONNECT /).length, 4000, 'the call').catch(() => null);
    check(sentCmds(st.call, i0, /> CONNECT /).length === 1 && !!st.state.digiActive, `called at once while repeating (${sentCmds(st.call, i0, /> CONNECT /).length} calls, digiActive ${!!st.state.digiActive})`);
    const row = (await rowsOf(st)).find((d) => d.name === 'forced.txt');
    check(row && row.text !== WAITING, `its row not "${WAITING}" ("${row && row.text}")`);
  } finally { rep.stop(); }
  await waitFor(() => fs.existsSync(path.join(K1ABC.files, 'forced.txt')), 60000, 'delivered').catch(() => null);
  check(fs.existsSync(path.join(K1ABC.files, 'forced.txt')), 'delivered to K1ABC');
  await waitFor(() => st.state.session === 'idle', 30000, 'idle').catch(() => null);
});

// (review 4) What would be refused anyway is refused first: no box for it.
scenario('refuse-order', 'repeating: a Broadcast too long for one unconnected broadcast, or with our own call as Via: 400 with that reason, not 409 repeating', async () => {
  await ensureMock();
  const st = N3LO7;
  await waitFor(() => st.state.session === 'idle' && !st.state.digiActive && st.state.kiss === 'online', 30000, 'idle, not repeating');
  const rep = repeatLoop(st);
  try {
    await waitFor(() => st.state.digiActive, 4000, 'digiActive');
    const long = Array.from({ length: 11 }, (_, i) => `line ${i + 1}`).join('\n');
    const b1 = await api(st, 'POST', '/api/broadcast', { text: long });
    check(b1.status === 400 && /Too long for an unconnected broadcast/.test(b1.json && b1.json.error), `11 packets: 400 "Too long ..." (${b1.status} ${JSON.stringify(b1.json)})`);
    const b2 = await api(st, 'POST', '/api/broadcast', { text: 'hello', via1: st.call });
    check(b2.status === 400 && /own callsign can't be a Via/.test(b2.json && b2.json.error), `own call as Via: 400 (${b2.status} ${JSON.stringify(b2.json)})`);
  } finally { rep.stop(); }
  await waitFor(() => !st.state.digiActive, 8000, 'quiet').catch(() => null);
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
    if (edge) { try { ws.close(); } catch { /* gone */ } await edge.close(); }
  }
  console.log('');
  for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name.padEnd(12)} ${r.title}  (${r.s} s)`);
  const passed = results.filter((r) => r.ok).length;
  console.log(`${passed} passed, ${results.length - passed} failed (of ${results.length})${passed === results.length ? ' - ALL PASS' : ''}`);
  console.log(`logs: ${workdir}`);
  process.exit(passed === results.length ? 0 : 1);
})();
