// logio-test.js — the server keeps running while its console is blocked, and
// its log files still get every line, in order (console writes on a worker
// thread; ortoo-debug.log and the chat log kept open, written synchronously).
//
//   node tools/logio-test.js [workdir] [--only name,name]
//
// A fake VardeFM sends numbered "BUFFER n" lines (the server logs each as
// "CMD < BUFFER n"). Test hooks (ORTOO_TEST_HOOKS=1): the modem line
// "ORTOO-TEST-CRASH" throws, "ORTOO-TEST-REJECT" leaves a rejected promise,
// "ORTOO-TEST-STALL <ms>" holds the main thread, "ORTOO-TEST-SIGNAL <name>"
// emits that signal.
//
// Scenarios:
//   stdout-blocked   stdout and stderr on a pipe nobody reads (a console in
//                    Select mode, a stalled reader): 20000 lines; /api/heard
//                    answers within 500 ms throughout, a Connect reaches the modem;
//                    the debug log has every line in order; once read, the console
//                    lines are in order with a "[console: N lines not shown" marker
//   crash-flush      a throw and an unhandled rejection with stdout blocked: exit 1,
//                    the lines before it and the CRASH line (stack) in the debug log
//   exit-flush       a real console Ctrl+C (tools/conpty-run.ps1: the server runs attached to
//                    a pseudoconsole, Ctrl+C typed into it, as Ortoo's Stop will send it) right
//                    after 500 lines: exit 0, every line in the debug log and on the console,
//                    "shutdown (SIGINT)"; and with the console slow at exit (read 300 ms
//                    later): exit 0, all of it
//   no-ipc           a server started with an IPC channel ignores it: a "shutdown" message
//                    and the parent letting go of the channel don't stop it (no Electron)
//   signals          SIGHUP (console window closed) and SIGBREAK run shutdown()
//   chatlog-order    "Save Log File": 1500 lines across a Download folder change go
//                    to the two day files in order, and back to the first one (its file
//                    there already); the write-failure warning once
//                    per failure (again after a success in between)
//   chatlog-release  Save Log File off, or another Download folder: the old Logs
//                    folder can be renamed at once (the file is not held)
//   stall-detector   a 400 ms hold: one "stall" debug line with the delay, how long
//                    before the hold the last line came, and the
//                    lines before it (no earlier stall line among them); a 100 ms
//                    hold: none

const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');
const { fakeVarde } = require('./fake-modems');

const SERVER_JS = path.resolve(__dirname, '..', 'server.js');
const args = process.argv.slice(2);
const onlyAt = args.indexOf('--only');
const only = onlyAt >= 0 ? args[onlyAt + 1].split(',') : null;
const workdir = (args[0] && !args[0].startsWith('--')) ? path.resolve(args[0]) : fs.mkdtempSync(path.join(os.tmpdir(), 'logio-test-'));
fs.mkdirSync(workdir, { recursive: true });

const T0 = Date.now();
const out = (s) => console.log(`[${((Date.now() - T0) / 1000).toFixed(1).padStart(6)} s] ${s}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, ms, what) {
  const end = Date.now() + ms;
  for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) throw new Error(`timed out: ${what}`); await sleep(50); }
}

const results = [];
let checks;
const check = (ok, what) => { checks.push({ ok: !!ok, what }); out(`   ${ok ? 'ok  ' : 'FAIL'} ${what}`); };
async function scenario(name, title, fn) {
  if (only && !only.includes(name)) return;
  out(`--- ${name}: ${title}`);
  checks = [];
  const s0 = Date.now();
  try { await fn(); } catch (err) { check(false, `error: ${err.message}`); }
  for (const st of [...stations]) await stopStation(st);
  results.push({ name, title, ok: checks.length > 0 && checks.every((c) => c.ok), secs: Math.round((Date.now() - s0) / 1000) });
}

async function freePorts(n) {
  for (;;) {
    const base = 20000 + Math.floor(Math.random() * 30000);
    const ok = await Promise.all(Array.from({ length: n }, (_, i) => new Promise((resolve) => {
      const s = net.createServer(); s.once('error', () => resolve(false)); s.listen(base + i, '127.0.0.1', () => s.close(() => resolve(true)));
    })));
    if (ok.every(Boolean)) return base;
  }
}

// HTTP with a timeout; resolves { status, json, ms } or { status: 0, ms } on timeout/error.
function api(st, method, p, body, timeoutMs = 3000) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const data = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const req = http.request({ host: '127.0.0.1', port: st.http, path: p, method, headers: data ? { 'content-type': 'application/json', 'content-length': data.length } : {} }, (res) => {
      let txt = ''; res.setEncoding('utf8'); res.on('data', (d) => { txt += d; });
      res.on('end', () => { let json = null; try { json = JSON.parse(txt); } catch { /* not json */ } resolve({ status: res.statusCode, json, ms: Date.now() - t0 }); });
    });
    req.setTimeout(timeoutMs, () => req.destroy(new Error('timeout')));
    req.on('error', () => resolve({ status: 0, json: null, ms: Date.now() - t0 }));
    if (data) req.write(data);
    req.end();
  });
}

const stations = new Set();
let seq = 0;
// A server and its fake VardeFM. mode: 'blocked' (stdout/stderr pipes nobody reads
// until st.readConsole()), 'read' (read at once). ipc: an IPC channel. ctrlc: run it
// attached to a pseudoconsole (tools/conpty-run.ps1), so st.ctrlc() sends a real console
// Ctrl+C (child.kill('SIGINT') would terminate it without running any handler); st.proc is
// then the helper, whose stdout / stderr are the server's and whose exit code is the server's.
const CONPTY_RUN = path.join(__dirname, 'conpty-run.ps1');
async function startStation({ mode = 'read', ipc = false, ctrlc = false, hooks = false, saveLog = false, env = {} } = {}) {
  const st = { name: `N${++seq}LOG`, dir: path.join(workdir, `st-${seq}`) };
  st.files = path.join(st.dir, 'files');
  fs.mkdirSync(st.files, { recursive: true });
  st.port = await freePorts(3);
  do { st.http = await freePorts(1); } while (st.http >= st.port && st.http <= st.port + 2);
  st.settingsPath = path.join(st.dir, 'settings.json');
  fs.writeFileSync(st.settingsPath, JSON.stringify({
    callsign: 'N0LOG', varaHost: '127.0.0.1', varaCmdPort: st.port, varaDataPort: st.port + 1, kissHost: '127.0.0.1', kissPort: st.port + 2,
    httpPort: st.http, listen: true, modem: 'auto', saveLog, downloadDir: st.files, autoDisconnectAfterFile: false,
  }, null, 2));
  st.debugLog = path.join(st.dir, 'ortoo-debug.log');
  st.fake = fakeVarde(st.port, { goBox: false });
  st.console = '';
  const childEnv = { ...process.env, ORTOO_SETTINGS: st.settingsPath, PORT: String(st.http), ORTOO_TIME_SCALE: '1', ...(hooks ? { ORTOO_TEST_HOOKS: '1' } : {}), ...env };
  st.proc = ctrlc
    ? spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', CONPTY_RUN, process.execPath, SERVER_JS], {
      env: childEnv, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
    })
    : spawn(process.execPath, [SERVER_JS], {
      env: childEnv, stdio: ['ignore', 'pipe', 'pipe', ...(ipc ? ['ipc'] : [])], windowsHide: true,
    });
  st.ctrlc = () => st.proc.stdin.write('ctrlc\n');
  st.exit = new Promise((resolve) => st.proc.on('exit', (code, signal) => resolve({ code, signal, at: Date.now() })));
  st.readConsole = () => {
    if (st.reading) return;
    st.reading = true;
    for (const s of [st.proc.stdout, st.proc.stderr]) { s.setEncoding('utf8'); s.on('data', (d) => { st.console += d; }); s.resume(); }
  };
  if (mode === 'read') st.readConsole(); else { st.proc.stdout.pause(); st.proc.stderr.pause(); }
  stations.add(st);
  await waitFor(async () => (await api(st, 'GET', '/api/heard', undefined, 1000)).status === 200, 15000, `${st.name} HTTP`);
  await waitFor(() => !!st.fake.sock, 15000, `${st.name} modem connection`);
  await waitFor(() => debugText(st).includes('CMD < VERSION VardeFM'), 15000, `${st.name} modem detected`);
  return st;
}
async function stopStation(st) {
  stations.delete(st);
  if (st.proc.exitCode === null && st.proc.signalCode === null) { st.readConsole(); st.proc.kill(); await st.exit; }
  st.fake.stop();
}
const debugText = (st) => { try { return fs.readFileSync(st.debugLog, 'latin1'); } catch { return ''; } };
const bufferNums = (text) => [...text.matchAll(/CMD < BUFFER (\d+)/g)].map((m) => Number(m[1]));
const inOrder = (nums, n) => nums.length === n && nums.every((v, i) => v === i + 1);
const describe = (nums, n) => `${nums.length} of ${n}${nums.length ? `, first ${nums[0]}, last ${nums[nums.length - 1]}` : ''}${nums.some((v, i) => i && v <= nums[i - 1]) ? ', OUT OF ORDER' : ''}`;

// n numbered BUFFER lines, in chunks, so they arrive as a stream.
async function sendBuffers(st, from, to, chunk = 200) {
  for (let i = from; i <= to; i += chunk) {
    const lines = [];
    for (let k = i; k < Math.min(to + 1, i + chunk); k++) lines.push(`BUFFER ${k}\r`);
    st.fake.sock.write(lines.join(''));
    await sleep(5);
  }
}

async function run() {
  out(`workdir ${workdir}`);

  await scenario('stdout-blocked', 'stdout/stderr on a pipe nobody reads: the server keeps answering; the debug log gets every line in order; the console catches up with a marker', async () => {
    const st = await startStation({ mode: 'blocked' });
    const N = 20000;
    let maxMs = 0; let failed = 0; let polling = true;
    const poller = (async () => {
      while (polling) { const r = await api(st, 'GET', '/api/heard', undefined, 2000); if (r.status !== 200) failed++; maxMs = Math.max(maxMs, r.ms); await sleep(100); }
    })();
    await sendBuffers(st, 1, N);
    const c0 = Date.now();
    const r = await api(st, 'POST', '/api/connect', { callsign: 'K1PER' }, 3000);
    await waitFor(() => st.fake.connects.length > 0, 3000, 'CONNECT').catch(() => null);
    const connectMs = st.fake.connects.length ? st.fake.connects[0].at - c0 : -1;
    await waitFor(() => debugText(st).includes(`CMD < BUFFER ${N}`), 30000, `BUFFER ${N} in the debug log`).catch(() => null);
    await sleep(500);
    polling = false;
    await poller;
    check(failed === 0 && maxMs < 500, `/api/heard every 100 ms while the console is blocked: slowest ${maxMs} ms, ${failed} without an answer (wanted < 500 ms, none)`);
    check(r.status === 200 && connectMs >= 0 && connectMs < 1000, `Connect: ${r.status}, CONNECT at the modem ${connectMs} ms later`);
    const nums = bufferNums(debugText(st));
    check(inOrder(nums, N), `debug log: BUFFER lines ${describe(nums, N)}`);
    st.readConsole();
    await sleep(3000);
    const shown = bufferNums(st.console);
    const markers = [...st.console.matchAll(/\[console: (\d+) lines? not shown/g)].map((m) => Number(m[1]));
    const dropped = markers.reduce((a, b) => a + b, 0);
    check(shown.every((v, i) => !i || v > shown[i - 1]), `console: ${shown.length} BUFFER lines, in order`);
    check(markers.length >= 1 && shown.length + dropped >= N, `console: ${markers.length} "not shown" marker(s), ${dropped} lines; shown ${shown.length} + not shown >= ${N}`);
    check(shown.length && shown[shown.length - 1] === N, `console: the last line shown is BUFFER ${shown[shown.length - 1]} (the newest kept)`);
  });

  await scenario('crash-flush', 'a throw / an unhandled rejection with stdout blocked: exit 1, the lines before it and the CRASH line in the debug log', async () => {
    for (const [hook, origin] of [['ORTOO-TEST-CRASH', 'uncaughtException'], ['ORTOO-TEST-REJECT', 'unhandledRejection']]) {
      const st = await startStation({ mode: 'blocked', hooks: true });
      await sendBuffers(st, 1, 3000);
      st.fake.say(hook);
      const ex = await Promise.race([st.exit, sleep(10000).then(() => null)]);
      check(ex && ex.code === 1, `${hook}: ${ex ? `exit code ${ex.code}` : 'still running after 10 s'}`);
      const text = debugText(st);
      check(inOrder(bufferNums(text), 3000), `${hook}: debug log BUFFER lines ${describe(bufferNums(text), 3000)}`);
      const crashAt = text.lastIndexOf('CRASH');
      check(crashAt > text.lastIndexOf('CMD < BUFFER 3000') && new RegExp(`CRASH \\(${origin}\\)[^\\n]*test ${hook === 'ORTOO-TEST-CRASH' ? 'crash' : 'rejection'}`).test(text) && /\n\s+at /.test(text.slice(crashAt)),
        `${hook}: "CRASH (${origin})" with the stack after the last line: ${JSON.stringify(text.slice(crashAt, crashAt + 120))}`);
      await stopStation(st);
    }
  });

  await scenario('exit-flush', 'a real console Ctrl+C right after 500 lines: exit 0; every line in the debug log and on the console', async () => {
    const st = await startStation({ mode: 'read', ctrlc: true });
    await sendBuffers(st, 1, 500, 100);
    await waitFor(() => debugText(st).includes('CMD < BUFFER 500'), 5000, 'BUFFER 500 in the debug log');
    st.ctrlc();
    const ex = await Promise.race([st.exit, sleep(8000).then(() => null)]);
    await sleep(300);
    check(ex && ex.code === 0, `exit ${ex ? ex.code : 'none within 8 s'}`);
    check(inOrder(bufferNums(debugText(st)), 500) && /shutdown \(SIGINT\)/.test(debugText(st)), `debug log: ${describe(bufferNums(debugText(st)), 500)}; "shutdown (SIGINT)" ${/shutdown \(SIGINT\)/.test(debugText(st)) ? 'there' : 'missing'}`);
    check(inOrder(bufferNums(st.console), 500) && /shutdown \(SIGINT\)/.test(st.console), `console: ${describe(bufferNums(st.console), 500)}; "shutdown (SIGINT)" ${/shutdown \(SIGINT\)/.test(st.console) ? 'there' : 'missing'}`);
    // The console slow at exit (its reader paused, 3000 lines waiting): the exit waits for it.
    const st2 = await startStation({ mode: 'blocked', ctrlc: true });
    await sendBuffers(st2, 1, 3000, 200);
    await waitFor(() => debugText(st2).includes('CMD < BUFFER 3000'), 10000, 'BUFFER 3000 in the debug log');
    st2.ctrlc();
    setTimeout(() => st2.readConsole(), 300);
    const ex2 = await Promise.race([st2.exit, sleep(8000).then(() => null)]);
    await sleep(300);
    const shown = bufferNums(st2.console);
    check(ex2 && ex2.code === 0, `console read only 300 ms after the Ctrl+C: exit ${ex2 ? ex2.code : 'none within 8 s'}`);
    check(inOrder(shown, 3000) && /shutdown \(SIGINT\)/.test(st2.console), `that console: ${describe(shown, 3000)}; "shutdown (SIGINT)" ${/shutdown \(SIGINT\)/.test(st2.console) ? 'there' : 'missing'}`);
  });

  await scenario('no-ipc', 'started with an IPC channel: a "shutdown" message and the parent letting go of the channel don\'t stop the server', async () => {
    const st = await startStation({ mode: 'read', ipc: true });
    const stopped = () => /shutdown \(/.test(debugText(st));
    st.proc.send({ type: 'shutdown' });
    await sleep(1500);
    let alive = st.proc.exitCode === null && (await api(st, 'GET', '/api/heard', undefined, 1000).catch(() => ({}))).status === 200;
    check(alive && !stopped(), `after a "shutdown" message: ${alive ? 'still answering' : 'stopped'}${stopped() ? ', "shutdown (" in the debug log' : ''}`);
    st.proc.disconnect();
    await sleep(1500);
    alive = st.proc.exitCode === null && (await api(st, 'GET', '/api/heard', undefined, 1000).catch(() => ({}))).status === 200;
    check(alive && !stopped(), `after the channel is let go: ${alive ? 'still answering' : 'stopped'}${stopped() ? ', "shutdown (" in the debug log' : ''}`);
    await stopStation(st);
  });

  await scenario('chatlog-release', 'the chat log file is let go: Save Log File off, or another Download folder -> the old Logs folder can be renamed at once', async () => {
    const st = await startStation({ saveLog: true });
    const logs = path.join(st.files, 'Logs');
    const rename = () => { try { fs.renameSync(logs, `${logs}-moved`); fs.renameSync(`${logs}-moved`, logs); return 'ok'; } catch (err) { return err.code || err.message; } };
    for (let i = 1; i <= 10; i++) st.fake.say(`KEEP-${i}`);
    await waitFor(() => fs.existsSync(logs) && fs.readdirSync(logs).some((f) => /\.log$/.test(f) && /KEEP-10/.test(fs.readFileSync(path.join(logs, f), 'utf8'))), 5000, 'KEEP-10 in the log').catch(() => null);
    let r = await api(st, 'POST', '/api/settings', { saveLog: false });
    check(r.status === 200, `Save Log File off: ${r.status}`);
    check(rename() === 'ok', `Logs renamed right after Save Log File off: ${rename()}`);
    r = await api(st, 'POST', '/api/settings', { saveLog: true });
    for (let i = 11; i <= 20; i++) st.fake.say(`KEEP-${i}`);
    await sleep(500);
    const second = path.join(st.dir, 'files2');
    fs.mkdirSync(second, { recursive: true });
    r = await api(st, 'POST', '/api/settings', { downloadDir: second });
    check(r.status === 200, `Download folder changed: ${r.status}`);
    check(rename() === 'ok', `the old Logs renamed right after the Download folder change: ${rename()}`);
  });

  await scenario('signals', 'SIGHUP (console window closed) and SIGBREAK (Ctrl+Break) run shutdown(): exit 0, "shutdown (SIGHUP)" in the debug log', async () => {
    for (const sig of ['SIGHUP', 'SIGBREAK']) {
      const st = await startStation({ hooks: true });
      st.fake.say(`ORTOO-TEST-SIGNAL ${sig}`);
      const ex = await Promise.race([st.exit, sleep(8000).then(() => null)]);
      check(ex && ex.code === 0 && new RegExp(`shutdown \\(${sig}\\)`).test(debugText(st)), `${sig}: exit ${ex ? ex.code : 'none within 8 s'}; "shutdown (${sig})" ${new RegExp(`shutdown \\(${sig}\\)`).test(debugText(st)) ? 'in the debug log' : 'missing'}`);
      await stopStation(st);
    }
  });

  await scenario('chatlog-order', '"Save Log File": 1500 lines across a Download folder change, in order; the write-failure warning once per failure', async () => {
    const st = await startStation({ saveLog: true });
    // Distinct unknown lines: each is a "Modem reports: ..." entry in the chat log.
    const say = async (from, to) => { for (let i = from; i <= to; i++) { st.fake.say(`NOTE-${i}`); if (i % 100 === 0) await sleep(20); } };
    const logLines = (dir) => {
      const d = path.join(dir, 'Logs');
      const files = fs.existsSync(d) ? fs.readdirSync(d).filter((f) => /\.log$/.test(f)) : [];
      return files.flatMap((f) => [...fs.readFileSync(path.join(d, f), 'utf8').matchAll(/Modem reports: NOTE-(\d+)/g)].map((m) => Number(m[1])));
    };
    await say(1, 750);
    await waitFor(() => logLines(st.files).includes(750), 5000, 'NOTE-750 in the first log').catch(() => null);
    const second = path.join(st.dir, 'files2');
    fs.mkdirSync(second, { recursive: true });
    const r = await api(st, 'POST', '/api/settings', { downloadDir: second });
    check(r.status === 200, `Download folder changed: ${r.status}`);
    await say(751, 1500);
    await waitFor(() => logLines(second).includes(1500), 5000, 'NOTE-1500 in the second log').catch(() => null);
    const a = logLines(st.files); const b = logLines(second);
    check(b.length === 750 && b.every((v, i) => v === i + 751), `second folder: ${b.length} lines, ${b[0]}..${b[b.length - 1]}`);
    // Back to the first folder, whose day file is there already: the lines go there again.
    await api(st, 'POST', '/api/settings', { downloadDir: st.files });
    await say(1501, 1550);
    await waitFor(() => logLines(st.files).includes(1550), 5000, 'NOTE-1550 in the first log again').catch(() => null);
    const a2 = logLines(st.files);
    const want = [...Array.from({ length: 750 }, (_, i) => i + 1), ...Array.from({ length: 50 }, (_, i) => i + 1501)];
    check(JSON.stringify(a2) === JSON.stringify(want) && logLines(second).length === 750,
      `first folder: ${a2.length} lines (wanted 1..750 then 1501..1550); second folder still ${logLines(second).length}`);
    // Logs made a file: writes fail (warn once), then work again, then fail again (warn again).
    const third = path.join(st.dir, 'files3');
    fs.mkdirSync(third, { recursive: true });
    fs.writeFileSync(path.join(third, 'Logs'), 'not a folder');
    await api(st, 'POST', '/api/settings', { downloadDir: third });
    await say(1551, 1555);
    await sleep(500);
    fs.unlinkSync(path.join(third, 'Logs'));
    await say(1556, 1557);
    await waitFor(() => logLines(third).includes(1557), 3000, 'NOTE-1557 after the fix').catch(() => null);
    const ok1 = logLines(third).includes(1557);
    fs.rmSync(path.join(third, 'Logs'), { recursive: true, force: true });
    fs.writeFileSync(path.join(third, 'Logs'), 'not a folder again');
    await say(1558, 1560);
    await sleep(800);
    const st2 = await api(st, 'GET', '/api/state');
    const warns = ((st2.json && st2.json.log) || []).filter((l) => /Could not write the log file/.test(l.text)).length;
    check(ok1 && warns === 2, `log writes work again after the fix (${ok1}); "Could not write the log file" shown ${warns} times (wanted 2: one per failure)`);
  });

  await scenario('stall-detector', 'a 400 ms hold: one "stall" debug line with the delay, "last line N s before" and the lines before it (no earlier stall line among them); a 100 ms hold: none', async () => {
    const st = await startStation({ hooks: true });
    await sleep(1500);
    st.fake.say('BUFFER 7');
    st.fake.say('ORTOO-TEST-STALL 400');
    await sleep(1500);
    // Only the stalls the hooks made (a busy machine may add others).
    const stallLines = () => debugText(st).split(/\r?\n/).filter((l) => /\] stall: /.test(l) && /CMD < ORTOO-TEST-STALL/.test(l));
    let stalls = stallLines();
    const m = stalls[0] && stalls[0].match(/held up (\d+) ms/);
    check(stalls.length === 1 && m && Number(m[1]) >= 350 && Number(m[1]) < 1000, `400 ms hold: ${stalls.length} stall line(s): ${stalls[0] || '(none)'}`);
    check(stalls[0] && /CMD < ORTOO-TEST-STALL 400/.test(stalls[0]) && /BUFFER 7/.test(stalls[0]), 'the stall line lists the lines before it');
    const lastBefore = (l) => { const x = l && /; last line (\d+\.\d) s before;/.exec(l); return x ? Number(x[1]) : null; };
    check(lastBefore(stalls[0]) !== null && lastBefore(stalls[0]) <= 0.2, `the stall line says how long before the hold the last line came (0.0 here): ${lastBefore(stalls[0])}`);
    st.fake.say('ORTOO-TEST-STALL 100');
    await sleep(1500);
    stalls = stallLines();
    check(stalls.length === 1, `100 ms hold: no new stall line (${stalls.length} in all)`);
    // A second hold: its "lines before it" don't quote the first stall line.
    st.fake.say('ORTOO-TEST-STALL 400');
    await sleep(1500);
    stalls = stallLines();
    const quoted = (l) => (l || '').split('; the lines before it: ')[1] || '';
    check(stalls.length === 2 && !/stall: /.test(quoted(stalls[1])), `second 400 ms hold: the earlier stall line not among the lines before it: ${quoted(stalls[1]).slice(0, 300)}`);
    // A hold 3 s after the last line (no line just before it): "last line 3.x s before".
    st.fake.say('ORTOO-TEST-STALL-AFTER 3000 400');
    await sleep(5000);
    stalls = stallLines();
    const after = lastBefore(stalls[2]);
    check(stalls.length === 3 && after !== null && after >= 2.8 && after <= 3.6, `a hold 3 s after the last line: "last line ${after} s before" (2.8-3.6): ${(stalls[2] || '(none)').slice(0, 200)}`);
  });
}

async function main() {
  let fatal = null;
  try { await run(); } catch (err) { fatal = err; }
  for (const st of [...stations]) await stopStation(st);
  console.log('');
  for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name.padEnd(16)} ${r.title}  (${r.secs} s)`);
  if (fatal) console.log(`ERROR ${fatal.stack}`);
  const passed = results.filter((r) => r.ok).length;
  console.log(`\n${passed} passed, ${results.length - passed} failed (of ${results.length})${!fatal && passed === results.length ? ' - ALL PASS' : ''}`);
  console.log(`logs: ${workdir}`);
  process.exit(!fatal && passed === results.length ? 0 : 1);
}
main();
