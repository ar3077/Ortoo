// dlsearch-test.js - (p018 round 3, P6) the Deliveries search: deliveries.js search() over today's
// list and the older day files, and GET /api/deliveries/search in a running Ortoo (no modem, no
// Edge, no window).
//
//   node tools/dlsearch-test.js [workdir]
//
//   words        words in any order, each somewhere: the file name, the station, the status, the
//                form's names (forms.json: name, token, "form") when its token is a word of the file
//                name; "ics 213", "213 ics" and "ics213" find the ICS 213 and not the ICS 214
//   misspelled   "havebed" finds HAvBED (1 edit, 4-7 letters), "reesourse" Resource Request (2 edits,
//                8 letters and more); "resorse" (7 letters, 2 edits) nothing; words under 4 letters
//                and words with a digit never misspelled
//   callsigns    a call sign word: exact or by its start ("n3lo" finds N3LO-5 and N3LO-7, "n3lo-5"
//                only N3LO-5), never misspelled ("n3l0", "k6abd" nothing), never from its middle
//   filters      the station picker (exact), Both ways / Received / Sent, Today / Last 7 days / All
//                days; the stations list (fix2: only those with a file in the period chosen, whatever
//                the words, station or direction; a new install none); newest first; older: what the days hide
//   route        GET /api/deliveries/search in Ortoo: the same answers; bad values refused (400);
//                an older day's row can be viewed and its folder shown (ORTOO_EXPLORER_CMD)

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const REPO = path.join(__dirname, '..');
const HTTP = 3611;
// node tools/dlsearch-test.js [--only module,route] [workdir]
const argv = process.argv.slice(2);
const oi = argv.indexOf('--only');
const ONLY = oi >= 0 ? (argv.splice(oi, 2)[1] || '').split(',').filter(Boolean) : null;
const workdir = argv[0] || fs.mkdtempSync(path.join(os.tmpdir(), 'ortoo-dlsearch-test-'));
fs.mkdirSync(workdir, { recursive: true });
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
const t0 = Date.now();
const out = (...p) => console.log(`[${String(((Date.now() - t0) / 1000).toFixed(1)).padStart(5)} s]`, ...p);

const results = [];
let checks;
const check = (ok, what) => { checks.push({ ok: !!ok, what }); out(`   ${ok ? 'ok  ' : 'FAIL'} ${what}`); };
async function scenario(name, title, fn) {
  if (ONLY && !ONLY.includes(name)) return;
  out(`--- ${name}: ${title}`);
  checks = [];
  try { await fn(); } catch (err) { check(false, `error: ${err.stack || err.message}`); }
  results.push({ name, title, ok: checks.length > 0 && checks.every((c) => c.ok) });
}
async function waitFor(fn, ms, what) {
  const end = Date.now() + ms;
  for (;;) {
    try { const v = await fn(); if (v) return v; } catch { /* not yet */ }
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(100);
  }
}

const DAY = 86400000;
const p2 = (n) => String(n).padStart(2, '0');
const localDay = (ts) => { const d = new Date(ts); return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`; };
// Midday, k days ago: never across midnight whatever the time of the run.
const noon = (k) => { const d = new Date(Date.now() - k * DAY); d.setHours(12, 0, 0, 0); return d.getTime(); };
const REG = JSON.parse(fs.readFileSync(path.join(REPO, 'forms', 'forms.json'), 'utf8').replace(/^\uFEFF/, '')).forms;

// The made-up deliveries: id → [days ago, minutes after noon, fields]
const ROWS = {
  t1: [0, 7, { dir: 'tx', peer: 'N3LO-5', name: 'ICS213_La_Verne_N3LO.json', size: 2800, status: 'delivered', at: '12:07' }],
  t2: [0, 2, { dir: 'rx', peer: 'W6ABC', name: 'SitRep_[LOCATION]_W6ABC.json', size: 3400, status: 'saved' }],
  o1: [3, 30, { dir: 'rx', peer: 'N3LO-7', name: 'HAvBED_[LOCATION]_N3LO-7.json', size: 4000, status: 'saved' }],
  o2: [3, 10, { dir: 'tx', peer: 'K6ABC', name: 'ResourceRequest_La_Verne_N3LO.json', size: 3100, status: 'relaying', via: ['N3LO-7'], hop: 'N3LO-7' }],
  o3: [10, 0, { dir: 'tx', peer: 'W6ABC', name: 'ICS214_La_Verne_N3LO.json', size: 5200, status: 'delivered', at: '12:00' }],
  o4: [10, 5, { dir: 'relay', peer: 'N3LO-5', to: 'K6ABC', hop: 'K6ABC', name: 'net-notes2.txt', size: 120, status: 'rforwarded' }],
};
const ID = {}; // short name → the row's id ("<ts base36>-<n>", as deliveries.js makes them)
function seed(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const files = path.join(dir, 'files');
  fs.mkdirSync(files, { recursive: true });
  const byDay = new Map();
  let n = 0;
  for (const [k, [ago, min, f]] of Object.entries(ROWS)) {
    const ts = noon(ago) + min * 60000;
    const id = `${ts.toString(36)}-${++n}`;
    ID[k] = id;
    const p = path.join(files, f.name);
    fs.writeFileSync(p, JSON.stringify({ made: 'dlsearch-test', k }));
    const { STATUS } = require(path.join(REPO, 'deliveries.js'));
    const [text, tone] = STATUS[f.status]({ ...f });
    const e = { id, ts, day: localDay(ts), ...f, path: p, text, tone };
    if (!byDay.has(e.day)) byDay.set(e.day, []);
    byDay.get(e.day).push(e);
  }
  for (const [day, list] of byDay) fs.writeFileSync(path.join(dir, `deliveries-${day}.json`), JSON.stringify(list, null, 1));
  // not a day file: never read
  fs.writeFileSync(path.join(dir, 'deliveries-notes.json'), '[{"id":"x","name":"HAvBED_stray.json"}]');
}
const names = (r) => (r && Array.isArray(r.items) ? r.items.map((e) => Object.keys(ID).find((k) => ID[k] === e.id) || e.id) : null);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// The checks of words, misspellings, call signs and filters, against a search function (deliveries.js
// or the route): find({ q, station, dir, days }) → { items, older, stations }.
async function wordChecks(find) {
  const all = (q, more = {}) => find({ q, days: 'all', ...more });
  let r = await all('ics 213');
  check(same(names(r), ['t1']), `"ics 213": the ICS 213 only (${names(r)})`);
  r = await all('213 ics');
  check(same(names(r), ['t1']), `"213 ics", any order: the same (${names(r)})`);
  r = await all('ICS213');
  check(same(names(r), ['t1']), `"ICS213": the same (${names(r)})`);
  r = await all('general message');
  check(same(names(r), ['t1']), `"general message": the ICS 213 by its form name in forms.json (${names(r)})`);
  r = await all('verne la');
  check(same(names(r), ['t1', 'o2', 'o3']), `"verne la": the three La Verne files, newest first (${names(r)})`);
  r = await all('relaying');
  check(same(names(r), ['o2']), `"relaying": by its status (${names(r)})`);
  r = await all('havebed');
  check(same(names(r), ['o1']), `"havebed": HAvBED, one letter off (${names(r)})`);
  r = await all('hospital beds havbed');
  check(same(names(r), []), `"hospital beds havbed": every word must match, so nothing (${names(r)})`);
  r = await all('reesourse');
  check(same(names(r), ['o2']), `"reesourse" (9 letters, 2 off): Resource Request (${names(r)})`);
  r = await all('resorse');
  check(same(names(r), []), `"resorse" (7 letters, 2 off): nothing (${names(r)})`);
  r = await all('sitrap');
  check(same(names(r), ['t2']), `"sitrap" (6 letters, 1 off): SitRep (${names(r)})`);
  r = await all('icz');
  check(same(names(r), []), `"icz" (3 letters): never misspelled, nothing (${names(r)})`);
  r = await all('ics215');
  check(same(names(r), []), `"ics215" (a digit): never misspelled, nothing (${names(r)})`);
  r = await all('n3lo');
  check(same(names(r), ['t1', 'o1', 'o2', 'o4', 'o3']), `"n3lo": N3LO-5, N3LO-7 and the files with N3LO, by their start (${names(r)})`);
  r = await all('n3lo-5');
  check(same(names(r), ['t1', 'o4']), `"n3lo-5": only N3LO-5 (${names(r)})`);
  r = await all('3lo');
  check(same(names(r), []), `"3lo": not from the middle of a call sign (${names(r)})`);
  r = await all('n3l0');
  check(same(names(r), []), `"n3l0": a call sign is never misspelled (${names(r)})`);
  r = await all('k6abd');
  check(same(names(r), []), `"k6abd": nothing (${names(r)})`);
  r = await all('notes2');
  check(same(names(r), ['o4']), `"notes2" (letters and a digit): the start of a word inside a hyphenated name, net-notes2.txt (${names(r)})`);
  r = await all('K6ABC');
  check(same(names(r), ['o2', 'o4']), `"K6ABC": sent to it and relayed to it (${names(r)})`);
  // filters
  r = await find({ q: '', station: 'W6ABC', days: 'all' });
  check(same(names(r), ['t2', 'o3']), `station W6ABC: exact (${names(r)})`);
  r = await find({ q: '', station: 'N3LO', days: 'all' });
  check(same(names(r), []), `station N3LO: exact, so not N3LO-5 (${names(r)})`);
  r = await find({ q: '', dir: 'rx', days: 'all' });
  check(same(names(r), ['t2', 'o1']), `Received (${names(r)})`);
  r = await find({ q: '', dir: 'tx', days: 'all' });
  check(same(names(r), ['t1', 'o2', 'o3']), `Sent (${names(r)})`);
  r = await find({ q: '', days: 'today' });
  check(same(names(r), ['t1', 't2']) && r.older === 4, `Today: 2, older 4 (${names(r)}, older ${r && r.older})`);
  r = await find({ q: '', days: '7' });
  check(same(names(r), ['t1', 't2', 'o1', 'o2']) && r.older === 2, `Last 7 days: 4, older 2 (${names(r)}, older ${r && r.older})`);
  r = await find({ q: 'havebed', days: 'today' });
  check(same(names(r), []) && r.older === 1, `"havebed" today: none, 1 in older days (${names(r)}, older ${r && r.older})`);
  r = await find({ q: '', days: 'all' });
  check(r.older === 0 && (r.items || []).length === 6, `All days: 6, older 0 (${(r.items || []).length}, older ${r.older})`);
  check(same(r.stations, ['K6ABC', 'N3LO-5', 'N3LO-7', 'W6ABC']), `the stations, All days: ${JSON.stringify(r.stations)}`);
  // (fix2) only the stations with a file in the period chosen, sorted; the words, the station and the
  // direction chosen do not change the list
  r = await find({ q: '', days: 'today' });
  check(same(r.stations, ['N3LO-5', 'W6ABC']), `the stations, Today: ${JSON.stringify(r.stations)}`);
  r = await find({ q: 'havebed', station: 'N3LO-7', dir: 'rx', days: 'today' });
  check(same(r.stations, ['N3LO-5', 'W6ABC']), `Today with words, a station and Received chosen: still Today's stations (${JSON.stringify(r.stations)})`);
  r = await find({ q: '', days: '7' });
  check(same(r.stations, ['K6ABC', 'N3LO-5', 'N3LO-7', 'W6ABC']), `the stations, Last 7 days: ${JSON.stringify(r.stations)}`);
  check(!(r.items || []).some((e) => /stray/.test(e.name)), 'a file not named deliveries-YYYY-MM-DD.json is not read');
}

let ortoo;
(async () => {
  out(`workdir ${workdir}`);
  const dir = path.join(workdir, 'station');
  seed(dir);
  try {
    await scenario('module', 'deliveries.js search(): words, misspellings, call signs, filters', async () => {
      const { createDeliveries } = require(path.join(REPO, 'deliveries.js'));
      const dl = createDeliveries({ dir, log: () => {} });
      check(typeof dl.search === 'function', 'deliveries.js has search()');
      check(dl.list().length === 2, `today's list: 2 (${dl.list().length})`);
      await wordChecks(async (o) => dl.search({ forms: REG, ...o }));
      // today's rows come from the list in memory (a status change is seen at once)
      dl.update(ID.t1, { status: 'linklost' });
      const r = dl.search({ forms: REG, q: 'link lost', days: 'today' });
      check(same(names(r), ['t1']), `a row changed today is found by its new status (${names(r)})`);
      check(dl.find(ID.o3) && dl.find(ID.o3).name === ROWS.o3[2].name, 'find(): a row of an older day, by its id');
      check(dl.find('nope') === null && dl.find('zz-1') === null, 'find(): an unknown id, null');
      // (fix2) a file sent today: its station in Today's list at once
      dl.add({ dir: 'tx', peer: 'K7NEW', name: 'new_today.json', size: 10, status: 'queued' });
      const t = dl.search({ forms: REG, days: 'today' });
      check(same(t.stations, ['K7NEW', 'N3LO-5', 'W6ABC']), `a file sent to K7NEW today: in Today's stations (${JSON.stringify(t.stations)})`);
      // (fix2) a new install: no files, no stations
      const fresh = path.join(workdir, 'fresh');
      fs.mkdirSync(fresh, { recursive: true });
      const nd = createDeliveries({ dir: fresh, log: () => {} });
      const nr = ['today', '7', 'all'].map((days) => nd.search({ forms: REG, days }));
      check(nr.every((x) => same(x.stations, []) && x.items.length === 0 && x.older === 0), `a new install: no stations, no files (${JSON.stringify(nr.map((x) => x.stations))})`);
    });

    await scenario('route', 'GET /api/deliveries/search in Ortoo: the same answers; bad values refused; an older row viewed, its folder shown', async () => {
      seed(dir); // as before the module scenario changed t1
      const settingsPath = path.join(dir, 'settings.json');
      fs.writeFileSync(settingsPath, JSON.stringify({
        callsign: 'N3LO', varaHost: '127.0.0.1', varaCmdPort: 9612, varaDataPort: 9613, kissHost: '127.0.0.1', kissPort: 9614,
        httpPort: HTTP, listen: true, modem: 'auto', saveLog: false, downloadDir: path.join(dir, 'files'),
      }, null, 2));
      const shown = path.join(workdir, 'explorer.txt');
      const fake = path.join(workdir, 'fake-explorer.js');
      fs.writeFileSync(fake, "require('fs').appendFileSync(process.env.FAKE_EXPLORER_OUT, process.argv[2] + '\\n');\n");
      const o = fs.openSync(path.join(dir, 'server.out'), 'a');
      ortoo = spawn(process.execPath, [path.join(REPO, 'server.js')], {
        env: { ...process.env, ORTOO_SETTINGS: settingsPath, ORTOO_DOCUMENTS: path.join(workdir, 'Documents'), PORT: String(HTTP), ORTOO_EXPLORER_CMD: fake, FAKE_EXPLORER_OUT: shown },
        stdio: ['ignore', o, o], windowsHide: true,
      });
      const base = `http://127.0.0.1:${HTTP}`;
      await waitFor(async () => (await fetch(`${base}/api/state`)).ok, 20000, 'Ortoo');
      const find = async ({ q = '', station = '', dir: d = 'both', days = 'today' }) => {
        const r = await fetch(`${base}/api/deliveries/search?${new URLSearchParams({ q, station, dir: d, days })}`);
        return r.ok ? r.json() : { status: r.status };
      };
      await wordChecks(find);
      for (const bad of [{ dir: 'up' }, { days: '3' }]) {
        const r = await fetch(`${base}/api/deliveries/search?${new URLSearchParams(bad)}`);
        check(r.status === 400, `${JSON.stringify(bad)}: refused (${r.status})`);
      }
      let r = await fetch(`${base}/api/deliveries/view?id=${encodeURIComponent(ID.o3)}`);
      const v = r.ok ? await r.json() : {};
      check(r.ok && v.name === ROWS.o3[2].name && /dlsearch-test/.test(v.text), `an older day's row opens in the quick view (${r.status})`);
      r = await fetch(`${base}/api/deliveries/open-folder`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: ID.o1 }) });
      check(r.ok, `Open folder for an older day's row (${r.status})`);
      const got = await waitFor(() => fs.existsSync(shown) && fs.readFileSync(shown, 'utf8').trim(), 10000, 'the folder shown').catch(() => '');
      check(got === path.join(dir, 'files', ROWS.o1[2].name), `Explorer asked to show ${got}`);
    });
  } finally {
    if (ortoo) { const p = ortoo; const gone = new Promise((res) => p.once('exit', res)); p.kill(); await gone; }
  }
  out('');
  for (const s of results) out(`${s.ok ? 'PASS' : 'FAIL'}  ${s.name}: ${s.title}`);
  const pass = results.filter((s) => s.ok).length;
  out(`${pass}/${results.length} scenarios passed`);
  process.exit(pass === results.length ? 0 : 1);
})();
