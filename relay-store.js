// relay-store.js — persistent state for store-and-forward file relaying
// (server.js "store-and-forward relay"). Kept next to the deliveries log:
//
//   relay-queue/<id>.dat   the bytes of each queued file (original, uncompressed)
//   relay-queue.json       the index:
//     items    queued traffic, oldest first: files (our own or relayed) and
//              the receipts / undeliverable notices passed back toward an origin
//     seen     msgids this station has relayed or received as destination:
//              a retransmission is acknowledged but not handled twice, and a
//              relay finds the previous hop of a receipt here
//     sent     our own relayed files still waiting for (or given) a receipt
//     notices  receipts/notices already handled ("DLV <msgid>", "UND <msgid>")
//
//   const rs = createRelayStore({ dir, log, onChange });
//   const it = rs.add({ kind: 'file', msgid, ... }, bytes);
//   rs.update(it.id, { attempts: 1, nextAt });   rs.remove(it.id);
//
// Every change is written at once (tmp file + rename), so a crash or restart
// loses nothing that was acknowledged to the previous hop.

'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const KEEP_MS = 7 * 24 * 3600 * 1000; // seen / sent / notices older than this are forgotten

function createRelayStore({ dir, log = () => {}, onChange = () => {} }) {
  const qdir = path.join(dir, 'relay-queue');
  const indexFile = path.join(dir, 'relay-queue.json');
  let db = { version: 1, items: [], seen: {}, sent: {}, notices: {} };

  const dataFile = (item) => path.join(qdir, `${item.id}.dat`);

  function save() {
    try {
      const tmp = `${indexFile}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(db, null, 1));
      fs.renameSync(tmp, indexFile);
    } catch (err) {
      log(`relay: could not write ${indexFile}: ${err.message}`);
    }
  }

  function prune() {
    const cutoff = Date.now() - KEEP_MS;
    for (const k of ['seen', 'sent', 'notices']) {
      for (const [id, v] of Object.entries(db[k])) {
        const at = typeof v === 'number' ? v : v && v.at;
        if (!at || at < cutoff) delete db[k][id];
      }
    }
  }

  function load() {
    try {
      const raw = JSON.parse(fs.readFileSync(indexFile, 'utf8'));
      db = {
        version: 1,
        items: Array.isArray(raw.items) ? raw.items.filter((i) => i && typeof i.id === 'string') : [],
        seen: raw.seen && typeof raw.seen === 'object' ? raw.seen : {},
        sent: raw.sent && typeof raw.sent === 'object' ? raw.sent : {},
        notices: raw.notices && typeof raw.notices === 'object' ? raw.notices : {},
      };
    } catch (err) {
      if (err.code !== 'ENOENT') log(`relay: could not read ${indexFile}: ${err.message}; starting with an empty queue`);
    }
    // A file whose stored copy is gone can't be sent: drop it (logged).
    db.items = db.items.filter((i) => {
      if (i.kind !== 'file' || fs.existsSync(dataFile(i))) return true;
      log(`relay: stored copy of ${i.name} (${i.msgid}) is missing; dropped from the queue`);
      return false;
    });
    prune();
    save();
    log(`relay: ${db.items.length} item(s) queued, ${Object.keys(db.seen).length} msgid(s) remembered (${indexFile})`);
  }

  // fields: see server.js queueOwnFile / relay receive. data: Buffer for files.
  function add(fields, data) {
    const item = { id: `${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`, createdAt: Date.now(), attempts: 0, status: 'queued', ...fields };
    if (data) {
      fs.mkdirSync(qdir, { recursive: true });
      fs.writeFileSync(dataFile(item), data); // throws: the caller NACKs instead of ACKing
    }
    db.items.push(item);
    save();
    onChange();
    return item;
  }

  function update(id, patch) {
    const item = db.items.find((i) => i.id === id);
    if (!item) return null;
    Object.assign(item, patch);
    save();
    onChange();
    return item;
  }

  function remove(id) {
    const i = db.items.findIndex((x) => x.id === id);
    if (i === -1) return;
    const [item] = db.items.splice(i, 1);
    try { fs.unlinkSync(dataFile(item)); } catch { /* none (notice) or already gone */ }
    save();
    onChange();
  }

  function readData(item) {
    try { return fs.readFileSync(dataFile(item)); } catch { return null; }
  }

  // seen / sent / notices: small keyed records, each with an `at` time.
  const keyed = (k) => ({
    get: (id) => db[k][id] || null,
    set: (id, rec) => { db[k][id] = { at: Date.now(), ...db[k][id], ...rec }; save(); return db[k][id]; },
    del: (id) => { delete db[k][id]; save(); },
    all: () => Object.entries(db[k]),
  });

  load();
  return {
    add,
    update,
    remove,
    readData,
    get: (id) => db.items.find((i) => i.id === id) || null,
    items: () => db.items.slice(),
    seen: keyed('seen'),
    sent: keyed('sent'),
    notices: keyed('notices'),
    indexFile,
  };
}

module.exports = { createRelayStore };
