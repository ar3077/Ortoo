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
//   stop-kept   #m-stop still there and enabled while linked (stage 3 replaces it)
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

      await scenario(`stop-kept-${m === 'VardeFM' ? 'varde' : 'vara'}`, `${m}: #m-stop still there (stage 3 replaces it)`, async () => {
        const r = await evalIn(`(() => { __set(${JSON.stringify(ROWS[4].patch)}); const s = document.getElementById('m-stop'); return s ? { text: s.textContent.trim(), disabled: s.disabled } : null; })()`);
        check(r && r.text === 'Stop' && !r.disabled, `#m-stop while linked: ${JSON.stringify(r)}`);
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
