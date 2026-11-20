// edge.js — headless Edge for the page tests, and the cleanup after it.
//
//   const { launchEdge } = require('./edge');
//   const edge = launchEdge({ cdp: 9241, profile: path.join(workdir, 'edge') });
//   ...                                   // CDP on http://127.0.0.1:9241
//   const { started, left } = await edge.close();
//
// Cleanup by snapshot: just before Edge is launched, every msedge.exe process
// ID on the machine is noted. close() ends every msedge.exe that wasn't there
// then (Stop-Process -Force, by process ID; never by name), keeps looking for
// a few seconds for any it started late, and reports which are still running.
// Edge's own process tree isn't enough: the launched msedge.exe exits once the
// browser is up, and on some machines taskkill /T leaves the children running.
//
// An Edge (or WebView2) that was running before the test is never touched. One
// started on the machine while the test runs would be, so run the Edge tests
// one at a time, and not while launching Edge yourself.
//
// Off Windows: the launched process is killed, nothing else.

'use strict';

const { spawn, execFileSync } = require('child_process');

const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const WIN = process.platform === 'win32';
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });

function powershell(cmd) {
  return execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', cmd], { encoding: 'utf8', windowsHide: true });
}

// Process IDs of every msedge.exe running now.
function msedgePids() {
  if (!WIN) return [];
  const outText = powershell("Get-CimInstance Win32_Process -Filter \"Name='msedge.exe'\" | ForEach-Object { $_.ProcessId }");
  return outText.split(/\r?\n/).map((l) => Number(l.trim())).filter((n) => Number.isInteger(n) && n > 0);
}

// Ends these process IDs (each must be a number); missing ones are ignored.
function stopPids(pids) {
  if (!pids.length) return;
  try { powershell(`Stop-Process -Id ${pids.map(Number).join(',')} -Force -ErrorAction SilentlyContinue`); } catch { /* gone already */ }
}

// Launches headless Edge with DevTools on `cdp` and its own profile folder.
// Resolves nothing itself: callers wait for http://127.0.0.1:<cdp>/json/list.
function launchEdge({ cdp, profile, args = [] }) {
  const before = new Set(msedgePids());
  const proc = spawn(EDGE, ['--headless=new', '--disable-gpu', `--remote-debugging-port=${cdp}`, `--user-data-dir=${profile}`, ...args, 'about:blank'], { stdio: 'ignore' });
  proc.on('error', () => {}); // no Edge: the caller's wait for its DevTools port times out
  let result = null;
  const close = async () => {
    if (result) return result;
    if (!WIN) {
      try { proc.kill(); } catch { /* gone */ }
      result = { started: [proc.pid], left: [] };
      return result;
    }
    const started = new Set();
    let ours = [];
    for (let i = 0; i < 20; i++) { // up to ~5 s and more: also catches a process Edge starts while it is being ended
      ours = msedgePids().filter((pid) => !before.has(pid));
      if (!ours.length) break;
      ours.forEach((pid) => started.add(pid));
      stopPids(ours);
      await sleep(250);
    }
    result = { started: [...started], left: msedgePids().filter((pid) => !before.has(pid)) };
    return result;
  };
  return { proc, pid: proc.pid, close };
}

module.exports = { EDGE, launchEdge, msedgePids };
