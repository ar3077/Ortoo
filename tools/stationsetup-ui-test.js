// stationsetup-ui-test.js - Settings > "Station Setup..." in Ortoo's own page (headless Edge), and
// the server's GET /api/station and POST /api/station-setup (orange 1).
//
//   node tools/stationsetup-ui-test.js [workdir] [--only name,name]
//
// One Ortoo on a scripted fake VardeFM (7970/7971, dead KISS 7979, HTTP 3441, CDP 9301), its data
// folder under the workdir with a station.json and a run.json. ORTOO_SETUP_CMD points at a stub
// (node) that only records its arguments and ORTOO_SETTINGS: no real Station Setup or Stop runs.
// ORTOO_SETUP_PS1 points at a file in the workdir (the "no ortoo-setup.ps1" case deletes it).
//
//   menu        Settings has "Station Setup...", enabled
//   rows        the dialog: call sign (settings.json); audio input / output, PTT, TX delay, mode
//               (station.json); a second column "The modem was started with" from run.json's
//               station block; a row that differs is marked "changed: Stop and Start Ortoo to use
//               it", the others not
//   callsign    the call sign row's second column: "(set by Ortoo)" (muted; the title says the modem
//               does not use it), not "-" (orange2 4)
//   layout      at 250 % (CSS 1094x730, scale 2.5) with long device names and 3 changed rows: 3
//               columns, the two value columns equal, each "changed" note on its own line under its
//               row across both value columns (wrapping, not cut), value cells overflow-wrap
//               break-word (never "anywhere"), no word split across lines, no sideways scroll
//               (orange2 5+8)
//   unknown     run.json without a station block, or no run.json: the second column "unknown",
//               nothing marked
//   blocked     Change... disabled, its title saying why, and POST /api/station-setup 409 with the
//               same reason: while calling, while linked, while a file goes, while a relay delivery
//               is in progress (our own Send File to a station: the queue calls it), and with no
//               ortoo-setup.ps1; the open dialog follows the state; enabled again when idle
//   queued      a delivery only waiting in the queue (its call cancelled: no call, no link, no job):
//               Change... enabled, GET /api/station ok (only one IN PROGRESS blocks)
//   change      Change... asks "This stops Ortoo and the modem, and opens Station Setup. Go on?";
//               No: nothing; Yes: POST, "Opening Station Setup; Ortoo stops now.", the stub run
//               once with -File <ortoo-setup.ps1> -StopFirst and ORTOO_SETTINGS = this settings.json
//   stale       a page that still shows Change enabled while the server is linked: Yes -> the 409's
//               reason in the dialog, the stub not run
//   origin      POST /api/station-setup from a foreign Origin: 403, the stub not run
//   defaults    station.json without txDelay / mode: "0.25 s" / "narrow" (Start's defaults), not
//               marked changed against a run.json block holding them (review 9b)
//   dead-modem  run.json's modem pid no longer running: the second column "unknown" (review 9a)
//   twice       after a 202, a second POST is refused (409 "already"), GET /api/station says so,
//               the stub ran once (review 1)
//   restart     the dialog open while Ortoo stops: the plain "Ortoo is not running ...", Change...
//               disabled and looking it, the rows greyed (orange2 6); Ortoo back: the text gone. After
//               Yes, Ortoo back (Setup's "Start Ortoo now?"): Change... enabled, the "open in its own
//               window" text gone (review 6, 7)
//   stopped-after-change  after Yes, Ortoo stops: the plain "Station Setup is open in its own window
//               (look in the taskbar)" stays; Change... disabled, looking disabled (opacity, cursor;
//               hover only when enabled) (orange2 6)
//   no-answer   Yes, and the POST fails as a network error (Ortoo gone before it answered): the same
//               taskbar text, plain; Change... disabled; Ortoo answering again (a one-off error)
//               ends it: the text gone, Change... back (orange2 6, review 4)
//   load-error  GET /api/station gets an HTTP error: "Could not read the station: <reason>", not
//               "Ortoo is not running" (review 5)
//   real        no ORTOO_SETUP_CMD: the server runs the real powershell.exe on a recording script
//               (ORTOO_SETUP_PS1): -StopFirst bound, ORTOO_SETTINGS, and it outlives the server
//               that started it, killed meanwhile (review 3)
//   setup-click (p014 c) after Yes and Ortoo gone: a request from the page (api()) fails with "Ortoo is
//               stopping (Station Setup). Try again when it's back." (still a TypeError, as the "no
//               answer" checks expect), never the browser's "Failed to fetch"; Ortoo gone without
//               Change...: "Ortoo is not answering (stopped, or starting again). Try again when it's back."
//   setup-no    (p014 d) after Yes, the dialog closed, Ortoo gone (Setup's Save + "Start Ortoo now?" No):
//               the stop banner and the status bar say "Ortoo stopped (Station Setup). ..." instead of
//               "Reconnecting..."; Ortoo back (Cancel, or Yes): banner gone, the page live, the normal
//               status; a page that did not press Change... still says "Reconnecting..."
//   setup-review (p014 c+d review) every request of the page goes through netFetch() (app.js has no
//               other fetch( call), so Send File, Install, the update check and About get the same
//               text; Stop from this page wins over the Station Setup text; Setup that never stops
//               Ortoo (its stand-in here): after 60 s (setupAt moved back), or the dialog opened again
//               while Ortoo answers, a later outage is plain "Reconnecting..." / "not answering";
//               the dialog's poll finding Ortoo back before the event stream does clears the banner
//   default     without ORTOO_SETUP_PS1 the server finds <repo>\bin\ortoo-setup.ps1 (the dev layout)
//               and hands it to the stub
//   digi        (digi) the "Digipeater" row: station.json's digi with the call sign ("on (N3LO)" / "off"),
//               or extraArgs' own --digi; the second column from run.json's "digi" / "digiCall"; a
//               difference marked; a run.json station block without "digi": "unknown", not marked
//   statusbar   (digi) the status bar ends "  \u00b7  Digipeater" (state.digi: the call) while run.json says its
//               RUNNING modem was started with digi; not when it says "digi": false (station.json ticked
//               since), nor when its modem is gone

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');
const { launchEdge } = require('./edge');
const { fakeVarde } = require('./fake-modems');

const REPO = path.join(__dirname, '..');
const CDP = 9301;
const HTTP = 3441;
const MODEM = 7970;
const DEAD_KISS = 7979;
const CALL = 'N3LO';
const args = process.argv.slice(2);
const onlyAt = args.indexOf('--only');
const only = onlyAt >= 0 ? String(args[onlyAt + 1] || '').split(',').filter(Boolean) : null;
const positional = args.filter((a, i) => !(onlyAt >= 0 && (i === onlyAt || i === onlyAt + 1)));
const workdir = path.resolve(positional[0] || fs.mkdtempSync(path.join(os.tmpdir(), 'ortoo-stationsetup-ui-test-')));
fs.mkdirSync(workdir, { recursive: true });
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
const t0 = Date.now();
const out = (...p) => console.log(`[${String(((Date.now() - t0) / 1000).toFixed(1)).padStart(5)} s]`, ...p);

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

// ------------------------------------------------------------ the station --
const dataDir = path.join(workdir, 'data');
const settingsPath = path.join(dataDir, 'settings.json');
const fakeBin = path.join(workdir, 'fake-bin');
const SETUP_PS1 = path.join(fakeBin, 'ortoo-setup.ps1');
const STUB = path.join(workdir, 'setup-stub.js');
const STUB_LOG = path.join(workdir, 'setup-stub-calls.jsonl');
const SAVED = { audioIn: 'CABLE Output (VB-Audio Virtual Cable)', audioOut: 'CABLE Input (VB-Audio Virtual Cable)', ptt: 'rts:COM5', txDelay: 0.25, mode: 'narrow' };

function writeStation() {
  fs.writeFileSync(path.join(dataDir, 'station.json'), JSON.stringify({ version: 1, ...SAVED, cmdPort: MODEM, kissPort: DEAD_KISS, extraArgs: [] }, null, 2));
}
// The modem's pid: this test's own (alive) unless given (a dead one).
function writeRun(station, modemPid = process.pid) {
  const run = { ortoo: { pid: process.pid, started: new Date().toISOString(), exe: process.execPath },
    modem: { pid: modemPid, started: new Date().toISOString(), exe: 'vardefm.exe' } };
  if (station !== undefined) run.station = station;
  fs.writeFileSync(path.join(dataDir, 'run.json'), JSON.stringify(run, null, 2));
}
const stubCalls = () => { try { return fs.readFileSync(STUB_LOG, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };

let ortoo = null;
async function startOrtoo({ setupPs1 = SETUP_PS1, navigate = true, stub = true } = {}) {
  await stopOrtoo();
  const env = { ...process.env, ORTOO_SETTINGS: settingsPath, PORT: String(HTTP), ORTOO_SETUP_CMD: STUB };
  delete env.ORTOO_SETUP_PS1;
  if (!stub) delete env.ORTOO_SETUP_CMD;
  if (setupPs1) env.ORTOO_SETUP_PS1 = setupPs1;
  const o = fs.openSync(path.join(dataDir, 'server.out'), 'a');
  ortoo = spawn(process.execPath, [path.join(REPO, 'server.js')], { env, stdio: ['ignore', o, o], windowsHide: true });
  fs.closeSync(o);
  await waitFor(async () => { const s = (await (await fetch(`http://127.0.0.1:${HTTP}/api/state`)).json()).state; return s.vara === 'online' && s.modem; }, 30000, 'Ortoo online on the fake modem');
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
    const data = body === undefined ? null : Buffer.isBuffer(body) ? body : Buffer.from(JSON.stringify(body));
    const req = http.request({ host: '127.0.0.1', port: HTTP, path: p, method, headers: { ...(data ? { 'Content-Length': data.length } : {}), ...headers } }, (res) => {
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
const stationApi = async () => (await request('GET', '/api/station')).json || {};

// The dialog as the page shows it.
const DIALOG = `(() => {
  const d = document.getElementById('dlg-station');
  if (!d) return null;
  // A row's "changed" note: in the row itself, or (orange2 5) in the note row under it.
  const note = (tr) => { const n = tr.nextElementSibling; return (tr.querySelector('.st-changed') || (n && !n.dataset.key && n.querySelector('.st-changed')) || {}).textContent || ''; };
  const rows = [...d.querySelectorAll('tbody tr[data-key]')].map((tr) => ({
    key: tr.dataset.key, label: tr.cells[0].textContent.trim(), saved: tr.cells[1].textContent.trim(),
    started: tr.cells[2] ? tr.cells[2].textContent.trim() : null, changed: note(tr) }));
  const ch = document.getElementById('st-change');
  const conf = document.getElementById('st-confirm');
  const msg = document.getElementById('st-message');
  return { open: d.open, rows, change: ch ? { disabled: ch.disabled, title: ch.title, text: ch.textContent.trim() } : null,
    confirm: conf && !conf.hidden ? conf.textContent.replace(/\\s+/g, ' ').trim() : null,
    message: msg && !msg.hidden ? msg.textContent.trim() : null, error: !!(msg && !msg.hidden && msg.classList.contains('error')),
    look: ch ? { opacity: getComputedStyle(ch).opacity, cursor: getComputedStyle(ch).cursor } : null,
    // The buttons the user can see (laid out), and whether Change.../Close's own row shows.
    buttons: [...d.querySelectorAll('button')].filter((b) => b.getClientRects().length > 0).map((b) => b.textContent.trim()),
    changeRow: ch ? ch.closest('.buttons').getClientRects().length > 0 : null,
    rowsOpacity: getComputedStyle(d.querySelector('.station-table')).opacity };
})()`;
const dialog = () => evalIn(DIALOG);
// The page's plain texts (orange2 6): after Yes, and while Ortoo does not answer.
const OPEN_RE = /^Station Setup is open in its own window \(look in the taskbar\)\./;
const DOWN_RE = /^Ortoo is not running \(stopped, or starting again\)\./;
// Change...'s title (its tooltip): what it does when enabled; when disabled, why (setupdialog 2).
const CHANGE_TIP = 'Stops Ortoo and the modem, and opens Station Setup';
const TIP_DOWN_RE = /^Ortoo is not running/;
const TIP_LAUNCHED_RE = /^Station Setup (is open|was started)/;
const TIP_LOADING_RE = /^Checking whether Station Setup can open/;
// (p014 c, d)
const T_SETUP_CLICK = "Ortoo is stopping (Station Setup). Try again when it's back.";
const T_NO_ANSWER = "Ortoo is not answering (stopped, or starting again). Try again when it's back.";
const T_SETUP_STOPPED = 'Ortoo stopped (Station Setup). After Cancel, or Save and "Start Ortoo now?" Yes, this page comes back by itself. After No: Start Ortoo (Start menu or desktop).';
const BANNER = "(() => { const b = document.getElementById('stop-banner'); return b && !b.hidden ? b.textContent.trim() : null; })()";
const STATUS = "document.getElementById('status').textContent.trim()";
const API_ERR = "api('/api/state').then(() => null, (e) => [e instanceof TypeError, e.message])";
// While the question shows, No / Yes is the only button row (setupdialog 1).
const ONLY_NO_YES = (d) => !d.changeRow && JSON.stringify(d.buttons) === '["No","Yes"]';
const NO_QUESTION = (d) => !d.confirm && d.changeRow && JSON.stringify(d.buttons) === '["Change...","Close"]';
async function openDialog() {
  await evalIn("(() => { const d = document.getElementById('dlg-station'); if (d && d.open) d.close(); return true; })()");
  await evalIn("document.getElementById('m-settings').click(), true");
  await evalIn("document.getElementById('mi-station-setup').click(), true");
  await waitFor(async () => { const d = await dialog(); return d && d.open && d.rows.length >= 6 && d.change; }, 5000, 'the Station Setup dialog');
  return dialog();
}
async function closeDialog() { await evalIn("(() => { const d = document.getElementById('dlg-station'); if (d && d.open) d.close(); return true; })()"); }

// Back to idle with nothing queued.
async function idleAgain(fv) {
  const s = await stateOf();
  if (s.session === 'connecting') await request('POST', '/api/call/cancel', {});
  if (s.session === 'connected' || s.session === 'disconnecting') fv.down();
  const relay = (await request('GET', '/api/relay')).json || { items: [] };
  for (const it of relay.items || []) await request('POST', '/api/relay/cancel', { id: it.id });
  await waitFor(async () => (await stateOf()).session === 'idle' && !(await request('GET', '/api/relay')).json.job, 10000, 'idle');
  fv.holdBuffer = false;
}

let edge; let fv;
(async () => {
  out(`workdir ${workdir}`);
  try {
    fs.mkdirSync(path.join(dataDir, 'files'), { recursive: true });
    fs.mkdirSync(fakeBin, { recursive: true });
    fs.writeFileSync(SETUP_PS1, '# stands in for bin\\ortoo-setup.ps1: never run (ORTOO_SETUP_CMD is a stub)\r\n');
    fs.writeFileSync(STUB, `require('fs').appendFileSync(${JSON.stringify(STUB_LOG)}, JSON.stringify({ argv: process.argv.slice(2), settings: process.env.ORTOO_SETTINGS || null, at: Date.now() }) + '\\n');\n`);
    fs.writeFileSync(settingsPath, JSON.stringify({
      callsign: CALL, varaHost: '127.0.0.1', varaCmdPort: MODEM, varaDataPort: MODEM + 1,
      httpPort: HTTP, listen: true, modem: 'auto', saveLog: false, downloadDir: path.join(dataDir, 'files'),
      kissHost: '127.0.0.1', kissPort: DEAD_KISS,
    }, null, 2));
    writeStation();
    writeRun({ ...SAVED, ptt: 'rts:COM3' });
    fv = fakeVarde(MODEM, { goBox: false });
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

    await scenario('menu', 'Settings has "Station Setup...", enabled', async () => {
      const item = await evalIn("(() => { const b = document.getElementById('mi-station-setup'); return b ? { text: b.textContent.trim(), disabled: b.disabled, inSettings: !!b.closest('#settings-menu') } : null; })()");
      check(item && /^Station Setup\.\.\.$/.test(item.text) && !item.disabled && item.inSettings, `the menu item (${JSON.stringify(item)})`);
    });

    await scenario('rows', 'the dialog: station.json and the call sign; "The modem was started with" from run.json; the changed row marked', async () => {
      const d = await openDialog();
      const by = Object.fromEntries(d.rows.map((r) => [r.key, r]));
      check(JSON.stringify(d.rows.map((r) => r.key)) === JSON.stringify(['callsign', 'audioIn', 'audioOut', 'ptt', 'txDelay', 'mode', 'digi']), `the rows (${JSON.stringify(d.rows.map((r) => r.key))})`);
      check(by.callsign && by.callsign.saved === CALL, `call sign from settings.json (${JSON.stringify(by.callsign)})`);
      check(by.audioIn && by.audioIn.saved === SAVED.audioIn && by.audioOut.saved === SAVED.audioOut && by.ptt.saved === 'rts:COM5' && /^0\.25 s$/.test(by.txDelay.saved) && by.mode.saved === 'narrow',
        `station.json's values (${JSON.stringify(d.rows.map((r) => r.saved))})`);
      check(by.ptt.started === 'rts:COM3' && by.audioIn.started === SAVED.audioIn && /^0\.25 s$/.test(by.txDelay.started), `the second column from run.json (${JSON.stringify(d.rows.map((r) => r.started))})`);
      check(by.ptt.changed === 'changed: Stop and Start Ortoo to use it' && d.rows.filter((r) => r.changed).length === 1, `only PTT marked changed (${JSON.stringify(d.rows.map((r) => r.changed))})`);
      const head = await evalIn("[...document.querySelectorAll('#dlg-station thead th')].map((t) => t.textContent.trim())");
      check(Array.isArray(head) && head.includes('The modem was started with'), `the second column's heading (${JSON.stringify(head)})`);
      check(d.change && d.change.text === 'Change...' && !d.change.disabled, `Change... enabled (${JSON.stringify(d.change)})`);
      await closeDialog();
    });

    await scenario('callsign', 'the call sign row: the modem column says "(set by Ortoo)", muted, with why in its title (orange2 4)', async () => {
      writeRun({ ...SAVED, ptt: 'rts:COM3' });
      await openDialog();
      const c = await evalIn("(() => { const tr = document.querySelector('#st-rows tr[data-key=callsign]'); const td = tr && tr.cells[2]; if (!td) return null; const cs = getComputedStyle(td); const muted = getComputedStyle(document.documentElement).getPropertyValue('--muted').trim(); const probe = document.createElement('span'); probe.style.color = muted; document.body.append(probe); const mc = getComputedStyle(probe).color; probe.remove(); return { text: td.textContent.trim(), title: td.title, color: cs.color, muted: mc }; })()");
      check(c && c.text === '(set by Ortoo)', `the text (${JSON.stringify(c)})`);
      check(c && c.color === c.muted, `muted (${c && c.color} vs ${c && c.muted})`);
      check(c && /Ortoo/.test(c.title) && /modem/.test(c.title), `its title says why (${c && c.title})`);
      await closeDialog();
    });

    await scenario('layout', 'at 250 % (1094x730 CSS px, scale 2.5) with long names: 3 columns, the two value columns equal, the note on its own line, wraps at spaces, no scrolling (orange2 5+8)', async () => {
      const LONG = { audioIn: 'Microphone (USB Audio CODEC) - Digirig Mobile Rev 1.9', audioOut: 'Speakers (USB Audio CODEC) - Digirig Mobile Rev 1.9', ptt: 'rts:COM10' };
      fs.writeFileSync(path.join(dataDir, 'station.json'), JSON.stringify({ version: 1, ...SAVED, ...LONG, cmdPort: MODEM, kissPort: DEAD_KISS, extraArgs: [] }, null, 2));
      // Short names in the second column: only a fixed layout keeps the two columns equal (mutation M5a).
      writeRun({ ...SAVED, audioIn: 'USB In', audioOut: 'USB Out', ptt: 'rts:COM3' });
      await send('Emulation.setDeviceMetricsOverride', { width: 1094, height: 730, deviceScaleFactor: 2.5, mobile: false });
      try {
        await openDialog();
        await sleep(300);
        const L = await evalIn(`(() => {
          const d = document.getElementById('dlg-station');
          const head = [...d.querySelectorAll('thead tr:last-child th')].length;
          const data = [...d.querySelectorAll('tbody tr[data-key]')];
          const w = (el) => el.getBoundingClientRect().width;
          const widths = data.map((tr) => [tr.cells.length, w(tr.cells[1]), tr.cells[2] ? w(tr.cells[2]) : 0]);
          const notes = data.filter((tr) => tr.nextElementSibling && !tr.nextElementSibling.dataset.key).map((tr) => {
            const n = tr.nextElementSibling; const c = n.querySelector('.st-changed'); const cell = c && c.closest('td');
            return { key: tr.dataset.key, below: n.getBoundingClientRect().top >= tr.getBoundingClientRect().bottom - 0.5,
              span: cell ? cell.colSpan : 0, left: cell ? Math.round(cell.getBoundingClientRect().left - tr.cells[1].getBoundingClientRect().left) : null,
              text: c ? c.textContent : '', ws: c ? getComputedStyle(c).whiteSpace : '', fits: cell ? cell.scrollWidth <= cell.clientWidth + 1 : false };
          });
          // A word broken across lines: one of its letters on another line than its first.
          const split = []; let words = 0;
          for (const tr of data) for (const td of [tr.cells[1], tr.cells[2]]) {
            if (!td || !td.firstChild || td.firstChild.nodeType !== 3) continue;
            const s = td.firstChild.data; const re = /\\S+/g; let m;
            while ((m = re.exec(s))) {
              words++;
              const r = document.createRange(); r.setStart(td.firstChild, m.index); r.setEnd(td.firstChild, m.index + m[0].length);
              const tops = new Set([...r.getClientRects()].map((x) => Math.round(x.top)));
              if (tops.size > 1) split.push(m[0]);
            }
          }
          const cs = getComputedStyle(data[1].cells[1]);
          return { head, widths, notes, split, words, texts: data.map((tr) => tr.cells[1].textContent), wrap: cs.overflowWrap, wordBreak: cs.wordBreak,
            dlg: [d.scrollWidth, d.clientWidth, d.scrollHeight, d.clientHeight] };
        })()`);
        check(L.head === 3 && L.widths.every(([n]) => n === 3), `3 columns: the header and every row (${L.head}; ${JSON.stringify(L.widths.map(([n]) => n))})`);
        check(L.widths.every(([, a, b]) => Math.abs(a - b) <= 2), `the two value columns equal (${JSON.stringify(L.widths.map(([, a, b]) => [Math.round(a), Math.round(b)]))})`);
        check(L.notes.length === 3 && L.notes.every((n) => n.below && n.span === 2 && Math.abs(n.left) <= 1 && n.text === 'changed: Stop and Start Ortoo to use it'),
          `each changed row's note on its own line below it, across both value columns (${JSON.stringify(L.notes)})`);
        check(L.notes.length && L.notes.every((n) => n.ws !== 'nowrap' && n.fits), `the notes wrap and are not cut (${JSON.stringify(L.notes.map((n) => [n.ws, n.fits]))})`);
        check(L.wrap === 'break-word' && L.wordBreak === 'normal', `the value cells: overflow-wrap break-word, word-break normal (${L.wrap}, ${L.wordBreak})`);
        check(L.words > 20 && !L.split.length, `no word broken across lines (${L.words} words measured; broken: ${JSON.stringify(L.split)}; ${JSON.stringify(L.texts)})`);
        check(L.dlg[0] <= L.dlg[1], `no sideways scrolling in the dialog (scrollWidth ${L.dlg[0]}, clientWidth ${L.dlg[1]})`);
        await closeDialog();
      } finally {
        await send('Emulation.setDeviceMetricsOverride', { width: 1100, height: 760, deviceScaleFactor: 1, mobile: false });
        writeStation();
      }
    });

    await scenario('unknown', 'run.json without a station block, or none: "unknown", nothing marked', async () => {
      writeRun(undefined);
      let d = await openDialog();
      check(d.rows.filter((r) => r.key !== 'callsign').every((r) => r.started === 'unknown') && !d.rows.some((r) => r.changed), `an old run.json (no station block): unknown (${JSON.stringify(d.rows.map((r) => [r.started, r.changed]))})`);
      fs.rmSync(path.join(dataDir, 'run.json'), { force: true });
      d = await openDialog();
      check(d.rows.filter((r) => r.key !== 'callsign').every((r) => r.started === 'unknown') && !d.rows.some((r) => r.changed), `no run.json: unknown (${JSON.stringify(d.rows.map((r) => r.started))})`);
      writeRun({ ...SAVED, ptt: 'rts:COM3' });
      await closeDialog();
    });

    await scenario('blocked', 'Change... disabled with the reason, and POST 409, while calling / linked / a file goes / a relay delivery runs / no ortoo-setup.ps1', async () => {
      const before = stubCalls().length;
      await openDialog();
      const cases = [
        { name: 'calling', go: async () => { await request('POST', '/api/connect', { callsign: 'W1AW' }); await waitFor(async () => (await stateOf()).session === 'connecting', 5000, 'calling'); }, why: /calling W1AW.*Cancel call/i },
        { name: 'linked', go: async () => { await request('POST', '/api/connect', { callsign: 'W1AW' }); await waitFor(async () => (await stateOf()).session === 'connecting', 5000, 'calling'); fv.connected(CALL, 'W1AW'); await waitFor(async () => (await stateOf()).session === 'connected', 5000, 'linked'); }, why: /linked with W1AW.*Disconnect/i },
        { name: 'a file', go: async () => {
          await request('POST', '/api/connect', { callsign: 'W1AW' }); await waitFor(async () => (await stateOf()).session === 'connecting', 5000, 'calling');
          fv.connected(CALL, 'W1AW'); await waitFor(async () => (await stateOf()).session === 'connected', 5000, 'linked');
          fv.holdBuffer = true;
          const data = Buffer.alloc(3000, 65);
          request('POST', '/api/sendfile', data, { 'X-Filename': 'big.bin', 'Content-Type': 'application/octet-stream' }).catch(() => {});
          await waitFor(async () => (await stateOf()).transfers.length > 0, 5000, 'a file going');
        }, why: /big\.bin/ },
        { name: 'a relay delivery', go: async () => {
          const data = Buffer.alloc(200, 66);
          const r = await request('POST', '/api/sendfile', data, { 'X-Filename': 'relay.bin', 'X-To': 'W2XYZ', 'Content-Type': 'application/octet-stream' });
          if (r.status >= 300) throw new Error(`sendfile: ${r.status} ${r.body}`);
          await waitFor(async () => !!(await request('GET', '/api/relay')).json.job, 5000, 'the relay job');
        }, why: /delivery[^.]*relay\.bin|relay\.bin[^.]*delivery/i },
        { name: 'no ortoo-setup.ps1', go: async () => { fs.renameSync(SETUP_PS1, `${SETUP_PS1}.away`); }, undo: () => fs.renameSync(`${SETUP_PS1}.away`, SETUP_PS1), why: /Station Setup is not (part of|in) this copy/i },
      ];
      for (const c of cases) {
        await c.go();
        const api = await stationApi();
        check(api.change && api.change.ok === false && c.why.test(api.change.why || ''), `${c.name}: GET /api/station says why (${JSON.stringify(api.change)})`);
        const ok = await becomes(async () => { const d = await dialog(); return d.change.disabled && c.why.test(d.change.title); }, 5000);
        const d = await dialog();
        check(ok, `${c.name}: the open dialog's Change... disabled, its title saying why (${JSON.stringify(d.change)})`);
        const r = await request('POST', '/api/station-setup', {});
        check(r.status === 409 && c.why.test((r.json || {}).error || ''), `${c.name}: POST refused, 409, the same reason (${r.status} ${r.body})`);
        if (c.undo) c.undo();
        await idleAgain(fv);
        const back = await becomes(async () => { const x = await dialog(); return !x.change.disabled; }, 5000);
        check(back, `${c.name}: over, Change... enabled again`);
      }
      check(stubCalls().length === before, `the stub never ran (${stubCalls().length - before} calls)`);
      await closeDialog();
    });

    await scenario('queued', 'a delivery only waiting in the queue (not in progress): Change... enabled', async () => {
      const data = Buffer.alloc(200, 67);
      const r = await request('POST', '/api/sendfile', data, { 'X-Filename': 'waiting.bin', 'X-To': 'W2XYZ', 'Content-Type': 'application/octet-stream' });
      check(r.status < 300, `Send File to W2XYZ queued (${r.status})`);
      await waitFor(async () => !!(await request('GET', '/api/relay')).json.job, 5000, 'the queue calling W2XYZ');
      await request('POST', '/api/call/cancel', {});
      const settled = await becomes(async () => { const q = (await request('GET', '/api/relay')).json; return !q.job && (await stateOf()).session === 'idle'; }, 8000);
      const q = (await request('GET', '/api/relay')).json || {};
      check(settled && (q.items || []).some((i) => i.name === 'waiting.bin'), `its call cancelled: still queued, no job, idle (${JSON.stringify((q.items || []).map((i) => [i.name, i.status]))}, job ${JSON.stringify(q.job)})`);
      const api = await stationApi();
      check(api.change && api.change.ok === true, `GET /api/station: Change possible (${JSON.stringify(api.change)})`);
      await openDialog();
      const on = await becomes(async () => !(await dialog()).change.disabled, 5000);
      check(on, `Change... enabled (${JSON.stringify((await dialog()).change)})`);
      await closeDialog();
      for (const it of q.items || []) await request('POST', '/api/relay/cancel', { id: it.id });
    });

    await scenario('change', 'Change...: the question; No does nothing; Yes runs Setup -StopFirst (the stub) with this ORTOO_SETTINGS', async () => {
      const before = stubCalls().length;
      await openDialog();
      await evalIn("document.getElementById('st-change').click(), true");
      let d = await dialog();
      check(d.confirm && /This stops Ortoo and the modem, and opens Station Setup\. Go on\?/.test(d.confirm), `the question (${JSON.stringify(d.confirm)})`);
      await evalIn("document.getElementById('st-no').click(), true");
      d = await dialog();
      check(!d.confirm && d.open, 'No: the question gone, the dialog still open');
      await sleep(500);
      check(stubCalls().length === before, 'No: nothing run');
      await evalIn("document.getElementById('st-change').click(), true");
      await evalIn("document.getElementById('st-yes').click(), true");
      const shown = await becomes(async () => OPEN_RE.test((await dialog()).message || ''), 5000);
      check(shown, `Yes: "Station Setup is open in its own window (look in the taskbar). ..." (${JSON.stringify((await dialog()).message)})`);
      check(!(await dialog()).error, 'plain text, not an error (orange2 6)');
      const ran = await becomes(() => stubCalls().length === before + 1, 5000);
      const call = stubCalls()[before] || {};
      const argv = call.argv || [];
      check(ran, `the stub ran once (${stubCalls().length - before})`);
      check(argv.includes('-StopFirst') && argv[argv.indexOf('-File') + 1] === SETUP_PS1, `with -File <ortoo-setup.ps1> -StopFirst (${JSON.stringify(argv)})`);
      check(call.settings && path.resolve(call.settings) === path.resolve(settingsPath), `ORTOO_SETTINGS = this Ortoo's settings.json (${call.settings})`);
      await closeDialog();
      await startOrtoo(); // this one has launched Setup: the next scenarios need a fresh one
    });

    await scenario('stale', 'a page still showing Change... enabled while the server is linked: Yes -> the 409 reason, nothing run', async () => {
      const before = stubCalls().length;
      await openDialog();
      await evalIn("document.getElementById('st-change').click(), true");
      // The server links now; the page's button is forced back on, as a stale page would have it.
      await request('POST', '/api/connect', { callsign: 'W1AW' });
      await waitFor(async () => (await stateOf()).session === 'connecting', 5000, 'calling');
      fv.connected(CALL, 'W1AW');
      await waitFor(async () => (await stateOf()).session === 'connected', 5000, 'linked');
      await evalIn("(() => { const b = document.getElementById('st-yes'); b.disabled = false; b.click(); return true; })()");
      const said = await becomes(async () => /linked with W1AW/i.test((await dialog()).message || ''), 5000);
      check(said, `the dialog shows the refusal (${JSON.stringify((await dialog()).message)})`);
      await sleep(500);
      check(stubCalls().length === before, 'nothing run');
      await idleAgain(fv);
      await closeDialog();
    });

    await scenario('question-row', 'while "Go on?" shows, No / Yes is the only button row (Change... / Close hidden); every way the question goes brings Change... / Close back (setupdialog 1)', async () => {
      const fetchHook = (test, answer) => evalIn(`(() => { const f = window.__realFetch || window.fetch; window.__realFetch = f; window.fetch = (u, o) => (${test}.test(String(u)) ? ${answer} : f(u, o)); return true; })()`);
      const unhook = () => evalIn('(window.__realFetch && (window.fetch = window.__realFetch), delete window.__realFetch, true)');
      const enabled = () => becomes(async () => !(await dialog()).change.disabled, 6000);
      const ask = async () => { await evalIn("document.getElementById('st-change').click(), true"); return dialog(); };
      await openDialog();
      check(await enabled(), 'Change... enabled');
      let d = await dialog();
      check(NO_QUESTION(d), `before: Change... / Close, no question (${JSON.stringify([d.buttons, d.changeRow, d.confirm])})`);
      d = await ask();
      check(!!d.confirm && ONLY_NO_YES(d), `the question: only No / Yes (${JSON.stringify([d.buttons, d.changeRow])})`);
      await evalIn("document.getElementById('st-no').click(), true");
      d = await dialog();
      check(NO_QUESTION(d) && d.open, `No: Change... / Close back, the question gone (${JSON.stringify([d.buttons, d.changeRow, d.confirm])})`);
      // A poll while the question shows still says no: no question, Change... / Close back.
      await ask();
      try {
        await request('POST', '/api/connect', { callsign: 'W1AW' });
        await waitFor(async () => (await stateOf()).session === 'connecting', 5000, 'calling');
        const back = await becomes(async () => { const x = await dialog(); return x.change.disabled && NO_QUESTION(x); }, 5000);
        d = await dialog();
        check(back, `calling meanwhile: the question gone, Change... (disabled) / Close back (${JSON.stringify([d.buttons, d.changeRow, d.confirm, d.change])})`);
      } finally { await idleAgain(fv); }
      check(await enabled(), 'idle again: Change... enabled');
      // Ortoo stops answering while the question shows.
      await ask();
      await fetchHook('/\\/api\\/station$/', "Promise.reject(new TypeError('Failed to fetch'))");
      try {
        const back = await becomes(async () => { const x = await dialog(); return x.change.disabled && NO_QUESTION(x); }, 5000);
        d = await dialog();
        check(back, `Ortoo not answering: the question gone, Change... (disabled) / Close back (${JSON.stringify([d.buttons, d.changeRow, d.confirm])})`);
      } finally { await unhook(); }
      check(await enabled(), 'answering again: Change... enabled');
      // Yes (its POST unanswered, so nothing runs): the question goes, Change... / Close back.
      await ask();
      await fetchHook('/\\/api\\/station-setup/', "Promise.reject(new TypeError('Failed to fetch'))");
      try {
        await evalIn("document.getElementById('st-yes').click(), true");
        await sleep(300);
        d = await dialog();
        check(d.change.disabled && NO_QUESTION(d), `Yes: the question gone, Change... (disabled) / Close back (${JSON.stringify([d.buttons, d.changeRow, d.confirm])})`);
      } finally { await unhook(); }
      check(await enabled(), 'Ortoo still answers: Change... enabled');
      // Closed with the question showing (Esc), then opened again: no question, Change... / Close.
      await ask();
      await closeDialog();
      d = await openDialog();
      check(NO_QUESTION(d), `opened again: Change... / Close, no question (${JSON.stringify([d.buttons, d.changeRow, d.confirm])})`);
      await closeDialog();
    });

    await scenario('tooltips', `Change...'s tooltip: "${CHANGE_TIP}" when enabled; when disabled, why: checking (before the first answer), Ortoo not answering, could not read, Setup started; the server's reasons (blocked) (setupdialog 2)`, async () => {
      const tip = async () => (await dialog()).change;
      const unhook = () => evalIn('(window.__realFetch && (window.fetch = window.__realFetch), delete window.__realFetch, true)');
      // Before the first answer: the GET held back.
      await evalIn(`(() => { const f = window.fetch; window.__realFetch = f; window.fetch = (u, o) => (/\\/api\\/station$/.test(String(u)) ? new Promise((res) => { window.__release = () => res(f(u, o)); }) : f(u, o)); return true; })()`);
      let c;
      try {
        await closeDialog();
        await evalIn("document.getElementById('m-settings').click(), true");
        await evalIn("document.getElementById('mi-station-setup').click(), true");
        await sleep(300);
        c = await tip();
        check(c.disabled && TIP_LOADING_RE.test(c.title), `before the first answer: disabled, "Checking whether Station Setup can open..." (${JSON.stringify(c)})`);
      } finally {
        await unhook();
        await evalIn('(window.__release && window.__release(), true)');
      }
      const on = await becomes(async () => { const x = await tip(); return !x.disabled && x.title === CHANGE_TIP; }, 6000);
      c = await tip();
      check(on, `answered: enabled, "${CHANGE_TIP}" (${JSON.stringify(c)})`);
      // Ortoo not answering.
      await evalIn(`(() => { const f = window.fetch; window.__realFetch = f; window.fetch = (u, o) => (/\\/api\\/station$/.test(String(u)) ? Promise.reject(new TypeError('Failed to fetch')) : f(u, o)); return true; })()`);
      try {
        const ok = await becomes(async () => { const x = await tip(); return x.disabled && TIP_DOWN_RE.test(x.title); }, 5000);
        c = await tip();
        check(ok, `Ortoo not answering: disabled, "Ortoo is not running ..." (${JSON.stringify(c)})`);
      } finally { await unhook(); }
      check(await becomes(async () => { const x = await tip(); return !x.disabled && x.title === CHANGE_TIP; }, 6000), 'answering again: enabled, its own tooltip');
      // An HTTP error.
      await evalIn(`(() => { const f = window.fetch; window.__realFetch = f; window.fetch = (u, o) => (/\\/api\\/station$/.test(String(u)) ? Promise.resolve(new Response(JSON.stringify({ error: 'disk on fire' }), { status: 500, headers: { 'Content-Type': 'application/json' } })) : f(u, o)); return true; })()`);
      try {
        const ok = await becomes(async () => { const x = await tip(); return x.disabled && /^Could not read the station: disk on fire/.test(x.title); }, 5000);
        c = await tip();
        check(ok, `an HTTP error: disabled, "Could not read the station: disk on fire" (${JSON.stringify(c)})`);
      } finally { await unhook(); }
      check(await becomes(async () => { const x = await tip(); return !x.disabled && x.title === CHANGE_TIP; }, 6000), 'answering again: enabled, its own tooltip');
      // Yes, its POST unanswered: Setup started (as far as the page knows).
      await evalIn(`(() => { const f = window.fetch; window.__realFetch = f; window.fetch = (u, o) => (String(u).includes('/api/station-setup') ? Promise.reject(new TypeError('Failed to fetch')) : f(u, o)); return true; })()`);
      try {
        await evalIn("document.getElementById('st-change').click(), true");
        await evalIn("document.getElementById('st-yes').click(), true");
        await sleep(300);
        c = await tip();
        check(c.disabled && TIP_LAUNCHED_RE.test(c.title), `after Yes: disabled, "Station Setup is open ..." (${JSON.stringify(c)})`);
      } finally { await unhook(); }
      check(await becomes(async () => { const x = await tip(); return !x.disabled && x.title === CHANGE_TIP; }, 6000), 'Ortoo still answers: enabled, its own tooltip');
      await closeDialog();
    });

    await scenario('origin','POST /api/station-setup from a foreign Origin: 403, nothing run', async () => {
      const before = stubCalls().length;
      const r = await request('POST', '/api/station-setup', {}, { Origin: 'http://evil.example', 'Content-Type': 'text/plain' });
      check(r.status === 403, `403 (${r.status} ${r.body})`);
      await sleep(500);
      check(stubCalls().length === before, 'nothing run');
    });

    await scenario('defaults', 'station.json without txDelay / mode: Start\'s defaults shown, not marked changed (review 9b)', async () => {
      const { txDelay, mode, ...rest } = SAVED;
      fs.writeFileSync(path.join(dataDir, 'station.json'), JSON.stringify({ version: 1, ...rest, cmdPort: MODEM, kissPort: DEAD_KISS, extraArgs: [] }, null, 2));
      writeRun({ ...SAVED });
      const d = await openDialog();
      const by = Object.fromEntries(d.rows.map((r) => [r.key, r]));
      check(by.txDelay.saved === '0.25 s' && by.mode.saved === 'narrow' && !d.rows.some((r) => r.changed), `0.25 s / narrow, nothing changed (${JSON.stringify(d.rows.map((r) => [r.saved, r.started, r.changed]))})`);
      await closeDialog();
      writeStation();
      writeRun({ ...SAVED, ptt: 'rts:COM3' });
    });

    await scenario('dead-modem', 'run.json names a modem that no longer runs: "unknown" (review 9a)', async () => {
      const gone = spawn(process.execPath, ['-e', '']);
      const deadPid = gone.pid;
      await new Promise((r) => gone.once('exit', r));
      await sleep(300);
      writeRun({ ...SAVED, ptt: 'rts:COM3' }, deadPid);
      const d = await openDialog();
      check(d.rows.filter((r) => r.key !== 'callsign').every((r) => r.started === 'unknown') && !d.rows.some((r) => r.changed), `modem pid ${deadPid} gone: unknown, nothing marked (${JSON.stringify(d.rows.map((r) => r.started))})`);
      await closeDialog();
      writeRun({ ...SAVED, ptt: 'rts:COM3' });
    });

    await scenario('twice', 'after a 202 a second POST is refused (409, "already"); GET /api/station says so; the stub ran once (review 1)', async () => {
      const before = stubCalls().length;
      const r1 = await request('POST', '/api/station-setup', {});
      const r2 = await request('POST', '/api/station-setup', {});
      check(r1.status === 202 && r2.status === 409 && /already/i.test((r2.json || {}).error || ''), `202, then 409 "already" (${r1.status}; ${r2.status} ${r2.body})`);
      const api = await stationApi();
      check(api.change && api.change.ok === false && /already/i.test(api.change.why || ''), `GET /api/station: not now, already (${JSON.stringify(api.change)})`);
      await sleep(1000);
      check(stubCalls().length === before + 1, `the stub ran once (${stubCalls().length - before})`);
      await startOrtoo();
    });

    await scenario('restart', 'the open dialog through Ortoo stopping and coming back: the load error goes; after Yes, Change... comes back (review 6, 7)', async () => {
      await openDialog();
      await stopOrtoo();
      const err = await becomes(async () => DOWN_RE.test((await dialog()).message || ''), 8000);
      const dd = await dialog();
      check(err && !dd.error && !/Could not read|Failed to fetch/.test(dd.message), `Ortoo gone: plain "Ortoo is not running ..." (${JSON.stringify(dd.message)}, error ${dd.error}) (orange2 6)`);
      check(dd.change.disabled && Number(dd.look.opacity) < 1 && dd.look.cursor === 'default' && Number(dd.rowsOpacity) < 1,
        `Change... disabled and looks it; the rows greyed (${JSON.stringify([dd.change, dd.look, dd.rowsOpacity])}) (orange2 6)`);
      check(TIP_DOWN_RE.test(dd.change.title), `its tooltip: "Ortoo is not running ..." (${JSON.stringify(dd.change.title)}) (setupdialog 2)`);
      await startOrtoo({ navigate: false });
      const cleared = await becomes(async () => { const d = await dialog(); return d.message === null && d.rows.length === 7 && !d.change.disabled; }, 15000);
      check(cleared, `Ortoo back: the error gone, Change... enabled (${JSON.stringify(await dialog())})`);
      await evalIn("document.getElementById('st-change').click(), true");
      await evalIn("document.getElementById('st-yes').click(), true");
      await becomes(async () => OPEN_RE.test((await dialog()).message || ''), 5000);
      await stopOrtoo();
      await sleep(2500);
      await startOrtoo({ navigate: false });
      const back = await becomes(async () => { const d = await dialog(); return d.message === null && !d.change.disabled; }, 15000);
      check(back, `after Yes, Ortoo back: Change... enabled, no "open in its own window" (${JSON.stringify((await dialog()).message)}, ${JSON.stringify((await dialog()).change)})`);
      await closeDialog();
      await startOrtoo();
    });

    await scenario('stopped-after-change', 'after Yes Ortoo stops: the plain "open in its own window (look in the taskbar)" stays, Change... disabled and looking it (orange2 6)', async () => {
      await openDialog();
      await evalIn("document.getElementById('st-change').click(), true");
      await evalIn("document.getElementById('st-yes').click(), true");
      check(await becomes(async () => OPEN_RE.test((await dialog()).message || ''), 5000), `Yes: the taskbar text (${JSON.stringify((await dialog()).message)})`);
      await stopOrtoo();
      await sleep(4500); // two polls fail
      const d = await dialog();
      check(OPEN_RE.test(d.message || '') && !d.error, `Ortoo stopped: the plain taskbar text stays, no error (${JSON.stringify(d.message)}, error ${d.error})`);
      check(d.change.disabled && Number(d.look.opacity) < 1 && d.look.cursor === 'default', `Change... disabled and looks it (${JSON.stringify([d.change, d.look])})`);
      check(TIP_LAUNCHED_RE.test(d.change.title), `its tooltip: "Station Setup is open ..." (${JSON.stringify(d.change.title)}) (setupdialog 2)`);
      const hover = await evalIn("[...document.styleSheets].flatMap((s) => { try { return [...s.cssRules]; } catch { return []; } }).filter((r) => r.selectorText && /\\.buttons button:hover/.test(r.selectorText)).map((r) => r.selectorText)");
      check(hover.length && hover.every((s) => /:not\(:disabled\)/.test(s)), `the dialog buttons' hover only when enabled (${JSON.stringify(hover)})`);
      await closeDialog();
      await startOrtoo();
    });

    await scenario('no-answer', 'Yes, and the POST gets no answer: the taskbar text, plain, Change... disabled; but when Ortoo answers again (a one-off network error, Ortoo still running) the dialog does not stay stuck: the text goes, Change... back (orange2 6, review 4)', async () => {
      await openDialog();
      await evalIn(`(() => { const f = window.fetch; window.__realFetch = f; window.fetch = (u, o) => (String(u).includes('/api/station-setup') ? Promise.reject(new TypeError('Failed to fetch')) : f(u, o)); return true; })()`);
      try {
        await evalIn("document.getElementById('st-change').click(), true");
        await evalIn("document.getElementById('st-yes').click(), true");
        await sleep(300);
        const d = await dialog();
        check(OPEN_RE.test(d.message || '') && !d.error && !/Failed to fetch/.test(d.message), `the taskbar text, no error (${JSON.stringify(d.message)}, error ${d.error})`);
        check(d.change.disabled, `Change... disabled (${JSON.stringify(d.change)})`);
        const back = await becomes(async () => { const x = await dialog(); return x.message === null && !x.change.disabled; }, 6000);
        check(back, `Ortoo still answers: the text gone, Change... enabled again (${JSON.stringify((await dialog()).message)}, ${JSON.stringify((await dialog()).change)}) (review 4)`);
      } finally {
        await evalIn('(window.fetch = window.__realFetch, true)');
        await closeDialog();
      }
    });

    await scenario('setup-click', '(p014 c) a click while Station Setup stops Ortoo: "Ortoo is stopping (Station Setup). Try again when it\'s back.", not "Failed to fetch"; without Change...: the generic text', async () => {
      await startOrtoo();
      await stopOrtoo();
      await becomes(() => evalIn('serverUp === false'), 8000);
      const g = await evalIn(API_ERR);
      check(Array.isArray(g) && g[0] === true && g[1] === T_NO_ANSWER, `Ortoo gone, no Change...: "${T_NO_ANSWER}", a TypeError (${JSON.stringify(g)})`);
      await startOrtoo();
      await openDialog();
      await evalIn("document.getElementById('st-change').click(), true");
      await evalIn("document.getElementById('st-yes').click(), true");
      await becomes(async () => OPEN_RE.test((await dialog()).message || ''), 5000);
      await closeDialog();
      await stopOrtoo();
      await becomes(() => evalIn('serverUp === false'), 8000);
      const s = await evalIn(API_ERR);
      check(Array.isArray(s) && s[0] === true && s[1] === T_SETUP_CLICK, `after Change... + Yes, Ortoo gone: "${T_SETUP_CLICK}", a TypeError, no "Failed to fetch" (${JSON.stringify(s)})`);
      await startOrtoo();
    });

    await scenario('setup-no', '(p014 d) after Change... + Yes, Ortoo gone and not back (Save + "Start Ortoo now?" No): the banner and the status bar say so, not "Reconnecting..."; Ortoo back: the page as before', async () => {
      await startOrtoo();
      await stopOrtoo();
      await becomes(() => evalIn('serverUp === false'), 8000);
      await sleep(1000);
      const plain = await evalIn(STATUS);
      check(/Reconnecting/.test(plain) && (await evalIn(BANNER)) === null, `a page that did not press Change...: still "Reconnecting...", no banner (${JSON.stringify(plain)})`);
      await startOrtoo();
      await openDialog();
      await evalIn("document.getElementById('st-change').click(), true");
      await evalIn("document.getElementById('st-yes').click(), true");
      await becomes(async () => OPEN_RE.test((await dialog()).message || ''), 5000);
      await closeDialog();
      await stopOrtoo();
      const shown = await becomes(async () => (await evalIn(BANNER)) === T_SETUP_STOPPED, 3000);
      await sleep(2500); // the event stream retries meanwhile: the text stays
      const banner = await evalIn(BANNER);
      const status = await evalIn(STATUS);
      check(shown && banner === T_SETUP_STOPPED, `the banner: "${T_SETUP_STOPPED}" (${JSON.stringify(banner)})`);
      check(status === T_SETUP_STOPPED && !/Reconnecting/.test(status), `the status bar says the same, no "Reconnecting" (${JSON.stringify(status)})`);
      await startOrtoo({ navigate: false });
      const back = await becomes(async () => (await evalIn('serverUp === true')) && (await evalIn(BANNER)) === null, 15000);
      const st2 = await evalIn(STATUS);
      check(back && !/Station Setup|Reconnecting/.test(st2), `Ortoo back: the banner gone, the page live, the normal status (${JSON.stringify(st2)})`);
      await stopOrtoo();
      await becomes(() => evalIn('serverUp === false'), 8000);
      await sleep(1000);
      const again = await evalIn(STATUS);
      check(/Reconnecting/.test(again) && (await evalIn(BANNER)) === null, `after that, Ortoo gone again without Change...: "Reconnecting...", no banner (${JSON.stringify(again)})`);
      await startOrtoo();
    });

    await scenario('setup-review', '(p014 c+d review) one fetch wrapper; Stop wins; the Station Setup text expires (60 s, the dialog again); the poll clears the banner', async () => {
      const src = (fs.readFileSync(path.join(REPO, 'public', 'app.js'), 'utf8')).split(/\r?\n/).filter((l) => !/^\s*\/\//.test(l)).join('\n');
      const raw = (src.match(/(^|[^\w.])fetch\(/g) || []).length;
      const wrap = /async function netFetch\(url, opts\) \{\n  try \{\n    return await fetch\(url, opts\);/.test(src);
      check(raw === 1 && wrap, `app.js: one fetch( call, inside netFetch() (${raw}, wrapper ${wrap})`);
      await startOrtoo();
      const order = await evalIn("(() => { setupStopped = true; setupAt = Date.now(); stopPhase = 'stopping'; const t = noAnswerText(); stopPhase = null; setupStopped = false; return t; })()");
      check(order === 'Ortoo is stopping... You can close this tab.', `Stop from this page wins over Station Setup (${JSON.stringify(order)})`);
      const yes = async () => {
        await openDialog();
        await evalIn("document.getElementById('st-change').click(), true");
        await evalIn("document.getElementById('st-yes').click(), true");
        await becomes(async () => OPEN_RE.test((await dialog()).message || ''), 5000);
        await closeDialog();
      };
      const plainOutage = async (what) => {
        await stopOrtoo();
        await becomes(() => evalIn('serverUp === false'), 8000);
        await sleep(1000);
        const st = await evalIn(STATUS); const bn = await evalIn(BANNER); const e = await evalIn(API_ERR);
        check(/Reconnecting/.test(st) && bn === null && Array.isArray(e) && e[1] === T_NO_ANSWER, `${what}: a later outage is plain (${JSON.stringify([st, bn, e])})`);
        await startOrtoo();
      };
      await yes();
      await evalIn('(setupAt = Date.now() - 61000, true)');
      await plainOutage('Setup never stopped Ortoo, 60 s on');
      await yes();
      await openDialog();
      await closeDialog();
      await plainOutage('Setup never stopped Ortoo, the dialog opened again meanwhile');
      // The dialog's poll finds Ortoo back before the event stream does: the banner goes too. The
      // dialog stays open from Yes on (opening it again while Ortoo answers would clear the flag).
      await openDialog();
      await evalIn("document.getElementById('st-change').click(), true");
      await evalIn("document.getElementById('st-yes').click(), true");
      await becomes(async () => OPEN_RE.test((await dialog()).message || ''), 5000);
      await stopOrtoo();
      const shown = await becomes(async () => (await evalIn(BANNER)) === T_SETUP_STOPPED, 3000);
      check(shown, `the dialog open, Ortoo gone after Yes: the banner (${JSON.stringify(await evalIn(BANNER))})`);
      await evalIn('(events.close(), events = null, true)');
      await sleep(2500); // one poll fails meanwhile (stationGone)
      await startOrtoo({ navigate: false });
      const cleared = await becomes(async () => (await evalIn(BANNER)) === null, 6000);
      check(cleared, `the poll finds Ortoo back first: the banner gone (${JSON.stringify(await evalIn(BANNER))})`);
      await closeDialog();
      await startOrtoo();
    });

    await scenario('load-error', 'Ortoo answers GET /api/station with an HTTP error: "Could not read the station: <reason>" (an error), not "Ortoo is not running"; gone once it answers again (review 5)', async () => {
      await openDialog();
      await evalIn(`(() => { const f = window.fetch; window.__realFetch = f; window.fetch = (u, o) => (/\\/api\\/station$/.test(String(u)) ? Promise.resolve(new Response(JSON.stringify({ error: 'disk on fire' }), { status: 500, headers: { 'Content-Type': 'application/json' } })) : f(u, o)); return true; })()`);
      try {
        const shown = await becomes(async () => /^Could not read the station: disk on fire/.test((await dialog()).message || ''), 5000);
        const d = await dialog();
        check(shown && d.error && !DOWN_RE.test(d.message || ''), `the reason, as an error (${JSON.stringify(d.message)}, error ${d.error})`);
      } finally {
        await evalIn('(window.fetch = window.__realFetch, true)');
      }
      const gone = await becomes(async () => { const x = await dialog(); return x.message === null && !x.change.disabled; }, 6000);
      check(gone, `answers again: the text gone, Change... enabled (${JSON.stringify((await dialog()).message)})`);
      await closeDialog();
    });

    await scenario('real', 'no stub: the real powershell.exe runs ORTOO_SETUP_PS1 (a recording script) with -StopFirst and ORTOO_SETTINGS, and outlives the server (review 3)', async () => {
      const rec = path.join(workdir, 'record.ps1');
      const recOut = path.join(workdir, 'record.json');
      const gone = path.join(workdir, 'server-gone.txt');
      const alive = path.join(workdir, 'alive-after.txt');
      for (const f of [recOut, gone, alive]) fs.rmSync(f, { force: true });
      fs.writeFileSync(rec, [
        'param([switch]$StopFirst)',
        `$o = [ordered]@{ stopFirst = [bool]$StopFirst; settings = $env:ORTOO_SETTINGS; pid = $PID; args = @($args) }`,
        `[IO.File]::WriteAllText('${recOut.replace(/'/g, "''")}', ($o | ConvertTo-Json -Compress))`,
        `$end = (Get-Date).AddSeconds(30)`,
        `while (-not (Test-Path -LiteralPath '${gone.replace(/'/g, "''")}') -and (Get-Date) -lt $end) { Start-Sleep -Milliseconds 200 }`,
        `[IO.File]::WriteAllText('${alive.replace(/'/g, "''")}', 'alive')`,
        '',
      ].join('\r\n'));
      await startOrtoo({ setupPs1: rec, stub: false });
      const r = await request('POST', '/api/station-setup', {});
      check(r.status === 202, `POST: 202 (${r.status} ${r.body})`);
      const got = await becomes(() => fs.existsSync(recOut), 15000);
      let o = {};
      try { o = JSON.parse(fs.readFileSync(recOut, 'utf8').replace(/^\uFEFF/, '')); } catch { /* none */ }
      check(got && o.stopFirst === true && (o.args || []).length === 0 && o.settings && path.resolve(o.settings) === path.resolve(settingsPath),
        `powershell.exe ran it: -StopFirst bound, no stray arguments, ORTOO_SETTINGS this settings.json (${JSON.stringify(o)})`);
      await stopOrtoo();   // the server that started it: killed
      fs.writeFileSync(gone, 'gone');
      const lived = await becomes(() => fs.existsSync(alive), 10000);
      check(lived, 'it outlived the server (wrote its marker after the server was killed)');
      await startOrtoo();
    });

    await scenario('digi', 'the Digipeater row: "on (<call>)" / "off" from station.json (or extraArgs\' own --digi) and run.json; a difference marked; no "digi" in run.json: unknown', async () => {
      const station = (o) => fs.writeFileSync(path.join(dataDir, 'station.json'), JSON.stringify({ version: 1, ...SAVED, cmdPort: MODEM, kissPort: DEAD_KISS, extraArgs: [], ...o }, null, 2));
      const row = async () => (await openDialog()).rows.find((r) => r.key === 'digi') || {};
      try {
        station({ digi: true });
        writeRun({ ...SAVED, digi: false });
        let r = await row();
        check(r.label === 'Digipeater' && r.saved === `on (${CALL})` && r.started === 'off' && r.changed === 'changed: Stop and Start Ortoo to use it', `ticked, started without: "on (${CALL})" / "off", marked (${JSON.stringify(r)})`);
        const api = await stationApi();
        check(api.saved && api.saved.digi === `on (${CALL})` && api.started && api.started.digi === 'off', `GET /api/station: saved.digi, started.digi (${JSON.stringify([api.saved && api.saved.digi, api.started && api.started.digi])})`);
        writeRun({ ...SAVED, digi: true, digiCall: CALL });
        r = await row();
        check(r.saved === `on (${CALL})` && r.started === `on (${CALL})` && !r.changed, `both on: not marked (${JSON.stringify(r)})`);
        writeRun({ ...SAVED, digi: true, digiCall: 'N3LO-7' });
        r = await row();
        check(r.started === 'on (N3LO-7)' && r.changed, `started with another call sign (changed since): marked (${JSON.stringify(r)})`);
        station({ digi: false, extraArgs: ['--digi', 'k1abc'] });
        writeRun({ ...SAVED, digi: true, digiCall: 'K1ABC' });
        r = await row();
        check(r.saved === 'on (K1ABC)' && r.started === 'on (K1ABC)' && !r.changed, `extraArgs' own --digi: "on (K1ABC)", not marked (${JSON.stringify(r)})`);
        station({});
        writeRun({ ...SAVED });
        r = await row();
        check(r.saved === 'off' && r.started === 'unknown' && !r.changed, `no "digi" anywhere (a run.json from before): "off" / "unknown", not marked (${JSON.stringify(r)})`);
        await closeDialog();
      } finally {
        writeStation();
        writeRun({ ...SAVED, ptt: 'rts:COM3' });
      }
    });

    await scenario('statusbar', 'the status bar\'s right end says "Digipeater: on" while the RUNNING modem was started with digi (run.json, its modem alive); "off" otherwise; never on the modem line (p018 round 2)', async () => {
      const status = () => evalIn("document.getElementById('st-flags').textContent + ' | ' + document.getElementById('status').textContent");
      const line = () => evalIn("document.getElementById('status').textContent");
      const tagged = async () => /^Digipeater: on \u00b7 /.test(await status()) && !/Digipeater/.test(await line());
      try {
        writeRun({ ...SAVED, digi: true, digiCall: CALL });
        const on = await becomes(tagged, 8000);
        const s = await stateOf();
        check(on && s.digi === CALL, `run.json "digi": true: "${await status()}", state.digi ${JSON.stringify(s.digi)}`);
        check(/Listening/.test(await line()) && !/Digipeater/.test(await line()), `the modem line as usual, no "Digipeater" on it ("${await line()}")`);
        // Station Setup ticked but the modem started without it: not a digipeater (yet).
        fs.writeFileSync(path.join(dataDir, 'station.json'), JSON.stringify({ version: 1, ...SAVED, cmdPort: MODEM, kissPort: DEAD_KISS, digi: true, extraArgs: [] }, null, 2));
        writeRun({ ...SAVED, digi: false });
        const off = await becomes(async () => /^Digipeater: off \u00b7 /.test(await status()), 8000);
        check(off && (await stateOf()).digi === null, `run.json "digi": false (station.json ticked since): "Digipeater: off" ("${await status()}")`);
        writeRun({ ...SAVED, digi: true, digiCall: CALL }, 999999);
        await sleep(5000);
        check(/^Digipeater: off \u00b7 /.test(await status()), `run.json's modem not running: "Digipeater: off" ("${await status()}")`);
      } finally {
        writeStation();
        writeRun({ ...SAVED, ptt: 'rts:COM3' });
      }
    });

    await scenario('default','without ORTOO_SETUP_PS1: <repo>\\bin\\ortoo-setup.ps1 (the dev layout), handed to the stub', async () => {
      await startOrtoo({ setupPs1: null });
      const api = await stationApi();
      check(api.change && api.change.ok === true, `Change possible (${JSON.stringify(api.change)})`);
      const before = stubCalls().length;
      const r = await request('POST', '/api/station-setup', {});
      check(r.status === 202, `POST: 202 (${r.status} ${r.body})`);
      await becomes(() => stubCalls().length === before + 1, 5000);
      const argv = (stubCalls()[before] || {}).argv || [];
      check(path.resolve(argv[argv.indexOf('-File') + 1] || '') === path.join(REPO, 'bin', 'ortoo-setup.ps1'), `the repo's bin\\ortoo-setup.ps1 (${JSON.stringify(argv)})`);
    });
  } catch (err) {
    out(`setup failed: ${err.stack || err.message}`);
    results.push({ name: 'setup', title: err.message, ok: false });
  } finally {
    try { ws && ws.close(); } catch { /* closed */ }
    if (edge) { const { left } = await edge.close(); if (left.length) out(`Edge processes still running: ${left.join(', ')}`); }
    await stopOrtoo();
    if (fv) for (const s of fv.servers) s.close();
  }
  out('=== summary');
  for (const r of results) out(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}: ${r.title}`);
  const failed = results.filter((r) => !r.ok).length;
  out(failed ? `${failed} of ${results.length} FAILED` : `all ${results.length} passed`);
  process.exit(failed ? 1 : 0);
})();
