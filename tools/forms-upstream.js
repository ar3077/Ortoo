#!/usr/bin/env node
// forms-upstream.js - (0.1.10 C, C:\temp\forms-update-proposal.txt 4.7) what K6OLI's
// LAXNORTHEAST-FORMS has that Ortoo's approved list (forms\approved.json) does not. For the
// maintainer; it reads only, and never commits or pushes.
//
//   node tools/forms-upstream.js [--draft <out.json>] [--repo <url or path>] [--work <folder>]
//                                [--approved <approved.json>]
//
//   --repo      his repo (default https://github.com/K6OLI/LAXNORTHEAST-FORMS.git)
//   --work      where his repo is kept, bare (default %TEMP%\ortoo-forms-upstream): cloned the first
//               time, fetched after that. git only (no gh).
//   --approved  the list to compare with (default: forms/approved.json at this repo's HEAD, so
//               what is committed, not the working tree)
//   --draft     writes a proposed list for his main HEAD: set + 1, his commit and its date,
//               minOrtoo and leftOut kept, every file's bytes and SHA-256 over his git blob (LF,
//               as GitHub serves it), the forms entries kept (their date from FORM_UPDATED) and
//               one per new HTML (from its FORM_* and "form"). Read it, then copy it to
//               forms\approved.json and commit it. It only proposes: the built-in forms (forms\)
//               are not touched.
//
// It prints his commits after the approved one; each file at his main HEAD as same, changed or new
// (left-out files only as a count unless they changed); the files the list names that he no longer
// has; per HTML its FORM_NAME, FORM_VERSION, FORM_UPDATED and JSON "form", and a warning for what
// would need Ortoo changes (storage, a new host in fetch, no file input taking .json, a Save JSON
// without Blob and a.click()).
// Exit 0: nothing new. 1: something not in the list (or a warning). 2: could not check.

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const REPO_ROOT = path.join(__dirname, '..');
const args = process.argv.slice(2);
const opt = { repo: 'https://github.com/K6OLI/LAXNORTHEAST-FORMS.git', work: path.join(os.tmpdir(), 'ortoo-forms-upstream'), approved: null, draft: null };
for (let i = 0; i < args.length; i += 2) {
  const k = args[i];
  if (!['--repo', '--work', '--approved', '--draft'].includes(k) || args[i + 1] === undefined) {
    console.error(`forms-upstream.js: ${k} ${args[i + 1] === undefined ? 'needs a value' : 'is not an option'}`);
    console.error('usage: node tools/forms-upstream.js [--draft <out.json>] [--repo <url or path>] [--work <folder>] [--approved <file>]');
    process.exit(2);
  }
  opt[k.slice(2)] = args[i + 1];
}
const fail = (why) => { console.log(`could not check: ${why}`); process.exit(2); };
const sha256 = (b) => crypto.createHash('sha256').update(b).digest('hex');

function git(gitArgs, { cwd, buffer = false } = {}) {
  const r = spawnSync('git', gitArgs, { cwd, encoding: buffer ? 'buffer' : 'utf8', maxBuffer: 200 * 1024 * 1024, windowsHide: true, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } });
  if (r.error) fail(`git: ${r.error.message}`);
  return { ok: r.status === 0, out: buffer ? r.stdout : String(r.stdout || '').trim(), err: String(r.stderr || '').trim() };
}

// Our approved list.
let listText;
if (opt.approved) {
  try { listText = fs.readFileSync(opt.approved, 'utf8'); } catch (e) { fail(`${opt.approved}: ${e.code || e.message}`); }
} else {
  const r = git(['show', 'HEAD:forms/approved.json'], { cwd: REPO_ROOT });
  if (!r.ok) fail(`forms/approved.json at HEAD: ${r.err}`);
  listText = r.out;
}
let list;
try { list = JSON.parse(listText.replace(/^\uFEFF/, '')); } catch (e) { fail(`the approved list is not JSON (${e.message})`); }
if (!list || list.format !== 1 || !Number.isInteger(list.set) || !/^[0-9a-f]{40}$/.test(list.commit || '') || !Array.isArray(list.files)) fail('the approved list is not one this script understands');

// His repo, bare, in --work.
const bare = path.join(opt.work, 'repo.git');
if (fs.existsSync(path.join(bare, 'HEAD'))) {
  const r = git(['--git-dir', bare, 'fetch', '--quiet', '--prune', opt.repo, '+refs/heads/*:refs/heads/*']);
  if (!r.ok) fail(`git fetch ${opt.repo}: ${r.err.split('\n').pop()}`);
} else {
  fs.mkdirSync(opt.work, { recursive: true });
  const r = git(['clone', '--quiet', '--bare', opt.repo, bare]);
  if (!r.ok) fail(`git clone ${opt.repo}: ${r.err.split('\n').pop()}`);
}
const G = (a, o) => git(['--git-dir', bare, ...a], o);
const headRef = ['refs/heads/main', 'HEAD'].find((ref) => G(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]).ok);
if (!headRef) fail('his repo has no main branch');
const head = G(['rev-parse', `${headRef}^{commit}`]).out;
const headDate = G(['log', '-1', '--format=%as', head]).out;
const haveApproved = G(['cat-file', '-e', `${list.commit}^{commit}`]).ok;
const blob = (rev, p) => { const r = G(['cat-file', 'blob', `${rev}:${p}`], { buffer: true }); return r.ok ? r.out : null; };
const filesAt = (rev) => G(['ls-tree', '--name-only', rev]).out.split('\n').filter(Boolean);

console.log(`his main: ${head.slice(0, 7)} ${headDate} (${opt.repo})`);
console.log(`approved: set ${list.set}, ${list.commit.slice(0, 7)} ${list.date}${haveApproved ? '' : ' (NOT in his repo)'}`);
let news = haveApproved ? 0 : 1;
if (haveApproved && head !== list.commit) {
  const log = G(['log', '--format=%h %as %s', `${list.commit}..${head}`]).out;
  console.log('his commits after the approved one:');
  for (const l of log.split('\n').filter(Boolean)) console.log(`  ${l}`);
}

// Each file at his main HEAD.
const leftOut = Array.isArray(list.leftOut) ? list.leftOut : [];
const globRe = (g) => new RegExp(`^${g.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')}$`);
const isLeftOut = (name) => leftOut.some((g) => globRe(g).test(name));
const byFrom = new Map(list.files.map((f) => [f.from || f.file, f]));
const headFiles = filesAt(head);
const approvedFiles = haveApproved ? new Set(filesAt(list.commit)) : new Set();
let leftSame = 0;
const report = [];
for (const name of headFiles) {
  const b = blob(head, name);
  const e = byFrom.get(name);
  if (e) {
    if (b && b.length === e.bytes && sha256(b) === e.sha256) continue;
    report.push(`changed: ${name}`);
    news++;
  } else if (isLeftOut(name)) {
    const was = approvedFiles.has(name) ? blob(list.commit, name) : null;
    if (was && b && was.equals(b)) leftSame++;
    else { report.push(`left out, ${was ? 'changed' : 'new'}: ${name}`); news++; }
  } else { report.push(`new: ${name}`); news++; }
}
for (const [from, e] of byFrom) {
  if (!headFiles.includes(from)) { report.push(`removed: ${e.file} (in the list, not in his repo)`); news++; }
}
for (const l of report) console.log(l);
if (leftSame) console.log(`left out: ${leftSame} (unchanged)`);

// Per HTML at his HEAD: its constants, and what would need Ortoo changes.
const KNOWN_HOSTS = new Set();
const hostsIn = (html) => [...html.matchAll(/fetch\(\s*[`'"]https?:\/\/([^/`'"$:]+)/g)].map((m) => m[1].toLowerCase());
if (haveApproved) for (const f of list.files) if (/\.html$/.test(f.file)) { const b = blob(list.commit, f.from || f.file); if (b) hostsIn(b.toString('utf8')).forEach((h) => KNOWN_HOSTS.add(h)); }
const info = {};
let warnings = 0;
for (const name of headFiles.filter((n) => /\.html$/i.test(n))) {
  const html = blob(head, name).toString('utf8');
  const c = (k) => (new RegExp(`const ${k}\\s*=\\s*(['"\`])(.*?)\\1`).exec(html) || [])[2] || null;
  const form = (/\bform\s*:\s*(['"`])(.*?)\1/.exec(html) || [])[2] || null;
  info[name] = { FORM_NAME: c('FORM_NAME'), FORM_VERSION: c('FORM_VERSION'), FORM_UPDATED: c('FORM_UPDATED'), form };
  console.log(`${name}: FORM_NAME ${info[name].FORM_NAME || '(none)'}, FORM_VERSION ${info[name].FORM_VERSION || '(none)'}, FORM_UPDATED ${info[name].FORM_UPDATED || '(none)'}, form ${form ? `"${form}"` : '(none)'}`);
  const warn = (w) => { console.log(`warning: ${name} ${w}`); warnings++; };
  if (/\b(localStorage|sessionStorage|indexedDB)\b|document\.cookie/.test(html)) warn('uses storage (localStorage, sessionStorage, indexedDB or cookies): Ortoo\'s window has none');
  const newHosts = [...new Set(hostsIn(html))].filter((h) => !KNOWN_HOSTS.has(h));
  if (newHosts.length) warn(`fetches from a new host: ${newHosts.join(', ')}`);
  if (![...html.matchAll(/<input\b[^>]*>/gi)].some((m) => /type\s*=\s*["']?file/i.test(m[0]) && /accept\s*=\s*["'][^"']*\.json/i.test(m[0]))) warn('has no file input taking .json: the viewer can\'t load a file into it');
  if (!(/new Blob\(/.test(html) && /\.click\(\)/.test(html))) warn('saves its JSON without Blob and a.click(): Ortoo may not catch its Save JSON');
}

if (!news && !warnings) console.log('nothing new: every file at his main is in the list or left out');

// server.js readApproved's rules (names, counts, sizes, forms): what it would refuse.
function draftProblems(d) {
  const FILE_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,80}\.(html|txt)$/;
  const FROM_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,80}$/;
  const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i;
  const out = []; const names = new Set(); let all = 0;
  if (!d.files.length || d.files.length > 20) out.push(`${d.files.length} files (1 to 20)`);
  for (const f of d.files) {
    const from = f.from || f.file;
    if (!FILE_RE.test(f.file) || RESERVED.test(f.file)) out.push(`file name ${JSON.stringify(f.file)}`);
    if (f.from !== undefined && (!FROM_RE.test(f.from) || RESERVED.test(f.from))) out.push(`"from" ${JSON.stringify(f.from)}`);
    if (names.has(f.file.toLowerCase()) || names.has(`from:${from.toLowerCase()}`)) out.push(`${f.file} named twice`);
    names.add(f.file.toLowerCase()); names.add(`from:${from.toLowerCase()}`);
    if (f.bytes < 1 || f.bytes > 1000000) out.push(`${f.file}: ${f.bytes} bytes (1 to 1000000)`);
    all += f.bytes;
  }
  if (all > 4000000) out.push(`${all} bytes in all (at most 4000000)`);
  const seen = new Set();
  if (!d.forms.length) out.push('no forms');
  for (const e of d.forms) {
    if (!e.form || e.form.length > 200 || !e.name || e.name.length > 60) out.push(`a form's "form" or "name" (${JSON.stringify(e.name)})`);
    if (!/\.html$/.test(e.file) || !d.files.some((f) => f.file === e.file)) out.push(`"${e.name}": ${JSON.stringify(e.file)} is not a listed .html file`);
    if (seen.has(e.form)) out.push(`"${e.form}" twice`);
    seen.add(e.form);
    for (const k of ['version', 'token', 'updated', 'formVersion']) if (e[k] !== undefined && (typeof e[k] !== 'string' || !e[k] || e[k].length > 60)) out.push(`"${e.name}": "${k}"`);
  }
  return out;
}

// --draft: the list proposed for his HEAD.
if (opt.draft) {
  const keep = list.files.filter((f) => headFiles.includes(f.from || f.file));
  const added = headFiles.filter((n) => /\.html$/i.test(n) && !byFrom.has(n) && !isLeftOut(n)).map((n) => ({ file: n }));
  const files = [...keep, ...added].map((f) => {
    const b = blob(head, f.from || f.file);
    return { file: f.file, ...(f.from && f.from !== f.file ? { from: f.from } : {}), bytes: b.length, sha256: sha256(b) };
  });
  const forms = (Array.isArray(list.forms) ? list.forms : []).filter((e) => files.some((f) => f.file === e.file)).map((e) => {
    const i = info[(list.files.find((f) => f.file === e.file) || {}).from || e.file];
    if (!i) return { ...e };
    // His constants at HEAD refresh "updated" and "version"; a changed form name or token is his
    // form's identity: a filled form of the old one may no longer open in it. Checked by hand.
    const n = { ...e };
    if (i.FORM_UPDATED && e.updated) n.updated = i.FORM_UPDATED;
    if (i.FORM_VERSION && e.version) n.version = i.FORM_VERSION;
    if (e.token && i.FORM_NAME && i.FORM_NAME !== e.token) console.log(`draft: ${e.file}: FORM_NAME is now "${i.FORM_NAME}" (the list's token "${e.token}"): check "token" and "form" before you commit`);
    if (i.form && i.form !== e.form) console.log(`draft: ${e.file}: its form is now "${i.form}" (the list has "${e.form}"): check "form" before you commit`);
    return n;
  });
  for (const a of added) {
    const i = info[a.file] || {};
    const e = { form: i.form || i.FORM_NAME || a.file, name: i.FORM_NAME || a.file, file: a.file };
    if (i.FORM_VERSION) e.version = i.FORM_VERSION;
    if (i.FORM_NAME) e.token = i.FORM_NAME;
    if (i.FORM_UPDATED) e.updated = i.FORM_UPDATED;
    forms.push(e);
    console.log(`draft: a new form, ${a.file}: check its "name" ("${e.name}") and "token" ("${e.token || ''}") before you commit`);
  }
  const draft = {
    ...(list.comment ? { comment: list.comment } : {}),
    format: 1, set: list.set + 1, repo: list.repo, commit: head, date: headDate, minOrtoo: list.minOrtoo,
    files, forms, leftOut,
  };
  // Ortoo's own rules for the list (server.js readApproved): a draft it would refuse is not written.
  const bad = draftProblems(draft);
  if (bad.length) {
    for (const b of bad) console.log(`draft: Ortoo would refuse it: ${b}`);
    fail(`the draft breaks Ortoo's rules for the list (above): not written; leave the file out (leftOut) or name it in "file" and "from" by hand`);
  }
  try { fs.writeFileSync(opt.draft, `${JSON.stringify(draft, null, 2)}\n`); } catch (e) { fail(`${opt.draft}: ${e.code || e.message}`); }
  console.log(`draft written: ${opt.draft} (set ${draft.set}): read it, then copy it to forms\\approved.json and commit it`);
  console.log('(the built-in forms in forms\\ and forms.json are not changed: that is a new built-in set, by hand)');
}
process.exit(news || warnings ? 1 : 0);
