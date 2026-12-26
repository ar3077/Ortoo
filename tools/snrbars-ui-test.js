// snrbars-ui-test.js - every S/N as 4 signal bars + the number + a word, in the band's
// colour (Ping stage 1; decisions of 2026-12-16, 5-8), in Ortoo's own page (headless Edge,
// no window).
//
//   node tools/snrbars-ui-test.js [workdir]
//
// One Ortoo (HTTP 3356, no modem: scratch ports 9180-9182 only, CDP 9256). The page's own
// functions draw: renderSnr() (the chat bar's I hear them / They hear me, p018 look), renderOnFreq() (both S/N columns, p018 round 2) and
// snrView() (the element both use; the message pane's colours for the Ping line to come).
//
//   statusbar  (p018 look: in the bar above the messages) "I hear them 21.3 dB good", "They hear me
//              14.0 dB fair", "I hear them 5.0 dB poor", "They hear me not known", routed "(N3LO-7)" / "(last hop)"; the frame's colours
//              (--rx / --warn / --tx; for not known its own grey --unknown, stage 3), the same in every scheme,
//              at least 4.5:1 on the status bar
//   heard      On frequency's two columns (p018 round 2): "18.9 dB" (3 bars, "good, 2 min ago" on
//              hover), "19.0 dB" (4), "7.9 dB" (1), "8.0 dB" (2), and "—" (dashed bars) for a
//              column never measured, its tooltip saying why
//   bars       lit bars filled in the text's colour (currentColor), unlit ones outlined
//              and faint, not known: all 4 dashed outlines; the SVG is aria-hidden
//   <scheme>   black, white, nord and custom (mid-grey #7c7c7c): in the message pane the
//              bands take the scheme's own --scr-ok / --scr-warn / --scr-fail (--scr-muted
//              for not known); built-in schemes at least 4.5:1; Custom keeps the colour
//              even where it is low (the word carries the meaning; contrast printed)

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { launchEdge } = require('./edge');

const REPO = path.join(__dirname, '..');
const CDP = 9256;
const HTTP = 3356;
const workdir = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), 'ortoo-snrbars-ui-test-'));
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
const sameColour = (a, b) => rgbOf(a).length === 3 && rgbOf(a).join() === rgbOf(b).join();

// In the page: what one S/N element looks like. el: the .snr-val element.
const INSPECT = `(el) => {
  if (!el) return null;
  const svg = el.querySelector('svg');
  const rects = svg ? [...svg.querySelectorAll('rect')] : [];
  const cs = getComputedStyle(el);
  return {
    cls: el.className.baseVal === undefined ? el.className : el.className.baseVal,
    text: el.textContent.trim(), colour: cs.color,
    hidden: svg ? svg.getAttribute('aria-hidden') : null,
    bars: rects.map((r) => { const s = getComputedStyle(r); return { fill: s.fill, stroke: s.stroke, dash: s.strokeDasharray, opacity: Number(s.opacity) * Number(getComputedStyle(svg).opacity) }; }),
  };
}`;

// lit: how many bars should be filled (0 = not known: all dashed).
function checkBars(where, v, lit) {
  check(v && v.hidden === 'true', `${where}: the bars' SVG is aria-hidden (${v && v.hidden})`);
  check(v && v.bars.length === 4, `${where}: 4 bars (${v && v.bars.length})`);
  if (!v || v.bars.length !== 4) return;
  const filled = v.bars.filter((b) => b.fill !== 'none');
  check(filled.length === lit, `${where}: ${lit} lit (${filled.length})`);
  check(filled.every((b) => sameColour(b.fill, v.colour) && b.opacity === 1), `${where}: lit bars filled in the text's colour ${v.colour}, not faint`);
  const unlit = v.bars.filter((b) => b.fill === 'none');
  check(unlit.every((b) => b.stroke !== 'none' && sameColour(b.stroke, v.colour) && b.opacity < 1),
    `${where}: unlit bars outlined in the text's colour, faint (${unlit.map((b) => b.opacity).join(', ') || 'none'})`);
  if (lit === 0) check(v.bars.every((b) => b.dash && b.dash !== 'none'), `${where}: not known: all 4 dashed (${v.bars.map((b) => b.dash).join(' | ')})`);
  else check(v.bars.every((b) => !b.dash || b.dash === 'none'), `${where}: no dashes when known`);
}

let ortoo; let edge;
(async () => {
  out(`workdir ${workdir}`);
  try {
    const dir = path.join(workdir, 'N3LO');
    fs.mkdirSync(path.join(dir, 'files'), { recursive: true });
    const settingsPath = path.join(dir, 'settings.json');
    fs.writeFileSync(settingsPath, JSON.stringify({
      callsign: 'N3LO', varaHost: '127.0.0.1', varaCmdPort: 9180, varaDataPort: 9181,
      httpPort: HTTP, listen: true, modem: 'auto', saveLog: false, downloadDir: path.join(dir, 'files'),
      kissHost: '127.0.0.1', kissPort: 9182,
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
    await waitFor(() => evalIn("typeof renderSnr === 'function' && typeof renderOnFreq === 'function' && !!ui.screen"), 20000, 'page');
    await sleep(1500); // the page's own first state, settings and heard events

    const frameVar = (v) => evalIn(`getComputedStyle(document.documentElement).getPropertyValue(${JSON.stringify(v)}).trim()`);
    const frame = { good: await frameVar('--rx'), fair: await frameVar('--warn'), poor: await frameVar('--tx'), none: await frameVar('--unknown') };
    out(`frame colours: ${JSON.stringify(frame)}`);
    const hasView = await evalIn("typeof snrView === 'function'");

    // The status bar for one scheme: [rx, tx, route] -> both elements.
    const statusbar = (theme, rx, tx, route) => evalIn(`(() => {
      const insp = ${INSPECT};
      settings.colorTheme = ${JSON.stringify(theme)};
      if (${JSON.stringify(theme)} === 'custom') { settings.customBg = '#7c7c7c'; settings.customText = '#000000'; }
      applyDisplay();
      state = { ...state, peer: 'K1ABC', route: ${JSON.stringify(route)}, snr: { rx: ${JSON.stringify(rx)}, tx: ${JSON.stringify(tx)}, txAt: new Date().toISOString() } };
      renderSnr(true);
      // (p018 look) S/N in the bar above the messages; its darkest look is while linked (tinted)
      const bg = 'rgb(18, 42, 46)';
      return { bg, rx: { all: $('snr-rx').textContent.trim(), v: insp($('snr-rx').querySelector('.snr-val')) },
        tx: { all: $('snr-tx').textContent.trim(), v: insp($('snr-tx').querySelector('.snr-val')) } };
    })()`);

    await scenario('statusbar', 'I hear them / They hear me (the bar above the messages, p018 look): bars + number + word in the frame\'s colours, the same in every scheme', async () => {
      for (const theme of ['black', 'white', 'nord', 'custom']) {
        const a = await statusbar(theme, 21.3, 14.0, []);
        check(a.rx.all === 'I hear them 21.3 dB good', `${theme}: "${a.rx.all}" = "I hear them 21.3 dB good"`);
        check(a.tx.all === 'They hear me 14.0 dB fair', `${theme}: "${a.tx.all}" = "They hear me 14.0 dB fair"`);
        check(a.rx.v && sameColour(a.rx.v.colour, frame.good), `${theme}: RX good in --rx ${frame.good} (${a.rx.v && a.rx.v.colour})`);
        check(a.tx.v && sameColour(a.tx.v.colour, frame.fair), `${theme}: TX fair in --warn ${frame.fair} (${a.tx.v && a.tx.v.colour})`);
        if (theme === 'black') {
          checkBars('RX 21.3', a.rx.v, 4);
          checkBars('TX 14.0', a.tx.v, 2);
          for (const [band, v] of [['good', a.rx.v], ['fair', a.tx.v]]) {
            const c = v ? contrast(v.colour, a.bg) : 0;
            check(c >= 4.5, `status bar ${band} on ${a.bg}: ${c.toFixed(2)}:1 >= 4.5`);
          }
        }
        const b = await statusbar(theme, 5.0, null, []);
        check(b.rx.all === 'I hear them 5.0 dB poor' && b.rx.v && sameColour(b.rx.v.colour, frame.poor), `${theme}: "${b.rx.all}" in --tx ${frame.poor} (${b.rx.v && b.rx.v.colour})`);
        check(b.tx.all === 'They hear me not known' && b.tx.v && sameColour(b.tx.v.colour, frame.none), `${theme}: "${b.tx.all}" in --unknown ${frame.none} (${b.tx.v && b.tx.v.colour})`);
        if (theme === 'black') {
          checkBars('RX 5.0', b.rx.v, 1);
          checkBars('TX not known', b.tx.v, 0);
          const c = b.rx.v ? contrast(b.rx.v.colour, b.bg) : 0;
          check(c >= 4.5, `status bar poor on ${b.bg}: ${c.toFixed(2)}:1 >= 4.5`);
          if (b.tx.v) out(`   (info) status bar not known (--unknown) on ${b.bg}: ${contrast(b.tx.v.colour, b.bg).toFixed(2)}:1`);
          // (review 1) rounded as the server rounds: 15.95 shows "16.0", good.
          const e = await statusbar(theme, 15.95, 7.95, []);
          check(e.rx.all === 'I hear them 16.0 dB good' && e.tx.all === 'They hear me 8.0 dB fair', `15.95 / 7.95: "${e.rx.all}" / "${e.tx.all}" = "I hear them 16.0 dB good" / "They hear me 8.0 dB fair"`);
        }
      }
      const r = await statusbar('black', 18.9, 19.0, ['N3LO-7']);
      check(r.rx.all === 'I hear them 18.9 dB good (N3LO-7)' && r.tx.all === 'They hear me 19.0 dB good (last hop)', `routed: "${r.rx.all}" / "${r.tx.all}"`);
      checkBars('routed RX 18.9', r.rx.v, 3);
      checkBars('routed TX 19.0', r.tx.v, 4);
    });

    await scenario('heard', '(p018 round 2: On frequency) both S/N columns: bars + number, the word and "n min ago" on hover; "—" where never measured', async () => {
      // (headless Edge opens at 800x600, where On frequency folds away so the chat keeps 6 lines)
      await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
      await new Promise((r) => setTimeout(r, 400)); // the page's layout follows the new size
      const h = await evalIn(`(() => {
        const insp = ${INSPECT};
        settings.colorTheme = 'black'; applyDisplay();
        const now = Date.now();
        const at = new Date(now - 125000).toISOString();
        heard = [
          { callsign: 'K1ABC', firstHeard: at, lastHeard: at, count: 2, lastInfo: '', path: [], snr: { db: 18.9, at, kind: 'session', repeatedFrom: null }, theyHearMe: { db: 7.9, at } },
          { callsign: 'W6ABC', firstHeard: at, lastHeard: at, count: 1, lastInfo: '', path: [], snr: { db: 19.0, at, kind: 'broadcast', repeatedFrom: null }, theyHearMe: { db: 8.0, at } },
          { callsign: 'K6DEF', firstHeard: at, lastHeard: at, count: 1, lastInfo: '', path: [], snr: { db: 15.9, at, kind: 'broadcast', repeatedFrom: null }, theyHearMe: null },
          { callsign: 'W6DEF', firstHeard: at, lastHeard: at, count: 0, lastInfo: '', path: [], snr: null, theyHearMe: { db: 16.0, at } },
        ];
        renderOnFreq();
        return [...$('of-body').querySelectorAll('tr')].filter((tr) => tr.offsetParent !== null).map((tr) => [...tr.querySelectorAll('td.snr')].map((td) => ({ all: td.innerText.trim(), title: td.title, v: insp(td.querySelector('.snr-val')) })));
      })()`);
      const want = [
        [['18.9 dB', 3, 'good'], ['7.9 dB', 1, 'poor']],
        [['19.0 dB', 4, 'good'], ['8.0 dB', 2, 'fair']],
        [['15.9 dB', 2, 'fair'], ['—', 0, 'none']],
        [['—', 0, 'none'], ['16.0 dB', 3, 'good']],
      ];
      check(h.length === 4 && h.every((row) => row.length === 2), `4 rows, 2 S/N cells each (${h.map((r) => r.length).join(',')})`);
      // (review 6) a column never measured says why in its tooltip.
      const t1 = 'K6DEF has not reported how well it hears you (only Ortoo stations report it, during a session)';
      const t2 = 'No S/N reading of W6DEF yet';
      check(h[2] && h[2][1] && h[2][1].title === t1, `row 3 They hear me, not known: tooltip "${t1}" (got ${JSON.stringify(h[2] && h[2][1] && h[2][1].title)})`);
      check(h[3] && h[3][0] && h[3][0].title === t2, `row 4 I hear them, not known: tooltip "${t2}" (got ${JSON.stringify(h[3] && h[3][0] && h[3][0].title)})`);
      for (const [i, row] of want.entries()) {
        for (const [j, [text, lit, band]] of row.entries()) {
          const c = h[i] && h[i][j];
          const where = `row ${i + 1} ${j ? 'They hear me' : 'I hear them'}`;
          check(c && c.all === text, `${where}: "${c && c.all}" = "${text}"`);
          check(c && c.v && sameColour(c.v.colour, frame[band]), `${where}: ${band} colour ${frame[band]} (${c && c.v && c.v.colour})`);
          if (c && c.v) checkBars(where, c.v, lit);
          if (lit) check(c && c.title.startsWith(`${band}, 2 min ago`), `${where}: the word and how long ago on hover ("${c && c.title}")`);
        }
      }
    });

    for (const theme of ['black', 'white', 'nord', 'custom']) {
      await scenario(theme, `the message pane's own colours in ${theme}${theme === 'custom' ? ' (#7c7c7c on #000000 text)' : ''}`, async () => {
        check(hasView, 'the page has snrView()');
        if (!hasView) return;
        const p = await evalIn(`(() => {
          const insp = ${INSPECT};
          settings.colorTheme = ${JSON.stringify(theme)};
          if (${JSON.stringify(theme)} === 'custom') { settings.customBg = '#7c7c7c'; settings.customText = '#000000'; }
          applyDisplay();
          ui.screen.textContent = '';
          const line = document.createElement('div');
          line.className = 'line sys';
          const vals = [21.3, 14.0, 5.0, null];
          for (const v of vals) { line.append(snrView(v), ' '); }
          const m = document.createElement('span');
          m.style.color = 'var(--scr-muted)';
          line.append(m);
          ui.screen.append(line);
          const cs = getComputedStyle(ui.screen);
          const tone = (n) => cs.getPropertyValue(n).trim();
          return { bg: cs.backgroundColor, ok: tone('--scr-ok'), warn: tone('--scr-warn'), fail: tone('--scr-fail'), muted: getComputedStyle(m).color, lineColour: getComputedStyle(line).color,
            vals: [...line.querySelectorAll('.snr-val')].map(insp) };
        })()`);
        const [good, fair, poor, none] = p.vals;
        const rows = [['21.3 dB good', good, p.ok, '--scr-ok', 4], ['14.0 dB fair', fair, p.warn, '--scr-warn', 2], ['5.0 dB poor', poor, p.fail, '--scr-fail', 1]];
        for (const [text, v, tone, name, lit] of rows) {
          check(v && v.text === text, `"${v && v.text}" = "${text}"`);
          check(v && sameColour(v.colour, tone), `${text}: ${name} ${tone} (${v && v.colour})`);
          const c = v ? contrast(v.colour, p.bg) : 0;
          if (theme === 'custom') out(`   (info) ${text}: Custom keeps the colour, ${c.toFixed(2)}:1 on ${p.bg} (the word carries the meaning)`);
          else check(c >= 4.5, `${text}: ${c.toFixed(2)}:1 on ${p.bg} >= 4.5`);
          checkBars(`${theme} ${text}`, v, lit);
        }
        check(none && none.text === 'not known', `"${none && none.text}" = "not known"`);
        check(none && sameColour(none.colour, p.muted) && !sameColour(none.colour, p.ok) && !sameColour(none.colour, p.warn) && !sameColour(none.colour, p.fail) && !sameColour(none.colour, p.lineColour),
          `not known: --scr-muted ${p.muted}, none of the band colours nor the line's ${p.lineColour} (${none && none.colour})`);
        checkBars(`${theme} not known`, none, 0);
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
