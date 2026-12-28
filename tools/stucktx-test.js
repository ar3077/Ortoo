// stucktx-test.js - the stuck TX warning (stuck-tx-proposal, 12-11 Go Box: the Digirig's sound
// card dropped out, vardefm kept running with dead audio, PTT ON came with no PTT OFF).
//
//   node tools/stucktx-test.js [workdir] [--only name,name]
//
// mock-net (stations 9860-9910) with Ortoo servers on HTTP 3501-3506; scratch ports and data
// folders only: your settings.json, %LOCALAPPDATA%\Ortoo and its logs are never touched.
//   N3LO, W6ABC  ORTOO_STUCK_PTT_MS=2000 (W6ABC with run.json digi true: a digipeater)
//   K1REAL       no override, no station.json / run.json: the default bound (narrow, 0.25 s)
//   K2WID        no override, run.json: wide, txDelay 1.5 (its modem pid: this test's)
//   N0LOG        ORTOO_MODEM_LOG_MS=500, run.json + logs\modem-*.txt (B)
//   N0OFF        ORTOO_MODEM_LOG_MS=500, no run.json (B silently off)
//
// A: PTT ON without PTT OFF
//   stuck        PTT ON, nothing more: nothing at 1.5 s; by 2.6 s state.pttStuck, ONE warn line
//                ("... Check the radio is not transmitting. Stop Ortoo and Start Ortoo
//                again."), the debug line; still one line at 5 s
//   off-clears   then PTT OFF: pttStuck null, no new line, debug "PTT OFF after"
//   again        a second stuck PTT ON: a second line (once per stuck PTT ON)
//   reconnect    stuck, then the modem connection replaced: pttStuck null, null after the
//                reconnect, no line
//   long-file    a file going N3LO -> W6ABC while N3LO keys bursts (PTT ON 1.5 s, OFF 0.2 s)
//                for 8 s, four times the bound: never pttStuck, no line
//   digi-pairs   W6ABC as a digipeater (state.digi): repeat-like PTT pairs for 6 s, no warning
//   bounds       no override: K1REAL (narrow, txDelay 0.25: 9548 ms) and K2WID (wide, 1.5:
//                10414 ms), PTT ON at once: neither at 9.0 s; K1REAL only at 10.0 s; both by
//                11.0 s (at least 400 ms either side); the debug lines name the bound, the mode
//                and the txDelay
// B: the running modem's log
//   log-error    run.json names a live modem (this test's pid); its newest logs\modem-*.txt
//                gets the startup lines, then the two error lines in the fork's eprintln text
//                (FORK_AUDIO_FORMATS; checked against vardefm-audio/src/lib.rs at the tag
//                build-installer.ps1 ships, read with git show, when the fork is next to this
//                repo; without it the constants are used and the run says so): ONE warn line "The modem's sound card may have stopped
//                (audio output error at 06:17:50). Check the radio is not transmitting.
//                Stop Ortoo and Start Ortoo again.", state.modemAudio
//   log-once     more error lines for the same modem: no second line
//   log-new      run.json names another live modem (a child process): cleared; an error in
//                its new log: a new line
//   log-gone     run.json removed: cleared, no line
//   log-restart  (review 2) no modem running, then a new one in run.json before its own log
//                exists: the last modem's log (with its error) is not read for it; its own log's
//                error: a line
//   log-off      N0OFF: an error line in logs\ but no run.json: nothing, no debug line about
//                the modem log; run.json with a dead pid: nothing either
//
// Times (stucktx-time): N3LO and N0LOG run with TZ=America/Los_Angeles (PST in December, UTC-8,
// so not this PC's zone unless it is that one): the messages show LOCAL time like the rest of the
// page (A: "keyed PTT at" the PTT ON's local time; B: the log's 14:17:50Z as 06:17:50, no "UTC");
// the debug lines stay UTC.
//
// Prints PASS/FAIL per scenario; exits 0 only if all pass.

'use strict';

const fs = require('fs');
const os = require('os');
const net = require('net');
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
  || fs.mkdtempSync(path.join(os.tmpdir(), 'ortoo-stucktx-test-'));

const t0 = Date.now();
const out = (...p) => console.log(`[${String(((Date.now() - t0) / 1000).toFixed(1)).padStart(6)} s]`, ...p);
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
const sleepUntil = (at) => sleep(Math.max(0, at - Date.now()));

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

// The fixed wording (stuck-tx answers Q1, Q6).
const RADIO = 'Check the radio is not transmitting. Stop Ortoo and Start Ortoo again.';
const STUCK_RE = /^The modem keyed PTT at \d\d:\d\d:\d\d and has not released it \(no PTT OFF after (\d+) s\): its sound card may have stopped\. Check the radio is not transmitting\. Stop Ortoo and Start Ortoo again\.$/;
const AUDIO_TEXT = (which, at) => `The modem's sound card may have stopped (audio ${which} error at ${at}). ${RADIO}`;
// The servers' time zone for the time checks, and a UTC instant as its local hh:mm:ss.
const TEST_TZ = 'America/Los_Angeles';
const localHms = (ms) => new Intl.DateTimeFormat('en-GB', { timeZone: TEST_TZ, hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).format(new Date(ms));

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
  st.logs = [];
  st.state = null;
  st.events = [];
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
        st.events.push({ at: Date.now(), ev: ev[1], data: d });
        if (ev[1] === 'init') { st.state = d.state; st.logs = d.log.slice(); }
        if (ev[1] === 'state') st.state = d;
        if (ev[1] === 'log') st.logs.push(d);
      }
    });
    res.on('end', retry);
    res.on('error', retry);
  });
  req.on('error', retry);
  st.req = req;
}

function stopOrtoo(st) {
  st.watching = false;
  if (st.proc) { st.proc.kill(); st.proc = null; }
  return sleep(300);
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
const warnLines = (st, re) => st.logs.filter((l) => l.kind === 'sys' && re.test(l.text));
const stuckLines = (st) => warnLines(st, /^The modem keyed PTT at /);
const audioLines = (st) => warnLines(st, /^The modem's sound card may have stopped /);
const idle = (st) => st.state && st.state.session === 'idle';

// ============================================================ the stations ==

const RUN_PID = process.pid; // a live pid: run.json's modem "runs" while this test does
const N3LO = { call: 'N3LO', port: 9860, http: 3501, env: { ORTOO_STUCK_PTT_MS: '2000', TZ: TEST_TZ } };
const W6ABC = {
  call: 'W6ABC', port: 9870, http: 3502, env: { ORTOO_STUCK_PTT_MS: '2000' },
  run: { modem: { pid: RUN_PID }, station: { mode: 'narrow', txDelay: 0.25, digi: true, digiCall: 'W6ABC' } },
};
const K1REAL = { call: 'K1REAL', port: 9880, http: 3503 };
const K2WID = { call: 'K2WID', port: 9890, http: 3504, run: { modem: { pid: RUN_PID }, station: { mode: 'wide', txDelay: 1.5 } } };
const N0LOG = { call: 'N0LOG', port: 9900, http: 3505, env: { ORTOO_MODEM_LOG_MS: '500', TZ: TEST_TZ } };
const N0OFF = { call: 'N0OFF', port: 9910, http: 3506, env: { ORTOO_MODEM_LOG_MS: '500' } };
const ALL = [N3LO, W6ABC, K1REAL, K2WID, N0LOG, N0OFF];

let mock = null;
const mockLog = [];
async function ensureMock() {
  if (mock) return;
  const calls = Object.fromEntries(ALL.map((s) => [s.call, s.port]));
  mock = startMockNet({
    control: 0, rate: 4000, airScale: 0.25,
    stations: calls,
    hear: [['N3LO', 'W6ABC']],
    versions: Object.fromEntries(ALL.map((s) => [s.call, 'VardeFM 0.3.2-ortoo.6'])),
  }, { quiet: true });
  mock.events.on('log', (l) => mockLog.push({ at: Date.now(), l }));
  for (const st of ALL) startOrtoo(st);
  await waitFor(() => ALL.every((s) => s.state && s.state.vara === 'online'), 30000, 'Ortoo servers online');
  await sleep(1500);
}

// ================================================================== A ==

scenario('stuck', 'PTT ON with no PTT OFF: one warn line after the bound, state.pttStuck, the debug line; still one line later', async () => {
  await ensureMock();
  const st = N3LO;
  const n0 = stuckLines(st).length;
  const on = Date.now();
  mock.setPtt('N3LO', true);
  await sleepUntil(on + 1500);
  check(!st.state.pttStuck && stuckLines(st).length === n0, `1.5 s: not yet (pttStuck ${JSON.stringify(st.state.pttStuck)})`);
  await waitFor(() => st.state.pttStuck, 1500, 'pttStuck').catch(() => null);
  const at = Date.now() - on;
  check(st.state.pttStuck && at <= 2700, `pttStuck after ${at} ms (bound 2000): ${JSON.stringify(st.state.pttStuck)}`);
  await sleep(200);
  const ls = stuckLines(st).slice(n0);
  check(ls.length === 1 && STUCK_RE.test(ls[0].text) && ls[0].tone === 'warn', `one warn line: ${ls.map((l) => `"${l.text}" (${l.tone})`).join(' | ') || 'none'}`);
  check(st.state.pttStuck && ls[0] && st.state.pttStuck.text === ls[0].text, 'state.pttStuck.text is the line (the dot\'s tooltip)');
  const dbg = debugLines(st, /PTT stuck: PTT ON at .*, no PTT OFF after \d+ ms \(bound 2000 ms: mode narrow, txDelay 0\.25 s\)/);
  const dbgLine = dbg[dbg.length - 1] || '';
  check(dbg.length === 1, `debug: ${dbgLine || 'no "PTT stuck" line'}`);
  // (stucktx-time) The line's "keyed PTT at" is the PTT ON's LOCAL time; the debug line keeps UTC.
  const iso = (/PTT ON at (\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z)/.exec(dbgLine) || [])[1];
  const shown = ls[0] ? (/keyed PTT at (\d\d:\d\d:\d\d)/.exec(ls[0].text) || [])[1] : null;
  check(iso && shown === localHms(Date.parse(iso)) && shown !== iso.slice(11, 19), `"keyed PTT at ${shown}": the PTT ON (${iso || 'no UTC time in the debug line'}) in ${TEST_TZ} is ${iso ? localHms(Date.parse(iso)) : '-'}`);
  await sleep(3000);
  check(stuckLines(st).length === n0 + 1 && st.state.pttStuck, `5 s: still one line (${stuckLines(st).length - n0})`);
});

scenario('off-clears', 'then PTT OFF: pttStuck cleared, no new line, debug "PTT OFF after"', async () => {
  await ensureMock();
  const st = N3LO;
  if (!st.state.pttStuck) { mock.setPtt('N3LO', true); await waitFor(() => st.state.pttStuck, 4000, 'pttStuck'); }
  const n0 = stuckLines(st).length;
  mock.setPtt('N3LO', false);
  await waitFor(() => st.state.ptt === false, 2000, 'PTT OFF');
  await sleep(300);
  check(st.state.pttStuck === null, `pttStuck ${JSON.stringify(st.state.pttStuck)}`);
  check(stuckLines(st).length === n0, 'no new line');
  check(debugLines(st, /PTT OFF after \d+ ms \(was flagged stuck\)/).length >= 1, 'debug: "PTT OFF after ... (was flagged stuck)"');
});

scenario('again', 'a second stuck PTT ON: a second line (once per stuck PTT ON)', async () => {
  await ensureMock();
  const st = N3LO;
  const n0 = stuckLines(st).length;
  mock.setPtt('N3LO', true);
  await waitFor(() => st.state.pttStuck, 4000, 'pttStuck').catch(() => null);
  await sleep(300);
  check(stuckLines(st).length === n0 + 1, `one more line (${stuckLines(st).length - n0})`);
  mock.setPtt('N3LO', false);
  await waitFor(() => st.state.pttStuck === null, 2000, 'cleared').catch(() => null);
});

scenario('reconnect', 'stuck, then the modem connection replaced: cleared, also after the reconnect', async () => {
  await ensureMock();
  const st = N3LO;
  mock.setPtt('N3LO', true);
  await waitFor(() => st.state.pttStuck, 4000, 'pttStuck');
  const n0 = stuckLines(st).length;
  const intruder = net.createConnection({ host: '127.0.0.1', port: st.port }); // mock-net: "command port replaced"
  intruder.on('error', () => {});
  await waitFor(() => st.state.vara !== 'online', 5000, 'modem connection lost');
  check(st.state.pttStuck === null, `on the drop: pttStuck ${JSON.stringify(st.state.pttStuck)}`);
  intruder.destroy();
  await waitFor(() => st.state.vara === 'online', 25000, 'back online');
  await sleep(3000); // longer than the bound: no timer left running
  check(st.state.pttStuck === null && stuckLines(st).length === n0, `after the reconnect: pttStuck ${JSON.stringify(st.state.pttStuck)}, ${stuckLines(st).length - n0} new lines`);
  mock.setPtt('N3LO', false); // the mock's own flag
});

// Bursts as the modem keys them: PTT ON on, PTT OFF off, for total ms.
async function bursts(call, onMs, offMs, total) {
  const end = Date.now() + total;
  let n = 0;
  while (Date.now() < end) {
    mock.setPtt(call, true); n++;
    await sleep(onMs);
    mock.setPtt(call, false);
    await sleep(offMs);
  }
  return n;
}

scenario('long-file', 'a file going while N3LO keys 1.5 s bursts for 8 s (4 x the bound): never stuck, no line', async () => {
  await ensureMock();
  const st = N3LO;
  await waitFor(() => idle(st) && idle(W6ABC), 15000, 'both idle');
  const r = await api(st, 'POST', '/api/connect', { callsign: 'W6ABC' });
  check(r.status === 200, `connect: ${r.status}`);
  await waitFor(() => st.state.session === 'connected' && W6ABC.state.session === 'connected', 15000, 'N3LO <-> W6ABC');
  await sleep(800);
  const f = await api(st, 'POST', '/api/sendfile', Buffer.alloc(60000, 0x41), { 'Content-Type': 'application/octet-stream', 'X-Filename': 'long.txt', 'X-To': 'W6ABC' });
  check(f.status === 200, `sendfile: ${f.status} ${f.json && f.json.error ? f.json.error : ''}`);
  const n0 = stuckLines(st).length;
  let ever = false;
  const watchStuck = setInterval(() => { if (st.state.pttStuck) ever = true; }, 50);
  const n = await bursts('N3LO', 1500, 200, 8000);
  clearInterval(watchStuck);
  check(!ever && stuckLines(st).length === n0, `${n} bursts: pttStuck never (${ever}), ${stuckLines(st).length - n0} lines`);
  check(st.state.transfer || debugText(st).includes('long.txt'), `the file was going (${st.state.transfer ? `${st.state.transfer.done}/${st.state.transfer.size}` : 'done'})`);
  await api(st, 'POST', '/api/abort', {});
  await waitFor(() => idle(st), 20000, 'idle').catch(() => null);
});

scenario('digi-pairs', 'W6ABC as a digipeater (run.json digi): repeat-like PTT pairs for 6 s, no warning', async () => {
  await ensureMock();
  const st = W6ABC;
  await waitFor(() => st.state.digi === 'W6ABC', 6000, 'state.digi').catch(() => null);
  check(st.state.digi === 'W6ABC', `state.digi ${st.state.digi}`);
  const n0 = stuckLines(st).length;
  let ever = false;
  const watchStuck = setInterval(() => { if (st.state.pttStuck) ever = true; }, 50);
  const n = await bursts('W6ABC', 1800, 200, 6000);
  clearInterval(watchStuck);
  check(!ever && stuckLines(st).length === n0, `${n} pairs: never stuck, ${stuckLines(st).length - n0} lines`);
});

scenario('bounds', 'no override: narrow 0.25 s -> 9548 ms, wide 1.5 s -> 10414 ms (LONGEST_BURST_S + txDelay + 0.05 + 3 + 2)', async () => {
  await ensureMock();
  const on = Date.now();
  mock.setPtt('K1REAL', true);
  mock.setPtt('K2WID', true);
  await sleepUntil(on + 9000);
  check(!K1REAL.state.pttStuck && !K2WID.state.pttStuck, `9.0 s: neither (K1REAL ${!!K1REAL.state.pttStuck}, K2WID ${!!K2WID.state.pttStuck})`);
  await sleepUntil(on + 10000);
  check(K1REAL.state.pttStuck && !K2WID.state.pttStuck, `10.0 s: K1REAL only (K1REAL ${!!K1REAL.state.pttStuck}, K2WID ${!!K2WID.state.pttStuck})`);
  await sleepUntil(on + 11000);
  check(K1REAL.state.pttStuck && K2WID.state.pttStuck, `11.0 s: both (K2WID ${!!K2WID.state.pttStuck})`);
  const d1 = debugLines(K1REAL, /PTT stuck: .*\(bound 9548 ms: mode narrow, txDelay 0\.25 s\)/);
  const d2 = debugLines(K2WID, /PTT stuck: .*\(bound 10414 ms: mode wide, txDelay 1\.5 s\)/);
  check(d1.length === 1, `K1REAL debug: ${d1[0] || debugLines(K1REAL, /PTT stuck/).pop() || 'none'}`);
  check(d2.length === 1, `K2WID debug: ${d2[0] || debugLines(K2WID, /PTT stuck/).pop() || 'none'}`);
  const l1 = stuckLines(K1REAL);
  check(l1.length === 1 && Number(STUCK_RE.exec(l1[0].text)?.[1]) === 10, `K1REAL line says 10 s: ${l1.map((l) => l.text).join(' | ')}`);
  mock.setPtt('K1REAL', false);
  mock.setPtt('K2WID', false);
});

// ================================================================== B ==

// The fork's eprintln texts (vardefm-audio/src/lib.rs, v0.3.2-ortoo.6). Checked against the fork
// at the tag the installer ships (read only: git show) when it is next to this repo, as the build
// wants it; without it (another PC) these are used, and the run says so (review 1).
const FORK_AUDIO_FORMATS = [{ which: 'input', prefix: 'audio input error: ' }, { which: 'output', prefix: 'audio output error: ' }];
function forkAudioFormats() {
  const ps = fs.readFileSync(path.join(REPO, 'installer', 'build-installer.ps1'), 'utf8');
  const ver = /\$VardefmVersion = '([^']+)'/.exec(ps)[1];
  const fork = path.join(REPO, '..', 'vardeFM');
  if (!fs.existsSync(path.join(fork, '.git'))) return { ver, fmts: FORK_AUDIO_FORMATS, from: `the constants (no fork at ${fork})` };
  // (0.1.9) The tag v<version>, else (none yet) the fork commit build-installer.ps1 pins for it.
  const pinned = (/\$VardefmCommit = '([0-9a-f]{40})'/.exec(ps) || [])[1];
  const tagged = spawnSync('git', ['--no-optional-locks', '-C', fork, 'rev-parse', '--verify', '--quiet', `refs/tags/v${ver}^{commit}`], { encoding: 'utf8' }).status === 0;
  const ref = tagged || !pinned ? `v${ver}` : pinned;
  const r = spawnSync('git', ['--no-optional-locks', '-C', fork, 'show', `${ref}:crates/vardefm-audio/src/lib.rs`], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git show ${ref}:crates/vardefm-audio/src/lib.rs in ${fork}: ${(r.stderr || '').trim()}`);
  const fmts = [...r.stdout.matchAll(/eprintln!\("(audio (input|output) error: )\{e\}"\)/g)].map((m) => ({ which: m[2], prefix: m[1] }));
  return { ver, fmts, from: `the fork at ${ref}` };
}
// The Go Box's real modem log, 12-11 (modem-20261211-061556.txt): the Digirig gone, os error
// -2004287484 = 0x88890004 AUDCLNT_E_DEVICE_INVALIDATED; each stream its own text.
const ERR = {
  output: 'Failed to get current padding: OS Error -2004287484 (FormatMessageW() returned error 317) (os error -2004287484)',
  input: 'OS Error -2004287484 (FormatMessageW() returned error 317) (os error -2004287484)',
};
const logDir = (st) => path.join(st.dir, 'logs');
function newLog(st, name) {
  fs.mkdirSync(logDir(st), { recursive: true });
  const f = path.join(logDir(st), name);
  fs.writeFileSync(f, [
    `--- Ortoo modem log, 2026-12-11 09:10:00 -05:00 (times below in UTC): vardefm.exe radio --mode narrow`,
    '14:10:00.100Z VardeFM narrow mode',
    '14:10:00.101Z   audio in : USB Audio Device (48000 Hz)',
    '14:10:00.102Z   audio out: USB Audio Device (48000 Hz)',
    '14:10:00.103Z   PTT      : RTS on COM3',
    '',
  ].join('\r\n'));
  return f;
}
const append = (f, lines) => fs.appendFileSync(f, `${lines.join('\r\n')}\r\n`);
let child = null;

scenario('log-error', 'the fork\'s eprintln text in the running modem\'s log: one warn line, state.modemAudio', async () => {
  await ensureMock();
  const { fmts, from } = forkAudioFormats();
  const same = JSON.stringify([...fmts].sort((a, b) => a.which.localeCompare(b.which))) === JSON.stringify(FORK_AUDIO_FORMATS);
  check(same, `${from}: ${fmts.map((f) => `"${f.prefix}{e}"`).join(', ') || 'no audio error eprintln'}${same ? '' : ' (not FORK_AUDIO_FORMATS: the fork changed its wording)'}`);
  const st = N0LOG;
  writeRun(st, { modem: { pid: RUN_PID }, station: { mode: 'narrow', txDelay: 0.25 } });
  const f = newLog(st, 'modem-20261211-091000.txt');
  await sleep(1200);
  check(!st.state.modemAudio && !audioLines(st).length, 'startup lines only: nothing');
  const out_ = fmts.find((x) => x.which === 'output'); const in_ = fmts.find((x) => x.which === 'input');
  // (underrun) N3LO-7 on air 12-13: a burst of these at every modem start, the streams still
  // running: harmless, so no warning, no state.modemAudio (the page's "Audio?" dot), on both streams.
  const UNDERRUN = 'A buffer underrun or overrun occurred.';
  append(f, [`14:12:38.916Z ${in_.prefix}${UNDERRUN}`, `14:12:38.916Z ${in_.prefix}${UNDERRUN}`,
    `14:13:12.100Z ${out_.prefix}${UNDERRUN}`, `14:13:13.200Z ${in_.prefix}${UNDERRUN}`]);
  await sleep(1500);
  check(!st.state.modemAudio && !audioLines(st).length, `underrun or overrun lines: nothing (modemAudio ${JSON.stringify(st.state.modemAudio)}, ${audioLines(st).map((l) => `"${l.text}"`).join(' | ') || 'no line'})`);
  // The real 12-11 lines, its underrun first as in that log (ignored in the same read as the error).
  append(f, [`14:16:06.945Z ${in_.prefix}${UNDERRUN}`,
    `14:17:50.695Z ${out_.prefix}${ERR.output}`, `14:17:50.710Z ${in_.prefix}${ERR.input}`]);
  await waitFor(() => st.state.modemAudio, 3000, 'state.modemAudio').catch(() => null);
  await sleep(300);
  const ls = audioLines(st);
  // (stucktx-time) 14:17:50Z in December is 06:17:50 in Los Angeles; the debug lines stay UTC.
  check(ls.length === 1 && ls[0].text === AUDIO_TEXT('output', '06:17:50') && ls[0].tone === 'warn', `one warn line, local time: ${ls.map((l) => `"${l.text}"`).join(' | ') || 'none'}`);
  check(st.state.modemAudio && st.state.modemAudio.text === AUDIO_TEXT('output', '06:17:50'), `state.modemAudio ${JSON.stringify(st.state.modemAudio)}`);
  check(debugLines(st, /modem log: audio (output|input) error at 14:17:50 UTC: /).length === 2, 'debug: both error lines, in UTC');
});

scenario('log-once', 'more error lines for the same modem: no second line', async () => {
  await ensureMock();
  const st = N0LOG;
  const f = path.join(logDir(st), 'modem-20261211-091000.txt');
  append(f, [`14:18:20.000Z audio output error: ${ERR.output}`, '14:18:21.000Z some other line']);
  await sleep(1500);
  check(audioLines(st).length === 1 && st.state.modemAudio, `still one line (${audioLines(st).length})`);
});

scenario('log-new', 'another modem (run.json pid): cleared; an error in its new log: a new line', async () => {
  await ensureMock();
  const st = N0LOG;
  child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 120000)'], { stdio: 'ignore', windowsHide: true });
  writeRun(st, { modem: { pid: child.pid }, station: { mode: 'narrow', txDelay: 0.25 } });
  await waitFor(() => st.state.modemAudio === null, 3000, 'cleared').catch(() => null);
  check(st.state.modemAudio === null, `new modem: modemAudio ${JSON.stringify(st.state.modemAudio)}`);
  const f = newLog(st, 'modem-20261211-092000.txt');
  await sleep(1200);
  check(audioLines(st).length === 1, 'its startup lines: nothing new');
  append(f, [`14:25:01.000Z audio input error: ${ERR.input}`]);
  await waitFor(() => st.state.modemAudio, 3000, 'state.modemAudio').catch(() => null);
  const ls = audioLines(st);
  check(ls.length === 2 && ls[1].text === AUDIO_TEXT('input', '06:25:01'), `second line: ${ls.slice(1).map((l) => `"${l.text}"`).join(' | ') || 'none'}`);
});

scenario('log-gone', 'run.json removed: cleared, no line', async () => {
  await ensureMock();
  const st = N0LOG;
  const n0 = audioLines(st).length;
  fs.rmSync(path.join(st.dir, 'run.json'), { force: true });
  await waitFor(() => st.state.modemAudio === null, 3000, 'cleared').catch(() => null);
  check(st.state.modemAudio === null && audioLines(st).length === n0, `modemAudio ${JSON.stringify(st.state.modemAudio)}, ${audioLines(st).length - n0} new lines`);
});

scenario('log-restart', 'review 2: no modem, then a new one before its own log exists: the last log is not read for it; its own log\'s error: a line', async () => {
  await ensureMock();
  const st = N0LOG; // after log-gone: no run.json; the newest log (092000) holds an input error
  const n0 = audioLines(st).length;
  await sleep(1200); // a tick with no modem running
  const c2 = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 120000)'], { stdio: 'ignore', windowsHide: true });
  try {
    writeRun(st, { modem: { pid: c2.pid }, station: { mode: 'narrow', txDelay: 0.25 } });
    await sleep(1500);
    check(!st.state.modemAudio && audioLines(st).length === n0, `before its own log: nothing (${audioLines(st).length - n0} lines, modemAudio ${JSON.stringify(st.state.modemAudio)})`);
    const f = newLog(st, 'modem-20261211-094000.txt');
    append(f, [`14:41:00.000Z audio output error: ${ERR.output}`]);
    await waitFor(() => st.state.modemAudio, 3000, 'state.modemAudio').catch(() => null);
    const ls = audioLines(st).slice(n0);
    check(ls.length === 1 && ls[0].text === AUDIO_TEXT('output', '06:41:00'), `its own log: ${ls.map((l) => `"${l.text}"`).join(' | ') || 'none'}`);
  } finally { c2.kill(); fs.rmSync(path.join(st.dir, 'run.json'), { force: true }); }
});

scenario('log-off', 'no run.json, or a dead modem pid: an error in logs\\ shows nothing, no debug line', async () => {
  await ensureMock();
  const st = N0OFF;
  const f = newLog(st, 'modem-20261211-093000.txt');
  append(f, [`14:30:00.000Z audio output error: ${ERR.output}`]);
  await sleep(1500);
  check(!st.state.modemAudio && !audioLines(st).length, 'no run.json: nothing');
  const dead = spawnSync(process.execPath, ['-e', '0']).pid; // exited
  writeRun(st, { modem: { pid: dead }, station: {} });
  append(f, [`14:30:05.000Z audio output error: ${ERR.output}`]);
  await sleep(1500);
  check(!st.state.modemAudio && !audioLines(st).length, `dead modem pid ${dead}: nothing`);
  check(!debugLines(st, /modem log/).length, `no "modem log" debug line (${debugLines(st, /modem log/).pop() || 'none'})`);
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
  if (child) child.kill();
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
