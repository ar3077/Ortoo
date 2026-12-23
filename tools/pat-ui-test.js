// pat-ui-test.js: the menu bar's "Winlink" (Winlink (Pat)) in Ortoo's own page (headless
// Edge). Pat is tools/fake-pat.js in a copy of node.exe (see pat-test.js);
// nothing contacts Winlink (HTTP_PROXY / HTTPS_PROXY point at a dead port, and
// Edge runs with --proxy-server at one too).
//
//   node tools/pat-ui-test.js [workdir]
//
// One Ortoo (HTTP 3571, no modem: the settings' modem ports 9973-9975 are held
// by silent listeners), CDP 9271. Browse's picker is ORTOO_TEST_PAT_PICK.
//
//   button      "Winlink" in the menu bar (tooltip: Winlink (Pat) ...), enabled, with no modem online
//               (for everyone)
//   first       no pat.exe yet: the click opens the dialog (Pat's Releases page
//               as a link to a new tab, Browse for pat.exe..., internet only),
//               no tab
//   browse      Browse: pat.exe shown in the dialog, Open Winlink (Pat) offered
//   open        Open: Pat's page in a new tab, the dialog closes, the chat line
//   again       the menu button with pat.exe set: a new tab on the same Pat,
//               no dialog
//   error       Pat does not start: the dialog with Pat's last line, no tab
//               left behind

'use strict';

const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');
const { spawn } = require('child_process');
const { launchEdge } = require('./edge');

const REPO = path.join(__dirname, '..');
const FAKE_PAT = path.join(__dirname, 'fake-pat.js');
const CDP = 9271;
const HTTP = 3571;
const MODEM_PORTS = [9973, 9974, 9975];
const RELEASES = 'https://github.com/la5nta/pat/releases';
const workdir = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), 'ortoo-pat-ui-test-'));
fs.mkdirSync(workdir, { recursive: true });
const PICK = path.join(workdir, 'pick.txt');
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
async function evalIn(expr, userGesture = false) {
  const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true, userGesture });
  if (r.exceptionDetails) throw new Error(`eval: ${JSON.stringify(r.exceptionDetails).slice(0, 300)}`);
  return r.result.value;
}
const click = (sel) => evalIn(`document.querySelector(${JSON.stringify(sel)}).click()`, true);
// Web pages only: Edge may open its own (edge://sync-confirmation-dialog/) on its own.
const pages = async () => (await (await fetch(`http://127.0.0.1:${CDP}/json/list`)).json()).filter((t) => t.type === 'page' && !/^edge:/.test(t.url));
const shown = (sel) => evalIn(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); return !!e && !e.hidden && e.offsetParent !== null; })()`);
const text = (sel) => evalIn(`(document.querySelector(${JSON.stringify(sel)}) || {}).textContent || ''`);
const dlgOpen = () => evalIn("document.getElementById('dlg-pat') ? document.getElementById('dlg-pat').open : false");

function fakePat(folder, behaviour = {}) {
  const dir = path.join(workdir, folder);
  fs.mkdirSync(dir, { recursive: true });
  const exe = path.join(dir, 'pat.exe');
  fs.copyFileSync(process.execPath, exe);
  fs.writeFileSync(path.join(dir, 'behaviour.json'), JSON.stringify(behaviour));
  return { dir, exe, runs: () => (fs.existsSync(path.join(dir, 'runs.log')) ? fs.readFileSync(path.join(dir, 'runs.log'), 'utf8') : '').split('\n').filter(Boolean).map((l) => JSON.parse(l)) };
}
function holdPort(port) {
  return new Promise((resolve, reject) => {
    const srv = net.createServer((sock) => { sock.on('error', () => {}); });
    srv.once('error', (err) => reject(new Error(`port ${port} is in use (${err.code})`)));
    srv.listen(port, '127.0.0.1', () => resolve(srv));
  });
}

const dir = path.join(workdir, 'data');
const settingsPath = path.join(dir, 'settings.json');
let ortoo;
function startOrtoo() {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(settingsPath, JSON.stringify({ callsign: 'N3LO-4', varaCmdPort: MODEM_PORTS[0], varaDataPort: MODEM_PORTS[1], kissPort: MODEM_PORTS[2],
    saveLog: false, checkUpdates: false, downloadDir: path.join(workdir, 'Received') }, null, 2));
  const o = fs.openSync(path.join(workdir, 'server.out'), 'a');
  ortoo = spawn(process.execPath, [path.join(REPO, 'server.js')], {
    env: { ...process.env, ORTOO_SETTINGS: settingsPath, PORT: String(HTTP), ORTOO_DOCUMENTS: path.join(workdir, 'Documents'),
      NODE_OPTIONS: `--require "${FAKE_PAT.replace(/\\/g, '/')}"`, HTTP_PROXY: 'http://127.0.0.1:9', HTTPS_PROXY: 'http://127.0.0.1:9',
      ORTOO_TEST_PAT_PICK: PICK, ORTOO_PAT_START_WAIT_MS: '3000' },
    stdio: ['ignore', o, o], windowsHide: true,
  });
}
async function stopOrtoo() {
  if (!ortoo) return;
  const p = ortoo;
  ortoo = null;
  const gone = new Promise((r) => p.once('exit', r));
  p.kill();
  await gone;
}
const post = async (p, body) => {
  const r = await fetch(`http://127.0.0.1:${HTTP}${p}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return { status: r.status, json: await r.json().catch(() => null) };
};

let edge;
const held = [];
(async () => {
  out(`workdir ${workdir}`);
  try {
    for (const p of MODEM_PORTS) held.push(await holdPort(p));
    const good = fakePat('good');
    const crash = fakePat('crash', { http: 'crash' });
    startOrtoo();
    edge = launchEdge({ cdp: CDP, profile: path.join(workdir, 'edge'), args: ['--proxy-server=127.0.0.1:9'] });
    await waitFor(async () => {
      const p = (await pages())[0];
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
    await send('Emulation.setDeviceMetricsOverride', { width: 1200, height: 800, deviceScaleFactor: 1, mobile: false });
    await waitFor(async () => (await fetch(`http://127.0.0.1:${HTTP}/api/state`)).ok, 20000, 'Ortoo');
    await send('Page.navigate', { url: `http://127.0.0.1:${HTTP}/` });
    await waitFor(() => evalIn("typeof renderState === 'function' && serverUp === true"), 20000, 'page');

    await scenario('button', '"Winlink" in the menu bar, enabled, no modem online', async () => {
      check(await shown('.menubar #m-pat'), 'shown in the menu bar');
      // "Winlink", not "Winlink (Pat)": the bar must stay one row at 900 px with a long call (mycall-ui narrow).
      check((await text('#m-pat')).trim() === 'Winlink', `text "${(await text('#m-pat')).trim()}"`);
      check(/^Winlink \(Pat\)/.test(await evalIn("document.getElementById('m-pat').title")), `its tooltip names Winlink (Pat) (${await evalIn("document.getElementById('m-pat').title")})`);
      check(!(await evalIn("!!(document.getElementById('m-pat') || {}).disabled")), 'enabled');
      check(await evalIn("state.vara !== 'online'"), 'with no modem online');
    });

    await scenario('first', 'no pat.exe yet: the dialog (Releases link, Browse), no tab', async () => {
      const n = (await pages()).length;
      await click('#m-pat');
      check(await becomes(dlgOpen, 3000), 'the Winlink (Pat) dialog opens');
      const a = await evalIn(`(() => { const a = document.querySelector('#dlg-pat a#pat-releases'); return a ? { href: a.href, target: a.target, rel: a.rel } : null; })()`);
      check(a && a.href === RELEASES, `link to Pat's Releases page (${a && a.href})`);
      check(a && a.target === '_blank' && /noopener/.test(a.rel), `in a new tab, noopener (${a && a.target} ${a && a.rel})`);
      check(await shown('#pat-browse') && /Browse for pat\.exe/.test(await text('#pat-browse')), 'Browse for pat.exe... shown');
      check(!(await shown('#pat-open')), 'no Open button yet');
      check(/internet/i.test(await text('#dlg-pat')), 'says internet only');
      await sleep(500);
      check((await pages()).length === n, 'no tab opened');
    });

    await scenario('browse', 'Browse: pat.exe shown, Open offered', async () => {
      fs.writeFileSync(PICK, good.exe);
      await click('#pat-browse');
      check(await becomes(async () => (await text('#pat-path')).includes(good.exe), 5000), `the dialog shows ${good.exe}`);
      check(await shown('#pat-open'), 'Open Winlink (Pat) shown');
      check(await evalIn('settings.patPath') === good.exe, 'settings.patPath');
    });

    let url = null;
    await scenario('open', "Open: Pat's page in a new tab, the dialog closes, the chat line", async () => {
      const n = (await pages()).length;
      await click('#pat-open');
      const tab = await waitFor(async () => (await pages()).find((t) => /^http:\/\/127\.0\.0\.1:\d+\/ui$/.test(t.url)), 10000, "Pat's tab").catch(() => null);
      url = tab && tab.url;
      check(!!tab, `a tab on Pat's page (${url})`);
      check((await pages()).length === n + 1, 'one new tab');
      check(!(await dlgOpen()), 'the dialog closed');
      check(await becomes(async () => /Winlink \(Pat\) opened on 127\.0\.0\.1:\d+, internet only\./.test(await text('#screen')), 3000), 'the chat line');
    });

    await scenario('again', 'the menu button with pat.exe set: a new tab on the same Pat, no dialog', async () => {
      const n = (await pages()).filter((t) => t.url === url).length;
      await click('#m-pat');
      check(await becomes(async () => (await pages()).filter((t) => t.url === url).length === n + 1, 10000), `another tab on ${url}`);
      check(!(await dlgOpen()), 'no dialog');
      check(good.runs().filter((r) => r.args[0] === 'http').length === 1, 'still one Pat');
    });

    await scenario('error', "Pat does not start: the dialog with Pat's last line, no tab left", async () => {
      const r = await post('/api/pat/path', { path: crash.exe });
      check(r.status === 200, `pat.exe set to one that crashes (${r.status})`);
      for (const x of good.runs()) if (x.args[0] === 'http') { try { process.kill(x.pid); } catch { /* gone */ } }
      await sleep(500);
      const n = (await pages()).length;
      await click('#m-pat');
      check(await becomes(async () => (await dlgOpen()) && /panic: fake crash/.test(await text('#pat-msg')), 8000), `the dialog with Pat's line (${await text('#pat-msg')})`);
      await sleep(500);
      check((await pages()).length === n, `no tab left (${(await pages()).map((t) => t.url).join(', ')})`);
    });
  } catch (err) {
    out(`setup failed: ${err.stack || err.message}`);
    results.push({ name: 'setup', title: err.message, ok: false });
  } finally {
    try { ws && ws.close(); } catch { /* closed */ }
    if (edge) { const { left } = await edge.close(); if (left.length) out(`Edge processes still running: ${left.join(', ')}`); }
    await stopOrtoo();
    for (const s of held) s.close();
  }
  out('=== summary');
  for (const r of results) out(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}: ${r.title}`);
  const passed = results.filter((r) => r.ok).length;
  console.log(`\n${passed} passed, ${results.length - passed} failed (of ${results.length})${passed === results.length && passed ? ' - ALL PASS' : ''}`);
  process.exit(passed === results.length && passed ? 0 : 1);
})();
