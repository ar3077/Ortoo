// formfill-ui-test.js - (p018 round 3, P4) Forms: the toolbar's Forms menu, a blank form in its own
// window or tab, its own Save JSON saved by Ortoo in Documents\Ortoo\Filled forms, "saved" with
// Send... and Show folder, the normal download when Ortoo's page is gone, the warning before closing
// a form with unsaved entries; fill, save, send and print for all eight forms (headless Edge).
//
//   node tools/formfill-ui-test.js [workdir] [--only a,b]
//
// One Ortoo (HTTP 3621, CDP 9621) on a fake VardeFM (9622-9624: Send File has its To field);
// Documents is a folder in the workdir (ORTOO_DOCUMENTS), Explorer a script that notes the path
// (ORTOO_EXPLORER_CMD). ORTOO_FORM_PRINTS=<folder>: each form's print as a PDF there too.
//
//   menu         Forms right after Send File; its menu: the eight forms of forms.json by name, in its
//                order (tooltip: its form, version and FORM_UPDATED), then "Forms by Oliver K6OLI.
//                Each form opens in its own window or tab." and (0.1.10 A) no link to his GitHub
//                (Help, README and the Full Guide have it); arrow keys, Esc
//   route        GET /forms/new/<file>: the form unchanged on disk, one script added before </body>;
//                no network, no form posts, sandboxed (scripts, modals, downloads, popups; not its
//                origin); an unknown file 404
//   save-api     POST /api/forms/save: written as sent in Documents\Ortoo\Filled forms; the same name
//                again " (1)" (as received files); folders taken off the name; ".json" added; not JSON, over 256 kB or not
//                from Ortoo's page refused; POST /api/forms/show-folder only for a file there
//   each-form    all eight: opens blank from the menu; typed entries warn before closing; EXERCISE
//                picked: his EXERCISE bar shows, on screen and on paper; its own Save
//                JSON: saved by Ortoo (the file as the form made it), "saved" with Send... and Show
//                folder, the form's bar says so, no warning after; Show folder; Send... opens Send
//                File with the file in it, and it is sent (queued for W6ABC, the Sent copy the same
//                bytes); Print: not blocked, the bar not printed, a PDF
//   required-blank (0.1.10 B) a blank ICS 213 keeps its red "is required" lines: Save JSON with To,
//                From and Call sign empty shows them (the viewer hides them: forms-test), and nothing
//                is saved
//   warn-close   a reload of a form with typed entries asks first (beforeunload); none untouched or
//                once saved
//   nested       a form opened by another form (ICS 214's HAvBED button) is saved by Ortoo too
//   ortoo-gone   Ortoo's page closed: the form's Save JSON is a normal download ("Saved to Downloads:
//                send it with Send File."), nothing in Filled forms; reloaded since the form opened:
//                still the tab that opened it, so Ortoo saves it
//   foreign      only windows Ortoo opened: a message from anything else is ignored, also from a
//                page a form opened out of its sandbox (Verify on Map) or a form tab gone to another
//                page (a real origin, not a form's); over 256 kB from a form is refused and the form
//                downloads instead
//   slow-save    (review) Ortoo slow to write the file (ORTOO_FORM_SAVE_DELAY_FILE: 5 s): the form
//                waits once Ortoo has it, so it is saved once, in Filled forms, and not downloaded
//   send-rules   (review) the "saved" card's Send... greyed as Send File is, with its reason
//   dyfi-offline (0.1.10 A) DYFI filled in and saved with no network: its address, earthquake, HamDB
//                and GPS helpers each end with their own offline text (GPS an error, not a hang), no
//                request leaves the PC (CDP Network)
//   (p018 fix2)
//   menu         also "Open Filled forms folder" after the forms, above the K6OLI line: the folder made
//                if it is not there, Explorer opens it; POST /api/forms/open-folder only from Ortoo
//   bar-actions  after saving, the form's own bar has Send... and Show folder: Show folder selects the
//                file in Explorer, Send... opens Ortoo's Send File with it (refused with the reason when
//                Send File is not allowed); only for the file saved from that form; nothing for a page
//                the form opened out of its sandbox; none in the bar when it went to Downloads

'use strict';

const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');
const { spawn } = require('child_process');
const { launchEdge } = require('./edge');

const REPO = path.join(__dirname, '..');
const HTTP = 3621;
const CDP = 9621;
const MODEM = 9622;
const args = process.argv.slice(2);
const onlyAt = args.indexOf('--only');
const only = onlyAt >= 0 ? args.splice(onlyAt, 2)[1].split(',') : null;
const workdir = args[0] || fs.mkdtempSync(path.join(os.tmpdir(), 'ortoo-formfill-ui-test-'));
fs.mkdirSync(workdir, { recursive: true });
const PRINTS = process.env.ORTOO_FORM_PRINTS || '';
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
const t0 = Date.now();
const out = (...p) => console.log(`[${String(((Date.now() - t0) / 1000).toFixed(1)).padStart(5)} s]`, ...p);

const results = [];
let checks;
const check = (ok, what) => { checks.push({ ok: !!ok, what }); out(`   ${ok ? 'ok  ' : 'FAIL'} ${what}`); };
async function scenario(name, title, fn) {
  if (only && !only.includes(name)) return;
  out(`--- ${name}: ${title}`);
  checks = [];
  try { await fn(); } catch (err) { check(false, `error: ${err.message}`); }
  await closeForms().catch(() => {});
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

// --------------------------------------------------------------- folders --
const dir = path.join(workdir, 'station');
const docs = path.join(workdir, 'Documents');
const FILLED = path.join(docs, 'Ortoo', 'Filled forms');
const downloads = path.join(workdir, 'Downloads');
const explorerOut = path.join(workdir, 'explorer.txt');
const saveDelayFile = path.join(workdir, 'save-delay-ms.txt');
const filled = () => (fs.existsSync(FILLED) ? fs.readdirSync(FILLED).sort() : []);
const shownInExplorer = () => (fs.existsSync(explorerOut) ? fs.readFileSync(explorerOut, 'utf8').split(/\r?\n/).filter(Boolean) : []);
const REG = JSON.parse(fs.readFileSync(path.join(REPO, 'forms', 'forms.json'), 'utf8').replace(/^\uFEFF/, '')).forms;

// The fields typed in each form (the ones its Save JSON needs, and a marker to find in the file);
// click: the choices picked (0.1.10 A: EXERCISE / REAL EVENT is required in all eight; DYFI: felt).
const EX = ['event-exercise'];
const FILL = {
  'LAXNORTHEAST_ICS213.html': { click: EX, to: ['to-name', 'Net Control'], from: ['from-name', 'Pat Test'], cs: ['callsign', 'N3LO'], subj: ['subject', 'Test'], mark: 'message-content' },
  'LAXNORTHEAST_SitRep.html': { click: EX, cs: ['callsign', 'N3LO'], inc: ['incident-name', 'Drill'], mark: 'sit-desc' },
  'LAXNORTHEAST_HAvBED.html': { click: EX, cs: ['callsign', 'N3LO'], mark: 'hospital-name' },
  'LAXNORTHEAST_EDCAPACITYPOLL.html': { click: EX, cs: ['callsign', 'N3LO'], by: ['completed-by', 'Pat Test'], mark: 'hospital-name' },
  'LAXNORTHEAST_ResourceRequest.html': { click: EX, req: ['reqName', 'Pat Test'], mark: 'incidentName' },
  'LAXNORTHEAST_ICS214.html': { click: EX, cs: ['callsign', 'N3LO'], prep: ['preparer-name', 'Pat Test'], mark: 'incident-name' },
  'LAXNORTHEAST_CheckInOut.html': { click: EX, cs: ['callsign', 'N3LO'], mark: 'incident-name' },
  'LAXNORTHEAST_DYFI.html': { click: [...EX, 'felt-yes'], addr: ['ciim_mapAddress', '100 Test Street, Pasadena'], cs: ['user_id', 'N3LO'], mark: 'comments' },
};
// His EXERCISE bar: shown (laid out) in this window?
const exerciseBar = (sid) => ev(sid, "(() => { const b = document.getElementById('exercise-banner'); return !!b && getComputedStyle(b).display !== 'none' && b.getBoundingClientRect().height > 0; })()");

// ------------------------------------------------------------------- CDP --
// One browser connection, flat sessions: Ortoo's page and each form's window.
let ws; let id = 0;
const pend = new Map();
const events = [];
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
  for (const m of ['Runtime.enable', 'Page.enable', 'Log.enable']) await send(m, {}, sid);
  return sid;
}
let P = null; let pTarget = null; // Ortoo's page
const formSessions = new Map(); // targetId → sid
async function openOrtoo() {
  const t = await send('Target.createTarget', { url: `http://127.0.0.1:${HTTP}/` });
  pTarget = t.result.targetId;
  P = await attach(pTarget);
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false }, P);
  await waitFor(() => ev(P, "typeof renderState === 'function' && serverUp === true && !!state.modem && state.modem.name.startsWith('VardeFM')"), 20000, "Ortoo's page");
  await waitFor(() => ev(P, "document.querySelectorAll('#forms-menu .mi-form').length > 0"), 10000, 'the Forms menu filled in').catch(() => {});
}
// Click a Forms menu item in Ortoo's page; resolves the new form window's session.
async function openForm(file) {
  const before = new Set((await pages()).map((t) => t.targetId));
  await ev(P, `(() => { document.getElementById('m-forms').click(); const b = [...document.querySelectorAll('#forms-menu .mi-form')].find((x) => x.dataset.file === ${JSON.stringify(file)}); b.click(); return true; })()`);
  const t = await waitFor(async () => (await pages()).find((x) => !before.has(x.targetId) && x.url.includes('/forms/new/')), 10000, `the window of ${file}`);
  const sid = await attach(t.targetId);
  formSessions.set(t.targetId, sid);
  await waitFor(() => ev(sid, "document.readyState === 'complete' && !!window.__ortooFill"), 15000, `${file} loaded`);
  return { sid, targetId: t.targetId, url: t.url };
}
async function closeForms() {
  for (const t of await pages()) {
    if (t.url.includes('/forms/new/')) await send('Target.closeTarget', { targetId: t.targetId });
  }
  formSessions.clear();
}
// Typed as the operator would (trusted input events).
async function type(sid, field, text) {
  await ev(sid, `(() => { const e = document.getElementById(${JSON.stringify(field)}); e.scrollIntoView(); e.focus(); if (e.select) e.select(); return true; })()`);
  await send('Input.insertText', { text }, sid);
  await ev(sid, `document.getElementById(${JSON.stringify(field)}).dispatchEvent(new Event('blur')), true`);
}
const clickButton = (sid, words) => ev(sid, `(() => { const b = [...document.querySelectorAll('button')].find((x) => x.textContent.includes(${JSON.stringify(words)})); if (!b) return false; b.click(); return true; })()`);
// Would closing it now ask first? (the form's beforeunload, as the browser runs it)
const warnsOnClose = (sid) => ev(sid, "(() => { const e = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(e); return e.defaultPrevented; })()");
const barText = (sid) => ev(sid, "(() => { const b = document.getElementById('ortoo-fill-bar'); return b && !b.hidden ? b.textContent.replace(/\\s+/g, ' ').trim() : ''; })()");
const notice = () => ev(P, "(() => { const n = document.getElementById('form-saved'); return n && !n.hidden ? { text: document.getElementById('fs-text').textContent.replace(/\\s+/g, ' ').trim(), send: !!document.getElementById('fs-send'), folder: !!document.getElementById('fs-folder') } : null; })()");
const consoleFor = (sid, re) => events.filter((e) => e.sessionId === sid && (e.method === 'Log.entryAdded' || e.method === 'Runtime.consoleAPICalled')
  && re.test(JSON.stringify(e.params))).length;

// --------------------------------------------------------------- servers --
let ortoo;
function startOrtoo() {
  fs.mkdirSync(path.join(dir, 'files'), { recursive: true });
  const settingsPath = path.join(dir, 'settings.json');
  fs.writeFileSync(settingsPath, JSON.stringify({
    callsign: 'N3LO', varaHost: '127.0.0.1', varaCmdPort: MODEM, varaDataPort: MODEM + 1, kissHost: '127.0.0.1', kissPort: MODEM + 2,
    httpPort: HTTP, listen: true, modem: 'auto', saveLog: false, downloadDir: path.join(dir, 'files'),
  }, null, 2));
  const fake = path.join(workdir, 'fake-explorer.js');
  fs.writeFileSync(fake, "require('fs').appendFileSync(process.env.FAKE_EXPLORER_OUT, process.argv[2] + '\\n');\n");
  const o = fs.openSync(path.join(dir, 'server.out'), 'a');
  ortoo = spawn(process.execPath, [path.join(REPO, 'server.js')], {
    env: { ...process.env, ORTOO_SETTINGS: settingsPath, ORTOO_DOCUMENTS: docs, PORT: String(HTTP), ORTOO_EXPLORER_CMD: fake, FAKE_EXPLORER_OUT: explorerOut, ORTOO_FORM_SAVE_DELAY_FILE: saveDelayFile },
    stdio: ['ignore', o, o], windowsHide: true,
  });
}
// A fake VardeFM: VERSION answered, OK to everything else; the data port idle.
function fakeModem(port) {
  const socks = [];
  const cmd = net.createServer((s) => {
    socks.push(s);
    let buf = '';
    s.on('data', (d) => {
      buf += d.toString('latin1');
      let i;
      while ((i = buf.indexOf('\r')) !== -1) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (line) s.write(line === 'VERSION' ? 'VERSION VardeFM fake-silent\r' : 'OK\r');
      }
    });
    s.on('error', () => {});
  }).listen(port, '127.0.0.1');
  const data = net.createServer((s) => { socks.push(s); s.on('error', () => {}); }).listen(port + 1, '127.0.0.1');
  return { stop: () => { socks.forEach((s) => s.destroy()); cmd.close(); data.close(); } };
}
const base = `http://127.0.0.1:${HTTP}`;
const post = async (p, body, headers = {}) => {
  const r = await fetch(`${base}${p}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
  return { status: r.status, json: await r.json().catch(() => null) };
};

// Fill one form, save it with its own Save JSON; resolves { name, text } of the saved file.
async function fillAndSave(f, sid, marker) {
  const plan = FILL[f.file];
  for (const c of plan.click || []) await ev(sid, `(() => { const e = document.getElementById(${JSON.stringify(c)}); e.scrollIntoView(); e.click(); return e.checked; })()`);
  for (const [k, v] of Object.entries(plan)) if (k !== 'mark' && k !== 'click') await type(sid, v[0], v[1]);
  await type(sid, plan.mark, marker);
  check(await ev(sid, `document.getElementById(${JSON.stringify(plan.mark)}).value === ${JSON.stringify(marker)}`), `${f.name}: typed in`);
  const n0 = filled().length;
  check(await clickButton(sid, 'Save JSON'), `${f.name}: its own Save JSON clicked`);
  const name = await waitFor(() => filled().length > n0 && filled().find((x) => fs.readFileSync(path.join(FILLED, x), 'utf8').includes(marker)), 10000, `${f.name} in Filled forms`).catch(() => null);
  return name ? { name, text: fs.readFileSync(path.join(FILLED, name), 'utf8') } : null;
}

let edge; let modem;
(async () => {
  out(`workdir ${workdir}`);
  try {
    modem = fakeModem(MODEM);
    startOrtoo();
    edge = launchEdge({ cdp: CDP, profile: path.join(workdir, 'edge') });
    const ver = await waitFor(async () => (await fetch(`http://127.0.0.1:${CDP}/json/version`)).json(), 20000, 'Edge');
    ws = new WebSocket(ver.webSocketDebuggerUrl);
    await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
    ws.onmessage = (e) => {
      const m = JSON.parse(e.data);
      if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); return; }
      events.push(m);
      // alert() from a form (e.g. a lookup that needs the internet): noted and closed
      if (m.method === 'Page.javascriptDialogOpening' && m.params.type === 'alert') send('Page.handleJavaScriptDialog', { accept: true }, m.sessionId);
    };
    fs.mkdirSync(downloads, { recursive: true });
    await send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloads, eventsEnabled: true });
    await waitFor(async () => (await fetch(`${base}/api/state`)).ok, 20000, 'Ortoo');
    await openOrtoo();

    await scenario('menu', 'the toolbar: Forms right after Send File; its menu: the eight forms, the line about them, no link to K6OLI\'s GitHub; arrow keys and Esc', async () => {
      const bar = await ev(P, "[...document.querySelector('.toolbar').children].filter((e) => e.matches('button, .menu')).map((e) => (e.matches('.menu') ? e.querySelector('button') : e).id)");
      check(bar.indexOf('m-forms') === bar.indexOf('m-sendfile') + 1, `Forms right after Send File (${bar.join(', ')})`);
      check(/^Forms/.test(await ev(P, "document.getElementById('m-forms').textContent.trim()")) && await ev(P, "document.getElementById('m-forms').getAttribute('aria-haspopup')") === 'menu', 'labelled Forms, opens a menu');
      await ev(P, "document.getElementById('m-forms').click(), true");
      const m = await ev(P, `(() => { const d = document.getElementById('forms-menu'); return { shown: !d.hidden, exp: document.getElementById('m-forms').getAttribute('aria-expanded'),
        items: [...d.querySelectorAll('.mi-form')].map((b) => [b.textContent.trim(), b.dataset.file]),
        tips: [...d.querySelectorAll('.mi-form')].map((b) => b.title),
        note: (d.querySelector('.forms-note') || {}).textContent, links: [...d.querySelectorAll('a')].map((a) => a.href), last: d.lastElementChild && d.lastElementChild.className }; })()`);
      check(m.shown && m.exp === 'true', 'the menu opens');
      check(JSON.stringify(m.items) === JSON.stringify(REG.map((f) => [f.name, f.file])) && m.items.length === 8, `the eight forms by name, in forms.json's order: ${m.items.map((x) => x[0]).join(', ')}`);
      const tipsWant = REG.map((f) => `${f.form} (${f.version}, ${f.updated}): opens blank in its own window or tab`);
      check(JSON.stringify(m.tips) === JSON.stringify(tipsWant), `each tooltip: its form, version and date (${JSON.stringify(m.tips[0])})`);
      check(m.note === 'Forms by Oliver K6OLI. Each form opens in its own window or tab.' && m.last === 'forms-note', `the line, last in the menu: "${m.note}" (last: ${m.last})`);
      check(!m.links.length, `no link in the menu (${JSON.stringify(m.links)})`);
      const fo = await ev(P, `(() => { const d = document.getElementById('forms-menu'); const b = d.querySelector('#forms-folder'); const n = d.querySelector('.forms-note'); const last = [...d.querySelectorAll('.mi-form')].pop();
        return b ? { text: b.textContent.trim(), role: b.getAttribute('role'), aboveNote: !!(b.compareDocumentPosition(n) & Node.DOCUMENT_POSITION_FOLLOWING), afterForms: !!(last.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) } : null; })()`);
      check(fo && fo.text === 'Open Filled forms folder' && fo.role === 'menuitem' && fo.aboveNote && fo.afterForms, `"Open Filled forms folder" after the forms, above the K6OLI line (${JSON.stringify(fo)})`);
      const inside = await ev(P, "(() => { const r = document.getElementById('forms-menu').getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight; })()");
      check(inside, 'inside the window');
      await ev(P, "document.querySelector('#forms-menu .mi-form').focus(), true");
      await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'ArrowDown', code: 'ArrowDown', windowsVirtualKeyCode: 40 }, P);
      check(await ev(P, "document.activeElement === document.querySelectorAll('#forms-menu .mi-form')[1]"), 'Down: the next form');
      await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }, P);
      check(await ev(P, "document.getElementById('forms-menu').hidden && document.activeElement.id === 'm-forms'"), 'Esc closes it, back on Forms');
      await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'ArrowDown', code: 'ArrowDown', windowsVirtualKeyCode: 40 }, P);
      check(await ev(P, "!document.getElementById('forms-menu').hidden && document.activeElement === document.querySelector('#forms-menu .mi-form')"), 'Down on Forms: opens it, on the first form');
      await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }, P);
      await ev(P, "document.getElementById('m-forms').click(), true");
      await ev(P, "document.querySelector('.chat-head').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })), true");
      check(await ev(P, "document.getElementById('forms-menu').hidden"), 'a click elsewhere closes it');
      // (fix2) Open Filled forms folder: made if it is not there, opened in Explorer
      check(!fs.existsSync(FILLED), 'no Filled forms folder yet');
      await ev(P, "(() => { document.getElementById('m-forms').click(); document.getElementById('forms-folder').click(); return true; })()");
      check(await becomes(() => fs.existsSync(FILLED) && fs.statSync(FILLED).isDirectory(), 5000), 'Open Filled forms folder: Documents\\Ortoo\\Filled forms made');
      check(await becomes(() => shownInExplorer().includes(FILLED), 5000), `Explorer asked to open it (${JSON.stringify(shownInExplorer())})`);
      check(await ev(P, "document.getElementById('forms-menu').hidden"), 'the menu closes');
      let r = await post('/api/forms/open-folder', {});
      check(r.status === 200, `POST /api/forms/open-folder (${r.status})`);
      for (const origin of ['null', 'http://example.com']) {
        r = await post('/api/forms/open-folder', {}, { Origin: origin });
        check(r.status === 403, `open-folder from Origin ${origin}: refused (${r.status})`);
      }
    });

    await scenario('route', 'GET /forms/new/<file>: the form as on disk plus one script; no network, no posts, sandboxed; unknown 404', async () => {
      for (const f of REG) {
        const r = await fetch(`${base}/forms/new/${encodeURIComponent(f.file)}?form=${encodeURIComponent(f.form)}`);
        const html = await r.text();
        const csp = r.headers.get('content-security-policy') || '';
        const disk = fs.readFileSync(path.join(REPO, 'forms', f.file), 'utf8');
        const scripts = html.match(/<script>\n\/\/ form-fill\.js[\s\S]*?<\/script>\n/g) || [];
        check(r.status === 200 && scripts.length === 1 && html.replace(scripts[0], '') === disk, `${f.name}: the form unchanged, one script added (${r.status}, ${scripts.length})`);
        check(html.indexOf(scripts[0]) === disk.search(/<\/body>/i), `${f.name}: the script just before </body>`);
        const want = ["connect-src 'none'", "form-action 'none'", "default-src 'none'", 'sandbox allow-scripts allow-modals allow-downloads allow-popups allow-popups-to-escape-sandbox'];
        check(want.every((w) => csp.includes(w)) && !/allow-same-origin/.test(csp), `${f.name}: CSP ${csp.includes('sandbox') ? 'sandboxed, no network' : csp}`);
      }
      for (const bad of ['nope.html', '..%2Fserver.js', 'forms.json', '%2e%2e%2fsettings.json']) {
        const r = await fetch(`${base}/forms/new/${bad}`);
        check(r.status === 404, `${bad}: 404 (${r.status})`);
      }
    });

    await scenario('save-api', 'POST /api/forms/save and /api/forms/show-folder: where, what, which names; refused when not JSON, too big or not from Ortoo', async () => {
      const text = `${JSON.stringify({ form: 'ICS 213 General Message', made: 'formfill-test', n: 1 }, null, 2)}`;
      let r = await post('/api/forms/save', { name: 'api_test_ICS213.json', text });
      check(r.status === 200 && r.json.name === 'api_test_ICS213.json', `saved (${r.status} ${JSON.stringify(r.json)})`);
      check(fs.existsSync(path.join(FILLED, 'api_test_ICS213.json')) && fs.readFileSync(path.join(FILLED, 'api_test_ICS213.json'), 'utf8') === text, 'in Documents\\Ortoo\\Filled forms, as sent');
      check(r.json.path === path.join(FILLED, 'api_test_ICS213.json'), `its path given (${r.json.path})`);
      r = await post('/api/forms/save', { name: 'api_test_ICS213.json', text: '{"n":2}' });
      check(r.status === 200 && r.json.name === 'api_test_ICS213 (1).json' && fs.readFileSync(path.join(FILLED, 'api_test_ICS213.json'), 'utf8') === text, `the same name again: "${r.json && r.json.name}" (as received files), the first kept`);
      r = await post('/api/forms/save', { name: '..\\..\\evil.json', text: '{}' });
      check(r.status === 200 && r.json.name === 'evil.json' && fs.existsSync(path.join(FILLED, 'evil.json')) && !fs.existsSync(path.join(docs, 'evil.json')), `folders taken off the name: "${r.json && r.json.name}"`);
      r = await post('/api/forms/save', { name: 'no extension', text: '{}' });
      check(r.status === 200 && r.json.name === 'no extension.json', `".json" added: "${r.json && r.json.name}"`);
      r = await post('/api/forms/save', { name: 'bad.json', text: '{not json' });
      check(r.status === 400 && !fs.existsSync(path.join(FILLED, 'bad.json')), `not JSON: refused (${r.status} ${r.json && r.json.error})`);
      r = await post('/api/forms/save', { name: 'big.json', text: JSON.stringify({ a: 'x'.repeat(262144) }) });
      check(r.status === 400 && !fs.existsSync(path.join(FILLED, 'big.json')), `over 256 kB: refused (${r.status} ${r.json && r.json.error})`);
      r = await post('/api/forms/save', { name: 'none.json' });
      check(r.status === 400, `no text: refused (${r.status})`);
      for (const origin of ['null', 'http://example.com']) {
        r = await post('/api/forms/save', { name: 'from-elsewhere.json', text: '{}' }, { Origin: origin });
        check(r.status === 403 && !fs.existsSync(path.join(FILLED, 'from-elsewhere.json')), `Origin ${origin}: refused (${r.status})`);
      }
      r = await post('/api/forms/show-folder', { name: 'api_test_ICS213.json' });
      check(r.status === 200, `show-folder (${r.status})`);
      check(await becomes(() => shownInExplorer().includes(path.join(FILLED, 'api_test_ICS213.json')), 5000), 'Explorer asked to show that file');
      for (const bad of ['nope.json', '..\\settings.json', '', '..', '.']) {
        r = await post('/api/forms/show-folder', { name: bad });
        check(r.status === 404, `show-folder "${bad}": 404 (${r.status})`);
      }
    });

    for (const f of REG) {
      await scenario('each-form', `${f.name}: opens blank; warns while not saved; Save JSON saved by Ortoo; "saved" with Send... and Show folder; Show folder; Send... sends it; Print`, async () => {
        const { sid, url } = await openForm(f.file);
        check(await ev(P, "document.getElementById('forms-menu').hidden"), `${f.name} picked: the menu closes`);
        check(url.endsWith(`/forms/new/${encodeURIComponent(f.file)}?form=${encodeURIComponent(f.form)}`) || url.endsWith(`/forms/new/${f.file}?form=${encodeURIComponent(f.form)}`), `${f.name}: its own window or tab (${url.replace(base, '')})`);
        check(!(await warnsOnClose(sid)), `${f.name}: untouched, no warning`);
        const marker = `formfill ${f.token} ${Date.now().toString(36)}`;
        const plan = FILL[f.file];
        await type(sid, plan.mark, marker);
        check(await warnsOnClose(sid), `${f.name}: an entry typed: a warning before closing`);
        const saved = await fillAndSave(f, sid, marker);
        check(!!saved, `${f.name}: saved by Ortoo in Filled forms: ${saved && saved.name}`);
        if (!saved) return;
        const screenBar = await exerciseBar(sid);
        let json = null; try { json = JSON.parse(saved.text); } catch { /* checked below */ }
        // DYFI's JSON has no "form" (USGS's keys): its form_version names it (forms.json formVersion)
        check(json && (f.formVersion ? json.form === undefined && String(json.form_version).startsWith(f.formVersion) : json.form === f.form),
          `${f.name}: the file as the form made it ("form": ${json && JSON.stringify(json.form)}${f.formVersion ? `, "form_version": ${json && JSON.stringify(json.form_version)}` : ''})`);
        check(json && /^exercise$/i.test(json.eventType || ''), `${f.name}: EXERCISE in the file ("eventType": ${json && JSON.stringify(json.eventType)})`);
        check(/\.json$/.test(saved.name) && saved.name.includes(f.token === 'EDC' ? 'EDC' : f.token), `${f.name}: the form's own file name (${saved.name})`);
        const n = await waitFor(notice, 5000, 'the notice').catch(() => null);
        check(n && n.text === `${f.name} saved: ${saved.name}` && n.send && n.folder, `Ortoo: ${JSON.stringify(n)}`);
        const tip = await ev(P, "document.getElementById('fs-text').title");
        check(tip === path.join(FILLED, saved.name), `its tooltip: where it is (${tip})`);
        const bar = await waitFor(() => barText(sid), 5000, 'the bar').catch(() => '');
        check(bar.startsWith('Saved in Ortoo:') && bar.includes(saved.name), `the form's bar: "${bar}"`);
        check(!(await warnsOnClose(sid)), `${f.name}: saved, no warning`);
        check(!fs.readdirSync(downloads).some((x) => x.includes(marker)) && !fs.readdirSync(downloads).includes(saved.name), 'no download as well');
        // Show folder
        await ev(P, "document.getElementById('fs-folder').click(), true");
        check(await becomes(() => shownInExplorer().includes(path.join(FILLED, saved.name)), 5000), 'Show folder: Explorer with the file selected');
        // Send...
        await ev(P, "document.getElementById('fs-send').click(), true");
        const sf = await waitFor(() => ev(P, "(() => { const f = document.getElementById('sf-file').files[0]; return document.getElementById('dlg-sendfile').open && f ? { name: f.name, size: f.size, send: !document.getElementById('sf-send').disabled, to: !document.getElementById('sf-route').hidden } : null; })()"), 5000, 'Send File').catch(() => null);
        check(sf && sf.name === saved.name && sf.size === Buffer.byteLength(saved.text) && sf.send && sf.to, `Send...: Send File with the file in it ${JSON.stringify(sf)}`);
        const bytes = await ev(P, "document.getElementById('sf-file').files[0].text()");
        check(bytes === saved.text, 'the same bytes as the saved file');
        const r0 = await ev(P, 'deliveries.size');
        await ev(P, "(() => { document.getElementById('sf-to').value = 'W6ABC'; document.getElementById('sf-to').dispatchEvent(new Event('input')); document.getElementById('sf-send').click(); return true; })()");
        const row = await waitFor(() => ev(P, `[...deliveries.values()].find((d) => d.dir === 'tx' && d.name === ${JSON.stringify(saved.name)} && d.peer === 'W6ABC')`), 10000, 'the Deliveries row').catch(() => null);
        check(row && /^(Queued for W6ABC|Calling W6ABC)/.test(row.text), `sent: Deliveries "${row && row.text}" (${r0} rows before)`);
        check(row && row.path && fs.readFileSync(row.path, 'utf8') === saved.text, 'the Sent copy: the same bytes');
        check(!(await ev(P, "document.getElementById('dlg-sendfile').open")), 'Send File closed');
        if (row) await post('/api/relay/cancel', { id: row.id });
        // Print: how it prints (print media, a PDF), then its own Print Form
        await send('Emulation.setEmulatedMedia', { media: 'print' }, sid);
        const pm = await ev(sid, `(() => { const b = document.getElementById('ortoo-fill-bar'); const m = document.getElementById(${JSON.stringify(plan.mark)}); return { bar: !b || getComputedStyle(b).display === 'none', mark: m.value === ${JSON.stringify(marker)} && m.getClientRects().length > 0 }; })()`);
        const paperBar = await exerciseBar(sid);
        await send('Emulation.setEmulatedMedia', { media: '' }, sid);
        check(pm.bar && pm.mark, `${f.name}: printed with the entry, without Ortoo's bar ${JSON.stringify(pm)}`);
        check(screenBar && paperBar, `${f.name}: EXERCISE picked: his EXERCISE bar on screen (${screenBar}) and on paper (${paperBar})`);
        const pdf = await send('Page.printToPDF', { printBackground: true }, sid);
        const buf = Buffer.from((pdf.result && pdf.result.data) || '', 'base64');
        check(buf.length > 20000 && buf.subarray(0, 5).toString() === '%PDF-', `${f.name}: a PDF of ${buf.length} bytes${pdf.error ? ` (${pdf.error.message})` : ''}`);
        fs.mkdirSync(path.join(workdir, 'prints'), { recursive: true });
        fs.writeFileSync(path.join(workdir, 'prints', `${f.token}.pdf`), buf);
        if (PRINTS) { fs.mkdirSync(PRINTS, { recursive: true }); fs.writeFileSync(path.join(PRINTS, `print-${f.token}.pdf`), buf); }
        const p0 = consoleFor(sid, /print/i);
        check(await clickButton(sid, 'Print Form'), `${f.name}: its Print Form clicked`);
        await sleep(300);
        check(consoleFor(sid, /print/i) === p0, `${f.name}: print not blocked (no console line about print)`);
        // headless Edge keeps the print job open: a second print is refused while it runs
        const again = await send('Page.printToPDF', {}, sid);
        check(!!again.error && /already being printed/.test(again.error.message), `${f.name}: Print Form started printing (${again.error ? again.error.message : 'no print running'})`);
        await ev(P, "document.getElementById('fs-close').click(), true");
        check(!(await notice()), '× closes the notice');
      });
    }

    // (0.1.10 B item 3) the viewer hides every .error-msg; a blank form keeps them.
    await scenario('required-blank', 'a blank ICS 213 keeps its red "is required" lines: Save JSON with nothing filled in shows them', async () => {
      const ics = REG.find((f) => f.token === 'ICS213');
      const { sid } = await openForm(ics.file);
      const n0 = filled().length;
      check(await clickButton(sid, 'Save JSON'), 'its own Save JSON clicked, nothing filled in');
      const shown = await waitFor(async () => { const s = await ev(sid, "[...document.querySelectorAll('.error-msg')].filter((e) => !!(e.offsetParent || e.getClientRects().length)).map((e) => e.id)"); return s.length ? s : null; }, 3000, 'a red line').catch(() => []);
      check(['to-error', 'from-error', 'callsign-error'].every((x) => shown.includes(x)), `the red lines shown: ${shown.join(', ') || 'none'}`);
      await sleep(500);
      check(filled().length === n0, 'nothing saved');
      await closeForms();
    });

    await scenario('warn-close', 'a reload with typed entries asks first; untouched or saved, it does not', async () => {
      const ics = REG.find((f) => f.token === 'ICS213');
      const dialogs = (sid, n0) => events.slice(n0).filter((e) => e.sessionId === sid && e.method === 'Page.javascriptDialogOpening' && e.params.type === 'beforeunload');
      let { sid } = await openForm(ics.file);
      // the form's own scripts filling a field (not typed): not an entry
      await ev(sid, "(() => { const e = document.getElementById('subject'); e.value = 'by script'; e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true })); return true; })()");
      let n0 = events.length;
      send('Page.reload', {}, sid);
      await sleep(1500);
      check(dialogs(sid, n0).length === 0, 'untouched (a field filled by the form\'s own script): reloads without asking');
      await waitFor(() => ev(sid, "document.readyState === 'complete' && !!window.__ortooFill"), 10000, 'reloaded');
      await type(sid, 'subject', 'keep me');
      n0 = events.length;
      send('Page.reload', {}, sid);
      const d = await waitFor(() => dialogs(sid, n0)[0], 5000, 'the question').catch(() => null);
      check(!!d, 'an entry typed: the browser asks before leaving');
      if (d) await send('Page.handleJavaScriptDialog', { accept: false }, sid);
      check(await becomes(() => ev(sid, "document.getElementById('subject').value === 'keep me'"), 3000), 'Stay: the entry is still there');
      await closeForms();
      ({ sid } = await openForm(ics.file));
      const saved = await fillAndSave(ics, sid, `warn ${Date.now().toString(36)}`);
      check(!!saved, `saved (${saved && saved.name})`);
      n0 = events.length;
      send('Page.reload', {}, sid);
      await sleep(1500);
      check(dialogs(sid, n0).length === 0, 'once saved: reloads without asking');
    });

    await scenario('nested', "a form opened by a form (ICS 214's HAvBED button) is saved by Ortoo too", async () => {
      const ics214 = REG.find((f) => f.token === 'ICS214');
      const hav = REG.find((f) => f.token === 'HAvBED');
      const { sid } = await openForm(ics214.file);
      const before = new Set((await pages()).map((t) => t.targetId));
      await ev(sid, "(() => { const b = [...document.querySelectorAll('button')].find((x) => x.textContent.trim() === 'HAvBED'); b.click(); return true; })()");
      const t = await waitFor(async () => (await pages()).find((x) => !before.has(x.targetId) && x.url.includes(`/forms/new/${hav.file}`)), 10000, 'the HAvBED window').catch(() => null);
      check(!!t, `HAvBED opened by ICS 214: ${t && t.url.replace(base, '')}`);
      if (!t) return;
      const kid = await attach(t.targetId);
      await waitFor(() => ev(kid, "document.readyState === 'complete' && !!window.__ortooFill"), 15000, 'HAvBED loaded');
      const saved = await fillAndSave(hav, kid, `nested ${Date.now().toString(36)}`);
      check(!!saved, `saved by Ortoo: ${saved && saved.name}`);
      const n = await waitFor(notice, 5000, 'the notice').catch(() => null);
      check(n && saved && n.text === `HAvBED saved: ${saved.name}`, `Ortoo: ${JSON.stringify(n)}`);
    });

    await scenario('ortoo-gone', "Ortoo's page closed: Save JSON is a normal download, nothing in Filled forms; reloaded since the form opened: Ortoo saves it", async () => {
      const sit = REG.find((f) => f.token === 'SitRep');
      for (const how of ['reloaded', 'closed']) {
        const { sid } = await openForm(sit.file);
        if (how === 'reloaded') {
          await send('Page.reload', {}, P);
          await waitFor(() => ev(P, "typeof renderState === 'function' && serverUp === true"), 20000, "Ortoo's page again");
        } else {
          await send('Target.closeTarget', { targetId: pTarget });
          await sleep(500);
        }
        const marker = `gone ${how} ${Date.now().toString(36)}`;
        if (how === 'reloaded') {
          const saved = await fillAndSave(sit, sid, marker);
          check(!!saved, `Ortoo reloaded: still the tab that opened the form, so Ortoo saves it (${saved && saved.name})`);
          const n = await waitFor(notice, 5000, 'the notice').catch(() => null);
          check(n && saved && n.text === `SitRep saved: ${saved.name}`, `the reloaded page: ${JSON.stringify(n)}`);
          check(!fs.readdirSync(downloads).some((x) => fs.readFileSync(path.join(downloads, x), 'utf8').includes(marker)), 'no download');
          await closeForms();
          continue;
        }
        const f0 = filled().length;
        await ev(sid, "document.getElementById('event-exercise').click(), true"); // (0.1.10 A) required
        await type(sid, 'callsign', 'N3LO');
        await type(sid, 'sit-desc', marker);
        const d0 = fs.readdirSync(downloads).length;
        check(await clickButton(sid, 'Save JSON'), `Ortoo ${how}: Save JSON clicked`);
        const dl = await waitFor(() => fs.readdirSync(downloads).length > d0 && fs.readdirSync(downloads).find((x) => /\.json$/.test(x) && fs.readFileSync(path.join(downloads, x), 'utf8').includes(marker)), 10000, 'the download').catch(() => null);
        check(!!dl, `Ortoo ${how}: downloaded as ${dl}`);
        check(filled().length === f0, `Ortoo ${how}: nothing in Filled forms`);
        const bar = await waitFor(() => barText(sid), 5000, 'the bar').catch(() => '');
        check(bar === 'Saved to Downloads: send it with Send File.', `the form's bar: "${bar}"`);
        check((await ev(sid, "document.querySelectorAll('#ortoo-fill-bar button').length")) === 1, "no Send... or Show folder in it (only ×): Ortoo's window is gone");
        check(!(await warnsOnClose(sid)), 'downloaded: no warning');
        // a second save downloads too: at once, in the click (a late one is refused as automatic). The
        // same file name: the test browser writes over the first, so look for the new entry in it
        const marker2 = `${marker} again`;
        await type(sid, 'sit-desc', marker2);
        check(await clickButton(sid, 'Save JSON'), `Ortoo ${how}: Save JSON clicked again`);
        const dl2 = await waitFor(() => fs.readdirSync(downloads).find((x) => /\.json$/.test(x) && fs.readFileSync(path.join(downloads, x), 'utf8').includes(marker2)), 10000, 'the second download').catch(() => null);
        check(!!dl2, `Ortoo ${how}: the second save downloaded too (${dl2})`);
        await closeForms();
      }
      await openOrtoo();
    });

    await scenario('foreign', 'only windows Ortoo opened: other messages ignored; over 256 kB refused, the form downloads instead', async () => {
      const f0 = filled().length;
      await ev(P, "window.postMessage({ type: 'ortoo-form-save', id: 'x1', name: 'self.json', text: '{}' }, '*'), true");
      // a form window Ortoo did not open (no opener): its own download
      const t = await send('Target.createTarget', { url: `${base}/forms/new/${REG[0].file}` });
      const sid = await attach(t.result.targetId);
      await waitFor(() => ev(sid, "document.readyState === 'complete' && !!window.__ortooFill"), 15000, 'loaded');
      check(await ev(sid, '!window.opener'), 'a form window with no opener');
      await sleep(1000);
      check(filled().length === f0 && !(await notice()), 'a message from Ortoo\'s own page: ignored');
      // over 256 kB from a form Ortoo opened
      const ics = REG.find((f) => f.token === 'ICS213');
      const w = await openForm(ics.file);
      const reply = await ev(w.sid, `new Promise((res) => {
        addEventListener('message', (e) => { if (e.data && e.data.id === 'big1') res(e.data); });
        opener.postMessage({ type: 'ortoo-form-save', id: 'big1', name: 'big.json', text: JSON.stringify({ a: 'x'.repeat(270000) }) }, location.origin);
        setTimeout(() => res(null), 4000);
      })`);
      check(reply && reply.ok === false && /256 kB/.test(reply.error || ''), `refused: ${JSON.stringify(reply)}`);
      check(filled().length === f0 && !filled().includes('big.json'), 'nothing written');
      // a page the form opened out of its sandbox (as Verify on Map opens OpenStreetMap): a real
      // origin, the form its opener, Ortoo up the chain; it may go to any site
      const before = new Set((await pages()).map((x) => x.targetId));
      await ev(w.sid, `window.open(${JSON.stringify(`${base}/api/state`)}, '_blank'), true`);
      const pt = await waitFor(async () => (await pages()).find((x) => !before.has(x.targetId) && x.url.includes('/api/state')), 10000, 'the page the form opened').catch(() => null);
      check(!!pt, 'the form opened a page out of its sandbox');
      if (pt) {
        const ps = await attach(pt.targetId);
        await waitFor(() => ev(ps, "document.readyState === 'complete'"), 10000, 'it loaded');
        const esc = await ev(ps, `(() => { try { return { origin: location.origin, chain: !!(opener && opener.opener) }; } catch (e) { return { err: e.message }; } })()`);
        check(esc.origin === base && esc.chain, `a real origin with the form, then Ortoo, up its openers ${JSON.stringify(esc)}`);
        const ans = await ev(ps, `new Promise((res) => {
          addEventListener('message', (e) => { if (e.data && e.data.id === 'esc1') res(e.data); });
          opener.opener.postMessage({ type: 'ortoo-form-save', id: 'esc1', name: 'ICS213_fake_N3LO.json', text: '{"form":"ICS 213 General Message","fake":true}', file: 'LAXNORTHEAST_ICS213.html' }, '*');
          setTimeout(() => res(null), 2500);
        })`);
        check(ans === null, `no answer to it (${JSON.stringify(ans)})`);
        check(filled().length === f0 && !filled().some((x) => x.includes('fake')) && !(await notice()), 'nothing written, no "saved"');
      }
      await closeForms();
    });

    await scenario('slow-save', 'Ortoo slow to write (5 s): the form waits once Ortoo has it; saved once, in Filled forms, no download', async () => {
      const ics = REG.find((f) => f.token === 'ICS213');
      fs.writeFileSync(saveDelayFile, '5000');
      try {
        const { sid } = await openForm(ics.file);
        const marker = `slow ${Date.now().toString(36)}`;
        const saved = await fillAndSave(ics, sid, marker);
        check(!!saved, `saved by Ortoo: ${saved && saved.name}`);
        await sleep(1500);
        const bar = await barText(sid);
        check(bar.startsWith('Saved in Ortoo:'), `the form's bar: "${bar}"`);
        check(!fs.readdirSync(downloads).some((x) => fs.readFileSync(path.join(downloads, x), 'utf8').includes(marker)), 'not downloaded as well');
        check(filled().filter((x) => fs.readFileSync(path.join(FILLED, x), 'utf8').includes(marker)).length === 1, 'one copy in Filled forms');
      } finally {
        fs.rmSync(saveDelayFile, { force: true });
        await closeForms();
      }
    });

    await scenario('bar-actions', "(fix2) after saving, the form's own bar has Send... and Show folder; only for the file saved from that form; Send... as Send File allows", async () => {
      const ics = REG.find((f) => f.token === 'ICS213');
      const { sid } = await openForm(ics.file);
      const saved = await fillAndSave(ics, sid, `bar ${Date.now().toString(36)}`);
      check(!!saved, `saved: ${saved && saved.name}`);
      if (!saved) { await closeForms(); return; }
      await waitFor(() => barText(sid), 5000, 'the bar').catch(() => '');
      const btns = await ev(sid, "[...document.querySelectorAll('#ortoo-fill-bar button')].map((b) => b.textContent.trim() || b.getAttribute('aria-label'))");
      check(JSON.stringify(btns) === JSON.stringify(['Send...', 'Show folder', 'Close']), `the bar's buttons: ${JSON.stringify(btns)}`);
      // Show folder: Explorer with that file selected
      const e0 = shownInExplorer().length;
      check(await clickButton(sid, 'Show folder'), 'Show folder clicked in the form');
      check(await becomes(() => shownInExplorer().slice(e0).includes(path.join(FILLED, saved.name)), 5000), `Explorer with the file selected (${JSON.stringify(shownInExplorer().slice(e0))})`);
      // Send...: Ortoo's Send File with the file in it
      check(await clickButton(sid, 'Send...'), 'Send... clicked in the form');
      const sf = await waitFor(() => ev(P, "(() => { const f = document.getElementById('sf-file').files[0]; return document.getElementById('dlg-sendfile').open && f ? { name: f.name, size: f.size } : null; })()"), 5000, 'Send File').catch(() => null);
      check(sf && sf.name === saved.name && sf.size === Buffer.byteLength(saved.text), `Ortoo: Send File with the file in it ${JSON.stringify(sf)}`);
      check(sf && (await ev(P, "document.getElementById('sf-file').files[0].text()")) === saved.text, 'the same bytes as the saved file');
      const said = await waitFor(async () => { const t = await barText(sid); return /^Send File is open/.test(t) ? t : null; }, 3000, 'the bar').catch(() => barText(sid));
      check(/^Send File is open in Ortoo's window with /.test(said) && said.includes(saved.name), `the form's bar: "${said}"`);
      await ev(P, "document.getElementById('dlg-sendfile').close(), true");
      // Send File not allowed now (a ping): nothing opens, the bar says why
      await ev(P, "(() => { window.__keep = state; state = { ...state, ping: { target: 'K1PER' } }; renderState(); return true; })()");
      check(await clickButton(sid, 'Send...'), 'Send... clicked during a ping');
      const why = await waitFor(async () => { const t = await barText(sid); return /K1PER/.test(t) ? t : null; }, 3000, 'the reason').catch(() => barText(sid));
      check(/Not while pinging K1PER/.test(why) && !(await ev(P, "document.getElementById('dlg-sendfile').open")), `refused: Send File not opened; the bar: "${why}"`);
      await ev(P, '(() => { state = window.__keep; renderState(); return true; })()');
      // only the file saved from this form: another file in Filled forms is refused
      fs.writeFileSync(path.join(FILLED, 'someone_else.json'), '{}');
      const other = await ev(sid, `new Promise((res) => {
        addEventListener('message', (e) => { if (e.data && e.data.id === 'act1') res(e.data); });
        opener.postMessage({ type: 'ortoo-form-action', id: 'act1', action: 'folder', name: 'someone_else.json' }, location.origin);
        setTimeout(() => res(null), 2000);
      })`);
      await sleep(500);
      check(!(other && other.ok) && !shownInExplorer().includes(path.join(FILLED, 'someone_else.json')), `another file's name: refused, nothing shown (${JSON.stringify(other)})`);
      // a page the form opened out of its sandbox: no answer, nothing done
      const before = new Set((await pages()).map((x) => x.targetId));
      await ev(sid, `window.open(${JSON.stringify(`${base}/api/state`)}, '_blank'), true`);
      const pt = await waitFor(async () => (await pages()).find((x) => !before.has(x.targetId) && x.url.includes('/api/state')), 10000, 'the page the form opened').catch(() => null);
      check(!!pt, 'the form opened a page out of its sandbox');
      if (pt) {
        const ps = await attach(pt.targetId);
        await waitFor(() => ev(ps, "document.readyState === 'complete'"), 10000, 'it loaded');
        const e1 = shownInExplorer().length;
        const ans = await ev(ps, `new Promise((res) => {
          addEventListener('message', (e) => { if (e.data && e.data.id === 'act2') res(e.data); });
          opener.opener.postMessage({ type: 'ortoo-form-action', id: 'act2', action: 'folder', name: ${JSON.stringify(saved.name)} }, '*');
          setTimeout(() => res(null), 2000);
        })`);
        await sleep(500);
        check(ans === null && shownInExplorer().length === e1, `no answer, nothing shown (${JSON.stringify(ans)})`);
        await send('Target.closeTarget', { targetId: pt.targetId });
      }
      fs.rmSync(path.join(FILLED, 'someone_else.json'), { force: true });
      await closeForms();
    });

    await scenario('send-rules', 'the "saved" card\'s Send...: greyed as Send File is, with its reason', async () => {
      const r = await ev(P, `(() => {
        showFormSaved('ICS 213', 'x.json', '{}', '');
        const keep = state;
        const read = () => ({ dis: document.getElementById('fs-send').disabled, tip: document.getElementById('fs-send').title, tb: document.getElementById('m-sendfile').disabled, tbTip: document.getElementById('m-sendfile').title });
        state = { ...keep, ping: { target: 'K1PER' } }; renderState();
        const ping = read();
        state = keep; renderState();
        const back = read();
        document.getElementById('fs-close').click();
        return { ping, back };
      })()`);
      check(r.ping.tb && r.ping.dis && r.ping.tip === r.ping.tbTip && /pinging K1PER/.test(r.ping.tip), `while pinging: greyed, "${r.ping.tip}"`);
      check(!r.back.tb && !r.back.dis, `after: Send... again (${JSON.stringify(r.back)})`);
    });

    // (0.1.10 A) DYFI without the internet: its four helpers fail politely, nothing leaves the PC.
    await scenario('dyfi-offline', 'DYFI filled in with no network: its address, earthquake, HamDB and GPS helpers end with their offline texts; no request leaves the PC; saved', async () => {
      const dyfi = REG.find((f) => f.token === 'DYFI');
      const { sid } = await openForm(dyfi.file);
      await send('Network.enable', {}, sid);
      const n0 = events.length;
      const status = (id) => ev(sid, `(() => { const e = document.getElementById(${JSON.stringify(id)}); return e ? e.textContent.trim() : null; })()`);
      await type(sid, 'ciim_mapAddress', '100 Test Street, Pasadena');
      await ev(sid, "document.getElementById('btn-geocode').click(), true");
      const geo = await waitFor(async () => { const t = await status('loc-lookup-status'); return t && !/Looking up/.test(t) && t; }, 10000, 'the address lookup').catch(() => null);
      check(geo === 'Offline or geocoding service unavailable. Enter coordinates manually or use Hospital Quick Select.', `address lookup: "${geo}"`);
      await ev(sid, "document.getElementById('btn-quake-lookup').click(), true");
      const quake = await waitFor(async () => { const t = await status('quake-lookup-status'); return t && !/Querying/.test(t) && t; }, 10000, 'the earthquake lookup').catch(() => null);
      check(quake === 'Offline or USGS API unreachable. You may enter an Event ID manually or leave it blank.', `earthquake lookup: "${quake}"`);
      await type(sid, 'user_id', 'N3LO');
      await ev(sid, "document.getElementById('btn-hamdb').click(), true");
      const ham = await waitFor(async () => { const t = await status('hamdb-hint'); return t && /HamDB/.test(t) && t; }, 10000, 'the HamDB lookup').catch(() => null);
      check(ham === 'Error connecting to HamDB.', `HamDB: "${ham}"`);
      await ev(sid, "document.getElementById('btn-gps').click(), true");
      const gps = await waitFor(async () => { const t = await status('loc-lookup-status'); return t && !/Requesting/.test(t) && t !== geo && t; }, 12000, 'GPS').catch(() => null);
      check(!!gps && /^(GPS error: |Geolocation is not supported)/.test(gps), `GPS: an error, not a hang ("${gps}")`);
      await sleep(500);
      const reqs = events.slice(n0).filter((e) => e.sessionId === sid && e.method === 'Network.requestWillBeSent').map((e) => ({ id: e.params.requestId, url: e.params.request.url }));
      const outside = reqs.filter((r) => !/^(http:\/\/127\.0\.0\.1[:/]|data:|blob:|about:)/.test(r.url));
      const answered = new Set(events.slice(n0).filter((e) => e.sessionId === sid && e.method === 'Network.responseReceived').map((e) => e.params.requestId));
      const failed = new Map(events.slice(n0).filter((e) => e.sessionId === sid && e.method === 'Network.loadingFailed').map((e) => [e.params.requestId, e.params.blockedReason || e.params.errorText]));
      const got = outside.filter((r) => answered.has(r.id) || !failed.has(r.id));
      // CSP stops them before the network (so none may show above): the browser logs each refusal
      const refused = ['nominatim.openstreetmap.org', 'earthquake.usgs.gov', 'api.hamdb.org']
        .map((h) => [h, events.slice(n0).filter((e) => e.sessionId === sid && e.method === 'Log.entryAdded' && /Refused to connect/i.test(e.params.entry.text) && e.params.entry.text.includes(h)).length]);
      check(refused.every(([, n]) => n > 0), `the browser refused each lookup's host (Content-Security-Policy): ${refused.map(([h, n]) => `${h} ${n}`).join(', ')}`);
      check(!got.length, `no request left the PC: ${outside.length} tried, each blocked (${outside.map((r) => `${new URL(r.url).host} ${failed.get(r.id)}`).join('; ') || 'none tried'})${got.length ? `; NOT blocked: ${got.map((r) => r.url).join(', ')}` : ''}`);
      const marker = `formfill DYFI offline ${Date.now().toString(36)}`;
      const saved = await fillAndSave(dyfi, sid, marker);
      let json = null; try { json = JSON.parse(saved.text); } catch { /* below */ }
      check(json && json.ciim_mapAddress === '100 Test Street, Pasadena' && json.fldSituation_felt === '1' && json.user_id === 'N3LO' && json.comments === marker,
        `saved without any lookup: ${saved && saved.name} (address, felt, call sign, comments as typed)`);
      await closeForms();
    });
  } catch (err) {
    out(`error: ${err.stack || err.message}`);
  } finally {
    if (edge) {
      const { started, left } = await edge.close();
      out(`Edge: ${started.length} started, ${left.length} left`);
    }
    if (ortoo) { const p = ortoo; const gone = new Promise((res) => p.once('exit', res)); p.kill(); await gone; }
    if (modem) modem.stop();
  }
  out('');
  for (const s of results) out(`${s.ok ? 'PASS' : 'FAIL'}  ${s.name}: ${s.title}`);
  const pass = results.filter((s) => s.ok).length;
  out(`${pass}/${results.length} scenarios passed`);
  process.exit(results.length && pass === results.length ? 0 : 1);
})();
