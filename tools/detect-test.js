// detect-test.js: the modem Ortoo works with is VardeFM only.
//
// The VERSION reply decides. VardeFM: online as before. VARA FM, any other
// reply, or none: refused. Ortoo sends nothing but VERSION, closes the command
// and data connections and never opens the KISS port; one log line says why
// ("VARA FM isn't supported; use VardeFM. …" / "No modem identified at …;
// Ortoo needs VardeFM. …"), which is also state.varaError with state.vara
// 'offline'; it asks again every 30 s (ORTOO_MODEM_REFUSED_RETRY_MS) without a
// new line until the reply changes. An old settings.json's Modem choice
// ('VARA FM' / 'VardeFM') no longer overrides the reply. With no modem detected,
// the server works as for VardeFM (no VARA FM fallback): a Send File with To is
// queued, CQ / Broadcast say there is no KISS port, a failed connection says
// "Is the modem (VardeFM) running?".
//
//   vara            VERSION VARA FM v4.4.0: refused, nothing else sent, closed, no KISS
//   no-reply        nothing answers VERSION: refused after 2 s
//   unknown         VERSION Foo 1.0: refused, the reply quoted
//   retry           a refused modem asked again every ORTOO_MODEM_REFUSED_RETRY_MS
//                   (3 s here) with no new line and its reason kept in varaError
//                   throughout; the default is 30 s (none within 12 s)
//   switch          VARA FM, then VardeFM on the same ports: online, MYCALL …; then
//                   VARA FM again: the line again
//   old-settings    Modem 'VARA FM' in settings.json and a VardeFM: VardeFM; Modem
//                   'VardeFM' and VARA FM: refused; the setting reads 'auto'
//   settings-switch VARA FM refused, then Settings → VardeFM's ports: online, and
//                   the refusal's pending retry doesn't drop that link
//   offline         no modem ever detected: the lines and answers above
//   download-dir    a new install's received-files folder: Documents\Ortoo\Received
//                   (ORTOO_DOCUMENTS, from the app, else under the user profile);
//                   settings.default.json names none; a hand-edited empty or
//                   null one reads as that default too
//
// Ports: fake modems 9970-9979 and 9990-9999 (+1 data), fake KISS 9980-9988 and
// 9995-9997 (settings-switch: 9940 / 9942, KISS 9944), Ortoo HTTP 3470-3484. Nothing listens on 9950-9952 (offline)
// or 9956-9958 (download-dir).
//
//   node tools/detect-test.js [--only a,b] [workdir]
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const http = require('http');
const { spawn } = require('child_process');

const REPO = path.join(__dirname, '..');
const SERVER_JS = path.join(REPO, 'server.js');
const args = process.argv.slice(2);
const onlyArg = args.indexOf('--only');
const only = onlyArg !== -1 ? args[onlyArg + 1].split(',') : null;
const workdir = args.find((a, i) => !a.startsWith('--') && args[i - 1] !== '--only')
  || fs.mkdtempSync(path.join(os.tmpdir(), 'ortoo-detect-'));
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
const t0 = Date.now();
const out = (...p) => console.log(`[${String(((Date.now() - t0) / 1000).toFixed(1)).padStart(6)} s]`, ...p);

// A fake modem: reply(line) gives the answer to each command line (null: none).
function fakeModem(port, reply) {
  const f = { lines: [], conns: 0, closes: 0, dataConns: 0, servers: [], socks: [], reply };
  const srv = (p, fn) => { const s = net.createServer(fn).listen(p, '127.0.0.1'); f.servers.push(s); };
  srv(port, (sock) => {
    f.conns++;
    f.socks.push(sock);
    sock.on('close', () => { f.closes++; });
    sock.on('error', () => {});
    let buf = '';
    sock.setEncoding('latin1');
    sock.on('data', (d) => {
      buf += d;
      let i;
      while ((i = buf.search(/[\r\n]/)) !== -1) {
        const l = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (!l) continue;
        f.lines.push({ l, at: Date.now() });
        const r = f.reply(l);
        if (r) sock.write(r.map((x) => `${x}\r`).join(''));
      }
    });
  });
  srv(port + 1, (sock) => { f.dataConns++; f.socks.push(sock); sock.on('error', () => {}); });
  f.kick = () => { for (const s of f.socks) s.destroy(); f.socks = []; };
  f.stop = () => { f.kick(); f.servers.forEach((s) => s.close()); };
  return f;
}
const VARA_REPLY = (l) => (/^VERSION$/i.test(l) ? ['VERSION VARA FM v4.4.0'] : ['OK']);
const VARDE_REPLY = (l) => (/^VERSION$/i.test(l) ? ['OK', 'VERSION VardeFM 0.3.2-ortoo.5'] : ['OK']);
const NO_REPLY = () => null;
const FOO_REPLY = (l) => (/^VERSION$/i.test(l) ? ['OK', 'VERSION Foo 1.0'] : ['OK']);

function fakeKiss(port) {
  const k = { conns: 0, socks: [] };
  k.server = net.createServer((s) => { k.conns++; k.socks.push(s); s.on('error', () => {}); }).listen(port, '127.0.0.1');
  k.stop = () => { k.socks.forEach((s) => s.destroy()); k.server.close(); };
  return k;
}

const procs = [];
function startOrtoo(st, extra = {}, env = {}) {
  st.dir = path.join(workdir, st.name);
  fs.mkdirSync(path.join(st.dir, 'files'), { recursive: true });
  st.settingsPath = path.join(st.dir, 'settings.json');
  fs.writeFileSync(st.settingsPath, JSON.stringify({
    callsign: 'N0DET', varaHost: '127.0.0.1', varaCmdPort: st.port, varaDataPort: st.port + 1,
    httpPort: st.http, listen: true, modem: 'auto', saveLog: false, downloadDir: path.join(st.dir, 'files'),
    kissHost: '127.0.0.1', kissPort: st.kiss, ...extra,
  }, null, 2));
  st.logs = [];
  st.state = null;
  st.states = []; // every state, in order
  const o = fs.openSync(path.join(st.dir, 'server.out'), 'a');
  st.proc = spawn(process.execPath, [SERVER_JS], {
    env: { ...process.env, ORTOO_SETTINGS: st.settingsPath, PORT: String(st.http), ...env },
    stdio: ['ignore', o, o], windowsHide: true,
  });
  procs.push(st);
  watch(st);
}
function stopOrtoo(st) {
  return new Promise((resolve) => {
    st.gen = (st.gen || 0) + 1;
    if (!st.proc || st.proc.exitCode !== null || st.proc.signalCode !== null) { resolve(); return; }
    st.proc.once('exit', () => resolve());
    st.proc.kill();
  });
}
function watch(st) {
  const gen = (st.gen = (st.gen || 0) + 1);
  const retry = () => { if (st.gen === gen) setTimeout(() => { if (st.gen === gen) watch(st); }, 200); };
  const req = http.get({ host: '127.0.0.1', port: st.http, path: '/api/events' }, (res) => {
    let buf = '';
    res.setEncoding('utf8');
    res.on('data', (chunk) => {
      if (st.gen !== gen) return;
      buf += chunk;
      let i;
      while ((i = buf.indexOf('\n\n')) !== -1) {
        const block = buf.slice(0, i);
        buf = buf.slice(i + 2);
        const ev = /^event: (.*)$/m.exec(block);
        const data = /^data: (.*)$/m.exec(block);
        if (!ev || !data) continue;
        const d = JSON.parse(data[1]);
        if (ev[1] === 'init') { st.state = d.state; st.logs = d.log.slice(); st.states.push(d.state); }
        if (ev[1] === 'state') { st.state = d; st.states.push(d); }
        if (ev[1] === 'log') st.logs.push(d);
      }
    });
    res.on('end', retry);
    res.on('error', retry);
  });
  req.on('error', retry);
}
function api(st, method, p, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : Buffer.isBuffer(body) ? body : Buffer.from(JSON.stringify(body));
    const req = http.request({
      host: '127.0.0.1', port: st.http, path: p, method,
      headers: { ...(data ? { 'Content-Length': data.length } : {}), ...(Buffer.isBuffer(body) ? {} : { 'Content-Type': 'application/json' }), ...headers },
    }, (res) => {
      let txt = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { txt += c; });
      res.on('end', () => { let json = null; try { json = JSON.parse(txt); } catch { /* not JSON */ } resolve({ status: res.statusCode, json }); });
    });
    req.on('error', reject);
    req.end(data);
  });
}
async function waitFor(fn, ms, what) {
  const end = Date.now() + ms;
  for (;;) {
    let v;
    try { v = await fn(); } catch { v = false; }
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out after ${Math.round(ms / 1000)} s waiting for ${what}`);
    await sleep(50);
  }
}
const sys = (st, re) => st.logs.filter((l) => l.kind === 'sys' && re.test(l.text));
const sent = (f) => f.lines.map((x) => x.l);
const J = JSON.stringify;

const results = [];
let checks;
const check = (ok, what) => { checks.push({ ok: !!ok, what }); out(`   ${ok ? 'ok  ' : 'FAIL'} ${what}`); };
async function scenario(name, title, fn) {
  if (only && !only.includes(name)) return;
  out(`--- ${name}: ${title}`);
  checks = [];
  const s0 = Date.now();
  try { await fn(); } catch (err) { check(false, `error: ${err.message}`); }
  results.push({ name, title, ok: checks.length > 0 && checks.every((c) => c.ok), secs: Math.round((Date.now() - s0) / 1000) });
}

const VARA_MSG = (port) => `VARA FM isn't supported; use VardeFM. The modem at 127.0.0.1:${port} answered "VERSION VARA FM v4.4.0": `
  + 'start VardeFM on these ports, or change the modem ports in Settings.';
const NONE_MSG = (port) => `No modem identified at 127.0.0.1:${port}; Ortoo needs VardeFM. Nothing answered VERSION: `
  + 'check that VardeFM is running and the modem ports in Settings.';
const FOO_MSG = (port) => `No modem identified at 127.0.0.1:${port}; Ortoo needs VardeFM. It answered "VERSION Foo 1.0": `
  + 'check that VardeFM is running and the modem ports in Settings.';

// One refused modem: the line, the state, nothing sent but VERSION, closed, no KISS.
async function refusedCase(st, reply, msg, waitMs) {
  const f = fakeModem(st.port, reply);
  const k = fakeKiss(st.kiss);
  startOrtoo(st);
  try {
    await waitFor(() => st.state && st.state.varaError === msg, waitMs, 'the refusal').catch(() => null);
    await sleep(1500);
    const lines = sys(st, /./).map((l) => l.text);
    check(lines.length === 1 && lines[0] === msg, `log: ${J(lines)}`);
    check(st.state.vara === 'offline' && st.state.varaError === msg && st.state.modem === null,
      `state: vara ${st.state.vara}, modem ${J(st.state.modem)}, varaError ${J(st.state.varaError)}`);
    check(J(sent(f)) === '["VERSION"]', `sent to the modem: ${J(sent(f))}`);
    check(f.conns === 1 && f.closes === 1 && f.dataConns === 1, `command connections ${f.conns}, closed ${f.closes}; data ${f.dataConns}`);
    check(k.conns === 0 && st.state.kiss === 'offline', `KISS connections: ${k.conns}, state.kiss ${st.state.kiss}`);
    const cq = await api(st, 'POST', '/api/cq', {});
    const conn = await api(st, 'POST', '/api/connect', { callsign: 'K1PER' });
    check(cq.status === 409 && conn.status === 409, `CQ ${cq.status}, Connect ${conn.status} ${J(conn.json)}`);
  } finally { await stopOrtoo(st); f.stop(); k.stop(); }
}

async function run() {
  await scenario('vara', 'VERSION VARA FM: refused; nothing but VERSION sent, both ports closed, no KISS', () =>
    refusedCase({ name: 'vara', port: 9970, kiss: 9980, http: 3470 }, VARA_REPLY, VARA_MSG(9970), 5000));

  await scenario('no-reply', 'nothing answers VERSION: refused after 2 s', () =>
    refusedCase({ name: 'no-reply', port: 9972, kiss: 9982, http: 3472 }, NO_REPLY, NONE_MSG(9972), 6000));

  await scenario('unknown', 'VERSION Foo 1.0: refused, the reply quoted', () =>
    refusedCase({ name: 'unknown', port: 9974, kiss: 9984, http: 3474 }, FOO_REPLY, FOO_MSG(9974), 5000));

  await scenario('retry', 'asked again every ORTOO_MODEM_REFUSED_RETRY_MS (3 s) with no new line; default 30 s', async () => {
    const a = { name: 'retry-3s', port: 9976, kiss: 9986, http: 3476 };
    const b = { name: 'retry-default', port: 9978, kiss: 9988, http: 3478 };
    const fa = fakeModem(a.port, VARA_REPLY);
    const fb = fakeModem(b.port, VARA_REPLY);
    startOrtoo(a, {}, { ORTOO_MODEM_REFUSED_RETRY_MS: '3000' });
    startOrtoo(b);
    try {
      await sleep(12000);
      const va = sent(fa).filter((l) => l === 'VERSION').length;
      check(va >= 3 && va <= 5 && sent(fa).every((l) => l === 'VERSION'), `3 s: VERSION ${va} times in 12 s, nothing else (${J(sent(fa))})`);
      check(sys(a, /./).length === 1, `3 s: one line (${J(sys(a, /./).map((l) => l.text))})`);
      check(J(sent(fb)) === '["VERSION"]', `default: VERSION once in 12 s (${J(sent(fb))})`);
      check(a.state.vara === 'offline' && a.state.varaError === VARA_MSG(a.port), `3 s: state ${a.state.vara}, ${J(a.state.varaError)}`);
      // The reason stays while the modem is asked again (no blank varaError in between).
      const first = a.states.findIndex((s) => s.varaError === VARA_MSG(a.port));
      const after = first === -1 ? [] : a.states.slice(first).map((s) => s.varaError);
      check(first !== -1 && after.every((e) => e === VARA_MSG(a.port)), `3 s: varaError after the refusal, every state: ${J([...new Set(after)])} (${after.length} states)`);
    } finally { await stopOrtoo(a); await stopOrtoo(b); fa.stop(); fb.stop(); }
  });

  await scenario('switch', 'VARA FM, then VardeFM on the same ports: online; then VARA FM again: the line again', async () => {
    const st = { name: 'switch', port: 9990, kiss: 9995, http: 3480 };
    const f = fakeModem(st.port, VARA_REPLY);
    const k = fakeKiss(st.kiss);
    startOrtoo(st, {}, { ORTOO_MODEM_REFUSED_RETRY_MS: '2000' });
    try {
      await waitFor(() => st.state && st.state.varaError === VARA_MSG(st.port), 5000, 'refused').catch(() => null);
      f.reply = VARDE_REPLY;
      await waitFor(() => st.state.vara === 'online' && st.state.modem && st.state.modem.name === 'VardeFM', 8000, 'VardeFM online').catch(() => null);
      await sleep(1500);
      check(st.state.vara === 'online' && st.state.modem && st.state.modem.name === 'VardeFM' && st.state.varaError === null,
        `state: ${st.state.vara}, ${J(st.state.modem && st.state.modem.label)}, varaError ${J(st.state.varaError)}`);
      check(sent(f).includes('MYCALL N0DET') && sent(f).includes('LISTEN ON'), `sent: ${J(sent(f))}`);
      check(k.conns >= 1 && st.state.kiss === 'online', `KISS: ${k.conns} connection(s), ${st.state.kiss}`);
      check(sys(st, /^Connected to VardeFM 0\.3\.2-ortoo\.5 at 127\.0\.0\.1:9990$/).length === 1, `log: ${J(sys(st, /./).map((l) => l.text))}`);
      f.reply = VARA_REPLY;
      f.kick();
      await waitFor(() => sys(st, /^VARA FM isn't supported/).length === 2, 15000, 'the line again').catch(() => null);
      check(sys(st, /^VARA FM isn't supported/).length === 2 && st.state.vara === 'offline' && st.state.kiss === 'offline',
        `VARA FM again: ${sys(st, /^VARA FM isn't supported/).length} refusal lines, vara ${st.state.vara}, kiss ${st.state.kiss}`);
    } finally { await stopOrtoo(st); f.stop(); k.stop(); }
  });

  await scenario('old-settings', 'Modem \'VARA FM\' in settings.json: a VardeFM is VardeFM; Modem \'VardeFM\': VARA FM is refused', async () => {
    const a = { name: 'old-vara', port: 9992, kiss: 9996, http: 3481 };
    const b = { name: 'old-varde', port: 9998, kiss: 9997, http: 3482 };
    const fa = fakeModem(a.port, VARDE_REPLY);
    const fb = fakeModem(b.port, VARA_REPLY);
    startOrtoo(a, { modem: 'VARA FM' });
    startOrtoo(b, { modem: 'VardeFM' });
    try {
      await waitFor(() => a.state && a.state.vara === 'online', 6000, 'a online').catch(() => null);
      await waitFor(() => b.state && b.state.varaError, 6000, 'b refused').catch(() => null);
      await sleep(1000);
      check(a.state.modem && a.state.modem.name === 'VardeFM' && a.state.modem.how === 'detected', `Modem 'VARA FM' + VardeFM: ${J(a.state.modem && { name: a.state.modem.name, how: a.state.modem.how })}`);
      check(b.state.vara === 'offline' && b.state.varaError === VARA_MSG(b.port) && J(sent(fb)) === '["VERSION"]',
        `Modem 'VardeFM' + VARA FM: ${b.state.vara}, ${J(b.state.varaError)}, sent ${J(sent(fb))}`);
      const sa = (await api(a, 'GET', '/api/settings')).json || {};
      const sb = (await api(b, 'GET', '/api/settings')).json || {};
      check(sa.modem === 'auto' && sb.modem === 'auto', `settings.modem: ${J(sa.modem)}, ${J(sb.modem)}`);
    } finally { await stopOrtoo(a); await stopOrtoo(b); fa.stop(); fb.stop(); }
  });

  await scenario('settings-switch', 'VARA FM refused, then Settings → VardeFM\'s ports: online, and the refusal\'s retry doesn\'t drop it', async () => {
    const st = { name: 'settings-switch', port: 9940, kiss: 9944, http: 3484 };
    const fa = fakeModem(9940, VARA_REPLY);
    const fb = fakeModem(9942, VARDE_REPLY);
    const k = fakeKiss(9944);
    startOrtoo(st, {}, { ORTOO_MODEM_REFUSED_RETRY_MS: '3000' });
    try {
      await waitFor(() => st.state && st.state.varaError === VARA_MSG(9940), 8000, 'the refusal');
      const r = await api(st, 'POST', '/api/settings', { varaCmdPort: 9942, varaDataPort: 9943 });
      check(r.status === 200, `Settings → ports 9942 / 9943: ${r.status}`);
      await waitFor(() => st.state && st.state.vara === 'online', 8000, 'VardeFM online');
      const n = st.states.length;
      await sleep(4500); // past the 3 s retry the refusal had set
      const after = st.states.slice(n).map((s) => s.vara);
      check(st.state.vara === 'online' && after.every((v) => v === 'online'), `vara stays online: ${J(after)}`);
      check(fb.conns === 1, `VardeFM command connections: ${fb.conns}`);
      const versions = sent(fb).filter((l) => /^VERSION$/i.test(l)).length;
      check(versions === 1, `VERSION sent to VardeFM: ${versions}`);
    } finally { await stopOrtoo(st); fa.stop(); fb.stop(); k.stop(); }
  });

  await scenario('offline', 'no modem ever detected: VardeFM wording and answers, no VARA FM fallback', async () => {
    const st = { name: 'offline', port: 9950, kiss: 9952, http: 3479 }; // nothing listens on 9950-9952
    startOrtoo(st);
    try {
      await waitFor(() => st.state && st.state.varaError, 8000, 'the connection error');
      await sleep(500);
      const want = 'Nothing is listening on 127.0.0.1:9950 (command port). Is the modem (VardeFM) running? Check the modem host and ports in Settings.';
      check(st.state.varaError === want, `varaError: ${J(st.state.varaError)}`);
      check(sys(st, /./).length === 1 && sys(st, /./)[0].text === `${want} Retrying every 5 s…`, `log: ${J(sys(st, /./).map((l) => l.text))}`);
      const noKiss = 'Not available on this modem (no KISS port answering at 127.0.0.1:9952)';
      const cq = await api(st, 'POST', '/api/cq', {});
      check(cq.status === 409 && cq.json && cq.json.error === noKiss, `CQ: ${cq.status} ${J(cq.json)}`);
      const bc = await api(st, 'POST', '/api/broadcast', { text: 'anyone' });
      check(bc.status === 409 && bc.json && bc.json.error === noKiss, `Broadcast: ${bc.status} ${J(bc.json)}`);
      const fileTo = await api(st, 'POST', '/api/sendfile', Buffer.from('queued while offline\n'),
        { 'Content-Type': 'application/octet-stream', 'X-Filename': 'off.txt', 'X-To': 'K1PER' });
      check(fileTo.status === 200 && fileTo.json && fileTo.json.queued === true, `Send File with To: ${fileTo.status} ${J(fileTo.json)}`);
      const fileNoTo = await api(st, 'POST', '/api/sendfile', Buffer.from('x\n'), { 'Content-Type': 'application/octet-stream', 'X-Filename': 'x.txt' });
      check(fileNoTo.status === 400 && fileNoTo.json && fileNoTo.json.error === 'Enter the station to send to (To)', `Send File without To: ${fileNoTo.status} ${J(fileNoTo.json)}`);
    } finally { await stopOrtoo(st); }
  });

  await scenario('download-dir', 'a new install (settings.json seeded from settings.default.json): received files go to Documents\\Ortoo\\Received', async () => {
    const seed = JSON.parse(fs.readFileSync(path.join(REPO, 'settings.default.json'), 'utf8'));
    check(!Object.hasOwn(seed, 'downloadDir'), `settings.default.json has no downloadDir (${J(seed.downloadDir)})`);
    const home = path.join(workdir, 'home');
    const docs = path.join(workdir, 'OneDrive', 'Documents');
    const cases = [
      ['Documents under the user profile', { USERPROFILE: home, HOME: home, ORTOO_DOCUMENTS: '' }, path.join(home, 'Documents', 'Ortoo', 'Received')],
      ['ORTOO_DOCUMENTS (the app passes Windows\' Documents folder)', { USERPROFILE: home, HOME: home, ORTOO_DOCUMENTS: docs }, path.join(docs, 'Ortoo', 'Received')],
      ['a hand-edited empty downloadDir', { USERPROFILE: home, HOME: home, ORTOO_DOCUMENTS: '' }, path.join(home, 'Documents', 'Ortoo', 'Received'), { downloadDir: '' }],
      ['a hand-edited null downloadDir', { USERPROFILE: home, HOME: home, ORTOO_DOCUMENTS: '' }, path.join(home, 'Documents', 'Ortoo', 'Received'), { downloadDir: null }],
    ];
    for (const [i, [what, env, want, extra = {}]] of cases.entries()) {
      const st = { name: `download-dir-${i}`, http: 3483 };
      st.dir = path.join(workdir, st.name);
      fs.mkdirSync(st.dir, { recursive: true });
      const settingsPath = path.join(st.dir, 'settings.json');
      // As a new install's settings (from settings.default.json), with ports nothing listens on and no log file.
      fs.writeFileSync(settingsPath, JSON.stringify({ ...seed, varaCmdPort: 9956, varaDataPort: 9957, kissPort: 9958, httpPort: st.http, saveLog: false, ...extra }, null, 2));
      const o = fs.openSync(path.join(st.dir, 'server.out'), 'a');
      st.proc = spawn(process.execPath, [SERVER_JS], {
        env: { ...process.env, ORTOO_SETTINGS: settingsPath, PORT: String(st.http), ...env },
        stdio: ['ignore', o, o], windowsHide: true,
      });
      procs.push(st);
      try {
        const r = await waitFor(async () => { const x = await api(st, 'GET', '/api/settings'); return x.status === 200 && x.json; }, 8000, 'the settings');
        check(r.downloadDir === want, `${what}: ${J(r.downloadDir)} (wanted ${J(want)})`);
      } finally { await stopOrtoo(st); }
    }
  });
}

async function main() {
  out(`workdir ${workdir}`);
  let fatal = null;
  try { await run(); } catch (err) { fatal = err; }
  for (const st of procs) await stopOrtoo(st);
  console.log('');
  for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name.padEnd(13)} ${r.title}  (${r.secs} s)`);
  if (fatal) console.log(`ERROR ${fatal.stack}`);
  const passed = results.filter((r) => r.ok).length;
  console.log(`\n${passed} passed, ${results.length - passed} failed (of ${results.length})${!fatal && passed === results.length ? ' - ALL PASS' : ''}`);
  console.log(`logs: ${workdir}`);
  process.exit(!fatal && passed === results.length ? 0 : 1);
}
main();
