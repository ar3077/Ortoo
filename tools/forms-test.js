// forms-test.js — the forms viewer, with the LAXNORTHEAST forms in forms\.
//
//   node tools/forms-test.js [workdir] [--skip-samples]   (--skip-lax: the same)
//
// 0. Data-folder forms (always run; a small made-up form, no LAXNORTHEAST
//    file needed): a scratch copy of the app WITHOUT forms\ (HTTP 3162; modem
//    ports 8873-8875 with nothing on them) whose data folder (the folder of its
//    settings.json) has forms\: a received "Ortoo Test Note" opens in the
//    form from the data folder; the same form in the app's forms\ and the
//    data folder's: the data folder's wins; no forms anywhere: the file opens
//    as readable fields with the banner "No forms installed: shown as fields."
// 1. Viewer, the forms in forms\ (always run; made-up files only): a scratch
//    Ortoo (HTTP 3161; modem ports 8870-8872 with nothing on them, so it never
//    goes online) gets a Deliveries list of "received" files, and headless Edge
//    (CDP 9361) opens each one in Ortoo's own viewer and reads the fields
//    inside the sandboxed form frame:
//    view-hostile  an ICS 213 with hostile values: shown as text, nothing runs
//    view-noform   a HAvBED without a "form" value: matched by its file name
// 2. The real samples in tools/test-files/forms (git-ignored: real traffic),
//    view-existing: each opens in its form. Without them, or with
//    --skip-samples, SKIPPED, not failed.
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
const SKIP_SAMPLES = ARGS.includes('--skip-samples') || ARGS.includes('--skip-lax');
const workdir = ARGS.find((a) => !a.startsWith('--')) || fs.mkdtempSync(path.join(os.tmpdir(), 'ortoo-forms-test-'));
// The real sample files (git-ignored, real traffic): only on a PC that has them.
const HAVE_SAMPLES = !SKIP_SAMPLES && fs.existsSync(SAMPLES);
const SAMPLE_SCENARIOS = [['view-existing', 'the real sample files open in their forms']];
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
// The forms in forms\ as forms.json lists them: "<form> · <version>" is the viewer's title.
const REG = JSON.parse(fs.readFileSync(path.join(REPO, 'forms', 'forms.json'), 'utf8').replace(/^\uFEFF/, '')).forms;
const regOf = (form) => REG.find((e) => e.form === form) || {};
const ICS213 = 'ICS 213 General Message';
// Made-up files (no real traffic). An ICS 213 with markup and script in its text fields.
const HOSTILE_TEXT = {
  'incident-name': '<img src=x onerror="window.__pwned=1">',
  'to-name': '"><script>window.__pwned=1</script>',
  'from-name': '</textarea><b>X</b>',
  subject: '<svg onload="window.__pwned=1">',
  'message-content': '</textarea><img src=x onerror="window.__pwned=1">',
};
const HOSTILE = {
  form: ICS213, version: regOf(ICS213).version,
  messageDetails: {
    incidentName: HOSTILE_TEXT['incident-name'], to: HOSTILE_TEXT['to-name'], from: HOSTILE_TEXT['from-name'],
    subject: HOSTILE_TEXT.subject, date: '', time: '', message: HOSTILE_TEXT['message-content'],
  },
};
// A HAvBED without a "form" value: matched by "HAvBED" in its file name.
const NOFORM = { version: regOf('LA County HAvBED').version, referenceNo: 'REF-77', hospital: 'Test Hospital', comments: 'made-up for forms-test', reporter: { name: 'Pat Test' } };

let srv; let edge;
async function run() {
  out(`workdir ${workdir}${HAVE_SAMPLES ? '' : `; sample scenarios skipped (${SKIP_SAMPLES ? '--skip-samples' : 'no tools/test-files/forms'})`}`);
  // Edge first: launchEdge() takes about 1 s (its process snapshot), and Edge
  // starting that long after the server made view-existing time out on one
  // sample 3 runs in 4 (not understood yet; with Edge first, 4 in 4 passed).
  edge = launchEdge({ cdp: CDP, profile: path.join(workdir, 'edge') });
  const ids = startFormsOrtoo();
  await connectEdge();
  await dataFormScenarios();
  await formsScenarios(ids);
}

// The scratch Ortoo with the repo's own app folder and forms\.
function startFormsOrtoo() {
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
  if (HAVE_SAMPLES) for (const f of fs.readdirSync(SAMPLES).filter((n) => n.endsWith('.json'))) ids[f] = addRow(f, fs.readFileSync(path.join(SAMPLES, f), 'utf8'));
  ids.hostile = addRow('20261204_1300_UTC_ICS213_hostile_N0BAD.json', JSON.stringify(HOSTILE, null, 2));
  ids.noForm = addRow('20261204_1310_UTC_HAvBED_V08_TST_Test_Hospital_N0FRM.json', JSON.stringify(NOFORM, null, 2));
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

// The viewer on the forms in forms\ (made-up files), then the real samples if present.
async function formsScenarios(ids) {
  await openPage(HTTP);

  await scenario('view-hostile', 'an ICS 213 with hostile values: shown as plain text, read-only, no markup or script runs', async () => {
    const v = await view(ids.hostile);
    const f = v.snap.fields;
    const e = regOf(ICS213);
    check(v.title === `${e.form} · ${e.version}`, `viewer title "${v.title}"`);
    const wrong = Object.entries(HOSTILE_TEXT).filter(([k, s]) => !f[k] || f[k].value !== s);
    check(!wrong.length, `markup shown literally as field text${wrong.length ? `; wrong: ${wrong.map(([k]) => `${k}="${f[k] && f[k].value}"`).join(', ')}` : ''}`);
    const html = fs.readFileSync(path.join(REPO, 'forms', e.file), 'utf8');
    const imgs = (html.match(/<img\b/gi) || []).length;
    const scripts = (html.match(/<script\b/gi) || []).length + 1;
    check(v.snap.imgs === imgs && !v.snap.pwned && v.snap.scripts <= scripts, `no <img> added, nothing ran (${v.snap.imgs} img, ${v.snap.scripts} scripts: the form's ${scripts - 1} and the loader's)`);
    check(Object.keys(HOSTILE_TEXT).every((k) => f[k].readOnly) && !v.snap.buttons.length, `those fields read-only, no buttons shown (${JSON.stringify(v.snap.buttons)})`);
  });

  await scenario('view-noform', 'no "form" value: a HAvBED matched by "HAvBED" in its file name', async () => {
    const v = await view(ids.noForm);
    const e = regOf('LA County HAvBED');
    check(v.title === `${e.form} · ${e.version}`, `viewer title "${v.title}"`);
    check(Object.values(v.snap.fields).some((x) => x.value === NOFORM.comments), 'its comments shown in the form');
  });

  if (!HAVE_SAMPLES) {
    await closeView();
    SAMPLE_SCENARIOS.forEach(([name, title]) => skipped(name, title, SKIP_SAMPLES ? '--skip-samples' : 'no tools/test-files/forms'));
    return;
  }
  await scenario('view-existing', 'the real sample files still open in their forms', async () => {
    for (const f of Object.keys(ids).filter((k) => k.endsWith('.json') && !/Check(In|Out)/.test(k))) {
      const v = await view(ids[f]);
      const filled = Object.values(v.snap.fields).filter((x) => x.value).length;
      check(filled > 3 && / · /.test(v.title), `${f.slice(0, 48)}…: "${v.title}", ${filled} fields filled`);
    }
  });
  await closeView();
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
  const icsId = addRow('20261204_1210_UTC_ICS213_N0ABC.json', JSON.stringify({ form: ICS213, version: 'V08', messageDetails: { from: 'N0ABC', subject: 'Test' } }, null, 2));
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
    for (const [id, what, value] of [[icsId, 'an ICS 213', /N0ABC/], [noteId, 'a Test Note', /Hello/]]) {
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
