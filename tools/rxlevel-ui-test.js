// rxlevel-ui-test.js - the recording level in Ortoo's page (headless Edge): the question (Recording
// level), the Stop Ortoo box's checkbox, Chat Setup's group and the Audio Level Check's note
// (C:\temp\rxlevel-proposal.txt, 0.1.9).
// NO REAL SOUND DEVICE: bin\ortoo-rxlevel.ps1 runs with a JSON file standing for the devices
// (ORTOO_RXLEVEL_FILE); the device's name cannot exist on a PC. The modem script and Stop are stubs.
//
//   node tools/rxlevel-ui-test.js [workdir] [--only name,name]
//
// One Ortoo on a fake VardeFM (7960/7961, KISS 7968, HTTP 3478, CDP 9345). The scenarios run in order.
//
//   on-question  Turn modem on at 1 (Ortoo 65, VARA FM 1 learned): the box "Recording level", "The
//                recording level is 1. Set it back to 65 for Ortoo?", the device and why 65, "Do this
//                every time without asking" (not ticked), [Keep 1] [Set to 65], Set focused; Set: 65,
//                the line in the messages, the box closed
//   off-question Modem off at 65: "Ortoo noted the recording level of ...: 65. Set it to 1 for VARA FM
//                (its level last time)?", no hint; the checkbox ticked greys Keep (its tooltip says
//                why), unticked again; Esc is Keep: nothing set, the question gone
//   always       Turn modem on at 1: ticked, Set: 65, autoOn saved
//   elsewhere    a question answered elsewhere (another tab): the box closes here
//   chat-setup   Chat Setup's "Recording level": "<device>: Ortoo 65, VARA FM 1.", Forget, the
//                switches as saved; autoOff ticked and Save: saved; Forget: "nothing learned yet",
//                Forget greyed
//   level-check  the Audio Level Check: a level changed while it was open is noted (the toast
//                "Recording level 58 noted for Ortoo.")
//   stop-box     Stop Ortoo's box: "Also set the recording level to 1 for VARA FM" under Stop Ortoo,
//                ticked as autoOff; nothing known: not shown; ticked + Stop Ortoo: 1 set before Stop
//                starts
//   shots        the question (1440x900, 900x600), the Stop box and Chat Setup's group, to
//                C:\temp\rxlevel\ (or ORTOO_SHOTS_DIR)

'use strict';

const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');
const { launchEdge } = require('./edge');
const { fakeVarde } = require('./fake-modems');

const REPO = path.join(__dirname, '..');
const CDP = 9345;
const HTTP = 3478;
const MODEM = 7960;
const KISS = 7968;
const CALL = 'N3LO';
const DEV = 'Microphone (Ortoo Test Device)';
const DEV_ID = '{0.0.1.00000000}.{ortoo-test-aaaa}';
const args = process.argv.slice(2);
const onlyAt = args.indexOf('--only');
const only = onlyAt >= 0 ? String(args[onlyAt + 1] || '').split(',').filter(Boolean) : null;
const positional = args.filter((a, i) => !(onlyAt >= 0 && (i === onlyAt || i === onlyAt + 1)));
const workdir = path.resolve(positional[0] || fs.mkdtempSync(path.join(os.tmpdir(), 'ortoo-rxlevel-ui-test-')));
fs.mkdirSync(workdir, { recursive: true });
const SHOTS = process.env.ORTOO_SHOTS_DIR || 'C:\\temp\\rxlevel';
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
const STOP_PS1 = path.join(fakeBin, 'ortoo-stop.ps1');
const STUB = path.join(REPO, 'tools', 'modem-stub.js');
const PLAN = path.join(workdir, 'modem-plan.json');
const VARA_FILE = path.join(workdir, 'vara-exe.txt');
const DEV_FILE = path.join(workdir, 'devices.json');
const STOP_STUB = path.join(workdir, 'stop-stub.js');
const STOP_LOG = path.join(workdir, 'stop-calls.jsonl');

const plan = (p) => fs.writeFileSync(PLAN, J(p));
const readDev = () => JSON.parse(fs.readFileSync(DEV_FILE, 'utf8').replace(/^\uFEFF/, ''));
function writeDev(level, muted = false) {
  let calls = 0;
  try { calls = readDev().calls || 0; } catch { /* first */ }
  fs.writeFileSync(DEV_FILE, J({ capture: [{ name: DEV, id: DEV_ID, level, muted }], render: [{ name: DEV, id: '{0.0.0.00000000}.{ortoo-test-cccc}', level: 99, muted: false }], calls }));
}
const level = () => readDev().capture[0].level;
const calls = () => readDev().calls || 0;
async function quiet(ms = 1200) { let c = calls(); for (;;) { await sleep(ms); const n = calls(); if (n === c) return; c = n; } }
const readSettings = () => JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
const rxSet = () => readSettings().rxLevel || {};
function writeRun(ortooPid) {
  fs.writeFileSync(path.join(dataDir, 'run.json'), JSON.stringify({
    ortoo: { pid: ortooPid, started: new Date().toISOString(), exe: process.execPath },
  }, null, 2));
}

let ortoo = null;
async function startOrtoo() {
  await stopOrtoo();
  const env = { ...process.env, ORTOO_SETTINGS: settingsPath, PORT: String(HTTP), ORTOO_STOP_CMD: STOP_STUB, ORTOO_STOP_PS1: STOP_PS1, ORTOO_SETUP_CMD: NOOP,
    ORTOO_MODEM_CMD: STUB, ORTOO_MODEM_PS1: MODEM_PS1, ORTOO_MODEM_STUB_PLAN: PLAN, ORTOO_VARA_EXE_FILE: VARA_FILE, ORTOO_STILL_BOX_CMD: NOOP,
    ORTOO_RXLEVEL_PS1: path.join(REPO, 'bin', 'ortoo-rxlevel.ps1'), ORTOO_RXLEVEL_FILE: DEV_FILE, ORTOO_RXLEVEL_VARA_POLL_MS: '500' };
  const o = fs.openSync(path.join(dataDir, 'server.out'), 'a');
  ortoo = spawn(process.execPath, [path.join(REPO, 'server.js')], { env, stdio: ['ignore', o, o], windowsHide: true });
  fs.closeSync(o);
  writeRun(ortoo.pid);
  await waitFor(async () => { const s = (await (await fetch(`http://127.0.0.1:${HTTP}/api/state`)).json()).state; return s.vara === 'online' && s.modem; }, 30000, 'Ortoo online on the fake modem');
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
async function modemOff() {
  plan({});
  const c = calls();
  await request('POST', '/api/modem', { on: false });
  await waitFor(async () => { const m = (await stateOf()).modemOff; return m && m.phase === 'off'; }, 8000, 'the modem off');
  await waitFor(() => calls() > c, 8000, 'the level read');
  await quiet();
}
// While the modem is off: VARA FM (node.exe stands for it) seen running, then gone again.
async function seeVara() {
  fs.writeFileSync(VARA_FILE, 'node.exe');
  await waitFor(() => rxSet().armed && rxSet().armed.vara === true, 6000, 'VARA FM seen');
  fs.writeFileSync(VARA_FILE, 'no-such-varafm.exe');
}
async function modemOn() {
  plan({});
  const c = calls();
  await request('POST', '/api/modem', { on: true, anyway: true });
  await waitFor(async () => !(await stateOf()).modemOff, 8000, 'the modem on');
  await waitFor(() => calls() > c, 8000, 'the level read');
  await quiet();
  await waitFor(() => evalIn("state.vara === 'online' && !state.modemOff"), 15000, 'the page online');
}

const RX = `(() => { const d = document.getElementById('dlg-rxlevel'); const vis = (e) => e && !e.hidden && e.getClientRects().length > 0;
  return { open: d.open, title: d.querySelector('h2').textContent.trim(), text: document.getElementById('rx-text').textContent.trim(),
    hint: vis(document.getElementById('rx-hint')) ? document.getElementById('rx-hint').textContent.trim() : null,
    always: d.querySelector('label.check').textContent.trim(), alwaysOn: document.getElementById('rx-always').checked,
    buttons: [...d.querySelectorAll('.buttons button')].filter(vis).map((b) => ({ text: b.textContent.trim(), disabled: b.disabled, title: b.title })),
    focused: document.activeElement ? document.activeElement.textContent.trim() : null }; })()`;
const MESSAGES = "[...document.querySelectorAll('.line.sys')].map((m) => m.textContent.replace(/\\s+/g, ' ').trim())";
async function closeDialogs() { await evalIn("(() => { document.querySelectorAll('dialog[open]').forEach((d) => d.close()); return true; })()"); }
async function shot(name, w, h) {
  await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false });
  await sleep(600);
  const r = await send('Page.captureScreenshot', { format: 'png' });
  fs.mkdirSync(SHOTS, { recursive: true });
  const f = path.join(SHOTS, `${name}-${w}x${h}.png`);
  fs.writeFileSync(f, Buffer.from(r.data, 'base64'));
  return f;
}
async function openStopBox() {
  await closeDialogs();
  await evalIn("document.getElementById('m-stop-ortoo').click(), true");
  await waitFor(() => evalIn("document.getElementById('dlg-stop').open"), 5000, 'the Stop box');
  await sleep(1500); // GET /api/rxlevel
  return evalIn(`(() => { const r = document.getElementById('stop-rx-row'); return { shown: !r.hidden && r.getClientRects().length > 0, text: r.textContent.replace(/\\s+/g, ' ').trim(), checked: document.getElementById('stop-rx').checked,
    inStopChoice: !!r.previousElementSibling && !!r.previousElementSibling.querySelector('#stop-yes') }; })()`);
}
const CHAT = `(() => { const f = document.getElementById('form-settings').elements; const g = document.getElementById('rx-settings');
  return { legend: g.querySelector('legend').textContent.trim(), labels: [...g.querySelectorAll('label.check')].map((l) => l.textContent.replace(/\\s+/g, ' ').trim()),
    learned: document.getElementById('rx-learned').textContent.trim(), forget: document.getElementById('rx-forget').disabled ? 'disabled' : 'enabled',
    enabled: f.rxEnabled.checked, autoOff: f.rxAutoOff.checked, autoOn: f.rxAutoOn.checked, disabled: f.rxEnabled.disabled }; })()`;

let edge; let fv; let kiss;
(async () => {
  out(`workdir ${workdir}`);
  try {
    fs.mkdirSync(path.join(dataDir, 'files'), { recursive: true });
    fs.mkdirSync(fakeBin, { recursive: true });
    fs.writeFileSync(MODEM_PS1, '# stands in for bin\\ortoo-modem.ps1: never run (ORTOO_MODEM_CMD is a stub)\r\n');
    fs.writeFileSync(STOP_PS1, '# stands in for bin\\ortoo-stop.ps1: never run (ORTOO_STOP_CMD is a stub)\r\n');
    fs.writeFileSync(NOOP, "'use strict';\n");
    fs.writeFileSync(STOP_STUB, `'use strict';\nconst fs = require('fs');\nconst d = JSON.parse(fs.readFileSync(${J(DEV_FILE)}, 'utf8'));\nfs.appendFileSync(${J(STOP_LOG)}, JSON.stringify({ at: Date.now(), level: d.capture[0].level }) + '\\n');\n`);
    fs.writeFileSync(VARA_FILE, 'no-such-varafm.exe');
    writeDev(1);
    plan({});
    fs.writeFileSync(settingsPath, JSON.stringify({
      callsign: CALL, varaHost: '127.0.0.1', varaCmdPort: MODEM, varaDataPort: MODEM + 1,
      httpPort: HTTP, listen: true, modem: 'auto', saveLog: false, downloadDir: path.join(dataDir, 'files'),
      kissHost: '127.0.0.1', kissPort: KISS, checkUpdates: false, stillRunningBox: false, modemOff: true,
      rxLevel: { devices: { [DEV]: { ortoo: 65, other: 1, otherVara: true } }, armed: { name: DEV, id: DEV_ID, vara: true, at: Date.now() } },
    }, null, 2));
    fs.writeFileSync(path.join(dataDir, 'station.json'), J({ version: 1, audioIn: DEV, audioOut: 'Speakers (Ortoo Test Device)', ptt: 'none', txDelay: 0.25, mode: 'narrow', cmdPort: MODEM, kissPort: KISS }));
    fv = fakeVarde(MODEM, { goBox: false });
    kiss = net.createServer((sock) => { sock.on('error', () => {}); }).listen(KISS, '127.0.0.1');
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
    // Started with the modem off (the mark), as after Modem off: Turn modem on comes first.
    {
      const env0 = { ...process.env };
      void env0;
      const o = fs.openSync(path.join(dataDir, 'server.out'), 'a');
      ortoo = spawn(process.execPath, [path.join(REPO, 'server.js')], { env: { ...process.env, ORTOO_SETTINGS: settingsPath, PORT: String(HTTP), ORTOO_STOP_CMD: STOP_STUB, ORTOO_STOP_PS1: STOP_PS1, ORTOO_SETUP_CMD: NOOP,
        ORTOO_MODEM_CMD: STUB, ORTOO_MODEM_PS1: MODEM_PS1, ORTOO_MODEM_STUB_PLAN: PLAN, ORTOO_VARA_EXE_FILE: VARA_FILE, ORTOO_STILL_BOX_CMD: NOOP,
        ORTOO_RXLEVEL_PS1: path.join(REPO, 'bin', 'ortoo-rxlevel.ps1'), ORTOO_RXLEVEL_FILE: DEV_FILE, ORTOO_RXLEVEL_VARA_POLL_MS: '500' }, stdio: ['ignore', o, o], windowsHide: true });
      fs.closeSync(o);
      writeRun(ortoo.pid);
      await waitFor(async () => (await stateOf()).modemOff, 20000, 'Ortoo up, the modem off');
      await navigate();
    }

    await scenario('on-question', 'Turn modem on at 1: the question, Set focused; Set: 65, its line', async () => {
      await evalIn("document.getElementById('m-connect').click(), true"); // Turn modem on
      await waitFor(() => evalIn("document.getElementById('dlg-rxlevel').open"), 15000, 'the question');
      const b = await evalIn(RX);
      check(b.title === 'Recording level' && b.text === 'The recording level is 1. Set it back to 65 for Ortoo?', `"${b.title}" / "${b.text}"`);
      check(b.hint === 'Microphone (Ortoo Test Device). 65 is the level Ortoo had when you last used it.', `hint "${b.hint}"`);
      check(b.always === 'Do this every time without asking' && b.alwaysOn === false, `"${b.always}", not ticked`);
      check(J(b.buttons.map((x) => x.text)) === J(['Keep 1', 'Set to 65']) && b.buttons.every((x) => !x.disabled) && b.focused === 'Set to 65', `buttons ${J(b.buttons.map((x) => x.text))}, focused "${b.focused}"`);
      check(level() === 1, `nothing set yet (${level()})`);
      await evalIn("document.getElementById('rx-set').click(), true");
      check(await becomes(() => level() === 65, 6000), `Set: 65 (${level()})`);
      check(await becomes(async () => (await evalIn(MESSAGES)).some((t) => t.includes('Recording level set to 65 for Ortoo (it was 1).')), 4000), 'the line in the messages');
      check(!(await evalIn("document.getElementById('dlg-rxlevel').open")), 'the box closed');
      check(rxSet().autoOn !== true, `autoOn not set (${J(rxSet().autoOn)})`);
    });

    await scenario('off-question', 'Modem off at 65: the question for VARA FM; the checkbox greys Keep; Esc is Keep', async () => {
      await modemOff();
      await waitFor(() => evalIn("document.getElementById('dlg-rxlevel').open"), 8000, 'the question');
      let b = await evalIn(RX);
      check(b.text === 'Ortoo noted the recording level of Microphone (Ortoo Test Device): 65. Set it to 1 for VARA FM (its level last time)?' && b.hint === null, `"${b.text}", no hint (${J(b.hint)})`);
      check(J(b.buttons.map((x) => x.text)) === J(['Keep 65', 'Set to 1']), `buttons ${J(b.buttons.map((x) => x.text))}`);
      await evalIn("document.getElementById('rx-always').click(), true");
      b = await evalIn(RX);
      check(b.buttons[0].disabled && b.buttons[0].title === 'Untick "Do this every time without asking" to keep the level.', `ticked: Keep greyed, "${b.buttons[0].title}"`);
      await evalIn("document.getElementById('rx-always').click(), true");
      b = await evalIn(RX);
      check(!b.buttons[0].disabled && !b.buttons[0].title, 'unticked: Keep back');
      await esc();
      check(await becomes(async () => !(await evalIn("document.getElementById('dlg-rxlevel').open")) && !(await stateOf()).rxLevel, 4000), 'Esc: closed, the question gone');
      await sleep(800);
      check(level() === 65 && rxSet().autoOff !== true, `nothing set, autoOff not set (${level()}, ${J(rxSet().autoOff)})`);
    });

    await scenario('always', 'Turn modem on at 1: ticked + Set: 65, autoOn saved', async () => {
      writeDev(1);
      await modemOn();
      await waitFor(() => evalIn("document.getElementById('dlg-rxlevel').open"), 8000, 'the question');
      await evalIn("document.getElementById('rx-always').click(), document.getElementById('rx-set').click(), true");
      check(await becomes(() => level() === 65 && rxSet().autoOn === true, 6000), `65, autoOn (${level()}, ${J(rxSet())})`);
      await request('POST', '/api/rxlevel', { action: 'options', autoOn: false });
    });

    await scenario('elsewhere', 'answered elsewhere: the box closes here', async () => {
      await modemOff();
      await waitFor(() => evalIn("document.getElementById('dlg-rxlevel').open"), 8000, 'the question');
      const s = await stateOf();
      const r = await request('POST', '/api/rxlevel', { action: 'answer', id: s.rxLevel.id, set: false });
      check(r.status === 200, `answered by another page: ${r.status}`);
      check(await becomes(async () => !(await evalIn("document.getElementById('dlg-rxlevel').open")), 3000), 'closed here');
      await seeVara(); // the level learned next is VARA FM's
      writeDev(1);
      await modemOn();
      await waitFor(() => evalIn("document.getElementById('dlg-rxlevel').open"), 8000, 'the question');
      await evalIn("document.getElementById('rx-set').click(), true");
      await becomes(() => level() === 65, 6000);
    });

    await scenario('chat-setup', 'Chat Setup\'s Recording level: learned, Forget, switches saved', async () => {
      await closeDialogs();
      await evalIn('openChatSetup(), true');
      await waitFor(async () => !(await evalIn(CHAT)).disabled, 6000, 'the group filled in');
      let c = await evalIn(CHAT);
      check(c.legend === 'Recording level', `legend "${c.legend}"`);
      check(J(c.labels) === J(['Switch the Windows recording level between Ortoo and the other program (VARA FM)', "Modem off: set the other program's level without asking", "Turn modem on, Start Ortoo: set Ortoo's level without asking"]), `labels ${J(c.labels)}`);
      check(c.learned === 'Microphone (Ortoo Test Device): Ortoo 65, VARA FM 1.' && c.forget === 'enabled', `"${c.learned}", Forget ${c.forget}`);
      check(c.enabled && !c.autoOff && !c.autoOn, `switches as saved (${J(c)})`);
      await evalIn("(() => { document.getElementById('form-settings').elements.rxAutoOff.click(); document.querySelector('#form-settings button[type=submit]').click(); return true; })()");
      check(await becomes(() => rxSet().autoOff === true, 4000), `autoOff ticked + Save: saved (${J(rxSet())})`);
      check(await becomes(async () => !(await evalIn('ui.dlgSettings.open')), 3000), 'Chat Setup closed');
      await request('POST', '/api/rxlevel', { action: 'options', autoOff: false });
      await evalIn('openChatSetup(), true');
      await waitFor(async () => !(await evalIn(CHAT)).disabled, 6000, 'the group filled in');
      await evalIn("document.getElementById('rx-forget').click(), true");
      check(await becomes(async () => (await evalIn(CHAT)).learned === 'Microphone (Ortoo Test Device): nothing learned yet.', 4000), `Forget: "${(await evalIn(CHAT)).learned}"`);
      c = await evalIn(CHAT);
      check(c.forget === 'disabled' && !(rxSet().devices || {})[DEV], `Forget greyed, settings.json without the device (${J(rxSet())})`);
      await closeDialogs();
      // Learn again for what follows: Ortoo 65 (Modem off), the other 1 (Turn modem on at 1).
      await modemOff();
      await seeVara();
      writeDev(1);
      await modemOn();
      if (await evalIn("document.getElementById('dlg-rxlevel').open")) await evalIn("document.getElementById('rx-set').click(), true");
      await becomes(() => level() === 65, 6000);
    });

    await scenario('level-check', 'the Audio Level Check: a level changed while open is noted (toast)', async () => {
      await closeDialogs();
      await evalIn('openLevels(), true');
      await sleep(1500);
      writeDev(58);
      await evalIn("document.getElementById('dlg-levels').close(), true");
      check(await becomes(async () => (await evalIn("ui.toast.hidden ? '' : ui.toast.textContent")) === 'Recording level 58 noted for Ortoo.', 6000), `the toast "${await evalIn('ui.toast.textContent')}"`);
      check((rxSet().devices || {})[DEV].ortoo === 58, `settings.json: Ortoo 58 (${J(rxSet())})`);
      writeDev(65);
      await evalIn('openLevels(), true');
      await sleep(1500);
      await evalIn("document.getElementById('dlg-levels').close(), true");
      await becomes(() => (rxSet().devices || {})[DEV].ortoo === 65, 6000);
    });

    await scenario('shots', `the question, the Stop box and Chat Setup, to ${SHOTS}`, async () => {
      const files = [];
      writeDev(1);
      await modemOff();
      await closeDialogs();
      await seeVara();
      await modemOn();
      await waitFor(() => evalIn("document.getElementById('dlg-rxlevel').open"), 8000, 'the question');
      for (const [w, h] of [[1440, 900], [900, 600]]) files.push(await shot('question', w, h));
      const fit = await evalIn("(() => { const r = document.querySelector('#dlg-rxlevel').getBoundingClientRect(); return { w: r.width, h: r.height, bottom: r.bottom, vh: innerHeight }; })()");
      check(fit.bottom <= fit.vh && fit.w > 200, `900x600: the box fits (${J(fit)})`);
      await evalIn("document.getElementById('rx-set').click(), true");
      await becomes(() => level() === 65, 6000);
      await send('Emulation.setDeviceMetricsOverride', { width: 1100, height: 760, deviceScaleFactor: 1, mobile: false });
      await openStopBox();
      files.push(await shot('stop-box', 1100, 760));
      await closeDialogs();
      await evalIn('openChatSetup(), true');
      await waitFor(async () => !(await evalIn(CHAT)).disabled, 6000, 'the group filled in');
      await evalIn("document.getElementById('rx-settings').scrollIntoView(), true");
      files.push(await shot('chat-setup', 1100, 760));
      await closeDialogs();
      check(files.every((f) => fs.existsSync(f) && fs.statSync(f).size > 5000), `screenshots: ${files.join(', ')}`);
    });

    await scenario('stop-box', 'Stop Ortoo\'s box: the checkbox under Stop Ortoo, as autoOff; not shown when nothing is known; ticked: set before Stop', async () => {
      let b = await openStopBox();
      check(b.shown && b.text === 'Also set the recording level to 1 for VARA FM' && b.checked === false && b.inStopChoice, `shown under Stop Ortoo: "${b.text}", not ticked (${J(b)})`);
      await request('POST', '/api/rxlevel', { action: 'options', autoOff: true });
      b = await openStopBox();
      check(b.shown && b.checked === true, `autoOff: ticked (${J(b)})`);
      await request('POST', '/api/rxlevel', { action: 'options', autoOff: false });
      const saved = rxSet();
      await request('POST', '/api/rxlevel', { action: 'forget' });
      b = await openStopBox();
      check(!b.shown, `nothing known: not shown (${J(b)})`);
      fs.writeFileSync(settingsPath, J({ ...readSettings(), rxLevel: saved }));
      await startOrtoo(); // settings.json read again
      writeDev(65);
      b = await openStopBox();
      check(b.shown, 'shown again');
      await evalIn("document.getElementById('stop-rx').click(), document.getElementById('stop-yes').click(), true");
      check(await becomes(() => fs.existsSync(STOP_LOG), 10000), 'Stop started');
      const sc = fs.existsSync(STOP_LOG) ? fs.readFileSync(STOP_LOG, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : [];
      check(sc.length === 1 && sc[0].level === 1, `the level was 1 when Stop started (${J(sc)})`);
    });

    await send('Page.navigate', { url: 'about:blank' });
  } catch (err) {
    out(`setup failed: ${err.stack || err.message}`);
    results.push({ name: 'setup', title: err.message, ok: false });
  } finally {
    await stopOrtoo();
    if (fv) for (const s of fv.servers) s.close();
    if (kiss) kiss.close();
    if (edge) { const { left } = await edge.close(); if (left.length) out(`Edge processes still running: ${left.join(', ')}`); }
    out('=== summary');
    for (const r of results) out(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}: ${r.title}`);
    const failed = results.filter((r) => !r.ok).length;
    out(failed ? `${failed} of ${results.length} FAILED` : `all ${results.length} passed`);
    process.exit(failed ? 1 : 0);
  }
})();
