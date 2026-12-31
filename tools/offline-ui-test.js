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
//   texts       index.html never names VARA FM, but in the two recording level parts (0.1.9),
//               where VARA FM is the program sharing the radio interface: the Chat Setup
//               group "Recording level" (fieldset#rx-settings) and the Help entry "Recording
//               level" (its dt and dd). Only those two are left out, each found once; the check
//               itself is shown to fail on VARA FM in another Help entry and in another Chat
//               Setup group (Window)
//   pages       (orange 2) GET /api/pages: 1 with the page open, 0 when it navigates away
//               (within 1 s: pagehide closes the EventSource), 1 again
//   bfcache     away and back through the history (the back/forward cache): one
//               /api/events connection again (pageshow), and a new log line arrives
//   reload      (orange2 10) after an update (Ortoo back with another page id: ORTOO_TEST_PAGE_ID)
//               the page reloads by itself; the same id: it does not; with a dialog open or text
//               typed: no reload, the banner "Ortoo was updated. Reload the page (Ctrl+R) to use the
//               new version." and its Reload button reloads; the page's files are sent no-cache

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

let ortoo; let edge; let startOrtoo;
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
    // ORTOO_TEST_PAGE_ID: stands in for the page files' hash (a "new version" without changing them).
    startOrtoo = (pageId) => {
      const o = fs.openSync(path.join(dir, 'server.out'), 'a');
      const env = { ...process.env, ORTOO_SETTINGS: settingsPath, PORT: String(HTTP) };
      if (pageId) env.ORTOO_TEST_PAGE_ID = pageId;
      ortoo = spawn(process.execPath, [path.join(REPO, 'server.js')], { env, stdio: ['ignore', o, o], windowsHide: true });
      fs.closeSync(o);
    };
    startOrtoo(null);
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

    await scenario('texts', 'index.html never names VARA FM (but in the recording level group and Help entry)', async () => {
      const html = await (await fetch(`http://127.0.0.1:${HTTP}/`)).text();
      // (recording level, 0.1.9) The two parts where VARA FM is named on purpose (the program that
      // shares the radio interface, not Ortoo's modem). Each is cut out only if found exactly once.
      const RX_GROUP = /<fieldset id="rx-settings">[\s\S]*?<\/fieldset>/g;
      const RX_HELP = /<dt>Recording level<\/dt><dd>[\s\S]*?<\/dd>/g;
      const vara = (h) => {
        const parts = [RX_GROUP, RX_HELP].map((re) => (h.match(re) || []));
        let rest = h;
        for (const re of [RX_GROUP, RX_HELP]) rest = rest.replace(re, '');
        const hits = rest.split('\n').filter((l) => /VARA/.test(l)).map((l) => l.trim().slice(0, 80));
        return { counts: parts.map((p) => p.length), named: parts.map((p) => p.some((x) => /VARA FM/.test(x))), hits };
      };
      const r = vara(html);
      check(r.counts[0] === 1 && r.counts[1] === 1, `the Chat Setup group "Recording level" and the Help entry "Recording level" found once each (${r.counts.join(', ')})`);
      check(r.named[0] && r.named[1], `both name VARA FM (so the cut is what lets them: ${r.named.join(', ')})`);
      check(r.hits.length === 0, `lines naming VARA elsewhere: ${r.hits.length ? JSON.stringify(r.hits) : 'none'}`);
      // The check is no wider than that: VARA FM put in another Help entry, or in another Chat
      // Setup group, is found.
      const helpDt = (html.match(/<dt>(?!Recording level<)[^<]+<\/dt><dd>/) || [])[0];
      const winLegend = '<legend>Window</legend>';
      check(!!helpDt && html.includes(winLegend), `another Help entry (${helpDt ? helpDt.slice(4, 40) : 'none'}) and the Window group found`);
      if (helpDt) check(vara(html.replace(helpDt, `${helpDt}VARA FM `)).hits.length === r.hits.length + 1, 'VARA FM in another Help entry: found');
      check(vara(html.replace(winLegend, `${winLegend}\n<p>VARA FM</p>`)).hits.length === r.hits.length + 1, 'VARA FM in the Chat Setup group Window: found');
      check(html.includes('<legend>Station</legend>') && vara(html.replace('<legend>Station</legend>', '<legend>Station</legend>\n<p>VARA FM</p>')).hits.length === r.hits.length + 1, 'VARA FM in the Chat Setup group Station: found');
    });

    // Last: it navigates the page away and back.
    await scenario('pages', 'GET /api/pages counts the open pages (Start opens no tab when one is open): the page, then none when it navigates away, then it again', async () => {
      const pages = async () => { try { return (await (await fetch(`http://127.0.0.1:${HTTP}/api/pages`)).json()).pages; } catch (e) { return `error: ${e.message}`; } };
      check(await pages() === 1, `this page open: 1 (${await pages()})`);
      const t0 = Date.now();
      await send('Page.navigate', { url: 'about:blank' });
      let ok = false;
      for (let i = 0; i < 30 && !ok; i++) { ok = (await pages()) === 0; if (!ok) await sleep(100); }
      const took = Date.now() - t0;
      check(ok, `navigated away: 0 (${await pages()})`);
      // pagehide closes the EventSource: the server hears it at once, not when
      // Edge flushes the page from its back/forward cache (2.5-3.6 s).
      check(ok && took <= 1000, `the SSE close reached the server within 1 s (${ok ? `${took} ms` : 'not in 3 s'})`);
      await send('Page.navigate', { url: `http://127.0.0.1:${HTTP}/` });
      ok = false;
      for (let i = 0; i < 50 && !ok; i++) { ok = (await pages()) === 1; if (!ok) await sleep(100); }
      check(ok, `back: 1 (${await pages()})`);
    });

    // After 'pages': away and back through the history, the page comes out of
    // the back/forward cache: pageshow (persisted) connects again, once.
    await scenario('bfcache', 'back from the back/forward cache: one /api/events connection again, and the page is live', async () => {
      const pages = async () => { try { return (await (await fetch(`http://127.0.0.1:${HTTP}/api/pages`)).json()).pages; } catch (e) { return `error: ${e.message}`; } };
      await evalIn('window.__bfMark = 1');
      await send('Page.navigate', { url: 'about:blank' });
      await waitFor(async () => (await evalIn('location.href')) === 'about:blank', 5000, 'about:blank');
      const h = await send('Page.getNavigationHistory');
      await send('Page.navigateToHistoryEntry', { entryId: h.entries[h.currentIndex - 1].id });
      await waitFor(async () => (await evalIn('location.href')) === `http://127.0.0.1:${HTTP}/`, 5000, 'the page again');
      check(await evalIn('window.__bfMark') === 1, `restored from the back/forward cache (mark ${await evalIn('String(window.__bfMark)')})`);
      let ok = false;
      for (let i = 0; i < 50 && !ok; i++) { ok = (await pages()) === 1; if (!ok) await sleep(100); }
      await sleep(1500);
      check(ok && await pages() === 1, `one connection: pages 1 (${await pages()})`);
      const saved = `[...document.querySelectorAll('#screen > *')].filter((e) => e.textContent.includes('Settings saved')).length`;
      const before = await evalIn(saved);
      // listen, unchanged: not one of server.js QUIET_KEYS, so the save logs "Settings saved".
      const { listen } = await (await fetch(`http://127.0.0.1:${HTTP}/api/settings`)).json();
      await fetch(`http://127.0.0.1:${HTTP}/api/settings`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ listen }) });
      ok = false;
      for (let i = 0; i < 30 && !ok; i++) { ok = (await evalIn(saved)) === before + 1; if (!ok) await sleep(100); }
      check(ok, `live: a new line ("Settings saved") arrives (${before} -> ${await evalIn(saved)})`);
    });

    // After 'pages' (it restarts Ortoo under the page).
    await scenario('reload', 'after an update the page reloads by itself, unless a dialog is open or text is typed: then the banner (orange2 10)', async () => {
      for (const f of ['/', '/app.js', '/style.css']) {
        const r = await fetch(`http://127.0.0.1:${HTTP}${f}`);
        check(/no-cache/.test(r.headers.get('cache-control') || ''), `${f}: Cache-Control no-cache, a reload gets the new file (${r.headers.get('cache-control')})`);
      }
      const restart = async (pageId) => {
        const p = ortoo;
        const gone = new Promise((r) => p.once('exit', r));
        p.kill();
        await gone;
        await waitFor(() => evalIn('serverUp === false').catch(() => false), 10000, 'the page to see Ortoo gone');
        startOrtoo(pageId);
        await waitFor(async () => (await fetch(`http://127.0.0.1:${HTTP}/api/state`)).ok, 20000, 'Ortoo back');
      };
      const mark = () => evalIn('(window.__mark = 1, true)');
      const marked = () => evalIn('window.__mark === 1').catch(() => null);
      const back = () => waitFor(() => evalIn("typeof serverUp !== 'undefined' && serverUp === true && !!settings.callsign").catch(() => false), 20000, 'the page connected again');
      const banner = () => evalIn("(() => { const b = document.getElementById('update-banner'); return b && !b.hidden ? b.textContent.replace(/\\s+/g, ' ').trim() : null; })()").catch(() => null);
      // A new version: reloaded (the mark gone), no banner.
      await mark();
      await restart('test-A');
      await back();
      await sleep(1000);
      check(await marked() === false, 'Ortoo back with another page id: the page reloaded by itself (its mark is gone)');
      check(await banner() === null, 'no banner after the reload');
      // The same version again: no reload.
      await mark();
      await restart('test-A');
      await back();
      await sleep(1500);
      check(await marked() === true, 'Ortoo back with the same page id: no reload (the mark is kept)');
      // A dialog open: no reload, the banner.
      await evalIn('(ui.dlgHelp.showModal(), true)');
      await restart('test-B');
      await back();
      await sleep(1500);
      check(await marked() === true, 'a new version with a dialog open: no reload (the mark is kept)');
      const text = await banner();
      check(/^Ortoo was updated\. Reload the page \(Ctrl\+R\) to use the new version\./.test(text || ''), `the banner (${JSON.stringify(text)})`);
      await evalIn('(ui.dlgHelp.close(), true)');
      // Text typed (no dialog): no reload either.
      await evalIn("(document.getElementById('update-banner').hidden = true, ui.message.disabled = false, ui.message.value = 'draft', true)");
      await restart('test-C');
      await back();
      await sleep(1500);
      check(await marked() === true && /^Ortoo was updated/.test((await banner()) || ''), 'a new version with text typed: no reload, the banner');
      // Its Reload button reloads.
      await evalIn("(ui.message.value = '', document.getElementById('update-reload').click(), true)").catch(() => null);
      await sleep(500);
      await back();
      check(await marked() === false, 'the banner\'s Reload reloads the page');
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
