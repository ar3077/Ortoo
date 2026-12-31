// varde-same-test.js: VardeFM behaviour is what it was at vara-fm-last.
//
// Ortoo drops VARA FM (vara-removal-proposal.txt); VardeFM must not change.
// Each session below drives one Ortoo on a fake VardeFM (tools/fake-modems.js)
// and a fake KISS port, twice: once with server.js (and what it loads) at
// BASELINE (default the tag vara-fm-last, tools/baseline.js) and once with the
// working tree. Per session it records, in order:
//   cmd    every command-port line Ortoo sent
//   data   every byte Ortoo wrote to the data port
//   kiss   every KISS frame Ortoo wrote
//   api    each request's status and answer
//   log    every log line (kind, text, tone, peer …; with updates applied)
//   rows   the Deliveries rows at the end and the statuses each went through
//   relay  GET /api/relay at the end
//   state  the state at the end (session, modem, kiss, …)
//   files  the received files (name, size)
// and compares the two. Times, durations, ids and the run's folder are
// normalised away; everything else must match. A difference passes only if
// EXPECTED lists it (session, part, a pattern its two values match) with the reason.
//
// Ports: fake VardeFM 9960/9961, fake KISS 9962, Ortoo HTTP 3460; 9965/9966/9967
// stay closed (a modem that isn't running).
//
//   node tools/varde-same-test.js [--only s1,s2] [--rev <rev>] [workdir]
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const http = require('http');
const zlib = require('zlib');
const { spawn } = require('child_process');
const { fakeVarde, sleep } = require('./fake-modems');
const { baselineAt } = require('./baseline');

const REPO = path.join(__dirname, '..');
const SERVER_JS = path.join(REPO, 'server.js');
const CALL = 'N0VSM';
const PEER = 'K1PER';
const ABSENT = 'K1ABS';
const CMD = 9960;
const KISS = 9962;
const DEAD = 9965; // nothing listens on 9965/9966/9967
const HTTP = 3460;

const args = process.argv.slice(2);
const argOf = (n) => { const i = args.indexOf(n); return i === -1 ? null : args[i + 1]; };
const only = argOf('--only') ? argOf('--only').split(',') : null;
const BASELINE = argOf('--rev') || 'vara-fm-last';
const workdir = args.find((a, i) => !a.startsWith('--') && !['--only', '--rev'].includes(args[i - 1]))
  || fs.mkdtempSync(path.join(os.tmpdir(), 'ortoo-vardesame-'));

const t0 = Date.now();
const out = (...p) => console.log(`[${String(((Date.now() - t0) / 1000).toFixed(1)).padStart(6)} s]`, ...p);

// Differences that are meant (vara-removal-proposal.txt 3.2a: with no modem
// detected, Ortoo used VARA FM's capabilities and wording; now VardeFM's). Each:
//   { session, part, match: (baselineValue, nowValue) => bool, why }
// part is one of the recorded parts; the values are that part's whole lists.
// changed(swaps) matches only if now is baseline with exactly these swaps:
// [was, now] replaces the element was (string) with now; [null, now] adds now
// before the element given as its third item (or at the end). A RegExp now
// must match the whole element.
const changed = (swaps) => (x, y) => {
  const want = x.slice();
  const fit = [];
  for (const [was, now, before] of swaps) {
    if (was !== null) {
      const i = want.indexOf(was);
      if (i === -1) return false;
      want[i] = now;
    } else {
      const i = before === undefined ? want.length : want.indexOf(before);
      if (i === -1) return false;
      want.splice(i, 0, now);
    }
  }
  if (want.length !== y.length) return false;
  return want.every((w, i) => (w instanceof RegExp ? new RegExp(`^(?:${w.source})$`).test(y[i]) : w === y[i]));
};
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const VARA_REFUSED = 'Connection refused at 127.0.0.1:9965 (command port). Nothing is accepting connections there. VARA FM only serves ONE program at a time: close VARA Chat (or Winlink/any other app using VARA), and check the port numbers in VARA FM → Settings → TCP Ports.';
const VARDE_NOT_LISTENING = 'Nothing is listening on 127.0.0.1:9965 (command port). Is the modem (VardeFM) running? Check the modem host and ports in Settings.';
const sysLine = (text) => JSON.stringify({ id: '<t>', kind: 'sys', text, ts: '<t>' });
const NO_KISS = '{"error":"Not available on this modem (no KISS port answering at 127.0.0.1:9967)"}';
const QUEUED_LOG = '{"delivery":"<t>","fileName":"off-to.txt","id":"<t>","kind":"sys","text":"File off-to.txt (16 B) queued for K1PER","ts":"<t>"}';
const QUEUED_ROW = new RegExp(esc('{"day":"') + '\\d{4}-\\d\\d-\\d\\d' + esc('","dir":"tx","hop":"K1PER","id":"<t>","name":"off-to.txt","path":"<dir>\\\\files\\\\Sent\\\\off-to.txt","peer":"K1PER","size":16,"status":"queued","text":"Queued for K1PER","tone":"pending","ts":"<t>","via":[]} went queued'));
const QUEUED_RELAY = '{"items":[{"attempts":0,"deliveryId":"<t>","dest":"K1PER","id":"<t>","kind":"file","msgid":"<t>","name":"off-to.txt","nextAt":"<t>","nextHop":"K1PER","origin":"N0VSM","own":true,"prevHop":null,"size":16,"status":"queued"}],"job":null}';
const SENDFILE_SWAPS = [
  ['sendfile to: POST /api/sendfile -> 409 {"error":"No active link"}', 'sendfile to: POST /api/sendfile -> 200 {"ok":true,"queued":true}'],
  ['sendfile: POST /api/sendfile -> 409 {"error":"No active link"}', 'sendfile: POST /api/sendfile -> 400 {"error":"Enter the station to send to (To)"}'],
  ['relay: GET /api/relay -> 200 {"items":[],"job":null}', `relay: GET /api/relay -> 200 ${QUEUED_RELAY}`],
];
const WHY_FILE = 'with no modem detected a Send File with To is queued as on VardeFM (store-and-forward), not refused as on VARA FM; without To: "Enter the station…"';
const stateWith = (x, y, f) => x.length === 1 && y.length === 1 && JSON.stringify(f(JSON.parse(x[0]))) === y[0];
// (p018 round 2) settings answers also carry the Comms monitor and the panel heights, at their defaults.
const WHY_PANELS = 'p018 round 2: settings answers also carry showMonitor (false), onFreqHeightPct and monitorHeightPct (null), page-only keys; each heard station has lastOn (what it was last heard on, for On frequency)';
const LAST_ON = ['Connection', 'Ping', 'Broadcast', 'CQ', 'Digipeater', 'Other'];
const heardAns = (v) => { const m = / \/api\/heard -> 200 (\[.*\])$/.exec(v); try { return m ? JSON.parse(m[1]) : null; } catch { return null; } };
const PANEL_DEFAULTS = { showMonitor: false, onFreqHeightPct: null, monitorHeightPct: null };
const settingsAns = (v) => { const m = / \/api\/settings -> 200 (\{.*\})$/.exec(v); try { return m ? JSON.parse(m[1]) : null; } catch { return null; } };
const panelKeys = (x, y) => x.length === y.length && x.some((v, i) => v !== y[i]) && x.every((v, i) => {
  if (y[i] === v) return true;
  const ha = heardAns(v); const hb = heardAns(y[i]);
  if (ha && hb) return ha.length === hb.length && hb.every((e, j) => { const { lastOn, ...rest } = e; return LAST_ON.includes(lastOn) && JSON.stringify(rest) === JSON.stringify(ha[j]); });
  const a = settingsAns(v); const b = settingsAns(y[i]);
  if (!a || !b || v.split(' -> ')[0] !== y[i].split(' -> ')[0]) return false;
  if (Object.entries(PANEL_DEFAULTS).some(([k, d]) => !(k in b) || b[k] !== d || k in a)) return false;
  const rest = { ...b }; for (const k of Object.keys(PANEL_DEFAULTS)) delete rest[k];
  return JSON.stringify(rest) === JSON.stringify(a); // (fix2) the default scheme Dark Blue again, as in VardeFM's
});
const EXPECTED = [
  { session: 'kiss', part: 'api', why: WHY_PANELS, match: panelKeys },
  { session: 'via', part: 'api', why: WHY_PANELS, match: panelKeys },
  { session: 'offline', part: 'api', why: `VardeFM wording and answers when no modem was ever detected; ${WHY_FILE}`,
    match: (x, y) => changed([
      [x[0], x[0] && x[0].split(VARA_REFUSED).join(VARDE_NOT_LISTENING)],
      ['cq: POST /api/cq -> 409 {"error":"CQ needs the VARA KISS port or the modem command port, and neither is connected."}', `cq: POST /api/cq -> 409 ${NO_KISS}`],
      ['broadcast: POST /api/broadcast -> 409 {"error":"VARA KISS port (127.0.0.1:9967) is not connected, so an unconnected broadcast can\'t be sent."}', `broadcast: POST /api/broadcast -> 409 ${NO_KISS}`],
      ...SENDFILE_SWAPS,
    ])(x, y) && x[0].includes(VARA_REFUSED) },
  { session: 'offline', part: 'log', why: `the connection error in VardeFM's wording; ${WHY_FILE}`,
    match: changed([[sysLine(`${VARA_REFUSED} Retrying every 5 s…`), sysLine(`${VARDE_NOT_LISTENING} Retrying every 5 s…`)], [null, QUEUED_LOG, sysLine('Link aborted')]]) },
  { session: 'offline', part: 'rows', why: WHY_FILE, match: changed([[null, QUEUED_ROW]]) },
  { session: 'offline', part: 'relay', why: WHY_FILE, match: changed([['{"items":[],"job":null}', QUEUED_RELAY]]) },
  { session: 'offline', part: 'state', why: `the connection error in VardeFM's wording; ${WHY_FILE}`,
    match: (x, y) => stateWith(x, y, (s) => (s.varaError === VARA_REFUSED ? { ...s, relayQueue: 1, varaError: VARDE_NOT_LISTENING } : null)) },
  { session: 'offline-after', part: 'kiss', why: 'CQ with no modem detected is VardeFM\'s KISS frame (port 0, 6-character address), not VARA FM\'s (port 1, 7)',
    match: changed([['c00186a24040404040609c60aca69a40406103f0c0', 'c00086a240404040609c60aca69a406103f0c0']]) },
  { session: 'offline-after', part: 'api', why: `CQ answered as on VardeFM (digis); ${WHY_FILE}`,
    match: changed([['cq: POST /api/cq -> 200 {"ok":true,"via":"kiss"}', 'cq: POST /api/cq -> 200 {"digis":[],"ok":true,"via":"kiss"}'], ...SENDFILE_SWAPS]) },
  { session: 'offline-after', part: 'log', why: WHY_FILE, match: changed([[null, QUEUED_LOG, sysLine('Link aborted')]]) },
  { session: 'offline-after', part: 'rows', why: WHY_FILE, match: changed([[null, QUEUED_ROW]]) },
  { session: 'offline-after', part: 'relay', why: WHY_FILE, match: changed([['{"items":[],"job":null}', QUEUED_RELAY]]) },
  { session: 'offline-after', part: 'state', why: WHY_FILE,
    match: (x, y) => stateWith(x, y, (s) => ({ ...s, relayQueue: 1 })) },
];

// ------------------------------------------------------------------ helpers --

function noise(n, seed = 1) {
  const b = Buffer.alloc(n);
  let x = seed * 2654435761 >>> 0;
  for (let i = 0; i < n; i++) { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; b[i] = x & 0xff; }
  return b;
}
// The file frame as Ortoo puts it on the air (server.js encodeFileFrame).
function fileFrame(name, data) {
  const payload = zlib.deflateRawSync(Buffer.concat([Buffer.from(`${name}#`, 'utf8'), data]));
  return Buffer.concat([Buffer.from(`${payload.length}#`, 'latin1'), payload]);
}
const crcOf = (data) => zlib.crc32(data).toString(16).padStart(8, '0');

// AX.25 UI frame, 6-character addresses, in a KISS type-0 frame.
// digis: [{ call, h }] (h: already repeated).
function uiFrame(dest, src, text, digis = []) {
  const addr = (c, last, hBit) => {
    const [base, ssid = '0'] = c.split('-');
    const b = Buffer.alloc(7, 0x40);
    for (let i = 0; i < base.length; i++) b[i] = base.charCodeAt(i) << 1;
    b[6] = 0x60 | ((Number(ssid) & 0x0f) << 1) | (last ? 1 : 0) | (hBit ? 0x80 : 0);
    return b;
  };
  const parts = [addr(dest, false, false), addr(src, !digis.length, false)];
  digis.forEach((d, i) => parts.push(addr(d.call, i === digis.length - 1, d.h)));
  const ax = Buffer.concat([...parts, Buffer.from([0x03, 0xf0]), Buffer.from(text, 'utf8')]);
  const o = [0xc0, 0x00];
  for (const x of ax) { if (x === 0xc0) o.push(0xdb, 0xdc); else if (x === 0xdb) o.push(0xdb, 0xdd); else o.push(x); }
  o.push(0xc0);
  return Buffer.from(o);
}

// A fake KISS port: records each frame Ortoo writes (hex, FEND to FEND).
function fakeKiss(port) {
  const k = { frames: [], sock: null, server: null };
  k.server = net.createServer((sock) => {
    if (k.sock) k.sock.destroy();
    k.sock = sock;
    let buf = Buffer.alloc(0);
    sock.on('error', () => {});
    sock.on('data', (d) => {
      buf = Buffer.concat([buf, d]);
      let end;
      while ((end = buf.indexOf(0xc0, 1)) !== -1) {
        const body = buf.subarray(buf[0] === 0xc0 ? 1 : 0, end);
        buf = buf.subarray(end);
        if (body.length) k.frames.push(Buffer.concat([Buffer.from([0xc0]), body, Buffer.from([0xc0])]).toString('hex'));
      }
    });
  }).listen(port, '127.0.0.1');
  k.send = (b) => { if (k.sock && !k.sock.destroyed) k.sock.write(b); };
  k.reset = () => { k.frames = []; };
  k.stop = () => { if (k.sock) k.sock.destroy(); k.server.close(); };
  return k;
}

function api(method, p, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : Buffer.isBuffer(body) ? body : Buffer.from(JSON.stringify(body));
    const req = http.request({
      host: '127.0.0.1', port: HTTP, path: p, method,
      headers: { ...(data ? { 'Content-Length': data.length } : {}), ...(Buffer.isBuffer(body) ? {} : { 'Content-Type': 'application/json' }), ...headers },
    }, (res) => {
      let txt = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { txt += c; });
      res.on('end', () => { let json = null; try { json = JSON.parse(txt); } catch { /* not JSON */ } resolve({ status: res.statusCode, json, txt }); });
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

// ------------------------------------------------------------------- Ortoo --

let finished = false;
const st = { proc: null, gen: 0 };
function startOrtoo(serverJs, dir, extra = {}, { cmdPort = CMD, kissPort = KISS, scale = '1' } = {}) {
  st.dir = dir;
  st.files = path.join(dir, 'files');
  fs.mkdirSync(st.files, { recursive: true });
  st.settingsPath = path.join(dir, 'settings.json');
  if (!fs.existsSync(st.settingsPath) || extra.__fresh !== false) {
    const { __fresh, ...rest } = extra;
    fs.writeFileSync(st.settingsPath, JSON.stringify({
      callsign: CALL, varaHost: '127.0.0.1', varaCmdPort: cmdPort, varaDataPort: cmdPort + 1,
      httpPort: HTTP, listen: true, modem: 'auto', saveLog: false, autoDisconnectAfterFile: false,
      downloadDir: st.files, relayFiles: true, kissHost: '127.0.0.1', kissPort, ...rest,
    }, null, 2));
  }
  st.logs = new Map();
  st.rows = new Map();
  st.hist = new Map();
  st.state = null;
  const o = fs.openSync(path.join(dir, 'server.out'), 'a');
  st.proc = spawn(process.execPath, [serverJs], {
    env: { ...process.env, ORTOO_SETTINGS: st.settingsPath, PORT: String(HTTP), ORTOO_TIME_SCALE: scale },
    stdio: ['ignore', o, o],
    windowsHide: true,
  });
  watch();
}
function stopOrtoo() {
  return new Promise((resolve) => {
    const p = st.proc;
    st.gen++;
    if (!p || p.exitCode !== null || p.signalCode !== null) { resolve(); return; }
    p.once('exit', () => resolve());
    p.kill();
  });
}
function watch() {
  const gen = (st.gen = st.gen + 1);
  const retry = () => { if (!finished && st.gen === gen) setTimeout(() => { if (st.gen === gen) watch(); }, 200); };
  const req = http.get({ host: '127.0.0.1', port: HTTP, path: '/api/events' }, (res) => {
    let buf = '';
    res.setEncoding('utf8');
    res.on('data', (chunk) => {
      if (st.gen !== gen) return;
      buf += chunk;
      let i;
      while ((i = buf.indexOf('\n\n')) !== -1) {
        const block = buf.slice(0, i);
        buf = buf.slice(i + 2);
        const ev = /^event: (.*)$/m.exec(block);
        const data = /^data: (.*)$/m.exec(block);
        if (!ev || !data) continue;
        const d = JSON.parse(data[1]);
        const row = (e) => {
          st.rows.set(e.id, e);
          const h = st.hist.get(e.id) || [];
          if (h[h.length - 1] !== e.status) h.push(e.status);
          st.hist.set(e.id, h);
        };
        if (ev[1] === 'init') { st.state = d.state; for (const e of d.deliveries || []) row(e); for (const l of d.log || []) st.logs.set(l.id, l); }
        if (ev[1] === 'state') st.state = d;
        if (ev[1] === 'log') st.logs.set(d.id, d);
        if (ev[1] === 'logupdate') st.logs.set(d.id, d);
        if (ev[1] === 'delivery') row(d);
      }
    });
    res.on('end', retry);
    res.on('error', retry);
  });
  req.on('error', retry);
}
const online = () => !!st.state && st.state.vara === 'online' && !!st.state.modem && st.state.modem.name === 'VardeFM';
const kissUp = () => !!st.state && st.state.kiss === 'online';
const idle = () => !!st.state && st.state.session === 'idle';
const connected = () => !!st.state && st.state.session === 'connected';
const rowOf = (name, dir = 'tx') => [...st.rows.values()].find((e) => e.name === name && e.dir === dir) || null;

// ------------------------------------------------------------ recording --

// Times, durations and the run's own folder out of a string.
function normText(s, dir) {
  let t = String(s);
  for (const d of [dir, dir.replace(/\\/g, '/'), dir.replace(/\\/g, '\\\\')]) t = t.split(d).join('<dir>');
  return t
    .replace(/\d{4}-\d\d-\d\d[T ][\d:.]+Z?/g, '<when>')
    .replace(/\b\d{1,2}:\d\d(:\d\d)?\b/g, '<hh:mm>')
    .replace(/\b\d+(\.\d+)? ?ms\b/g, '<n> ms')
    .replace(/\b\d+\.\d+ ?s\b/g, '<n.n> s');
}
const TIME_KEYS = /^(id|delivery|ts|at|time|since|createdAt|updatedAt|nextAt|startedAt|deliveryId|msgid|txAt|lastAt|lastReportAt|firstAt|until|due)$/;
function norm(v, dir, key = '') {
  if (TIME_KEYS.test(key) && v !== null && v !== undefined) return '<t>';
  if (typeof v === 'number') return v > 1e12 ? '<t>' : v;
  if (typeof v === 'string') return normText(v, dir);
  if (Array.isArray(v)) return v.map((x) => norm(x, dir));
  if (v && typeof v === 'object') {
    const o = {};
    for (const k of Object.keys(v).sort()) o[k] = norm(v[k], dir, k);
    return o;
  }
  return v;
}

// One session's record, filled by the session and by finish().
function newRecord() {
  return { cmd: [], data: [], kiss: [], api: [], log: [], rows: [], relay: [], state: [], files: [] };
}
async function call(rec, label, method, p, body, headers) {
  const r = await api(method, p, body, headers);
  rec.api.push(`${label}: ${method} ${p} -> ${r.status} ${JSON.stringify(norm(r.json === null ? r.txt : r.json, st.dir))}`);
  return r;
}
const sendFile = (rec, label, name, data, to) => call(rec, label, 'POST', '/api/sendfile', data, {
  'Content-Type': 'application/octet-stream', 'X-Filename': encodeURIComponent(name), ...(to ? { 'X-To': to } : {}),
});
const STATE_KEYS = ['session', 'peer', 'vara', 'varaError', 'kiss', 'modem', 'busy', 'ptt', 'buffer', 'closing', 'relayQueue'];
async function finish(rec, f, k) {
  await sleep(500);
  if (f) { rec.cmd.push(...f.lines.map((x) => x.l)); rec.data.push(Buffer.concat(f.data).toString('hex')); }
  if (k) rec.kiss.push(...k.frames);
  rec.log.push(...[...st.logs.values()].sort((a, b) => a.id - b.id).map((l) => JSON.stringify(norm(l, st.dir))));
  const rows = [...st.rows.values()].sort((a, b) => (a.ts - b.ts) || String(a.name).localeCompare(String(b.name)));
  rec.rows.push(...rows.map((r) => `${JSON.stringify(norm(r, st.dir))} went ${(st.hist.get(r.id) || []).join(' > ')}`));
  const rl = await api('GET', '/api/relay').catch(() => null);
  rec.relay.push(JSON.stringify(norm(rl && rl.json, st.dir)));
  const s = st.state || {};
  rec.state.push(JSON.stringify(norm(Object.fromEntries(STATE_KEYS.map((x) => [x, s[x] === undefined ? null : s[x]])), st.dir)));
  for (const n of fs.readdirSync(st.files).sort()) {
    const p = path.join(st.files, n);
    if (fs.statSync(p).isFile()) rec.files.push(`${n} ${fs.statSync(p).size}`);
  }
}

// ---------------------------------------------------------------- sessions --
//
// Each: async (ctx) where ctx = { rec, f, k, start(extra, opts), restart(extra) }.
// The fakes are reset and Ortoo started fresh (online, KISS up) before it runs.

let F = null; // fake VardeFM
let K = null; // fake KISS port

async function linkUp(rec, f, { vias = [] } = {}) {
  await call(rec, 'connect', 'POST', '/api/connect', { callsign: PEER, via1: vias[0], via2: vias[1] });
  await waitFor(() => f.calling, 3000, 'CONNECT');
  f.reset2(); // a new session: the last one's end is over
  f.connected(CALL, PEER);
  await waitFor(connected, 3000, 'connected');
  await sleep(800);
}
async function linkDown(rec) {
  await call(rec, 'disconnect', 'POST', '/api/disconnect', {});
  await waitFor(idle, 8000, 'idle');
  await sleep(800);
}

const SESSIONS = [
  { name: 'startup', title: 'online: the command lines, the KISS connect, the state', async run({ rec }) {
    await call(rec, 'heard', 'GET', '/api/heard');
    await sleep(1000);
  } },

  { name: 'chat', title: 'Connect, a line each way, S/N, Disconnect', async run({ rec, f }) {
    await linkUp(rec, f);
    await call(rec, 'send', 'POST', '/api/send', { text: 'hello there' });
    await sleep(500);
    f.sendChat('73 de K1PER');
    await sleep(500);
    f.say('SN 12.0');
    await sleep(300);
    f.sendChat('second line');
    await sleep(500);
    await linkDown(rec);
  } },

  { name: 'file-tx', title: 'a file on the link: sent, the peer\'s \\x01ACK, Delivered', async run({ rec, f }) {
    const data = noise(3000, 7);
    await linkUp(rec, f);
    await sendFile(rec, 'sendfile', 'out.bin', data);
    await waitFor(() => (rowOf('out.bin') || {}).status === 'awaiting', 8000, 'awaiting').catch(() => null);
    await sleep(300);
    f.sendChat(`\x01ACK ${crcOf(data)} ${data.length} out.bin`);
    await waitFor(() => (rowOf('out.bin') || {}).status === 'delivered', 5000, 'delivered').catch(() => null);
    await sleep(500);
    await linkDown(rec);
  } },

  { name: 'file-rx', title: 'a file from the peer: saved, our \\x01ACK, the peer\'s Disc', async run({ rec, f }) {
    await linkUp(rec, f);
    await f.rxScript([fileFrame('in.txt', Buffer.from('hello file\n'.repeat(60)))]);
    await waitFor(() => rowOf('in.txt', 'rx'), 8000, 'the received row').catch(() => null);
    await sleep(1000);
    await f.peerDisc({ dataFirst: false });
    await waitFor(idle, 8000, 'idle');
    await sleep(800);
  } },

  { name: 'stop', title: 'Stop / Cancel / Disconnect in each state', async run({ rec, f }) {
    // Stop while calling: ABORT.
    await call(rec, 'connect absent', 'POST', '/api/connect', { callsign: ABSENT });
    await waitFor(() => f.calling, 3000, 'CONNECT');
    await sleep(500);
    await call(rec, 'stop calling', 'POST', '/api/abort', {});
    await waitFor(idle, 5000, 'idle');
    await sleep(1000);
    // Stop on a live link: DISCONNECT, the peer answers.
    await linkUp(rec, f);
    await call(rec, 'stop linked', 'POST', '/api/abort', {});
    await waitFor(idle, 8000, 'idle');
    await sleep(800);
    // Disconnect, force: ABORT.
    await linkUp(rec, f);
    await call(rec, 'force', 'POST', '/api/disconnect', { force: true });
    await waitFor(idle, 8000, 'idle');
    await sleep(800);
    // Cancel a call.
    await call(rec, 'connect absent 2', 'POST', '/api/connect', { callsign: ABSENT });
    await waitFor(() => f.calling, 3000, 'CONNECT');
    await sleep(500);
    await call(rec, 'cancel', 'POST', '/api/call/cancel', {});
    await waitFor(idle, 5000, 'idle');
    await sleep(1000);
    // Disconnect unanswered, then the second press.
    await linkUp(rec, f);
    f.answerDisconnect = false;
    await call(rec, 'disconnect unanswered', 'POST', '/api/disconnect', {});
    await sleep(1500);
    await call(rec, 'disconnect again', 'POST', '/api/disconnect', {});
    await sleep(1500);
    if (f.linked) f.down();
    await waitFor(idle, 8000, 'idle');
    await sleep(800);
  } },

  { name: 'queue', title: 'queued files: a call the modem gives up (counted, retry, Cancel); one delivered', scale: '0.05', async run({ rec, f }) {
    // The modem gives up on an unanswered call 1.5 s after its CONNECT.
    let seen = 0;
    const giveUp = setInterval(() => {
      const n = f.connects.filter((c) => c.peer === ABSENT).length;
      if (n > seen) { seen = n; setTimeout(() => { if (f.calling && !f.linked) { f.calling = false; f.say('DISCONNECTED'); } }, 1500); }
    }, 50);
    try {
      await sendFile(rec, 'queue absent', 'q1.txt', Buffer.from('queued for the absent station\n'), ABSENT);
      await waitFor(() => f.connects.some((c) => c.peer === ABSENT), 10000, 'the call to K1ABS');
      await waitFor(() => /next try/.test((rowOf('q1.txt') || {}).text || ''), 10000, 'next try').catch(() => null);
      await sleep(500);
      const items = ((await api('GET', '/api/relay')).json || {}).items || [];
      const it = items.find((i) => i.name === 'q1.txt');
      await call(rec, 'cancel item', 'POST', '/api/relay/cancel', { id: it && it.deliveryId });
      await sleep(800);
      // A queued file that goes: the call is answered, the file sent and acknowledged.
      f.autoAnswer = new Set([PEER]);
      const data = Buffer.from('queued and delivered\n'.repeat(20));
      await sendFile(rec, 'queue peer', 'q2.txt', data, PEER);
      await waitFor(() => (rowOf('q2.txt') || {}).status === 'awaiting', 15000, 'q2 awaiting').catch(() => null);
      await sleep(300);
      f.sendChat(`\x01ACK ${crcOf(data)} ${data.length} q2.txt`);
      await waitFor(() => (rowOf('q2.txt') || {}).status === 'delivered', 5000, 'q2 delivered').catch(() => null);
      await waitFor(idle, 15000, 'idle').catch(() => null);
      if (!idle()) await linkDown(rec);
      await sleep(1000);
    } finally { clearInterval(giveUp); }
  } },

  { name: 'kiss', title: 'KISS: CQ and Broadcast (plain, via, a bad call, CQ via), frames heard, a digipeat', settings: { relayBroadcasts: true }, async run({ rec, k, f }) {
    for (const [what, fr] of [
      ['cq', uiFrame('CQ', 'W6ABC', '')],
      ['all', uiFrame('ALL', 'W6ABC', 'hello all')],
      ['to us', uiFrame(CALL, 'W6ABC', 'hi there')],
      ['aprs', uiFrame('APRS', 'W6ABC', '!4903.50N/07201.75W-')],
      ['repeated', uiFrame('ALL', 'W6DEF', 'came through', [{ call: 'W6ABC', h: true }])],
      ['digi us', uiFrame('ALL', 'W6GHI', 'relay me', [{ call: CALL, h: false }])],
    ]) { rec.api.push(`kiss in: ${what}`); k.send(fr); await sleep(700); }
    await sleep(3000);
    await call(rec, 'cq', 'POST', '/api/cq', {});
    await sleep(500);
    await call(rec, 'broadcast', 'POST', '/api/broadcast', { text: 'line one\nline two' });
    await sleep(500);
    await call(rec, 'broadcast via', 'POST', '/api/broadcast', { text: 'via test', via1: 'W6ABC' });
    await sleep(500);
    await call(rec, 'broadcast 7', 'POST', '/api/broadcast', { text: 'x', via1: 'KD9ABCD' });
    await call(rec, 'settings vias', 'POST', '/api/settings', { broadcastVias: ['W6ABC', 'W6DEF'] });
    await sleep(300);
    await call(rec, 'cq via', 'POST', '/api/cq', {});
    await sleep(1500);
    await call(rec, 'heard', 'GET', '/api/heard');
    // Connected: CQ goes on the link.
    await linkUp(rec, f);
    await call(rec, 'cq linked', 'POST', '/api/cq', {});
    await sleep(500);
    await call(rec, 'broadcast linked', 'POST', '/api/broadcast', { text: 'while linked' });
    await sleep(500);
    await linkDown(rec);
  } },

  { name: 'via', title: 'Connect via on 0.3.2, the route; Connect via refused on 0.3.1', async run({ rec, f, restart }) {
    await linkUp(rec, f, { vias: ['W6ABC'] });
    f.sendChat('\x01VIA W6ABC');
    await sleep(800);
    await linkDown(rec);
    await call(rec, 'recent', 'GET', '/api/settings');
    f.version = 'VardeFM 0.3.1';
    await restart();
    await call(rec, 'connect via 0.3.1', 'POST', '/api/connect', { callsign: PEER, via1: 'W6ABC' });
    await sleep(1000);
    if (f.calling) { f.say('WRONG'); f.calling = false; }
    await sleep(1000);
    await call(rec, 'connect direct 0.3.1', 'POST', '/api/connect', { callsign: PEER });
    await waitFor(() => f.calling, 3000, 'CONNECT');
    f.reset2();
    f.connected(CALL, PEER);
    await waitFor(connected, 3000, 'connected');
    await sleep(800);
    await linkDown(rec);
  } },

  { name: 'levels', title: 'the Audio level check: LEVELS on and off', async run({ rec, f }) {
    await call(rec, 'levels on', 'POST', '/api/levels', { id: 'tab1', on: true });
    await sleep(800);
    f.say('LEVELS -20.5 -18.0');
    await sleep(500);
    await call(rec, 'levels off', 'POST', '/api/levels', { id: 'tab1', on: false });
    await sleep(800);
  } },

  // VardeFM sends PENDING before an incoming CONNECTED (field logs, 0.3.2-ortoo.1
  // and .4); CANCELPENDING is the protocol's "that call did not complete".
  { name: 'incoming', title: 'an incoming call: PENDING, CANCELPENDING, PENDING, CONNECTED, a line each way, Disconnect', async run({ rec, f }) {
    f.say('PENDING');
    await sleep(300);
    f.say('CANCELPENDING');
    await sleep(500);
    f.say('PENDING');
    await sleep(300);
    f.reset2();
    f.linked = true;
    f.say(`CONNECTED ${PEER} ${CALL} NARROW`);
    await waitFor(connected, 3000, 'connected');
    await sleep(800);
    f.sendChat('hello from the caller');
    await sleep(500);
    await call(rec, 'send', 'POST', '/api/send', { text: 'answer from us' });
    await sleep(800);
    await linkDown(rec);
  } },

  { name: 'afterfile', title: 'disconnect after a file, sent and received', settings: { autoDisconnectAfterFile: true }, async run({ rec, f }) {
    const data = noise(2000, 9);
    await linkUp(rec, f);
    await sendFile(rec, 'sendfile', 'af.bin', data);
    await waitFor(() => (rowOf('af.bin') || {}).status === 'awaiting', 8000, 'awaiting').catch(() => null);
    await sleep(300);
    f.sendChat(`\x01ACK ${crcOf(data)} ${data.length} af.bin`);
    await waitFor(idle, 15000, 'idle').catch(() => null);
    if (!idle()) await linkDown(rec);
    await sleep(1000);
    await linkUp(rec, f);
    await f.rxScript([fileFrame('af-in.txt', Buffer.from('after file\n'.repeat(30)))]);
    await waitFor(idle, 15000, 'idle').catch(() => null);
    if (!idle()) await linkDown(rec);
    await sleep(1000);
  } },

  { name: 'drop', title: 'the modem connection drops on a live link and comes back', async run({ rec, f }) {
    await linkUp(rec, f);
    f.kick();
    f.linked = false;
    await sleep(500);
    await waitFor(online, 20000, 'online again');
    await sleep(1500);
    await call(rec, 'state', 'GET', '/api/state');
  } },

  // No modem at all (first run: nothing detected yet), then the same requests.
  { name: 'offline', title: 'no modem running (first run): the lines and every request\'s answer', offline: true, async run({ rec }) {
    await sleep(4000);
    await offlineRequests(rec);
  } },

  // VardeFM was detected, then its ports closed.
  { name: 'offline-after', title: 'VardeFM detected, then gone: the lines and every request\'s answer', async run({ rec, f }) {
    f.refuse = true;
    f.kick();
    // Its first retry clears the detected modem (state.modem null): what is left is the fallback.
    await waitFor(() => st.state && st.state.vara !== 'online' && !st.state.modem, 15000, 'offline, no modem');
    await sleep(500);
    await offlineRequests(rec);
  } },
];

async function offlineRequests(rec) {
  await call(rec, 'state', 'GET', '/api/state');
  await call(rec, 'cq', 'POST', '/api/cq', {});
  await call(rec, 'broadcast', 'POST', '/api/broadcast', { text: 'anyone' });
  await call(rec, 'connect', 'POST', '/api/connect', { callsign: PEER });
  await call(rec, 'connect via', 'POST', '/api/connect', { callsign: PEER, via1: 'W6ABC' });
  await sendFile(rec, 'sendfile to', 'off-to.txt', Buffer.from('offline with To\n'), PEER);
  await sendFile(rec, 'sendfile', 'off.txt', Buffer.from('offline\n'));
  await call(rec, 'send', 'POST', '/api/send', { text: 'nobody' });
  await call(rec, 'stop', 'POST', '/api/abort', {});
  await call(rec, 'relay', 'GET', '/api/relay');
  await sleep(1500);
}

// One session on one server.js: a record.
async function runOnce(s, serverJs, tag) {
  const rec = newRecord();
  const dir = path.join(workdir, s.name, tag);
  fs.mkdirSync(dir, { recursive: true });
  F.reset();
  Object.assign(F, { calling: false, linked: false, version: null, refuse: false, autoAnswer: null });
  F.reset2();
  K.reset();
  const opts = { scale: s.scale || '1', ...(s.offline ? { cmdPort: DEAD, kissPort: DEAD + 2 } : {}) };
  startOrtoo(serverJs, dir, s.settings || {}, opts);
  if (!s.offline) {
    await waitFor(() => online() && kissUp(), 20000, 'online with KISS');
    await sleep(1500);
  } else {
    await waitFor(() => st.state, 10000, 'the server');
  }
  const restart = async () => {
    await stopOrtoo();
    F.lines.push({ l: '(restart)', at: Date.now() });
    startOrtoo(serverJs, dir, { __fresh: false }, opts);
    await waitFor(() => online() && kissUp(), 20000, 'online again with KISS');
    await sleep(1500);
  };
  let err = null;
  try { await s.run({ rec, f: F, k: K, restart }); } catch (e) { err = e; }
  await finish(rec, s.offline ? null : F, s.offline ? null : K);
  await stopOrtoo();
  return { rec, err };
}

// ---------------------------------------------------------------- compare --

function firstDiff(a, b) {
  const n = Math.max(a.length, b.length);
  for (let i = 0; i < n; i++) if (a[i] !== b[i]) return i;
  return -1;
}
const clip = (s, n = 400) => (s === undefined ? '(none)' : s.length > n ? `${s.slice(0, n)}…` : s);

// State keys new since the tag, all null in these sessions, so they are taken out of this
// build's /api/state answers before comparing; a key missing or with any other value fails:
//   digi        (digi 4, the status bar's "Digipeater"): no digipeater runs
//   pttStuck    (stuck TX A): no PTT ON without its PTT OFF
//   modemAudio  (stuck TX B): no run.json, so no modem log is read
//   levelTest   (level test bursts): none started
//   digiActive  (digi indicator): no digipeater runs, so no repeats
//   modemOff    (Modem off): the modem is on
//   rxLevel     (recording level): no question (nothing learned; no run.json)
// A change that adds a key to /api/state must add it here, and run varde-same.
const STATE_LINE = 'state: GET /api/state -> 200 ';
const NEW_STATE_KEYS = ['digi', 'pttStuck', 'modemAudio', 'levelTest', 'digiActive', 'ping', 'cancelPending', 'update', 'modemOff', 'rxLevel', 'formsUpdate'];
function withoutDigi(api, fails) {
  return api.map((l) => {
    if (!l.startsWith(STATE_LINE)) return l;
    const j = JSON.parse(l.slice(STATE_LINE.length));
    if (!j.state) { fails.push(`no state: ${clip(l)}`); return l; }
    const bad = NEW_STATE_KEYS.filter((k) => j.state[k] !== null);
    if (bad.length) {
      fails.push(`${bad.map((k) => `state.${k} is ${k in j.state ? JSON.stringify(j.state[k]) : '(missing)'}`).join(', ')}, not null: ${clip(l)}`);
      return l;
    }
    for (const k of NEW_STATE_KEYS) delete j.state[k];
    return STATE_LINE + JSON.stringify(j);
  });
}

// (round 2, part 2) New since the tag too: LINKS ON after detection (the Comms Monitor's calls) and
// its answer, state.modem.caps.links. The fake modem answers OK, so caps.links must be true; both
// are taken out of this build's record before comparing. An online session must have sent LINKS ON.
function withoutLinks(rec, fails, offline) {
  const n = rec.cmd.filter((l) => l === 'LINKS ON').length;
  if (!offline && rec.cmd.length && n === 0) fails.push('LINKS ON was not sent after detection');
  rec.cmd = rec.cmd.filter((l) => l !== 'LINKS ON');
  const strip = (st, where) => {
    const caps = st && st.modem && st.modem.caps;
    if (!caps) return;
    if (caps.links !== true) fails.push(`${where}: state.modem.caps.links is ${JSON.stringify(caps.links)}, not true`);
    delete caps.links;
  };
  rec.state = rec.state.map((l, i) => { const j = JSON.parse(l); strip(j, `state[${i}]`); return JSON.stringify(j); });
  rec.api = rec.api.map((l, i) => {
    if (!l.startsWith(STATE_LINE)) return l;
    const j = JSON.parse(l.slice(STATE_LINE.length));
    strip(j.state, `api[${i}]`);
    return STATE_LINE + JSON.stringify(j);
  });
}

const results = [];
async function main() {
  out(`workdir ${workdir}`);
  const base = baselineAt(BASELINE, workdir);
  out(`baseline ${BASELINE} = ${base.sha}: ${base.file}`);
  F = fakeVarde(CMD, { goBox: false });
  K = fakeKiss(KISS);
  let fatal = null;
  try {
    for (const s of SESSIONS) {
      if (only && !only.includes(s.name)) continue;
      out(`--- ${s.name}: ${s.title}`);
      const s0 = Date.now();
      const a = await runOnce(s, base.file, 'baseline');
      const b = await runOnce(s, SERVER_JS, 'now');
      const fails = [];
      const notes = [];
      if (a.err) fails.push(`baseline run: ${a.err.message}`);
      if (b.err) fails.push(`this build's run: ${b.err.message}`);
      if (!s.offline && !b.rec.cmd.length) fails.push('nothing recorded on the command port');
      if (!b.rec.log.length) fails.push('no log lines recorded');
      b.rec.api = withoutDigi(b.rec.api, fails);
      withoutLinks(b.rec, fails, s.offline);
      for (const part of Object.keys(a.rec)) {
        const x = a.rec[part]; const y = b.rec[part];
        const i = firstDiff(x, y);
        if (i === -1) continue;
        const exp = EXPECTED.find((e) => e.session === s.name && e.part === part && e.match(x, y));
        const what = `${part}[${i}]: was ${clip(x[i])}\n          now ${clip(y[i])}`;
        if (exp) notes.push(`expected: ${what}\n          (${exp.why})`);
        else fails.push(what);
      }
      const counts = Object.entries(b.rec).map(([p, v]) => `${p} ${v.length}`).join(', ');
      out(`   recorded: ${counts}`);
      for (const n of notes) out(`   ${n}`);
      for (const x of fails) out(`   FAIL ${x}`);
      if (!fails.length) out('   ok   the same');
      fs.writeFileSync(path.join(workdir, s.name, 'record.json'), JSON.stringify({ baseline: a.rec, now: b.rec }, null, 1));
      results.push({ name: s.name, title: s.title, ok: !fails.length, secs: Math.round((Date.now() - s0) / 1000) });
    }
  } catch (err) { fatal = err; }
  finished = true;
  await stopOrtoo();
  F.stop();
  K.stop();
  console.log('');
  for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name.padEnd(14)} ${r.title}  (${r.secs} s)`);
  if (fatal) console.log(`ERROR ${fatal.stack}`);
  const passed = results.filter((r) => r.ok).length;
  console.log(`\n${passed} passed, ${results.length - passed} failed (of ${results.length})${!fatal && passed === results.length ? ' - ALL PASS' : ''}`);
  console.log(`logs: ${workdir}`);
  process.exit(!fatal && passed === results.length ? 0 : 1);
}
main();
