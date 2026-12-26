// connected-ui-test.js — link-up lines in the message display, in Ortoo's own
// page (headless Edge), for every colour scheme.
//
//   node tools/connected-ui-test.js [workdir]
//
// One Ortoo (HTTP 3351, no modem: scratch ports only, CDP 9251); the lines are
// the server's own texts (server.js onConnected), drawn by the
// page's appendLine(). For each scheme in THEMES:
//
//   scheme    has its own OK colour (the "✓ Delivered" one), at least 4.5:1
//             against its background
//   word      "Connected" in "Connected to X …" and "Link established" in
//             "Incoming connection from X. Link established" are in that colour;
//             the rest of the line keeps the line's colour; the text is unchanged
//   others    "Disconnected …" and the modem/KISS "Connected to …" lines: no
//             OK colour anywhere

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { launchEdge } = require('./edge');

const REPO = path.join(__dirname, '..');
const CDP = 9251;
const HTTP = 3351;
const workdir = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), 'ortoo-connected-ui-test-'));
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

// WCAG contrast of two colours given as "rgb(r, g, b)" or "#rrggbb".
function rgbOf(c) {
  if (c.startsWith('#')) return [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16));
  return c.match(/\d+(\.\d+)?/g).slice(0, 3).map(Number);
}
function lum(c) {
  const [r, g, b] = rgbOf(c).map((v) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
const contrast = (a, b) => { const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x); return (hi + 0.05) / (lo + 0.05); };
const sameColour = (a, b) => rgbOf(a).join() === rgbOf(b).join();

// The server's texts (server.js onConnected) and the word that turns OK.
const LINKS = [
  ['Connected to K1ABC (NARROW)', 'Connected'],
  ['Connected to K1ABC', 'Connected'],
  ['Connected to K1ABC via W6ABC (WIDE)', 'Connected'],          // a path named on CONNECTED
  ['Connected to K1ABC-7 via W6ABC K3MID', 'Connected'],
  ['Connected to K1ABC via W6ABC, K3MID (NARROW)', 'Connected'], // VardeFM routed
  ['Incoming connection from K1ABC. Link established', 'Link established'],
  ['Incoming connection from K1ABC via W6ABC K3MID. Link established', 'Link established'],
];
const OTHERS = [
  'Disconnected from K1ABC',
  'Disconnected',
  'Connected to VardeFM at 127.0.0.1:8300',
  'VardeFM KISS port 127.0.0.1:8100 connected: CQ and unconnected Broadcast available',
  'Connected to 127.0.0.1:8300, but nothing answered MYCALL after 10 s. Check the modem.',
];

// Draws the lines with this scheme; per line its text and its runs of colour.
const drawn = (theme) => evalIn(`(() => {
  settings.colorTheme = ${JSON.stringify(theme)};
  applyDisplay();
  ui.screen.textContent = '';
  const texts = ${JSON.stringify([...LINKS.map((l) => l[0]), ...OTHERS])};
  let n = 900000;
  appendLine({ id: ++n, ts: Date.now(), kind: 'sys', text: '✓ Delivered to K1ABC: a.txt', tone: 'ok' });
  const ok = getComputedStyle(ui.screen.lastElementChild).color;
  const lines = texts.map((text) => {
    appendLine({ id: ++n, ts: Date.now(), kind: 'sys', text });
    const el = ui.screen.lastElementChild;
    const runs = [];
    const walk = (node) => {
      for (const c of node.childNodes) {
        if (c.nodeType === 3) {
          if (!c.textContent) continue;
          const colour = getComputedStyle(c.parentElement).color;
          const last = runs[runs.length - 1];
          if (last && last.colour === colour) last.text += c.textContent; else runs.push({ text: c.textContent, colour });
        } else if (!(c.classList && c.classList.contains('ts'))) walk(c);
      }
    };
    walk(el);
    return { text, shown: el.textContent.replace(/^(?:\\[[^\\]]*\\]|\\d\\d:\\d\\d) /, ''), lineColour: getComputedStyle(el).color, runs };
  });
  const t = THEMES.find((x) => x.id === ${JSON.stringify(theme)});
  return { ok, lines, themeOk: t.ok || null, bg: t.bg, text: t.text };
})()`);

let ortoo; let edge;
(async () => {
  out(`workdir ${workdir}`);
  try {
    const dir = path.join(workdir, 'N3LO');
    fs.mkdirSync(path.join(dir, 'files'), { recursive: true });
    const settingsPath = path.join(dir, 'settings.json');
    fs.writeFileSync(settingsPath, JSON.stringify({
      callsign: 'N3LO', varaHost: '127.0.0.1', varaCmdPort: 9190, varaDataPort: 9191,
      httpPort: HTTP, listen: true, modem: 'auto', saveLog: false, downloadDir: path.join(dir, 'files'),
      kissHost: '127.0.0.1', kissPort: 9192,
    }, null, 2));
    const o = fs.openSync(path.join(dir, 'server.out'), 'a');
    ortoo = spawn(process.execPath, [path.join(REPO, 'server.js')], { env: { ...process.env, ORTOO_SETTINGS: settingsPath, PORT: String(HTTP) }, stdio: ['ignore', o, o], windowsHide: true });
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
    await waitFor(async () => (await fetch(`http://127.0.0.1:${HTTP}/api/state`)).ok, 20000, 'Ortoo');
    await send('Page.navigate', { url: `http://127.0.0.1:${HTTP}/` });
    await waitFor(() => evalIn("typeof appendLine === 'function' && typeof THEMES !== 'undefined' && !!ui.screen"), 20000, 'page');
    await sleep(1500); // the page's own first log lines and settings echo

    const themes = await evalIn('THEMES.map((t) => t.id)');
    for (const theme of themes) {
      await scenario(theme, `link-up lines in ${theme}`, async () => {
        const d = await drawn(theme);
        check(d.themeOk, `${theme} defines its OK colour (${d.themeOk})`);
        if (d.themeOk) {
          check(sameColour(d.ok, d.themeOk), `"✓ Delivered" uses it (${d.ok})`);
          const c = contrast(d.themeOk, d.bg);
          check(c >= 4.5, `OK colour on ${d.bg}: ${c.toFixed(2)}:1 >= 4.5`);
        }
        for (const [i, [text, word]] of LINKS.entries()) {
          const l = d.lines[i];
          const green = l.runs.filter((r) => sameColour(r.colour, d.ok));
          const rest = l.runs.filter((r) => !sameColour(r.colour, d.ok));
          check(l.shown === `*** ${text}`, `"${text}": text unchanged`);
          if (theme === 'ortoo') {
            // (p018 look) the Ortoo scheme, as the approved mockup: the whole link-up line in the OK colour
            check(green.length === 1 && green[0].text === `*** ${text}` && rest.length === 0, `"${text}": Ortoo: the whole line in OK colour (got ${JSON.stringify(l.runs)})`);
            continue;
          }
          check(green.length === 1 && green[0].text === word, `"${text}": only "${word}" in OK colour (got ${JSON.stringify(green.map((r) => r.text))})`);
          check(rest.length > 0 && rest.every((r) => sameColour(r.colour, l.lineColour) && !sameColour(r.colour, d.ok)),
            `"${text}": the rest in the line's colour ${l.lineColour}`);
        }
        for (const [j, text] of OTHERS.entries()) {
          const l = d.lines[LINKS.length + j];
          check(l.shown === `*** ${text}` && l.runs.length === 1 && !sameColour(l.runs[0].colour, d.ok), `"${text}": untouched`);
        }
      });
    }
  } catch (err) {
    out(`setup failed: ${err.stack || err.message}`);
    results.push({ name: 'setup', title: err.message, ok: false });
  } finally {
    try { ws && ws.close(); } catch { /* closed */ }
    if (edge) { const { left } = await edge.close(); if (left.length) out(`Edge processes still running: ${left.join(', ')}`); }
    if (ortoo) ortoo.kill();
  }
  out('=== summary');
  for (const r of results) out(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}: ${r.title}`);
  const failed = results.filter((r) => !r.ok).length;
  out(failed ? `${failed} of ${results.length} FAILED` : `all ${results.length} passed`);
  process.exit(failed ? 1 : 0);
})();
