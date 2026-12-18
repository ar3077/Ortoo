// fake-github.js — a scripted stand-in for GitHub's API, for the update check's tests
// (update-test.js, update-ui-test.js). Ortoo is pointed at it with ORTOO_UPDATE_API.
//
//   const { fakeGitHub, release } = require('./update/fake-github');
//   const gh = await fakeGitHub(7995);
//   gh.reply = { status: 200, json: release('0.1.2') };   // what the next requests get
//   gh.reply = { status: 404, json: { message: 'Not Found' } };
//   gh.reply = { status: 200, text: 'not json' };
//   gh.reply = { delayMs: 5000, status: 200, json: ... }; // answers late (the timeout)
//   gh.requests                                           // [{ method, url, path, query, headers, at }]
//   await gh.close();
//
// Every request is recorded (method, the raw URL, its path and query, every header as
// node gives it, lower-case names), whatever its path. Only GET
// /repos/ar3077/Ortoo/releases/latest gets gh.reply; anything else gets 404, so a
// wrong path shows up as a failure in the test as well as in gh.requests.

'use strict';

const http = require('http');

const LATEST = '/repos/ar3077/Ortoo/releases/latest';

// A release as GitHub's /releases/latest gives it (the fields Ortoo reads, and a few
// it doesn't). body: the release notes; its first line is "Update: ...".
function release(version, { body = 'Update: Optional\r\n\r\n## What is new\r\n\r\n- Something.\r\n', tag = `v${version}`,
  htmlUrl = `https://github.com/ar3077/Ortoo/releases/tag/v${version}` } = {}) {
  return {
    url: `https://api.github.com/repos/ar3077/Ortoo/releases/1${version.replace(/\D/g, '')}`,
    html_url: htmlUrl,
    id: 1000,
    tag_name: tag,
    target_commitish: 'main',
    name: `Ortoo ${version}`,
    draft: false,
    prerelease: false,
    created_at: '2026-12-18T10:00:00Z',
    published_at: '2026-12-18T10:05:00Z',
    assets: [{
      name: `Ortoo-${version}-Setup.exe`,
      size: 26510926,
      digest: 'sha256:b25136cf5d56b62cb4087f957d40aac097d6f2b4cc567b52f3dcc3175fb651fe',
      browser_download_url: `https://github.com/ar3077/Ortoo/releases/download/v${version}/Ortoo-${version}-Setup.exe`,
    }],
    body,
  };
}

function fakeGitHub(port) {
  const gh = { reply: { status: 200, json: release('0.1.2') }, requests: [], close: null };
  const sockets = new Set();
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, `http://127.0.0.1:${port}`);
    gh.requests.push({ method: req.method, url: req.url, path: u.pathname, query: u.search, headers: { ...req.headers }, at: Date.now() });
    req.resume();
    const r = gh.reply || {};
    const answer = () => {
      if (res.destroyed) return;
      if (req.method !== 'GET' || u.pathname !== LATEST) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ message: 'Not Found' }));
      }
      const body = r.text !== undefined ? String(r.text) : JSON.stringify(r.json === undefined ? {} : r.json);
      res.writeHead(r.status || 200, { 'Content-Type': r.text !== undefined ? 'text/plain' : 'application/json; charset=utf-8' });
      res.end(body);
    };
    if (r.delayMs) setTimeout(answer, r.delayMs); else answer();
  });
  server.on('connection', (s) => { sockets.add(s); s.on('close', () => sockets.delete(s)); });
  gh.close = () => new Promise((resolve) => {
    for (const s of sockets) s.destroy();
    server.close(() => resolve());
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => resolve(gh));
  });
}

module.exports = { fakeGitHub, release, LATEST };
