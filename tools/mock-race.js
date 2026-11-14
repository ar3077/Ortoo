// mock-race.js — fake modem for the receive-side DISCONNECTED race.
// Plain Node, no deps. Listens on 127.0.0.1:8320 (command) / 8321 (data), so
// it doesn't clash with VardeFM sim-pair (8300/8301, 8310/8311).
//
//   node tools/mock-race.js <late-tail|truncated|normal> [--http 3020]
//
// Point Ortoo at it with a separate settings file (your settings.json is not
// touched), e.g. a file containing
//   { "callsign": "N0TEST", "varaCmdPort": 8320, "varaDataPort": 8321,
//     "kissHost": "127.0.0.1", "kissPort": 8329,
//     "httpPort": 3020, "saveLog": false, "downloadDir": "<scratch folder>" }
// (kissPort 8329: nothing listens there. Never leave it at the default 8100,
// or a test server could reach your real modem's KISS port and transmit.)
// and start Ortoo with  ORTOO_SETTINGS=<that file> node server.js
// (ortoo-debug.log is then written next to that settings file).
// Start the mock first; Ortoo retries every 5 s if it isn't up yet.
//
// What the mock does:
//   - answers VERSION with "VERSION VardeFM mock" and everything else with OK
//   - once Ortoo has sent LISTEN, asks Ortoo's HTTP API to call N0PEER;
//     answers Ortoo's CONNECT with "CONNECTED <mycall> N0PEER NARROW"
//   - plays the scenario on the data/command ports:
//       late-tail  file frame minus its last 200 bytes, DISCONNECTED,
//                  then the last 200 bytes 200 ms later
//       truncated  the same, but the tail is never sent
//       normal     the whole frame, DISCONNECTED 1 s later
//   - watches Ortoo's message display (SSE /api/events), prints every line,
//     checks it against the expected outcome and exits 0 (PASS) or 1 (FAIL).

'use strict';

const net = require('net');
const http = require('http');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const HOST = '127.0.0.1';
const CMD_PORT = 8320;
const DATA_PORT = 8321;
const PEER = 'N0PEER';
const TAIL = 200;
const SERVER_JS = path.join(__dirname, '..', 'server.js');
const FILE_NAME = 'race-test.json';

const SCENARIOS = ['late-tail', 'truncated', 'normal'];
const scenario = process.argv[2];
const httpArg = process.argv.indexOf('--http');
const HTTP_PORT = httpArg !== -1 ? Number(process.argv[httpArg + 1]) : 3020;
if (!SCENARIOS.includes(scenario)) {
  console.error(`usage: node tools/mock-race.js <${SCENARIOS.join('|')}> [--http PORT]`);
  process.exit(2);
}

const t0 = Date.now();
function out(...parts) { console.log(`+${String(Date.now() - t0).padStart(5)} ms`, ...parts); }

// ------------------------------------------------------- file framing --
// Same approach as stationB.js: use Ortoo's own encodeFileFrame() from server.js.

function loadEncoder() {
  const src = fs.readFileSync(SERVER_JS, 'utf8');
  const m = /^function encodeFileFrame\([^)]*\) \{[\s\S]*?^\}/m.exec(src);
  if (!m) throw new Error(`encodeFileFrame() not found in ${SERVER_JS}`);
  // eslint-disable-next-line no-new-func
  return new Function('zlib', `${m[0]}\nreturn encodeFileFrame;`)(zlib);
}

// Deterministic, not-too-compressible JSON (~6 KB) so the frame is well over TAIL bytes.
function makeContent() {
  let seed = 12345;
  const rnd = (n) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
  const word = () => Array.from({ length: 3 + rnd(6) }, () => String.fromCharCode(97 + rnd(26))).join('');
  const rows = Array.from({ length: 80 }, (_, i) => ({ seq: i + 1, call: `K${rnd(10)}${word().toUpperCase().slice(0, 3)}`, note: `${word()} ${word()} ${word()}` }));
  return Buffer.from(JSON.stringify({ test: 'mock-race', rows }, null, 2) + '\n');
}

const content = makeContent();
const { safeName, frame } = loadEncoder()(FILE_NAME, content);
out(`scenario ${scenario}: file ${safeName} ${content.length} B, frame ${frame.length} B`);

// ---------------------------------------------------------- modem ports --

let cmdSock = null;
let dataSock = null;
let mycall = null;
let connectAsked = false;

function sendCmd(line) {
  out('CMD  >', line);
  cmdSock.write(`${line}\r`, 'latin1');
}

function sendData(buf, label) {
  out(`DATA > ${buf.length} B (${label})`);
  dataSock.write(buf);
}

const cmdServer = net.createServer((sock) => {
  if (cmdSock) { sock.destroy(); return; }
  cmdSock = sock;
  out('Ortoo connected to the command port');
  let buf = '';
  sock.setEncoding('latin1');
  sock.on('data', (chunk) => {
    buf += chunk;
    let i;
    while ((i = buf.search(/[\r\n]/)) !== -1) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (line) onCmd(line);
    }
  });
  sock.on('error', () => {});
  sock.on('close', () => out('command port closed by Ortoo'));
});

const dataServer = net.createServer((sock) => {
  if (dataSock) { sock.destroy(); return; }
  dataSock = sock;
  out('Ortoo connected to the data port');
  sock.on('data', (chunk) => out(`DATA < ${chunk.length} B`));
  sock.on('error', () => {});
});

function onCmd(line) {
  out('CMD  <', line);
  const [word, ...rest] = line.split(/\s+/);
  switch (word.toUpperCase()) {
    case 'VERSION': return sendCmd('VERSION VardeFM mock');
    case 'MYCALL': mycall = rest[0]; return sendCmd('OK');
    case 'LISTEN':
      sendCmd('OK');
      if (!connectAsked) { connectAsked = true; setTimeout(askConnect, 200); }
      return undefined;
    case 'CONNECT':
      sendCmd('OK');
      return setTimeout(() => { sendCmd(`CONNECTED ${mycall || rest[0]} ${PEER} NARROW`); setTimeout(play, 300); }, 100);
    default: return sendCmd('OK');
  }
}

function askConnect() {
  const body = JSON.stringify({ callsign: PEER });
  const req = http.request({ host: HOST, port: HTTP_PORT, path: '/api/connect', method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) } }, (res) => {
    res.resume();
    out(`HTTP POST /api/connect → ${res.statusCode}`);
  });
  req.on('error', (err) => { out(`ERR  POST /api/connect: ${err.message}`); finish(); });
  req.end(body);
}

// ------------------------------------------------------------ scenarios --

let playedAt = 0;

function play() {
  playedAt = Date.now();
  if (scenario === 'normal') {
    sendData(frame, 'whole frame');
    setTimeout(() => sendCmd('DISCONNECTED'), 1000);
    setTimeout(finish, 1000 + 4000);
    return;
  }
  const head = frame.subarray(0, frame.length - TAIL);
  const tail = frame.subarray(frame.length - TAIL);
  sendData(head, `frame minus last ${TAIL} B`);
  // A short gap so the head is in Ortoo before DISCONNECTED (separate sockets).
  setTimeout(() => {
    sendCmd('DISCONNECTED');
    if (scenario === 'late-tail') setTimeout(() => sendData(tail, `last ${TAIL} B, after DISCONNECTED`), 200);
  }, 100);
  setTimeout(finish, 100 + 4000);
}

// ------------------------------------------------- watch Ortoo's display --

const seen = []; // log entries after the scenario started

function watchOrtoo() {
  const req = http.get({ host: HOST, port: HTTP_PORT, path: '/api/events' }, (res) => {
    let buf = '';
    res.setEncoding('utf8');
    res.on('data', (chunk) => {
      buf += chunk;
      let i;
      while ((i = buf.indexOf('\n\n')) !== -1) {
        const block = buf.slice(0, i);
        buf = buf.slice(i + 2);
        const ev = /^event: (.*)$/m.exec(block);
        const data = /^data: (.*)$/m.exec(block);
        if (!ev || !data || ev[1] !== 'log') continue;
        const e = JSON.parse(data[1]);
        const who = e.kind === 'rx' ? `RX from ${e.peer || '(no peer)'}` : e.kind.toUpperCase();
        out(`ORTOO ${who}: ${JSON.stringify(e.text).slice(0, 160)}`);
        if (playedAt) seen.push(e);
      }
    });
  });
  req.on('error', () => setTimeout(watchOrtoo, 500)); // Ortoo not up yet
}

// ----------------------------------------------------------------- verdict --

function finish() {
  const saved = seen.find((e) => e.kind === 'sys' && /^Received file /.test(e.text));
  const incomplete = seen.filter((e) => e.kind === 'sys' && /incomplete/i.test(e.text));
  const junk = seen.filter((e) => e.kind === 'rx');
  const discIdx = seen.findIndex((e) => e.kind === 'sys' && /^Disconnected/.test(e.text));
  let savedOk = false;
  if (saved && saved.file) {
    try { savedOk = fs.readFileSync(saved.file).equals(content); } catch { /* not readable */ }
  }

  const checks = [];
  const check = (ok, what) => checks.push({ ok, what });
  check(junk.length === 0, `no rx/junk text (got ${junk.length})`);
  check(discIdx !== -1, 'a "Disconnected" line is shown');
  if (scenario === 'truncated') {
    check(!saved, 'no file saved');
    check(incomplete.length === 1, `exactly one "incomplete" line (got ${incomplete.length})`);
    check(incomplete.length === 1 && /received \d+ of \d+ bytes/.test(incomplete[0].text), '"received X of Y bytes" wording');
    check(incomplete.length === 1 && seen.indexOf(incomplete[0]) < discIdx, '"incomplete" shown before "Disconnected"');
  } else {
    check(savedOk, `file saved and identical to what was sent${saved && saved.file ? ` (${saved.file})` : ''}`);
    check(incomplete.length === 0, `no "incomplete" line (got ${incomplete.length})`);
    check(!!saved && seen.indexOf(saved) < discIdx, '"Received file" shown before "Disconnected"');
  }

  console.log(`\n=== ${scenario} ===`);
  for (const c of checks) console.log(`  ${c.ok ? 'ok  ' : 'FAIL'}  ${c.what}`);
  const pass = checks.every((c) => c.ok);
  console.log(`  ${pass ? 'PASS' : 'FAIL'}\n`);
  process.exit(pass ? 0 : 1);
}

// ------------------------------------------------------------------ start --

cmdServer.listen(CMD_PORT, HOST, () => out(`command port listening on ${HOST}:${CMD_PORT}`));
dataServer.listen(DATA_PORT, HOST, () => out(`data port listening on ${HOST}:${DATA_PORT}`));
watchOrtoo();
setTimeout(() => { out('ERR  timed out waiting for Ortoo'); finish(); }, 30000);
