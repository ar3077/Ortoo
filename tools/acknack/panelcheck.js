// (tools/acknack-test.js helper) node panelcheck.js <url> <shotsDir> <width> — checks the Deliveries panel and opens each row in the viewer.
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const [url, shots, width] = process.argv.slice(2);
const W = Number(width) || 1500;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const edge = spawn('C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', ['--headless=new', '--disable-gpu', '--remote-debugging-port=9335',
  `--user-data-dir=${path.join(shots, '..', 'edge-profile3')}`, 'about:blank'], { stdio: 'ignore' });
// Quit the browser itself (CDP Browser.close). Killing the launched process is
// not enough: Edge's launcher exits after starting the real browser, which
// would otherwise keep running on its page and DevTools port.
const killEdge = async () => {
  try {
    const v = await (await fetch('http://127.0.0.1:9335/json/version')).json();
    const b = new WebSocket(v.webSocketDebuggerUrl);
    await new Promise((r, j) => { b.onopen = r; b.onerror = j; });
    b.send(JSON.stringify({ id: 1, method: 'Browser.close' }));
    await new Promise((r) => setTimeout(r, 500));
  } catch { /* already gone */ }
  edge.kill();
};
let ws; let id = 0; const pend = new Map(); let frameSession = null;
const send = (method, params = {}, sessionId) => new Promise((res) => { const i = ++id; pend.set(i, res); ws.send(JSON.stringify(sessionId ? { id: i, method, params, sessionId } : { id: i, method, params })); });
const ev = async (expression, sess) => { const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, sess); if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 300)); return r.result.value; };
const shot = async (n) => { const { data } = await send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(shots, n), Buffer.from(data, 'base64')); };
(async () => {
  for (let i = 0; i < 40 && !ws; i++) {
    try { const p = (await (await fetch('http://127.0.0.1:9335/json/list')).json()).find((t) => t.type === 'page'); if (p) { ws = new WebSocket(p.webSocketDebuggerUrl); await new Promise((r) => { ws.onopen = r; }); } } catch { /* */ }
    if (!ws) await sleep(250);
  }
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.id && pend.has(m.id)) { pend.get(m.id)(m.result || { exceptionDetails: m.error }); pend.delete(m.id); }
    else if (m.method === 'Target.attachedToTarget' && m.params.targetInfo.type === 'iframe') frameSession = m.params.sessionId;
    else if (m.method === 'Target.detachedFromTarget' && m.params.sessionId === frameSession) frameSession = null;
  };
  await send('Runtime.enable'); await send('Page.enable');
  await send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true });
  await send('Emulation.setDeviceMetricsOverride', { width: W, height: 700, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url }); await sleep(2500);
  const out = {};
  out.panel = await ev(`(() => {
    const p = document.getElementById('deliveries').getBoundingClientRect();
    const rows = [...document.querySelectorAll('#dl-body .dl-row')].map((li) => {
      const st = li.querySelector('.status'); const sr = st.getBoundingClientRect();
      const nm = li.querySelector('.dl-name'); const dir = li.querySelector('.dir');
      return { full: nm.dataset.full, shown: nm.textContent, wrapped: nm.classList.contains('wrap'), clipped: nm.scrollWidth > nm.clientWidth + 1,
        link: nm.classList.contains('file-link'), linkColor: getComputedStyle(nm).color, title: nm.title.split('\\n').slice(-1)[0],
        dir: dir.textContent, dirColor: getComputedStyle(dir).color, status: st.textContent, statusColor: getComputedStyle(st).color,
        statusVisible: sr.width > 0 && sr.left >= p.left - 1 && sr.right <= p.right + 1 && getComputedStyle(st).visibility !== 'hidden',
        folderBtn: !!li.querySelector('.act button') };
    });
    return { widthPx: Math.round(p.width), windowPx: innerWidth, pct: Math.round(p.width / innerWidth * 1000) / 10, setting: settings.deliveriesWidthPct,
      hScroll: document.querySelector('.dl-scroll').scrollWidth > document.querySelector('.dl-scroll').clientWidth, rows,
      displayLink: getComputedStyle(document.querySelector('.screen .file-link') || document.body).color };
  })()`);
  await shot(`panel-${W}.png`);
  // Open each linked row from the panel.
  out.views = [];
  const n = await ev(`document.querySelectorAll('#dl-body .dl-name.file-link').length`);
  for (let i = 0; i < n; i++) {
    await ev(`document.querySelectorAll('#dl-body .dl-name.file-link')[${i}].click()`);
    let imported = false;
    for (let k = 0; k < 40 && !imported; k++) { await sleep(200); imported = await ev(`!!(document.querySelector('#view-form iframe') || {dataset:{}}).dataset.imported`); }
    await sleep(300);
    const v = await ev(`({ title: document.getElementById('view-title').textContent, buttons: [...document.querySelectorAll('.view-actions button')].filter((b) => !b.hidden).map((b) => b.textContent) })`);
    v.imported = imported;
    if (frameSession) v.firstFields = await ev(`[...document.querySelectorAll('input[type=text],textarea')].filter((e) => e.value).slice(0, 3).map((e) => e.value.slice(0, 40))`, frameSession);
    await shot(`view-${W}-${i}.png`);
    out.views.push(v);
    await ev(`document.getElementById('dlg-view').close()`); await sleep(300);
  }
  console.log(JSON.stringify(out, null, 1));
  ws.close(); await killEdge(); process.exit(0);
})();
