// suite-total.js: one test suite's output file -> one normalized total line,
// "P passed, F failed (of T)[ - ALL PASS]", whatever format the suite prints.
//   node tools/suite-total.js C:\temp\snr-c22.txt   (tools/runall.sh runs it on every suite's output)
// Formats read (the last match in the file wins):
//   "19 passed, 0 failed, 0 skipped (of 19)"  most suites (kept as printed)
//   "8/9 passed"                              callsign-case
//   "all 9 passed" / "2 of 9 FAILED"          connected-ui, linkbutton-ui, mycall-ui
//   "20 of 20 checks passed - PASS"           instances
//   per-scenario "PASS  name" / "FAIL  name" lines, no total line: counted (relay)
// "setup failed: ..." is reported as such. Nothing recognised: "no total found".
'use strict';
const fs = require('fs');
const file = process.argv[2];
let text;
try { text = fs.readFileSync(file, 'utf8'); } catch (e) { console.log(`unreadable: ${e.message}`); process.exit(0); }
const last = (re) => { let m = null; for (const x of text.matchAll(re)) m = x; return m; };
const fmt = (p, f, t) => `${p} passed, ${f} failed (of ${t})${!f && t ? ' - ALL PASS' : ''}`;
// Scenario lines: "FAIL  name" (two spaces), optionally after "[ 3.1 s] ";
// check lines ("[ 7.5 s]    FAIL so …": four spaces, one after FAIL) are not counted.
const fails = () => [...text.matchAll(/^(?:\[[^\]]*\] )?FAIL {2}(\S+)/gm)].map((m) => m[1].replace(/:$/, ''));
let out = null;
let m;
if ((m = last(/(\d+) passed, (\d+) failed(?:, \d+ skipped)? \(of (\d+)\)[^\r\n]*/g))) out = m[0].trim();
else if ((m = last(/^(\d+)\/(\d+) passed\s*$/gm))) out = fmt(+m[1], +m[2] - +m[1], +m[2]);
else if ((m = last(/all (\d+) passed|(\d+) of (\d+) FAILED/g))) out = m[1] ? fmt(+m[1], 0, +m[1]) : fmt(+m[3] - +m[2], +m[2], +m[3]);
else if ((m = last(/(\d+) of (\d+) checks passed - (PASS|FAIL)/g))) out = `${fmt(+m[1], +m[2] - +m[1], +m[2])} (checks)`;
else {
  const p = (text.match(/^(?:\[[^\]]*\] )?PASS {2}\S/gm) || []).length;
  const f = fails().length;
  if (p + f) out = `${fmt(p, f, p + f)} (counted PASS/FAIL lines)`;
}
if (!out && (m = /setup failed: ([^\r\n]*)/.exec(text))) out = `setup failed: ${m[1].slice(0, 120)}`;
if (!out) out = 'no total found';
const names = [...new Set(fails())];
if (names.length && !/ALL PASS/.test(out)) out += ` | failing: ${names.join(', ')}`;
console.log(out);
