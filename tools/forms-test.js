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
//    shipped       (forms ship 1; 0.1.10 A) forms\ holds K6OLI's eight LAXNORTHEAST
//                  forms V10 as they are at aa0f57e (git blob ids = his, the pin
//                  file forms\LAXNORTHEAST-SOURCE.txt says so), his MIT licence as
//                  LICENSE-LAXNORTHEAST.txt, forms.json = those eight (form, file,
//                  version V10, token = the form's FORM_NAME, updated = its
//                  FORM_UPDATED; DYFI, whose JSON has no "form": formVersion);
//                  not Ortoo's old Check-In / Check-Out
//    view-v10      each of the eight: a made-up EXERCISE file, made by the form
//                  itself (its own buildJSON after every text field got a marker
//                  and EXERCISE was picked), opens in its form: every marker shown,
//                  read-only, nothing to click, export or import, no editing aid
//                  (quick selects, DYFI's language box); his EXERCISE bar shows on
//                  screen and on paper (print media)
//    view-real     an ICS 213 REAL EVENT file: REAL EVENT picked, no EXERCISE bar
//    view-old-ics213  an ICS 213 file from before aa0f57e (no eventType): no red
//                  "Please select EXERCISE or REAL EVENT." in the viewer
//    view-required  (0.1.10 B) an ICS 213 file with To, From and Call sign empty:
//                  none of its red "is required" lines (.error-msg) in the viewer;
//                  view-v10 checks the same in all eight
//    view-dyfi-name  DYFI files (no "form"): "DYFI.json" (as Winlink sends it)
//                  opens in DYFI; renamed, by its "form_version", which counts
//                  before a token in the name (DYFI's names hold the typed id:
//                  "..._DYFI_HAvBED-drill-3_..."); renamed without one: readable
//                  fields
//    view-v08      a V08 HAvBED file in the V10 form: the version banner
//    view-edc-token  ED Capacity Poll files without "form": "..._MCI_EDC_..."
//                  (older) and "..._EDC_..." (V10) both match it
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
const crypto = require('crypto');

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
  // Inputs without an id (table rows: ICS 214's resources and activity log, Resource Request's items).
  const rows = [...document.querySelectorAll('input:not([id]), textarea:not([id])')].filter((el) => el.type !== 'file' && el.type !== 'radio')
    .map((el) => ({ value: el.value, readOnly: el.readOnly, visible: vis(el), type: el.type }));
  const radios = {};
  document.querySelectorAll('input[type=radio]').forEach((r) => { if (r.checked) radios[r.name] = r.value; });
  const choices = {};
  document.querySelectorAll('input[type=radio]').forEach((r) => { (choices[r.name] = choices[r.name] || []).push(r.value); });
  const labels = [...document.querySelectorAll('label[for], .group-label')].map((l) => l.textContent.trim());
  return {
    fields, rows, radios, choices, labels,
    title: document.title,
    h1: (document.querySelector('h1') || {}).textContent,
    headerText: (document.querySelector('header') || {}).textContent,
    buttons: [...document.querySelectorAll('button, input[type=submit]')].filter(vis).map((b) => b.textContent || b.value),
    files: [...document.querySelectorAll('input[type=file]')].filter(vis).length,
    exportImport: [...document.querySelectorAll('.export-section, .import-section')].filter(vis).length,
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

// (forms ship 1) What ships: Oliver K6OLI's LAXNORTHEAST forms (MIT), unchanged, at this commit.
const HIS_REPO = 'https://github.com/K6OLI/LAXNORTHEAST-FORMS';
const HIS_COMMIT = 'aa0f57e03b62e09bda7ba56bd0f8a8f1af6bbd11';
const SHIPPED_VERSION = 'V10';
const SHIPPED_UPDATED = '2026-12-22'; // every form's FORM_UPDATED at aa0f57e
const DYFI_FORM_VERSION = 'DYFI Winlink form'; // DYFI's JSON has no "form": its "form_version" starts so
// [file, forms.json "form", forms.json name, token (= the form's FORM_NAME), his git blob id,
//  the "form" value the form writes into its JSON (null: none, DYFI)]
const SHIPPED = [
  ['LAXNORTHEAST_EDCAPACITYPOLL.html', 'LA County MCI ED Capacity Poll', 'ED Capacity Poll', 'EDC', '7eada50fb517a18742a49d131cbb136bd7474419', 'LA County MCI ED Capacity Poll'],
  ['LAXNORTHEAST_HAvBED.html', 'LA County HAvBED', 'HAvBED', 'HAvBED', '9577ad6d8d5338e390b96d2b7326de20df325987', 'LA County HAvBED'],
  ['LAXNORTHEAST_ICS213.html', 'ICS 213 General Message', 'ICS 213', 'ICS213', '092e5969d4997c6df9d7a54e975a12575fb6cc72', 'ICS 213 General Message'],
  ['LAXNORTHEAST_ICS214.html', 'ICS214', 'ICS 214', 'ICS214', '49f4faada2bba3a872898e966ea6ace6f51f488d', 'ICS214'],
  ['LAXNORTHEAST_ResourceRequest.html', 'LA County Medical Resource Request', 'Resource Request', 'ResourceRequest', 'cca4b752d6fac2eefa39e19b1e38dc574d305f6c', 'LA County Medical Resource Request'],
  ['LAXNORTHEAST_SitRep.html', 'SitRep \u2014 Situation Report', 'SitRep', 'SitRep', 'de2ce13933b7f5f8602781e0bbcb83d6ac026d63', 'SitRep \u2014 Situation Report'],
  ['LAXNORTHEAST_CheckInOut.html', 'LAXNORTHEAST Check-In/Check-Out', 'Check-In / Check-Out', 'CheckInOut', '04dc82d75ed25fcf5af71d06d68e7bba5b790252', 'LAXNORTHEAST Check-In/Check-Out'],
  ['LAXNORTHEAST_DYFI.html', 'DYFI - Did You Feel It?', 'DYFI', 'DYFI', 'd7ce49c8c4caf45dc9297a816bdac7625fa63ce9', null],
];
const DYFI_FILE = 'LAXNORTHEAST_DYFI.html';
const ICS213_FILE = 'LAXNORTHEAST_ICS213.html';
const LICENSE_FILE = 'LICENSE-LAXNORTHEAST.txt';
const HIS_LICENSE_BLOB = '613a926949e89aaebe8a2d7a43db5cc901909c3b'; // his LICENSE
const PIN_FILE = 'LAXNORTHEAST-SOURCE.txt';
// git's blob id of a text file as git stores it (LF): the same with core.autocrlf true or false.
const blobId = (file) => {
  const b = Buffer.from(fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n'), 'utf8');
  return crypto.createHash('sha1').update(`blob ${b.length}\0`).update(b).digest('hex');
};
const FORMS_DIR = path.join(REPO, 'forms');

let srv; let edge;
async function run() {
  out(`workdir ${workdir}${HAVE_SAMPLES ? '' : `; sample scenarios skipped (${SKIP_SAMPLES ? '--skip-samples' : 'no tools/test-files/forms'})`}`);
  // Edge first: launchEdge() takes about 1 s (its process snapshot), and Edge
  // starting that long after the server made view-existing time out on one
  // sample 3 runs in 4 (not understood yet; with Edge first, 4 in 4 passed).
  edge = launchEdge({ cdp: CDP, profile: path.join(workdir, 'edge') });
  await connectEdge();
  await shippedScenario();
  const made = await makeV10Files();
  const ids = startFormsOrtoo(made);
  await dataFormScenarios();
  await formsScenarios(ids, made);
}

// (forms ship 1) The files in forms\: his, unchanged, listed as they are.
async function shippedScenario() {
  await scenario('shipped', `forms\\ holds K6OLI's eight LAXNORTHEAST forms ${SHIPPED_VERSION} unchanged (blob ids = his at ${HIS_COMMIT.slice(0, 7)}), his MIT licence, the pin file; forms.json lists exactly them; not Ortoo's old Check-In / Check-Out`, async () => {
    const names = fs.readdirSync(FORMS_DIR);
    const lax = names.filter((n) => /^LAXNORTHEAST_.*\.html$/i.test(n)).sort();
    const want = SHIPPED.map((s) => s[0]).sort();
    check(JSON.stringify(lax) === JSON.stringify(want), `the form files are his eight: ${lax.join(', ')}`);
    // (0.1.10 A) his Check-In / Check-Out ships; Ortoo's own old two (removed 12-14) do not
    check(!names.some((n) => /^LAXNORTHEAST_Check(In|Out)\.html$/i.test(n)) && !REG.some((e) => /^Check-(In|Out)$/.test(e.form)),
      `not Ortoo's old Check-In / Check-Out (no LAXNORTHEAST_CheckIn.html / _CheckOut.html, no form "Check-In" / "Check-Out": ${names.filter((n) => /check/i.test(n)).join(', ') || 'none'})`);
    for (const [file, , , token, blob, jsonForm] of SHIPPED) {
      const p = path.join(FORMS_DIR, file);
      if (!fs.existsSync(p)) { check(false, `${file}: missing`); continue; }
      const got = blobId(p);
      check(got === blob, `${file}: blob ${got.slice(0, 12)} = his ${blob.slice(0, 12)} (unchanged)`);
      const html = fs.readFileSync(p, 'utf8');
      const ver = (/const FORM_VERSION\s*=\s*'([^']*)'/.exec(html) || [])[1];
      const name = (/const FORM_NAME\s*=\s*'([^']*)'/.exec(html) || [])[1];
      const upd = (/const FORM_UPDATED\s*=\s*'([^']*)'/.exec(html) || [])[1];
      const f = (/\bform\s*:\s*(['"])(.*?)\1/.exec(html) || [])[2];
      const jsonOk = jsonForm ? f === jsonForm : f === undefined && html.includes(`form_version', \`${DYFI_FORM_VERSION} Ver`);
      check(ver === SHIPPED_VERSION && name === token && upd === SHIPPED_UPDATED && jsonOk,
        `${file}: FORM_VERSION ${ver}, FORM_NAME ${name}, FORM_UPDATED ${upd}, JSON form ${jsonForm ? `"${f}"` : `none (${f === undefined ? 'none' : `"${f}"`}), form_version "${DYFI_FORM_VERSION} Ver..."`}`);
    }
    const reg = REG.map((e) => `${e.file}|${e.form}|${e.name}|${e.version}|${e.token}|${e.updated}|${e.formVersion || ''}`).sort();
    const regWant = SHIPPED.map(([file, form, name, token, , jsonForm]) => `${file}|${form}|${name}|${SHIPPED_VERSION}|${token}|${SHIPPED_UPDATED}|${jsonForm ? '' : DYFI_FORM_VERSION}`).sort();
    check(JSON.stringify(reg) === JSON.stringify(regWant), `forms.json lists exactly the eight, ${SHIPPED_VERSION}, token = FORM_NAME, updated ${SHIPPED_UPDATED}, DYFI's formVersion "${DYFI_FORM_VERSION}"${JSON.stringify(reg) === JSON.stringify(regWant) ? '' : ` (has: ${reg.join('; ')})`}`);
    const lic = path.join(FORMS_DIR, LICENSE_FILE);
    const licText = fs.existsSync(lic) ? fs.readFileSync(lic, 'utf8') : '';
    check(licText && blobId(lic) === HIS_LICENSE_BLOB && /^MIT License/.test(licText) && licText.includes('Copyright (c) 2026 Oliver K6OLI'),
      `forms\\${LICENSE_FILE}: his LICENSE, verbatim (MIT, Copyright (c) 2026 Oliver K6OLI)`);
    const pinPath = path.join(FORMS_DIR, PIN_FILE);
    const pin = fs.existsSync(pinPath) ? fs.readFileSync(pinPath, 'utf8') : '';
    const pinned = Object.fromEntries([...pin.matchAll(/^([0-9a-f]{40}) {2}(\S+)/gm)].map((m) => [m[2], m[1]]));
    const pinWant = Object.fromEntries([...SHIPPED.map((s) => [s[0], s[4]]), [LICENSE_FILE, HIS_LICENSE_BLOB]]);
    check(pin && !/[^\x00-\x7F]/.test(pin) && pin.includes(HIS_REPO) && pin.includes(HIS_COMMIT)
      && JSON.stringify(Object.entries(pinned).sort()) === JSON.stringify(Object.entries(pinWant).sort()),
    `forms\\${PIN_FILE}: ASCII, his repo and commit, one "<blob>  <file>" line per form and the licence (${Object.keys(pinned).length} lines)`);
    // (0.1.10 B) forms\approved.json: the built-in set (2) is exactly these files, as git stores
    // them (LF: the SHA-256 the forms update checks downloads against), and forms.json's forms.
    let ap = null;
    try { ap = JSON.parse(fs.readFileSync(path.join(FORMS_DIR, 'approved.json'), 'utf8')); } catch (e) { check(false, `forms\\approved.json: ${e.message}`); }
    if (ap) {
      const lf = (p) => Buffer.from(fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n'), 'utf8');
      const filesWant = [...SHIPPED.map((s) => s[0]).sort().map((file) => ({ file })), { file: LICENSE_FILE, from: 'LICENSE' }]
        .map((f) => { const b = lf(path.join(FORMS_DIR, f.file)); return { ...f, bytes: b.length, sha256: crypto.createHash('sha256').update(b).digest('hex') }; });
      check(ap.format === 1 && ap.set === 2 && ap.repo === 'K6OLI/LAXNORTHEAST-FORMS' && ap.commit === HIS_COMMIT && ap.date === SHIPPED_UPDATED && ap.minOrtoo === '0.1.10',
        `forms\\approved.json: format 1, set 2, his repo, commit ${HIS_COMMIT.slice(0, 7)}, date ${SHIPPED_UPDATED}, minOrtoo 0.1.10 (${JSON.stringify({ set: ap.set, commit: ap.commit, date: ap.date, minOrtoo: ap.minOrtoo })})`);
      check(JSON.stringify(ap.files) === JSON.stringify(filesWant), `forms\\approved.json: the eight forms and the licence (from LICENSE), each its bytes and SHA-256 as git stores it (${(ap.files || []).length} files)`);
      check(JSON.stringify(ap.forms) === JSON.stringify(REG), 'forms\\approved.json: its forms = forms.json\'s');
      check(JSON.stringify(ap.leftOut) === JSON.stringify(['LAXNORTHEAST_Forms_Guide.md', '*.txt']), `forms\\approved.json: leftOut ${JSON.stringify(ap.leftOut)}`);
    }
    const readme = fs.readFileSync(path.join(FORMS_DIR, 'README.md'), 'utf8');
    check(readme.includes('approved.json') && readme.includes('forms-k6oli'), 'forms\\README.md: approved.json and forms-k6oli');
    check(readme.includes('Oliver K6OLI') && readme.includes(HIS_REPO) && readme.includes(PIN_FILE) && readme.includes(LICENSE_FILE),
      'forms\\README.md: the credit (Oliver K6OLI), his repo, the licence and the pin file');
  });
}

// (forms ship 1) A made-up file per shipped form, made by the form itself: opened as a
// file, every free-text field gets a marker, EXERCISE is picked (0.1.10 A: all eight have the
// choice), and the form's own buildJSON() writes the JSON.
async function makeV10Files() {
  const made = {};
  for (const [file, form] of SHIPPED) {
    const p = path.join(FORMS_DIR, file);
    if (!fs.existsSync(p)) { made[file] = { error: 'no such file in forms\\' }; continue; }
    try {
      await send('Page.navigate', { url: `file:///${p.replace(/\\/g, '/')}` });
      await waitFor(() => evalIn("document.readyState === 'complete' && typeof buildJSON === 'function'"), 10000, `${file} loaded`);
      await sleep(300);
      const r = await evalIn(`(() => {
        let i = 0;
        const markers = [];
        document.querySelectorAll('input, textarea').forEach((el) => {
          const type = el.tagName === 'TEXTAREA' ? 'textarea' : (el.getAttribute('type') || 'text').toLowerCase();
          if (!['text', 'textarea', 'email', 'tel', 'search', 'url'].includes(type) || el.readOnly || el.disabled) return;
          const m = 'ZQ' + String(++i).padStart(3, '0');
          el.value = m;
          markers.push(m);
        });
        const ex = document.getElementById('event-exercise');
        if (ex) { ex.checked = true; ex.dispatchEvent(new Event('change', { bubbles: true })); }
        const j = buildJSON();
        return { json: typeof j === 'string' ? JSON.parse(j) : j, markers, exercise: !!ex };
      })()`);
      const text = JSON.stringify(r.json);
      made[file] = { json: r.json, markers: r.markers.filter((m) => text.includes(`"${m}"`)), form, exercise: r.exercise };
    } catch (err) {
      made[file] = { error: err.message };
    }
  }
  return made;
}

// The scratch Ortoo with the repo's own app folder and forms\.
function startFormsOrtoo(made) {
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
  // (forms ship 1) The made-up V10 files, a V08 HAvBED, and two ED Capacity Poll names without "form".
  for (const [file, , , token] of SHIPPED) {
    const m = made[file];
    if (m && m.json) ids[`v10:${file}`] = addRow(`20261214_1200_UTC_${token}_${SHIPPED_VERSION}_TST_Test_N0FRM.json`, JSON.stringify(m.json, null, 2));
  }
  // (0.1.10 A) an ICS 213 REAL EVENT; an ICS 213 from before aa0f57e (no eventType); DYFI files
  // without a "form": named as Winlink sends it, renamed (its form_version), renamed without one.
  const ics = made[ICS213_FILE] && made[ICS213_FILE].json;
  if (ics) ids.real = addRow('20261222_1200_UTC_ICS213_Real_N0FRM.json', JSON.stringify({ ...ics, eventType: 'REAL EVENT' }, null, 2));
  // (0.1.10 B item 3) To, From and Call sign empty: ICS 213 checks them on import
  ids.emptyIcs = addRow('20261231_1200_UTC_ICS213_Empty_N0FRM.json', JSON.stringify({ form: ICS213, version: SHIPPED_VERSION, eventType: 'EXERCISE', messageDetails: { to: '', from: '', subject: 'to and from left empty', message: 'no call sign' } }, null, 2));
  ids.oldIcs = addRow('20261210_1200_UTC_ICS213_Old_N0FRM.json', JSON.stringify({ form: ICS213, version: SHIPPED_VERSION, messageDetails: { to: 'Net Control', from: 'Pat Test', subject: 'made before aa0f57e', message: 'no eventType' } }, null, 2));
  const dyfi = made[DYFI_FILE] && made[DYFI_FILE].json;
  if (dyfi) {
    ids.dyfiWinlink = addRow('DYFI.json', JSON.stringify(dyfi, null, 2));
    ids.dyfiRenamed = addRow('quake report N0FRM.json', JSON.stringify(dyfi, null, 2));
    // (review) DYFI's own file name holds the typed event / exercise id: one that is another form's token
    ids.dyfiClash = addRow('EXERCISE_20261231_1200_UTC_DYFI_HAvBED-drill-3_N0FRM.json', JSON.stringify(dyfi, null, 2));
    const { form_version: _fv, ...noVersion } = dyfi;
    ids.dyfiBare = addRow('quake report 2 N0FRM.json', JSON.stringify(noVersion, null, 2));
  }
  ids.v08 = addRow('20261204_1400_UTC_HAvBED_V08_TST_Test_Hospital_N0FRM.json', JSON.stringify({ form: 'LA County HAvBED', version: 'V08', hospital: 'Test Hospital', comments: 'a V08 file' }, null, 2));
  ids.edcOld = addRow('20261204_1320_UTC_MCI_EDC_TST_Test_Hospital_N0FRM.json', JSON.stringify({ version: 'V01', hospital: 'Test Hospital', comments: 'edc old name' }, null, 2));
  ids.edcNew = addRow('20261214_1330_UTC_EDC_V10_TST_Test_Hospital_N0FRM.json', JSON.stringify({ version: SHIPPED_VERSION, hospital: 'Test Hospital', comments: 'edc new name' }, null, 2));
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

// (0.1.10 A) His EXERCISE bar in the form frame: { shown, text } (null: none), and its editing
// aids still shown in the viewer (quick selects, DYFI's language box, the red "Please select
// EXERCISE or REAL EVENT.").
const BANNER = `(() => { const b = document.getElementById('exercise-banner'); if (!b) return null;
  const r = b.getBoundingClientRect(); return { shown: getComputedStyle(b).display !== 'none' && r.height > 0, text: b.textContent.trim() }; })()`;
// (0.1.10 B item 3) every red "is required" line (.error-msg) shown in the viewer: its id or text.
const REQUIRED = `[...document.querySelectorAll('.error-msg')].filter((e) => !!(e.offsetParent || e.getClientRects().length)).map((e) => e.id || e.textContent.trim())`;
const AIDS = `['lang-select', 'hospital-quick-select', 'facility-quick-select', 'event-type-error']
  .filter((id) => { const e = document.getElementById(id); return e && !!(e.offsetParent || e.getClientRects().length); })`;
// The bar on screen and with print media (as Print and Print Form lay it out).
async function bannerIn(frame) {
  const media = async (m) => {
    await send('Emulation.setEmulatedMedia', { media: m });
    if (frame.sessionId) await send('Emulation.setEmulatedMedia', { media: m }, frame.sessionId);
    await sleep(150);
  };
  const screen = await evalIn(BANNER, frame);
  await media('print');
  const paper = await evalIn(BANNER, frame).finally(() => media(''));
  return { screen, paper };
}

// The viewer on the forms in forms\ (made-up files), then the real samples if present.
async function formsScenarios(ids, made) {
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

  // (forms ship 1)
  await scenario('view-v10', `each shipped form: a made-up ${SHIPPED_VERSION} file (made by the form's own buildJSON) opens in it: every value shown, read-only, nothing to click, export or import`, async () => {
    for (const [file, form] of SHIPPED) {
      const m = made[file];
      if (!m || !m.json) { check(false, `${file}: no made-up file (${m ? m.error : 'none'})`); continue; }
      check(m.exercise && /^exercise$/i.test(m.json.eventType || ''), `${file}: the form has EXERCISE / REAL EVENT; the file says ${JSON.stringify(m.json.eventType)}`);
      const id = ids[`v10:${file}`];
      const v = await view(id).catch((err) => ({ title: `(${err.message})`, banners: [], snap: null }));
      if (!v.snap) { check(false, `${file}: not opened in its form ${v.title}`); continue; }
      const all = [...Object.entries(v.snap.fields), ...v.snap.rows.map((x, i) => [`(row input ${i + 1})`, x])];
      const vals = new Set(all.map(([, x]) => x.value));
      const missing = m.markers.filter((k) => !vals.has(k));
      const editable = all.filter(([, x]) => x.visible && x.type !== 'checkbox' && !x.readOnly).map(([k]) => k);
      check(v.title === `${form} · ${SHIPPED_VERSION}` && !v.banners.length, `${file}: viewer "${v.title}", no banner`);
      check(m.markers.length > 0 && !missing.length, `${file}: all ${m.markers.length} values from the file shown${missing.length ? `; missing ${missing.join(', ')}` : ''}`);
      check(!editable.length && !v.snap.buttons.length && !v.snap.files && !v.snap.exportImport,
        `${file}: read-only, nothing to click, export or import (editable ${JSON.stringify(editable)}, buttons ${JSON.stringify(v.snap.buttons)}, file inputs ${v.snap.files}, export/import ${v.snap.exportImport})`);
      const aids = await evalIn(AIDS, v.frame);
      check(!aids.length, `${file}: no editing aid shown (${aids.join(', ') || 'none'})`);
      const req = await evalIn(REQUIRED, v.frame);
      check(!req.length, `${file}: no red "is required" line (${req.join(', ') || 'none'})`);
      check(v.snap.radios['event-type'] === 'EXERCISE', `${file}: EXERCISE picked in the form (${JSON.stringify(v.snap.radios['event-type'])})`);
      const b = await bannerIn(v.frame);
      check(b.screen && b.screen.shown && /EXERCISE \/ DRILL/.test(b.screen.text) && b.paper && b.paper.shown,
        `${file}: his EXERCISE bar on screen and on paper (${JSON.stringify(b)})`);
    }
  });

  // (0.1.10 A)
  await scenario('view-real', 'an ICS 213 REAL EVENT file: REAL EVENT picked, no EXERCISE bar', async () => {
    if (!ids.real) { check(false, 'no ICS 213 file was made'); return; }
    const v = await view(ids.real);
    const b = await bannerIn(v.frame);
    check(v.snap.radios['event-type'] === 'REAL EVENT' && !v.banners.length, `REAL EVENT picked (${JSON.stringify(v.snap.radios)}), no banner of Ortoo's (${JSON.stringify(v.banners)})`);
    check(b.screen && !b.screen.shown && b.paper && !b.paper.shown, `no EXERCISE bar on screen or paper (${JSON.stringify(b)})`);
  });

  await scenario('view-old-ics213', 'an ICS 213 from before aa0f57e (no eventType): no red "Please select EXERCISE or REAL EVENT."', async () => {
    const v = await view(ids.oldIcs);
    const aids = await evalIn(AIDS, v.frame);
    const shown = Object.values(v.snap.fields).some((x) => x.value === 'made before aa0f57e');
    check(v.title === `${ICS213} · ${SHIPPED_VERSION}` && shown, `"${v.title}", its subject shown (${shown})`);
    check(!aids.includes('event-type-error'), `no red line (shown: ${aids.join(', ') || 'none'})`);
    check(v.snap.radios['event-type'] === undefined, `neither EXERCISE nor REAL EVENT picked (${JSON.stringify(v.snap.radios)})`);
  });

  // (0.1.10 B item 3)
  await scenario('view-required', 'an ICS 213 with To, From and Call sign empty: no red "is required" line in the viewer', async () => {
    if (!ids.emptyIcs) { check(false, 'no ICS 213 file was made'); return; }
    const v = await view(ids.emptyIcs);
    const shown = Object.values(v.snap.fields).some((x) => x.value === 'to and from left empty');
    check(v.title === `${ICS213} · ${SHIPPED_VERSION}` && shown, `"${v.title}", its subject shown (${shown})`);
    const all = await evalIn("[...document.querySelectorAll('.error-msg')].map((e) => e.id)", v.frame);
    const req = await evalIn(REQUIRED, v.frame);
    check(all.includes('to-error') && all.includes('callsign-error') && !req.length, `none of ICS 213's ${all.length} red lines shown (${req.join(', ') || 'none'})`);
  });

  await scenario('view-dyfi-name', 'DYFI files (no "form"): "DYFI.json" opens in DYFI; renamed, by its form_version, also with another form\'s token in the name; renamed without one: readable fields', async () => {
    const e = regOf('DYFI - Did You Feel It?');
    if (!ids.dyfiWinlink) { check(false, 'no DYFI file was made'); return; }
    for (const [k, what] of [['dyfiWinlink', '"DYFI.json"'], ['dyfiRenamed', `renamed, "form_version": "${DYFI_FORM_VERSION} ..."`],
      ['dyfiClash', 'its id "HAvBED-drill-3" in the name (another form\'s token): by its form_version first']]) {
      const v = await view(ids[k]).catch((err) => ({ title: `(${err.message})`, snap: { fields: {} } }));
      const marks = made[DYFI_FILE].markers.filter((x) => !Object.values(v.snap.fields).some((f) => f.value === x));
      check(v.title === `${e.form} · ${e.version}` && !marks.length, `${what}: "${v.title}", every value shown${marks.length ? ` (missing ${marks.join(', ')})` : ''}`);
    }
    await closeView();
    await evalIn(`openView(${JSON.stringify(ids.dyfiBare)})`);
    await waitFor(() => evalIn("document.getElementById('dlg-view').open && !document.getElementById('view-generic').hidden"), 5000, 'fields view').catch(() => {});
    const st = await evalIn("({ frame: !!document.querySelector('#view-form iframe'), title: document.getElementById('view-title').textContent, generic: !document.getElementById('view-generic').hidden })");
    check(!st.frame && st.generic && st.title === 'quake report 2 N0FRM.json', `renamed, no form_version: readable fields (${JSON.stringify(st)})`);
    await closeView();
  });

  await scenario('view-v08', `a V08 HAvBED file in the ${SHIPPED_VERSION} form: the version banner`, async () => {
    const v = await view(ids.v08);
    const want = `This file is HAvBED V08; Ortoo has ${SHIPPED_VERSION}. Some fields may not display.`;
    check(v.title === `LA County HAvBED · ${SHIPPED_VERSION}` && v.banners.length === 1 && v.banners[0] === want, `"${v.title}", banner ${JSON.stringify(v.banners)}`);
    check(Object.values(v.snap.fields).some((x) => x.value === 'a V08 file'), 'its comments shown');
  });

  await scenario('view-edc-token', 'ED Capacity Poll files without "form": "..._MCI_EDC_..." and "..._EDC_..." both open in it', async () => {
    for (const [k, what] of [['edcOld', '_MCI_EDC_'], ['edcNew', '_EDC_']]) {
      const v = await view(ids[k]).catch((err) => ({ title: `(${err.message})` }));
      check(v.title === `LA County MCI ED Capacity Poll · ${SHIPPED_VERSION}`, `"${what}" in the name: "${v.title}"`);
    }
  });

  if (!HAVE_SAMPLES) {
    await closeView();
    SAMPLE_SCENARIOS.forEach(([name, title]) => skipped(name, title, SKIP_SAMPLES ? '--skip-samples' : 'no tools/test-files/forms'));
    return;
  }
  await scenario('view-existing', 'the real sample files still open in their forms', async () => {
    // Ortoo's own old Check-In / Check-Out samples ("_CheckIn_", "_CheckOut_"): those forms are gone.
    // (review) not his CheckInOut: a sample of it is opened like any other.
    const old = Object.keys(ids).filter((k) => k.endsWith('.json') && /_Check(In|Out)_/.test(k));
    if (old.length) out(`   (not opened: ${old.length} sample(s) of Ortoo's old Check-In / Check-Out)`);
    for (const f of Object.keys(ids).filter((k) => k.endsWith('.json') && !/_Check(In|Out)_/.test(k))) {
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
