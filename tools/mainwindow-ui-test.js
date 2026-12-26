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

    await scenario('toolbar', 'the toolbar: Connect, CQ, Broadcast, Send File, Winlink, Heard; Deliveries at the right end; no Stop, no Clear', async () => {
      const ids = await barIds('.toolbar');
      check(JSON.stringify(ids) === JSON.stringify(['m-connect', 'm-cq', 'm-broadcast', 'm-sendfile', 'm-pat', 'm-heard', 'm-deliveries']), `in order: ${ids.join(', ')}`);
      const labels = await evalIn("[...document.querySelectorAll('.toolbar > button')].filter((b) => b.offsetParent !== null).map((b) => b.innerText.trim())");
      check(JSON.stringify(labels) === JSON.stringify(['Connect', 'CQ', 'Broadcast', 'Send File', 'Winlink', 'Heard', 'Deliveries']), `labels: ${labels.join(' | ')}`);
      const ends = await evalIn("(() => { const t = document.querySelector('.toolbar').getBoundingClientRect(); const d = document.getElementById('m-deliveries').getBoundingClientRect(); const h = document.getElementById('m-heard').getBoundingClientRect(); return { gap: d.left - h.right, right: t.right - d.right }; })()");
      check(ends.right <= 16 && ends.gap > 24, `Deliveries at the right end (${JSON.stringify(ends)})`);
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

    await scenario('fits', 'fits at 900x600, 1280x720 and 1280x650, Font Size 14 and 20: the bars inside, no sideways scroll, the message box, 6 lines', async () => {
      for (const [w, h] of [[900, 600], [1280, 720], [1280, 650]]) {
        for (const size of [14, 20]) {
          await VIEW(w, h);
          await evalIn(`(() => { settings.fontSize = ${size}; applyDisplay(); return true; })()`);
          await sleep(250);
          const m = await evalIn(`(() => {
            const out = [];
            for (const sel of ['.topbar', '.toolbar', '.chat-head', '.statusbar']) {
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
          const tag = `${w}x${h}, font ${size}`;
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
      await evalIn('(() => { settings.fontSize = 14; applyDisplay(); return true; })()');
      await VIEW(1280, 720);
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
