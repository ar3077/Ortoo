#!/usr/bin/env node
// serve-fake.js - a stand-in for GitHub for the by-hand update check (and installer-test
// update-hand). It serves ONE Setup.exe as ONE release, on 127.0.0.1 only:
//
//   node serve-fake.js --setup <Ortoo-...-Setup.exe> --version <X.Y.Z> [--port 7999]
//
//   GET /repos/ar3077/Ortoo/releases/latest           the release (tag v<X.Y.Z>; its one asset:
//                                                     the file's size and real SHA-256)
//   GET /ar3077/Ortoo/releases/download/v<X.Y.Z>/...  302 to /cdn/v<X.Y.Z>/<name> (as GitHub)
//   GET /cdn/v<X.Y.Z>/Ortoo-<X.Y.Z>-Setup.exe         the file
//   anything else                                     404
//
// Ortoo (a test build) uses it with ORTOO_UPDATE_API=http://127.0.0.1:<port> (hand-start.ps1
// sets that). It prints "listening on http://127.0.0.1:<port>", the file, its size and SHA-256,
// then one line per request: "HH:MM:SS GET <path> -> <status>". Ctrl+C ends it.
// Node's own modules only: it runs with the installed copy's node\node.exe.

'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

function usage(why) {
  console.error(`serve-fake.js: ${why}`);
  console.error('usage: node serve-fake.js --setup <Setup.exe> --version <X.Y.Z> [--port 7999]');
  process.exit(2);
}

const opt = { port: '7999' };
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i += 2) {
  const k = argv[i];
  const v = argv[i + 1];
  if (!['--setup', '--version', '--port'].includes(k)) usage(`unknown argument ${k}`);
  if (v === undefined) usage(`${k} needs a value`);
  opt[k.slice(2)] = v;
}
if (!opt.setup) usage('--setup is missing');
if (!opt.version) usage('--version is missing');
if (!/^\d+\.\d+\.\d+$/.test(opt.version)) usage(`--version ${opt.version} is not X.Y.Z`);
if (!/^\d+$/.test(opt.port) || +opt.port < 1 || +opt.port > 65535) usage(`--port ${opt.port} is not a port`);

const file = path.resolve(opt.setup);
let size;
try {
  const st = fs.statSync(file);
  if (!st.isFile()) usage(`${file} is not a file`);
  size = st.size;
} catch (e) {
  usage(`${file}: ${e.code || e.message}`);
}
const sha256 = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

const port = +opt.port;
const ver = opt.version;
const tag = `v${ver}`;
const name = `Ortoo-${ver}-Setup.exe`;
const base = `http://127.0.0.1:${port}`;
const latestPath = '/repos/ar3077/Ortoo/releases/latest';
const downloadPath = `/ar3077/Ortoo/releases/download/${tag}/${name}`;
const cdnPath = `/cdn/${tag}/${name}`;

const release = {
  tag_name: tag,
  name: `Ortoo ${ver}`,
  html_url: `https://github.com/ar3077/Ortoo/releases/tag/${tag}`,
  body: `Update: Optional\r\n\r\nBy-hand update check: ${path.basename(file)} served as Ortoo ${ver}.`,
  draft: false,
  prerelease: false,
  assets: [{
    name,
    size,
    digest: `sha256:${sha256}`,
    browser_download_url: `${base}${downloadPath}`,
  }],
};

function stamp() {
  const d = new Date();
  return [d.getHours(), d.getMinutes(), d.getSeconds()].map((n) => String(n).padStart(2, '0')).join(':');
}

const server = http.createServer((req, res) => {
  const url = (req.url || '').split('?')[0];
  const done = (status) => console.log(`${stamp()} ${req.method} ${url} -> ${status}`);
  if (req.method !== 'GET') {
    res.writeHead(405, { 'Content-Type': 'text/plain' });
    res.end('GET only\n');
    return done(405);
  }
  if (url === latestPath) {
    const body = JSON.stringify(release, null, 2);
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body) });
    res.end(body);
    return done(200);
  }
  if (url === downloadPath) {
    res.writeHead(302, { Location: `${base}${cdnPath}`, 'Content-Length': 0 });
    res.end();
    return done(302);
  }
  if (url === cdnPath) {
    res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': size });
    fs.createReadStream(file).pipe(res);
    return done(200);
  }
  res.writeHead(404, { 'Content-Type': 'text/plain' });
  res.end('not here\n');
  return done(404);
});

server.on('error', (e) => {
  console.error(`serve-fake.js: ${base}: ${e.code || e.message}`);
  process.exit(1);
});
server.listen(port, '127.0.0.1', () => {
  console.log(`listening on ${base} (Ctrl+C ends it)`);
  console.log(`release ${tag}: ${file}`);
  console.log(`size ${size}, sha256 ${sha256}`);
});
