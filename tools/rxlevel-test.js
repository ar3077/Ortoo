// rxlevel-test.js - the recording level (C:\temp\rxlevel-proposal.txt, 0.1.9): bin\ortoo-rxlevel.ps1
// and the server's part. Ortoo learns its own Windows recording level when it hands the radio over
// (Modem off, Stop Ortoo from the page) and when the Audio Level Check closes, the other program's
// (VARA FM's) when it takes the radio back (Turn modem on, Start) after a hand-over with the device
// unchanged, and asks before it sets one (or does it without asking once told to).
// NO REAL SOUND DEVICE: the script runs for real, but with -DevicesFile (ORTOO_RXLEVEL_FILE), a JSON
// file standing for the devices; Core Audio is never used. The device's name cannot exist on a PC
// ("Microphone (Ortoo Test Device)"). bin\ortoo-modem.ps1 and Stop are stubs (tools\modem-stub.js).
//
//   node tools/rxlevel-test.js [workdir] [--only name,name]
//
// A fake VardeFM N0RXL (command 7880, data 7881), KISS 7889, HTTP 3464. The scenarios run in order
// (each starts from where the one before left the level and settings.json).
//
//   script        the script alone: the name case ignored; a playback device of the same name never
//                 looked at or changed; Windows' "2- " prefix found; two of a name, or none: refused,
//                 nothing changed; -Set out of range refused; -Set -Unmute; coarse steps read back
//   first-off     nothing learned: Modem off at 65: 65 learned for Ortoo, the hand-over kept
//                 (armed: name, id), the "noted ... learns the other program's level" line, no question
//   nothing-on    nothing learned at all (settings fresh): Turn modem on runs no script
//   learn-other   off, the level 1 (VARA FM): Turn modem on: 1 learned for the other program; the
//                 question "The recording level is 1. Set it back to 65 for Ortoo?" [Set to 65]
//                 [Keep 1]; Set: 65, its line; a second answer refused
//   offer-off     Modem off at 65: "Ortoo noted the recording level of ...: 65. Set it to 1 for the
//                 other program (its level last time)?" [Set to 1] [Keep 65]; Set: 1, its line
//   keep-rule     Turn modem on at 1, Modem off with the question still open: Ortoo's level still 65;
//                 Turn modem on at 1, Keep, Modem off: Ortoo's level still 65, no question, nothing set
//   vara-name     VARAFM.exe seen while the modem is off: the level then learned is VARA FM's, and the
//                 next Modem off's question says "for VARA FM"; "Do this every time without asking"
//                 with Set: autoOn
//   auto          autoOn: Turn modem on sets 65 without a question; autoOff: Modem off sets VARA FM's
//   off-fails     Modem off fails (the modem still on): no hand-over: no script, nothing learned or
//                 set (also with autoOff), no question
//   device-change the device's Windows id changed (another USB port): the level found not learned,
//                 asked all the same; renamed "Microphone (2- ...)": Ortoo's level still applies,
//                 not learned for the other program either
//   muted         Turn modem on with the device muted: "The recording device is muted (level 1).
//                 Unmute it and set it back to 65 for Ortoo?" [Unmute and set to 65] [Keep]; Set
//                 unmutes; muted at Ortoo's own level: "Unmute it for Ortoo?" [Unmute] [Keep]
//   level-check   the Audio Level Check: closed unchanged at the other program's level: not learned;
//                 closed unchanged at 2 (within 1 of the other's): not learned either;
//                 changed while open (1 -> 3): learned, even within 1 of the other's (noted); 58
//                 learned; unchanged at Ortoo's: nothing new
//   stop          Stop Ortoo from the page with the box's checkbox ticked (rxOther): the other level
//                 set BEFORE Stop starts, Ortoo's noted, the hand-over kept; the next Start: the other
//                 level learned and the question; unticked: nothing set; the next Start at Ortoo's
//                 level: no question, the hand-over cleared
//   start-unarmed Start with no hand-over before, the level 7: asked, 7 not learned
//   switched-off  rxLevel.enabled false (Chat Setup): Modem off runs no script, says nothing
//   not-start     an Ortoo Start did not start (run.json names another pid): the Audio Level Check
//                 runs no script
//   read-fails    the level cannot be read: Modem off says why and where to set it in Windows
//   forget        Forget: the device's levels gone; Turn modem on runs no script
//   coarse        a USB codec with coarse steps: 65 reads back as 66: taken as set (+-1), its line
//                 says 66, no warning
//   others        the other recording device and the playback device kept their levels throughout
//
// Prints PASS/FAIL per scenario; exits 0 only if all pass.

'use strict';

const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');
const http = require('http');
const { spawn, execFileSync } = require('child_process');
const { fakeVarde } = require('./fake-modems');

const REPO = path.join(__dirname, '..');
const SERVER_JS = path.join(REPO, 'server.js');
const STUB = path.join(__dirname, 'modem-stub.js');
const RX_PS1 = path.join(REPO, 'bin', 'ortoo-rxlevel.ps1');
const CALL = 'N0RXL';
const CMD = 7880; const DATA = 7881; const KISS = 7889; const HTTP = 3464;
const DEV = 'Microphone (Ortoo Test Device)';
const DEV_ID = '{0.0.1.00000000}.{ortoo-test-aaaa}';

const args = process.argv.slice(2);
const onlyArg = args.indexOf('--only');
const only = onlyArg !== -1 ? args[onlyArg + 1].split(',') : null;
const want = (n) => !only || only.includes(n);
const workdir = args.find((a, i) => !a.startsWith('--') && args[i - 1] !== '--only')
  || fs.mkdtempSync(path.join(os.tmpdir(), 'ortoo-rxlevel-test-'));

const t0 = Date.now();
const out = (...p) => console.log(`[${String(((Date.now() - t0) / 1000).toFixed(1)).padStart(6)} s]`, ...p);
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
const J = (x) => JSON.stringify(x);

const dir = path.join(workdir, CALL);
const settingsPath = path.join(dir, 'settings.json');
const runPath = path.join(dir, 'run.json');
const planPath = path.join(workdir, 'stub-plan.json');
const stubLog = path.join(workdir, 'stub-calls.jsonl');
const varaFile = path.join(workdir, 'vara-exe.txt');
const devFile = path.join(workdir, 'devices.json');
const stopLog = path.join(workdir, 'stop-calls.jsonl');
const stopStub = path.join(workdir, 'stop-stub.js');
const files = path.join(dir, 'files');
fs.mkdirSync(files, { recursive: true });
fs.writeFileSync(path.join(dir, 'ortoo-modem.ps1'), '# stands in for bin\\ortoo-modem.ps1: never run (ORTOO_MODEM_CMD is a stub)\r\n');
fs.writeFileSync(path.join(dir, 'ortoo-stop.ps1'), '# stands in for bin\\ortoo-stop.ps1: never run (ORTOO_STOP_CMD is a stub)\r\n');
fs.writeFileSync(path.join(dir, 'station.json'), J({ audioIn: DEV, audioOut: 'Speakers (Ortoo Test Device)', ptt: 'none' }));
// Stop's stub: records the device's level at the moment Stop starts (the level must be set before).
fs.writeFileSync(stopStub, `'use strict';\nconst fs = require('fs');\nconst d = JSON.parse(fs.readFileSync(${J(devFile)}, 'utf8'));\nfs.appendFileSync(${J(stopLog)}, JSON.stringify({ at: Date.now(), level: d.capture[0].level, argv: process.argv.slice(2) }) + '\\n');\n`);
const noop = path.join(workdir, 'noop.js');
fs.writeFileSync(noop, "'use strict';\n");

// ------------------------------------------------------------- the devices --
const devices = (level, { muted = false, name = DEV, id = DEV_ID, extra = {} } = {}) => ({
  capture: [{ name, id, level, muted, ...extra }, { name: 'Line In (Other Interface)', id: '{0.0.1.00000000}.{ortoo-test-bbbb}', level: 30, muted: false }],
  render: [{ name: DEV, id: '{0.0.0.00000000}.{ortoo-test-cccc}', level: 99, muted: false }],
});
// The script may be writing the file this moment: read again until it parses.
function readDev() {
  for (let i = 0; ; i++) {
    try { return JSON.parse(fs.readFileSync(devFile, 'utf8').replace(/^\uFEFF/, '')); } catch (err) { if (i >= 50) throw err; }
    const until = Date.now() + 20; while (Date.now() < until) { /* a moment */ }
  }
}
const writeDev = (d) => fs.writeFileSync(devFile, J({ ...d, calls: (() => { try { return readDev().calls || 0; } catch { return 0; } })() }));
const level = () => readDev().capture[0].level;
const calls = () => readDev().calls || 0;
const setLevel = (n, o = {}) => { const d = readDev(); const c = d.capture[0]; writeDev({ ...d, capture: [{ ...c, level: n, ...o }, ...d.capture.slice(1)] }); };

// ------------------------------------------------- the three ports --
const f = fakeVarde(CMD, { goBox: false });
const kissSrv = net.createServer((s) => { s.on('error', () => {}); }).listen(KISS, '127.0.0.1');

// ----------------------------------------------------------------- Ortoo --
let proc = null;
let st = { state: null, logs: [] };
let finished = false;
const plan = (p) => fs.writeFileSync(planPath, J(p));
const readSettings = () => JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
const rx = () => readSettings().rxLevel || {};
const dev = () => (rx().devices || {})[DEV] || {};
function writeRun(pid) { fs.writeFileSync(runPath, J({ ortoo: { pid, started: new Date().toISOString(), exe: process.execPath } })); }

function startOrtoo(fresh) {
  if (fresh) {
    fs.writeFileSync(settingsPath, JSON.stringify({
      callsign: CALL, varaHost: '127.0.0.1', varaCmdPort: CMD, varaDataPort: DATA, httpPort: HTTP, listen: true, modem: 'auto',
      saveLog: false, autoDisconnectAfterFile: false, downloadDir: files, relayFiles: true, kissHost: '127.0.0.1', kissPort: KISS,
    }, null, 2));
  }
  st = { state: null, logs: [] };
  const o = fs.openSync(path.join(dir, 'server.out'), 'a');
  proc = spawn(process.execPath, [SERVER_JS], {
    env: { ...process.env, ORTOO_SETTINGS: settingsPath, PORT: String(HTTP), ORTOO_TIME_SCALE: '1',
      ORTOO_MODEM_CMD: STUB, ORTOO_MODEM_PS1: path.join(dir, 'ortoo-modem.ps1'), ORTOO_MODEM_STUB_PLAN: planPath, ORTOO_MODEM_STUB_LOG: stubLog,
      ORTOO_STOP_CMD: stopStub, ORTOO_STOP_PS1: path.join(dir, 'ortoo-stop.ps1'), ORTOO_SETUP_CMD: noop, ORTOO_VARA_EXE_FILE: varaFile,
      ORTOO_MODEM_POWER_WAIT_MS: '5000', ORTOO_RXLEVEL_PS1: RX_PS1, ORTOO_RXLEVEL_FILE: devFile, ORTOO_RXLEVEL_VARA_POLL_MS: '1000' },
    stdio: ['ignore', o, o], windowsHide: true,
  });
  writeRun(proc.pid);
  watch();
}
function stopOrtoo() {
  return new Promise((resolve) => {
    if (!proc || proc.exitCode !== null || proc.signalCode !== null) { resolve(); return; }
    proc.once('exit', () => resolve());
    proc.kill();
  });
}
function watch() {
  const me = proc;
  const retry = () => { if (!finished && proc === me) setTimeout(() => { if (proc === me) watch(); }, 300); };
  const req = http.get({ host: '127.0.0.1', port: HTTP, path: '/api/events' }, (res) => {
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
        if (ev[1] === 'init') { st.state = d.state; for (const l of d.log || []) st.logs.push({ ...l, at: Date.now() }); }
        if (ev[1] === 'state') st.state = d;
        if (ev[1] === 'log') st.logs.push({ ...d, at: Date.now() });
      }
    });
    res.on('end', retry);
    res.on('error', retry);
  });
  req.on('error', retry);
}
function api(method, p, body) {
  return new Promise((resolve) => {
    const data = body === undefined ? null : Buffer.from(J(body));
    const req = http.request({ host: '127.0.0.1', port: HTTP, path: p, method, headers: data ? { 'Content-Type': 'application/json', 'Content-Length': data.length } : {} }, (res) => {
      let b = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { b += c; });
      res.on('end', () => { let j = null; try { j = JSON.parse(b); } catch { /* text */ } resolve({ status: res.statusCode, json: j, body: b }); });
    });
    req.on('error', (err) => resolve({ status: 0, json: null, body: err.message }));
    if (data) req.write(data);
    req.end();
  });
}
async function becomes(fn, ms, step = 100) {
  const end = Date.now() + ms;
  for (;;) {
    let v = false;
    try { v = await fn(); } catch { v = false; }
    if (v) return true;
    if (Date.now() >= end) return false;
    await sleep(step);
  }
}
const online = () => st.state && st.state.vara === 'online';
const off = () => st.state && st.state.modemOff;
const q = () => st.state && st.state.rxLevel;
const logSince = (at) => st.logs.filter((l) => l.at >= at).map((l) => l.text);
const hasLine = (at, re) => logSince(at).some((t) => re.test(t));
const debugLog = () => { try { return fs.readFileSync(path.join(dir, 'ortoo-debug.log'), 'utf8'); } catch { return ''; } };

// ------------------------------------------------------------- scenarios --
let fails = 0;
let cur = null;
function check(ok, what) { out(`   ${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) cur.ok = false; }
async function scenario(name, title, fn) {
  if (!want(name)) return;
  cur = { ok: true };
  out(`--- ${name}: ${title}`);
  try { await fn(); } catch (err) { check(false, `error: ${err.stack || err.message}`); }
  out(`${cur.ok ? 'PASS' : 'FAIL'}  ${name}: ${title}`);
  if (!cur.ok) fails++;
}
// The script's runs settle (a hand-over or take-back reads, then may ask or set).
const settle = () => sleep(300);
async function quiet(ms = 1500) { // no script run for ms
  let c = calls();
  for (;;) { await sleep(ms); const n = calls(); if (n === c) return; c = n; }
}
async function modemOff() {
  if (!online()) await becomes(online, 15000);
  plan({ off: { code: 0 } });
  const c = calls();
  const r = await api('POST', '/api/modem', { on: false });
  await becomes(() => off() && off().phase === 'off', 8000);
  await becomes(() => calls() > c, 8000);
  await quiet();
  return r;
}
async function modemOn() {
  plan({ on: { code: 0 } });
  const c = calls();
  const r = await api('POST', '/api/modem', { on: true, anyway: true });
  await becomes(() => !off(), 8000);
  await becomes(() => calls() > c, 4000);
  await quiet();
  return r;
}
const answer = (set, always) => api('POST', '/api/rxlevel', { action: 'answer', id: q() && q().id, set, ...(always ? { always: true } : {}) });
async function restart(at) {
  await stopOrtoo();
  // As Start does before it starts Ortoo: the modem off mark cleared (Start starts the modem).
  fs.writeFileSync(settingsPath, J({ ...readSettings(), modemOff: false }));
  startOrtoo(false);
  await becomes(() => st.state, 10000);
  void at;
}

function ps(argv) {
  try { return { code: 0, out: execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', RX_PS1, ...argv], { encoding: 'utf8', windowsHide: true }).trim() }; } catch (err) { return { code: err.status, out: String(err.stdout || '').trim() }; }
}

(async () => {
  fs.writeFileSync(varaFile, 'no-such-varafm.exe');
  writeDev(devices(65));
  plan({});

  await scenario('script', 'the script alone (devices file): name, playback ignored, "2- ", refusals, set, unmute, coarse steps', async () => {
    const sf = path.join(workdir, 'script-devices.json');
    const put = (d) => fs.writeFileSync(sf, J(d));
    const get = () => JSON.parse(fs.readFileSync(sf, 'utf8').replace(/^\uFEFF/, ''));
    put(devices(65));
    let r = ps(['-Name', 'MICROPHONE (ortoo test device)', '-DevicesFile', sf]);
    let j = JSON.parse(r.out);
    check(r.code === 0 && j.ok && j.name === DEV && j.id === DEV_ID && j.level === 65 && j.muted === false && j.was === undefined, `read, the name's case ignored: ${r.out}`);
    r = ps(['-Name', DEV, '-Set', '40', '-DevicesFile', sf]);
    j = JSON.parse(r.out);
    const g = get();
    check(r.code === 0 && j.level === 40 && j.was === 65 && g.capture[0].level === 40, `-Set 40: 40, was 65 (${r.out})`);
    check(g.render[0].level === 99 && g.capture[1].level === 30, `the playback device of the same name and the other recording device untouched (${J(g.render[0])}, ${J(g.capture[1])})`);
    check(g.calls === 2, `every run counted (calls ${g.calls})`);
    put(devices(50, { name: 'Microphone (2- Ortoo Test Device)' }));
    r = ps(['-Name', DEV, '-DevicesFile', sf]);
    j = JSON.parse(r.out);
    check(r.code === 0 && j.name === 'Microphone (2- Ortoo Test Device)' && j.level === 50, `Windows' "2- " prefix after a re-plug: found (${r.out})`);
    const two = devices(50);
    two.capture.push({ ...two.capture[0], id: 'other-id' });
    put(two);
    r = ps(['-Name', DEV, '-Set', '10', '-DevicesFile', sf]);
    check(r.code === 1 && /two recording devices are named/.test(r.out) && get().capture[0].level === 50, `two of the name: refused, nothing set (${r.out})`);
    put({ capture: [], render: [{ name: DEV, id: 'r', level: 70, muted: false }] });
    r = ps(['-Name', DEV, '-Set', '10', '-DevicesFile', sf]);
    check(r.code === 1 && /no recording device named/.test(r.out) && get().render[0].level === 70, `only a playback device of the name: "no recording device named ...", it untouched (${r.out})`);
    put(devices(50, { muted: true }));
    r = ps(['-Name', DEV, '-Set', '101', '-DevicesFile', sf]);
    check(r.code === 1 && /not 0 to 100/.test(r.out) && get().capture[0].level === 50, `-Set 101 refused (${r.out})`);
    r = ps(['-Name', DEV, '-Set', '65', '-DevicesFile', sf]);
    j = JSON.parse(r.out);
    check(j.level === 65 && j.muted === true && j.wasMuted === true, `-Set without -Unmute: still muted (${r.out})`);
    r = ps(['-Name', DEV, '-Set', '65', '-Unmute', '-DevicesFile', sf]);
    j = JSON.parse(r.out);
    check(j.level === 65 && j.muted === false && j.wasMuted === true && get().capture[0].muted === false, `-Set -Unmute: unmuted (${r.out})`);
    put(devices(30, { extra: { step: 3 } }));
    r = ps(['-Name', DEV, '-Set', '65', '-DevicesFile', sf]);
    j = JSON.parse(r.out);
    check(j.level === 66, `coarse steps: 65 reads back as 66 (${r.out})`);
  });

  startOrtoo(true);
  check0: {
    cur = { ok: true };
    const up = await becomes(online, 20000);
    out(`Ortoo up and connected: ${up}`);
    if (!up) { out('FAIL  setup: Ortoo did not connect to the fake modem'); fails++; break check0; }
  }

  await scenario('nothing-on', 'nothing learned: Turn modem on runs no script', async () => {
    await modemOff();
    const s = rx();
    // As if nothing had been learned at that Modem off either.
    fs.writeFileSync(settingsPath, J({ ...readSettings(), rxLevel: {} }));
    await restart();
    const c = calls();
    await becomes(() => off(), 5000);
    plan({ on: { code: 0 } });
    await api('POST', '/api/modem', { on: true, anyway: true });
    await becomes(() => !off(), 8000);
    await sleep(2500);
    check(calls() === c, `no script run (calls ${c} -> ${calls()})`);
    check(!q(), `no question (${J(q())})`);
    void s;
  });

  await scenario('first-off', 'Modem off with nothing learned: 65 learned for Ortoo, the hand-over kept, the line, no question', async () => {
    setLevel(65);
    const at = Date.now();
    await modemOff();
    check(dev().ortoo === 65 && dev().other === undefined, `settings.json: Ortoo 65, no other level (${J(dev())})`);
    check(rx().armed && rx().armed.name === DEV && rx().armed.id === DEV_ID && rx().armed.vara === false, `the hand-over kept: name, id (${J(rx().armed)})`);
    check(hasLine(at, /^Recording level 65 noted for Ortoo \(Microphone \(Ortoo Test Device\)\)\. Ortoo learns the other program's level when it takes the radio back: Turn modem on, or Start Ortoo\.$/), `the "noted" line (${J(logSince(at))})`);
    check(!q(), `no question (${J(q())})`);
    const v = await api('GET', '/api/rxlevel');
    check(v.json && v.json.active === true && v.json.device === DEV && v.json.ortoo === 65 && v.json.other === null, `GET /api/rxlevel (${v.body})`);
  });

  await scenario('learn-other', 'Turn modem on at 1: 1 learned for the other program, the question, Set: 65', async () => {
    setLevel(1);
    const at = Date.now();
    await modemOn();
    check(dev().other === 1 && dev().otherVara === false && dev().ortoo === 65, `settings.json: other 1 (not VARA FM), Ortoo 65 (${J(dev())})`);
    check(rx().armed === undefined, `the hand-over cleared (${J(rx().armed)})`);
    const x = q() || {};
    check(x.dir === 'on' && x.text === 'The recording level is 1. Set it back to 65 for Ortoo?', `the question: "${x.text}"`);
    check(x.hint === 'Microphone (Ortoo Test Device). 65 is the level Ortoo had when you last used it.', `its hint: "${x.hint}"`);
    check(x.setLabel === 'Set to 65' && x.keepLabel === 'Keep 1', `its buttons: [${x.setLabel}] [${x.keepLabel}]`);
    check(level() === 1, `nothing set before the answer (${level()})`);
    const old = x.id;
    const r = await answer(true);
    check(r.status === 200, `Set: 200 (${r.status} ${r.body})`);
    await settle();
    check(level() === 65, `the level now 65 (${level()})`);
    check(hasLine(at, /^Recording level set to 65 for Ortoo \(it was 1\)\.$/), `the line "Recording level set to 65 for Ortoo (it was 1)." (${J(logSince(at))})`);
    check(!q(), `the question gone (${J(q())})`);
    const r2 = await api('POST', '/api/rxlevel', { action: 'answer', id: old, set: true });
    check(r2.status === 409 && /no longer open/.test(r2.body), `a second answer: 409 (${r2.status} ${r2.body})`);
    check(rx().autoOn !== true, `autoOn not set (${J(rx().autoOn)})`);
  });

  await scenario('offer-off', 'Modem off at 65: the question for the other program, Set: 1', async () => {
    const at = Date.now();
    await modemOff();
    const x = q() || {};
    check(x.dir === 'off' && x.text === 'Ortoo noted the recording level of Microphone (Ortoo Test Device): 65. Set it to 1 for the other program (its level last time)?', `the question: "${x.text}"`);
    check(x.setLabel === 'Set to 1' && x.keepLabel === 'Keep 65', `its buttons: [${x.setLabel}] [${x.keepLabel}]`);
    check(dev().ortoo === 65 && rx().armed && rx().armed.id === DEV_ID, `Ortoo 65, the hand-over kept (${J(rx())})`);
    await answer(true);
    await settle();
    check(level() === 1, `the level now 1 (${level()})`);
    check(hasLine(at, /^Recording level set to 1 for the other program \(it was 65\)\.$/), `the line (${J(logSince(at))})`);
  });

  await scenario('keep-rule', 'the other program\'s level is never learned for Ortoo at Modem off: question open, or after Keep', async () => {
    let at = Date.now();
    await modemOn();
    check(q() && q().dir === 'on' && q().level === 1, `Turn modem on at 1: the question (${J(q() && q().text)})`);
    await modemOff(); // the question still open
    check(dev().ortoo === 65, `Modem off with the question open: Ortoo's level still 65 (${J(dev())})`);
    check(!q() && level() === 1, `no question (the level is the other program's already), nothing set (${J(q())}, ${level()})`);
    check(!hasLine(at, /noted for Ortoo/), `no "noted" line (${J(logSince(at))})`);
    at = Date.now();
    await modemOn();
    check(q() && q().dir === 'on', `Turn modem on at 1: the question (${J(q() && q().text)})`);
    const r = await answer(false);
    check(r.status === 200 && !q() && level() === 1, `Keep: nothing set (${r.status}, ${level()})`);
    check(hasLine(at, /^Modem on/) && !hasLine(at, /Recording level set/), `no "set" line (${J(logSince(at))})`);
    await modemOff();
    check(dev().ortoo === 65, `then Modem off: Ortoo's level is still 65 (${J(dev())})`);
    check(!q() && level() === 1, `no question, nothing set (${J(q())}, ${level()})`);
  });

  await scenario('vara-name', 'VARAFM.exe seen while off: VARA FM\'s level, "for VARA FM"; always with Set: autoOn', async () => {
    fs.writeFileSync(varaFile, 'node.exe'); // node runs (this test): taken for VARA FM
    check(await becomes(() => rx().armed && rx().armed.vara === true, 5000), `seen while the modem is off: armed.vara (${J(rx().armed)})`);
    fs.writeFileSync(varaFile, 'no-such-varafm.exe');
    setLevel(2);
    await modemOn();
    check(dev().other === 2 && dev().otherVara === true, `2 learned for VARA FM (${J(dev())})`);
    const r = await answer(true, true);
    await settle();
    check(r.status === 200 && level() === 65 && rx().autoOn === true && rx().autoOff !== true, `Set with "Do this every time without asking": 65, autoOn (${level()}, ${J(rx())})`);
    await modemOff();
    const x = q() || {};
    check(x.text === 'Ortoo noted the recording level of Microphone (Ortoo Test Device): 65. Set it to 2 for VARA FM (its level last time)?', `the next Modem off: "${x.text}"`);
    await answer(false);
    check(level() === 65, `Keep: still 65 (${level()})`);
    const v = await api('GET', '/api/rxlevel');
    check(v.json && v.json.otherName === 'VARA FM' && v.json.other === 2 && v.json.autoOn === true, `GET /api/rxlevel (${v.body})`);
  });

  await scenario('auto', 'autoOn: Turn modem on sets 65, no question; autoOff: Modem off sets the other program\'s', async () => {
    setLevel(2);
    let at = Date.now();
    await modemOn();
    check(!q() && level() === 65, `no question, 65 set (${J(q())}, ${level()})`);
    check(hasLine(at, /^Recording level set to 65 for Ortoo \(it was 2\)\.$/), `its line (${J(logSince(at))})`);
    const o = await api('POST', '/api/rxlevel', { action: 'options', autoOff: true });
    check(o.status === 200 && rx().autoOff === true, `options autoOff: saved (${o.body})`);
    at = Date.now();
    await modemOff();
    check(!q() && level() === 2, `Modem off: no question, 2 set (${J(q())}, ${level()})`);
    // The Turn modem on above learned 2 afresh with VARA FM not seen since: "the other program" now.
    check(hasLine(at, /^Recording level set to 2 for the other program \(it was 65\)\.$/), `its line: for the other program (VARA FM not seen since the last hand-over) (${J(logSince(at))})`);
    const o2 = await api('POST', '/api/rxlevel', { action: 'options', autoOff: false, autoOn: false });
    check(o2.status === 200 && rx().autoOff === false && rx().autoOn === false, `both back to asking (${o2.body})`);
    const bad = await api('POST', '/api/rxlevel', { action: 'options', autoOn: 'yes' });
    check(bad.status === 400, `a non-boolean refused (${bad.status})`);
  });

  await scenario('off-fails', 'Modem off fails (the modem still on): no hand-over, nothing learned or set, also with autoOff', async () => {
    setLevel(2);
    await modemOn();
    if (q()) await answer(true);
    await settle();
    await api('POST', '/api/rxlevel', { action: 'options', autoOff: true });
    const c = calls();
    const at = Date.now();
    plan({ off: { code: 2, summary: 'The modem could not be stopped.', details: ['Press Ctrl+C in the modem window.'] } });
    await api('POST', '/api/modem', { on: false });
    check(await becomes(() => hasLine(at, /^Modem off failed/), 8000), 'Modem off failed');
    await becomes(() => !off(), 5000);
    await sleep(2500);
    check(calls() === c && level() === 65 && !q() && rx().armed === undefined, `no script, still 65, no question, no hand-over (calls ${c} -> ${calls()}, ${level()}, ${J(rx().armed)})`);
    check(!hasLine(at, /[Rr]ecording level/), `nothing said about the level (${J(logSince(at))})`);
    await api('POST', '/api/rxlevel', { action: 'options', autoOff: false });
    await modemOff();
    if (q()) await answer(false);
  });

  await scenario('device-change', 'another USB port (new id) or a "2- " name: not learned for the other program, asked all the same', async () => {
    writeDev(devices(100, { id: '{0.0.1.00000000}.{ortoo-test-zzzz}' }));
    let at = Date.now();
    await modemOn();
    check(dev().other === 2, `the other level not learned: still 2 (${J(dev())})`);
    check(/nothing learned for the other program \(the device changed\)/.test(debugLog()), 'the debug log says why');
    const x = q() || {};
    check(x.text === 'The recording level is 100. Set it back to 65 for Ortoo?', `asked: "${x.text}"`);
    await answer(true);
    await settle();
    check(level() === 65, `Set: 65 (${level()})`);
    await modemOff();
    check(q() && q().dir === 'off', `Modem off: the question (${J(q() && q().text)})`);
    await answer(false);
    writeDev(devices(7, { name: 'Microphone (2- Ortoo Test Device)', id: '{0.0.1.00000000}.{ortoo-test-yyyy}' }));
    at = Date.now();
    await modemOn();
    check(dev().other === 2 && dev().ortoo === 65, `renamed "2- ": Ortoo's 65 applies, 7 not learned (${J(dev())})`);
    const y = q() || {};
    check(y.text === 'The recording level is 7. Set it back to 65 for Ortoo?' && y.hint === 'Microphone (2- Ortoo Test Device). 65 is the level Ortoo had when you last used it.', `asked with the device's name now: "${y.text}" / "${y.hint}"`);
    await answer(true);
    await settle();
    check(level() === 65, `Set: 65 (${level()})`);
    await modemOff();
    if (q()) await answer(false);
    writeDev(devices(9, { name: DEV, id: '{0.0.1.00000000}.{ortoo-test-yyyy}' })); // the same Windows id, another name
    await modemOn();
    check(dev().other === 2 && q() && q().level === 9, `the same id under another name: 9 not learned, asked (${J(dev())}, ${J(q() && q().text)})`);
    await answer(true);
    await settle();
    writeDev(devices(65));
    void at;
  });

  await scenario('muted', 'muted at Turn modem on: asked to unmute; Set unmutes', async () => {
    await modemOff();
    if (q()) await answer(false);
    setLevel(1, { muted: true });
    const at = Date.now();
    await modemOn();
    const x = q() || {};
    check(x.text === 'The recording device is muted (level 1). Unmute it and set it back to 65 for Ortoo?', `"${x.text}"`);
    check(x.setLabel === 'Unmute and set to 65' && x.keepLabel === 'Keep', `[${x.setLabel}] [${x.keepLabel}]`);
    await answer(true);
    await settle();
    const d = readDev().capture[0];
    check(d.level === 65 && d.muted === false, `65, unmuted (${J(d)})`);
    check(hasLine(at, /^Recording level set to 65 for Ortoo \(it was 1\); unmuted\.$/), `its line (${J(logSince(at))})`);
    check(dev().other === 1, `1 learned for the other program (${J(dev())})`);
    await modemOff();
    if (q()) await answer(false);
    setLevel(65, { muted: true });
    const at2 = Date.now();
    await modemOn();
    const y = q() || {};
    check(y.text === 'The recording device is muted (level 65). Unmute it for Ortoo?' && y.setLabel === 'Unmute' && y.keepLabel === 'Keep', `muted at Ortoo's own level: "${y.text}" [${y.setLabel}] [${y.keepLabel}]`);
    await answer(true);
    await settle();
    check(readDev().capture[0].muted === false && hasLine(at2, /^Recording level set to 65 for Ortoo \(it was 65\); unmuted\.$/), `Unmute: unmuted, its line (${J(logSince(at2))})`);
    check(dev().other === 1, `65 not learned for the other program (${J(dev())})`);
  });

  await scenario('level-check', 'the Audio Level Check: only a change made in it learns a level within 1 of the other\'s', async () => {
    const lv = async (fn) => {
      await api('POST', '/api/rxlevel', { action: 'lvOpen', id: 'tab-1' });
      await sleep(200);
      if (fn) { await quiet(800); fn(); }
      const r = await api('POST', '/api/rxlevel', { action: 'lvClose', id: 'tab-1' });
      return r.json || {};
    };
    setLevel(1);
    let r = await lv(null);
    check(r.noted === undefined && dev().ortoo === 65, `closed unchanged at the other's level (1): not learned (${J(r)}, ${J(dev())})`);
    setLevel(2);
    r = await lv(null);
    check(r.noted === undefined && dev().ortoo === 65, `closed unchanged at 2, within 1 of the other's (1): not learned (${J(r)}, ${J(dev())})`);
    setLevel(1);
    r = await lv(() => setLevel(2));
    check(r.noted === 2 && dev().ortoo === 2, `1 -> 2 while open (still within 1 of the other's): 2 learned (${J(r)}, ${J(dev())})`);
    setLevel(1);
    r = await lv(() => setLevel(3));
    check(r.noted === 3 && dev().ortoo === 3, `1 -> 3 while open: 3 learned (${J(r)}, ${J(dev())})`);
    r = await lv(() => setLevel(58));
    check(r.noted === 58 && dev().ortoo === 58, `3 -> 58: learned (${J(r)})`);
    r = await lv(null);
    check(r.noted === undefined, `unchanged at Ortoo's own level: nothing new (${J(r)})`);
    setLevel(65);
    r = await lv(null);
    check(r.noted === 65 && dev().ortoo === 65, `set in Windows while Ortoo used it (65), closed unchanged: learned, not the other's (${J(r)})`);
    await api('POST', '/api/rxlevel', { action: 'lvOpen', id: 'tab-3' });
    await quiet(800);
    await modemOff();
    if (q()) await answer(false);
    setLevel(1); // VARA FM's level, set while the modem is off
    r = (await api('POST', '/api/rxlevel', { action: 'lvClose', id: 'tab-3' })).json || {};
    check(r.noted === undefined && dev().ortoo === 65, `opened before Modem off, closed after it at VARA FM's level: not learned (${J(r)}, ${J(dev())})`);
    setLevel(65);
    await modemOn();
    await api('POST', '/api/rxlevel', { action: 'lvOpen', id: 'tab-4' });
    await quiet(800);
    await modemOff();
    if (q()) await answer(false);
    setLevel(1);
    await modemOn();
    if (q()) await answer(false); // Keep 1
    r = (await api('POST', '/api/rxlevel', { action: 'lvClose', id: 'tab-4' })).json || {};
    check(r.noted === undefined && dev().ortoo === 65, `opened before Modem off, closed after Turn modem on (Keep 1): not learned (${J(r)}, ${J(dev())})`);
    setLevel(65);
    const none = await api('POST', '/api/rxlevel', { action: 'lvClose', id: 'never-opened' });
    check(none.status === 200 && !none.json.noted, `a close without an open: nothing (${none.body})`);
  });

  await scenario('stop', 'Stop from the page: the box\'s checkbox; the next Start learns the other level and asks', async () => {
    setLevel(65);
    let at = Date.now();
    let r = await api('POST', '/api/stop', { rxOther: true });
    check(r.status === 202, `Stop {rxOther: true}: 202 (${r.status} ${r.body})`);
    await becomes(() => fs.existsSync(stopLog), 5000);
    const sc = fs.readFileSync(stopLog, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    check(sc.length === 1 && sc[0].level === 1, `the level was 1 when Stop started (${J(sc)})`);
    check(hasLine(at, /^Recording level set to 1 for the other program \(it was 65\)\.$/), `its line (${J(logSince(at))})`);
    check(dev().ortoo === 65 && rx().armed && rx().armed.id === DEV_ID, `Ortoo 65 noted, the hand-over kept (${J(rx())})`);
    at = Date.now();
    await restart();
    check(await becomes(() => q(), 15000), 'the next Start: a question');
    const x = q() || {};
    check(x.text === 'The recording level is 1. Set it back to 65 for Ortoo?', `"${x.text}"`);
    check(dev().other === 1 && rx().armed === undefined, `1 learned, the hand-over cleared (${J(rx())})`);
    await answer(true);
    await settle();
    check(level() === 65, `Set: 65 (${level()})`);
    await becomes(online, 15000);
    await modemOff(); // then Stop while the modem is off, VARA FM seen meanwhile
    if (q()) await answer(false);
    fs.writeFileSync(varaFile, 'node.exe');
    check(await becomes(() => rx().armed && rx().armed.vara === true, 5000), `VARA FM seen while off (${J(rx().armed)})`);
    fs.writeFileSync(varaFile, 'no-such-varafm.exe');
    r = await api('POST', '/api/stop', { rxOther: false });
    check(r.status === 202 && level() === 65, `Stop {rxOther: false}: nothing set (${r.status}, ${level()})`);
    check(!q(), `no question (${J(q())})`);
    check(rx().armed && rx().armed.id === DEV_ID && rx().armed.vara === true, `the hand-over kept, VARA FM's sighting too (${J(rx().armed)})`);
    fs.rmSync(stopLog, { force: true });
    await restart();
    await sleep(6000);
    await quiet();
    check(!q() && rx().armed === undefined && dev().other === 1, `the next Start at Ortoo's level: no question, the hand-over cleared, nothing learned (${J(q())}, ${J(rx())})`);
  });

  await scenario('start-unarmed', 'Start with no hand-over before, the level 7: asked, not learned', async () => {
    await stopOrtoo(); // as a crash: no hand-over
    setLevel(7);
    startOrtoo(false);
    check(await becomes(() => q(), 15000), 'a question');
    check(q() && q().text === 'The recording level is 7. Set it back to 65 for Ortoo?', `"${q() && q().text}"`);
    check(dev().other === 1, `7 not learned (${J(dev())})`);
    await answer(true);
    await settle();
    check(level() === 65, `Set: 65 (${level()})`);
  });

  await scenario('switched-off', 'enabled false: no script at Modem off, nothing said', async () => {
    await becomes(online, 15000);
    await api('POST', '/api/rxlevel', { action: 'options', enabled: false });
    const c = calls();
    const at = Date.now();
    plan({ off: { code: 0 } });
    await api('POST', '/api/modem', { on: false });
    await becomes(() => off() && off().phase === 'off', 8000);
    await sleep(2500);
    check(calls() === c && !q(), `no script, no question (calls ${c} -> ${calls()})`);
    check(!hasLine(at, /[Rr]ecording level/), `nothing said (${J(logSince(at))})`);
    const v = await api('GET', '/api/rxlevel');
    check(v.json && v.json.enabled === false && v.json.active === false, `GET /api/rxlevel (${v.body})`);
    await api('POST', '/api/rxlevel', { action: 'options', enabled: true });
    await modemOn();
  });

  await scenario('not-start', 'not started by Start: the Audio Level Check runs no script', async () => {
    writeRun(process.pid);
    const c = calls();
    await api('POST', '/api/rxlevel', { action: 'lvOpen', id: 'tab-2' });
    const r = await api('POST', '/api/rxlevel', { action: 'lvClose', id: 'tab-2' });
    await sleep(1000);
    check(calls() === c && !r.json.noted, `no script (calls ${c} -> ${calls()})`);
    writeRun(proc.pid);
  });

  await scenario('read-fails', 'the level cannot be read: Modem off says why and where', async () => {
    setLevel(65);
    await modemOff();
    check(q() && q().dir === 'off', `Modem off: the question for the other program (${J(q() && q().text)})`);
    const d = readDev();
    writeDev({ ...d, fail: 'Reading the level failed (0x88890004)' });
    await modemOn();
    check(!q(), `Turn modem on, the read fails: that question is gone (${J(q())})`);
    const d1 = readDev();
    delete d1.fail;
    writeDev(d1);
    setLevel(1);
    await modemOff();
    await modemOn();
    check(q() && q().dir === 'on', `Turn modem on at 1: the question for Ortoo (${J(q() && q().text)})`);
    const old = q().id;
    writeDev({ ...readDev(), fail: 'Reading the level failed (0x88890004)' });
    const at = Date.now();
    await modemOff();
    check(!q(), `Modem off, the read fails: the question for Ortoo is gone (${J(q())})`);
    const stale = await api('POST', '/api/rxlevel', { action: 'answer', id: old, set: true });
    check(stale.status === 409, `its answer refused (${stale.status})`);
    check(hasLine(at, /^The recording level could not be read \(Reading the level failed \(0x88890004\)\)\. Set it in Windows: Win\+R, mmsys\.cpl, Recording, Microphone \(Ortoo Test Device\), Properties, Levels\.$/), `the line (${J(logSince(at))})`);
    const w = st.logs.find((l) => l.at >= at && /could not be read/.test(l.text));
    check(w && w.tone === 'warn', `a warning (${J(w)})`);
    const nd = readDev();
    delete nd.fail;
    writeDev(nd);
    setLevel(65);
    await modemOn();
    if (q()) await answer(false);
  });

  await scenario('forget', 'Forget: the levels gone; Turn modem on runs no script', async () => {
    const r = await api('POST', '/api/rxlevel', { action: 'forget' });
    check(r.status === 200 && r.json.ortoo === null && r.json.other === null && dev().ortoo === undefined, `forgotten (${r.body}, ${J(rx())})`);
    plan({ off: { code: 0 } });
    await api('POST', '/api/modem', { on: false });
    await becomes(() => off() && off().phase === 'off', 8000);
    await quiet();
    // Modem off learned 65 again; forget it while off, then Turn modem on.
    await api('POST', '/api/rxlevel', { action: 'forget' });
    const c = calls();
    plan({ on: { code: 0 } });
    await api('POST', '/api/modem', { on: true, anyway: true });
    await becomes(() => !off(), 8000);
    await sleep(2500);
    check(calls() === c && !q(), `no script, no question (calls ${c} -> ${calls()})`);
  });

  await scenario('coarse', 'a USB codec with coarse steps: 65 reads back as 66, taken as set (within 1), no warning', async () => {
    writeDev(devices(65, { extra: { step: 3 } }));
    await modemOff(); // nothing learned (forget): 65 noted
    setLevel(10);
    const at = Date.now();
    await modemOn();
    check(q() && q().text === 'The recording level is 10. Set it back to 65 for Ortoo?', `asked (${J(q() && q().text)})`);
    await answer(true);
    await settle();
    check(level() === 66, `66 (${level()})`);
    check(hasLine(at, /^Recording level set to 66 for Ortoo \(it was 10\)\.$/) && !hasLine(at, /could not be set/), `"Recording level set to 66 for Ortoo (it was 10).", no warning (${J(logSince(at))})`);
    writeDev(devices(65));
  });

  await scenario('others', 'the other recording device and the playback device kept their levels', async () => {
    const d = readDev();
    check(d.capture[1].level === 30 && d.render[0].level === 99 && d.render[0].muted === false, `${J(d.capture[1])}, ${J(d.render[0])}`);
  });

  finished = true;
  await stopOrtoo();
  f.close && f.close();
  kissSrv.close();
  out(fails ? `${fails} scenario(s) FAILED` : 'all scenarios passed');
  process.exit(fails ? 1 : 0);
})();
