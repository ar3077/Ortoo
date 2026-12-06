// docs-test.js - the guides (docs\HOW-TO-START-UP.md = the Full Guide, docs\QUICK-START.md = the
// Quick Start): what the 2e by-hand run on a clean PC asked them to say. No servers, no network,
// nothing written; about a second.
//
//   node tools/docs-test.js [--only name,name]
//
// ascii       every tracked file in bin\, installer\ and docs\ is ASCII (the build refuses a non-ASCII
//             guide; Windows PowerShell 5.1 reads bin\ without a BOM as ANSI). docs\vardefm-analysis.md
//             is exempt (not shipped).
// uninstall   the Full Guide's Uninstall section: received files and chat logs are kept either way.
// test-yes    Station Setup's Test PTT and Test tone ask a Yes/No question: both guides say "then Yes",
//             never "then OK".

'use strict';

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const REPO = path.resolve(__dirname, '..');
const GUIDE = path.join(REPO, 'docs', 'HOW-TO-START-UP.md');
const QS = path.join(REPO, 'docs', 'QUICK-START.md');
const ASCII_EXEMPT = new Set(['docs/vardefm-analysis.md']);

const args = process.argv.slice(2);
const onlyArg = args.indexOf('--only');
const only = onlyArg !== -1 ? args[onlyArg + 1].split(',') : null;

const results = [];
let checks = [];
const t0 = Date.now();
const out = (s) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1).padStart(5)} s] ${s}`);
function check(ok, what) { checks.push(!!ok); out(`   ${ok ? 'ok  ' : 'FAIL'} ${what}`); return !!ok; }
function scenario(name, title, fn) {
  if (only && !only.includes(name)) return;
  out(`--- ${name}: ${title}`);
  checks = [];
  try { fn(); } catch (err) { check(false, `error: ${err.stack || err.message}`); }
  results.push({ name, title, ok: checks.length > 0 && checks.every(Boolean) });
}

const readText = (f) => { try { return fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n'); } catch { return ''; } };
// One flowing line: line breaks and runs of spaces as one space (the guides wrap at about 76 columns).
const flat = (s) => s.replace(/\s+/g, ' ');
// The Full Guide's section "<n>. <TITLE>" (its heading is underlined with dashes), up to the next one.
function section(text, n) {
  const m = new RegExp(`^${n}\\. [A-Z][^\\n]*\\n-+\\n`, 'm').exec(text);
  if (!m) return '';
  const rest = text.slice(m.index + m[0].length);
  const next = /^\d+\. [A-Z][^\n]*\n-+\n/m.exec(rest);
  return next ? rest.slice(0, next.index) : rest;
}

scenario('ascii', 'every tracked file in bin\\, installer\\ and docs\\ is ASCII (docs\\vardefm-analysis.md exempt)', () => {
  const ls = spawnSync('git', ['--no-optional-locks', '-C', REPO, 'ls-files', '-z', 'bin', 'installer', 'docs'], { encoding: 'utf8' });
  const files = ls.stdout.split('\0').filter(Boolean);
  check(ls.status === 0 && files.length > 10, `git ls-files: ${files.length} files`);
  const bad = files.filter((f) => !ASCII_EXEMPT.has(f)).filter((f) => {
    try { return fs.readFileSync(path.join(REPO, f)).some((b) => b >= 0x80); } catch { return true; }
  });
  check(!bad.length, `all ASCII (${bad.join(', ') || 'none other'})`);
});

scenario('uninstall', 'the Full Guide, 10. Uninstall: received files and chat logs are kept either way', () => {
  const s = flat(section(readText(GUIDE), 10));
  check(s.length > 200, 'section 10 found');
  check(/Received files and chat logs\b[^.]*\bnever deleted\b/.test(s), `received files and chat logs are never deleted (${(s.match(/Received files[^.]*\./) || ['none'])[0]})`);
  check(/Documents\\Ortoo\\Received/.test(s), 'where they are: Documents\\Ortoo\\Received');
});

scenario('test-yes', 'Test PTT and Test tone: "then Yes" in both guides (the questions are Yes/No), no "then OK"', () => {
  const g = flat(readText(GUIDE));
  const q = flat(readText(QS));
  check(/Click Test PTT, then Yes\./.test(q), `Quick Start: "Click Test PTT, then Yes." (${(q.match(/Click Test PTT[^.]*\./) || ['none'])[0]})`);
  check(/Click Test PTT, then Yes\./.test(g), `Full Guide: "Click Test PTT, then Yes." (${(g.match(/Click Test PTT[^.]*\./) || ['none'])[0]})`);
  check(/Click Test tone, then Yes\./.test(g), `Full Guide, Station Setup: "Click Test tone, then Yes." (${(g.match(/Click Test tone[^.]*\./) || ['none'])[0]})`);
  check(!/then OK\b/.test(g) && !/then OK\b/.test(q), 'no "then OK" left in either guide');
});

console.log('');
for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name.padEnd(12)} ${r.title}`);
const passed = results.filter((r) => r.ok).length;
const all = results.length && passed === results.length;
console.log(`\n${passed} passed, ${results.length - passed} failed (of ${results.length})${all ? ' - ALL PASS' : ''}`);
process.exit(all ? 0 : 1);
