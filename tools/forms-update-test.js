// forms-update-test.js - the forms update, server side (0.1.10 B, C:\temp\forms-update-proposal.txt
// 4.3 to 4.6 and 4.8): the check of Ortoo's approved list, state.formsUpdate, POST
// /api/forms/install, <data>\forms-k6oli and its recovery, the forms in use (GET /api/forms,
// /forms/view/), and exactly what is sent. A fake GitHub (tools/update/fake-forms.js) stands in,
// through ORTOO_FORMS_API (honoured by a test build or a checkout only, never by a release build).
//
//   node tools/forms-update-test.js [workdir] [--only name,name]
//
// One Ortoo at a time on HTTP 3481; the fake GitHub on 7981; 7982 has no listener (GitHub not
// reachable); a fake VardeFM on 7950-7952 (busy); the update's fake GitHub on 7983 (an update
// installing). Scratch settings and copies only: nothing goes to the real GitHub.
//
// The made-up newer set (set 3): the eight built-in forms and their licence, plus a brand-new form
// (tools/update/test-form.html, "Ortoo Test Form"); "drop" leaves SitRep out.
//
//   rules          who checks: a checkout or an installed test build only with ORTOO_FORMS_API (a
//                  local address); a release build with ORTOO_FORMS_API: no request, never; a
//                  foreign ORTOO_FORMS_API: no request; a checkout without it: no request; the
//                  debug line says why; state.formsUpdate null
//   nothing-new    the list's set = the built-in set (2): nothing offered, nothing downloaded,
//                  nothing written
//   not-understood 404, 403, not JSON, over 64 kB, format 2, set not a whole number, commit not 40
//                  hex, date, another repo, file names "..\x.html", "C:\x.html", "a/b.html",
//                  "CON.html", a .js file, the same name twice, 21 files, a file over 1 MB, over
//                  4 MB in all, a form naming an unlisted file, minOrtoo above this version, no
//                  answer in time, not reachable: nothing offered, nothing written, the debug line
//   offered        set 3: state.formsUpdate { set 3, date, newForms ["Ortoo Test Form"], gone [],
//                  phase offered, error null, block "" }; with SitRep dropped: gone ["SitRep"]; no
//                  line in the messages; nothing downloaded before the click
//   sent           the list: one GET of /repos/ar3077/Ortoo/contents/forms/approved.json?ref=main;
//                  each file: GET /repos/K6OLI/LAXNORTHEAST-FORMS/contents/<from or file>?ref=<commit>;
//                  User-Agent Ortoo, Accept application/vnd.github.raw, X-GitHub-Api-Version; no
//                  Cookie, no Authorization, nothing about the station
//   install        POST /api/forms/install { set 3 }: 200 and the toast text; <data>\forms-k6oli
//                  has every file (its SHA-256), approved.json (the list as served) and forms.json;
//                  no .partial, no .old; state.formsUpdate null; GET /api/forms: Test Form listed;
//                  SitRep dropped: not listed, but /forms/view/LAXNORTHEAST_SitRep.html still opens
//                  (the built-in copy); no restart; the debug lines; a restart: set 3 in use, not
//                  offered again
//   install-bad    file 5 of 9 wrong, cut halfway, reset, HTTP 404, too late, the folder not
//                  writable: 502 with the failed text, phase failed with it, the line stays
//                  (install again works), nothing changed (no forms-k6oli, no .partial, the forms
//                  as before)
//   install-rules  not JSON: 415; no offer, another set: 400; two at once: one 200, one 409
//                  "installing already"; a check meanwhile changes nothing
//   recovery       at startup: forms-k6oli.old alone (stopped between the renames): put back and
//                  used; a .partial: removed, forms-k6oli used; .old beside forms-k6oli: removed; a
//                  changed byte in forms-k6oli: not used (the debug line), left as it is, the
//                  built-in forms used and set 3 offered again
//   busy           calling, linked, a file going, Station Setup opening, an update installing:
//                  state.formsUpdate.block and POST 409 with linkWorkBlock's texts; nothing
//                  downloaded
//   own-copy       a hand copy of ICS 213 in <data>\forms: still used after the install, named in
//                  the toast
//   later-builtin  built-in forms of a later set (4): forms-k6oli (set 3) not used (debug line),
//                  not deleted
//   when           the startup check (ORTOO_UPDATE_START_MS), the daily one (ORTOO_UPDATE_EVERY_MS),
//                  "Check for updates when Ortoo starts" off: none; Help > Check for updates...
//                  (POST /api/update/check): one by hand, also with it off

'use strict';

const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { fakeForms, makeSet, LIST_PATH, FILES_PREFIX } = require('./update/fake-forms');
const { fakeGitHub, release } = require('./update/fake-github');
const { fakeVarde } = require('./fake-modems');

const REPO = path.join(__dirname, '..');
const HTTP = 3481;
const GH = 7981;
const DEAD = 7982;
const UGH = 7983;
const FXP = 7950;
const CALL = 'K9FRM';
const args = process.argv.slice(2);
const onlyAt = args.indexOf('--only');
const only = onlyAt >= 0 ? String(args[onlyAt + 1] || '').split(',').filter(Boolean) : null;
const positional = args.filter((a, i) => !(onlyAt >= 0 && (i === onlyAt || i === onlyAt + 1)));
const workdir = path.resolve(positional[0] || fs.mkdtempSync(path.join(os.tmpdir(), 'ortoo-forms-update-test-')));
fs.mkdirSync(workdir, { recursive: true });
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
const t0 = Date.now();
const out = (...p) => console.log(`[${String(((Date.now() - t0) / 1000).toFixed(1)).padStart(5)} s]`, ...p);
const J = (v) => JSON.stringify(v);
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');

const APP_FILES = ['server.js', 'console-writer.js', 'deliveries.js', 'form-loader.js', 'relay-store.js',
  'package.json', 'settings.default.json', 'LICENSE', 'public', 'forms'];

// The texts (proposal 4.5).
const tFailed = (why) => `The newer forms were not installed: ${why} The forms you have are unchanged.`;
const T_UNREACHABLE = 'Could not reach GitHub (no internet?).';
const T_TIMEOUT = 'GitHub did not answer within 1.5 s.';
const tMismatch = (f) => `${f} does not match Ortoo's list.`;
const tStopped = (f) => `The download of ${f} stopped.`;
const tHttpFile = (n, f) => `GitHub answered with an error (HTTP ${n}) for ${f}.`;
const tWrite = (dir, code) => `Could not write ${dir} (${code}).`;
const tInstalled = (date) => `Forms installed (K6OLI, ${date}). A form open now keeps its old version until you open it again.`;
const tOwnCopy = (names, dir) => ` Your own ${names.length > 1 ? 'copies' : 'copy'} of ${names.join(', ')} in ${dir} ${names.length > 1 ? 'are' : 'is'} still used.`;
const T_INSTALLING = 'The newer forms are installing already.';
const T_NOT_THAT = 'Those are not the newer forms the last check found: check for updates again.';
const T_JSON = 'Send this as JSON (Content-Type: application/json).';
const T_UPDATING = 'An update is starting: Ortoo stops in a moment.';
const T_SETUP_HOLD = 'Station Setup is opening already: Ortoo stops in a moment.';
const WHY_CHECKOUT = 'This copy of Ortoo runs from a folder, not from the installer: it is not offered newer forms.';
const whyTest = (v) => `This is a test build (${v}): it is not offered newer forms.`;
const WHY_RELEASE_API = 'ORTOO_FORMS_API is set: a release build never uses a test address, so it makes no forms checks.';
const WHY_FOREIGN = 'ORTOO_FORMS_API is not a local test address (http://127.0.0.1 or http://localhost): no forms checks.';

const results = [];
let checks;
const check = (ok, what) => { checks.push({ ok: !!ok, what }); out(`   ${ok ? 'ok  ' : 'FAIL'} ${what}`); return !!ok; };
async function scenario(name, title, fn) {
  if (only && !only.includes(name)) return;
  out(`--- ${name}: ${title}`);
  checks = [];
  try { await fn(); } catch (err) { check(false, `error: ${err.stack || err.message}`); }
  await stopOrtoo();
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

// ---------------------------------------------------------------- layouts --

function copyApp(to) {
  fs.mkdirSync(to, { recursive: true });
  for (const f of APP_FILES) fs.cpSync(path.join(REPO, f), path.join(to, f), { recursive: true });
  return to;
}
let layoutN = 0;
function installed(version) {
  const inst = path.join(workdir, `inst-${++layoutN}`);
  copyApp(path.join(inst, 'app'));
  fs.writeFileSync(path.join(inst, 'version.txt'), `Ortoo ${version} (abcdef1234567890abcdef1234567890abcdef12), VardeFM 0.3.2-ortoo.7, Node 24.23.0, built 2026-12-31T00:00:00Z\r\n`);
  return path.join(inst, 'app');
}

let ortoo = null;
let runN = 0;
async function startOrtoo(serverDir = REPO, { env = {}, settings = {}, before = null, dataDir: at = null } = {}) {
  await stopOrtoo();
  ++runN;
  const dataDir = at || path.join(workdir, `data-${runN}`);
  fs.mkdirSync(path.join(dataDir, 'files'), { recursive: true });
  if (before) before(dataDir);
  const settingsPath = path.join(dataDir, 'settings.json');
  fs.writeFileSync(settingsPath, JSON.stringify({
    callsign: CALL, varaHost: '127.0.0.1', varaCmdPort: DEAD, varaDataPort: DEAD,
    httpPort: HTTP, listen: true, modem: 'auto', saveLog: false, downloadDir: path.join(dataDir, 'files'),
    kissHost: '127.0.0.1', kissPort: DEAD, ...settings,
  }, null, 2));
  const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^ORTOO_(UPDATE_|FORMS_|FAKE_SETUP_|SETUP_)/.test(k)));
  const o = fs.openSync(path.join(dataDir, 'server.out'), 'a');
  ortoo = spawn(process.execPath, [path.join(serverDir, 'server.js')], {
    env: { ...clean, ORTOO_SETTINGS: settingsPath, PORT: String(HTTP), ...env }, stdio: ['ignore', o, o], windowsHide: true,
  });
  fs.closeSync(o);
  await waitFor(async () => (await fetch(`http://127.0.0.1:${HTTP}/api/state`)).ok, 20000, 'Ortoo');
  return dataDir;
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
async function api(method, p, body, headers = null) {
  const r = await fetch(`http://127.0.0.1:${HTTP}${p}`, {
    method, headers: headers || (method === 'POST' ? { 'Content-Type': 'application/json' } : {}),
    body: body !== undefined ? (typeof body === 'string' ? body : JSON.stringify(body)) : method === 'POST' ? '{}' : undefined,
  });
  const txt = await r.text();
  let json = null; try { json = JSON.parse(txt); } catch { /* not JSON */ }
  return { status: r.status, json, txt };
}
const stateNow = async () => (await api('GET', '/api/state')).json;
const fu = async () => (await stateNow()).state.formsUpdate;
const debugOf = (d) => { try { return fs.readFileSync(path.join(d, 'ortoo-debug.log'), 'utf8'); } catch { return ''; } };
const listReqs = () => gh.requests.filter((r) => r.path === LIST_PATH);
const fileReqs = () => gh.requests.filter((r) => r.path.startsWith(FILES_PREFIX));
const exists = (p) => fs.existsSync(p);
const setDir = (d) => path.join(d, 'forms-k6oli');
const install = (set = 3) => api('POST', '/api/forms/install', { set });
const byHand = () => api('POST', '/api/update/check');
const formsList = async () => (await api('GET', '/api/forms')).json;

const API = `http://127.0.0.1:${GH}`;
const FA = { ORTOO_FORMS_API: API, ORTOO_FORMS_TIMEOUT_MS: '1500' };
const QUIET = { checkUpdates: false }; // no startup check: the checks by hand alone

// The built-in set and a made-up newer one.
const BUILTIN = JSON.parse(fs.readFileSync(path.join(REPO, 'forms', 'approved.json'), 'utf8'));
const TEST_FORM = fs.readFileSync(path.join(__dirname, 'update', 'test-form.html'));
const NEW_ENTRY = { form: 'Ortoo Test Form', name: 'Ortoo Test Form', file: 'OrtooTestForm.html', version: 'T1', token: 'OrtooTestForm', updated: '2027-01-05' };
function newerSet({ set = 3, drop = [], extra = {}, edit = null } = {}) {
  const files = {};
  for (const f of BUILTIN.files) {
    const keep = BUILTIN.forms.find((x) => x.file === f.file);
    if (keep && drop.includes(keep.name)) continue;
    files[f.file] = fs.readFileSync(path.join(REPO, 'forms', f.file));
  }
  files['OrtooTestForm.html'] = TEST_FORM;
  const forms = [...BUILTIN.forms.filter((x) => !drop.includes(x.name)), NEW_ENTRY].map((x) => ({ ...x })); // copies: edit changes them
  const s = makeSet({ set, date: '2027-01-05', files, from: { 'LICENSE-LAXNORTHEAST.txt': 'LICENSE' }, forms, extra });
  if (edit) { edit(s.list); s.text = JSON.stringify(s.list, null, 2); }
  return s;
}
// The built-in list as served, its minOrtoo this checkout's version (it is 0.1.10 in the file; a
// checkout before the version bump is older).
const PKG = JSON.parse(fs.readFileSync(path.join(REPO, 'package.json'), 'utf8'));
const builtinText = () => JSON.stringify({ ...BUILTIN, minOrtoo: PKG.version }, null, 2);

let gh;
(async () => {
  out(`workdir ${workdir}`);
  try {
    gh = await fakeForms(GH);

    await scenario('rules', 'who checks: a checkout or a test build with ORTOO_FORMS_API only; never a release build', async () => {
      gh.serve(newerSet());
      const runs = [
        ['a checkout, no ORTOO_FORMS_API', REPO, {}, WHY_CHECKOUT, false],
        ['a checkout, ORTOO_FORMS_API', REPO, FA, null, true],
        ['an installed test build, no ORTOO_FORMS_API', installed('0.1.10-dev+0123456789ab.t1'), {}, whyTest('0.1.10-dev+0123456789ab.t1'), false],
        ['an installed test build, ORTOO_FORMS_API', installed('0.1.10-dev+0123456789ab.t1'), FA, null, true],
        ['an installed release build, ORTOO_FORMS_API', installed('0.1.10'), FA, WHY_RELEASE_API, false],
        ['a checkout, a foreign ORTOO_FORMS_API', REPO, { ORTOO_FORMS_API: 'http://example.com:7981' }, WHY_FOREIGN, false],
      ];
      for (const [what, dir, env, why, asks] of runs) {
        gh.requests = [];
        // The update check (a release build is offered releases) asks a dead local port, never GitHub.
        const d = await startOrtoo(dir, { env: { ...env, ORTOO_UPDATE_START_MS: '200', ORTOO_UPDATE_API: `http://127.0.0.1:${DEAD}` }, settings: {} });
        await sleep(1200);
        await byHand();
        await sleep(600);
        const u = await fu();
        if (asks) {
          check(listReqs().length >= 1 && u && u.set === 3, `${what}: asks the fake (${listReqs().length} requests), set 3 offered (${J(u)})`);
        } else {
          check(gh.requests.length === 0, `${what}: no request (${gh.requests.length})`);
          check(u === null, `${what}: state.formsUpdate null (${J(u)})`);
          check(debugOf(d).includes(`forms update: no checks: ${why}`), `${what}: debug "forms update: no checks: ${why}"`);
        }
      }
    });

    await scenario('nothing-new', 'the list names the built-in set: nothing offered, downloaded or written', async () => {
      const s = makeSet({ set: BUILTIN.set, date: BUILTIN.date, commit: BUILTIN.commit, files: { x: Buffer.from('x') }, forms: [] });
      gh.list = { status: 200, text: builtinText() };
      gh.files = s.files;
      gh.requests = [];
      const d = await startOrtoo(REPO, { env: FA, settings: QUIET });
      await byHand();
      await sleep(800);
      check(listReqs().length === 1, `one list request (${listReqs().length})`);
      check(await fu() === null, `state.formsUpdate null (${J(await fu())})`);
      check(fileReqs().length === 0, 'nothing downloaded');
      check(!exists(setDir(d)) && !exists(`${setDir(d)}.partial`), 'nothing written');
      check(debugOf(d).includes(`forms update: set ${BUILTIN.set} (in use ${BUILTIN.set})`), `debug "forms update: set ${BUILTIN.set} (in use ${BUILTIN.set})"`);
    });

    await scenario('min-ortoo', '(0.1.10) minOrtoo compares as numbers: the built-in list (0.1.10) as it is; 0.1.9 and 0.1.10 offered, 0.1.11 and 0.2.0 not; installed with 0.1.9: used after a restart', async () => {
      check(PKG.version === '0.1.10', `package.json says 0.1.10 (${PKG.version})`);
      // forms\approved.json exactly as committed (minOrtoo 0.1.10): understood, the set in use.
      gh.list = { status: 200, text: fs.readFileSync(path.join(REPO, 'forms', 'approved.json'), 'utf8') };
      gh.requests = [];
      let d = await startOrtoo(REPO, { env: FA, settings: QUIET });
      await byHand();
      await sleep(800);
      check(debugOf(d).includes(`forms update: set ${BUILTIN.set} (in use ${BUILTIN.set})`) && !debugOf(d).includes('not understood'), `the committed list: "set ${BUILTIN.set} (in use ${BUILTIN.set})", not refused`);
      for (const [min, offered] of [['0.1.9', true], ['0.1.10', true], ['0.1.11', false], ['0.2.0', false], ['0.0.99', true]]) {
        gh.serve(newerSet({ edit: (l) => { l.minOrtoo = min; } }));
        d = await startOrtoo(REPO, { env: FA, settings: QUIET });
        await byHand();
        await sleep(800);
        const u = await fu();
        check(offered ? !!u && u.set === 3 : u === null, `minOrtoo ${min}: ${offered ? 'offered' : 'not offered'} (${J(u)})`);
        if (!offered) check(debugOf(d).includes(`not understood: set 3 needs Ortoo ${min} (this is 0.1.10)`), `debug "set 3 needs Ortoo ${min} (this is 0.1.10)"`);
      }
      // Installed with minOrtoo 0.1.9, then a restart: forms-k6oli is used (its check at startup).
      const s = newerSet({ edit: (l) => { l.minOrtoo = '0.1.9'; } });
      gh.serve(s);
      d = await startOrtoo(REPO, { env: FA, settings: QUIET });
      await byHand();
      await waitFor(fu, 3000, 'offered');
      const r = await install(3);
      check(r.status === 200, `installed (${r.status} ${r.txt})`);
      await startOrtoo(REPO, { env: FA, settings: QUIET, dataDir: d });
      const names = (await formsList()).filter((x) => x.listed !== false).map((x) => x.name);
      check(names.includes('Ortoo Test Form') && !debugOf(d).includes('forms-k6oli not used'), `after a restart forms-k6oli is used (${names.join(', ')})`);
    });

    await scenario('not-understood', 'a list Ortoo does not understand, an error or no answer: nothing offered, nothing written', async () => {
      const big = newerSet({ extra: { pad: 'x'.repeat(70 * 1024) } });
      const many = newerSet({ edit: (l) => { for (let i = 0; i < 12; i++) l.files.push({ file: `f${i}.txt`, bytes: 1, sha256: 'a'.repeat(64) }); } });
      const cases = [
        ['HTTP 404', { status: 404, text: '{"message":"Not Found"}' }],
        ['HTTP 403', { status: 403, text: '{"message":"rate limit"}' }],
        ['not JSON', { status: 200, text: '<html>no</html>' }],
        ['over 64 kB', { status: 200, text: big.text }],
        ['format 2', { status: 200, text: newerSet({ edit: (l) => { l.format = 2; } }).text }],
        ['set 3.5', { status: 200, text: newerSet({ edit: (l) => { l.set = 3.5; } }).text }],
        ['commit not 40 hex', { status: 200, text: newerSet({ edit: (l) => { l.commit = 'main'; } }).text }],
        ['date 5.1.2027', { status: 200, text: newerSet({ edit: (l) => { l.date = '5.1.2027'; } }).text }],
        ['another repo', { status: 200, text: newerSet({ edit: (l) => { l.repo = 'someone/else'; } }).text }],
        ['..\\x.html', { status: 200, text: newerSet({ edit: (l) => { l.files[0].file = '..\\x.html'; } }).text }],
        ['C:\\x.html', { status: 200, text: newerSet({ edit: (l) => { l.files[0].file = 'C:\\x.html'; } }).text }],
        ['a/b.html', { status: 200, text: newerSet({ edit: (l) => { l.files[0].file = 'a/b.html'; } }).text }],
        ['CON.html', { status: 200, text: newerSet({ edit: (l) => { l.files[0].file = 'CON.html'; } }).text }],
        ['from ../LICENSE', { status: 200, text: newerSet({ edit: (l) => { l.files[l.files.length - 2].from = '../LICENSE'; } }).text }],
        ['a .js file', { status: 200, text: newerSet({ edit: (l) => { l.files.push({ file: 'x.js', bytes: 1, sha256: 'a'.repeat(64) }); } }).text }],
        ['the same name twice (case)', { status: 200, text: newerSet({ edit: (l) => { l.files.push({ ...l.files[0], file: l.files[0].file.toUpperCase() }); } }).text }],
        ['21 files', { status: 200, text: many.text }],
        ['a file over 1 MB', { status: 200, text: newerSet({ edit: (l) => { l.files[0].bytes = 1000001; } }).text }],
        ['over 4 MB in all', { status: 200, text: newerSet({ edit: (l) => { for (const f of l.files) f.bytes = 900000; } }).text }],
        ['sha256 not 64 hex', { status: 200, text: newerSet({ edit: (l) => { l.files[0].sha256 = 'abc'; } }).text }],
        ['a form naming an unlisted file', { status: 200, text: newerSet({ edit: (l) => { l.forms[0].file = 'Nope.html'; } }).text }],
        ['no forms', { status: 200, text: newerSet({ edit: (l) => { l.forms = []; } }).text }],
        ['minOrtoo 9.0.0', { status: 200, text: newerSet({ edit: (l) => { l.minOrtoo = '9.0.0'; } }).text }],
        ['no answer in time', { status: 200, text: newerSet().text, delayMs: 3000 }],
      ];
      for (const [what, reply] of cases) {
        gh.serve(newerSet());
        gh.list = reply;
        gh.requests = [];
        const d = await startOrtoo(REPO, { env: FA, settings: QUIET });
        await byHand();
        await sleep(reply.delayMs ? 2200 : 700);
        const u = await fu();
        const dbg = debugOf(d);
        const said = /HTTP 4|no answer/.test(what) ? /forms update: (HTTP 40[34]|.*did not answer)/.test(dbg) : /forms update: not understood: /.test(dbg);
        check(u === null && fileReqs().length === 0 && !exists(setDir(d)) && said,
          `${what}: nothing offered (${J(u)}), nothing downloaded or written, the debug line (${(dbg.match(/forms update: (not understood|HTTP|GitHub).*/) || [''])[0]})`);
      }
      gh.requests = [];
      const d = await startOrtoo(REPO, { env: { ...FA, ORTOO_FORMS_API: `http://127.0.0.1:${DEAD}` }, settings: QUIET });
      await byHand();
      await sleep(800);
      check(await fu() === null && !exists(setDir(d)), 'not reachable: nothing offered, nothing written');
      check(debugOf(d).includes(`forms update: ${T_UNREACHABLE}`), `debug "forms update: ${T_UNREACHABLE}"`);
    });

    await scenario('offered', 'a newer set: state.formsUpdate, no line, nothing downloaded', async () => {
      gh.serve(newerSet());
      gh.requests = [];
      const d = await startOrtoo(REPO, { env: FA, settings: QUIET });
      const n0 = (await stateNow()).log.length;
      await byHand();
      const u = await waitFor(fu, 3000, 'state.formsUpdate');
      check(J(u) === J({ set: 3, date: '2027-01-05', newForms: ['Ortoo Test Form'], gone: [], phase: 'offered', error: null, block: '' }), `state.formsUpdate ${J(u)}`);
      const lines = (await stateNow()).log.slice(n0);
      check(!lines.some((l) => /form/i.test(l.text)), `no line in the messages (${J(lines.map((l) => l.text))})`);
      check(fileReqs().length === 0 && !exists(setDir(d)), 'nothing downloaded before the click');
      check(debugOf(d).includes(`forms update: GET ${API}${LIST_PATH}?ref=main`) && debugOf(d).includes('forms update: set 3 (in use 2)'), 'debug: the GET and "set 3 (in use 2)"');
      gh.serve(newerSet({ drop: ['SitRep'] }));
      await byHand();
      check(await becomes(async () => { const x = await fu(); return x && J(x.gone) === J(['SitRep']); }, 3000), `SitRep dropped: gone ["SitRep"] (${J(await fu())})`);
      gh.serve(makeSet({ set: 2, files: { x: Buffer.from('x') }, forms: [{ form: 'x', name: 'x', file: 'x.html' }] }));
      gh.list = { status: 200, text: builtinText() };
      await byHand();
      check(await becomes(async () => await fu() === null, 3000), 'the list back at set 2: nothing offered (null)');
    });

    await scenario('sent', 'exactly what goes to GitHub', async () => {
      gh.serve(newerSet());
      gh.requests = [];
      await startOrtoo(REPO, { env: FA, settings: QUIET });
      await byHand();
      await waitFor(fu, 3000, 'offered');
      const r = await install(3);
      check(r.status === 200, `installed (${r.status} ${r.txt})`);
      const l = listReqs();
      check(l.length === 1 && l[0].url === `${LIST_PATH}?ref=main`, `the list: GET ${LIST_PATH}?ref=main (${J(l.map((x) => x.url))})`);
      const want = newerSet().list.files.map((f) => `${FILES_PREFIX}${f.from || f.file}?ref=${'c0ffee'.padEnd(40, '0')}`);
      check(J(fileReqs().map((x) => x.url)) === J(want), `the files, by commit, his names (${fileReqs().length}: ${fileReqs().map((x) => x.url).slice(-2).join(' ')})`);
      for (const q of gh.requests) {
        const h = q.headers;
        const bad = [h['user-agent'] !== 'Ortoo' && 'User-Agent', h.accept !== 'application/vnd.github.raw' && 'Accept',
          h['x-github-api-version'] !== '2022-11-28' && 'X-GitHub-Api-Version', h.cookie && 'Cookie', h.authorization && 'Authorization',
          JSON.stringify(h).includes(CALL) && 'the call sign'].filter(Boolean);
        if (bad.length) { check(false, `${q.url}: ${bad.join(', ')} (${J(h)})`); return; }
      }
      check(gh.requests.every((q) => q.method === 'GET'), `${gh.requests.length} requests, each GET with User-Agent Ortoo, Accept raw, the API version, no Cookie, no Authorization, no call sign`);
    });

    await scenario('install', 'the install: forms-k6oli, the forms in use, a dropped form, no restart; a restart keeps it', async () => {
      const s = newerSet({ drop: ['SitRep'] });
      gh.serve(s);
      gh.requests = [];
      const d = await startOrtoo(REPO, { env: FA, settings: QUIET });
      await byHand();
      await waitFor(fu, 3000, 'offered');
      const r = await install(3);
      check(r.status === 200 && r.json && r.json.text === tInstalled('2027-01-05'), `200 "${tInstalled('2027-01-05')}" (${r.status} ${r.txt})`);
      const dir = setDir(d);
      const bad = s.list.files.filter((f) => { try { return sha(fs.readFileSync(path.join(dir, f.file))) !== f.sha256; } catch { return true; } });
      check(!bad.length, `forms-k6oli has all ${s.list.files.length} files, each its SHA-256 (${bad.map((f) => f.file).join(', ') || 'all ok'})`);
      check(fs.readFileSync(path.join(dir, 'approved.json'), 'utf8') === s.text, 'forms-k6oli\\approved.json: the list as served');
      let fj = null; try { fj = JSON.parse(fs.readFileSync(path.join(dir, 'forms.json'), 'utf8')); } catch { /* none */ }
      check(fj && J(fj.forms) === J(s.list.forms), 'forms-k6oli\\forms.json: the list\'s forms');
      check(J(fs.readdirSync(d).filter((n) => n.startsWith('forms-k6oli'))) === J(['forms-k6oli']), `no .partial, no .old (${fs.readdirSync(d).filter((n) => n.startsWith('forms')).join(' ')})`);
      check(await fu() === null, 'state.formsUpdate null (nothing newer now)');
      const f = await formsList();
      const listed = f.filter((x) => x.listed !== false).map((x) => x.name);
      check(J(listed) === J(s.list.forms.map((x) => x.name)), `listed: ${listed.join(', ')}`);
      const sit = f.find((x) => x.name === 'SitRep');
      check(sit && sit.listed === false, `SitRep: in /api/forms for the viewer, listed false (${J(sit)})`);
      const v = await fetch(`http://127.0.0.1:${HTTP}/forms/view/LAXNORTHEAST_SitRep.html`);
      check(v.status === 200 && (await v.text()).includes('SitRep'), `SitRep's file still opens (the built-in copy: ${v.status})`);
      const nf = await fetch(`http://127.0.0.1:${HTTP}/forms/new/OrtooTestForm.html?form=${encodeURIComponent('Ortoo Test Form')}`);
      check(nf.status === 200 && (await nf.text()).includes('A made-up form for testing the forms update.'), `the new form opens blank (${nf.status})`);
      const dbg = debugOf(d);
      check(s.list.files.every((x) => dbg.includes(`forms update: ${x.file} ${x.bytes} sha256 ok`)), 'debug: "<file> <bytes> sha256 ok" for each');
      check(dbg.includes(`forms update: installed set 3 in ${dir}`), `debug "forms update: installed set 3 in ${dir}"`);
      // A restart: set 3 in use, not offered again.
      gh.requests = [];
      await startOrtoo(REPO, { env: FA, settings: QUIET, dataDir: d });
      await byHand();
      await sleep(800);
      check(listReqs().length === 1 && await fu() === null, `after a restart: checked, nothing offered (${J(await fu())})`);
      check(debugOf(d).includes('forms update: set 3 (in use 3)'), 'debug "set 3 (in use 3)"');
      const f2 = (await formsList()).filter((x) => x.listed !== false).map((x) => x.name);
      check(f2.includes('Ortoo Test Form') && !f2.includes('SitRep'), `after a restart the same forms (${f2.join(', ')})`);
    });

    await scenario('install-bad', 'a file wrong, cut, reset, 404, late, a folder not writable: nothing changed, the failed text', async () => {
      const s = newerSet();
      const fifth = s.list.files[4];
      const up5 = fifth.from || fifth.file;
      const cases = [
        ['file 5 of 9 wrong', 'wrong', tMismatch(fifth.file)],
        ['file 5 cut halfway', 'cut', tMismatch(fifth.file)],
        ['file 5 reset halfway', 'reset', tStopped(fifth.file)],
        ['file 5 HTTP 404', 'status:404', tHttpFile(404, fifth.file)],
        ['file 5 too late', 'delay:3000', T_TIMEOUT],
        ['file 5 stalls halfway', 'stall', T_TIMEOUT],
      ];
      for (const [what, mode, why] of cases) {
        gh.serve(s);
        gh.fileMode[up5] = mode;
        const d = await startOrtoo(REPO, { env: FA, settings: QUIET });
        await byHand();
        await waitFor(fu, 3000, 'offered');
        const before = J(await formsList());
        const r = await install(3);
        check(r.status === 502 && r.json && r.json.error === tFailed(why), `${what}: 502 "${tFailed(why)}" (${r.status} ${r.txt})`);
        const u = await fu();
        check(u && u.phase === 'failed' && u.error === tFailed(why) && u.set === 3, `${what}: phase failed, its text (${J(u)})`);
        check(!fs.readdirSync(d).some((n) => n.startsWith('forms-k6oli')), `${what}: no forms-k6oli, no .partial (${fs.readdirSync(d).join(' ')})`);
        check(J(await formsList()) === before, `${what}: the forms as before`);
        if (mode === 'wrong') {
          check(debugOf(d).includes(`forms update: ${fifth.file} ${fifth.bytes} sha256 MISMATCH`), `debug "${fifth.file} ${fifth.bytes} sha256 MISMATCH"`);
          gh.fileMode = {};
          const again = await install(3);
          check(again.status === 200 && await fu() === null && exists(setDir(d)), `then installed again: 200 (${again.status} ${again.txt})`);
        }
      }
      // A slow link: file 5 in pieces 0.6 s apart, 2.4 s in all (over ORTOO_FORMS_TIMEOUT_MS): it comes in.
      {
        gh.serve(s);
        gh.fileMode[up5] = 'drip:600';
        const d5 = await startOrtoo(REPO, { env: FA, settings: QUIET });
        await byHand();
        await waitFor(fu, 3000, 'offered');
        const r5 = await install(3);
        check(r5.status === 200 && await fu() === null && exists(setDir(d5)), `file 5 slow but steady (2.4 s): installed (${r5.status} ${r5.txt})`);
        gh.fileMode = {};
      }
      // The data folder's forms-k6oli.partial held open by another program: it can't be written.
      gh.serve(s);
      const d = await startOrtoo(REPO, { env: FA, settings: QUIET });
      await byHand();
      await waitFor(fu, 3000, 'offered');
      const part = `${setDir(d)}.partial`;
      fs.mkdirSync(part, { recursive: true });
      const held = path.join(part, 'held.txt');
      fs.writeFileSync(held, 'held');
      const ps = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
        `$f = [IO.File]::Open('${held.replace(/'/g, "''")}', 'Open', 'Read', 'None'); 'held'; Start-Sleep -Seconds 20; $f.Close()`], { windowsHide: true });
      await new Promise((r) => { ps.stdout.once('data', r); setTimeout(r, 8000); });
      const r = await install(3);
      ps.kill();
      const okText = r.json && /^The newer forms were not installed: Could not write .*forms-k6oli\.partial \((EBUSY|EPERM)\)\. The forms you have are unchanged\.$/.test(r.json.error);
      check(r.status === 502 && okText, `folder not writable: 502 "Could not write <data>\\forms-k6oli.partial (EBUSY)" (${r.status} ${r.txt})`);
      check(!exists(setDir(d)), 'no forms-k6oli');
      await sleep(300);
    });

    await scenario('install-rules', 'not JSON, no offer, another set, two at once, a check meanwhile', async () => {
      gh.serve(newerSet());
      const d = await startOrtoo(REPO, { env: FA, settings: QUIET });
      const n0 = await install(3);
      check(n0.status === 400 && n0.json && n0.json.error === T_NOT_THAT, `nothing offered yet: 400 "${T_NOT_THAT}" (${n0.status} ${n0.txt})`);
      await byHand();
      await waitFor(fu, 3000, 'offered');
      const nj = await api('POST', '/api/forms/install', 'set=3', { 'Content-Type': 'application/x-www-form-urlencoded' });
      check(nj.status === 415 && nj.json && nj.json.error === T_JSON, `not JSON: 415 (${nj.status} ${nj.txt})`);
      const other = await install(4);
      check(other.status === 400 && other.json && other.json.error === T_NOT_THAT, `set 4: 400 (${other.status} ${other.txt})`);
      gh.fileMode[newerSet().list.files[2].file] = 'delay:1000';
      const [a, b] = await Promise.all([install(3), sleep(150).then(() => install(3))]);
      check(a.status === 200 && b.status === 409 && b.json && b.json.error === T_INSTALLING, `two at once: 200 and 409 "${T_INSTALLING}" (${a.status}, ${b.status} ${b.txt})`);
      check(exists(setDir(d)) && await fu() === null, 'installed once');
      // A check while one installs changes nothing.
      gh.serve(newerSet({ set: 4 }));
      gh.fileMode[newerSet({ set: 4 }).list.files[2].file] = 'delay:900'; // under ORTOO_FORMS_TIMEOUT_MS (1.5 s)
      await byHand();
      await waitFor(async () => { const x = await fu(); return x && x.set === 4; }, 3000, 'set 4 offered');
      const p = install(4);
      await waitFor(async () => { const x = await fu(); return x && x.phase === 'installing'; }, 3000, 'installing');
      await byHand();
      await sleep(400);
      const mid = await fu();
      check(mid && mid.phase === 'installing', `a check meanwhile: still installing (${J(mid)})`);
      const done = await p;
      check(done.status === 200 && await fu() === null, `then installed (${done.status})`);
    });

    await scenario('recovery', 'at startup: a stop between the renames, a .partial, an .old, a changed byte', async () => {
      gh.serve(newerSet());
      const d = await startOrtoo(REPO, { env: FA, settings: QUIET });
      await byHand();
      await waitFor(fu, 3000, 'offered');
      check((await install(3)).status === 200, 'set 3 installed');
      await stopOrtoo();
      const dir = setDir(d);
      const inUse = async () => (await formsList()).some((x) => x.name === 'Ortoo Test Form');
      // Stopped between the renames: only forms-k6oli.old.
      fs.renameSync(dir, `${dir}.old`);
      await startOrtoo(REPO, { env: FA, settings: QUIET, dataDir: d });
      check(exists(dir) && !exists(`${dir}.old`) && await inUse(), 'forms-k6oli.old alone: put back, set 3 used');
      check(debugOf(d).includes('forms update: forms-k6oli.old put back (an install stopped between its renames)'), 'debug: put back');
      await stopOrtoo();
      // A .partial half written beside a whole forms-k6oli.
      fs.mkdirSync(`${dir}.partial`);
      fs.writeFileSync(path.join(`${dir}.partial`, 'LAXNORTHEAST_ICS213.html'), 'half');
      await startOrtoo(REPO, { env: FA, settings: QUIET, dataDir: d });
      check(!exists(`${dir}.partial`) && await inUse(), '.partial: removed, forms-k6oli used');
      check(debugOf(d).includes('forms update: removed forms-k6oli.partial (an install that did not finish)'), 'debug: .partial removed');
      await stopOrtoo();
      // An .old beside forms-k6oli.
      fs.cpSync(dir, `${dir}.old`, { recursive: true });
      await startOrtoo(REPO, { env: FA, settings: QUIET, dataDir: d });
      check(!exists(`${dir}.old`) && exists(dir) && await inUse(), '.old beside forms-k6oli: removed');
      await stopOrtoo();
      // A changed byte: not used, left as it is; the built-in forms; set 3 offered again.
      const f = path.join(dir, 'LAXNORTHEAST_ICS213.html');
      const b = fs.readFileSync(f);
      b[100] ^= 1;
      fs.writeFileSync(f, b);
      await startOrtoo(REPO, { env: FA, settings: QUIET, dataDir: d });
      check(!await inUse(), 'a changed byte: forms-k6oli not used (no Test Form)');
      check(debugOf(d).includes('forms update: forms-k6oli not used: LAXNORTHEAST_ICS213.html does not match its approved.json'), 'debug: not used, why');
      check(exists(f) && sha(fs.readFileSync(f)) === sha(b), 'left as it is');
      await byHand();
      check(await becomes(async () => { const x = await fu(); return x && x.set === 3 && x.phase === 'offered'; }, 3000), 'set 3 offered again');
    });

    await scenario('busy', 'calling, linked, a file going, Station Setup opening, an update installing: greyed and 409', async () => {
      const f = fakeVarde(FXP, { goBox: false });
      const kissSocks = new Set();
      const kiss = net.createServer((sock) => { kissSocks.add(sock); sock.on('error', () => {}); sock.on('close', () => kissSocks.delete(sock)); }).listen(FXP + 2, '127.0.0.1');
      const ports = { varaCmdPort: FXP, varaDataPort: FXP + 1, kissPort: FXP + 2 };
      const SETUP_CMD = path.join(workdir, 'setup-cmd.js');
      fs.writeFileSync(SETUP_CMD, "'use strict';\n// Station Setup's stand-in: runs nothing.\n");
      const refused = async (what, want) => {
        const u = await waitFor(async () => { const x = await fu(); return x && x.block ? x : null; }, 3000, 'block');
        check(u.block === want, `${what}: block "${want}" (${J(u.block)})`);
        const r = await install(3);
        check(r.status === 409 && r.json && r.json.error === want, `${what}: 409 (${r.status} ${r.txt})`);
      };
      const ugh = await fakeGitHub(UGH);
      try {
        gh.serve(newerSet());
        gh.requests = [];
        f.reset(); f.calling = false; f.linked = false;
        await startOrtoo(REPO, { env: { ...FA, ORTOO_SETUP_CMD: SETUP_CMD }, settings: { ...QUIET, ...ports } });
        await waitFor(async () => { const x = (await stateNow()).state; return x.vara === 'online' && x.kiss === 'online'; }, 15000, 'modem online');
        await byHand();
        await waitFor(fu, 3000, 'offered');
        check((await fu()).block === '', 'idle: block ""');
        await api('POST', '/api/connect', { callsign: 'K1ABC' });
        await waitFor(() => f.calling, 3000, 'CONNECT');
        await refused('calling', 'Ortoo is calling K1ABC: Cancel call first.');
        f.connected(CALL, 'K1ABC');
        await waitFor(async () => (await stateNow()).state.session === 'connected', 3000, 'connected');
        await refused('linked', 'Ortoo is linked with K1ABC: Disconnect first.');
        f.holdBuffer = true;
        await fetch(`http://127.0.0.1:${HTTP}/api/sendfile`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'X-Filename': 'big.txt' }, body: Buffer.alloc(20000, 65) });
        await waitFor(async () => (await stateNow()).state.transfers.length > 0, 5000, 'the file going');
        await refused('a file going', 'A file is going (big.txt): wait for it, or Stop it.');
        check(fileReqs().length === 0, 'nothing downloaded');
        // Station Setup opening.
        f.reset(); f.calling = false; f.linked = false;
        await startOrtoo(REPO, { env: { ...FA, ORTOO_SETUP_CMD: SETUP_CMD, ORTOO_SETUP_HOLD_MS: '4000', ORTOO_FORMS_BLOCK_RECHECK_MS: '500' }, settings: { ...QUIET, ...ports } });
        await byHand();
        await waitFor(fu, 3000, 'offered');
        const ss = await api('POST', '/api/station-setup');
        check(ss.status === 202, `Change... started (${ss.status})`);
        await refused('Station Setup opening', T_SETUP_HOLD);
        // Its hold ends with no event of its own (here 4 s; Ortoo was not stopped): the block goes.
        const freed = await waitFor(async () => { const x = await fu(); return x && x.block === '' ? x : null; }, 8000, 'block ""').catch(() => null);
        check(!!freed, `the hold ended: block "" again (${J(await fu())})`);
        // An update installing (its download held: the fake sends half, then nothing).
        const payload = crypto.randomBytes(400000);
        ugh.reply = { status: 200, json: release('0.1.2', { base: `http://127.0.0.1:${UGH}`, asset: { size: payload.length, digest: `sha256:${sha(payload)}` } }) };
        ugh.download = { bytes: payload, mode: 'stall' };
        f.reset();
        await startOrtoo(REPO, {
          env: { ...FA, ORTOO_UPDATE_API: `http://127.0.0.1:${UGH}`, ORTOO_UPDATE_AS: '0.1.1', ORTOO_UPDATE_CMD: path.join(__dirname, 'update', 'fake-launcher.js') },
          settings: { ...QUIET, ...ports },
        });
        await waitFor(async () => { const x = (await stateNow()).state; return x.vara === 'online'; }, 15000, 'modem online');
        await byHand();
        await waitFor(fu, 3000, 'offered');
        const ui = await api('POST', '/api/update/install', { version: '0.1.2' });
        check(ui.status === 202, `the update's Install started (${ui.status} ${ui.txt})`);
        await refused('an update installing', T_UPDATING);
        check(fileReqs().length === 0, 'nothing downloaded');
      } finally {
        await stopOrtoo();
        f.stop();
        for (const sock of kissSocks) sock.destroy();
        await new Promise((r) => kiss.close(r));
        await ugh.close();
      }
    });

    await scenario('own-copy', 'a hand copy of ICS 213 in <data>\\forms: still used, named in the toast', async () => {
      gh.serve(newerSet());
      const own = '<!DOCTYPE html><html><head><title>My own ICS 213</title></head><body><p>my own ICS 213</p></body></html>';
      const d = await startOrtoo(REPO, {
        env: FA, settings: QUIET,
        before: (dd) => {
          fs.mkdirSync(path.join(dd, 'forms'), { recursive: true });
          fs.writeFileSync(path.join(dd, 'forms', 'MY_ICS213.html'), own);
          fs.writeFileSync(path.join(dd, 'forms', 'forms.json'), JSON.stringify({ forms: [{ form: 'ICS 213 General Message', name: 'ICS 213', file: 'MY_ICS213.html', version: 'MINE' }] }));
        },
      });
      await byHand();
      await waitFor(fu, 3000, 'offered');
      const r = await install(3);
      const want = tInstalled('2027-01-05') + tOwnCopy(['ICS 213'], path.join(d, 'forms'));
      check(r.status === 200 && r.json && r.json.text === want, `the toast: "${want}" (${r.txt})`);
      const v = await fetch(`http://127.0.0.1:${HTTP}/forms/view/MY_ICS213.html`);
      check(v.status === 200 && (await v.text()).includes('my own ICS 213'), 'the hand copy still opens');
      const ics = (await formsList()).filter((x) => x.form === 'ICS 213 General Message');
      check(ics.length === 1 && ics[0].file === 'MY_ICS213.html' && ics[0].listed !== false, `ICS 213 is the hand copy (${J(ics)})`);
    });

    await scenario('later-builtin', 'built-in forms of a later set: forms-k6oli not used, not deleted', async () => {
      gh.serve(newerSet());
      const d = await startOrtoo(REPO, { env: FA, settings: QUIET });
      await byHand();
      await waitFor(fu, 3000, 'offered');
      check((await install(3)).status === 200, 'set 3 installed');
      const app = copyApp(path.join(workdir, 'later-app'));
      const a = JSON.parse(fs.readFileSync(path.join(app, 'forms', 'approved.json'), 'utf8'));
      a.set = 4;
      fs.writeFileSync(path.join(app, 'forms', 'approved.json'), JSON.stringify(a, null, 2));
      await startOrtoo(app, { env: FA, settings: QUIET, dataDir: d });
      const f = (await formsList()).map((x) => x.name);
      check(!f.includes('Ortoo Test Form'), `the built-in forms (${f.join(', ')})`);
      check(debugOf(d).includes('forms update: forms-k6oli has set 3; the built-in forms are set 4: it is not used'), 'debug: not used');
      check(exists(path.join(setDir(d), 'OrtooTestForm.html')), 'forms-k6oli not deleted');
      await byHand();
      await sleep(700);
      check(await fu() === null, 'set 3 not offered (4 in use)');
    });

    await scenario('when', 'the startup and the daily check, the setting, and by hand', async () => {
      gh.serve(newerSet());
      gh.requests = [];
      await startOrtoo(REPO, { env: { ...FA, ORTOO_UPDATE_START_MS: '1500' } });
      await sleep(900);
      check(listReqs().length === 0, `none before ORTOO_UPDATE_START_MS (${listReqs().length})`);
      check(await becomes(async () => listReqs().length === 1, 3000), 'the startup check');
      check(await becomes(async () => (await fu()) !== null, 2000), 'offered');
      gh.requests = [];
      await startOrtoo(REPO, { env: { ...FA, ORTOO_UPDATE_START_MS: '300', ORTOO_UPDATE_EVERY_MS: '1500' } });
      check(await becomes(async () => listReqs().length >= 2, 4000), `the daily check after it (${listReqs().length})`);
      gh.requests = [];
      await startOrtoo(REPO, { env: { ...FA, ORTOO_UPDATE_START_MS: '300', ORTOO_UPDATE_EVERY_MS: '800' }, settings: QUIET });
      await sleep(2500);
      check(listReqs().length === 0, `"Check for updates when Ortoo starts" off: no startup or daily check (${listReqs().length})`);
      await byHand();
      check(await becomes(async () => listReqs().length === 1, 2000), 'by hand (Help > Check for updates...): one check');
      check(await becomes(async () => (await fu()) !== null, 2000), 'offered');
    });
  } catch (err) {
    out(`setup failed: ${err.stack || err.message}`);
    results.push({ name: 'setup', title: 'setup', ok: false });
  } finally {
    await stopOrtoo();
    if (gh) await gh.close();
  }
  const passed = results.filter((r) => r.ok).length;
  const failed = results.length - passed;
  console.log('');
  for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}: ${r.title}`);
  console.log(`\n${passed} passed, ${failed} failed, 0 skipped (of ${results.length})`);
  process.exit(failed ? 1 : 0);
})();
