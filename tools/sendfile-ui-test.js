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
// 2. VARA FM (a fake VARA FM command port on 8790; Ortoo on HTTP 3203):
//    Send File has no To / Recent (it sends on the link), Heard rows have no
//    "Send file…", and a row click still fills Connect, Via included.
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
const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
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
function fakeVara(port) {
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
        if (line) s.write(line === 'VERSION' ? 'VERSION VARA FM v4.4.0\r' : 'OK\r');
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

let mock; let vara; let edge;

(async () => {
  out(`workdir ${workdir}`);
  try {
    mock = startMockNet({ control: 0, rate: 4000, airScale: 0.25, stations: { N3LO: N3LO.port, W6ABC: W6ABC.port, W6DEF: W6DEF.port }, hear: [['N3LO', 'W6ABC'], ['W6ABC', 'W6DEF']] }, { quiet: true });
    vara = fakeVara(VARA.port);
    for (const st of [N3LO, W6ABC, W6DEF, VARA]) startOrtoo(st);
    edge = spawn(EDGE, ['--headless=new', '--disable-gpu', `--remote-debugging-port=${CDP}`, `--user-data-dir=${path.join(workdir, 'edge')}`, 'about:blank'], { stdio: 'ignore' });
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
    await waitFor(async () => (await online(N3LO)) && (await online(W6ABC)) && (await online(W6DEF)) && (await online(VARA)), 30000, 'Ortoo servers online');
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
  } catch (err) {
    out(`FAIL setup: ${err.message}`);
    results.push({ name: 'setup', title: err.message, ok: false });
  }

  if (ws) ws.close();
  if (edge) edge.kill();
  for (const st of procs) if (st.proc) st.proc.kill();
  if (vara) vara.stop();
  if (mock) mock.stop();
  await sleep(500);
  console.log('');
  for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name.padEnd(16)} ${r.title}`);
  const passed = results.filter((r) => r.ok).length;
  console.log(`\n${passed} passed, ${results.length - passed} failed (of ${results.length})${passed === results.length ? ' - ALL PASS' : ''}`);
  console.log(`logs: ${workdir}`);
  process.exit(passed === results.length ? 0 : 1);
})();
