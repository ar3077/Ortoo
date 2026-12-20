// instances-test.js — two Ortoo instances side by side (like your own on 3000
// and a second one as N3LO-5), each with its own settings file (ORTOO_SETTINGS)
// and folders, on tools/mock-net.js. Each one receives a file, sends one and
// holds a relay in its queue; then every file each one wrote is listed and
// checked to be in its own folders only. C:\apps\Ortoo\settings.json (the
// app folder's) is hashed before and after and must not change.
//
//   node tools/instances-test.js [workdir]
//
// Network: N3LO (8600) <-> W6ABC (8610) <-> N3LO-5 (8620); K0GONE (8630)
// hears nobody, so relays to it stay queued. Three Ortoos: N3LO (3191),
// N3LO-5 (3192) and W6ABC (3193, which sends the files).

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { startMockNet } = require('./mock-net');

const APP_DIR = path.join(__dirname, '..');
const SERVER_JS = path.join(APP_DIR, 'server.js');
const workdir = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), 'ortoo-instances-test-'));
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
const t0 = Date.now();
const out = (...p) => console.log(`[${String(((Date.now() - t0) / 1000).toFixed(1)).padStart(6)} s]`, ...p);
const checks = [];
const check = (ok, what) => { checks.push(!!ok); out(`   ${ok ? 'ok  ' : 'FAIL'} ${what}`); };

const hashOf = (f) => { try { return crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex'); } catch { return 'missing'; } };
const APP_SETTINGS = path.join(APP_DIR, 'settings.json');
const appListing = () => fs.readdirSync(APP_DIR).sort();
const walk = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory()
  ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)])) : []);

// The two instances and the station that sends to them.
const ONE = { call: 'N3LO', port: 8600, http: 3191, home: path.join(workdir, 'OrtooA') };
const TWO = { call: 'N3LO-5', port: 8620, http: 3192, home: path.join(workdir, 'OrtooB') };
const SENDER = { call: 'W6ABC', port: 8610, http: 3193, home: path.join(workdir, 'sender') };
const ALL = [ONE, TWO, SENDER];

const mock = startMockNet({
  control: 0, rate: 8000, airScale: 0.25,
  stations: { N3LO: 8600, W6ABC: 8610, 'N3LO-5': 8620, K0GONE: 8630 },
  hear: [['N3LO', 'W6ABC'], ['W6ABC', 'N3LO-5']],
}, { quiet: true });

function start(st) {
  st.files = path.join(st.home, 'files');
  fs.mkdirSync(st.home, { recursive: true });
  st.settingsPath = path.join(st.home, 'settings.json');
  // OrtooB's file starts with a BOM, as Windows PowerShell 5.1 writes it.
  fs.writeFileSync(st.settingsPath, (st === TWO ? '\uFEFF' : '') + JSON.stringify({
    callsign: st.call, varaHost: '127.0.0.1', varaCmdPort: st.port, varaDataPort: st.port + 1,
    kissHost: '127.0.0.1', kissPort: st.port + 2, httpPort: st.http, modem: 'auto',
    saveLog: true, relayFiles: true, downloadDir: st.files,
  }, null, 2));
  st.out = path.join(workdir, `${st.call}.server.out`);
  const fd = fs.openSync(st.out, 'a');
  st.proc = spawn(process.execPath, [SERVER_JS], { env: { ...process.env, ORTOO_SETTINGS: st.settingsPath }, stdio: ['ignore', fd, fd], windowsHide: true });
}

function api(st, method, p, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : Buffer.isBuffer(body) ? body : Buffer.from(JSON.stringify(body));
    const req = http.request({ host: '127.0.0.1', port: st.http, path: p, method,
      headers: { ...(data ? { 'Content-Length': data.length } : {}), ...(Buffer.isBuffer(body) ? {} : { 'Content-Type': 'application/json' }), ...headers } }, (res) => {
      let txt = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { txt += c; });
      res.on('end', () => { let json = null; try { json = JSON.parse(txt); } catch { /* */ } resolve({ status: res.statusCode, json }); });
    });
    req.on('error', reject);
    req.end(data);
  });
}
const getState = async (st) => { try { return (await api(st, 'GET', '/api/state')).json; } catch { return null; } };
async function waitFor(fn, ms, what) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out after ${Math.round(ms / 1000)} s waiting for ${what}`);
    await sleep(250);
  }
}
const file = (tag) => ({ name: `${tag}.json`, content: Buffer.from(`${JSON.stringify({ tag, at: new Date().toISOString(), pad: 'x'.repeat(300) })}\n`) });
// One at a time: wait until every station is idle and the sender's own queue is empty.
async function send(st, f, to, via1 = '') {
  await waitFor(async () => {
    const all = await Promise.all(ALL.map(getState));
    return all.every((x) => x && x.state.session === 'idle') && (await getState(st)).state.relayQueue <= (st === SENDER ? 0 : 1);
  }, 60000, `all idle before ${st.call} sends ${f.name}`);
  const r = await api(st, 'POST', '/api/sendfile', f.content, { 'Content-Type': 'application/octet-stream', 'X-Filename': f.name, 'X-To': to, 'X-Via1': via1 });
  if (r.status !== 200) throw new Error(`${st.call} send ${f.name}: ${r.status} ${r.json && r.json.error}`);
}
const idle = async (st) => { const s = await getState(st); return s && s.state.session === 'idle' ? s : null; };

(async () => {
  const before = { settings: hashOf(APP_SETTINGS), listing: appListing() };
  out(`workdir ${workdir}`);
  out(`app settings.json sha256 ${before.settings.slice(0, 16)}…`);
  try {
    ALL.forEach(start);
    for (const st of ALL) await waitFor(async () => { const s = await getState(st); return s && s.state.vara === 'online' && s.state.modem; }, 30000, `${st.call} online`);
    out('all three online');

    // Each instance receives a file from W6ABC, and holds a relay W6ABC -> K0GONE.
    const f = { toOne: file('to-N3LO'), toTwo: file('to-N3LO-5'), relayOne: file('relay-via-N3LO'), relayTwo: file('relay-via-N3LO-5'),
      fromOne: file('from-N3LO'), fromTwo: file('from-N3LO-5') };
    await send(SENDER, f.toOne, 'N3LO');
    await send(SENDER, f.toTwo, 'N3LO-5');
    await send(SENDER, f.relayOne, 'K0GONE', 'N3LO');
    await send(SENDER, f.relayTwo, 'K0GONE', 'N3LO-5');
    // And each sends one (a copy goes to its Sent\).
    await send(ONE, f.fromOne, 'W6ABC');
    // W6ABC must be free again before N3LO-5 calls it (a failed call retries only after 120 s).
    await waitFor(async () => fs.existsSync(path.join(SENDER.files, f.fromOne.name)) && (await getState(ONE)).state.relayQueue === 1, 60000, 'from-N3LO.json delivered');
    await send(TWO, f.fromTwo, 'W6ABC');
    await waitFor(async () => {
      const [a, b, s] = await Promise.all([getState(ONE), getState(TWO), getState(SENDER)]);
      return a && b && s && a.state.relayQueue === 1 && b.state.relayQueue === 1 && s.state.relayQueue === 0
        && fs.existsSync(path.join(ONE.files, f.toOne.name)) && fs.existsSync(path.join(TWO.files, f.toTwo.name))
        && fs.existsSync(path.join(SENDER.files, f.fromOne.name)) && fs.existsSync(path.join(SENDER.files, f.fromTwo.name));
    }, 120000, 'files delivered and one relay queued at each instance');
    await waitFor(async () => (await idle(ONE)) && (await idle(TWO)), 30000, 'both idle');
    await sleep(1000);

    const MINE = { N3LO: ['to-N3LO', 'relay-via-N3LO', 'from-N3LO'], 'N3LO-5': ['to-N3LO-5', 'relay-via-N3LO-5', 'from-N3LO-5'] };
    for (const [st, other] of [[ONE, TWO], [TWO, ONE]]) {
      const mine = MINE[st.call];
      const theirs = MINE[other.call].map((m) => `${m}.json`);
      const files = walk(st.home).map((p) => path.relative(st.home, p));
      out(`${st.call}: ${st.home}`);
      for (const p of files) out(`      ${p}`);
      const s = (await getState(st)).state;
      check(s.relayQueue === 1, `${st.call}: relay queue 1 (${s.relayQueue})`);
      const received = path.join(st.files, `${mine[0]}.json`);
      check(fs.existsSync(received), `${st.call}: received ${mine[0]}.json in its own files\\`);
      check(walk(path.join(st.files, 'Sent')).some((p) => path.basename(p) === `${mine[2]}.json`), `${st.call}: Sent\\${mine[2]}.json`);
      check(walk(path.join(st.files, 'Logs')).length === 1, `${st.call}: one message log in files\\Logs`);
      const dl = walk(st.home).filter((p) => /deliveries-\d{4}-\d\d-\d\d\.json$/.test(p));
      const entries = dl.flatMap((p) => JSON.parse(fs.readFileSync(p, 'utf8')));
      check(dl.length === 1 && entries.length >= 3 && entries.every((e) => mine.some((m) => e.name === `${m}.json`)),
        `${st.call}: Deliveries holds only its own files (${entries.map((e) => `${e.dir}:${e.name}`).join(', ')})`);
      const q = JSON.parse(fs.readFileSync(path.join(st.home, 'relay-queue.json'), 'utf8'));
      const dats = walk(path.join(st.home, 'relay-queue'));
      check(JSON.stringify(q).includes(mine[1]) && dats.length === 1, `${st.call}: relay-queue.json names ${mine[1]}.json, relay-queue\\ holds ${dats.length} .dat`);
      const saved = JSON.parse(fs.readFileSync(st.settingsPath, 'utf8'));
      check(saved.lastModem === 'VardeFM' && saved.callsign === st.call, `${st.call}: its settings.json got lastModem "${saved.lastModem}"`);
      check(fs.existsSync(path.join(st.home, 'ortoo-debug.log')) && /files: settings, debug log, Deliveries and relay queue in /.test(fs.readFileSync(path.join(st.home, 'ortoo-debug.log'), 'utf8')),
        `${st.call}: ortoo-debug.log in its folder, with the "files:" line`);
      const leak = walk(st.home).filter((p) => { const t = fs.readFileSync(p).toString('latin1'); return theirs.some((n) => t.includes(n)); });
      check(leak.length === 0, `${st.call}: nothing of ${other.call}'s in its folder${leak.length ? ` (${leak.join(', ')})` : ''}`);
    }
    const after = { settings: hashOf(APP_SETTINGS), listing: appListing() };
    check(after.settings === before.settings, `C:\\apps\\Ortoo\\settings.json unchanged (sha256 ${after.settings.slice(0, 16)}…)`);
    const added = after.listing.filter((n) => !before.listing.includes(n));
    check(added.length === 0, `no new files in the app folder${added.length ? `: ${added.join(', ')}` : ''}`);
  } catch (err) {
    check(false, `error: ${err.message}`);
  }
  for (const st of ALL) if (st.proc) st.proc.kill();
  await sleep(500);
  mock.stop();
  const pass = checks.every(Boolean);
  console.log(`\n${checks.filter(Boolean).length} of ${checks.length} checks passed - ${pass ? 'PASS' : 'FAIL'}`);
  console.log(`logs: ${workdir}`);
  process.exit(pass ? 0 : 1);
})();
