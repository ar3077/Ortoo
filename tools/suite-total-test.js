// suite-total-test.js — tools/suite-total.js (one suite's output -> one total
// line) on a fixture per format it reads, and tools/runall.sh's --sum mode on
// fixture outputs in a temp folder (no suite is run).
//
//   node tools/suite-total-test.js
//
// Prints PASS/FAIL per scenario; exits 0 only if all pass.

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const TOOLS = __dirname;
const TOTAL = path.join(TOOLS, 'suite-total.js');
const RUNALL = path.join(TOOLS, 'runall.sh');
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'ortoo-suite-total-test-'));

const results = [];
let checks = [];
const check = (ok, what) => { checks.push(!!ok); console.log(`   ${ok ? 'ok  ' : 'FAIL'} ${what}`); };
function scenario(name, title, fn) {
  console.log(`--- ${name}: ${title}`);
  checks = [];
  try { fn(); } catch (err) { checks.push(false); console.log(`   FAIL error: ${err.message}`); }
  results.push({ name, title, ok: checks.length > 0 && checks.every(Boolean) });
}

function total(text) {
  const f = path.join(work, `fixture-${results.length}-${checks.length}.txt`);
  fs.writeFileSync(f, text);
  return execFileSync(process.execPath, [TOTAL, f], { encoding: 'utf8' }).trim();
}

scenario('formats', 'every format suite-total.js reads gives one normalized line', () => {
  check(fs.existsSync(TOTAL), `tools/suite-total.js is there (${TOTAL})`);
  const cases = [
    ['x\n19 passed, 0 failed, 0 skipped (of 19) - ALL PASS\n', '19 passed, 0 failed, 0 skipped (of 19) - ALL PASS'],
    ['FAIL  hello-sn-wait\n\n17 passed, 2 failed (of 19)\n', '17 passed, 2 failed (of 19) | failing: hello-sn-wait'],
    ['8/9 passed\n', '8 passed, 1 failed (of 9)'],
    ['all 9 passed\n', '9 passed, 0 failed (of 9) - ALL PASS'],
    ['2 of 9 FAILED\n', '7 passed, 2 failed (of 9)'],
    ['20 of 20 checks passed - PASS\n', '20 passed, 0 failed (of 20) - ALL PASS (checks)'],
    ['PASS  direct\n[ 3.1 s] FAIL  relay1:\n[ 7.5 s]    FAIL so this is a check line\n', '1 passed, 1 failed (of 2) (counted PASS/FAIL lines) | failing: relay1'],
    ['setup failed: port 8600 in use\n', 'setup failed: port 8600 in use'],
    ['nothing here\n', 'no total found'],
  ];
  for (const [text, want] of cases) {
    let got;
    try { got = total(text); } catch (err) { got = `error: ${err.message.split('\n')[0]}`; }
    check(got === want, `${JSON.stringify(text.trim().split('\n').pop())} -> ${got}`);
  }
});

scenario('runall-sum', 'tools/runall.sh <tag> --sum: one line per tools/*-test.js from the outputs in ORTOO_TEST_OUT, totals by tools/suite-total.js', () => {
  check(fs.existsSync(RUNALL), `tools/runall.sh is there (${RUNALL})`);
  if (!fs.existsSync(RUNALL)) return;
  const outDir = path.join(work, 'out');
  fs.mkdirSync(outDir);
  fs.writeFileSync(path.join(outDir, 'snr-zz.txt'), '\n3 passed, 0 failed (of 3) - ALL PASS\n');
  fs.writeFileSync(path.join(outDir, 'zz-summary.txt'), 'zz on abc\nsnr rc=0 secs=42 | old\n');
  // Git's bash (not WSL's bash.exe on PATH); ORTOO_BASH if Git is elsewhere.
  const bash = process.env.ORTOO_BASH || (process.platform === 'win32' ? 'C:\\Program Files\\Git\\bin\\bash.exe' : 'bash');
  const text = execFileSync(bash, [RUNALL.replace(/\\/g, '/'), 'zz', '--sum'], {
    encoding: 'utf8', env: { ...process.env, ORTOO_TEST_OUT: outDir.replace(/\\/g, '/') }, cwd: os.tmpdir(),
  });
  const sum = fs.readFileSync(path.join(outDir, 'zz-summary.txt'), 'utf8');
  check(text === sum, 'prints the summary it wrote');
  check(/^snr rc=0 secs=42 \| 3 passed, 0 failed \(of 3\) - ALL PASS$/m.test(sum), `snr line, rc and secs kept from the earlier summary: ${(/^snr .*$/m.exec(sum) || ['none'])[0]}`);
  check(/^relay \| no output file$/m.test(sum), 'a suite with no output file says so (run from another folder: tools found from the script)');
  check(/^suite-total \| no output file$/m.test(sum) && !/^runall[ |]/m.test(sum), 'only tools/*-test.js are suites (suite-total-test.js is "suite-total"; runall.sh none)');
});

console.log('');
for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name.padEnd(12)} ${r.title}`);
const passed = results.filter((r) => r.ok).length;
console.log(`\n${passed} passed, ${results.length - passed} failed (of ${results.length})${passed === results.length ? ' - ALL PASS' : ''}`);
process.exit(passed === results.length ? 0 : 1);
