// ping-ui-test.js - Ping in the page (Ping stage 3; C:\temp\ping-proposal.txt, DECISIONS
// 2026-12-16 1, 8, 9), in Ortoo's own page (headless Edge, no window).
//
//   node tools/ping-ui-test.js [workdir]
//
// One Ortoo N0PUI (HTTP 3357, CDP 9257) on a scripted fake VardeFM (7660 / 7661, KISS 7669
// with no listener; ORTOO_PING_REPLY_WAIT_MS=3000), playing the called station K1PER.
//
//   connect-dialog  the Connect dialog: Cancel, (Disconnect), Ping, Connect, in that order; Ping
//                   shown and hidden with Connect (idle only); our own call: the dialog's error,
//                   nothing sent; a server refusal ("The station you call can't also be a Via.")
//                   in the dialog's error, the dialog open; Ping K1PER via W6ABC: "CONNECT N0PUI
//                   K1PER VIA W6ABC", the dialog closes, the status bar "Pinging K1PER via
//                   W6ABC…"; reopened while it runs: no Ping, no Connect
//   status-heard    a ping from the dialog: "Pinging K1PER…" while it runs (calling, measuring,
//                   our own close); Heard's row: a Ping button next to Send file…, disabled while
//                   the ping runs, enabled after; its click pings direct ("CONNECT N0PUI K1PER",
//                   no VIA) and closes Heard; disabled: "Not while pinging K1PER"; the buttons
//                   named "Send file to K1PER" / "Ping K1PER" (aria-label); Send file… and the Send
//                   File menu item disabled while the ping runs ("Not while pinging K1PER")
//   lines           the message pane: the ping's result line with bars + coloured number + word
//                   for each reading (the scheme's --scr-ok / --scr-warn, --scr-muted for "not
//                   known"), its text unchanged; the level test line ("Level test, burst 3 of
//                   4, S/N 18.5 dB" -> "... S/N 18.5 dB good"; "S/N -" -> "S/N not known");
//                   only on a line the server marked levelTest (a typed look-alike, ours or
//                   theirs, stays as sent), also through 'log' then 'logupdate'; nothing for
//                   "Pinging K1PER…", "S/N with ..." or a chat line
//   repeating       the repeating box for Ping (the dialog's and Heard's): Wait sends nothing more,
//                   the Connect dialog stays; Send anyway sends it again with force
//   heard-states    Heard's Ping disabled, with its reason, on a plain link ("Not while a link is up
//                   or being made"), offline ("Modem not connected"), in a level test ("Not during a
//                   level test"); the same size as Send file…, 4 px or more apart, dimmed when
//                   disabled; a refusal shown in Heard (#heard-error), Heard open, gone when
//                   reopened; two presses in flight: one request, every Ping disabled meanwhile
//   operator-close  Disconnect during a ping (the channel busy): the force close's "Closing the link
//                   to K1PER when the channel is clear…", not "Pinging"; the link button: "Disconnect"
//                   with "Stop the ping to K1PER: ..." while it measures, then "Disconnecting…" disabled
//   cancelling      Cancel call once our call is on the air (PTT ON seen), the channel busy: the link
//                   button "Cancelling…" (enabled, action cancelCall, its title), the status bar
//                   "Cancelling the call to K1PER: closing it at once if it answers…"; pressed again: ABORT
//   unknown-grey    "not known" in the frame: its own lighter grey (--unknown), --muted
//                   unchanged; at least 4.5:1 on the status bar and in Heard; the message pane
//                   keeps --scr-muted

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { launchEdge } = require('./edge');
const { fakeVarde } = require('./fake-modems');

const REPO = path.join(__dirname, '..');
const CDP = 9257;
const HTTP = 3357;
const PORT = 7660;
const ME = 'N0PUI';
const workdir = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), 'ortoo-ping-ui-test-'));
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
  if (r.exceptionDetails) throw new Error(`eval: ${JSON.stringify(r.exceptionDetails).slice(0, 300)}`);
  return r.result.value;
}
const apiGet = async (p) => (await fetch(`http://127.0.0.1:${HTTP}${p}`)).json();
const apiPost = async (p, body = {}) => (await fetch(`http://127.0.0.1:${HTTP}${p}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })).json().catch(() => null);

function rgbOf(c) {
  c = String(c).trim();
  if (c.startsWith('#')) return [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16));
  return (c.match(/\d+(\.\d+)?/g) || []).slice(0, 3).map(Number);
}
function lum(c) {
  const [r, g, b] = rgbOf(c).map((v) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
const contrast = (a, b) => { const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x); return (hi + 0.05) / (lo + 0.05); };
const sameColour = (a, b) => (String(a).startsWith('color(') || String(b).startsWith('color(') ? String(a) === String(b) : rgbOf(a).length === 3 && rgbOf(a).join() === rgbOf(b).join());

// The page, read in one go.
const pageState = () => evalIn(`(() => ({
  session: state.session, ping: state.ping || null, status: ui.status.textContent,
  connectOpen: ui.dlgConnect.open, heardOpen: dlgHeard.open, repeatingOpen: $('dlg-repeating').open,
  error: $('connect-error').hidden ? '' : $('connect-error').textContent,
  pingBtn: $('btn-ping') ? { hidden: $('btn-ping').hidden, disabled: $('btn-ping').disabled } : null,
  connect: { hidden: $('btn-connect').hidden },
  heardError: $('heard-error') && !$('heard-error').hidden ? $('heard-error').textContent : '',
}))()`);
// One Heard row's buttons: [{ cls, text, disabled, title }].
const heardButtons = (call) => evalIn(`(() => {
  const tr = [...$('heard-body').querySelectorAll('tr')].find((r) => r.querySelector('td.call') && r.querySelector('td.call').textContent === ${JSON.stringify(call)});
  return tr ? [...tr.querySelectorAll('td.act button')].map((b) => { const r = b.getBoundingClientRect(); const cs = getComputedStyle(b);
    return { cls: b.className, text: b.textContent, disabled: b.disabled, title: b.title, aria: b.getAttribute('aria-label'), left: r.left, right: r.right, height: r.height, opacity: Number(cs.opacity), fontSize: cs.fontSize }; }) : null;
})()`);

// The fake called station.
let f;
function answer(peer, sn = '18.2') { f.connected(ME, peer); setTimeout(() => f.say(`SN ${sn}`), 50); }
async function ortooReply(db = '19.5') {
  const t = Date.now();
  await waitFor(() => Buffer.concat(f.data).toString('latin1').includes('\x01ORTOO 1'), 5000, 'our hello');
  await sleep(Math.max(0, 600 - (Date.now() - t)));
  f.say('SN 17.9');
  const rep = `\x01SNR ${db}`;
  f.sendData(Buffer.from(`9 \x01ORTOO 1\r${rep.length} ${rep}`, 'latin1'));
}
const lastConnect = () => (f.connects.length ? f.connects[f.connects.length - 1] : null);
async function toIdle() {
  const st = await apiGet('/api/state');
  if (st.state.session === 'connecting') await apiPost('/api/call/cancel');
  else if (st.state.session !== 'idle') await apiPost('/api/disconnect', { force: true });
  await waitFor(async () => (await apiGet('/api/state')).state.session === 'idle', 15000, 'idle');
  await sleep(2600); // an ABORT's settle time
  f.reset();
}

let ortoo; let edge;
(async () => {
  out(`workdir ${workdir}`);
  try {
    f = fakeVarde(PORT, { goBox: false });
    const dir = path.join(workdir, ME);
    fs.mkdirSync(path.join(dir, 'files'), { recursive: true });
    const settingsPath = path.join(dir, 'settings.json');
    fs.writeFileSync(settingsPath, JSON.stringify({
      callsign: ME, varaHost: '127.0.0.1', varaCmdPort: PORT, varaDataPort: PORT + 1,
      httpPort: HTTP, listen: true, modem: 'auto', saveLog: false, downloadDir: path.join(dir, 'files'),
      kissHost: '127.0.0.1', kissPort: PORT + 9, relayFiles: true,
    }, null, 2));
    const o = fs.openSync(path.join(dir, 'server.out'), 'a');
    ortoo = spawn(process.execPath, [path.join(REPO, 'server.js')], {
      env: { ...process.env, ORTOO_SETTINGS: settingsPath, PORT: String(HTTP), ORTOO_PING_REPLY_WAIT_MS: '3000' },
      stdio: ['ignore', o, o], windowsHide: true,
    });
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
    await waitFor(async () => { const s = await apiGet('/api/state'); return s.state.vara === 'online' && s.state.modem; }, 20000, 'Ortoo online on the fake VardeFM');
    await send('Page.navigate', { url: `http://127.0.0.1:${HTTP}/` });
    await waitFor(() => evalIn("typeof openConnect === 'function' && !!ui.screen && state.vara === 'online'"), 20000, 'page');
    await sleep(1500);
    f.reset();

    await scenario('connect-dialog', 'the Connect dialog\'s Ping: its place, shown with Connect, errors in the dialog, CONNECT ... VIA, the dialog closes', async () => {
      await evalIn('openConnect()');
      const order = await evalIn("[...document.querySelectorAll('#form-connect .buttons button')].map((b) => b.id || b.textContent)");
      check(JSON.stringify(order) === JSON.stringify(['Cancel', 'btn-disconnect', 'btn-ping', 'btn-connect']), `buttons: ${order.join(', ')}`);
      let p = await pageState();
      check(p.pingBtn && !p.pingBtn.hidden && !p.pingBtn.disabled && !p.connect.hidden, `idle: Ping shown and enabled with Connect (${JSON.stringify(p.pingBtn)})`);
      const label = await evalIn("$('btn-ping') ? $('btn-ping').textContent : ''");
      check(label === 'Ping', `the button says "${label}"`);
      // Our own call: the dialog's error, nothing sent.
      const n0 = f.connects.length;
      // The page's own check: no request at all (the server would refuse it with the same text).
      await evalIn(`(() => { window.__sent = 0; window.__realApi = window.__realApi || api; api = (p, b) => { if (p === '/api/ping') window.__sent++; return window.__realApi(p, b); }; })()`);
      await evalIn(`$('target').value = ${JSON.stringify(ME)}; $('btn-ping').click()`);
      await sleep(500);
      p = await pageState();
      const sent = await evalIn('window.__sent');
      await evalIn('api = window.__realApi');
      check(p.connectOpen && /your own call sign/.test(p.error) && f.connects.length === n0 && sent === 0, `own call: "${p.error}", open ${p.connectOpen}, ${sent} request(s), ${f.connects.length - n0} CONNECT`);
      // A server refusal: in the dialog's error.
      await evalIn("$('target').value = 'K1PER'; $('via1').value = 'K1PER'; $('btn-ping').click()");
      await waitFor(async () => (await pageState()).error, 3000, 'the error').catch(() => null);
      p = await pageState();
      check(p.connectOpen && p.error === 'The station you call can\'t also be a Via.' && f.connects.length === n0, `target as a Via: "${p.error}", open ${p.connectOpen}`);
      // Ping K1PER via W6ABC.
      await evalIn("$('via1').value = 'W6ABC'; $('btn-ping').click()");
      await waitFor(() => f.connects.length > n0, 3000, 'CONNECT').catch(() => null);
      check(lastConnect() && lastConnect().l === `CONNECT ${ME} K1PER VIA W6ABC`, `the modem got "${lastConnect() && lastConnect().l}"`);
      await waitFor(async () => !(await pageState()).connectOpen, 3000, 'the dialog closed').catch(() => null);
      p = await waitFor(async () => { const s = await pageState(); return s.ping && s; }, 3000, 'state.ping').catch(() => pageState());
      check(!p.connectOpen, 'the dialog closed');
      check(p.status === 'Pinging K1PER via W6ABC…', `status bar: "${p.status}"`);
      await evalIn('openConnect()');
      p = await pageState();
      check(p.pingBtn && p.pingBtn.hidden && p.connect.hidden, `reopened while it runs: Ping hidden ${p.pingBtn && p.pingBtn.hidden}, Connect hidden ${p.connect.hidden}`);
      await evalIn('ui.dlgConnect.close()');
      await toIdle();
    });

    await scenario('status-heard', '"Pinging K1PER…" while it runs; Heard\'s Ping: next to Send file…, disabled while a ping runs, direct', async () => {
      await evalIn("openConnect({ callsign: 'K1PER' }); $('btn-ping').click()");
      await waitFor(() => f.calling, 3000, 'CONNECT');
      let p = await waitFor(async () => { const s = await pageState(); return s.ping && s; }, 3000, 'state.ping');
      check(p.status === 'Pinging K1PER…', `calling: "${p.status}"`);
      answer('K1PER');
      await waitFor(async () => (await pageState()).ping && (await pageState()).ping.phase === 'measuring', 3000, 'measuring');
      p = await pageState();
      check(p.status === 'Pinging K1PER…', `measuring: "${p.status}"`);
      await evalIn("$('m-heard').click()");
      await waitFor(async () => (await heardButtons('K1PER')), 5000, 'K1PER in Heard');
      let b = await heardButtons('K1PER');
      check(b && b.length === 2 && b[0].text === 'Send file…' && b[1].text === 'Ping' && /heard-ping/.test(b[1].cls), `the row's buttons: ${JSON.stringify(b && b.map((x) => x.text))}`);
      check(b && b[1] && b[1].disabled && b[1].title === 'Not while pinging K1PER', `Ping disabled while the ping runs: "${b && b[1] && b[1].title}"`);
      check(b && b[0].aria === 'Send file to K1PER' && b[1].aria === 'Ping K1PER', `named for screen readers: ${JSON.stringify(b && b.map((x) => x.aria))}`);
      check(b && b[0].disabled && b[0].title === 'Not while pinging K1PER', `Send file… disabled while the ping runs: "${b && b[0].title}"`);
      const mf = await evalIn("({ disabled: $('m-sendfile').disabled, title: $('m-sendfile').title })");
      check(mf.disabled && mf.title === 'Not while pinging K1PER', `the Send File menu item: ${JSON.stringify(mf)}`);
      await ortooReply('19.5');
      await waitFor(async () => (await pageState()).ping && (await pageState()).ping.phase === 'closing', 6000, 'our close');
      p = await pageState();
      check(p.status === 'Pinging K1PER…', `our own close: "${p.status}"`);
      await waitFor(async () => !(await pageState()).ping, 8000, 'the ping over');
      await sleep(300);
      p = await pageState();
      check(!/Pinging/.test(p.status), `over: "${p.status}"`);
      b = await heardButtons('K1PER');
      check(b && b[1] && !b[1].disabled && /K1PER/.test(b[1].title), `Ping enabled again (${b && b[1] && b[1].title})`);
      check(b && !b[0].disabled && b[0].title === 'Send a file to K1PER', `Send file… enabled again (${b && b[0].title})`);
      await sleep(2600);
      f.reset();
      const n0 = f.connects.length;
      await evalIn(`(() => { const tr = [...$('heard-body').querySelectorAll('tr')].find((r) => r.querySelector('td.call').textContent === 'K1PER'); tr.querySelector('.heard-ping').click(); })()`);
      await waitFor(() => f.connects.length > n0, 3000, 'CONNECT').catch(() => null);
      check(lastConnect() && lastConnect().l === `CONNECT ${ME} K1PER`, `Heard's Ping: "${lastConnect() && lastConnect().l}" (direct)`);
      await waitFor(async () => !(await pageState()).heardOpen, 3000, 'Heard closed').catch(() => null);
      check(!(await pageState()).heardOpen, 'Heard closed');
      await toIdle();
    });

    // The message pane's lines: drawn by the page's own renderLine.
    const line = (entry) => evalIn(`(() => {
      const el = renderLine({ id: 990000 + Math.floor(Math.random() * 9999), ts: Date.now(), ...${JSON.stringify(entry)} });
      ui.screen.append(el);
      const vals = [...el.querySelectorAll('.snr-val')].map((v) => ({ cls: v.className, text: v.textContent.trim(), colour: getComputedStyle(v).color,
        lit: [...v.querySelectorAll('rect')].filter((r) => getComputedStyle(r).fill !== 'none').length, rects: v.querySelectorAll('rect').length }));
      const text = el.textContent.replace(/^(?:\\[[^\\]]*\\]|\\d\\d:\\d\\d) /, '');
      el.remove();
      return { text, vals };
    })()`);
    await scenario('lines', 'the Ping result and level test lines: bars + coloured number + word in the scheme\'s colours, the text as before; others untouched', async () => {
      await evalIn("settings.colorTheme = 'black'; applyDisplay()");
      // Each colour as computed (a probe element: --scr-muted is a color-mix()).
      const scr = await evalIn(`(() => {
        const probe = (v) => { const el = document.createElement('span'); el.style.color = 'var(' + v + ')'; ui.screen.append(el); const c = getComputedStyle(el).color; el.remove(); return c; };
        return { ok: probe('--scr-ok'), warn: probe('--scr-warn'), fail: probe('--scr-fail'), muted: probe('--scr-muted') };
      })()`);
      // The real one, from the ping above.
      const real = await evalIn("[...ui.screen.querySelectorAll('.line.sys')].map((l) => l.textContent).filter((t) => /\\*\\*\\* Ping K1PER: I hear them/.test(t)).pop() || ''");
      check(/\*\*\* Ping K1PER: I hear them 18\.2 dB good, they hear me 19\.5 dB good \(direct\)$/.test(real), `the pane: "${real}"`);
      const realVals = await evalIn("(() => { const l = [...ui.screen.querySelectorAll('.line.sys')].filter((x) => /Ping K1PER: I hear them/.test(x.textContent)).pop(); return l ? [...l.querySelectorAll('.snr-val')].map((v) => v.className + ' ' + v.querySelectorAll('rect').length) : []; })()");
      check(realVals.length === 2 && realVals.every((v) => /snr-good 4$/.test(v)), `its two readings drawn: ${JSON.stringify(realVals)}`);
      let r = await line({ kind: 'sys', text: 'Ping K2NON via W6ABC: I hear W6ABC 9.0 dB fair, K2NON hears W6ABC: not known (K2NON sent no S/N report: not running Ortoo?) (last hop only)', tone: 'warn' });
      check(r.text === '*** Ping K2NON via W6ABC: I hear W6ABC 9.0 dB fair, K2NON hears W6ABC: not known (K2NON sent no S/N report: not running Ortoo?) (last hop only)', `text unchanged: "${r.text}"`);
      check(r.vals.length === 2 && /snr-fair/.test(r.vals[0].cls) && r.vals[0].text === '9.0 dB fair' && r.vals[0].lit === 2 && sameColour(r.vals[0].colour, scr.warn),
        `9.0 dB fair: ${JSON.stringify(r.vals[0])} (--scr-warn ${scr.warn})`);
      check(r.vals[1] && /snr-none/.test(r.vals[1].cls) && r.vals[1].text === 'not known' && r.vals[1].lit === 0 && r.vals[1].rects === 4 && sameColour(r.vals[1].colour, scr.muted),
        `not known: ${JSON.stringify(r.vals[1])} (--scr-muted ${scr.muted})`);
      r = await line({ kind: 'sys', text: 'Ping K1PER stopped; I hear them 5.0 dB poor, they hear me 21.3 dB good (direct)' });
      check(r.vals.length === 2 && /snr-poor/.test(r.vals[0].cls) && sameColour(r.vals[0].colour, scr.fail) && r.vals[0].lit === 1 && /snr-good/.test(r.vals[1].cls) && r.vals[1].lit === 4 && sameColour(r.vals[1].colour, scr.ok),
        `poor / good: ${JSON.stringify(r.vals.map((v) => [v.cls, v.lit, v.colour]))}`);
      r = await line({ kind: 'rx', via: 'broadcast', peer: 'K1ABC', levelTest: true, text: 'Level test, burst 3 of 4, S/N 18.5 dB' });
      check(r.text === 'Broadcast from K1ABC: Level test, burst 3 of 4, S/N 18.5 dB good' && r.vals.length === 1 && /snr-good/.test(r.vals[0].cls) && r.vals[0].lit === 3 && sameColour(r.vals[0].colour, scr.ok),
        `level test: "${r.text}" ${JSON.stringify(r.vals)}`);
      r = await line({ kind: 'rx', via: 'broadcast', peer: 'K1ABC', levelTest: true, text: 'Level test, burst 2 of 4 (1 heard), S/N -' });
      check(r.text === 'Broadcast from K1ABC: Level test, burst 2 of 4 (1 heard), S/N not known' && r.vals.length === 1 && /snr-none/.test(r.vals[0].cls),
        `level test, no reading: "${r.text}" ${JSON.stringify(r.vals.map((v) => v.cls))}`);
      for (const e of [
        { kind: 'sys', text: 'Pinging K1PER…' },
        { kind: 'sys', text: 'S/N with K1PER: RX (I heard them) min 18.2 / avg 18.2 / max 18.2 dB; TX (they heard me) not known' },
        { kind: 'rx', peer: 'K1PER', text: 'Ping K1PER: I hear them 18.2 dB good' },
        { kind: 'rx', via: 'broadcast', peer: 'K1ABC', text: 'hello, S/N 18.5 dB' },
        // Typed look-alikes (not marked levelTest by the server): as sent.
        { kind: 'rx', via: 'broadcast', peer: 'K9XYZ', text: 'Level test, burst 1 of 2, S/N 30.0 dB' },
        { kind: 'tx', via: 'broadcast', text: 'Level test, burst 1 of 2, S/N 30.0 dB' },
      ]) {
        r = await line(e);
        check(!r.vals.length, `untouched: "${r.text}"`);
      }
      // The real path: a run's line through the page's 'log' then 'logupdate' handlers.
      const up = await evalIn(`(() => {
        const e = { id: 980001, ts: Date.now(), kind: 'rx', via: 'broadcast', peer: 'K1ABC', levelTest: true, text: 'Level test, burst 1 of 2, S/N -' };
        appendLine(e);
        const first = [...ui.screen.querySelector('[data-log-id="980001"]').querySelectorAll('.snr-val')].map((v) => v.className);
        updateLine({ ...e, text: 'Level test, burst 2 of 2, S/N 18.5 dB' });
        const el = ui.screen.querySelector('[data-log-id="980001"]');
        const r = { first, after: [...el.querySelectorAll('.snr-val')].map((v) => v.className), text: el.textContent.replace(/^(?:\\[[^\\]]*\\]|\\d\\d:\\d\\d) /, '') };
        el.remove();
        return r;
      })()`);
      check(/snr-none/.test(up.first.join()) && up.after.length === 1 && /snr-good/.test(up.after[0]) && up.text === 'Broadcast from K1ABC: Level test, burst 2 of 2, S/N 18.5 dB good',
        `log then logupdate: ${JSON.stringify(up)}`);
    });

    await scenario('repeating', 'the repeating box for Ping: Wait sends nothing more (the dialog stays); Send anyway sends it with force', async () => {
      // The page's api(): the first /api/ping answered as the server does while repeating.
      await evalIn(`(() => {
        window.__pingCalls = [];
        window.__realApi = window.__realApi || api;
        api = async (p, body) => {
          if (p !== '/api/ping') return window.__realApi(p, body);
          window.__pingCalls.push(body);
          if (!body.force) throw apiError({ error: 'Your station is repeating for other stations right now (last repeat 1 s ago). Sending now would interrupt them.', repeating: { lastAgoS: 1 } }, 409);
          return { ok: true };
        };
      })()`);
      await evalIn("openConnect({ callsign: 'K1PER' }); $('btn-ping').click()");
      await waitFor(async () => (await pageState()).repeatingOpen, 3000, 'the box').catch(() => null);
      let text = await evalIn("$('rp-text').textContent");
      check((await pageState()).repeatingOpen && /repeating for other stations/.test(text), `the box: "${text}"`);
      await evalIn("(() => { const d = $('dlg-repeating'); d.returnValue = 'wait'; d.close('wait'); })()");
      await sleep(400);
      let calls = await evalIn('window.__pingCalls');
      let p = await pageState();
      check(calls.length === 1 && p.connectOpen, `Wait: ${calls.length} request(s), the Connect dialog open ${p.connectOpen}`);
      await evalIn("$('btn-ping').click()");
      await waitFor(async () => (await pageState()).repeatingOpen, 3000, 'the box').catch(() => null);
      await evalIn("(() => { const d = $('dlg-repeating'); d.returnValue = 'send'; d.close('send'); })()");
      await sleep(400);
      calls = await evalIn('window.__pingCalls');
      p = await pageState();
      check(calls.length === 3 && calls[2].force === true && calls[2].target === 'K1PER' && !p.connectOpen, `Send anyway: ${JSON.stringify(calls)}, dialog open ${p.connectOpen}`);
      // Heard's Ping: the same box.
      await evalIn("window.__pingCalls = []; $('m-heard').click()");
      await waitFor(async () => (await heardButtons('K1PER')), 5000, 'K1PER in Heard');
      await evalIn(`(() => { const tr = [...$('heard-body').querySelectorAll('tr')].find((r) => r.querySelector('td.call').textContent === 'K1PER'); tr.querySelector('.heard-ping').click(); })()`);
      await waitFor(async () => (await pageState()).repeatingOpen, 3000, 'the box').catch(() => null);
      text = await evalIn("$('rp-text').textContent");
      check((await pageState()).repeatingOpen, `Heard's Ping: the box ("${text}")`);
      await evalIn("(() => { const d = $('dlg-repeating'); d.returnValue = 'send'; d.close('send'); })()");
      await sleep(400);
      calls = await evalIn('window.__pingCalls');
      check(calls.length === 2 && calls[1].force === true && !calls[1].via1 && !calls[1].via2, `Heard, Send anyway: ${JSON.stringify(calls)} (direct)`);
      await evalIn('api = window.__realApi; dlgHeard.close()');
    });

    await scenario('heard-states', 'Heard\'s Ping: why it is disabled (a plain link, offline, a level test); its look; a refusal shown in Heard; one request per press', async () => {
      await toIdle();
      // A plain link (no ping): disabled, its reason.
      await apiPost('/api/connect', { callsign: 'K1PER' });
      await waitFor(() => f.calling, 3000, 'CONNECT');
      answer('K1PER');
      await waitFor(async () => (await pageState()).session === 'connected', 5000, 'connected');
      await evalIn("$('m-heard').click()");
      await waitFor(async () => (await heardButtons('K1PER')), 5000, 'K1PER in Heard');
      let b = await heardButtons('K1PER');
      check(b && b[1].disabled && b[1].title === 'Not while a link is up or being made', `a plain link: "${b && b[1].title}"`);
      await evalIn('dlgHeard.close()');
      await toIdle();
      await evalIn("$('m-heard').click()");
      await waitFor(async () => { const x = await heardButtons('K1PER'); return x && !x[1].disabled; }, 5000, 'enabled');
      b = await heardButtons('K1PER');
      const on = b[1];
      // Offline and a level test (the page's own state; the server refuses both too).
      let t = await evalIn("(() => { const v = state.vara; state.vara = 'offline'; syncHeardPing(); const x = document.querySelector('#heard-body .heard-ping'); const r = [x.disabled, x.title]; state.vara = v; syncHeardPing(); return r; })()");
      check(t[0] && t[1] === 'Modem not connected', `offline: ${JSON.stringify(t)}`);
      t = await evalIn("(() => { const v = state.levelTest; state.levelTest = { total: 2, sent: 1 }; syncHeardPing(); const x = document.querySelector('#heard-body .heard-ping'); const r = [x.disabled, x.title]; state.levelTest = v; syncHeardPing(); return r; })()");
      check(t[0] && t[1] === 'Not during a level test', `a level test: ${JSON.stringify(t)}`);
      // Its look: the same size as Send file…, a gap between them, dimmed when disabled.
      check(b[0].height === b[1].height && b[0].fontSize === b[1].fontSize, `same size as Send file…: ${b[0].height}/${b[1].height} px, ${b[0].fontSize}/${b[1].fontSize}`);
      check(b[1].left - b[0].right >= 4, `a gap of ${b[1].left - b[0].right} px between them`);
      const off = await evalIn("(() => { const x = document.querySelector('#heard-body .heard-ping'); x.disabled = true; const o = Number(getComputedStyle(x).opacity); syncHeardPing(); return o; })()");
      check(on.opacity === 1 && off <= 0.6, `dimmed when disabled: opacity ${on.opacity} -> ${off}`);
      // A refusal: in Heard (not behind its backdrop), Heard stays open.
      await evalIn(`(() => {
        window.__pingCalls = [];
        window.__realApi = window.__realApi || api;
        api = async (p, body) => {
          if (p !== '/api/ping') return window.__realApi(p, body);
          window.__pingCalls.push(body);
          if (window.__slow) { await new Promise((r) => setTimeout(r, 800)); return { ok: true }; }
          throw apiError({ error: 'Not during a level test.' }, 409);
        };
      })()`);
      await evalIn("document.querySelector('#heard-body .heard-ping').click()");
      await sleep(400);
      let p = await pageState();
      check(p.heardOpen && p.heardError === 'Not during a level test.', `refused: Heard open ${p.heardOpen}, its error "${p.heardError}"`);
      await evalIn("dlgHeard.close(); $('m-heard').click()");
      await sleep(300);
      p = await pageState();
      check(p.heardOpen && p.heardError === '', `reopened: no old error ("${p.heardError}")`);
      // Two presses while the first is still on its way: one request, the buttons disabled meanwhile.
      await evalIn("(() => { window.__pingCalls = []; window.__slow = true; const x = document.querySelector('#heard-body .heard-ping'); x.click(); x.click(); })()");
      await sleep(200);
      t = await evalIn("[...document.querySelectorAll('#heard-body .heard-ping')].every((x) => x.disabled) && $('btn-ping').disabled");
      check(t, 'every Ping disabled while the request is on its way');
      await sleep(900);
      const calls = await evalIn('window.__pingCalls');
      check(calls.length === 1, `one request: ${calls.length}`);
      await evalIn('api = window.__realApi; window.__slow = false; if (dlgHeard.open) dlgHeard.close()');
    });

    await scenario('operator-close', 'Disconnect during a ping: the status bar says the force close, not "Pinging"', async () => {
      await toIdle();
      await evalIn("openConnect({ callsign: 'K1PER' }); $('btn-ping').click()");
      await waitFor(() => f.calling, 3000, 'CONNECT');
      answer('K1PER');
      await waitFor(async () => (await pageState()).ping && (await pageState()).ping.phase === 'measuring', 3000, 'measuring');
      let lb = await evalIn('linkButton(state)');
      check(lb.label === 'Disconnect' && lb.title === 'Stop the ping to K1PER: the link closes at once, on the next clear channel (anything still going is cut)', `link button while pinging: ${JSON.stringify(lb)}`);
      f.busyOn(); // the force close (on-air 12-16 (a)) waits for a clear channel
      await apiPost('/api/disconnect');
      await waitFor(async () => (await pageState()).session === 'disconnecting', 3000, 'disconnecting').catch(() => null);
      await sleep(300);
      const p = await pageState();
      check(p.status === 'Closing the link to K1PER when the channel is clear…', `status bar: "${p.status}"`);
      lb = await evalIn('linkButton(state)');
      check(lb.label === 'Disconnecting…' && lb.disabled && lb.title === 'Closing the link to K1PER at the next clear channel', `link button, force close: ${JSON.stringify(lb)}`);
      f.busyOff();
      await toIdle();
    });

    await scenario('cancelling', 'Cancel call after our call is on the air: "Cancelling…" (enabled, its title), the status bar; pressed again: ABORT at once, idle', async () => {
      await toIdle();
      await apiPost('/api/connect', { callsign: 'K1PER' });
      await waitFor(() => f.calling, 3000, 'CONNECT');
      f.pttOn(); await sleep(300); f.pttOff();
      f.busyOn(); // the window ends busy: the pending cancel waits
      await evalIn('ui.mConnect.click()');
      await waitFor(async () => (await apiGet('/api/state')).state.cancelPending, 3000, 'cancelPending').catch(() => null);
      await sleep(300);
      const v = await evalIn(`(() => { const on = [...ui.mConnect.children].find((s) => s.classList.contains('on'));
        return { shown: on ? on.textContent : '', disabled: ui.mConnect.disabled, title: ui.mConnect.title, action: ui.mConnect.dataset.action, status: ui.status.textContent }; })()`);
      check(v.shown === 'Cancelling…' && !v.disabled && v.action === 'cancelCall', `the link button: ${JSON.stringify(v)}`);
      check(v.title === 'Waiting to close the call to K1PER if it answers. Press again to stop now (it may stay half-open there for minutes)', `its title: "${v.title}"`);
      check(v.status === 'Cancelling the call to K1PER: closing it at once if it answers…', `status bar: "${v.status}"`);
      await sleep(1300); // past the link button's double-click guard (LINK_PRESS_GUARD_MS 1500)
      const n = f.lines.length;
      await evalIn('ui.mConnect.click()');
      await waitFor(async () => (await apiGet('/api/state')).state.session === 'idle', 2000, 'idle').catch(() => null);
      check(f.lines.slice(n).some((x) => /^ABORT$/.test(x.l)) && (await apiGet('/api/state')).state.session === 'idle', 'pressed again: ABORT, idle');
      f.busyOff();
      await toIdle();
    });

    await scenario('unknown-grey', '"not known" in the frame: its own lighter grey, --muted unchanged, 4.5:1 or more; the pane keeps --scr-muted', async () => {
      const v = await evalIn(`(() => {
        const root = getComputedStyle(document.documentElement);
        state = { ...state, peer: 'K1ABC', route: [], snr: { rx: 12.0, tx: null, txAt: null } };
        renderSnr(true);
        const tx = $('snr-tx').querySelector('.snr-val');
        return { unknown: root.getPropertyValue('--unknown').trim(), muted: root.getPropertyValue('--muted').trim(),
          tx: tx ? getComputedStyle(tx).color : '', bar: getComputedStyle(document.querySelector('.chat-head')).backgroundColor, // (p018 look) S/N in the bar above the messages
          dialog: getComputedStyle(dlgHeard).backgroundColor };
      })()`);
      check(v.muted === '#9aa7b4', `--muted the mockup's grey (${v.muted}; p018 look)`);
      check(v.unknown && lum(v.unknown) > lum(v.muted), `--unknown ${v.unknown} lighter than --muted`);
      check(sameColour(v.tx, v.unknown), `chat bar "They hear me not known" in --unknown (${v.tx})`);
      check(contrast(v.unknown, v.bar) >= 4.5 && contrast(v.unknown, v.dialog) >= 4.5, `${contrast(v.unknown, v.bar).toFixed(2)}:1 on the chat bar, ${contrast(v.unknown, v.dialog).toFixed(2)}:1 in Heard`);
      const pane = await evalIn(`(() => {
        const el = snrView(null); ui.screen.append(el); const c = getComputedStyle(el).color; el.remove();
        const m = document.createElement('span'); m.style.color = 'var(--scr-muted)'; ui.screen.append(m); const mc = getComputedStyle(m).color; m.remove();
        return { c, m: mc };
      })()`);
      check(pane.c === pane.m, `the message pane: --scr-muted (${pane.c} = ${pane.m})`);
    });
  } catch (err) {
    out(`setup failed: ${err.stack || err.message}`);
    results.push({ name: 'setup', title: err.message, ok: false });
  } finally {
    try { ws && ws.close(); } catch { /* closed */ }
    if (edge) { const { left } = await edge.close(); if (left.length) out(`Edge processes still running: ${left.join(', ')}`); }
    if (ortoo) ortoo.kill();
    if (f) f.stop();
  }
  out('=== summary');
  for (const r of results) out(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}: ${r.title}`);
  const failed = results.filter((r) => !r.ok).length;
  out(failed ? `${failed} of ${results.length} FAILED` : `all ${results.length} passed`);
  process.exit(failed ? 1 : 0);
})();
