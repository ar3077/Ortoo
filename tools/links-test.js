// links-test.js - LINK lines in the Comms Monitor (C:\temp\link-lines-proposal.txt section 4, with
// C:\temp\ortoo7-report.txt section 1: LINKED=YES in place of ACKS=CONNECTACK). The modem (VardeFM
// fork) sends one LINK line per connected-mode burst it decodes, other stations' sessions too, after
// LINKS ON; Ortoo makes one Comms Monitor line per call of it, updated in place, saying only what THIS
// station heard.
//
//   node tools/links-test.js [workdir] [--only name,name]
//
// One Ortoo N0LNK on a fake VardeFM (7740/7741, a KISS listener on 7749, HTTP 3631, CDP 9351) that
// answers LINKS ON with OK (or WRONG: wrongLinks, an older modem) and says the LINK lines the test
// gives it. bin\ortoo-modem.ps1 is a stub (tools\modem-stub.js) for Modem off. The repeat window is
// 1.5 s here (ORTOO_LINK_REPEAT_MS) and "no longer heard" comes after 4 s (ORTOO_LINK_GONE_MS).
//
//   caps        after detection LINKS ON is sent once; its OK: state.modem.caps.links true, the
//               Comms Monitor's filter offers "Calls"
//   via-call    the N3LO-8 example (one Via): "N3LO-7 calling N3LO-1 via N3LO-8", then "call heard 3
//               times · no repeat by N3LO-8 heard here" once the window passes; repeated by, answered,
//               linked (LINKED=YES), traffic, closing, disconnected: ONE line, its id kept; the S/N
//               column the last burst's; per station the S/N heard here, only for a burst whose
//               sender is known (HOP 0: the caller down / the called up; a repeat: BY)
//   direct      a direct session (the ortoo.7 sim lines): an answer alone is "answered", never
//               "linked"; Data without LINKED=YES is traffic, not linked; LINKED=YES is linked; the
//               sender of Data / Disc / DiscAck is never named
//   silence     nothing heard for a while: "no longer heard", never "disconnected" or "failed"; the
//               next call is a new line
//   unknown     CALLS=UNKNOWN: "session 4A (stations unknown)"; CALLS=UNDECODED: "a call (calls
//               not decoded)"; the same SID with other calls, or direct and routed: lines of their own
//   traffic     (0.1.9, R9) "traffic" only for Data with NCW > 0
//   own         a session with our own call (FROM, TO or a Via): no line
//   linked-own  (0.1.9, R6) while we are linked, a direct session with unknown stations: no line (it may
//               be ours); routed, undecoded and known calls still listed; (review N3) also not while
//               our link closes (the peer's DiscAck); while calling and after the link, listed again
//   bad         unreadable LINK lines: no line, no message; an unknown key: ignored
//   never       no line says a try number, "failed", "doesn't exist", "did not answer" or "is down"
//   wrong       an older modem (WRONG to LINKS ON): caps.links false, "Calls" not offered, LINK lines
//               ignored, LINKS ON not sent again on that connection; a new connection sends it again
//   modem-off   Modem off: the open line stays as it was (no "no longer heard" for a modem that is
//               off); Turn modem on sends LINKS ON again
//   page        the page: the CALL line updated in place (one element), kind CALL, the S/N column,
//               the per-station S/N on hover; the filter "Calls" shows only them; Copy copies them;
//               after a reload the latest text; none in the messages; none in the saved log file
//   help        Help's Comms Monitor entry: the Calls choice and the N3LO-8 example
//   shots       the Comms Monitor with calls, 1440x900 and 900x600, to C:\temp\links\ (or
//               ORTOO_SHOTS_DIR)

'use strict';

const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');
// (recording level, 0.1.9) Off for every Ortoo this test starts (a missing script: none): the Ortoo
// here names a real device (VB-Cable), and no test but scripts-test's rxlevel-real may touch one.
process.env.ORTOO_RXLEVEL_PS1 = path.join(os.tmpdir(), 'ortoo-no-rxlevel-script.ps1');
const http = require('http');
const { spawn } = require('child_process');
const { launchEdge } = require('./edge');
const { fakeVarde } = require('./fake-modems');

const REPO = path.join(__dirname, '..');
const CDP = 9351;
const HTTP = 3631;
const MODEM = 7740;
const KISS = 7749;
const CALL = 'N0LNK';
const REPEAT_MS = 1500;
const GONE_MS = 4000;
const args = process.argv.slice(2);
const onlyAt = args.indexOf('--only');
const only = onlyAt >= 0 ? String(args[onlyAt + 1] || '').split(',').filter(Boolean) : null;
const positional = args.filter((a, i) => !(onlyAt >= 0 && (i === onlyAt || i === onlyAt + 1)));
const workdir = path.resolve(positional[0] || fs.mkdtempSync(path.join(os.tmpdir(), 'ortoo-links-test-')));
fs.mkdirSync(workdir, { recursive: true });
const SHOTS = process.env.ORTOO_SHOTS_DIR || 'C:\\temp\\links';
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
const t0 = Date.now();
const out = (...p) => console.log(`[${String(((Date.now() - t0) / 1000).toFixed(1)).padStart(5)} s]`, ...p);
const J = JSON.stringify;

const results = [];
let checks;
const check = (ok, what) => { checks.push({ ok: !!ok, what }); out(`   ${ok ? 'ok  ' : 'FAIL'} ${what}`); return !!ok; };
async function scenario(name, title, fn) {
  if (only && !only.includes(name)) return;
  out(`--- ${name}: ${title}`);
  checks = [];
  try { await fn(); } catch (err) { check(false, `error: ${err.message}`); }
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

// ------------------------------------------------------------------ Edge --
let ws; let id = 0;
const pend = new Map();
function send(method, params = {}) {
  return new Promise((res) => {
    const i = ++id;
    pend.set(i, res);
    ws.send(JSON.stringify({ id: i, method, params }));
  });
}
async function evalIn(expr) {
  const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(`eval: ${JSON.stringify(r.exceptionDetails).slice(0, 300)}`);
  return r.result.value;
}

// ------------------------------------------------------------ the station --
const dataDir = path.join(workdir, 'data');
const filesDir = path.join(dataDir, 'files');
const settingsPath = path.join(dataDir, 'settings.json');
const fakeBin = path.join(workdir, 'fake-bin');
const NOOP = path.join(workdir, 'noop.js');
const MODEM_PS1 = path.join(fakeBin, 'ortoo-modem.ps1');
const STUB = path.join(REPO, 'tools', 'modem-stub.js');
const STUB_LOG = path.join(workdir, 'modem-stub-calls.jsonl');
const PLAN = path.join(workdir, 'modem-plan.json');
const VARA_FILE = path.join(workdir, 'vara-exe.txt');
const plan = (p) => fs.writeFileSync(PLAN, J(p));
function writeRun(ortooPid) {
  fs.writeFileSync(path.join(dataDir, 'run.json'), JSON.stringify({
    ortoo: { pid: ortooPid, started: new Date().toISOString(), exe: process.execPath },
    modem: { pid: process.pid, started: new Date().toISOString(), exe: 'vardefm.exe' },
    station: { mode: 'narrow', txDelay: 0.25 },
  }, null, 2));
}

let ortoo = null;
async function startOrtoo() {
  await stopOrtoo();
  const env = { ...process.env, ORTOO_SETTINGS: settingsPath, PORT: String(HTTP), ORTOO_STOP_CMD: NOOP, ORTOO_SETUP_CMD: NOOP,
    ORTOO_MODEM_CMD: STUB, ORTOO_MODEM_PS1: MODEM_PS1, ORTOO_MODEM_STUB_PLAN: PLAN, ORTOO_MODEM_STUB_LOG: STUB_LOG,
    ORTOO_VARA_EXE_FILE: VARA_FILE, ORTOO_STILL_BOX_CMD: NOOP,
    ORTOO_LINK_REPEAT_MS: String(REPEAT_MS), ORTOO_LINK_GONE_MS: String(GONE_MS) };
  const o = fs.openSync(path.join(dataDir, 'server.out'), 'a');
  ortoo = spawn(process.execPath, [path.join(REPO, 'server.js')], { env, stdio: ['ignore', o, o], windowsHide: true });
  fs.closeSync(o);
  writeRun(ortoo.pid);
  await waitFor(async () => { const s = (await (await fetch(`http://127.0.0.1:${HTTP}/api/state`)).json()).state; return s.vara === 'online' && s.modem && s.kiss === 'online'; }, 30000, 'Ortoo online on the fake modem and KISS');
  await navigate();
}
async function navigate() {
  await send('Page.navigate', { url: `http://127.0.0.1:${HTTP}/` });
  await waitFor(() => evalIn("typeof renderState === 'function' && serverUp === true && !!settings.callsign"), 20000, 'page');
  await sleep(500);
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
function request(method, p, body) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const h = data ? { 'Content-Length': data.length, 'Content-Type': 'application/json' } : {};
    const req = http.request({ host: '127.0.0.1', port: HTTP, path: p, method, headers: h }, (res) => {
      let b = '';
      res.on('data', (d) => { b += d; });
      res.on('end', () => { let json = null; try { json = JSON.parse(b); } catch { /* not JSON */ } resolve({ status: res.statusCode, body: b, json }); });
    });
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}
const stateOf = async () => (await request('GET', '/api/state')).json.state;
const offOf = async () => (await stateOf()).modemOff;
const monitorAll = async () => { const r = (await request('GET', '/api/monitor')).json; return Array.isArray(r) ? r : []; };
const monitorMax = async () => (await monitorAll()).reduce((m, e) => Math.max(m, e.id), 0);
// The CALL lines after id `after`.
const callsAfter = async (after) => (await monitorAll()).filter((e) => e.kind === 'CALL' && e.id > after);

let fv;
const link = (l) => fv.say(`LINK ${l}`);
const linksOnSent = (since) => fv.lines.filter((x) => x.at >= since && /^LINKS ON$/i.test(x.l)).length;
// The one CALL line after `after` whose text is `want` (or the lines seen, for the message).
async function lineIs(after, want, ms = 3000) {
  try {
    return await waitFor(async () => { const c = await callsAfter(after); return c.length === 1 && c[0].text === want ? c[0] : null; }, ms, want);
  } catch { return { missing: true, seen: await callsAfter(after) }; }
}
const sns = (e) => J((e.sns || []).map((s) => [s.call, s.db]));
const FORBIDDEN = /\btry\b|fail|doesn't exist|does not exist|did not (hear|answer)|didn't (hear|answer)|is down|is off\b/i;

async function ensureOn() {
  if (await offOf()) {
    plan({});
    await request('POST', '/api/modem', { on: true, anyway: true });
    await waitFor(async () => !(await offOf()), 8000, 'the modem on');
  }
  await waitFor(async () => (await stateOf()).vara === 'online', 15000, 'online');
}
async function shot(name, w, h) {
  await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false });
  await sleep(600);
  const r = await send('Page.captureScreenshot', { format: 'png' });
  fs.mkdirSync(SHOTS, { recursive: true });
  const f = path.join(SHOTS, `${name}-${w}x${h}.png`);
  fs.writeFileSync(f, Buffer.from(r.data, 'base64'));
  return f;
}
// The N3LO-8 example, step by step (the lines and the text after each).
const VIA_HEAD = 'N3LO-7 calling N3LO-1 via N3LO-8';
const VIA_STEPS = [
  ['CONNECTREQ 4A N3LO-8 0 SN 18.0 FROM=N3LO-7 TO=N3LO-1 DIR=DOWN SEEN=1', VIA_HEAD],
  ['CONNECTREQ 4A N3LO-8 0 SN 17.6 FROM=N3LO-7 TO=N3LO-1 DIR=DOWN SEEN=2', `${VIA_HEAD} · call heard 2 times`],
  ['CONNECTREQ 4A N3LO-8 0 SN 17.9 FROM=N3LO-7 TO=N3LO-1 DIR=DOWN SEEN=3', `${VIA_HEAD} · call heard 3 times`],
  [null, `${VIA_HEAD} · call heard 3 times · no repeat by N3LO-8 heard here`],
  ['CONNECTREQ 4A N3LO-8 1 SN 9.5 FROM=N3LO-7 TO=N3LO-1 DIR=DOWN BY=N3LO-8 SEEN=3', `${VIA_HEAD} · call heard 3 times · repeated by N3LO-8`],
  ['CONNECTACK 4A N3LO-8 0 SN 4.1 FROM=N3LO-7 TO=N3LO-1 DIR=UP', `${VIA_HEAD} · call heard 3 times · repeated by N3LO-8 · N3LO-1 answered`],
  ['CONNECTACK 4A N3LO-8 1 SN 9.7 FROM=N3LO-7 TO=N3LO-1 DIR=UP BY=N3LO-8', `${VIA_HEAD} · call heard 3 times · repeated by N3LO-8 · N3LO-1 answered`],
  ['DATA 4A N3LO-8 0 SN 18.1 FROM=N3LO-7 TO=N3LO-1 DIR=DOWN NCW=3 LEVEL=1 LINKED=YES', `${VIA_HEAD} · call heard 3 times · repeated by N3LO-8 · linked · traffic`],
  ['DISC 4A N3LO-8 0 SN 17.0 FROM=N3LO-7 TO=N3LO-1 DIR=DOWN LINKED=YES', `${VIA_HEAD} · call heard 3 times · repeated by N3LO-8 · linked · traffic · closing`],
  ['DISCACK 4A N3LO-8 1 SN 9.0 FROM=N3LO-7 TO=N3LO-1 DIR=UP BY=N3LO-8 LINKED=YES', `${VIA_HEAD} · call heard 3 times · repeated by N3LO-8 · linked · traffic · disconnected`],
];

let edge; let kiss;
const kissSocks = new Set();
const allTexts = [];
(async () => {
  out(`workdir ${workdir}`);
  try {
    fs.mkdirSync(filesDir, { recursive: true });
    fs.mkdirSync(fakeBin, { recursive: true });
    fs.writeFileSync(MODEM_PS1, '# stands in for bin\\ortoo-modem.ps1: never run (ORTOO_MODEM_CMD is a stub)\r\n');
    fs.writeFileSync(NOOP, "'use strict';\n// runs nothing (Stop, Station Setup and the still running box for links-test)\n");
    fs.writeFileSync(VARA_FILE, 'no-such-varafm.exe');
    plan({});
    fs.writeFileSync(settingsPath, JSON.stringify({
      callsign: CALL, varaHost: '127.0.0.1', varaCmdPort: MODEM, varaDataPort: MODEM + 1,
      httpPort: HTTP, listen: true, modem: 'auto', saveLog: true, downloadDir: filesDir,
      kissHost: '127.0.0.1', kissPort: KISS, checkUpdates: false, stillRunningBox: false, showMonitor: true,
    }, null, 2));
    fs.writeFileSync(path.join(dataDir, 'station.json'), JSON.stringify({ version: 1, audioIn: 'CABLE Output (VB-Audio Virtual Cable)', audioOut: 'CABLE Input (VB-Audio Virtual Cable)', ptt: 'rts:COM5', txDelay: 0.25, mode: 'narrow', cmdPort: MODEM, kissPort: KISS, extraArgs: [] }, null, 2));
    fv = fakeVarde(MODEM, { goBox: false });
    kiss = net.createServer((sock) => { kissSocks.add(sock); sock.on('error', () => {}); sock.on('close', () => kissSocks.delete(sock)); }).listen(KISS, '127.0.0.1');
    edge = launchEdge({ cdp: CDP, profile: path.join(workdir, 'edge') });
    await waitFor(async () => {
      const p = (await (await fetch(`http://127.0.0.1:${CDP}/json/list`)).json()).find((t) => t.type === 'page');
      if (!p) return false;
      ws = new WebSocket(p.webSocketDebuggerUrl);
      await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
      return true;
    }, 20000, 'Edge');
    ws.onmessage = (e) => {
      const m = JSON.parse(e.data);
      if (m.id && pend.has(m.id)) { pend.get(m.id)(m.result || { exceptionDetails: m.error }); pend.delete(m.id); }
    };
    await send('Page.enable');
    await send('Runtime.enable');
    await send('Emulation.setDeviceMetricsOverride', { width: 1100, height: 760, deviceScaleFactor: 1, mobile: false });
    const startAt = Date.now();
    await startOrtoo();

    await scenario('caps', 'after detection: LINKS ON sent once; its OK: caps.links, the filter offers "Calls"', async () => {
      const n = await waitFor(() => linksOnSent(startAt), 5000, 'LINKS ON').catch(() => 0);
      check(n === 1, `LINKS ON sent once after detection (${n})`);
      const caps = await waitFor(async () => { const s = await stateOf(); return s.modem && s.modem.caps.links === true ? s.modem.caps : null; }, 5000, 'caps.links').catch(async () => (await stateOf()).modem);
      check(caps && caps.links === true, `state.modem.caps.links true (${J(caps)})`);
      const opt = await waitFor(() => evalIn("(() => { const o = document.querySelector('#mon-filter option[value=\"CALL\"]'); return o && !o.hidden && !o.disabled ? o.textContent : null; })()"), 5000, 'the Calls choice').catch(() => null);
      check(opt === 'Calls', `the filter offers "Calls" (${J(opt)})`);
    });

    await scenario('via-call', 'the N3LO-8 example: one line, updated in place from calling to disconnected; S/N per station only where the sender is known', async () => {
      const after = await monitorMax();
      let firstId = null;
      for (const [l, want] of VIA_STEPS) {
        if (l) link(l);
        const e = await lineIs(after, want, l ? 3000 : REPEAT_MS + 3000);
        check(!e.missing && (firstId === null || e.id === firstId), `${l ? `"${l.split(' SN ')[0]}"` : 'the window passes'}: "${want}"${e.missing ? ` (seen ${J(e.seen.map((x) => [x.id, x.text]))})` : ''}`);
        if (!e.missing && firstId === null) firstId = e.id;
        if (!e.missing) allTexts.push(e.text);
      }
      const e = (await callsAfter(after))[0] || {};
      check(e.db === 9 && e.kind === 'CALL', `the S/N column: the last burst's, 9.0 (${e.db}, ${e.kind})`);
      // Disconnected stays so: never "no longer heard" after it.
      await new Promise((r) => { setTimeout(r, GONE_MS + 1000); });
      const late = (await callsAfter(after))[0] || {};
      check(late.text === VIA_STEPS[VIA_STEPS.length - 1][1], `${(GONE_MS + 1000) / 1000} s after the DiscAck: still "...disconnected", nothing added (${J(late.text)})`);
      check(sns(e) === J([['N3LO-7', 17], ['N3LO-8', 9], ['N3LO-1', 4.1]]), `S/N heard here per station: N3LO-7 17.0 (its Disc), N3LO-8 9.0 (its DiscAck repeat), N3LO-1 4.1 (its ConnectAck) (${sns(e)})`);
      check(e.sid === '4A', `the session id kept (${J(e.sid)})`);
      // Repeats a window too soon: the 2-times step needed no window.
      check(!(await callsAfter(after)).some((x) => /no repeat/.test(x.text) && /disconnected/.test(x.text)), 'no "no repeat" once a repeat was heard');
    });

    await scenario('direct', 'a direct session: an answer alone is "answered", not "linked"; Data without LINKED=YES is traffic; the sender of Data / Disc / DiscAck never named', async () => {
      const after = await monitorMax();
      const H = 'LA1AAA calling LA2BBB-1';
      const steps = [
        ['CONNECTREQ FC DIRECT 0 SN 21.5 FROM=LA1AAA TO=LA2BBB-1 SEEN=1', H],
        ['CONNECTACK FC DIRECT 0 SN 21.1 FROM=LA1AAA TO=LA2BBB-1', `${H} · LA2BBB-1 answered`],
        ['DATA FC DIRECT 0 SN 24.0 FROM=LA1AAA TO=LA2BBB-1 NCW=2 LEVEL=6', `${H} · LA2BBB-1 answered · traffic`],
        ['DATA FC DIRECT 0 SN 23.8 FROM=LA1AAA TO=LA2BBB-1 NCW=3 LEVEL=6 LINKED=YES', `${H} · linked · traffic`],
        ['DISC FC DIRECT 0 SN 22.1 FROM=LA1AAA TO=LA2BBB-1 LINKED=YES', `${H} · linked · traffic · closing`],
        ['DISCACK FC DIRECT 0 SN 20.2 FROM=LA1AAA TO=LA2BBB-1 LINKED=YES', `${H} · linked · traffic · disconnected`],
      ];
      for (const [l, want] of steps) {
        link(l);
        const e = await lineIs(after, want);
        check(!e.missing, `"${l.split(' SN ')[0]}": "${want}"${e.missing ? ` (seen ${J(e.seen.map((x) => x.text))})` : ''}`);
        if (!e.missing) allTexts.push(e.text);
      }
      const e = (await callsAfter(after))[0] || {};
      check(e.db === 20.2, `the S/N column: the DiscAck's, 20.2 (${e.db})`);
      check(sns(e) === J([['LA1AAA', 21.5], ['LA2BBB-1', 21.1]]), `per station only the ConnectReq's and the ConnectAck's: Data / Disc / DiscAck have no known sender on a direct session (${sns(e)})`);
      // A new call on the same id after the DiscAck: a line of its own, the old one as it was.
      link('CONNECTREQ FC DIRECT 0 SN 21.0 FROM=LA1AAA TO=LA2BBB-1 SEEN=1');
      const two = await waitFor(async () => { const l = await callsAfter(after); return l.length === 2 ? l : null; }, 3000, 'a new line').catch(async () => callsAfter(after));
      check(two.length === 2 && two[0].text === `${H} · linked · traffic · disconnected` && two[1].text === H, `a new call after the DiscAck: a new line (${J(two.map((x) => x.text))})`);
    });

    await scenario('silence', `nothing heard for ${GONE_MS / 1000} s: "no longer heard" (never disconnected or failed); the next call is a new line`, async () => {
      const after = await monitorMax();
      link('CONNECTREQ 3C DIRECT 0 SN 12.4 FROM=K1AAA TO=K1BBB SEEN=1');
      const a = await lineIs(after, 'K1AAA calling K1BBB');
      check(!a.missing, `"K1AAA calling K1BBB"${a.missing ? ` (${J(a.seen)})` : ''}`);
      link('CONNECTREQ 3C DIRECT 0 SN 12.1 FROM=K1AAA TO=K1BBB SEEN=5');
      const b = await lineIs(after, 'K1AAA calling K1BBB · call heard 5 times · no longer heard', GONE_MS + 3000);
      check(!b.missing && b.id === a.id, `after ${GONE_MS / 1000} s: "K1AAA calling K1BBB · call heard 5 times · no longer heard"${b.missing ? ` (${J(b.seen.map((x) => x.text))})` : ''}`);
      if (!b.missing) allTexts.push(b.text);
      link('CONNECTREQ 3C DIRECT 0 SN 12.0 FROM=K1AAA TO=K1BBB SEEN=1');
      const c = await waitFor(async () => { const l = await callsAfter(after); return l.length === 2 ? l : null; }, 3000, 'a new line').catch(async () => callsAfter(after));
      check(c.length === 2 && c[0].text === 'K1AAA calling K1BBB · call heard 5 times · no longer heard' && c[1].text === 'K1AAA calling K1BBB', `the next call: a new line, the old one as it was (${J(c.map((x) => x.text))})`);
    });

    await scenario('unknown', 'CALLS=UNKNOWN: "session 4A (stations unknown)"; CALLS=UNDECODED: "a call (calls not decoded)"; other calls or another class with the same SID: lines of their own', async () => {
      const after = await monitorMax();
      link('DATA 4B DIRECT 0 SN 12.0 CALLS=UNKNOWN NCW=2 LEVEL=3');
      link('CONNECTREQ 4B DIRECT 0 SN 3.1 CALLS=UNDECODED');
      link('CONNECTREQ 4B DIRECT 0 SN 15.0 FROM=W1XXX TO=W2YYY SEEN=1');
      link('DATA 4B ROUTED 1 SN 8.0 CALLS=UNKNOWN DIR=UP NCW=0 LEVEL=0');
      link('DATA 4B DIRECT 0 SN 11.0 CALLS=UNKNOWN NCW=1 LEVEL=3');
      const l = await waitFor(async () => { const c = await callsAfter(after); return c.length >= 4 && c[0].db === 11 ? c : null; }, 3000, 'four lines').catch(async () => callsAfter(after));
      const t = l.map((x) => x.text);
      check(J(t) === J(['session 4B (stations unknown) · traffic', 'a call (calls not decoded)', 'W1XXX calling W2YYY', 'session 4B (stations unknown)']), `four lines: direct unknown, undecoded, the known call, routed unknown (its Data NCW=0: no traffic) (${J(t)})`);
      check(l[0] && l[0].db === 11 && sns(l[0]) === '[]', `the second direct unknown burst updates the first line (S/N 11.0), no station named (${l[0] && l[0].db}, ${l[0] && sns(l[0])})`);
      allTexts.push(...t);
    });

    await scenario('traffic', '(0.1.9, R9) "traffic" only for Data with NCW > 0: not for NCW=0 or a Data without NCW', async () => {
      const after = await monitorMax();
      link('DATA 4C DIRECT 0 SN 6.0 FROM=K4AAA TO=K4BBB NCW=0 LEVEL=0');
      const a = await lineIs(after, 'K4AAA calling K4BBB');
      check(!a.missing, `Data NCW=0: "K4AAA calling K4BBB", no traffic${a.missing ? ` (${J(a.seen.map((x) => x.text))})` : ''}`);
      link('DATA 4C DIRECT 0 SN 6.1 FROM=K4AAA TO=K4BBB LEVEL=0');
      await sleep(800);
      const b = await lineIs(after, 'K4AAA calling K4BBB');
      check(!b.missing && b.db === 6.1, `a Data without NCW: still no traffic (S/N 6.1)${b.missing ? ` (${J(b.seen.map((x) => x.text))})` : ''}`);
      link('DATA 4C DIRECT 0 SN 6.2 FROM=K4AAA TO=K4BBB NCW=1 LEVEL=0');
      const c = await lineIs(after, 'K4AAA calling K4BBB · traffic');
      check(!c.missing && c.id === a.id, `Data NCW=1: "· traffic"${c.missing ? ` (${J(c.seen.map((x) => x.text))})` : ''}`);
      if (!c.missing) allTexts.push(c.text);
    });

    await scenario('own', 'a session with our own call (FROM or TO): no line', async () => {
      const after = await monitorMax();
      link(`CONNECTREQ 11 DIRECT 0 SN 20.0 FROM=${CALL} TO=K1XYZ SEEN=1`);
      link(`CONNECTACK 11 DIRECT 0 SN 20.0 FROM=${CALL} TO=K1XYZ`);
      link(`CONNECTREQ 12 N3LO-8 0 SN 20.0 FROM=K1XYZ TO=${CALL} DIR=DOWN SEEN=1`);
      // (review R3) our call as a Via (we repeat it, or are asked to): ours too.
      link(`CONNECTREQ 14 ${CALL} 0 SN 20.0 FROM=K1XYZ TO=K1QQQ DIR=DOWN SEEN=1`);
      link(`CONNECTREQ 15 N3LO-8,${CALL} 1 SN 20.0 FROM=K1XYZ TO=K1QQQ DIR=DOWN BY=N3LO-8 SEEN=1`);
      link('CONNECTREQ 13 DIRECT 0 SN 20.0 FROM=K1XYZ TO=K1ZZZ SEEN=1'); // a marker: this one is listed
      const l = await waitFor(async () => { const c = await callsAfter(after); return c.length ? c : null; }, 3000, 'the marker').catch(async () => callsAfter(after));
      check(J(l.map((x) => x.text)) === J(['K1XYZ calling K1ZZZ']), `only the marker, none with ${CALL} (FROM, TO or a Via) (${J(l.map((x) => x.text))})`);
    });

    await scenario('linked-own', '(0.1.9, R6) while our station is linked: a direct session with unknown stations is not listed (it may be ours); routed, undecoded and known calls still are; after the link, listed again', async () => {
      const after = await monitorMax();
      fv.connected(CALL, 'K1PER');
      await waitFor(async () => (await stateOf()).session === 'connected', 5000, 'linked');
      try {
        link('DATA 4D DIRECT 0 SN 12.0 CALLS=UNKNOWN NCW=2 LEVEL=3');
        link('DISCACK 4D DIRECT 0 SN 12.0 CALLS=UNKNOWN');
        link('DATA 4E ROUTED 1 SN 8.0 CALLS=UNKNOWN DIR=UP NCW=2 LEVEL=0');
        link('CONNECTREQ 4F DIRECT 0 SN 3.1 CALLS=UNDECODED');
        link('CONNECTREQ 50 DIRECT 0 SN 9.0 FROM=K9AAA TO=K9BBB SEEN=1'); // the last: a marker
        const l = await waitFor(async () => { const c = await callsAfter(after); return c.length >= 3 ? c : null; }, 3000, 'the lines').catch(async () => callsAfter(after));
        check(J(l.map((x) => x.text)) === J(['session 4E (stations unknown) · traffic', 'a call (calls not decoded)', 'K9AAA calling K9BBB']),
          `linked: no direct "stations unknown" line; routed, undecoded and known calls listed (${J(l.map((x) => x.text))})`);
        // (review N3) Our Disconnect: the peer's DiscAck (stations unknown) while the link closes.
        fv.answerDisconnect = false;
        const after0 = await monitorMax();
        const dr = await request('POST', '/api/disconnect', {});
        await waitFor(async () => (await stateOf()).session === 'disconnecting', 5000, 'closing').catch(() => null);
        const closing = (await stateOf()).session;
        link('DISCACK 4D DIRECT 0 SN 12.0 CALLS=UNKNOWN');
        link('CONNECTREQ 51 DIRECT 0 SN 9.0 FROM=K9CCC TO=K9DDD SEEN=1'); // the last: a marker
        const d = await waitFor(async () => { const c = await callsAfter(after0); return c.some((x) => x.text === 'K9CCC calling K9DDD') ? c : null; }, 3000, 'the marker').catch(async () => callsAfter(after0));
        check(dr.status === 200 && closing === 'disconnecting' && J(d.map((x) => x.text)) === J(['K9CCC calling K9DDD']),
          `while our link closes (${closing}): no direct "stations unknown" line (${J(d.map((x) => x.text))})`);
      } finally {
        fv.answerDisconnect = true;
        fv.down();
      }
      await waitFor(async () => (await stateOf()).session === 'idle', 8000, 'the link over');
      // Only while linked: not while we are calling (no session of ours yet).
      const after1 = await monitorMax();
      const cr = await request('POST', '/api/connect', { callsign: 'K1PER' });
      await waitFor(async () => (await stateOf()).session === 'connecting', 5000, 'calling').catch(() => null);
      const calling = (await stateOf()).session;
      link('DATA 4C DIRECT 0 SN 12.0 CALLS=UNKNOWN NCW=2 LEVEL=3');
      const k = await lineIs(after1, 'session 4C (stations unknown) · traffic');
      check(cr.status === 200 && calling === 'connecting' && !k.missing, `while we are calling (${calling}): a direct "stations unknown" session listed${k.missing ? ` (${J(k.seen.map((x) => x.text))})` : ''}`);
      await request('POST', '/api/disconnect', {});
      await waitFor(async () => (await stateOf()).session === 'idle', 8000, 'the call cancelled').catch(() => null);
      const after2 = await monitorMax();
      link('DATA 4D DIRECT 0 SN 12.0 CALLS=UNKNOWN NCW=2 LEVEL=3');
      const m = await lineIs(after2, 'session 4D (stations unknown) · traffic');
      check(!m.missing, `the link over: a direct "stations unknown" session listed again${m.missing ? ` (${J(m.seen.map((x) => x.text))})` : ''}`);
    });

    await scenario('bad', 'unreadable LINK lines: no line, no message; an unknown key ignored', async () => {
      const after = await monitorMax();
      const logs0 = (await request('GET', '/api/state')).json.log || [];
      for (const l of ['CONNECTREQ ZZ DIRECT 0 SN 1.0 FROM=A1A TO=B1B SEEN=1', 'HELLO 4A DIRECT 0 SN 1.0', 'DATA 4A DIRECT 5 SN 1.0', 'DATA 4A DIRECT 0 SN x', 'DATA 4A DIRECT 0', '',
        'CONNECTREQ 5D DIRECT 0 SN 7.0 FROM=ABCDEFGHIJK TO=K5BBB SEEN=1']) link(l); // (review R4) 11 characters: more than the modem allows
      link('CONNECTREQ 5E DIRECT 0 SN 7.0 FROM=K5AAA TO=K5BBB SEEN=1 FUTURE=1');
      // (review R4) calls as the modem allows them: 1-10 of A-Z, 0-9 and "-" (a 7-character base, a letter SSID)
      link('CONNECTREQ 5F DIRECT 0 SN 7.0 FROM=AB1CDEFG TO=K5BBB-15 SEEN=1');
      link('CONNECTREQ 60 DIRECT 0 SN 7.0 FROM=K5CCC-B TO=K5DDD SEEN=1');
      const l = await waitFor(async () => { const c = await callsAfter(after); return c.length >= 3 ? c : null; }, 3000, 'the good lines').catch(async () => callsAfter(after));
      check(J(l.map((x) => x.text)) === J(['K5AAA calling K5BBB', 'AB1CDEFG calling K5BBB-15', 'K5CCC-B calling K5DDD']), `only the good lines, an unknown key ignored, the modem's call formats read (${J(l.map((x) => x.text))})`);
      const logs1 = (await request('GET', '/api/state')).json.log || [];
      const news = logs1.slice(logs0.length).map((x) => x.text).filter((x) => /LINK/.test(x));
      check(news.length === 0, `no message about them (${J(news)})`);
    });

    await scenario('never', 'no line says a try number, "failed", "doesn\'t exist", "did not answer" or "is down"', async () => {
      const all = (await monitorAll()).filter((e) => e.kind === 'CALL').map((e) => e.text);
      const bad = [...all, ...allTexts].filter((t) => FORBIDDEN.test(t));
      check(all.length >= 8 && bad.length === 0, `${all.length} CALL lines, none says it (${J(bad)})`);
    });

    await scenario('page', 'the page: the CALL line updated in place, its S/N per station on hover; "Calls" shows only them; Copy; after a reload the latest; none in the messages or the log file', async () => {
      await request('POST', '/api/settings', { showMonitor: true });
      await waitFor(() => evalIn("!document.getElementById('monitor').hidden"), 5000, 'the monitor shown');
      const after = await monitorMax();
      const domCalls = "[...document.querySelectorAll('#mon-list .mon-line[data-kind=\"CALL\"]')].map((e) => ({ id: e.dataset.id, kind: e.querySelector('.mon-kind').textContent, snr: e.querySelector('.mon-snr').textContent.trim(), text: e.querySelector('.mon-text').textContent, title: e.title }))";
      link(VIA_STEPS[0][0]);
      const first = await waitFor(async () => { const d = await evalIn(domCalls); const x = d.filter((e) => Number(e.id) > after); return x.length === 1 ? x[0] : null; }, 3000, 'the line on the page').catch(() => null);
      check(first && first.kind === 'CALL' && first.text === VIA_HEAD && first.snr === '18.0 dB', `a CALL line: "${first && first.text}", ${first && first.snr}`);
      for (const [l] of VIA_STEPS.slice(1)) if (l) link(l);
      const want = VIA_STEPS[VIA_STEPS.length - 1][1];
      const last = await waitFor(async () => { const d = (await evalIn(domCalls)).filter((e) => Number(e.id) > after); return d.length === 1 && d[0].text === want ? d[0] : null; }, 5000, 'the line updated').catch(async () => (await evalIn(domCalls)).filter((e) => Number(e.id) > after));
      check(last && last.id === (first && first.id) && last.text === want, `the same element, updated: "${last && last.text}"`);
      check(last && last.snr === '9.0 dB', `the S/N column: the last burst's (${last && last.snr})`);
      check(last && last.title === 'Heard here: N3LO-7 17.0 dB, N3LO-8 9.0 dB, N3LO-1 4.1 dB', `on hover: "${last && last.title}"`);
      // The filter.
      const shownKinds = await evalIn(`(() => { const f = document.getElementById('mon-filter'); f.value = 'CALL'; f.dispatchEvent(new Event('change'));
        return [...document.querySelectorAll('#mon-list .mon-line')].filter((e) => !e.hidden).map((e) => e.dataset.kind); })()`);
      check(shownKinds.length > 0 && shownKinds.every((k) => k === 'CALL'), `"Calls": only CALL lines (${shownKinds.length}: ${J([...new Set(shownKinds)])})`);
      const copied = await evalIn(`(() => { Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: (t) => { window.__copied = t; return Promise.resolve(); } } });
        document.getElementById('mon-copy').click(); return new Promise((res) => setTimeout(() => res(window.__copied), 200)); })()`);
      const cl = String(copied || '').split('\n');
      check(cl.length === shownKinds.length && cl.some((x) => /CALL +9\.0 dB +N3LO-7 calling N3LO-1 via N3LO-8 · call heard 3 times · repeated by N3LO-8 · linked · traffic · disconnected$/.test(x)), `Copy: the lines shown, with the latest text (${cl.length} lines; ${J(cl.slice(-1))})`);
      await evalIn("(() => { const f = document.getElementById('mon-filter'); f.value = 'all'; f.dispatchEvent(new Event('change')); return true; })()");
      // A reload: the latest text.
      await navigate();
      const re = await waitFor(async () => { const d = (await evalIn(domCalls)).filter((e) => e.id === (first && first.id)); return d.length === 1 ? d[0] : null; }, 5000, 'the line after a reload').catch(() => null);
      check(re && re.text === want && re.title === last.title, `after a reload: "${re && re.text}"`);
      // Never in the messages or the log file.
      const screen = await evalIn("document.getElementById('screen').textContent");
      check(!/calling|LINK |stations unknown/.test(screen), 'none in the messages');
      const logDir = path.join(filesDir, 'Logs');
      const logText = fs.existsSync(logDir) ? fs.readdirSync(logDir).map((f) => fs.readFileSync(path.join(logDir, f), 'utf8')).join('\n') : '';
      check(logText.length > 0 && !/calling|LINK |stations unknown/.test(logText), `none in the saved log file (${logText.length} chars in ${logDir})`);
    });

    await scenario('cap', '(review R5) a call still heard after its line fell out of the last 500: its line comes back at the end (new id), on the page too', async () => {
      const after = await monitorMax();
      link('CONNECTREQ 01 DIRECT 0 SN 10.0 FROM=K7OLD TO=K7NEW SEEN=1');
      const a = await lineIs(after, 'K7OLD calling K7NEW');
      check(!a.missing, '"K7OLD calling K7NEW"');
      for (let i = 0; i < 505; i++) link(`CONNECTREQ ${(i % 256).toString(16).toUpperCase().padStart(2, '0')} DIRECT 0 SN 5.0 FROM=K8A${i < 256 ? 'A' : 'B'} TO=K8B${(i % 26 + 10).toString(36).toUpperCase()} SEEN=1`);
      await waitFor(async () => !(await monitorAll()).some((e) => e.id === a.id), 5000, 'the line gone').catch(() => null);
      check(!(await monitorAll()).some((e) => e.id === a.id), 'its line fell out of the last 500');
      link('CONNECTACK 01 DIRECT 0 SN 11.0 FROM=K7OLD TO=K7NEW');
      const b = await waitFor(async () => { const all = await monitorAll(); const x = all[all.length - 1]; return x && x.text === 'K7OLD calling K7NEW · K7NEW answered' ? x : null; }, 3000, 'back at the end').catch(() => null);
      check(b && b.id > a.id && b.db === 11, `back at the end, a new id (${J(b && [b.id, b.text])})`);
      const dom = await waitFor(() => evalIn("(() => { const e = document.querySelector('#mon-list .mon-line:last-child .mon-text'); return e && /K7OLD calling K7NEW · K7NEW answered/.test(e.textContent) ? e.textContent : null; })()"), 3000, 'on the page').catch(() => null);
      check(!!dom, `the page: the last line (${J(dom)})`);
    });

    await scenario('wrong', 'an older modem (WRONG to LINKS ON): caps.links false, no "Calls", LINK lines ignored, not asked again; a new connection asks again', async () => {
      try {
        fv.wrongLinks = true;
        let at = Date.now();
        fv.sock.destroy();
        await waitFor(async () => { const s = await stateOf(); return s.vara === 'online' && s.modem && linksOnSent(at) >= 1; }, 20000, 'reconnected');
        const caps = await waitFor(async () => { const s = await stateOf(); return s.modem && s.modem.caps.links === false ? s.modem.caps : null; }, 5000, 'caps.links false').catch(async () => (await stateOf()).modem);
        check(caps && caps.links === false, `WRONG: caps.links false (${J(caps && caps.links)})`);
        const opt = await waitFor(() => evalIn("(() => { const o = document.querySelector('#mon-filter option[value=\"CALL\"]'); return !o || o.hidden ? 'hidden' : null; })()"), 5000, 'Calls hidden').catch(() => 'shown');
        check(opt === 'hidden', `"Calls" not offered (${opt})`);
        const after = await monitorMax();
        link('CONNECTREQ 21 DIRECT 0 SN 9.0 FROM=K2AAA TO=K2BBB SEEN=1');
        await sleep(1500);
        check((await callsAfter(after)).length === 0, 'a LINK line from it: ignored');
        check(linksOnSent(at) === 1, `LINKS ON not sent again on that connection (${linksOnSent(at)})`);
        fv.wrongLinks = false;
        at = Date.now();
        fv.sock.destroy();
        await waitFor(async () => { const s = await stateOf(); return s.vara === 'online' && s.modem && s.modem.caps.links === true; }, 20000, 'caps.links again').catch(() => null);
        check(linksOnSent(at) === 1 && (await stateOf()).modem.caps.links === true, `a new connection: LINKS ON again, its OK: caps.links true (${linksOnSent(at)})`);
      } finally {
        fv.wrongLinks = false;
      }
    });

    await scenario('modem-off', 'Modem off: the open line stays as it was (no "no longer heard" while the modem is off); Turn modem on sends LINKS ON again', async () => {
      try {
        await ensureOn();
        const after = await monitorMax();
        link('CONNECTREQ 6D DIRECT 0 SN 14.0 FROM=K6AAA TO=K6BBB SEEN=1');
        const a = await lineIs(after, 'K6AAA calling K6BBB');
        check(!a.missing, '"K6AAA calling K6BBB"');
        plan({});
        await request('POST', '/api/modem', { on: false });
        await waitFor(async () => { const m = await offOf(); return m && m.phase === 'off'; }, 8000, 'the modem off');
        await sleep(GONE_MS + 1500);
        const b = await callsAfter(after);
        check(b.length === 1 && b[0].text === 'K6AAA calling K6BBB', `after ${(GONE_MS + 1500) / 1000} s off: as it was (${J(b.map((x) => x.text))})`);
        const at = Date.now();
        await ensureOn();
        const n = await waitFor(() => linksOnSent(at), 8000, 'LINKS ON').catch(() => 0);
        check(n === 1, `Turn modem on: LINKS ON sent again (${n})`);
        link('CONNECTREQ 6D DIRECT 0 SN 14.0 FROM=K6AAA TO=K6BBB SEEN=1');
        const c = await waitFor(async () => { const l = await callsAfter(after); return l.length === 2 ? l : null; }, 3000, 'a new line').catch(async () => callsAfter(after));
        check(c.length === 2 && c[1].text === 'K6AAA calling K6BBB', `the call heard after it: a new line (${J(c.map((x) => x.text))})`);
      } finally {
        plan({});
        await ensureOn();
      }
    });

    await scenario('help', 'Help\'s Comms Monitor entry: the Calls choice, what a CALL line says, the N3LO-8 example', async () => {
      const dd = await evalIn("(() => { const dt = [...document.querySelectorAll('#dlg-help dt')].find((d) => d.textContent.trim() === 'Comms Monitor'); return dt ? dt.nextElementSibling.textContent.replace(/\\s+/g, ' ') : null; })()");
      check(dd && /\bCalls\b/.test(dd), `the entry names the choice "Calls" (${dd ? dd.length : 0} chars)`);
      for (const want of ['CALL', 'N3LO-7 calling N3LO-1 via N3LO-8 · call heard 3 times · no repeat by N3LO-8 heard here', 'only what your station heard',
        'session 4A (stations unknown)', 'not in the messages', 'Calls with your own call sign are not listed']) {
        check(dd && dd.includes(want), `says "${want}"`);
      }
    });

    await scenario('shots', `the Comms Monitor with calls, 1440x900 and 900x600, to ${SHOTS}`, async () => {
      await request('POST', '/api/settings', { showMonitor: true, monitorHeightPct: 45 }); // as dragged taller: room for the calls at 900x600
      link('CONNECTREQ 7A N3LO-8 0 SN 18.0 FROM=N3LO-7 TO=N3LO-1 DIR=DOWN SEEN=1');
      link('CONNECTREQ 7A N3LO-8 0 SN 17.8 FROM=N3LO-7 TO=N3LO-1 DIR=DOWN SEEN=3');
      link('DATA 7C DIRECT 0 SN 12.0 CALLS=UNKNOWN NCW=2 LEVEL=3');
      await sleep(REPEAT_MS + 800);
      await navigate();
      const files = [];
      // Still heard (the test's GONE_MS is short): a burst of each before each pair of shots.
      const alive = () => { link('CONNECTREQ 7A N3LO-8 0 SN 17.8 FROM=N3LO-7 TO=N3LO-1 DIR=DOWN SEEN=3'); link('DATA 7C DIRECT 0 SN 12.0 CALLS=UNKNOWN NCW=2 LEVEL=3'); };
      for (const [w, h] of [[1440, 900], [900, 600]]) {
        alive();
        await evalIn("(() => { const f = document.getElementById('mon-filter'); f.value = 'all'; f.dispatchEvent(new Event('change')); return true; })()");
        files.push(await shot('monitor-calls', w, h));
        await evalIn("(() => { const f = document.getElementById('mon-filter'); f.value = 'CALL'; f.dispatchEvent(new Event('change')); return true; })()");
        files.push(await shot('monitor-calls-only', w, h));
      }
      await evalIn("(() => { const f = document.getElementById('mon-filter'); f.value = 'all'; f.dispatchEvent(new Event('change')); return true; })()");
      check(files.every((f) => fs.existsSync(f) && fs.statSync(f).size > 5000), `screenshots: ${files.join(', ')}`);
      await request('POST', '/api/settings', { monitorHeightPct: null });
      await send('Emulation.setDeviceMetricsOverride', { width: 1100, height: 760, deviceScaleFactor: 1, mobile: false });
    });

    await send('Page.navigate', { url: 'about:blank' });
  } catch (err) {
    out(`setup failed: ${err.stack || err.message}`);
    results.push({ name: 'setup', title: err.message, ok: false });
  } finally {
    await stopOrtoo();
    if (fv) for (const s of fv.servers) s.close();
    for (const s of kissSocks) s.destroy();
    if (kiss) kiss.close();
    if (edge) { const { left } = await edge.close(); if (left.length) out(`Edge processes still running: ${left.join(', ')}`); }
    out('=== summary');
    for (const r of results) out(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}: ${r.title}`);
    const failed = results.filter((r) => !r.ok).length;
    out(failed ? `${failed} of ${results.length} FAILED` : `all ${results.length} passed`);
    process.exit(failed ? 1 : 0);
  }
})();
