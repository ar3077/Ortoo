// fake-modems.js — scripted fake VARA FM and VardeFM command/data ports for the
// tests (stop-test.js, peerstop-test.js). Moved here from stop-test.js
// unchanged, plus (VardeFM): BUFFER 0 after DISCONNECTED when data was still
// queued (VardeFM reports 0 with no session, lib.rs:437-445), and the patterns
// the on-air logs of 13 Nov show at the end of a link:
//   peerDisc()    the peer's Disc decoded: SN, our DiscAck PTT ON +0.2 s, a
//                 ~0.62 s burst, PTT OFF, DISCONNECTED +3 ms (lib.rs:818-819,
//                 1080-1081)
//   retriesOut()  our bursts unanswered: DISCONNECTED 1.2 s after our last PTT
//                 OFF, no SN (lib.rs:914-919)
//   discReplySn   our DISCONNECT answered by the peer's DiscAck: SN, then
//                 DISCONNECTED at once, no PTT of ours (lib.rs:821-828)
'use strict';

const net = require('net');

const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
const sleepUntil = (at) => sleep(Math.max(0, at - Date.now()));


// Fake VARA FM: no OK before VERSION; CONNECT -> calling; the test says
// CONNECTED; ABORT / DISCONNECT -> DISCONNECTED (unless ignoreDisconnect).
function fakeVara(port) {
  const f = { lines: [], data: [], sock: null, dataSock: null, calling: false, linked: false, ignoreDisconnect: false, servers: [] };
  const srv = (p, onConn) => { const s = net.createServer(onConn).listen(p, '127.0.0.1'); f.servers.push(s); };
  f.say = (l) => { if (f.sock && !f.sock.destroyed) f.sock.write(`${l}\r`); };
  srv(port, (sock) => {
    if (f.sock) f.sock.destroy();
    f.sock = sock;
    f.calling = false;
    f.linked = false;
    let buf = '';
    sock.setEncoding('latin1');
    sock.on('error', () => {});
    sock.on('data', (d) => {
      buf += d;
      let i;
      while ((i = buf.search(/[\r\n]/)) !== -1) {
        const l = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (!l) continue;
        f.lines.push({ l, at: Date.now() });
        const w = l.split(/\s+/)[0].toUpperCase();
        if (w === 'VERSION') { f.say('VERSION VARA FM v4.4.0'); continue; }
        f.say('OK');
        if (w === 'CONNECT') f.calling = true;
        if (w === 'DISCONNECT' && f.ignoreDisconnect && f.linked) continue;
        if ((w === 'ABORT' || w === 'DISCONNECT') && (f.calling || f.linked)) { f.calling = false; f.linked = false; f.say('DISCONNECTED'); }
      }
    });
  });
  srv(port + 1, (sock) => {
    if (f.dataSock) f.dataSock.destroy();
    f.dataSock = sock;
    sock.on('error', () => {});
    sock.on('data', (d) => f.data.push(Buffer.from(d)));
  });
  f.sendData = (buf) => { if (f.dataSock && !f.dataSock.destroyed) f.dataSock.write(buf); };
  f.count = (re, since = 0) => f.lines.filter((x) => x.at >= since && re.test(x.l)).length;
  f.find = (re, since = 0) => f.lines.find((x) => x.at >= since && re.test(x.l)) || null;
  f.kick = () => { if (f.sock) f.sock.destroy(); if (f.dataSock) f.dataSock.destroy(); };
  f.reset = () => { f.lines = []; f.data = []; f.ignoreDisconnect = false; };
  f.stop = () => { f.kick(); f.servers.forEach((s) => s.close()); };
  return f;
}

// Scripted fake VardeFM: plays a session's bursts with the on-air timing and
// says whether an ABORT's Disc would reach the peer. VardeFM sends the ABORT's
// one Disc at its next turn (vardefm-link lib.rs abort / poll): in the ACK
// slot (a peer burst decoded, our answer not keyed yet) the peer is listening;
// during or after our own burst it is about to transmit, and misses it.
//   goBox: BUSY ON ~185 ms before each PTT ON, OFF 9 ms after PTT OFF, and a blip
//   from 50 to 120 ms after PTT OFF (the Go Box logs); else no BUSY of our own.
const TURN_MS = 200;      // decode -> our answer keys (VardeFM turnaround 0.2 s)
const PEER_TURN_MS = 250; // our PTT OFF -> the peer's burst starts
const PEER_DATA_MS = 1000; const PEER_ACK_MS = 450; const OUR_ACK_MS = 450; const OUR_DATA_MS = 1000;
function fakeVarde(port, { goBox }) {
  const f = { lines: [], data: [], sock: null, dataSock: null, calling: false, linked: false, servers: [], events: [] };
  const srv = (p, onConn) => { const s = net.createServer(onConn).listen(p, '127.0.0.1'); f.servers.push(s); };
  f.say = (l) => { if (f.sock && !f.sock.destroyed) f.sock.write(`${l}\r`); };
  f.mark = (kind) => f.events.push({ kind, at: Date.now() });
  f.reset = () => {
    Object.assign(f, { lines: [], data: [], events: [], ended: false, abort: null, disconnects: [], answerDisconnect: true,
      holdBuffer: false, pending: 0, lastDecode: 0, slotEnd: 0, ptt: false, busy: false, discReplySn: false, autoAnswer: null, connects: [] });
  };
  f.reset();
  f.busyOn = () => { if (!f.busy) { f.busy = true; f.say('BUSY ON'); f.mark('busyOn'); } };
  f.busyOff = () => { if (f.busy) { f.busy = false; f.say('BUSY OFF'); f.mark('busyOff'); } };
  f.pttOn = () => { f.ptt = true; f.say('PTT ON'); f.mark('pttOn'); };
  f.pttOff = () => { f.ptt = false; f.say('PTT OFF'); f.mark('pttOff'); };
  // End of the link as VardeFM reports it; any burst of ours ends with it.
  f.down = () => {
    f.ended = true;
    if (f.ptt) f.pttOff();
    f.busyOff();
    if (f.linked) { f.linked = false; f.say('DISCONNECTED'); f.bufferGone(); }
  };
  // No session: VardeFM reports BUFFER 0 (lib.rs:437-445), just after DISCONNECTED.
  f.bufferGone = () => { if (f.pending > 0) { f.pending = 0; f.say('BUFFER 0'); } };
  srv(port, (sock) => {
    if (f.refuse) { sock.destroy(); return; } // tests: the modem gone (its ports close at once)
    if (f.sock) f.sock.destroy();
    f.sock = sock;
    let buf = '';
    sock.setEncoding('latin1');
    sock.on('error', () => {});
    sock.on('data', (d) => {
      buf += d;
      let i;
      while ((i = buf.search(/[\r\n]/)) !== -1) {
        const l = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (!l) continue;
        const at = Date.now();
        f.lines.push({ l, at });
        const w = l.split(/\s+/)[0].toUpperCase();
        f.say('OK');
        if (w === 'VERSION') { f.say(`VERSION ${f.version || 'VardeFM 0.3.2-ortoo.1'}`); continue; }
        if (w === 'CONNECT') {
          f.calling = true;
          const [, me, peer] = l.split(/\s+/);
          f.connects.push({ at, peer, l });
          if (f.autoAnswer && f.autoAnswer.has(peer)) setTimeout(() => { if (f.calling) { f.reset2(); f.connected(me, peer); } }, 300);
        }
        if (w === 'ABORT' && f.calling && !f.linked) { f.calling = false; f.say('DISCONNECTED'); continue; }
        if (w === 'ABORT') {
          if (!f.abort && f.linked) {
            // Where the Disc lands: in the ACK slot only if no burst of ours started since the last decode.
            const ours = f.events.filter((e) => e.kind === 'pttOn' && e.at >= f.lastDecode).length;
            const inSlot = f.lastDecode > 0 && at >= f.lastDecode && at < f.slotEnd && ours === 0 && !f.ptt;
            f.abort = { at, inSlot, sinceDecode: at - f.lastDecode, ptt: f.ptt };
          }
          f.calling = false;
          f.down();
        }
        if (w === 'DISCONNECT') {
          f.disconnects.push(at);
          if (f.calling) { f.calling = false; f.say('DISCONNECTED'); } else if (f.linked && f.answerDisconnect) {
            // The peer's DiscAck: decoded (SN) and the link closes at once, no PTT of ours.
            setTimeout(() => { if (!f.linked) return; if (f.discReplySn) { f.say('SN 15.0'); setTimeout(() => f.down(), 3); } else f.down(); }, 300);
          }
        }
      }
    });
  });
  srv(port + 1, (sock) => {
    if (f.refuse) { sock.destroy(); return; }
    if (f.dataSock) f.dataSock.destroy();
    f.dataSock = sock;
    sock.on('error', () => {});
    sock.on('data', (d) => {
      f.data.push(Buffer.from(d));
      f.pending += d.length;
      f.say(`BUFFER ${f.pending}`);
      // Not a file transfer: Ortoo's own short messages go out at once.
      if (!f.holdBuffer) setTimeout(() => { if (!f.holdBuffer) { f.pending = 0; f.say('BUFFER 0'); } }, 150);
    });
  });
  f.sendData = (b) => { if (f.dataSock && !f.dataSock.destroyed) f.dataSock.write(b); };
  f.connected = (me, peer) => { f.calling = false; f.linked = true; f.say(`CONNECTED ${me} ${peer} NARROW`); };
  // The peer sends us `chunks` (one per burst); we ACK each. Runs until the link
  // ends, the chunks run out, or `quietAfter` bursts (then the peer goes quiet).
  f.rxScript = async (chunks, { quietAfter = Infinity } = {}) => {
    let n = 0;
    while (!f.ended && n < chunks.length && n < quietAfter) {
      f.busyOn();                                   // the peer's data burst
      await sleep(PEER_DATA_MS);
      if (f.ended) return;
      f.sendData(chunks[n++]);
      f.lastDecode = Date.now(); f.slotEnd = f.lastDecode + TURN_MS;
      f.say('SN 15.0'); f.mark('decode');
      f.busyOff();
      if (goBox) { await sleep(20); if (f.ended) return; f.busyOn(); }
      await sleepUntil(f.slotEnd);
      if (f.ended) return;
      f.pttOn();                                    // our ACK
      await sleep(OUR_ACK_MS);
      if (f.ended) return;
      f.pttOff();
      await f.ownTail();
      await sleep(PEER_TURN_MS - (goBox ? 120 : 0)); // the peer keys its next burst
    }
  };
  // We send: our data burst, the peer's ACK (decoded: SN, BUFFER down), our next burst.
  f.txScript = async ({ quietAfter = Infinity, per = 2000 } = {}) => {
    let n = 0;
    while (!f.ended && f.pending > 0 && n < quietAfter) {
      if (goBox) { f.busyOn(); await sleep(185); if (f.ended) return; }
      f.pttOn();                                    // our data burst
      await sleep(OUR_DATA_MS);
      if (f.ended) return;
      f.pttOff();
      await f.ownTail();
      await sleep(PEER_TURN_MS - (goBox ? 120 : 0));
      if (f.ended) return;
      f.busyOn();                                   // the peer's ACK
      await sleep(PEER_ACK_MS);
      if (f.ended) return;
      n++;
      f.pending = Math.max(1, f.pending - per);     // never 0: the file isn't finished here
      f.lastDecode = Date.now(); f.slotEnd = f.lastDecode + TURN_MS;
      f.say('SN 15.0'); f.mark('decode');
      f.say(`BUFFER ${f.pending}`);
      f.busyOff();
      await sleepUntil(f.slotEnd - (goBox ? 185 : 0));
    }
  };
  // Go Box: BUSY OFF 9 ms after PTT OFF, then a blip from 50 to 120 ms.
  f.ownTail = async () => {
    if (!goBox) return;
    await sleep(9); f.busyOff();
    await sleep(41); if (f.ended) return; f.busyOn();
    await sleep(70); f.busyOff();
  };
  // A new session (auto-answered call): the per-session state only.
  f.reset2 = () => { Object.assign(f, { ended: false, abort: null, pending: 0, lastDecode: 0, slotEnd: 0 }); };
  // One burst of ours (Go Box: its own BUSY around it).
  f.ourBurst = async (ms = OUR_DATA_MS) => {
    if (goBox) { f.busyOn(); await sleep(185); }
    f.pttOn();
    await sleep(ms);
    f.pttOff();
    await f.ownTail();
  };
  // Our data burst, then the peer's Disc instead of its ACK: decoded (SN), our
  // DiscAck keys 0.2 s later for ~0.62 s, and DISCONNECTED 3 ms after PTT OFF
  // (Go Box 13 Nov 21:08:30.507 SN, 30.710 PTT ON, 31.334 OFF, 31.336 DISCONNECTED).
  // dataFirst: false = the Disc comes with no data burst of ours before it.
  f.peerDisc = async ({ dataFirst = true } = {}) => {
    if (dataFirst) { await f.ourBurst(); await sleep(PEER_TURN_MS - (goBox ? 120 : 0)); }
    f.busyOn();                                     // the peer's Disc on the air
    await sleep(300);
    f.lastDecode = Date.now(); f.slotEnd = f.lastDecode + TURN_MS;
    f.say('SN 13.2'); f.mark('decode');
    f.busyOff();
    if (goBox) { await sleep(20); f.busyOn(); }
    await sleepUntil(f.lastDecode + 205);
    f.pttOn();                                      // our DiscAck
    await sleep(624);
    f.ptt = false; f.say('PTT OFF'); f.mark('pttOff');
    await sleep(3);
    f.ended = true;
    if (f.linked) { f.linked = false; f.say('DISCONNECTED'); f.bufferGone(); }
    f.busyOff();
  };
  // Our bursts unanswered (no SN): the modem gives up 1.2 s after the last one
  // (both logs, 13 Nov 21:05:18).
  f.retriesOut = async ({ bursts = 2 } = {}) => {
    for (let i = 0; i < bursts; i++) { await f.ourBurst(); await sleep(1200); }
    f.ended = true;
    if (f.linked) { f.linked = false; f.say('DISCONNECTED'); f.bufferGone(); }
  };
  // The peer's last ACK: everything of ours acknowledged while connected.
  f.ackAll = () => {
    f.lastDecode = Date.now(); f.slotEnd = f.lastDecode + TURN_MS;
    f.say('SN 15.0'); f.mark('decode');
    f.pending = 0; f.say('BUFFER 0');
  };
  // A chat-framed line from the peer (Ortoo's "<len> <text>"), e.g. "\x01ACK …".
  f.sendChat = (text) => f.sendData(Buffer.from(`${text.length} ${text}`, 'utf8'));
  f.count = (re, since = 0) => f.lines.filter((x) => x.at >= since && re.test(x.l)).length;
  f.find = (re, since = 0) => f.lines.find((x) => x.at >= since && re.test(x.l)) || null;
  // Drop the modem connection (Ortoo reconnects): a new connection, no SN line on it yet.
  f.kick = () => { if (f.sock) f.sock.destroy(); if (f.dataSock) f.dataSock.destroy(); };
  f.stop = () => { f.kick(); f.servers.forEach((s) => s.close()); };
  return f;
}

module.exports = { fakeVara, fakeVarde, sleep, sleepUntil, TURN_MS, PEER_TURN_MS, PEER_DATA_MS, PEER_ACK_MS, OUR_ACK_MS, OUR_DATA_MS };
