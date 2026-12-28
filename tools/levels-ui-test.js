// levels-ui-test.js — Settings → Audio Level Check, in Ortoo's own page
// (headless Edge).
//
//   node tools/levels-ui-test.js [workdir] [--shot file.png]
//
// --shot: also saves a PNG of the dialog (level in the green band, arrow shown).
//
// mock-net: N3LO 9150 (LEVELS works) <-> W6ABC 9160, K3MID 9170 (VardeFM
// 0.3.2-ortoo.1, WRONG to LEVELS); Ortoo on HTTP 3341 / 3342 / 3343. Scratch
// ports only (CDP 9241); your settings.json is never touched.
//
//   menu         the menu item: enabled on N3LO; disabled with the tooltip on
//                K3MID
//   bar          the LED bar follows LEVEL's peak: colour of the top lit segment
//                at several levels, the target band marked, the readout, the
//                clipping warning (raw >= -1, held about 3 s); a peak at or
//                below -100 dBFS reads "silent" (with a tooltip); the squelch
//                hint first; Help's USB-port sentence (radio interface)
//   arrow        the replayed RXPEAK: arrow at its peak, "Last decoded signal:
//                -8.2 dBFS, N s ago", the age counting up; a new burst: age 0;
//                "silent" never touches the arrow or its text (still in dBFS)
//   tx           PTT ON: bar greyed, "Transmitting"; PTT OFF: back
//   keepalive    open 8 s: LEVELS stays on; close: LEVELS OFF
//   unavailable  opened on K3MID: "Not available"; N3LO's modem lost while open:
//                "Modem offline", then live again once it is back
//   stuck-dot    (N3LO: ORTOO_STUCK_PTT_MS 3000) PTT ON, no PTT OFF: the status bar's left
//                dot grey ("stuck"), the label "TX?", the tooltip = the warning (Check the
//                radio..., Stop Ortoo and Start Ortoo again); PTT OFF: RX again
//   audio-dot    (N3LO: ORTOO_MODEM_LOG_MS 500) run.json names a live modem, its log gets an
//                "audio output error": the dot grey, "Audio?", the tooltip; run.json removed:
//                RX again
//   ui-send      (N3LO: ORTOO_LEVELTEST_EVERY_MS 2000, so 30 s takes 6 s) "Send level test bursts"
//                with the dropdown at 30 s: the countdown ("Level test: 0:05 left, 1 of 4 sent"),
//                the button "Stop", the dropdown disabled; after the end "Send level test
//                bursts" again; closing the dialog mid-run: state.levelTest null within 2 s
//   ui-remember  1 min chosen: kept through closing and reopening the dialog and reloading the
//                page; the POST carried seconds 60; a bad stored value ("7") shows 30 s
//   ui-heard     (0.1.9 part 3, item 2; W6ABC: ORTOO_LEVELTEST_EVERY_MS 2000) W6ABC sends level
//                test bursts (15 s: 2) while N3LO's Comms Monitor is hidden and its Audio Level
//                Check open: the dialog shows the latest, "Level test from W6ABC: burst 1 of 2,
//                S/N ..." then "burst 2 of 2"; nothing about it in the messages; the monitor,
//                shown after, has ONE line for the run (BCST), none per burst; reopened, the
//                dialog shows it again. ORTOO_SHOTS_DIR: item2-levels-dialog.png and
//                item2-monitor.png there
//   ui-refuse    linked: the button and the dropdown disabled, "Not while linked to W6ABC.
//                Disconnect first."; no KISS port: both disabled, the server's 409 text "Not available on
//                VardeFM (no KISS port answering at 127.0.0.1:9152)" (review 3)

'use strict';

const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');
const { spawn } = require('child_process');
const { startMockNet } = require('./mock-net');

const REPO = path.join(__dirname, '..');
const CDP = 9241;
const { launchEdge } = require('./edge'); // headless Edge, closed by snapshot (never other Edges)
const argv = process.argv.slice(2);
const shotAt = argv.indexOf('--shot');
const shotFile = shotAt !== -1 ? path.resolve(argv[shotAt + 1]) : null;
const workdir = argv.find((a, i) => !a.startsWith('--') && argv[i - 1] !== '--shot') || fs.mkdtempSync(path.join(os.tmpdir(), 'ortoo-levels-ui-test-'));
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
const closeDialogs = () => evalIn("document.querySelectorAll('dialog').forEach((d) => { if (d.open) d.close(); })");
async function openPage(http, modemName) {
  await send('Page.navigate', { url: `http://127.0.0.1:${http}/` });
  await waitFor(() => evalIn(`typeof openLevels === 'function' && state.modem && state.modem.name === ${JSON.stringify(modemName)}`), 20000, `page on ${http} with ${modemName}`);
}
// The meter as the operator sees it.
const meter = () => evalIn(`(() => {
  const bar = document.getElementById('lv-bar');
  const lit = [...bar.querySelectorAll('.lv-seg.on')];
  const top = lit.length ? lit.reduce((a, b) => (Number(a.dataset.db) > Number(b.dataset.db) ? a : b)) : null;
  const zone = (el) => (el ? ['red', 'amber', 'green'].find((z) => el.classList.contains(z)) : null);
  const arrow = document.getElementById('lv-arrow');
  const clip = document.getElementById('lv-clip');
  const status = document.getElementById('lv-status');
  return {
    segs: bar.querySelectorAll('.lv-seg').length, lit: lit.length, top: top ? Number(top.dataset.db) : null, zone: zone(top),
    topColour: top ? getComputedStyle(top).backgroundColor : null,
    tx: bar.classList.contains('tx'), off: bar.classList.contains('off'),
    readout: document.getElementById('lv-readout').textContent,
    readoutTitle: document.getElementById('lv-readout').title,
    arrow: !arrow.hidden, arrowPos: arrow.style.bottom,
    last: document.getElementById('lv-last').textContent,
    clip: !clip.hidden, status: status.hidden ? '' : status.textContent,
  };
})()`);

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
  }, null, 2));
  const o = fs.openSync(path.join(st.dir, 'server.out'), 'a');
  st.proc = spawn(process.execPath, [path.join(REPO, 'server.js')], { env: { ...process.env, ORTOO_SETTINGS: st.settingsPath, PORT: String(st.http), ...(st.env || {}) }, stdio: ['ignore', o, o], windowsHide: true });
  procs.push(st);
}
const api = async (st, method, p, body) => {
  const r = await fetch(`http://127.0.0.1:${st.http}${p}`, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, json: await r.json().catch(() => null) };
};
const stateOf = async (st) => (await api(st, 'GET', '/api/state')).json.state;
const online = async (st) => { const s = await stateOf(st); return s.vara === 'online' && s.modem; };

const N3LO = { call: 'N3LO', port: 9150, http: 3341, env: { ORTOO_STUCK_PTT_MS: '3000', ORTOO_MODEM_LOG_MS: '500', ORTOO_LEVELTEST_EVERY_MS: '2000', TZ: 'America/Los_Angeles' } }; // TZ: the audio-dot time in local time
const W6ABC = { call: 'W6ABC', port: 9160, http: 3342, env: { ORTOO_LEVELTEST_EVERY_MS: '2000' } };
const K3MID = { call: 'K3MID', port: 9170, http: 3343 };

let mock; let edge;
const mockLog = [];
const levelsCmds = (call, i0) => mockLog.slice(i0).map((x) => new RegExp(`  ${call}\\s+> (LEVELS \\w+)$`).exec(x.l)).filter(Boolean).map((m) => m[1]);
const TOOLTIP = 'needs VardeFM 0.3.2-ortoo.2 or later';
const SILENT_TIP = "No audio from the sound card (below -100 dBFS). Check the recording device in Windows and that it isn't muted.";
const SQUELCH_HINT = "On a radio with open squelch the bar may not move during a burst; that's normal. Trust the arrow.";
const DIGIRIG_HELP = 'Plug the radio interface (Digirig, SignaLink, AIOC) into the same USB port every time: Windows treats a different port as a new device, with its own default recording level. After any re-plug, open the Audio Level Check again.';

(async () => {
  out(`workdir ${workdir}`);
  try {
    mock = startMockNet({
      control: 0, rate: 4000, airScale: 0.25,
      stations: { N3LO: N3LO.port, W6ABC: W6ABC.port, K3MID: K3MID.port },
      hear: [['N3LO', 'W6ABC'], ['N3LO', 'K3MID']],
      versions: { N3LO: 'VardeFM 0.3.2-ortoo.2', W6ABC: 'VardeFM 0.3.2-ortoo.2', K3MID: 'VardeFM 0.3.2-ortoo.1' },
      noLevels: ['K3MID'], rxPeak: { 'N3LO|W6ABC': -8.2 },
    }, { quiet: true });
    mock.events.on('log', (l) => mockLog.push({ at: Date.now(), l }));
    for (const st of [N3LO, W6ABC, K3MID]) startOrtoo(st);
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
    await send('Emulation.setDeviceMetricsOverride', { width: 1100, height: 820, deviceScaleFactor: 1, mobile: false });
    await waitFor(async () => (await online(N3LO)) && (await online(W6ABC)) && (await online(K3MID)), 30000, 'Ortoo servers online');
    await waitFor(async () => (await stateOf(W6ABC)).kiss === 'online', 15000, 'W6ABC KISS online');
    // A burst N3LO decodes before the dialog opens (replayed after LEVELS ON).
    await api(W6ABC, 'POST', '/api/cq');
    await waitFor(() => mockLog.some((x) => /UNPROTO W6ABC -> .*N3LO/.test(x.l)), 15000, 'N3LO to hear W6ABC');
    await sleep(1000);

    const menuItem = () => evalIn("(() => { const b = document.getElementById('mi-levels'); return b ? { disabled: b.disabled, title: b.title, label: b.textContent.trim() } : null; })()");

    await scenario('menu', 'Settings → Audio Level Check...: enabled with LEVELS, else disabled with the tooltip', async () => {
      await openPage(N3LO.http, 'VardeFM');
      let m = await menuItem();
      check(m && !m.disabled && /Audio Level Check/.test(m.label), `N3LO: ${JSON.stringify(m)}`);
      await openPage(K3MID.http, 'VardeFM');
      m = await menuItem();
      check(m && m.disabled && m.title === TOOLTIP, `K3MID (0.3.2-ortoo.1): ${JSON.stringify(m)}`);
    });

    await openPage(N3LO.http, 'VardeFM');
    let m0 = mockLog.length;

    await scenario('bar', 'the bar follows LEVEL\'s peak: zones, target band, readout, clipping warning', async () => {
      mock.setLevel('N3LO', { rms: -40, peak: -30, raw: -30 });
      await evalIn("document.getElementById('mi-levels').click()");
      check(await $v('#dlg-levels', 'open'), 'dialog open from the menu');
      await waitFor(() => levelsCmds('N3LO', m0).includes('LEVELS ON'), 3000, 'LEVELS ON');
      const text = await $v('#dlg-levels', 'textContent');
      check(text.includes('Ask another station to send level test bursts (or a chat line, CQ or broadcast), then move the Windows recording slider until the arrow sits in the green band.'), 'instruction shown');
      check(text.includes('Turn off Microphone Boost, AGC and sound enhancements in Windows.') && !/VARA/.test(text), 'Mic Boost hint shown, no VARA hint');
      // Help's Audio Level Check entry, from the page source (the test never opens Help).
      const src = await (await fetch(`http://127.0.0.1:${N3LO.http}/`)).text();
      const help = (src.match(/<dt>Audio Level Check<\/dt><dd>([\s\S]*?)<\/dd>/) || [])[1];
      check(help !== undefined && !/VARA/.test(help), `Help's Audio Level Check entry: no VARA hint${help === undefined ? ' (entry not found)' : ''}`);
      const helpText = (help || '').replace(/<[^>]*>/g, '').replace(/&#39;|&rsquo;/g, "'").replace(/\s+/g, ' ');
      check(helpText.includes(DIGIRIG_HELP), "Help's Audio Level Check entry: the USB-port sentence (radio interface)");
      const hints = await evalIn("[...document.querySelectorAll('#dlg-levels .lv-hints li')].map((li) => li.textContent.replace(/\\s+/g, ' ').trim())");
      check(hints[0] === SQUELCH_HINT && hints.length === 2, `hints: ${JSON.stringify(hints)}`);
      const target = await evalIn("(() => { const t = document.getElementById('lv-target'); return t ? { from: Number(t.dataset.from), to: Number(t.dataset.to), bottom: t.style.bottom, height: t.style.height } : null; })()");
      check(target && target.from === -10 && target.to === -6 && target.bottom === '75%' && target.height === '10%', `target band marked: ${JSON.stringify(target)}`);
      const zones = [[-30, 'red'], [-20.5, 'red'], [-15, 'amber'], [-12, 'green'], [-8, 'green'], [-5.5, 'green'], [-3, 'amber'], [-2, 'red'], [-1.5, 'red']];
      const colours = {};
      for (const [peak, zone] of zones) {
        mock.setLevel('N3LO', { rms: peak - 10, peak, raw: peak });
        await waitFor(async () => (await meter()).readout === `${peak.toFixed(1)} dBFS`, 2000, `readout ${peak}`);
        const s = await meter();
        colours[s.zone] = s.topColour;
        // 40 one-dB segments, data-db = lower edge; lit once the peak reaches it.
        check(s.segs === 40 && s.zone === zone && s.top === Math.floor(peak) && s.lit === Math.floor(peak) + 41,
          `peak ${peak}: top lit segment ${s.top} (${s.lit} of ${s.segs} lit) ${s.zone}, readout "${s.readout}"`);
      }
      check(new Set(Object.values(colours)).size === 3, `three different colours: ${JSON.stringify(colours)}`);
      // Out of range: clamped bar, real number in the readout.
      mock.setLevel('N3LO', { rms: -70, peak: -55.3, raw: -55.3 });
      await waitFor(async () => (await meter()).readout === '-55.3 dBFS', 2000, 'readout -55.3');
      check((await meter()).lit === 0, 'below -40: nothing lit, readout -55.3 dBFS');
      mock.setLevel('N3LO', { rms: -1, peak: 2.5, raw: -3 });
      await waitFor(async () => (await meter()).readout === '2.5 dBFS', 2000, 'readout 2.5');
      let s = await meter();
      check(s.lit === 40 && !s.clip, `above 0: all lit, readout "${s.readout}", no clip warning (raw -3)`);
      // Clipping: raw >= -1, held about 3 s after the last such line.
      mock.setLevel('N3LO', { rms: -10, peak: -3, raw: -0.8 });
      await waitFor(async () => (await meter()).clip, 2000, 'clip warning');
      const clipText = await $v('#lv-clip', 'textContent');
      check(/clipping/i.test(clipText), `clip warning: "${clipText}"`);
      mock.setLevel('N3LO', { rms: -20, peak: -8, raw: -8 });
      await sleep(1500);
      check((await meter()).clip, 'still shown 1.5 s later');
      await sleep(2500);
      check(!(await meter()).clip, 'gone about 3 s after the last clipping line');
      // No audio at all: at or below -100 dBFS the readout says "silent".
      mock.setLevel('N3LO', { rms: -100, peak: -99.9, raw: -99.9 });
      await waitFor(async () => (await meter()).readout === '-99.9 dBFS', 2000, 'readout -99.9');
      s = await meter();
      check(s.lit === 0 && s.readoutTitle === '', `peak -99.9: readout "${s.readout}", no tooltip ("${s.readoutTitle}")`);
      for (const peak of [-100, -120]) {
        mock.setLevel('N3LO', { rms: -50, peak: -50, raw: -50 });
        await waitFor(async () => (await meter()).readout === '-50.0 dBFS', 2000, 'readout -50.0');
        mock.setLevel('N3LO', { rms: peak, peak, raw: peak });
        try { await waitFor(async () => (await meter()).readout !== '-50.0 dBFS', 2000, `readout for ${peak}`); } catch { /* checked below */ }
        s = await meter();
        check(s.readout === 'silent' && s.readoutTitle === SILENT_TIP && s.lit === 0, `peak ${peak.toFixed(1)}: readout "${s.readout}", tooltip "${s.readoutTitle}"`);
      }
      mock.setLevel('N3LO', { rms: -20, peak: -8, raw: -8 });
      await waitFor(async () => (await meter()).readout === '-8.0 dBFS', 2000, 'readout -8.0');
      s = await meter();
      check(s.readoutTitle === '', `back to -8.0 dBFS: no tooltip ("${s.readoutTitle}")`);
    });

    await scenario('arrow', 'the last decoded burst: arrow at its peak, its level and age; a new burst resets the age', async () => {
      let s = await meter();
      check(s.arrow && s.arrowPos === '79.5%', `arrow shown at -8.2 dBFS (bottom ${s.arrowPos})`);
      const m1 = /^Last decoded signal: -8\.2 dBFS, (\d+) s ago$/.exec(s.last);
      check(m1, `"${s.last}"`);
      await sleep(2200);
      s = await meter();
      const m2 = /^Last decoded signal: -8\.2 dBFS, (\d+) s ago$/.exec(s.last);
      check(m1 && m2 && Number(m2[1]) >= Number(m1[1]) + 2, `age counts up: "${s.last}"`);
      await api(W6ABC, 'POST', '/api/cq');
      await waitFor(async () => /, [01] s ago$/.test((await meter()).last), 15000, 'a fresh burst');
      check(true, `new burst: "${(await meter()).last}"`);
      if (shotFile) {
        mock.setLevel('N3LO', { rms: -17.9, peak: -8.6, raw: -8.6 });
        await waitFor(async () => (await meter()).readout === '-8.6 dBFS', 2000, 'readout -8.6 for the screenshot');
        await sleep(2200); // the age reads a few seconds
        const r = await evalIn("(() => { const b = document.getElementById('dlg-levels').getBoundingClientRect(); return { x: b.x, y: b.y, w: b.width, h: b.height }; })()");
        const pad = 12;
        const shot = await send('Page.captureScreenshot', { format: 'png', clip: { x: Math.max(0, r.x - pad), y: Math.max(0, r.y - pad), width: r.w + 2 * pad, height: r.h + 2 * pad, scale: 1 } });
        fs.writeFileSync(shotFile, Buffer.from(shot.data, 'base64'));
        out(`   screenshot: ${shotFile} (${Math.round(r.w)} x ${Math.round(r.h)} px dialog)`);
      }
      // "silent" is the readout only: the arrow and its text stay in dBFS.
      mock.setLevel('N3LO', { rms: -120, peak: -120, raw: -120 });
      try { await waitFor(async () => (await meter()).readout === 'silent', 2000, 'readout silent'); } catch { /* checked below */ }
      s = await meter();
      check(s.readout === 'silent' && s.arrow && s.arrowPos === '79.5%' && /^Last decoded signal: -8\.2 dBFS, \d+ s ago$/.test(s.last),
        `readout "${s.readout}": arrow at ${s.arrowPos}, "${s.last}"`);
      await evalIn("onRxPeak({ peak: -120, rms: -129.6, receivedAt: new Date().toISOString() })");
      s = await meter();
      check(s.arrow && s.arrowPos === '0%' && /^Last decoded signal: -120\.0 dBFS, [01] s ago$/.test(s.last), `a burst at -120.0: arrow at ${s.arrowPos}, "${s.last}"`);
      await evalIn("onRxPeak({ peak: -8.2, rms: -17.8, receivedAt: new Date().toISOString() })");
    });

    await scenario('tx', 'PTT ON: bar greyed, "Transmitting"; PTT OFF: live again', async () => {
      mock.setPtt('N3LO', true);
      await waitFor(async () => (await meter()).tx, 2000, 'Transmitting');
      let s = await meter();
      check(s.tx && s.status === 'Transmitting', `PTT ON: tx ${s.tx}, status "${s.status}"`);
      check(s.arrow && /^Last decoded signal: /.test(s.last), 'arrow and its text stay');
      mock.setPtt('N3LO', false);
      await waitFor(async () => !(await meter()).tx, 2000, 'PTT OFF');
      mock.setLevel('N3LO', { rms: -25, peak: -14.2, raw: -14.2 });
      await waitFor(async () => (await meter()).readout === '-14.2 dBFS', 2000, 'readout after PTT OFF');
      s = await meter();
      check(!s.tx && s.status === '' && s.zone === 'amber', `PTT OFF: live again (${s.readout}, ${s.zone})`);
    });

    await scenario('keepalive', 'open 8 s: LEVELS stays on (keepalives); closed: LEVELS OFF', async () => {
      const k0 = mockLog.length;
      await sleep(8000);
      check(!levelsCmds('N3LO', k0).length, `8 s open: no LEVELS command (${levelsCmds('N3LO', k0).join(' | ')})`);
      await evalIn("document.getElementById('dlg-levels').close()");
      await waitFor(() => levelsCmds('N3LO', k0).includes('LEVELS OFF'), 2000, 'LEVELS OFF on close');
      check(levelsCmds('N3LO', k0).join('|') === 'LEVELS OFF', 'closed: LEVELS OFF');
      // Reopened: on again, the replay fills the arrow at once.
      const k1 = mockLog.length;
      await evalIn('openLevels()');
      await waitFor(() => levelsCmds('N3LO', k1).includes('LEVELS ON'), 3000, 'LEVELS ON on reopen');
      await waitFor(async () => (await meter()).arrow, 2000, 'arrow from the replay');
      check(true, `reopened: ${(await meter()).last}`);
      // Leaving the page (navigating away) turns it off too.
      const k2 = mockLog.length;
      await send('Page.navigate', { url: 'about:blank' });
      await waitFor(() => levelsCmds('N3LO', k2).includes('LEVELS OFF'), 3000, 'LEVELS OFF on unload');
      check(true, 'page left: LEVELS OFF');
    });

    await scenario('unavailable', 'K3MID: "Not available"; modem lost while open: "Modem offline", then live again', async () => {
      await openPage(K3MID.http, 'VardeFM');
      const k3 = mockLog.length; // after its startup probe
      await evalIn('openLevels()');
      let s = await meter();
      check(s.off && s.status === 'Not available' && s.lit === 0 && !s.arrow, `K3MID: status "${s.status}", bar off ${s.off}`);
      await sleep(2500); // past a keepalive
      check(!levelsCmds('K3MID', k3).length, `K3MID: no LEVELS command while the dialog is open (${levelsCmds('K3MID', k3).join(' | ')})`);
      await closeDialogs();
      await openPage(N3LO.http, 'VardeFM');
      await evalIn('openLevels()');
      mock.setLevel('N3LO', { rms: -20, peak: -9, raw: -9 });
      await waitFor(async () => (await meter()).readout === '-9.0 dBFS', 3000, 'live');
      const intruder = net.createConnection({ host: '127.0.0.1', port: N3LO.port });
      intruder.on('error', () => {});
      await waitFor(async () => (await meter()).status === 'Modem offline', 5000, '"Modem offline"');
      s = await meter();
      check(s.off && s.lit === 0, `modem lost: "${s.status}", bar off, nothing lit`);
      check(await evalIn("document.getElementById('mi-levels').disabled"), 'menu item disabled while offline');
      intruder.destroy();
      mock.setLevel('N3LO', { rms: -20, peak: -7.4, raw: -7.4 });
      await waitFor(async () => (await meter()).readout === '-7.4 dBFS', 25000, 'live again after the reconnect');
      s = await meter();
      check(!s.off && s.status === '' && s.zone === 'green', `back: ${s.readout}, ${s.zone}`);
      await closeDialogs();
    });

    // The status bar's TX dot (p018 step 2), as the operator sees it.
    const dot = () => evalIn("(() => { const d = document.getElementById('dot-rxtx'); return { cls: d.className, title: d.title, label: document.getElementById('lbl-rxtx').textContent }; })()");
    const RADIO = 'Check the radio is not transmitting. Stop Ortoo and Start Ortoo again.';
    await scenario('stuck-dot', 'PTT ON with no PTT OFF: the dot grey, "TX?", the warning as its tooltip; PTT OFF: RX again', async () => {
      await openPage(N3LO.http, 'VardeFM');
      mock.setPtt('N3LO', true);
      // (p018 step 2: the label says TX when idle too) wait for the dot to light
      await waitFor(async () => (await dot()).cls === 'dot tx', 2000, 'TX').catch(() => null);
      let d = await dot();
      check(d.cls === 'dot tx' && d.title === 'Transmitting', `PTT ON: "${d.cls}", "${d.title}"`);
      await waitFor(async () => (await dot()).cls.includes('stuck'), 5000, 'the grey dot').catch(() => null);
      d = await dot();
      check(d.cls === 'dot stuck' && d.label === 'TX?', `stuck: class "${d.cls}", label "${d.label}"`);
      check(/^The modem keyed PTT at \d\d:\d\d:\d\d and has not released it \(no PTT OFF after 3 s\): its sound card may have stopped\. /.test(d.title) && d.title.endsWith(RADIO), `tooltip: "${d.title}"`);
      mock.setPtt('N3LO', false);
      await waitFor(async () => { const x = await dot(); return x.cls === 'dot' && x.label === 'TX'; }, 3000, 'the TX dot off').catch(() => null);
      d = await dot();
      check(d.cls === 'dot' && d.label === 'TX', `PTT OFF: "${d.cls}", "${d.label}" (p018 step 2: the TX item, its dot off)`);
    });

    await scenario('audio-dot', 'the modem log\'s "audio output error": the dot grey, "Audio?", its tooltip; run.json removed: RX again', async () => {
      await openPage(N3LO.http, 'VardeFM');
      const dir = path.join(workdir, 'N3LO');
      fs.writeFileSync(path.join(dir, 'run.json'), JSON.stringify({ modem: { pid: process.pid }, station: { mode: 'narrow', txDelay: 0.25 } }));
      try {
      fs.mkdirSync(path.join(dir, 'logs'), { recursive: true });
      fs.writeFileSync(path.join(dir, 'logs', 'modem-20261211-091000.txt'), '14:10:00.100Z VardeFM narrow mode\r\n14:17:50.695Z audio output error: Failed to get current padding: OS Error -2004287484 (FormatMessageW() returned error 317) (os error -2004287484)\r\n');
      await waitFor(async () => (await dot()).cls.includes('stuck'), 5000, 'the grey dot').catch(() => null);
      let d = await dot();
      check(d.cls === 'dot stuck' && d.label === 'Audio?', `audio error: class "${d.cls}", label "${d.label}"`);
      check(d.title === `The modem's sound card may have stopped (audio output error at 06:17:50). ${RADIO}`, `tooltip, local time (14:17:50Z in Los Angeles): "${d.title}"`);
      fs.rmSync(path.join(dir, 'run.json'), { force: true });
      await waitFor(async () => { const x = await dot(); return x.cls === 'dot' && x.label === 'TX'; }, 4000, 'the TX dot off').catch(() => null);
      d = await dot();
      check(d.cls === 'dot' && d.label === 'TX', `run.json removed: "${d.cls}", "${d.label}" (p018 step 2)`);
      } finally { fs.rmSync(path.join(dir, 'run.json'), { force: true }); } // never left behind (review)
    });
    // The level test row as the operator sees it.
    const lt = () => evalIn(`(() => {
      const b = document.getElementById('lv-send');
      const s = document.getElementById('lv-secs');
      const n = document.getElementById('lv-test-note');
      return b && s && n ? { button: b.textContent.trim(), disabled: b.disabled, secs: s.value, secsDisabled: s.disabled,
        options: [...s.options].map((o) => o.textContent.trim()), note: n.hidden ? '' : n.textContent.trim() } : null;
    })()`);
    const openDlg = async () => { await closeDialogs(); await evalIn("document.getElementById('mi-levels').click(), true"); await waitFor(() => $v('#dlg-levels', 'open'), 3000, 'the dialog'); };

    await scenario('ui-send', 'Send level test bursts (30 s): the countdown, Stop, the dropdown disabled; Send again after the end; the dialog closed mid-run stops it', async () => {
      await openPage(N3LO.http, 'VardeFM');
      await evalIn("(localStorage.removeItem('ortoo.levelTestSeconds'), true)");
      await openPage(N3LO.http, 'VardeFM');
      await openDlg();
      let r = await lt();
      check(r && r.button === 'Send level test bursts' && !r.disabled && r.secs === '30' && JSON.stringify(r.options) === '["15 s","30 s","1 min"]',
        `idle: ${JSON.stringify(r)}`);
      await evalIn("document.getElementById('lv-send').click(), true");
      await waitFor(async () => /^Level test: 0:0\d left, \d of 4 sent$/.test((await lt()).note), 3000, 'the countdown').catch(() => null);
      r = await lt();
      check(/^Level test: 0:0\d left, \d of 4 sent$/.test(r.note) && r.button === 'Stop' && !r.disabled && r.secsDisabled, `running: ${JSON.stringify(r)}`);
      const s = await stateOf(N3LO);
      check(s.levelTest && s.levelTest.total === 4, `the server's state.levelTest: ${JSON.stringify(s.levelTest)}`);
      await waitFor(async () => (await lt()).button === 'Send level test bursts', 9000, 'the end').catch(() => null);
      r = await lt();
      check(r.button === 'Send level test bursts' && !r.disabled && !r.secsDisabled && !/left/.test(r.note), `ended: ${JSON.stringify(r)}`);
      // Closed mid-run.
      await evalIn("document.getElementById('lv-send').click(), true");
      await waitFor(async () => !!(await stateOf(N3LO)).levelTest, 3000, 'running').catch(() => null);
      await closeDialogs();
      const at = Date.now();
      const gone = await waitFor(async () => (await stateOf(N3LO)).levelTest === null, 3000, 'stopped').then(() => true, () => false);
      check(gone && Date.now() - at <= 2000, `dialog closed: state.levelTest null after ${Date.now() - at} ms`);
    });

    await scenario('ui-remember', '1 min kept through closing, reopening and reloading; the POST carried 60; a bad stored value shows 30 s', async () => {
      await openPage(N3LO.http, 'VardeFM');
      await openDlg();
      await evalIn("(() => { const s = document.getElementById('lv-secs'); s.value = '60'; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()");
      await openDlg();
      check((await lt()).secs === '60', `reopened: ${(await lt()).secs}`);
      await openPage(N3LO.http, 'VardeFM');
      await openDlg();
      check((await lt()).secs === '60', `page reloaded: ${(await lt()).secs}`);
      await evalIn(`(() => { const f = window.fetch; window.__posts = []; window.fetch = (u, o) => { if (String(u).includes('/api/leveltest')) window.__posts.push(o && o.body); return f(u, o); }; return true; })()`);
      await evalIn("document.getElementById('lv-send').click(), true");
      await sleep(500);
      const posts = await evalIn('window.__posts');
      const p = posts && posts[0] ? JSON.parse(posts[0]) : {};
      check(p.action === 'start' && p.seconds === 60, `the POST: ${JSON.stringify(posts)}`);
      // (review 6) Running: the dropdown shows the running test's length, whatever this browser stored.
      await waitFor(async () => !!(await stateOf(N3LO)).levelTest, 3000, 'running').catch(() => null);
      await evalIn("(localStorage.setItem('ortoo.levelTestSeconds', '15'), openLevels(), true)");
      await sleep(300);
      const rr = await lt();
      check(rr.secs === '60' && rr.secsDisabled && rr.button === 'Stop', `running, 15 s stored: the dropdown shows 1 min (${JSON.stringify(rr)})`);
      await evalIn("document.getElementById('lv-send').click(), true"); // Stop
      await waitFor(async () => (await stateOf(N3LO)).levelTest === null, 3000, 'stopped').catch(() => null);
      await evalIn("(localStorage.setItem('ortoo.levelTestSeconds', '7'), true)");
      await openPage(N3LO.http, 'VardeFM');
      await openDlg();
      check((await lt()).secs === '30', `stored "7": ${(await lt()).secs}`);
      await closeDialogs();
    });

    await scenario('ui-heard', '(0.1.9 part 3, item 2) W6ABC\'s level test: the dialog shows the latest; not in the messages; ONE Comms Monitor line, also recorded while it was hidden', async () => {
      await openPage(N3LO.http, 'VardeFM');
      const shown0 = await evalIn('!!settings.showMonitor');
      await evalIn('(setMonitorShown(false), true)');
      await openDlg();
      const heard = () => evalIn("(() => { const e = document.getElementById('lv-heard'); return e && !e.hidden ? e.textContent : ''; })()");
      check(await heard() === '' || /^Level test from /.test(await heard()), `before: "${await heard()}"`);
      const tabId = 'w6abc-tab';
      await api(W6ABC, 'POST', '/api/levels', { id: tabId, on: true });
      const keep = setInterval(() => { api(W6ABC, 'POST', '/api/levels', { id: tabId, on: true }).catch(() => {}); }, 2000);
      const texts = [];
      try {
        const r = await api(W6ABC, 'POST', '/api/leveltest', { id: tabId, action: 'start', seconds: 15 });
        check(r.status === 200, `W6ABC's level test started (${r.status})`);
        await waitFor(async () => { const t = await heard(); if (t && texts[texts.length - 1] !== t) texts.push(t); return /burst 2 of 2, S\/N \d/.test(t); }, 20000, 'burst 2 of 2 in the dialog').catch(() => null);
      } finally { clearInterval(keep); await api(W6ABC, 'POST', '/api/levels', { id: tabId, on: false }); }
      check(texts.some((t) => /^Level test from W6ABC: burst 1 of 2, S\/N (-|\d+\.\d dB)$/.test(t)) && /^Level test from W6ABC: burst 2 of 2, S\/N \d+\.\d dB$/.test(texts[texts.length - 1] || ''),
        `the dialog showed the latest: ${JSON.stringify(texts)}`);
      // Another kind of line after it (an ordinary Broadcast from W6ABC): the dialog keeps the level test.
      const bc = await api(W6ABC, 'POST', '/api/broadcast', { text: 'net at 1900' });
      await waitFor(async () => (await api(N3LO, 'GET', '/api/monitor')).json.some((l) => /W6ABC: net at 1900/.test(l.text)), 15000, 'the Broadcast in the monitor').catch(() => null);
      await sleep(300);
      check(bc.status === 200 && await heard() === texts[texts.length - 1], `an ordinary Broadcast after it: the dialog still shows the level test ("${await heard()}")`);
      if (process.env.ORTOO_SHOTS_DIR) {
        fs.mkdirSync(process.env.ORTOO_SHOTS_DIR, { recursive: true });
        const r = await evalIn("(() => { const b = document.getElementById('dlg-levels').getBoundingClientRect(); return { x: b.x, y: b.y, w: b.width, h: b.height }; })()");
        const pad = 12;
        const shot = await send('Page.captureScreenshot', { format: 'png', clip: { x: Math.max(0, r.x - pad), y: Math.max(0, r.y - pad), width: r.w + 2 * pad, height: r.h + 2 * pad, scale: 1 } });
        fs.writeFileSync(path.join(process.env.ORTOO_SHOTS_DIR, 'item2-levels-dialog.png'), Buffer.from(shot.data, 'base64'));
      }
      // (N3LO's own level test lines from ui-send stay: only W6ABC's run is looked for.)
      const chat = await evalIn("[...document.querySelectorAll('#chat .line')].map((el) => el.textContent).filter((t) => /W6ABC/.test(t) && /Level test/.test(t))");
      check(chat.length === 0, `nothing about W6ABC's run in the messages (${JSON.stringify(chat.slice(0, 3))})`);
      await closeDialogs();
      await evalIn('(setMonitorShown(true), true)');
      await sleep(400);
      const mon = await evalIn("[...document.querySelectorAll('#mon-list .mon-line')].filter((el) => /W6ABC/.test(el.textContent) && /Level test/.test(el.textContent)).map((el) => ({ kind: el.dataset.kind, text: el.querySelector('.mon-text').textContent, snr: el.querySelector('.mon-snr').textContent, shown: !el.hidden }))");
      check(mon.length === 1 && mon[0].kind === 'BCST' && mon[0].text === texts[texts.length - 1] && mon[0].shown && /^\d+\.\d dB$/.test(mon[0].snr),
        `the Comms Monitor (hidden during the run): ONE line for it, none per burst: ${JSON.stringify(mon)}`);
      if (process.env.ORTOO_SHOTS_DIR) {
        const shot = await send('Page.captureScreenshot', { format: 'png' });
        fs.writeFileSync(path.join(process.env.ORTOO_SHOTS_DIR, 'item2-monitor.png'), Buffer.from(shot.data, 'base64'));
        out(`   screenshots: ${process.env.ORTOO_SHOTS_DIR}\\item2-levels-dialog.png, item2-monitor.png`);
      }
      await openDlg();
      const again = await heard();
      check(again === texts[texts.length - 1], `reopened: the dialog shows it again ("${again}")`);
      await closeDialogs();
      // A page loaded after the run: from GET /api/monitor (loadMonitor).
      await openPage(N3LO.http, 'VardeFM');
      await sleep(600);
      await openDlg();
      const loaded = await heard();
      check(loaded === texts[texts.length - 1], `page reloaded: the dialog shows it ("${loaded}")`);
      const tip = await evalIn("document.getElementById('lv-heard').title");
      check(/^Heard at \d\d:\d\d:\d\d$/.test(tip), `its hover says when it was heard ("${tip}")`);
      await closeDialogs();
      // (review R3) Missed events (a reconnect): GET /api/monitor's newest level test wins, not the one
      // shown before. A second run, with the page's event stream not seeing it: the dialog keeps the
      // first run's line object, then loadMonitor.
      const first = await evalIn('JSON.stringify(lvHeard)');
      await api(W6ABC, 'POST', '/api/levels', { id: tabId, on: true });
      const keep2 = setInterval(() => { api(W6ABC, 'POST', '/api/levels', { id: tabId, on: true }).catch(() => {}); }, 2000);
      try {
        await evalIn('(window.__lvNote = lvHeardNote, lvHeardNote = () => {}, true)');
        const r2 = await api(W6ABC, 'POST', '/api/leveltest', { id: tabId, action: 'start', seconds: 15 });
        check(r2.status === 200, `W6ABC's second level test started (${r2.status})`);
        await waitFor(async () => (await api(N3LO, 'GET', '/api/monitor')).json.filter((l) => l.levelTest && /burst 2 of 2, S\/N \d/.test(l.text)).length >= 2, 20000, 'second run done').catch(() => null);
      } finally { clearInterval(keep2); await api(W6ABC, 'POST', '/api/levels', { id: tabId, on: false }); await evalIn('(lvHeardNote = window.__lvNote, true)'); }
      await evalIn(`(lvHeard = ${first}, lvHeardShow(), true)`);
      await evalIn('loadMonitor().then(() => true)');
      const runs = (await api(N3LO, 'GET', '/api/monitor')).json.filter((l) => l.levelTest);
      const newest = await evalIn('lvHeard && lvHeard.id');
      check(runs.length >= 2 && newest === runs[runs.length - 1].id && newest !== JSON.parse(first).id, `after missed events: the newest run (${newest}; runs ${JSON.stringify(runs.map((l) => l.id))})`);
      // (review R2) A server with no level test line (restarted): the dialog shows none.
      await evalIn("(window.__api = api, api = (p, b) => (p === '/api/monitor' ? Promise.resolve([]) : window.__api(p, b)), true)");
      await evalIn('loadMonitor().then(() => true)');
      await evalIn('(api = window.__api, true)');
      check(await heard() === '', `a monitor list with no level test: nothing shown ("${await heard()}")`);
      await evalIn(`(setMonitorShown(${shown0}), true)`);
    });

    await scenario('ui-refuse', 'linked: both disabled, "Not while linked to W6ABC. Disconnect first."; no KISS: both disabled, "Not available on ..."', async () => {
      await openPage(N3LO.http, 'VardeFM');
      await waitFor(async () => (await stateOf(N3LO)).session === 'idle' && (await stateOf(W6ABC)).session === 'idle', 15000, 'idle');
      await openDlg();
      await api(N3LO, 'POST', '/api/connect', { callsign: 'W6ABC' });
      await waitFor(async () => (await stateOf(N3LO)).session === 'connected', 15000, 'linked');
      await waitFor(async () => (await lt()).disabled, 3000, 'disabled').catch(() => null);
      let r = await lt();
      check(r.disabled && r.secsDisabled && r.button === 'Send level test bursts' && r.note === 'Not while linked to W6ABC. Disconnect first.', `linked: ${JSON.stringify(r)}`);
      await api(N3LO, 'POST', '/api/disconnect', {});
      await waitFor(async () => (await stateOf(N3LO)).session === 'idle', 20000, 'idle');
      await waitFor(async () => !(await lt()).disabled, 3000, 'enabled').catch(() => null);
      check(!(await lt()).disabled, 'idle again: enabled');
      mock.setKiss('N3LO', false);
      try {
        await waitFor(async () => (await lt()).disabled, 5000, 'disabled').catch(() => null);
        r = await lt();
        check(r.disabled && r.secsDisabled && r.note === 'Not available on VardeFM (no KISS port answering at 127.0.0.1:9152)', `no KISS: the server's 409 text (review 3): ${JSON.stringify(r)}`);
      } finally { mock.setKiss('N3LO', true); }
      await waitFor(async () => (await stateOf(N3LO)).kiss === 'online', 20000, 'KISS back').catch(() => null);
      await closeDialogs();
    });
  } catch (err) {
    out(`FAIL setup: ${err.message}`);
    results.push({ name: 'setup', title: err.message, ok: false });
  }

  if (ws) ws.close();
  if (edge) await edge.close();
  for (const st of procs) if (st.proc) st.proc.kill();
  if (mock) mock.stop();
  await sleep(500);
  console.log('');
  for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name.padEnd(12)} ${r.title}`);
  const passed = results.filter((r) => r.ok).length;
  console.log(`\n${passed} passed, ${results.length - passed} failed (of ${results.length})${passed === results.length ? ' - ALL PASS' : ''}`);
  console.log(`logs: ${workdir}`);
  process.exit(passed === results.length ? 0 : 1);
})();
