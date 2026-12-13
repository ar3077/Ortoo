// deliveries.js — running list of files sent and received, with their
// confirmation status (the Deliveries panel). Kept in a daily file
// deliveries-YYYY-MM-DD.json in `dir`; today's file is loaded at startup.
//
//   const dl = createDeliveries({ dir, onChange, log });
//   const e = dl.add({ dir: 'tx', peer, name, size, path, status: 'sending' });
//   dl.update(e.id, { status: 'delivered', at: '17:31' });
//   dl.list()   // newest first
//
// dir: 'tx' sent, 'rx' received, 'relay' passed on for other stations
// (store-and-forward, see server.js). Relayed and queued entries carry hop
// (the station it goes to next), nextAt (next retry, ms), via (relays).
// parked: true while a Cancelled / Stopped by entry waits in the queue for
// Retry now (server.js parkTxFile); any later status change clears it.
//
// The display text and colour of a status come from STATUS below, so every
// caller (and the panel) agrees on them; some also give a tooltip (tip). tone: ok = green, fail = red,
// warn = amber, pending = grey; the same colours as the display lines.

'use strict';

const fs = require('fs');
const path = require('path');

const clock = (ts) => { const d = new Date(ts); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
// " · next try at 15:12 (in 5 min)"; the panel refreshes the minutes (public/app.js).
const inMin = (at) => `in ${Math.max(1, Math.ceil((at - Date.now()) / 60000))} min`;
const nextTry = (e) => (e.nextAt && e.nextAt > Date.now() + 5000 ? ` · next try at ${clock(e.nextAt)} (${inMin(e.nextAt)})` : '');
const viaText = (e) => (Array.isArray(e.via) && e.via.length ? ` via ${e.via.join(', ')}` : '');
// A due item held while our modem (Digipeater) repeats for other stations (server.js relayHoldForRepeats).
const REPEAT_WAIT = 'Waiting: your station is repeating';
const noticeName = (e) => (e.notice === 'und' ? 'Undeliverable notice' : 'Receipt');
// A sent file the first relay has (handed / relaying): who has it, and what happens now. The
// countdown, Retry now and Cancel are at that relay, not here (relayrow).
const relayVias = (e) => (Array.isArray(e.via) && e.via.length ? e.via : e.hop ? [e.hop] : []);
function relayTip(e) {
  const [v1, v2] = relayVias(e);
  if (!v1) return undefined;
  const dest = e.dest || e.peer;
  return v2
    ? `${v1} now passes it to ${v2}, which delivers it to ${dest}. Each retries for up to 6 h and tells you if it can't. Retry now and Cancel are at ${v1}.`
    : `${v1} now delivers it to ${dest}. It retries for up to 6 h and tells you if it can't. Retry now and Cancel are at ${v1}.`;
}

const STATUS = {
  // sent
  queued: (e) => (e.held === 'repeating' ? [REPEAT_WAIT, 'pending'] : [`Queued for ${e.hop}${nextTry(e)}`, 'pending']),
  calling: (e) => [`Calling ${e.hop}…`, 'pending'],
  sending: () => ['Sending…', 'pending'],
  awaiting: () => ['Awaiting confirmation', 'pending'],
  delivered: (e) => [`✓ Delivered ${e.at || ''}`.trim(), 'ok'],
  rejected: (e) => [`✗ Rejected: ${e.reason}`, 'fail'],
  mismatch: () => ['✗ Checksum mismatch', 'fail'],
  noconfirm: () => ['? No confirmation', 'warn'],
  linklost: () => ['? No confirmation (link lost)', 'warn'],
  notcompleted: (e) => [`✗ Not completed: ${e.reason}`, 'fail'],
  sentvara: () => ['Sent (no confirmation on VARA FM)', 'pending'], // no longer written: older files' rows
  // sent through relays (store-and-forward)
  handed: (e) => [`Handed to ${e.hop} ✓`, 'pending', relayTip(e)],
  relaying: (e) => [relayVias(e).length ? `Relaying via ${relayVias(e).join(', ')}` : 'Relaying…', 'pending', relayTip(e)],
  rdelivered: (e) => [`✓ Delivered to ${e.dest || e.peer}${viaText(e)} ${e.at || ''}`.trim(), 'ok'],
  undeliverable: (e) => [`✗ Undeliverable: ${e.reason}`, 'fail'],
  noreceipt: () => ['? No receipt yet', 'warn'],
  cancelled: () => ['✗ Cancelled', 'fail'],
  // VardeFM: the receiving station stopped the transfer (server.js parkTxFile)
  stopped: (e) => [`Stopped by ${e.by}`, 'warn'],
  // relayed for other stations (dir 'relay')
  rqueued: (e) => (e.held === 'repeating' ? [REPEAT_WAIT, 'pending']
    : [e.notice ? `${noticeName(e)} queued for ${e.hop}${nextTry(e)}` : `Queued for ${e.hop}${nextTry(e)}`, 'pending']),
  rcalling: (e) => [`Calling ${e.hop}…`, 'pending'],
  rsending: (e) => [e.notice ? `Passing ${noticeName(e).toLowerCase()} to ${e.hop}…` : `Forwarding to ${e.hop}…`, 'pending'],
  rforwarded: (e) => [`✓ Forwarded to ${e.hop} ${e.at || ''}`.trim(), 'ok'],
  rpassed: (e) => (e.notice === 'und'
    ? [`✗ Undeliverable (${e.reason}), notice passed to ${e.hop}`, 'fail']
    : [`✓ Delivered to ${e.to}, receipt passed to ${e.hop} ${e.at || ''}`.trim(), 'ok']),
  rfailed: (e) => [`✗ Undeliverable: ${e.reason}`, 'fail'],
  rcancelled: () => ['✗ Cancelled', 'fail'],
  duplicate: () => ['Duplicate, acknowledged (already handled)', 'pending'],
  // received
  receiving: () => ['Receiving…', 'pending'],
  saved: () => ['✓ Saved, confirmation sent', 'ok'],
  savedunconfirmed: () => ['✓ Saved, confirmation NOT sent (link down)', 'warn'],
  nacked: (e) => [`✗ ${e.reason}, NACK sent`, 'fail'],
  failed: (e) => [`✗ ${e.reason}, NACK not sent`, 'fail'],
  incomplete: () => ['✗ Incomplete, discarded', 'fail'],
  stoppedbyyou: () => ['Stopped by you', 'warn'], // cut by our file Stop / Force disconnect (server.js rxStoppedByUs)
  // VARA FM's, no longer written: older files' rows still read correctly
  savedbroadcast: () => ['Saved, broadcast ACK sent', 'ok'],
  savednokiss: () => ['Saved, ACK not sent (no KISS)', 'pending'],
  savedplain: () => ['Saved', 'ok'], // VARA FM: no ACK for non-JSON files
  // either
  unknown: () => ['? Unknown (app restarted)', 'warn'],
};
// In flight in this process: "unknown" after a restart (queued traffic is
// then put back to its queued state by server.js from relay-queue.json).
const PENDING = new Set(['sending', 'awaiting', 'receiving', 'calling', 'rcalling', 'rsending']);
// Not finished yet: kept in the list when a new day starts.
const LIVE = new Set([...PENDING, 'queued', 'rqueued', 'handed', 'relaying']);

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
    const [text, tone, tip] = make(e);
    Object.assign(e, { text, tone });
    if (tip) e.tip = tip; else delete e.tip;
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
  // opts.ts: the row's own time when it is older than the row (a queued item
  // whose row is made at startup); it still goes in today's list.
  function add(fields, opts = {}) {
    const now = Date.now();
    const ts = opts.ts || now;
    const e = { id: `${now.toString(36)}-${++seq}`, ts, day: localDay(now), ...fields };
    applyStatus(e);
    // A new day starts a new file and list; entries still in flight stay until they finish.
    entries = entries.filter((x) => x.day === e.day || LIVE.has(x.status) || x.parked);
    entries.push(e);
    save(e.day);
    onChange(e);
    return e;
  }

  function update(id, patch) {
    const e = id && entries.find((x) => x.id === id);
    if (!e) return null;
    if (patch.status !== undefined && !('parked' in patch)) delete e.parked; // no longer waiting for Retry now
    if (patch.status !== undefined && !('held' in patch)) delete e.held; // no longer held while our modem repeats
    Object.assign(e, patch);
    if (!e.parked) delete e.parked;
    if (!e.held) delete e.held;
    applyStatus(e);
    save(e.day);
    onChange(e);
    return e;
  }

  const get = (id) => (id && entries.find((x) => x.id === id)) || null;
  const list = () => entries.slice().reverse();

  load();
  return { add, update, get, list };
}

module.exports = { createDeliveries, STATUS };
