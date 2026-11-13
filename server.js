// Ortoo server — bridges the VARA FM modem (TCP command + data ports)
// to a browser UI over HTTP + Server-Sent Events. No external dependencies.
//
// Run standalone:  node server.js   → http://localhost:3000
// Under Electron:  forked by main.js (settings path passed via ORTOO_SETTINGS)

'use strict';

const http = require('http');
const net = require('net');
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const zlib = require('zlib');
const { createDeliveries } = require('./deliveries');

// ---------------------------------------------------------------- settings --

// The app's display name and version come from package.json (productName is
// the ONE place the name is defined).
const PKG = (() => { try { return require('./package.json'); } catch { return {}; } })();
const APP_NAME = PKG.productName || PKG.name || 'app';
const APP_VERSION = PKG.version || '?';

const SETTINGS_PATH = process.env.ORTOO_SETTINGS || path.join(__dirname, 'settings.json');

const DEFAULT_SETTINGS = {
  callsign: 'N0CALL',
  varaHost: '127.0.0.1',
  varaCmdPort: 8300,
  varaDataPort: 8301,
  httpPort: 3000,
  listen: true,
  varaMode: 'VARA FM',
  modem: 'auto',          // auto (detect with VERSION) | VARA FM | VardeFM
  kissHost: 'localhost',
  kissPort: 8100,
  saveLog: true,
  autoDisconnectAfterFile: false,
  downloadDir: 'C:\\VARA FM',
  // Message display (Settings → Font Size / Colour). These and showDeliveries
  // are taken from settings.default.json (below); the values here are only
  // used if that file is missing or unreadable.
  fontSize: 16,
  colorTheme: 'dark-blue',
  customBg: '#000000',
  customText: '#ffffff',
  // Connect dialog → Recent: last successful outgoing connects, newest first
  recentPaths: [],        // [{ target, vias: [] }]
  // Broadcast dialog → Via 1 / Via 2 (also the digipeater path for CQ)
  broadcastVias: [],      // up to 2 callsigns
  // Deliveries panel (menu bar → Deliveries): shown or not, and its width in %
  // of the window. null = not set yet: the client sets 35 (or converts the
  // pixel width deliveriesWidth that older versions saved, if 30% or more).
  showDeliveries: true,
  deliveriesWidthPct: null,
};

// One source of truth for the default look: settings.default.json (what new
// installs start with). deliveriesWidthPct is not taken from it: null here
// is what lets the client convert an older pixel width once.
const DEFAULT_LOOK_KEYS = { fontSize: 'number', colorTheme: 'string', customBg: 'string', customText: 'string', showDeliveries: 'boolean' };
try {
  const file = JSON.parse(fs.readFileSync(path.join(__dirname, 'settings.default.json'), 'utf8'));
  for (const [k, type] of Object.entries(DEFAULT_LOOK_KEYS)) {
    if (typeof file[k] === type) DEFAULT_SETTINGS[k] = file[k];
  }
} catch (err) {
  console.warn(`[settings] could not read settings.default.json (${err.message}); using built-in display defaults`);
}

const VARA_MODES = ['VARA HF', 'VARA FM', 'VARA SAT'];
// Settings → Modem. "auto" detects the modem from its VERSION reply at connect.
const MODEM_CHOICES = ['auto', 'VARA FM', 'VardeFM'];
// What each modem's host interface supports. VardeFM has no KISS port, answers
// WRONG to LISTEN CQ and CONNECT … VIA, and doesn't implement CQFRAME.
// ackInSession: received files are confirmed over the ARQ link itself
// (\x01ACK / \x01NACK, see "in-session file confirmation") instead of a KISS
// broadcast. Only on VardeFM, where every peer runs this app.
const MODEM_CAPS = {
  'VARA FM': { kiss: true, listenCq: true, cqframe: true, via: true, ackInSession: false },
  VardeFM: { kiss: false, listenCq: false, cqframe: false, via: false, ackInSession: true },
};
// In-session confirmation (VardeFM): how long a sender waits for the
// receiver's \x01ACK/\x01NACK after the file has left the modem buffer, and how
// long a receiver with auto-disconnect on waits after its ACK before
// disconnecting itself (normally the sender disconnects first).
const CONFIRM_TIMEOUT_MS = 30000;
const RX_AUTO_DISCONNECT_FALLBACK_MS = 15000;
// Must match FONT_SIZES / THEMES in public/app.js.
const FONT_SIZES = [10, 11, 12, 14, 16, 18, 20];
const COLOR_THEMES = ['black', 'white', 'dark-green', 'dark-blue', 'solarized-dark', 'monokai', 'dracula', 'nord', 'gruvbox-dark', 'custom'];
const HEX_COLOR_RE = /^#[0-9a-f]{6}$/i;
const DISPLAY_KEYS = ['fontSize', 'colorTheme', 'customBg', 'customText'];
// Defined here (not with the HTTP routes) because loadSettings() uses it at startup.
const CALLSIGN_RE =/^[A-Z0-9]{3,7}(-\d{1,2})?$/i;
// Settings saved without touching the modem (no MYCALL/LISTEN resend, no "Settings saved" line).
const QUIET_KEYS = [...DISPLAY_KEYS, 'broadcastVias', 'showDeliveries', 'deliveriesWidthPct'];
const DELIVERIES_WIDTH_PCT = { min: 15, max: 70 };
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
const MAX_SEND_FILE = 1024 * 1024;        // 1 MB — VARA FM is slow; bigger files take many minutes
const MAX_RECV_FILE = 10 * 1024 * 1024;   // refuse absurd incoming lengths
const MAX_BROADCAST = 20000;
const FILE_PREFIX_RE = /^(\d{1,9})#/;

function loadSettings() {
  try {
    const raw = JSON.parse(fs.readFileSync(SETTINGS_PATH, 'utf8'));
    const s = { ...DEFAULT_SETTINGS, ...raw };
    s.recentPaths = (Array.isArray(s.recentPaths) ? s.recentPaths : [])
      .filter((p) => p && typeof p.target === 'string')
      .map((p) => ({ target: p.target, vias: Array.isArray(p.vias) ? p.vias.map(String) : [] }));
    s.broadcastVias = cleanVias(s.broadcastVias);
    if (!MODEM_CHOICES.includes(s.modem)) s.modem = 'auto';
    return s;
  } catch (err) {
    if (err.code !== 'ENOENT') console.warn(`[settings] could not read ${SETTINGS_PATH}: ${err.message}`);
    return { ...DEFAULT_SETTINGS };
  }
}

// Broadcast Vias: uppercased, trimmed, valid callsigns only, at most 2.
function cleanVias(list) {
  return (Array.isArray(list) ? list : [])
    .map((v) => String(v || '').trim().toUpperCase())
    .filter((v) => CALLSIGN_RE.test(v))
    .slice(0, MAX_BROADCAST_VIAS);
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
  ptt: false,
  busy: false,
  buffer: 0,
  transfer: null,         // { direction: 'tx'|'rx', name, size, done }
  varaError: null,        // plain-language reason the modem link is down
  kiss: 'offline',        // VARA KISS port (unconnected broadcasts): offline | connecting | online
  modem: null,            // { name, label, how: detected|manual|assumed, caps } once the link is up
};

// Capabilities of the connected modem (before detection: the Settings choice, else VARA FM).
function modemCaps() {
  if (state.modem) return state.modem.caps;
  return MODEM_CAPS[settings.modem] || MODEM_CAPS['VARA FM'];
}
function modemName() {
  return state.modem ? state.modem.name : 'this modem';
}

const MAX_LOG = 500;
const log = []; // { id, ts, kind: 'rx'|'tx'|'sys', text, peer? }
let logId = 0;

const clients = new Set(); // SSE responses

function broadcast(event, data) {
  const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of clients) res.write(payload);
}

function setState(patch) {
  Object.assign(state, patch);
  broadcast('state', state);
}

function addLog(kind, text, extra = {}) {
  const entry = { id: ++logId, ts: Date.now(), kind, text, ...extra };
  log.push(entry);
  if (log.length > MAX_LOG) log.shift();
  broadcast('log', entry);
  writeLogFile(entry);
  return entry;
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

// Appends one line to that day's log file. A failure is reported once (console
// and the on-screen log) until a write succeeds again; it never throws.
let logWarningInProgress = false;
function appendLogLine(day, line) {
  if (logWarningInProgress) return; // the warning's own addLog(): don't retry the write
  try {
    const dir = path.join(settings.downloadDir, 'Logs');
    fs.mkdirSync(dir, { recursive: true });
    fs.appendFileSync(path.join(dir, `${APP_NAME}-${day}.log`), `${line}\r\n`);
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

// Native Windows folder dialog via PowerShell. The starting folder is passed in
// an environment variable rather than spliced into the script, so no path can
// inject PowerShell code.
const PICK_FOLDER_PS = `
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName System.Windows.Forms
$owner = New-Object System.Windows.Forms.Form -Property @{ TopMost = $true; ShowInTaskbar = $false }
$dlg = New-Object System.Windows.Forms.FolderBrowserDialog
$dlg.Description = 'Choose where ${APP_NAME} saves received files'
$dlg.ShowNewFolderButton = $true
if ($env:ORTOO_START_DIR -and (Test-Path -LiteralPath $env:ORTOO_START_DIR)) { $dlg.SelectedPath = $env:ORTOO_START_DIR }
if ($dlg.ShowDialog($owner) -eq [System.Windows.Forms.DialogResult]::OK) { [Console]::Out.Write($dlg.SelectedPath) }
$owner.Dispose()
`;

let pickerOpen = false;

function pickFolder(startDir) {
  return new Promise((resolve, reject) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-STA', '-ExecutionPolicy', 'Bypass', '-Command', PICK_FOLDER_PS],
      { env: { ...process.env, ORTOO_START_DIR: startDir || '' }, windowsHide: true, encoding: 'utf8' },
      (err, stdout) => (err ? reject(err) : resolve(stdout.trim() || null)),
    );
  });
}

// -------------------------------------------------------------- VARA link --

let cmdSock = null;
let dataSock = null;
let reconnectTimer = null;
let cmdBuf = '';
let dataBuf = Buffer.alloc(0);
let rxFile = null; // { name, size, got, chunks }
let txFile = null; // { name, size, sawBuffer, fallback }

let lastCmd = '';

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

function debug(msg) {
  const line = `[${new Date().toISOString()}] ${msg}`;
  console.log(line);
  try { fs.appendFileSync(DEBUG_LOG, line + '\r\n'); } catch { /* not fatal */ }
}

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
      return `Connection refused at ${where}. Nothing is accepting connections there. `
        + 'VARA FM only serves ONE program at a time: close VARA Chat (or Winlink/any other app using VARA), '
        + 'and check the port numbers in VARA FM → Settings → TCP Ports.';
    case 'ETIMEDOUT':
      return `No answer from ${where} within ${CONNECT_TIMEOUT_MS / 1000} s. Check the modem host address and firewall.`;
    case 'ENOTFOUND':
    case 'EAI_AGAIN':
      return `Modem host "${host}" could not be found. Check the modem host in Settings.`;
    case 'ECONNRESET':
      return `The modem reset the ${which} connection at ${where}. The modem may have been closed, or another program took over its TCP link.`;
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
    addLog('sys', `${text} Retrying every ${RETRY_MS / 1000} s…`);
  }
}

function varaSend(cmd) {
  if (!cmdSock || state.vara !== 'online') {
    debug(`CMD not sent (link ${state.vara}): ${cmd}`);
    return false;
  }
  lastCmd = cmd;
  if (/^(CQFRAME|CONNECT) /i.test(cmd)) { lastOwnTxAt = Date.now(); ownTxPending = true; }
  debug(`CMD > ${cmd.length > 200 ? cmd.slice(0, 200) + '…' : cmd}`);
  cmdSock.write(cmd + '\r', 'utf8');
  return true;
}

function scheduleReconnect() {
  if (reconnectTimer) return;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connectVara();
  }, RETRY_MS);
}

function teardownVara() {
  if (drain) finishDrain('VARA link closed'); // no waiting: the data socket is going away
  clearTimeout(replyWatchdog);
  clearTimeout(detectTimer);
  detecting = false;
  if (cmdSock) { cmdSock.removeAllListeners(); cmdSock.on('error', () => {}); cmdSock.destroy(); cmdSock = null; }
  if (dataSock) { dataSock.removeAllListeners(); dataSock.on('error', () => {}); dataSock.destroy(); dataSock = null; }
  cmdBuf = '';
  dataBuf = Buffer.alloc(0);
  abortTransfers('VARA link closed');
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
  teardownVara();
  attempt++;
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
    debug(`${which} socket ${err ? `error: ${err.code || ''} ${err.message}` : 'closed by VARA'} (link was ${state.vara})`);
    teardownVara();
    setState({ vara: 'offline', session: 'idle', peer: null, ptt: false, busy: false });
    if (wasOnline) lastReportedProblem = ''; // a fresh drop is always worth showing
    reportProblem(err ? explain(err, which, host, port)
      : `The modem closed the ${which} connection (${host}:${port}). The modem may have been closed, or another program took over its TCP link.`);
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

// LISTEN CQ = accept incoming connections AND report decoded CQ frames
// ("CQFRAME <src> …" on the command port). LISTEN ON accepts connections but
// suppresses CQ reports. If this VARA build rejects LISTEN CQ, the WRONG
// handler falls back to LISTEN ON so incoming calls still work.
let listenCqUnsupported = false;

function sendListen() {
  if (!settings.listen) return varaSend('LISTEN OFF');
  if (!modemCaps().listenCq) {
    debug(`LISTEN CQ is not supported by ${modemName()}; sending LISTEN ON`);
    return varaSend('LISTEN ON');
  }
  varaSend(listenCqUnsupported ? 'LISTEN ON' : 'LISTEN CQ');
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
  setState({ varaError: null });
  debug(`attempt #${attempt}: command and data ports up; sending VERSION (waiting up to ${DETECT_TIMEOUT_MS / 1000} s)`);
  detecting = true;
  lastCmd = 'VERSION';
  debug('CMD > VERSION');
  cmdSock.write('VERSION\r', 'utf8');
  clearTimeout(detectTimer);
  detectTimer = setTimeout(() => {
    debug(`no VERSION reply within ${DETECT_TIMEOUT_MS / 1000} s`);
    finishDetection(null);
  }, DETECT_TIMEOUT_MS);
}

// "VERSION VardeFM 0.3.1" / "VERSION VARA FM v4.4.0" → { name, label }; null if unrecognised.
function classifyVersion(line) {
  const label = line.replace(/^VERSION\s+/i, '').trim();
  if (/^VardeFM\b/i.test(label)) return { name: 'VardeFM', label };
  if (/^VARA\b/i.test(label)) return { name: 'VARA FM', label };
  return null;
}

// found: classifyVersion() result, or null (no/unknown VERSION reply).
function finishDetection(found) {
  if (!detecting) return;
  detecting = false;
  clearTimeout(detectTimer);

  let modem;
  if (settings.modem !== 'auto') {
    // Manual choice in Settings wins; the reply is only logged.
    modem = { name: settings.modem, label: found && found.name === settings.modem ? found.label : settings.modem, how: 'manual' };
    debug(`modem: ${settings.modem} chosen in Settings (VERSION reply: ${found ? found.label : 'none'})`);
  } else if (found) {
    modem = { ...found, how: 'detected' };
  } else {
    modem = { name: 'VARA FM', label: 'VARA FM', how: 'assumed' };
  }
  modem.caps = { ...MODEM_CAPS[modem.name] };
  debug(`modem: ${modem.name} (${modem.how}) "${modem.label}", capabilities ${JSON.stringify(modem.caps)}`);

  setState({ vara: 'online', mycall: settings.callsign, varaError: null, modem });
  const noCq = !modem.caps.kiss && !modem.caps.cqframe;
  addLog('sys', modem.how === 'assumed'
    ? `Connected to modem at ${linkAddr} (type unknown, assuming VARA FM)`
    : `Connected to ${modem.label} at ${linkAddr}${noCq ? ' (CQ and unconnected Broadcast not available)' : ''}`);
  for (const line of heldNotes) showModemNote(line);
  heldNotes = [];

  gotCmdReply = false; // the watchdog below is about MYCALL, not the VERSION exchange
  varaSend(`MYCALL ${settings.callsign}`);
  sendListen();
  applyKissCaps();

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

// KISS only for modems that have a KISS port; otherwise no connection, no retries, no message.
function applyKissCaps() {
  if (modemCaps().kiss) {
    if (state.kiss === 'offline') connectKiss();
    return;
  }
  clearTimeout(kissRetry);
  if (kissSock) { kissSock.removeAllListeners(); kissSock.on('error', () => {}); kissSock.destroy(); kissSock = null; }
  if (state.kiss !== 'offline') setState({ kiss: 'offline' });
  debug(`KISS: not used (${modemName()} has no KISS port)`);
}

// Unsolicited modem status lines (e.g. VARA FM's "MISSING SOUNDCARD"): each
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

function handleVaraLine(line) {
  if (line !== 'IAMALIVE') debug(`CMD < ${line}`);
  const [word, ...rest] = line.split(/\s+/);
  if (detecting) {
    const w = word.toUpperCase();
    if (w === 'VERSION') return finishDetection(classifyVersion(line));
    if (w === 'OK' || w === 'WRONG') return; // answers VERSION, not MYCALL
  }
  switch (word.toUpperCase()) {
    case 'CONNECTED':
      onConnected(rest);
      break;
    case 'DISCONNECTED':
      ownTxPending = false;
      startDrain(); // finalized by finishDrain() once the data port goes quiet
      break;
    case 'PTT':
      setState({ ptt: (rest[0] || '').toUpperCase() === 'ON' });
      break;
    case 'BUSY':
      setState({ busy: (rest[0] || '').toUpperCase() === 'ON' });
      break;
    case 'BUFFER':
      onBuffer(Number(rest[0]) || 0);
      break;
    case 'PENDING':
      // Debug log only: the message display shows a call once it is actually
      // CONNECTED. VARA also sends PENDING/CANCELPENDING around our own CQ and
      // our own outgoing CONNECT, so tell those apart for the log.
      debug(ownTxPending && Date.now() - lastOwnTxAt < OWN_TX_WINDOW_MS
        ? 'PENDING belongs to our own CQ/CONNECT'
        : 'PENDING: incoming call detected (not shown until connected)');
      break;
    case 'CANCELPENDING':
      debug('CANCELPENDING: pending call did not complete (not shown)');
      ownTxPending = false;
      break;
    case 'WRONG': {
      if (lastCmd === 'LISTEN CQ') {
        listenCqUnsupported = true;
        addLog('sys', 'This modem does not support LISTEN CQ, so CQs from other stations will not be shown. Using LISTEN ON (incoming calls still accepted).');
        varaSend('LISTEN ON');
        break;
      }
      if (/^CONNECT /i.test(lastCmd) && state.session === 'connecting') {
        // Don't stay stuck on "connecting": no CONNECTED/DISCONNECTED will follow.
        pendingConnect = null;
        ownTxPending = false;
        setState({ session: 'idle', peer: null });
        addLog('sys', 'Modem rejected the connect request');
        break;
      }
      const shown = lastCmd.length > 60 ? lastCmd.slice(0, 60) + '…' : lastCmd;
      addLog('sys', `Modem rejected the command${shown ? `: ${shown}` : ''}`);
      break;
    }
    case 'VERSION':
      debug('VERSION reply after modem detection finished; ignored');
      break;
    case 'CQFRAME': {
      // A CQ frame from another station was decoded (needs LISTEN CQ):
      //   CQFRAME <Source> [Digi1 Digi2]  (VARA FM)    CQFRAME <Source> <BW>  (VARA HF)
      const [src, ...more] = rest;
      const digis = more.filter((t) => !/^\d+$/.test(t)); // drop an HF bandwidth figure
      if (src) logCq(src, digis, '');
      break;
    }
    case 'OK':
    case 'IAMALIVE':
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


// Send one line of text. A typed line that happens to look like a file header
// gets a leading space so the far end doesn't mistake it for a file.
// ------------------------------------------------- VARA Chat text framing --
//
// VARA Chat frames each text message as  "<count> <text>"  with no line ending,
// e.g. "4 test" (captured from VARA Chat in the debug log). <count> is the
// message length in characters, counted like Windows/.NET String.Length
// (UTF-16 units: an emoji counts as 2). The text itself is UTF-8.
//
// The count tells the receiver exactly where a message ends; files use "#"
// after the count instead of a space, so the two can't be confused.

function sendLine(text) {
  const buf = Buffer.from(`${text.length} ${text}`, 'utf8');
  debugData('>', buf);
  dataSock.write(buf);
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

// After we send CQFRAME/CONNECT, VARA answers with its own PENDING (and later
// CANCELPENDING). ownTxPending marks that expected PENDING so it isn't shown as
// an incoming call; the window is a safety net if CANCELPENDING never comes.
const OWN_TX_WINDOW_MS = 10000;
let lastOwnTxAt = 0;
let ownTxPending = false;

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

function rememberPath({ target, vias }) {
  const same = (p) => p.target === target && p.vias.length === vias.length && p.vias.every((v, i) => v === vias[i]);
  const prev = settings.recentPaths || [];
  if (prev.length && same(prev[0])) return; // already first: nothing changes
  settings = {
    ...settings,
    recentPaths: [{ target, vias: [...vias] }, ...prev.filter((p) => !same(p))].slice(0, MAX_RECENT_PATHS),
  };
  try { saveSettings(settings); } catch (err) { debug(`recent paths: could not save settings: ${err.message}`); }
  broadcast('settings', settings);
}

function onConnected(tokens) {
  const { calls, digis, bw } = parseConnected(tokens);
  const outgoing = state.session === 'connecting';
  if (drain) finishDrain('new link'); // finish the old link before this one replaces it
  const peer = pickPeer(calls) || 'UNKNOWN';
  ownTxPending = false;

  // Fresh link: drop anything left over from a previous one.
  dataBuf = Buffer.alloc(0);
  abortTransfers('new link', { sendNack: false });

  setState({ session: 'connected', peer, buffer: 0 });
  // Outgoing: the digis are the path we called through, already usable to call
  // back. Incoming: they are the caller's path to us, so the return path is reversed.
  if (peer !== 'UNKNOWN') recordHeard(peer, outgoing ? digis : [...digis].reverse(), null);
  if (outgoing && pendingConnect && pendingConnect.target === peer) rememberPath(pendingConnect);
  pendingConnect = null;
  const extra = [digis.length ? `via ${digis.join(' ')}` : '', bw ? `(${bw})` : ''].filter(Boolean).join(' ');
  const via = digis.length ? ` via ${digis.join(' ')}` : ''; // bandwidth goes to the debug log only
  addLog('sys', outgoing
    ? `Connected to ${peer}${extra ? ` ${extra}` : ''}`
    : `Incoming connection from ${peer}${via}. Link established`);
  debug(`link up: ${outgoing ? 'outgoing' : 'incoming'} peer=${peer} calls=[${calls}] digis=[${digis}] bw=${bw}`);
}

// Incoming data, in order of preference:
//   "<length>#<deflate>"      file (VARA Chat format): exactly <length> bytes
//   "<count> <text>"          text message: exactly <count> chars, prefix stripped
//   anything else             plain text, split on CR / LF / CR LF
// The text itself is displayed exactly as received (UTF-8).
// Leftovers with no ending are shown once the link goes quiet.
const PARTIAL_FLUSH_MS = 1000;        // unframed text with no line ending
const FRAMED_WAIT_MS = 5000;          // "<count> " message whose text hasn't all arrived
let partialTimer = null;

function flushPartial() {
  partialTimer = null;
  if (rxFile || !dataBuf.length) return;
  let text = dataBuf.toString('utf8');
  dataBuf = Buffer.alloc(0);
  const pm = PREFIX_RE.exec(text);
  if (pm) {
    debug(`framed message shorter than its count (${pm[1]}); showing what arrived`);
    text = text.slice(pm[0].length);
  }
  if (text.startsWith('\x01')) { debug(`CTRL < incomplete control message dropped: ${JSON.stringify(text)}`); return; }
  if (text.trim()) addLog('rx', text.replace(/[\r\n]+$/, ''), { peer: state.peer });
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
  drain = { peer: state.peer, active: state.session !== 'idle', startedAt: Date.now(), bytes: 0 };
  drain.quietTimer = setTimeout(() => finishDrain('quiet'), DRAIN_QUIET_MS);
  drain.maxTimer = setTimeout(() => finishDrain('time limit'), DRAIN_MAX_MS);
  debug(`DISCONNECTED: draining data port (peer=${drain.peer || 'none'}, `
    + `${rxFile ? `file in progress ${rxFile.got} of ${rxFile.size} bytes` : 'no file in progress'}, `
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

  if (rxFile) {
    const f = rxFile;
    rxFile = null;
    addLog('sys', `File ${partialFileName(f)} incomplete: received ${f.got} of ${f.size} bytes, discarded`);
    deliveries.update(f.deliveryId, { name: partialFileName(f), status: 'incomplete' });
    if (d.peer) sendFileAck('NACK', d.peer, `(${fmtBytes(f.got)} of ${fmtBytes(f.size)})`, 'INCOMPLETE');
  }
  clearTimeout(partialTimer);
  if (dataBuf.length) flushPartial(); // shown with the peer still attached

  abortTransfers('link disconnected');
  dataBuf = Buffer.alloc(0);
  if (d.active) addLog('sys', `Disconnected${d.peer ? ` from ${d.peer}` : ''}`);
  setState({ session: 'idle', peer: null, buffer: 0 });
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

function onDataData(chunk) {
  if (drain) {
    drain.bytes += chunk.length;
    clearTimeout(drain.quietTimer);
    drain.quietTimer = setTimeout(() => finishDrain('quiet'), DRAIN_QUIET_MS);
    debug(`DATA < ${chunk.length} bytes during drain (${drain.bytes} so far)`);
  }
  if (!rxFile) debugData('<', chunk);
  clearTimeout(partialTimer);
  dataBuf = dataBuf.length ? Buffer.concat([dataBuf, chunk]) : chunk;

  while (dataBuf.length) {
    if (rxFile) {
      const take = Math.min(rxFile.size - rxFile.got, dataBuf.length);
      rxFile.chunks.push(dataBuf.subarray(0, take));
      rxFile.got += take;
      dataBuf = dataBuf.subarray(take);
      if (rxFile.got >= rxFile.size) finishRxFile();
      else setState({ transfer: { direction: 'rx', name: rxFile.name, size: rxFile.size, done: rxFile.got } });
      continue;
    }

    const head = dataBuf.subarray(0, 12).toString('latin1');

    // "<length>#": a file — the next <length> bytes are its DEFLATE payload.
    const fm = FILE_PREFIX_RE.exec(head);
    if (fm) {
      const len = Number(fm[1]);
      dataBuf = dataBuf.subarray(fm[0].length);
      if (len > MAX_RECV_FILE) {
        addLog('sys', `Incoming file too large (${fmtBytes(len)}); ignored`);
        continue;
      }
      startRxFile(len);
      continue;
    }

    // "<count> <text>": take exactly <count> characters, strip the prefix.
    const pm = PREFIX_RE.exec(head);
    if (pm) {
      const start = pm[0].length;
      const n = utf8BytesForUnits(dataBuf, start, Number(pm[1]));
      if (n === -1) break; // rest of the message still on its way
      const text = dataBuf.subarray(start, start + n).toString('utf8');
      dataBuf = dataBuf.subarray(start + n);
      if (text.startsWith('\x01')) { onControlMessage(text.slice(1)); continue; } // never shown as chat
      const shown = text.replace(/[\r\n]+$/, '');
      if (shown.trim()) addLog('rx', shown, { peer: state.peer });
      continue;
    }
    if (/^\d{1,9}$/.test(head)) break; // count digits arrived, the " " or "#" hasn't yet

    const i = firstLineBreak(dataBuf);
    if (i === -1) {
      // No line end yet; guard against a peer streaming endless unterminated data.
      if (dataBuf.length > 64 * 1024) {
        addLog('rx', dataBuf.toString('utf8'), { peer: state.peer });
        dataBuf = Buffer.alloc(0);
      }
      break;
    }

    const line = dataBuf.subarray(0, i).toString('utf8');
    // Treat CR LF as one line ending.
    const crlf = dataBuf[i] === 13 && dataBuf[i + 1] === 10;
    dataBuf = dataBuf.subarray(i + (crlf ? 2 : 1));
    if (line.trim()) addLog('rx', line, { peer: state.peer });
  }

  if (dataBuf.length && !rxFile) {
    const framed = /^\d{1,9}( |$)/.test(dataBuf.subarray(0, 12).toString('latin1'));
    partialTimer = setTimeout(flushPartial, framed ? FRAMED_WAIT_MS : PARTIAL_FLUSH_MS);
  }
}

// ----------------------------------------------------------- file receive --

function safeFilename(name) {
  const base = path.basename(String(name).replace(/\\/g, '/'))
    .replace(/[\x00-\x1f<>:"/\\|?*]/g, '_')
    .replace(/^[.\s]+|[.\s]+$/g, '')
    .slice(0, 120);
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

// Broadcast an ACK/NACK for a received file as an unconnected UI frame to ALL,
// e.g. "ACK N3LO-5 filename.json 2026-11-06 17:31".
function sendFileAck(type, peer, name, reason) {
  const d = new Date();
  const p2 = (n) => String(n).padStart(2, '0');
  const ts = `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())}`;
  const msg = `${type} ${peer} ${name}${reason ? ` ${reason}` : ''} ${ts}`;
  if (!modemCaps().kiss) {
    debug(`${type} for ${name} not sent: ${modemName()} has no KISS port`);
    return false;
  }
  if (!kissReady()) {
    addLog('sys', `${type} for ${name} not sent: VARA KISS port is not connected`);
    return false;
  }
  try {
    // Long filenames can exceed one UI frame's info field; split like broadcasts do.
    for (const part of splitUtf8(msg, UI_MAX_INFO)) {
      const fr = kissFrame(encodeUI('ALL', settings.callsign, Buffer.from(part, 'utf8')));
      debug(`KISS > ${fr.length} bytes: ${fr.toString('hex')}`);
      kissSock.write(fr);
    }
  } catch (err) {
    addLog('sys', `${type} for ${name} not sent: ${err.message}`);
    return false;
  }
  addLog('tx', msg, { peer, via: 'broadcast' });
  return true;
}

// The filename is inside the compressed payload, so it isn't known until the
// whole file has arrived. `size` here is the compressed length on the wire.
function startRxFile(size) {
  const dl = deliveries.add({ dir: 'rx', peer: state.peer || null, name: 'incoming file', size: null, status: 'receiving' });
  rxFile = { name: 'incoming file', size, got: 0, chunks: [], deliveryId: dl.id };
  debug(`file transfer starting: ${size} compressed bytes`);
  addLog('sys', `Receiving a file (${fmtBytes(size)} compressed) from ${state.peer || 'peer'}…`);
  if (size === 0) finishRxFile();
  else setState({ transfer: { direction: 'rx', name: rxFile.name, size, done: 0 } });
}

function finishRxFile() {
  const f = rxFile;
  rxFile = null;
  setState({ transfer: null });

  let name;
  let content;
  try {
    const payload = zlib.inflateRawSync(Buffer.concat(f.chunks));
    const sep = payload.indexOf(0x23); // '#': filename ends at the first one
    if (sep === -1) throw new Error('no filename separator in payload');
    name = safeFilename(payload.subarray(0, sep).toString('utf8'));
    content = payload.subarray(sep + 1);
    debug(`file decoded: "${name}" ${content.length} bytes (from ${f.size} compressed)`);
  } catch (err) {
    debug(`file decode failed: ${err.message}; first bytes: ${Buffer.concat(f.chunks).subarray(0, 32).toString('hex')}`);
    addLog('sys', `Received a file (${fmtBytes(f.size)}) but could not decode it: ${err.message}`);
    const shownName = partialFileName(f);
    let nacked;
    if (inSessionAck()) nacked = sendControl(`NACK DECODE ERROR ${shownName}`);
    else nacked = !!state.peer && sendFileAck('NACK', state.peer, `(${fmtBytes(f.size)} compressed)`, 'DECODE ERROR');
    deliveries.update(f.deliveryId, { name: shownName, status: nacked ? 'nacked' : 'failed', reason: 'DECODE ERROR' });
    return;
  }

  const isJson = path.extname(name).toLowerCase() === '.json';
  let dest;
  try {
    fs.mkdirSync(settings.downloadDir, { recursive: true });
    dest = uniquePath(settings.downloadDir, name);
    fs.writeFileSync(dest, content);
  } catch (err) {
    addLog('sys', `Received file ${name} but could not save it: ${err.message}`);
    let nacked = false;
    if (inSessionAck()) nacked = sendControl(`NACK SAVE FAILED ${name}`);
    else if (isJson && state.peer) nacked = sendFileAck('NACK', state.peer, name, 'SAVE FAILED');
    deliveries.update(f.deliveryId, { name, size: content.length, status: nacked ? 'nacked' : 'failed', reason: 'SAVE FAILED' });
    return;
  }

  // The display line carries the delivery id, so a click on the file name
  // opens the quick view without parsing the text.
  const fileRef = { file: dest, delivery: f.deliveryId, fileName: name };
  if (inSessionAck()) {
    // The sender waits for this and drives the disconnect (see onControlMessage).
    const sent = sendControl(`ACK ${crc32Hex(content)} ${content.length} ${name}`);
    deliveries.update(f.deliveryId, { name, size: content.length, path: dest, status: sent ? 'saved' : 'savedunconfirmed' });
    addLog('sys', `Received file ${name} (${fmtBytes(content.length)}) from ${state.peer || 'peer'}, saved to ${dest}, `
      + `${sent ? 'confirmation sent' : 'confirmation NOT sent (link down)'}`, fileRef);
    if (sent && settings.autoDisconnectAfterFile) {
      clearTimeout(rxAutoDisconnectTimer);
      rxAutoDisconnectTimer = setTimeout(() => {
        if (state.session !== 'connected') return;
        addLog('sys', 'Disconnecting automatically after file transfer (the sender did not disconnect)');
        varaSend('DISCONNECT');
        setState({ session: 'disconnecting' });
      }, RX_AUTO_DISCONNECT_FALLBACK_MS);
    }
    return;
  }

  addLog('sys', `Received file ${name} (${fmtBytes(content.length)}), saved to ${dest}`, fileRef);
  let status = 'savedplain'; // VARA FM acknowledges .json files only
  if (isJson) status = state.peer && sendFileAck('ACK', state.peer, name, null) ? 'savedbroadcast' : 'savednokiss';
  deliveries.update(f.deliveryId, { name, size: content.length, path: dest, status });

  if (settings.autoDisconnectAfterFile && state.session === 'connected') {
    addLog('sys', 'Disconnecting automatically after file transfer');
    varaSend('DISCONNECT');
    setState({ session: 'disconnecting' });
  }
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
function onBuffer(n) {
  const patch = { buffer: n };
  if (txFile) {
    if (n > 0) {
      txFile.sawBuffer = true;
      patch.transfer = { direction: 'tx', name: txFile.name, size: txFile.size, done: Math.max(0, txFile.size - n) };
    } else if (txFile.sawBuffer) {
      setState(patch);
      return finishTxFile();
    }
  }
  setState(patch);
}

// A sent file's name in a display line links to the quick view, when Ortoo
// knows where the file is (Electron reports the path; see /api/sendfile).
function sentRef(deliveryId, fileName) {
  const e = deliveries.get(deliveryId);
  return e && e.path ? { delivery: deliveryId, fileName } : {};
}

function finishTxFile() {
  const f = txFile;
  clearTimeout(f.fallback);
  txFile = null;
  setState({ transfer: null });
  if (inSessionAck()) {
    addLog('sys', `File ${f.name} sent (${fmtBytes(f.origSize ?? f.size)}), waiting for confirmation from ${state.peer || 'peer'}…`, sentRef(f.deliveryId, f.name));
    const e = { name: f.name, crc: f.crc, size: f.origSize, peer: state.peer || 'peer', deliveryId: f.deliveryId };
    e.timer = setTimeout(() => {
      awaitingConfirm = awaitingConfirm.filter((x) => x !== e);
      debug(`CTRL: no confirmation for "${e.name}" within ${CONFIRM_TIMEOUT_MS / 1000} s`);
      addLog('sys', `? ${e.name}: no confirmation from ${e.peer}`, { tone: 'warn', ...sentRef(e.deliveryId, e.name) });
      deliveries.update(e.deliveryId, { status: 'noconfirm' });
      autoDisconnectAfterSend();
    }, CONFIRM_TIMEOUT_MS);
    awaitingConfirm.push(e);
    deliveries.update(f.deliveryId, { status: 'awaiting' });
    return;
  }
  addLog('sys', `File ${f.name} sent (${fmtBytes(f.origSize ?? f.size)})`, sentRef(f.deliveryId, f.name));
  deliveries.update(f.deliveryId, { status: 'sentvara' });
  autoDisconnectAfterSend();
}

function autoDisconnectAfterSend() {
  if (!settings.autoDisconnectAfterFile || state.session !== 'connected') return;
  if (txFile || awaitingConfirm.length) return; // another file is still in flight
  addLog('sys', 'Disconnecting automatically after file transfer');
  varaSend('DISCONNECT');
  setState({ session: 'disconnecting' });
}

// ------------------------------------------- in-session file confirmation --
//
// VardeFM only (MODEM_CAPS.ackInSession). The receiver of a file answers over
// the same ARQ link, as an ordinary chat-framed message whose text starts with
// \x01 (never shown as chat):
//   \x01ACK <crc32hex> <size> <filename>     crc32/size of the ORIGINAL bytes
//   \x01NACK <reason> <filename>             reason: DECODE ERROR | SAVE FAILED
// The sender keeps each fully sent file in awaitingConfirm until its ACK/NACK
// arrives, CONFIRM_TIMEOUT_MS passes, or the link ends (abortTransfers).

let awaitingConfirm = []; // { name, crc, size, peer, timer }, oldest first
let rxAutoDisconnectTimer = null;

function inSessionAck() { return !!modemCaps().ackInSession; }

function crc32Hex(buf) { return zlib.crc32(buf).toString(16).padStart(8, '0'); }

function sendControl(text) {
  if (!dataSock) { debug(`CTRL > not sent (no data link): ${text}`); return false; }
  debug(`CTRL > ${text}`);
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
  return e;
}

function onControlMessage(text) {
  debug(`CTRL < ${text}`);

  let m = /^ACK ([0-9a-f]{1,8}) (\d+) (.+)$/i.exec(text);
  if (m) {
    const e = takeAwaiting(m[3]);
    if (!e) return debug(`CTRL: ACK for "${m[3]}", which is not awaiting confirmation; ignored`);
    if (parseInt(m[1], 16) === e.crc && Number(m[2]) === e.size) {
      const at = hhmm();
      addLog('sys', `✓ Delivered: ${e.name}, confirmed by ${e.peer} at ${at}`, { tone: 'ok', ...sentRef(e.deliveryId, e.name) });
      deliveries.update(e.deliveryId, { status: 'delivered', at });
      autoDisconnectAfterSend();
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
    addLog('sys', `✗ ${e.name} rejected by ${e.peer}: ${m[1]}`, { tone: 'fail', ...sentRef(e.deliveryId, e.name) }); // stays connected so it can be resent
    deliveries.update(e.deliveryId, { status: 'rejected', reason: m[1] });
    return undefined;
  }

  return debug('CTRL: unknown control message; ignored');
}

function abortTransfers(reason, { sendNack = true } = {}) {
  clearTimeout(rxAutoDisconnectTimer);
  for (const e of awaitingConfirm) {
    clearTimeout(e.timer);
    addLog('sys', `? ${e.name}: no confirmation (link lost)`, { tone: 'warn', ...sentRef(e.deliveryId, e.name) });
    deliveries.update(e.deliveryId, { status: 'linklost' });
  }
  awaitingConfirm = [];
  if (txFile) {
    clearTimeout(txFile.fallback);
    addLog('sys', `File ${txFile.name} not completed: ${reason}`, sentRef(txFile.deliveryId, txFile.name));
    deliveries.update(txFile.deliveryId, { status: 'notcompleted', reason });
    txFile = null;
  }
  if (rxFile) {
    addLog('sys', `Incoming file ${rxFile.name} incomplete (${fmtBytes(rxFile.got)} of ${fmtBytes(rxFile.size)}): ${reason}. Discarded.`);
    deliveries.update(rxFile.deliveryId, { name: partialFileName(rxFile), status: 'incomplete' });
    if (sendNack && state.peer) sendFileAck('NACK', state.peer, `(${fmtBytes(rxFile.got)} of ${fmtBytes(rxFile.size)})`, 'INCOMPLETE');
    rxFile = null;
  }
  if (state.transfer) setState({ transfer: null });
}

// ------------------------------------------------------ KISS / UI broadcast --
//
// Unconnected broadcasts go out as AX.25 UI frames through VARA's KISS TCP port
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

// Address flags match the frames stock VARA itself produces (dest SSID byte
// 0x60, i.e. no AX.25 command bit), as recorded in hfmodem's captures and in
// the frames VARA FM delivered to this app.
function encodeUI(dest, src, info, digis = [], width = 6) {
  return Buffer.concat([
    ax25Address(dest, { last: false, command: false, width }),
    ax25Address(src, { last: digis.length === 0, command: false, width }),
    ...digis.map((d, i) => ax25Address(d, { last: i === digis.length - 1, command: false, width: 6 })),
    Buffer.from([0x03, 0xf0]),
    info,
  ]);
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

// "CQ from N3LO-4". The same CQ can be reported twice, on the KISS port
// (dest "CQ") and on the command port (CQFRAME), so a repeat from the same
// station within CQ_DEDUPE_MS is not shown again.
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

// Heard stations: every source callsign decoded on the KISS port, plus the
// peer of each connected link. In memory only; at most HEARD_MAX entries, the
// least recently heard is dropped when full. `path` is the return path (the
// digis that repeated the frame, reversed): empty = heard direct.
const HEARD_MAX = 50;
const HEARD_INFO_MAX = 60;
const heard = new Map(); // callsign → { callsign, firstHeard, lastHeard, count, lastInfo, path }

function heardList() {
  return [...heard.values()].sort((a, b) => (a.lastHeard < b.lastHeard ? 1 : a.lastHeard > b.lastHeard ? -1 : 0));
}

// info: text of the frame, or null to keep the previous text (e.g. a CONNECTED report).
function recordHeard(src, path, info) {
  const call = String(src || '').toUpperCase().replace(/-0$/, '');
  if (!call || call === settings.callsign.toUpperCase().replace(/-0$/, '')) return;
  const now = new Date().toISOString();
  let e = heard.get(call);
  if (!e) {
    if (heard.size >= HEARD_MAX) {
      let oldest = null;
      for (const x of heard.values()) if (!oldest || x.lastHeard < oldest.lastHeard) oldest = x;
      heard.delete(oldest.callsign);
    }
    e = { callsign: call, firstHeard: now, lastHeard: now, count: 0, lastInfo: '', path: [] };
    heard.set(call, e);
  }
  e.lastHeard = now;
  e.count++;
  e.path = path.map((d) => String(d).toUpperCase());
  if (info !== null) {
    const clean = String(info).replace(/[\x00-\x1f\x7f]+/g, ' ').trim();
    const chars = Array.from(clean); // don't cut a character in half
    e.lastInfo = chars.length > HEARD_INFO_MAX ? chars.slice(0, HEARD_INFO_MAX).join('') : clean;
  }
  broadcast('heard', heardList());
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
    if (type !== 0 && type !== 1) continue;
    const f = decodeAX25(frame.subarray(1), type === 1 ? 7 : 6);
    if (!f) continue;
    // Return path = the digis that repeated it (H bit set), in reverse order.
    recordHeard(f.src, [...f.repeated].reverse(), f.ui ? f.info.toString('utf8') : '');
    if (!f.ui) continue;

    // Accepted destinations:
    //   CQ                  a CQ call (VarAC-style, KISS type 1, usually no text)
    //   ALL                 an unconnected broadcast to everyone
    //   our own callsign    a broadcast addressed to us
    // Everything else on VARA FM's KISS port (APRS etc.) goes to the debug log only.
    const me = callBase(settings.callsign);
    const text = f.info.toString('utf8').replace(/[\r\n]+$/, '');
    if (f.dest === 'CQ') {
      logCq(f.src, f.digis, text);
      continue;
    }
    if (f.dest !== 'ALL' && callBase(f.dest) !== me) {
      debug(`KISS UI ${f.src}>${f.dest} not addressed to CQ/ALL/${settings.callsign}; not shown`);
      continue;
    }
    if (!text.trim()) continue;
    addLog('rx', text, {
      peer: f.src, via: 'broadcast',
      to: f.dest === 'ALL' ? null : f.dest,
      digis: f.digis.length ? f.digis : undefined,
    });
  }
  if (kissBuf.length > 64 * 1024) kissBuf = Buffer.alloc(0);
}

function connectKiss() {
  clearTimeout(kissRetry);
  if (kissSock) { kissSock.removeAllListeners(); kissSock.on('error', () => {}); kissSock.destroy(); kissSock = null; }
  kissBuf = Buffer.alloc(0);

  const host = settings.kissHost === 'localhost' ? '127.0.0.1' : settings.kissHost; // VARA listens on IPv4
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
    // Shown only as a recovery after a reported problem; the connect line covers startup.
    if (kissProblemShown && kissProblemShown !== 'ok') addLog('sys', `Connected to VARA KISS port at ${host}:${port} (unconnected broadcasts)`);
    kissProblemShown = 'ok';
  });
  sock.on('data', onKissData);
  const drop = (err) => {
    clearTimeout(timer);
    if (kissSock !== sock) return;
    kissSock = null;
    const why = err ? `${err.code || ''} ${err.message}`.trim() : 'closed by VARA';
    debug(`KISS: ${host}:${port} ${why}`);
    setState({ kiss: 'offline' });
    const msg = `VARA KISS port ${host}:${port} unavailable (${err && err.code === 'ECONNREFUSED' ? 'connection refused' : why}). `
      + `Unconnected Broadcast is off until it connects. Check KISS settings in VARA FM and ${APP_NAME}.`;
    if (kissProblemShown !== msg) { kissProblemShown = msg; addLog('sys', msg); }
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

// ---------------------------------------------------------------- broadcast --

// Split into pages of at most PAGE_SIZE characters, preferring to break at a
// space or newline near the limit rather than mid-word.
function paginate(text) {
  const pages = [];
  let rest = text;
  while (rest.length > PAGE_SIZE) {
    let cut = Math.max(rest.lastIndexOf(' ', PAGE_SIZE), rest.lastIndexOf('\n', PAGE_SIZE));
    if (cut < PAGE_SIZE - 100) cut = PAGE_SIZE; // no break nearby: hard cut
    pages.push(rest.slice(0, cut).trimEnd());
    rest = rest.slice(cut).trimStart();
  }
  if (rest) pages.push(rest);
  return pages;
}

// ------------------------------------------------------------------- HTTP --

const PUBLIC_DIR = path.join(__dirname, 'public');

// ----------------------------------------------------------- forms viewer --
//
// forms/forms.json maps a JSON "form" value to its LAXNORTHEAST form HTML
// (forms/README.md). The quick view shows a received/sent .json inside that
// form: GET /forms/view/<file> serves the HTML unchanged on disk, with
// form-loader.js added inline, under a CSP that lets it run its own inline
// code but reach nothing (no fetch, no images from anywhere, no form posts).
// The page runs in <iframe sandbox="allow-scripts allow-modals">; the CSP
// sandbox makes it sandboxed even if opened directly.

const FORMS_DIR = path.join(__dirname, 'forms');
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

// Read on every use, so a new or updated form needs no restart.
function formsRegistry() {
  try {
    const reg = JSON.parse(fs.readFileSync(path.join(FORMS_DIR, 'forms.json'), 'utf8'));
    return (Array.isArray(reg.forms) ? reg.forms : []).filter((f) => f && typeof f.file === 'string' && typeof f.form === 'string');
  } catch (err) {
    debug(`forms: could not read forms.json: ${err.message}`);
    return [];
  }
}

function serveForm(file, res) {
  let name;
  try { name = decodeURIComponent(file); } catch { name = ''; }
  const entry = formsRegistry().find((f) => f.file === name); // only registered files, so no path tricks
  if (!entry) { res.writeHead(404); return res.end('Unknown form'); }
  let html;
  let loader;
  try {
    html = fs.readFileSync(path.join(FORMS_DIR, entry.file), 'utf8');
    loader = fs.readFileSync(FORM_LOADER_PATH, 'utf8');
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
    'Content-Security-Policy': FORM_CSP,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  return res.end(html);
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

function sendJson(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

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

  'GET /api/heard': (req, res) => sendJson(res, 200, heardList()),

  'GET /api/events': (req, res) => {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
    });
    res.write(`event: init\ndata: ${JSON.stringify({ state, log, settings, appName: APP_NAME, deliveries: deliveries.list() })}\n\n`);
    clients.add(res);
    const ping = setInterval(() => res.write(': ping\n\n'), 25000);
    req.on('close', () => { clearInterval(ping); clients.delete(res); });
  },

  'POST /api/connect': async (req, res) => {
    const { callsign, via1, via2 } = await readBody(req);
    const target = String(callsign || '').trim().toUpperCase();
    if (!CALLSIGN_RE.test(target)) return sendJson(res, 400, { error: 'Invalid callsign' });
    if (state.vara !== 'online') return sendJson(res, 409, { error: 'Modem not connected' });
    if (state.session !== 'idle') return sendJson(res, 409, { error: 'Already in a session' });
    let vias = [via1, via2].map((v) => String(v || '').trim().toUpperCase()).filter((v) => CALLSIGN_RE.test(v));
    if (vias.length && !modemCaps().via) {
      debug(`connect: Via ${vias.join(' ')} dropped (${modemName()} has no Via support)`);
      vias = [];
    }
    varaSend(vias.length
      ? `CONNECT ${settings.callsign} ${target} VIA ${vias.join(' ')}`
      : `CONNECT ${settings.callsign} ${target}`);
    setState({ session: 'connecting', peer: target });
    pendingConnect = { target, vias }; // remembered only if this link comes up (onConnected)
    addLog('sys', `Calling ${target}${vias.length ? ` via ${vias.join(', ')}` : ''}…`);
    sendJson(res, 200, { ok: true });
  },

  'POST /api/disconnect': (req, res) => {
    if (state.session === 'idle') return sendJson(res, 409, { error: 'Not connected' });
    varaSend('DISCONNECT');
    setState({ session: 'disconnecting' });
    sendJson(res, 200, { ok: true });
  },

  'POST /api/abort': (req, res) => {
    if (drain) finishDrain('abort');
    varaSend('ABORT');
    setState({ session: 'idle', peer: null });
    addLog('sys', 'Link aborted');
    sendJson(res, 200, { ok: true });
  },

  'POST /api/send': async (req, res) => {
    const { text } = await readBody(req);
    const msg = String(text || '').replace(/[\r\n]+/g, ' ').trim();
    if (!msg) return sendJson(res, 400, { error: 'Empty message' });
    if (!linkReady()) return sendJson(res, 409, { error: 'No active link' });
    sendLine(msg);
    addLog('tx', msg, { peer: state.peer });
    sendJson(res, 200, { ok: true });
  },

  // CQ, in order of preference:
  //  1. connected  → "CQ DE <call> K" over the data link to that station
  //  1b. Broadcast Vias saved → CQFRAME <call> <digi1> [<digi2>] on the
  //                  command port (digipeated CQ, as VARA Chat does)
  //  2. KISS up   → AX.25 UI frame to "CQ", no info, KISS type 1 (7-char
  //                  VarAC addressing) — the exact form VARA FM delivered for
  //                  N3LO-4's CQs:  c0 01 | "CQ" | "N3LO"-4 | 03 f0 | c0
  //  3. fallback   → CQFRAME <call> on the command port
  //                  (EA5HVK spec, VARA FM form: CQFRAME <Source> [Digi1 Digi2])
  'POST /api/cq': (req, res) => {
    if (linkReady()) {
      const text = `CQ DE ${settings.callsign} K`;
      sendLine(text);
      addLog('tx', text, { peer: state.peer });
      return sendJson(res, 200, { ok: true, via: 'link' });
    }
    if (state.session !== 'idle') {
      return sendJson(res, 409, { error: `Link is ${state.session}. Wait for it to finish, or press Stop.` });
    }
    const caps = modemCaps();
    if (!caps.kiss && !caps.cqframe) return sendJson(res, 409, { error: `Not available on ${modemName()}` });

    // Broadcast Vias saved → CQ through those digipeaters, like VARA Chat:
    // "CQFRAME <call> <digi1> [<digi2>]" on the command port, so VARA builds
    // the frame itself. (Not over KISS: the type-1 VarAC frame has 7-char
    // addresses and there is no known-good form of it with digis.)
    const cqVias = cleanVias(settings.broadcastVias);
    if (cqVias.length && caps.cqframe && caps.via) {
      if (state.vara !== 'online') {
        return sendJson(res, 409, { error: `CQ via ${cqVias.join(', ')} needs the modem command port, which is not connected. `
          + 'Clear the Via fields in the Broadcast dialog to send a CQ without digipeaters.' });
      }
      const cmd = `CQFRAME ${settings.callsign} ${cqVias.join(' ')}`;
      debug(`CQ via digipeaters, command sent: ${cmd}`);
      if (!varaSend(cmd)) return sendJson(res, 409, { error: 'Modem command port is not connected.' });
      addLog('sys', `CQ sent via ${cqVias.join(', ')}`);
      addLog('tx', `CQ DE ${settings.callsign}`, { peer: null, via: 'cqframe' });
      return sendJson(res, 200, { ok: true, via: 'cqframe', digis: cqVias });
    }

    if (kissReady()) {
      let frame;
      try {
        frame = kissFrame(encodeUI('CQ', settings.callsign, Buffer.alloc(0), [], 7), 1);
      } catch (err) {
        return sendJson(res, 400, { error: err.message });
      }
      // VARA may answer our own transmission with PENDING/CANCELPENDING on the command port.
      lastOwnTxAt = Date.now();
      ownTxPending = true;
      debug(`KISS > CQ ${frame.length} bytes: ${frame.toString('hex')}`);
      kissSock.write(frame);
      addLog('tx', `CQ DE ${settings.callsign}`, { peer: null, via: 'cqframe' });
      return sendJson(res, 200, { ok: true, via: 'kiss' });
    }

    if (state.vara === 'online' && caps.cqframe) {
      varaSend(`CQFRAME ${settings.callsign}`);
      addLog('sys', 'KISS port unavailable, so CQ was sent with CQFRAME on the command port instead');
      addLog('tx', `CQ DE ${settings.callsign}`, { peer: null, via: 'cqframe' });
      return sendJson(res, 200, { ok: true, via: 'cqframe' });
    }

    sendJson(res, 409, { error: 'CQ needs the VARA KISS port or the modem command port, and neither is connected.' });
  },

  // Broadcast: each non-empty line of the message is sent as its own
  // packet/message, nothing in between. A line too long for one packet/message
  // is split between words into several.
  'POST /api/broadcast': async (req, res) => {
    const { text, via1, via2 } = await readBody(req);
    const vias = [via1, via2].map((v) => String(v || '').trim().toUpperCase()).filter((v) => CALLSIGN_RE.test(v));
    const body = String(text || '').replace(/\r\n?/g, '\n');
    const lines = body.split('\n').map((l) => l.replace(/\s+/g, ' ').trim()).filter(Boolean);
    if (!lines.length) return sendJson(res, 400, { error: 'Empty message' });
    if (body.length > MAX_BROADCAST) return sendJson(res, 400, { error: `Message too long (max ${MAX_BROADCAST} characters)` });
    const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

    // No link: unconnected AX.25 UI broadcast to ALL through the KISS port.
    if (!linkReady()) {
      if (state.vara === 'online' && state.session !== 'idle') {
        return sendJson(res, 409, { error: `Link is ${state.session}. Wait for it to finish, or press Stop.` });
      }
      if (!modemCaps().kiss) return sendJson(res, 409, { error: `Not available on ${modemName()}` });
      if (!kissReady()) {
        return sendJson(res, 409, { error: `VARA KISS port (${settings.kissHost}:${settings.kissPort}) is not connected, so an unconnected broadcast can't be sent.` });
      }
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
        frames = wire.map((w) => kissFrame(encodeUI('ALL', settings.callsign, Buffer.from(w.text, 'utf8'), vias)));
      } catch (err) {
        return sendJson(res, 400, { error: err.message });
      }
      const summary = `${plural(lines.length, 'line')} = ${plural(contentCount, 'packet')}`;
      debug(`BROADCAST to ALL: ${summary}`);
      frames.forEach((fr, i) => {
        debug(wire[i].label);
        debug(`KISS > ${fr.length} bytes: ${fr.toString('hex')}`);
        kissSock.write(fr);
      });
      addLog('sys', `Broadcast to ALL: ${summary} via KISS (unconnected)`);
      addLog('tx', lines.join('\n'), { peer: null, via: 'broadcast' });
      return sendJson(res, 200, { ok: true, lines: lines.length, packets: contentCount, via: 'kiss' });
    }

    // Connected: each line as its own data-link message ("<count> <text>");
    // a line over PAGE_SIZE characters goes as several messages.
    const lineMsgs = lines.map((l) => paginate(l));
    const msgCount = lineMsgs.reduce((n, m) => n + m.length, 0);
    lineMsgs.forEach((msgs) => msgs.forEach((m) => sendLine(m)));
    addLog('sys', `Broadcast to ${state.peer}: ${plural(lines.length, 'line')} = ${plural(msgCount, 'message')}`);
    addLog('tx', lines.join('\n'), { peer: state.peer });
    sendJson(res, 200, { ok: true, lines: lines.length, packets: msgCount, via: 'link' });
  },

  'POST /api/sendfile': async (req, res) => {
    if (!linkReady()) return sendJson(res, 409, { error: 'No active link' });
    if (txFile) return sendJson(res, 409, { error: `Still sending ${txFile.name}` });

    let rawName = '';
    try { rawName = decodeURIComponent(req.headers['x-filename'] || ''); } catch { /* bad encoding */ }
    if (!rawName.trim()) return sendJson(res, 400, { error: 'Missing filename' });
    const name = safeFilename(rawName);

    const data = await readRaw(req, MAX_SEND_FILE);
    if (!data.length) return sendJson(res, 400, { error: 'File is empty' });
    if (!linkReady()) return sendJson(res, 409, { error: 'Link dropped during upload' });

    const { safeName, frame } = encodeFileFrame(name, data);
    debug(`file "${safeName}": ${data.length} bytes, ${frame.length} on the wire after compression`);
    debugData('>', frame);
    dataSock.write(frame);

    // An exact copy of the sent bytes in <downloadDir>Sent (same duplicate
    // naming as received files), for the quick view and Open folder. A copy
    // that can't be saved doesn't stop the send.
    let localPath = saveSentCopy(safeName, data);
    // Fallback: the original's path as Electron reported it, kept only if that
    // file really holds these bytes, so the view can't be pointed elsewhere.
    if (!localPath) try {
      const claimed = decodeURIComponent(req.headers['x-filepath'] || '');
      if (claimed && path.isAbsolute(claimed) && fs.statSync(claimed).size === data.length
        && zlib.crc32(fs.readFileSync(claimed)) === zlib.crc32(data)) localPath = claimed;
    } catch { /* unknown */ }

    const dl = deliveries.add({ dir: 'tx', peer: state.peer, name: safeName, size: data.length, path: localPath, status: 'sending' });
    // size = bytes on the wire (what VARA's BUFFER counts down); origSize for display.
    txFile = { name: safeName, size: frame.length, origSize: data.length, crc: zlib.crc32(data), sawBuffer: false, deliveryId: dl.id };
    // Should VARA never report its buffer filling (tiny file drained between
    // reports), don't leave the transfer hanging forever.
    txFile.fallback = setTimeout(() => { if (txFile && !txFile.sawBuffer && state.buffer === 0) finishTxFile(); }, 15000);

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
    if (body.saveLog !== undefined) next.saveLog = Boolean(body.saveLog);
    if (body.varaMode !== undefined) {
      if (!VARA_MODES.includes(body.varaMode)) return sendJson(res, 400, { error: 'Invalid VARA mode' });
      next.varaMode = body.varaMode;
    }
    if (body.modem !== undefined) {
      if (!MODEM_CHOICES.includes(body.modem)) return sendJson(res, 400, { error: 'Invalid modem' });
      next.modem = body.modem;
    }
    if (body.kissHost !== undefined) next.kissHost = String(body.kissHost).trim() || 'localhost';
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
    if (body.deliveriesWidthPct !== undefined) {
      const n = Math.round(Number(body.deliveriesWidthPct) * 10) / 10;
      if (!Number.isFinite(n)) return sendJson(res, 400, { error: 'Invalid Deliveries width' });
      next.deliveriesWidthPct = Math.min(DELIVERIES_WIDTH_PCT.max, Math.max(DELIVERIES_WIDTH_PCT.min, n));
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
    settings = next;
    try { saveSettings(settings); } catch (err) { return sendJson(res, 500, { error: `Could not save: ${err.message}` }); }
    broadcast('settings', settings);
    if (logSwitchedOn) writeLogHeader();
    if (kissChanged && state.modem && modemCaps().kiss) { kissProblemShown = ''; connectKiss(); }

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

  // Opens a native folder picker; replies { type: 'folder-picked', path } (path null if cancelled).
  // Doesn't change settings — the dialog's Save button does that.
  'POST /api/pick-folder': async (req, res) => {
    if (process.platform !== 'win32') return sendJson(res, 501, { error: 'Folder picker is only available on Windows' });
    if (pickerOpen) return sendJson(res, 409, { error: 'A folder picker is already open' });
    const { current } = await readBody(req);
    pickerOpen = true;
    try {
      const picked = await pickFolder(typeof current === 'string' ? current : settings.downloadDir);
      sendJson(res, 200, { type: 'folder-picked', path: picked });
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

  // Forms viewer registry (forms/forms.json): which form shows which JSON.
  'GET /api/forms': (req, res) => sendJson(res, 200, formsRegistry().map(({ form, name, file, version, token }) => ({ form, name, file, version, token }))),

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
    const e = deliveries.get(String(id || ''));
    if (!e || !e.path) return sendJson(res, 404, { error: 'No saved file for this entry' });
    if (!fs.existsSync(e.path)) return sendJson(res, 404, { error: `File not found: ${e.path}` });
    debug(`deliveries: open folder for ${e.path}`);
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', SELECT_IN_EXPLORER_PS],
      { env: { ...process.env, ORTOO_SELECT: e.path }, windowsHide: true },
      (err) => { if (err) debug(`deliveries: open folder failed: ${err.message}`); },
    );
    sendJson(res, 200, { ok: true });
  },

  // Quick view: the file's text (JSON pretty-printed by the page), read from
  // the path recorded for this entry only.
  'GET /api/deliveries/view': (req, res) => {
    const e = deliveries.get(new URL(req.url, 'http://x').searchParams.get('id') || '');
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

function serveStatic(req, res) {
  let rel = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (rel === '/') rel = '/index.html';
  const file = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!file.startsWith(PUBLIC_DIR)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, buf) => {
    if (err) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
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
  const pathname = new URL(req.url, 'http://x').pathname;
  const key = `${req.method} ${pathname}`;
  if (req.method !== 'GET' && req.method !== 'HEAD' && foreignOrigin(req)) {
    debug(`refused ${key} from origin ${req.headers.origin}`);
    return sendJson(res, 403, { error: 'Forbidden' });
  }
  if (req.method === 'GET' && pathname.startsWith('/forms/view/')) return serveForm(pathname.slice('/forms/view/'.length), res);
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
// The port actually used is printed and reported to Electron (main.js).
const MAX_PORT_TRIES = 20;

function failStart(message, code) {
  console.error(`[http] ${message}`);
  if (process.send) process.send({ type: 'error', message, code });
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
      : `${APP_NAME} could not start its local server: ${err.message}`, err.code);
  };
  server.once('listening', onListen);
  server.once('error', onError);
  server.listen(port, '127.0.0.1');
}

function onListening(port) {
  console.log(`${APP_NAME} v${APP_VERSION} running at http://localhost:${port}`);
  debug(`---- ${APP_NAME} server start (pid ${process.pid}, node ${process.version}) ----`);
  debug(`http: listening on 127.0.0.1:${port}${port !== HTTP_PORT ? ` (port ${HTTP_PORT} was busy)` : ''}`);
  debug(`settings: ${SETTINGS_PATH}`);
  debug(`VARA: host=${settings.varaHost} cmdPort=${settings.varaCmdPort} dataPort=${settings.varaDataPort} `
    + `mode=${settings.varaMode} callsign=${settings.callsign}`);
  debug(`debug log: ${DEBUG_LOG}`);
  writeLogHeader(); // before any connection messages reach the log file
  // KISS is started (or not) after modem detection: see finishDetection().
  if (process.send) process.send({ type: 'ready', port });
  connectVara();
}

listenFrom(HTTP_PORT, MAX_PORT_TRIES);

// ---------------------------------------------------------------- shutdown --

function shutdown() {
  if (reconnectTimer) clearTimeout(reconnectTimer);
  if (state.session !== 'idle') varaSend('DISCONNECT');
  for (const res of clients) res.end();
  clearTimeout(kissRetry);
  if (kissSock) { kissSock.removeAllListeners(); kissSock.on('error', () => {}); kissSock.destroy(); kissSock = null; }
  teardownVara();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1500).unref();
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
process.on('message', (m) => { if (m && m.type === 'shutdown') shutdown(); });
process.on('disconnect', shutdown); // parent (Electron) went away
