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
//    shipped       (forms ship 1) forms\ holds K6OLI's six LAXNORTHEAST forms V10
//                  as they are at f4177c8 (git blob ids = his, the pin file
//                  forms\LAXNORTHEAST-SOURCE.txt says so), his MIT licence as
//                  LICENSE-LAXNORTHEAST.txt, forms.json = those six (form, file,
//                  version V10, token = the form's FORM_NAME); no Check-In/Out
//    view-v10      each of the six: a made-up file, made by the form itself (its
//                  own buildJSON after every text field got a marker), opens
//                  in its form: every marker shown, read-only, nothing to click,
//                  export or import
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
const HIS_COMMIT = 'f4177c80f8a69d15c118b1a637636f258e1d0c6b';
const SHIPPED_VERSION = 'V10';
// [file, JSON "form", forms.json name, token (= the form's FORM_NAME), his git blob id]
const SHIPPED = [
  ['LAXNORTHEAST_EDCAPACITYPOLL.html', 'LA County MCI ED Capacity Poll', 'ED Capacity Poll', 'EDC', '22bf994ef1805c76c0a5c589e414190e491a0bfc'],
  ['LAXNORTHEAST_HAvBED.html', 'LA County HAvBED', 'HAvBED', 'HAvBED', '46d5eeacffca8ac03e6f5497420613b1253a3e2c'],
  ['LAXNORTHEAST_ICS213.html', 'ICS 213 General Message', 'ICS 213', 'ICS213', 'a1037fc350e7540a0d19210265624b3ea47928be'],
  ['LAXNORTHEAST_ICS214.html', 'ICS214', 'ICS 214', 'ICS214', 'ada02d17631791240283bf5cf30ec5bb84c16783'],
  ['LAXNORTHEAST_ResourceRequest.html', 'LA County Medical Resource Request', 'Resource Request', 'ResourceRequest', '0a0da2caa9ddbaafb45378bdb5ce5fac6a440c03'],
  ['LAXNORTHEAST_SitRep.html', 'SitRep \u2014 Situation Report', 'SitRep', 'SitRep', 'f290284802380db3059cdf41beacf0878419bb5d'],
];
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
  await scenario('shipped', `forms\\ holds K6OLI's six LAXNORTHEAST forms ${SHIPPED_VERSION} unchanged (blob ids = his at ${HIS_COMMIT.slice(0, 7)}), his MIT licence, the pin file; forms.json lists exactly them; no Check-In/Out`, async () => {
    const names = fs.readdirSync(FORMS_DIR);
    const lax = names.filter((n) => /^LAXNORTHEAST_.*\.html$/i.test(n)).sort();
    const want = SHIPPED.map((s) => s[0]).sort();
    check(JSON.stringify(lax) === JSON.stringify(want), `the form files are his six: ${lax.join(', ')}`);
    check(!names.some((n) => /check-?(in|out)/i.test(n)), `no Check-In / Check-Out file (${names.filter((n) => /check/i.test(n)).join(', ') || 'none'})`);
    for (const [file, form, , token, blob] of SHIPPED) {
      const p = path.join(FORMS_DIR, file);
      if (!fs.existsSync(p)) { check(false, `${file}: missing`); continue; }
      const got = blobId(p);
      check(got === blob, `${file}: blob ${got.slice(0, 12)} = his ${blob.slice(0, 12)} (unchanged)`);
      const html = fs.readFileSync(p, 'utf8');
      const ver = (/const FORM_VERSION\s*=\s*'([^']*)'/.exec(html) || [])[1];
      const name = (/const FORM_NAME\s*=\s*'([^']*)'/.exec(html) || [])[1];
      const f = (/\bform\s*:\s*(['"])(.*?)\1/.exec(html) || [])[2];
      check(ver === SHIPPED_VERSION && name === token && f === form, `${file}: FORM_VERSION ${ver}, FORM_NAME ${name}, JSON form "${f}"`);
    }
    const reg = REG.map((e) => `${e.file}|${e.form}|${e.name}|${e.version}|${e.token}`).sort();
    const regWant = SHIPPED.map(([file, form, name, token]) => `${file}|${form}|${name}|${SHIPPED_VERSION}|${token}`).sort();
    check(JSON.stringify(reg) === JSON.stringify(regWant), `forms.json lists exactly the six, ${SHIPPED_VERSION}, token = FORM_NAME${JSON.stringify(reg) === JSON.stringify(regWant) ? '' : ` (has: ${reg.join('; ')})`}`);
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
    const readme = fs.readFileSync(path.join(FORMS_DIR, 'README.md'), 'utf8');
    check(readme.includes('Oliver K6OLI') && readme.includes(HIS_REPO) && readme.includes(PIN_FILE) && readme.includes(LICENSE_FILE),
      'forms\\README.md: the credit (Oliver K6OLI), his repo, the licence and the pin file');
  });
}

// (forms ship 1) A made-up file per shipped form, made by the form itself: opened as a
// file, every free-text field gets a marker, and the form's own buildJSON() writes the JSON.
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
        const j = buildJSON();
        return { json: typeof j === 'string' ? JSON.parse(j) : j, markers };
      })()`);
      const text = JSON.stringify(r.json);
      made[file] = { json: r.json, markers: r.markers.filter((m) => text.includes(`"${m}"`)), form };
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
    }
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
