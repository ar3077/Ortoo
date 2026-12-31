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
//   daily           (0.1.3 item 1) ORTOO_UPDATE_EVERY_MS: a second check after it, none before; the
//                   same version: no new line; a newer one: its line; checkUpdates off: no request;
//                   turned on again: checks again; a check by hand pushes the next one back
//   daily-linked    (0.1.3 item 1) a newer version found while linked: state.update.newest at once,
//                   the line only after the link (at once, not by the next check), exactly one
//   daily-leveltest (review) the same during a level test
//   daily-pulled    (review) a held line, then a check finds no newer version: no line after the link
//   startup-queue   (r0113) started with an in-flight item and one queued yesterday with no row:
//                   stays up, both rows, no CRASH line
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
//
// Install (update stage 2, C:\temp\update-check-proposal.txt 5 and 8). ORTOO_UPDATE_CMD names
// tools/update/fake-launcher.js: Ortoo runs it in place of PowerShell and bin\ortoo-update.ps1,
// with the same arguments; it records them and runs no Setup (with ORTOO_FAKE_SETUP_EXIT it then
// writes result.json as the real launcher does). The fake GitHub serves a 400 kB Setup.exe made
// up per run, with its SHA-256 in the release's asset; the asset's link points at the fake.
//
//   install-rules   POST /api/update/install { version }: not offered: 409 with the why; not the newer
//                   version the last check found (none yet, another, the same version): 400; a
//                   checkout without ORTOO_UPDATE_CMD (no real Setup ever runs from a checkout): 409
//   install-asset   the release's Ortoo-<v>-Setup.exe: none, no SHA-256, a size outside 1 byte to
//                   200 MB, a link not to <api>/ar3077/Ortoo/releases/download/v<v>/<name> (the real
//                   GitHub's included, while ORTOO_UPDATE_API is set): 409, one line each; nothing
//                   downloaded
//   install-refuse  (a fake VardeFM on 7960 / 7961, KISS 7962) calling, linked, a file going, a ping,
//                   a level test, a queued delivery in progress, Station Setup opening, Stop Ortoo
//                   stopping (0.1.3 item 8: "Ortoo is stopping."): 409 with Change...'s texts and
//                   "Ortoo is pinging X: wait for the ping to end." / "A level test is running: wait
//                   for it to end."; nothing downloaded
//   download        202, phase downloading with progress { done, total }, then starting: the file in
//                   <data>\updates (no .part), the launcher with -File <data>\updates\ortoo-update.ps1
//                   (a copy of bin\ortoo-update.ps1) -Setup -Version -Data -App -From and
//                   ORTOO_SETTINGS; state.update log and backMs (180000); the line "Updating to Ortoo
//                   0.1.2: ..."; sent: one GET of the asset's link (User-Agent "Ortoo", no Cookie or
//                   Authorization, nothing about the station), the redirect followed; then Install
//                   "An update is starting already.", Change... and Stop Ortoo refused, Cancel
//                   refused, a check joins
//   download-bad    wrong bytes, too few, too many: "does not match GitHub's SHA-256"; the connection
//                   reset, refused, HTTP 404, no data for ORTOO_UPDATE_STALL_MS: "The download stopped
//                   (<reason>)"; updates\ not writable: "could not be saved"; no bin\ortoo-update.ps1:
//                   "Setup could not be started", the verified file kept and used again; each: phase
//                   failed, no .part, nothing run, Install allowed again
//   cancel          during the download: POST /api/update/cancel puts state.update back as it was,
//                   the .part deleted, nothing run; a second cancel 409; meanwhile Install 409 and a
//                   check gets the download's state without asking GitHub
//   reuse           a verified Ortoo-<v>-Setup.exe already there: no download; a wrong one: downloaded
//                   again
//   result          result.json at startup: one line (0, or any exit with the version now running:
//                   "Updated to Ortoo X."; 5, 7, other: warn, with Setup's log), then deleted; not JSON:
//                   deleted, no line; an Ortoo still running when it comes: the line, phase failed,
//                   Install allowed again
//   prune           at startup: the last 2 Setup.exe and the last 3 setup-*.log (by time) kept in
//                   updates\, .part files deleted, other files kept
// Stage 2 review findings:
//   install-twice   (1) two Install requests at once: one 202, one 409; the launcher runs once
//   result-later    (2) <data>\updates\pending.json (the launcher's, while Setup runs) at startup: the
//                   result line once result.json comes (Setup restarted the old Ortoo before the
//                   launcher wrote it); none by ORTOO_UPDATE_BACK_MS: pending.json dropped, no line
//   starting-deadline  (3) no result.json within ORTOO_UPDATE_BACK_MS while this Ortoo still runs:
//                   phase failed "Setup did not report back within ...", Install allowed again
//   install-json    (5) Install / Cancel only with Content-Type application/json: 415 otherwise
//   real-launcher-refused  (6) ORTOO_UPDATE_API set without ORTOO_UPDATE_CMD: no launcher ever runs;
//                   with ORTOO_UPDATE_REAL_SETUP=1 too, a release (not a test build) is still refused
// Stage 3 (the real launcher path, for installer-test's end-to-end update; bin\ortoo-update.ps1
// is a stand-in in these that records what it was given and runs nothing):
//   as-label        ORTOO_UPDATE_AS "a=0.1.1,b=0.1.2": an installed test build acts as the version its
//                   label names; a label not named: not offered; a checkout: never
//   real-launcher   an installed test build with ORTOO_UPDATE_REAL_SETUP=1: powershell.exe runs the
//                   launcher once, every argument intact (spaces, an apostrophe, a non-ASCII name),
//                   in <data>\updates
//   real-launcher-late  its launcher slow to start (ORTOO_UPDATE_LAUNCH_MS 1): taken as started, not
//                   failed; Install refused meanwhile; the launcher runs once
//   real-launcher-root  a data folder at a drive root (subst): -Data "X:\" intact

'use strict';

const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const net = require('net');
const crypto = require('crypto');
const { fakeGitHub, release, LATEST, DL_RE, CDN_RE } = require('./update/fake-github');
const { fakeVarde } = require('./fake-modems');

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
// Install (proposal 5 and 8).
const T_NOT_FOUND = 'That is not the newer version the last check found: check for updates again.';
const T_NOT_INSTALLED = 'This copy of Ortoo runs from a folder: it can\'t install an update.';
const tNoAsset = (v) => `The release has no Ortoo-${v}-Setup.exe. Install it by hand from the release page.`;
const tNoDigest = (v) => `GitHub gave no SHA-256 for Ortoo-${v}-Setup.exe. Install it by hand from the release page.`;
const tAssetBad = (v) => `GitHub's details of Ortoo-${v}-Setup.exe were not understood. Install it by hand from the release page.`;
const T_STARTING = 'An update is starting already.';
// Stage 3: installed test builds a and b (version.txt as build-installer.ps1 -Test -TestLabel writes it).
const TV_A = '0.1.1-dev+0123456789ab.a';
const TV_B = '0.1.1-dev+0123456789ab.b';
const T_CHANGE_UPDATING = 'An update is starting: Ortoo stops in a moment.';
const T_SETUP_HOLD = 'Station Setup is opening already: Ortoo stops in a moment.';
const T_STOP_HOLD = 'Ortoo is stopping.'; // (0.1.3 item 8) after Stop Ortoo from the page
const tPinging = (c) => `Ortoo is pinging ${c}: wait for the ping to end.`;
const T_LEVEL = 'A level test is running: wait for it to end.';
const T_SHA = 'The download does not match GitHub\'s SHA-256; it was deleted. Nothing was changed. Try again later.';
const tStopped = (r) => `The download stopped (${r}). Nothing was changed. Try again.`;
const tSave = (r) => `The download could not be saved (${r}). Nothing was changed.`;
const tLaunch = (r) => `Setup could not be started (${r}). Nothing was changed.`;
const T_NO_JOB = 'No update is being downloaded.';
const T_LAUNCHED = 'Setup has been started: it can no longer be cancelled here.';
const tUpdating = (v) => `Updating to Ortoo ${v}: Setup runs now; Ortoo stops and starts again in less than a minute.`;
const T_UPDATED = (v) => `Updated to Ortoo ${v}.`;
const t5 = (v, cur, log) => `The update to ${v} did not finish. Ortoo ${cur} is as it was. Setup's log: ${log}`;
const t7 = (v, log) => `Setup refused the update to ${v} (something was still running). Nothing was changed. Setup's log: ${log}`;
const T_JSON = 'Send this as JSON (Content-Type: application/json).';
const T_TEST_ADDRESS = 'ORTOO_UPDATE_API is set (a test address): this copy never runs a Setup, only ORTOO_UPDATE_CMD.';
const tOther = (n, cur, log) => `Setup ended with code ${n}; Ortoo ${cur} is as it was. Setup's log: ${log}`;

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
async function startOrtoo(serverDir, { env = {}, settings = {}, before = null, dataName = null, dataDir: at = null } = {}) {
  await stopOrtoo();
  ++runN;
  const dataDir = at || path.join(workdir, dataName ? `${dataName} ${runN}` : `data-${runN}`);
  fs.mkdirSync(path.join(dataDir, 'files'), { recursive: true });
  if (before) before(dataDir);
  const settingsPath = path.join(dataDir, 'settings.json');
  fs.writeFileSync(settingsPath, JSON.stringify({
    callsign: CALL, varaHost: '127.0.0.1', varaCmdPort: MODEM, varaDataPort: MODEM + 1,
    httpPort: HTTP, listen: true, modem: 'auto', saveLog: false, downloadDir: path.join(dataDir, 'files'),
    kissHost: '127.0.0.1', kissPort: MODEM + 2, ...settings,
  }, null, 2));
  const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^ORTOO_(UPDATE_|FAKE_SETUP_|SETUP_)/.test(k)));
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
    method, headers: body || method === 'POST' ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : method === 'POST' ? '{}' : undefined,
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

// Install: the made-up Setup.exe the fake serves, and a release pointing at it.
const PAYLOAD = crypto.randomBytes(400000);
const SHA = crypto.createHash('sha256').update(PAYLOAD).digest('hex');
const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const relInstall = (v = '0.1.2', { asset = {}, assets = null } = {}) => release(v, { base: API, asset: { size: PAYLOAD.length, digest: `sha256:${SHA}`, ...asset }, assets });
const FAKE_LAUNCHER = path.join(__dirname, 'update', 'fake-launcher.js');
const INST = { ...AS, ORTOO_UPDATE_CMD: FAKE_LAUNCHER };
// Stage 3: the real launcher path (an installed test build "a"; bin\ortoo-update.ps1 a stand-in).
const REAL = { ORTOO_UPDATE_API: API, ORTOO_UPDATE_AS: 'a=0.1.1', ORTOO_UPDATE_REAL_SETUP: '1', ORTOO_UPDATE_TIMEOUT_MS: '1500' };
// bin\ortoo-update.ps1 of an installed() copy: a stand-in that records what it was given, one JSON
// line per run, and runs nothing.
function stubLauncher(app) {
  const bin = path.join(path.dirname(app), 'bin');
  fs.mkdirSync(bin, { recursive: true });
  const mark = path.join(path.dirname(app), 'stub-runs.txt');
  fs.writeFileSync(path.join(bin, 'ortoo-update.ps1'), [
    '# update-test stand-in for ortoo-update.ps1: records its arguments and folder; runs nothing.',
    'param([string]$Setup, [string]$Version, [string]$Data, [string]$App, [string]$From)',
    '$o = [ordered]@{ Setup = $Setup; Version = $Version; Data = $Data; App = $App; From = $From; Cwd = (Get-Location).ProviderPath; Rest = @($args) }',
    `[IO.File]::AppendAllText('${mark.replace(/'/g, "''")}', (($o | ConvertTo-Json -Compress) + [Environment]::NewLine), (New-Object Text.UTF8Encoding $false))`,
    '',
  ].join('\r\n'));
  return mark;
}
const stubRuns = (mark) => { try { return fs.readFileSync(mark, 'utf8').trim().split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
// PowerShell processes running a script from under this folder (a stand-in launcher left waiting).
function killScriptsUnder(dir) {
  const d = dir.replace(/'/g, "''");
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    `@(Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" | Where-Object { $_.CommandLine -and $_.CommandLine.IndexOf('${d}', [StringComparison]::OrdinalIgnoreCase) -ge 0 } | ForEach-Object ProcessId) -join ','`], { encoding: 'utf8', windowsHide: true });
  for (const pid of String(r.stdout || '').trim().split(',').filter(Boolean).map(Number)) { try { process.kill(pid); } catch { /* gone */ } }
}
const SETUP_CMD = path.join(workdir, 'setup-cmd.js'); // Change...'s stand-in: does nothing
fs.writeFileSync(SETUP_CMD, "'use strict';\n// Station Setup's stand-in for update-test: runs nothing.\n");
const install = (version) => api('POST', '/api/update/install', { version });
const updatesOf = (d) => path.join(d, 'updates');
const exeOf = (d, v = '0.1.2') => path.join(updatesOf(d), `Ortoo-${v}-Setup.exe`);
const dlRequests = () => gh.requests.filter((r) => DL_RE.test(r.path) || CDN_RE.test(r.path));
const launcherArgs = (d) => { try { return JSON.parse(fs.readFileSync(path.join(updatesOf(d), 'launcher-args.json'), 'utf8')); } catch { return null; } };
const filesIn = (d) => { try { return fs.readdirSync(d).sort(); } catch { return []; } };
async function found(v = '0.1.2', opts = {}) {
  gh.reply = { status: 200, json: relInstall(v, opts) };
  return (await api('POST', '/api/update/check')).json.update;
}
const waitPhase = (phases, ms = 10000) => waitFor(async () => { const u = (await stateNow()).state.update; return u && [].concat(phases).includes(u.phase) ? u : null; }, ms, `phase ${phases}`);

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

    await scenario('two-digit', '(0.1.10) versions compare as numbers, not text: 0.1.10 is newer than 0.1.9, and 0.1.9 older than 0.1.10', async () => {
      for (const [as, v, newer] of [['0.1.9', '0.1.10', true], ['0.1.9', '0.1.9', false], ['0.1.10', '0.1.9', false], ['0.1.10', '0.1.10', false],
        ['0.1.10', '0.1.11', true], ['0.1.10', '0.2.0', true], ['0.1.10', '0.1.2', false], ['0.9.10', '0.10.0', true]]) {
        await startOrtoo(REPO, { env: { ...AS, ORTOO_UPDATE_AS: as }, settings: QUIET });
        gh.reply = { status: 200, json: release(v) };
        const c = await api('POST', '/api/update/check');
        const u = c.json && c.json.update;
        check(u && u.phase === 'result' && u.current === as && u.latest && u.latest.version === v && u.latest.newer === newer, `acting as ${as}, release ${v}: newer ${newer} (${J(u)})`);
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
      // The page makes it a link to Help > Check for updates... by this field, not by its text.
      check(lines.length === 1 && lines[0].action === 'update', `the line carries action 'update' (${J(lines[0] || null)})`);
      check(s.state.update && s.state.update.by === 'startup' && s.state.update.phase === 'result', `state.update by 'startup' (${J(s.state.update)})`);
      const c = await api('POST', '/api/update/check');
      s = await stateNow();
      check(c.status === 200 && s.log.filter((l) => /0\.1\.2|Check for updates/.test(l.text)).length === 1 && s.state.update.by === 'hand', `a check by hand after it: no second line, by 'hand' (${J(s.state.update)})`);

      // Save Log File on: the day's log has the line as plain text ("*** <text>"), no action in it.
      gh.reply = { status: 200, json: release('0.1.2') };
      const dLog = await startOrtoo(REPO, { env: { ...AS, ORTOO_UPDATE_START_MS: '200' }, settings: { saveLog: true } });
      await becomes(async () => (await stateNow()).log.some((l) => l.text === startupLine('0.1.2', 'Update: Optional')), 4000);
      await stopOrtoo();
      const logDir = path.join(dLog, 'files', 'Logs');
      const logText = filesIn(logDir).filter((f) => /\.log$/.test(f)).map((f) => fs.readFileSync(path.join(logDir, f), 'utf8')).join('');
      const saved = logText.split(/\r?\n/).filter((l) => /available/.test(l));
      check(saved.length === 1 && saved[0].endsWith(`] *** ${startupLine('0.1.2', 'Update: Optional')}`) && !/action/.test(logText),
        `Save Log File: the line as plain text, once, no action (${J(saved)})`);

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

    // 0.1.3 item 1: again every ORTOO_UPDATE_EVERY_MS (24 h) after the last check of any kind.
    const availLines = async () => (await stateNow()).log.filter((l) => /is available/.test(l.text));
    const checked = (n, ms) => becomes(async () => { const u = (await stateNow()).state.update; return gh.requests.length >= n && u && u.phase !== 'checking'; }, ms);
    await scenario('daily', '(0.1.3 item 1) the daily re-check (ORTOO_UPDATE_EVERY_MS 1500): none before it, one after; the same version: no new line; a newer one: its line; checkUpdates off: no request; a check by hand pushes the next one back', async () => {
      const EVERY = 1500;
      gh.requests = [];
      gh.reply = { status: 200, json: release('0.1.2') };
      await startOrtoo(REPO, { env: { ...AS, ORTOO_UPDATE_START_MS: '200', ORTOO_UPDATE_EVERY_MS: String(EVERY) } });
      check(await checked(1, 4000), `the startup check (${gh.requests.length})`);
      await sleep(1000);
      const by1 = gh.requests.length;
      const second = await checked(2, 3000);
      const gap = gh.requests[1] ? gh.requests[1].at - gh.requests[0].at : null;
      check(by1 === 1 && second && gap >= EVERY, `none 1 s after the startup check (${by1}), a second one ${gap} ms after it (>= ${EVERY})`);
      let s = await stateNow();
      check(s.state.update.by === 'daily', `state.update by 'daily' (${s.state.update.by})`);
      await sleep(200);
      let ls = await availLines();
      check(ls.length === 1 && ls[0].text === startupLine('0.1.2', 'Update: Optional'), `the same version again: no new line (${J(ls.map((l) => l.text))})`);
      gh.reply = { status: 200, json: release('0.1.3') };
      check(await checked(3, 3000), `a third check (${gh.requests.length})`);
      await sleep(200);
      ls = await availLines();
      check(ls.length === 2 && ls[1].text === startupLine('0.1.3', 'Update: Optional') && ls[1].action === 'update', `a newer version: its line, action 'update' (${J(ls.map((l) => [l.text, l.action]))})`);
      check(await checked(4, 3000), `a fourth check (${gh.requests.length})`);
      await sleep(200);
      ls = await availLines();
      check(ls.length === 2, `0.1.3 again: no new line (${ls.length})`);
      // Check for updates when Ortoo starts turned off: no more requests.
      await api('POST', '/api/settings', { checkUpdates: false });
      const nOff = gh.requests.length;
      await sleep(EVERY * 2.5);
      check(gh.requests.length === nOff, `checkUpdates off: no request in ${EVERY * 2.5} ms (${gh.requests.length - nOff})`);
      // (review 3) turned on again: the checks go on within one interval.
      await api('POST', '/api/settings', { checkUpdates: true });
      check(await checked(nOff + 1, EVERY + 2500), `checkUpdates on again: a check within ${EVERY} ms + a bit (${gh.requests.length - nOff})`);

      // A check by hand pushes the next one back.
      gh.requests = [];
      gh.reply = { status: 200, json: release('0.1.2') };
      await startOrtoo(REPO, { env: { ...AS, ORTOO_UPDATE_START_MS: '200', ORTOO_UPDATE_EVERY_MS: '2000' } });
      check(await checked(1, 4000), 'the startup check');
      const tA = Date.now();
      await sleep(1200);
      const hand = await api('POST', '/api/update/check');
      const tB = Date.now();
      await sleep(Math.max(0, tA + 2600 - Date.now()));
      const n1 = gh.requests.length;
      const later = await checked(3, 4000);
      const after = gh.requests[2] ? gh.requests[2].at - tB : null;
      check(hand.status === 200 && n1 === 2 && later && after >= 1900, `by hand 1.2 s after: none at the old time (${n1} requests 2.6 s after the startup check), the next ${after} ms after the check by hand`);
    });

    // A station on the fake VardeFM (and a KISS listener), the startup check done (0.1.1: the same
    // version, no line); fn(f) does the rest. Every ORTOO_UPDATE_EVERY_MS 1500.
    const onFakeModem = async (fn) => {
      const FXP = 7960;
      const f = fakeVarde(FXP, { goBox: false });
      const kissSocks = new Set();
      const kiss = net.createServer((sock) => { kissSocks.add(sock); sock.on('error', () => {}); sock.on('close', () => kissSocks.delete(sock)); }).listen(FXP + 2, '127.0.0.1');
      try {
        gh.requests = [];
        gh.reply = { status: 200, json: release('0.1.1') };
        await startOrtoo(REPO, { env: { ...AS, ORTOO_UPDATE_START_MS: '200', ORTOO_UPDATE_EVERY_MS: '1500' }, settings: { varaCmdPort: FXP, varaDataPort: FXP + 1, kissPort: FXP + 2 } });
        await waitFor(async () => { const x = (await stateNow()).state; return x.vara === 'online' && x.kiss === 'online'; }, 15000, 'modem and KISS online');
        check(await checked(1, 4000), 'the startup check first (the same version)');
        await fn(f);
      } finally {
        await stopOrtoo();
        f.stop();
        for (const sock of kissSocks) sock.destroy();
        await new Promise((r) => kiss.close(r));
      }
    };
    const linkUp = async (f) => {
      await api('POST', '/api/connect', { callsign: 'K1ABC' });
      await waitFor(() => f.calling, 3000, 'CONNECT');
      f.connected(CALL, 'K1ABC');
      await waitFor(async () => (await stateNow()).state.session === 'connected', 3000, 'connected');
    };
    // 0.1.2 out now: the next daily check finds it (state.update.newest at once), and one more after it.
    const findWhileBusy = async (what) => {
      gh.reply = { status: 200, json: release('0.1.2') };
      const n0 = gh.requests.length;
      const shown = await becomes(async () => { const u = (await stateNow()).state.update; return gh.requests.length > n0 && u && u.newest === '0.1.2'; }, 4000);
      check(shown, `${what}: the daily check found 0.1.2, state.update.newest (the Help item) at once (${J((await stateNow()).state.update)})`);
      check(await checked(gh.requests.length + 1, 4000), `another daily check, ${what}`);
      const ls = await availLines();
      check(ls.length === 0, `${what}: no line (${J(ls.map((l) => l.text))})`);
    };
    // Idle again: the line at once (no new check needed for it), exactly one, also after the next check.
    const oneLineAfter = async (what) => {
      const tIdle = Date.now();
      const nIdle = gh.requests.length;
      const prompt = await becomes(async () => (await availLines()).length === 1, 400);
      const byFlush = gh.requests.length === nIdle;
      await sleep(2000);
      const ls = await availLines();
      check(prompt && byFlush && ls.length === 1 && ls[0].text === startupLine('0.1.2', 'Update: Optional') && ls[0].action === 'update' && ls[0].ts >= tIdle - 500,
        `${what}: the line within 0.4 s, without a new check (${byFlush}), exactly one (${J(ls.map((l) => [l.text, l.ts - tIdle]))})`);
    };

    await scenario('daily-linked', '(0.1.3 item 1) a newer version found by the daily check while linked: the Help item at once, the line only once the link has ended (at once, not by the next check), exactly one', async () => {
      await onFakeModem(async (f) => {
        await linkUp(f);
        await findWhileBusy('linked');
        check((await stateNow()).state.session === 'connected', 'still linked');
        await f.peerDisc();
        await waitFor(async () => (await stateNow()).state.session === 'idle', 10000, 'idle');
        await oneLineAfter('the link ended');
      });
    });

    await scenario('daily-leveltest', '(0.1.3 item 1 review) the same during a level test (bursts with no link): no line until it stops, then exactly one', async () => {
      await onFakeModem(async () => {
        const lt = await api('POST', '/api/leveltest', { id: 'upd-daily', action: 'start', seconds: 15 });
        check(lt.status === 200, `a level test started (${lt.status} ${lt.txt})`);
        await findWhileBusy('during the level test');
        check(!!(await stateNow()).state.levelTest, 'the level test still runs');
        await api('POST', '/api/leveltest', { id: 'upd-daily', action: 'stop' });
        await waitFor(async () => !(await stateNow()).state.levelTest, 5000, 'the level test stopped');
        await oneLineAfter('the level test stopped');
      });
    });

    await scenario('daily-pulled', '(0.1.3 item 1 review) a line held during a link, then a check finds no newer version (the release pulled): no line after the link', async () => {
      await onFakeModem(async (f) => {
        await linkUp(f);
        await findWhileBusy('linked');
        gh.reply = { status: 200, json: release('0.1.1') };
        const n = gh.requests.length;
        await waitFor(async () => { const u = (await stateNow()).state.update; return gh.requests.length > n && u && u.phase === 'result' && u.newest === null; }, 4000, 'a check finding 0.1.1');
        await f.peerDisc();
        await waitFor(async () => (await stateNow()).state.session === 'idle', 10000, 'idle');
        await sleep(1000);
        const ls = await availLines();
        check(ls.length === 0, `the link ended: no line for the pulled 0.1.2 (${J(ls.map((l) => l.text))})`);
      });
    });

    // r0113: setState runs while server.js still loads (the startup queue loop); everything it reads
    // must exist by then (the update line's state, 0.1.3 item 1).
    await scenario('startup-queue', '(r0113) Ortoo started with relay-queue.json holding an item in flight when it closed and a queued item from yesterday with no row today: it stays up, both rows shown, no CRASH line', async () => {
      const d = await startOrtoo(REPO, { env: AS, settings: QUIET });
      for (const name of ['inflight.txt', 'yesterday.txt']) {
        const r = await fetch(`http://127.0.0.1:${HTTP}/api/sendfile`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'X-Filename': name, 'X-To': 'K1QUE' }, body: Buffer.from(`${name}\n`) });
        check(r.ok, `${name} queued for K1QUE (${r.status})`);
      }
      await stopOrtoo();
      const qf = path.join(d, 'relay-queue.json');
      const db = JSON.parse(fs.readFileSync(qf, 'utf8'));
      const a = db.items.find((i) => i.name === 'inflight.txt');
      const b = db.items.find((i) => i.name === 'yesterday.txt');
      check(!!a && !!b, `both in relay-queue.json (${J(db.items.map((i) => [i.name, i.status]))})`);
      const yesterday = Date.now() - 26 * 3600e3;
      Object.assign(a, { status: 'calling' });                                                     // in flight when Ortoo closed
      Object.assign(b, { status: 'queued', createdAt: yesterday, nextAt: Date.now() + 3600e3 });   // from yesterday
      fs.writeFileSync(qf, JSON.stringify(db, null, 1));
      for (const x of filesIn(d)) if (/^deliveries-.*\.json$/.test(x)) fs.unlinkSync(path.join(d, x)); // no rows today
      const dbg = path.join(d, 'ortoo-debug.log');
      const from = fs.statSync(dbg).size;
      ++runN;
      const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^ORTOO_(UPDATE_|FAKE_SETUP_|SETUP_)/.test(k)));
      const o = fs.openSync(path.join(d, 'server.out'), 'a');
      ortoo = spawn(process.execPath, [path.join(REPO, 'server.js')], { env: { ...clean, ORTOO_SETTINGS: path.join(d, 'settings.json'), PORT: String(HTTP), ...AS }, stdio: ['ignore', o, o], windowsHide: true });
      fs.closeSync(o);
      const up = await becomes(async () => { try { return (await fetch(`http://127.0.0.1:${HTTP}/api/state`)).ok; } catch { return false; } }, 15000);
      await sleep(500);
      const alive = up && ortoo && ortoo.exitCode === null;
      const log = fs.readFileSync(dbg).subarray(from).toString('utf8');
      const crash = log.split(/\r?\n/).filter((l) => /CRASH|ReferenceError/.test(l));
      check(alive && !crash.length, `Ortoo up and still running (up ${up}, exit ${ortoo ? ortoo.exitCode : '?'}); no CRASH line (${J(crash.slice(0, 2))})`);
      const rows = alive ? (await api('GET', '/api/deliveries')).json : null;
      const names = Array.isArray(rows) ? rows.map((r) => r.name) : [];
      check(names.includes('inflight.txt') && names.includes('yesterday.txt'), `both rows in Deliveries (${J(names)})`);
      const yr = Array.isArray(rows) ? rows.find((r) => r.name === 'yesterday.txt') : null;
      check(yr && Math.abs(yr.ts - yesterday) < 1000, `yesterday's row keeps its time (${yr ? new Date(yr.ts).toISOString() : 'none'})`);
      await stopOrtoo();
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

    // ------------------------------------------------------------- install --

    await scenario('install-rules', 'POST /api/update/install: not offered 409; not the newer version found 400; a checkout without ORTOO_UPDATE_CMD 409', async () => {
      gh.requests = [];
      await startOrtoo(REPO, { env: { ORTOO_UPDATE_API: API, ORTOO_UPDATE_CMD: FAKE_LAUNCHER }, settings: QUIET });
      let r = await install('0.1.2');
      check(r.status === 409 && r.json && r.json.error === WHY_CHECKOUT, `not offered: 409 "${WHY_CHECKOUT}" (${r.status} ${r.txt})`);
      const d = await startOrtoo(REPO, { env: INST, settings: QUIET });
      r = await install('0.1.2');
      check(r.status === 400 && r.json && r.json.error === T_NOT_FOUND, `before any check: 400 "${T_NOT_FOUND}" (${r.status} ${r.txt})`);
      await found('0.1.2');
      for (const v of ['0.1.3', '0.1.1', '', undefined, 12, '0.1.2 ', 'v0.1.2']) {
        r = await install(v);
        check(r.status === 400 && r.json && r.json.error === T_NOT_FOUND, `version ${J(v)} (0.1.2 found): 400 (${r.status} ${r.txt})`);
      }
      gh.reply = { status: 200, json: relInstall('0.1.1') };
      await api('POST', '/api/update/check');
      r = await install('0.1.1');
      check(r.status === 400 && r.json && r.json.error === T_NOT_FOUND, `the check found the same version: 400 (${r.status} ${r.txt})`);
      await sleep(300); // (mutation check) a request sent without waiting for its answer is counted too
      check(dlRequests().length === 0 && !fs.existsSync(updatesOf(d)), `nothing downloaded (${dlRequests().length}), no updates folder`);
      // A checkout acting as a release, without ORTOO_UPDATE_CMD: a real Setup would run; refused.
      const d2 = await startOrtoo(REPO, { env: AS, settings: QUIET });
      await found('0.1.2');
      r = await install('0.1.2');
      check(r.status === 409 && r.json && r.json.error === T_NOT_INSTALLED, `a checkout without ORTOO_UPDATE_CMD: 409 "${T_NOT_INSTALLED}" (${r.status} ${r.txt})`);
      await sleep(300);
      check(dlRequests().length === 0 && !fs.existsSync(updatesOf(d2)), `nothing downloaded (${dlRequests().length})`);
    });

    await scenario('install-asset', 'the release\'s Ortoo-<v>-Setup.exe: missing, no SHA-256, a bad size or link: 409, one line each; nothing downloaded', async () => {
      const d = await startOrtoo(REPO, { env: INST, settings: QUIET });
      gh.requests = [];
      const own = `${API}/ar3077/Ortoo/releases/download/v0.1.2/Ortoo-0.1.2-Setup.exe`;
      for (const [what, opts, want] of [
        ['no assets', { assets: [] }, tNoAsset('0.1.2')],
        ['only a zip', { asset: { name: 'Ortoo-0.1.2-Setup.zip' } }, tNoAsset('0.1.2')],
        ['the 0.1.1 Setup.exe only', { asset: { name: 'Ortoo-0.1.1-Setup.exe' } }, tNoAsset('0.1.2')],
        ['no digest', { asset: { digest: undefined } }, tNoDigest('0.1.2')],
        ['a sha1 digest', { asset: { digest: `sha1:${'a'.repeat(40)}` } }, tNoDigest('0.1.2')],
        ['a short sha256', { asset: { digest: 'sha256:abc123' } }, tNoDigest('0.1.2')],
        ['size 0', { asset: { size: 0 } }, tAssetBad('0.1.2')],
        ['size over 200 MB', { asset: { size: 200000001 } }, tAssetBad('0.1.2')],
        ['size as text', { asset: { size: '400000' } }, tAssetBad('0.1.2')],
        ['a link to another host', { asset: { browser_download_url: 'https://evil.example/ar3077/Ortoo/releases/download/v0.1.2/Ortoo-0.1.2-Setup.exe' } }, tAssetBad('0.1.2')],
        ['the real GitHub\'s link while ORTOO_UPDATE_API is set', { asset: { browser_download_url: 'https://github.com/ar3077/Ortoo/releases/download/v0.1.2/Ortoo-0.1.2-Setup.exe' } }, tAssetBad('0.1.2')],
        ['another release\'s link', { asset: { browser_download_url: own.replace('/v0.1.2/', '/v0.1.1/') } }, tAssetBad('0.1.2')],
        ['the link with a query', { asset: { browser_download_url: `${own}?x=1` } }, tAssetBad('0.1.2')],
      ]) {
        const u = await found('0.1.2', opts);
        const r = await install('0.1.2');
        const s = await stateNow();
        check(u.latest && u.latest.newer && r.status === 409 && r.json && r.json.error === want && s.state.update.phase === 'result',
          `${what}: the check still finds 0.1.2; Install 409 "${want}" (${r.status} ${r.txt}; phase ${s.state.update.phase})`);
      }
      await sleep(300);
      check(dlRequests().length === 0 && filesIn(updatesOf(d)).filter((f) => /\.exe|\.part/.test(f)).length === 0, `nothing downloaded (${dlRequests().length}; ${filesIn(updatesOf(d)).join(', ')})`);
    });

    await scenario('install-refuse', 'calling, linked, a file going, a ping, a level test, a queued delivery, Station Setup opening, Stop Ortoo stopping: 409 with the texts; nothing downloaded', async () => {
      const FXP = 7960;
      const f = fakeVarde(FXP, { goBox: false });
      const kissSocks = new Set();
      const kiss = net.createServer((sock) => { kissSocks.add(sock); sock.on('error', () => {}); sock.on('close', () => kissSocks.delete(sock)); }).listen(FXP + 2, '127.0.0.1');
      const ports = { varaCmdPort: FXP, varaDataPort: FXP + 1, kissPort: FXP + 2 };
      const online = () => waitFor(async () => { const x = (await stateNow()).state; return x.vara === 'online' && x.kiss === 'online'; }, 15000, 'modem and KISS online');
      const idle = () => waitFor(async () => (await stateNow()).state.session === 'idle', 10000, 'idle');
      const refused = async (what, want) => {
        const r = await install('0.1.2');
        const ok = want instanceof RegExp ? want.test((r.json && r.json.error) || '') : r.json && r.json.error === want;
        check(r.status === 409 && ok, `${what}: 409 "${want}" (${r.status} ${r.txt})`);
      };
      const fresh = async () => {
        f.reset(); f.calling = false; f.linked = false;
        const d = await startOrtoo(REPO, { env: { ...INST, ORTOO_SETUP_CMD: SETUP_CMD, ORTOO_STOP_CMD: SETUP_CMD }, settings: { ...QUIET, ...ports } });
        await online();
        await found('0.1.2');
        return d;
      };
      try {
        gh.requests = [];
        // Calling, then linked, then a file going on the link.
        await fresh();
        await api('POST', '/api/connect', { callsign: 'K1ABC' });
        await waitFor(() => f.calling, 3000, 'CONNECT');
        await refused('calling', 'Ortoo is calling K1ABC: Cancel call first.');
        f.connected(CALL, 'K1ABC');
        await waitFor(async () => (await stateNow()).state.session === 'connected', 3000, 'connected');
        await refused('linked', 'Ortoo is linked with K1ABC: Disconnect first.');
        f.holdBuffer = true;
        const sf = await fetch(`http://127.0.0.1:${HTTP}/api/sendfile`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'X-Filename': 'big.txt' }, body: Buffer.alloc(20000, 65) });
        check(sf.ok, `a file sent on the link (${sf.status})`);
        await waitFor(async () => (await stateNow()).state.transfers.length > 0, 5000, 'the file going');
        await refused('a file going', 'A file is going (big.txt): wait for it, or Stop it.');
        // A ping.
        await fresh();
        const p = await api('POST', '/api/ping', { target: 'K1PER' });
        await waitFor(async () => (await stateNow()).state.ping, 3000, 'state.ping');
        check(p.status === 200, `ping K1PER started (${p.status} ${p.txt})`);
        await refused('a ping', tPinging('K1PER'));
        // A level test.
        await fresh();
        const lt = await api('POST', '/api/leveltest', { id: 'upd-test', action: 'start', seconds: 15 });
        check(lt.status === 200, `a level test started (${lt.status} ${lt.txt})`);
        await refused('a level test', T_LEVEL);
        await api('POST', '/api/leveltest', { id: 'upd-test', action: 'stop' });
        // A queued delivery in progress (the queue calling).
        await fresh();
        await idle();
        const q = await fetch(`http://127.0.0.1:${HTTP}/api/sendfile`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'X-Filename': 'q.txt', 'X-To': 'K1PER' }, body: Buffer.from('queued for K1PER\n') });
        check(q.ok, `a file queued for K1PER (${q.status})`);
        await waitFor(() => f.calling, 20000, 'the queue\'s CONNECT');
        await refused('a queued delivery in progress', /^A queued delivery is in progress \(.+ to K1PER\): wait for it, or cancel it in Deliveries\.$/);
        // Station Setup opening (Change...: its stand-in runs nothing).
        await fresh();
        const ss = await api('POST', '/api/station-setup');
        check(ss.status === 202, `Change... started (${ss.status} ${ss.txt})`);
        await refused('Station Setup opening', T_SETUP_HOLD);
        // (0.1.3 item 8) Stop Ortoo from the page, stopping (its stand-in runs nothing; run.json
        // names this Ortoo, as Start writes it).
        const ds = await fresh();
        fs.writeFileSync(path.join(ds, 'run.json'), JSON.stringify({ ortoo: { pid: ortoo.pid }, modem: { pid: process.pid } }));
        const so = await api('POST', '/api/stop');
        check(so.status === 202, `Stop Ortoo started (${so.status} ${so.txt})`);
        await refused('Stop Ortoo stopping', T_STOP_HOLD);
        await sleep(300);
        check(dlRequests().length === 0, `nothing downloaded (${dlRequests().length})`);
      } finally {
        await stopOrtoo();
        f.stop();
        for (const sock of kissSocks) sock.destroy();
        await new Promise((r) => kiss.close(r));
      }
    });

    await scenario('download', 'the download (a redirect), its size and SHA-256, the launcher and its arguments; what is sent; then refused as starting', async () => {
      gh.download = { bytes: PAYLOAD, chunkMs: 40 }; // 25 pieces: about 1 s
      const d = await startOrtoo(REPO, { env: { ...INST, ORTOO_SETUP_CMD: SETUP_CMD }, settings: QUIET });
      const before = await found('0.1.2');
      const n0 = (await stateNow()).log.length;
      gh.requests = [];
      const r = await install('0.1.2');
      check(r.status === 202 && r.json && r.json.update && r.json.update.phase === 'downloading' && J(r.json.update.progress) === J({ done: 0, total: PAYLOAD.length }),
        `202, phase downloading, progress { done: 0, total: ${PAYLOAD.length} } (${r.status} ${r.txt.slice(0, 300)})`);
      const seen = [];
      let u = null;
      const end = Date.now() + 15000;
      while (Date.now() < end) {
        u = (await stateNow()).state.update;
        seen.push(u);
        if (u.phase === 'starting' || u.phase === 'failed') break;
        await sleep(100);
      }
      const mids = seen.filter((x) => x.phase === 'downloading' && x.progress && x.progress.done > 0 && x.progress.done < PAYLOAD.length && x.progress.total === PAYLOAD.length);
      check(mids.length >= 2 && mids[mids.length - 1].progress.done > mids[0].progress.done, `progress while downloading (${mids.map((x) => x.progress.done).join(', ')})`);
      check(u && u.phase === 'starting' && u.error === null && u.progress === null && u.latest && u.latest.version === '0.1.2' && u.newest === before.newest,
        `then phase starting, latest kept (${J(u)})`);
      check(u && u.log === path.join(updatesOf(d), 'setup-0.1.2.log') && u.backMs === 180000, `state.update log ${J(u && u.log)}, backMs ${J(u && u.backMs)} (180000)`);
      const exe = exeOf(d);
      check(fs.existsSync(exe) && sha(exe) === SHA && !fs.existsSync(`${exe}.part`), `${exe}: the SHA-256 matches, no .part (${filesIn(updatesOf(d)).join(', ')})`);
      // (mutation check) not reached: later checks still run.
      const la = await waitFor(() => launcherArgs(d), 5000, 'the launcher').catch(() => ({ argv: [], settings: null }));
      const ps1 = path.join(updatesOf(d), 'ortoo-update.ps1');
      const want = ['-File', ps1, '-Setup', exe, '-Version', '0.1.2', '-Data', d, '-App', REPO, '-From', '0.1.1'];
      check(J(la.argv) === J(want), `the launcher's arguments: ${J(la.argv)}`);
      check(la.settings === path.join(d, 'settings.json'), `ORTOO_SETTINGS ${la.settings}`);
      check(fs.existsSync(ps1) && fs.readFileSync(ps1).equals(fs.readFileSync(path.join(REPO, 'bin', 'ortoo-update.ps1'))), `${ps1}: a copy of bin\\ortoo-update.ps1`);
      const lines = (await stateNow()).log.slice(n0);
      check(lines.length === 1 && lines[0].text === tUpdating('0.1.2') && lines[0].kind === 'sys' && !lines[0].tone, `one line "${tUpdating('0.1.2')}" (${J(lines.map((l) => l.text))})`);
      // What was sent: one GET of the asset's link, its redirect followed.
      const q = gh.requests;
      check(q.length === 2 && q.every((x) => x.method === 'GET') && q[0].url === '/ar3077/Ortoo/releases/download/v0.1.2/Ortoo-0.1.2-Setup.exe' && q[1].url === '/cdn/v0.1.2/Ortoo-0.1.2-Setup.exe',
        `sent: GET the asset's link, then its redirect (${J(q.map((x) => `${x.method} ${x.url}`))})`);
      const h = (q[0] && q[0].headers) || {};
      check(h['user-agent'] === 'Ortoo' && !('cookie' in h) && !('authorization' in h), `User-Agent "Ortoo", no Cookie, no Authorization (${J(h)})`);
      const leak = q.flatMap((x) => Object.entries(x.headers)).filter(([, v]) => new RegExp(`${CALL}|0\\.1\\.1`, 'i').test(String(v)));
      check(!leak.length, `no header carries the call sign or this version (${J(leak)})`);
      // Starting: refused, and Change... too; Cancel refused; a check joins (asks GitHub nothing).
      let x = await install('0.1.2');
      check(x.status === 409 && x.json.error === T_STARTING, `Install again: 409 "${T_STARTING}" (${x.status} ${x.txt})`);
      x = await api('POST', '/api/station-setup');
      check(x.status === 409 && x.json.error === T_CHANGE_UPDATING, `Change...: 409 "${T_CHANGE_UPDATING}" (${x.status} ${x.txt})`);
      x = await api('POST', '/api/stop'); // (0.1.3 item 8)
      check(x.status === 409 && x.json && x.json.error === T_CHANGE_UPDATING, `Stop Ortoo: 409 "${T_CHANGE_UPDATING}" (${x.status} ${x.txt})`);
      const st = await api('GET', '/api/station');
      check(st.json && st.json.change && st.json.change.ok === false && st.json.change.why === T_CHANGE_UPDATING, `GET /api/station: change.why "${T_CHANGE_UPDATING}" (${J(st.json && st.json.change)})`);
      x = await api('POST', '/api/update/cancel');
      check(x.status === 409 && x.json.error === T_LAUNCHED, `Cancel: 409 "${T_LAUNCHED}" (${x.status} ${x.txt})`);
      gh.requests = [];
      x = await api('POST', '/api/update/check');
      check(x.status === 200 && x.json.update.phase === 'starting' && gh.requests.length === 0, `a check: the starting state, GitHub not asked (${x.status} ${x.json.update.phase}, ${gh.requests.length})`);
    });

    await scenario('download-bad', 'a bad download: wrong, short, long, reset, refused, 404, stalled; not writable; no launcher: phase failed, one line, nothing run', async () => {
      const d = await startOrtoo(REPO, { env: { ...INST, ORTOO_UPDATE_STALL_MS: '1000' }, settings: QUIET });
      await found('0.1.2');
      for (const [mode, want, extra] of [
        ['wrong', T_SHA], ['short', T_SHA], ['long', T_SHA],
        ['reset', tStopped('the connection was lost')], ['refuse', tStopped('could not reach GitHub')],
        ['status', tStopped('HTTP 404'), { status: 404 }], ['stall', tStopped('no data for 1 s')],
      ]) {
        gh.download = { bytes: PAYLOAD, mode, ...(extra || {}) };
        const r = await install('0.1.2');
        const u = r.status === 202 ? await waitPhase(['failed', 'starting'], 15000).catch(() => null) : null;
        check(r.status === 202 && u && u.phase === 'failed' && u.error === want && u.progress === null && u.latest && u.latest.version === '0.1.2',
          `${mode}: phase failed, "${want}", latest kept (${r.status}; ${J(u)})`);
        await sleep(200);
        const left = filesIn(updatesOf(d)).filter((x) => /\.exe|\.part|launcher-args/.test(x));
        check(!left.length, `${mode}: no .part, no exe, nothing run (${left.join(', ') || 'none'})`);
      }
      const s = await stateNow();
      check(s.log.filter((l) => /download|Setup/i.test(l.text)).length === 0, `no lines in the messages (${s.log.filter((l) => /download|Setup/i.test(l.text)).map((l) => l.text).join(' | ') || 'none'})`);
      // updates\ is a file: nothing can be saved.
      gh.download = { bytes: PAYLOAD };
      const d2 = await startOrtoo(REPO, { env: INST, settings: QUIET });
      fs.writeFileSync(updatesOf(d2), 'not a folder');
      await found('0.1.2');
      let r = await install('0.1.2');
      let u = r.status === 202 ? await waitPhase(['failed', 'starting']).catch(() => null) : null;
      check(u && u.phase === 'failed' && u.error === tSave('EEXIST'), `updates\\ not a folder: "${tSave('EEXIST')}" (${r.status}; ${J(u)})`);
      // No bin\ortoo-update.ps1 (an installed layout without bin\): Setup not started; the verified file kept and used again.
      const d3 = await startOrtoo(installed('inst-nobin', '0.1.1'), { env: { ORTOO_UPDATE_API: API, ORTOO_UPDATE_CMD: FAKE_LAUNCHER }, settings: QUIET });
      await found('0.1.2');
      gh.requests = [];
      r = await install('0.1.2');
      u = r.status === 202 ? await waitPhase(['failed', 'starting']).catch(() => null) : null;
      const why = tLaunch('no bin\\ortoo-update.ps1 in this copy of Ortoo');
      check(u && u.phase === 'failed' && u.error === why, `no bin\\ortoo-update.ps1: "${why}" (${r.status}; ${J(u)})`);
      check(fs.existsSync(exeOf(d3)) && sha(exeOf(d3)) === SHA && !launcherArgs(d3), `the verified Setup.exe kept, nothing run (${filesIn(updatesOf(d3)).join(', ')})`);
      const n1 = dlRequests().length;
      r = await install('0.1.2');
      u = r.status === 202 ? await waitPhase(['failed', 'starting']).catch(() => null) : null;
      check(r.status === 202 && u && u.phase === 'failed' && dlRequests().length === n1, `Install again: allowed, the kept file used, no second download (${r.status}; ${dlRequests().length - n1} new requests)`);
    });

    await scenario('cancel', 'Cancel during the download: state.update as it was, the .part deleted, nothing run; Install and a check meanwhile', async () => {
      gh.download = { bytes: PAYLOAD, chunkMs: 200 }; // about 5 s
      const d = await startOrtoo(REPO, { env: INST, settings: QUIET });
      await found('0.1.2');
      const before = (await stateNow()).state.update;
      gh.requests = [];
      const r = await install('0.1.2');
      check(r.status === 202, `Install: 202 (${r.status})`);
      await waitFor(async () => { const u = (await stateNow()).state.update; return u.phase === 'downloading' && u.progress.done > 0; }, 5000, 'some bytes');
      check(fs.existsSync(`${exeOf(d)}.part`), `downloading into ${path.basename(exeOf(d))}.part`);
      let x = await install('0.1.2');
      check(x.status === 409 && x.json.error === T_STARTING, `Install again meanwhile: 409 "${T_STARTING}" (${x.status} ${x.txt})`);
      x = await api('POST', '/api/update/check');
      check(x.status === 200 && x.json.update.phase === 'downloading' && !gh.requests.some((q) => q.path === LATEST), `a check meanwhile: the download's state, GitHub not asked (${x.json.update.phase})`);
      x = await api('POST', '/api/update/cancel');
      const s = await stateNow();
      check(x.status === 200 && J(s.state.update) === J(before), `Cancel: 200, state.update as it was (${x.status}; ${J(s.state.update)})`);
      const gone = await becomes(() => !fs.existsSync(`${exeOf(d)}.part`), 3000);
      await sleep(1500);
      check(gone && !fs.existsSync(exeOf(d)) && !launcherArgs(d), `the .part deleted, no exe, nothing run (${filesIn(updatesOf(d)).join(', ') || 'none'})`);
      x = await api('POST', '/api/update/cancel');
      check(x.status === 409 && x.json.error === T_NO_JOB, `Cancel again: 409 "${T_NO_JOB}" (${x.status} ${x.txt})`);
      gh.download = { bytes: PAYLOAD };
      x = await install('0.1.2');
      const u = x.status === 202 ? await waitPhase(['starting', 'failed']).catch(() => null) : null;
      check(u && u.phase === 'starting', `Install after the cancel: starts (${x.status}; ${J(u && u.phase)})`);
    });

    await scenario('reuse', 'a verified Setup.exe already there: no download; a wrong one: downloaded again', async () => {
      gh.download = { bytes: PAYLOAD };
      let d = await startOrtoo(REPO, { env: INST, settings: QUIET, before: (dd) => { fs.mkdirSync(updatesOf(dd), { recursive: true }); fs.writeFileSync(exeOf(dd), PAYLOAD); } });
      await found('0.1.2');
      gh.requests = [];
      let r = await install('0.1.2');
      let u = r.status === 202 ? await waitPhase(['starting', 'failed']).catch(() => null) : null;
      let la = await waitFor(() => launcherArgs(d), 5000, 'the launcher').catch(() => null);
      check(u && u.phase === 'starting' && dlRequests().length === 0 && la && la.argv[la.argv.indexOf('-Setup') + 1] === exeOf(d),
        `a verified one there: no download (${dlRequests().length}), the launcher given it (${J(u && u.phase)}; ${J(la && la.argv)})`);
      d = await startOrtoo(REPO, { env: INST, settings: QUIET, before: (dd) => { fs.mkdirSync(updatesOf(dd), { recursive: true }); fs.writeFileSync(exeOf(dd), Buffer.from(PAYLOAD.map((b) => b ^ 1))); } });
      await found('0.1.2');
      gh.requests = [];
      r = await install('0.1.2');
      u = r.status === 202 ? await waitPhase(['starting', 'failed']).catch(() => null) : null;
      la = await waitFor(() => launcherArgs(d), 5000, 'the launcher').catch(() => null);
      check(u && u.phase === 'starting' && dlRequests().length === 2 && sha(exeOf(d)) === SHA && la, `a wrong one there: downloaded again (${dlRequests().length} requests), replaced (${J(u && u.phase)})`);
    });

    await scenario('result', 'result.json at startup: one line, then deleted; not JSON: deleted, no line; one coming while Ortoo still runs', async () => {
      for (const [as, exit, want, tone] of [
        ['0.1.2', 0, () => T_UPDATED('0.1.2'), undefined],
        ['0.1.1', 5, (log) => t5('0.1.2', '0.1.1', log), 'warn'],
        ['0.1.1', 7, (log) => t7('0.1.2', log), 'warn'],
        ['0.1.1', 2, (log) => tOther(2, '0.1.1', log), 'warn'],
        ['0.1.1', 0, (log) => tOther(0, '0.1.1', log), 'warn'], // exit 0, but the old version runs: the line follows the version
        ['0.1.2', 5, () => T_UPDATED('0.1.2'), undefined], // the new version runs: updated, whatever the code
      ]) {
        let log = null;
        const d = await startOrtoo(REPO, {
          env: { ...AS, ORTOO_UPDATE_AS: as },
          settings: QUIET,
          before: (dd) => {
            fs.mkdirSync(updatesOf(dd), { recursive: true });
            log = path.join(updatesOf(dd), 'setup-0.1.2.log');
            fs.writeFileSync(path.join(updatesOf(dd), 'result.json'), JSON.stringify({ version: '0.1.2', from: '0.1.1', exit, at: new Date().toISOString(), log }));
          },
        });
        const text = want(log);
        const ok = await becomes(async () => (await stateNow()).log.some((l) => l.text === text), 3000);
        const s = await stateNow();
        const lines = s.log.filter((l) => /update|Setup/i.test(l.text));
        check(ok && lines.length === 1 && lines[0].kind === 'sys' && lines[0].tone === tone, `running ${as}, exit ${exit}: "${text}"${tone ? ` (${tone})` : ''} (${J(lines)})`);
        check(!fs.existsSync(path.join(updatesOf(d), 'result.json')), `running ${as}, exit ${exit}: result.json deleted`);
        check(lines.length === 1 && !('action' in lines[0]), `running ${as}, exit ${exit}: the line is not a link (no action) (${J(lines[0] || null)})`);
      }
      const d = await startOrtoo(REPO, { env: AS, settings: QUIET, before: (dd) => { fs.mkdirSync(updatesOf(dd), { recursive: true }); fs.writeFileSync(path.join(updatesOf(dd), 'result.json'), 'not json'); } });
      await sleep(800);
      let s = await stateNow();
      check(!fs.existsSync(path.join(updatesOf(d), 'result.json')) && !s.log.some((l) => /update|Setup/i.test(l.text)), `not JSON: deleted, no line (${s.log.map((l) => l.text).filter((t) => /update|Setup/i.test(t)).join(' | ') || 'none'})`);
      // While this Ortoo still runs (Setup refused before stopping it): the line, phase failed, Install allowed again.
      gh.download = { bytes: PAYLOAD };
      const d2 = await startOrtoo(REPO, { env: { ...INST, ORTOO_FAKE_SETUP_EXIT: '7', ORTOO_FAKE_SETUP_DELAY_MS: '500' }, settings: QUIET });
      await found('0.1.2');
      await install('0.1.2');
      await waitPhase('starting').catch(() => null);
      const log = path.join(updatesOf(d2), 'setup-0.1.2.log');
      const u = await waitPhase('failed', 6000).catch(() => null);
      s = await stateNow();
      const lines = s.log.filter((l) => l.text === t7('0.1.2', log));
      check(u && u.error === t7('0.1.2', log) && lines.length === 1 && lines[0].tone === 'warn' && !fs.existsSync(path.join(updatesOf(d2), 'result.json')),
        `result.json while running: the line (warn), phase failed with it, deleted (${J(u)})`);
      const r = await install('0.1.2');
      check(r.status === 202, `Install allowed again (${r.status} ${r.txt.slice(0, 200)})`);
    });

    await scenario('prune', 'at startup: the last 2 Setup.exe and the last 3 setup logs kept, .part deleted, other files kept', async () => {
      const now = Date.now() / 1000;
      // Times not in version order: by time, not by name.
      const exes = [['0.1.2', 5], ['0.0.9', 1], ['0.1.0', 4], ['0.1.1', 2]]; // hours ago
      const logs = [['0.1.2', 6], ['0.0.9', 1], ['0.1.0', 3], ['0.1.1', 2], ['0.0.8', 5]];
      const d = await startOrtoo(REPO, {
        env: AS,
        settings: QUIET,
        before: (dd) => {
          const u = updatesOf(dd);
          fs.mkdirSync(u, { recursive: true });
          for (const [v, h] of exes) { const f = path.join(u, `Ortoo-${v}-Setup.exe`); fs.writeFileSync(f, v); fs.utimesSync(f, now - h * 3600, now - h * 3600); }
          for (const [v, h] of logs) { const f = path.join(u, `setup-${v}.log`); fs.writeFileSync(f, v); fs.utimesSync(f, now - h * 3600, now - h * 3600); }
          fs.writeFileSync(path.join(u, 'Ortoo-0.1.3-Setup.exe.part'), 'half');
          fs.writeFileSync(path.join(u, 'ortoo-update.ps1'), '# kept');
          fs.writeFileSync(path.join(u, 'notes.txt'), 'kept');
        },
      });
      await sleep(800);
      const left = filesIn(updatesOf(d));
      const want = ['Ortoo-0.0.9-Setup.exe', 'Ortoo-0.1.1-Setup.exe', 'notes.txt', 'ortoo-update.ps1', 'setup-0.0.9.log', 'setup-0.1.0.log', 'setup-0.1.1.log'].sort();
      check(J(left) === J(want), `kept: ${J(left)} (want ${J(want)})`);
    });

    // ---------------------------------------------- stage 2 review findings --

    await scenario('install-twice', '(review 1) two Install requests at once (a double click, two tabs): one install, the other "An update is starting already."', async () => {
      gh.download = { bytes: PAYLOAD };
      const d = await startOrtoo(REPO, { env: INST, settings: QUIET });
      await found('0.1.2');
      // The first request's body comes 400 ms late (a slow page, a busy PC): the second comes meanwhile.
      const slow = () => new Promise((resolve) => {
        const req = http.request({ host: '127.0.0.1', port: HTTP, path: '/api/update/install', method: 'POST', headers: { 'Content-Type': 'application/json' } }, (res) => {
          let txt = '';
          res.on('data', (c) => { txt += c; });
          res.on('end', () => { let json = null; try { json = JSON.parse(txt); } catch { /* not JSON */ } resolve({ status: res.statusCode, txt, json }); });
        });
        req.on('error', (e) => resolve({ status: 0, txt: e.message, json: null }));
        req.flushHeaders();
        setTimeout(() => req.end(JSON.stringify({ version: '0.1.2' })), 400);
      });
      const first = slow();
      await sleep(100);
      const rs = await Promise.all([first, install('0.1.2')]);
      const codes = rs.map((r) => r.status).sort();
      check(J(codes) === J([202, 409]) && rs.some((r) => r.status === 409 && r.json.error === T_STARTING), `one 202, one 409 "${T_STARTING}" (${J(rs.map((r) => `${r.status} ${r.txt.slice(0, 80)}`))})`);
      await waitPhase(['starting', 'failed']).catch(() => null);
      await sleep(1000);
      const runs = (() => { try { return fs.readFileSync(path.join(updatesOf(d), 'launcher-runs.txt'), 'utf8').trim().split(/\r?\n/).filter(Boolean); } catch { return []; } })();
      check(runs.length === 1, `the launcher ran once (${runs.length})`);
    });

    await scenario('result-later', '(review 2) Setup restarted the old Ortoo before the launcher wrote result.json: pending.json at startup, the line once result.json comes; none by ORTOO_UPDATE_BACK_MS: pending.json dropped', async () => {
      let log = null;
      const d = await startOrtoo(REPO, {
        env: { ...AS, ORTOO_UPDATE_BACK_MS: '6000' },
        settings: QUIET,
        before: (dd) => {
          fs.mkdirSync(updatesOf(dd), { recursive: true });
          fs.writeFileSync(path.join(updatesOf(dd), 'pending.json'), JSON.stringify({ version: '0.1.2', from: '0.1.1', at: new Date().toISOString() }));
          log = path.join(updatesOf(dd), 'setup-0.1.2.log');
        },
      });
      await sleep(1500);
      fs.writeFileSync(path.join(updatesOf(d), 'result.json'), JSON.stringify({ version: '0.1.2', from: '0.1.1', exit: 5, at: new Date().toISOString(), log }));
      const ok = await becomes(async () => (await stateNow()).log.some((l) => l.text === t5('0.1.2', '0.1.1', log)), 4000);
      check(ok, `result.json 1.5 s after the start: "${t5('0.1.2', '0.1.1', log)}"`);
      await sleep(300);
      check(!fs.existsSync(path.join(updatesOf(d), 'result.json')) && !fs.existsSync(path.join(updatesOf(d), 'pending.json')), `result.json and pending.json deleted (${filesIn(updatesOf(d)).join(', ')})`);
      // No result.json within ORTOO_UPDATE_BACK_MS: pending.json dropped, no line.
      const d2 = await startOrtoo(REPO, {
        env: { ...AS, ORTOO_UPDATE_BACK_MS: '1500' },
        settings: QUIET,
        before: (dd) => { fs.mkdirSync(updatesOf(dd), { recursive: true }); fs.writeFileSync(path.join(updatesOf(dd), 'pending.json'), '{}'); },
      });
      const gone = await becomes(() => !fs.existsSync(path.join(updatesOf(d2), 'pending.json')), 5000);
      const s = await stateNow();
      check(gone && !s.log.some((l) => /update|Setup/i.test(l.text)), `none within 1.5 s: pending.json dropped, no line (${filesIn(updatesOf(d2)).join(', ')})`);
    });

    await scenario('starting-deadline', '(review 3) Setup started but no result.json within ORTOO_UPDATE_BACK_MS while this Ortoo still runs: phase failed with Setup\'s log; Install and Change... allowed again', async () => {
      gh.download = { bytes: PAYLOAD };
      const d = await startOrtoo(REPO, { env: { ...INST, ORTOO_UPDATE_BACK_MS: '1500', ORTOO_SETUP_CMD: SETUP_CMD }, settings: QUIET });
      await found('0.1.2');
      await install('0.1.2');
      const s1 = await waitPhase('starting').catch(() => null);
      const want = `Setup did not report back within 1.5 s. Setup's log: ${path.join(updatesOf(d), 'setup-0.1.2.log')}`;
      const u = await waitPhase('failed', 5000).catch(() => null);
      check(s1 && u && u.error === want, `then phase failed: "${want}" (${J(u)})`);
      const r = await install('0.1.2');
      check(r.status === 202, `Install allowed again (${r.status} ${r.txt.slice(0, 120)})`);
    });

    await scenario('install-json', '(review 5) Install and Cancel only as JSON (a page of another site can post a form, never JSON without asking): 415 otherwise, nothing started', async () => {
      gh.download = { bytes: PAYLOAD };
      const d = await startOrtoo(REPO, { env: INST, settings: QUIET });
      const before = await found('0.1.2');
      gh.requests = [];
      for (const [what, ct] of [['text/plain', 'text/plain'], ['a form', 'application/x-www-form-urlencoded'], ['no Content-Type', null]]) {
        // http.request, not fetch: fetch adds text/plain to a body sent without a Content-Type.
        const r = await new Promise((resolve) => {
          const req = http.request({ host: '127.0.0.1', port: HTTP, path: '/api/update/install', method: 'POST', headers: ct ? { 'Content-Type': ct } : {} }, (res) => {
            let txt = '';
            res.on('data', (c) => { txt += c; });
            res.on('end', () => { let json = {}; try { json = JSON.parse(txt); } catch { /* not JSON */ } resolve({ status: res.statusCode, json, headers: req.getHeaders() }); });
          });
          req.on('error', (e) => resolve({ status: 0, json: { error: e.message }, headers: {} }));
          req.end(JSON.stringify({ version: '0.1.2', a: '=' }));
        });
        check(r.status === 415 && r.json.error === T_JSON && (r.headers['content-type'] || null) === ct, `Install as ${what}: 415 "${T_JSON}" (${r.status} ${J(r.json)}; sent ${J(r.headers['content-type'] || null)})`);
      }
      const c = await fetch(`http://127.0.0.1:${HTTP}/api/update/cancel`, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: '{}' });
      check(c.status === 415, `Cancel as text/plain: 415 (${c.status})`);
      await sleep(500);
      const s = await stateNow();
      check(J(s.state.update) === J(before) && dlRequests().length === 0 && !launcherArgs(d), `nothing started (${s.state.update.phase}, ${dlRequests().length} requests)`);
    });

    await scenario('real-launcher-refused', '(review 6) an installed copy pointed at a test address (ORTOO_UPDATE_API) without ORTOO_UPDATE_CMD: Install refused, no launcher runs, nothing downloaded', async () => {
      // bin\ortoo-update.ps1 here is a harmless stand-in that only leaves a mark.
      const app = installed('inst-stub', '0.1.1');
      const bin = path.join(path.dirname(app), 'bin');
      fs.mkdirSync(bin, { recursive: true });
      const mark = path.join(path.dirname(app), 'stub-ran.txt');
      fs.writeFileSync(bin + '\\ortoo-update.ps1', `# update-test stand-in: leaves a mark only.\r\nSet-Content -LiteralPath '${mark.replace(/'/g, "''")}' -Value 'ran'\r\n`);
      gh.download = { bytes: PAYLOAD };
      await startOrtoo(app, { env: { ORTOO_UPDATE_API: API }, settings: QUIET });
      await found('0.1.2');
      gh.requests = [];
      const r = await install('0.1.2');
      await sleep(2500);
      check(r.status === 409 && r.json && r.json.error === T_TEST_ADDRESS, `409 "${T_TEST_ADDRESS}" (${r.status} ${r.txt.slice(0, 160)})`);
      check(!fs.existsSync(mark) && dlRequests().length === 0, `no launcher ran (${fs.existsSync(mark)}), nothing downloaded (${dlRequests().length})`);
      // (stage 3) ORTOO_UPDATE_REAL_SETUP=1 lifts this for an installed test build only, never a release.
      await startOrtoo(app, { env: { ORTOO_UPDATE_API: API, ORTOO_UPDATE_REAL_SETUP: '1' }, settings: QUIET });
      await found('0.1.2');
      gh.requests = [];
      const r2 = await install('0.1.2');
      await sleep(2500);
      check(r2.status === 409 && r2.json && r2.json.error === T_TEST_ADDRESS && !fs.existsSync(mark) && dlRequests().length === 0,
        `with ORTOO_UPDATE_REAL_SETUP=1 too (a release, not a test build): 409, no launcher, nothing downloaded (${r2.status} ${r2.txt.slice(0, 120)}; ${fs.existsSync(mark)}, ${dlRequests().length})`);
    });

    // ------------------------------------------------------------------- stage 3 --

    await scenario('as-label', '(stage 3) ORTOO_UPDATE_AS "label=version,...": an installed test build acts as the version its label names (tests of a real update a -> b); a label not named: a test build, not offered; a checkout: never', async () => {
      const app = installed('inst-label', TV_B);
      await startOrtoo(app, { env: { ORTOO_UPDATE_API: API, ORTOO_UPDATE_AS: 'a=0.1.1,b=0.1.2' }, settings: QUIET });
      let g = await api('GET', '/api/update');
      check(g.json && g.json.allowed === true && g.json.current === '0.1.2', `test build "b", AS "a=0.1.1,b=0.1.2": offered, current 0.1.2 (${g.txt.slice(0, 160)})`);
      // Without ORTOO_UPDATE_REAL_SETUP=1 its real launcher is refused, as for any test address.
      gh.download = { bytes: PAYLOAD };
      await found('0.1.3');
      gh.requests = [];
      const r = await install('0.1.3');
      await sleep(1000);
      check(r.status === 409 && r.json && r.json.error === T_TEST_ADDRESS && dlRequests().length === 0, `without ORTOO_UPDATE_REAL_SETUP: Install 409 "${T_TEST_ADDRESS}", nothing downloaded (${r.status} ${r.txt.slice(0, 120)}; ${dlRequests().length})`);
      await startOrtoo(app, { env: { ORTOO_UPDATE_API: API, ORTOO_UPDATE_AS: 'a=0.1.1' }, settings: QUIET });
      g = await api('GET', '/api/update');
      check(g.json && g.json.allowed === false && g.json.why === whyTest(TV_B), `AS "a=0.1.1" (no "b"): "${whyTest(TV_B)}" (${g.txt.slice(0, 160)})`);
      await startOrtoo(REPO, { env: { ORTOO_UPDATE_API: API, ORTOO_UPDATE_AS: 'a=0.1.1,b=0.1.2' }, settings: QUIET });
      g = await api('GET', '/api/update');
      check(g.json && g.json.allowed === false && g.json.why === WHY_CHECKOUT, `a checkout with AS "a=0.1.1,b=0.1.2": "${WHY_CHECKOUT}" (${g.txt.slice(0, 160)})`);
    });

    await scenario('real-launcher', '(stage 3) an installed test build with ORTOO_UPDATE_REAL_SETUP=1: the real launcher path (powershell.exe, Start-Process, -File) runs bin\\ortoo-update.ps1 (a stand-in here) once, with each argument intact (spaces, an apostrophe, a non-ASCII name), in <data>\\updates', async () => {
      const app = installed('inst real a', TV_A);
      const mark = stubLauncher(app);
      gh.download = { bytes: PAYLOAD };
      const d = await startOrtoo(app, { env: REAL, settings: QUIET, dataName: "data o'neil Müller" });
      await found('0.1.2');
      const r = await install('0.1.2');
      check(r.status === 202, `202 (${r.status} ${r.txt.slice(0, 160)})`);
      const s = await waitPhase('starting').catch(() => null);
      check(!!s, `phase starting (${J(s)})`);
      const runs = await waitFor(() => { const x = stubRuns(mark); return x.length ? x : null; }, 15000, 'the launcher').catch(() => []);
      await sleep(1500);
      const all = stubRuns(mark);
      const a = all[0] || {};
      const same = (x, y) => typeof x === 'string' && path.resolve(x).toLowerCase() === path.resolve(y).toLowerCase();
      check(runs.length && all.length === 1, `the launcher ran once (${all.length})`);
      check(a.Setup === exeOf(d) && a.Version === '0.1.2' && a.Data === d && a.App === path.dirname(app) && a.From === '0.1.1' && J(a.Rest) === '[]',
        `its arguments intact: -Setup -Version -Data -App -From (${J(a)})`);
      check(same(a.Cwd, updatesOf(d)), `it runs in <data>\\updates (${a.Cwd})`);
    });

    await scenario('real-launcher-late', '(stage 3) the real launcher slow to start (ORTOO_UPDATE_LAUNCH_MS: it "did not finish" in time): taken as started, not failed: still starting, Install refused, the launcher runs once', async () => {
      const app = installed('inst-late', TV_A);
      const mark = stubLauncher(app);
      gh.download = { bytes: PAYLOAD };
      await startOrtoo(app, { env: { ...REAL, ORTOO_UPDATE_LAUNCH_MS: '1' }, settings: QUIET });
      await found('0.1.2');
      const r = await install('0.1.2');
      check(r.status === 202, `202 (${r.status} ${r.txt.slice(0, 160)})`);
      await waitPhase(['starting', 'failed']).catch(() => null);
      await sleep(3000);
      const u = (await stateNow()).state.update;
      check(u && u.phase === 'starting', `still starting 3 s on, not failed (${J(u && { phase: u.phase, error: u.error })})`);
      const again = await install('0.1.2');
      check(again.status === 409 && again.json && again.json.error === T_STARTING, `Install again: 409 "${T_STARTING}" (${again.status} ${again.txt.slice(0, 120)})`);
      await waitFor(() => stubRuns(mark).length > 0, 15000, 'the launcher').catch(() => null);
      await sleep(1500);
      check(stubRuns(mark).length === 1, `the launcher ran once (${stubRuns(mark).length})`);
    });

    await scenario('real-launcher-root', '(stage 3) a data folder at a drive root (subst X: <workdir>\\root-data, ORTOO_SETTINGS X:\\settings.json): -Data "X:\\" reaches the launcher intact (a trailing backslash before the closing quote)', async () => {
      const letter = [...'TSRQPONMLKJ'].find((l) => !fs.existsSync(`${l}:\\`));
      if (!letter) { check(false, 'no free drive letter for subst'); return; }
      const target = path.join(workdir, 'root-data');
      fs.mkdirSync(target, { recursive: true });
      const sub = spawnSync('subst', [`${letter}:`, target], { encoding: 'utf8', windowsHide: true });
      check(sub.status === 0 && fs.existsSync(`${letter}:\\`), `subst ${letter}: ${target} (${sub.status} ${String(sub.stdout || '').trim()} ${String(sub.stderr || '').trim()})`);
      try {
        const app = installed('inst-root', TV_A);
        const mark = stubLauncher(app);
        gh.download = { bytes: PAYLOAD };
        const d = await startOrtoo(app, { env: REAL, settings: QUIET, dataDir: `${letter}:\\` });
        await found('0.1.2');
        const r = await install('0.1.2');
        check(r.status === 202, `202 (${r.status} ${r.txt.slice(0, 160)})`);
        await waitFor(() => stubRuns(mark).length > 0, 15000, 'the launcher').catch(() => null);
        await sleep(1000);
        const a = stubRuns(mark)[0] || {};
        check(a.Data === `${letter}:\\` && a.App === path.dirname(app) && a.From === '0.1.1' && a.Setup === path.join(d, 'updates', 'Ortoo-0.1.2-Setup.exe'), `-Data "${letter}:\\" and the rest intact (${J(a)})`);
      } finally {
        await stopOrtoo();
        killScriptsUnder(workdir);
        spawnSync('subst', [`${letter}:`, '/D'], { windowsHide: true });
      }
    });
  } catch (err) {
    out(`setup failed: ${err.stack || err.message}`);
    results.push({ name: 'setup', title: err.message, ok: false });
  } finally {
    await stopOrtoo();
    killScriptsUnder(workdir);
    if (gh) await gh.close();
  }
  out('=== summary');
  for (const r of results) out(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}: ${r.title}`);
  const failed = results.filter((r) => !r.ok).length;
  out(failed ? `${failed} of ${results.length} FAILED` : `all ${results.length} passed`);
  process.exit(failed ? 1 : 0);
})();
