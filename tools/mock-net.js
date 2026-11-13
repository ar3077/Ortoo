// mock-net.js — mock VardeFM network of N stations for testing Ortoo, with a
// "who can hear whom" table. Plain Node, no deps.
//
//   node tools/mock-net.js                      default 4-station chain (below)
//   node tools/mock-net.js --config net.json    stations and links from a file
//   node tools/mock-net.js --station N3LO=8400 --station W6ABC=8410 \
//        --hear N3LO,W6ABC [--control 8499] [--rate 4000]
//
// Default network (the store-and-forward test chain; N3LO and N3LO-5 can't
// hear each other):
//     N3LO (8400) <-> W6ABC (8410) <-> W6DEF (8420) <-> N3LO-5 (8430)
//
// Config file:
//   { "control": 8499, "rate": 4000,
//     "stations": { "N3LO": 8400, "W6ABC": 8410, "W6DEF": 8420, "N3LO-5": 8430 },
//     "hear": [["N3LO", "W6ABC"], ["W6ABC", "W6DEF"], ["W6DEF", "N3LO-5"]] }
//
// Each station listens on 127.0.0.1:
//   <port>     command port   (VARA-style text commands, CR-terminated)
//   <port>+1   data port      (raw bytes of the ARQ link)
//   <port>+2   KISS port      (KISS frames: an unconnected frame from one
//                              station goes to every station that hears it)
// Point one Ortoo at each station: its own settings file with varaCmdPort =
// <port>, varaDataPort = <port>+1, its own httpPort and downloadDir, and
// callsign = the station's callsign; start each with
//   ORTOO_SETTINGS=<that file> node server.js
// (Ortoo's debug log, Deliveries list and relay queue go next to that file.)
// Start the mock first; Ortoo retries the modem every 5 s.
//
// The modem behaves like VardeFM:
//   VERSION                  "OK", then "VERSION VardeFM mock-net"
//   MYCALL / LISTEN ON|OFF   OK (LISTEN CQ, CQFRAME: WRONG)
//   CONNECT <me> <call>      OK; CONNECTED <me> <call> NARROW on both ends if
//                            <call> is listening, can hear us and is free;
//                            otherwise DISCONNECTED after CALL_FAIL_MS.
//                            "CONNECT … VIA …": WRONG (VardeFM has no Via).
//   data                     passed to the other end at `rate` bytes/s, with
//                            BUFFER <n> reports to the sender (… BUFFER 0)
//   DISCONNECT               OK; queued data goes first, then DISCONNECTED on both ends
//   ABORT                    OK; DISCONNECTED at once
//   BUSY ON / BUSY OFF       to every other station that hears either end of a link
//
// Control (HTTP on 127.0.0.1:<control>, default 8499), for test scripts:
//   GET  /status                              stations, links, hear table
//   POST /hear  {"a":"W6ABC","b":"W6DEF","up":false}   cut or restore a path
//            (a link in progress over a cut path drops after 1 s)
//   POST /drop  {"from":"W6ABC","to":"N3LO","match":"\u0001ACK","count":1}
//            lose the next <count> data writes from→to containing <match>
//
// Also usable as a module: require('./mock-net').startMockNet(config) → { setHear, drop, stop, events }.

'use strict';

const net = require('net');
const http = require('http');
const { EventEmitter } = require('events');

const HOST = '127.0.0.1';
const CONNECT_DELAY_MS = 400;   // call → CONNECTED
const CALL_FAIL_MS = 2500;      // call → DISCONNECTED when nobody answers
const DISCONNECT_DELAY_MS = 300;
const TICK_MS = 100;

const DEFAULT_CONFIG = {
  control: 8499,
  rate: 4000,
  stations: { N3LO: 8400, W6ABC: 8410, W6DEF: 8420, 'N3LO-5': 8430 },
  hear: [['N3LO', 'W6ABC'], ['W6ABC', 'W6DEF'], ['W6DEF', 'N3LO-5']],
};

function startMockNet(config = DEFAULT_CONFIG, { quiet = false } = {}) {
  const events = new EventEmitter();
  const t0 = Date.now();
  const out = (...parts) => {
    const line = `+${String(((Date.now() - t0) / 1000).toFixed(1)).padStart(7)} s  ${parts.join(' ')}`;
    events.emit('log', line);
    if (!quiet) console.log(line);
  };
  const rate = Number(config.rate) || 4000;
  const servers = [];
  const pairKey = (a, b) => [a, b].sort().join('|');
  const hear = new Set((config.hear || []).map(([a, b]) => pairKey(a.toUpperCase(), b.toUpperCase())));
  const drops = []; // { from, to, match, count }

  // ------------------------------------------------------------ stations --

  const stations = new Map(); // CALL → station
  for (const [call, port] of Object.entries(config.stations)) {
    const st = {
      call: call.toUpperCase(), port: Number(port),
      cmd: null, data: null, kiss: new Set(),
      mycall: null, listen: true,
      link: null,      // the link this station is in
      calling: null,   // { to, timer }
      busy: 0,         // links heard (not ours)
    };
    stations.set(st.call, st);
  }
  const canHear = (a, b) => a !== b && hear.has(pairKey(a.call, b.call));
  const byCall = (call) => {
    const c = String(call || '').toUpperCase();
    for (const st of stations.values()) if (st.call === c || (st.mycall && st.mycall === c)) return st;
    return null;
  };

  function cmdOut(st, line) {
    if (!st.cmd || st.cmd.destroyed) return;
    if (!/^BUFFER /.test(line)) out(`${st.call.padEnd(7)} <`, line); // BUFFER: too many to print
    st.cmd.write(`${line}\r`, 'latin1');
  }

  // ---------------------------------------------------------------- links --
  // link = { a, b, pipes: Map(sender → { to, queue: [Buffer], queued }), ending }

  function hearersOf(link) {
    return [...stations.values()].filter((s) => s !== link.a && s !== link.b && (canHear(s, link.a) || canHear(s, link.b)));
  }

  function setBusy(link, on) {
    for (const s of hearersOf(link)) {
      const was = s.busy;
      s.busy = Math.max(0, s.busy + (on ? 1 : -1));
      if (!was && s.busy) cmdOut(s, 'BUSY ON');
      if (was && !s.busy) cmdOut(s, 'BUSY OFF');
    }
  }

  function linkUp(a, b) {
    const link = { a, b, pipes: new Map([[a, { to: b, queue: [], queued: 0 }], [b, { to: a, queue: [], queued: 0 }]]), ending: false };
    a.link = link;
    b.link = link;
    const line = `CONNECTED ${a.mycall || a.call} ${b.mycall || b.call} NARROW`;
    cmdOut(a, line);
    cmdOut(b, line);
    setBusy(link, true);
    events.emit('connected', { from: a.call, to: b.call });
    out(`LINK    ${a.call} <-> ${b.call} up`);
  }

  function linkDown(link, why) {
    if (link.a.link !== link) return;
    link.a.link = null;
    link.b.link = null;
    cmdOut(link.a, 'DISCONNECTED');
    cmdOut(link.b, 'DISCONNECTED');
    setBusy(link, false);
    events.emit('disconnected', { a: link.a.call, b: link.b.call, why });
    out(`LINK    ${link.a.call} <-> ${link.b.call} down (${why})`);
  }

  const pipesEmpty = (link) => [...link.pipes.values()].every((p) => p.queued === 0);

  // Data flows at `rate` bytes/s per direction; the sender gets BUFFER reports.
  const pump = setInterval(() => {
    const budget = Math.max(1, Math.round((rate * TICK_MS) / 1000));
    for (const st of stations.values()) {
      const link = st.link;
      if (!link || link.a !== st) continue; // each link once
      for (const [sender, p] of link.pipes) {
        if (!p.queued) continue;
        let left = budget;
        while (left > 0 && p.queue.length) {
          const head = p.queue[0];
          const n = Math.min(left, head.length);
          if (p.to.data && !p.to.data.destroyed) p.to.data.write(head.subarray(0, n));
          if (n === head.length) p.queue.shift(); else p.queue[0] = head.subarray(n);
          p.queued -= n;
          left -= n;
        }
        cmdOut(sender, `BUFFER ${p.queued}`);
      }
      if (link.ending === true && pipesEmpty(link)) {
        link.ending = 'done';
        setTimeout(() => linkDown(link, 'disconnect'), DISCONNECT_DELAY_MS);
      }
    }
  }, TICK_MS);

  function onData(st, chunk) {
    const link = st.link;
    if (!link) { out(`${st.call.padEnd(7)} data with no link: ${chunk.length} bytes dropped`); return; }
    const p = link.pipes.get(st);
    const text = chunk.toString('latin1');
    const rule = drops.find((d) => d.count > 0 && d.from === st.call && d.to === p.to.call && text.includes(d.match));
    if (rule) {
      rule.count--;
      out(`DROP    ${st.call} -> ${p.to.call}: ${chunk.length} bytes containing ${JSON.stringify(rule.match)} lost`);
      events.emit('dropped', { from: st.call, to: p.to.call });
      cmdOut(st, `BUFFER ${p.queued + chunk.length}`);
      return;
    }
    p.queue.push(chunk);
    p.queued += chunk.length;
    cmdOut(st, `BUFFER ${p.queued}`);
    const ctrl = text.match(/\x01([A-Z]+(?: [A-Z]+)?)/);
    out(`DATA    ${st.call} -> ${p.to.call}: ${chunk.length} bytes${ctrl ? ` (${ctrl[1]})` : ''}`);
  }

  // ------------------------------------------------------------- commands --

  function onCommand(st, line) {
    out(`${st.call.padEnd(7)} >`, line);
    const [word, ...rest] = line.split(/\s+/);
    switch (word.toUpperCase()) {
      case 'VERSION': cmdOut(st, 'OK'); return cmdOut(st, 'VERSION VardeFM mock-net');
      case 'MYCALL':
        st.mycall = (rest[0] || '').toUpperCase();
        if (st.mycall !== st.call) out(`NOTE    station ${st.call} says MYCALL ${st.mycall}`);
        return cmdOut(st, 'OK');
      case 'LISTEN': {
        const arg = (rest[0] || '').toUpperCase();
        if (arg === 'CQ') return cmdOut(st, 'WRONG');
        st.listen = arg !== 'OFF';
        return cmdOut(st, 'OK');
      }
      case 'CONNECT': {
        if (rest.some((t) => t.toUpperCase() === 'VIA')) return cmdOut(st, 'WRONG');
        if (st.link || st.calling || rest.length < 2) return cmdOut(st, 'WRONG');
        cmdOut(st, 'OK');
        const target = byCall(rest[1]);
        events.emit('call', { from: st.call, to: target ? target.call : rest[1].toUpperCase() });
        const answer = () => target && target.cmd && target.listen && canHear(st, target) && !target.link && !target.calling;
        const timer = setTimeout(() => {
          if (st.calling !== call) return;
          if (answer()) { st.calling = null; linkUp(st, target); return; }
          call.timer = setTimeout(() => {
            if (st.calling !== call) return;
            st.calling = null;
            out(`CALL    ${st.call} -> ${rest[1]}: no answer`);
            events.emit('nocall', { from: st.call, to: rest[1].toUpperCase() });
            cmdOut(st, 'DISCONNECTED');
          }, CALL_FAIL_MS - CONNECT_DELAY_MS);
        }, CONNECT_DELAY_MS);
        const call = { to: rest[1], timer };
        st.calling = call;
        return undefined;
      }
      case 'DISCONNECT':
        cmdOut(st, 'OK');
        if (st.calling) { clearTimeout(st.calling.timer); st.calling = null; return cmdOut(st, 'DISCONNECTED'); }
        if (st.link && !st.link.ending) {
          st.link.ending = true;
          // Queued data goes first (ARQ), at most 10 s.
          const link = st.link;
          setTimeout(() => { if (st.link === link) linkDown(link, 'disconnect (timeout)'); }, 10000);
        }
        return undefined;
      case 'ABORT':
        cmdOut(st, 'OK');
        if (st.calling) { clearTimeout(st.calling.timer); st.calling = null; return cmdOut(st, 'DISCONNECTED'); }
        if (st.link) linkDown(st.link, 'abort');
        return undefined;
      case 'CQFRAME': return cmdOut(st, 'WRONG');
      default: return cmdOut(st, 'OK');
    }
  }

  // ---------------------------------------------------------------- KISS --

  // Frames are FEND (C0)-delimited; each complete one is passed on unchanged
  // (C0 <frame> C0) to every KISS client of every station that hears this one.
  function onKiss(st, sock, chunk) {
    sock.kissBuf = Buffer.concat([sock.kissBuf || Buffer.alloc(0), chunk]);
    let end;
    while ((end = sock.kissBuf.indexOf(0xc0)) !== -1) {
      const body = sock.kissBuf.subarray(0, end);
      sock.kissBuf = sock.kissBuf.subarray(end + 1);
      if (!body.length) continue; // FEND FEND, or the opening FEND
      const frame = Buffer.concat([Buffer.from([0xc0]), body, Buffer.from([0xc0])]);
      const to = [...stations.values()].filter((s) => canHear(st, s));
      out(`KISS    ${st.call} -> ${to.map((s) => s.call).join(', ') || '(nobody hears it)'}: ${frame.length} bytes`);
      events.emit('kiss', { from: st.call, to: to.map((s) => s.call), bytes: frame.length });
      for (const s of to) for (const k of s.kiss) k.write(frame);
    }
  }

  // ------------------------------------------------------------- sockets --

  function listen(port, onConn) {
    const srv = net.createServer(onConn);
    srv.on('error', (err) => out(`ERR     port ${port}: ${err.message}`));
    srv.listen(port, HOST);
    servers.push(srv);
  }

  function dropStation(st, why) {
    if (st.calling) { clearTimeout(st.calling.timer); st.calling = null; }
    if (st.link) linkDown(st.link, why);
  }

  for (const st of stations.values()) {
    listen(st.port, (sock) => {
      if (st.cmd) { st.cmd.destroy(); dropStation(st, 'command port replaced'); }
      st.cmd = sock;
      st.listen = true;
      out(`${st.call.padEnd(7)} command port connected`);
      let buf = '';
      sock.setEncoding('latin1');
      sock.on('data', (c) => {
        buf += c;
        let i;
        while ((i = buf.search(/[\r\n]/)) !== -1) {
          const line = buf.slice(0, i).trim();
          buf = buf.slice(i + 1);
          if (line) onCommand(st, line);
        }
      });
      sock.on('error', () => {});
      sock.on('close', () => {
        if (st.cmd !== sock) return;
        st.cmd = null;
        out(`${st.call.padEnd(7)} command port closed`);
        dropStation(st, `${st.call} went away`);
      });
    });
    listen(st.port + 1, (sock) => {
      if (st.data) st.data.destroy();
      st.data = sock;
      sock.on('data', (c) => onData(st, c));
      sock.on('error', () => {});
      sock.on('close', () => { if (st.data === sock) st.data = null; });
    });
    listen(st.port + 2, (sock) => {
      st.kiss.add(sock);
      sock.on('data', (c) => onKiss(st, sock, c));
      sock.on('error', () => {});
      sock.on('close', () => st.kiss.delete(sock));
    });
  }

  // ------------------------------------------------------------- control --

  function setHear(a, b, up) {
    const A = byCall(a);
    const B = byCall(b);
    if (!A || !B) throw new Error(`unknown station ${!A ? a : b}`);
    if (up) hear.add(pairKey(A.call, B.call)); else hear.delete(pairKey(A.call, B.call));
    out(`HEAR    ${A.call} <-> ${B.call} ${up ? 'restored' : 'cut'}`);
    if (!up && A.link && (A.link.b === B || A.link.a === B)) {
      const link = A.link;
      setTimeout(() => { if (A.link === link) linkDown(link, 'path cut'); }, 1000);
    }
  }

  function drop({ from, to, match, count = 1 }) {
    drops.push({ from: String(from).toUpperCase(), to: String(to).toUpperCase(), match: String(match), count: Number(count) || 1 });
    out(`DROP    armed: next ${count} write(s) ${from} -> ${to} containing ${JSON.stringify(match)}`);
  }

  function status() {
    return {
      stations: [...stations.values()].map((s) => ({
        call: s.call, port: s.port, mycall: s.mycall, online: !!s.cmd, listen: s.listen, busy: s.busy > 0,
        link: s.link ? (s.link.a === s ? s.link.b.call : s.link.a.call) : null, calling: s.calling ? s.calling.to : null,
      })),
      hear: [...hear].map((k) => k.split('|')),
    };
  }

  if (config.control) {
    const ctl = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', () => {
        const reply = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
        try {
          const b = body ? JSON.parse(body) : {};
          if (req.method === 'GET' && req.url === '/status') return reply(200, status());
          if (req.method === 'POST' && req.url === '/hear') { setHear(b.a, b.b, !!b.up); return reply(200, { ok: true }); }
          if (req.method === 'POST' && req.url === '/drop') { drop(b); return reply(200, { ok: true }); }
          return reply(404, { error: 'unknown' });
        } catch (err) {
          return reply(400, { error: err.message });
        }
      });
    });
    ctl.listen(Number(config.control), HOST);
    servers.push(ctl);
  }

  out(`mock-net: ${[...stations.values()].map((s) => `${s.call}@${s.port}`).join(', ')}; `
    + `hears: ${[...hear].map((k) => k.replace('|', '<->')).join(', ') || 'nobody'}; ${rate} B/s`
    + `${config.control ? `; control http://${HOST}:${config.control}` : ''}`);

  function stop() {
    clearInterval(pump);
    for (const st of stations.values()) {
      for (const s of [st.cmd, st.data, ...st.kiss]) if (s) s.destroy();
    }
    for (const srv of servers) srv.close();
  }

  return { setHear, drop, status, stop, events, stations };
}

// --------------------------------------------------------------- command line --

function parseArgs(argv) {
  const cfg = { control: DEFAULT_CONFIG.control, rate: DEFAULT_CONFIG.rate, stations: {}, hear: [] };
  let file = null;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const v = argv[i + 1];
    if (a === '--config') { file = v; i++; } else if (a === '--station') {
      const m = /^([^=]+)=(\d+)$/.exec(v || '');
      if (!m) throw new Error(`--station CALL=PORT, got ${v}`);
      cfg.stations[m[1].toUpperCase()] = Number(m[2]);
      i++;
    } else if (a === '--hear') {
      const [x, y] = String(v || '').split(',');
      if (!x || !y) throw new Error(`--hear CALL,CALL, got ${v}`);
      cfg.hear.push([x, y]);
      i++;
    } else if (a === '--control') { cfg.control = Number(v); i++; } else if (a === '--rate') { cfg.rate = Number(v); i++; } else {
      throw new Error(`unknown argument ${a}`);
    }
  }
  if (file) return { ...cfg, ...JSON.parse(require('fs').readFileSync(file, 'utf8')) };
  if (!Object.keys(cfg.stations).length) return { ...DEFAULT_CONFIG, control: cfg.control, rate: cfg.rate };
  return cfg;
}

if (require.main === module) {
  let cfg;
  try { cfg = parseArgs(process.argv.slice(2)); } catch (err) {
    console.error(err.message);
    console.error('usage: node tools/mock-net.js [--config net.json] [--station CALL=PORT ...] [--hear CALL,CALL ...] [--control PORT] [--rate BYTES_PER_S]');
    process.exit(2);
  }
  const mock = startMockNet(cfg);
  process.on('SIGINT', () => { mock.stop(); process.exit(0); });
}

module.exports = { startMockNet, DEFAULT_CONFIG };
