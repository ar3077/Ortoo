// patget-test.js: Winlink (Pat), "Get Pat for me" (POST /api/pat/get): Ortoo downloads Pat's
// Windows zip from Pat's GitHub releases (pat_1.1.0_windows_i386.zip, SHA-256 pinned), unpacks it
// into Pat's own folder (<data>-Pat\pat-1.1.0, never Ortoo's data folder), keeps every file of it
// (Pat's licence), checks pat.exe as Browse does and sets it as Settings' pat.exe.
//
// Never contacts anything: GitHub is tools/update/fake-github.js (ORTOO_UPDATE_API, which also
// points the download at the fake), the zip is made here (tools/update/make-zip.js) with a copy of
// node.exe as pat.exe (tools/fake-pat.js plays Pat in it), and its SHA-256 is given to Ortoo with
// ORTOO_TEST_PAT_ZIP_SHA256 (honoured only with a local ORTOO_UPDATE_API). Every Ortoo also has
// HTTP(S)_PROXY=http://127.0.0.1:9.
//
//   node tools/patget-test.js [workdir] [--only a,b]
//
// Scenarios:
//   get-pin       server.js pins Pat's zip (its version one constant, PAT_GET_VERSION, also GET
//                 /api/pat's ready): its link on github.com/la5nta/pat/releases and the
//                 SHA-256 b5854b1b...
//   get-ok        the zip from <GitHub>/la5nta/pat/releases/download/v1.1.0/<zip> (User-Agent
//                 Ortoo); unpacked into <data>-Pat\pat-1.1.0 (the zip's own folder kept), Pat's
//                 LICENSE (deflated in the zip) kept as it was, the zip deleted; pat.exe checked
//                 ("pat version") and saved as Settings' pat.exe; Open starts it; GET /api/pat
//                 ready: '1.1.0' (null before, while a Get runs, after Cancel or a failed Get)
//   get-progress  GET /api/pat: get { phase 'downloading', done, total } while it comes
//   get-cancel    Cancel: nothing kept (no zip, no folder), pat.exe unchanged, get back to null
//   get-twice     a second Get while one runs: 409
//   get-offline   GitHub not reachable: phase 'failed', "could not reach GitHub", the internet
//                 connection, Pat's Releases page; nothing kept
//   get-wrong     another file (wrong SHA-256): "does not match", nothing unpacked or kept
//   get-status    HTTP 404: failed, "HTTP 404"
//   get-pinned    without the test's SHA-256 the pinned one counts: the test zip is refused
//   get-flat      a zip with pat.exe at its top: found there
//   get-slip      a zip with "../evil.txt": refused, nothing written outside, nothing kept
//   get-nopat     a zip without pat.exe: refused, nothing kept
//   get-badpat    its pat.exe does not answer "pat version" as Pat: refused, nothing kept
//   get-blocked   its pat.exe does not start (spawn UNKNOWN, as Windows security blocking it):
//                 "Pat was downloaded, but Windows did not start it. Windows security may have
//                 blocked it: see ...", no path (that and the code in the debug log), no by-hand way
//   get-write-blocked  writing its pat.exe fails while unpacking: blocked as well
//   get-removed   its pat.exe gone right after unpacking (ORTOO_TEST_PAT_UNPACK_REMOVES, only
//                 with the local update API): blocked as well, not "no pat.exe"
//   get-check-cancel  while pat.exe is checked: Cancel and a new Get refused (409); nothing kept
//   get-cancel-again  Cancel, then Get at once: the new one completes, nothing left over
//   get-keep-old  a Get failing after an earlier one: the old pat-1.1.0 kept and still set
//   get-status also: an HTTP error gets no internet hint, only the by-hand way
//   get-gone      pat.exe set by Get, then deleted (as Windows security may do): GET /api/pat gone
//                 (false while it is there or none is set); Get again puts it back, Pat's settings
//                 and mail as they were, still saved (Open on /ui)
//   get-removed-late  its pat.exe gone once in place, before "pat version" (the same switch,
//                 =placed): "Pat was downloaded, but Windows removed it. ..."
//   get-refused   from a foreign Origin, not as JSON, or with a foreign Host: refused (as every
//                 /api/pat call), nothing downloaded
'use strict';

const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { fakeGitHub } = require('./update/fake-github');
const { makeZip } = require('./update/make-zip');

const APP_DIR = path.join(__dirname, '..');
const SERVER_JS = path.join(APP_DIR, 'server.js');
const FAKE_PAT = path.join(__dirname, 'fake-pat.js');
const args = process.argv.slice(2);
const onlyAt = args.indexOf('--only');
const only = onlyAt >= 0 ? args.splice(onlyAt, 2)[1].split(',') : null;
const workdir = args[0] || fs.mkdtempSync(path.join(os.tmpdir(), 'ortoo-patget-test-'));
const HTTP = 3572;
const GH = 7988;
const MODEM_PORTS = [9981, 9983, 9985];
const DATA = path.join(workdir, 'data');
const SETTINGS = path.join(DATA, 'settings.json');
const PAT_HOME = path.join(workdir, 'data-Pat');
const PROGRAM = path.join(PAT_HOME, 'pat-1.1.0');
const ZIP_NAME = 'pat_1.1.0_windows_i386.zip';
const ZIP_PATH = `/la5nta/pat/releases/download/v1.1.0/${ZIP_NAME}`;
const PINNED = 'b5854b1bc6dc8341b2ee8d5648e8a5990d1bf6d3a4c729df6ba8ce4145b373e0';
const LICENSE = 'The MIT License (MIT)\r\n\r\nCopyright (c) fake Pat for the test\r\n'.repeat(20);
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
const t0 = Date.now();
const out = (...p) => console.log(`[${String(((Date.now() - t0) / 1000).toFixed(1)).padStart(5)} s]`, ...p);

const results = [];
let checks;
const check = (ok, what) => { checks.push(!!ok); out(`   ${ok ? 'ok  ' : 'FAIL'} ${what}`); return !!ok; };
async function scenario(name, title, fn) {
  if (only && !only.includes(name)) return;
  out(`--- ${name}: ${title}`);
  checks = [];
  try { await fn(); } catch (err) { check(false, `error: ${err.stack}`); }
  results.push({ name, title, ok: checks.length > 0 && checks.every(Boolean) });
}
async function becomes(fn, ms) {
  const end = Date.now() + ms;
  for (;;) { try { if (await fn()) return true; } catch { /* not yet */ } if (Date.now() > end) return false; await sleep(100); }
}
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');

function holdPort(port) {
  return new Promise((resolve, reject) => {
    const srv = net.createServer((sock) => { sock.on('error', () => {}); });
    srv.once('error', (err) => reject(new Error(`port ${port} is in use (${err.code}): stop what uses it, then run this again`)));
    srv.listen(port, '127.0.0.1', () => resolve(srv));
  });
}
function api(method, p, body, opts = {}) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : Buffer.from(opts.raw ? body : JSON.stringify(body));
    const headers = { ...(data ? { 'Content-Type': 'application/json', 'Content-Length': data.length } : {}), ...(opts.headers || {}) };
    const req = http.request({ host: '127.0.0.1', port: HTTP, path: p, method, timeout: opts.timeout || 20000, headers }, (res) => {
      let txt = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { txt += c; });
      res.on('end', () => { let json = null; try { json = JSON.parse(txt); } catch { /* not JSON */ } resolve({ status: res.statusCode, json, txt }); });
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    req.end(data);
  });
}
async function waitUp(ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try { if ((await api('GET', '/api/state', undefined, { timeout: 2000 })).status === 200) return true; } catch { /* not yet */ }
    await sleep(200);
  }
  return false;
}
function writeSettings() {
  fs.mkdirSync(DATA, { recursive: true });
  fs.writeFileSync(SETTINGS, JSON.stringify({ callsign: 'N3LO-4', varaCmdPort: MODEM_PORTS[0], varaDataPort: MODEM_PORTS[1], kissPort: MODEM_PORTS[2],
    downloadDir: path.join(workdir, 'Received'), checkUpdates: false }, null, 2));
}

let server = null;
let zipSha = null;
async function startServer(env = {}) {
  const fd = fs.openSync(path.join(workdir, 'server.out'), 'a');
  const proc = spawn(process.execPath, [SERVER_JS], {
    env: { ...process.env, ORTOO_SETTINGS: SETTINGS, PORT: String(HTTP), ORTOO_DOCUMENTS: path.join(workdir, 'Documents'),
      ORTOO_PAT_START_WAIT_MS: '5000', ORTOO_UPDATE_API: `http://127.0.0.1:${GH}`, ORTOO_TEST_PAT_ZIP_SHA256: zipSha,
      NODE_OPTIONS: `--require "${FAKE_PAT.replace(/\\/g, '/')}"`, HTTP_PROXY: 'http://127.0.0.1:9', HTTPS_PROXY: 'http://127.0.0.1:9', ...env },
    stdio: ['ignore', fd, fd], windowsHide: true, cwd: workdir,
  });
  fs.closeSync(fd);
  server = proc;
  if (!await waitUp(15000)) throw new Error('Ortoo did not start (see server.out)');
}
function stopServer() {
  const proc = server;
  server = null;
  return new Promise((resolve) => {
    if (!proc || proc.exitCode !== null) return resolve();
    const t = setTimeout(resolve, 3000);
    proc.once('exit', () => { clearTimeout(t); resolve(); });
    proc.kill();
  });
}
// Ends every fake Pat started from the unpacked folder (runs.log beside its pat.exe).
async function endPats() {
  for (const f of [path.join(PROGRAM, 'pat_1.1.0_windows_i386', 'runs.log'), path.join(PROGRAM, 'runs.log')]) {
    let lines = [];
    try { lines = fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { /* none */ }
    for (const r of lines) if (r.pid) { try { process.kill(r.pid); } catch { /* gone */ } }
  }
  await sleep(300);
}
// A clean start: no Pat folder, no pat.exe in Settings, the fake's download as given.
async function fresh(gh, download, env = {}) {
  await stopServer();
  await endPats();
  fs.rmSync(PAT_HOME, { recursive: true, force: true });
  writeSettings();
  gh.requests.length = 0;
  gh.download = download;
  await startServer(env);
}
const patInfo = async () => (await api('GET', '/api/pat')).json || {};
const leftovers = () => {
  const list = [];
  const walk = (d) => { let e = []; try { e = fs.readdirSync(d, { withFileTypes: true }); } catch { return; } for (const x of e) { const f = path.join(d, x.name); if (x.isDirectory()) walk(f); else list.push(path.relative(PAT_HOME, f)); } };
  walk(PAT_HOME);
  return list.filter((f) => !/^(config|data|state|cache)\\/.test(f) && f !== 'pat-console.log');
};
async function finished(ms = 30000) {
  let info = {};
  await becomes(async () => { info = await patInfo(); return !info.get || info.get.phase === 'failed'; }, ms);
  return info;
}

const held = [];
let gh = null;
(async () => {
  out(`workdir ${workdir}`);
  try {
    for (const p of MODEM_PORTS) held.push(await holdPort(p));
    gh = await fakeGitHub(GH);
    const exeBytes = fs.readFileSync(process.execPath);
    const zip = makeZip([
      { name: 'pat_1.1.0_windows_i386/' },
      { name: 'pat_1.1.0_windows_i386/LICENSE', data: LICENSE, deflate: true },
      { name: 'pat_1.1.0_windows_i386/README.md', data: '# Pat (fake)\n', deflate: true },
      { name: 'pat_1.1.0_windows_i386/pat.exe', data: exeBytes },
    ]);
    zipSha = sha(zip);
    const ok = { bytes: zip, mode: 'ok' };

    await scenario('get-pin', "server.js pins Pat's zip: its link and SHA-256", async () => {
      const src = fs.readFileSync(SERVER_JS, 'utf8');
      check(src.includes(`'${PINNED}'`), 'the SHA-256 b5854b1b...');
      check(src.includes("const PAT_GET_VERSION = '1.1.0';"), "Pat's version, one constant (PAT_GET_VERSION)");
      check(src.includes('`/la5nta/pat/releases/download/v${PAT_GET_VERSION}/pat_${PAT_GET_VERSION}_windows_i386.zip`'), "the zip's path on GitHub, from the version");
      check(/ready: patReady\b/.test(src) && /patReady = PAT_GET_VERSION\b/.test(src), 'GET /api/pat ready: the version constant');
    });

    await scenario('get-ok', 'downloaded, unpacked into <data>-Pat\\pat-1.1.0, LICENSE kept, pat.exe checked and set; Open starts it', async () => {
      await fresh(gh, ok);
      const i0 = await patInfo();
      check(i0.path === null && !i0.get && i0.ready === null, `no pat.exe yet, no download, not ready (${JSON.stringify(i0)})`);
      check(i0.gone === false, `no pat.exe set: not "gone" (${JSON.stringify(i0.gone)})`);
      const r = await api('POST', '/api/pat/get', {});
      check(r.status === 202 && r.json && r.json.get && r.json.get.phase === 'downloading', `202, downloading (${r.status} ${r.txt.slice(0, 200)})`);
      const info = await finished();
      const exe = path.join(PROGRAM, 'pat_1.1.0_windows_i386', 'pat.exe');
      check(info.path === exe && !info.get, `pat.exe set: ${exe} (${JSON.stringify(info).slice(0, 300)})`);
      check(info.ready === '1.1.0', `ready: '1.1.0' (${JSON.stringify(info.ready)})`);
      check(info.gone === false, `pat.exe there: not "gone" (${JSON.stringify(info.gone)})`);
      check((readJson(SETTINGS) || {}).patPath === exe, 'settings.json has it');
      check(!path.relative(DATA, exe).match(/^[^.]/), "not in Ortoo's data folder");
      check(fs.existsSync(exe) && sha(fs.readFileSync(exe)) === sha(exeBytes), 'pat.exe unpacked as it was');
      const lic = path.join(path.dirname(exe), 'LICENSE');
      check(fs.existsSync(lic) && fs.readFileSync(lic, 'utf8') === LICENSE, "Pat's LICENSE kept (deflated in the zip)");
      check(fs.existsSync(path.join(path.dirname(exe), 'README.md')), 'every file of the zip kept');
      const dl = gh.requests.filter((q) => q.path === ZIP_PATH);
      check(dl.length === 1 && dl[0].headers['user-agent'] === 'Ortoo', `asked GitHub once for ${ZIP_PATH}, User-Agent Ortoo (${gh.requests.map((q) => q.path).join(', ')})`);
      const left = leftovers().filter((f) => !f.startsWith('pat-1.1.0\\'));
      check(left.length === 0, `no zip or part left (${left.join(', ')})`);
      const runs = (fs.readFileSync(path.join(path.dirname(exe), 'runs.log'), 'utf8') || '').split('\n').filter(Boolean).map((l) => JSON.parse(l));
      check(runs.length === 1 && JSON.stringify(runs[0].args) === '["version"]', `checked with "pat version" (${JSON.stringify(runs.map((x) => x.args))})`);
      const o = await api('POST', '/api/pat/open', {});
      check(o.status === 200, `Open: 200 (${o.status} ${o.txt.slice(0, 200)})`);
      gh.download = { bytes: zip, mode: 'refuse' };
      await api('POST', '/api/pat/get', {});
      const again = await finished();
      check(again.get && again.get.phase === 'failed' && again.ready === null, `a new Get that fails: not ready any more (${JSON.stringify(again).slice(0, 300)})`);
    });

    await scenario('get-progress', "GET /api/pat: phase 'downloading' with done and total while it comes", async () => {
      await fresh(gh, { bytes: zip, mode: 'ok', chunk: 4 << 20, chunkMs: 150 });
      await api('POST', '/api/pat/get', {});
      let seen = null;
      await becomes(async () => { const i = await patInfo(); if (i.get && i.get.phase === 'downloading' && i.get.done > 0) seen = i.get; return !!seen; }, 10000);
      check(seen && seen.total === zip.length && seen.done > 0 && seen.done < zip.length, `progress (${JSON.stringify(seen)})`);
      const info = await finished();
      check(info.path && !info.get, `then done (${JSON.stringify(info).slice(0, 200)})`);
    });

    await scenario('get-cancel', 'Cancel: nothing kept, pat.exe unchanged', async () => {
      await fresh(gh, { bytes: zip, mode: 'ok', chunk: 1 << 20, chunkMs: 200 });
      await api('POST', '/api/pat/get', {});
      await becomes(async () => { const i = await patInfo(); return i.get && i.get.done > 0; }, 10000);
      const c = await api('POST', '/api/pat/get/cancel', {});
      check(c.status === 200, `cancel: 200 (${c.status} ${c.txt.slice(0, 160)})`);
      check(await becomes(async () => !(await patInfo()).get, 5000), 'get back to null');
      await sleep(500);
      const info = await patInfo();
      check(info.path === null, `pat.exe unchanged (${info.path})`);
      check(info.ready === null, `not ready (${JSON.stringify(info.ready)})`);
      check(leftovers().length === 0, `nothing kept (${leftovers().join(', ')})`);
    });

    await scenario('get-twice', 'a second Get while one runs: 409', async () => {
      await fresh(gh, { bytes: zip, mode: 'ok', chunk: 1 << 20, chunkMs: 100 });
      const a = await api('POST', '/api/pat/get', {});
      const b = await api('POST', '/api/pat/get', {});
      check(a.status === 202 && b.status === 409, `202 then 409 (${a.status} / ${b.status} ${b.txt.slice(0, 160)})`);
      await api('POST', '/api/pat/get/cancel', {});
      await becomes(async () => !(await patInfo()).get, 5000);
    });

    await scenario('get-offline', "GitHub not reachable: failed, a plain line, nothing kept", async () => {
      await fresh(gh, { bytes: zip, mode: 'refuse' });
      await api('POST', '/api/pat/get', {});
      const info = await finished();
      const e = (info.get && info.get.error) || '';
      check(info.get && info.get.phase === 'failed', `failed (${JSON.stringify(info.get)})`);
      check(info.ready === null, `not ready (${JSON.stringify(info.ready)})`);
      check(/could not reach GitHub/.test(e) && /internet connection/.test(e) && /Pat's Releases page/.test(e), `the text (${e})`);
      check((e.match(/by hand/g) || []).length === 1, `the by-hand way once (${e})`);
      check(info.path === null && leftovers().length === 0, `nothing set or kept (${leftovers().join(', ')})`);
      const again = await api('POST', '/api/pat/get', {});
      check(again.status === 202, `Get again after a failure: 202 (${again.status})`);
      await finished();
    });

    await scenario('get-wrong', 'another file (SHA-256): "does not match", nothing unpacked or kept', async () => {
      await fresh(gh, { bytes: zip, mode: 'wrong' });
      await api('POST', '/api/pat/get', {});
      const info = await finished();
      const e = (info.get && info.get.error) || '';
      check(info.get && info.get.phase === 'failed' && /does not match/.test(e), `failed: does not match (${e})`);
      check(info.path === null && leftovers().length === 0, `nothing set or kept (${leftovers().join(', ')})`);
    });

    await scenario('get-status', 'HTTP 404: failed, "HTTP 404"', async () => {
      await fresh(gh, { bytes: zip, mode: 'status', status: 404 });
      await api('POST', '/api/pat/get', {});
      const info = await finished();
      const e = (info.get && info.get.error) || '';
      check(info.get && info.get.phase === 'failed' && /HTTP 404/.test(e), `failed: HTTP 404 (${e})`);
      check(!/internet connection/.test(e) && /download Pat by hand/.test(e) && !/Try again\. .*try again/i.test(e), `no internet hint for an HTTP error, the by-hand way (${e})`);
      check(leftovers().length === 0, 'nothing kept');
    });

    await scenario('get-pinned', "without the test's SHA-256 the pinned one counts: the test zip is refused", async () => {
      await fresh(gh, ok, { ORTOO_TEST_PAT_ZIP_SHA256: '' });
      await api('POST', '/api/pat/get', {});
      const info = await finished();
      check(info.get && info.get.phase === 'failed' && /does not match/.test(info.get.error || ''), `refused (${JSON.stringify(info.get)})`);
      check(info.path === null && leftovers().length === 0, 'nothing set or kept');
    });

    const other = (entries) => { const z = makeZip(entries); return { z, sha: sha(z) }; };

    await scenario('get-flat', 'pat.exe at the top of the zip: found there', async () => {
      const { z, sha: s } = other([{ name: 'LICENSE', data: LICENSE, deflate: true }, { name: 'pat.exe', data: exeBytes }]);
      await fresh(gh, { bytes: z, mode: 'ok' }, { ORTOO_TEST_PAT_ZIP_SHA256: s });
      await api('POST', '/api/pat/get', {});
      const info = await finished();
      check(info.path === path.join(PROGRAM, 'pat.exe') && !info.get, `pat.exe set (${JSON.stringify(info).slice(0, 300)})`);
      check(fs.existsSync(path.join(PROGRAM, 'LICENSE')), 'LICENSE beside it');
    });

    await scenario('get-slip', 'a zip with "../evil.txt": refused, nothing written outside, nothing kept', async () => {
      const { z, sha: s } = other([{ name: 'pat.exe', data: exeBytes }, { name: '../evil.txt', data: 'evil' }]);
      await fresh(gh, { bytes: z, mode: 'ok' }, { ORTOO_TEST_PAT_ZIP_SHA256: s });
      await api('POST', '/api/pat/get', {});
      const info = await finished();
      check(info.get && info.get.phase === 'failed' && /not understood/.test(info.get.error || ''), `failed: not understood (${JSON.stringify(info.get)})`);
      check(!fs.existsSync(path.join(PAT_HOME, 'evil.txt')) && !fs.existsSync(path.join(workdir, 'evil.txt')), 'no evil.txt anywhere');
      check(info.path === null && leftovers().length === 0, `nothing set or kept (${leftovers().join(', ')})`);
    });

    await scenario('get-nopat', 'a zip without pat.exe: refused, nothing kept', async () => {
      const { z, sha: s } = other([{ name: 'LICENSE', data: LICENSE }]);
      await fresh(gh, { bytes: z, mode: 'ok' }, { ORTOO_TEST_PAT_ZIP_SHA256: s });
      await api('POST', '/api/pat/get', {});
      const info = await finished();
      check(info.get && info.get.phase === 'failed' && /no pat\.exe/.test(info.get.error || ''), `failed: no pat.exe (${JSON.stringify(info.get)})`);
      check(info.path === null && leftovers().length === 0, `nothing set or kept (${leftovers().join(', ')})`);
    });

    await scenario('get-badpat', 'its pat.exe does not answer as Pat: refused with the reason, nothing kept', async () => {
      const { z, sha: s } = other([{ name: 'pat.exe', data: exeBytes }, { name: 'behaviour.json', data: JSON.stringify({ version: 'garbage' }) }]);
      await fresh(gh, { bytes: z, mode: 'ok' }, { ORTOO_TEST_PAT_ZIP_SHA256: s });
      await api('POST', '/api/pat/get', {});
      const info = await finished();
      check(info.get && info.get.phase === 'failed' && /did not answer as Pat|not Pat|pat version/i.test(info.get.error || '') && /Nothing was kept/.test(info.get.error || ''), `failed with the reason (${JSON.stringify(info.get)})`);
      check(info.path === null && leftovers().length === 0, `nothing set or kept (${leftovers().join(', ')})`);
    });

    // The download and its SHA-256 are right, then Windows does not let pat.exe run (as Windows
    // security blocking it): the reason says so, not "The download failed (spawn UNKNOWN)".
    const BLOCKED = /Windows security may have (?:blocked|removed) it: see Windows Security > Protection history\./;
    const HELP_B = 'Windows security may have blocked it: see Windows Security > Protection history. The rest of Ortoo works.';
    const HELP_R = 'Windows security may have removed it: see Windows Security > Protection history. The rest of Ortoo works.';
    const GOT_START = `Pat was downloaded, but Windows did not start it. ${HELP_B}`;
    const GOT_GONE = `Pat was downloaded, but Windows removed it. ${HELP_R}`;
    const GOT_WRITE = `Pat was downloaded, but Windows did not let Ortoo save it. ${HELP_B}`;
    const debugHas = (...words) => { const t = fs.readFileSync(path.join(DATA, 'ortoo-debug.log'), 'utf8'); return t.split('\n').some((l) => words.every((w) => l.includes(w))); };
    await scenario('get-blocked', 'its pat.exe does not start (spawn UNKNOWN): Windows security may have blocked it; nothing kept', async () => {
      const { z, sha: s } = other([{ name: 'LICENSE', data: LICENSE }, { name: 'pat.exe', data: 'not an exe (as a blocked pat.exe)' }]);
      await fresh(gh, { bytes: z, mode: 'ok' }, { ORTOO_TEST_PAT_ZIP_SHA256: s });
      await api('POST', '/api/pat/get', {});
      const info = await finished();
      const e = (info.get && info.get.error) || '';
      check(info.get && info.get.phase === 'failed', `failed (${JSON.stringify(info.get)})`);
      check(e === GOT_START, `"${GOT_START}" (${e})`);
      check(debugHas('pat.exe', 'UNKNOWN'), "pat.exe's path and the error code in the debug log");
      check(!/download failed|by hand|did not answer/i.test(e), 'not "The download failed", no by-hand way, not "did not answer"');
      check(info.path === null && leftovers().length === 0, `nothing set or kept (${leftovers().join(', ')})`);
    });

    await scenario('get-removed', 'its pat.exe gone right after unpacking (as Windows security does; ORTOO_TEST_PAT_UNPACK_REMOVES): blocked, not "no pat.exe"', async () => {
      const { z, sha: s } = other([{ name: 'LICENSE', data: LICENSE }, { name: 'pat.exe', data: exeBytes }]);
      await fresh(gh, { bytes: z, mode: 'ok' }, { ORTOO_TEST_PAT_ZIP_SHA256: s, ORTOO_TEST_PAT_UNPACK_REMOVES: '1' });
      await api('POST', '/api/pat/get', {});
      const info = await finished();
      const e = (info.get && info.get.error) || '';
      check(info.get && info.get.phase === 'failed' && e === GOT_GONE, `failed: "${GOT_GONE}" (${e})`);
      check(debugHas(path.join(PAT_HOME, 'pat-1.1.0'), 'gone'), 'where it was, in the debug log');
      check(!/has no pat\.exe|by hand/i.test(e), 'not "Pat\'s zip has no pat.exe", no by-hand way');
      check(info.path === null && leftovers().length === 0, `nothing set or kept (${leftovers().join(', ')})`);
      const { z: z2, sha: s2 } = other([{ name: 'LICENSE', data: LICENSE }]);
      await fresh(gh, { bytes: z2, mode: 'ok' }, { ORTOO_TEST_PAT_ZIP_SHA256: s2, ORTOO_TEST_PAT_UNPACK_REMOVES: '1' });
      await api('POST', '/api/pat/get', {});
      const n = await finished();
      check(/has no pat\.exe/.test((n.get && n.get.error) || '') && !BLOCKED.test((n.get && n.get.error) || ''), `a zip that never had pat.exe: still "no pat.exe" (${n.get && n.get.error})`);
    });

    await scenario('get-write-blocked', 'its pat.exe cannot be written while unpacking (as Windows security refusing it): blocked, not "could not be saved"', async () => {
      // An earlier entry makes pat.exe a folder, so writing pat.exe itself fails (EISDIR), as when
      // Windows security refuses the file (UNKNOWN or EPERM).
      const { z, sha: s } = other([{ name: 'pat.exe/readme.txt', data: 'x' }, { name: 'pat.exe', data: exeBytes }]);
      await fresh(gh, { bytes: z, mode: 'ok' }, { ORTOO_TEST_PAT_ZIP_SHA256: s });
      await api('POST', '/api/pat/get', {});
      const info = await finished();
      const e = (info.get && info.get.error) || '';
      check(info.get && info.get.phase === 'failed' && e === GOT_WRITE, `failed: "${GOT_WRITE}" (${e})`);
      check(debugHas(path.join(PAT_HOME, 'pat-1.1.0'), 'pat.exe', 'EISDIR'), "pat.exe's full path and the error code in the debug log");
      check(!/could not be saved|by hand/i.test(e), 'not "The download could not be saved", no by-hand way');
      const o = other([{ name: 'LICENSE/x', data: 'x' }, { name: 'LICENSE', data: LICENSE }, { name: 'pat.exe', data: exeBytes }]);
      await fresh(gh, { bytes: o.z, mode: 'ok' }, { ORTOO_TEST_PAT_ZIP_SHA256: o.sha });
      await api('POST', '/api/pat/get', {});
      const oe = ((await finished()).get || {}).error || '';
      check(/could not be saved/.test(oe) && !BLOCKED.test(oe), `another file not written: still "could not be saved" (${oe})`);
      check(info.path === null && leftovers().length === 0, `nothing set or kept (${leftovers().join(', ')})`);
    });

    await scenario('get-removed-late', "its pat.exe gone once in place, before it is checked (ORTOO_TEST_PAT_UNPACK_REMOVES=placed): \"Pat was downloaded, but Windows removed it\"", async () => {
      const { z, sha: s } = other([{ name: 'LICENSE', data: LICENSE }, { name: 'pat.exe', data: exeBytes }]);
      await fresh(gh, { bytes: z, mode: 'ok' }, { ORTOO_TEST_PAT_ZIP_SHA256: s, ORTOO_TEST_PAT_UNPACK_REMOVES: 'placed' });
      await api('POST', '/api/pat/get', {});
      const info = await finished();
      const e = (info.get && info.get.error) || '';
      check(info.get && info.get.phase === 'failed' && e === GOT_GONE, `failed: "${GOT_GONE}" (${e})`);
      check(debugHas(path.join(PAT_HOME, 'pat-1.1.0', 'pat.exe'), 'not there'), 'its path in the debug log');
      check(info.path === null && leftovers().length === 0, `nothing set or kept (${leftovers().join(', ')})`);
    });

    await scenario('get-check-cancel', "while pat.exe is checked ('checking'): Cancel refused, the check ends it; nothing kept", async () => {
      const { z, sha: s } = other([{ name: 'pat.exe', data: exeBytes }, { name: 'behaviour.json', data: JSON.stringify({ version: 'hang' }) }]);
      await fresh(gh, { bytes: z, mode: 'ok' }, { ORTOO_TEST_PAT_ZIP_SHA256: s });
      await api('POST', '/api/pat/get', {});
      check(await becomes(async () => ((await patInfo()).get || {}).phase === 'checking', 10000), 'phase checking');
      const c = await api('POST', '/api/pat/get/cancel', {});
      check(c.status === 409, `Cancel: 409 (${c.status} ${c.txt.slice(0, 160)})`);
      const n = await api('POST', '/api/pat/get', {});
      check(n.status === 409, `a new Get meanwhile: 409 (${n.status})`);
      const info = await finished(30000);
      check(info.get && info.get.phase === 'failed' && /did not answer/.test(info.get.error || ''), `then failed: did not answer (${JSON.stringify(info.get)})`);
      check(info.path === null && leftovers().length === 0 && (readJson(SETTINGS) || {}).patPath === undefined, `nothing set or kept (${leftovers().join(', ')})`);
    });

    await scenario('get-cancel-again', 'Cancel, then Get at once: the new one completes', async () => {
      await fresh(gh, { bytes: zip, mode: 'ok', chunk: 1 << 20, chunkMs: 100 });
      await api('POST', '/api/pat/get', {});
      await becomes(async () => ((await patInfo()).get || {}).done > 0, 10000);
      await api('POST', '/api/pat/get/cancel', {});
      gh.download = ok;
      const r = await api('POST', '/api/pat/get', {});
      check(r.status === 202, `Get again: 202 (${r.status} ${r.txt.slice(0, 160)})`);
      check((await patInfo()).ready === null, 'not ready while it runs');
      const info = await finished();
      const exe = path.join(PROGRAM, 'pat_1.1.0_windows_i386', 'pat.exe');
      check(info.path === exe && !info.get && fs.existsSync(exe), `done (${JSON.stringify(info).slice(0, 300)})`);
      check(info.ready === '1.1.0', `ready (${JSON.stringify(info.ready)})`);
      const left = leftovers().filter((f) => !f.startsWith('pat-1.1.0\\'));
      check(left.length === 0, `no part or temp folder left (${left.join(', ')})`);
    });

    await scenario('get-keep-old', 'Pat got before, a new Get fails: the old pat-1.1.0 and its pat.exe kept and still set', async () => {
      const a = other([{ name: 'LICENSE', data: LICENSE }, { name: 'pat.exe', data: exeBytes }]);
      await fresh(gh, { bytes: a.z, mode: 'ok' }, { ORTOO_TEST_PAT_ZIP_SHA256: a.sha });
      await api('POST', '/api/pat/get', {});
      const first = await finished();
      const exe = path.join(PROGRAM, 'pat.exe');
      check(first.path === exe, `the first Get set ${exe} (${first.path})`);
      const b = other([{ name: 'pat.exe', data: exeBytes }, { name: 'behaviour.json', data: JSON.stringify({ version: 'garbage' }) }]);
      await stopServer();
      gh.download = { bytes: b.z, mode: 'ok' };
      await startServer({ ORTOO_TEST_PAT_ZIP_SHA256: b.sha });
      await api('POST', '/api/pat/get', {});
      const info = await finished();
      check(info.get && info.get.phase === 'failed', `the second fails (${JSON.stringify(info.get)})`);
      check(info.path === exe && fs.existsSync(exe) && fs.existsSync(path.join(PROGRAM, 'LICENSE')) && !fs.existsSync(path.join(PROGRAM, 'behaviour.json')), 'the old pat-1.1.0 kept as it was, still set');
      const left = leftovers().filter((f) => !f.startsWith('pat-1.1.0\\'));
      check(left.length === 0, `nothing else left (${left.join(', ')})`);
    });

    await scenario('get-gone', "pat.exe set by Get, then gone (as Windows security deletes it): GET /api/pat gone; Get again: Pat's settings and mail as they were, saved, Open on /ui", async () => {
      await fresh(gh, ok);
      await api('POST', '/api/pat/get', {});
      const a = await finished();
      check(a.path && fs.existsSync(a.path) && a.gone === false, `Get: pat.exe set and there (${JSON.stringify(a).slice(0, 200)})`);
      const o = await api('POST', '/api/pat/open', {});
      check(o.status === 200, `Open: Pat starts, writes its config.json (${o.status} ${o.txt.slice(0, 160)})`);
      await endPats();
      // Save Changes in Pat's page, and a message in Pat's mailbox.
      const cfg = path.join(PAT_HOME, 'config', 'pat', 'config.json');
      fs.writeFileSync(cfg, JSON.stringify({ mycall: 'N3LO', locator: 'FN20', secure_login_password: 'secret' }));
      const mail = path.join(PAT_HOME, 'data', 'pat', 'mailbox', 'N3LO', 'in', 'TEST1.b2f');
      fs.mkdirSync(path.dirname(mail), { recursive: true });
      fs.writeFileSync(mail, 'a message');
      const cfg0 = fs.readFileSync(cfg);
      check((await patInfo()).saved === true, 'saved once');
      await becomes(() => { try { fs.rmSync(a.path); return true; } catch { return false; } }, 5000);
      const g = await patInfo();
      check(!fs.existsSync(a.path) && g.path === a.path && g.gone === true, `pat.exe deleted: still set, gone (${JSON.stringify(g).slice(0, 200)})`);
      const r = await api('POST', '/api/pat/get', {});
      check(r.status === 202, `Get again: 202 (${r.status} ${r.txt.slice(0, 160)})`);
      const b = await finished();
      check(b.path === a.path && fs.existsSync(a.path) && !b.get && b.gone === false && b.ready === '1.1.0', `pat.exe back, set, not gone, ready (${JSON.stringify(b).slice(0, 200)})`);
      check(fs.readFileSync(cfg).equals(cfg0) && fs.readFileSync(mail, 'utf8') === 'a message', "Pat's settings and mail as they were");
      check(b.saved === true, 'still saved: nothing to enter again');
      const o2 = await api('POST', '/api/pat/open', {});
      check(o2.status === 200 && o2.json && /\/ui$/.test(o2.json.url || ''), `Open: Pat's main page .../ui, not its settings page (${o2.json && o2.json.url})`);
      await endPats();
    });

    await scenario('get-refused', 'foreign Origin, not JSON, foreign Host: refused, nothing downloaded', async () => {
      await fresh(gh, ok);
      const a = await api('POST', '/api/pat/get', {}, { headers: { Origin: 'http://evil.example' } });
      const b = await api('POST', '/api/pat/get', 'x=1', { raw: true, headers: { 'Content-Type': 'application/x-www-form-urlencoded' } });
      const c = await api('POST', '/api/pat/get', {}, { headers: { Host: 'evil.example' } });
      const d = await api('POST', '/api/pat/get/cancel', {}, { headers: { Origin: 'http://evil.example' } });
      check(a.status === 403 && b.status === 415 && c.status === 403 && d.status === 403, `403, 415, 403, 403 (${a.status}, ${b.status}, ${c.status}, ${d.status})`);
      await sleep(500);
      check(gh.requests.length === 0 && !(await patInfo()).get, 'nothing downloaded');
      // Cancel refused too: a running download goes on.
      gh.download = { bytes: zip, mode: 'ok', chunk: 1 << 20, chunkMs: 200 };
      await api('POST', '/api/pat/get', {});
      const e = await api('POST', '/api/pat/get/cancel', 'x=1', { raw: true, headers: { 'Content-Type': 'application/x-www-form-urlencoded' } });
      const f = await api('POST', '/api/pat/get/cancel', {}, { headers: { Host: 'evil.example' } });
      check(e.status === 415 && f.status === 403, `cancel: 415 (a form), 403 (foreign Host) (${e.status}, ${f.status})`);
      const g = await patInfo();
      check(g.get && g.get.phase === 'downloading', `the download goes on (${JSON.stringify(g.get)})`);
      await api('POST', '/api/pat/get/cancel', {});
      await becomes(async () => !(await patInfo()).get, 5000);
    });
  } catch (err) {
    out(`setup failed: ${err.stack || err.message}`);
    results.push({ name: 'setup', title: err.message, ok: false });
  } finally {
    await stopServer();
    await endPats();
    if (gh) await gh.close().catch(() => {});
    for (const s of held) s.close();
  }
  console.log('');
  for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name.padEnd(14)} ${r.title}`);
  const passed = results.filter((r) => r.ok).length;
  const failed = results.length - passed;
  console.log(`${passed} passed, ${failed} failed (of ${results.length})${failed ? '' : ' - ALL PASS'}`);
  process.exit(failed ? 1 : 0);
})();
