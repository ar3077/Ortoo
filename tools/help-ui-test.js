// help-ui-test.js — the Help menu at the right end of the top bar, About Ortoo,
// and the Quick Start / Full Guide served by Ortoo itself (headless Edge).
//
//   node tools/help-ui-test.js [workdir] [--only name,name]
//
// One Ortoo at a time on HTTP 3371 (CDP 9281). The fake VardeFM listens on 7890 / 7891
// only in about-dev (KISS 7892 has no listener). Scratch ports, settings and copies only:
// your settings.json is never touched. Layouts (server.js run from):
//   dev        this checkout (its .git: commit = git rev-parse HEAD)
//   installed  <w>\inst\app\ (a copy of the app files) with <w>\inst\version.txt,
//              README.txt and QUICK-START.txt (marker text), as {app} of the installer
//   copies     <w>\<name>\ortoo\ (a copy, no .git) for the docs and .git cases below
//
// Layout (p018 step 2): the top bar (.menubar.topbar) has "Ortoo" + version, Settings, the Help menu (div.menu
// with #m-help) right after Settings, the clock, the call (#mycall) and the Stop Ortoo button (#m-stop-ortoo, p014 g)
// last; Stop stays at the right end with the call hidden too. The call keeps its own width (its "Your call sign" tooltip
// only over the call, not the empty bar), and the Help wrapper is not a flex column (it must not share the
// Help dialog's .help class). CSS that does it: a .spacer (flex: 1 1 auto) between Help and the clock takes the free
// space, so Help stays put with or without the call. The menu bar and the dropdowns use the
// chrome colours, which no scheme changes: the scheme loop guards against that changing.
// The guide items follow /api/about (greyed when the file is missing): the checks wait for it.
// Copy calls navigator.clipboard.writeText at click time (the test records it; your clipboard is never
// used); document.execCommand('copy') is recorded too and must not be used.
//
// About Ortoo... shows a table (th = label, td = value), Copy puts "<label>: <value>"
// lines on the clipboard:
// It empties its values when it opens and fills them from a fresh /api/about.
//   Ortoo           <version> (commit <12 hex>[, dev])   "commit unknown" with no commit
//   Modem           the modem's VERSION reply ("VardeFM 0.3.2-ortoo.9") | "not connected"
//                   | "not connected (installed: VardeFM <v>)" (installed: from version.txt)
//   Node            process.version
//   Data folder     the folder of ORTOO_SETTINGS
//   Program folder  installed: the folder above app\; else the folder of server.js
//   Windows         os.release() + ' ' + process.arch
//
//   menu          Help is a menu (button #m-help, #help-menu) after the own call, at the right
//                 end; items About Ortoo... / Check for updates... (update stage 1) / Quick Start /
//                 Full Guide / Help topics... /
//                 Report a problem, two separators; click, ArrowDown, Escape, click outside as
//                 the Settings menu; opening one closes the other; Quick Start, Full Guide and
//                 Report a problem open a new tab (window.open(url, '_blank', 'noopener')); at
//                 900 px one row and the open dropdown inside the window; readable in every scheme;
//                 (p014 g) #m-stop-ortoo "Stop Ortoo" between the call and Help, Help right after it (the
//                 extra CSS rule), also with the call hidden; its text --warn and readable in every
//                 scheme, Custom too
//   about-dev     this checkout: version, commit (dev), Node, data and program folders, Windows;
//                 modem "not connected", then the fake modem's VERSION reply
//   about-copy    Copy: exactly the table's lines; the button says "Copied"
//   installed     About from version.txt; the two guides served byte for byte as
//                 text/plain; charset=utf-8, nosniff, no-store
//   dev-docs      a copy with docs\: docs\QUICK-START.md / HOW-TO-START-UP.md, never the decoy
//                 README.txt / QUICK-START.txt one folder up (no version.txt there); also with a
//                 version.txt up there but the folder not named app
//   no-docs       no docs\, no version.txt (the USB-stick bundle): both items greyed with
//                 "The Quick Start / Full Guide is not in this copy of Ortoo.", both routes 404
//                 with that text; commit unknown; also a folder named app without version.txt
//   git-heads     commit read from .git without git: a branch in packed-refs, a detached HEAD,
//                 a worktree's ".git" file (gitdir + commondir)
//   topics        Help topics... opens the Help dialog; old wording gone ("must be running",
//                 "in a build with one", VARA anywhere, also at the start of an entry (but in the
//                 Recording level entry, where VARA FM is the program sharing the radio), "0.3.2-ortoo.2", "Plug the Digirig"); there: Station Setup,
//                 Deliveries, the guides, "Leave the modem and KISS ports as they are", "the radio
//                 interface (Digirig, SignaLink, AIOC)"; (forms ship 5) a Forms entry naming each forms.json
//                 form, "LAXNORTHEAST forms", "by Oliver K6OLI", MIT, his repo's link in a new tab
//                 (target _blank, rel noopener); Check-In / Check-Out only as his form's name; (0.1.10 A)
//                 the DYFI sentence (Ortoo does not report to USGS); (2h 0b) CQ: with no link a
//                 small box first, Via 1 / Via 2 shared with Broadcast's; Broadcast: "CQ shows and
//                 uses the same Vias: change or clear them in either."
//   routes        /help/* : GET only, fixed paths (/help/guide/x, /help/../server.js: no file)

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn, execFileSync } = require('child_process');
const { launchEdge } = require('./edge');
const { fakeVarde } = require('./fake-modems');

const REPO = path.join(__dirname, '..');
const CDP = 9281;
const HTTP = 3371;
const MODEM = 7890;
const DEAD_KISS = 7892;
const args = process.argv.slice(2);
const onlyAt = args.indexOf('--only');
const only = onlyAt >= 0 ? String(args[onlyAt + 1] || '').split(',').filter(Boolean) : null;
const positional = args.filter((a, i) => !(onlyAt >= 0 && (i === onlyAt || i === onlyAt + 1)));
const workdir = path.resolve(positional[0] || fs.mkdtempSync(path.join(os.tmpdir(), 'ortoo-help-ui-test-')));
fs.mkdirSync(workdir, { recursive: true });
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
const t0 = Date.now();
const out = (...p) => console.log(`[${String(((Date.now() - t0) / 1000).toFixed(1)).padStart(5)} s]`, ...p);

const PKG = JSON.parse(fs.readFileSync(path.join(REPO, 'package.json'), 'utf8'));
const REPORT_URL = 'https://github.com/ar3077/Ortoo/issues'; // (2h 2 follow-up) capital O, as every link users see
const WINDOWS = `${os.release()} ${process.arch}`;
const NO_QS = 'The Quick Start is not in this copy of Ortoo.';
const NO_GUIDE = 'The Full Guide is not in this copy of Ortoo.';
const APP_FILES = ['server.js', 'console-writer.js', 'deliveries.js', 'form-loader.js', 'relay-store.js',
  'package.json', 'settings.default.json', 'LICENSE', 'public', 'forms'];

const results = [];
let checks;
const check = (ok, what) => { checks.push({ ok: !!ok, what }); out(`   ${ok ? 'ok  ' : 'FAIL'} ${what}`); return !!ok; };
async function scenario(name, title, fn) {
  if (only && !only.includes(name)) return;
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
const becomes = (fn, ms) => waitFor(fn, ms, '').then(() => true, () => false);

// ------------------------------------------------------------------ Edge --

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
  if (c.startsWith('#')) return [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16));
  return c.match(/\d+(\.\d+)?/g).slice(0, 3).map(Number);
}
function lum(c) {
  const [r, g, b] = rgbOf(c).map((v) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
const contrast = (a, b) => { const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x); return (hi + 0.05) / (lo + 0.05); };

// ---------------------------------------------------------------- layouts --

function copyApp(to) {
  fs.mkdirSync(to, { recursive: true });
  for (const f of APP_FILES) fs.cpSync(path.join(REPO, f), path.join(to, f), { recursive: true });
  return to;
}
function writeFile(p, text) { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text); return p; }

let ortoo = null;
let dataDir = null;
async function startOrtoo(serverDir, name, { callsign = 'N3LO' } = {}) {
  await stopOrtoo();
  dataDir = path.join(workdir, `data-${name}`);
  fs.mkdirSync(path.join(dataDir, 'files'), { recursive: true });
  const settingsPath = path.join(dataDir, 'settings.json');
  fs.writeFileSync(settingsPath, JSON.stringify({
    callsign, varaHost: '127.0.0.1', varaCmdPort: MODEM, varaDataPort: MODEM + 1,
    httpPort: HTTP, listen: true, modem: 'auto', saveLog: false, downloadDir: path.join(dataDir, 'files'),
    kissHost: '127.0.0.1', kissPort: DEAD_KISS,
  }, null, 2));
  const o = fs.openSync(path.join(dataDir, 'server.out'), 'a');
  ortoo = spawn(process.execPath, [path.join(serverDir, 'server.js')], { env: { ...process.env, ORTOO_SETTINGS: settingsPath, PORT: String(HTTP) }, stdio: ['ignore', o, o], windowsHide: true });
  fs.closeSync(o);
  await waitFor(async () => (await fetch(`http://127.0.0.1:${HTTP}/api/state`)).ok, 20000, `Ortoo (${name})`);
  await send('Page.navigate', { url: `http://127.0.0.1:${HTTP}/` });
  await waitFor(() => evalIn("typeof renderState === 'function' && serverUp === true && !!settings.callsign"), 20000, 'page');
  // window.open and the clipboard are recorded, not used: no tab opens, your clipboard is left alone.
  await evalIn(`(() => {
    window.__opened = [];
    window.open = (...a) => { window.__opened.push(a); return null; };
    window.__copied = [];
    if (navigator.clipboard) navigator.clipboard.writeText = async (t) => { window.__copied.push(t); };
    window.__execCommand = [];
    document.execCommand = (...a) => { window.__execCommand.push(a[0]); return false; };
    return true;
  })()`);
  return dataDir;
}
async function stopOrtoo() {
  if (!ortoo) return;
  const p = ortoo;
  ortoo = null;
  if (p.exitCode !== null || p.signalCode !== null) return;
  const gone = new Promise((r) => p.once('exit', r));
  p.kill();
  await gone;
}

// GET (or another method) with the path exactly as given (no URL normalising).
function raw(method, p) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: HTTP, path: p, method }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on('error', reject);
    req.end();
  });
}

// ------------------------------------------------------------- the page --

const has = (sel) => evalIn(`!!document.querySelector(${JSON.stringify(sel)})`);
const click = (sel) => evalIn(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return false; el.click(); return true; })()`);
const key = (sel, k) => evalIn(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return false; el.dispatchEvent(new KeyboardEvent('keydown', { key: ${JSON.stringify(k)}, bubbles: true, cancelable: true })); return true; })()`);
const menuOpen = () => evalIn("(() => { const m = document.getElementById('help-menu'); return !!m && !m.hidden; })()");
const itemLabel = "(b) => ((b.querySelector('.label') || b).textContent || '').trim()";

// About Ortoo...: open it from the menu, read its rows { label: value }.
async function about() {
  if (!await has('#mi-about')) throw new Error('no About Ortoo... item (#mi-about)');
  await click('#m-help');
  await click('#mi-about');
  await waitFor(() => evalIn("!!document.getElementById('dlg-about') && document.getElementById('dlg-about').open"), 3000, 'the About dialog');
  // The values come from /api/about: wait until the Ortoo row is filled in.
  await waitFor(() => evalIn("[...document.querySelectorAll('#dlg-about tr')].some((r) => r.querySelector('th') && r.querySelector('th').textContent.trim() === 'Ortoo' && r.querySelector('td').textContent.trim())"), 3000, 'the About values');
  return evalIn(`(() => {
    const o = {};
    for (const r of document.querySelectorAll('#dlg-about tr')) {
      const th = r.querySelector('th'); const td = r.querySelector('td');
      if (th && td) o[th.textContent.trim()] = td.textContent.trim();
    }
    return o;
  })()`);
}
const closeAbout = () => evalIn("(() => { const d = document.getElementById('dlg-about'); if (d && d.open) d.close(); return true; })()");

function checkRows(rows, want, what) {
  for (const [k, v] of Object.entries(want)) {
    check(rows[k] === v, `${what}: ${k} "${rows[k]}"${rows[k] === v ? '' : ` (wanted "${v}")`}`);
  }
}

// The two guide items: greyed or not, with their titles.
const guideItems = () => evalIn(`(() => ['mi-quickstart', 'mi-guide'].map((i) => { const b = document.getElementById(i); return b ? { disabled: b.disabled, title: b.title } : null; }))()`);

function gitHead() { return execFileSync('git', ['-C', REPO, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(); }

// ------------------------------------------------------------- scenarios --

let edge;
(async () => {
  out(`workdir ${workdir}`);
  try {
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

    // The installed layout and the copies, made once.
    const inst = path.join(workdir, 'inst');
    copyApp(path.join(inst, 'app'));
    const instHash = 'abcdef1234567890abcdef1234567890abcdef12';
    writeFile(path.join(inst, 'version.txt'), `Ortoo 0.1.0-dev+abcdef123456.t1 (${instHash}), VardeFM 0.3.2-ortoo.6, Node 24.23.0, built 2026-12-05T00:00:00Z\r\n`);
    writeFile(path.join(inst, 'README.txt'), 'ORTOO - HOW TO INSTALL AND START UP\r\ninstalled guide marker\r\n');
    writeFile(path.join(inst, 'QUICK-START.txt'), 'ORTOO QUICK START\r\ninstalled quick start marker\r\n');

    await scenario('menu', '(p018 step 2) Help is a menu right after Settings; the call and Stop Ortoo at the right end', async () => {
      await startOrtoo(REPO, 'menu');
      const s = await evalIn(`(() => {
        const bar = document.querySelector('.menubar');
        const kids = [...bar.children].filter((k) => k.offsetParent !== null);
        const last = kids[kids.length - 1];
        const help = document.getElementById('m-help');
        const menu = document.getElementById('help-menu');
        const hi = kids.findIndex((k) => !!help && k.contains(help));
        return {
          helpAfterSettings: hi > 0 && kids[hi].classList.contains('menu') && kids[hi - 1].contains(document.getElementById('m-settings')),
          lastIsStop: !!last && last.id === 'm-stop-ortoo',
          stopLabel: (document.getElementById('m-stop-ortoo') || {}).textContent,
          beforeIsCall: kids.length > 1 && kids[kids.length - 2].id === 'mycall',
          popup: help ? help.getAttribute('aria-haspopup') : null,
          role: menu ? menu.getAttribute('role') : null,
          items: menu ? [...menu.querySelectorAll(':scope > button')].map(${itemLabel}) : [],
          ids: menu ? [...menu.querySelectorAll(':scope > button')].map((b) => b.id) : [],
          seps: menu ? menu.querySelectorAll(':scope > hr').length : 0,
          hidden: menu ? menu.hidden : null,
        };
      })()`);
      check(s.helpAfterSettings, 'the Help menu (div.menu with #m-help) right after Settings (p018 step 2)');
      check(s.lastIsStop && s.stopLabel === 'Stop Ortoo', `the Stop Ortoo button (#m-stop-ortoo, "${s.stopLabel}") last (p014 g, p018 step 2)`);
      check(s.beforeIsCall, 'the own call (#mycall) just before it');
      // (p014 g) with the call hidden (no call sign yet): Stop still at the right end; Help where it was.
      const nh = await evalIn(`(() => {
        const c = document.getElementById('mycall'); const was = c.hidden;
        const h0 = document.getElementById('m-help').getBoundingClientRect().left;
        c.hidden = true;
        const bar = document.querySelector('.menubar').getBoundingClientRect();
        const st = document.getElementById('m-stop-ortoo').getBoundingClientRect();
        const h = document.getElementById('m-help').getBoundingClientRect().left;
        c.hidden = was;
        return { barR: bar.right, stopR: st.right, helpMoved: h - h0 };
      })()`);
      check(nh.stopR > nh.barR - 24 && // (p018 look) inside the bar's 20 px margin
         nh.helpMoved === 0,
        `call hidden: Stop at the right end, Help in its place (${JSON.stringify(nh)}) (p014 g, p018 step 2)`);
      check(s.popup === 'menu' && s.role === 'menu', `#m-help aria-haspopup "${s.popup}", #help-menu role "${s.role}"`);
      check(JSON.stringify(s.items) === JSON.stringify(['About Ortoo...', 'Check for updates...', 'Quick Start', 'Full Guide', 'Help topics...', 'Report a problem']), `items: ${s.items.join(' | ')}`);
      check(JSON.stringify(s.ids) === JSON.stringify(['mi-about', 'mi-update', 'mi-quickstart', 'mi-guide', 'mi-topics', 'mi-report']), `item ids: ${s.ids.join(' ')}`);
      check(s.seps === 2, `${s.seps} separators (hr)`);
      check(s.hidden === true, 'closed at first');

      // Mouse: click opens, click again closes, a click outside closes.
      await click('#m-help');
      check(await menuOpen() && await evalIn("document.getElementById('m-help').getAttribute('aria-expanded') === 'true'"), 'click: open, aria-expanded true');
      await click('#m-help');
      check(!await menuOpen(), 'click again: closed');
      await click('#m-help');
      await evalIn("document.querySelector('.screen').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })), true");
      check(!await menuOpen(), 'a click outside: closed');
      // Settings and Help: one menu open at a time.
      await click('#m-settings');
      await click('#m-help');
      check(await menuOpen() && await evalIn("document.getElementById('settings-menu').hidden"), 'opening Help closes Settings');
      await click('#m-settings');
      check(!await menuOpen() && !await evalIn("document.getElementById('settings-menu').hidden"), 'opening Settings closes Help');
      await evalIn("closeMenus(), true");
      // Keyboard.
      await key('#m-help', 'ArrowDown');
      check(await menuOpen() && await evalIn("document.activeElement && document.activeElement.id === 'mi-about'"), 'ArrowDown on Help: open, About Ortoo... focused');
      await key('#mi-about', 'ArrowDown');
      check(await evalIn("document.activeElement && document.activeElement.id === 'mi-update'"), 'ArrowDown: Check for updates... focused');
      await key('#mi-quickstart', 'Escape');
      check(!await menuOpen() && await evalIn("document.activeElement && document.activeElement.id === 'm-help'"), 'Escape: closed, Help focused');

      // The new-tab items.
      const opened = async (sel) => {
        await becomes(() => evalIn(`(() => { const b = document.querySelector(${JSON.stringify(sel)}); return !!b && !b.disabled; })()`), 3000);
        await evalIn('window.__opened = [], true');
        await click('#m-help');
        await click(sel);
        return evalIn('window.__opened');
      };
      const nt = (a, url) => !!a && a.length === 1 && String(a[0][0]).replace(/^https?:\/\/127\.0\.0\.1:\d+/, '') === url && a[0][1] === '_blank' && /noopener/.test(a[0][2] || '');
      const qs = await opened('#mi-quickstart');
      check(nt(qs, '/help/quick-start'), `Quick Start: window.open ${JSON.stringify(qs)}`);
      check(!await menuOpen(), 'the menu closes after an item');
      const g = await opened('#mi-guide');
      check(nt(g, '/help/guide'), `Full Guide: window.open ${JSON.stringify(g)}`);
      check(PKG.bugs && PKG.bugs.url === REPORT_URL, `package.json bugs.url "${PKG.bugs && PKG.bugs.url}"`);
      const r = await opened('#mi-report');
      check(nt(r, REPORT_URL), `Report a problem: window.open ${JSON.stringify(r)}`);
      const rt = await evalIn("(document.getElementById('mi-report') || {}).title || ''");
      check(/internet/i.test(rt) && /About Ortoo/.test(rt), `Report a problem's title: "${rt}"`);

      // Readable in every scheme: the Help button and an item.
      const themes = await evalIn('THEMES.map((t) => t.id)');
      for (const theme of themes) {
        const m = await evalIn(`(() => {
          settings.colorTheme = ${JSON.stringify(theme)};
          applyDisplay();
          const menu = document.getElementById('help-menu');
          menu.hidden = false;
          const bgOf = (el) => { let bg = 'rgba(0, 0, 0, 0)'; for (let n = el; n && /rgba\\(.*, 0\\)$|transparent/.test(bg); n = n.parentElement) bg = getComputedStyle(n).backgroundColor; return bg; };
          const help = document.getElementById('m-help'); const item = document.getElementById('mi-topics');
          const r = { help: [getComputedStyle(help).color, bgOf(help)], item: [getComputedStyle(item).color, bgOf(item)] };
          menu.hidden = true;
          return r;
        })()`);
        const a = contrast(...m.help); const b = contrast(...m.item);
        check(a >= 4.5 && b >= 4.5, `${theme}: Help ${a.toFixed(2)}:1, item ${b.toFixed(2)}:1`);
      }
      // (p014 g) the Stop Ortoo button: the frame's --warn, readable on the bar in every scheme, Custom too.
      for (const theme of [...themes, 'custom']) {
        const m = await evalIn(`(() => {
          settings.colorTheme = ${JSON.stringify(theme)};
          if (${JSON.stringify(theme)} === 'custom') { settings.customBg = '#ffffff'; settings.customText = '#000000'; }
          applyDisplay();
          const bgOf = (el) => { let bg = 'rgba(0, 0, 0, 0)'; for (let n = el; n && /rgba\\(.*, 0\\)$|transparent/.test(bg); n = n.parentElement) bg = getComputedStyle(n).backgroundColor; return bg; };
          const b = document.getElementById('m-stop-ortoo');
          const was = b ? b.disabled : false; if (b) b.disabled = false; // its enabled look (here Start did not start Ortoo: greyed)
          const probe = document.createElement('span'); probe.style.color = 'var(--warn)'; document.body.append(probe);
          const warn = getComputedStyle(probe).color; probe.remove();
          const r = b ? { fg: getComputedStyle(b).color, bg: bgOf(b), warn } : null;
          if (b) b.disabled = was;
          return r;
        })()`);
        const k = m ? contrast(m.fg, m.bg) : 0;
        check(!!m && m.fg === m.warn && k >= 4.5, `${theme}: Stop Ortoo ${m && m.fg} (--warn ${m && m.warn}) on ${m && m.bg}, ${k.toFixed(2)}:1 (p014 g)`);
      }
      await evalIn(`(() => { settings.colorTheme = 'black'; delete settings.customBg; delete settings.customText; applyDisplay(); return true; })()`);

      // 900 px, a long call: one row; the open dropdown inside the window.
      await send('Emulation.setDeviceMetricsOverride', { width: 900, height: 700, deviceScaleFactor: 1, mobile: false });
      await evalIn(`(() => { settings.colorTheme = 'black'; applyDisplay(); return true; })()`);
      await fetch(`http://127.0.0.1:${HTTP}/api/settings`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ callsign: 'KD2ABC-15' }) });
      await becomes(() => evalIn("document.getElementById('mycall').textContent.trim() === 'KD2ABC-15'"), 2000);
      await click('#m-help');
      const lay = await evalIn(`(() => {
        const bar = document.querySelector('.menubar');
        const kids = [...bar.children].filter((k) => k.offsetParent !== null);
        const rows = kids.map((k) => { const r = k.getBoundingClientRect(); return [r.top, r.bottom]; });
        const d = document.getElementById('help-menu').getBoundingClientRect();
        return { rows, drop: [d.left, d.right], scrollW: document.documentElement.scrollWidth, width: innerWidth };
      })()`);
      const [top0, bottom0] = lay.rows[0];
      check(lay.rows.every(([t, b]) => t < bottom0 && b > top0), `900 px: one row (${lay.rows.map(([t, b]) => `${Math.round(t)}-${Math.round(b)}`).join(' ')})`);
      check(lay.drop[0] >= 0 && lay.drop[1] <= lay.width && lay.scrollW <= lay.width, `900 px: dropdown ${Math.round(lay.drop[0])}-${Math.round(lay.drop[1])}, page ${lay.scrollW} px`);
      // (p014 g, p018 step 2) Stop right of the call, at the right end.
      const sp = await evalIn(`(() => {
        const r = (id) => document.getElementById(id).getBoundingClientRect();
        return { callR: r('mycall').right, stopL: r('m-stop-ortoo').left, stopR: r('m-stop-ortoo').right, barR: document.querySelector('.menubar').getBoundingClientRect().right };
      })()`);
      check(sp.stopL >= sp.callR && sp.stopL - sp.callR <= 24 && sp.barR - sp.stopR <= 24, `900 px: Stop just right of the call, at the right end (${JSON.stringify(sp)}) (p014 g)`);
      const own = await evalIn(`(() => {
        const c = document.getElementById('mycall'); const w = document.getElementById('m-help').parentElement;
        const r = document.createRange(); r.selectNodeContents(c);
        return { call: c.getBoundingClientRect().width, text: r.getBoundingClientRect().width, wrapDir: getComputedStyle(w).flexDirection, wrapHelp: w.classList.contains('help') };
      })()`);
      check(own.call <= own.text + 24, `the call keeps its own width (${Math.round(own.call)} px for ${Math.round(own.text)} px of text): its tooltip only over the call`);
      check(own.wrapDir !== 'column' && !own.wrapHelp, `Help's wrapper: flex-direction ${own.wrapDir}, not the dialog's .help class (${own.wrapHelp})`);
      await evalIn('closeMenus(), true');
      await send('Emulation.setDeviceMetricsOverride', { width: 1100, height: 760, deviceScaleFactor: 1, mobile: false });
    });

    await scenario('about-dev', 'About in this checkout: version, commit, Node, folders, Windows; the modem live', async () => {
      const data = await startOrtoo(REPO, 'about-dev');
      const rows = await about();
      checkRows(rows, {
        Ortoo: `${PKG.version} (commit ${gitHead().slice(0, 12)}, dev)`,
        Modem: 'not connected',
        Node: process.version,
        'Data folder': data,
        'Program folder': path.resolve(REPO),
        Windows: WINDOWS,
      }, 'dev');
      check(Object.keys(rows).join('|') === 'Ortoo|Modem|Node|Data folder|Program folder|Windows', `rows in order: ${Object.keys(rows).join(', ')}`);
      await closeAbout();
      const f = fakeVarde(MODEM, { goBox: false });
      f.version = 'VardeFM 0.3.2-ortoo.9';
      try {
        await waitFor(async () => { const s = (await (await fetch(`http://127.0.0.1:${HTTP}/api/state`)).json()).state; return s.vara === 'online' && s.modem; }, 20000, 'the fake modem linked');
        let r2 = {};
        const live = await becomes(async () => { await closeAbout(); r2 = await about(); return r2.Modem === 'VardeFM 0.3.2-ortoo.9'; }, 5000);
        check(live, `linked: Modem "${r2.Modem}"`);
        await closeAbout();
      } finally {
        f.stop();
      }
    });

    await scenario('about-copy', 'Copy: the table as "label: value" lines; "Copied"', async () => {
      await startOrtoo(REPO, 'about-copy');
      const rows = await about();
      const want = Object.entries(rows).map(([k, v]) => `${k}: ${v}`).join('\n');
      check(await click('#about-copy'), 'a Copy button (#about-copy)');
      const got = await waitFor(() => evalIn('window.__copied.length ? window.__copied[0] : null'), 2000, 'the copy').catch(() => null);
      check(got !== null && got.replace(/\r\n/g, '\n').trim() === want, `copied:\n${got}\n(wanted)\n${want}`);
      check(Object.keys(rows).length === 6, `${Object.keys(rows).length} rows copied`);
      check(!(await evalIn('window.__execCommand')).includes('copy'), 'no document.execCommand(\'copy\') (the real clipboard)');
      check(await becomes(() => evalIn("document.getElementById('about-copy').textContent.trim() === 'Copied'"), 1000), 'the button says "Copied"');
      check(await becomes(() => evalIn("document.getElementById('about-copy').textContent.trim() === 'Copy'"), 4000), '... and "Copy" again');
      await closeAbout();
      // The clipboard refused (a policy, no focus): the table is selected for Ctrl+C, and the button says so.
      await evalIn("navigator.clipboard.writeText = async () => { throw new Error('NotAllowedError'); }, true");
      const rows2 = await about();
      await click('#about-copy');
      check(await becomes(() => evalIn("/Copy failed/.test(document.getElementById('about-copy').textContent) && /Ctrl\\+C/.test(document.getElementById('about-copy').textContent + document.getElementById('about-copy').title)"), 1000),
        `refused: "${await evalIn("document.getElementById('about-copy').textContent")}" (title "${await evalIn("document.getElementById('about-copy').title")}")`);
      const sel = await evalIn('String(window.getSelection())');
      check(Object.values(rows2).every((v) => sel.includes(v)), `refused: the table selected for Ctrl+C (${JSON.stringify(sel.slice(0, 80))}...)`);
      check(!(await evalIn('window.__execCommand')).includes('copy'), 'refused: still no document.execCommand(\'copy\')');
      await closeAbout();
    });

    await scenario('installed', 'the installed layout: About from version.txt; the guides from {app}', async () => {
      const data = await startOrtoo(path.join(inst, 'app'), 'installed');
      const rows = await about();
      checkRows(rows, {
        Ortoo: `0.1.0-dev+abcdef123456.t1 (commit ${instHash.slice(0, 12)})`,
        Modem: 'not connected (installed: VardeFM 0.3.2-ortoo.6)',
        Node: process.version,
        'Data folder': data,
        'Program folder': path.resolve(inst),
        Windows: WINDOWS,
      }, 'installed');
      await closeAbout();
      await becomes(async () => (await guideItems()).every((i) => i && !i.disabled), 3000);
      const items = await guideItems();
      check(items.every((i) => i && !i.disabled), `both guide items enabled (${JSON.stringify(items)})`);
      for (const [route, file] of [['/help/quick-start', 'QUICK-START.txt'], ['/help/guide', 'README.txt']]) {
        const r = await raw('GET', route);
        check(r.status === 200 && r.body.equals(fs.readFileSync(path.join(inst, file))), `${route}: ${r.status}, ${r.body.length} bytes = ${file}`);
        check(r.headers['content-type'] === 'text/plain; charset=utf-8', `${route}: Content-Type "${r.headers['content-type']}"`);
        check(r.headers['x-content-type-options'] === 'nosniff', `${route}: X-Content-Type-Options "${r.headers['x-content-type-options']}"`);
        check(r.headers['cache-control'] === 'no-store', `${route}: Cache-Control "${r.headers['cache-control']}"`);
      }
    });

    await scenario('dev-docs', 'a checkout serves docs\\, never a README.txt one folder up', async () => {
      for (const [name, withVersionTxt] of [['dev', false], ['vt', true]]) {
        const top = path.join(workdir, name);
        const app = copyApp(path.join(top, 'ortoo'));
        writeFile(path.join(app, 'docs', 'QUICK-START.md'), `quick start in docs (${name})\n`);
        writeFile(path.join(app, 'docs', 'HOW-TO-START-UP.md'), `how-to in docs (${name})\n`);
        writeFile(path.join(top, 'README.txt'), 'DECOY README.txt one folder up\r\n');
        writeFile(path.join(top, 'QUICK-START.txt'), 'DECOY QUICK-START.txt one folder up\r\n');
        if (withVersionTxt) writeFile(path.join(top, 'version.txt'), 'Ortoo 9.9.9 (0000000000000000000000000000000000000000), VardeFM 0, Node 0, built x\r\n');
        await startOrtoo(app, `dev-docs-${name}`);
        const what = withVersionTxt ? 'version.txt up there, folder "ortoo"' : 'no version.txt';
        const qs = await raw('GET', '/help/quick-start');
        check(qs.status === 200 && qs.body.toString() === `quick start in docs (${name})\n`, `${what}: /help/quick-start ${qs.status} "${qs.body.toString().trim().slice(0, 60)}"`);
        const g = await raw('GET', '/help/guide');
        check(g.status === 200 && g.body.toString() === `how-to in docs (${name})\n`, `${what}: /help/guide ${g.status} "${g.body.toString().trim().slice(0, 60)}"`);
        const rows = await about().catch(() => ({}));
        check(rows.Ortoo === `${PKG.version} (commit unknown)`, `${what}: Ortoo "${rows.Ortoo}" (no .git, not installed)`);
        check(rows['Program folder'] === path.resolve(app), `${what}: Program folder "${rows['Program folder']}"`);
        await closeAbout();
      }
    });

    await scenario('no-docs', 'no docs (the bundle): items greyed, routes 404; also a folder named app without version.txt', async () => {
      for (const [name, sub] of [['bundle', 'Ortoo'], ['noapp', 'app']]) {
        const top = path.join(workdir, name);
        const app = copyApp(path.join(top, sub));
        if (sub === 'app') {
          writeFile(path.join(top, 'README.txt'), 'DECOY README.txt next to app\\\r\n');
          writeFile(path.join(top, 'QUICK-START.txt'), 'DECOY QUICK-START.txt next to app\\\r\n');
        }
        await startOrtoo(app, `no-docs-${name}`);
        await becomes(async () => (await guideItems()).every((i) => i && i.disabled), 3000);
        const items = await guideItems();
        check(!!items[0] && items[0].disabled && items[0].title === NO_QS, `${name}: Quick Start ${JSON.stringify(items[0])}`);
        check(!!items[1] && items[1].disabled && items[1].title === NO_GUIDE, `${name}: Full Guide ${JSON.stringify(items[1])}`);
        const qs = await raw('GET', '/help/quick-start');
        check(qs.status === 404 && qs.body.toString().trim() === NO_QS, `${name}: /help/quick-start ${qs.status} "${qs.body.toString().trim().slice(0, 60)}"`);
        const g = await raw('GET', '/help/guide');
        check(g.status === 404 && g.body.toString().trim() === NO_GUIDE, `${name}: /help/guide ${g.status} "${g.body.toString().trim().slice(0, 60)}"`);
        const rows = await about().catch(() => ({}));
        check(rows.Ortoo === `${PKG.version} (commit unknown)`, `${name}: Ortoo "${rows.Ortoo}"`);
        check(rows.Modem === 'not connected', `${name}: Modem "${rows.Modem}"`);
        await closeAbout();
      }
    });

    await scenario('git-heads', 'the commit read from .git: packed-refs, detached HEAD, a worktree', async () => {
      const h1 = '1111111111aa1111111111111111111111111111';
      const h2 = '2222222222bb2222222222222222222222222222';
      const h3 = '3333333333cc3333333333333333333333333333';
      const packed = copyApp(path.join(workdir, 'git-packed', 'ortoo'));
      writeFile(path.join(packed, '.git', 'HEAD'), 'ref: refs/heads/main\n');
      writeFile(path.join(packed, '.git', 'packed-refs'), `# pack-refs with: peeled fully-peeled sorted \n${h1} refs/heads/main\n`);
      const det = copyApp(path.join(workdir, 'git-detached', 'ortoo'));
      writeFile(path.join(det, '.git', 'HEAD'), `${h2}\n`);
      const main = path.join(workdir, 'git-main', '.git');
      writeFile(path.join(main, 'refs', 'heads', 'feat'), `${h3}\n`);
      writeFile(path.join(main, 'worktrees', 'wt', 'HEAD'), 'ref: refs/heads/feat\n');
      writeFile(path.join(main, 'worktrees', 'wt', 'commondir'), '../..\n');
      const wt = copyApp(path.join(workdir, 'git-wt', 'ortoo'));
      writeFile(path.join(wt, '.git'), `gitdir: ${path.join(main, 'worktrees', 'wt').replace(/\\/g, '/')}\n`);
      for (const [name, dir, hash] of [['packed-refs', packed, h1], ['detached', det, h2], ['worktree', wt, h3]]) {
        await startOrtoo(dir, `git-${name}`);
        const rows = await about().catch(() => ({}));
        check(rows.Ortoo === `${PKG.version} (commit ${hash.slice(0, 12)}, dev)`, `${name}: Ortoo "${rows.Ortoo}"`);
        await closeAbout();
      }
      // A HEAD naming a file outside .git (".." with either separator): never read, "commit unknown".
      const h4 = '4444444444dd4444444444444444444444444444';
      for (const [name, ref] of [['dotdot-backslash', '..\\..\\outside-ref'], ['dotdot-slash', '../../outside-ref'], ['absolute', path.join(workdir, 'git-out', 'outside-ref')]]) {
        const top = path.join(workdir, `git-${name}`);
        const app = copyApp(path.join(top, 'ortoo'));
        writeFile(path.join(top, 'outside-ref'), `${h4}\n`);
        writeFile(path.join(workdir, 'git-out', 'outside-ref'), `${h4}\n`);
        writeFile(path.join(app, '.git', 'HEAD'), `ref: ${ref}\n`);
        await startOrtoo(app, `git-${name}`);
        const rows = await about().catch(() => ({}));
        check(rows.Ortoo === `${PKG.version} (commit unknown)`, `HEAD "ref: ${ref}": Ortoo "${rows.Ortoo}"`);
        await closeAbout();
      }
    });

    await scenario('topics', 'Help topics...: the Help dialog, its wording current', async () => {
      await startOrtoo(REPO, 'topics');
      await click('#m-help');
      check(await click('#mi-topics'), 'a Help topics... item');
      check(await becomes(() => evalIn("document.getElementById('dlg-help').open"), 2000), 'the Help dialog opens');
      const t = await evalIn("document.getElementById('dlg-help').textContent.replace(/\\s+/g, ' ')");
      const dts = await evalIn("[...document.querySelectorAll('#dlg-help dt')].map((d) => d.textContent.trim())");
      // (recording level, 0.1.9) The Recording level entry names VARA FM as the program that shares the
      // radio interface (not as Ortoo's modem): the old wording is looked for everywhere else.
      // (0.1.9 release prep 2) VARA with no \b: textContent joins an entry's dt and dd with no space
      // ("SettingsVARA FM ..."), so a VARA at the start of an entry was not found.
      const tOld = await evalIn("(() => { const c = document.getElementById('dlg-help').cloneNode(true); const dt = [...c.querySelectorAll('dt')].find((d) => d.textContent.trim() === 'Recording level'); if (dt) { dt.nextElementSibling.remove(); dt.remove(); } return c.textContent.replace(/\\s+/g, ' '); })()");
      check(/Recording level/.test(dts.join('|')) && tOld.length < t.length, 'the Recording level entry found (left out of the old-wording check)');
      for (const [re, what] of [[/must be running/i, '"must be running"'], [/in a build with one/i, '"in a build with one"'], [/VARA/i, 'VARA'], [/0\.3\.2-ortoo\.2/, '"0.3.2-ortoo.2"']]) {
        check(!re.test(tOld), `no ${what}`);
      }
      check(/Station Setup/.test(t), 'names Station Setup');
      check(/Leave the modem and KISS ports as they are/.test(t), 'Settings: "Leave the modem and KISS ports as they are"');
      check(/radio interface \(Digirig, SignaLink, AIOC\)/.test(t), 'Audio Level Check: "the radio interface (Digirig, SignaLink, AIOC)"');
      check(!/Plug the Digirig/.test(t), 'no "Plug the Digirig"');
      check(dts.includes('Deliveries'), `a Deliveries entry (${dts.join(', ')})`);
      const dlDd = await evalIn("(() => { const d = [...document.querySelectorAll('#dlg-help dt')].find((x) => x.textContent.trim() === 'Deliveries'); return d ? d.nextElementSibling.textContent.replace(/\\s+/g, ' ') : ''; })()");
      check(/in the queue/.test(dlDd) && /stopped/.test(dlDd) && /Retry now/.test(dlDd), `Deliveries: Retry now for a file in the queue or stopped ("${dlDd.slice(0, 160)}")`);
      check(/Quick Start/.test(t) && /Full Guide/.test(t), 'names the Quick Start and the Full Guide');
      // (relay docs) Connect's Via and Broadcast's Vias, in a sentence each.
      const ddOf = (name) => evalIn(`(() => { const d = [...document.querySelectorAll('#dlg-help dt')].find((x) => x.textContent.trim() === ${JSON.stringify(name)}); return d ? d.nextElementSibling.textContent.replace(/\\s+/g, ' ') : ''; })()`);
      const cn = await ddOf('Connect');
      const wc = 'Via 1 / Via 2: a live link through up to 2 stations with Digipeater ticked in Station Setup. To relay a file through Ortoo stations, use Send File → Via.';
      check(cn.includes(wc), `Connect: "${wc}" ("${cn.slice(-200)}")`);
      // (digi indicator) while repeating, Ortoo asks first.
      const wr = 'While your station is repeating for other stations (Digipeater: repeating now in the status bar), Connect, Ping, Send File, CQ, Broadcast and level test bursts ask first: Wait or Send anyway.';
      check(cn.includes(wr), `Connect: "${wr}" ("${cn.slice(-260)}")`);
      const bc = await ddOf('Broadcast');
      const wb = 'With no link, Via 1 / Via 2 have those stations repeat it (they need Relay broadcasts for other stations on); you see Broadcast repeated by <call>: n of m packets. CQ shows and uses the same Vias: change or clear them in either.';
      check(bc.includes(wb), `Broadcast: "${wb}" ("${bc.slice(-240)}")`);
      // (2h 0b) CQ with no link: its Vias in a box first, shared with Broadcast's.
      const cqd = await ddOf('CQ');
      const wq = 'With no link, CQ opens a small box first: Via 1 / Via 2, the same as Broadcast\'s (empty = direct). What you send is kept for both.';
      check(cqd.includes(wq), `CQ: "${wq}" ("${cqd.slice(0, 300)}")`);
      for (const d of ['Settings', 'Audio Level Check', 'Connect', 'On frequency', 'Comms Monitor', 'CQ', 'Broadcast', 'Files', 'Clear', 'Send File']) check(dts.includes(d), `still has "${d}"`);
      // (forms ship 5) a Forms entry: the shipped forms by Oliver K6OLI (MIT), his repo in a new tab; no Check-In/Out.
      const fd = await ddOf('Forms');
      const names = JSON.parse(fs.readFileSync(path.join(REPO, 'forms', 'forms.json'), 'utf8')).forms.map((f) => f.name);
      check(dts.includes('Forms') && names.length === 8 && names.every((n) => fd.includes(n)), `a Forms entry naming the eight shipped forms (${names.filter((n) => !fd.includes(n)).join(', ') || 'all named'}; "${fd.slice(0, 160)}")`);
      // (0.1.10 A) DYFI: Ortoo does not report to USGS
      const dyfi = "DYFI is USGS's earthquake report: Ortoo sends it over the air like any form; it does not report to USGS.";
      check(fd.includes(dyfi), `Forms: "${dyfi}"`);
      check(/LAXNORTHEAST forms/.test(fd) && /by Oliver K6OLI/.test(fd) && /\bMIT\b/.test(fd), 'Forms: "LAXNORTHEAST forms", "by Oliver K6OLI", MIT');
      const fa = await evalIn("(() => { const d = [...document.querySelectorAll('#dlg-help dt')].find((x) => x.textContent.trim() === 'Forms'); const a = d && d.nextElementSibling.querySelector('a'); return a ? { href: a.getAttribute('href'), target: a.target, rel: a.rel } : null; })()");
      check(fa && fa.href === 'https://github.com/K6OLI/LAXNORTHEAST-FORMS' && fa.target === '_blank' && /noopener/.test(fa.rel), `Forms: the link to his repo, in a new tab (${JSON.stringify(fa)})`);
      const other = (t.split('Check-In / Check-Out').join('').match(/.{0,40}check-?\s*(in|out)\b.{0,40}/i) || [null])[0];
      check(!other, `Check-In / Check-Out in Help only as his form's name (${JSON.stringify(other || 'none other')})`);
      await evalIn("document.getElementById('dlg-help').close(), true");
    });

    await scenario('routes', '/help/*: GET only, fixed paths', async () => {
      await startOrtoo(path.join(inst, 'app'), 'routes');
      const ok = await raw('GET', '/help/guide');
      check(ok.status === 200, `GET /help/guide ${ok.status}`);
      for (const [m, p] of [['POST', '/help/guide'], ['PUT', '/help/quick-start'], ['GET', '/help/guide/x'], ['GET', '/help/quick-start/'], ['GET', '/help/../server.js'], ['GET', '/help/..%2fserver.js'], ['GET', '/help/README.txt'], ['GET', '/help/']]) {
        const r = await raw(m, p);
        const body = r.body.toString();
        check(r.status !== 200 && !/installed guide marker|installed quick start marker|require\('\.\/deliveries'\)/.test(body), `${m} ${p}: ${r.status}`);
      }
    });
  } catch (err) {
    out(`setup failed: ${err.stack || err.message}`);
    results.push({ name: 'setup', title: err.message, ok: false });
  } finally {
    try { ws && ws.close(); } catch { /* closed */ }
    if (edge) { const { left } = await edge.close(); if (left.length) out(`Edge processes still running: ${left.join(', ')}`); }
    await stopOrtoo();
  }
  out('=== summary');
  for (const r of results) out(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}: ${r.title}`);
  const failed = results.filter((r) => !r.ok).length;
  out(failed ? `${failed} of ${results.length} FAILED` : `all ${results.length} passed`);
  process.exit(failed ? 1 : 0);
})();
