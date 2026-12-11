// stop-test.js — Stop during a connected VardeFM session.
//
// VardeFM (mock-net):
//   idle-disconnect   connected, nothing queued: Stop -> DISCONNECT, no ABORT,
//                     "disconnecting" with the peer ("Disconnecting from X…"), then
//                     the usual "Disconnected from X"
//   awaiting-ack      a file sent, its ACK not back yet: counts as idle (DISCONNECT);
//                     the file's row ends as it does on any disconnect today (linklost)
//   in-time           DISCONNECTED in time: no ABORT ever later, even into a new session
//   no-reply          the peer never answers DISCONNECT and is silent (setHear keepLink,
//                     from 2.5 s before Stop): ABORT at STOP_DISCONNECT_MAX_MS, "Link aborted (no reply to disconnect)"
//   no-reply-peer-sending  ... but still heard (SN polls): ABORT on the first SN past
//                     STOP_DISCONNECT_MAX_MS, that line, one DISCONNECT
//   no-reply-busy     ... with the channel BUSY at that point: ABORT just after BUSY OFF
//   no-reply-stuck    ... the peer silent, BUSY never clears: ABORT at STOP_DISCONNECT_MAX_MS + STOP_ABORT_BUSY_WAIT_MS
//   sending-file      sending a file: no DISCONNECT; ABORT on the first SN line after
//                     Stop (a burst from the peer just decoded), BUSY or not
//   data-queued       text still in the modem buffer: the same
//   chat-stop         chat both ways, our last line still in the modem (a late BUFFER 0):
//                     DISCONNECT as idle-disconnect, no ABORT, the line delivered
//   snr-stop          the same with only our periodic S/N report in the modem
//   (every VardeFM Stop on a live link logs one "Stop pressed (VardeFM): BUFFER n; file …;
//   queue …; path disconnect|gap|force" debug line; chat-stop and snr-stop check it)
//   receiving-file    receiving a file, the channel BUSY throughout: the same
//   second-stop       Stop again while disconnecting: ABORT just after BUSY OFF
//   second-stop-stuck ... BUSY never clears: ABORT STOP_ABORT_BUSY_WAIT_MS after the 2nd Stop
//   disconnect-button Stop while the Disconnect button's DISCONNECT is going: as second-stop
//   relay-hangup      Stop while the queue's hang-up DISCONNECT is going: as second-stop
//                     (the hang-up sends its one DISCONNECT, unchanged)
//   calling           Stop before CONNECTED: ABORT at once, as before
//   defaults          a server with no ORTOO_STOP_* overrides: 10 s, then 3 s
// VardeFM (scripted fake modem, timing from the on-air logs; Go Box N0GBX reports
// BUSY for its own transmissions: ON ~185 ms before PTT ON, OFF ~9 ms after PTT OFF,
// then a blip ~50 ms after; Beelink N0BLK doesn't):
//   rx-slot-gobox     receiving a file, Stop during our ACK: "Stopping: waiting for a gap
//                     from X…", ABORT on the next SN, in the ACK slot (after the peer's
//                     burst is decoded, before our ACK keys); the debug log has the ms
//   rx-slot-beelink   the same on the Beelink
//   tx-slot-gobox     sending a file, Stop during our data burst: ABORT on the SN of the
//                     peer's ACK, before our next burst keys
//   tx-slot-beelink   the same on the Beelink
//   second-stop-sn    a second Stop while waiting for that SN: forced, ABORT at once on a
//                     clear channel (else after the BUSY wait)
//   rx-quiet          receiving, the peer gone quiet (no SN): DISCONNECT at
//                     STOP_SN_WAIT_MS (default 6 s), "Disconnecting from X…", no ABORT
//   tx-quiet          our data queued, the peer quiet, the channel BUSY: no DISCONNECT;
//                     after STOP_SN_WAIT_MS, ABORT just after BUSY OFF
//   own-busy-pre-ptt  BUSY wait (2nd Stop): a BUSY ON followed by our PTT ON within 300 ms
//                     is ours: ABORT at that PTT ON, not at BUSY OFF or the wait's end
//   own-busy-post-ptt BUSY wait: a BUSY ON within 300 ms after our PTT OFF is ours: ABORT at once
//   peer-busy-cap     ... still on 400 ms after PTT OFF: the peer's: ABORT just after BUSY OFF
// VardeFM (scripted fake modem N0FBK, short timers; the modem never answers
// DISCONNECT, so the fallback at STOP_DISCONNECT_MAX_MS decides):
// "Heard": an SN within STOP_SN_WAIT_MS. Only then the STOP_AFTER_OWN_TX_MS wait after our
// PTT OFF applies; the guard tests below hear the peer ~1 s before that PTT OFF.
//   stuck-ptt-wait    (N0STK, ORTOO_STUCK_PTT_MS 2500) no reply, our PTT on at the timeout and
//                     never off: no ABORT before it is flagged stuck; then as at PTT OFF: ABORT
//                     (Q4: Stop no longer waits for a PTT OFF that never comes)
//   stuck-ptt-before  (N0STK) our PTT on and flagged stuck before the timeout: ABORT at the
//                     timeout, as with our PTT off
//   no-reply-ptt      our PTT on at the timeout: no ABORT while it is on; after PTT OFF,
//                     ABORT on the peer's SN; "Link aborted (no reply to disconnect)"
//   no-reply-after-own-burst  our burst ended just before the timeout: no ABORT at once;
//                     ABORT on the peer's SN, or STOP_AFTER_OWN_TX_MS after PTT OFF if none
//   no-reply-progress the peer heard, our BUFFER falling: extended; DISCONNECTED, no ABORT
//   no-reply-cap      ... falling all the time: ABORT on the first SN after STOP_DISCONNECT_CAP_MS
//   no-reply-stall    the peer heard, BUFFER flat: ABORT on the first SN after the timeout
//   no-reply-heard-then-quiet  ... then no SN for STOP_SN_WAIT_MS: ABORT when clear (BUSY OFF)
//   no-reply-burst-in-gap   our burst ends just before that gap wait runs out: the peer
//                     unheard for STOP_SN_WAIT_MS by then, so ABORT as the wait runs out
//   no-reply-burst-in-busy  the peer not heard, its BUSY at the timeout; an SN in that wait,
//                     our burst in it, BUSY OFF just after our PTT OFF: ABORT only
//                     STOP_AFTER_OWN_TX_MS after PTT OFF
//   no-reply-dead-busy  ... the same with the peer not heard for STOP_SN_WAIT_MS: ABORT just after BUSY OFF
//   no-reply-dead-ptt our modem retrying into a dead link (T5b), no SN ever, our PTT on at
//                     the timeout: ABORT at that burst's PTT OFF
//   no-reply-dead-gap ... the timeout 300 ms after a PTT OFF: ABORT at the timeout
//   no-reply-heard-guard  ... the peer heard 1.6 s before the PTT OFF: the
//                     STOP_AFTER_OWN_TX_MS wait holds; once unheard for STOP_SN_WAIT_MS,
//                     ABORT at the next PTT OFF
//   no-reply-dead-gobox  Go Box N0GBX (own BUSY, default 2000 ms): as no-reply-dead-ptt
//   (the dead-peer tests send one SN just after Stop: "not heard" needs an SN on the modem
//   connection first, the ortoo fork's session SN)
//   no-sn-modem-guard  no SN ever on this modem connection (stock VardeFM): the guard as
//                     before, our PTT on at the timeout or our burst just before it
//   no-sn-reconnect   an SN on this connection then quiet: ABORT at our PTT OFF; after the
//                     modem reconnects (fake kick), no SN on it: the guard again
//   second-stop-fallback-busy  a second Stop in the fallback's BUSY wait: forced, ABORT at BUSY OFF
//   (each: one DISCONNECT only)
// VardeFM (scripted fake modem N0HOP, short timers: see HP): the Stop waits scaled by the
// link's digipeater hops (logs 12-03 S6: the polite close through one digi took 13.1 s,
// the 10 s fallback ABORTed 2.5 s before its DiscAck):
//   via-disconnect-slow  T1: our call via 1 digi, the Disc keyed past the direct max, the
//                     DISCONNECTED inside 1 hop's: no ABORT, not "timed out" on the page
//   direct-disconnect T2: direct: the fallback at the direct max, as before; "(direct)"
//   via-incoming-hops T3: the hops counted: incoming hello + VIA (one chunk, or VIA in the
//                     next chunk: the VIA wins), hello alone (direct), nothing (2: route
//                     unknown), our call via 2 digis
//   via-file-stop     T4: file Stop via 1 digi: ABORT on the next SN (1 hop's SN wait)
//   via-fallback-peer-heard  T5: the "peer heard" test at the timeout uses 1 hop's SN wait
//   via-dead-peer     T6: the peer gone: ABORT once clear at 1 hop's max
//   via-after-own-tx  T7: the wait after our PTT OFF: 1 hop's
//   via-cap           T8: the extension cap: 1 hop's
//   via-ptt-heard     T9: "the peer quiet" at our PTT OFF: 1 hop's SN wait
// No station:
//   debug-since-slack the fallback debug line found when stamped a few ms before s0 (the last
//                     "Stop pressed" from 1 s before on is the anchor); a miss names s0, the
//                     read, the nearest fallback line and the last 5 lines
//
//   node tools/stop-test.js [workdir] [--only name,name]
//
// Scratch ports only: mock-net 9700 / 9710 / 9720 (+1 data, +2 KISS), fake VardeFM
// 9760/9761 (Go Box) and 9770/9771 (Beelink), dead KISS port 9759, fake VardeFM
// 9780/9781 (N0FBK), 9850/9851 (N0STK), 9740/9741 (N0HOP), Ortoo HTTP 3311-3313 / 3315-3318 / 3507. Your settings.json is never
// touched and no server is pointed at KISS port 8100.
//
// mock-net: N3LO hears W6ABC, W6ABC hears K6DEF. N3LO and W6ABC run with
// ORTOO_STOP_DISCONNECT_MAX_MS=4000 and ORTOO_STOP_ABORT_BUSY_WAIT_MS=1500; K6DEF
// with neither (10000 / 3000). The mock's opt-in switches: setIgnoreDisconnect (a
// peer that missed the Disc) and setForcedBusy (BUSY ON while the peer transmits).
// N0GBX runs with those two and ORTOO_STOP_SN_WAIT_MS=2000; N0BLK with none (6 s).
// N0FBK: see FB (all of the fallback's timers short).

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const zlib = require('zlib');
const { spawn } = require('child_process');
const { startMockNet } = require('./mock-net');
const { fakeVarde } = require('./fake-modems');

const REPO = path.join(__dirname, '..');
const SERVER_JS = path.join(REPO, 'server.js');
const DEAD_KISS = 9759;
const MAX_MS = 4000;  // ORTOO_STOP_DISCONNECT_MAX_MS for N3LO / W6ABC
const BUSY_MS = 1500; // ORTOO_STOP_ABORT_BUSY_WAIT_MS for N3LO / W6ABC
const STOP_ENV = { ORTOO_STOP_DISCONNECT_MAX_MS: String(MAX_MS), ORTOO_STOP_ABORT_BUSY_WAIT_MS: String(BUSY_MS) };
const A = { call: 'N3LO', port: 9700, http: 3311, env: STOP_ENV };
const B = { call: 'W6ABC', port: 9710, http: 3312, env: STOP_ENV };
const D = { call: 'K6DEF', port: 9720, http: 3315 }; // defaults
const SN_MS = 2000;   // ORTOO_STOP_SN_WAIT_MS for N0GBX
const GB = { call: 'N0GBX', port: 9760, http: 3316, kissPort: DEAD_KISS, goBox: true, env: { ...STOP_ENV, ORTOO_STOP_SN_WAIT_MS: String(SN_MS) } };
const BL = { call: 'N0BLK', port: 9770, http: 3317, kissPort: DEAD_KISS, goBox: false }; // defaults
// The DISCONNECT fallback's timers, short (Beelink-like: no BUSY of our own).
const FB_MAX_MS = 4000;      // ORTOO_STOP_DISCONNECT_MAX_MS
const FB_AFTER_TX_MS = 1000; // ORTOO_STOP_AFTER_OWN_TX_MS
const FB_EXTEND_MS = 2000;   // ORTOO_STOP_DISCONNECT_EXTEND_MS
const FB_CAP_MS = 10000;     // ORTOO_STOP_DISCONNECT_CAP_MS
const FB_SN_MS = 3000;       // ORTOO_STOP_SN_WAIT_MS ("the peer heard": an SN within it)
const FB = {
  call: 'N0FBK', port: 9780, http: 3318, kissPort: DEAD_KISS, goBox: false,
  env: {
    ORTOO_STOP_DISCONNECT_MAX_MS: String(FB_MAX_MS), ORTOO_STOP_ABORT_BUSY_WAIT_MS: String(BUSY_MS), ORTOO_STOP_SN_WAIT_MS: String(FB_SN_MS),
    ORTOO_STOP_AFTER_OWN_TX_MS: String(FB_AFTER_TX_MS), ORTOO_STOP_DISCONNECT_EXTEND_MS: String(FB_EXTEND_MS), ORTOO_STOP_DISCONNECT_CAP_MS: String(FB_CAP_MS),
  },
};

// N0STK: FB's timers, and our PTT flagged stuck 2500 ms after a PTT ON with no PTT OFF.
const STUCK_MS = 2500;
const STK = { call: 'N0STK', port: 9850, http: 3507, kissPort: DEAD_KISS, goBox: false, env: { ...FB.env, ORTOO_STUCK_PTT_MS: String(STUCK_MS) } };

// The Stop waits scaled by hops (N0HOP): each base, and what each digipeater adds.
const HP_MAX_MS = 3000; const HP_MAX_HOP_MS = 3000;     // ORTOO_STOP_DISCONNECT_MAX_MS / _PER_HOP_MS
const HP_SN_MS = 2000; const HP_SN_HOP_MS = 2000;       // ORTOO_STOP_SN_WAIT_MS / _PER_HOP_MS
const HP_AFTER_MS = 1000; const HP_AFTER_HOP_MS = 1000; // ORTOO_STOP_AFTER_OWN_TX_MS / _PER_HOP_MS
const HP_CAP_MS = 8000; const HP_CAP_HOP_MS = 4000;     // ORTOO_STOP_DISCONNECT_CAP_MS / _PER_HOP_MS
const HP = {
  call: 'N0HOP', port: 9740, http: 3313, kissPort: DEAD_KISS, goBox: false,
  env: {
    ORTOO_STOP_DISCONNECT_MAX_MS: String(HP_MAX_MS), ORTOO_STOP_DISCONNECT_PER_HOP_MS: String(HP_MAX_HOP_MS),
    ORTOO_STOP_SN_WAIT_MS: String(HP_SN_MS), ORTOO_STOP_SN_WAIT_PER_HOP_MS: String(HP_SN_HOP_MS),
    ORTOO_STOP_AFTER_OWN_TX_MS: String(HP_AFTER_MS), ORTOO_STOP_AFTER_OWN_TX_PER_HOP_MS: String(HP_AFTER_HOP_MS),
    ORTOO_STOP_DISCONNECT_CAP_MS: String(HP_CAP_MS), ORTOO_STOP_DISCONNECT_CAP_PER_HOP_MS: String(HP_CAP_HOP_MS),
    ORTOO_STOP_DISCONNECT_EXTEND_MS: '2000', ORTOO_STOP_ABORT_BUSY_WAIT_MS: String(BUSY_MS),
  },
};

const args = process.argv.slice(2);
const onlyArg = args.indexOf('--only');
const only = onlyArg !== -1 ? args[onlyArg + 1].split(',') : null;
const want = (n) => !only || only.includes(n);
const workdir = args.find((a, i) => !a.startsWith('--') && args[i - 1] !== '--only')
  || fs.mkdtempSync(path.join(os.tmpdir(), 'ortoo-stop-test-'));

const t0 = Date.now();
const out = (...p) => console.log(`[${String(((Date.now() - t0) / 1000).toFixed(1)).padStart(6)} s]`, ...p);
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
const sleepUntil = (at) => sleep(Math.max(0, at - Date.now()));

// Deterministic incompressible bytes (the file frame is deflated).
function noise(n, seed = 1) {
  const b = Buffer.alloc(n);
  let a = seed >>> 0;
  for (let i = 0; i < n; i++) {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    b[i] = (t ^ (t >>> 14)) & 0xff;
  }
  return b;
}

// ------------------------------------------------------------- mock-net --

const mockLog = [];
const cmdLog = []; // { at, call, l }: commands the Ortoo servers sent their mock modem
const inLog = [];  // { at, call, l }: lines the mock modem sent them
const mock = startMockNet({
  control: 0,
  rate: 4000,
  airScale: 0.25,
  stations: { N3LO: A.port, W6ABC: B.port, K6DEF: D.port },
  hear: [['N3LO', 'W6ABC'], ['W6ABC', 'K6DEF']],
}, { quiet: true });
mock.events.on('log', (line) => {
  mockLog.push(line);
  const m = /^\+\s*[\d.]+ s {2}(\S+)\s+([<>]) (.*)$/.exec(line);
  if (m) (m[2] === '>' ? cmdLog : inLog).push({ at: Date.now(), call: m[1], l: m[3].trim() });
});
const cmds = (st, re, since = 0) => cmdLog.filter((c) => c.call === st.call && c.at >= since && re.test(c.l));
const firstAt = (st, re, since) => { const c = cmds(st, re, since)[0]; return c ? c.at : null; };
const firstIn = (st, re, since) => { const c = inLog.find((x) => x.call === st.call && x.at >= since && re.test(x.l)); return c ? c.at : null; };
// The station's debug log from `since` on, in file order: [{ at, text }].
// slackMs: also the lines up to that much before `since` (a line written at the Stop can be
// stamped a few ms before the test's own s0).
function debugSince(st, since, slackMs = 0) {
  let txt = '';
  try { txt = fs.readFileSync(path.join(st.dir, 'ortoo-debug.log'), 'utf8'); } catch { return []; }
  return txt.split(/\r?\n/).map((l) => /^\[([^\]]+)\] (.*)$/.exec(l)).filter(Boolean)
    .map((m) => ({ at: Date.parse(m[1]), text: m[2] })).filter((l) => l.at >= since - slackMs);
}
// The Stop fallback's debug line after a Stop at s0: { ms, hops } (null: none). Looked for from
// 1 s before s0, after the last "Stop pressed" line in that span (an earlier Stop's line is not
// taken for this one's).
const FALLBACK_RE = /^Stop \([^)]*\): DISCONNECT, the fallback if no DISCONNECTED within (\d+) ms \(([^)]+)\)$/;
const FALLBACK_SLACK_MS = 1000;
const fallbackLine = (st, s0) => {
  const lines = debugSince(st, s0, FALLBACK_SLACK_MS);
  let from = 0;
  lines.forEach((x, i) => { if (/^Stop pressed /.test(x.text)) from = i; });
  const l = lines.slice(from).find((x) => FALLBACK_RE.test(x.text));
  if (!l) return null;
  const m = FALLBACK_RE.exec(l.text);
  return { ms: Number(m[1]), hops: m[2], text: l.text };
};
// What a miss shows: the line if one is there, else s0, the time of the read, the fallback line
// nearest s0 in the whole log and the log's last 5 lines (so a recurrence tells its cause).
const fallbackMiss = (st, s0) => {
  const fb = fallbackLine(st, s0);
  if (fb) return fb.text;
  const readAt = Date.now();
  const all = debugSince(st, 0);
  const iso = (t) => new Date(t).toISOString();
  let near = null;
  for (const x of all) if (/DISCONNECT, the fallback if no DISCONNECTED/.test(x.text) && (!near || Math.abs(x.at - s0) < Math.abs(near.at - s0))) near = x;
  const nearText = near ? `${iso(near.at)} (${near.at - s0 >= 0 ? '+' : ''}${near.at - s0} ms): "${near.text}"` : 'none';
  return `(none) s0 ${iso(s0)}, read ${iso(readAt)}, nearest fallback line ${nearText}; last 5 lines: ${all.slice(-5).map((x) => `[${iso(x.at)}] ${x.text}`).join(' | ') || 'none (no log)'}`;
};
// The scripted fake VardeFM: fake-modems.js.

// ----------------------------------------------------------------- Ortoo --

let finished = false;
const fakeVardes = {}; // call -> fakeVarde, started on first use
function startOrtoo(st, serverJs = SERVER_JS) {
  st.dir = path.join(workdir, st.name || st.call);
  st.files = path.join(st.dir, 'files');
  fs.mkdirSync(st.files, { recursive: true });
  st.settingsPath = path.join(st.dir, 'settings.json');
  fs.writeFileSync(st.settingsPath, JSON.stringify({
    callsign: st.call, varaHost: '127.0.0.1', varaCmdPort: st.port, varaDataPort: st.port + 1,
    httpPort: st.http, listen: true, modem: 'auto', saveLog: false, autoDisconnectAfterFile: false,
    downloadDir: st.files, relayFiles: true,
    kissHost: '127.0.0.1', kissPort: st.kissPort || st.port + 2, // never 8100
  }, null, 2));
  st.logs = [];
  st.rows = new Map();
  st.state = null;
  const o = fs.openSync(path.join(st.dir, 'server.out'), 'a');
  st.proc = spawn(process.execPath, [serverJs], {
    env: { ...process.env, ...(st.env || {}), ORTOO_SETTINGS: st.settingsPath, PORT: String(st.http), ORTOO_TIME_SCALE: '1' },
    stdio: ['ignore', o, o],
    windowsHide: true,
  });
  watch(st);
}
function stopOrtoo(st) {
  return new Promise((resolve) => {
    if (!st.proc || st.proc.exitCode !== null || st.proc.signalCode !== null) { resolve(); return; }
    st.proc.once('exit', () => resolve());
    st.proc.kill();
  });
}
function watch(st) {
  const gen = (st.gen = (st.gen || 0) + 1);
  const retry = () => { if (!finished && st.gen === gen) setTimeout(() => { if (st.gen === gen) watch(st); }, 300); };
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
        if (ev[1] === 'init') { st.state = d.state; for (const e of d.deliveries || []) st.rows.set(e.id, e); }
        if (ev[1] === 'state') st.state = d;
        if (ev[1] === 'log') st.logs.push({ ...d, at: Date.now() });
        if (ev[1] === 'delivery') st.rows.set(d.id, d);
      }
    });
    res.on('end', retry);
    res.on('error', retry);
  });
  req.on('error', retry);
}
function api(st, method, p, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : Buffer.isBuffer(body) ? body : Buffer.from(JSON.stringify(body));
    const req = http.request({
      host: '127.0.0.1', port: st.http, path: p, method,
      headers: { ...(data ? { 'Content-Length': data.length } : {}), ...(Buffer.isBuffer(body) ? {} : { 'Content-Type': 'application/json' }), ...headers },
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
async function waitFor(fn, ms, what) {
  const end = Date.now() + ms;
  for (;;) {
    let v;
    try { v = await fn(); } catch { v = false; }
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out after ${Math.round(ms / 1000)} s waiting for ${what}`);
    await sleep(50);
  }
}
const sendFileRaw = (st, name, data, to) => api(st, 'POST', '/api/sendfile', data, {
  'Content-Type': 'application/octet-stream', 'X-Filename': encodeURIComponent(name), ...(to ? { 'X-To': to } : {}),
});
const stop = (st) => api(st, 'POST', '/api/abort', {});
const logsSince = (st, since, re = /./) => st.logs.filter((l) => l.at >= since && re.test(l.text));
const idle = (st) => st.state && st.state.session === 'idle';
const online = (st) => !!st.state && st.state.vara === 'online' && !!st.state.modem;
const connectedTo = (st, peer) => st.state && st.state.session === 'connected' && st.state.peer === peer;
const fmtLines = (ls) => ls.map((l) => `"${l.text}"`).join(' | ');
const rowOf = (st, name) => [...st.rows.values()].find((e) => e.name === name && e.dir === 'tx') || null;
const secs = (ms) => (ms === null ? 'never' : `${(ms / 1000).toFixed(2)} s`);
const STOP_LINE = /^Stop pressed \(VardeFM\): BUFFER (\d+); file (.+); queue (.+); path (disconnect|gap|force)$/;
const DISC_LINE = (peer) => new RegExp(`^Disconnecting from ${peer}(…|\\.\\.\\.)$`);
// What the page shows: "Disconnecting from X…" while disconnecting with a peer;
// Stop stays enabled (public/app.js renderState: online and not idle).
const showsDisconnecting = (st, peer) => st.state.session === 'disconnecting' && st.state.peer === peer && online(st);

// ------------------------------------------------------------- scenarios --

const results = [];
let checks;
const check = (ok, what) => { checks.push({ ok: !!ok, what }); out(`   ${ok ? 'ok  ' : 'FAIL'} ${what}`); };
async function scenario(name, title, fn) {
  if (!want(name)) return;
  out(`--- ${name}: ${title}`);
  checks = [];
  const s0 = Date.now();
  try { await fn(); } catch (err) { check(false, `error: ${err.message}`); }
  results.push({ name, title, ok: checks.length > 0 && checks.every((c) => c.ok), secs: Math.round((Date.now() - s0) / 1000) });
  await settle();
}

// Back to a quiet start: switches off, every link down (by ABORT if need be).
async function settle() {
  for (const st of [A, B, D]) { mock.setForcedBusy(st.call, false); mock.setIgnoreDisconnect(st.call, false); }
  mock.setHear('N3LO', 'W6ABC', true);
  mock.setHear('W6ABC', 'K6DEF', true);
  for (const st of [A, B, D]) {
    if (!st.proc || !st.state) continue;
    if (!idle(st)) { await stop(st).catch(() => {}); }
  }
  try { await waitFor(() => [A, B, D].every((s) => !s.proc || idle(s)), 20000, 'all idle'); } catch (err) { out(`   (settle: ${err.message})`); }
  await sleep(2500); // the ABORT settle time, and the queue's holdoff
}

// A calls B (or caller calls callee) and both are connected.
async function link(caller = A, callee = B) {
  await waitFor(() => idle(caller) && idle(callee), 15000, 'both idle');
  const r = await api(caller, 'POST', '/api/connect', { callsign: callee.call });
  if (r.status !== 200) throw new Error(`connect: ${r.status} ${r.json && r.json.error}`);
  await waitFor(() => connectedTo(caller, callee.call) && connectedTo(callee, caller.call), 10000, `${caller.call} <-> ${callee.call}`);
  await sleep(800); // link-up chatter (S/N hello) out of the way
}

// The ABORT after a Stop whose channel was BUSY: none before `busyOffAt`, one shortly after.
function checkAbortAfterBusyOff(st, s0, busyOffAt, label) {
  const at = firstAt(st, /^ABORT$/, s0);
  check(at !== null && at >= busyOffAt && at <= busyOffAt + 700,
    `${label}: ABORT ${secs(at && at - s0)} after Stop; BUSY OFF at ${secs(busyOffAt - s0)} (wanted just after it)`);
}

async function run() {
  // No station: the fallback line's lookup on a written debug log (orange4 small item 7). The
  // full suite missed the line once in a while, though the station had written it in the same
  // millisecond as "Stop pressed", a few ms from s0 (o2, o3; cause not proven).
  await scenario('debug-since-slack', 'the fallback debug line is found when stamped a few ms before s0 (the last "Stop pressed" from 1 s before on is the anchor), and a miss names s0, the read, the nearest fallback line and the last 5 lines', async () => {
    const iso = (t) => new Date(t).toISOString();
    const write = (name, lines) => {
      const st = { dir: path.join(workdir, 'debug-since-slack', name) };
      fs.mkdirSync(st.dir, { recursive: true });
      fs.writeFileSync(path.join(st.dir, 'ortoo-debug.log'), lines.map(([t, x]) => `[${iso(t)}] ${x}\r\n`).join(''));
      return st;
    };
    const s0 = Date.now();
    const pressed = (b) => `Stop pressed (VardeFM): BUFFER ${b}; file none; queue 0 due for K1PER, 0 queued, 0 awaiting an ACK; path disconnect`;
    const direct = 'Stop (nothing queued): DISCONNECT, the fallback if no DISCONNECTED within 3000 ms (direct)';
    const hop = 'Stop (only 11 bytes of ours queued): DISCONNECT, the fallback if no DISCONNECTED within 6000 ms (1 digipeater)';
    // a) An earlier Stop 3 s back, one 0.8 s back (inside the slack), then ours 5 ms before s0.
    const a = write('a', [[s0 - 3000, pressed(0)], [s0 - 3000, direct], [s0 - 800, pressed(0)], [s0 - 800, direct],
      [s0 - 5, pressed(11)], [s0 - 5, hop], [s0 - 4, 'CMD > DISCONNECT']]);
    const fb = fallbackLine(a, s0);
    check(fb && fb.ms === 6000 && fb.hops === '1 digipeater', `a) the line 5 ms before s0, after the last "Stop pressed": ${fb ? `${fb.ms} ms (${fb.hops})` : 'none'} (wanted 6000 ms, 1 digipeater)`);
    // b) No fallback line for this Stop: the miss says when and what was read.
    const b = write('b', [[s0 - 3000, pressed(0)], [s0 - 3000, direct], [s0 - 2000, 'line 1'], [s0 - 1500, 'line 2'],
      [s0 - 5, pressed(0)], [s0 + 10, 'line 4'], [s0 + 20, 'line 5'], [s0 + 30, 'line 6']]);
    const miss = fallbackMiss(b, s0);
    const want = [`s0 ${iso(s0)}`, ', read ', `nearest fallback line ${iso(s0 - 3000)} (-3000 ms)`, `[${iso(s0 - 1500)}] line 2`, `[${iso(s0 + 30)}] line 6`];
    check(want.every((w) => miss.includes(w)) && !miss.includes('line 1') && /, read \d{4}-\d\d-\d\dT[\d:.]+Z/.test(miss),
      `b) a miss names s0, the read, the nearest fallback line and the last 5 lines only: ${miss}`);
  });

  const vardeNames =['idle-disconnect', 'awaiting-ack', 'in-time', 'no-reply', 'no-reply-peer-sending', 'no-reply-busy', 'no-reply-stuck', 'sending-file',
    'data-queued', 'chat-stop', 'snr-stop', 'receiving-file', 'second-stop', 'second-stop-stuck', 'disconnect-button', 'relay-hangup', 'calling', 'defaults'];
  if (vardeNames.some(want)) {
    startOrtoo(A);
    startOrtoo(B);
    if (want('defaults')) startOrtoo(D);
    await waitFor(() => online(A) && online(B) && (!want('defaults') || online(D)), 20000, 'Ortoo servers online');
    await sleep(1500);
  }

  await scenario('idle-disconnect', 'connected, nothing queued: Stop sends DISCONNECT, not ABORT', async () => {
    await link();
    const s0 = Date.now();
    const r = await stop(A);
    check(r.status === 200, `POST /api/abort: ${r.status}`);
    await sleep(400);
    check(cmds(A, /^DISCONNECT$/, s0).length === 1, `DISCONNECT sent (${cmds(A, /^DISCONNECT$/, s0).length})`);
    check(cmds(A, /^ABORT$/, s0).length === 0, `no ABORT (${cmds(A, /^ABORT$/, s0).length})`);
    check(showsDisconnecting(A, 'W6ABC'), `session ${A.state.session}, peer ${A.state.peer} (page: "Disconnecting from W6ABC…", Stop enabled)`);
    check(logsSince(A, s0, DISC_LINE('W6ABC')).length === 1, `log: ${fmtLines(logsSince(A, s0))}`);
    await waitFor(() => idle(A), 8000, 'N3LO idle');
    check(logsSince(A, s0, /^Disconnected from W6ABC$/).length === 1 && !logsSince(A, s0, /Link aborted/).length,
      `then: ${fmtLines(logsSince(A, s0))}`);
    check(cmds(A, /^ABORT$/, s0).length === 0, 'still no ABORT');
  });

  await scenario('awaiting-ack', 'a file sent, its ACK not back: counts as idle (DISCONNECT); its row as on any disconnect', async () => {
    await link();
    mock.drop({ from: 'W6ABC', to: 'N3LO', match: '\x01ACK', count: 1 }); // the ACK is lost: N3LO keeps waiting
    const name = 'ack-wait.json';
    const r = await sendFileRaw(A, name, Buffer.from(JSON.stringify({ test: 'ack-wait' })));
    check(r.status === 200, `sendfile: ${r.status}`);
    await waitFor(() => (rowOf(A, name) || {}).status && A.state.buffer === 0 && !A.state.transfer, 8000, 'the file sent');
    await waitFor(() => mockLog.some((l) => /DROP {4}W6ABC -> N3LO/.test(l)), 8000, 'the ACK dropped');
    const before = rowOf(A, name).status;
    const s0 = Date.now();
    await stop(A);
    await sleep(400);
    check(cmds(A, /^DISCONNECT$/, s0).length === 1 && cmds(A, /^ABORT$/, s0).length === 0,
      `DISCONNECT ${cmds(A, /^DISCONNECT$/, s0).length}, ABORT ${cmds(A, /^ABORT$/, s0).length} (row was "${before}")`);
    await waitFor(() => idle(A), 8000, 'N3LO idle');
    check(rowOf(A, name).status === 'linklost', `row after the disconnect: ${rowOf(A, name).status}`);
  });

  await scenario('in-time', 'DISCONNECTED in time: no ABORT ever, not even into the next session', async () => {
    await link();
    const s0 = Date.now();
    await stop(A);
    await waitFor(() => idle(A) && idle(B), 8000, 'both idle');
    check(cmds(A, /^DISCONNECT$/, s0).length === 1, `DISCONNECT sent (${cmds(A, /^DISCONNECT$/, s0).length})`);
    await sleep(1500);
    await link(); // a new session at once
    await sleepUntil(s0 + MAX_MS + BUSY_MS + 2000);
    check(cmds(A, /^ABORT$/, s0).length === 0, `no ABORT ${secs(Date.now() - s0)} on (${cmds(A, /^ABORT$/, s0).length})`);
    check(connectedTo(A, 'W6ABC'), `the new session still up (${A.state.session})`);
    await api(A, 'POST', '/api/disconnect', {});
    await waitFor(() => idle(A), 8000, 'N3LO idle');
  });

  // The peer silent (setHear keepLink): "the peer not heard". With MAX_MS (4 s)
  // under STOP_SN_WAIT_MS (6 s) an SN just before Stop would still count at the
  // timeout, so these go silent PRE_SILENT_MS before Stop: the last SN is then
  // over 6 s old at it. (defaults, 10 s, goes silent at Stop.)
  const silence = (a, b) => mock.setHear(a.call, b.call, false, { keepLink: true });
  const PRE_SILENT_MS = 2500;

  await scenario('no-reply', 'the peer never answers DISCONNECT and is silent: ABORT at STOP_DISCONNECT_MAX_MS', async () => {
    mock.setIgnoreDisconnect('N3LO', true);
    await link();
    silence(A, B);
    await sleep(PRE_SILENT_MS);
    const s0 = Date.now();
    await stop(A);
    await sleepUntil(s0 + MAX_MS - 500);
    check(cmds(A, /^DISCONNECT$/, s0).length === 1 && cmds(A, /^ABORT$/, s0).length === 0 && showsDisconnecting(A, 'W6ABC'),
      `${secs(Date.now() - s0)}: DISCONNECT ${cmds(A, /^DISCONNECT$/, s0).length}, ABORT ${cmds(A, /^ABORT$/, s0).length}, session ${A.state.session}`);
    await waitFor(() => idle(A), MAX_MS + 5000, 'N3LO idle');
    const at = firstAt(A, /^ABORT$/, s0);
    check(at !== null && at - s0 >= MAX_MS - 100 && at - s0 <= MAX_MS + 700, `ABORT ${secs(at && at - s0)} after Stop (wanted ${secs(MAX_MS)})`);
    check(logsSince(A, s0, /^Link aborted \(no reply to disconnect\)$/).length === 1, `log: ${fmtLines(logsSince(A, s0))}`);
    // "ABORT (channel clear)", and the wait's end names the phase by what it waited for, not "busy".
    const dbg = debugSince(A, s0);
    const end = dbg.find((l) => /^Stop: wait for .* ended \(ABORT sent\)/.test(l.text));
    check(dbg.some((l) => /: ABORT \(channel clear\)/.test(l.text)) && end && /, phase abort-when-clear$/.test(end.text), `debug: ${end ? end.text : '(no "wait ... ended" line)'}`);
  });

  await scenario('no-reply-peer-sending', 'the peer never answers DISCONNECT but is still heard: ABORT on the first SN after STOP_DISCONNECT_MAX_MS', async () => {
    mock.setIgnoreDisconnect('N3LO', true);
    await link();
    const s0 = Date.now();
    await stop(A);
    await sleepUntil(s0 + MAX_MS - 500);
    check(cmds(A, /^DISCONNECT$/, s0).length === 1 && cmds(A, /^ABORT$/, s0).length === 0 && showsDisconnecting(A, 'W6ABC'),
      `${secs(Date.now() - s0)}: DISCONNECT ${cmds(A, /^DISCONNECT$/, s0).length}, ABORT ${cmds(A, /^ABORT$/, s0).length}, session ${A.state.session}`);
    await waitFor(() => idle(A), MAX_MS + 8000, 'N3LO idle');
    const at = firstAt(A, /^ABORT$/, s0);
    const sn = inLog.filter((x) => x.call === A.call && x.at >= s0 + MAX_MS && /^SN /.test(x.l))[0];
    check(at !== null && at - s0 >= MAX_MS && sn && at >= sn.at && at - sn.at <= 100,
      `ABORT ${secs(at && at - s0)} after Stop, ${sn && at ? `${at - sn.at} ms after the first SN past the timeout (${secs(sn.at - s0)})` : 'no SN past the timeout'} (wanted on that SN)`);
    check(cmds(A, /^DISCONNECT$/, s0).length === 1, `one DISCONNECT only (${cmds(A, /^DISCONNECT$/, s0).length})`);
    check(logsSince(A, s0, /^Link aborted \(no reply to disconnect\)$/).length === 1, `log: ${fmtLines(logsSince(A, s0))}`);
  });

  await scenario('no-reply-busy', 'no reply, the channel BUSY then: ABORT just after BUSY OFF', async () => {
    mock.setIgnoreDisconnect('N3LO', true);
    await link();
    const s0 = Date.now();
    await stop(A);
    await sleepUntil(s0 + MAX_MS - 1000);
    mock.setForcedBusy('N3LO', true);
    await sleepUntil(s0 + MAX_MS + 800);
    check(cmds(A, /^ABORT$/, s0).length === 0, `no ABORT while BUSY (${secs(Date.now() - s0)})`);
    const offAt = Date.now();
    mock.setForcedBusy('N3LO', false);
    await waitFor(() => idle(A), 5000, 'N3LO idle');
    checkAbortAfterBusyOff(A, s0, offAt, 'no reply, then BUSY');
    // The wait's end names the phase by what it waited for (here the gap path's SN, or once clear).
    const end = debugSince(A, s0).find((l) => /^Stop: wait for .* ended \(ABORT sent\)/.test(l.text));
    check(end && /, phase (abort-when-clear|abort-at-SN)$/.test(end.text), `debug: ${end ? end.text : '(no "wait ... ended" line)'}`);
  });

  await scenario('no-reply-stuck', 'no reply, the peer silent, BUSY never clears: ABORT at MAX + BUSY wait', async () => {
    mock.setIgnoreDisconnect('N3LO', true);
    await link();
    silence(A, B);
    await sleep(PRE_SILENT_MS);
    const s0 = Date.now();
    await stop(A);
    await sleepUntil(s0 + MAX_MS - 1000);
    mock.setForcedBusy('N3LO', true);
    await waitFor(() => idle(A), MAX_MS + BUSY_MS + 5000, 'N3LO idle');
    const at = firstAt(A, /^ABORT$/, s0);
    check(at !== null && at - s0 >= MAX_MS + BUSY_MS - 100 && at - s0 <= MAX_MS + BUSY_MS + 700,
      `ABORT ${secs(at && at - s0)} after Stop (wanted ${secs(MAX_MS + BUSY_MS)})`);
  });

  // A file going either way, or our data queued: ABORT on the first SN after
  // Stop (a burst from the peer just decoded), BUSY or not; nothing before it.
  const abortOnSn = async (label, wait) => {
    mock.setForcedBusy('N3LO', true);
    await sleep(200);
    const s0 = Date.now();
    await stop(A);
    await sleep(50);
    // Before the first SN after Stop: nothing sent, and "disconnecting" (an SN may come at once).
    const snBy = firstIn(A, /^SN /, s0);
    check(snBy !== null || A.state.session === 'disconnecting', `just after Stop: session ${A.state.session}${snBy !== null ? ' (an SN came already)' : ''}`);
    await waitFor(() => idle(A), wait, 'N3LO idle');
    // Counted from N3LO's own Stop line, in its debug log's order: an SN the
    // mock sent as the request went out may be handled just before the Stop.
    const dbg = debugSince(A, s0);
    const iStop = dbg.findIndex((l) => /^Stop \(/.test(l.text));
    const after = iStop === -1 ? [] : dbg.slice(iStop + 1);
    const snLine = after.find((l) => /^CMD < SN /.test(l.text)) || null;
    const early = after.slice(0, snLine ? after.indexOf(snLine) : after.length).filter((l) => /^CMD > (DISCONNECT|ABORT)$/.test(l.text));
    check(iStop !== -1 && early.length === 0, `before that SN: ${iStop === -1 ? 'no Stop line in the debug log' : early.map((l) => l.text).join(', ') || 'nothing sent'}`);
    const abortLine = after.find((l) => /^CMD > ABORT$/.test(l.text)) || null;
    const sn = snLine && snLine.at; const at = abortLine && abortLine.at; const stopAt = iStop === -1 ? null : dbg[iStop].at;
    const before = dbg.slice(0, Math.max(0, iStop)).filter((l) => /^CMD < SN /.test(l.text)).length;
    check(sn !== null && at !== null && after.indexOf(abortLine) > after.indexOf(snLine) && at - sn <= 150,
      `${label}: first SN ${secs(sn && stopAt !== null ? sn - stopAt : null)} after the Stop line, ABORT ${secs(at && stopAt !== null ? at - stopAt : null)}`
      + `${before ? ` (${before} SN handled between the request and the Stop line, not counted)` : ''} (wanted on the SN; BUSY on throughout)`);
    check(cmds(A, /^DISCONNECT$/, s0).length === 0, 'no DISCONNECT');
    return s0;
  };

  await scenario('sending-file', 'sending a file: no DISCONNECT; ABORT on the first SN after Stop, BUSY or not', async () => {
    await link();
    const r = await sendFileRaw(A, 'big-out.bin', noise(200000, 7));
    check(r.status === 200, `sendfile: ${r.status}`);
    await waitFor(() => A.state.buffer > 0 && A.state.transfer, 5000, 'N3LO sending');
    await abortOnSn('sending a file', 5000); // mock-net: the sender gets an SN every 3 s
  });

  await scenario('data-queued', 'text still in the modem buffer: no DISCONNECT; ABORT on the first SN after Stop', async () => {
    await link();
    const r = await api(A, 'POST', '/api/send', { text: 'q'.repeat(40000) });
    check(r.status === 200, `send: ${r.status}`);
    await waitFor(() => A.state.buffer > 0, 5000, 'BUFFER > 0');
    await abortOnSn('data queued', 5000);
  });

  // A chat-only session: a few bytes of ours still in the modem (a late BUFFER 0)
  // are no reason to force the link down; DISCONNECT sends them first.
  const politeStop = async (label, buffered) => {
    const s0 = Date.now();
    await stop(A);
    await sleep(1000);
    check(cmds(A, /^DISCONNECT$/, s0).length === 1 && cmds(A, /^ABORT$/, s0).length === 0,
      `${label}: DISCONNECT ${cmds(A, /^DISCONNECT$/, s0).length}, ABORT ${cmds(A, /^ABORT$/, s0).length} within 1 s of Stop (wanted 1, 0)`);
    check(logsSince(A, s0, DISC_LINE('W6ABC')).length === 1 && !logsSince(A, s0, /^Stopping:/).length, `log: ${fmtLines(logsSince(A, s0))}`);
    const line = debugSince(A, s0).map((l) => STOP_LINE.exec(l.text)).find(Boolean);
    check(line && Number(line[1]) > 0 && Number(line[1]) <= buffered && line[2] === 'none' && line[4] === 'disconnect',
      `the Stop debug line: ${line ? `"${line[0]}"` : 'none'} (wanted BUFFER 1-${buffered}, file none, path disconnect)`);
    await waitFor(() => idle(A), 8000, 'N3LO idle');
    check(logsSince(A, s0, /^Disconnected from W6ABC$/).length === 1 && !logsSince(A, s0, /Link aborted/).length, `then: ${fmtLines(logsSince(A, s0))}`);
    check(cmds(A, /^ABORT$/, s0).length === 0, 'still no ABORT');
    return s0;
  };

  await scenario('chat-stop', 'chat both ways, our last line still in the modem: Stop sends DISCONNECT, the line delivered', async () => {
    await link();
    const t = Date.now();
    let r = await api(B, 'POST', '/api/send', { text: 'how copy' });
    check(r.status === 200, `W6ABC send: ${r.status}`);
    await waitFor(() => logsSince(A, t, /^how copy$/).length, 5000, 'N3LO shows the line');
    mock.setBufferLag('N3LO', 6000); // the peer's ACK not in yet: BUFFER stays up
    const ours = 'fine copy 73';
    r = await api(A, 'POST', '/api/send', { text: ours });
    check(r.status === 200, `N3LO send: ${r.status}`);
    await waitFor(() => A.state.buffer > 0, 3000, 'BUFFER > 0');
    await politeStop('our chat line in the modem', Buffer.byteLength(`${ours.length} ${ours}`) + 12);
    check(logsSince(B, t, new RegExp(`^${ours}$`)).length === 1, `W6ABC shows our line: ${fmtLines(logsSince(B, t))}`);
  }).finally(() => mock.setBufferLag('N3LO', 0));

  await scenario('snr-stop', 'only our S/N report in the modem: Stop sends DISCONNECT', async () => {
    await link();
    await waitFor(() => A.state.buffer === 0, 5000, 'BUFFER 0 after link-up');
    mock.setBufferLag('N3LO', 6000);
    const t = Date.now();
    await waitFor(() => debugSince(A, t).some((l) => /^CTRL > SNR /.test(l.text)), 13000, 'our periodic S/N report');
    await waitFor(() => A.state.buffer > 0, 3000, 'BUFFER > 0');
    const sent = debugSince(A, t).filter((l) => /^DATA > /.test(l.text)).map((l) => l.text);
    check(sent.length === 1 && / 01 53 4e 52 /.test(sent[0]), `sent since: ${JSON.stringify(sent)} (wanted the report only)`);
    await politeStop('our S/N report in the modem', 12);
  }).finally(() => mock.setBufferLag('N3LO', 0));

  await scenario('receiving-file', 'receiving a file, the channel BUSY throughout: ABORT on the first SN after Stop', async () => {
    await link();
    const r = await sendFileRaw(B, 'big-in.bin', noise(300000, 9));
    check(r.status === 200, `W6ABC sendfile: ${r.status}`);
    await waitFor(() => A.state.transfer && A.state.transfer.direction === 'rx' && A.state.transfer.done > 0, 8000, 'N3LO receiving');
    const s0 = await abortOnSn('receiving a file', 4000); // the receiver gets an SN every second
    // Logged when the drain after DISCONNECTED ends (~0.5 s after the ABORT), as before.
    await waitFor(() => logsSince(A, s0, /incomplete/).length, 3000, 'the incomplete-file line').catch(() => null);
    check(logsSince(A, s0, /incomplete/).length >= 1, `the incoming file: ${fmtLines(logsSince(A, s0, /big-in|incoming|incomplete/i))}`);
  });

  await scenario('second-stop', 'Stop again while disconnecting: ABORT just after BUSY OFF', async () => {
    mock.setIgnoreDisconnect('N3LO', true);
    await link();
    const s0 = Date.now();
    await stop(A);
    await sleep(300);
    mock.setForcedBusy('N3LO', true);
    await sleep(500);
    const s1 = Date.now();
    await stop(A);
    await sleep(700);
    check(cmds(A, /^ABORT$/, s0).length === 0 && showsDisconnecting(A, 'W6ABC'),
      `after the 2nd Stop, BUSY: ABORT ${cmds(A, /^ABORT$/, s0).length}, session ${A.state.session}`);
    const offAt = Date.now();
    mock.setForcedBusy('N3LO', false);
    await waitFor(() => idle(A), 5000, 'N3LO idle');
    checkAbortAfterBusyOff(A, s1, offAt, 'second Stop');
    check(cmds(A, /^DISCONNECT$/, s0).length === 1, `one DISCONNECT (${cmds(A, /^DISCONNECT$/, s0).length})`);
    check(firstAt(A, /^ABORT$/, s0) - s0 < MAX_MS, 'before the 10 s fallback would have');
  });

  await scenario('second-stop-stuck', 'Stop again while disconnecting, BUSY never clears: ABORT at STOP_ABORT_BUSY_WAIT_MS', async () => {
    mock.setIgnoreDisconnect('N3LO', true);
    await link();
    const s0 = Date.now();
    await stop(A);
    await sleep(300);
    mock.setForcedBusy('N3LO', true);
    await sleep(300);
    const s1 = Date.now();
    await stop(A);
    await waitFor(() => idle(A), BUSY_MS + 5000, 'N3LO idle');
    const at = firstAt(A, /^ABORT$/, s0);
    check(at !== null && at - s1 >= BUSY_MS - 100 && at - s1 <= BUSY_MS + 700, `ABORT ${secs(at && at - s1)} after the 2nd Stop (wanted ${secs(BUSY_MS)})`);
  });

  await scenario('disconnect-button', 'Stop while the Disconnect button\'s DISCONNECT is going: as a second Stop', async () => {
    mock.setIgnoreDisconnect('N3LO', true);
    await link();
    const s0 = Date.now();
    const r = await api(A, 'POST', '/api/disconnect', {});
    check(r.status === 200, `POST /api/disconnect: ${r.status}`);
    await sleep(300);
    mock.setForcedBusy('N3LO', true);
    await sleep(300);
    const s1 = Date.now();
    await stop(A);
    await sleep(700);
    check(cmds(A, /^ABORT$/, s0).length === 0 && showsDisconnecting(A, 'W6ABC'),
      `after Stop, BUSY: ABORT ${cmds(A, /^ABORT$/, s0).length}, session ${A.state.session}`);
    const offAt = Date.now();
    mock.setForcedBusy('N3LO', false);
    await waitFor(() => idle(A), 5000, 'N3LO idle');
    checkAbortAfterBusyOff(A, s1, offAt, 'Stop during Disconnect');
    check(cmds(A, /^DISCONNECT$/, s0).length === 1, `only the button's DISCONNECT (${cmds(A, /^DISCONNECT$/, s0).length})`);
  });

  await scenario('relay-hangup', 'Stop while the queue\'s hang-up DISCONNECT is going: as a second Stop', async () => {
    mock.setIgnoreDisconnect('N3LO', true);
    const name = 'hangup.json';
    const s0 = Date.now();
    const r = await sendFileRaw(A, name, Buffer.from(JSON.stringify({ test: 'hangup' })), 'W6ABC');
    check(r.status === 200, `sendfile to W6ABC (queued): ${r.status}`);
    await waitFor(() => cmds(A, /^DISCONNECT$/, s0).length > 0, 40000, 'the hang-up DISCONNECT');
    check(A.state.session === 'disconnecting' && cmds(A, /^ABORT$/, s0).length === 0, `hang-up: session ${A.state.session}`);
    mock.setForcedBusy('N3LO', true);
    await sleep(300);
    const s1 = Date.now();
    await stop(A);
    await sleep(700);
    check(cmds(A, /^ABORT$/, s0).length === 0 && showsDisconnecting(A, 'W6ABC'),
      `after Stop, BUSY: ABORT ${cmds(A, /^ABORT$/, s0).length}, session ${A.state.session}`);
    const offAt = Date.now();
    mock.setForcedBusy('N3LO', false);
    await waitFor(() => idle(A), 5000, 'N3LO idle');
    checkAbortAfterBusyOff(A, s1, offAt, 'Stop during the hang-up');
    check(cmds(A, /^DISCONNECT$/, s0).length === 1, `only the hang-up's DISCONNECT (${cmds(A, /^DISCONNECT$/, s0).length})`);
  });

  await scenario('calling', 'Stop before CONNECTED: ABORT at once, as before', async () => {
    await waitFor(() => idle(A), 5000, 'N3LO idle');
    const r = await api(A, 'POST', '/api/connect', { callsign: 'K0NON' });
    check(r.status === 200, `connect K0NON: ${r.status}`);
    await sleep(800);
    const s0 = Date.now();
    await stop(A);
    const at = firstAt(A, /^ABORT$/, s0);
    check(at !== null && at - s0 <= 300, `ABORT ${secs(at && at - s0)} after Stop`);
    check(idle(A) || await waitFor(() => idle(A), 300, 'idle').catch(() => false), `idle at once (${A.state.session})`);
    await sleep(1000);
    check(cmds(A, /^DISCONNECT$/, s0).length === 0 && cmds(A, /^ABORT$/, s0).length === 1, `one ABORT, no DISCONNECT`);
    check(logsSince(A, s0, /^Call to K0NON cancelled$/).length === 1 && !logsSince(A, s0, /Link aborted|Disconnect/).length,
      `log: ${fmtLines(logsSince(A, s0))}`);
  });

  await scenario('defaults', 'no ORTOO_STOP_* overrides: ABORT at 10 s with no reply; 3 s after a 2nd Stop while BUSY', async () => {
    mock.setIgnoreDisconnect('K6DEF', true);
    await link(D, B);
    let s0 = Date.now();
    await stop(D);
    silence(D, B);
    await waitFor(() => idle(D), 16000, 'K6DEF idle');
    let at = firstAt(D, /^ABORT$/, s0);
    check(at !== null && at - s0 >= 9900 && at - s0 <= 10700, `no reply: ABORT ${secs(at && at - s0)} after Stop (wanted 10 s)`);
    await settle();
    mock.setIgnoreDisconnect('K6DEF', true);
    await link(D, B);
    s0 = Date.now();
    await stop(D);
    await sleep(300);
    mock.setForcedBusy('K6DEF', true);
    await sleep(300);
    const s1 = Date.now();
    await stop(D);
    await waitFor(() => idle(D), 8000, 'K6DEF idle');
    at = firstAt(D, /^ABORT$/, s0);
    check(at !== null && at - s1 >= 2900 && at - s1 <= 3700, `2nd Stop, BUSY: ABORT ${secs(at && at - s1)} after it (wanted 3 s)`);
  });

  // ---- scripted fake VardeFM (Go Box N0GBX / Beelink N0BLK), peer K1PER ----
  const fakeStation = async (st) => {
    if (!fakeVardes[st.call]) {
      fakeVardes[st.call] = fakeVarde(st.port, { goBox: st.goBox });
      startOrtoo(st);
      await waitFor(() => online(st) && st.state.modem.name === 'VardeFM', 20000, `${st.call} online on VardeFM`);
      await sleep(1500);
    }
    return fakeVardes[st.call];
  };
  const fakeLink = async (st, f) => {
    await waitFor(() => idle(st), 15000, `${st.call} idle`);
    f.reset();
    const r = await api(st, 'POST', '/api/connect', { callsign: 'K1PER' });
    if (r.status !== 200) throw new Error(`connect: ${r.status} ${r.json && r.json.error}`);
    await waitFor(() => f.calling, 3000, 'CONNECT');
    f.connected(st.call, 'K1PER');
    await waitFor(() => connectedTo(st, 'K1PER'), 3000, `${st.call} connected`);
    await sleep(800); // link-up chatter out of the way
  };
  const fakeDone = async (st, f) => {
    f.ended = true;
    f.down();
    await waitFor(() => idle(st), 15000, `${st.call} idle`).catch(() => null);
  };
  // A VARA Chat file frame, cut into one chunk per burst.
  const frameChunks = (name, size, per, seed) => {
    const payload = zlib.deflateRawSync(Buffer.concat([Buffer.from(`${name}#`, 'utf8'), noise(size, seed)]));
    const frame = Buffer.concat([Buffer.from(`${payload.length}#`, 'latin1'), payload]);
    const out = [];
    for (let i = 0; i < frame.length; i += per) out.push(frame.subarray(i, i + per));
    return out;
  };
  const pttOns = (f) => f.events.filter((e) => e.kind === 'pttOn').length;
  // The message area shows the wait; the debug log has the ms from the SN line to the ABORT.
  const checkSlotLines = (st, s0) => {
    check(logsSince(st, s0, /^Stopping: waiting for a gap from K1PER(…|\.\.\.)$/).length === 1, `log: ${fmtLines(logsSince(st, s0))}`);
    const dbg = fs.readFileSync(path.join(st.dir, 'server.out'), 'utf8').split(/\r?\n/).filter((l) => /ABORT \d+ ms after the SN line/.test(l)).pop() || '';
    check(/ABORT \d+ ms after the SN line/.test(dbg), `debug: ${dbg.replace(/^\[[^\]]+\] /, '') || 'no "ms after the SN line" line'}`);
  };
  const slotText = (a) => (a ? `${a.sinceDecode} ms after the peer's burst was decoded, ${a.inSlot ? 'in the ACK slot' : `not in the ACK slot${a.ptt ? ' (our PTT on)' : ''}`}` : 'no ABORT');

  for (const st of [GB, BL]) {
    const kind = st.goBox ? 'gobox' : 'beelink';
    await scenario(`rx-slot-${kind}`, `receiving a file (${st.goBox ? 'Go Box' : 'Beelink'}), Stop during our ACK: ABORT on the next SN, in the ACK slot`, async () => {
      const f = await fakeStation(st);
      await fakeLink(st, f);
      const script = f.rxScript(frameChunks(`rx-${kind}.bin`, 40000, 1500, 11));
      try {
        await waitFor(() => pttOns(f) >= 2 && f.ptt, 15000, 'our 2nd ACK on the air');
        await sleep(100);
        check(st.state.transfer && st.state.transfer.direction === 'rx', `receiving: ${JSON.stringify(st.state.transfer)}`);
        const s0 = Date.now();
        await stop(st);
        await waitFor(() => f.abort || f.disconnects.some((t) => t >= s0), 8000, 'ABORT or DISCONNECT');
        check(f.abort && f.abort.inSlot && f.abort.sinceDecode <= 100, `ABORT ${secs(f.abort && f.abort.at - s0)} after Stop: ${slotText(f.abort)}`);
        check(!f.disconnects.some((t) => t >= s0), 'no DISCONNECT');
        await waitFor(() => idle(st), 5000, `${st.call} idle`);
        checkSlotLines(st, s0);
      } finally { await fakeDone(st, f); await script; }
    });
  }

  for (const st of [GB, BL]) {
    const kind = st.goBox ? 'gobox' : 'beelink';
    await scenario(`tx-slot-${kind}`, `sending a file (${st.goBox ? 'Go Box' : 'Beelink'}), Stop during our data burst: ABORT on the SN of the peer's ACK`, async () => {
      const f = await fakeStation(st);
      await fakeLink(st, f);
      f.holdBuffer = true;
      const r = await sendFileRaw(st, `tx-${kind}.bin`, noise(60000, 13));
      check(r.status === 200, `sendfile: ${r.status}`);
      await waitFor(() => f.pending > 20000 && st.state.buffer > 0, 5000, 'the file in the modem buffer');
      const script = f.txScript();
      try {
        await waitFor(() => pttOns(f) >= 2 && f.ptt, 15000, 'our 2nd data burst on the air');
        await sleep(300);
        const s0 = Date.now();
        await stop(st);
        await waitFor(() => f.abort || f.disconnects.some((t) => t >= s0), 8000, 'ABORT or DISCONNECT');
        check(f.abort && f.abort.inSlot && f.abort.sinceDecode <= 100, `ABORT ${secs(f.abort && f.abort.at - s0)} after Stop: ${slotText(f.abort)}`);
        check(!f.disconnects.some((t) => t >= s0), 'no DISCONNECT');
        await waitFor(() => idle(st), 5000, `${st.call} idle`);
        checkSlotLines(st, s0);
      } finally { await fakeDone(st, f); await script; }
    });
  }

  await scenario('second-stop-sn', 'receiving (Beelink), a second Stop while waiting for the gap: forced, ABORT at once on a clear channel', async () => {
    const st = BL;
    const f = await fakeStation(st);
    await fakeLink(st, f);
    const script = f.rxScript(frameChunks('rx-2nd.bin', 40000, 1500, 23));
    try {
      await waitFor(() => pttOns(f) >= 2 && f.ptt, 15000, 'our 2nd ACK on the air');
      await sleep(50);
      const s0 = Date.now();
      await stop(st);
      await sleep(100);
      check(!f.abort && !f.disconnects.some((t) => t >= s0) && showsDisconnecting(st, 'K1PER')
        && logsSince(st, s0, /^Stopping: waiting for a gap from K1PER(…|\.\.\.)$/).length === 1,
      `first Stop: ${f.abort ? 'ABORT' : 'nothing sent'}, session ${st.state.session}, log: ${fmtLines(logsSince(st, s0))}`);
      const s1 = Date.now();
      await stop(st); // our ACK still on the air; no BUSY (Beelink)
      await waitFor(() => f.abort, 3000, 'ABORT');
      check(f.abort.at - s1 <= 100 && f.abort.ptt, `ABORT ${f.abort.at - s1} ms after the 2nd Stop (wanted at once; forced, so not in the ACK slot: ${slotText(f.abort)})`);
      check(!f.disconnects.some((t) => t >= s0), 'no DISCONNECT');
      await waitFor(() => idle(st), 5000, `${st.call} idle`);
    } finally { await fakeDone(st, f); await script; }
  });

  await scenario('rx-quiet', 'receiving, the peer quiet (no SN): DISCONNECT at STOP_SN_WAIT_MS (default 6 s), no ABORT', async () => {
    const st = BL; // no ORTOO_STOP_* overrides
    const f = await fakeStation(st);
    await fakeLink(st, f);
    try {
      await f.rxScript(frameChunks('rx-quiet.bin', 40000, 1500, 17), { quietAfter: 2 });
      check(st.state.transfer && st.state.transfer.direction === 'rx', `receiving, then the peer quiet: ${JSON.stringify(st.state.transfer)}`);
      await sleep(300);
      const s0 = Date.now();
      await stop(st);
      await sleep(5500);
      check(!f.abort && !f.disconnects.some((t) => t >= s0) && showsDisconnecting(st, 'K1PER'),
        `${secs(Date.now() - s0)}: ${f.abort ? 'ABORT' : 'no ABORT'}, ${f.disconnects.filter((t) => t >= s0).length} DISCONNECT, session ${st.state.session}`);
      await waitFor(() => f.abort || f.disconnects.some((t) => t >= s0), 3000, 'DISCONNECT');
      const dAt = f.disconnects.find((t) => t >= s0);
      check(dAt && dAt - s0 >= 5900 && dAt - s0 <= 6600 && !f.abort, `DISCONNECT ${secs(dAt && dAt - s0)} after Stop (wanted 6 s), ${f.abort ? 'and an ABORT' : 'no ABORT'}`);
      await waitFor(() => idle(st), 5000, `${st.call} idle`);
      check(logsSince(st, s0, DISC_LINE('K1PER')).length === 1 && logsSince(st, s0, /^Disconnected from K1PER$/).length === 1 && !logsSince(st, s0, /Link aborted/).length,
        `log: ${fmtLines(logsSince(st, s0))}`);
    } finally { await fakeDone(st, f); }
  });

  await scenario('tx-quiet', 'our data queued, the peer quiet, BUSY: no DISCONNECT; ABORT just after BUSY OFF, past STOP_SN_WAIT_MS', async () => {
    const st = GB;
    const f = await fakeStation(st);
    await fakeLink(st, f);
    try {
      f.holdBuffer = true;
      const r = await sendFileRaw(st, 'tx-quiet.bin', noise(60000, 19));
      check(r.status === 200, `sendfile: ${r.status}`);
      await waitFor(() => f.pending > 20000 && st.state.buffer > 0, 5000, 'the file in the modem buffer');
      await f.txScript({ quietAfter: 1 }); // one burst and its ACK, then the peer is quiet
      f.busyOn(); // someone else's signal (no PTT of ours)
      await sleep(200);
      const s0 = Date.now();
      await stop(st);
      const offAt = s0 + SN_MS + 500;
      await sleepUntil(offAt);
      check(!f.abort && !f.disconnects.some((t) => t >= s0) && st.state.session === 'disconnecting',
        `${secs(Date.now() - s0)}, BUSY: ${f.abort ? 'ABORT' : 'no ABORT'}, ${f.disconnects.filter((t) => t >= s0).length} DISCONNECT, session ${st.state.session}`);
      const off = Date.now();
      f.busyOff();
      await waitFor(() => f.abort, 3000, 'ABORT');
      check(f.abort.at >= off && f.abort.at - off <= 150, `ABORT ${secs(f.abort.at - s0)} after Stop; BUSY OFF at ${secs(off - s0)} (wanted just after it)`);
      check(!f.disconnects.some((t) => t >= s0), 'no DISCONNECT');
    } finally { await fakeDone(st, f); }
  });

  // B: the BUSY waits ignore BUSY of our own transmission (Go Box). Each uses a
  // second Stop while disconnecting (the modem doesn't answer DISCONNECT).
  const secondStopSetup = async (st, f) => {
    await fakeLink(st, f);
    f.answerDisconnect = false;
    const s0 = Date.now();
    await stop(st);
    await sleep(300);
    check(f.disconnects.some((t) => t >= s0) && !f.abort && showsDisconnecting(st, 'K1PER'), `first Stop: DISCONNECT, session ${st.state.session}`);
  };

  await scenario('own-busy-pre-ptt', 'BUSY ON, then our PTT ON 185 ms later: ours; ABORT at that PTT ON', async () => {
    const st = GB;
    const f = await fakeStation(st);
    try {
      await secondStopSetup(st, f);
      const t1 = Date.now();
      f.busyOn();
      await sleep(50);
      await stop(st); // the second Stop, BUSY on
      await sleepUntil(t1 + 185);
      const pttAt = Date.now();
      if (!f.ended) f.pttOn();
      await sleep(2000);
      if (!f.ended) { f.pttOff(); await sleep(9); f.busyOff(); }
      await waitFor(() => f.abort, 3000, 'ABORT');
      check(f.abort.at >= pttAt && f.abort.at - pttAt <= 100,
        `ABORT ${f.abort.at - pttAt} ms after our PTT ON (wanted at it: the BUSY was ours), ${f.abort.at - t1} ms after BUSY ON`);
    } finally { await fakeDone(st, f); }
  });

  await scenario('own-busy-post-ptt', 'BUSY ON 50 ms after our PTT OFF: ours; ABORT at once', async () => {
    const st = GB;
    const f = await fakeStation(st);
    try {
      await secondStopSetup(st, f);
      f.pttOn();
      await sleep(500);
      f.pttOff();
      const off = Date.now();
      await sleepUntil(off + 50);
      f.busyOn();
      await sleepUntil(off + 70);
      const s1 = Date.now();
      await stop(st); // the second Stop, BUSY on
      await sleepUntil(off + 350);
      if (!f.ended) f.busyOff();
      await waitFor(() => f.abort, 3000, 'ABORT');
      check(f.abort.at - s1 <= 100, `ABORT ${f.abort.at - s1} ms after the 2nd Stop (wanted at once: the BUSY was ours; it ended ${off + 350 - s1} ms after)`);
    } finally { await fakeDone(st, f); }
  });

  await scenario('peer-busy-cap', 'BUSY ON 50 ms after our PTT OFF, still on 400 ms after: the peer\'s; ABORT just after BUSY OFF', async () => {
    const st = GB;
    const f = await fakeStation(st);
    try {
      await secondStopSetup(st, f);
      f.pttOn();
      await sleep(500);
      f.pttOff();
      const off = Date.now();
      await sleepUntil(off + 50);
      f.busyOn();
      await sleepUntil(off + 450);
      await stop(st); // the second Stop, BUSY on for 400 ms
      await sleepUntil(off + 1300);
      check(!f.abort, `no ABORT while that BUSY lasts (${f.abort ? `ABORT at ${f.abort.at - off} ms after PTT OFF` : 'none'})`);
      const busyOffAt = Date.now();
      f.busyOff();
      await waitFor(() => f.abort, 3000, 'ABORT');
      check(f.abort.at >= busyOffAt && f.abort.at - busyOffAt <= 150, `ABORT ${f.abort.at - busyOffAt} ms after BUSY OFF (wanted just after it)`);
    } finally { await fakeDone(st, f); }
  });

  // ---- the DISCONNECT fallback (N0FBK, short timers: see FB) -------------
  // The modem never answers DISCONNECT (answerDisconnect off), so the fallback
  // timer runs out at FB_MAX_MS. The peer's bursts are SN lines from the test.
  const peerSn = (f) => { f.lastDecode = Date.now(); f.slotEnd = f.lastDecode + 200; f.say('SN 15.0'); f.mark('decode'); };
  // SN every `every` ms from `start` (ms after now) until stopped or the link ends;
  // buffer(i): the BUFFER to report with the i-th SN (null: none).
  const peerTalks = (f, { start = 500, every = 1000, buffer = null } = {}) => {
    let on = true;
    const done = (async () => {
      await sleep(start);
      for (let i = 0; on && !f.ended; i++) {
        peerSn(f);
        const b = buffer ? buffer(i) : null;
        if (b !== null) { f.pending = b; f.say(`BUFFER ${b}`); }
        await sleep(every);
      }
    })();
    return { stop: async () => { on = false; await done; } };
  };
  // Our modem retrying into a dead link (T5b, 29 Nov: its un-acked S/N report): one burst
  // of `on` ms every `on + off` ms from now (Go Box: its own BUSY around each, ourBurst),
  // until stopped or the link ends. No SN: the peer is not heard.
  const ownRetries = (f, { on = 1000, off = 700 } = {}) => {
    let go = true;
    const t1 = Date.now();
    const done = (async () => {
      for (let k = 0; go && !f.ended; k++) {
        await sleepUntil(t1 + k * (on + off));
        if (!go || f.ended) break;
        await f.ourBurst(on);
      }
    })();
    return { stop: async () => { go = false; await done; } };
  };
  // The first PTT OFF at or after `t` (null: none yet).
  const offAfter = (f, t) => { const e = f.events.find((x) => x.kind === 'pttOff' && x.at >= t); return e ? e.at : null; };
  // Connected, our few bytes in the modem (a chat line: the disconnect path), Stop.
  const fbStop = async (st, f, buffer = 0) => {
    await fakeLink(st, f);
    f.answerDisconnect = false;
    f.holdBuffer = true;
    if (buffer) { f.pending = buffer; f.say(`BUFFER ${buffer}`); await sleep(200); }
    const s0 = Date.now();
    await stop(st);
    await sleep(150);
    check(f.disconnects.length === 1 && !f.abort && showsDisconnecting(st, 'K1PER'), `Stop: DISCONNECT (BUFFER ${st.state.buffer}), session ${st.state.session}`);
    return s0;
  };
  // The modem connection dropped and back (fake kick): Ortoo has seen no SN line on it.
  const modemReconnect = async (st, f) => {
    const sockLines = () => debugSince(st, 0).filter((l) => /^(command|data) socket /.test(l.text));
    const n0 = sockLines().length;
    f.kick();
    await waitFor(() => !online(st), 5000, `${st.call} offline`);
    // The debug line says the MODEM connection closed, by which modem, and that no radio session was up.
    const closed = await waitFor(() => sockLines()[n0], 5000, 'the drop debug line').catch(() => null);
    check(closed && /^(command|data) socket closed by the modem \(VardeFM[^;]*; modem connection was online; radio session idle\)$/.test(closed.text),
      `debug on the modem drop: ${closed ? closed.text : '(none)'}`);
    await waitFor(() => online(st) && st.state.modem.name === 'VardeFM', 20000, `${st.call} back on VardeFM`);
    await sleep(1500);
  };
  // ABORT FB_AFTER_TX_MS after our PTT OFF (the guard: no SN came after it).
  const guardAbort = (f, offAt, label) => check(f.abort && !f.abort.ptt && f.abort.at - offAt >= FB_AFTER_TX_MS - 100 && f.abort.at - offAt <= FB_AFTER_TX_MS + 400,
    `${label}ABORT ${f.abort ? `${f.abort.at - offAt} ms after our PTT OFF` : 'never'} (wanted ${FB_AFTER_TX_MS}: the guard)`);
  const fbEnd = (st, f, s0) => {
    check(f.disconnects.length === 1, `one DISCONNECT only (${f.disconnects.length})`);
    const line = logsSince(st, s0, /^Link aborted/);
    return line;
  };

  await scenario('no-reply-ptt', 'no reply at FB_MAX_MS, our PTT on then: no ABORT while it is on; at PTT OFF the gap path, ABORT on the peer\'s SN', async () => {
    const st = FB;
    const f = await fakeStation(st);
    try {
      const s0 = await fbStop(st, f);
      await sleepUntil(s0 + FB_MAX_MS - 400);
      peerSn(f); // the peer heard (within FB_SN_MS of our PTT OFF below): the guard applies
      await sleep(100);
      f.pttOn(); // our burst over the timeout
      await sleepUntil(s0 + FB_MAX_MS + 1500);
      check(!f.abort, `no ABORT while our PTT is on (${f.abort ? `ABORT ${secs(f.abort.at - s0)} after Stop, PTT ${f.abort.ptt ? 'on' : 'off'}` : 'none'})`);
      f.pttOff();
      const offAt = Date.now();
      await sleep(400);
      peerSn(f); // the peer's answer to our burst
      const snAt = Date.now();
      await waitFor(() => f.abort, 3000, 'ABORT').catch(() => null);
      check(f.abort && f.abort.at >= snAt && f.abort.at - snAt <= 100 && !f.abort.ptt,
        `ABORT ${f.abort ? `${f.abort.at - snAt} ms after the peer's SN, ${f.abort.at - offAt} ms after our PTT OFF` : 'never'} (wanted on that SN)`);
      await waitFor(() => idle(st), 5000, `${st.call} idle`).catch(() => null);
      const line = fbEnd(st, f, s0);
      check(line.length === 1 && line[0].text === 'Link aborted (no reply to disconnect)', `log: ${fmtLines(line)}`);
    } finally { await fakeDone(st, f); }
  });

  await scenario('stuck-ptt-wait', 'Q4: no reply at FB_MAX_MS, our PTT on then and never off: no ABORT until it is flagged stuck, then ABORT as at PTT OFF', async () => {
    const st = STK;
    const f = await fakeStation(st);
    try {
      const s0 = await fbStop(st, f);
      await sleepUntil(s0 + FB_MAX_MS - 400);
      peerSn(f); // the peer heard: the gap path after the (stuck) PTT
      await sleep(100);
      f.pttOn(); // never off: the 12-11 Go Box
      const onAt = Date.now();
      await sleepUntil(onAt + STUCK_MS - 150);
      check(!f.abort, `no ABORT before our PTT is flagged stuck (${f.abort ? `ABORT ${secs(f.abort.at - s0)} after Stop` : 'none'})`);
      await waitFor(() => f.abort, 4000, 'ABORT').catch(() => null);
      const stuckAt = onAt + STUCK_MS;
      check(f.abort && f.abort.at >= stuckAt - 100 && f.abort.at - stuckAt <= FB_AFTER_TX_MS + 600 && f.abort.ptt,
        `ABORT ${f.abort ? `${f.abort.at - stuckAt} ms after the stuck flag, the modem's PTT ${f.abort.ptt ? 'still on' : 'off'}` : 'never'} (wanted within ${FB_AFTER_TX_MS + 600} ms of it)`);
      await waitFor(() => idle(st), 5000, `${st.call} idle`).catch(() => null);
      const line = fbEnd(st, f, s0);
      check(line.length === 1 && line[0].text === 'Link aborted (no reply to disconnect)', `log: ${fmtLines(line)}`);
      check(logsSince(st, s0, /^The modem keyed PTT at .* Check the radio is not transmitting\. Stop Ortoo and Start Ortoo again\.$/).length === 1, 'the stuck warning line, once');
    } finally { f.pttOff(); await fakeDone(st, f); }
  });

  await scenario('stuck-ptt-before', 'Q4: our PTT on and flagged stuck before FB_MAX_MS: ABORT at the timeout, as with our PTT off', async () => {
    const st = STK;
    const f = await fakeStation(st);
    try {
      const s0 = await fbStop(st, f);
      await sleepUntil(s0 + 500);
      f.pttOn(); // flagged stuck at s0 + 3000, before the 4000 timeout
      await waitFor(() => st.state.pttStuck, STUCK_MS + 1500, 'pttStuck').catch(() => null);
      check(st.state.pttStuck && !f.abort, `flagged stuck at ${secs(Date.now() - s0)}, no ABORT yet`);
      await waitFor(() => f.abort, FB_MAX_MS + 2000, 'ABORT').catch(() => null);
      check(f.abort && f.abort.at - s0 >= FB_MAX_MS - 100 && f.abort.at - s0 <= FB_MAX_MS + 800,
        `ABORT ${f.abort ? secs(f.abort.at - s0) : 'never'} after Stop (wanted at the ${secs(FB_MAX_MS)} timeout)`);
      await waitFor(() => idle(st), 5000, `${st.call} idle`).catch(() => null);
      const line = fbEnd(st, f, s0);
      check(line.length === 1 && line[0].text === 'Link aborted (no reply to disconnect)', `log: ${fmtLines(line)}`);
    } finally { f.pttOff(); await fakeDone(st, f); }
  });

  await scenario('no-reply-after-own-burst', 'no reply, our burst ended just before FB_MAX_MS: no ABORT at once; ABORT on the peer\'s SN, or FB_AFTER_TX_MS after our PTT OFF', async () => {
    const st = FB;
    const f = await fakeStation(st);
    try {
      // a) the peer answers our burst 500 ms after it: ABORT on that SN.
      let s0 = await fbStop(st, f);
      await sleepUntil(s0 + FB_MAX_MS - 1300);
      peerSn(f); // the peer heard ~1.2 s before our PTT OFF: the guard applies
      await sleepUntil(s0 + FB_MAX_MS - 1200);
      f.pttOn();
      await sleepUntil(s0 + FB_MAX_MS - 100);
      f.pttOff();
      let offAt = Date.now();
      await sleepUntil(offAt + 500);
      check(!f.abort, `a) no ABORT in the 500 ms after our PTT OFF (${f.abort ? `ABORT ${f.abort.at - offAt} ms after it` : 'none'}); the timeout was ${s0 + FB_MAX_MS - offAt} ms after it`);
      peerSn(f);
      const snAt = Date.now();
      await waitFor(() => f.abort, 3000, 'ABORT').catch(() => null);
      check(f.abort && f.abort.at >= snAt && f.abort.at - snAt <= 100, `a) ABORT ${f.abort ? `${f.abort.at - snAt} ms after the peer's SN` : 'never'} (wanted on it)`);
      await waitFor(() => idle(st), 5000, `${st.call} idle`).catch(() => null);
      await fakeDone(st, f);
      // b) no answer from the peer: ABORT FB_AFTER_TX_MS after our PTT OFF.
      s0 = await fbStop(st, f);
      await sleepUntil(s0 + FB_MAX_MS - 1300);
      peerSn(f); // heard ~1.2 s before our PTT OFF, as in a)
      await sleepUntil(s0 + FB_MAX_MS - 1200);
      f.pttOn();
      await sleepUntil(s0 + FB_MAX_MS - 100);
      f.pttOff();
      offAt = Date.now();
      await waitFor(() => f.abort, FB_AFTER_TX_MS + 3000, 'ABORT').catch(() => null);
      check(f.abort && f.abort.at - offAt >= FB_AFTER_TX_MS - 100 && f.abort.at - offAt <= FB_AFTER_TX_MS + 400,
        `b) no SN: ABORT ${f.abort ? `${f.abort.at - offAt} ms` : 'never'} after our PTT OFF (wanted ${FB_AFTER_TX_MS})`);
      await waitFor(() => idle(st), 5000, `${st.call} idle`).catch(() => null);
      fbEnd(st, f, s0);
    } finally { await fakeDone(st, f); }
  });

  await scenario('no-reply-progress', 'no reply, the peer heard and our BUFFER falling: the wait is extended; DISCONNECTED comes, no ABORT', async () => {
    const st = FB;
    const f = await fakeStation(st);
    let talk = null;
    try {
      const s0 = await fbStop(st, f, 280);
      talk = peerTalks(f, { start: 500, every: 1000, buffer: (i) => Math.max(0, 280 - 40 * (i + 1)) });
      await sleepUntil(s0 + FB_MAX_MS + 2500);
      check(!f.abort, `no ABORT ${secs(Date.now() - s0)} after Stop (timeout ${secs(FB_MAX_MS)}; BUFFER now ${st.state.buffer})`);
      await talk.stop();
      f.down(); // the modem's DISCONNECTED at last
      await waitFor(() => idle(st), 5000, `${st.call} idle`).catch(() => null);
      await sleep(FB_EXTEND_MS + 500);
      check(!f.abort, `no ABORT after DISCONNECTED either (${f.abort ? secs(f.abort.at - s0) : 'none'})`);
      const line = fbEnd(st, f, s0);
      check(!line.length && logsSince(st, s0, /^Disconnected from K1PER$/).length === 1, `log: ${fmtLines(logsSince(st, s0))}`);
    } finally { if (talk) await talk.stop(); await fakeDone(st, f); }
  });

  await scenario('no-reply-cap', 'no reply, the peer heard and our BUFFER falling the whole time: extended up to FB_CAP_MS, then ABORT on the peer\'s next SN', async () => {
    const st = FB;
    const f = await fakeStation(st);
    let talk = null;
    try {
      const s0 = await fbStop(st, f, 280);
      talk = peerTalks(f, { start: 500, every: 1000, buffer: (i) => Math.max(1, 280 - 10 * (i + 1)) });
      await sleepUntil(s0 + FB_CAP_MS - 300);
      check(!f.abort, `no ABORT before the cap (${f.abort ? `ABORT ${secs(f.abort.at - s0)} after Stop` : `none, ${secs(Date.now() - s0)}`})`);
      await waitFor(() => f.abort, 4000, 'ABORT').catch(() => null);
      check(f.abort && f.abort.at - s0 >= FB_CAP_MS && f.abort.at - s0 <= FB_CAP_MS + 1200 && f.abort.sinceDecode <= 100,
        `ABORT ${f.abort ? `${secs(f.abort.at - s0)} after Stop, ${f.abort.sinceDecode} ms after an SN` : 'never'} (wanted on the first SN after ${secs(FB_CAP_MS)})`);
      await talk.stop();
      await waitFor(() => idle(st), 5000, `${st.call} idle`).catch(() => null);
      const line = fbEnd(st, f, s0);
      check(line.length === 1 && line[0].text === 'Link aborted (no reply to disconnect)', `log: ${fmtLines(line)}`);
    } finally { if (talk) await talk.stop(); await fakeDone(st, f); }
  });

  await scenario('no-reply-stall', 'no reply, the peer heard but our BUFFER not falling: at FB_MAX_MS the gap path, ABORT on the peer\'s next SN', async () => {
    const st = FB;
    const f = await fakeStation(st);
    let talk = null;
    try {
      const s0 = await fbStop(st, f, 280);
      talk = peerTalks(f, { start: 500, every: 1000, buffer: () => 280 }); // SN at +0.5, +1.5 … s: none at the timeout itself
      await waitFor(() => f.abort, FB_MAX_MS + 3000, 'ABORT').catch(() => null);
      check(f.abort && f.abort.at - s0 >= FB_MAX_MS && f.abort.at - s0 <= FB_MAX_MS + 1200 && f.abort.sinceDecode <= 100,
        `ABORT ${f.abort ? `${secs(f.abort.at - s0)} after Stop, ${f.abort.sinceDecode} ms after an SN` : 'never'} (wanted on the first SN after ${secs(FB_MAX_MS)})`);
      await talk.stop();
      await waitFor(() => idle(st), 5000, `${st.call} idle`).catch(() => null);
      const line = fbEnd(st, f, s0);
      check(line.length === 1 && line[0].text === 'Link aborted (no reply to disconnect)', `log: ${fmtLines(line)}`);
    } finally { if (talk) await talk.stop(); await fakeDone(st, f); }
  });

  await scenario('no-reply-heard-then-quiet', 'no reply, the peer heard, BUFFER flat, then no SN for FB_SN_MS: ABORT once clear and PTT off, no 2nd DISCONNECT', async () => {
    const st = FB;
    const f = await fakeStation(st);
    let talk = null;
    try {
      const s0 = await fbStop(st, f, 280);
      talk = peerTalks(f, { start: 500, every: 1000, buffer: () => 280 }); // SN at +0.5 … +3.5 s
      await sleepUntil(s0 + 3700);
      await talk.stop(); // then the peer is quiet
      const quietTo = s0 + FB_MAX_MS + FB_SN_MS; // the gap wait from the timeout runs out
      await sleepUntil(quietTo - 500);
      check(!f.abort, `no ABORT while waiting for the peer's SN (${f.abort ? `ABORT ${secs(f.abort.at - s0)} after Stop` : `none, ${secs(Date.now() - s0)}`})`);
      f.busyOn(); // someone on the channel as the wait ends
      await sleepUntil(quietTo + 600);
      check(!f.abort, `no ABORT while BUSY (${f.abort ? secs(f.abort.at - s0) : 'none'})`);
      const offAt = Date.now();
      f.busyOff();
      await waitFor(() => f.abort, 3000, 'ABORT').catch(() => null);
      check(f.abort && f.abort.at >= offAt && f.abort.at - offAt <= 150 && !f.abort.ptt,
        `ABORT ${f.abort ? `${secs(f.abort.at - s0)} after Stop, ${f.abort.at - offAt} ms after BUSY OFF` : 'never'} (wanted just after BUSY OFF, past ${secs(FB_MAX_MS + FB_SN_MS)})`);
      await waitFor(() => idle(st), 5000, `${st.call} idle`).catch(() => null);
      const line = fbEnd(st, f, s0);
      check(line.length === 1 && line[0].text === 'Link aborted (no reply to disconnect)', `log: ${fmtLines(line)}`);
    } finally { if (talk) await talk.stop(); await fakeDone(st, f); }
  });

  // The gap wait here is FB_SN_MS long from the timeout and any SN in it ABORTs, so at
  // its end the peer is always unheard for FB_SN_MS: no STOP_AFTER_OWN_TX_MS wait then.
  await scenario('no-reply-burst-in-gap', 'no reply, the peer heard then quiet (gap path), our burst ends just before the gap wait runs out: by then the peer not heard for FB_SN_MS: ABORT as the gap wait runs out', async () => {
    const st = FB;
    const f = await fakeStation(st);
    let talk = null;
    try {
      const s0 = await fbStop(st, f, 280);
      talk = peerTalks(f, { start: 500, every: 1000, buffer: () => 280 }); // SN at +0.5 … +3.5 s
      await sleepUntil(s0 + 3700);
      await talk.stop(); // then quiet: at the timeout the gap path, its wait to FB_MAX_MS + FB_SN_MS
      const gapEnd = s0 + FB_MAX_MS + FB_SN_MS;
      await sleepUntil(gapEnd - 700);
      check(!f.abort, `no ABORT before our burst (${f.abort ? secs(f.abort.at - s0) : 'none'})`);
      f.pttOn(); // e.g. the modem's Disc retry
      await sleepUntil(gapEnd - 100);
      f.pttOff();
      const offAt = Date.now();
      await waitFor(() => f.abort, FB_AFTER_TX_MS + 3000, 'ABORT').catch(() => null);
      check(f.abort && !f.abort.ptt && f.abort.at >= gapEnd - 50 && f.abort.at - gapEnd <= 200,
        `ABORT ${f.abort ? `${f.abort.at - offAt} ms after our PTT OFF, ${f.abort.at - gapEnd} ms after the gap wait ran out` : 'never'} (wanted as it runs out: the peer not heard for ${FB_SN_MS} ms)`);
      await waitFor(() => idle(st), 5000, `${st.call} idle`).catch(() => null);
      const line = fbEnd(st, f, s0);
      check(line.length === 1 && line[0].text === 'Link aborted (no reply to disconnect)', `log: ${fmtLines(line)}`);
    } finally { if (talk) await talk.stop(); await fakeDone(st, f); }
  });

  await scenario('no-reply-burst-in-busy', 'no reply, the peer not heard at the timeout, its BUSY on; an SN in that BUSY wait, our burst during it, BUSY OFF just after our PTT OFF: ABORT only FB_AFTER_TX_MS after our PTT OFF', async () => {
    const st = FB;
    const f = await fakeStation(st);
    try {
      const s0 = await fbStop(st, f);
      await sleepUntil(s0 + FB_MAX_MS - 500);
      f.busyOn(); // someone else's signal over the timeout: the BUSY wait
      await sleepUntil(s0 + FB_MAX_MS + 100);
      peerSn(f); // the peer heard ~0.8 s before our PTT OFF: the guard applies
      await sleepUntil(s0 + FB_MAX_MS + 400);
      check(!f.abort, `no ABORT while BUSY (${f.abort ? secs(f.abort.at - s0) : 'none'})`);
      f.pttOn(); // our burst while that BUSY lasts
      await sleep(500);
      f.pttOff();
      const offAt = Date.now();
      await sleep(20);
      f.busyOff();
      await waitFor(() => f.abort, FB_AFTER_TX_MS + 3000, 'ABORT').catch(() => null);
      check(f.abort && !f.abort.ptt && f.abort.at - offAt >= FB_AFTER_TX_MS - 100 && f.abort.at - offAt <= FB_AFTER_TX_MS + 400,
        `ABORT ${f.abort ? `${f.abort.at - offAt} ms after our PTT OFF (BUSY OFF 20 ms after it)` : 'never'} (wanted ${FB_AFTER_TX_MS}: the peer heard, no answer to our burst)`);
      await waitFor(() => idle(st), 5000, `${st.call} idle`).catch(() => null);
      const line = fbEnd(st, f, s0);
      check(line.length === 1 && line[0].text === 'Link aborted (no reply to disconnect)', `log: ${fmtLines(line)}`);
    } finally { await fakeDone(st, f); }
  });

  await scenario('no-reply-dead-busy', 'no reply, the peer not heard for STOP_SN_WAIT_MS, its BUSY on at the timeout; our burst during it, BUSY OFF 20 ms after our PTT OFF: ABORT just after BUSY OFF', async () => {
    const st = FB;
    const f = await fakeStation(st);
    try {
      const s0 = await fbStop(st, f);
      peerSn(f); // an SN on this modem connection (VardeFM with session SN), then the peer quiet
      await sleepUntil(s0 + FB_MAX_MS - 500);
      f.busyOn(); // someone else's signal over the timeout: the BUSY wait
      await sleepUntil(s0 + FB_MAX_MS + 400);
      check(!f.abort, `no ABORT while BUSY (${f.abort ? secs(f.abort.at - s0) : 'none'})`);
      f.pttOn(); // our burst while that BUSY lasts
      await sleep(500);
      f.pttOff();
      await sleep(20);
      const busyOffAt = Date.now();
      f.busyOff();
      await waitFor(() => f.abort, FB_AFTER_TX_MS + 3000, 'ABORT').catch(() => null);
      check(f.abort && !f.abort.ptt && f.abort.at >= busyOffAt && f.abort.at - busyOffAt <= 150,
        `ABORT ${f.abort ? `${f.abort.at - busyOffAt} ms after BUSY OFF` : 'never'} (wanted just after it: the peer not heard, no STOP_AFTER_OWN_TX_MS wait)`);
      await waitFor(() => idle(st), 5000, `${st.call} idle`).catch(() => null);
      const line = fbEnd(st, f, s0);
      check(line.length === 1 && line[0].text === 'Link aborted (no reply to disconnect)', `log: ${fmtLines(line)}`);
    } finally { await fakeDone(st, f); }
  });

  // ---- the peer not heard for STOP_SN_WAIT_MS: no STOP_AFTER_OWN_TX_MS wait ----
  // T5 / T5b (29 Nov): N3LO-7's radio off, our modem retrying its S/N report with
  // 1.2-1.6 s gaps; the old fallback never found 2 s of quiet and never ABORTed.
  await scenario('no-reply-dead-ptt', 'no reply, the peer not heard for STOP_SN_WAIT_MS, our modem retrying (PTT 1 s on, 0.7 s off), our PTT on at FB_MAX_MS: ABORT at that burst\'s PTT OFF', async () => {
    const st = FB;
    const f = await fakeStation(st);
    let rt = null;
    try {
      const s0 = await fbStop(st, f);
      peerSn(f); // an SN on this modem connection (VardeFM with session SN), then the peer quiet
      await sleepUntil(s0 + 1800);
      rt = ownRetries(f); // PTT on +1.8-2.8, +3.5-4.5 (over the timeout), +5.2-6.2 … s
      await waitFor(() => f.abort, FB_MAX_MS + 6000 - (Date.now() - s0), 'ABORT').catch(() => null);
      const off = offAfter(f, s0 + FB_MAX_MS);
      check(f.abort && off && !f.abort.ptt && f.abort.at >= off && f.abort.at - off <= 150,
        `ABORT ${f.abort ? `${secs(f.abort.at - s0)} after Stop, ${off ? `${f.abort.at - off} ms after the first PTT OFF past the timeout` : 'no PTT OFF past the timeout'}, PTT ${f.abort.ptt ? 'on' : 'off'}` : 'never'} (wanted at that PTT OFF: the peer not heard)`);
      await rt.stop(); rt = null;
      await waitFor(() => idle(st), 5000, `${st.call} idle`).catch(() => null);
      const line = fbEnd(st, f, s0);
      check(line.length === 1 && line[0].text === 'Link aborted (no reply to disconnect)', `log: ${fmtLines(line)}`);
    } finally { if (rt) await rt.stop(); await fakeDone(st, f); }
  });

  await scenario('no-reply-dead-gap', 'no reply, the peer not heard for STOP_SN_WAIT_MS, our modem retrying, FB_MAX_MS 300 ms after a PTT OFF: ABORT at the timeout', async () => {
    const st = FB;
    const f = await fakeStation(st);
    let rt = null;
    try {
      const s0 = await fbStop(st, f);
      peerSn(f); // an SN on this modem connection (VardeFM with session SN), then the peer quiet
      await sleepUntil(s0 + 1000);
      rt = ownRetries(f); // PTT on +1.0-2.0, +2.7-3.7, +4.4-5.4 … s: the timeout 300 ms into a gap
      await waitFor(() => f.abort, FB_MAX_MS + 6000 - (Date.now() - s0), 'ABORT').catch(() => null);
      const due = s0 + FB_MAX_MS;
      check(f.abort && !f.abort.ptt && f.abort.at >= due - 50 && f.abort.at - due <= 200,
        `ABORT ${f.abort ? `${f.abort.at - due} ms after the timeout, PTT ${f.abort.ptt ? 'on' : 'off'}` : 'never'} (wanted at it: the peer not heard)`);
      await rt.stop(); rt = null;
      await waitFor(() => idle(st), 5000, `${st.call} idle`).catch(() => null);
      const line = fbEnd(st, f, s0);
      check(line.length === 1 && line[0].text === 'Link aborted (no reply to disconnect)', `log: ${fmtLines(line)}`);
    } finally { if (rt) await rt.stop(); await fakeDone(st, f); }
  });

  await scenario('no-reply-heard-guard', 'no reply, our modem retrying, the peer heard 1.6 s before the PTT OFF after FB_MAX_MS: no ABORT within FB_AFTER_TX_MS of it; once unheard for FB_SN_MS, ABORT at the next PTT OFF', async () => {
    const st = FB;
    const f = await fakeStation(st);
    let rt = null;
    try {
      const s0 = await fbStop(st, f);
      await sleepUntil(s0 + 1800);
      rt = ownRetries(f); // PTT on +1.8-2.8, +3.5-4.5, +5.2-6.2, +6.9-7.9 … s
      await sleepUntil(s0 + 2900);
      peerSn(f); // in the gap before the burst over the timeout
      const snAt = Date.now();
      const off1 = await waitFor(() => offAfter(f, s0 + FB_MAX_MS), 3000, 'PTT OFF past the timeout').catch(() => null);
      await sleepUntil((off1 || Date.now()) + FB_AFTER_TX_MS - 100);
      check(off1 && !f.abort, `no ABORT within ${FB_AFTER_TX_MS} ms of that PTT OFF, the peer heard ${off1 ? off1 - snAt : '?'} ms before it (${f.abort ? `ABORT ${f.abort.at - off1} ms after it` : 'none'})`);
      await waitFor(() => f.abort, 6000, 'ABORT').catch(() => null);
      const off2 = offAfter(f, snAt + FB_SN_MS);
      check(f.abort && off2 && !f.abort.ptt && f.abort.at >= off2 && f.abort.at - off2 <= 150,
        `ABORT ${f.abort ? `${secs(f.abort.at - s0)} after Stop, ${off2 ? `${f.abort.at - off2} ms after the first PTT OFF with the peer unheard for ${FB_SN_MS} ms` : 'no such PTT OFF'}` : 'never'} (wanted at that PTT OFF)`);
      await rt.stop(); rt = null;
      await waitFor(() => idle(st), 5000, `${st.call} idle`).catch(() => null);
      const line = fbEnd(st, f, s0);
      check(line.length === 1 && line[0].text === 'Link aborted (no reply to disconnect)', `log: ${fmtLines(line)}`);
    } finally { if (rt) await rt.stop(); await fakeDone(st, f); }
  });

  await scenario('no-reply-dead-gobox', 'Go Box (own BUSY, STOP_AFTER_OWN_TX_MS 2000): no reply, the peer not heard for STOP_SN_WAIT_MS, our modem retrying (PTT 1 s on, 1.3 s off), our PTT on at the timeout: ABORT at that PTT OFF', async () => {
    const st = GB;
    const f = await fakeStation(st);
    let rt = null;
    try {
      const s0 = await fbStop(st, f);
      peerSn(f); // an SN on this modem connection (VardeFM with session SN), then the peer quiet
      await sleepUntil(s0 + 1015);
      rt = ownRetries(f, { on: 1000, off: 1300 }); // BUSY ON, PTT on 185 ms later: +1.2-2.2, +3.5-4.5 … s
      await waitFor(() => f.abort, MAX_MS + 7000 - (Date.now() - s0), 'ABORT').catch(() => null);
      const off = offAfter(f, s0 + MAX_MS);
      check(f.abort && off && !f.abort.ptt && f.abort.at >= off && f.abort.at - off <= 150,
        `ABORT ${f.abort ? `${secs(f.abort.at - s0)} after Stop, ${off ? `${f.abort.at - off} ms after the first PTT OFF past the timeout` : 'no PTT OFF past the timeout'}, PTT ${f.abort.ptt ? 'on' : 'off'}` : 'never'} (wanted at that PTT OFF: our own BUSY doesn't hold it)`);
      await rt.stop(); rt = null;
      await waitFor(() => idle(st), 5000, `${st.call} idle`).catch(() => null);
      const line = fbEnd(st, f, s0);
      check(line.length === 1 && line[0].text === 'Link aborted (no reply to disconnect)', `log: ${fmtLines(line)}`);
    } finally { if (rt) await rt.stop(); await fakeDone(st, f); }
  });

  await scenario('second-stop-fallback-busy','no reply, the fallback\'s BUSY wait (our burst in it); a second Stop then: forced, ABORT at BUSY OFF', async () => {
    const st = FB;
    const f = await fakeStation(st);
    try {
      const s0 = await fbStop(st, f);
      await sleepUntil(s0 + FB_MAX_MS - 500);
      f.busyOn(); // the peer's BUSY over the timeout: the fallback's BUSY wait (to FB_MAX_MS + BUSY_MS)
      await sleepUntil(s0 + FB_MAX_MS + 600);
      f.pttOn(); // our burst in it: the peer's BUSY still holds the ABORT
      await sleepUntil(s0 + FB_MAX_MS + 1200);
      f.pttOff();
      await sleep(100);
      check(!f.abort, `no ABORT yet (${f.abort ? secs(f.abort.at - s0) : 'none'})`);
      const s1 = Date.now();
      await stop(st); // the second Stop, still in that BUSY wait
      await sleepUntil(s0 + FB_MAX_MS + 1600);
      const offAt = Date.now();
      f.busyOff();
      await waitFor(() => f.abort, 3000, 'ABORT').catch(() => null);
      check(f.abort && f.abort.at >= offAt && f.abort.at - offAt <= 150,
        `ABORT ${f.abort ? `${f.abort.at - offAt} ms after BUSY OFF, ${f.abort.at - s1} ms after the 2nd Stop` : 'never'} (wanted just after BUSY OFF: forced)`);
      await waitFor(() => idle(st), 5000, `${st.call} idle`).catch(() => null);
      fbEnd(st, f, s0);
    } finally { await fakeDone(st, f); }
  });

  // ---- a modem that sends no SN at all (stock VardeFM: session SN lines are the ortoo
  // fork's): "not heard" means nothing there, so the guard stays --------------------
  await scenario('no-sn-modem-guard', 'no SN line ever on this modem connection (stock VardeFM): the STOP_AFTER_OWN_TX_MS guard as before: a) our PTT on at the timeout, b) our burst just before it: ABORT FB_AFTER_TX_MS after PTT OFF', async () => {
    const st = FB;
    const f = await fakeStation(st);
    try {
      await modemReconnect(st, f);
      // a) our burst over the timeout
      let s0 = await fbStop(st, f);
      await sleepUntil(s0 + FB_MAX_MS - 300);
      f.pttOn();
      await sleepUntil(s0 + FB_MAX_MS + 700);
      f.pttOff();
      let offAt = Date.now();
      await waitFor(() => f.abort, FB_AFTER_TX_MS + 3000, 'ABORT').catch(() => null);
      guardAbort(f, offAt, 'a) ');
      await waitFor(() => idle(st), 5000, `${st.call} idle`).catch(() => null);
      fbEnd(st, f, s0);
      await fakeDone(st, f);
      // b) our burst ends 100 ms before the timeout
      s0 = await fbStop(st, f);
      await sleepUntil(s0 + FB_MAX_MS - 1200);
      f.pttOn();
      await sleepUntil(s0 + FB_MAX_MS - 100);
      f.pttOff();
      offAt = Date.now();
      await waitFor(() => f.abort, FB_AFTER_TX_MS + 3000, 'ABORT').catch(() => null);
      guardAbort(f, offAt, 'b) ');
      await waitFor(() => idle(st), 5000, `${st.call} idle`).catch(() => null);
      fbEnd(st, f, s0);
    } finally { await fakeDone(st, f); }
  });

  await scenario('no-sn-reconnect', 'an SN earlier on this modem connection, then quiet: ABORT at our PTT OFF; the modem reconnects (no SN on the new one): the guard again', async () => {
    const st = FB;
    const f = await fakeStation(st);
    try {
      // a) an SN on this connection, then none for FB_SN_MS: the new rule
      let s0 = await fbStop(st, f);
      peerSn(f);
      await sleepUntil(s0 + FB_MAX_MS - 300);
      f.pttOn();
      await sleepUntil(s0 + FB_MAX_MS + 700);
      f.pttOff();
      let offAt = Date.now();
      await waitFor(() => f.abort, FB_AFTER_TX_MS + 3000, 'ABORT').catch(() => null);
      check(f.abort && !f.abort.ptt && f.abort.at >= offAt && f.abort.at - offAt <= 150,
        `a) ABORT ${f.abort ? `${f.abort.at - offAt} ms after our PTT OFF` : 'never'} (wanted at it: an SN seen, the peer quiet)`);
      await waitFor(() => idle(st), 5000, `${st.call} idle`).catch(() => null);
      fbEnd(st, f, s0);
      await fakeDone(st, f);
      // b) the modem connection drops and comes back: no SN on it
      await modemReconnect(st, f);
      s0 = await fbStop(st, f);
      await sleepUntil(s0 + FB_MAX_MS - 300);
      f.pttOn();
      await sleepUntil(s0 + FB_MAX_MS + 700);
      f.pttOff();
      offAt = Date.now();
      await waitFor(() => f.abort, FB_AFTER_TX_MS + 3000, 'ABORT').catch(() => null);
      guardAbort(f, offAt, 'b) after the reconnect: ');
      await waitFor(() => idle(st), 5000, `${st.call} idle`).catch(() => null);
      fbEnd(st, f, s0);
    } finally { await fakeDone(st, f); }
  });

  // ---- Stop waits scaled by the link's digipeater hops (N0HOP, short timers: see HP) ----
  // Hops as abortCall's: our call's route; an incoming link's \x01VIA; an incoming Ortoo
  // peer's hello with no VIA: direct; nothing known: 2. Read when each wait starts.
  const hopStop = async (st, f, buffer = 0) => {
    f.answerDisconnect = false;
    f.holdBuffer = true;
    if (buffer) { f.pending = buffer; f.say(`BUFFER ${buffer}`); await sleep(200); }
    const s0 = Date.now();
    await stop(st);
    await sleep(150);
    check(f.disconnects.length === 1 && !f.abort && showsDisconnecting(st, f.peer || 'K1PER'), `Stop: DISCONNECT (BUFFER ${st.state.buffer}), session ${st.state.session}`);
    return s0;
  };
  // Our call via `vias` (VardeFM's CONNECTED names no path: the route is the Connect dialog's).
  const hopLinkVia = async (st, f, vias) => {
    await waitFor(() => idle(st), 15000, `${st.call} idle`);
    f.reset();
    f.peer = 'K1PER';
    const r = await api(st, 'POST', '/api/connect', { callsign: 'K1PER', via1: vias[0], via2: vias[1] });
    if (r.status !== 200) throw new Error(`connect: ${r.status} ${r.json && r.json.error}`);
    await waitFor(() => f.calling, 3000, 'CONNECT');
    check(f.connects.length && /VIA/.test(f.connects[0].l), `CONNECT: ${f.connects[0] && f.connects[0].l}`);
    f.connected(st.call, 'K1PER');
    await waitFor(() => connectedTo(st, 'K1PER'), 3000, `${st.call} connected`);
    await sleep(800);
  };
  // An incoming link from `peer`; then each chunk on the data port, HOP_CHUNK_GAP_MS apart.
  const HOP_CHUNK_GAP_MS = 400;
  const hopIncoming = async (st, f, peer, chunks = []) => {
    await waitFor(() => idle(st), 15000, `${st.call} idle`);
    f.reset();
    f.peer = peer;
    f.linked = true;
    f.say(`CONNECTED ${peer} ${st.call} NARROW`);
    await waitFor(() => connectedTo(st, peer), 3000, `${st.call} connected with ${peer}`);
    for (const c of chunks) { await sleep(HOP_CHUNK_GAP_MS); f.sendData(Buffer.from(c, 'latin1')); }
    await sleep(800);
  };
  const HELLO = '9 \x01ORTOO 1\r';
  const viaChunk = (v) => { const t = `\x01VIA ${v}`; return `${t.length} ${t}`; };

  await scenario('via-disconnect-slow', 'T1: our call via 1 digi, Stop: the modem keys its Disc 3.3 s on (the direct max is 3 s), DISCONNECTED 5.2 s on: no ABORT; the wait 6 s (1 digipeater)', async () => {
    const st = HP;
    const f = await fakeStation(st);
    try {
      await hopLinkVia(st, f, ['K1DIG']);
      const s0 = await hopStop(st, f, 11);
      const fb = fallbackLine(st, s0);
      check(fb && fb.ms === HP_MAX_MS + HP_MAX_HOP_MS && /^1 digipeater$/.test(fb.hops), `debug: ${fallbackMiss(st, s0)} (wanted ${HP_MAX_MS + HP_MAX_HOP_MS} ms, 1 digipeater)`);
      // As S6 (GB 12-03 16:31:50): the peer's burst through the digi, our ack, the modem's silent wait, the Disc.
      await sleepUntil(s0 + 400); f.busyOn();
      await sleepUntil(s0 + 1200); peerSn(f); f.pending = 0; f.say('BUFFER 0'); f.busyOff();
      await sleepUntil(s0 + 1400); f.pttOn();
      await sleepUntil(s0 + 1900); f.pttOff();
      await sleepUntil(s0 + 3300); if (!f.ended) f.pttOn(); // our Disc
      await sleepUntil(s0 + 3900); if (!f.ended) f.pttOff();
      await sleepUntil(s0 + 4500);
      check(!f.abort && st.state.closing && st.state.closing.mode === 'disconnect' && st.state.closing.timedOut === false,
        `${secs(Date.now() - s0)}: ${f.abort ? `ABORT at ${secs(f.abort.at - s0)}` : 'no ABORT'}, closing ${JSON.stringify(st.state.closing && { mode: st.state.closing.mode, timedOut: st.state.closing.timedOut })} (wanted disconnect, not timed out)`);
      await sleepUntil(s0 + 5200); if (!f.ended) { f.say('SN 20.0'); await sleep(3); f.down(); } // the DiscAck through the digi
      await waitFor(() => idle(st), 5000, `${st.call} idle`).catch(() => null);
      check(!f.abort && f.disconnects.length === 1, `no ABORT (${f.abort ? secs(f.abort.at - s0) : 'none'}), one DISCONNECT (${f.disconnects.length})`);
      check(logsSince(st, s0, /^Disconnected from K1PER$/).length === 1 && !logsSince(st, s0, /Link aborted/).length, `log: ${fmtLines(logsSince(st, s0))}`);
    } finally { await fakeDone(st, f); }
  });

  await scenario('direct-disconnect', 'T2: our direct call, Stop, the peer silent: the fallback at exactly the direct max (3 s), its debug line says "direct"', async () => {
    const st = HP;
    const f = await fakeStation(st);
    try {
      await fakeLink(st, f);
      f.peer = 'K1PER';
      const s0 = await hopStop(st, f);
      peerSn(f); // an SN on this modem connection, then silence: the peer not heard
      const fb = fallbackLine(st, s0);
      check(fb && fb.ms === HP_MAX_MS && fb.hops === 'direct', `debug: ${fallbackMiss(st, s0)} (wanted ${HP_MAX_MS} ms, direct)`);
      await waitFor(() => f.abort, HP_MAX_MS + 3000, 'ABORT').catch(() => null);
      check(f.abort && f.abort.at - s0 >= HP_MAX_MS - 100 && f.abort.at - s0 <= HP_MAX_MS + 700, `ABORT ${f.abort ? secs(f.abort.at - s0) : 'never'} after Stop (wanted ${secs(HP_MAX_MS)})`);
      await waitFor(() => idle(st), 5000, `${st.call} idle`).catch(() => null);
      const line = fbEnd(st, f, s0);
      check(line.length === 1 && line[0].text === 'Link aborted (no reply to disconnect)', `log: ${fmtLines(line)}`);
    } finally { await fakeDone(st, f); }
  });

  await scenario('via-incoming-hops', 'T3: the hops each Stop wait counts: incoming hello+VIA in one chunk 1, hello then VIA in the next chunk 1, hello alone direct, no hello 2 (unknown); our call via 2 digis 2', async () => {
    const st = HP;
    const f = await fakeStation(st);
    const cases = [
      { label: 'a) incoming, hello + VIA K1DIG in one chunk', peer: 'K1PEA', chunks: [HELLO + viaChunk('K1DIG')], ms: HP_MAX_MS + HP_MAX_HOP_MS, hops: /^1 digipeater$/ },
      { label: 'b) incoming, hello, then VIA K1DIG in the next chunk', peer: 'K1PEB', chunks: [HELLO, viaChunk('K1DIG')], ms: HP_MAX_MS + HP_MAX_HOP_MS, hops: /^1 digipeater$/ },
      { label: 'c) incoming, hello with no VIA', peer: 'K1PEC', chunks: [HELLO], ms: HP_MAX_MS, hops: /^direct$/ },
      { label: 'd) incoming, nothing from the peer (no hello)', peer: 'K1PED', chunks: [], ms: HP_MAX_MS + 2 * HP_MAX_HOP_MS, hops: /^2 digipeaters, route unknown$/ },
      { label: 'e) our call via K1DIG and K1DIH', vias: ['K1DIG', 'K1DIH'], ms: HP_MAX_MS + 2 * HP_MAX_HOP_MS, hops: /^2 digipeaters$/ },
    ];
    for (const c of cases) {
      try {
        if (c.vias) await hopLinkVia(st, f, c.vias);
        else await hopIncoming(st, f, c.peer, c.chunks);
        const s0 = Date.now();
        f.holdBuffer = false;
        await stop(st); // answered (the fake's DiscAck 300 ms on): only the wait's length matters here
        await waitFor(() => fallbackLine(st, s0), 3000, 'the fallback debug line').catch(() => null);
        const fb = fallbackLine(st, s0);
        check(fb && fb.ms === c.ms && c.hops.test(fb.hops), `${c.label}: ${fb ? `${fb.ms} ms (${fb.hops})` : fallbackMiss(st, s0)}, wanted ${c.ms} ms (${c.hops.source})`);
        await waitFor(() => idle(st), 5000, `${st.call} idle`).catch(() => null);
      } finally { await fakeDone(st, f); }
    }
  });

  await scenario('via-file-stop', 'T4: our file going via 1 digi, the peer\'s ACK every 3.1 s (over the direct 2 s SN wait, under 1 hop\'s 4 s): Stop mid-cycle, ABORT on the next SN, in the ACK slot', async () => {
    const st = HP;
    const f = await fakeStation(st);
    let go = true;
    let loop = null;
    try {
      await hopLinkVia(st, f, ['K1DIG']);
      f.holdBuffer = true;
      const r = await sendFileRaw(st, 'via-file.bin', noise(60000, 29));
      check(r.status === 200, `sendfile: ${r.status}`);
      await waitFor(() => f.pending > 20000 && st.state.buffer > 0, 5000, 'the file in the modem buffer');
      // Our data burst 1 s; the digi repeats it (BUSY 1 s); the peer's ACK (not heard here);
      // the digi repeats that (BUSY 0.3 s): the SN; our next burst 0.2 s on. 3.1 s a cycle.
      loop = (async () => {
        while (go && !f.ended && f.pending > 0) {
          f.pttOn(); await sleep(1000); if (f.ended) break; f.pttOff();
          await sleep(300); if (f.ended) break; f.busyOn();
          await sleep(1000); if (f.ended) break; f.busyOff();
          await sleep(300); if (f.ended) break; f.busyOn();
          await sleep(300); if (f.ended) break;
          f.pending = Math.max(1, f.pending - 2000);
          peerSn(f); f.say(`BUFFER ${f.pending}`); f.busyOff();
          await sleep(200);
        }
      })();
      await waitFor(() => pttOns(f) >= 2 && f.ptt, 15000, 'our 2nd data burst on the air');
      await sleep(50);
      const s0 = Date.now();
      await stop(st);
      await waitFor(() => f.abort || f.disconnects.some((t) => t >= s0), 8000, 'ABORT or DISCONNECT');
      check(f.abort && f.abort.inSlot && f.abort.sinceDecode <= 100, `ABORT ${secs(f.abort && f.abort.at - s0)} after Stop: ${slotText(f.abort)}`);
      check(!f.disconnects.some((t) => t >= s0), 'no DISCONNECT');
      const dbg = debugSince(st, s0);
      check(dbg.some((l) => /ABORT on the next SN line \(the ACK slot\), at most 4000 ms \(1 digipeater\)$/.test(l.text)) && !dbg.some((l) => /SN wait timed out/.test(l.text)),
        `debug: ${(dbg.find((l) => /ABORT on the next SN line|SN wait timed out/.test(l.text)) || {}).text || '(none)'}`);
      await waitFor(() => idle(st), 5000, `${st.call} idle`).catch(() => null);
    } finally { go = false; await fakeDone(st, f); if (loop) await loop; }
  });

  await scenario('via-fallback-peer-heard', 'T5: via 1 digi, DISCONNECT unanswered, the peer heard 3.5 s before the 6 s timeout (under 1 hop\'s 4 s), BUFFER flat: the gap path, ABORT on its next SN (6.8 s)', async () => {
    const st = HP;
    const f = await fakeStation(st);
    try {
      await hopLinkVia(st, f, ['K1DIG']);
      const s0 = await hopStop(st, f, 280);
      await sleepUntil(s0 + 2500); peerSn(f); f.say('BUFFER 280');
      await sleepUntil(s0 + 6800);
      check(!f.abort, `no ABORT before the peer's next SN (${f.abort ? `ABORT at ${secs(f.abort.at - s0)}` : 'none'})`);
      if (!f.ended) peerSn(f);
      await waitFor(() => f.abort, 3000, 'ABORT').catch(() => null);
      check(f.abort && f.abort.sinceDecode <= 100 && f.abort.at - s0 >= 6700, `ABORT ${f.abort ? `${secs(f.abort.at - s0)} after Stop, ${f.abort.sinceDecode} ms after an SN` : 'never'} (wanted on the SN at 6.8 s)`);
      await waitFor(() => idle(st), 5000, `${st.call} idle`).catch(() => null);
      const line = fbEnd(st, f, s0);
      check(line.length === 1 && line[0].text === 'Link aborted (no reply to disconnect)', `log: ${fmtLines(line)}`);
    } finally { await fakeDone(st, f); }
  });

  await scenario('via-dead-peer', 'T6: via 1 digi, the peer gone (one SN just after Stop, then silence): ABORT once clear at 1 hop\'s 6 s, not the direct 3 s', async () => {
    const st = HP;
    const f = await fakeStation(st);
    try {
      await hopLinkVia(st, f, ['K1DIG']);
      const s0 = await hopStop(st, f);
      peerSn(f);
      const want = HP_MAX_MS + HP_MAX_HOP_MS;
      await waitFor(() => f.abort, want + 3000, 'ABORT').catch(() => null);
      check(f.abort && f.abort.at - s0 >= want - 100 && f.abort.at - s0 <= want + 700, `ABORT ${f.abort ? secs(f.abort.at - s0) : 'never'} after Stop (wanted ${secs(want)})`);
      await waitFor(() => idle(st), 5000, `${st.call} idle`).catch(() => null);
      const line = fbEnd(st, f, s0);
      check(line.length === 1 && line[0].text === 'Link aborted (no reply to disconnect)', `log: ${fmtLines(line)}`);
    } finally { await fakeDone(st, f); }
  });

  await scenario('via-after-own-tx', 'T7: via 1 digi, no reply; our burst ends 0.5 s before the 6 s timeout, the peer heard at 4 s: the wait after our PTT OFF is 1 hop\'s 2 s: ABORT on the peer\'s SN 1.7 s after it', async () => {
    const st = HP;
    const f = await fakeStation(st);
    try {
      await hopLinkVia(st, f, ['K1DIG']);
      const s0 = await hopStop(st, f, 280);
      await sleepUntil(s0 + 4000); peerSn(f); f.say('BUFFER 280');
      await sleepUntil(s0 + 5000); f.pttOn();
      await sleepUntil(s0 + 5500); f.pttOff();
      const offAt = Date.now();
      await sleepUntil(offAt + 1700);
      check(!f.abort, `no ABORT within 1.7 s of our PTT OFF (${f.abort ? `ABORT ${f.abort.at - offAt} ms after it` : 'none'})`);
      if (!f.ended) peerSn(f);
      await waitFor(() => f.abort, 3000, 'ABORT').catch(() => null);
      check(f.abort && f.abort.sinceDecode <= 100 && !f.abort.ptt, `ABORT ${f.abort ? `${f.abort.at - offAt} ms after our PTT OFF, ${f.abort.sinceDecode} ms after an SN` : 'never'} (wanted on that SN)`);
      await waitFor(() => idle(st), 5000, `${st.call} idle`).catch(() => null);
      fbEnd(st, f, s0);
    } finally { await fakeDone(st, f); }
  });

  await scenario('via-cap', 'T8: via 1 digi, no reply, the peer heard and our BUFFER falling all the time: extended up to 1 hop\'s cap (12 s), then ABORT on the next SN', async () => {
    const st = HP;
    const f = await fakeStation(st);
    let talk = null;
    try {
      await hopLinkVia(st, f, ['K1DIG']);
      const s0 = await hopStop(st, f, 280);
      talk = peerTalks(f, { start: 500, every: 1000, buffer: (i) => Math.max(1, 280 - 10 * (i + 1)) });
      const cap = HP_CAP_MS + HP_CAP_HOP_MS;
      await sleepUntil(s0 + cap - 300);
      check(!f.abort, `no ABORT before 1 hop's cap (${f.abort ? `ABORT ${secs(f.abort.at - s0)} after Stop` : `none, ${secs(Date.now() - s0)}`})`);
      await waitFor(() => f.abort, 4000, 'ABORT').catch(() => null);
      check(f.abort && f.abort.at - s0 >= cap && f.abort.at - s0 <= cap + 1200 && f.abort.sinceDecode <= 100,
        `ABORT ${f.abort ? `${secs(f.abort.at - s0)} after Stop, ${f.abort.sinceDecode} ms after an SN` : 'never'} (wanted on the first SN after ${secs(cap)})`);
      await talk.stop();
      await waitFor(() => idle(st), 5000, `${st.call} idle`).catch(() => null);
      fbEnd(st, f, s0);
    } finally { if (talk) await talk.stop(); await fakeDone(st, f); }
  });

  await scenario('via-ptt-heard', 'T9: via 1 digi, no reply, our PTT on at the 6 s timeout, the peer heard 3.6 s before its PTT OFF (under 1 hop\'s 4 s): not quiet, the gap path, ABORT on the peer\'s SN 1.5 s after it', async () => {
    const st = HP;
    const f = await fakeStation(st);
    try {
      await hopLinkVia(st, f, ['K1DIG']);
      const s0 = await hopStop(st, f, 280);
      await sleepUntil(s0 + 2900); peerSn(f); f.say('BUFFER 280');
      await sleepUntil(s0 + 5800); f.pttOn();
      await sleepUntil(s0 + 6500); f.pttOff();
      const offAt = Date.now();
      // 1.5 s: halfway between the unscaled 1 s and the 1-hop 2 s wait after our PTT OFF, so an unscaled wait would ABORT first
      await sleepUntil(offAt + 1500);
      check(!f.abort, `no ABORT at our PTT OFF (${f.abort ? `ABORT ${f.abort.at - offAt} ms after it` : 'none'})`);
      if (!f.ended) peerSn(f);
      await waitFor(() => f.abort, 3000, 'ABORT').catch(() => null);
      check(f.abort && f.abort.sinceDecode <= 100, `ABORT ${f.abort ? `${f.abort.at - offAt} ms after our PTT OFF, ${f.abort.sinceDecode} ms after an SN` : 'never'} (wanted on that SN)`);
      await waitFor(() => idle(st), 5000, `${st.call} idle`).catch(() => null);
      fbEnd(st, f, s0);
    } finally { await fakeDone(st, f); }
  });
}

async function main() {
  let fatal = null;
  try { await run(); } catch (err) { fatal = err; }
  finished = true;
  await Promise.all([A, B, D, GB, BL, FB, HP].map(stopOrtoo));
  mock.stop();
  Object.values(fakeVardes).forEach((x) => x.stop());
  fs.writeFileSync(path.join(workdir, 'mock-net.log'), `${mockLog.join('\n')}\n`);
  console.log('');
  for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name.padEnd(18)} ${r.title}  (${r.secs} s)`);
  if (fatal) console.log(`ERROR ${fatal.stack}`);
  const passed = results.filter((r) => r.ok).length;
  console.log(`\n${passed} passed, ${results.length - passed} failed (of ${results.length})${!fatal && passed === results.length ? ' - ALL PASS' : ''}`);
  console.log(`logs: ${workdir}`);
  process.exit(!fatal && passed === results.length ? 0 : 1);
}
main();
