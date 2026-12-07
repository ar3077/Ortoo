// offline-ui-test.js — Ortoo's own page (headless Edge) while no modem has been
// detected: it works as for VardeFM, the only modem Ortoo works with.
//
//   node tools/offline-ui-test.js [workdir]
//
// One Ortoo (HTTP 3491, no modem: scratch ports 9930-9932, CDP 9381). Scenarios:
//
//   caps        caps() with no modem: VardeFM's (MODEM_CAPS.VardeFM in server.js),
//               with nativeVia on (Connect's Via fields stay usable until the
//               VERSION reply says otherwise)
//   status      the offline line with no reason from the server names VardeFM only
//   menu        CQ / Broadcast: "Not available on this modem: its KISS port is not
//               connected"; Send File: "Modem not connected" (it has To / Via)
//   via         Broadcast's Via fields off (no KISS port), Connect's on
//   afterfile   Help → Send File and the checkbox's tooltip: VardeFM's sentence only
//   recent      a Recent path's Vias: only a VardeFM one's ("via … (digipeated)");
//               an untagged (older, VARA FM) one fills the target only
//   sendfile    the Send File dialog shows To / Via
//   settings    Chat Setup has no Modem choice, and saving it works
//   texts       index.html never names VARA FM
//   pages       (orange 2) GET /api/pages: 1 with the page open, 0 when it navigates away, 1 again

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { launchEdge } = require('./edge');

const REPO = path.join(__dirname, '..');
const CDP = 9381;
const HTTP = 3491;
const workdir = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), 'ortoo-offline-ui-test-'));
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
    await sleep(150);
  }
}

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

// server.js MODEM_CAPS.VardeFM, nativeVia on (see the header).
const VARDE_CAPS = { kiss: 'probe', listenCq: false, cqframe: false, via: false, nativeVia: true, ackInSession: true, snr: true, gentleStop: true, levelsProbe: true, levels: false };
const NO_KISS = 'Not available on this modem: its KISS port is not connected';
const AFTER_FILE = 'After the other station confirms your file, and no chat or file has been sent or received for 10 s.';

let ortoo; let edge;
(async () => {
  out(`workdir ${workdir}`);
  try {
    const dir = path.join(workdir, 'N3LO');
    fs.mkdirSync(path.join(dir, 'files'), { recursive: true });
    const settingsPath = path.join(dir, 'settings.json');
    fs.writeFileSync(settingsPath, JSON.stringify({
      callsign: 'N3LO', varaHost: '127.0.0.1', varaCmdPort: 9930, varaDataPort: 9931,
      httpPort: HTTP, listen: true, modem: 'auto', saveLog: false, downloadDir: path.join(dir, 'files'),
      kissHost: '127.0.0.1', kissPort: 9932,
    }, null, 2));
    const o = fs.openSync(path.join(dir, 'server.out'), 'a');
    ortoo = spawn(process.execPath, [path.join(REPO, 'server.js')], { env: { ...process.env, ORTOO_SETTINGS: settingsPath, PORT: String(HTTP) }, stdio: ['ignore', o, o], windowsHide: true });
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
    await waitFor(async () => (await fetch(`http://127.0.0.1:${HTTP}/api/state`)).ok, 20000, 'Ortoo');
    await send('Page.navigate', { url: `http://127.0.0.1:${HTTP}/` });
    await waitFor(() => evalIn("typeof caps === 'function' && typeof statusText === 'function' && !!$('m-cq')"), 20000, 'page');
    await waitFor(() => evalIn("state.vara === 'offline' && !state.modem && !!settings.callsign"), 20000, 'the page offline');
    await sleep(1000); // the page's own first renders

    await scenario('caps', 'caps() with no modem: VardeFM\'s, Connect Via on', async () => {
      const c = await evalIn('JSON.stringify(caps())');
      check(c === JSON.stringify(VARDE_CAPS), `caps() ${c}`);
    });

    await scenario('status', 'the offline line names VardeFM only', async () => {
      const t = await evalIn('(() => { const e = state.varaError; state.varaError = null; const t = statusText(); state.varaError = e; return t; })()');
      check(t === 'Modem offline. Is VardeFM running? Retrying every 5 s.', `no reason: "${t}"`);
      const live = await evalIn('statusText()');
      check(!/VARA/.test(live), `with the server's reason: "${live}"`);
    });

    await scenario('menu', 'CQ / Broadcast: no KISS port; Send File: modem not connected', async () => {
      const m = await evalIn(`(() => { const g = (id) => ({ disabled: $(id).disabled, title: $(id).title });
        return { cq: g('m-cq'), bc: g('m-broadcast'), sf: g('m-sendfile') }; })()`);
      check(m.cq.disabled && m.cq.title === NO_KISS, `CQ ${JSON.stringify(m.cq)}`);
      check(m.bc.disabled && m.bc.title === NO_KISS, `Broadcast ${JSON.stringify(m.bc)}`);
      check(m.sf.disabled && m.sf.title === 'Modem not connected', `Send File ${JSON.stringify(m.sf)}`);
    });

    await scenario('via', 'Broadcast Via off (no KISS port), Connect Via on', async () => {
      const v = await evalIn(`(() => { const g = (id) => ({ disabled: $(id).disabled, title: $(id).title });
        return { bc1: g('bc-via1'), bc2: g('bc-via2'), c1: g('via1'), c2: g('via2') }; })()`);
      check(v.bc1.disabled && v.bc1.title === NO_KISS && v.bc2.disabled && v.bc2.title === NO_KISS, `Broadcast Via ${JSON.stringify([v.bc1, v.bc2])}`);
      check(!v.c1.disabled && !v.c2.disabled, `Connect Via ${JSON.stringify([v.c1, v.c2])}`);
    });

    await scenario('afterfile', 'Disconnect after my file is delivered: VardeFM\'s sentence', async () => {
      const a = await evalIn("({ help: $('help-afterfile').textContent, tip: $('lbl-afterfile').title })");
      check(a.help === AFTER_FILE, `Help: "${a.help}"`);
      check(a.tip === AFTER_FILE, `tooltip: "${a.tip}"`);
    });

    await scenario('recent', 'Recent paths: a VardeFM one\'s Vias, an untagged one\'s target only', async () => {
      const r = await evalIn(`({
        varde: recentLabel({ target: 'K1ABC', vias: ['W6ABC'], modem: 'VardeFM' }),
        old: recentLabel({ target: 'K1ABC', vias: ['W6ABC'] }),
        direct: recentLabel({ target: 'K1ABC', vias: [] }),
        oldUsable: recentViasUsable({ target: 'K1ABC', vias: ['W6ABC'] }),
      })`);
      check(r.varde === 'K1ABC via W6ABC (digipeated)', `VardeFM: "${r.varde}"`);
      check(r.old === 'K1ABC (target only)' && r.oldUsable === false, `untagged: "${r.old}" (usable ${r.oldUsable})`);
      check(r.direct === 'K1ABC (direct)', `direct: "${r.direct}"`);
    });

    await scenario('sendfile', 'the Send File dialog shows To / Via', async () => {
      const s = await evalIn("(() => { openSendFile(); const r = { route: !$('sf-route').hidden }; $('dlg-sendfile').close(); return r; })()");
      check(s.route, `To / Via shown: ${s.route}`);
    });

    await scenario('settings', 'Chat Setup: no Modem choice; saving works', async () => {
      const has = await evalIn("!!$('form-settings').elements.modem");
      check(!has, `Modem choice present: ${has}`);
      await evalIn("openChatSetup(); $('form-settings').requestSubmit(); true");
      const done = await waitFor(() => evalIn("!ui.dlgSettings.open && $('settings-error').hidden"), 5000, 'the dialog to close').catch(() => false);
      const err = await evalIn("$('settings-error').hidden ? '' : $('settings-error').textContent");
      check(done, `saved and closed${err ? ` (error: ${err})` : ''}`);
      const saved = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
      check(saved.modem === 'auto' || saved.modem === undefined, `settings.json modem ${JSON.stringify(saved.modem)}`);
    });

    await scenario('texts', 'index.html never names VARA FM', async () => {
      const html = await (await fetch(`http://127.0.0.1:${HTTP}/`)).text();
      const hits = html.split('\n').filter((l) => /VARA/.test(l)).map((l) => l.trim().slice(0, 80));
      check(hits.length === 0, `lines naming VARA: ${hits.length ? JSON.stringify(hits) : 'none'}`);
    });

    // Last: it navigates the page away and back.
    await scenario('pages', 'GET /api/pages counts the open pages (Start opens no tab when one is open): the page, then none when it navigates away, then it again', async () => {
      const pages = async () => { try { return (await (await fetch(`http://127.0.0.1:${HTTP}/api/pages`)).json()).pages; } catch (e) { return `error: ${e.message}`; } };
      check(await pages() === 1, `this page open: 1 (${await pages()})`);
      await send('Page.navigate', { url: 'about:blank' });
      let ok = false;
      for (let i = 0; i < 30 && !ok; i++) { ok = (await pages()) === 0; if (!ok) await sleep(100); }
      check(ok, `navigated away: 0 (${await pages()})`);
      await send('Page.navigate', { url: `http://127.0.0.1:${HTTP}/` });
      ok = false;
      for (let i = 0; i < 50 && !ok; i++) { ok = (await pages()) === 1; if (!ok) await sleep(100); }
      check(ok, `back: 1 (${await pages()})`);
    });
  } catch (err) {
    out(`setup failed: ${err.stack || err.message}`);
    results.push({ name: 'setup', title: err.message, ok: false });
  } finally {
    try { ws && ws.close(); } catch { /* closed */ }
    if (edge) { const { left } = await edge.close(); if (left.length) out(`Edge processes still running: ${left.join(', ')}`); }
    if (ortoo) ortoo.kill();
  }
  out('=== summary');
  for (const r of results) out(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}: ${r.title}`);
  const failed = results.filter((r) => !r.ok).length;
  out(failed ? `${failed} of ${results.length} FAILED` : `all ${results.length} passed`);
  process.exit(failed ? 1 : 0);
})();
