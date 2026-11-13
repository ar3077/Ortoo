// stationB.js — test harness that plays the far station on VardeFM sim-pair
// station B (command 127.0.0.1:8310, data 127.0.0.1:8311). Plain Node, no deps.
//
//   node tools/stationB.js [CALLSIGN]      (default N3LO-5)
//
// Every command-port line and data-port chunk is printed with a timestamp.
// Each line typed on stdin is sent on the data port in VARA Chat format:
// "<byteLength> <text>" with no CR/LF.

'use strict';

const net = require('net');

const HOST = '127.0.0.1';
const CMD_PORT = 8310;
const DATA_PORT = 8311;
const CALL = process.argv[2] || 'N3LO-5';

function ts() {
  const d = new Date();
  const p = (n, w = 2) => String(n).padStart(w, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}.${p(d.getMilliseconds(), 3)}`;
}

function out(...parts) { console.log(ts(), ...parts); }

// ---------------------------------------------------------- command port --

const cmd = net.createConnection({ host: HOST, port: CMD_PORT });
let cmdBuf = '';

cmd.on('connect', () => {
  out(`connected to command port ${HOST}:${CMD_PORT}`);
  for (const c of [`MYCALL ${CALL}`, 'LISTEN ON', 'VERSION']) {
    cmd.write(`${c}\r`, 'latin1');
    out('CMD  >', c);
  }
});

cmd.on('data', (chunk) => {
  cmdBuf += chunk.toString('latin1');
  let i;
  while ((i = cmdBuf.search(/[\r\n]/)) !== -1) {
    const line = cmdBuf.slice(0, i).trim();
    cmdBuf = cmdBuf.slice(i + 1);
    if (line) out('CMD  <', line);
  }
});

// ------------------------------------------------------------- data port --

const data = net.createConnection({ host: HOST, port: DATA_PORT });
let rxTotal = 0;

data.on('connect', () => out(`connected to data port ${HOST}:${DATA_PORT}`));

data.on('data', (chunk) => {
  rxTotal += chunk.length;
  out('DATA <', `${chunk.length} bytes (total ${rxTotal})`,
    JSON.stringify(chunk.toString('latin1').slice(0, 80)));
});

// ----------------------------------------------------------------- stdin --

let inBuf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  inBuf += chunk;
  let i;
  while ((i = inBuf.search(/[\r\n]/)) !== -1) {
    const text = inBuf.slice(0, i);
    inBuf = inBuf.slice(i + 1);
    if (!text) continue;
    const frame = `${Buffer.byteLength(text, 'utf8')} ${text}`;
    if (data.writable) {
      data.write(frame, 'utf8');
      out('DATA >', JSON.stringify(frame));
    } else {
      out('DATA > not sent (data port not connected):', JSON.stringify(frame));
    }
  }
});

// -------------------------------------------------------- errors / close --

for (const [name, sock] of [['command', cmd], ['data', data]]) {
  sock.on('error', (err) => out(`ERR  ${name} port: ${err.code || ''} ${err.message}`.trim()));
  sock.on('close', () => out(`${name} port closed`));
}
