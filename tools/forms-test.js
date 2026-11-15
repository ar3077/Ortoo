// forms-test.js — the forms viewer and the Check-In / Check-Out forms.
//
//   node tools/forms-test.js [workdir]
//
// 1. Viewer: a scratch Ortoo (HTTP 3161; modem ports 8870-8872 with nothing on
//    them, so it never goes online) gets a Deliveries list of "received" files:
//    every sample in tools/test-files/forms, a Check-In with hostile values, and
//    a Check-Out without a "form" value (matched by its file name). Headless
//    Edge (CDP 9361) opens each one in Ortoo's own viewer and reads the fields
//    inside the sandboxed form frame.
// 2. Standalone: each new form opened as a file (no Ortoo): click-to-fill date,
//    lat/lon -> MGRS and grid, MGRS -> lat/lon, range checks, save/load round
//    trip against the sample, the file name, and no network request at all.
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
const CDP = 9361;
const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const workdir = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), 'ortoo-forms-test-'));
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
    fields[el.id] = { value: el.value, readOnly: el.readOnly, visible: vis(el) };
  });
  const radios = {};
  document.querySelectorAll('input[type=radio]').forEach((r) => { if (r.checked) radios[r.name] = r.value; });
  const labels = [...document.querySelectorAll('label[for]')].map((l) => l.textContent.trim());
  return {
    fields, radios, labels,
    title: document.title,
    h1: (document.querySelector('h1') || {}).textContent,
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
const FIELD_OF = (d) => ({
  'incident-id': d.incidentId, 'date-time': d.station.dateTime, 'date-time-utc': d.station.dateTimeUTC, to: d.station.to,
  from: d.station.from, 'contact-name': d.station.contactName, operators: d.station.operators,
  location: d.location.location, latitude: d.location.latitude, longitude: d.location.longitude,
  mgrs: d.location.mgrs, 'grid-square': d.location.gridSquare, comments: d.comments,
});
const HOSTILE = {
  form: 'Check-In', version: 'V01',
  incidentId: '<img src=x onerror="window.__pwned=1">',
  station: { dateTime: '', dateTimeUTC: '', to: '"><script>window.__pwned=1</script>', from: '</textarea><b>X</b>', contactName: 42, operators: { a: 1 } },
  session: { type: '<b>EXERCISE</b>', service: 'AMATEUR', band: null, session: 'VardeFM' },
  location: { location: '<svg onload="window.__pwned=1">', latitude: '999', longitude: 'abc', mgrs: '<i>', gridSquare: '' },
  comments: '</textarea><img src=x onerror="window.__pwned=1">',
};

let srv; let edge;
async function run() {
  out(`workdir ${workdir}`);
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
  edge = spawn(EDGE, ['--headless=new', '--disable-gpu', `--remote-debugging-port=${CDP}`, `--user-data-dir=${path.join(workdir, 'edge')}`, 'about:blank'], { stdio: 'ignore' });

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
  await waitFor(async () => (await fetch(`http://127.0.0.1:${HTTP}/api/forms`)).ok, 20000, 'scratch Ortoo');
  await send('Page.navigate', { url: `http://127.0.0.1:${HTTP}/` });
  await waitFor(() => evalIn("typeof openView === 'function' && typeof deliveries !== 'undefined' && deliveries.size > 0"), 15000, 'Ortoo page');

  // Opens a row in the viewer; returns { title, banners, snap, frame }.
  async function view(rowId) {
    await evalIn("(() => { const d = document.getElementById('dlg-view'); if (d.open) d.close(); })()");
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

  for (const [sample, title, la, le] of [
    [SAMPLE_IN, 'Check-In', 'a. Date/Time (local)', 'e. Initial Operator(s)'],
    [SAMPLE_OUT, 'Check-Out', 'a. Check-Out Date/Time (local)', 'e. Operator(s) at Check-Out'],
  ]) {
    await scenario(`view-${title}`, `received ${title} opens read-only in its form, every field shown`, async () => {
      const d = JSON.parse(fs.readFileSync(path.join(SAMPLES, sample), 'utf8'));
      const v = await view(ids[sample]);
      check(v.title === `${title} · V01` && !v.banners.length, `viewer title "${v.title}", no banner`);
      check(v.snap.h1 === title && v.snap.labels.includes(la) && v.snap.labels.includes(le), `form "${v.snap.h1}" with "${la}" / "${le}"`);
      const want = FIELD_OF(d);
      const wrong = Object.entries(want).filter(([k, x]) => !v.snap.fields[k] || v.snap.fields[k].value !== x);
      check(!wrong.length, `all ${Object.keys(want).length} fields as in the file${wrong.length ? `; wrong: ${wrong.map(([k]) => `${k}="${v.snap.fields[k] && v.snap.fields[k].value}"`).join(', ')}` : ''}`);
      check(Object.keys(want).every((k) => v.snap.fields[k].visible), 'every field visible');
      check(JSON.stringify(v.snap.radios) === JSON.stringify(d.session), `session choices ${JSON.stringify(v.snap.radios)}`);
      check(Object.values(v.snap.fields).every((f) => f.readOnly), 'every field read-only');
      check(!v.snap.buttons.length, `no buttons shown (${JSON.stringify(v.snap.buttons)})`);
      check(v.snap.count === `${d.comments.length} / 500`, `comments counter "${v.snap.count}"`);
      // A click in a read-only 1a must not fill in "now"; typing changes nothing either.
      await evalIn("document.getElementById('date-time').click(); document.getElementById('latitude').dispatchEvent(new Event('input'));", v.frame);
      const after = await evalIn(SNAPSHOT, v.frame);
      check(after.fields['date-time'].value === d.station.dateTime && after.fields.mgrs.value === d.location.mgrs, 'clicks in the viewer change nothing');
    });
  }

  await scenario('view-hostile', 'hostile values: shown as plain text, no markup or script runs', async () => {
    const v = await view(ids.hostile);
    const f = v.snap.fields;
    check(f['incident-id'].value === HOSTILE.incidentId && f.to.value === HOSTILE.station.to && f.from.value === HOSTILE.station.from
      && f.location.value === HOSTILE.location.location && f.comments.value === HOSTILE.comments, 'markup shown literally as field text');
    check(f['contact-name'].value === '42' && f.operators.value === '', `non-strings: number shown, object blank ("${f['contact-name'].value}", "${f.operators.value}")`);
    check(!v.snap.imgs && !v.snap.pwned && v.snap.scripts <= 2, `no <img> added, nothing ran (${v.snap.scripts} scripts: the form's and the loader's)`);
    check(JSON.stringify(v.snap.radios) === '{"service":"AMATEUR","session":"VardeFM"}', `unknown choice values select nothing (${JSON.stringify(v.snap.radios)})`);
    await evalIn("document.getElementById('date-time').click()", v.frame);
    check((await evalIn("document.getElementById('date-time').value", v.frame)) === '', 'blank 1a stays blank when clicked in the viewer');
  });

  await scenario('view-noform', 'no "form" value: matched by "CheckOut" in the file name', async () => {
    const v = await view(ids.noForm);
    check(v.title === 'Check-Out · V01' && v.snap.h1 === 'Check-Out' && v.snap.fields.from.value === 'K1BBB', `"${v.title}", From ${v.snap.fields.from.value}`);
  });

  await scenario('view-existing', 'the existing sample forms still open in their forms', async () => {
    for (const f of Object.keys(ids).filter((k) => k.endsWith('.json') && !/Check(In|Out)/.test(k))) {
      const v = await view(ids[f]);
      const filled = Object.values(v.snap.fields).filter((x) => x.value).length;
      check(filled > 3 && / · /.test(v.title), `${f.slice(0, 48)}…: "${v.title}", ${filled} fields filled`);
    }
  });
  await evalIn("(() => { const d = document.getElementById('dlg-view'); if (d.open) d.close(); })()");

  // ---- standalone (file://), the form as an operator uses it ----
  for (const [file, title, sample] of [['LAXNORTHEAST_CheckIn.html', 'Check-In', SAMPLE_IN], ['LAXNORTHEAST_CheckOut.html', 'Check-Out', SAMPLE_OUT]]) {
    await scenario(`edit-${title}`, `${title} standalone: date click, MGRS/grid, validation, JSON round trip, offline`, async () => {
      const e0 = events.length;
      await send('Page.navigate', { url: `file:///${path.join(REPO, 'forms', file).replace(/\\/g, '/')}` });
      await waitFor(() => evalIn("document.readyState === 'complete' && !!window.__checkForm"), 10000, `${file} loaded`);
      const E = (s) => evalIn(s);
      const set = (fid, v) => E(`(() => { const el = document.getElementById(${JSON.stringify(fid)}); el.value = ${JSON.stringify(v)}; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); })()`);
      check((await E("document.getElementById('date-time').value")) === '', '1a empty at start');
      await E("document.getElementById('date-time').click()");
      const dt = await E("document.getElementById('date-time').value");
      const now = new Date();
      const p = (n) => String(n).padStart(2, '0');
      check(dt.slice(0, 10) === `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}` && /^\d{4}-\d\d-\d\d \d\d:\d\d$/.test(dt), `click fills local now: "${dt}"`);
      check(/ UTC$/.test(await E("document.getElementById('date-time-utc').value")), 'UTC shown next to it');
      await set('date-time', '2026-11-14 23:59');
      await E("document.getElementById('date-time').click()");
      check((await E("document.getElementById('date-time').value")) === '2026-11-14 23:59', 'edited value kept on the next click');
      await set('from', 'km6tkj');
      await set('incident-id', 'shakeout');
      check((await E("document.getElementById('from').value + ' ' + document.getElementById('incident-id').value")) === 'K1AAA SHAKEOUT', 'From and ID upper case');
      await set('latitude', '34.0522'); await set('longitude', '-118.2437');
      const g = await E("[document.getElementById('mgrs').value, document.getElementById('grid-square').value]");
      check(g[0] === '11SLT8521368641' && g[1] === 'DM04vb', `34.0522, -118.2437 -> MGRS ${g[0]}, grid ${g[1]}`);
      await set('latitude', '91');
      check((await E("document.getElementById('latitude-error').style.display")) === 'block' && (await E("document.getElementById('mgrs').value")) === '', 'latitude 91: error, MGRS cleared');
      await set('latitude', '34.0522'); await set('longitude', '-180.5');
      check((await E("document.getElementById('longitude-error').style.display")) === 'block', 'longitude -180.5: error');
      await set('mgrs', '11S MT 22996 73469');
      const ll = await E("[document.getElementById('latitude').value, document.getElementById('longitude').value, document.getElementById('grid-square').value, document.getElementById('longitude-error').style.display]");
      check(Math.abs(Number(ll[0]) - 34.0992) < 0.0001 && Math.abs(Number(ll[1]) + 117.8348) < 0.0001 && ll[2] === 'DM14bc' && ll[3] === 'none', `MGRS typed -> ${ll[0]}, ${ll[1]}, ${ll[2]}`);
      await set('mgrs', '11SLI123');
      check((await E("document.getElementById('mgrs-error').style.display")) === 'block', 'bad MGRS: error');
      const longText = 'x'.repeat(600);
      await set('comments', longText);
      check((await E("document.getElementById('comments').maxLength")) === 500, 'comments maxlength 500');
      // Round trip: load the sample through the form's own file input, save again.
      const sampleText = fs.readFileSync(path.join(SAMPLES, sample), 'utf8');
      await E(`(() => { const i = document.getElementById('file-loader-json'); const dt = new DataTransfer(); dt.items.add(new File([${JSON.stringify(sampleText)}], 's.json')); i.files = dt.files; i.dispatchEvent(new Event('change')); })()`);
      await sleep(300);
      const built = await E('window.__checkForm.buildJSON()');
      check(JSON.stringify(built) === JSON.stringify(JSON.parse(sampleText)), `Load JSON then save: same JSON as the sample (form "${built.form}", version "${built.version}")`);
      check((await E('window.__checkForm.buildStem()')) === sample.replace(/\.json$/, ''), `file name ${sample}`);
      const net = events.slice(e0).filter((m) => m.method === 'Network.requestWillBeSent' && !/^(file|data|blob):/.test(m.params.request.url));
      check(!net.length, `no network requests (${net.map((m) => m.params.request.url).join(', ') || 'none'})`);
    });
  }
}

async function main() {
  let fatal = null;
  try { await run(); } catch (err) { fatal = err; }
  try { await send('Browser.close'); } catch { /* */ }
  if (edge) edge.kill();
  if (srv) srv.kill();
  console.log('');
  for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name.padEnd(16)} ${r.title}`);
  if (fatal) console.log(`ERROR ${fatal.stack}`);
  const passed = results.filter((r) => r.ok).length;
  console.log(`\n${passed} passed, ${results.length - passed} failed (of ${results.length})${!fatal && passed === results.length ? ' - ALL PASS' : ''}`);
  console.log(`logs: ${workdir}`);
  setTimeout(() => process.exit(!fatal && passed === results.length ? 0 : 1), 300);
}
main();
