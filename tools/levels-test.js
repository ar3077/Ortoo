// levels-test.js — receive level reports (VardeFM fork 0.3.2-ortoo.2: LEVELS
// ON|OFF, LEVEL / RXPEAK lines; vardeFM docs/PROTOCOL.md "Receive level").
//
//   node tools/levels-test.js [workdir] [--only name,name]
//
// Set-ups, none on the ports of a real modem (8100/8110, 8300-8311) or a real
// Ortoo (3000/3001):
//   - mock-net (stations 9100-9130) with Ortoo servers on HTTP 3331-3334:
//       N3LO, W6ABC   LEVELS works (0.3.2-ortoo.2)
//       K2OLD         VardeFM 0.3.1: WRONG to UNPROTO SN ON and to LEVELS
//       K3MID         VardeFM 0.3.2-ortoo.1: UNPROTO SN works, WRONG to LEVELS
//   - a VardeFM that answers VERSION and nothing else (9190, HTTP 3337);
//   - a fake VARA FM (9140, HTTP 3335 / 3336) run against this server.js and
//     against the one from before LEVELS: the same command bytes and log lines.
//
//   probe        LEVELS OFF once after UNPROTO SN ON, VardeFM only; OK / WRONG
//                credited to the right command (UNPROTO SN's WRONG is not the
//                probe's and the other way round); nothing in the display
//   events       POST /api/levels; LEVEL -> 'level', RXPEAK -> 'rxpeak' (the
//                replay after LEVELS ON, then age 0 per burst); none of it in the
//                debug log, the log pane or the 'vara' event; keepalives don't
//                send LEVELS ON again; values above 0 dBFS; PTT gaps
//   safety       LEVELS OFF after 6 s without a keepalive, on {on:false}, on an
//                unload beacon (text/plain body), when the last SSE client goes;
//                two tabs; LEVELS-less modem: nothing sent; bad requests
//   reconnect    modem link lost: LEVELS ON again once the probe says OK if the
//                dialog is still open, nothing if it isn't
//   no-answer    a modem that never answers: no levels, and the reply queue is
//                cleared (one debug line) when it passes 20 commands
//   vara-same    VARA FM: nothing new on the wire, no caps keys, the same log
//
// Prints PASS/FAIL per scenario; exits 0 only if all pass.

'use strict';

const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');
const http = require('http');
const { spawn, execFileSync } = require('child_process');
const { startMockNet } = require('./mock-net');

const REPO = path.join(__dirname, '..');
const SERVER_JS = path.join(REPO, 'server.js');
const args = process.argv.slice(2);
const onlyArg = args.indexOf('--only');
const only = onlyArg !== -1 ? args[onlyArg + 1].split(',') : null;
const workdir = args.find((a, i) => !a.startsWith('--') && args[i - 1] !== '--only')
  || fs.mkdtempSync(path.join(os.tmpdir(), 'ortoo-levels-test-'));

const t0 = Date.now();
const out = (...p) => console.log(`[${String(((Date.now() - t0) / 1000).toFixed(1)).padStart(6)} s]`, ...p);
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });

async function waitFor(fn, ms, what) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out after ${Math.round(ms / 1000)} s waiting for ${what}`);
    await sleep(100);
  }
}

const results = [];
let checks = [];
const check = (ok, what) => { checks.push({ ok: !!ok, what }); out(`   ${ok ? 'ok  ' : 'FAIL'} ${what}`); };
const scenarios = [];
const scenario = (name, title, fn) => scenarios.push({ name, title, fn });

// ------------------------------------------------------------ Ortoo servers --

let finished = false;
const procs = [];

function startOrtoo(st, serverJs = SERVER_JS) {
  st.dir = path.join(workdir, st.name || st.call);
  st.files = path.join(st.dir, 'files');
  fs.mkdirSync(st.files, { recursive: true });
  st.settingsPath = path.join(st.dir, 'settings.json');
  fs.writeFileSync(st.settingsPath, JSON.stringify({
    callsign: st.call, varaHost: '127.0.0.1', varaCmdPort: st.port, varaDataPort: st.port + 1,
    httpPort: st.http, listen: true, modem: 'auto', saveLog: false, autoDisconnectAfterFile: false,
    downloadDir: st.files, kissHost: '127.0.0.1', kissPort: st.port + 2, // never 8100
    ...(st.extra || {}),
  }, null, 2));
  st.logs = [];
  st.state = null;
  st.events = []; // every SSE event of the watcher: { at, ev, data }
  const outFile = fs.openSync(path.join(st.dir, 'server.out'), 'a');
  st.proc = spawn(process.execPath, [serverJs], {
    env: { ...process.env, ORTOO_SETTINGS: st.settingsPath, PORT: String(st.http) },
    stdio: ['ignore', outFile, outFile],
    windowsHide: true,
  });
  procs.push(st);
  st.watching = true;
  watch(st);
}

// The station's SSE watcher (like a page); reconnects while st.watching.
function watch(st) {
  const retry = () => { if (!finished && st.proc && st.watching) setTimeout(() => watch(st), 300); };
  const req = http.get({ host: '127.0.0.1', port: st.http, path: '/api/events' }, (res) => {
    let buf = '';
    res.setEncoding('utf8');
    res.on('data', (chunk) => {
      buf += chunk;
      let i;
      while ((i = buf.indexOf('\n\n')) !== -1) {
        const block = buf.slice(0, i);
        buf = buf.slice(i + 2);
        const ev = /^event: (.*)$/m.exec(block);
        const data = /^data: (.*)$/m.exec(block);
        if (!ev || !data) continue;
        const d = JSON.parse(data[1]);
        st.events.push({ at: Date.now(), ev: ev[1], data: d });
        if (ev[1] === 'init') { st.state = d.state; st.logs = d.log.slice(); }
        if (ev[1] === 'state') st.state = d;
        if (ev[1] === 'log') st.logs.push(d);
      }
    });
    res.on('end', retry);
    res.on('error', retry);
  });
  req.on('error', retry);
  st.req = req;
}
// Close the watcher (no reconnect) / open it again.
function unwatch(st) { st.watching = false; if (st.req) st.req.destroy(); }
async function rewatch(st) {
  st.watching = true;
  const n = st.events.length;
  watch(st);
  await waitFor(() => st.events.slice(n).some((e) => e.ev === 'init'), 5000, `${st.call} SSE again`);
}

function stopOrtoo(st) {
  st.watching = false;
  if (st.proc) { st.proc.kill(); st.proc = null; }
  return sleep(500);
}

function api(st, method, p, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : typeof body === 'string' ? Buffer.from(body) : Buffer.from(JSON.stringify(body));
    const req = http.request({
      host: '127.0.0.1', port: st.http, path: p, method,
      headers: { ...(data ? { 'Content-Length': data.length } : {}), 'Content-Type': 'application/json', ...headers },
    }, (res) => {
      let txt = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { txt += c; });
      res.on('end', () => { let json = null; try { json = JSON.parse(txt); } catch { /* not JSON */ } resolve({ status: res.statusCode, json }); });
    });
    req.on('error', reject);
    req.end(data);
  });
}

const debugLog = (st) => { try { return fs.readFileSync(path.join(st.dir, 'ortoo-debug.log'), 'utf8'); } catch { return ''; } };
const sysLines = (st, re) => st.logs.filter((l) => l.kind === 'sys' && re.test(l.text));
const eventsOf = (st, name, since = 0) => st.events.filter((e) => e.ev === name && e.at >= since).map((e) => e.data);
const levels = (st, body) => api(st, 'POST', '/api/levels', body);

// =============================================================== mock-net ==

const N3LO = { call: 'N3LO', port: 9100, http: 3331 };
const W6ABC = { call: 'W6ABC', port: 9110, http: 3332 };
const K2OLD = { call: 'K2OLD', port: 9120, http: 3333 };
const K3MID = { call: 'K3MID', port: 9130, http: 3334 };
const MOCK_ORTOOS = [N3LO, W6ABC, K2OLD, K3MID];

let mock = null;
const mockLog = [];
async function ensureMock() {
  if (mock) return;
  mock = startMockNet({
    control: 0, rate: 4000, airScale: 0.25,
    stations: { N3LO: N3LO.port, W6ABC: W6ABC.port, K2OLD: K2OLD.port, K3MID: K3MID.port },
    hear: [['N3LO', 'W6ABC'], ['N3LO', 'K2OLD'], ['N3LO', 'K3MID']],
    versions: { N3LO: 'VardeFM 0.3.2-ortoo.2', W6ABC: 'VardeFM 0.3.2-ortoo.2', K2OLD: 'VardeFM 0.3.1', K3MID: 'VardeFM 0.3.2-ortoo.1' },
    noUnprotoSn: ['K2OLD'], noLevels: ['K2OLD', 'K3MID'],
    rxPeak: { 'N3LO|W6ABC': -8.2 },
  }, { quiet: true });
  mock.events.on('log', (l) => mockLog.push({ at: Date.now(), l }));
  for (const st of MOCK_ORTOOS) startOrtoo(st);
  await waitFor(() => MOCK_ORTOOS.every((s) => s.state && s.state.vara === 'online' && s.state.kiss === 'online'), 30000, 'Ortoo servers online with KISS');
  await sleep(1500);
}
// Commands a station sent since mock log index i0: ['MYCALL N3LO', …].
const cmdsOf = (st, i0 = 0, re = /./) => mockLog.slice(i0)
  .map((x) => new RegExp(`^\\+\\s*[\\d.]+ s  ${st.call}\\s+> (.*)$`).exec(x.l)).filter(Boolean).map((m) => m[1]).filter((c) => re.test(c));
const levelsCmds = (st, i0 = 0) => cmdsOf(st, i0, /^LEVELS\b/);

// A keepalive loop for one tab id, every 2 s, until stopped.
function keepalive(st, id) {
  let on = true;
  const loop = (async () => { while (on) { await levels(st, { id, on: true }); for (let i = 0; i < 20 && on; i++) await sleep(100); } })();
  return { stop: async () => { on = false; await loop; } };
}

scenario('probe', 'VardeFM: LEVELS OFF once after UNPROTO SN ON; each OK / WRONG credited to its own command', async () => {
  await ensureMock();
  for (const st of MOCK_ORTOOS) {
    const c = cmdsOf(st);
    const i = c.indexOf('UNPROTO SN ON');
    check(i !== -1 && c[i + 1] === 'LEVELS OFF' && levelsCmds(st).length === 1, `${st.call}: ${c.join(' | ')}`);
  }
  for (const [st, want] of [[N3LO, true], [W6ABC, true], [K2OLD, false], [K3MID, false]]) {
    const caps = st.state.modem.caps;
    check(caps.levelsProbe === true && caps.levels === want, `${st.call} (${st.state.modem.label}): caps.levelsProbe ${caps.levelsProbe}, caps.levels ${caps.levels}`);
  }
  // 0.3.1: two WRONGs in a row; 0.3.2-ortoo.1: only the probe's.
  const sn = async (st) => (await api(st, 'GET', '/api/snr')).json.unprotoSn;
  check(await sn(K2OLD) === 'unsupported', `K2OLD (WRONG, WRONG): unprotoSn ${await sn(K2OLD)}`);
  check(await sn(K3MID) === 'on', `K3MID (OK, WRONG): unprotoSn ${await sn(K3MID)} (the probe's WRONG is not UNPROTO SN's)`);
  check(await sn(N3LO) === 'on', `N3LO (OK, OK): unprotoSn ${await sn(N3LO)}`);
  check((debugLog(K2OLD).match(/^\[[^\]]*\] UNPROTO SN ON rejected/gm) || []).length === 1, 'K2OLD debug: UNPROTO SN ON rejected, once');
  check(!/UNPROTO SN ON rejected/.test(debugLog(K3MID)), 'K3MID debug: UNPROTO SN ON not rejected');
  check(/LEVELS: not available/.test(debugLog(K3MID)) && /LEVELS: not available/.test(debugLog(K2OLD)), 'K2OLD / K3MID debug: LEVELS not available');
  check(/LEVELS: available/.test(debugLog(N3LO)), 'N3LO debug: LEVELS available');
  for (const st of MOCK_ORTOOS) check(!sysLines(st, /rejected|LEVELS?\b/i).length, `${st.call} display: nothing about it`);
});

scenario('events', 'LEVEL -> "level", RXPEAK -> "rxpeak" (replay, then age 0); kept out of the debug log, log pane and "vara"', async () => {
  await ensureMock();
  // A burst N3LO decodes before the meter opens: replayed after LEVELS ON.
  await api(W6ABC, 'POST', '/api/cq');
  await waitFor(() => mockLog.some((x) => /UNPROTO W6ABC -> .*N3LO/.test(x.l)), 15000, 'N3LO to hear W6ABC\'s CQ');
  await sleep(1500);
  mock.setLevel('N3LO', { rms: -30, peak: -20.5, raw: -20.5 });
  const m0 = mockLog.length;
  const e0 = Date.now();
  let r = await levels(N3LO, { id: 'tab-1', on: true });
  check(r.status === 200 && r.json && r.json.available === true && r.json.on === true, `on -> ${r.status} ${JSON.stringify(r.json)}`);
  await waitFor(() => eventsOf(N3LO, 'rxpeak', e0).length, 3000, 'the replayed rxpeak');
  const rp = eventsOf(N3LO, 'rxpeak', e0)[0];
  const age = (Date.now() - Date.parse(rp.receivedAt)) / 1000;
  check(rp.peak === -8.2 && rp.rms === -17.8 && rp.age >= 1 && Math.abs(age - rp.age) < 2.5, `replay: ${JSON.stringify(rp)} (received ${age.toFixed(1)} s ago)`);
  const ka = keepalive(N3LO, 'tab-1');
  try {
    await sleep(2000);
    const lv = eventsOf(N3LO, 'level', e0);
    check(lv.length >= 5 && lv.every((x) => x.rms === -30 && x.peak === -20.5 && x.raw === -20.5), `level events: ${lv.length} in ~2 s, ${JSON.stringify(lv[0])}`);
    // Above 0 dBFS is allowed (a later input gain).
    mock.setLevel('N3LO', { rms: -3, peak: 2.5, raw: -0.4 });
    await sleep(700);
    const last = eventsOf(N3LO, 'level').pop();
    check(last && last.peak === 2.5 && last.raw === -0.4 && last.rms === -3, `above 0 dBFS: ${JSON.stringify(last)}`);
    // No audio (VardeFM's floor, -120.0): passed on as it is; the page shows "silent".
    mock.setLevel('N3LO', { rms: -120, peak: -120, raw: -120 });
    await sleep(700);
    const floor = eventsOf(N3LO, 'level').pop();
    check(floor && floor.peak === -120 && floor.raw === -120 && floor.rms === -120, `-120.0 dBFS: ${JSON.stringify(floor)}`);
    // A fresh burst: age 0.
    const e1 = Date.now();
    await api(W6ABC, 'POST', '/api/cq');
    await waitFor(() => eventsOf(N3LO, 'rxpeak', e1).length, 15000, 'an rxpeak for the new CQ');
    const fresh = eventsOf(N3LO, 'rxpeak', e1)[0];
    check(fresh.age === 0 && fresh.peak === -8.2 && Math.abs(Date.parse(fresh.receivedAt) - Date.now()) < 1500, `new burst: ${JSON.stringify(fresh)}`);
    // PTT: no LEVEL lines between PTT ON and PTT OFF (the modem's doing); state.ptt follows.
    mock.setPtt('N3LO', true);
    await sleep(300);
    const p0 = Date.now();
    await sleep(1000);
    check(N3LO.state.ptt === true && !eventsOf(N3LO, 'level', p0).length, `PTT ON: ptt ${N3LO.state.ptt}, ${eventsOf(N3LO, 'level', p0).length} level events`);
    mock.setPtt('N3LO', false);
    await sleep(800);
    check(N3LO.state.ptt === false && eventsOf(N3LO, 'level', p0).length >= 2, 'PTT OFF: level events again');
    await sleep(2500);
    check(levelsCmds(N3LO, m0).join('|') === 'LEVELS ON', `keepalives sent nothing more: ${levelsCmds(N3LO, m0).join(' | ')}`);
  } finally {
    await ka.stop();
  }
  r = await levels(N3LO, { id: 'tab-1', on: false });
  check(r.status === 200 && r.json.on === false, `off -> ${r.status} ${JSON.stringify(r.json)}`);
  await waitFor(() => levelsCmds(N3LO, m0).length === 2, 2000, 'LEVELS OFF');
  check(levelsCmds(N3LO, m0).join('|') === 'LEVELS ON|LEVELS OFF', `commands: ${levelsCmds(N3LO, m0).join(' | ')}`);
  await sleep(800);
  const quiet = Date.now();
  await sleep(1000);
  check(!eventsOf(N3LO, 'level', quiet).length, 'no level events after LEVELS OFF');
  const dl = debugLog(N3LO);
  check(!/CMD < (LEVEL|RXPEAK)\b/.test(dl), 'debug log: no LEVEL / RXPEAK lines');
  check(/levels: \d+ LEVEL \/ \d+ RXPEAK lines while on/.test(dl), `debug log: one summary at LEVELS OFF (${(dl.match(/levels: .*while on.*/) || [''])[0]})`);
  check(!N3LO.logs.some((l) => /LEVEL|RXPEAK/.test(l.text)), 'log pane: nothing');
  check(!eventsOf(N3LO, 'vara').some((v) => /LEVEL|RXPEAK/.test(v.line)), '"vara" event: nothing');
});

scenario('safety', 'LEVELS OFF on a 6 s silence, {on:false}, an unload beacon, the last SSE client leaving; two tabs; no-LEVELS modem', async () => {
  await ensureMock();
  // 1. No keepalive after the first: off 6-8 s later.
  let m0 = mockLog.length;
  await levels(N3LO, { id: 'tab-a', on: true });
  const onAt = Date.now();
  await waitFor(() => levelsCmds(N3LO, m0).includes('LEVELS OFF'), 10000, 'LEVELS OFF after the silence');
  const secs = (Date.now() - onAt) / 1000;
  check(secs >= 5.8 && secs <= 8, `no keepalive: LEVELS OFF after ${secs.toFixed(1)} s`);
  check(levelsCmds(N3LO, m0).join('|') === 'LEVELS ON|LEVELS OFF', levelsCmds(N3LO, m0).join(' | '));
  // A keepalive after the timeout turns it on again (the dialog is still open).
  m0 = mockLog.length;
  let r = await levels(N3LO, { id: 'tab-a', on: true });
  check(r.json.on === true, `a late keepalive: on again ${JSON.stringify(r.json)}`);
  // 2. Two tabs: one leaving keeps it on.
  const kb = keepalive(N3LO, 'tab-b');
  const kaA = keepalive(N3LO, 'tab-a');
  await sleep(1000);
  await kaA.stop();
  r = await levels(N3LO, { id: 'tab-a', on: false });
  check(r.json.on === true, `tab-a closes, tab-b still open: on ${r.json.on}`);
  await sleep(3000);
  check(levelsCmds(N3LO, m0).join('|') === 'LEVELS ON', `still on: ${levelsCmds(N3LO, m0).join(' | ')}`);
  await kb.stop();
  // 3. The unload beacon: text/plain body, as navigator.sendBeacon sends a string.
  r = await api(N3LO, 'POST', '/api/levels', JSON.stringify({ id: 'tab-b', on: false }), { 'Content-Type': 'text/plain;charset=UTF-8' });
  check(r.status === 200 && r.json.on === false, `beacon -> ${r.status} ${JSON.stringify(r.json)}`);
  await waitFor(() => levelsCmds(N3LO, m0).length === 2, 2000, 'LEVELS OFF');
  check(levelsCmds(N3LO, m0).join('|') === 'LEVELS ON|LEVELS OFF', `beacon: ${levelsCmds(N3LO, m0).join(' | ')}`);
  // 4. The last SSE client goes (the page closed without a beacon).
  m0 = mockLog.length;
  const kc = keepalive(N3LO, 'tab-c');
  await sleep(500);
  await kc.stop();
  unwatch(N3LO);
  const goneAt = Date.now();
  await waitFor(() => levelsCmds(N3LO, m0).includes('LEVELS OFF'), 4000, 'LEVELS OFF with no SSE client');
  check(Date.now() - goneAt < 2000, `no SSE client left: LEVELS OFF after ${Date.now() - goneAt} ms`);
  await rewatch(N3LO);
  // ... but not while another SSE client is still there.
  m0 = mockLog.length;
  const extra = http.get({ host: '127.0.0.1', port: N3LO.http, path: '/api/events' });
  extra.on('error', () => {});
  await sleep(300);
  const kd = keepalive(N3LO, 'tab-d');
  await sleep(500);
  extra.destroy();
  await sleep(1500);
  check(levelsCmds(N3LO, m0).join('|') === 'LEVELS ON', `one of two SSE clients leaves: still on (${levelsCmds(N3LO, m0).join(' | ')})`);
  await kd.stop();
  await levels(N3LO, { id: 'tab-d', on: false });
  // 5. A modem without LEVELS: answered, nothing sent.
  m0 = mockLog.length;
  r = await levels(K3MID, { id: 'tab-x', on: true });
  check(r.status === 200 && r.json.available === false && r.json.on === false, `K3MID on -> ${r.status} ${JSON.stringify(r.json)}`);
  await sleep(500);
  check(!levelsCmds(K3MID, m0).length, 'K3MID: no LEVELS command');
  // 6. Bad requests.
  for (const body of [{ on: true }, { id: '', on: true }, { id: 'x'.repeat(65), on: true }, { id: 'tab-e', on: 'yes' }]) {
    r = await levels(N3LO, body);
    check(r.status === 400, `${JSON.stringify(body).slice(0, 40)} -> ${r.status}`);
  }
  r = await api(N3LO, 'POST', '/api/levels', 'not json');
  check(r.status === 400, `not JSON -> ${r.status}`);
  await sleep(300);
  check(!levelsCmds(N3LO, m0).length, 'bad requests: nothing sent');
});

// Something else takes over the station's modem command port: Ortoo's link drops
// and comes back once the intruder leaves.
async function kickModem(st) {
  const intruder = net.createConnection({ host: '127.0.0.1', port: st.port });
  intruder.on('error', () => {});
  await waitFor(() => st.state.vara !== 'online', 5000, `${st.call} to lose its modem link`);
  intruder.destroy();
  await waitFor(() => st.state.vara === 'online', 20000, `${st.call} back online`);
}

scenario('reconnect', 'modem link lost and back: LEVELS ON again after the probe if the dialog is open, nothing if not', async () => {
  await ensureMock();
  let m0 = mockLog.length;
  const ka = keepalive(N3LO, 'tab-r');
  try {
    await waitFor(() => levelsCmds(N3LO, m0).includes('LEVELS ON'), 3000, 'LEVELS ON');
    const r0 = mockLog.length;
    await kickModem(N3LO);
    await waitFor(() => levelsCmds(N3LO, r0).includes('LEVELS ON'), 5000, 'LEVELS ON after the reconnect');
    const c = cmdsOf(N3LO, r0);
    check(c.indexOf('LEVELS OFF') !== -1 && c.indexOf('LEVELS OFF') < c.indexOf('LEVELS ON') && levelsCmds(N3LO, r0).length === 2,
      `after the reconnect: probe, then LEVELS ON (${c.join(' | ')})`);
    const e0 = Date.now();
    await sleep(1000);
    check(eventsOf(N3LO, 'level', e0).length >= 2, 'level events again');
  } finally {
    await ka.stop();
  }
  await levels(N3LO, { id: 'tab-r', on: false });
  await sleep(500);
  m0 = mockLog.length;
  await kickModem(N3LO);
  await sleep(1500);
  check(levelsCmds(N3LO, m0).join('|') === 'LEVELS OFF', `dialog closed: only the probe after the reconnect (${levelsCmds(N3LO, m0).join(' | ')})`);
  // The modem goes away while the dialog is open: on {on:true} meanwhile, nothing is sent.
  const intruder = net.createConnection({ host: '127.0.0.1', port: N3LO.port });
  intruder.on('error', () => {});
  await waitFor(() => N3LO.state.vara !== 'online', 5000, 'N3LO offline');
  const r = await levels(N3LO, { id: 'tab-s', on: true });
  check(r.status === 200 && r.json.on === false && r.json.available === false, `modem offline: ${JSON.stringify(r.json)}`);
  const ks = keepalive(N3LO, 'tab-s');
  const r1 = mockLog.length;
  intruder.destroy();
  try {
    await waitFor(() => N3LO.state.vara === 'online', 20000, 'N3LO back online');
    await waitFor(() => levelsCmds(N3LO, r1).includes('LEVELS ON'), 5000, 'LEVELS ON once the modem is back');
    check(true, `opened while offline: ${levelsCmds(N3LO, r1).join(' | ')} once back`);
  } finally {
    await ks.stop();
    await levels(N3LO, { id: 'tab-s', on: false });
  }
});

// ============================================== VardeFM that never answers ==

const MUTE = { call: 'N0MUT', port: 9190, http: 3337 };

scenario('no-answer', 'a VardeFM that answers VERSION only: no levels, reply queue cleared once past 20 commands', async () => {
  const lines = [];
  const socks = [];
  const srv = net.createServer((sock) => {
    socks.push(sock);
    let buf = '';
    sock.setEncoding('latin1');
    sock.on('error', () => {});
    sock.on('data', (d) => {
      buf += d;
      let i;
      while ((i = buf.search(/[\r\n]/)) !== -1) {
        const l = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (!l) continue;
        lines.push(l);
        if (/^VERSION$/i.test(l)) sock.write('OK\rVERSION VardeFM 0.3.2-ortoo.2\r');
      }
    });
  }).listen(MUTE.port, '127.0.0.1');
  const dsrv = net.createServer((s) => { socks.push(s); s.on('error', () => {}); }).listen(MUTE.port + 1, '127.0.0.1');
  startOrtoo(MUTE);
  try {
    await waitFor(() => MUTE.state && MUTE.state.vara === 'online', 20000, 'N0MUT online');
    await waitFor(() => lines.includes('LEVELS OFF'), 3000, 'the probe');
    await sleep(500);
    check(MUTE.state.modem.caps.levels === false, `no answer to the probe: caps.levels ${MUTE.state.modem.caps.levels}`);
    const r = await levels(MUTE, { id: 'tab-m', on: true });
    check(r.json && r.json.available === false && !lines.includes('LEVELS ON'), `on -> ${JSON.stringify(r.json)}, no LEVELS ON`);
    // 5 commands at connect; each settings save sends MYCALL and LISTEN.
    for (let i = 0; i < 10; i++) await api(MUTE, 'POST', '/api/settings', { listen: true });
    await sleep(500);
    check(lines.length >= 25, `${lines.length} commands sent, none answered`);
    const n = (debugLog(MUTE).match(/^\[[^\]]*\] awaitReply: more than 20 commands without an answer.*cleared/gm) || []).length;
    check(n === 1, `debug: the reply queue cleared once (${n})`);
  } finally {
    await stopOrtoo(MUTE);
    socks.forEach((s) => s.destroy());
    srv.close();
    dsrv.close();
  }
});

// ============================================================ fake VARA FM ==

const VNEW = { call: 'V0ARA', name: 'V0ARA-now', port: 9140, http: 3335 };
const VOLD = { call: 'V0ARA', name: 'V0ARA-before', port: 9140, http: 3336 };

// server.js from before LEVELS, with the files it needs.
function baselineServer() {
  const git = (...a) => execFileSync('git', a, { cwd: REPO, encoding: 'utf8' }).trim();
  const first = git('log', '--format=%H', '--reverse', '-S', 'levelsProbe', '--', 'server.js').split('\n').filter(Boolean)[0];
  const rev = first ? `${first}~1` : 'HEAD';
  const sha = git('rev-parse', '--short', rev);
  const dir = path.join(workdir, `baseline-${sha}`);
  for (const f of git('ls-tree', '-r', '--name-only', rev).split('\n').filter(Boolean)) {
    if (!/^(server\.js|deliveries\.js|relay-store\.js|form-loader\.js|package\.json|settings\.default\.json|public\/|forms\/)/.test(f)) continue;
    const to = path.join(dir, f);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.writeFileSync(to, execFileSync('git', ['show', `${rev}:${f}`], { cwd: REPO }));
  }
  return { file: path.join(dir, 'server.js'), sha };
}

scenario('vara-same', 'VARA FM: the same command bytes and log lines as before LEVELS; no levels caps keys; /api/levels sends nothing', async () => {
  const base = baselineServer();
  out(`   baseline server.js from ${base.sha}`);
  const f = { lines: [], data: [], cmd: null, dataSock: null, calling: false };
  const socks = [];
  const srv = net.createServer((sock) => {
    socks.push(sock);
    f.cmd = sock;
    let buf = '';
    sock.setEncoding('latin1');
    sock.on('error', () => {});
    sock.on('data', (d) => {
      buf += d;
      let i;
      while ((i = buf.search(/[\r\n]/)) !== -1) {
        const l = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (!l) continue;
        f.lines.push(l);
        if (/^VERSION$/i.test(l)) { sock.write('VERSION VARA FM v4.4.0\r'); continue; }
        sock.write('OK\r');
        if (/^CONNECT /i.test(l)) f.calling = true;
        if (/^(DISCONNECT|ABORT)$/i.test(l)) sock.write('DISCONNECTED\r');
      }
    });
  }).listen(VNEW.port, '127.0.0.1');
  const dsrv = net.createServer((s) => { socks.push(s); f.dataSock = s; s.on('error', () => {}); s.on('data', (d) => f.data.push(Buffer.from(d))); }).listen(VNEW.port + 1, '127.0.0.1');
  const runOnce = async (st, serverJs) => {
    f.lines = []; f.data = []; f.calling = false;
    startOrtoo(st, serverJs);
    await waitFor(() => st.state && st.state.vara === 'online', 20000, `${st.name} online`);
    await sleep(1500);
    const answers = [];
    for (const body of [{ id: 'tab-v', on: true }, { id: 'tab-v', on: true }, { id: 'tab-v', on: false }]) {
      const r = await api(st, 'POST', '/api/levels', body);
      answers.push(`${r.status} ${JSON.stringify(r.json)}`);
      await sleep(300);
    }
    await api(st, 'POST', '/api/connect', { callsign: 'K1ABC' });
    await waitFor(() => f.calling, 3000, 'CONNECT');
    f.cmd.write('CONNECTED V0ARA K1ABC NARROW\r');
    await waitFor(() => st.state.session === 'connected', 3000, 'connected');
    await api(st, 'POST', '/api/send', { text: 'hello' });
    await sleep(500);
    await api(st, 'POST', '/api/disconnect', {});
    await waitFor(() => st.state.session === 'idle', 5000, 'idle');
    unwatch(st);
    await sleep(1000);
    const rec = {
      cmd: f.lines.slice(),
      data: Buffer.concat(f.data).toString('hex'),
      log: st.logs.filter((l) => l.kind !== 'sys' || !/KISS/.test(l.text)).map((l) => `${l.kind}: ${l.text}`),
      caps: st.state.modem.caps,
      answers,
    };
    await stopOrtoo(st);
    socks.forEach((s) => s.destroy());
    socks.length = 0;
    return rec;
  };
  try {
    const a = await runOnce(VOLD, base.file);
    const b = await runOnce(VNEW, SERVER_JS);
    for (const k of ['cmd', 'data', 'log']) {
      const same = JSON.stringify(a[k]) === JSON.stringify(b[k]);
      check(same, `${k}: ${same ? `identical (${a[k].length} ${Array.isArray(a[k]) ? 'entries' : 'chars'})` : `differ\n      before: ${JSON.stringify(a[k])}\n      now:    ${JSON.stringify(b[k])}`}`);
    }
    check(!('levels' in b.caps) && !('levelsProbe' in b.caps) && JSON.stringify(a.caps) === JSON.stringify(b.caps), `caps unchanged: ${JSON.stringify(b.caps)}`);
    check(b.answers.every((x) => x === '200 {"available":false,"on":false}'), `/api/levels on VARA FM: ${b.answers.join(' | ')}`);
  } finally {
    srv.close();
    dsrv.close();
  }
});

// ------------------------------------------------------------------- run --

(async () => {
  out(`workdir ${workdir}`);
  for (const sc of scenarios) {
    if (only && !only.includes(sc.name)) continue;
    out(`--- ${sc.name}: ${sc.title}`);
    checks = [];
    const s0 = Date.now();
    try {
      await sc.fn();
    } catch (err) {
      checks.push({ ok: false, what: `error: ${err.message}` });
      out(`   FAIL error: ${err.message}`);
    }
    results.push({ name: sc.name, title: sc.title, ok: checks.length > 0 && checks.every((c) => c.ok), secs: Math.round((Date.now() - s0) / 1000) });
  }
  finished = true;
  for (const st of procs) await stopOrtoo(st);
  if (mock) {
    fs.writeFileSync(path.join(workdir, 'mock-net.log'), `${mockLog.map((x) => x.l).join('\n')}\n`);
    mock.stop();
  }
  console.log('');
  for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name.padEnd(12)} ${r.title}  (${r.secs} s)`);
  const passed = results.filter((r) => r.ok).length;
  console.log(`\n${passed} passed, ${results.length - passed} failed (of ${results.length})${passed === results.length ? ' - ALL PASS' : ''}`);
  console.log(`logs: ${workdir}`);
  process.exit(passed === results.length ? 0 : 1);
})();
