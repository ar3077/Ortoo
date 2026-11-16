// stationB.js — test harness that plays the far station on VardeFM sim-pair
// station B (command 127.0.0.1:8310, data 127.0.0.1:8311). Plain Node, no deps.
//
//   node tools/stationB.js [CALLSIGN]      (default N3LO-5)
//
// Every command-port line and data-port chunk is printed with a timestamp.
// A typed line not starting with "/" is sent on the data port in VARA Chat
// format: "<byteLength> <text>" with no CR/LF. Type /help for file commands.

'use strict';

const net = require('net');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const HOST = '127.0.0.1';
const CMD_PORT = 8310;
const DATA_PORT = 8311;
const CALL = process.argv[2] || 'N3LO-5';
const TEST_DIR = path.join(__dirname, 'test-files');
const SERVER_JS = path.join(__dirname, '..', 'server.js');

function ts() {
  const d = new Date();
  const p = (n, w = 2) => String(n).padStart(w, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}.${p(d.getMilliseconds(), 3)}`;
}

function out(...parts) { console.log(ts(), ...parts); }

// ------------------------------------------------------- file framing --
//
// Ortoo's VARA Chat file frame:  "<length>#" + rawDEFLATE("<filename>#" + bytes)
// (zlib.deflateRawSync, no zlib header; Ortoo decodes with inflateRawSync and
// takes the filename up to the first "#"). So the two can't drift apart, the
// encoder is Ortoo's own encodeFileFrame(), read from server.js at startup.
// (server.js can't simply be require()d: that would start the app.)

function loadEncoder() {
  const src = fs.readFileSync(SERVER_JS, 'utf8');
  const m = /^function encodeFileFrame\([^)]*\) \{[\s\S]*?^\}/m.exec(src);
  if (!m) throw new Error(`encodeFileFrame() not found in ${SERVER_JS}`);
  // eslint-disable-next-line no-new-func
  return new Function('zlib', `${m[0]}\nreturn encodeFileFrame;`)(zlib);
}

let encodeFileFrame;
try {
  encodeFileFrame = loadEncoder();
  out(`file encoder: encodeFileFrame() from ${SERVER_JS}`);
} catch (err) {
  out(`ERR  ${err.message}; /send is unavailable`);
}

// Decode a frame exactly as Ortoo's receiver does (onDataData + finishRxFile).
function decodeLikeOrtoo(frame) {
  const m = /^(\d{1,9})#/.exec(frame.subarray(0, 12).toString('latin1'));
  if (!m) throw new Error('no "<length>#" prefix');
  const body = frame.subarray(m[0].length);
  if (body.length !== Number(m[1])) throw new Error(`length says ${m[1]}, body is ${body.length}`);
  const payload = zlib.inflateRawSync(body);
  const sep = payload.indexOf(0x23);
  if (sep === -1) throw new Error('no filename separator in payload');
  return { name: payload.subarray(0, sep).toString('utf8'), content: payload.subarray(sep + 1) };
}

// ---------------------------------------------------------- command port --

// Both ports are (re)opened together. If the modem closes or resets either one
// (e.g. sim-pair restarted), both are dropped and retried every RETRY_MS; once
// both are back, MYCALL / LISTEN ON / VERSION go out again and "reconnected" is
// printed.
const RETRY_MS = 5000;
let cmd = null;
let data = null;
let cmdBuf = '';
let linked = false; // an ARQ link is up: set by CONNECTED, cleared by DISCONNECTED
let everUp = false; // both ports have been up at least once
let retryTimer = null;
let announcedDown = false; // "retrying" printed for this outage
let rxTotal = 0;

function sendCmd(c) {
  if (!cmd || !cmd.writable) { out(`CMD  > not sent (command port not connected): ${c}`); return false; }
  cmd.write(`${c}\r`, 'latin1');
  out('CMD  >', c);
  return true;
}

function bothUp() {
  if (!cmd || !data || cmd.connecting || data.connecting || !cmd.writable || !data.writable) return;
  if (everUp) out('reconnected');
  everUp = true;
  announcedDown = false;
}

function connectModem() {
  retryTimer = null;
  cmdBuf = '';
  rxBuf = Buffer.alloc(0);
  linked = false;
  const c = net.createConnection({ host: HOST, port: CMD_PORT });
  const d = net.createConnection({ host: HOST, port: DATA_PORT });
  cmd = c;
  data = d;

  c.on('connect', () => {
    out(`connected to command port ${HOST}:${CMD_PORT}`);
    for (const line of [`MYCALL ${CALL}`, 'LISTEN ON', 'VERSION']) sendCmd(line);
    bothUp();
  });
  c.on('data', (chunk) => {
    cmdBuf += chunk.toString('latin1');
    let i;
    while ((i = cmdBuf.search(/[\r\n]/)) !== -1) {
      const line = cmdBuf.slice(0, i).trim();
      cmdBuf = cmdBuf.slice(i + 1);
      if (!line) continue;
      out('CMD  <', line); // includes BUFFER <n> and DISCONNECTED
      if (/^CONNECTED\b/i.test(line)) linked = true;
      else if (/^DISCONNECTED\b/i.test(line)) linked = false;
    }
  });

  d.on('connect', () => { out(`connected to data port ${HOST}:${DATA_PORT}`); bothUp(); });
  d.on('data', (chunk) => {
    rxTotal += chunk.length;
    out('DATA <', `${chunk.length} bytes (total ${rxTotal})`,
      JSON.stringify(chunk.toString('latin1').slice(0, 80)));
    parseData(chunk);
  });

  for (const [name, sock] of [['command', c], ['data', d]]) {
    sock.on('error', (err) => { if (!announcedDown) out(`ERR  ${name} port: ${err.code || ''} ${err.message}`.trim()); });
    sock.on('close', () => {
      if (sock !== cmd && sock !== data) return; // from an earlier attempt
      if (!announcedDown) out(`${name} port closed`);
      dropAndRetry();
    });
  }
}

// One port went away: close the other too and try both again in RETRY_MS.
function dropAndRetry() {
  if (retryTimer) return;
  linked = false;
  const old = [cmd, data];
  cmd = null;
  data = null;
  for (const s of old) if (s) s.destroy();
  if (!announcedDown) out(`modem not reachable; retrying every ${RETRY_MS / 1000} s`);
  announcedDown = true;
  retryTimer = setTimeout(connectModem, RETRY_MS); // still down: 'close' brings us back here
}

// ------------------------------------------------------------- data port --

// ------------------------------------------------- incoming data frames --
//
// Splits what Ortoo sends into "<length>#<deflate>" files and "<count> <text>"
// messages (<count> in UTF-16 units, as Ortoo counts). Text starting with
// \x01 is an in-session control message (\x01ACK / \x01NACK). Each received
// file is decoded like Ortoo does and answered according to /ack.

let ackMode = 'on'; // on: reply \x01ACK | off: no reply | nack: reply \x01NACK DECODE ERROR
let rxBuf = Buffer.alloc(0);

function utf8BytesForUnits(buf, start, units) {
  let i = start;
  for (let u = 0; u < units;) {
    if (i >= buf.length) return -1;
    const b = buf[i];
    const len = b >= 0xf0 ? 4 : b >= 0xe0 ? 3 : b >= 0xc0 ? 2 : 1;
    if (i + len > buf.length) return -1;
    u += len === 4 ? 2 : 1;
    i += len;
  }
  return i - start;
}

function sendControl(text) {
  const t = `\x01${text}`;
  if (!data || !data.writable) return out('ACK  > not sent (data port not connected):', text);
  data.write(`${t.length} ${t}`, 'utf8');
  return out('ACK  >', text);
}

function onFileFrame(frame) {
  let file;
  try {
    file = decodeLikeOrtoo(frame);
  } catch (err) {
    out(`FILE < ${frame.length} B frame, decode failed: ${err.message}`);
    if (ackMode !== 'off') sendControl('NACK DECODE ERROR incoming file');
    return;
  }
  const crc = zlib.crc32(file.content).toString(16).padStart(8, '0');
  out(`FILE < ${file.name}: ${file.content.length} B (${fmtBytes(file.content.length)}), crc32 ${crc}, frame ${frame.length} B`);
  if (ackMode === 'on') sendControl(`ACK ${crc} ${file.content.length} ${file.name}`);
  else if (ackMode === 'nack') sendControl(`NACK DECODE ERROR ${file.name}`);
  else out('ACK  > none (/ack off)');
}

function parseData(chunk) {
  rxBuf = Buffer.concat([rxBuf, chunk]);
  for (;;) {
    const head = rxBuf.subarray(0, 12).toString('latin1');
    const fm = /^(\d{1,9})#/.exec(head);
    if (fm) {
      const end = fm[0].length + Number(fm[1]);
      if (rxBuf.length < end) return; // rest of the file still on its way
      onFileFrame(rxBuf.subarray(0, end));
      rxBuf = rxBuf.subarray(end);
      continue;
    }
    const pm = /^(\d{1,6}) /.exec(head);
    if (pm) {
      const n = utf8BytesForUnits(rxBuf, pm[0].length, Number(pm[1]));
      if (n === -1) return;
      const text = rxBuf.subarray(pm[0].length, pm[0].length + n).toString('utf8');
      rxBuf = rxBuf.subarray(pm[0].length + n);
      if (text.startsWith('\x01')) out('ACK  <', text.slice(1));
      else out('CHAT <', JSON.stringify(text));
      continue;
    }
    if (/^\d{0,9}$/.test(head)) return; // empty, or count digits without the " "/"#" yet
    out('DATA < unframed, dropped:', JSON.stringify(rxBuf.toString('latin1').slice(0, 80)));
    rxBuf = Buffer.alloc(0);
    return;
  }
}

// --------------------------------------------------------------- commands --

const HELP = [
  'Commands (any other line is sent as chat):',
  '  /send <path>          send a file as one frame',
  '  /send <path> --disc   send a file, then DISCONNECT right away on the command port',
  `  /gen <kb> <name>      create a ~<kb> KB test JSON file in ${TEST_DIR}`,
  '  /disc                 send DISCONNECT',
  '  /ack on|off|nack      reply to received files with \\x01ACK (default), nothing, or \\x01NACK DECODE ERROR',
  '  /chat on|off          CHAT ON/OFF to the modem: VardeFM then reports "SN <dB>" for our session',
  '  /hello                send \\x01ORTOO 1 (marks this station as an Ortoo peer, so Ortoo reports its S/N)',
  '  /snr <dB>             send \\x01SNR <dB>: tell Ortoo how well we hear it ("They hear me")',
  '  /help                 this list',
];

function fmtBytes(n) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(2)} MB`;
}

// A relative path is tried from the current folder, then from tools/test-files.
function resolveFile(p) {
  const candidates = path.isAbsolute(p) ? [p] : [path.resolve(p), path.join(TEST_DIR, p)];
  return candidates.find((c) => fs.existsSync(c) && fs.statSync(c).isFile()) || null;
}

function sendFile(args) {
  if (!linked) return out('ERR  not connected; connect from Ortoo first');
  if (!encodeFileFrame) return out('ERR  /send unavailable: Ortoo encoder could not be loaded');
  const disc = args.includes('--disc');
  const p = args.filter((a) => a !== '--disc').join(' ').replace(/^"(.*)"$/, '$1');
  if (!p) return out('usage: /send <path> [--disc]');
  const file = resolveFile(p);
  if (!file) return out(`ERR  file not found: ${p}`);
  if (!data || !data.writable) return out('ERR  data port not connected; file not sent');

  const bytes = fs.readFileSync(file);
  const { safeName, frame } = encodeFileFrame(path.basename(file), bytes);
  const compressed = frame.length - frame.indexOf(0x23) - 1;

  try {
    const back = decodeLikeOrtoo(frame);
    if (back.name !== safeName || !back.content.equals(bytes)) throw new Error('decoded content differs');
  } catch (err) {
    return out(`ERR  frame failed the Ortoo-style decode check (${err.message}); not sent`);
  }

  out(`FILE > ${safeName}: original ${bytes.length} B (${fmtBytes(bytes.length)}), `
    + `compressed ${compressed} B, writing ${frame.length} B (header "${compressed}#")`);
  data.write(frame, () => out(`FILE > ${safeName}: all ${frame.length} B handed to the data socket`));
  if (disc) sendCmd('DISCONNECT');
}

// Realistic-looking net report; varied enough not to compress to almost nothing.
const FIRST = ['Alice', 'Bob', 'Carlos', 'Dana', 'Eve', 'Frank', 'Grace', 'Hiro', 'Ines', 'Jamal', 'Kim', 'Luis',
  'Maya', 'Noor', 'Omar', 'Priya', 'Quinn', 'Rosa', 'Sam', 'Tariq', 'Uma', 'Vic', 'Wen', 'Yusuf', 'Zoe'];
const CITIES = ['Harrisburg PA', 'Lancaster PA', 'York PA', 'Reading PA', 'Allentown PA', 'Scranton PA', 'Altoona PA',
  'Hagerstown MD', 'Frederick MD', 'Wilmington DE', 'Dover DE', 'Trenton NJ', 'Camden NJ', 'Elmira NY', 'Binghamton NY'];
const TRAFFIC = ['none', 'none', 'none', 'routine', 'welfare', 'priority'];
const WORDS = ('antenna battery generator shelter road closed flooding power restored outage repeater simplex '
  + 'checked supplies water medical team staging area route clear crew deployed relay message received '
  + 'weather wind gusts rain heavy light snow ice bridge traffic county EOC hospital volunteer standby '
  + 'mobile portable base solar backup fuel radio net control logged copy readable signal strong weak').split(' ');
const pick = (a) => a[Math.floor(Math.random() * a.length)];
const rnd = (lo, hi) => lo + Math.floor(Math.random() * (hi - lo + 1));
const letters = (n) => Array.from({ length: n }, () => String.fromCharCode(65 + rnd(0, 25))).join('');
const callsign = () => `${pick(['K', 'N', 'W', 'KA', 'KB', 'KC', 'KD', 'WA', 'WB', 'AA', 'AB'])}${rnd(0, 9)}${letters(rnd(2, 3))}`
  + (Math.random() < 0.3 ? `-${rnd(1, 15)}` : '');
const grid = () => `FN${rnd(0, 2)}${rnd(0, 9)}${String.fromCharCode(97 + rnd(0, 23))}${String.fromCharCode(97 + rnd(0, 23))}`;
const sentence = (n) => Array.from({ length: n }, () => pick(WORDS)).join(' ');

function genFile(args) {
  const kb = Number(args[0]);
  const name = path.basename(String(args[1] || ''));
  if (!Number.isFinite(kb) || kb <= 0 || !name) return out('usage: /gen <kb> <name>');
  const target = kb * 1024;

  const start = new Date(Date.now() - rnd(1, 48) * 3600e3);
  const report = {
    net: `${pick(['Susquehanna Valley', 'Keystone', 'Tri-County', 'Mid-Atlantic'])} ${pick(['ARES', 'RACES', 'Traffic'])} Net`,
    session: `${start.toISOString().slice(0, 10)}-${letters(4)}`,
    frequency_mhz: Number((rnd(144000, 147990) / 1000).toFixed(3)),
    mode: pick(['FM', 'VARA FM', 'VARA FM WIDE']),
    net_control: { callsign: callsign(), name: pick(FIRST), location: pick(CITIES), grid: grid() },
    opened_utc: start.toISOString(),
    summary: sentence(rnd(20, 40)),
    checkins: [],
  };
  const json = () => JSON.stringify(report, null, 2);
  let t = start.getTime();
  // Each check-in is ~350 B of JSON; add in batches, then trim to the target.
  while (Buffer.byteLength(json()) < target) {
    for (let i = 0; i < 20; i++) {
      t += rnd(15, 180) * 1000;
      report.checkins.push({
        seq: report.checkins.length + 1,
        callsign: callsign(),
        name: pick(FIRST),
        location: pick(CITIES),
        grid: grid(),
        time_utc: new Date(t).toISOString(),
        signal: `${rnd(3, 5)}${rnd(5, 9)}`,
        power_w: pick([5, 10, 25, 50, 65, 100]),
        traffic: pick(TRAFFIC),
        message_id: Math.random() < 0.25 ? `${letters(3)}-${rnd(100, 9999)}` : null,
        battery_v: Number((11.5 + Math.random() * 2.4).toFixed(2)),
        comments: sentence(rnd(4, 18)),
      });
    }
  }
  while (report.checkins.length > 1 && Buffer.byteLength(json()) > target) report.checkins.pop();
  report.closed_utc = new Date(t + 300e3).toISOString();
  report.checkin_count = report.checkins.length;

  fs.mkdirSync(TEST_DIR, { recursive: true });
  const file = path.join(TEST_DIR, name);
  const text = json() + '\n';
  fs.writeFileSync(file, text);
  const size = Buffer.byteLength(text);
  let wire = '';
  if (encodeFileFrame) {
    const { frame } = encodeFileFrame(name, Buffer.from(text));
    const compressed = frame.length - frame.indexOf(0x23) - 1;
    wire = `, compressed ${compressed} B (${(100 * compressed / size).toFixed(0)}%), frame ${frame.length} B`;
  }
  out(`GEN  ${file}: ${report.checkins.length} check-ins, ${size} B (${fmtBytes(size)})${wire}`);
}

function runCommand(line) {
  const [word, ...args] = line.trim().split(/\s+/);
  switch (word.toLowerCase()) {
    case '/send': return sendFile(args);
    case '/gen': return genFile(args);
    case '/disc': return sendCmd('DISCONNECT');
    case '/ack': {
      const mode = (args[0] || '').toLowerCase();
      if (!['on', 'off', 'nack'].includes(mode)) return out(`usage: /ack on|off|nack (now ${ackMode})`);
      ackMode = mode;
      return out(`file replies: ${mode === 'on' ? '\\x01ACK' : mode === 'nack' ? '\\x01NACK DECODE ERROR' : 'none'}`);
    }
    case '/chat': {
      const on = (args[0] || '').toLowerCase();
      if (!['on', 'off'].includes(on)) return out('usage: /chat on|off');
      return sendCmd(`CHAT ${on.toUpperCase()}`);
    }
    case '/snr': {
      if (!/^-?\d{1,3}(\.\d)?$/.test(args[0] || '')) return out('usage: /snr <dB>, one decimal at most, e.g. /snr 9.8');
      return sendControl(`SNR ${args[0]}`);
    }
    case '/hello': return sendControl('ORTOO 1');
    case '/help': return HELP.forEach((h) => console.log(h));
    default: return out(`unknown command ${word}; type /help`);
  }
}

// ----------------------------------------------------------------- stdin --

let inBuf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  inBuf += chunk;
  let i;
  while ((i = inBuf.search(/[\r\n]/)) !== -1) {
    const text = inBuf.slice(0, i);
    inBuf = inBuf.slice(i + 1);
    const trimmed = text.trim(); // " /send x" is still a command; chat is sent as typed
    if (!trimmed) continue;
    if (trimmed.startsWith('/')) {
      try { runCommand(trimmed); } catch (err) { out(`ERR  ${err.message}`); }
      continue;
    }
    const frame = `${Buffer.byteLength(text, 'utf8')} ${text}`;
    if (data && data.writable) {
      data.write(frame, 'utf8');
      out('DATA >', JSON.stringify(frame));
    } else {
      out('DATA > not sent (data port not connected):', JSON.stringify(frame));
    }
  }
});

// ------------------------------------------------------------------ start --

connectModem();
