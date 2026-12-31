// fake-forms.js - a scripted stand-in for GitHub for the forms update (0.1.10 B): the approved
// list in ar3077/Ortoo and K6OLI's files at a commit. Ortoo is pointed at it with ORTOO_FORMS_API
// (a test build or a checkout only; a release build never uses it).
//
//   const { fakeForms, makeSet, LIST_PATH } = require('./update/fake-forms');
//   const gh = await fakeForms(7989);
//   const s = makeSet({ set: 3, files: { 'LAXNORTHEAST_ICS213.html': buf, ... }, forms: [...] });
//   gh.serve(s);                        // the list and its files, as GitHub would give them
//   gh.list = { status: 404, text: '{"message":"Not Found"}' };  // or { json }, { delayMs }
//   gh.fileMode['LAXNORTHEAST_SitRep.html'] = 'cut';  // see below
//   gh.requests                         // [{ method, url, path, query, headers, at }]
//   await gh.close();
//
//   GET /repos/ar3077/Ortoo/contents/forms/approved.json?ref=main        gh.list
//   GET /repos/K6OLI/LAXNORTHEAST-FORMS/contents/<name>?ref=<gh.commit>  gh.files[name]
//       gh.fileMode[name]: 'ok' (default) | 'wrong' (as many bytes, the last one changed) |
//       'cut' (the first half, then a clean end) | 'reset' (the first half, then the connection
//       reset) | 'status:<n>' (that status, no bytes) | 'delay:<ms>' (answers that late) |
//       'drip:<ms>' (in 5 pieces, <ms> apart) | 'stall' (the first half, then nothing)
//   anything else (another ref, another path)                            404
// Every request is recorded, whatever its path. Nothing in here connects anywhere.
//
// makeSet({ set, date, commit, files, from, forms, minOrtoo, extra }) -> { list (the parsed
// approved.json), text (its JSON), files (upstream name -> bytes), commit }: one entry per file
// with its bytes and SHA-256; from: { 'LICENSE-LAXNORTHEAST.txt': 'LICENSE' } (our name -> his).
// Node's own modules only: serve-forms-fake.js runs it with the installed copy's node\node.exe.

'use strict';

const http = require('http');
const crypto = require('crypto');

const LIST_PATH = '/repos/ar3077/Ortoo/contents/forms/approved.json';
const FILES_PREFIX = '/repos/K6OLI/LAXNORTHEAST-FORMS/contents/';
const sha256 = (b) => crypto.createHash('sha256').update(b).digest('hex');

function makeSet({ set, date = '2027-01-05', commit = 'c0ffee'.padEnd(40, '0'), files, from = {}, forms, minOrtoo = '0.1.0', extra = {} }) {
  const up = {};
  const entries = Object.keys(files).map((file) => {
    const name = from[file] || file;
    up[name] = files[file];
    const e = { file };
    if (from[file]) e.from = from[file];
    return { ...e, bytes: files[file].length, sha256: sha256(files[file]) };
  });
  const list = {
    format: 1, set, repo: 'K6OLI/LAXNORTHEAST-FORMS', commit, date, minOrtoo,
    files: entries, forms, leftOut: ['LAXNORTHEAST_Forms_Guide.md', '*.txt'], ...extra,
  };
  return { list, text: JSON.stringify(list, null, 2), files: up, commit };
}

async function fakeForms(port, host = '127.0.0.1') {
  const gh = {
    list: { status: 404, text: '{"message":"Not Found"}' },
    files: {},
    fileMode: {},
    commit: null,
    requests: [],
    serve(s) { this.list = { status: 200, text: s.text }; this.files = { ...s.files }; this.commit = s.commit; this.fileMode = {}; },
  };
  const sockets = new Set();
  const server = http.createServer((req, res) => {
    const [p, q = ''] = String(req.url || '').split('?');
    const query = Object.fromEntries(new URLSearchParams(q));
    gh.requests.push({ method: req.method, url: req.url, path: p, query, headers: req.headers, at: Date.now() });
    const end = (status, body = '', type = 'application/json; charset=utf-8') => {
      res.writeHead(status, { 'Content-Type': type, 'Content-Length': Buffer.byteLength(body) });
      res.end(body);
    };
    if (req.method !== 'GET') return end(405, '{"message":"GET only"}');
    if (p === LIST_PATH && query.ref === 'main') {
      const l = gh.list;
      const go = () => {
        if (res.destroyed) return;
        if (l.refuse) { req.socket.destroy(); return; }
        end(l.status || 200, l.json !== undefined ? JSON.stringify(l.json) : String(l.text || ''), 'text/plain; charset=utf-8');
      };
      return l.delayMs ? setTimeout(go, l.delayMs) : go();
    }
    if (p.startsWith(FILES_PREFIX) && gh.commit && query.ref === gh.commit) {
      let name;
      try { name = decodeURIComponent(p.slice(FILES_PREFIX.length)); } catch { name = ''; }
      const bytes = Object.prototype.hasOwnProperty.call(gh.files, name) ? gh.files[name] : null;
      if (!bytes) return end(404, '{"message":"Not Found"}');
      const mode = gh.fileMode[name] || 'ok';
      const send = () => {
        if (res.destroyed) return;
        if (mode.startsWith('status:')) return end(Number(mode.slice(7)), '{"message":"error"}');
        if (mode === 'wrong') {
          const b = Buffer.from(bytes);
          b[b.length - 1] ^= 1;
          res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': b.length });
          return res.end(b);
        }
        if (mode === 'cut') { res.writeHead(200, { 'Content-Type': 'application/octet-stream' }); return res.end(bytes.subarray(0, bytes.length >> 1)); }
        if (mode.startsWith('drip:')) {
          const gap = Number(mode.slice(5));
          // No Content-Length: with one, Node's server holds the pieces back until the end.
          res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
          const step = Math.ceil(bytes.length / 5);
          let at = 0;
          const piece = () => {
            if (res.destroyed) return;
            res.write(bytes.subarray(at, at + step));
            at += step;
            if (at >= bytes.length) res.end(); else setTimeout(piece, gap);
          };
          return piece();
        }
        if (mode === 'stall') { // the headers and half the body go out (no Content-Length: see drip)
          res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
          res.write(bytes.subarray(0, bytes.length >> 1));
          return undefined;
        }
        if (mode === 'reset') {
          res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': bytes.length });
          res.write(bytes.subarray(0, bytes.length >> 1));
          setTimeout(() => req.socket.destroy(), 50);
          return undefined;
        }
        res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': bytes.length });
        return res.end(bytes);
      };
      return mode.startsWith('delay:') ? setTimeout(send, Number(mode.slice(6))) : send(); // then the bytes, as 'ok'
    }
    return end(404, '{"message":"Not Found"}');
  });
  server.on('connection', (s) => { sockets.add(s); s.on('close', () => sockets.delete(s)); });
  await new Promise((r, j) => { server.once('error', j); server.listen(port, host, r); });
  gh.close = () => new Promise((r) => { for (const s of sockets) s.destroy(); server.close(() => r()); });
  return gh;
}

module.exports = { fakeForms, makeSet, sha256, LIST_PATH, FILES_PREFIX };
