// forms-upstream-test.js - tools/forms-upstream.js (0.1.10 C, C:\temp\forms-update-proposal.txt
// 4.7): what K6OLI's repo has that Ortoo's approved list does not, and --draft. Against a local
// bare repo this test makes (git only; no network), never against GitHub.
//
//   node tools/forms-upstream-test.js [workdir] [--only name,name]
//
// His made-up repo, commit A: Alpha.html, Beta.html, LICENSE, Alpha.txt, Guide.md. The approved
// list (set 1) names A, Alpha.html, Beta.html and LICENSE (as LICENSE-LAXNORTHEAST.txt), with
// leftOut ["Guide.md", "*.txt"]. Each scenario adds commits on top of A and runs the script with
// --repo <that repo> --work <a fresh folder> --approved <the list>.
//
//   nothing-new     A only: exit 0, "nothing new", "left out: 2 (unchanged)", one line per HTML
//                   (FORM_NAME, FORM_VERSION, FORM_UPDATED, the JSON "form")
//   new-file        a new Gamma.html: exit 1, "new: Gamma.html", his commit after the approved one
//   changed         Alpha.html changed: exit 1, "changed: Alpha.html"
//   leftout-changed Alpha.txt changed: exit 1, "left out, changed: Alpha.txt"
//   removed         Beta.html removed: exit 1, "removed: Beta.html"
//   warnings        a new HTML with localStorage, a fetch to a new host, no file input taking .json,
//                   no Blob save: one warning each; the known host (api.hamdb.org) no warning
//   fetch-again     a second run in the same --work folder fetches (the new commit seen)
//   no-network      a repo that is not there: exit 2, "could not check"
//   draft           --draft <out>: set 2, his HEAD commit and date, minOrtoo and leftOut kept, each
//                   file's bytes and SHA-256 over his blob bytes, the new form's entry from its
//                   FORM_* and "form"; nothing committed, our repo unchanged

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const REPO = path.join(__dirname, '..');
const SCRIPT = path.join(__dirname, 'forms-upstream.js');
const args = process.argv.slice(2);
const onlyAt = args.indexOf('--only');
const only = onlyAt >= 0 ? String(args[onlyAt + 1] || '').split(',').filter(Boolean) : null;
const positional = args.filter((a, i) => !(onlyAt >= 0 && (i === onlyAt || i === onlyAt + 1)));
const workdir = path.resolve(positional[0] || fs.mkdtempSync(path.join(os.tmpdir(), 'ortoo-forms-upstream-test-')));
fs.mkdirSync(workdir, { recursive: true });
const t0 = Date.now();
const out = (...p) => console.log(`[${String(((Date.now() - t0) / 1000).toFixed(1)).padStart(5)} s]`, ...p);
const J = (v) => JSON.stringify(v);
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');

const results = [];
let checks;
const check = (ok, what) => { checks.push({ ok: !!ok, what }); out(`   ${ok ? 'ok  ' : 'FAIL'} ${what}`); return !!ok; };
async function scenario(name, title, fn) {
  if (only && !only.includes(name)) return;
  out(`--- ${name}: ${title}`);
  checks = [];
  try { await fn(); } catch (err) { check(false, `error: ${err.stack || err.message}`); }
  results.push({ name, title, ok: checks.length > 0 && checks.every((c) => c.ok) });
}

const ENV = { ...process.env, GIT_AUTHOR_NAME: 'K6OLI test', GIT_AUTHOR_EMAIL: 'test@example.invalid', GIT_COMMITTER_NAME: 'K6OLI test', GIT_COMMITTER_EMAIL: 'test@example.invalid', GIT_CONFIG_NOSYSTEM: '1' };
function git(cwd, ...a) {
  const r = spawnSync('git', ['-c', 'core.autocrlf=false', '-c', 'commit.gpgsign=false', ...a], { cwd, env: ENV, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${a.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}
const form = (name, { extra = '', save = true, input = true, host = 'api.hamdb.org', updated = '2026-12-22' } = {}) => [
  '<!DOCTYPE html><html><head><title>' + name + '</title></head><body>',
  input ? '<input type="file" id="json-upload" accept=".json" style="display:none">' : '',
  '<script>',
  `const FORM_NAME = '${name}';`, "const FORM_VERSION = 'V10';", `const FORM_UPDATED = '${updated}';`,
  `function buildJSON() { return { form: '${name} Form', version: FORM_VERSION }; }`,
  `function lookup(cs) { return fetch('https://${host}/' + cs + '/json/LAXNORTHEAST'); }`,
  save ? "function saveJSON() { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([JSON.stringify(buildJSON())], { type: 'application/json' })); a.download = 'x.json'; a.click(); }" : 'function saveJSON() {}',
  extra, '</script></body></html>', ''].join('\n');

// His repo at commit A, in a new folder each time: { bare, wt }.
let repoN = 0;
function hisRepo() {
  const base = path.join(workdir, `his-${++repoN}`);
  const wt = path.join(base, 'wt');
  fs.mkdirSync(wt, { recursive: true });
  git(wt, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(wt, 'Alpha.html'), form('Alpha'));
  fs.writeFileSync(path.join(wt, 'Beta.html'), form('Beta'));
  fs.writeFileSync(path.join(wt, 'LICENSE'), 'MIT License\n\nCopyright (c) 2026 test\n');
  fs.writeFileSync(path.join(wt, 'Alpha.txt'), 'Form: Alpha\n');
  fs.writeFileSync(path.join(wt, 'Guide.md'), '# Guide\n');
  git(wt, 'add', '-A');
  spawnSync('git', ['-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'A'], { cwd: wt, env: { ...ENV, GIT_AUTHOR_DATE: '2026-12-22T12:00:00Z', GIT_COMMITTER_DATE: '2026-12-22T12:00:00Z' } });
  const bare = path.join(base, 'repo.git');
  git(base, 'clone', '-q', '--bare', wt, bare);
  return { base, wt, bare, a: git(wt, 'rev-parse', 'HEAD') };
}
function commit(r, msg, change, date = '2027-01-05T12:00:00Z') {
  change(r.wt);
  git(r.wt, 'add', '-A');
  const c = spawnSync('git', ['-c', 'commit.gpgsign=false', 'commit', '-q', '-m', msg], { cwd: r.wt, env: { ...ENV, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } });
  if (c.status !== 0) throw new Error(`commit: ${c.stderr}`);
  git(r.wt, 'push', '-q', r.bare, 'main');
  return git(r.wt, 'rev-parse', 'HEAD');
}
const blob = (r, rev, p) => spawnSync('git', ['-C', r.bare, 'cat-file', 'blob', `${rev}:${p}`], { env: ENV, maxBuffer: 1e8 }).stdout;
function approvedFor(r) {
  const files = [['Alpha.html'], ['Beta.html'], ['LICENSE-LAXNORTHEAST.txt', 'LICENSE']].map(([file, from]) => {
    const b = blob(r, r.a, from || file);
    return { file, ...(from ? { from } : {}), bytes: b.length, sha256: sha(b) };
  });
  const list = {
    comment: 'test list', format: 1, set: 1, repo: 'K6OLI/LAXNORTHEAST-FORMS', commit: r.a, date: '2026-12-22', minOrtoo: '0.1.10', files,
    forms: [{ form: 'Alpha Form', name: 'Alpha', file: 'Alpha.html', version: 'V10', token: 'Alpha', updated: '2026-12-22' },
      { form: 'Beta Form', name: 'Beta', file: 'Beta.html', version: 'V10', token: 'Beta', updated: '2026-12-22' }],
    leftOut: ['Guide.md', '*.txt'],
  };
  const f = path.join(r.base, 'approved.json');
  fs.writeFileSync(f, JSON.stringify(list, null, 2));
  return f;
}
let workN = 0;
function run(r, approved, extra = [], work = null) {
  const w = work || path.join(workdir, `work-${++workN}`);
  const p = spawnSync(process.execPath, [SCRIPT, '--repo', r.bare, '--work', w, '--approved', approved, ...extra], { encoding: 'utf8', env: ENV, timeout: 60000 });
  const text = `${p.stdout || ''}${p.stderr || ''}`;
  out(`   (exit ${p.status}) ${text.split(/\r?\n/).filter(Boolean).slice(0, 40).join('\n          ')}`);
  return { code: p.status, text, lines: text.split(/\r?\n/).map((l) => l.trim()), work: w };
}
const has = (r, line) => r.lines.includes(line);

(async () => {
  out(`workdir ${workdir}`);
  try {
    await scenario('nothing-new', 'nothing after the approved commit: exit 0', async () => {
      const r = hisRepo();
      const x = run(r, approvedFor(r));
      check(x.code === 0, `exit 0 (${x.code})`);
      check(has(x, 'nothing new: every file at his main is in the list or left out'), '"nothing new: ..."');
      check(has(x, 'left out: 2 (unchanged)'), '"left out: 2 (unchanged)"');
      check(has(x, 'Alpha.html: FORM_NAME Alpha, FORM_VERSION V10, FORM_UPDATED 2026-12-22, form "Alpha Form"'), 'per HTML: Alpha.html FORM_* and form');
      check(!x.lines.some((l) => /^warning/.test(l)), 'no warning');
    });

    await scenario('new-file', 'a new HTML: exit 1, "new:", the commit after the approved one', async () => {
      const r = hisRepo();
      const c = commit(r, 'add Gamma', (wt) => fs.writeFileSync(path.join(wt, 'Gamma.html'), form('Gamma', { updated: '2027-01-05' })));
      const x = run(r, approvedFor(r));
      check(x.code === 1, `exit 1 (${x.code})`);
      check(has(x, 'new: Gamma.html'), '"new: Gamma.html"');
      check(x.lines.includes(`${c.slice(0, 7)} 2027-01-05 add Gamma`), `his commit after the approved one: "${c.slice(0, 7)} 2027-01-05 add Gamma"`);
      check(has(x, 'Gamma.html: FORM_NAME Gamma, FORM_VERSION V10, FORM_UPDATED 2027-01-05, form "Gamma Form"'), 'Gamma.html FORM_* and form');
    });

    await scenario('changed', 'a changed blob: exit 1, "changed:"', async () => {
      const r = hisRepo();
      commit(r, 'change Alpha', (wt) => fs.writeFileSync(path.join(wt, 'Alpha.html'), form('Alpha', { updated: '2027-01-05' })));
      const x = run(r, approvedFor(r));
      check(x.code === 1 && has(x, 'changed: Alpha.html'), `exit 1, "changed: Alpha.html" (${x.code})`);
      check(!has(x, 'changed: Beta.html'), 'Beta.html not named');
    });

    await scenario('leftout-changed', 'a left-out file changed: exit 1, named', async () => {
      const r = hisRepo();
      commit(r, 'change txt', (wt) => fs.writeFileSync(path.join(wt, 'Alpha.txt'), 'Form: Alpha 2\n'));
      const x = run(r, approvedFor(r));
      check(x.code === 1 && has(x, 'left out, changed: Alpha.txt') && has(x, 'left out: 1 (unchanged)'), `exit 1, "left out, changed: Alpha.txt", "left out: 1 (unchanged)" (${x.code})`);
    });

    await scenario('removed', 'a file the list names, gone: exit 1, "removed:"', async () => {
      const r = hisRepo();
      commit(r, 'drop Beta', (wt) => fs.rmSync(path.join(wt, 'Beta.html')));
      const x = run(r, approvedFor(r));
      check(x.code === 1 && has(x, 'removed: Beta.html (in the list, not in his repo)'), `exit 1, "removed: Beta.html ..." (${x.code})`);
    });

    await scenario('warnings', 'what would need Ortoo changes: one warning each', async () => {
      const r = hisRepo();
      commit(r, 'add odd forms', (wt) => {
        fs.writeFileSync(path.join(wt, 'Store.html'), form('Store', { extra: "localStorage.setItem('x', '1');" }));
        fs.writeFileSync(path.join(wt, 'Host.html'), form('Host', { host: 'maps.example.org' }));
        fs.writeFileSync(path.join(wt, 'NoInput.html'), form('NoInput', { input: false }));
        fs.writeFileSync(path.join(wt, 'NoBlob.html'), form('NoBlob', { save: false }));
      });
      const x = run(r, approvedFor(r));
      check(x.code === 1, `exit 1 (${x.code})`);
      check(has(x, 'warning: Store.html uses storage (localStorage, sessionStorage, indexedDB or cookies): Ortoo\'s window has none'), 'Store.html: storage');
      check(has(x, 'warning: Host.html fetches from a new host: maps.example.org'), 'Host.html: a new host');
      check(has(x, 'warning: NoInput.html has no file input taking .json: the viewer can\'t load a file into it'), 'NoInput.html: no .json input');
      check(has(x, 'warning: NoBlob.html saves its JSON without Blob and a.click(): Ortoo may not catch its Save JSON'), 'NoBlob.html: no Blob save');
      check(!x.lines.some((l) => /^warning: (Alpha|Beta)\.html/.test(l)) && !x.text.includes('new host: api.hamdb.org'), 'the approved forms and api.hamdb.org: no warning');
    });

    await scenario('fetch-again', 'a second run in the same folder fetches', async () => {
      const r = hisRepo();
      const ap = approvedFor(r);
      const x1 = run(r, ap);
      check(x1.code === 0, `first run: exit 0 (${x1.code})`);
      commit(r, 'add Delta', (wt) => fs.writeFileSync(path.join(wt, 'Delta.html'), form('Delta')));
      const x2 = run(r, ap, [], x1.work);
      check(x2.code === 1 && has(x2, 'new: Delta.html'), `second run, same --work: the new commit seen (${x2.code})`);
    });

    await scenario('no-network', 'his repo not reachable: exit 2', async () => {
      const r = hisRepo();
      const ap = approvedFor(r);
      const p = spawnSync(process.execPath, [SCRIPT, '--repo', path.join(workdir, 'not-there.git'), '--work', path.join(workdir, 'work-none'), '--approved', ap], { encoding: 'utf8', env: ENV, timeout: 60000 });
      const text = `${p.stdout}${p.stderr}`;
      check(p.status === 2 && /^could not check: /m.test(text), `exit 2, "could not check: ..." (${p.status}: ${text.trim().split(/\r?\n/)[0]})`);
    });

    await scenario('draft', '--draft: the proposed list; nothing committed', async () => {
      const head0 = git(REPO, 'rev-parse', 'HEAD');
      const st0 = git(REPO, 'status', '--porcelain');
      const r = hisRepo();
      const c = commit(r, 'add Gamma, change Alpha', (wt) => {
        fs.writeFileSync(path.join(wt, 'Gamma.html'), form('Gamma', { updated: '2027-01-05' }));
        fs.writeFileSync(path.join(wt, 'Alpha.html'), form('Alpha', { updated: '2027-01-05' }));
      });
      const draft = path.join(workdir, 'draft.json');
      const x = run(r, approvedFor(r), ['--draft', draft]);
      check(x.code === 1, `exit 1 (${x.code})`);
      let d = null; try { d = JSON.parse(fs.readFileSync(draft, 'utf8')); } catch { /* none */ }
      check(!!d, `the draft written (${draft})`);
      if (!d) return;
      check(d.format === 1 && d.set === 2 && d.commit === c && d.date === '2027-01-05' && d.minOrtoo === '0.1.10' && d.repo === 'K6OLI/LAXNORTHEAST-FORMS',
        `set 2, commit ${c.slice(0, 7)}, date 2027-01-05, minOrtoo kept (${J({ set: d.set, commit: d.commit, date: d.date, minOrtoo: d.minOrtoo })})`);
      check(J(d.leftOut) === J(['Guide.md', '*.txt']), 'leftOut kept');
      const want = [['Alpha.html'], ['Beta.html'], ['LICENSE-LAXNORTHEAST.txt', 'LICENSE'], ['Gamma.html']].map(([file, from]) => {
        const b = blob(r, c, from || file);
        return { file, ...(from ? { from } : {}), bytes: b.length, sha256: sha(b) };
      });
      check(J(d.files) === J(want), `files: bytes and SHA-256 over his blobs (${J(d.files.map((f) => `${f.file} ${f.sha256.slice(0, 8)}`))})`);
      const g = d.forms.find((f) => f.file === 'Gamma.html');
      check(J(g) === J({ form: 'Gamma Form', name: 'Gamma', file: 'Gamma.html', version: 'V10', token: 'Gamma', updated: '2027-01-05' }), `the new form's entry (${J(g)})`);
      const a = d.forms.find((f) => f.file === 'Alpha.html');
      check(a && a.name === 'Alpha' && a.updated === '2027-01-05', `Alpha kept, its date updated (${J(a)})`);
      check(has(x, `draft written: ${draft} (set 2): read it, then copy it to forms\\approved.json and commit it`), '"draft written: ..."');
      check(git(REPO, 'rev-parse', 'HEAD') === head0 && git(REPO, 'status', '--porcelain') === st0, 'our repo unchanged (nothing committed)');
    });

    await scenario('draft-checks', '--draft: a kept form\'s version refreshed, a changed FORM_NAME or form named; a name Ortoo refuses: no draft, exit 2', async () => {
      const r = hisRepo();
      commit(r, 'Beta V11, Alpha renamed', (wt) => {
        fs.writeFileSync(path.join(wt, 'Beta.html'), form('Beta', { updated: '2027-01-05' }).replace("FORM_VERSION = 'V10'", "FORM_VERSION = 'V11'"));
        fs.writeFileSync(path.join(wt, 'Alpha.html'), form('Alpha2', { updated: '2027-01-05' }));
      });
      const draft = path.join(workdir, 'draft-checks.json');
      const x = run(r, approvedFor(r), ['--draft', draft]);
      let d = null; try { d = JSON.parse(fs.readFileSync(draft, 'utf8')); } catch { /* none */ }
      const b = d && d.forms.find((f) => f.file === 'Beta.html');
      check(b && b.version === 'V11' && b.updated === '2027-01-05', `Beta: version V11, date 2027-01-05 (${J(b)})`);
      check(has(x, 'draft: Alpha.html: FORM_NAME is now "Alpha2" (the list\'s token "Alpha"): check "token" and "form" before you commit'), 'Alpha\'s new FORM_NAME named');
      check(has(x, 'draft: Alpha.html: its form is now "Alpha2 Form" (the list has "Alpha Form"): check "form" before you commit'), 'Alpha\'s new form named');
      const r2 = hisRepo();
      commit(r2, 'a name with a space', (wt) => fs.writeFileSync(path.join(wt, 'Bad Name.html'), form('Bad')));
      const draft2 = path.join(workdir, 'draft-bad.json');
      const y = run(r2, approvedFor(r2), ['--draft', draft2]);
      check(y.code === 2 && !fs.existsSync(draft2), `exit 2, no draft (${y.code}, ${fs.existsSync(draft2) ? 'written' : 'none'})`);
      check(has(y, 'draft: Ortoo would refuse it: file name "Bad Name.html"'), 'says which name');
    });
  } catch (err) {
    out(`setup failed: ${err.stack || err.message}`);
    results.push({ name: 'setup', title: 'setup', ok: false });
  }
  const passed = results.filter((r) => r.ok).length;
  const failed = results.length - passed;
  console.log('');
  for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}: ${r.title}`);
  console.log(`\n${passed} passed, ${failed} failed, 0 skipped (of ${results.length})`);
  process.exit(failed ? 1 : 0);
})();
