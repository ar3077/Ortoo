// stop-ui-test.js - Settings > "Stop Ortoo..." in Ortoo's own page (headless Edge), and the
// server's GET / POST /api/stop (0.1.3 item 8, C:\temp\p013-stop-proposal.txt).
//
//   node tools/stop-ui-test.js [workdir] [--only name,name]
//
// One Ortoo on a scripted fake VardeFM (7910/7911, a KISS listener on 7919, HTTP 3451, CDP 9311),
// its data folder under the workdir with a station.json and a run.json naming this Ortoo (as Start
// writes it). ORTOO_STOP_CMD points at a stub (node) that only records its arguments and
// ORTOO_SETTINGS: no real Stop runs (scripts-test's stop-page runs the real one). ORTOO_STOP_PS1
// points at a file in the workdir. ORTOO_STOP_WAIT_MS=4000 (the page's watchdog; 20 s by default).
//
//   menu        Settings has "Stop Ortoo...", right after "Station Setup...", enabled; GET /api/stop
//               { ok: true, why: '' }
//   topbar      (p014 g) the top bar's #m-stop-ortoo "Stop Ortoo": enabled, the same tooltip; its outline
//               the --warn mix (not --border); Enter on it opens the same box, Cancel focused; Cancel
//               and Esc send nothing and give the focus back to it; Tab order Deliveries, Winlink, Stop Ortoo,
//               Help; Stop Ortoo in the box: the stub run once, the stopping banner
//   topbar-live (p014 g) without opening Settings: a ping, a call, a link grey #m-stop-ortoo within 2 s with
//               the server's reason as its title, and it comes back when they end; greyed, Tab skips
//               it; 10 state updates that only move PTT ask GET /api/stop not once (a counter on the
//               page), a change in what blocks Stop asks it
//   topbar-down (p014 g review) Ortoo gone without Stop (a crash, an update, Station Setup): the button
//               greyed with the no-answer text, so it cannot mark the page stopped; Ortoo back: enabled,
//               the page live (no "Ortoo stopped" banner)
//   menu-race   (p014 g review) opening Settings while a live GET /api/stop is out sends no second one
//               at the same time (GET answers slowed on the page; at most one out at once)
//   stop        the box ("What do you want to stop?" Stop Ortoo / Modem off only / Cancel), Cancel focused; Cancel and Esc send
//               nothing; Stop Ortoo: 202 { waitMs, log }, the stub run once with -File <ps1>
//               -BoxUnlessClean and ORTOO_SETTINGS = this settings.json, the line "Stop Ortoo:
//               Ortoo and the modem stop now.", the banner "Ortoo is stopping... You can close this
//               tab."; Ortoo then gone: "Ortoo stopped. ..." (banner and status line); Ortoo back:
//               the page does not reconnect (no /api/events request, pages 0), also not after a
//               trip through the back/forward cache
//   watchdog    the stub does nothing: still connected waitMs after the 202 -> "Ortoo did not stop.
//               Use Stop Ortoo in the Start menu. Details: <data>\stop.log"; Ortoo going after all:
//               "Ortoo stopped. ...", no reconnect (review 4)
//   no-answer   the POST gets no answer (a network error): the page takes it as stopping
//   refuse      GET /api/stop says why, the menu item is disabled with that reason as its title, and
//               POST 409 with the same text: calling, linked, a file going, a relay delivery in
//               progress, a ping, a level test, Station Setup opening, not started by Start (no
//               run.json; run.json naming another pid), no ortoo-stop.ps1; the stub never ran
//   stale       a page whose menu item is enabled while the server refuses: the 409's reason in the
//               box, nothing run
//   hold        after a 202: a second POST "Ortoo is stopping already."; Change..., Connect, Ping,
//               CQ, Broadcast, Send File and a level test 409 "Ortoo is stopping."; nothing sent to
//               the modem (Install: update-test install-refuse)
//   hold-queue  (review 1) a queued delivery that falls due during the hold is not called; Retry now
//               is refused ("Ortoo is stopping.")
//   setup-hold-queue (item 9 B) the same during Change...'s Station Setup hold: not called, Retry
//               now refused ("Station Setup is opening already: ...")
//   hold-race   (review 2) Connect, Ping, CQ, Broadcast, Send File and a level test whose body was
//               still arriving when Stop answered 202: 409 "Ortoo is stopping.", nothing sent
//   origin      POST /api/stop from a foreign Origin (and Origin null): 403; text/plain: 415; the
//               stub not run
//   launch-fail the launcher cannot start (a command line too long for Windows): 500 "Stop Ortoo
//               did not start: ...", the same line in the messages, and no hold (a second POST
//               gets the same 500, not "stopping already")
//   default     without ORTOO_STOP_PS1 the server finds <repo>\bin\ortoo-stop.ps1 (the dev layout)
//   repeating   (Q7) the station's digipeater repeating: POST 409 "Your station is repeating for
//               other stations right now (last repeat N s ago). Stopping Ortoo now would interrupt
//               them." with { repeating }, nothing run; { force: true }: 202. The page: Stop Ortoo
//               asks "Wait" (default, focused) / "Stop anyway"; Wait and Esc send nothing; then
//               CQ's question on the same page says "Send anyway" again (review 3); Stop anyway
//               stops
//
// (p018 step 1) The "still running" box, when the last page closes (ORTOO_STILL_BOX_CMD: a stub that
// records its arguments and prints the answer the test writes; ORTOO_STILL_BOX_MS=1500):
//   still-box   the page closes: after 1.5 s (not before) one box, -Mode ask -Port <port> -ParentPid
//               <Ortoo's pid>; the page back within 1.5 s (a reload): none; no second box while it is
//               open; the page back: the box closes (its process ended); unanswered: Ortoo runs on
//   still-none  no box: "my browser" (openIn browser), "Don't show this again" (stillRunningBox false),
//               not started by Start, during Stop and while Station Setup opens (and the box once
//               either hold is over, Ortoo still running; "not yet" in the debug log once), another
//               page still open, no page since Ortoo started, a plain page only (none opened in
//               Ortoo's own window)
//   still-restart Ortoo restarted under its open own window: the box when it closes later; the
//               closing line not written again
//   still-leave Leave it running with "Don't show this again": settings.json stillRunningBox false, no
//               box next time; turned on again: a box; Leave it running alone (and the box's X):
//               nothing changes, Ortoo runs on
//   still-open  Open Ortoo (the box opens the window itself): nothing else happens
//   still-stop  Stop Ortoo: Stop runs as from the page's button (the stub, the line "Stop Ortoo:
//               Ortoo and the modem stop now.")
//   still-refuse Stop Ortoo while Ortoo is calling: a message box with the page's reason, nothing run
//   still-repeat Stop Ortoo while the station repeats: the page's question, Wait / Stop anyway; Wait:
//               nothing run; Stop anyway: Stop runs
//
// (p019 A) Ortoo's own window closes by itself after its own Stop. Each in a window of its own: a new
// tab of the test's Edge opened at its address, so with one history entry, as Start's --app window
// (a tab first at about:blank, then sent on, has two, and Edge refuses its close). window.close() is
// watched from the start: a binding records each call with the banner then; with
// window.__refuseClose the call is not passed on, as Edge refuses a window with more than one history
// entry. The test's main page is blank meanwhile.
//   close-own    /?window=app, Stop Ortoo + Yes: the stub runs with -BoxUnlessClean as before (Stop's
//               box after an unclean stop); Ortoo gone: "Ortoo stopped." at once, the window open
//               ~1 s later, then window.close() (about 1.5 s after) and the window gone; no still
//               running box, also after Ortoo starts again
//   close-late   Stop that does not stop Ortoo: "Ortoo did not stop. ...", the window stays; Ortoo
//               going after all: "Ortoo stopped.", then it closes
//   close-refused the close refused: "Ortoo stopped. You can close this window. To start it again:
//               Start Ortoo." 0.5 s later; no reconnect
//   close-reload the window reloaded (still Ortoo's own window), then Stop: it closes
//   close-tab    a plain tab: as before ("Ortoo stopped. You can close this tab. ..."), no close
//   close-other  two own windows, Stop in one: that one closes; the other as before (Ortoo not
//               answering, back when Ortoo is)
//   close-outside Ortoo gone without the page's Stop (Stop from the Start menu, Ctrl+C): no close,
//               back when Ortoo is
//   close-update Stop that did not stop, then an update starting, or Change... (Station Setup): Ortoo
//               gone: no close, back when Ortoo is; an update or Change... alone: no close
//   close-forms  a form opened from the window stays open when the window closes

'use strict';

const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');
// (recording level, 0.1.9) Off for every Ortoo this test starts (a missing script: none): the Ortoo
// here names a real device (VB-Cable), and no test but scripts-test's rxlevel-real may touch one.
process.env.ORTOO_RXLEVEL_PS1 = path.join(os.tmpdir(), 'ortoo-no-rxlevel-script.ps1');
const http = require('http');
const { spawn } = require('child_process');
const { launchEdge } = require('./edge');
const { fakeVarde } = require('./fake-modems');

const REPO = path.join(__dirname, '..');
const CDP = 9311;
const HTTP = 3451;
const MODEM = 7910;
const KISS = 7919;
const CALL = 'N3LO';
const WAIT_MS = 4000;
const args = process.argv.slice(2);
const onlyAt = args.indexOf('--only');
const only = onlyAt >= 0 ? String(args[onlyAt + 1] || '').split(',').filter(Boolean) : null;
const positional = args.filter((a, i) => !(onlyAt >= 0 && (i === onlyAt || i === onlyAt + 1)));
const workdir = path.resolve(positional[0] || fs.mkdtempSync(path.join(os.tmpdir(), 'ortoo-stop-ui-test-')));
fs.mkdirSync(workdir, { recursive: true });
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
const t0 = Date.now();
const out = (...p) => console.log(`[${String(((Date.now() - t0) / 1000).toFixed(1)).padStart(5)} s]`, ...p);
const J = JSON.stringify;

const results = [];
let checks;
const check = (ok, what) => { checks.push({ ok: !!ok, what }); out(`   ${ok ? 'ok  ' : 'FAIL'} ${what}`); return !!ok; };
async function scenario(name, title, fn) {
  if (only && !only.includes(name)) return;
  out(`--- ${name}: ${title}`);
  checks = [];
  try { await fn(); } catch (err) { check(false, `error: ${err.message}`); }
  results.push({ name, title, ok: checks.length > 0 && checks.every((c) => c.ok) });
}
async function waitFor(fn, ms, what) {
  const end = Date.now() + ms;
  for (;;) {
    try { const v = await fn(); if (v) return v; } catch { /* not yet */ }
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(100);
  }
}
const becomes = (fn, ms) => waitFor(fn, ms, '').then(() => true, () => false);

// ------------------------------------------------------------------ Edge --
let ws; let id = 0;
const pend = new Map();
const eventsSeen = []; // /api/events requests the page made: { at }
function send(method, params = {}) {
  return new Promise((res) => {
    const i = ++id;
    pend.set(i, res);
    ws.send(JSON.stringify({ id: i, method, params }));
  });
}
async function evalIn(expr) {
  const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(`eval: ${JSON.stringify(r.exceptionDetails).slice(0, 300)}`);
  return r.result.value;
}

// ------------------------------------------------------------ the station --
const dataDir = path.join(workdir, 'data');
const settingsPath = path.join(dataDir, 'settings.json');
const fakeBin = path.join(workdir, 'fake-bin');
const STOP_PS1 = path.join(fakeBin, 'ortoo-stop.ps1');
const SETUP_PS1 = path.join(fakeBin, 'ortoo-setup.ps1');
const STUB = path.join(workdir, 'stop-stub.js');
const STUB_LOG = path.join(workdir, 'stop-stub-calls.jsonl');
const SETUP_STUB = path.join(workdir, 'setup-stub.js');
const MODEM_LOG = path.join(dataDir, 'logs', 'modem-20261220-080000.txt');
// (p018 step 1) the still running box's stand-ins
const STILL_PS1 = path.join(fakeBin, 'ortoo-still-running.ps1');
const STILL_STUB = path.join(workdir, 'still-stub.js');
const STILL_LOG = path.join(workdir, 'still-stub-calls.jsonl');
const STILL_ANSWER = path.join(workdir, 'still-answer.txt');
const STILL_MS = 1500;

// The texts (proposal section 2 and 3).
const T_STOPPING_ALREADY = 'Ortoo is stopping already.';
const T_HOLD = 'Ortoo is stopping.';
const T_SETUP_HOLD = 'Station Setup is opening already: Ortoo stops in a moment.';
const T_NOT_START = 'This Ortoo was not started with Start Ortoo: stop it with Ctrl+C in its window.';
const T_NO_SCRIPT = 'Stop Ortoo is not part of this copy of Ortoo (no bin\\ortoo-stop.ps1).';
const T_LINE = 'Stop Ortoo: Ortoo and the modem stop now.';
// (Modem off V1) the box asks what to stop: Stop Ortoo, Modem off only (modem-ui-test), Cancel.
const T_BOX = 'What do you want to stop? Ortoo and its modem stop. The modem releases PTT itself. To use Ortoo again: Start Ortoo (Start menu or desktop). Frees the radio for another program. Ortoo stays open.';
const T_STOPPING = 'Ortoo is stopping... You can close this tab.';
const T_OWN_STOPPING = 'Ortoo is stopping...'; // (p019 new26) Ortoo's own window: it closes by itself
const T_TIP = 'Stops Ortoo and the modem, as Stop Ortoo in the Start menu';
const T_NO_ANSWER = "Ortoo is not answering (stopped, or starting again). Try again when it's back.";
const T_STOPPED = 'Ortoo stopped. You can close this tab. To start it again: Start Ortoo (Start menu or desktop).';
const T_DID_NOT = `Ortoo did not stop. Use Stop Ortoo in the Start menu. Details: ${path.join(dataDir, 'stop.log')}`;
// (p019 A) the own window after its own Stop
const T_OWN_STOPPED = 'Ortoo stopped.';
const T_CLOSE_SELF = 'Ortoo stopped. You can close this window. To start it again: Start Ortoo.';
const T_REPEATING_RE = /^Your station is repeating for other stations right now \(last repeat \d+ s ago\)\. Stopping Ortoo now would interrupt them\.$/;

function writeStation(extra = {}) {
  fs.writeFileSync(path.join(dataDir, 'station.json'), JSON.stringify({ version: 1, audioIn: 'CABLE Output (VB-Audio Virtual Cable)', audioOut: 'CABLE Input (VB-Audio Virtual Cable)', ptt: 'rts:COM5', txDelay: 0.25, mode: 'narrow', cmdPort: MODEM, kissPort: KISS, extraArgs: [], ...extra }, null, 2));
}
// run.json as Start writes it: this Ortoo's pid (ortooPid), the modem: this test's (alive).
function writeRun(ortooPid, station = { mode: 'narrow', txDelay: 0.25 }) {
  fs.writeFileSync(path.join(dataDir, 'run.json'), JSON.stringify({
    ortoo: { pid: ortooPid, started: new Date().toISOString(), exe: process.execPath },
    modem: { pid: process.pid, started: new Date().toISOString(), exe: 'vardefm.exe' },
    station,
  }, null, 2));
}
const removeRun = () => { try { fs.rmSync(path.join(dataDir, 'run.json')); } catch { /* none */ } };
// (p018 step 1) the still running box stub's calls ({ argv, pid, at }), and whether a pid still runs.
const stillCalls = () => { try { return fs.readFileSync(STILL_LOG, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
const alivePid = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const stillAnswer = (line) => fs.writeFileSync(STILL_ANSWER, line);
const argOf = (c, k) => { const i = c.argv.indexOf(k); return i >= 0 ? c.argv[i + 1] : undefined; };
const stubCalls = () => { try { return fs.readFileSync(STUB_LOG, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };

let ortoo = null;
let ortooStartedAt = 0;
// env: extra variables; null drops one. run: write run.json naming this Ortoo (default).
async function startOrtoo({ env: extra = {}, run = true, navigate = true } = {}) {
  await stopOrtoo();
  const env = { ...process.env, ORTOO_SETTINGS: settingsPath, PORT: String(HTTP), ORTOO_STOP_CMD: STUB, ORTOO_STOP_PS1: STOP_PS1,
    ORTOO_STOP_WAIT_MS: String(WAIT_MS), ORTOO_SETUP_CMD: SETUP_STUB, ORTOO_SETUP_PS1: SETUP_PS1, ORTOO_MODEM_LOG_MS: '300', ORTOO_DIGI_QUIET_MS: '3000',
    ORTOO_STILL_BOX_CMD: STILL_STUB, ORTOO_STILL_BOX_PS1: STILL_PS1, ORTOO_STILL_BOX_MS: String(STILL_MS) };
  for (const [k, v] of Object.entries(extra)) { if (v === null) delete env[k]; else env[k] = v; }
  const o = fs.openSync(path.join(dataDir, 'server.out'), 'a');
  ortoo = spawn(process.execPath, [path.join(REPO, 'server.js')], { env, stdio: ['ignore', o, o], windowsHide: true });
  ortooStartedAt = Date.now();
  fs.closeSync(o);
  if (run) writeRun(ortoo.pid); else removeRun();
  await waitFor(async () => { const s = (await (await fetch(`http://127.0.0.1:${HTTP}/api/state`)).json()).state; return s.vara === 'online' && s.modem && s.kiss === 'online'; }, 30000, 'Ortoo online on the fake modem and KISS');
  if (!navigate) return;
  await send('Page.navigate', { url: `http://127.0.0.1:${HTTP}/` });
  await waitFor(() => evalIn("typeof renderState === 'function' && serverUp === true && !!settings.callsign && !!state.modem"), 20000, 'page');
  await sleep(500);
}
async function stopOrtoo() {
  if (!ortoo) return;
  const p = ortoo;
  ortoo = null;
  if (p.exitCode !== null || p.signalCode !== null) return;
  const gone = new Promise((r) => p.once('exit', r));
  p.kill();
  await gone;
}

function request(method, p, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : Buffer.isBuffer(body) ? body : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
    const h = { ...(data ? { 'Content-Length': data.length } : {}), ...(data && !Buffer.isBuffer(body) && typeof body !== 'string' ? { 'Content-Type': 'application/json' } : {}), ...headers };
    const req = http.request({ host: '127.0.0.1', port: HTTP, path: p, method, headers: h }, (res) => {
      let b = '';
      res.on('data', (d) => { b += d; });
      res.on('end', () => { let json = null; try { json = JSON.parse(b); } catch { /* not JSON */ } resolve({ status: res.statusCode, body: b, json }); });
    });
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}
const stateOf = async () => (await request('GET', '/api/state')).json.state;
const logOf = async () => (await request('GET', '/api/state')).json.log || [];
const stopApi = async () => (await request('GET', '/api/stop')).json || {};
const postStop = (body = {}) => request('POST', '/api/stop', body);
const pagesNow = async () => { try { return (await request('GET', '/api/pages')).json.pages; } catch (e) { return `error: ${e.message}`; } };

// The page's parts.
const ITEM = "(() => { const b = document.getElementById('mi-stop'); return b ? { text: b.textContent.trim(), disabled: b.disabled, title: b.title, inSettings: !!b.closest('#settings-menu'), afterSetup: !!b.previousElementSibling && b.previousElementSibling.id === 'mi-station-setup' } : null; })()";
const BOX = `(() => { const d = document.getElementById('dlg-stop'); if (!d) return null;
  const m = document.getElementById('stop-message');
  const body = [...d.querySelectorAll('p:not(#stop-message)')].map((p) => p.textContent.trim()).join(' ').replace(/\\s+/g, ' ');
  return { open: d.open, title: (d.querySelector('h2') || {}).textContent, text: body,
    buttons: [...d.querySelectorAll('button')].filter((b) => b.getClientRects().length > 0).map((b) => b.textContent.trim()),
    focused: document.activeElement ? document.activeElement.textContent.trim() : null,
    message: m && !m.hidden ? m.textContent.trim() : null }; })()`;
const BANNER = "(() => { const b = document.getElementById('stop-banner'); return b && !b.hidden ? b.textContent.trim() : null; })()";
const STATUS = "document.getElementById('status').textContent.trim()";
// (p014 g) the top bar's button
const TOP = "(() => { const b = document.getElementById('m-stop-ortoo'); return b ? { text: b.textContent.trim(), disabled: b.disabled, title: b.title } : null; })()";
const FOCUSED = "document.activeElement ? document.activeElement.id : null";
async function tab() {
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
}
async function enter() {
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
}
const REPEAT_BOX = "(() => { const d = document.getElementById('dlg-repeating'); return { open: d.open, text: document.getElementById('rp-text').textContent, send: document.getElementById('rp-send').textContent.trim(), focused: document.activeElement ? document.activeElement.textContent.trim() : null }; })()";
async function openMenu() {
  await evalIn("(() => { document.querySelectorAll('dialog[open]').forEach((d) => d.close()); return true; })()");
  await evalIn("(() => { const m = document.getElementById('settings-menu'); if (!m.hidden) document.getElementById('m-settings').click(); document.getElementById('m-settings').click(); return true; })()");
}
async function openBox() {
  await openMenu();
  await waitFor(async () => { const i = await evalIn(ITEM); return i && !i.disabled; }, 5000, 'Stop Ortoo... enabled');
  await evalIn("document.getElementById('mi-stop').click(), true");
  await waitFor(async () => { const b = await evalIn(BOX); return b && b.open; }, 5000, 'the Stop Ortoo box');
  return evalIn(BOX);
}
async function esc() {
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
}

// Back to idle with nothing queued.
async function idleAgain(fv) {
  const s = await stateOf();
  if (s.ping || s.session === 'connecting') await request('POST', '/api/call/cancel', {});
  if (s.session === 'connected' || s.session === 'disconnecting') fv.down();
  await request('POST', '/api/leveltest', { id: 'stop-test', action: 'stop' });
  const relay = (await request('GET', '/api/relay')).json || { items: [] };
  for (const it of relay.items || []) await request('POST', '/api/relay/cancel', { id: it.id });
  await waitFor(async () => { const x = await stateOf(); return x.session === 'idle' && !x.ping && !x.levelTest && !(await request('GET', '/api/relay')).json.job; }, 15000, 'idle');
  fv.holdBuffer = false;
}

// A digipeater's repeats, as digiact-test makes them: an "rpt" line in the modem log and a PTT pair.
const utcStamp = (ms) => new Date(ms).toISOString().slice(11, 23) + 'Z';
function newModemLog() {
  fs.mkdirSync(path.dirname(MODEM_LOG), { recursive: true });
  fs.writeFileSync(MODEM_LOG, [`--- Ortoo modem log, 2026-12-20 08:00:00 -08:00 (times below in UTC): vardefm.exe modem --digi ${CALL}`,
    `${utcStamp(Date.now() - 60000)} VardeFM narrow mode`, `${utcStamp(Date.now() - 60000)}   digi     : repeating for ${CALL}`, ''].join('\r\n'));
}
async function burst(fv) {
  fv.pttOn();
  fs.appendFileSync(MODEM_LOG, `${utcStamp(Date.now())}  1554.17s rpt ConnectReq BPSK 1/2  cw  1     0 B (resent    0) retry 0 air 1.99 s\r\n`);
  await sleep(250);
  fv.pttOff();
}

let edge; let fv; let kiss;
const kissSocks = new Set();
(async () => {
  out(`workdir ${workdir}`);
  try {
    fs.mkdirSync(path.join(dataDir, 'files'), { recursive: true });
    fs.mkdirSync(fakeBin, { recursive: true });
    fs.writeFileSync(STOP_PS1, '# stands in for bin\\ortoo-stop.ps1: never run (ORTOO_STOP_CMD is a stub)\r\n');
    fs.writeFileSync(SETUP_PS1, '# stands in for bin\\ortoo-setup.ps1: never run (ORTOO_SETUP_CMD is a stub)\r\n');
    fs.writeFileSync(STUB, `require('fs').appendFileSync(${J(STUB_LOG)}, JSON.stringify({ argv: process.argv.slice(2), settings: process.env.ORTOO_SETTINGS || null, at: Date.now() }) + '\\n');\n`);
    fs.writeFileSync(SETUP_STUB, "'use strict';\n// Station Setup's stand-in for stop-ui-test: runs nothing.\n");
    fs.writeFileSync(STILL_PS1, '# stands in for bin\\ortoo-still-running.ps1: never run (ORTOO_STILL_BOX_CMD is a stub)\r\n');
    // The box's stand-in: records its arguments; prints the answer the test writes (still-answer.txt,
    // taken once); ends by itself when Ortoo (-ParentPid) is gone, or after 60 s.
    fs.writeFileSync(STILL_STUB, `'use strict';
const fs = require('fs');
const a = process.argv.slice(2);
const at = Date.now();
fs.appendFileSync(${J(STILL_LOG)}, JSON.stringify({ argv: a, pid: process.pid, at }) + '\\n');
const pp = Number(a[a.indexOf('-ParentPid') + 1]);
const t = setInterval(() => {
  let alive = true;
  try { process.kill(pp, 0); } catch { alive = false; }
  if (!alive || Date.now() - at > 60000) { clearInterval(t); process.exit(0); }
  let ans = null;
  try { ans = fs.readFileSync(${J(STILL_ANSWER)}, 'utf8'); fs.rmSync(${J(STILL_ANSWER)}); } catch { /* not yet */ }
  if (ans !== null) { clearInterval(t); process.stdout.write(ans.trim() + '\\r\\n', () => process.exit(0)); }
}, 100);
`);
    fs.writeFileSync(settingsPath, JSON.stringify({
      callsign: CALL, varaHost: '127.0.0.1', varaCmdPort: MODEM, varaDataPort: MODEM + 1,
      httpPort: HTTP, listen: true, modem: 'auto', saveLog: false, downloadDir: path.join(dataDir, 'files'),
      kissHost: '127.0.0.1', kissPort: KISS, checkUpdates: false,
    }, null, 2));
    writeStation();
    fv = fakeVarde(MODEM, { goBox: false });
    kiss = net.createServer((sock) => { kissSocks.add(sock); sock.on('error', () => {}); sock.on('close', () => kissSocks.delete(sock)); }).listen(KISS, '127.0.0.1');
    edge = launchEdge({ cdp: CDP, profile: path.join(workdir, 'edge') });
    await waitFor(async () => {
      const p = (await (await fetch(`http://127.0.0.1:${CDP}/json/list`)).json()).find((t) => t.type === 'page');
      if (!p) return false;
      ws = new WebSocket(p.webSocketDebuggerUrl);
      await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
      return true;
    }, 20000, 'Edge');
    ws.onmessage = (e) => {
      const m = JSON.parse(e.data);
      if (m.method === 'Network.requestWillBeSent' && /\/api\/events$/.test(m.params.request.url)) eventsSeen.push({ at: Date.now() });
      if (m.id && pend.has(m.id)) { pend.get(m.id)(m.result || { exceptionDetails: m.error }); pend.delete(m.id); }
    };
    await send('Page.enable');
    await send('Runtime.enable');
    await send('Network.enable');
    await send('Emulation.setDeviceMetricsOverride', { width: 1100, height: 760, deviceScaleFactor: 1, mobile: false });
    await startOrtoo();

    await scenario('menu', 'Settings has "Stop Ortoo...", right after "Station Setup...", enabled; GET /api/stop ok', async () => {
      await openMenu();
      const item = await waitFor(async () => { const i = await evalIn(ITEM); return i && !i.disabled ? i : null; }, 5000, 'the item').catch(() => null) || await evalIn(ITEM);
      check(item && item.text === 'Stop Ortoo...' && item.inSettings && item.afterSetup, `the menu item, after Station Setup... (${J(item)})`);
      check(item && !item.disabled, `enabled (${J(item)})`);
      const g = await stopApi();
      check(g.ok === true && g.why === '', `GET /api/stop { ok: true, why: '' } (${J(g)})`);
      await openMenu(); await evalIn("document.getElementById('m-settings').click(), true");
    });

    await scenario('stop', 'the box; Cancel and Esc send nothing; Stop Ortoo: the stub, the line, the banner; Ortoo gone: stopped, no reconnect', async () => {
      const before = stubCalls().length;
      let b = await openBox();
      check(b.title === 'Stop Ortoo' && b.text === T_BOX, `the box: "${b.title}" / "${b.text}"`);
      check(J(b.buttons) === J(['Stop Ortoo', 'Modem off only', 'Cancel']) && b.focused === 'Cancel', `its buttons ${J(b.buttons)}, Cancel focused (${b.focused})`);
      await evalIn("document.getElementById('stop-no').click(), true");
      await sleep(400);
      b = await evalIn(BOX);
      check(!b.open && stubCalls().length === before, `Cancel: closed, nothing sent (${stubCalls().length - before} stub runs)`);
      await openBox();
      await esc();
      await sleep(400);
      b = await evalIn(BOX);
      check(!b.open && stubCalls().length === before, `Esc: closed, nothing sent (${stubCalls().length - before} stub runs)`);
      const n0 = (await logOf()).length;
      await openBox();
      await evalIn("document.getElementById('stop-yes').click(), true");
      const ran = await becomes(() => stubCalls().length === before + 1, 5000);
      const c = stubCalls().slice(-1)[0] || {};
      check(ran && J(c.argv) === J(['-File', STOP_PS1, '-BoxUnlessClean']) && c.settings === settingsPath, `the stub ran once: ${J(c.argv)}, ORTOO_SETTINGS ${c.settings}`);
      const lines = (await logOf()).slice(n0).map((l) => l.text);
      check(J(lines) === J([T_LINE]), `the line "${T_LINE}" (${J(lines)})`);
      const banner = await becomes(async () => (await evalIn(BANNER)) === T_STOPPING, 3000);
      check(banner, `the banner "${T_STOPPING}" (${J(await evalIn(BANNER))})`);
      check(!(await evalIn(BOX)).open, 'the box closed');
      const top = await evalIn(TOP);
      check(top && top.disabled && top.title === T_STOPPING, `the top bar's Stop Ortoo greyed, its title "${T_STOPPING}" (${J(top)}) (p014 g)`);
      // Ortoo goes (the stub stands in for Stop: the test ends it).
      await stopOrtoo();
      const stopped = await becomes(async () => (await evalIn(BANNER)) === T_STOPPED && (await evalIn(STATUS)) === T_STOPPED, 5000);
      check(stopped, `Ortoo gone: banner and status "${T_STOPPED}" (${J(await evalIn(BANNER))} / ${J(await evalIn(STATUS))})`);
      // Ortoo back (another start): the stopped page stays as it is.
      const e0 = eventsSeen.length;
      await startOrtoo({ navigate: false });
      await sleep(6000);
      check(eventsSeen.length === e0 && await pagesNow() === 0, `Ortoo back: no /api/events request (${eventsSeen.length - e0}), pages 0 (${await pagesNow()})`);
      check((await evalIn(BANNER)) === T_STOPPED, `still "${T_STOPPED}"`);
      // Away and back through the back/forward cache: still stopped, no connection.
      await send('Page.navigate', { url: 'about:blank' });
      await waitFor(async () => (await evalIn('location.href')) === 'about:blank', 5000, 'about:blank');
      const h = await send('Page.getNavigationHistory');
      await send('Page.navigateToHistoryEntry', { entryId: h.entries[h.currentIndex - 1].id });
      await waitFor(async () => (await evalIn('location.href')) === `http://127.0.0.1:${HTTP}/`, 5000, 'the page again');
      const cached = await evalIn("typeof renderState === 'function' && document.getElementById('stop-banner') && !document.getElementById('stop-banner').hidden");
      await sleep(2000);
      check(cached && await pagesNow() === 0 && (await evalIn(BANNER)) === T_STOPPED, `back from the cache: still stopped, pages 0 (cached ${cached}, pages ${await pagesNow()}, ${J(await evalIn(BANNER))})`);
      await startOrtoo();
    });

    await scenario('topbar', '(p014 g) the top bar\'s Stop Ortoo: enabled, the tooltip, the outline; Enter: the same box; Cancel / Esc: nothing, focus back; Tab order; Stop Ortoo from it', async () => {
      const before = stubCalls().length;
      const t = await waitFor(async () => { const x = await evalIn(TOP); return x && !x.disabled ? x : null; }, 5000, 'the button').catch(() => null) || await evalIn(TOP);
      check(t && t.text === 'Stop Ortoo' && !t.disabled && t.title === T_TIP, `#m-stop-ortoo "Stop Ortoo", enabled, title "${T_TIP}" (${J(t)})`);
      const look = await evalIn(`(() => {
        const b = document.getElementById('m-stop-ortoo');
        const p = document.createElement('span'); p.style.border = '1px solid color-mix(in srgb, var(--warn) 55%, transparent)'; document.body.append(p);
        const q = document.createElement('span'); q.style.border = '1px solid var(--border)'; document.body.append(q);
        const r = { line: getComputedStyle(b).borderTopColor, mix: getComputedStyle(p).borderTopColor, border: getComputedStyle(q).borderTopColor };
        p.remove(); q.remove(); return r;
      })()`);
      check(look.line === look.mix && look.line !== look.border, `its outline the --warn mix (${J(look)})`);
      await evalIn("document.getElementById('m-stop-ortoo').focus(), true");
      await enter();
      await waitFor(async () => { const b = await evalIn(BOX); return b && b.open; }, 5000, 'the box from the top bar');
      let b = await evalIn(BOX);
      check(b.title === 'Stop Ortoo' && b.text === T_BOX && b.focused === 'Cancel', `Enter on it: the same box, Cancel focused (${J(b)})`);
      await evalIn("document.getElementById('stop-no').click(), true");
      await sleep(400);
      check(!(await evalIn(BOX)).open && stubCalls().length === before && (await evalIn(FOCUSED)) === 'm-stop-ortoo', `Cancel: closed, nothing sent, the focus back on it (${await evalIn(FOCUSED)})`);
      await enter();
      await waitFor(async () => { const x = await evalIn(BOX); return x && x.open; }, 5000, 'the box again');
      await esc();
      await sleep(400);
      check(!(await evalIn(BOX)).open && stubCalls().length === before && (await evalIn(FOCUSED)) === 'm-stop-ortoo', `Esc: closed, nothing sent, the focus back on it (${await evalIn(FOCUSED)})`);
      // (p018 step 2) the top bar: Settings, Help, (p018 round 2) Comms Monitor, (the clock, the call), Stop Ortoo; then the toolbar
      await evalIn("document.getElementById('m-monitor').focus(), true");
      await tab();
      const f0 = await evalIn(FOCUSED);
      await tab();
      const f1 = await evalIn(FOCUSED);
      check(f0 === 'm-stop-ortoo' && f1 === 'm-connect', `Tab: Comms Monitor, Stop Ortoo, then the toolbar's Connect (${f0}, ${f1})`);
      await evalIn("document.getElementById('m-stop-ortoo').click(), true");
      await waitFor(async () => { const x = await evalIn(BOX); return x && x.open; }, 5000, 'the box');
      await evalIn("document.getElementById('stop-yes').click(), true");
      const ran = await becomes(() => stubCalls().length === before + 1, 5000);
      const banner = await becomes(async () => (await evalIn(BANNER)) === T_STOPPING, 3000);
      check(ran && banner, `Stop Ortoo from it: the stub ran once, the banner "${T_STOPPING}" (${stubCalls().length - before}, ${J(await evalIn(BANNER))})`);
      await stopOrtoo();
      await startOrtoo();
    });

    await scenario('topbar-live', '(p014 g) the top bar\'s Stop Ortoo follows the state without Settings: greyed with the reason during a ping / call / link, back after; Tab skips it greyed; GET /api/stop once per change, none for PTT-only updates', async () => {
      await evalIn(`(() => { window.__stopGets = 0; const f = window.fetch; window.__origFetch = f; window.fetch = (u, o) => { if (String(u).endsWith('/api/stop') && !(o && o.method === 'POST')) window.__stopGets++; return f(u, o); }; return true; })()`);
      const greyed = async (why) => becomes(async () => { const x = await evalIn(TOP); return x.disabled && x.title === why; }, 2000);
      const back = async () => becomes(async () => { const x = await evalIn(TOP); return !x.disabled && x.title === T_TIP; }, 3000);
      const p = await waitFor(async () => { const x = await request('POST', '/api/ping', { target: 'W1AW' }); return x.status === 200 ? x : null; }, 10000, 'a ping accepted');
      check(p.status === 200 && await greyed('Ortoo is pinging W1AW: wait for the ping to end.'), `a ping: greyed within 2 s, the reason as its title (${J(await evalIn(TOP))})`);
      await evalIn("document.getElementById('m-monitor').focus(), true");
      await tab();
      const fx = await evalIn("document.activeElement && document.activeElement.closest('.toolbar') ? 'toolbar' : (document.activeElement || {}).id");
      check(fx === 'toolbar', `greyed: Tab from Comms Monitor skips it to the toolbar (${fx}) (p018 step 2, round 2)`);
      await idleAgain(fv);
      check(await back(), `the ping ended: enabled again (${J(await evalIn(TOP))})`);
      await request('POST', '/api/connect', { callsign: 'W1AW' });
      check(await greyed('Ortoo is calling W1AW: Cancel call first.'), `a call: greyed with its reason (${J(await evalIn(TOP))})`);
      fv.connected(CALL, 'W1AW');
      check(await greyed('Ortoo is linked with W1AW: Disconnect first.'), `linked: greyed with its reason (${J(await evalIn(TOP))})`);
      await idleAgain(fv);
      check(await back(), `idle again: enabled (${J(await evalIn(TOP))})`);
      await sleep(1500);
      const n0 = await evalIn('window.__stopGets');
      for (let i = 0; i < 5; i++) { fv.pttOn(); await sleep(150); fv.pttOff(); await sleep(150); }
      await sleep(1500);
      const n1 = await evalIn('window.__stopGets');
      check(n1 === n0, `10 PTT-only state updates: no GET /api/stop (${n1 - n0})`);
      const s1 = await waitFor(async () => { const x = await request('POST', '/api/ping', { target: 'W1AW' }); return x.status === 200 ? x : null; }, 10000, 'a ping accepted');
      await greyed('Ortoo is pinging W1AW: wait for the ping to end.');
      const n2 = await evalIn('window.__stopGets');
      check(s1.status === 200 && n2 > n1, `a change in what blocks Stop (a ping): asked (${n2 - n1})`);
      await idleAgain(fv);
      await evalIn('(window.fetch = window.__origFetch, true)');
    });

    await scenario('topbar-down', '(p014 g review) Ortoo gone without Stop: the top bar\'s Stop Ortoo greyed (it must not mark the page stopped); back: enabled, the page live', async () => {
      await waitFor(async () => { const x = await evalIn(TOP); return x && !x.disabled; }, 5000, 'enabled');
      await stopOrtoo();
      const grey = await becomes(async () => { const x = await evalIn(TOP); return x.disabled && x.title === T_NO_ANSWER; }, 3000);
      check(grey, `Ortoo gone: greyed, its title "${T_NO_ANSWER}" (${J(await evalIn(TOP))})`);
      await startOrtoo({ navigate: false });
      const back = await becomes(async () => { const x = await evalIn(TOP); return !x.disabled && x.title === T_TIP && await evalIn('serverUp === true'); }, 15000);
      check(back && (await evalIn(BANNER)) === null, `Ortoo back: enabled, the page live, no banner (${J(await evalIn(TOP))}, ${J(await evalIn(BANNER))})`);
    });

    await scenario('menu-race', '(p014 g review) opening Settings while a live GET /api/stop is out: no second one at the same time', async () => {
      await evalIn(`(() => { window.__out = 0; window.__maxOut = 0; const f = window.fetch; window.__origFetch = f;
        window.fetch = (u, o) => {
          if (!(String(u).endsWith('/api/stop') && !(o && o.method === 'POST'))) return f(u, o);
          window.__out++; window.__maxOut = Math.max(window.__maxOut, window.__out);
          return f(u, o).then((r) => new Promise((res) => setTimeout(() => { window.__out--; res(r); }, 800)), (e) => { window.__out--; throw e; });
        }; return true; })()`);
      const p = await waitFor(async () => { const x = await request('POST', '/api/ping', { target: 'W1AW' }); return x.status === 200 ? x : null; }, 10000, 'a ping accepted');
      await becomes(() => evalIn('window.__out > 0'), 2000);
      await openMenu();
      await sleep(2500);
      const max = await evalIn('window.__maxOut');
      check(p.status === 200 && max === 1, `a live GET out and Settings opened: at most one GET /api/stop at once (${max})`);
      await evalIn("document.getElementById('m-settings').click(), true");
      await idleAgain(fv);
      await evalIn('(window.fetch = window.__origFetch, true)');
    });

    await scenario('watchdog', 'the stub does nothing: still connected waitMs after the 202 -> "Ortoo did not stop. ..."', async () => {
      await openBox();
      await evalIn("document.getElementById('stop-yes').click(), true");
      check(await becomes(async () => (await evalIn(BANNER)) === T_STOPPING, 3000), `first "${T_STOPPING}"`);
      await sleep(WAIT_MS - 1500);
      check((await evalIn(BANNER)) === T_STOPPING, `still stopping ${WAIT_MS - 1500} ms in (${J(await evalIn(BANNER))})`);
      const late = await becomes(async () => (await evalIn(BANNER)) === T_DID_NOT, 4000);
      check(late, `after waitMs: "${T_DID_NOT}" (${J(await evalIn(BANNER))})`);
      check(await evalIn('serverUp === true') && await pagesNow() === 1, 'the page still connected');
      // (review 4) Ortoo goes after all (a slow Stop): stopped, no reconnect.
      await stopOrtoo();
      const gone = await becomes(async () => (await evalIn(BANNER)) === T_STOPPED && (await evalIn(STATUS)) === T_STOPPED, 5000);
      check(gone, `then Ortoo gone: "${T_STOPPED}" (${J(await evalIn(BANNER))} / ${J(await evalIn(STATUS))})`);
      const e0 = eventsSeen.length;
      await startOrtoo({ navigate: false });
      await sleep(5000);
      check(eventsSeen.length === e0 && await pagesNow() === 0, `Ortoo back: no reconnect (${eventsSeen.length - e0} requests, pages ${await pagesNow()})`);
      await startOrtoo();
    });

    await scenario('no-answer', 'the POST gets no answer (a network error): stopping', async () => {
      const before = stubCalls().length;
      await openBox();
      await evalIn("(() => { const f = window.fetch; window.__realFetch = f; window.fetch = (u, o) => (String(u).includes('/api/stop') && o && o.method === 'POST' ? Promise.reject(new TypeError('Failed to fetch')) : f(u, o)); return true; })()");
      await evalIn("document.getElementById('stop-yes').click(), true");
      const ok = await becomes(async () => (await evalIn(BANNER)) === T_STOPPING, 3000);
      check(ok && stubCalls().length === before, `"${T_STOPPING}" (${J(await evalIn(BANNER))}), no error shown (${J((await evalIn(BOX)).message)})`);
      await startOrtoo();
    });

    await scenario('refuse', 'GET says why, the item disabled with it, POST 409 the same: calling / linked / a file / a relay delivery / a ping / a level test / Station Setup opening / not started by Start / no ortoo-stop.ps1', async () => {
      const before = stubCalls().length;
      const connect = async () => { await request('POST', '/api/connect', { callsign: 'W1AW' }); await waitFor(async () => (await stateOf()).session === 'connecting', 5000, 'calling'); };
      const link = async () => { await connect(); fv.connected(CALL, 'W1AW'); await waitFor(async () => (await stateOf()).session === 'connected', 5000, 'linked'); };
      const cases = [
        { name: 'calling', go: connect, why: 'Ortoo is calling W1AW: Cancel call first.' },
        { name: 'linked', go: link, why: 'Ortoo is linked with W1AW: Disconnect first.' },
        { name: 'a file', go: async () => {
          await link();
          fv.holdBuffer = true;
          request('POST', '/api/sendfile', Buffer.alloc(3000, 65), { 'X-Filename': 'big.bin', 'Content-Type': 'application/octet-stream' }).catch(() => {});
          await waitFor(async () => (await stateOf()).transfers.length > 0, 5000, 'a file going');
        }, why: 'A file is going (big.bin): wait for it, or Stop it.' },
        { name: 'a relay delivery', go: async () => {
          const r = await request('POST', '/api/sendfile', Buffer.alloc(200, 66), { 'X-Filename': 'relay.bin', 'X-To': 'W2XYZ', 'Content-Type': 'application/octet-stream' });
          if (r.status >= 300) throw new Error(`sendfile: ${r.status} ${r.body}`);
          await waitFor(async () => !!(await request('GET', '/api/relay')).json.job, 5000, 'the relay job');
        }, why: /^A queued delivery is in progress \(.*relay\.bin.* to W2XYZ\): wait for it, or cancel it in Deliveries\.$/ },
        { name: 'a ping', go: async () => {
          // Right after a link, its drain ("the last link is closing") refuses a ping for a moment.
          const r = await waitFor(async () => { const x = await request('POST', '/api/ping', { target: 'W1AW' }); return x.status === 200 ? x : null; }, 10000, 'a ping accepted');
          if (r.status !== 200) throw new Error(`ping: ${r.status} ${r.body}`);
          await waitFor(async () => !!(await stateOf()).ping, 5000, 'state.ping');
        }, why: 'Ortoo is pinging W1AW: wait for the ping to end.' },
        { name: 'a level test', go: async () => {
          const r = await request('POST', '/api/leveltest', { id: 'stop-test', action: 'start', seconds: 15 });
          if (r.status !== 200) throw new Error(`leveltest: ${r.status} ${r.body}`);
        }, why: 'A level test is running: wait for it to end.' },
        { name: 'not started by Start (no run.json)', go: async () => removeRun(), undo: () => writeRun(ortoo.pid), why: T_NOT_START },
        { name: 'not started by Start (run.json: another pid)', go: async () => writeRun(process.pid), undo: () => writeRun(ortoo.pid), why: T_NOT_START },
        { name: 'no ortoo-stop.ps1', go: async () => fs.renameSync(STOP_PS1, `${STOP_PS1}.away`), undo: () => fs.renameSync(`${STOP_PS1}.away`, STOP_PS1), why: T_NO_SCRIPT },
      ];
      const is = (want, got) => (want instanceof RegExp ? want.test(got || '') : got === want);
      for (const c of cases) {
        await c.go();
        const g = await stopApi();
        check(g.ok === false && is(c.why, g.why), `${c.name}: GET /api/stop says why (${J(g)})`);
        await openMenu();
        const dis = await becomes(async () => { const i = await evalIn(ITEM); return i.disabled && is(c.why, i.title); }, 5000);
        check(dis, `${c.name}: the item disabled, its title the reason (${J(await evalIn(ITEM))})`);
        const top = await evalIn(TOP);
        check(top && top.disabled && is(c.why, top.title), `${c.name}: the top bar's Stop Ortoo too, the same title (${J(top)}) (p014 g)`);
        await evalIn("document.getElementById('m-settings').click(), true");
        const r = await postStop();
        check(r.status === 409 && is(c.why, (r.json || {}).error), `${c.name}: POST 409, the same reason (${r.status} ${r.body})`);
        if (c.undo) c.undo();
        await idleAgain(fv);
      }
      // Station Setup opening (Change..., its stand-in runs nothing): its hold refuses Stop.
      const ss = await request('POST', '/api/station-setup', {});
      check(ss.status === 202, `Change... started (${ss.status} ${ss.body})`);
      const r = await postStop();
      check(r.status === 409 && (r.json || {}).error === 'Station Setup is opening already: Ortoo stops in a moment.', `Station Setup opening: POST 409 (${r.status} ${r.body})`);
      check(stubCalls().length === before, `the stub never ran (${stubCalls().length - before})`);
      await startOrtoo();
    });

    await scenario('stale', 'the item enabled while the server refuses: the 409 in the box, nothing run', async () => {
      const before = stubCalls().length;
      await openBox();
      removeRun();
      await evalIn("document.getElementById('stop-yes').click(), true");
      const m = await becomes(async () => (await evalIn(BOX)).message === T_NOT_START, 3000);
      const b = await evalIn(BOX);
      check(m && b.open, `the box stays open with "${T_NOT_START}" (${J(b)})`);
      check(stubCalls().length === before && (await evalIn(BANNER)) === null, `nothing run, no banner (${stubCalls().length - before}, ${J(await evalIn(BANNER))})`);
      writeRun(ortoo.pid);
      await evalIn("document.getElementById('stop-no').click(), true");
    });

    await scenario('hold', 'after a 202: Stop again "already"; Change..., Connect, Ping, CQ, Broadcast, Send File, a level test: 409 "Ortoo is stopping."; nothing sent', async () => {
      const r = await postStop();
      check(r.status === 202 && r.json && r.json.waitMs === WAIT_MS && r.json.log === path.join(dataDir, 'stop.log'), `202 { waitMs: ${WAIT_MS}, log } (${r.status} ${r.body})`);
      const again = await postStop();
      check(again.status === 409 && (again.json || {}).error === T_STOPPING_ALREADY, `Stop again: 409 "${T_STOPPING_ALREADY}" (${again.status} ${again.body})`);
      const g = await stopApi();
      check(g.ok === false && g.why === T_STOPPING_ALREADY, `GET /api/stop says so (${J(g)})`);
      const sent0 = fv.lines.length;
      const kissBytes0 = [...kissSocks].reduce((n, s) => n + s.bytesRead, 0);
      const tries = [
        ['Change...', () => request('POST', '/api/station-setup', {})],
        ['Connect', () => request('POST', '/api/connect', { callsign: 'W1AW' })],
        ['Ping', () => request('POST', '/api/ping', { target: 'W1AW' })],
        ['CQ', () => request('POST', '/api/cq', {})],
        ['Broadcast', () => request('POST', '/api/broadcast', { text: 'hello all' })],
        ['Send File', () => request('POST', '/api/sendfile', Buffer.alloc(100, 67), { 'X-Filename': 'h.bin', 'X-To': 'W2XYZ', 'Content-Type': 'application/octet-stream' })],
        ['a level test', () => request('POST', '/api/leveltest', { id: 'stop-test', action: 'start', seconds: 15 })],
      ];
      for (const [what, go] of tries) {
        const x = await go();
        check(x.status === 409 && (x.json || {}).error === T_HOLD, `${what}: 409 "${T_HOLD}" (${x.status} ${x.body})`);
      }
      await sleep(500);
      const s = await stateOf();
      const relay = (await request('GET', '/api/relay')).json || {};
      const kissBytes = [...kissSocks].reduce((n, x) => n + x.bytesRead, 0);
      const cmds = fv.lines.slice(sent0).map((x) => x.l);
      check(!cmds.some((l) => /CONNECT/.test(l)), `no CONNECT to the modem (${J(cmds)})`);
      check(s.session === 'idle' && !s.ping && !s.levelTest, `idle, no ping, no level test (${s.session}, ${J(s.ping)}, ${J(s.levelTest)})`);
      check(!(relay.items || []).some((i) => i.name === 'h.bin'), `the file not queued (${J((relay.items || []).map((i) => [i.name, i.status]))})`);
      check(kissBytes === kissBytes0, `no KISS bytes (${kissBytes - kissBytes0})`);
      await startOrtoo();
    });

    await scenario('hold-queue', '(review 1) a queued delivery due during the hold is not called; Retry now refused', async () => {
      const r0 = await request('POST', '/api/sendfile', Buffer.alloc(150, 68), { 'X-Filename': 'due.bin', 'X-To': 'W3DUE', 'Content-Type': 'application/octet-stream' });
      check(r0.status < 300, `Send File to W3DUE queued (${r0.status})`);
      await waitFor(async () => !!(await request('GET', '/api/relay')).json.job, 5000, 'the queue calling W3DUE');
      await request('POST', '/api/call/cancel', {});
      await waitFor(async () => { const q = (await request('GET', '/api/relay')).json; return !q.job && (await stateOf()).session === 'idle'; }, 10000, 'its call cancelled');
      await stopOrtoo();
      // Due a few seconds after the next start: inside the hold of the Stop below.
      const qf = path.join(dataDir, 'relay-queue.json');
      const db = JSON.parse(fs.readFileSync(qf, 'utf8'));
      const item = db.items.find((i) => i.name === 'due.bin');
      check(!!item, `due.bin in relay-queue.json (${J(db.items.map((i) => [i.name, i.status]))})`);
      const dueAt = Date.now() + 9000;
      Object.assign(item, { status: 'queued', nextAt: dueAt });
      fs.writeFileSync(qf, JSON.stringify(db, null, 1));
      const l0 = fv.lines.length;
      await startOrtoo({ navigate: false });
      const at = Date.now();
      const r = await postStop();
      check(r.status === 202 && at < dueAt - 1000, `Stop: 202, ${dueAt - at} ms before it falls due (${r.status})`);
      const early = fv.lines.slice(l0).filter((x) => /CONNECT .*W3DUE/.test(x.l));
      check(!early.length, `not called before the Stop (${J(early.map((x) => x.l))})`);
      const rt = await request('POST', '/api/relay/retry', { id: item.deliveryId });
      check(rt.status === 409 && (rt.json || {}).error === T_HOLD, `Retry now: 409 "${T_HOLD}" (${rt.status} ${rt.body})`);
      await sleep(Math.max(0, dueAt - Date.now()) + 4000);
      const calls = fv.lines.slice(l0).filter((x) => /CONNECT .*W3DUE/.test(x.l));
      check(!calls.length && (await stateOf()).session === 'idle', `fallen due during the hold: not called (${J(calls.map((x) => x.l))}, ${(await stateOf()).session})`);
      // Out of the queue while Ortoo is down (started again, a due item would be called at once).
      await stopOrtoo();
      const db2 = JSON.parse(fs.readFileSync(qf, 'utf8'));
      db2.items = db2.items.filter((i) => i.name !== 'due.bin');
      fs.writeFileSync(qf, JSON.stringify(db2, null, 1));
      await startOrtoo();
    });

    await scenario('setup-hold-queue', '(item 9 B) a queued delivery due during the Station Setup hold (Change...) is not called; Retry now refused', async () => {
      const r0 = await request('POST', '/api/sendfile', Buffer.alloc(150, 68), { 'X-Filename': 'due.bin', 'X-To': 'W3DUE', 'Content-Type': 'application/octet-stream' });
      check(r0.status < 300, `Send File to W3DUE queued (${r0.status})`);
      await waitFor(async () => !!(await request('GET', '/api/relay')).json.job, 5000, 'the queue calling W3DUE');
      await request('POST', '/api/call/cancel', {});
      await waitFor(async () => { const q = (await request('GET', '/api/relay')).json; return !q.job && (await stateOf()).session === 'idle'; }, 10000, 'its call cancelled');
      await stopOrtoo();
      // Due a few seconds after the next start: inside the hold of the Change... below.
      const qf = path.join(dataDir, 'relay-queue.json');
      const db = JSON.parse(fs.readFileSync(qf, 'utf8'));
      const item = db.items.find((i) => i.name === 'due.bin');
      check(!!item, `due.bin in relay-queue.json (${J(db.items.map((i) => [i.name, i.status]))})`);
      const dueAt = Date.now() + 9000;
      Object.assign(item, { status: 'queued', nextAt: dueAt });
      fs.writeFileSync(qf, JSON.stringify(db, null, 1));
      const l0 = fv.lines.length;
      await startOrtoo({ navigate: false });
      const at = Date.now();
      const r = await request('POST', '/api/station-setup', {});
      check(r.status === 202 && at < dueAt - 1000, `Change... (Station Setup): 202, ${dueAt - at} ms before it falls due (${r.status})`);
      const early = fv.lines.slice(l0).filter((x) => /CONNECT .*W3DUE/.test(x.l));
      check(!early.length, `not called before Change... (${J(early.map((x) => x.l))})`);
      const rt = await request('POST', '/api/relay/retry', { id: item.deliveryId });
      check(rt.status === 409 && (rt.json || {}).error === T_SETUP_HOLD, `Retry now: 409 "${T_SETUP_HOLD}" (${rt.status} ${rt.body})`);
      await sleep(Math.max(0, dueAt - Date.now()) + 4000);
      const calls = fv.lines.slice(l0).filter((x) => /CONNECT .*W3DUE/.test(x.l));
      check(!calls.length && (await stateOf()).session === 'idle', `fallen due during the hold: not called (${J(calls.map((x) => x.l))}, ${(await stateOf()).session})`);
      // Out of the queue while Ortoo is down (started again, a due item would be called at once).
      await stopOrtoo();
      const db2 = JSON.parse(fs.readFileSync(qf, 'utf8'));
      db2.items = db2.items.filter((i) => i.name !== 'due.bin');
      fs.writeFileSync(qf, JSON.stringify(db2, null, 1));
      await startOrtoo();
    });

    await scenario('hold-race', '(review 2) a start whose body was still arriving when Stop answered 202: 409 "Ortoo is stopping.", nothing sent', async () => {
      // Each request: headers and the first byte now, the rest after the Stop's 202.
      const slow = (p, body, headers) => {
        const data = Buffer.isBuffer(body) ? body : Buffer.from(JSON.stringify(body));
        let finish;
        const done = new Promise((resolve, reject) => {
          const req = http.request({ host: '127.0.0.1', port: HTTP, path: p, method: 'POST', headers: { 'Content-Length': data.length, 'Content-Type': 'application/json', ...headers } }, (res) => {
            let b = '';
            res.on('data', (d) => { b += d; });
            res.on('end', () => { let json = null; try { json = JSON.parse(b); } catch { /* not JSON */ } resolve({ status: res.statusCode, body: b, json }); });
          });
          req.on('error', reject);
          req.write(data.subarray(0, 1));
          finish = () => req.end(data.subarray(1));
        });
        return { done, finish: () => finish() };
      };
      const tries = [
        ['Connect', slow('/api/connect', { callsign: 'W1AW' })],
        ['Ping', slow('/api/ping', { target: 'W1AW' })],
        ['CQ', slow('/api/cq', {})],
        ['Broadcast', slow('/api/broadcast', { text: 'hello all' })],
        ['a level test', slow('/api/leveltest', { id: 'stop-test', action: 'start', seconds: 15 })],
        ['Send File', slow('/api/sendfile', Buffer.alloc(2000, 69), { 'X-Filename': 'race.bin', 'X-To': 'W2XYZ', 'Content-Type': 'application/octet-stream' })],
      ];
      await sleep(300);
      const l0 = fv.lines.length;
      const r = await postStop();
      check(r.status === 202, `Stop: 202 while their bodies are still coming (${r.status} ${r.body})`);
      for (const [, t] of tries) t.finish();
      for (const [what, t] of tries) {
        const x = await t.done;
        check(x.status === 409 && (x.json || {}).error === T_HOLD, `${what}: 409 "${T_HOLD}" (${x.status} ${x.body})`);
      }
      await sleep(500);
      const s = await stateOf();
      const q = (await request('GET', '/api/relay')).json || {};
      check(!fv.lines.slice(l0).some((x) => /CONNECT/.test(x.l)) && s.session === 'idle' && !s.ping && !s.levelTest && !(q.items || []).some((i) => i.name === 'race.bin'),
        `nothing sent or queued (${J(fv.lines.slice(l0).map((x) => x.l))}, ${s.session}, ${J((q.items || []).map((i) => i.name))})`);
      await startOrtoo();
    });

    await scenario('origin', 'POST /api/stop from a foreign Origin or Origin null: 403; text/plain: 415; the stub not run', async () => {
      const before = stubCalls().length;
      const a = await request('POST', '/api/stop', {}, { Origin: 'http://evil.example' });
      check(a.status === 403, `Origin http://evil.example: 403 (${a.status} ${a.body})`);
      const b = await request('POST', '/api/stop', {}, { Origin: 'null' });
      check(b.status === 403, `Origin null: 403 (${b.status} ${b.body})`);
      const c = await request('POST', '/api/stop', '{}', { 'Content-Type': 'text/plain' });
      check(c.status === 415 && /JSON/.test((c.json || {}).error || ''), `text/plain: 415 (${c.status} ${c.body})`);
      check(stubCalls().length === before, `the stub not run (${stubCalls().length - before})`);
      const g = await stopApi();
      check(g.ok === true, `not stopping afterwards (${J(g)})`);
    });

    await scenario('launch-fail', 'the launcher cannot start: 500 "Stop Ortoo did not start: ...", the line, no hold', async () => {
      // A command line over Windows' 32767 characters: the launch fails at once.
      await startOrtoo({ env: { ORTOO_STOP_CMD: path.join(workdir, 'x'.repeat(32700)) } });
      const n0 = (await logOf()).length;
      const r = await postStop();
      const e = (r.json || {}).error || '';
      check(r.status === 500 && /^Stop Ortoo did not start: \S/.test(e), `500 "Stop Ortoo did not start: ..." (${r.status} ${r.body.slice(0, 200)})`);
      const lines = (await logOf()).slice(n0).map((l) => l.text);
      check(lines.length === 1 && lines[0] === e, `the same line in the messages (${J(lines.map((l) => l.slice(0, 120)))})`);
      const again = await postStop();
      check(again.status === 500, `no hold: a second POST tries again, 500 (${again.status} ${again.body.slice(0, 120)})`);
      await startOrtoo();
    });

    await scenario('default', 'without ORTOO_STOP_PS1: <repo>\\bin\\ortoo-stop.ps1', async () => {
      await startOrtoo({ env: { ORTOO_STOP_PS1: null }, navigate: false });
      const before = stubCalls().length;
      const r = await postStop();
      const c = stubCalls().slice(before)[0] || await waitFor(() => stubCalls().slice(before)[0], 3000, 'the stub').catch(() => ({}));
      check(r.status === 202 && c.argv && c.argv[1] === path.join(REPO, 'bin', 'ortoo-stop.ps1'), `202, the stub got ${J(c.argv)}`);
      await startOrtoo();
    });

    await scenario('repeating', '(Q7) repeating for other stations: 409 naming Stop, nothing run; force: 202; the page asks Wait / Stop anyway', async () => {
      writeStation({ digi: true });
      newModemLog();
      await startOrtoo({ navigate: true });
      writeRun(ortoo.pid, { mode: 'narrow', txDelay: 0.25, digi: true, digiCall: CALL });
      let repeating = true;
      const pump = (async () => { while (repeating) { await burst(fv); await sleep(550); } })();
      try {
        await waitFor(async () => !!(await stateOf()).digiActive, 10000, 'state.digiActive');
        const before = stubCalls().length;
        const g = await stopApi();
        check(g.ok === true, `GET /api/stop: ok (the question comes with the POST) (${J(g)})`);
        const r = await postStop();
        check(r.status === 409 && T_REPEATING_RE.test((r.json || {}).error || '') && r.json.repeating && Number.isInteger(r.json.repeating.lastAgoS),
          `POST: 409 "${(r.json || {}).error}" with ${J((r.json || {}).repeating)}`);
        check(stubCalls().length === before, 'nothing run');
        // The page: Wait (focused) and Esc send nothing.
        await openBox();
        await evalIn("document.getElementById('stop-yes').click(), true");
        await waitFor(async () => (await evalIn(REPEAT_BOX)).open, 5000, 'the repeating box');
        let rb = await evalIn(REPEAT_BOX);
        check(T_REPEATING_RE.test(rb.text) && rb.send === 'Stop anyway' && rb.focused === 'Wait', `the box: "${rb.text}", "${rb.send}" / Wait, Wait focused (${rb.focused})`);
        await evalIn("document.getElementById('rp-wait').click(), true");
        await sleep(500);
        check(!(await evalIn(REPEAT_BOX)).open && stubCalls().length === before && (await evalIn(BANNER)) === null, `Wait: nothing sent, no banner (${stubCalls().length - before})`);
        // (review 3) CQ's question on the same page (askIfRepeating as CQ calls it): "Send anyway".
        await evalIn("(() => { document.querySelectorAll('dialog[open]').forEach((d) => d.close()); window.__cq = askIfRepeating((force) => api('/api/cq', force ? { force: true } : {})).catch(() => null); return true; })()");
        await waitFor(async () => (await evalIn(REPEAT_BOX)).open, 5000, 'CQ\'s repeating box');
        const cq = await evalIn(REPEAT_BOX);
        check(cq.send === 'Send anyway', `then CQ asks: its button "${cq.send}" (Send anyway)`);
        await evalIn("document.getElementById('rp-wait').click(), true");
        await sleep(300);
        await openBox();
        await evalIn("document.getElementById('stop-yes').click(), true");
        await waitFor(async () => (await evalIn(REPEAT_BOX)).open, 5000, 'the repeating box');
        await esc();
        await sleep(500);
        check(!(await evalIn(REPEAT_BOX)).open && stubCalls().length === before, `Esc: Wait, nothing sent (${stubCalls().length - before})`);
        // Stop anyway: { force: true }, it stops.
        await openBox();
        await evalIn("document.getElementById('stop-yes').click(), true");
        await waitFor(async () => (await evalIn(REPEAT_BOX)).open, 5000, 'the repeating box');
        await evalIn("document.getElementById('rp-send').click(), true");
        const ran = await becomes(() => stubCalls().length === before + 1, 5000);
        check(ran && (await becomes(async () => (await evalIn(BANNER)) === T_STOPPING, 3000)), `Stop anyway: the stub ran, "${T_STOPPING}" (${stubCalls().length - before}, ${J(await evalIn(BANNER))})`);
        rb = await evalIn(REPEAT_BOX);
        check(!rb.open && !(await evalIn(BOX)).open, 'both boxes closed');
        // The API: force goes.
        await startOrtoo({ navigate: false });
        writeRun(ortoo.pid, { mode: 'narrow', txDelay: 0.25, digi: true, digiCall: CALL });
        await waitFor(async () => !!(await stateOf()).digiActive, 10000, 'state.digiActive');
        const f = await postStop({ force: true });
        check(f.status === 202, `{ force: true }: 202 (${f.status} ${f.body})`);
      } finally {
        repeating = false;
        await pump;
        writeStation();
      }
    });

    // ---- (p018 step 1) the still running box ----
    const pageUrl = `http://127.0.0.1:${HTTP}/`;
    const closePage = () => send('Page.navigate', { url: 'about:blank' });
    async function pageBack() {
      await send('Page.navigate', { url: pageUrl });
      await waitFor(() => evalIn("typeof renderState === 'function' && serverUp === true"), 20000, 'page');
    }
    // Close the page and wait for the box (a new stub call); returns that call.
    async function boxAfterClose(what = 'the box') {
      const n = stillCalls().length;
      await closePage();
      await waitFor(async () => (await pagesNow()) === 0, 5000, 'no page');
      await waitFor(() => stillCalls().length > n, STILL_MS + 4000, what);
      return stillCalls()[n];
    }
    // No box within the time (and a margin): true.
    async function noBoxAfterClose() {
      const n = stillCalls().length;
      await closePage();
      await sleep(STILL_MS + 2000);
      return stillCalls().length === n;
    }
    const clearAnswer = () => { try { fs.rmSync(STILL_ANSWER); } catch { /* none */ } };
    // The page opened in Ortoo's own window (as Start opens it, /?window=app): only then a box.
    const announce = () => request('POST', '/api/own-window', {});
    // No queued delivery left by an earlier scenario (relay.bin to W2XYZ keeps retrying): one going
    // refuses Stop. Emptied while Ortoo is down.
    async function noQueue() {
      await stopOrtoo();
      const qf = path.join(dataDir, 'relay-queue.json');
      try { const db = JSON.parse(fs.readFileSync(qf, 'utf8')); db.items = []; fs.writeFileSync(qf, JSON.stringify(db, null, 1)); } catch { /* none */ }
    }

    // (review 1) The server's real PowerShell path (ORTOO_STILL_BOX_CMD unset), with a stand-in script that
    // answers at once and exits: the answer is never lost (read when its output has closed).
    await scenario('still-real', '(p018 step 1 review) the real PowerShell path: a box that answers and exits at once, five times: every answer taken', async () => {
      clearAnswer();
      const real = path.join(fakeBin, 'still-real.ps1');
      const realLog = path.join(workdir, 'still-real-calls.txt');
      fs.writeFileSync(real, ['param([string]$Mode, [int]$Port, [int]$ParentPid, [string]$ParentStart, [string]$Text)',
        `[IO.File]::AppendAllText('${realLog.replace(/'/g, "''")}', "$Mode $Port $ParentPid $ParentStart" + [Environment]::NewLine)`,
        // About 1 MB first, the answer last: still in the pipe when the process has gone.
        "$line = ('x' * 1023) + [Environment]::NewLine; $o = [Console]::Out; for ($i = 0; $i -lt 1024; $i++) { $o.Write($line) }",
        "$o.Write('answer=leave dontshow=1' + [Environment]::NewLine); $o.Flush()", 'exit 0', ''].join('\r\n'));
      await startOrtoo({ env: { ORTOO_STILL_BOX_CMD: null, ORTOO_STILL_BOX_PS1: real } });
      await announce();
      let taken = 0;
      for (let i = 0; i < 5; i++) {
        check((await request('POST', '/api/settings', { stillRunningBox: true })).status === 200, `round ${i + 1}: the box on`);
        await closePage();
        const got = await becomes(() => JSON.parse(fs.readFileSync(settingsPath, 'utf8')).stillRunningBox === false, STILL_MS + 8000);
        if (got) taken++;
        await pageBack();
      }
      const calls = (() => { try { return fs.readFileSync(realLog, 'utf8').split(/\r?\n/).filter(Boolean); } catch { return []; } })();
      check(calls.length === 5 && calls.every((l) => l.startsWith(`ask ${HTTP} ${ortoo.pid} `) && /^ask \d+ \d+ \d{13}$/.test(l)), `powershell ran the script five times: -Mode ask -Port ${HTTP} -ParentPid <Ortoo> -ParentStart <ms> (${JSON.stringify(calls)})`);
      check(taken === 5, `every answer taken ("Don't show this again" saved ${taken} of 5)`);
      check((await request('POST', '/api/settings', { stillRunningBox: true })).status === 200, 'the box on again (for the next scenarios)');
      await startOrtoo();
    });

    await scenario('still-box', '(p018 step 1) the last page closes: one box after 1.5 s; a reload none; never two; the page back closes it; unanswered: Ortoo runs on', async () => {
      clearAnswer();
      await startOrtoo();
      await announce();
      const n0 = stillCalls().length;
      await closePage();
      const closedAt = Date.now();
      await sleep(STILL_MS - 700);
      check(stillCalls().length === n0, `not before 1.5 s (${stillCalls().length - n0} box(es) after ${Date.now() - closedAt} ms)`);
      await pageBack();
      await sleep(STILL_MS + 1500);
      check(stillCalls().length === n0, `the page back within 1.5 s (a reload): no box (${stillCalls().length - n0})`);
      const t1 = Date.now();
      const c = await boxAfterClose();
      const after = c.at - t1;
      check(after >= STILL_MS - 100 && after <= STILL_MS + 3500, `one box, ${after} ms after the page closed`);
      check(c.argv[0] === '-File' && c.argv[1] === STILL_PS1 && argOf(c, '-Mode') === 'ask' && argOf(c, '-Port') === String(HTTP) && argOf(c, '-ParentPid') === String(ortoo.pid),
        `-File <ortoo-still-running.ps1> -Mode ask -Port ${HTTP} -ParentPid <Ortoo> (${J(c.argv)})`);
      check(!c.argv.includes('-Text'), 'the ask box: no -Text (the helper has the words)');
      // (review 5) Ortoo's start time too, so a pid Windows gives to another program is not taken for it.
      const started = Number(argOf(c, '-ParentStart'));
      check(Number.isFinite(started) && Math.abs(started - ortooStartedAt) < 5000, `-ParentStart: Ortoo's start time (${argOf(c, '-ParentStart')}, started about ${ortooStartedAt})`);
      check(alivePid(c.pid), 'the box is open (its process runs)');
      await sleep(2 * STILL_MS);
      check(stillCalls().length === n0 + 1, `no second box while it is open (${stillCalls().length - n0})`);
      await pageBack();
      check(await becomes(() => !alivePid(c.pid), 4000), 'the page back: the box closed (its process ended)');
      const s = await stateOf();
      check(s && s.vara === 'online' && stubCalls().length >= 0, 'unanswered: Ortoo runs on');
    });

    await scenario('still-none', '(p018 step 1) no box: my browser, Don\'t show again, not started by Start, during Stop, Station Setup opening, another page open, no page since the start', async () => {
      clearAnswer();
      await startOrtoo({ navigate: false });
      const n = stillCalls().length;
      await sleep(STILL_MS + 2000);
      check(stillCalls().length === n, 'no page since Ortoo started: no box');
      await pageBack();
      // (review 2) never opened in its own window (Edge not found: the browser; or opened by hand): no box
      check(await noBoxAfterClose(), 'a plain page only (never opened in its own window): no box');
      await pageBack();
      await announce();
      const cases = [
        { name: '"my browser" (openIn browser)', go: async () => request('POST', '/api/settings', { openIn: 'browser' }), undo: async () => request('POST', '/api/settings', { openIn: 'window' }) },
        { name: 'Don\'t show this again (stillRunningBox false)', go: async () => request('POST', '/api/settings', { stillRunningBox: false }), undo: async () => request('POST', '/api/settings', { stillRunningBox: true }) },
        { name: 'not started by Start (no run.json)', go: async () => removeRun(), undo: async () => writeRun(ortoo.pid) },
        { name: 'another page still open', go: async () => { const sse = http.get({ host: '127.0.0.1', port: HTTP, path: '/api/events' }, (r) => r.resume()); sse.on('error', () => {}); return sse; }, undo: async (sse) => sse.destroy() },
      ];
      for (const k of cases) {
        const x = await k.go();
        check(await noBoxAfterClose(), `${k.name}: no box`);
        await k.undo(x);
        await pageBack();
        await sleep(300);
      }
      const notYet = (re) => { try { return (fs.readFileSync(path.join(dataDir, 'ortoo-debug.log'), 'utf8').match(re) || []).length; } catch { return 0; } };
      const NOT_YET_SETUP = /still running box: not yet \(Station Setup is opening\)/g;
      const ny0 = notYet(NOT_YET_SETUP);
      const stAt = Date.now();
      const st = await request('POST', '/api/station-setup', {});
      check(st.status < 300, `Station Setup opening (${st.status})`);
      check(await noBoxAfterClose(), 'while Station Setup opens: no box');
      // (review 4) Setup never stopped Ortoo (the stub): its hold (60 s) lapses, and the box comes then.
      const nh = stillCalls().length;
      const came = await becomes(() => stillCalls().length > nh, 60000 - (Date.now() - stAt) + STILL_MS + 5000);
      const boxAt = came ? stillCalls()[nh].at : 0;
      check(came && boxAt >= stAt + 60000, `Station Setup's hold over (Ortoo still running): the box then (${came ? `${boxAt - stAt} ms after Change...` : 'none'})`);
      // (review 2, risk 3) the debug log says "not yet" once for the hold, not every STILL_MS
      check(notYet(NOT_YET_SETUP) - ny0 === 1, `the debug log: "not yet (Station Setup is opening)" once (${notYet(NOT_YET_SETUP) - ny0})`);
      await startOrtoo();
      await announce();
      const spAt = Date.now();
      const sp = await postStop();
      check(sp.status === 202, `Stop Ortoo (the stub): 202 (${sp.status})`);
      check(await noBoxAfterClose(), 'during Stop: no box');
      // (review 2, nit 4) Stop did not stop Ortoo (the stub): its hold (60 s) lapses, and the box comes then.
      const ns = stillCalls().length;
      const cameS = await becomes(() => stillCalls().length > ns, 60000 - (Date.now() - spAt) + STILL_MS + 5000);
      const boxS = cameS ? stillCalls()[ns].at : 0;
      check(cameS && boxS >= spAt + 60000, `Stop's hold over (Ortoo still running): the box then (${cameS ? `${boxS - spAt} ms after Stop` : 'none'})`);
      await startOrtoo();
      await announce();
    });

    await scenario('still-restart', '(p018 step 1 review 2) Ortoo restarted under its open window (Station Setup, an update): the window still its own; the line not written again', async () => {
      clearAnswer();
      await startOrtoo({ navigate: false });
      await send('Page.navigate', { url: `${pageUrl}?window=app` });
      await waitFor(() => evalIn("typeof renderState === 'function' && serverUp === true"), 20000, 'page');
      const W_LINE = 'Closing this window does not stop Ortoo: the station stays on the air. Use Stop Ortoo.';
      const lineCount = () => evalIn(`[...document.querySelectorAll('#screen > *')].filter((e) => e.textContent.trim().endsWith(${JSON.stringify(W_LINE)})).length`);
      check(await becomes(async () => (await lineCount()) === 1, 4000), `opened as its own window: the line (${await lineCount()})`);
      // A reload first (as after an update): the address is plain now; the tab remembers.
      await send('Page.reload');
      await sleep(300);
      await waitFor(() => evalIn("typeof renderState === 'function' && serverUp === true"), 20000, 'page');
      await sleep(800);
      check((await evalIn('location.search')) === '' && (await lineCount()) === 1, `a reload: plain address, still one line (${await lineCount()})`);
      // Ortoo goes and comes back (a new run); the window stays and reconnects by itself.
      await startOrtoo({ navigate: false });
      await waitFor(() => evalIn('serverUp === true'), 20000, 'the window back on the new Ortoo');
      await sleep(1000);
      check((await lineCount()) === 0, `the new run: the line not written again (${await lineCount()})`);
      const c = await boxAfterClose('the box after the restart').catch(() => null);
      check(!!c, 'the window closes after the restart: the box');
      await pageBack();
      await evalIn('sessionStorage.clear(), true'); // the test's tab is a plain page again
      await startOrtoo();
    });

    await scenario('still-leave', '(p018 step 1) Leave it running + Don\'t show this again: saved, no box next time; turned on: a box; Leave it running alone and the X: nothing changes', async () => {
      clearAnswer();
      await startOrtoo();
      await announce();
      const stops = stubCalls().length;
      await boxAfterClose();
      stillAnswer('answer=leave dontshow=1');
      check(await becomes(() => JSON.parse(fs.readFileSync(settingsPath, 'utf8')).stillRunningBox === false, 4000), 'settings.json: stillRunningBox false');
      await pageBack();
      check((await evalIn('settings.stillRunningBox')) === false, 'the page has it');
      check(await noBoxAfterClose(), 'next time: no box');
      await pageBack();
      check((await request('POST', '/api/settings', { stillRunningBox: true })).status === 200, 'turned on again (Chat Setup)');
      await boxAfterClose('a box again');
      stillAnswer('answer=leave dontshow=0');
      await sleep(1500);
      check(JSON.parse(fs.readFileSync(settingsPath, 'utf8')).stillRunningBox === true, 'Leave it running alone: the setting stays on');
      await pageBack();
      await boxAfterClose();
      stillAnswer('answer=close dontshow=0');
      await sleep(1500);
      const s = await stateOf();
      check(s && s.vara === 'online' && stubCalls().length === stops, `the X: nothing run, Ortoo runs on (${stubCalls().length - stops})`);
      await pageBack();
    });

    await scenario('still-open', '(p018 step 1) Open Ortoo: the box opens the window itself; nothing else happens', async () => {
      clearAnswer();
      await startOrtoo();
      await announce();
      const stops = stubCalls().length;
      const n = stillCalls().length;
      await boxAfterClose();
      stillAnswer('answer=open dontshow=0');
      await sleep(1500);
      const s = await stateOf();
      check(s && s.vara === 'online' && stubCalls().length === stops && stillCalls().length === n + 1, `nothing run, no other box (${stubCalls().length - stops}, ${stillCalls().length - n})`);
      check(JSON.parse(fs.readFileSync(settingsPath, 'utf8')).stillRunningBox !== false, 'the setting unchanged');
      await pageBack();
    });

    await scenario('still-stop', '(p018 step 1) Stop Ortoo in the box: Stop runs as from the page\'s button', async () => {
      clearAnswer();
      await noQueue();
      await startOrtoo();
      await announce();
      const before = stubCalls().length;
      await boxAfterClose();
      stillAnswer('answer=stop dontshow=0');
      check(await becomes(() => stubCalls().length === before + 1, 5000), `Stop ran once (${stubCalls().length - before})`);
      const call = stubCalls()[before] || { argv: [] };
      check(call.argv.includes('-BoxUnlessClean') && call.settings === settingsPath, `as from the page: -BoxUnlessClean, this settings.json (${J(call.argv)})`);
      const lines = (await logOf()).map((e) => e.text);
      check(lines.includes('Stop Ortoo: Ortoo and the modem stop now.'), 'the line "Stop Ortoo: Ortoo and the modem stop now."');
      await startOrtoo();
      await announce();
    });

    await scenario('still-refuse', '(p018 step 1) Stop Ortoo in the box while Ortoo is calling: the page\'s reason in a message box, nothing run', async () => {
      clearAnswer();
      await startOrtoo();
      await announce();
      const before = stubCalls().length;
      await request('POST', '/api/connect', { callsign: 'W1AW' });
      await waitFor(async () => (await stateOf()).session === 'connecting', 5000, 'calling');
      await boxAfterClose();
      const n = stillCalls().length;
      stillAnswer('answer=stop dontshow=0');
      await waitFor(() => stillCalls().length > n, 5000, 'the message box');
      const m = stillCalls()[n];
      check(argOf(m, '-Mode') === 'message' && argOf(m, '-Text') === 'Ortoo is calling W1AW: Cancel call first.', `a message box: ${J(m.argv.slice(2))}`);
      check(stubCalls().length === before, 'nothing run');
      stillAnswer('answer=ok dontshow=0');
      await sleep(800);
      check(stubCalls().length === before && (await stateOf()).session === 'connecting', 'OK: nothing run, Ortoo still calling');
      await pageBack();
      await idleAgain(fv);
    });

    await scenario('still-repeat', '(p018 step 1) Stop Ortoo in the box while repeating: the page\'s question, Wait / Stop anyway', async () => {
      clearAnswer();
      await noQueue();
      writeStation({ digi: true });
      newModemLog();
      await startOrtoo();
      await announce();
      writeRun(ortoo.pid, { mode: 'narrow', txDelay: 0.25, digi: true, digiCall: CALL });
      let repeating = true;
      const pump = (async () => { while (repeating) { await burst(fv); await sleep(550); } })();
      try {
        await waitFor(async () => !!(await stateOf()).digiActive, 10000, 'state.digiActive');
        const before = stubCalls().length;
        await boxAfterClose();
        let n = stillCalls().length;
        stillAnswer('answer=stop dontshow=0');
        await waitFor(() => stillCalls().length > n, 5000, 'the question');
        let q = stillCalls()[n];
        check(argOf(q, '-Mode') === 'question' && T_REPEATING_RE.test(argOf(q, '-Text') || ''), `the question: ${J(q.argv.slice(2))}`);
        stillAnswer('answer=wait dontshow=0');
        await sleep(1000);
        check(stubCalls().length === before, 'Wait: nothing run');
        await pageBack();
        await boxAfterClose();
        n = stillCalls().length;
        stillAnswer('answer=stop dontshow=0');
        await waitFor(() => stillCalls().length > n, 5000, 'the question');
        q = stillCalls()[n];
        stillAnswer('answer=force dontshow=0');
        check(await becomes(() => stubCalls().length === before + 1, 5000), `Stop anyway: Stop ran (${stubCalls().length - before})`);
      } finally {
        repeating = false;
        await pump;
        writeStation();
      }
      await startOrtoo();
      await announce();
    });
    // ---------------------------------------------- (p019 A) the own window closes after its Stop --
    const CLOSE_SPY = "if (!window.__closeWatched) { window.__closeWatched = true; const real = window.close.bind(window); window.close = () => { let b = null; try { const e = document.getElementById('stop-banner'); b = e && !e.hidden ? e.textContent.trim() : null; __closeSpy(JSON.stringify({ at: Date.now(), banner: b })); } catch { /* no binding */ } if (!window.__refuseClose) real(); }; }";
    const targets = async () => (await (await fetch(`http://127.0.0.1:${CDP}/json/list`)).json()).filter((t) => t.type === 'page');
    const opened = [];
    // A window of its own: a new tab at its address (one history entry, as Start's window), then
    // window.close() watched (in this page, and in the next after a reload).
    async function openWin(url) {
      const t = await (await fetch(`http://127.0.0.1:${CDP}/json/new?${url}`, { method: 'PUT' })).json();
      const w = { id: t.id, calls: [], n: 0, pend: new Map(), closed: false, closedAt: 0, ws: new WebSocket(t.webSocketDebuggerUrl) };
      opened.push(w);
      await new Promise((r, j) => { w.ws.onopen = r; w.ws.onerror = j; });
      w.ws.onmessage = (e) => {
        const m = JSON.parse(e.data);
        if (m.method === 'Runtime.bindingCalled' && m.params.name === '__closeSpy') w.calls.push({ ...JSON.parse(m.params.payload), seen: Date.now() });
        if (m.id && w.pend.has(m.id)) { w.pend.get(m.id)(m.result || { exceptionDetails: m.error }); w.pend.delete(m.id); }
      };
      w.ws.onclose = () => { if (!w.closed) { w.closed = true; w.closedAt = Date.now(); } };
      w.send = (method, params = {}) => new Promise((res) => {
        if (w.closed) { res({ exceptionDetails: 'the window is closed' }); return; }
        const i = ++w.n;
        w.pend.set(i, res);
        w.ws.send(JSON.stringify({ id: i, method, params }));
        setTimeout(() => { if (w.pend.has(i)) { w.pend.delete(i); res({ exceptionDetails: 'no answer' }); } }, 5000);
      });
      w.eval = async (expr) => {
        const r = await w.send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
        if (r.exceptionDetails) throw new Error(`eval: ${JSON.stringify(r.exceptionDetails).slice(0, 200)}`);
        return r.result.value;
      };
      await w.send('Runtime.enable');
      await w.send('Page.enable');
      await w.send('Runtime.addBinding', { name: '__closeSpy' });
      await w.send('Page.addScriptToEvaluateOnNewDocument', { source: CLOSE_SPY });
      await waitFor(() => w.eval("typeof renderState === 'function' && serverUp === true && !!settings.callsign && !!state.modem"), 20000, 'the window');
      await w.eval(`(() => { ${CLOSE_SPY} return true; })()`);
      await sleep(500);
      return w;
    }
    // Gone from Edge's list of pages (the tab closed itself).
    const gone = async (w) => !(await targets()).some((t) => t.id === w.id);
    async function closeAll() {
      for (const w of opened.splice(0)) {
        try { w.ws.close(); } catch { /* closed */ }
        if (!(await gone(w))) await fetch(`http://127.0.0.1:${CDP}/json/close/${w.id}`).catch(() => {});
      }
      for (const t of await targets()) if (/\/forms\/new\//.test(t.url)) await fetch(`http://127.0.0.1:${CDP}/json/close/${t.id}`).catch(() => {});
    }
    // Stop Ortoo + Yes in window w (the top bar's button).
    async function stopIn(w) {
      await waitFor(async () => !(await w.eval("document.getElementById('m-stop-ortoo').disabled")), 8000, 'Stop Ortoo enabled');
      await w.eval("document.getElementById('m-stop-ortoo').click(), true");
      await waitFor(() => w.eval("document.getElementById('dlg-stop').open"), 5000, 'the box');
      await w.eval("document.getElementById('stop-yes').click(), true");
      // (p019 new26) the own window: just "Ortoo is stopping..." (it closes by itself); a tab: as before
      const want = (await w.eval('ownWindow')) ? T_OWN_STOPPING : T_STOPPING;
      let seen = null;
      const ok = await becomes(async () => { seen = await w.eval(BANNER); return seen === want; }, 5000);
      const top = await w.eval(TOP);
      check(ok && top && top.disabled && top.title === want, `stopping: the banner and the top bar's Stop Ortoo title "${want}" (${J(seen)}, ${J(top)})`);
    }
    const bannerIn = (w) => w.eval(BANNER).catch(() => 'closed');
    // Ortoo up, the main page blank: only the test's windows are Ortoo's pages.
    async function freshStart() {
      await closeAll();
      await send('Page.navigate', { url: 'about:blank' });
      await startOrtoo({ navigate: false });
      await waitFor(async () => (await pagesNow()) === 0, 5000, 'no page');
    }
    // Ortoo goes (the stub stands in for Stop: the test ends it); then watch w: "Ortoo stopped." at
    // once, still open a second later, closed within 3.5 s. { at, banner, early, closedAfter, spy }
    async function goAndWatch(w) {
      const at = Date.now();
      await stopOrtoo();
      let banner = null; let seenAt = 0;
      await becomes(async () => { banner = await bannerIn(w); if (banner === T_OWN_STOPPED && !seenAt) seenAt = Date.now(); return banner === T_OWN_STOPPED; }, 1000);
      await sleep(Math.max(0, at + 1100 - Date.now()));
      const early = w.closed || (await gone(w));
      await becomes(async () => w.closed && (await gone(w)), 3500);
      const spy = w.calls[0] || null;
      return { at, banner, early, closed: w.closed && (await gone(w)), closedAfter: w.closedAt ? w.closedAt - at : null, sinceSeen: w.closedAt && seenAt ? w.closedAt - seenAt : null, spy };
    }

    await scenario('close-own', "(p019 A) Ortoo's own window, Stop Ortoo + Yes: Stop runs as before (-BoxUnlessClean); Ortoo gone: \"Ortoo stopped.\", then the window closes by itself (about 1.5 s); no still running box", async () => {
      await freshStart();
      const w = await openWin(`http://127.0.0.1:${HTTP}/?window=app`);
      check(await w.eval('ownWindow === true && history.length === 1'), "opened as Start opens it (/?window=app, one history entry): Ortoo's own window");
      const s0 = stillCalls().length;
      const before = stubCalls().length;
      await stopIn(w);
      const c = stubCalls().slice(-1)[0] || {};
      check(stubCalls().length === before + 1 && J(c.argv) === J(['-File', STOP_PS1, '-BoxUnlessClean']), `Stop ran as before, once, with -BoxUnlessClean (its box after an unclean stop): ${J(c.argv)}`);
      check(!w.closed && w.calls.length === 0, `stopping: the window stays open, no close yet (${w.calls.length})`);
      const r = await goAndWatch(w);
      check(r.banner === T_OWN_STOPPED, `Ortoo gone: "${T_OWN_STOPPED}" at once (${J(r.banner)})`);
      check(!r.early, 'still open about 1 s after');
      check(r.closed && r.closedAfter >= 1300 && r.closedAfter <= 3500, `then the window closes by itself, ${r.closedAfter} ms after Ortoo went (about 1.5 s)`);
      check(r.sinceSeen !== null && r.sinceSeen >= 1200, `the close comes about 1.5 s after "${T_OWN_STOPPED}" showed, not sooner (${r.sinceSeen} ms)`);
      check(r.spy && r.spy.banner === T_OWN_STOPPED, `window.close() called with "${T_OWN_STOPPED}" on screen (${J(r.spy)})`);
      await sleep(STILL_MS + 1000);
      check(stillCalls().length === s0, `no still running box (${stillCalls().length - s0})`);
      await startOrtoo({ navigate: false });
      await sleep(STILL_MS + 1500);
      check(stillCalls().length === s0 && (await pagesNow()) === 0, `Ortoo started again: still no box, no page (${stillCalls().length - s0}, pages ${await pagesNow()})`);
    });

    await scenario('close-late', '(p019 A) a Stop that does not stop Ortoo: "Ortoo did not stop. ...", the window stays; Ortoo going after all: "Ortoo stopped.", then it closes', async () => {
      await freshStart();
      const w = await openWin(`http://127.0.0.1:${HTTP}/?window=app`);
      await stopIn(w);
      check(await becomes(async () => (await bannerIn(w)) === T_DID_NOT, WAIT_MS + 3000), `"${T_DID_NOT}" (${J(await bannerIn(w))})`);
      await sleep(1500);
      check(!w.closed && !(await gone(w)) && w.calls.length === 0, `the window stays open (${w.calls.length} close calls)`);
      const r = await goAndWatch(w);
      check(r.banner === T_OWN_STOPPED && !r.early && r.closed && r.closedAfter >= 1300, `Ortoo going after all: "${r.banner}", then closed ${r.closedAfter} ms after`);
    });

    await scenario('close-refused', '(p019 A) the close refused (Edge: a window with more than one history entry): "Ortoo stopped. You can close this window. To start it again: Start Ortoo."; no reconnect', async () => {
      await freshStart();
      const w = await openWin(`http://127.0.0.1:${HTTP}/?window=app`);
      await w.eval('window.__refuseClose = true');
      await stopIn(w);
      const at = Date.now();
      await stopOrtoo();
      check(await becomes(() => w.calls.length > 0, 3500), `window.close() called (${J(w.calls[0])})`);
      const t = w.calls[0] ? w.calls[0].seen : Date.now();
      await sleep(Math.max(0, t + 250 - Date.now()));
      check((await bannerIn(w)) === T_OWN_STOPPED, `just after: still "${T_OWN_STOPPED}" (${J(await bannerIn(w))})`);
      check(await becomes(async () => (await bannerIn(w)) === T_CLOSE_SELF, 1500), `0.5 s later: "${T_CLOSE_SELF}" (${J(await bannerIn(w))}; ${w.calls[0] ? w.calls[0].seen - at : '?'} ms after Ortoo went)`);
      check((await w.eval(STATUS)) === T_CLOSE_SELF, `the status line too (${J(await w.eval(STATUS))})`);
      await startOrtoo({ navigate: false });
      await sleep(5000);
      check((await pagesNow()) === 0 && (await w.eval('serverUp')) === false && w.calls.length === 1, `Ortoo back: no reconnect, no second close (pages ${await pagesNow()}, ${w.calls.length} calls)`);
    });

    await scenario('close-reload', "(p019 A) the window reloaded (still Ortoo's own window), then Stop: it closes", async () => {
      await freshStart();
      const w = await openWin(`http://127.0.0.1:${HTTP}/?window=app`);
      await w.send('Page.reload');
      await sleep(500);
      await waitFor(() => w.eval("typeof renderState === 'function' && serverUp === true && !!state.modem"), 20000, 'reloaded');
      check(await w.eval("ownWindow === true && location.search === ''"), "after a reload: still Ortoo's own window (the plain address)");
      await stopIn(w);
      const r = await goAndWatch(w);
      check(r.banner === T_OWN_STOPPED && r.closed && r.closedAfter >= 1300, `Ortoo gone: "${r.banner}", closed ${r.closedAfter} ms after`);
    });

    await scenario('close-tab', '(p019 A) a plain tab: as before, "Ortoo stopped. You can close this tab. ...", no close', async () => {
      await freshStart();
      const w = await openWin(`http://127.0.0.1:${HTTP}/`);
      check(await w.eval('ownWindow === false'), 'a plain tab');
      await stopIn(w);
      await stopOrtoo();
      check(await becomes(async () => (await bannerIn(w)) === T_STOPPED, 3000), `"${T_STOPPED}" (${J(await bannerIn(w))})`);
      await sleep(3000);
      check(w.calls.length === 0 && !w.closed && !(await gone(w)) && (await bannerIn(w)) === T_STOPPED, `no close, the tab stays as before (${w.calls.length} calls)`);
      await startOrtoo({ navigate: false });
      await sleep(5000);
      check((await pagesNow()) === 0, `Ortoo back: no reconnect, as before (pages ${await pagesNow()})`);
    });

    await scenario('close-other', '(p019 A) two own windows, Stop in one: that one closes; the other as before (Ortoo not answering, back when Ortoo is)', async () => {
      await freshStart();
      const a = await openWin(`http://127.0.0.1:${HTTP}/?window=app`);
      const b = await openWin(`http://127.0.0.1:${HTTP}/?window=app`);
      await stopIn(a);
      const r = await goAndWatch(a);
      check(r.closed && r.closedAfter >= 1300, `the one whose Stop was clicked closes (${r.closedAfter} ms)`);
      check(b.calls.length === 0 && !b.closed && !(await gone(b)), `the other: no close (${b.calls.length} calls)`);
      check((await b.eval(BANNER)) === null && (await b.eval(TOP)).title === T_NO_ANSWER, `the other: no banner, Stop Ortoo greyed "${T_NO_ANSWER}" (${J(await b.eval(TOP))})`);
      await startOrtoo({ navigate: false });
      check(await becomes(() => b.eval('serverUp === true'), 15000) && (await pagesNow()) === 1, `Ortoo back: the other window back (pages ${await pagesNow()})`);
    });

    await scenario('close-outside', "(p019 A) Ortoo gone without the page's Stop (Stop from the Start menu, Ctrl+C): no close; back when Ortoo is", async () => {
      await freshStart();
      const w = await openWin(`http://127.0.0.1:${HTTP}/?window=app`);
      await stopOrtoo();
      await sleep(4000);
      check(w.calls.length === 0 && !w.closed && !(await gone(w)) && (await bannerIn(w)) === null, `no close, no banner (${w.calls.length} calls, ${J(await bannerIn(w))})`);
      await startOrtoo({ navigate: false });
      check(await becomes(() => w.eval('serverUp === true'), 15000), 'Ortoo back: the window back');
    });

    await scenario('close-update', '(p019 A) a Stop that did not stop, then an update starting, or Change... (Station Setup): Ortoo gone: no close, back when Ortoo is; an update or Change... alone: no close', async () => {
      const cases = [
        ['an update starting', "(rememberUpdating({ latest: { version: '9.9.9' }, log: 'C:\\\\x\\\\setup.log', backMs: 180000 }), renderUpdating(), true)", "(forgetUpdating(), renderUpdating(), true)"],
        ['Change... (Station Setup)', '(setupStopped = true, setupAt = Date.now(), setupDown = false, true)', '(setupStopped = false, true)'],
      ];
      for (const [name, start, end] of cases) {
        for (const late of [true, false]) {
          await freshStart();
          const w = await openWin(`http://127.0.0.1:${HTTP}/?window=app`);
          if (late) {
            await stopIn(w);
            await waitFor(async () => (await bannerIn(w)) === T_DID_NOT, WAIT_MS + 3000, 'did not stop');
          }
          await w.eval(start);
          await stopOrtoo();
          await sleep(3500);
          const tag = `${late ? 'after a Stop that did not stop, ' : ''}${name}`;
          check(w.calls.length === 0 && !w.closed && !(await gone(w)), `${tag}: Ortoo gone: no close (${w.calls.length} calls)`);
          const down = await w.eval("({ up: serverUp, stop: stopPhase, banner: (() => { const e = document.getElementById('stop-banner'); return e && !e.hidden ? e.textContent.trim() : null; })() })").catch(() => null);
          check(!!down && down.up === false && down.stop === null && !/^Ortoo (stopped\.|is stopping|did not stop)/.test(down.banner || ''), `${tag}: meanwhile Ortoo not answering, as for any update or Station Setup (no Stop text) (${J(down)})`);
          await startOrtoo({ navigate: false });
          check(await becomes(() => w.eval('serverUp === true'), 15000), `${tag}: Ortoo back: the window back`);
          await sleep(1500);
          check((await pagesNow()) === 1, `${tag}: Ortoo back: one page, the window's (${await pagesNow()})`);
          await w.eval(end).catch(() => {});
        }
      }
    });

    await scenario('close-before', '(p019 A review) Change... (Station Setup) that never stopped Ortoo, or an update remembered, before the Stop: Ortoo gone after the Stop: the window still closes', async () => {
      const cases = [
        ['Change... (Station Setup) a moment before', '(setupStopped = true, setupAt = Date.now(), setupDown = false, true)'],
        ['an update remembered from before', "(rememberUpdating({ latest: { version: '9.9.9' }, log: 'C:\\\\x\\\\setup.log', backMs: 180000 }), true)"],
      ];
      for (const [name, before] of cases) {
        await freshStart();
        const w = await openWin(`http://127.0.0.1:${HTTP}/?window=app`);
        await w.eval(before);
        await sleep(500);
        await stopIn(w);
        const r = await goAndWatch(w);
        check(r.banner === T_OWN_STOPPED && !r.early && r.closed && r.closedAfter >= 1300, `${name}, then Stop: Ortoo gone: "${J(r.banner)}", closed ${r.closedAfter} ms after`);
      }
    });

    await scenario('close-forms', '(p019 A) a form opened from the window stays open when the window closes', async () => {
      await freshStart();
      const w = await openWin(`http://127.0.0.1:${HTTP}/?window=app`);
      await waitFor(() => w.eval('Array.isArray(formList) && formList.length > 0').catch(() => false), 10000, 'the forms').catch(() => {});
      await w.send('Runtime.evaluate', { expression: "openBlankForm({ file: 'LAXNORTHEAST_ICS213.html', form: 'ICS 213' }), true", userGesture: true });
      const form = await waitFor(async () => (await targets()).find((t) => /\/forms\/new\/LAXNORTHEAST_ICS213\.html/.test(t.url)), 8000, 'the form window').catch(() => null);
      check(!!form, `the form opened in a window of its own (${form ? form.url.slice(0, 80) : 'none'})`);
      await stopIn(w);
      const r = await goAndWatch(w);
      check(r.closed, `Ortoo's window closed (${r.closedAfter} ms)`);
      await sleep(1000);
      check(!!form && (await targets()).some((t) => t.id === form.id), 'the form window still open');
    });
    await closeAll();
    await send('Page.navigate', { url: 'about:blank' });
  } catch (err) {
    out(`setup failed: ${err.stack || err.message}`);
    results.push({ name: 'setup', title: err.message, ok: false });
  } finally {
    await stopOrtoo();
    if (fv) for (const s of fv.servers) s.close();
    for (const s of kissSocks) s.destroy();
    if (kiss) kiss.close();
    if (edge) { const { left } = await edge.close(); if (left.length) out(`Edge processes still running: ${left.join(', ')}`); }
    out('=== summary');
    for (const r of results) out(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}: ${r.title}`);
    const failed = results.filter((r) => !r.ok).length;
    out(failed ? `${failed} of ${results.length} FAILED` : `all ${results.length} passed`);
    process.exit(failed ? 1 : 0);
  }
})();
