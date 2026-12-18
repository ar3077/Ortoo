// update-test.js — the update check, server side (update stage 1: check only, no install):
// GET /api/update, POST /api/update/check, state.update, the startup check and its line,
// the checkUpdates setting, and exactly what is sent to GitHub. A fake GitHub
// (tools/update/fake-github.js) stands in, through ORTOO_UPDATE_API.
//
//   node tools/update-test.js [workdir] [--only name,name]
//
// One Ortoo at a time on HTTP 3461; the fake GitHub on 7995; 7997 has no listener (GitHub
// not reachable). No modem: the command port points at 7993, where nothing listens.
// Scratch settings and copies only: your settings.json is never touched; nothing goes to the
// real GitHub (every run sets ORTOO_UPDATE_API, or is one that must not check at all).
//
// Who may check (C:\temp\update-check-proposal.txt, 1): an installed release build only:
// server.js in a folder named app beside version.txt, its version X.Y.Z (no "-dev+").
// A test build: "This is a test build (<version>): it is not offered releases." A checkout or
// the stick bundle: "This copy of Ortoo runs from a folder, not from the installer: it is not
// offered releases." Tests lift the rule only with ORTOO_UPDATE_API and ORTOO_UPDATE_AS
// (the version to act as) together.
//
//   rules-checkout  this checkout: GET /api/update { allowed: false, why, current: package.json's,
//                   checkAtStartup: true, update: null }; POST /api/update/check 409 with why;
//                   state.update null; no request, also with ORTOO_UPDATE_API alone or
//                   ORTOO_UPDATE_AS alone (the 409 asked with ORTOO_UPDATE_API alone: a run without
//                   it asks for no check, so a mistake can never reach the real GitHub)
//   rules-test      an installed test build (version.txt "0.1.1-dev+...") with ORTOO_UPDATE_API:
//                   not allowed, the test-build why, 409, no request at startup
//   rules-release   an installed release build (version.txt "0.1.1") with ORTOO_UPDATE_API only:
//                   allowed, current 0.1.1, the startup check runs and finds 0.1.2
//   newer           by hand: 200 { update } with phase 'result', by 'hand', current, latest
//                   { version, line, url, newer: true }, error null; the same in GET /api/update and
//                   state.update; no line in the messages; current is the version acted as (0.0.5)
//   latest-lower    the same version: newer false; an older one: newer false
//   body-line       the release body's first line, shown only as "Update: Optional" or "Update: All
//                   stations together" (optionally followed by " - ..."), else null
//   html-url        the release page link only as https://github.com/ar3077/Ortoo/releases/tag/<tag>,
//                   else https://github.com/ar3077/Ortoo/releases
//   errors          by hand, one plain line each: 404, 403, 429, 500, not JSON, a bad tag, no
//                   answer within the timeout (ORTOO_UPDATE_TIMEOUT_MS 1500: "1.5 s"), not
//                   reachable; phase 'error', latest null; no line in the messages
//   startup         20 s after start by default (none by 19 s, one by 23 s); with ORTOO_UPDATE_START_MS:
//                   none before it, one check after; a newer version: one line "Ortoo 0.1.2 is
//                   available (Update: Optional): Help > Check for updates..." (without the
//                   parenthesis when the body has no Update line); a check by hand then adds no
//                   second line; the same version or an error: no line (quiet), state.update
//                   says by 'startup'; checkUpdates false: no request at all, also when turned off
//                   after the start but before the check's time
//   newest          (review 1) state.update.newest: the last newer version found, kept through a
//                   failed or a running check, null once a check finds none
//   join-startup    (review 2, 3) a check by hand joining the startup check, and the startup check's
//                   time coming during one by hand: one request, by 'hand', the startup line once
//   api-local       (review 7) ORTOO_UPDATE_API only http://127.0.0.1 / http://localhost[:port][/]:
//                   anything else: "ORTOO_UPDATE_API is not a local test address (http://127.0.0.1 or
//                   http://localhost): no update checks." (409), also for ORTOO_UPDATE_AS
//   sent            one GET of /repos/ar3077/Ortoo/releases/latest, no query, User-Agent "Ortoo",
//                   Accept application/vnd.github+json, X-GitHub-Api-Version 2022-11-28; no
//                   Cookie, no Authorization; no header carries the call sign or the version
//   join            two checks by hand at once: one request, the same answer for both
//   setting         checkUpdates: missing = on; POST /api/settings false / true, and GET /api/update's
//                   checkAtStartup follows

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { fakeGitHub, release, LATEST } = require('./update/fake-github');

const REPO = path.join(__dirname, '..');
const HTTP = 3461;
const GH = 7995;
const DEAD = 7997;
const MODEM = 7993;
const CALL = 'K9UPD';
const args = process.argv.slice(2);
const onlyAt = args.indexOf('--only');
const only = onlyAt >= 0 ? String(args[onlyAt + 1] || '').split(',').filter(Boolean) : null;
const positional = args.filter((a, i) => !(onlyAt >= 0 && (i === onlyAt || i === onlyAt + 1)));
const workdir = path.resolve(positional[0] || fs.mkdtempSync(path.join(os.tmpdir(), 'ortoo-update-test-')));
fs.mkdirSync(workdir, { recursive: true });
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
const t0 = Date.now();
const out = (...p) => console.log(`[${String(((Date.now() - t0) / 1000).toFixed(1)).padStart(5)} s]`, ...p);
const J = (v) => JSON.stringify(v);

const PKG = JSON.parse(fs.readFileSync(path.join(REPO, 'package.json'), 'utf8'));
const APP_FILES = ['server.js', 'console-writer.js', 'deliveries.js', 'form-loader.js', 'relay-store.js',
  'package.json', 'settings.default.json', 'LICENSE', 'public', 'forms'];

// The texts (C:\temp\update-check-proposal.txt, 7 and 8).
const WHY_CHECKOUT = 'This copy of Ortoo runs from a folder, not from the installer: it is not offered releases.';
const whyTest = (v) => `This is a test build (${v}): it is not offered releases.`;
const RELEASES = 'https://github.com/ar3077/Ortoo/releases';
const T_UNREACHABLE = 'Could not reach GitHub (no internet?). Try again later.';
const T_TIMEOUT = 'GitHub did not answer within 1.5 s. Try again later.';
const T_RATE = 'GitHub refused the check for now (too many checks from this network). Try again in an hour.';
const T_404 = 'GitHub has no release of Ortoo yet.';
const tHttp = (n) => `GitHub answered with an error (HTTP ${n}). Try again later.`;
const T_NOT_UNDERSTOOD = `GitHub's answer was not understood. See the releases page: ${RELEASES}`;
const WHY_API = 'ORTOO_UPDATE_API is not a local test address (http://127.0.0.1 or http://localhost): no update checks.';
const startupLine = (v, line) => `Ortoo ${v} is available${line ? ` (${line})` : ''}: Help > Check for updates...`;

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
// An installed layout: <w>\<name>\app\ (the app files) beside version.txt saying this version.
function installed(name, version) {
  const inst = path.join(workdir, name);
  copyApp(path.join(inst, 'app'));
  fs.writeFileSync(path.join(inst, 'version.txt'), `Ortoo ${version} (abcdef1234567890abcdef1234567890abcdef12), VardeFM 0.3.2-ortoo.6, Node 24.23.0, built 2026-12-18T00:00:00Z\r\n`);
  return path.join(inst, 'app');
}

let ortoo = null;
let runN = 0;
// Starts Ortoo from serverDir with these ORTOO_UPDATE_* (and other) variables; settings extra.
async function startOrtoo(serverDir, { env = {}, settings = {} } = {}) {
  await stopOrtoo();
  const dataDir = path.join(workdir, `data-${++runN}`);
  fs.mkdirSync(path.join(dataDir, 'files'), { recursive: true });
  const settingsPath = path.join(dataDir, 'settings.json');
  fs.writeFileSync(settingsPath, JSON.stringify({
    callsign: CALL, varaHost: '127.0.0.1', varaCmdPort: MODEM, varaDataPort: MODEM + 1,
    httpPort: HTTP, listen: true, modem: 'auto', saveLog: false, downloadDir: path.join(dataDir, 'files'),
    kissHost: '127.0.0.1', kissPort: MODEM + 2, ...settings,
  }, null, 2));
  const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('ORTOO_UPDATE_')));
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
async function api(method, p, body) {
  const r = await fetch(`http://127.0.0.1:${HTTP}${p}`, {
    method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined,
  });
  const txt = await r.text();
  let json = null; try { json = JSON.parse(txt); } catch { /* not JSON */ }
  return { status: r.status, json, txt };
}
const stateNow = async () => (await api('GET', '/api/state')).json;
// The update fields that don't change from run to run (at is a time).
const steady = (u) => (u && typeof u === 'object' ? Object.fromEntries(Object.entries(u).filter(([k]) => k !== 'at')) : u);

const API = `http://127.0.0.1:${GH}`;
const AS = { ORTOO_UPDATE_API: API, ORTOO_UPDATE_AS: '0.1.1', ORTOO_UPDATE_TIMEOUT_MS: '1500' };
const QUIET = { checkUpdates: false }; // no startup check: the checks by hand alone

let gh;
(async () => {
  out(`workdir ${workdir}`);
  try {
    gh = await fakeGitHub(GH);

    await scenario('rules-checkout', 'a checkout: not offered releases; nothing is asked, also with one override alone', async () => {
      // Without ORTOO_UPDATE_API a mistake would ask the real GitHub: those runs ask for no check (none
      // by hand, and the startup check's default 20 s is not reached); the 409 and the startup rule are
      // seen with ORTOO_UPDATE_API (the fake) alone.
      for (const [what, env] of [['no overrides', {}], ['ORTOO_UPDATE_API alone', { ORTOO_UPDATE_API: API, ORTOO_UPDATE_START_MS: '200' }],
        ['ORTOO_UPDATE_AS alone', { ORTOO_UPDATE_AS: '0.1.1' }]]) {
        gh.requests = [];
        await startOrtoo(REPO, { env });
        const g = await api('GET', '/api/update');
        check(g.status === 200 && g.json && g.json.allowed === false && g.json.why === WHY_CHECKOUT && g.json.current === PKG.version
          && g.json.checkAtStartup === true && g.json.update === null, `${what}: GET /api/update ${g.status} ${g.txt}`);
        if (env.ORTOO_UPDATE_API) {
          const c = await api('POST', '/api/update/check');
          check(c.status === 409 && c.json && c.json.error === WHY_CHECKOUT, `${what}: POST /api/update/check ${c.status} ${c.txt}`);
        }
        await sleep(1200);
        const s = await stateNow();
        check(s.state.update === null, `${what}: state.update null (${J(s.state.update)})`);
        check(gh.requests.length === 0, `${what}: nothing asked of GitHub (${gh.requests.length} requests)`);
      }
    });

    await scenario('rules-test', 'an installed test build: not offered releases; no request at startup', async () => {
      gh.requests = [];
      gh.reply = { status: 200, json: release('0.1.2') };
      const v = '0.1.1-dev+abcdef123456.t1';
      await startOrtoo(installed('inst-test', v), { env: { ORTOO_UPDATE_API: API, ORTOO_UPDATE_START_MS: '200' } });
      const g = await api('GET', '/api/update');
      check(g.json && g.json.allowed === false && g.json.why === whyTest(v) && g.json.current === v && g.json.update === null, `GET /api/update ${g.txt}`);
      const c = await api('POST', '/api/update/check');
      check(c.status === 409 && c.json && c.json.error === whyTest(v), `POST /api/update/check ${c.status} ${c.txt}`);
      await sleep(1200);
      check(gh.requests.length === 0, `nothing asked of GitHub (${gh.requests.length})`);
    });

    await scenario('rules-release', 'an installed release build: allowed with ORTOO_UPDATE_API alone; the startup check runs', async () => {
      gh.requests = [];
      gh.reply = { status: 200, json: release('0.1.2') };
      await startOrtoo(installed('inst-rel', '0.1.1'), { env: { ORTOO_UPDATE_API: API, ORTOO_UPDATE_START_MS: '300' } });
      const g = await api('GET', '/api/update');
      check(g.json && g.json.allowed === true && g.json.why === '' && g.json.current === '0.1.1' && g.json.checkAtStartup === true, `GET /api/update ${g.txt}`);
      const ok = await becomes(async () => { const s = await stateNow(); return s.state.update && s.state.update.phase === 'result'; }, 5000);
      const s = await stateNow();
      check(ok && gh.requests.length === 1 && s.state.update.by === 'startup' && s.state.update.latest && s.state.update.latest.version === '0.1.2'
        && s.state.update.latest.newer === true, `the startup check found 0.1.2 (${gh.requests.length} requests, ${J(s.state.update)})`);
    });

    await scenario('newer', 'by hand: a newer release; the result in the answer, GET /api/update and state.update; no line', async () => {
      gh.reply = { status: 200, json: release('0.1.2') };
      await startOrtoo(REPO, { env: AS, settings: QUIET });
      const before = (await stateNow()).log.length;
      const c = await api('POST', '/api/update/check');
      const want = { phase: 'result', by: 'hand', current: '0.1.1', latest: { version: '0.1.2', line: 'Update: Optional', url: 'https://github.com/ar3077/Ortoo/releases/tag/v0.1.2', newer: true }, error: null, newest: '0.1.2' };
      check(c.status === 200 && c.json && J(steady(c.json.update)) === J(want), `POST: ${c.status} ${c.txt}`);
      check(c.json && c.json.update && Number.isFinite(c.json.update.at) && Math.abs(Date.now() - c.json.update.at) < 10000, `update.at is the time of the check (${c.json && c.json.update && c.json.update.at})`);
      const g = await api('GET', '/api/update');
      check(g.json && g.json.allowed === true && g.json.current === '0.1.1' && J(steady(g.json.update)) === J(want), `GET /api/update: ${g.txt}`);
      const s = await stateNow();
      check(J(steady(s.state.update)) === J(want), `state.update: ${J(s.state.update)}`);
      check(s.log.length === before, `no line in the messages (${s.log.slice(before).map((l) => l.text).join(' | ') || 'none'})`);
      // (mutation check) current is the version acted as, not package.json's.
      await startOrtoo(REPO, { env: { ...AS, ORTOO_UPDATE_AS: '0.0.5' }, settings: QUIET });
      const c5 = await api('POST', '/api/update/check');
      const g5 = await api('GET', '/api/update');
      check(c5.json && c5.json.update && c5.json.update.current === '0.0.5' && c5.json.update.latest.newer === true && g5.json.current === '0.0.5',
        `ORTOO_UPDATE_AS 0.0.5: current "0.0.5" in the check and GET /api/update, 0.1.2 newer (${c5.txt} / ${g5.json && g5.json.current})`);
    });

    await scenario('latest-lower', 'the same version, or an older one: newer false', async () => {
      await startOrtoo(REPO, { env: AS, settings: QUIET });
      for (const [v, what] of [['0.1.1', 'the same version'], ['0.1.0', 'an older one'], ['0.0.9', 'older by its minor'], ['0.1.10', 'newer by a two-digit patch']]) {
        gh.reply = { status: 200, json: release(v) };
        const c = await api('POST', '/api/update/check');
        const u = c.json && c.json.update;
        const newer = v === '0.1.10';
        check(u && u.phase === 'result' && u.latest && u.latest.version === v && u.latest.newer === newer && u.error === null, `${what} (${v}): newer ${newer} (${J(u)})`);
      }
    });

    await scenario('body-line', 'the body\'s first line: "Update: Optional" / "Update: All stations together" only', async () => {
      await startOrtoo(REPO, { env: AS, settings: QUIET });
      for (const [body, want] of [
        ['Update: Optional\r\n\r\n## What is new', 'Update: Optional'],
        ['Update: All stations together - this version changes what goes over the air\n', 'Update: All stations together'],
        ['Update: Optional - stations on different versions still work with each other', 'Update: Optional'],
        ['  Update: Optional  \r\nmore', 'Update: Optional'],
        ['Update: Optional (first release)', null],
        ['Notes first\nUpdate: Optional', null],
        ['<b>Update: Optional</b>', null],
        ['update: optional', null],
        ['', null],
        [null, null],
      ]) {
        gh.reply = { status: 200, json: release('0.1.2', { body }) };
        const c = await api('POST', '/api/update/check');
        const u = c.json && c.json.update;
        check(u && u.phase === 'result' && u.latest && u.latest.line === want, `body ${J(body)}: line ${J(want)} (${J(u && u.latest && u.latest.line)})`);
      }
    });

    await scenario('html-url', 'the release page link: only github.com/ar3077/Ortoo/releases/tag/<tag>, else the releases page', async () => {
      await startOrtoo(REPO, { env: AS, settings: QUIET });
      for (const [u, want] of [
        ['https://github.com/ar3077/Ortoo/releases/tag/v0.1.2', 'https://github.com/ar3077/Ortoo/releases/tag/v0.1.2'],
        ['https://evil.example/ar3077/Ortoo/releases/tag/v0.1.2', RELEASES],
        ['http://github.com/ar3077/Ortoo/releases/tag/v0.1.2', RELEASES],
        ['https://github.com/ar3077/Ortoo/releases/tag/v0.1.2"><script>x</script>', RELEASES],
        ['https://github.com/someone/Ortoo/releases/tag/v0.1.2', RELEASES],
        ['https://github.com/ar3077/Ortoo/releases/tag/v0.1.1', RELEASES], // (review 8) another release's page
        [null, RELEASES],
      ]) {
        gh.reply = { status: 200, json: release('0.1.2', { htmlUrl: u }) };
        const c = await api('POST', '/api/update/check');
        const x = c.json && c.json.update;
        check(x && x.latest && x.latest.url === want, `html_url ${J(u)}: ${want} (${J(x && x.latest && x.latest.url)})`);
      }
    });

    await scenario('errors', 'by hand: one plain line for each failure; phase error; no line in the messages', async () => {
      await startOrtoo(REPO, { env: AS, settings: QUIET });
      for (const [what, reply, want] of [
        ['404', { status: 404, json: { message: 'Not Found' } }, T_404],
        ['403', { status: 403, json: { message: 'API rate limit exceeded' } }, T_RATE],
        ['429', { status: 429, json: { message: 'Too many' } }, T_RATE],
        ['500', { status: 500, json: { message: 'oops' } }, tHttp(500)],
        ['502', { status: 502, text: 'Bad gateway' }, tHttp(502)],
        ['not JSON', { status: 200, text: '<html>not json</html>' }, T_NOT_UNDERSTOOD],
        ['a JSON list', { status: 200, json: [] }, T_NOT_UNDERSTOOD],
        ['tag without v', { status: 200, json: release('0.1.2', { tag: '0.1.2' }) }, T_NOT_UNDERSTOOD],
        ['tag v0.1', { status: 200, json: release('0.1.2', { tag: 'v0.1' }) }, T_NOT_UNDERSTOOD],
        ['tag v0.1.2-beta', { status: 200, json: release('0.1.2', { tag: 'v0.1.2-beta' }) }, T_NOT_UNDERSTOOD],
        ['tag v00.1.1 (review 8: leading zeros)', { status: 200, json: release('0.1.2', { tag: 'v00.1.1' }) }, T_NOT_UNDERSTOOD],
        ['a reply over 1 MB (review 8)', { status: 200, json: release('0.1.2', { body: `Update: Optional\n${'x'.repeat(1100000)}` }) }, T_NOT_UNDERSTOOD],
        ['no answer within the timeout', { delayMs: 3000, status: 200, json: release('0.1.2') }, T_TIMEOUT],
      ]) {
        gh.reply = reply;
        const t = Date.now();
        const c = await api('POST', '/api/update/check');
        const u = c.json && c.json.update;
        check(c.status === 200 && u && u.phase === 'error' && u.by === 'hand' && u.latest === null && u.error === want,
          `${what}: "${want}" (${c.status} ${J(u)}${what.startsWith('no answer') ? `, after ${Date.now() - t} ms` : ''})`);
      }
      await stopOrtoo();
      await startOrtoo(REPO, { env: { ...AS, ORTOO_UPDATE_API: `http://127.0.0.1:${DEAD}` }, settings: QUIET });
      const c = await api('POST', '/api/update/check');
      const u = c.json && c.json.update;
      check(c.status === 200 && u && u.phase === 'error' && u.error === T_UNREACHABLE, `not reachable: "${T_UNREACHABLE}" (${J(u)})`);
      const s = await stateNow();
      check(!s.log.some((l) => /GitHub|update/i.test(l.text)), `no line in the messages (${s.log.filter((l) => /GitHub|update/i.test(l.text)).map((l) => l.text).join(' | ') || 'none'})`);
    });

    await scenario('startup', 'the startup check: when, its one line, quiet otherwise, off with checkUpdates false', async () => {
      // Default delay: 20 s (review 5: the Full Guide says 20 seconds). None by 19 s, one by 23 s.
      gh.requests = [];
      gh.reply = { status: 200, json: release('0.1.2') };
      await startOrtoo(REPO, { env: AS });
      const tDef = Date.now();
      await sleep(19000 - (Date.now() - tDef));
      const by19 = gh.requests.length;
      await becomes(() => gh.requests.length > 0, 4000);
      check(by19 === 0 && gh.requests.length === 1, `default delay 20 s: none by 19 s (${by19}), one by 23 s (${gh.requests.length})`);
      // ORTOO_UPDATE_START_MS 1500: none at 0.7 s, one by 4 s.
      gh.requests = [];
      await startOrtoo(REPO, { env: { ...AS, ORTOO_UPDATE_START_MS: '1500' } });
      const tStart = Date.now();
      await sleep(700);
      const early = gh.requests.length;
      await becomes(() => gh.requests.length > 0, 4000);
      check(early === 0 && gh.requests.length === 1, `ORTOO_UPDATE_START_MS 1500: none at 0.7 s (${early}), one after (${gh.requests.length}, at ${gh.requests[0] ? gh.requests[0].at - tStart : '?'} ms)`);
      const one = await becomes(async () => (await stateNow()).log.some((l) => l.text === startupLine('0.1.2', 'Update: Optional')), 3000);
      let s = await stateNow();
      const lines = s.log.filter((l) => /0\.1\.2|Check for updates/.test(l.text));
      check(one && lines.length === 1 && lines[0].kind === 'sys' && !lines[0].tone, `one line: "${startupLine('0.1.2', 'Update: Optional')}" (${J(lines)})`);
      check(s.state.update && s.state.update.by === 'startup' && s.state.update.phase === 'result', `state.update by 'startup' (${J(s.state.update)})`);
      const c = await api('POST', '/api/update/check');
      s = await stateNow();
      check(c.status === 200 && s.log.filter((l) => /0\.1\.2|Check for updates/.test(l.text)).length === 1 && s.state.update.by === 'hand', `a check by hand after it: no second line, by 'hand' (${J(s.state.update)})`);

      // No Update line in the body: the line without the parenthesis.
      gh.reply = { status: 200, json: release('0.1.3', { body: 'Notes.' }) };
      await startOrtoo(REPO, { env: { ...AS, ORTOO_UPDATE_START_MS: '200' } });
      const bare = await becomes(async () => (await stateNow()).log.some((l) => l.text === startupLine('0.1.3', null)), 4000);
      check(bare, `no Update line: "${startupLine('0.1.3', null)}"`);

      // Quiet: the same version, and an error.
      for (const [what, reply, phase] of [['the same version', { status: 200, json: release('0.1.1') }, 'result'], ['404', { status: 404, json: {} }, 'error'],
        ['not reachable', null, 'error']]) {
        gh.reply = reply || gh.reply;
        await startOrtoo(REPO, { env: { ...AS, ORTOO_UPDATE_START_MS: '200', ...(reply ? {} : { ORTOO_UPDATE_API: `http://127.0.0.1:${DEAD}` }) } });
        const done = await becomes(async () => { const x = (await stateNow()).state.update; return x && x.phase === phase; }, 4000);
        await sleep(300);
        s = await stateNow();
        const noisy = s.log.filter((l) => /GitHub|update|0\.1\.|available/i.test(l.text));
        check(done && s.state.update.by === 'startup' && !noisy.length, `${what}: quiet, state.update ${phase} by 'startup' (${J(s.state.update)}; lines: ${noisy.map((l) => l.text).join(' | ') || 'none'})`);
      }

      // checkUpdates false: nothing asked.
      gh.requests = [];
      gh.reply = { status: 200, json: release('0.1.2') };
      await startOrtoo(REPO, { env: { ...AS, ORTOO_UPDATE_START_MS: '200' }, settings: { checkUpdates: false } });
      await sleep(1500);
      s = await stateNow();
      check(gh.requests.length === 0 && s.state.update === null, `checkUpdates false: no request (${gh.requests.length}), state.update null (${J(s.state.update)})`);
      // (mutation check) turned off after the start, before the check's time: none either.
      gh.requests = [];
      await startOrtoo(REPO, { env: { ...AS, ORTOO_UPDATE_START_MS: '1500' } });
      await api('POST', '/api/settings', { checkUpdates: false });
      await sleep(2500);
      s = await stateNow();
      check(gh.requests.length === 0 && s.state.update === null, `turned off before the startup check's time: no request (${gh.requests.length}), state.update null`);
    });

    await scenario('newest', '(review 1) state.update.newest: the last newer version found, kept through a failed or a running check', async () => {
      await startOrtoo(REPO, { env: AS, settings: QUIET });
      gh.reply = { status: 200, json: release('0.1.2') };
      let u = (await api('POST', '/api/update/check')).json.update;
      check(u.newest === '0.1.2', `found 0.1.2: newest "0.1.2" (${J(u)})`);
      gh.reply = { status: 403, json: { message: 'rate limit' } };
      u = (await api('POST', '/api/update/check')).json.update;
      check(u.phase === 'error' && u.latest === null && u.newest === '0.1.2', `a failed check after it: newest still "0.1.2" (${J(u)})`);
      gh.reply = { delayMs: 1200, status: 200, json: release('0.1.2') };
      const pending = api('POST', '/api/update/check');
      await sleep(400);
      const s = await stateNow();
      check(s.state.update.phase === 'checking' && s.state.update.newest === '0.1.2', `while a check runs: newest still "0.1.2" (${J(s.state.update)})`);
      await pending;
      gh.reply = { status: 200, json: release('0.1.1') };
      u = (await api('POST', '/api/update/check')).json.update;
      check(u.phase === 'result' && u.newest === null, `a check finding no newer version: newest null (${J(u)})`);
    });

    await scenario('join-startup', '(review 2, 3) the startup check and a check by hand at once: one request, by hand, the startup line once', async () => {
      // A check by hand joins the running startup check.
      gh.reply = { delayMs: 1500, status: 200, json: release('0.1.2') };
      gh.requests = [];
      await startOrtoo(REPO, { env: { ...AS, ORTOO_UPDATE_START_MS: '300', ORTOO_UPDATE_TIMEOUT_MS: '5000' } });
      await becomes(() => gh.requests.length > 0, 3000);
      const c = await api('POST', '/api/update/check');
      await sleep(300);
      let s = await stateNow();
      let lines = s.log.filter((l) => l.text === startupLine('0.1.2', 'Update: Optional'));
      check(gh.requests.length === 1 && c.json.update.by === 'hand' && s.state.update.by === 'hand' && lines.length === 1,
        `by hand joining the startup check: one request (${gh.requests.length}), by 'hand' (${c.json.update.by}), the startup line once (${lines.length})`);
      // The startup check's time comes while a check by hand runs: it joins, and its line is still written.
      gh.reply = { delayMs: 2000, status: 200, json: release('0.1.2') };
      gh.requests = [];
      await startOrtoo(REPO, { env: { ...AS, ORTOO_UPDATE_START_MS: '1000', ORTOO_UPDATE_TIMEOUT_MS: '5000' } });
      const c2 = await api('POST', '/api/update/check');
      await sleep(300);
      s = await stateNow();
      lines = s.log.filter((l) => l.text === startupLine('0.1.2', 'Update: Optional'));
      check(gh.requests.length === 1 && c2.json.update.by === 'hand' && lines.length === 1,
        `the startup check joining one by hand: one request (${gh.requests.length}), by 'hand', the startup line once (${lines.length})`);
    });

    await scenario('api-local', '(review 7) ORTOO_UPDATE_API only as http://127.0.0.1 or http://localhost: anything else, no update checks', async () => {
      const rel = installed('inst-api', '0.1.1');
      // (mutation check) only addresses that never leave this PC: a mistake must not reach any other host.
      for (const bad of [`http://127.0.0.2:${DEAD}`, `http://127.0.0.10:${DEAD}`, `https://127.0.0.1:${DEAD}`, `ftp://127.0.0.1:${DEAD}`,
        `http://[::1]:${DEAD}`, `http://127.0.0.1:${DEAD}/x`, 'file:///C:/x']) {
        gh.requests = [];
        await startOrtoo(rel, { env: { ORTOO_UPDATE_API: bad } });
        const g = await api('GET', '/api/update');
        const c = await api('POST', '/api/update/check');
        check(g.json && g.json.allowed === false && g.json.why === WHY_API && c.status === 409 && c.json.error === WHY_API,
          `an installed release with ORTOO_UPDATE_API ${bad}: not allowed, "${WHY_API}", 409 (${g.txt} / ${c.status})`);
      }
      await startOrtoo(REPO, { env: { ORTOO_UPDATE_API: `http://127.0.0.2:${DEAD}`, ORTOO_UPDATE_AS: '0.1.1' } });
      const g = await api('GET', '/api/update');
      check(g.json && g.json.allowed === false && g.json.why === WHY_API, `a checkout with ORTOO_UPDATE_AS and a foreign ORTOO_UPDATE_API: not allowed (${g.txt})`);
      for (const good of [`http://localhost:${GH}`, `http://127.0.0.1:${GH}/`]) {
        gh.reply = { status: 200, json: release('0.1.2') };
        await startOrtoo(rel, { env: { ORTOO_UPDATE_API: good } });
        const c = await api('POST', '/api/update/check');
        check(c.status === 200 && c.json.update.latest && c.json.update.latest.version === '0.1.2', `ORTOO_UPDATE_API ${good}: allowed, it asks the fake (${c.status})`);
      }
    });

    await scenario('sent', 'exactly what is sent to GitHub: one GET, no query, three headers set, nothing about the station', async () => {
      gh.reply = { status: 200, json: release('0.1.2') };
      await startOrtoo(REPO, { env: AS, settings: QUIET });
      gh.requests = [];
      await api('POST', '/api/update/check');
      await sleep(500);
      const r = gh.requests;
      check(r.length === 1 && r[0].method === 'GET' && r[0].path === LATEST && r[0].query === '' && r[0].url === LATEST, `one GET ${LATEST}, no query (${J(r.map((x) => `${x.method} ${x.url}`))})`);
      const h = (r[0] && r[0].headers) || {};
      check(h['user-agent'] === 'Ortoo', `User-Agent "Ortoo" (${J(h['user-agent'])})`);
      check(h.accept === 'application/vnd.github+json', `Accept application/vnd.github+json (${J(h.accept)})`);
      check(h['x-github-api-version'] === '2022-11-28', `X-GitHub-Api-Version 2022-11-28 (${J(h['x-github-api-version'])})`);
      check(!('cookie' in h) && !('authorization' in h), `no Cookie, no Authorization (${Object.keys(h).join(', ')})`);
      const leak = Object.entries(h).filter(([, v]) => new RegExp(`${CALL}|0\\.1\\.1|${PKG.version.replace(/\./g, '\\.')}`, 'i').test(String(v)));
      check(!leak.length, `no header carries the call sign or the version (${J(leak)})`);
    });

    await scenario('join', 'two checks by hand at once: one request, the same answer', async () => {
      gh.reply = { delayMs: 800, status: 200, json: release('0.1.2') };
      await startOrtoo(REPO, { env: AS, settings: QUIET });
      gh.requests = [];
      const [a, b] = await Promise.all([api('POST', '/api/update/check'), api('POST', '/api/update/check')]);
      check(gh.requests.length === 1, `one request (${gh.requests.length})`);
      check(a.status === 200 && b.status === 200 && J(a.json) === J(b.json) && a.json.update.latest.version === '0.1.2', `the same answer for both (${a.txt} / ${b.txt})`);
    });

    await scenario('setting', 'checkUpdates: missing = on; POST /api/settings; GET /api/update follows', async () => {
      // (mutation check) started on, so POST false is seen to change it (the startup check's default
      // 20 s is not reached here).
      await startOrtoo(REPO, { env: AS, settings: { checkUpdates: true } });
      await api('POST', '/api/settings', { checkUpdates: true });
      let g = await api('GET', '/api/update');
      check(g.json && g.json.checkAtStartup === true, `checkUpdates true: checkAtStartup true (${g.txt})`);
      const p = await api('POST', '/api/settings', { checkUpdates: false });
      g = await api('GET', '/api/update');
      const st = await api('GET', '/api/settings');
      check(p.status === 200 && g.json.checkAtStartup === false && st.json.checkUpdates === false, `POST false: checkAtStartup false, settings.checkUpdates false (${p.status}, ${g.txt})`);
      await startOrtoo(REPO, { env: AS });
      g = await api('GET', '/api/update');
      check(g.json && g.json.checkAtStartup === true, `not in settings.json: on (${g.txt})`);
    });
  } catch (err) {
    out(`setup failed: ${err.stack || err.message}`);
    results.push({ name: 'setup', title: err.message, ok: false });
  } finally {
    await stopOrtoo();
    if (gh) await gh.close();
  }
  out('=== summary');
  for (const r of results) out(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}: ${r.title}`);
  const failed = results.filter((r) => !r.ok).length;
  out(failed ? `${failed} of ${results.length} FAILED` : `all ${results.length} passed`);
  process.exit(failed ? 1 : 0);
})();
