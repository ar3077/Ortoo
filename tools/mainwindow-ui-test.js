// mainwindow-ui-test.js - Ortoo's main window (p018): its own window and the
// "Open Ortoo in" setting (step 1), in Ortoo's own page (headless Edge).
//
//   node tools/mainwindow-ui-test.js [workdir] [--only a,b]
//
// One Ortoo (HTTP 3381, no modem: scratch ports only, CDP 9221).
// ORTOO_P018_SHOTS=<folder>: screenshots at 900x600, 1280x720 and 1440x900.
//
//   openin       Settings > Chat Setup: "Open Ortoo in: its own window / my browser", its own
//                window when settings.json has none; saved as settings.openIn; a bad value refused
//   window-line  opened in its own window (/?window=app, as Start opens it): one information line
//                "Closing this window does not stop Ortoo: the station stays on the air. Use Stop
//                Ortoo."; the address loses ?window=app, so a reload adds none; the plain address none
//   stillbox-setting Chat Setup: "When the last Ortoo window closes, ask what to do", ticked when
//                settings.json has none; unticked: stillRunningBox false (as the box's "Don't show
//                this again"); ticked again: true
//   (p018 step 2: the top bar, the toolbar, Clear in the chat header, the status bar)
//   topbar       in order: "Ortoo" + its version (/api/about), Settings, Help, the clock, the call,
//                Stop Ortoo; no File menu; Help's dropdown inside the window
//   clock        "HH:MM UTC · HH:MM local", for the time given and for now
//   toolbar      in order: the link button (Connect), CQ, Broadcast, Send File, Winlink, Heard, and
//                Deliveries at the right end (this step only); no Stop, no Clear in either bar
//   clear        Clear in the chat header asks first; the box follows Save log file (off: the lines
//                are gone; on: they stay in today's log file, <Received>\Logs); Cancel and Esc keep
//                the lines; Clear empties the messages
//   statusbar    in order: the modem dot and line, BUSY, TX, Narrow/Wide (station.json), and
//                "Digipeater: on|off · Relay files: on|off · Relay broadcasts: on|off" at the right
//                end; BUSY and TX follow the modem; the transfer bar, S/N, relay queue still there
//   fits         900x600, 1280x720 and 1280x650, Font Size 14 and 20: every bar item inside the
//                window, no sideways scroll, the message box shown, the messages at least 6 lines
//   shots        (with ORTOO_P018_SHOTS) the window, Chat Setup and the Clear box at the three sizes

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { launchEdge } = require('./edge');

const REPO = path.join(__dirname, '..');
const CDP = 9221;
const HTTP = 3381;
const args = process.argv.slice(2);
const onlyAt = args.indexOf('--only');
const only = onlyAt >= 0 ? args.splice(onlyAt, 2)[1].split(',') : null;
const workdir = args[0] || fs.mkdtempSync(path.join(os.tmpdir(), 'ortoo-mainwindow-ui-test-'));
fs.mkdirSync(workdir, { recursive: true });
const SHOTS = process.env.ORTOO_P018_SHOTS || '';
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
const t0 = Date.now();
const out = (...p) => console.log(`[${String(((Date.now() - t0) / 1000).toFixed(1)).padStart(5)} s]`, ...p);

const WINDOW_LINE = 'Closing this window does not stop Ortoo: the station stays on the air. Use Stop Ortoo.';

const results = [];
let checks;
const check = (ok, what) => { checks.push({ ok: !!ok, what }); out(`   ${ok ? 'ok  ' : 'FAIL'} ${what}`); };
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
const VIEW = (width, height) => send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
async function shot(name) {
  if (!SHOTS) return;
  const r = await send('Page.captureScreenshot', { format: 'png' });
  fs.mkdirSync(SHOTS, { recursive: true });
  fs.writeFileSync(path.join(SHOTS, `${name}.png`), Buffer.from(r.data, 'base64'));
}
async function load(url) {
  await send('Page.navigate', { url });
  await waitFor(() => evalIn("typeof renderState === 'function' && serverUp === true"), 20000, 'page');
}

const dir = path.join(workdir, 'station');
const settingsPath = path.join(dir, 'settings.json');
const readSettings = () => JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
let ortoo;
function startOrtoo() {
  fs.mkdirSync(path.join(dir, 'files'), { recursive: true });
  fs.writeFileSync(settingsPath, JSON.stringify({
    callsign: 'N3LO', varaHost: '127.0.0.1', varaCmdPort: 9235, varaDataPort: 9236,
    httpPort: HTTP, listen: true, modem: 'auto', saveLog: false, downloadDir: path.join(dir, 'files'),
    kissHost: '127.0.0.1', kissPort: 9237,
  }, null, 2));
  // (step 2) the station's mode, for the status bar's Narrow/Wide
  fs.writeFileSync(path.join(dir, 'station.json'), JSON.stringify({ callsign: 'N3LO', mode: 'wide', txDelay: 0.25 }, null, 2));
  const o = fs.openSync(path.join(dir, 'server.out'), 'a');
  ortoo = spawn(process.execPath, [path.join(REPO, 'server.js')], { env: { ...process.env, ORTOO_SETTINGS: settingsPath, PORT: String(HTTP) }, stdio: ['ignore', o, o], windowsHide: true });
}
async function stopOrtoo() {
  if (!ortoo) return;
  const p = ortoo;
  ortoo = null;
  const gone = new Promise((r) => p.once('exit', r));
  p.kill();
  await gone;
}
const apiState = async () => (await (await fetch(`http://127.0.0.1:${HTTP}/api/state`)).json()).state;
const postSettings = async (body) => {
  const r = await fetch(`http://127.0.0.1:${HTTP}/api/settings`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return r.status;
};
// The information lines on screen with exactly this text.
const linesWith = (text) => evalIn(`[...document.querySelectorAll('#screen > *')].filter((e) => e.textContent.includes(${JSON.stringify(text)})).length`);
// Chat Setup's "Open Ortoo in" as the page shows it.
const OPENIN = `(() => {
  const f = document.getElementById('form-settings');
  const r = [...f.querySelectorAll('input[name="openIn"]')];
  const box = f.querySelector('#openin-box');
  return {
    values: r.map((x) => x.value), checked: (r.find((x) => x.checked) || {}).value || null,
    text: box ? box.textContent.replace(/\\s+/g, ' ').trim() : '', shown: !!box && box.offsetParent !== null,
  };
})()`;

let edge;
(async () => {
  out(`workdir ${workdir}`);
  try {
    startOrtoo();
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
    await VIEW(1280, 720);
    await waitFor(async () => !!(await apiState()), 20000, 'Ortoo');
    await load(`http://127.0.0.1:${HTTP}/`);

    await scenario('openin', 'Chat Setup: Open Ortoo in: its own window / my browser; own window when not set; saved; a bad value refused', async () => {
      check(!('openIn' in readSettings()), 'settings.json has no openIn (an existing install)');
      await evalIn('openChatSetup(), true');
      let m = await evalIn(OPENIN);
      check(m.shown && /^Open Ortoo in: its own window my browser Used the next time Start Ortoo opens Ortoo\.$/.test(m.text), `shown: "${m.text}"`);
      check(JSON.stringify(m.values) === JSON.stringify(['window', 'browser']), `two choices, window and browser (${JSON.stringify(m.values)})`);
      check(m.checked === 'window', `its own window when settings.json has none (${m.checked})`);
      // (the tick box of stillbox-setting, before any Save writes it)
      check(!('stillRunningBox' in readSettings()) && (await evalIn(`document.querySelector('#form-settings input[name="stillRunningBox"]').checked`)) === true,
        'settings.json has no stillRunningBox: "When the last Ortoo window closes, ask what to do" ticked');
      await evalIn(`(() => { document.querySelector('#form-settings input[name="openIn"][value="browser"]').checked = true; document.getElementById('form-settings').requestSubmit(); return true; })()`);
      check(await becomes(() => readSettings().openIn === 'browser', 3000), `Save: settings.json openIn "browser" (${readSettings().openIn})`);
      check(await becomes(() => evalIn("!document.getElementById('dlg-settings').open && settings.openIn === 'browser'"), 2000), 'the dialog closed, the page has it');
      await evalIn('openChatSetup(), true');
      m = await evalIn(OPENIN);
      check(m.checked === 'browser', `opened again: my browser (${m.checked})`);
      await evalIn("document.getElementById('dlg-settings').close(), true");
      check((await postSettings({ openIn: 'tab' })) === 400 && readSettings().openIn === 'browser', 'a bad value: 400, nothing changed');
      check((await postSettings({ openIn: 'window' })) === 200 && readSettings().openIn === 'window', 'POST openIn "window": saved');
    });

    await scenario('window-line', 'its own window (/?window=app): one information line; the address loses ?window=app; a reload or the plain address adds none', async () => {
      const before = await linesWith(WINDOW_LINE);
      check(before === 0, `none on the plain page (${before})`);
      await load(`http://127.0.0.1:${HTTP}/?window=app`);
      check(await becomes(async () => (await linesWith(WINDOW_LINE)) === 1, 3000), `one line: "${WINDOW_LINE}" (${await linesWith(WINDOW_LINE)})`);
      const exact = await evalIn(`[...document.querySelectorAll('#screen > *')].some((e) => e.classList.contains('sys') && e.textContent.trim().endsWith(${JSON.stringify(WINDOW_LINE)}))`);
      check(exact, 'an information (sys) line, that text at its end');
      check((await evalIn('location.search')) === '' && (await evalIn('location.pathname')) === '/', `the address is plain again (${await evalIn('location.href')})`);
      await send('Page.reload');
      await sleep(300);
      await waitFor(() => evalIn("typeof renderState === 'function' && serverUp === true"), 20000, 'page');
      await sleep(800);
      check((await linesWith(WINDOW_LINE)) === 1, `after a reload: still one (${await linesWith(WINDOW_LINE)})`);
      await load(`http://127.0.0.1:${HTTP}/`);
      await sleep(800);
      check((await linesWith(WINDOW_LINE)) === 1, `the plain address: still one (${await linesWith(WINDOW_LINE)})`);
      await load(`http://127.0.0.1:${HTTP}/?window=app`);
      check(await becomes(async () => (await linesWith(WINDOW_LINE)) === 2, 3000), `opened in its own window again (another Start): one more (${await linesWith(WINDOW_LINE)})`);
    });

    await scenario('stillbox-setting', 'Chat Setup: "When the last Ortoo window closes, ask what to do": ticked when not set; saved both ways', async () => {
      // (not set: ticked, checked in openin before its Save writes both)
      const BOX = `(() => { const i = document.querySelector('#form-settings input[name="stillRunningBox"]'); return i ? { checked: i.checked, type: i.type, label: i.closest('label').textContent.replace(/\\s+/g, ' ').trim(), shown: i.offsetParent !== null } : null; })()`;
      await evalIn('openChatSetup(), true');
      let b = await evalIn(BOX);
      check(b && b.shown && b.type === 'checkbox' && b.label === 'When the last Ortoo window closes, ask what to do', `shown: ${JSON.stringify(b)}`);
      check(b && b.checked, `ticked (settings.json: ${readSettings().stillRunningBox})`);
      await evalIn(`(() => { document.querySelector('#form-settings input[name="stillRunningBox"]').checked = false; document.getElementById('form-settings').requestSubmit(); return true; })()`);
      check(await becomes(() => readSettings().stillRunningBox === false, 3000), `unticked, Save: stillRunningBox false (${readSettings().stillRunningBox})`);
      await becomes(() => evalIn("!document.getElementById('dlg-settings').open"), 2000);
      await evalIn('openChatSetup(), true');
      b = await evalIn(BOX);
      check(b && !b.checked, 'opened again: unticked');
      await evalIn(`(() => { document.querySelector('#form-settings input[name="stillRunningBox"]').checked = true; document.getElementById('form-settings').requestSubmit(); return true; })()`);
      check(await becomes(() => readSettings().stillRunningBox === true, 3000), `ticked again: true (${readSettings().stillRunningBox})`);
      await becomes(() => evalIn("!document.getElementById('dlg-settings').open"), 2000);
      check((await postSettings({ stillRunningBox: 'yes' })) === 400, 'not a true/false: 400');
    });

    // ---- (p018 step 2) the top bar, the toolbar, Clear, the status bar ----
    // The visible children of a bar, each by its id (a menu wrapper: its button's).
    const barIds = (sel) => evalIn(`[...document.querySelectorAll(${JSON.stringify(sel)} + ' > *')].filter((k) => k.offsetParent !== null && !k.classList.contains('spacer')).map((k) => k.id || (k.querySelector('button') || {}).id || k.className)`);

    await scenario('topbar', 'the top bar: Ortoo + version, Settings, Help, the clock, the call, Stop Ortoo; no File menu', async () => {
      const about = await (await fetch(`http://127.0.0.1:${HTTP}/api/about`)).json();
      check(await becomes(async () => (await evalIn("(document.getElementById('app-version') || {}).textContent || ''")) === about.version, 4000),
        `the version beside "Ortoo": "${await evalIn("(document.getElementById('app-version') || {}).textContent || ''")}" (/api/about ${about.version})`);
      const brand = await evalIn("(() => { const b = document.getElementById('brand'); return b ? b.textContent.replace(/\\s+/g, ' ').trim() : null; })()");
      check(brand === `Ortoo ${about.version}`, `brand "${brand}"`);
      const ids = await barIds('.topbar');
      check(JSON.stringify(ids) === JSON.stringify(['brand', 'm-settings', 'm-help', 'clock', 'mycall', 'm-stop-ortoo']), `in order: ${ids.join(', ')}`);
      const file = await evalIn("[...document.querySelectorAll('.topbar button, .toolbar button')].filter((b) => /^File\\b/.test(b.textContent.trim())).length");
      check(file === 0, `no File menu (${file})`);
      // Help's dropdown opens inside the window, under Help.
      await evalIn("document.getElementById('m-help').click(), true");
      const d = await evalIn("(() => { const r = document.getElementById('help-menu').getBoundingClientRect(); const h = document.getElementById('m-help').getBoundingClientRect(); return { l: r.left, r: r.right, hl: h.left, open: !document.getElementById('help-menu').hidden, w: innerWidth }; })()");
      check(d.open && d.l >= 0 && d.r <= d.w && Math.abs(d.l - d.hl) <= 12, `Help's dropdown under Help, inside the window (${JSON.stringify(d)})`);
      await evalIn('closeMenus(), true');
    });

    await scenario('clock', 'the clock: "HH:MM UTC · HH:MM local"', async () => {
      const t = Date.UTC(2026, 11, 25, 22, 9, 30);
      const d = new Date(t);
      const pad = (n) => String(n).padStart(2, '0');
      const want = `22:09 UTC · ${pad(d.getHours())}:${pad(d.getMinutes())} local`;
      const got = await evalIn(`(typeof renderClock === 'function' && (renderClock(new Date(${t})), document.getElementById('clock').textContent)) || ''`);
      check(got === want, `for 22:09:30 UTC: "${got}" (want "${want}")`);
      await evalIn('renderClock(new Date()), true');
      const now = await evalIn("document.getElementById('clock').textContent");
      const n = new Date();
      const ok = [0, -60000].some((dt) => { const x = new Date(n.getTime() + dt); return now === `${pad(x.getUTCHours())}:${pad(x.getUTCMinutes())} UTC · ${pad(x.getHours())}:${pad(x.getMinutes())} local`; });
      check(ok, `now: "${now}"`);
      const title = await evalIn("document.getElementById('clock').title");
      check(/UTC/.test(title) && /local/i.test(title), `its tooltip: "${title}"`);
    });

    await scenario('toolbar', 'the toolbar: Connect, CQ, Broadcast, Send File, Winlink, Heard; no Deliveries button (p018 step 3), no Stop, no Clear', async () => {
      const ids = await barIds('.toolbar');
      check(JSON.stringify(ids) === JSON.stringify(['m-connect', 'm-cq', 'm-broadcast', 'm-sendfile', 'm-pat', 'm-heard']), `in order: ${ids.join(', ')}`);
      const labels = await evalIn("[...document.querySelectorAll('.toolbar > button')].filter((b) => b.offsetParent !== null).map((b) => b.innerText.trim())");
      check(JSON.stringify(labels) === JSON.stringify(['Connect', 'CQ', 'Broadcast', 'Send File', 'Winlink', 'Heard']), `labels: ${labels.join(' | ')}`);
      check(await evalIn("!document.getElementById('m-deliveries')"), 'no Deliveries button: the panel folds itself (p018 step 3)');
      const stops = await evalIn("[...document.querySelectorAll('.topbar button, .toolbar button')].filter((b) => b.offsetParent !== null && b.textContent.trim() === 'Stop').length");
      check(stops === 0 && !(await evalIn("!!document.getElementById('m-stop')")), `no general Stop button (${stops})`);
      check(await evalIn("!document.querySelector('.topbar #m-clear, .toolbar #m-clear')"), 'Clear is in neither bar');
      check(await evalIn("document.getElementById('m-pat').getAttribute('role') !== 'menuitem' && document.getElementById('m-connect').type === 'button'"), 'toolbar buttons are plain buttons (no menuitem role)');
    });

    await scenario('clear', 'Clear in the chat header: asks first, the box follows Save log file; Cancel and Esc keep the lines; Clear empties them', async () => {
      const head = await evalIn("(() => { const b = document.getElementById('m-clear'); const h = b && b.closest('.chat-head'); return { inHead: !!h, text: b ? b.textContent.trim() : null, title: h ? (h.querySelector('.chat-title') || {}).textContent : null, aboveScreen: !!h && h.getBoundingClientRect().bottom <= document.getElementById('screen').getBoundingClientRect().top + 1 }; })()");
      check(head.inHead && head.text === 'Clear' && head.aboveScreen, `Clear in the chat header, above the messages (${JSON.stringify(head)})`);
      await fetch(`http://127.0.0.1:${HTTP}/api/own-window`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }); // a line to clear
      const lines = () => evalIn("document.querySelectorAll('#screen > *').length");
      await becomes(async () => (await lines()) > 0, 3000);
      const n0 = await lines();
      check(n0 > 0, `lines on screen (${n0})`);
      const BOX = "(() => { const d = document.getElementById('dlg-clear'); return d ? { open: d.open, text: (document.getElementById('clear-text') || {}).textContent, focus: document.activeElement && document.activeElement.id, buttons: [...d.querySelectorAll('.buttons button')].map((b) => b.textContent.trim()) } : null; })()";
      // Save log file off (this station's settings.json)
      await evalIn("document.getElementById('m-clear').click(), true");
      let b = await evalIn(BOX);
      const OFF = 'Clear the messages on screen, in every Ortoo window? Save log file is off: they will be gone. Deliveries and files are not changed.';
      check(b && b.open && b.text === OFF, `Save log file off: "${b && b.text}"`);
      check(b && JSON.stringify(b.buttons) === JSON.stringify(['Cancel', 'Clear']) && b.focus === 'clear-no', `buttons Cancel, Clear; the focus on Cancel (${JSON.stringify(b)})`);
      await evalIn("document.getElementById('clear-no').click(), true");
      await sleep(400);
      check(!(await evalIn(BOX)).open && (await lines()) === n0, `Cancel: closed, the lines kept (${await lines()})`);
      // Save log file on: they stay in today's log file
      check((await postSettings({ saveLog: true })) === 200, 'Save log file on');
      await becomes(() => evalIn('settings.saveLog === true'), 2000);
      // Switching the log on writes its header lines on screen too (server.js writeLogHeader): count again.
      await sleep(500);
      const n1 = await lines();
      await evalIn("document.getElementById('m-clear').click(), true");
      b = await evalIn(BOX);
      const ON = `Clear the messages on screen, in every Ortoo window? They stay in today's log file (${path.join(dir, 'files')}\\Logs). Deliveries and files are not changed.`;
      check(b && b.open && b.text === ON, `Save log file on: "${b && b.text}"`);
      await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
      await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
      await sleep(400);
      check(!(await evalIn(BOX)).open && (await lines()) === n1, `Esc: closed, the lines kept (${await lines()} of ${n1})`);
      await evalIn("document.getElementById('m-clear').click(), true");
      await evalIn("document.getElementById('clear-yes').click(), true");
      check(await becomes(async () => (await lines()) === 0, 3000) && !(await evalIn(BOX)).open, `Clear: the messages emptied (${await lines()})`);
      await postSettings({ saveLog: false });
    });

    await scenario('statusbar', 'the status bar: modem dot and line, BUSY, TX, Narrow/Wide, Digipeater / Relay files / Relay broadcasts', async () => {
      const ids = await barIds('.statusbar');
      const want = ['st-modem', 'st-busy', 'st-tx', 'st-mode', 'st-flags'];
      check(want.every((x) => ids.includes(x)) && JSON.stringify(ids.filter((x) => want.includes(x))) === JSON.stringify(want), `in order: ${ids.join(', ')}`);
      check(ids[ids.length - 1] === 'st-flags', `the flags at the right end (${ids[ids.length - 1]})`);
      const parts = await evalIn("['dot-tcp', 'status', 'transfer', 'transfer-stop', 'snr', 'relayq', 'buffer'].filter((x) => !document.querySelector('.statusbar #' + x))");
      check(parts.length === 0, `the modem dot, the line, the transfer bar and its Stop, S/N, relay queue, buffer still in it (missing: ${parts.join(', ') || 'none'})`);
      check(await evalIn("document.getElementById('st-modem').contains(document.getElementById('dot-tcp')) && document.getElementById('st-modem').contains(document.getElementById('status'))"), 'the modem dot leads the modem line');
      // The page's own state, set and read in one go (the server's events cannot come between).
      const look = (patch) => evalIn(`(() => {
        const was = state; const wasUp = serverUp;
        state = { ...state, vara: 'online', ...${JSON.stringify(patch)} }; serverUp = true; renderState();
        const t = (id) => (document.getElementById(id) || {}).textContent;
        const c = (id) => (document.getElementById(id) || {}).className;
        const r = { busy: c('dot-busy'), busyText: t('st-busy').trim(), tx: c('dot-rxtx'), txText: t('lbl-rxtx'), mode: t('st-mode'), modeShown: !document.getElementById('st-mode').hidden, flags: t('st-flags') };
        state = was; serverUp = wasUp; renderState();
        return r;
      })()`);
      let s = await look({ busy: false, ptt: false, digi: null });
      check(s.busy === 'dot' && s.busyText === 'BUSY' && s.tx === 'dot' && s.txText === 'TX', `idle: BUSY and TX dots off (${JSON.stringify(s)})`);
      s = await look({ busy: true, ptt: false });
      check(s.busy === 'dot busy' && s.tx === 'dot', `channel busy: BUSY on, TX off (${s.busy}, ${s.tx})`);
      s = await look({ busy: true, ptt: true });
      check(s.tx === 'dot tx' && s.txText === 'TX', `transmitting: TX on (${s.tx}, ${s.txText})`);
      s = await look({ busy: true, ptt: true, vara: 'offline' }); // the last state the modem gave: not shown once it is offline
      check(s.busy === 'dot' && s.tx === 'dot', `modem offline: both off, even with busy and PTT left on (${s.busy}, ${s.tx})`);
      check(await becomes(async () => (await look({})).mode === 'Wide', 4000), `station.json mode wide: "Wide" (${(await look({})).mode})`);
      s = await look({ digi: null });
      check(s.flags === 'Digipeater: off · Relay files: on · Relay broadcasts: on', `flags, digipeater off: "${s.flags}"`);
      check((await postSettings({ relayFiles: false })) === 200, 'Relay files off');
      await becomes(() => evalIn('settings.relayFiles === false'), 2000);
      s = await look({ digi: 'N3LO-7' });
      check(s.flags === 'Digipeater: on · Relay files: off · Relay broadcasts: on', `flags, the modem a digipeater, Relay files off: "${s.flags}"`);
      await postSettings({ relayFiles: true });
      await becomes(() => evalIn('settings.relayFiles !== false'), 2000);
      // (review) repeating for other stations: the flag says so (the modem line may be cut short)
      s = await look({ digi: 'N3LO-7', digiActive: { since: Date.now() - 5000, repeats: 2 } });
      check(s.flags === 'Digipeater: repeating now · Relay files: on · Relay broadcasts: on', `flags while repeating: "${s.flags}"`);
      // (review) the modem offline: the digipeater is not known to be on
      s = await look({ digi: 'N3LO-7', vara: 'offline' });
      check(s.flags.startsWith('Digipeater: off · '), `flags, the modem offline: "${s.flags}"`);
      // (review) Narrow, and the running modem's mode (run.json) before the saved one (station.json)
      const stationJson = path.join(dir, 'station.json');
      const runJson = path.join(dir, 'run.json');
      const modeNow = async () => { await evalIn('loadStationMode().then(() => true)'); return (await look({})).mode; };
      fs.writeFileSync(stationJson, JSON.stringify({ callsign: 'N3LO', mode: 'narrow', txDelay: 0.25 }, null, 2));
      check((await modeNow()) === 'Narrow', `station.json mode narrow: "${(await look({})).mode}"`);
      fs.writeFileSync(runJson, JSON.stringify({ modem: { pid: process.pid }, station: { callsign: 'N3LO', mode: 'wide', txDelay: 0.25 } }, null, 2));
      check((await modeNow()) === 'Wide', `the running modem wide (run.json), saved narrow: "${(await look({})).mode}"`);
      fs.rmSync(runJson, { force: true });
      fs.writeFileSync(stationJson, JSON.stringify({ callsign: 'N3LO', mode: 'wide', txDelay: 0.25 }, null, 2));
      check((await modeNow()) === 'Wide', 'back to the saved wide');
    });

    await scenario('fits', 'fits at 900x600, 1280x720 and 1280x650, Font Size 14 and 20, Deliveries expanded and collapsed: the bars inside, no sideways scroll, the message box, 6 lines', async () => {
      for (const [w, h] of [[900, 600], [1280, 720], [1280, 650]]) {
        for (const [size, open] of [[14, true], [20, true], [14, false], [20, false]]) {
          await VIEW(w, h);
          await evalIn(`(() => { settings.fontSize = ${size}; settings.showDeliveries = ${open}; applyDisplay(); applyDeliveriesLayout(); return true; })()`);
          await sleep(250);
          const m = await evalIn(`(() => {
            const out = [];
            for (const sel of ['.topbar', '.toolbar', '.chat-head', '.statusbar', '.dl-head']) {
              const bar = document.querySelector(sel);
              if (!bar) { out.push(sel + ' missing'); continue; }
              for (const k of bar.querySelectorAll('button, span, .menu')) {
                if (k.offsetParent === null || k.closest('.dropdown')) continue;
                const r = k.getBoundingClientRect();
                if (r.width && (r.left < 0 || r.right > innerWidth + 0.5 || r.top < 0 || r.bottom > innerHeight + 0.5)) out.push(sel + ' ' + (k.id || k.className || k.textContent.trim().slice(0, 12)));
              }
            }
            const msg = document.getElementById('message').getBoundingClientRect();
            const scr = document.getElementById('screen');
            const lh = parseFloat(getComputedStyle(scr).lineHeight) || parseFloat(getComputedStyle(scr).fontSize) * 1.4;
            return { out, scrollW: document.documentElement.scrollWidth, scrollH: document.documentElement.scrollHeight, msg: [msg.top, msg.bottom, msg.height], lines: Math.floor(scr.clientHeight / lh) };
          })()`);
          const tag = `${w}x${h}, font ${size}, Deliveries ${open ? 'expanded' : 'collapsed'}`;
          check(m.out.length === 0 && m.scrollW <= w, `${tag}: every bar item inside, page ${m.scrollW} px wide (${m.out.join(', ') || 'all inside'})`);
          check(m.msg[2] > 0 && m.msg[0] >= 0 && m.msg[1] <= h + 0.5 && m.scrollH <= h, `${tag}: the message box shown (${m.msg.map(Math.round).join(', ')}), page ${m.scrollH} px high`);
          check(m.lines >= 6, `${tag}: the messages ${m.lines} lines`);
          // (review) busy: a file going out with a long name, S/N, the relay queue, bytes queued
          const b = await evalIn(`(() => {
            const was = state; const wasUp = serverUp;
            state = { ...state, vara: 'online', session: 'connected', peer: 'W6ABC', digi: 'N3LO-7', buffer: 120,
              snr: { rx: 18.5, tx: 12.0 }, route: ['K1ABC'], relayQueue: 3,
              transfer: { direction: 'tx', name: 'a-really-long-file-name-for-the-status-bar-2026-12-25-' + 'x'.repeat(90) + '.json', size: 900000, done: 300000 } };
            serverUp = true; renderState();
            const out = [];
            for (const k of document.querySelectorAll('.statusbar button, .statusbar span')) {
              if (k.offsetParent === null) continue;
              const r = k.getBoundingClientRect();
              if (r.width && (r.left < 0 || r.right > innerWidth + 0.5)) out.push(k.id || k.className || k.textContent.trim().slice(0, 12));
            }
            const stop = document.getElementById('transfer-stop');
            const res = { out, scrollW: document.documentElement.scrollWidth, stopShown: !stop.hidden && stop.getBoundingClientRect().width > 0 };
            state = was; serverUp = wasUp; renderState();
            return res;
          })()`);
          check(b.out.length === 0 && b.scrollW <= w, `${tag}, sending a file (S/N, relay queue): the status bar inside, page ${b.scrollW} px wide (${b.out.join(', ') || 'all inside'})`);
        }
      }
      await evalIn('(() => { settings.fontSize = 14; settings.showDeliveries = true; applyDisplay(); applyDeliveriesLayout(); return true; })()');
      await VIEW(1280, 720);
    });

    // ---- (p018 step 3) the panels: chat | splitter | Deliveries; the shared splitter; the strip; narrow ----
    const R = (id) => evalIn(`(() => { const e = document.getElementById(${JSON.stringify(id)}); if (!e || e.offsetParent === null) return null; const r = e.getBoundingClientRect(); return { l: r.left, r: r.right, t: r.top, b: r.bottom, w: r.width, h: r.height }; })()`);
    const chatLines = () => evalIn("(() => { const s = document.getElementById('screen'); const lh = parseFloat(getComputedStyle(s).lineHeight) || parseFloat(getComputedStyle(s).fontSize) * 1.4; return Math.floor(s.clientHeight / lh); })()");
    const mouse = async (type, x, y) => send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 });
    const drag = async (id, dx, dy) => {
      const s = await R(id);
      const x = s.l + s.w / 2; const y = s.t + s.h / 2;
      await mouse('mousePressed', x, y);
      for (let i = 1; i <= 5; i++) await mouse('mouseMoved', x + (dx * i) / 5, y + (dy * i) / 5);
      await mouse('mouseReleased', x + dx, y + dy);
      await sleep(300);
    };
    const key = async (k) => {
      const code = { ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40 }[k];
      await send('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code: k, windowsVirtualKeyCode: code });
      await send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code: k, windowsVirtualKeyCode: code });
      await sleep(150);
    };
    const near = (a, b, d) => Math.abs(a - b) <= d;
    const reloadPage = async () => { await send('Page.reload'); await sleep(300); await waitFor(() => evalIn("typeof renderState === 'function' && serverUp === true"), 20000, 'page'); await sleep(400); };

    await scenario('panels', 'the window as a grid: the chat (with its header) on the left, the splitter, Deliveries on the right at deliveriesWidthPct', async () => {
      await VIEW(1280, 720);
      check((await postSettings({ showDeliveries: true, deliveriesWidthPct: 35 })) === 200, 'Deliveries expanded, 35 %');
      await becomes(() => evalIn('settings.deliveriesWidthPct === 35 && settings.showDeliveries === true'), 2000);
      await sleep(200);
      check((await evalIn("getComputedStyle(document.querySelector('.workarea')).display")) === 'grid', 'the work area is a grid');
      const c = await R('screen'); const s = await R('dl-splitter'); const d = await R('deliveries');
      check(c && s && d && c.r <= s.l + 0.5 && s.r <= d.l + 0.5, `chat | splitter | Deliveries, left to right (${JSON.stringify({ c, s, d })})`);
      check(d && near(d.w, 1280 * 0.35, 3), `Deliveries 35 % of the window (${d && Math.round(d.w)} px)`);
      check(d && near(d.r, 1280, 1) && c && c.l <= 1, 'they fill the width');
    });

    await scenario('splitter-mouse', 'the splitter, by mouse: Deliveries follows; the size is saved as % of the window; kept after a reload', async () => {
      await VIEW(1280, 720);
      const w0 = (await R('deliveries')).w;
      await drag('dl-splitter', -100, 0);
      const w1 = (await R('deliveries')).w;
      check(near(w1, w0 + 100, 4), `dragged 100 px left: ${Math.round(w0)} -> ${Math.round(w1)} px`);
      const want = Math.round((w1 / 1280) * 1000) / 10;
      check(await becomes(() => near(readSettings().deliveriesWidthPct, want, 0.3), 3000), `settings.json deliveriesWidthPct ${readSettings().deliveriesWidthPct} (about ${want})`);
      await reloadPage();
      const w2 = (await R('deliveries')).w;
      check(near(w2, w1, 4), `after a reload: ${Math.round(w2)} px`);
    });

    await scenario('splitter-keys', 'the splitter, by keyboard: a focusable separator; arrow keys move it 20 px a press; saved', async () => {
      await VIEW(1280, 720);
      const a = await evalIn("(() => { const s = document.getElementById('dl-splitter'); return { role: s.getAttribute('role'), tab: s.tabIndex, orient: s.getAttribute('aria-orientation'), label: s.getAttribute('aria-label'), now: s.getAttribute('aria-valuenow') }; })()");
      check(a.role === 'separator' && a.tab === 0 && a.orient === 'vertical' && /Deliveries/.test(a.label || '') && a.now !== null, `role separator, Tab stop, vertical, labelled, a value (${JSON.stringify(a)})`);
      await evalIn("document.getElementById('dl-splitter').focus(), true");
      const w0 = (await R('deliveries')).w;
      await key('ArrowLeft');
      const w1 = (await R('deliveries')).w;
      check(near(w1, w0 + 20, 2), `ArrowLeft: Deliveries 20 px wider (${Math.round(w0)} -> ${Math.round(w1)})`);
      await key('ArrowRight'); await key('ArrowRight');
      const w2 = (await R('deliveries')).w;
      check(near(w2, w0 - 20, 2), `ArrowRight twice: 20 px narrower than at first (${Math.round(w2)})`);
      const want = Math.round((w2 / 1280) * 1000) / 10;
      check(await becomes(() => near(readSettings().deliveriesWidthPct, want, 0.3), 3000), `saved: ${readSettings().deliveriesWidthPct} (about ${want})`);
      check(await evalIn("document.activeElement && document.activeElement.id === 'dl-splitter'"), 'the focus stays on the splitter');
    });

    await scenario('splitter-reset', 'the splitter: a double-click puts Deliveries back to 35 % (saved)', async () => {
      await VIEW(1280, 720);
      check((await postSettings({ deliveriesWidthPct: 50 })) === 200, 'Deliveries at 50 % first');
      await becomes(() => evalIn('settings.deliveriesWidthPct === 50'), 2000);
      await sleep(200);
      const s = await R('dl-splitter');
      await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: s.l + 2, y: s.t + 50, button: 'left', buttons: 1, clickCount: 1 });
      await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: s.l + 2, y: s.t + 50, button: 'left', buttons: 0, clickCount: 1 });
      await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: s.l + 2, y: s.t + 50, button: 'left', buttons: 1, clickCount: 2 });
      await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: s.l + 2, y: s.t + 50, button: 'left', buttons: 0, clickCount: 2 });
      await sleep(300);
      check(near((await R('deliveries')).w, 1280 * 0.35, 3), `35 % again (${Math.round((await R('deliveries')).w)} px)`);
      check(await becomes(() => readSettings().deliveriesWidthPct === 35, 3000), `saved 35 (${readSettings().deliveriesWidthPct})`);
    });

    await scenario('splitter-limits', 'the splitter: neither panel goes under its minimum (Deliveries 240 px, the chat 360 px)', async () => {
      await VIEW(1280, 720);
      await drag('dl-splitter', -1200, 0);
      const c = await R('screen'); const d = await R('deliveries');
      check(c.w >= 360 - 1 && near(d.r, 1280, 1), `dragged to the far left: the chat ${Math.round(c.w)} px, Deliveries ${Math.round(d.w)} px`);
      await drag('dl-splitter', 1200, 0);
      const d2 = await R('deliveries');
      check(d2.w >= 240 - 1 && d2.w <= 250, `dragged to the far right: Deliveries ${Math.round(d2.w)} px`);
      // A saved width too wide for a smaller window (still side by side): the chat keeps its minimum
      // (70 % of 1150 px would leave it 340 px).
      await VIEW(1150, 700);
      check((await postSettings({ deliveriesWidthPct: 70 })) === 200, 'deliveriesWidthPct 70');
      await becomes(() => evalIn('settings.deliveriesWidthPct === 70'), 2000);
      await sleep(200);
      const c3 = await R('screen');
      check(c3 && c3.w >= 360 - 1 && (await evalIn('document.documentElement.scrollWidth')) <= 1150, `at 1150 px with 70 %: the chat ${c3 && Math.round(c3.w)} px, no sideways scroll`);
      await VIEW(1280, 720);
      await postSettings({ deliveriesWidthPct: 35 });
      await becomes(() => evalIn('settings.deliveriesWidthPct === 35'), 2000);
    });

    await scenario('collapse', "Deliveries' header folds it to a thin strip and opens it again (showDeliveries); kept after a reload", async () => {
      await VIEW(1280, 720);
      const b = await evalIn("(() => { const t = document.getElementById('dl-toggle'); return t ? { inHead: !!t.closest('.dl-head'), exp: t.getAttribute('aria-expanded'), label: t.getAttribute('aria-label') } : null; })()");
      check(b && b.inHead && b.exp === 'true' && /Deliveries/.test(b.label || ''), `the fold button in Deliveries' header, expanded (${JSON.stringify(b)})`);
      const c0 = await R('screen');
      await evalIn("document.getElementById('dl-toggle').click(), true");
      await sleep(300);
      const d = await R('deliveries'); const c = await R('screen');
      check(d && d.w <= 40 && near(d.r, 1280, 1), `folded: a strip at the right (${d && Math.round(d.w)} px)`);
      check(!(await R('dl-splitter')), 'no splitter while folded');
      check(c.w > c0.w + 200, `the chat takes the room (${Math.round(c0.w)} -> ${Math.round(c.w)} px)`);
      check(await becomes(() => readSettings().showDeliveries === false, 3000), `saved: showDeliveries ${readSettings().showDeliveries}`);
      check((await evalIn("document.getElementById('dl-toggle').getAttribute('aria-expanded')")) === 'false' && !!(await R('dl-toggle')), 'the button shows on the strip, aria-expanded false');
      await reloadPage();
      check(((await R('deliveries')) || {}).w <= 40, 'after a reload: still a strip');
      await evalIn("document.getElementById('dl-toggle').click(), true");
      await sleep(300);
      check(near((await R('deliveries')).w, 1280 * 0.35, 3), `opened again: 35 % (${Math.round((await R('deliveries')).w)} px)`);
      check(await becomes(() => readSettings().showDeliveries === true, 3000), 'saved: showDeliveries true');
    });

    await scenario('narrow', 'under 1100 px: Deliveries under the chat at deliveriesHeightPct; the splitter is horizontal (Up/Down keys); the chat keeps 6 lines and the input row', async () => {
      // none saved yet: 30 % of the window's height
      check(readSettings().deliveriesHeightPct === undefined, `no deliveriesHeightPct saved yet (${readSettings().deliveriesHeightPct})`);
      await VIEW(1000, 700);
      await sleep(300);
      const d0 = await R('deliveries');
      check(d0 && near(d0.h, 700 * 0.30, 3), `none saved: 30 % (${d0 && Math.round(d0.h)} px)`);
      check((await postSettings({ deliveriesHeightPct: 5 })) === 200 && readSettings().deliveriesHeightPct === 15, `deliveriesHeightPct 5 -> ${readSettings().deliveriesHeightPct} (15 at least)`);
      check((await postSettings({ deliveriesHeightPct: 99 })) === 200 && readSettings().deliveriesHeightPct === 70, `99 -> ${readSettings().deliveriesHeightPct} (70 at most)`);
      check((await postSettings({ deliveriesHeightPct: 'tall' })) === 400 && readSettings().deliveriesHeightPct === 70, 'not a number: 400, nothing changed');
      check((await postSettings({ deliveriesHeightPct: 30 })) === 200, 'deliveriesHeightPct 30');
      await becomes(() => evalIn('settings.deliveriesHeightPct === 30'), 2000);
      await VIEW(1000, 700);
      await sleep(300);
      const c = await R('screen'); const d = await R('deliveries'); const s = await R('dl-splitter');
      check(c && d && s && s.t >= c.b - 0.5 && d.t >= s.b - 0.5 && d.w >= 1000 - 1, `chat over the splitter over Deliveries, full width (${JSON.stringify({ c, s, d })})`);
      check(d && near(d.h, 700 * 0.30, 3), `Deliveries 30 % of the window's height (${d && Math.round(d.h)} px)`);
      check((await evalIn("document.getElementById('dl-splitter').getAttribute('aria-orientation')")) === 'horizontal', 'the splitter is horizontal');
      await evalIn("document.getElementById('dl-splitter').focus(), true");
      await key('ArrowUp');
      const d1 = await R('deliveries');
      check(near(d1.h, d.h + 20, 2), `ArrowUp: 20 px taller (${Math.round(d.h)} -> ${Math.round(d1.h)})`);
      const want = Math.round((d1.h / 700) * 1000) / 10;
      check(await becomes(() => near(readSettings().deliveriesHeightPct, want, 0.3), 3000), `saved deliveriesHeightPct ${readSettings().deliveriesHeightPct} (about ${want})`);
      check(near(readSettings().deliveriesWidthPct, 35, 0.01), 'the width setting untouched');
      // As tall as allowed, in the smallest window: the chat keeps 6 lines and the input row.
      for (const size of [14, 20]) {
        await VIEW(900, 600);
        await evalIn(`(() => { settings.fontSize = ${size}; applyDisplay(); return true; })()`);
        await postSettings({ deliveriesHeightPct: 70 });
        await becomes(() => evalIn('settings.deliveriesHeightPct === 70'), 2000);
        await sleep(250);
        const m = await R('message');
        check((await chatLines()) >= 6 && m && m.b <= 600.5 && (await evalIn('document.documentElement.scrollHeight')) <= 600, `900x600, font ${size}, 70 %: the chat ${await chatLines()} lines, the input row shown`);
      }
      await evalIn('(() => { settings.fontSize = 14; applyDisplay(); return true; })()');
      await postSettings({ deliveriesHeightPct: 30 });
      await becomes(() => evalIn('settings.deliveriesHeightPct === 30'), 2000);
      // folded: a strip under the chat
      await VIEW(1000, 700);
      await evalIn("document.getElementById('dl-toggle').click(), true");
      await sleep(300);
      const f = await R('deliveries'); const c2 = await R('screen');
      check(f && f.h <= 40 && f.t >= c2.b - 0.5, `folded: a strip under the chat (${f && Math.round(f.h)} px)`);
      await evalIn("document.getElementById('dl-toggle').click(), true");
      await sleep(300);
      await VIEW(1280, 720);
      await sleep(200);
      check(near((await R('deliveries')).w, 1280 * 0.35, 3) && (await evalIn("document.getElementById('dl-splitter').getAttribute('aria-orientation')")) === 'vertical', 'back at 1280 px: beside the chat again');
    });

    // ---- (p018 step 3, review) ----
    await scenario('limits-echo', "the limits match the server's 15-70 %: no jump when the saved size comes back, side by side or under the chat", async () => {
      await VIEW(1280, 720);
      // what the page sends (the server keeps 15-70 %: anything outside would come back changed)
      await evalIn("(() => { window.__sent = []; const was = api; api = (u, b) => { if (u === '/api/settings') window.__sent.push(b); return was(u, b); }; return true; })()");
      await drag('dl-splitter', -1200, 0);
      const w1 = (await R('deliveries')).w;
      const sentW = await evalIn("window.__sent.map((b) => b.deliveriesWidthPct).filter((x) => x !== undefined)");
      check(sentW.length > 0 && sentW.every((x) => x >= 15 && x <= 70), `dragged to the far left: sent ${sentW.join(', ')} (15-70)`);
      check(w1 <= 1280 * 0.70 + 1, `at most 70 % (${Math.round(w1)} px)`);
      await becomes(() => evalIn('settings.deliveriesWidthPct >= 69'), 2000);
      await sleep(500); // the server's settings event
      const w2 = (await R('deliveries')).w;
      check(near(w2, w1, 2), `after the server's answer: no jump (${Math.round(w1)} -> ${Math.round(w2)} px, saved ${readSettings().deliveriesWidthPct})`);
      await VIEW(900, 600);
      await sleep(300);
      await evalIn('window.__sent.length = 0, true');
      await drag('dl-splitter', 0, 1200);
      const h1 = (await R('deliveries')).h;
      const sentH = await evalIn("window.__sent.map((b) => b.deliveriesHeightPct).filter((x) => x !== undefined)");
      check(sentH.length > 0 && sentH.every((x) => x >= 15 && x <= 70), `under the chat, dragged to the bottom: sent ${sentH.join(', ')} (15-70)`);
      check(h1 >= 600 * 0.15 - 1, `under the chat, dragged to the bottom: at least 15 % (${Math.round(h1)} px)`);
      await sleep(800);
      const h2 = (await R('deliveries')).h;
      check(near(h2, h1, 2), `after the server's answer: no jump (${Math.round(h1)} -> ${Math.round(h2)} px, saved ${readSettings().deliveriesHeightPct})`);
      await VIEW(1280, 720);
      await postSettings({ deliveriesWidthPct: 35 });
      await becomes(() => evalIn('settings.deliveriesWidthPct === 35'), 2000);
    });

    await scenario('keys-fast', 'held arrow key: every press counts, one save after it, no flicker back', async () => {
      await VIEW(1280, 720);
      await sleep(200);
      await evalIn("document.getElementById('dl-splitter').focus(), true");
      const w0 = (await R('deliveries')).w;
      await evalIn("(() => { window.__sentK = []; const was = api; api = (u, b) => { if (u === '/api/settings') window.__sentK.push(b); return was(u, b); }; return true; })()");
      for (let i = 0; i < 5; i++) {
        await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'ArrowLeft', code: 'ArrowLeft', windowsVirtualKeyCode: 37 });
        await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'ArrowLeft', code: 'ArrowLeft', windowsVirtualKeyCode: 37 });
        // the server's answer to an earlier save arriving now (as on a slower PC): it must not put the panel back
        if (i === 2) await evalIn('(() => { settings = { ...settings, deliveriesWidthPct: 35 }; applyDeliveriesLayout(); return true; })()');
      }
      check(near((await R('deliveries')).w, w0 + 100, 2), `5 quick presses, an old answer between them: 100 px wider at once (${Math.round(w0)} -> ${Math.round((await R('deliveries')).w)})`);
      await sleep(1000);
      const sentK = await evalIn('window.__sentK.length');
      check(sentK === 1, `one save after the presses (${sentK})`);
      const w1 = (await R('deliveries')).w;
      check(near(w1, w0 + 100, 2), `a second later: still 100 px wider (${Math.round(w1)})`);
      check(near(readSettings().deliveriesWidthPct, Math.round((w1 / 1280) * 1000) / 10, 0.2), `saved ${readSettings().deliveriesWidthPct}`);
      await postSettings({ deliveriesWidthPct: 35 });
      await becomes(() => evalIn('settings.deliveriesWidthPct === 35'), 2000);
    });

    await scenario('drag-cancel', 'a drag the browser cancels (touch, pen): the splitter lets go; the layout follows the window again', async () => {
      await VIEW(1280, 720);
      await sleep(200);
      const s = await R('dl-splitter');
      await mouse('mousePressed', s.l + 2, s.t + 50);
      check(await evalIn("document.getElementById('dl-splitter').classList.contains('dragging')"), 'pressed: dragging');
      await evalIn("document.getElementById('dl-splitter').dispatchEvent(new PointerEvent('pointercancel', { bubbles: true, pointerId: 1 })), true");
      check(!(await evalIn("document.getElementById('dl-splitter').classList.contains('dragging')")), 'cancelled (the button still down): not dragging');
      await mouse('mouseReleased', s.l + 2, s.t + 50);
      check((await evalIn("getComputedStyle(document.getElementById('dl-splitter')).touchAction")) === 'none', 'touch-action none: a finger drags, not pans');
      await VIEW(1200, 720);
      await sleep(300);
      check(near((await R('deliveries')).w, 1200 * 0.35, 3), `the window resized: Deliveries 35 % of it (${Math.round((await R('deliveries')).w)} px)`);
      await VIEW(1280, 720);
    });

    await scenario('relayout', 'under the chat: a font change alone, or a shorter work area, keeps the chat at 6 lines', async () => {
      await VIEW(900, 600);
      await postSettings({ deliveriesHeightPct: 70 });
      await becomes(() => evalIn('settings.deliveriesHeightPct === 70'), 2000);
      await sleep(300);
      await evalIn('(() => { settings.fontSize = 20; applyDisplay(); return true; })()'); // no layout call, no server answer
      await sleep(100);
      check((await chatLines()) >= 6, `font 20 by itself: the chat ${await chatLines()} lines`);
      await evalIn("(() => { document.querySelector('.inputbar').style.paddingBottom = '80px'; return true; })()"); // the work area 80 px shorter
      await sleep(300);
      check((await chatLines()) >= 6, `the work area shorter (as when a bar grows): the chat ${await chatLines()} lines`);
      await evalIn("(() => { document.querySelector('.inputbar').style.paddingBottom = ''; settings.fontSize = 14; applyDisplay(); return true; })()");
      await postSettings({ deliveriesHeightPct: 30 });
      await becomes(() => evalIn('settings.deliveriesHeightPct === 30'), 2000);
      await VIEW(1280, 720);
    });

    await scenario('splitter-aria', 'the splitter tells a screen reader its range and value in words, and what it resizes', async () => {
      await VIEW(1280, 720);
      await sleep(200);
      const a = await evalIn("(() => { const s = document.getElementById('dl-splitter'); return { min: Number(s.getAttribute('aria-valuemin')), max: Number(s.getAttribute('aria-valuemax')), now: Number(s.getAttribute('aria-valuenow')), text: s.getAttribute('aria-valuetext'), controls: s.getAttribute('aria-controls') }; })()");
      check(a.min >= 15 && a.max <= 70 && a.now >= a.min && a.now <= a.max, `range ${a.min}-${a.max}, value ${a.now}`);
      check(/Deliveries/.test(a.text || '') && /35/.test(a.text || '') && a.controls === 'deliveries', `"${a.text}", controls ${a.controls}`);
    });

    if (SHOTS) {
      await scenario('shots', 'screenshots: the window, Chat Setup and the Clear box at 900x600, 1280x720 and 1440x900', async () => {
        for (const [w, h] of [[900, 600], [1280, 720], [1440, 900]]) {
          await VIEW(w, h);
          await sleep(300);
          await shot(`window-${w}x${h}`);
          await evalIn('openChatSetup(), true');
          await sleep(200);
          await evalIn("document.getElementById('openin-box') && document.getElementById('openin-box').scrollIntoView({ block: 'nearest' }), true");
          await shot(`chat-setup-${w}x${h}`);
          await evalIn("document.getElementById('dlg-settings').close(), true");
          // (step 2) the Clear box
          await evalIn("(document.getElementById('m-clear') || { click() {} }).click(), true");
          await sleep(200);
          await shot(`clear-box-${w}x${h}`);
          await evalIn("(document.getElementById('dlg-clear') || { close() {} }).close(), true");
          // (step 3) Deliveries folded
          await evalIn('(() => { settings.showDeliveries = false; applyDeliveriesLayout(); return true; })()');
          await sleep(200);
          await shot(`deliveries-folded-${w}x${h}`);
          await evalIn('(() => { settings.showDeliveries = true; applyDeliveriesLayout(); return true; })()');
          check(fs.existsSync(path.join(SHOTS, `window-${w}x${h}.png`)), `window-${w}x${h}.png, chat-setup-${w}x${h}.png`);
        }
        await VIEW(1280, 720);
      });
    }
  } catch (err) {
    out(`setup failed: ${err.stack || err.message}`);
    results.push({ name: 'setup', title: err.message, ok: false });
  } finally {
    try { ws && ws.close(); } catch { /* closed */ }
    if (edge) { const { left } = await edge.close(); if (left.length) out(`Edge processes still running: ${left.join(', ')}`); }
    await stopOrtoo();
  }
  out('=== summary');
  for (const r of results) out(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}: ${r.title}`);
  const failed = results.filter((r) => !r.ok).length;
  out(failed ? `${failed} of ${results.length} FAILED` : `all ${results.length} passed`);
  process.exit(failed ? 1 : 0);
})();
