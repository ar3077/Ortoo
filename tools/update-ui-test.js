// update-ui-test.js — the update check and install on the page (update stages 1 and 2), in
// headless Edge: Help > Check for updates..., its dialog, the Help item's "(x.y.z)", the startup
// line, Chat Setup's "Check for updates when Ortoo starts"; Install with its confirm, progress,
// Cancel, its refusal and failure lines, the updating banner and the offline texts.
//
//   node tools/update-ui-test.js [workdir] [--only name,name]
//
// One Ortoo at a time on HTTP 3463 (CDP 9297); the fake GitHub (tools/update/fake-github.js) on
// 7994, through ORTOO_UPDATE_API with ORTOO_UPDATE_AS 0.1.1 (a checkout acting as release
// 0.1.1). No modem (7996: nothing listens). Scratch settings only; window.open is recorded, not
// used; nothing goes to the real GitHub. Install runs tools/update/fake-launcher.js
// (ORTOO_UPDATE_CMD): no Setup runs; the fake serves a made-up 400 kB Setup.exe.
//
// The dialog (#dlg-update, "Check for updates"): opening it checks GitHub (by hand) and shows:
//   checking   "Checking GitHub for a newer Ortoo..."
//   newer      "Ortoo 0.1.2 is available. You have 0.1.1." / the release's Update line ("Update:
//              Optional") / "Release notes on GitHub" (the release page, a new tab) / "Ortoo stops
//              for less than a minute, updates and starts again. Your settings and messages are kept."
//              and [Install 0.1.2]; with "Update: All stations together" also "This version changes
//              what goes over the air: agree on a time and update every station before the next
//              net."; when this station is a digipeater (state.digi) also "Stations that use you
//              as a Via lose that path while Ortoo updates."
//   latest     "Ortoo 0.1.1 is the latest version."
//   older      "You have 0.1.1; the latest release is 0.1.0."
//   error      the server's one line (an error paragraph)
//   not offered  the server's why, and no check
//
//   menu       Help: About Ortoo... / Check for updates... (#mi-update) / Quick Start / ...; the item
//              plain until a newer version is found
//   newer      the dialog: checking first, then the newer texts, the link (href, _blank, noopener),
//              no warnings; the Help item then "Check for updates... (0.1.2)"; no VARA
//   warnings   "Update: All stations together": its warning; a digipeater: its warning
//   others     the latest, an older release, an error (404)
//   not-offered  a checkout with ORTOO_UPDATE_API alone: the why in the dialog (also once /api/update
//              has answered), no request; Chat Setup's
//              checkbox greyed with the why as its tooltip
//   chat-setup-early (0.1.3 item 5) Chat Setup opened while GET /api/update is held (1.5 s,
//              across a reload): the checkbox disabled, "Checking whether this copy is offered
//              releases..."; then (still open) not offered: the why; offered: enabled
//   startup    the startup check's line in the messages; the Help item says "(0.1.2)" without the
//              dialog being opened
//   line       the startup line is a link to the dialog (log entry action 'update', not its text): the
//              whole sentence one focusable span (role link, a title), upright and underlined, in the
//              file-name colour (--scr-link: not the text, warn or OK colour) in every scheme and
//              Custom (dark and light); a click, or Enter on it, opens Check for updates (Escape
//              closes it); not while text in it is selected; still a link after a reload; a line with
//              the same text but no action (sys or received): plain; (review 1) an action named like
//              an inherited property (constructor, toString, __proto__): plain, no error
//   reopen     (review 4) closed and reopened while the answer is slow: one request, the result
//   (startup)  also (review 1) a failed check after it keeps "(0.1.2)"; (review 6) a failed startup
//              check: no line, the item plain, no dialog
//   setting    Chat Setup: the checkbox (its label), on by default; off and Save: checkUpdates
//              false, shown off again; on and Save: true
//   install    (stage 2) Install 0.1.2: the confirm "... Install now?" [Cancel] [Install now]; Cancel
//              sends nothing; Install now: "Downloading Ortoo 0.1.2... n.n of 0.4 MB" with [Cancel];
//              Cancel: back to the newer view; a download that does not match: its line, Install
//              offered again; refused (a checkout without ORTOO_UPDATE_CMD): the 409's line under
//              the button, the newer view kept
//   starting   Setup started: the dialog closes; the banner "Updating to Ortoo 0.1.2: Ortoo stops
//              and starts again in less than a minute. Keep this page open."; Ortoo gone: the status bar
//              "Updating to Ortoo 0.1.2..." (not "Lost connection"); after ORTOO_UPDATE_BACK_MS
//              (4 s here; 3 min by default): "Ortoo has not come back. Start it from the Start menu
//              (Start Ortoo). Setup's log: <data>\updates\setup-0.1.2.log" in both; kept in
//              sessionStorage; an Ortoo back with no update starting: banner and texts gone
//   stale-refusal  (stage 3) Install now refused because another tab started the install meanwhile
//              (this page's request held 1.5 s): the install's progress shown, not the newer view
//              with the refusal line
//   stale-open (stage 3) the dialog opened during a download, its check's answer held until a newer
//              progress event is in: the newer progress stays shown
//   stale-cancel  (stage 3 review 2) the same, the download cancelled (another tab) before the answer
//              is used: the newer view (Install offered), not the old progress

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { launchEdge } = require('./edge');
const crypto = require('crypto');
const { fakeGitHub, release, DL_RE, CDN_RE } = require('./update/fake-github');

const REPO = path.join(__dirname, '..');
const CDP = 9297;
const HTTP = 3463;
const GH = 7994;
const MODEM = 7996;
const CALL = 'K9UPD';
const args = process.argv.slice(2);
const onlyAt = args.indexOf('--only');
const only = onlyAt >= 0 ? String(args[onlyAt + 1] || '').split(',').filter(Boolean) : null;
const positional = args.filter((a, i) => !(onlyAt >= 0 && (i === onlyAt || i === onlyAt + 1)));
const workdir = path.resolve(positional[0] || fs.mkdtempSync(path.join(os.tmpdir(), 'ortoo-update-ui-test-')));
fs.mkdirSync(workdir, { recursive: true });
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
const t0 = Date.now();
const out = (...p) => console.log(`[${String(((Date.now() - t0) / 1000).toFixed(1)).padStart(5)} s]`, ...p);
const J = (v) => JSON.stringify(v);

const T_CHECKING_OFFER = 'Checking whether this copy is offered releases...';
const WHY_CHECKOUT = 'This copy of Ortoo runs from a folder, not from the installer: it is not offered releases.';
const T_CHECKING = 'Checking GitHub for a newer Ortoo...';
const T_NEWER = 'Ortoo 0.1.2 is available. You have 0.1.1.';
const T_STOPS = 'Ortoo stops for less than a minute, updates and starts again. Your settings and messages are kept.';
const T_INSTALL = 'Install 0.1.2';
const T_CONFIRM = 'Ortoo stops for less than a minute, updates and starts again. Your settings and messages are kept. Install now?';
const PROGRESS_RE = /^Downloading Ortoo 0\.1\.2\.\.\. \d+\.\d of 0\.4 MB$/;
const T_SHA = 'The download does not match GitHub\'s SHA-256; it was deleted. Nothing was changed. Try again later.';
const T_NOT_INSTALLED = 'This copy of Ortoo runs from a folder: it can\'t install an update.';
const T_BANNER = 'Updating to Ortoo 0.1.2: Ortoo stops and starts again in less than a minute. Keep this page open.';
const T_OFFLINE = 'Updating to Ortoo 0.1.2...';
const tNotBack = (log) => `Ortoo has not come back. Start it from the Start menu (Start Ortoo). Setup's log: ${log}`;
const T_ALL = 'This version changes what goes over the air: agree on a time and update every station before the next net.';
const T_DIGI = 'Stations that use you as a Via lose that path while Ortoo updates.';
const T_LATEST = 'Ortoo 0.1.1 is the latest version.';
const T_OLDER = 'You have 0.1.1; the latest release is 0.1.0.';
const T_404 = 'GitHub has no release of Ortoo yet.';
const T_LINK = 'Release notes on GitHub';
const T_SETTING = 'Check for updates when Ortoo starts (asks GitHub; nothing is installed without your click)';
const STARTUP = 'Ortoo 0.1.2 is available (Update: Optional): Help > Check for updates...';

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

// ------------------------------------------------------------------ Edge --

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

// ---------------------------------------------------------------- Ortoo --

let ortoo = null;
let runN = 0;
let dataDir = null;
async function startOrtoo({ env = {}, settings = {}, runJson = null, nav = true } = {}) {
  await stopOrtoo();
  dataDir = path.join(workdir, `data-${++runN}`);
  fs.mkdirSync(path.join(dataDir, 'files'), { recursive: true });
  const settingsPath = path.join(dataDir, 'settings.json');
  fs.writeFileSync(settingsPath, JSON.stringify({
    callsign: CALL, varaHost: '127.0.0.1', varaCmdPort: MODEM, varaDataPort: MODEM + 1,
    httpPort: HTTP, listen: true, modem: 'auto', saveLog: false, downloadDir: path.join(dataDir, 'files'),
    kissHost: '127.0.0.1', kissPort: MODEM + 2, ...settings,
  }, null, 2));
  if (runJson) fs.writeFileSync(path.join(dataDir, 'run.json'), JSON.stringify(runJson));
  const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^ORTOO_(UPDATE_|FAKE_SETUP_|SETUP_)/.test(k)));
  const o = fs.openSync(path.join(dataDir, 'server.out'), 'a');
  ortoo = spawn(process.execPath, [path.join(REPO, 'server.js')], {
    env: { ...clean, ORTOO_SETTINGS: settingsPath, PORT: String(HTTP), ...env }, stdio: ['ignore', o, o], windowsHide: true,
  });
  fs.closeSync(o);
  await waitFor(async () => (await fetch(`http://127.0.0.1:${HTTP}/api/state`)).ok, 20000, 'Ortoo');
  if (!nav) return;
  await send('Page.navigate', { url: `http://127.0.0.1:${HTTP}/` });
  await waitFor(() => evalIn("typeof renderState === 'function' && serverUp === true && !!settings.callsign"), 20000, 'page');
  await evalIn('(() => { window.__opened = []; window.open = (...a) => { window.__opened.push(a); return null; }; return true; })()');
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
// A POST as JSON (Install, Cancel need it): { status, json }.
async function post(p, body = {}) {
  const r = await fetch(`http://127.0.0.1:${HTTP}${p}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return { status: r.status, json: await r.json().catch(() => null) };
}
async function api(method, p, body) {
  const r = await fetch(`http://127.0.0.1:${HTTP}${p}`, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  return r.json();
}

// ------------------------------------------------------------- the page --

const click = (sel) => evalIn(`(() => { const el = document.querySelector(${J(sel)}); if (!el) return false; el.click(); return true; })()`);
const itemText = () => evalIn("(() => { const b = document.getElementById('mi-update'); return b ? ((b.querySelector('.label') || b).textContent || '').trim() : null; })()");
// The dialog as shown: its visible paragraphs' text, the link, the error paragraph.
const dialog = () => evalIn(`(() => {
  const d = document.getElementById('dlg-update');
  if (!d) return null;
  const vis = (el) => !!el && !el.hidden && el.offsetParent !== null;
  const a = d.querySelector('a#upd-link');
  return {
    open: d.open,
    title: (d.querySelector('h2') || {}).textContent,
    texts: [...d.querySelectorAll('p')].filter(vis).map((p) => p.textContent.trim()).filter(Boolean),
    errors: [...d.querySelectorAll('p.error')].filter(vis).map((p) => p.textContent.trim()),
    buttons: [...d.querySelectorAll('button')].filter(vis).map((b) => b.textContent.trim()),
    link: vis(a) ? { text: a.textContent.trim(), href: a.getAttribute('href'), target: a.target, rel: a.rel } : null,
    all: d.textContent,
  };
})()`);
async function openUpdate() {
  await click('#m-help');
  if (!await click('#mi-update')) throw new Error('no Check for updates... item (#mi-update)');
  await waitFor(async () => (await dialog() || {}).open, 3000, 'the dialog');
}
const closeUpdate = () => evalIn("(() => { const d = document.getElementById('dlg-update'); if (d && d.open) d.close(); return true; })()");
const settled = () => waitFor(async () => { const d = await dialog(); return d && d.open && !d.texts.includes(T_CHECKING) && d.texts.length ? d : null; }, 5000, 'the check to end');

const API = `http://127.0.0.1:${GH}`;
const AS = { ORTOO_UPDATE_API: API, ORTOO_UPDATE_AS: '0.1.1', ORTOO_UPDATE_TIMEOUT_MS: '1500' };
const QUIET = { checkUpdates: false };
// Install (stage 2): the made-up Setup.exe and a release pointing at the fake.
const PAYLOAD = crypto.randomBytes(400000);
const SHA = crypto.createHash('sha256').update(PAYLOAD).digest('hex');
const relInstall = (v = '0.1.2') => release(v, { base: API, asset: { size: PAYLOAD.length, digest: `sha256:${SHA}` } });
const INST = { ...AS, ORTOO_UPDATE_CMD: path.join(__dirname, 'update', 'fake-launcher.js') };
const dlRequests = () => gh.requests.filter((r) => DL_RE.test(r.path) || CDN_RE.test(r.path));
const statusText = () => evalIn("document.getElementById('status').textContent");
// The page's next request whose URL has part: held back (mode 'before': ms before it is sent;
// 'progress': sent at once, its answer given ms after state.update's progress next changes; 'phase':
// the same after its phase next changes). window.__held: 1 while held (3: 'phase', its answer in),
// 2 once answered.
const holdFetch = (part, mode, ms) => evalIn(`(() => {
  const real = window.__realFetch || (window.__realFetch = window.fetch.bind(window));
  const wait = (t) => new Promise((r) => setTimeout(r, t));
  const done = () => (state.update && state.update.progress ? state.update.progress.done : 0);
  window.__held = 0;
  window.fetch = async (u, o) => {
    if (!String(u).includes(${J(part)})) return real(u, o);
    window.fetch = real;
    window.__held = 1;
    let res;
    if (${J(mode)} === 'before') { await wait(${ms}); res = await real(u, o); } else if (${J(mode)} === 'phase') {
      const at = state.update && state.update.phase;
      res = await real(u, o);
      window.__held = 3;
      const t = Date.now();
      while ((state.update && state.update.phase) === at && Date.now() - t < 8000) await wait(50);
      await wait(${ms});
    } else {
      const at = done();
      res = await real(u, o);
      const t = Date.now();
      while (done() === at && Date.now() - t < 8000) await wait(50);
      await wait(${ms});
    }
    setTimeout(() => { window.__held = 2; }, 0);
    return res;
  };
  return true;
})()`);
const banner = () => evalIn("(() => { const b = document.getElementById('updating-banner'); return b && !b.hidden && b.offsetParent !== null ? b.textContent.trim() : null; })()");

let edge; let gh;
(async () => {
  out(`workdir ${workdir}`);
  try {
    gh = await fakeGitHub(GH);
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

    await scenario('menu', 'Help: Check for updates... right after About Ortoo...; plain until a newer version is found', async () => {
      await startOrtoo({ env: AS, settings: QUIET });
      const ids = await evalIn("[...document.querySelectorAll('#help-menu > button')].map((b) => b.id)");
      check(J(ids.slice(0, 3)) === J(['mi-about', 'mi-update', 'mi-quickstart']), `Help items: ${ids.join(' ')}`);
      check(await itemText() === 'Check for updates...', `the item: "${await itemText()}"`);
    });

    await scenario('newer', 'the dialog: checking, then a newer version; the link; the Help item then names it', async () => {
      gh.reply = { delayMs: 800, status: 200, json: release('0.1.2') };
      await startOrtoo({ env: AS, settings: QUIET });
      await openUpdate();
      const d0 = await dialog();
      check(d0.texts.includes(T_CHECKING), `first: "${T_CHECKING}" (${J(d0.texts)})`);
      check(d0.title === 'Check for updates', `title "${d0.title}"`);
      const d = await settled();
      check(d.texts[0] === T_NEWER, `"${T_NEWER}" (${J(d.texts)})`);
      check(d.texts.includes('Update: Optional'), `the release's line "Update: Optional" (${J(d.texts)})`);
      check(d.texts.includes(T_STOPS), `"${T_STOPS}"`);
      check(d.buttons.includes(T_INSTALL) && d.buttons.includes('Close'), `the buttons [${T_INSTALL}] [Close] (${J(d.buttons)})`);
      check(!d.texts.includes(T_ALL) && !d.texts.includes(T_DIGI) && !d.errors.length, `no warnings, no error (${J(d.texts)})`);
      check(d.link && d.link.text === T_LINK && d.link.href === 'https://github.com/ar3077/Ortoo/releases/tag/v0.1.2' && d.link.target === '_blank' && /noopener/.test(d.link.rel),
        `the link "${T_LINK}": the release page in a new tab (${J(d.link)})`);
      check(!/VARA/i.test(d.all), 'no VARA in the dialog');
      check(await itemText() === 'Check for updates... (0.1.2)', `the Help item: "${await itemText()}"`);
      await closeUpdate();
    });

    await scenario('warnings', '"Update: All stations together" and a digipeater: their warnings', async () => {
      gh.reply = { status: 200, json: release('0.1.2', { body: 'Update: All stations together - this version changes what goes over the air\r\n' }) };
      await startOrtoo({ env: AS, settings: QUIET });
      await openUpdate();
      let d = await settled();
      check(d.texts.includes('Update: All stations together') && d.texts.includes(T_ALL), `All stations together: the line and "${T_ALL}" (${J(d.texts)})`);
      check(!d.texts.includes(T_DIGI), 'not a digipeater: no digipeater warning');
      await closeUpdate();
      // A digipeater: run.json says the running modem (this test's own pid, alive) was started with digi.
      gh.reply = { status: 200, json: release('0.1.2') };
      await startOrtoo({ env: AS, settings: QUIET, runJson: { modem: { pid: process.pid }, station: { digi: true, digiCall: CALL } } });
      await waitFor(() => evalIn('state.digi === ' + J(CALL)), 8000, 'state.digi');
      await openUpdate();
      d = await settled();
      check(d.texts.includes(T_DIGI) && !d.texts.includes(T_ALL), `a digipeater: "${T_DIGI}" (${J(d.texts)})`);
      await closeUpdate();
    });

    await scenario('others', 'the latest version, an older release, an error', async () => {
      await startOrtoo({ env: AS, settings: QUIET });
      for (const [what, reply, want, isError] of [
        ['the same version', { status: 200, json: release('0.1.1') }, T_LATEST, false],
        ['an older release', { status: 200, json: release('0.1.0') }, T_OLDER, false],
        ['404', { status: 404, json: { message: 'Not Found' } }, T_404, true],
      ]) {
        gh.reply = reply;
        await openUpdate();
        const d = await settled();
        check(d.texts[0] === want && (isError ? d.errors.includes(want) : !d.errors.length) && !d.link === isError && !d.texts.includes(T_STOPS) && !d.buttons.some((b) => /^Install/.test(b)),
          `${what}: "${want}"${isError ? ' (an error)' : ''} (${J(d.texts)}, link ${J(d.link)})`);
        await closeUpdate();
        // (mutation check) after each: no newer version, the item plain.
        check(await itemText() === 'Check for updates...', `${what}: the item plain ("${await itemText()}")`);
      }
      check(await itemText() === 'Check for updates...', `no newer version: the item plain ("${await itemText()}")`);
    });

    await scenario('not-offered', 'a checkout without overrides: the why, no request; the setting greyed', async () => {
      gh.requests = [];
      // ORTOO_UPDATE_API alone (the fake): still not offered; a mistake asks the fake, never GitHub.
      await startOrtoo({ env: { ORTOO_UPDATE_API: API }, settings: QUIET });
      await openUpdate();
      await waitFor(async () => { const x = await dialog(); return x.texts.length && !x.texts.includes(T_CHECKING) ? x : null; }, 3000, 'the why');
      await sleep(500);
      const d = await dialog(); // (mutation check) after /api/update has answered, not only the cached why
      check(d.texts[0] === WHY_CHECKOUT && d.texts.length === 1 && !d.link, `"${WHY_CHECKOUT}" (${J(d.texts)})`);
      check(gh.requests.length === 0, `no request (${gh.requests.length})`);
      await closeUpdate();
      await click('#m-settings');
      await click('#mi-chat-setup');
      const cb = await waitFor(() => evalIn("(() => { const f = document.getElementById('form-settings'); const i = f && f.elements.checkUpdates; return document.getElementById('dlg-settings').open && i ? { disabled: i.disabled, title: (i.closest('label') || {}).title } : null; })()"), 3000, 'Chat Setup');
      check(cb.disabled && cb.title === WHY_CHECKOUT, `Chat Setup: the checkbox greyed, tooltip the why (${J(cb)})`);
      await evalIn("document.getElementById('dlg-settings').close(), true");
    });

    await scenario('chat-setup-early', '(0.1.3 item 5) Chat Setup opened before GET /api/update answers (held 1.5 s across a reload): the box disabled, "Checking whether this copy is offered releases..."; then not offered: disabled with the why; offered: enabled', async () => {
      // Every GET /api/update of the next page load: 1.5 s late (window.__updHeld 1 while held, 2 once answered).
      const { identifier } = await send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
        const real = window.fetch.bind(window); window.__updHeld = 0;
        window.fetch = async (u, o) => { if (!String(u).endsWith('/api/update')) return real(u, o);
          window.__updHeld = 1; await new Promise((r) => setTimeout(r, 1500)); const res = await real(u, o); window.__updHeld = 2; return res; };
      })()` });
      const box = "(() => { const i = document.getElementById('form-settings').elements.checkUpdates; return { open: document.getElementById('dlg-settings').open, disabled: i.disabled, title: document.getElementById('lbl-check-updates').title, held: window.__updHeld }; })()";
      try {
        for (const [what, env, wantDisabled, wantTitle] of [['not offered', { ORTOO_UPDATE_API: API }, true, WHY_CHECKOUT], ['offered', AS, false, '']]) {
          await startOrtoo({ env, settings: QUIET });
          await send('Page.reload', {});
          await waitFor(() => evalIn("typeof openChatSetup === 'function' && serverUp === true && window.__updHeld === 1"), 10000, 'the page, /api/update held');
          await click('#m-settings');
          await click('#mi-chat-setup');
          const early = await evalIn(box);
          check(early.open && early.held === 1 && early.disabled && early.title === T_CHECKING_OFFER, `${what}: while /api/update is held, the box disabled, "${T_CHECKING_OFFER}" (${J(early)})`);
          await waitFor(() => evalIn('window.__updHeld === 2'), 5000, '/api/update answered');
          const late = await becomes(async () => { const x = await evalIn(box); return x.disabled === wantDisabled && x.title === wantTitle; }, 2000);
          const x = await evalIn(box);
          check(late && x.open, `${what}: then, the dialog still open, ${wantDisabled ? 'disabled with the why' : 'enabled, no tooltip'} (${J(x)})`);
          await evalIn("document.getElementById('dlg-settings').close(), true");
        }
      } finally {
        await send('Page.removeScriptToEvaluateOnNewDocument', { identifier });
      }
    });

    await scenario('startup', 'the startup line in the messages; the Help item names the version without the dialog', async () => {
      gh.reply = { status: 200, json: release('0.1.2') };
      await startOrtoo({ env: { ...AS, ORTOO_UPDATE_START_MS: '300' } });
      const ok = await becomes(() => evalIn(`[...document.getElementById('screen').children].some((l) => l.textContent.includes(${J(STARTUP)}))`), 5000);
      check(ok, `the messages: "${STARTUP}"`);
      check(await becomes(async () => await itemText() === 'Check for updates... (0.1.2)', 2000), `the Help item: "${await itemText()}"`);
      check(!(await dialog()).open, 'no dialog opened by itself');
      // (review 1) a failed check by hand after it: the item keeps "(0.1.2)".
      gh.reply = { status: 403, json: { message: 'rate limit' } };
      await openUpdate();
      const d = await settled();
      await closeUpdate();
      check(d.errors.length === 1 && await itemText() === 'Check for updates... (0.1.2)', `a failed check after it: the item still "(0.1.2)" (${J(d.texts)}, "${await itemText()}")`);
      // (review 6) a startup check that fails: nothing on the page.
      gh.reply = { status: 404, json: { message: 'Not Found' } };
      await startOrtoo({ env: { ...AS, ORTOO_UPDATE_START_MS: '300' } });
      await waitFor(() => evalIn("!!state.update && state.update.phase === 'error'"), 5000, 'the failed startup check');
      await sleep(500);
      const noisy = await evalIn("[...document.getElementById('screen').children].map((l) => l.textContent).filter((t) => /GitHub|update|release/i.test(t))");
      check(!noisy.length && await itemText() === 'Check for updates...' && !(await dialog()).open, `a failed startup check: no line, the item plain, no dialog (${J(noisy)})`);
    });

    await scenario('line', 'the startup line: a link to Check for updates (its action, not its text), in the file-name colour in every scheme; click, Enter, selection, reload, look-alikes', async () => {
      gh.reply = { status: 200, json: release('0.1.2') };
      await startOrtoo({ env: { ...AS, ORTOO_UPDATE_START_MS: '300' } });
      const lineOf = `(() => [...document.getElementById('screen').children].find((l) => l.textContent.includes(${J(STARTUP)}) && !l.dataset.lookAlike))()`;
      await waitFor(() => evalIn(`!!${lineOf}`), 5000, 'the startup line');
      const span = await evalIn(`(() => { const l = ${lineOf}; const s = l.querySelectorAll('.line-action'); const a = s[0]; const cs = a ? getComputedStyle(a) : null;
        return { n: s.length, text: a ? a.textContent : null, line: l.textContent.replace(/^(?:\\[[^\\]]*\\]|\\d\\d:\\d\\d) /, ''), tab: a ? a.tabIndex : null, role: a ? a.getAttribute('role') : null, title: a ? a.title : null,
          style: cs ? cs.fontStyle : null, deco: cs ? cs.textDecorationLine : null, cursor: cs ? cs.cursor : null }; })()`);
      check(span.n === 1 && span.text === STARTUP && span.line === `*** ${STARTUP}`, `the whole sentence is one span.line-action after "*** " (${J(span)})`);
      check(span.tab === 0 && span.role === 'link', `focusable, role link (tabIndex ${span.tab}, role ${span.role})`);
      check(span.title === 'Open Check for updates', `its tooltip: "Open Check for updates" ("${span.title}")`);
      check(span.style === 'normal' && /underline/.test(span.deco) && span.cursor === 'pointer', `upright, underlined, a pointer (${span.style}, ${span.deco}, ${span.cursor})`);
      // The colour: --scr-link of the scheme, not the text / warn / OK colour, in every scheme and Custom.
      const colours = await evalIn(`(() => {
        const hex = (c) => { const m = c.match(/\\d+/g); return m ? '#' + m.slice(0, 3).map((x) => Number(x).toString(16).padStart(2, '0')).join('') : c; };
        const scr = document.getElementById('screen');
        const a = ${lineOf}.querySelector('.line-action');
        const saved = { ...settings };
        const out = [];
        const looks = [...THEMES.map((t) => ({ colorTheme: t.id })), { colorTheme: 'custom', customBg: '#101820', customText: '#e0e0e0' }, { colorTheme: 'custom', customBg: '#f4f1e8', customText: '#202020' }];
        for (const look of looks) {
          Object.assign(settings, look);
          applyDisplay();
          const v = (n) => getComputedStyle(scr).getPropertyValue(n).trim().toLowerCase();
          out.push({ look: look.colorTheme + (look.customBg ? ' ' + look.customBg : ''), colour: a ? hex(getComputedStyle(a).color) : null, link: v('--scr-link'), text: v('--scr-text'), warn: v('--scr-warn'), ok: v('--scr-ok') });
        }
        Object.keys(settings).forEach((k) => delete settings[k]);
        Object.assign(settings, saved);
        applyDisplay();
        return out;
      })()`);
      const bad = colours.filter((c) => !(c.colour === c.link && c.colour !== c.text && c.colour !== c.warn && c.colour !== c.ok));
      check(colours.length === 12 && !bad.length, `the colour is --scr-link (not text, warn or OK) in the 10 schemes (Ortoo, p018 look) and Custom dark / light (${J(bad.length ? bad : colours.map((c) => `${c.look} ${c.colour}`))})`);
      // A click opens the dialog (a check by hand); Escape closes it.
      gh.requests = [];
      await evalIn(`${lineOf}.querySelector('.line-action').click()`);
      const opened = await becomes(async () => (await dialog()).open, 3000);
      const d = opened ? await settled() : null;
      check(opened && d && d.texts.includes(T_NEWER), `a click opens Check for updates: "${T_NEWER}" (${J(d && d.texts)})`);
      await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
      await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
      check(await becomes(async () => !(await dialog()).open, 2000), 'Escape closes it');
      // Enter on it (focused) opens it.
      const focused = await evalIn(`(() => { const a = ${lineOf}.querySelector('.line-action'); a.focus(); return document.activeElement === a; })()`);
      await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' });
      await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
      const byKey = await becomes(async () => (await dialog()).open, 3000);
      if (byKey) await settled().catch(() => null);
      await closeUpdate();
      check(focused && byKey, `focused, Enter opens it (focused ${focused}, opened ${byKey})`);
      // Text selected in it (copying the line): a click does not open the dialog.
      await evalIn(`(() => { const a = ${lineOf}.querySelector('.line-action'); const r = document.createRange(); r.selectNodeContents(a); const s = getSelection(); s.removeAllRanges(); s.addRange(r); a.click(); return true; })()`);
      await sleep(600);
      const selOpen = (await dialog()).open;
      await closeUpdate();
      await evalIn('getSelection().removeAllRanges()');
      check(!selOpen, 'text selected in it: a click does not open the dialog');
      // A reload: the line comes back from the server's log, still a link.
      await send('Page.reload', {});
      await sleep(300);
      await waitFor(() => evalIn(`typeof renderState === 'function' && serverUp === true && !!${lineOf}`), 20000, 'the page again');
      await evalIn(`${lineOf}.querySelector('.line-action').click()`);
      const again = await becomes(async () => (await dialog()).open, 3000);
      if (again) await settled().catch(() => null);
      await closeUpdate();
      check(again, 'after a reload: the line is still a link (a click opens the dialog)');
      // The same text without the action (a system line, a received message): plain, not a link.
      const looks = await evalIn(`(() => {
        const mk = (e) => { const el = renderLine(e); el.dataset.lookAlike = '1'; document.getElementById('screen').appendChild(el); return el; };
        const sys = mk({ id: 990001, ts: Date.now(), kind: 'sys', text: ${J(STARTUP)} });
        const rx = mk({ id: 990002, ts: Date.now(), kind: 'rx', peer: 'K1ABC', text: ${J(STARTUP)} });
        return [sys, rx].map((el) => ({ links: el.querySelectorAll('.line-action, [tabindex], [role=link]').length, text: el.textContent }));
      })()`);
      check(looks.every((x) => x.links === 0), `the same text without action (sys, received): no link (${J(looks)})`);
      // (review 1) an action named like an inherited property (constructor, toString, __proto__): plain, no error.
      const inherited = await evalIn(`(() => ['constructor', 'toString', '__proto__', 'hasOwnProperty'].map((action, i) => {
        try { const el = renderLine({ id: 990010 + i, ts: Date.now(), kind: 'sys', text: 'x', action }); return { action, links: el.querySelectorAll('.line-action, [tabindex], [role=link]').length, text: el.textContent.replace(/^(?:\\[[^\\]]*\\]|\\d\\d:\\d\\d) /, '') }; }
        catch (e) { return { action, error: String(e) }; }
      }))()`);
      check(inherited.every((x) => !x.error && x.links === 0 && x.text === '*** x'), `an action named like an inherited property: plain, no error (${J(inherited)})`);
    });

    await scenario('reopen', '(review 4) closed and reopened during a slow answer: one request, the answer shown once', async () => {
      gh.reply = { delayMs: 1100, status: 200, json: release('0.1.2') }; // under the 1.5 s timeout
      await startOrtoo({ env: AS, settings: QUIET });
      gh.requests = [];
      await openUpdate();
      await sleep(300);
      await closeUpdate();
      await openUpdate();
      const d0 = await dialog();
      const d = await settled();
      check(d0.texts.includes(T_CHECKING) && d.texts[0] === T_NEWER && gh.requests.length === 1, `reopened: checking, then "${T_NEWER}"; one request (${gh.requests.length}; ${J(d.texts)})`);
      await closeUpdate();
    });

    await scenario('setting', 'Chat Setup: "Check for updates when Ortoo starts", on by default; off / on with Save', async () => {
      await startOrtoo({ env: AS });
      const openChat = async () => {
        await click('#m-settings');
        await click('#mi-chat-setup');
        return waitFor(() => evalIn("(() => { const f = document.getElementById('form-settings'); const i = f && f.elements.checkUpdates; return document.getElementById('dlg-settings').open && i ? { checked: i.checked, disabled: i.disabled, label: (i.closest('label') || {}).textContent.trim() } : null; })()"), 3000, 'Chat Setup');
      };
      let cb = await openChat();
      check(cb.label === T_SETTING && cb.checked && !cb.disabled, `"${T_SETTING}", on, not greyed (${J(cb)})`);
      await evalIn("(() => { const f = document.getElementById('form-settings'); f.elements.checkUpdates.checked = false; f.requestSubmit(); return true; })()");
      await waitFor(() => evalIn("!document.getElementById('dlg-settings').open"), 3000, 'Save');
      let s = await api('GET', '/api/settings');
      check(s.checkUpdates === false, `off and Save: checkUpdates false (${J(s.checkUpdates)})`);
      cb = await openChat();
      check(cb.checked === false, 'shown off again');
      await evalIn("(() => { const f = document.getElementById('form-settings'); f.elements.checkUpdates.checked = true; f.requestSubmit(); return true; })()");
      await waitFor(() => evalIn("!document.getElementById('dlg-settings').open"), 3000, 'Save');
      s = await api('GET', '/api/settings');
      check(s.checkUpdates === true, `on and Save: checkUpdates true (${J(s.checkUpdates)})`);
    });

    await scenario('install', '(stage 2) Install: the confirm, progress and Cancel, a bad download, a refusal', async () => {
      gh.reply = { status: 200, json: relInstall('0.1.2') };
      gh.download = { bytes: PAYLOAD, chunkMs: 150 }; // about 4 s
      await startOrtoo({ env: INST, settings: QUIET });
      await openUpdate();
      let d = await settled();
      check(d.texts[0] === T_NEWER && d.buttons.includes(T_INSTALL), `newer: [${T_INSTALL}] (${J(d.buttons)})`);
      gh.requests = [];
      await click('#upd-install');
      d = await dialog();
      check(d.texts.includes(T_CONFIRM) && d.buttons.includes('Cancel') && d.buttons.includes('Install now') && !d.buttons.includes(T_INSTALL),
        `the confirm: "${T_CONFIRM}" [Cancel] [Install now] (${J(d.texts)} ${J(d.buttons)})`);
      await click('#upd-no');
      await sleep(300);
      d = await dialog();
      check(!d.texts.includes(T_CONFIRM) && d.buttons.includes(T_INSTALL) && d.texts.includes(T_STOPS) && dlRequests().length === 0, `Cancel: back, nothing sent (${J(d.buttons)}, ${dlRequests().length})`);
      await click('#upd-install');
      await click('#upd-yes');
      d = await waitFor(async () => { const x = await dialog(); return x.texts.some((t) => PROGRESS_RE.test(t)) ? x : null; }, 5000, 'the progress line');
      check(d.open && d.buttons.includes('Cancel') && !d.buttons.includes(T_INSTALL) && !d.texts.includes(T_CONFIRM), `downloading: "${d.texts.find((t) => PROGRESS_RE.test(t))}" [Cancel] (${J(d.buttons)})`);
      const p1 = d.texts.find((t) => PROGRESS_RE.test(t));
      await sleep(1000);
      const p2 = (await dialog()).texts.find((t) => PROGRESS_RE.test(t));
      check(p2 && p2 !== p1, `the progress moves ("${p1}" -> "${p2}")`);
      await click('#upd-cancel');
      await waitFor(() => evalIn("state.update && state.update.phase === 'result'"), 5000, 'the cancel');
      await sleep(300);
      d = await dialog();
      check(d.open && d.texts[0] === T_NEWER && d.buttons.includes(T_INSTALL) && !d.texts.some((t) => PROGRESS_RE.test(t)) && !d.errors.length, `Cancel: the newer view again (${J(d.texts)} ${J(d.buttons)})`);
      // A download that does not match: its line, Install offered again.
      gh.download = { bytes: PAYLOAD, mode: 'wrong' };
      await click('#upd-install');
      await click('#upd-yes');
      d = await waitFor(async () => { const x = await dialog(); return x.errors.length ? x : null; }, 5000, 'the failure');
      check(d.errors[0] === T_SHA && d.buttons.includes(T_INSTALL), `a bad download: "${T_SHA}", [${T_INSTALL}] again (${J(d.errors)} ${J(d.buttons)})`);
      check(!/VARA/i.test(d.all), 'no VARA in the dialog');
      await closeUpdate();
      // Refused: a checkout without ORTOO_UPDATE_CMD. The 409's line under the button.
      gh.requests = [];
      await startOrtoo({ env: AS, settings: QUIET });
      await openUpdate();
      await settled();
      await click('#upd-install');
      await click('#upd-yes');
      // (mutation check) no line: the check below still runs and says so.
      d = await waitFor(async () => { const x = await dialog(); return x.errors.length ? x : null; }, 5000, 'the refusal').catch(() => dialog());
      check(d.errors[0] === T_NOT_INSTALLED && d.texts[0] === T_NEWER && d.buttons.includes(T_INSTALL) && dlRequests().length === 0,
        `refused: "${T_NOT_INSTALLED}" under the button, the newer view kept, nothing sent (${J(d.texts)} ${J(d.buttons)})`);
      await closeUpdate();
    });

    await scenario('starting', '(stage 2) Setup started: the banner; Ortoo gone: "Updating..." then, after ORTOO_UPDATE_BACK_MS, the not-come-back text; cleared when Ortoo is back', async () => {
      gh.reply = { status: 200, json: relInstall('0.1.2') };
      gh.download = { bytes: PAYLOAD };
      await startOrtoo({ env: { ...INST, ORTOO_UPDATE_BACK_MS: '4000' }, settings: QUIET });
      const log = path.join(dataDir, 'updates', 'setup-0.1.2.log');
      await openUpdate();
      await settled();
      await click('#upd-install');
      await click('#upd-yes');
      await waitFor(async () => !(await dialog()).open && await banner(), 8000, 'the banner');
      const tStart = Date.now();
      check(await banner() === T_BANNER, `the dialog closed; the banner "${T_BANNER}" ("${await banner()}")`);
      await stopOrtoo(); // as Setup stops it
      const off = await becomes(async () => await statusText() === T_OFFLINE, 3000);
      check(off && await banner() === T_BANNER, `Ortoo gone: the status bar "${T_OFFLINE}" ("${await statusText()}"), the banner kept`);
      const early = await statusText();
      const back = await becomes(async () => await statusText() === tNotBack(log), 9000);
      const at = Date.now() - tStart;
      check(early === T_OFFLINE && back && at >= 3500, `after 4 s: "${tNotBack(log)}" (at ${at} ms; "${await statusText()}")`);
      check(await banner() === tNotBack(log), `the banner says it too ("${await banner()}")`);
      const kept = await evalIn("sessionStorage.getItem('ortoo-updating')");
      check(kept && JSON.parse(kept).version === '0.1.2' && JSON.parse(kept).log === log, `kept in sessionStorage (${kept})`);
      // Ortoo back, no update starting: the banner and texts gone.
      await startOrtoo({ env: AS, settings: QUIET, nav: false });
      const clear = await becomes(async () => await evalIn('serverUp === true') && !(await banner()) && await statusText() !== T_OFFLINE, 15000);
      check(clear && await evalIn("sessionStorage.getItem('ortoo-updating')") === null, `back: no banner, the status bar "${await statusText()}", sessionStorage cleared`);
    });
    // ------------------------------------------------------------------- stage 3 --
    // The page's own requests held back (window.fetch wrapped): the order of answers and events that
    // a busy PC or a second tab can give, made certain.

    await scenario('stale-refusal', '(stage 3) Install now refused because another tab started the install meanwhile: the dialog shows that install\'s progress, not the old newer view with the refusal', async () => {
      gh.reply = { status: 200, json: relInstall('0.1.2') };
      gh.download = { bytes: PAYLOAD, chunk: 50000, chunkMs: 5000 }; // progress every 5 s
      await startOrtoo({ env: INST, settings: QUIET });
      await openUpdate();
      let d = await settled();
      check(d.texts[0] === T_NEWER, `newer (${J(d.texts)})`);
      await click('#upd-install');
      // This page's Install request goes 1.5 s late; another tab's goes now.
      await holdFetch('/api/update/install', 'before', 1500);
      await click('#upd-yes');
      await sleep(100);
      const other = await post('/api/update/install', { version: '0.1.2' });
      check(other.status === 202, `the other tab's Install: 202 (${other.status})`);
      await waitFor(() => evalIn('window.__held === 2'), 4000, 'this page\'s answer').catch(() => null);
      await sleep(200);
      d = await dialog();
      check(d.texts.some((t) => PROGRESS_RE.test(t)) && d.buttons.includes('Cancel') && !d.buttons.includes(T_INSTALL) && !d.errors.length,
        `the install's progress [Cancel], no [${T_INSTALL}], no refusal line (${J(d.texts)} ${J(d.buttons)} ${J(d.errors)})`);
      await post('/api/update/cancel');
    });

    await scenario('stale-open', '(stage 3) the dialog opened during a download, its check answering after a newer progress event: the newer progress stays shown', async () => {
      gh.reply = { status: 200, json: relInstall('0.1.2') };
      gh.download = { bytes: PAYLOAD, chunk: 100000, chunkMs: 2000 }; // 0.1, 0.2, 0.3 MB 2 s apart
      await startOrtoo({ env: INST, settings: QUIET });
      await api('POST', '/api/update/check');
      const r = await post('/api/update/install', { version: '0.1.2' });
      check(r.status === 202, `Install (by the API): 202 (${r.status})`);
      await waitFor(() => evalIn('!!(state.update && state.update.progress && state.update.progress.done >= 100000)'), 5000, 'the first progress');
      // The check's answer (made now, 0.1 MB) held until the next progress event (0.2 MB) is in.
      await holdFetch('/api/update/check', 'progress', 300);
      await openUpdate();
      await waitFor(() => evalIn('window.__held === 2'), 6000, 'the check\'s answer').catch(() => null);
      await sleep(150);
      const d = await dialog();
      const shown = d.texts.find((t) => /^Downloading /.test(t)) || '';
      const want = await evalIn('(state.update.progress.done / 1048576).toFixed(1)');
      check(shown.endsWith(`${want} of 0.4 MB`) && want !== '0.1', `the newer progress shown: "${shown}" (the state: ${want} MB)`);
      await post('/api/update/cancel');
    });

    await scenario('stale-cancel', '(stage 3 review 2) the dialog opened during a download, the download cancelled in another tab before the check\'s answer is used: the newer view with [Install 0.1.2], not the old progress', async () => {
      gh.reply = { status: 200, json: relInstall('0.1.2') };
      gh.download = { bytes: PAYLOAD, chunk: 50000, chunkMs: 3000 };
      await startOrtoo({ env: INST, settings: QUIET });
      await api('POST', '/api/update/check');
      const r = await post('/api/update/install', { version: '0.1.2' });
      check(r.status === 202, `Install (by the API): 202 (${r.status})`);
      await waitFor(() => evalIn("!!(state.update && state.update.phase === 'downloading')"), 5000, 'downloading');
      await holdFetch('/api/update/check', 'phase', 300);
      await openUpdate();
      await waitFor(() => evalIn('window.__held === 3'), 6000, 'the check\'s answer').catch(() => null);
      const c = await post('/api/update/cancel');
      check(c.status === 200, `the other tab's Cancel: 200 (${c.status})`);
      await waitFor(() => evalIn('window.__held === 2'), 6000, 'the answer used').catch(() => null);
      await sleep(300);
      const d = await dialog();
      check(d.texts[0] === T_NEWER && d.buttons.includes(T_INSTALL) && !d.texts.some((t) => /^Downloading /.test(t)), `the newer view [${T_INSTALL}], no progress (${J(d.texts)} ${J(d.buttons)})`);
    });

  } catch (err) {
    out(`setup failed: ${err.stack || err.message}`);
    results.push({ name: 'setup', title: err.message, ok: false });
  } finally {
    try { ws && ws.close(); } catch { /* closed */ }
    if (edge) { const { left } = await edge.close(); if (left.length) out(`Edge processes still running: ${left.join(', ')}`); }
    await stopOrtoo();
    if (gh) await gh.close();
  }
  out('=== summary');
  for (const r of results) out(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}: ${r.title}`);
  const failed = results.filter((r) => !r.ok).length;
  out(failed ? `${failed} of ${results.length} FAILED` : `all ${results.length} passed`);
  process.exit(failed ? 1 : 0);
})();
