// sendfile-ui-test.js — Send File: Recent stations and Heard's "Send file…",
// in Ortoo's own page (headless Edge).
//
//   node tools/sendfile-ui-test.js [workdir]
//
// 1. VardeFM (mock-net: N3LO 8770, W6ABC 8780; Ortoo on HTTP 3201 / 3202).
//    N3LO's settings have three Recent paths (W6ABC twice). W6ABC sends a CQ
//    so N3LO hears it. In N3LO's page:
//      - Connect → Recent still lists all three paths (unchanged);
//      - Send File → Recent lists W6ABC, K1XYZ (one entry per station, newest
//        first); picking one fills To only, the route note follows;
//      - a station with no Recent paths (W6ABC's page) has no Recent row;
//      - Heard: a click on the row still opens Connect; "Send file…" in the
//        row opens Send File with To filled instead, and Enter on it does not
//        open Connect;
//      - the file really goes: picked file + Send -> W6ABC saves it.
//      - delivered Send Files are remembered (settings.recentSendTo) and top
//        Send File → Recent with their relays: the direct one above, then one
//        to W6DEF (8740, HTTP 3204) via W6ABC once its receipt is back; a
//        call that fails and is then cancelled is not. Connect's recentPaths
//        stay as they were.
//    While linked (VardeFM 0.3.2: K7LNK 8750, N3LO-5 8760, the digipeaters
//    N3LO-7 9200 and W7DIG 9204 without Ortoo; Ortoo on HTTP 3205 / 3206):
//      - To = the linked peer (any case, SSID counts): Vias greyed out and
//        cleared, "Sent over the current link (N3LO-5 via N3LO-7).";
//      - typed Vias come back when To stops matching (or the link ends), are
//        forgotten when the dialog closes or the file is sent, and give way to
//        a Recent relay entry's own;
//      - To = another station: "You're linked with N3LO-5. To relay to K6ABC,
//        make N3LO-5 Via 1, or disconnect first.", note and Send's 409 alike;
//      - the link coming up or ending updates the open dialog at once;
//      - a file to the peer goes on the link, with no new call.
// 2. VARA FM (a fake VARA FM command port on 8790; Ortoo on HTTP 3203):
//    Send File has no To / Recent (it sends on the link), Heard rows have no
//    "Send file…", and a row click still fills Connect, Via included.
// 3. "Disconnect after my file is delivered" (Chat Setup; the checkbox's
//    tooltip and Help → Send File): an Ortoo with no modem (8795, HTTP 3207)
//    that then gets a fake VARA FM, none, a fake VardeFM and none again, the
//    page left open: the connected modem's sentence, both with no modem.
//
// Scratch ports only (CDP 9211); your settings.json is never touched.

'use strict';

const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');
const { spawn } = require('child_process');
const { startMockNet } = require('./mock-net');

const REPO = path.join(__dirname, '..');
const CDP = 9211;
const { launchEdge } = require('./edge'); // headless Edge, closed by snapshot (never other Edges)
const workdir = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), 'ortoo-sendfile-ui-test-'));
fs.mkdirSync(workdir, { recursive: true });
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
const t0 = Date.now();
const out = (...p) => console.log(`[${String(((Date.now() - t0) / 1000).toFixed(1)).padStart(5)} s]`, ...p);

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
    ws.send(JSON.stringify({ id: i, method, params }));
  });
}
async function evalIn(expr) {
  const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(`eval: ${JSON.stringify(r.exceptionDetails).slice(0, 300)}`);
  return r.result.value;
}
const $v = (sel, prop = 'value') => evalIn(`document.querySelector(${JSON.stringify(sel)}).${prop}`);
const sfRecentLabels = () => evalIn("[...document.querySelectorAll('#sf-recent option')].map((o) => o.textContent)");
// Picks Send File → Recent's entry with this label (as the operator would).
const pickSfRecent = (label) => evalIn(`(() => { const s = document.getElementById('sf-recent'); const o = [...s.options].find((x) => x.textContent === ${JSON.stringify(label)}); s.value = o.value; s.dispatchEvent(new Event('change')); })()`);
const openDialogs = () => evalIn("[...document.querySelectorAll('dialog')].filter((d) => d.open).map((d) => d.id)");
const closeDialogs = () => evalIn("document.querySelectorAll('dialog').forEach((d) => { if (d.open) d.close(); })");
async function openPage(http, modemName) {
  await send('Page.navigate', { url: `http://127.0.0.1:${http}/` });
  await waitFor(() => evalIn(`typeof openSendFile === 'function' && state.modem && state.modem.name === ${JSON.stringify(modemName)}`), 20000, `page on ${http} with ${modemName}`);
}

// ------------------------------------------------------------- servers --
const procs = [];
function startOrtoo(st) {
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
  const o = fs.openSync(path.join(st.dir, 'server.out'), 'a');
  st.proc = spawn(process.execPath, [path.join(REPO, 'server.js')], { env: { ...process.env, ORTOO_SETTINGS: st.settingsPath, PORT: String(st.http) }, stdio: ['ignore', o, o], windowsHide: true });
  procs.push(st);
}
const api = async (st, method, p, body) => {
  const r = await fetch(`http://127.0.0.1:${st.http}${p}`, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, json: await r.json().catch(() => null) };
};
const online = async (st) => { const r = await api(st, 'GET', '/api/state'); return r.json && r.json.state.vara === 'online' && r.json.state.modem; };

// A fake VARA FM: VERSION answer, OK to everything else; data port idle.
function fakeVara(port, version = 'VARA FM v4.4.0') {
  const socks = [];
  const cmd = net.createServer((s) => {
    socks.push(s);
    let buf = '';
    s.on('data', (d) => {
      buf += d.toString('latin1');
      let i;
      while ((i = buf.indexOf('\r')) !== -1) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (line) s.write(line === 'VERSION' ? `VERSION ${version}\r` : 'OK\r');
      }
    });
    s.on('error', () => {});
  }).listen(port, '127.0.0.1');
  const data = net.createServer((s) => { socks.push(s); s.on('error', () => {}); }).listen(port + 1, '127.0.0.1');
  return { stop: () => { socks.forEach((s) => s.destroy()); cmd.close(); data.close(); } };
}

const N3LO = {
  call: 'N3LO', port: 8770, http: 3201,
  extra: { recentPaths: [{ target: 'W6ABC', vias: [] }, { target: 'K1XYZ', vias: ['W6DEF'] }, { target: 'W6ABC', vias: ['W6DEF'] }] },
};
const W6ABC = { call: 'W6ABC', port: 8780, http: 3202 };
const W6DEF = { call: 'W6DEF', port: 8740, http: 3204 }; // behind W6ABC: N3LO reaches it only through W6ABC
const VARA = { call: 'N3LO', name: 'N3LO-varafm', port: 8790, http: 3203, extra: { recentPaths: [{ target: 'W6ABC', vias: [] }] } };

const LNK = { call: 'K7LNK', port: 8750, http: 3205, extra: { recentSendTo: [{ to: 'K6ABC', vias: ['N3LO-5'] }], recentPaths: [{ target: 'K1XYZ', vias: [] }] } };
const PEER = { call: 'N3LO-5', port: 8760, http: 3206 };
const DIGI = { call: 'N3LO-7', port: 9200 }; // digipeaters: mock-net only, no Ortoo
const DIGI2 = { call: 'W7DIG', port: 9204 };
const SWITCH = { call: 'K7SET', port: 8795, http: 3207 }; // its modem comes and goes (afterfile-*)

// --------------------------------------------------- Send File while linked --
// Like waitFor, but false on a timeout, so every check reports for itself.
async function settles(fn, ms = 3000) {
  try { await waitFor(fn, ms, 'it'); return true; } catch { return false; }
}
const sfState = () => evalIn(`(() => {
  const g = (i) => document.getElementById('sf-' + i);
  return { to: g('to').value, via1: g('via1').value, via2: g('via2').value, off1: g('via1').disabled, off2: g('via2').disabled, note: g('route-note').textContent };
})()`);
const greyed = (f) => f.off1 && f.off2 && !f.via1 && !f.via2;
const holds = (f, via1, via2 = '') => !f.off1 && !f.off2 && f.via1 === via1 && f.via2 === via2;
const setField = (which, v) => evalIn(`(() => { const e = document.getElementById('sf-${which}'); e.value = ${JSON.stringify(v)}; e.dispatchEvent(new Event('input', { bubbles: true })); })()`);
async function typeVias(to, via1, via2 = '') {
  await setField('to', to);
  await setField('via1', via1);
  await setField('via2', via2);
}
const openSf = () => evalIn("document.getElementById('m-sendfile').click()");
const cancelSf = () => evalIn("document.querySelector('#dlg-sendfile [data-close]').click()");
async function pickFile(name) {
  const f = path.join(workdir, name);
  fs.writeFileSync(f, `${name} ${Date.now()}\n`);
  const doc = await send('DOM.getDocument');
  const q = await send('DOM.querySelector', { nodeId: doc.root.nodeId, selector: '#sf-file' });
  await send('DOM.setFileInputFiles', { nodeId: q.nodeId, files: [f] });
  await waitFor(() => evalIn("!document.getElementById('sf-send').disabled"), 3000, 'Send enabled');
  return f;
}
async function sendError() {
  await evalIn("document.getElementById('sf-error').hidden = true");
  await evalIn("document.getElementById('sf-send').click()");
  await settles(() => evalIn("!document.getElementById('sf-error').hidden"));
  return $v('#sf-error', 'textContent');
}
const stateOf = async (st) => (await api(st, 'GET', '/api/state')).json.state;
async function linkUp(to, vias = []) {
  const r = await api(LNK, 'POST', '/api/connect', { callsign: to.call, via1: vias[0] || '', via2: vias[1] || '' });
  if (r.status !== 200) throw new Error(`connect ${to.call}: ${r.status} ${JSON.stringify(r.json)}`);
  await waitFor(async () => (await stateOf(LNK)).session === 'connected' && (await stateOf(to)).session === 'connected', 15000, `the link with ${to.call}`);
}
async function linkDown(to) {
  if ((await stateOf(LNK)).session !== 'idle') await api(LNK, 'POST', '/api/disconnect');
  await waitFor(async () => (await stateOf(LNK)).session === 'idle' && (await stateOf(to)).session === 'idle', 15000, `the link with ${to.call} to end`);
}
const pageLinked = (call) => waitFor(() => evalIn(`state.session === 'connected' && state.peer === ${JSON.stringify(call)}`), 5000, `the page to show the link with ${call}`);
const linkedElse = (peer, to) => `You're linked with ${peer}. To relay to ${to}, make ${peer} Via 1, or disconnect first.`;
const overLink = (how) => `Sent over the current link (${how}).`;


// ------------------------------------ "Disconnect after my file is delivered" --
const AF_LABEL = 'Disconnect after my file is delivered';
const AF_VARDE = 'After the other station confirms your file, and no chat or file has been sent or received for 10 s.';
const AF_VARA = "VARA FM can't confirm delivery: disconnects right after a file is sent or received.";
const afText = () => evalIn(`(() => {
  const box = document.querySelector('#form-settings [name="autoDisconnectAfterFile"]');
  const dd = [...document.querySelectorAll('#dlg-help dt')].find((d) => d.textContent === 'Send File').nextElementSibling;
  const squash = (s) => s.replace(/\\s+/g, ' ').trim();
  return { label: squash(box.closest('label').textContent), tip: box.closest('label').title, help: squash(dd.textContent) };
})()`);
// want: the sentence(s) shown; never: what must not be there with them.
async function checkAfText(when, want, never = []) {
  const tipOk = await settles(async () => (await afText()).tip === want);
  check(tipOk, `${when}, tooltip: "${(await afText()).tip}" (wanted "${want}")`);
  const helpOk = await settles(async () => {
    const { help } = await afText();
    return help.includes(want) && never.every((n) => !help.includes(n));
  });
  check(helpOk, `${when}, Help → Send File ${helpOk ? 'has only that' : `without exactly that: "…${(await afText()).help.slice(-150)}"`}`);
}
const pageModem = (name) => waitFor(() => evalIn(name ? `state.vara === 'online' && state.modem && state.modem.name === '${name}'` : "state.vara !== 'online'"), 20000, `the page to show ${name || 'no modem'}`);

let mock; let vara; let edge; let switched;

(async () => {
  out(`workdir ${workdir}`);
  try {
    mock = startMockNet({
      control: 0, rate: 4000, airScale: 0.25,
      stations: Object.fromEntries([N3LO, W6ABC, W6DEF, LNK, PEER, DIGI, DIGI2].map((s) => [s.call, s.port])),
      // K7LNK hears N3LO too: the peer whose call is the start of N3LO-7 (linked-restore).
      hear: [['N3LO', 'W6ABC'], ['W6ABC', 'W6DEF'],
        ['K7LNK', 'N3LO-5'], ['K7LNK', 'N3LO-7'], ['N3LO-7', 'N3LO-5'], ['N3LO-7', 'W7DIG'], ['W7DIG', 'N3LO-5'], ['K7LNK', 'N3LO']],
      versions: { K7LNK: 'VardeFM 0.3.2', 'N3LO-5': 'VardeFM 0.3.2' },
      digi: [DIGI.call, DIGI2.call],
    }, { quiet: true });
    const calls = [];
    mock.events.on('call', (c) => calls.push(c));
    vara = fakeVara(VARA.port);
    for (const st of [N3LO, W6ABC, W6DEF, LNK, PEER, VARA, SWITCH]) startOrtoo(st);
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
    await send('DOM.enable');
    await waitFor(async () => (await online(N3LO)) && (await online(W6ABC)) && (await online(W6DEF))
      && (await online(LNK)) && (await online(PEER)) && (await online(VARA)), 30000, 'Ortoo servers online');
    await waitFor(async () => (await api(N3LO, 'GET', '/api/state')).json.state.kiss === 'online'
      && (await api(W6ABC, 'GET', '/api/state')).json.state.kiss === 'online', 15000, 'KISS online');
    // W6ABC's CQ: N3LO hears it.
    const cq = await api(W6ABC, 'POST', '/api/cq');
    if (cq.status !== 200) throw new Error(`CQ -> ${cq.status}`);
    await waitFor(async () => (await api(N3LO, 'GET', '/api/heard')).json.some((h) => h.callsign === 'W6ABC'), 15000, 'N3LO to hear W6ABC');

    await openPage(N3LO.http, 'VardeFM');

    await scenario('connect-recent', 'VardeFM: Connect → Recent lists all three paths (VARA FM-era Vias: target only)', async () => {
      await evalIn("document.getElementById('m-connect').click()");
      const opts = await evalIn("[...document.querySelectorAll('#recent-path option')].map((o) => o.textContent)");
      // Untagged entries are VARA FM's, and this VardeFM ("mock-net") has no Via anyway.
      check(JSON.stringify(opts) === JSON.stringify(['', 'W6ABC (direct)', 'K1XYZ (target only)', 'W6ABC (target only)']), `Connect → Recent: ${JSON.stringify(opts)}`);
      check(!(await $v('#recent-row', 'hidden')), 'Recent row shown');
      await closeDialogs();
    });

    await scenario('sendfile-recent', 'VardeFM: Send File → Recent, one entry per station, fills To only', async () => {
      await evalIn("document.getElementById('m-sendfile').click()");
      check(JSON.stringify(await openDialogs()) === '["dlg-sendfile"]', 'Send File open');
      check(!(await $v('#sf-route', 'hidden')) && !(await $v('#sf-recent-row', 'hidden')), 'To and Recent shown');
      const opts = await sfRecentLabels();
      check(JSON.stringify(opts) === JSON.stringify(['', 'W6ABC', 'K1XYZ']), `Send File → Recent, nothing delivered yet: Connect's stations ${JSON.stringify(opts)} (newest first, no duplicates)`);
      check((await $v('#sf-to')) === '' && (await $v('#sf-recent')) === '', 'To empty, Recent blank at open (not linked)');
      await evalIn("document.getElementById('sf-via1').value = 'W6DEF'");
      await pickSfRecent('K1XYZ');
      check((await $v('#sf-to')) === 'K1XYZ', `picking K1XYZ fills To: "${await $v('#sf-to')}"`);
      check((await $v('#sf-via1')) === 'W6DEF' && (await $v('#sf-via2')) === '', 'Via 1 / Via 2 left as they were (a recent path\'s Vias are digipeaters, not relays)');
      const note = await $v('#sf-route-note', 'textContent');
      check(/calls W6DEF, hands the file over/.test(note) && /on to K1XYZ/.test(note), `route note follows: "${note}"`);
      await closeDialogs();
      await evalIn("document.getElementById('m-sendfile').click()");
      check((await $v('#sf-to')) === '' && (await $v('#sf-via1')) === '' && (await $v('#sf-recent')) === '', 'reopened: fields reset');
      await closeDialogs();
    });

    await scenario('heard-row', 'VardeFM: a click on a Heard row still opens Connect', async () => {
      await evalIn("document.getElementById('m-heard').click()");
      await waitFor(() => evalIn("[...document.querySelectorAll('#heard-body tr')].some((tr) => tr.querySelector('.call').textContent === 'W6ABC')"), 5000, 'W6ABC row');
      const row = "[...document.querySelectorAll('#heard-body tr')].find((tr) => tr.querySelector('.call').textContent === 'W6ABC')";
      check((await evalIn(`${row}.querySelector('button.heard-sendfile') && ${row}.querySelector('button.heard-sendfile').textContent`)) === 'Send file…', 'the row has a "Send file…" button');
      check(/Send file… to send it a file/.test(await $v('#heard-hint', 'textContent')), `hint: "${await $v('#heard-hint', 'textContent')}"`);
      await evalIn(`${row}.querySelector('.when').click()`);
      check(JSON.stringify(await openDialogs()) === '["dlg-connect"]' && (await $v('#target')) === 'W6ABC', `row click: Connect open with W6ABC (open: ${JSON.stringify(await openDialogs())}, target "${await $v('#target')}")`);
      await closeDialogs();
      // Enter on the button: not the row's Enter (that would open Connect).
      await evalIn("document.getElementById('m-heard').click()");
      await evalIn(`${row}.querySelector('button.heard-sendfile').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))`);
      check(JSON.stringify(await openDialogs()) === '["dlg-heard"]', `Enter on "Send file…" does not open Connect (open: ${JSON.stringify(await openDialogs())})`);
      await closeDialogs();
    });

    await scenario('heard-sendfile', 'VardeFM: Heard → "Send file…" opens Send File with To, and the file goes', async () => {
      const row = "[...document.querySelectorAll('#heard-body tr')].find((tr) => tr.querySelector('.call').textContent === 'W6ABC')";
      await evalIn("document.getElementById('m-heard').click()");
      await evalIn(`${row}.querySelector('button.heard-sendfile').click()`);
      check(JSON.stringify(await openDialogs()) === '["dlg-sendfile"]', `Heard closed, Send File open (open: ${JSON.stringify(await openDialogs())})`);
      check((await $v('#sf-to')) === 'W6ABC' && (await $v('#sf-via1')) === '' && (await $v('#sf-via2')) === '', `To W6ABC, no Via ("${await $v('#sf-to')}")`);
      check(/calls W6ABC, sends the file and hangs up/.test(await $v('#sf-route-note', 'textContent')), `route note: "${await $v('#sf-route-note', 'textContent')}"`);
      const f = path.join(workdir, 'heard-pick.txt');
      fs.writeFileSync(f, `sent from Heard ${Date.now()}\n`);
      const doc = await send('DOM.getDocument');
      const q = await send('DOM.querySelector', { nodeId: doc.root.nodeId, selector: '#sf-file' });
      await send('DOM.setFileInputFiles', { nodeId: q.nodeId, files: [f] });
      await waitFor(() => evalIn("!document.getElementById('sf-send').disabled"), 3000, 'Send enabled');
      await evalIn("document.getElementById('sf-send').click()");
      await waitFor(() => evalIn("!document.getElementById('dlg-sendfile').open"), 5000, 'Send File to close');
      const got = await waitFor(() => fs.readdirSync(W6ABC.files).find((n) => n.startsWith('heard-pick')), 30000, 'W6ABC to save the file');
      check(fs.readFileSync(path.join(W6ABC.files, got), 'utf8') === fs.readFileSync(f, 'utf8'), `W6ABC saved ${got}, identical`);
      await waitFor(async () => (await api(N3LO, 'GET', '/api/state')).json.state.session === 'idle', 15000, 'N3LO to hang up');
    });

    await scenario('recent-delivered', 'VardeFM: delivered Send Files (direct, relayed) top Recent with their relays; failed / cancelled ones never', async () => {
      const sendApi = async (name, to, vias) => {
        const r = await fetch(`http://127.0.0.1:${N3LO.http}/api/sendfile`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/octet-stream', 'X-Filename': name, 'X-To': to, 'X-Via1': vias[0] || '', 'X-Via2': vias[1] || '' },
          body: Buffer.from(`${name} ${Date.now()}\n`),
        });
        if (r.status !== 200) throw new Error(`sendfile ${name}: ${r.status}`);
      };
      const row = async (name) => (await api(N3LO, 'GET', '/api/deliveries')).json.find((e) => e.dir === 'tx' && e.name === name) || null;
      const saved = () => JSON.parse(fs.readFileSync(N3LO.settingsPath, 'utf8'));
      // The direct Send File from Heard (heard-sendfile) was delivered.
      check(JSON.stringify(saved().recentSendTo) === '[{"to":"W6ABC","vias":[]}]', `after the direct send: recentSendTo ${JSON.stringify(saved().recentSendTo)}`);
      // Relayed: N3LO -> W6DEF via W6ABC; remembered when W6DEF's receipt is back.
      await sendApi('relay-pick.txt', 'W6DEF', ['W6ABC']);
      await waitFor(async () => { const e = await row('relay-pick.txt'); return e && ['rdelivered', 'undeliverable', 'rejected', 'mismatch'].includes(e.status); }, 90000, 'the relayed file\'s receipt');
      check((await row('relay-pick.txt')).status === 'rdelivered', `relayed file delivered (${(await row('relay-pick.txt')).status})`);
      await waitFor(async () => (await api(N3LO, 'GET', '/api/state')).json.state.session === 'idle', 20000, 'N3LO idle');
      // Failed and then cancelled: K9NOT isn't on the air.
      await sendApi('fail-pick.txt', 'K9NOT', []);
      await waitFor(async () => (await api(N3LO, 'GET', '/api/relay')).json.items.some((i) => i.name === 'fail-pick.txt' && !!i.lastError && i.status === 'queued')
        && (await api(N3LO, 'GET', '/api/state')).json.state.session === 'idle', 20000, 'the call to K9NOT to fail');
      check(!saved().recentSendTo.some((p) => p.to === 'K9NOT'), 'a failed call: not remembered');
      const c = await api(N3LO, 'POST', '/api/relay/cancel', { id: (await row('fail-pick.txt')).id });
      check(c.status === 200, `cancel the queued file -> ${c.status}`);
      await waitFor(async () => (await row('fail-pick.txt')).status === 'cancelled', 5000, 'cancelled');
      const rs = saved().recentSendTo;
      check(JSON.stringify(rs) === '[{"to":"W6DEF","vias":["W6ABC"]},{"to":"W6ABC","vias":[]}]', `recentSendTo newest first, no K9NOT: ${JSON.stringify(rs)}`);
      check(JSON.stringify(saved().recentPaths) === JSON.stringify(N3LO.extra.recentPaths), 'Connect\'s recentPaths untouched');
      // The dialog: delivered ones first, then Connect's stations not listed yet.
      await openPage(N3LO.http, 'VardeFM');
      await evalIn("document.getElementById('m-sendfile').click()");
      const labels = await sfRecentLabels();
      check(JSON.stringify(labels) === JSON.stringify(['', 'W6DEF via W6ABC (relay)', 'W6ABC (direct)', 'K1XYZ']), `Send File → Recent: ${JSON.stringify(labels)}`);
      await pickSfRecent('W6DEF via W6ABC (relay)');
      check((await $v('#sf-to')) === 'W6DEF' && (await $v('#sf-via1')) === 'W6ABC' && (await $v('#sf-via2')) === '', `relay entry fills To and Vias: ${await $v('#sf-to')} via "${await $v('#sf-via1')}", "${await $v('#sf-via2')}"`);
      check(/calls W6ABC, hands the file over/.test(await $v('#sf-route-note', 'textContent')), `route note: "${await $v('#sf-route-note', 'textContent')}"`);
      await pickSfRecent('W6ABC (direct)');
      check((await $v('#sf-to')) === 'W6ABC' && (await $v('#sf-via1')) === '' && (await $v('#sf-via2')) === '', 'direct entry fills To and clears the Vias (it used none)');
      await evalIn("document.getElementById('sf-via1').value = 'W6DEF'");
      await pickSfRecent('K1XYZ');
      check((await $v('#sf-to')) === 'K1XYZ' && (await $v('#sf-via1')) === 'W6DEF', 'a Connect station still fills To only');
      await closeDialogs();
    });

    await scenario('no-recent', 'VardeFM: no Recent paths, no Recent row in Send File', async () => {
      await openPage(W6ABC.http, 'VardeFM');
      await evalIn("document.getElementById('m-sendfile').click()");
      check(!(await $v('#sf-route', 'hidden')) && (await $v('#sf-recent-row', 'hidden')), 'To shown, Recent hidden');
      await closeDialogs();
    });

    await openPage(LNK.http, 'VardeFM');

    await scenario('linked-direct', 'linked, To = the peer: Vias greyed out and cleared, direct link note', async () => {
      try {
        await linkUp(PEER);
        await pageLinked(PEER.call);
        await openSf();
        let f = await sfState();
        check(f.to === 'N3LO-5', `To is the peer at open: "${f.to}"`);
        check(greyed(f), `Vias empty and disabled at open: ${JSON.stringify(f)}`);
        check(f.note === overLink('N3LO-5'), `direct note: "${f.note}"`);
        await setField('to', 'n3lo-5');
        f = await sfState();
        check(greyed(f) && f.note === overLink('N3LO-5'), `any case matches: ${JSON.stringify(f)}`);
        await setField('to', 'N3LO');
        f = await sfState();
        check(holds(f, '') && f.note === linkedElse('N3LO-5', 'N3LO'), `SSID counts, N3LO is another station: ${JSON.stringify(f)}`);
      } finally { await closeDialogs(); await linkDown(PEER); }
    });

    await scenario('linked-via', 'linked through digipeaters: the note names the path, on both ends', async () => {
      try {
        await linkUp(PEER, [DIGI.call]);
        await pageLinked(PEER.call);
        await openSf();
        let f = await sfState();
        check(greyed(f), `calling side: Vias disabled: ${JSON.stringify(f)}`);
        check(f.note === overLink('N3LO-5 via N3LO-7'), `calling side: "${f.note}"`);
        await closeDialogs();
        await linkDown(PEER);

        // Called side, dialog already open: its path arrives after CONNECTED (\x01VIA).
        await openPage(PEER.http, 'VardeFM');
        await openSf();
        await setField('to', 'K7LNK');
        await linkUp(PEER, [DIGI.call]);
        await waitFor(async () => (await stateOf(PEER)).route.length === 1, 10000, 'the called side to get the path');
        check(await settles(async () => (await sfState()).note === overLink('K7LNK via N3LO-7')), `called side, once VIA arrives: "${(await sfState()).note}"`);
        await closeDialogs();
        await linkDown(PEER);

        await openPage(LNK.http, 'VardeFM');
        await linkUp(PEER, [DIGI.call, DIGI2.call]);
        await pageLinked(PEER.call);
        await openSf();
        f = await sfState();
        check(f.note === overLink('N3LO-5 via N3LO-7, W7DIG'), `two hops, joined as in "Connected to": "${f.note}"`);
      } finally { await closeDialogs(); await linkDown(PEER); await openPage(LNK.http, 'VardeFM'); }
    });

    await scenario('linked-other', 'linked, To = another station: how to relay; note and Send\'s 409 alike', async () => {
      try {
        await linkUp(PEER);
        await pageLinked(PEER.call);
        await openSf();
        await typeVias('K6ABC', '');
        let f = await sfState();
        const want = linkedElse('N3LO-5', 'K6ABC');
        check(holds(f, '') && f.note === want, `note: ${JSON.stringify(f)}`);
        await pickFile('other-pick.txt');
        let err = await sendError();
        check(err === want, `Send's error (the server's 409): "${err}"`);
        await setField('via1', 'W6DEF');
        check((await sfState()).note === want, `Via 1 not the peer, same note: "${(await sfState()).note}"`);
        err = await sendError();
        check(err === want, `and the same 409: "${err}"`);
        await setField('via1', 'N3LO-5');
        f = await sfState();
        check(f.note === 'Sent on the link with N3LO-5, which passes it on to K6ABC; a receipt comes back.', `peer as Via 1, relay note as before: "${f.note}"`);
        await setField('to', '');
        check((await sfState()).note === '', `To empty, no note: "${(await sfState()).note}"`);
        await setField('to', 'N3LO-5');
        f = await sfState();
        check(greyed(f) && f.note === overLink('N3LO-5'), `To back to the peer, at once: ${JSON.stringify(f)}`);
      } finally { await closeDialogs(); await linkDown(PEER); }
    });

    await scenario('linked-restore', 'typed Vias: saved while To = the peer, back when it stops matching', async () => {
      try {
        await linkUp(PEER);
        await pageLinked(PEER.call);
        await openSf();
        await typeVias('K6ABC', 'W6DEF', 'W6XYZ');
        await setField('to', 'N3LO-5');
        check(greyed(await sfState()), `To = peer, cleared and disabled: ${JSON.stringify(await sfState())}`);
        await setField('to', 'n3lo-5');
        await evalIn('renderState()'); // a state event while it matches must not save the empty fields
        await setField('to', 'K6ABC');
        check(holds(await sfState(), 'W6DEF', 'W6XYZ'), `To changed, restored: ${JSON.stringify(await sfState())}`);
        await setField('to', 'N3LO-5');
        check(greyed(await sfState()), `matched again: ${JSON.stringify(await sfState())}`);
        await setField('to', '');
        check(holds(await sfState(), 'W6DEF', 'W6XYZ'), `To emptied, restored: ${JSON.stringify(await sfState())}`);

        await setField('to', 'N3LO-5');
        await pickSfRecent('K1XYZ');
        check(holds(await sfState(), 'W6DEF', 'W6XYZ'), `Recent station (To only), restored: ${JSON.stringify(await sfState())}`);
        await setField('to', 'N3LO-5');
        await pickSfRecent('K6ABC via N3LO-5 (relay)');
        check(holds(await sfState(), 'N3LO-5'), `Recent relay entry, its Vias and not the saved ones: ${JSON.stringify(await sfState())}`);

        await typeVias('K6ABC', 'W6DEF', 'W6XYZ');
        await setField('to', 'N3LO-5');
        check(greyed(await sfState()), `cleared before closing: ${JSON.stringify(await sfState())}`);
        await cancelSf();
        await openSf();
        await setField('to', 'K6ABC');
        check(holds(await sfState(), ''), `closed and reopened, forgotten: ${JSON.stringify(await sfState())}`);
        await closeDialogs();
        await linkDown(PEER);

        // Typing N3LO-7 passes through the peer's own call.
        await linkUp(N3LO);
        await pageLinked(N3LO.call);
        await openSf();
        await typeVias('', 'W6DEF', 'W6XYZ');
        await evalIn("document.getElementById('sf-to').focus()");
        for (const c of 'N3LO') await send('Input.insertText', { text: c });
        check(greyed(await sfState()), `typed "N3LO", the peer: ${JSON.stringify(await sfState())}`);
        for (const c of '-7') await send('Input.insertText', { text: c });
        const f = await sfState();
        check(f.to === 'N3LO-7' && holds(f, 'W6DEF', 'W6XYZ'), `typed on to "N3LO-7", restored: ${JSON.stringify(f)}`);
        check(f.note === linkedElse('N3LO', 'N3LO-7'), `and its note: "${f.note}"`);
      } finally { await closeDialogs(); await linkDown(PEER); await linkDown(N3LO); }
    });

    await scenario('linked-live', 'dialog open: the link coming up or ending updates it at once', async () => {
      try {
        await openSf();
        await typeVias('N3LO-5', 'W6DEF', 'W6XYZ');
        await linkUp(PEER);
        await pageLinked(PEER.call);
        check(await settles(async () => greyed(await sfState())), `link up, cleared and disabled: ${JSON.stringify(await sfState())}`);
        check(await settles(async () => (await sfState()).note === overLink('N3LO-5')), `link up, note: "${(await sfState()).note}"`);
        await linkDown(PEER);
        check(await settles(async () => holds(await sfState(), 'W6DEF', 'W6XYZ')), `link ended, restored: ${JSON.stringify(await sfState())}`);
        check(await settles(async () => /calls W6DEF, hands the file over/.test((await sfState()).note)), `link ended, not-linked note: "${(await sfState()).note}"`);

        // Another station in To: only the note follows the link.
        await typeVias('K6ABC', '');
        await linkUp(PEER);
        await pageLinked(PEER.call);
        check(await settles(async () => (await sfState()).note === linkedElse('N3LO-5', 'K6ABC')), `link up, To = another: "${(await sfState()).note}"`);
        await linkDown(PEER);
        check(await settles(async () => /calls K6ABC, sends the file and hangs up/.test((await sfState()).note)), `link ended, To = another: "${(await sfState()).note}"`);
      } finally { await closeDialogs(); await linkDown(PEER); }
    });

    await scenario('linked-send', 'Vias typed, To = the peer, Send: goes on the link, saved Vias forgotten', async () => {
      try {
        await linkUp(PEER);
        await pageLinked(PEER.call);
        await openSf();
        await typeVias('K6ABC', 'W6DEF', 'W6XYZ');
        await setField('to', 'N3LO-5');
        const file = await pickFile('link-pick.txt');
        const before = calls.length;
        await evalIn("document.getElementById('sf-send').click()");
        const closed = await settles(() => evalIn("!document.getElementById('dlg-sendfile').open"), 5000);
        check(closed, `Send accepted${closed ? '' : `: "${await $v('#sf-error', 'textContent')}"`}`);
        if (!closed) return; // refused: nothing to follow
        const got = await waitFor(() => fs.readdirSync(PEER.files).find((n) => n.startsWith('link-pick')), 20000, 'N3LO-5 to save the file');
        check(fs.readFileSync(path.join(PEER.files, got), 'utf8') === fs.readFileSync(file, 'utf8'), `N3LO-5 saved ${got}, identical`);
        check(calls.length === before && (await stateOf(LNK)).session === 'connected', `same link, no new call (${calls.length - before})`);
        await openSf();
        await setField('to', 'K6ABC');
        check(holds(await sfState(), ''), `after sending, forgotten: ${JSON.stringify(await sfState())}`);
      } finally { await closeDialogs(); await linkDown(PEER); }
    });

    await scenario('linked-unchanged', 'own call, own call as Via, and the 409 in its other cases stay as they were', async () => {
      const post = async (to, via1) => {
        const r = await fetch(`http://127.0.0.1:${LNK.http}/api/sendfile`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/octet-stream', 'X-Filename': 'api-pick.txt', 'X-To': to, 'X-Via1': via1 },
          body: Buffer.from('x\n'),
        });
        return { status: r.status, error: (await r.json()).error };
      };
      try {
        await linkUp(PEER);
        await pageLinked(PEER.call);
        await openSf();
        await pickFile('refused-pick.txt');
        await typeVias('K7LNK', '');
        let err = await sendError();
        check(err === "That's your own call sign (K7LNK).", `own call as To: "${err}"`);
        await typeVias('K6ABC', 'K7LNK');
        err = await sendError();
        check(err === "Your own callsign can't be a Via", `own call as Via: "${err}"`);
        let r = await post('n3lo-5', 'W6DEF');
        check(r.status === 409 && r.error === 'Linked with N3LO-5. Disconnect first, or send through N3LO-5 (Via 1).', `API, To = peer with a Via: ${r.status} "${r.error}"`);
        await closeDialogs();
        await linkDown(PEER);
        const c = await api(LNK, 'POST', '/api/connect', { callsign: 'K0NON' });
        if (c.status !== 200) throw new Error(`connect K0NON: ${c.status}`);
        r = await post('K6ABC', '');
        check(r.status === 409 && r.error === 'Linked with K0NON. Disconnect first, or send through K0NON (Via 1).', `while still calling: ${r.status} "${r.error}"`);
        await api(LNK, 'POST', '/api/abort');
      } finally { await closeDialogs(); await linkDown(PEER); }
    });

    await scenario('vara', 'VARA FM: Send File without To / Recent, no "Send file…" in Heard, row click fills Connect', async () => {
      await openPage(VARA.http, 'VARA FM');
      await evalIn("document.getElementById('m-sendfile').click()");
      check((await $v('#sf-route', 'hidden')) && (await $v('#sf-recent-row', 'hidden')), 'no To, no Recent (VARA FM sends on the link)');
      await closeDialogs();
      // Heard entries come from KISS traffic; here they are put in directly.
      await evalIn("document.getElementById('m-heard').click()");
      await sleep(800); // its own /api/heard fetch (empty here) is done
      await evalIn("heard = [{ callsign: 'K1VAR', path: ['W6XYZ'], count: 2, lastHeard: new Date().toISOString(), firstHeard: new Date().toISOString(), lastInfo: '' }]; renderHeard();");
      check((await evalIn("document.querySelectorAll('#heard-body tr').length")) === 1 && !(await evalIn("document.querySelector('#heard-body button')")), 'Heard row without "Send file…"');
      check((await $v('#heard-hint', 'textContent')) === 'Click a station to fill in the Connect dialog.', `hint: "${await $v('#heard-hint', 'textContent')}"`);
      await evalIn("document.querySelector('#heard-body tr .call').click()");
      check(JSON.stringify(await openDialogs()) === '["dlg-connect"]' && (await $v('#target')) === 'K1VAR' && (await $v('#via1')) === 'W6XYZ',
        `row click: Connect with K1VAR via ${await $v('#via1')} (open: ${JSON.stringify(await openDialogs())})`);
      await closeDialogs();
    });

    await send('Page.navigate', { url: `http://127.0.0.1:${SWITCH.http}/` });
    await waitFor(() => evalIn(`location.port === '${SWITCH.http}' && typeof openChatSetup === 'function' && !!settings && settings.callsign === '${SWITCH.call}'`), 20000, 'the page with no modem');
    await evalIn('openChatSetup()'); // open throughout: the text follows the modem

    await scenario('afterfile-label', 'Chat Setup: the checkbox\'s label', async () => {
      const { label } = await afText();
      check(label === AF_LABEL, `label: "${label}"`);
    });

    await scenario('afterfile-none', 'no modem: both sentences', async () => {
      await pageModem(null);
      await checkAfText('no modem', `VardeFM: ${AF_VARDE} ${AF_VARA}`);
    });

    await scenario('afterfile-vara', 'VARA FM connects: only its sentence', async () => {
      switched = fakeVara(SWITCH.port);
      await pageModem('VARA FM');
      await checkAfText('VARA FM', AF_VARA, [AF_VARDE]);
    });

    await scenario('afterfile-vardefm', 'VARA FM drops (both), VardeFM connects: only its sentence', async () => {
      switched.stop();
      switched = null;
      await pageModem(null);
      await checkAfText('VARA FM gone', `VardeFM: ${AF_VARDE} ${AF_VARA}`);
      switched = fakeVara(SWITCH.port, 'VardeFM 0.3.2');
      await pageModem('VardeFM');
      await checkAfText('VardeFM', AF_VARDE, [AF_VARA, `VardeFM: ${AF_VARDE}`]);
      switched.stop();
      switched = null;
      await pageModem(null);
      await checkAfText('VardeFM gone', `VardeFM: ${AF_VARDE} ${AF_VARA}`);
      await closeDialogs();
    });
  } catch (err) {
    out(`FAIL setup: ${err.message}`);
    results.push({ name: 'setup', title: err.message, ok: false });
  }

  if (ws) ws.close();
  if (edge) await edge.close();
  for (const st of procs) if (st.proc) st.proc.kill();
  if (vara) vara.stop();
  if (switched) switched.stop();
  if (mock) mock.stop();
  await sleep(500);
  console.log('');
  for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name.padEnd(16)} ${r.title}`);
  const passed = results.filter((r) => r.ok).length;
  console.log(`\n${passed} passed, ${results.length - passed} failed (of ${results.length})${passed === results.length ? ' - ALL PASS' : ''}`);
  console.log(`logs: ${workdir}`);
  process.exit(passed === results.length ? 0 : 1);
})();
