// deliveries.js — running list of files sent and received, with their
// confirmation status (the Deliveries panel). Kept in a daily file
// deliveries-YYYY-MM-DD.json in `dir`; today's file is loaded at startup.
//
//   const dl = createDeliveries({ dir, onChange, log });
//   const e = dl.add({ dir: 'tx', peer, name, size, path, status: 'sending' });
//   dl.update(e.id, { status: 'delivered', at: '17:31' });
//   dl.list()   // newest first
//
// The display text and colour of a status come from STATUS below, so every
// caller (and the panel) agrees on them. tone: ok = green, fail = red,
// warn = amber, pending = grey; the same colours as the display lines.

'use strict';

const fs = require('fs');
const path = require('path');

const STATUS = {
  // sent
  sending: () => ['Sending…', 'pending'],
  awaiting: () => ['Awaiting confirmation', 'pending'],
  delivered: (e) => [`✓ Delivered ${e.at || ''}`.trim(), 'ok'],
  rejected: (e) => [`✗ Rejected: ${e.reason}`, 'fail'],
  mismatch: () => ['✗ Checksum mismatch', 'fail'],
  noconfirm: () => ['? No confirmation', 'warn'],
  linklost: () => ['? No confirmation (link lost)', 'warn'],
  notcompleted: (e) => [`✗ Not completed: ${e.reason}`, 'fail'],
  sentvara: () => ['Sent (no confirmation on VARA FM)', 'pending'],
  // received
  receiving: () => ['Receiving…', 'pending'],
  saved: () => ['✓ Saved, confirmation sent', 'ok'],
  savedunconfirmed: () => ['✓ Saved, confirmation NOT sent (link down)', 'warn'],
  nacked: (e) => [`✗ ${e.reason}, NACK sent`, 'fail'],
  failed: (e) => [`✗ ${e.reason}, NACK not sent`, 'fail'],
  incomplete: () => ['✗ Incomplete, discarded', 'fail'],
  savedbroadcast: () => ['Saved, broadcast ACK sent', 'ok'],
  savednokiss: () => ['Saved, ACK not sent (no KISS)', 'pending'],
  savedplain: () => ['Saved', 'ok'], // VARA FM: no ACK for non-JSON files
  // either
  unknown: () => ['? Unknown (app restarted)', 'warn'],
};
const PENDING = new Set(['sending', 'awaiting', 'receiving']);

function localDay(ts) {
  const d = new Date(ts);
  const p2 = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
}

function createDeliveries({ dir, onChange = () => {}, log = () => {} }) {
  let entries = []; // oldest first
  let seq = 0;
  const fileFor = (day) => path.join(dir, `deliveries-${day}.json`);

  function applyStatus(e) {
    const make = STATUS[e.status] || STATUS.unknown;
    [e.text, e.tone] = make(e);
  }

  function save(day) {
    const file = fileFor(day);
    try {
      const tmp = `${file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(entries.filter((e) => e.day === day), null, 1));
      fs.renameSync(tmp, file);
    } catch (err) {
      log(`deliveries: could not write ${file}: ${err.message}`);
    }
  }

  function load() {
    const day = localDay(Date.now());
    const file = fileFor(day);
    try {
      const list = JSON.parse(fs.readFileSync(file, 'utf8'));
      entries = (Array.isArray(list) ? list : []).filter((e) => e && typeof e.id === 'string' && e.day === day);
    } catch (err) {
      if (err.code !== 'ENOENT') log(`deliveries: could not read ${file}: ${err.message}`);
      entries = [];
    }
    // Anything still in flight when the app closed has an unknown outcome.
    let changed = 0;
    for (const e of entries) {
      if (PENDING.has(e.status)) { e.status = 'unknown'; applyStatus(e); changed++; }
    }
    if (changed) save(day);
    log(`deliveries: ${entries.length} entr${entries.length === 1 ? 'y' : 'ies'} loaded from ${file}`
      + `${changed ? ` (${changed} marked "unknown": in flight when the app closed)` : ''}`);
  }

  // fields: { dir: 'tx'|'rx', peer, name, size, path?, status, reason?, at? }
  function add(fields) {
    const ts = Date.now();
    const e = { id: `${ts.toString(36)}-${++seq}`, ts, day: localDay(ts), ...fields };
    applyStatus(e);
    // A new day starts a new file and list; entries still in flight stay until they finish.
    entries = entries.filter((x) => x.day === e.day || PENDING.has(x.status));
    entries.push(e);
    save(e.day);
    onChange(e);
    return e;
  }

  function update(id, patch) {
    const e = id && entries.find((x) => x.id === id);
    if (!e) return null;
    Object.assign(e, patch);
    applyStatus(e);
    save(e.day);
    onChange(e);
    return e;
  }

  const get = (id) => entries.find((x) => x.id === id) || null;
  const list = () => entries.slice().reverse();

  load();
  return { add, update, get, list };
}

module.exports = { createDeliveries, STATUS };
