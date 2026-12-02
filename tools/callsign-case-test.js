// callsign-case-test.js — call signs end up in CAPS, whatever is typed, sent
// to the API or found in an old settings.json; what other stations send is
// left as it came but matched regardless of case.
//
//   node tools/callsign-case-test.js [workdir]
//
// mock-net (VardeFM): N3LO 8900, W6ABC 8910, K9RAW 8920; N3LO hears both.
// Ortoo: N3LO on HTTP 3221, W6ABC on HTTP 3222. K9RAW is no Ortoo but a raw
// client of the mock (this script), so it can send lower-case FWD / DLV
// messages and KISS frames.
//
// 1. load       N3LO's settings.json has a lower-case callsign and lists with
//               k1abc / K1ABC twins: all CAPS and one entry each after load.
// 2. typing     headless Edge (CDP 9231): every call-sign field in Ortoo's
//               page (data-callsign) turns typing, a typed ß and a real
//               Ctrl+V paste into CAPS with the cursor / selection where it
//               was; chat, Broadcast text stay as typed.
// 3. api        lower case through the API: Settings callsign and Broadcast
//               Vias, Connect (Recent path, remembered Ortoo peer: no hello),
//               Send File To (recentSendTo), own call / twin Vias refused.
// 4. kiss       KISS frames from "k9raw" to "cq" / "all" / "n3lo": shown, one
//               Heard entry K9RAW; a frame from "n3lo" (our call) is ours.
// 5. receipt    Send File to k9far via k9raw: CAPS on the air; K9RAW's
//               lower-case DLV delivers it (recentSendTo with its relay).
// 6. fwd-relay  K9RAW's FWD with path "w6abc,n3lo"... (first unused Via n3lo):
//               relayed to W6ABC, its receipt comes back to K9RAW.
// 7. fwd-dest   FWD to "n3lo": taken as the destination, saved, ACKed (the
//               receipt is then the last relay's job, here K9RAW's).
// 8. disk       settings.json as saved: CAPS only, no twins.
// 9. forms      Check-In / Check-Out From (file://): typing / cursor / paste in
//               CAPS; the five maintainer forms (left unchanged): their own
//               uppercasing still works; Check-In's To (calls or e-mails) left alone.
//
// Scratch ports only; your settings.json is never touched.

'use strict';

const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');
const zlib = require('zlib');
const { spawn } = require('child_process');
const { pathToFileURL } = require('url');
const { startMockNet } = require('./mock-net');

const REPO = path.join(__dirname, '..');
const CDP = 9231;
const { launchEdge } = require('./edge'); // headless Edge, closed by snapshot (never other Edges)
const workdir = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), 'ortoo-callsign-case-test-'));
fs.mkdirSync(workdir, { recursive: true });
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
const t0 = Date.now();
const out = (...p) => console.log(`[${String(((Date.now() - t0) / 1000).toFixed(1)).padStart(5)} s]`, ...p);
const J = JSON.stringify;

const results = [];
let checks;
const check = (ok, what) => { checks.push({ ok: !!ok, what }); out(`   ${ok ? 'ok  ' : 'FAIL'} ${what}`); };
async function scenario(name, title, fn) {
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
    await sleep(150);
  }
}

// ------------------------------------------------------------------ CDP --
let ws; let id = 0;
const pend = new Map();
function send(method, params = {}) {
  return new Promise((res) => {
    const i = ++id;
    pend.set(i, res);
    ws.send(J({ id: i, method, params }));
  });
}
async function evalIn(expr) {
  const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(`eval: ${J(r.exceptionDetails).slice(0, 300)}`);
  return r.result.value;
}

// Focus `sel` (opening its dialog, enabling it if the modem has it disabled),
// put the cursor / selection at [s, e].
const prep = (sel, value, s, e = s, dir = 'none') => evalIn(`(() => {
  const el = document.querySelector(${J(sel)});
  const d = el.closest('dialog'); if (d && !d.open) d.showModal();
  el.disabled = false; el.value = ${J(value)}; el.focus(); el.setSelectionRange(${s}, ${e}, ${J(dir)});
  window.__lastInputType = null;
  if (!el.__t) { el.__t = 1; el.addEventListener('input', (ev) => { window.__lastInputType = ev.inputType; }, true); }
  return document.activeElement === el;
})()`);
const fieldState = (sel) => evalIn(`(() => { const el = document.querySelector(${J(sel)}); return { v: el.value, s: el.selectionStart, e: el.selectionEnd, d: el.selectionDirection, t: window.__lastInputType }; })()`);
const typeText = (text) => send('Input.insertText', { text });
async function paste(text) {
  await evalIn(`navigator.clipboard.writeText(${J(text)}).then(() => true)`);
  await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'v', code: 'KeyV', windowsVirtualKeyCode: 86, modifiers: 2, commands: ['paste'] });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'v', code: 'KeyV', windowsVirtualKeyCode: 86, modifiers: 2 });
}
// The same typing checks for one field. Returns nothing; adds checks.
async function typingChecks(sel, label) {
  await prep(sel, '', 0);
  await typeText('k1');
  await typeText('a');
  let f = await fieldState(sel);
  check(f.v === 'K1A' && f.s === 3 && f.e === 3, `${label}: typing "k1", "a" -> "${f.v}", cursor ${f.s}`);
  await prep(sel, 'K1A', 1);
  await typeText('x');
  f = await fieldState(sel);
  check(f.v === 'KX1A' && f.s === 2 && f.e === 2, `${label}: "x" typed at 1 -> "${f.v}", cursor ${f.s} (not moved to the end)`);
  await prep(sel, 'KX1A', 1, 3);
  await paste('w6');
  f = await fieldState(sel);
  check(f.v === 'KW6A' && f.s === 3 && f.e === 3 && f.t === 'insertFromPaste', `${label}: Ctrl+V "w6" over "X1" -> "${f.v}", cursor ${f.s} (${f.t})`);
  await prep(sel, 'AB', 1);
  await typeText('ß');
  f = await fieldState(sel);
  check(f.v === 'ASSB' && f.s === 3, `${label}: "ß" at 1 -> "${f.v}", cursor ${f.s} (after the SS)`);
  // A change that isn't at the cursor (e.g. dropped text) keeps the selection
  // and its direction.
  await prep(sel, 'K1', 0, 2, 'backward');
  await evalIn(`(() => { const el = document.querySelector(${J(sel)}); el.setRangeText('ab', 2, 2); el.setSelectionRange(0, 2, 'backward'); el.dispatchEvent(new InputEvent('input', { inputType: 'insertFromDrop', data: 'ab' })); })()`);
  f = await fieldState(sel);
  check(f.v === 'K1AB' && f.s === 0 && f.e === 2 && f.d === 'backward', `${label}: text dropped after a backward selection -> "${f.v}", selection ${f.s}-${f.e} ${f.d}`);
}

// ------------------------------------------------------------- servers --
const procs = [];
function startOrtoo(st) {
  st.dir = path.join(workdir, st.name);
  st.files = path.join(st.dir, 'files');
  fs.mkdirSync(st.files, { recursive: true });
  st.settingsPath = path.join(st.dir, 'settings.json');
  fs.writeFileSync(st.settingsPath, J({
    callsign: st.call, varaHost: '127.0.0.1', varaCmdPort: st.port, varaDataPort: st.port + 1,
    httpPort: st.http, listen: true, modem: 'auto', saveLog: false, autoDisconnectAfterFile: false,
    relayFiles: true, relayBroadcasts: false,
    downloadDir: st.files, kissHost: '127.0.0.1', kissPort: st.port + 2, // never 8100
    ...(st.extra || {}),
  }, null, 2));
  const o = fs.openSync(path.join(st.dir, 'server.out'), 'a');
  st.proc = spawn(process.execPath, [path.join(REPO, 'server.js')], { env: { ...process.env, ORTOO_SETTINGS: st.settingsPath, PORT: String(st.http) }, stdio: ['ignore', o, o], windowsHide: true });
  procs.push(st);
}
const api = async (st, method, p, body) => {
  const r = await fetch(`http://127.0.0.1:${st.http}${p}`, { method, headers: { 'Content-Type': 'application/json' }, body: body ? J(body) : undefined });
  return { status: r.status, json: await r.json().catch(() => null) };
};
const sendFile = async (st, { name, data, to, via1, via2 }) => {
  const h = { 'Content-Type': 'application/octet-stream', 'X-Filename': encodeURIComponent(name) };
  if (to !== undefined) h['X-To'] = encodeURIComponent(to);
  if (via1) h['X-Via1'] = encodeURIComponent(via1);
  if (via2) h['X-Via2'] = encodeURIComponent(via2);
  const r = await fetch(`http://127.0.0.1:${st.http}/api/sendfile`, { method: 'POST', headers: h, body: data });
  return { status: r.status, json: await r.json().catch(() => null) };
};
const getState = async (st) => (await api(st, 'GET', '/api/state')).json.state;
const getSettings = async (st) => (await api(st, 'GET', '/api/settings')).json;
const online = async (st) => { const s = await getState(st); return s.vara === 'online' && s.modem && s.kiss === 'online'; };
const idle = async (st) => (await getState(st)).session === 'idle';
const debugLog = (st) => { try { return fs.readFileSync(path.join(st.dir, 'ortoo-debug.log'), 'utf8'); } catch { return ''; } };
const rows = async (st) => (await api(st, 'GET', '/api/deliveries')).json;

// ------------------------------------------------- K9RAW: a raw station --
// Speaks the mock's command / data / KISS ports directly. Received data-port
// messages go to `rx` ({ text } or { file, name, data }); it answers like an
// Ortoo relay would: a file after a FWD gets "\x01ACK <crc> <size> <name>",
// a DLV / UND gets "\x01ACK DLV|UND <msgid>".
function rawStation(call, port) {
  const st = { call, connected: false, peer: null, rx: [], buf: Buffer.alloc(0), lastFwd: null };
  st.cmd = net.connect(port, '127.0.0.1');
  let lines = '';
  st.cmd.on('data', (d) => {
    lines += d.toString('latin1');
    let i;
    while ((i = lines.indexOf('\r')) !== -1) {
      const l = lines.slice(0, i).trim();
      lines = lines.slice(i + 1);
      const m = /^CONNECTED (\S+) (\S+)/.exec(l);
      if (m) { st.connected = true; st.peer = m[1] === call ? m[2] : m[1]; st.lastFwd = null; }
      if (l === 'DISCONNECTED') { st.connected = false; st.peer = null; }
    }
  });
  st.cmd.on('error', () => {});
  st.cmd.write(`MYCALL ${call}\rLISTEN ON\r`);
  st.data = net.connect(port + 1, '127.0.0.1');
  st.data.on('error', () => {});
  st.sendText = (t) => st.data.write(Buffer.from(`${t.length} ${t}`, 'latin1'));
  st.sendFile = (name, data) => {
    const payload = zlib.deflateRawSync(Buffer.concat([Buffer.from(`${name}#`, 'utf8'), data]));
    st.data.write(Buffer.concat([Buffer.from(`${payload.length}#`, 'latin1'), payload]));
  };
  st.data.on('data', (d) => {
    st.buf = Buffer.concat([st.buf, d]);
    for (;;) {
      const m = /^(\d{1,9})([ #])/.exec(st.buf.subarray(0, 12).toString('latin1'));
      if (!m) break;
      const n = Number(m[1]);
      const start = m[0].length;
      if (st.buf.length < start + n) break;
      const body = st.buf.subarray(start, start + n);
      st.buf = st.buf.subarray(start + n);
      if (m[2] === ' ') {
        const text = body.toString('latin1');
        st.rx.push({ text });
        if (text.startsWith('\x01FWD ')) st.lastFwd = text;
        const n2 = /^\x01(DLV|UND) (\S+)/.exec(text);
        if (n2) st.sendText(`\x01ACK ${n2[1]} ${n2[2]}`);
      } else {
        const raw = zlib.inflateRawSync(body);
        const k = raw.indexOf(0x23);
        const name = raw.subarray(0, k).toString('utf8');
        const data = raw.subarray(k + 1);
        st.rx.push({ file: true, name, data, fwd: st.lastFwd });
        if (st.lastFwd) st.sendText(`\x01ACK ${zlib.crc32(data).toString(16)} ${data.length} ${name}`);
      }
    }
  });
  st.call_ = (target) => st.cmd.write(`CONNECT ${call} ${target}\r`);
  st.hangUp = () => st.cmd.write('DISCONNECT\r');
  // KISS: one AX.25 UI frame (6-char addresses, written as given: lower case too).
  st.kiss = net.connect(port + 2, '127.0.0.1');
  st.kiss.on('error', () => {});
  const addr = (c, last) => {
    const [base, ssid = '0'] = c.split('-');
    const b = Buffer.alloc(7);
    for (let i = 0; i < 6; i++) b[i] = (base.charCodeAt(i) || 0x20) << 1 & 0xff;
    b[6] = 0x60 | (Number(ssid) << 1) | (last ? 1 : 0);
    return b;
  };
  st.ui = (src, dest, text) => {
    const f = Buffer.concat([Buffer.from([0x00]), addr(dest, false), addr(src, true), Buffer.from([0x03, 0xf0]), Buffer.from(text, 'utf8')]);
    const esc = [];
    for (const b of f) { if (b === 0xc0) esc.push(0xdb, 0xdc); else if (b === 0xdb) esc.push(0xdb, 0xdd); else esc.push(b); }
    st.kiss.write(Buffer.from([0xc0, ...esc, 0xc0]));
  };
  st.texts = () => st.rx.filter((r) => r.text).map((r) => r.text);
  st.stop = () => { st.cmd.destroy(); st.data.destroy(); st.kiss.destroy(); };
  return st;
}

// ---------------------------------------------------------------- setup --
const N3LO = {
  name: 'N3LO', call: 'n3lo', port: 8900, http: 3221,
  extra: {
    recentPaths: [{ target: 'w6abc', vias: [] }, { target: 'W6ABC', vias: [] }, { target: 'k1xyz', vias: ['w6def'] }, { target: 'K1XYZ', vias: ['W6DEF'] }],
    recentSendTo: [{ to: 'k9far', vias: ['k9raw'] }, { to: 'K9FAR', vias: ['K9RAW'] }, { to: 'w6abc', vias: [] }],
    ortooPeers: ['w6abc', 'W6ABC', 'k1xyz'],
    broadcastVias: ['w6def', 'W6DEF'],
  },
};
const W6ABC = { name: 'W6ABC', call: 'W6ABC', port: 8910, http: 3222 };
const K9RAW_PORT = 8920;
const allCaps = (s) => s === s.toUpperCase();

let mock; let edge; let raw;

(async () => {
  out(`workdir ${workdir}`);
  try {
    mock = startMockNet({ control: 0, rate: 4000, airScale: 0.25, stations: { N3LO: N3LO.port, W6ABC: W6ABC.port, K9RAW: K9RAW_PORT }, hear: [['N3LO', 'W6ABC'], ['N3LO', 'K9RAW']] }, { quiet: true });
    for (const st of [N3LO, W6ABC]) startOrtoo(st);
    raw = rawStation('K9RAW', K9RAW_PORT);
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
    await send('Emulation.setFocusEmulationEnabled', { enabled: true });
    await send('Browser.grantPermissions', { permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite'] });
    await waitFor(async () => (await online(N3LO)) && (await online(W6ABC)), 30000, 'Ortoo servers online');

    await scenario('load', 'settings.json with lower case and twins: CAPS, one entry each', async () => {
      const s = await getSettings(N3LO);
      check(s.callsign === 'N3LO', `callsign "n3lo" -> ${J(s.callsign)}`);
      check((await getState(N3LO)).mycall === 'N3LO', 'state.mycall N3LO');
      check(J(s.recentPaths) === J([{ target: 'W6ABC', vias: [] }, { target: 'K1XYZ', vias: ['W6DEF'] }]), `recentPaths ${J(s.recentPaths)}`);
      check(J(s.recentSendTo) === J([{ to: 'K9FAR', vias: ['K9RAW'] }, { to: 'W6ABC', vias: [] }]), `recentSendTo ${J(s.recentSendTo)}`);
      check(J(s.ortooPeers) === J(['W6ABC', 'K1XYZ']), `ortooPeers ${J(s.ortooPeers)}`);
      check(J(s.broadcastVias) === J(['W6DEF']), `broadcastVias ${J(s.broadcastVias)}`);
      check(/MYCALL N3LO\b/.test(debugLog(N3LO)) && !/MYCALL n3lo/.test(debugLog(N3LO)), 'MYCALL N3LO sent to the modem');
    });

    await send('Page.navigate', { url: `http://127.0.0.1:${N3LO.http}/` });
    await waitFor(() => evalIn("typeof openSendFile === 'function' && state.modem && state.modem.name === 'VardeFM' && settings.callsign === 'N3LO'"), 20000, 'N3LO page');

    await scenario('typing', 'Ortoo page: call-sign fields in CAPS as typed / pasted, cursor kept', async () => {
      const fields = await evalIn("[...document.querySelectorAll('input[data-callsign]')].map((el) => el.id ? `#${el.id}` : `#form-settings [name=${el.name}]`)");
      const want = ['#target', '#via1', '#via2', '#form-settings [name=callsign]', '#bc-via1', '#bc-via2', '#sf-to', '#sf-via1', '#sf-via2'];
      check(want.every((w) => fields.includes(w)) && fields.length === want.length, `call-sign fields: ${fields.join(' ')}`);
      // Through the real dialogs first: Send File To, Settings callsign.
      await evalIn("document.getElementById('m-sendfile').click()");
      await evalIn("document.getElementById('sf-to').focus()");
      await typeText('w6abc');
      const to = await fieldState('#sf-to');
      check(to.v === 'W6ABC' && to.s === 5, `Send File (opened from the menu): To "w6abc" -> "${to.v}"`);
      const note = await evalIn("document.getElementById('sf-route-note').textContent");
      check(/W6ABC/.test(note) && !/w6abc/.test(note), `route note follows in CAPS: "${note}"`);
      await evalIn("document.querySelectorAll('dialog').forEach((d) => { if (d.open) d.close(); })");
      for (const sel of fields) await typingChecks(sel, sel);
      await evalIn("document.querySelectorAll('dialog').forEach((d) => { if (d.open) d.close(); })");
      // Free text stays as typed.
      await prep('#bc-text', '', 0);
      await typeText('cq de k1abc, hello');
      await paste(' pasted text');
      const bc = await fieldState('#bc-text');
      check(bc.v === 'cq de k1abc, hello pasted text', `Broadcast text (free text) left as typed / pasted: "${bc.v}"`);
      // Chat is disabled while not linked: enabled, typed into and read in one
      // go (with the Broadcast dialog closed, as a modal makes the page inert).
      await evalIn("document.querySelectorAll('dialog').forEach((d) => { if (d.open) d.close(); })");
      const chat = await evalIn("(() => { const el = document.getElementById('message'); el.disabled = false; el.value = ''; el.focus(); document.execCommand('insertText', false, 'hello k1abc'); const v = el.value; el.value = ''; return v; })()");
      check(chat === 'hello k1abc', `chat message (free text) left as typed: "${chat}"`);
      await evalIn("document.querySelectorAll('dialog').forEach((d) => { if (d.open) d.close(); })");
      await evalIn("document.getElementById('message').disabled = !(state.session === 'connected')");
    });

    await scenario('api', 'lower case through the API', async () => {
      let r = await api(N3LO, 'POST', '/api/settings', { broadcastVias: ['w6abc', 'W6ABC', 'k1xyz'] });
      check(r.status === 200 && J(r.json.broadcastVias) === J(['W6ABC', 'K1XYZ']), `Broadcast Vias ["w6abc","W6ABC","k1xyz"] -> ${J(r.json && r.json.broadcastVias)}`);
      r = await api(N3LO, 'POST', '/api/settings', { callsign: ' n3lo ' });
      check(r.status === 200 && r.json.callsign === 'N3LO', `Settings callsign " n3lo " -> ${J(r.json && r.json.callsign)}`);
      await waitFor(() => online(N3LO), 15000, 'N3LO back online');

      r = await sendFile(N3LO, { name: 'own.txt', data: Buffer.from('x'), to: 'n3lo' });
      check(r.status === 400 && r.json.error === "That's your own call sign (N3LO).", `Send File To "n3lo" (our own call) refused: ${r.status} ${r.json && r.json.error}`);
      r = await sendFile(N3LO, { name: 'twin.txt', data: Buffer.from('x'), to: 'W6ABC', via1: 'w6abc' });
      check(r.status === 400 && /different/.test(r.json.error), `To W6ABC via "w6abc" refused as the same station: ${r.status} ${r.json && r.json.error}`);

      r = await api(N3LO, 'POST', '/api/connect', { callsign: 'w6abc' });
      check(r.status === 200, `Connect "w6abc" -> ${r.status}`);
      await waitFor(async () => (await getState(N3LO)).session === 'connected', 15000, 'link to W6ABC');
      check((await getState(N3LO)).peer === 'W6ABC', 'peer W6ABC');
      await sleep(1500);
      const s = await getSettings(N3LO);
      // The connect re-saves W6ABC with the modem it was made on.
      check(J(s.recentPaths) === J([{ target: 'W6ABC', vias: [], modem: 'VardeFM' }, { target: 'K1XYZ', vias: ['W6DEF'] }]), `Connect → Recent: still one W6ABC ${J(s.recentPaths)}`);
      const log = debugLog(N3LO);
      check(/S\/N: W6ABC runs Ortoo \(remembered from an earlier session\)/.test(log), 'W6ABC known from ortooPeers ("w6abc" in the file)');
      // A remembered peer: our hello goes with our first report, in one write
      // (snrHelloNow's oneWrite; a peer not known yet gets the hello alone).
      const after = log.slice(log.search(/S\/N: W6ABC runs Ortoo \(remembered from an earlier session\)/));
      const hello = /S\/N: hello to W6ABC \(our call; [^)]*\)(, with our first report)?/.exec(after);
      check(hello && hello[1] && /S\/N: held write \(hello \+ report\) released by /.test(after),
        `so our hello and first report went in one write (${hello ? hello[0] : 'no hello line'})`);
      await api(N3LO, 'POST', '/api/disconnect');
      await waitFor(() => idle(N3LO), 15000, 'link down');
      await waitFor(() => idle(W6ABC), 15000, 'W6ABC idle');

      r = await sendFile(N3LO, { name: 'direct-lc.txt', data: Buffer.from('to w6abc in lower case\n'), to: 'w6abc' });
      check(r.status === 200 && r.json.queued, `Send File To "w6abc" queued: ${r.status}`);
      await waitFor(() => fs.existsSync(path.join(W6ABC.files, 'direct-lc.txt')), 30000, 'W6ABC to save direct-lc.txt');
      await waitFor(async () => { const e = (await rows(N3LO)).find((x) => x.name === 'direct-lc.txt'); return e && e.status === 'delivered'; }, 20000, 'direct-lc.txt delivered');
      const row = (await rows(N3LO)).find((x) => x.name === 'direct-lc.txt');
      check(row.peer === 'W6ABC', `Deliveries row: to ${row.peer}`);
      const st = await getSettings(N3LO);
      check(J(st.recentSendTo) === J([{ to: 'W6ABC', vias: [] }, { to: 'K9FAR', vias: ['K9RAW'] }]), `Send File → Recent: W6ABC first, once ${J(st.recentSendTo)}`);
      await waitFor(() => idle(N3LO), 15000, 'N3LO idle');
    });

    await scenario('kiss', 'KISS frames with lower-case addresses: matched regardless of case, not rewritten', async () => {
      raw.ui('k9raw', 'cq', '');
      await waitFor(async () => (await api(N3LO, 'GET', '/api/state')).json.log.some((l) => /CQ from K9RAW/.test(l.text)), 15000, 'CQ from K9RAW shown');
      check(true, 'frame to "cq" from "k9raw": shown as CQ from K9RAW');
      raw.ui('k9raw', 'all', 'hello all, lower case');
      raw.ui('k9raw', 'n3lo', 'to n3lo in lower case');
      raw.ui('n3lo', 'all', 'own call in lower case');
      await waitFor(async () => { const l = (await api(N3LO, 'GET', '/api/state')).json.log; return l.some((x) => x.text === 'to n3lo in lower case'); }, 15000, 'the frame to n3lo');
      await sleep(1500);
      const log = (await api(N3LO, 'GET', '/api/state')).json.log;
      check(log.some((x) => x.kind === 'rx' && x.text === 'hello all, lower case'), 'frame to "all": shown (text as sent)');
      check(log.some((x) => x.kind === 'rx' && x.text === 'to n3lo in lower case'), 'frame to "n3lo": shown as addressed to us');
      check(!log.some((x) => x.text === 'own call in lower case'), 'frame from "n3lo": our own call, not shown as received');
      const heard = (await api(N3LO, 'GET', '/api/heard')).json.map((h) => h.callsign);
      check(heard.filter((c) => c.toUpperCase() === 'K9RAW').length === 1 && heard.includes('K9RAW'), `Heard: one K9RAW ${J(heard)}`);
      check(!heard.some((c) => c.toUpperCase() === 'N3LO'), 'Heard: not ourselves');
    });

    await scenario('receipt', 'Send File to "k9far" via "k9raw": CAPS on the air; a lower-case receipt delivers it', async () => {
      const data = Buffer.from('relayed through K9RAW\n');
      const r = await sendFile(N3LO, { name: 'receipt-lc.txt', data, to: 'k9far', via1: 'k9raw' });
      check(r.status === 200 && r.json.queued, `queued: ${r.status}`);
      const got = await waitFor(() => raw.rx.find((x) => x.file && x.name === 'receipt-lc.txt'), 30000, 'K9RAW to get the file');
      check(/^\x01FWD (N3LO_\S+) N3LO K9FAR K9RAW$/.test(got.fwd || ''), `FWD in CAPS: ${J(got.fwd)}`);
      const msgid = /^\x01FWD (\S+)/.exec(got.fwd)[1];
      await waitFor(async () => { const e = (await rows(N3LO)).find((x) => x.name === 'receipt-lc.txt'); return e && e.status === 'handed'; }, 20000, 'handed to K9RAW');
      await waitFor(() => !raw.connected && idle(N3LO), 20000, 'N3LO to hang up');
      raw.call_('N3LO');
      await waitFor(() => raw.connected, 10000, 'K9RAW linked with N3LO');
      raw.sendText(`\x01DLV ${msgid} k9far ${zlib.crc32(data).toString(16)} 20261116T120000Z`);
      await waitFor(() => raw.texts().includes(`\x01ACK DLV ${msgid}`), 15000, 'N3LO to confirm the receipt');
      raw.hangUp();
      await waitFor(async () => { const e = (await rows(N3LO)).find((x) => x.name === 'receipt-lc.txt'); return e && e.status === 'rdelivered'; }, 10000, 'rdelivered');
      check(true, 'lower-case receipt ("k9far") accepted: rdelivered');
      const s = await getSettings(N3LO);
      check(J(s.recentSendTo[0]) === J({ to: 'K9FAR', vias: ['K9RAW'] }) && s.recentSendTo.filter((p) => p.to === 'K9FAR').length === 1, `Send File → Recent: K9FAR via K9RAW first, once ${J(s.recentSendTo)}`);
      check(s.ortooPeers.includes('K9RAW') && s.ortooPeers.every(allCaps), `ortooPeers: K9RAW in CAPS ${J(s.ortooPeers)}`);
      await waitFor(() => idle(N3LO), 15000, 'N3LO idle');
    });

    await scenario('fwd-relay', 'FWD from K9RAW with "n3lo" next on the path (lower case): relayed', async () => {
      const msgid = 'K9RAW_20261116T120100Z_aaaaaa';
      raw.call_('N3LO');
      await waitFor(() => raw.connected, 10000, 'K9RAW linked with N3LO');
      const n0 = raw.rx.length;
      raw.sendText(`\x01FWD ${msgid} k9raw w6abc n3lo`);
      raw.sendFile('relay-lc.txt', Buffer.from('relay me to w6abc\n'));
      const ack = await waitFor(() => raw.rx.slice(n0).find((x) => x.text && /^\x01N?ACK /.test(x.text)), 15000, 'N3LO\'s answer');
      check(/^\x01ACK [0-9a-f]+ \d+ relay-lc\.txt$/i.test(ack.text), `N3LO took it as relay: ${J(ack.text)}`);
      raw.hangUp();
      await waitFor(() => fs.existsSync(path.join(W6ABC.files, 'relay-lc.txt')), 40000, 'W6ABC to get relay-lc.txt');
      check(true, 'W6ABC saved relay-lc.txt');
      const dlv = await waitFor(() => raw.texts().find((t) => t.startsWith(`\x01DLV ${msgid} `)), 60000, 'the receipt back at K9RAW');
      check(/^\x01DLV \S+ W6ABC /.test(dlv), `receipt passed back to K9RAW: ${J(dlv)}`);
      await waitFor(() => !raw.connected && idle(N3LO), 20000, 'link down');
    });

    await scenario('fwd-dest', 'FWD from K9RAW to "n3lo" (lower case): delivered here', async () => {
      const msgid = 'K9RAW_20261116T120200Z_bbbbbb';
      raw.call_('N3LO');
      await waitFor(() => raw.connected, 10000, 'K9RAW linked with N3LO');
      const n0 = raw.rx.length;
      raw.sendText(`\x01FWD ${msgid} k9far n3lo k9raw*`);
      raw.sendFile('dest-lc.txt', Buffer.from('for n3lo\n'));
      const ack = await waitFor(() => raw.rx.slice(n0).find((x) => x.text && /^\x01N?ACK /.test(x.text)), 15000, 'N3LO\'s answer');
      check(/^\x01ACK [0-9a-f]+ \d+ dest-lc\.txt$/i.test(ack.text), `N3LO took it as the destination: ${J(ack.text)}`);
      check(fs.existsSync(path.join(N3LO.files, 'dest-lc.txt')), 'saved in N3LO\'s folder');
      const row = await waitFor(async () => (await rows(N3LO)).find((x) => x.name === 'dest-lc.txt' && x.status === 'saved'), 10000, 'the Deliveries row');
      check(row.dir === 'rx', `Deliveries: received, ${row.status}`);
      // (The receipt is the last relay's job, here K9RAW's: our ACK is all the destination sends.)
      raw.hangUp();
      await waitFor(() => !raw.connected && idle(N3LO), 20000, 'link down');
    });

    await scenario('disk', 'settings.json as saved: CAPS only, no twins', async () => {
      const s = JSON.parse(fs.readFileSync(N3LO.settingsPath, 'utf8'));
      const calls = [s.callsign, ...s.broadcastVias, ...s.ortooPeers, ...s.recentPaths.flatMap((p) => [p.target, ...p.vias]), ...s.recentSendTo.flatMap((p) => [p.to, ...p.vias])];
      check(calls.every(allCaps), `every call sign in CAPS: ${J(calls)}`);
      const key = (p) => `${p.target || p.to}|${p.vias.join(',')}`;
      check(new Set(s.recentPaths.map(key)).size === s.recentPaths.length && new Set(s.recentSendTo.map(key)).size === s.recentSendTo.length
        && new Set(s.ortooPeers).size === s.ortooPeers.length, 'no twins in recentPaths / recentSendTo / ortooPeers');
    });

    await scenario('forms', 'forms (opened as files): call-sign fields in CAPS', async () => {
      const open = async (f, sel) => {
        await send('Page.navigate', { url: pathToFileURL(path.join(REPO, 'forms', `LAXNORTHEAST_${f}.html`)).href });
        await waitFor(() => evalIn(`document.readyState === 'complete' && !!document.querySelector(${J(sel)})`), 10000, `${f} loaded`);
        await sleep(300);
      };
      // Our own forms: CAPS with the cursor / selection kept.
      for (const f of ['CheckIn', 'CheckOut']) { await open(f, '#from'); await typingChecks('#from', `${f} #from`); }
      // The maintainer's forms are left as they are: their own uppercasing
      // (the cursor moves to the end; not checked here).
      for (const f of ['ICS213', 'ICS214', 'HAvBED', 'EDCAPACITYPOLL', 'ResourceRequest']) {
        await open(f, '#callsign');
        await prep('#callsign', '', 0);
        await typeText('k1');
        await paste('ab');
        const v = (await fieldState('#callsign')).v;
        check(v === 'K1AB', `${f} #callsign (form unchanged): typing "k1" and pasting "ab" -> "${v}"`);
      }
      // Check-In's To takes call signs or e-mail addresses: left as typed.
      await send('Page.navigate', { url: pathToFileURL(path.join(REPO, 'forms', 'LAXNORTHEAST_CheckIn.html')).href });
      await waitFor(() => evalIn("document.readyState === 'complete'"), 10000, 'Check-In loaded');
      await prep('#to', '', 0);
      await typeText('k6oli; ops@example.org');
      const f = await fieldState('#to');
      check(f.v === 'k6oli; ops@example.org', `Check-In To (calls or e-mails) left as typed: "${f.v}"`);
    });
  } catch (err) {
    out(`FATAL ${err.stack || err.message}`);
    results.push({ name: 'setup', title: err.message, ok: false });
  } finally {
    try { ws && ws.close(); } catch { /* gone */ }
    if (edge) await edge.close();
    for (const st of procs) st.proc.kill();
    if (raw) raw.stop();
    if (mock) mock.stop();
  }
  console.log('\n=== callsign-case-test summary ===');
  for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name.padEnd(10)} ${r.title}`);
  const passed = results.filter((r) => r.ok).length;
  console.log(`${passed}/${results.length} passed`);
  process.exit(passed === results.length ? 0 : 1);
})();
