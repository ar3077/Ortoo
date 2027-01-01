// forms-update-ui-test.js - the forms update on the page (0.1.10 B, C:\temp\forms-update-proposal.txt
// 4.1 and 4.5), in headless Edge: the dot on Forms, the line at the top of the Forms menu, greyed
// during a link, installing, failed, and after the install (the toast, the new menu, in two tabs
// without a reload; a form window open during the install still saves).
//
//   node tools/forms-update-ui-test.js [workdir] [--only name,name] [--shots <folder>]
//
// One Ortoo at a time on HTTP 3482 (CDP 9483); the fake GitHub (tools/update/fake-forms.js) on
// 7984 through ORTOO_FORMS_API (a checkout, or an installed test build in the workdir); a fake
// VardeFM on 7954-7956; 7983 a dead port. Documents is a folder in the workdir (ORTOO_DOCUMENTS).
// Scratch settings only; nothing goes to the real GitHub (the release build in "help-check" runs
// with tools/update/fetch-trap.js, which sends nothing but to 127.0.0.1).
// --shots: a PNG of each step in that folder (for a person to look at; checked by nothing).
//
//   none       nothing newer: no dot, no aria-label, no line in the menu
//   offered    the dot (also after the menu was opened and closed: it stays until installed);
//              aria-label "Forms (newer forms are available)"; first in the menu "Newer forms are
//              available (K6OLI, 2027-01-05). Install now" ("Install now" the link look), its
//              tooltip, "New: Ortoo Test Form" (and "No longer listed: SitRep" when SitRep is
//              dropped), then the forms; ArrowDown reaches it first; no line in the messages
//   greyed     linked: the line disabled, its tooltip "Ortoo is linked with K1ABC: Disconnect
//              first."; ArrowDown skips it; the link ended: enabled again
//   installing "Installing the newer forms..." (disabled) while the files come
//   failed     a file wrong: "The newer forms were not installed: <file> does not match Ortoo's
//              list. The forms you have are unchanged." under the line, which stays (enabled)
//   after      the toast "Forms installed (K6OLI, 2027-01-05). A form open now keeps its old
//              version until you open it again."; no dot, no aria-label, no line; Ortoo Test Form
//              in the menu (and SitRep gone), in this tab and in a second one, neither reloaded;
//              a blank ICS 213 opened before the install still saves to Filled forms
//   help-check (0.1.10) Help > Check for updates... looks for newer forms too. An installed test
//              build with the fake GitHub: the dialog says it is not offered releases, and the
//              click still asks the fake for the list: the dot. An installed release build
//              (ORTOO_FORMS_API unset, the update check on the dead port): nothing asked before
//              the click; the click asks GitHub for Ortoo's list (caught by fetch-trap.js, not
//              sent), nothing else leaves the computer

'use strict';

const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');
const { spawn } = require('child_process');
const { launchEdge } = require('./edge');
const { fakeForms, makeSet, LIST_PATH } = require('./update/fake-forms');
const { fakeVarde } = require('./fake-modems');

const REPO = path.join(__dirname, '..');
const CDP = 9483;
const HTTP = 3482;
const GH = 7984;
const DEAD = 7983;
const TRAP = path.join(__dirname, 'update', 'fetch-trap.js').replace(/\\/g, '/'); // NODE_OPTIONS: "\" escapes
const GITHUB_LIST = 'https://api.github.com/repos/ar3077/Ortoo/contents/forms/approved.json?ref=main';
const FXP = 7954;
const CALL = 'K9FRM';
const args = process.argv.slice(2);
const opt = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : null; };
const only = opt('--only') ? opt('--only').split(',').filter(Boolean) : null;
const shots = opt('--shots') ? path.resolve(opt('--shots')) : null;
const positional = args.filter((a, i) => !a.startsWith('--') && !(i > 0 && args[i - 1].startsWith('--')));
const workdir = path.resolve(positional[0] || fs.mkdtempSync(path.join(os.tmpdir(), 'ortoo-forms-update-ui-test-')));
fs.mkdirSync(workdir, { recursive: true });
if (shots) fs.mkdirSync(shots, { recursive: true });
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
const t0 = Date.now();
const out = (...p) => console.log(`[${String(((Date.now() - t0) / 1000).toFixed(1)).padStart(5)} s]`, ...p);
const J = (v) => JSON.stringify(v);

const T_LINE = 'Newer forms are available (K6OLI, 2027-01-05). Install now';
const T_TIP = "K6OLI's forms of 2027-01-05, checked against Ortoo's list. Nothing restarts.";
const T_ARIA = 'Forms (newer forms are available)';
const T_INSTALLING = 'Installing the newer forms...';
const T_DONE = 'Forms installed (K6OLI, 2027-01-05). A form open now keeps its old version until you open it again.';
const tFailed = (f) => `The newer forms were not installed: ${f} does not match Ortoo's list. The forms you have are unchanged.`;
const T_LINKED = 'Ortoo is linked with K1ABC: Disconnect first.';

const results = [];
let checks;
const check = (ok, what) => { checks.push({ ok: !!ok, what }); out(`   ${ok ? 'ok  ' : 'FAIL'} ${what}`); return !!ok; };
async function scenario(name, title, fn) {
  if (only && !only.includes(name)) return;
  out(`--- ${name}: ${title}`);
  checks = [];
  try { await fn(); } catch (err) { check(false, `error: ${err.stack || err.message}`); }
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

// ------------------------------------------------------------------- CDP --
let ws; let id = 0;
const pend = new Map();
function send(method, params = {}, sessionId) {
  return new Promise((res) => {
    const i = ++id;
    pend.set(i, res);
    ws.send(JSON.stringify({ id: i, method, params, ...(sessionId ? { sessionId } : {}) }));
  });
}
async function ev(sid, expr) {
  const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true, userGesture: true }, sid);
  if (r.error) throw new Error(`eval: ${r.error.message}`);
  if (r.result.exceptionDetails) throw new Error(`eval: ${JSON.stringify(r.result.exceptionDetails).slice(0, 300)}`);
  return r.result.result.value;
}
const pages = async () => (await send('Target.getTargets')).result.targetInfos.filter((t) => t.type === 'page');
async function attach(targetId) {
  const a = await send('Target.attachToTarget', { targetId, flatten: true });
  const sid = a.result.sessionId;
  for (const m of ['Runtime.enable', 'Page.enable']) await send(m, {}, sid);
  return sid;
}
async function openTab() {
  const t = await send('Target.createTarget', { url: `http://127.0.0.1:${HTTP}/` });
  const sid = await attach(t.result.targetId);
  await send('Emulation.setDeviceMetricsOverride', { width: 1100, height: 720, deviceScaleFactor: 1, mobile: false }, sid);
  await waitFor(() => ev(sid, "typeof renderState === 'function' && serverUp === true && !!settings.callsign"), 20000, "Ortoo's page");
  await waitFor(() => ev(sid, "document.querySelectorAll('#forms-menu .mi-form').length > 0"), 10000, 'the Forms menu filled in');
  await ev(sid, 'window.__notReloaded = true');
  return { sid, targetId: t.result.targetId };
}
async function closeTabs() {
  for (const t of await pages()) await send('Target.closeTarget', { targetId: t.targetId });
}
async function shot(sid, name, clip = null) {
  if (!shots) return;
  const r = await send('Page.captureScreenshot', { format: 'png', ...(clip ? { clip: { ...clip, scale: 1 } } : {}) }, sid);
  if (r.result && r.result.data) fs.writeFileSync(path.join(shots, `${name}.png`), Buffer.from(r.result.data, 'base64'));
}
// The toolbar and the open menu (for the shots).
const menuClip = (sid) => ev(sid, `(() => { const m = document.getElementById('forms-menu'); const b = document.getElementById('m-forms').getBoundingClientRect();
  const r = m.hidden ? b : m.getBoundingClientRect(); return { x: Math.max(0, b.left - 220), y: 0, width: 760, height: Math.min(innerHeight, r.bottom + 16) }; })()`);

// What the page shows: the Forms button and the menu.
const formsBtn = (sid) => ev(sid, `(() => { const b = document.getElementById('m-forms'); const a = getComputedStyle(b, '::after');
  return { news: b.classList.contains('has-news'), aria: b.getAttribute('aria-label'), dot: a.content !== 'none' && a.display !== 'none' && parseFloat(a.width) > 0 }; })()`);
const menu = (sid) => ev(sid, `(() => { const d = document.getElementById('forms-menu'); const u = d.querySelector('#mi-forms-update');
  return { first: d.firstElementChild && d.firstElementChild.id,
    line: u ? { text: u.textContent.replace(/\\s+/g, ' ').trim(), link: (u.querySelector('.link') || {}).textContent, disabled: u.disabled, title: u.title, role: u.getAttribute('role') } : null,
    more: [...d.querySelectorAll('.forms-update-more')].map((p) => p.textContent.trim()),
    error: (d.querySelector('.forms-update-error') || {}).textContent || null,
    forms: [...d.querySelectorAll('.mi-form')].map((b) => b.textContent.trim()) }; })()`);
const openMenu = (sid) => ev(sid, "(() => { const m = document.getElementById('forms-menu'); if (m.hidden) document.getElementById('m-forms').click(); return !m.hidden; })()");
const closeMenu = (sid) => ev(sid, "(() => { const m = document.getElementById('forms-menu'); if (!m.hidden) document.getElementById('m-forms').click(); return m.hidden; })()");
const toastText = (sid) => ev(sid, "(() => { const t = document.getElementById('toast'); return t && !t.hidden ? t.textContent : null; })()");
const toastOk = (sid) => ev(sid, "document.getElementById('toast').classList.contains('ok')");

// --------------------------------------------------------------- servers --
let ortoo = null;
let runN = 0;
let dataDir = null;
const docs = path.join(workdir, 'Documents');
const FILLED = path.join(docs, 'Ortoo', 'Filled forms');
// An installed copy (0.1.10 help-check): app\ and version.txt in the workdir; its server.js.
const APP_FILES = ['server.js', 'console-writer.js', 'deliveries.js', 'form-loader.js', 'relay-store.js',
  'package.json', 'settings.default.json', 'LICENSE', 'public', 'forms'];
let instN = 0;
function installed(version) {
  const inst = path.join(workdir, `inst-${++instN}`);
  for (const f of APP_FILES) fs.cpSync(path.join(REPO, f), path.join(inst, 'app', f), { recursive: true });
  fs.writeFileSync(path.join(inst, 'version.txt'), `Ortoo ${version} (abcdef1234567890abcdef1234567890abcdef12), VardeFM 0.3.2-ortoo.7, Node 24.23.0, built 2026-12-31T00:00:00Z\r\n`);
  return path.join(inst, 'app');
}
async function startOrtoo({ env = {}, settings = {}, serverDir = REPO } = {}) {
  await stopOrtoo();
  dataDir = path.join(workdir, `data-${++runN}`);
  fs.mkdirSync(path.join(dataDir, 'files'), { recursive: true });
  const settingsPath = path.join(dataDir, 'settings.json');
  fs.writeFileSync(settingsPath, JSON.stringify({
    callsign: CALL, varaHost: '127.0.0.1', varaCmdPort: FXP, varaDataPort: FXP + 1, kissHost: '127.0.0.1', kissPort: FXP + 2,
    httpPort: HTTP, listen: true, modem: 'auto', saveLog: false, downloadDir: path.join(dataDir, 'files'), checkUpdates: false, ...settings,
  }, null, 2));
  const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^ORTOO_(UPDATE_|FORMS_|FAKE_SETUP_|SETUP_)/.test(k)));
  const o = fs.openSync(path.join(dataDir, 'server.out'), 'a');
  ortoo = spawn(process.execPath, [path.join(serverDir, 'server.js')], {
    env: { ...clean, ORTOO_SETTINGS: settingsPath, ORTOO_DOCUMENTS: docs, PORT: String(HTTP), ORTOO_FORMS_API: `http://127.0.0.1:${GH}`, ...env },
    stdio: ['ignore', o, o], windowsHide: true,
  });
  fs.closeSync(o);
  await waitFor(async () => (await fetch(`http://127.0.0.1:${HTTP}/api/state`)).ok, 20000, 'Ortoo');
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
const byHand = () => fetch(`http://127.0.0.1:${HTTP}/api/update/check`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
const fu = async () => (await (await fetch(`http://127.0.0.1:${HTTP}/api/state`)).json()).state.formsUpdate;

// The made-up newer set: the eight built-in forms, plus Ortoo Test Form.
const BUILTIN = JSON.parse(fs.readFileSync(path.join(REPO, 'forms', 'approved.json'), 'utf8'));
const NEW_ENTRY = { form: 'Ortoo Test Form', name: 'Ortoo Test Form', file: 'OrtooTestForm.html', version: 'T1', token: 'OrtooTestForm', updated: '2027-01-05' };
function newerSet({ drop = [] } = {}) {
  const files = {};
  for (const f of BUILTIN.files) {
    const e = BUILTIN.forms.find((x) => x.file === f.file);
    if (!(e && drop.includes(e.name))) files[f.file] = fs.readFileSync(path.join(REPO, 'forms', f.file));
  }
  files['OrtooTestForm.html'] = fs.readFileSync(path.join(__dirname, 'update', 'test-form.html'));
  return makeSet({ set: 3, date: '2027-01-05', files, from: { 'LICENSE-LAXNORTHEAST.txt': 'LICENSE' }, forms: [...BUILTIN.forms.filter((x) => !drop.includes(x.name)), NEW_ENTRY].map((x) => ({ ...x })) });
}
const offered = async (sid) => {
  await byHand();
  await waitFor(fu, 4000, 'state.formsUpdate');
  await waitFor(async () => (await formsBtn(sid)).news, 4000, 'the dot');
};

let edge; let gh; let f;
(async () => {
  out(`workdir ${workdir}${shots ? `, shots in ${shots}` : ''}`);
  const kissSocks = new Set();
  let kiss = null;
  try {
    gh = await fakeForms(GH);
    f = fakeVarde(FXP, { goBox: false });
    kiss = net.createServer((sock) => { kissSocks.add(sock); sock.on('error', () => {}); sock.on('close', () => kissSocks.delete(sock)); }).listen(FXP + 2, '127.0.0.1');
    edge = launchEdge({ cdp: CDP, profile: path.join(workdir, 'edge') });
    const ver = await waitFor(async () => (await fetch(`http://127.0.0.1:${CDP}/json/version`)).json(), 20000, 'Edge');
    ws = new WebSocket(ver.webSocketDebuggerUrl);
    await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
    ws.onmessage = (e) => {
      const m = JSON.parse(e.data);
      if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); return; }
      if (m.method === 'Page.javascriptDialogOpening') send('Page.handleJavaScriptDialog', { accept: true }, m.sessionId);
    };

    await scenario('none', 'nothing newer: no dot, no line', async () => {
      // the built-in list (its minOrtoo this checkout's version: before the bump it is older)
      gh.list = { status: 200, text: JSON.stringify({ ...BUILTIN, minOrtoo: JSON.parse(fs.readFileSync(path.join(REPO, 'package.json'), 'utf8')).version }) };
      await startOrtoo();
      const { sid } = await openTab();
      await byHand();
      await sleep(1000);
      const b = await formsBtn(sid);
      check(!b.news && !b.dot && b.aria === null, `no dot, no aria-label (${J(b)})`);
      await openMenu(sid);
      const m = await menu(sid);
      check(!m.line && !m.more.length && m.forms.length === 8, `no line; the eight forms (${J(m)})`);
      await shot(sid, '0-none', await menuClip(sid));
      await closeTabs();
    });

    await scenario('offered', 'the dot, the line, its tooltip, New:, ArrowDown first; no message line', async () => {
      gh.serve(newerSet());
      await startOrtoo();
      const { sid } = await openTab();
      const logLen = async () => (await (await fetch(`http://127.0.0.1:${HTTP}/api/state`)).json()).log.length;
      const n0 = await logLen();
      await offered(sid);
      const b = await formsBtn(sid);
      check(b.news && b.dot && b.aria === T_ARIA, `the dot, aria-label "${T_ARIA}" (${J(b)})`);
      await shot(sid, '1-dot', { x: 0, y: 0, width: 760, height: 120 });
      await openMenu(sid);
      const m = await menu(sid);
      check(m.first === 'mi-forms-update' && m.line && m.line.text === T_LINE && m.line.link === 'Install now' && !m.line.disabled && m.line.role === 'menuitem',
        `first: "${T_LINE}", "Install now" the link look (${J(m.line)})`);
      check(m.line.title === T_TIP, `its tooltip "${T_TIP}" (${J(m.line.title)})`);
      check(J(m.more) === J(['New: Ortoo Test Form']), `"New: Ortoo Test Form" (${J(m.more)})`);
      check(m.forms.length === 8 && !m.forms.includes('Ortoo Test Form'), `the forms as they are until installed (${m.forms.join(', ')})`);
      await shot(sid, '2-line', await menuClip(sid));
      await closeMenu(sid);
      await ev(sid, "(() => { const b = document.getElementById('m-forms'); b.focus(); b.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })); return true; })()");
      check(await ev(sid, "document.activeElement && document.activeElement.id") === 'mi-forms-update', 'ArrowDown: the line first');
      await closeMenu(sid);
      check((await formsBtn(sid)).dot, 'the menu opened and closed: the dot stays (until installed)');
      const n1 = await logLen();
      check(n1 === n0, `no line in the messages (${n0} -> ${n1})`);
      gh.serve(newerSet({ drop: ['SitRep'] }));
      await byHand();
      await openMenu(sid);
      check(await becomes(async () => J((await menu(sid)).more) === J(['New: Ortoo Test Form', 'No longer listed: SitRep']), 3000),
        `SitRep dropped: "No longer listed: SitRep" (${J((await menu(sid)).more)})`);
      await closeTabs();
    });

    await scenario('greyed', 'during a link: disabled, the reason as its tooltip; enabled again after', async () => {
      gh.serve(newerSet());
      f.reset(); f.calling = false; f.linked = false;
      await startOrtoo();
      const { sid } = await openTab();
      await waitFor(() => ev(sid, "state.vara === 'online'"), 15000, 'the modem online');
      await offered(sid);
      // The keyboard on the line (ArrowDown) when the call starts: focus stays in the menu.
      await ev(sid, "(() => { const b = document.getElementById('m-forms'); b.focus(); b.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })); return true; })()");
      check(await ev(sid, "document.activeElement && document.activeElement.id === 'mi-forms-update'"), 'ArrowDown: on the line');
      await fetch(`http://127.0.0.1:${HTTP}/api/connect`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: J({ callsign: 'K1ABC' }) });
      await waitFor(() => f.calling, 3000, 'CONNECT');
      // Calling greys the line (a new link then puts the cursor in the message box, by design).
      await waitFor(() => ev(sid, "!!document.getElementById('mi-forms-update') && document.getElementById('mi-forms-update').disabled"), 3000, 'greyed while calling');
      const FOCUS_IN_MENU = "(() => { const a = document.activeElement; return !!a && document.getElementById('forms-menu').contains(a) && !a.disabled && a.classList.contains('mi-form'); })()";
      check(await ev(sid, FOCUS_IN_MENU), `greyed under the keyboard: focus on the first form, not lost (${J(await ev(sid, "document.activeElement ? (document.activeElement.id || document.activeElement.className || document.activeElement.tagName) : null"))})`);
      f.connected(CALL, 'K1ABC');
      await waitFor(() => ev(sid, "state.session === 'connected'"), 4000, 'linked');
      await closeMenu(sid);
      await openMenu(sid);
      check(await becomes(async () => { const m = await menu(sid); return m.line && m.line.disabled && m.line.title === T_LINKED && m.line.text === T_LINE; }, 3000),
        `linked: the same line, disabled, tooltip "${T_LINKED}" (${J((await menu(sid)).line)})`);
      await shot(sid, '3-greyed', await menuClip(sid));
      await closeMenu(sid);
      await ev(sid, "(() => { const b = document.getElementById('m-forms'); b.focus(); b.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })); return true; })()");
      check(await ev(sid, "document.activeElement && document.activeElement.classList.contains('mi-form')"), 'ArrowDown: skips it (the first form)');
      await closeMenu(sid);
      f.down();
      await waitFor(() => ev(sid, "state.session === 'idle'"), 6000, 'the link ended');
      await openMenu(sid);
      check(await becomes(async () => { const m = await menu(sid); return m.line && !m.line.disabled; }, 3000), 'the link ended: enabled again');
      await closeTabs();
    });

    await scenario('installing-failed', 'installing (disabled), then failed: the text under the line, which stays', async () => {
      const s = newerSet();
      gh.serve(s);
      const fifth = s.list.files[4].file;
      gh.fileMode[s.list.files[1].file] = 'delay:1500';
      gh.fileMode[fifth] = 'wrong';
      await startOrtoo();
      const { sid } = await openTab();
      await offered(sid);
      await openMenu(sid);
      await ev(sid, "document.getElementById('mi-forms-update').click(), true");
      check(await becomes(async () => { const m = await menu(sid); return m.line && m.line.text === T_INSTALLING && m.line.disabled; }, 1500),
        `"${T_INSTALLING}", disabled (${J((await menu(sid)).line)})`);
      await shot(sid, '4-installing', await menuClip(sid));
      check(await becomes(async () => (await menu(sid)).error === tFailed(fifth), 6000), `failed: "${tFailed(fifth)}" (${J((await menu(sid)).error)})`);
      const m = await menu(sid);
      check(m.line && m.line.text === T_LINE && !m.line.disabled, `the line stays, enabled (${J(m.line)})`);
      check((await formsBtn(sid)).dot, 'the dot stays');
      await shot(sid, '5-failed', await menuClip(sid));
      await closeTabs();
    });

    await scenario('after', 'installed: the toast, no dot, no line, the new menu in two tabs without a reload; an open form still saves', async () => {
      gh.serve(newerSet({ drop: ['SitRep'] }));
      gh.fileMode[newerSet().list.files[1].file] = 'delay:800';
      await startOrtoo();
      const tab1 = await openTab();
      const tab2 = await openTab();
      await offered(tab1.sid);
      await waitFor(async () => (await formsBtn(tab2.sid)).news, 3000, 'the dot in tab 2');
      // A blank ICS 213 opened from tab 1 before the install.
      const before = new Set((await pages()).map((t) => t.targetId));
      await ev(tab1.sid, "(() => { document.getElementById('m-forms').click(); [...document.querySelectorAll('#forms-menu .mi-form')].find((x) => x.dataset.file === 'LAXNORTHEAST_ICS213.html').click(); return true; })()");
      const ft = await waitFor(async () => (await pages()).find((x) => !before.has(x.targetId) && x.url.includes('/forms/new/')), 10000, 'the ICS 213 window');
      const fs1 = await attach(ft.targetId);
      await waitFor(() => ev(fs1, "document.readyState === 'complete' && !!window.__ortooFill"), 15000, 'ICS 213 loaded');
      await openMenu(tab1.sid);
      await ev(tab1.sid, "(() => { const b = document.getElementById('mi-forms-update'); b.focus(); b.click(); return true; })()");
      check(await becomes(async () => await toastText(tab1.sid) === T_DONE, 8000), `the toast "${T_DONE}" (${J(await toastText(tab1.sid))})`);
      check(await becomes(() => ev(tab1.sid, "(() => { const a = document.activeElement; return !!a && document.getElementById('forms-menu').contains(a) && !a.disabled && !document.getElementById('mi-forms-update'); })()"), 3000),
        `installed under the keyboard: focus on a menu item, not lost (${J(await ev(tab1.sid, "document.activeElement ? (document.activeElement.id || document.activeElement.textContent) : null"))})`);
      check(await toastOk(tab1.sid), 'the toast is a success (class ok), not the red of a refusal');
      await shot(tab1.sid, '6-after-toast', { x: 0, y: 0, width: 1100, height: 720 });
      for (const [what, sid] of [['tab 1', tab1.sid], ['tab 2', tab2.sid]]) {
        const b = await formsBtn(sid);
        check(!b.news && !b.dot && b.aria === null, `${what}: no dot, no aria-label (${J(b)})`);
        await openMenu(sid);
        const m = await menu(sid);
        check(!m.line && !m.more.length && !m.error, `${what}: no line (${J(m.line)})`);
        check(m.forms.includes('Ortoo Test Form') && !m.forms.includes('SitRep') && m.forms.length === 8, `${what}: the new menu (${m.forms.join(', ')})`);
        check(await ev(sid, 'window.__notReloaded === true'), `${what}: not reloaded`);
        if (sid === tab1.sid) await shot(sid, '7-after-menu', await menuClip(sid));
        await closeMenu(sid);
      }
      // The ICS 213 opened before the install: filled and saved as before.
      for (const c of ['event-exercise']) await ev(fs1, `document.getElementById(${J(c)}).click(), true`);
      for (const [k, v] of [['to-name', 'Net Control'], ['from-name', 'Pat Test'], ['callsign', 'N3LO'], ['subject', 'Test'], ['message-content', 'still saves after the forms update']]) {
        await ev(fs1, `(() => { const e = document.getElementById(${J(k)}); e.focus(); return true; })()`);
        await send('Input.insertText', { text: v }, fs1);
        await ev(fs1, `document.getElementById(${J(k)}).dispatchEvent(new Event('blur')), true`);
      }
      const n0 = fs.existsSync(FILLED) ? fs.readdirSync(FILLED).length : 0;
      await ev(fs1, "(() => { const b = [...document.querySelectorAll('button')].find((x) => x.textContent.includes('Save JSON')); b.click(); return true; })()");
      check(await becomes(() => fs.existsSync(FILLED) && fs.readdirSync(FILLED).length > n0
        && fs.readdirSync(FILLED).some((x) => fs.readFileSync(path.join(FILLED, x), 'utf8').includes('still saves after the forms update')), 8000),
      'the ICS 213 opened before the install still saves to Filled forms');
      await closeTabs();
    });

    await scenario('help-check', '(0.1.10) Help > Check for updates... looks for newer forms too: an installed test build with the fake GitHub, an installed release build (its request caught, not sent)', async () => {
      const status = (sid) => ev(sid, "(() => { const s = document.getElementById('upd-status'); return s.hidden ? '' : s.textContent; })()");
      const clickCheck = (sid) => ev(sid, "(() => { document.getElementById('mi-update').click(); return document.getElementById('dlg-update').open; })()");
      const listReqs = () => gh.requests.filter((r) => r.path === LIST_PATH);
      gh.serve(newerSet());
      // An installed test build: not offered releases; ORTOO_FORMS_API the fake.
      const tv = '0.1.10-dev+0123456789ab.t1';
      const whyTv = `This is a test build (${tv}): it is not offered releases.`;
      gh.requests = [];  // the earlier scenarios' requests do not count
      await startOrtoo({ serverDir: installed(tv) });
      let { sid } = await openTab();
      await sleep(500);
      check(listReqs().length === 0 && !(await formsBtn(sid)).news, `test build: nothing asked before the click (${listReqs().length})`);
      check(await clickCheck(sid), 'test build: Help > Check for updates... opens the dialog');
      check(await becomes(async () => (await status(sid)) === whyTv, 4000), `test build: the dialog says "${whyTv}" ("${await status(sid)}")`);
      check(await becomes(async () => listReqs().length >= 1, 4000), `test build: the click asks the fake for the list (${listReqs().length} requests)`);
      check(await becomes(async () => (await formsBtn(sid)).news, 4000), 'test build: the dot on Forms');
      await shot(sid, '5-help-check-test-build');
      await closeTabs();
      // An installed release build: ORTOO_FORMS_API unset (it would not use one); every fetch but
      // to 127.0.0.1 caught by fetch-trap.js; the update check on a dead local port.
      const trapFile = path.join(workdir, 'fetch-trap.txt');
      const trapped = () => { try { return fs.readFileSync(trapFile, 'utf8').split('\n').filter(Boolean); } catch { return []; } };
      gh.requests = [];
      await startOrtoo({ serverDir: installed('0.1.10'), env: { ORTOO_FORMS_API: '', ORTOO_UPDATE_API: `http://127.0.0.1:${DEAD}`, ORTOO_UPDATE_TIMEOUT_MS: '1500', NODE_OPTIONS: `--require "${TRAP}"`, ORTOO_TEST_FETCH_TRAP: trapFile } });
      ({ sid } = await openTab());
      await sleep(500);
      check(trapped().length === 0, `release build: nothing asked before the click (${J(trapped())})`);
      check(await clickCheck(sid), 'release build: Help > Check for updates... opens the dialog');
      check(await becomes(() => trapped().includes(GITHUB_LIST), 4000), `release build: the click asks GitHub for Ortoo's list (caught, not sent: ${J(trapped())})`);
      await sleep(1000);
      check(trapped().every((u) => u === GITHUB_LIST), `release build: nothing else for GitHub (${J(trapped())})`);
      check(fs.readFileSync(path.join(dataDir, 'ortoo-debug.log'), 'utf8').includes(`forms update: GET ${GITHUB_LIST}`), 'release build: debug "forms update: GET <the list>"');
      check(gh.requests.length === 0, `release build: the fake not asked (${gh.requests.length})`);
      await closeTabs();
    });
  } catch (err) {
    out(`setup failed: ${err.stack || err.message}`);
    results.push({ name: 'setup', title: 'setup', ok: false });
  } finally {
    await stopOrtoo();
    if (ws) try { ws.close(); } catch { /* closed */ }
    if (edge) {
      const { started, left } = await edge.close();
      out(`Edge: ${started.length} processes started, ${left.length} left`);
    }
    if (f) f.stop();
    for (const sock of kissSocks) sock.destroy();
    if (kiss) await new Promise((r) => kiss.close(r));
    if (gh) await gh.close();
  }
  const passed = results.filter((r) => r.ok).length;
  const failed = results.length - passed;
  console.log('');
  for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}: ${r.title}`);
  console.log(`\n${passed} passed, ${failed} failed, 0 skipped (of ${results.length})`);
  process.exit(failed ? 1 : 0);
})();
