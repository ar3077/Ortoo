// modem-ui-test.js - Modem off V1 in Ortoo's own page (headless Edge): the Stop Ortoo box's
// "Modem off only", the page while the modem is off, and Turn modem on (C:\temp\modem-off-proposal.txt,
// part c).
//
//   node tools/modem-ui-test.js [workdir] [--only name,name]
//
// One Ortoo on a fake VardeFM (7944/7945, a KISS listener on 7948, HTTP 3475, CDP 9341), its data
// folder under the workdir with a station.json and a run.json naming this Ortoo (as Start writes
// it). bin\ortoo-modem.ps1 is a stub (tools\modem-stub.js, ORTOO_MODEM_CMD): it records its
// arguments and writes modem-power.json as its plan says (scripts-test runs the real script). Stop
// and Station Setup are stubs that run nothing. ORTOO_VARA_EXE_FILE names the VARA FM program the
// server looks for: no-such-varafm.exe, or node.exe for "VARA FM is running".
//
//   box         Settings > Stop Ortoo... and the top bar's Stop Ortoo open one box: "What do you want
//               to stop?", Stop Ortoo (Ortoo and its modem stop ...), Modem off only (frees the radio
//               for another program; Ortoo stays open), Cancel focused; Cancel and Esc
//               send nothing
//   off         Modem off only: the script run once with -Off -Id; the box closes; while it turns off
//               "Turning the modem off..." (bar and status), Connect greyed "The modem is turning
//               off..."; then the amber bar "Modem off: your station is not on the air. The radio is
//               free for another program.", the status "Modem off", Connect is "Turn modem on"
//               (enabled), CQ, Broadcast, Send File, Audio Level Check... and On frequency's Ping /
//               Connect / Send file greyed "Modem off"; Forms, Winlink and Deliveries usable;
//               Deliveries says "The modem is off: queued deliveries wait."; the box without "Modem off
//               only"; after a reload all the same
//   on          Turn modem on: the script run once with -On; "Turning the modem on..." and Connect
//               greyed "The modem is starting..." meanwhile; then no bar, Connect again, the
//               Deliveries note gone
//   off-warn    a modem ended by force (the script's exit 1): the bar's note is its WARNING line, as
//               it is ("Not turned on:" only for a failed Turn modem on)
//   on-refused  Turn modem on refused by the server (the modem is starting already): its reason in
//               a toast
//   on-fails    Turn modem on refused by the script (a port held by VARA FM): the bar stays, with
//               "Not turned on: <the reason>"
//   vara        VARA FM running: Turn modem on asks ("VARA FM is running (node.exe). ..."), Cancel
//               focused; Cancel and Esc run nothing; Turn on anyway runs the script
//   vara-twice  (round 2) Turn modem on clicked twice at once with VARA FM running: one question;
//               Cancel runs nothing and asks no more; Turn on anyway runs the script once
//   off-texts   (round 2) while the modem is off: About's Modem row "Modem off", the Audio Level
//               Check "Modem off" (and why); the Stop Ortoo box open while the modem turns on: its
//               text follows (starting, then on), Modem off only back once it is on; then turning off
//   refuse      Modem off only while linked: the server's reason in the box, nothing run
//   repeating   the station repeating for others: Modem off only asks Wait (focused) / Turn off
//               anyway; Wait runs nothing; Turn off anyway turns it off
//   still       the still running box (the last page closes; a stub records its arguments): with the
//               modem on no -ModemOff; while it is off -ModemOff (the box then says "The modem is off:
//               your station is not on the air.", bin\ortoo-still-running.ps1)
//   shots       screenshots of the box and of Ortoo with the modem off, 1440x900 and 900x600, to
//               C:\temp\modemoff\ (or ORTOO_SHOTS_DIR)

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
const CDP = 9341;
const HTTP = 3475;
const MODEM = 7944;
const KISS = 7948;
const CALL = 'N3LO';
const args = process.argv.slice(2);
const onlyAt = args.indexOf('--only');
const only = onlyAt >= 0 ? String(args[onlyAt + 1] || '').split(',').filter(Boolean) : null;
const positional = args.filter((a, i) => !(onlyAt >= 0 && (i === onlyAt || i === onlyAt + 1)));
const workdir = path.resolve(positional[0] || fs.mkdtempSync(path.join(os.tmpdir(), 'ortoo-modem-ui-test-')));
fs.mkdirSync(workdir, { recursive: true });
const SHOTS = process.env.ORTOO_SHOTS_DIR || 'C:\\temp\\modemoff';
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
async function key(k, code, vk) {
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code, windowsVirtualKeyCode: vk });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk });
}
const esc = () => key('Escape', 'Escape', 27);

// ------------------------------------------------------------ the station --
const dataDir = path.join(workdir, 'data');
const settingsPath = path.join(dataDir, 'settings.json');
const fakeBin = path.join(workdir, 'fake-bin');
const NOOP = path.join(workdir, 'noop.js');
const MODEM_PS1 = path.join(fakeBin, 'ortoo-modem.ps1');
const STUB = path.join(REPO, 'tools', 'modem-stub.js');
const STUB_LOG = path.join(workdir, 'modem-stub-calls.jsonl');
const PLAN = path.join(workdir, 'modem-plan.json');
const VARA_FILE = path.join(workdir, 'vara-exe.txt');
const STILL_STUB = path.join(workdir, 'still-stub.js');
const STILL_LOG = path.join(workdir, 'still-stub-calls.jsonl');
const stillCalls = () => { try { return fs.readFileSync(STILL_LOG, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
const MODEM_LOG = path.join(dataDir, 'logs', 'modem-20261227-080000.txt');

// The texts (the proposal, part c).
const T_ASK = 'What do you want to stop?';
const T_STOP_HINT = 'Ortoo and its modem stop. The modem releases PTT itself. To use Ortoo again: Start Ortoo (Start menu or desktop).';
const T_STOP_HINT_OFF = 'Ortoo stops (the modem is off already). To use Ortoo again: Start Ortoo (Start menu or desktop).';
const T_OFF_HINT = 'Frees the radio for another program. Ortoo stays open.';
const T_BAR = 'Modem off: your station is not on the air. The radio is free for another program.';
const T_STOPPING = 'Turning the modem off...';
const T_STARTING = 'Turning the modem on...';
const T_ON_TIP = 'Turn the modem on: Ortoo connects to it again';
const T_STOPPING_TIP = 'The modem is turning off...';
const T_STARTING_TIP = 'The modem is starting...';
const T_WHY = 'Modem off';
const T_HELD = 'The modem is off: queued deliveries wait.';

const plan = (p) => fs.writeFileSync(PLAN, J(p));
const argOf = (c, name) => c.argv[c.argv.indexOf(name) + 1];
const stubCalls = () => { try { return fs.readFileSync(STUB_LOG, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
function writeRun(ortooPid, station = { mode: 'narrow', txDelay: 0.25 }) {
  fs.writeFileSync(path.join(dataDir, 'run.json'), JSON.stringify({
    ortoo: { pid: ortooPid, started: new Date().toISOString(), exe: process.execPath },
    modem: { pid: process.pid, started: new Date().toISOString(), exe: 'vardefm.exe' },
    station,
  }, null, 2));
}
function writeStation(extra = {}) {
  fs.writeFileSync(path.join(dataDir, 'station.json'), JSON.stringify({ version: 1, audioIn: 'CABLE Output (VB-Audio Virtual Cable)', audioOut: 'CABLE Input (VB-Audio Virtual Cable)', ptt: 'rts:COM5', txDelay: 0.25, mode: 'narrow', cmdPort: MODEM, kissPort: KISS, extraArgs: [], ...extra }, null, 2));
}

let ortoo = null;
async function startOrtoo({ env: extra = {} } = {}) {
  await stopOrtoo();
  const env = { ...process.env, ORTOO_SETTINGS: settingsPath, PORT: String(HTTP), ORTOO_STOP_CMD: NOOP, ORTOO_SETUP_CMD: NOOP,
    ORTOO_MODEM_CMD: STUB, ORTOO_MODEM_PS1: MODEM_PS1, ORTOO_MODEM_STUB_PLAN: PLAN, ORTOO_MODEM_STUB_LOG: STUB_LOG,
    ORTOO_VARA_EXE_FILE: VARA_FILE, ORTOO_MODEM_LOG_MS: '300', ORTOO_DIGI_QUIET_MS: '3000', ORTOO_STILL_BOX_CMD: NOOP };
  for (const [k, v] of Object.entries(extra)) { if (v === null) delete env[k]; else env[k] = v; }
  const o = fs.openSync(path.join(dataDir, 'server.out'), 'a');
  ortoo = spawn(process.execPath, [path.join(REPO, 'server.js')], { env, stdio: ['ignore', o, o], windowsHide: true });
  fs.closeSync(o);
  writeRun(ortoo.pid);
  await waitFor(async () => { const s = (await (await fetch(`http://127.0.0.1:${HTTP}/api/state`)).json()).state; return s.vara === 'online' && s.modem && s.kiss === 'online'; }, 30000, 'Ortoo online on the fake modem and KISS');
  await navigate();
}
async function navigate() {
  await send('Page.navigate', { url: `http://127.0.0.1:${HTTP}/` });
  await waitFor(() => evalIn("typeof renderState === 'function' && serverUp === true && !!settings.callsign"), 20000, 'page');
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

function request(method, p, body) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const h = data ? { 'Content-Length': data.length, 'Content-Type': 'application/json' } : {};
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
const offOf = async () => (await stateOf()).modemOff;

// The page's parts.
const BOX = `(() => { const d = document.getElementById('dlg-stop'); if (!d) return null;
  const vis = (e) => e.getClientRects().length > 0;
  const m = document.getElementById('stop-message');
  const body = [...d.querySelectorAll('p:not(#stop-message)')].filter(vis).map((p) => p.textContent.trim()).join(' ').replace(/\\s+/g, ' ');
  return { open: d.open, title: (d.querySelector('h2') || {}).textContent, text: body,
    buttons: [...d.querySelectorAll('button')].filter(vis).map((b) => b.textContent.trim()),
    focused: document.activeElement ? document.activeElement.textContent.trim() : null,
    message: m && !m.hidden ? m.textContent.trim() : null }; })()`;
const BAR = `(() => { const b = document.getElementById('modem-off-bar'); if (!b || b.hidden || !b.getClientRects().length) return null;
  const n = document.getElementById('modem-off-note');
  return { text: document.getElementById('modem-off-text').textContent.trim(), note: n && !n.hidden ? n.textContent.trim() : '',
    bg: getComputedStyle(b).backgroundColor }; })()`;
const STATUS = "document.getElementById('status').textContent.trim()";
const BTN = (bid) => `(() => { const b = document.getElementById(${J(bid)}); return b ? { text: (b.getAttribute('aria-label') || b.textContent).trim(), disabled: b.disabled, title: b.title } : null; })()`;
const ROWS = `(() => [...document.querySelectorAll('#of-body .of-ping, #of-body .of-connect, #of-body .of-sendfile')].map((b) => ({ cls: b.className, disabled: b.disabled, title: b.title })))()`;
const HELD = "(() => { const e = document.getElementById('dl-held'); return e && !e.hidden && e.getClientRects().length ? e.textContent.trim() : null; })()";
const REPEAT_BOX = "(() => { const d = document.getElementById('dlg-repeating'); return { open: d.open, title: d.querySelector('h2').textContent, text: document.getElementById('rp-text').textContent, send: document.getElementById('rp-send').textContent.trim(), wait: document.getElementById('rp-wait').textContent.trim(), focused: document.activeElement ? document.activeElement.textContent.trim() : null }; })()";
const FILL_HEARD = `(() => { const iso = (m) => new Date(Date.now() - m * 60000).toISOString();
  heard = [{ callsign: 'W6ABC', firstHeard: iso(20), lastHeard: iso(2), count: 3, lastInfo: '', lastOn: 'CQ', path: [], snr: null, theyHearMe: null },
    { callsign: 'K6DEF', firstHeard: iso(30), lastHeard: iso(5), count: 1, lastInfo: '', lastOn: 'Broadcast', path: [], snr: null, theyHearMe: null }];
  if (!settings.showOnFreq) { settings.showOnFreq = true; }
  renderOnFreq(); return true; })()`;

async function closeDialogs() { await evalIn("(() => { document.querySelectorAll('dialog[open]').forEach((d) => d.close()); return true; })()"); }
// The box from Settings > Stop Ortoo... (top: from the top bar's button).
async function openBox(top = false) {
  await closeDialogs();
  if (top) await evalIn("document.getElementById('m-stop-ortoo').click(), true");
  else {
    await evalIn("(() => { const m = document.getElementById('settings-menu'); if (!m.hidden) document.getElementById('m-settings').click(); document.getElementById('m-settings').click(); return true; })()");
    await waitFor(async () => !(await evalIn(BTN('mi-stop'))).disabled, 5000, 'Stop Ortoo... enabled');
    await evalIn("document.getElementById('mi-stop').click(), true");
  }
  await waitFor(async () => { const b = await evalIn(BOX); return b && b.open; }, 5000, 'the Stop Ortoo box');
  return evalIn(BOX);
}
async function ensureOn() {
  if (await offOf()) {
    plan({});
    await request('POST', '/api/modem', { on: true, anyway: true });
    await waitFor(async () => !(await offOf()), 8000, 'the modem on');
  }
  await waitFor(async () => (await stateOf()).vara === 'online', 15000, 'online');
  await waitFor(() => evalIn("state.vara === 'online' && !state.modemOff"), 5000, 'the page online');
}
async function ensureOff() {
  if (!(await offOf())) {
    await ensureOn();
    plan({});
    await request('POST', '/api/modem', { on: false });
  }
  await waitFor(async () => { const m = await offOf(); return m && m.phase === 'off'; }, 8000, 'the modem off');
  await waitFor(() => evalIn("!!state.modemOff && state.modemOff.phase === 'off'"), 5000, 'the page off');
}

const utcStamp = (ms) => new Date(ms).toISOString().slice(11, 23) + 'Z';
function newModemLog() {
  fs.mkdirSync(path.dirname(MODEM_LOG), { recursive: true });
  fs.writeFileSync(MODEM_LOG, [`--- Ortoo modem log, 2026-12-27 08:00:00 -08:00 (times below in UTC): vardefm.exe modem --digi ${CALL}`,
    `${utcStamp(Date.now() - 60000)} VardeFM narrow mode`, `${utcStamp(Date.now() - 60000)}   digi     : repeating for ${CALL}`, ''].join('\r\n'));
}
async function burst(f) {
  f.pttOn();
  fs.appendFileSync(MODEM_LOG, `${utcStamp(Date.now())}  1554.17s rpt ConnectReq BPSK 1/2  cw  1     0 B (resent    0) retry 0 air 1.99 s\r\n`);
  await sleep(250);
  f.pttOff();
}
async function shot(name, w, h) {
  await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false });
  await sleep(600);
  const r = await send('Page.captureScreenshot', { format: 'png' });
  fs.mkdirSync(SHOTS, { recursive: true });
  const f = path.join(SHOTS, `${name}-${w}x${h}.png`);
  fs.writeFileSync(f, Buffer.from(r.data, 'base64'));
  return f;
}

let edge; let fv; let kiss;
const kissSocks = new Set();
(async () => {
  out(`workdir ${workdir}`);
  try {
    fs.mkdirSync(path.join(dataDir, 'files'), { recursive: true });
    fs.mkdirSync(fakeBin, { recursive: true });
    fs.writeFileSync(MODEM_PS1, '# stands in for bin\\ortoo-modem.ps1: never run (ORTOO_MODEM_CMD is a stub)\r\n');
    fs.writeFileSync(NOOP, "'use strict';\n// runs nothing (Stop, Station Setup and the still running box for modem-ui-test)\n");
    fs.writeFileSync(VARA_FILE, 'no-such-varafm.exe');
    // The still running box: records its arguments, stays until Ortoo ends it (or 60 s).
    fs.writeFileSync(STILL_STUB, `'use strict';
require('fs').appendFileSync(${J(STILL_LOG)}, JSON.stringify({ argv: process.argv.slice(2), pid: process.pid, at: Date.now() }) + '\\n');
setTimeout(() => process.exit(0), 60000);
`);
    plan({});
    fs.writeFileSync(settingsPath, JSON.stringify({
      callsign: CALL, varaHost: '127.0.0.1', varaCmdPort: MODEM, varaDataPort: MODEM + 1,
      httpPort: HTTP, listen: true, modem: 'auto', saveLog: false, downloadDir: path.join(dataDir, 'files'),
      kissHost: '127.0.0.1', kissPort: KISS, checkUpdates: false, stillRunningBox: false,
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
      if (m.id && pend.has(m.id)) { pend.get(m.id)(m.result || { exceptionDetails: m.error }); pend.delete(m.id); }
    };
    await send('Page.enable');
    await send('Runtime.enable');
    await send('Emulation.setDeviceMetricsOverride', { width: 1100, height: 760, deviceScaleFactor: 1, mobile: false });
    await startOrtoo();

    await scenario('box', 'one box from Settings > Stop Ortoo... and the top bar: "What do you want to stop?", Stop Ortoo / Modem off only / Cancel (focused); Cancel and Esc send nothing', async () => {
      for (const top of [false, true]) {
        const where = top ? 'the top bar\'s Stop Ortoo' : 'Settings > Stop Ortoo...';
        const b = await openBox(top);
        check(b.title === 'Stop Ortoo' && b.text === `${T_ASK} ${T_STOP_HINT} ${T_OFF_HINT}`, `${where}: "${b.title}" / "${b.text}"`);
        check(J(b.buttons) === J(['Stop Ortoo', 'Modem off only', 'Cancel']) && b.focused === 'Cancel', `${where}: buttons ${J(b.buttons)}, Cancel focused (${b.focused})`);
        await esc();
        check(await becomes(async () => !(await evalIn(BOX)).open, 2000), `${where}: Esc closes it`);
      }
      await openBox();
      await evalIn("document.getElementById('stop-no').click(), true");
      check(await becomes(async () => !(await evalIn(BOX)).open, 2000) && stubCalls().length === 0 && !(await offOf()), 'Cancel: closed, nothing run, the modem on');
    });

    await scenario('off', 'Modem off only: the script once with -Off; "Turning the modem off..."; then the amber bar, "Modem off", Turn modem on, greyed buttons "Modem off", Forms / Winlink / Deliveries usable, the Deliveries note; the box without Modem off only; the same after a reload', async () => {
      await ensureOn();
      await evalIn(FILL_HEARD);
      const before = stubCalls().length;
      plan({ off: { delayMs: 2500 } });
      await openBox();
      await evalIn("document.getElementById('stop-modem-off').click(), true");
      check(await becomes(async () => !(await evalIn(BOX)).open, 3000), 'the box closes');
      const during = await waitFor(async () => { const b = await evalIn(BAR); return b && b.text === T_STOPPING ? b : null; }, 3000, 'the stopping bar').catch(() => null);
      check(!!during, `while it turns off: the bar "${T_STOPPING}" (${J(await evalIn(BAR))})`);
      const st0 = await evalIn(STATUS);
      const c0 = await evalIn(BTN('m-connect'));
      check(st0 === T_STOPPING && c0.disabled && c0.title === T_STOPPING_TIP, `meanwhile: status "${st0}", Connect greyed "${c0.title}"`);
      // Stop Ortoo is refused while the script runs (server.js modemPowerBusyText): greyed with that reason.
      check(await becomes(async () => { const b = await evalIn(BTN('m-stop-ortoo')); return b.disabled && b.title === 'The modem is turning off: wait a moment.'; }, 1500),
        `meanwhile: Stop Ortoo greyed "The modem is turning off: wait a moment." (${J(await evalIn(BTN('m-stop-ortoo')))})`);
      await waitFor(async () => { const b = await evalIn(BAR); return b && b.text === T_BAR; }, 6000, 'the off bar').catch(() => {});
      const calls = stubCalls().slice(before);
      check(calls.length === 1 && calls[0].argv.includes('-Off') && calls[0].argv[calls[0].argv.indexOf('-Id') + 1], `the script once: -Off -Id <id> (${J(calls.map((c) => c.argv))})`);
      const check1 = async (when) => {
        const bar = await evalIn(BAR);
        check(bar && bar.text === T_BAR && bar.note === '', `${when}: the bar "${bar && bar.text}" (${J(bar)})`);
        check(bar && /^rgb\((\d+), (\d+), (\d+)\)$/.test(bar.bg) && (() => { const [r, g, b2] = bar.bg.match(/\d+/g).map(Number); return r > 150 && g > 90 && b2 < 90 && r > b2 + 80; })(), `${when}: amber (${bar && bar.bg})`);
        check((await evalIn(STATUS)) === T_WHY, `${when}: status "${await evalIn(STATUS)}"`);
        const c = await evalIn(BTN('m-connect'));
        check(c.text === 'Turn modem on' && !c.disabled && c.title === T_ON_TIP, `${when}: ${J(c)}`);
        check(!(await evalIn("document.getElementById('m-connect').classList.contains('link-busy')")), `${when}: Turn modem on not orange (no link-busy)`);
        check(await becomes(async () => !(await evalIn(BTN('m-stop-ortoo'))).disabled, 3000), `${when}: Stop Ortoo usable again (${J(await evalIn(BTN('m-stop-ortoo')))})`);
        for (const b of ['m-cq', 'm-broadcast', 'm-sendfile', 'mi-levels']) {
          const x = await evalIn(BTN(b));
          check(x && x.disabled && x.title === T_WHY, `${when}: ${b} greyed "${x && x.title}"`);
        }
        await evalIn(FILL_HEARD);
        const rows = await evalIn(ROWS);
        check(rows.length >= 4 && rows.every((r) => r.disabled && r.title === T_WHY), `${when}: On frequency's row buttons greyed "Modem off" (${J(rows)})`);
        for (const b of ['m-forms', 'm-pat', 'm-deliveries']) {
          const x = await evalIn(BTN(b));
          check(x && !x.disabled, `${when}: ${b} usable (${J(x)})`);
        }
        check((await evalIn(HELD)) === T_HELD, `${when}: Deliveries "${await evalIn(HELD)}"`);
        const box = await openBox();
        check(J(box.buttons) === J(['Stop Ortoo', 'Cancel']) && box.text === `${T_ASK} ${T_STOP_HINT_OFF}`, `${when}: the box without Modem off only (${J(box)})`);
        await closeDialogs();
      };
      await check1('off');
      await navigate();
      await check1('after a reload');
    });

    await scenario('on', 'Turn modem on: the script once with -On; "Turning the modem on..." and Connect greyed meanwhile; then no bar, Connect, no Deliveries note', async () => {
      await ensureOff();
      const before = stubCalls().length;
      plan({ on: { delayMs: 1500 } });
      await evalIn("document.getElementById('m-connect').click(), true");
      const during = await waitFor(async () => { const b = await evalIn(BAR); return b && b.text === T_STARTING ? b : null; }, 3000, 'the starting bar').catch(() => null);
      const c0 = await evalIn(BTN('m-connect'));
      check(!!during && (await evalIn(STATUS)) === T_STARTING && c0.disabled && c0.title === T_STARTING_TIP, `meanwhile: the bar "${T_STARTING}", status, Connect greyed "${c0.title}"`);
      check(await becomes(async () => (await evalIn(BAR)) === null && (await evalIn(BTN('m-connect'))).text === 'Connect' && !(await evalIn(BTN('m-connect'))).disabled, 8000), `then: no bar, Connect enabled (${J(await evalIn(BTN('m-connect')))})`);
      const calls = stubCalls().slice(before);
      check(calls.length === 1 && calls[0].argv.includes('-On'), `the script once: -On (${J(calls.map((c) => c.argv))})`);
      check((await evalIn(HELD)) === null && (await evalIn(STATUS)) !== T_WHY, `no Deliveries note, status "${await evalIn(STATUS)}"`);
    });

    await scenario('off-warn', 'a modem ended by force: the bar\'s note is the WARNING line as it is', async () => {
      const warn = 'WARNING: the modem did not stop by itself and was ended by force. Check the radio is NOT transmitting. CM108 / AIOC interface: unplug its USB plug to release PTT.';
      try {
        await ensureOn();
        plan({ off: { code: 1, summary: 'The modem had to be ended by force. Check the radio is NOT transmitting. CM108 / AIOC interface: unplug its USB plug to release PTT.', details: ['modem pid 1 (run.json): Ctrl+C sent; killed', warn] } });
        await request('POST', '/api/modem', { on: false });
        const bar = await waitFor(async () => { const b = await evalIn(BAR); return b && b.note ? b : null; }, 6000, 'the note').catch(() => null);
        check(bar && bar.text === T_BAR && bar.note === warn, `the bar with the WARNING line as it is (${J(bar)})`);
      } finally {
        plan({});
        await ensureOn();
      }
    });

    await scenario('on-refused', 'Turn modem on refused by the server (starting already): the reason in a toast', async () => {
      try {
        await ensureOff();
        plan({ on: { delayMs: 3000 } });
        await request('POST', '/api/modem', { on: true });
        await waitFor(() => evalIn("!!state.modemOff && state.modemOff.phase === 'starting'"), 3000, 'starting');
        await evalIn('(turnModemOn(), true)');
        const t = await waitFor(() => evalIn("(() => { const e = document.getElementById('toast'); return e && !e.hidden ? e.textContent : null; })()"), 3000, 'the toast').catch(() => null);
        check(t === 'The modem is starting already.', `the toast: "${t}"`);
      } finally {
        plan({});
        await ensureOn();
      }
    });

    await scenario('on-fails', 'Turn modem on refused by the script: the bar stays, "Not turned on: <reason>"', async () => {
      await ensureOff();
      const why = 'port 8300, which the modem needs, is in use by VARAFM.exe (C:\\VARA FM\\VARAFM.exe). Close that program, then turn the modem on again.';
      plan({ on: { code: 1, summary: why } });
      await evalIn("document.getElementById('m-connect').click(), true");
      const bar = await waitFor(async () => { const b = await evalIn(BAR); return b && b.note ? b : null; }, 6000, 'the note').catch(() => null);
      check(bar && bar.text === T_BAR && bar.note === `Not turned on: ${why}`, `the bar with "Not turned on: ..." (${J(bar)})`);
      check((await evalIn(BTN('m-connect'))).text === 'Turn modem on', 'Connect is still Turn modem on');
    });

    await scenario('vara', 'VARA FM running: Turn modem on asks, Cancel focused; Cancel and Esc run nothing; Turn on anyway runs the script', async () => {
      await ensureOff();
      fs.writeFileSync(VARA_FILE, 'node.exe');
      try {
        plan({});
        const before = stubCalls().length;
        for (const how of ['Cancel', 'Esc']) {
          await evalIn("document.getElementById('m-connect').click(), true");
          await waitFor(async () => (await evalIn(REPEAT_BOX)).open, 5000, 'the question');
          const q = await evalIn(REPEAT_BOX);
          check(q.title === 'VARA FM is running' && q.text === 'VARA FM is running (node.exe). Turn the modem on anyway? Both could then transmit at once: close VARA FM first if you can.'
            && q.send === 'Turn on anyway' && q.wait === 'Cancel' && q.focused === 'Cancel', `the question (${J(q)})`);
          if (how === 'Esc') await esc(); else await evalIn("document.getElementById('rp-wait').click(), true");
          await sleep(500);
          check(!(await evalIn(REPEAT_BOX)).open && stubCalls().length === before && (await offOf()).phase === 'off', `${how}: closed, nothing run, still off`);
        }
        await evalIn("document.getElementById('m-connect').click(), true");
        await waitFor(async () => (await evalIn(REPEAT_BOX)).open, 5000, 'the question');
        await evalIn("document.getElementById('rp-send').click(), true");
        check(await becomes(async () => !(await offOf()), 6000), 'Turn on anyway: the modem on');
        check(stubCalls().length === before + 1 && stubCalls()[before].argv.includes('-On'), 'the script once with -On');
        // The box's labels are Wait / Send anyway again for the next repeating question.
        check(await evalIn("(() => { repeatingBox('x'); const r = [document.getElementById('rp-wait').textContent, document.getElementById('rp-send').textContent]; document.getElementById('dlg-repeating').close(); return r.join('/'); })()") === 'Wait/Send anyway', 'the repeating box has its own labels again');
      } finally { fs.writeFileSync(VARA_FILE, 'no-such-varafm.exe'); }
    });

    await scenario('vara-twice', 'Turn modem on clicked twice at once, VARA FM running: one question; Cancel asks no more; Turn on anyway runs the script once', async () => {
      await ensureOff();
      fs.writeFileSync(VARA_FILE, 'node.exe');
      try {
        plan({});
        const before = stubCalls().length;
        const asked = "(() => { window.__asked = 0; const d = document.getElementById('dlg-repeating'); if (!d.__show) d.__show = d.showModal.bind(d); d.showModal = () => { window.__asked++; d.__show(); }; return true; })()";
        await evalIn(asked);
        await evalIn("(() => { const b = document.getElementById('m-connect'); b.click(); b.click(); return true; })()");
        await waitFor(async () => (await evalIn(REPEAT_BOX)).open, 5000, 'the question');
        await sleep(800);
        await evalIn("document.getElementById('rp-wait').click(), true");
        await sleep(1200);
        check(!(await evalIn(REPEAT_BOX)).open && (await evalIn('window.__asked')) === 1 && stubCalls().length === before && (await offOf()).phase === 'off',
          `Cancel: asked once (${await evalIn('window.__asked')}), closed, nothing run, still off`);
        await evalIn(asked);
        await evalIn("(() => { const b = document.getElementById('m-connect'); b.click(); b.click(); return true; })()");
        await waitFor(async () => (await evalIn(REPEAT_BOX)).open, 5000, 'the question');
        await sleep(800);
        await evalIn("document.getElementById('rp-send').click(), true");
        check(await becomes(async () => !(await offOf()), 6000), 'Turn on anyway: the modem on');
        await sleep(1000);
        check((await evalIn('window.__asked')) === 1 && stubCalls().length === before + 1, `asked once (${await evalIn('window.__asked')}), the script once (${stubCalls().length - before})`);
      } finally {
        fs.writeFileSync(VARA_FILE, 'no-such-varafm.exe');
        await navigate(); // the page without the counting hook
        await ensureOn();
      }
    });

    await scenario('off-texts', 'while off: About "Modem off", the Audio Level Check "Modem off"; the Stop Ortoo box follows the modem turning on and off', async () => {
      try {
        await ensureOff();
        await closeDialogs();
        await evalIn('(openAbout(), true)');
        const row = await waitFor(() => evalIn("(() => { const r = [...document.querySelectorAll('#about-rows tr')].find((t) => t.querySelector('th') && t.querySelector('th').textContent === 'Modem'); return r ? r.querySelector('td').textContent : null; })()"), 5000, 'About').catch(() => null);
        check(row === 'Modem off' || /^Modem off \(installed: .+\)$/.test(row || ''), `About, Modem: "${row}"`);
        await closeDialogs();
        await evalIn('(openLevels(), true)');
        await sleep(400);
        const lv = await evalIn("({ status: document.getElementById('lv-status').textContent, why: document.getElementById('lv-why').textContent, note: document.getElementById('lt-note') ? document.getElementById('lt-note').textContent : null })");
        check(lv.status === 'Modem off' && lv.why === 'The level is shown again once the modem is on (Turn modem on).', `Audio Level Check: "${lv.status}" / "${lv.why}"`);
        check(await evalIn('ltRefusal()') === 'The modem is off. Turn it on first (Turn modem on).', `the level test's reason: "${await evalIn('ltRefusal()')}"`);
        await closeDialogs();
        // The box open while the modem turns on: its text follows.
        const box = await openBox(true);
        check(box.text === `${T_ASK} ${T_STOP_HINT_OFF}` && J(box.buttons) === J(['Stop Ortoo', 'Cancel']), `off: ${J(box)}`);
        plan({ on: { delayMs: 3000 } });
        await request('POST', '/api/modem', { on: true });
        const want = `${T_ASK} Ortoo and its modem stop (the modem is starting). The modem releases PTT itself. To use Ortoo again: Start Ortoo (Start menu or desktop).`;
        const b2 = await waitFor(async () => { const b = await evalIn(BOX); return b.text === want ? b : null; }, 3000, 'the starting text').catch(async () => evalIn(BOX));
        check(b2.open && b2.text === want && J(b2.buttons) === J(['Stop Ortoo', 'Cancel']), `starting: ${J(b2)}`);
        const b3 = await waitFor(async () => { const b = await evalIn(BOX); return b.text === `${T_ASK} ${T_STOP_HINT} ${T_OFF_HINT}` ? b : null; }, 8000, 'the on text').catch(async () => evalIn(BOX));
        check(b3.open && b3.text === `${T_ASK} ${T_STOP_HINT} ${T_OFF_HINT}` && J(b3.buttons) === J(['Stop Ortoo', 'Modem off only', 'Cancel']), `on: ${J(b3)}`);
        // ... and while it turns off (Modem off asked from elsewhere): Ortoo stops alone.
        plan({ off: { delayMs: 3000 } });
        await request('POST', '/api/modem', { on: false });
        const wantOff = `${T_ASK} Ortoo stops (the modem is turning off). To use Ortoo again: Start Ortoo (Start menu or desktop).`;
        const b4 = await waitFor(async () => { const b = await evalIn(BOX); return b.text === wantOff ? b : null; }, 3000, 'the stopping text').catch(async () => evalIn(BOX));
        check(b4.open && b4.text === wantOff && J(b4.buttons) === J(['Stop Ortoo', 'Cancel']), `turning off: ${J(b4)}`);
        await ensureOff();
      } finally {
        await closeDialogs();
        plan({});
        await ensureOn();
      }
    });

    await scenario('refuse', 'Modem off only while linked: Stop Ortoo greyed with the reason; a box opened before the link shows the server\'s reason, nothing run', async () => {
      await ensureOn();
      const before = stubCalls().length;
      await openBox(); // opened just before the link comes up
      fv.connected(CALL, 'K1PER');
      await waitFor(async () => (await stateOf()).session === 'connected', 5000, 'linked');
      try {
        const want = ((await request('POST', '/api/modem', { on: false })).json || {}).error;
        const top = await waitFor(async () => { const x = await evalIn(BTN('m-stop-ortoo')); return x.disabled ? x : null; }, 5000, 'Stop Ortoo greyed').catch(() => evalIn(BTN('m-stop-ortoo')));
        check(top.disabled && top.title && top.title.length > 0, `linked: the top bar's Stop Ortoo greyed, "${top.title}"`);
        await evalIn("document.getElementById('stop-modem-off').click(), true");
        const b = await waitFor(async () => { const x = await evalIn(BOX); return x.message ? x : null; }, 5000, 'the reason').catch(() => evalIn(BOX));
        check(want && b.open && b.message === want, `the box stays with the reason "${b.message}" (server: "${want}")`);
        check(stubCalls().length === before && !(await offOf()), 'nothing run, still on');
        await closeDialogs();
      } finally {
        fv.down();
        await waitFor(async () => (await stateOf()).session === 'idle', 10000, 'idle').catch(() => {});
      }
    });

    await scenario('repeating', 'the station repeating for others: Modem off only asks Wait (focused) / Turn off anyway; Wait runs nothing; Turn off anyway turns it off', async () => {
      await ensureOn();
      // As stop-ui-test's repeating: the station a digipeater (station.json, run.json), its modem log.
      writeStation({ digi: true });
      newModemLog();
      await startOrtoo();
      writeRun(ortoo.pid, { mode: 'narrow', txDelay: 0.25, digi: true, digiCall: CALL });
      let repeating = true;
      const pump = (async () => { while (repeating) { await burst(fv); await sleep(550); } })();
      try {
        await waitFor(async () => (await stateOf()).digiActive, 10000, 'repeating');
        const before = stubCalls().length;
        await openBox();
        await evalIn("document.getElementById('stop-modem-off').click(), true");
        await waitFor(async () => (await evalIn(REPEAT_BOX)).open, 5000, 'the repeating box');
        const q = await evalIn(REPEAT_BOX);
        check(/^Your station is repeating for other stations right now \(last repeat \d+ s ago\)\. Turning the modem off now would interrupt them\.$/.test(q.text)
          && q.send === 'Turn off anyway' && q.wait === 'Wait' && q.focused === 'Wait', `the question (${J(q)})`);
        await evalIn("document.getElementById('rp-wait').click(), true");
        await sleep(500);
        check(stubCalls().length === before && !(await offOf()), 'Wait: nothing run, still on');
        await openBox();
        await evalIn("document.getElementById('stop-modem-off').click(), true");
        await waitFor(async () => (await evalIn(REPEAT_BOX)).open, 5000, 'the repeating box');
        plan({});
        await evalIn("document.getElementById('rp-send').click(), true");
        check(await becomes(async () => { const m = await offOf(); return m && m.phase === 'off'; }, 6000), 'Turn off anyway: off');
        check(stubCalls().length === before + 1 && stubCalls()[before].argv.includes('-Off'), 'the script once with -Off');
      } finally {
        repeating = false;
        await pump;
        try { fs.rmSync(MODEM_LOG); } catch { /* none */ }
        await ensureOn(); // else the restart keeps it off (the mark)
        writeStation();
        await startOrtoo();
      }
    });

    await scenario('still', 'the still running box: -ModemOff only while the modem is off (its text: "The modem is off: your station is not on the air.")', async () => {
      const pageUrl = `http://127.0.0.1:${HTTP}/?window=app`;
      const pages = async () => (await request('GET', '/api/pages')).json.pages;
      // The last page closes: one box (a new stub call); the page back ends it.
      const boxAfterClose = async (what) => {
        const n = stillCalls().length;
        await send('Page.navigate', { url: 'about:blank' });
        await waitFor(async () => (await pages()) === 0, 5000, 'no page');
        const c = await waitFor(() => stillCalls()[n], 8000, what).catch(() => null);
        await send('Page.navigate', { url: pageUrl });
        await waitFor(() => evalIn("typeof renderState === 'function' && serverUp === true && !!settings.callsign"), 20000, 'the page back');
        return c;
      };
      try {
        await ensureOn();
        await startOrtoo({ env: { ORTOO_STILL_BOX_CMD: STILL_STUB, ORTOO_STILL_BOX_MS: '1500' } });
        await request('POST', '/api/settings', { stillRunningBox: true });
        await send('Page.navigate', { url: pageUrl });
        await waitFor(() => evalIn("typeof renderState === 'function' && serverUp === true && ownWindow === true"), 20000, "Ortoo's own window");
        await sleep(500);
        let c = await boxAfterClose('the box (modem on)');
        check(c && argOf(c, '-Mode') === 'ask' && !c.argv.includes('-ModemOff'), `the modem on: -Mode ask, no -ModemOff (${J(c && c.argv)})`);
        await ensureOff();
        c = await boxAfterClose('the box (modem off)');
        check(c && argOf(c, '-Mode') === 'ask' && c.argv.includes('-ModemOff') && c.argv[0] === '-File' && /ortoo-still-running\.ps1$/i.test(c.argv[1]), `the modem off: -Mode ask -ModemOff (${J(c && c.argv)})`);
        await ensureOn();
        c = await boxAfterClose('the box (modem on again)');
        check(c && !c.argv.includes('-ModemOff'), `on again: no -ModemOff (${J(c && c.argv)})`);
      } finally {
        await request('POST', '/api/settings', { stillRunningBox: false }).catch(() => {});
        await ensureOn();
        await startOrtoo();
      }
    });

    await scenario('shots', `screenshots of the box and of Ortoo with the modem off, 1440x900 and 900x600, to ${SHOTS}`, async () => {
      await ensureOn();
      const files = [];
      for (const [w, h] of [[1440, 900], [900, 600]]) {
        await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false });
        await openBox();
        files.push(await shot('stop-box', w, h));
        await closeDialogs();
      }
      await ensureOff();
      await evalIn(FILL_HEARD);
      for (const [w, h] of [[1440, 900], [900, 600]]) files.push(await shot('modem-off', w, h));
      // The bar fits: one line or two, never over the toolbar.
      const fit = await evalIn("(() => { const b = document.getElementById('modem-off-bar').getBoundingClientRect(); const t = document.getElementById('m-connect').getBoundingClientRect(); return { barBottom: b.bottom, barH: b.height, toolTop: t.top }; })()");
      check(fit.barH > 0 && fit.barH < 80 && fit.barBottom <= fit.toolTop + 1, `900x600: the bar above the toolbar, ${fit.barH} px high (${J(fit)})`);
      check(files.every((f) => fs.existsSync(f) && fs.statSync(f).size > 5000), `screenshots: ${files.join(', ')}`);
      await send('Emulation.setDeviceMetricsOverride', { width: 1100, height: 760, deviceScaleFactor: 1, mobile: false });
      await ensureOn();
    });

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
