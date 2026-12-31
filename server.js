// Ortoo server — bridges the VardeFM modem (TCP command + data ports, and
// the KISS port of its unproto-kiss build)
// to a browser UI over HTTP + Server-Sent Events. No external dependencies.
//
// Run:  node server.js   → http://localhost:3000
// ORTOO_SETTINGS: the settings file; every data file goes in its folder (an
// installed Ortoo: %LOCALAPPDATA%\Ortoo). ORTOO_DOCUMENTS: Windows' Documents
// folder, for the default received-files folder. Stop with Ctrl+C.

'use strict';

const http = require('http');
const net = require('net');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFile, spawn } = require('child_process');
const zlib = require('zlib');
const crypto = require('crypto');
const util = require('util');
const { createDeliveries } = require('./deliveries');
const { createRelayStore } = require('./relay-store');
const { createConsoleWriter } = require('./console-writer');
// The one S/N rule (band, word, bars) and formatter (snrText) the page shows: fmtDb
// below is snrText; Ping's result line (pingResult) uses both.
const { snrBand, snrText } = require('./public/snr-band.js');
const { StringDecoder } = require('string_decoder');

// console.log / warn / error from here on go through a worker thread: a console
// in Select mode (a click in a conhost window) or a parent that doesn't read
// the pipe only holds up that thread, not the server (console-writer.js).
const consoleOut = createConsoleWriter();
// Every exit (registered first, so it covers start-up too): the log files are
// closed and the console gets what is waiting, at most CONSOLE_EXIT_WAIT_MS.
// If it is still blocked then (Select mode, a pipe nobody reads), the writer
// thread is stuck in a write and Node's exit would wait for that thread
// forever: the process ends itself instead (TerminateProcess; exit code 1 on
// Windows, also after a normal shutdown).
const CONSOLE_EXIT_WAIT_MS = 1000;
process.on('exit', () => {
  try { closeLogFiles(); } catch { /* exit before the log files exist */ }
  if (!consoleOut.flushSync(CONSOLE_EXIT_WAIT_MS)) process.kill(process.pid, 'SIGKILL');
});

// ---------------------------------------------------------------- settings --

// The app's display name and version come from package.json (productName is
// the ONE place the name is defined).
const PKG = (() => { try { return require('./package.json'); } catch { return {}; } })();
const APP_NAME = PKG.productName || PKG.name || 'app';
const APP_VERSION = PKG.version || '?';

const SETTINGS_PATH = process.env.ORTOO_SETTINGS || path.join(__dirname, 'settings.json');

// The data folder (settings, debug log, Deliveries, relay queue) may not exist yet, e.g. an
// installer's %LOCALAPPDATA%\Ortoo before the first start: created here, before anything is
// written to it.
try { fs.mkdirSync(path.dirname(SETTINGS_PATH), { recursive: true }); } catch (err) {
  console.warn(`[settings] could not create ${path.dirname(SETTINGS_PATH)}: ${err.message}`);
}

// A new install's folder for received files (and Sent\, Logs\):
// Documents\Ortoo\Received. ORTOO_DOCUMENTS is Windows' Documents folder as
// the launcher finds it, wherever it has been moved (OneDrive); without it,
// Documents under the user profile.
function defaultDownloadDir() {
  return path.join(process.env.ORTOO_DOCUMENTS || path.join(os.homedir(), 'Documents'), 'Ortoo', 'Received');
}

const DEFAULT_SETTINGS = {
  callsign: 'N0CALL',
  varaHost: '127.0.0.1',
  varaCmdPort: 8300,
  varaDataPort: 8301,
  httpPort: 3000,
  listen: true,
  modem: 'auto',          // always auto: the VERSION reply decides (VardeFM only)
  kissHost: '127.0.0.1',
  kissPort: 8100,
  saveLog: true,
  autoDisconnectAfterFile: false,
  downloadDir: defaultDownloadDir(),
  // Message display (Settings → Font Size / Colour). These and showDeliveries
  // are taken from settings.default.json (below); the values here are only
  // used if that file is missing or unreadable.
  fontSize: 16,
  colorTheme: 'dark-blue', // (p018 fix2) new installs: the old blue scheme again; a saved one (Ortoo too) is kept
  customBg: '#000000',
  customText: '#ffffff',
  // Connect dialog → Recent: last successful outgoing connects, newest first
  recentPaths: [],        // [{ target, vias: [] }]
  // Send File → Recent: delivered Send Files (VardeFM), newest first. vias are
  // the store-and-forward relays it went through, not digipeaters (recentPaths).
  recentSendTo: [],       // [{ to, vias: [] }]
  // Broadcast dialog → Via 1 / Via 2 (also the digipeater path for CQ)
  broadcastVias: [],      // up to 2 callsigns
  // Stations known to run Ortoo (they sent us an in-session \x01 control
  // message), newest first; only these get Ortoo's S/N exchange. See "S/N reports".
  ortooPeers: [],
  // Deliveries panel (p018 look: shown or hidden by the toolbar's Deliveries), and its
  // width in % of the window. null = not set yet: the client sets 30 (or converts the
  // pixel width deliveriesWidth that older versions saved, if 30% or more).
  showDeliveries: true,
  deliveriesWidthPct: null,
  // (p018 round 2) The Comms monitor (under the chat; the top bar's toggle), and the heights of it
  // and On frequency, % of the window's. null = the page's default (25 / 22).
  showMonitor: false,
  onFreqHeightPct: null,
  monitorHeightPct: null,
  // Store-and-forward: accept files addressed onward to other stations (a FWD
  // envelope naming us as the next relay) and deliver them later. Default
  // from settings.default.json.
  relayFiles: true,
  // VardeFM: repeat CQs and unconnected broadcasts whose next unused Via is
  // this station (digipeating, see "Relay broadcasts"). Default from
  // settings.default.json.
  relayBroadcasts: true,
  // Last modem that answered VERSION ('VardeFM'). Nothing reads it now that
  // VardeFM is the only modem (connection errors always name it).
  lastModem: null,
};

// One source of truth for the default look (and relaying): settings.default.json
// (what new installs start with). deliveriesWidthPct is not taken from it:
// null here is what lets the client convert an older pixel width once.
const DEFAULT_LOOK_KEYS = { fontSize: 'number', colorTheme: 'string', customBg: 'string', customText: 'string', showDeliveries: 'boolean', relayFiles: 'boolean', relayBroadcasts: 'boolean' };
try {
  const file = JSON.parse(fs.readFileSync(path.join(__dirname, 'settings.default.json'), 'utf8'));
  for (const [k, type] of Object.entries(DEFAULT_LOOK_KEYS)) {
    if (typeof file[k] === type) DEFAULT_SETTINGS[k] = file[k];
  }
} catch (err) {
  console.warn(`[settings] could not read settings.default.json (${err.message}); using built-in display defaults`);
}

// The modem is always detected from its VERSION reply at connect: VardeFM is the
// only one Ortoo works with (finishDetection; anything else is refused). An
// older settings.json's Modem choice ('VARA FM' / 'VardeFM') reads 'auto'.
const MODEM_CHOICES = ['auto'];
// What VardeFM's host interface supports, sent to the page as state.modem.caps.
// The fixed flags keep the values they had while VARA FM was also supported:
// listenCq / cqframe / via false (VardeFM answers WRONG to LISTEN CQ and has no
// CQFRAME; files are relayed store-and-forward), ackInSession / snr /
// gentleStop / levelsProbe true. The ones that vary:
// nativeVia: the Connect dialog's CONNECT … VIA works: from 0.3.2
// (finishDetection(), from the VERSION reply), whose middle stations run
// `vardefm modem --digi`. Unproto is never digipeated.
// kiss: 'probe' = try to connect quietly (stock VardeFM has no KISS port; the
// unproto-kiss fork has one); CQ / unconnected Broadcast only while it answers.
// levels: the answer to the LEVELS OFF probe after detection (receive level
// reports, VardeFM fork 0.3.2-ortoo.2), OK = true (see "Receive level").
// links: the answer to LINKS ON after detection: OK = true, the Comms Monitor's
// calls between other stations (see "Calls (LINK lines)").
const MODEM_CAPS = {
  VardeFM: { kiss: 'probe', listenCq: false, cqframe: false, via: false, nativeVia: false, ackInSession: true, snr: true, gentleStop: true, levelsProbe: true, levels: false, links: false },
};
// First VardeFM with CONNECT … VIA. Only x.y.z is compared, as numbers: semver
// would sort "0.3.2-ortoo.1" below 0.3.2, and the fork has all of 0.3.2.
const VARDEFM_NATIVE_VIA = [0, 3, 2];
function versionAtLeast(v, min) {
  for (let i = 0; i < 3; i++) if (v[i] !== min[i]) return v[i] > min[i];
  return true;
}
// In-session confirmation (VardeFM): how long a sender waits for the
// receiver's \x01ACK/\x01NACK after the file has left the modem buffer.
const CONFIRM_TIMEOUT_MS = 30000;
// Must match FONT_SIZES / THEMES in public/app.js.
const FONT_SIZES = [10, 11, 12, 14, 16, 18, 20];
const COLOR_THEMES = ['ortoo', 'black', 'white', 'dark-green', 'dark-blue', 'solarized-dark', 'monokai', 'dracula', 'nord', 'gruvbox-dark', 'custom'];
const HEX_COLOR_RE = /^#[0-9a-f]{6}$/i;
const DISPLAY_KEYS = ['fontSize', 'colorTheme', 'customBg', 'customText'];
// Defined here (not with the HTTP routes) because loadSettings() uses it at startup.
const CALLSIGN_RE =/^[A-Z0-9]{3,7}(-\d{1,2})?$/i;
// Call signs we store or send are CAPS (upperCall). Call signs other stations
// send us are left as they came; where we match one against ours or a stored
// one, sameCall compares them regardless of case.
const upperCall = (c) => String(c ?? '').trim().toUpperCase();
const sameCall = (a, b) => !!a && !!b && upperCall(a) === upperCall(b);
const sameVias = (a, b) => a.length === b.length && a.every((v, i) => sameCall(v, b[i]));
// First entry wins (the lists are newest first).
const dedupe = (list, same) => list.filter((x, i) => list.findIndex((y) => same(x, y)) === i);
// Settings saved without touching the modem (no MYCALL/LISTEN resend, no "Settings saved" line).
const QUIET_KEYS = [...DISPLAY_KEYS, 'broadcastVias', 'showDeliveries', 'deliveriesWidthPct', 'deliveriesHeightPct', 'showMonitor', 'onFreqHeightPct', 'monitorHeightPct', 'relayFiles', 'relayBroadcasts', 'openIn', 'stillRunningBox', 'showOnFreq'];
const DELIVERIES_WIDTH_PCT = { min: 15, max: 70 };
// (p018 step 3) Deliveries under the chat (a narrow window): its height, % of the window's; missing = 30.
const DELIVERIES_HEIGHT_PCT = { min: 15, max: 70 }; // app.js DL_PCT keeps the page inside both
// (p018 round 2) On frequency's and the Comms monitor's heights, % of the window's (app.js PANEL_PCT).
// (fix2) up to 90: a drag may leave the chat 2 lines (60 before)
const PANEL_HEIGHT_PCT = { min: 5, max: 90 };
const MAX_BROADCAST_VIAS = 2;

// ------------------------------------------------------- data-link framing --
//
// VARA Chat's data-port format (captured from VARA Chat in the debug log):
//
//   text:  <count> <text>                     e.g. "4 test"   (<count> = characters)
//   file:  <length>#<raw DEFLATE payload>     e.g. "34#…34 bytes…"
//          payload inflates to  <filename>#<file bytes>
//
// No line endings, no other headers. A broadcast is ordinary text messages,
// one per line of the Broadcast dialog, with nothing in between.

const PAGE_SIZE = 500;
const MAX_SEND_FILE = 1024 * 1024;        // 1 MB — the radio link is slow; bigger files take many minutes
const MAX_RECV_FILE = 10 * 1024 * 1024;   // refuse absurd incoming lengths
const MAX_BROADCAST = 20000;
const FILE_PREFIX_RE = /^(\d{1,9})#/;

function loadSettings() {
  try {
    // A BOM (Windows PowerShell 5.1's "Set-Content -Encoding utf8") would break JSON.parse.
    const raw = JSON.parse(fs.readFileSync(SETTINGS_PATH, 'utf8').replace(/^\uFEFF/, ''));
    const s = { ...DEFAULT_SETTINGS, ...raw };
    // Call signs in CAPS, whatever an older file (or a hand edit) has; lists
    // that then hold the same entry twice (k1abc / K1ABC) keep the first.
    s.callsign = typeof s.callsign === 'string' ? upperCall(s.callsign) : DEFAULT_SETTINGS.callsign;
    const vias = (v) => (Array.isArray(v) ? v.map(upperCall).filter(Boolean) : []);
    s.recentPaths = dedupe((Array.isArray(s.recentPaths) ? s.recentPaths : [])
      .filter((p) => p && typeof p.target === 'string' && upperCall(p.target))
      .map((p) => ({ target: upperCall(p.target), vias: vias(p.vias), ...(Object.hasOwn(MODEM_CAPS, p.modem) ? { modem: p.modem } : {}) })),
    (a, b) => a.target === b.target && sameVias(a.vias, b.vias));
    s.recentSendTo = dedupe((Array.isArray(s.recentSendTo) ? s.recentSendTo : [])
      .filter((p) => p && typeof p.to === 'string' && upperCall(p.to))
      .map((p) => ({ to: upperCall(p.to), vias: vias(p.vias) })),
    (a, b) => a.to === b.to && sameVias(a.vias, b.vias));
    s.broadcastVias = cleanVias(s.broadcastVias);
    s.ortooPeers = dedupe((Array.isArray(s.ortooPeers) ? s.ortooPeers : []).map(upperCall).filter((c) => CALLSIGN_RE.test(c)), sameCall);
    if (!MODEM_CHOICES.includes(s.modem)) s.modem = 'auto';
    if (!Object.hasOwn(MODEM_CAPS, s.lastModem)) s.lastModem = null;
    // A hand-edited empty / null folder: the default (the page can't save '').
    if (typeof s.downloadDir !== 'string' || !s.downloadDir.trim()) s.downloadDir = DEFAULT_SETTINGS.downloadDir;
    if (s.patPath !== undefined && typeof s.patPath !== 'string') delete s.patPath; // Winlink (Pat)'s pat.exe, set only once chosen
    delete s.varaMode; // old setting (status bar label); the modem's VERSION string replaces it
    return s;
  } catch (err) {
    if (err.code !== 'ENOENT') console.warn(`[settings] could not read ${SETTINGS_PATH}: ${err.message}`);
    // A second instance pointed at a settings file that isn't there would
    // otherwise quietly share the default download folder with the first.
    else if (process.env.ORTOO_SETTINGS) {
      console.warn(`[settings] ${SETTINGS_PATH} not found: using the built-in defaults `
        + `(received files go to ${DEFAULT_SETTINGS.downloadDir}); the file is created when settings are saved`);
    }
    return { ...DEFAULT_SETTINGS };
  }
}

// Broadcast Vias: uppercased, trimmed, valid callsigns only, no repeats, at most 2.
function cleanVias(list) {
  return dedupe((Array.isArray(list) ? list : [])
    .map(upperCall)
    .filter((v) => CALLSIGN_RE.test(v)), sameCall)
    .slice(0, MAX_BROADCAST_VIAS);
}

// Via 1 / Via 2 as the Broadcast and CQ dialogs send them: trimmed, in caps, an
// empty one dropped (Via 2 alone is then the only hop). A Via that is no
// callsign is refused, not quietly left out: { error } instead of { vias }.
function viasFromFields(via1, via2) {
  const vias = [via1, via2].map((v) => String(v || '').trim().toUpperCase()).filter(Boolean);
  const bad = vias.find((v) => !CALLSIGN_RE.test(v));
  return bad ? { error: `Via "${bad}" is not a valid callsign` } : { vias };
}

// The Vias an unconnected Broadcast or CQ was just sent with are the Broadcast
// Vias from now on (one path for both dialogs), saved here so they don't depend
// on the page's own save. Only after it went: a refused one saves nothing.
function keepBroadcastVias(vias) {
  if (JSON.stringify(vias) === JSON.stringify(settings.broadcastVias)) return;
  settings = { ...settings, broadcastVias: cleanVias(vias) };
  try { saveSettings(settings); } catch (err) { debug(`Broadcast Vias not saved: ${err.message}`); }
  broadcast('settings', settings);
}

function saveSettings(s) {
  fs.writeFileSync(SETTINGS_PATH, JSON.stringify(s, null, 2) + '\n');
}

let settings = loadSettings();
const HTTP_PORT = Number(process.env.PORT) || Number(settings.httpPort) || 3000;

// ------------------------------------------------------------------- state --

const state = {
  vara: 'offline',        // offline | connecting | online
  mycall: settings.callsign,
  session: 'idle',        // idle | connecting | connected | disconnecting
  peer: null,
  route: [],              // digipeaters of the current session, from us ([] = direct); cleared when idle
  ptt: false,
  busy: false,
  buffer: 0,
  transfer: null,         // { direction: 'tx'|'rx', name, size, done, deliveryId }
  transfers: [],          // every file in flight, both ways: [{ deliveryId, direction, name, size, done }] (transfersNow)
  closing: null,          // how the link is closing: null | { mode, by, since, timedOut, deliveryId, why } (closingNow)
  varaError: null,        // plain-language reason the modem link is down
  kiss: 'offline',        // modem KISS port (unconnected broadcasts): offline | connecting | online
  modem: null,            // { name, label, how: detected|manual|assumed, caps } once the link is up
  relayQueue: 0,          // store-and-forward items waiting to go out (ours and relayed)
  snr: null,              // during a session: { rx, tx, txAt } in dB (null = unknown), see "S/N reports"
  digi: null,             // the running modem's digipeater call(s) (run.json), or null: see refreshDigi
  pttStuck: null,         // PTT ON with no PTT OFF past the longest burst: { since, ms, text }, or null: see "Stuck TX"
  modemAudio: null,       // the running modem's log has an audio stream error: { which, at, text }, or null: see "Stuck TX"
  levelTest: null,        // our level test bursts while they run: { seconds, total, sent, startedAt, endsAt }: see "Level test bursts"
  digiActive: null,       // the running modem (Digipeater) repeating for others now: { since, lastAt, count }, or null: see "Digipeater repeats"
  ping: null,             // our ping while it runs: { target, vias, phase: 'calling'|'measuring'|'closing', startedAt (ms) }: see "Ping"
  cancelPending: null,    // Cancel call waiting for the answer window: { target, vias, since, until, extended }: see "Pending cancel"
  update: null,           // the last update check, or the one running: { phase, by, at, current, latest, error }: see "Update check"
  // (modem off) the modem turned off from the page (settings.json modemOff kept over a restart): { phase:
  // 'stopping' | 'off' | 'starting', since, note }, else null. While set, NO connection to the modem's ports.
  modemOff: settings.modemOff === true ? { phase: 'off', since: Date.now(), note: '' } : null,
  formsUpdate: null,      // (0.1.10 B) newer forms offered: { set, date, newForms, gone, phase, error, block }: see "Forms update"
  rxLevel: null,          // (recording level) the question in the page: { id, dir, device, level, target, muted, text, hint, setLabel, keepLabel }: see "Recording level"
};
// The running level test (server side: its timers and the tab that started it); see "Level test bursts".
let levelTest = null;
// Digipeater repeats (see there): up here, as refreshDigi() runs at load.
let digiRun = null;     // { since, lastAt, lastEnd, count, timer }
const digiPttOns = [];  // PTT ONs while state.digi, waiting for their tx/rpt line
const digiBurstAts = []; // tx/rpt lines read before their PTT ON came (the same tick), waiting for it
let lastKissTxAt = 0;
const digiHeld = new Set(); // relay queue items held while repeating (their debug line said)

// Capabilities of the connected modem (before detection: VardeFM's).
function modemCaps() {
  if (state.modem) return state.modem.caps;
  return MODEM_CAPS.VardeFM;
}
function modemName() {
  return state.modem ? state.modem.name : 'this modem';
}
// KISS (VardeFM's unproto-kiss fork; stock VardeFM has none): CQ and
// unconnected Broadcast only while its port answers (kissReady()).
const kissUsable = () => kissReady();
const kissAddr = () => `${settings.kissHost === 'localhost' ? '127.0.0.1' : settings.kissHost}:${settings.kissPort}`;
// Shown when CQ / Broadcast are refused because there is no KISS port.
const noKissText = () => `Not available on ${modemName()} (no KISS port answering at ${kissAddr()})`;
// The modem that error messages talk about while the link is down.
function expectedModem() {
  return 'VardeFM'; // the only modem Ortoo works with
}

const MAX_LOG = 500;
const log = []; // { id, ts, kind: 'rx'|'tx'|'sys', text, peer? }
let logId = 0;

const clients = new Set(); // SSE responses

function broadcast(event, data) {
  const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of clients) res.write(payload);
}

// The update line (0.1.3 item 1, see "Update check"). Here, above setState: setState writes a held
// line (flushUpdateLine), and runs while this file still loads (the startup relay queue loop), so
// all it reads must exist by then (r0113: a ReferenceError at startup otherwise).
let updateAnnounced = '';      // the version the last line named ('' none yet): one line per newer version
let updateLinePending = null;  // that line, found while not idle: { version, text }, written once idle
// Nothing going on the air or on a link: the update line may be written (called only with a line held).
const updateLineIdle = () => state.session === 'idle' && !state.transfers.length && !pingJob && !levelTest && !state.levelTest;

function setState(patch) {
  // The row of the file shown in the progress line (a file's own Stop names it).
  if (patch.transfer && patch.transfer.deliveryId === undefined) {
    const f = patch.transfer.direction === 'tx' ? txFile : rxFile;
    patch.transfer = { ...patch.transfer, deliveryId: (f && f.deliveryId) || null };
  }
  if (patch.session === 'disconnecting' && state.session !== 'disconnecting') closingDisconnecting();
  else if (patch.session && patch.session !== 'disconnecting') closingDisconnectingEnded(patch.session);
  const sessionEnded = patch.session === 'idle' && state.session !== 'idle';
  const sessionStarted = !!patch.session && patch.session !== 'idle' && state.session === 'idle';
  Object.assign(state, patch);
  // A level test stops when the modem, its KISS port or a link takes the channel.
  if (levelTest && !('levelTest' in patch)) levelTestWatch();
  // Held broadcast repeats: held through a session, then wait for the channel to be quiet after it.
  if (sessionStarted) uiRelaySessionStarted();
  if (sessionEnded) uiRelaySessionEnded();
  if (patch.session === 'idle' && !('route' in patch)) state.route = []; // a session's path ends with it
  state.transfers = transfersNow();
  state.closing = closingNow();
  // (0.1.10 B) why the forms install can't run now, kept current (null at load: no TDZ here)
  if (state.formsUpdate) { const block = formsInstallBlock(); if (state.formsUpdate.block !== block) state.formsUpdate = { ...state.formsUpdate, block }; }
  if (state.formsUpdate && state.formsUpdate.block) formsBlockRecheck(); // a hold may end with no setState
  broadcast('state', state);
  flushUpdateLine(); // an update line held while something went on (0.1.3 item 1)
}

function addLog(kind, text, extra = {}, { file = true } = {}) {
  const entry = { id: ++logId, ts: Date.now(), kind, text, ...extra };
  log.push(entry);
  if (log.length > MAX_LOG) log.shift();
  broadcast('log', entry);
  if (file) writeLogFile(entry); // else the caller writes it once it is final
  return entry;
}

// A line already shown, changed in place (its id stays): the page re-renders it.
function updateLog(entry, patch) {
  Object.assign(entry, patch);
  broadcast('logupdate', entry);
}

// "Save Log File": append each entry to <downloadDir>\Logs\<productName>-YYYY-MM-DD.log
let logFileWarned = false;
function writeLogFile(entry) {
  if (!settings.saveLog) return;
  const d = new Date(entry.ts);
  const p2 = (n) => String(n).padStart(2, '0');
  const day = `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
  const time = `${p2(d.getHours())}:${p2(d.getMinutes())}:${p2(d.getSeconds())}`;
  const who = entry.kind === 'sys' ? '***'
    : entry.kind === 'tx' ? `TX ${settings.callsign}${entry.via === 'cqframe' ? ' (CQFRAME)' : ''}:`
    : `RX ${entry.via === 'cqframe' ? 'CQFRAME' : entry.peer || 'peer'}:`;
  const text = String(entry.text).replace(/\n/g, '\r\n                    ');
  appendLogLine(day, `[${day} ${time}] ${who} ${text}`);
}

// A log file kept open (opening and closing it for every line cost ~100 times
// more): written synchronously, so each line is with Windows before the call
// returns (nothing to flush at a crash) and the order is the call order.
// Reopened when the path changes (a new day, another Download folder) and when
// the file has gone: Windows lets a file held open be deleted, and what is
// written to it afterwards is lost, so every write checks it is still there
// (a stat: still far cheaper than an open and close). Throws on failure, the
// file closed (the next write opens it again).
function heldFile() { return { file: null, fd: null }; }
function heldClose(h) {
  if (h.fd !== null) { try { fs.closeSync(h.fd); } catch { /* already gone */ } }
  h.fd = null;
}
function heldWrite(h, file, text, { mkdir = false } = {}) {
  if (h.fd !== null && (h.file !== file || !fs.existsSync(file))) heldClose(h);
  try {
    if (h.fd === null) {
      if (mkdir) fs.mkdirSync(path.dirname(file), { recursive: true });
      h.fd = fs.openSync(file, 'a');
      h.file = file;
    }
    fs.writeSync(h.fd, text);
  } catch (err) {
    heldClose(h);
    throw err;
  }
}
function closeLogFiles() { heldClose(chatLogFile); heldClose(debugFile); }

// Appends one line to that day's log file. A failure is reported once (console
// and the on-screen log) until a write succeeds again; it never throws.
let logWarningInProgress = false;
const chatLogFile = heldFile();
function appendLogLine(day, line) {
  if (logWarningInProgress) return; // the warning's own addLog(): don't retry the write
  try {
    heldWrite(chatLogFile, path.join(settings.downloadDir, 'Logs', `${APP_NAME}-${day}.log`), `${line}\r\n`, { mkdir: true });
    logFileWarned = false;
  } catch (err) {
    if (!logFileWarned) {
      logFileWarned = true;
      console.warn(`[log] could not write log file: ${err.message}`);
      logWarningInProgress = true;
      try {
        addLog('sys', `Could not write the log file in ${path.join(String(settings.downloadDir), 'Logs')} (${err.code || err.message}). `
          + `${APP_NAME} keeps running; check the folder in Settings → Chat Setup.`);
      } catch { /* never let logging break the app */ } finally {
        logWarningInProgress = false;
      }
    }
  }
}

// "=== Ortoo 0.1.0 started 2026-11-07 17:30, callsign N3LO ===", written
// at startup and whenever Save log file is switched on.
function writeLogHeader() {
  if (!settings.saveLog) return;
  try {
    const d = new Date();
    const p2 = (n) => String(n).padStart(2, '0');
    const day = `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
    appendLogLine(day, `=== ${APP_NAME} ${APP_VERSION} started ${day} ${p2(d.getHours())}:${p2(d.getMinutes())}, callsign ${settings.callsign} ===`);
  } catch { /* never let logging break the app */ }
}

// ----------------------------------------------------------- folder picker --

// Native Windows folder dialog via PowerShell, for the page's Settings
// (Change…). The starting folder is passed in an environment variable rather than spliced into the
// script, so no path can inject PowerShell code.
//
// In front: PowerShell runs in the background, so Windows won't let it take
// the focus from the browser, and a dialog owned by a hidden form opens behind
// other windows. The owner is therefore a real, shown, topmost window (1x1,
// fully transparent, centred on the screen with the mouse); the dialog it owns
// is topmost too, so it shows above everything even without the focus.
const PICK_FOLDER_PS = `
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName System.Windows.Forms
$screen = [System.Windows.Forms.Screen]::FromPoint([System.Windows.Forms.Cursor]::Position).WorkingArea
$owner = New-Object System.Windows.Forms.Form -Property @{
  TopMost = $true; ShowInTaskbar = $false; FormBorderStyle = 'None'; Opacity = 0
  StartPosition = 'Manual'; Size = New-Object System.Drawing.Size(1, 1)
  Location = New-Object System.Drawing.Point(($screen.Left + $screen.Width / 2), ($screen.Top + $screen.Height / 3))
}
$owner.Show()
$owner.Activate()
$dlg = New-Object System.Windows.Forms.FolderBrowserDialog
$dlg.Description = 'Choose where ${APP_NAME} saves received files'
$dlg.ShowNewFolderButton = $true
if ($env:ORTOO_START_DIR -and (Test-Path -LiteralPath $env:ORTOO_START_DIR)) { $dlg.SelectedPath = $env:ORTOO_START_DIR }
if ($dlg.ShowDialog($owner) -eq [System.Windows.Forms.DialogResult]::OK) { [Console]::Out.Write($dlg.SelectedPath) }
$owner.Close()
$owner.Dispose()
`;
const PICK_FOLDER_TIMEOUT_MS = 2 * 60 * 1000; // no answer by then: the picker is closed, the path stays

let pickerOpen = false;

// Resolves { path } (null if cancelled) or { path: null, timedOut: true }.
function pickFolder(startDir) {
  return new Promise((resolve, reject) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-STA', '-ExecutionPolicy', 'Bypass', '-Command', PICK_FOLDER_PS],
      { env: { ...process.env, ORTOO_START_DIR: startDir || '' }, windowsHide: true, encoding: 'utf8', timeout: PICK_FOLDER_TIMEOUT_MS },
      (err, stdout, stderr) => {
        if (err && err.killed) resolve({ path: null, timedOut: true }); // timeout: PowerShell (and its dialog) killed
        else if (err) {
          // Short reason only: err.message would carry the whole PowerShell script.
          const why = String(stderr || '').trim().split(/\r?\n/)[0]
            || (typeof err.code === 'number' ? `the picker closed unexpectedly (exit code ${err.code})` : (err.code || 'unknown error'));
          reject(new Error(why.slice(0, 200)));
        }
        else resolve({ path: stdout.trim() || null });
      },
    );
  });
}

// ----------------------------------------------------------- Winlink (Pat) --
// Winlink (Pat), internet only: the menu bar's "Winlink (Pat)" starts Pat (the free Winlink client,
// not part of Ortoo: the operator downloads it) and opens its own page in a new tab. Pat runs in a
// profile of its own, outside Ortoo's data folder (so Ortoo's backups and uninstall never copy or
// delete Pat's mail or password): <data folder>-Pat, e.g. %LOCALAPPDATA%\Ortoo-Pat (a test build's
// "Ortoo Test-Pat"), its XDG_CONFIG_HOME, XDG_DATA_HOME, XDG_STATE_HOME and XDG_CACHE_HOME pointed
// there. Pat owns everything in it; Ortoo never opens Pat's config.json (it only checks whether it
// exists) and never asks Pat for it (/api/config answers passwords in plain text).
// Settings' patPath: only a file named pat.exe that answers "pat version", set by POST
// /api/pat/path or Browse (POST /api/pat/browse); only from this computer's own page (patRefusal).
const PAT_RELEASES_URL = 'https://github.com/la5nta/pat/releases';
const PAT_VERSION_MS = 10000;                 // "pat version" answers at once (a first run may be scanned)
const PAT_VERSION_RE = /^pat v?\d+\.\d+/i;    // "pat v1.1.0 (...) windows/386 - go1.x"
const PAT_HOME = (() => {
  const data = path.dirname(path.resolve(SETTINGS_PATH));
  return path.join(path.dirname(data), `${path.basename(data)}-Pat`);
})();
const PAT_DIRS = { XDG_CONFIG_HOME: 'config', XDG_DATA_HOME: 'data', XDG_STATE_HOME: 'state', XDG_CACHE_HOME: 'cache' };
const patDir = (k) => path.join(PAT_HOME, PAT_DIRS[k]);
// Pat's own folders exist before Pat first runs: without <config>\pat, Pat moves an old
// %USERPROFILE%\.wl2k (config and mailbox of a Pat before 0.13) into this profile
// (pat internal/directories MigrateLegacyDataDir).
function patFolders() {
  for (const k of Object.keys(PAT_DIRS)) fs.mkdirSync(patDir(k), { recursive: true });
  fs.mkdirSync(path.join(patDir('XDG_CONFIG_HOME'), 'pat'), { recursive: true });
}
// Pat's environment: ours without any PAT_ variable of the operator's own (Pat lets those override
// its config), the profile's folders.
function patEnv() {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) if (!/^PAT_/i.test(k) && !/^XDG_/i.test(k)) env[k] = v;
  for (const k of Object.keys(PAT_DIRS)) env[k] = patDir(k);
  return env;
}

// This computer's own page only: from 127.0.0.1 (ORTOO_TEST_LOCAL_ADDRESS, tests only, narrows that
// to one address, so a test can be "another computer"), with this computer's name in Host (not a
// name of another site that points here: DNS rebinding), and as JSON (no form of another site can
// send that). Another site's Origin is refused for every POST before this (foreignOrigin).
// [status, reason] or null.
const LOOPBACK_ADDRESSES = ['127.0.0.1', '::1', '::ffff:127.0.0.1'];
const LOCAL_HOST_RE = /^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/i;
function patRefusal(req) {
  const addr = req.socket.remoteAddress;
  const only = process.env.ORTOO_TEST_LOCAL_ADDRESS;
  if (!LOOPBACK_ADDRESSES.includes(addr) || (only && addr !== only)) return [403, 'Only this computer can do that.'];
  const host = String(req.headers.host || '');
  if (!LOCAL_HOST_RE.test(host)) return [403, `Refused: ${host || 'no Host'} is not this computer.`];
  if (!isJsonPost(req)) return [415, UPDATE_JSON];
  return null;
}

// A pat.exe Windows does not start or read, or that is gone (Windows security may block or
// quarantine a new program, even Pat, by mistake): the reason says so, for Get, Browse and Open.
// It never suggests turning Windows security off or an exclusion. Short texts for the box, one at a
// time: the path and the error code go to the debug log only.
const PAT_SEE = `see Windows Security > Protection history. The rest of ${APP_NAME} works.`;
const PAT_BLOCKED_HELP = `Windows security may have blocked it: ${PAT_SEE}`;
const PAT_REMOVED_HELP = `Windows security may have removed it: ${PAT_SEE}`;
const PAT_PATH_START = `Windows did not start this pat.exe. ${PAT_BLOCKED_HELP}`; // Browse
const PAT_PATH_GONE = `This pat.exe is missing. ${PAT_REMOVED_HELP}`;
const PAT_OPEN_START = `Windows did not start Pat. ${PAT_BLOCKED_HELP}`;
// The pat.exe set is gone (Open; the dialog's own line says the same: app.js PAT_GONE_TEXT).
const PAT_GONE_TEXT = 'Pat is missing. Windows security may have removed it: see Windows Security > Protection history. Get Pat again, or choose another pat.exe. Your Pat settings and mail are safe.';
const PAT_GOT_START = `Pat was downloaded, but Windows did not start it. ${PAT_BLOCKED_HELP}`; // Get Pat for me
const PAT_GOT_GONE = `Pat was downloaded, but Windows removed it. ${PAT_REMOVED_HELP}`;
const PAT_GOT_WRITE = `Pat was downloaded, but Windows did not let ${APP_NAME} save it. ${PAT_BLOCKED_HELP}`;
// err: from spawning pat.exe (Node throws at once for most Windows errors, e.g. spawn UNKNOWN when
// Windows refuses the program; ENOENT comes later, as an 'error').
const patSpawnErr = (err) => !!err && typeof err.syscall === 'string' && err.syscall.startsWith('spawn');

// Why this can't be Pat's program ('' if it can): a full path to a file named pat.exe that answers
// "pat version" (run in Pat's profile, ended after PAT_VERSION_MS).
async function patExeProblem(p) {
  if (typeof p !== 'string' || !p.trim()) return 'Choose pat.exe.';
  if (!path.isAbsolute(p) || !/^(?:[A-Za-z]:\\|\\\\)/.test(p)) return `${p} is not a full path to pat.exe.`;
  if (path.basename(p).toLowerCase() !== 'pat.exe') return `Only a file named pat.exe can be Pat (this is ${path.basename(p)}).`;
  let st;
  try { st = fs.statSync(p); } catch (err) { // a pat.exe Windows will not read still stats: spawn says EPERM
    debug(`pat: ${p}: not there (${err.code || err.message})`);
    return PAT_PATH_GONE;
  }
  if (!st.isFile()) return `${p} is not a file.`;
  try { patFolders(); } catch (err) { return `Could not make Pat's folder ${PAT_HOME}: ${err.message}`; }
  const first = await new Promise((resolve) => {
    try {
      execFile(p, ['version'], { env: patEnv(), cwd: PAT_HOME, timeout: PAT_VERSION_MS, windowsHide: true, encoding: 'utf8' },
        (err, stdout) => resolve(patSpawnErr(err) ? { err } : err ? null : String(stdout || '').trim().split(/\r?\n/)[0]));
    } catch (err) { resolve({ err }); }
  });
  if (first && first.err) {
    debug(`pat: ${p} version: not started (${first.err.code || first.err.message})`);
    return first.err.code === 'ENOENT' ? PAT_PATH_GONE : PAT_PATH_START;
  }
  debug(`pat: ${p} version: ${first === null ? '(no answer)' : first}`);
  if (first === null || !PAT_VERSION_RE.test(first)) return `${p} did not answer "pat version" as Pat does: is it Pat for Windows?`;
  return '';
}
// Saves a checked pat.exe as Settings' patPath; { status, body } for the answer.
async function setPatPath(p) {
  const why = await patExeProblem(p);
  const blocked = why === PAT_PATH_START ? 'start' : why === PAT_PATH_GONE ? 'gone' : null; // Get says it its own way
  if (why) return { status: 400, body: { error: why, ...(blocked ? { blocked } : {}) } };
  const next = { ...settings, patPath: p };
  try { saveSettings(next); } catch (err) { return { status: 500, body: { error: `Could not save: ${err.message}` } }; }
  settings = next; // only once saved: a Get that fails here leaves nothing pointing at its folder
  broadcast('settings', settings);
  addLog('sys', `Winlink (Pat): pat.exe is ${p}`);
  return { status: 200, body: { path: p, nextStart: patNextStart() } };
}
// Settings' pat.exe set but no longer there (Windows security may delete it): GET /api/pat gone, and
// the dialog offers Get Pat for me and Browse again, as on first use. Pat's folder is left as it is.
function patExeGone() {
  const p = settings.patPath;
  if (!p) return false;
  try { return !fs.statSync(p).isFile(); } catch { return true; }
}
// Pat runs from another pat.exe than Settings' (changed while it runs): the new one is used at Pat's
// next start, the running Pat is kept (GET /api/pat, and the answer of a new path).
function patNextStart() {
  if (!pat) return false;
  return String(pat.exe || '').toLowerCase() !== String(settings.patPath || '').toLowerCase();
}

// Browse for pat.exe... (POST /api/pat/browse): a native Open dialog in front, as the folder picker
// (PICK_FOLDER_PS), for files named pat.exe. ORTOO_TEST_PAT_PICK (tests only): a file holding the
// "picked" path (empty: Cancel), no dialog. Resolves { path } (null if cancelled) or { path: null,
// timedOut: true }.
const PICK_PAT_PS = `
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName System.Windows.Forms
$screen = [System.Windows.Forms.Screen]::FromPoint([System.Windows.Forms.Cursor]::Position).WorkingArea
$owner = New-Object System.Windows.Forms.Form -Property @{
  TopMost = $true; ShowInTaskbar = $false; FormBorderStyle = 'None'; Opacity = 0
  StartPosition = 'Manual'; Size = New-Object System.Drawing.Size(1, 1)
  Location = New-Object System.Drawing.Point(($screen.Left + $screen.Width / 2), ($screen.Top + $screen.Height / 3))
}
$owner.Show()
$owner.Activate()
$dlg = New-Object System.Windows.Forms.OpenFileDialog
$dlg.Title = 'Choose pat.exe (Winlink Pat)'
$dlg.Filter = 'Pat (pat.exe)|pat.exe'
$dlg.CheckFileExists = $true
$dlg.DereferenceLinks = $true
if ($env:ORTOO_START_DIR -and (Test-Path -LiteralPath $env:ORTOO_START_DIR)) { $dlg.InitialDirectory = $env:ORTOO_START_DIR }
if ($dlg.ShowDialog($owner) -eq [System.Windows.Forms.DialogResult]::OK) { [Console]::Out.Write($dlg.FileName) }
$owner.Close()
$owner.Dispose()
`;
function pickPatExe() {
  const test = process.env.ORTOO_TEST_PAT_PICK;
  if (test) {
    let picked = '';
    try { picked = fs.readFileSync(test, 'utf8').trim(); } catch { /* none: Cancel */ }
    return Promise.resolve({ path: picked || null });
  }
  const start = settings.patPath ? path.dirname(settings.patPath) : path.join(os.homedir(), 'Downloads');
  return new Promise((resolve, reject) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-STA', '-ExecutionPolicy', 'Bypass', '-Command', PICK_PAT_PS],
      { env: { ...process.env, ORTOO_START_DIR: start }, windowsHide: true, encoding: 'utf8', timeout: PICK_FOLDER_TIMEOUT_MS },
      (err, stdout, stderr) => {
        if (err && err.killed) resolve({ path: null, timedOut: true });
        else if (err) reject(new Error((String(stderr || '').trim().split(/\r?\n/)[0] || `the picker closed unexpectedly (${err.code})`).slice(0, 200)));
        else resolve({ path: stdout.trim() || null });
      });
  });
}

// Starting Pat (POST /api/pat/open): "pat.exe http --addr 127.0.0.1:<free port>" as Ortoo's child,
// in Pat's profile, with PAT_VARAFM_ADDR=127.0.0.1:1 at every start (internet only: a VARA FM call
// fails at once, Ortoo keeps the modem; a value saved in Pat's settings never matters) and
// PAT_MYCALL = Ortoo's call without the SSID only while the profile has no config.json yet (Pat lets
// the variable override the file, so later it would hide the operator's own change). Started when
// Pat's /api/status answers (never by its exit code: a Pat whose port is taken exits 0). One Pat:
// the one this Ortoo started, or the one <profile>\ortoo-pat.json names if it still answers (another
// Ortoo of this data folder started it; Ortoo's own child ends with it, even when Ortoo is ended
// hard: libuv puts it in a job object that ends it). Pat's console output: <profile>\pat-console.log (its
// last line is shown when it does not start). Ortoo stopping (Ctrl+C) ends its Pat.
const PAT_START_MS = Number(process.env.ORTOO_PAT_START_WAIT_MS) || 10000; // tests: shorter
const PAT_TRIES = 3;                   // a port taken between our check and Pat's start: another one
const PAT_PORT_TAKEN_RE = /only one usage of each socket address|address already in use/i;
const patRecordFile = () => path.join(PAT_HOME, 'ortoo-pat.json');
const patConsoleFile = () => path.join(PAT_HOME, 'pat-console.log');
const patConfigFile = () => path.join(patDir('XDG_CONFIG_HOME'), 'pat', 'config.json');
// Saved once: Pat's settings page (Save Changes) writes config.json again. Ortoo never reads it: when a
// start of Pat wrote it (there was none before), its time and size are kept in ortoo-pat-default.json;
// saved = config.json there and changed since (or there before Ortoo first started Pat). Until then
// Open goes to Pat's settings page, /ui/config.
const patDefaultFile = () => path.join(PAT_HOME, 'ortoo-pat-default.json');
function patSaved() {
  let st;
  try { st = fs.statSync(patConfigFile()); } catch { return false; }
  let def = null;
  try { def = JSON.parse(fs.readFileSync(patDefaultFile(), 'utf8')); } catch { return true; }
  return !(def && st.mtimeMs === def.mtimeMs && st.size === def.size);
}
async function patNoteDefault() {
  for (let i = 0; i < 10; i++) {
    try {
      const st = fs.statSync(patConfigFile());
      fs.writeFileSync(patDefaultFile(), JSON.stringify({ mtimeMs: st.mtimeMs, size: st.size }));
      debug(`pat: Pat wrote its default config.json (${st.size} bytes): not saved yet`);
      return;
    } catch { await new Promise((r) => { setTimeout(r, 100); }); }
  }
}
let pat = null;          // { pid, port, proc, exe } (proc null: found by ortoo-pat.json; exe: the pat.exe it runs from)
let patOpening = null;   // the start under way: a second click waits for it

// A request to Pat on 127.0.0.1:port: its JSON answer, or null.
function patRequest(method, port, p, ms = 2000) {
  return new Promise((resolve) => {
    const req = http.request({ host: '127.0.0.1', port, path: p, method, timeout: ms, headers: { 'Content-Length': 0 } }, (res) => {
      let txt = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { if (txt.length < 65536) txt += c; });
      res.on('end', () => { try { resolve(res.statusCode === 200 ? JSON.parse(txt) : null); } catch { resolve(null); } });
    });
    req.on('timeout', () => req.destroy());
    req.on('error', () => resolve(null));
    req.end();
  });
}
// Pat's /api/status ({ connected, dialing, remote_addr, ... }), or null: not Pat, or not answering.
async function patStatus(port) {
  const j = await patRequest('GET', port, '/api/status');
  return j && typeof j === 'object' && 'connected' in j ? j : null;
}
function patFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => resolve(port)); });
  });
}
// The last line Pat wrote (its console output), at most 300 characters; '' for none.
function patLastLine() {
  try {
    const lines = fs.readFileSync(patConsoleFile(), 'utf8').slice(-8192).split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    return (lines.pop() || '').slice(0, 300);
  } catch { return ''; }
}
function patForget() {
  pat = null;
  try { fs.rmSync(patRecordFile(), { force: true }); } catch { /* left: checked before use */ }
}
// Ends our Pat at once (TerminateProcess: safe for Pat's mailbox in every test). Only Ortoo's own
// child: a Pat found through ortoo-pat.json is ended by patEnd, and only while it still answers
// (its pid may since belong to another program); Ortoo stopping leaves it, and its record.
function patKillNow() {
  if (!pat || !pat.proc) return;
  const p = pat;
  try { p.proc.kill(); } catch { /* gone already */ }
  debug(`pat: ended (pid ${p.pid})`);
  patForget();
}
process.on('exit', patKillNow); // Ortoo stopping (shutdown's process.exit) ends its Pat
const baseCall = (call) => String(call || '').toUpperCase().split('-')[0];
function patNeedPath(text) {
  const err = new Error(text);
  err.needPath = true;
  return err;
}
// Waits for Pat's /api/status: 'up', 'late' (no answer in ms), or { code } / { err } (it exited).
async function patWaitUp(port, exited, ms) {
  let end = null;
  exited.then((x) => { end = x; });
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (end) return end;
    if (await patStatus(port)) return 'up';
    if (end) return end;
    await new Promise((r) => { setTimeout(r, 200); });
  }
  return end || 'late';
}
// { port, started }: our Pat, found or started. Throws: needPath (no usable pat.exe), else why not.
async function patOpen() {
  if (pat) {
    if ((!pat.proc || pat.proc.exitCode === null) && await patStatus(pat.port)) return { port: pat.port, started: false };
    debug(`pat: pid ${pat.pid} on ${pat.port} no longer answers`);
    if (pat.proc) patKillNow(); else patForget();
  }
  let rec = null;
  try { rec = JSON.parse(fs.readFileSync(patRecordFile(), 'utf8')); } catch { /* none */ }
  if (rec && Number.isInteger(rec.pid) && Number.isInteger(rec.port)) {
    if (pidAlive(rec.pid) && await patStatus(rec.port)) {
      pat = { pid: rec.pid, port: rec.port, proc: null, exe: typeof rec.exe === 'string' ? rec.exe : null };
      debug(`pat: found pid ${rec.pid} on 127.0.0.1:${rec.port} (ortoo-pat.json)`);
      return { port: rec.port, started: false };
    }
    patForget();
  }
  const exe = settings.patPath;
  if (!exe) throw patNeedPath('Choose pat.exe first.');
  try {
    if (path.basename(exe).toLowerCase() !== 'pat.exe' || !fs.statSync(exe).isFile()) throw new Error('not a file');
  } catch (err) { debug(`pat: ${exe}: no longer there (${err.code || err.message})`); throw patNeedPath(PAT_GONE_TEXT); }
  patFolders();
  const env = { ...patEnv(), PAT_VARAFM_ADDR: '127.0.0.1:1' };
  const call = baseCall(settings.callsign);
  const hadConfig = fs.existsSync(patConfigFile());
  if (!hadConfig && call && call !== baseCall(DEFAULT_SETTINGS.callsign)) env.PAT_MYCALL = call;
  let line = '';
  for (let i = 1; i <= PAT_TRIES; i++) {
    const port = await patFreePort();
    const fd = fs.openSync(patConsoleFile(), 'w');
    let proc;
    try {
      proc = spawn(exe, ['http', '--addr', `127.0.0.1:${port}`], { env, cwd: PAT_HOME, stdio: ['ignore', fd, fd], windowsHide: true });
    } catch (err) {
      debug(`pat: ${exe} not started: ${err.code || err.message}`);
      throw err.code === 'ENOENT' ? patNeedPath(PAT_GONE_TEXT) : new Error(PAT_OPEN_START);
    } finally { fs.closeSync(fd); }
    const exited = new Promise((resolve) => { proc.once('exit', (code) => resolve({ code })); proc.once('error', (err) => resolve({ err })); });
    debug(`pat: started ${exe} http --addr 127.0.0.1:${port} (pid ${proc.pid})${env.PAT_MYCALL ? ` PAT_MYCALL=${env.PAT_MYCALL}` : ''}`);
    const up = await patWaitUp(port, exited, PAT_START_MS);
    if (up === 'up') {
      pat = { pid: proc.pid, port, proc, exe };
      proc.once('exit', (code) => {
        debug(`pat: pid ${proc.pid} exited (code ${code})`);
        if (pat && pat.proc === proc) patForget();
      });
      try { fs.writeFileSync(patRecordFile(), JSON.stringify({ pid: proc.pid, port, exe })); } catch (err) { debug(`pat: ortoo-pat.json not written: ${err.message}`); }
      if (!hadConfig) await patNoteDefault();
      addLog('sys', `Winlink (Pat) opened on 127.0.0.1:${port}, internet only. ${APP_NAME} keeps the modem.`);
      return { port, started: true };
    }
    if (up === 'late') {
      try { proc.kill(); } catch { /* gone */ }
      await Promise.race([exited, new Promise((r) => { setTimeout(r, 3000); })]);
      line = patLastLine();
      throw new Error(`Winlink (Pat) did not answer within ${secondsText(PAT_START_MS)}${line ? `: ${line}` : ''}`);
    }
    if (up.err && patSpawnErr(up.err)) { debug(`pat: ${exe} not started: ${up.err.code || up.err.message}`); throw up.err.code === 'ENOENT' ? patNeedPath(PAT_GONE_TEXT) : new Error(PAT_OPEN_START); }
    line = up.err ? up.err.message : patLastLine();
    debug(`pat: exited at start (${up.err ? up.err.message : `code ${up.code}`}): ${line}`);
    if (!PAT_PORT_TAKEN_RE.test(line)) break;
  }
  throw new Error(`Winlink (Pat) did not start: ${line || 'it exited without a message'}`);
}

// Stop Ortoo and an update end our Pat first (Ortoo stopping would end it anyway). In a session
// (Pat's /api/status: connected or dialing) the operator is asked first: patBusyRefusal is the 409's
// body (patBusy: the page asks, then sends again with patForce), null when Pat is not in one.
// patEnd: POST /api/disconnect, Pat's end of the session awaited (PAT_DISCONNECT_MS at most), then
// Pat ended.
const PAT_DISCONNECT_MS = Number(process.env.ORTOO_PAT_DISCONNECT_WAIT_MS) || 30000; // tests: shorter
const patInSession = (s) => !!s && (s.connected === true || s.dialing === true);
async function patBusyRefusal(what) {
  if (!pat) return null;
  const s = await patStatus(pat.port);
  if (!patInSession(s)) return null;
  const now = s.connected ? `connected${s.remote_addr ? ` to ${s.remote_addr}` : ''}` : 'dialing';
  return { error: `Winlink (Pat) is ${now}. ${what} ends that connection.`, patBusy: true };
}
async function patEnd(why) {
  const p = pat;
  if (!p) return;
  if (patInSession(await patStatus(p.port))) {
    addLog('sys', `Winlink (Pat): disconnecting (${why})...`);
    await patRequest('POST', p.port, '/api/disconnect', 5000);
    const until = Date.now() + PAT_DISCONNECT_MS;
    while (Date.now() < until && patInSession(await patStatus(p.port))) await new Promise((r) => { setTimeout(r, 300); });
  }
  if (pat !== p) return;
  if (!p.proc) { // found through ortoo-pat.json: its pid only while that Pat still answers
    if (await patStatus(p.port)) { try { process.kill(p.pid); } catch { /* gone */ } debug(`pat: ended pid ${p.pid} (ortoo-pat.json)`); }
    if (pat === p) patForget();
    return;
  }
  const exited = p.proc.exitCode === null ? new Promise((r) => { p.proc.once('exit', r); }) : null;
  patKillNow();
  if (exited) await Promise.race([exited, new Promise((r) => { setTimeout(r, 3000); })]);
}

// Get Pat for me (POST /api/pat/get): Pat's Windows zip from Pat's GitHub releases, its SHA-256
// pinned, downloaded as an update's Setup.exe is (downloadChecked) to <Pat's folder>\pat-download.part,
// unpacked (unzipTo) into <Pat's folder>\pat-1.1.0 with every file of it (Pat's licence), never into
// Ortoo's data folder; its pat.exe checked and saved as Browse's (setPatPath). Nothing is kept when
// it fails or is cancelled. GET /api/pat's get: { phase 'downloading' | 'unpacking' | 'checking' | 'failed',
// done, total, error } while it runs ('checking': pat.exe answering "pat version") or after it
// failed, else null; ready: PAT_GET_VERSION once a Get completed, null again when the next one starts
// (the dialog's "Pat 1.1.0 is downloaded and ready."). Tests: ORTOO_UPDATE_API (local)
// points the download at the fake GitHub, and only then ORTOO_TEST_PAT_ZIP_SHA256 replaces the pin.
const PAT_GET_VERSION = '1.1.0';
const PAT_ZIP_PATH = `/la5nta/pat/releases/download/v${PAT_GET_VERSION}/pat_${PAT_GET_VERSION}_windows_i386.zip`;
const PAT_GET_DIR = `pat-${PAT_GET_VERSION}`; // in Pat's folder
const PAT_GET_DIR_RE = PAT_GET_DIR.replace(/\./g, '\\.');
const PAT_ZIP_PIN = 'b5854b1bc6dc8341b2ee8d5648e8a5990d1bf6d3a4c729df6ba8ce4145b373e0';
const PAT_ZIP_MAX = 150000000;   // the zip
const PAT_UNZIP_MAX = 400000000; // all its files unpacked
const PAT_BY_HAND = "Download Pat by hand from Pat's Releases page and use Browse.";
const PAT_ZIP_MISMATCH = `The download does not match Pat ${PAT_GET_VERSION} (its SHA-256); it was deleted. Nothing was changed. ${PAT_BY_HAND}`;
const PAT_ZIP_BAD = `Pat's zip was not understood; nothing was kept. ${PAT_BY_HAND}`;
const PAT_ZIP_NOPAT = `Pat's zip has no pat.exe; nothing was kept. ${PAT_BY_HAND}`;
const patZipSha = () => (UPDATE_API_ENV && UPDATE_API_LOCAL && process.env.ORTOO_TEST_PAT_ZIP_SHA256) || PAT_ZIP_PIN;
let patGet = null; // { job, phase, done, total, error }
let patReady = null; // GET /api/pat ready
const patGetInfo = () => (patGet ? { phase: patGet.phase, done: patGet.done, total: patGet.total, error: patGet.error } : null);
const patGetting = () => !!patGet && patGet.phase !== 'failed';

// Unpacks a .zip (entries stored or deflated; no zip64, no encryption) into dir. Every name is
// checked before anything is written: one that would leave dir (.., a drive, a backslash) and
// anything else not understood throws PAT_ZIP_BAD.
function unzipTo(buf, dir) {
  const bad = (why) => { debug(`pat: zip: ${why}`); return updateFail(PAT_ZIP_BAD); };
  let end = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65535); i--) if (buf.readUInt32LE(i) === 0x06054b50) { end = i; break; }
  if (end < 0) throw bad('no end record');
  const count = buf.readUInt16LE(end + 10);
  let p = buf.readUInt32LE(end + 16);
  const files = [];
  let total = 0;
  for (let n = 0; n < count; n++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) throw bad('central record');
    const flags = buf.readUInt16LE(p + 8);
    const method = buf.readUInt16LE(p + 10);
    const crc = buf.readUInt32LE(p + 16);
    const csize = buf.readUInt32LE(p + 20);
    const usize = buf.readUInt32LE(p + 24);
    const nlen = buf.readUInt16LE(p + 28);
    const off = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nlen);
    p += 46 + nlen + buf.readUInt16LE(p + 30) + buf.readUInt16LE(p + 32);
    if (flags & 1) throw bad(`${name}: encrypted`);
    const isDir = name.endsWith('/');
    const parts = (isDir ? name.slice(0, -1) : name).split('/');
    if (parts.some((s) => !s || s === '.' || s === '..' || /[\\:*?"<>|\x00-\x1f]/.test(s))) throw bad(`name ${JSON.stringify(name)}`);
    total += usize;
    if (total > PAT_UNZIP_MAX) throw bad('too big');
    files.push({ parts, isDir, method, crc, csize, usize, off });
  }
  for (const f of files) {
    const target = path.join(dir, ...f.parts);
    if (f.isDir) { fs.mkdirSync(target, { recursive: true }); continue; }
    if (f.off + 30 > buf.length || buf.readUInt32LE(f.off) !== 0x04034b50) throw bad('local record');
    const start = f.off + 30 + buf.readUInt16LE(f.off + 26) + buf.readUInt16LE(f.off + 28);
    const raw = buf.subarray(start, start + f.csize);
    if (raw.length !== f.csize) throw bad('cut short');
    let data;
    if (f.method === 0) data = raw;
    else if (f.method === 8) {
      try { data = zlib.inflateRawSync(raw, { maxOutputLength: Math.max(f.usize, 1) }); } catch (err) { throw bad(`inflate: ${err.message}`); }
    } else throw bad(`method ${f.method}`);
    if (data.length !== f.usize || (zlib.crc32(data) >>> 0) !== f.crc) throw bad(`${f.parts.join('/')}: size or CRC`);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    try { fs.writeFileSync(target, data); } catch (err) {
      // pat.exe refused as it is written (Windows security may do that): said as for a pat.exe that does not start
      if (f.parts[f.parts.length - 1].toLowerCase() !== 'pat.exe') throw err;
      debug(`pat: zip: ${target} not written: ${err.code || err.message}`);
      throw updateFail(PAT_GOT_WRITE);
    }
  }
  return files.some((f) => !f.isDir && f.parts[f.parts.length - 1].toLowerCase() === 'pat.exe'); // it had a pat.exe
}
// The pat.exe nearest the top of dir, or null.
function findPatExe(dir) {
  let level = [dir];
  while (level.length) {
    const next = [];
    for (const d of level) {
      let list = [];
      try { list = fs.readdirSync(d, { withFileTypes: true }); } catch { continue; }
      const exe = list.find((e) => e.isFile() && e.name.toLowerCase() === 'pat.exe');
      if (exe) return path.join(d, exe.name);
      for (const e of list) if (e.isDirectory()) next.push(path.join(d, e.name));
    }
    level = next;
  }
  return null;
}
// Get Pat for me's own temporary names carry its run (n): a cancelled run still cleaning up never
// touches the next one's. Left over from an Ortoo that ended during a Get: deleted at the next Get;
// a pat-1.1.0.old-* with no pat-1.1.0 (ended while the old one was set aside) is put back first.
const patGetLive = new Set();
let patGetSeq = 0;
const PAT_GET_TEMP_RE = new RegExp(`^(?:pat-download-([0-9a-z]+)\\.part|${PAT_GET_DIR_RE}\\.(?:new|old)-([0-9a-z]+))$`);
const patRm = (f) => { try { fs.rmSync(f, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch (err) { debug(`pat: could not delete ${f}: ${err.message}`); } };
// A rename, again for 3 s while Windows holds a file in it (a virus scan of the new pat.exe).
async function patRename(from, to) {
  for (let i = 0; ; i++) {
    try { fs.renameSync(from, to); return; } catch (err) {
      if (i >= 15 || !['EPERM', 'EBUSY', 'EACCES'].includes(err.code)) throw savedFail(err);
      await new Promise((r) => { setTimeout(r, 200); });
    }
  }
}
async function patGetPrune() {
  let names = [];
  try { names = fs.readdirSync(PAT_HOME); } catch { return; }
  const dir = path.join(PAT_HOME, PAT_GET_DIR);
  const mine = (m) => patGetLive.has(m[1] || m[2]);
  const olds = names.filter((x) => new RegExp(`^${PAT_GET_DIR_RE}\\.old-`).test(x) && !mine(PAT_GET_TEMP_RE.exec(x) || [])).sort();
  if (!fs.existsSync(dir) && olds.length) {
    try { await patRename(path.join(PAT_HOME, olds[olds.length - 1]), dir); debug(`pat: get: ${olds[olds.length - 1]} put back`); } catch (err) { debug(`pat: get: could not put back ${olds[olds.length - 1]}: ${err.message}`); }
  }
  for (const x of names) {
    const m = PAT_GET_TEMP_RE.exec(x);
    if (m && !mine(m) && fs.existsSync(path.join(PAT_HOME, x))) patRm(path.join(PAT_HOME, x));
  }
}
// From 'unpacking' on, Cancel is refused (POST /api/pat/get/cancel 409): the old pat-1.1.0 is set
// aside, the new one put in its place and checked ('checking'), and on any failure the old one comes
// back, its pat.exe still set.
async function runPatGet(g) {
  const { job } = g;
  const n = `${Date.now().toString(36)}${patGetSeq++}`;
  patGetLive.add(n);
  const part = path.join(PAT_HOME, `pat-download-${n}.part`);
  const dir = path.join(PAT_HOME, PAT_GET_DIR);
  const tmp = `${dir}.new-${n}`;
  const old = `${dir}.old-${n}`;
  let movedOld = false;
  let placed = false;
  let ok = false;
  try {
    try { fs.mkdirSync(PAT_HOME, { recursive: true }); } catch (err) { throw savedFail(err); }
    await patGetPrune();
    debug(`pat: get: ${UPDATE_DL}${PAT_ZIP_PATH} (SHA-256 ${patZipSha()})`);
    await downloadChecked(job, { url: `${UPDATE_DL}${PAT_ZIP_PATH}`, part, max: PAT_ZIP_MAX, sha256: patZipSha(), mismatch: PAT_ZIP_MISMATCH,
      onProgress: (done, total) => { if (patGet === g) Object.assign(g, { done, total }); } });
    if (job.cancelled) return;
    g.phase = 'unpacking';
    let hadPat;
    try { hadPat = unzipTo(fs.readFileSync(part), tmp); } catch (err) { throw err.userText ? err : savedFail(err); }
    patRm(part);
    // tests: pat.exe removed as Windows security does: right after unpacking ('1'), or once in place ('placed')
    const removes = UPDATE_API_ENV && UPDATE_API_LOCAL ? process.env.ORTOO_TEST_PAT_UNPACK_REMOVES || '' : '';
    if (removes === '1') for (let f = findPatExe(tmp); f; f = findPatExe(tmp)) fs.rmSync(f);
    const found = findPatExe(tmp);
    if (!found && hadPat) debug(`pat: get: pat.exe gone from ${tmp} right after unpacking`);
    if (!found) throw updateFail(hadPat ? PAT_GOT_GONE : PAT_ZIP_NOPAT);
    if (fs.existsSync(dir)) { await patRename(dir, old); movedOld = true; }
    await patRename(tmp, dir);
    placed = true;
    g.phase = 'checking';
    if (removes === 'placed') fs.rmSync(path.join(dir, path.relative(tmp, found)));
    const r = await setPatPath(path.join(dir, path.relative(tmp, found)));
    // blocked: no by-hand way (a copy by hand would be too)
    if (r.status !== 200) throw updateFail(r.body.blocked === 'gone' ? PAT_GOT_GONE : r.body.blocked ? PAT_GOT_START : `${r.body.error} Nothing was kept. ${PAT_BY_HAND}`);
    ok = true;
    if (patGet === g) { patGet = null; patReady = PAT_GET_VERSION; }
    addLog('sys', `Winlink (Pat): Pat ${PAT_GET_VERSION} downloaded into ${dir}.`);
  } catch (err) {
    if (err[CANCELLED] || job.cancelled) return;
    let text = err.userText || `The download failed (${err.message}). Nothing was changed.`;
    if (/^The download stopped \((?:could not reach GitHub|the connection was lost|no data for)/.test(text)) {
      text += ` Check the internet connection, or download Pat by hand from Pat's Releases page and use Browse.`;
    } else if (/^The download (?:stopped|failed)/.test(text)) text += ` Or ${PAT_BY_HAND.charAt(0).toLowerCase()}${PAT_BY_HAND.slice(1)}`;
    debug(`pat: get: ${text}`);
    if (patGet === g) patGet = { ...g, phase: 'failed', error: text };
  } finally {
    patRm(part);
    patRm(tmp);
    if (!ok && placed) patRm(dir);
    if (!ok && movedOld) { try { await patRename(old, dir); } catch (err) { debug(`pat: get: could not put back ${old}: ${err.message}`); } }
    if (ok && movedOld) patRm(old);
    patGetLive.delete(n);
  }
}

// ------------------------------------------------------------- modem link --

let cmdSock = null;
let dataSock = null;
let reconnectTimer = null;
let cmdBuf = '';
let dataBuf = Buffer.alloc(0);
let rxFile = null; // { name, size, got, chunks }
let held = null;   // dataBuf starts with a "<n>#" that may be a file or text (fileVerdict): { timer }
let split = null;  // lone digits that may start a header: { pieces, shown, header } (continueDigits)
let provenOrtoo = false; // VardeFM: the peer sent a control message on this link, so it frames all it sends
let ctlWait = null; // a control message cut short, waiting for the rest (P1): { timer }
let rejoin = null;  // the start of a "<count> " frame, its first `shown` bytes on screen (P2): { buf, shown }
const receivingFile = () => !!rxFile || !!held || !!ctlWait || digitsUnshown(); // these hold whatever a file being received holds
let txFile = null; // { name, size, sawBuffer, fallback }

let lastCmd = '';
// VardeFM answers every command with exactly one OK or WRONG, in order
// (vardeFM docs/PROTOCOL.md §4.1), so each command waits here for its answer
// and an OK / WRONG is credited to the oldest one: at connect MYCALL, LISTEN,
// CHAT ON, UNPROTO SN ON and the LEVELS OFF probe go out together, and the
// dialog's LEVELS ON / OFF can come between a CONNECT and its answer. VERSION
// (sent before the modem is known) isn't queued: lastCmd.
const AWAIT_REPLY_MAX = 20;
let awaitReply = [];
function expectReply(cmd) {
  if (!state.modem) return;
  awaitReply.push(cmd);
  if (awaitReply.length > AWAIT_REPLY_MAX) {
    debug(`awaitReply: more than ${AWAIT_REPLY_MAX} commands without an answer (last: ${cmd}); cleared`);
    awaitReply = [];
  }
}
// The command an OK / WRONG answers: the oldest one waiting, else lastCmd.
function answeredCmd() {
  return awaitReply.length ? awaitReply.shift() : lastCmd;
}

// Modem detection: after both ports connect, VERSION is sent and the link
// stays "connecting" for up to DETECT_TIMEOUT_MS while waiting for the reply.
const DETECT_TIMEOUT_MS = 2000;
let detecting = false;
let detectTimer = null;
let linkAddr = '';           // "host:cmdPort" for the connect line
const modemNotes = new Set(); // unsolicited status lines already shown on this connection
let heldNotes = [];           // status lines that arrived during detection, shown after the connect line

// ------------------------------------------------------------- diagnostics --
//
// Every connection attempt, socket event and command-port line is written to
// the console and to ortoo-debug.log (<productName lower-case>-debug.log,
// next to settings.json). The message
// display only gets a line when something *changes*, so a retry loop every
// 5 s doesn't flood it.

const DEBUG_LOG = path.join(path.dirname(SETTINGS_PATH), `${APP_NAME.toLowerCase()}-debug.log`);
try { if (fs.statSync(DEBUG_LOG).size > 2 * 1024 * 1024) fs.renameSync(DEBUG_LOG, DEBUG_LOG + '.old'); } catch { /* none yet */ }

consoleOut.setNote(path.basename(DEBUG_LOG));
const debugFile = heldFile();
const recentDebug = []; // the last few lines, for the stall line (never a stall line itself)
let lastDebugAt = 0; // when the last of them was written
// The file first (synchronous, kept open: every line is in it, in order, even
// at a crash), then the console (best effort, never blocks: console-writer.js).
function debugWrite(line) {
  const text = `${line.replace(/\r?\n/g, '\r\n')}\r\n`;
  try { heldWrite(debugFile, DEBUG_LOG, text); } catch {
    try { heldWrite(debugFile, DEBUG_LOG, text); } catch { /* not fatal */ }
  }
}
function debug(msg) {
  const line = `[${new Date().toISOString()}] ${msg}`;
  debugWrite(line);
  console.log(line);
  if (msg.startsWith('stall: ')) return; // not quoted by the next stall line, not its "last line"
  recentDebug.push(line);
  if (recentDebug.length > 5) recentDebug.shift();
  lastDebugAt = Date.now();
}

// A crash: the stack into the debug log first, then the console, then exit 1
// (what Node itself does for an uncaught exception, minus the lost lines).
let crashing = false;
function crash(origin, err) {
  if (crashing) process.exit(1);
  crashing = true;
  const line = `[${new Date().toISOString()}] CRASH (${origin}): ${err && err.stack ? err.stack : util.inspect(err)}`;
  debugWrite(line);
  console.error(line);
  process.exit(1); // the 'exit' handler gives the console up to CONSOLE_EXIT_WAIT_MS
}
process.on('uncaughtException', (err) => crash('uncaughtException', err));
process.on('unhandledRejection', (reason) => crash('unhandledRejection', reason));

// Stall detector: a timer every STALL_TICK_MS; when it fires more than
// STALL_MS late, something held the server up (a long synchronous handler, a
// disk or antivirus stall): one debug line with the delay, how long before the
// hold the last line was written (lines quoted from minutes ago read as if they
// came just before it otherwise) and the lines before it.
const STALL_MS = Number(process.env.ORTOO_STALL_MS) || 250;
const STALL_TICK_MS = 25;
const STALL_SLEEP_MS = 30000;
let stallLastTick = Date.now();
setInterval(() => {
  const now = Date.now();
  const late = now - stallLastTick - STALL_TICK_MS;
  stallLastTick = now;
  // Over STALL_SLEEP_MS: the PC slept (the clock jumped), not a stall.
  if (late > STALL_MS && late < STALL_SLEEP_MS) {
    const before = lastDebugAt ? Math.max(0, (now - late - STALL_TICK_MS - lastDebugAt) / 1000).toFixed(1) : '?';
    debug(`stall: the server was held up ${late} ms; last line ${before} s before; the lines before it: ${recentDebug.join(' | ')}`);
  }
}, STALL_TICK_MS).unref();

// Deliveries panel: every file sent/received and its confirmation status,
// in deliveries-YYYY-MM-DD.json next to the debug log. Changes go to the
// browser as 'delivery' events.
const deliveries = createDeliveries({
  dir: path.dirname(DEBUG_LOG),
  onChange: (e) => broadcast('delivery', e),
  log: debug,
});
const hhmm = () => { const d = new Date(); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };

const CONNECT_TIMEOUT_MS = 5000;
const REPLY_TIMEOUT_MS = 5000;
const RETRY_MS = 5000;

let attempt = 0;
let lastReportedProblem = '';
let replyWatchdog = null;
let gotCmdReply = false;

// Turn a socket error into a plain explanation of what's wrong and what to check.
function explain(err, which, host, port) {
  const where = `${host}:${port} (${which} port)`;
  switch (err && err.code) {
    case 'ECONNREFUSED':
      return `Nothing is listening on ${where}. Is the modem (${expectedModem()}) running? Check the modem host and ports in Settings.`;
    case 'ECONNRESET':
      return `The modem (${expectedModem()}) reset the ${which} connection at ${where}. It may have been stopped or restarted.`;
    case 'ETIMEDOUT':
      return `No answer from ${where} within ${CONNECT_TIMEOUT_MS / 1000} s. Check the modem host address and firewall.`;
    case 'ENOTFOUND':
    case 'EAI_AGAIN':
      return `Modem host "${host}" could not be found. Check the modem host in Settings.`;
    case 'EHOSTUNREACH':
    case 'ENETUNREACH':
      return `Network unreachable for ${where}. Check the modem host address.`;
    default:
      return `${which} port ${where}: ${err ? `${err.code || ''} ${err.message}`.trim() : 'connection closed by the modem'}`;
  }
}

// Report a problem in the message display once; repeats only go to the debug log.
function reportProblem(text) {
  debug(`PROBLEM: ${text}`);
  setState({ varaError: text });
  if (text !== lastReportedProblem) {
    lastReportedProblem = text;
    refusedLine = ''; // a refusal after this problem is shown again
    addLog('sys', `${text} Retrying every ${RETRY_MS / 1000} s…`);
  }
}

// ------------------------------------------------------------- Stuck TX --
//
// A: PTT ON with no PTT OFF. VardeFM sends PTT OFF only once the sound card has played the
// burst, or by its watchdog (burst + 3 s); both run on the RECEIVE sample clock, which stops
// when the input stream dies (vardefm-engine engine.rs:310-323, vardefm-tnc radio.rs drive()).
// 12-11, Go Box: the Digirig's sound card dropped out (AUDCLNT_E_DEVICE_INVALIDATED), vardefm
// kept running with dead audio, and the next PTT ON never ended. Every transmission is one
// burst between its own PTT ON and OFF (station.rs poll_tx / tx_done): a file is many short
// pairs, an Unproto (CQ / Broadcast) burst and a digipeater's repeat are no longer than the
// longest burst. So past
//   LONGEST_BURST_S[mode] + txDelay + txtail 0.05 + the modem's watchdog 3 + a 2 s margin
// (narrow 0.25 s: 9.55 s; wide: 9.16 s) the PTT is called stuck: one warn line per stuck
// PTT ON, state.pttStuck (the page greys the TX dot, the text as its tooltip), a debug line.
// Warning only: nothing is aborted or sent. Cleared by PTT OFF or a modem (re)connect.
// LONGEST_BURST_S, from the fork (v0.3.2-ortoo.6; vardefm-link Link::new max_burst_s): the
// longest of burst_seconds(level, max_ncw(level)) over the levels, without the leader:
//   (2 + header + max_ncw x symbols per codeword) symbols, max_ncw = floor(4.0 s / one
//   codeword's seconds) clamped to 1..24, 2400-bit codewords; narrow: 24 ms symbols, 40 data
//   carriers, header 10: 16QAM 11 x 15 -> 177 symbols = 4.248 s; wide: 12 ms, 50 data
//   carriers, header 8: QPSK 13 x 24 -> 322 symbols = 3.864 s.
// RE-CHECK LONGEST_BURST_S AT EVERY FORK SYNC (MAX_PAYLOAD_SECONDS, MAX_NCW, the carriers,
// the header, the levels may change). ORTOO_STUCK_PTT_MS overrides the bound for tests.
const LONGEST_BURST_S = { narrow: 4.248, wide: 3.864 };
const STUCK_ADVICE = 'Check the radio is not transmitting. Stop Ortoo and Start Ortoo again.';
let pttStuckTimer = null;
let pttOnAt = 0;
// The bound for the running modem: run.json's station block (what Start started it with),
// else station.json, else Start's defaults.
function stuckPttBound() {
  const st = runningStation() || readDataJson('station.json') || {};
  const mode = st.mode === 'wide' ? 'wide' : 'narrow';
  const td = Number(st.txDelay);
  const txDelay = Number.isFinite(td) && td >= 0 ? td : STATION_DEFAULTS.txDelay;
  const env = Number(process.env.ORTOO_STUCK_PTT_MS);
  const ms = Number.isFinite(env) && env > 0 ? env : Math.round((LONGEST_BURST_S[mode] + txDelay + 0.05 + 3 + 2) * 1000);
  return { ms, mode, txDelay };
}
const hms = (t) => new Date(t).toTimeString().slice(0, 8);
function pttStuckStart() {
  pttStuckClear('PTT ON again');
  pttOnAt = Date.now();
  const b = stuckPttBound();
  pttStuckTimer = setTimeout(() => {
    pttStuckTimer = null;
    const ms = Date.now() - pttOnAt;
    const text = `The modem keyed PTT at ${hms(pttOnAt)} and has not released it (no PTT OFF after ${Math.round(b.ms / 1000)} s): its sound card may have stopped. ${STUCK_ADVICE}`;
    debug(`PTT stuck: PTT ON at ${new Date(pttOnAt).toISOString()}, no PTT OFF after ${ms} ms (bound ${b.ms} ms: mode ${b.mode}, txDelay ${b.txDelay} s)`);
    setState({ pttStuck: { since: pttOnAt, ms: b.ms, text } });
    addLog('sys', text, { tone: 'warn' });
    stopOnPttStuck();
  }, b.ms);
}
function pttStuckClear(why) {
  clearTimeout(pttStuckTimer);
  pttStuckTimer = null;
  if (!state.pttStuck) return;
  debug(why === 'PTT OFF' ? `PTT OFF after ${Date.now() - state.pttStuck.since} ms (was flagged stuck)` : `PTT stuck: cleared (${why})`);
  setState({ pttStuck: null });
}

function varaSend(cmd) {
  if (!cmdSock || state.vara !== 'online') {
    debug(`CMD not sent (link ${state.vara}): ${cmd}`);
    return false;
  }
  lastCmd = cmd;
  expectReply(cmd);
  if (linkEnd && (cmd === 'ABORT' || cmd === 'DISCONNECT')) linkEnd.ours = true; // VardeFM session (see linkEndClassify)
  if (cmd === 'ABORT' || cmd === 'DISCONNECT') snrDropReply(`our ${cmd}`);
  debug(`CMD > ${cmd.length > 200 ? cmd.slice(0, 200) + '…' : cmd}`);
  cmdSock.write(cmd + '\r', 'utf8');
  return true;
}

function scheduleReconnect(ms = RETRY_MS) {
  if (reconnectTimer) return;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connectVara();
  }, ms);
}

function teardownVara() {
  clearStop('modem connection closed'); // no late ABORT into the next connection
  snSeenOnConn = false; // the next connection must show its SN lines again (peerQuiet)
  if (pingJob && pingJob.phase !== 'calling' && !pingJob.end) pingJob.end = pingJob.phase === 'closing' ? 'done' : 'lost'; // its line: "link lost", or done once our DISCONNECT went
  if (drain) finishDrain('modem connection closed'); // no waiting: the data socket is going away
  if (endCall() && relayJob && relayJob.phase === 'calling') relayFail('the modem connection was lost');
  if (pingJob && pingJob.phase === 'calling') {
    const text = `Ping ${pingJob.target}${pingVia(pingJob.vias)}: the modem connection was lost`;
    pingClear('the modem connection was lost while calling');
    setImmediate(() => addLog('sys', text, { tone: 'warn' })); // after the problem line
  }
  endSnrSession(snrSess && snrSess.peer, { later: true }); // link lost: after the problem line
  pingClear('the modem connection closed'); // nothing left of a ping
  unprotoSnReset('off');
  levelsLinkDown(); // the modem turns LEVELS off itself when we disconnect
  linksLinkDown(); // and LINKS
  awaitReply = [];
  clearTimeout(replyWatchdog);
  clearTimeout(detectTimer);
  detecting = false;
  if (cmdSock) { cmdSock.removeAllListeners(); cmdSock.on('error', () => {}); cmdSock.destroy(); cmdSock = null; }
  if (dataSock) { dataSock.removeAllListeners(); dataSock.on('error', () => {}); dataSock.destroy(); dataSock = null; }
  cmdBuf = '';
  settleHeld();
  split = null;
  endRejoin();
  dataBuf = Buffer.alloc(0);
  abortTransfers('modem connection closed');
}

// Open one TCP socket with a connect timeout. Calls back once: (err) or (null).
function openSocket(which, host, port, onResult) {
  const t0 = Date.now();
  debug(`attempt #${attempt}: connecting to ${which} port ${host}:${port}…`);
  const sock = net.createConnection({ host, port });
  let settled = false;
  const settle = (err) => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    sock.off('connect', onConnect);
    sock.off('error', onError);
    if (err) { sock.on('error', () => {}); sock.destroy(); }
    onResult(err);
  };
  const onConnect = () => {
    debug(`${which} port ${host}:${port} connected in ${Date.now() - t0} ms `
      + `(local ${sock.localAddress}:${sock.localPort} → remote ${sock.remoteAddress}:${sock.remotePort})`);
    settle(null);
  };
  const onError = (err) => {
    debug(`${which} port ${host}:${port} connect error after ${Date.now() - t0} ms: ${err.code || ''} ${err.message}`);
    settle(err);
  };
  const timer = setTimeout(() => {
    debug(`${which} port ${host}:${port} connect timed out after ${CONNECT_TIMEOUT_MS} ms`);
    settle(Object.assign(new Error('connect timeout'), { code: 'ETIMEDOUT' }));
  }, CONNECT_TIMEOUT_MS);
  sock.once('connect', onConnect);
  sock.once('error', onError);
  return sock;
}

function connectVara() {
  // A retry still pending (e.g. a refused modem's 30 s one) would otherwise tear
  // down the link this call makes, such as one to new ports saved in Settings.
  clearTimeout(reconnectTimer);
  reconnectTimer = null;
  teardownVara();
  // (modem off) the modem's ports are left alone: another program (VARA FM) may be listening there.
  if (state.modemOff) {
    setState({ vara: 'offline', session: 'idle', peer: null, ptt: false, busy: false, buffer: 0, modem: null, varaError: null });
    debug('modem off: no connection to the modem');
    return;
  }
  attempt++;
  pttStuckClear('modem connection (re)opened');
  setState({ vara: 'connecting', session: 'idle', peer: null, ptt: false, busy: false, buffer: 0, modem: null });

  const host = settings.varaHost;
  const cmdPort = settings.varaCmdPort;
  const dataPort = settings.varaDataPort;
  let failed = false;

  // Once connected, any error/close on either socket drops the whole link.
  const linkLost = (which, port) => (errOrHadError) => {
    if (failed) return;
    failed = true;
    const err = errOrHadError instanceof Error ? errOrHadError : null;
    const wasOnline = state.vara === 'online';
    // "online" is the modem's TCP connection, not a radio link: say which, and the radio session.
    debug(`${which} socket ${err ? `error: ${err.code || ''} ${err.message}` : 'closed by the modem'} (${modemName()}; modem connection was ${state.vara}; `
      + `radio session ${state.session}${state.peer ? ` with ${state.peer}` : ''})`);
    teardownVara();
    pttStuckClear('modem connection lost');
    setState({ vara: 'offline', session: 'idle', peer: null, ptt: false, busy: false });
    if (wasOnline) lastReportedProblem = ''; // a fresh drop is always worth showing
    reportProblem(err ? explain(err, which, host, port)
      : `The modem (${expectedModem()}) closed the ${which} connection (${host}:${port}). It may have been stopped or restarted.`);
    scheduleReconnect();
  };

  const failAttempt = (which, port) => (err) => {
    if (failed) return;
    failed = true;
    teardownVara();
    setState({ vara: 'offline' });
    reportProblem(explain(err, which, host, port));
    scheduleReconnect();
  };

  // 1) command port first …
  cmdSock = openSocket('command', host, cmdPort, (err) => {
    if (err) return failAttempt('command', cmdPort)(err);
    cmdSock.setEncoding('latin1');
    cmdSock.on('data', onCmdData);
    cmdSock.on('error', linkLost('command', cmdPort));
    cmdSock.on('close', () => linkLost('command', cmdPort)());

    // 2) … then the data port.
    dataSock = openSocket('data', host, dataPort, (err2) => {
      if (err2) return failAttempt('data', dataPort)(err2);
      dataSock.on('data', onDataData); // raw Buffers: the stream can carry binary file data
      dataSock.on('error', linkLost('data', dataPort));
      dataSock.on('close', () => linkLost('data', dataPort)());
      onLinkUp(host, cmdPort);
    });
  });
}

// LISTEN ON accepts incoming connections (Settings → Listen); CQs from other
// stations come as KISS UI frames (see "KISS").
function sendListen() {
  return varaSend(settings.listen ? 'LISTEN ON' : 'LISTEN OFF');
}

// Both ports are up: ask the modem what it is before anything else.
//   VardeFM:  "OK", then "VERSION VardeFM 0.3.1"
//   VARA FM:  "VERSION VARA FM v4.4.0" (no OK first)
// The link stays "connecting" until the reply or DETECT_TIMEOUT_MS.
function onLinkUp(host, cmdPort) {
  lastReportedProblem = '';
  linkAddr = `${host}:${cmdPort}`;
  modemNotes.clear();
  heldNotes = [];
  if (!refusedLine) setState({ varaError: null }); // a refused modem's reason stays while it is asked again
  debug(`attempt #${attempt}: command and data ports up; sending VERSION (waiting up to ${DETECT_TIMEOUT_MS / 1000} s)`);
  detecting = true;
  lastCmd = 'VERSION';
  debug('CMD > VERSION');
  cmdSock.write('VERSION\r', 'utf8');
  clearTimeout(detectTimer);
  detectTimer = setTimeout(() => {
    debug(`no VERSION reply within ${DETECT_TIMEOUT_MS / 1000} s`);
    finishDetection(null, null);
  }, DETECT_TIMEOUT_MS);
}

// "VERSION VardeFM 0.3.1" / "VERSION VARA FM v4.4.0" → { name, label, version };
// null if unrecognised. version: VardeFM's numeric x.y.z ("0.3.2" from
// "0.3.2-ortoo.1"), or null when it has none (e.g. "VardeFM mock-net").
function classifyVersion(line) {
  const label = line.replace(/^VERSION\s+/i, '').trim();
  if (/^VardeFM\b/i.test(label)) {
    const m = /^VardeFM\s+v?(\d+)\.(\d+)\.(\d+)/i.exec(label);
    return { name: 'VardeFM', label, version: m ? m.slice(1, 4).map(Number).join('.') : null };
  }
  if (/^VARA\b/i.test(label)) return { name: 'VARA FM', label };
  return null;
}

// found: classifyVersion() result, or null (no/unknown VERSION reply); reply:
// the VERSION line, or null if none came. Only VardeFM is used (refuseModem).
function finishDetection(found, reply) {
  if (!detecting) return;
  detecting = false;
  clearTimeout(detectTimer);

  if (!found || found.name !== 'VardeFM') return refuseModem(found, reply);
  refusedLine = '';
  const modem = { ...found, how: 'detected' };
  if (modem.version === undefined) modem.version = null;
  modem.caps = { ...MODEM_CAPS[modem.name] };
  // VardeFM: CONNECT … VIA from 0.3.2 on. Never probed with a CONNECT.
  if (modem.name === 'VardeFM') modem.caps.nativeVia = !!modem.version && versionAtLeast(modem.version.split('.').map(Number), VARDEFM_NATIVE_VIA);
  debug(`modem: ${modem.name} (${modem.how}) "${modem.label}", capabilities ${JSON.stringify(modem.caps)}`);
  // Remember what answered VERSION, for the wording of errors while it's down.
  if (found && found.name !== settings.lastModem) {
    settings = { ...settings, lastModem: found.name };
    try { saveSettings(settings); } catch (err) { debug(`settings: could not save lastModem: ${err.message}`); }
  }

  setState({ vara: 'online', mycall: settings.callsign, varaError: null, modem });
  addLog('sys', `Connected to ${modem.label} at ${linkAddr}`);
  for (const line of heldNotes) showModemNote(line);
  heldNotes = [];

  gotCmdReply = false; // the watchdog below is about MYCALL, not the VERSION exchange
  awaitReply = [];
  varaSend(`MYCALL ${settings.callsign}`);
  sendListen();
  applyKissCaps();
  enableSnrReports();
  probeLevels();
  linksAsk();

  // A TCP connection alone doesn't prove it's a modem (e.g. the KISS port answers too).
  const where = linkAddr;
  clearTimeout(replyWatchdog);
  replyWatchdog = setTimeout(() => {
    if (!gotCmdReply && state.vara === 'online') {
      const msg = `Connected to ${where}, but nothing answered MYCALL after ${REPLY_TIMEOUT_MS / 1000} s. `
        + 'Is that really the modem command port? Check the modem\'s TCP port settings.';
      debug(`PROBLEM: ${msg}`);
      addLog('sys', msg);
    }
  }, REPLY_TIMEOUT_MS);
}

// The KISS port is tried quietly at each modem connection (kissProblemShown:
// one "no KISS port" line per modem connection).
function applyKissCaps() {
  if (state.kiss === 'offline') kissProblemShown = '';
  if (state.kiss === 'offline') connectKiss();
}
function closeKiss() {
  clearTimeout(kissRetry);
  if (kissSock) { kissSock.removeAllListeners(); kissSock.on('error', () => {}); kissSock.destroy(); kissSock = null; }
  if (state.kiss !== 'offline') setState({ kiss: 'offline' });
}

// A modem that isn't VardeFM (VARA FM, another VERSION reply, or none): nothing
// more is sent, both connections close and the KISS port is let go, so the
// modem stays free for its own programs. One line (and state.varaError) until
// the reply changes; asked again every MODEM_REFUSED_RETRY_MS.
const MODEM_REFUSED_RETRY_MS = Number(process.env.ORTOO_MODEM_REFUSED_RETRY_MS) > 0 ? Number(process.env.ORTOO_MODEM_REFUSED_RETRY_MS) : 30000;
let refusedLine = ''; // the refusal shown last ('' once anything else happened)
function refuseModem(found, reply) {
  const text = found && found.name === 'VARA FM'
    ? `VARA FM isn't supported; use VardeFM. The modem at ${linkAddr} answered "${reply}": `
      + 'start VardeFM on these ports, or change the modem ports in Settings.'
    : `No modem identified at ${linkAddr}; ${APP_NAME} needs VardeFM. ${reply ? `It answered "${reply}"` : 'Nothing answered VERSION'}: `
      + 'check that VardeFM is running and the modem ports in Settings.';
  debug(`modem refused (${reply ? `"${reply}"` : 'no VERSION reply'}): closing; asking again in ${MODEM_REFUSED_RETRY_MS / 1000} s`);
  heldNotes = [];
  teardownVara();
  closeKiss();
  setState({ vara: 'offline', varaError: text, modem: null });
  lastReportedProblem = ''; // a connection problem after this is shown
  if (text !== refusedLine) { refusedLine = text; addLog('sys', text, { tone: 'warn' }); }
  scheduleReconnect(MODEM_REFUSED_RETRY_MS);
}

// Unsolicited modem status lines (e.g. "MISSING SOUNDCARD"): each
// distinct line shown once per connection. Routine reports stay in the debug log.
const ROUTINE_LINE_RE = /^(SN|BITRATE|REGISTERED|UNREGISTERED|LINK|ENCRYPTION|TUNING)\b/i;
function showModemNote(line) {
  if (ROUTINE_LINE_RE.test(line) || modemNotes.has(line)) return;
  if (detecting) { heldNotes.push(line); return; } // after the connect line
  modemNotes.add(line);
  addLog('sys', `Modem reports: ${line}`);
}

function onCmdData(chunk) {
  gotCmdReply = true;
  cmdBuf += chunk;
  let i;
  while ((i = cmdBuf.search(/[\r\n]/)) !== -1) {
    const line = cmdBuf.slice(0, i).trim();
    cmdBuf = cmdBuf.slice(i + 1);
    if (line) handleVaraLine(line);
  }
}

// Tests only (tools/logio-test.js, tools/snr-test.js, ORTOO_TEST_HOOKS=1): modem lines that crash,
// leave a rejected promise, hold the main thread, emit a signal, or run the S/N tick or
// the SN line's data wait (onSessionSn) now.
const TEST_HOOKS = process.env.ORTOO_TEST_HOOKS === '1';
function testHook(line) {
  const [w, arg] = line.split(/\s+/);
  if (w === 'ORTOO-TEST-CRASH') throw new Error('test crash');
  if (w === 'ORTOO-TEST-REJECT') { Promise.reject(new Error('test rejection')); return true; }
  if (w === 'ORTOO-TEST-STALL') { const end = Date.now() + Number(arg); while (Date.now() < end) { /* hold */ } return true; }
  if (w === 'ORTOO-TEST-STALL-AFTER') { // <delay> <ms>: a hold later, with no line just before it
    const [, delay, ms] = line.split(/\s+/).map(Number);
    setTimeout(() => { const end = Date.now() + ms; while (Date.now() < end) { /* hold */ } }, delay);
    return true;
  }
  if (w === 'ORTOO-TEST-SIGNAL') { process.emit(arg, arg); return true; }
  if (w === 'ORTOO-TEST-SNR-TICK') { snrTick(); return true; } // the 1 s S/N tick, at a set moment
  if (w === 'ORTOO-TEST-SNR-SNWAIT') { // the SN line's wait runs out now, as if before BUFFER 0's
    const s = snrSess;
    if (s && s.snWait) { clearTimeout(s.snWait); s.snWaitFire(); }
    return true;
  }
  return false;
}

function handleVaraLine(line) {
  // About 4 a second while LEVELS is on: not in the debug log, the log pane or 'vara'.
  if (LEVEL_LINE_RE.test(line)) return onLevelLine(line);
  if (line !== 'IAMALIVE') debug(`CMD < ${line}`);
  if (TEST_HOOKS && testHook(line)) return;
  const [word, ...rest] = line.split(/\s+/);
  if (detecting) {
    const w = word.toUpperCase();
    if (w === 'VERSION') return finishDetection(classifyVersion(line), line);
    if (w === 'OK' || w === 'WRONG') return; // answers VERSION, not MYCALL
  }
  switch (word.toUpperCase()) {
    case 'CONNECTED':
      onConnected(rest);
      break;
    case 'DISCONNECTED':
      clearStop('DISCONNECTED'); // the link is down: no ABORT for it
      snrDropReply('DISCONNECTED');
      linkEndClassify(); // VardeFM: ours / the peer's / lost, from the lines before it
      if (cancelPending) cancelOnDisconnected();
      startDrain(); // finalized by finishDrain() once the data port goes quiet
      break;
    case 'PTT': {
      // A modem started as a digipeater (station.json "digi", vardefm --digi) sends PTT ON / OFF for
      // its repeats of other stations' sessions too, the same lines as for ours: VardeFM's host port
      // has no mark for a repeat, so every PTT here counts as ours (the TX light; the status bar says
      // "Digipeater", state.digi). Accepted for 0.1.0 (digi proposal 3b-3e; a fork change would be
      // needed to tell them apart); each needs another routed session on the channel during ours:
      //   3b ownBusyPtt: the repeated burst's BUSY ON, 0.2 s before our repeat, counts as ours, so
      //      lastPeerBusyAt is not moved for it (Stop's peerQuiet, link-end classification).
      //   3c call.airAt: a repeat while we call, before our own first burst, starts the call's
      //      no-answer clock early (by at most that repeat; the modem sends repeats first).
      //   3d Stop's "our PTT on" waits (stopWaitPttOff / stopOnPttOff) last until the repeat's PTT
      //      OFF: one burst at most (LONGEST_BURST_S: 4.25 s narrow, 3.86 s wide, plus the TX delay).
      //   3e linkEndPtt: a repeat just before DISCONNECTED may make ours / the peer's / lost read
      //      wrong in the debug log and the chat's end line (text only).
      const on = (rest[0] || '').toUpperCase() === 'ON';
      const wasOwnBusy = ownBusy.own;
      ownBusyPtt(on);
      // The BUSY ON just before this PTT ON was ours (Go Box: ~185 ms before it): not the peer's.
      if (on && !wasOwnBusy && ownBusy.own && peerBusyOn) lastPeerBusyAt = peerBusyOn.prev;
      peerBusyOn = null;
      linkEndPtt(on);
      // The call's first burst, the modem started it; not our Disc repeats in the hold.
      if (on && call && !call.airAt && !inAbortHold()) call.airAt = Date.now();
      // Our bursts while we call: the pending cancel's window counts from the last PTT OFF.
      if (call && on) call.pttOnAt = Date.now();
      if (call && !on && call.pttOnAt) { call.pttOffAt = Date.now(); call.burstMs = call.pttOffAt - call.pttOnAt; }
      setState({ ptt: on });
      if (cancelPending) cancelOnPtt(on);
      if (on && state.digi) digiPttOn(); // its modem log line (Digipeater repeats)
      if (on) pttStuckStart(); else pttStuckClear('PTT OFF');
      if (on) stopOnOwnBusy(); else stopOnPttOff();
      break;
    }
    case 'BUSY': {
      const on = (rest[0] || '').toUpperCase() === 'ON';
      lastBusyAt = Date.now(); // ON or OFF: the channel was busy up to now
      if (call && !on) call.clearSeen = true;
      const wasOwn = ownBusy.own;
      ownBusyBusy(on);
      const prev = lastPeerBusyAt;
      if (!(on ? ownBusy.own : wasOwn) && !inAbortHold()) lastPeerBusyAt = lastBusyAt;
      peerBusyOn = on && lastPeerBusyAt !== prev ? { prev } : null; // undone if our PTT ON follows
      setState({ busy: on });
      uiRelayChannelChanged(on);
      if (!on) stopOnBusyOff();
      if (cancelPending) cancelOnBusy(on);
      break;
    }
    case 'BUFFER':
      onBuffer(Number(rest[0]) || 0);
      break;
    case 'WRONG': {
      const cmd = answeredCmd();
      if (/^LEVELS (ON|OFF)$/.test(cmd)) { levelsAnswered(cmd, false); break; }
      if (cmd === 'LINKS ON') { linksAnswered(false); break; } // an older modem: no calls in the Comms Monitor
      if (cmd === 'UNPROTO SN ON') {
        // Older VardeFM (no UNPROTO SN): broadcast S/N just isn't available.
        debug(`UNPROTO SN ON rejected by ${modemName()}: no S/N for received broadcasts`);
        unprotoSnReset('unsupported');
        break;
      }
      if (/^CONNECT /i.test(cmd) && state.session === 'connecting') {
        // Don't stay stuck on "connecting": no CONNECTED/DISCONNECTED will follow.
        const c = endCall();
        const pj = pingJob && pingJob.phase === 'calling' ? pingJob : null; // our ping's call: its own line
        if (pj) pingClear('the modem rejected the call');
        if (c && c.vias.length) {
          // Our own checks (call signs, at most 2 Vias, idle) passed, so this
          // VardeFM can't connect via other stations whatever its VERSION said:
          // the Via fields are off until the modem connects again.
          state.modem.caps = { ...state.modem.caps, nativeVia: false };
          debug(`connect: WRONG to "${cmd}"; nativeVia off until the modem reconnects`);
          setState({ session: 'idle', peer: null, modem: state.modem });
          addLog('sys', pj
            ? `Ping ${c.target} via ${c.vias.join(', ')}: ${modemName()} rejected the call. `
              + `Check the Via call signs (Via needs VardeFM ${VARDEFM_NATIVE_VIA.join('.')}+). Ping and Connect via other stations are off until the modem reconnects.`
            : `${modemName()} rejected the call to ${c.target} via ${c.vias.join(', ')}. `
              + `Check the Via call signs (Via needs VardeFM ${VARDEFM_NATIVE_VIA.join('.')}+). Connect via other stations is off until the modem reconnects.`,
          { tone: 'fail' });
          break;
        }
        setState({ session: 'idle', peer: null });
        if (pj) addLog('sys', `Ping ${pj.target}: the modem rejected the call`, { tone: 'warn' });
        else addLog('sys', 'Modem rejected the connect request');
        if (relayJob && relayJob.phase === 'calling') relayFail('the modem rejected the call');
        break;
      }
      const shown = cmd.length > 60 ? cmd.slice(0, 60) + '…' : cmd;
      addLog('sys', `Modem rejected the command${shown ? `: ${shown}` : ''}`);
      break;
    }
    case 'VERSION':
      debug('VERSION reply after modem detection finished; ignored');
      break;
    case 'LINK': // a connected-mode burst heard (LINKS ON): the Comms Monitor only, never the chat
      onLinkLine(rest);
      break;
    case 'SN':
      stopOnSn(); // first: the ACK slot is short
      stopLastSnAt = Date.now();
      if (!snSeenOnConn) { snSeenOnConn = true; debug('S/N: first SN line on this modem connection: a Stop can skip its wait after our PTT OFF once the peer is quiet'); }
      linkEndSn();
      onSessionSn(rest[0]);
      break;
    case 'UNPROTO':
      if ((rest[0] || '').toUpperCase() === 'SN') { onUnprotoSnLine(rest.slice(1)); break; }
      showModemNote(line);
      broadcast('vara', { line });
      break;
    case 'OK': {
      const cmd = answeredCmd();
      if (/^LEVELS (ON|OFF)$/.test(cmd)) levelsAnswered(cmd, true);
      if (cmd === 'LINKS ON') linksAnswered(true);
      break;
    }
    case 'IAMALIVE':
      break;
    // VardeFM sends PENDING before an incoming CONNECTED: debug log only, the
    // message display shows the call once it is CONNECTED.
    case 'PENDING':
      debug('PENDING: incoming call detected (not shown until connected)');
      break;
    case 'CANCELPENDING':
      debug('CANCELPENDING: pending call did not complete (not shown)');
      break;
    default:
      showModemNote(line);
      broadcast('vara', { line });
  }
}

// ------------------------------------------------------------ data stream --

function linkReady() {
  return state.vara === 'online' && state.session === 'connected' && !!dataSock;
}
// CQ / Broadcast refused while a link is being set up or closed: what to press
// instead (stop-ui-proposal-v2 section 6).
function linkBusyText() {
  if (state.session === 'connecting') return 'Link is connecting. Wait for it, or Cancel call.';
  if (state.session === 'disconnecting') return 'Link is disconnecting. Wait for it to finish, or use Force disconnect.';
  return `Link is ${state.session}. Wait for it to finish.`;
}


// ------------------------------------------------- VARA Chat text framing --
//
// VARA Chat frames each text message as  "<count> <text>"  with no line ending,
// e.g. "4 test" (captured from VARA Chat in the debug log). <count> is the
// message length in characters, counted like Windows/.NET String.Length
// (UTF-16 units: an emoji counts as 2). The text itself is UTF-8.
//
// The count tells the receiver exactly where a message ends; files use "#"
// after the count instead of a space, so the two can't be confused. A typed
// line that looks like a file header ("73# de W1AW") goes as it is: the
// receiver tells it from a file (fileVerdict).

// Send one line of text: "<count> <text>".
function sendLine(text) {
  if (snrSess && snrSess.helloTimer) snrHelloNow('our data goes'); // the held hello first
  const buf = Buffer.from(`${text.length} ${text}`, 'utf8');
  debugData('>', buf);
  if (lineBatch) lineBatch.push(buf);
  else dataSock.write(buf);
}

// Every sendLine() inside fn() goes to the modem as one write (oneWrite), so
// the frames share a burst: the answerer's ACK with its hello and first report.
// Nested (our held hello flushed by a line inside a batch): part of the outer write.
let lineBatch = null;
function oneWrite(fn) {
  if (lineBatch) { fn(); return; }
  lineBatch = [];
  try {
    fn();
  } finally {
    const bufs = lineBatch;
    lineBatch = null;
    if (bufs.length && dataSock) dataSock.write(Buffer.concat(bufs));
  }
}

// Typed chat (POST /api/send, /api/broadcast) can hold control characters, a
// pasted \x01 say, and the receiver reads "<count> \x01" (or "<digits> \x01"
// later in the text) as a control frame. So before it goes out: TAB, VT and FF
// become one space each; every other C0 character, DEL and C1 (U+0080-U+009F)
// is removed. CR and LF are left to the caller (a space in a chat line, a line
// break in a Broadcast). Code points, not bytes: UTF-8 characters are
// untouched. Text without such characters comes back as it is. The page
// cleans its chat fields the same way (public/app.js cleanChatText).
const CHAT_SPACE_RE = /[\t\v\f]/g;
const CHAT_CONTROL_RE = /[\x00-\x08\x0e-\x1f\x7f-\x9f]/g;
function cleanChatText(text, what) {
  const removed = (text.match(CHAT_CONTROL_RE) || []).length;
  if (removed) debug(`${what}: ${removed} control character${removed === 1 ? '' : 's'} removed`);
  return text.replace(CHAT_SPACE_RE, ' ').replace(CHAT_CONTROL_RE, '');
}

const PREFIX_RE = /^(\d{1,6}) /;

// Bytes needed for `units` UTF-16 units of UTF-8 text starting at `start`,
// or -1 if the buffer doesn't hold that much yet.
function utf8BytesForUnits(buf, start, units) {
  let i = start;
  let u = 0;
  while (u < units) {
    if (i >= buf.length) return -1;
    const b = buf[i];
    const len = b >= 0xf0 ? 4 : b >= 0xe0 ? 3 : b >= 0xc0 ? 2 : 1;
    if (i + len > buf.length) return -1;
    u += len === 4 ? 2 : 1; // 4-byte UTF-8 = surrogate pair = 2 units
    i += len;
  }
  return i - start;
}

// Data-port traffic as hex + printable text in the debug log, so the exact
// bytes exchanged with another program (e.g. VARA Chat) can be inspected.
function debugData(dir, buf) {
  const head = buf.subarray(0, 96);
  const hex = head.toString('hex').replace(/(..)/g, '$1 ').trim();
  const txt = head.toString('latin1').replace(/[^\x20-\x7e]/g, '.');
  debug(`DATA ${dir} ${buf.length} bytes${buf.length > head.length ? ' (first 96 shown)' : ''}: ${hex}  |${txt}|`);
}

function firstLineBreak(buf) {
  const cr = buf.indexOf(13);
  const lf = buf.indexOf(10);
  if (cr === -1) return lf;
  if (lf === -1) return cr;
  return Math.min(cr, lf);
}

// ------------------------------------------------------------- CONNECTED --
//
// VARA reports a new link (incoming or outgoing) on the command port. Spec forms:
//   CONNECTED <Source> <Destination>                         (HF, SAT)
//   CONNECTED <Source> <Destination> <BW>                    (FM direct; BW = NARROW|WIDE)
//   CONNECTED <Source> <Destination> via <Digi1> <Digi2> <BW> (FM via digipeaters)
// and some setups report just  CONNECTED <Callsign>.
// For an incoming call Source is the caller. VARA has already accepted the link
// by the time it says CONNECTED, so we send nothing back — we just switch state.

const callBase = (c) => String(c || '').toUpperCase().replace(/-\d+$/, '');

function parseConnected(tokens) {
  const isBw = (t) => /^(NARROW|WIDE|\d+)$/i.test(t);
  const viaAt = tokens.findIndex((t) => t.toUpperCase() === 'VIA');
  const head = viaAt === -1 ? tokens : tokens.slice(0, viaAt);
  const tail = viaAt === -1 ? [] : tokens.slice(viaAt + 1);
  return {
    calls: head.filter((t) => !isBw(t)).map((t) => t.toUpperCase()),
    digis: tail.filter((t) => !isBw(t)).map((t) => t.toUpperCase()),
    bw: tokens.find(isBw) || null,
  };
}

function pickPeer(calls) {
  const me = settings.callsign.toUpperCase();
  // 1) a callsign that isn't exactly ours, 2) failing that one whose base call
  // differs (VARA may append an SSID), 3) else whoever we were calling.
  const notMe = calls.filter((c) => c !== me);
  if (notMe.length === 1) return notMe[0];
  if (notMe.length > 1) return notMe.find((c) => callBase(c) !== callBase(me)) || notMe[0];
  return state.peer || null;
}

// Remembered connect paths (Connect dialog → Recent). POST /api/connect sets
// pendingConnect; only a call that actually connects to that same target is
// saved, so failed or mistyped calls never end up in the list.
const MAX_RECENT_PATHS = 10;
let pendingConnect = null; // { target, vias }
let cancelPending = null; // see "Pending cancel"

// Send File → Recent: a Send File confirmed delivered (the in-session ACK on a
// link, the direct send's ACK, or a relayed file's receipt) is saved with the
// relays it used. Failed, cancelled and undeliverable ones never are.
const MAX_RECENT_SEND_TO = 10;
function rememberSendTo(rawTo, rawVias = []) {
  const to = upperCall(rawTo);
  const vias = rawVias.map(upperCall);
  if (!to) return;
  const same = (p) => sameCall(p.to, to) && sameVias(p.vias, vias);
  const prev = settings.recentSendTo || [];
  if (prev.length && same(prev[0])) return;
  settings = { ...settings, recentSendTo: [{ to, vias: [...vias] }, ...prev.filter((p) => !same(p))].slice(0, MAX_RECENT_SEND_TO) };
  try { saveSettings(settings); } catch (err) { debug(`recent Send File stations: could not save settings: ${err.message}`); }
  broadcast('settings', settings);
}

function rememberPath({ target: rawTarget, vias: rawVias }) {
  const target = upperCall(rawTarget);
  const vias = rawVias.map(upperCall);
  // modem: which modem's Vias these are ('VardeFM'). Entries without it are
  // from VARA FM (before VardeFM had Via): the page fills their target only.
  const modem = state.modem ? state.modem.name : null;
  const same = (p) => sameCall(p.target, target) && sameVias(p.vias, vias);
  const prev = settings.recentPaths || [];
  if (prev.length && same(prev[0]) && prev[0].modem === modem) return; // already first: nothing changes
  settings = {
    ...settings,
    recentPaths: [{ target, vias: [...vias], ...(modem ? { modem } : {}) }, ...prev.filter((p) => !same(p))].slice(0, MAX_RECENT_PATHS),
  };
  try { saveSettings(settings); } catch (err) { debug(`recent paths: could not save settings: ${err.message}`); }
  broadcast('settings', settings);
}

function onConnected(tokens) {
  if (cancelPending && cancelOnConnected(tokens)) return; // the station we cancelled answered: ABORT
  abortWait = null; // a link is up: the last ABORT's hold is over (inAbortHold)
  helloDirect = false; // this link's route: not known yet (stopHops)
  const { calls, digis, bw } = parseConnected(tokens);
  const outgoing = state.session === 'connecting';
  linkOutgoing = outgoing;
  if (call) { clearTimeout(call.timer); call = null; } // connected: no timeout (pendingConnect is used below)
  if (drain) finishDrain('new link'); // finish the old link before this one replaces it
  const peer = pickPeer(calls) || 'UNKNOWN';

  // Fresh link: drop anything left over from a previous one.
  settleHeld();
  split = null;
  endRejoin();
  provenOrtoo = false;
  dataBuf = Buffer.alloc(0);
  pendingFwd = null;
  abortTransfers('new link', { sendNack: false });
  linkPlacedByQueue = false;
  linkEndStart();

  // VardeFM's CONNECTED never names the path (vardefm-tnc station.rs), so a
  // routed call we placed takes it from the Connect dialog's Vias.
  const asked = outgoing && pendingConnect && sameCall(pendingConnect.target, peer) ? pendingConnect : null;
  const routedVarde = !digis.length && !!asked && asked.vias.length > 0;
  const route = routedVarde ? asked.vias.map(upperCall) : (outgoing ? digis : [...digis].reverse());
  setState({ session: 'connected', peer, buffer: 0, route });
  // Incoming on VardeFM: the caller may be routed without our knowing yet
  // (its \x01VIA follows the hello), so what CONNECTED credits in Heard is
  // kept for onPeerVia() to take back.
  heardUndo = !outgoing && peer !== 'UNKNOWN' ? { call: heardCall(peer), snap: heardSnapshot(peer) } : null;
  startSnrSession(peer, { outgoing, route });
  // Outgoing: the digis are the path we called through, already usable to call
  // back. Incoming: they are the caller's path to us, so the return path is reversed.
  // A VardeFM routed peer was not heard here at all (only the digipeater was).
  if (peer !== 'UNKNOWN' && !routedVarde) recordHeard(peer, outgoing ? digis : [...digis].reverse(), null, asked && asked.ping ? 'Ping' : 'Connection');
  if (asked && !asked.queued && !asked.ping) rememberPath(asked); // Connect dialog only, not a queued call nor a ping
  pendingConnect = null;
  if (routedVarde) {
    addLog('sys', `Connected to ${peer} via ${route.join(', ')}${bw ? ` (${bw})` : ''}`);
    debug(`link up: outgoing peer=${peer} calls=[${calls}] route=[${route}] (from CONNECT … VIA; VardeFM doesn't echo it) bw=${bw}`);
    // The called station's VardeFM doesn't tell it the path either: say it.
    if (snrOn()) {
      debug(`VIA: telling ${peer} the path (${route.join(',')})`);
      sendControl(`VIA ${route.join(',')}`);
    }
    pingOnConnected(peer, outgoing);
    relayOnConnected(peer);
    return;
  }
  const extra = [digis.length ? `via ${digis.join(' ')}` : '', bw ? `(${bw})` : ''].filter(Boolean).join(' ');
  const via = digis.length ? ` via ${digis.join(' ')}` : ''; // bandwidth goes to the debug log only
  addLog('sys', outgoing
    ? `Connected to ${peer}${extra ? ` ${extra}` : ''}`
    : `Incoming connection from ${peer}${via}. Link established`);
  debug(`link up: ${outgoing ? 'outgoing' : 'incoming'} peer=${peer} calls=[${calls}] digis=[${digis}] bw=${bw}`);
  pingOnConnected(peer, outgoing);
  relayOnConnected(peer);
}

// Incoming data, in order of preference:
//   "<length>#<deflate>"      file (VARA Chat format): exactly <length> bytes,
//                             if it is one (below)
//   "<count> <text>"          text message: exactly <count> chars, prefix stripped,
//                             if the count fits (below)
//   anything else             plain text, split on CR / LF / CR LF
// The text itself is displayed exactly as received (UTF-8).
// Leftovers with no ending are shown once the link goes quiet.
//
// A plain line can start with a number too ("73 for now", "5 minutes out"), so
// after "<count><space>" (countedText):
//   1. \x01 next: a control frame.
//   2. Count 0, or a CR / LF within the count: plain text. Ortoo, VaraLink and
//      VARA Chat put no line break in a chat frame.
//   3. Count reached, but more text or a line break follows: plain text.
//   4. Count reached, followed by nothing, another header, or digits that may
//      be the start of one ("1", no space yet): a frame.
//   5. "<digits><space>\x01" later in the text starts a control frame; what
//      comes before it is plain text (controlStart).
//   6. Count not reached: wait FRAMED_WAIT_MS, then show the text with its
//      number (flushPartial): it can't be told from a plain line. A control
//      frame (\x01, count up to CONTROL_MAX) waits, unshown, with no timeout,
//      and holds what a file being received holds; at the link's end it is
//      dropped (P1, waitControl). The next bytes join it only on a frame
//      boundary and as printable text; else it is dropped and they are read
//      on their own (controlJoins).
//
// And a plain line can look like a file header ("73# de W1AW"), so after
// "<n>#" (fileVerdict), except right after a FWD, where it is always a file:
//   1. The bytes inflate to a name and "#": a file.
//   2. A byte that isn't text before any line break (or control frame): a file,
//      so a corrupt one still gets its NACK. (Latin-1 text counts as not text.)
//   3. They can't be "name#..." (or n is out of range) and are text: plain text.
//   4. Text so far that could be either: held, with no row and no timeout, until
//      1-3 decide. At the link's end: text if it has a line break and all of
//      it is text, else an incomplete file (settleHeld).
//
// A burst can end inside a header, and the rest come any time later. So digits
// at the end of a chunk that can start one (headerDigits):
//   - Right after a FWD, or from a proven Ortoo peer (VardeFM), are one: held,
//     unshown, with no timeout. At the link's end they are text.
//   - Else they show after FRAMED_WAIT_MS as before and stay so, but are
//     remembered with where each chunk began, until the next data or the link's
//     end (continueDigits). "#" next: joined, then 1-4. Digits and "#" next:
//     joined or standing alone, whichever the end of the DEFLATE stream says.
//
// A "<count> " frame can be cut the same way. Text shown after FRAMED_WAIT_MS
// that starts with its count ("24", "24 ", "5 hel") is remembered until the
// next data or the link's end (P2, rejoinFrame). Then the two are joined, and
// 1-6 decide: a frame is taken (one debug line; what was shown stays), a
// control frame still cut waits as in 6, anything else is not joined.
const PARTIAL_FLUSH_MS = 1000;        // unframed text with no line ending
const FRAMED_WAIT_MS = 5000;          // "<count> " message whose text hasn't all arrived
let partialTimer = null;
const MIN_FILE_BYTES = 4;      // no shorter DEFLATE stream holds "<name>#"
const FILE_HEAD_MAX = 4096;    // payload bytes looked at for the name
const HELD_NOTE_MS = 30000;    // held with no new data: one debug line
const CONTROL_MAX = 512;       // longest control frame waited for (Ortoo's longest: about 150)

function flushPartial() {
  partialTimer = null;
  if (rxFile || held || ctlWait || !dataBuf.length) return;
  if (split) split.shown = split.pieces.join('').length; // shown, and still remembered
  if (pendingFwd) dropFwd('what came after it was incomplete');
  const buf = dataBuf;
  const text = buf.toString('utf8');
  dataBuf = Buffer.alloc(0);
  const pm = PREFIX_RE.exec(text);
  const body = pm ? text.slice(pm[0].length) : text;
  if (body.startsWith('\x01')) { debug(`CTRL < incomplete control message dropped: ${JSON.stringify(body)}`); return; }
  if (pm) {
    debug(`text starting "${pm[0]}" ended with no line break and no frame to match; showing it with its number`);
    if (countedText(buf, pm[0].length, Number(pm[1])).wait) rejoin = { buf, shown: buf.length }; // shown, and still remembered
  }
  if (text.trim()) linkChatIn(text.replace(/[\r\n]+$/, ''));
}

// What dataBuf's "<count> " starts, its text beginning at `start` (rules 1-6):
// { bytes } a frame with that much text, { wait } more to come, or { plain }.
function countedText(buf, start, count) {
  if (start === buf.length) return { wait: true }; // nothing after the space yet
  const n = utf8BytesForUnits(buf, start, count);
  if (buf[start] === 1) return n === -1 ? { wait: true } : { bytes: n };
  if (count === 0) return { plain: true };
  const end = n === -1 ? buf.length : start + n;
  const counted = buf.subarray(start, end);
  if (firstLineBreak(counted) !== -1 || controlStart(counted) !== -1) return { plain: true };
  if (n === -1) return { wait: true };
  return headerMayFollow(buf, end) ? { bytes: n } : { plain: true };
}

// Nothing, a header, or digits that may become one, at `at`.
function headerMayFollow(buf, at) {
  const next = buf.subarray(at, at + 12).toString('latin1');
  return !next || PREFIX_RE.test(next) || FILE_PREFIX_RE.test(next) || /^\d{1,9}$/.test(next);
}

// Where a "<digits><space>\x01" control frame starts inside plain text, or -1.
function controlStart(buf) {
  for (let i = buf.indexOf(' \x01'); i !== -1; i = buf.indexOf(' \x01', i + 1)) {
    let from = i;
    while (from > 0 && i - from < 6 && buf[from - 1] >= 0x30 && buf[from - 1] <= 0x39) from--;
    if (from < i) return from;
  }
  return -1;
}

// Text: UTF-8 with no control characters but tab, CR and LF. cut: more may follow.
function isText(buf, { cut = false } = {}) {
  if (buf.some((b) => (b < 0x20 && b !== 9 && b !== 10 && b !== 13) || b === 0x7f)) return false;
  try { new TextDecoder('utf-8', { fatal: true }).decode(buf, { stream: cut }); } catch { return false; }
  return true;
}

// Can the first bytes of a <size>-byte payload be "<name>#..." deflated?
// true: they are. false: they can't be. null: too few to tell.
function fileNameStart(p, size) {
  if (!p.length) return null;
  let r;
  try {
    r = zlib.inflateRawSync(p, { finishFlush: zlib.constants.Z_SYNC_FLUSH, info: true });
  } catch {
    return false;
  }
  const sep = r.buffer.indexOf(0x23);
  const name = r.buffer.subarray(0, sep === -1 ? r.buffer.length : sep);
  if (sep === 0 || name.some((b) => b < 0x20)) return false;
  if (sep > 0) return true;
  const ended = r.engine.bytesWritten < p.length || p.length >= Math.min(size, FILE_HEAD_MAX);
  return ended ? false : null;
}

// What a "<size>#" followed by `rest` is (rules 1-4): 'file', 'plain' or 'held'.
function fileVerdict(rest, size) {
  const possible = size >= MIN_FILE_BYTES && size <= MAX_RECV_FILE;
  const p = rest.subarray(0, possible ? Math.min(size, FILE_HEAD_MAX) : FILE_HEAD_MAX);
  const named = possible ? fileNameStart(p, size) : false;
  if (named) return 'file';
  const ends = [firstLineBreak(p), controlStart(rest.subarray(0, p.length + 8))].filter((i) => i !== -1 && i <= p.length);
  const line = ends.length ? p.subarray(0, Math.min(...ends)) : p;
  if (!isText(line, { cut: !ends.length })) return 'file';
  return named === null ? 'held' : 'plain';
}

function holdData() {
  afterFileTouch();
  held = {
    timer: setTimeout(() => {
      debug(`held 30 s with no new data, could be the start of a file (nothing decided): ${JSON.stringify(dataBuf.toString('utf8'))}`);
    }, HELD_NOTE_MS),
  };
}

function releaseHeld() {
  if (!held) return;
  clearTimeout(held.timer);
  held = null;
}

// ------------------------------------------------ frames cut by a burst --

// "<count> \x01..." with the count not reached (and not too long to wait for).
function controlCut(buf) {
  const m = PREFIX_RE.exec(buf.subarray(0, 12).toString('latin1'));
  return !!m && buf[m[0].length] === 1 && Number(m[1]) <= CONTROL_MAX
    && utf8BytesForUnits(buf, m[0].length, Number(m[1])) === -1;
}

function waitControl(buf) {
  afterFileTouch();
  const text = buf.toString('utf8');
  ctlWait = {
    timer: setTimeout(() => debug(`control message waiting 30 s for the rest: ${JSON.stringify(text)}`), HELD_NOTE_MS),
  };
}

function releaseControl() {
  if (ctlWait) clearTimeout(ctlWait.timer);
  ctlWait = null;
}

// A cut control frame with more bytes after it (all): do they join? Only if
// its count ends on a frame boundary (nothing, a header, or digits, as in
// rule 4) and its text is printable: valid UTF-8, \x01 first, then no code
// point below 0x20 but a CR as the last (the hello's), none from 0x7f to 0x9f.
// Bytes that can't be printable decide it before the count is reached; a
// UTF-8 sequence cut off at the end of the bytes so far waits.
function controlJoins(all) {
  const pm = PREFIX_RE.exec(all.subarray(0, 12).toString('latin1'));
  const start = pm[0].length;
  const n = utf8BytesForUnits(all, start, Number(pm[1]));
  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(all.subarray(start, n === -1 ? all.length : start + n), { stream: n === -1 });
  } catch {
    return false;
  }
  for (let i = 1; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if ((c >= 0x7f && c <= 0x9f) || (c < 0x20 && !(c === 13 && n !== -1 && i === text.length - 1))) return false;
  }
  return n === -1 || headerMayFollow(all, start + n);
}

function controlDropped(buf) {
  const pm = PREFIX_RE.exec(buf.subarray(0, 12).toString('latin1'));
  debug(`CTRL < incomplete control message dropped: ${JSON.stringify(buf.subarray(pm[0].length).toString('utf8'))}`);
}

// What the "<count> " at all's start is: { start, end } a whole frame,
// { start, wait } one still to come that may be joined, or null.
function joinedFrame(all) {
  const pm = PREFIX_RE.exec(all.subarray(0, 12).toString('latin1'));
  if (!pm) return null;
  const start = pm[0].length;
  const c = countedText(all, start, Number(pm[1]));
  if (c.bytes !== undefined) return { start, end: start + c.bytes };
  if (c.wait && (start === all.length || controlCut(all))) return { start, wait: true };
  return null; // plain, or a chat frame still cut: not joined
}

// More data after the start of a frame, partly shown (rejoin). True: still
// waiting for the rest, so nothing else is read yet.
function rejoinFrame() {
  const { buf, shown } = rejoin;
  rejoin = null;
  const all = Buffer.concat([buf, dataBuf]);
  const f = joinedFrame(all);
  if (!f) return false; // not joined: the new bytes read as they stand
  dataBuf = Buffer.alloc(0);
  if (f.wait) {
    rejoin = { buf: all, shown };
    if (all[f.start] === 1) waitControl(all);
    return true;
  }
  const text = all.subarray(f.start, f.end).toString('utf8');
  const before = buf.subarray(0, shown).toString('utf8');
  dataBuf = all.subarray(f.end);
  if (text.startsWith('\x01')) {
    debug(`"${before}" was the start of a control message`);
    onControlMessage(text.slice(1));
  } else {
    debug(`"${before}" was the start of a chat message`);
    const rest = all.subarray(Math.max(shown, f.start), f.end).toString('utf8');
    if (rest.trim()) linkChatIn(rest);
  }
  return false;
}

// The link's end (or a new link) with a frame's start remembered.
function endRejoin() {
  if (rejoin && ctlWait) controlDropped(rejoin.buf);
  rejoin = null;
  releaseControl();
}

// ------------------------------------------------------- split headers --

// Can these digits start a file's header (or be all of its number)?
function headerDigits(text) {
  return /^[1-9]\d{0,7}$/.test(text) && Number(text) <= MAX_RECV_FILE;
}

function digitsUnshown() {
  return !!split && split.shown < split.pieces.join('').length;
}

// dataBuf is only digits and the chunk is over.
function keepDigits() {
  const text = dataBuf.toString('latin1');
  if (!headerDigits(text)) return;
  if (pendingFwd || provenOrtoo) holdData(); // certainly a header's
  else if (!split) split = { pieces: [text], shown: 0, header: null };
}

// Does a whole DEFLATE stream end within buf?
function streamEnds(buf) {
  try { zlib.inflateRawSync(buf); return true; } catch { return false; }
}

// More data after remembered digits. dataBuf is those not shown yet, then the
// new bytes. True: held, as it can't be told yet.
function continueDigits() {
  const { pieces, shown } = split;
  const digits = pieces.join('');
  const unshown = digits.length - shown;
  const next = dataBuf.subarray(unshown);
  const head = next.subarray(0, 12).toString('latin1');

  if (/^\d{1,9}$/.test(head)) { // only digits again
    pieces.push(head);
    // Shown, and too far back to be part of any header now.
    while (split.shown >= pieces[0].length && pieces.join('').length - pieces[0].length >= 8) {
      split.shown -= pieces[0].length;
      pieces.shift();
    }
    return false;
  }

  const lead = /^(\d{0,8})#/.exec(head);
  if (!lead && shown && next[0] === 0x20) {
    // Digits shown, then " ": the count of a frame, if one fits. The latest chunk first.
    for (let i = pieces.length - 1; i >= 0; i--) {
      const from = pieces.slice(0, i).join('').length;
      if (from >= shown || digits.length - from > 6) continue;
      if (!joinedFrame(Buffer.concat([Buffer.from(digits.slice(from), 'latin1'), next]))) continue;
      split = null;
      rejoin = { buf: Buffer.from(digits.slice(from, shown), 'latin1'), shown: shown - from };
      return rejoinFrame();
    }
  }
  if (!lead) {
    // A whole control frame after digits not shown yet ("73", then a hello): it
    // stands alone, unless the joined count fits a frame as well.
    const fits = (buf) => {
      const m = PREFIX_RE.exec(buf.subarray(0, 12).toString('latin1'));
      if (!m || buf[m[0].length] !== 1) return false;
      const n = utf8BytesForUnits(buf, m[0].length, Number(m[1]));
      return n !== -1 && headerMayFollow(buf, m[0].length + n);
    };
    split = null;
    if (unshown && fits(next) && !fits(dataBuf)) {
      linkChatIn(digits.slice(shown));
      dataBuf = next;
    }
    return false;
  }

  // The header can start with any of the chunks: those that can be, shortest first.
  const options = [];
  for (let i = pieces.length; i >= 0; i--) {
    const from = pieces.slice(0, i).join('').length;
    const text = digits.slice(from) + lead[1];
    if (headerDigits(text) && Number(text) >= MIN_FILE_BYTES) options.push({ size: Number(text), from });
  }
  const last = options.length - 1;
  const rest = next.subarray(lead[0].length);
  const what = last < 0 ? 'plain' : fileVerdict(rest, options[last].size);
  if (what === 'held') {
    split.header = { size: options[last].size, at: unshown + lead[0].length };
    holdData();
    return true;
  }
  split = null;
  if (what === 'plain') return false; // not joined: read as it stands

  let i = 0;
  while (i < last && rest.length >= options[i].size && !streamEnds(rest.subarray(0, options[i].size))) i++;
  const choice = { digits, shown, options, i };
  const known = i === last || rest.length >= options[i].size;
  if (known) settleDigits(choice);
  dataBuf = rest;
  startRxFile(options[i].size);
  if (!known) rxFile.choice = choice; // settled once that many bytes are in
  return false;
}

// Which digits the file's header has is known: any before them are text.
function settleDigits({ digits, shown, options, i }) {
  const { from } = options[i];
  if (from > shown) linkChatIn(digits.slice(shown, from));
  if (from < shown) debug(`"${digits.slice(from, shown)}" was the start of a file`);
}

// The shorter of two possible frames is in. True: its stream goes on, so the
// header was the joined one, and more is to come.
function growRxFile() {
  const c = rxFile.choice;
  if (!c) return false;
  const last = c.options.length - 1;
  const grow = !streamEnds(Buffer.concat(rxFile.chunks));
  if (grow) rxFile.size = c.options[++c.i].size;
  if (!grow || c.i === last) {
    rxFile.choice = null;
    settleDigits(c);
  }
  return grow;
}

// The link is ending with data held: lines of text if there is a whole line and
// all of it is text. Else the start of a file, which the caller then reports as
// incomplete: with no line break it can't be told from a file cut short.
function settleHeld() {
  if (rxFile && rxFile.choice) {
    settleDigits(rxFile.choice);
    rxFile.choice = null;
  }
  if (!held) return;
  releaseHeld();
  const header = split && split.header;
  split = null;
  const buf = dataBuf;
  dataBuf = Buffer.alloc(0);
  if (/^\d+$/.test(buf.toString('latin1')) || (firstLineBreak(buf) !== -1 && isText(buf))) {
    debug('held data at the link\'s end is all text; showing it');
    for (const line of buf.toString('utf8').split(/\r\n|\r|\n/)) if (line.trim()) linkChatIn(line);
    return;
  }
  const m = header ? null : FILE_PREFIX_RE.exec(buf.subarray(0, 12).toString('latin1'));
  startRxFile(header ? header.size : Number(m[1]));
  const payload = buf.subarray(header ? header.at : m[0].length);
  rxFile.chunks.push(payload);
  rxFile.got = payload.length;
}

// A chat line received on the link.
function linkChatIn(text) {
  afterFileTouch();
  addLog('rx', text, { peer: state.peer });
}

// ------------------------------------------------- drain after DISCONNECTED --
//
// Received data and the DISCONNECTED line come over different sockets, so the
// last data bytes can arrive AFTER DISCONNECTED (VardeFM's docs: keep reading
// the data port ~0.5 s). So DISCONNECTED doesn't tear down at once: the peer
// and any file/text in progress are kept and data is still processed normally.
// finishDrain() runs DRAIN_QUIET_MS after the last data (or after DISCONNECTED
// if none comes), at most DRAIN_MAX_MS after DISCONNECTED; immediately if a new
// CONNECTED arrives or the modem link itself drops.
const DRAIN_QUIET_MS = 500;
const DRAIN_MAX_MS = 2000;
let drain = null; // { peer, active, startedAt, bytes, quietTimer, maxTimer }

function startDrain() {
  if (drain) { debug('DISCONNECTED again while draining; ignored'); return; }
  afterFileCancel('DISCONNECTED');
  // calling: a call of ours that never connected (no "Disconnected" line for it).
  drain = { peer: state.peer, active: state.session !== 'idle', calling: state.session === 'connecting', startedAt: Date.now(), bytes: 0 };
  drain.quietTimer = setTimeout(() => finishDrain('quiet'), DRAIN_QUIET_MS);
  drain.maxTimer = setTimeout(() => finishDrain('time limit'), DRAIN_MAX_MS);
  debug(`DISCONNECTED: draining data port (peer=${drain.peer || 'none'}, `
    + `${rxFile ? `file in progress ${rxFile.got} of ${rxFile.size} bytes` : held ? 'data held (text or a file)' : 'no file in progress'}, `
    + `${dataBuf.length} bytes buffered)`);
  // Keep the peer; 'disconnecting' stops sends and auto-disconnect meanwhile.
  setState({ session: state.session === 'idle' ? 'idle' : 'disconnecting', buffer: 0 });
}

function finishDrain(why) {
  const d = drain;
  if (!d) return;
  drain = null;
  clearTimeout(d.quietTimer);
  clearTimeout(d.maxTimer);
  debug(`drain finished (${why}) after ${Date.now() - d.startedAt} ms: ${d.bytes} bytes received during drain`
    + `${rxFile ? `; file still incomplete (${rxFile.got} of ${rxFile.size} bytes)` : ''}`);

  settleHeld();
  if (rxFile) {
    const f = rxFile;
    rxFile = null;
    addLog('sys', `File ${partialFileName(f)} incomplete: received ${f.got} of ${f.size} bytes, discarded`);
    deliveries.update(f.deliveryId, { name: partialFileName(f), status: f.stoppedByUs ? 'stoppedbyyou' : 'incomplete' });
  }
  clearTimeout(partialTimer);
  pendingFwd = null; // the link's end drops a FWD, with no NACK
  endRejoin();
  if (dataBuf.length) flushPartial(); // shown with the peer still attached
  rejoin = null;
  split = null;
  provenOrtoo = false;

  const end = linkEnd && linkEnd.cause ? linkEnd : null; // VardeFM: how it ended
  linkEnd = null;
  abortTransfers('link disconnected', { end });
  dataBuf = Buffer.alloc(0);
  const c = d.calling ? endCall() : null;
  if (d.calling) callFailed(c || { target: d.peer || '?', startedAt: d.startedAt, clearSeen: true });
  else if (d.active) addLog('sys', `Disconnected${d.peer ? ` from ${d.peer}` : ''}`);
  // A ping's link: ours after the result came (closing), the peer's Disc, or lost.
  if (pingJob && pingJob.phase !== 'calling' && !pingJob.end) {
    pingJob.end = pingJob.phase === 'closing' ? 'done' : end && end.cause === 'lost' ? 'lost' : end && end.cause !== 'peer' ? 'stopped' : 'peer';
  }
  endSnrSession(d.active && !d.calling ? d.peer : null);
  pingClear('the link ended'); // (endSnrSession has given its line)
  setState({ session: 'idle', peer: null, buffer: 0 });
  relayOnLinkEnded(d.peer);
}

// The filename leads the compressed payload, so a partial file usually still
// yields it; "incoming file" if not.
function partialFileName(f) {
  try {
    const head = zlib.inflateRawSync(Buffer.concat(f.chunks), { finishFlush: zlib.constants.Z_SYNC_FLUSH });
    const sep = head.indexOf(0x23);
    if (sep > 0) return safeFilename(head.subarray(0, sep).toString('utf8'));
  } catch { /* not decodable */ }
  return f.name;
}

let lastDataInAt = 0; // last data-port bytes received (relay hang-up waits for quiet)

function onDataData(chunk) {
  lastDataInAt = Date.now();
  if (drain) {
    drain.bytes += chunk.length;
    clearTimeout(drain.quietTimer);
    drain.quietTimer = setTimeout(() => finishDrain('quiet'), DRAIN_QUIET_MS);
    debug(`DATA < ${chunk.length} bytes during drain (${drain.bytes} so far)`);
  }
  if (!rxFile) debugData('<', chunk);
  clearTimeout(partialTimer);
  releaseHeld(); // looked at again, with the new bytes
  const cutCtl = ctlWait && (rejoin ? rejoin.buf : dataBuf); // a control frame cut short (P1), its bytes so far
  releaseControl();
  dataBuf = dataBuf.length ? Buffer.concat([dataBuf, chunk]) : chunk;
  if (cutCtl && !controlJoins(Buffer.concat([cutCtl, chunk]))) {
    // Not its rest: dropped, and the new bytes read on their own.
    if (pendingFwd) dropFwd('what came after it was incomplete');
    controlDropped(cutCtl);
    rejoin = null;
    dataBuf = chunk; // all that came before was the cut frame
  }
  let numbered = false; // what is left is plain text that starts with a number
  const waiting = (split && continueDigits()) || (rejoin && rejoinFrame());

  while (!waiting && dataBuf.length) {
    numbered = false;
    if (rxFile) {
      const take = Math.min(rxFile.size - rxFile.got, dataBuf.length);
      rxFile.chunks.push(dataBuf.subarray(0, take));
      rxFile.got += take;
      dataBuf = dataBuf.subarray(take);
      if (rxFile.got >= rxFile.size && !growRxFile()) finishRxFile();
      else setState({ transfer: { direction: 'rx', name: rxFile.name, size: rxFile.size, done: rxFile.got } });
      continue;
    }

    const head = dataBuf.subarray(0, 12).toString('latin1');
    // Before any of it is handled: the NACK must go ahead of any ACK of what follows.
    if (pendingFwd && !mayFollowFwd(dataBuf, head)) dropFwd('something else came right after it');

    let textFrom = 0; // a plain line starting with a number: where its text does

    // "<length>#", if a file: the next <length> bytes are its DEFLATE payload.
    const fm = FILE_PREFIX_RE.exec(head);
    if (fm) {
      const len = Number(fm[1]);
      const rest = dataBuf.subarray(fm[0].length);
      const what = pendingFwd ? 'file' : fileVerdict(rest, len); // right after a FWD: no guessing
      if (what === 'held') { holdData(); break; }
      if (what === 'file') {
        dataBuf = rest;
        if (len > MAX_RECV_FILE) {
          addLog('sys', `Incoming file too large (${fmtBytes(len)}); ignored`);
          continue;
        }
        startRxFile(len);
        continue;
      }
      textFrom = fm[0].length;
    }

    // "<count> <text>", where the count fits: take exactly <count> characters, strip the prefix.
    const pm = PREFIX_RE.exec(head);
    if (pm) {
      const start = pm[0].length;
      const c = countedText(dataBuf, start, Number(pm[1]));
      if (c.wait) break; // rest of the message still on its way
      if (!c.plain) {
        const text = dataBuf.subarray(start, start + c.bytes).toString('utf8');
        dataBuf = dataBuf.subarray(start + c.bytes);
        if (text.startsWith('\x01')) { onControlMessage(text.slice(1)); continue; } // never shown as chat
        if (text.trim()) linkChatIn(text);
        continue;
      }
      textFrom = start;
    }
    if (textFrom) {
      // Plain text, number and all: up to a control frame, else on as any plain line.
      numbered = true;
      const brk = firstLineBreak(dataBuf);
      const ctl = controlStart(dataBuf.subarray(textFrom, brk === -1 ? dataBuf.length : brk));
      if (ctl !== -1) {
        linkChatIn(dataBuf.subarray(0, textFrom + ctl).toString('utf8'));
        dataBuf = dataBuf.subarray(textFrom + ctl);
        continue;
      }
    }
    if (/^\d{1,9}$/.test(head)) break; // count digits arrived, the " " or "#" hasn't yet

    const i = firstLineBreak(dataBuf);
    if (i === -1) {
      // No line end yet; guard against a peer streaming endless unterminated data.
      if (dataBuf.length > 64 * 1024) {
        linkChatIn(dataBuf.toString('utf8'));
        dataBuf = Buffer.alloc(0);
      }
      break;
    }

    const line = dataBuf.subarray(0, i).toString('utf8');
    // Treat CR LF as one line ending.
    const crlf = dataBuf[i] === 13 && dataBuf[i + 1] === 10;
    dataBuf = dataBuf.subarray(i + (crlf ? 2 : 1));
    if (line.trim()) linkChatIn(line);
  }

  if (dataBuf.length && dataBuf.length <= 8 && !rxFile && !held) keepDigits();
  if (dataBuf.length && !rxFile && !held && controlCut(dataBuf)) waitControl(dataBuf);
  else if (dataBuf.length && !rxFile && !held) {
    const framed = !numbered && /^\d{1,9}( |$)/.test(dataBuf.subarray(0, 12).toString('latin1'));
    partialTimer = setTimeout(flushPartial, framed ? FRAMED_WAIT_MS : PARTIAL_FLUSH_MS);
  }
}

// ----------------------------------------------------------- file receive --

// Where to cut `text` at UTF-16 index `at`, never inside a character: one
// back if `at` falls between the two halves of a surrogate pair (an emoji),
// which would put half of it on the air (EF BF BD). Any other `at` as it is.
function charCut(text, at) {
  const hi = text.charCodeAt(at - 1);
  const lo = text.charCodeAt(at);
  return hi >= 0xd800 && hi <= 0xdbff && lo >= 0xdc00 && lo <= 0xdfff ? at - 1 : at;
}

function safeFilename(name) {
  const clean = path.basename(String(name).replace(/\\/g, '/'))
    .replace(/[\x00-\x1f<>:"/\\|?*]/g, '_')
    .replace(/^[.\s]+|[.\s]+$/g, '');
  const base = clean.slice(0, charCut(clean, 120));
  return base || 'file';
}

function uniquePath(dir, name) {
  const ext = path.extname(name);
  const stem = name.slice(0, name.length - ext.length);
  let candidate = path.join(dir, name);
  for (let n = 1; fs.existsSync(candidate); n++) candidate = path.join(dir, `${stem} (${n})${ext}`);
  return candidate;
}

// Copy of a file Ortoo sends, in <downloadDir>Sent. Returns its path, or null
// (with a warning in the display) if it could not be saved.
function saveSentCopy(name, data) {
  const dir = path.join(String(settings.downloadDir), 'Sent');
  try {
    fs.mkdirSync(dir, { recursive: true });
    const dest = uniquePath(dir, name);
    fs.writeFileSync(dest, data, { flag: 'wx' });
    debug(`sent copy: ${dest}`);
    return dest;
  } catch (err) {
    debug(`sent copy: could not save ${name} in ${dir}: ${err.message}`);
    addLog('sys', `Warning: could not save a copy of ${name} in ${dir} (${err.code || err.message}); the file is still being sent`);
    return null;
  }
}

function fmtBytes(n) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(2)} MB`;
}

// The filename is inside the compressed payload, so it isn't known until the
// whole file has arrived. `size` here is the compressed length on the wire.
// A \x01FWD envelope just before the frame (pendingFwd) travels with it.
function startRxFile(size) {
  const fwd = pendingFwd;
  pendingFwd = null;
  afterFileTouch();
  let dl = null;
  if (!fwd) dl = deliveries.add({ dir: 'rx', peer: state.peer || null, name: 'incoming file', size: null, status: 'receiving' });
  else if (fwd.role === 'relay') dl = deliveries.add({ dir: 'relay', peer: fwd.origin, to: fwd.dest, hop: fwd.nextHop, name: 'incoming file', size: null, status: 'receiving' });
  else if (fwd.role === 'dest') dl = deliveries.add({ dir: 'rx', peer: fwd.origin, via: fwd.via, name: 'incoming file', size: null, status: 'receiving' });
  // fwd.role 'reject': refused (NACK already sent); the frame is read and dropped.
  rxFile = { name: 'incoming file', size, got: 0, chunks: [], deliveryId: dl && dl.id, fwd };
  debug(`file transfer starting: ${size} compressed bytes`);
  addLog('sys', `Receiving a file (${fmtBytes(size)} compressed) from ${state.peer || 'peer'}…`);
  if (size === 0) finishRxFile();
  else setState({ transfer: { direction: 'rx', name: rxFile.name, size, done: 0 } });
}

function finishRxFile() {
  const f = rxFile;
  rxFile = null;
  afterFileTouch();
  setState({ transfer: null });

  let name;
  let content;
  try {
    const { buffer: payload, engine } = zlib.inflateRawSync(Buffer.concat(f.chunks), { info: true });
    // inflateRawSync ignores bytes after the end of the stream. After a FWD they
    // mean it isn't the frame that was announced.
    if (f.fwd && engine.bytesWritten !== f.size) {
      throw new Error(`only ${engine.bytesWritten} of its ${f.size} bytes are the compressed file`);
    }
    const sep = payload.indexOf(0x23); // '#': filename ends at the first one
    if (sep === -1) throw new Error('no filename separator in payload');
    name = safeFilename(payload.subarray(0, sep).toString('utf8'));
    content = payload.subarray(sep + 1);
    debug(`file decoded: "${name}" ${content.length} bytes (from ${f.size} compressed)`);
  } catch (err) {
    if (f.fwd && f.fwd.role === 'reject') return debug(`refused relay file not decodable (${err.message}); dropped`);
    debug(`file decode failed: ${err.message}; first bytes: ${Buffer.concat(f.chunks).subarray(0, 32).toString('hex')}`);
    addLog('sys', `Received a file (${fmtBytes(f.size)}) but could not decode it: ${err.message}`);
    const shownName = partialFileName(f);
    const nacked = sendControl(`NACK DECODE ERROR ${shownName}`);
    deliveries.update(f.deliveryId, { name: shownName, status: nacked ? 'nacked' : 'failed', reason: 'DECODE ERROR' });
    return;
  }

  if (f.fwd) {
    const done = relayReceivedFile(f, name, content);
    if (done) return;
  }

  // Received as the destination of a relayed file: "from <origin> via <relays>".
  const fromText = f.fwd ? `${f.fwd.origin} via ${f.fwd.via.join(', ')}` : (state.peer || 'peer');
  let dest;
  try {
    fs.mkdirSync(settings.downloadDir, { recursive: true });
    dest = uniquePath(settings.downloadDir, name);
    fs.writeFileSync(dest, content);
  } catch (err) {
    addLog('sys', `Received file ${name} but could not save it: ${err.message}`);
    const nacked = sendControl(`NACK SAVE FAILED ${name}`);
    deliveries.update(f.deliveryId, { name, size: content.length, status: nacked ? 'nacked' : 'failed', reason: 'SAVE FAILED' });
    return;
  }

  // The display line carries the delivery id, so a click on the file name
  // opens the quick view without parsing the text.
  const fileRef = { file: dest, delivery: f.deliveryId, fileName: name };
  // The sender waits for this. Receiving a file never disconnects ("Disconnect after my file is delivered").
  const ack = `ACK ${crc32Hex(content)} ${content.length} ${name}`;
  let sent;
  if (snrReplyPending()) {
    // An incoming call, our hello held (the file came with the caller's \x01): hello and first report go now, after the ACK, in one write.
    oneWrite(() => { sent = sendControl(ack); if (sent) snrReplyWithAck(); });
  } else if (snrAnswerPending()) {
    // A reply to the peer's report still waiting: it rides with the ACK, in one write.
    oneWrite(() => { sent = sendControl(ack); if (sent && sendSnrReport('with the ACK')) debug('S/N: held write (reply) released by our ACK, +0 ms after it'); });
  } else {
    // Our report rides in the ACK's write (skipped during transfers, and when
    // one of ours just went: SNR_ACK_RECENT_MS). A report held by the file
    // (reportDue: the first after a lone hello) goes now.
    const held = !!(snrSess && snrSess.reportDue);
    oneWrite(() => {
      sent = sendControl(ack);
      if (sent && sendSnrReport('with the ACK') && held) debug('S/N: held write (report) released by our ACK, +0 ms after it');
    });
  }
  if (f.fwd) relay.seen.set(f.fwd.msgid, { role: 'dest', from: f.fwd.from, origin: f.fwd.origin, deliveryId: f.deliveryId });
  deliveries.update(f.deliveryId, { name, size: content.length, path: dest, status: sent ? 'saved' : 'savedunconfirmed' });
  addLog('sys', `Received file ${name} (${fmtBytes(content.length)}) from ${fromText}, saved to ${dest}, `
    + `${sent ? 'confirmation sent' : 'confirmation NOT sent (link down)'}`, fileRef);
}

// VARA Chat file frame: "<length>#" + rawDEFLATE("<filename>#" + bytes).
// '#' ends the filename on the far side, so it can't appear inside one.
function encodeFileFrame(name, data) {
  const safeName = name.replace(/#/g, '_');
  const payload = zlib.deflateRawSync(Buffer.concat([Buffer.from(`${safeName}#`, 'utf8'), data]));
  return { safeName, frame: Buffer.concat([Buffer.from(`${payload.length}#`, 'latin1'), payload]) };
}

// -------------------------------------------------------------- file send --

// VARA reports BUFFER <n> (bytes still waiting to go over the air) whenever its
// transmit buffer changes. A sent file is finished when the buffer, having
// filled up, drains back to 0.
// Bytes of our file the peer acknowledged, by a BUFFER count (default: the last
// one while connected). BUFFER counts everything of ours in the modem, the link's
// hello and S/N reports too, so it can be above the file's size: never below 0.
function txAcked(f, buffer = f.lastBuffer) {
  return f.size - Math.min(f.size, buffer ?? f.size);
}
function onBuffer(n) {
  const patch = { buffer: n };
  const was = state.buffer;
  if (txFile) {
    if (n > 0) {
      txFile.sawBuffer = true;
      if (!drain && state.session !== 'idle') txFile.lastBuffer = n; // the last count while connected
      patch.transfer = { direction: 'tx', name: txFile.name, size: txFile.size, done: txAcked(txFile, n) };
    } else if (txFile.sawBuffer) {
      // VardeFM reports BUFFER 0 whenever there is no session (vardefm-link
      // lib.rs:437-445), just after DISCONNECTED too: not "sent". While
      // connected, 0 means the peer's modem acknowledged everything.
      if (drain || state.session === 'idle') {
        debug(`BUFFER 0 after DISCONNECTED: "${txFile.name}" not finished (${txAcked(txFile)} of ${txFile.size} bytes acknowledged)`);
        setState(patch);
        return;
      }
      setState(patch);
      return finishTxFile();
    }
  }
  setState(patch);
  // Our data all acknowledged: a hello / report / reply held by it goes in the
  // reply slot after the peer's burst that acknowledged it. BUFFER comes on the
  // command port, that burst's data on the data port, in no set order: wait
  // BUFFER_DATA_WAIT_MS for it, so a file starting in it holds the write for
  // the file's ACK (snrBusy) instead of going out ahead of it. s.bufferWait
  // while it runs: the 1 s tick sends nothing then (snrTick).
  if (n === 0 && was > 0 && snrSess) {
    const s = snrSess;
    const at = Date.now();
    clearTimeout(s.bufferWait);
    s.bufferWait = setTimeout(() => { s.bufferWait = null; if (snrSess === s) snrFlush({ rel: { by: 'BUFFER 0', at } }); }, BUFFER_DATA_WAIT_MS);
  }
}

// A sent file's name in a display line links to the quick view, when Ortoo
// knows where the file is (its Sent copy; see /api/sendfile).
function sentRef(deliveryId, fileName) {
  const e = deliveries.get(deliveryId);
  return e && e.path ? { delivery: deliveryId, fileName } : {};
}

function finishTxFile() {
  const f = txFile;
  clearTimeout(f.fallback);
  txFile = null;
  setState({ transfer: null });
  afterFileTouch();
  // relayItem: a store-and-forward queue item (relay engine below).
  const e = { name: f.name, crc: f.crc, size: f.origSize, peer: state.peer || 'peer', deliveryId: f.deliveryId, relayItem: f.relayItem };
  if (!e.relayItem) addLog('sys', `File ${f.name} sent (${fmtBytes(f.origSize ?? f.size)}), waiting for confirmation from ${e.peer}…`, sentRef(f.deliveryId, f.name));
  e.timer = setTimeout(() => {
    awaitingConfirm = awaitingConfirm.filter((x) => x !== e);
    debug(`CTRL: no confirmation for "${e.name}" within ${CONFIRM_TIMEOUT_MS / 1000} s`);
    afterFileFailed(e);
    if (e.relayItem) return relayFail(`no confirmation from ${e.peer}`);
    addLog('sys', `? ${e.name}: no confirmation from ${e.peer}`, { tone: 'warn', ...sentRef(e.deliveryId, e.name) });
    deliveries.update(e.deliveryId, { status: 'noconfirm' });
    return undefined; // stays connected: not delivered
  }, CONFIRM_TIMEOUT_MS);
  awaitingConfirm.push(e);
  if (e.relayItem) {
    if (relayJob) relayJob.phase = 'awaiting';
    relayRow(relay.get(e.relayItem), { status: 'awaiting' });
  } else {
    deliveries.update(f.deliveryId, { status: 'awaiting' });
  }
}

// ------------------------------------------- in-session file confirmation --
//
// The receiver of a file answers over the same ARQ link, as an ordinary
// chat-framed message whose text starts with \x01 (never shown as chat):
//   \x01ACK <crc32hex> <size> <filename>     crc32/size of the ORIGINAL bytes
//   \x01NACK <reason> <filename>             reason: DECODE ERROR | SAVE FAILED
// The sender keeps each fully sent file in awaitingConfirm until its ACK/NACK
// arrives, CONFIRM_TIMEOUT_MS passes, or the link ends (abortTransfers).

let awaitingConfirm = []; // { name, crc, size, peer, timer }, oldest first

function crc32Hex(buf) { return zlib.crc32(buf).toString(16).padStart(8, '0'); }

function sendControl(text) {
  if (!dataSock) { debug(`CTRL > not sent (no data link): ${text}`); return false; }
  debug(`CTRL > ${text.replace(/\r$/, '')}`);
  sendLine(`\x01${text}`);
  return true;
}

// The awaiting entry for `name`. Our own BUFFER 0 can come after the
// receiver's reply, so a reply for the file still marked as sending first
// completes that send.
function takeAwaiting(name, { oldestIfNoMatch = false } = {}) {
  const find = () => {
    const i = awaitingConfirm.findIndex((e) => e.name === name);
    return i !== -1 || !oldestIfNoMatch ? i : (awaitingConfirm.length ? 0 : -1);
  };
  let i = find();
  if (i === -1 && txFile && (txFile.name === name || oldestIfNoMatch)) { finishTxFile(); i = find(); }
  if (i === -1) return null;
  const [e] = awaitingConfirm.splice(i, 1);
  clearTimeout(e.timer);
  afterFileTouch();
  return e;
}

function onControlMessage(text) {
  if (snrSess) snrSess.heardThisSession = true; // an incoming call: our hello may go now (snrFlush)
  handleControlMessage(text.replace(/[\r\n]+$/, '')); // the hello ends in CR (see "Ortoo peers")
  // A peer just proven Ortoo, or a report to answer: hello / S/N now, once
  // nothing is in flight. After the rest of this chunk is read, so a file that
  // starts in the same burst holds it for the file's ACK write (snrBusy).
  const s = snrSess;
  const at = Date.now();
  setImmediate(() => { if (s && snrSess === s) snrFlush({ rel: { by: 'chunk', at } }); });
}

// An incoming link's caller sends its \x01VIA with its hello when the link is routed
// (onConnected's caller side), so a hello with no VIA in the rest of its chunk means a
// direct link, for the Stop waits (stopHops). A VIA that still comes later wins.
function helloRoute() {
  if (linkOutgoing || helloDirect || state.session !== 'connected' || state.route.length) return;
  const s = snrSess;
  setImmediate(() => {
    if (snrSess !== s || linkOutgoing || helloDirect || state.session !== 'connected' || state.route.length) return;
    helloDirect = true;
    debug(`Stop waits: ${state.peer}'s hello came with no VIA: a direct link`);
  });
}

function handleControlMessage(text) {
  debug(`CTRL < ${text}`);
  provenOrtoo = true; // not a peer only remembered: one that did so on this link
  peerIsOrtoo(`sent ${JSON.stringify(text.length > 30 ? `${text.slice(0, 30)}…` : text)}`); // only Ortoo sends \x01 messages

  // S/N exchange (see "S/N reports").
  const sn = /^SNR (-?\d{1,3}(?:\.\d)?)$/.exec(text);
  if (sn) return onPeerSnr(Number(sn[1]));
  if (/^ORTOO(?: |$)/.test(text)) { helloRoute(); return undefined; } // hello: peerIsOrtoo() above did the work
  // The caller's path to us on a VardeFM routed session (see onPeerVia).
  const via = /^VIA ([A-Z0-9-]{3,10}(?:,[A-Z0-9-]{3,10})?)$/i.exec(text);
  if (via) return onPeerVia(via[1].split(',').map(upperCall));

  // Store-and-forward envelope and notices (relay engine below).
  let m = FWD_RE.exec(text);
  if (m) return onFwd(m[1], m[2].toUpperCase(), m[3].toUpperCase(), m[4]);
  m = /^DLV (\S+) (\S+) ([0-9a-f]{1,8}) (\S+)$/i.exec(text);
  if (m) return onNotice({ kind: 'dlv', msgid: m[1], dest: m[2].toUpperCase(), crcHex: m[3].toLowerCase(), utc: m[4] });
  m = /^UND (\S+) (.+)$/.exec(text);
  if (m) return onNotice({ kind: 'und', msgid: m[1], reason: m[2] });
  m = /^ACK (DLV|UND) (\S+)$/.exec(text);
  if (m) return onNoticeAck(m[1].toLowerCase(), m[2]);
  m = /^NACK (RELAY DISABLED|MISROUTED|RELAY FAILED)$/.exec(text);
  if (m) {
    // Sent in answer to our FWD, possibly before our own BUFFER 0.
    const e = takeAwaiting(null, { oldestIfNoMatch: true });
    if (e) afterFileFailed(e);
    if (!e || !e.relayItem) return debug(`CTRL: NACK ${m[1]} with no relayed file awaiting confirmation; ignored`);
    return relayRefused(e, m[1]);
  }

  m = /^ACK ([0-9a-f]{1,8}) (\d+) (.+)$/i.exec(text);
  if (m) {
    const e = takeAwaiting(m[3]);
    if (!e) return debug(`CTRL: ACK for "${m[3]}", which is not awaiting confirmation; ignored`);
    const matches = parseInt(m[1], 16) === e.crc && Number(m[2]) === e.size;
    if (!matches) afterFileFailed(e);
    if (e.relayItem) return relayHopAck(e, matches, m[1].toLowerCase());
    if (matches) {
      const at = hhmm();
      addLog('sys', `✓ Delivered: ${e.name}, confirmed by ${e.peer} at ${at}`, { tone: 'ok', ...sentRef(e.deliveryId, e.name) });
      deliveries.update(e.deliveryId, { status: 'delivered', at });
      rememberSendTo(e.peer);
      afterFileStart();
    } else {
      debug(`CTRL: "${e.name}" sent crc ${e.crc.toString(16).padStart(8, '0')} size ${e.size}; peer has crc ${m[1]} size ${m[2]}`);
      addLog('sys', `✗ ${e.name}: ${e.peer} received a different file (checksum mismatch)`, { tone: 'fail', ...sentRef(e.deliveryId, e.name) });
      deliveries.update(e.deliveryId, { status: 'mismatch' });
    }
    return undefined;
  }

  m = /^NACK (DECODE ERROR|SAVE FAILED|\S+) (.+)$/.exec(text);
  if (m) {
    // A file that failed to decode may not have a readable name: ARQ delivers
    // in order, so it is then the oldest file awaiting confirmation.
    const e = takeAwaiting(m[2], { oldestIfNoMatch: true });
    if (!e) return debug(`CTRL: NACK for "${m[2]}", which is not awaiting confirmation; ignored`);
    afterFileFailed(e);
    if (e.relayItem) return relayFail(`${e.peer} answered NACK ${m[1]}`);
    addLog('sys', `✗ ${e.name} rejected by ${e.peer}: ${m[1]}`, { tone: 'fail', ...sentRef(e.deliveryId, e.name) }); // stays connected so it can be resent
    deliveries.update(e.deliveryId, { status: 'rejected', reason: m[1] });
    return undefined;
  }

  return debug('CTRL: unknown control message; ignored');
}

// end: how a VardeFM link ended (linkEndClassify; null otherwise).
function abortTransfers(reason, { sendNack = true, end = null } = {}) {
  afterFileCancel(reason);
  let relayLost = false; // a queued item was in flight: it goes back in the queue
  let stoppedRelay = false; // VardeFM: our Stop on a file relayed for another station (retried; its own log line)
  for (const e of awaitingConfirm) {
    clearTimeout(e.timer);
    if (e.relayItem) { relayLost = true; continue; }
    addLog('sys', `? ${e.name}: no confirmation (link lost)`, { tone: 'warn', ...sentRef(e.deliveryId, e.name) });
    deliveries.update(e.deliveryId, { status: 'linklost' });
  }
  awaitingConfirm = [];
  if (txFile) {
    const f = txFile;
    clearTimeout(f.fallback);
    txFile = null;
    if (end && (end.cause === 'stop' || end.cause === 'peer') && parkTxFile(f, end.cause, end.by, end.stop)) {
      // parked (or, relayed for another station, given up)
    } else if (f.relayItem) {
      relayLost = true;
      stoppedRelay = !!end && end.cause === 'stop';
    } else {
      const why = end && end.cause === 'lost' ? 'link lost' : reason; // VardeFM: the link really lost
      addLog('sys', `File ${f.name} not completed: ${why}`, sentRef(f.deliveryId, f.name));
      deliveries.update(f.deliveryId, { status: 'notcompleted', reason: why });
    }
  }
  if (relayJob && relayJob.phase !== 'calling' && (relayLost || relayJob.item.kind !== 'file')) relayFail(reason, { stopped: stoppedRelay });
  if (rxFile) {
    addLog('sys', `Incoming file ${rxFile.name} incomplete (${fmtBytes(rxFile.got)} of ${fmtBytes(rxFile.size)}): ${reason}. Discarded.`);
    deliveries.update(rxFile.deliveryId, { name: partialFileName(rxFile), status: rxFile.stoppedByUs ? 'stoppedbyyou' : 'incomplete' });
    rxFile = null;
  }
  if (state.transfer) setState({ transfer: null });
}

// A file of ours cut off by our Stop (cause 'stop': "Cancelled") or by the
// peer's (cause 'peer', by: "Stopped by <call>"): parked in the queue, never
// tried by itself; Deliveries offers Retry now (and Cancel when stopped by the
// peer). A file sent on the link gets a queue item here, so Retry now calls
// that station again (through the same digipeaters) and sends it the same way.
// A file relayed for another station: our Stop leaves it to the queue as
// before (false); stopped by the next station, it is undeliverable at once and
// the notice goes back. Returns false when nothing was done. how: what we
// pressed (linkEnd.stop): 'Stop' (the file's own Stop, /api/abort) or 'Force
// disconnect', named in the message line.
function parkTxFile(f, cause, by, how) {
  const item = f.relayItem ? relay.get(f.relayItem) : null;
  if (f.relayItem && (!item || (!item.own && cause === 'stop'))) return false;
  if (relayJob && f.relayItem && relayJob.item.id === f.relayItem) { clearTimeout(relayJob.timer); relayJob = null; }
  if (item && !item.own) { relayGiveUp(item, `stopped by ${by}`, 1); return true; }
  const parked = cause === 'stop' ? 'cancelled' : 'stopped';
  const fields = { status: 'parked', parked, stoppedBy: by || null, nextAt: 0 };
  let it = item;
  if (it) relay.update(it.id, fields);
  else if (f.data) {
    it = relay.add({
      kind: 'file', own: true, msgid: newMsgId(), origin: myCall(), dest: f.peer, route: [], digis: f.digis || [],
      nextHop: f.peer, prevHop: null, name: f.name, size: f.origSize, crc: f.crc, deliveryId: f.deliveryId, sends: 1, ...fields,
    }, f.data);
    debug(`relay: "${f.name}" sent on the link to ${f.peer}${it.digis.length ? ` via ${it.digis.join(',')}` : ''} parked as item ${it.id} (Retry now)`);
  }
  deliveries.update(f.deliveryId, { status: parked, by: by || undefined, parked: !!it, hop: it ? it.nextHop : undefined, nextAt: null });
  if (cause === 'stop') {
    addLog('sys', `${f.name}: cancelled (${typeof how === 'string' ? how : 'Stop'})`, sentRef(f.deliveryId, f.name));
  } else {
    const kb = (n) => (Math.max(0, n) / 1024).toFixed(1);
    addLog('sys', `${f.name}: stopped by ${by} (about ${kb(txAcked(f))} of ${kb(f.size)} KB acknowledged); not retried.`
      + `${it ? ' Retry now is in Deliveries.' : ''}`, { tone: 'warn', ...sentRef(f.deliveryId, f.name) });
  }
  return true;
}
// A parked item's row status ("Cancelled" / "Stopped by").
const parkedRowStatus = (item) => (item.parked === 'stopped' ? 'stopped' : 'cancelled');

// ------------------------------------------------------------- S/N reports --
//
// After every modem connection:
//   CHAT ON        the modem reports "SN <dB>" after each burst of our own session
//   UNPROTO SN ON  and "UNPROTO SN <dB> <crc32> …" after each received Unproto
//                  burst (CQ / broadcast / beacon frames on the KISS port)
// (vardeFM docs/PROTOCOL.md §4.1, §4.2, §4.5). An older VardeFM answers WRONG
// to UNPROTO SN ON; broadcast readings are then just not available.
//
// "I hear them", session: short control bursts (acks, polls) read a few dB
// lower than data bursts, so the value shown is the highest reading of the
// last SNR_SMOOTH_MS (failing that, the latest of the last SNR_HISTORY_MS).
//
// "I hear them", broadcasts: each KISS frame is matched to a reading by the
// CRC-32 of its bytes (type byte first, unescaped, no FENDs: what onKissData
// calls `frame`), oldest unused entry first, within UNPROTO_SN_WINDOW_MS
// either way (the two sockets are not ordered). The reading belongs to the
// station that transmitted that copy: the source, or for a digipeated copy
// the last digipeater with the H bit set. Unmatched readings are dropped.
//
// "They hear me": with a peer known to run Ortoo, every SNR_REPORT_MS our
// smoothed RX value goes to the peer as an in-session control message
//   \x01SNR <dB>        e.g. "9 \x01SNR 14.2": 11 bytes on the data port
// Not while a file (or a relay FWD) is in flight either way, a sent file
// awaits its ACK, or our modem buffer holds data: the report would queue
// behind the file. After we ACK a received file, one goes in the same burst.
//
// Ortoo peers: any other program shows a \x01 message as text, so reports go
// only to a peer known to run Ortoo, i.e. it has sent us a control message,
// in this session or an earlier one (such callsigns are remembered in
// settings.ortooPeers). The hello
//   \x01ORTOO 1<CR>     (protocol version 1): "9 \x01ORTOO 1\r", 11 bytes
// goes at connect only on a call WE placed (manual Connect, Send File, relay
// calls), to a remembered peer or not, so two Ortoos that never met find each
// other even in a chat-only session. It waits for the session's first SN line
// (VardeFM sends one right after CONNECTED, the connect burst's reading), at
// most HELLO_SN_WAIT_MS, so that to a remembered peer it carries our first
// report in the same write: one burst, and nothing else of ours until the next
// report SNR_REPORT_MS later (a separate first report keyed up just as the
// answerer's hello did). Any other data of ours sends it at once, first.
// On an incoming call we stay quiet, even to a remembered peer, until the
// caller sends a \x01 message of its own in this session (a Pat or VARA
// Chat-style caller gets nothing); then our hello and first report go at once,
// in one write, so the modem sends them in its reply slot right after the
// caller's burst (VardeFM answers a received frame 0.2 s after it, before the
// caller's own retry timer runs out; a write 1.5 s later keyed up on top of
// the caller's next burst, and the two retried in lockstep on air). If the
// burst's SN line isn't in yet they wait for it, at most HELLO_SN_WAIT_MS, so
// the report goes with the hello. A peer that never answers the hello stays unknown
// and gets nothing more. The CR inside the counted text ends the line for a
// client that splits on line endings instead of the "<count> " prefix, so our
// next chat line isn't glued to it; Ortoo strips it (older builds match
// /^ORTOO /, which still holds).
const SNR_SMOOTH_MS = 10 * 1000;
const SNR_HISTORY_MS = 60 * 1000;
const SNR_REPORT_MS = 10 * 1000;
const SNR_TICK_MS = 1000;
const SNR_FIRST_WAIT_MS = 3000;
const SNR_HANGUP_LEAD_MS = 250; // relayHangUp: our report's head start over DISCONNECT
const UNPROTO_SN_WINDOW_MS = 2000;
const ORTOO_PEERS_MAX = 200;
const ORTOO_HELLO = 'ORTOO 1\r';
// Our call's hello waits at most this long for the first SN line (snrHelloNow);
// so does the answerer's hello when the caller's \x01 came before any reading.
const HELLO_SN_WAIT_MS = 500;
// The flushes at BUFFER 0 (onBuffer) and at an SN line (onSessionSn) wait
// this long for the same burst's data, which the modem sends on the data port
// a few ms either side of the command-port line. Well inside VardeFM's 0.2 s reply slot (on air a write ~20 ms after
// the burst's SN line still made it).
const BUFFER_DATA_WAIT_MS = 30;
// No report with our ACK when one of ours went less than this ago (sendSnrReport).
const SNR_ACK_RECENT_MS = 1000;
// No reply when our own last report is younger than this (ORTOO_SNR_REPLY_FRESH_MS for tests).
const SNR_REPLY_FRESH_MS = Number(process.env.ORTOO_SNR_REPLY_FRESH_MS) > 0 ? Number(process.env.ORTOO_SNR_REPLY_FRESH_MS) : 3000;

// The current session: { peer, rx: [{ at, db }], tx: [{ at, db }], lastTx,
// rxStats, txStats, ortoo, helloSent, lastReportAt, tick }. rx/tx: last 60 s.
let snrSess = null;
let unprotoSn = 'off'; // off | on (asked for) | unsupported (WRONG)
let snLines = [];      // readings from UNPROTO SN lines not matched yet: { crc, db, at }, oldest first
let snFrames = [];     // KISS frames not matched yet: { crc, f, at }, oldest first

const newStats = () => ({ n: 0, sum: 0, min: Infinity, max: -Infinity });
function addStat(st, v) { st.n++; st.sum += v; st.min = Math.min(st.min, v); st.max = Math.max(st.max, v); }
// One decimal, never "-0.0": the page's own formatter (public/snr-band.js snrText).
function fmtDb(v) { return snrText(v); }
const DB_RE = /^-?\d{1,3}(?:\.\d+)?$/;
const crcHex = (c) => c.toString(16).toUpperCase().padStart(8, '0');
function snrOn() { return state.vara === 'online'; }

// ---------------------------------------------------------- Receive level --
//
// The Audio level check dialog (VardeFM fork 0.3.2-ortoo.2, vardeFM
// docs/PROTOCOL.md "Receive level (LEVELS)"). After detection one LEVELS OFF
// asks whether the modem has it (probeLevels(); OK -> caps.levels, WRONG on
// older VardeFM). While a page has the dialog open it
// posts /api/levels { id, on: true } every 2 s; LEVELS ON goes to the modem
// while any page (tab id) has done so in the last LEVELS_KEEPALIVE_MS, and
// LEVELS OFF once none has, on { on: false } (dialog closed, or the unload
// beacon) and when the last SSE client goes. The modem turns it off itself
// when our command connection drops; after a reconnect it goes on again once
// the probe says OK, if a dialog is still open.
//   LEVEL <rms> <peak> <raw>        -> 'level'  { rms, peak, raw } (dBFS)
//   RXPEAK <peak> <rms> <age_s>     -> 'rxpeak' { peak, rms, age, receivedAt }
// Neither goes to the debug log (one count at LEVELS OFF), the log pane or 'vara'.
const LEVELS_KEEPALIVE_MS = 6000;
const LEVEL_LINE_RE = /^(LEVEL|RXPEAK)(\s|$)/;
const levelHolders = new Map(); // tab id -> last /api/levels { on: true } (ms)
let levelsOn = false;           // LEVELS ON sent on this connection, no LEVELS OFF since
let levelsProbing = false;      // the probe's answer is still to come
let levelsSweep = null;         // 1 s timer while any tab holds the dialog open
let levelsCounts = { level: 0, rxpeak: 0, bad: 0 };

function levelsAvailable() { return state.vara === 'online' && !!modemCaps().levels; }

function probeLevels() {
  levelsProbing = false;
  levelsProbing = true;
  varaSend('LEVELS OFF');
}

function setLevelsCap(ok) {
  if (!state.modem || !!state.modem.caps.levels === ok) return;
  setState({ modem: { ...state.modem, caps: { ...state.modem.caps, levels: ok } } });
}

// The modem's OK (true) / WRONG (false) to one of our LEVELS commands.
function levelsAnswered(cmd, ok) {
  if (cmd === 'LEVELS OFF' && levelsProbing) {
    levelsProbing = false;
    debug(ok ? `LEVELS: available on ${modemLabel()}` : `LEVELS: not available on ${modemLabel()} (WRONG to LEVELS OFF)`);
    setLevelsCap(ok);
    levelsUpdate('the modem has LEVELS');
    return;
  }
  if (ok) return;
  debug(`LEVELS: ${cmd} rejected by ${modemLabel()}; not available until the modem reconnects`);
  if (cmd === 'LEVELS ON') levelsStopped('rejected');
  setLevelsCap(false);
}
function modemLabel() { return state.modem ? state.modem.label : 'the modem'; }

function levelsStopped(why) {
  if (!levelsOn) return;
  levelsOn = false;
  const c = levelsCounts;
  debug(`levels: ${c.level} LEVEL / ${c.rxpeak} RXPEAK lines while on${c.bad ? `, ${c.bad} unreadable` : ''} (off: ${why})`);
}

// Sends LEVELS ON / OFF as the open dialogs and the modem call for.
function levelsUpdate(why) {
  const now = Date.now();
  for (const [id, at] of levelHolders) if (now - at > LEVELS_KEEPALIVE_MS) levelHolders.delete(id);
  // The tab that started the level test closed its dialog, or stopped saying it is open.
  if (levelTest && !levelHolders.has(levelTest.tab)) levelTestStop('dialog closed');
  if (!levelHolders.size) { clearInterval(levelsSweep); levelsSweep = null; }
  const want = levelHolders.size > 0 && levelsAvailable();
  if (want && !levelsOn) {
    levelsCounts = { level: 0, rxpeak: 0, bad: 0 };
    if (varaSend('LEVELS ON')) levelsOn = true;
  } else if (!want && levelsOn) {
    if (state.vara === 'online') varaSend('LEVELS OFF');
    levelsStopped(why);
  }
}

// A page's /api/levels: { id, on: true } opens or keeps open, { on: false } closes.
function levelsHold(id, on) {
  if (on) levelHolders.set(id, Date.now()); else levelHolders.delete(id);
  if (levelHolders.size && !levelsSweep) {
    levelsSweep = setInterval(() => levelsUpdate(`no keepalive for ${LEVELS_KEEPALIVE_MS / 1000} s`), 1000);
  }
  levelsUpdate(on ? 'dialog open' : 'dialog closed');
}

// The command connection is going away: the modem has turned LEVELS off itself.
// Open dialogs keep their place, so it goes on again after the next probe.
function levelsLinkDown() {
  levelsStopped('modem connection closed');
  levelsProbing = false;
}

function onLevelLine(line) {
  const [word, ...f] = line.split(/\s+/);
  if (word === 'LEVEL' && f.length === 3 && f.every((x) => DB_RE.test(x))) {
    levelsCounts.level++;
    const [rms, peak, raw] = f.map(Number);
    return broadcast('level', { rms, peak, raw });
  }
  if (word === 'RXPEAK' && f.length === 3 && DB_RE.test(f[0]) && DB_RE.test(f[1]) && /^\d{1,9}$/.test(f[2])) {
    levelsCounts.rxpeak++;
    const age = Number(f[2]);
    return broadcast('rxpeak', { peak: Number(f[0]), rms: Number(f[1]), age, receivedAt: new Date(Date.now() - age * 1000).toISOString() });
  }
  if (!levelsCounts.bad++) debug(`levels: unreadable line ${JSON.stringify(line.slice(0, 80))}; ignored (only the first is logged)`);
  return undefined;
}

function enableSnrReports() {
  varaSend('CHAT ON');
  unprotoSnReset('on');
  varaSend('UNPROTO SN ON'); // last, so a WRONG for it is recognised (see handleVaraLine)
}

// outgoing: we placed the call, so an unknown peer gets our hello too, at the
// first SN line (at once on a modem that sends none; see "Ortoo peers" above);
// it stays unproven until its own \x01 arrives.
// route: the session's digipeaters from us ([] = direct). On a routed
// session VardeFM's SN is the last hop's (PROTOCOL.md: SN), so RX is how well
// we hear route[0], the digipeater next to us, and the peer's report is how
// well it hears the one next to it, route[route.length - 1].
function startSnrSession(peer, { outgoing = false, route = [] } = {}) {
  endSnrSession(null);
  if (peer === 'UNKNOWN') return;
  snrSess = {
    peer, route: [...route], rx: [], tx: [], lastTx: null, rxStats: newStats(), txStats: newStats(),
    ortoo: false, helloSent: false, reportDue: false, provenNow: false, lastReportAt: 0, tick: null,
    // helloTimer: our call's hello waiting for the first SN line (snrHelloNow).
    helloTimer: null,
    // snWait: an SN line's flush waiting BUFFER_DATA_WAIT_MS for the burst's data (onSessionSn); snWaitAt: when that SN line came.
    snWait: null, snWaitAt: 0,
    holdTimer: null, holdRetry: null, holdDone: false,
    // outgoing: we placed the call. heardThisSession: a \x01 from the peer on this link.
    // replyAt / replyTimer: an incoming call's hello and first report waiting for a reading.
    outgoing, heardThisSession: false, replyAt: 0, replyTimer: null,
    // answerDue: the answerer's pending reply to a report (held by snrBusy).
    // periodicHeld: the caller's periodic report came due while snrBusy held it
    // (snrTick); it goes at the flush that finds the hold over (snrFlush).
    answerDue: false, periodicHeld: false,
    // bufferWait: the wait for a burst's data after BUFFER 0 (onBuffer); no tick sends meanwhile.
    bufferWait: null,
  };
  setState({ snr: { rx: null, tx: null, txAt: null } });
  snrSess.tick = setInterval(snrTick, SNR_TICK_MS);
  const s = snrSess;
  const upAt = Date.now();
  if (outgoing && snrOn()) {
    // A modem that sends no SN lines (stock VardeFM) won't send one now: nothing
    // to wait for, the hello goes at once (snLinesExpected). The timer firing
    // during an SN line's data wait (snWait) is that SN line's release.
    if (snLinesExpected()) s.helloTimer = setTimeout(() => { if (snrSess === s) snrHelloNow(s.snWait ? 'first SN line' : `no SN line in ${HELLO_SN_WAIT_MS} ms`, s.snWait ? s.snWaitAt : upAt); }, HELLO_SN_WAIT_MS);
    else {
      s.helloSent = true;
      debug(`S/N: hello to ${peer} (our call; no SN line on this modem connection, none to wait for)`);
      sendControl(ORTOO_HELLO);
    }
  }
  if ((settings.ortooPeers || []).some((c) => sameCall(c, peer))) peerIsOrtoo('remembered from an earlier session', { remembered: true });
}

// Our call's hello, held since CONNECTED (helloTimer): now, in one write with
// our first report when the peer is a remembered Ortoo and a reading is in
// (else the report goes later, as reportDue). why: what ended the wait.
function snrHelloNow(why, at = Date.now()) {
  const s = snrSess;
  if (!s || !s.helloTimer) return;
  clearTimeout(s.helloTimer);
  s.helloTimer = null;
  if (s.helloSent || !snrOn() || state.session !== 'connected') return;
  s.helloSent = true;
  oneWrite(() => {
    const hello = sendControl(ORTOO_HELLO);
    if (!hello) { debug(`S/N: hello to ${s.peer} not sent (our call; ${why}): no data link`); return; }
    const withReport = s.ortoo && s.reportDue && sendSnrReport('first');
    debug(`S/N: hello to ${s.peer} (our call; ${why})${withReport ? ', with our first report' : s.ortoo ? '' : '; not known to run Ortoo yet'}`);
    debug(`S/N: held write (hello${withReport ? ' + report' : ''}) released by ${why}, +${Date.now() - at} ms after it`);
  });
}

// peer: show the session's one-line summary, or null (no line). Every end of a
// session that was up shows it: DISCONNECTED (finishDrain), Stop (abortCall),
// the modem link lost (teardownVara). later: after the caller's own line.
function endSnrSession(peer, { later = false } = {}) {
  const s = snrSess;
  if (!s) return;
  snrSess = null;
  clearInterval(s.tick);
  clearTimeout(s.bufferWait);
  clearTimeout(s.helloTimer);
  clearTimeout(s.snWait);
  clearTimeout(s.holdTimer);
  clearTimeout(s.replyTimer);
  if (state.snr) setState({ snr: null });
  if (!peer) return;
  const part = (st, what) => (st.n
    ? `${what} min ${fmtDb(st.min)} / avg ${fmtDb(st.sum / st.n)} / max ${fmtDb(st.max)} dB`
    : `${what} not known`);
  const r = s.route;
  // A ping's link: its one result line instead (pingResult).
  const pj = pingJob && pingJob.phase !== 'calling' && sameCall(pingJob.target, peer) ? pingJob : null;
  const { text: line, tone } = pj ? pingResult(s, peer, pj) : {
    text: r.length
      ? `S/N with ${peer} via ${r.join(', ')} (last hop): ${part(s.rxStats, `RX (I heard ${r[0]})`)}; ${part(s.txStats, `TX (${peer} heard ${r[r.length - 1]})`)}`
      : `S/N with ${peer}: ${part(s.rxStats, 'RX (I heard them)')}; ${part(s.txStats, 'TX (they heard me)')}`,
  };
  if (pj) pingClear(`result given (${pj.end || 'done'})`);
  const extra = tone ? { tone } : {};
  if (later) setImmediate(() => addLog('sys', line, extra));
  else addLog('sys', line, extra);
}

const pruneHistory = (list, now) => { while (list.length && now - list[0].at > SNR_HISTORY_MS) list.shift(); };

function rxSmoothed(now = Date.now()) {
  const s = snrSess;
  if (!s || !s.rx.length) return null;
  let best = null;
  for (const r of s.rx) if (now - r.at <= SNR_SMOOTH_MS && (best === null || r.db > best)) best = r.db;
  return best !== null ? best : s.rx[s.rx.length - 1].db;
}

function updateSnrState() {
  const s = snrSess;
  if (!s) return;
  const now = Date.now();
  pruneHistory(s.rx, now);
  pruneHistory(s.tx, now);
  const rx = rxSmoothed(now);
  const next = {
    rx: rx === null ? null : Number(fmtDb(rx)),
    tx: s.lastTx ? s.lastTx.db : null,
    txAt: s.lastTx ? new Date(s.lastTx.at).toISOString() : null,
  };
  const cur = state.snr || {};
  if (cur.rx !== next.rx || cur.tx !== next.tx || cur.txAt !== next.txAt) setState({ snr: next });
}

// "SN 12.3" from the modem: a burst of our own session.
// The fork prints "SN x" for every burst of the session whose header decoded,
// its payload or not (vardefm-link lib.rs:996-1000). Below SN_FLOOR_DB no payload
// decodes (the lowest rate needs -2 dB, lib.rs:60): such a line marks a burst but
// is not a reading (12-02 d2: Go Box "SN -10.8", nothing else came).
const SN_FLOOR_DB = -3;
function onSessionSn(arg) {
  if (!DB_RE.test(arg || '')) return debug(`S/N: unreadable SN value ${JSON.stringify(arg)}; ignored`);
  const s = snrSess;
  if (!s) return debug(`S/N: SN ${arg} outside a session; ignored`);
  const now = Date.now();
  if (Number(arg) < SN_FLOOR_DB) {
    debug(`S/N: SN ${arg} below ${SN_FLOOR_DB} dB: a burst that didn't decode; not a reading`);
  } else {
    s.rx.push({ at: now, db: Number(arg) });
    pruneHistory(s.rx, now);
    const rx = rxSmoothed(now);
    addStat(s.rxStats, rx);
    updateSnrState();
    // Routed: the signal heard is the nearest digipeater's, repeating the peer.
    if (s.route.length) heardSnr(s.route[0], rx, { kind: 'session', repeatedFrom: s.peer });
    else heardSnr(s.peer, rx, { kind: 'session' });
  }
  // Our call's hello waited for this line; an incoming call's hello waited for
  // this reading; or a hello went alone after HELLO_SN_WAIT_MS (either side) and
  // its report waited for one: now, in the reply slot after the burst this line
  // is for, not at the next tick. Like the flush at BUFFER 0, after
  // BUFFER_DATA_WAIT_MS: the burst's data comes on the data port in no set
  // order with this line, and a file starting in it holds the write (snrBusy).
  if (!s.snWait && (s.helloTimer || snrReplyPending() || (s.helloSent && s.reportDue))) {
    s.snWaitAt = now;
    s.snWaitFire = () => { // (also ORTOO-TEST-SNR-SNWAIT)
      s.snWait = null;
      if (snrSess !== s) return;
      if (s.helloTimer) snrHelloNow('first SN line', now);
      // BUFFER 0 came since, its own wait still running (onBuffer): that flush sends,
      // after the data of the burst BUFFER 0 is for.
      else if (s.bufferWait) debug('S/N: SN line: left to the flush after BUFFER 0');
      else snrFlush({ rel: { by: 'SN line', at: now } });
    };
    s.snWait = setTimeout(s.snWaitFire, BUFFER_DATA_WAIT_MS);
  }
  return undefined;
}

function snrTick() {
  updateSnrState();
  // BUFFER 0's wait for its burst's data (onBuffer): a file may start in that
  // burst, and only its ACK write may carry what is held. Nothing from the tick
  // until the wait's own flush has run; the periodic report waits a tick too.
  if (snrSess && snrSess.bufferWait) { debug('S/N: tick: nothing during the wait after BUFFER 0'); return; }
  snrFlush();
  // Only the caller keeps time; the answerer replies to each report (onPeerSnr).
  // Held by snrBusy (a file in flight, our data in the modem): periodicHeld,
  // and it goes at the flush that finds the hold over, e.g. after the chunk
  // with the file's ACK (the reply slot), not at a later tick.
  const s = snrSess;
  if (s && s.outgoing && !s.periodicHeld && Date.now() - s.lastReportAt >= SNR_REPORT_MS && !sendSnrReport('periodic') && snrBusy()) s.periodicHeld = true;
}

// A newly known Ortoo peer: our hello and a first report, the answerer's
// pending reply, and the caller's periodic report held by a file (periodicHeld),
// as soon as nothing is in flight (snrBusy). Called after each
// control message's chunk (and peerIsOrtoo's), BUFFER_DATA_WAIT_MS after BUFFER 0
// and after an SN line that a write waited for (not while BUFFER 0's wait runs),
// when an incoming call's wait for an SN line runs out (HELLO_SN_WAIT_MS), every
// tick (not while BUFFER 0's wait runs), and before an automatic DISCONNECT.
// hangUp: just before our DISCONNECT (relayHangUp). Data still in the modem
// buffer doesn't hold the report back then: DISCONNECT lets queued data go
// first, so the report still reaches the peer before the link ends.
// rel: what released this flush and when ({ by: 'SN line' | 'BUFFER 0' | 'chunk'
// | 'tick' | …, at }), for the debug line when a held write goes.
function snrFlush({ hangUp = false, rel = { by: hangUp ? 'hang-up' : 'tick', at: Date.now() } } = {}) {
  const s = snrSess;
  if (!s || !s.ortoo || !snrOn() || state.session !== 'connected' || !snrAnswerReady(s) || snrBusy({ ignoreBuffer: hangUp })) return false;
  if (s.helloTimer) { // our call's hello waits for the first SN line, our first report with it
    if (!hangUp) return false;
    snrHelloNow('hang-up', rel.at);
  }
  let sent = false;
  const what = [];
  oneWrite(() => { // the answerer's hello and first report: one burst
    if (!s.helloSent) {
      s.helloSent = true;
      clearTimeout(s.replyTimer); // an incoming call's wait for an SN line: over
      s.replyTimer = null;
      sent = sendControl(ORTOO_HELLO);
      if (sent) what.push('hello');
    }
    if (s.reportDue) { if (sendSnrReport(hangUp ? 'before hang-up' : 'first')) { sent = true; what.push('report'); } }
    else if (s.answerDue && !hangUp && sendSnrReport('reply')) { sent = true; what.push('reply'); }
    else if (s.periodicHeld && !hangUp && sendSnrReport('periodic')) { sent = true; what.push('periodic'); }
  });
  if (what.length) debug(`S/N: held write (${what.join(' + ')}) released by ${rel.by}, +${Date.now() - rel.at} ms after it`);
  return sent;
}

// The answerer's reply to a report: one pending at most, written as soon as
// the report is in (snrFlush; while snrBusy holds it, again at BUFFER 0, after
// each control message and each tick), or in
// the write of an ACK we send before then (snrAnswerPending). Dropped when the
// session closes: DISCONNECTED, or our own DISCONNECT / ABORT (snrDropReply).
function snrAnswerPending() {
  const s = snrSess;
  return !!s && s.answerDue;
}
function snrDropReply(why) {
  const s = snrSess;
  if (!s || !s.answerDue) return;
  s.answerDue = false;
  debug(`S/N: reply to ${s.peer}'s report dropped (${why})`);
}

// An incoming call: nothing from us until the caller's own \x01 has arrived,
// then at once, once a reading is in for the report that goes with the hello
// (the burst's SN line: onSessionSn runs snrFlush; at most HELLO_SN_WAIT_MS,
// one timer, then the hello goes alone and the report when a reading comes).
// Outgoing calls, and once our hello has gone: always ready.
function snrAnswerReady(s) {
  if (s.outgoing || s.helloSent) return true;
  if (!s.heardThisSession) return false;
  if (rxSmoothed() !== null || !snLinesExpected()) return true; // a modem that sends no SN lines: none to wait for
  if (!s.replyAt) {
    s.replyAt = Date.now() + HELLO_SN_WAIT_MS;
    debug(`S/N: ${s.peer} called us and has sent a control message; our hello waits for an SN line (at most ${HELLO_SN_WAIT_MS} ms)`);
    const at = Date.now();
    s.replyTimer = setTimeout(() => { s.replyTimer = null; if (snrSess === s) snrFlush({ rel: { by: `no SN line in ${HELLO_SN_WAIT_MS} ms`, at } }); }, HELLO_SN_WAIT_MS);
  }
  return Date.now() >= s.replyAt;
}

// An incoming call whose hello and first report have not gone yet (held by
// snrBusy, or waiting for a reading).
function snrReplyPending() {
  const s = snrSess;
  return !!s && !s.outgoing && !s.helloSent && s.heardThisSession && s.ortoo && snrOn() && state.session === 'connected';
}
// Our ACK is going out anyway: the pending hello and first report ride in its
// burst (the caller of this batches them into the ACK's write).
function snrReplyWithAck() {
  const s = snrSess;
  clearTimeout(s.replyTimer);
  s.replyTimer = null;
  s.helloSent = true;
  debug(`S/N: hello to ${s.peer} with our ACK`);
  const hello = sendControl(ORTOO_HELLO);
  const report = sendSnrReport('with the ACK');
  if (hello || report) debug(`S/N: held write (${[hello && 'hello', report && 'report'].filter(Boolean).join(' + ')}) released by our ACK, +0 ms after it`);
}

// Auto-disconnect right after we first learned the peer runs Ortoo: it only
// learns about us from the hello just sent, so give its hello / report up to
// SNR_FIRST_WAIT_MS to arrive before hanging up. Once per session; never when
// the peer has already reported. retry: called again when it arrives or times out.
function snrHoldDisconnect(retry) {
  const s = snrSess;
  if (!s || !s.provenNow || s.lastTx || s.holdDone || !snrOn()) return false;
  if (!s.holdTimer) {
    debug(`S/N: waiting up to ${SNR_FIRST_WAIT_MS / 1000} s for ${s.peer}'s first report before disconnecting`);
    s.holdRetry = retry;
    s.holdTimer = setTimeout(() => { s.holdTimer = null; s.holdDone = true; retry(); }, SNR_FIRST_WAIT_MS);
  }
  return true;
}

function snrBusy({ ignoreBuffer = false } = {}) {
  if (txFile) return 'a file is being sent';
  if (receivingFile()) return 'a file is being received';
  if (pendingFwd) return 'a relayed file is announced';
  if (awaitingConfirm.length) return 'a sent file awaits its ACK';
  if (state.buffer > 0 && !ignoreBuffer) return `${state.buffer} bytes waiting in the modem`;
  return '';
}

// Our smoothed RX S/N to an Ortoo peer. why: 'periodic' | 'first' | 'reply' | 'with the ACK' | 'before hang-up'.
function sendSnrReport(why) {
  const s = snrSess;
  if (!s || !s.ortoo || !snrOn() || state.session !== 'connected') return false;
  if (!s.helloSent) return false; // our hello goes first: an incoming call's after snrAnswerReady, our call's at the first SN line (snrHelloNow), or at CONNECTED on a modem that sends none
  const rx = rxSmoothed();
  if (rx === null) return false; // a first report waits for a reading (reportDue stays set)
  if (why !== 'with the ACK' && snrBusy({ ignoreBuffer: why === 'before hang-up' })) return false; // tried again when the hold ends (snrFlush), at the latest next tick
  if (why === 'reply' && stopping) return false; // closing: snrDropReply clears it
  // With an ACK: not when one of ours went moments ago (our held hello's, which
  // the ACK's own sendLine just released into the same write): one is enough.
  if (why === 'with the ACK' && s.lastReportAt && Date.now() - s.lastReportAt < SNR_ACK_RECENT_MS) {
    debug(`S/N: no report with the ACK: ours went ${Date.now() - s.lastReportAt} ms ago`);
    return false;
  }
  s.lastReportAt = Date.now();
  s.reportDue = false;
  s.periodicHeld = false; // any report is the periodic one
  if (s.answerDue) s.answerDue = false; // any report answers it
  return sendControl(`SNR ${fmtDb(rx)}`);
}

// "\x01SNR 9.8" from the peer: how well it hears us.
function onPeerSnr(db) {
  const s = snrSess;
  if (!s) return debug('S/N: SNR report outside a session; ignored');
  const now = Date.now();
  s.lastTx = { at: now, db };
  s.tx.push(s.lastTx);
  addStat(s.txStats, db);
  updateSnrState();
  // Routed: the peer heard a digipeater, not us; nothing for Heard's "they hear me".
  const e = s.route.length ? null : heard.get(heardCall(s.peer));
  if (e) { e.theyHearMe = { db, at: new Date(now).toISOString() }; heardChanged(); }
  if (s.holdTimer) { // an automatic DISCONNECT was waiting for this
    clearTimeout(s.holdTimer);
    s.holdTimer = null;
    s.holdDone = true;
    setImmediate(s.holdRetry);
  }
  // The answerer replies to each report, once, at once (snrFlush after this
  // control message: the modem's reply slot); the caller never does (its own timer). Before our hello the report with it is the reply.
  // Nor when our own last report (any kind) is under SNR_REPLY_FRESH_MS old: the
  // peer has a fresh one, and a reply then tends to land on its hang-up.
  const ownAge = now - s.lastReportAt;
  if (!s.outgoing && s.helloSent && !s.answerDue && s.lastReportAt && ownAge < SNR_REPLY_FRESH_MS) {
    debug(`S/N: no reply to ${s.peer}'s report: our own went ${ownAge} ms ago (under ${SNR_REPLY_FRESH_MS} ms)`);
  } else if (!s.outgoing && s.helloSent && state.session === 'connected' && !stopping && !s.answerDue) {
    s.answerDue = true;
  }
  const pj = pingJob;
  if (pj && pj.phase === 'measuring' && !pj.end && sameCall(pj.target, s.peer)) {
    debug(`ping: ${s.peer}'s S/N report in (${fmtDb(db)} dB) after ${now - pj.linkedAt} ms; hanging up once quiet`);
    pingHangUp();
  }
  return undefined;
}

function peerIsOrtoo(why, { remembered = false } = {}) {
  const s = snrSess;
  if (!s || s.ortoo || s.peer === 'UNKNOWN') return;
  s.ortoo = true;
  s.reportDue = true;
  s.provenNow = !remembered;
  debug(`S/N: ${s.peer} runs Ortoo (${why})`);
  const list = settings.ortooPeers || [];
  if (!sameCall(list[0], s.peer)) {
    settings = { ...settings, ortooPeers: [upperCall(s.peer), ...list.filter((c) => !sameCall(c, s.peer))].slice(0, ORTOO_PEERS_MAX) };
    try { saveSettings(settings); } catch (err) { debug(`settings: could not save ortooPeers: ${err.message}`); }
  }
  // Like onControlMessage's: after the rest of the chunk is read (we are called
  // from inside it), so a file that starts in the same burst holds our hello
  // and report for the file's ACK write.
  const at = Date.now();
  setImmediate(() => { if (snrSess === s) snrFlush({ rel: { by: 'chunk', at } }); });
}

function unprotoSnReset(mode) {
  unprotoSn = mode;
  snLines = [];
  snFrames = [];
}

function pruneUnprotoSn(now) {
  while (snLines.length && now - snLines[0].at > UNPROTO_SN_WINDOW_MS) {
    const e = snLines.shift();
    debug(`S/N: ${fmtDb(e.db)} dB for frame ${crcHex(e.crc)} matched no KISS frame within ${UNPROTO_SN_WINDOW_MS / 1000} s; dropped`);
  }
  while (snFrames.length && now - snFrames[0].at > UNPROTO_SN_WINDOW_MS) snFrames.shift(); // no reading: nothing to credit
}

// "UNPROTO SN 17.4 6C447797 F86971FE": the burst's S/N and one CRC per frame.
function onUnprotoSnLine(args) {
  if (unprotoSn !== 'on') return debug('S/N: UNPROTO SN line, but not asked for; ignored');
  const [dbText, ...crcs] = args;
  if (!DB_RE.test(dbText || '') || !crcs.length || !crcs.every((c) => /^[0-9A-F]{8}$/i.test(c))) {
    return debug(`S/N: unreadable UNPROTO SN line ${JSON.stringify(args.join(' ').slice(0, 80))}; ignored`);
  }
  const db = Number(dbText);
  const now = Date.now();
  pruneUnprotoSn(now);
  for (const c of crcs) {
    const crc = parseInt(c, 16);
    const i = snFrames.findIndex((x) => x.crc === crc);
    if (i !== -1) creditUnprotoSn(snFrames.splice(i, 1)[0].f, db, crc, 'line after its frame');
    else snLines.push({ crc, db, at: now });
  }
  return undefined;
}

// Every frame from the KISS port (f: decoded AX.25, or null).
function unprotoSnFrame(frame, f) {
  if (unprotoSn !== 'on') return;
  const now = Date.now();
  pruneUnprotoSn(now);
  const crc = zlib.crc32(frame);
  const i = snLines.findIndex((e) => e.crc === crc);
  if (i !== -1) creditUnprotoSn(f, snLines.splice(i, 1)[0].db, crc, 'line before its frame');
  else snFrames.push({ crc, f, at: now });
}

function creditUnprotoSn(f, db, crc, how) {
  if (!f) return debug(`S/N: ${fmtDb(db)} dB for frame ${crcHex(crc)}, not AX.25; not credited`);
  const by = repeatedBy(f);
  debug(`S/N: ${fmtDb(db)} dB (${how}, frame ${crcHex(crc)}) ${uiSummary(f)} -> ${by || f.src}${by ? ` (repeated ${f.src}'s frame)` : ''}`);
  heardSnr(by || f.src, db, { kind: 'broadcast', repeatedFrom: by ? f.src : null });
  monitorSn(f, db);
  levelFoldSn(f, db);
  return undefined;
}

// ------------------------------------------------- store-and-forward relay --
//
// Files can travel origin → Via 1 → Via 2 → destination: VardeFM confirms files
// in the session, and its digipeating (CONNECT … VIA) carries live links only.
// Each hop is an ordinary link: the sender calls the next station (or uses a
// link already up with it), sends, waits for the in-session ACK, hangs up.
//
// Control messages (chat-framed, \x01 prefix, never shown as chat):
//   \x01FWD <msgid> <origin> <dest> <path>   right before the file frame
//        It names no file, so it claims only a frame that starts at the very
//        next byte: "<n>#" there is always a file, and all n bytes must be its
//        compressed data. Anything else drops the FWD (dropFwd) and is ordinary
//        traffic: never relay a file that wasn't the one announced. Another FWD
//        replaces it; the link's end drops it.
//        <path>: the relays, comma-separated, "*" after each one that has
//        already passed the file on (like the AX.25 H bit), "-" if none:
//        "W6ABC,W6DEF" from the origin, "W6ABC*,W6DEF" from W6ABC,
//        "W6ABC*,W6DEF*" from W6DEF. The unmarked part is the remaining path.
//   \x01DLV <msgid> <dest> <crc32> <utc>     receipt, created by the LAST relay
//        when the destination's ACK matches, passed back hop by hop
//   \x01UND <msgid> <reason>                 undeliverable, passed back the same way
//   \x01ACK DLV <msgid> / \x01ACK UND <msgid>  hop confirmation of a notice
//   \x01NACK RELAY DISABLED                  answer to a FWD when relaying is off
//   \x01NACK MISROUTED / \x01NACK RELAY FAILED  not on the path / could not store
// The file frame and its \x01ACK <crc32> <size> <name> are unchanged. A file
// sent with no relays carries no FWD: its in-session ACK is the receipt.
// msgid = <origin call>_<UTC yyyymmddThhmmssZ>_<6 hex>, globally unique.
//
// Each relay stores the file and envelope (relay-store.js), delivers it when
// the channel is clear (no session, not BUSY), retrying after RETRY_DELAYS_MS;
// after the last attempt an UNDELIVERABLE notice goes back toward the origin.
// Every station remembers the msgids it handled, so a retransmission is
// acknowledged again but not relayed or saved twice.
//
// ORTOO_TIME_SCALE (test mode, e.g. 0.0167) shortens the retry delays and
// the receipt timeout by that factor.

const TIME_SCALE = (() => { const n = Number(process.env.ORTOO_TIME_SCALE); return n > 0 && n <= 1 ? n : 1; })();
const MINUTE_MS = 60000 * TIME_SCALE;
const RETRY_DELAYS_MS = [2, 5, 10, 20, 20].map((m) => m * MINUTE_MS); // 6 attempts over ~1 hour
const RECEIPT_TIMEOUT_MS = 30 * MINUTE_MS;  // "? No receipt yet" (not final)
const QUEUE_MAX_AGE_MS = 6 * 60 * MINUTE_MS; // queued longer than this (6 h): undeliverable
const BUSY_LOOKBACK_MS = 35000;             // BUSY this close before a failed call: attempt not counted
const RELAY_TICK_MS = 1000;
const HOLDOFF_MS = [1000, 3000];            // random wait once the channel is clear, so stations don't all call at once
const MAX_VIAS = 2;

// ---- outgoing calls (Connect dialog and the queue) -----------------------
//
// A call is CONNECT sent, CONNECTED not yet seen. It ends connected
// (onConnected), or not: the modem's DISCONNECTED (finishDrain), WRONG,
// Stop (ABORT), Cancel, or callTimeoutMs().
//
// VardeFM gives up by itself (DISCONNECTED) after 5 ConnectReqs
// (vardefm-link LinkConfig::connect_attempts). Each one is a connect burst
// (level 0, one codeword: 1.896 s in narrow mode with the default 0.15 s
// txdelay; 0.852 s wide), then txtail 0.05 s, then a wait of
//   1.2 s + hops · (2 · burst + 2 · 0.2 s + hop margin 0.5 s)
// plus a random 0-0.5 s (lib.rs tx_done / relay_s). Narrow, at most:
//   direct 5 · 3.646 s = 18.2 s; +4.692 s per attempt per hop: 41.7 s, 65.2 s.
// Our ABORT comes 5 s after that, so the modem's own DISCONNECTED always
// comes first: 24 / 47 / 71 s. (A larger --hop-margin or --txdelay, or a
// channel busy when a ConnectReq is due, makes the modem's window longer.)
const CALL_WINDOW_S = { base: 5 * (1.896 + 0.05 + 1.2 + 0.5), perHop: 5 * (2 * 1.896 + 2 * 0.2 + 0.5) };
const callTimeoutMs = (hops = 0) => Math.ceil(CALL_WINDOW_S.base + CALL_WINDOW_S.perHop * hops + 5) * 1000;
const ABORT_SETTLE_MS = 2000; // the modem's DISCONNECTED for an aborted call arrives just after
// After our ABORT of a live link, VardeFM 0.3.2-ortoo.5 (PR #80) repeats its Disc and
// holds a CONNECT sent meanwhile (OK, but not started) until that exchange ends, at
// the abort's deadline at the latest (vardefm-link abort_s): the route's busy timeout
// or the longest unanswered abort, whichever is longer. Default config, narrow:
// 60 s direct, 60 s through one digipeater, 84.7 s / 96.8 s through two (we called /
// we were called; 97 s for both). These assume VardeFM's default --busy-timeout 60:
// a larger --busy-timeout on the modem needs the override (ORTOO_ABORT_WAIT_DIRECT_MS,
// ORTOO_ABORT_WAIT_1VIA_MS, ORTOO_ABORT_WAIT_2VIA_MS). A call within that time of our
// ABORT gets callTimeoutMs(hops) + what is left of it (startCall), so our own ABORT
// doesn't cut a call the modem hasn't started yet. Only after an ABORT of a live link:
// an aborted call, or the drain after DISCONNECTED, has no Disc exchange (lib.rs abort).
// Not seen from here: an incoming link whose ConnectAck hasn't gone out yet (VardeFM
// reports CONNECTED first) has none either; it gets the wait anyway (a longer
// backstop only). An incoming link's route comes later (\x01VIA, onPeerVia), or never
// (a direct link, a peer without Ortoo): unknown, it gets the 2-Via wait, the worst case.
// Builds before 0.3.2-ortoo.5 start the CONNECT at once: there the longer timeout is
// only a later backstop (the modem ends an unanswered call itself, before ours).
const abortWaitEnv = (name, dflt) => { const n = Number(process.env[name]); return Number.isFinite(n) && n > 0 ? n : dflt; };
const ABORT_WAIT_MS = [abortWaitEnv('ORTOO_ABORT_WAIT_DIRECT_MS', 60000), abortWaitEnv('ORTOO_ABORT_WAIT_1VIA_MS', 60000),
  abortWaitEnv('ORTOO_ABORT_WAIT_2VIA_MS', 97000)];
let call = null;   // { target, vias, startedAt, clearSeen, timer, timeoutMs, airAt (VardeFM: its first PTT ON after any hold), holdUntil }
let lastBusyAt = 0; // last BUSY ON/OFF report: the channel was busy then
// VardeFM: the last BUSY ON/OFF that was neither our own (ownBusy) nor the Disc
// exchange of our ABORT's hold (inAbortHold): what relayFail's lookback uses.
let lastPeerBusyAt = 0;
let peerBusyOn = null; // { prev }: the last BUSY ON set lastPeerBusyAt; our PTT ON just after makes it ours
let abortedAt = 0;
let abortWait = null; // { at, ms, hops }: our last ABORT of a live VardeFM link
let linkOutgoing = false; // the link up now (or last) was our call (onConnected)

// After our ABORT of a live link, for ABORT_WAIT_MS: the BUSY then is that link's
// Disc exchange, and our own bursts its Disc repeats (not a held call's start).
// Ends early at the next CONNECTED or a failed call (the modem ran it: no hold left).
function inAbortHold() {
  return !!abortWait && Date.now() < abortWait.at + abortWait.ms;
}
function startCall(target, vias = []) {
  endCall(); // the caller sets pendingConnect afterwards (Connect dialog only)
  call = { target, vias: [...vias], startedAt: Date.now(), clearSeen: !state.busy, timer: null, timeoutMs: callTimeoutMs(vias.length) };
  const left = abortWait ? abortWait.at + abortWait.ms - call.startedAt : 0;
  if (left > 0) {
    call.timeoutMs += left;
    call.holdUntil = abortWait.at + abortWait.ms; // relayFail: its lookback from here, if no burst came after it
    debug(`call to ${target}: ${call.startedAt - abortWait.at} ms after our ABORT of a live link (${abortWait.hops} digipeater(s)): `
      + `the modem may hold the CONNECT up to ${left} ms more; timeout ${call.timeoutMs - left} + ${left} ms`);
  }
  call.timer = setTimeout(callTimedOut, call.timeoutMs); // VardeFM
}
// Clears the call and the Connect dialog's path, so neither outlives it.
function endCall() {
  const c = call;
  call = null;
  if (c) clearTimeout(c.timer);
  pendingConnect = null;
  if (cancelPending) { clearTimeout(cancelPending.timer); cancelPending = null; setState({ cancelPending: null }); }
  return c;
}
function abortCall() {
  clearStop('ABORT sent');
  // A live VardeFM link: its Disc exchange may hold the next CONNECT (ABORT_WAIT_MS).
  const live = !drain && ['connected', 'disconnecting'].includes(state.session);
  varaSend('ABORT');
  abortedAt = Date.now();
  if (live) {
    const known = (state.route || []).length;
    const hops = !linkOutgoing && !known ? ABORT_WAIT_MS.length - 1 : Math.min(known, ABORT_WAIT_MS.length - 1);
    abortWait = { at: abortedAt, ms: ABORT_WAIT_MS[hops], hops };
  }
  // Stop on a live link: its S/N line, after the caller's "Link aborted".
  endSnrSession(snrSess && snrSess.peer, { later: true });
  setState({ session: 'idle', peer: null });
  return endCall();
}
// ---- Pending cancel (ping-stop-report section 3, option B; on-air 12-16 (b), (c)) ----------
//
// VardeFM's ABORT while it calls closes at once and sends nothing (vardefm-link abort:
// Connecting -> close). Once our ConnectReq is on the air, a station that heard it answers with
// its ConnectAck and is left half-open for minutes (on air: 4 min 30 s). So once a PTT ON has
// been seen since our CONNECT, Cancel call (or Disconnect while calling) waits instead:
//   - CONNECTED from the called station: ABORT at once. VardeFM is connected then, so its ABORT
//     sends the Disc in our answer slot (repeated, its Aborting state). No hello, no VIA, no
//     "Connected to" line, nothing in Recent.
//   - the call fails (the modem gives up, or Ortoo's call timeout): nothing more to send.
//   - the answer window passes: ABORT. The window, from our last PTT OFF: 3.5 s + 4.5 s per
//     digipeater, but inside VardeFM's own retry wait (vardefm-link connect_wait_s: its response
//     timeout 1.2 s + per digipeater a ConnectReq and a ConnectAck burst, two 0.2 s turnarounds
//     and a 0.5 s hop margin), less CANCEL_MARGIN_MS and CANCEL_MARGIN_PER_DIGI_MS a digipeater
//     (our burst, PTT ON to OFF, is a little longer than its air time). Direct that is 1.1 s,
//     still before the 1.2 s retry: on air the answer's BUSY ON came 0.86-0.94 s after our PTT
//     OFF, so it is inside the window and the busy hold below takes over.
//   - the channel busy at the window's end (the answer, or a digipeater's repeat, on its way;
//     VardeFM's retry waits for a clear channel too): ABORT at BUSY OFF unless CONNECTED within
//     CANCEL_BUSY_GRACE_MS (on air CONNECTED came in the same ms as BUSY OFF; short, as
//     VardeFM's retry may key 0.3 s after BUSY OFF, its BUSY_RECHECK_S), at most
//     CANCEL_BUSY_MAX_MS from the hold's start (not counted again for each burst).
//   - DISCONNECTED (the modem gave up) while pending: no ABORT; the drain's end says
//     "Call to X cancelled" (callFailed), the timers and hooks idle meanwhile (phase 'drain').
//   - a retry's PTT ON in the window: the window once more from its PTT OFF; a second: ABORT.
// The queue doesn't call meanwhile (the session stays 'connecting'). A second press: ABORT at
// once. Another station's CONNECTED meanwhile: as any link (the pending cancel is over).
// A modem run as a digipeater: its repeats' PTT count as ours here too (see the PTT case, 3c).
const CANCEL_MARGIN_MS = 100;
const CANCEL_MARGIN_PER_DIGI_MS = 200;
const CANCEL_BUSY_GRACE_MS = 100;
// ORTOO_CANCEL_BUSY_MAX_MS (read at startup) overrides it for tests.
const CANCEL_BUSY_MAX_MS = Number(process.env.ORTOO_CANCEL_BUSY_MAX_MS) > 0 ? Number(process.env.ORTOO_CANCEL_BUSY_MAX_MS) : 10000;
const CANCEL_BURST_GUESS_MS = 2000; // a ConnectReq's burst, narrow (1.99 s air), if none was timed
const vardeConnectWaitMs = (hops, burstMs) => 1200 + hops * (2 * burstMs + 900);
function cancelWindowMs(hops, burstMs) {
  return Math.max(0, Math.min(3500 + 4500 * hops, vardeConnectWaitMs(hops, burstMs) - CANCEL_MARGIN_MS - CANCEL_MARGIN_PER_DIGI_MS * hops));
}
function cancelSync() {
  const p = cancelPending;
  setState({ cancelPending: p ? { target: p.target, vias: [...p.vias], since: p.since, until: p.until, extended: p.extended } : null });
}
// Cancel call, or Disconnect while calling (what): ABORT at once, or the pending cancel. Returns
// the answer's mode: 'cancelling' (pending) or 'idle'.
function cancelCallPressed(what) {
  afterFileCancel(what);
  if (state.modem) stopPressedLine('cancel-call');
  if (cancelPending) {
    debug(`cancel: ${what} pressed again while pending: ABORT now`);
    cancelAbortNow(what);
    return 'idle';
  }
  // Any PTT ON since our CONNECT (call.pttOnAt), also in an ABORT's hold (call.airAt skips those: a
  // Disc repeat or our ConnectReq, we can't tell): at worst one window waited for nothing.
  if (call && call.pttOnAt && state.modem && !drain && cancelStart(what)) return 'cancelling';
  cancelAbortNow(what);
  return 'idle';
}
// ABORT now; the line ("Call to X cancelled", "Ping X stopped") and the queue's.
function cancelAbortNow(what, { answered = false } = {}) {
  pingStoppedBy(what);
  const c = abortCall(); // idle; clears the pending cancel (endCall)
  cancelEndLine(c, what, answered);
}
function cancelEndLine(c, what, answered) {
  if (!pingCallStopped()) addLog('sys', c ? `Call to ${c.target} cancelled${answered ? ' (it answered; link closed)' : ''}` : 'Link aborted');
  if (relayJob && relayJob.phase === 'calling') relayFail(`call cancelled (${what})`);
}
// true: pending. false: the window is already over on a clear channel (the caller ABORTs).
function cancelStart(what) {
  const c = call;
  const hops = c.vias.length;
  if (!state.ptt && c.pttOffAt) {
    const w = cancelWindowMs(hops, c.burstMs || CANCEL_BURST_GUESS_MS);
    if (Date.now() >= c.pttOffAt + w && !peerBusy()) {
      debug(`cancel: the answer window is already over (${Date.now() - c.pttOffAt} ms after our PTT OFF, window ${w} ms): ABORT at once`);
      return false;
    }
  }
  c.cancelling = true;
  c.cancelWhat = what;
  cancelPending = { target: c.target, vias: [...c.vias], since: Date.now(), phase: 'tx', until: null, extended: false, timer: null, windowMs: 0, what };
  debug(`cancel: pending (our call on the air since its PTT ON): ABORT at once if ${c.target} answers, else when the answer window ends`);
  if (!state.ptt) cancelWindowFrom(c.pttOffAt || Date.now());
  else cancelSync();
  return true;
}
function cancelWindowFrom(offAt) {
  const p = cancelPending;
  const hops = p.vias.length;
  const burst = (call && call.burstMs) || CANCEL_BURST_GUESS_MS;
  const w = cancelWindowMs(hops, burst);
  Object.assign(p, { phase: 'window', until: offAt + w, windowMs: w });
  debug(`cancel: the answer window: ${w} ms from our PTT OFF (${hops ? `${hops} digipeater${hops > 1 ? 's' : ''}` : 'direct'}; VardeFM retries after ${vardeConnectWaitMs(hops, burst)} ms)`);
  clearTimeout(p.timer);
  p.timer = setTimeout(cancelWindowEnd, Math.max(0, p.until - Date.now()));
  if (p.until <= Date.now() && peerBusy()) { clearTimeout(p.timer); cancelWindowEnd(); return; } // pressed late, the answer coming
  cancelSync();
}
function cancelWindowEnd() {
  const p = cancelPending;
  if (!p || p.phase !== 'window') return;
  if (peerBusy()) {
    Object.assign(p, { phase: 'busy', until: null });
    debug(`cancel: channel busy at the window's end: ABORT at BUSY OFF unless CONNECTED (at most ${CANCEL_BUSY_MAX_MS} ms)`);
    cancelBusyMax(p);
    cancelSync();
    return;
  }
  debug(`cancel: the answer window is over (${p.windowMs} ms after our PTT OFF): ABORT`);
  cancelAbortNow(p.what);
}
// The busy hold's limit, from its start (busyUntil): bursts on and off don't move it.
function cancelBusyMax(p) {
  if (!p.busyUntil) p.busyUntil = Date.now() + CANCEL_BUSY_MAX_MS;
  clearTimeout(p.timer);
  p.timer = setTimeout(() => {
    if (cancelPending !== p) return;
    debug(`cancel: still busy after ${CANCEL_BUSY_MAX_MS} ms: ABORT`);
    cancelAbortNow(p.what);
  }, Math.max(0, p.busyUntil - Date.now()));
}
function cancelOnBusy(on) {
  const p = cancelPending;
  if (!p || p.phase !== 'busy') return;
  if (on) { cancelBusyMax(p); return; } // another burst: wait for its end (the limit stays)
  clearTimeout(p.timer);
  p.timer = setTimeout(() => {
    if (cancelPending !== p) return;
    debug(`cancel: BUSY OFF, no CONNECTED within ${CANCEL_BUSY_GRACE_MS} ms: ABORT`);
    cancelAbortNow(p.what);
  }, CANCEL_BUSY_GRACE_MS);
}
function cancelOnPtt(on) {
  const p = cancelPending;
  if (p.phase === 'drain') return;
  if (on) {
    if (p.phase === 'tx') return;
    if (p.extended) { debug('cancel: a second retry keyed: ABORT'); cancelAbortNow(p.what); return; }
    clearTimeout(p.timer);
    Object.assign(p, { phase: 'tx', until: null, extended: true, timer: null });
    debug('cancel: a retry keyed (PTT ON): the window once more from its PTT OFF');
    cancelSync();
    return;
  }
  if (p.phase === 'tx') cancelWindowFrom(Date.now());
}
// DISCONNECTED while pending: the modem gave up. Nothing more to send: the timers stop, the
// hooks idle (phase 'drain'); the drain's end calls callFailed ("Call to X cancelled").
function cancelOnDisconnected() {
  const p = cancelPending;
  if (!p || p.phase === 'drain') return;
  clearTimeout(p.timer);
  Object.assign(p, { phase: 'drain', timer: null, until: null });
  debug(`cancel: DISCONNECTED while pending: the modem gave up the call to ${p.target}; no ABORT`);
  cancelSync();
}
// CONNECTED while pending. true: it was the station we cancelled, now ABORTed (onConnected stops).
function cancelOnConnected(tokens) {
  const p = cancelPending;
  const peer = pickPeer(parseConnected(tokens).calls) || '';
  if (!sameCall(peer, p.target)) {
    debug(`cancel: ${peer || 'a station'} connected, not ${p.target}: the pending cancel is over; as any link`);
    clearTimeout(p.timer);
    cancelPending = null;
    if (call) call.cancelling = false;
    cancelSync();
    return false;
  }
  debug(`cancel: ${p.target} answered: ABORT at once (its Disc goes in our answer slot)`);
  pingStoppedBy(p.what);
  clearStop('ABORT sent');
  varaSend('ABORT');
  // VardeFM is connected now: its Disc exchange may hold the next CONNECT, as a live link's (abortCall).
  abortedAt = Date.now();
  const hops = Math.min(p.vias.length, ABORT_WAIT_MS.length - 1);
  abortWait = { at: abortedAt, ms: ABORT_WAIT_MS[hops], hops };
  setState({ session: 'idle', peer: null });
  cancelEndLine(endCall(), p.what, true);
  return true;
}

// ---- Stop on a live link (VardeFM: modemCaps gentleStop) ------------------
//
// VardeFM's ABORT sends one Disc burst at once, whatever the channel, never
// repeats it (builds before 0.3.2-ortoo.5; that one repeats it, see peerQuiet),
// and reports DISCONNECTED at once: a peer still transmitting misses it and keeps resending for 18-30 s. Its DISCONNECT waits for a clear
// channel and for queued data to be acked, then repeats Disc until DiscAck
// (4 tries: ~2 s with the peer there, ~8.7 s without), but sends all queued
// data first, and while the peer keeps sending we keep ACKing: its Disc goes
// only once the peer has sent everything. The peer is listening only between
// the end of its burst and our answer (turnaround 0.2 s), and the modem's
// "SN <dB>" marks that moment: it comes for every burst of our session it
// decodes (vardefm-link lib.rs:687, CHAT ON). So Stop:
//   nothing queued, or only a few bytes of ours (STOP_SMALL_QUEUE_BYTES: a chat
//     line, our S/N report) -> DISCONNECT ("Disconnecting from X…"), which
//     sends them first; no DISCONNECTED within STOP_DISCONNECT_MAX_MS -> the
//     fallback (stopFallback), never a second DISCONNECT:
//       our PTT on: nothing yet; at our PTT OFF as just below
//       our PTT OFF under STOP_AFTER_OWN_TX_MS ago: ABORT on the peer's next SN,
//         or once clear and PTT off if none comes by STOP_AFTER_OWN_TX_MS after it;
//         but the peer not heard for STOP_SN_WAIT_MS on a modem that sends SN lines
//         (peerQuiet): no such wait, ABORT at our PTT OFF once clear (T5 / T5b, 29 Nov)
//       the peer heard (an SN within STOP_SN_WAIT_MS) and our BUFFER lower than
//         at the last look: wait STOP_DISCONNECT_EXTEND_MS more, up to
//         STOP_DISCONNECT_CAP_MS from Stop
//       the peer heard, BUFFER not falling (or the cap): ABORT on the next SN,
//         or once clear and PTT off if none within STOP_SN_WAIT_MS
//       the peer not heard: ABORT once the channel is clear and our PTT off
//     each shows "Link aborted (no reply to disconnect)"
//   a file going either way, or more of our data queued -> "Stopping: waiting for a
//     gap from X…", ABORT on the next SN line: the modem drops the answer it
//     was about to send and its one Disc goes in that slot. No SN within
//     STOP_SN_WAIT_MS (the peer quiet): DISCONNECT as above if nothing of ours
//     is queued, else ABORT once the channel is clear
//   a disconnect already going (a second Stop, also while waiting for the SN;
//     the Disconnect button, the queue's hang-up, "disconnect after file")
//     -> ABORT once the channel is clear
// "Clear": no BUSY but our own (peerBusy), or at most STOP_ABORT_BUSY_WAIT_MS.
// Meanwhile the session is "disconnecting": Stop stays enabled, sends are
// refused and the queue doesn't call. Stop before CONNECTED and Stop during the
// drain after DISCONNECTED send ABORT at once, as before.
// ORTOO_STOP_DISCONNECT_MAX_MS / ORTOO_STOP_ABORT_BUSY_WAIT_MS /
// ORTOO_STOP_SN_WAIT_MS / ORTOO_STOP_SMALL_QUEUE_BYTES / ORTOO_STOP_AFTER_OWN_TX_MS /
// ORTOO_STOP_DISCONNECT_EXTEND_MS / ORTOO_STOP_DISCONNECT_CAP_MS (read at startup)
// override the seven for tests. Each Stop on VardeFM logs one debug line
// (stopPressedLine): BUFFER, the file going, the queue, the path.
const envMs = (name, dflt) => { const n = Number(process.env[name]); return Number.isFinite(n) && n > 0 ? n : dflt; };
const STOP_DISCONNECT_MAX_MS = envMs('ORTOO_STOP_DISCONNECT_MAX_MS', 10000);
const STOP_ABORT_BUSY_WAIT_MS = envMs('ORTOO_STOP_ABORT_BUSY_WAIT_MS', 3000);
const STOP_SN_WAIT_MS = envMs('ORTOO_STOP_SN_WAIT_MS', 6000);
const STOP_AFTER_OWN_TX_MS = envMs('ORTOO_STOP_AFTER_OWN_TX_MS', 2000);
const STOP_DISCONNECT_EXTEND_MS = envMs('ORTOO_STOP_DISCONNECT_EXTEND_MS', 5000);
const STOP_DISCONNECT_CAP_MS = envMs('ORTOO_STOP_DISCONNECT_CAP_MS', 30000);
// Through digipeaters every exchange takes longer, so four of those waits grow by a share
// per hop (logs 12-03 S6: through one digi the polite close took 13.1 s; the 10 s fallback
// ABORTed 2.5 s before its DiscAck). From VardeFM's timing (vardefm-link lib.rs relay_s:
// hops · (own + reply + 2 · turnaround 0.2 + hop margin 0.5); max burst 4.4 s, an ack or
// a Disc 0.55 s):
//   DISCONNECT -> DISCONNECTED: the exchange in flight, the modem's silent wait after our
//     last burst (response_wait), Disc and DiscAck: 5.85 + 5.85 + 2.0 = 13.7 s a hop -> 14 s
//   the SN wait (and "the peer heard / quiet"): one burst cycle more, 5.85 s -> 6.5 s
//   after our PTT OFF: our short burst and the answer repeated, 1.5 s
//   the extension cap: as DISCONNECT, 14 s
// Direct links: the four as above, unchanged. Hops (stopHops) are read when each wait
// starts. ORTOO_STOP_*_PER_HOP_MS (read at startup) override them for tests.
const STOP_DISCONNECT_PER_HOP_MS = envMs('ORTOO_STOP_DISCONNECT_PER_HOP_MS', 14000);
const STOP_SN_WAIT_PER_HOP_MS = envMs('ORTOO_STOP_SN_WAIT_PER_HOP_MS', 6500);
const STOP_AFTER_OWN_TX_PER_HOP_MS = envMs('ORTOO_STOP_AFTER_OWN_TX_PER_HOP_MS', 1500);
const STOP_DISCONNECT_CAP_PER_HOP_MS = envMs('ORTOO_STOP_DISCONNECT_CAP_PER_HOP_MS', 14000);
// The digipeaters between us and the peer, as abortCall counts them, plus one case abortCall
// does not have (helloDirect): our call's route (the
// Connect dialog's Vias); an incoming link's from the caller's \x01VIA; an incoming link
// whose caller's Ortoo hello came with no VIA in its chunk (helloDirect): direct, until a
// VIA comes after all (it wins); nothing known (a caller without Ortoo): MAX_VIAS, the worst case.
let helloDirect = false;
function stopHops() {
  const known = Math.min((state.route || []).length, MAX_VIAS);
  if (known) return { n: known, label: `${known} digipeater${known > 1 ? 's' : ''}` };
  if (linkOutgoing || helloDirect) return { n: 0, label: 'direct' };
  return { n: MAX_VIAS, label: `${MAX_VIAS} digipeaters, route unknown` };
}
const stopDisconnectMaxMs = (h = stopHops()) => STOP_DISCONNECT_MAX_MS + h.n * STOP_DISCONNECT_PER_HOP_MS;
const stopSnWaitMs = (h = stopHops()) => STOP_SN_WAIT_MS + h.n * STOP_SN_WAIT_PER_HOP_MS;
const stopAfterOwnTxMs = (h = stopHops()) => STOP_AFTER_OWN_TX_MS + h.n * STOP_AFTER_OWN_TX_PER_HOP_MS;
const stopCapMs = (h = stopHops()) => STOP_DISCONNECT_CAP_MS + h.n * STOP_DISCONNECT_CAP_PER_HOP_MS;
// fallback: the DISCONNECT went unanswered (stopFallback); lastBuffer: BUFFER at its last look.
// by: who started it ('stop' | 'file-stop' | 'operator'); deliveryId: the file a file's
// Stop was for; guard: Force disconnect, which ABORTs by the fallback's rules (never
// during our PTT, nor within STOP_AFTER_OWN_TX_MS of its PTT OFF unless the peer has
// not been heard for STOP_SN_WAIT_MS); noCap: the
// operator's Disconnect, extended while our BUFFER keeps falling with no cap;
// phase 'wait': that Disconnect waiting for files and ACKs before its DISCONNECT.
let stopping = null; // { peer, phase: 'wait'|'disconnect'|'sn'|'ptt'|'busy', why, by, deliveryId, guard, noCap, noReply, fallback, lastBuffer, timer, startedAt }
// Who sent a DISCONNECT that has no `stopping` (state.closing.by): 'operator' |
// 'queue' | 'afterFile'; '' once idle.
let discBy = '';
let stopLastSnAt = 0; // the last SN line (the peer heard)
// The peer not heard (no SN line) for STOP_SN_WAIT_MS: the fallback and Force disconnect
// skip their STOP_AFTER_OWN_TX_MS wait after our PTT OFF (stopFallback, stopOnPttOff,
// stopAbort), judged at each decision from the last SN line; still never during our PTT.
// T5 / T5b (29 Nov): our modem retrying into a dead link (the peer's radio off) keys
// again after 1.2-1.6 s, so that 2 s of quiet never came and no ABORT went.
// Accepted risk: on a one-way link (the peer hears us, we don't hear it) our ABORT can
// land on the peer's ACK; VardeFM 0.3.2-ortoo.5's repeated Disc covers that (older
// builds send one Disc: not covered there).
// Only on a modem that sends session SN lines at all (the ortoo fork's; stock VardeFM
// sends none, and its ABORT has the single Disc): snSeenOnConn, set by the first SN line
// on this modem connection, cleared when it drops (teardownVara). Never set -> "not
// heard" means nothing: the guard as before (the 11-24 T2 protection).
let snSeenOnConn = false;
// SN lines to wait for at a session's start (our call's hello, an incoming
// call's hello + report): seen on this modem connection, or, before the first,
// the modem took UNPROTO SN ON (every ortoo-fork build that does also sends
// session SN lines with CHAT ON; stock VardeFM answers WRONG and sends none).
const snLinesExpected = () => snSeenOnConn || unprotoSn === 'on';
const peerQuiet = () => snSeenOnConn && Date.now() - stopLastSnAt >= stopSnWaitMs();
const peerUnheard = () => (stopLastSnAt ? `the peer not heard for ${Date.now() - stopLastSnAt} ms` : 'the peer never heard');

// Something still to go over the air, or coming in: DISCONNECT would send
// (or wait for) it first. A file only waiting for its ACK doesn't count, nor
// a few bytes of ours in the modem (a chat line, our S/N report, an ACK):
// up to STOP_SMALL_QUEUE_BYTES, one burst at level 0 (narrow, vardeFM
// docs/PROTOCOL.md), DISCONNECT sends them first and the line still arrives.
const STOP_SMALL_QUEUE_BYTES = envMs('ORTOO_STOP_SMALL_QUEUE_BYTES', 291); // bytes, not ms
const stopOursQueued = () => state.buffer > STOP_SMALL_QUEUE_BYTES || !!txFile;
const stopDataQueued = () => stopOursQueued() || receivingFile();

// BUSY of our own transmission (a radio that feeds its keying back, as the
// Go Box: BUSY ON ~185 ms before our PTT ON, OFF just after PTT OFF, and a
// blip ~50 ms after it). Ours: a BUSY ON followed by our PTT ON within
// OWN_BUSY_MS (counted from that PTT ON, back), or starting within
// OWN_BUSY_MS after our PTT OFF; but still on OWN_BUSY_CAP_MS after PTT OFF,
// it is the peer's. Only the Stop waits use it. A digipeater's repeat (its PTT ON 0.2 s after the
// repeated burst) makes that burst's BUSY "ours" too: see the PTT case (3b).
const OWN_BUSY_MS = 300;
const OWN_BUSY_CAP_MS = 400;
const ownBusy = { busyOnAt: 0, own: false, pttOffAt: 0 };
function ownBusyPtt(on) {
  const now = Date.now();
  if (on && state.busy && now - ownBusy.busyOnAt <= OWN_BUSY_MS) ownBusy.own = true; // the BUSY just before it was ours
  if (!on) ownBusy.pttOffAt = now;
}
function ownBusyBusy(on) {
  const now = Date.now();
  if (on && !state.busy) {
    ownBusy.busyOnAt = now;
    ownBusy.own = state.ptt || (ownBusy.pttOffAt > 0 && now - ownBusy.pttOffAt <= OWN_BUSY_MS);
  }
  if (!on) ownBusy.own = false;
}
// Our PTT as the Stop waits count it (stuck-tx Q4): on, unless flagged stuck. A stuck PTT may
// never see its PTT OFF (the modem's audio is dead), so Stop / Disconnect no longer wait for it:
// they go on as at PTT OFF (stopOnPttStuck) or as with our PTT off.
const pttHeld = () => state.ptt && !state.pttStuck;

// BUSY from someone else (the peer): what the Stop waits wait out.
function peerBusy() {
  if (!state.busy) return false;
  if (!ownBusy.own) return true;
  return !state.ptt && Date.now() - ownBusy.pttOffAt >= OWN_BUSY_CAP_MS;
}

// ---- How a VardeFM link ended, with a file of ours going -----------------
//
// VardeFM's DISCONNECTED is the same bare line however the link ended
// (vardefm-tnc station.rs:241); what came just before it tells:
//   stop  our Stop (/api/abort) on the live link, a file of ours going
//   ours  we sent ABORT or DISCONNECT otherwise (Cancel, the queue's hang-up,
//         the Disconnect button …)
//   peer  the peer's Disc, a file of ours in flight (the last BUFFER while
//         connected > 0): decoded (SN), our DiscAck keys after the 0.2 s
//         turnaround and the link closes as that burst ends (vardefm-link
//         lib.rs:818-819, 1080-1081). An SN line, our PTT ON
//         PEER_DISC_TURN_MIN_MS..PEER_DISC_TURN_MAX_MS later, a burst of at most
//         PEER_DISC_BURST_MAX_MS, DISCONNECTED within PEER_DISC_CLOSE_MAX_MS of
//         its PTT OFF (Go Box 13 Nov: 203-214 ms, 623-626 ms, 2-5 ms). The
//         peer's DISCONNECT sends its Disc only once our data is all
//         acknowledged, so mid-transfer this is the peer's Stop.
//         With no file of ours going it is the peer's end too (the debug line
//         only; 12-02: the answerers logged "lost" when the caller hung up).
//   lost  anything else, e.g. our retries ran out: DISCONNECTED ~1.2 s after
//         our last PTT OFF, no SN (lib.rs:914-919)
// ours after our DISCONNECT went unanswered the same way (the peer unheard for
// LINK_END_UNHEARD_MS, DISCONNECTED within LINK_END_GAVE_UP_MS of our PTT OFF:
// 11-30 T8) is still ours; the debug line says "ours, unanswered".
// stop: "Cancelled"; peer: "Stopped by <call>" (a file relayed for another
// station: undeliverable at once). Both parked (parkTxFile): never retried by
// themselves; Retry now / Cancel in Deliveries. lost and ours: as before.
// ORTOO_PEER_DISC_* (read at startup) override the four.
const PEER_DISC_TURN_MIN_MS = envMs('ORTOO_PEER_DISC_TURN_MIN_MS', 150);
const PEER_DISC_TURN_MAX_MS = envMs('ORTOO_PEER_DISC_TURN_MAX_MS', 400);
const PEER_DISC_BURST_MAX_MS = envMs('ORTOO_PEER_DISC_BURST_MAX_MS', 1000);
const PEER_DISC_CLOSE_MAX_MS = envMs('ORTOO_PEER_DISC_CLOSE_MAX_MS', 100);
const LINK_END_UNHEARD_MS = 20000;
const LINK_END_GAVE_UP_MS = 2000;
// stop: what we pressed that cuts a file of ours ('Stop' | 'Force disconnect'; the
// first one counts), false if nothing.
let linkEnd = null; // this VardeFM session: { stop, ours, snAt, pttOffAt, burst: { gap, onAt, offAt }, cause, by }

function linkEndStart() { linkEnd = { stop: false, ours: false, snAt: 0, pttOffAt: 0, burst: null, cause: null, by: null }; }
function linkEndSn() { if (linkEnd) linkEnd.snAt = Date.now(); }
// Our PTT: a burst keyed in the turnaround after an SN line may be a DiscAck. (A digipeater's
// repeat is a PTT burst too, and may be taken for one: see the PTT case, 3e.)
function linkEndPtt(on) {
  if (!linkEnd) return;
  const now = Date.now();
  if (on) {
    const gap = now - linkEnd.snAt;
    linkEnd.burst = linkEnd.snAt && gap >= PEER_DISC_TURN_MIN_MS && gap <= PEER_DISC_TURN_MAX_MS ? { gap, onAt: now, offAt: 0 } : null;
  } else {
    linkEnd.pttOffAt = now;
    if (linkEnd.burst && !linkEnd.burst.offAt) linkEnd.burst.offAt = now;
  }
}
// DISCONNECTED: decide the cause once, before the drain.
function linkEndClassify() {
  const e = linkEnd;
  if (!e || e.cause) return;
  const now = Date.now();
  const b = e.burst;
  const inFlight = !!txFile && txFile.lastBuffer > 0;
  const discAck = !!b && b.offAt > 0 && !state.ptt && b.offAt - b.onAt <= PEER_DISC_BURST_MAX_MS && now - b.offAt <= PEER_DISC_CLOSE_MAX_MS;
  if (e.stop && txFile) e.cause = 'stop';
  else if (e.ours) e.cause = 'ours';
  else if (discAck && (inFlight || !txFile)) { e.cause = 'peer'; e.by = state.peer; }
  else e.cause = 'lost';
  // Ours, but the peer never answered: the modem gave up by itself after our burst.
  const unheard = e.snAt ? now - e.snAt : Infinity;
  const sinceOff = e.pttOffAt ? now - e.pttOffAt : Infinity;
  const unanswered = e.cause === 'ours' && !b && unheard > LINK_END_UNHEARD_MS && sinceOff <= LINK_END_GAVE_UP_MS
    ? `, unanswered (the modem gave up: the peer unheard ${e.snAt ? `for ${(unheard / 1000).toFixed(1)} s` : 'on this link'}, DISCONNECTED ${(sinceOff / 1000).toFixed(1)} s after our PTT OFF)` : '';
  debug(`link end: ${e.cause}${unanswered}${e.by ? ` (${e.by})` : ''}; ${txFile ? `file "${txFile.name}" going, last BUFFER ${txFile.lastBuffer ?? 'none'}` : 'no file going'}; `
    + (b ? `SN -> PTT ON ${b.gap} ms, burst ${b.offAt ? `${b.offAt - b.onAt} ms, PTT OFF -> DISCONNECTED ${now - b.offAt} ms` : 'still on'}` : 'no burst keyed just after an SN line')
    + `${e.stop ? '; Stop pressed' : ''}${e.ours ? '; ABORT/DISCONNECT sent' : ''}`);
}

// The Stop phases as the debug log names them: by what the wait was for ('busy' is
// "ABORT once the channel is clear", which ends with "ABORT (channel clear)").
const STOP_PHASE_LABEL = { wait: 'wait-for-file', disconnect: 'disconnect', sn: 'abort-at-SN', ptt: 'abort-after-PTT', busy: 'abort-when-clear' };
// Ends a Stop wait and its timer: DISCONNECTED, ABORT sent (abortCall), or
// the modem connection closed (teardownVara).
function clearStop(why) {
  if (!stopping) return;
  clearTimeout(stopping.timer);
  debug(`Stop: wait for ${stopping.peer} ended (${why}) after ${Date.now() - stopping.startedAt} ms, phase ${STOP_PHASE_LABEL[stopping.phase] || stopping.phase}`);
  stopping = null;
}

// One debug line for every Stop on VardeFM: what was in flight, and the path
// taken (disconnect: DISCONNECT first; gap: ABORT on the next SN; force: ABORT
// once the channel is clear, or at once before CONNECTED and during the drain).
function stopPressedLine(path) {
  const receiving = [rxFile && `"${rxFile.name}"`, held && 'held data, maybe a file', digitsUnshown() && 'digits, maybe a header',
    ctlWait && 'a control message cut short'].filter(Boolean).join(', ');
  const file = txFile ? `sending "${txFile.name}"` : receiving ? `receiving ${receiving}` : 'none';
  const items = relay.items().filter((i) => i.status === 'queued');
  const due = state.peer ? items.filter((i) => sameCall(i.nextHop, state.peer) && (i.nextAt || 0) <= Date.now()).length : 0;
  debug(`Stop pressed (VardeFM): BUFFER ${state.buffer}; file ${file}; queue ${due} due for ${state.peer || 'no peer'}, `
    + `${items.length} queued, ${awaitingConfirm.length} awaiting an ACK; path ${path}`);
}

// /api/abort (the old main-bar Stop) on a live VardeFM link (connected or disconnecting, no drain);
// a file's own Stop too (by 'file-stop', its deliveryId, path 'file-stop').
function gentleStop({ by = 'stop', deliveryId = null, path = null } = {}) {
  pingStoppedBy(by === 'file-stop' ? 'a file\'s Stop' : 'Stop');
  // The operator's Disconnect still waiting for files / ACKs: Stop takes over.
  if (stopping && stopping.phase === 'wait') { clearTimeout(stopping.timer); stopping = null; }
  // The fallback's BUSY wait can lead back to a gap wait (our PTT OFF just before it), so a
  // second Stop then is forced, as in its other phases.
  if (stopping && stopping.phase === 'busy' && !stopping.fallback) { stopPressedLine('force'); debug('Stop: already waiting for a clear channel to ABORT'); return; }
  const peer = state.peer;
  stopPressedLine(path || (state.session === 'disconnecting' ? 'force' : stopDataQueued() ? 'gap' : 'disconnect'));
  if (state.session === 'disconnecting') {
    const why = !stopping ? 'Stop while a disconnect was going'
      : stopping.phase === 'sn' ? 'second Stop while waiting for a gap' : 'second Stop while disconnecting';
    const startedAt = stopping ? stopping.startedAt : Date.now();
    if (stopping) clearTimeout(stopping.timer);
    stopping = { peer, phase: 'busy', why, by, deliveryId, noReply: false, timer: null, startedAt };
    stopAbortWhenClear();
    return;
  }
  if (stopDataQueued()) {
    const what = [state.buffer > 0 && `buffer ${state.buffer}`, txFile && 'sending a file', rxFile && 'receiving a file', held && 'held data, maybe a file', digitsUnshown() && 'digits, maybe a header', ctlWait && 'a control message cut short'].filter(Boolean).join(', ');
    const hops = stopHops();
    const snWaitMs = stopSnWaitMs(hops);
    stopping = { peer, phase: 'sn', why: `data queued (${what})`, by, deliveryId, noReply: false, timer: null, startedAt: Date.now(), snWaitMs };
    debug(`Stop (${stopping.why}): ABORT on the next SN line (the ACK slot), at most ${snWaitMs} ms (${hops.label})`);
    setState({ session: 'disconnecting' });
    addLog('sys', `Stopping: waiting for a gap from ${peer}…`);
    stopping.timer = setTimeout(stopSnTimedOut, snWaitMs);
    return;
  }
  stopDisconnect(peer, state.buffer ? `only ${state.buffer} bytes of ours queued` : 'nothing queued', { by });
}

// DISCONNECT; ABORT once the channel is clear if no DISCONNECTED comes within STOP_DISCONNECT_MAX_MS.
// by: who asked (state.closing.by); noCap: extend with no cap while our BUFFER keeps falling.
function stopDisconnect(peer, why, { by = (stopping && stopping.by) || 'stop', noCap = false } = {}) {
  const startedAt = stopping ? stopping.startedAt : Date.now();
  const hops = stopHops();
  const maxMs = stopDisconnectMaxMs(hops);
  stopping = { peer, phase: 'disconnect', why, by, noCap, noReply: false, fallback: false, lastBuffer: state.buffer, timer: null, startedAt, maxMs };
  debug(`Stop (${why}): DISCONNECT, the fallback if no DISCONNECTED within ${maxMs} ms (${hops.label})`);
  varaSend('DISCONNECT');
  setState({ session: 'disconnecting' });
  addLog('sys', `Disconnecting from ${peer}…`);
  stopping.timer = setTimeout(() => {
    if (!stopping || stopping.phase !== 'disconnect') return;
    debug(`Stop: the disconnect wait timed out (no DISCONNECTED within ${maxMs} ms)`);
    stopFallback();
  }, maxMs);
}

// The DISCONNECT unanswered (at STOP_DISCONNECT_MAX_MS, or an extension over):
// the fallback (header above). Never a second DISCONNECT.
function stopFallback() {
  const s = stopping;
  if (!s || s.phase !== 'disconnect') return;
  s.timer = null;
  const now = Date.now();
  const elapsed = now - s.startedAt;
  Object.assign(s, { noReply: true, fallback: true, why: 'no reply to disconnect' });
  if (pttHeld()) { stopWaitPttOff('our PTT on'); return; }
  const hops = stopHops();
  const afterTxMs = stopAfterOwnTxMs(hops);
  const snWaitMs = stopSnWaitMs(hops);
  const capMs = stopCapMs(hops);
  const sinceOff = ownBusy.pttOffAt ? now - ownBusy.pttOffAt : Infinity;
  // The peer not heard for STOP_SN_WAIT_MS on a modem that sends SN (peerQuiet): no wait;
  // "the peer not heard" below.
  if (sinceOff < afterTxMs && !peerQuiet()) { stopFallbackGap(afterTxMs - sinceOff, `our PTT OFF ${sinceOff} ms ago (${hops.label})`); return; }
  const sinceSn = stopLastSnAt ? now - stopLastSnAt : Infinity;
  if (sinceSn < snWaitMs) {
    const falling = state.buffer < s.lastBuffer;
    const left = (s.noCap ? Infinity : capMs) - elapsed; // the operator's Disconnect: no cap (it all goes)
    if (falling && left > 50) {
      const step = Math.min(STOP_DISCONNECT_EXTEND_MS, left);
      debug(`Stop: no DISCONNECTED yet, but the peer heard ${sinceSn} ms ago and our BUFFER down ${s.lastBuffer} -> ${state.buffer}: waiting ${step} ms more (${elapsed} ms after Stop, ${s.noCap ? 'no cap' : `cap ${capMs}`}, ${hops.label})`);
      Object.assign(s, { noReply: false, fallback: false, lastBuffer: state.buffer, why: 'DISCONNECT, extended' });
      s.timer = setTimeout(stopFallback, step);
      syncClosing();
      return;
    }
    stopFallbackGap(snWaitMs, `the peer heard ${sinceSn} ms ago, ${falling ? `the ${capMs} ms cap` : `BUFFER not falling (${state.buffer})`} (${hops.label})`);
    return;
  }
  s.phase = 'busy';
  debug(`Stop (${s.why}): the peer not heard (${sinceSn === Infinity ? 'no SN line' : `last SN ${sinceSn} ms ago`})`);
  stopAbortWhenClear();
}
// The fallback's gap path: ABORT on the peer's next SN line (the ACK slot); none
// within ms -> once the channel is clear and our PTT off.
function stopFallbackGap(ms, why) {
  const s = stopping;
  clearTimeout(s.timer);
  Object.assign(s, { phase: 'sn', timer: null });
  debug(`Stop (${s.why}; ${why}): ABORT on the next SN line, at most ${ms} ms; then once clear and our PTT off`);
  s.timer = setTimeout(stopSnTimedOut, ms);
  syncClosing();
}
// The fallback with our PTT on: nothing until PTT OFF (stopOnPttOff), or until it is flagged stuck
// (stopOnPttStuck, stuck-tx Q4). On a digipeater "our PTT"
// may be a repeat for other stations: then the wait is that burst (see the PTT case, 3d).
function stopWaitPttOff(why) {
  const s = stopping;
  clearTimeout(s.timer);
  Object.assign(s, { phase: 'ptt', timer: null });
  debug(`Stop (${s.why}): ${why}; deciding at our PTT OFF`);
  syncClosing();
}
// Our PTT OFF: the peer not heard for STOP_SN_WAIT_MS -> ABORT now if clear; else the gap path.
function stopOnPttOff() {
  if (!stopping || stopping.phase !== 'ptt') return;
  if (peerQuiet()) {
    debug(`Stop (${stopping.why}; our PTT OFF, ${peerUnheard()}): ABORT once clear`);
    stopping.phase = 'busy';
    stopAbortWhenClear();
    return;
  }
  const hops = stopHops();
  stopFallbackGap(stopAfterOwnTxMs(hops), `just after our PTT OFF (${hops.label})`);
}

// Our PTT flagged stuck while the fallback waits for its PTT OFF: decide now, as at PTT OFF.
function stopOnPttStuck() {
  if (!stopping || stopping.phase !== 'ptt') return;
  debug(`Stop (${stopping.why}): our PTT stuck (no PTT OFF after ${state.pttStuck ? state.pttStuck.ms : '?'} ms): deciding as at PTT OFF`);
  stopOnPttOff();
}

// No SN within STOP_SN_WAIT_MS: the peer has gone quiet.
function stopSnTimedOut() {
  if (!stopping || stopping.phase !== 'sn') return;
  if (stopping.fallback || stopping.guard) {
    debug(`Stop (${stopping.why}): no SN line in the gap wait`);
    Object.assign(stopping, { phase: 'busy', timer: null });
    stopAbortWhenClear();
    return;
  }
  debug(`Stop: the SN wait timed out (no SN line within ${stopping.snWaitMs || STOP_SN_WAIT_MS} ms)`);
  // A few bytes of ours (up to STOP_SMALL_QUEUE_BYTES) don't count: DISCONNECT sends them first.
  if (!stopOursQueued()) { stopDisconnect(stopping.peer, `the peer quiet, ${state.buffer ? `only ${state.buffer} bytes of ours queued` : 'nothing of ours queued'}`); return; }
  Object.assign(stopping, { phase: 'busy', why: 'the peer quiet, our data queued', timer: null });
  stopAbortWhenClear();
}
// A burst of the peer's was just decoded: ABORT now, in the slot of our answer.
function stopOnSn() {
  if (!stopping || stopping.phase !== 'sn') return;
  const snAt = Date.now();
  const s = stopping;
  abortCall(); // clears stopping
  debug(`Stop (${s.why}): ABORT ${Date.now() - snAt} ms after the SN line (the ACK slot), ${snAt - s.startedAt} ms after Stop`);
  addLog('sys', s.noReply ? 'Link aborted (no reply to disconnect)' : 'Link aborted');
}
// Our PTT ON just showed that the BUSY before it was ours.
function stopOnOwnBusy() {
  if (stopping && stopping.phase === 'busy' && stopping.timer && !peerBusy()) stopAbort('the BUSY was our own');
}

// ABORT now if the channel is clear (no BUSY but our own), else at BUSY OFF (stopOnBusyOff) or
// after STOP_ABORT_BUSY_WAIT_MS, whichever comes first.
function stopAbortWhenClear() {
  syncClosing();
  if (!peerBusy()) { stopAbort(state.busy ? 'channel clear but for our own BUSY' : 'channel clear'); return; }
  debug(`Stop (${stopping.why}): channel BUSY; ABORT at BUSY OFF, at most ${STOP_ABORT_BUSY_WAIT_MS} ms`);
  stopping.timer = setTimeout(() => {
    debug(`Stop: the BUSY wait timed out (still BUSY after ${STOP_ABORT_BUSY_WAIT_MS} ms)`);
    stopAbort('BUSY wait timed out');
  }, STOP_ABORT_BUSY_WAIT_MS);
}
function stopOnBusyOff() {
  if (stopping && stopping.phase === 'busy') stopAbort('BUSY OFF');
}
function stopAbort(when) {
  const s = stopping;
  if (!s) return;
  // The fallback and Force disconnect (guard): never into our own burst
  const ruled = s.fallback || s.guard;
  if (ruled && pttHeld()) { stopWaitPttOff(`clear (${when}), but our PTT on`); return; }
  // Nor just after it (a burst keyed during the gap or BUSY wait): the peer may
  // answer it; the gap path for the rest of STOP_AFTER_OWN_TX_MS first. Not when the
  // peer hasn't been heard for STOP_SN_WAIT_MS on a modem that sends SN (peerQuiet).
  const sinceOff = ownBusy.pttOffAt ? Date.now() - ownBusy.pttOffAt : Infinity;
  const afterTxMs = stopAfterOwnTxMs();
  if (ruled && sinceOff < afterTxMs) {
    if (!peerQuiet()) { stopFallbackGap(afterTxMs - sinceOff, `clear (${when}), but our PTT OFF ${sinceOff} ms ago`); return; }
    debug(`Stop (${s.why}): our PTT OFF ${sinceOff} ms ago, but ${peerUnheard()}: no wait`);
  }
  debug(`Stop (${s.why}): ABORT (${when}) ${Date.now() - s.startedAt} ms after Stop`);
  abortCall(); // clears stopping; idle
  addLog('sys', s.noReply ? 'Link aborted (no reply to disconnect)' : 'Link aborted');
}

// ---- Link controls (stop-ui-proposal-v2): Cancel call, Disconnect, Force --
//
// The page's one link button and each file's own Stop call these (POST
// /api/call/cancel, /api/disconnect [{force}], /api/file/stop); POST /api/abort
// is Stop as it was (legacyAbort).

// VardeFM, a live link (connected or disconnecting, not the drain).
const gentleLink = () => !drain && !!state.modem && ['connected', 'disconnecting'].includes(state.session);

// Stop as it was before the link controls.
function legacyAbort() {
  if (gentleLink() && pingLinkLive()) { pingForceStop('Stop'); return; } // VardeFM, a ping's link: as its Disconnect
  pingStoppedBy('Stop');
  afterFileCancel('Stop');
  // VardeFM: a file of ours cut off by this Stop is "Cancelled" (linkEndClassify).
  if (linkEnd && !drain && ['connected', 'disconnecting'].includes(state.session)) linkEnd.stop = linkEnd.stop || 'Stop';
  // VardeFM, a live link: disconnect first, or ABORT on a clear channel (gentleStop).
  if (gentleLink()) { gentleStop(); return; }
  if (state.modem) stopPressedLine('force'); // calling, or the drain
  if (drain) finishDrain('abort');
  const c = abortCall(); // ABORT; idle; no call or Connect path left over
  if (!pingCallStopped()) addLog('sys', c ? `Call to ${c.target} cancelled` : 'Link aborted'); // c: Stop before it connected
  if (relayJob && relayJob.phase === 'calling') relayFail('call stopped by the operator');
}

// What the operator's Disconnect waits for before its DISCONNECT: a file either
// way, an upload from the page, or the ACK of a file of ours (stop-ui-proposal-v2
// Q4; an entry leaves awaitingConfirm at the latest after CONFIRM_TIMEOUT_MS).
// Queued text doesn't count: DISCONNECT sends it first.
function disconnectBlocked(peer) {
  if (uploads) return 'a file being uploaded';
  if (txFile) return `"${txFile.name}" still going to ${peer}`;
  if (rxFile) return `"${rxFile.name}" still coming in from ${peer}`;
  if (receivingFile()) return `data still coming in from ${peer}`;
  const e = awaitingConfirm.find((x) => sameCall(x.peer, peer)) || awaitingConfirm[0];
  if (e) return `${peer}'s confirmation of "${e.name}"`;
  return '';
}
const DISCONNECT_RECHECK_MS = 250;

// A ping's link up and not yet in its own close (phase measuring): the operator's Disconnect or
// Stop goes straight to Force disconnect, ABORT once clear by its PTT rules (on-air 12-16 (a): a
// DISCONNECT waited 21 s behind both sides' data, and the DiscAck came back through the digipeater
// 262 ms after its 24 s fallback). A plain link keeps its polite close.
const pingLinkLive = () => !!pingJob && !pingJob.end && pingJob.phase === 'measuring';
function pingForceStop(what) {
  pingStoppedBy(what);
  debug(`ping: ${what} on the ping's link: Force disconnect (ABORT once clear)`);
  forceDisconnect();
}

// Disconnect on a connected VardeFM link. Returns the closing mode.
function operatorDisconnect() {
  if (pingLinkLive()) { pingForceStop('Disconnect'); return 'force'; }
  pingStoppedBy('Disconnect');
  if (stopping) { forceDisconnect(); return 'force'; } // a Disconnect, or a Stop, already going: force it
  afterFileCancel('Disconnect');
  const peer = state.peer;
  stopPressedLine('operator-disconnect');
  const why = disconnectBlocked(peer);
  if (!why) { stopDisconnect(peer, 'Disconnect', { by: 'operator', noCap: true }); return 'disconnect'; }
  stopping = { peer, phase: 'wait', why, by: 'operator', noReply: false, timer: null, startedAt: Date.now() };
  debug(`Disconnect: waiting before DISCONNECT (${why})`);
  stopping.timer = setTimeout(disconnectWaitCheck, DISCONNECT_RECHECK_MS);
  syncClosing();
  return 'wait';
}
function disconnectWaitCheck() {
  const s = stopping;
  if (!s || s.phase !== 'wait') return;
  if (state.session !== 'connected' || drain) { clearStop(`session ${state.session}`); syncClosing(); return; }
  const why = disconnectBlocked(s.peer);
  if (why) {
    if (why !== s.why) { s.why = why; debug(`Disconnect: waiting (${why})`); syncClosing(); }
    s.timer = setTimeout(disconnectWaitCheck, DISCONNECT_RECHECK_MS);
    return;
  }
  debug(`Disconnect: nothing left to wait for after ${Date.now() - s.startedAt} ms`);
  stopDisconnect(s.peer, 'Disconnect', { by: 'operator', noCap: true });
}

// Force disconnect (VardeFM, a live link): ABORT once the channel is clear, by
// the fallback's rules (stopAbort: never during our PTT, nor within
// STOP_AFTER_OWN_TX_MS of its PTT OFF while the peer is heard; the peer not heard for
// STOP_SN_WAIT_MS: at once, or at our PTT OFF). A file of ours cut off: "Cancelled".
// A file coming in, cut by a file's Stop or Force disconnect: its row "Stopped by
// you" (stop-ui-proposal-v2 Q10) instead of "Incomplete, discarded". The log
// line and the NACK stay as they were; /api/abort doesn't set it (but on a ping's link, where
// Stop is Force disconnect: pingForceStop).
function rxStoppedByUs() { if (rxFile) rxFile.stoppedByUs = true; }

function forceDisconnect() {
  pingStoppedBy('Force disconnect');
  afterFileCancel('Force disconnect');
  if (linkEnd) linkEnd.stop = linkEnd.stop || 'Force disconnect';
  rxStoppedByUs();
  const s = stopping;
  if (s && s.guard) { debug('Force disconnect: already forcing'); return; }
  stopPressedLine('force-disconnect');
  if (s) clearTimeout(s.timer);
  stopping = {
    peer: state.peer, phase: 'busy', why: s ? `Force disconnect (${s.why})` : 'Force disconnect', by: 'operator', guard: true,
    deliveryId: (s && s.deliveryId) || null, noReply: !!(s && s.noReply), fallback: false, timer: null, startedAt: s ? s.startedAt : Date.now(),
  };
  if (state.session !== 'disconnecting') setState({ session: 'disconnecting' });
  stopAbortWhenClear();
}
function forceEndpoint(res) {
  if (drain) return sendJson(res, 409, { error: 'The link is already closed' });
  if (state.session === 'connecting') return sendJson(res, 409, { error: 'Not linked yet: use Cancel call' });
  if (state.session === 'idle') return sendJson(res, 409, { error: 'Not connected' });
  if (!gentleLink()) { rxStoppedByUs(); legacyAbort(); return sendJson(res, 200, { ok: true }); } // not a gentle close: ABORT at once, as Stop
  forceDisconnect();
  return sendJson(res, 200, { ok: true, mode: closingMode() || 'force' });
}

// state.transfers: every file in flight, ours and the peer's (each row's Stop).
function transfersNow() {
  const list = [];
  if (txFile) {
    list.push({ deliveryId: txFile.deliveryId || null, direction: 'tx', name: txFile.name, size: txFile.size,
      done: txAcked(txFile) });
  }
  if (rxFile) list.push({ deliveryId: rxFile.deliveryId || null, direction: 'rx', name: rxFile.name, size: rxFile.size, done: rxFile.got });
  return list;
}

// state.closing: how the link is closing, for the page's link button and status.
//   wait        the operator's Disconnect waiting for files / ACKs (why says which)
//   disconnect  DISCONNECT sent, waiting for DISCONNECTED (also the queue's
//               and after-file's)
//   gap         Stop (or a file's Stop): ABORT on the peer's next SN line
//   fallback    DISCONNECT unanswered: ABORT once clear
//   force       Force disconnect, or a second Stop
//   drain       DISCONNECTED; the last data still being read
// timedOut: no DISCONNECTED within STOP_DISCONNECT_MAX_MS.
let disconnectingSince = 0;
let closingTimer = null;
function closingDisconnecting() {
  disconnectingSince = Date.now();
  clearTimeout(closingTimer);
  closingTimer = setTimeout(syncClosing, stopDisconnectMaxMs() + 20);
}
function closingDisconnectingEnded(session) {
  clearTimeout(closingTimer);
  closingTimer = null;
  disconnectingSince = 0;
  if (session === 'idle') discBy = '';
}
function closingMode() {
  const s = stopping;
  if (!s) return state.session === 'disconnecting' ? 'disconnect' : null;
  if (s.phase === 'wait') return 'wait';
  if (s.phase === 'disconnect') return 'disconnect';
  if (s.guard) return 'force';
  if (s.fallback) return 'fallback';
  if (s.phase === 'sn') return 'gap';
  return 'force'; // a second Stop: ABORT once clear
}
function closingNow() {
  if (state.session === 'idle') return null;
  if (drain) return { mode: 'drain', by: discBy || 'peer', since: drain.startedAt, timedOut: false, deliveryId: null, why: '' };
  const s = stopping;
  const mode = closingMode();
  if (!mode) return null;
  const since = s ? s.startedAt : disconnectingSince;
  const maxMs = (s && s.maxMs) || stopDisconnectMaxMs();
  const timedOut = !!(s && s.fallback) || (mode === 'disconnect' && since > 0 && Date.now() - since >= maxMs);
  return { mode, by: (s && s.by) || discBy || 'operator', since, timedOut, deliveryId: (s && s.deliveryId) || null, why: (s && s.phase === 'wait' && s.why) || '' };
}
// Sends the state if the closing changed without a setState (a Stop phase moved on).
function syncClosing() {
  if (JSON.stringify(closingNow()) !== JSON.stringify(state.closing)) setState({});
}

// ---- Settings: "Disconnect after my file is delivered" (VardeFM) ---------
//
// Our file confirmed delivered (the peer's matching ACK; a hand-off to a relay
// isn't delivery) starts one wait. It looks again at least every
// AFTER_FILE_RECHECK_MS, with no time limit, and sends one DISCONNECT when
//   - nothing of ours is uploading from the page, sending, awaiting its ACK,
//     left in the modem, or queued and due for this peer
//   - nothing of the peer's is coming in, announced (FWD) or partly received
//   - AFTER_FILE_QUIET_MS has passed since the delivery, the last chat line
//     either way and the last file start / end. Control messages don't count:
//     S/N reports come every 10 s.
// The quiet time counts from the delivery too: a file the peer has just started
// can't be seen until its first bytes arrive. The wait ends without a
// DISCONNECT at the link's end, Stop, Disconnect, the setting turned off, or a
// later file of ours failing (so it can be resent). A link the queue placed is
// relayHangUp's.
// ORTOO_AFTER_FILE_QUIET_MS (read at startup) overrides the 10 s for tests;
// the page's text says 10 s (public/app.js AFTER_FILE_VARDEFM).
const AFTER_FILE_QUIET_MS = envMs('ORTOO_AFTER_FILE_QUIET_MS', 10000);
const AFTER_FILE_RECHECK_MS = 1000;
let afterFile = null; // the wait: { quietFrom, timer, why }
let uploads = 0;      // /api/sendfile bodies still arriving from the page
let linkPlacedByQueue = false;

function afterFileStart() {
  if (!settings.autoDisconnectAfterFile || state.session !== 'connected' || linkPlacedByQueue || stopping) return;
  if (!afterFile) {
    afterFile = { quietFrom: 0, timer: null, why: '' };
    debug(`after file: delivered; disconnecting once nothing is going and ${AFTER_FILE_QUIET_MS} ms are quiet`);
  }
  afterFile.quietFrom = Date.now();
  afterFileLater(AFTER_FILE_RECHECK_MS);
}

// A chat line, or a file starting or ending: the quiet time starts again.
function afterFileTouch() {
  if (afterFile) afterFile.quietFrom = Date.now();
}

function afterFileCancel(why) {
  if (!afterFile) return;
  clearTimeout(afterFile.timer);
  afterFile = null;
  debug(`after file: wait ended (${why})`);
}

// e: the awaitingConfirm entry of a file that failed. One we only relay for
// another station goes back to the queue and doesn't end the wait.
function afterFileFailed(e) {
  if (e.relayItem) {
    const item = relay.get(e.relayItem);
    if (!item || !item.own) return;
  }
  afterFileCancel(`"${e.name}" not delivered`);
}

function afterFileLater(ms) {
  clearTimeout(afterFile.timer);
  afterFile.timer = setTimeout(afterFileCheck, ms);
}

function afterFileBlocked() {
  if (uploads) return 'a file is being uploaded';
  if (relayJob) return 'a queue item is in flight';
  if (dueForPeer()) return 'a queue item is due for this station';
  if (dataBuf.length) return 'a message is partly received';
  return snrBusy(); // a file either way, announced or awaiting its ACK; data in the modem
}

function afterFileCheck() {
  if (!afterFile) return;
  if (state.session !== 'connected') { afterFileCancel(`session ${state.session}`); return; }
  const why = afterFileBlocked();
  if (why !== afterFile.why) {
    afterFile.why = why;
    // "bytes waiting" changes with every BUFFER line; the rest only now and then
    if (why && !/bytes waiting/.test(why)) debug(`after file: waiting (${why})`);
  }
  if (why) { afterFileLater(AFTER_FILE_RECHECK_MS); return; }
  const left = afterFile.quietFrom + AFTER_FILE_QUIET_MS - Date.now();
  if (left > 0) { afterFileLater(Math.min(left, AFTER_FILE_RECHECK_MS)); return; }
  // Our S/N report goes first (DISCONNECT is on the other port: a head start),
  // and a new Ortoo peer's first one gets its few seconds. Checked again after both.
  if (snrFlush({ hangUp: true })) { afterFileLater(SNR_HANGUP_LEAD_MS); return; }
  if (snrHoldDisconnect(afterFileCheck)) { afterFileLater(AFTER_FILE_RECHECK_MS); return; }
  afterFileCancel('disconnecting');
  addLog('sys', 'File delivered; disconnecting (Settings: disconnect after file)');
  discBy = 'afterFile';
  varaSend('DISCONNECT');
  setState({ session: 'disconnecting' });
}

const viaText = (vias) => vias.join(', ');
// Connect and Ping: the station called as a Via, or the same station twice: 400 with this ('' if fine).
function viaPathError(target, vias) {
  if (vias.some((v) => sameCall(v, target))) return 'The station you call can\'t also be a Via.';
  if (vias.length === 2 && sameCall(vias[0], vias[1])) return 'Via 1 and Via 2 are the same station.';
  return '';
}
const callFailText = (c) => {
  const vias = c.vias || [];
  if (!c.clearSeen) return `Channel busy, call to ${c.target}${vias.length ? ` via ${viaText(vias)}` : ''} cancelled`;
  if (!vias.length) return `No answer from ${c.target} (busy, out of range, or not listening)`;
  // A Via call: the far station, or a middle one whose modem isn't a digipeater.
  const all = [c.target, ...vias];
  const modems = vias.length > 1 ? 'their modems aren\'t' : 'its modem isn\'t';
  return `No answer from ${c.target} via ${viaText(vias)} (${all.slice(0, -1).join(', ')} or ${all[all.length - 1]} not reachable, or ${modems} running --digi)`;
};
// One line for a call that did not connect; the queue's line also says what happens next.
function callFailed(c) {
  if (c && c.cancelling) { // the operator's pending cancel: the call ended by itself
    debug(`cancel: the call to ${c.target} ended without connecting after ${Date.now() - c.startedAt} ms: nothing more to send`);
    cancelEndLine(c, c.cancelWhat, false);
    abortWait = null;
    return;
  }
  if (pingJob && pingJob.phase === 'calling') {
    const text = pingFailText(c, pingJob);
    debug(`ping: call to ${pingJob.target} ended without connecting after ${Date.now() - c.startedAt} ms: ${text}`);
    addLog('sys', text, { tone: 'warn' });
    pingClear('the call failed');
    abortWait = null; // the modem ran (or dropped) this call: no hold left
    return;
  }
  const text = callFailText(c);
  debug(`call to ${c.target} ended without connecting after ${Date.now() - c.startedAt} ms: ${text}`);
  if (relayJob && relayJob.phase === 'calling') relayFail(text, { call: c });
  else addLog('sys', text, { tone: 'warn' });
  abortWait = null; // the modem ran (or dropped) this call: no hold left
}
function callTimedOut() {
  if (!call || state.session !== 'connecting') return;
  debug(`call to ${call.target}${call.vias.length ? ` via ${call.vias.join(' ')}` : ''}: no CONNECTED within ${call.timeoutMs / 1000} s; ABORT`);
  callFailed(abortCall());
}

let relay = null;          // relay-store.js, created below
let relayJob = null;       // { item, phase: 'calling'|'sending'|'awaiting', timer }: the one item in flight
let relayLinkOurs = null;  // callsign we called for the queue: we hang up when done
let pendingFwd = null;     // envelope from the last \x01FWD, for the file frame that follows
let clearAt = 0;
let holdoff = 0;

// Items still to go: a parked one (Cancelled / Stopped by) waits for Retry now, so it doesn't count.
const relayQueueCount = () => relay.items().filter((i) => i.status !== 'parked').length;
function relayQueueChanged() {
  const n = relay ? relayQueueCount() : 0;
  if (state.relayQueue !== n) setState({ relayQueue: n });
}

const myCall = () => settings.callsign.toUpperCase();
// Connect / Send File To / a queued call naming our own call sign (SSID included).
const ownCallText = () => `That's your own call sign (${myCall()}).`;
const clockOf = (ts) => { const d = new Date(ts); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
const utcStamp = () => new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z'); // 20261113T204512Z
function utcToClock(utc) {
  const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(utc);
  return m ? clockOf(Date.UTC(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +m[6])) : hhmm();
}

function newMsgId() {
  return `${myCall()}_${utcStamp()}_${crypto.randomBytes(3).toString('hex')}`;
}

// "W6ABC*,W6DEF" ⇄ [{ call: 'W6ABC', done: true }, { call: 'W6DEF', done: false }]; null if malformed.
function parsePath(tok) {
  if (tok === '-') return [];
  const hops = tok.split(',').map((h) => /^([A-Z0-9]{3,7}(?:-\d{1,2})?)(\*?)$/i.exec(h));
  if (!hops.length || hops.length > MAX_VIAS || hops.some((m) => !m)) return null;
  return hops.map((m) => ({ call: m[1].toUpperCase(), done: m[2] === '*' }));
}
const fmtPath = (route) => (route.length ? route.map((h) => h.call + (h.done ? '*' : '')).join(',') : '-');

function relayLabel(item) {
  if (item.kind !== 'file') return `${item.kind === 'dlv' ? 'Receipt' : 'Undeliverable notice'} for ${item.name || item.msgid}`;
  return item.own ? item.name : `Relay ${item.name} (${item.origin} → ${item.dest})`;
}

// The item's row in Deliveries. Our own files use the tx statuses (queued,
// calling, sending, awaiting); relayed traffic the relay ones (rqueued, rsending).
const RELAY_ROW_STATUS = { queued: 'rqueued', calling: 'rcalling', sending: 'rsending', awaiting: 'rsending' };
function relayRow(item, patch) {
  if (!item) return null;
  const p = { hop: item.nextHop, nextAt: item.nextAt, ...patch };
  if (!item.own) {
    p.status = RELAY_ROW_STATUS[p.status] || p.status;
    p.notice = item.kind === 'file' ? undefined : item.kind;
  }
  return deliveries.update(item.deliveryId, p);
}

// A queued item whose row isn't in today's list (it was queued on an earlier
// day) gets a new one.
function ensureRow(item) {
  if (deliveries.get(item.deliveryId)) return;
  const parked = item.status === 'parked' ? { status: parkedRowStatus(item), parked: true, by: item.stoppedBy || undefined } : { status: 'queued' };
  const since = { ts: item.createdAt }; // the item's time, not now (the server's start)
  const e = item.own
    ? deliveries.add({ dir: 'tx', peer: item.dest, via: item.route.map((h) => h.call), name: item.name, size: item.size, hop: item.nextHop, ...parked }, since)
    : deliveries.add({ dir: 'relay', peer: item.origin || '?', to: item.dest || '?', name: item.name || item.msgid, size: item.size ?? null, status: 'rqueued', hop: item.nextHop }, since);
  relay.update(item.id, { deliveryId: e.id });
  if (item.own && item.route.length) relay.sent.set(item.msgid, { deliveryId: e.id });
}

// ---- origin: Send File with To / Via (or To only, while not connected) --

function queueOwnFile({ name, data, to, vias, localPath, forced = false }) {
  const msgid = newMsgId();
  const crc = zlib.crc32(data);
  const firstHop = vias[0] || to;
  const dl = deliveries.add({ dir: 'tx', peer: to, via: vias, name, size: data.length, path: localPath, status: 'queued', hop: firstHop });
  const item = relay.add({
    kind: 'file', own: true, msgid, origin: myCall(), dest: to,
    route: vias.map((call) => ({ call, done: false })),
    nextHop: firstHop, prevHop: null, name, size: data.length, crc, nextAt: Date.now(), deliveryId: dl.id,
    ...(forced ? { forced: true } : {}), // Send anyway while repeating: its first call isn't held
  }, data);
  if (vias.length) relay.sent.set(msgid, { deliveryId: dl.id, name, crc, size: data.length, dest: to, vias, status: 'queued' });
  debug(`relay: queued own file "${name}" msgid ${msgid} to ${to}${vias.length ? ` via ${vias.join(',')}` : ''} (item ${item.id})`);
  addLog('sys', `File ${name} (${fmtBytes(data.length)}) queued for ${to}${vias.length ? ` via ${vias.join(', ')}` : ''}`, sentRef(dl.id, name));
  setImmediate(pumpRelay);
  return item;
}

// ---- receiving a FWD envelope and the file after it ---------------------

const FWD_RE = /^FWD (\S+) (\S+) (\S+) (\S+)$/;

// Can dataBuf still start what may follow a FWD: its frame, or another FWD?
function mayFollowFwd(buf, head) {
  const fm = FILE_PREFIX_RE.exec(head);
  if (fm) return Number(fm[1]) <= MAX_RECV_FILE;
  if (/^\d{1,9}$/.test(head)) return true; // only digits so far
  const pm = PREFIX_RE.exec(head);
  if (!pm) return false;
  const start = pm[0].length;
  const type = '\x01FWD ';
  if (!type.startsWith(buf.subarray(start, start + type.length).toString('latin1'))) return false;
  const c = countedText(buf, start, Number(pm[1]));
  if (c.wait) return true;
  return !!c.bytes && FWD_RE.test(buf.subarray(start + 1, start + c.bytes).toString('utf8').replace(/[\r\n]+$/, ''));
}

// The announced frame didn't follow its FWD. On VardeFM the sender gets a NACK
// it can retry on: with none, the ACK of a later file with the same name and
// bytes would mark the relay handed over. No second NACK for a refused FWD (it
// would fail another of the sender's files), and none once the link has ended.
function dropFwd(why) {
  const fwd = pendingFwd;
  pendingFwd = null;
  const nack = fwd.role !== 'reject' && !drain && state.session !== 'idle';
  debug(`relay: FWD ${fwd.msgid} dropped (${why}); ${nack ? 'NACK to the sender' : 'no NACK'}`);
  if (nack) sendControl('NACK DECODE ERROR incoming file');
}

function onFwd(msgid, origin, dest, pathTok) {
  const me = myCall();
  const route = parsePath(pathTok);
  const env = { msgid, origin, dest, from: state.peer, via: (route || []).map((h) => h.call) };
  const i = route ? route.findIndex((h) => !h.done) : -1;
  if (route && i !== -1 && sameCall(route[i].call, me)) {
    if (!settings.relayFiles) {
      sendControl('NACK RELAY DISABLED');
      pendingFwd = { ...env, role: 'reject' };
      addLog('sys', `Refused to relay a file from ${origin} to ${dest}: "Relay files for other stations" is off`);
      return;
    }
    const marked = route.map((h, k) => (k === i ? { ...h, done: true } : h));
    const next = marked.find((h) => !h.done);
    pendingFwd = { ...env, role: 'relay', route: marked, nextHop: next ? next.call : dest };
  } else if (route && i === -1 && sameCall(dest, me)) {
    pendingFwd = { ...env, role: 'dest' };
  } else {
    sendControl('NACK MISROUTED');
    pendingFwd = { ...env, role: 'reject' };
    addLog('sys', `Refused a relayed file from ${origin} to ${dest}: this station is not next on its path (${pathTok})`);
    return;
  }
  debug(`relay: FWD ${msgid} ${origin}→${dest} path ${pathTok}: ${pendingFwd.role}${pendingFwd.nextHop ? `, next hop ${pendingFwd.nextHop}` : ''}`);
}

// Called by finishRxFile for a file that came with a FWD. Returns true when
// it is fully handled here; false = save it as an ordinary received file
// (we are the destination).
function relayReceivedFile(f, name, content) {
  const fwd = f.fwd;
  if (fwd.role === 'reject') { debug(`relay: refused file "${name}" (${fwd.msgid}) dropped`); return true; }
  const ack = `ACK ${crc32Hex(content)} ${content.length} ${name}`;
  if (relay.seen.get(fwd.msgid) || relay.items().some((x) => x.kind === 'file' && x.msgid === fwd.msgid)) {
    sendControl(ack);
    deliveries.update(f.deliveryId, { name, size: content.length, status: 'duplicate' });
    addLog('sys', `${name} from ${fwd.origin} was already ${fwd.role === 'dest' ? 'received' : 'relayed'} (${fwd.msgid}); `
      + 'confirmed again, not delivered twice');
    return true;
  }
  if (fwd.role === 'dest') return false;

  let item;
  try {
    item = relay.add({
      kind: 'file', own: false, msgid: fwd.msgid, origin: fwd.origin, dest: fwd.dest, route: fwd.route,
      nextHop: fwd.nextHop, prevHop: fwd.from, name, size: content.length, crc: zlib.crc32(content),
      nextAt: Date.now(), deliveryId: f.deliveryId,
    }, content);
  } catch (err) {
    sendControl('NACK RELAY FAILED');
    deliveries.update(f.deliveryId, { name, size: content.length, status: 'rfailed', reason: `could not store it (${err.code || err.message})` });
    addLog('sys', `Relay: could not store ${name} from ${fwd.origin} (${err.message}); NACK sent`, { tone: 'fail' });
    return true;
  }
  relay.seen.set(fwd.msgid, { role: 'relay', from: fwd.from, origin: fwd.origin, dest: fwd.dest, name, deliveryId: f.deliveryId });
  const sent = sendControl(ack);
  relayRow(item, { name, size: content.length, status: 'queued' });
  addLog('sys', `Relay: stored ${name} (${fmtBytes(content.length)}) from ${fwd.origin} for ${fwd.dest}; `
    + `will forward to ${fwd.nextHop}${sent ? '' : ' (confirmation NOT sent: link down)'}`);
  return true;
}

// ---- receipts and undeliverable notices ---------------------------------

function onNotice(n) {
  sendControl(`ACK ${n.kind.toUpperCase()} ${n.msgid}`);
  const key = `${n.kind.toUpperCase()} ${n.msgid}`;
  if (relay.notices.get(key)) return debug(`relay: ${key} already handled; confirmed again`);
  relay.notices.set(key, {});

  const sent = relay.sent.get(n.msgid);
  if (sent) return originNotice(n, sent);
  const seen = relay.seen.get(n.msgid);
  if (seen && seen.role === 'relay' && seen.from) {
    return queueNotice(n, { to: seen.from, deliveryId: seen.deliveryId, name: seen.name, origin: seen.origin, dest: n.dest || seen.dest });
  }
  return debug(`relay: ${key} for a message this station did not send or relay; ignored`);
}

// shown: the reason for this station's own row, when it differs from the one sent (n.reason).
function queueNotice(n, { to, deliveryId, name, origin, dest, shown }) {
  const item = relay.add({
    kind: n.kind, own: false, msgid: n.msgid, dest: dest || null, origin: origin || null, crcHex: n.crcHex, utc: n.utc,
    reason: n.reason, shownReason: shown || null, nextHop: to, name, nextAt: Date.now(), deliveryId,
  });
  ensureRow(item);
  relayRow(relay.get(item.id), { status: 'queued', reason: shown || n.reason });
  addLog('sys', `Relay: ${n.kind === 'dlv' ? 'delivery receipt' : 'undeliverable notice'} for ${name || n.msgid} queued for ${to}`);
  setImmediate(pumpRelay);
}

// Our own relayed file has its final outcome (receipt, notice, refusal, cancel).
const SENT_FINAL = new Set(['delivered', 'undeliverable', 'mismatch', 'rejected', 'cancelled']);
function sentFinal(msgid) {
  const s = relay.sent.get(msgid);
  return !!s && SENT_FINAL.has(s.status);
}

// At the origin: the final word on a relayed file. A retransmission of it
// still waiting in our queue (its first hop ACK was lost) is no longer needed.
function originNotice(n, sent) {
  for (const i of relay.items()) {
    if (i.own && i.msgid === n.msgid && !(relayJob && relayJob.item.id === i.id)) relay.remove(i.id);
  }
  const ref = sentRef(sent.deliveryId, sent.name);
  if (n.kind === 'dlv') {
    if (parseInt(n.crcHex, 16) !== sent.crc) {
      relay.sent.set(n.msgid, { status: 'mismatch' });
      deliveries.update(sent.deliveryId, { status: 'mismatch' });
      addLog('sys', `✗ ${sent.name}: ${n.dest} received a different file (checksum mismatch)`, { tone: 'fail', ...ref });
      return;
    }
    const at = utcToClock(n.utc);
    relay.sent.set(n.msgid, { status: 'delivered' });
    deliveries.update(sent.deliveryId, { status: 'rdelivered', at, dest: n.dest, via: sent.vias });
    rememberSendTo(sent.dest || n.dest, sent.vias || []);
    addLog('sys', `✓ Delivered: ${sent.name} to ${n.dest} via ${sent.vias.join(', ')} at ${at}`, { tone: 'ok', ...ref });
    return;
  }
  if (sent.status === 'delivered') { debug(`relay: UND for ${n.msgid} after its receipt; ignored`); return; }
  relay.sent.set(n.msgid, { status: 'undeliverable' });
  deliveries.update(sent.deliveryId, { status: 'undeliverable', reason: n.reason });
  addLog('sys', `✗ ${sent.name} undeliverable: ${n.reason}`, { tone: 'fail', ...ref });
}

function onNoticeAck(kind, msgid) {
  const job = relayJob;
  if (!job || job.item.kind !== kind || job.item.msgid !== msgid) return debug(`relay: ACK ${kind.toUpperCase()} ${msgid} not expected; ignored`);
  return relayDone(job.item);
}

// "? No receipt yet" once RECEIPT_TIMEOUT_MS has passed since the hand-off.
function checkReceipts() {
  const now = Date.now();
  for (const [msgid, s] of relay.sent.all()) {
    if ((s.status === 'handed' || s.status === 'relaying') && s.handedAt && now - s.handedAt > RECEIPT_TIMEOUT_MS) {
      relay.sent.set(msgid, { status: 'noreceipt' });
      deliveries.update(s.deliveryId, { status: 'noreceipt' });
      addLog('sys', `? ${s.name}: no receipt yet from ${s.dest}`, { tone: 'warn', ...sentRef(s.deliveryId, s.name) });
    }
  }
}

// ---- the queue: one item in flight at a time ----------------------------

function pumpRelay() {
  checkReceipts();
  if (relayJob || state.vara !== 'online' || drain) return;
  if (stopHeldText()) return; // Stop Ortoo from the page: nothing new is called while Ortoo stops
  if (stationSetupHeldText()) return; // nor while Change... starts Station Setup (item 9)
  const now = Date.now();
  // Overall cap: anything queued QUEUE_MAX_AGE_MS ago gives up, called or not (e.g. a channel that never cleared).
  for (const i of relay.items()) {
    // Parked "Cancelled" (our own Stop): only taken out of the queue; the row stays as it is.
    if (i.status === 'parked' && i.parked === 'cancelled' && now - (i.createdAt || now) >= QUEUE_MAX_AGE_MS) {
      relay.remove(i.id);
      deliveries.update(i.deliveryId, { parked: false });
      debug(`relay: cancelled "${i.name}" (item ${i.id}) out of the queue: ${QUEUE_MAX_AGE_MS / (60 * MINUTE_MS)} h since it was queued`);
      continue;
    }
    if ((i.status === 'queued' || i.status === 'parked') && now - (i.createdAt || now) >= QUEUE_MAX_AGE_MS) {
      relay.remove(i.id); // relayGiveUp removes it too; first, so it isn't picked below
      relayGiveUp(i, `not delivered within ${QUEUE_MAX_AGE_MS / (60 * MINUTE_MS)} h of being queued (${triesText(i)})`, 1);
    }
  }
  // A ping (DECISIONS 4 a): nothing called or sent until it ends; no item's next try moves.
  if (pingJob) {
    if (!pingJob.heldSaid && relay.items().some((i) => i.status === 'queued')) {
      pingJob.heldSaid = true;
      debug(`relay: queue held: a ping to ${pingJob.target} is running`);
    }
    return;
  }
  if (now - abortedAt < ABORT_SETTLE_MS) return; // let the aborted call's DISCONNECTED arrive first
  const due = (i) => i.status === 'queued' && (i.nextAt || 0) <= now;
  if (state.session === 'connected') {
    // A link with the next hop is up (ours or theirs): use it.
    if (txFile || awaitingConfirm.length || receivingFile() || stopping) return; // stopping: the link is being closed
    const item = relay.items().find((i) => due(i) && sameCall(i.nextHop, state.peer));
    if (item) startRelaySend(item);
    return;
  }
  if (state.session !== 'idle' || state.busy || pendingConnect) { clearAt = 0; return; }
  if (state.digiActive) {
    // Our modem repeats for others: no call into it, but for our own file sent with Send anyway.
    const forced = relay.items().find((i) => due(i) && i.own && i.forced && !i.attempts);
    if (!forced) { clearAt = 0; relayHoldForRepeats(now); return; }
    callForRelay(forced);
    return;
  }
  if (!clearAt) { clearAt = now; holdoff = HOLDOFF_MS[0] + Math.random() * (HOLDOFF_MS[1] - HOLDOFF_MS[0]); }
  const item = relay.items().filter(due).sort((a, b) => (a.nextAt || 0) - (b.nextAt || 0))[0];
  if (!item) return;
  // Our own new file goes at once; anything else waits the holdoff after the channel clears.
  if (!(item.own && !item.attempts) && now - clearAt < holdoff) return;
  callForRelay(item);
}

// Due items while our modem repeats for others (Digipeater repeats): not called, not counted; their
// row says so (also after a Retry now). digiEnd() lets them go.
function relayHoldForRepeats(now) {
  for (const item of relay.items()) {
    if (item.status !== 'queued' || (item.nextAt || 0) > now) continue;
    const e = deliveries.get(item.deliveryId);
    if (e && e.held !== 'repeating') relayRow(item, { status: 'queued', held: 'repeating' });
    if (digiHeld.has(item.id)) continue;
    digiHeld.add(item.id);
    debug(`relay: ${relayLabel(item)} held: repeating for other stations; called ${DIGI_QUIET_MS / 1000} s after the last repeat`);
  }
}
function relayReleaseRepeats() {
  for (const id of digiHeld) {
    const item = relay.get(id);
    if (item && item.status === 'queued') relayRow(item, { status: 'queued' });
  }
  digiHeld.clear();
  setImmediate(pumpRelay);
}

// What a queue item went through, for the 6 h give-up: its calls and sends, and
// how many of them counted (attempts grows only for a counted failure: a call
// with BUSY around it, a Retry now, a parked send don't). "(0 attempts)" read as
// if it had never been tried (12-02).
function triesText(i) {
  const n = i.attempts || 0;
  const calls = i.calls || 0;
  const sends = i.sends || 0;
  const last = `${i.stoppedBy ? `; stopped by ${i.stoppedBy}` : ''}${i.lastError ? `; last: ${i.lastError}` : ''}`;
  // An item from a build before calls/sends were kept: its counted attempts, as then.
  if (i.calls === undefined && i.sends === undefined && n) return `${n} attempt${n === 1 ? '' : 's'}${last}`;
  if (!calls && !sends) return `never called${last}`;
  const did = [calls && `${calls} call${calls === 1 ? '' : 's'}`, sends && `sent ${sends === 1 ? 'once' : `${sends} times`}`].filter(Boolean).join(', ');
  return `${did}, ${n ? `${n} counted` : 'none counted'}${last}`;
}
function callForRelay(item) {
  const job = { item, phase: 'calling' };
  relayJob = job;
  relayLinkOurs = item.nextHop;
  relay.update(item.id, { status: 'sending', forced: undefined }); // Send anyway: this call only
  relayRow(item, { status: 'calling' });
  // Queued before our call sign changed to the next hop's: never call ourselves.
  if (sameCall(item.nextHop, myCall())) { relayLinkOurs = null; relayFail(ownCallText(), { final: true }); return; }
  const which = item.retryAt != null ? ' (retry now)' : item.attempts ? ` (attempt ${item.attempts + 1})` : '';
  // digis: a file first sent on a link through digipeaters (Connect Via): called the same way.
  const digis = item.digis || [];
  addLog('sys', `${relayLabel(item)}: calling ${item.nextHop}${digis.length ? ` via ${digis.join(', ')}` : ''}${which}…`);
  pendingConnect = null;
  if (!varaSend(`CONNECT ${settings.callsign} ${item.nextHop}${digis.length ? ` VIA ${digis.join(' ')}` : ''}`)) { relayFail('modem not connected'); return; }
  relay.update(item.id, { calls: ((relay.get(item.id) || item).calls || 0) + 1 });
  setState({ session: 'connecting', peer: item.nextHop });
  startCall(item.nextHop, digis); // callTimeoutMs(hops), then ABORT and callFailed()
  if (digis.length) pendingConnect = { target: item.nextHop, vias: digis, queued: true }; // the route on CONNECTED (onConnected)
}

function relayOnConnected(peer) {
  const job = relayJob;
  if (job && job.phase === 'calling') {
    clearTimeout(job.timer);
    if (sameCall(peer, job.item.nextHop)) { linkPlacedByQueue = true; startRelaySend(job.item); return; }
    // Someone else's link came up instead: try again later, not counted as a failed attempt.
    relayJob = null;
    relayLinkOurs = null;
    relay.update(job.item.id, { status: 'queued' });
    relayRow(job.item, { status: 'queued' });
    debug(`relay: link with ${peer} came up while calling ${job.item.nextHop}; ${job.item.id} back in the queue`);
    return;
  }
  setTimeout(pumpRelay, 300); // use the link if it is with a next hop of ours
}

function relayOnLinkEnded(peer) {
  // (A call that never connected was already handled by finishDrain → callFailed.)
  if (relayJob && relayJob.phase === 'calling') relayFail(callFailText({ target: relayJob.item.nextHop, clearSeen: true }));
  if (!peer || sameCall(peer, relayLinkOurs)) relayLinkOurs = null;
  clearAt = 0;
  for (const [msgid, s] of relay.sent.all()) {
    if (s.status !== 'handed') continue;
    relay.sent.set(msgid, { status: 'relaying' });
    deliveries.update(s.deliveryId, { status: 'relaying' });
  }
}

function startRelaySend(item) {
  if (relayJob) clearTimeout(relayJob.timer);
  const job = { item, phase: 'sending' };
  relayJob = job;
  relay.update(item.id, { status: 'sending', sends: ((relay.get(item.id) || item).sends || 0) + 1 });
  relayRow(item, { status: 'sending' });

  if (item.kind !== 'file') {
    const text = item.kind === 'dlv' ? `DLV ${item.msgid} ${item.dest} ${item.crcHex} ${item.utc}` : `UND ${item.msgid} ${item.reason}`;
    if (!sendControl(text)) { relayFail('link down'); return; }
    job.phase = 'awaiting';
    job.timer = setTimeout(() => { if (relayJob === job) relayFail(`no confirmation from ${item.nextHop}`); }, CONFIRM_TIMEOUT_MS);
    return;
  }

  const data = relay.readData(item);
  if (!data) { relayFail('the stored copy is missing', { final: true }); return; }
  if (item.route.length) sendControl(`FWD ${item.msgid} ${item.origin} ${item.dest} ${fmtPath(item.route)}`);
  const { safeName, frame } = encodeFileFrame(item.name, data);
  debug(`relay: sending "${safeName}" (${item.msgid}) to ${item.nextHop}: ${data.length} bytes, ${frame.length} on the wire`);
  if (snrSess && snrSess.helloTimer) snrHelloNow('our file goes'); // the held hello first
  debugData('>', frame);
  dataSock.write(frame);
  txFile = { name: safeName, size: frame.length, origSize: data.length, crc: item.crc, sawBuffer: false, deliveryId: item.deliveryId, relayItem: item.id };
  txFile.fallback = setTimeout(() => { if (txFile && !txFile.sawBuffer && state.buffer === 0) finishTxFile(); }, 15000);
  afterFileTouch();
  setState({ transfer: { direction: 'tx', name: safeName, size: frame.length, done: 0 } });
  addLog('sys', item.own
    ? `Sending file ${safeName} (${fmtBytes(data.length)}) to ${item.nextHop}${item.route.length ? ` for ${item.dest}` : ''}…`
    : `Relay: forwarding ${safeName} to ${item.nextHop}…`, item.own ? sentRef(item.deliveryId, safeName) : {});
}

// The next hop confirmed a file (ok = checksum and size match).
function relayHopAck(e, ok, crcHex) {
  const item = relay.get(e.relayItem);
  if (!item) return;
  if (!ok) { relayFail(`${e.peer} received a different file (checksum mismatch)`); return; }
  relayDone(item, { crcHex });
}

// The next hop answered our FWD with NACK RELAY DISABLED / MISROUTED / RELAY FAILED: final.
function relayRefused(e, what) {
  const item = relay.get(e.relayItem);
  if (!item || !item.own) { relayFail(`${what} at ${e.peer}`, { final: true }); return; }
  if (relayJob) clearTimeout(relayJob.timer);
  relayJob = null;
  relay.remove(item.id);
  if (item.route.length) relay.sent.set(item.msgid, { status: 'rejected' });
  deliveries.update(item.deliveryId, { status: 'rejected', reason: `${what} (${e.peer})` });
  addLog('sys', `✗ ${item.name} rejected by ${e.peer}: ${what}`, { tone: 'fail', ...sentRef(item.deliveryId, item.name) });
  relayHangUp();
}

function relayDone(item, { crcHex } = {}) {
  if (relayJob) clearTimeout(relayJob.timer);
  relayJob = null;
  const at = hhmm();
  if (item.kind === 'file' && item.own) {
    if (!item.route.length) { // direct: the ACK is the receipt
      deliveries.update(item.deliveryId, { status: 'delivered', at });
      rememberSendTo(item.dest || item.nextHop);
      afterFileStart();
      addLog('sys', `✓ Delivered: ${item.name}, confirmed by ${item.nextHop} at ${at}`, { tone: 'ok', ...sentRef(item.deliveryId, item.name) });
    } else if (sentFinal(item.msgid)) {
      // A retransmission confirmed after the receipt (or notice) already came back.
      debug(`relay: ${item.msgid} confirmed again by ${item.nextHop}; already ${relay.sent.get(item.msgid).status}`);
    } else {
      relay.sent.set(item.msgid, { status: 'handed', handedAt: Date.now() });
      deliveries.update(item.deliveryId, { status: 'handed', hop: item.nextHop });
      addLog('sys', `${item.name} handed to ${item.nextHop} for relay to ${item.dest}. ${item.nextHop} now delivers it and will tell you if it can't.`, sentRef(item.deliveryId, item.name));
    }
  } else if (item.kind === 'file') {
    relayRow(item, { status: 'rforwarded', at });
    if (sameCall(item.nextHop, item.dest)) {
      // Last relay: the destination's matching ACK becomes the receipt.
      addLog('sys', `Relay: ${item.name} delivered to ${item.dest}`, { tone: 'ok' });
      queueNotice({ kind: 'dlv', msgid: item.msgid, dest: item.dest, crcHex, utc: utcStamp() },
        { to: item.prevHop, deliveryId: item.deliveryId, name: item.name, origin: item.origin, dest: item.dest });
    } else {
      addLog('sys', `Relay: ${item.name} forwarded to ${item.nextHop}`);
    }
  } else {
    relayRow(item, { status: 'rpassed', at, reason: item.shownReason || item.reason });
    addLog('sys', `Relay: ${item.kind === 'dlv' ? 'receipt' : 'undeliverable notice'} for ${item.name || item.msgid} passed to ${item.nextHop}`);
  }
  relay.remove(item.id);
  // More for this station? Send it on the same link; else hang up if we called.
  if (dueForPeer()) setImmediate(pumpRelay);
  else relayHangUp();
}

// A queued item for the linked station that is due now.
function dueForPeer() {
  return relay.items().some((i) => i.status === 'queued' && sameCall(i.nextHop, state.peer) && (i.nextAt || 0) <= Date.now());
}

// Hang up a link we called, once it has been quiet for HANGUP_QUIET_MS: the
// far end may use our call to send us something (its own queue, or its
// operator), and anything still coming in postpones the hang-up.
const HANGUP_QUIET_MS = 1500;
let hangUpTimer = null;
function relayHangUp() {
  clearTimeout(hangUpTimer);
  if (!relayLinkOurs || state.session !== 'connected' || !sameCall(state.peer, relayLinkOurs) || stopping) return; // stopping: the operator closes it
  const quietFor = Date.now() - lastDataInAt;
  if (relayJob || txFile || awaitingConfirm.length || receivingFile() || quietFor < HANGUP_QUIET_MS) {
    hangUpTimer = setTimeout(relayHangUp, Math.max(250, HANGUP_QUIET_MS - quietFor));
    return;
  }
  if (dueForPeer()) {
    setImmediate(pumpRelay); // something new for this station meanwhile
    return;
  }
  // Ortoo peer: our first S/N report goes before DISCONNECT. DISCONNECT goes
  // on the command port, the report on the data
  // port: give the report a head start so the modem has it queued first.
  if (snrFlush({ hangUp: true })) { hangUpTimer = setTimeout(relayHangUp, SNR_HANGUP_LEAD_MS); return; }
  debug(`relay: done with ${relayLinkOurs}; disconnecting`);
  discBy = 'queue';
  varaSend('DISCONNECT');
  setState({ session: 'disconnecting' });
}

// ---- Ping ------------------------------------------------------------------
//
// C:\temp\ping-proposal.txt and its DECISIONS 2026-12-16. POST /api/ping { target, via1,
// via2, force }: a short Connect (CONNECT ..., VIA as Connect's), the S/N exchange of any
// session (our hello, their hello and report, our report), then our polite DISCONNECT with
// Stop's fallback (stopDisconnect, closing by 'ping'), and one line in place of the session's
// "S/N with X" (pingResult): the best reading each way, with the one rule's word
// (public/snr-band.js). The hang-up comes once their report is in, or at the reply wait
// (PING_REPLY_WAIT_MS + PING_REPLY_PER_VIA_MS a Via, from CONNECTED: their hello and report
// come after our hello, one exchange more for each hop), and only once nothing is going
// either way and the link has been quiet for HANGUP_QUIET_MS (as the queue's hang-up). Not
// put in Recent; the queue holds (pumpRelay) while a ping runs, and its items' next tries
// are not moved. The operator's Cancel, Stop, Disconnect and Force end it ("Ping X stopped").
// The called station sees a plain link and its own "S/N with" line. state.ping { target,
// vias, phase, startedAt } while it runs. Debug lines start "ping:".
// ORTOO_PING_REPLY_WAIT_MS / ORTOO_PING_REPLY_PER_VIA_MS (read at startup) override them for tests.
const PING_REPLY_WAIT_MS = envMs('ORTOO_PING_REPLY_WAIT_MS', 10000);
const PING_REPLY_PER_VIA_MS = envMs('ORTOO_PING_REPLY_PER_VIA_MS', 8000);
// { target, vias, phase: 'calling'|'measuring'|'closing', startedAt, linkedAt, end: ''|'done'|'peer'|'lost'|'stopped',
//   replyTimer, hangTimer, flushed (our report's flush before the hang-up tried), heldSaid (the queue's debug line) }
let pingJob = null;
const pingVia = (vias) => (vias.length ? ` via ${vias.join(', ')}` : '');
const pingReplyWaitMs = (n) => PING_REPLY_WAIT_MS + n * PING_REPLY_PER_VIA_MS;
function pingPublic() {
  const j = pingJob;
  return j ? { target: j.target, vias: [...j.vias], phase: j.phase, startedAt: j.startedAt } : null;
}
function pingSetPhase(phase) {
  pingJob.phase = phase;
  setState({ ping: pingPublic() });
}
function pingClear(why) {
  const j = pingJob;
  if (!j) return;
  pingJob = null;
  clearTimeout(j.replyTimer);
  clearTimeout(j.hangTimer);
  debug(`ping: ${j.target} over (${why}) after ${Date.now() - j.startedAt} ms`);
  setState({ ping: null });
  if (j.heldSaid) setImmediate(pumpRelay); // the queue's items as they were
}
function pingStart(target, vias) {
  pingJob = { target, vias: [...vias], phase: 'calling', startedAt: Date.now(), linkedAt: 0, end: '', replyTimer: null, hangTimer: null, flushed: false, heldSaid: false };
  setState({ session: 'connecting', peer: target, ping: pingPublic() });
}
// The operator ended it (Cancel call, Stop, Disconnect, Force, a file's Stop); not once our own close is going.
function pingStoppedBy(what) {
  const j = pingJob;
  if (!j || j.end || j.phase === 'closing') return;
  j.end = 'stopped';
  clearTimeout(j.replyTimer);
  clearTimeout(j.hangTimer);
  debug(`ping: ${what} by the operator while ${j.phase}`);
}
// After abortCall (Cancel call, Stop): a ping's call ended, its line given. true: the caller says nothing.
function pingCallStopped() {
  const j = pingJob;
  if (!j || j.phase !== 'calling') return false;
  addLog('sys', `Ping ${j.target}${pingVia(j.vias)} stopped`);
  pingClear('call stopped by the operator');
  return true;
}
function pingOnConnected(peer, outgoing) {
  const j = pingJob;
  if (!j || j.phase !== 'calling') return;
  if (!outgoing || !sameCall(peer, j.target)) {
    addLog('sys', `Ping ${j.target} cancelled: ${peer} connected first`, { tone: 'warn' });
    pingClear(`${peer}'s link came up instead`);
    return;
  }
  j.linkedAt = Date.now();
  pingSetPhase('measuring');
  const wait = pingReplyWaitMs(j.vias.length);
  debug(`ping: linked to ${peer}${pingVia(j.vias)} after ${j.linkedAt - j.startedAt} ms; waiting up to ${wait} ms for its S/N report`);
  j.replyTimer = setTimeout(() => {
    j.replyTimer = null;
    if (pingJob !== j || j.phase !== 'measuring' || j.end) return;
    debug(`ping: no S/N report from ${j.target} within ${wait} ms; hanging up once quiet`);
    pingHangUp();
  }, wait);
}
// As the queue's hang-up (relayHangUp): nothing going either way and HANGUP_QUIET_MS of quiet,
// our S/N report first (its head start), then DISCONNECT with Stop's fallback.
function pingHangUp() {
  const j = pingJob;
  if (!j || j.phase !== 'measuring' || j.end) return;
  clearTimeout(j.replyTimer);
  j.replyTimer = null;
  clearTimeout(j.hangTimer);
  j.hangTimer = null;
  if (state.session !== 'connected' || drain || stopping) return; // the link is closing already: its end gives the line
  const quietFor = Date.now() - lastDataInAt;
  if (uploads || txFile || awaitingConfirm.length || receivingFile() || pendingFwd || quietFor < HANGUP_QUIET_MS) {
    j.hangTimer = setTimeout(pingHangUp, Math.max(250, HANGUP_QUIET_MS - quietFor));
    return;
  }
  if (!j.flushed) {
    j.flushed = true;
    if (snrFlush({ hangUp: true })) { debug('ping: our S/N report before the hang-up'); j.hangTimer = setTimeout(pingHangUp, SNR_HANGUP_LEAD_MS); return; }
  }
  pingSetPhase('closing');
  debug(`ping: done with ${j.target}; disconnecting`);
  if (gentleLink()) { stopDisconnect(state.peer, 'Ping done', { by: 'ping' }); return; }
  discBy = 'ping';
  varaSend('DISCONNECT');
  setState({ session: 'disconnecting' });
}
// The call did not connect: callFailText's cases in a ping's words.
function pingFailText(c, j) {
  const head = `Ping ${j.target}${pingVia(j.vias)}`;
  if (c && !c.clearSeen) return `${head}: channel busy, ping cancelled`;
  if (!j.vias.length) return `${head}: no answer (busy, out of range, or not listening)`;
  const all = [...j.vias, j.target];
  const modems = j.vias.length > 1 ? 'their modems aren\'t' : 'its modem isn\'t';
  return `${head}: no answer (${all.slice(0, -1).join(', ')} or ${all[all.length - 1]} not reachable, or ${modems} running --digi)`;
}
// The result: the best reading each way (session max), "18.2 dB good" (snrText, snrBand's word).
// Routed: VardeFM's SN is the last hop's, so the stations named are the hop's (startSnrSession).
function pingResult(s, peer, j) {
  const end = j.end || (j.phase === 'closing' ? 'done' : 'peer');
  const r = s.route;
  const head = `Ping ${peer}${pingVia(r)}`;
  const val = (st) => (st.n ? `${snrText(st.max)} dB ${snrBand(st.max).word}` : '');
  const rx = val(s.rxStats);
  const tx = val(s.txStats);
  if (!rx && !tx && (end === 'peer' || end === 'lost')) return { text: `${head}: link lost before any reading`, tone: 'warn' };
  const iHear = r.length ? `I hear ${r[0]}` : 'I hear them';
  const theyHear = r.length ? `${peer} hears ${r[r.length - 1]}` : 'they hear me';
  const rxPart = rx ? `${iHear} ${rx}` : `${iHear}: not known${snLinesExpected() ? '' : ' (this modem gives no S/N)'}`;
  const txWhy = end !== 'done' ? '' : s.ortoo ? ' (no report came)' : ` (${peer} sent no S/N report: not running Ortoo?)`;
  const txPart = tx ? `${theyHear} ${tx}` : `${theyHear}: not known${txWhy}`;
  const tail = !r.length ? '(direct)' : r.length === 1 ? '(last hop only)' : `(last hops only; ${r.slice(0, -1).map((c, i) => `${c} to ${r[i + 1]}`).join(', ')} not measured)`;
  const lead = { done: `${head}: `, peer: `${head}: they hung up; `, lost: `${head}: link lost; `, stopped: `${head} stopped; ` }[end];
  debug(`ping: result (${end}): RX ${rx || 'none'} (${s.rxStats.n} reading(s)), TX ${tx || 'none'} (${s.txStats.n} report(s))`);
  return { text: `${lead}${rxPart}, ${txPart} ${tail}`, tone: end === 'peer' || end === 'lost' ? 'warn' : undefined };
}

// "15:12 (in 5 min)"
const nextTryText = (at) => `${clockOf(at)} (in ${Math.max(1, Math.ceil((at - Date.now()) / 60000))} min)`;

// This attempt failed: retry after the next delay, or give up.
// call: the failed call (callFailed); if the channel was BUSY within
// BUSY_LOOKBACK_MS before it, the attempt is not counted: BUSY not ours and not
// our ABORT's Disc exchange (lastPeerBusyAt), looking back from the call's first
// burst (a CONNECT held after our ABORT goes out up to 60 s late).
// stopped: our own Stop cut off a file relayed for another station (VardeFM):
// retried as any failed attempt, with a log line that says so.
function relayFail(reason, { final = false, call: c = null, stopped = false } = {}) {
  const job = relayJob;
  if (!job) return;
  relayJob = null;
  clearTimeout(job.timer);
  let item = relay.get(job.item.id);
  if (item && item.own && sentFinal(item.msgid)) { relay.remove(item.id); item = null; } // outcome already known
  // The BUSY that keeps this attempt from counting, and when it was (relayCallLine).
  const busyNow = !!c && peerBusy();
  const busyAt = !c ? 0 : busyNow ? Date.now() : !c.clearSeen ? c.startedAt
    : lastPeerBusyAt >= (c.airAt || (c.holdUntil ? Math.min(c.holdUntil, Date.now()) : c.startedAt)) - BUSY_LOOKBACK_MS ? lastPeerBusyAt : 0;
  const busy = !!busyAt;
  const calling = job.phase === 'calling';
  // A Retry-now call that did not connect: not counted, and the schedule it
  // jumped stays as it was (unless that time has passed meanwhile: then it
  // stood in for the scheduled try and is handled as one).
  const retryAt = item && item.retryAt != null ? item.retryAt : null;
  if (item && retryAt != null) relay.update(item.id, { retryAt: null });
  if (item && retryAt != null && retryAt > Date.now() && job.phase === 'calling' && !final) {
    if (calling) relayCallLine(job, reason, 'not counted: Retry now');
    relay.update(item.id, { status: 'queued', nextAt: retryAt, lastError: reason });
    relayRow(relay.get(item.id), { status: 'queued' });
    addLog('sys', `${relayLabel(item)}: retry now: ${reason} (not counted); next try still at ${nextTryText(retryAt)}`);
  } else if (item && busy && !final) {
    if (calling) relayCallLine(job, reason, `not counted: BUSY at ${new Date(busyAt).toISOString().slice(11, 19)}`);
    const step = Math.min(item.attempts || 0, RETRY_DELAYS_MS.length - 1); // same backoff step again
    const nextAt = Date.now() + RETRY_DELAYS_MS[step];
    relay.update(item.id, { status: 'queued', nextAt, lastError: reason });
    relayRow(item, { status: 'queued' });
    addLog('sys', `${relayLabel(item)}: ${reason}; not counted: channel was busy; next try at ${nextTryText(nextAt)}`);
  } else if (item) {
    const attempts = (item.attempts || 0) + 1;
    if (calling) relayCallLine(job, reason, `attempt ${attempts} counted`);
    if (final || attempts > RETRY_DELAYS_MS.length) {
      relayGiveUp(item, reason, attempts);
    } else {
      const nextAt = Date.now() + RETRY_DELAYS_MS[attempts - 1];
      relay.update(item.id, { status: 'queued', attempts, nextAt, lastError: stopped ? 'stopped' : reason });
      relayRow(item, { status: 'queued' });
      if (stopped && item.kind === 'file' && !item.own) {
        addLog('sys', `${item.name} (relay for ${item.origin}): stopped; next try at ${nextTryText(nextAt)}. Cancel it in Deliveries to drop it.`);
      } else {
        addLog('sys', `${relayLabel(item)}: ${reason}; next try at ${nextTryText(nextAt)}`);
      }
    }
  }
  relayHangUp();
}

// One debug line per failed queue call: whether it counted as an attempt, and if not, why
// (the BUSY's time is UTC, as the debug log's). A call for our own message whose outcome is
// already known (sentFinal: relayFail removes the item) gets no line: no attempt to count.
function relayCallLine(job, reason, what) {
  debug(`relay: call to ${job.item.nextHop} failed: ${reason}; ${what}`);
}

// Short reason for an undeliverable notice sent back over the air.
function airReason(reason) {
  const h = /not delivered within (\d+) h/.exec(reason);
  if (h) return `not delivered in ${h[1]} h`;
  if (/^(No answer from |Channel busy, call to )/.test(reason)) return 'no answer';
  return reason;
}

function relayGiveUp(item, reason, attempts) {
  relay.remove(item.id);
  const why = attempts > 1 ? `${reason} (${attempts} attempts)` : reason;
  if (item.kind === 'file' && item.own) {
    if (item.route.length) relay.sent.set(item.msgid, { status: 'undeliverable' });
    deliveries.update(item.deliveryId, { status: 'undeliverable', reason: why });
    addLog('sys', `✗ ${item.name} undeliverable: ${why}`, { tone: 'fail', ...sentRef(item.deliveryId, item.name) });
  } else if (item.kind === 'file') {
    const r = `${myCall()}: ${why}`;
    // Over the air the notice carries the short form; this station keeps the full wording.
    const air = `${myCall()}: ${airReason(reason)}${attempts > 1 ? ` (${attempts} attempts)` : ''}`;
    relayRow(item, { status: 'rfailed', reason: r });
    addLog('sys', `Relay: ${item.name} undeliverable (${why}); notice goes back to ${item.prevHop}`, { tone: 'fail' });
    queueNotice({ kind: 'und', msgid: item.msgid, reason: air },
      { to: item.prevHop, deliveryId: item.deliveryId, name: item.name, origin: item.origin, dest: item.dest, shown: r });
  } else {
    relayRow(item, { status: 'rfailed', reason: `${item.kind === 'dlv' ? 'receipt' : 'notice'} could not be passed to ${item.nextHop}: ${why}` });
    addLog('sys', `Relay: gave up passing the ${item.kind === 'dlv' ? 'receipt' : 'undeliverable notice'} for ${item.name || item.msgid} to ${item.nextHop}: ${why}`, { tone: 'fail' });
  }
}

// Deliveries → Cancel on a queued item (ours or relayed). A relayed file's
// origin is told with an undeliverable notice. Returns an error text, or null.
// While we are calling for it, the call is aborted first.
const linkedWith = (item) => state.session === 'connected' && sameCall(state.peer, item.nextHop);
function cancelQueued(deliveryId) {
  const item = relay.items().find((i) => i.deliveryId === deliveryId);
  if (!item) return 'Nothing queued for this entry';
  const parked = item.status === 'parked'; // Cancelled / Stopped by: never on a link
  if (!parked && linkedWith(item)) return `Connected to ${item.nextHop}: it is being handled on this link`;
  const calling = relayJob && relayJob.item.id === item.id && relayJob.phase === 'calling';
  if (!calling && !parked && (item.status !== 'queued' || (relayJob && relayJob.item.id === item.id))) return 'It is being sent right now';
  if (calling) {
    relayJob = null;
    relayLinkOurs = null;
    abortCall();
    debug(`relay: ${item.id} cancelled while calling ${item.nextHop}; ABORT`);
  }
  relay.remove(item.id);
  if (item.kind === 'file' && item.own) {
    if (item.route.length) relay.sent.set(item.msgid, { status: 'cancelled' });
    deliveries.update(item.deliveryId, { status: 'cancelled' });
    addLog('sys', `${item.name}: cancelled`, sentRef(item.deliveryId, item.name));
  } else if (item.kind === 'file') {
    const r = `cancelled at ${myCall()}`;
    relayRow(item, { status: 'rfailed', reason: r });
    addLog('sys', `Relay: ${item.name} cancelled; notice goes back to ${item.prevHop}`);
    queueNotice({ kind: 'und', msgid: item.msgid, reason: r },
      { to: item.prevHop, deliveryId: item.deliveryId, name: item.name, origin: item.origin, dest: item.dest });
  } else {
    relayRow(item, { status: 'rcancelled' });
    addLog('sys', `Relay: ${relayLabel(item)} cancelled`);
  }
  return null;
}

// Deliveries → Retry now: due at once (the next clear channel, after the usual
// holdoff); the attempt count is left as it is.
function retryQueued(deliveryId) {
  const item = relay.items().find((i) => i.deliveryId === deliveryId);
  if (!item) return 'Nothing queued for this entry';
  if (item.status === 'parked') {
    // Cancelled / Stopped by: back in the queue, due at once (on a link with that station: on it).
    relay.update(item.id, { status: 'queued', nextAt: 0, parked: null, stoppedBy: null });
    relayRow(relay.get(item.id), { status: 'queued' });
    addLog('sys', `${relayLabel(item)}: retry now; calls ${item.nextHop}${item.digis && item.digis.length ? ` via ${item.digis.join(', ')}` : ''} when the channel is clear`);
    setImmediate(pumpRelay);
    return null;
  }
  if (linkedWith(item)) return `Connected to ${item.nextHop}: it is being handled on this link`;
  if (item.status !== 'queued' || (relayJob && relayJob.item.id === item.id)) return `Calling ${item.nextHop} right now`;
  // retryAt: the scheduled time, put back if this call gets no answer (relayFail).
  relay.update(item.id, { nextAt: 0, retryAt: item.retryAt != null ? item.retryAt : (item.nextAt || 0) });
  relayRow(relay.get(item.id), { status: 'queued' });
  addLog('sys', `${relayLabel(item)}: retry now; calls ${item.nextHop} when the channel is clear`);
  setImmediate(pumpRelay);
  return null;
}

// Startup: traffic that was in flight when the app closed goes back in the
// queue (to be tried at once); every queued item has a row in today's list.
relay = createRelayStore({ dir: path.dirname(DEBUG_LOG), log: debug, onChange: relayQueueChanged });
for (const item of relay.items()) {
  if (item.status === 'parked') { ensureRow(item); continue; } // stays parked: Retry now / Cancel only
  if (item.status !== 'queued') relay.update(item.id, { status: 'queued', nextAt: Math.min(item.nextAt || 0, Date.now()) });
  ensureRow(item);
  relayRow(relay.get(item.id), { status: 'queued' });
}
for (const [msgid, s] of relay.sent.all()) {
  if (s.status !== 'handed') continue;
  relay.sent.set(msgid, { status: 'relaying' });
  deliveries.update(s.deliveryId, { status: 'relaying' });
}
state.relayQueue = relayQueueCount();
debug(`relay: time scale ${TIME_SCALE}; retries after ${RETRY_DELAYS_MS.map((ms) => `${Math.round(ms / 1000)} s`).join(', ')}; `
  + `receipt timeout ${Math.round(RECEIPT_TIMEOUT_MS / 1000)} s`);

// ------------------------------------------------------ KISS / UI broadcast --
//
// Unconnected broadcasts go out as AX.25 UI frames through the modem's KISS TCP port
// (VarAC's method, per W9SSJ's hfmodem on-air captures):
//   KISS:  C0 00 <AX.25 frame, FEND/FESC-escaped> C0
//   AX.25: dest "ALL" | source MYCALL | control 0x03 (UI) | PID 0xF0 | UTF-8 text
// Each frame carries at most UI_MAX_INFO bytes of text.

const UI_MAX_INFO = 77;
const MAX_UI_PACKETS = 10;     // ~770 bytes: each packet takes many seconds on air
const KISS_RETRY_MS = 10000;
const FEND = 0xc0, FESC = 0xdb, TFEND = 0xdc, TFESC = 0xdd;

let kissSock = null;
let kissBuf = Buffer.alloc(0);
let kissRetry = null;
let kissProblemShown = '';

function kissReady() { return !!kissSock && state.kiss === 'online'; }

// One AX.25 address field: callsign shifted left one bit, then the SSID byte.
// width 6 = standard AX.25 (KISS type 0); width 7 = VarAC addressing (KISS type 1).
function ax25Address(call, { last, command, width = 6 }) {
  const re = new RegExp(`^([A-Z0-9]{1,${width}})(?:-(\\d{1,2}))?$`);
  const m = re.exec(String(call).toUpperCase());
  if (!m || Number(m[2] || 0) > 15) throw new Error(`"${call}" is not usable as an AX.25 callsign (max ${width} characters + SSID 0-15)`);
  const out = Buffer.alloc(width + 1);
  const base = m[1].padEnd(width, ' ');
  for (let i = 0; i < width; i++) out[i] = base.charCodeAt(i) << 1;
  out[width] = 0x60 | (Number(m[2] || 0) << 1) | (command ? 0x80 : 0) | (last ? 1 : 0);
  return out;
}

// Address flags: dest SSID byte 0x60, i.e. no AX.25 command bit (the form VARA
// produced, kept for VardeFM).
function encodeUI(dest, src, info, digis = [], width = 6) {
  return Buffer.concat([
    ax25Address(dest, { last: false, command: false, width }),
    ax25Address(src, { last: digis.length === 0, command: false, width }),
    ...digis.map((d, i) => ax25Address(d, { last: i === digis.length - 1, command: false, width })),
    Buffer.from([0x03, 0xf0]),
    info,
  ]);
}

// VardeFM (KISS port of the unproto-kiss fork): standard AX.25, KISS type 0
// with 6-character addresses, when every address fits; otherwise VarAC's
// type 1 with every address 7 characters wide.
const FITS_6 = /^[A-Z0-9]{1,6}(-\d{1,2})?$/i;
function vardeUiFrame(dest, src, info, digis = []) {
  const wide = ![dest, src, ...digis].every((c) => FITS_6.test(c));
  return kissFrame(encodeUI(dest, src, info, digis, wide ? 7 : 6), wide ? 1 : 0);
}

function kissFrame(ax25, type = 0) {
  const out = [FEND, type & 0x0f]; // port 0; type 0 = data frame, 1 = VarAC addressing
  for (const b of ax25) {
    if (b === FEND) out.push(FESC, TFEND);
    else if (b === FESC) out.push(FESC, TFESC);
    else out.push(b);
  }
  out.push(FEND);
  return Buffer.from(out);
}

// Decode one AX.25 frame. Returns { dest, src, digis, ui, info } or null.
// KISS type 1 is VarAC's variant with 7-character address fields.
function decodeAX25(buf, width = 6) {
  const size = width + 1;
  const calls = [];
  const hbits = []; // per address: SSID byte bit 0x80 (the H bit, for digipeaters)
  let i = 0;
  for (;;) {
    if (i + size > buf.length || calls.length > 10) return null;
    const a = buf.subarray(i, i + size);
    let base = '';
    for (let k = 0; k < width; k++) base += String.fromCharCode(a[k] >> 1);
    base = base.trim();
    const ssid = (a[width] >> 1) & 0x0f;
    calls.push(base + (ssid ? `-${ssid}` : ''));
    hbits.push((a[width] & 0x80) !== 0);
    i += size;
    if (a[width] & 1) break; // last address
  }
  if (calls.length < 2 || i + 2 > buf.length) return null;
  return {
    dest: calls[0],
    src: calls[1],
    digis: calls.slice(2),
    repeated: calls.slice(2).filter((_, k) => hbits[k + 2]), // digis that actually repeated it
    digiH: hbits.slice(2), // H bit of each digi, in path order
    ui: buf[i] === 0x03 && buf[i + 1] === 0xf0,
    info: buf.subarray(i + 2),
  };
}

function kissUnescape(buf) {
  const out = [];
  for (let i = 0; i < buf.length; i++) {
    if (buf[i] === FESC && i + 1 < buf.length) { out.push(buf[i + 1] === TFEND ? FEND : buf[i + 1] === TFESC ? FESC : buf[i + 1]); i++; }
    else out.push(buf[i]);
  }
  return Buffer.from(out);
}

// "CQ from N3LO-4". A repeat of the same station's CQ within CQ_DEDUPE_MS
// (heard again, e.g. digipeated) is not shown again.
const CQ_DEDUPE_MS = 5000;
const lastCqAt = new Map();

function logCq(src, digis = [], text = '') {
  const call = String(src).toUpperCase();
  const now = Date.now();
  if (now - (lastCqAt.get(call) || 0) < CQ_DEDUPE_MS) {
    debug(`CQ from ${call} already shown ${now - lastCqAt.get(call)} ms ago; duplicate not shown`);
    return;
  }
  lastCqAt.set(call, now);
  addLog('rx', `CQ from ${call}${digis.length ? ` via ${digis.join(' ')}` : ''}${text.trim() ? `: ${text.trim()}` : ''}`,
    { peer: call, via: 'cqframe' });
}

// ------------------------------------------------------- Comms monitor --
//
// (p018 round 2) What goes over the air unconnected, for the page's Comms monitor: the UI frames
// heard on the KISS port to CQ ('CQ') or to ALL / us ('BCST'), and every UI frame we write to it
// ('TX': CQ, Broadcast, level test bursts, repeats for other stations). (p018 round 3) Every copy
// heard is a line, before the receiver dedupe: a repeat by another path too, and our own frames
// heard back through a digipeater; the chat still shows one. Link traffic is not listed, only the
// calls between other stations ('CALL', see "Calls (LINK lines)"). A line:
//   { id, ts, kind: 'BCST'|'CQ'|'TX'|'CALL', db, text }   db: the frame's S/N (UNPROTO SN), null until
//   it is known (and for ours); text: "SRC[ via D1,D2*][ to DEST]: <text>" ("SRC: CQ" for a CQ),
//   "*" on each digipeater that had repeated this copy (its H bit). (0.1.9 part 3, item 2) Another
//   station's level test: one BCST line per run, levelTest: true (levelFoldShow), none per copy.
// The last MONITOR_MAX lines, in memory only; GET /api/monitor; events 'monitor' (a line) and
// 'monitor-sn' ({ id, db }: a reading that came after its line).
const MONITOR_MAX = 500;
const monitor = [];
let monitorSeq = 0;

// The kind of a heard UI frame's line, or null (not to CQ, ALL or us: not listed).
function monitorKind(f) {
  if (sameCall(f.dest, 'CQ')) return 'CQ';
  return sameCall(f.dest, 'ALL') || callBase(f.dest) === callBase(settings.callsign) ? 'BCST' : null;
}

function monitorText(f) {
  const via = f.digis.length ? ` via ${f.digis.map((d, k) => `${upperCall(d)}${f.digiH && f.digiH[k] ? '*' : ''}`).join(',')}` : '';
  const body = f.info.toString('utf8').replace(/[\x00-\x1f\x7f]+/g, ' ').trim();
  if (sameCall(f.dest, 'CQ')) return `${upperCall(f.src)}${via}: CQ${body ? ` ${body}` : ''}`;
  return `${upperCall(f.src)}${via}${sameCall(f.dest, 'ALL') ? '' : ` to ${upperCall(f.dest)}`}: ${body}`;
}

function monitorAdd(kind, f) {
  const e = { id: ++monitorSeq, ts: Date.now(), kind, db: f.snDb ?? null, text: monitorText(f) };
  monitor.push(e);
  if (monitor.length > MONITOR_MAX) monitor.shift();
  f.mon = e;
  broadcast('monitor', e);
}

// A frame's S/N (creditUnprotoSn): onto its line, or kept on the frame for the line to come
// (the reading can come just before the frame is shown).
function monitorSn(f, db) {
  const v = Number(fmtDb(db));
  if (!f.mon) { f.snDb = v; return; }
  if (f.mon.db !== null) return;
  f.mon.db = v;
  broadcast('monitor-sn', { id: f.mon.id, db: v });
}

// (round 2, part 2) A CALL line's new text, S/N and time (onLinkLine): changed in place, the
// same id ('monitor-update', the whole line).
function monitorUpdate(e) {
  broadcast('monitor-update', e);
}

// Our KISS write (one or more FEND-delimited frames): a TX line per UI frame. Never in the way of
// the write itself.
function monitorTx(buf) {
  try {
    let start = buf.indexOf(FEND);
    while (start !== -1) {
      const end = buf.indexOf(FEND, start + 1);
      if (end === -1) break;
      const raw = buf.subarray(start + 1, end);
      start = end;
      if (raw.length < 2) continue;
      const frame = kissUnescape(raw);
      const type = frame[0] & 0x0f;
      const f = type === 0 || type === 1 ? decodeAX25(frame.subarray(1), type === 1 ? 7 : 6) : null;
      if (f && f.ui) monitorAdd('TX', f);
    }
  } catch (err) {
    debug(`monitor: our KISS write not listed (${err.message})`);
  }
}

// ----------------------------------------------------- Calls (LINK lines) --
//
// (round 2, part 2) Calls between other stations as THIS station hears them, in the Comms Monitor
// (C:\temp\link-lines-proposal.txt sections 2 and 4; LINKED=YES as in the ortoo.7 report). After
// detection LINKS ON goes to the modem (VardeFM fork): its OK sets caps.links, and the modem then
// sends one line per connected-mode burst it decodes, other stations' sessions too:
//   LINK <KIND> <SID> <PATH> <HOP> SN <dB> [KEY=VALUE ...]
// An older modem answers WRONG: caps.links false (the page hides "Calls"), nothing more on that
// connection. The modem turns LINKS off itself when our command connection closes, so each
// connection asks again (Turn modem on too).
// The lines of one call (SID, direct or routed, the calls and Vias) make ONE Comms Monitor line of
// kind 'CALL', changed in place (monitorUpdate): its time and S/N are the last burst's, and sns the
// S/N heard here per station, only for a burst whose sender is known (HOP 0: the caller on a
// ConnectReq or routed down, the called on a ConnectAck or routed up; a repeat: BY; never on a
// direct Data / Disc / DiscAck). The words claim only what was heard here: "call heard n times"
// (SEEN: never a try number), "repeated by X", "no repeat by X heard here" (an original heard and no
// repeat by X within LINK_REPEAT_MS per hop), "answered" (a ConnectAck), "linked" only from
// LINKED=YES, "traffic" (a Data with NCW > 0), "closing" (Disc), "disconnected" only from a DiscAck,
// and "no longer heard"
// after LINK_GONE_MS with nothing (never "failed"). A session with our own call (FROM, TO or a Via) is
// not listed, nor a direct one with unknown stations while we are linked (it may be ours). Never in
// the chat or the log file. When the modem connection closes (Modem off too) the
// lines stay as they are, and a burst after it starts a new line.
const LINK_REPEAT_MS = Number(process.env.ORTOO_LINK_REPEAT_MS) || 5000;
const LINK_GONE_MS = Number(process.env.ORTOO_LINK_GONE_MS) || 60000;
const LINK_KINDS = new Set(['CONNECTREQ', 'CONNECTACK', 'DATA', 'DISC', 'DISCACK']);
// (review R4) A call as the modem allows it (norm_call): 1-10 of A-Z, 0-9 and "-".
const LINK_CALL_RE = /^[A-Z0-9][A-Z0-9-]{0,9}$/;
const LINK_SEP = ' \u00b7 ';
let links = 'off';           // off | asked (LINKS ON sent) | on | unsupported (WRONG)
const linkCalls = new Map(); // call key -> the call (linkCall)
let linkBad = 0;             // unreadable LINK lines on this connection (the first is logged)

function linksAsk() {
  links = 'asked';
  linkBad = 0;
  varaSend('LINKS ON');
}
// The modem's OK (true) / WRONG (false) to LINKS ON.
function linksAnswered(ok) {
  if (links !== 'asked') return;
  links = ok ? 'on' : 'unsupported';
  debug(ok ? `LINKS: on (${modemLabel()})` : `LINKS: not available on ${modemLabel()} (WRONG to LINKS ON): no calls in the Comms Monitor`);
  if (state.modem && !!state.modem.caps.links !== ok) setState({ modem: { ...state.modem, caps: { ...state.modem.caps, links: ok } } });
}
// The command connection is going away: the modem turns LINKS off itself. The lines stay as they are.
function linksLinkDown() {
  links = 'off';
  for (const c of linkCalls.values()) linkCallForget(c);
  linkCalls.clear();
}
function linkCallForget(c) {
  clearTimeout(c.goneTimer);
  for (const t of c.repeatTimers) clearTimeout(t);
  c.repeatTimers = [];
}

// The words after LINK, or null when they cannot be read.
function parseLinkLine(w) {
  if (w.length < 6 || w[4] !== 'SN') return null;
  const [kind, sid, where, hop, , sn, ...kv] = w;
  if (!LINK_KINDS.has(kind) || !/^[0-9A-F]{2}$/.test(sid) || !/^[012]$/.test(hop) || !DB_RE.test(sn)) return null;
  const keys = {};
  for (const x of kv) { const i = x.indexOf('='); if (i > 0) keys[x.slice(0, i)] = x.slice(i + 1); } // unknown keys: ignored
  const routed = where !== 'DIRECT';
  const vias = routed && where !== 'ROUTED' ? where.split(',') : [];
  if (vias.some((v) => !LINK_CALL_RE.test(v)) || vias.length > 2) return null;
  const from = keys.FROM || null;
  const to = keys.TO || null;
  if ((from || to) && !(LINK_CALL_RE.test(from || '') && LINK_CALL_RE.test(to || ''))) return null;
  return {
    kind, sid, routed, vias, where, hop: Number(hop), db: Number(fmtDb(Number(sn))), from, to,
    calls: from ? 'known' : keys.CALLS === 'UNDECODED' ? 'undecoded' : 'unknown',
    dir: keys.DIR === 'DOWN' || keys.DIR === 'UP' ? keys.DIR : null,
    by: LINK_CALL_RE.test(keys.BY || '') ? keys.BY : null,
    seen: /^\d{1,4}$/.test(keys.SEEN || '') ? Number(keys.SEEN) : 0,
    ncw: /^\d{1,5}$/.test(keys.NCW || '') ? Number(keys.NCW) : 0, // DATA: codewords (0: an empty burst)
    linked: keys.LINKED === 'YES',
  };
}

function onLinkLine(words) {
  if (links !== 'on' && links !== 'asked') return; // not asked for on this connection, or WRONG
  const h = parseLinkLine(words);
  if (!h) {
    if (!linkBad++) debug(`LINK: unreadable line ${JSON.stringify(words.join(' ').slice(0, 80))}; ignored (only the first is logged)`);
    return;
  }
  // Our own session (FROM or TO), or one through us (a Via: we repeat it, or are asked to; review R3).
  if ([h.from, h.to, ...h.vias, h.by].some((x) => sameCall(x, settings.callsign))) return;
  // (0.1.9, review R6) While we are linked, a direct session whose stations the modem does not know
  // may be ours (its entry gone after a quiet spell): not listed then, nor while our link closes
  // (review N3: the peer's DiscAck).
  if (h.calls === 'unknown' && !h.routed && ['connected', 'disconnecting'].includes(state.session)) return;
  const key = `${h.sid}|${h.routed ? 'R' : 'D'}|${h.calls === 'known' ? `${h.from}>${h.to}|${h.where}` : h.calls}`;
  let c = linkCalls.get(key);
  if (c && c.disconnected && h.kind === 'CONNECTREQ') { linkCallForget(c); linkCalls.delete(key); c = null; } // a new call
  if (!c) {
    c = { key, sid: h.sid, vias: h.vias, from: h.from, to: h.to, calls: h.calls, seen: 0, repeated: new Set(), noRepeat: new Set(),
      answered: false, linked: false, traffic: false, closing: false, disconnected: false, gone: false, sns: new Map(),
      at: 0, db: null, goneTimer: null, repeatTimers: [], e: null };
    linkCalls.set(key, c);
  }
  c.at = Date.now();
  c.db = h.db;
  if (h.kind === 'CONNECTREQ') c.seen = Math.max(c.seen, h.seen);
  if (h.hop > 0 && h.by) c.repeated.add(h.by); // ("repeated by" wins over "no repeat by" in linkText)
  // An original call heard: each Via's repeat is due within LINK_REPEAT_MS per hop.
  if (h.kind === 'CONNECTREQ' && h.hop === 0 && h.dir !== 'UP') {
    c.vias.forEach((v, i) => {
      if (c.repeated.has(v)) return;
      c.repeatTimers.push(setTimeout(() => {
        if (linkCalls.get(c.key) !== c || c.repeated.has(v)) return;
        c.noRepeat.add(v);
        linkShow(c);
      }, LINK_REPEAT_MS * (i + 1)));
    });
  }
  if (h.kind === 'CONNECTACK') c.answered = true;
  if (h.linked) c.linked = true;
  if (h.kind === 'DATA' && h.ncw > 0) c.traffic = true; // (0.1.9, review R9) not for an empty Data
  if (h.kind === 'DISC') c.closing = true;
  if (h.kind === 'DISCACK') c.disconnected = true;
  const known = h.calls === 'known';
  const sender = h.hop > 0 ? h.by
    : !known ? null
      : h.kind === 'CONNECTREQ' ? h.from
        : h.kind === 'CONNECTACK' ? h.to
          : h.routed && h.dir === 'DOWN' ? h.from
            : h.routed && h.dir === 'UP' ? h.to : null; // a direct Data / Disc / DiscAck: either station
  if (sender) c.sns.set(sender, h.db);
  clearTimeout(c.goneTimer);
  c.goneTimer = setTimeout(() => {
    if (linkCalls.get(c.key) !== c) return;
    linkCallForget(c);
    linkCalls.delete(c.key);
    if (c.disconnected) return;
    c.gone = true;
    linkShow(c);
  }, LINK_GONE_MS);
  linkShow(c);
}

function linkText(c) {
  const p = [c.calls === 'known' ? `${c.from} calling ${c.to}${c.vias.length ? ` via ${c.vias.join(', ')}` : ''}`
    : c.calls === 'undecoded' ? 'a call (calls not decoded)' : `session ${c.sid} (stations unknown)`];
  if (c.seen > 1) p.push(`call heard ${c.seen} times`);
  for (const v of c.vias) {
    if (c.repeated.has(v)) p.push(`repeated by ${v}`);
    else if (c.noRepeat.has(v)) p.push(`no repeat by ${v} heard here`);
  }
  if (c.answered && !c.linked) p.push(c.calls === 'known' ? `${c.to} answered` : 'answered');
  if (c.linked) p.push('linked');
  if (c.traffic) p.push('traffic');
  if (c.disconnected) p.push('disconnected');
  else if (c.closing) p.push('closing');
  if (c.gone) p.push('no longer heard');
  return p.join(LINK_SEP);
}

// The call's Comms Monitor line: new, or changed in place.
function linkShow(c) {
  const fields = { ts: c.at, db: c.db, text: linkText(c), sid: c.sid, sns: [...c.sns].map(([call, db]) => ({ call, db })) };
  // (review R5) Still in the last MONITOR_MAX: changed in place; fallen out while the call goes on:
  // a new line at the end (the page dropped its old one the same way).
  if (c.e && monitor.includes(c.e)) {
    Object.assign(c.e, fields);
    monitorUpdate(c.e);
    return;
  }
  c.e = { id: ++monitorSeq, kind: 'CALL', ...fields };
  monitor.push(c.e);
  if (monitor.length > MONITOR_MAX) monitor.shift();
  broadcast('monitor', c.e);
}

// Heard stations: every source callsign decoded on the KISS port, plus the
// peer of each connected link. In memory only; at most HEARD_MAX entries, the
// least recently heard is dropped when full. `path` is the return path (the
// digis that repeated the frame, reversed): empty = heard direct.
const HEARD_MAX = 50;
const HEARD_INFO_MAX = 60;
// S/N (see "S/N reports"):
//   snr         I hear them: { db, at, kind: 'session'|'broadcast', repeatedFrom }
//               repeatedFrom: the reading came from this station repeating
//               (digipeating) a frame of that station; null = its own frame
//   theyHearMe  { db, at }: the last \x01SNR report from this (Ortoo) peer
// A station heard only as a digipeater has count 0.
// (p018 round 2) lastOn: what it was last heard on, for On frequency's "Last heard on": 'Connection',
// 'Ping', 'Broadcast', 'CQ', 'Digipeater' (heard repeating another station's frame) or 'Other'.
const heard = new Map(); // callsign → { callsign, firstHeard, lastHeard, count, lastInfo, lastOn, path, snr, theyHearMe }

function heardList() {
  return [...heard.values()].sort((a, b) => (a.lastHeard < b.lastHeard ? 1 : a.lastHeard > b.lastHeard ? -1 : 0));
}

const heardCall = (src) => String(src || '').toUpperCase().replace(/-0$/, '');

// The entry for `call` (created if new), or null for our own call.
function heardEntry(call, now) {
  if (!call || call === heardCall(settings.callsign)) return null;
  let e = heard.get(call);
  if (!e) {
    if (heard.size >= HEARD_MAX) {
      let oldest = null;
      for (const x of heard.values()) if (!oldest || x.lastHeard < oldest.lastHeard) oldest = x;
      heard.delete(oldest.callsign);
    }
    e = { callsign: call, firstHeard: now, lastHeard: now, count: 0, lastInfo: '', lastOn: 'Other', path: [], snr: null, theyHearMe: null };
    heard.set(call, e);
  }
  return e;
}

// A copy of `call`'s entry (null: not listed), to put back with heardRestore().
function heardSnapshot(call) {
  const e = heard.get(heardCall(call));
  return e ? JSON.parse(JSON.stringify(e)) : null;
}
function heardRestore(call, snap) {
  if (snap) heard.set(heardCall(call), snap);
  else heard.delete(heardCall(call));
  broadcast('heard', heardList());
}
// Called side of a VardeFM routed session: what CONNECTED credited (see onConnected).
let heardUndo = null; // { call, snap }

// \x01VIA <d1>[,<d2>] from the station that called us: on VardeFM our CONNECTED
// names no path, so this is how we learn the session is routed. The path comes
// in the caller's order; ours (from us) is the reverse. From now on the S/N is
// labelled as the last hop's, our readings go to the digipeater next to us in
// Heard, and the peer, which we never heard, gets back what CONNECTED credited.
function onPeerVia(path) {
  if (state.session !== 'connected' || !snrSess) return debug(`VIA ${path.join(',')}: no session; ignored`);
  if (state.route.length) return debug(`VIA ${path.join(',')}: route already known (${state.route.join(',')}); ignored`);
  const route = [...path].reverse();
  const peer = state.peer;
  snrSess.route = route;
  setState({ route });
  if (heardUndo && heardUndo.call === heardCall(peer)) heardRestore(peer, heardUndo.snap);
  heardUndo = null;
  debug(`VIA: ${peer} called us via ${path.join(',')}; S/N is the last hop's (${route[0]} here)`);
  addLog('sys', `${peer} is connected via ${path.join(', ')} (S/N shown is the last hop)`);
  return undefined;
}

// S/N changes come with every burst: the list goes to the browser at most once a second.
let heardTimer = null;
function heardChanged() {
  if (heardTimer) return;
  heardTimer = setTimeout(() => { heardTimer = null; broadcast('heard', heardList()); }, 1000);
}

function heardSnr(src, db, { kind, repeatedFrom = null }) {
  const now = new Date().toISOString();
  const e = heardEntry(heardCall(src), now);
  if (!e) return;
  e.lastHeard = now;
  e.snr = { db: Number(fmtDb(db)), at: now, kind, repeatedFrom };
  if (repeatedFrom) e.lastOn = 'Digipeater';
  heardChanged();
}

// info: text of the frame, or null to keep the previous text (e.g. a CONNECTED report).
// on: what it was heard on (see lastOn).
function recordHeard(src, path, info, on) {
  const now = new Date().toISOString();
  const e = heardEntry(heardCall(src), now);
  if (!e) return;
  e.lastHeard = now;
  e.lastOn = on;
  e.count++;
  e.path = path.map((d) => String(d).toUpperCase());
  if (info !== null) {
    const clean = String(info).replace(/[\x00-\x1f\x7f]+/g, ' ').trim();
    const chars = Array.from(clean); // don't cut a character in half
    e.lastInfo = chars.length > HEARD_INFO_MAX ? chars.slice(0, HEARD_INFO_MAX).join('') : clean;
  }
  broadcast('heard', heardList());
}

// VardeFM: one UI frame can arrive more than once, directly and repeated by
// one or more digipeaters (or by two stations with the same call), and a
// broadcast can hold the same line more than once ("----", "73"). Copies are
// recognised by a key over everything but the H bits: KISS type, dest,
// source, digipeater calls, text; their path is which H bits are set ('' =
// direct, "W6ABC" = repeated by W6ABC, …).
//
// Per key, copies are counted per path. A copy is shown when its path has now
// brought more copies than have been shown: two direct "----" are shown
// twice; W6ABC's two repeats of them are the 1st and 2nd copies by that path,
// not more than the 2 shown, so they are dropped. The same frame sent again
// later (a CQ called again) is one more copy by the paths it comes by, so it
// is shown again. A record is kept UI_PATH_DEDUPE_MS after its last copy, so
// a relay held that long still counts as a copy of what came direct.
// Trade-off: two stations with the same call that both repeat a frame give
// two copies by the same path, which can't be told from two identical lines:
// a station that hears only them shows the frame twice.
//
// UI_PATH_DEDUPE_MS: the longest a repeat can come after the copy it repeats,
// two hops (Ortoo sends at most 2 Vias), each at most:
//   RELAY_SEND_ANYWAY_MS (30 s from the first line held; a line held by a
//   session or a closed KISS port is dropped after RELAY_HOLD_MAX_MS, 30 s)
//   + the modem's 0.3 s batching and 0.5-1.0 s clear wait
//   + the digipeater's own train ahead of the line: up to MAX_UI_PACKETS (10)
//     full packets, 2 per 3.3 s narrow burst, 4 gaps of up to 1.15 s: 21.3 s
//   = 52.6 s; two hops 105 s, so 120 s. Only a modem that finds the channel
//   busy for long after Ortoo hands it the lines can go past that.
const UI_PATH_DEDUPE_MS = 120 * 1000;
const UI_DEDUPE_MAX = 256;
// key → { first, last, paths: Map(path → copies), shown, by }   (by: who repeated the first copy shown)
const uiSeen = new Map();

// Per-key, per-path copy counter (receiver dedupe, relay): the record for this
// copy after counting it, its path's count n, and the map kept in order of last copy.
function countCopy(map, key, f, now) {
  for (const [k, v] of map) { if (now - v.last < UI_PATH_DEDUPE_MS && map.size <= UI_DEDUPE_MAX) break; map.delete(k); }
  const path = f.repeated.join(',');
  const rec = map.get(key) || { first: now, last: now, paths: new Map(), shown: 0, by: null };
  const n = (rec.paths.get(path) || 0) + 1;
  rec.paths.set(path, n);
  rec.last = now;
  map.delete(key); // re-inserted last: the map stays in order of last copy
  map.set(key, rec);
  return { rec, n };
}

function uiKey(type, f) {
  return crypto.createHash('sha1').update(`${type}|${f.dest}|${f.src}|${f.digis.join(',')}|`).update(f.info).digest('hex').slice(0, 12);
}
const uiSummary = (f) => {
  const text = f.info.toString('utf8').replace(/[\x00-\x1f]+/g, ' ').trim();
  return `${f.src}>${f.dest}${f.digis.length ? `,${f.digis.map((d) => `${d}${f.repeated.includes(d) ? '*' : ''}`).join(',')}` : ''}`
    + ` "${text.length > 40 ? `${text.slice(0, 40)}…` : text}"`;
};
const repeatedBy = (f) => (f.repeated.length ? f.repeated[f.repeated.length - 1] : null);

// True if this copy was already received (and is dropped).
function uiDuplicate(type, f) {
  const now = Date.now();
  const key = uiKey(type, f);
  const by = repeatedBy(f);
  const { rec, n } = countCopy(uiSeen, key, f, now);
  if (n <= rec.shown) {
    debug(`KISS: duplicate dropped, key ${key} ${uiSummary(f)}, this copy ${by ? `repeated by ${by}` : 'direct'}; `
      + `first copy ${now - rec.first} ms ago, ${rec.by ? `repeated by ${rec.by}` : 'direct'} (copy ${n} by this path, ${rec.shown} shown)`);
    return true;
  }
  if (!rec.shown) rec.by = by;
  rec.shown++;
  if (rec.shown > 1) debug(`KISS: ${uiSummary(f)}, key ${key}: copy ${n} by this path, shown again (${rec.shown} times: the same line more than once)`);
  return false;
}

// ------------------------------------------------------- Relay broadcasts --
//
// Ortoo digipeats UI frames itself (VardeFM doesn't). A received frame is
// repeated when its next unused digipeater (the first without the H bit) is this station's exact call (N3LO ≠ N3LO-5)
// and Settings → "Relay broadcasts" is on. The copy is the frame byte for
// byte with that digipeater's H bit set.
//
// When: the station that sent it may still be sending (a multi-line
// broadcast goes out as several bursts with 0.5-1.0 s gaps), and a station
// that keys up in such a gap misses the next burst while it transmits. So
// the frames held here go out together, in arrival order, in one KISS write
// (the modem packs them into as few bursts as fit), once
//   - the random 1-3 s drawn when the first one arrived has passed since the
//     last one arrived, and
//   - the channel has been quiet RELAY_QUIET_MS (no BUSY since the last
//     BUSY OFF; longer than the sender's gaps), and RELAY_QUIET_MS since our
//     own last session ended;
// or, if the channel never goes quiet, RELAY_SEND_ANYWAY_MS after the first
// one arrived (the modem still waits for a clear channel itself).
//   - Never during a session (or while one is set up): frames that arrive
//     then, or are waiting when one starts, are held until it ends. A frame
//     held that way, or while the KISS port is down, that is older than
//     RELAY_HOLD_MAX_MS by the time it could go is dropped: repeated later,
//     it would come past what receivers drop as a copy (UI_PATH_DEDUPE_MS).
//   - Each copy received is repeated once: copies are counted per key and
//     path as for the receiver dedupe (countCopy), so a line that is twice in
//     a broadcast is repeated twice, and a copy of it by another path (the
//     sender heard direct and through the digipeater before us) isn't.
//   - A copy waiting here is cancelled if a copy with our slot already used
//     arrives (another station with our call repeated it first): one waiting
//     copy per such copy heard.
// Loops can't form: H bits are only ever set, each station acts only on the
// first unused slot and only once per frame, and the path has at most a few
// slots (Ortoo sends at most 2).
const RELAY_DELAY_MS = [1000, 3000];
const RELAY_QUIET_MS = 2000;
const RELAY_SEND_ANYWAY_MS = 30 * 1000;
const RELAY_HOLD_MAX_MS = 30 * 1000;
const uiRelayPending = [];        // { key, frame, f, at, blocked }  (blocked: held by a session or a closed KISS port)
let uiRelayTimer = null;
let uiRelayDelayMs = 0;           // the random 1-3 s, drawn when the first frame of a batch arrives
let busyOffAt = 0;                // last BUSY OFF from the modem
let uiRelaySessionEndAt = 0;      // our own last session ended
const uiRelaySeen = new Map();    // countCopy records: copies with our slot unused; .shown = copies held or repeated

// Index of our slot if we are the next unused digipeater, else -1.
function nextDigiIsMe(f) {
  const i = f.digiH.findIndex((h) => !h);
  return i !== -1 && sameCall(f.digis[i], myCall()) ? i : -1;
}

// Held: our own session, or our modem repeating for others (Digipeater repeats).
function uiRelayBusy() { return state.session !== 'idle' || !!state.digiActive; }
const uiRelayHeldUntil = () => (state.session !== 'idle' ? `the session (${state.session}) ends` : 'repeating for other stations ends');

// A whole KISS frame (type byte first, unescaped) as it goes on the wire.
function kissWire(frame) {
  const out = [FEND];
  for (const b of frame) {
    if (b === FEND) out.push(FESC, TFEND);
    else if (b === FESC) out.push(FESC, TFESC);
    else out.push(b);
  }
  out.push(FEND);
  return Buffer.from(out);
}

// Called for every UI frame from another station (before the receiver dedupe).
function considerRelay(type, frame, f) {
  const key = uiKey(type, f);
  const mine = f.digis.findIndex((d) => sameCall(d, myCall()));
  // Someone (with our call) already used our slot: drop one of our waiting copies.
  if (mine !== -1 && f.digiH[mine]) {
    const i = uiRelayPending.findIndex((p) => p.key === key);
    if (i !== -1) {
      uiRelayPending.splice(i, 1);
      const left = uiRelayPending.filter((p) => p.key === key).length;
      debug(`relay: cancelled ${uiSummary(f)}, key ${key}: already repeated by ${repeatedBy(f)} (our slot is used)${left ? `; ${left} more cop${left === 1 ? 'y' : 'ies'} of it still waiting` : ''}`);
      scheduleUiRelays();
    }
    return;
  }
  const slot = nextDigiIsMe(f);
  if (slot === -1) return;
  const now = Date.now();
  const { rec, n } = countCopy(uiRelaySeen, key, f, now);
  if (n <= rec.shown) {
    debug(`relay: ${uiSummary(f)}, key ${key}: already repeated or waiting; not again (copy ${n} by this path, ${rec.shown} taken)`);
    return;
  }
  if (settings.relayBroadcasts === false) { debug(`relay: not repeated (Relay broadcasts is off): ${uiSummary(f)}`); return; }
  rec.shown++;
  const width = type === 1 ? 7 : 6;
  const copy = Buffer.from(frame); // type byte first
  copy[1 + (width + 1) * (2 + slot) + width] |= 0x80;
  const first = !uiRelayPending.length;
  if (first) uiRelayDelayMs = RELAY_DELAY_MS[0] + Math.random() * (RELAY_DELAY_MS[1] - RELAY_DELAY_MS[0]);
  uiRelayPending.push({ key, frame: copy, f, at: now, blocked: uiRelayBusy() });
  if (uiRelayBusy()) debug(`relay: ${uiSummary(f)}, key ${key}: held until ${uiRelayHeldUntil()}`);
  else if (first) debug(`relay: ${uiSummary(f)}, key ${key}: repeating in ${Math.round(uiRelayDelayMs)} ms, once the channel has been quiet ${RELAY_QUIET_MS / 1000} s`);
  else debug(`relay: ${uiSummary(f)}, key ${key}: joins the batch waiting to go out`);
  scheduleUiRelays();
}

// When the held frames may go: see "When" above. null: not before something changes
// (a session ends, BUSY goes off), which calls scheduleUiRelays() again.
function uiRelayDueAt() {
  if (!uiRelayPending.length || uiRelayBusy()) return null;
  const anyway = uiRelayPending[0].at + RELAY_SEND_ANYWAY_MS;
  if (state.busy) return anyway;
  const last = uiRelayPending[uiRelayPending.length - 1].at;
  return Math.min(anyway, Math.max(last + uiRelayDelayMs, busyOffAt + RELAY_QUIET_MS, uiRelaySessionEndAt + RELAY_QUIET_MS));
}

function scheduleUiRelays() {
  clearTimeout(uiRelayTimer);
  uiRelayTimer = null;
  const at = uiRelayDueAt();
  if (at !== null) uiRelayTimer = setTimeout(sendUiRelays, Math.max(0, at - Date.now()));
}

// From the modem's BUSY ON / OFF, and when our own session ends.
function uiRelayChannelChanged(on) {
  if (!on) busyOffAt = Date.now();
  if (uiRelayPending.length) scheduleUiRelays();
}
function uiRelaySessionStarted() {
  if (!uiRelayPending.length) return;
  for (const p of uiRelayPending) p.blocked = true;
  clearTimeout(uiRelayTimer);
  uiRelayTimer = null;
  debug(`relay: ${uiRelayPending.length} frame(s) held until ${uiRelayHeldUntil()}`);
}
function uiRelaySessionEnded() {
  uiRelaySessionEndAt = Date.now();
  if (uiRelayPending.length) scheduleUiRelays();
}

// Drops held frames (session / closed KISS port) older than RELAY_HOLD_MAX_MS.
function dropStaleRelays(now, why) {
  for (let i = uiRelayPending.length - 1; i >= 0; i--) {
    const p = uiRelayPending[i];
    if (!p.blocked || now - p.at <= RELAY_HOLD_MAX_MS) continue;
    uiRelayPending.splice(i, 1);
    debug(`relay: dropped ${uiSummary(p.f)}: held ${Math.round((now - p.at) / 1000)} s (${why}), more than ${RELAY_HOLD_MAX_MS / 1000} s`);
  }
}

function sendUiRelays() {
  clearTimeout(uiRelayTimer);
  uiRelayTimer = null;
  if (!uiRelayPending.length) return;
  const now = Date.now();
  if (settings.relayBroadcasts === false) {
    for (const p of uiRelayPending.splice(0)) debug(`relay: dropped ${uiSummary(p.f)}: Relay broadcasts was turned off`);
    return;
  }
  if (uiRelayBusy()) {
    for (const p of uiRelayPending) p.blocked = true;
    debug(`relay: ${uiRelayPending.length} frame(s) held until ${uiRelayHeldUntil()}`);
    return; // uiRelaySessionEnded() schedules them again
  }
  dropStaleRelays(now, 'by a session or repeats');
  if (!kissReady()) {
    for (const p of uiRelayPending) p.blocked = true;
    dropStaleRelays(now, 'KISS port down');
    if (uiRelayPending.length) debug(`relay: KISS port down; ${uiRelayPending.length} frame(s) held until it is back`);
    return; // connectKiss() calls sendUiRelays() again on connect
  }
  if (!uiRelayPending.length) return;
  const anyway = now >= uiRelayPending[0].at + RELAY_SEND_ANYWAY_MS;
  const due = uiRelayDueAt();
  if (!anyway && (state.busy || due === null || now < due)) { scheduleUiRelays(); return; }
  const sent = uiRelayPending.splice(0);
  debug(`relay: ${sent.length} frame(s) to the KISS port in one write, `
    + `${anyway && (state.busy || now < due) ? `sent anyway: the channel wasn't quiet ${RELAY_QUIET_MS / 1000} s within ${RELAY_SEND_ANYWAY_MS / 1000} s` : `the channel quiet ${((now - Math.max(busyOffAt, uiRelaySessionEndAt)) / 1000).toFixed(1)} s`}`);
  const counts = new Map(); // "Broadcast from N3LO" → frames
  for (const p of sent) {
    debug(`relay: KISS > ${p.frame.length} bytes, ${uiSummary(p.f)}: ${p.frame.toString('hex')}`);
    const what = `${p.f.dest === 'CQ' ? 'CQ' : 'broadcast'} from ${p.f.src}`;
    counts.set(what, (counts.get(what) || 0) + 1);
  }
  kissTx(Buffer.concat(sent.map((p) => kissWire(p.frame)))); // the whole type byte too, port nibble included
  for (const [what, n] of counts) addLog('sys', `Repeated ${what}${n > 1 ? ` (${n} packets)` : ''}`);
}

// VardeFM never echoes our own frames, so one we hear came back through a
// digipeater.
//   - A copy of a broadcast we sent with Vias in the last OWN_COUNT_MS counts
//     for that broadcast: "Broadcast repeated by W6ABC: n of m packets", one
//     line per digipeater, updated in place as copies come in (m: the KISS
//     frames we sent; n: copies of them W6ABC repeated, a line that is twice
//     in the broadcast counting up to twice), final after OWN_COUNT_MS (then
//     written to the saved log file). With 2 Vias we usually hear only the
//     first one, so its line says what reached it; the second only shows if
//     we hear it too.
//   - Anything else (a CQ, an older frame) is shown as before: "Broadcast
//     repeated by W6ABC" (or "CQ repeated by"), once per digipeater per
//     OWN_REPEAT_QUIET_MS (a 10-line broadcast is 10 frames).
const OWN_REPEAT_QUIET_MS = 30 * 1000;
const OWN_COUNT_MS = UI_PATH_DEDUPE_MS; // as long as its repeats can take
const ownRepeatShown = new Map(); // "Broadcast|W6ABC" → at
const ownBroadcasts = [];         // { at, sent: Map(key → frames), m, byDigi: Map(digi → { heard: Map(key → n), entry }) }

// After sending a broadcast with Vias: `frames` as written (KISS, escaped).
function countOwnBroadcast(frames) {
  const sent = new Map();
  for (const fr of frames) {
    const raw = kissUnescape(fr.subarray(1, fr.length - 1)); // type byte first
    const type = raw[0] & 0x0f;
    const f = decodeAX25(raw.subarray(1), type === 1 ? 7 : 6);
    if (!f) continue;
    const key = uiKey(type, f);
    sent.set(key, (sent.get(key) || 0) + 1);
  }
  const rec = { at: Date.now(), sent, m: frames.length, byDigi: new Map() };
  ownBroadcasts.push(rec);
  setTimeout(() => {
    ownBroadcasts.splice(ownBroadcasts.indexOf(rec), 1);
    for (const [by, d] of rec.byDigi) {
      debug(`KISS: own broadcast repeated by ${by}: ${d.entry.text.replace(/^.*: /, '')} (final)`);
      writeLogFile(d.entry);
    }
  }, OWN_COUNT_MS);
}

// A copy of one of our broadcasts in its count: true if it was counted.
function countOwnRepeat(type, f, by) {
  const key = uiKey(type, f);
  const heard = (rec) => (rec.byDigi.get(by) ? rec.byDigi.get(by).heard.get(key) || 0 : 0);
  const recs = ownBroadcasts.filter((r) => r.sent.has(key));
  if (!recs.length) return false;
  const rec = recs.find((r) => heard(r) < r.sent.get(key)) || recs[recs.length - 1]; // oldest still missing one
  let d = rec.byDigi.get(by);
  if (!d) { d = { heard: new Map(), entry: null }; rec.byDigi.set(by, d); }
  d.heard.set(key, (d.heard.get(key) || 0) + 1);
  let n = 0;
  for (const [k, c] of rec.sent) n += Math.min(c, d.heard.get(k) || 0);
  const text = `Broadcast repeated by ${by}: ${n} of ${rec.m} packet${rec.m === 1 ? '' : 's'}`;
  debug(`KISS: own broadcast repeated by ${by}: ${uiSummary(f)}; ${n} of ${rec.m}`);
  if (!d.entry) d.entry = addLog('sys', text, {}, { file: false }); // the saved log gets the final count
  else if (d.entry.text !== text) updateLog(d.entry, { text });
  return true;
}

function ownFrameHeard(type, f) {
  const by = repeatedBy(f);
  if (!by) { debug(`KISS: own frame heard with no digipeater marked (${uiSummary(f)}); ignored`); return; }
  if (f.dest !== 'CQ' && countOwnRepeat(type, f, by)) return;
  const what = f.dest === 'CQ' ? 'CQ' : 'Broadcast';
  const k = `${what}|${by}`;
  const now = Date.now();
  if (now - (ownRepeatShown.get(k) || 0) < OWN_REPEAT_QUIET_MS) { debug(`KISS: own ${what} repeated by ${by}: ${uiSummary(f)}`); return; }
  ownRepeatShown.set(k, now);
  debug(`KISS: own ${what} repeated by ${by}: ${uiSummary(f)}`);
  addLog('sys', `${what} repeated by ${by}`);
}

function onKissData(chunk) {
  kissBuf = kissBuf.length ? Buffer.concat([kissBuf, chunk]) : chunk;
  let end;
  while ((end = kissBuf.indexOf(FEND, 1)) !== -1) {
    const raw = kissBuf.subarray(kissBuf[0] === FEND ? 1 : 0, end);
    kissBuf = kissBuf.subarray(end); // keep this FEND: it may open the next frame
    if (raw.length < 2) continue;    // FEND FEND (empty) or junk
    const frame = kissUnescape(raw);
    const type = frame[0] & 0x0f;
    debug(`KISS < type ${type}, ${frame.length - 1} bytes: ${frame.subarray(1, 80).toString('hex')}`);
    const f = type === 0 || type === 1 ? decodeAX25(frame.subarray(1), type === 1 ? 7 : 6) : null;
    unprotoSnFrame(frame, f); // every copy, own and duplicate ones too: each was its own burst
    if (!f) continue;
    if (f.ui) {
      const mk = monitorKind(f);
      // (p018 round 3) the Comms monitor: every copy, ours heard back too; (0.1.9 part 3, item 2) not
      // another station's level test burst: its run has one line (levelFoldRx)
      if (mk && !levelTestCopy(f)) monitorAdd(mk, f);
      if (sameCall(f.src, myCall())) { ownFrameHeard(type, f); continue; }
      considerRelay(type, frame, f);
      if (uiDuplicate(type, f)) continue;
    }
    // Return path = the digis that repeated it (H bit set), in reverse order.
    const on = !f.ui ? 'Other' : sameCall(f.dest, 'CQ') ? 'CQ'
      : sameCall(f.dest, 'ALL') || callBase(f.dest) === callBase(settings.callsign) ? 'Broadcast' : 'Other';
    recordHeard(f.src, [...f.repeated].reverse(), f.ui ? f.info.toString('utf8') : '', on);
    if (!f.ui) continue;

    // Accepted destinations:
    //   CQ                  a CQ call (VarAC-style, KISS type 1, usually no text)
    //   ALL                 an unconnected broadcast to everyone
    //   our own callsign    a broadcast addressed to us
    // Everything else on the KISS port (APRS etc.) goes to the debug log only.
    const me = callBase(settings.callsign);
    const text = f.info.toString('utf8').replace(/[\r\n]+$/, '');
    if (sameCall(f.dest, 'CQ')) {
      logCq(f.src, f.digis, text);
      continue;
    }
    if (!sameCall(f.dest, 'ALL') && callBase(f.dest) !== me) {
      debug(`KISS UI ${f.src}>${f.dest} not addressed to CQ/ALL/${settings.callsign}; not shown`);
      continue;
    }
    if (!text.trim()) continue;
    if (levelFoldRx(f, text)) continue; // a level test burst: one line per run
    addLog('rx', text, {
      peer: f.src, via: 'broadcast',
      to: sameCall(f.dest, 'ALL') ? null : f.dest,
      digis: f.digis.length ? f.digis : undefined,
    });
  }
  if (kissBuf.length > 64 * 1024) kissBuf = Buffer.alloc(0);
}

function connectKiss() {
  if (state.modemOff) { closeKiss(); return; } // (modem off) no KISS connection, no retry
  clearTimeout(kissRetry);
  if (kissSock) { kissSock.removeAllListeners(); kissSock.on('error', () => {}); kissSock.destroy(); kissSock = null; }
  kissBuf = Buffer.alloc(0);

  const host = settings.kissHost === 'localhost' ? '127.0.0.1' : settings.kissHost; // the modem listens on IPv4 only; Node resolves localhost to ::1 first
  const port = settings.kissPort;
  setState({ kiss: 'connecting' });
  debug(`KISS: connecting to ${host}:${port}…`);

  const sock = net.createConnection({ host, port });
  kissSock = sock;
  const timer = setTimeout(() => sock.destroy(Object.assign(new Error('connect timeout'), { code: 'ETIMEDOUT' })), CONNECT_TIMEOUT_MS);

  sock.once('connect', () => {
    clearTimeout(timer);
    debug(`KISS: connected to ${host}:${port}`);
    setState({ kiss: 'online' });
    addLog('sys', `${modemName()} KISS port ${host}:${port} connected: CQ and unconnected Broadcast available`);
    kissProblemShown = 'ok';
    if (uiRelayPending.length && !uiRelayTimer) sendUiRelays(); // held while the port was down
  });
  sock.on('data', onKissData);
  const drop = (err) => {
    clearTimeout(timer);
    if (kissSock !== sock) return;
    kissSock = null;
    const why = err ? `${err.code || ''} ${err.message}`.trim() : 'closed by the modem';
    debug(`KISS: ${host}:${port} ${why}`);
    setState({ kiss: 'offline' });
    // Stock VardeFM has no KISS port. One line per modem connection, then quiet.
    const msg = kissProblemShown === 'ok'
      ? `${modemName()} KISS port ${host}:${port} closed: CQ and unconnected Broadcast off until it is back`
      : `No KISS port at ${host}:${port} on ${modemName()}: CQ and unconnected Broadcast not available`;
    if (!kissProblemShown || kissProblemShown === 'ok') addLog('sys', msg);
    kissProblemShown = 'missing';
    kissRetry = setTimeout(connectKiss, KISS_RETRY_MS);
  };
  sock.on('error', drop);
  sock.on('close', () => drop(null));
}

// Split text into pieces of at most `max` UTF-8 bytes, breaking between words;
// a single word longer than `max` is cut between characters.
function splitUtf8(text, max) {
  const out = [];
  let cur = '';
  const bytes = (s) => Buffer.byteLength(s, 'utf8');
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const cand = cur ? `${cur} ${word}` : word;
    if (bytes(cand) <= max) { cur = cand; continue; }
    if (cur) out.push(cur);
    cur = '';
    let w = word;
    while (bytes(w) > max) {
      let piece = '';
      for (const ch of w) { if (bytes(piece + ch) > max) break; piece += ch; }
      out.push(piece);
      w = w.slice(piece.length);
    }
    cur = w;
  }
  if (cur) out.push(cur);
  return out;
}

// ------------------------------------------------------- Level test bursts --
//
// Settings > Audio Level Check > "Send level test bursts" (levelbursts-proposal): a short
// Broadcast at once, then every 10 s, for 15 s, 30 s or 1 min, so that the OTHER station can set
// its receive level from them (the arrow), or read our S/N while we change our transmit level
// (method A). floor(seconds / 10) + 1 bursts: 2, 4 or 7; the run ends at the duration, the last
// burst on it (15 s: at 10 s).
//   - One AX.25 UI frame to ALL, "Level test 2/4 from N3LO", direct: never the Broadcast Vias
//     (a repeat would put a second burst, from another transmitter and level, on the
//     receiver's arrow), and they are not saved either. Unproto goes at the modem's loudest
//     levels, so a receive level set by them cannot clip on faster data.
//   - Handed to the modem at its time, whatever the channel: the modem waits for a clear
//     channel and may batch two (proposal Q5).
//   - Refused while the modem is offline, a link is up, being set up or closing, or there is no
//     KISS port. It stops when any of these comes (a link wins: our own queued calls are not
//     held back, Q4), on Stop (any tab), and when the tab that started it closes its dialog or
//     stops its keepalive (levelsUpdate). Two log lines (start, end); a debug line per burst.
// The receiver folds a run into ONE Comms Monitor line (levelFoldRx; 0.1.9 part 3, item 2: not
// in the messages), updated in place, with the S/N of the last burst (Q3):
// "Level test from N3LO: burst 3 of 4, S/N 18.5 dB" ("S/N -" while that burst has no reading;
// " (2 heard)" after "of 4" when some were missed). The Audio Level Check shows the latest. Heard and S/N per burst as for any
// broadcast. A run: the same source, the same total, a higher number, at most LEVELTEST_GAP_MS
// after its previous burst (review 2: a busy channel can hold bursts back); the same number
// again is a second copy of that burst (review 1: two direct copies, or a repeat) and changes
// nothing. Nothing goes to the chat log file (Comms Monitor lines are never saved).
// ORTOO_LEVELTEST_EVERY_MS (tests) replaces the 10 s; the duration scales with it.
const LEVELTEST_STEP_MS = 10 * 1000;
const LEVELTEST_EVERY_MS = envMs('ORTOO_LEVELTEST_EVERY_MS', LEVELTEST_STEP_MS);
const LEVELTEST_SECONDS = [15, 30, 60];
const LEVELTEST_RE = /^Level test (\d{1,2})\/(\d{1,2}) from (\S+)$/;
const LEVELTEST_GAP_MS = 30 * 1000;      // receiver: 10 s between bursts, plus what a busy channel holds them back
const LEVELTEST_END_WAIT_MS = UNPROTO_SN_WINDOW_MS + 500; // after the last burst: its S/N, then the run ends
const levelTestLabel = (s) => (s === 60 ? '1 min' : `${s} s`);

// Why a level test cannot run now ('' = it can): as CQ and Broadcast say it.
function levelTestRefusal() {
  if (state.vara !== 'online') return 'The modem is not connected.';
  if (state.session === 'connected') return `Not while linked to ${state.peer}. Disconnect first.`;
  if (state.session !== 'idle') return linkBusyText();
  if (!kissUsable()) return noKissText();
  return '';
}
// Why a running one stops now ('' = it goes on): the end line's words.
function levelTestStopWhy() {
  if (state.vara !== 'online') return 'modem offline';
  if (state.session !== 'idle') return state.peer ? `link with ${state.peer}` : 'a link';
  if (!kissUsable()) return 'no KISS port';
  return '';
}

function levelTestPublish() {
  const lt = levelTest;
  setState({ levelTest: lt ? { seconds: lt.seconds, total: lt.total, sent: lt.sent, startedAt: lt.startedAt, endsAt: lt.endsAt } : null });
}

function levelTestStart(tab, seconds) {
  const now = Date.now();
  const total = Math.floor(seconds / 10) + 1;
  const lt = { tab, seconds, total, sent: 0, startedAt: now, endsAt: now + Math.round(seconds * 1000 * (LEVELTEST_EVERY_MS / LEVELTEST_STEP_MS)), timers: [] };
  levelTest = lt;
  debug(`LEVELTEST: ${levelTestLabel(seconds)}, ${total} bursts ${LEVELTEST_EVERY_MS} ms apart, direct (tab ${tab})`);
  addLog('sys', `Level test: a short Broadcast every 10 s for ${levelTestLabel(seconds)} (${total} bursts, direct, no Vias), so other stations can set their levels.`);
  levelTestPublish();
  levelTestBurst(lt);
  for (let k = 2; k <= total; k++) lt.timers.push(setTimeout(() => levelTestBurst(lt), (k - 1) * LEVELTEST_EVERY_MS));
  lt.timers.push(setTimeout(() => levelTestEnd(lt), lt.endsAt - now));
  return lt;
}

function levelTestBurst(lt) {
  if (levelTest !== lt || lt.sent >= lt.total) return;
  const why = levelTestStopWhy();
  if (why) { levelTestStop(why); return; }
  const k = lt.sent + 1;
  let frame;
  try {
    frame = vardeUiFrame('ALL', settings.callsign, Buffer.from(`Level test ${k}/${lt.total} from ${myCall()}`, 'utf8'));
  } catch (err) {
    debug(`LEVELTEST ${k}/${lt.total}: no frame (${err.message})`);
    levelTestStop(err.message);
    return;
  }
  debug(`LEVELTEST ${k}/${lt.total} > KISS ${frame.length} bytes: ${frame.toString('hex')}`);
  kissTx(frame);
  lt.sent = k;
  levelTestPublish();
}

function levelTestEnd(lt) {
  if (levelTest !== lt) return;
  // The last burst falls on the end (30 s, 1 min): sent first if its timer has not run yet.
  if (lt.sent < lt.total && Date.now() >= lt.startedAt + lt.sent * LEVELTEST_EVERY_MS - 5) levelTestBurst(lt);
  if (levelTest !== lt) return; // it stopped instead
  levelTestFinish(`Level test ended: ${lt.sent} of ${lt.total} sent.`);
}

function levelTestStop(why) {
  if (!levelTest) return;
  levelTestFinish(`Level test stopped (${why}): ${levelTest.sent} of ${levelTest.total} sent.`);
}

function levelTestFinish(text) {
  const lt = levelTest;
  lt.timers.forEach(clearTimeout);
  levelTest = null;
  debug(`LEVELTEST: ${text}`);
  addLog('sys', text);
  levelTestPublish();
}

// From setState: the modem, its KISS port or a link took the channel.
function levelTestWatch() {
  const why = levelTestStopWhy();
  if (why) levelTestStop(why);
}

// Receiver: the runs being folded, per source call, and S/N readings that came before their frame.
const levelFolds = new Map();      // source -> { src, total, last, lastAt, heard, sn, mon, timer, done }
const levelFoldSnEarly = new Map(); // source -> { k, n, db, at }

// "Level test k/n from <call>" sent by <call> itself, to ALL, direct: { src, k, n }, else null.
function levelTestFrame(f, text) {
  const m = LEVELTEST_RE.exec(text);
  if (!m || !sameCall(f.dest, 'ALL') || f.digis.length || !sameCall(m[3], f.src)) return null;
  const k = Number(m[1]);
  const n = Number(m[2]);
  if (k < 1 || n < 2 || k > n) return null;
  return { src: upperCall(f.src), k, n };
}

// (0.1.9 part 3, item 2) Another station's level test burst (any copy): not a Comms Monitor line of
// its own, nor a message; its run's one line instead.
function levelTestCopy(f) {
  return !sameCall(f.src, myCall()) && !!levelTestFrame(f, f.info.toString('utf8').replace(/[\r\n]+$/, ''));
}

const levelFoldText = (run) => `Level test from ${run.src}: burst ${run.last} of ${run.total}`
  + `${run.heard < run.last ? ` (${run.heard} heard)` : ''}, S/N ${run.sn === null ? '-' : `${fmtDb(run.sn)} dB`}`;

// (0.1.9 part 3, item 2) The run's Comms Monitor line: new, or changed in place (its time is the
// latest burst's: 0.1.9 release prep, item 1). Kept while the monitor is hidden (the server keeps every line); never in
// the messages or the chat log file. levelTest: the Audio Level Check shows the latest one; at: when
// the line last changed (review R3: the page picks the newest after missed events).
function levelFoldShow(run) {
  const fields = { ts: run.lastAt, db: run.sn === null ? null : Number(fmtDb(run.sn)), text: levelFoldText(run), at: Date.now() };
  if (run.mon && monitor.includes(run.mon)) {
    Object.assign(run.mon, fields);
    monitorUpdate(run.mon);
    return;
  }
  run.mon = { id: ++monitorSeq, kind: 'BCST', levelTest: true, ...fields };
  monitor.push(run.mon);
  if (monitor.length > MONITOR_MAX) monitor.shift();
  broadcast('monitor', run.mon);
}

// One received broadcast line: true when it was a level test burst, shown in its run's line
// (the Comms Monitor, levelFoldShow).
function levelFoldRx(f, text) {
  const t = levelTestFrame(f, text);
  if (!t) return false;
  const now = Date.now();
  let run = levelFolds.get(t.src);
  if (run && run.total === t.n && t.k === run.last && now - run.lastAt <= LEVELTEST_GAP_MS) return true; // a second copy
  if (run && (run.total !== t.n || t.k < run.last || now - run.lastAt > LEVELTEST_GAP_MS)) { levelFoldFinish(run); run = null; }
  if (!run) {
    run = { src: t.src, total: t.n, last: 0, lastAt: now, heard: 0, sn: null, mon: null, timer: null, done: false };
    levelFolds.set(t.src, run);
  }
  clearTimeout(run.timer);
  const r = run;
  run.timer = setTimeout(() => levelFoldFinish(r), t.k === t.n ? LEVELTEST_END_WAIT_MS : LEVELTEST_GAP_MS);
  run.last = t.k;
  run.lastAt = now;
  run.heard++;
  const early = levelFoldSnEarly.get(t.src);
  levelFoldSnEarly.delete(t.src);
  run.sn = early && early.k === t.k && early.n === t.n && now - early.at <= UNPROTO_SN_WINDOW_MS ? early.db : null;
  levelFoldShow(run);
  return true;
}

// A burst's S/N (creditUnprotoSn): onto its run's line, or kept for its frame if that is still to come.
function levelFoldSn(f, db) {
  if (sameCall(f.src, myCall())) return;
  const t = levelTestFrame(f, f.info.toString('utf8').replace(/[\r\n]+$/, ''));
  if (!t) return;
  const run = levelFolds.get(t.src);
  if (run && !run.done && run.total === t.n && run.last === t.k) {
    run.sn = db;
    levelFoldShow(run);
    return;
  }
  const now = Date.now();
  for (const [src, e] of levelFoldSnEarly) if (now - e.at > UNPROTO_SN_WINDOW_MS) levelFoldSnEarly.delete(src); // review 9
  levelFoldSnEarly.set(t.src, { k: t.k, n: t.n, db, at: now });
}

// A run is over (its last burst and S/N, a new run, or LEVELTEST_GAP_MS with no burst): a later
// burst starts a new line. (0.1.9 part 3, item 2) Not written to the chat log file: Comms Monitor
// lines never are.
function levelFoldFinish(run) {
  if (run.done) return;
  run.done = true;
  clearTimeout(run.timer);
  if (levelFolds.get(run.src) === run) levelFolds.delete(run.src);
}

// ---------------------------------------------------------------- broadcast --

// Split into pages of at most PAGE_SIZE characters, preferring to break at a
// space or newline near the limit rather than mid-word.
function paginate(text) {
  const pages = [];
  let rest = text;
  while (rest.length > PAGE_SIZE) {
    let cut = Math.max(rest.lastIndexOf(' ', PAGE_SIZE), rest.lastIndexOf('\n', PAGE_SIZE));
    if (cut < PAGE_SIZE - 100) cut = charCut(rest, PAGE_SIZE); // no break nearby: hard cut, not inside an emoji
    pages.push(rest.slice(0, cut).trimEnd());
    rest = rest.slice(cut).trimStart();
  }
  if (rest) pages.push(rest);
  return pages;
}

// ------------------------------------------------------------------- HTTP --

const PUBLIC_DIR = path.join(__dirname, 'public');
// The page's own version (orange2 10): its files' hash. A page that reconnects to an Ortoo with
// another one (an update) reloads, or says to. ORTOO_TEST_PAGE_ID stands in for it in tests.
const PAGE_ID = process.env.ORTOO_TEST_PAGE_ID || (() => {
  const h = crypto.createHash('sha256').update(String(APP_VERSION));
  for (const f of ['index.html', 'app.js', 'style.css', 'snr-band.js']) { try { h.update(fs.readFileSync(path.join(PUBLIC_DIR, f))); } catch { /* none */ } }
  return h.digest('hex').slice(0, 16);
})();

// -------------------------------------------------------- about, the guides --
//
// Help > About Ortoo... (GET /api/about) and the two guides (GET /help/quick-start, /help/guide),
// served from this PC: no internet needed. Where they come from depends on the layout:
//   installed  this folder is named "app" AND ..\version.txt exists (the installer's {app}):
//              the version, commit and modem version from version.txt ("Ortoo <ver> (<commit>),
//              VardeFM <ver>, Node <ver>, built <time>"); ..\QUICK-START.txt, ..\README.txt
//   otherwise  a checkout or the USB-stick bundle: package.json's version; the commit read from .git
//              (no git process; none in the bundle: "unknown"); docs\QUICK-START.md and
//              docs\HOW-TO-START-UP.md (none in the bundle: 404)
// Both tests matter: a checkout at C:\apps\Ortoo must never serve a C:\apps\README.txt.
const APP_ROOT = path.dirname(__dirname);
const INSTALLED = path.basename(__dirname).toLowerCase() === 'app' && fs.existsSync(path.join(APP_ROOT, 'version.txt'));
const GUIDES = {
  'quick-start': {
    file: INSTALLED ? path.join(APP_ROOT, 'QUICK-START.txt') : path.join(__dirname, 'docs', 'QUICK-START.md'),
    missing: `The Quick Start is not in this copy of ${APP_NAME}.`,
  },
  guide: {
    file: INSTALLED ? path.join(APP_ROOT, 'README.txt') : path.join(__dirname, 'docs', 'HOW-TO-START-UP.md'),
    missing: `The Full Guide is not in this copy of ${APP_NAME}.`,
  },
};
const COMMIT_RE = /^[0-9a-f]{40}([0-9a-f]{24})?$/; // SHA-1, or SHA-256 repositories

// version.txt of an installed Ortoo, or null.
function readVersionTxt() {
  try {
    const t = fs.readFileSync(path.join(APP_ROOT, 'version.txt'), 'latin1');
    const m = /^Ortoo (\S+) \(([0-9a-f]+)\), VardeFM (\S+),/.exec(t);
    return m && COMMIT_RE.test(m[2]) ? { version: m[1], commit: m[2], vardefm: m[3] } : null;
  } catch { return null; }
}

// The commit of a checkout at dir, read from its .git (a folder, or a worktree's ".git" file naming its
// gitdir; HEAD detached or a branch, in its own file or in packed-refs), or null.
function gitCommit(dir) {
  try {
    let gitDir = path.join(dir, '.git');
    if (fs.statSync(gitDir).isFile()) {
      const m = /^gitdir:\s*(.+?)\s*$/m.exec(fs.readFileSync(gitDir, 'utf8'));
      if (!m) return null;
      gitDir = path.resolve(dir, m[1]);
    }
    let common = gitDir; // a worktree's branches are in the main .git
    try { common = path.resolve(gitDir, fs.readFileSync(path.join(gitDir, 'commondir'), 'utf8').trim()); } catch { /* not a worktree */ }
    const head = fs.readFileSync(path.join(gitDir, 'HEAD'), 'utf8').trim();
    if (COMMIT_RE.test(head)) return head;
    const ref = /^ref:\s*(\S+)$/.exec(head);
    // Only a branch-like name under refs/: never ".." (either separator), a drive or a backslash.
    if (!ref || !/^refs\/[A-Za-z0-9._\/@+-]+$/.test(ref[1]) || /(^|\/)\.\.(\/|$)/.test(ref[1])) return null;
    for (const base of [gitDir, common]) {
      try { const h = fs.readFileSync(path.join(base, ref[1]), 'utf8').trim(); if (COMMIT_RE.test(h)) return h; } catch { /* packed */ }
    }
    for (const line of fs.readFileSync(path.join(common, 'packed-refs'), 'utf8').split(/\r?\n/)) {
      const m = /^([0-9a-f]+) (\S+)$/.exec(line);
      if (m && m[2] === ref[1] && COMMIT_RE.test(m[1])) return m[1];
    }
    return null;
  } catch { return null; }
}

// What does not change while Ortoo runs, read once.
const ABOUT = (() => {
  const v = INSTALLED ? readVersionTxt() : null;
  const commit = INSTALLED ? (v && v.commit) : gitCommit(__dirname);
  return {
    name: APP_NAME,
    version: v ? v.version : APP_VERSION,
    commit: commit || null,
    dev: !INSTALLED && !!commit, // a checkout
    modemInstalled: v ? `VardeFM ${v.vardefm}` : null,
    node: process.version,
    dataDir: path.dirname(path.resolve(SETTINGS_PATH)),
    programDir: INSTALLED ? APP_ROOT : __dirname,
    windows: `${os.release()} ${process.arch}`,
    reportUrl: (PKG.bugs && PKG.bugs.url) || null,
  };
})();

function aboutInfo() {
  return {
    ...ABOUT,
    modem: state.modem && state.modem.label ? state.modem.label : null, // the live VERSION reply
    quickStart: fs.existsSync(GUIDES['quick-start'].file),
    guide: fs.existsSync(GUIDES.guide.file),
  };
}

// ----------------------------------------------------------- update check --
// Help > Check for updates... and the startup check (update stage 1; Install: "update install"
// below). Asks GitHub's /repos/ar3077/Ortoo/releases/latest (never a draft or a pre-release) and
// compares its tag with this version. Offered only in an installed release build (INSTALLED, its
// version X.Y.Z): a test build ("-dev+") or a checkout / the stick bundle is not offered releases.
// Sent: that GET with three headers (User-Agent "Ortoo", Accept, X-GitHub-Api-Version), nothing
// about the station. state.update, null until a check runs:
//   { phase: 'checking' | 'result' | 'error', by: 'startup' | 'hand', at (ms, the last check ended),
//     current, latest: { version, line, url, newer } | null, error: one plain line | null,
//     newest: the last newer version found (kept through a failed or a running check; null once a
//     check finds none): the Help item's "(x.y.z)" }
// line: the release body's first line, only as "Update: Optional" / "Update: All stations together"
// (README "Updates"); url: the release page, only as https://github.com/ar3077/Ortoo/releases/tag/<its
// tag>, else the releases page. A reply over UPDATE_MAX_BYTES, or a version with a leading zero, is
// not understood.
// The startup check (settings.checkUpdates; missing = on) runs once, UPDATE_START_MS after the server
// listens, then the daily one UPDATE_EVERY_MS after the last check of any kind (0.1.3 item 1: a check
// by hand pushes it back), each only if offered and checkUpdates is on at that time, none while a
// check or an install runs. They are quiet unless they find a version newer than the one the last
// line named: then one line in the messages, held while a call, a link, a file, a ping or a level
// test goes (state.update.newest, the Help item, at once). A check by hand shows its result in the
// dialog only. A check asked while one runs joins it.
// Tests only: ORTOO_UPDATE_API (the fake GitHub's base URL: only http://127.0.0.1 or http://localhost,
// anything else turns the checks off, so it can never point an installed Ortoo at another server),
// ORTOO_UPDATE_AS (the version to act as; with a local ORTOO_UPDATE_API it lifts the rule above;
// or "label=X.Y.Z,label=X.Y.Z": an installed test build acts as the version its -TestLabel names, so
// that a real update from test build a to test build b can be tried), ORTOO_UPDATE_TIMEOUT_MS,
// ORTOO_UPDATE_START_MS, ORTOO_UPDATE_EVERY_MS; for Install ORTOO_UPDATE_CMD (with ORTOO_UPDATE_API only),
// ORTOO_UPDATE_REAL_SETUP and ORTOO_UPDATE_LAUNCH_MS (see "update install").
const UPDATE_API_ENV = process.env.ORTOO_UPDATE_API || '';
const UPDATE_API_LOCAL = !UPDATE_API_ENV || /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?\/?$/.test(UPDATE_API_ENV);
const UPDATE_API = (UPDATE_API_ENV && UPDATE_API_LOCAL ? UPDATE_API_ENV : 'https://api.github.com').replace(/\/+$/, '');
const VERSION_RE = /^\d+\.\d+\.\d+$/;
// An installed test build's -TestLabel (version.txt "X.Y.Z-dev+<12 hex>.<label>"), else null.
const TEST_LABEL = (/^\d+\.\d+\.\d+-dev\+[0-9a-f]{12}\.([a-z0-9]{1,16})$/.exec(ABOUT.version) || [])[1] || null;
const UPDATE_AS = (() => { // a foreign ORTOO_UPDATE_API: updateWhy refuses first
  const v = UPDATE_API_ENV ? process.env.ORTOO_UPDATE_AS || '' : '';
  if (VERSION_RE.test(v)) return v;
  const m = TEST_LABEL && v.split(',').map((x) => /^([a-z0-9]{1,16})=(\d+\.\d+\.\d+)$/.exec(x.trim())).find((x) => x && x[1] === TEST_LABEL);
  return m ? m[2] : null;
})();
const UPDATE_MAX_BYTES = 1000000;
const UPDATE_TIMEOUT_MS = envMs('ORTOO_UPDATE_TIMEOUT_MS', 10000);
const UPDATE_START_MS = envMs('ORTOO_UPDATE_START_MS', 20000);
const UPDATE_EVERY_MS = envMs('ORTOO_UPDATE_EVERY_MS', 24 * 60 * 60 * 1000);
const UPDATE_RELEASES = 'https://github.com/ar3077/Ortoo/releases';
const UPDATE_LINE_RE = /^Update: (Optional|All stations together)(?: - .*)?$/;
const updateCurrent = () => UPDATE_AS || ABOUT.version;
// Why this copy is not offered releases ('' if it is).
function updateWhy() {
  if (!UPDATE_API_LOCAL) return 'ORTOO_UPDATE_API is not a local test address (http://127.0.0.1 or http://localhost): no update checks.';
  if (UPDATE_AS) return '';
  if (!INSTALLED) return `This copy of ${APP_NAME} runs from a folder, not from the installer: it is not offered releases.`;
  if (!VERSION_RE.test(ABOUT.version)) return `This is a test build (${ABOUT.version}): it is not offered releases.`;
  return '';
}
function updateInfo() {
  const why = updateWhy();
  return { allowed: !why, why, current: updateCurrent(), checkAtStartup: settings.checkUpdates !== false, update: state.update };
}
// a, b: X.Y.Z. -1, 0 or 1.
function versionCmp(a, b) {
  const x = a.split('.').map(Number); const y = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1;
  return 0;
}
// GitHub's release JSON: { version, line, url }, or null if it is not one Ortoo understands.
function readRelease(j) {
  if (!j || typeof j !== 'object' || Array.isArray(j)) return null;
  const m = /^v((?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*))$/.exec(typeof j.tag_name === 'string' ? j.tag_name : '');
  if (!m) return null;
  const lm = UPDATE_LINE_RE.exec(typeof j.body === 'string' ? j.body.split(/\r?\n/)[0].trim() : '');
  const page = `${UPDATE_RELEASES}/tag/${m[0]}`;
  return { version: m[1], line: lm ? `Update: ${lm[1]}` : null, url: j.html_url === page ? page : UPDATE_RELEASES };
}
const updateFail = (text) => Object.assign(new Error(text), { userText: text });
const secondsText = (ms) => `${Number((ms / 1000).toFixed(1))} s`;
// Resolves to { latest: { version, line, url, newer }, asset: readAsset's }.
async function fetchLatestRelease(current) {
  const url = `${UPDATE_API}/repos/ar3077/Ortoo/releases/latest`;
  debug(`update: GET ${url}`);
  let res; let text;
  try {
    res = await fetch(url, {
      headers: { 'User-Agent': 'Ortoo', Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' },
      signal: AbortSignal.timeout(UPDATE_TIMEOUT_MS),
    });
    text = await res.text();
  } catch (err) {
    debug(`update: ${err.name}: ${err.message}${err.cause ? ` (${err.cause.code || err.cause.message})` : ''}`);
    throw updateFail(err.name === 'TimeoutError' ? `GitHub did not answer within ${secondsText(UPDATE_TIMEOUT_MS)}. Try again later.` : 'Could not reach GitHub (no internet?). Try again later.');
  }
  debug(`update: HTTP ${res.status}, ${text.length} bytes`);
  if (res.status === 404) throw updateFail(`GitHub has no release of ${APP_NAME} yet.`);
  if (res.status === 403 || res.status === 429) throw updateFail('GitHub refused the check for now (too many checks from this network). Try again in an hour.');
  if (!res.ok) throw updateFail(`GitHub answered with an error (HTTP ${res.status}). Try again later.`);
  let j = null;
  if (text.length <= UPDATE_MAX_BYTES) try { j = JSON.parse(text); } catch { /* not JSON */ }
  const rel = readRelease(j);
  if (!rel) throw updateFail(`GitHub's answer was not understood. See the releases page: ${UPDATE_RELEASES}`);
  const newer = versionCmp(rel.version, current) > 0;
  debug(`update: the latest release is ${rel.version} (this is ${current}${newer ? ', older' : ''})`);
  return { latest: { ...rel, newer }, asset: readAsset(j, rel.version) };
}
let updateRun = null;          // the check now running: { by, startup, promise }
// (updateAnnounced, updateLinePending, updateLineIdle: above setState, which writes a held line.)
let updateDailyTimer = null;
// A startup or daily check found latest (newer than this copy): its line, unless the last one named
// it or a newer one; held until idle (flushUpdateLine, from setState).
function announceUpdate(latest) {
  if (updateAnnounced && versionCmp(latest.version, updateAnnounced) <= 0) return;
  if (updateLinePending && versionCmp(latest.version, updateLinePending.version) <= 0) return;
  // action 'update': the page makes the line a link to Help > Check for updates... (app.js renderLine).
  updateLinePending = { version: latest.version, text: `${APP_NAME} ${latest.version} is available${latest.line ? ` (${latest.line})` : ''}: Help > Check for updates...` };
  if (!updateLineIdle()) debug(`update: the line for ${latest.version} waits until nothing is going on`);
  flushUpdateLine();
}
function flushUpdateLine() {
  if (!updateLinePending || !updateLineIdle()) return;
  const p = updateLinePending;
  updateLinePending = null;
  updateAnnounced = p.version;
  addLog('sys', p.text, { action: 'update' });
}
// The daily check, UPDATE_EVERY_MS after the last check (armed again by each one's end).
function armDailyUpdateCheck() {
  if (updateWhy()) return;
  clearTimeout(updateDailyTimer);
  updateDailyTimer = setTimeout(dailyUpdateCheck, UPDATE_EVERY_MS);
  updateDailyTimer.unref();
}
function dailyUpdateCheck() {
  if (settings.checkUpdates === false) { debug('update: no daily check (Check for updates when Ortoo starts is off)'); armDailyUpdateCheck(); return; }
  if (updateJob || updateRun) { debug('update: no daily check now (a check or an install is running)'); armDailyUpdateCheck(); return; }
  checkForUpdate('daily');
}
// Runs a check (by 'startup', 'daily' or 'hand'), or joins the one running; resolves to state.update.
// While an install goes (downloading, Setup starting) no check runs: its state is the answer.
function checkForUpdate(by) {
  if (updateJob || installPrep) return Promise.resolve(state.update); // installPrep: Install ending Winlink (Pat)
  if (updateRun) {
    if (by === 'hand' && updateRun.by !== 'hand') { updateRun.by = 'hand'; setState({ update: { ...state.update, by: 'hand' } }); }
    if (by !== 'hand') { updateRun.announce = true; updateRun.kind = updateRun.kind || by; } // its line is still written, if it finds one
    return updateRun.promise;
  }
  const current = updateCurrent();
  const run = { by, announce: by !== 'hand', kind: by !== 'hand' ? by : null }; // kind: the startup or daily check in it
  updateRun = run;
  const newest = state.update ? state.update.newest : null;
  setState({ update: { phase: 'checking', by, at: state.update ? state.update.at : null, current, latest: null, error: null, newest } });
  run.promise = (async () => {
    let latest = null; let error = null;
    try { ({ latest, asset: updateAsset } = await fetchLatestRelease(current)); } catch (err) { error = err.userText || `The check failed (${err.message}).`; }
    updateRun = null;
    const update = { phase: error ? 'error' : 'result', by: run.by, at: Date.now(), current, latest, error, newest: error ? newest : latest.newer ? latest.version : null };
    setState({ update });
    if (error) debug(`update: ${error}${run.announce ? ` (the ${run.kind} check: not shown)` : ''}`);
    if (run.announce && latest && latest.newer) announceUpdate(latest);
    // No newer version now (the release pulled): a line still held for one is dropped.
    if (latest && !latest.newer && updateLinePending) { debug(`update: the held line for ${updateLinePending.version} dropped (none newer now)`); updateLinePending = null; }
    armDailyUpdateCheck(); // the next one counted from this one
    return update;
  })();
  return run.promise;
}
// Once the server listens: the startup check, UPDATE_START_MS later, if offered; and if "Check for
// updates when Ortoo starts" is on then (settings.checkUpdates, missing = on: it may be turned off
// meanwhile).
function scheduleStartupUpdateCheck() {
  const why = updateWhy();
  if (why) { debug(`update: no startup check: ${why}`); return; }
  setTimeout(() => {
    if (settings.checkUpdates === false) { debug('update: no startup check (Check for updates when Ortoo starts is off)'); armDailyUpdateCheck(); return; }
    checkForUpdate('startup');
  }, UPDATE_START_MS).unref();
}

// ---------------------------------------------------------- update install --
// Help > Check for updates..., Install (update stage 2; C:\temp\update-check-proposal.txt 5). Only
// after a check found a newer version, for that version, and only when nothing is going on (see
// updateBlock). The release's asset Ortoo-<v>-Setup.exe (readAsset: its size and GitHub's SHA-256
// digest; its link only <GitHub>/ar3077/Ortoo/releases/download/v<v>/<name>, the fake's own address
// in tests) is downloaded to <data>\updates\<name>.part (its redirect followed), its size and SHA-256
// checked while it comes, then renamed. One there already with the right SHA-256 is used as is.
// Then bin\ortoo-update.ps1 is copied to <data>\updates (Setup replaces {app}\bin while it runs) and
// started outside our job, as Change... is (launchOutside), with -Setup -Version -Data -App -From.
// It runs Setup silently (the old Ortoo is stopped by Setup), writes <data>\updates\result.json and
// starts Ortoo if none runs on this data folder. The Ortoo that starts next reads result.json (one
// line), and keeps the last 2 Setup.exe and the last 3 Setup logs in updates\ (pruneUpdates).
// state.update during an install: the check's result plus
//   phase 'downloading' (progress { done, total }) | 'starting' (log: Setup's log, backMs: how long
//   the page waits for Ortoo to come back) | 'failed' (error: one plain line); Cancel puts back the
//   check's result. The asset (link, size, SHA-256) stays here.
// Tests only: ORTOO_UPDATE_CMD (a node script run in PowerShell's place with the same arguments: no
// Setup runs from a test), ORTOO_UPDATE_STALL_MS (no data for this long: the download stopped; 60 s),
// ORTOO_UPDATE_BACK_MS (3 min).
const UPDATE_DL = UPDATE_API_ENV && UPDATE_API_LOCAL ? UPDATE_API : 'https://github.com';
const UPDATE_MAX_SETUP = 200000000;
const UPDATE_STALL_MS = envMs('ORTOO_UPDATE_STALL_MS', 60000);
const UPDATE_BACK_MS = envMs('ORTOO_UPDATE_BACK_MS', 180000);
const UPDATE_POLL_MS = 1000;
const UPDATE_MISMATCH = 'The download does not match GitHub\'s SHA-256; it was deleted. Nothing was changed. Try again later.';
const updatesDir = () => path.join(path.dirname(path.resolve(SETTINGS_PATH)), 'updates');
let updateAsset = null; // the last check's asset: { version, name, size, sha256, url, problem }
let updateJob = null;   // the install now going: { asset, base, ac, cancelled, stalled, launched, done }
// The release's Ortoo-<version>-Setup.exe as GitHub describes it; problem: why it can't be used.
function readAsset(j, version) {
  const name = `Ortoo-${version}-Setup.exe`;
  const own = { version, name, size: null, sha256: null, url: null };
  const a = Array.isArray(j.assets) ? j.assets.find((x) => x && typeof x === 'object' && x.name === name) : null;
  if (!a) return { ...own, problem: `The release has no ${name}. Install it by hand from the release page.` };
  const dm = /^sha256:([0-9a-f]{64})$/i.exec(typeof a.digest === 'string' ? a.digest : '');
  if (!dm) return { ...own, problem: `GitHub gave no SHA-256 for ${name}. Install it by hand from the release page.` };
  const url = `${UPDATE_DL}/ar3077/Ortoo/releases/download/v${version}/${name}`;
  if (!Number.isInteger(a.size) || a.size < 1 || a.size > UPDATE_MAX_SETUP || a.browser_download_url !== url) {
    return { ...own, problem: `GitHub's details of ${name} were not understood. Install it by hand from the release page.` };
  }
  return { version, name, size: a.size, sha256: dm[1].toLowerCase(), url, problem: null };
}
// Why Install can't start now ('' if it can): an install already going, a ping, a level test, and
// what blocks Change... (linkWorkBlock).
// Install is ending Winlink (Pat) before it starts (POST /api/update/install): as updateJob for
// a second Install, an update check, Stop and Winlink.
let installPrep = false;
function updateBlock() {
  if (updateJob || installPrep) return 'An update is starting already.';
  if (state.ping) return `${APP_NAME} is pinging ${state.ping.target}: wait for the ping to end.`;
  if (levelTest || state.levelTest) return 'A level test is running: wait for it to end.';
  return linkWorkBlock();
}
// The check's result as it was before Install (what Cancel puts back).
const updateBase = (u) => ({ phase: 'result', by: u.by, at: u.at, current: u.current, latest: u.latest, error: null, newest: u.newest });
const stoppedText = (why) => `The download stopped (${why}). Nothing was changed. Try again.`;
const savedFail = (err) => updateFail(`The download could not be saved (${err.code || err.message}). Nothing was changed.`);
const CANCELLED = Symbol('cancelled');
// The download cut off: cancelled, stalled, or the connection (why).
function cutOff(job, err, why) {
  debug(`update: download: ${err.name}: ${err.message}${err.cause ? ` (${err.cause.code || err.cause.message})` : ''}`);
  if (job.cancelled) return Object.assign(new Error('cancelled'), { [CANCELLED]: true });
  return updateFail(stoppedText(job.stalled ? `no data for ${secondsText(UPDATE_STALL_MS)}` : why));
}
// SHA-256 of a file of this size, or null (missing, another size, unreadable).
async function fileSha(file, size) {
  try {
    if (fs.statSync(file).size !== size) return null;
    const h = crypto.createHash('sha256');
    for await (const chunk of fs.createReadStream(file)) h.update(chunk);
    return h.digest('hex');
  } catch { return null; }
}
// ORTOO_UPDATE_CMD (tests): a node script run in the launcher's place; honoured with ORTOO_UPDATE_API
// only. ORTOO_UPDATE_REAL_SETUP=1: an installed test build runs its real launcher, and so a real
// Setup, with a test address (installer-test). ORTOO_UPDATE_LAUNCH_MS: how long the launcher's
// start may take (20 s); longer is taken as started.
const UPDATE_CMD = UPDATE_API_ENV ? process.env.ORTOO_UPDATE_CMD || '' : '';
const UPDATE_REAL_SETUP = process.env.ORTOO_UPDATE_REAL_SETUP === '1' && !!TEST_LABEL;
const UPDATE_LAUNCH_MS = envMs('ORTOO_UPDATE_LAUNCH_MS', 20000);
// Starts an install of the asset; returns state.update (downloading).
function startInstall(asset) {
  const base = updateBase(state.update);
  const job = { asset, base, ac: new AbortController(), cancelled: false, stalled: false, launched: false, done: null };
  updateJob = job;
  setState({ update: { ...base, phase: 'downloading', progress: { done: 0, total: asset.size } } });
  debug(`update: install ${asset.version}: ${asset.url} (${asset.size} bytes, SHA-256 ${asset.sha256})`);
  job.done = runInstall(job);
  return state.update;
}
function installFailed(job, text) {
  if (updateJob === job) updateJob = null;
  debug(`update: install ${job.asset.version}: ${text}`);
  setState({ update: { ...job.base, phase: 'failed', error: text, progress: null } });
}
async function runInstall(job) {
  const { asset, base } = job;
  let exe;
  try { exe = await fetchSetup(job); } catch (err) {
    if (err[CANCELLED] || job.cancelled) return; // Cancel puts the state back
    installFailed(job, err.userText || `The download failed (${err.message}). Nothing was changed. Try again.`);
    return;
  }
  if (job.cancelled) return;
  job.launched = true;
  setState({ update: { ...base, phase: 'starting', progress: null, log: path.join(updatesDir(), `setup-${asset.version}.log`), backMs: UPDATE_BACK_MS } });
  // Its launcher failing after it was taken as started (slow): failed now, not at the deadline.
  const lateFail = (why) => {
    if (updateJob === job && !fs.existsSync(path.join(updatesDir(), 'pending.json'))) installFailed(job, `Setup could not be started (${why}). Nothing was changed.`);
  };
  try { await launchUpdate(exe, asset.version, lateFail); } catch (err) {
    installFailed(job, err.userText || `Setup could not be started (${err.message}). Nothing was changed.`);
    return;
  }
  addLog('sys', `Updating to ${APP_NAME} ${asset.version}: Setup runs now; ${APP_NAME} stops and starts again in less than a minute.`);
  watchUpdateResult(job);
}
// The Setup.exe: the one there if its SHA-256 matches, else downloaded. Resolves to its path.
async function fetchSetup(job) {
  const { asset } = job;
  const dir = updatesDir();
  try { fs.mkdirSync(dir, { recursive: true }); } catch (err) { throw savedFail(err); }
  const exe = path.join(dir, asset.name);
  const part = `${exe}.part`;
  if (fs.existsSync(exe)) {
    if (await fileSha(exe, asset.size) === asset.sha256) { debug(`update: ${exe} is there already, its SHA-256 matches: used as is`); return exe; }
    debug(`update: ${exe} is there but does not match: downloaded again`);
    try { fs.rmSync(exe, { force: true }); } catch (err) { throw savedFail(err); }
  }
  const done = await downloadChecked(job, { url: asset.url, part, size: asset.size, sha256: asset.sha256, mismatch: UPDATE_MISMATCH,
    onProgress: (n) => { if (updateJob === job) setState({ update: { ...state.update, progress: { done: n, total: asset.size } } }); } });
  try { fs.renameSync(part, exe); } catch (err) {
    try { fs.rmSync(part, { force: true }); } catch { /* left: pruned at the next start */ }
    throw savedFail(err);
  }
  debug(`update: ${exe}: ${done} bytes, the SHA-256 matches`);
  return exe;
}
// One download (an update's Setup.exe, Get Pat for me's zip): url to part, following redirects, its
// size (size if known, exactly; else at most max) and SHA-256 checked while it comes. job: { ac,
// cancelled, stalled } (Cancel: job.cancelled, then job.ac.abort()). onProgress(done, total) every
// 250 ms at most (total: size, else the Content-Length, else null). Resolves to the byte count;
// throws updateFail (stoppedText, mismatch, savedFail) or CANCELLED, part deleted.
async function downloadChecked(job, { url, part, size = null, max = UPDATE_MAX_SETUP, sha256, mismatch, onProgress }) {
  let fh;
  try { fh = await fs.promises.open(part, 'w'); } catch (err) { throw savedFail(err); }
  const hash = crypto.createHash('sha256');
  let done = 0; let shownAt = 0; let ok = false; let stallTimer = null; let total = size;
  const alive = () => { clearTimeout(stallTimer); stallTimer = setTimeout(() => { job.stalled = true; job.ac.abort(); }, UPDATE_STALL_MS); };
  try {
    alive();
    let res;
    try {
      res = await fetch(url, { headers: { 'User-Agent': 'Ortoo' }, signal: job.ac.signal });
    } catch (err) { throw cutOff(job, err, 'could not reach GitHub'); }
    debug(`download: HTTP ${res.status} from ${res.url}`);
    if (!res.ok) throw updateFail(stoppedText(`HTTP ${res.status}`));
    if (!total) {
      const n = Number(res.headers.get('content-length'));
      if (Number.isInteger(n) && n > 0 && n <= max) total = n;
    }
    try {
      for await (const chunk of res.body) {
        alive();
        done += chunk.length;
        if (done > (size || max)) throw updateFail(mismatch);
        hash.update(chunk);
        try { await fh.write(chunk); } catch (err) { throw savedFail(err); }
        if (Date.now() - shownAt >= 250 && !job.cancelled && onProgress) {
          shownAt = Date.now();
          onProgress(done, total);
        }
      }
    } catch (err) {
      if (err.userText) throw err;
      throw cutOff(job, err, 'the connection was lost');
    }
    if ((size && done !== size) || hash.digest('hex') !== sha256) {
      debug(`download: ${done}${size ? ` of ${size}` : ''} bytes, the SHA-256 does not match`);
      throw updateFail(mismatch);
    }
    ok = true;
  } finally {
    clearTimeout(stallTimer);
    if (!ok) job.ac.abort();
    await fh.close().catch(() => {});
    if (!ok) try { fs.rmSync(part, { force: true }); } catch (err) { debug(`download: could not delete ${part}: ${err.message}`); }
  }
  return done;
}
// bin\ortoo-update.ps1 of this copy: <checkout>\bin, or {app}\bin beside {app}\app\server.js.
function updateScript() {
  return [path.join(__dirname, 'bin', 'ortoo-update.ps1'), path.join(__dirname, '..', 'bin', 'ortoo-update.ps1')]
    .find((f) => { try { return fs.statSync(f).isFile(); } catch { return false; } }) || null;
}
// Copies the launcher to updates\ and starts it outside our job; throws (userText) if it can't.
async function launchUpdate(exe, version, onLateFail) {
  const src = updateScript();
  const no = (why) => updateFail(`Setup could not be started (${why}). Nothing was changed.`);
  if (!src) throw no(`no bin\\ortoo-update.ps1 in this copy of ${APP_NAME}`);
  const ps1 = path.join(updatesDir(), 'ortoo-update.ps1');
  try { fs.copyFileSync(src, ps1); } catch (err) { throw no(err.code || err.message); }
  const args = ['-Setup', exe, '-Version', version, '-Data', path.dirname(updatesDir()), '-App', path.dirname(path.dirname(src)), '-From', updateCurrent()];
  const failed = await launchOutside(ps1, args, UPDATE_CMD, 'update', { launchMs: UPDATE_LAUNCH_MS, lateOk: true, onLateFail });
  if (failed) throw no(failed);
}
// <data>\updates\result.json (the launcher's, after Setup): one line in the messages, then deleted.
// The line follows the version now running, not Setup's exit code. Returns { updated, text } or null.
function readUpdateResult() {
  const f = path.join(updatesDir(), 'result.json');
  let raw;
  try { raw = fs.readFileSync(f, 'utf8'); } catch { return null; }
  try { fs.unlinkSync(f); } catch (err) { debug(`update: could not delete ${f}: ${err.message}`); }
  try { fs.rmSync(path.join(updatesDir(), 'pending.json'), { force: true }); } catch { /* the launcher's */ }
  let r = null;
  try { r = JSON.parse(raw.replace(/^\uFEFF/, '')); } catch { /* below */ }
  if (!r || typeof r !== 'object' || !VERSION_RE.test(String(r.version)) || !Number.isInteger(r.exit)) {
    debug(`update: result.json not understood, deleted: ${raw.slice(0, 300)}`);
    return null;
  }
  debug(`update: result.json: ${JSON.stringify(r)}`);
  const cur = updateCurrent();
  const log = typeof r.log === 'string' && r.log ? r.log : path.join(updatesDir(), `setup-${r.version}.log`);
  const updated = r.version === cur;
  const text = updated ? `Updated to ${APP_NAME} ${cur}.`
    : r.exit === 5 ? `The update to ${r.version} did not finish. ${APP_NAME} ${cur} is as it was. Setup's log: ${log}`
      : r.exit === 7 ? `Setup refused the update to ${r.version} (something was still running). Nothing was changed. Setup's log: ${log}`
        : `Setup ended with code ${r.exit}; ${APP_NAME} ${cur} is as it was. Setup's log: ${log}`;
  addLog('sys', text, updated ? {} : { tone: 'warn' });
  return { updated, text };
}
// Setup started, and this Ortoo still runs (Setup refused before stopping it): result.json comes
// while it does. None within UPDATE_BACK_MS: failed, with Setup's log (Install allowed again).
function watchUpdateResult(job) {
  const since = Date.now();
  const t = setInterval(() => {
    if (updateJob !== job) { clearInterval(t); return; }
    const r = readUpdateResult();
    if (!r && Date.now() - since < UPDATE_BACK_MS) return;
    clearInterval(t);
    updateJob = null;
    if (r) { setState({ update: r.updated ? job.base : { ...job.base, phase: 'failed', error: r.text, progress: null } }); return; }
    const text = `Setup did not report back within ${secondsText(UPDATE_BACK_MS)}. Setup's log: ${path.join(updatesDir(), `setup-${job.asset.version}.log`)}`;
    debug(`update: install ${job.asset.version}: ${text}`);
    setState({ update: { ...job.base, phase: 'failed', error: text, progress: null } });
  }, UPDATE_POLL_MS);
  t.unref();
}
// At startup. <data>\updates\pending.json (the launcher's, while Setup runs) and no result.json yet:
// Setup restarted this Ortoo before the launcher wrote it. Its line once it comes; none within
// UPDATE_BACK_MS: pending.json dropped.
function startupUpdateResult() {
  if (readUpdateResult()) return;
  const pending = path.join(updatesDir(), 'pending.json');
  if (!fs.existsSync(pending)) return;
  debug(`update: ${pending} is there: waiting for result.json`);
  const since = Date.now();
  const t = setInterval(() => {
    if (readUpdateResult()) { clearInterval(t); return; }
    if (Date.now() - since < UPDATE_BACK_MS) return;
    clearInterval(t);
    try { fs.rmSync(pending, { force: true }); } catch { /* below */ }
    debug(`update: no result.json within ${secondsText(UPDATE_BACK_MS)}: ${pending} dropped`);
  }, UPDATE_POLL_MS);
  t.unref();
}
// At startup: the last 2 Setup.exe and the last 3 Setup logs kept (by time), .part files deleted.
function pruneUpdates() {
  const dir = updatesDir();
  let names;
  try { names = fs.readdirSync(dir); } catch { return; }
  const newest = (re) => names.filter((n) => re.test(n))
    .map((n) => { try { return { n, t: fs.statSync(path.join(dir, n)).mtimeMs }; } catch { return null; } })
    .filter(Boolean).sort((a, b) => b.t - a.t).map((x) => x.n);
  const drop = [...newest(/^Ortoo-\d+\.\d+\.\d+-Setup\.exe$/i).slice(2), ...newest(/^setup-.*\.log$/i).slice(3), ...names.filter((n) => /\.part$/i.test(n))];
  for (const n of drop) {
    try { fs.rmSync(path.join(dir, n), { force: true }); debug(`update: removed ${path.join(dir, n)}`); } catch (err) { debug(`update: could not remove ${n}: ${err.message}`); }
  }
}

// A guide as it is on disk now (read on each request), as plain text.
function serveGuide(which, res) {
  const g = GUIDES[which];
  const headers = { 'Content-Type': 'text/plain; charset=utf-8', 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' };
  fs.readFile(g.file, (err, buf) => {
    if (err) { res.writeHead(404, headers); return res.end(`${g.missing}\n`); }
    res.writeHead(200, { ...headers, 'Content-Length': buf.length });
    res.end(buf);
  });
}

// ----------------------------------------------------------- forms viewer --
//
// A forms.json maps a JSON "form" value to its form HTML (forms/README.md).
// Forms come from two folders, each with its own forms.json, either of which
// may be missing (then no forms are installed): the data folder's forms\ (the
// folder of settings.json, e.g. %LOCALAPPDATA%\Ortoo\forms) and the app's
// forms\. A form in the data folder wins over the app's with the same "form"
// value. The quick view shows a received/sent .json inside that
// form: GET /forms/view/<file> serves the HTML unchanged on disk, with
// form-loader.js added inline, under a CSP that lets it run its own inline
// code but reach nothing (no fetch, no images from anywhere, no form posts).
// The page runs in <iframe sandbox="allow-scripts allow-modals">; the CSP
// sandbox makes it sandboxed even if opened directly.
//
// (p018 round 3, P4) A blank form in its own window or tab, from the toolbar's Forms: GET
// /forms/new/<file>, the form unchanged with public/form-fill.js added the same way, under
// FORM_NEW_CSP: its own inline code only, no network, no form posts; sandboxed (an opaque origin,
// so it cannot use Ortoo's API: foreignOrigin refuses its posts), with modals (alert, Print, the
// question before closing), downloads (its own Save JSON when Ortoo's page is gone) and popups out
// of the sandbox (ICS 214 opens other forms; Verify on Map opens OpenStreetMap). form-fill.js hands
// the form's Save JSON to the Ortoo window that opened it (public/app.js "Forms"), which saves it
// with POST /api/forms/save in Documents\Ortoo\Filled forms.

const FORMS_HAND_DIR = path.resolve(path.join(path.dirname(SETTINGS_PATH), 'forms'));
const FORMS_APP_DIR = path.resolve(path.join(__dirname, 'forms'));
// (0.1.10 B) Where forms come from, in order: <data>\forms (by hand), forms-k6oli (a newer set
// installed, see "Forms update": its forms from its checked approved.json), the app's forms\ (with a
// set in use, its forms that the set left out are not listed in the menu but still open).
function FORMS_SOURCES() {
  const set = activeFormsSet();
  const src = [];
  if (FORMS_HAND_DIR !== FORMS_APP_DIR) src.push({ dir: FORMS_HAND_DIR, hand: true });
  if (set) src.push({ dir: set.dir, forms: set.list.forms });
  src.push({ dir: FORMS_APP_DIR, unlisted: !!set });
  return src;
}
const FORM_LOADER_PATH = path.join(__dirname, 'form-loader.js');
const FORM_CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  'img-src data:',
  'font-src data:',
  "connect-src 'none'",
  "form-action 'none'",
  "base-uri 'none'",
  "frame-ancestors 'self'",
  'sandbox allow-scripts allow-modals',
].join('; ');
const FORM_FILL_PATH = path.join(__dirname, 'public', 'form-fill.js');
const FORM_NEW_CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  'img-src data:',
  'font-src data:',
  "connect-src 'none'",
  "form-action 'none'",
  "base-uri 'none'",
  "frame-ancestors 'none'",
  'sandbox allow-scripts allow-modals allow-downloads allow-popups allow-popups-to-escape-sandbox',
].join('; ');

// Read on every use, so a new or updated form needs no restart. Each entry
// keeps the folder it came from (dir); a folder without forms.json is skipped
// quietly. An entry counts only with a "form", a plain file name in "file" (no
// folders) and that file present: otherwise a debug line, and the app's copy
// of the same form (if any) is used instead.
function formsRegistry() {
  const all = [];
  const seen = new Set();
  for (const { dir, forms, unlisted } of FORMS_SOURCES()) {
    const regFile = path.join(dir, forms ? 'approved.json' : 'forms.json');
    let reg = forms ? { forms } : null;
    if (!reg) {
      try {
        reg = JSON.parse(fs.readFileSync(regFile, 'utf8').replace(/^\uFEFF/, ''));
      } catch (err) {
        if (err.code !== 'ENOENT') debug(`forms: could not read ${regFile}: ${err.message}`);
        continue;
      }
    }
    const list = reg && Array.isArray(reg.forms) ? reg.forms : null;
    if (!list) { debug(`forms: ${regFile} has no "forms" list; ignored`); continue; }
    for (const f of list) {
      if (!f || typeof f.file !== 'string' || typeof f.form !== 'string' || path.basename(f.file) !== f.file) {
        debug(`forms: ${regFile}: entry ${JSON.stringify(f).slice(0, 120)} ignored (needs "form" and a plain file name in "file")`);
        continue;
      }
      if (seen.has(f.form)) continue; // a data-folder form wins over the app's
      if (!fs.existsSync(path.join(dir, f.file))) { debug(`forms: ${regFile}: "${f.form}": ${f.file} not found; entry ignored`); continue; }
      seen.add(f.form);
      all.push({ ...f, dir, listed: !unlisted });
    }
  }
  return all;
}

// /forms/view/<file>?form=<form value>: the form value picks the entry when two
// folders each have a different form with the same file name. blank: /forms/new/ (form-fill.js).
function serveForm(file, form, res, blank = false) {
  let name;
  try { name = decodeURIComponent(file); } catch { name = ''; }
  // only registered files, so no path tricks
  const entry = formsRegistry().find((f) => f.file === name && (form === null || f.form === form));
  if (!entry) { res.writeHead(404); return res.end('Unknown form'); }
  let html;
  let loader;
  try {
    html = fs.readFileSync(path.join(entry.dir, entry.file), 'utf8');
    loader = fs.readFileSync(blank ? FORM_FILL_PATH : FORM_LOADER_PATH, 'utf8');
  } catch (err) {
    res.writeHead(500); return res.end(`Form not available: ${err.message}`);
  }
  // Inline, at the end of <body>: after the form's own scripts, so its window
  // load handler is already registered (the loader waits for it).
  const tag = `<script>\n${loader.replace(/<\/script/gi, '<\\/script')}\n</script>\n`;
  const at = html.search(/<\/body>/i);
  html = at === -1 ? html + tag : html.slice(0, at) + tag + html.slice(at);
  res.writeHead(200, {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Security-Policy': blank ? FORM_NEW_CSP : FORM_CSP,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  return res.end(html);
}
// ----------------------------------------------------------- forms update --
// (0.1.10 B, C:\temp\forms-update-proposal.txt 4) "Newer forms are available" in the Forms menu.
// Ortoo's list of K6OLI's forms it approves (forms\approved.json on ar3077/Ortoo main, made by
// tools/forms-upstream.js --draft) is asked for with every update check (the startup, the daily and
// Help > Check for updates..., under "Check for updates when Ortoo starts"): GET
// <GitHub>/repos/ar3077/Ortoo/contents/forms/approved.json?ref=main, raw, the update check's
// headers, nothing about the station. Understood only as readApproved says. A list whose "set" is
// above the set in use is offered: state.formsUpdate (null otherwise)
//   { set, date, newForms: [names], gone: [names], phase: 'offered' | 'installing' | 'failed',
//     error: the failed text | null, block: why Install can't run now ('', setState keeps it) }
// No line in the messages. POST /api/forms/install { set } (a click only) downloads each file from
// <GitHub>/repos/K6OLI/LAXNORTHEAST-FORMS/contents/<from or file>?ref=<commit> (raw; the host is
// fixed here, the list names only plain file names), checks its size and SHA-256 against the list,
// writes <data>\forms-k6oli.partial, then its forms.json and approved.json (the list as served), and
// renames it into <data>\forms-k6oli (the old one to .old, then deleted): synchronous, so no form
// request comes between them. A .partial is never read: removed at startup and before an install. A
// forms-k6oli.old without forms-k6oli (stopped between the renames) is put back at startup.
// forms-k6oli is used only if every file matches the approved.json in it (checked at startup) and
// its set is above the built-in one (app forms\approved.json). Forms then come from <data>\forms
// (by hand: wins per "form", as before), forms-k6oli (the set whole: its forms listed in the menu),
// app forms\ (a form the set dropped: not listed, but its files still open in the viewer).
// Offered only to an installed release build. Tests (a test build or a checkout only; a release
// build never uses it, and so makes no forms checks while it is set): ORTOO_FORMS_API (the fake
// GitHub's base URL: only http://127.0.0.1 or http://localhost), ORTOO_FORMS_TIMEOUT_MS (10 s: the
// wait for an answer, then for each piece of it), ORTOO_FORMS_BLOCK_RECHECK_MS. The timings are the update check's (ORTOO_UPDATE_START_MS, ORTOO_UPDATE_EVERY_MS).
const FORMS_API_ENV = process.env.ORTOO_FORMS_API || '';
const FORMS_API_LOCAL = /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?\/?$/.test(FORMS_API_ENV);
const FORMS_API = (FORMS_API_ENV && FORMS_API_LOCAL ? FORMS_API_ENV : 'https://api.github.com').replace(/\/+$/, '');
const FORMS_LIST_URL = `${FORMS_API}/repos/ar3077/Ortoo/contents/forms/approved.json?ref=main`;
const FORMS_REPO = 'K6OLI/LAXNORTHEAST-FORMS';
const FORMS_TIMEOUT_MS = envMs('ORTOO_FORMS_TIMEOUT_MS', 10000);
const FORMS_LIST_MAX = 64 * 1024;
const FORMS_FILE_MAX = 1000000;
const FORMS_ALL_MAX = 4000000;
const FORMS_FILES_MAX = 20;
const FORMS_SET_DIR = path.join(path.dirname(path.resolve(SETTINGS_PATH)), 'forms-k6oli');
const FORMS_HEADERS = { 'User-Agent': 'Ortoo', Accept: 'application/vnd.github.raw', 'X-GitHub-Api-Version': '2022-11-28' };
const FORM_FILE_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,80}\.(html|txt)$/;
const FORM_FROM_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,80}$/;
const WIN_RESERVED_RE = /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i;
let formsSet = null;    // forms-k6oli as checked at startup or installed: { dir, list }, else null
let formsOffer = null;  // the newer set the last check found: { list, text }
let formsRun = null;    // the check now running (a promise)
let formsJob = null;    // the install now going: { set }
let formsDailyTimer = null;
// Why this copy makes no forms checks ('' if it does).
function formsWhy() {
  const release = INSTALLED && VERSION_RE.test(ABOUT.version);
  if (FORMS_API_ENV) {
    if (!FORMS_API_LOCAL) return 'ORTOO_FORMS_API is not a local test address (http://127.0.0.1 or http://localhost): no forms checks.';
    if (release) return 'ORTOO_FORMS_API is set: a release build never uses a test address, so it makes no forms checks.';
    return '';
  }
  if (!INSTALLED) return `This copy of ${APP_NAME} runs from a folder, not from the installer: it is not offered newer forms.`;
  if (!VERSION_RE.test(ABOUT.version)) return `This is a test build (${ABOUT.version}): it is not offered newer forms.`;
  return '';
}
const formsOrtooVersion = () => (/^\d+\.\d+\.\d+/.exec(ABOUT.version) || ['0.0.0'])[0];
const notUnderstood = (why) => Object.assign(new Error(why), { notUnderstood: true });
// An approved list (approved.json) as Ortoo understands it: { set, date, commit, minOrtoo, files,
// forms }; else it throws notUnderstood(why). minOrtoo is checked by the caller.
function readApproved(j) {
  const str = (v, max) => typeof v === 'string' && v.length > 0 && v.length <= max;
  if (!j || typeof j !== 'object' || Array.isArray(j)) throw notUnderstood('not a JSON object');
  if (j.format !== 1) throw notUnderstood(`format ${JSON.stringify(j.format)}, not 1`);
  if (!Number.isInteger(j.set) || j.set < 1) throw notUnderstood('"set" is not a whole number');
  if (j.repo !== FORMS_REPO) throw notUnderstood(`"repo" is not ${FORMS_REPO}`);
  if (typeof j.commit !== 'string' || !/^[0-9a-f]{40}$/.test(j.commit)) throw notUnderstood('"commit" is not 40 hex digits');
  if (typeof j.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(j.date)) throw notUnderstood('"date" is not YYYY-MM-DD');
  if (typeof j.minOrtoo !== 'string' || !VERSION_RE.test(j.minOrtoo)) throw notUnderstood('"minOrtoo" is not X.Y.Z');
  if (!Array.isArray(j.files) || !j.files.length || j.files.length > FORMS_FILES_MAX) throw notUnderstood(`"files" is not a list of 1 to ${FORMS_FILES_MAX}`);
  const names = new Set(); const froms = new Set(); let all = 0;
  const files = j.files.map((f) => {
    if (!f || typeof f !== 'object') throw notUnderstood('a file is not an object');
    if (typeof f.file !== 'string' || !FORM_FILE_RE.test(f.file) || WIN_RESERVED_RE.test(f.file)) throw notUnderstood(`file name ${JSON.stringify(f.file)}`);
    if (f.from !== undefined && (typeof f.from !== 'string' || !FORM_FROM_RE.test(f.from) || WIN_RESERVED_RE.test(f.from))) throw notUnderstood(`"from" ${JSON.stringify(f.from)}`);
    const from = f.from || f.file;
    if (names.has(f.file.toLowerCase()) || froms.has(from.toLowerCase())) throw notUnderstood(`${f.file} named twice`);
    names.add(f.file.toLowerCase()); froms.add(from.toLowerCase());
    if (!Number.isInteger(f.bytes) || f.bytes < 1 || f.bytes > FORMS_FILE_MAX) throw notUnderstood(`${f.file}: "bytes" is not 1 to ${FORMS_FILE_MAX}`);
    if (typeof f.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(f.sha256)) throw notUnderstood(`${f.file}: "sha256" is not 64 hex digits`);
    all += f.bytes;
    return { file: f.file, from, bytes: f.bytes, sha256: f.sha256 };
  });
  if (all > FORMS_ALL_MAX) throw notUnderstood(`the files are over ${FORMS_ALL_MAX} bytes in all`);
  if (!Array.isArray(j.forms) || !j.forms.length) throw notUnderstood('"forms" is not a list');
  const seen = new Set();
  const forms = j.forms.map((f) => {
    if (!f || typeof f !== 'object' || !str(f.form, 200) || !str(f.name, 60)) throw notUnderstood('a form without "form" or "name"');
    if (typeof f.file !== 'string' || !/\.html$/.test(f.file) || !names.has(f.file.toLowerCase()) || !files.some((x) => x.file === f.file)) throw notUnderstood(`"${f.name}": ${JSON.stringify(f.file)} is not a listed .html file`);
    if (seen.has(f.form)) throw notUnderstood(`"${f.form}" twice`);
    seen.add(f.form);
    const e = { form: f.form, name: f.name, file: f.file };
    for (const k of ['version', 'token', 'updated', 'formVersion']) {
      if (f[k] === undefined) continue;
      if (!str(f[k], 60)) throw notUnderstood(`"${f.name}": "${k}"`);
      e[k] = f[k];
    }
    return e;
  });
  return { set: j.set, date: j.date, commit: j.commit, minOrtoo: j.minOrtoo, files, forms };
}
// The set of the built-in forms (app forms\approved.json), 0 if it has none.
function builtinFormsSet() {
  try { return readApproved(JSON.parse(fs.readFileSync(path.join(__dirname, 'forms', 'approved.json'), 'utf8').replace(/^\uFEFF/, ''))).set; } catch { return 0; }
}
// forms-k6oli, if it is used now: { dir, list }.
const activeFormsSet = () => (formsSet && formsSet.list.set > builtinFormsSet() ? formsSet : null);
const formsSetInUse = () => Math.max(builtinFormsSet(), activeFormsSet() ? formsSet.list.set : 0);
const sha256Hex = (b) => crypto.createHash('sha256').update(b).digest('hex');
// A set folder whose every file matches its approved.json: { dir, list }; else null (why: debug).
function checkSetDir(dir) {
  let list;
  try {
    const text = fs.readFileSync(path.join(dir, 'approved.json'), 'utf8');
    if (text.length > FORMS_LIST_MAX) throw notUnderstood('approved.json is over 64 kB');
    list = readApproved(JSON.parse(text.replace(/^\uFEFF/, '')));
  } catch (err) {
    if (err.code === 'ENOENT' && !fs.existsSync(dir)) return null;
    debug(`forms update: forms-k6oli not used: approved.json: ${err.message}`);
    return null;
  }
  if (versionCmp(list.minOrtoo, formsOrtooVersion()) > 0) { debug(`forms update: forms-k6oli not used: it needs ${APP_NAME} ${list.minOrtoo}`); return null; }
  for (const f of list.files) {
    let b = null;
    try { b = fs.readFileSync(path.join(dir, f.file)); } catch { /* below */ }
    if (!b || b.length !== f.bytes || sha256Hex(b) !== f.sha256) { debug(`forms update: forms-k6oli not used: ${f.file} does not match its approved.json`); return null; }
  }
  return { dir, list };
}
// At startup: a half-finished install undone, forms-k6oli checked.
function formsSetStartup() {
  const part = `${FORMS_SET_DIR}.partial`; const old = `${FORMS_SET_DIR}.old`;
  try {
    if (fs.existsSync(part)) { fs.rmSync(part, RM_RETRY); debug('forms update: removed forms-k6oli.partial (an install that did not finish)'); }
    if (!fs.existsSync(FORMS_SET_DIR) && fs.existsSync(old)) { fsRetry(() => fs.renameSync(old, FORMS_SET_DIR)); debug('forms update: forms-k6oli.old put back (an install stopped between its renames)'); }
    else if (fs.existsSync(old)) fs.rmSync(old, RM_RETRY);
  } catch (err) { debug(`forms update: tidying ${FORMS_SET_DIR}: ${err.code || err.message}`); }
  formsSet = checkSetDir(FORMS_SET_DIR);
  if (formsSet) {
    const b = builtinFormsSet();
    debug(formsSet.list.set > b ? `forms update: forms-k6oli: set ${formsSet.list.set} in use`
      : `forms update: forms-k6oli has set ${formsSet.list.set}; the built-in forms are set ${b}: it is not used`);
  }
}
// The forms now listed in the Forms menu that come with Ortoo or a set (not those by hand).
function listedSetForms() {
  const set = activeFormsSet();
  if (set) return set.list.forms;
  try { return JSON.parse(fs.readFileSync(path.join(__dirname, 'forms', 'forms.json'), 'utf8').replace(/^\uFEFF/, '')).forms || []; } catch { return []; }
}
function formsOfferState(list, extra = {}) {
  const now = listedSetForms();
  return {
    set: list.set, date: list.date,
    newForms: list.forms.filter((f) => !now.some((x) => x.form === f.form)).map((f) => f.name),
    gone: now.filter((x) => !list.forms.some((f) => f.form === x.form)).map((x) => x.name),
    phase: 'offered', error: null, block: '', ...extra,
  };
}
// While Install is blocked, its block is looked at again every FORMS_BLOCK_RECHECK_MS: a hold
// (a link's 60 s, an update or Stop that failed) can end with no setState of its own.
const FORMS_BLOCK_RECHECK_MS = envMs('ORTOO_FORMS_BLOCK_RECHECK_MS', 3000);
let formsBlockTimer = null;
function formsBlockRecheck() {
  if (formsBlockTimer) return;
  formsBlockTimer = setTimeout(() => {
    formsBlockTimer = null;
    if (state.formsUpdate && state.formsUpdate.block !== formsInstallBlock()) setState({});
    else if (state.formsUpdate && state.formsUpdate.block) formsBlockRecheck();
  }, FORMS_BLOCK_RECHECK_MS);
  formsBlockTimer.unref();
}
// Why Install can't run now ('' if it can).
function formsInstallBlock() {
  if (formsJob) return 'The newer forms are installing already.';
  if (updateJob || installPrep) return `An update is starting: ${APP_NAME} stops in a moment.`;
  return linkWorkBlock();
}
const formsFail = (why) => Object.assign(new Error(why), { why });
// A file system step tried again for a moment while Windows holds a file just written (a virus
// scan, the search indexer): EPERM, EACCES, EBUSY.
function fsRetry(step) {
  for (let i = 0; ; i++) {
    try { return step(); } catch (err) {
      if (i >= 5 || !['EPERM', 'EACCES', 'EBUSY'].includes(err.code)) throw err; // at most 0.5 s
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
    }
  }
}
const RM_RETRY = { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }; // 0.6 s at most
// A body read up to max bytes (more: null); each piece calls onPiece.
async function readCapped(res, max, onPiece = () => {}) {
  const parts = []; let n = 0;
  if (!res.body) return Buffer.alloc(0);
  for await (const c of res.body) {
    onPiece();
    n += c.length;
    if (n > max) return null;
    parts.push(Buffer.from(c));
  }
  return Buffer.concat(parts);
}
// GET url (raw, the update check's headers): { status, body (null: over max) }. FORMS_TIMEOUT_MS
// is the wait for the answer and then for each piece of its body: a large file on a slow link
// still comes in, a stalled one does not hang the install.
async function formsGet(url, max, what) {
  debug(`forms update: GET ${url}`);
  const ctl = new AbortController();
  let timer = null;
  const arm = () => { clearTimeout(timer); timer = setTimeout(() => ctl.abort(Object.assign(new Error('no data'), { name: 'TimeoutError' })), FORMS_TIMEOUT_MS); timer.unref(); };
  const timedOut = (err) => err.name === 'TimeoutError' || (ctl.signal.aborted && ctl.signal.reason && ctl.signal.reason.name === 'TimeoutError');
  arm();
  try {
    let res;
    try {
      res = await fetch(url, { headers: FORMS_HEADERS, signal: ctl.signal });
    } catch (err) {
      debug(`forms update: ${err.name}: ${err.message}${err.cause ? ` (${err.cause.code || err.cause.message})` : ''}`);
      throw formsFail(timedOut(err) ? `GitHub did not answer within ${secondsText(FORMS_TIMEOUT_MS)}.` : 'Could not reach GitHub (no internet?).');
    }
    let body;
    try { arm(); body = await readCapped(res, res.ok ? max : 4096, arm); } catch (err) {
      debug(`forms update: ${what}: ${err.name}: ${err.message}${err.cause ? ` (${err.cause.code || err.cause.message})` : ''}`);
      throw formsFail(timedOut(err) ? `GitHub did not answer within ${secondsText(FORMS_TIMEOUT_MS)}.` : `The download of ${what} stopped.`);
    }
    debug(`forms update: HTTP ${res.status}, ${body ? `${body.length} bytes` : `over ${res.ok ? max : 4096} bytes`}`);
    return { status: res.status, body };
  } finally { clearTimeout(timer); }
}
// The check (by 'startup', 'daily' or 'hand'), or the one running: resolves to state.formsUpdate.
function checkForms(by) {
  if (formsWhy()) return Promise.resolve(state.formsUpdate);
  if (formsJob) return Promise.resolve(state.formsUpdate);
  if (formsRun) return formsRun;
  formsRun = (async () => {
    try {
      const { status, body } = await formsGet(FORMS_LIST_URL, FORMS_LIST_MAX, 'approved.json');
      if (status !== 200) throw formsFail(`GitHub answered HTTP ${status} (${by} check).`);
      if (!body) throw notUnderstood('over 64 kB');
      let j;
      try { j = JSON.parse(body.toString('utf8').replace(/^\uFEFF/, '')); } catch { throw notUnderstood('not JSON'); }
      const list = readApproved(j);
      if (versionCmp(list.minOrtoo, formsOrtooVersion()) > 0) throw notUnderstood(`set ${list.set} needs ${APP_NAME} ${list.minOrtoo} (this is ${formsOrtooVersion()})`);
      const inUse = formsSetInUse();
      debug(`forms update: set ${list.set} (in use ${inUse})`);
      if (formsJob) return state.formsUpdate; // an install began meanwhile: its state stays
      if (list.set > inUse) {
        formsOffer = { list, text: body.toString('utf8') };
        const keep = state.formsUpdate && state.formsUpdate.set === list.set && state.formsUpdate.phase === 'failed' ? { phase: 'failed', error: state.formsUpdate.error } : {};
        setState({ formsUpdate: formsOfferState(list, keep) });
      } else if (state.formsUpdate || formsOffer) { formsOffer = null; setState({ formsUpdate: null }); }
    } catch (err) {
      debug(`forms update: ${err.notUnderstood ? 'not understood: ' : ''}${err.message}`);
    } finally { formsRun = null; armDailyFormsCheck(); }
    return state.formsUpdate;
  })();
  return formsRun;
}
function armDailyFormsCheck() {
  if (formsWhy()) return;
  clearTimeout(formsDailyTimer);
  formsDailyTimer = setTimeout(() => {
    if (settings.checkUpdates === false) { debug('forms update: no daily check (Check for updates when Ortoo starts is off)'); armDailyFormsCheck(); return; }
    checkForms('daily');
  }, UPDATE_EVERY_MS);
  formsDailyTimer.unref();
}
function scheduleStartupFormsCheck() {
  const why = formsWhy();
  if (why) { debug(`forms update: no checks: ${why}`); return; }
  setTimeout(() => {
    if (settings.checkUpdates === false) { debug('forms update: no startup check (Check for updates when Ortoo starts is off)'); armDailyFormsCheck(); return; }
    checkForms('startup');
  }, UPDATE_START_MS).unref();
}
// The forms in <data>\forms that a set's forms are hidden behind: their names.
function handCopiesOf(list) {
  const dir = FORMS_SOURCES()[0];
  if (!dir.hand) return [];
  let reg = null;
  try { reg = JSON.parse(fs.readFileSync(path.join(dir.dir, 'forms.json'), 'utf8').replace(/^\uFEFF/, '')); } catch { return []; }
  const own = (reg && Array.isArray(reg.forms) ? reg.forms : []).filter((f) => f && typeof f.file === 'string' && fs.existsSync(path.join(dir.dir, path.basename(f.file))));
  return list.forms.filter((f) => own.some((o) => o.form === f.form)).map((f) => f.name);
}
// Installs the offered set; resolves to the toast's text, or throws formsFail (the failed text).
async function installForms() {
  const { list, text } = formsOffer;
  formsJob = { set: list.set };
  setState({ formsUpdate: { ...state.formsUpdate, phase: 'installing', error: null } });
  const part = `${FORMS_SET_DIR}.partial`;
  const old = `${FORMS_SET_DIR}.old`;
  const writeFail = (dir, err) => formsFail(`Could not write ${dir} (${err.code || err.message}).`);
  try {
    try { fs.rmSync(part, RM_RETRY); fs.mkdirSync(part, { recursive: true }); } catch (err) { throw writeFail(part, err); }
    for (const f of list.files) {
      const url = `${FORMS_API}/repos/${FORMS_REPO}/contents/${encodeURIComponent(f.from)}?ref=${list.commit}`;
      const { status, body } = await formsGet(url, f.bytes, f.file);
      if (status !== 200) throw formsFail(`GitHub answered with an error (HTTP ${status}) for ${f.file}.`);
      const ok = !!body && body.length === f.bytes && sha256Hex(body) === f.sha256;
      debug(`forms update: ${f.file} ${body ? body.length : `over ${f.bytes}`} sha256 ${ok ? 'ok' : 'MISMATCH'}`);
      if (!ok) throw formsFail(`${f.file} does not match ${APP_NAME}'s list.`);
      try { fs.writeFileSync(path.join(part, f.file), body); } catch (err) { throw writeFail(part, err); }
    }
    try {
      fs.writeFileSync(path.join(part, 'forms.json'), `${JSON.stringify({ comment: `K6OLI's forms, set ${list.set} (${list.date}), installed by ${APP_NAME} from its approved list. See approved.json.`, forms: list.forms }, null, 2)}\n`);
      fs.writeFileSync(path.join(part, 'approved.json'), text);
    } catch (err) { throw writeFail(part, err); }
    // The switch, synchronous: no form request between the renames.
    try {
      fs.rmSync(old, RM_RETRY);
      if (fs.existsSync(FORMS_SET_DIR)) fsRetry(() => fs.renameSync(FORMS_SET_DIR, old));
    } catch (err) { throw writeFail(FORMS_SET_DIR, err); }
    try { fsRetry(() => fs.renameSync(part, FORMS_SET_DIR)); } catch (err) {
      try { if (fs.existsSync(old) && !fs.existsSync(FORMS_SET_DIR)) fsRetry(() => fs.renameSync(old, FORMS_SET_DIR)); } catch { /* startup puts it back */ }
      throw writeFail(FORMS_SET_DIR, err);
    }
    formsSet = { dir: FORMS_SET_DIR, list };
    try { fs.rmSync(old, RM_RETRY); } catch (err) { debug(`forms update: forms-k6oli.old not removed (${err.code || err.message}): removed at the next start`); }
  } catch (err) {
    try { fs.rmSync(part, RM_RETRY); } catch { /* removed at the next start */ }
    formsJob = null;
    const failed = `The newer forms were not installed: ${err.why || `${err.message}.`} The forms you have are unchanged.`;
    debug(`forms update: ${failed}`);
    setState({ formsUpdate: { ...state.formsUpdate, phase: 'failed', error: failed } });
    throw formsFail(failed);
  }
  formsJob = null;
  formsOffer = null;
  debug(`forms update: installed set ${list.set} in ${FORMS_SET_DIR}`);
  setState({ formsUpdate: null });
  const own = handCopiesOf(list);
  const ownText = own.length ? ` Your own ${own.length > 1 ? 'copies' : 'copy'} of ${own.join(', ')} in ${FORMS_SOURCES()[0].dir} ${own.length > 1 ? 'are' : 'is'} still used.` : '';
  return `Forms installed (K6OLI, ${list.date}). A form open now keeps its old version until you open it again.${ownText}`;
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

// ------------------------------------------------ Station Setup from the page --
// Settings > Station Setup... (orange 1): what station.json has, what the modem was started with
// (run.json's station block, written by Start), and Change...: Station Setup with -StopFirst (it
// stops Ortoo and the modem first, then opens), outliving this process (see startStationSetup).
// The script: ORTOO_SETUP_PS1 (tests), else bin\ortoo-setup.ps1 of this copy: <checkout>\bin, or
// {app}\bin beside the installed {app}\app\server.js. ORTOO_SETUP_CMD (tests only): a node script
// run in PowerShell's place with the same arguments.
const STATION_KEYS = ['audioIn', 'audioOut', 'ptt', 'txDelay', 'mode'];
const STATION_DEFAULTS = { txDelay: 0.25, mode: 'narrow' }; // as Start fills them in (Get-OrtooStationValue)
function setupScript() {
  const own = process.env.ORTOO_SETUP_PS1;
  const list = own ? [own] : [path.join(__dirname, 'bin', 'ortoo-setup.ps1'), path.join(__dirname, '..', 'bin', 'ortoo-setup.ps1')];
  return list.find((f) => { try { return fs.statSync(f).isFile(); } catch { return false; } }) || null;
}
function readDataJson(name) {
  try { return JSON.parse(fs.readFileSync(path.join(path.dirname(SETTINGS_PATH), name), 'utf8').replace(/^\uFEFF/, '')); } catch { return null; }
}
// When Change... last started Station Setup (0: never): it stops this Ortoo within seconds, so a
// second one (another tab, a second click) is refused meanwhile.
let stationSetupAt = 0;
const STATION_SETUP_HOLD_MS = envMs('ORTOO_SETUP_HOLD_MS', 60000); // (tests: shorter)
// While Station Setup starts (it stops this Ortoo): the reason, else ''. As stopHeldText, the queue
// calls no one meanwhile and Retry now is refused (0.1.3 item 9).
const stationSetupHeldText = () => (stationSetupAt && Date.now() - stationSetupAt < STATION_SETUP_HOLD_MS ? 'Station Setup is opening already: Ortoo stops in a moment.' : '');
// Settings > Stop Ortoo... (0.1.3 item 8): when it last started Stop (0: never). Stop ends this
// Ortoo within seconds; meanwhile a second Stop, Change..., Install and anything new on the air are
// refused ("Ortoo is stopping.").
let stopAt = 0;
const STOP_HOLD_MS = 60000;
const stopHeldText = () => (stopAt && Date.now() - stopAt < STOP_HOLD_MS ? `${APP_NAME} is stopping.` : '');
// What going on now blocks Change... and Install ('' if nothing): Station Setup already starting, a
// relay delivery in progress (not one only queued), a file going, a call, a link.
function linkWorkBlock() {
  const held = stopHeldText();
  if (held) return held;
  const power = modemPowerBusyText();
  if (power) return power;
  const setup = stationSetupHeldText();
  if (setup) return setup;
  if (relayJob) return `A queued delivery is in progress (${relayLabel(relayJob.item)} to ${relayJob.item.nextHop}): wait for it, or cancel it in Deliveries.`;
  if (state.transfers.length) return `A file is going (${state.transfers.map((t) => t.name).join(', ')}): wait for it, or Stop it.`;
  if (state.session === 'connecting') return `Ortoo is calling ${state.peer}: Cancel call first.`;
  if (state.session === 'connected' || state.session === 'disconnecting') return `Ortoo is linked with ${state.peer}: Disconnect first.`;
  return '';
}
// Why Change... can't run now ('' if it can): linkWorkBlock, an update starting, no Station Setup.
function stationChangeBlock() {
  const busy = linkWorkBlock();
  if (busy) return busy;
  if (updateJob || installPrep) return `An update is starting: ${APP_NAME} stops in a moment.`;
  if (!setupScript()) return 'Station Setup is not part of this copy of Ortoo (no bin\\ortoo-setup.ps1).';
  return '';
}

// ------------------------------------------------------------------ Modem off --
// (modem off, V1) Stop Ortoo's box > "Modem off only" frees the radio for another program (VARA FM)
// while Ortoo stays open; Connect becomes "Turn modem on". Off: the mark (settings.json modemOff),
// state.modemOff, every connection to the modem's command, data and KISS ports closed and no retry
// (connectVara, scheduleReconnect, connectKiss); then bin\ortoo-modem.ps1 -Off, started outside this
// process as Stop is: the same Ctrl+C as Stop, Stop's rule for a modem that ignores it. On: -On, the
// modem started as Start starts it; Ortoo connects only once the script says it runs. The script
// writes its result to <data>\modem-power.json { id, op, code, summary, details } (off: 0 stopped,
// 1 ended by force, 2 not stopped: the modem counts as still on; on: 0 started, else the reason),
// read here until MODEM_POWER_WAIT_MS. ORTOO_MODEM_PS1 / ORTOO_MODEM_CMD (tests): the script, and a
// node script run in PowerShell's place. ORTOO_VARA_EXE_FILE (tests): a file naming the program
// taken for VARA FM.
const MODEM_OFF_TEXT = 'The modem is off. Turn it on first (Turn modem on).';
const MODEM_OFF_QUEUE_TEXT = 'The modem is off: queued deliveries wait.';
const MODEM_OFF_START_TEXT = `The modem is off: ${APP_NAME} does not connect to it. To turn it on: Turn modem on.`;
const modemOffText = () => (state.modemOff ? MODEM_OFF_TEXT : '');
// (review F2) The script keeps inside these: Start's mutex 10 s at most (-MutexWait); off: then 5 s
// for the Ctrl+C and 3 s after a force; on: no modem started after 35 s (-StartBy), then up to 20 s
// for it to listen and 1.5 s more. So no result comes after the wait is over.
const MODEM_POWER_WAIT_MS = {
  off: Number(process.env.ORTOO_MODEM_POWER_WAIT_MS) || 30000,
  on: Number(process.env.ORTOO_MODEM_POWER_WAIT_MS) || 60000,
};
const VARA_EXE = 'VARAFM.exe';
function modemScript() {
  const own = process.env.ORTOO_MODEM_PS1;
  const list = own ? [own] : [path.join(__dirname, 'bin', 'ortoo-modem.ps1'), path.join(__dirname, '..', 'bin', 'ortoo-modem.ps1')];
  return list.find((f) => { try { return fs.statSync(f).isFile(); } catch { return false; } }) || null;
}
const modemPowerFile = () => path.join(path.dirname(path.resolve(SETTINGS_PATH)), 'modem-power.json');
function varaExe() {
  const f = process.env.ORTOO_VARA_EXE_FILE;
  if (!f) return VARA_EXE;
  try { return fs.readFileSync(f, 'utf8').trim() || VARA_EXE; } catch { return VARA_EXE; }
}
// Whether VARA FM runs (tasklist; false when that can't be told).
function varaRunning() {
  const exe = varaExe();
  return new Promise((resolve) => {
    execFile('tasklist', ['/FI', `IMAGENAME eq ${exe}`, '/NH', '/FO', 'CSV'], { windowsHide: true, timeout: 5000 }, (err, stdout) => {
      resolve(!err && String(stdout).toLowerCase().includes(`"${exe.toLowerCase()}"`));
    });
  });
}
// The modem turning off or starting ('' if neither): Stop, Change..., Install and a second request wait.
function modemPowerBusyText() {
  const m = state.modemOff;
  if (m && m.phase === 'stopping') return 'The modem is turning off: wait a moment.';
  if (m && m.phase === 'starting') return 'The modem is starting: wait a moment.';
  return '';
}
// Returns '' when saved, else why not (the settings in memory are then put back as they were).
function setModemMark(off) {
  const was = settings;
  settings = { ...settings, modemOff: off };
  try { saveSettings(settings); } catch (err) {
    debug(`modem off: the mark not saved: ${err.message}`);
    settings = was;
    return err.message;
  }
  broadcast('settings', settings);
  return '';
}
// Why the modem can't be turned off (on: false) or on now ('' if it can).
function modemPowerBlock(on) {
  const m = state.modemOff;
  if (m && m.phase === 'stopping') return 'The modem is turning off already.';
  if (m && m.phase === 'starting') return 'The modem is starting already.';
  if (on && !m) return 'The modem is on already.';
  if (!on && m) return 'The modem is off already.';
  const held = stopHeldText();
  if (held) return held;
  if (updateJob || installPrep) return `An update is starting: ${APP_NAME} stops in a moment.`;
  const setup = stationSetupHeldText();
  if (setup) return setup;
  if (!on) {
    if (state.ping) return `${APP_NAME} is pinging ${state.ping.target}: wait for the ping to end.`;
    if (levelTest || state.levelTest) return 'A level test is running: wait for it to end.';
    const busy = linkWorkBlock();
    if (busy) return busy;
  }
  if (runJsonUnreadable()) {
    return on ? `run.json could not be read, so the modem could not be started: stop ${APP_NAME} and start it again with Start ${APP_NAME}.`
      : 'run.json could not be read, so the modem could not be found: it may still be running. Press Ctrl+C in the modem window.';
  }
  if (!startedByStart()) return `This ${APP_NAME} was not started with Start ${APP_NAME}: ${on ? 'start' : 'stop'} its modem in the modem's own window.`;
  if (!modemScript()) return `Modem off is not part of this copy of ${APP_NAME} (no bin\\ortoo-modem.ps1).`;
  return '';
}
let modemPowerRun = null; // { id, op, at, poll } while the script runs
// POST /api/modem: { status, body }.
async function modemPowerRequest({ on, force, anyway }) {
  // (review F5) An Ortoo run by hand (no run.json entry) with the mark set: there is no script to run
  // (its modem is started by hand), so Turn modem on only clears the mark and connects. Not with
  // run.json unreadable (0.1.9, review N2): refused below with why.
  if (on && state.modemOff && state.modemOff.phase === 'off' && !startedByStart() && !runJsonUnreadable()) {
    const e = setModemMark(false);
    if (e) return { status: 500, body: { error: `settings.json could not be saved (${e}): the modem stays off.` } };
    setState({ modemOff: null });
    addLog('sys', `Modem on: ${APP_NAME} connects to it now.`);
    connectVara();
    return { status: 200, body: { ok: true } };
  }
  const why = modemPowerBlock(on);
  if (why) return { status: 409, body: { error: why } };
  if (!on) {
    const repeating = repeatingRefusal(force === true, 'Modem off', 'Turning the modem off');
    if (repeating) return { status: 409, body: repeating };
  } else if (anyway !== true && await varaRunning()) {
    return { status: 409, body: { error: `VARA FM is running (${varaExe()}). Turn the modem on anyway? Both could then transmit at once: close VARA FM first if you can.`, varaFm: true } };
  }
  const why2 = modemPowerBlock(on); // again: the questions above took time
  if (why2) return { status: 409, body: { error: why2 } };
  const op = on ? 'on' : 'off';
  const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  try { fs.rmSync(modemPowerFile(), { force: true }); } catch { /* left: its id is not ours */ }
  if (!on) {
    // (review F4) The mark must be saved: a Start would otherwise turn on a modem Ortoo shows as off.
    const e = setModemMark(true);
    if (e) return { status: 500, body: { error: `settings.json could not be saved (${e}): the modem stays on.` } };
    setState({ modemOff: { phase: 'stopping', since: Date.now(), note: '' } });
    connectVara(); // closes the command and data connections; none again while off
    closeKiss();
    addLog('sys', 'Modem off: turning the modem off.');
  } else {
    setState({ modemOff: { ...state.modemOff, phase: 'starting', note: '' } });
    addLog('sys', 'Turn modem on: starting the modem.');
  }
  const run = { id, op, at: Date.now(), poll: null };
  modemPowerRun = run;
  let failed;
  try { failed = await launchOutside(modemScript(), [on ? '-On' : '-Off', '-Id', id], process.env.ORTOO_MODEM_CMD, 'modem'); } catch (err) { failed = err.message; }
  if (failed) {
    modemPowerDone(run, { code: on ? 1 : 2, summary: `bin\\ortoo-modem.ps1 did not start: ${failed}.`, details: [] });
    return { status: 500, body: { error: `bin\\ortoo-modem.ps1 did not start: ${failed}` } };
  }
  run.poll = setInterval(() => {
    if (modemPowerRun !== run) { clearInterval(run.poll); return; }
    let r = null;
    try { r = JSON.parse(fs.readFileSync(modemPowerFile(), 'utf8').replace(/^\uFEFF/, '')); } catch { r = null; }
    if (r && r.id === id) { modemPowerDone(run, r); return; }
    if (Date.now() - run.at >= MODEM_POWER_WAIT_MS[op]) modemPowerDone(run, null);
  }, 250);
  return { status: 202, body: { ok: true } };
}
// The script's result (r), or none in time (null).
function modemPowerDone(run, r) {
  if (modemPowerRun !== run) return;
  modemPowerRun = null;
  clearInterval(run.poll);
  const code = r ? Number(r.code) : null;
  const summary = r ? String(r.summary || '').trim() : '';
  const details = r && Array.isArray(r.details) ? r.details.map(String) : [];
  debug(`modem ${run.op}: ${r ? `exit ${code}: ${summary}${details.length ? ` | ${details.join(' | ')}` : ''}` : 'no result in time'}`);
  if (run.op === 'off') {
    if (code === 0 || code === 1) {
      // Ended by force (exit 1: its WARNING line), or ended with an error after its Ctrl+C (exit 0, as
      // Stop: the summary says to check the radio): either may have left PTT keyed.
      const warning = code === 1 ? (details.find((l) => /^WARNING:/.test(l)) || summary)
        : (/Check the radio is NOT transmitting/.test(summary) ? summary : '');
      setState({ modemOff: { phase: 'off', since: Date.now(), note: warning } });
      addLog('sys', `Modem off: the radio is free for another program. ${APP_NAME} does not connect to the modem until you turn it on.`);
      if (warning) addLog('sys', warning, { tone: 'warn' });
      rxHandOver('off').catch((err) => debug(`recording level at Modem off: ${err.message}`)); // (recording level, review R1) once the modem is off
      return;
    }
    // Not stopped (Stop's "press Ctrl+C in the modem window"), or no answer: the modem counts as still on.
    // That sentence from a detail line (not its pid / run.json part), unless the summary has it.
    const press = /Press Ctrl\+C in the modem window/.test(summary) ? ''
      : details.map((l) => (/Press Ctrl\+C in the modem window[^.]*\./.exec(l) || [''])[0]).find(Boolean) || '';
    if (!r) {
      // (review F2) No answer: the script may still be stopping the modem, and VARA FM may come next:
      // stay off (no connection), the mark kept; Turn modem on finds a modem still running ("on").
      const note = `Modem off did not report back within ${secondsText(MODEM_POWER_WAIT_MS.off)}: the modem may still be running (look at its window). Turn modem on connects to it again.`;
      setState({ modemOff: { phase: 'off', since: Date.now(), note } });
      addLog('sys', note, { tone: 'warn' });
      rxHandOver('off').catch((err) => debug(`recording level at Modem off: ${err.message}`)); // it stays off: VARA FM may come next
      return;
    }
    const text = `Modem off failed: ${[summary, press].filter(Boolean).join(' ')} The modem is still on.`;
    setModemMark(false);
    setState({ modemOff: null });
    addLog('sys', text, { tone: 'warn' });
    connectVara();
    return;
  }
  if (code === 0) {
    setModemMark(false);
    setState({ modemOff: null });
    addLog('sys', `Modem on: ${APP_NAME} connects to it now.`);
    connectVara();
    rxTakeBack('Turn modem on').catch((err) => debug(`recording level at Turn modem on: ${err.message}`));
    return;
  }
  const note = r ? (summary || 'the modem did not start.') : `Turn modem on did not report back within ${secondsText(MODEM_POWER_WAIT_MS.on)}: the modem stays off. If its window opened, it says why.`;
  setState({ modemOff: { phase: 'off', since: state.modemOff ? state.modemOff.since : Date.now(), note } });
  addLog('sys', r ? `Modem not turned on: ${note}` : note, { tone: 'warn' });
}

// ------------------------------------------------------------ Recording level --
// (0.1.9, C:\temp\rxlevel-proposal.txt) One radio interface shared with another program (VARA FM):
// only the Windows RECORDING level of station.json's recording device (run.json's station block
// while its modem runs, else station.json's audioIn) differs between them. bin\ortoo-rxlevel.ps1
// reads or sets it (Core Audio; capture devices only: never a playback device, never another
// microphone). Ortoo learns, per device (the key: its name without Windows' "N- " prefix):
//   its own level when it hands the radio over (Modem off, Stop Ortoo from the page) and when the
//   Audio Level Check closes; never, at Modem off or Stop, a level within 1 of the other program's
//   (that is the other program's level left in place: after Keep, or a question still open); in
//   the Audio Level Check only a change made while it was open may do that;
//   the other program's level when it takes the radio back (Turn modem on, Start), only after a
//   hand-over (settings.json rxLevel.armed, kept over a restart) with the device unchanged (same
//   name and Windows id: a changed USB port gives a new device with Windows' default level), and
//   only when the level found is not its own. "VARA FM" in the texts once VARAFM.exe was seen
//   running between the hand-over and the take-back, else "the other program".
// Then a question in the page (state.rxLevel), or done without asking (rxLevel.autoOff /
// autoOn, "Do this every time without asking"); Stop's box asks with its own checkbox (rxOther).
// Only for an Ortoo Start started (as Modem off and Stop), with rxLevel.enabled not false. No
// question, no script, while nothing is learned. ORTOO_RXLEVEL_PS1 (tests): the script (a missing
// file: none, the feature off); ORTOO_RXLEVEL_FILE (tests): a JSON file standing for the devices
// (-DevicesFile: Core Audio is never used); ORTOO_RXLEVEL_VARA_POLL_MS: how often VARAFM.exe is
// looked for while the modem is off.
const RX_TIMEOUT_MS = 15000;
const RX_STOP_WAIT_MS = 2 * RX_TIMEOUT_MS + 5000; // (review R7) Stop waits at most this long (a read and a set) before it stops Ortoo
const RX_VARA_POLL_MS = Number(process.env.ORTOO_RXLEVEL_VARA_POLL_MS) || 15000;
function rxScript() {
  const own = process.env.ORTOO_RXLEVEL_PS1;
  const list = own ? [own] : [path.join(__dirname, 'bin', 'ortoo-rxlevel.ps1'), path.join(__dirname, '..', 'bin', 'ortoo-rxlevel.ps1')];
  return list.find((f) => { try { return fs.statSync(f).isFile(); } catch { return false; } }) || null;
}
// A device's key: its name without Windows' "N- " prefix (a re-plug adds one), as Start's
// Find-OrtooRenamedDevice compares names.
const rxKey = (name) => String(name || '').replace(/(^|\()\d+- /g, '$1');
function rxDeviceName() {
  const st = runningStation() || readDataJson('station.json') || {};
  return typeof st.audioIn === 'string' ? st.audioIn.trim() : '';
}
const rxSettings = () => (settings.rxLevel && typeof settings.rxLevel === 'object' && !Array.isArray(settings.rxLevel) ? settings.rxLevel : {});
const rxNum = (v) => (Number.isInteger(v) && v >= 0 && v <= 100 ? v : null);
const rxNear = (a, b) => a !== null && b !== null && Math.abs(a - b) <= 1;
function rxDev(rx, name) {
  const all = rx.devices && typeof rx.devices === 'object' ? rx.devices : {};
  const d = all[rxKey(name)];
  return d && typeof d === 'object' ? d : {};
}
const rxOtherName = (d) => (d.otherVara === true ? 'VARA FM' : 'the other program');
// The device's name when the feature may run now, else ''.
function rxActive() {
  if (rxSettings().enabled === false) return '';
  if (!startedByStart() || !rxScript()) return '';
  return rxDeviceName();
}
function rxSave(next) {
  const was = settings;
  settings = { ...settings, rxLevel: next };
  try { saveSettings(settings); } catch (err) {
    debug(`recording level: settings.json not saved: ${err.message}`);
    settings = was;
    return err.message;
  }
  broadcast('settings', settings);
  return '';
}
// One script run at a time: [] reads, ['-Set', n] (and '-Unmute') sets. { ok, name, id, level,
// muted, was, wasMuted } or { ok: false, error }.
let rxChain = Promise.resolve();
function rxRun(extra) {
  const p = rxChain.then(() => rxRunNow(extra));
  rxChain = p.catch(() => {});
  return p;
}
function rxRunNow(extra) {
  return new Promise((resolve) => {
    const ps1 = rxScript();
    const name = rxDeviceName();
    if (!ps1 || !name) { resolve({ ok: false, error: 'no recording device in Station Setup' }); return; }
    const file = process.env.ORTOO_RXLEVEL_FILE;
    const psExe = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const args = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', ps1, '-Name', name, ...extra, ...(file ? ['-DevicesFile', file] : [])];
    execFile(psExe, args, { windowsHide: true, timeout: RX_TIMEOUT_MS, encoding: 'utf8' }, (err, stdout) => {
      const line = String(stdout || '').trim().split(/\r?\n/).pop() || '';
      let r = null;
      try { r = JSON.parse(line); } catch { r = null; }
      if (!r || typeof r.ok !== 'boolean') r = { ok: false, error: err ? (err.killed ? `no answer within ${secondsText(RX_TIMEOUT_MS)}` : String(err.message).split('\n')[0]) : 'no answer' };
      if (r.ok && (rxNum(r.level) === null || typeof r.id !== 'string' || typeof r.name !== 'string')) r = { ok: false, error: 'an answer Ortoo does not understand' };
      debug(`recording level: ${extra.length ? extra.join(' ') : 'read'} "${name}": ${r.ok ? `${r.level}${r.muted ? ' (muted)' : ''}${r.was !== undefined ? `, was ${r.was}` : ''}, ${r.name}` : r.error}`);
      resolve(r);
    });
  });
}
const rxWindowsText = (name) => `Set it in Windows: Win+R, mmsys.cpl, Recording, ${name}, Properties, Levels.`;
function rxFail(what, r, name) {
  addLog('sys', `The recording level could not be ${what} (${r.error}). ${rxWindowsText(name)}`, { tone: 'warn' });
}
// Set the level (and unmute); the line says so. The script's answer when Windows has it (+-1: coarse
// USB codecs), else null.
async function rxSetTo(level, forWhat, unmute = false) {
  const name = rxDeviceName();
  const r = await rxRun(['-Set', String(level), ...(unmute ? ['-Unmute'] : [])]);
  if (!r.ok) { rxFail('set', r, name); return null; }
  if (!rxNear(r.level, level)) {
    addLog('sys', `The recording level could not be set to ${level}: Windows shows ${r.level}. ${rxWindowsText(r.name)}`, { tone: 'warn' });
    return null;
  }
  addLog('sys', `Recording level set to ${r.level} ${forWhat} (it was ${r.was})${unmute && r.wasMuted ? '; unmuted' : ''}.`);
  return r;
}
// The question (state.rxLevel): { id, dir: 'off' (for the other program) | 'on' (for Ortoo),
// device, level (found), target, muted, text, hint, setLabel, keepLabel }.
function rxAsk(q) {
  let text; let setLabel; let keepLabel; let hint = '';
  if (q.dir === 'off') {
    text = `${APP_NAME} noted the recording level of ${q.device}: ${q.level}. Set it to ${q.target} for ${q.other} (its level last time)?`;
    setLabel = `Set to ${q.target}`;
    keepLabel = `Keep ${q.level}`;
  } else if (q.muted) {
    text = rxNear(q.level, q.target) ? `The recording device is muted (level ${q.level}). Unmute it for ${APP_NAME}?`
      : `The recording device is muted (level ${q.level}). Unmute it and set it back to ${q.target} for ${APP_NAME}?`;
    hint = `${q.device}. ${q.target} is the level ${APP_NAME} had when you last used it.`;
    setLabel = rxNear(q.level, q.target) ? 'Unmute' : `Unmute and set to ${q.target}`;
    keepLabel = 'Keep';
  } else {
    text = `The recording level is ${q.level}. Set it back to ${q.target} for ${APP_NAME}?`;
    hint = `${q.device}. ${q.target} is the level ${APP_NAME} had when you last used it.`;
    setLabel = `Set to ${q.target}`;
    keepLabel = `Keep ${q.level}`;
  }
  setState({ rxLevel: { id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, ...q, text, hint, setLabel, keepLabel } });
}
// Ortoo hands the radio over: how 'off' (Modem off: a question, or autoOff) or 'stop' (Stop from
// the page: setOther, the box's checkbox; the still running box's Stop: autoOff).
let rxHandOvers = 0; // (review R6) an Audio Level Check opened before a hand-over learns nothing when it closes
async function rxHandOver(how, setOther) {
  const name = rxActive();
  if (!name) return null;
  rxHandOvers++;
  if (state.rxLevel) setState({ rxLevel: null }); // (review R3) a question about the other direction is over, read or not
  const r = await rxRun([]);
  if (!r.ok) { rxFail('read', r, name); return null; }
  const rx = rxSettings();
  const d = { ...rxDev(rx, r.name) };
  const other = rxNum(d.other);
  if (!rxNear(r.level, other)) d.ortoo = r.level; // never the other program's level (left in place)
  // (review R4) VARA FM seen since the last hand-over of this device (Modem off, then Stop) still counts.
  const prev = rx.armed && typeof rx.armed === 'object' ? rx.armed : null;
  const vara = !!(prev && prev.vara === true && prev.id === r.id && prev.name === r.name);
  rxSave({ ...rx, devices: { ...(rx.devices || {}), [rxKey(r.name)]: d }, armed: { name: r.name, id: r.id, vara, at: Date.now() } });
  if (other === null) {
    addLog('sys', `Recording level ${r.level} noted for ${APP_NAME} (${r.name}). ${APP_NAME} learns the other program's level when it takes the radio back: Turn modem on, or Start ${APP_NAME}.`);
    return null;
  }
  if (rxNear(r.level, other)) return null; // the other program's level already
  const auto = how === 'stop' && typeof setOther === 'boolean' ? setOther : rx.autoOff === true;
  if (auto) return rxSetTo(other, `for ${rxOtherName(d)}`);
  if (how === 'stop') return null;
  rxAsk({ dir: 'off', device: r.name, level: r.level, target: other, muted: false, other: rxOtherName(d) });
  return null;
}
// (review R2) Stop did not start after the level was set for the other program: Ortoo keeps the radio,
// so its level back, and no hand-over.
async function rxStopFailed(set) {
  const rx = rxSettings();
  if (rx.armed) { const next = { ...rx }; delete next.armed; rxSave(next); }
  if (set && rxNum(set.was) !== null) await rxSetTo(set.was, `back for ${APP_NAME} (Stop did not start)`);
}
// Ortoo takes the radio back: Turn modem on (the modem started) or Start.
async function rxTakeBack(how) {
  const name = rxActive();
  if (!name) return;
  const rx0 = rxSettings();
  if (state.rxLevel) setState({ rxLevel: null }); // (review R3) a question about the other direction is over, read or not
  if (rxNum(rxDev(rx0, name).ortoo) === null && !rx0.armed) return; // nothing learned: no script
  const r = await rxRun([]);
  if (!r.ok) { rxFail('read', r, name); return; }
  // (review R5) VARA FM looked for first: settings.json is read again after that wait, just before it is saved.
  const armed0 = rxSettings().armed;
  const varaSeen = !!(armed0 && (armed0.vara === true || await varaRunning()));
  const rx = rxSettings();
  const d = { ...rxDev(rx, r.name) };
  const ortoo = rxNum(d.ortoo);
  const armed = rx.armed && typeof rx.armed === 'object' ? rx.armed : null;
  const learn = ortoo !== null && armed && armed.id === r.id && armed.name === r.name && !rxNear(r.level, ortoo);
  if (learn) {
    d.other = r.level;
    d.otherVara = varaSeen;
  }
  const next = { ...rx, devices: { ...(rx.devices || {}), [rxKey(r.name)]: d } };
  delete next.armed;
  rxSave(next);
  debug(`recording level: ${how}: ${learn ? `${r.level} learned for ${rxOtherName(d)}` : `nothing learned for the other program (${!armed ? 'no hand-over before' : armed.id !== r.id || armed.name !== r.name ? 'the device changed' : 'the level is Ortoo\'s'})`}`);
  if (ortoo === null) return;
  if (rxNear(r.level, ortoo) && !r.muted) { if (state.rxLevel) setState({ rxLevel: null }); return; }
  if (rx.autoOn === true) {
    if (state.rxLevel) setState({ rxLevel: null });
    await rxSetTo(ortoo, `for ${APP_NAME}`, r.muted);
    return;
  }
  rxAsk({ dir: 'on', device: r.name, level: r.level, target: ortoo, muted: r.muted === true, other: rxOtherName(d) });
}
// While the modem is off after a hand-over: VARAFM.exe seen running is remembered (armed.vara).
let rxVaraLooking = false;
setInterval(async () => {
  const armed = rxSettings().armed;
  if (rxVaraLooking || !armed || armed.vara === true || !state.modemOff || state.modemOff.phase !== 'off') return;
  rxVaraLooking = true;
  try {
    if (await varaRunning()) {
      const rx = rxSettings();
      if (rx.armed && rx.armed.id === armed.id) { rxSave({ ...rx, armed: { ...rx.armed, vara: true } }); debug('recording level: VARA FM seen running while the modem is off'); }
    }
  } finally { rxVaraLooking = false; }
}, RX_VARA_POLL_MS).unref();
// At Start: once run.json names this Ortoo (Start writes it after starting Ortoo), unless the modem is off.
function rxAtStart() {
  let tries = 0;
  const t = setInterval(() => {
    tries++;
    if (state.modemOff || tries > 30) { clearInterval(t); return; }
    if (!startedByStart()) return;
    clearInterval(t);
    rxTakeBack('Start').catch((err) => debug(`recording level at Start: ${err.message}`));
  }, 2000);
  t.unref();
}
// The Audio Level Check, open per tab: the level read when it opened (a promise).
const rxLvOpen = new Map();
// GET /api/rxlevel: the page's view (Stop's box, Chat Setup).
function rxView() {
  const rx = rxSettings();
  const device = rxDeviceName();
  const d = device ? rxDev(rx, device) : {};
  return { enabled: rx.enabled !== false, active: !!rxActive(), device: device || null, ortoo: rxNum(d.ortoo), other: rxNum(d.other), otherName: rxOtherName(d),
    autoOff: rx.autoOff === true, autoOn: rx.autoOn === true };
}
// POST /api/rxlevel: { status, body }.
async function rxRequest(body) {
  const action = body && body.action;
  if (action === 'answer') {
    const q = state.rxLevel;
    if (!q || q.id !== body.id) return { status: 409, body: { error: 'That question is no longer open.' } };
    // (review R3) Ortoo's level only while the modem is on, the other program's only while it is off.
    if ((q.dir === 'on') === !!state.modemOff) { setState({ rxLevel: null }); return { status: 409, body: { error: 'That question is no longer open.' } }; }
    if (typeof body.set !== 'boolean') return { status: 400, body: { error: 'Invalid set' } };
    setState({ rxLevel: null });
    if (body.set && body.always === true) rxSave({ ...rxSettings(), [q.dir === 'on' ? 'autoOn' : 'autoOff']: true });
    if (body.set) await rxSetTo(q.target, q.dir === 'on' ? `for ${APP_NAME}` : `for ${q.other}`, q.dir === 'on' && q.muted);
    return { status: 200, body: { ok: true } };
  }
  if (action === 'options') {
    const next = { ...rxSettings() };
    for (const k of ['enabled', 'autoOff', 'autoOn']) {
      if (body[k] === undefined) continue;
      if (typeof body[k] !== 'boolean') return { status: 400, body: { error: `Invalid ${k}` } };
      next[k] = body[k];
    }
    if (next.enabled === false && state.rxLevel) setState({ rxLevel: null });
    const e = rxSave(next);
    if (e) return { status: 500, body: { error: `Could not save: ${e}` } };
    return { status: 200, body: rxView() };
  }
  if (action === 'forget') {
    const rx = rxSettings();
    const device = rxDeviceName();
    const devices = { ...(rx.devices || {}) };
    if (device) delete devices[rxKey(device)];
    const next = { ...rx, devices };
    delete next.armed;
    if (state.rxLevel) setState({ rxLevel: null });
    const e = rxSave(next);
    if (e) return { status: 500, body: { error: `Could not save: ${e}` } };
    return { status: 200, body: rxView() };
  }
  if (action === 'lvOpen' || action === 'lvClose') {
    const id = body.id;
    if (typeof id !== 'string' || !id || id.length > 64) return { status: 400, body: { error: 'Invalid id' } };
    if (action === 'lvOpen') {
      if (!rxActive() || state.modemOff) return { status: 200, body: {} };
      if (rxLvOpen.size > 20) rxLvOpen.clear();
      rxLvOpen.set(id, { read: rxRun([]), handOvers: rxHandOvers });
      return { status: 200, body: {} };
    }
    const opened = rxLvOpen.get(id);
    rxLvOpen.delete(id);
    // (review R6) Not while the modem is off, nor when Ortoo handed the radio over since it opened.
    if (!opened || !rxActive() || state.modemOff || opened.handOvers !== rxHandOvers) return { status: 200, body: {} };
    const o = await opened.read;
    const r = await rxRun([]);
    if (!o.ok || !r.ok) return { status: 200, body: {} };
    const rx = rxSettings();
    const d = { ...rxDev(rx, r.name) };
    const other = rxNum(d.other);
    const changed = r.level !== o.level || r.id !== o.id;
    // Only a change made in the Audio Level Check may make a level within 1 of the other's Ortoo's.
    if ((!changed && rxNear(r.level, other)) || rxNum(d.ortoo) === r.level) return { status: 200, body: {} };
    d.ortoo = r.level;
    rxSave({ ...rx, devices: { ...(rx.devices || {}), [rxKey(r.name)]: d } });
    if (state.rxLevel) setState({ rxLevel: null }); // tuned now: a question about it is over
    debug(`recording level: ${r.level} noted for Ortoo (Audio Level Check)`);
    return { status: 200, body: { noted: r.level } };
  }
  return { status: 400, body: { error: 'Invalid action' } };
}

// ------------------------------------------------------ Stop Ortoo from the page --
// Settings > Stop Ortoo... (0.1.3 item 8): ortoo-stop.ps1 -BoxUnlessClean, started as Change...
// starts Station Setup (launchOutside): Ortoo first, then the modem, each by a real Ctrl+C; a box
// (top-most) only when something did not stop cleanly; stop.log always. The script: ORTOO_STOP_PS1
// (tests), else bin\ortoo-stop.ps1 of this copy. ORTOO_STOP_CMD (tests only): a node script run in
// PowerShell's place. Only for an Ortoo that Start started (run.json names this process): Stop's
// Ctrl+C reaches every process on Ortoo's console, which for an Ortoo run by hand in a terminal
// would be that terminal's shell and whatever else runs there.
const STOP_WAIT_MS = Number(process.env.ORTOO_STOP_WAIT_MS) || 20000; // the page's watchdog
function stopScript() {
  const own = process.env.ORTOO_STOP_PS1;
  const list = own ? [own] : [path.join(__dirname, 'bin', 'ortoo-stop.ps1'), path.join(__dirname, '..', 'bin', 'ortoo-stop.ps1')];
  return list.find((f) => { try { return fs.statSync(f).isFile(); } catch { return false; } }) || null;
}
function startedByStart() {
  const run = readDataJson('run.json');
  return !!(run && run.ortoo && Number(run.ortoo.pid) === process.pid);
}
// (0.1.9, review N1/N2) run.json there but not readable (not JSON, or not to be opened): true. Then
// it is not known whether Start started this Ortoo or which modem runs, so Modem off and Turn
// modem on say so instead of "not started with Start Ortoo" (or "run by hand").
function runJsonUnreadable() {
  let text;
  try { text = fs.readFileSync(path.join(path.dirname(SETTINGS_PATH), 'run.json'), 'utf8'); } catch (err) { return err.code !== 'ENOENT'; }
  try { JSON.parse(text.replace(/^\uFEFF/, '')); return false; } catch { return true; }
}
// Stop Ortoo as POST /api/stop does it ({ force, patForce }: the operator's answers to the
// digipeater and Winlink (Pat) questions): { status, body }. The page's button and the still
// running box both go through here, with the same refusals and questions.
async function stopRequest({ force, patForce, rxOther } = {}) {
  const why = stopBlock();
  if (why) return { status: 409, body: { error: why } };
  const patBusy = patForce === true ? null : await patBusyRefusal(`Stopping ${APP_NAME}`);
  if (patBusy) return { status: 409, body: patBusy };
  const why2 = stopBlock(); // again: Pat's answer took time (another Stop or an Install meanwhile)
  if (why2) return { status: 409, body: { error: why2 } };
  const repeating = repeatingRefusal(force === true, `Stop ${APP_NAME}`, `Stopping ${APP_NAME}`);
  if (repeating) return { status: 409, body: repeating };
  stopAt = Date.now();
  if (state.formsUpdate) setState({}); // (0.1.10 B) its block now says so
  stillClose('Stop'); // a box still open (a question about Stop): Stop runs now
  await patEnd(`Stop ${APP_NAME}`); // Winlink (Pat): asked above if it was in a session
  // (recording level) Ortoo's level noted, and the other program's set if the box's checkbox says so
  // (rxOther; none: the still running box, rxLevel.autoOff), before Stop ends this process.
  const rxSet = await Promise.race([rxHandOver('stop', typeof rxOther === 'boolean' ? rxOther : undefined).catch((err) => { debug(`recording level at Stop: ${err.message}`); return null; }),
    new Promise((resolve) => { setTimeout(() => resolve(null), RX_STOP_WAIT_MS).unref(); })]);
  let failed;
  try { failed = await launchOutside(stopScript(), ['-BoxUnlessClean'], process.env.ORTOO_STOP_CMD, 'stop'); } catch (err) { failed = err.message; }
  if (failed) {
    stopAt = 0;
    if (state.formsUpdate) setState({}); // (0.1.10 B) its block no longer says Stop
    await rxStopFailed(rxSet).catch((err) => debug(`recording level after Stop did not start: ${err.message}`));
    const text = `Stop ${APP_NAME} did not start: ${failed}`;
    addLog('sys', text);
    return { status: 500, body: { error: text } };
  }
  addLog('sys', `Stop ${APP_NAME}: ${APP_NAME} and the modem stop now.`);
  return { status: 202, body: { ok: true, waitMs: STOP_WAIT_MS, log: path.join(path.dirname(path.resolve(SETTINGS_PATH)), 'stop.log') } };
}

// ---------------------------------------------------- the still running box --
//
// (p018 step 1) Ortoo in its own window (settings.openIn, missing = window): closing the window
// does not stop Ortoo. When the LAST page goes (/api/events closed) and none is back within
// STILL_BOX_MS (so a reload shows nothing), a top-most box (bin\ortoo-still-running.ps1, run
// hidden as a child process; it never blocks: its answer comes back on its output) says "Ortoo is
// still running, and your station is still on the air.": Open Ortoo (the box opens it, as Start
// does), Stop Ortoo (stopRequest: the page's refusals and questions, shown in the same kind of box),
// Leave it running; "Don't show this again" sets settings.stillRunningBox false (Chat Setup turns it
// back on). Unanswered: Ortoo keeps running. Never two boxes; a page coming back closes it. None in
// "my browser", while Ortoo stops, updates or Station Setup opens, when Ortoo shuts down (the box
// itself shows none while Windows shuts down), for an Ortoo not started by Start (Stop could not
// stop it), or when no page was opened in Ortoo's own window since Ortoo started (POST
// /api/own-window, sent again by that window after Ortoo restarted under it: a plain browser tab,
// or a test's Ortoo, shows none). While Stop, an update or Station Setup holds Ortoo, it looks again
// every STILL_BOX_MS (each may fail and leave Ortoo running); the debug log says so once.
// ORTOO_STILL_BOX_CMD (tests): a node script run in PowerShell's place; ORTOO_STILL_BOX_PS1: the
// script; ORTOO_STILL_BOX_MS: the wait.
const OPEN_IN = ['window', 'browser'];
const OWN_WINDOW_TEXT = `Closing this window does not stop ${APP_NAME}: the station stays on the air. Use Stop ${APP_NAME}.`;
const STILL_BOX_MS = Number(process.env.ORTOO_STILL_BOX_MS) || 5000;
let stillTimer = null;
let stillBox = null;   // { proc, mode } while a box is open
let shuttingDown = false;
let ownWindowSeen = false; // a page opened in Ortoo's own window since this Ortoo started
// Ortoo's start time (ms since 1970), for the box: a pid Windows gives to another program later is
// not taken for Ortoo.
const STARTED_AT = Math.round(Date.now() - process.uptime() * 1000);
function stillScript() {
  const own = process.env.ORTOO_STILL_BOX_PS1;
  const list = own ? [own] : [path.join(__dirname, 'bin', 'ortoo-still-running.ps1'), path.join(__dirname, '..', 'bin', 'ortoo-still-running.ps1')];
  return list.find((f) => { try { return fs.statSync(f).isFile(); } catch { return false; } }) || null;
}
// Why no box now ('' if one may show).
function stillWhyNot() {
  if (clients.size) return 'a page is open';
  if (shuttingDown) return `${APP_NAME} is shutting down`;
  if (settings.openIn === 'browser') return 'Open Ortoo in: my browser';
  if (!ownWindowSeen) return `not opened in ${APP_NAME}'s own window`;
  if (settings.stillRunningBox === false) return "Don't show this again";
  if (stopHeldText()) return STILL_STOP;
  if (updateJob || installPrep) return STILL_UPDATE;
  if (stationSetupHeldText()) return STILL_SETUP;
  if (!startedByStart()) return `not started by Start ${APP_NAME}`;
  if (!stillScript()) return 'no bin\\ortoo-still-running.ps1';
  if (stillBox) return 'a box is open already';
  return '';
}
const STILL_STOP = `${APP_NAME} is stopping`;
const STILL_UPDATE = 'an update is starting';
const STILL_SETUP = 'Station Setup is opening';
let stillNotYet = ''; // the hold the debug log has named already
// A page came or went (clients changed).
function stillPagesChanged() {
  if (stillTimer) { clearTimeout(stillTimer); stillTimer = null; }
  stillNotYet = '';
  if (clients.size) { stillClose('a page is open again'); return; }
  stillArm();
}
function stillArm() {
  stillTimer = setTimeout(() => {
    stillTimer = null;
    const why = stillWhyNot();
    if (why === STILL_STOP || why === STILL_UPDATE || why === STILL_SETUP) {
      if (why !== stillNotYet) debug(`still running box: not yet (${why})`);
      stillNotYet = why;
      stillArm();
      return;
    }
    stillNotYet = '';
    if (why) { debug(`still running box: not shown (${why})`); return; }
    stillShow('ask', '', stillAsked);
  }, STILL_BOX_MS);
  stillTimer.unref();
}
function stillShow(mode, text, then) {
  const ps1 = stillScript();
  if (!ps1 || stillBox) return;
  const addr = server.address();
  // (Modem off V1) -ModemOff while the modem is off: the box says the station is not on the air.
  const off = state.modemOff && state.modemOff.phase === 'off' ? ['-ModemOff'] : [];
  const args = ['-Mode', mode, '-Port', String(addr ? addr.port : HTTP_PORT), '-ParentPid', String(process.pid), '-ParentStart', String(STARTED_AT), ...(text ? ['-Text', text] : []), ...off];
  const cmd = process.env.ORTOO_STILL_BOX_CMD;
  const psExe = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const exe = cmd ? process.execPath : psExe;
  const argv = cmd ? [cmd, '-File', ps1, ...args] : ['-NoProfile', '-NonInteractive', '-STA', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', ps1, ...args];
  let proc;
  try {
    proc = spawn(exe, argv, { env: { ...process.env, ORTOO_SETTINGS: path.resolve(SETTINGS_PATH) }, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
  } catch (err) { debug(`still running box: could not start: ${err.message}`); return; }
  const box = { proc, mode, closing: false };
  stillBox = box;
  debug(`still running box: ${mode} shown (pid ${proc.pid})`);
  let out = '';
  proc.stdout.on('data', (x) => { out += x; });
  proc.once('error', (err) => debug(`still running box: ${err.message}`));
  // 'close', not 'exit': the answer may still be in the pipe when the process has ended.
  proc.once('close', (code) => {
    if (stillBox === box) stillBox = null;
    const m = /^answer=([a-z]+) dontshow=([01])\s*$/m.exec(out);
    if (box.closing || !m) { debug(`still running box: ${mode} closed${box.closing ? '' : ` without an answer (exit ${code})`}`); return; }
    debug(`still running box: ${mode}: ${m[1]}${m[2] === '1' ? ", don't show this again" : ''}`);
    try { then(m[1], m[2] === '1'); } catch (err) { debug(`still running box: ${err.message}`); }
  });
}
function stillClose(why) {
  if (!stillBox) return;
  const box = stillBox;
  stillBox = null;
  box.closing = true;
  debug(`still running box: closed (${why})`);
  try { box.proc.kill(); } catch { /* gone */ }
}
// The ask box's answer.
function stillAsked(answer, dontShow) {
  if (dontShow && answer !== 'shutdown') {
    settings = { ...settings, stillRunningBox: false };
    try { saveSettings(settings); } catch (err) { debug(`still running box: could not save: ${err.message}`); }
    broadcast('settings', settings);
  }
  if (answer === 'stop') stillStop({}).catch((err) => debug(`still running box: Stop: ${err.message}`));
}
// Stop Ortoo from the box: the page's refusals in a message box, its questions (repeating, Pat) as
// Wait / Stop anyway; none once a page is back (the page can be used then).
async function stillStop(flags) {
  const r = await stopRequest(flags);
  if (r.status === 202 || clients.size) return;
  const b = r.body || {};
  if (r.status === 409 && (b.repeating || b.patBusy)) {
    stillShow('question', b.error, (a) => {
      if (a === 'force') stillStop({ ...flags, ...(b.repeating ? { force: true } : {}), ...(b.patBusy ? { patForce: true } : {}) }).catch((err) => debug(`still running box: Stop: ${err.message}`));
    });
    return;
  }
  stillShow('message', b.error || `Stop ${APP_NAME} did not start.`, () => {});
}
process.on('exit', () => { if (stillBox) { try { stillBox.proc.kill(); } catch { /* gone */ } } });

// Why Stop can't run now ('' if it can), in updateBlock's order (a ping's call is a ping, not a
// call). The digipeater question comes after (POST only).
function stopBlock() {
  if (stopHeldText()) return `${APP_NAME} is stopping already.`;
  if (updateJob || installPrep) return `An update is starting: ${APP_NAME} stops in a moment.`;
  if (state.ping) return `${APP_NAME} is pinging ${state.ping.target}: wait for the ping to end.`;
  if (levelTest || state.levelTest) return 'A level test is running: wait for it to end.';
  const busy = linkWorkBlock();
  if (busy) return busy;
  // (0.1.9 part 2, item 1) run.json unreadable: not known whether Start started this Ortoo, nor
  // which modem runs.
  if (runJsonUnreadable()) return `run.json could not be read, so ${APP_NAME} cannot tell whether the modem still runs: stop ${APP_NAME} with Ctrl+C in its window, then press Ctrl+C in the modem window.`;
  if (!startedByStart()) return `This ${APP_NAME} was not started with Start ${APP_NAME}: stop it with Ctrl+C in its window.`;
  if (!stopScript()) return `Stop ${APP_NAME} is not part of this copy of ${APP_NAME} (no bin\\ortoo-stop.ps1).`;
  return '';
}
// The --digi call signs in a vardefm argument list (--digi X, --digi=X), upper case, joined with ','
// ('' for none): as ortoo-common.ps1's Get-OrtooDigiCalls.
function digiCallsOf(args) {
  const calls = [];
  for (let i = 0; i < args.length; i++) {
    const a = String(args[i]);
    if (a === '--digi' && i + 1 < args.length) calls.push(String(args[++i]));
    else if (a.startsWith('--digi=')) calls.push(a.slice(7));
  }
  return calls.filter(Boolean).join(',').toUpperCase();
}
// The Digipeater row (digi): station.json's "digi" with this call sign, as Start adds it, or
// extraArgs' own --digi (then Start adds none): "on (<call>)" / "off"; null without station.json.
function savedDigi(st) {
  if (!st) return null;
  const own = digiCallsOf(Array.isArray(st.extraArgs) ? st.extraArgs : []);
  if (own) return `on (${own})`;
  return st.digi === true ? `on (${String(settings.callsign || '').toUpperCase()})` : 'off';
}
// run.json's station block: "digi" (and "digiCall"), or null (a Start before digi wrote none).
const startedDigi = (rs) => (typeof rs.digi !== 'boolean' ? null : rs.digi ? `on (${rs.digiCall || ''})` : 'off');
// run.json's station block (what the modem was started with) while the modem it names still runs
// (a crash or power cut leaves run.json behind), else null.
function runningStation() {
  const run = readDataJson('run.json');
  const modemPid = run && run.modem && Number(run.modem.pid);
  return run && run.station && typeof run.station === 'object' && modemPid && pidAlive(modemPid) ? run.station : null;
}
// state.digi: the call(s) the running modem repeats for, while run.json says it was started with
// digi (Start writes run.json, also while this Ortoo runs: looked at every 3 s). The status bar
// says "Digipeater": the modem's repeats come to us as PTT ON / OFF, so TX lights for them.
function refreshDigi() {
  const rs = runningStation();
  const d = rs && rs.digi === true ? String(rs.digiCall || '') || null : null;
  if (d !== state.digi) setState({ digi: d });
  if (!d) digiEnd('Digipeater off');
}
refreshDigi();
setInterval(refreshDigi, 3000).unref();

// Stuck TX, B: the running modem's log (logs\modem-<yyyyMMdd-HHmmss>.txt, written by
// run-modem.ps1, each line "HH:mm:ss.fffZ <the modem's line>"). The fork's audio streams only
// print an error and carry on with dead audio (vardefm-audio/src/lib.rs: eprintln!("audio
// input error: {e}") / ("audio output error: {e}")); the modem then hears nothing and its PTT
// never ends (A). Every ORTOO_MODEM_LOG_MS (3 s): while run.json names a modem that still runs,
// the newest modem-*.txt is read from where it was left (at first sight, at most its last
// 1 MB). The first such line of a modem: one warn line, state.modemAudio (the page greys the
// TX dot, "Audio?"), a debug line for each. Cleared when run.json names another modem or none.
// A new modem waits for its own log: not the last log seen (lastModemLogFile, kept also while
// no modem runs: a modem restarted under a running Ortoo). The newest log is the one last
// written (not by name: the names are local time). Silently off without run.json, a running
// modem in it, or logs\ (a modem started by hand, the dev set-up).
const MODEM_LOG_MS = envMs('ORTOO_MODEM_LOG_MS', 3000);
const MODEM_LOG_FIRST_MAX = 1024 * 1024; // also the most read in one tick
const MODEM_AUDIO_RE = /^(\d\d:\d\d:\d\d)(?:\.\d+)?Z audio (input|output) error: (.*)$/;
// An underrun or overrun ("A buffer underrun or overrun occurred.") is no dead stream: N3LO-7 logs
// a burst of them at every modem start, the audio still running (12-13). Not warned about.
const MODEM_AUDIO_IGNORE_RE = /underrun or overrun/i;
let modemLog = null; // { pid, file, prevFile, offset, decoder, rest, reported }
let lastModemLogFile = null;
function runningModemPid() {
  const run = readDataJson('run.json');
  const pid = run && run.modem && Number(run.modem.pid);
  return pid && pidAlive(pid) ? pid : null;
}
function newestModemLog() {
  const dir = path.join(path.dirname(SETTINGS_PATH), 'logs');
  let best = null;
  try {
    for (const n of fs.readdirSync(dir)) {
      if (!/^modem-\d{8}-\d{6}\.txt$/.test(n)) continue;
      const f = path.join(dir, n);
      const t = fs.statSync(f).mtimeMs;
      if (!best || t > best.t) best = { f, t };
    }
  } catch { return null; }
  return best ? best.f : null;
}
function modemAudioClear(why) {
  if (!state.modemAudio) return;
  debug(`modem log: audio error cleared (${why})`);
  setState({ modemAudio: null });
}
function checkModemLog() {
  const pid = runningModemPid();
  if (!pid) {
    if (modemLog) { modemAudioClear('run.json names no running modem'); digiEnd('the modem stopped'); }
    modemLog = null;
    return;
  }
  if (!modemLog || modemLog.pid !== pid) {
    if (modemLog) { modemAudioClear(`another modem, pid ${pid}`); digiEnd(`another modem, pid ${pid}`); }
    modemLog = { pid, file: null, prevFile: lastModemLogFile, offset: 0, decoder: null, rest: '', reported: false, burstSeen: false, quietSaid: false };
  }
  const file = newestModemLog();
  if (!file || file === modemLog.prevFile) return;
  let size;
  try { size = fs.statSync(file).size; } catch { return; }
  if (file !== modemLog.file) {
    // A log of its own (again): its first error is said (once per file of this modem).
    Object.assign(modemLog, { file, offset: Math.max(0, size - MODEM_LOG_FIRST_MAX), decoder: new StringDecoder('utf8'), rest: '', reported: false, burstSeen: false, quietSaid: false });
    lastModemLogFile = file;
    debug(`modem log: watching ${file} (modem pid ${pid})`);
  }
  if (size < modemLog.offset) Object.assign(modemLog, { offset: 0, decoder: new StringDecoder('utf8'), rest: '' });
  if (size === modemLog.offset) return;
  let text;
  try {
    const fd = fs.openSync(file, 'r');
    try {
      const buf = Buffer.alloc(Math.min(size - modemLog.offset, MODEM_LOG_FIRST_MAX));
      const n = fs.readSync(fd, buf, 0, buf.length, modemLog.offset);
      modemLog.offset += n;
      text = modemLog.rest + modemLog.decoder.write(buf.subarray(0, n)); // a character cut between reads stays whole
    } finally { fs.closeSync(fd); }
  } catch (err) { debug(`modem log: ${file} could not be read (${err.code || err.message})`); return; }
  const lines = text.split(/\r?\n/);
  modemLog.rest = lines.pop();
  for (const line of lines) {
    const b = MODEM_BURST_RE.exec(line);
    if (b) { modemBurst(utcTimeToMs(b[1]), b[2].trim(), b[3], Number(b[4]) || 0); continue; }
    const m = MODEM_AUDIO_RE.exec(line);
    if (!m || MODEM_AUDIO_IGNORE_RE.test(line)) continue;
    const [, at, which, why] = m;
    debug(`modem log: audio ${which} error at ${at} UTC: ${why}`);
    if (modemLog.reported) continue;
    modemLog.reported = true;
    // Shown in local time, like the rest of the page (and A's "keyed PTT at"); the debug line keeps UTC.
    const msg = `The modem's sound card may have stopped (audio ${which} error at ${utcTimeToLocal(at)}). ${STUCK_ADVICE}`;
    setState({ modemAudio: { which, at, text: msg } });
    addLog('sys', msg, { tone: 'warn' });
  }
}
// The modem log's "HH:MM:SS" (UTC, no date) as local "HH:MM:SS": the last such moment up to now
// (a minute's grace for the clocks), so a line from just before midnight UTC gets yesterday's date.
function utcTimeToLocal(utc) {
  return hms(utcTimeToMs(utc));
}
// The same, as a time (ms): "HH:MM:SS" or "HH:MM:SS.fff".
function utcTimeToMs(utc) {
  const [h, m, s] = utc.split(':').map(Number);
  const now = new Date();
  let t = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), h, m) + Math.round(s * 1000);
  if (t > now.getTime() + 60 * 1000) t -= 24 * 3600 * 1000;
  return t;
}

// ------------------------------------------------------- Digipeater repeats --
//
// A modem run as a digipeater (Station Setup's Digipeater: run.json digi, state.digi) repeats
// other stations' routed sessions. Its host port says nothing of them but PTT ON / OFF (the
// same lines as ours), so Ortoo reads them from the modem's own log: vardefm logs each burst it
// sends, "<t>s tx  <kind> ..." for its own and "<t>s rpt <kind> ..." for a repeat (vardefm-engine
// engine.rs Report::log_line; printed unless --quiet), which run-modem.ps1 writes with the time
// of day in UTC in front (12-13, N3LO-7: "16:11:37.173Z  1554.17s rpt ConnectReq BPSK 1/2 ...
// air 1.99 s"). The log is read every MODEM_LOG_DIGI_MS (1 s) while state.digi is set.
//   - The first rpt line after DIGI_QUIET_MS without one: "Repeating for other stations
//     (digipeater)", state.digiActive; each one counts; DIGI_QUIET_MS after the last:
//     "Repeating ended: <n> repeats over <time>" (from the lines' times, the last one's air
//     included). Ended at once when the modem stops or changes, or Digipeater goes off.
//   - A line older than DIGI_QUIET_MS (a log read the first time, up to its last 1 MB) counts
//     for nothing. The line has no call signs: whose session it is can't be said.
//   - Cross-check, debug only: a PTT ON with no tx/rpt line within DIGI_MATCH_MS (a --quiet
//     modem: one line per log; else one per PTT ON), and a tx line with nothing of ours going.
const MODEM_BURST_RE = /^(\d\d:\d\d:\d\d(?:\.\d+)?)Z\s+\d+(?:\.\d+)?s (rpt|tx ) (\S+).*?(?: air (\d+(?:\.\d+)?) s)?$/;
const DIGI_QUIET_MS = envMs('ORTOO_DIGI_QUIET_MS', 30 * 1000);
const MODEM_LOG_DIGI_MS = 1000;
const DIGI_MATCH_MS = 3000;
const DIGI_OWN_KISS_MS = 60 * 1000; // a KISS write of ours this recent: its bursts may still be going
const utcIso = (t) => `${new Date(t).toISOString().slice(11, 23)}Z`;

function kissTx(buf) {
  lastKissTxAt = Date.now();
  kissSock.write(buf);
  monitorTx(buf);
}
// Something of ours that keys the modem: a link, a call, our ABORT's hold, a recent KISS write.
const ownTxGoing = () => state.session !== 'idle' || !!call || inAbortHold() || Date.now() - lastKissTxAt < DIGI_OWN_KISS_MS;

function modemBurst(at, verb, kind, air) {
  modemLog.burstSeen = true;
  // Its PTT ON: the nearest one waiting; or it comes just after (the line was read first).
  if (!digiTakeNearest(digiPttOns, at) && state.digi) digiBurstAts.push(at);
  if (!state.digi) return;
  if (verb === 'tx') {
    if (!ownTxGoing()) debug(`digi: cross-check: a tx line at ${utcIso(at)} with nothing of ours going (no link, call, abort hold or KISS write): ${kind}`);
    return;
  }
  const end = at + Math.round(air * 1000);
  if (Date.now() - end > DIGI_QUIET_MS) return; // over: its 30 s after the end are up
  if (!digiRun) {
    digiRun = { since: at, lastAt: at, lastEnd: end, count: 0, timer: null };
    debug(`digi: repeating for other stations: rpt ${kind} at ${utcIso(at)}`);
    addLog('sys', 'Repeating for other stations (digipeater)');
    setState({ digiActive: { since: at, lastAt: at, count: 0 } }); // before the holds below look at it
    if (levelTest) levelTestStop('your station is repeating for other stations');
    uiRelaySessionStarted(); // relay broadcasts wait, as during our own session
  }
  const r = digiRun;
  r.count++;
  r.lastAt = Math.max(r.lastAt, at);
  r.lastEnd = Math.max(r.lastEnd, end);
  clearTimeout(r.timer);
  r.timer = setTimeout(digiQuiet, Math.max(0, r.lastEnd + DIGI_QUIET_MS - Date.now())); // 30 s after the END of the last repeat
  setState({ digiActive: { since: r.since, lastAt: r.lastAt, count: r.count } });
}

// DIGI_QUIET_MS after the end of the last repeat. A repeat written to the log but not read yet (the
// log is read every second) goes on with the run: read it first.
function digiQuiet() {
  checkModemLog();
  const r = digiRun;
  if (!r) return;
  const left = r.lastEnd + DIGI_QUIET_MS - Date.now();
  if (left > 0) { clearTimeout(r.timer); r.timer = setTimeout(digiQuiet, left); return; }
  digiEnd('quiet');
}

function digiEnd(why) {
  const r = digiRun;
  if (!r) return;
  clearTimeout(r.timer);
  digiRun = null;
  const secs = Math.max(0, Math.round((r.lastEnd - r.since) / 1000));
  const time = secs >= 60 ? `${Math.floor(secs / 60)} min ${secs % 60} s` : `${secs} s`;
  debug(`digi: repeating ended: ${r.count} repeats (${why}), ${utcIso(r.since)} to ${utcIso(r.lastEnd)}`);
  addLog('sys', `Repeating ended: ${r.count} repeat${r.count === 1 ? '' : 's'} over ${time}`);
  setState({ digiActive: null });
  relayReleaseRepeats();
  uiRelaySessionEnded();
}

// Takes the time in `list` nearest to `at`, within DIGI_MATCH_MS: true if there was one.
function digiTakeNearest(list, at) {
  let best = -1;
  list.forEach((p, i) => { if (Math.abs(p - at) <= DIGI_MATCH_MS && (best < 0 || Math.abs(p - at) < Math.abs(list[best] - at))) best = i; });
  if (best >= 0) list.splice(best, 1);
  return best >= 0;
}
// A PTT ON while state.digi: its line may have been read already.
function digiPttOn() {
  const now = Date.now();
  if (!digiTakeNearest(digiBurstAts, now)) digiPttOns.push(now);
}

// Connect, Send File (a call), CQ, Broadcast and level test bursts while repeating
// (state.digiActive: within DIGI_QUIET_MS of the last repeat): 409 with this, unless the
// operator chose Send anyway (force). The page shows the text in a box: Wait or Send anyway.
// doing: what would interrupt them ("Stopping Ortoo" for Stop Ortoo).
function repeatingRefusal(force, what, doing = 'Sending') {
  if (force || !state.digiActive) return null;
  const last = digiRun ? digiRun.lastEnd : state.digiActive.lastAt; // the end of the last repeat
  const ago = Math.max(0, Math.round((Date.now() - last) / 1000));
  debug(`digi: ${what}: not sent, repeating for other stations (last repeat ${ago} s ago)`);
  return { error: `Your station is repeating for other stations right now (last repeat ${ago} s ago). ${doing} now would interrupt them.`, repeating: { lastAgoS: ago } };
}

// PTT ONs that got no tx/rpt line in the modem log.
function digiCrossCheck() {
  const now = Date.now();
  while (digiBurstAts.length && now - digiBurstAts[0] > DIGI_MATCH_MS) digiBurstAts.shift(); // a line whose PTT ON never came: fine
  while (digiPttOns.length && now - digiPttOns[0] > DIGI_MATCH_MS) {
    const p = digiPttOns.shift();
    if (!modemLog || !modemLog.file) continue;
    if (modemLog.burstSeen) debug(`digi: cross-check: PTT ON at ${utcIso(p)} with no tx/rpt line in the modem log within ${DIGI_MATCH_MS / 1000} s`);
    else if (!modemLog.quietSaid) {
      modemLog.quietSaid = true;
      debug(`modem log: PTT ON with no tx/rpt line in ${modemLog.file} (--quiet?): repeats can't be shown`);
    }
  }
}

function modemLogTick() {
  try { checkModemLog(); digiCrossCheck(); } catch (err) { debug(`modem log: ${err.message}`); }
  setTimeout(modemLogTick, state.digi ? Math.min(MODEM_LOG_MS, MODEM_LOG_DIGI_MS) : MODEM_LOG_MS).unref();
}
modemLogTick();
function stationInfo() {
  const st = readDataJson('station.json');
  const saved = {};
  for (const k of STATION_KEYS) {
    const v = st ? st[k] : null;
    saved[k] = v === undefined || v === null || v === '' ? (st && k in STATION_DEFAULTS ? STATION_DEFAULTS[k] : null) : v;
  }
  saved.digi = savedDigi(st);
  const rs = runningStation();
  const started = rs ? Object.fromEntries(STATION_KEYS.map((k) => [k, rs[k] === undefined ? null : rs[k]])) : null;
  if (started) started.digi = startedDigi(rs);
  const why = stationChangeBlock();
  return { callsign: settings.callsign, saved, started, change: { ok: !why, why } };
}
function pidAlive(pid) {
  try { process.kill(pid, 0); return true; } catch (err) { return err.code === 'EPERM'; }
}
// Starts Station Setup (ortoo-setup.ps1 -StopFirst); resolves '' once it is started, else why not.
function startStationSetup() {
  return launchOutside(setupScript(), ['-StopFirst'], process.env.ORTOO_SETUP_CMD, 'station setup');
}
// Starts a PowerShell script with these arguments (a switch as -Name, any other quoted) so that it
// outlives this process; resolves '' once it is started, else why not. A PowerShell started
// detached (no console) exits at once without running anything, and one started as our child
// is in our job object: so a short-lived hidden PowerShell starts it with Start-Process (its own
// hidden console, as the Start menu shortcut's; out of our job; our console's Ctrl+C, from Stop,
// does not reach it) and exits. cmd (tests): a node script run in PowerShell's place, detached,
// with -File <ps1> and the same arguments. Its environment: ours, ORTOO_SETTINGS this data folder's.
// The update's runs in <data>\updates (where its copy is), not in the folder Setup replaces.
// launchMs: how long its launcher may take; lateOk: one that takes longer is taken as started (the
// update: it may still start it, so failing would let Install start a second one); onLateFail(why):
// it then exited with an error after all.
function launchOutside(ps1, args, cmd, what, { launchMs = 20000, lateOk = false, onLateFail = null } = {}) {
  const env = { ...process.env, ORTOO_SETTINGS: path.resolve(SETTINGS_PATH) };
  const psExe = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  let exe; let argv;
  if (cmd) { exe = process.execPath; argv = [cmd, '-File', ps1, ...args]; } else {
    const q = (s) => `'${String(s).replace(/'/g, "''")}'`;
    // "...": backslashes before the closing quote doubled (-Data "D:\\" for D:\), else it escapes the quote.
    const dq = (s) => `"${String(s).replace(/\\+$/, (b) => b + b)}"`;
    const inner = `-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File ${dq(ps1)}${args.map((a) => (/^-[A-Za-z]+$/.test(a) ? ` ${a}` : ` ${dq(a)}`)).join('')}`;
    const script = `$ErrorActionPreference = 'Stop'; Start-Process -FilePath ${q(psExe)} -WindowStyle Hidden -ArgumentList ${q(inner)}`;
    exe = psExe;
    argv = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')];
    debug(`${what}: ${script}`);
  }
  debug(`${what}: ${exe} ${cmd ? argv.join(' ') : '(launcher)'}`);
  return new Promise((resolve) => {
    let done = false;
    const end = (why) => { if (!done) { done = true; resolve(why); } };
    const p = spawn(exe, argv, { stdio: 'ignore', windowsHide: true, env, ...(what === 'update' ? { cwd: path.dirname(ps1) } : {}), ...(cmd ? { detached: true } : {}) });
    p.once('error', (err) => end(err.message));
    if (cmd) { p.once('spawn', () => { p.unref(); end(''); }); return; }
    p.once('exit', (code) => {
      const why = code === 0 ? '' : `its launcher exited with code ${code}`;
      if (done && why) { debug(`${what}: ${why} (after it was taken as started)`); if (onLateFail) onLateFail(why); }
      end(why);
    });
    setTimeout(() => {
      if (!lateOk) { end(`its launcher did not finish within ${secondsText(launchMs)}`); return; }
      debug(`${what}: its launcher did not finish within ${secondsText(launchMs)}: taken as started`);
      end('');
    }, launchMs).unref();
  });
}

function sendJson(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

// A POST sent as JSON (Content-Type application/json): no form of another site can send that
// without the browser asking this server first (and it answers no such question).
function isJsonPost(req) {
  return /^application\/json\s*(;|$)/i.test(String(req.headers['content-type'] || ''));
}
const UPDATE_JSON = 'Send this as JSON (Content-Type: application/json).';

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (c) => {
      data += c;
      if (data.length > 1e6) { reject(new Error('Body too large')); req.destroy(); }
    });
    req.on('end', () => {
      try { resolve(data ? JSON.parse(data) : {}); } catch { reject(new Error('Invalid JSON')); }
    });
    req.on('error', reject);
  });
}

function readRaw(req, limit) {
  return new Promise((resolve, reject) => {
    let chunks = [];
    let total = 0;
    req.on('data', (c) => {
      total += c.length;
      if (chunks && total > limit) {
        chunks = null; // keep draining so the error response can still be delivered
        reject(new Error(`File too large (max ${fmtBytes(limit)})`));
      }
      if (chunks) chunks.push(c);
    });
    req.on('end', () => { if (chunks) resolve(Buffer.concat(chunks)); });
    req.on('error', reject);
  });
}


const routes = {
  'GET /api/state': (req, res) => sendJson(res, 200, { state, log }),
  // How many pages are open (each holds /api/events): Start opens a new tab only if none is.
  'GET /api/pages': (req, res) => sendJson(res, 200, { pages: clients.size }),

  // Settings > Station Setup... (see "Station Setup from the page").
  'GET /api/station': (req, res) => sendJson(res, 200, stationInfo()),
  'POST /api/station-setup': async (req, res) => {
    // patForce only as JSON (the page's); a form from another site can't send JSON without asking.
    const { patForce } = isJsonPost(req) ? await readBody(req).catch(() => ({})) : {};
    const why = stationChangeBlock();
    if (why) return sendJson(res, 409, { error: why });
    const patBusy = patForce === true ? null : await patBusyRefusal('Opening Station Setup');
    if (patBusy) return sendJson(res, 409, patBusy);
    const why2 = stationChangeBlock(); // again: Pat's answer took time (a Stop or a second Change... meanwhile)
    if (why2) return sendJson(res, 409, { error: why2 });
    stationSetupAt = Date.now();
    if (state.formsUpdate) setState({}); // (0.1.10 B) its block now says so
    await patEnd('Station Setup'); // Winlink (Pat): asked above if it was in a session
    let failed;
    try { failed = await startStationSetup(); } catch (err) { failed = err.message; }
    if (failed) {
      stationSetupAt = 0;
      if (state.formsUpdate) setState({});
      addLog('sys', `Station Setup did not start: ${failed}`);
      return sendJson(res, 500, { error: `Station Setup did not start: ${failed}` });
    }
    addLog('sys', 'Station Setup: opening it; Ortoo and the modem stop now.');
    sendJson(res, 202, { ok: true });
  },

  // Settings > Stop Ortoo... (0.1.3 item 8, see "Stop Ortoo from the page"): GET says whether it
  // can run now; POST runs ortoo-stop.ps1 -BoxUnlessClean outside this process, as Change... runs
  // Station Setup: 202 { waitMs, log } (the page's watchdog; Stop's log), 409 with the reason (while
  // our digipeater repeats: { repeating } unless { force: true }), 500 when it did not start.
  'GET /api/stop': (req, res) => { const why = stopBlock(); sendJson(res, 200, { ok: !why, why }); },
  // (modem off) Stop Ortoo's box > Modem off only ({on:false, force}), Turn modem on ({on:true, anyway}).
  'POST /api/modem': async (req, res) => {
    if (!isJsonPost(req)) return sendJson(res, 415, { error: UPDATE_JSON });
    const body = await readBody(req).catch(() => ({}));
    if (!body || typeof body.on !== 'boolean') return sendJson(res, 400, { error: 'Invalid on' });
    const r = await modemPowerRequest(body);
    return sendJson(res, r.status, r.body);
  },
  // (recording level) GET: the page's view (Stop's box, Chat Setup). POST { action }: 'answer' { id, set,
  // always } the question; 'options' { enabled, autoOff, autoOn }; 'forget'; 'lvOpen' / 'lvClose' { id }
  // the Audio Level Check (its tab).
  'GET /api/rxlevel': (req, res) => sendJson(res, 200, rxView()),
  'POST /api/rxlevel': async (req, res) => {
    if (!isJsonPost(req)) return sendJson(res, 415, { error: UPDATE_JSON });
    const r = await rxRequest(await readBody(req).catch(() => ({})));
    return sendJson(res, r.status, r.body);
  },
  'POST /api/stop': async (req, res) => {
    if (!isJsonPost(req)) return sendJson(res, 415, { error: UPDATE_JSON });
    const r = await stopRequest(await readBody(req).catch(() => ({})));
    sendJson(res, r.status, r.body);
  },
  // (p018 step 1) The page opened in Ortoo's own window (/?window=app): its one line.
  // { again: true }: the same window again (a reload, or Ortoo restarted under it): no second line.
  'POST /api/own-window': async (req, res) => {
    if (!isJsonPost(req)) return sendJson(res, 415, { error: UPDATE_JSON });
    const { again } = await readBody(req).catch(() => ({}));
    ownWindowSeen = true;
    if (again !== true) addLog('sys', OWN_WINDOW_TEXT);
    sendJson(res, 200, { ok: true });
  },

  // Help > About Ortoo..., and the guides (see "about, the guides").
  'GET /api/about': (req, res) => sendJson(res, 200, aboutInfo()),
  // Help > Check for updates... (see "Update check").
  'GET /api/update': (req, res) => sendJson(res, 200, updateInfo()),
  'POST /api/update/check': async (req, res) => {
    checkForms('hand'); // (0.1.10 B) newer forms too (its own rules; its answer in state.formsUpdate)
    const why = updateWhy();
    if (why) return sendJson(res, 409, { error: why });
    sendJson(res, 200, { update: await checkForUpdate('hand') });
  },
  // Install { version }: the newer version the last check found (see "update install").
  // Only as JSON: a page of another site can post a form here, never JSON without asking first.
  // The body is read before anything is checked: two requests at once can't both pass the checks.
  'POST /api/update/install': async (req, res) => {
    if (!isJsonPost(req)) return sendJson(res, 415, { error: UPDATE_JSON });
    const { version, patForce } = await readBody(req).catch(() => ({}));
    const why = updateWhy();
    if (why) return sendJson(res, 409, { error: why });
    const busy = updateBlock();
    if (busy) return sendJson(res, 409, { error: busy });
    const u = state.update;
    const l = u && (u.phase === 'result' || u.phase === 'failed') ? u.latest : null;
    if (!l || !l.newer || version !== l.version || !updateAsset) { // updateAsset: the same check's
      return sendJson(res, 400, { error: 'That is not the newer version the last check found: check for updates again.' });
    }
    if (updateAsset.problem) return sendJson(res, 409, { error: updateAsset.problem });
    if (!INSTALLED && !UPDATE_CMD) return sendJson(res, 409, { error: `This copy of ${APP_NAME} runs from a folder: it can't install an update.` });
    // A test address serves test bytes: those never reach the real launcher (and so a real Setup),
    // but in an installed test build with ORTOO_UPDATE_REAL_SETUP=1 (installer-test's end to end).
    if (UPDATE_API_ENV && !UPDATE_CMD && !UPDATE_REAL_SETUP) return sendJson(res, 409, { error: 'ORTOO_UPDATE_API is set (a test address): this copy never runs a Setup, only ORTOO_UPDATE_CMD.' });
    // Winlink (Pat): asked first if it is in a session, then ended. Meanwhile (Pat's answer, its
    // disconnect: up to PAT_DISCONNECT_MS) installPrep holds off a second Install, an update check
    // (it would replace the asset and the state) and Winlink.
    const asset = updateAsset;
    installPrep = true;
    try {
      const patBusy = patForce === true ? null : await patBusyRefusal('Installing the update');
      if (patBusy) return sendJson(res, 409, patBusy);
      await patEnd('the update');
    } finally { installPrep = false; }
    if (updateJob || updateBlock()) return sendJson(res, 409, { error: updateBlock() || 'An update is starting already.' }); // while Pat ended
    sendJson(res, 202, { update: startInstall(asset) });
  },
  // Cancel: stops the download (not once Setup was started); state.update back to the check's result.
  'POST /api/update/cancel': async (req, res) => {
    if (!isJsonPost(req)) return sendJson(res, 415, { error: UPDATE_JSON });
    const job = updateJob;
    if (!job) return sendJson(res, 409, { error: 'No update is being downloaded.' });
    if (job.launched) return sendJson(res, 409, { error: 'Setup has been started: it can no longer be cancelled here.' });
    job.cancelled = true;
    job.ac.abort();
    await job.done;
    if (updateJob === job) updateJob = null;
    setState({ update: job.base });
    debug(`update: install ${job.asset.version}: cancelled`);
    sendJson(res, 200, { update: state.update });
  },
  'GET /help/quick-start': (req, res) => serveGuide('quick-start', res),
  'GET /help/guide': (req, res) => serveGuide('guide', res),

  'GET /api/heard': (req, res) => sendJson(res, 200, heardList()),
  'GET /api/monitor': (req, res) => sendJson(res, 200, monitor),
  // S/N of the current session: the last 60 s of readings both ways (see "S/N reports").
  'GET /api/snr': (req, res) => {
    const s = snrSess;
    const iso = (list) => list.map((r) => ({ at: new Date(r.at).toISOString(), db: r.db }));
    sendJson(res, 200, {
      unprotoSn: unprotoSn,
      session: s ? { peer: s.peer, ortooPeer: s.ortoo, rx: iso(s.rx), rxSmoothed: rxSmoothed(), tx: iso(s.tx) } : null,
    });
  },

  'GET /api/events': (req, res) => {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
    });
    res.write(`event: init\ndata: ${JSON.stringify({ state, log, settings, appName: APP_NAME, deliveries: deliveries.list(), pageId: PAGE_ID })}\n\n`);
    clients.add(res);
    stillPagesChanged();
    const ping = setInterval(() => res.write(': ping\n\n'), 25000);
    req.on('close', () => {
      clearInterval(ping);
      clients.delete(res);
      if (!clients.size) stillPagesChanged();
      // No page left to have the level dialog open (closed without its beacon).
      if (!clients.size && levelHolders.size) { levelHolders.clear(); levelsUpdate('no page open'); }
    });
  },

  // The Audio level check dialog (see "Receive level"): { id, on: true } when it
  // opens and every 2 s while open, { id, on: false } when it closes (also sent
  // as a text/plain beacon on unload). id: the page's own tab id.
  'POST /api/levels': async (req, res) => {
    const { id, on } = await readBody(req);
    if (typeof id !== 'string' || !id || id.length > 64) return sendJson(res, 400, { error: 'Invalid id' });
    if (typeof on !== 'boolean') return sendJson(res, 400, { error: 'Invalid on' });
    levelsHold(id, on);
    sendJson(res, 200, { available: levelsAvailable(), on: levelsOn });
  },

  'POST /api/connect': async (req, res) => {
    const { callsign, via1, via2, force } = await readBody(req);
    const held = stopHeldText() || modemOffText(); if (held) return sendJson(res, 409, { error: held }); // Stop Ortoo from the page (after the body: as Install)
    const target = String(callsign || '').trim().toUpperCase();
    if (!CALLSIGN_RE.test(target)) return sendJson(res, 400, { error: 'Invalid callsign' });
    // Our own call, SSID included (N3LO may call N3LO-5): nothing goes to the modem.
    if (sameCall(target, myCall())) {
      debug(`connect: refused, ${target} is our own call sign; no CONNECT sent`);
      return sendJson(res, 400, { error: ownCallText() });
    }
    // Each Via as Ping checks it (0.1.3 item 3): not a call sign, or our own call: refused, not dropped.
    const vias = [via1, via2].map((v) => String(v || '').trim().toUpperCase()).filter(Boolean);
    for (const v of vias) {
      if (!CALLSIGN_RE.test(v)) {
        debug(`connect: refused, Via ${JSON.stringify(v.slice(0, 20))}; no CONNECT sent`);
        return sendJson(res, 400, { error: 'Invalid callsign' });
      }
      if (sameCall(v, myCall())) {
        debug(`connect: refused, Via ${v} is our own call sign; no CONNECT sent`);
        return sendJson(res, 400, { error: ownCallText() });
      }
    }
    const pathErr = viaPathError(target, vias);
    if (pathErr) {
      debug(`connect: refused, ${target} via ${vias.join(' ')}: ${pathErr}; no CONNECT sent`);
      return sendJson(res, 400, { error: pathErr });
    }
    if (state.vara !== 'online') return sendJson(res, 409, { error: 'Modem not connected' });
    if (state.session !== 'idle') return sendJson(res, 409, { error: 'Already in a session' });
    // No CONNECT … VIA on this modem (VardeFM before 0.3.2). The dialog disables
    // the fields; this catches an older page (stale browser tab) that still sends one.
    if (vias.length && !modemCaps().nativeVia) {
      const m = state.modem;
      const which = m && m.name === 'VardeFM' && m.version ? `VardeFM ${m.version}` : modemName();
      const needs = m && m.name === 'VardeFM' ? ` (needs VardeFM ${VARDEFM_NATIVE_VIA.join('.')}+)` : '';
      const why = `Not calling ${target} via ${vias.join(', ')}: ${which} can't connect via other stations${needs}.`
        + ' To relay a file, use Send File → Via; for chat, connect directly.';
      debug(`connect: refused, Via ${vias.join(' ')} on ${which} (no Via support); no CONNECT sent`);
      addLog('sys', why, { tone: 'fail' });
      return sendJson(res, 409, { error: why });
    }
    const repeating = repeatingRefusal(force, `Connect ${target}`);
    if (repeating) return sendJson(res, 409, repeating);
    varaSend(vias.length
      ? `CONNECT ${settings.callsign} ${target} VIA ${vias.join(' ')}`
      : `CONNECT ${settings.callsign} ${target}`);
    setState({ session: 'connecting', peer: target });
    startCall(target, vias);
    pendingConnect = { target, vias }; // remembered only if this link comes up (onConnected)
    addLog('sys', `Calling ${target}${vias.length ? ` via ${vias.join(', ')}` : ''}…`);
    sendJson(res, 200, { ok: true });
  },

  // Ping (see "Ping"): Connect's refusals in its order, in a ping's words, then the level
  // test and the repeating 409; each a "ping: refused" debug line, no CONNECT sent.
  'POST /api/ping': async (req, res) => {
    const { target: rawTarget, via1, via2, force } = await readBody(req);
    const held = stopHeldText() || modemOffText(); if (held) return sendJson(res, 409, { error: held }); // Stop Ortoo from the page (after the body: as Install)
    const target = String(rawTarget || '').trim().toUpperCase();
    const refuse = (code, error, why = error) => {
      debug(`ping: refused, ${why}; no CONNECT sent`);
      return sendJson(res, code, { error });
    };
    if (!CALLSIGN_RE.test(target)) return refuse(400, 'Invalid callsign', `call sign ${JSON.stringify(target.slice(0, 20))}`);
    if (sameCall(target, myCall())) return refuse(400, ownCallText(), `${target} is our own call sign`);
    const vias = [via1, via2].map((v) => String(v || '').trim().toUpperCase()).filter(Boolean);
    for (const v of vias) {
      if (!CALLSIGN_RE.test(v)) return refuse(400, 'Invalid callsign', `Via ${JSON.stringify(v.slice(0, 20))}`);
      if (sameCall(v, myCall())) return refuse(400, ownCallText(), `Via ${v} is our own call sign`);
    }
    const pathErr = viaPathError(target, vias);
    if (pathErr) return refuse(400, pathErr, `${target} via ${vias.join(' ')}: ${pathErr}`);
    if (state.vara !== 'online') return refuse(409, 'Ping: the modem is not connected.');
    const p = state.peer || '?';
    if (drain || state.session === 'disconnecting') return refuse(409, state.peer ? `Ping: not while the link with ${p} is closing.` : 'Ping: not while the last link is closing.');
    if (state.session === 'connected') return refuse(409, `Ping: not while connected to ${p}. Disconnect first.`);
    if (state.session === 'connecting') return refuse(409, relayJob && relayJob.phase === 'calling' ? `Ping: the queue is calling ${p}.` : `Ping: not while calling ${p}.`);
    if (vias.length && !modemCaps().nativeVia) {
      const m = state.modem;
      const which = m && m.name === 'VardeFM' && m.version ? `VardeFM ${m.version}` : modemName();
      const needs = m && m.name === 'VardeFM' ? ` (needs VardeFM ${VARDEFM_NATIVE_VIA.join('.')}+)` : '';
      return refuse(409, `Not pinging ${target} via ${vias.join(', ')}: ${which} can't connect via other stations${needs}.`, `Via ${vias.join(' ')} on ${which}`);
    }
    if (levelTest || state.levelTest) return refuse(409, 'Ping: not during the level test.');
    const repeating = repeatingRefusal(force, `Ping ${target}`);
    if (repeating) { debug('ping: refused, repeating for other stations; no CONNECT sent'); return sendJson(res, 409, repeating); }
    if (!varaSend(`CONNECT ${settings.callsign} ${target}${vias.length ? ` VIA ${vias.join(' ')}` : ''}`)) return refuse(409, 'Ping: the modem is not connected.', 'the CONNECT could not be sent');
    pingStart(target, vias);
    startCall(target, vias);
    pendingConnect = { target, vias, ping: true }; // the route on CONNECTED; not put in Recent (onConnected)
    addLog('sys', `Pinging ${target}${pingVia(vias)}…`);
    debug(`ping: calling ${target}${pingVia(vias)}; the reply wait once linked ${pingReplyWaitMs(vias.length)} ms`);
    return sendJson(res, 200, { ok: true });
  },

  // Disconnect (link controls): polite. VardeFM, connected: operatorDisconnect
  // (waits for files going and their ACKs, then DISCONNECT with the fallback);
  // already disconnecting: force. {force: true}: Force disconnect. While
  // calling: as Cancel call (ABORT, or the pending cancel). In the drain: as before (DISCONNECT), same answer.
  // A ping's link (measuring): Force disconnect at once (pingForceStop, on-air 12-16 (a)).
  'POST /api/disconnect': async (req, res) => {
    const body = await readBody(req).catch(() => ({}));
    if (body && body.force) return forceEndpoint(res);
    if (state.session === 'idle') return sendJson(res, 409, { error: 'Not connected' });
    if (gentleLink() && state.session === 'connected') return sendJson(res, 200, { ok: true, mode: operatorDisconnect() });
    if (gentleLink()) { forceDisconnect(); return sendJson(res, 200, { ok: true, mode: 'force' }); }
    // Still calling (ours, a ping's or the queue's): as Cancel call (ABORT at once, or the pending
    // cancel once our call is on the air). A DISCONNECT
    // here made the link's end look like a live link's and left the call and its Connect path
    // set (pendingConnect), holding the queue until the next call.
    if (state.session === 'connecting' && !drain) return sendJson(res, 200, { ok: true, mode: cancelCallPressed('Disconnect') });
    afterFileCancel('Disconnect');
    discBy = 'operator';
    varaSend('DISCONNECT');
    setState({ session: 'disconnecting' });
    sendJson(res, 200, { ok: true });
  },

  // Stop as it was (the old main-bar Stop; the page no longer sends it).
  'POST /api/abort': (req, res) => {
    legacyAbort();
    sendJson(res, 200, { ok: true });
  },

  // Cancel call: our call or the queue's, before CONNECTED: ABORT at once, or (VardeFM, our
  // ConnectReq on the air) the pending cancel. Mode 'idle' or 'cancelling'.
  'POST /api/call/cancel': (req, res) => {
    if (state.session !== 'connecting' || drain) return sendJson(res, 409, { error: 'Not calling' });
    // Once our call is on the air: the pending cancel (see there).
    return sendJson(res, 200, { ok: true, mode: cancelCallPressed('Cancel call') });
  },

  // A file's own Stop (its Deliveries row or progress line): only while that file
  // is going either way. Ends the link (a modem can't drop one file): the gap
  // path (ABORT in our ACK slot).
  'POST /api/file/stop': async (req, res) => {
    const body = await readBody(req).catch(() => ({}));
    const id = String((body && body.id) || '');
    const inFlight = !!id && ((txFile && txFile.deliveryId === id) || (rxFile && rxFile.deliveryId === id));
    if (!inFlight || drain || !['connected', 'disconnecting'].includes(state.session)) {
      return sendJson(res, 409, { error: 'That file is not being sent or received now' });
    }
    rxStoppedByUs(); // the file coming in is cut too, whichever row's Stop it was
    if (!gentleLink()) { legacyAbort(); return sendJson(res, 200, { ok: true }); }
    if (stopping && stopping.deliveryId === id) return sendJson(res, 200, { ok: true, mode: closingMode() });
    if (state.session === 'disconnecting') return sendJson(res, 409, { error: 'The link is already closing: use Force disconnect' });
    afterFileCancel('Stop');
    if (linkEnd) linkEnd.stop = linkEnd.stop || 'Stop'; // a file of ours cut off: "Cancelled" (linkEndClassify)
    gentleStop({ by: 'file-stop', deliveryId: id, path: 'file-stop' });
    sendJson(res, 200, { ok: true, mode: closingMode() });
  },

  'POST /api/send': async (req, res) => {
    const { text } = await readBody(req);
    const msg = cleanChatText(String(text || '').replace(/[\r\n]+/g, ' '), 'send').trim();
    if (!msg) return sendJson(res, 400, { error: 'Empty message' });
    if (!linkReady()) return sendJson(res, 409, { error: 'No active link' });
    sendLine(msg);
    afterFileTouch();
    addLog('tx', msg, { peer: state.peer });
    sendJson(res, 200, { ok: true });
  },

  // CQ: connected → "CQ DE <call> K" over the data link to that station;
  // otherwise an AX.25 UI frame to "CQ", no info, on the KISS port
  // (vardeUiFrame), through the Vias if any. The CQ dialog sends via1 / via2
  // (even ""): they are the path, checked as Broadcast's, and once it has gone
  // they are the Broadcast Vias. With neither key, the saved Broadcast Vias.
  'POST /api/cq': async (req, res) => {
    const read = await readBody(req).catch(() => ({}));
    const held = stopHeldText() || modemOffText(); if (held) return sendJson(res, 409, { error: held }); // Stop Ortoo from the page (after the body: as Install)
    const body = read && typeof read === 'object' ? read : {};
    const given = Object.hasOwn(body, 'via1') || Object.hasOwn(body, 'via2');
    if (linkReady()) {
      // Via 1 / Via 2 come from the CQ dialog, opened with no link: a link that has come up
      // since must not turn its Send CQ into a CQ to the one linked station (review 1).
      if (given) {
        return sendJson(res, 409, { error: `Linked with ${state.peer} now: this CQ was not sent. Close this and press CQ again to send it to ${state.peer} only.` });
      }
      const text = `CQ DE ${settings.callsign} K`;
      sendLine(text);
      afterFileTouch();
      addLog('tx', text, { peer: state.peer });
      return sendJson(res, 200, { ok: true, via: 'link' });
    }
    if (state.session !== 'idle') {
      return sendJson(res, 409, { error: linkBusyText() });
    }
    if (!kissUsable()) return sendJson(res, 409, { error: noKissText() });
    let vias = cleanVias(settings.broadcastVias);
    if (given) {
      const fields = viasFromFields(body.via1, body.via2);
      if (fields.error) return sendJson(res, 400, { error: fields.error });
      if (fields.vias.some((v) => sameCall(v, myCall()))) {
        return sendJson(res, 400, { error: 'Your own callsign can\'t be a Via' });
      }
      vias = fields.vias;
    }
    let frame;
    try {
      frame = vardeUiFrame('CQ', settings.callsign, Buffer.alloc(0), vias);
    } catch (err) {
      return sendJson(res, 400, { error: err.message });
    }
    const repeating = repeatingRefusal(body.force, 'CQ'); // after the frame: the box only for what would go
    if (repeating) return sendJson(res, 409, repeating);
    debug(`KISS > CQ${vias.length ? ` via ${vias.join(',')}` : ''} ${frame.length} bytes: ${frame.toString('hex')}`);
    kissTx(frame);
    if (vias.length) addLog('sys', `CQ sent via ${vias.join(', ')}`);
    addLog('tx', `CQ DE ${settings.callsign}`, { peer: null, via: 'cqframe', digis: vias.length ? vias : undefined });
    if (given) keepBroadcastVias(vias);
    return sendJson(res, 200, { ok: true, via: 'kiss', digis: vias });
  },

  // Level test bursts (see "Level test bursts"): { id: <the dialog's tab id>, action: 'start',
  // seconds: 15 | 30 | 60 } or { id, action: 'stop' } (any tab).
  'POST /api/leveltest': async (req, res) => {
    const { id, action, seconds, force } = await readBody(req);
    if (typeof id !== 'string' || !id || id.length > 64) return sendJson(res, 400, { error: 'Invalid id' });
    if (action === 'stop') {
      const running = !!levelTest;
      levelTestStop('you clicked Stop');
      return sendJson(res, 200, { ok: true, running });
    }
    if (action !== 'start') return sendJson(res, 400, { error: 'Invalid action' });
    const held = stopHeldText() || modemOffText(); if (held) return sendJson(res, 409, { error: held }); // Stop Ortoo from the page
    if (!LEVELTEST_SECONDS.includes(seconds)) return sendJson(res, 400, { error: 'Invalid seconds: 15, 30 or 60' });
    if (levelTest) return sendJson(res, 409, { error: 'A level test is running already.' });
    const no = levelTestRefusal();
    if (no) return sendJson(res, 409, { error: no });
    // A call sign no frame can carry: refused now, not after a 200 (review 5).
    try { vardeUiFrame('ALL', settings.callsign, Buffer.from(`Level test 1/2 from ${myCall()}`, 'utf8')); } catch (err) { return sendJson(res, 400, { error: err.message }); }
    const repeating = repeatingRefusal(force, 'level test');
    if (repeating) return sendJson(res, 409, repeating);
    levelsHold(id, true); // its dialog is open: the start is a keepalive too
    const lt = levelTestStart(id, seconds);
    return sendJson(res, 200, { ok: true, total: lt.total });
  },

  // Broadcast: each non-empty line of the message is sent as its own
  // packet/message, nothing in between. A line too long for one packet/message
  // is split between words into several.
  'POST /api/broadcast': async (req, res) => {
    const { text, via1, via2, force } = await readBody(req);
    const held = stopHeldText() || modemOffText(); if (held) return sendJson(res, 409, { error: held }); // Stop Ortoo from the page (after the body: as Install)
    // Refuse a bad Via instead of quietly sending the frame without it.
    const fields = viasFromFields(via1, via2);
    if (fields.error) return sendJson(res, 400, { error: fields.error });
    const { vias } = fields;
    const body = String(text || '').replace(/\r\n?/g, '\n');
    const lines = cleanChatText(body, 'broadcast').split('\n').map((l) => l.replace(/\s+/g, ' ').trim()).filter(Boolean);
    if (!lines.length) return sendJson(res, 400, { error: 'Empty message' });
    if (body.length > MAX_BROADCAST) return sendJson(res, 400, { error: `Message too long (max ${MAX_BROADCAST} characters)` });
    const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

    // No link: unconnected AX.25 UI broadcast to ALL through the KISS port.
    if (!linkReady()) {
      if (state.vara === 'online' && state.session !== 'idle') {
        return sendJson(res, 409, { error: linkBusyText() });
      }
      if (!kissUsable()) return sendJson(res, 409, { error: noKissText() });
      const linePackets = lines.map((l) => splitUtf8(l, UI_MAX_INFO)); // ≤77 bytes each
      const contentCount = linePackets.reduce((n, p) => n + p.length, 0);
      if (contentCount > MAX_UI_PACKETS) {
        return sendJson(res, 400, { error: `Too long for an unconnected broadcast: ${plural(contentCount, 'packet')} (max ${MAX_UI_PACKETS}, each up to ${UI_MAX_INFO} bytes).` });
      }
      // Each entry: { text, label } — label is what the debug log shows for it.
      const wire = linePackets.flatMap((pkts, li) => pkts.map((p, pi) => ({
        text: p,
        label: `BROADCAST line ${li + 1}/${lines.length}`
          + `${pkts.length > 1 ? `, packet ${pi + 1}/${pkts.length}` : ''}: ${p}`,
      })));
      let frames;
      try {
        if (vias.some((v) => sameCall(v, myCall()))) {
          throw new Error('Your own callsign can\'t be a Via');
        }
        frames = wire.map((w) => vardeUiFrame('ALL', settings.callsign, Buffer.from(w.text, 'utf8'), vias));
      } catch (err) {
        return sendJson(res, 400, { error: err.message });
      }
      // Asked last, so the box comes only for what would go (review 4).
      const repeating = repeatingRefusal(force, 'Broadcast');
      if (repeating) return sendJson(res, 409, repeating);
      const summary = `${plural(lines.length, 'line')} = ${plural(contentCount, 'packet')}`;
      debug(`BROADCAST to ALL: ${summary}`);
      frames.forEach((fr, i) => {
        debug(wire[i].label);
        debug(`KISS > ${fr.length} bytes: ${fr.toString('hex')}`);
        kissTx(fr);
      });
      if (vias.length) countOwnBroadcast(frames); // "Broadcast repeated by …: n of m packets"
      keepBroadcastVias(vias); // CQ's path too
      const viaText = vias.length ? `, via ${vias.join(', ')}` : '';
      addLog('sys', `Broadcast to ALL: ${summary} via KISS (unconnected)${viaText}`);
      addLog('tx', lines.join('\n'), { peer: null, via: 'broadcast', digis: viaText ? vias : undefined });
      return sendJson(res, 200, { ok: true, lines: lines.length, packets: contentCount, via: 'kiss' });
    }

    // Connected: each line as its own data-link message ("<count> <text>");
    // a line over PAGE_SIZE characters goes as several messages.
    const lineMsgs = lines.map((l) => paginate(l));
    const msgCount = lineMsgs.reduce((n, m) => n + m.length, 0);
    lineMsgs.forEach((msgs) => msgs.forEach((m) => sendLine(m)));
    afterFileTouch();
    addLog('sys', `Broadcast to ${state.peer}: ${plural(lines.length, 'line')} = ${plural(msgCount, 'message')}`);
    addLog('tx', lines.join('\n'), { peer: state.peer });
    sendJson(res, 200, { ok: true, lines: lines.length, packets: msgCount, via: 'link' });
  },

  // Headers: X-Filename, and with store-and-forward
  // (modem without Via) X-To, X-Via1, X-Via2. Connected to To with no Via:
  // sent at once on that link, as always. Otherwise the file is queued: Ortoo
  // calls the first hop itself (or uses the link if it is with that station).
  'POST /api/sendfile': async (req, res) => {
    const held = stopHeldText() || modemOffText(); if (held) return sendJson(res, 409, { error: held }); // Stop Ortoo from the page
    // Not during a ping (R1): its link closes at once on Disconnect and would cut the file.
    if (pingJob) return sendJson(res, 409, { error: `Not while pinging ${pingJob.target}.` });
    const header = (k) => { try { return decodeURIComponent(req.headers[k] || '').trim().toUpperCase(); } catch { return ''; } };
    const to = header('x-to') || (state.session === 'connected' ? state.peer : '');
    const vias = [header('x-via1'), header('x-via2')].filter(Boolean);
    const queued = !(linkReady() && !vias.length && sameCall(to, state.peer));

    if (queued) {
      if (!CALLSIGN_RE.test(to)) return sendJson(res, 400, { error: to ? `Invalid callsign: ${to}` : 'Enter the station to send to (To)' });
      const bad = vias.find((v) => !CALLSIGN_RE.test(v));
      if (bad) return sendJson(res, 400, { error: `Invalid Via callsign: ${bad}` });
      const hops = [...vias, to];
      if (sameCall(to, myCall())) return sendJson(res, 400, { error: ownCallText() });
      if (vias.some((h) => sameCall(h, myCall()))) return sendJson(res, 400, { error: 'Your own callsign can\'t be a Via' });
      if (new Set(hops).size !== hops.length) return sendJson(res, 400, { error: 'To, Via 1 and Via 2 must all be different stations' });
      if (state.session !== 'idle' && !sameCall(state.peer, hops[0])) {
        // Linked, To another station: the same words as Send File's note (public/app.js).
        const relayHint = state.session === 'connected' && !sameCall(to, state.peer);
        return sendJson(res, 409, { error: relayHint
          ? `You're linked with ${state.peer}. To relay to ${to}, make ${state.peer} Via 1, or disconnect first.`
          : `Linked with ${state.peer}. Disconnect first, or send through ${state.peer} (Via 1).` });
      }
      // A call to come (not on the link with Via 1 / To): asked while repeating. X-Force: 1 = Send anyway.
      if (state.session === 'idle') {
        const repeating = repeatingRefusal(req.headers['x-force'] === '1', `Send File to ${to}`);
        if (repeating) return sendJson(res, 409, repeating);
      }
    } else {
      if (!linkReady()) return sendJson(res, 409, { error: 'No active link' });
      if (txFile) return sendJson(res, 409, { error: `Still sending ${txFile.name}` });
    }

    let rawName = '';
    try { rawName = decodeURIComponent(req.headers['x-filename'] || ''); } catch { /* bad encoding */ }
    if (!rawName.trim()) return sendJson(res, 400, { error: 'Missing filename' });
    const name = safeFilename(rawName);

    let data;
    uploads++;
    try { data = await readRaw(req, MAX_SEND_FILE); } finally { uploads--; }
    if (!data.length) return sendJson(res, 400, { error: 'File is empty' });
    { const held2 = stopHeldText(); if (held2) return sendJson(res, 409, { error: held2 }); } // Stop answered during the upload

    if (queued) {
      const safeName = name.replace(/#/g, '_'); // as encodeFileFrame() names it on the air
      const localPath = saveSentCopy(safeName, data);
      queueOwnFile({ name: safeName, data, to, vias, localPath, forced: !!state.digiActive && req.headers['x-force'] === '1' });
      return sendJson(res, 200, { ok: true, queued: true });
    }
    if (!linkReady()) return sendJson(res, 409, { error: 'Link dropped during upload' });

    const { safeName, frame } = encodeFileFrame(name, data);
    debug(`file "${safeName}": ${data.length} bytes, ${frame.length} on the wire after compression`);
    if (snrSess && snrSess.helloTimer) snrHelloNow('our file goes'); // the held hello first
    debugData('>', frame);
    dataSock.write(frame);

    // An exact copy of the sent bytes in <downloadDir>Sent (same duplicate
    // naming as received files), for the quick view and Open folder. A copy
    // that can't be saved doesn't stop the send.
    const localPath = saveSentCopy(safeName, data);

    const dl = deliveries.add({ dir: 'tx', peer: state.peer, name: safeName, size: data.length, path: localPath, status: 'sending' });
    // size = bytes on the wire (what VARA's BUFFER counts down); origSize for display.
    txFile = { name: safeName, size: frame.length, origSize: data.length, crc: zlib.crc32(data), sawBuffer: false, deliveryId: dl.id };
    // VardeFM: what Retry now needs if this send is stopped (parkTxFile).
    Object.assign(txFile, { data, peer: state.peer, digis: [...(state.route || [])] });
    // Should VARA never report its buffer filling (tiny file drained between
    // reports), don't leave the transfer hanging forever.
    txFile.fallback = setTimeout(() => { if (txFile && !txFile.sawBuffer && state.buffer === 0) finishTxFile(); }, 15000);

    afterFileTouch();
    setState({ transfer: { direction: 'tx', name: safeName, size: frame.length, done: 0 } });
    addLog('sys', `Sending file ${safeName} (${fmtBytes(data.length)}, ${fmtBytes(frame.length)} compressed) to ${state.peer}…`, sentRef(dl.id, safeName));
    sendJson(res, 200, { ok: true });
  },

  'GET /api/settings': (req, res) => sendJson(res, 200, settings),

  'POST /api/settings': async (req, res) => {
    const body = await readBody(req);
    const next = { ...settings };
    if (body.callsign !== undefined) {
      const cs = String(body.callsign).trim().toUpperCase();
      if (!CALLSIGN_RE.test(cs)) return sendJson(res, 400, { error: 'Invalid callsign' });
      next.callsign = cs;
    }
    if (body.varaHost !== undefined) next.varaHost = String(body.varaHost).trim() || '127.0.0.1';
    for (const k of ['varaCmdPort', 'varaDataPort']) {
      if (body[k] !== undefined) {
        const n = Number(body[k]);
        if (!Number.isInteger(n) || n < 1 || n > 65535) return sendJson(res, 400, { error: `Invalid ${k}` });
        next[k] = n;
      }
    }
    if (body.listen !== undefined) next.listen = Boolean(body.listen);
    if (body.autoDisconnectAfterFile !== undefined) next.autoDisconnectAfterFile = Boolean(body.autoDisconnectAfterFile);
    if (body.checkUpdates !== undefined) next.checkUpdates = Boolean(body.checkUpdates);
    if (body.saveLog !== undefined) next.saveLog = Boolean(body.saveLog);
    if (body.relayFiles !== undefined) next.relayFiles = Boolean(body.relayFiles);
    if (body.relayBroadcasts !== undefined) next.relayBroadcasts = Boolean(body.relayBroadcasts);
    if (body.modem !== undefined) {
      if (!MODEM_CHOICES.includes(body.modem)) return sendJson(res, 400, { error: 'Invalid modem' });
      next.modem = body.modem;
    }
    if (body.kissHost !== undefined) next.kissHost = String(body.kissHost).trim() || '127.0.0.1';
    if (body.kissPort !== undefined) {
      const n = Number(body.kissPort);
      if (!Number.isInteger(n) || n < 1 || n > 65535) return sendJson(res, 400, { error: 'Invalid KISS port' });
      next.kissPort = n;
    }
    if (body.downloadDir !== undefined) {
      const dir = String(body.downloadDir).trim();
      if (!dir || !path.isAbsolute(dir)) return sendJson(res, 400, { error: 'Download folder must be a full path' });
      next.downloadDir = dir;
    }
    if (body.fontSize !== undefined) {
      const n = Number(body.fontSize);
      if (!FONT_SIZES.includes(n)) return sendJson(res, 400, { error: 'Invalid font size' });
      next.fontSize = n;
    }
    if (body.colorTheme !== undefined) {
      if (!COLOR_THEMES.includes(body.colorTheme)) return sendJson(res, 400, { error: 'Invalid colour theme' });
      next.colorTheme = body.colorTheme;
    }
    for (const k of ['customBg', 'customText']) {
      if (body[k] !== undefined) {
        if (!HEX_COLOR_RE.test(String(body[k]))) return sendJson(res, 400, { error: `Invalid ${k} colour` });
        next[k] = String(body[k]).toLowerCase();
      }
    }
    if (body.broadcastVias !== undefined) next.broadcastVias = cleanVias(body.broadcastVias);
    if (body.showDeliveries !== undefined) next.showDeliveries = Boolean(body.showDeliveries);
    // (p018 step 1) How Start Ortoo opens Ortoo: 'window' (its own, Edge's app mode) or 'browser';
    // missing = window (Start reads it from settings.json). stillRunningBox: the box when the last
    // window closes (missing = on).
    if (body.openIn !== undefined) {
      if (!OPEN_IN.includes(body.openIn)) return sendJson(res, 400, { error: 'Invalid Open Ortoo in' });
      next.openIn = body.openIn;
    }
    if (body.stillRunningBox !== undefined) {
      if (typeof body.stillRunningBox !== 'boolean') return sendJson(res, 400, { error: 'Invalid stillRunningBox' });
      next.stillRunningBox = body.stillRunningBox;
    }
    if (body.deliveriesWidthPct !== undefined) {
      const n = Math.round(Number(body.deliveriesWidthPct) * 10) / 10;
      if (!Number.isFinite(n)) return sendJson(res, 400, { error: 'Invalid Deliveries width' });
      next.deliveriesWidthPct = Math.min(DELIVERIES_WIDTH_PCT.max, Math.max(DELIVERIES_WIDTH_PCT.min, n));
    }
    if (body.deliveriesHeightPct !== undefined) {
      const n = Math.round(Number(body.deliveriesHeightPct) * 10) / 10; // as deliveriesWidthPct
      if (!Number.isFinite(n)) return sendJson(res, 400, { error: 'Invalid Deliveries height' });
      next.deliveriesHeightPct = Math.min(DELIVERIES_HEIGHT_PCT.max, Math.max(DELIVERIES_HEIGHT_PCT.min, n));
    }
    // (p018 round 2) the Comms monitor shown; its and On frequency's heights (null: the usual size)
    if (body.showMonitor !== undefined) {
      if (typeof body.showMonitor !== 'boolean') return sendJson(res, 400, { error: 'Invalid showMonitor' });
      next.showMonitor = body.showMonitor;
    }
    // (p019 B) On frequency shown (the top bar's On Frequency, or the x in its header); missing = shown,
    // as stillRunningBox: not in the defaults, so a settings.json from before has none.
    if (body.showOnFreq !== undefined) {
      if (typeof body.showOnFreq !== 'boolean') return sendJson(res, 400, { error: 'Invalid showOnFreq' });
      next.showOnFreq = body.showOnFreq;
    }
    for (const [k, what] of [['onFreqHeightPct', 'On frequency height'], ['monitorHeightPct', 'Comms monitor height']]) {
      if (body[k] === undefined) continue;
      if (body[k] === null) { next[k] = null; continue; }
      const n = Math.round(Number(body[k]) * 10) / 10;
      if (!Number.isFinite(n) || n < PANEL_HEIGHT_PCT.min || n > PANEL_HEIGHT_PCT.max) return sendJson(res, 400, { error: `Invalid ${what}` });
      next[k] = n;
    }

    // Font size / colour / Broadcast Vias don't affect the modem: save, but leave it alone.
    if (Object.keys(body).every((k) => QUIET_KEYS.includes(k))) {
      settings = next;
      try { saveSettings(settings); } catch (err) { return sendJson(res, 500, { error: `Could not save: ${err.message}` }); }
      broadcast('settings', settings);
      return sendJson(res, 200, settings);
    }

    // A Modem change reconnects, so detection and capabilities are applied afresh.
    const linkChanged = ['varaHost', 'varaCmdPort', 'varaDataPort', 'modem'].some((k) => next[k] !== settings[k]);
    const kissChanged = ['kissHost', 'kissPort'].some((k) => next[k] !== settings[k]);
    const logSwitchedOn = !settings.saveLog && next.saveLog;
    // The day's log file is held open: let it go when it is no longer written
    // there, so the folder (a USB stick, say) can be renamed or removed.
    const logLetGo = !next.saveLog || next.downloadDir !== settings.downloadDir;
    settings = next;
    if (logLetGo) heldClose(chatLogFile);
    if (!settings.autoDisconnectAfterFile) afterFileCancel('setting turned off');
    try { saveSettings(settings); } catch (err) { return sendJson(res, 500, { error: `Could not save: ${err.message}` }); }
    broadcast('settings', settings);
    if (logSwitchedOn) writeLogHeader();
    if (kissChanged && state.modem) { kissProblemShown = ''; connectKiss(); }

    if (linkChanged) {
      connectVara();
    } else if (state.vara === 'online') {
      varaSend(`MYCALL ${settings.callsign}`);
      sendListen();
      setState({ mycall: settings.callsign });
    }
    addLog('sys', 'Settings saved');
    sendJson(res, 200, settings);
  },

  // Winlink (Pat) (see "Winlink (Pat)"): Settings' pat.exe, checked; only from this computer's page.
  // Winlink (Pat): Settings' pat.exe (null: none yet); nextStart: Pat runs from another one.
  'GET /api/pat': (req, res) => sendJson(res, 200, { path: settings.patPath || null, nextStart: patNextStart(), saved: patSaved(), get: patGetInfo(), ready: patReady, gone: patExeGone() }),
  // Get Pat for me (see "Get Pat for me"): 202 { get }; 409 while one runs, or while Ortoo stops.
  'POST /api/pat/get': async (req, res) => {
    const refused = patRefusal(req);
    if (refused) return sendJson(res, refused[0], { error: refused[1] });
    await readBody(req).catch(() => ({}));
    const held = stopHeldText() || stationSetupHeldText() || (updateJob || installPrep ? `An update is starting: ${APP_NAME} stops in a moment.` : '');
    if (held) return sendJson(res, 409, { error: held });
    if (patGetting()) return sendJson(res, 409, { error: 'Pat is being downloaded already.' });
    const g = { job: { ac: new AbortController(), cancelled: false, stalled: false }, phase: 'downloading', done: 0, total: null, error: null };
    patGet = g;
    patReady = null;
    runPatGet(g);
    sendJson(res, 202, { get: patGetInfo() });
  },
  // Cancel (or, after a failure, put away its text): get back to null, nothing kept.
  'POST /api/pat/get/cancel': async (req, res) => {
    const refused = patRefusal(req);
    if (refused) return sendJson(res, refused[0], { error: refused[1] });
    await readBody(req).catch(() => ({}));
    if (patGet && (patGet.phase === 'unpacking' || patGet.phase === 'checking')) return sendJson(res, 409, { error: 'Pat is being set up: a moment.' });
    if (patGet && patGet.phase === 'downloading') {
      patGet.job.cancelled = true;
      patGet.job.ac.abort();
      debug('pat: get: cancelled');
    }
    patGet = null;
    sendJson(res, 200, { get: null });
  },
  'POST /api/pat/path': async (req, res) => {
    const refused = patRefusal(req);
    if (refused) return sendJson(res, refused[0], { error: refused[1] });
    const { path: p } = await readBody(req).catch(() => ({}));
    const r = await setPatPath(p);
    sendJson(res, r.status, r.body);
  },

  // Winlink (Pat): Browse for pat.exe...: the picked file checked and saved as POST /api/pat/path;
  // { path: null } (and timedOut) when nothing was picked.
  'POST /api/pat/browse': async (req, res) => {
    const refused = patRefusal(req);
    if (refused) return sendJson(res, refused[0], { error: refused[1] });
    await readBody(req).catch(() => ({}));
    if (process.platform !== 'win32' && !process.env.ORTOO_TEST_PAT_PICK) return sendJson(res, 501, { error: 'Browse is only available on Windows' });
    if (pickerOpen) return sendJson(res, 409, { error: 'A picker is already open' });
    pickerOpen = true;
    try {
      const picked = await pickPatExe();
      if (!picked.path) return sendJson(res, 200, { path: null, ...(picked.timedOut ? { timedOut: true } : {}) });
      const r = await setPatPath(picked.path);
      sendJson(res, r.status, r.body);
    } catch (err) {
      sendJson(res, 500, { error: `Could not open the picker: ${err.message}` });
    } finally {
      pickerOpen = false;
    }
  },
  // Winlink (Pat): our Pat, found or started: { url, port }; 409 { needPath, releases } without a
  // usable pat.exe; 500 with why it did not start (Pat's last line).
  'POST /api/pat/open': async (req, res) => {
    const refused = patRefusal(req);
    if (refused) return sendJson(res, refused[0], { error: refused[1] });
    const { config } = await readBody(req).catch(() => ({})); // config: Pat's settings page (Settings > Winlink (Pat)...)
    const held = stopHeldText() || stationSetupHeldText() || (updateJob || installPrep ? `An update is starting: ${APP_NAME} stops in a moment.` : '');
    if (held) return sendJson(res, 409, { error: held });
    try {
      if (!patOpening) patOpening = patOpen().finally(() => { patOpening = null; });
      const { port } = await patOpening;
      sendJson(res, 200, { url: `http://127.0.0.1:${port}/ui${config !== true && patSaved() ? '' : '/config'}`, port }); // not saved once: Pat's settings page
    } catch (err) {
      if (err.needPath) return sendJson(res, 409, { error: err.message, needPath: true, releases: PAT_RELEASES_URL });
      addLog('sys', err.message);
      sendJson(res, 500, { error: err.message });
    }
  },

  // Opens a native folder picker (Settings > Change…); replies { type: 'folder-picked', path } (path null if cancelled), or
  // with timedOut: true after PICK_FOLDER_TIMEOUT_MS. Doesn't change settings —
  // the dialog's Save button does that.
  'POST /api/pick-folder': async (req, res) => {
    if (process.platform !== 'win32') return sendJson(res, 501, { error: 'Folder picker is only available on Windows' });
    if (pickerOpen) return sendJson(res, 409, { error: 'A folder picker is already open' });
    const { current } = await readBody(req);
    pickerOpen = true;
    try {
      const picked = await pickFolder(typeof current === 'string' ? current : settings.downloadDir);
      if (picked.timedOut) debug(`folder picker: no answer in ${PICK_FOLDER_TIMEOUT_MS / 1000} s; closed`);
      sendJson(res, 200, { type: 'folder-picked', path: picked.path, ...(picked.timedOut ? { timedOut: true } : {}) });
    } catch (err) {
      sendJson(res, 500, { error: `Could not open folder picker: ${err.message}` });
    } finally {
      pickerOpen = false;
    }
  },

  'POST /api/clear': (req, res) => {
    log.length = 0;
    broadcast('clear', {});
    sendJson(res, 200, { ok: true });
  },

  // ------------------------------------------------- Deliveries panel --

  'GET /api/deliveries': (req, res) => sendJson(res, 200, deliveries.list()),

  // (p018 round 3, P6) The Deliveries search: today's list and the older day files (deliveries.js
  // search). q: words; station: a call (exact); dir: both | rx | tx; days: today | 7 | all.
  'GET /api/deliveries/search': (req, res) => {
    const p = new URL(req.url, 'http://x').searchParams;
    const dir = p.get('dir') || 'both';
    const days = p.get('days') || 'today';
    if (!['both', 'rx', 'tx'].includes(dir)) return sendJson(res, 400, { error: 'dir: both, rx or tx' });
    if (!['today', '7', 'all'].includes(days)) return sendJson(res, 400, { error: 'days: today, 7 or all' });
    return sendJson(res, 200, deliveries.search({ q: String(p.get('q') || '').slice(0, 200), station: String(p.get('station') || '').slice(0, 20), dir, days, forms: formsRegistry() }));
  },

  // Store-and-forward queue: what is waiting (ours and relayed), and Cancel.
  'GET /api/relay': (req, res) => sendJson(res, 200, {
    items: relay.items().map(({ id, kind, own, msgid, origin, dest, nextHop, prevHop, name, size, attempts, nextAt, status, deliveryId, lastError }) => (
      { id, kind, own, msgid, origin, dest, nextHop, prevHop, name, size, attempts, nextAt, status, deliveryId, lastError })),
    job: relayJob ? { id: relayJob.item.id, phase: relayJob.phase } : null,
  }),

  'POST /api/relay/cancel': async (req, res) => {
    const { id } = await readBody(req);
    const err = cancelQueued(String(id || ''));
    if (err) return sendJson(res, 409, { error: err });
    return sendJson(res, 200, { ok: true });
  },
  'POST /api/relay/retry': async (req, res) => {
    const { id } = await readBody(req);
    const held = stopHeldText() || stationSetupHeldText() || (state.modemOff ? MODEM_OFF_QUEUE_TEXT : ''); if (held) return sendJson(res, 409, { error: held }); // Stop Ortoo from the page, Change... (after the body: as Install)
    const err = retryQueued(String(id || ''));
    if (err) return sendJson(res, 409, { error: err });
    return sendJson(res, 200, { ok: true });
  },

  // Forms viewer registry (the data folder's and the app's forms.json): which form shows which JSON.
  // (0.1.10 A) also updated (the form's FORM_UPDATED: V10 alone no longer tells two V10s apart) and
  // formVersion (a form whose JSON has no "form", DYFI: what its "form_version" starts with).
  'GET /api/forms': (req, res) => sendJson(res, 200, formsRegistry().map(({ form, name, file, version, token, updated, formVersion, listed }) => ({ form, name, file, version, token, updated, formVersion, listed }))),
  // (0.1.10 B) Install the newer forms the last check found ({ set }): see "Forms update". Only as
  // JSON; the body is read before anything is checked. 200 { text } (the toast) or 502 { error }.
  'POST /api/forms/install': async (req, res) => {
    if (!isJsonPost(req)) return sendJson(res, 415, { error: UPDATE_JSON });
    const { set } = await readBody(req).catch(() => ({}));
    const why = formsWhy();
    if (why) return sendJson(res, 409, { error: why });
    if (formsJob) return sendJson(res, 409, { error: 'The newer forms are installing already.' });
    if (!formsOffer || set !== formsOffer.list.set) return sendJson(res, 400, { error: 'Those are not the newer forms the last check found: check for updates again.' });
    const busy = formsInstallBlock();
    if (busy) return sendJson(res, 409, { error: busy });
    try { return sendJson(res, 200, { text: await installForms() }); } catch (err) { return sendJson(res, 502, { error: err.message }); }
  },

  // (p018 round 3, P4) A filled form's JSON, from Ortoo's own page (foreignOrigin refuses the form's
  // sandboxed window and other sites), into Documents\Ortoo\Filled forms: the form's own file name
  // made safe, never over a file there (" (1)", as received files), the text as it came.
  'POST /api/forms/save': async (req, res) => {
    const { name, text } = await readBody(req);
    if (typeof text !== 'string' || !text) return sendJson(res, 400, { error: 'No form data' });
    if (Buffer.byteLength(text) > FILLED_FORM_MAX) return sendJson(res, 400, { error: `The form is over ${FILLED_FORM_MAX / 1024} kB` });
    try { JSON.parse(text); } catch { return sendJson(res, 400, { error: 'The form data is not JSON' }); }
    const slow = testSaveDelayMs(); // tests only (a slow disk)
    if (slow) await new Promise((r) => setTimeout(r, slow));
    let fname = safeFilename(String(name || 'form'));
    if (!/\.json$/i.test(fname)) fname += '.json';
    const dir = filledFormsDir();
    try {
      fs.mkdirSync(dir, { recursive: true });
      for (;;) {
        const p = uniquePath(dir, fname);
        try {
          fs.writeFileSync(p, text, { flag: 'wx' });
          debug(`forms: filled form saved: ${p} (${Buffer.byteLength(text)} bytes)`);
          return sendJson(res, 200, { ok: true, name: path.basename(p), path: p, folder: dir });
        } catch (err) { if (err.code !== 'EEXIST') throw err; }
      }
    } catch (err) {
      debug(`forms: could not save the filled form in ${dir}: ${err.message}`);
      return sendJson(res, 500, { error: `Could not save it in ${dir}: ${err.message}` });
    }
  },
  // Explorer with a saved form selected: only a file in Filled forms.
  'POST /api/forms/show-folder': async (req, res) => {
    const { name } = await readBody(req);
    const n = String(name || '');
    const p = path.join(filledFormsDir(), n);
    let file = false;
    try { file = fs.statSync(p).isFile(); } catch { /* not there */ }
    if (!n || n === '.' || n === '..' || path.basename(n) !== n || !file) return sendJson(res, 404, { error: `Not in Filled forms: ${n}` });
    showInExplorer(p, 'forms');
    return sendJson(res, 200, { ok: true });
  },
  // (p018 fix2) The Forms menu's Open Filled forms folder: the folder made if it is not there yet, then
  // opened in Explorer.
  'POST /api/forms/open-folder': async (req, res) => {
    const dir = filledFormsDir();
    try { fs.mkdirSync(dir, { recursive: true }); } catch (err) { return sendJson(res, 500, { error: `Could not make ${dir}: ${err.message}` }); }
    debug(`forms: open the folder ${dir}`);
    showInExplorer(dir, 'forms', false);
    return sendJson(res, 200, { ok: true, folder: dir });
  },

  // alert() from a form frame: debug log only. The text comes from the
  // (untrusted) received file's page, so it is never shown in the UI.
  'POST /api/forms/alert': async (req, res) => {
    const { text, file } = await readBody(req);
    const clean = (s, n) => String(s ?? '').replace(/[\x00-\x1f\x7f]+/g, ' ').slice(0, n);
    debug(`form alert (${clean(file, 120)}): ${clean(text, 300)}`);
    sendJson(res, 200, { ok: true });
  },

  // Explorer with the received file selected. Only paths recorded in the
  // Deliveries list are opened; the path reaches PowerShell in an environment
  // variable, like the folder picker, so it can't inject code.
  'POST /api/deliveries/open-folder': async (req, res) => {
    const { id } = await readBody(req);
    const e = deliveries.find(String(id || '')); // (p018 round 3) an older day's row too (the search)
    if (!e || !e.path) return sendJson(res, 404, { error: 'No saved file for this entry' });
    if (!fs.existsSync(e.path)) return sendJson(res, 404, { error: `File not found: ${e.path}` });
    debug(`deliveries: open folder for ${e.path}`);
    showInExplorer(e.path, 'deliveries');
    sendJson(res, 200, { ok: true });
  },

  // Quick view: the file's text (JSON pretty-printed by the page), read from
  // the path recorded for this entry only.
  'GET /api/deliveries/view': (req, res) => {
    const e = deliveries.find(new URL(req.url, 'http://x').searchParams.get('id') || ''); // an older day's row too
    if (!e || !e.path) return sendJson(res, 404, { error: 'The file\'s location is not known' });
    let buf;
    try {
      const fd = fs.openSync(e.path, 'r');
      try {
        const size = fs.fstatSync(fd).size;
        buf = Buffer.alloc(Math.min(size, VIEW_MAX_BYTES));
        fs.readSync(fd, buf, 0, buf.length, 0);
        buf.size = size;
      } finally { fs.closeSync(fd); }
    } catch (err) {
      return sendJson(res, 404, { error: err.code === 'ENOENT' ? `File not found: ${e.path}` : err.message });
    }
    const binary = buf.subarray(0, 8192).includes(0);
    sendJson(res, 200, {
      name: e.name,
      path: e.path,
      size: buf.size,
      truncated: buf.size > buf.length,
      binary,
      text: binary ? '' : buf.toString('utf8'),
    });
  },
};

const VIEW_MAX_BYTES = 2 * 1024 * 1024;
const SELECT_IN_EXPLORER_PS = 'Start-Process -FilePath explorer.exe -ArgumentList (\'/select,"\' + $env:ORTOO_SELECT + \'"\')';
const OPEN_IN_EXPLORER_PS = 'Start-Process -FilePath explorer.exe -ArgumentList (\'"\' + $env:ORTOO_SELECT + \'"\')';
// Explorer with this file selected (Deliveries' Open folder, a saved form's Show folder), or with
// select false this folder opened (fix2: Open Filled forms folder). The path reaches PowerShell in an
// environment variable, so it can't inject code. ORTOO_EXPLORER_CMD (tests only): a node script run
// with the path in Explorer's place.
function showInExplorer(p, what, select = true) {
  const fake = process.env.ORTOO_EXPLORER_CMD;
  const [cmd, argv, env] = fake
    ? [process.execPath, [fake, p], process.env]
    : ['powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', select ? SELECT_IN_EXPLORER_PS : OPEN_IN_EXPLORER_PS], { ...process.env, ORTOO_SELECT: p }];
  execFile(cmd, argv, { env, windowsHide: true }, (err) => { if (err) debug(`${what}: open folder failed: ${err.message}`); });
}
// (p018 round 3) Filled forms: Documents\Ortoo\Filled forms, the real Documents as for Received's
// default (ORTOO_DOCUMENTS from the launcher, wherever Documents was moved). At most 256 kB a form.
const FILLED_FORM_MAX = 256 * 1024;
// ORTOO_FORM_SAVE_DELAY_FILE (tests only): a file holding how many ms a save waits (a slow disk).
function testSaveDelayMs() {
  const f = process.env.ORTOO_FORM_SAVE_DELAY_FILE;
  if (!f) return 0;
  try { return Math.min(30000, parseInt(fs.readFileSync(f, 'utf8'), 10) || 0); } catch { return 0; }
}
const filledFormsDir = () => path.join(process.env.ORTOO_DOCUMENTS || path.join(os.homedir(), 'Documents'), 'Ortoo', 'Filled forms');

function serveStatic(req, res) {
  let rel = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (rel === '/') rel = '/index.html';
  const file = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!file.startsWith(PUBLIC_DIR)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, buf) => {
    if (err) { res.writeHead(404); return res.end('Not found'); }
    // no-cache: a reload after an update always gets the new page.
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(buf);
  });
}

// Requests that change something must come from Ortoo's own page. readBody()
// accepts any Content-Type, so without this a web page in the same browser,
// or a received form shown in the sandboxed viewer (Origin "null"), could
// POST e.g. /api/send as a "simple" text/plain request. Clients that send no
// Origin at all (curl, test tools) are not browsers and are let through.
function foreignOrigin(req) {
  const origin = req.headers.origin;
  if (origin === undefined) return false;
  try { return new URL(origin).host !== req.headers.host; } catch { return true; } // includes "null"
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const pathname = url.pathname;
  const key = `${req.method} ${pathname}`;
  if (req.method !== 'GET' && req.method !== 'HEAD' && foreignOrigin(req)) {
    debug(`refused ${key} from origin ${req.headers.origin}`);
    return sendJson(res, 403, { error: 'Forbidden' });
  }
  if (req.method === 'GET' && pathname.startsWith('/forms/view/')) return serveForm(pathname.slice('/forms/view/'.length), url.searchParams.get('form'), res);
  if (req.method === 'GET' && pathname.startsWith('/forms/new/')) return serveForm(pathname.slice('/forms/new/'.length), url.searchParams.get('form'), res, true);
  const handler = routes[key];
  if (!handler) {
    if (req.method === 'GET') return serveStatic(req, res);
    return sendJson(res, 404, { error: 'Not found' });
  }
  try {
    await handler(req, res);
  } catch (err) {
    if (!res.headersSent) sendJson(res, 400, { error: err.message });
  }
});

// Start on HTTP_PORT (3000 unless settings/PORT say otherwise); if a port is
// taken, try the next one up, so a busy port never stops the app starting.
// The port actually used is printed and written to the debug log.
const MAX_PORT_TRIES = 20;

function failStart(message) {
  console.error(`[http] ${message}`);
  process.exit(1);
}

function listenFrom(port, triesLeft) {
  // Explicit listening/error handlers, each removing the other: a callback
  // passed to listen() would stay registered after a failed attempt and fire
  // (with the wrong port) when a later attempt succeeds.
  const onListen = () => {
    server.off('error', onError);
    server.on('error', (err) => console.error(`[http] ${err.message}`));
    onListening(port);
  };
  const onError = (err) => {
    server.off('listening', onListen);
    if (err.code === 'EADDRINUSE' && triesLeft > 1) {
      console.log(`[http] port ${port} is in use, trying ${port + 1}`);
      server.close();
      return listenFrom(port + 1, triesLeft - 1);
    }
    failStart(err.code === 'EADDRINUSE'
      ? `Could not find a free local port for ${APP_NAME} (tried ${MAX_PORT_TRIES} ports). Close other programs and try again.`
      : `${APP_NAME} could not start its local server: ${err.message}`);
  };
  server.once('listening', onListen);
  server.once('error', onError);
  server.listen(port, '127.0.0.1');
}

// <data>\port.txt = "<port> <pid>": how the Start script (bin\ortoo-start.ps1)
// finds the port this server got. Removed on shutdown if it is still ours; a
// stale one (after a kill) is replaced at the next start.
const PORT_FILE = path.join(path.dirname(SETTINGS_PATH), 'port.txt');
const portFileText = (port) => `${port} ${process.pid}\r\n`;
let portFileWritten = null;

function writePortFile(port) {
  const tmp = `${PORT_FILE}.tmp`;
  try {
    fs.writeFileSync(tmp, portFileText(port));
    fs.renameSync(tmp, PORT_FILE);
    portFileWritten = portFileText(port);
  } catch (err) {
    debug(`port file: could not write ${PORT_FILE}: ${err.message}`);
    console.warn(`[http] could not write ${PORT_FILE}: ${err.message}`);
  }
}

function removePortFile() {
  if (!portFileWritten) return;
  try {
    if (fs.readFileSync(PORT_FILE, 'utf8') === portFileWritten) fs.unlinkSync(PORT_FILE);
  } catch { /* gone already, or unreadable: leave it */ }
}

function onListening(port) {
  writePortFile(port);
  console.log(`${APP_NAME} v${APP_VERSION} running at http://localhost:${port}`);
  debug(`---- ${APP_NAME} server start (pid ${process.pid}, node ${process.version}) ----`);
  debug(`http: listening on 127.0.0.1:${port}${port !== HTTP_PORT ? ` (port ${HTTP_PORT} was busy)` : ''}`);
  debug(`settings: ${SETTINGS_PATH}`);
  scheduleStartupUpdateCheck();
  formsSetStartup(); // (0.1.10 B) forms-k6oli tidied and checked, then its check
  scheduleStartupFormsCheck();
  debug(`Modem: host=${settings.varaHost} cmdPort=${settings.varaCmdPort} dataPort=${settings.varaDataPort} `
    + `callsign=${settings.callsign}`);
  debug(`debug log: ${DEBUG_LOG}`);
  // Every file this server writes is under one of these two folders.
  const where = `files: settings, debug log, Deliveries and relay queue in ${path.dirname(SETTINGS_PATH)}; `
    + `received files, Sent\\ and Logs\\ in ${settings.downloadDir}`;
  console.log(where);
  debug(where);
  writeLogHeader(); // before any connection messages reach the log file
  startupUpdateResult(); // an update that just ran: its one line
  pruneUpdates();
  // KISS is started (or not) after modem detection: see finishDetection().
  relayQueueChanged(); // the page's count of queued relay items
  if (state.modemOff) addLog('sys', MODEM_OFF_START_TEXT); // (modem off) kept over this restart
  connectVara();
  rxAtStart(); // (recording level) Ortoo takes the radio back
  setInterval(pumpRelay, RELAY_TICK_MS);
}

listenFrom(HTTP_PORT, MAX_PORT_TRIES);

// ---------------------------------------------------------------- shutdown --

function shutdown(why) {
  debug(`shutdown (${why})`);
  shuttingDown = true;
  if (stillTimer) { clearTimeout(stillTimer); stillTimer = null; }
  stillClose('shutdown');
  removePortFile();
  if (reconnectTimer) clearTimeout(reconnectTimer);
  if (state.session !== 'idle') varaSend('DISCONNECT');
  for (const res of clients) res.end();
  clearTimeout(kissRetry);
  if (kissSock) { kissSock.removeAllListeners(); kissSock.on('error', () => {}); kissSock.destroy(); kissSock = null; }
  teardownVara();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1500).unref();
}

process.on('SIGINT', shutdown);   // Ctrl+C
process.on('SIGTERM', shutdown);
if (process.platform === 'win32') {
  process.on('SIGHUP', shutdown);   // the console window closed (X)
  process.on('SIGBREAK', shutdown); // Ctrl+Break
}
