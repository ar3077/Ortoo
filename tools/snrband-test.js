// snrband-test.js - the S/N rule (Ping stage 1, ping-proposal (7) and the decisions of
// 2026-12-16): one function, public/snr-band.js snrBand(db), gives every S/N its band,
// word and bar count, for the page and for the server. No servers, nothing written;
// well under a second.
//
//   node tools/snrband-test.js [--only name,name]
//
// rule      the edges, from the fork's level table (vardefm-link SNR_THRESHOLDS_DB + margin):
//           poor < 8 dB (1 bar), fair 8 to < 16 (2), good 16 to < 19 (3), good >= 19 (4);
//           null / undefined / not a number: none, "not known", 0 bars; the band follows the
//           number as shown (one decimal), so 15.96 shown "16.0" is good, 15.95
//           shown "15.9" (just below in binary) fair
// shared    the page loads snr-band.js before app.js and has no thresholds of its own (no
//           snrClass 10 / 5); server.js requires the same file; the page's version (PAGE_ID)
//           hashes it; the installer test's app list has it

'use strict';

const fs = require('fs');
const path = require('path');

const REPO = path.join(__dirname, '..');
const args = process.argv.slice(2);
const onlyAt = args.indexOf('--only');
const only = onlyAt >= 0 ? args[onlyAt + 1].split(',') : null;

const results = [];
let checks;
const check = (ok, what) => { checks.push({ ok: !!ok, what }); console.log(`   ${ok ? 'ok  ' : 'FAIL'} ${what}`); };
function scenario(name, title, fn) {
  if (only && !only.includes(name)) return;
  console.log(`--- ${name}: ${title}`);
  checks = [];
  try { fn(); } catch (err) { check(false, `error: ${err.message}`); }
  results.push({ name, title, ok: checks.length > 0 && checks.every((c) => c.ok) });
}
const read = (rel) => { try { return fs.readFileSync(path.join(REPO, rel), 'utf8').replace(/\r\n/g, '\n'); } catch { return ''; } };

scenario('rule', 'band, word and bar count at 7.9 / 8.0 / 15.9 / 16.0 / 18.9 / 19.0, and with no reading', () => {
  let mod = null;
  try { mod = require(path.join(REPO, 'public', 'snr-band.js')); } catch (err) { check(false, `require public/snr-band.js: ${err.message}`); return; }
  check(mod && typeof mod.snrBand === 'function', 'public/snr-band.js exports snrBand()');
  if (!mod || typeof mod.snrBand !== 'function') return;
  const want = [
    [7.9, 'poor', 1], [8.0, 'fair', 2], [15.9, 'fair', 2], [16.0, 'good', 3], [18.9, 'good', 3], [19.0, 'good', 4],
    [-3, 'poor', 1], [0, 'poor', 1], [21.3, 'good', 4], [60, 'good', 4],
    [15.96, 'good', 3], [15.95, 'fair', 2], [7.96, 'fair', 2], [7.94, 'poor', 1], [18.96, 'good', 4], // as shown: "16.0", "15.9", "8.0", "7.9", "19.0"
  ];
  for (const [db, band, bars] of want) {
    const r = mod.snrBand(db);
    check(r && r.band === band && r.word === band && r.bars === bars,
      `${db} dB (shown ${db.toFixed(1)}): ${band}, ${bars} bar${bars === 1 ? '' : 's'} (got ${JSON.stringify(r)})`);
  }
  for (const v of [null, undefined, NaN, '12', Infinity]) {
    const r = mod.snrBand(v);
    check(r && r.band === 'none' && r.word === 'not known' && r.bars === 0, `${String(v)}: none, "not known", 0 bars (got ${JSON.stringify(r)})`);
  }
});

scenario('shared', 'one rule: the page and the server use public/snr-band.js; no thresholds of the page\'s own', () => {
  const html = read('public/index.html');
  const band = html.indexOf('<script src="snr-band.js"></script>');
  const app = html.indexOf('<script src="app.js"></script>');
  check(band !== -1 && app !== -1 && band < app, `index.html loads snr-band.js before app.js (${band}, ${app})`);
  const js = read('public/app.js');
  check(/\bsnrBand\(/.test(js), 'app.js uses snrBand()');
  check(!/db >= 10 \? 'snr-good'/.test(js) && !/function snrClass\(/.test(js), 'app.js: no snrClass with its own 10 / 5 dB');
  const srv = read('server.js');
  check(/require\('\.\/public\/snr-band(\.js)?'\)/.test(srv), 'server.js requires ./public/snr-band.js');
  check(/\['index\.html', 'app\.js', 'style\.css', 'snr-band\.js'\]/.test(srv), 'server.js PAGE_ID hashes snr-band.js too (an update reloads the page)');
  check(/'public\/snr-band\.js'/.test(read('tools/installer-test.js')), 'installer-test.js: public/snr-band.js in the app files');
  const src = read('public/snr-band.js');
  check(src && /^[\x09\x0a\x20-\x7e]*$/.test(src), 'public/snr-band.js is plain ASCII');
});

console.log('');
for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}: ${r.title}`);
const failed = results.filter((r) => !r.ok).length;
console.log(failed ? `${failed} of ${results.length} FAILED` : `all ${results.length} passed`);
process.exit(failed || !results.length ? 1 : 0);
