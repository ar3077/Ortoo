// modemoff-test.js - Modem off, the server part (C:\temp\modem-off-proposal.txt V1, part a): while the
// modem is off Ortoo opens NO connection to the modem's command, data or KISS port and runs no retry
// (VARA FM may be listening there), from the moment Modem off is asked until Turn modem on has
// started the modem again; the mark (settings.json "modemOff") keeps it so over a restart of Ortoo.
// bin\ortoo-modem.ps1 is a stub here (tools\modem-stub.js, ORTOO_MODEM_CMD): it writes the result
// file <data>\modem-power.json as the script does.
//
//   node tools/modemoff-test.js [workdir] [--only name,name]
//
// A fake VardeFM N0OFF (command 7860, data 7861), a KISS listener on 7869, HTTP 3462; every
// connection to the three ports is counted. ORTOO_MODEM_REFUSED_RETRY_MS 3 s and the KISS retry
// (10 s) and the modem retry (5 s) all fall inside the 40 s watch.
//
//   off-gate       online (command, data and KISS connected); POST /api/modem {on:false}: 202,
//                  state.modemOff "stopping" at once, the three connections closed by Ortoo, the
//                  script run once with -Off -Id <id>; its result (exit 0): "off", settings.json
//                  modemOff true, the "Modem off" line; then 40 s: NO connection to any of the three
//                  ports, vara and kiss never "connecting", also after a modem host change in Settings;
//                  Connect, Ping, CQ, Broadcast, Send File, the level test and Retry now refused
//                  "The modem is off. ..."; a second Modem off refused
//   restart-off    Ortoo restarted with the mark: modemOff "off" from the start, the startup line,
//                  15 s: no connection
//   on-refused     Turn modem on, the script refuses (exit 1, "Port 7860 is in use by VARAFM.exe"):
//                  stays off with that reason (state.modemOff.note, a line), no connection, the mark
//                  kept
//   on-ok          Turn modem on: "starting", a second Turn modem on refused ("starting"), Modem off
//                  and Stop Ortoo refused meanwhile; the script's exit 0: modemOff null, the mark false, Ortoo
//                  connects (command port within 6 s), the "Modem on" line
//   vara-question  VARAFM.exe running (ORTOO_VARA_EXE_FILE names node.exe here): Turn modem on
//                  refused with varaFm: true and the question's text, the script not run; with
//                  anyway: true it runs
//   off-refusals   linked: refused "Disconnect first"; an Ortoo Start did not start (run.json names
//                  another pid): refused; Turn modem on while on: refused; nothing changed
//   off-forced     the script's exit 1 (ended by force): off, and its WARNING as a line (warn)
//   off-exited     (part b) exit 0 with "Check the radio is NOT transmitting" in the summary (the
//                  modem ended with an error after its Ctrl+C): off, that summary as a warn line
//   off-fails      the script's exit 2 (Ctrl+C could not be sent): the modem counts as still on:
//                  modemOff null, the mark false, Ortoo connects again, a line with the script's
//                  "Press Ctrl+C in the modem window" and "The modem is still on."
//   off-timeout    a second Modem off while it turns off: refused; no result within
//                  ORTOO_MODEM_POWER_WAIT_MS (3 s here): (review F2) it stays off (the script may still be
//                  stopping the modem, and VARA FM may come next): "did not report back", the note says
//                  the modem may still be running; no connection; the mark kept
//   off-unsaved    (review F4) settings.json cannot be saved (read-only): Modem off refused with why,
//                  no script, still on and connected (else a Start would turn on a modem shown as off)
//   hand-on        (review F5) an Ortoo Start did not start (run.json names another pid), with the
//                  mark set: off from the start; Turn modem on clears the mark and connects, no script
//                  (its modem is started by hand)
//   run-unreadable (0.1.9, review N1/N2) no run.json: Modem off refused "not started with Start
//                  Ortoo" as before; run.json cannot be read: Modem off refused with "run.json
//                  could not be read", not "not started with Start Ortoo", no script, still on;
//                  while off, Turn modem on refused the same way (not taken as run by hand): the
//                  mark kept, still off, no "Modem on" line, no connection, no script; (0.1.9 part
//                  2) Stop Ortoo refused: it cannot tell whether the modem still runs, "press
//                  Ctrl+C in the modem window"
//
// Prints PASS/FAIL per scenario; exits 0 only if all pass.

'use strict';

const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');
const { fakeVarde } = require('./fake-modems');

const REPO = path.join(__dirname, '..');
const SERVER_JS = path.join(REPO, 'server.js');
const STUB = path.join(__dirname, 'modem-stub.js');
const CALL = 'N0OFF';
const CMD = 7860; const DATA = 7861; const KISS = 7869; const HTTP = 3462;
const WATCH_S = 40;
const MODEM_OFF = 'The modem is off.';

const args = process.argv.slice(2);
const onlyArg = args.indexOf('--only');
const only = onlyArg !== -1 ? args[onlyArg + 1].split(',') : null;
const want = (n) => !only || only.includes(n);
const workdir = args.find((a, i) => !a.startsWith('--') && args[i - 1] !== '--only')
  || fs.mkdtempSync(path.join(os.tmpdir(), 'ortoo-modemoff-test-'));

const t0 = Date.now();
const out = (...p) => console.log(`[${String(((Date.now() - t0) / 1000).toFixed(1)).padStart(6)} s]`, ...p);
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
const J = (x) => JSON.stringify(x);

const dir = path.join(workdir, CALL);
const settingsPath = path.join(dir, 'settings.json');
const runPath = path.join(dir, 'run.json');
const resultPath = path.join(dir, 'modem-power.json');
const planPath = path.join(workdir, 'stub-plan.json');
const stubLog = path.join(workdir, 'stub-calls.jsonl');
const varaFile = path.join(workdir, 'vara-exe.txt');
const files = path.join(dir, 'files');
fs.mkdirSync(files, { recursive: true });
fs.writeFileSync(path.join(dir, 'ortoo-modem.ps1'), '# stands in for bin\\ortoo-modem.ps1: never run (ORTOO_MODEM_CMD is a stub)\r\n');
// Stop and Station Setup never run for real here (a refusal that failed would start them).
const noop = path.join(workdir, 'noop.js');
fs.writeFileSync(noop, "'use strict';\n");

// ------------------------------------------------- the three ports, counted --
const f = fakeVarde(CMD, { goBox: false });
const conns = { cmd: 0, data: 0, kiss: 0 };
f.servers[0].on('connection', () => { conns.cmd++; });
f.servers[1].on('connection', () => { conns.data++; });
const kissSocks = new Set();
const kissSrv = net.createServer((s) => { conns.kiss++; kissSocks.add(s); s.on('error', () => {}); s.on('close', () => kissSocks.delete(s)); }).listen(KISS, '127.0.0.1');
const snap = () => ({ ...conns });
const since = (a) => ({ cmd: conns.cmd - a.cmd, data: conns.data - a.data, kiss: conns.kiss - a.kiss });
const none = (d) => d.cmd === 0 && d.data === 0 && d.kiss === 0;

// ----------------------------------------------------------------- Ortoo --
let proc = null;
let st = { state: null, states: [], logs: [] };
let finished = false;
const plan = (p) => fs.writeFileSync(planPath, J(p));
const stubCalls = () => { try { return fs.readFileSync(stubLog, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
const readSettings = () => JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
function writeRun(pid) { fs.writeFileSync(runPath, J({ ortoo: { pid, started: new Date().toISOString(), exe: process.execPath } })); }

function startOrtoo(fresh) {
  if (fresh) {
    fs.writeFileSync(settingsPath, JSON.stringify({
      callsign: CALL, varaHost: '127.0.0.1', varaCmdPort: CMD, varaDataPort: DATA, httpPort: HTTP, listen: true, modem: 'auto',
      saveLog: false, autoDisconnectAfterFile: false, downloadDir: files, relayFiles: true, kissHost: '127.0.0.1', kissPort: KISS,
    }, null, 2));
  }
  st = { state: null, states: [], logs: [] };
  const o = fs.openSync(path.join(dir, 'server.out'), 'a');
  proc = spawn(process.execPath, [SERVER_JS], {
    env: { ...process.env, ORTOO_SETTINGS: settingsPath, PORT: String(HTTP), ORTOO_TIME_SCALE: '1',
      ORTOO_MODEM_CMD: STUB, ORTOO_MODEM_PS1: path.join(dir, 'ortoo-modem.ps1'), ORTOO_MODEM_STUB_PLAN: planPath, ORTOO_MODEM_STUB_LOG: stubLog,
      ORTOO_STOP_CMD: noop, ORTOO_SETUP_CMD: noop, ORTOO_VARA_EXE_FILE: varaFile, ORTOO_MODEM_POWER_WAIT_MS: '3000', ORTOO_MODEM_REFUSED_RETRY_MS: '3000' },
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
        if (ev[1] === 'init') { st.state = d.state; st.states.push({ at: Date.now(), vara: d.state.vara, kiss: d.state.kiss, modemOff: d.state.modemOff }); for (const l of d.log || []) st.logs.push({ ...l, at: Date.now() }); }
        if (ev[1] === 'state') { st.state = d; st.states.push({ at: Date.now(), vara: d.vara, kiss: d.kiss, modemOff: d.modemOff }); }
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
const online = () => st.state && st.state.vara === 'online' && st.state.kiss === 'online';
const off = () => st.state && st.state.modemOff;
const logSince = (at) => st.logs.filter((l) => l.at >= at).map((l) => l.text);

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
async function ensureOn() {
  if (off()) {
    plan({ on: { code: 0 } });
    await api('POST', '/api/modem', { on: true, anyway: true });
    await becomes(() => !off(), 6000);
  }
  return becomes(online, 15000);
}
async function ensureOff() {
  if (!off() || off().phase !== 'off') {
    await ensureOn();
    plan({ off: { code: 0 } });
    await api('POST', '/api/modem', { on: false });
    await becomes(() => off() && off().phase === 'off', 6000);
  }
}

(async () => {
  fs.writeFileSync(varaFile, 'no-such-varafm.exe');
  plan({});
  startOrtoo(true);
  check0: {
    const up = await becomes(online, 20000);
    out(`Ortoo up and connected: ${up} (${J(st.state && { vara: st.state.vara, kiss: st.state.kiss })})`);
    if (!up) { out('FAIL  setup: Ortoo did not connect to the fake modem'); fails++; break check0; }
  }

  await scenario('off-gate', `Modem off: the connections closed, the script run, then ${WATCH_S} s with no connection to any of the three ports; everything on the air refused`, async () => {
    check(online(), `connected first (${J({ vara: st.state.vara, kiss: st.state.kiss })})`);
    check(st.state.modemOff === null, `state.modemOff null while on (${J(st.state.modemOff)})`);
    plan({ off: { code: 0, delayMs: 500 } });
    const calls0 = stubCalls().length;
    const closed = { cmd: false, kiss: false };
    if (f.sock) f.sock.once('close', () => { closed.cmd = true; });
    for (const s of kissSocks) s.once('close', () => { closed.kiss = true; });
    const r = await api('POST', '/api/modem', { on: false });
    check(r.status === 202, `POST /api/modem {on:false}: 202 (${r.status} ${r.body})`);
    check(await becomes(() => off() && off().phase === 'stopping', 1000), `at once: state.modemOff "stopping" (${J(off())})`);
    check(await becomes(() => closed.cmd && closed.kiss, 2000), `Ortoo closed its command and KISS connections (${J(closed)})`);
    check(await becomes(() => stubCalls().length === calls0 + 1, 3000), `the script ran once (${stubCalls().length - calls0})`);
    const c = stubCalls()[calls0] || { argv: [] };
    check(c.argv.includes('-Off') && c.argv.includes('-Id') && !c.argv.includes('-On'), `with -Off -Id <id> (${J(c.argv)})`);
    const at = Date.now() - 3000;
    check(await becomes(() => off() && off().phase === 'off', 4000), `its result: state.modemOff "off" (${J(off())})`);
    check(readSettings().modemOff === true, `settings.json: modemOff true (${J(readSettings().modemOff)})`);
    check(logSince(at).some((t) => /^Modem off: the radio is free for another program\./.test(t)), `the line "Modem off: the radio is free ..." (${J(logSince(at))})`);
    // the watch
    const a = snap();
    const w0 = Date.now();
    const seen0 = st.states.length;
    await sleep(2000);
    const s = await api('POST', '/api/settings', { varaHost: 'localhost' });
    check(s.status === 200, `a modem host change in Settings while off (Ortoo would reconnect): saved (${s.status})`);
    await sleep(1000);
    const refused = {};
    for (const [k, p, b] of [['connect', '/api/connect', { callsign: 'K1PER' }], ['ping', '/api/ping', { target: 'K1PER' }], ['cq', '/api/cq', {}],
      ['broadcast', '/api/broadcast', { text: 'hello' }], ['leveltest', '/api/leveltest', { id: 'x1', action: 'start', seconds: 15 }], ['retry', '/api/relay/retry', { id: 'nope' }]]) {
      const x = await api('POST', p, b);
      refused[k] = `${x.status} ${x.json && x.json.error}`;
    }
    const sf = await new Promise((resolve) => {
      const req = http.request({ host: '127.0.0.1', port: HTTP, path: '/api/sendfile', method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'x-filename': 'a.txt', 'x-to': 'K1PER', 'Content-Length': 3 } }, (res) => { let b = ''; res.on('data', (q) => { b += q; }); res.on('end', () => resolve(`${res.statusCode} ${b}`)); });
      req.on('error', (e) => resolve(`0 ${e.message}`));
      req.end('abc');
    });
    refused.sendfile = sf;
    for (const k of ['connect', 'ping', 'cq', 'broadcast', 'leveltest', 'sendfile']) check(refused[k].startsWith('409') && refused[k].includes(MODEM_OFF), `${k} refused: "${MODEM_OFF} ..." (${refused[k]})`);
    check(refused.retry.startsWith('409') && refused.retry.includes('The modem is off: queued deliveries wait.'), `Retry now refused: "The modem is off: queued deliveries wait." (${refused.retry})`);
    const again = await api('POST', '/api/modem', { on: false });
    check(again.status === 409 && /off already/.test(again.json && again.json.error), `a second Modem off: 409 "... off already" (${again.status} ${again.body})`);
    out(`   watching the three ports for ${WATCH_S} s...`);
    await sleep(Math.max(0, w0 + WATCH_S * 1000 - Date.now()));
    const d = since(a);
    check(none(d), `${WATCH_S} s off: no connection to the command, data or KISS port (${J(d)})`);
    const during = st.states.slice(seen0);
    check(during.every((x) => x.vara === 'offline' && x.kiss === 'offline' && x.modemOff && x.modemOff.phase === 'off'), `vara and kiss stayed "offline", modemOff "off" (${J([...new Set(during.map((x) => `${x.vara}/${x.kiss}/${x.modemOff && x.modemOff.phase}`))])})`);
    await api('POST', '/api/settings', { varaHost: '127.0.0.1' });
  });

  await scenario('restart-off', 'Ortoo restarted with the mark: off from the start, no connection for 15 s', async () => {
    await ensureOff();
    await stopOrtoo();
    const a = snap();
    const at = Date.now();
    startOrtoo(false);
    check(await becomes(() => st.state, 10000) && off() && off().phase === 'off', `from the start: state.modemOff "off" (${J(off())})`);
    check(await becomes(() => logSince(at).some((t) => /^The modem is off: Ortoo does not connect to it\./.test(t)), 3000), `the startup line "The modem is off: Ortoo does not connect to it. ..." (${J(logSince(at).slice(-3))})`);
    await sleep(Math.max(0, at + 15000 - Date.now()));
    const d = since(a);
    check(none(d), `15 s: no connection to any of the three ports (${J(d)})`);
  });

  await scenario('on-refused', 'Turn modem on refused by the script: stays off with its reason, no connection, the mark kept', async () => {
    await ensureOff();
    const why = 'Port 7860, which the modem needs, is in use by VARAFM.exe (pid 4242). Close that program, then turn the modem on.';
    plan({ on: { code: 1, summary: why } });
    const a = snap();
    const at = Date.now();
    const r = await api('POST', '/api/modem', { on: true });
    check(r.status === 202, `POST /api/modem {on:true}: 202 (${r.status} ${r.body})`);
    check(await becomes(() => off() && off().phase === 'off' && off().note === why, 5000), `stays off, its reason in state.modemOff.note (${J(off())})`);
    check(logSince(at).some((t) => t === `Modem not turned on: ${why}`), `the line "Modem not turned on: ${why}" (${J(logSince(at))})`);
    await sleep(3000);
    check(none(since(a)) && readSettings().modemOff === true, `no connection, the mark kept (${J(since(a))}, ${readSettings().modemOff})`);
  });

  await scenario('on-ok', 'Turn modem on: starting (a second one and Modem off refused), then on: the mark false, Ortoo connects', async () => {
    await ensureOff();
    plan({ on: { code: 0, delayMs: 1500 } });
    const a = snap();
    const at = Date.now();
    const r = await api('POST', '/api/modem', { on: true });
    check(r.status === 202, `POST /api/modem {on:true}: 202 (${r.status})`);
    check(off() && off().phase === 'starting' || await becomes(() => off() && off().phase === 'starting', 500), `"starting" (${J(off())})`);
    const r2 = await api('POST', '/api/modem', { on: true });
    check(r2.status === 409 && /starting/.test(r2.json && r2.json.error), `a second Turn modem on: 409 "... starting ..." (${r2.status} ${r2.body})`);
    const r3 = await api('POST', '/api/modem', { on: false });
    check(r3.status === 409 && /starting/.test(r3.json && r3.json.error), `Modem off meanwhile: 409 (${r3.status} ${r3.body})`);
    const r4 = await api('POST', '/api/stop', {});
    check(r4.status === 409 && /starting/.test(r4.json && r4.json.error), `Stop Ortoo meanwhile: 409 "... starting ..." (${r4.status} ${r4.body})`);
    check(none(since(a)), `no connection while it starts (${J(since(a))})`);
    check(await becomes(() => st.state.modemOff === null, 5000), `its result: state.modemOff null (${J(off())})`);
    check(readSettings().modemOff === false, `settings.json: modemOff false (${J(readSettings().modemOff)})`);
    check(await becomes(() => conns.cmd > a.cmd, 6000), `Ortoo connects to the command port again (${J(since(a))})`);
    check(await becomes(online, 15000), 'online again, KISS too');
    check(logSince(at).some((t) => /^Modem on: Ortoo connects to it now\./.test(t)), `the line "Modem on: ..." (${J(logSince(at))})`);
  });

  await scenario('vara-question', 'VARAFM.exe running: Turn modem on refused with the question; with anyway it runs', async () => {
    await ensureOff();
    fs.writeFileSync(varaFile, 'node.exe'); // a process that surely runs
    try {
      plan({ on: { code: 0 } });
      const calls0 = stubCalls().length;
      const r = await api('POST', '/api/modem', { on: true });
      check(r.status === 409 && r.json && r.json.varaFm === true && /^VARA FM is running \(node\.exe\)\. Turn the modem on anyway\?/.test(r.json.error), `409, varaFm: true, "VARA FM is running (node.exe). Turn the modem on anyway? ..." (${r.status} ${r.body})`);
      await sleep(800);
      check(stubCalls().length === calls0 && off().phase === 'off', `the script not run, still off (${stubCalls().length - calls0})`);
      const r2 = await api('POST', '/api/modem', { on: true, anyway: true });
      check(r2.status === 202 && await becomes(() => stubCalls().length === calls0 + 1, 3000), `with anyway: 202, the script runs (${r2.status})`);
      await becomes(() => !off(), 5000);
    } finally { fs.writeFileSync(varaFile, 'no-such-varafm.exe'); }
  });

  await scenario('off-refusals', 'Modem off refused while linked, and for an Ortoo Start did not start', async () => {
    await ensureOn();
    f.connected(CALL, 'K1PER');
    check(await becomes(() => st.state.session === 'connected', 5000), `linked with K1PER (${st.state.session})`);
    const calls0 = stubCalls().length;
    const r = await api('POST', '/api/modem', { on: false });
    check(r.status === 409 && /Disconnect first/.test(r.json && r.json.error), `linked: 409 "... Disconnect first." (${r.status} ${r.body})`);
    f.down();
    await becomes(() => st.state.session === 'idle', 8000);
    writeRun(proc.pid + 1);
    const r2 = await api('POST', '/api/modem', { on: false });
    check(r2.status === 409 && /not started with Start Ortoo/.test(r2.json && r2.json.error), `not started by Start: 409 (${r2.status} ${r2.body})`);
    writeRun(proc.pid);
    const r3 = await api('POST', '/api/modem', { on: true });
    check(r3.status === 409 && /on already/.test(r3.json && r3.json.error), `Turn modem on while on: 409 "... on already." (${r3.status} ${r3.body})`);
    check(stubCalls().length === calls0 && st.state.modemOff === null && readSettings().modemOff !== true && online(), `nothing changed: no script, still on and connected (${stubCalls().length - calls0}, ${J(off())})`);
  });

  await scenario('off-forced', 'the script ended the modem by force (exit 1): off, and its WARNING as a line', async () => {
    await ensureOn();
    const warn = 'WARNING: the modem did not stop by itself and was ended by force. Check the radio is NOT transmitting. CM108 / AIOC interface: unplug its USB plug to release PTT.';
    plan({ off: { code: 1, summary: 'modem ended by force. CHECK THE RADIO IS NOT TRANSMITTING.', details: ['modem pid 1 (run.json): Ctrl+C sent; still running after 5 s: killed', warn] } });
    const at = Date.now();
    await api('POST', '/api/modem', { on: false });
    check(await becomes(() => off() && off().phase === 'off', 5000), `off (${J(off())})`);
    const l = st.logs.filter((x) => x.at >= at && x.text.includes(warn));
    check(l.length === 1 && l[0].tone === 'warn', `the WARNING as one warn line (${J(l)})`);
  });

  await scenario('off-fails', "the script could not stop the modem (exit 2): it counts as still on; Ortoo connects again; \"Press Ctrl+C in the modem window\"", async () => {
    await ensureOn();
    const why = 'modem pid 1 (run.json): Ctrl+C could not be sent (its console could not be reached); left running. Press Ctrl+C in the modem window (ending it by force could leave the radio transmitting).';
    plan({ off: { code: 2, summary: 'modem could not be stopped.', details: [why] } });
    const a = snap();
    const at = Date.now();
    await api('POST', '/api/modem', { on: false });
    check(await becomes(() => logSince(at).some((t) => t.startsWith('Modem off failed:')), 5000), `a "Modem off failed: ..." line (${J(logSince(at))})`);
    const line = logSince(at).find((t) => t.startsWith('Modem off failed:')) || '';
    check(line.includes('Press Ctrl+C in the modem window') && line.endsWith('The modem is still on.'), `it says "Press Ctrl+C in the modem window" and "The modem is still on." (${J(line)})`);
    // (part b) only the sentence from the detail line, not its pid / run.json jargon.
    check(line === 'Modem off failed: modem could not be stopped. Press Ctrl+C in the modem window (ending it by force could leave the radio transmitting). The modem is still on.',
      `just the summary and the "Press Ctrl+C ..." sentence, no "modem pid 1 (run.json)" (${J(line)})`);
    check(st.state.modemOff === null && readSettings().modemOff === false, `state.modemOff null, the mark false (${J(off())}, ${readSettings().modemOff})`);
    check(await becomes(() => conns.cmd > a.cmd, 7000), `Ortoo connects again (${J(since(a))})`);
    await becomes(online, 15000);
    // (part b) ortoo-modem.ps1's own summary already says it: not twice.
    const real = 'The modem could not be sent its Ctrl+C. Press Ctrl+C in the modem window (ending it by force could leave the radio transmitting).';
    plan({ off: { code: 2, summary: real, details: [why] } });
    const at2 = Date.now();
    await api('POST', '/api/modem', { on: false });
    check(await becomes(() => logSince(at2).some((t) => t.startsWith('Modem off failed:')), 5000), `the script's own summary: a "Modem off failed: ..." line (${J(logSince(at2))})`);
    const line2 = logSince(at2).find((t) => t.startsWith('Modem off failed:')) || '';
    check(line2 === `Modem off failed: ${real} The modem is still on.`, `"Press Ctrl+C in the modem window" once (${J(line2)})`);
    await becomes(online, 15000);
  });

  await scenario('off-exited', '(part b) the modem ended with an error after its Ctrl+C (exit 0, as Stop): off, and the summary\'s "Check the radio is NOT transmitting" as a warn line', async () => {
    await ensureOn();
    const sum = 'The modem ended with an error after its Ctrl+C. Check the radio is NOT transmitting. CM108 / AIOC interface: unplug its USB plug to release PTT.';
    plan({ off: { code: 0, summary: sum, details: ['modem pid 1 (run.json): Ctrl+C sent; exited (code 1) after 20 ms'] } });
    const at = Date.now();
    await api('POST', '/api/modem', { on: false });
    check(await becomes(() => off() && off().phase === 'off', 5000), `off (${J(off())})`);
    const l = st.logs.filter((x) => x.at >= at && x.text === sum);
    check(l.length === 1 && l[0].tone === 'warn' && off().note === sum, `the summary as one warn line, and the note (${J(l)}, ${J(off())})`);
    // A clean stop has no such line.
    await ensureOn();
    plan({ off: { code: 0, summary: 'The modem stopped and released PTT.', details: [] } });
    const at2 = Date.now();
    await api('POST', '/api/modem', { on: false });
    check(await becomes(() => off() && off().phase === 'off', 5000), `off again (${J(off())})`);
    check(!st.logs.some((x) => x.at >= at2 && x.tone === 'warn') && off().note === '', `a clean stop: no warn line, no note (${J(logSince(at2))})`);
  });

  await scenario('off-timeout', 'no result in time: it stays off ("did not report back", the modem may still be running), no connection, the mark kept', async () => {
    await ensureOn();
    plan({ off: { silent: true } });
    const a = snap();
    const at = Date.now();
    await api('POST', '/api/modem', { on: false });
    check(await becomes(() => off() && off().phase === 'stopping', 1000), `"stopping" (${J(off())})`);
    const r2 = await api('POST', '/api/modem', { on: false });
    check(r2.status === 409 && /turning off already/.test(r2.json && r2.json.error), `Modem off again meanwhile: 409 "... turning off already." (${r2.status} ${r2.body})`);
    await sleep(2000);
    check(none(since(a)), `no connection while it waits (${J(since(a))})`);
    const note = 'Modem off did not report back within 3 s: the modem may still be running (look at its window). Turn modem on connects to it again.';
    check(await becomes(() => off() && off().phase === 'off' && off().note === note, 4000), `after 3 s: off, the note "${note}" (${J(off())})`);
    check(logSince(at).some((t) => t === note), `that line (${J(logSince(at))})`);
    await sleep(6000);
    check(none(since(a)) && readSettings().modemOff === true, `no connection (also after the 5 s retry), the mark kept (${J(since(a))}, ${readSettings().modemOff})`);
  });

  await scenario('off-unsaved', 'settings.json cannot be saved: Modem off refused with why, no script, still on', async () => {
    await ensureOn();
    const calls0 = stubCalls().length;
    fs.chmodSync(settingsPath, 0o444);
    let r;
    try { r = await api('POST', '/api/modem', { on: false }); } finally { fs.chmodSync(settingsPath, 0o666); }
    check(r.status === 500 && /^settings\.json could not be saved \(.+\): the modem stays on\.$/.test(r.json && r.json.error), `500 "settings.json could not be saved (...): the modem stays on." (${r.status} ${r.body})`);
    await sleep(800);
    check(stubCalls().length === calls0 && st.state.modemOff === null && online(), `no script, still on and connected (${stubCalls().length - calls0}, ${J(off())})`);
    // The mark is not left in memory either: the next settings save must not write it.
    const w = await api('POST', '/api/settings', { showOnFreq: true });
    check(w.status === 200 && readSettings().modemOff !== true, `a later settings save writes no mark (${w.status}, modemOff ${J(readSettings().modemOff)})`);
  });

  await scenario('hand-on', 'an Ortoo Start did not start, with the mark: off from the start; Turn modem on clears the mark and connects, no script', async () => {
    await ensureOff();
    await stopOrtoo();
    startOrtoo(false);
    writeRun(proc.pid + 1); // not this Ortoo: as run by hand
    try {
      check(await becomes(() => st.state, 10000) && off() && off().phase === 'off', `off from the start (${J(off())})`);
      const calls0 = stubCalls().length;
      const a = snap();
      const r = await api('POST', '/api/modem', { on: true });
      check(r.status === 200, `POST /api/modem {on:true}: 200 (${r.status} ${r.body})`);
      check(await becomes(() => st.state.modemOff === null, 3000) && readSettings().modemOff === false, `modemOff null, the mark false (${J(off())}, ${readSettings().modemOff})`);
      check(await becomes(() => conns.cmd > a.cmd, 7000) && stubCalls().length === calls0, `Ortoo connects, no script (${J(since(a))}, ${stubCalls().length - calls0})`);
    } finally {
      writeRun(proc.pid);
      await becomes(online, 15000);
    }
  });

  await scenario('run-unreadable', '(review N1/N2) run.json cannot be read: Modem off and Turn modem on refused with "run.json could not be read", nothing changed', async () => {
    await ensureOn();
    const RUN_ERR = /^run\.json could not be read/;
    const WRONG = /not started with Start|not running|was not running/i;
    try {
      let calls0 = stubCalls().length;
      // No run.json at all (an Ortoo run by hand): "not started with Start Ortoo", as before.
      fs.rmSync(runPath, { force: true });
      const r0 = await api('POST', '/api/modem', { on: false });
      check(r0.status === 409 && /not started with Start Ortoo/.test(r0.json && r0.json.error), `no run.json: 409 "... not started with Start Ortoo ..." (${r0.status} ${r0.body})`);
      fs.writeFileSync(runPath, '{ broken');
      // (0.1.9 part 2, item 1) Stop Ortoo too: it cannot tell whether the modem still runs.
      const rs = await api('POST', '/api/stop', {});
      const es = (rs.json && rs.json.error) || '';
      check(rs.status === 409 && es === 'run.json could not be read, so Ortoo cannot tell whether the modem still runs: stop Ortoo with Ctrl+C in its window, then press Ctrl+C in the modem window.',
        `Stop Ortoo: 409 "run.json could not be read, so Ortoo cannot tell whether the modem still runs: ... press Ctrl+C in the modem window." (${rs.status} ${rs.body})`);
      const r = await api('POST', '/api/modem', { on: false });
      const e = (r.json && r.json.error) || '';
      check(r.status === 409 && RUN_ERR.test(e) && !WRONG.test(e), `Modem off: 409 "run.json could not be read ..." (${r.status} ${r.body})`);
      await sleep(800);
      check(stubCalls().length === calls0 && st.state.modemOff === null && readSettings().modemOff !== true && online(), `Modem off: no script, still on and connected (${stubCalls().length - calls0}, ${J(off())})`);
      writeRun(proc.pid);
      await ensureOff();
      check(off() && off().phase === 'off', `off (${J(off())})`);
      calls0 = stubCalls().length;
      fs.writeFileSync(runPath, '{ broken');
      const a = snap();
      const t0 = Date.now();
      const r2 = await api('POST', '/api/modem', { on: true, anyway: true });
      const e2 = (r2.json && r2.json.error) || '';
      check(r2.status === 409 && RUN_ERR.test(e2) && !WRONG.test(e2), `Turn modem on: 409 "run.json could not be read ..." (${r2.status} ${r2.body})`);
      await sleep(1500);
      const lines = logSince(t0);
      check(readSettings().modemOff === true && off() && off().phase === 'off', `the mark kept, still off (${readSettings().modemOff}, ${J(off())})`);
      check(!lines.some((l) => /^Modem on/.test(l)) && none(since(a)) && stubCalls().length === calls0, `no "Modem on" line, no connection, no script (${J(lines)}, ${J(since(a))}, ${stubCalls().length - calls0})`);
    } finally {
      writeRun(proc.pid);
      await ensureOn();
    }
  });

  finished = true;
  await stopOrtoo();
  f.servers.forEach((s) => s.close());
  kissSrv.close();
  for (const s of kissSocks) s.destroy();
  out(fails ? `${fails} FAILED` : 'all passed');
  process.exit(fails ? 1 : 0);
})();
