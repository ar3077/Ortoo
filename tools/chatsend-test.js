// chatsend-test.js — control characters in outgoing chat
//
//   node tools/chatsend-test.js [workdir] [--only name,prefix*,...] [--modem varde|vara]
//
// --only runs the cases named (a trailing * matches every name that starts so),
// --modem the server cases on one fake modem only (the page cases always run,
// on VardeFM).
//
// Typed or pasted chat can hold control characters (a pasted \x01, say). The
// receiver reads "<count> \x01" at a frame's start, or "<digits> \x01" later
// in the text, as a control frame, so Ortoo must not send them as they are.
// What goes out on POST /api/send and POST /api/broadcast (connected: chat
// frames; unconnected: KISS UI frames):
//   - CR / LF as before: /api/send turns each run into one space; Broadcast
//     splits lines on them.
//   - TAB, VT and FF: one space each (no collapsing of other spaces in /api/send).
//   - Every other C0 character (U+0000-U+0008, U+000E-U+001F), DEL (U+007F)
//     and C1 (U+0080-U+009F) removed. Code points, not bytes: the 0x80-0x9F
//     bytes inside UTF-8 characters are untouched.
//   - Then trim; a line that ends up empty is 400 "Empty message" with nothing
//     sent and no tx row (Broadcast: such a line is dropped like a blank one).
// The page cleans #message and #bc-text the same way as you type or paste,
// keeping the cursor, so the box (and Broadcast's count) is what goes out.
// Normal text is byte for byte what it was at BASELINE_REV, on both modems.
//
// Cases (server ones on a fake VardeFM and a fake VARA FM, a fresh Ortoo each):
//    1 ack-typed     "\x01ACK 1234abcd 10 x.txt" -> "21 ACK 1234abcd 10 x.txt"
//    2 mid-control   "hello 5 \x01SNR 9" -> "hello 5 SNR 9"
//    3 c0-del-c1     every C0 but TAB / LF / VT / FF / CR, DEL, U+0080 / 0085 / 009B / 009F removed
//    4 tab-vt-ff     TAB, VT, FF -> one space each ("a\t\tb" -> "a  b")
//    5 crlf          CR / LF runs -> one space, as today
//    6 only-controls "\x01\x02", "\x01 \x7f": 400 Empty message, no bytes, no tx row
//    7 edge-trim     "\x01 hi \x7f" -> "2 hi"
//    8 multibyte     é € 👩‍💻 ü, Ā ą ƀ (UTF-8 with 0x80-0x9F bytes), 日本語: unchanged bytes
//    9 bc-link       connected Broadcast: cleaned lines, an only-controls line dropped, counts right; all controls -> 400
//   10 bc-kiss       unconnected Broadcast: the same cleaning in the UI frame's info
//   11 baseline      normal traffic byte for byte against server.js at BASELINE_REV
//   12 page-paste    headless Edge: Ctrl+V / typing of text with controls into #message and #bc-text cleaned in the box, cursor kept
//   13 page-empty    a paste of only controls leaves #message empty; Enter sends nothing
//   14 page-count    #bc-text's count after a paste with controls matches what the server sends
//   15 cut-page-emoji     connected Broadcast, no spaces: the 500-character hard cut inside an emoji
//                         moves back to its start (499 / 500 / 1); no EF BF BD, the pages joined equal the text
//   16 cut-filename-emoji Send File: the 120-character name cut inside an emoji moves back (119), on
//                         the air and in Deliveries
//   17 page-cut-count     #bc-text's count for that text matches the server (3 messages)
// (11 baseline also has hard cuts between characters, which stay where they were.)
// Byte-based cuts (splitUtf8, the unconnected Broadcast's 77-byte packets) step
// by whole characters already; KISS frames are escaped, never cut.
//
// Fake VardeFM 7870-7872 (cmd, data, KISS) with HTTP 3401, fake VARA FM
// 7880-7882 with HTTP 3402, Edge CDP 9271. The test plays the peer, K1PER,
// which calls us (so we send no hello). Scratch ports only; your settings.json
// is never touched.

'use strict';

const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');
const http = require('http');
const zlib = require('zlib');
const { spawn, execFileSync } = require('child_process');
const { fakeVara, fakeVarde, sleep } = require('./fake-modems');
const { launchEdge } = require('./edge');

const REPO = path.join(__dirname, '..');
const SERVER_JS = path.join(REPO, 'server.js');
const BASELINE_REV = '6b61665'; // server.js before this change
const CDP = 9271;
const ME = 'N0CHT';
const PEER = 'K1PER';
const MODEMS = {
  varde: { name: 'VardeFM', port: 7870, kiss: 7872, http: 3401, make: (p) => fakeVarde(p, { goBox: false }) },
  vara: { name: 'VARA FM', port: 7880, kiss: 7882, http: 3402, make: (p) => fakeVara(p) },
};
const J = JSON.stringify;

const args = process.argv.slice(2);
const argOf = (k) => { const i = args.indexOf(k); return i !== -1 ? args[i + 1] : null; };
const only = argOf('--only') ? argOf('--only').split(',') : null;
const modemArg = argOf('--modem');
if (modemArg && !MODEMS[modemArg]) { console.error(`--modem varde|vara, not ${modemArg}`); process.exit(2); }
const modemKeys = modemArg ? [modemArg] : Object.keys(MODEMS);
const workdir = args.find((a, i) => !a.startsWith('--') && !['--only', '--modem'].includes(args[i - 1]))
  || fs.mkdtempSync(path.join(os.tmpdir(), 'ortoo-chatsend-test-'));
const wanted = (name) => !only || only.some((o) => (o.endsWith('*') ? name.startsWith(o.slice(0, -1)) : name === o));

const t0 = Date.now();
const out = (...p) => console.log(`[${String(((Date.now() - t0) / 1000).toFixed(1)).padStart(6)} s]`, ...p);

async function waitFor(fn, ms, what) {
  const end = Date.now() + ms;
  for (;;) {
    let v;
    try { v = await fn(); } catch { v = null; }
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out after ${(ms / 1000).toFixed(1)} s waiting for ${what}`);
    await sleep(40);
  }
}

// ----------------------------------------------------------------- Ortoo --

const stations = new Set();
let runs = 0;

function startOrtoo({ m, serverJs = SERVER_JS }) {
  const st = { m, logs: [], state: null, http: m.http };
  st.dir = path.join(workdir, `${String(++runs).padStart(2, '0')}-${m.name.replace(/\s/g, '')}`);
  st.files = path.join(st.dir, 'files');
  fs.mkdirSync(st.files, { recursive: true });
  const file = path.join(st.dir, 'settings.json');
  fs.writeFileSync(file, J({
    callsign: ME, varaHost: '127.0.0.1', varaCmdPort: m.port, varaDataPort: m.port + 1,
    httpPort: m.http, listen: true, modem: 'auto', saveLog: false, downloadDir: st.files,
    kissHost: '127.0.0.1', kissPort: m.kiss, // never 8100
  }, null, 2));
  const env = { ...process.env, ORTOO_SETTINGS: file, PORT: String(m.http) };
  const o = fs.openSync(path.join(st.dir, 'server.out'), 'a');
  st.proc = spawn(process.execPath, [serverJs], { env, stdio: ['ignore', o, o], windowsHide: true });
  fs.closeSync(o);
  stations.add(st);
  watch(st);
  return st;
}
function watch(st) {
  const retry = () => { if (!st.stopped) setTimeout(() => watch(st), 200); };
  const req = http.get({ host: '127.0.0.1', port: st.http, path: '/api/events' }, (res) => {
    let buf = '';
    res.setEncoding('utf8');
    res.on('data', (chunk) => {
      buf += chunk;
      let i;
      while ((i = buf.indexOf('\n\n')) !== -1) {
        const block = buf.slice(0, i);
        buf = buf.slice(i + 2);
        // Fields split on LF only, as EventSource does: a log row can hold U+2028 /
        // U+2029, raw in JSON, which a regex "." or "$" would stop at.
        const field = (k) => { const l = block.split('\n').find((x) => x.startsWith(`${k}: `)); return l === undefined ? null : [l, l.slice(k.length + 2)]; };
        const ev = field('event');
        const data = field('data');
        if (!ev || !data) continue;
        const d = JSON.parse(data[1]);
        if (ev[1] === 'init') st.state = d.state;
        if (ev[1] === 'state') st.state = d;
        if (ev[1] === 'log') st.logs.push({ ...d, at: Date.now() });
      }
    });
    res.on('error', () => {});
    res.on('close', retry);
  });
  req.on('error', retry);
  st.sse = req;
}
async function stopOrtoo(st) {
  if (st.stopped) return;
  st.stopped = true;
  stations.delete(st);
  if (st.sse) st.sse.destroy();
  if (st.proc.exitCode !== null || st.proc.signalCode !== null) return;
  await new Promise((resolve) => { st.proc.once('exit', resolve); st.proc.kill(); });
}
function api(st, method, p, body) {
  const data = body === undefined ? null : Buffer.from(J(body));
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1', port: st.http, path: p, method,
      headers: data ? { 'Content-Length': data.length, 'Content-Type': 'application/json' } : {},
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
// POST /api/sendfile: `data` as the body, the name in X-Filename (URI-encoded, as the page does).
function sendFile(st, name, data) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1', port: st.http, path: '/api/sendfile', method: 'POST',
      headers: { 'Content-Length': data.length, 'Content-Type': 'application/octet-stream', 'X-Filename': encodeURIComponent(name) },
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
// The name inside the first "<n>#<deflate>" file frame of `buf`: { nameBytes, name } or null.
function fileFrameName(buf) {
  for (let i = 0; i < buf.length; i++) {
    const m = /^(\d{1,9})#/.exec(buf.subarray(i, i + 12).toString('latin1'));
    if (!m || (i > 0 && /\d/.test(String.fromCharCode(buf[i - 1])))) continue;
    try {
      const raw = zlib.inflateRawSync(buf.subarray(i + m[0].length, i + m[0].length + Number(m[1])));
      const sep = raw.indexOf(0x23);
      return { nameBytes: raw.subarray(0, sep), name: raw.subarray(0, sep).toString('utf8') };
    } catch { /* not a file frame here */ }
  }
  return null;
}
// A lone surrogate (half an emoji) anywhere in a JS string.
const hasLone = (s) => /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.test(s);
const online = (st) => !!st.state && st.state.vara === 'online' && !!st.state.modem;
const connected = (st) => !!st.state && st.state.session === 'connected';
const idle = (st) => !!st.state && st.state.session === 'idle';

function kissListener(port) {
  const k = { socks: new Set(), data: [] };
  k.srv = net.createServer((sock) => {
    k.socks.add(sock);
    sock.on('error', () => {});
    sock.on('data', (d) => k.data.push(Buffer.from(d)));
    sock.on('close', () => k.socks.delete(sock));
  });
  k.srv.on('error', (err) => { k.error = err; });
  k.srv.listen(port, '127.0.0.1');
  k.frames = () => Buffer.concat(k.data).toString('latin1').split('\xc0').filter(Boolean);
  k.drop = () => { for (const s of k.socks) s.destroy(); };
  k.stop = () => { k.drop(); k.srv.close(); };
  return k;
}
// The info field of a KISS UI frame (latin1 in, UTF-8 out): after control 03, PID f0.
const uiInfo = (frame) => { const i = frame.indexOf('\x03\xf0'); return i === -1 ? null : Buffer.from(frame.slice(i + 2), 'latin1').toString('utf8'); };

// --------------------------------------------------- data port, as sent --

// Bytes for `units` UTF-16 units of UTF-8 text from `start` (as server.js), or -1.
function utf8BytesForUnits(buf, start, units) {
  let i = start;
  let u = 0;
  while (u < units) {
    if (i >= buf.length) return -1;
    const b = buf[i];
    const len = b >= 0xf0 ? 4 : b >= 0xe0 ? 3 : b >= 0xc0 ? 2 : 1;
    if (i + len > buf.length) return -1;
    u += len === 4 ? 2 : 1;
    i += len;
  }
  return i - start;
}
// The "<count> <text>" frames Ortoo wrote since data index `from`, less its
// own hello / S/N reports: [{ text, hex }] plus anything that isn't a frame.
function framesSent(f, from = 0) {
  const buf = Buffer.concat(f.data.slice(from));
  const list = [];
  let i = 0;
  while (i < buf.length) {
    const m = /^(\d{1,6}) /.exec(buf.subarray(i, i + 8).toString('latin1'));
    const n = m ? utf8BytesForUnits(buf, i + m[0].length, Number(m[1])) : -1;
    if (n < 0) { list.push({ junk: buf.subarray(i).toString('hex') }); break; }
    const whole = buf.subarray(i, i + m[0].length + n);
    const text = buf.subarray(i + m[0].length, i + m[0].length + n).toString('utf8');
    i += whole.length;
    if (/^\x01(ORTOO|SNR) /.test(text)) continue;
    list.push({ text, hex: whole.toString('hex') });
  }
  return list;
}
const frameHex = (text) => Buffer.from(`${text.length} ${text}`, 'utf8').toString('hex');
// JSON, with DEL and C1 escaped too (JSON.stringify leaves them as they are).
const show = (s) => (s === undefined ? 'undefined' : J(s)).replace(/[\x7f-\x9f]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);

// -------------------------------------------------------------- results --

const results = [];
let checks;
const check = (ok, what) => { checks.push({ ok: !!ok, what }); out(`   ${ok ? 'ok  ' : 'FAIL'} ${what}`); return !!ok; };
async function scenario(name, title, fn) {
  out(`--- ${name}: ${title}`);
  checks = [];
  const began = Date.now();
  try { await fn(); } catch (err) { check(false, `error: ${err.message}`); }
  for (const st of [...stations]) await stopOrtoo(st);
  results.push({ name, title, checks, ok: checks.length > 0 && checks.every((c) => c.ok), secs: ((Date.now() - began) / 1000).toFixed(1) });
  await sleep(300);
}

// One Ortoo on one fake modem, KISS listener up. h.link(): K1PER calls us.
async function withRig(key, fn, { serverJs = SERVER_JS } = {}) {
  const m = MODEMS[key];
  const f = m.make(m.port);
  const kiss = kissListener(m.kiss);
  const st = startOrtoo({ m, serverJs });
  try {
    if (kiss.error) throw kiss.error;
    await waitFor(() => online(st) && st.state.modem.name === m.name && f.dataSock && st.state.kiss === 'online', 20000, `${ME} online on ${m.name} with KISS`);
    await sleep(500);
    const h = { st, f, kiss, m };
    h.link = async () => {
      if (key === 'vara') { f.linked = true; f.say(`CONNECTED ${PEER} ${ME} NARROW`); } else f.connected(PEER, ME);
      await waitFor(() => connected(st), 3000, 'connected');
      if (key === 'varde') f.say('SN 15.0');
      await sleep(600); // link-up chatter out of the way
    };
    h.unlink = async () => {
      if (key === 'vara') { f.linked = false; f.say('DISCONNECTED'); } else f.down();
      await waitFor(() => idle(st), 3000, 'idle');
      await sleep(300);
    };
    h.mark = () => ({ data: f.data.length, log: st.logs.length, kiss: kiss.data.length });
    h.sent = (mk) => framesSent(f, mk.data);
    h.tx = (mk) => st.logs.slice(mk.log).filter((l) => l.kind === 'tx').map((l) => l.text);
    h.sys = (mk) => st.logs.slice(mk.log).filter((l) => l.kind === 'sys').map((l) => l.text);
    h.kissFrames = (mk) => Buffer.concat(kiss.data.slice(mk.kiss)).toString('latin1').split('\xc0').filter(Boolean);
    // POST /api/send `text`: wanted the one frame `want` (and its tx row), or with want === null a 400 and nothing.
    h.send = async (text, want, label = show(text)) => {
      const mk = h.mark();
      const r = await api(st, 'POST', '/api/send', { text });
      await sleep(250);
      const sent = h.sent(mk);
      const tx = h.tx(mk);
      if (want === null) {
        check(r.status === 400 && r.json && r.json.error === 'Empty message', `${label}: ${r.status} ${show(r.json && r.json.error)} (wanted 400 "Empty message")`);
        check(sent.length === 0, `${label}: data port ${sent.length ? show(sent.map((s) => s.text || s.junk)) : 'nothing'} (wanted nothing)`);
        check(tx.length === 0, `${label}: tx rows ${show(tx)} (wanted none)`);
        return;
      }
      check(r.status === 200, `${label}: ${r.status}${r.json && r.json.error ? ` ${r.json.error}` : ''}`);
      const hex = sent.length === 1 ? sent[0].hex : null;
      check(hex === frameHex(want), `${label}: sent ${sent.length === 1 ? sent[0].hex : show(sent)}`
        + `${sent.length === 1 ? ` ${show(sent[0].text)}` : ''} (wanted ${frameHex(want)} = ${show(`${want.length} ${want}`)})`);
      check(tx.length === 1 && tx[0] === want, `${label}: tx row ${show(tx)} (wanted [${show(want)}])`);
    };
    await fn(h);
  } finally {
    await stopOrtoo(st);
    f.stop();
    kiss.stop();
    await sleep(200);
  }
}

// A server case on each modem in turn.
async function serverCase(name, title, fn, opts) {
  if (!wanted(name)) return;
  for (const key of modemKeys) {
    await scenario(`${name} (${MODEMS[key].name})`, title, () => withRig(key, fn, opts));
  }
}

// 1000 UTF-16 units, no spaces: the hard cut at 500 falls inside an emoji
// (old pages 500 / 500, each with half an emoji at the cut; now 499 / 500 / 1).
const CUT_TEXT = `a${'😀'.repeat(499)}b`;
const CUT_PAGES = [`a${'😀'.repeat(249)}`, '😀'.repeat(250), 'b'];
// 145 units: the cut at 120 falls inside the 60th emoji; sent as "a" + 59 emoji.
const CUT_NAME = `a${'😀'.repeat(70)}.txt`;
const CUT_NAME_SENT = `a${'😀'.repeat(59)}`;

const C0_OTHERS =[...Array(0x20).keys()].filter((c) => ![0x09, 0x0a, 0x0b, 0x0c, 0x0d].includes(c)).map((c) => String.fromCharCode(c)).join('');
const DEL_C1 = '\x7f\x80\x85\x9b\x9f';

async function run() {
  await serverCase('ack-typed', 'a typed "\\x01ACK …" goes as plain text', async (h) => {
    await h.link();
    await h.send('\x01ACK 1234abcd 10 x.txt', 'ACK 1234abcd 10 x.txt');
  });

  await serverCase('mid-control', '"<digits> \\x01" inside the line: the \\x01 removed', async (h) => {
    await h.link();
    await h.send('hello 5 \x01SNR 9', 'hello 5 SNR 9');
  });

  await serverCase('c0-del-c1', 'other C0, DEL and C1 removed', async (h) => {
    await h.link();
    await h.send(`a${C0_OTHERS}b`, 'ab', 'a + C0 (all but TAB/LF/VT/FF/CR) + b');
    await h.send(`x${DEL_C1}y`, 'xy', 'x + DEL U+0080 U+0085 U+009B U+009F + y');
    await h.send('one\x00two\x1bthree\x7f', 'onetwothree');
  });

  await serverCase('tab-vt-ff', 'TAB, VT, FF: one space each', async (h) => {
    await h.link();
    await h.send('a\tb', 'a b');
    await h.send('a\x0bb', 'a b');
    await h.send('a\x0cb', 'a b');
    await h.send('a\t\tb', 'a  b');
  });

  await serverCase('crlf', 'CR / LF runs: one space (as today)', async (h) => {
    await h.link();
    await h.send('a\r\nb', 'a b');
    await h.send('a\rb', 'a b');
    await h.send('a\n\nb', 'a b');
    await h.send('line one\r\n', 'line one');
  });

  await serverCase('only-controls', 'a line that ends up empty: 400 Empty message, nothing sent', async (h) => {
    await h.link();
    await h.send('\x01\x02', null);
    await h.send('\x01 \x7f', null);
    await h.send('\x85\t\x01', null);
  });

  await serverCase('edge-trim', 'controls at the trimmed edges', async (h) => {
    await h.link();
    await h.send('\x01 hi \x7f', 'hi');
    await h.send('\x02\x03ok', 'ok');
  });

  await serverCase('multibyte', 'UTF-8 text unchanged, byte for byte', async (h) => {
    await h.link();
    await h.send('é € 👩‍💻 ü', 'é € 👩‍💻 ü');
    await h.send('Ā ą ƀ', 'Ā ą ƀ', '"Ā ą ƀ" (UTF-8 C4 80, C4 85, C6 80: 0x80-0x9F bytes)');
    await h.send('日本語 テスト', '日本語 テスト');
  });

  await serverCase('bc-link', 'connected Broadcast: lines cleaned, only-controls lines dropped', async (h) => {
    await h.link();
    let mk = h.mark();
    let r = await api(h.st, 'POST', '/api/broadcast', { text: 'line one\n\x01ACK x\n\x01\x02\nend\tof\x0bnet' });
    await sleep(250);
    const sent = h.sent(mk);
    const want = ['line one', 'ACK x', 'end of net'];
    check(r.status === 200 && r.json && r.json.lines === 3 && r.json.packets === 3, `answer ${r.status} ${show(r.json)} (wanted 200, 3 lines, 3 packets)`);
    check(J(sent.map((s) => s.hex)) === J(want.map(frameHex)), `sent ${show(sent.map((s) => s.text || s.junk))} (wanted ${show(want)})`);
    const sys = h.sys(mk).filter((l) => /^Broadcast to /.test(l));
    check(J(sys) === J([`Broadcast to ${PEER}: 3 lines = 3 messages`]), `sys ${show(sys)}`);
    const tx = h.tx(mk);
    check(J(tx) === J([want.join('\n')]), `tx row ${show(tx)} (wanted ${show(want.join('\n'))})`);
    mk = h.mark();
    r = await api(h.st, 'POST', '/api/broadcast', { text: '\x01\n\x02\x03\n\x7f' });
    await sleep(250);
    check(r.status === 400 && r.json && r.json.error === 'Empty message', `only controls: ${r.status} ${show(r.json)} (wanted 400 "Empty message")`);
    check(h.sent(mk).length === 0 && h.tx(mk).length === 0, `only controls: ${h.sent(mk).length} frames, ${h.tx(mk).length} tx rows (wanted none)`);
  });

  await serverCase('bc-kiss', 'unconnected Broadcast: the UI frame info cleaned', async (h) => {
    let mk = h.mark();
    let r = await api(h.st, 'POST', '/api/broadcast', { text: 'net \x01at 1900\n\x02\nsecond\tline' });
    await sleep(400);
    const infos = h.kissFrames(mk).map(uiInfo);
    const want = ['net at 1900', 'second line'];
    check(r.status === 200 && r.json && r.json.via === 'kiss' && r.json.lines === 2 && r.json.packets === 2, `answer ${r.status} ${show(r.json)} (wanted 200 via kiss, 2 lines, 2 packets)`);
    check(J(infos) === J(want), `UI frame info ${show(infos)} (wanted ${show(want)})`);
    const tx = h.tx(mk);
    check(J(tx) === J([want.join('\n')]), `tx row ${show(tx)}`);
    mk = h.mark();
    r = await api(h.st, 'POST', '/api/broadcast', { text: '\x01\x02' });
    await sleep(400);
    check(r.status === 400 && r.json && r.json.error === 'Empty message', `only controls: ${r.status} ${show(r.json)} (wanted 400 "Empty message")`);
    check(h.kissFrames(mk).length === 0, `only controls: ${h.kissFrames(mk).length} KISS frames (wanted none)`);
  });

  // ---- cuts never inside a character (half an emoji goes on the air as EF BF BD)

  await serverCase('cut-page-emoji', 'connected Broadcast: the 500-character hard cut never splits an emoji', async (h) => {
    await h.link();
    const mk = h.mark();
    const r = await api(h.st, 'POST', '/api/broadcast', { text: CUT_TEXT });
    await sleep(300);
    const sent = h.sent(mk);
    const texts = sent.map((x) => x.text || `junk ${x.junk}`);
    check(r.status === 200 && r.json && r.json.lines === 1 && r.json.packets === 3, `answer ${r.status} ${show(r.json)} (wanted 200, 1 line, 3 packets)`);
    check(J(texts.map((t) => t.length)) === J(CUT_PAGES.map((t) => t.length)), `page lengths ${J(texts.map((t) => t.length))} (wanted ${J(CUT_PAGES.map((t) => t.length))})`);
    check(!sent.some((x) => (x.hex || '').includes('efbfbd')) && !texts.some((t) => t.includes('\ufffd') || hasLone(t)), 'no EF BF BD ("\\ufffd") and no lone surrogate on the wire');
    check(texts.join('') === CUT_TEXT, 'the pages joined equal the original');
    const sys = h.sys(mk).filter((l) => /^Broadcast to /.test(l));
    check(J(sys) === J([`Broadcast to ${PEER}: 1 line = 3 messages`]), `sys ${show(sys)}`);
  });

  await serverCase('cut-filename-emoji', 'Send File: the 120-character name cut never splits an emoji', async (h) => {
    await h.link();
    const mk = h.mark();
    const r = await sendFile(h.st, CUT_NAME, Buffer.from('hello file\n'));
    await sleep(500);
    const ff = fileFrameName(Buffer.concat(h.f.data.slice(mk.data)));
    check(r.status === 200, `sendfile ${r.status} ${show(r.json)}`);
    check(ff && !ff.nameBytes.toString('hex').includes('efbfbd'), `name on the air: ${ff ? ff.nameBytes.toString('hex').slice(-24) : 'no file frame'} (wanted no EF BF BD)`);
    check(ff && ff.name === CUT_NAME_SENT, `name on the air ${ff ? `${ff.name.length} units, ends ${show(ff.name.slice(-3))}` : '-'} (wanted ${CUT_NAME_SENT.length} units, whole emoji)`);
    const rows = ((await api(h.st, 'GET', '/api/deliveries')).json || []).filter((e) => e.dir === 'tx');
    check(rows.length === 1 && rows[0].name === CUT_NAME_SENT && !hasLone(rows[0].name), `Deliveries row name ${rows.length ? `${rows[0].name.length} units, lone surrogate: ${hasLone(rows[0].name)}` : 'none'}`);
  });

  if (wanted('baseline')) await baseline();

  if (['page-paste', 'page-empty', 'page-count', 'page-cut-count'].some(wanted)) await pageCases();
}

// ------------------------------------------------------ 11 byte for byte --

function baselineTree() {
  const base = path.join(workdir, `baseline-${BASELINE_REV}`);
  const git = (...a) => execFileSync('git', a, { cwd: REPO, encoding: 'utf8' }).trim();
  for (const f of git('ls-tree', '-r', '--name-only', BASELINE_REV).split('\n').filter(Boolean)) {
    if (!/^(server\.js|deliveries\.js|relay-store\.js|form-loader\.js|package\.json|settings\.default\.json|public\/|forms\/)/.test(f)) continue;
    const to = path.join(base, f);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.writeFileSync(to, execFileSync('git', ['show', `${BASELINE_REV}:${f}`], { cwd: REPO }));
  }
  return path.join(base, 'server.js');
}

async function baseline() {
  const before = baselineTree();
  const LONG = `${'word '.repeat(120)}end`; // 603 characters
  const WIDE = 'a\u00a0b\u2028c\u2029d\u3000e\ufefff\u200dg'; // NBSP, LS, PS, ideographic space, BOM, ZWJ: not controls
  const traffic = async (h) => {
    const answers = [];
    const post = async (p, body) => { const r = await api(h.st, 'POST', p, body); answers.push(`${p} ${r.status} ${J(r.json)}`); await sleep(150); };
    await post('/api/broadcast', { text: 'net at 1900\nsecond  line\n\n é € 👩‍💻 ' });
    await post('/api/broadcast', { text: `${'longer line '.repeat(12)}end\n${'é'.repeat(50)}` }); // over 77 bytes: several UI packets
    await post('/api/broadcast', { text: 'via line\nsecond', via1: 'W6ABC', via2: 'W6DEF' });
    await post('/api/broadcast', { text: `nbsp ${WIDE}\n\u00a0\u3000\n${WIDE}` });
    await h.link();
    for (const text of ['hello', '73 for now', 'a  b', '  padded  ', 'é € 👩‍💻 ü', 'Ā ą ƀ 日本', '73# de W1AW', LONG, WIDE, ` ${WIDE} `, '\u00a0', 'x']) await post('/api/send', { text });
    await post('/api/broadcast', { text: `line one\nline  two\r\n\n${LONG}` });
    await post('/api/broadcast', { text: `${WIDE}\n\u00a0\n${WIDE} ${WIDE}` });
    await post('/api/cq', {});
    await post('/api/send', { text: '' });
    await post('/api/send', { text: '   ' });
    // Hard cuts that land between characters stay where they were: 500 / 500 / 100, 500 / 100 (even), 500 / 100.
    await post('/api/broadcast', { text: `${'x'.repeat(1100)}\n${'\u{1F600}'.repeat(300)}\n${'\u00e9'.repeat(600)}` });
    // A name cut at 120 between two emoji (last: the file waits for its ACK).
    const fr = await sendFile(h.st, `${'\u{1F600}'.repeat(70)}.txt`, Buffer.from('baseline file\n'));
    answers.push(`/api/sendfile ${fr.status} ${J(fr.json)}`);
    await sleep(500);
    return {
      data: framesSent(h.f).map((s) => s.hex || `junk ${s.junk}`),
      kiss: Buffer.concat(h.kiss.data).toString('hex'),
      tx: h.st.logs.filter((l) => l.kind === 'tx').map((l) => l.text),
      answers,
    };
  };
  for (const key of modemKeys) {
    await scenario(`baseline (${MODEMS[key].name})`, `normal text byte for byte against server.js at ${BASELINE_REV}`, async () => {
      let a = null;
      let b = null;
      await withRig(key, async (h) => { a = await traffic(h); }, { serverJs: before });
      await sleep(300);
      await withRig(key, async (h) => { b = await traffic(h); });
      for (const k of ['data', 'kiss', 'tx', 'answers']) {
        const same = J(a[k]) === J(b[k]);
        check(same && a[k].length > 0, `${k}: ${same ? `identical (${a[k].length})` : `differ\n      before: ${J(a[k])}\n      now:    ${J(b[k])}`}`);
      }
    });
  }
}

// ---------------------------------------------------------- 12-14 page --

let ws; let cdpId = 0;
const pend = new Map();
function send(method, params = {}) {
  return new Promise((res) => {
    const i = ++cdpId;
    pend.set(i, res);
    ws.send(J({ id: i, method, params }));
  });
}
async function evalIn(expr) {
  const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(`eval: ${J(r.exceptionDetails).slice(0, 300)}`);
  return r.result.value;
}
const prep = (sel, value, s, e = s) => evalIn(`(() => {
  const el = document.querySelector(${J(sel)});
  el.disabled = false; el.value = ${J(value)}; el.focus(); el.setSelectionRange(${s}, ${e});
  return document.activeElement === el;
})()`);
const fieldState = (sel) => evalIn(`(() => { const el = document.querySelector(${J(sel)}); return { v: el.value, s: el.selectionStart, e: el.selectionEnd }; })()`);
const typeText = (text) => send('Input.insertText', { text });
async function paste(text) {
  await evalIn(`navigator.clipboard.writeText(${J(text)}).then(() => true)`);
  await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'v', code: 'KeyV', windowsVirtualKeyCode: 86, modifiers: 2, commands: ['paste'] });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'v', code: 'KeyV', windowsVirtualKeyCode: 86, modifiers: 2 });
  await sleep(100);
}
async function pressEnter() {
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
}

// Broadcast's menu item, clicked; says why if the dialog doesn't open.
async function openBroadcast() {
  await evalIn("(() => { document.getElementById('m-broadcast').click(); return true; })()");
  try {
    await waitFor(() => evalIn("document.getElementById('dlg-broadcast').open"), 3000, 'Broadcast dialog');
  } catch (err) {
    const why = await evalIn("JSON.stringify({ disabled: document.getElementById('m-broadcast').disabled, open: [...document.querySelectorAll('dialog[open]')].map((d) => d.id), title: document.getElementById('m-broadcast').title })");
    throw new Error(`${err.message} (${why})`);
  }
}

async function pageCases() {
  let edge = null;
  const m = MODEMS.varde;
  const f = m.make(m.port);
  const kiss = kissListener(m.kiss);
  const st = startOrtoo({ m });
  stations.delete(st); // shared by the three page cases: not stopped at the end of each, but below
  const fieldCheck = async (sel, label, wantV, wantS) => {
    const s = await fieldState(sel);
    check(s.v === wantV && s.s === wantS && s.e === wantS, `${label} -> ${show(s.v)}, cursor ${s.s}-${s.e} (wanted ${show(wantV)}, cursor ${wantS})`);
  };
  try {
    await waitFor(() => online(st) && st.state.modem.name === m.name && f.dataSock && st.state.kiss === 'online', 20000, `${ME} online on VardeFM`);
    f.connected(PEER, ME);
    await waitFor(() => connected(st), 3000, 'connected');
    f.say('SN 15.0');
    await sleep(600);
    edge = launchEdge({ cdp: CDP, profile: path.join(workdir, 'edge') });
    await waitFor(async () => {
      const p = (await (await fetch(`http://127.0.0.1:${CDP}/json/list`)).json()).find((t) => t.type === 'page');
      if (!p) return false;
      ws = new WebSocket(p.webSocketDebuggerUrl);
      await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
      return true;
    }, 20000, 'Edge');
    ws.onmessage = (e) => {
      const msg = JSON.parse(e.data);
      if (msg.id && pend.has(msg.id)) { pend.get(msg.id)(msg.result || { exceptionDetails: msg.error }); pend.delete(msg.id); }
    };
    await send('Page.enable');
    await send('Runtime.enable');
    await send('Emulation.setFocusEmulationEnabled', { enabled: true });
    await send('Browser.grantPermissions', { permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite'] });
    await send('Page.navigate', { url: `http://127.0.0.1:${m.http}/` });
    await waitFor(() => evalIn("!document.getElementById('message').disabled"), 15000, 'the page linked (#message enabled)');

    if (wanted('page-paste')) {
      await scenario('page-paste', 'Ctrl+V / typing with controls into #message and #bc-text: cleaned in the box, cursor kept', async () => {
        await prep('#message', 'ab', 1);
        await paste('\x01X\x02');
        await fieldCheck('#message', 'Ctrl+V "\\x01X\\x02" into "a|b"', 'aXb', 2);
        await prep('#message', 'hi', 2);
        await paste(' 5 \x01SNR 9');
        await fieldCheck('#message', 'Ctrl+V " 5 \\x01SNR 9" after "hi"', 'hi 5 SNR 9', 10);
        await prep('#message', '', 0);
        await typeText('a\x7fb\x85c');
        await fieldCheck('#message', 'typed "a\\x7fb\\x85c"', 'abc', 3);
        await prep('#message', '', 0);
        await paste('x\ty');
        await fieldCheck('#message', 'Ctrl+V "x\\ty"', 'x y', 3);
        await prep('#message', '', 0);
        await paste('é € 👩‍💻');
        await fieldCheck('#message', 'Ctrl+V "é € 👩‍💻" (unchanged)', 'é € 👩‍💻', 'é € 👩‍💻'.length);
        await openBroadcast();
        await prep('#bc-text', 'start\n', 6);
        await paste('one\x01\ntwo\x02');
        await fieldCheck('#bc-text', 'Ctrl+V "one\\x01\\ntwo\\x02" into #bc-text after "start\\n"', 'start\none\ntwo', 13);
        await evalIn("(() => { const el = document.getElementById('bc-text'); el.value = ''; document.getElementById('dlg-broadcast').close(); return true; })()");
        await prep('#message', '', 0);
        await evalIn("(() => { document.getElementById('message').value = ''; return true; })()");
      });
    }

    if (wanted('page-empty')) {
      await scenario('page-empty', 'a paste of only controls leaves #message empty; Enter sends nothing', async () => {
        await prep('#message', '', 0);
        await paste('\x01\x02');
        await fieldCheck('#message', 'Ctrl+V "\\x01\\x02" into an empty #message', '', 0);
        // The page itself must send nothing: the server would answer 400 and send
        // nothing for "\x01\x02" anyway, so the requests the page makes are counted.
        await evalIn(`(() => {
          window.__sends = [];
          if (!window.__fetch) {
            window.__fetch = window.fetch;
            window.fetch = (u, o) => { if (String(u).includes('/api/send')) window.__sends.push(o && o.body); return window.__fetch(u, o); };
          }
          return true;
        })()`);
        const mk = { data: f.data.length, log: st.logs.length };
        await pressEnter();
        await sleep(600);
        const sent = framesSent(f, mk.data);
        const tx = st.logs.slice(mk.log).filter((l) => l.kind === 'tx').map((l) => l.text);
        const posts = await evalIn('window.__sends');
        check(posts.length === 0, `Enter: the page POSTed /api/send ${posts.length ? show(posts) : 'never'} (wanted never)`);
        check(sent.length === 0, `Enter: data port ${sent.length ? show(sent.map((s) => s.text || s.junk)) : 'nothing'} (wanted nothing)`);
        check(tx.length === 0, `Enter: tx rows ${show(tx)} (wanted none)`);
        // Enter does send: "ok" typed after it goes out.
        await prep('#message', '', 0);
        await typeText('ok');
        const mk2 = { data: f.data.length };
        await pressEnter();
        await sleep(600);
        const sent2 = framesSent(f, mk2.data);
        check(J(sent2.map((x) => x.text || x.junk)) === J(['ok']), `then "ok" and Enter: sent ${show(sent2.map((x) => x.text || x.junk))} (wanted ["ok"])`);
      });
    }

    if (wanted('page-count')) {
      await scenario('page-count', "#bc-text's count after a paste with controls matches what the server sends", async () => {
        await openBroadcast();
        await prep('#bc-text', '', 0);
        await paste('one\x01\n\x02\ntwo');
        await sleep(150);
        const count = await evalIn("document.getElementById('bc-count').textContent");
        check(count === '2 lines = 2 messages', `count ${show(count)} (wanted "2 lines = 2 messages")`);
        const mk = { data: f.data.length, log: st.logs.length };
        await evalIn("(() => { document.getElementById('bc-send').click(); return true; })()");
        await sleep(800);
        const sent = framesSent(f, mk.data);
        const sys = st.logs.slice(mk.log).filter((l) => l.kind === 'sys' && /^Broadcast to /.test(l.text)).map((l) => l.text);
        check(J(sent.map((s) => s.text || s.junk)) === J(['one', 'two']), `sent ${show(sent.map((s) => s.text || s.junk))} (wanted ["one","two"])`);
        check(J(sys) === J([`Broadcast to ${PEER}: 2 lines = 2 messages`]), `server: ${show(sys)} (wanted the page's count)`);
      });
    }

    if (wanted('page-cut-count')) {
      await scenario('page-cut-count', "#bc-text's count when the 500-character cut falls inside an emoji matches the server", async () => {
        if (!(await evalIn("document.getElementById('dlg-broadcast').open"))) await openBroadcast();
        await prep('#bc-text', '', 0);
        await paste(CUT_TEXT);
        await sleep(150);
        const count = await evalIn("document.getElementById('bc-count').textContent");
        check(count === '1 line = 3 messages', `count ${show(count)} (wanted "1 line = 3 messages")`);
        const mk = { data: f.data.length, log: st.logs.length };
        await evalIn("(() => { document.getElementById('bc-send').click(); return true; })()");
        await sleep(800);
        const sent = framesSent(f, mk.data);
        const sys = st.logs.slice(mk.log).filter((l) => l.kind === 'sys' && /^Broadcast to /.test(l.text)).map((l) => l.text);
        check(sent.length === 3 && sent.map((x) => x.text).join('') === CUT_TEXT, `sent ${sent.length} messages (wanted 3, joined equal to the text)`);
        check(J(sys) === J([`Broadcast to ${PEER}: 1 line = 3 messages`]), `server: ${show(sys)} (wanted the page's count)`);
      });
    }
  } catch (err) {
    out(`page cases: ${err.message}`);
    for (const name of ['page-paste', 'page-empty', 'page-count', 'page-cut-count'].filter(wanted)) {
      if (!results.some((r) => r.name === name)) results.push({ name, title: 'not run', checks: [{ ok: false, what: `error: ${err.message}` }], ok: false, secs: '0.0' });
    }
  } finally {
    if (ws) try { ws.close(); } catch { /* gone */ }
    if (edge) {
      const { left } = await edge.close();
      if (left.length) out(`Edge processes still running: ${left.join(', ')}`);
    }
    await stopOrtoo(st);
    f.stop();
    kiss.stop();
  }
}

async function main() {
  out(`workdir ${workdir}`);
  let fatal = null;
  try { await run(); } catch (err) { fatal = err; }
  for (const st of [...stations]) await stopOrtoo(st);
  console.log('');
  for (const r of results) {
    console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name.padEnd(28)} ${r.title}  (${r.secs} s)`);
    for (const c of r.checks.filter((x) => !x.ok)) console.log(`        FAIL ${c.what.split('\n')[0]}`);
  }
  if (fatal) console.log(`ERROR ${fatal.stack}`);
  const passed = results.filter((r) => r.ok).length;
  const allPass = !fatal && results.length > 0 && passed === results.length;
  console.log(`\n${passed} passed, ${results.length - passed} failed (of ${results.length})${allPass ? ' - ALL PASS' : ''}  in ${((Date.now() - t0) / 1000).toFixed(0)} s`);
  console.log(`logs: ${workdir}`);
  process.exit(allPass ? 0 : 1);
}
main();
