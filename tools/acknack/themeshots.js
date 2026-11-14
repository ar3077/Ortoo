// (tools/acknack-test.js helper) node themeshots.js <url> <outdir> — screenshot the display in every theme; report link colours.
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const [url, outDir] = process.argv.slice(2);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const edge = spawn('C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', ['--headless=new', '--disable-gpu', '--remote-debugging-port=9334',
  `--user-data-dir=${path.join(outDir, '..', 'edge-profile2')}`, 'about:blank'], { stdio: 'ignore' });
// Quit the browser itself (CDP Browser.close). Killing the launched process is
// not enough: Edge's launcher exits after starting the real browser, which
// would otherwise keep running on its page and DevTools port.
const killEdge = async () => {
  try {
    const v = await (await fetch('http://127.0.0.1:9334/json/version')).json();
    const b = new WebSocket(v.webSocketDebuggerUrl);
    await new Promise((r, j) => { b.onopen = r; b.onerror = j; });
    b.send(JSON.stringify({ id: 1, method: 'Browser.close' }));
    await new Promise((r) => setTimeout(r, 500));
  } catch { /* already gone */ }
  edge.kill();
};
let ws; let id = 0; const pend = new Map();
const send = (method, params = {}) => new Promise((res) => { const i = ++id; pend.set(i, res); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (expression) => (await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })).result.value;
(async () => {
  for (let i = 0; i < 40 && !ws; i++) {
    try { const p = (await (await fetch('http://127.0.0.1:9334/json/list')).json()).find((t) => t.type === 'page'); if (p) { ws = new WebSocket(p.webSocketDebuggerUrl); await new Promise((r) => { ws.onopen = r; }); } } catch { /* */ }
    if (!ws) await sleep(250);
  }
  ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m.result); pend.delete(m.id); } };
  await send('Emulation.setDeviceMetricsOverride', { width: 1500, height: 520, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url }); await sleep(2500);
  const themes = await ev('THEMES.map((t) => t.id).concat(["custom"])');
  const out = [];
  for (const t of themes) {
    const r = await ev(`(() => {
      if (${JSON.stringify(t)} === 'custom') { settings.colorTheme = 'custom'; settings.customBg = '#f4ecd8'; settings.customText = '#333333'; }
      else settings.colorTheme = ${JSON.stringify(t)};
      applyDisplay();
      const ls = [...document.querySelectorAll('#screen .file-link, .screen .file-link')];
      const dl = document.querySelector('#deliveries .file-link');
      const sys = document.querySelector('.line.sys:not([class*=tone-])');
      const cs = (e) => e && getComputedStyle(e);
      return { theme: ${JSON.stringify(t)}, displayLinks: ls.length, link: cs(ls[0])?.color, style: cs(ls[0])?.fontStyle, deco: cs(ls[0])?.textDecorationLine,
        inTone: ls.filter((a) => a.closest('[class*=tone-]')).map((a) => a.closest('.line').className.split(' ').pop() + ':' + cs(a).color),
        panelLink: cs(dl)?.color, sysText: cs(sys)?.color, bg: cs(document.querySelector('.screen'))?.backgroundColor };
    })()`);
    out.push(r);
    await sleep(150);
    const { data } = await send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(outDir, `theme-${t}.png`), Buffer.from(data, 'base64'));
  }
  // hover (dark-blue): move the mouse over the first display link
  await ev('settings.colorTheme = "dark-blue"; applyDisplay()');
  const box = await ev('(() => { const r = document.querySelector(".screen .file-link").getBoundingClientRect(); return { x: r.x + 5, y: r.y + r.height / 2 }; })()');
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: box.x, y: box.y });
  await sleep(150);
  out.push({ hoverDarkBlue: await ev('getComputedStyle(document.querySelector(".screen .file-link")).color') });
  console.log(JSON.stringify(out, null, 1));
  ws.close(); await killEdge(); process.exit(0);
})();
