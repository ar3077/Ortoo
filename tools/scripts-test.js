// scripts-test.js — the installed app's scripts in bin\ (release step 2b): for now
// ortoo-stop.ps1 and the parts of ortoo-common.ps1 it uses.
//
//   node tools/scripts-test.js [workdir] [--only name,name]
//
// Everything is scratch: each scenario has its own data folder (ORTOO_SETTINGS
// points into the workdir), its own ports (HTTP 3541, modem 8341 / 8342, KISS
// 8143, a fake rigctld on 4541), and Stop only acts on what that folder's
// run.json / port.txt / station.json name. %LOCALAPPDATA%\Ortoo and any Ortoo or
// modem already running are never touched; if one of the scratch ports is in use,
// the test stops and says so.
//
// The test starts the consoles itself as ortoo-start.ps1 will: Start-Process
// conhost.exe, minimized, running a PowerShell that runs the program (so the
// console holds the wrapper and the program, as the stick bundle's start scripts
// do today), with the inherited "ignore Ctrl+C" flag cleared first; and it
// writes run.json as Start will: {"ortoo"|"modem": {pid, started, exe}}, started
// = the process's StartTime in UTC, round-trip format ("o").
//
// stop          the real modem (C:\apps\vardeFM\target\dist\vardefm.exe, or
//               ORTOO_VARDEFM) keyed through --ptt rigctld to a fake rigctld
//               that logs every line, and Ortoo connected to it. Stop -Quiet:
//               Ortoo first ("shutdown (SIGINT)" in its debug log, gone before the
//               modem's Ctrl+C), then the modem (exit code 0, and a "T 0" after
//               Stop began as rigctld's last line: PTT released by vardefm itself),
//               nothing killed, exit 0, run.json and port.txt gone, consoles gone.
// stop-hung     a stand-in modem that ignores Ctrl+C (it notes when one arrives):
//               killed 5 s after the Ctrl+C, not before; exit 1; the stuck-PTT
//               warning.
// stop-stale    run.json names a live process whose start time differs (its pid
//               was reused) and a pid that is gone: neither is touched, exit 0,
//               run.json removed.
// stop-nothing  an empty data folder: exit 0, "not running".
// stop-fallback no run.json: Ortoo found by port.txt (its pid, running this
//               checkout's server.js), the modem by station.json's cmdPort (the
//               vardefm.exe listening there); both stopped by Ctrl+C, exit 0.

'use strict';

const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');

const REPO = path.join(__dirname, '..');
const SERVER_JS = path.join(REPO, 'server.js');
const STOP_PS1 = path.join(REPO, 'bin', 'ortoo-stop.ps1');
const VARDEFM = process.env.ORTOO_VARDEFM || path.join(REPO, '..', 'vardeFM', 'target', 'dist', 'vardefm.exe');
const args = process.argv.slice(2);
const onlyAt = args.indexOf('--only');
const only = onlyAt >= 0 ? args.splice(onlyAt, 2)[1].split(',') : null;
const workdir = args[0] || fs.mkdtempSync(path.join(os.tmpdir(), 'ortoo-scripts-test-'));
const HTTP = 3541;
const CMD = 8341;
const KISS = 8143;
const RIG = 4541;
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
const t0 = Date.now();
const out = (...p) => console.log(`[${String(((Date.now() - t0) / 1000).toFixed(1)).padStart(5)} s]`, ...p);

const results = [];
let checks;
const check = (ok, what) => { checks.push(!!ok); out(`   ${ok ? 'ok  ' : 'FAIL'} ${what}`); };
const cleanups = [];
async function scenario(name, title, fn) {
  if (only && !only.includes(name)) return;
  out(`--- ${name}: ${title}`);
  checks = [];
  try { await fn(); } catch (err) { check(false, `error: ${err.message}`); }
  while (cleanups.length) { try { await cleanups.pop()(); } catch { /* best effort */ } }
  results.push({ name, title, ok: checks.length > 0 && checks.every(Boolean) });
}

const readText = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return null; } };
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (err) { return err.code === 'EPERM'; } };
async function waitFor(fn, ms) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v || Date.now() > end) return v;
    await sleep(100);
  }
}

// Runs a PowerShell script (Windows PowerShell 5.1, as on a station); env extra.
// -EncodedCommand: "-Command -" would read stdin line by line and break blocks.
function ps(script, env = {}) {
  return new Promise((resolve) => {
    const enc = Buffer.from(script, 'utf16le').toString('base64');
    const p = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', enc],
      { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let so = '';
    let se = '';
    p.stdout.on('data', (d) => { so += d; });
    p.stderr.on('data', (d) => { se += d; });
    p.on('exit', (code) => resolve({ code, out: so, err: se }));
  });
}

// A console as Start will open it: conhost.exe, minimized, running PowerShell,
// which runs the program. Returns { conhost, wrapper, pid, exe, started } of the
// program (want = its exe name).
const LAUNCH = `
$ErrorActionPreference = 'Stop'
Add-Type -Name H -Namespace OrtooTest -MemberDefinition '[DllImport("kernel32.dll")] public static extern bool SetConsoleCtrlHandler(System.IntPtr h, bool add);'
[OrtooTest.H]::SetConsoleCtrlHandler([IntPtr]::Zero, $false) | Out-Null  # children: Ctrl+C on
$c = Start-Process conhost.exe -ArgumentList $env:OT_CMD -WindowStyle Minimized -PassThru
for ($i = 0; $i -lt 150; $i++) {
  $all = @(Get-CimInstance Win32_Process -Property ProcessId, ParentProcessId, Name, ExecutablePath)
  $wrap = $all | Where-Object { $_.ParentProcessId -eq $c.Id -and $_.Name -eq 'powershell.exe' } | Select-Object -First 1
  if ($wrap) {
    $prog = $all | Where-Object { $_.ParentProcessId -eq $wrap.ProcessId -and $_.Name -eq $env:OT_WANT } | Select-Object -First 1
    if ($prog) {
      $gp = Get-Process -Id $prog.ProcessId
      [pscustomobject]@{ conhost = $c.Id; wrapper = $wrap.ProcessId; pid = $prog.ProcessId; exe = $gp.Path;
        started = $gp.StartTime.ToUniversalTime().ToString('o') } | ConvertTo-Json -Compress
      exit 0
    }
  }
  Start-Sleep -Milliseconds 100
}
Write-Error "no $env:OT_WANT under conhost $($c.Id)"
`;
async function launchConsole(programArgs, want, env) {
  const q = (s) => `'${String(s).replace(/'/g, "''")}'`;
  const cmd = `powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "& ${programArgs.map(q).join(' ')}"`;
  const r = await ps(LAUNCH, { ...env, OT_CMD: cmd, OT_WANT: want });
  let info = null;
  try { info = JSON.parse(r.out.trim()); } catch { /* below */ }
  if (!info) throw new Error(`console for ${want} not started: ${(r.err || r.out).trim().slice(0, 300)}`);
  cleanups.push(async () => { for (const p of [info.pid, info.wrapper, info.conhost]) { try { process.kill(p); } catch { /* gone */ } } });
  return info;
}

// The process's start time as run.json holds it (same expression as Start).
async function startedOf(pid) {
  const r = await ps(`(Get-Process -Id ${Number(pid)}).StartTime.ToUniversalTime().ToString('o')`);
  return r.out.trim();
}

function runStop(dataDir, extra = []) {
  return new Promise((resolve) => {
    const at = Date.now();
    const p = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', STOP_PS1, '-Quiet', ...extra], {
      env: { ...process.env, ORTOO_SETTINGS: path.join(dataDir, 'settings.json') }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
    });
    let text = '';
    p.stdout.on('data', (d) => { text += d; });
    p.stderr.on('data', (d) => { text += d; });
    p.on('exit', (code) => {
      fs.writeFileSync(path.join(dataDir, 'stop-output.txt'), text);
      out(`   stop: exit ${code} in ${((Date.now() - at) / 1000).toFixed(1)} s`);
      text.trim().split(/\r?\n/).filter(Boolean).forEach((l) => out(`     | ${l}`));
      resolve({ code, text, at, ms: Date.now() - at });
    });
  });
}

// Notes the moment each pid is gone (polled every 50 ms).
function watchExits(pids) {
  const gone = {};
  const timer = setInterval(() => { for (const p of pids) if (!gone[p] && !alive(p)) gone[p] = Date.now(); }, 50);
  cleanups.push(async () => clearInterval(timer));
  return gone;
}

// Fake rigctld: logs "<ms> <line>" for each line, answers RPRT 0.
function fakeRigctld(port) {
  const lines = [];
  const srv = net.createServer((sock) => {
    lines.push({ at: Date.now(), line: '(connect)' });
    let buf = '';
    sock.on('data', (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        lines.push({ at: Date.now(), line });
        sock.write('RPRT 0\n');
      }
    });
    sock.on('close', () => lines.push({ at: Date.now(), line: '(close)' }));
    sock.on('error', () => {});
  });
  srv.listen(port, '127.0.0.1');
  cleanups.push(async () => srv.close());
  return { lines, cmds: () => lines.filter((l) => !l.line.startsWith('(')) };
}

function getJson(port, p) {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port, path: p, timeout: 2000 }, (res) => {
      let t = '';
      res.on('data', (c) => { t += c; });
      res.on('end', () => { try { resolve(JSON.parse(t)); } catch { resolve(null); } });
    });
    req.on('timeout', () => req.destroy());
    req.on('error', () => resolve(null));
  });
}

function portFree(port) {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.once('error', () => resolve(false));
    s.listen(port, '127.0.0.1', () => s.close(() => resolve(true)));
  });
}

function freshDataDir(name) {
  const dir = path.join(workdir, name);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(path.join(dir, 'files'), { recursive: true });
  return dir;
}

// Ortoo's settings for a scratch station on the scratch ports.
function writeSettings(dir) {
  fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({
    callsign: 'N0STP', varaHost: '127.0.0.1', varaCmdPort: CMD, varaDataPort: CMD + 1, kissHost: '127.0.0.1', kissPort: KISS,
    httpPort: HTTP, listen: false, saveLog: false, downloadDir: path.join(dir, 'files'),
  }, null, 2));
}

// The modem and Ortoo, each in its own console, as Start opens them.
async function startStation(dir) {
  const rig = fakeRigctld(RIG);
  writeSettings(dir);
  const env = { ORTOO_SETTINGS: path.join(dir, 'settings.json') };
  const modem = await launchConsole([VARDEFM, 'modem', '--ptt', `rigctld:127.0.0.1:${RIG}`, '--port', CMD, '--kiss-port', KISS, '--txdelay', '0.25'], 'vardefm.exe', env);
  const modemUp = await waitFor(async () => !(await portFree(CMD)) && rig.lines.length > 0, 15000);
  check(modemUp, `modem up: listening on ${CMD}, PTT connected to the fake rigctld (pid ${modem.pid})`);
  const ortoo = await launchConsole([process.execPath, SERVER_JS], 'node.exe', env);
  const st = await waitFor(async () => { const s = await getJson(HTTP, '/api/state'); return s && s.state && s.state.modem ? s : null; }, 20000);
  check(st && st.state.modem.name === 'VardeFM', `Ortoo up on ${HTTP} and linked to the modem (${st ? st.state.modem.name : 'no answer / no modem'})`);
  const pf = readText(path.join(dir, 'port.txt'));
  check(pf === `${HTTP} ${ortoo.pid}\r\n`, `port.txt names Ortoo (${JSON.stringify(pf)})`);
  return { rig, modem, ortoo };
}

const runJson = (o, m) => JSON.stringify({
  ...(o ? { ortoo: { pid: o.pid, started: o.started, exe: o.exe } } : {}),
  ...(m ? { modem: { pid: m.pid, started: m.started, exe: m.exe } } : {}),
}, null, 2);

async function run() {
  await scenario('stop', 'Stop: Ctrl+C to Ortoo, then to the real modem (PTT released by vardefm), nothing killed', async () => {
    const dir = freshDataDir('stop');
    const { rig, modem, ortoo } = await startStation(dir);
    fs.writeFileSync(path.join(dir, 'run.json'), runJson(ortoo, modem));
    const gone = watchExits([ortoo.pid, modem.pid, ortoo.wrapper, modem.wrapper, ortoo.conhost, modem.conhost]);
    const r = await runStop(dir);
    check(r.code === 0, `exit code 0 (${r.code})`);
    check(!/kill/i.test(r.text), 'nothing killed (no "kill" in the report)');
    const log = readText(path.join(dir, 'ortoo-debug.log')) || '';
    check(/shutdown \(SIGINT\)/.test(log), 'Ortoo\'s debug log: "shutdown (SIGINT)"');
    check(/modem pid \d+ .*exited \(code 0\)/i.test(r.text), 'the report: the modem exited with code 0');
    const last = rig.cmds().slice(-1)[0];
    check(last && last.line === 'T 0' && last.at >= r.at, `rigctld's last line is a "T 0" sent after Stop began (${last ? `${last.line}, ${last.at - r.at} ms after` : 'none'})`);
    check(gone[ortoo.pid] && last && gone[ortoo.pid] <= last.at, 'Ortoo was gone before the modem released PTT (Ortoo first)');
    check(!fs.existsSync(path.join(dir, 'run.json')), 'run.json removed');
    check(!fs.existsSync(path.join(dir, 'port.txt')), 'port.txt removed (by Ortoo, or by Stop after a kill; datadir-test proves Ortoo does)');
    const allGone = await waitFor(() => [ortoo, modem].every((x) => !alive(x.pid) && !alive(x.wrapper) && !alive(x.conhost)), 5000);
    check(allGone, 'both consoles gone (conhost, wrapper, program)');
  });

  await scenario('stop-hung', 'a modem that ignores Ctrl+C is killed 5 s after the Ctrl+C, not before; exit 1', async () => {
    const dir = freshDataDir('stop-hung');
    const mark = path.join(dir, 'got-ctrlc.txt');
    const js = path.join(dir, 'stand-in.js');
    fs.writeFileSync(js, `process.on('SIGINT', () => require('fs').writeFileSync(${JSON.stringify(mark)}, String(Date.now())));\nsetInterval(() => {}, 1000);\n`);
    const standIn = await launchConsole([process.execPath, js], 'node.exe', {});
    fs.writeFileSync(path.join(dir, 'run.json'), runJson(null, standIn));
    const gone = watchExits([standIn.pid]);
    const r = await runStop(dir);
    const got = Number(readText(mark));
    check(got > 0, 'the stand-in got the Ctrl+C (and ignored it)');
    const after = gone[standIn.pid] && got ? gone[standIn.pid] - got : null;
    check(after !== null && after >= 4900 && after < 6500, `killed ${after === null ? '(not at all)' : `${(after / 1000).toFixed(1)} s`} after its Ctrl+C (5 s wanted)`);
    check(r.code === 1, `exit code 1 (${r.code})`);
    check(/killed/i.test(r.text) && /PTT/.test(r.text), 'the report says it was killed, with the PTT warning');
    check(!fs.existsSync(path.join(dir, 'run.json')), 'run.json removed');
  });

  await scenario('stop-stale', 'run.json with a reused pid (other start time) and a gone pid: nothing touched, exit 0', async () => {
    const dir = freshDataDir('stop-stale');
    const sleeper = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { stdio: 'ignore', windowsHide: true });
    cleanups.push(async () => { try { sleeper.kill(); } catch { /* gone */ } });
    const gonePid = await new Promise((resolve) => { const g = spawn(process.execPath, ['-e', '0'], { stdio: 'ignore' }); g.on('exit', () => resolve(g.pid)); });
    const started = await startedOf(sleeper.pid);
    check(/^\d{4}-/.test(started), `the sleeper runs (pid ${sleeper.pid}, started ${started})`);
    fs.writeFileSync(path.join(dir, 'run.json'), JSON.stringify({
      ortoo: { pid: sleeper.pid, started: '2020-01-01T00:00:00.0000000Z', exe: process.execPath },
      modem: { pid: gonePid, started: '2020-01-01T00:00:00.0000000Z', exe: VARDEFM },
    }, null, 2));
    const r = await runStop(dir);
    await sleep(500);
    check(alive(sleeper.pid), 'the process with the reused pid still runs');
    check(r.code === 0, `exit code 0 (${r.code})`);
    check(!/kill|ctrl\+c sent/i.test(r.text), 'no Ctrl+C sent, nothing killed');
    check(!fs.existsSync(path.join(dir, 'run.json')), 'run.json removed');
  });

  await scenario('stop-nothing', 'an empty data folder: exit 0, "not running"', async () => {
    const dir = freshDataDir('stop-nothing');
    const r = await runStop(dir);
    check(r.code === 0, `exit code 0 (${r.code})`);
    check(/not running/i.test(r.text), 'the report says Ortoo is not running');
  });

  await scenario('stop-fallback', 'no run.json: Ortoo found by port.txt, the modem by station.json\'s cmdPort; both stopped by Ctrl+C', async () => {
    const dir = freshDataDir('stop-fallback');
    const { rig, modem, ortoo } = await startStation(dir);
    fs.writeFileSync(path.join(dir, 'station.json'), JSON.stringify({ version: 1, cmdPort: CMD, kissPort: KISS }, null, 2));
    const r = await runStop(dir);
    check(r.code === 0, `exit code 0 (${r.code})`);
    check(!/kill/i.test(r.text), 'nothing killed');
    check(/shutdown \(SIGINT\)/.test(readText(path.join(dir, 'ortoo-debug.log')) || ''), 'Ortoo: "shutdown (SIGINT)"');
    const last = rig.cmds().slice(-1)[0];
    check(last && last.line === 'T 0' && last.at >= r.at, `the modem released PTT after Stop began (${last ? last.line : 'none'})`);
    check(await waitFor(() => !alive(ortoo.pid) && !alive(modem.pid), 3000), 'both gone');
  });
}

async function main() {
  fs.mkdirSync(workdir, { recursive: true });
  let fatal = null;
  try {
    for (const p of [HTTP, CMD, CMD + 1, KISS, RIG]) {
      if (!(await portFree(p))) throw new Error(`port ${p} is in use: stop what uses it, then run this again`);
    }
    if (!fs.existsSync(VARDEFM)) throw new Error(`vardefm.exe not found at ${VARDEFM} (set ORTOO_VARDEFM)`);
    await run();
  } catch (err) { fatal = err; }
  while (cleanups.length) { try { await cleanups.pop()(); } catch { /* best effort */ } }
  console.log('');
  for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name.padEnd(14)} ${r.title}`);
  if (fatal) console.log(`ERROR ${fatal.message}`);
  const passed = results.filter((r) => r.ok).length;
  console.log(`\n${passed} passed, ${results.length - passed} failed (of ${results.length})${!fatal && results.length && passed === results.length ? ' - ALL PASS' : ''}`);
  console.log(`logs: ${workdir}`);
  process.exit(!fatal && results.length && passed === results.length ? 0 : 1);
}
main();
