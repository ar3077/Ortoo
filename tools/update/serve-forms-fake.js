#!/usr/bin/env node
// serve-forms-fake.js - a stand-in for GitHub for the by-hand forms update (0.1.10 B): it serves a
// made-up newer set of forms, on 127.0.0.1 only:
//
//   node serve-forms-fake.js --forms <app\forms of the test build> [--port 7998] [--drop <name>]
//                            [--bad <file>] [--slow <ms>]
//
// The set: the forms folder's own set (its approved.json) plus one, dated today, minOrtoo 0.1.0:
// every file that approved.json lists, as it is in that folder, plus a brand-new form, "Ortoo Test
// Form" (test-form.html beside this script). --drop "SitRep": that form left out (the menu then
// says "No longer listed: SitRep"). --bad <file>: that file served with its last byte changed (the
// install fails: "<file> does not match Ortoo's list."). --slow <ms>: each file that late (to see
// "Installing the newer forms...").
//
//   GET /repos/ar3077/Ortoo/contents/forms/approved.json?ref=main         the list
//   GET /repos/K6OLI/LAXNORTHEAST-FORMS/contents/<file>?ref=<its commit>  each file
//   anything else                                                         404
//
// A test build (or a checkout) uses it with ORTOO_FORMS_API=http://127.0.0.1:<port>
// (forms-hand-start.ps1 sets that); a release build never does. It prints "listening on
// http://127.0.0.1:<port>", the set, then one line per request: "HH:MM:SS GET <path>" (with
// " -> 404" for one it does not serve).
// Ctrl+C ends it. Node's own modules only: it runs with the installed copy's node\node.exe.

'use strict';
const fs = require('fs');
const path = require('path');
const { fakeForms, makeSet, LIST_PATH, FILES_PREFIX } = require('./fake-forms');

function usage(why) {
  console.error(`serve-forms-fake.js: ${why}`);
  console.error('usage: node serve-forms-fake.js --forms <app\\forms folder> [--port 7998] [--drop <name>] [--bad <file>] [--slow <ms>]');
  process.exit(2);
}
const opt = { port: '7998' };
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i += 2) {
  const k = argv[i];
  const v = argv[i + 1];
  if (!['--forms', '--port', '--drop', '--bad', '--slow'].includes(k)) usage(`unknown argument ${k}`);
  if (v === undefined) usage(`${k} needs a value`);
  opt[k.slice(2)] = v;
}
if (!opt.forms) usage('--forms is missing');
if (!/^\d+$/.test(opt.port) || +opt.port < 1 || +opt.port > 65535) usage(`--port ${opt.port} is not a port`);
if (opt.slow !== undefined && !/^\d+$/.test(opt.slow)) usage(`--slow ${opt.slow} is not a number of ms`);

const dir = path.resolve(opt.forms);
let built;
try { built = JSON.parse(fs.readFileSync(path.join(dir, 'approved.json'), 'utf8').replace(/^\uFEFF/, '')); } catch (e) { usage(`${path.join(dir, 'approved.json')}: ${e.code || e.message}`); }
if (opt.drop && !built.forms.some((f) => f.name === opt.drop)) usage(`--drop ${opt.drop}: no form of that name (${built.forms.map((f) => f.name).join(', ')})`);
const files = {};
const from = {};
for (const f of built.files) {
  const e = built.forms.find((x) => x.file === f.file);
  if (e && e.name === opt.drop) continue;
  try { files[f.file] = fs.readFileSync(path.join(dir, f.file)); } catch (err) { usage(`${f.file}: ${err.code || err.message}`); }
  if (f.from) from[f.file] = f.from;
}
files['OrtooTestForm.html'] = fs.readFileSync(path.join(__dirname, 'test-form.html'));
if (opt.bad && !files[opt.bad]) usage(`--bad ${opt.bad}: not a file of the set (${Object.keys(files).join(', ')})`);
const today = new Date().toISOString().slice(0, 10);
const forms = [...built.forms.filter((f) => f.name !== opt.drop),
  { form: 'Ortoo Test Form', name: 'Ortoo Test Form', file: 'OrtooTestForm.html', version: 'T1', token: 'OrtooTestForm', updated: today }];
const set = makeSet({ set: built.set + 1, date: today, commit: 'feed'.padEnd(40, '0'), files, from, forms, minOrtoo: '0.1.0' });

function stamp() {
  const d = new Date();
  return [d.getHours(), d.getMinutes(), d.getSeconds()].map((n) => String(n).padStart(2, '0')).join(':');
}
(async () => {
  let gh;
  try { gh = await fakeForms(+opt.port); } catch (e) { console.error(`serve-forms-fake.js: 127.0.0.1:${opt.port}: ${e.code || e.message}`); process.exit(1); }
  gh.serve(set);
  const up = (name) => from[name] || name;
  if (opt.bad) gh.fileMode[up(opt.bad)] = 'wrong';
  if (opt.slow) for (const name of Object.keys(files)) if (!gh.fileMode[up(name)]) gh.fileMode[up(name)] = `delay:${opt.slow}`;
  // One line per request, as it comes.
  const push = gh.requests.push.bind(gh.requests);
  gh.requests.push = (r) => {
    const known = r.path === LIST_PATH || r.path.startsWith(FILES_PREFIX);
    console.log(`${stamp()} ${r.method} ${r.url}${known ? '' : ' -> 404'}`);
    return push(r);
  };
  console.log(`listening on http://127.0.0.1:${opt.port} (Ctrl+C ends it)`);
  console.log(`set ${set.list.set} (the forms folder's is ${built.set}), dated ${today}, ${set.list.files.length} files from ${dir}`);
  console.log(`forms: ${forms.map((f) => f.name).join(', ')}${opt.drop ? ` (${opt.drop} left out)` : ''}`);
  if (opt.bad) console.log(`${opt.bad} is served with its last byte changed: the install must fail`);
  if (opt.slow) console.log(`each file ${opt.slow} ms late`);
})();
