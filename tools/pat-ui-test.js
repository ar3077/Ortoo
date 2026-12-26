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
//               as a link to a new tab, "Get Pat for me" the main button, then
//               "I already have it: Browse...", internet only), no tab
//   get         Get Pat for me (fake GitHub, a test zip): offline: the plain line,
//               Get again offered; slow: the progress (Downloading Pat: x of y MB)
//               and Cancel (back as before); then done: the unpacked pat.exe
//               shown, Open offered, Get hidden, "Pat 1.1.0 is downloaded and
//               ready." (not after a failure or Cancel), "Get Pat for me downloads
//               ..." hidden (the first paragraph, the path, the first-open text kept);
//               closed and opened again: no "ready" any more
//   browse      a pat.exe Windows does not start: "Windows did not start this pat.exe.
//               ..." (no path) in the box, alone; then Browse: pat.exe shown, Open offered, no
//               "ready" any more
//   (again also: Settings > Winlink (Pat)... has "Pat's settings": a new tab on /ui/config)
//   (first-open text: "Pat needs your grid square ... click Save Changes." in the dialog
//               while pat.exe is set and Pat's settings were never saved)
//   open        Open, not saved once yet: Pat's settings page (/ui/config) in a
//               new tab, the dialog closes, the chat line
//   again       saved once (config.json written again), the menu button: a new
//               tab on the same Pat's /ui, no dialog
//   stop-ask    Pat connected: Stop Ortoo asks first (the box: "Winlink (Pat) is
//               connected to W1AW-10. ...", Stop anyway / Wait); Wait sends
//               nothing; Stop anyway: Pat ended, Stop runs (ORTOO_STOP_CMD stub)
//   update-ask  Pat connected: Install now asks the same (Install anyway / Wait);
//               Install anyway: Pat ended, the download starts (fake GitHub,
//               ORTOO_UPDATE_CMD)
//   settings    Settings > Winlink (Pat)... (after Stop Ortoo...): the dialog with the current
//               pat.exe, Browse, Open; another pat.exe while Pat runs: a note that the new
//               one is used at Pat's next start (also after a reload); back: no note
//   setup-ask   Pat connected: Settings > Station Setup... > Change... > Yes asks
//               the same (Change anyway / Wait); Wait starts nothing; Change
//               anyway: Pat ended, Setup started (ORTOO_SETUP_CMD stub)
//   error       Pat does not start: the dialog with Pat's last line, no tab
//               left behind; Open in the dialog that said "ready": the reason alone
//   gone        pat.exe set, then deleted (as Windows security may do): the menu button
//               and Settings > Winlink (Pat)... show the box as on first use (Get Pat
//               for me, I already have it: Browse...) saying pat.exe is gone; Get puts
//               it back, Pat's settings kept, no first-open text; a failed Get, a blocked
//               Browse: only the new message, not the "gone" line; in a 900x220 window a
//               new message is scrolled into view
//   (every state of the box: no scrolling at 900x600, every line and button in view;
//               ORTOO_PATBOX_SHOTS=<folder>: a screenshot of each, 01-first.png ...)

'use strict';

const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');
const { spawn } = require('child_process');
const { launchEdge } = require('./edge');
const crypto = require('crypto');
const { fakeGitHub, release } = require('./update/fake-github');
const { makeZip } = require('./update/make-zip');
const PAT_ZIP = makeZip([{ name: 'pat_1.1.0_windows_i386/LICENSE', data: 'MIT (fake)\r\n', deflate: true },
  { name: 'pat_1.1.0_windows_i386/pat.exe', data: fs.readFileSync(process.execPath) }]);

const REPO = path.join(__dirname, '..');
const FAKE_PAT = path.join(__dirname, 'fake-pat.js');
const CDP = 9271;
const HTTP = 3571;
const MODEM_PORTS = [9973, 9974, 9975];
const RELEASES = 'https://github.com/la5nta/pat/releases';
const workdir = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), 'ortoo-pat-ui-test-'));
fs.mkdirSync(workdir, { recursive: true });
const PICK = path.join(workdir, 'pick.txt');
const GH = 7986;
const API = `http://127.0.0.1:${GH}`;
const STUB = path.join(workdir, 'stop-stub.js');
const STUB_LOG = path.join(workdir, 'stop-stub.log');
const STOP_PS1 = path.join(workdir, 'ortoo-stop.ps1');
const READY = 'Pat 1.1.0 is downloaded and ready.';
// Short texts, no path (server.js PAT_BLOCKED_HELP, app.js PAT_GONE_TEXT).
const HELP_B = 'Windows security may have blocked it: see Windows Security > Protection history. The rest of Ortoo works.';
const PATH_START = `Windows did not start this pat.exe. ${HELP_B}`;
const GOT_START = `Pat was downloaded, but Windows did not start it. ${HELP_B}`;
const GONE_TEXT = 'Pat is missing. Windows security may have removed it: see Windows Security > Protection history. Get Pat again, or choose another pat.exe. Your Pat settings and mail are safe.';
// The dialog at 900x600 (100 %): no scrolling, every shown line and button inside it; a
// screenshot of the state in ORTOO_PATBOX_SHOTS (a folder) when given. Back to 1200x800 after.
const SHOTS = process.env.ORTOO_PATBOX_SHOTS || '';
const VIEW = (width, height) => send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
const MEASURE = `(() => { const d = document.getElementById('dlg-pat'); const db = d.getBoundingClientRect();
  const inView = (e) => { const b = e.getBoundingClientRect(); return b.top >= Math.max(0, db.top) - 0.5 && b.bottom <= Math.min(innerHeight, db.bottom) + 0.5 && b.left >= 0 && b.right <= innerWidth; };
  const btns = [...d.querySelectorAll('.buttons button')].filter((b) => !b.hidden);
  const lines = [...d.querySelectorAll('form > p')].filter((e) => !e.hidden && e.textContent.trim());
  return { open: d.open, over: d.scrollHeight - d.clientHeight, top: Math.round(db.top), bottom: Math.round(db.bottom), buttons: btns.length, buttonsIn: btns.every(inView), lines: lines.length, linesIn: lines.every(inView), msgIn: document.getElementById('pat-msg').hidden || inView(document.getElementById('pat-msg')) }; })()`;
async function fits(name) {
  await VIEW(900, 600);
  await sleep(200);
  const m = await evalIn(MEASURE);
  check(m && m.open && m.over <= 1 && m.top >= 0 && m.bottom <= 600 && m.buttonsIn && m.linesIn, `${name}, 900x600: no scrolling, every line and button in view (${JSON.stringify(m)})`);
  if (SHOTS) {
    const r = await send('Page.captureScreenshot', { format: 'png' });
    fs.mkdirSync(SHOTS, { recursive: true });
    fs.writeFileSync(path.join(SHOTS, `${name}.png`), Buffer.from(r.data, 'base64'));
  }
  await VIEW(1200, 800);
  await sleep(100);
}
// One message at a time: after a failed Get, Browse or Open, only the new message.
const oneMessage = async () => await shown('#pat-msg') && !(await shown('#pat-gone')) && !(await shown('#pat-first')) && !(await shown('#pat-note')) && !(await shown('#pat-ready'));
const FIRST = 'Pat needs your grid square and your Winlink password. Enter them on the next page and click Save Changes.';
const PAT_CFG = path.join(workdir, 'data-Pat', 'config', 'pat', 'config.json');
const SETUP_STUB = path.join(workdir, 'setup-stub.js');
const SETUP_LOG = path.join(workdir, 'setup-stub.log');
const SETUP_PS1 = path.join(workdir, 'ortoo-setup.ps1');
const setupRuns = () => (fs.existsSync(SETUP_LOG) ? fs.readFileSync(SETUP_LOG, 'utf8') : '').split('\n').filter(Boolean);
const stubRuns = () => (fs.existsSync(STUB_LOG) ? fs.readFileSync(STUB_LOG, 'utf8') : '').split('\n').filter(Boolean);
const pidAlive = (pid) => { try { process.kill(pid, 0); return true; } catch (err) { return err.code === 'EPERM'; } };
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
  return { dir, exe, status: (x) => fs.writeFileSync(path.join(dir, 'status.json'), JSON.stringify(x)), runs: () => (fs.existsSync(path.join(dir, 'runs.log')) ? fs.readFileSync(path.join(dir, 'runs.log'), 'utf8') : '').split('\n').filter(Boolean).map((l) => JSON.parse(l)) };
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
  const old = fs.existsSync(settingsPath) ? JSON.parse(fs.readFileSync(settingsPath, 'utf8')) : {};
  fs.writeFileSync(settingsPath, JSON.stringify({ ...old, callsign: 'N3LO-4', varaCmdPort: MODEM_PORTS[0], varaDataPort: MODEM_PORTS[1], kissPort: MODEM_PORTS[2],
    saveLog: false, checkUpdates: false, downloadDir: path.join(workdir, 'Received') }, null, 2));
  const o = fs.openSync(path.join(workdir, 'server.out'), 'a');
  ortoo = spawn(process.execPath, [path.join(REPO, 'server.js')], {
    env: { ...process.env, ORTOO_SETTINGS: settingsPath, PORT: String(HTTP), ORTOO_DOCUMENTS: path.join(workdir, 'Documents'),
      NODE_OPTIONS: `--require "${FAKE_PAT.replace(/\\/g, '/')}"`, HTTP_PROXY: 'http://127.0.0.1:9', HTTPS_PROXY: 'http://127.0.0.1:9',
      ORTOO_TEST_PAT_PICK: PICK, ORTOO_PAT_START_WAIT_MS: '3000', ORTOO_PAT_DISCONNECT_WAIT_MS: '2000',
      ORTOO_STOP_CMD: STUB, ORTOO_STOP_PS1: STOP_PS1, ORTOO_SETUP_CMD: SETUP_STUB, ORTOO_SETUP_PS1: SETUP_PS1,
      ORTOO_TEST_PAT_ZIP_SHA256: crypto.createHash('sha256').update(PAT_ZIP).digest('hex'),
      ORTOO_UPDATE_API: API, ORTOO_UPDATE_AS: '0.1.1', ORTOO_UPDATE_TIMEOUT_MS: '1500', ORTOO_UPDATE_CMD: path.join(__dirname, 'update', 'fake-launcher.js') },
    stdio: ['ignore', o, o], windowsHide: true,
  });
  // run.json as Start writes it: Stop Ortoo runs only for an Ortoo Start started.
  fs.writeFileSync(path.join(dir, 'run.json'), JSON.stringify({ ortoo: { pid: ortoo.pid, started: new Date().toISOString(), exe: process.execPath } }));
}
// A fresh Ortoo and page (after Stop, the page stays "stopping").
async function restart() {
  await stopOrtoo();
  startOrtoo();
  await waitFor(async () => (await fetch(`http://127.0.0.1:${HTTP}/api/state`)).ok, 20000, 'Ortoo');
  await send('Page.navigate', { url: `http://127.0.0.1:${HTTP}/` });
  await waitFor(() => evalIn("typeof renderState === 'function' && serverUp === true"), 20000, 'page');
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
let gh;
const held = [];
(async () => {
  out(`workdir ${workdir}`);
  try {
    for (const p of MODEM_PORTS) held.push(await holdPort(p));
    const good = fakePat('good');
    const crash = fakePat('crash', { http: 'crash' });
    const other = fakePat('other');
    fs.writeFileSync(STUB, `require('fs').appendFileSync(${JSON.stringify(STUB_LOG)}, JSON.stringify(process.argv.slice(2)) + '\\n');\n`);
    fs.writeFileSync(STOP_PS1, '# never run: ORTOO_STOP_CMD stands in\r\n');
    fs.writeFileSync(SETUP_STUB, `require('fs').appendFileSync(${JSON.stringify(SETUP_LOG)}, JSON.stringify(process.argv.slice(2)) + '\\n');\n`);
    fs.writeFileSync(SETUP_PS1, '# never run: ORTOO_SETUP_CMD stands in\r\n');
    gh = await fakeGitHub(GH);
    const bytes = crypto.randomBytes(200000);
    gh.reply = { status: 200, json: release('0.1.2', { base: API, asset: { size: bytes.length, digest: `sha256:${crypto.createHash('sha256').update(bytes).digest('hex')}` } }) };
    gh.download = { bytes, mode: 'ok', chunkMs: 100 };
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

    await scenario('button', '"Winlink" in the toolbar (p018 step 2), enabled, no modem online', async () => {
      check(await shown('.toolbar #m-pat'), 'shown in the toolbar');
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
      check(await shown('#pat-get') && (await text('#pat-get')).trim() === 'Get Pat for me' && await evalIn("document.getElementById('pat-get').classList.contains('primary')"), `"Get Pat for me", the main button (${(await text('#pat-get')).trim()})`);
      check(await shown('#pat-browse') && (await text('#pat-browse')).trim() === 'I already have it: Browse...', `then "I already have it: Browse..." (${(await text('#pat-browse')).trim()})`);
      check(await evalIn("(() => { const b = [...document.querySelectorAll('#dlg-pat .buttons button')].filter((x) => !x.hidden); return b[0] && b[0].id === 'pat-get' && b[1] && b[1].id === 'pat-browse'; })()"), 'Get first, Browse next');
      check(!(await shown('#pat-open')), 'no Open button yet');
      check(await shown('#pat-about') && /^Get Pat for me downloads /.test((await text('#pat-about')).trim()), `"Get Pat for me downloads ..." shown (${(await text('#pat-about')).trim().slice(0, 60)})`);
      check(!(await shown('#pat-ready')), 'not "ready"');
      await fits('01-first');
      check(!(await shown('#pat-msg')), `no error line, Ortoo not asked (${await text('#pat-msg')})`);
      check(/internet/i.test(await text('#dlg-pat')), 'says internet only');
      await sleep(500);
      check((await pages()).length === n, 'no tab opened');
    });

    await scenario('get', 'Get Pat for me: offline: the line; slow: progress and Cancel; then done: pat.exe set', async () => {
      const keep = gh.download;
      try {
        gh.download = { bytes: PAT_ZIP, mode: 'refuse' };
        await click('#pat-get');
        check(await becomes(async () => /could not reach GitHub/.test(await text('#pat-msg')) && await shown('#pat-msg'), 8000), `offline: the line (${await text('#pat-msg')})`);
        check(await shown('#pat-get') && !(await shown('#pat-progress')), 'Get offered again, no progress');
        check(!(await shown('#pat-ready')), 'failed: not "ready"');
        await fits('02-get-failed');
        gh.download = { bytes: PAT_ZIP, mode: 'ok', chunk: 2 << 20, chunkMs: 250 };
        await click('#pat-get');
        check(await becomes(async () => await shown('#pat-progress') && /Downloading Pat: [\d.]+ of [\d.]+ MB/.test(await text('#pat-progress')), 6000), `the progress (${await text('#pat-progress')})`);
        check(!(await shown('#pat-get')) && !(await shown('#pat-browse')) && !(await shown('#pat-msg')), 'Get and Browse hidden meanwhile, the old line gone');
        await fits('03-downloading');
        await click('#pat-cancel');
        check(await becomes(async () => !(await shown('#pat-progress')) && await shown('#pat-get'), 5000), 'Cancel: back as before');
        check(!(await shown('#pat-path')) && !(await evalIn('settings.patPath')), 'no pat.exe');
        check(!(await shown('#pat-ready')), 'Cancel: not "ready"');
        gh.download = { bytes: PAT_ZIP, mode: 'ok' };
        await click('#pat-get');
        check(await becomes(async () => /pat-1\.1\.0\\pat_1\.1\.0_windows_i386\\pat\.exe/.test(await text('#pat-path')), 30000), `done: the unpacked pat.exe shown (${await text('#pat-path')})`);
        check(await shown('#pat-open') && !(await shown('#pat-get')) && !(await shown('#pat-progress')), 'Open offered, Get hidden');
        check((await text('#pat-browse')).trim() === 'Browse for pat.exe...', `Browse for pat.exe... now (${(await text('#pat-browse')).trim()})`);
        check(await shown('#pat-first') && (await text('#pat-first')).trim() === FIRST, `before the first open: "${FIRST}" (${(await text('#pat-first')).trim()})`);
        check(await shown('#pat-ready') && (await text('#pat-ready')).trim() === READY, `"${READY}" (${(await text('#pat-ready')).trim()})`);
        check(!(await shown('#pat-msg')), 'no error line');
        check(!(await shown('#pat-about')), '"Get Pat for me downloads ..." hidden now, pat.exe set');
        await fits('04-ready');
        check(await shown('#pat-path') && await evalIn("!document.querySelector('#dlg-pat > form > p:first-of-type').hidden && /^Pat is a free Winlink email program/.test(document.querySelector('#dlg-pat > form > p:first-of-type').textContent)"), 'the first paragraph and the pat.exe path kept');
        await click('#pat-close');
        await click('#m-settings');
        await click('#mi-pat');
        check(await becomes(dlgOpen, 3000) && await becomes(() => shown('#pat-path'), 3000), 'closed and opened again (Settings > Winlink (Pat)...)');
        check(!(await shown('#pat-ready')), 'then no "ready" any more');
      } finally { gh.download = keep; }
    });

    await scenario('browse', 'Browse: pat.exe shown, Open offered', async () => {
      // A pat.exe Windows does not start (as when Windows security blocks it): the box says so.
      const blocked = path.join(workdir, 'blocked', 'pat.exe');
      fs.mkdirSync(path.dirname(blocked), { recursive: true });
      fs.writeFileSync(blocked, 'not an exe (as a blocked pat.exe)');
      fs.writeFileSync(PICK, blocked);
      await click('#pat-browse');
      check(await becomes(async () => await shown('#pat-msg') && (await text('#pat-msg')).trim() === PATH_START, 5000), `blocked pat.exe: "${PATH_START}" (${await text('#pat-msg')})`);
      check(!(await text('#pat-msg')).includes(blocked), 'no path in it');
      check(await oneMessage(), 'only that message ("ready" and the first-open text hidden)');
      await fits('05-browse-blocked');
      // "ready" as right after Get Pat for me (the dialog was opened again since): Browse puts it away.
      await evalIn(`patReadyText = ${JSON.stringify(READY)}, renderPatDialog(''), true`);
      check(await shown('#pat-ready'), '"ready" shown before Browse');
      fs.writeFileSync(PICK, good.exe);
      await click('#pat-browse');
      check(await becomes(async () => (await text('#pat-path')).includes(good.exe), 5000), `the dialog shows ${good.exe}`);
      check(await shown('#pat-open'), 'Open Winlink (Pat) shown');
      check(await evalIn('settings.patPath') === good.exe, 'settings.patPath');
      check(!(await shown('#pat-ready')), 'Browse: not "ready" any more');
      check(!(await shown('#pat-about')), '"Get Pat for me downloads ..." hidden');
    });

    let url = null;
    await scenario('open', "not saved once yet: the menu button asks first (no tab); Open: Pat's settings page in a new tab, the dialog closes, the chat line", async () => {
      await click('#pat-close');
      const n = (await pages()).length;
      await click('#m-pat');
      check(await becomes(dlgOpen, 3000), 'the menu button: the dialog, not a tab');
      check(await shown('#pat-first') && (await text('#pat-first')).trim() === FIRST, `the first-open text (${(await text('#pat-first')).trim()})`);
      check(await shown('#pat-open'), 'Open offered');
      await fits('06-first-open');
      await sleep(300);
      check((await pages()).length === n, 'no tab yet');
      await click('#pat-open');
      const tab = await waitFor(async () => (await pages()).find((t) => /^http:\/\/127\.0\.0\.1:\d+\/ui\/config$/.test(t.url)), 10000, "Pat's tab").catch(() => null);
      url = tab && tab.url.replace(/\/config$/, '');
      check(!!tab, `a tab on Pat's settings page, .../ui/config (${tab && tab.url})`);
      check((await pages()).length === n + 1, 'one new tab');
      check(!(await dlgOpen()), 'the dialog closed');
      check(await becomes(async () => /Winlink \(Pat\) opened on 127\.0\.0\.1:\d+, internet only\./.test(await text('#screen')), 3000), 'the chat line');
    });

    await scenario('again', 'saved once, the menu button: a new tab on the same Pat (.../ui), no dialog', async () => {
      // Save Changes in Pat's page: Pat writes config.json again. Back in Ortoo's tab (focus).
      await sleep(50);
      fs.writeFileSync(PAT_CFG, JSON.stringify({ mycall: 'N3LO', locator: 'FN20' }));
      await send('Page.bringToFront');
      await evalIn("window.dispatchEvent(new Event('focus')), true");
      await sleep(500);
      const n = (await pages()).filter((t) => t.url === url).length;
      await click('#m-pat');
      check(await becomes(async () => (await pages()).filter((t) => t.url === url).length === n + 1, 10000), `another tab on ${url}`);
      check(!(await dlgOpen()), 'no dialog');
      check(good.runs().filter((r) => r.args && r.args[0] === 'http').length === 1, 'still one Pat');
      await click('#m-settings');
      await click('#mi-pat');
      check(await becomes(dlgOpen, 3000) && !(await shown('#pat-first')), 'saved: Settings > Winlink (Pat)... without the first-open text');
      check(await shown('#pat-config') && (await text('#pat-config')).trim() === "Pat's settings", `"Pat's settings" (${(await text('#pat-config')).trim()})`);
      const cfgUrl = `${url}/config`;
      const m = (await pages()).filter((t) => t.url === cfgUrl).length;
      await click('#pat-config');
      check(await becomes(async () => (await pages()).filter((t) => t.url === cfgUrl).length === m + 1, 10000), `Pat's settings: a new tab on ${cfgUrl}`);
      check(!(await dlgOpen()), 'the dialog closed');
      await send('Page.bringToFront');
    });

    await scenario('settings', 'Settings > Winlink (Pat)...: the dialog, current pat.exe; changed while Pat runs: the next-start note', async () => {
      await send('Page.bringToFront');
      const item = await evalIn("(() => { const b = document.getElementById('mi-pat'); return b ? { text: b.textContent.trim(), inSettings: !!b.closest('#settings-menu'), afterStop: !!b.previousElementSibling && b.previousElementSibling.id === 'mi-stop' } : null; })()");
      check(item && item.text === 'Winlink (Pat)...' && item.inSettings && item.afterStop, `in Settings after Stop Ortoo... (${JSON.stringify(item)})`);
      const n = (await pages()).length;
      await click('#m-settings');
      await click('#mi-pat');
      check(await becomes(dlgOpen, 3000), 'the dialog opens');
      check((await text('#pat-path')).includes(good.exe), `the current pat.exe (${await text('#pat-path')})`);
      check(await shown('#pat-browse') && await shown('#pat-open'), 'Browse and Open');
      check(/^Open/.test((await text('#pat-open')).trim()), `Open (${(await text('#pat-open')).trim()})`);
      check(!(await shown('#pat-note')), 'no note');
      check(!(await shown('#pat-about')) && !(await shown('#pat-ready')), 'pat.exe set: no "Get Pat for me downloads ...", no "ready"');
      await sleep(300);
      check((await pages()).length === n, 'no tab');
      fs.writeFileSync(PICK, other.exe);
      await click('#pat-browse');
      check(await becomes(async () => (await text('#pat-path')).includes(other.exe), 5000), `the new pat.exe shown (${await text('#pat-path')})`);
      check(await becomes(() => shown('#pat-note'), 3000) && /next start/i.test(await text('#pat-note')), `the note (${await text('#pat-note')})`);
      await fits('07-settings-note');
      // A message beside the note and "ready" (as a failed action would bring): the message alone.
      await evalIn(`patReadyText = ${JSON.stringify(READY)}, renderPatDialog('A message.'), true`);
      check(await oneMessage(), 'with a message: no note, no "ready"');
      await evalIn("patReadyText = '', renderPatDialog(''), true");
      check(await shown('#pat-note'), 'the note again without it');
      await click('#pat-close');
      // The page reloaded (it remembers nothing): the note comes from Ortoo (GET /api/pat).
      await send('Page.reload');
      await sleep(500);
      await waitFor(() => evalIn("typeof renderState === 'function' && serverUp === true"), 20000, 'page again');
      await click('#m-settings');
      await click('#mi-pat');
      check(await becomes(dlgOpen, 3000) && await becomes(() => shown('#pat-note'), 3000), 'opened again after a reload: the note still');
      fs.writeFileSync(PICK, good.exe);
      await click('#pat-browse');
      check(await becomes(async () => (await text('#pat-path')).includes(good.exe), 5000), 'back to the running pat.exe');
      check(await becomes(async () => !(await shown('#pat-note')), 3000), 'no note');
      await click('#pat-close');
      check(other.runs().filter((r) => r.args && r.args[0] === 'http').length === 0, 'the other pat.exe never started');
    });

    const patPid = () => { const r = good.runs().filter((x) => x.args && x.args[0] === 'http'); return r.length ? r[r.length - 1].pid : 0; };
    const boxText = () => text('#dlg-repeating');
    const boxOpen = () => evalIn("document.getElementById('dlg-repeating').open");

    // Pat's tabs opened in front: Ortoo's page back in front (in a background tab Edge holds back a
    // dialog's close event, and with it the answer of the box).
    await send('Page.bringToFront');
    await scenario('stop-ask', 'Pat connected: Stop Ortoo asks first; Wait sends nothing; Stop anyway ends Pat, Stop runs', async () => {
      const pid = patPid();
      good.status({ connected: true, dialing: false, remote_addr: 'W1AW-10' });
      await click('#m-stop-ortoo');
      await click('#stop-yes');
      check(await becomes(boxOpen, 4000), 'a box opens');
      const t = await boxText();
      check(/Winlink \(Pat\) is connected to W1AW-10\./.test(t), `it says "Winlink (Pat) is connected to W1AW-10." (${t.replace(/\s+/g, ' ').trim()})`);
      check(!/Repeating for other stations/.test(t), 'not the repeating title');
      check((await text('#rp-send')).trim() === 'Stop anyway', `buttons Stop anyway / Wait (${(await text('#rp-send')).trim()})`);
      await click('#rp-wait');
      await sleep(500);
      check(stubRuns().length === 0 && pidAlive(pid), 'Wait: nothing run, Pat untouched');
      await click('#stop-yes');
      check(await becomes(boxOpen, 4000), 'asked again');
      await click('#rp-send');
      check(await becomes(() => stubRuns().length === 1, 8000), 'Stop anyway: Stop ran');
      check(await becomes(() => !pidAlive(pid), 4000), 'Pat ended');
      good.status({ connected: false, dialing: false });
    });

    await scenario('update-ask', 'Pat connected: Install now asks first; Install anyway ends Pat, the download starts', async () => {
      await restart();
      let r = await post('/api/pat/open', {});
      check(r.status === 200, `Pat opened (${r.status})`);
      const pid = patPid();
      good.status({ connected: true, dialing: false, remote_addr: 'W1AW-10' });
      await click('#m-help');
      await click('#mi-update');
      check(await becomes(async () => shown('#upd-install'), 6000), 'the update dialog offers Install');
      await click('#upd-install');
      await click('#upd-yes');
      check(await becomes(boxOpen, 4000), 'a box opens');
      const t = await boxText();
      check(/Winlink \(Pat\) is connected to W1AW-10\./.test(t), `it says so (${t.replace(/\s+/g, ' ').trim()})`);
      check((await text('#rp-send')).trim() === 'Install anyway', `Install anyway (${(await text('#rp-send')).trim()})`);
      await click('#rp-wait');
      await sleep(500);
      check(pidAlive(pid) && !(await evalIn("!!(state.update && ['downloading','starting'].includes(state.update.phase))")), 'Wait: Pat untouched, no download');
      await click('#upd-install');
      await click('#upd-yes');
      check(await becomes(boxOpen, 4000), 'asked again');
      await click('#rp-send');
      check(await becomes(() => !pidAlive(pid), 6000), 'Install anyway: Pat ended');
      check(await becomes(() => evalIn("!!(state.update && ['downloading','starting','failed'].includes(state.update.phase) || readUpdating())"), 6000), 'the install went on');
      good.status({ connected: false, dialing: false });
      await restart();
      r = await post('/api/pat/open', {});
      check(r.status === 200, `Pat again for the next scenario (${r.status})`);
    });

    await scenario('setup-ask', "Pat connected: Station Setup's Change... asks first; Wait starts nothing; Change anyway ends Pat, Setup starts", async () => {
      await send('Page.bringToFront');
      const pid = patPid();
      good.status({ connected: true, dialing: false, remote_addr: 'W1AW-10' });
      await click('#m-settings');
      await click('#mi-station-setup');
      check(await becomes(async () => evalIn("document.getElementById('dlg-station').open && !document.getElementById('st-change').disabled"), 6000), 'Station Setup dialog, Change... enabled');
      await click('#st-change');
      await click('#st-yes');
      check(await becomes(boxOpen, 4000), 'a box opens');
      const t = await boxText();
      check(/Winlink \(Pat\) is connected to W1AW-10\. Opening Station Setup ends that connection\./.test(t), `the text (${t.replace(/\s+/g, ' ').trim()})`);
      check((await text('#rp-send')).trim() === 'Change anyway', `Change anyway / Wait (${(await text('#rp-send')).trim()})`);
      await click('#rp-wait');
      await sleep(500);
      check(setupRuns().length === 0 && pidAlive(pid), 'Wait: nothing started, Pat untouched');
      check(await becomes(async () => evalIn("!document.getElementById('st-change').disabled"), 4000), 'Change... enabled again');
      check(await becomes(async () => evalIn("document.activeElement && document.activeElement.id === 'st-change'"), 3000), `Wait: focus on Change... (${await evalIn("document.activeElement && document.activeElement.id")})`);
      await click('#st-change');
      await click('#st-yes');
      check(await becomes(boxOpen, 4000), 'asked again');
      await click('#rp-send');
      check(await becomes(() => setupRuns().length === 1, 8000), 'Change anyway: Setup started');
      check(await becomes(() => !pidAlive(pid), 4000), 'Pat ended');
      good.status({ connected: false, dialing: false });
      await restart();
      const r = await post('/api/pat/open', {});
      check(r.status === 200, `Pat again for the next scenario (${r.status})`);
    });

    await scenario('error', "Pat does not start: the dialog with Pat's last line, no tab left", async () => {
      const r = await post('/api/pat/path', { path: crash.exe });
      check(r.status === 200, `pat.exe set to one that crashes (${r.status})`);
      for (const x of good.runs()) if (x.args && x.args[0] === 'http') { try { process.kill(x.pid); } catch { /* gone */ } }
      await sleep(500);
      const n = (await pages()).length;
      await evalIn('patNextStart = true, true'); // as left by an earlier change while the old Pat ran (review 2)
      await click('#m-pat');
      check(await becomes(async () => (await dlgOpen()) && /panic: fake crash/.test(await text('#pat-msg')), 8000), `the dialog with Pat's line (${await text('#pat-msg')})`);
      check(!(await shown('#pat-note')), 'no "running now" note: no Pat runs');
      await fits('08-open-failed');
      await sleep(500);
      check((await pages()).length === n, `no tab left (${(await pages()).map((t) => t.url).join(', ')})`);
      // Open in the dialog while it says "ready" (as right after Get Pat for me): the reason alone.
      await evalIn(`patReadyText = ${JSON.stringify(READY)}, $('pat-msg').textContent = '', renderPatDialog(''), true`);
      check(await shown('#pat-ready'), '"ready" shown before Open');
      await click('#pat-open');
      check(await becomes(async () => /panic: fake crash/.test(await text('#pat-msg')) && await shown('#pat-msg'), 8000), `Open: Pat's line again (${await text('#pat-msg')})`);
      check(!(await shown('#pat-ready')), 'Open failed: no "ready" beside the reason');
    });

    await scenario('gone', "pat.exe set, then gone (as Windows security deletes it): the box says so, offers Get Pat for me and Browse; Get puts it back, nothing to enter again", async () => {
      await click('#pat-close');
      const g = fakePat('gonepat');
      const r = await post('/api/pat/path', { path: g.exe });
      check(r.status === 200, `pat.exe set (${r.status})`);
      fs.rmSync(g.exe);
      const cfg0 = fs.readFileSync(PAT_CFG);
      const asFirst = async (how) => {
        const t = (await text('#pat-gone')).trim();
        check(await shown('#pat-gone') && t === GONE_TEXT, `${how}: "${GONE_TEXT}" (${t})`);
        check(await shown('#pat-get') && await evalIn("document.getElementById('pat-get').classList.contains('primary')"), `${how}: "Get Pat for me" offered, the main button`);
        check(await shown('#pat-browse') && (await text('#pat-browse')).trim() === 'I already have it: Browse...', `${how}: "I already have it: Browse..." (${(await text('#pat-browse')).trim()})`);
        check(await shown('#pat-about'), `${how}: "Get Pat for me downloads ..." shown`);
        check(!(await shown('#pat-open')) && !(await shown('#pat-config')) && !(await shown('#pat-first')) && !(await shown('#pat-path')), `${how}: no Open, no Pat's settings, no first-open text, no path line`);
        check(!(await shown('#pat-msg')), `${how}: said once (no error line as well: ${await text('#pat-msg')})`);
      };
      const n = (await pages()).length;
      await click('#m-pat');
      check(await becomes(async () => (await dlgOpen()) && await shown('#pat-gone'), 8000), 'the menu button: the dialog');
      await asFirst('the menu button');
      await fits('09-gone');
      await sleep(500);
      check((await pages()).length === n, `no tab left (${(await pages()).map((t) => t.url).join(', ')})`);
      await click('#pat-close');
      await click('#m-settings');
      await click('#mi-pat');
      check(await becomes(async () => (await dlgOpen()) && await shown('#pat-gone'), 5000), 'Settings > Winlink (Pat)...: the dialog');
      await asFirst('Settings > Winlink (Pat)...');
      const keep = gh.download;
      try {
        // A failed Get, then a blocked Browse: only the new message, not the "gone" line too.
        gh.download = { bytes: PAT_ZIP, mode: 'refuse' };
        await click('#pat-get');
        check(await becomes(async () => /could not reach GitHub/.test(await text('#pat-msg')), 8000) && await oneMessage(), `gone, Get failed: only its message (${await text('#pat-msg')})`);
        check(await shown('#pat-get') && await shown('#pat-browse'), 'Get and Browse still offered');
        await fits('10-gone-get-failed');
        const blocked = path.join(workdir, 'blocked2', 'pat.exe');
        fs.mkdirSync(path.dirname(blocked), { recursive: true });
        fs.writeFileSync(blocked, 'not an exe (as a blocked pat.exe)');
        fs.writeFileSync(PICK, blocked);
        await click('#pat-browse');
        check(await becomes(async () => (await text('#pat-msg')).trim() === PATH_START, 5000) && await oneMessage(), `gone, Browse blocked: only "${PATH_START}" (${await text('#pat-msg')})`);
        await fits('11-gone-browse-blocked');
        // Browse again: the old message put away at once (a focus event meanwhile must not bring it back).
        const left = await evalIn("(document.getElementById('pat-browse').click(), document.getElementById('pat-msg').textContent)", true);
        check(left === '', `Browse: the old message's text cleared at the click (${left})`);
        await becomes(async () => (await text('#pat-msg')).trim() === PATH_START, 5000);
        // As after a Get whose pat.exe Windows did not start (its text: patget-test get-blocked).
        await evalIn(`renderPatDialog(${JSON.stringify(GOT_START)}), true`);
        check(await oneMessage(), 'Get blocked: only its message');
        await fits('12-get-blocked');
        // A smaller window: a new message is scrolled into view.
        await VIEW(900, 220);
        await sleep(200);
        await evalIn("document.getElementById('dlg-pat').scrollTop = 0, true");
        await click('#pat-browse');
        await sleep(800);
        const sm = await evalIn(MEASURE);
        check(sm && sm.over > 1 && sm.msgIn, `900x220: the box scrolls, the new message in view (${JSON.stringify(sm)})`);
        await VIEW(1200, 800);
        await sleep(100);
        gh.download = { bytes: PAT_ZIP, mode: 'ok', chunk: 2 << 20, chunkMs: 250 };
        await click('#pat-get');
        check(await becomes(async () => await shown('#pat-progress'), 6000) && !(await shown('#pat-gone')), 'while it downloads: the progress, not the "gone" line');
        check(await becomes(async () => /pat-1\.1\.0\\pat_1\.1\.0_windows_i386\\pat\.exe/.test(await text('#pat-path')), 30000), `Get: the unpacked pat.exe (${await text('#pat-path')})`);
      } finally { gh.download = keep; }
      check(!(await shown('#pat-gone')) && await shown('#pat-ready') && await shown('#pat-open'), 'not gone any more: "ready", Open offered');
      check(!(await shown('#pat-first')), "no first-open text: Pat's settings were saved before");
      await fits('13-gone-got-again');
      check(fs.readFileSync(PAT_CFG).equals(cfg0), "Pat's settings (config.json) as they were");
      await click('#pat-close');
      // Gone again; this time Browse for one that is there.
      const g2 = fakePat('gonepat2');
      check((await post('/api/pat/path', { path: g2.exe })).status === 200, 'another pat.exe set');
      fs.rmSync(g2.exe);
      await click('#m-settings');
      await click('#mi-pat');
      check(await becomes(async () => (await dlgOpen()) && await shown('#pat-gone'), 5000), 'gone again: the dialog says so');
      fs.writeFileSync(PICK, good.exe);
      await click('#pat-browse');
      check(await becomes(async () => (await text('#pat-path')).includes(good.exe), 5000), `Browse: ${good.exe} shown`);
      check(!(await shown('#pat-gone')) && await shown('#pat-open') && !(await shown('#pat-get')), 'not gone any more: Open offered, no Get');
      await click('#pat-close');
    });
  } catch (err) {
    out(`setup failed: ${err.stack || err.message}`);
    results.push({ name: 'setup', title: err.message, ok: false });
  } finally {
    try { ws && ws.close(); } catch { /* closed */ }
    if (gh) await gh.close().catch(() => {});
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
