// cq-ui-test.js - (2h 0b) CQ's Via 1 / Via 2, in Ortoo's own page (headless Edge: no window).
//
//   node tools/cq-ui-test.js [workdir]
//
// A net starts with a CQ; before this, CQ used the saved Broadcast Vias unseen. Now CQ, with
// no link, opens a small dialog: Via 1 / Via 2 prefilled from the saved Broadcast Vias, a route
// note under them, Send CQ. What a CQ was sent with is saved back as the Broadcast Vias (one
// path for both dialogs). Connected, CQ sends "CQ DE <call> K" at once, as before.
//
// mock-net with KISS ports: N3LO 10400 (Ortoo HTTP 3611) hears W6ABC 10410 (HTTP 3612); CDP 9481.
// Scratch ports and folders only (your settings.json is never touched). N3LO starts with the
// Broadcast Vias W9ZZZ, W8ZZZ; W9ZZZ .. W4ZZZ are no station here (nobody repeats them).
// A fetch spy in the page records the /api/cq and /api/settings requests (and fakes the
// "repeating" 409 in that scenario only); everything else reaches the server.
//
//   open        idle, KISS up: CQ opens the dialog, nothing sent; the fields = the saved Vias;
//               the note "Goes via W9ZZZ, then W8ZZZ."; CQ's tooltip says the Vias come first
//   caps        typed "w7zzz-7" shows "W7ZZZ-7"; the note follows as you type
//   send        Via 1 W7ZZZ, Via 2 empty, Send CQ: one frame N3LO>CQ,W7ZZZ, the dialog closes,
//               saved ["W7ZZZ"]; the Broadcast dialog then shows W7ZZZ and an empty Via 2
//   clear       both emptied: "Goes direct (no Vias)."; Enter sends: a frame with no path, sent
//               as {via1: "", via2: ""}; saved []; Broadcast's fields empty
//   shared      a Broadcast sent via W5ZZZ: the CQ dialog opens with W5ZZZ
//   refused     Via 1 "N3LO/5", then our own call: the server's text in the dialog, it stays
//               open with the fields as typed, no frame, the saved Vias unchanged
//   cancel      edited (input and change), then Cancel, and again Esc: no /api/cq, no
//               /api/settings, the saved Vias unchanged
//   repeating   (spy) a 409 { repeating }: the box; Wait: the dialog stays with its fields, one
//               request, nothing on the air; Send CQ again, Send anyway: { via1, via2, force:
//               true }, the CQ goes with that path, the dialog closes
//   kiss-drop   the KISS port gone while the dialog is open: both fields disabled, values kept
//   double      (review 2) Send CQ clicked twice at once: one request, one frame; Send CQ usable
//               again after it (and after a refusal and after Wait)
//   link-up     (review 1) the dialog open, then a link comes up: Send CQ is refused in the
//               dialog ("Linked with W6ABC now: this CQ was not sent. ..."), it stays open,
//               nothing goes (no link CQ, no frame), nothing saved
//   linked      linked to W6ABC: CQ sends at once ({}), no dialog; "CQ DE N3LO K" on the link,
//               no frame, the saved Vias unchanged; the tooltip "Send CQ to W6ABC"

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { startMockNet } = require('./mock-net');
const { launchEdge } = require('./edge'); // headless Edge, closed by snapshot (never other Edges)

const REPO = path.join(__dirname, '..');
const CDP = 9481;
const workdir = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), 'ortoo-cq-ui-test-'));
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
  try { await closeDialogs(); } catch { /* the page is gone */ }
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
// Like waitFor, but false on a timeout, so every check reports for itself.
async function settles(fn, ms = 3000) {
  try { await waitFor(fn, ms, 'it'); return true; } catch { return false; }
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
const key = async (k, code, vk, text) => {
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code, windowsVirtualKeyCode: vk, ...(text ? { text } : {}) });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk });
};
const closeDialogs = () => evalIn("document.querySelectorAll('dialog').forEach((d) => { if (d.open) d.close(); })");

// The CQ dialog as the operator sees it (null fields if it isn't there).
const cq = () => evalIn(`(() => {
  const g = (i) => document.getElementById(i);
  const d = g('dlg-cq'); const v1 = g('cq-via1'); const v2 = g('cq-via2'); const n = g('cq-route'); const e = g('cq-error');
  return { open: !!(d && d.open), via1: v1 ? v1.value : null, via2: v2 ? v2.value : null, off1: !!(v1 && v1.disabled), off2: !!(v2 && v2.disabled),
    note: n ? n.textContent : null, err: e && !e.hidden ? e.textContent : '', box: g('dlg-repeating').open,
    send: !!(g('cq-send') && !g('cq-send').disabled) };
})()`);
// A field set as a paste would: the value, then input (and change, as on leaving the field).
const setField = (fid, v, change = false) => evalIn(`(() => { const e = document.getElementById(${JSON.stringify(fid)});
  e.value = ${JSON.stringify(v)}; e.dispatchEvent(new Event('input', { bubbles: true }));
  ${change ? "e.dispatchEvent(new Event('change', { bubbles: true }));" : ''} return true; })()`);
const click = (bid) => evalIn(`document.getElementById(${JSON.stringify(bid)}).click(), true`);
const openCq = async () => {
  await click('m-cq');
  return settles(async () => (await cq()).open, 2000);
};
// The spy's record: [{ path, body, status }] of /api/cq and POST /api/settings.
const spyCalls = () => evalIn('window.__spy.calls');
const spyReset = (fake409 = false) => evalIn(`(window.__spy.calls = [], window.__spy.fake409 = ${fake409}, true)`);
const SPY = `(() => {
  if (window.__spy) return true;
  window.__spy = { calls: [], fake409: false };
  const real = window.fetch.bind(window);
  window.fetch = async (p, o = {}) => {
    const url = String(p);
    const watch = url.startsWith('/api/cq') || (url.startsWith('/api/settings') && o.method === 'POST');
    let body = null;
    try { body = o.body ? JSON.parse(o.body) : null; } catch { body = o.body; }
    if (watch && url.startsWith('/api/cq') && window.__spy.fake409 && !(body && body.force)) {
      window.__spy.calls.push({ path: url, body, status: 409 });
      return new Response(JSON.stringify({ error: 'Your station is repeating for other stations right now (last repeat 1 s ago). Sending now would interrupt them.', repeating: { lastAgoS: 1 } }),
        { status: 409, headers: { 'Content-Type': 'application/json' } });
    }
    const r = await real(p, o);
    if (watch) window.__spy.calls.push({ path: url, body, status: r.status });
    return r;
  };
  return true;
})()`;

// ------------------------------------------------------------- servers --
const N3LO = { call: 'N3LO', port: 10400, http: 3611, extra: { broadcastVias: ['W9ZZZ', 'W8ZZZ'] } };
const W6ABC = { call: 'W6ABC', port: 10410, http: 3612 };
const procs = [];
function startOrtoo(st) {
  st.dir = path.join(workdir, st.call);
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
const stateOf = async (st) => (await api(st, 'GET', '/api/state')).json.state;
const saved = async () => JSON.stringify((await api(N3LO, 'GET', '/api/settings')).json.broadcastVias);
const kissIn = []; // frames written to a KISS port: { from, hex, text }
const framesFrom = (k0) => kissIn.slice(k0).filter((k) => k.from === 'N3LO').map((k) => k.text.trimEnd());
const NO_BOX = 'Your station is repeating';

let mock; let edge;

(async () => {
  out(`workdir ${workdir}`);
  try {
    mock = startMockNet({
      control: 0, rate: 4000, airScale: 0.25,
      stations: { N3LO: N3LO.port, W6ABC: W6ABC.port },
      hear: [['N3LO', 'W6ABC']],
    }, { quiet: true });
    mock.events.on('kiss', (k) => kissIn.push(k));
    for (const st of [N3LO, W6ABC]) startOrtoo(st);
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
    await waitFor(async () => {
      const [a, b] = [await stateOf(N3LO), await stateOf(W6ABC)];
      return a.vara === 'online' && a.kiss === 'online' && b.vara === 'online' && b.kiss === 'online';
    }, 30000, 'both Ortoo servers online with KISS');
    await send('Page.navigate', { url: `http://127.0.0.1:${N3LO.http}/` });
    await waitFor(() => evalIn("typeof state === 'object' && state.vara === 'online' && state.kiss === 'online' && state.session === 'idle' && !document.getElementById('m-cq').disabled"), 20000, 'the page online, CQ enabled');
    await evalIn(SPY);

    await scenario('open', 'idle, KISS up: CQ opens the dialog, nothing sent; the saved Vias in the fields; the route note; the tooltip', async () => {
      const title = await evalIn("document.getElementById('m-cq').title");
      check(title === 'Send CQ to all stations (choose the Vias first)', `CQ's tooltip: "${title}"`);
      const k0 = kissIn.length;
      await spyReset();
      const opened = await openCq();
      await sleep(800);
      const c = await cq();
      check(opened && c.open, `CQ opens the dialog (${JSON.stringify(c)})`);
      check(c.via1 === 'W9ZZZ' && c.via2 === 'W8ZZZ', `Via 1 / Via 2 = the saved Broadcast Vias: "${c.via1}", "${c.via2}"`);
      check(c.note === 'Goes via W9ZZZ, then W8ZZZ.', `route note: "${c.note}"`);
      check(!framesFrom(k0).length && !(await spyCalls()).length, `nothing sent on opening (frames ${JSON.stringify(framesFrom(k0))}, requests ${JSON.stringify(await spyCalls())})`);
      const def = await evalIn("(() => { const b = document.getElementById('cq-send'); return !!b && b.type === 'submit' && b.form && b.form.id === 'form-cq' && b.textContent.trim(); })()");
      check(def === 'Send CQ', `the dialog's submit button: "${def}" (Enter sends)`);
    });

    await scenario('caps', 'typed "w7zzz-7" shows "W7ZZZ-7"; the note follows as you type', async () => {
      await openCq();
      await evalIn("(() => { const e = document.getElementById('cq-via1'); e.focus(); e.select(); return true; })()");
      await send('Input.insertText', { text: 'w7zzz-7' });
      const c = await cq();
      check(c.via1 === 'W7ZZZ-7', `Via 1 as typed: "${c.via1}"`);
      check(c.note === 'Goes via W7ZZZ-7, then W8ZZZ.', `the note followed: "${c.note}"`);
    });

    await scenario('send', 'Via 1 W7ZZZ, Via 2 empty, Send CQ: the frame with that path; closed; saved; Broadcast shows it', async () => {
      await openCq();
      await setField('cq-via1', 'W7ZZZ');
      await setField('cq-via2', '');
      const k0 = kissIn.length;
      await spyReset();
      await click('cq-send');
      const went = await settles(() => framesFrom(k0).length >= 1, 5000);
      await sleep(500);
      check(went && JSON.stringify(framesFrom(k0)) === '["N3LO>CQ,W7ZZZ:"]', `on the air: ${JSON.stringify(framesFrom(k0))}`);
      const calls = await spyCalls();
      check(calls.length === 1 && calls[0].path === '/api/cq' && JSON.stringify(calls[0].body) === '{"via1":"W7ZZZ","via2":""}' && calls[0].status === 200, `request: ${JSON.stringify(calls)}`);
      check(!(await cq()).open, 'the dialog closed');
      check(await settles(async () => await saved() === '["W7ZZZ"]'), `saved: ${await saved()}`);
      await click('m-broadcast');
      const bc = await evalIn("({ v1: document.getElementById('bc-via1').value, v2: document.getElementById('bc-via2').value })");
      check(bc.v1 === 'W7ZZZ' && bc.v2 === '', `Broadcast's fields: "${bc.v1}", "${bc.v2}"`);
    });

    await scenario('clear', 'both emptied: "Goes direct (no Vias)."; Enter: a frame with no path; saved []; Broadcast empty', async () => {
      await openCq();
      await setField('cq-via1', '');
      await setField('cq-via2', '');
      const c = await cq();
      check(c.note === 'Goes direct (no Vias).', `route note: "${c.note}"`);
      const k0 = kissIn.length;
      await spyReset();
      await evalIn("document.getElementById('cq-via1').focus(), true");
      await key('Enter', 'Enter', 13, '\r');
      const went = await settles(() => framesFrom(k0).length >= 1, 5000);
      await sleep(500);
      check(went && JSON.stringify(framesFrom(k0)) === '["N3LO>CQ:"]', `Enter sent it, on the air: ${JSON.stringify(framesFrom(k0))}`);
      const calls = await spyCalls();
      check(calls.length === 1 && JSON.stringify(calls[0].body) === '{"via1":"","via2":""}', `sent as empty fields, not left out: ${JSON.stringify(calls)}`);
      check(await settles(async () => await saved() === '[]'), `saved as cleared: ${await saved()}`);
      await click('m-broadcast');
      const bc = await evalIn("({ v1: document.getElementById('bc-via1').value, v2: document.getElementById('bc-via2').value })");
      check(bc.v1 === '' && bc.v2 === '', `Broadcast's fields: "${bc.v1}", "${bc.v2}"`);
    });

    await scenario('shared', 'a Broadcast sent via W5ZZZ: the CQ dialog opens with W5ZZZ', async () => {
      const r = await api(N3LO, 'POST', '/api/broadcast', { text: 'net tonight', via1: 'W5ZZZ', via2: '' });
      check(r.status === 200, `Broadcast via W5ZZZ: ${r.status}`);
      await settles(() => evalIn("JSON.stringify(settings.broadcastVias) === '[\"W5ZZZ\"]'"));
      await openCq();
      const c = await cq();
      check(c.via1 === 'W5ZZZ' && c.via2 === '' && c.note === 'Goes via W5ZZZ.', `CQ dialog: ${JSON.stringify(c)}`);
    });

    await scenario('refused', 'a bad Via and our own call: the server\'s text in the dialog, still open as typed, no frame, nothing saved', async () => {
      const before = await saved();
      for (const [v1, want] of [['N3LO/5', 'Via "N3LO/5" is not a valid callsign'], ['n3lo', 'Your own callsign can\'t be a Via']]) {
        await openCq();
        await setField('cq-via1', v1);
        const k0 = kissIn.length;
        await click('cq-send');
        await settles(async () => !!(await cq()).err);
        await sleep(500);
        const c = await cq();
        check(c.open && c.err === want && c.via1 === v1.toUpperCase() && c.send, `Via 1 "${v1}": ${JSON.stringify(c)} (Send CQ usable again)`);
        check(!framesFrom(k0).length && await saved() === before, `no frame (${framesFrom(k0).length}), saved unchanged ${await saved()}`);
        await closeDialogs();
      }
      await openCq();
      const c = await cq();
      check(!c.err, `opened again: no old error ("${c.err}")`);
    });

    await scenario('cancel', 'edited, then Cancel (and Esc): no /api/cq, no /api/settings, the saved Vias unchanged', async () => {
      const before = await saved();
      for (const how of ['Cancel', 'Esc']) {
        await openCq();
        await spyReset();
        await setField('cq-via1', 'W4ZZZ', true);
        await setField('cq-via2', 'W3ZZZ', true);
        if (how === 'Cancel') await evalIn("document.querySelector('#dlg-cq [data-close]').click(), true");
        else { await evalIn("document.getElementById('cq-via1').focus(), true"); await key('Escape', 'Escape', 27); }
        await sleep(800);
        const c = await cq();
        check(!c.open && !(await spyCalls()).length && await saved() === before, `${how}: closed (${c.open}), requests ${JSON.stringify(await spyCalls())}, saved ${await saved()}`);
      }
      await openCq();
      const c = await cq();
      const b = JSON.parse(before);
      check(c.via1 === (b[0] || '') && c.via2 === (b[1] || ''), `opened again: the saved Vias ${before}, not the cancelled edit ("${c.via1}", "${c.via2}")`);
    });

    await scenario('repeating', '(spy) 409 repeating: Wait keeps the dialog and its fields; Send anyway sends them with force', async () => {
      await openCq();
      await setField('cq-via1', 'W7ZZZ');
      await setField('cq-via2', 'W6ZZZ');
      const k0 = kissIn.length;
      await spyReset(true);
      await click('cq-send');
      check(await settles(async () => (await cq()).box), 'the box');
      const text = await evalIn("document.getElementById('rp-text').textContent");
      check(text.startsWith(NO_BOX), `its text: "${text}"`);
      await click('rp-wait');
      await sleep(800);
      let c = await cq();
      check(c.open && !c.box && c.via1 === 'W7ZZZ' && c.via2 === 'W6ZZZ' && !c.err && c.send, `Wait: the dialog stays as typed, Send CQ usable ${JSON.stringify(c)}`);
      let calls = await spyCalls();
      check(calls.length === 1 && JSON.stringify(calls[0].body) === '{"via1":"W7ZZZ","via2":"W6ZZZ"}' && !framesFrom(k0).length, `one request ${JSON.stringify(calls)}, nothing on the air`);
      await click('cq-send');
      await settles(async () => (await cq()).box);
      await click('rp-send');
      const went = await settles(() => framesFrom(k0).length >= 1, 5000);
      await sleep(500);
      calls = await spyCalls();
      check(calls.length === 3 && JSON.stringify(calls[2].body) === '{"via1":"W7ZZZ","via2":"W6ZZZ","force":true}', `Send anyway: ${JSON.stringify(calls.slice(1))}`);
      c = await cq();
      check(went && JSON.stringify(framesFrom(k0)) === '["N3LO>CQ,W7ZZZ,W6ZZZ:"]' && !c.open, `the CQ went with that path ${JSON.stringify(framesFrom(k0))}, the dialog closed (${c.open})`);
      await spyReset(false);
    });

    await scenario('kiss-drop', 'the KISS port gone while the dialog is open: both fields disabled, values kept', async () => {
      await openCq();
      await setField('cq-via1', 'W4ZZZ');
      const r = await evalIn(`(() => {
        state.kiss = 'offline'; renderState();
        const g = (i) => document.getElementById(i);
        const v = { off1: g('cq-via1').disabled, off2: g('cq-via2').disabled, via1: g('cq-via1').value, via2: g('cq-via2').value };
        state.kiss = 'online'; renderState();
        v.back = !g('cq-via1').disabled && !g('cq-via2').disabled && g('cq-via1').value === 'W4ZZZ';
        return v;
      })()`);
      check(r.off1 && r.off2 && r.via1 === 'W4ZZZ', `KISS gone: ${JSON.stringify(r)}`);
      check(r.back, 'KISS back: enabled, the value still there');
    });

    await scenario('double', '(review 2) Send CQ clicked twice at once: one request, one frame; usable again after', async () => {
      await openCq();
      await setField('cq-via1', 'W7ZZZ');
      await setField('cq-via2', '');
      const k0 = kissIn.length;
      await spyReset();
      await evalIn("(() => { const b = document.getElementById('cq-send'); b.click(); b.click(); return true; })()");
      await settles(() => framesFrom(k0).length >= 1, 5000);
      await sleep(1500);
      const calls = await spyCalls();
      check(calls.filter((x) => x.path === '/api/cq').length === 1 && framesFrom(k0).length === 1, `one request (${JSON.stringify(calls)}), one frame (${JSON.stringify(framesFrom(k0))})`);
      await openCq();
      const c = await cq();
      check(c.open && c.send, `opened again: Send CQ usable (${JSON.stringify(c)})`);
    });

    await scenario('link-up', '(review 1) the dialog open, then a link comes up: Send CQ refused in the dialog, nothing goes, nothing saved', async () => {
      const before = await saved();
      await openCq();
      await setField('cq-via1', 'W7ZZZ');
      const r = await api(N3LO, 'POST', '/api/connect', { callsign: 'W6ABC' });
      await waitFor(async () => (await stateOf(N3LO)).session === 'connected' && (await stateOf(W6ABC)).session === 'connected', 20000, 'the link');
      await waitFor(() => evalIn("state.session === 'connected'"), 5000, 'the page linked');
      check(r.status === 200, `linked to W6ABC under the open dialog (${r.status})`);
      const cqDe = async () => ((await api(W6ABC, 'GET', '/api/state')).json.log || []).filter((l) => l.text === 'CQ DE N3LO K').length;
      const q0 = await cqDe();
      const k0 = kissIn.length;
      await click('cq-send');
      await settles(async () => !!(await cq()).err);
      await sleep(1500);
      const c = await cq();
      check(c.open && /^Linked with W6ABC now: this CQ was not sent\./.test(c.err) && c.send, `refused in the dialog, still open: ${JSON.stringify(c)}`);
      check(await cqDe() === q0 && !framesFrom(k0).length && await saved() === before, `nothing went: link CQs ${await cqDe() - q0}, frames ${framesFrom(k0).length}; saved unchanged ${await saved()}`);
      await closeDialogs();
      await api(N3LO, 'POST', '/api/disconnect', {});
      await waitFor(async () => (await stateOf(N3LO)).session === 'idle' && (await stateOf(W6ABC)).session === 'idle', 20000, 'the link down');
      await waitFor(() => evalIn("state.session === 'idle'"), 5000, 'the page idle');
    });

    await scenario('linked', 'linked to W6ABC: CQ sends at once ({}), no dialog; on the link; nothing saved; the tooltip', async () => {
      const before = await saved();
      const r = await api(N3LO, 'POST', '/api/connect', { callsign: 'W6ABC' });
      await waitFor(async () => (await stateOf(N3LO)).session === 'connected' && (await stateOf(W6ABC)).session === 'connected', 20000, 'the link');
      await waitFor(() => evalIn("state.session === 'connected'"), 5000, 'the page linked');
      check(r.status === 200, `linked to W6ABC (${r.status})`);
      const title = await evalIn("document.getElementById('m-cq').title");
      check(title === 'Send CQ to W6ABC', `CQ's tooltip: "${title}"`);
      const k0 = kissIn.length;
      await spyReset();
      await click('m-cq');
      await sleep(1500);
      const c = await cq();
      const calls = await spyCalls();
      check(!c.open, `no dialog (${c.open})`);
      check(calls.length === 1 && JSON.stringify(calls[0].body) === '{}' && calls[0].status === 200, `sent at once: ${JSON.stringify(calls)}`);
      const got = await settles(async () => ((await api(W6ABC, 'GET', '/api/state')).json.log || []).some((l) => l.text === 'CQ DE N3LO K'), 8000);
      check(got && !framesFrom(k0).length && await saved() === before, `W6ABC got "CQ DE N3LO K" (${got}), no frame (${framesFrom(k0).length}), saved unchanged ${await saved()}`);
      await api(N3LO, 'POST', '/api/disconnect', {});
      await waitFor(async () => (await stateOf(N3LO)).session === 'idle', 20000, 'the link down').catch(() => null);
    });
  } catch (err) {
    out(`error: ${err.stack || err.message}`);
    results.push({ name: 'setup', title: err.message, ok: false });
  } finally {
    if (ws) { try { ws.close(); } catch { /* gone */ } }
    if (edge) {
      await edge.close();
    }
    for (const st of procs) if (st.proc) st.proc.kill();
    if (mock) mock.stop();
  }
  await sleep(500);
  console.log('');
  for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name.padEnd(12)} ${r.title}`);
  const passed = results.filter((r) => r.ok).length;
  console.log(`\n${passed} passed, ${results.length - passed} failed (of ${results.length})${results.length && passed === results.length ? ' - ALL PASS' : ''}`);
  console.log(`logs: ${workdir}`);
  process.exit(results.length && passed === results.length ? 0 : 1);
})();
