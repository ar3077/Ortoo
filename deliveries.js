// deliveries.js — running list of files sent and received, with their
// confirmation status (the Deliveries panel). Kept in a daily file
// deliveries-YYYY-MM-DD.json in `dir`; today's file is loaded at startup.
//
//   const dl = createDeliveries({ dir, onChange, log });
//   const e = dl.add({ dir: 'tx', peer, name, size, path, status: 'sending' });
//   dl.update(e.id, { status: 'delivered', at: '17:31' });
//   dl.list()   // newest first
//   dl.search({ q, station, dir, days, forms })   // (p018 round 3) every day: { items, total, older, stations }
//   dl.find(id) // a row of today's list or of an older day's file, or null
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

// ------------------------------------------------------------ search --
// (p018 round 3, P6) The Deliveries search, over today's list (in memory) and the older day files.
//   q        words in any order; each must match somewhere in the row: the file name, the stations
//            (peer, to, dest, hop, via), the status text, and the form's names from forms.json
//            (name, token, "form") when its token is a word of the file name.
//            A word with letters and digits is a call sign (or a form token such as ICS213): it
//            matches a word there by its start ("n3lo" N3LO-5; "n3lo-5" not N3LO-7), never inside a
//            word and never misspelled. Any other word: anywhere, with case and separators
//            ignored ("ics 213" in ICS213); and, from 4 letters, a word there up to 1 letter off
//            (4-7 letters) or 2 (8 or more): "havebed" HAvBED. Never misspelled with a digit.
//   station  exact (peer, to or dest); dir: both | rx | tx (rx: received, tx: sent; relayed rows
//            only under both); days: today | 7 (today and the 6 before) | all.
// Answer: the rows found, newest first (at most SEARCH_MAX: total says how many), older: how many
// the days choice hides, stations: the stations with a file in the days chosen (fix2; whatever the
// words, station and direction), sorted, for the station picker.
const SEARCH_MAX = 500;
const SEARCH_DAYS_MAX = 400; // day files read, newest first
const DAY_FILE_RE = /^deliveries-(\d{4}-\d{2}-\d{2})\.json$/;
const lower = (s) => String(s ?? '').toLowerCase();
const squash = (s) => lower(s).normalize('NFKD').replace(/[^\p{L}\p{N}]+/gu, '');
const tokens = (s) => lower(s).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
// a call sign keeps its SSID ("n3lo-5"); the pieces of a hyphenated word count too ("notes2" in
// net-notes2.txt) (review)
const callTokens = (s) => {
  const t = lower(s).split(/[^\p{L}\p{N}-]+/u).filter(Boolean);
  return [...t, ...t.filter((x) => x.includes('-')).flatMap((x) => x.split('-')).filter(Boolean)];
};
const CALLISH = /^(?=.*\p{L})(?=.*\p{N})[\p{L}\p{N}]+(?:-[\p{L}\p{N}]+)*$/u;
function editDistance(a, b, max) {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let best = i;
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (cur[j] < best) best = cur[j];
    }
    if (best > max) return max + 1;
    prev = cur;
  }
  return prev[b.length];
}
const stationsOf = (e) => [e.peer, e.to, e.dest].filter((c) => typeof c === 'string' && c).map((c) => c.toUpperCase());
// What a row is searched in (lazily, once per row and search).
function haystack(e, forms) {
  const nameWords = new Set(tokens(e.name));
  const aliases = (forms || []).filter((f) => f && f.token && nameWords.has(lower(f.token))).flatMap((f) => [f.name, f.token, f.form]);
  const fields = [e.name, e.peer, e.to, e.dest, e.hop, ...(Array.isArray(e.via) ? e.via : []), e.text, ...aliases].filter((x) => typeof x === 'string' && x);
  return { squashed: fields.map(squash), words: fields.flatMap(tokens), calls: fields.flatMap(callTokens) };
}
function wordMatches(w, h) {
  if (CALLISH.test(w)) return h.calls.some((t) => t.startsWith(w));
  const s = squash(w);
  if (!s) return true;
  if (h.squashed.some((f) => f.includes(s))) return true;
  if (s.length < 4 || /\p{N}/u.test(s)) return false;
  const max = s.length <= 7 ? 1 : 2;
  return h.words.some((t) => editDistance(s, t, max) <= max);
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

  // An older day's file, kept while it is unchanged on disk; a row still in flight there (the app
  // was not running at that day's end) reads as "unknown", as at startup.
  const dayCache = new Map(); // day → { mtimeMs, rows }
  function readDay(day) {
    const file = fileFor(day);
    let st;
    try { st = fs.statSync(file); } catch { dayCache.delete(day); return []; }
    const c = dayCache.get(day);
    if (c && c.mtimeMs === st.mtimeMs) return c.rows;
    let rows = [];
    try {
      const l = JSON.parse(fs.readFileSync(file, 'utf8'));
      rows = (Array.isArray(l) ? l : []).filter((e) => e && typeof e.id === 'string' && typeof e.name === 'string').map((e) => {
        if (!PENDING.has(e.status)) return e;
        const u = { ...e, status: 'unknown' };
        applyStatus(u);
        return u;
      });
    } catch (err) {
      log(`deliveries: could not read ${file}: ${err.message}`);
    }
    dayCache.set(day, { mtimeMs: st.mtimeMs, rows });
    return rows;
  }
  // The days with a file, newest first, at most SEARCH_DAYS_MAX.
  function fileDays() {
    let names = [];
    try { names = fs.readdirSync(dir); } catch { return []; }
    return names.map((n) => (DAY_FILE_RE.exec(n) || [])[1]).filter(Boolean).sort().reverse().slice(0, SEARCH_DAYS_MAX);
  }

  // A row by id: today's list, else the file of the day its id was made (ids start with that time).
  function find(id) {
    if (typeof id !== 'string' || !id) return null;
    const mine = get(id);
    if (mine) return mine;
    const ts = parseInt(id.split('-')[0], 36);
    if (!Number.isFinite(ts) || ts <= 0) return null;
    return readDay(localDay(ts)).find((e) => e.id === id) || null;
  }

  function search({ q = '', station = '', dir: way = 'both', days = 'today', forms = [] } = {}) {
    const now = Date.now();
    const today = localDay(now);
    const from = days === 'all' ? '' : days === '7' ? localDay(now - 6 * 86400000) : today;
    const seen = new Set();
    const rows = [];
    for (const e of entries) { seen.add(e.id); rows.push(e); }
    for (const day of fileDays()) {
      if (day === today) continue; // today's list is in memory
      for (const e of readDay(day)) if (!seen.has(e.id)) { seen.add(e.id); rows.push(e); }
    }
    const want = lower(q).split(/\s+/).filter(Boolean);
    const st = String(station || '').trim().toUpperCase();
    const stations = new Set();
    const found = [];
    let older = 0;
    const inDays = (e) => !from || String(e.day || localDay(e.ts)) >= from;
    for (const e of rows) {
      if (inDays(e)) stationsOf(e).forEach((c) => stations.add(c));
      if (st && !stationsOf(e).includes(st)) continue;
      if (way === 'rx' && e.dir !== 'rx') continue;
      if (way === 'tx' && e.dir !== 'tx') continue;
      if (want.length) {
        const h = haystack(e, forms);
        if (!want.every((w) => wordMatches(w, h))) continue;
      }
      if (!inDays(e)) { older++; continue; }
      found.push(e);
    }
    found.sort((a, b) => b.ts - a.ts);
    return { items: found.slice(0, SEARCH_MAX), total: found.length, older, stations: [...stations].sort() };
  }

  load();
  return { add, update, get, list, find, search };
}

module.exports = { createDeliveries, STATUS };
