// acknack-test.js: in-session ACK/NACK scenarios (and the Deliveries list /
// Sent copies / file links) against a two-station fake VardeFM.
//
//   node tools/acknack-test.js [--workdir DIR] [scenario ...]   (default: all)
//
// Ports: fake modem side A 8330/8331, side B 8340/8341 (tools/acknack/mock-pair.js);
// Ortoo A on HTTP 3030, Ortoo B on 3040 (ortoo-to-ortoo only).
// Side B is played by tools/stationB.js (a copy re-pointed at 8340/8341).
// sentcopy and links also drive headless Edge (tools/acknack/panelcheck.js,
// themeshots.js; DevTools ports 9334/9335). sentcopy reads an ICS213 and a
// HAvBED form from tools/test-files/forms (git-ignored, local only; another
// folder with ACKNACK_FORMS_DIR) and is skipped, not failed, without them.
// Runs, generated files and screenshots go in the work dir (default: a new
// temp folder). Exits 0 unless a scenario fails.
'use strict';
const { spawn } = require('child_process');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');

const TOOLS = __dirname;
const HELPERS = path.join(TOOLS, 'acknack');
const SERVER = path.join(TOOLS, '..', 'server.js');
// Test servers' KISS port: nothing listens there. Never the default 8100, where
// the real modem's KISS port may be (a test server could transmit through it).
const DEAD_KISS_PORT = 8399;
// "Disconnect after my file is delivered": a short quiet time (10 s otherwise).
const QUIET_MS = 2000;
const STAYS_MS = QUIET_MS + 5000; // past it, plus the up to 3 s wait for stationB's first S/N report
const AFTER_FILE = /^\*\*\* File delivered; disconnecting \(Settings: disconnect after file\)$/;
const AUTO_DISC = /File delivered; disconnecting|Disconnecting automatically/; // that line or the old one
const argv = process.argv.slice(2);
const wdArg = argv.indexOf('--workdir');
const DIR = wdArg !== -1 ? path.resolve(argv.splice(wdArg, 2)[1]) : fs.mkdtempSync(path.join(os.tmpdir(), 'ortoo-acknack-'));
fs.mkdirSync(DIR, { recursive: true });
const SHOTS = path.join(DIR, 'shots');
fs.mkdirSync(SHOTS, { recursive: true });
const STATIONB = path.join(DIR, 'stationB-8340.js');

// stationB copy pointed at side B of mock-pair.
fs.writeFileSync(STATIONB, fs.readFileSync(path.join(TOOLS, 'stationB.js'), 'utf8')
  .replace('const CMD_PORT = 8310;', 'const CMD_PORT = 8340;')
  .replace('const DATA_PORT = 8311;', 'const DATA_PORT = 8341;')
  .replace("path.join(__dirname, '..', 'server.js')", JSON.stringify(SERVER)));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function makeFile(name, kb, seed) {
  let s = seed; const rnd = (n) => { s = (s * 1103515245 + 12345) & 0x7fffffff; return s % n; };
  const text = Array.from({ length: kb * 20 }, (_, i) => `${i} ${Array.from({ length: 6 }, () => String.fromCharCode(97 + rnd(26))).join('')}\n`).join('');
  const p = path.join(DIR, 'files', name); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text);
  return p;
}

function req(port, method, p, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port, path: p, method, headers }, (res) => {
      let d = ''; res.on('data', (c) => { d += c; }); res.on('end', () => resolve({ status: res.statusCode, body: d }));
    });
    r.on('error', reject); r.end(body);
  });
}

class Run {
  constructor(name) { this.name = name; this.t0 = Date.now(); this.lines = []; this.procs = []; this.dir = path.join(DIR, 'runs', name); fs.rmSync(this.dir, { recursive: true, force: true }); fs.mkdirSync(this.dir, { recursive: true }); }
  log(who, text) { const l = `+${String(Date.now() - this.t0).padStart(6)} ${who} ${text}`; this.lines.push({ who, text, t: Date.now() - this.t0 }); fs.appendFileSync(path.join(this.dir, 'transcript.txt'), l + '\n'); }
  spawn(who, args, env = {}) {
    const p = spawn(process.execPath, args, { env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'pipe'] });
    let buf = '';
    const onOut = (c) => { buf += c; let i; while ((i = buf.indexOf('\n')) !== -1) { const l = buf.slice(0, i).replace(/\r$/, ''); buf = buf.slice(i + 1); if (who !== 'ORTOO-A' && who !== 'ORTOO-B') this.log(who, l); else fs.appendFileSync(path.join(this.dir, `${who}.console.txt`), l + '\n'); } };
    p.stdout.setEncoding('utf8'); p.stdout.on('data', onOut); p.stderr.setEncoding('utf8'); p.stderr.on('data', onOut);
    this.procs.push(p); return p;
  }
  ortoo(who, call, cmdPort, httpPort, opts = {}) {
    const sdir = path.join(this.dir, who); fs.mkdirSync(path.join(sdir, 'downloads'), { recursive: true });
    const settings = { callsign: call, varaCmdPort: cmdPort, varaDataPort: cmdPort + 1, httpPort, saveLog: false, autoDisconnectAfterFile: !!opts.autoDisc, kissHost: '127.0.0.1', kissPort: opts.kissPort || DEAD_KISS_PORT, downloadDir: opts.downloadDir || path.join(sdir, 'downloads').replace(/\\/g, '/') };
    Object.assign(settings, opts.extraSettings || {});
    fs.writeFileSync(path.join(sdir, 'settings.json'), JSON.stringify(settings, null, 2));
    if (opts.seed) opts.seed(sdir);
    this.spawn(who, [SERVER], { ORTOO_SETTINGS: path.join(sdir, 'settings.json'), ORTOO_AFTER_FILE_QUIET_MS: String(QUIET_MS) });
    this.watch(who, httpPort);
    return { who, httpPort, debugLog: path.join(sdir, 'ortoo-debug.log') };
  }
  watch(who, port) {
    const go = () => {
      const r = http.get({ host: '127.0.0.1', port, path: '/api/events' }, (res) => {
        let buf = ''; res.setEncoding('utf8');
        res.on('data', (c) => { buf += c; let i; while ((i = buf.indexOf('\n\n')) !== -1) { const b = buf.slice(0, i); buf = buf.slice(i + 2); const ev = /^event: (.*)$/m.exec(b); const d = /^data: (.*)$/m.exec(b); if (ev && d && ev[1] === 'log') { const e = JSON.parse(d[1]); this.log(who, `${e.kind === 'sys' ? '***' : `${e.kind.toUpperCase()}(${e.peer || 'no peer'})`} ${e.text}`); if (e.tone) this.lines[this.lines.length - 1].tone = e.tone; } } });
        res.on('error', () => {});
      });
      r.on('error', () => { if (!this.ended) setTimeout(go, 300); }); this.reqs = [...(this.reqs || []), r];
    };
    go();
  }
  async waitFor(who, re, ms = 10000) {
    const end = Date.now() + ms;
    while (Date.now() < end) { const l = this.lines.find((x) => x.who === who && re.test(x.text)); if (l) return l; await sleep(100); }
    throw new Error(`timeout waiting for ${who} ${re}`);
  }
  async state(o) { try { return JSON.parse((await req(o.httpPort, 'GET', '/api/state')).body).state; } catch { return {}; } }
  async waitState(o, pred, ms = 10000) { const end = Date.now() + ms; while (Date.now() < end) { if (pred(await this.state(o))) return; await sleep(100); } throw new Error(`timeout waiting for state on ${o.who}`); }
  async connect(a, target) { await this.waitState(a, (s) => s.vara === 'online'); await req(a.httpPort, 'POST', '/api/connect', JSON.stringify({ callsign: target }), { 'Content-Type': 'application/json' }); await this.waitState(a, (s) => s.session === 'connected'); }
  async sendFile(a, file, claimedPath) {
    const data = fs.readFileSync(file);
    const extra = claimedPath ? { 'x-filepath': encodeURIComponent(claimedPath) } : {};
    for (;;) { const r = await req(a.httpPort, 'POST', '/api/sendfile', data, { 'x-filename': encodeURIComponent(path.basename(file)), 'Content-Length': data.length, ...extra }); if (r.status === 200) return; if (!/Still sending/.test(r.body)) throw new Error(`sendfile: ${r.status} ${r.body}`); await sleep(100); }
  }
  stationB(cmds = []) { const p = this.spawn('B', [STATIONB, 'N0BBB']); this.sb = p; for (const c of cmds) p.stdin.write(`${c}\n`); return p; }
  sbCmd(c) { this.log('B-IN', c); this.sb.stdin.write(`${c}\n`); }
  checks = [];
  check(ok, what) { this.checks.push({ ok, what }); }
  skip(why) { this.skipped = why; }
  // Make the next sends' Sent copy fail, as sentcopy-fail does at startup: a
  // file where <downloads>\Sent would go (the real folder is moved aside).
  blockSent(who) {
    const sent = path.join(this.dir, who, 'downloads', 'Sent');
    if (fs.existsSync(sent)) fs.renameSync(sent, `${sent}.real`);
    fs.writeFileSync(sent, 'a file where the Sent folder would go');
  }
  unblockSent(who) {
    const sent = path.join(this.dir, who, 'downloads', 'Sent');
    fs.rmSync(sent, { force: true });
    if (fs.existsSync(`${sent}.real`)) fs.renameSync(`${sent}.real`, sent);
  }
  has(who, re) { return this.lines.some((x) => x.who === who && re.test(x.text)); }
  async end() { this.ended = true; for (const q of this.reqs || []) q.destroy(); for (const p of this.procs) p.kill(); await sleep(400); }
}

const crcOf = (f) => zlib.crc32(fs.readFileSync(f)).toString(16).padStart(8, '0');

const getJson = async (port, p) => JSON.parse((await req(port, 'GET', p)).body);

const scenarios = {
  async 'sentcopy'(r) {
    // Real forms from tools/test-files/forms (git-ignored, not in a fresh clone).
    const FX = process.env.ACKNACK_FORMS_DIR || path.join(TOOLS, 'test-files', 'forms');
    const fx = fs.existsSync(FX) ? fs.readdirSync(FX) : [];
    if (!fx.some((n) => /ICS213/.test(n)) || !fx.some((n) => /HAvBED/.test(n))) {
      return r.skip(`needs an ICS213 and a HAvBED form in ${FX} (git-ignored, local only)`);
    }
    const outF = path.join(DIR, 'files', '20261031_1545_UTC_ICS213_PVC_Pomona_Valley_Hospital_Medical_Center_KO6NGO.json');
    fs.mkdirSync(path.dirname(outF), { recursive: true });
    fs.copyFileSync(path.join(FX, fx.find((n) => /ICS213/.test(n))), outF);
    const inF = path.join(FX, fx.find((n) => /HAvBED/.test(n)));
    r.spawn('PAIR', [path.join(HELPERS, 'mock-pair.js')]); await sleep(300);
    const day = (() => { const d = new Date(); const p = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`; })();
    const a = r.ortoo('A', 'N0AAA', 8330, 3030, {
      extraSettings: { showDeliveries: true, deliveriesWidth: 420, fontSize: 16, colorTheme: 'dark-blue' },
      seed: (sdir) => fs.writeFileSync(path.join(sdir, `deliveries-${day}.json`), JSON.stringify([{ id: 'old-1', ts: Date.now() - 3600e3, day, dir: 'tx', peer: 'N0BBB', name: '20261031_0900_UTC_ICS213_OLDER_SEND_N0AAA.json', size: 1234, path: null, status: 'delivered', at: '10:00' }])),
    });
    r.stationB(['/ack on']);
    await r.connect(a, 'N0BBB');
    await r.sendFile(a, outF); await r.waitFor('A', /Delivered: 20261031_1545/, 8000);
    r.sbCmd(`/send ${inF}`); await r.waitFor('A', /Received file .*HAvBED/, 8000);
    const list = await getJson(3030, '/api/deliveries');
    const tx = list.find((d) => d.dir === 'tx' && d.id !== 'old-1'); const rx = list.find((d) => d.dir === 'rx');
    const sentDir = path.join(r.dir, 'A', 'downloads', 'Sent');
    r.check(tx && tx.path === path.join(sentDir, path.basename(outF)), `sent row path = Sent copy (${tx && tx.path})`);
    r.check(tx && fs.existsSync(tx.path) && Buffer.compare(fs.readFileSync(tx.path), fs.readFileSync(outF)) === 0, 'Sent copy is byte-identical to the sent file');
    r.check(tx && crcOf(tx.path) === crcOf(outF), `crc32 ${tx && crcOf(tx.path)} = ${crcOf(outF)}`);
    // send the same file again: duplicate naming
    await r.sendFile(a, outF);
    for (let i = 0; i < 80 && r.lines.filter((x) => x.who === 'A' && /Delivered: 20261031_1545/.test(x.text)).length < 2; i++) await sleep(100);
    const names = fs.readdirSync(sentDir).sort();
    r.check(names.length === 2 && names.includes('20261031_1545_UTC_ICS213_PVC_Pomona_Valley_Hospital_Medical_Center_KO6NGO (1).json'), `second send -> "(1)" copy: ${names.join(' | ')}`);
    r.check(rx && rx.path && fs.existsSync(rx.path), 'received row has its saved path');
    const of = await req(3030, 'POST', '/api/deliveries/open-folder', JSON.stringify({ id: 'old-1' }), { 'Content-Type': 'application/json' });
    r.check(of.status === 404, `open-folder on old row without copy -> ${of.status}`);
    const out = await new Promise((resolve) => { const p = spawn(process.execPath, [path.join(HELPERS, 'panelcheck.js'), 'http://127.0.0.1:3030/', SHOTS, String(r.width || 1500)]); let o = ''; p.stdout.on('data', (c) => { o += c; }); p.stderr.on('data', (c) => { o += c; }); p.on('exit', () => resolve(o)); });
    fs.writeFileSync(path.join(r.dir, 'panel.json'), out);
    const st = JSON.parse(fs.readFileSync(path.join(r.dir, 'A', 'settings.json'), 'utf8'));
    r.check(st.deliveriesWidthPct === 35, `saved width 420 px (<30%) -> deliveriesWidthPct ${st.deliveriesWidthPct}`);
  },
  async 'sentcopy-fail'(r) {
    const f = makeFile('cannot-copy.txt', 1, 5);
    r.spawn('PAIR', [path.join(HELPERS, 'mock-pair.js')]); await sleep(300);
    const a = r.ortoo('A', 'N0AAA', 8330, 3030, { seed: (sdir) => fs.writeFileSync(path.join(sdir, 'downloads', 'Sent'), 'a file where the Sent folder would go') });
    r.stationB(['/ack on']);
    await r.connect(a, 'N0BBB');
    await r.sendFile(a, f); await r.waitFor('A', /Delivered: cannot-copy/, 8000);
    const slog = JSON.parse((await req(3030, 'GET', '/api/state')).body).log.map((e) => e.text);
    const w = slog.find((t) => /^Warning: could not save a copy of cannot-copy\.txt in .*Sent \(E\w+\); the file is still being sent$/.test(t));
    r.check(!!w && slog.indexOf(w) < slog.findIndex((t) => /^Sending file cannot-copy/.test(t)) + 2, `warning in the display: "${w && w.replace(/ in .*Sent/, ' in …\\Sent')}"`);
    r.check(r.has('B', /FILE < cannot-copy.txt/), 'the file was still sent and received');
    const list = await getJson(3030, '/api/deliveries');
    r.check(list[0].path === null, 'no path recorded');
  },
  async 'links'(r) {
    const okF = makeFile('ics213.json', 0, 0); fs.writeFileSync(okF, JSON.stringify({ form: 'ICS 213 General Message', version: 'V08', messageDetails: { subject: 'test' } }));
    const nackF = makeFile('nacked.json', 0, 0); fs.writeFileSync(nackF, '{"x":2}');
    const noPathF = makeFile('nopath.txt', 1, 7);
    const inF = makeFile('incoming.json', 0, 0); fs.writeFileSync(inF, '{"y":3}');
    r.spawn('PAIR', [path.join(HELPERS, 'mock-pair.js')]); await sleep(300);
    const a = r.ortoo('A', 'N0AAA', 8330, 3030); r.stationB(['/ack on']);
    await r.connect(a, 'N0BBB');
    // Every sent file gets a Sent\ copy, so its lines are linked (claimed path or not).
    await r.sendFile(a, okF, okF); await r.waitFor('A', /Delivered: ics213/, 8000);
    r.sbCmd('/ack nack'); await sleep(300);
    await r.sendFile(a, nackF); await r.waitFor('A', /nacked.json rejected/, 8000);
    r.sbCmd('/ack on'); await sleep(300);
    // No path at all: the Sent copy fails and no path is claimed -> no link.
    r.blockSent('A');
    await r.sendFile(a, noPathF); await r.waitFor('A', /Delivered: nopath/, 8000);
    r.unblockSent('A');
    r.sbCmd(`/send ${inF}`); await r.waitFor('A', /Received file incoming/, 8000);
    const log = JSON.parse((await req(3030, 'GET', '/api/state')).body).log.filter((e) => e.kind === 'sys' && !/^Warning: could not save a copy/.test(e.text));
    const refd = (re) => log.filter((e) => re.test(e.text)).map((e) => !!(e.delivery && e.fileName && e.text.includes(e.fileName)));
    r.check(refd(/ics213.json/).length === 3 && refd(/ics213.json/).every(Boolean), `ics213.json (Sent copy + claimed path): Sending / sent / ✓ Delivered lines all linked (${refd(/ics213.json/)})`);
    r.check(refd(/nacked.json/).length === 3 && refd(/nacked.json/).every(Boolean), `nacked.json (Sent copy only): Sending / sent / ✗ rejected lines all linked (${refd(/nacked.json/)})`);
    const nopathRow = (await getJson(3030, '/api/deliveries')).find((d) => d.name === 'nopath.txt') || {};
    r.check(nopathRow.path === null, `nopath.txt: Sent copy failed, nothing claimed -> path ${nopathRow.path}`);
    r.check(refd(/nopath.txt/).length === 3 && refd(/nopath.txt/).every((x) => !x), `nopath.txt (no path): no link (${refd(/nopath.txt/)})`);
    r.check(refd(/Received file incoming/).every(Boolean), 'received line linked');
    const sdir = path.join(r.dir, 'A'); const st = JSON.parse(fs.readFileSync(path.join(sdir, 'settings.json'), 'utf8'));
    const shots = SHOTS; fs.mkdirSync(shots, { recursive: true });
    await req(3030, 'POST', '/api/settings', JSON.stringify({ showDeliveries: true, fontSize: 16 }), { 'Content-Type': 'application/json' });
    const out = await new Promise((resolve) => { const p = spawn(process.execPath, [path.join(HELPERS, 'themeshots.js'), 'http://127.0.0.1:3030/', shots]); let o = ''; p.stdout.on('data', (c) => { o += c; }); p.stderr.on('data', (c) => { o += c; }); p.on('exit', () => resolve(o)); });
    fs.writeFileSync(path.join(r.dir, 'themes.json'), out);
    r.check(/hoverDarkBlue/.test(out), 'theme screenshots taken');
  },
  async 'deliveries-varafm'(r) {
    const outF = makeFile('vara-out.txt', 4, 41); const inJ = makeFile('vara-in.json', 0, 0); fs.writeFileSync(inJ, '{"a":1}');
    const inT = makeFile('vara-in.txt', 2, 42);
    r.spawn('PAIR', [path.join(HELPERS, 'mock-pair.js'), '--vara']); await sleep(300);
    const a = r.ortoo('A', 'N0AAA', 8330, 3030, { kissPort: DEAD_KISS_PORT }); r.stationB(['/ack off']);
    await r.connect(a, 'N0BBB');
    await r.sendFile(a, outF); await r.waitFor('A', /vara-out\.txt sent/, 8000);
    r.sbCmd(`/send ${inJ}`); await r.waitFor('A', /Received file vara-in\.json/, 8000);
    r.sbCmd(`/send ${inT}`); await r.waitFor('A', /Received file vara-in\.txt/, 8000);
    const list = await getJson(3030, '/api/deliveries');
    const by = (n) => list.find((d) => d.name === n) || {};
    r.check(by('vara-out.txt').text === 'Sent (no confirmation on VARA FM)' && by('vara-out.txt').tone === 'pending', `sent: "${by('vara-out.txt').text}"`);
    r.check(by('vara-in.json').text === 'Saved, ACK not sent (no KISS)', `received .json: "${by('vara-in.json').text}"`);
    r.check(by('vara-in.txt').text === 'Saved', `received non-JSON: "${by('vara-in.txt').text}"`);
    r.check(!r.has('A', /Delivered|no confirmation|confirmation sent/), 'no in-session confirmation lines on VARA FM');
  },
  async 'deliveries'(r) {
    const okF = makeFile('report-ok.json', 0, 0); fs.writeFileSync(okF, JSON.stringify({ net: 'Keystone ARES', checkins: [{ call: 'K3ABC', signal: 59, traffic: null, ok: true }, { call: 'W3XYZ', signal: 57, traffic: 'routine', ok: false }] }));
    const nackF = makeFile('rejected.txt', 4, 31); const quietF = makeFile('unanswered.txt', 4, 32); const inF = makeFile('incoming-net.json', 0, 0);
    fs.writeFileSync(inF, JSON.stringify({ from: 'N0BBB', items: Array.from({ length: 30 }, (_, i) => ({ seq: i + 1, msg: `item ${i + 1}`, done: i % 3 === 0 })) }));
    const otherF = makeFile('other.txt', 1, 33);
    const badClaimF = makeFile('nocopy-badclaim.txt', 2, 35); const goodClaimF = makeFile('nocopy-claim.txt', 2, 36);
    const lostF = makeFile('in-flight.txt', 4, 34);
    const sentDir = path.join(r.dir, 'A', 'downloads', 'Sent');
    r.spawn('PAIR', [path.join(HELPERS, 'mock-pair.js')]); await sleep(300);
    const a = r.ortoo('A', 'N0AAA', 8330, 3030); r.stationB(['/ack on']);
    await r.connect(a, 'N0BBB');
    await r.sendFile(a, okF, okF); await r.waitFor('A', /Delivered: report-ok/, 8000);                 // sent ✓ (Sent copy; claim not needed)
    r.sbCmd('/ack nack'); await sleep(300);
    await r.sendFile(a, nackF, otherF); await r.waitFor('A', /rejected\.txt rejected/, 8000);        // sent ✗ (Sent copy; wrong claim ignored)
    r.sbCmd('/ack off'); await sleep(300);
    await r.sendFile(a, quietF); await r.waitFor('A', /no confirmation from/, 40000);                   // sent ? (30 s timeout)
    r.sbCmd('/ack on'); r.sbCmd(`/send ${inF}`); await r.waitFor('A', /Received file incoming-net/, 8000); // received
    // Sent copy fails: the claimed path is the fallback, kept only if it holds the sent bytes.
    r.blockSent('A');
    await r.sendFile(a, badClaimF, otherF); await r.waitFor('A', /Delivered: nocopy-badclaim/, 8000);   // claim = a DIFFERENT file
    await r.sendFile(a, goodClaimF, goodClaimF); await r.waitFor('A', /Delivered: nocopy-claim/, 8000); // claim = the same bytes
    r.unblockSent('A');
    r.sbCmd('/ack off'); await sleep(300);
    await r.sendFile(a, lostF); await r.waitFor('A', /in-flight\.txt sent/, 8000);                     // awaiting when the app dies
    const before = await getJson(3030, '/api/deliveries');
    const by = (list, n) => list.find((d) => d.name === n) || {};
    r.check(before.length === 7 && before[0].name === 'in-flight.txt', `7 rows, newest first (got ${before.map((d) => d.name).join(', ')})`);
    r.check(by(before, 'report-ok.json').text?.startsWith('✓ Delivered ') && by(before, 'report-ok.json').tone === 'ok', `sent ✓: "${by(before, 'report-ok.json').text}"`);
    r.check(by(before, 'report-ok.json').path === path.join(sentDir, 'report-ok.json'), `sent ✓ row path = Sent copy (${by(before, 'report-ok.json').path})`);
    r.check(by(before, 'rejected.txt').text === '✗ Rejected: DECODE ERROR' && by(before, 'rejected.txt').tone === 'fail', `sent ✗: "${by(before, 'rejected.txt').text}"`);
    r.check(by(before, 'rejected.txt').path === path.join(sentDir, 'rejected.txt'), `sent ✗ row path = Sent copy, wrong claim ignored (${by(before, 'rejected.txt').path})`);
    r.check(by(before, 'nocopy-badclaim.txt').path === null, `Sent copy failed + claimed path holding other bytes -> NOT recorded (path ${by(before, 'nocopy-badclaim.txt').path})`);
    r.check(by(before, 'nocopy-claim.txt').path === goodClaimF, `Sent copy failed + claimed path holding the same bytes -> claim recorded (${by(before, 'nocopy-claim.txt').path})`);
    r.check(by(before, 'unanswered.txt').text === '? No confirmation' && by(before, 'unanswered.txt').tone === 'warn', `sent ?: "${by(before, 'unanswered.txt').text}"`);
    r.check(by(before, 'incoming-net.json').text === '✓ Saved, confirmation sent' && by(before, 'incoming-net.json').dir === 'rx' && by(before, 'incoming-net.json').peer === 'N0BBB', `received: "${by(before, 'incoming-net.json').text}"`);
    r.check(by(before, 'in-flight.txt').text === 'Awaiting confirmation', `in flight: "${by(before, 'in-flight.txt').text}"`);
    r.check(new Set(before.map((d) => d.id)).size === before.length, 'no duplicate rows');
    const view = await getJson(3030, `/api/deliveries/view?id=${by(before, 'incoming-net.json').id}`);
    r.check(view.text === fs.readFileSync(inF, 'utf8') && !view.binary, 'quick view returns the received file');
    const viewTx = await req(3030, 'GET', `/api/deliveries/view?id=${by(before, 'report-ok.json').id}`);
    r.check(viewTx.status === 200 && JSON.parse(viewTx.body).text === fs.readFileSync(okF, 'utf8'), `quick view returns the Sent copy (HTTP ${viewTx.status})`);
    const noView = await req(3030, 'GET', `/api/deliveries/view?id=${by(before, 'nocopy-badclaim.txt').id}`);
    r.check(noView.status === 404, `no quick view without a known path (HTTP ${noView.status})`);

    // The display line of the received file carries what the click needs (no text parsing).
    const st0 = await getJson(3030, '/api/state');
    const line = st0.log.find((e) => /^Received file incoming-net\.json/.test(e.text));
    r.check(line && line.delivery === by(before, 'incoming-net.json').id && line.fileName === 'incoming-net.json'
      && / from N0BBB, saved to .*incoming-net\.json, confirmation sent$/.test(line.text), 'receive line: text + delivery id + fileName');

    // Panel settings: width in % of the window, clamped to 15-70, saved to settings.json.
    const setPct = async (pct) => { await req(3030, 'POST', '/api/settings', JSON.stringify({ deliveriesWidthPct: pct }), { 'Content-Type': 'application/json' }); return (await getJson(3030, '/api/settings')).deliveriesWidthPct; };
    const got = [await setPct(5), await setPct(99), await setPct(45)];
    r.check(got[0] === 15 && got[1] === 70 && got[2] === 45, `deliveriesWidthPct 5 / 99 / 45 -> ${got.join(' / ')} (expected 15 / 70 / 45)`);
    await req(3030, 'POST', '/api/settings', JSON.stringify({ showDeliveries: true }), { 'Content-Type': 'application/json' });
    const saved = JSON.parse(fs.readFileSync(path.join(r.dir, 'A', 'settings.json'), 'utf8'));
    r.check(saved.showDeliveries === true && saved.deliveriesWidthPct === 45, `settings.json: showDeliveries ${saved.showDeliveries}, deliveriesWidthPct ${saved.deliveriesWidthPct}`);

    // Kill Ortoo A (like a crash) while in-flight.txt awaits confirmation, then start it again
    // with the same settings file.
    const aProc = r.procs.find((p) => p.spawnargs.includes(SERVER)); aProc.kill(); await sleep(800);
    const day = new Date(); const p2 = (n) => String(n).padStart(2, '0');
    const file = path.join(r.dir, 'A', `deliveries-${day.getFullYear()}-${p2(day.getMonth() + 1)}-${p2(day.getDate())}.json`);
    r.check(fs.existsSync(file), `daily file next to the debug log: ${path.basename(file)}`);
    r.spawn('A', [SERVER], { ORTOO_SETTINGS: path.join(r.dir, 'A', 'settings.json') });
    await r.waitState(a, (s) => s.vara === 'online');
    const after = await getJson(3030, '/api/deliveries');
    r.check(after.length === 7, `list reloaded after restart (${after.length} rows)`);
    r.check(['report-ok.json', 'rejected.txt', 'unanswered.txt', 'incoming-net.json', 'nocopy-badclaim.txt', 'nocopy-claim.txt']
      .every((n) => by(after, n).text === by(before, n).text && by(after, n).path === by(before, n).path), 'finished rows (status and path) unchanged after restart');
    r.check(by(after, 'in-flight.txt').text === '? Unknown (app restarted)' && by(after, 'in-flight.txt').tone === 'warn', `in-flight row after restart: "${by(after, 'in-flight.txt').text}"`);
    const st = await getJson(3030, '/api/settings');
    r.check(st.showDeliveries === true && st.deliveriesWidthPct === 45, `after restart: showDeliveries ${st.showDeliveries}, deliveriesWidthPct ${st.deliveriesWidthPct}`);
    const init = await new Promise((resolve) => {
      http.get({ host: '127.0.0.1', port: 3030, path: '/api/events' }, (res) => {
        let b = ''; res.setEncoding('utf8');
        res.on('data', (c) => { b += c; const m = /^event: init\ndata: (.*)$/m.exec(b); if (m) { res.destroy(); resolve(JSON.parse(m[1])); } });
      });
    });
    r.check(init.deliveries.length === 7 && init.deliveries[0].name === 'in-flight.txt', 'SSE init carries the list for the panel, newest first');
    const bad = await req(3030, 'POST', '/api/deliveries/open-folder', JSON.stringify({ id: 'nope' }), { 'Content-Type': 'application/json' });
    r.check(bad.status === 404, `open-folder with an unknown id refused (HTTP ${bad.status})`);
  },
  // ---- sender paths (A sends to stationB) ----
  async 'send-ack'(r) {
    const f = makeFile('alpha.txt', 4, 1);
    r.spawn('PAIR', [path.join(HELPERS, 'mock-pair.js')]); await sleep(300);
    const a = r.ortoo('A', 'N0AAA', 8330, 3030, { autoDisc: true }); r.stationB(['/ack on']);
    await r.connect(a, 'N0BBB'); await r.sendFile(a, f);
    await r.waitFor('A', /Disconnected from/, 12000);
    r.check(r.has('B', new RegExp(`FILE < alpha.txt: .* crc32 ${crcOf(f)}`)), `B decoded alpha.txt with crc ${crcOf(f)}`);
    r.check(r.has('B', /ACK  > ACK [0-9a-f]{8} \d+ alpha.txt/), 'B replied \\x01ACK');
    r.check(r.has('A', /^\*\*\* ✓ Delivered: alpha\.txt, confirmed by N0BBB at \d\d:\d\d$/), 'A: ✓ Delivered line');
    r.check(r.has('A', AFTER_FILE), 'A: "File delivered; disconnecting" after the ACK');
    r.check(!r.lines.some((x) => x.who === 'A' && /^RX/.test(x.text)), 'A shows no control text as chat');
  },
  async 'send-nack'(r) {
    const f = makeFile('bravo.txt', 4, 2);
    r.spawn('PAIR', [path.join(HELPERS, 'mock-pair.js')]); await sleep(300);
    const a = r.ortoo('A', 'N0AAA', 8330, 3030, { autoDisc: true }); r.stationB(['/ack nack']);
    await r.connect(a, 'N0BBB'); await r.sendFile(a, f);
    await r.waitFor('A', /rejected/, 8000); await sleep(STAYS_MS);
    r.check(r.has('A', /^\*\*\* ✗ bravo\.txt rejected by N0BBB: DECODE ERROR$/), 'A: ✗ rejected: DECODE ERROR');
    r.check(!r.has('A', AUTO_DISC) && (await r.state(a)).session === 'connected', 'A stays connected despite auto-disconnect on');
  },
  async 'send-mismatch'(r) {
    const f = makeFile('charlie.txt', 4, 3);
    r.spawn('PAIR', [path.join(HELPERS, 'mock-pair.js'), '--mangle-ack']); await sleep(300);
    const a = r.ortoo('A', 'N0AAA', 8330, 3030, { autoDisc: true }); r.stationB(['/ack on']);
    await r.connect(a, 'N0BBB'); await r.sendFile(a, f);
    await r.waitFor('A', /checksum mismatch/, 8000); await sleep(STAYS_MS);
    r.check(r.has('A', /^\*\*\* ✗ charlie\.txt: N0BBB received a different file \(checksum mismatch\)$/), 'A: ✗ checksum mismatch');
    r.check(!r.has('A', AUTO_DISC) && (await r.state(a)).session === 'connected', 'A stays connected');
  },
  async 'send-timeout'(r) {
    const f = makeFile('delta.txt', 4, 4);
    r.spawn('PAIR', [path.join(HELPERS, 'mock-pair.js')]); await sleep(300);
    const a = r.ortoo('A', 'N0AAA', 8330, 3030, { autoDisc: true }); r.stationB(['/ack off']);
    await r.connect(a, 'N0BBB'); await r.sendFile(a, f);
    const sent = await r.waitFor('A', /delta\.txt sent .*waiting for confirmation/, 8000);
    const to = await r.waitFor('A', /no confirmation from/, 40000);
    await sleep(STAYS_MS);
    r.check(/^\*\*\* \? delta\.txt: no confirmation from N0BBB$/.test(to.text), 'A: ? no confirmation from N0BBB');
    r.check(Math.abs(to.t - sent.t - 30000) < 1000, `timeout after ${((to.t - sent.t) / 1000).toFixed(1)} s (expected 30)`);
    r.check(!r.has('A', AUTO_DISC) && (await r.state(a)).session === 'connected', 'A stays connected after the timeout (not delivered)');
  },
  async 'send-linklost'(r) {
    const f = makeFile('echo.txt', 4, 5);
    r.spawn('PAIR', [path.join(HELPERS, 'mock-pair.js')]); await sleep(300);
    const a = r.ortoo('A', 'N0AAA', 8330, 3030, { autoDisc: false }); r.stationB(['/ack off']);
    await r.connect(a, 'N0BBB'); await r.sendFile(a, f);
    await r.waitFor('A', /waiting for confirmation/, 8000); r.sbCmd('/disc');
    await r.waitFor('A', /Disconnected from/, 5000);
    r.check(r.has('A', /^\*\*\* \? echo\.txt: no confirmation \(link lost\)$/), 'A: ? no confirmation (link lost)');
    const i1 = r.lines.findIndex((x) => /link lost/.test(x.text)); const i2 = r.lines.findIndex((x) => /Disconnected from/.test(x.text));
    r.check(i1 !== -1 && i1 < i2, '"link lost" shown before "Disconnected"');
  },
  async 'send-two-queued'(r) {
    const f1 = makeFile('fox1.txt', 4, 6); const f2 = makeFile('fox2.txt', 4, 7);
    r.spawn('PAIR', [path.join(HELPERS, 'mock-pair.js'), '--b2a-delay', '3000']); await sleep(300);
    const a = r.ortoo('A', 'N0AAA', 8330, 3030, { autoDisc: true }); r.stationB(['/ack on']);
    await r.connect(a, 'N0BBB'); await r.sendFile(a, f1); await r.sendFile(a, f2);
    await r.waitFor('A', /Disconnected from/, 15000);
    const L = (re) => r.lines.findIndex((x) => x.who === 'A' && re.test(x.text));
    r.check(L(/fox2\.txt sent/) < L(/Delivered: fox1/), 'fox2 was sent while fox1 still awaited confirmation');
    r.check(L(/Delivered: fox1/) !== -1 && L(/Delivered: fox2/) !== -1, 'both ✓ Delivered');
    r.check(L(AFTER_FILE) > L(/Delivered: fox2/), '"File delivered; disconnecting", only after the last confirmation');
  },
  async 'send-ack-before-buffer0'(r) {
    const f = makeFile('golf.txt', 4, 8);
    r.spawn('PAIR', [path.join(HELPERS, 'mock-pair.js'), '--late-buffer0']); await sleep(300);
    const a = r.ortoo('A', 'N0AAA', 8330, 3030, { autoDisc: false }); r.stationB(['/ack on']);
    await r.connect(a, 'N0BBB'); await r.sendFile(a, f);
    await r.waitFor('A', /Delivered: golf/, 8000); await sleep(2500);
    r.check(r.has('A', /^\*\*\* ✓ Delivered: golf\.txt/), 'A: ✓ Delivered even though the ACK beat BUFFER 0');
    const dbg = fs.readFileSync(path.join(r.dir, 'A', 'ortoo-debug.log'), 'utf8');
    r.check(dbg.indexOf('CTRL < ACK') < dbg.lastIndexOf('CMD < BUFFER 0'), 'debug log: ACK arrived before BUFFER 0');
    r.check(!r.has('A', /no confirmation/), 'no stray timeout later');
  },
  async 'send-nack-unnamed'(r) {
    const f = makeFile('lima.txt', 4, 13);
    r.spawn('PAIR', [path.join(HELPERS, 'mock-pair.js'), '--corrupt-a2b']); await sleep(300);
    const a = r.ortoo('A', 'N0AAA', 8330, 3030, { autoDisc: true }); r.stationB(['/ack on']);
    await r.connect(a, 'N0BBB'); await r.sendFile(a, f);
    await r.waitFor('A', /rejected/, 8000);
    r.check(r.has('B', /ACK  > NACK DECODE ERROR incoming file/), 'B could not decode, NACKed "incoming file"');
    r.check(r.has('A', /^\*\*\* ✗ lima\.txt rejected by N0BBB: DECODE ERROR$/), 'A matched it to lima.txt (oldest awaiting)');
  },
  async 'tones'(r) {
    // ✓ (ack), ✗ (nack), ? (link lost) in one session; checks the tone each line carries
    const f1 = makeFile('t1.txt', 4, 21); const f2 = makeFile('t2.txt', 4, 22); const f3 = makeFile('t3.txt', 4, 23);
    r.spawn('PAIR', [path.join(HELPERS, 'mock-pair.js')]); await sleep(300);
    const a = r.ortoo('A', 'N0AAA', 8330, 3030); r.stationB(['/ack on']);
    await r.connect(a, 'N0BBB');
    await r.sendFile(a, f1); await r.waitFor('A', /Delivered: t1/, 8000);
    r.sbCmd('/ack nack'); await sleep(300); await r.sendFile(a, f2); await r.waitFor('A', /t2\.txt rejected/, 8000);
    r.sbCmd('/ack off'); await sleep(300); await r.sendFile(a, f3); await r.waitFor('A', /t3\.txt sent/, 8000);
    r.sbCmd('/disc'); await r.waitFor('A', /link lost/, 5000);
    const tone = (re) => (r.lines.find((x) => x.who === 'A' && re.test(x.text)) || {}).tone;
    r.check(tone(/✓ Delivered: t1/) === 'ok', `✓ line tone ok (got ${tone(/✓ Delivered: t1/)})`);
    r.check(tone(/✗ t2\.txt rejected/) === 'fail', `✗ line tone fail (got ${tone(/✗ t2\.txt rejected/)})`);
    r.check(tone(/\? t3\.txt: no confirmation \(link lost\)/) === 'warn', `? line tone warn (got ${tone(/\? t3/)})`);
    r.check(!r.lines.some((x) => x.who === 'A' && x.tone && !/^\*\*\* [✓✗?] /.test(x.text)), 'no other line has a tone');
  },
  async 'sb-guard'(r) {
    const f = makeFile('mike.txt', 4, 24);
    r.spawn('PAIR', [path.join(HELPERS, 'mock-pair.js')]); await sleep(300);
    const a = r.ortoo('A', 'N0AAA', 8330, 3030); r.stationB();
    await r.waitState(a, (s) => s.vara === 'online'); await sleep(500);
    r.sbCmd(`/send ${f}`); await sleep(800);
    const before = r.lines.filter((x) => x.who === 'B' && /FILE >/.test(x.text)).length;
    r.check(r.has('B', /not connected; connect from Ortoo first/) && before === 0, '/send before connect refused, nothing sent');
    await r.connect(a, 'N0BBB'); await sleep(300);
    r.sbCmd(`  /send ${f}  `); await r.waitFor('A', /Received file mike\.txt/, 8000);
    r.check(true, '/send while connected (with surrounding spaces) delivered');
    r.sbCmd('/disc'); await r.waitFor('A', /Disconnected from/, 5000); await sleep(300);
    const n = r.lines.filter((x) => x.who === 'B' && /not connected; connect from Ortoo first/.test(x.text)).length;
    r.sbCmd(`/send ${f}`); await sleep(800);
    r.check(r.lines.filter((x) => x.who === 'B' && /not connected; connect from Ortoo first/.test(x.text)).length === n + 1
      && r.lines.filter((x) => x.who === 'B' && /FILE > .*original/.test(x.text)).length === 1, '/send after DISCONNECTED refused, nothing sent');
  },
  // ---- receiver paths (stationB sends to A) ----
  async 'recv-ack'(r) {
    const f = makeFile('hotel.txt', 4, 9);
    r.spawn('PAIR', [path.join(HELPERS, 'mock-pair.js')]); await sleep(300);
    const a = r.ortoo('A', 'N0AAA', 8330, 3030, { autoDisc: true }); r.stationB();
    await r.connect(a, 'N0BBB'); r.sbCmd(`/send ${f}`);
    const rx = await r.waitFor('A', /Received file hotel\.txt/, 8000);
    await sleep(17500); // past the 15 s fallback a receiver used to have
    r.check(/^\*\*\* Received file hotel\.txt \([\d.]+ K?B\) from N0BBB, saved to .*, confirmation sent$/.test(rx.text), 'A: Received file … from N0BBB, confirmation sent');
    r.check(r.has('B', new RegExp(`ACK  < ACK ${crcOf(f)} ${fs.statSync(f).size} hotel\\.txt`)), `B got \\x01ACK with crc ${crcOf(f)} and size ${fs.statSync(f).size}`);
    r.check(!r.has('A', AUTO_DISC) && (await r.state(a)).session === 'connected', 'A stays connected: a received file never starts a disconnect');
    r.check(fs.readFileSync(path.join(r.dir, 'A', 'downloads', 'hotel.txt')).equals(fs.readFileSync(f)), 'saved file identical');
  },
  async 'recv-decode-error'(r) {
    const f = makeFile('india.txt', 4, 10);
    r.spawn('PAIR', [path.join(HELPERS, 'mock-pair.js'), '--corrupt-file']); await sleep(300);
    const a = r.ortoo('A', 'N0AAA', 8330, 3030); r.stationB();
    await r.connect(a, 'N0BBB'); r.sbCmd(`/send ${f}`);
    await r.waitFor('B', /ACK  < NACK/, 8000);
    r.check(r.has('A', /could not decode/), 'A: could not decode');
    r.check(r.has('B', /ACK  < NACK DECODE ERROR /), 'B got \\x01NACK DECODE ERROR');
  },
  async 'recv-save-failed'(r) {
    const f = makeFile('juliet.txt', 4, 11);
    const blocker = path.join(DIR, 'files', 'not-a-folder'); fs.writeFileSync(blocker, 'x');
    r.spawn('PAIR', [path.join(HELPERS, 'mock-pair.js')]); await sleep(300);
    const a = r.ortoo('A', 'N0AAA', 8330, 3030, { downloadDir: `${blocker.replace(/\\/g, '/')}/sub` }); r.stationB();
    await r.connect(a, 'N0BBB'); r.sbCmd(`/send ${f}`);
    await r.waitFor('B', /ACK  < NACK/, 8000);
    r.check(r.has('A', /could not save it/), 'A: could not save it');
    r.check(r.has('B', /ACK  < NACK SAVE FAILED juliet\.txt/), 'B got \\x01NACK SAVE FAILED juliet.txt');
  },
  // ---- Ortoo to Ortoo, both with auto-disconnect on ----
  async 'ortoo-to-ortoo'(r) {
    const f = makeFile('kilo.txt', 8, 12);
    r.spawn('PAIR', [path.join(HELPERS, 'mock-pair.js')]); await sleep(300);
    const a = r.ortoo('A', 'N0AAA', 8330, 3030, { autoDisc: true });
    const b = r.ortoo('B', 'N0BBB', 8340, 3040, { autoDisc: true });
    await r.waitState(b, (s) => s.vara === 'online');
    await r.connect(a, 'N0BBB'); await r.sendFile(a, f);
    await r.waitFor('B', /Disconnected from/, 12000);
    r.check(r.has('B', /^\*\*\* Received file kilo\.txt .* from N0AAA, saved to .*, confirmation sent$/), 'B: received, confirmation sent');
    r.check(r.has('A', /^\*\*\* ✓ Delivered: kilo\.txt, confirmed by N0BBB/), 'A: ✓ Delivered');
    r.check(r.has('A', AFTER_FILE) && !r.has('B', AUTO_DISC), 'only the sender (A) disconnects, with "File delivered; disconnecting"');
    r.check(!r.lines.some((x) => /^RX/.test(x.text)), 'no control text shown as chat on either side');
  },
};

(async () => {
  const names = argv.length ? argv : Object.keys(scenarios);
  console.log(`workdir ${DIR}`);
  let fails = 0; let skips = 0;
  for (const n of names) {
    if (!scenarios[n]) { fails++; console.log(`\n=== ${n}: FAIL (no such scenario)`); continue; }
    const r = new Run(n);
    try { await scenarios[n](r); } catch (err) { r.check(false, `error: ${err.message}`); }
    await r.end();
    if (r.skipped && !r.checks.length) { skips++; console.log(`\n=== ${n}: SKIP (${r.skipped})`); continue; }
    const pass = r.checks.every((c) => c.ok); if (!pass) fails++;
    console.log(`\n=== ${n}: ${pass ? 'PASS' : 'FAIL'}`);
    for (const c of r.checks) console.log(`  ${c.ok ? 'ok  ' : 'FAIL'}  ${c.what}`);
    for (const l of r.lines.filter((x) => x.who !== 'PAIR' && !/^(\+\s*\d+ ms )?\d\d:\d\d:\d\d\.\d{3} (CMD|DATA)/.test(x.text))) console.log(`      +${String(l.t).padStart(6)} ${l.who.padEnd(4)} ${l.text.slice(0, 140)}`);
  }
  const passed = names.length - fails - skips;
  console.log(`\n${passed} passed, ${fails} failed, ${skips} skipped (of ${names.length})${fails ? '' : ' - ALL PASS'}\nlogs: ${DIR}`);
  process.exit(fails ? 1 : 0);
})();
