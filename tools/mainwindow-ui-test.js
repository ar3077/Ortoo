// mainwindow-ui-test.js - Ortoo's main window (p018): its own window and the
// "Open Ortoo in" setting (step 1), in Ortoo's own page (headless Edge).
//
//   node tools/mainwindow-ui-test.js [workdir] [--only a,b]
//
// One Ortoo (HTTP 3381, no modem: scratch ports only, CDP 9221).
// ORTOO_P018_SHOTS=<folder>: screenshots at 900x600, 1280x720 and 1440x900.
//
//   openin       Settings > Chat Setup: "Open Ortoo in: its own window / my browser", its own
//                window when settings.json has none; saved as settings.openIn; a bad value refused;
//                no flex box in the page with loose text beside the app name (odd word gaps)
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
//   toolbar      in order: the link button (Connect), CQ, Broadcast, Send File, Forms (round 3),
//                Winlink, and Deliveries at the right end; no Stop, no Clear in either bar
//   clear        Clear in the chat header asks first; the box follows Save log file (off: the lines
//                are gone; on: they stay in today's log file, <Received>\Logs); Cancel and Esc keep
//                the lines; Clear empties the messages
//   statusbar    in order: the modem dot and line, BUSY, TX, Narrow/Wide (station.json), and
//                "Digipeater: on|off · Relay files: on|off · Relay broadcasts: on|off" at the right
//                end; BUSY and TX follow the modem; the transfer bar, S/N, relay queue still there
//   fits         900x600, 1280x720 and 1280x650, Font Size 14 and 20: every bar item inside the
//                window, no sideways scroll, the message box shown, the messages at least 6 lines
//   shots        (with ORTOO_P018_SHOTS) the window, Chat Setup and the Clear box at the three sizes
//   (p018 look: the approved mockup, C:\temp\ortoo-target-1440.png / -1035.png)
//   scheme-default (fix2) a new install: the old blue scheme, Dark Blue (settings.default.json);
//                "Ortoo" still first in Settings > Colour; a scheme saved before (Ortoo, Black, Dark
//                Blue) is never changed. (The other scenarios run with Ortoo saved: startOrtoo.)
//   frame-look   the mockup's colours: page, bars, rounded panels with a border, toolbar buttons,
//                the link button (teal Connect, amber Disconnect), Stop Ortoo; the splitter's grip;
//                no web fonts (Segoe UI)
//   icon         Ortoo's own icon (the tower), not the browser's globe: the page's icon and the brand
//   chat-bar     above the messages: "Not connected" / "Calling X…" / "Connected to X" (via the
//                digipeaters), how long, S/N both ways with bars ("I hear them" / "They hear me"),
//                and Clear; the S/N out of the status bar
//   send-button  Send beside the message box: off until linked, sends as Enter does; Enter as before
//   line-look    the messages: "HH:MM" (the seconds on hover); in Ortoo, sent lines teal, broadcasts
//                amber, information lines upright
//   deliveries-look  "DELIVERIES", "n files" (the counts on hover), rows "↑ To" / "↓ From", the time
//                "HH:MM", the status at the right
//   deliveries-button  the toolbar's Deliveries shows / hides the panel (remembered); no strip
//   (p018 round 2: the panels On frequency and the Comms monitor)
//   small-fixes  the S/N bars 8 px or more from their numbers; the file links' underline below the
//                underscores
//   onfreq       On frequency above the chat, the full width: the last 30 min, newest first, "Show
//                older (n)"; Station, Last (HH:MM), Last heard on, Path ("Direct" or the way the frame
//                came), both S/N (bars + "dB", the word on hover); the count on hover
//   onfreq-actions  Ping at once (direct), Connect / Send file open their dialogs filled in; Ping only
//                while idle and online
//   monitor      the Comms monitor: off by default, the top bar's toggle (remembered), under the chat;
//                HH:MM:SS, kind, S/N ("—" until known), raw text; the filter; the last 500; Copy; ×
//   panel-sizes  both resize by dragging (remembered, 5-60 %); a small window: the monitor first, then
//                On frequency; the chat 6 lines and its input row; under 900 px top to bottom
//   (p018 round 3: Forms (formfill-ui-test.js), the Deliveries search, three small additions)
//   scrollbars   On frequency and the Comms monitor: the chat's and Deliveries' thin 12 px scrollbar
//   chat-stick   the chat stays on its newest line when it gets smaller (Monitor on, a splitter, the
//                window), unless scrolled back to read
//   connect-grey On frequency's Connect greyed while calling, linked or closing, the reason as its
//                tooltip; Send file as before
//   dl-search    the search box, station, Both ways / Received / Sent, Today / Last 7 days / All days,
//                Reset search; "None today, n in older days" and Show all days; older rows' dates
//   (p018 fix2, the last fix round before 0.1.8)
//   monitor-scheme the Comms Monitor's text area in the scheme's colours, as the messages (background,
//                text, time, kinds); On frequency's and the Monitor's scrollbar thumb has a colour
//   onfreq-none  On frequency one line high while nobody was heard; back to its size when someone is
//   resize-fix2  real drags at 1035x690, 1280x650 and 1440x900: a bar takes from the chat (down to 2
//                lines and the input row), then from the other panel (down to its header and one
//                row); the sizes kept, also after a restart, the chat under 6 lines; a window too small
//                shrinks them for display only; a double-click: automatic, the chat 6 lines
//   resize-review (fix2 review) a drag in a window too small for the sizes set: no jump on release; a
//                1 px jitter saves nothing; a very tall window: no jump at the 5 % / 90 % limits; a
//                folded Monitor stays folded during a drag; the arrow keys resize and save
//   (p019 B: "On Frequency" in the top bar)
//   onfreq-button  before Comms Monitor, the same toggle and green dot; shown when settings.json has
//                no showOnFreq; off: the panel and its bar gone (the one-line one too), the chat gets
//                the room; saved, kept after a reload and a restart; on again at the same size; a bad
//                value refused
//   onfreq-close the × in On frequency's header (also on the one line) does what the button does;
//                Enter / Space on the button; the × hands the focus to the button; Tab: Help, On
//                Frequency, Comms Monitor; the hidden bar takes no focus
//   onfreq-heard hidden, the heard list still kept: a station heard meanwhile is there when shown
//   onfreq-sizes On frequency's size set kept while hidden and used again; a Comms Monitor drag while
//                hidden takes only from the chat and leaves On frequency's size alone
//   onfreq-narrow the top bar at 900x600, 1035x690 and 1440x900, On Frequency and the Monitor on and
//                off, Font Size 14 and 20: every item inside, one row, none over another; under 1000
//                px wide the clock shows UTC only
//   shots-p019   (with ORTOO_P019_SHOTS=<folder>) the window with On Frequency on and off at 1440x900,
//                1035x690 and 900x600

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
function startOrtoo(extra = {}) {
  fs.mkdirSync(path.join(dir, 'files'), { recursive: true });
  fs.writeFileSync(settingsPath, JSON.stringify({
    callsign: 'N3LO', varaHost: '127.0.0.1', varaCmdPort: 9235, varaDataPort: 9236,
    httpPort: HTTP, listen: true, modem: 'auto', saveLog: false, downloadDir: path.join(dir, 'files'),
    kissHost: '127.0.0.1', kissPort: 9237, colorTheme: 'ortoo', ...extra, // (fix2) Ortoo saved; scheme-default: none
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
      // (0.1.9 release prep, item 2) No odd gaps between words: no flex box anywhere in the page
      // (every dialog) has loose text beside the app name's <span data-app-name> (each would be
      // its own flex item, the gap between them); such text goes in one <span>.
      const gaps = await evalIn(`[...document.querySelectorAll('body *')].filter((e) => /flex/.test(getComputedStyle(e).display)
        && [...e.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim()) && [...e.children].some((c) => c.matches('[data-app-name]')))
        .map((e) => (e.id ? '#' + e.id + ' ' : '') + e.textContent.replace(/\\s+/g, ' ').trim().slice(0, 60))`);
      check(Array.isArray(gaps) && gaps.length === 0, `no flex box with loose text beside the app name (${JSON.stringify(gaps)})`);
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

    await scenario('topbar', 'the top bar: Ortoo + version, Settings, Help, Comms Monitor (p018 round 2), the clock, the call, Stop Ortoo; no File menu', async () => {
      const about = await (await fetch(`http://127.0.0.1:${HTTP}/api/about`)).json();
      check(await becomes(async () => (await evalIn("(document.getElementById('app-version') || {}).textContent || ''")) === about.version, 4000),
        `the version beside "Ortoo": "${await evalIn("(document.getElementById('app-version') || {}).textContent || ''")}" (/api/about ${about.version})`);
      const brand = await evalIn("(() => { const b = document.getElementById('brand'); return b ? b.textContent.replace(/\\s+/g, ' ').trim() : null; })()");
      check(brand === `Ortoo ${about.version}`, `brand "${brand}"`);
      const ids = await barIds('.topbar');
      check(JSON.stringify(ids) === JSON.stringify(['brand', 'm-settings', 'm-help', 'm-onfreq', 'm-monitor', 'clock', 'mycall', 'm-stop-ortoo']), `in order: ${ids.join(', ')}`);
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

    await scenario('toolbar', 'the toolbar: Connect, CQ, Broadcast, Send File, Forms (p018 round 3), Winlink, Deliveries (p018 round 2: no Heard, On frequency took its place); no Stop, no Clear', async () => {
      const ids = await barIds('.toolbar');
      check(JSON.stringify(ids) === JSON.stringify(['m-connect', 'm-cq', 'm-broadcast', 'm-sendfile', 'm-forms', 'm-pat', 'm-deliveries']), `in order: ${ids.join(', ')}`);
      const labels = await evalIn("[...document.querySelectorAll('.toolbar > button, .toolbar > .menu > button')].filter((b) => b.offsetParent !== null).map((b) => b.innerText.trim())");
      check(JSON.stringify(labels) === JSON.stringify(['Connect', 'CQ', 'Broadcast', 'Send File', 'Forms', 'Winlink', 'Deliveries']), `labels: ${labels.join(' | ')}`);
      check(await evalIn("!document.getElementById('m-heard') && !document.getElementById('dlg-heard')"), 'no Heard button, no Heard dialog (p018 round 2)');
      check(await evalIn("!!document.getElementById('m-deliveries') && document.getElementById('m-deliveries').hasAttribute('aria-pressed')"), 'Deliveries: a toggle button (aria-pressed), p018 look');
      check(await evalIn("document.getElementById('m-forms').getAttribute('aria-haspopup') === 'menu' && !!document.getElementById('forms-menu')"), 'Forms opens a menu (p018 round 3; formfill-ui-test.js tests it)');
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
      const parts = await evalIn("['dot-tcp', 'status', 'transfer', 'transfer-stop', 'relayq', 'buffer'].filter((x) => !document.querySelector('.statusbar #' + x))");
      check(parts.length === 0, `the modem dot, the line, the transfer bar and its Stop, relay queue, buffer still in it (missing: ${parts.join(', ') || 'none'})`);
      check(await evalIn("!document.querySelector('.statusbar #snr') && !!document.querySelector('.chat-head #snr')"), 'S/N: in the bar above the messages, not in the status bar (p018 look)');
      check(await evalIn("document.getElementById('st-modem').contains(document.getElementById('dot-tcp')) && document.getElementById('st-modem').contains(document.getElementById('status'))"), 'the modem dot leads the modem line');
      // The page's own state, set and read in one go (the server's events cannot come between).
      const look = (patch) => evalIn(`(() => {
        const was = state; const wasUp = serverUp;
        state = { ...state, vara: 'online', ...${JSON.stringify(patch)} }; serverUp = true; renderState();
        const t = (id) => (document.getElementById(id) || {}).textContent;
        const c = (id) => (document.getElementById(id) || {}).className;
        const r = { busy: c('dot-busy'), busyText: t('st-busy').trim(), tx: c('dot-rxtx'), txText: t('lbl-rxtx'), mode: t('st-mode'), modeShown: !document.getElementById('st-mode').hidden, flags: t('st-flags'), line: t('status') };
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
      // (p018 round 2) "Digipeater" only at the right: the modem line no longer ends with it
      check(!/Digipeater/.test(s.line), `while repeating, the modem line says no "Digipeater" ("${s.line}")`);
      s = await look({ digi: 'N3LO-7' });
      check(!/Digipeater/.test(s.line) && s.flags.startsWith('Digipeater: on · '), `the modem a digipeater: only the right end says so ("${s.line}" / "${s.flags}")`);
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

    await scenario('fits', 'fits at 900x600, 1280x720 and 1280x650, Font Size 14 and 20, Deliveries shown and hidden: the bars inside, no sideways scroll, the message box, 6 lines', async () => {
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
          const tag = `${w}x${h}, font ${size}, Deliveries ${open ? 'shown' : 'hidden'}`;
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
            for (const k of document.querySelectorAll('.statusbar button, .statusbar span, .chat-head button, .chat-head span, .toolbar button')) {
              if (k.offsetParent === null) continue;
              const r = k.getBoundingClientRect();
              if (r.width && (r.left < 0 || r.right > innerWidth + 0.5)) out.push(k.id || k.className || k.textContent.trim().slice(0, 12));
            }
            const stop = document.getElementById('transfer-stop');
            const res = { out, scrollW: document.documentElement.scrollWidth, stopShown: !stop.hidden && stop.getBoundingClientRect().width > 0 };
            state = was; serverUp = wasUp; renderState();
            return res;
          })()`);
          check(b.out.length === 0 && b.scrollW <= w, `${tag}, linked, sending a file (S/N, relay queue): the status bar, the chat bar and the toolbar inside, page ${b.scrollW} px wide (${b.out.join(', ') || 'all inside'})`);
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
      check((await evalIn("getComputedStyle(document.querySelector('.work-main')).display")) === 'grid', 'the work area under On frequency (.work-main, p018 round 2) is a grid');
      const c = await R('screen'); const s = await R('dl-splitter'); const d = await R('deliveries');
      check(c && s && d && c.r <= s.l + 0.5 && s.r <= d.l + 0.5, `chat | splitter | Deliveries, left to right (${JSON.stringify({ c, s, d })})`);
      check(d && near(d.w, 1280 * 0.35, 3), `Deliveries 35 % of the window (${d && Math.round(d.w)} px)`);
      const pad = await evalIn("parseFloat(getComputedStyle(document.querySelector('.workarea')).paddingLeft)");
      check(pad >= 12 && d && near(d.r, 1280 - pad, 2) && c && c.l >= pad - 1 && c.l <= pad + 2, `they fill the width inside the work area's margin (${pad} px; chat from ${c && Math.round(c.l)}, Deliveries to ${d && Math.round(d.r)})`);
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

    await scenario('splitter-reset', 'the splitter: a double-click puts Deliveries back to 30 % (saved; p018 look)', async () => {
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
      check(near((await R('deliveries')).w, 1280 * 0.30, 3), `30 % again (${Math.round((await R('deliveries')).w)} px)`);
      check(await becomes(() => readSettings().deliveriesWidthPct === 30, 3000), `saved 30 (${readSettings().deliveriesWidthPct})`);
    });

    await scenario('splitter-limits', 'the splitter: neither panel goes under its minimum (Deliveries 340 px, p018 look; the chat 360 px)', async () => {
      await VIEW(1280, 720);
      await drag('dl-splitter', -1200, 0);
      const c = await R('screen'); const d = await R('deliveries');
      check(c.w >= 360 - 1 && d.r <= 1280, `dragged to the far left: the chat ${Math.round(c.w)} px, Deliveries ${Math.round(d.w)} px`);
      await drag('dl-splitter', 1200, 0);
      const d2 = await R('deliveries');
      check(d2.w >= 340 - 1 && d2.w <= 350, `dragged to the far right: Deliveries ${Math.round(d2.w)} px`);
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

    await scenario('deliveries-button', "the toolbar's Deliveries hides the panel and shows it again (showDeliveries); kept after a reload; no strip", async () => {
      await VIEW(1280, 720);
      check((await postSettings({ showDeliveries: true, deliveriesWidthPct: 35 })) === 200, 'Deliveries shown, 35 % (this check sets its own start)');
      await becomes(() => evalIn('settings.deliveriesWidthPct === 35 && settings.showDeliveries === true'), 2000);
      await sleep(300);
      check(await evalIn("!document.getElementById('dl-toggle')"), 'no fold button in the panel (no strip)');
      const b0 = await evalIn("document.getElementById('m-deliveries').getAttribute('aria-pressed')");
      check(b0 === 'true', `shown: the button pressed (aria-pressed ${b0})`);
      const c0 = await R('screen');
      await evalIn("document.getElementById('m-deliveries').click(), true");
      await sleep(300);
      check(!(await R('deliveries')), 'hidden: no panel at all, not a strip');
      check(!(await R('dl-splitter')), 'no splitter while hidden');
      const c = await R('screen');
      check(c.w > c0.w + 300, `the chat takes the room (${Math.round(c0.w)} -> ${Math.round(c.w)} px)`);
      check((await evalIn("document.getElementById('m-deliveries').getAttribute('aria-pressed')")) === 'false', 'the button not pressed');
      check(await becomes(() => readSettings().showDeliveries === false, 3000), `saved: showDeliveries ${readSettings().showDeliveries}`);
      await reloadPage();
      check(!(await R('deliveries')) && (await evalIn("document.getElementById('m-deliveries').getAttribute('aria-pressed')")) === 'false', 'after a reload: still hidden');
      await evalIn("document.getElementById('m-deliveries').click(), true");
      await sleep(300);
      check(near(((await R('deliveries')) || {}).w, 1280 * 0.35, 3), `shown again: 35 % (${Math.round(((await R('deliveries')) || {}).w)} px)`);
      check(await becomes(() => readSettings().showDeliveries === true, 3000), 'saved: showDeliveries true');
      // under the chat (a narrow window) the button works the same
      await VIEW(880, 640);
      await sleep(300);
      await evalIn("document.getElementById('m-deliveries').click(), true");
      await sleep(300);
      check(!(await R('deliveries')) && !(await R('dl-splitter')), 'under the chat: hidden too');
      await evalIn("document.getElementById('m-deliveries').click(), true");
      await sleep(300);
      check(!!(await R('deliveries')), 'and shown again');
      await VIEW(1280, 720);
      await sleep(200);
    });

    await scenario('narrow', 'under 900 px (p018 look): Deliveries under the chat at deliveriesHeightPct; the splitter is horizontal (Up/Down keys); the chat keeps 6 lines and the input row', async () => {
      // from 900 px up: on the right
      await VIEW(900, 600);
      await sleep(300);
      const r9 = await R('deliveries'); const c9 = await R('screen');
      check(r9 && c9 && r9.l >= c9.r - 0.5 && (await evalIn("!document.querySelector('.workarea').classList.contains('stacked')")), `at 900 px: Deliveries on the right (${r9 && Math.round(r9.l)} >= ${c9 && Math.round(c9.r)})`);
      for (const [w, h] of [[1035, 690], [1440, 900]]) {
        await VIEW(w, h);
        await sleep(250);
        const a = await R('deliveries'); const b = await R('screen');
        check(a && b && a.l >= b.r - 0.5, `at ${w} px: on the right`);
      }
      // none saved yet: 30 % of the window's height
      check(readSettings().deliveriesHeightPct === undefined, `no deliveriesHeightPct saved yet (${readSettings().deliveriesHeightPct})`);
      await VIEW(880, 800); // (p018 look) taller bars: room for a key press over 30 %
      await sleep(300);
      const d0 = await R('deliveries');
      check(d0 && near(d0.h, 800 * 0.30, 3), `none saved: 30 % (${d0 && Math.round(d0.h)} px)`);
      check((await postSettings({ deliveriesHeightPct: 5 })) === 200 && readSettings().deliveriesHeightPct === 15, `deliveriesHeightPct 5 -> ${readSettings().deliveriesHeightPct} (15 at least)`);
      check((await postSettings({ deliveriesHeightPct: 99 })) === 200 && readSettings().deliveriesHeightPct === 70, `99 -> ${readSettings().deliveriesHeightPct} (70 at most)`);
      check((await postSettings({ deliveriesHeightPct: 'tall' })) === 400 && readSettings().deliveriesHeightPct === 70, 'not a number: 400, nothing changed');
      check((await postSettings({ deliveriesHeightPct: 30 })) === 200, 'deliveriesHeightPct 30');
      await becomes(() => evalIn('settings.deliveriesHeightPct === 30'), 2000);
      await VIEW(880, 800); // (p018 look) taller bars: room for a key press over 30 %
      await sleep(300);
      const c = await R('screen'); const d = await R('deliveries'); const s = await R('dl-splitter');
      const padN = await evalIn("parseFloat(getComputedStyle(document.querySelector('.workarea')).paddingLeft) * 2");
      check(c && d && s && s.t >= c.b - 0.5 && d.t >= s.b - 0.5 && d.w >= 880 - padN - 1, `chat over the splitter over Deliveries, full width (${JSON.stringify({ c, s, d })})`);
      check(d && near(d.h, 800 * 0.30, 3), `Deliveries 30 % of the window's height (${d && Math.round(d.h)} px)`);
      check((await evalIn("document.getElementById('dl-splitter').getAttribute('aria-orientation')")) === 'horizontal', 'the splitter is horizontal');
      await evalIn("document.getElementById('dl-splitter').focus(), true");
      await key('ArrowUp');
      const d1 = await R('deliveries');
      check(near(d1.h, d.h + 20, 2), `ArrowUp: 20 px taller (${Math.round(d.h)} -> ${Math.round(d1.h)})`);
      const want = Math.round((d1.h / 800) * 1000) / 10;
      check(await becomes(() => near(readSettings().deliveriesHeightPct, want, 0.3), 3000), `saved deliveriesHeightPct ${readSettings().deliveriesHeightPct} (about ${want})`);
      check(near(readSettings().deliveriesWidthPct, 35, 0.01), 'the width setting untouched');
      // As tall as allowed, in the smallest window: the chat keeps 6 lines and the input row.
      for (const size of [14, 20]) {
        await VIEW(880, 600);
        await evalIn(`(() => { settings.fontSize = ${size}; applyDisplay(); return true; })()`);
        await postSettings({ deliveriesHeightPct: 70 });
        await becomes(() => evalIn('settings.deliveriesHeightPct === 70'), 2000);
        await sleep(250);
        const m = await R('message');
        check((await chatLines()) >= 6 && m && m.b <= 600.5 && (await evalIn('document.documentElement.scrollHeight')) <= 600, `880x600, font ${size}, 70 %: the chat ${await chatLines()} lines, the input row shown`);
      }
      await evalIn('(() => { settings.fontSize = 14; applyDisplay(); return true; })()');
      await postSettings({ deliveriesHeightPct: 30 });
      await becomes(() => evalIn('settings.deliveriesHeightPct === 30'), 2000);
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
      await VIEW(880, 600);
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
      await VIEW(880, 600);
      await postSettings({ deliveriesHeightPct: 70 });
      await becomes(() => evalIn('settings.deliveriesHeightPct === 70'), 2000);
      await sleep(300);
      await evalIn('(() => { settings.fontSize = 20; applyDisplay(); return true; })()'); // no layout call, no server answer
      await sleep(100);
      check((await chatLines()) >= 6, `font 20 by itself: the chat ${await chatLines()} lines`);
      await evalIn("(() => { document.querySelector('.toolbar').style.paddingBottom = '80px'; return true; })()"); // the work area 80 px shorter
      await sleep(300);
      check((await chatLines()) >= 6, `the work area shorter (as when a bar grows): the chat ${await chatLines()} lines`);
      await evalIn("(() => { document.querySelector('.toolbar').style.paddingBottom = ''; settings.fontSize = 14; applyDisplay(); return true; })()");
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

    // ---- (p018 look) the approved mockup: colours, bars, panels, the chat bar, Send, Deliveries ----
    // The page's own state for one look, set, rendered and read in one go (no server event between).
    const withState = (patch, read) => evalIn(`(() => {
      const was = state; const wasUp = serverUp;
      state = { ...state, vara: 'online', session: 'idle', peer: null, route: [], snr: null, transfer: null, closing: null, ping: null, ...${JSON.stringify(patch)} }; serverUp = true; renderState();
      const r = (${read})();
      state = was; serverUp = wasUp; renderState();
      return r;
    })()`);
    const cssOf = (sel, props, pseudo = null) => evalIn(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return null; const s = getComputedStyle(e, ${JSON.stringify(pseudo)}); const r = e.getBoundingClientRect(); return { ...Object.fromEntries(${JSON.stringify(props)}.map((p) => [p, s.getPropertyValue(p)])), _w: r.width, _h: r.height }; })()`);
    // The mockup's colours (C:\temp\ortoo-target-1440.png)
    const C = { page: 'rgb(15, 20, 25)', bar: 'rgb(11, 15, 20)', panel: 'rgb(22, 28, 36)', border: 'rgb(38, 48, 64)', ctl: 'rgb(51, 64, 79)', teal: 'rgb(27, 111, 122)', amber: 'rgb(227, 161, 58)', linked: 'rgb(18, 42, 46)', cyan: 'rgb(95, 208, 219)', green: 'rgb(63, 185, 80)', text: 'rgb(230, 237, 243)', muted: 'rgb(154, 167, 180)', bc: 'rgb(242, 196, 109)' };

    await scenario('icon', "Ortoo's own icon (the tower with its arcs), not the browser's globe: the page's icon and beside \"Ortoo\" in the top bar", async () => {
      await VIEW(1440, 900);
      const i = await evalIn("(() => { const l = document.querySelector('link[rel~=\"icon\"]'); return l ? l.getAttribute('href') : null; })()");
      check(!!i && i.startsWith('data:image/svg+xml'), `the page has an icon of its own (${i ? i.slice(0, 40) : 'none'})`);
      const svg = i ? decodeURIComponent(i.replace(/^data:image\/svg\+xml(;utf8)?,/, '')) : '';
      check(/<svg[\s\S]*<circle[\s\S]*<\/svg>/.test(svg) && (svg.match(/<path/g) || []).length >= 4, `the tower: the beacon and the arcs (${svg.length} chars)`);
      const b = await evalIn("(() => { const s = document.querySelector('#brand svg.brand-icon'); if (!s) return null; const r = s.getBoundingClientRect(); return { w: r.width, h: r.height, hidden: s.getAttribute('aria-hidden') }; })()");
      check(b && b.w >= 16 && b.w <= 30 && b.hidden === 'true', `the brand: the icon before "Ortoo" (${JSON.stringify(b)})`);
    });

    await scenario('frame-look', "the mockup's colours: page, bars, rounded panels with a border, toolbar buttons, the link button, Stop Ortoo; the splitter's grip; no web fonts", async () => {
      await VIEW(1440, 900);
      await sleep(200);
      const body = await cssOf('body', ['background-color', 'font-family']);
      check(body['background-color'] === C.page, `the page ${body['background-color']} (${C.page})`);
      check(/^"?Segoe UI"?/.test(body['font-family']), `font: ${body['font-family']}`);
      const fonts = await evalIn("[...document.styleSheets].flatMap((s) => { try { return [...s.cssRules]; } catch { return []; } }).filter((r) => r instanceof CSSFontFaceRule).length + document.querySelectorAll('link[href*=\"font\"]').length");
      check(fonts === 0, `no web fonts (${fonts})`);
      const top = await cssOf('.topbar', ['background-color', 'border-bottom-color']);
      check(top['background-color'] === C.bar && top._h >= 44 && top._h <= 58, `the top bar ${top['background-color']}, ${Math.round(top._h)} px high`);
      const tb = await cssOf('.toolbar', ['background-color']);
      check(tb['background-color'] === C.page, `the toolbar ${tb['background-color']}`);
      const btn = await cssOf('#m-cq', ['background-color', 'border-top-color', 'border-top-width', 'border-top-left-radius', 'font-weight', 'font-size']);
      check(btn['background-color'] === C.panel && btn['border-top-color'] === C.ctl && btn['border-top-width'] === '1px' && parseFloat(btn['border-top-left-radius']) >= 6, `a toolbar button: ${JSON.stringify(btn)}`);
      check(btn._h >= 40 && btn._h <= 48 && Number(btn['font-weight']) >= 600 && parseFloat(btn['font-size']) >= 14, `a toolbar button ${Math.round(btn._h)} px high, ${btn['font-size']} ${btn['font-weight']}`);
      const st = await cssOf('.statusbar', ['background-color', 'border-top-color']);
      check(st['background-color'] === C.bar && st['border-top-color'] === C.border, `the status bar ${JSON.stringify(st)}`);
      for (const sel of ['.chat', '#deliveries']) {
        const p = await cssOf(sel, ['background-color', 'border-top-color', 'border-top-width', 'border-top-left-radius']);
        check(p && p['border-top-color'] === C.border && p['border-top-width'] === '1px' && parseFloat(p['border-top-left-radius']) >= 6, `${sel}: a rounded panel with a border (${JSON.stringify(p)})`);
      }
      const chat = await cssOf('.chat', ['background-color']);
      check(chat['background-color'] === C.panel, `the chat panel ${chat['background-color']}`);
      const grip = await cssOf('#dl-splitter', ['content', 'height', 'width', 'background-color'], '::after');
      check(grip && grip.content !== 'none' && parseFloat(grip.height) >= 24 && parseFloat(grip.width) <= 6, `the splitter's grip (${JSON.stringify(grip)})`);
      // the link button: teal Connect, amber while calling or linked
      const lb = (patch) => withState(patch, "() => { const s = getComputedStyle(document.getElementById('m-connect')); return { bg: s.backgroundColor, label: document.getElementById('m-connect').getAttribute('aria-label') }; }");
      let l = await lb({});
      check(l.label === 'Connect' && l.bg === C.teal, `Connect: teal (${JSON.stringify(l)})`);
      l = await lb({ session: 'connected', peer: 'N3LO-5' });
      check(l.label === 'Disconnect' && l.bg === C.amber, `Disconnect: amber (${JSON.stringify(l)})`);
      const so = await cssOf('#m-stop-ortoo', ['border-top-left-radius', 'border-top-width', 'color']);
      check(parseFloat(so['border-top-left-radius']) >= 6 && so['border-top-width'] === '1px', `Stop Ortoo: an outlined button (${JSON.stringify(so)})`);
      const dl = await cssOf('#m-deliveries', ['background-color']);
      check(dl['background-color'] === C.linked, `Deliveries shown: its button tinted (${dl['background-color']})`);
    });

    await scenario('chat-bar', 'above the messages: Not connected / Calling X… / Connected to X, how long, S/N both ways; Clear there', async () => {
      await VIEW(1440, 900);
      const READ = "() => { const t = (id) => ((document.getElementById(id) || {}).textContent || '').trim(); const h = document.querySelector('.chat-head'); return { title: t('chat-title'), time: t('chat-time'), dot: (document.getElementById('link-dot') || {}).className, snrShown: !document.getElementById('snr').hidden, rx: t('snr-rx'), tx: t('snr-tx'), bg: getComputedStyle(h).backgroundColor, clear: !!h.querySelector('#m-clear') }; }";
      let b = await withState({}, READ);
      check(b.title === 'Not connected' && !b.snrShown && b.time === '' && b.clear, `idle: ${JSON.stringify(b)}`);
      b = await withState({ vara: 'offline' }, READ);
      check(b.title === 'Not connected', `the modem offline: "${b.title}"`);
      b = await withState({ session: 'connecting', peer: 'N3LO-5' }, READ);
      check(b.title === 'Calling N3LO-5…' && !b.snrShown, `calling: "${b.title}"`);
      b = await withState({ session: 'connected', peer: 'N3LO-5', snr: { rx: 18.4, tx: 12.6, txAt: new Date().toISOString() } }, READ);
      check(b.title === 'Connected to N3LO-5' && /\bok\b/.test(b.dot || ''), `linked: "${b.title}", dot ${b.dot}`);
      check(b.snrShown && b.rx === 'I hear them 18.4 dB good' && b.tx === 'They hear me 12.6 dB fair', `S/N: "${b.rx}" / "${b.tx}"`);
      check(b.bg === C.linked, `linked: the bar tinted (${b.bg})`);
      b = await withState({ session: 'connected', peer: 'N3LO-5', route: ['N3LO-7'], snr: { rx: null, tx: null } }, READ);
      check(b.title === 'Connected to N3LO-5 via N3LO-7' && b.rx === 'I hear them not known (N3LO-7)' && b.tx === 'They hear me not known (last hop)', `through a digipeater: ${JSON.stringify(b)}`);
      b = await withState({ session: 'disconnecting', peer: 'N3LO-5' }, READ);
      check(b.title === 'Disconnecting from N3LO-5…', `disconnecting: "${b.title}"`);
      // how long: from the link-up line (so a reload keeps it)
      const t = await evalIn(`(() => {
        appendLine({ id: 990100, ts: Date.now() - 252000, kind: 'sys', text: 'Connected to N3LO-5 (NARROW)' });
        const was = state; const wasUp = serverUp;
        state = { ...state, vara: 'online', session: 'connected', peer: 'N3LO-5', route: [], snr: null, closing: null, ping: null }; serverUp = true; renderState();
        const time = document.getElementById('chat-time').textContent.trim();
        state = was; serverUp = wasUp; renderState();
        const el = document.querySelector('[data-log-id="990100"]'); if (el) el.remove();
        return time;
      })()`);
      check(/^04:1[23]$/.test(t), `linked 4 min 12 s ago (its "Connected to" line): "${t}"`);
      // an earlier link's line does not time a new link (the page saw no link in between)
      const t2 = await evalIn(`(() => {
        const was = state; const wasUp = serverUp;
        appendLine({ id: 990101, ts: Date.now() - 600000, kind: 'sys', text: 'Connected to N3LO-5 (NARROW)' });
        const go = (s) => { state = { ...state, vara: 'online', route: [], snr: null, closing: null, ping: null, peer: 'N3LO-5', ...s }; serverUp = true; renderState(); };
        go({ session: 'connected' }); const first = document.getElementById('chat-time').textContent.trim();
        go({ session: 'disconnecting' }); go({ session: 'connected' }); const again = document.getElementById('chat-time').textContent.trim();
        state = was; serverUp = wasUp; renderState();
        const el = document.querySelector('[data-log-id="990101"]'); if (el) el.remove();
        return { first, again };
      })()`);
      check(/^10:0[01]$/.test(t2.first) && /^00:0[01]$/.test(t2.again), `a new link after closing: timed from now, not the earlier line (${JSON.stringify(t2)})`);
      // narrow (900 px): a long routed title gives way; S/N and Clear stay in the bar
      await VIEW(900, 700);
      await sleep(200);
      const n = await withState({ session: 'connected', peer: 'N3LO-15', route: ['W6ABC-10', 'KJ6XYZ-11'], snr: { rx: -3.5, tx: -12.25, txAt: new Date().toISOString() } }, "() => { const r = (id) => document.getElementById(id).getBoundingClientRect(); const h = r('chat-head'); const s = r('snr'); const c = r('m-clear'); return { h: [h.left, h.right], snr: [s.left, s.right], clear: [c.left, c.right], hearRx: document.getElementById('snr-rx').scrollWidth <= document.getElementById('snr-rx').clientWidth + 1 }; }");
      check(n.snr[1] - n.snr[0] >= 120 && n.clear[0] >= n.snr[1] - 0.5 && n.clear[1] <= n.h[1] + 0.5 && n.snr[0] >= n.h[0], `900 px, a long title: S/N ${Math.round(n.snr[1] - n.snr[0])} px wide, Clear inside the bar (${JSON.stringify(n)})`);
      await VIEW(1440, 900);
    });

    await scenario('send-button', 'Send beside the message box: off until linked; it sends as Enter does; Enter as before', async () => {
      await VIEW(1440, 900);
      const READ = "() => { const s = document.getElementById('send-btn'); const m = document.getElementById('message'); if (!s) return null; const a = s.getBoundingClientRect(); const b = m.getBoundingClientRect(); return { label: s.textContent.trim(), type: s.type, inForm: !!s.closest('#form-send'), right: a.left >= b.right - 0.5, disabled: s.disabled, msgOff: m.disabled, ph: m.placeholder, bg: getComputedStyle(s).backgroundColor }; }";
      let s = await withState({}, READ);
      check(s && s.label === 'Send' && s.type === 'submit' && s.inForm && s.right, `Send, a submit button right of the message box (${JSON.stringify(s)})`);
      check(s && s.disabled && s.msgOff, 'not linked: Send and the box off');
      s = await withState({ session: 'connected', peer: 'N3LO-5' }, READ);
      check(s && !s.disabled && !s.msgOff && s.ph === 'Type a message to N3LO-5' && s.bg === C.teal, `linked: on, "${s && s.ph}", teal (${s && s.bg})`);
      // a click sends what is typed (api stubbed: nothing goes on the air)
      const sent = await evalIn(`(() => {
        const was = state; const wasUp = serverUp; const wasApi = api; const sends = [];
        api = (u, b) => { if (u === '/api/send') { sends.push(b); return Promise.resolve({}); } return wasApi(u, b); };
        state = { ...state, vara: 'online', session: 'connected', peer: 'N3LO-5', closing: null, ping: null }; serverUp = true; renderState();
        document.getElementById('message').value = 'hello there';
        document.getElementById('send-btn').click();
        return new Promise((res) => setTimeout(() => { const v = document.getElementById('message').value; api = wasApi; state = was; serverUp = wasUp; renderState(); res({ sends, left: v }); }, 200));
      })()`);
      check(sent.sends.length === 1 && sent.sends[0].text === 'hello there' && sent.left === '', `Send: one /api/send "hello there", the box emptied (${JSON.stringify(sent)})`);
      // a double click sends once (the server slow to answer)
      const twice = await evalIn(`(() => {
        const was = state; const wasUp = serverUp; const wasApi = api; const sends = [];
        api = (u, b) => { if (u === '/api/send') { sends.push(b); return new Promise((res) => setTimeout(() => res({}), 300)); } return wasApi(u, b); };
        state = { ...state, vara: 'online', session: 'connected', peer: 'N3LO-5', closing: null, ping: null }; serverUp = true; renderState();
        document.getElementById('message').value = 'only once';
        document.getElementById('send-btn').click(); document.getElementById('send-btn').click();
        return new Promise((res) => setTimeout(() => { api = wasApi; state = was; serverUp = wasUp; renderState(); res({ sends: sends.length }); }, 600));
      })()`);
      check(twice.sends === 1, `a double click on Send: one /api/send (${twice.sends})`);
      // Enter in the box: the same
      await evalIn(`(() => {
        window.__wasApi = api; window.__sends = []; window.__wasState = state; window.__wasUp = serverUp;
        api = (u, b) => { if (u === '/api/send') { window.__sends.push(b); return Promise.resolve({}); } return window.__wasApi(u, b); };
        state = { ...state, vara: 'online', session: 'connected', peer: 'N3LO-5', closing: null, ping: null }; serverUp = true; renderState();
        const m = document.getElementById('message'); m.value = 'by enter'; m.focus(); return true;
      })()`);
      await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' });
      await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
      await sleep(200);
      const e = await evalIn('(() => { const r = window.__sends.slice(); api = window.__wasApi; state = window.__wasState; serverUp = window.__wasUp; renderState(); return r; })()');
      check(e.length === 1 && e[0].text === 'by enter', `Enter: one /api/send "by enter" (${JSON.stringify(e)})`);
    });

    await scenario('line-look', 'the messages: "HH:MM" (seconds on hover); in Ortoo sent lines teal, broadcasts amber, information lines upright, the link-up line green', async () => {
      await VIEW(1440, 900);
      const at = new Date(2026, 11, 25, 13, 51, 20).getTime();
      const lines = await evalIn(`(() => {
        const add = (e) => { appendLine({ ts: ${at}, ...e }); return document.querySelector('[data-log-id="' + e.id + '"]'); };
        const els = {
          bc: add({ id: 990201, kind: 'rx', peer: 'W6ABC', via: 'broadcast', text: 'Net check-in open on this frequency' }),
          sys: add({ id: 990202, kind: 'sys', text: 'Calling N3LO-5' }),
          up: add({ id: 990203, kind: 'sys', text: 'Connected to N3LO-5 (NARROW)' }),
          rx: add({ id: 990204, kind: 'rx', peer: 'N3LO-5', text: 'Good afternoon, ready for traffic' }),
          tx: add({ id: 990205, kind: 'tx', text: 'Sending the ICS-213 now' }),
        };
        const out = {};
        for (const [k, el] of Object.entries(els)) {
          const s = getComputedStyle(el); const who = el.querySelector('.who'); const ts = el.querySelector('.ts');
          out[k] = { colour: s.color, style: s.fontStyle, ts: ts && ts.textContent, tsTitle: ts && ts.title, who: who ? getComputedStyle(who).fontWeight : null };
        }
        return out;
      })()`);
      check(lines.rx.ts === '13:51 ' && lines.rx.tsTitle === '13:51:20', `the time: "${lines.rx.ts}", on hover "${lines.rx.tsTitle}"`);
      check(lines.tx.colour === C.cyan, `Ortoo: a sent line teal (${lines.tx.colour})`);
      check(lines.bc.colour === C.bc, `Ortoo: a broadcast amber (${lines.bc.colour})`);
      check(lines.sys.style === 'normal' && lines.sys.colour === C.muted, `Ortoo: an information line upright, grey (${lines.sys.style}, ${lines.sys.colour})`);
      check(lines.up.colour === C.green, `Ortoo: "Connected to N3LO-5" green (${lines.up.colour})`);
      check(lines.rx.colour === C.text && Number(lines.rx.who) <= 400, `Ortoo: a received line in the text colour, its call not bold (${lines.rx.colour}, ${lines.rx.who})`);
      // another scheme keeps its look
      const black = await evalIn(`(() => {
        settings = { ...settings, colorTheme: 'black' }; applyDisplay();
        const el = document.querySelector('[data-log-id="990202"]'); const tx = document.querySelector('[data-log-id="990205"] .who');
        const r = { style: getComputedStyle(el).fontStyle, txWho: getComputedStyle(tx).color };
        settings = { ...settings, colorTheme: 'ortoo' }; applyDisplay();
        for (const id of [990201, 990202, 990203, 990204, 990205]) { const e = document.querySelector('[data-log-id="' + id + '"]'); if (e) e.remove(); }
        return r;
      })()`);
      check(black.style === 'italic' && black.txWho === 'rgb(255, 92, 92)', `Black: information lines italic, my call red as before (${JSON.stringify(black)})`);
    });

    await scenario('deliveries-look', 'Deliveries: "DELIVERIES", "n files" (the counts on hover), rows "↑ To" / "↓ From", "HH:MM", the status at the right', async () => {
      await VIEW(1440, 900);
      const at = new Date(2026, 11, 25, 14, 7, 33).getTime();
      const r = await evalIn(`(() => {
        const was = new Map(deliveries);
        const a = { id: 'look-a', ts: ${at}, dir: 'tx', peer: 'N3LO-5', name: 'ICS213_La_Verne_N3LO.json', size: 2867, status: 'delivered', tone: 'ok', text: '✓ Delivered' };
        const b = { id: 'look-b', ts: ${at} - 60000, dir: 'rx', peer: 'W6ABC', name: 'SitRep_W6ABC.json', size: 3482, status: 'received', tone: 'ok', text: '✓ Received' };
        deliveries.clear(); deliveries.set(a.id, a); deliveries.set(b.id, b); renderDeliveries();
        const row = (id) => document.querySelector('li[data-id="' + id + '"]');
        const t = (el, sel) => (el.querySelector(sel) || {}).textContent;
        const ra = row('look-a'); const rb = row('look-b');
        const st = ra.querySelector('.status').getBoundingClientRect(); const rr = ra.getBoundingClientRect();
        const out = {
          title: document.querySelector('.dl-title').innerText.trim(), count: (document.getElementById('dl-count') || {}).textContent,
          tip: document.querySelector('.dl-head').title, dirA: t(ra, '.dir'), dirB: t(rb, '.dir'), time: t(ra, '.time'), timeTip: ra.querySelector('.time').title,
          statusRight: rr.right - st.right <= 20 && getComputedStyle(ra.querySelector('.status')).textAlign === 'right',
          bg: getComputedStyle(document.getElementById('deliveries')).backgroundColor,
        };
        deliveries.delete('look-b'); renderDeliveries(); out.one = (document.getElementById('dl-count') || {}).textContent;
        deliveries.clear(); for (const [k, v] of was) deliveries.set(k, v); renderDeliveries();
        return out;
      })()`);
      check(r.title === 'DELIVERIES' && r.count === '2 files' && r.one === '1 file', `the header: "${r.title}", "${r.count}" ("${r.one}")`);
      check(/^Sent 1 · ✓ 1 /.test(r.tip || ''), `the counts on hover: "${r.tip}"`);
      check(r.dirA === '↑ To' && r.dirB === '↓ From', `rows: "${r.dirA}", "${r.dirB}"`);
      check(r.time === '14:07' && r.timeTip === '14:07:33', `the time "${r.time}", on hover "${r.timeTip}"`);
      check(r.statusRight, 'the status at the right');
      check(r.bg === C.panel, `Ortoo: the panel colour (${r.bg})`);
      // Open folder: hidden and not clickable until the row is hovered or the button has the keyboard
      await evalIn(`(() => { window.__wasDl = new Map(deliveries); deliveries.clear();
        deliveries.set('look-f', { id: 'look-f', ts: Date.now(), dir: 'rx', peer: 'W6ABC', name: 'SitRep_W6ABC.json', size: 3482, status: 'received', tone: 'ok', text: '✓ Received', path: 'C:\\\\temp\\\\x' });
        renderDeliveries(); return true; })()`);
      const F = "(() => { const b = document.querySelector('li[data-id=\"look-f\"] .dl-folder'); if (!b) return null; const s = getComputedStyle(b); const r = b.getBoundingClientRect(); return { op: s.opacity, pe: s.pointerEvents, x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()";
      const al = await evalIn("(() => { const li = document.querySelector('li[data-id=\"look-f\"]'); return { size: li.querySelector('.size').getBoundingClientRect().right, status: li.querySelector('.status').getBoundingClientRect().right }; })()");
      check(Math.abs(al.size - al.status) <= 1, `a row with Open folder: the size flush right under the status (${Math.round(al.size)} / ${Math.round(al.status)})`);
      const f0 = await evalIn(F);
      check(f0 && f0.op === '0' && f0.pe === 'none', `Open folder hidden, not clickable (${JSON.stringify(f0)})`);
      const row = await evalIn("(() => { const r = document.querySelector('li[data-id=\"look-f\"]').getBoundingClientRect(); return { x: r.left + 20, y: r.top + 8 }; })()");
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: row.x, y: row.y });
      await sleep(250);
      const f1 = await evalIn(F);
      check(f1 && f1.op === '1' && f1.pe !== 'none', `the row hovered: shown, clickable (${JSON.stringify(f1)})`);
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 5, y: 5 });
      await sleep(250);
      await evalIn("document.querySelector('li[data-id=\"look-f\"] .dl-folder').focus({ focusVisible: true }), true");
      await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Shift', code: 'ShiftLeft', windowsVirtualKeyCode: 16 });
      await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Shift', code: 'ShiftLeft', windowsVirtualKeyCode: 16 });
      const f2 = await evalIn(F);
      check(f2 && f2.op === '1' && f2.pe !== 'none', `the keyboard on it: shown (${JSON.stringify(f2)})`);
      await evalIn('(() => { document.activeElement.blur(); deliveries.clear(); for (const [k, v] of window.__wasDl) deliveries.set(k, v); renderDeliveries(); return true; })()');
    });

    await scenario('scheme-default', '(fix2) a new install: the old blue scheme (Dark Blue); "Ortoo" still first in Settings > Colour; a scheme saved before is never changed', async () => {
      await VIEW(1440, 900);
      const def = JSON.parse(fs.readFileSync(path.join(REPO, 'settings.default.json'), 'utf8'));
      check(def.colorTheme === 'dark-blue', `settings.default.json: colorTheme "${def.colorTheme}"`);
      const bg = () => evalIn("getComputedStyle(document.getElementById('screen')).backgroundColor");
      const restart = async (extra) => {
        await stopOrtoo();
        startOrtoo(extra);
        await waitFor(async () => !!(await apiState()), 20000, 'Ortoo again');
        await load(`http://127.0.0.1:${HTTP}/`);
        await sleep(500);
      };
      await restart({ colorTheme: undefined }); // a new install: settings.json names none
      check((await evalIn('activeTheme()')) === 'dark-blue' && (await evalIn('settings.colorTheme')) === 'dark-blue' && (await bg()) === 'rgb(10, 10, 46)', `none chosen: Dark Blue (${await evalIn('activeTheme()')}, ${await bg()})`);
      const menu = await evalIn("(buildColourMenu(), [...document.querySelectorAll('#colour-menu [role=\"menuitemradio\"]')].map((b) => ({ label: b.querySelector('.label').textContent, on: b.getAttribute('aria-checked') === 'true' })))");
      check(menu[0] && menu[0].label === 'Ortoo' && !menu[0].on && menu.some((m) => m.label === 'Dark Blue' && m.on), `Colour: "Ortoo" still first, Dark Blue ticked (${menu.map((m) => m.label + (m.on ? '*' : '')).join(', ')})`);
      check(['Black', 'White', 'Dark Blue', 'Nord'].every((n) => menu.some((m) => m.label === n)), 'the other schemes still listed');
      await evalIn("[...document.querySelectorAll('#colour-menu [role=\"menuitemradio\"]')].find((b) => b.querySelector('.label').textContent === 'Ortoo').click(), true");
      check(await becomes(() => readSettings().colorTheme === 'ortoo', 3000), `Ortoo chosen: saved (${readSettings().colorTheme})`);
      check((await bg()) === C.bar, `Ortoo: the messages on ${await bg()}`);
      // a scheme saved before is never changed (Ortoo as new24 saved it, Black, Dark Blue)
      for (const [id, want] of [['ortoo', C.bar], ['black', 'rgb(0, 0, 0)'], ['dark-blue', 'rgb(10, 10, 46)']]) {
        await restart({ colorTheme: id });
        check((await evalIn('activeTheme()')) === id && (await bg()) === want && readSettings().colorTheme === id, `${id} saved before: kept (${await evalIn('activeTheme()')}, ${await bg()}, settings.json ${readSettings().colorTheme})`);
      }
      check((await postSettings({ colorTheme: 'ortoo' })) === 200 && readSettings().colorTheme === 'ortoo', 'POST colorTheme "ortoo": accepted, saved');
      await restart({});
    });

    // ---- (p018 round 2) small fixes, On frequency, the Comms monitor, the panels' sizes ----
    await scenario('small-fixes', 'the S/N bars clear of their numbers; underscores show in underlined file names (the chat and Deliveries)', async () => {
      await VIEW(1440, 900);
      const g = await withState({ session: 'connected', peer: 'N3LO-5', snr: { rx: 18.4, tx: 12.6, txAt: new Date().toISOString() } }, "() => { const gap = (id) => { const b = document.querySelector('#' + id + ' .snr-bars').getBoundingClientRect(); const r = document.createRange(); r.selectNodeContents(document.querySelector('#' + id + ' .snr-bars').nextSibling); return r.getBoundingClientRect().left - b.right; }; return [gap('snr-rx'), gap('snr-tx')]; }");
      check(g.every((x) => x >= 8), `the chat bar: ${g.map((x) => x.toFixed(1)).join(' / ')} px between the bars and the number (8 or more)`);
      const u = await evalIn(`(() => {
        const a = fileLink('Ortoo_test_file.json', 'x'); ui.screen.append(a);
        const d = fileLink('Ortoo_test_file.json', 'y'); d.classList.add('dl-name'); document.querySelector('#deliveries .dl-list, #deliveries').append(d);
        const r = [a, d].map((e) => { const s = getComputedStyle(e); return { off: parseFloat(s.textUnderlineOffset), size: parseFloat(s.fontSize), line: s.textDecorationLine }; });
        a.remove(); d.remove(); return r;
      })()`);
      check(u.every((x) => x.line === 'underline' && x.off / x.size >= 0.25), `the underline below the underscores: offset ${u.map((x) => `${x.off}px of ${x.size}px`).join(', ')} (a quarter of the font or more)`);
    });

    // Heard entries (server.js heardList) for On frequency: minutes ago -> ISO.
    const ofList = (now) => {
      const iso = (min) => new Date(now - min * 60000).toISOString();
      const snr = (db, min, extra = {}) => ({ db, at: iso(min), kind: 'session', repeatedFrom: null, ...extra });
      return [
        { callsign: 'W6ABC', firstHeard: iso(60), lastHeard: iso(19), count: 3, lastInfo: 'Net check-in open', lastOn: 'Broadcast', path: ['N3LO-7'], snr: null, theyHearMe: null },
        { callsign: 'N3LO-5', firstHeard: iso(90), lastHeard: iso(1), count: 12, lastInfo: '', lastOn: 'Connection', path: [], snr: snr(18.4, 1), theyHearMe: { db: 12.6, at: iso(1) } },
        { callsign: 'K6DEF', firstHeard: iso(200), lastHeard: iso(45), count: 2, lastInfo: '', lastOn: 'CQ', path: [], snr: null, theyHearMe: null },
        { callsign: 'N3LO-7', firstHeard: iso(60), lastHeard: iso(8), count: 0, lastInfo: '', lastOn: 'Digipeater', path: [], snr: snr(27.8, 8, { kind: 'broadcast', repeatedFrom: 'W6ABC' }), theyHearMe: { db: 19.4, at: iso(8) } },
        { callsign: 'N3LO-1', firstHeard: iso(40), lastHeard: iso(24), count: 1, lastInfo: '', lastOn: 'Ping', path: [], snr: snr(16.0, 24), theyHearMe: { db: 22.7, at: iso(24) } },
        { callsign: 'K1OLD', firstHeard: iso(300), lastHeard: iso(125), count: 5, lastInfo: '', lastOn: 'Broadcast', path: ['N3LO-8', 'N3LO-7'], snr: null, theyHearMe: null },
      ];
    };
    const OF_READ = `(() => [...document.querySelectorAll('#of-body tr')].filter((tr) => tr.offsetParent !== null).map((tr) => {
      const q = (s) => (tr.querySelector(s) || {}).innerText; const snr = [...tr.querySelectorAll('td.snr')];
      return { call: q('.of-call'), last: q('.of-last'), on: q('.of-on'), path: q('.of-path'), routed: tr.querySelector('.of-path').classList.contains('routed'),
        rx: snr[0] && snr[0].innerText.trim(), tx: snr[1] && snr[1].innerText.trim(), rxTip: snr[0] && snr[0].title, title: tr.title,
        btns: [...tr.querySelectorAll('button')].filter((b) => b.offsetParent !== null).map((b) => b.textContent.trim()) };
    }))()`;
    const hm = (t) => { const d = new Date(t); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
    // (fix2) On frequency with stations in it: with nobody heard it is one line high (a reload empties it)
    const fillHeard = async () => { await evalIn(`(() => { heard = ${JSON.stringify(ofList(Date.now()))}; renderOnFreq(); return true; })()`); await sleep(200); };

    await scenario('onfreq', 'On frequency above the chat, the full width: heard in the last 30 min, newest first, "Show older" for the rest; Station, Last, Last heard on, Path, both S/N; the count on hover', async () => {
      await VIEW(1440, 900);
      await postSettings({ showDeliveries: true, deliveriesWidthPct: 30 });
      await becomes(() => evalIn('settings.showDeliveries === true && settings.deliveriesWidthPct === 30'), 2000);
      const now = Date.now();
      await evalIn(`(() => { heard = ${JSON.stringify(ofList(now))}; renderOnFreq(); return true; })()`);
      await sleep(200);
      const of = await R('onfreq'); const chat = await R('chat'); const dl = await R('deliveries'); const tb = await evalIn("document.querySelector('.toolbar').getBoundingClientRect().bottom");
      check(of && chat && dl && of.t >= tb && of.b < chat.t && near(of.l, chat.l, 1) && near(of.r, dl.r, 1), `above the chat and Deliveries, their full width (${JSON.stringify({ of, chatT: chat && chat.t, chatL: chat && chat.l, dlR: dl && dl.r })})`);
      const head = await evalIn("({ t: document.querySelector('#onfreq .panel-title').innerText.trim(), s: document.querySelector('#onfreq .panel-sub').innerText.trim(), th: [...document.querySelectorAll('#of-table thead th')].map((th) => th.innerText.trim()) })");
      check(head.t === 'ON FREQUENCY' && head.s === 'heard in the last 30 min', `header: "${head.t}" "${head.s}"`);
      check(JSON.stringify(head.th) === JSON.stringify(['Station', 'Last', 'Last heard on', 'Path', 'I hear them', 'They hear me', '']), `columns: ${head.th.join(' | ')}`);
      let rows = await evalIn(OF_READ);
      check(JSON.stringify(rows.map((r) => r.call)) === JSON.stringify(['N3LO-5', 'N3LO-7', 'W6ABC', 'N3LO-1']), `the last 30 min, newest first: ${rows.map((r) => r.call).join(', ')}`);
      const [r5, r7, rw, r1] = rows;
      check(r5.last === hm(now - 60000) && r5.on === 'Connection' && r5.path === 'Direct' && !r5.routed, `N3LO-5: ${JSON.stringify(r5)}`);
      check(r5.rx === '18.4 dB' && r5.tx === '12.6 dB' && /good/.test(r5.rxTip), `N3LO-5's S/N: "${r5.rx}" / "${r5.tx}", the word on hover ("${r5.rxTip}")`);
      check(rw.path === 'W6ABC → N3LO-7 → N3LO' && rw.routed && rw.on === 'Broadcast' && rw.rx === '—' && rw.tx === '—', `W6ABC, through N3LO-7: ${JSON.stringify(rw)}`);
      check(r7.on === 'Digipeater' && r1.on === 'Ping', `"Last heard on": ${r7.on}, ${r1.on}`);
      check(/Heard 12 times/.test(r5.title) && /Heard 1 time\b/.test(r1.title) && /Heard only repeating other stations/.test(r7.title) && /Net check-in open/.test(rw.title), `the count on hover ("${r5.title.split('\n')[0]}", "${r1.title.split('\n')[0]}", "${r7.title.split('\n')[0]}")`);
      check(rows.every((r) => JSON.stringify(r.btns) === JSON.stringify(['Ping', 'Connect', 'Send file'])), `each row: Ping, Connect, Send file (${JSON.stringify(rows[0].btns)})`);
      const gap = await evalIn("(() => { const td = document.querySelector('#of-body tr td.snr'); const b = td.querySelector('.snr-bars').getBoundingClientRect(); const r = document.createRange(); r.selectNodeContents(td.querySelector('.snr-bars').nextSibling); return r.getBoundingClientRect().left - b.right; })()");
      check(gap >= 8, `the bars clear of the number (${gap.toFixed(1)} px)`);
      // Show older
      let older = await evalIn("(() => { const b = document.getElementById('of-older'); return b && b.offsetParent !== null ? b.textContent.trim() : null; })()");
      check(older === 'Show older (2)', `"${older}"`);
      await evalIn("document.getElementById('of-older').click(), true");
      rows = await evalIn(OF_READ);
      check(JSON.stringify(rows.map((r) => r.call)) === JSON.stringify(['N3LO-5', 'N3LO-7', 'W6ABC', 'N3LO-1', 'K6DEF', 'K1OLD']), `older shown: ${rows.map((r) => r.call).join(', ')}`);
      check(rows[5].path === 'K1OLD → N3LO-7 → N3LO-8 → N3LO', `two digipeaters in the order the frame came: "${rows[5].path}"`);
      older = await evalIn("document.getElementById('of-older').textContent.trim()");
      check(older === 'Show only the last 30 min', `then: "${older}"`);
      await evalIn("document.getElementById('of-older').click(), true");
      check((await evalIn(OF_READ)).length === 4, 'and back to the last 30 min');
      // nothing heard lately
      await evalIn(`(() => { heard = ${JSON.stringify(ofList(now).filter((h) => ['K6DEF', 'K1OLD'].includes(h.callsign)))}; renderOnFreq(); return true; })()`);
      const empty = await evalIn("(() => { const e = document.getElementById('of-empty'); return e && e.offsetParent !== null ? e.textContent.trim() : null; })()");
      check(empty === 'No stations heard in the last 30 min.' && (await evalIn(OF_READ)).length === 0, `none in 30 min: "${empty}", "Show older (2)" still there: ${await evalIn("document.getElementById('of-older').textContent.trim()")}`);
      // the server's 'heard' event redraws it
      await evalIn(`(() => { heard = ${JSON.stringify(ofList(now))}; renderOnFreq(); return true; })()`);
    });

    // (p019 new26) the rows' Connect and Send file are greyed with the modem offline (as the toolbar's): the
    // page's modem online for a click on them (this test has no modem), then back as it was.
    const OF_ONLINE = "(window.__ofWas = window.__ofWas || { vara: state.vara, up: serverUp }, state = { ...state, vara: 'online' }, serverUp = true, syncOnFreqPing(), true)";
    const OF_BACK = "(window.__ofWas && (state = { ...state, vara: window.__ofWas.vara }, serverUp = window.__ofWas.up, window.__ofWas = null, renderState()), true)";
    await scenario('onfreq-actions', 'On frequency: Ping starts at once (direct), Connect and Send file open their dialogs filled in; Ping only while idle and online', async () => {
      await VIEW(1440, 900);
      const now = Date.now();
      const r = await evalIn(`(() => {
        heard = ${JSON.stringify(ofList(now))}; renderOnFreq();
        const row = (c) => [...document.querySelectorAll('#of-body tr')].find((tr) => tr.querySelector('.of-call').innerText === c);
        const was = state; const wasUp = serverUp; const wasApi = api; const pings = [];
        api = (u, b) => { if (u === '/api/ping') { pings.push(b); return Promise.resolve({ ok: true }); } return wasApi(u, b); };
        state = { ...state, vara: 'online', session: 'idle', ping: null, levelTest: null }; serverUp = true; renderState();
        const on = !row('W6ABC').querySelector('.of-ping').disabled;
        row('W6ABC').querySelector('.of-ping').click();
        return new Promise((res) => setTimeout(() => {
          const open = [...document.querySelectorAll('dialog[open]')].map((d) => d.id);
          state = { ...state, session: 'connected', peer: 'N3LO-5' }; renderState();
          const linked = { off: row('W6ABC').querySelector('.of-ping').disabled, tip: row('W6ABC').querySelector('.of-ping').title };
          state = { ...state, session: 'idle', vara: 'offline' }; renderState();
          const offline = row('W6ABC').querySelector('.of-ping').disabled;
          api = wasApi; state = was; serverUp = wasUp; renderState();
          res({ on, pings, open, linked, offline });
        }, 300));
      })()`);
      check(r.on && r.pings.length === 1 && r.pings[0].target === 'W6ABC' && !r.pings[0].via1 && !r.pings[0].via2 && r.open.length === 0, `Ping: one /api/ping to W6ABC, direct, no dialog (${JSON.stringify(r)})`);
      check(r.linked.off && /link/i.test(r.linked.tip) && r.offline, `Ping off while linked ("${r.linked.tip}") and with the modem offline`);
      await evalIn(OF_ONLINE);
      await evalIn("[...document.querySelectorAll('#of-body tr')].find((tr) => tr.querySelector('.of-call').innerText === 'N3LO-5').querySelector('.of-connect').click(), true");
      await sleep(200);
      const c = await evalIn("({ open: [...document.querySelectorAll('dialog[open]')].map((d) => d.id), target: document.getElementById('target').value })");
      check(JSON.stringify(c.open) === '["dlg-connect"]' && c.target === 'N3LO-5', `Connect: the Connect dialog, N3LO-5 filled in (${JSON.stringify(c)})`);
      await evalIn("document.getElementById('dlg-connect').close(), true");
      await evalIn("[...document.querySelectorAll('#of-body tr')].find((tr) => tr.querySelector('.of-call').innerText === 'W6ABC').querySelector('.of-sendfile').click(), true");
      await sleep(200);
      const s = await evalIn("({ open: [...document.querySelectorAll('dialog[open]')].map((d) => d.id), to: (document.getElementById('sf-to') || {}).value })");
      check(JSON.stringify(s.open) === '["dlg-sendfile"]' && s.to === 'W6ABC', `Send file: Send File, To W6ABC (${JSON.stringify(s)})`);
      await evalIn("document.getElementById('dlg-sendfile').close(), true");
      await evalIn(OF_BACK);
    });

    // A Comms monitor line, as the server sends it ('monitor' event).
    const monLine = (id, at, kind, db, text) => ({ id, ts: at, kind, db, text });
    await scenario('monitor', 'the Comms monitor: off by default; the top bar toggles it (remembered); under the chat; time with seconds, kind, S/N, raw text; filter; S/N filled in later; the last 500; Copy; × closes it', async () => {
      await VIEW(1440, 900);
      check(readSettings().showMonitor !== true && (await evalIn('settings.showMonitor')) === false, `off by default (settings.json: ${readSettings().showMonitor}, page: ${await evalIn('settings.showMonitor')})`);
      const tog = () => evalIn("(() => { const b = document.getElementById('m-monitor'); return b ? { text: b.innerText.trim(), pressed: b.getAttribute('aria-pressed'), inTop: !!b.closest('.menubar'), dot: getComputedStyle(b.querySelector('.dot')).backgroundColor } : null; })()");
      let t = await tog();
      check(t && t.text === 'Comms Monitor' && t.pressed === 'false' && t.inTop && !(await R('monitor')), `the top bar's "Comms Monitor", not pressed, no panel (${JSON.stringify(t)})`);
      await evalIn("document.getElementById('m-monitor').click(), true");
      await sleep(300);
      t = await tog();
      const m = await R('monitor'); const chat = await R('chat');
      check(t.pressed === 'true' && t.dot === C.green && m && m.t > chat.b && near(m.l, chat.l, 1) && near(m.r, chat.r, 1), `on: under the chat, its width; the dot green (${JSON.stringify({ t, m, chat })})`);
      check(await becomes(() => readSettings().showMonitor === true, 3000), 'saved: showMonitor true');
      await reloadPage();
      check(!!(await R('monitor')) && (await tog()).pressed === 'true', 'after a reload: still on');
      const at = new Date(2026, 11, 25, 13, 51, 20).getTime();
      const L = [monLine(1, at, 'BCST', 21.4, 'W6ABC via N3LO-7: Net check-in open on this frequency'), monLine(2, at + 45000, 'BCST', null, 'N3LO-7: Checked in, digipeater is on'),
        monLine(3, at + 412000, 'CQ', 6.2, 'K6DEF: CQ'), monLine(4, at + 500000, 'TX', null, 'N3LO: CQ')];
      const lines = await evalIn(`(() => { monLines = []; for (const l of ${JSON.stringify(L)}) monitorIn(l);
        return [...document.querySelectorAll('#mon-list .mon-line')].map((e) => ({ time: e.querySelector('.mon-time').textContent, kind: e.querySelector('.mon-kind').textContent, kc: getComputedStyle(e.querySelector('.mon-kind')).color, snr: e.querySelector('.mon-snr').textContent.trim(), text: e.querySelector('.mon-text').textContent, font: getComputedStyle(e).fontFamily })); })()`);
      check(lines.length === 4 && lines[0].time === '13:51:20' && lines[0].kind === 'BCST' && lines[0].snr === '21.4 dB' && lines[0].text === 'W6ABC via N3LO-7: Net check-in open on this frequency', `a line: ${JSON.stringify(lines[0])}`);
      check(lines[1].snr === '—' && lines[3].kind === 'TX' && lines[3].snr === '—' && lines[2].kind === 'CQ' && lines[2].snr === '6.2 dB', `no reading: "—"; CQ, TX (${lines.map((l) => `${l.kind} ${l.snr}`).join(', ')})`);
      check(lines[0].kc === C.bc && lines[2].kc === C.cyan && /Consolas|monospace/i.test(lines[0].font), `BCST amber as broadcasts in the messages, CQ teal, monospace (${lines[0].kc}, ${lines[2].kc})`);
      await evalIn('monitorSn({ id: 2, db: 27.6 }), true');
      check((await evalIn("document.querySelectorAll('#mon-list .mon-line')[1].querySelector('.mon-snr').textContent.trim()")) === '27.6 dB', 'the S/N filled in when it comes');
      const opts = await evalIn("[...document.querySelectorAll('#mon-filter option')].filter((o) => !o.hidden).map((o) => o.textContent)"); // (round 2) "Calls" only with a modem that reports them (links-test)
      check(JSON.stringify(opts) === JSON.stringify(['Everything', 'Broadcasts', 'CQ', 'Our TX']), `filter: ${opts.join(' | ')}`);
      const shown = async (v) => evalIn(`(() => { const f = document.getElementById('mon-filter'); f.value = ${JSON.stringify(v)}; f.dispatchEvent(new Event('change')); return [...document.querySelectorAll('#mon-list .mon-line')].filter((e) => e.offsetParent !== null).map((e) => e.querySelector('.mon-kind').textContent); })()`);
      check(JSON.stringify(await shown('BCST')) === '["BCST","BCST"]' && JSON.stringify(await shown('CQ')) === '["CQ"]' && JSON.stringify(await shown('TX')) === '["TX"]', 'Broadcasts, CQ, Our TX: only those');
      // Copy: the lines shown, as text
      const cp = await evalIn(`(() => { Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: (t) => { window.__copied = t; return Promise.resolve(); } } });
        const f = document.getElementById('mon-filter'); f.value = 'all'; f.dispatchEvent(new Event('change'));
        document.getElementById('mon-copy').click(); return new Promise((res) => setTimeout(() => res(window.__copied), 200)); })()`);
      const cl = String(cp || '').split('\n');
      check(cl.length === 4 && cl[0] === '13:51:20  BCST  21.4 dB  W6ABC via N3LO-7: Net check-in open on this frequency' && cl[3] === '13:59:40  TX          —  N3LO: CQ', `Copy: the 4 lines as text (${JSON.stringify(cl)})`);
      // the last 500
      const n = await evalIn(`(() => { for (let i = 0; i < 520; i++) monitorIn({ id: 100 + i, ts: Date.now(), kind: 'BCST', db: 10, text: 'line ' + i }); return { mem: monLines.length, dom: document.querySelectorAll('#mon-list .mon-line').length, first: monLines[0].text }; })()`);
      check(n.mem === 500 && n.dom === 500 && n.first === 'line 20', `the last 500 only (${JSON.stringify(n)})`);
      // ×: off, saved
      await evalIn("document.getElementById('mon-close').click(), true");
      await sleep(300);
      check(!(await R('monitor')) && (await tog()).pressed === 'false', '×: the monitor closed, the toggle not pressed');
      check(await becomes(() => readSettings().showMonitor === false, 3000), 'saved: showMonitor false');
      check((await postSettings({ showMonitor: 'yes' })) === 400, 'POST showMonitor "yes": refused');
    });

    await scenario('panel-sizes', 'On frequency and the Comms monitor resize by dragging, sizes remembered; in a small window the monitor shrinks first, then On frequency; the chat keeps 6 lines and its input row', async () => {
      await VIEW(1440, 900);
      await postSettings({ showMonitor: true });
      await becomes(() => evalIn('settings.showMonitor === true'), 2000);
      await fillHeard();
      await sleep(300);
      const ofH = async () => ((await R('onfreq')) || {}).h; const monH = async () => ((await R('monitor')) || {}).h;
      const o0 = await ofH();
      check(near(o0, 900 * 0.25, 2), `On frequency 25 % of the window height (${o0} px)`);
      await drag('of-splitter', 0, 60);
      const o1 = await ofH();
      check(near(o1, o0 + 60, 3), `dragged 60 px down: ${o0} -> ${o1} px`);
      check(await becomes(() => near(readSettings().onFreqHeightPct, (o1 / 900) * 100, 0.3), 3000), `saved: onFreqHeightPct ${readSettings().onFreqHeightPct}`);
      await drag('of-splitter', 0, -60);
      const m0 = await monH();
      // (at 1440x900 the chat is at its 6 lines already: the monitor can only give room)
      await drag('mon-splitter', 0, 30);
      const m1 = await monH();
      check(near(m1, m0 - 30, 3), `the monitor dragged 30 px down: ${m0} -> ${m1} px`);
      check(await becomes(() => near(readSettings().monitorHeightPct, (m1 / 900) * 100, 0.3), 3000), `saved: monitorHeightPct ${readSettings().monitorHeightPct}`);
      await reloadPage();
      await fillHeard();
      check(near(await monH(), m1, 2) && near(await ofH(), o0, 2), `after a reload: the same sizes (${await ofH()}, ${await monH()})`);
      check((await postSettings({ monitorHeightPct: 3 })) === 400 && (await postSettings({ onFreqHeightPct: 95 })) === 400, 'sizes outside 5-90 %: refused (fix2: a drag may leave the chat 2 lines)');
      // small windows: the monitor gives way first, then On frequency; sizes dragged (fix2) leave the chat 2
      // lines and its input row, automatic ones 6
      for (const auto of [false, true]) {
        if (auto) { await postSettings({ onFreqHeightPct: null, monitorHeightPct: null }); await becomes(() => evalIn('settings.monitorHeightPct === null'), 2000); }
        const savedOf = (await evalIn('settings.onFreqHeightPct')) || 25; const savedMon = (await evalIn('settings.monitorHeightPct')) || 22;
        for (const [w, h] of [[1440, 900], [1035, 690], [1035, 600], [1035, 520], [880, 700]]) {
          await VIEW(w, h);
          await sleep(300);
          const of = await ofH(); const mon = await monH(); const lines = await chatLines();
          const inBar = await evalIn('(() => { const r = document.querySelector(".inputbar").getBoundingClientRect(); return r.bottom <= innerHeight && r.height > 30; })()');
          const ofWant = (savedOf / 100) * h; const monWant = (savedMon / 100) * h;
          check(lines >= (auto ? 6 : 2) && inBar, `${auto ? 'automatic' : 'dragged'} sizes, ${w}x${h}: the chat ${lines} lines (${auto ? 6 : 2} or more), its input row shown`);
          check(!(of < ofWant - 2 && mon > (await evalIn("document.querySelector('#monitor .panel-head').offsetHeight")) + 4), `${w}x${h}: the monitor gives way first (On frequency ${Math.round(of)}/${Math.round(ofWant)}, monitor ${Math.round(mon)}/${Math.round(monWant)})`);
        }
      }
      await VIEW(880, 800);
      await sleep(300);
      const o = await R('onfreq'); const c = await R('chat'); const mo = await R('monitor'); const d = await R('deliveries');
      check(o.b < c.t && c.b < mo.t && mo.b < d.t && near(o.l, d.l, 1), `under 900 px: On frequency, the chat, the monitor, Deliveries, top to bottom (${[o, c, mo, d].map((x) => Math.round(x.t)).join(', ')})`);
      await VIEW(1440, 900);
      await postSettings({ showMonitor: false, onFreqHeightPct: null, monitorHeightPct: null });
      await becomes(() => evalIn('settings.showMonitor === false'), 2000);
    });

    await scenario('review-r2', '(p018 round 2 review) the monitor follows the newest line when shown; the panel splitters give a value; a drag stops at 60 %; a reload keeps lines that came meanwhile; Copy refused selects the lines; On frequency waits for a click', async () => {
      await VIEW(1440, 900);
      await postSettings({ showMonitor: false, onFreqHeightPct: null, monitorHeightPct: null });
      await becomes(() => evalIn('settings.showMonitor === false'), 2000);
      await fillHeard();
      // 1. lines come while hidden; shown: the newest in view, and it keeps following
      await evalIn("(() => { monLines = []; renderMonitor(); for (let i = 1; i <= 60; i++) monitorIn({ id: 1000 + i, ts: Date.now(), kind: 'BCST', db: 10, text: 'hidden ' + i }); return true; })()");
      await evalIn("document.getElementById('m-monitor').click(), true");
      await sleep(300);
      const atEnd = "(() => { const l = document.getElementById('mon-list'); return l.clientHeight > 0 && l.scrollHeight - l.scrollTop - l.clientHeight < 8; })()";
      check(await evalIn(atEnd), 'shown: the newest line in view');
      await evalIn("monitorIn({ id: 1061, ts: Date.now(), kind: 'CQ', db: 5, text: 'after' }), true");
      await sleep(100);
      check(await evalIn(atEnd), 'a new line: still following');
      // 3. the splitters: a number for a screen reader
      const av = (id) => evalIn(`(() => { const s = document.getElementById('${id}'); return { now: s.getAttribute('aria-valuenow'), min: s.getAttribute('aria-valuemin'), max: s.getAttribute('aria-valuemax') }; })()`);
      for (const [id, panel] of [['of-splitter', 'onfreq'], ['mon-splitter', 'monitor']]) {
        const a = await av(id); const h = (await R(panel)).h;
        check(a.now !== null && Math.abs(Number(a.now) - Math.round((h / 900) * 100)) <= 1 && Number(a.min) === 5 && Number(a.max) <= 90 && Number(a.max) >= Number(a.now), `${id}: value ${a.now} (${Math.round(h)} px), range ${a.min}-${a.max}`);
      }
      // 4. a drag far down stops where the chat keeps 2 lines (fix2; 60 % before): no jump when it is saved
      await postSettings({ showMonitor: false });
      await becomes(() => evalIn('settings.showMonitor === false'), 2000);
      await VIEW(1440, 1400);
      await sleep(300);
      const sp = await R('of-splitter'); const sx = sp.l + sp.w / 2; const sy = sp.t + sp.h / 2;
      await mouse('mousePressed', sx, sy);
      for (let i = 1; i <= 5; i++) await mouse('mouseMoved', sx, sy + i * 200);
      const d1 = (await R('onfreq')).h; // still held: what the drag shows
      await mouse('mouseReleased', sx, sy + 1000);
      await sleep(800);
      const d2 = (await R('onfreq')).h;
      const lines4 = await chatLines();
      check(lines4 === 2 && Math.abs(d2 - d1) <= 1, `dragged far down: ${Math.round(d1)} px, the chat ${lines4} lines (2), then ${Math.round(d2)} px`);
      await postSettings({ onFreqHeightPct: null });
      await VIEW(1440, 900);
      await sleep(300);
      // 6. a line that comes while /api/monitor is on its way is kept
      const kept = await evalIn(`(async () => {
        const was = api; let res; api = (u, b) => (u === '/api/monitor' ? new Promise((r) => { res = r; }) : was(u, b));
        try {
          monLines = []; renderMonitor();
          const p = loadMonitor();
          monitorIn({ id: 2, ts: Date.now(), kind: 'TX', db: null, text: 'meanwhile' });
          res([{ id: 1, ts: Date.now(), kind: 'CQ', db: 3, text: 'before' }]);
          await p;
          return monLines.map((l) => l.id);
        } finally { api = was; }
      })()`);
      check(JSON.stringify(kept) === '[1,2]', `reload: ${JSON.stringify(kept)} (the line that came meanwhile kept)`);
      // 7. Copy refused: the lines selected, for Ctrl+C
      await postSettings({ showMonitor: true });
      await becomes(() => evalIn('settings.showMonitor === true'), 2000);
      const sel = await evalIn(`(async () => {
        Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: () => Promise.reject(new Error('refused')) } });
        document.getElementById('mon-copy').click();
        await new Promise((r) => setTimeout(r, 200));
        const s = getSelection();
        return { text: s.toString(), inList: s.rangeCount > 0 && document.getElementById('mon-list').contains(s.getRangeAt(0).commonAncestorContainer) };
      })()`);
      check(sel.inList && /meanwhile/.test(sel.text), `refused: the lines selected (${JSON.stringify(sel.text.slice(0, 60))})`);
      await evalIn('getSelection().removeAllRanges(), true');
      // 2. a redraw while the mouse is down on a row's button waits: the click is not lost
      const now = Date.now();
      await evalIn(`(() => { heard = [{ callsign: 'W6ABC', firstHeard: new Date(${now} - 600000).toISOString(), lastHeard: new Date(${now} - 60000).toISOString(), count: 2, lastInfo: '', lastOn: 'CQ', path: [], snr: null, theyHearMe: null }]; renderOnFreq(); window.__b = document.querySelector('#of-body .of-connect'); return true; })()`);
      await evalIn(OF_ONLINE);
      const b = await evalIn("(() => { const r = window.__b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()");
      await mouse('mousePressed', b.x, b.y);
      await evalIn('renderOnFreq(), true');
      const same = await evalIn('window.__b.isConnected');
      await mouse('mouseReleased', b.x, b.y);
      await sleep(200);
      const opened = await evalIn("document.getElementById('dlg-connect').open && document.getElementById('target').value");
      check(same && opened === 'W6ABC', `the button kept while pressed (${same}); the click opened Connect with ${JSON.stringify(opened)}`);
      await evalIn("document.getElementById('dlg-connect').close(), true");
      await sleep(100);
      check(!(await evalIn('window.__b.isConnected')), 'redrawn once the mouse is up');
      await evalIn(OF_BACK);
      await postSettings({ showMonitor: false, onFreqHeightPct: null, monitorHeightPct: null });
      await becomes(() => evalIn('settings.showMonitor === false'), 2000);
    });

    await scenario('events', '(p018 round 2, mutations) the server\'s events reach the page: heard redraws On frequency, monitor adds a line, monitor-sn fills its S/N; a redraw keeps the keyboard on the row\'s button', async () => {
      await VIEW(1440, 900);
      await postSettings({ showMonitor: true });
      await becomes(() => evalIn('settings.showMonitor === true'), 2000);
      // the page's EventSource, kept where the test can reach it (only for this reload)
      const { identifier } = await send('Page.addScriptToEvaluateOnNewDocument', { source: 'window.__es = []; { const E = window.EventSource; window.EventSource = class extends E { constructor(...a) { super(...a); window.__es.push(this); } }; }' });
      try {
        await reloadPage();
        await becomes(() => evalIn('window.__es.length > 0 && window.__es[window.__es.length - 1].readyState === 1'), 5000);
        const fire = (type, data) => evalIn(`(() => { const es = window.__es[window.__es.length - 1]; es.dispatchEvent(new MessageEvent(${JSON.stringify(type)}, { data: ${JSON.stringify(JSON.stringify(data))} })); return true; })()`);
        const at = new Date(Date.now() - 60000).toISOString();
        await fire('heard', [{ callsign: 'K7EVT', firstHeard: at, lastHeard: at, count: 1, lastInfo: '', lastOn: 'CQ', path: [], snr: null, theyHearMe: null }]);
        check(await becomes(() => evalIn("[...document.querySelectorAll('#of-body .of-call')].some((c) => c.textContent === 'K7EVT')"), 2000), "'heard': K7EVT in On frequency");
        await fire('monitor', { id: 9001, ts: Date.now(), kind: 'CQ', db: null, text: 'K7EVT: CQ' });
        const ln = "document.querySelector('#mon-list .mon-line[data-id=\"9001\"]')";
        check(await becomes(() => evalIn(`!!${ln}`), 2000), "'monitor': the line shown");
        await fire('monitor-sn', { id: 9001, db: 12.3 });
        check(await becomes(() => evalIn(`(${ln}.querySelector('.mon-snr') || {}).textContent === '12.3 dB'`), 2000), `'monitor-sn': its S/N filled in ("${await evalIn(`(${ln}.querySelector('.mon-snr') || {}).textContent`)}")`);
        // the keyboard stays on the row's button through a redraw (the list comes again with every reading)
        await evalIn(OF_ONLINE);
        await evalIn("document.querySelector('#of-body tr[data-call=\"K7EVT\"] .of-connect').focus(), true");
        await fire('heard', [{ callsign: 'K7EVT', firstHeard: at, lastHeard: at, count: 2, lastInfo: '', lastOn: 'CQ', path: [], snr: null, theyHearMe: null }]);
        await sleep(200);
        const f = await evalIn("(() => { const a = document.activeElement; return a && a.closest('#of-body tr') ? `${a.closest('tr').dataset.call} ${a.className}` : (a && (a.id || a.tagName)); })()");
        check(f === 'K7EVT of-connect', `a redraw: the focus still on K7EVT's Connect (${f})`);
        await evalIn(OF_BACK);
      } finally {
        await send('Page.removeScriptToEvaluateOnNewDocument', { identifier });
        await postSettings({ showMonitor: false });
        await reloadPage();
      }
    });

    // ------------------------------------------------------------ p018 round 3 --
    await scenario('scrollbars', '(p018 round 3) On frequency and the Comms Monitor have the same thin scrollbar as the chat and Deliveries', async () => {
      await VIEW(1440, 900);
      await postSettings({ showMonitor: true });
      await becomes(() => evalIn('settings.showMonitor === true'), 2000);
      const now = Date.now();
      const many = Array.from({ length: 30 }, (_, i) => ({ callsign: `K${i}SCR`, firstHeard: new Date(now - 60000).toISOString(), lastHeard: new Date(now - 60000 - i * 1000).toISOString(), count: 1, lastInfo: '', lastOn: 'CQ', path: [], snr: null, theyHearMe: null }));
      const w = await evalIn(`(() => {
        heard = ${JSON.stringify(many)}; renderOnFreq();
        for (let i = 0; i < 80; i++) { appendLine({ id: 995000 + i, ts: Date.now(), kind: 'sys', text: 'scrollbar line ' + i }); monitorIn({ id: 995000 + i, ts: Date.now(), kind: 'BCST', db: 10, text: 'K1SCR: scrollbar line ' + i }); }
        for (let i = 0; i < 30; i++) { const d = { id: 'scr-' + i, ts: Date.now() - i * 1000, day: '', dir: 'rx', peer: 'K1SCR', name: 'scroll_' + i + '.json', size: 100, status: 'saved', text: 'Saved', tone: 'ok' }; deliveries.set(d.id, d); }
        renderDeliveries();
        return new Promise((res) => requestAnimationFrame(() => res(['.of-scroll', '#mon-list', '#screen', '.dl-scroll'].map((s) => {
          const e = document.querySelector(s); const cs = getComputedStyle(e);
          return { s, over: e.scrollHeight > e.clientHeight, bar: e.offsetWidth - e.clientWidth - parseFloat(cs.borderLeftWidth) - parseFloat(cs.borderRightWidth) };
        }))));
      })()`);
      for (const x of w) check(x.over && x.bar === 12, `${x.s}: a 12 px scrollbar when its list is longer than the panel (${JSON.stringify(x)})`);
      const rules = await evalIn(`(() => { const all = [...document.styleSheets].flatMap((s) => [...s.cssRules]).map((r) => r.selectorText || ''); return ['.of-scroll', '.mon-list'].map((s) => ['::-webkit-scrollbar-thumb', '::-webkit-scrollbar-track'].every((p) => all.some((t) => t.split(',').some((x) => x.trim() === s + p)))); })()`);
      check(rules.every(Boolean), `the same thumb and track as the chat's (${JSON.stringify(rules)})`);
      const thumbs = await evalIn(`(() => { const all = [...document.styleSheets].flatMap((s) => [...s.cssRules]);
        const of = (sel) => { const r = all.find((x) => (x.selectorText || '').split(',').some((t) => t.trim() === sel)); return r ? r.style.cssText : null; };
        return ['.screen', '.of-scroll', '.mon-list'].map((s) => of(s + '::-webkit-scrollbar-thumb')); })()`);
      check(thumbs.every((t) => t && /background(-color)?: var\(--scr-faint\)/.test(t) && /border-radius: 6px/.test(t) && /border: 3px solid/.test(t)), `the thumb: the chat's colour, 3 px round it, 6 px rounding (${JSON.stringify(thumbs)})`);
      await postSettings({ showMonitor: false });
      await reloadPage();
    });

    await scenario('chat-stick', '(p018 round 3) when the chat gets smaller (Monitor on, a splitter dragged, the window resized) it stays on the newest line, unless scrolled back to read', async () => {
      await VIEW(1440, 1200); // tall: the chat has room to give at each step
      await postSettings({ showMonitor: false, onFreqHeightPct: null, monitorHeightPct: null });
      await becomes(() => evalIn('settings.showMonitor === false'), 2000);
      await fillHeard();
      await evalIn("(() => { for (let i = 0; i < 60; i++) appendLine({ id: 996000 + i, ts: Date.now(), kind: 'sys', text: 'stick line ' + i }); ui.screen.scrollTop = ui.screen.scrollHeight; return true; })()");
      await sleep(200);
      const gap = () => evalIn('Math.round(ui.screen.scrollHeight - ui.screen.scrollTop - ui.screen.clientHeight)');
      const newest = () => evalIn("(() => { const l = document.querySelector('[data-log-id=\"996059\"]').getBoundingClientRect(); const s = ui.screen.getBoundingClientRect(); return l.bottom <= s.bottom + 1 && l.top >= s.top - 1; })()");
      check((await gap()) <= 1 && await newest(), `at the newest line to start with (gap ${await gap()})`);
      const h0 = (await R('chat')).h;
      await evalIn("document.getElementById('m-monitor').click(), true");
      await becomes(() => evalIn('settings.showMonitor === true'), 2000);
      await sleep(300);
      check((await R('chat')).h < h0 - 40 && (await gap()) <= 1 && await newest(), `Monitor on: the chat smaller (${h0} -> ${(await R('chat')).h} px), still on the newest line (gap ${await gap()})`);
      const h1 = (await R('chat')).h;
      await drag('of-splitter', 0, 60);
      await sleep(200);
      check((await R('chat')).h < h1 - 20 && (await gap()) <= 1 && await newest(), `On frequency dragged bigger: still on the newest line (gap ${await gap()})`);
      await VIEW(1440, 760);
      await sleep(300);
      check((await gap()) <= 1 && await newest(), `the window made smaller: still on the newest line (gap ${await gap()})`);
      // scrolled back to read: stays where the reader is
      await evalIn('(() => { ui.screen.scrollTop = 200; ui.screen.dispatchEvent(new Event(\"scroll\")); return true; })()');
      await sleep(100);
      const top0 = await evalIn('ui.screen.scrollTop');
      await VIEW(1440, 700);
      await sleep(300);
      check((await evalIn('ui.screen.scrollTop')) === top0 && (await gap()) > 40, `scrolled back: the window made smaller keeps the place (${top0} -> ${await evalIn('ui.screen.scrollTop')})`);
      await evalIn("document.getElementById('m-monitor').click(), true");
      await sleep(300);
      await evalIn("document.getElementById('m-monitor').click(), true");
      await sleep(300);
      check((await evalIn('ui.screen.scrollTop')) === top0, `scrolled back: the Monitor off and on keeps the place (${await evalIn('ui.screen.scrollTop')})`);
      await VIEW(1440, 900);
      await postSettings({ showMonitor: false, onFreqHeightPct: null, monitorHeightPct: null });
      await reloadPage();
    });

    await scenario('connect-grey', '(p018 round 3) On frequency: Connect greyed while linked or calling, like Ping, the reason in its tooltip; Send file as Send File allows', async () => {
      await VIEW(1440, 900);
      const r = await evalIn(`(() => {
        heard = ${JSON.stringify(ofList(Date.now()))}; renderOnFreq();
        const row = (c) => [...document.querySelectorAll('#of-body tr')].find((tr) => tr.querySelector('.of-call').innerText === c);
        const was = state; const wasUp = serverUp; serverUp = true;
        const read = () => { const r = row('W6ABC'); const b = (c) => ({ off: r.querySelector(c).disabled, tip: r.querySelector(c).title }); return { connect: b('.of-connect'), ping: b('.of-ping'), send: b('.of-sendfile') }; };
        const out = {};
        for (const [k, s] of [['idle', { session: 'idle' }], ['calling', { session: 'connecting', peer: 'N3LO-5' }], ['linked', { session: 'connected', peer: 'N3LO-5' }], ['closing', { session: 'disconnecting', peer: 'N3LO-5' }]]) {
          state = { ...state, vara: 'online', ping: null, levelTest: null, ...s }; renderState(); out[k] = read();
        }
        state = { ...state, session: 'idle', vara: 'online', ping: { target: 'K6DEF' } }; renderState(); out.ping = read();
        state = was; serverUp = wasUp; renderState();
        return out;
      })()`);
      check(!r.idle.connect.off && r.idle.connect.tip === 'Connect to W6ABC (target only: paths heard here are Ortoo relays, not digipeaters)', `idle: Connect on ("${r.idle.connect.tip}")`);
      check(r.calling.connect.off && r.calling.connect.tip === 'Not while calling N3LO-5 (Cancel call first)', `calling: Connect greyed ("${r.calling.connect.tip}")`);
      check(r.linked.connect.off && r.linked.connect.tip === 'Not while linked with N3LO-5 (Disconnect first)', `linked: Connect greyed ("${r.linked.connect.tip}")`);
      check(r.closing.connect.off && r.closing.connect.tip === 'Not while the link with N3LO-5 is closing', `closing: Connect greyed ("${r.closing.connect.tip}")`);
      check(r.calling.ping.off && r.linked.ping.off, 'Ping greyed then too, as before');
      check(!r.linked.send.off && !r.calling.send.off && !r.idle.send.off, `Send file: on while linked or calling, as Send File (${JSON.stringify([r.linked.send, r.calling.send])})`);
      check(r.ping.send.off && /Not while pinging K6DEF/.test(r.ping.send.tip) && !r.ping.connect.off, `during a ping: Send file greyed as before, Connect not linked (${JSON.stringify(r.ping)})`);
      // a greyed Connect opens nothing
      const opened = await evalIn(`(() => { const was = state; state = { ...state, vara: 'online', session: 'connected', peer: 'N3LO-5' }; renderState();
        [...document.querySelectorAll('#of-body tr')].find((tr) => tr.querySelector('.of-call').innerText === 'W6ABC').querySelector('.of-connect').click();
        const o = document.getElementById('dlg-connect').open; state = was; renderState(); return o; })()`);
      check(!opened, 'a greyed Connect opens nothing');
    });

    await scenario('row-offline', "(p019 new26) On frequency: the rows' Connect and Send file greyed under the toolbar's rules (modem offline or connecting, Ortoo not answering), with the toolbar's reasons", async () => {
      await VIEW(1440, 900);
      const r = await evalIn(`(() => {
        heard = ${JSON.stringify(ofList(Date.now()))}; renderOnFreq();
        const row = (c) => [...document.querySelectorAll('#of-body tr')].find((tr) => tr.querySelector('.of-call').innerText === c);
        const was = state; const wasUp = serverUp;
        const b = (el) => ({ off: el.disabled, tip: el.title });
        const read = () => { const r = row('W6ABC'); return { connect: b(r.querySelector('.of-connect')), send: b(r.querySelector('.of-sendfile')), tConnect: b(document.getElementById('m-connect')), tSend: b(document.getElementById('m-sendfile')) }; };
        const out = {};
        for (const [k, up, s] of [['offline', true, { vara: 'offline' }], ['modemConnecting', true, { vara: 'connecting' }], ['noServer', false, { vara: 'online' }], ['online', true, { vara: 'online' }]]) {
          serverUp = up; state = { ...state, session: 'idle', ping: null, levelTest: null, transfer: null, ...s }; renderState(); out[k] = read();
        }
        state = was; serverUp = wasUp; renderState();
        return out;
      })()`);
      for (const k of ['offline', 'modemConnecting', 'noServer']) {
        const x = r[k];
        check(x.tConnect.off && x.connect.off && x.connect.tip === x.tConnect.tip, `${k}: the row's Connect greyed with the toolbar's reason ("${x.connect.tip}" / "${x.tConnect.tip}")`);
        check(x.tSend.off && x.send.off && x.send.tip === x.tSend.tip, `${k}: the row's Send file greyed with the toolbar's reason ("${x.send.tip}" / "${x.tSend.tip}")`);
      }
      check(r.noServer.connect.tip === 'Ortoo server not reachable' && r.offline.connect.tip === 'Modem not connected', `the reasons: "${r.offline.connect.tip}", "${r.noServer.connect.tip}"`);
      check(!r.online.connect.off && !r.online.send.off && r.online.send.tip === 'Send a file to W6ABC', `back online: both on, their own tips (${JSON.stringify([r.online.connect, r.online.send])})`);
    });

    // ------------------------------------------------------------ p018 fix2 --
    await scenario('monitor-scheme', "(fix2) the Comms Monitor's text area follows the scheme, as the messages; On frequency's and the Monitor's scrollbar thumb has a colour", async () => {
      await VIEW(1440, 900);
      await postSettings({ showMonitor: true });
      await becomes(() => evalIn('settings.showMonitor === true'), 2000);
      await sleep(300);
      const READ = `(() => {
        const probe = (el, v) => { const s = document.createElement('span'); s.style.color = 'var(' + v + ')'; el.append(s); const c = getComputedStyle(s).color; s.remove(); return c; };
        const scr = document.getElementById('screen'); const list = document.getElementById('mon-list');
        const k = (kind) => getComputedStyle(list.querySelector('.mon-line[data-kind="' + kind + '"] .mon-kind')).color;
        return { bg: getComputedStyle(list).backgroundColor, scrBg: getComputedStyle(scr).backgroundColor,
          text: getComputedStyle(list.querySelector('.mon-text')).color, snr: getComputedStyle(list.querySelector('.mon-snr')).color, scrText: getComputedStyle(scr).color,
          time: getComputedStyle(list.querySelector('.mon-time')).color, scrMuted: probe(scr, '--scr-muted'),
          bc: k('BCST'), cq: k('CQ'), tx: k('TX'), link: probe(scr, '--scr-link'), txc: probe(scr, '--scr-tx'), warn: probe(scr, '--scr-warn') };
      })()`;
      await evalIn("(() => { monLines = []; renderMonitor(); [['BCST', 21.4, 'W6ABC: net'], ['CQ', 6.2, 'K6DEF: CQ'], ['TX', null, 'N3LO: CQ']].forEach(([kind, db, text], i) => monitorIn({ id: 7000 + i, ts: Date.now(), kind, db, text })); return true; })()");
      for (const th of ['ortoo', 'black', 'white', 'dark-blue', 'nord']) {
        const r = await evalIn(`(() => { settings = { ...settings, colorTheme: '${th}' }; applyDisplay(); return ${READ}; })()`);
        check(r.bg === r.scrBg && r.text === r.scrText && r.snr === r.scrText, `${th}: the monitor on the messages' background, in their text colour (${r.bg}, ${r.text}; the messages ${r.scrBg}, ${r.scrText})`);
        check(r.time === r.scrMuted, `${th}: the time in the messages' time colour (${r.time} / ${r.scrMuted})`);
        check(r.cq === r.link && r.tx === r.txc && r.bc === (th === 'ortoo' ? C.bc : r.warn), `${th}: CQ in the scheme's link colour, TX in its sent colour, BCST ${th === 'ortoo' ? 'as broadcasts in the messages' : 'in its amber'} (${r.cq}, ${r.tx}, ${r.bc})`);
      }
      const e = await evalIn("(() => { settings = { ...settings, colorTheme: 'white' }; applyDisplay(); monLines = []; renderMonitor(); return { bg: getComputedStyle(document.getElementById('mon-empty')).backgroundColor, scr: getComputedStyle(document.getElementById('screen')).backgroundColor }; })()");
      check(e.bg === e.scr, `"Nothing on the air yet." on the messages' background too (${e.bg})`);
      // the thumb's colour is --scr-faint: it must be there on both lists (round 3 left it undefined: no thumb)
      const faint = await evalIn("['.of-scroll', '#mon-list'].map((s) => getComputedStyle(document.querySelector(s)).getPropertyValue('--scr-faint').trim())");
      check(faint.every((v) => v !== ''), `--scr-faint on On frequency's and the Monitor's lists: ${JSON.stringify(faint)}`);
      await evalIn("(() => { settings = { ...settings, colorTheme: 'ortoo' }; applyDisplay(); return true; })()");
      await postSettings({ showMonitor: false });
      await becomes(() => evalIn('settings.showMonitor === false'), 2000);
    });

    await scenario('onfreq-none', '(fix2) On frequency: one line while nobody was heard, back to its size when someone is; the size set is kept', async () => {
      await VIEW(1440, 900);
      await postSettings({ showMonitor: false, onFreqHeightPct: 30, monitorHeightPct: null });
      await becomes(() => evalIn('settings.onFreqHeightPct === 30'), 2000);
      const now = Date.now();
      const set = async (list) => { await evalIn(`(() => { ofOlder = false; heard = ${JSON.stringify(list)}; renderOnFreq(); return true; })()`); await sleep(250); };
      const ONE = `(() => { const p = document.getElementById('onfreq'); const pr = p.getBoundingClientRect(); const s = document.getElementById('of-splitter');
        const inside = (id) => { const r = document.getElementById(id).getBoundingClientRect(); return r.height > 0 && r.top >= pr.top - 0.5 && r.bottom <= pr.bottom + 0.5 && r.right <= pr.right; };
        return { h: Math.round(pr.height), empty: inside('of-empty'), text: document.getElementById('of-empty').textContent, older: !document.getElementById('of-older').hidden && inside('of-older'), tab: s.tabIndex, pe: getComputedStyle(s).pointerEvents }; })()`;
      await set([]);
      const one = await evalIn(ONE);
      check(one.h <= 44 && one.empty, `nobody heard: one line, ${one.h} px, "${one.text}" in it`);
      check(one.tab === -1 && one.pe === 'none', `its bar: nothing to drag (tabIndex ${one.tab}, pointer-events ${one.pe})`);
      const chatNone = (await R('chat')).h;
      await set(ofList(now));
      const back = (await R('onfreq')).h;
      check(near(back, 900 * 0.3, 2) && (await R('chat')).h < chatNone - 150, `a station heard: back to its 30 % (${back} px); the chat gave the room back (${chatNone} -> ${(await R('chat')).h} px)`);
      check(await evalIn("document.getElementById('of-splitter').tabIndex === 0 && getComputedStyle(document.getElementById('of-splitter')).pointerEvents !== 'none'"), 'its bar: draggable again');
      check(readSettings().onFreqHeightPct === 30, `the size set kept (${readSettings().onFreqHeightPct} %)`);
      // heard only longer ago: one line still, with "Show older" on it; shown: back to its size
      const iso = (min) => new Date(now - min * 60000).toISOString();
      await set([{ callsign: 'K6OLD', firstHeard: iso(120), lastHeard: iso(90), count: 1, lastInfo: '', lastOn: 'CQ', path: [], snr: null, theyHearMe: null }]);
      const old = await evalIn(ONE);
      check(old.h <= 44 && old.empty && old.older, `only older stations: one line, ${old.h} px, with "Show older" on it (${JSON.stringify(old)})`);
      await evalIn("document.getElementById('of-older').click(), true");
      await sleep(250);
      check(near((await R('onfreq')).h, 900 * 0.3, 2), `"Show older": back to its size (${(await R('onfreq')).h} px)`);
      await set([]);
      await postSettings({ onFreqHeightPct: null });
      await becomes(() => evalIn('settings.onFreqHeightPct === null'), 2000);
    });

    await scenario('resize-fix2', '(fix2) real drags at 1035x690, 1280x650, 1440x900: a bar takes from the chat (down to 2 lines and the input row), then from the other panel (down to its header and one row); kept, also after a restart, the chat under 6 lines; a window too small: smaller for display only; a double-click: automatic (6 lines)', async () => {
      const H = async () => { const g = async (id) => Math.round((((await R(id)) || {}).h || 0) * 10) / 10; return { of: await g('onfreq'), mon: await g('monitor'), chat: await g('chat') }; };
      // the least sizes, measured here: the chat's 2 lines (its bar, the input row, the border), On frequency's
      // header, its table's head and one row, the Monitor's header and one line
      const floors = () => evalIn(`(() => { const q = (s) => document.querySelector(s); const scr = q('#screen'); const cs = getComputedStyle(scr); const lh = parseFloat(cs.lineHeight);
        const chat = q('#chat'); const ml = getComputedStyle(q('#mon-list'));
        return { chat2: q('.chat-head').offsetHeight + q('.inputbar').offsetHeight + 2 * lh + parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom) + (chat.offsetHeight - chat.clientHeight),
          of: q('#onfreq .panel-head').offsetHeight + q('#of-table thead').offsetHeight + q('#of-body tr').offsetHeight,
          mon: q('#monitor .panel-head').offsetHeight + parseFloat(ml.lineHeight) }; })()`);
      const inBar = () => evalIn('(() => { const r = document.querySelector(".inputbar").getBoundingClientRect(); return r.bottom <= innerHeight && r.height > 30; })()');
      // pressed, moved in steps, the sizes read while still held, then let go
      const hold = async (id, dy) => {
        const s = await R(id); const x = s.l + s.w / 2; const y = s.t + s.h / 2;
        await mouse('mousePressed', x, y);
        for (let i = 1; i <= 8; i++) await mouse('mouseMoved', x, y + (dy * i) / 8);
        await sleep(100);
        const held = await H();
        await mouse('mouseReleased', x, y + dy);
        await sleep(600);
        return held;
      };
      const same = (a, b, d = 1) => near(a.of, b.of, d) && near(a.mon, b.mon, d) && near(a.chat, b.chat, d);
      for (const [w, h] of [[1035, 690], [1280, 650], [1440, 900]]) {
        const L = `${w}x${h}`;
        await VIEW(w, h);
        await postSettings({ showMonitor: true, onFreqHeightPct: null, monitorHeightPct: null });
        await becomes(() => evalIn('settings.showMonitor === true && settings.onFreqHeightPct === null && settings.monitorHeightPct === null'), 2000);
        await fillHeard();
        await sleep(300);
        const f = await floors(); const a = await H();
        check((await chatLines()) >= 6, `${L}: sizes never dragged: the chat ${await chatLines()} lines (6 or more)`);
        // 1. the Monitor's bar up, a little less than the chat has over its 2 lines: only the chat gives
        const d1 = Math.max(10, Math.floor(a.chat - f.chat2) - 30);
        await hold('mon-splitter', -d1);
        const b = await H();
        check(near(b.of, a.of, 1) && near(b.mon, a.mon + d1, 3) && near(b.chat, a.chat - d1, 3), `${L}: the Monitor's bar ${d1} px up: from the chat only (chat ${a.chat} -> ${b.chat}, On frequency ${a.of} -> ${b.of}, Monitor ${a.mon} -> ${b.mon})`);
        // 2. on up: the chat at 2 lines and its input row, then On frequency down to its header and one row
        const held = await hold('mon-splitter', -1500);
        const c = await H();
        check((await chatLines()) === 2 && c.chat >= f.chat2 - 1 && c.chat <= f.chat2 + 6 && await inBar(), `${L}: on up: the chat 2 lines (${await chatLines()}; ${c.chat} px, least ${f.chat2}), its input row shown`);
        check(c.of >= f.of && c.of <= f.of + 12, `${L}: then On frequency down to its header and one row (${c.of} px; header + row ${f.of})`);
        check(same(held, c), `${L}: let go: no jump (${JSON.stringify(held)} -> ${JSON.stringify(c)})`);
        await becomes(() => near(readSettings().monitorHeightPct, (c.mon / h) * 100, 0.2) && near(readSettings().onFreqHeightPct, (c.of / h) * 100, 0.2), 3000);
        const s = readSettings();
        check(near(s.monitorHeightPct, (c.mon / h) * 100, 0.2) && near(s.onFreqHeightPct, (c.of / h) * 100, 0.2), `${L}: both sizes saved (On frequency ${s.onFreqHeightPct} %, Monitor ${s.monitorHeightPct} %)`);
        // 3. a restart: the same sizes, the chat still under 6 lines
        await stopOrtoo();
        startOrtoo(s);
        await waitFor(async () => !!(await apiState()), 20000, 'Ortoo again');
        await load(`http://127.0.0.1:${HTTP}/`);
        await sleep(500);
        await fillHeard();
        const r = await H();
        check(same(r, c, 2) && (await chatLines()) < 6, `${L}: after a restart: the same sizes (${JSON.stringify(r)}), the chat ${await chatLines()} lines`);
        // 4. the window too small for them: smaller for display only, the sizes kept
        await VIEW(w, h - 120);
        await sleep(300);
        check(await inBar(), `${L}: the window 120 px lower: the input row still shown`);
        check(readSettings().onFreqHeightPct === s.onFreqHeightPct && readSettings().monitorHeightPct === s.monitorHeightPct, 'the sizes in settings.json unchanged');
        await VIEW(w, h);
        await sleep(300);
        const g = await H();
        check(same(g, c, 2), `${L}: back to ${L}: the sizes as set (${JSON.stringify(g)})`);
        // 5. a double-click on the Monitor's bar: automatic again, the chat 6 lines
        await evalIn("document.getElementById('mon-splitter').dispatchEvent(new MouseEvent('dblclick', { bubbles: true })), true");
        await becomes(() => readSettings().monitorHeightPct === null, 3000);
        await sleep(300);
        check(readSettings().monitorHeightPct === null && (await chatLines()) >= 6, `${L}: double-click: the Monitor automatic (${readSettings().monitorHeightPct}), the chat ${await chatLines()} lines`);
        // 6. On frequency's bar down: the chat to 2 lines, then the Monitor down to its header and one line
        const held2 = await hold('of-splitter', 1500);
        const k = await H();
        check((await chatLines()) === 2 && await inBar(), `${L}: On frequency's bar far down: the chat 2 lines (${await chatLines()}), its input row shown`);
        check(k.mon >= f.mon && k.mon <= f.mon + 18, `${L}: then the Monitor down to its header and one line (${k.mon} px; header + line ${f.mon})`);
        check(same(held2, k), `${L}: let go: no jump (${JSON.stringify(held2)} -> ${JSON.stringify(k)})`);
      }
      await VIEW(1440, 900);
      await postSettings({ showMonitor: false, onFreqHeightPct: null, monitorHeightPct: null });
      await becomes(() => evalIn('settings.showMonitor === false && settings.onFreqHeightPct === null'), 2000);
    });

    await scenario('resize-review', '(fix2 review) a drag in a window too small for the sizes set: no jump; a 1 px jitter saves nothing; a tall window: no jump at the limits; a folded Monitor stays folded during a drag; arrow keys', async () => {
      const H = async () => { const g = async (id) => Math.round((((await R(id)) || {}).h || 0) * 10) / 10; return { of: await g('onfreq'), mon: await g('monitor'), chat: await g('chat') }; };
      const same = (a, b, d = 1) => near(a.of, b.of, d) && near(a.mon, b.mon, d) && near(a.chat, b.chat, d);
      const hold = async (id, dy, during) => {
        const s = await R(id); const x = s.l + s.w / 2; const y = s.t + s.h / 2;
        await mouse('mousePressed', x, y);
        for (let i = 1; i <= 8; i++) await mouse('mouseMoved', x, y + (dy * i) / 8);
        await sleep(100);
        const mid = during ? await during() : null;
        const held = await H();
        await mouse('mouseReleased', x, y + dy);
        await sleep(600);
        return { held, mid };
      };
      const setSizes = async (p) => { await postSettings({ showMonitor: true, ...p }); await becomes(() => evalIn(`settings.showMonitor === true && settings.onFreqHeightPct === ${JSON.stringify(p.onFreqHeightPct)} && settings.monitorHeightPct === ${JSON.stringify(p.monitorHeightPct)}`), 2000); await fillHeard(); await sleep(300); };
      // 1. sizes set in a big window, Ortoo in a small one: the Monitor shrunk on screen; On frequency's bar
      //    dragged up: what is on screen when let go stays
      await VIEW(1440, 900);
      await setSizes({ onFreqHeightPct: 40, monitorHeightPct: 30 });
      await VIEW(1280, 650);
      await sleep(300);
      let r = await hold('of-splitter', -40);
      let a = await H();
      check(same(r.held, a), `a window too small for the sizes set, On frequency's bar up: no jump on release (${JSON.stringify(r.held)} -> ${JSON.stringify(a)})`);
      check(readSettings().monitorHeightPct === 30, `the Monitor shrunk on screen only: its size set kept (${readSettings().monitorHeightPct} %)`);
      // 1c. room taken from a Monitor with a size set: its new size saved
      await VIEW(1440, 900);
      await setSizes({ onFreqHeightPct: 25, monitorHeightPct: 30 });
      const b0 = await H();
      r = await hold('of-splitter', b0.chat - 180 + 100); // the chat to 2 lines, then about 100 px from the Monitor
      a = await H();
      check(r.held.mon < 0.3 * 900 - 50 && r.held.mon > 110 && near(readSettings().monitorHeightPct, (a.mon / 900) * 100, 0.2), `On frequency's bar into the Monitor: its new size saved (${a.mon} px, ${readSettings().monitorHeightPct} %)`);
      // 2. a 1 px jitter on the Monitor's bar (as between the two clicks of a double-click): nothing saved
      await VIEW(1440, 900);
      await setSizes({ onFreqHeightPct: null, monitorHeightPct: null });
      const sp = await R('mon-splitter'); const sx = sp.l + sp.w / 2; const sy = sp.t + sp.h / 2;
      await mouse('mousePressed', sx, sy); await mouse('mouseMoved', sx, sy + 1); await mouse('mouseReleased', sx, sy + 1);
      await sleep(600);
      check(readSettings().onFreqHeightPct == null && readSettings().monitorHeightPct == null, `a 1 px jitter: both sizes still automatic (${readSettings().onFreqHeightPct}, ${readSettings().monitorHeightPct})`);
      // 3. a very tall window: the Monitor down to its least, then On frequency far down: no jump at 5 % / 90 %
      await VIEW(1440, 2000);
      await setSizes({ onFreqHeightPct: null, monitorHeightPct: null });
      r = await hold('mon-splitter', 3000);
      a = await H();
      check(same(r.held, a), `2000 px tall, the Monitor's bar far down: no jump (${JSON.stringify(r.held)} -> ${JSON.stringify(a)})`);
      r = await hold('of-splitter', 3000);
      a = await H();
      check(same(r.held, a), `2000 px tall, On frequency's bar far down: no jump (${JSON.stringify(r.held)} -> ${JSON.stringify(a)})`);
      // 3b. 4000 px tall, the Monitor off: On frequency's bar far down stops at 90 %, as saved: no jump
      await VIEW(1440, 4000);
      await postSettings({ showMonitor: false, onFreqHeightPct: null, monitorHeightPct: null });
      await becomes(() => evalIn('settings.showMonitor === false && settings.onFreqHeightPct === null'), 2000);
      await sleep(300);
      r = await hold('of-splitter', 3800);
      a = await H();
      check(near(r.held.of, 3600, 1) && same(r.held, a) && readSettings().onFreqHeightPct === 90, `4000 px tall: On frequency's bar far down stops at 90 % (${JSON.stringify(r.held)} -> ${JSON.stringify(a)}, saved ${readSettings().onFreqHeightPct} %)`);
      // 4. a window where the Monitor is folded away: a redraw during a drag of On frequency's bar keeps it folded
      await VIEW(1035, 520);
      await setSizes({ onFreqHeightPct: null, monitorHeightPct: null });
      const folded = !(await R('monitor'));
      r = await hold('of-splitter', 20, () => evalIn("(() => { const o = document.getElementById('onfreq'); const h0 = o.offsetHeight; applyPanels(); return { hidden: document.getElementById('monitor').hidden, h0, h1: o.offsetHeight }; })()"));
      check(folded && r.mid.hidden === true, `1035x520: the Monitor folded (${folded}); a redraw during the drag keeps it folded (${r.mid.hidden})`);
      check(r.mid.h0 === r.mid.h1, `a redraw during the drag leaves On frequency as dragged (${r.mid.h0} -> ${r.mid.h1} px)`);
      // 5. the arrow keys: the Monitor's bar, Up 3 times: 60 px bigger, saved once
      await VIEW(1440, 900);
      await setSizes({ onFreqHeightPct: null, monitorHeightPct: null });
      const m0 = (await H()).mon;
      await evalIn("document.getElementById('mon-splitter').focus(), true");
      for (let i = 0; i < 3; i++) await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'ArrowUp', code: 'ArrowUp', windowsVirtualKeyCode: 38 });
      await sleep(800);
      const m1 = (await H()).mon;
      check(near(m1, m0 + 60, 2) && near(readSettings().monitorHeightPct, (m1 / 900) * 100, 0.2), `arrow keys: Up 3 times, the Monitor ${m0} -> ${m1} px, saved ${readSettings().monitorHeightPct} %`);
      await postSettings({ showMonitor: false, onFreqHeightPct: null, monitorHeightPct: null });
      await becomes(() => evalIn('settings.showMonitor === false && settings.monitorHeightPct === null'), 2000);
    });

    await scenario('dl-search', '(p018 round 3) Deliveries search: the box, station, Both ways / Received / Sent, Today / Last 7 days / All days, Reset search always shown; "None today, 2 in older days" and its button', async () => {
      await VIEW(1440, 900);
      // two older days on disk (deliveries-YYYY-MM-DD.json beside the debug log); nothing today
      const p2 = (n) => String(n).padStart(2, '0');
      const noon = (k) => { const d = new Date(Date.now() - k * 86400000); d.setHours(12, 0, 0, 0); return d; };
      const dayOf = (d) => `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
      const rows = [[2, { dir: 'rx', peer: 'N3LO-7', name: 'HAvBED_[LOCATION]_N3LO-7.json', status: 'saved', text: '✓ Saved, confirmation sent', tone: 'ok' }],
        [12, { dir: 'tx', peer: 'W6ABC', name: 'ICS213_La_Verne_N3LO.json', status: 'delivered', text: '✓ Delivered 12:30', tone: 'ok' }]];
      for (const [k, f] of rows) {
        const d = noon(k);
        fs.writeFileSync(path.join(dir, `deliveries-${dayOf(d)}.json`), JSON.stringify([{ id: `${d.getTime().toString(36)}-1`, ts: d.getTime() + 30 * 60000, day: dayOf(d), size: 4000, ...f }]));
      }
      await reloadPage();
      const ui = () => evalIn(`(() => { const q = (id) => document.getElementById(id); const vis = (e) => !!e && e.offsetParent !== null;
        return { reset: vis(q('dl-reset')) && q('dl-reset').textContent.trim(), box: vis(q('dl-q')) && q('dl-q').placeholder,
          station: [...q('dl-station').options].map((o) => o.textContent), dir: [...q('dl-dir').options].map((o) => o.textContent), days: [...q('dl-days').options].map((o) => o.textContent),
          vals: [q('dl-q').value, q('dl-station').value, q('dl-dir').value, q('dl-days').value],
          empty: vis(q('dl-empty')) ? q('dl-empty').textContent.replace(/\\s+/g, ' ').trim() : '', older: vis(q('dl-older')) && q('dl-older').textContent.trim(),
          rows: [...document.querySelectorAll('#dl-body .dl-row')].filter(vis).map((r) => [r.querySelector('.time').textContent, r.querySelector('.dl-name').dataset.full]), count: q('dl-count').textContent }; })()`);
      let u = await waitFor(async () => { const x = await ui(); return x.empty.startsWith('None today') && x; }, 5000, 'the empty line').catch(async () => ui());
      check(u.reset === 'Reset search' && u.box === 'Search call sign or file name', `Reset search and the box shown (${u.reset}, "${u.box}")`);
      check(JSON.stringify(u.dir) === '["Both ways","Received","Sent"]' && JSON.stringify(u.days) === '["Today","Last 7 days","All days"]', `the pickers: ${u.dir.join('/')}, ${u.days.join('/')}`);
      check(JSON.stringify(u.station) === '["All stations"]', `(fix2) Today, no file today: only "All stations" (${u.station.join(', ')})`);
      check(u.empty.startsWith('None today, 2 in older days') && u.older === 'Show all days' && u.rows.length === 0, `nothing today: "${u.empty}" with "${u.older}"`);
      await evalIn("document.getElementById('dl-older').click(), true");
      u = await waitFor(async () => { const x = await ui(); return x.rows.length === 2 && x; }, 5000, 'all days').catch(async () => ui());
      const md = (k) => noon(k).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
      check(u.vals[3] === 'all' && JSON.stringify(u.rows.map((x) => x[1])) === JSON.stringify(rows.map((x) => x[1].name)), `Show all days: All days, both files, newest first (${JSON.stringify(u.rows)})`);
      check(u.rows[0][0] === `${md(2)} 12:30` && u.rows[1][0] === `${md(12)} 12:30`, `an older day's row shows its date (${u.rows.map((x) => x[0]).join(', ')})`);
      check(u.count === '2 files', `"${u.count}"`);
      check(JSON.stringify(u.station) === '["All stations","N3LO-7","W6ABC"]', `(fix2) All days: their stations, by call sign (${u.station.join(', ')})`);
      const typeQ = async (t) => { await evalIn(`(() => { const q = document.getElementById('dl-q'); q.value = ${JSON.stringify(t)}; q.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`); };
      const pick = async (sel, v) => { await evalIn(`(() => { const s = document.getElementById(${JSON.stringify(sel)}); s.value = ${JSON.stringify(v)}; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`); };
      const shows = async (names) => becomes(async () => JSON.stringify((await ui()).rows.map((x) => x[1])) === JSON.stringify(names), 4000);
      await typeQ('havebed');
      check(await shows([rows[0][1].name]), `"havebed": the HAvBED (${JSON.stringify((await ui()).rows.map((x) => x[1]))})`);
      await typeQ('ics 213');
      check(await shows([rows[1][1].name]), '"ics 213": the ICS 213');
      await typeQ('');
      await pick('dl-station', 'W6ABC');
      check(await shows([rows[1][1].name]), 'station W6ABC');
      // (fix2) W6ABC chosen, then a period without files for it: still chosen, still listed; the empty line as before
      await pick('dl-days', 'today');
      u = await waitFor(async () => { const x = await ui(); return x.empty.startsWith('None today') && x; }, 5000, 'today').catch(async () => ui());
      check(u.vals[1] === 'W6ABC' && JSON.stringify(u.station) === '["All stations","W6ABC"]' && u.empty.startsWith('None today, 1 in older days'), `W6ABC chosen, Today: still chosen and listed (${u.station.join(', ')}), "${u.empty}"`);
      await pick('dl-days', '7');
      u = await waitFor(async () => { const x = await ui(); return x.empty.startsWith('None in the last 7 days') && x; }, 5000, '7 days').catch(async () => ui());
      check(u.vals[1] === 'W6ABC' && JSON.stringify(u.station) === '["All stations","N3LO-7","W6ABC"]' && u.empty.startsWith('None in the last 7 days, 1 in older days'), `Last 7 days: N3LO-7's file brings it in, W6ABC kept (${u.station.join(', ')}), "${u.empty}"`);
      await pick('dl-days', 'all');
      await pick('dl-station', '');
      await pick('dl-dir', 'rx');
      check(await shows([rows[0][1].name]), 'Received');
      await pick('dl-dir', 'both');
      await pick('dl-days', '7');
      check(await shows([rows[0][1].name]), 'Last 7 days');
      // a file arriving while a search is on: the search runs again (the server's answer brings it in);
      // an older day's row still waiting in its file is history: no Retry now, no Cancel
      await evalIn(`(() => {
        const dd = (d) => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
        const old = new Date(Date.now() - 3 * 86400000); old.setHours(12, 0, 0, 0);
        window.__extraDl = [{ id: 'live-1', ts: Date.now(), day: dd(new Date()), dir: 'rx', peer: 'N3LO-7', name: 'HAvBED_live_N3LO-7.json', size: 900, status: 'saved', text: 'Saved', tone: 'ok' },
          { id: 'old-q', ts: old.getTime() + 60000, day: dd(old), dir: 'tx', peer: 'N3LO-7', name: 'HAvBED_waiting_N3LO.json', size: 900, status: 'queued', text: 'Waiting', tone: 'warn' }];
        window.__wasApiDl = api;
        api = (u, b) => { const p = window.__wasApiDl(u, b); return window.__liveOn && u.startsWith('/api/deliveries/search') ? p.then((r) => ({ ...r, items: [...window.__extraDl, ...(r.items || [])], stations: [...(r.stations || []), 'K7NEW'].sort() })) : p; };
        window.__liveOn = true;
        events.dispatchEvent(new MessageEvent('delivery', { data: JSON.stringify(window.__extraDl[0]) }));
        return true; })()`);
      const live = await becomes(async () => (await ui()).rows.some((x) => x[1] === 'HAvBED_live_N3LO-7.json'), 3000);
      check(live, `a file arriving while searching: the search runs again, it is listed (${JSON.stringify((await ui()).rows.map((x) => x[1]))})`);
      check((await ui()).station.includes('K7NEW'), `(fix2) and the station list follows (${(await ui()).station.join(', ')})`);
      const oldBtns = await evalIn("(() => { const r = [...document.querySelectorAll('#dl-body .dl-row')].find((x) => x.querySelector('.dl-name').dataset.full === 'HAvBED_waiting_N3LO.json'); return r ? [...r.querySelectorAll('button')].map((b) => b.textContent.trim()) : null; })()");
      check(Array.isArray(oldBtns) && !oldBtns.some((t) => /Retry|Cancel|Stop/.test(t)), `an older day's waiting row: no Retry now, Cancel or Stop (${JSON.stringify(oldBtns)})`);
      await evalIn("(() => { api = window.__wasApiDl; window.__liveOn = false; deliveries.delete('live-1'); return true; })()");
      await pick('dl-dir', 'tx'); // Reset search puts it back too
      await typeQ('nothing like this');
      check(await becomes(async () => { const x = await ui(); return x.rows.length === 0 && x.empty === 'Nothing found.' && x.older === false; }, 4000), `nothing found: "${(await ui()).empty}"`);
      await evalIn("document.getElementById('dl-reset').click(), true");
      u = await waitFor(async () => { const x = await ui(); return x.empty.startsWith('None today') && x; }, 5000, 'reset').catch(async () => ui());
      check(JSON.stringify(u.vals) === '["","","both","today"]' && u.empty.startsWith('None today, 2 in older days'), `Reset search: all back (${JSON.stringify(u.vals)}), "${u.empty}"`);
      check(JSON.stringify(u.station) === '["All stations"]', `(fix2) Reset search: All stations, Today's list of stations (${u.station.join(', ')})`);
      for (const [vw, vh] of [[1035, 690], [880, 700]]) {
        await VIEW(vw, vh);
        await sleep(300);
        const fit = await evalIn("(() => { const p = document.getElementById('deliveries').getBoundingClientRect(); return ['dl-reset', 'dl-q', 'dl-station', 'dl-dir', 'dl-days'].every((id) => { const r = document.getElementById(id).getBoundingClientRect(); return r.width > 40 && r.left >= p.left && r.right <= p.right + 0.5; }); })()");
        check(fit, `${vw}x${vh}: the search inside the panel`);
        const row = await evalIn("(() => { const t = ['dl-station', 'dl-dir', 'dl-days'].map((id) => document.getElementById(id).getBoundingClientRect()); return t.every((r) => Math.abs(r.top - t[0].top) < 1) && t[0].right <= t[1].left && t[1].right <= t[2].left; })()");
        check(row, `${vw}x${vh}: station, Both ways and Today side by side, in one row`);
      }
      await VIEW(1440, 900);
      for (const [k] of rows) fs.rmSync(path.join(dir, `deliveries-${dayOf(noon(k))}.json`), { force: true });
      await reloadPage();
    });

    // ---- (p019 B) "On Frequency" in the top bar: On frequency shown / hidden (settings.showOnFreq,
    // missing = shown); the × in its header does the same ----
    const OFB = "(() => { const b = document.getElementById('m-onfreq'); if (!b) return null; const d = b.querySelector('.dot'); return { text: b.innerText.trim(), pressed: b.getAttribute('aria-pressed'), controls: b.getAttribute('aria-controls'), title: b.title, cls: b.className, inTop: !!b.closest('.menubar'), next: (b.nextElementSibling || {}).id, dot: d ? getComputedStyle(d).backgroundColor : null }; })()";
    const OF_FOCUS = 'document.activeElement ? document.activeElement.id : null';
    const ofGone = async () => !(await R('onfreq')) && !(await R('of-splitter'));
    const ofToggle = async () => { await evalIn("document.getElementById('m-onfreq').click(), true"); await sleep(300); };
    const restartWith = async (s) => {
      await stopOrtoo();
      startOrtoo(s);
      await waitFor(async () => !!(await apiState()), 20000, 'Ortoo again');
      await load(`http://127.0.0.1:${HTTP}/`);
      await sleep(500);
    };
    const press = async (k) => {
      const d = { Enter: [13, 'Enter', '\r'], ' ': [32, 'Space', ' '], Tab: [9, 'Tab', ''] }[k];
      await send('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code: d[1], windowsVirtualKeyCode: d[0], ...(d[2] ? { text: d[2] } : {}) });
      await send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code: d[1], windowsVirtualKeyCode: d[0] });
      await sleep(150);
    };

    await scenario('onfreq-button', '(p019 B) "On Frequency" in the top bar, before Comms Monitor, the same toggle and green dot: shown when settings.json has none; off: the panel and its bar gone (the one-line one too), the chat gets the room; saved, kept after a reload and a restart; on again at the same size', async () => {
      await VIEW(1440, 900);
      await postSettings({ showMonitor: false, onFreqHeightPct: null, monitorHeightPct: null });
      // a settings.json without showOnFreq (an update from 0.1.8, a new install)
      const s0 = readSettings();
      delete s0.showOnFreq;
      await restartWith(s0);
      check(!('showOnFreq' in readSettings()), `settings.json has no showOnFreq (${JSON.stringify(readSettings().showOnFreq)})`);
      let b = await evalIn(OFB);
      check(b && b.text === 'On Frequency' && b.inTop && b.next === 'm-monitor' && b.cls.split(' ').includes('tb-toggle') && b.controls === 'onfreq', `the top bar's "On Frequency", just before Comms Monitor, a toggle like it (${JSON.stringify(b)})`);
      check(b && b.pressed === 'true' && b.dot === C.green && b.title === 'Hide On Frequency' && !!(await R('onfreq')), `missing = shown: pressed, the dot green, "Hide On Frequency", the panel there (${JSON.stringify(b)})`);
      await fillHeard();
      const before = { of: await R('onfreq'), chat: await R('chat') };
      const saved0 = await linesWith('Settings saved');
      await ofToggle();
      b = await evalIn(OFB);
      const chat = await R('chat');
      check(await ofGone(), 'off: the panel and its bar gone');
      check(b.pressed === 'false' && b.dot !== C.green && b.title === 'Show On Frequency', `the button not pressed, the dot not green, "Show On Frequency" (${JSON.stringify(b)})`);
      check(near(chat.t, before.of.t, 2) && near(chat.h, before.chat.h + (before.chat.t - before.of.t), 3),
        `the chat gets the room: its top ${Math.round(before.chat.t)} -> ${Math.round(chat.t)} px (the panel's was ${Math.round(before.of.t)}), ${Math.round(before.chat.h)} -> ${Math.round(chat.h)} px high`);
      check(await becomes(() => readSettings().showOnFreq === false, 3000), `saved: showOnFreq false (${readSettings().showOnFreq})`);
      check((await linesWith('Settings saved')) === saved0, `saved quietly, as the Monitor's: no "Settings saved" line (${(await linesWith('Settings saved')) - saved0} new)`);
      await evalIn('(() => { heard = []; renderOnFreq(); return true; })()');
      await sleep(250);
      check(await ofGone(), 'nobody heard: the one-line panel not shown either');
      await reloadPage();
      check(await ofGone() && (await evalIn(OFB)).pressed === 'false', 'after a reload: still off');
      await restartWith(readSettings());
      check(await ofGone() && (await evalIn(OFB)).pressed === 'false', 'after a restart: still off');
      await fillHeard();
      check(await ofGone(), 'stations heard while off: still not shown');
      await ofToggle();
      const back = await R('onfreq');
      check(back && !!(await R('of-splitter')) && near(back.h, before.of.h, 2) && near((await R('chat')).h, before.chat.h, 3) && (await evalIn(OFB)).pressed === 'true',
        `on again: the panel and its bar back at the same size (${back && Math.round(back.h)} px, was ${Math.round(before.of.h)}; the chat ${Math.round((await R('chat')).h)}, was ${Math.round(before.chat.h)})`);
      check(await becomes(() => readSettings().showOnFreq === true, 3000), 'saved: showOnFreq true');
      check((await postSettings({ showOnFreq: 'yes' })) === 400 && (await postSettings({ showOnFreq: 1 })) === 400, 'POST showOnFreq "yes" or 1: refused');
    });

    await scenario('onfreq-close', "(p019 B) the × in On frequency's header does what the button does; Enter and Space on the button; the × hands the focus to the button; Tab: Help, On Frequency, Comms Monitor; the hidden bar takes no focus", async () => {
      await VIEW(1440, 900);
      await fillHeard();
      const X = "(() => { const x = document.getElementById('of-close'); if (!x) return null; const p = document.getElementById('onfreq').getBoundingClientRect(); const r = x.getBoundingClientRect(); return { text: x.textContent.trim(), aria: x.getAttribute('aria-label'), title: x.title, inHead: !!x.closest('#onfreq .panel-head'), right: Math.round(p.right - r.right), shown: r.width > 0, inside: r.top >= p.top - 0.5 && r.bottom <= p.bottom + 0.5 }; })()";
      let x = await evalIn(X);
      check(x && x.text === '×' && x.aria === 'Close On Frequency' && x.title === 'Hide On Frequency' && x.inHead && x.shown && x.inside && x.right < 40, `the × at the right of the header (${JSON.stringify(x)})`);
      await evalIn('(() => { heard = []; renderOnFreq(); return true; })()');
      await sleep(250);
      x = await evalIn(X);
      const one = await R('onfreq');
      check(x && x.shown && x.inside && one && one.h <= 44, `nobody heard: the × on the one line (${one && Math.round(one.h)} px; ${JSON.stringify(x)})`);
      await fillHeard();
      await evalIn("document.getElementById('of-close').focus(), true");
      await press('Enter');
      await sleep(300);
      check(await ofGone() && await becomes(() => readSettings().showOnFreq === false, 3000), `× (Enter): the panel and its bar gone, saved off (${readSettings().showOnFreq})`);
      check((await evalIn(OF_FOCUS)) === 'm-onfreq' && (await evalIn(OFB)).pressed === 'false', `the focus on the top bar's On Frequency, not pressed (${await evalIn(OF_FOCUS)})`);
      check((await evalIn("(() => { const s = document.getElementById('of-splitter'); s.focus(); return document.activeElement === s; })()")) === false, 'the hidden bar cannot take the focus');
      await evalIn("document.getElementById('m-onfreq').focus(), true");
      await press(' ');
      await sleep(300);
      check(!!(await R('onfreq')) && (await evalIn(OFB)).pressed === 'true' && (await evalIn(OF_FOCUS)) === 'm-onfreq', 'Space on the button: shown again, the focus stays on it');
      await press('Enter');
      await sleep(300);
      check(await ofGone() && (await evalIn(OF_FOCUS)) === 'm-onfreq', 'Enter on the button: hidden again, the focus stays on it');
      await evalIn("document.getElementById('m-help').focus(), true");
      await press('Tab');
      const t1 = await evalIn(OF_FOCUS);
      await press('Tab');
      const t2 = await evalIn(OF_FOCUS);
      check(t1 === 'm-onfreq' && t2 === 'm-monitor', `Tab from Help: ${t1}, then ${t2}`);
      await ofToggle();
      check(!!(await R('onfreq')) && await becomes(() => readSettings().showOnFreq === true, 3000), 'shown again (saved)');
    });

    await scenario('onfreq-heard', '(p019 B) hidden, the heard list is still kept: a station heard meanwhile is there when On Frequency is shown again', async () => {
      await VIEW(1440, 900);
      const { identifier } = await send('Page.addScriptToEvaluateOnNewDocument', { source: 'window.__es = []; { const E = window.EventSource; window.EventSource = class extends E { constructor(...a) { super(...a); window.__es.push(this); } }; }' });
      try {
        await postSettings({ showOnFreq: false });
        await reloadPage();
        await becomes(() => evalIn('window.__es.length > 0 && window.__es[window.__es.length - 1].readyState === 1'), 5000);
        check(await ofGone(), 'hidden');
        const at = new Date(Date.now() - 60000).toISOString();
        await evalIn(`(() => { const es = window.__es[window.__es.length - 1]; es.dispatchEvent(new MessageEvent('heard', { data: ${JSON.stringify(JSON.stringify([{ callsign: 'K7HID', firstHeard: at, lastHeard: at, count: 1, lastInfo: '', lastOn: 'CQ', path: [], snr: null, theyHearMe: null }]))} })); return true; })()`);
        await sleep(300);
        check(await ofGone() && await evalIn("heard.some((h) => h.callsign === 'K7HID')"), "a 'heard' event while hidden: kept, the panel still hidden");
        await ofToggle();
        check(await becomes(() => evalIn("[...document.querySelectorAll('#of-body .of-call')].some((c) => c.textContent === 'K7HID')"), 2000), 'shown again: K7HID in its row');
      } finally {
        await send('Page.removeScriptToEvaluateOnNewDocument', { identifier });
        await postSettings({ showOnFreq: true });
        await reloadPage();
      }
    });

    await scenario('onfreq-sizes', "(p019 B) On frequency's size set kept while hidden and used again; a Comms Monitor drag while hidden takes only from the chat and leaves On frequency's size alone", async () => {
      await VIEW(1440, 900);
      await postSettings({ showMonitor: true, onFreqHeightPct: 30, monitorHeightPct: 20, showOnFreq: true });
      await becomes(() => evalIn('settings.onFreqHeightPct === 30 && settings.monitorHeightPct === 20 && settings.showMonitor === true'), 2000);
      await fillHeard();
      check(near((await R('onfreq')).h, 270, 2) && near((await R('monitor')).h, 180, 2), `shown: On frequency 30 %, the Monitor 20 % (${Math.round((await R('onfreq')).h)}, ${Math.round((await R('monitor')).h)} px)`);
      await ofToggle();
      await becomes(() => readSettings().showOnFreq === false, 3000);
      check(await ofGone() && near((await R('monitor')).h, 180, 2), `hidden: the Monitor keeps its 20 % (${Math.round(((await R('monitor')) || {}).h)} px)`);
      check(readSettings().onFreqHeightPct === 30, `hidden: On frequency's 30 % kept (${readSettings().onFreqHeightPct})`);
      const c0 = (await R('chat')).h;
      await drag('mon-splitter', 0, -60);
      await becomes(() => readSettings().monitorHeightPct > 21, 3000);
      const s = readSettings();
      check(near(s.monitorHeightPct, (240 / 900) * 100, 0.4), `a Monitor drag up 60 px: its size saved (${s.monitorHeightPct} %)`);
      check(s.onFreqHeightPct === 30 && near((await R('chat')).h, c0 - 60, 3), `the room came from the chat only (${Math.round(c0)} -> ${Math.round((await R('chat')).h)} px); On frequency's size untouched (${s.onFreqHeightPct} %)`);
      await ofToggle();
      check(near((await R('onfreq')).h, 270, 2) && readSettings().onFreqHeightPct === 30, `shown again: back at its 30 % (${Math.round(((await R('onfreq')) || {}).h)} px)`);
      await postSettings({ showMonitor: false, onFreqHeightPct: null, monitorHeightPct: null, showOnFreq: true });
      await becomes(() => evalIn('settings.showMonitor === false && settings.onFreqHeightPct === null'), 2000);
    });

    await scenario('onfreq-narrow', '(p019 B) the top bar at 800x600, 820x600, 900x600, 1035x690 and 1440x900, On Frequency and the Monitor on and off, Font Size 14 and 20: every item inside, one row, none over another; under 1020 px wide the clock shows UTC only, under 920 px no version', async () => {
      const TOPFIT = `(() => {
        const bar = document.querySelector('.topbar').getBoundingClientRect();
        const ks = [...document.querySelectorAll('.topbar > *')].filter((k) => k.offsetParent !== null && !k.classList.contains('spacer') && k.getBoundingClientRect().width > 0);
        const rs = ks.map((k) => ({ id: k.id || k.className, r: k.getBoundingClientRect() }));
        const out = rs.filter((x) => x.r.left < 0 || x.r.right > innerWidth + 0.5 || x.r.top < bar.top - 0.5 || x.r.bottom > bar.bottom + 0.5).map((x) => x.id);
        const over = [];
        for (let i = 1; i < rs.length; i++) if (rs[i].r.left < rs[i - 1].r.right - 0.5) over.push(rs[i - 1].id + '/' + rs[i].id);
        const ids = rs.map((x) => x.id);
        return { out, over, ids };
      })()`;
      for (const [w, h] of [[800, 600], [820, 600], [900, 600], [1035, 690], [1440, 900]]) {
        const bad = [];
        for (const of of [true, false]) {
          for (const mon of [false, true]) {
            for (const size of [14, 20]) {
              await VIEW(w, h);
              await evalIn(`(() => { settings.fontSize = ${size}; settings.showOnFreq = ${of}; settings.showMonitor = ${mon}; applyDisplay(); applyDeliveriesLayout(); return true; })()`);
              await sleep(150);
              const m = await evalIn(TOPFIT);
              if (m.out.length || m.over.length || !m.ids.includes('m-onfreq') || !m.ids.includes('clock')) bad.push(`On Frequency ${of ? 'on' : 'off'}, Monitor ${mon ? 'on' : 'off'}, font ${size}: ${JSON.stringify(m)}`);
            }
          }
        }
        check(bad.length === 0, `${w}x${h}: the top bar fits, one row, nothing over anything (${bad.join('; ') || 'all 8 ways'})`);
      }
      const clockAt = async (w) => { await VIEW(w, 700); await sleep(150); return evalIn("document.getElementById('clock').innerText.trim()"); };
      // (0.1.10) UTC only up to 1019 px: at 1000-1013 px with "0.1.10", local time and a long call the bar did not fit
      for (const w of [900, 999, 1000, 1019]) check(/^\d\d:\d\d UTC$/.test(await clockAt(w)), `${w} px wide: the clock UTC only ("${await clockAt(w)}")`);
      for (const w of [1020, 1035]) check(/^\d\d:\d\d UTC · \d\d:\d\d local$/.test(await clockAt(w)), `${w} px wide: UTC and local ("${await clockAt(w)}")`);
      // still short with UTC only (review: under 860 px Stop Ortoo went past the edge): the version goes too;
      // (0.1.10) under 920 px: "0.1.10" is wider, and at 900 px with a long call the bar no longer fit (mycall-ui narrow)
      const verAt = async (w) => { await VIEW(w, 700); await sleep(150); return evalIn("(() => { const v = document.getElementById('app-version'); return !!v.textContent.trim() && v.getBoundingClientRect().width > 0; })()"); };
      for (const w of [920, 1035]) check(await verAt(w), `${w} px wide: the version shown`);
      for (const w of [800, 859, 900, 919]) check(!(await verAt(w)), `${w} px wide: the version hidden (room for Stop Ortoo)`);
      await evalIn('(() => { settings.fontSize = 14; settings.showOnFreq = true; settings.showMonitor = false; applyDisplay(); applyDeliveriesLayout(); return true; })()');
      await VIEW(1280, 720);
    });

    const P019 = process.env.ORTOO_P019_SHOTS || '';
    if (P019) {
      await scenario('shots-p019', '(p019 B) screenshots: the window with On Frequency on and off at 1440x900, 1035x690 and 900x600', async () => {
        await postSettings({ showMonitor: false, onFreqHeightPct: null, monitorHeightPct: null, showOnFreq: true });
        await becomes(() => evalIn('settings.showOnFreq !== false'), 2000);
        fs.mkdirSync(P019, { recursive: true });
        for (const [w, h] of [[1440, 900], [1035, 690], [900, 600]]) {
          await VIEW(w, h);
          await fillHeard();
          for (const on of [true, false]) {
            if ((await evalIn("document.getElementById('m-onfreq').getAttribute('aria-pressed')")) !== String(on)) await ofToggle();
            await sleep(300);
            const r = await send('Page.captureScreenshot', { format: 'png' });
            const f = path.join(P019, `onfreq-${on ? 'on' : 'off'}-${w}x${h}.png`);
            fs.writeFileSync(f, Buffer.from(r.data, 'base64'));
            check(fs.existsSync(f), path.basename(f));
          }
          if ((await evalIn("document.getElementById('m-onfreq').getAttribute('aria-pressed')")) !== 'true') await ofToggle();
        }
        await VIEW(1280, 720);
      });
    }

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
          // (p018 look) Deliveries hidden
          await evalIn('(() => { settings.showDeliveries = false; applyDeliveriesLayout(); return true; })()');
          await sleep(200);
          await shot(`deliveries-hidden-${w}x${h}`);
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
