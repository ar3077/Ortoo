// linkbutton-ui-test.js — the main bar's link button (stop-ui-proposal-v2 stage 2),
// in Ortoo's own page (headless Edge), on both modems.
//
//   node tools/linkbutton-ui-test.js [workdir]
//
// Two Ortoo servers: a scripted fake VardeFM (7950/7951, HTTP 3421) and a fake
// VARA FM (7960/7961, HTTP 3422), dead KISS 7959; CDP 9291. The page's state is
// set as the server's 'state' event would set it (state.session / state.closing
// from stage 1), and each check reads the page in the same step; clicks go to a
// fetch spy (nothing reaches the server).
//
//   pure        linkButton(state) for every row of the table: label, action,
//               disabled; it doesn't touch the page
//   labels      the button for every row, both modems: label, disabled, a title
//   clicks      each enabled row -> its request (Connect opens the dialog, no
//               request; Disconnecting... and Force disconnect: {force:true});
//               disabled rows send nothing and open nothing
//   guard       a second press within 1.5 s of the first is ignored (no request);
//               after 1.5 s it goes
//   status      the status bar per closing mode
//   narrow      at 900 px, every label: one row, the button the same width, the
//               buttons after it in the same place, the label not cut off
//   file-stop-where  stage 3: fileStop(state, row) and a "Stop" on each Deliveries
//               row whose id is in state.transfers (ours, the peer's, relayed) and
//               by the #transfer line; none for awaiting-ACK, queued, parked, done,
//               VARA FM "sent", nor while the link closes some other way or drains;
//               titles per section 4 (VardeFM: Cancelled / Retry now)
//   file-stop-after  a row's or the line's Stop -> POST /api/file/stop {id}, then
//               "Stopping…" disabled (one request); the main bar Force disconnect
//               in the gap; gone once the file is no longer in flight
//   two-files   both rows' Stop; each title names the other file, cut too
//   no-main-stop  #m-stop gone; Help has no Stop entry, says how files are stopped;
//                 no page text, tooltip, Help line or server string says "press Stop"
//   colours     Cancel call / Disconnect / Disconnecting...: the file-transfer
//               bar's orange (var(--warn), as #transfer); Force disconnect: the
//               error red (var(--tx), as .error); Connect as a plain menu-bar
//               button (no green); >= 4.5:1 on its background, at rest and on hover

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { launchEdge } = require('./edge');
const { fakeVara, fakeVarde } = require('./fake-modems');

const REPO = path.join(__dirname, '..');
const CDP = 9291;
const DEAD_KISS = 7959;
const VARDE = { call: 'N0LBT', port: 7950, http: 3421, modem: 'VardeFM' };
const VARA = { call: 'V0LBT', port: 7960, http: 3422, modem: 'VARA FM' };
const workdir = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), 'ortoo-linkbutton-ui-test-'));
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
    await sleep(100);
  }
}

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
  if (r.exceptionDetails) throw new Error(`eval: ${JSON.stringify(r.exceptionDetails).slice(0, 400)}`);
  return r.result.value;
}

// ---------------------------------------------------------------- table --
// Section 3 of stop-ui-proposal-v2: state -> label / action / disabled.
const DISC = /^Disconnecting(…|\.\.\.)$/;
const cl = (mode, extra = {}) => ({ mode, by: 'operator', since: 1, timedOut: false, deliveryId: null, why: '', ...extra });
const ROWS = [
  { name: 'server down', serverUp: false, patch: { vara: 'online', session: 'idle', peer: null, closing: null }, label: /^Connect$/, action: null, disabled: true },
  { name: 'modem offline', patch: { vara: 'offline', session: 'idle', peer: null, closing: null }, label: /^Connect$/, action: null, disabled: true },
  { name: 'idle', patch: { session: 'idle', peer: null, closing: null }, label: /^Connect$/, action: 'connect', disabled: false },
  { name: 'connecting', patch: { session: 'connecting', peer: 'W6ABC', closing: null }, label: /^Cancel call$/, action: 'cancelCall', disabled: false },
  { name: 'connected', patch: { session: 'connected', peer: 'W6ABC', closing: null }, label: /^Disconnect$/, action: 'disconnect', disabled: false },
  { name: 'wait (Disconnect waiting for a file)', patch: { session: 'connected', peer: 'W6ABC', closing: cl('wait', { why: 'W6ABC\'s confirmation of "a.txt"' }) }, label: DISC, action: 'force', disabled: false },
  { name: 'disconnect', patch: { session: 'disconnecting', peer: 'W6ABC', closing: cl('disconnect') }, label: DISC, action: 'force', disabled: false },
  { name: 'disconnect, the queue\'s', patch: { session: 'disconnecting', peer: 'W6ABC', closing: cl('disconnect', { by: 'queue' }) }, label: DISC, action: 'force', disabled: false },
  { name: 'disconnect, timed out', patch: { session: 'disconnecting', peer: 'W6ABC', closing: cl('disconnect', { timedOut: true }) }, label: /^Force disconnect$/, action: 'force', disabled: false },
  { name: 'fallback', patch: { session: 'disconnecting', peer: 'W6ABC', closing: cl('fallback', { timedOut: true }) }, label: /^Force disconnect$/, action: 'force', disabled: false },
  { name: 'gap after a file Stop', patch: { session: 'disconnecting', peer: 'W6ABC', closing: cl('gap', { by: 'file-stop', deliveryId: 'd1' }) }, label: /^Force disconnect$/, action: 'force', disabled: false },
  { name: 'force running', patch: { session: 'disconnecting', peer: 'W6ABC', closing: cl('force') }, label: DISC, action: null, disabled: true },
  { name: 'drain', patch: { session: 'disconnecting', peer: 'W6ABC', closing: cl('drain', { by: 'peer' }) }, label: DISC, action: null, disabled: true },
];
const REQUEST = {
  cancelCall: { url: '/api/call/cancel', body: {} },
  disconnect: { url: '/api/disconnect', body: {} },
  force: { url: '/api/disconnect', body: { force: true } },
};

// In the page: set the state as a 'state' event would (on top of the real one),
// render, read the button and the status bar. All in one step: no server event between.
const INSTALL = `(() => {
  window.__real = window.__real || { state: JSON.parse(JSON.stringify(state)) };
  window.__set = (patch, up = true) => {
    serverUp = up;
    state = { ...window.__real.state, vara: 'online', transfers: [], ...patch };
    renderState();
  };
  window.__read = () => {
    const b = document.getElementById('m-connect');
    return { label: b.innerText.trim(), disabled: b.disabled, title: b.title, status: document.getElementById('status').textContent,
      width: Math.round(b.getBoundingClientRect().width * 10) / 10, cut: b.scrollWidth > b.clientWidth + 1 };
  };
  window.__reqs = [];
  if (!window.__realFetch) {
    window.__realFetch = window.fetch;
    window.fetch = (url, opts = {}) => {
      if ((opts.method || 'GET') === 'POST' && /^\\/api\\/(disconnect|call\\/cancel|abort|connect|file\\/stop)/.test(String(url))) {
        window.__reqs.push({ url: String(url), body: opts.body ? JSON.parse(opts.body) : null, at: Date.now() });
        return Promise.resolve(new Response('{"ok":true}', { status: 200, headers: { 'Content-Type': 'application/json' } }));
      }
      return window.__realFetch(url, opts);
    };
  }
  return true;
})()`;
const setAndRead = (row) => evalIn(`(() => { __set(${JSON.stringify(row.patch)}, ${row.serverUp !== false}); return __read(); })()`);
const closeDialogs = () => evalIn("document.querySelectorAll('dialog').forEach((d) => { if (d.open) d.close(); })");
// Set the row, click, and say what went out (and whether the Connect dialog opened).
const clickRow = (row) => evalIn(`(() => {
  __reqs.length = 0;
  __set(${JSON.stringify(row.patch)}, ${row.serverUp !== false});
  document.getElementById('m-connect').click();
  return new Promise((r) => setTimeout(() => r({ reqs: __reqs.slice(), dialog: document.getElementById('dlg-connect').open }), 150));
})()`);

// Each row's colour: the variable it must use ('connect': a plain menu-bar button).
const COLOUR = {
  'server down': 'connect', 'modem offline': 'connect', idle: 'connect',
  connecting: 'warn', connected: 'warn', 'wait (Disconnect waiting for a file)': 'warn', disconnect: 'warn', "disconnect, the queue's": 'warn',
  'disconnect, timed out': 'tx', fallback: 'tx', 'gap after a file Stop': 'tx',
  'force running': 'warn', drain: 'warn',
};
// In the page: parse a computed colour; WCAG contrast; a colour's own background
// (the first ancestor with one).
const COLOUR_HELPERS = `(() => {
  window.__rgb = (c) => { const m = String(c).match(/[0-9.]+/g).map(Number); return { r: m[0], g: m[1], b: m[2], a: m.length > 3 ? m[3] : 1 }; };
  const lum = ({ r, g, b }) => [r, g, b].map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }).reduce((a, v, i) => a + v * [0.2126, 0.7152, 0.0722][i], 0);
  window.__contrast = (a, b) => { const [x, y] = [lum(__rgb(a)), lum(__rgb(b))].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
  window.__bgOf = (el) => { for (let e = el; e; e = e.parentElement) { const c = getComputedStyle(e).backgroundColor; if (__rgb(c).a > 0) return c; } return getComputedStyle(document.body).backgroundColor; };
  window.__varColour = (v) => { const d = document.createElement('span'); d.style.color = 'var(--' + v + ')'; document.body.append(d); const c = getComputedStyle(d).color; d.remove(); return c; };
  // A plain menu-bar button, enabled or not: what Connect looks like.
  window.__plain = (disabled) => { const b = document.createElement('button'); b.textContent = 'X'; b.disabled = disabled; document.querySelector('.menubar').append(b);
    const cs = getComputedStyle(b); const o = { color: cs.color, bg: cs.backgroundColor, weight: cs.fontWeight, border: cs.borderColor }; b.remove(); return o; };
  window.__look = () => { const b = document.getElementById('m-connect'); const sp = b.querySelector('span.on') || b; const cs = getComputedStyle(b);
    return { label: b.innerText.trim(), color: getComputedStyle(sp).color, btnColor: cs.color, bg: cs.backgroundColor, effBg: __bgOf(b), weight: cs.fontWeight, border: cs.borderColor, disabled: b.disabled }; };
  return true;
})()`;

// Stage 3: Deliveries rows (T-*) and the cases for a file's own Stop.
const TEST_ROWS = [
  { id: 'T-tx', ts: 9e12 + 9, dir: 'tx', peer: 'W6ABC', name: 'a.bin', size: 1000, status: 'sending', text: 'Sending…', tone: 'pending' },
  { id: 'T-rx', ts: 9e12 + 8, dir: 'rx', peer: 'W6ABC', name: 'b.bin', size: 2000, status: 'receiving', text: 'Receiving…', tone: 'pending' },
  { id: 'T-relay', ts: 9e12 + 7, dir: 'relay', peer: 'N3LO', to: 'K6DEF', hop: 'W6ABC', name: 'c.bin', size: 3000, status: 'rsending', text: 'Relaying…', tone: 'pending' },
  { id: 'T-await', ts: 9e12 + 6, dir: 'tx', peer: 'W6ABC', name: 'd.bin', size: 10, status: 'awaiting', text: 'Sent, awaiting confirmation…', tone: 'pending' },
  { id: 'T-queued', ts: 9e12 + 5, dir: 'tx', peer: 'K6DEF', hop: 'K6DEF', to: 'K6DEF', name: 'e.bin', size: 10, status: 'queued', text: 'Queued', tone: 'pending' },
  { id: 'T-parked', ts: 9e12 + 4, dir: 'tx', peer: 'W6ABC', hop: 'W6ABC', name: 'f.bin', size: 10, status: 'cancelled', parked: true, text: '✗ Cancelled', tone: 'fail' },
  { id: 'T-done', ts: 9e12 + 3, dir: 'tx', peer: 'W6ABC', name: 'g.bin', size: 10, status: 'delivered', text: '✓ Delivered', tone: 'ok' },
  { id: 'T-sent', ts: 9e12 + 2, dir: 'tx', peer: 'W6ABC', name: 'h.bin', size: 10, status: 'sent', text: 'Sent', tone: 'pending' },
  { id: 'T-saved', ts: 9e12 + 1, dir: 'rx', peer: 'W6ABC', name: 'i.bin', size: 10, status: 'saved', text: '✓ Saved, confirmation sent', tone: 'ok' },
];
const TX_T = { deliveryId: 'T-tx', direction: 'tx', name: 'a.bin', size: 1000, done: 100 };
const RX_T = { deliveryId: 'T-rx', direction: 'rx', name: 'b.bin', size: 2000, done: 300 };
const RELAY_T = { deliveryId: 'T-relay', direction: 'tx', name: 'c.bin', size: 3000, done: 0 };
const linked = (t, extra = {}) => ({ session: 'connected', peer: 'W6ABC', closing: null, transfer: t, transfers: t ? [t] : [], ...extra });
const WHERE = [
  { name: 'our file going', patch: linked(TX_T), stop: ['T-tx'], title: /^Stop sending a\.bin\. This ends the link to W6ABC/, varde: /Cancelled.*Retry now/ },
  { name: 'the peer\'s file coming in', patch: linked(RX_T), stop: ['T-rx'], title: /^Stop receiving b\.bin\. This ends the link to W6ABC\.$/ },
  { name: 'a file relayed', patch: linked(RELAY_T), stop: ['T-relay'], title: /^Stop relaying c\.bin now\. This ends the link.*tried again later/ },
  { name: 'linked, nothing in flight (awaiting ACK, queued, parked, done, sent)', patch: linked(null), stop: [] },
  { name: 'the queue disconnecting, our file still going', patch: linked(TX_T, { session: 'disconnecting', closing: cl('disconnect', { by: 'queue' }) }), stop: [] },
  { name: 'the drain', patch: linked(RX_T, { session: 'disconnecting', closing: cl('drain', { by: 'peer' }) }), stop: [] },
];
const FILE_HELPERS = `(() => {
  window.__rows = (list) => {
    for (const id of [...deliveries.keys()]) if (id.startsWith('T-')) { deliveries.delete(id); const li = dlBody.querySelector('li[data-id="' + id + '"]'); if (li) li.remove(); }
    for (const d of list) { deliveries.set(d.id, d); renderDelivery(d); }
  };
  const info = (b) => (b ? { text: b.textContent.trim(), disabled: b.disabled, title: b.title } : null);
  window.__stopOf = (id) => { const li = dlBody.querySelector('li[data-id="' + id + '"]'); return info(li && li.querySelector('button.dl-stop')); };
  window.__lineStop = () => { const b = document.getElementById('transfer-stop'); return b && !b.hidden && !document.getElementById('transfer').hidden ? info(b) : null; };
  return true;
})()`;

// ------------------------------------------------------------- servers --
const procs = [];
function startOrtoo(st) {
  st.dir = path.join(workdir, st.call);
  fs.mkdirSync(path.join(st.dir, 'files'), { recursive: true });
  st.settingsPath = path.join(st.dir, 'settings.json');
  fs.writeFileSync(st.settingsPath, JSON.stringify({
    callsign: st.call, varaHost: '127.0.0.1', varaCmdPort: st.port, varaDataPort: st.port + 1,
    httpPort: st.http, listen: true, modem: 'auto', saveLog: false, downloadDir: path.join(st.dir, 'files'),
    kissHost: '127.0.0.1', kissPort: DEAD_KISS,
  }, null, 2));
  const o = fs.openSync(path.join(st.dir, 'server.out'), 'a');
  st.proc = spawn(process.execPath, [path.join(REPO, 'server.js')], { env: { ...process.env, ORTOO_SETTINGS: st.settingsPath, PORT: String(st.http) }, stdio: ['ignore', o, o], windowsHide: true });
  procs.push(st);
}
const stateOf = async (st) => (await (await fetch(`http://127.0.0.1:${st.http}/api/state`)).json()).state;

let edge; let fv; let fa;
(async () => {
  out(`workdir ${workdir}`);
  try {
    fv = fakeVarde(VARDE.port, { goBox: false });
    fa = fakeVara(VARA.port);
    startOrtoo(VARDE);
    startOrtoo(VARA);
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
    for (const st of [VARDE, VARA]) await waitFor(async () => { const s = await stateOf(st); return s.vara === 'online' && s.modem && s.modem.name === st.modem; }, 30000, `${st.call} on ${st.modem}`);

    for (const st of [VARDE, VARA]) {
      const m = st.modem;
      await send('Emulation.setDeviceMetricsOverride', { width: 1100, height: 760, deviceScaleFactor: 1, mobile: false });
      await send('Page.navigate', { url: `http://127.0.0.1:${st.http}/` });
      await waitFor(() => evalIn(`typeof renderState === 'function' && serverUp === true && !!state.modem && state.modem.name === ${JSON.stringify(m)}`), 20000, `page on ${m}`);
      await sleep(800);
      await evalIn(INSTALL);

      if (st === VARDE) {
        await scenario('pure', 'linkButton(state): label, action, disabled for every row; the page untouched', async () => {
          const has = await evalIn("typeof linkButton === 'function'");
          check(has, 'linkButton is a function');
          if (!has) return;
          const before = await evalIn('__read()');
          for (const row of ROWS) {
            const s = { ...(await evalIn('__real.state')), vara: 'online', transfers: [], ...row.patch };
            const r = await evalIn(`linkButton(${JSON.stringify(s)}, { serverUp: ${row.serverUp !== false} })`);
            check(r && row.label.test(r.label) && r.action === row.action && r.disabled === row.disabled,
              `${row.name}: ${JSON.stringify(r && { label: r.label, action: r.action, disabled: r.disabled })}`);
          }
          const after = await evalIn('__read()');
          check(JSON.stringify(before) === JSON.stringify(after), 'the page is unchanged by the calls');
        });
      }

      await scenario(`labels-${m === 'VardeFM' ? 'varde' : 'vara'}`, `${m}: the button for every row`, async () => {
        for (const row of ROWS) {
          const r = await setAndRead(row);
          check(row.label.test(r.label) && r.disabled === row.disabled && r.title.length > 0,
            `${row.name}: "${r.label}"${r.disabled ? ' (disabled)' : ''}, title "${r.title}"`);
        }
      });

      await scenario(`clicks-${m === 'VardeFM' ? 'varde' : 'vara'}`, `${m}: each row's click -> its request; disabled rows send nothing`, async () => {
        for (const row of ROWS) {
          await sleep(1600); // past the 1.5 s guard
          const r = await clickRow(row);
          if (row.action === 'connect') {
            check(r.dialog && r.reqs.length === 0, `${row.name}: Connect dialog ${r.dialog ? 'open' : 'not open'}, requests ${JSON.stringify(r.reqs)}`);
          } else if (row.action) {
            const want = REQUEST[row.action];
            check(r.reqs.length === 1 && r.reqs[0].url === want.url && JSON.stringify(r.reqs[0].body || {}) === JSON.stringify(want.body) && !r.dialog,
              `${row.name}: ${JSON.stringify(r.reqs.map((q) => [q.url, q.body]))} (wanted ${want.url} ${JSON.stringify(want.body)})`);
          } else {
            check(r.reqs.length === 0 && !r.dialog, `${row.name} (disabled): ${r.reqs.length} requests, dialog ${r.dialog ? 'open' : 'closed'}`);
          }
          await closeDialogs();
        }
      });

      await scenario(`guard-${m === 'VardeFM' ? 'varde' : 'vara'}`, `${m}: a second press within 1.5 s is ignored`, async () => {
        await sleep(1600);
        const r = await evalIn(`(async () => {
          const at = (ms) => new Promise((ok) => setTimeout(ok, ms));
          const click = () => document.getElementById('m-connect').click();
          __reqs.length = 0;
          const t = Date.now();
          __set(${JSON.stringify(ROWS[4].patch)}); click();                                           // Disconnect
          await at(300);  __set(${JSON.stringify(ROWS[6].patch)}); click();                           // Disconnecting... +0.3 s
          await at(900);  __set(${JSON.stringify(ROWS[6].patch)}); click();                           // +1.2 s
          await at(500);  __set(${JSON.stringify(ROWS[6].patch)}); click();                           // +1.7 s
          await at(150);
          return __reqs.map((q) => ({ url: q.url, body: q.body, at: q.at - t }));
        })()`);
        check(r.length === 2 && r[0].url === '/api/disconnect' && !(r[0].body || {}).force && r[1].body && r[1].body.force === true && r[1].at >= 1500,
          `requests: ${JSON.stringify(r)} (wanted Disconnect at 0, nothing at +0.3 / +1.2 s, force at +1.7 s)`);
        await sleep(1600);
        const c = await evalIn(`(async () => {
          const at = (ms) => new Promise((ok) => setTimeout(ok, ms));
          __reqs.length = 0;
          __set(${JSON.stringify(ROWS[3].patch)}); document.getElementById('m-connect').click();      // Cancel call
          await at(400); __set(${JSON.stringify(ROWS[3].patch)}); document.getElementById('m-connect').click();
          await at(150);
          return __reqs.map((q) => q.url);
        })()`);
        check(c.length === 1 && c[0] === '/api/call/cancel', `Cancel call pressed twice in 0.4 s: ${JSON.stringify(c)}`);
      });

      await scenario(`status-${m === 'VardeFM' ? 'varde' : 'vara'}`, `${m}: the status bar per closing mode`, async () => {
        const cases = [
          [{ session: 'disconnecting', peer: 'W6ABC', closing: cl('disconnect') }, /^Disconnecting from W6ABC…$/],
          [{ session: 'disconnecting', peer: 'W6ABC', closing: cl('disconnect', { timedOut: true }) }, /^No reply from W6ABC yet; Force disconnect closes the link\.?$/],
          [{ session: 'connected', peer: 'W6ABC', closing: cl('wait', { why: 'W6ABC\'s confirmation of "a.txt"' }) }, /^Disconnecting from W6ABC: waiting for W6ABC's confirmation of "a\.txt"…$/],
          [{ session: 'disconnecting', peer: 'W6ABC', closing: cl('gap', { by: 'file-stop', deliveryId: 'd1' }), transfers: [{ deliveryId: 'd1', direction: 'tx', name: 'a.txt', size: 100, done: 10 }] },
            /^Stopping a\.txt: waiting for a gap from W6ABC…$/],
          [{ session: 'disconnecting', peer: 'W6ABC', closing: cl('gap', { by: 'stop' }) }, /^Stopping: waiting for a gap from W6ABC…$/],
          [{ session: 'disconnecting', peer: 'W6ABC', closing: cl('fallback', { timedOut: true }) }, /^No reply from W6ABC; closing the link when the channel is clear…$/],
          [{ session: 'disconnecting', peer: 'W6ABC', closing: cl('force') }, /^Closing the link to W6ABC when the channel is clear…$/],
          [{ session: 'disconnecting', peer: 'W6ABC', closing: cl('drain', { by: 'peer' }) }, /^Disconnected; reading the last data…$/],
          [{ session: 'connected', peer: 'W6ABC', closing: null }, /^Connected {2}V0LBT|^Connected {2}N0LBT/],
        ];
        for (const [patch, re] of cases) {
          const r = await evalIn(`(() => { __set(${JSON.stringify(patch)}); return __read(); })()`);
          check(re.test(r.status), `${patch.closing ? patch.closing.mode + (patch.closing.timedOut ? ' (timed out)' : '') : 'linked'}: "${r.status}"`);
        }
      });

      await scenario(`colours-${m === 'VardeFM' ? 'varde' : 'vara'}`, `${m}: orange while linking / linked / disconnecting, red for Force disconnect, Connect as before; >= 4.5:1`, async () => {
        await evalIn(COLOUR_HELPERS);
        await send('DOM.enable');
        await send('CSS.enable');
        const doc = await send('DOM.getDocument', { depth: 0 });
        const { nodeId } = await send('DOM.querySelector', { nodeId: doc.root.nodeId, selector: '#m-connect' });
        const vars = await evalIn("({ warn: __varColour('warn'), tx: __varColour('tx'), rx: __varColour('rx') })");
        const plain = { on: await evalIn('__plain(false)'), off: await evalIn('__plain(true)') };
        check(vars.warn !== vars.tx && vars.warn !== vars.rx, `variables: --warn ${vars.warn}, --tx ${vars.tx}, --rx ${vars.rx}`);
        for (const row of ROWS) {
          const want = COLOUR[row.name];
          for (const hover of [false, true]) {
            await send('CSS.forcePseudoState', { nodeId, forcedPseudoClasses: hover ? ['hover'] : [] });
            const l = await evalIn(`(() => { __set(${JSON.stringify(row.patch)}, ${row.serverUp !== false}); return __look(); })()`);
            const tag = `${row.name}${hover ? ', hover' : ''}: "${l.label}" ${l.color} on ${l.effBg}`;
            if (want === 'connect') {
              const ref = plain[l.disabled ? 'off' : 'on'];
              // Hover: compare only at rest (the probe isn't hovered); a plain button's colour either way.
              const same = l.color === ref.color && l.btnColor === ref.color && l.weight === ref.weight && (hover || (l.bg === ref.bg && l.border === ref.border));
              check(same && l.color !== vars.rx, `${tag}: as a plain menu-bar button (${ref.color}${hover ? '' : ` on ${ref.bg}`})`);
            } else {
              const c = await evalIn(`__contrast(${JSON.stringify(l.color)}, ${JSON.stringify(l.effBg)})`);
              check(l.color === vars[want] && c >= 4.5, `${tag}: var(--${want}) ${vars[want]}, contrast ${c.toFixed(2)}:1`);
            }
          }
        }
        await send('CSS.forcePseudoState', { nodeId, forcedPseudoClasses: [] });
        const t = await evalIn("(() => { const e = document.getElementById('transfer'); const h = e.hidden; e.hidden = false; const c = getComputedStyle(e).color; e.hidden = h; return c; })()");
        check(t === vars.warn, `#transfer's colour is var(--warn) too: ${t}`);
      });

      await scenario(`narrow-${m === 'VardeFM' ? 'varde' : 'vara'}`, `${m}: at 900 px every label fits, one row, nothing after it moves`, async () => {
        await send('Emulation.setDeviceMetricsOverride', { width: 900, height: 700, deviceScaleFactor: 1, mobile: false });
        await sleep(200);
        const lay = [];
        for (const row of ROWS) {
          lay.push(await evalIn(`(() => {
            __set(${JSON.stringify(row.patch)}, ${row.serverUp !== false});
            const bar = document.querySelector('.menubar');
            const kids = [...bar.children].filter((k) => k.offsetParent !== null);
            const b = document.getElementById('m-connect');
            const after = [...bar.querySelectorAll(':scope > button')].filter((x) => x.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_PRECEDING)
              .map((x) => Math.round(x.getBoundingClientRect().left));
            const rows = kids.map((k) => { const r = k.getBoundingClientRect(); return [r.top, r.bottom]; });
            const [t0r, b0r] = rows[0];
            return { name: ${JSON.stringify(row.name)}, ...__read(), oneRow: rows.every(([t, bt]) => t < b0r && bt > t0r), after: after.join(','), barH: bar.offsetHeight, page: document.documentElement.scrollWidth };
          })()`));
        }
        const widths = new Set(lay.map((l) => l.width));
        const afters = new Set(lay.map((l) => l.after));
        const heights = new Set(lay.map((l) => l.barH));
        check(widths.size === 1, `button width per label: ${lay.map((l) => `"${l.label}" ${l.width}`).join(', ')}`);
        check(afters.size === 1 && heights.size === 1, `buttons after it at ${[...afters].join(' | ')}; bar height ${[...heights].join(', ')} px`);
        check(lay.every((l) => l.oneRow && !l.cut && l.page <= 900), `one row, no label cut off, page ${Math.max(...lay.map((l) => l.page))} px: ${lay.filter((l) => !l.oneRow || l.cut).map((l) => l.name).join(', ') || 'all fine'}`);
        await send('Emulation.setDeviceMetricsOverride', { width: 1100, height: 760, deviceScaleFactor: 1, mobile: false });
      });

      const tag = m === 'VardeFM' ? 'varde' : 'vara';
      await evalIn(FILE_HELPERS);
      await evalIn(`__rows(${JSON.stringify(TEST_ROWS)})`);

      await scenario(`file-stop-where-${tag}`, `${m}: a Stop only on rows in state.transfers, and by the progress line`, async () => {
        const has = await evalIn("typeof fileStop === 'function'");
        check(has, 'fileStop is a function');
        for (const c of WHERE) {
          const r = await evalIn(`(() => { __set(${JSON.stringify(c.patch)}); return { rows: Object.fromEntries(${JSON.stringify(TEST_ROWS.map((x) => x.id))}.map((id) => [id, __stopOf(id)])),
            line: __lineStop(), pure: typeof fileStop === 'function' ? Object.fromEntries(${JSON.stringify(TEST_ROWS.map((x) => x.id))}.map((id) => [id, fileStop(state, deliveries.get(id))])) : null }; })()`);
          const shown = Object.entries(r.rows).filter(([, b]) => b).map(([id]) => id);
          check(JSON.stringify(shown) === JSON.stringify(c.stop) && Object.values(r.rows).every((b) => !b || (b.text === 'Stop' && !b.disabled)),
            `${c.name}: Stop on ${shown.join(', ') || 'no row'} (wanted ${c.stop.join(', ') || 'none'})`);
          check(c.stop.length ? r.line && r.line.text === 'Stop' && !r.line.disabled && r.line.title === r.rows[c.stop[0]].title : !r.line,
            `${c.name}: progress line ${r.line ? `"${r.line.text}" "${r.line.title}"` : 'no Stop'}`);
          const pureShown = r.pure ? Object.entries(r.pure).filter(([, v]) => v).map(([id]) => id) : null;
          check(r.pure && JSON.stringify(pureShown) === JSON.stringify(c.stop) && pureShown.every((id) => r.pure[id].label === 'Stop' && r.pure[id].disabled === false && r.pure[id].title === r.rows[id].title),
            `${c.name}: fileStop() ${pureShown ? `non-null for ${pureShown.join(', ') || 'none'}` : 'missing'}`);
          if (c.title) {
            const t = c.stop.length && r.rows[c.stop[0]] ? r.rows[c.stop[0]].title : '';
            const okTitle = c.title.test(t) && (m === 'VardeFM' ? !c.varde || c.varde.test(t) : !c.varde || !c.varde.test(t));
            check(okTitle, `${c.name}: title "${t}"`);
          }
        }
      });

      await scenario(`file-stop-after-${tag}`, `${m}: Stop -> POST /api/file/stop {id}; then "Stopping…", disabled; main bar Force disconnect`, async () => {
        // Set, click twice and read the row and the line in one step (a server
        // event in between would replace the injected state).
        const one = (patch, sel, id) => evalIn(`(() => {
          __reqs.length = 0;
          __set(${JSON.stringify(patch)});
          const b = ${sel};
          if (!b) return { missing: true };
          b.click(); b.click();
          const seen = { row: __stopOf(${JSON.stringify(id)}), line: __lineStop() };
          return new Promise((ok) => setTimeout(() => ok({ reqs: __reqs.map((q) => [q.url, q.body]), ...seen }), 150));
        })()`);
        const a = await one(WHERE[0].patch, "document.querySelector('li[data-id=\"T-tx\"] button.dl-stop')", 'T-tx');
        check(!a.missing && JSON.stringify(a.reqs) === JSON.stringify([['/api/file/stop', { id: 'T-tx' }]]), `row Stop clicked twice: ${JSON.stringify(a.reqs)}`);
        let r = a;
        check(r.row && /^Stopping(…|\.\.\.)$/.test(r.row.text) && r.row.disabled && r.line && /^Stopping/.test(r.line.text) && r.line.disabled,
          `right after: row ${JSON.stringify(r.row)}, line ${JSON.stringify(r.line)}`);
        const gap = { ...WHERE[0].patch, session: 'disconnecting', closing: cl('gap', { by: 'file-stop', deliveryId: 'T-tx' }) };
        r = await evalIn(`(() => { __set(${JSON.stringify(gap)}); return { row: __stopOf('T-tx'), line: __lineStop(), main: __read().label }; })()`);
        check(r.row && /^Stopping/.test(r.row.text) && r.row.disabled && r.line && r.line.disabled && r.main === 'Force disconnect',
          `in the gap: row ${JSON.stringify(r.row)}, line ${JSON.stringify(r.line)}, main bar "${r.main}"`);
        r = await evalIn(`(() => { __set(${JSON.stringify({ session: 'idle', peer: null, closing: null, transfer: null, transfers: [] })}); return { row: __stopOf('T-tx'), line: __lineStop() }; })()`);
        check(!r.row && !r.line, `idle again: row ${JSON.stringify(r.row)}, line ${JSON.stringify(r.line)}`);
        const b = await one(WHERE[1].patch, "(() => { const x = document.getElementById('transfer-stop'); return x && !x.hidden ? x : null; })()", 'T-rx');
        check(!b.missing && JSON.stringify(b.reqs) === JSON.stringify([['/api/file/stop', { id: 'T-rx' }]]), `progress line's Stop clicked twice: ${JSON.stringify(b.reqs)}`);
        r = b;
        check(r.row && /^Stopping/.test(r.row.text) && r.row.disabled && r.line && r.line.disabled, `after the line's Stop: row ${JSON.stringify(r.row)}, line ${JSON.stringify(r.line)}`);
        await evalIn(`__set(${JSON.stringify({ session: 'idle', peer: null, closing: null, transfer: null, transfers: [] })})`);
      });

      await scenario(`two-files-${tag}`, `${m}: two files in flight: both rows' Stop, each title names the other`, async () => {
        const patch = { session: 'connected', peer: 'W6ABC', closing: null, transfer: TX_T, transfers: [TX_T, RX_T] };
        const r = await evalIn(`(() => { __set(${JSON.stringify(patch)}); return { tx: __stopOf('T-tx'), rx: __stopOf('T-rx') }; })()`);
        check(r.tx && !r.tx.disabled && /^Stop sending a\.bin\./.test(r.tx.title) && /b\.bin \(coming in\) is cut too/.test(r.tx.title), `a.bin's Stop: ${JSON.stringify(r.tx)}`);
        check(r.rx && !r.rx.disabled && /^Stop receiving b\.bin\./.test(r.rx.title) && /a\.bin \(going out\) is cut too/.test(r.rx.title), `b.bin's Stop: ${JSON.stringify(r.rx)}`);
        await evalIn(`__set(${JSON.stringify({ session: 'idle', peer: null, closing: null, transfer: null, transfers: [] })})`);
      });

      await scenario(`no-main-stop-${tag}`, `${m}: no Stop on the main bar; Help has no Stop entry`, async () => {
        const r = await evalIn(`(() => {
          const dts = [...document.querySelectorAll('#dlg-help dt, dialog dt')].map((x) => x.textContent.trim());
          const dds = [...document.querySelectorAll('dialog dd')].map((x) => x.textContent);
          return { stop: !!document.getElementById('m-stop'), bar: [...document.querySelectorAll('.menubar > button')].map((x) => x.innerText.trim()),
            dts, files: dds.some((t) => /Stop button/.test(t) && /ends the link/.test(t)), connect: dds.find((t) => /Cancel call/.test(t) && /Force disconnect/.test(t)) || '' };
        })()`);
        check(!r.stop && !r.bar.includes('Stop'), `#m-stop ${r.stop ? 'still there' : 'gone'}; main bar: ${r.bar.join(' | ')}`);
        check(r.dts.length > 0 && !r.dts.includes('Stop'), `Help entries: ${r.dts.join(', ')}`);
        check(r.files && !!r.connect, `Help explains a file's Stop: ${r.files}; Connect entry: "${r.connect.slice(0, 80)}"`);
        // No text sends the operator to a Stop button that is gone (stage 4): the page
        // with its dialogs and Help (hidden too), every tooltip and label, and the
        // strings the page and the server can show (toasts, 409s, message lines).
        const OLD_STOP = /\b(press(ing)?|click(ing)?|use) (the )?Stop\b|\bStop again\b|\bStop button on the (main|menu) bar\b/i;
        const p = await evalIn(`(() => {
          const attrs = [...document.querySelectorAll('[title], [aria-label], [placeholder]')]
            .flatMap((x) => ['title', 'aria-label', 'placeholder'].map((a) => x.getAttribute(a)).filter(Boolean));
          return [document.documentElement.textContent, ...attrs];
        })()`);
        const pageHits = p.filter((t) => OLD_STOP.test(t)).map((t) => t.match(OLD_STOP)[0]);
        check(!pageHits.length, `page text and tooltips: ${pageHits.length ? `still say ${JSON.stringify(pageHits)}` : 'no "press Stop"'}`);
        const srcHits = ['server.js', 'public/app.js', 'public/index.html'].flatMap((fl) => fs.readFileSync(path.join(REPO, fl), 'utf8').split(/\r?\n/)
          .map((l, i) => ({ fl, i: i + 1, l })).filter((x) => !/^\s*(\/\/|\*|<!--)/.test(x.l) && OLD_STOP.test(x.l)));
        check(!srcHits.length, `strings the page / server show: ${srcHits.length ? srcHits.map((x) => `${x.fl}:${x.i} "${x.l.match(OLD_STOP)[0]}"`).join(', ') : 'no "press Stop"'}`);
      });

      await evalIn('window.fetch = window.__realFetch; delete window.__realFetch; true');
    }
  } catch (err) {
    out(`setup failed: ${err.stack || err.message}`);
    results.push({ name: 'setup', title: err.message, ok: false });
  } finally {
    try { ws && ws.close(); } catch { /* closed */ }
    if (edge) { const { left } = await edge.close(); if (left.length) out(`Edge processes still running: ${left.join(', ')}`); }
    for (const st of procs) { try { st.proc.kill(); } catch { /* gone */ } }
    if (fv) fv.stop();
    if (fa) fa.stop();
  }
  out('=== summary');
  for (const r of results) out(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}: ${r.title}`);
  const failed = results.filter((r) => !r.ok).length;
  out(failed ? `${failed} of ${results.length} FAILED` : `all ${results.length} passed`);
  process.exit(failed ? 1 : 0);
})();
