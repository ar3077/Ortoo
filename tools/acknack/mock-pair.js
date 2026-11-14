// Fake two-station VardeFM for tools/acknack-test.js: side A 8330/8331, side B 8340/8341.
// Relays data between the data ports, reports BUFFER n / BUFFER 0 to the sender,
// CONNECT -> CONNECTED on both, DISCONNECT -> DISCONNECTED on both.
// Options: --late-buffer0 (BUFFER 0 1500 ms after relay, so replies beat it)
//          --b2a-delay <ms> (delay B->A data)   --mangle-ack (B->A \x01ACK crc -> 00000000)
//          --corrupt-file (flip bytes in B->A file frames)
'use strict';
const net = require('net');
const argv = process.argv.slice(2);
const opt = (k) => argv.includes(k);
const num = (k, d) => (argv.includes(k) ? Number(argv[argv.indexOf(k) + 1]) : d);
const LATE0 = opt('--late-buffer0');
const B2A_DELAY = num('--b2a-delay', 150);
const t0 = Date.now();
const out = (...a) => console.log(`+${String(Date.now() - t0).padStart(6)} PAIR`, ...a);

const sides = { A: { cmdPort: 8330, dataPort: 8331 }, B: { cmdPort: 8340, dataPort: 8341 } };
const other = (s) => (s === 'A' ? 'B' : 'A');
let connected = false;

function cmd(s, line) { const c = sides[s].cmd; if (c) { out(`${s} CMD >`, line); c.write(`${line}\r`); } }

for (const s of ['A', 'B']) {
  const side = sides[s];
  net.createServer((sock) => {
    side.cmd = sock; out(`${s} command port connected`);
    let buf = '';
    sock.setEncoding('latin1');
    sock.on('data', (c) => {
      buf += c; let i;
      while ((i = buf.search(/[\r\n]/)) !== -1) {
        const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
        if (!line) continue;
        out(`${s} CMD <`, line);
        const [w, ...rest] = line.split(/\s+/);
        const W = w.toUpperCase();
        if (W === 'VERSION') cmd(s, opt('--vara') ? 'VERSION VARA FM v4.4.0' : 'VERSION VardeFM mock-pair');
        else if (W === 'MYCALL') { side.call = rest[0]; cmd(s, 'OK'); }
        else if (W === 'CONNECT') {
          cmd(s, 'OK');
          const line2 = `CONNECTED ${side.call} ${rest[1]} NARROW`;
          setTimeout(() => { connected = true; cmd(s, line2); cmd(other(s), line2); }, 100);
        } else if (W === 'DISCONNECT') {
          cmd(s, 'OK');
          setTimeout(() => { connected = false; cmd('A', 'DISCONNECTED'); cmd('B', 'DISCONNECTED'); }, 100);
        } else cmd(s, 'OK');
      }
    });
    sock.on('error', () => {});
  }).listen(side.cmdPort, '127.0.0.1');

  net.createServer((sock) => {
    side.data = sock; out(`${s} data port connected`);
    sock.on('data', (chunk) => {
      if (!connected) { out(`${s} DATA < ${chunk.length} B while not connected; dropped`); return; }
      let c = chunk;
      const txt = c.toString('latin1');
      out(`${s} DATA < ${c.length} B ${JSON.stringify(txt.slice(0, 70))}`);
      if (s === 'B' && opt('--mangle-ack') && /\x01ACK [0-9a-f]+ /.test(txt)) {
        c = Buffer.from(txt.replace(/\x01ACK [0-9a-f]+ /, '\x01ACK 00000000 '), 'latin1');
        out('B->A ACK crc mangled to 00000000');
      }
      if (s === 'B' && opt('--corrupt-file') && /^\d+#/.test(txt) && c.length > 40) {
        c = Buffer.from(c); for (let i = 20; i < c.length - 10; i += 7) c[i] ^= 0x55;
        out('B->A file frame corrupted');
      }
      if (s === 'A' && opt('--corrupt-a2b') && /^\d+#/.test(txt) && c.length > 40) {
        c = Buffer.from(c); for (let i = 20; i < c.length - 10; i += 7) c[i] ^= 0x55;
        out('A->B file frame corrupted');
      }
      cmd(s, `BUFFER ${c.length}`);
      const delay = s === 'B' ? B2A_DELAY : 150;
      setTimeout(() => { const d = sides[other(s)].data; if (d) d.write(c); }, delay);
      setTimeout(() => cmd(s, 'BUFFER 0'), LATE0 ? delay + 1500 : delay + 250);
    });
    sock.on('error', () => {});
  }).listen(side.dataPort, '127.0.0.1');
}
out(`listening; options ${JSON.stringify(argv)}`);
