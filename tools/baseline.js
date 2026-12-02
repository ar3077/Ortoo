// baseline.js: Ortoo's server as it was at a git revision, for tests that
// compare today's behaviour with an earlier build (varde-same-test, snr-test's
// hello-old-*).
//
//   const { baselineAt } = require('./baseline');
//   const { file, sha, dir } = baselineAt('vara-fm-last', workdir);
//   spawn(process.execPath, [file], …)
//
// Copies every top-level .js / .json file and public/ and forms/ at <rev> into
// <workdir>/baseline-<sha>/ (once per workdir), so the old server.js loads its
// own modules (deliveries, relay-store, console-writer …), page and forms.
'use strict';
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const REPO = path.join(__dirname, '..');
const WANTED = /^([^/]+\.(js|json)|public\/.*|forms\/.*)$/;

function git(...a) {
  return execFileSync('git', a, { cwd: REPO, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).trim();
}

function baselineAt(rev, workdir) {
  const sha = git('rev-parse', '--short', `${rev}^{commit}`);
  const dir = path.join(workdir, `baseline-${sha}`);
  const file = path.join(dir, 'server.js');
  if (!fs.existsSync(file)) {
    for (const f of git('ls-tree', '-r', '--name-only', sha).split('\n').filter(Boolean)) {
      if (!WANTED.test(f)) continue;
      const to = path.join(dir, f);
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.writeFileSync(to, execFileSync('git', ['show', `${sha}:${f}`], { cwd: REPO, maxBuffer: 64 * 1024 * 1024 }));
    }
  }
  return { file, sha, dir };
}

module.exports = { baselineAt };
