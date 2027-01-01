// mycall-ui-test.js — the own call in the browser tab title and the top bar,
// in Ortoo's own page (headless Edge). Two pages of two stations must not look alike.
//
//   node tools/mycall-ui-test.js [workdir]
//
// One Ortoo (HTTP 3361, no modem: scratch ports only, CDP 9261).
//
//   no-call    no call set: title is just the app name; no call in the top bar
//   title      call set in Settings: "<call> · Ortoo" at once, the top bar too;
//              while linked "<call> · Ortoo · <peer>"
//   restart    the server restarts with another call: the page reconnects, both follow
//   topbar     the call in the menu bar: bold, clearly larger than the menu text,
//              contrast >= 4.5:1 on the menu bar's background, in each of the 9 schemes
//   narrow     (p018 step 2: Help after Settings, Stop Ortoo last) at 900 px, and (0.1.10) at 1010 px (UTC only up to
//              1019 px): one row, nothing wraps; the menu buttons sit exactly
//              where they sit without the call; the Help menu at the right end with
//              or without it, the call just left of Stop Ortoo and Stop Ortoo just
//              left of Help (layout B, p014 g)

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { launchEdge } = require('./edge');

const REPO = path.join(__dirname, '..');
const CDP = 9261;
const HTTP = 3361;
const workdir = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), 'ortoo-mycall-ui-test-'));
fs.mkdirSync(workdir, { recursive: true });
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
const t0 = Date.now();
const out = (...p) => console.log(`[${String(((Date.now() - t0) / 1000).toFixed(1)).padStart(5)} s]`, ...p);

const results = [];
let checks;
const check = (ok, what) => { checks.push({ ok: !!ok, what }); out(`   ${ok ? 'ok  ' : 'FAIL'} ${what}`); };
async function scenario(name, title, fn) {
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
// Like waitFor, but false (no throw) when it never happens.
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

function rgbOf(c) {
  if (c.startsWith('#')) return [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16));
  return c.match(/\d+(\.\d+)?/g).slice(0, 3).map(Number);
}
function lum(c) {
  const [r, g, b] = rgbOf(c).map((v) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
const contrast = (a, b) => { const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x); return (hi + 0.05) / (lo + 0.05); };

const title = () => evalIn('document.title');
// The call shown in the menu bar: '' when none is shown.
const barCall = () => evalIn(`(() => {
  const el = document.querySelector('.menubar #mycall');
  return el && el.offsetParent !== null ? el.textContent.trim() : '';
})()`);

const dir = path.join(workdir, 'station');
const settingsPath = path.join(dir, 'settings.json');
let ortoo;
function startOrtoo(callsign) {
  fs.mkdirSync(path.join(dir, 'files'), { recursive: true });
  fs.writeFileSync(settingsPath, JSON.stringify({
    callsign, varaHost: '127.0.0.1', varaCmdPort: 9195, varaDataPort: 9196,
    httpPort: HTTP, listen: true, modem: 'auto', saveLog: false, downloadDir: path.join(dir, 'files'),
    kissHost: '127.0.0.1', kissPort: 9197,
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

let edge;
(async () => {
  out(`workdir ${workdir}`);
  try {
    startOrtoo('');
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
    await waitFor(async () => !!(await apiState()), 20000, 'Ortoo');
    await send('Page.navigate', { url: `http://127.0.0.1:${HTTP}/` });
    await waitFor(() => evalIn("typeof renderState === 'function' && serverUp === true"), 20000, 'page');
    const appName = await evalIn('appName');
    out(`appName ${appName}`);

    await scenario('no-call', 'no call set: the app name only', async () => {
      const s = await apiState();
      const set = await evalIn('settings.callsign');
      check(!s.mycall && !set, `server has no call (mycall ${JSON.stringify(s.mycall)}, settings ${JSON.stringify(set)})`);
      check(appName === 'Ortoo', `app name "${appName}"`);
      check((await title()) === appName, `title "${await title()}"`);
      check((await barCall()) === '', `no call in the top bar ("${await barCall()}")`);
    });

    await scenario('title', 'call set in Settings: title and top bar at once; the peer while linked', async () => {
      check((await postSettings({ callsign: 'n3lo-7' })) === 200, 'Settings: call N3LO-7 saved');
      check(await becomes(() => evalIn("settings.callsign === 'N3LO-7'"), 2000), 'the page got the new call (settings event)');
      const t1 = Date.now();
      const okTitle = await becomes(async () => (await title()) === 'N3LO-7 · Ortoo', 2000);
      check(okTitle, `title "${await title()}" (${Date.now() - t1} ms)`);
      check(await becomes(async () => (await barCall()) === 'N3LO-7', 1000), `top bar "${await barCall()}"`);
      check((await postSettings({ callsign: 'W6ABC' })) === 200, 'Settings: call changed to W6ABC');
      check(await becomes(() => evalIn("settings.callsign === 'W6ABC'"), 2000), 'the page got the new call (settings event)');
      check(await becomes(async () => (await title()) === 'W6ABC · Ortoo', 2000), `title "${await title()}"`);
      check(await becomes(async () => (await barCall()) === 'W6ABC', 1000), `top bar "${await barCall()}"`);
      // Linked (as the 'state' event would say; no modem here, so the modem is marked online too): the peer goes after the app name.
      const linked = await evalIn("(() => { const was = state; state = { ...state, vara: 'online', session: 'connected', peer: 'K1ABC' }; renderState(); const t = document.title; state = was; renderState(); return [t, document.title]; })()");
      check(linked[0] === 'W6ABC · Ortoo · K1ABC', `linked: title "${linked[0]}"`);
      check(linked[1] === 'W6ABC · Ortoo', `link over: title "${linked[1]}"`);
    });

    await scenario('restart', 'server restarts with another call: the page follows', async () => {
      await stopOrtoo();
      check(await becomes(() => evalIn('serverUp === false'), 10000), 'page saw the server go');
      startOrtoo('K3MID');
      check(await becomes(() => evalIn('serverUp === true'), 20000), 'page reconnected');
      check(await becomes(() => evalIn("settings.callsign === 'K3MID'"), 2000), 'the page got the call (init event)');
      check(await becomes(async () => (await title()) === 'K3MID · Ortoo', 2000), `title "${await title()}"`);
      check(await becomes(async () => (await barCall()) === 'K3MID', 1000), `top bar "${await barCall()}"`);
    });

    const themes = await evalIn('THEMES.map((t) => t.id)');
    await scenario('topbar', 'the call in the top bar: bold, larger, readable in every scheme', async () => {
      for (const theme of themes) {
        const m = await evalIn(`(() => {
          settings.colorTheme = ${JSON.stringify(theme)};
          applyDisplay();
          const el = document.querySelector('.menubar #mycall');
          if (!el || el.offsetParent === null) return null;
          const cs = getComputedStyle(el);
          const btn = getComputedStyle(document.getElementById('m-help'));
          // The background the call is drawn on: its own, else the nearest painted ancestor's.
          let bg = 'rgba(0, 0, 0, 0)';
          for (let n = el; n && /rgba\\(.*, 0\\)$|transparent/.test(bg); n = n.parentElement) bg = getComputedStyle(n).backgroundColor;
          return { text: el.textContent.trim(), weight: Number(cs.fontWeight), size: parseFloat(cs.fontSize), menuSize: parseFloat(btn.fontSize), colour: cs.color, bg };
        })()`);
        if (!m) { check(false, `${theme}: no call in the top bar`); continue; }
        const c = contrast(m.colour, m.bg);
        check(m.weight >= 700 && m.size >= 1.2 * m.menuSize && c >= 4.5,
          `${theme}: "${m.text}" weight ${m.weight}, ${m.size}px vs menu ${m.menuSize}px, ${m.colour} on ${m.bg} ${c.toFixed(2)}:1`);
      }
    });

    await scenario('narrow', 'at 900 and 1010 px: one row, the menu buttons where they were', async () => {
      await evalIn(`(() => { settings.colorTheme = 'black'; applyDisplay(); })()`);
      await postSettings({ callsign: 'KD2ABC-15' }); // a long one
      await becomes(async () => (await barCall()) === 'KD2ABC-15', 2000);
      for (const W of [900, 1010]) {
        out(`   at ${W} px:`);
        await send('Emulation.setDeviceMetricsOverride', { width: W, height: 700, deviceScaleFactor: 1, mobile: false });
        await sleep(200);
        const lay = await evalIn(`(() => {
          const bar = document.querySelector('.menubar');
          const kids = [...bar.children].filter((k) => k.offsetParent !== null);
          const rect = (k) => { const r = k.getBoundingClientRect(); return [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)].join(','); };
          // The buttons left of the call (Help, at the right end, is checked on its own).
          const buttons = () => [...bar.querySelectorAll(':scope > button, :scope > .menu > button')].filter((b) => b.id !== 'm-help').map(rect);
          const help = document.getElementById('m-help');
          const helpRect = () => (help ? rect(help) : null);
          const el = bar.querySelector('#mycall');
          const stop = document.getElementById('m-stop-ortoo');
          const barRight = Math.round(bar.getBoundingClientRect().right);
          const withCall = { buttons: buttons(), help: helpRect(), barH: bar.offsetHeight, rows: kids.map((k) => { const r = k.getBoundingClientRect(); return [r.top, r.bottom]; }), call: el ? el.getBoundingClientRect().right : null, helpLeft: help ? help.getBoundingClientRect().left : null, helpRight: help ? help.getBoundingClientRect().right : null, stopLeft: stop ? stop.getBoundingClientRect().left : null, stopRight: stop ? stop.getBoundingClientRect().right : null, scrollW: document.documentElement.scrollWidth };
          if (el) el.hidden = true; // as renderState hides it (app.js: $('mycall').hidden = !me)
          const without = { buttons: buttons(), help: helpRect(), barH: bar.offsetHeight };
          if (el) el.hidden = false;
          return { withCall, without, barRight, shown: !!el && el.offsetParent !== null, width: innerWidth };
        })()`);
        check(lay.width === W, `window ${lay.width} px`);
        check(lay.shown, 'the call is shown');
        // One row: every item overlaps the first button's line (the call is centred in it, not top-aligned).
        const [top0, bottom0] = lay.withCall.rows[0];
        check(lay.withCall.rows.every(([t, b]) => t < bottom0 && b > top0), `one row (${lay.withCall.rows.map(([t, b]) => `${Math.round(t)}-${Math.round(b)}`).join(' ')})`);
        check(lay.withCall.barH === lay.without.barH, `bar height ${lay.withCall.barH} px, ${lay.without.barH} px without the call`);
        check(JSON.stringify(lay.withCall.buttons) === JSON.stringify(lay.without.buttons), 'menu buttons in the same place with and without the call');
        check(lay.withCall.call !== null && lay.withCall.call <= W && lay.withCall.scrollW <= W, `call inside the window (right ${Math.round(lay.withCall.call)}, page ${lay.withCall.scrollW} px)`);
        // (p018 step 2) Help right after Settings, in the same place with and without the call; the call
        // just left of Stop Ortoo, Stop Ortoo at the right end.
        check(lay.withCall.help !== null && JSON.stringify(lay.withCall.help) === JSON.stringify(lay.without.help), `Help at ${lay.withCall.help} with the call, ${lay.without.help} without`);
        const w = lay.withCall;
        check(w.stopRight !== null && lay.barRight - w.stopRight <= 24, // (p018 look) inside the bar's 20 px margin
         `Stop Ortoo at the right end (its right ${Math.round(w.stopRight)}, the bar's ${lay.barRight})`);
        check(w.call !== null && w.stopLeft !== null && w.call <= w.stopLeft + 1 && w.stopLeft - w.call <= 24, `the call just left of Stop Ortoo (call right ${Math.round(w.call)}, Stop Ortoo left ${Math.round(w.stopLeft)})`);
      }
    });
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
