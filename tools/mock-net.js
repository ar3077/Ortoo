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
//   { "control": 8499, "rate": 4000, "airScale": 1,
//     "stations": { "N3LO": 8400, "W6ABC": 8410, "W6DEF": 8420, "N3LO-5": 8430 },
//     "hear": [["N3LO", "W6ABC"], ["W6ABC", "W6DEF"], ["W6DEF", "N3LO-5"]] }
//
// Each station listens on 127.0.0.1:
//   <port>     command port   (VARA-style text commands, CR-terminated)
//   <port>+1   data port      (raw bytes of the ARQ link)
//   <port>+2   KISS port      (KISS frames, sent as Unproto bursts like the
//                              VardeFM fork: held during a session, batched,
//                              carrier sense; see "KISS" below)
// Point one Ortoo at each station: its own settings file with varaCmdPort =
// <port>, varaDataPort = <port>+1, its own httpPort and downloadDir, and
// callsign = the station's callsign; start each with
//   ORTOO_SETTINGS=<that file> node server.js
// (Ortoo's debug log, Deliveries list and relay queue go next to that file.)
// Start the mock first; Ortoo retries the modem every 5 s.
//
// The modem behaves like VardeFM:
//   VERSION                  "OK", then "VERSION VardeFM mock-net", or the
//                            station's config.versions entry (e.g. "VardeFM 0.3.2")
//   MYCALL / LISTEN ON|OFF   OK (LISTEN CQ, CQFRAME: WRONG)
//   CONNECT <me> <call>      OK; CONNECTED <me> <call> NARROW on both ends if
//                            <call> is listening, can hear us and is free;
//                            otherwise DISCONNECTED after CALL_FAIL_MS.
//   CONNECT <me> <call> VIA <d1> [<d2>]   like VardeFM 0.3.2 (VIA in any case):
//                            WRONG unless the station's version is 0.3.2 or later
//                            (x.y.z compared as numbers; "mock-net" counts as older),
//                            with 1-2 valid call signs after VIA, a valid <call>, idle.
//                            Then OK, and the call goes caller → d1 [→ d2] → <call>:
//                            each Via must be a digi station (config.digi, like
//                            `vardefm modem --digi`; it needs no command client) and
//                            each hop must hear the next. CONNECTED <me> <call> NARROW
//                            on both ends (no path, as VardeFM sends it) after
//                            CONNECT_DELAY_MS × (1 + hops), else DISCONNECTED after
//                            CALL_FAIL_MS × (1 + hops). On a routed link data runs at
//                            rate / (1 + hops), SN is the last hop's (d1 → caller, last
//                            digi → called), BUSY goes to every station that hears any
//                            station on the path, and cutting any hop drops the link.
//                            Digi stations never repeat KISS frames (no Unproto digipeating).
//   data                     passed to the other end at `rate` bytes/s, with
//                            BUFFER <n> reports to the sender (… BUFFER 0)
//   DISCONNECT               OK; queued data goes first, then DISCONNECTED on both ends
//   ABORT                    OK; DISCONNECTED at once
//   BUSY ON / BUSY OFF       to every other station that hears either end of a link
//   CHAT ON|OFF              OK; with CHAT ON a station in a session gets "SN <dB>"
//                            once a second while data reaches it, and every 3 s on
//                            an idle link (a poll, SNR_POLL_DROP dB lower, like
//                            VardeFM's short control bursts), and one such
//                            reading at link setup (the connect bursts)
//   UNPROTO SN ON|OFF        OK (WRONG for stations in config.noUnprotoSn, like an
//                            older VardeFM); then each received Unproto burst is
//                            followed by "UNPROTO SN <dB> <crc32> …" (vardeFM
//                            docs/PROTOCOL.md §4.5), or preceded by it with
//                            setUnprotoSnOrder('before')
//   LEVELS ON|OFF            OK (WRONG for stations in config.noLevels, like VardeFM
//                            before 0.3.2-ortoo.2); with LEVELS ON "LEVEL <rms> <peak>
//                            <raw>" every 0.25 s while not transmitting (setPtt), from
//                            setLevel(call, { rms, peak, raw }) (default -45.0 -35.0
//                            -35.0), and "RXPEAK <peak> <rms> 0" for every burst the
//                            station decodes (Unproto bursts; on a link, each second
//                            in which data reached it), just before its SN / UNPROTO SN
//                            line. After the OK to every LEVELS ON, one RXPEAK for the
//                            last burst decoded since the mock started, with its age
//                            in whole seconds (nothing if none). Burst peak per pair:
//                            config.rxPeak {"N3LO|W6ABC": -8.2}, else -10.0; rms is
//                            peak - 9.6 (vardeFM docs/PROTOCOL.md "Receive level").
//   CHAT, UNPROTO SN and LEVELS are off again when the command port reconnects.
//   S/N per pair of stations: config.snr {"N3LO|W6ABC": 14.2} (either order),
//   else config.defaultSnr (15.0); setSnr(a, b, dB) changes it.
//   setPtt(call, on): PTT ON / PTT OFF to that station (no LEVEL lines between).
//
// Control (HTTP on 127.0.0.1:<control>, default 8499), for test scripts:
//   GET  /status                              stations, links, hear table
//   POST /hear  {"a":"W6ABC","b":"W6DEF","up":false}   cut or restore a path
//            (a link in progress over a cut path drops after 1 s)
//   POST /drop  {"from":"W6ABC","to":"N3LO","match":"\u0001ACK","count":1}
//            lose the next <count> data writes from→to containing <match>
//   POST /snr   {"a":"N3LO","b":"W6ABC","db":8.5}       S/N between two stations
//
// Two stations with the same callsign: give the second one its own name with a
// "~" suffix (e.g. "W6ABC~2": 8440) and run its Ortoo with callsign W6ABC. The
// hear table uses the names; calls to W6ABC reach the first one.
// airScale (default 1) scales the Unproto air time; 0.25 makes tests faster.
// seed (a number, default none): the Unproto clear-channel waits come from a
// seeded generator instead of Math.random, so a run can be repeated.
//
// Air model (opt-in: off unless config.air is given; then everything above
// stays as it is except what is listed here):
//   "air": { "senseMs": 150, "holdMs": 150, "halfDuplex": true, "collide": true, "captureDb": 10 }
//   senseMs     an Unproto burst counts as busy for the stations that hear it only
//               this long after it starts (key-up, squelch, detection), so two
//               stations can start within this window and overlap
//   holdMs      ... and stays busy this long after it ends (VardeFM busy.rs HOLD_S).
//               Both also go to those stations as BUSY ON / BUSY OFF (together with
//               any link they hear), as VardeFM reports its busy detector
//   halfDuplex  a station that transmits at any time during a burst it would hear
//               doesn't get that burst (VardeFM drops received audio while it
//               transmits: vardefm-tnc station.rs rx_audio)
//   collide     two bursts that overlap at a station that hears both are lost
//               there, unless one is at least captureDb (default 10) dB stronger
//               (config.snr): then only the weaker one is lost
//   Losses are logged ("COLLIDE …", "LOST …") and emitted as 'collision' and
//   'burstlost' events; the 'burst' event's `to` then lists only the stations
//   that got it, and `lost` the ones that didn't, with why.
//
// Test switches (opt-in, off by default): config.ignoreDisconnect ["CALL", …]
// or setIgnoreDisconnect(call, on): that station's DISCONNECT gets OK and
// nothing else (a peer that missed the Disc); setForcedBusy(call, on): the
// station gets BUSY ON until turned off, even in a link (its peer transmitting).
// setHear(a, b, false, { keepLink: true }): the two stop hearing each other but
// their link stays up (no "path cut"), and its ends get no SN polls: the peer
// silent, as far as the station can tell. setHear(a, b, true) undoes it.
//
// Also usable as a module: require('./mock-net').startMockNet(config) → { setHear, setKiss, drop, setSnr, setUnprotoSnOrder, setBufferLag, setForcedBusy, setIgnoreDisconnect, setLevel, setPtt, stop, events }.

'use strict';

const net = require('net');
const http = require('http');
const zlib = require('zlib');
const { EventEmitter } = require('events');

const HOST = '127.0.0.1';
const CONNECT_DELAY_MS = 400;   // call → CONNECTED
const CALL_FAIL_MS = 2500;      // call → DISCONNECTED when nobody answers
const DISCONNECT_DELAY_MS = 300;
const TICK_MS = 100;
const SNR_POLL_DROP = 3;        // dB: an idle link's poll bursts read lower than data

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
  const snr = new Map(Object.entries(config.snr || {}).map(([k, v]) => [pairKey(...k.toUpperCase().split('|')), Number(v)]));
  const defaultSnr = config.defaultSnr === undefined ? 15 : Number(config.defaultSnr);
  const noUnprotoSn = new Set((config.noUnprotoSn || []).map((c) => c.toUpperCase()));
  const noLevels = new Set((config.noLevels || []).map((c) => c.toUpperCase()));
  const rxPeak = new Map(Object.entries(config.rxPeak || {}).map(([k, v]) => [k.toUpperCase().split('|').sort().join('|'), Number(v)]));
  const versions = new Map(Object.entries(config.versions || {}).map(([k, v]) => [k.toUpperCase(), String(v)]));
  const digiCalls = new Set((config.digi || []).map((c) => c.toUpperCase()));
  const ignoreDisc = new Set((config.ignoreDisconnect || []).map((c) => c.toUpperCase()));
  const versionOf = (st) => versions.get(st.call) || 'VardeFM mock-net';
  // VardeFM 0.3.2 and later take CONNECT … VIA (x.y.z as numbers; a suffix is ignored).
  const hasVia = (st) => {
    const m = /(\d+)\.(\d+)\.(\d+)/.exec(versionOf(st));
    if (!m) return false;
    const [x, y, z] = m.slice(1, 4).map(Number);
    return x > 0 || y > 3 || (y === 3 && z >= 2);
  };
  const CALL_RE = /^[A-Z0-9]{3,7}(-\d{1,2})?$/i;
  let unprotoSnOrder = 'after';
  // Seeded generator (mulberry32) when config.seed is set, else Math.random.
  const rand = config.seed === undefined || config.seed === null ? Math.random : (() => {
    let a = Number(config.seed) >>> 0;
    return () => {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  })();
  const air = config.air ? {
    senseMs: 150, holdMs: 150, halfDuplex: true, collide: true, captureDb: 10, ...config.air,
  } : null;
  const airBursts = []; // air model: { from, start, end, lost: Map(call -> why) }
  const snrOf = (a, b) => (snr.has(pairKey(a.call, b.call)) ? snr.get(pairKey(a.call, b.call)) : defaultSnr);
  const fmtDb = (v) => { const r = Math.round(v * 10) / 10; return (r === 0 ? 0 : r).toFixed(1); };
  const peakOf = (a, b) => (rxPeak.has(pairKey(a.call, b.call)) ? rxPeak.get(pairKey(a.call, b.call)) : -10);
  // `st` decoded a burst from `from`: remembered for the replay after LEVELS ON,
  // and reported at once with LEVELS ON (before the burst's SN / UNPROTO SN line).
  function rxBurst(st, from) {
    const peak = peakOf(st, from);
    st.lastRxPeak = { peak, rms: peak - 9.6, at: Date.now() };
    if (st.levels) cmdOut(st, `RXPEAK ${fmtDb(peak)} ${fmtDb(peak - 9.6)} 0`);
  }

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
      airBusy: 0,      // air model: Unproto bursts sensed (not ours)
      forcedBusy: false, // setForcedBusy: BUSY ON held by the test (e.g. the peer transmitting)
      ignoreDisconnect: ignoreDisc.has(call.toUpperCase()), // DISCONNECT: OK, then nothing (the peer missed the Disc)
      chat: false, unprotoSn: false, // CHAT ON / UNPROTO SN ON
      levels: false, ptt: false, lastRxPeak: null, // LEVELS ON; setPtt; the last burst decoded
      level: { rms: -45, peak: -35, raw: -35 },   // what LEVEL reports (setLevel)
      rxAt: 0,         // data last delivered to this station (SN reports)
      digi: digiCalls.has(call.toUpperCase()), // repeats routed sessions (`vardefm modem --digi`)
      uQueue: [], uBytes: 0, uFirstAt: 0, uLastAt: 0, airUntil: 0, clearSince: null, clearWant: 0, // Unproto (KISS)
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
    if (!/^(BUFFER|LEVEL) /.test(line)) out(`${st.call.padEnd(7)} <`, line); // BUFFER, LEVEL: too many to print
    st.cmd.write(`${line}\r`, 'latin1');
  }

  // ---------------------------------------------------------------- links --
  // link = { a, b, route: [digi stations, from a], pipes: Map(sender → { to, queue: [Buffer], queued }), ending }

  // Stations on the air for a link: its ends and its digipeaters.
  const onPath = (link) => [link.a, ...link.route, link.b];
  // The station whose signal end `st` hears on its link: the peer, or the nearest digipeater.
  const lastHop = (st, link) => {
    if (!link.route.length) return link.a === st ? link.b : link.a;
    return link.a === st ? link.route[0] : link.route[link.route.length - 1];
  };
  // Every station of [caller, …digis, called] hears the next one.
  const pathHears = (path) => path.every((s, i) => i === 0 || canHear(path[i - 1], s));

  function hearersOf(link) {
    const path = onPath(link);
    return [...stations.values()].filter((s) => s !== link.a && s !== link.b && path.some((p) => canHear(s, p)));
  }

  // BUSY ON / OFF when the station's total (links heard + air-model bursts sensed)
  // leaves or reaches 0. Without the air model airBusy stays 0: as before.
  function busyChange(s, fn) {
    const was = s.busy + s.airBusy + (s.forcedBusy ? 1 : 0) > 0;
    fn();
    const now = s.busy + s.airBusy + (s.forcedBusy ? 1 : 0) > 0;
    if (!was && now) cmdOut(s, 'BUSY ON');
    if (was && !now) cmdOut(s, 'BUSY OFF');
  }

  function setBusy(link, on) {
    for (const s of hearersOf(link)) busyChange(s, () => { s.busy = Math.max(0, s.busy + (on ? 1 : -1)); });
  }

  function linkUp(a, b, route = []) {
    const link = { a, b, route, pipes: new Map([[a, { to: b, queue: [], queued: 0 }], [b, { to: a, queue: [], queued: 0 }]]), ending: false };
    a.link = link;
    b.link = link;
    const line = `CONNECTED ${a.mycall || a.call} ${b.mycall || b.call} NARROW`; // no path at either end, as VardeFM
    cmdOut(a, line);
    cmdOut(b, line);
    // The connect request / answer bursts: one (control-burst) reading each way, of the last hop.
    for (const x of [a, b]) if (x.chat) cmdOut(x, `SN ${fmtDb(snrOf(x, lastHop(x, link)) - SNR_POLL_DROP)}`);
    setBusy(link, true);
    const via = route.map((d) => d.call);
    events.emit('connected', { from: a.call, to: b.call, via });
    out(`LINK    ${a.call} <-> ${b.call}${via.length ? ` via ${via.join(',')}` : ''} up`);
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
    for (const st of stations.values()) {
      const link = st.link;
      if (!link || link.a !== st) continue; // each link once
      // Each digipeater sends every burst again: 1 / (1 + hops) of the rate.
      const budget = Math.max(1, Math.round((rate * TICK_MS) / 1000 / (1 + link.route.length)));
      for (const [sender, p] of link.pipes) {
        if (!p.queued) continue;
        let left = budget;
        while (left > 0 && p.queue.length) {
          const head = p.queue[0];
          const n = Math.min(left, head.length);
          if (p.to.data && !p.to.data.destroyed) p.to.data.write(head.subarray(0, n));
          p.to.rxAt = Date.now();
          p.to.rxSinceTick = true; // the next SN tick reports data (snTimer)
          if (n === head.length) p.queue.shift(); else p.queue[0] = head.subarray(n);
          p.queued -= n;
          left -= n;
        }
        // bufferZeroLagMs (setBufferLag): BUFFER 0 comes late, as when the
        // modem reports it only after the peer's reply.
        if (!p.queued && sender.bufferZeroLagMs) setTimeout(() => { if (!p.queued && sender.link === link) cmdOut(sender, 'BUFFER 0'); }, sender.bufferZeroLagMs);
        else cmdOut(sender, `BUFFER ${p.queued}`);
      }
      if (link.ending === true && pipesEmpty(link)) {
        link.ending = 'done';
        setTimeout(() => linkDown(link, 'disconnect'), DISCONNECT_DELAY_MS);
      }
    }
  }, TICK_MS);

  // SN reports to stations with CHAT ON in a session: each second in which
  // data reached them, else every 3 s (an idle link's poll, a few dB lower).
  let snTicks = 0;
  const snTimer = setInterval(() => {
    snTicks++;
    const now = Date.now();
    for (const st of stations.values()) {
      if (!st.link || st.link.silent) continue; // setHear keepLink: nothing heard
      const hop = lastHop(st, st.link);
      const data = !!st.rxSinceTick && now - st.rxAt < 2000; st.rxSinceTick = false; // delivered since this station's last tick (a flag, not times: a tick in the same ms as the data, or one running late, lost it)
      if (data || snTicks % 3 === 0) rxBurst(st, hop); // a data burst, or an idle link's poll
      if (!st.chat) continue;
      const db = snrOf(st, hop); // routed: the last hop, as VardeFM reports it
      if (data) cmdOut(st, `SN ${fmtDb(db)}`);
      else if (snTicks % 3 === 0) cmdOut(st, `SN ${fmtDb(db - SNR_POLL_DROP)}`);
    }
  }, 1000);

  // LEVEL every 0.25 s to stations with LEVELS ON, except while they transmit.
  const levelTimer = setInterval(() => {
    for (const st of stations.values()) {
      if (!st.levels || st.ptt) continue;
      cmdOut(st, `LEVEL ${fmtDb(st.level.rms)} ${fmtDb(st.level.peak)} ${fmtDb(st.level.raw)}`);
    }
  }, 250);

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
    // Every control message in the chunk (two writes can arrive as one chunk).
    const ctrl = [...text.matchAll(/\x01([A-Z]+(?: [A-Z]+)?)/g)].map((m) => m[1]);
    out(`DATA    ${st.call} -> ${p.to.call}: ${chunk.length} bytes${ctrl.length ? ` (${ctrl.join(', ')})` : ''}`);
    events.emit('data', { from: st.call, to: p.to.call, chunk });
  }

  // ------------------------------------------------------------- commands --

  function onCommand(st, line) {
    out(`${st.call.padEnd(7)} >`, line);
    const [word, ...rest] = line.split(/\s+/);
    switch (word.toUpperCase()) {
      case 'VERSION': cmdOut(st, 'OK'); return cmdOut(st, `VERSION ${versionOf(st)}`);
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
        const viaAt = rest.findIndex((t) => t.toUpperCase() === 'VIA');
        const vias = viaAt === -1 ? [] : rest.slice(viaAt + 1);
        // VardeFM 0.3.2: CONNECT <me> <call> VIA <d1> [<d2>]; older builds answer WRONG to any VIA.
        if (viaAt !== -1 && (!hasVia(st) || viaAt !== 2 || vias.length < 1 || vias.length > 2)) return cmdOut(st, 'WRONG');
        if (viaAt !== -1 && ![rest[0], rest[1], ...vias].every((c) => CALL_RE.test(c))) return cmdOut(st, 'WRONG');
        if (st.link || st.calling || rest.length < 2) return cmdOut(st, 'WRONG');
        cmdOut(st, 'OK');
        const target = byCall(rest[1]);
        const digis = vias.map((v) => byCall(v));
        const hops = vias.length;
        const viaCalls = vias.map((v) => v.toUpperCase());
        events.emit('call', { from: st.call, to: target ? target.call : rest[1].toUpperCase(), via: viaCalls });
        const answer = () => target && target.cmd && target.listen && !target.link && !target.calling
          && digis.every((d) => d && d.digi && d !== st && d !== target) && pathHears([st, ...digis, target]);
        const timer = setTimeout(() => {
          if (st.calling !== call) return;
          if (answer()) { st.calling = null; linkUp(st, target, digis); return; }
          call.timer = setTimeout(() => {
            if (st.calling !== call) return;
            st.calling = null;
            out(`CALL    ${st.call} -> ${rest[1]}${hops ? ` via ${viaCalls.join(',')}` : ''}: no answer`);
            events.emit('nocall', { from: st.call, to: rest[1].toUpperCase(), via: viaCalls });
            cmdOut(st, 'DISCONNECTED');
          }, (CALL_FAIL_MS - CONNECT_DELAY_MS) * (1 + hops));
        }, CONNECT_DELAY_MS * (1 + hops));
        const call = { to: rest[1], via: viaCalls, timer };
        st.calling = call;
        return undefined;
      }
      case 'DISCONNECT':
        cmdOut(st, 'OK');
        if (st.ignoreDisconnect && st.link) { out(`NOTE    ${st.call}: DISCONNECT ignored (ignoreDisconnect)`); return undefined; }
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
      case 'CHAT': {
        const arg = (rest[0] || '').toUpperCase();
        if (rest.length !== 1 || !['ON', 'OFF'].includes(arg)) return cmdOut(st, 'WRONG');
        st.chat = arg === 'ON';
        return cmdOut(st, 'OK');
      }
      case 'UNPROTO': {
        const arg = (rest[1] || '').toUpperCase();
        if (rest.length !== 2 || (rest[0] || '').toUpperCase() !== 'SN' || !['ON', 'OFF'].includes(arg)) return cmdOut(st, 'WRONG');
        if (noUnprotoSn.has(st.call)) return cmdOut(st, 'WRONG'); // like a VardeFM without UNPROTO SN
        st.unprotoSn = arg === 'ON';
        return cmdOut(st, 'OK');
      }
      case 'LEVELS': {
        const arg = (rest[0] || '').toUpperCase();
        if (rest.length !== 1 || !['ON', 'OFF'].includes(arg)) return cmdOut(st, 'WRONG');
        if (noLevels.has(st.call)) return cmdOut(st, 'WRONG'); // like VardeFM before 0.3.2-ortoo.2
        st.levels = arg === 'ON';
        cmdOut(st, 'OK');
        const r = st.lastRxPeak;
        if (st.levels && r) cmdOut(st, `RXPEAK ${fmtDb(r.peak)} ${fmtDb(r.rms)} ${Math.floor((Date.now() - r.at) / 1000)}`);
        return undefined;
      }
      default: return cmdOut(st, 'OK');
    }
  }

  // ---------------------------------------------------------------- KISS --
  //
  // Like the VardeFM fork's Unproto bursts (vardeFM docs/PROTOCOL.md §3.4, §4.5):
  //   - data frames only: type & 0x0F == 0 with data, or 1 with more than one
  //     data byte; other KISS commands (TXDELAY etc.) are ignored
  //   - held while the station is in a session or calling
  //   - frames arriving within 0.3 s share a burst (the first waits at most 2 s),
  //     in order; a burst holds 1 + sum(2 + frame) bytes: 291 at level 0, 729 at
  //     level 1 (used when the first frame doesn't fit level 0); a frame longer
  //     than 727 bytes is dropped
  //   - sent after the channel has been clear for 0.5 s + random 0-0.5 s
  //     (clear = no link heard, no other burst heard on the air)
  //   - on the air for an approximate time (config.airScale scales it), then
  //     delivered to every KISS client of every station that hears the sender,
  //     whatever its state; never echoed to the sender
  //   - at most 64 frames / 32 KB wait; beyond that the oldest are dropped

  const U_BATCH_MS = 300;
  const U_BATCH_MAX_MS = 2000;
  const U_CAP = [291, 729];
  const U_MAX_FRAME = 727;
  const U_QUEUE_FRAMES = 64;
  const U_QUEUE_BYTES = 32 * 1024;
  const airScale = config.airScale === undefined ? 1 : Number(config.airScale);
  // Approximate narrow-mode air time: leader + per 146-byte codeword.
  const airMs = (level, ncw) => Math.round((600 + ncw * (level === 0 ? 1300 : 650)) * airScale);

  const kissEncode = (frame) => {
    const o = [0xc0];
    for (const b of frame) {
      if (b === 0xc0) o.push(0xdb, 0xdc); else if (b === 0xdb) o.push(0xdb, 0xdd); else o.push(b);
    }
    o.push(0xc0);
    return Buffer.from(o);
  };
  const kissUnescape = (buf) => {
    const o = [];
    for (let i = 0; i < buf.length; i++) {
      if (buf[i] === 0xdb && i + 1 < buf.length) { o.push(buf[i + 1] === 0xdc ? 0xc0 : buf[i + 1] === 0xdd ? 0xdb : buf[i + 1]); i++; } else o.push(buf[i]);
    }
    return Buffer.from(o);
  };
  const isData = (f) => ((f[0] & 0x0f) === 0 && f.length > 1) || ((f[0] & 0x0f) === 1 && f.length > 2);

  // "N3LO>ALL,W6ABC*,W6DEF: text" for the log (type 1 = 7-character addresses);
  // '*' marks a digipeater whose H bit is set. Not AX.25: the first bytes in hex.
  function describe(frame) {
    const raw = () => `type ${frame[0]} ${frame.subarray(1, 24).toString('hex')}`;
    const w = (frame[0] & 0x0f) === 1 ? 7 : 6;
    const calls = [];
    let i = 1;
    for (;;) {
      if (i + w + 1 > frame.length || calls.length > 10) return raw();
      let base = '';
      for (let k = 0; k < w; k++) base += String.fromCharCode(frame[i + k] >> 1);
      const ssidByte = frame[i + w];
      const ssid = (ssidByte >> 1) & 0x0f;
      calls.push({ call: base.trim() + (ssid ? `-${ssid}` : ''), h: (ssidByte & 0x80) !== 0 });
      i += w + 1;
      if (ssidByte & 1) break;
    }
    if (calls.length < 2) return raw();
    const digis = calls.slice(2).map((c) => `${c.call}${c.h ? '*' : ''}`);
    const info = frame.subarray(i + 2).toString('utf8').replace(/[\x00-\x1f]/g, '.');
    return `${calls[1].call}>${calls[0].call}${digis.length ? `,${digis.join(',')}` : ''}: ${info}`;
  }

  function onKiss(st, sock, chunk) {
    sock.kissBuf = Buffer.concat([sock.kissBuf || Buffer.alloc(0), chunk]);
    let end;
    while ((end = sock.kissBuf.indexOf(0xc0)) !== -1) {
      const body = sock.kissBuf.subarray(0, end);
      sock.kissBuf = sock.kissBuf.subarray(end + 1);
      if (!body.length) continue; // FEND FEND, or the opening FEND
      const frame = kissUnescape(body);
      if (!isData(frame)) { out(`KISS    ${st.call}: command 0x${frame[0].toString(16)} (${frame.length - 1} bytes) ignored`); continue; }
      if (frame.length > U_MAX_FRAME) {
        out(`KISS    ${st.call}: ${frame.length}-byte frame too long for a burst (max ${U_MAX_FRAME}); dropped`);
        events.emit('kissdrop', { from: st.call, why: 'too long', bytes: frame.length });
        continue;
      }
      const now = Date.now();
      if (!st.uQueue.length) st.uFirstAt = now;
      st.uLastAt = now;
      st.uQueue.push(frame);
      st.uBytes += frame.length;
      const held = !!(st.link || st.calling);
      out(`KISS    ${st.call} queued (type ${frame[0]}, ${frame.length} bytes${held ? ', held: session active' : ''}): ${describe(frame)}`);
      events.emit('kiss', { from: st.call, bytes: frame.length, held, hex: frame.toString('hex'), text: describe(frame) });
      while (st.uQueue.length > U_QUEUE_FRAMES || st.uBytes > U_QUEUE_BYTES) {
        const old = st.uQueue.shift();
        st.uBytes -= old.length;
        out(`KISS    ${st.call}: queue full, oldest frame dropped: ${describe(old)}`);
        events.emit('kissdrop', { from: st.call, why: 'queue full', bytes: old.length });
      }
    }
  }

  // The channel as `st` hears it: a link it hears, or a burst on the air from a station it hears.
  // Air model: a burst is sensed senseMs after it starts, until holdMs after it ends.
  const channelBusy = (st, now) => st.busy > 0 || st.forcedBusy || (air
    ? airBursts.some((b) => b.from !== st && canHear(st, b.from) && now >= b.start + air.senseMs && now < b.end + air.holdMs)
    : [...stations.values()].some((x) => x !== st && x.airUntil > now && canHear(st, x)));

  // Air model, at the start of burst `b`: what it and the bursts still on the air do to each other.
  function airStart(b) {
    const now = b.start;
    for (let i = airBursts.length - 1; i >= 0; i--) if (airBursts[i].end + air.holdMs < now) airBursts.splice(i, 1);
    const lose = (burst, call, why) => {
      if (burst.lost.has(call)) return;
      burst.lost.set(call, why);
      out(`LOST    ${burst.from.call} -> ${call}: ${why}`);
      events.emit('burstlost', { from: burst.from.call, at: call, why });
    };
    for (const o of airBursts) {
      if (o.end <= now || o.from === b.from) continue;
      if (air.halfDuplex) {
        if (canHear(b.from, o.from)) lose(o, b.from.call, 'transmitting (half duplex)');
        if (canHear(o.from, b.from)) lose(b, o.from.call, 'transmitting (half duplex)');
      }
      if (!air.collide) continue;
      for (const r of stations.values()) {
        if (r === b.from || r === o.from || !canHear(r, b.from) || !canHear(r, o.from)) continue;
        const d = snrOf(b.from, r) - snrOf(o.from, r); // the new burst's margin over the old one at r
        const lostHere = d >= air.captureDb ? [o] : d <= -air.captureDb ? [b] : [o, b];
        out(`COLLIDE ${o.from.call} and ${b.from.call} at ${r.call}: ${lostHere.map((x) => x.from.call).join(' and ')} lost`);
        events.emit('collision', { at: r.call, a: o.from.call, b: b.from.call, lost: lostHere.map((x) => x.from.call) });
        for (const x of lostHere) lose(x, r.call, `collision with ${(x === o ? b : o).from.call}`);
      }
    }
    airBursts.push(b);
    // BUSY as each hearer's busy detector reports it.
    for (const s of stations.values()) {
      if (!canHear(s, b.from)) continue;
      setTimeout(() => {
        busyChange(s, () => { s.airBusy++; });
        setTimeout(() => busyChange(s, () => { s.airBusy = Math.max(0, s.airBusy - 1); }), Math.max(0, b.end + air.holdMs - Date.now()));
      }, air.senseMs);
    }
  }

  function sendBurst(st, now) {
    const level = 1 + 2 + st.uQueue[0].length <= U_CAP[0] ? 0 : 1;
    const frames = [];
    let size = 1;
    while (st.uQueue.length && size + 2 + st.uQueue[0].length <= U_CAP[level]) {
      const f = st.uQueue.shift();
      st.uBytes -= f.length;
      size += 2 + f.length;
      frames.push(f);
    }
    const ncw = Math.ceil(size / 146);
    const ms = airMs(level, ncw);
    st.airUntil = now + ms;
    const hearers = [...stations.values()].filter((s) => canHear(st, s));
    out(`BURST   ${st.call} level ${level}, ${ncw} codeword(s), ${frames.length} frame(s), ${size} bytes, ${ms} ms -> ${hearers.map((s) => s.call).join(', ') || '(nobody hears it)'}`);
    const ab = air ? { from: st, start: now, end: now + ms, lost: new Map() } : null;
    if (ab) airStart(ab);
    setTimeout(() => {
      const to = ab ? hearers.filter((s) => !ab.lost.has(s.call)) : hearers;
      // UNPROTO SN: the burst's S/N at each receiver and the CRC-32 of each frame
      // (type byte first, unescaped, no FENDs), on the command port.
      const snLine = (s) => `UNPROTO SN ${fmtDb(snrOf(st, s))} ${frames.map((f) => zlib.crc32(f).toString(16).toUpperCase().padStart(8, '0')).join(' ')}`;
      for (const s of to) rxBurst(s, st); // RXPEAK comes before the burst's UNPROTO SN line
      if (unprotoSnOrder === 'before') for (const s of to) if (s.unprotoSn) cmdOut(s, snLine(s));
      for (const f of frames) {
        out(`UNPROTO ${st.call} -> ${to.map((s) => s.call).join(', ') || '-'}: ${describe(f)}`);
        const wire = kissEncode(f);
        for (const s of to) for (const k of s.kiss) k.write(wire);
      }
      if (unprotoSnOrder !== 'before') for (const s of to) if (s.unprotoSn) cmdOut(s, snLine(s));
      events.emit('burst', { from: st.call, to: to.map((s) => s.call), level, ncw, size,
        ...(ab ? { start: ab.start, lost: [...ab.lost].map(([call, why]) => ({ call, why })) } : {}),
        frames: frames.map((f) => ({ hex: f.toString('hex'), text: describe(f) })) });
    }, ms);
  }

  const unprotoTimer = setInterval(() => {
    const now = Date.now();
    for (const st of stations.values()) {
      if (!st.uQueue.length || st.link || st.calling || st.airUntil > now) { st.clearSince = null; continue; }
      const ready = now - st.uLastAt >= U_BATCH_MS || now - st.uFirstAt >= U_BATCH_MAX_MS;
      if (!ready) continue;
      if (channelBusy(st, now)) { st.clearSince = null; continue; }
      if (st.clearSince === null) { st.clearSince = now; st.clearWant = 500 + rand() * 500; }
      if (now - st.clearSince < st.clearWant) continue;
      st.clearSince = null;
      sendBurst(st, now);
    }
  }, 50);

  // ------------------------------------------------------------- sockets --

  function listen(port, onConn) {
    const srv = net.createServer(onConn);
    srv.on('error', (err) => out(`ERR     port ${port}: ${err.message}`));
    srv.listen(port, HOST);
    servers.push(srv);
    return srv;
  }

  // A station's KISS port: one listener, any number of clients.
  function listenKiss(st) {
    st.kissSrv = listen(st.port + 2, (sock) => {
      st.kiss.add(sock);
      sock.on('data', (c) => onKiss(st, sock, c));
      sock.on('error', () => {});
      sock.on('close', () => st.kiss.delete(sock));
    });
  }

  // Close a station's KISS port (clients dropped, connections refused) or
  // open it again, like the modem's KISS listener restarting. Frames already
  // queued for the air stay queued.
  function setKiss(call, up) {
    const st = byCall(call);
    if (!st) throw new Error(`unknown station ${call}`);
    if (!up && st.kissSrv) {
      st.kissSrv.close();
      servers.splice(servers.indexOf(st.kissSrv), 1);
      st.kissSrv = null;
      for (const k of st.kiss) k.destroy();
      st.kiss.clear();
      out(`KISS    ${st.call}: KISS port closed`);
    } else if (up && !st.kissSrv) {
      listenKiss(st);
      out(`KISS    ${st.call}: KISS port open again`);
    }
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
      st.chat = false;
      st.unprotoSn = false;
      st.levels = false;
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
    listenKiss(st);
  }

  // ------------------------------------------------------------- control --

  function setHear(a, b, up, { keepLink = false } = {}) {
    const A = byCall(a);
    const B = byCall(b);
    if (!A || !B) throw new Error(`unknown station ${!A ? a : b}`);
    if (up) hear.add(pairKey(A.call, B.call)); else hear.delete(pairKey(A.call, B.call));
    out(`HEAR    ${A.call} <-> ${B.call} ${up ? 'restored' : 'cut'}${!up && keepLink ? ' (links kept up, silent)' : ''}`);
    // Any link with A and B next to each other on its path (ends or digipeaters).
    for (const st of [...stations.values()]) {
      const link = st.link;
      if (!link || link.a !== st) continue;
      const path = onPath(link);
      if (!path.some((s, i) => i > 0 && ((path[i - 1] === A && s === B) || (path[i - 1] === B && s === A)))) continue;
      if (up) { link.silent = false; continue; }
      if (keepLink) { link.silent = true; continue; }
      setTimeout(() => { if (link.a.link === link) linkDown(link, 'path cut'); }, 1000);
    }
  }

  function drop({ from, to, match, count = 1 }) {
    drops.push({ from: String(from).toUpperCase(), to: String(to).toUpperCase(), match: String(match), count: Number(count) || 1 });
    out(`DROP    armed: next ${count} write(s) ${from} -> ${to} containing ${JSON.stringify(match)}`);
  }

  function setSnr(a, b, db) {
    const A = byCall(a);
    const B = byCall(b);
    if (!A || !B) throw new Error(`unknown station ${!A ? a : b}`);
    snr.set(pairKey(A.call, B.call), Number(db));
    out(`SNR     ${A.call} <-> ${B.call} ${fmtDb(Number(db))} dB`);
  }

  // 'after' (VardeFM's own order: frames, then the line) or 'before'.
  function setUnprotoSnOrder(order) { unprotoSnOrder = order === 'before' ? 'before' : 'after'; }

  function status() {
    return {
      stations: [...stations.values()].map((s) => ({
        call: s.call, port: s.port, mycall: s.mycall, online: !!s.cmd, listen: s.listen, busy: s.busy > 0,
        link: s.link ? (s.link.a === s ? s.link.b.call : s.link.a.call) : null, calling: s.calling ? s.calling.to : null,
        via: s.link ? s.link.route.map((d) => d.call) : [], digi: s.digi, version: versionOf(s),
        kissClients: s.kiss.size, unprotoQueued: s.uQueue.length,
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
          if (req.method === 'POST' && req.url === '/snr') { setSnr(b.a, b.b, b.db); return reply(200, { ok: true }); }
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
    clearInterval(unprotoTimer);
    clearInterval(snTimer);
    clearInterval(levelTimer);
    for (const st of stations.values()) {
      for (const s of [st.cmd, st.data, ...st.kiss]) if (s) s.destroy();
    }
    for (const srv of servers) srv.close();
  }

  // A late BUFFER 0 for `call`'s sends (ms; 0 = at once).
  function setBufferLag(call, ms) {
    const st = stations.get(call);
    if (!st) throw new Error(`no station ${call}`);
    st.bufferZeroLagMs = Math.max(0, Number(ms) || 0);
  }

  // Opt-in, off by default. setForcedBusy: the station's modem reports BUSY ON
  // until turned off (whatever else it hears), as VardeFM does while its peer
  // transmits; mock-net itself never reports BUSY to a link's own ends.
  // setIgnoreDisconnect: DISCONNECT from that station answers OK and then
  // nothing (no DISCONNECTED, no 10 s timeout), as when the peer misses the Disc.
  function setForcedBusy(call, on) {
    const st = stations.get(call);
    if (!st) throw new Error(`no station ${call}`);
    busyChange(st, () => { st.forcedBusy = !!on; });
  }
  function setIgnoreDisconnect(call, on) {
    const st = stations.get(call);
    if (!st) throw new Error(`no station ${call}`);
    st.ignoreDisconnect = !!on;
  }

  // What LEVEL reports to `call` from now on: { rms, peak, raw } in dBFS (any subset).
  function setLevel(call, lv) {
    const st = stations.get(call);
    if (!st) throw new Error(`no station ${call}`);
    st.level = { ...st.level, ...lv };
  }
  // PTT ON / PTT OFF to `call`, as when its modem keys up; no LEVEL lines in between.
  function setPtt(call, on) {
    const st = stations.get(call);
    if (!st) throw new Error(`no station ${call}`);
    st.ptt = !!on;
    cmdOut(st, on ? 'PTT ON' : 'PTT OFF');
  }

  return { setHear, setKiss, drop, setSnr, setUnprotoSnOrder, setBufferLag, setForcedBusy, setIgnoreDisconnect, setLevel, setPtt, status, stop, events, stations };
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
    } else if (a === '--air-scale') { cfg.airScale = Number(v); i++; } else if (a === '--control') { cfg.control = Number(v); i++; } else if (a === '--rate') { cfg.rate = Number(v); i++; } else {
      throw new Error(`unknown argument ${a}`);
    }
  }
  if (file) return { ...cfg, ...JSON.parse(require('fs').readFileSync(file, 'utf8')) };
  if (!Object.keys(cfg.stations).length) return { ...DEFAULT_CONFIG, control: cfg.control, rate: cfg.rate, airScale: cfg.airScale };
  return cfg;
}

if (require.main === module) {
  let cfg;
  try { cfg = parseArgs(process.argv.slice(2)); } catch (err) {
    console.error(err.message);
    console.error('usage: node tools/mock-net.js [--config net.json] [--station CALL=PORT ...] [--hear CALL,CALL ...] [--control PORT] [--rate BYTES_PER_S] [--air-scale X]');
    process.exit(2);
  }
  const mock = startMockNet(cfg);
  process.on('SIGINT', () => { mock.stop(); process.exit(0); });
}

module.exports = { startMockNet, DEFAULT_CONFIG };
