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
//   shots        (with ORTOO_P018_SHOTS) the window and Chat Setup at the three sizes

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

    if (SHOTS) {
      await scenario('shots', 'screenshots: the window and Chat Setup at 900x600, 1280x720 and 1440x900', async () => {
        for (const [w, h] of [[900, 600], [1280, 720], [1440, 900]]) {
          await VIEW(w, h);
          await sleep(300);
          await shot(`window-${w}x${h}`);
          await evalIn('openChatSetup(), true');
          await sleep(200);
          await evalIn("document.getElementById('openin-box') && document.getElementById('openin-box').scrollIntoView({ block: 'nearest' }), true");
          await shot(`chat-setup-${w}x${h}`);
          await evalIn("document.getElementById('dlg-settings').close(), true");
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
