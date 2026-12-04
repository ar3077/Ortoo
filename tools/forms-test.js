// forms-test.js — the forms viewer and the Check-In / Check-Out forms (V02).
//
//   node tools/forms-test.js [workdir] [--skip-lax]
//
// 0. Data-folder forms (always run; a small made-up form, no LAXNORTHEAST
//    file needed): a scratch copy of the app WITHOUT forms\ (HTTP 3162; modem
//    ports 8873-8875 with nothing on them) whose data folder (the folder of its
//    settings.json) has forms\: a received "Ortoo Test Note" opens in the
//    form from the data folder; the same form in the app's forms\ and the
//    data folder's: the data folder's wins; no forms anywhere: the file opens
//    as readable fields with the banner "No forms installed: shown as fields."
// The LAXNORTHEAST parts (1 and 2) need forms\LAXNORTHEAST_*.html in the repo
// and the samples in tools/test-files/forms (git-ignored): without them, or
// with --skip-lax, those scenarios are SKIPPED, not failed.
//
// 1. Viewer: a scratch Ortoo (HTTP 3161; modem ports 8870-8872 with nothing on
//    them, so it never goes online) gets a Deliveries list of "received" files:
//    every sample in tools/test-files/forms (V02 Check-In/Out, a V01 Check-In,
//    the older LAXNORTHEAST forms), a Check-In with hostile values, and a
//    Check-Out without a "form" value (matched by its file name). Headless Edge
//    (CDP 9361) opens each one in Ortoo's own viewer and reads the fields
//    inside the sandboxed form frame.
// 2. Standalone: each form opened as a file (no Ortoo): the choice lists, the
//    date picker and "Use current time", MGRS / grid, what3words, Type
//    required, Save JSON / Save CSV (names and contents), CSV save -> load
//    round trip (comma, quote, line break, formula guard), V01 files, and no
//    network request at all.
//
// Scratch ports only; your settings.json is never touched.

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const REPO = path.join(__dirname, '..');
const SAMPLES = path.join(__dirname, 'test-files', 'forms');
const HTTP = 3161;
const HTTP2 = 3162;
const CDP = 9361;
const { launchEdge } = require('./edge'); // headless Edge, closed by snapshot (never other Edges)
const ARGS = process.argv.slice(2);
const SKIP_LAX = ARGS.includes('--skip-lax');
const workdir = ARGS.find((a) => !a.startsWith('--')) || fs.mkdtempSync(path.join(os.tmpdir(), 'ortoo-forms-test-'));
// The LAXNORTHEAST forms and samples (not in the public repo).
const HAVE_LAX = !SKIP_LAX && fs.existsSync(SAMPLES)
  && ['LAXNORTHEAST_CheckIn.html', 'LAXNORTHEAST_CheckOut.html', 'forms.json'].every((f) => fs.existsSync(path.join(REPO, 'forms', f)));
const LAX_SCENARIOS = [
  ['view-Check-In', 'received Check-In V02 opens read-only in its form, every field shown'],
  ['view-Check-Out', 'received Check-Out V02 opens read-only in its form, every field shown'],
  ['view-V01', 'a V01 Check-In still opens'], ['view-hostile', 'hostile values in the Check-In form'],
  ['view-noform', 'no "form" value: matched by its file name'], ['view-existing', 'the older sample forms'],
  ['edit-Check-In', 'Check-In standalone'], ['edit-Check-Out', 'Check-Out standalone'],
];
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
function skipped(name, title, why) { out(`--- ${name}: SKIPPED (${why})`); results.push({ name, title, skipped: true }); }

// ------------------------------------------------------------------ CDP --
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
async function evalIn(expr, { contextId, sessionId } = {}) {
  const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true, ...(contextId ? { contextId } : {}) }, sessionId);
  if (r.exceptionDetails) throw new Error(`eval: ${JSON.stringify(r.exceptionDetails).slice(0, 300)}`);
  return r.result.value;
}
async function waitFor(fn, ms, what) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn().catch(() => false);
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(150);
  }
}

// The form frame inside the viewer: an out-of-process frame (own session) or
// an in-process one (isolated world in the page's session).
const frameSessions = [];
async function formFrame() {
  const s = frameSessions[frameSessions.length - 1];
  if (s) return { sessionId: s };
  const tree = (await send('Page.getFrameTree')).frameTree;
  const child = (tree.childFrames || []).map((c) => c.frame).find((f) => /\/forms\/view\//.test(f.url));
  if (!child) return null;
  const w = await send('Page.createIsolatedWorld', { frameId: child.id, worldName: 'forms-test' });
  return w && w.executionContextId ? { contextId: w.executionContextId } : null;
}

// Everything the frame shows: field values, radios, read-only, visible buttons.
const SNAPSHOT = `(() => {
  const vis = (el) => !!(el.offsetParent || el.getClientRects().length);
  const fields = {};
  document.querySelectorAll('input[id], textarea[id]').forEach((el) => {
    if (el.type === 'file' || el.type === 'radio') return;
    fields[el.id] = { value: el.value, readOnly: el.readOnly, visible: vis(el), type: el.type };
  });
  const radios = {};
  document.querySelectorAll('input[type=radio]').forEach((r) => { if (r.checked) radios[r.name] = r.value; });
  const choices = {};
  document.querySelectorAll('input[type=radio]').forEach((r) => { (choices[r.name] = choices[r.name] || []).push(r.value); });
  const labels = [...document.querySelectorAll('label[for], .group-label')].map((l) => l.textContent.trim());
  return {
    fields, radios, choices, labels,
    title: document.title,
    h1: (document.querySelector('h1') || {}).textContent,
    headerText: (document.querySelector('header') || {}).textContent,
    buttons: [...document.querySelectorAll('button, input[type=submit]')].filter(vis).map((b) => b.textContent || b.value),
    imgs: document.querySelectorAll('img').length,
    scripts: document.querySelectorAll('script').length,
    pwned: typeof window.__pwned !== 'undefined',
    count: (document.getElementById('comments-count') || {}).textContent,
  };
})()`;

// ------------------------------------------------------------- scenarios --
const SAMPLE_IN = '20261115_1630_UTC_CheckIn_Huntington_Hospital_parking_lot_C_K1AAA.json';
const SAMPLE_OUT = '20261115_2245_UTC_CheckOut_San_Dimas_Community_Hospital_K1BBB.json';
const SAMPLE_V01 = 'V01_20261115_1630_UTC_CheckIn_Huntington_Hospital_parking_lot_C_K1AAA.json';
const picker = (s) => String(s || '').replace(' ', 'T'); // "YYYY-MM-DD HH:MM" as the date picker holds it
const FIELD_OF = (d) => ({
  'incident-id': d.incidentId, 'date-time': picker(d.station.dateTime), 'date-time-utc': d.station.dateTimeUTC, to: d.station.to,
  from: d.station.from, 'contact-name': d.station.contactName, operators: d.station.operators,
  location: d.location.location, latitude: d.location.latitude, longitude: d.location.longitude,
  mgrs: d.location.mgrs, 'grid-square': d.location.gridSquare, w3w: d.location.w3w || '', comments: d.comments,
});
const CHOICES = { type: ['EXERCISE', 'REAL EVENT'], band: ['VHF', 'UHF'], session: ['VardeFM', 'VARA FM'] };
const HOSTILE = {
  form: 'Check-In', version: 'V02',
  incidentId: '<img src=x onerror="window.__pwned=1">',
  station: { dateTime: '', dateTimeUTC: '', to: '"><script>window.__pwned=1</script>', from: '</textarea><b>X</b>', contactName: 42, operators: { a: 1 } },
  session: { type: '<b>EXERCISE</b>', service: 'AMATEUR', band: null, session: 'VardeFM' },
  location: { location: '<svg onload="window.__pwned=1">', latitude: '999', longitude: 'abc', mgrs: '<i>', gridSquare: '', w3w: '<b>a.b.c</b>' },
  comments: '</textarea><img src=x onerror="window.__pwned=1">',
};

let srv; let edge;
async function run() {
  out(`workdir ${workdir}${HAVE_LAX ? '' : `; LAXNORTHEAST scenarios skipped (${SKIP_LAX ? '--skip-lax' : 'forms or samples not found'})`}`);
  // Edge first: launchEdge() takes about 1 s (its process snapshot), and Edge
  // starting that long after the server made view-existing time out on one
  // sample 3 runs in 4 (not understood yet; with Edge first, 4 in 4 passed).
  edge = launchEdge({ cdp: CDP, profile: path.join(workdir, 'edge') });
  const ids = HAVE_LAX ? startLaxOrtoo() : null;
  await connectEdge();
  await dataFormScenarios();
  if (HAVE_LAX) await laxScenarios(ids);
  else LAX_SCENARIOS.forEach(([name, title]) => skipped(name, title, SKIP_LAX ? '--skip-lax' : 'no LAXNORTHEAST forms or samples'));
}

// The LAXNORTHEAST scratch Ortoo (the repo's own app folder and forms\).
function startLaxOrtoo() {
  // Files "received" by this station.
  const files = path.join(workdir, 'files');
  fs.mkdirSync(files, { recursive: true });
  const rows = [];
  const day = (() => { const d = new Date(); const p = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`; })();
  const addRow = (name, text) => {
    const p = path.join(files, name);
    fs.writeFileSync(p, text);
    rows.push({ id: `t${rows.length + 1}`, ts: Date.now() + rows.length, day, dir: 'rx', peer: 'W6ABC', name, size: Buffer.byteLength(text), path: p, status: 'saved', text: '✓ Saved, confirmation sent', tone: 'ok' });
    return rows[rows.length - 1].id;
  };
  const ids = {};
  for (const f of fs.readdirSync(SAMPLES).filter((n) => n.endsWith('.json'))) ids[f] = addRow(f, fs.readFileSync(path.join(SAMPLES, f), 'utf8'));
  ids.hostile = addRow('20261115_1700_UTC_CheckIn_hostile_N0BAD.json', JSON.stringify(HOSTILE, null, 2));
  const noForm = JSON.parse(fs.readFileSync(path.join(SAMPLES, SAMPLE_OUT), 'utf8'));
  delete noForm.form;
  ids.noForm = addRow('20261115_2300_UTC_CheckOut_NoFormValue_K1BBB.json', JSON.stringify(noForm, null, 2));
  fs.writeFileSync(path.join(workdir, `deliveries-${day}.json`), JSON.stringify(rows, null, 1));
  const sp = path.join(workdir, 'settings.json');
  fs.writeFileSync(sp, JSON.stringify({
    callsign: 'N0FRM', varaHost: '127.0.0.1', varaCmdPort: 8870, varaDataPort: 8871, kissHost: '127.0.0.1', kissPort: 8872,
    httpPort: HTTP, listen: false, saveLog: false, showDeliveries: true, downloadDir: files,
  }, null, 2));
  const o = fs.openSync(path.join(workdir, 'server.out'), 'a');
  srv = spawn(process.execPath, [path.join(REPO, 'server.js')], { env: { ...process.env, ORTOO_SETTINGS: sp, PORT: String(HTTP) }, stdio: ['ignore', o, o], windowsHide: true });
  return ids;
}

async function connectEdge() {
  await waitFor(async () => {
    const p = (await (await fetch(`http://127.0.0.1:${CDP}/json/list`)).json()).find((t) => t.type === 'page');
    if (!p) return false;
    ws = new WebSocket(p.webSocketDebuggerUrl);
    await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
    return true;
  }, 20000, 'Edge');
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.id && pend.has(m.id)) { pend.get(m.id)(m.result || { exceptionDetails: m.error }); pend.delete(m.id); return; }
    if (m.method === 'Target.attachedToTarget' && m.params.targetInfo.type === 'iframe') {
      frameSessions.push(m.params.sessionId);
      send('Runtime.runIfWaitingForDebugger', {}, m.params.sessionId);
    }
    if (m.method === 'Target.detachedFromTarget') { const i = frameSessions.indexOf(m.params.sessionId); if (i !== -1) frameSessions.splice(i, 1); }
    events.push(m);
  };
  await send('Page.enable');
  await send('Runtime.enable');
  await send('Network.enable');
  await send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true });
}

// Opens the page of the scratch Ortoo on `port` once it answers.
async function openPage(port) {
  await waitFor(async () => (await fetch(`http://127.0.0.1:${port}/api/forms`)).ok, 20000, `scratch Ortoo on ${port}`);
  await send('Page.navigate', { url: `http://127.0.0.1:${port}/` });
  await waitFor(() => evalIn("typeof openView === 'function' && typeof deliveries !== 'undefined' && deliveries.size > 0"), 15000, 'Ortoo page');
}

// Closes the viewer and waits for its close event: the page's handler clears the view
// and its form frame, and in headless Edge that event can come late, after the next
// openView() has already put a new frame there.
const closeView = () => evalIn(`new Promise((resolve) => {
  const d = document.getElementById('dlg-view');
  if (!d.open) return resolve();
  d.addEventListener('close', () => setTimeout(resolve, 0), { once: true });
  d.close();
})`);

// Opens a row in the viewer; returns { title, banners, snap, frame }.
async function view(rowId) {
  await closeView();
  frameSessions.length = 0;
  await evalIn(`openView(${JSON.stringify(rowId)})`);
  await waitFor(() => evalIn("!!(document.querySelector('#view-form iframe') && document.querySelector('#view-form iframe').dataset.imported === '1')"), 10000, 'form imported');
  await sleep(300);
  const frame = await waitFor(formFrame, 5000, 'form frame');
  return {
    title: await evalIn("document.getElementById('view-title').textContent"),
    banners: await evalIn("[...document.querySelectorAll('#view-banners .view-banner')].map((b) => b.textContent)"),
    snap: await evalIn(SNAPSHOT, frame),
    frame,
  };
}

// The LAXNORTHEAST viewer and standalone scenarios.
async function laxScenarios(ids) {
  await openPage(HTTP);

  for (const [sample, title, la, le] of [
    [SAMPLE_IN, 'Check-In', 'a. Date/Time (local)', 'e. Initial Operator(s)'],
    [SAMPLE_OUT, 'Check-Out', 'a. Check-Out Date/Time (local)', 'e. Operator(s) at Check-Out'],
  ]) {
    await scenario(`view-${title}`, `received ${title} V02 opens read-only in its form, every field shown`, async () => {
      const d = JSON.parse(fs.readFileSync(path.join(SAMPLES, sample), 'utf8'));
      const v = await view(ids[sample]);
      check(v.title === `${title} · V02` && !v.banners.length, `viewer title "${v.title}", no banner`);
      check(v.snap.h1 === title && v.snap.title === `${title} V02` && !/winlink/i.test(v.snap.headerText + v.snap.title),
        `header "${v.snap.h1}", page title "${v.snap.title}", no Winlink at the top`);
      check(v.snap.labels.includes(la) && v.snap.labels.includes(le) && v.snap.labels.includes('f. what3words (optional)')
        && v.snap.labels.includes('b. Band') && v.snap.labels.includes('c. Session') && !v.snap.labels.some((l) => /service/i.test(l)),
      `labels "${la}", "${le}", "b. Band", "c. Session", "f. what3words (optional)"; no Service`);
      const want = FIELD_OF(d);
      const wrong = Object.entries(want).filter(([k, x]) => !v.snap.fields[k] || v.snap.fields[k].value !== x);
      check(!wrong.length, `all ${Object.keys(want).length} fields as in the file${wrong.length ? `; wrong: ${wrong.map(([k]) => `${k}="${v.snap.fields[k] && v.snap.fields[k].value}"`).join(', ')}` : ''}`);
      check(v.snap.fields['date-time'].type === 'datetime-local' && v.snap.fields['date-time'].value === picker(d.station.dateTime),
        `1a is a date picker showing ${v.snap.fields['date-time'].value}`);
      check(Object.keys(want).every((k) => v.snap.fields[k].visible), 'every field visible');
      check(JSON.stringify(v.snap.radios) === JSON.stringify(d.session), `session choices ${JSON.stringify(v.snap.radios)}`);
      check(Object.values(v.snap.fields).every((f) => f.readOnly), 'every field read-only, the date picker included');
      check(!v.snap.buttons.length, `no buttons shown, not "Use current time" nor the CSV ones (${JSON.stringify(v.snap.buttons)})`);
      check(v.snap.count === `${d.comments.length} / 500`, `comments counter "${v.snap.count}"`);
      // Clicks in the viewer change nothing: not 1a, not the hidden "Use current time".
      await evalIn("document.getElementById('date-time').click(); document.getElementById('btn-now').click(); document.getElementById('latitude').dispatchEvent(new Event('input'));", v.frame);
      const after = await evalIn(SNAPSHOT, v.frame);
      check(after.fields['date-time'].value === picker(d.station.dateTime) && after.fields.mgrs.value === d.location.mgrs, 'clicks in the viewer change nothing (1a not set to "now")');
    });
  }

  await scenario('view-V01', 'a V01 Check-In still opens: banner, date shown in the picker, Service ignored', async () => {
    const d = JSON.parse(fs.readFileSync(path.join(SAMPLES, SAMPLE_V01), 'utf8'));
    const v = await view(ids[SAMPLE_V01]);
    check(d.version === 'V01' && d.session.service, `sample is V01 with a Service value ("${d.session.service}")`);
    check(v.title === 'Check-In · V02' && v.banners.length === 1 && v.banners[0] === 'This file is Check-In V01; Ortoo has V02. Some fields may not display.', `"${v.title}", banner "${v.banners[0]}"`);
    const want = FIELD_OF(d);
    const wrong = Object.entries(want).filter(([k, x]) => !v.snap.fields[k] || v.snap.fields[k].value !== x);
    check(!wrong.length, `all fields shown${wrong.length ? `; wrong: ${wrong.map(([k]) => k).join(', ')}` : ''}; 1a "${v.snap.fields['date-time'].value}"`);
    check(JSON.stringify(v.snap.radios) === JSON.stringify({ type: d.session.type, band: d.session.band, session: d.session.session }), `choices ${JSON.stringify(v.snap.radios)} (no Service)`);
  });

  await scenario('view-hostile', 'hostile values: shown as plain text, no markup or script runs', async () => {
    const v = await view(ids.hostile);
    const f = v.snap.fields;
    check(f['incident-id'].value === HOSTILE.incidentId && f.to.value === HOSTILE.station.to && f.from.value === HOSTILE.station.from
      && f.location.value === HOSTILE.location.location && f.comments.value === HOSTILE.comments && f.w3w.value === HOSTILE.location.w3w, 'markup shown literally as field text');
    check(f['contact-name'].value === '42' && f.operators.value === '', `non-strings: number shown, object blank ("${f['contact-name'].value}", "${f.operators.value}")`);
    check(!v.snap.imgs && !v.snap.pwned && v.snap.scripts <= 2, `no <img> added, nothing ran (${v.snap.scripts} scripts: the form's and the loader's)`);
    check(JSON.stringify(v.snap.radios) === '{"session":"VardeFM"}', `unknown choice values select nothing (${JSON.stringify(v.snap.radios)})`);
    await evalIn("document.getElementById('date-time').click(); document.getElementById('btn-now').click()", v.frame);
    check((await evalIn("document.getElementById('date-time').value", v.frame)) === '', 'blank 1a stays blank when clicked in the viewer');
  });

  await scenario('view-noform', 'no "form" value: matched by "CheckOut" in the file name', async () => {
    const v = await view(ids.noForm);
    check(v.title === 'Check-Out · V02' && v.snap.h1 === 'Check-Out' && v.snap.fields.from.value === 'K1BBB', `"${v.title}", From ${v.snap.fields.from.value}`);
  });

  await scenario('view-existing', 'the older sample forms still open in their forms', async () => {
    for (const f of Object.keys(ids).filter((k) => k.endsWith('.json') && !/Check(In|Out)/.test(k))) {
      const v = await view(ids[f]);
      const filled = Object.values(v.snap.fields).filter((x) => x.value).length;
      check(filled > 3 && / · /.test(v.title), `${f.slice(0, 48)}…: "${v.title}", ${filled} fields filled`);
    }
  });
  await closeView();

  // ---- standalone (file://), the form as an operator uses it ----
  for (const [file, title, sample, csvForm] of [
    ['LAXNORTHEAST_CheckIn.html', 'Check-In', SAMPLE_IN, 'CHECK_IN'],
    ['LAXNORTHEAST_CheckOut.html', 'Check-Out', SAMPLE_OUT, 'CHECK_OUT'],
  ]) {
    await scenario(`edit-${title}`, `${title} standalone: lists, date picker, MGRS/grid, w3w, Type required, JSON/CSV save and load, V01, offline`, async () => {
      const e0 = events.length;
      await send('Page.navigate', { url: `file:///${path.join(REPO, 'forms', file).replace(/\\/g, '/')}` });
      await waitFor(() => evalIn("document.readyState === 'complete' && !!window.__checkForm"), 10000, `${file} loaded`);
      const E = (s) => evalIn(s);
      // Downloads and alerts are caught, not shown.
      await E(`window.__dl = []; window.__alerts = [];
        window.alert = (m) => window.__alerts.push(String(m));
        HTMLAnchorElement.prototype.click = function () { window.__dl.push({ name: this.download, href: this.href }); };`);
      const lastDownload = () => E(`(async () => { const d = window.__dl[window.__dl.length - 1]; if (!d) return null; const b = new Uint8Array(await (await fetch(d.href)).arrayBuffer()); return { name: d.name, bom: b[0] === 0xEF && b[1] === 0xBB && b[2] === 0xBF, text: new TextDecoder('utf-8', { ignoreBOM: true }).decode(b) }; })()`);
      const set = (fid, v) => E(`(() => { const el = document.getElementById(${JSON.stringify(fid)}); el.value = ${JSON.stringify(v)}; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); })()`);
      const pick = (name, value) => E(`(() => { const r = document.querySelector('input[name="${name}"][value="${value}"]'); r.checked = true; r.dispatchEvent(new Event('change', { bubbles: true })); })()`);
      const shown = (eid) => E(`document.getElementById(${JSON.stringify(eid)}).style.display === 'block'`);
      const snap = await E(SNAPSHOT);

      // Choice lists
      check(JSON.stringify(snap.choices) === JSON.stringify(CHOICES), `choices only ${JSON.stringify(snap.choices)} (no Service)`);
      await E("window.__checkForm.fillFormFromJson({ session: { type: 'EXERCISE', service: 'AMATEUR', band: 'HF', session: 'Pactor' } })");
      const sess = (await E('window.__checkForm.buildJSON()')).session;
      check(JSON.stringify(sess) === '{"type":"EXERCISE","band":"","session":""}', `old values outside the lists select nothing; no "service" saved (${JSON.stringify(sess)})`);

      // Date picker
      await E("window.__checkForm.fillFormFromJson({})");
      check(snap.fields['date-time'].type === 'datetime-local' && (await E("document.getElementById('date-time').value")) === '', '1a: empty date+time picker at start');
      await E("document.getElementById('date-time').click()");
      check((await E("document.getElementById('date-time').value")) === '', 'a click on the picker does not fill it in');
      await E("document.getElementById('btn-now').click()");
      const dt = await E("document.getElementById('date-time').value");
      const now = new Date();
      const p = (n) => String(n).padStart(2, '0');
      check(dt.slice(0, 10) === `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}` && /^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(dt), `"Use current time": "${dt}"`);
      check(/ UTC$/.test(await E("document.getElementById('date-time-utc').value")), 'UTC shown next to it');
      await set('date-time', '2026-11-14T23:59');
      let j = await E('window.__checkForm.buildJSON()');
      check(j.station.dateTime === '2026-11-14 23:59' && j.station.dateTimeUTC === '2026-11-15 07:59 UTC', `picked 2026-11-14T23:59 saves as "${j.station.dateTime}" / "${j.station.dateTimeUTC}"`);
      await E("window.__checkForm.fillFormFromJson({ station: { dateTime: '2026-11-15 08:30' } })");
      check((await E("document.getElementById('date-time').value")) === '2026-11-15T08:30', 'JSON "2026-11-15 08:30" loads into the picker as 2026-11-15T08:30');

      // Upper case, coordinates
      await set('from', 'km6tkj');
      await set('incident-id', 'shakeout');
      check((await E("document.getElementById('from').value + ' ' + document.getElementById('incident-id').value")) === 'K1AAA SHAKEOUT', 'From and ID upper case');
      await set('latitude', '34.0522'); await set('longitude', '-118.2437');
      const g = await E("[document.getElementById('mgrs').value, document.getElementById('grid-square').value]");
      check(g[0] === '11SLT8521368641' && g[1] === 'DM04vb', `34.0522, -118.2437 -> MGRS ${g[0]}, grid ${g[1]}`);
      await set('latitude', '91');
      check(await shown('latitude-error') && (await E("document.getElementById('mgrs').value")) === '', 'latitude 91: error, MGRS cleared');
      await set('latitude', '34.0522'); await set('longitude', '-180.5');
      check(await shown('longitude-error'), 'longitude -180.5: error');
      await set('mgrs', '11S MT 22996 73469');
      const ll = await E("[document.getElementById('latitude').value, document.getElementById('longitude').value, document.getElementById('grid-square').value, document.getElementById('longitude-error').style.display]");
      check(Math.abs(Number(ll[0]) - 34.0992) < 0.0001 && Math.abs(Number(ll[1]) + 117.8348) < 0.0001 && ll[2] === 'DM14bc' && ll[3] === 'none', `MGRS typed -> ${ll[0]}, ${ll[1]}, ${ll[2]}`);
      await set('mgrs', '11SLI123');
      check(await shown('mgrs-error'), 'bad MGRS: error');
      await set('mgrs', '11SMT2299673469');

      // what3words
      for (const [input, saved] of [['///Filled.Count.Soap', 'filled.count.soap'], ['index.home.raft', 'index.home.raft'], ['///ÉCOLE.Pomme.Été', 'école.pomme.été']]) {
        await set('w3w', input);
        j = await E('window.__checkForm.buildJSON()');
        check(!(await shown('w3w-error')) && j.location.w3w === saved && (await E("document.getElementById('w3w').value")) === saved, `w3w "${input}" -> saved "${j.location.w3w}"`);
      }
      for (const bad of ['filled.count', 'filled.count.soap1', 'a.b.c.d', 'filled count soap', '//filled.count.soap', 'https://w3w.co/filled.count.soap', 'filled..soap', 'filled.count.soap/']) {
        await set('w3w', bad);
        check(await shown('w3w-error') && !(await E('window.__checkForm.validateForm()')), `w3w "${bad}": error, cannot save`);
      }
      await set('w3w', '');
      check(!(await shown('w3w-error')), 'w3w empty: fine (optional)');

      // Type required to save
      await set('date-time', '2026-11-15T08:30');
      await E("document.querySelectorAll('input[name=type]').forEach((r) => { r.checked = false; })");
      await E("window.__dl.length = 0; window.__alerts.length = 0; document.getElementById('download-json').click(); document.getElementById('download-csv').click()");
      check(!(await E('window.__dl.length')) && (await E('window.__alerts.length')) === 2 && await shown('type-error'), 'no Type: Save JSON and Save CSV refused, "Type" error shown');
      await pick('type', 'REAL EVENT');
      check(!(await shown('type-error')) && await E('window.__checkForm.validateForm()'), 'Type chosen: can save');

      // CSV save -> load round trip, with values that need quoting or the formula guard
      await set('incident-id', '-abc'); // upper-cased to "-ABC": text starting with "-"
      await set('to', '+1 555 0100');
      await set('contact-name', '=SUM(A1:A9)');
      await set('operators', '@everyone');
      await set('location', 'Lot C, "north" gate');
      await set('latitude', '-34.100000'); await set('longitude', '-118.200000'); // plain numbers: no guard
      await set('w3w', 'filled.count.soap');
      await pick('band', 'UHF'); await pick('session', 'VARA FM');
      await set('comments', 'He said "hi", then left.\nLine 2, with a comma\n=not a formula?');
      const before = await E('window.__checkForm.buildJSON()');
      await E("document.getElementById('download-csv').click()");
      const csv = await lastDownload();
      const stem = await E('window.__checkForm.buildStem()');
      check(csv && csv.name === `${stem}.csv` && csv.bom, `Save CSV: ${csv && csv.name} (same name as the JSON, .csv), UTF-8 with BOM`);
      const lines = csv.text.replace(/^\uFEFF/, '').split('\r\n');
      check(lines[0] === '"Form","incident_id","date_time","date_time_utc","to","from","contact_name","operators","type","band","session","location","latitude","longitude","mgrs","grid_square","w3w","comments"',
        'header row of field names, every value quoted, "Form" first (as the older forms)');
      check(lines[1].startsWith(`"${csvForm}",`), `data row starts with "${csvForm}"`);
      check(csv.text.includes('"\'=SUM(A1:A9)"') && csv.text.includes('"\'@everyone"') && csv.text.includes('"\'+1 555 0100"') && csv.text.includes('"\'-ABC"'),
        'formula guard: =, @, + and - text gets a leading \'');
      check(csv.text.includes('"-34.100000"') && csv.text.includes('"-118.200000"'), 'plain negative numbers are not guarded');
      check(csv.text.includes('"Lot C, ""north"" gate"') && csv.text.includes('"He said ""hi"", then left.\nLine 2, with a comma\n=not a formula?"'),
        'comma and quote quoted (quotes doubled, commas kept); line breaks kept inside the quotes');
      check(!/;/.test(csv.text), 'no comma turned into ";"');
      await E("window.__checkForm.fillFormFromJson({})");
      await E(`(() => { const i = document.getElementById('file-loader-csv'); const dt = new DataTransfer(); dt.items.add(new File([${JSON.stringify(csv.text)}], 'x.csv')); i.files = dt.files; i.dispatchEvent(new Event('change')); })()`);
      await sleep(300);
      const after = await E('window.__checkForm.buildJSON()');
      check(JSON.stringify(after) === JSON.stringify(before), `Load CSV gives the same JSON as before Save CSV${JSON.stringify(after) === JSON.stringify(before) ? '' : `: ${JSON.stringify(after)}`}`);
      check((await E('window.__checkForm.buildCSV()')) === csv.text, 'and Save CSV again gives the same bytes');
      // Without the header row (data row only): same result.
      await E("window.__checkForm.fillFormFromJson({})");
      await E(`window.__checkForm.fillFormFromCsv(${JSON.stringify(csv.text.split('\r\n').slice(1).join('\r\n'))})`);
      check(JSON.stringify(await E('window.__checkForm.buildJSON()')) === JSON.stringify(before), 'Load CSV without the header row: same');
      // Values from a CSV go in as text, never as HTML.
      await E(`window.__checkForm.fillFormFromCsv('"Form","location","comments"\\r\\n"${csvForm}","<img src=x onerror=window.__pwned=1>","</textarea><script>window.__pwned=1</script>"')`);
      await sleep(100);
      check((await E("document.getElementById('location').value")) === '<img src=x onerror=window.__pwned=1>' && !(await E("document.querySelectorAll('img').length + (typeof window.__pwned === 'undefined' ? 0 : 1)")),
        'CSV markup shown as text, nothing runs');

      // JSON: Save JSON contents and name; Load JSON of the V02 sample and save again: same.
      await E("window.__checkForm.fillFormFromJson(" + JSON.stringify(before) + ")");
      await E("document.getElementById('download-json').click()");
      const js = await lastDownload();
      check(js.name === `${stem}.json` && JSON.stringify(JSON.parse(js.text)) === JSON.stringify(before) && JSON.parse(js.text).version === 'V02', `Save JSON: ${js.name}, version V02`);
      const sampleText = fs.readFileSync(path.join(SAMPLES, sample), 'utf8');
      await E(`(() => { const i = document.getElementById('file-loader-json'); const dt = new DataTransfer(); dt.items.add(new File([${JSON.stringify(sampleText)}], 's.json')); i.files = dt.files; i.dispatchEvent(new Event('change')); })()`);
      await sleep(300);
      const built = await E('window.__checkForm.buildJSON()');
      check(JSON.stringify(built) === JSON.stringify(JSON.parse(sampleText)), `Load JSON then save: same JSON as the V02 sample (form "${built.form}")`);
      check((await E('window.__checkForm.buildStem()')) === sample.replace(/\.json$/, ''), `file name ${sample}`);
      check(/^\d{8}_\d{4}_UTC_/.test(sample), 'time stamp part as ICS213\'s: YYYYMMDD_HHMM_UTC_');
      // A V01 file loads; saving it makes a V02 file without Service.
      const v01 = JSON.parse(fs.readFileSync(path.join(SAMPLES, SAMPLE_V01), 'utf8'));
      await E(`window.__checkForm.fillFormFromJson(${JSON.stringify(v01)})`);
      const up = await E('window.__checkForm.buildJSON()');
      check(up.version === 'V02' && !('service' in up.session) && up.station.dateTime === v01.station.dateTime && up.location.w3w === '',
        `V01 file loads; saved again as V02, no "service", date "${up.station.dateTime}"`);
      const net = events.slice(e0).filter((m) => m.method === 'Network.requestWillBeSent' && !/^(file|data|blob):/.test(m.params.request.url));
      check(!net.length, `no network requests (${net.map((m) => m.params.request.url).join(', ') || 'none'})`);
    });
  }
}

// ------------------------------------------------- data-folder forms --
// A scratch copy of the app without forms\, its data folder (the folder of its
// settings.json) with or without forms\, and a small made-up form.
let srv2;
const APP_FILES = ['server.js', 'deliveries.js', 'relay-store.js', 'console-writer.js', 'form-loader.js', 'package.json', 'settings.default.json'];
const NOTE_FORM = 'Ortoo Test Note';
const NOTE = { form: NOTE_FORM, version: 'T1', subject: 'Hello <b>there</b>', body: 'Line 1\nLine 2' };
const testNoteHtml = (version) => `<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>Test Note ${version}</title></head>
<body>
<h1>Test Note ${version}</h1>
<label for="subject">Subject</label> <input id="subject" type="text">
<label for="body">Body</label> <textarea id="body"></textarea>
<div class="import-section"><input type="file" id="file-loader-json" accept=".json"></div>
<script>
document.getElementById('file-loader-json').addEventListener('change', (e) => {
  const f = e.target.files[0];
  if (!f) return;
  const r = new FileReader();
  r.onload = () => {
    const d = JSON.parse(r.result);
    document.getElementById('subject').value = d.subject || '';
    document.getElementById('body').value = d.body || '';
  };
  r.readAsText(f);
});
</script>
</body></html>
`;
// forms\ with the made-up form in `dir` (version shown in its heading), or none.
function putForms(dir, version) {
  const f = path.join(dir, 'forms');
  fs.rmSync(f, { recursive: true, force: true });
  if (!version) return;
  fs.mkdirSync(f, { recursive: true });
  fs.writeFileSync(path.join(f, 'forms.json'), JSON.stringify({ forms: [{ form: NOTE_FORM, name: 'Test Note', file: 'TestNote.html', version, token: 'TestNote' }] }, null, 2));
  fs.writeFileSync(path.join(f, 'TestNote.html'), testNoteHtml(version));
}

async function dataFormScenarios() {
  const app = path.join(workdir, 'app');
  const data = path.join(workdir, 'data');
  const files = path.join(data, 'files');
  // A rerun in the same workdir starts clean (old forms, debug log).
  fs.rmSync(app, { recursive: true, force: true });
  fs.rmSync(data, { recursive: true, force: true });
  fs.mkdirSync(app, { recursive: true });
  for (const f of APP_FILES) fs.copyFileSync(path.join(REPO, f), path.join(app, f));
  fs.cpSync(path.join(REPO, 'public'), path.join(app, 'public'), { recursive: true });
  fs.mkdirSync(files, { recursive: true });
  const day = (() => { const d = new Date(); const p = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`; })();
  const rows = [];
  const addRow = (name, text) => {
    const p = path.join(files, name);
    fs.writeFileSync(p, text);
    rows.push({ id: `d${rows.length + 1}`, ts: Date.now() + rows.length, day, dir: 'rx', peer: 'W6ABC', name, size: Buffer.byteLength(text), path: p, status: 'saved', text: '✓ Saved, confirmation sent', tone: 'ok' });
    return rows[rows.length - 1].id;
  };
  const noteId = addRow('20261204_1200_UTC_TestNote_N0FRM.json', JSON.stringify(NOTE, null, 2));
  const checkInId = addRow('20261204_1210_UTC_CheckIn_N0ABC.json', JSON.stringify({ form: 'Check-In', version: 'V02', station: { from: 'N0ABC' } }, null, 2));
  fs.writeFileSync(path.join(data, `deliveries-${day}.json`), JSON.stringify(rows, null, 1));
  const sp = path.join(data, 'settings.json');
  fs.writeFileSync(sp, JSON.stringify({
    callsign: 'N0FRM', varaHost: '127.0.0.1', varaCmdPort: 8873, varaDataPort: 8874, kissHost: '127.0.0.1', kissPort: 8875,
    httpPort: HTTP2, listen: false, saveLog: false, showDeliveries: true, downloadDir: files,
  }, null, 2));
  const o = fs.openSync(path.join(workdir, 'server2.out'), 'a');
  srv2 = spawn(process.execPath, [path.join(app, 'server.js')], { env: { ...process.env, ORTOO_SETTINGS: sp, PORT: String(HTTP2) }, stdio: ['ignore', o, o], windowsHide: true });
  const registry = async () => (await fetch(`http://127.0.0.1:${HTTP2}/api/forms`)).json();
  await openPage(HTTP2);

  await scenario('data-form', 'a form in the data folder\'s forms\\ (the app has none): the received file opens in it, read-only', async () => {
    putForms(app, null);
    putForms(data, 'T1');
    const reg = await registry();
    check(reg.length === 1 && reg[0].form === NOTE_FORM && reg[0].version === 'T1', `/api/forms lists the data folder's form (${JSON.stringify(reg)})`);
    const v = await view(noteId);
    check(v.title === `${NOTE_FORM} · T1` && !v.banners.length, `viewer title "${v.title}", no banner`);
    check(v.snap.h1 === 'Test Note T1', `the form's own page ("${v.snap.h1}")`);
    check(v.snap.fields.subject.value === NOTE.subject && v.snap.fields.body.value === NOTE.body, `fields as in the file ("${v.snap.fields.subject.value}")`);
    check(v.snap.fields.subject.readOnly && v.snap.fields.body.readOnly && !v.snap.buttons.length, 'read-only, nothing to click');
  });

  await scenario('data-form-wins', 'the same form in the app\'s forms\\ (T1) and the data folder\'s (T2): the data folder\'s is used', async () => {
    putForms(app, 'T1');
    putForms(data, 'T2');
    const reg = await registry();
    check(reg.length === 1 && reg[0].version === 'T2', `/api/forms lists it once, the data folder's T2 (${JSON.stringify(reg)})`);
    const v = await view(noteId);
    check(v.title === `${NOTE_FORM} · T2` && v.snap.h1 === 'Test Note T2', `viewer "${v.title}", page "${v.snap.h1}"`);
    check(v.banners.length === 1 && /This file is Test Note T1; Ortoo has T2/.test(v.banners[0]), `the version banner as for any newer form ("${v.banners[0]}")`);
    putForms(data, null);
    const v1 = await view(noteId);
    check(v1.title === `${NOTE_FORM} · T1` && v1.snap.h1 === 'Test Note T1', `data folder's forms\\ removed: the app's T1 again ("${v1.title}"), no restart`);
  });

  await scenario('no-forms', 'no forms\\ in the app nor the data folder: files open as readable fields, banner "No forms installed: shown as fields."', async () => {
    putForms(app, null);
    putForms(data, null);
    const reg = await registry();
    check(Array.isArray(reg) && reg.length === 0, `/api/forms is empty (${JSON.stringify(reg)})`);
    for (const [id, what, value] of [[checkInId, 'a Check-In', /N0ABC/], [noteId, 'a Test Note', /Hello/]]) {
      await closeView();
      await evalIn(`openView(${JSON.stringify(id)})`);
      await waitFor(() => evalIn("document.getElementById('dlg-view').open && !document.getElementById('view-generic').hidden"), 5000, 'fields view');
      const st = await evalIn(`({
        frame: !!document.querySelector('#view-form iframe'),
        banners: [...document.querySelectorAll('#view-banners .view-banner')].map((b) => b.textContent),
        fields: document.getElementById('view-generic').textContent,
      })`);
      check(!st.frame && st.banners.length === 1 && st.banners[0] === 'No forms installed: shown as fields.',
        `${what}: no form frame, banner ${JSON.stringify(st.banners)}`);
      check(value.test(st.fields), `${what}: its values shown as fields`);
    }
    await closeView();
    const log = (() => { try { return fs.readFileSync(path.join(data, 'ortoo-debug.log'), 'utf8'); } catch { return ''; } })();
    check(!/forms: could not read/.test(log), 'no "could not read forms.json" lines in the debug log for a missing forms\\ folder');
  });

  await scenario('same-file', 'two different forms with the same file name, one in each folder: each JSON opens in its own form\'s page', async () => {
    putForms(app, 'T1'); // "Ortoo Test Note", TestNote.html
    const df = path.join(data, 'forms');
    fs.rmSync(df, { recursive: true, force: true });
    fs.mkdirSync(df, { recursive: true });
    fs.writeFileSync(path.join(df, 'forms.json'), JSON.stringify({ forms: [{ form: 'Other Note', name: 'Other Note', file: 'TestNote.html', version: 'X1', token: 'OtherNote' }] }, null, 2));
    fs.writeFileSync(path.join(df, 'TestNote.html'), testNoteHtml('X1').replace(/Test Note X1/g, 'Other Note X1'));
    const reg = await registry();
    check(reg.length === 2, `/api/forms lists both (${reg.map((f) => `${f.form} ${f.version}`).join(', ')})`);
    const v = await view(noteId);
    check(v.title === `${NOTE_FORM} · T1` && v.snap.h1 === 'Test Note T1', `an "${NOTE_FORM}" file: viewer "${v.title}", page "${v.snap.h1}" (wanted the app's Test Note T1, not the data folder's Other Note)`);
  });

  await scenario('missing-html', 'a data-folder entry whose HTML file is missing: skipped (debug line), the app\'s copy of that form is used', async () => {
    putForms(app, 'T1');
    putForms(data, 'T2');
    fs.rmSync(path.join(data, 'forms', 'TestNote.html'));
    const reg = await registry();
    check(reg.length === 1 && reg[0].version === 'T1', `/api/forms lists the app's T1 (${JSON.stringify(reg.map((f) => f.version))})`);
    const v = await view(noteId).catch((err) => ({ title: `(${err.message})`, snap: {} }));
    check(v.title === `${NOTE_FORM} · T1` && v.snap.h1 === 'Test Note T1', `viewer "${v.title}", page "${v.snap.h1}"`);
    const log = (() => { try { return fs.readFileSync(path.join(data, 'ortoo-debug.log'), 'utf8'); } catch { return ''; } })();
    check(/forms: .*TestNote\.html.*not found/.test(log), 'a debug line names the missing file');
  });

  // A close event that arrives after the viewer was opened again (headless Edge
  // can deliver it that late) must not clear the new view: it is dispatched here
  // by hand while the dialog is open, so the timing is the same on every run.
  await scenario('late-close', 'a close event that arrives after the viewer was reopened: the reopened form stays', async () => {
    putForms(app, 'T1');
    putForms(data, null);
    await view(noteId);
    await evalIn("document.getElementById('dlg-view').dispatchEvent(new Event('close'))");
    await sleep(300);
    const st = await evalIn(`({
      open: document.getElementById('dlg-view').open,
      frame: !!document.querySelector('#view-form iframe'),
      view: typeof view !== 'undefined' && view !== null,
    })`);
    check(st.open && st.frame && st.view, `dialog open, form frame and view kept (${JSON.stringify(st)})`);
    await closeView();
  });

  // Last: before the fix, this one ended the server.
  await scenario('bad-forms-json', 'a data-folder forms.json that is null, or has "forms" that is not a list: no form from it, the server keeps running', async () => {
    putForms(app, null);
    for (const text of ['null', '{"forms": 5}', '[1, 2]']) {
      putForms(data, null);
      fs.mkdirSync(path.join(data, 'forms'), { recursive: true });
      fs.writeFileSync(path.join(data, 'forms', 'forms.json'), text);
      const r = await fetch(`http://127.0.0.1:${HTTP2}/api/forms`).then(async (x) => ({ status: x.status, body: await x.json() })).catch((err) => ({ status: 0, body: err.message }));
      check(r.status === 200 && Array.isArray(r.body) && !r.body.length, `forms.json ${text}: /api/forms 200 [] (${r.status} ${JSON.stringify(r.body)})`);
      const f = await fetch(`http://127.0.0.1:${HTTP2}/forms/view/TestNote.html`).then((x) => x.status).catch((err) => err.message);
      await sleep(300);
      check(f === 404 && srv2.exitCode === null, `forms.json ${text}: /forms/view/TestNote.html 404, server still running (${f}, exit ${srv2.exitCode})`);
    }
  });
}

async function main() {
  let fatal = null;
  try { await run(); } catch (err) { fatal = err; }
  try { await send('Browser.close'); } catch { /* */ }
  if (edge) await edge.close();
  if (srv) srv.kill();
  if (srv2) srv2.kill();
  console.log('');
  for (const r of results) console.log(`${r.skipped ? 'SKIP' : r.ok ? 'PASS' : 'FAIL'}  ${r.name.padEnd(16)} ${r.title}`);
  if (fatal) console.log(`ERROR ${fatal.stack}`);
  const passed = results.filter((r) => r.ok).length;
  const skips = results.filter((r) => r.skipped).length;
  const failed = results.length - passed - skips;
  const ok = !fatal && !failed && passed > 0;
  // "ALL PASS" only when nothing was skipped: a lost tools/test-files/forms must show.
  console.log(`\n${passed} passed, ${failed} failed, ${skips} skipped (of ${results.length})${ok ? (skips ? ` - no failures, ${skips} SKIPPED` : ' - ALL PASS') : ''}`);
  console.log(`logs: ${workdir}`);
  setTimeout(() => process.exit(ok ? 0 : 1), 300);
}
main();
