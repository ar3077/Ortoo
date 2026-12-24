// fake-pat.js: a stand-in for Pat (the Winlink client) for tools/pat-test.js.
// Never contacts anything: it only answers on the 127.0.0.1 port it is given.
//
// How: the test copies node.exe to <folder>\pat.exe (or another name) and starts
// Ortoo with NODE_OPTIONS=--require <this file>. Every node started from Ortoo
// then loads this file first; in node.exe itself (Ortoo, the test) it does
// nothing. In a copy with any other name it plays Pat and never runs node's
// own main module.
//
// <folder>\behaviour.json (optional) says how it behaves:
//   version  'ok' (default: "pat v1.1.0 (fake) ...") | 'garbage' | 'hang'
//   http     'ok' (default) | 'crash' (exit 2 with a panic line) | 'hang'
//            (never listens) | 'portTaken' (exit 0 with Pat's bind message,
//            as a real Pat does) | 'portTakenOnce' (that the first time only)
//   disconnectClears  false: POST /api/disconnect leaves "connected" as it is
//   statusDelayMs  GET /api/status answers this late (a slow Pat)
//   writeConfig  false: no default config.json at the first start (as Pat writes one, with
//            PAT_MYCALL, when <XDG_CONFIG_HOME>\pat\config.json is missing)
//   ignoreCtrlC  true: a console Ctrl+C does not end it (as a real Pat during a
//            session: the first Ctrl+C only aborts the link)
// <folder>\status.json (optional, read on every GET /api/status): the status.
// <folder>\runs.log: one JSON line per run: args, the XDG_ and PAT_ variables,
//   cwd, whether <XDG_CONFIG_HOME>\pat existed at start; and one line per
//   POST /api/disconnect.
'use strict';
const path = require('path');

if (path.basename(process.execPath).toLowerCase() !== 'node.exe') {
  const fs = require('fs');
  const http = require('http');
  require('module').runMain = () => {}; // node's own main module ("version", "http") is never run
  const dir = path.dirname(process.execPath);
  const B = (() => { try { return JSON.parse(fs.readFileSync(path.join(dir, 'behaviour.json'), 'utf8')); } catch { return {}; } })();
  // node resolved argv[1] to a full path: its name is the word Ortoo passed.
  const args = process.argv.slice(1).map((a, i) => (i === 0 ? path.basename(a) : a));
  const rec = (o) => fs.appendFileSync(path.join(dir, 'runs.log'), `${JSON.stringify({ t: Date.now(), pid: process.pid, ...o })}\n`);
  const env = {};
  for (const [k, v] of Object.entries(process.env)) if (/^(XDG_|PAT_)/i.test(k)) env[k.toUpperCase()] = v;
  const cfgHome = process.env.XDG_CONFIG_HOME;
  rec({ args, env, cwd: process.cwd(), configDirExisted: cfgHome ? fs.existsSync(path.join(cfgHome, 'pat')) : null });

  const statusFile = path.join(dir, 'status.json');
  const status = () => {
    let s = {};
    try { s = JSON.parse(fs.readFileSync(statusFile, 'utf8')); } catch { /* none: idle */ }
    return { active_listeners: [], connected: false, dialing: false, remote_addr: '', http_clients: [], config_hash: 'fake', ...s };
  };
  const hold = () => setInterval(() => {}, 1 << 30);
  if (B.ignoreCtrlC) { process.on('SIGINT', () => rec({ ctrlc: true })); process.on('SIGBREAK', () => {}); }

  if (args[0] === 'version') {
    const v = B.version || 'ok';
    if (v === 'hang') hold();
    else {
      process.stdout.write(v === 'ok' ? 'pat v1.1.0 (fake) windows/386 - go1.24\n' : 'hello there\n');
      process.exit(0);
    }
  } else if (args[0] === 'http') {
    const addr = args[args.indexOf('--addr') + 1] || '';
    const port = Number(addr.split(':').pop());
    let mode = B.http || 'ok';
    if (mode === 'portTakenOnce') {
      const flag = path.join(dir, 'port-taken-done');
      if (fs.existsSync(flag)) mode = 'ok'; else { fs.writeFileSync(flag, ''); mode = 'portTaken'; }
    }
    console.log('2026/12/23 12:00:00 Pat v1.1.0 (fake) starting');
    const cfgFile = cfgHome ? path.join(cfgHome, 'pat', 'config.json') : null;
    if (cfgFile && B.writeConfig !== false && (mode === 'ok' || mode === 'hang') && !fs.existsSync(cfgFile)) {
      fs.mkdirSync(path.dirname(cfgFile), { recursive: true });
      fs.writeFileSync(cfgFile, JSON.stringify({ mycall: process.env.PAT_MYCALL || '', secure_login_password: '', locator: '' }, null, 2));
    }
    if (mode === 'crash') {
      console.error('panic: fake crash for the test');
      process.exit(2);
    } else if (mode === 'portTaken') {
      console.log(`2026/12/23 12:00:00 listen tcp ${addr}: bind: Only one usage of each socket address (protocol/network address/port) is normally permitted.`);
      process.exit(0);
    } else if (mode === 'hang') {
      hold();
    } else {
      const srv = http.createServer((req, res) => {
        const send = (code, body, type = 'application/json') => { res.writeHead(code, { 'Content-Type': type }); res.end(body); };
        if (req.method === 'GET' && req.url === '/api/status') return setTimeout(() => send(200, JSON.stringify(status())), B.statusDelayMs || 0);
        if (req.method === 'POST' && req.url === '/api/disconnect') {
          rec({ disconnect: true });
          if (B.disconnectClears !== false) {
            setTimeout(() => fs.writeFileSync(statusFile, JSON.stringify({ ...status(), connected: false, dialing: false, remote_addr: '' })), 300);
          }
          return send(200, '{}');
        }
        if (req.method === 'GET' && (req.url === '/ui' || req.url === '/ui/config' || req.url === '/')) return send(200, '<!doctype html><title>fake Pat</title>', 'text/html');
        return send(404, '{"error":"not found"}');
      });
      srv.listen(port, addr.split(':')[0] || '127.0.0.1', () => console.log(`2026/12/23 12:00:00 Listening for HTTP on ${addr}`));
    }
  } else {
    console.error(`fake pat: unknown command ${args[0]}`);
    process.exit(1);
  }
}
