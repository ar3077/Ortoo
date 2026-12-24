// fake-github.js — a scripted stand-in for GitHub's API, for the update check's tests
// (update-test.js, update-ui-test.js). Ortoo is pointed at it with ORTOO_UPDATE_API.
//
//   const { fakeGitHub, release } = require('./update/fake-github');
//   const gh = await fakeGitHub(7995);
//   gh.reply = { status: 200, json: release('0.1.2') };   // what the next requests get
//   gh.reply = { status: 404, json: { message: 'Not Found' } };
//   gh.reply = { status: 200, text: 'not json' };
//   gh.reply = { delayMs: 5000, status: 200, json: ... }; // answers late (the timeout)
//   gh.download = { bytes, mode: 'ok' }                   // the Setup.exe it serves (see below)
//   gh.requests                                           // [{ method, url, path, query, headers, at }]
//   await gh.close();
//
// Every request is recorded (method, the raw URL, its path and query, every header as
// node gives it, lower-case names), whatever its path. GET
// /repos/ar3077/Ortoo/releases/latest gets gh.reply; anything else gets 404, so a
// wrong path shows up as a failure in the test as well as in gh.requests, but for the
// download (update stage 2):
//   GET /ar3077/Ortoo/releases/download/<tag>/<name> (or /la5nta/pat/..., Get Pat for me)
//       302 to /cdn/<tag>/<name> on this
//       same fake (GitHub sends its files from another host); gh.download.redirect false:
//       the bytes at once
//   GET /cdn/<tag>/<name>  gh.download: { bytes, mode, chunk, chunkMs }
//       mode 'ok' (default)  the bytes, with their Content-Length
//            'wrong'         as many bytes, each one changed
//            'short'         the first half only, no Content-Length (a clean end)
//            'long'          the bytes and 1000 more, no Content-Length
//            'reset'         the first half, then the connection reset (Content-Length of all)
//            'refuse'        the connection closed before any answer
//            'stall'         the first half, then nothing (the connection held open)
//            'status'        gh.download.status (e.g. 404), no bytes
//       chunk (bytes, 16384) every chunkMs ms (0: all at once)
// release(version, { base, asset }) points the asset's browser_download_url at base (the
// fake's own address for the download tests; https://github.com by default) and lets a test
// replace the asset's fields (asset: { size, digest, name, ... }, or assets: the whole list).
// Nothing in here ever connects anywhere: it only answers.

'use strict';

const http = require('http');

const LATEST = '/repos/ar3077/Ortoo/releases/latest';

// A release as GitHub's /releases/latest gives it (the fields Ortoo reads, and a few
// it doesn't). body: the release notes; its first line is "Update: ...".
function release(version, { body = 'Update: Optional\r\n\r\n## What is new\r\n\r\n- Something.\r\n', tag = `v${version}`,
  htmlUrl = `https://github.com/ar3077/Ortoo/releases/tag/v${version}`, base = 'https://github.com', asset = {}, assets = null } = {}) {
  const own = {
    name: `Ortoo-${version}-Setup.exe`,
    size: 26510926,
    digest: 'sha256:b25136cf5d56b62cb4087f957d40aac097d6f2b4cc567b52f3dcc3175fb651fe',
    browser_download_url: `${base}/ar3077/Ortoo/releases/download/v${version}/Ortoo-${version}-Setup.exe`,
    ...asset,
  };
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
    assets: assets || [own],
    body,
  };
}

const DL_RE = /^\/(?:ar3077\/Ortoo|la5nta\/pat)\/releases\/download\/([^/]+)\/([^/]+)$/;
const CDN_RE = /^\/cdn\/([^/]+)\/([^/]+)$/;

// The download's bytes as gh.download says.
function serveBytes(req, res, d) {
  const bytes = d.bytes || Buffer.alloc(0);
  const mode = d.mode || 'ok';
  const chunk = d.chunk || 16384;
  if (mode === 'refuse') { req.socket.destroy(); return; }
  if (mode === 'status') { res.writeHead(d.status || 404, { 'Content-Type': 'text/plain' }); res.end('no'); return; }
  let body = bytes;
  const headers = { 'Content-Type': 'application/octet-stream' };
  if (mode === 'wrong') body = Buffer.from(bytes.map((b) => b ^ 0xff));
  if (mode === 'short' || mode === 'reset' || mode === 'stall') body = bytes.subarray(0, Math.floor(bytes.length / 2));
  if (mode === 'long') body = Buffer.concat([bytes, Buffer.alloc(1000, 7)]);
  if (mode === 'ok' || mode === 'wrong' || mode === 'reset' || mode === 'stall') headers['Content-Length'] = String(bytes.length);
  res.writeHead(200, headers);
  let at = 0;
  const end = () => {
    if (mode === 'reset') { setTimeout(() => req.socket.destroy(), 50); return; }
    if (mode === 'stall') return; // held open, nothing more
    res.end();
  };
  const next = () => {
    if (res.destroyed) return;
    if (at >= body.length) { end(); return; }
    const piece = body.subarray(at, d.chunkMs ? at + chunk : body.length);
    at += piece.length;
    res.write(piece);
    if (d.chunkMs) setTimeout(next, d.chunkMs); else next();
  };
  next();
}

function fakeGitHub(port) {
  const gh = { reply: { status: 200, json: release('0.1.2') }, download: { bytes: Buffer.alloc(0) }, requests: [], close: null };
  const sockets = new Set();
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, `http://127.0.0.1:${port}`);
    gh.requests.push({ method: req.method, url: req.url, path: u.pathname, query: u.search, headers: { ...req.headers }, at: Date.now() });
    req.resume();
    const r = gh.reply || {};
    const d = gh.download || {};
    if (req.method === 'GET' && DL_RE.test(u.pathname)) {
      const [, tag, name] = DL_RE.exec(u.pathname);
      if (d.redirect === false) { serveBytes(req, res, d); return; }
      res.writeHead(302, { Location: `http://127.0.0.1:${port}/cdn/${tag}/${name}` });
      res.end();
      return;
    }
    if (req.method === 'GET' && CDN_RE.test(u.pathname)) { serveBytes(req, res, d); return; }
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

module.exports = { fakeGitHub, release, LATEST, DL_RE, CDN_RE };
