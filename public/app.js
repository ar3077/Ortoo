'use strict';

const $ = (id) => document.getElementById(id);

// Call-sign fields (marked data-callsign in index.html) hold CAPS: the value
// itself is converted as the operator types or pastes, not only displayed in
// caps, and the cursor / selection stays where it was. (A character can grow
// when uppercased, e.g. ß → SS, so positions are mapped through the text
// before them.) Not while an IME is composing; its end is handled instead.
function upperCaseAsTyped(el) {
  const apply = () => {
    const v = el.value;
    const u = v.toUpperCase();
    if (u === v) return;
    const focused = document.activeElement === el;
    const { selectionStart: s, selectionEnd: e, selectionDirection: d } = el;
    el.value = u;
    if (focused && s !== null) el.setSelectionRange(v.slice(0, s).toUpperCase().length, v.slice(0, e).toUpperCase().length, d || 'none');
  };
  el.addEventListener('input', (ev) => { if (!ev.isComposing) apply(); });
  el.addEventListener('compositionend', apply);
}
document.querySelectorAll('input[data-callsign]').forEach(upperCaseAsTyped);

// Chat text (#message, #bc-text) without control characters, as the server's
// cleanChatText: TAB, VT and FF one space each; every other C0 character, DEL
// and C1 (U+0080-U+009F) removed; CR / LF left as they are. A pasted \x01
// could otherwise reach the far end as the start of a control frame. Cleaned
// as the operator types or pastes, so the box (and Broadcast's count) is what
// goes out; the cursor / selection stays where it was. Not while an IME is
// composing; its end is handled instead.
const cleanChatText = (text) => text.replace(/[\t\v\f]/g, ' ').replace(/[\x00-\x08\x0e-\x1f\x7f-\x9f]/g, '');
function cleanChatAsTyped(el) {
  const apply = () => {
    const v = el.value;
    const c = cleanChatText(v);
    if (c === v) return;
    const focused = document.activeElement === el;
    const { selectionStart: s, selectionEnd: e, selectionDirection: d } = el;
    el.value = c;
    if (focused && s !== null) el.setSelectionRange(cleanChatText(v.slice(0, s)).length, cleanChatText(v.slice(0, e)).length, d || 'none');
  };
  el.addEventListener('input', (ev) => { if (!ev.isComposing) apply(); }, true); // before the other input handlers (Broadcast's count)
  el.addEventListener('compositionend', apply);
}
['message', 'bc-text'].forEach((id) => cleanChatAsTyped($(id)));

// Display name: productName from package.json, sent by the server in the
// 'init' event. Until then, the name in index.html's <title> is used.
let appName = document.title;
function applyAppName() {
  document.querySelectorAll('[data-app-name]').forEach((el) => { el.textContent = appName; });
}

const ui = {
  screen: $('screen'),
  message: $('message'),
  dotRxTx: $('dot-rxtx'),
  lblRxTx: $('lbl-rxtx'),
  dotTcp: $('dot-tcp'),
  status: $('status'),
  buffer: $('buffer'),
  mConnect: $('m-connect'),
  dlgConnect: $('dlg-connect'),
  dlgSettings: $('dlg-settings'),
  dlgHelp: $('dlg-help'),
  toast: $('toast'),
};

let state = {};
let settings = {};
let serverUp = false;
let stopPhase = null; // Stop Ortoo (Settings, or the top bar's button; see there): null | 'stopping' | 'late' | 'stopped'
let stopTimer = null;
let setupStopped = false; // Change...'s Yes (p014 c, d): Station Setup stops Ortoo; cleared when Ortoo answers again
let setupAt = 0;          // when Yes was answered: Setup that never stops Ortoo lets the text lapse (setupActive)
let setupDown = false;    // Ortoo went in time after that Yes: the text holds until Ortoo is back
const SETUP_STOP_MS = 60000; // as the server's Station Setup hold

// ------------------------------------------------------------------ api --

// Every request of this page: no answer at all gives a TypeError (which the callers take as "Ortoo
// did not answer") with a message this page can stand behind, never the browser's "Failed to fetch"
// (p014 c).
async function netFetch(url, opts) {
  try {
    return await fetch(url, opts);
  } catch (err) {
    if (err instanceof TypeError) throw new TypeError(noAnswerText());
    throw err;
  }
}
async function api(path, body) {
  const res = await netFetch(path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw apiError(data, res.status);
  return data;
}
// Why a request got no answer, as this page knows it (p014 c): Station Setup started from here, Stop
// from here, an update from here, else plain.
function noAnswerText() {
  if (stopPhase === 'stopped') return stoppedText();
  if (stopPhase) return stoppingText();
  if (setupActive()) return `${appName} is stopping (Station Setup). Try again when it's back.`;
  const x = readUpdating();
  if (x) return `Updating to ${appName} ${x.version}...`;
  return `${appName} is not answering (stopped, or starting again). Try again when it's back.`;
}
// A refusal as an Error; while repeating for other stations it carries { lastAgoS } (askIfRepeating).
function apiError(data, status) {
  const err = new Error(data.error || `HTTP ${status}`);
  if (data.repeating) err.repeating = data.repeating;
  if (data.patBusy) err.patBusy = true; // Winlink (Pat) in a session (askIfPatBusy)
  if (data.varaFm) err.varaFm = true; // (Modem off V1) Turn modem on while VARA FM runs (turnModemOn)
  return err;
}

// Our modem (Digipeater) is repeating for other stations: the server refuses Connect, Send File,
// CQ, Broadcast and level test bursts with its text (server.js repeatingRefusal). The box asks:
// Wait (the default, and Esc) sends nothing; Send anyway sends again with force. sendLabel: that
// button's text ("Stop anyway" for Stop Ortoo); waitLabel: Wait's ("Cancel" for the VARA FM question).
function repeatingBox(text, sendLabel = 'Send anyway', title = 'Repeating for other stations', waitLabel = 'Wait') {
  const d = $('dlg-repeating');
  d.querySelector('h2').textContent = title;
  $('rp-text').textContent = text;
  $('rp-send').textContent = sendLabel;
  $('rp-wait').textContent = waitLabel;
  d.returnValue = '';
  return new Promise((resolve) => {
    d.addEventListener('close', () => resolve(d.returnValue === 'send' ? 'send' : 'wait'), { once: true });
    d.showModal();
  });
}
// send(force): the request. Its answer, or null when the operator chose Wait.
async function askIfRepeating(send, sendLabel) {
  try {
    return await send(false);
  } catch (err) {
    if (!err.repeating) throw err;
    if (await repeatingBox(err.message, sendLabel) !== 'send') return null;
    return send(true);
  }
}

// Winlink (Pat) is connected or dialing: the server refuses Stop Ortoo and Install with { patBusy }
// (server.js patBusyRefusal); the same box asks, titled Winlink (Pat): Wait sends nothing, sendLabel
// sends again with patForce (Ortoo then disconnects Pat and ends it). send(patForce): the request.
async function askIfPatBusy(send, sendLabel) {
  try {
    return await send(false);
  } catch (err) {
    if (!err.patBusy) throw err;
    if (await repeatingBox(err.message, sendLabel, 'Winlink (Pat)') !== 'send') return null;
    return send(true);
  }
}

let toastTimer;
// ok: (0.1.10 B) a success, not the red of a refusal (the forms installed).
function toast(text, ms = 3500, ok = false) {
  ui.toast.classList.toggle('ok', ok);
  ui.toast.textContent = text;
  ui.toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { ui.toast.hidden = true; }, ms);
}

// ------------------------------------------------------------- render --

// ---- The link button (stop-ui-proposal-v2 section 3) -----------------------
// One button follows the link: Connect -> Cancel call -> Disconnect ->
// Disconnecting... (a press forces) -> Force disconnect (no reply in time, or
// the gap wait after a file's Stop) -> Connect. linkButton() only decides; the
// page (or a later layout) applies it. state.closing: server.js closingNow().
// action: 'connect' (the Connect dialog) | 'cancelCall' | 'disconnect' | 'force' | null.
// (Modem off V1) while the modem is off (state.modemOff): Turn modem on (action 'modemOn'), greyed while
// it turns off or on.
const LINK_LABELS = ['Connect', 'Cancel call', 'Cancelling…', 'Disconnect', 'Disconnecting…', 'Force disconnect', 'Turn modem on'];
const MODEM_OFF_WHY = 'Modem off';
// Why a button needs the modem and can't be used: the modem is off, or not connected.
const modemWhy = (s = state) => (s.modemOff ? MODEM_OFF_WHY : 'Modem not connected');
function linkButton(s, { serverUp: up = true } = {}) {
  const peer = s.peer || 'the station';
  const c = s.closing || null;
  if (up && s.modemOff) {
    const p = s.modemOff.phase;
    if (p === 'off') return { label: 'Turn modem on', action: 'modemOn', disabled: false, title: `Turn the modem on: ${appName} connects to it again` };
    return { label: 'Turn modem on', action: null, disabled: true, title: p === 'starting' ? 'The modem is starting...' : 'The modem is turning off...' };
  }
  if (!up || s.vara !== 'online') {
    return { label: 'Connect', action: null, disabled: true, title: up ? modemWhy(s) : `${appName} server not reachable` };
  }
  if (s.session === 'idle') return { label: 'Connect', action: 'connect', disabled: false, title: 'Call a station' };
  // The pending cancel (server.js): waiting to close the call if it answers; a press stops now.
  if (s.session === 'connecting' && s.cancelPending) {
    return { label: 'Cancelling…', action: 'cancelCall', disabled: false,
      title: `Waiting to close the call to ${s.cancelPending.target} if it answers. Press again to stop now (it may stay half-open there for minutes)` };
  }
  if (s.session === 'connecting') return { label: 'Cancel call', action: 'cancelCall', disabled: false, title: `Stop calling ${peer}` };
  if (c && (c.mode === 'force' || c.mode === 'drain')) {
    return { label: 'Disconnecting…', action: null, disabled: true,
      title: c.mode === 'drain' ? 'The link is closed; reading the last data' : `Closing the link to ${peer} at the next clear channel` };
  }
  if (c && (c.timedOut || c.mode === 'gap')) {
    return { label: 'Force disconnect', action: 'force', disabled: false,
      title: `Close the link to ${peer} now, at the next clear channel (a file still going is cut)` };
  }
  if (c || s.session === 'disconnecting') {
    return { label: 'Disconnecting…', action: 'force', disabled: false,
      title: `Disconnecting from ${peer}. Press again to force it: the link closes at the next clear channel` };
  }
  // A ping's link (server.js pingForceStop): Disconnect closes it at once, not politely.
  if (s.ping && s.ping.phase === 'measuring') {
    return { label: 'Disconnect', action: 'disconnect', disabled: false, title: `Stop the ping to ${peer}: the link closes at once, on the next clear channel (anything still going is cut)` };
  }
  return { label: 'Disconnect', action: 'disconnect', disabled: false, title: `Close the link to ${peer} politely: anything going finishes first` };
}

// ---- A file's own Stop (stop-ui-proposal-v2 section 4) --------------------
// For a Deliveries row (or the progress line's file) in state.transfers, while
// the link is up: { label, disabled, title }, else null (awaiting its ACK,
// queued, parked, done: none of those is in flight; nor
// while the link closes some other way, or drains). pressed: the id whose Stop
// this page just sent (shown "Stopping…" until the state says so).
// A file goes to the modem whole, so stopping one always ends the link.
function fileStop(s, d, { pressed = null } = {}) {
  const list = s.transfers || [];
  const t = d && list.find((x) => x.deliveryId === d.id);
  if (!t) return null;
  const peer = s.peer || 'the station';
  const name = t.name || d.name;
  const c = s.closing || null;
  if (pressed === d.id || (c && c.deliveryId === d.id && c.mode !== 'drain')) {
    return { label: 'Stopping…', disabled: true, title: `Stopping ${name}: the link to ${peer} is closing` };
  }
  if (s.session !== 'connected' || (c && c.mode !== 'wait')) return null;
  const gentle = !!(s.modem && s.modem.caps && s.modem.caps.gentleStop);
  let title = d.dir === 'relay' ? `Stop relaying ${name} now. This ends the link to ${peer}; it is tried again later.`
    : t.direction === 'rx' ? `Stop receiving ${name}. This ends the link to ${peer}.`
      : `Stop sending ${name}. This ends the link to ${peer} (the modem can't drop one file).${gentle ? ' It is marked Cancelled; Retry now sends it again.' : ''}`;
  const other = list.find((x) => x !== t);
  if (other) title += ` ${other.name} (${other.direction === 'rx' ? 'coming in' : 'going out'}) is cut too.`;
  return { label: 'Stop', disabled: false, title };
}
let fileStopPressed = null; // the id whose Stop this page sent; cleared once it is no longer in flight
function stopFile(id) {
  if (!id || fileStopPressed === id) return;
  fileStopPressed = id;
  renderFileStops();
  api('/api/file/stop', { id }).catch((err) => { fileStopPressed = null; renderFileStops(); toast(err.message); });
}
// The rows and the progress line follow the state: re-render a row when its Stop changes.
let fileStopShown = new Map(); // id -> JSON of fileStop() last rendered
function renderFileStops() {
  const ids = new Set([...(state.transfers || []).map((t) => t.deliveryId), ...fileStopShown.keys()]);
  if (fileStopPressed && !(state.transfers || []).some((t) => t.deliveryId === fileStopPressed)) fileStopPressed = null;
  for (const id of ids) {
    const d = id && deliveries.get(id);
    const now = d ? JSON.stringify(fileStop(state, d, { pressed: fileStopPressed })) : 'null';
    if ((fileStopShown.get(id) || 'null') !== now && d) renderDelivery(d);
    if (now === 'null') fileStopShown.delete(id); else fileStopShown.set(id, now);
  }
  const t = state.transfer;
  const d = t && t.deliveryId && (deliveries.get(t.deliveryId) || { id: t.deliveryId, dir: t.direction, name: t.name });
  const fs = d ? fileStop(state, d, { pressed: fileStopPressed }) : null;
  const b = $('transfer-stop');
  b.hidden = !fs;
  if (fs) Object.assign(b, { textContent: fs.label, disabled: fs.disabled, title: fs.title });
  b.dataset.id = fs ? d.id : '';
}
$('transfer-stop').addEventListener('click', (e) => stopFile(e.currentTarget.dataset.id));

// Every label in the same grid cell, only one visible: the button is as wide as
// the widest, so nothing after it moves when the label changes.
ui.mConnect.replaceChildren(...LINK_LABELS.map((l) => Object.assign(document.createElement('span'), { textContent: l })));
function applyLinkButton() {
  const lb = linkButton(state, { serverUp });
  for (const sp of ui.mConnect.children) sp.classList.toggle('on', sp.textContent === lb.label);
  ui.mConnect.disabled = lb.disabled;
  ui.mConnect.title = lb.title;
  ui.mConnect.setAttribute('aria-label', lb.label);
  ui.mConnect.dataset.action = lb.action || '';
  // Orange while a link is being made, up or closing (as the transfer bar);
  // red for Force disconnect (as errors); Connect as any menu-bar button.
  ui.mConnect.classList.toggle('link-busy', !['Connect', 'Force disconnect', 'Turn modem on'].includes(lb.label));
  ui.mConnect.classList.toggle('link-force', lb.label === 'Force disconnect');
}

// Status bar while the link closes (state.closing; section 5).
function closingText(c, s) {
  const peer = s.peer || 'the station';
  switch (c.mode) {
    case 'wait': return `Disconnecting from ${peer}: waiting for ${c.why || 'the transfer'}…`;
    case 'disconnect': return c.timedOut ? `No reply from ${peer} yet; Force disconnect closes the link` : `Disconnecting from ${peer}…`;
    case 'gap': {
      const f = (s.transfers || []).find((t) => t.deliveryId === c.deliveryId) || (c.deliveryId && deliveries.get(c.deliveryId));
      return `Stopping${f && f.name ? ` ${f.name}` : ''}: waiting for a gap from ${peer}…`;
    }
    case 'fallback': return `No reply from ${peer}; closing the link when the channel is clear…`;
    case 'force': return `Closing the link to ${peer} when the channel is clear…`;
    case 'drain': return 'Disconnected; reading the last data…';
    default: return '';
  }
}

function statusText() {
  if (!serverUp) {
    if (stopPhase === 'stopped') return stoppedText();
    if (setupActive()) return setupStoppedText(); // Change...: Station Setup stopped it (p014 d)
    const x = readUpdating(); // an update started from this page's Ortoo: it stops and starts again
    if (x) return updatingLate(x) ? notBackText(x) : `Updating to ${appName} ${x.version}...`;
    return `Lost connection to ${appName} server. Reconnecting…`;
  }
  // (Modem off V1) Ortoo does not connect to the modem while it is off.
  if (state.modemOff) return state.modemOff.phase === 'stopping' ? 'Turning the modem off...' : state.modemOff.phase === 'starting' ? 'Turning the modem on...' : MODEM_OFF_WHY;
  if (state.vara === 'connecting') return 'Connecting to modem…';
  if (state.vara !== 'online') return state.varaError
    ? `Modem offline: ${state.varaError}`
    : 'Modem offline. Is VardeFM running? Retrying every 5 s.';
  // (p018 round 2) The digipeater is said only at the status bar's right end ("Digipeater: on" /
  // "repeating now", renderState), not here too.
  return onlineStatusText();
}
// The status bar's tooltip while repeating: since when (local time), how many.
function repeatingTip() {
  const a = state.digi && state.vara === 'online' && serverUp ? state.digiActive : null;
  if (!a) return '';
  return `Repeating for other stations since ${new Date(a.since).toTimeString().slice(0, 8)} (${a.count} repeat${a.count === 1 ? '' : 's'}). Ask before you send: they would be interrupted.`;
}
function onlineStatusText() {
  // Our ping (server.js "Ping", state.ping): "Pinging X…" while it runs, through our own close
  // too; a close the operator started (Disconnect, Force), or one gone unanswered, says its own.
  if (state.cancelPending && state.session === 'connecting') return `Cancelling the call to ${state.cancelPending.target}: closing it at once if it answers…`;
  const pg = state.ping;
  const ownClose = !state.closing || (state.closing.by === 'ping' && !state.closing.timedOut);
  if (pg && state.session !== 'idle' && ownClose) return `Pinging ${pg.target}${pg.vias && pg.vias.length ? ` via ${pg.vias.join(', ')}` : ''}…`;
  const closing = state.session !== 'idle' && state.closing ? closingText(state.closing, state) : '';
  if (closing) return closing;
  const me = state.mycall || '';
  switch (state.session) {
    case 'connecting': return `${me} calling ${state.peer}…`;
    // (p018 look) as when idle, "Connected" for "Listening": the bar above the messages names the station
    case 'connected': return `${state.modem ? state.modem.label : 'Modem'}  ·  ${me}  ·  Connected`;
    case 'disconnecting': return `Disconnecting from ${state.peer}…`;
    default: return `${state.modem ? state.modem.label : 'Modem'}`
      + `  ·  ${me}  ·  Listening${settings.listen === false ? ' off' : ''}`;
  }
}

// Connected modem's capabilities (server: MODEM_CAPS). Until it is known:
// VardeFM's, with Connect's Via usable (the VERSION reply decides); most
// controls are disabled offline anyway.
const NO_MODEM_CAPS = { kiss: 'probe', listenCq: false, cqframe: false, via: false, nativeVia: true, ackInSession: true, snr: true, gentleStop: true, levelsProbe: true, levels: false };
function caps() {
  return (state.modem && state.modem.caps) || NO_MODEM_CAPS;
}
function modemLabel() {
  return state.modem ? state.modem.name : 'this modem';
}
function notAvailable() {
  return `Not available on ${modemLabel()}`;
}
// CQ / Broadcast with no KISS port: VardeFM has one only in the unproto-kiss build.
function noKissNote() {
  if (state.modemOff) return MODEM_OFF_WHY;
  return `${notAvailable()}: its KISS port is not connected`;
}
// Store-and-forward file relaying: VardeFM has no live Via for files and
// confirms them in session. Send File then has To / Via fields.
function storeForward() {
  const c = caps();
  return !c.via && !!c.ackInSession;
}

// "Disconnect after my file is delivered": the checkbox's tooltip and Help →
// Send File say what it does. 10 s: server.js AFTER_FILE_QUIET_MS.
const AFTER_FILE_TEXT = 'After the other station confirms your file, and no chat or file has been sent or received for 10 s.';
function renderAfterFileText() {
  $('lbl-afterfile').title = AFTER_FILE_TEXT;
  $('help-afterfile').textContent = AFTER_FILE_TEXT;
}

// Via 1 / Via 2: Broadcast's follow VardeFM's KISS port (they are
// digipeaters for Broadcast and CQ); Connect's follow caps().nativeVia
// (VardeFM 0.3.2+, and while no modem has been detected yet). Disabled where
// there is no Via (Connect's also cleared). Files are relayed with Send File →
// Via either way.
function broadcastViaOk() {
  return state.kiss === 'online';
}
function applyViaCaps() {
  const c = caps();
  const bcWhy = noKissNote();
  const fields = [['bc-via1', bcWhy, broadcastViaOk()], ['bc-via2', bcWhy, broadcastViaOk()],
    ['cq-via1', bcWhy, broadcastViaOk()], ['cq-via2', bcWhy, broadcastViaOk()],
    ['via1', connectViaNote(), !!c.nativeVia], ['via2', connectViaNote(), !!c.nativeVia]];
  for (const [id, why, ok] of fields) {
    const input = $(id);
    input.disabled = !ok;
    // Runs on every state/settings event: a KISS blip while the Broadcast or
    // CQ dialog is open must not wipe the typed Vias (a disabled field isn't sent).
    if (!ok && !id.startsWith('bc-') && !id.startsWith('cq-')) input.value = '';
    // Title on the label too: a disabled input may not show its own tooltip.
    input.title = input.closest('label').title = ok ? '' : why;
  }
  updateConnectRoute(); // Via on or off (and a disabled Via emptied): the route line follows
  // VardeFM's Connect Via (live link through --digi modems) is not Send File's
  // Via (store-and-forward through Ortoo stations): say so under the fields.
  const note = $('connect-via-note');
  const varde = !!state.modem && !!c.nativeVia;
  note.hidden = !varde;
  note.textContent = varde
    ? 'Via: stations with Digipeater ticked in Station Setup, up to 2, for a live link. To relay a file through Ortoo stations, use Send File → Via.'
    : '';
}
// Our own call sign, SSID included (N3LO may call N3LO-5), in any case.
const myCallsign = () => String(settings.callsign || state.mycall || '').trim().toUpperCase();
const isOwnCall = (c) => !!myCallsign() && String(c || '').trim().toUpperCase() === myCallsign();
const ownCallText = () => `That's your own call sign (${myCallsign()}).`;

// Must match VARDEFM_NATIVE_VIA in server.js.
const VARDEFM_NATIVE_VIA = '0.3.2';
function connectViaNote() {
  const m = state.modem;
  const relay = storeForward() ? '. To relay a file, use Send File → Via' : '';
  if (m) {
    return `Needs VardeFM ${VARDEFM_NATIVE_VIA}+${m.version ? ` (this is ${m.version})` : ''}${relay}`;
  }
  return `Not available on ${modemLabel()}${relay ? `: ${relay.slice(2)}` : ''}`;
}

// One S/N reading, as the page shows it everywhere: 4 signal bars, the number
// and the word ("21.3 dB good"), in the band's colour; with no reading, 4 dashed
// bars and "not known". The rule (bands, words, bars) is public/snr-band.js
// snrBand(), the server's too. Colours: .snr-good / -fair / -poor / -none, the
// frame's --rx / --warn / --tx / --muted, and in the message pane the scheme's
// own --scr-ok / --scr-warn / --scr-fail / --scr-muted (style.css).
const SVG_NS = 'http://www.w3.org/2000/svg';
function snrView(db) {
  const b = snrBand(db);
  const el = document.createElement('span');
  el.className = `snr-val snr-${b.band}`;
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('class', 'snr-bars');
  svg.setAttribute('viewBox', '0 0 15 12');
  svg.setAttribute('aria-hidden', 'true');
  for (let i = 0; i < 4; i++) {
    const r = document.createElementNS(SVG_NS, 'rect');
    const h = 3 * (i + 1); // 3, 6, 9, 12: rising, bottom-aligned
    r.setAttribute('x', String(4 * i + 0.5));
    r.setAttribute('y', String(12 - h + 0.5));
    r.setAttribute('width', '2.5');
    r.setAttribute('height', String(h - 1));
    r.setAttribute('class', i < b.bars ? 'on' : 'off');
    svg.append(r);
  }
  // The word in its own span: a narrow bar above the messages leaves it out (style.css; p018 look).
  el.append(svg, ...(b.bars ? [`${snrText(db)} dB`, Object.assign(document.createElement('span'), { className: 'snr-word', textContent: ` ${b.word}` })] : [b.word]));
  return el;
}

// The bar above the messages while connected on VardeFM (p018 look; the status bar before):
// "I hear them 14.2 dB good", "They hear me 9.8 dB fair": how well I hear the peer, how well the
// peer hears me, as its Ortoo reports it. Routed (state.route): both are the last hop's,
// "I hear them 14.2 dB good (N3LO-7)", "They hear me 9.8 dB fair (last hop)": the digipeater next
// to us, and how well the peer hears the one next to it.
function renderSnr(connected) {
  const sn = connected ? state.snr : null;
  $('snr').hidden = !sn;
  if (!sn) return;
  const rx = $('snr-rx');
  const tx = $('snr-tx');
  const route = Array.isArray(state.route) ? state.route : [];
  const near = route[0];
  const far = route[route.length - 1];
  const lbl = (t) => Object.assign(document.createElement('span'), { className: 'snr-lbl', textContent: t });
  rx.replaceChildren(lbl('I hear them'), ' ', snrView(sn.rx), near ? ` (${near})` : '');
  tx.replaceChildren(lbl('They hear me'), ' ', snrView(sn.tx), near ? ' (last hop)' : '');
  if (near) {
    rx.title = sn.rx === null ? `No S/N reading of ${near} yet`
      : `S/N of ${near} (digipeater) repeating ${state.peer}, here (highest of the last 10 s); hops further along are not measured`;
    tx.title = sn.tx === null
      ? `${state.peer} has not reported how well it hears ${far} (only Ortoo stations report it)`
      : `How well ${state.peer} hears ${far}'s repeat of you (last hop), reported ${ago(sn.txAt)}`;
    return;
  }
  rx.title = sn.rx === null ? `No S/N reading of ${state.peer} yet` : `S/N of ${state.peer}'s signal here (highest of the last 10 s)`;
  tx.title = sn.tx === null
    ? `${state.peer} has not reported how well it hears you (only Ortoo stations report it)`
    : `S/N of your signal at ${state.peer}, reported ${ago(sn.txAt)}`;
}

function renderState() {
  monCallsOffer();
  renderFormsUpdate(); // (0.1.10 B) the dot on Forms, the line in its menu
  const online = serverUp && state.vara === 'online';
  const idle = state.session === 'idle';
  const connected = online && state.session === 'connected';

  // Status bar (p018 step 2). BUSY: green while the channel is busy. TX: red while transmitting;
  // grey with "TX?" when the modem's PTT seems stuck, "Audio?" when the modem's log has an audio
  // stream error (the server's warning as the tooltip).
  const tx = online && state.ptt;
  const busy = online && !!state.busy;
  const stuck = online && state.pttStuck ? state.pttStuck : null;
  const audio = !stuck && serverUp && state.modemAudio ? state.modemAudio : null;
  $('dot-busy').className = 'dot' + (busy ? ' busy' : '');
  $('st-busy').title = busy ? 'Channel busy (receiving)' : 'Channel clear';
  ui.dotRxTx.className = 'dot' + (stuck || audio ? ' stuck' : tx ? ' tx' : '');
  ui.lblRxTx.textContent = stuck ? 'TX?' : audio ? 'Audio?' : 'TX';
  ui.dotRxTx.title = stuck ? stuck.text : audio ? audio.text : tx ? 'Transmitting' : 'Not transmitting';
  $('st-tx').title = ui.dotRxTx.title;
  renderStationMode();
  const onOff = (on) => (on ? 'on' : 'off');
  // Digipeater: the running modem's (run.json), only while it answers; "repeating now" here too, as the
  // modem line that also says it may be cut short (review)
  const digi = online && state.digi ? (state.digiActive ? 'repeating now' : 'on') : 'off';
  $('st-flags').textContent = `Digipeater: ${digi} · Relay files: ${onOff(settings.relayFiles !== false)} · Relay broadcasts: ${onOff(settings.relayBroadcasts !== false)}`;
  $('st-flags').title = [`${$('st-flags').textContent}\nDigipeater (Station Setup); Relay files and Relay broadcasts for other stations (Chat Setup)`, repeatingTip()].filter(Boolean).join('\n');

  // TCP dot: modem link health
  const tcp = !serverUp ? 'bad' : state.vara === 'online' ? 'ok' : state.vara === 'connecting' ? 'warn' : 'bad';
  ui.dotTcp.className = `dot ${tcp}`;
  ui.dotTcp.title = `Modem TCP: ${serverUp ? state.vara : 'server unreachable'}`
    + (state.modem ? ` (${state.modem.label})` : '');

  ui.status.textContent = statusText();
  ui.status.title = ui.status.textContent; // full text on hover when it's cut off
  ui.buffer.textContent = connected && state.buffer > 0 && !state.transfer ? `${state.buffer} B queued` : '';
  renderSnr(connected);
  $('relayq').hidden = !state.relayQueue;
  $('relayq').textContent = state.relayQueue ? `Relay queue: ${state.relayQueue}` : '';

  applyLinkButton();
  renderModemOff();
  renderRxLevel();
  const sending = !!(state.transfer && state.transfer.direction === 'tx');
  const needLink = connected ? '' : ' (connect to a station first)';
  const transitional = state.session === 'connecting' || state.session === 'disconnecting';
  const kissUp = state.kiss === 'online';
  // CQ: link → data port; idle → KISS "CQ" frame. CQ / unconnected Broadcast
  // only while VardeFM's KISS port answers.
  const how = connected ? `to ${state.peer}` : 'to all stations (choose the Vias first)';
  $('m-cq').disabled = !kissUp || transitional;
  $('m-cq').title = kissUp ? `Send CQ ${how}` : noKissNote();
  $('m-broadcast').disabled = !(connected || (state.session === 'idle' && kissUp));
  $('m-broadcast').title = connected
    ? `Send a long message to ${state.peer}`
    : kissUp
      ? `Send an unconnected broadcast to ALL (via the ${modemLabel()} KISS port)`
      : noKissNote();
  applyViaCaps();
  renderAfterFileText();
  lvRefresh();
  const sf = storeForward();
  const pingNow = state.ping ? `Not while pinging ${state.ping.target}` : ''; // server.js refuses it too (R1)
  $('m-sendfile').disabled = !!state.modemOff || !!pingNow || (sf ? !online : (!connected || sending));
  $('m-sendfile').title = (state.modemOff ? MODEM_OFF_WHY : '') || pingNow || (sf
    ? (online ? 'Send a file, directly or through up to two relays (Via)' : modemWhy())
    : sending ? 'A file is already being sent' : 'Send a file to the connected station' + needLink);
  // (review) a saved form's Send... follows the same rules
  $('fs-send').disabled = $('m-sendfile').disabled;
  $('fs-send').title = $('fs-send').disabled ? $('m-sendfile').title : 'Send File with this file in it';

  // file transfer progress
  const t = state.transfer;
  $('transfer').hidden = !t;
  if (t) {
    const pct = t.size ? Math.round((t.done / t.size) * 100) : 100;
    $('transfer-label').textContent = `${t.direction === 'tx' ? '↑' : '↓'} ${t.name} ${pct}%`;
    $('transfer-label').title = $('transfer-label').textContent; // the name in full when it is cut short
    $('transfer-fill').style.width = `${pct}%`;
  }
  renderFileStops();

  ui.message.disabled = !connected;
  ui.message.placeholder = connected ? `Type a message to ${state.peer}` : '';
  $('send-btn').disabled = !connected; // (p018 look) sends as Enter does
  renderChatBar();

  // Own call first: two stations' tabs must not look alike (Stop on the wrong one).
  const me = myCallsign();
  document.title = [me, appName, connected && state.peer].filter(Boolean).join(' · ');
  $('mycall').textContent = me;
  $('mycall').hidden = !me;

  if (ui.dlgConnect.open) syncConnectDialog();
  syncOnFreqPing();
  // By the row, not storeForward(): a modem that drops out still has to re-enable the Vias.
  if ($('dlg-sendfile').open && !$('sf-route').hidden) updateRouteNote();
}

// (p018 look) The bar above the messages: the link, how long it has been up, S/N (renderSnr), Clear.
// "Not connected" (also with the modem offline); "Calling X…"; "Connected to X" (via the digipeaters);
// "Disconnecting from X…". How long: from the link's own line ("Connected to X…" / "Incoming
// connection from X… Link established", linkUpAt), so a reload keeps it; else from when this page saw
// the link come up. A link-up line counts only if it arrived after this page last saw no link (a
// line of an earlier link does not). Order by a counter, not the clock: two events can share a
// millisecond.
let linkSeq = 0;       // counts link-up lines and no-link sightings, in order
let linkUpAt = 0;      // ts of the newest link-up line received (renderLine)
let linkUpArrived = 0; // linkSeq when that line arrived here
let linkSeenAt = 0;    // when this page first saw the current link (0: not linked)
let noLinkSeenAt = 0;  // linkSeq when this page last saw no link (idle, calling or closing)
function renderChatBar() {
  const online = serverUp && state.vara === 'online';
  const s = online ? state.session : 'idle';
  const peer = state.peer || '';
  const route = Array.isArray(state.route) && state.route.length ? ` via ${state.route.join(', ')}` : '';
  const link = s === 'connected' ? 'connected' : s === 'connecting' ? 'calling' : s === 'disconnecting' ? 'closing' : 'idle';
  if (link !== 'connected') noLinkSeenAt = ++linkSeq;
  if (link !== 'connected') linkSeenAt = 0; else if (!linkSeenAt) linkSeenAt = Date.now();
  $('chat-head').dataset.link = link;
  $('link-dot').className = `dot${link === 'connected' ? ' ok' : link === 'idle' ? '' : ' warn'}`;
  $('chat-title').textContent = link === 'connected' ? `Connected to ${peer}${route}`
    : link === 'calling' ? `Calling ${peer}${route}…`
      : link === 'closing' ? `Disconnecting from ${peer}…` : 'Not connected';
  renderChatTime();
}
function renderChatTime() {
  const el = $('chat-time');
  if (!linkSeenAt) { el.textContent = ''; return; }
  const since = linkUpAt && linkUpArrived > noLinkSeenAt && linkUpAt <= Date.now() + 5000 ? Math.min(linkUpAt, Date.now()) : linkSeenAt;
  const secs = Math.max(0, Math.floor((Date.now() - since) / 1000));
  const h = Math.floor(secs / 3600);
  const mm = pad(Math.floor((secs % 3600) / 60));
  el.textContent = h ? `${h}:${mm}:${pad(secs % 60)}` : `${mm}:${pad(secs % 60)}`;
}
setInterval(renderChatTime, 1000);

function pad(n) { return String(n).padStart(2, '0'); }
// "13:51" (p018 look): the messages' and Deliveries' time; fmtTime's "13:51:20" on hover.
function fmtHM(ts) {
  const d = new Date(ts);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
function fmtTime(ts) {
  const d = new Date(ts);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

// A page marker renders as a horizontal divider, not as text. This app sends
// "---"; "[PAGE]" (sent by older VaraLink versions) is still recognised.
const PAGE_MARK_RE = /^(?:---|\[PAGE\])$/;
function pageBreak() {
  return Object.assign(document.createElement('div'), { className: 'page-break', role: 'separator' });
}

function appendLine(entry) {
  const nearBottom = ui.screen.scrollHeight - ui.screen.scrollTop - ui.screen.clientHeight < 40;
  const el = renderLine(entry);
  ui.screen.appendChild(el);
  while (ui.screen.children.length > 1000) ui.screen.firstChild.remove();
  if (nearBottom || (el.classList.contains('line') && entry.kind === 'tx')) ui.screen.scrollTop = ui.screen.scrollHeight;
}

// (p018 round 3) When the messages get smaller (the Comms Monitor shown, a splitter dragged, the window
// resized), they stay on the newest line, unless scrolled back to read: the place is kept then.
let chatAtEnd = true;
ui.screen.addEventListener('scroll', () => { chatAtEnd = ui.screen.scrollHeight - ui.screen.scrollTop - ui.screen.clientHeight < 40; }, { passive: true });
new ResizeObserver(() => { if (chatAtEnd) ui.screen.scrollTop = ui.screen.scrollHeight; }).observe(ui.screen);

// A line changed in place by server.js (e.g. "Broadcast repeated by W6ABC: 3 of 5 packets").
function updateLine(entry) {
  const old = ui.screen.querySelector(`[data-log-id="${Number(entry.id)}"]`);
  if (old) old.replaceWith(renderLine(entry));
}

// A link-up line (server.js onConnected): "Connected to X[ via …][ (NARROW)]"
// or "Incoming connection from X[ via …]. Link established". Returns [before, word, after]
// with the word the page shows in the OK colour, else null. Never "Disconnected" or
// the modem/KISS lines ("Connected to VardeFM at …"): X must be a callsign the whole way.
const LINK_UP_CALL = '[A-Z0-9/]+(?:-[0-9]{1,2})?';
const LINK_UP_OUT_RE = new RegExp(String.raw`^(Connected)( to ${LINK_UP_CALL}(?: via ${LINK_UP_CALL}(?:,? ${LINK_UP_CALL})*)?(?: \([A-Z]+\))?)$`);
const LINK_UP_IN_RE = new RegExp(String.raw`^(Incoming connection from ${LINK_UP_CALL}(?: via ${LINK_UP_CALL}(?: ${LINK_UP_CALL})*)?\. )(Link established)$`);
function linkUpParts(text) {
  let m = LINK_UP_OUT_RE.exec(text);
  if (m) return ['', m[1], m[2]];
  m = LINK_UP_IN_RE.exec(text);
  return m ? [m[1], m[2], ''] : null;
}

// S/N inside a message-pane line, as bars + coloured number + word (snrView; .screen colours).
// The Ping result line: "18.2 dB good" and ": not known"; the level test line: its last "S/N x dB"
// or "S/N -". The text reads the same, but for "S/N -", which reads "S/N not known".
const PING_SNR_RE = /(-?\d+\.\d) dB (?:good|fair|poor)|: not known/g;
const LEVEL_SNR_RE = /S\/N (?:(-?\d+\.\d) dB|-)$/g;
// text cut at each match of re (global); view(match) gives what replaces it.
function withSnr(text, re, view) {
  const parts = [];
  let last = 0;
  for (const m of text.matchAll(re)) {
    parts.push(text.slice(last, m.index), ...view(m));
    last = m.index + m[0].length;
  }
  parts.push(text.slice(last));
  return parts.filter((x) => x !== '');
}

// The element for one log entry (data-log-id = its id).
function renderLine(entry) {
  // A marker that arrived as a message/packet of its own (KISS broadcast or
  // data link): just the divider, no timestamp or callsign.
  if (entry.kind !== 'sys' && PAGE_MARK_RE.test(entry.text.trim())) {
    const br = pageBreak();
    br.dataset.logId = entry.id;
    return br;
  }

  const p = document.createElement('div');
  p.dataset.logId = entry.id;
  p.className = `line ${entry.kind}`;
  // Broadcasts and CQ frames, sent or received: the Ortoo scheme shows them amber (p018 look).
  if (entry.via === 'broadcast' || entry.via === 'cqframe') p.classList.add('bc');
  // Delivery results (server.js): ok = ✓ Delivered, fail = ✗ …, warn = ? no confirmation
  if (['ok', 'fail', 'warn'].includes(entry.tone)) p.classList.add(`tone-${entry.tone}`);

  const ts = document.createElement('span');
  ts.className = 'ts';
  ts.textContent = `${fmtHM(entry.ts)} `;
  ts.title = fmtTime(entry.ts);
  p.appendChild(ts);

  if (entry.kind === 'sys') {
    // A file line (received, sending/sent, delivery result) carries its delivery id and file name (server.js
    // finishRxFile, sentRef): the name becomes a link to the quick view.
    const at = entry.delivery && entry.fileName ? entry.text.indexOf(entry.fileName) : -1;
    const up = at === -1 ? linkUpParts(entry.text) : null;
    if (Object.hasOwn(LINE_ACTIONS, String(entry.action))) {
      // A line that opens something (server.js addLog's action; never by its text): the whole sentence.
      p.append('*** ', actionLink(entry.text, LINE_ACTIONS[entry.action]));
    } else if (up) {
      p.classList.add('link-up-line'); // the whole line green in the Ortoo scheme (p018 look)
      linkUpAt = Number(entry.ts) || 0; linkUpArrived = ++linkSeq; // the chat bar's "how long"
      p.append(`*** ${up[0]}`, Object.assign(document.createElement('span'), { className: 'link-up', textContent: up[1] }), up[2]);
    } else if (at === -1 && entry.text.startsWith('Ping ')) {
      // The Ping result line (server.js pingResult): each reading as snrView, the text the same.
      p.append('*** ', ...withSnr(entry.text, PING_SNR_RE, (m) => (m[1] ? [snrView(Number(m[1]))] : [': ', snrView(null)])));
    } else if (at === -1) {
      p.appendChild(document.createTextNode(`*** ${entry.text}`));
    } else {
      p.append(`*** ${entry.text.slice(0, at)}`, fileLink(entry.fileName, entry.delivery), entry.text.slice(at + entry.fileName.length));
    }
  } else {
    const who = document.createElement('span');
    who.className = 'who';
    const me = state.mycall || 'ME';
    // A received CQ frame needs no label: its text already reads "CQ from K1ABC".
    who.textContent = entry.via === 'cqframe'
      ? (entry.kind === 'tx' ? `${me} → ALL (CQ): ` : '')
      : entry.via === 'broadcast'
        ? (entry.kind === 'tx'
          ? `${me} → ALL (broadcast): `
          : `Broadcast from ${entry.peer || '?'}${entry.to ? ` to ${entry.to}` : ''}: `)
        : `${entry.kind === 'tx' ? me : (entry.peer || 'PEER')}: `;
    p.appendChild(who);
    // A level test run's line marked levelTest (a typed look-alike is not): its S/N as snrView
    // ("S/N -": not known). (0.1.9 part 3, item 2) The server no longer puts other stations' level
    // tests in the messages (the Comms Monitor has them), so it sends no such line now.
    if (entry.levelTest) {
      p.append(...withSnr(entry.text, LEVEL_SNR_RE, (m) => ['S/N ', snrView(m[1] ? Number(m[1]) : null)]));
      return p;
    }
    // Pages inside one message ("page1\n---\npage2"): divider between them;
    // the line breaks around the marker are dropped, since the divider replaces them.
    entry.text.split(/\r?\n?^(?:---|\[PAGE\])$\r?\n?/m).forEach((part, i) => {
      if (i > 0) p.appendChild(pageBreak());
      if (part) p.appendChild(document.createTextNode(part));
    });
  }

  return p;
}

// ----------------------------------------------- message display look --
// Settings → Font Size / Colour. Applies to the message display only and is
// saved to settings.json (fontSize, colorTheme, customBg, customText).
// FONT_SIZES and the theme ids must match the lists in server.js.

const FONT_SIZES = [10, 11, 12, 14, 16, 18, 20];
// link: [colour, hover] for file names, a blue/violet set apart in hue from
// the theme's text (never green/red/amber: those are the delivery tones);
// all at least 5.9:1 against the background. ok: the OK/success colour
// ("✓ Delivered", the word "Connected" of a link-up line), at least 4.5:1.
// (p018 look) Ortoo: the approved mockup's colours (p018 fix2: a choice; new installs start with Dark
// Blue, settings.default.json; a scheme saved before is never changed). Its own colours for the sent
// lines (tx), the warn / fail tones, broadcasts (bc), and Deliveries' panel (panel; the others draw
// Deliveries on their bg).
const THEMES = [
  { id: 'ortoo', name: 'Ortoo', bg: '#0b0f14', text: '#e6edf3', link: ['#5fd0db', '#9be6ec'], ok: '#3fb950', warn: '#e3b341', fail: '#f85149', tx: '#5fd0db', bc: '#f2c46d', panel: '#161c24' },
  { id: 'black', name: 'Black', bg: '#000000', text: '#ffffff', link: ['#a5b4fc', '#c7d2fe'], ok: '#4dff88' },
  { id: 'white', name: 'White', bg: '#ffffff', text: '#000000', link: ['#4338ca', '#5b50e6'], ok: '#13702f' },
  { id: 'dark-green', name: 'Dark Green', bg: '#0d1a0d', text: '#00ff00', link: ['#a5b4fc', '#c7d2fe'], ok: '#4dff88' },
  { id: 'dark-blue', name: 'Dark Blue', bg: '#0a0a2e', text: '#00cfff', link: ['#c4b5fd', '#ddd6fe'], ok: '#4dff88' },
  { id: 'solarized-dark', name: 'Solarized Dark', bg: '#002b36', text: '#839496', link: ['#a5b4fc', '#c7d2fe'], ok: '#4dff88' },
  { id: 'monokai', name: 'Monokai', bg: '#272822', text: '#f8f8f2', link: ['#b4a7ff', '#cfc6ff'], ok: '#4dff88' },
  { id: 'dracula', name: 'Dracula', bg: '#282a36', text: '#f8f8f2', link: ['#bd93f9', '#d4b8ff'], ok: '#4dff88' },
  { id: 'nord', name: 'Nord', bg: '#2e3440', text: '#d8dee9', link: ['#c4b5fd', '#ddd6fe'], ok: '#4dff88' },
  { id: 'gruvbox-dark', name: 'Gruvbox Dark', bg: '#282828', text: '#ebdbb2', link: ['#a5b4fc', '#c7d2fe'], ok: '#4dff88' },
];
// Custom colours: whichever of these contrasts more with the background.
const LINK_ON_DARK = ['#a5b4fc', '#c7d2fe'];
const LINK_ON_LIGHT = ['#4338ca', '#5b50e6'];

function currentFontSize() {
  return FONT_SIZES.includes(Number(settings.fontSize)) ? Number(settings.fontSize) : 14;
}
function activeTheme() {
  if (settings.colorTheme === 'custom') return 'custom';
  return THEMES.some((t) => t.id === settings.colorTheme) ? settings.colorTheme : 'dark-blue'; // (fix2) as a new install
}
function currentColours() {
  if (activeTheme() === 'custom') return { bg: settings.customBg || '#000000', text: settings.customText || '#ffffff' };
  return THEMES.find((t) => t.id === activeTheme());
}

// Relative luminance (0 = black, 1 = white) of a #rrggbb colour.
function luminance(hex) {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

// Colours one message area (the real one, or the Custom Colour preview).
// Callsign colours (red = sent, green = received) get darker on light backgrounds.
function paintScreen(el, bg, text, size, link, ok, own = {}) {
  const light = luminance(bg) > 0.45;
  const [linkColour, linkHover] = link
    || (contrast(LINK_ON_DARK[0], bg) >= contrast(LINK_ON_LIGHT[0], bg) ? LINK_ON_DARK : LINK_ON_LIGHT);
  el.style.setProperty('--scr-link', linkColour);
  el.style.setProperty('--scr-link-hover', linkHover);
  el.style.setProperty('--scr-bg', bg);
  el.style.setProperty('--scr-text', text);
  el.style.setProperty('--scr-tx', own.tx || (light ? '#c62828' : '#ff5c5c'));
  if (own.bc) el.style.setProperty('--scr-bc', own.bc); else el.style.removeProperty('--scr-bc');
  el.style.setProperty('--scr-rx', light ? '#1b7a3d' : '#45d483');
  // Delivery-line colours: of a bright and a dark variant, whichever contrasts
  // more with this background (all built-in themes get at least 4.5:1).
  // A scheme's own OK (and Ortoo's warn / fail) colour wins (Custom has none).
  for (const [tone, bright, dark] of TONE_COLOURS) {
    const mine = tone === 'ok' ? ok : own[tone];
    el.style.setProperty(`--scr-${tone}`, mine || (contrast(bright, bg) >= contrast(dark, bg) ? bright : dark));
  }
  el.style.fontSize = `${size}px`;
}

const TONE_COLOURS = [
  ['ok', '#4dff88', '#13702f'],   // green
  ['fail', '#ff7a7a', '#b3141b'], // red
  ['warn', '#ffc940', '#8a5300'], // amber
];

// WCAG contrast ratio of two #rrggbb colours (1 to 21).
function contrast(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

function applyDisplay() {
  const c = currentColours();
  const { bg, text, link, ok } = c;
  paintScreen(ui.screen, bg, text, currentFontSize(), link, ok, c);
  // Deliveries panel: same theme and status colours as the display (Ortoo: on its panel colour), own font size.
  paintScreen($('deliveries'), c.panel || bg, text, 13, link, ok, c);
  // (fix2) The Comms Monitor's text area: the scheme's colours too, as the messages (its own 13 px).
  paintScreen($('monitor'), bg, text, 13, link, ok, c);
  // The scheme's own line look (style.css .screen[data-scheme="ortoo"]).
  ui.screen.dataset.scheme = activeTheme();
  $('deliveries').dataset.scheme = activeTheme();
  $('monitor').dataset.scheme = activeTheme();
  buildFontMenu();
  buildColourMenu();
  queueMicrotask(() => applyDeliveriesLayout()); // the chat's least height follows the font (p018 step 3, review)
}

// Applies at once, then saves to settings.json (the server echoes it back
// on the 'settings' event).
function saveDisplay(patch) {
  settings = { ...settings, ...patch };
  applyDisplay();
  api('/api/settings', patch).catch((err) => toast(`Could not save display settings: ${err.message}`));
}

// -------------------------------------------------------- settings menu --

const settingsMenu = $('settings-menu');
const helpMenu = $('help-menu'); // the Help menu (help menu section below)
const formsMenu = $('forms-menu'); // (p018 round 3) the toolbar's Forms (Forms section below)

function menuItem(label, { checked = false, swatch = null, onClick }) {
  const b = document.createElement('button');
  b.type = 'button';
  b.setAttribute('role', 'menuitemradio');
  b.setAttribute('aria-checked', String(checked));
  b.append(Object.assign(document.createElement('span'), { className: 'check', textContent: checked ? '✓' : '' }));
  if (swatch) {
    const sw = Object.assign(document.createElement('span'), { className: 'swatch', textContent: 'A' });
    sw.style.background = swatch.bg;
    sw.style.color = swatch.text;
    b.append(sw);
  }
  b.append(Object.assign(document.createElement('span'), { className: 'label', textContent: label }));
  b.addEventListener('click', () => { closeMenus(); onClick(); });
  return b;
}

function buildFontMenu() {
  const size = currentFontSize();
  $('font-menu').replaceChildren(...FONT_SIZES.map((n) =>
    menuItem(String(n), { checked: n === size, onClick: () => saveDisplay({ fontSize: n }) })));
}

function buildColourMenu() {
  const active = activeTheme();
  const presets = THEMES.map((t) =>
    menuItem(t.name, { checked: t.id === active, swatch: t, onClick: () => saveDisplay({ colorTheme: t.id }) }));
  const custom = menuItem(active === 'custom' ? 'Custom' : 'Custom...', {
    checked: active === 'custom',
    swatch: active === 'custom' ? currentColours() : null,
    onClick: openCustomColour,
  });
  $('colour-menu').replaceChildren(...presets, document.createElement('hr'), custom);
}

function closeSubmenus(except) {
  settingsMenu.querySelectorAll('.submenu-host').forEach((host) => {
    if (host === except) return;
    host.querySelector('.submenu').hidden = true;
    host.firstElementChild.setAttribute('aria-expanded', 'false');
  });
}
function openSubmenu(host, focusFirst) {
  closeSubmenus(host);
  const sub = host.querySelector('.submenu');
  sub.hidden = false;
  host.firstElementChild.setAttribute('aria-expanded', 'true');
  if (focusFirst) (sub.querySelector('[aria-checked="true"]') || sub.querySelector('button')).focus();
}
function openMenu() {
  closeMenus(); // one menu open at a time (Help)
  settingsMenu.hidden = false;
  $('m-settings').setAttribute('aria-expanded', 'true');
  refreshStopSoon(); // never alongside a live GET /api/stop (p014 g review)
}
function closeMenus() {
  closeSubmenus();
  settingsMenu.hidden = true;
  $('m-settings').setAttribute('aria-expanded', 'false');
  helpMenu.hidden = true;
  $('m-help').setAttribute('aria-expanded', 'false');
  formsMenu.hidden = true; // (p018 round 3) the toolbar's Forms
  $('m-forms').setAttribute('aria-expanded', 'false');
}

$('m-settings').addEventListener('click', () => (settingsMenu.hidden ? openMenu() : closeMenus()));
$('m-settings').addEventListener('keydown', (e) => {
  if (e.key === 'ArrowDown') { e.preventDefault(); openMenu(); settingsMenu.querySelector('button').focus(); }
});
$('mi-chat-setup').addEventListener('click', () => { closeMenus(); openChatSetup(); });
$('mi-chat-setup').addEventListener('mouseenter', () => closeSubmenus());
$('mi-levels').addEventListener('click', () => { closeMenus(); openLevels(); });
$('mi-levels').addEventListener('mouseenter', () => closeSubmenus());
$('mi-station-setup').addEventListener('click', () => { closeMenus(); openStation(); });
$('mi-station-setup').addEventListener('mouseenter', () => closeSubmenus());
$('mi-stop').addEventListener('click', () => { closeMenus(); openStop(); });
$('mi-stop').addEventListener('mouseenter', () => closeSubmenus());
settingsMenu.querySelectorAll('.submenu-host').forEach((host) => {
  host.addEventListener('mouseenter', () => openSubmenu(host, false));
  host.firstElementChild.addEventListener('click', () => openSubmenu(host, false));
});

// Keyboard: Up/Down move within a menu, Right opens a submenu, Left/Esc go back.
settingsMenu.addEventListener('keydown', (e) => {
  const item = e.target.closest('button');
  if (!item) return;
  const menu = item.closest('[role="menu"]');
  const items = [...menu.children]
    .map((c) => (c.matches('button') ? c : c.querySelector(':scope > button')))
    .filter((b) => b && !b.disabled); // a disabled item (Audio Level Check) can't take focus
  const host = item.parentElement.matches('.submenu-host') ? item.parentElement : null;
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    const i = items.indexOf(item);
    items[(i + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length].focus();
  } else if (e.key === 'ArrowRight' && host) {
    e.preventDefault();
    openSubmenu(host, true);
  } else if ((e.key === 'ArrowLeft' || e.key === 'Escape') && menu.classList.contains('submenu')) {
    e.preventDefault();
    const parent = menu.closest('.submenu-host');
    closeSubmenus();
    parent.firstElementChild.focus();
  } else if (e.key === 'Escape') {
    e.preventDefault();
    closeMenus();
    $('m-settings').focus();
  }
});

// --------------------------------------------------------------- help menu --
//
// At the right end of the bar: About Ortoo... (/api/about), the Quick Start and the Full Guide (served
// by Ortoo itself from this PC, in a new tab), the Help topics dialog, and Report a problem (GitHub
// Issues, needs internet). The guide items are greyed when /api/about says the file is not in this copy
// (the USB-stick bundle); Report a problem waits for its address from /api/about.

let aboutInfo = null; // the last /api/about

function openHelpMenu() {
  closeMenus();
  helpMenu.hidden = false;
  $('m-help').setAttribute('aria-expanded', 'true');
}
$('m-help').addEventListener('click', () => (helpMenu.hidden ? openHelpMenu() : closeMenus()));
$('m-help').addEventListener('keydown', (e) => {
  if (e.key === 'ArrowDown') { e.preventDefault(); openHelpMenu(); helpMenu.querySelector('button:not(:disabled)').focus(); }
});
helpMenu.addEventListener('keydown', (e) => {
  const item = e.target.closest('button');
  if (!item) return;
  const items = [...helpMenu.querySelectorAll(':scope > button')].filter((b) => !b.disabled);
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    const i = items.indexOf(item);
    items[(i + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length].focus();
  } else if (e.key === 'Escape') {
    e.preventDefault();
    closeMenus();
    $('m-help').focus();
  }
});
const openTab = (url) => window.open(url, '_blank', 'noopener');
$('mi-about').addEventListener('click', () => { closeMenus(); openAbout(); });
$('mi-update').addEventListener('click', () => { closeMenus(); openUpdate(); });
$('mi-quickstart').addEventListener('click', () => { closeMenus(); openTab('/help/quick-start'); });
$('mi-guide').addEventListener('click', () => { closeMenus(); openTab('/help/guide'); });
$('mi-topics').addEventListener('click', () => { closeMenus(); ui.dlgHelp.showModal(); });
$('mi-report').addEventListener('click', () => { closeMenus(); if (aboutInfo && aboutInfo.reportUrl) openTab(aboutInfo.reportUrl); });

// The items that depend on this copy of Ortoo.
function applyAboutInfo(failed = '') {
  const a = aboutInfo;
  $('app-version').textContent = (a && a.version) || ''; // beside "Ortoo" in the top bar (p018 step 2)
  const name = (a && a.name) || appName;
  for (const [id, has, missing] of [['mi-quickstart', a ? a.quickStart : true, `The Quick Start is not in this copy of ${name}.`],
    ['mi-guide', a ? a.guide : true, `The Full Guide is not in this copy of ${name}.`]]) {
    $(id).disabled = !has;
    $(id).title = has ? 'Opens in a new tab' : missing;
  }
  $('mi-report').disabled = !(a && a.reportUrl);
  $('mi-report').title = a && a.reportUrl ? "Opens GitHub Issues (needs internet). Paste About Ortoo's text (Copy) into the report."
    : failed ? `Could not read the report address (${failed}): reload the page.` : 'Waiting for the report address...';
}
async function loadAbout() {
  const r = await netFetch('/api/about');
  if (!r.ok) throw new Error(`/api/about: ${r.status}`);
  aboutInfo = await r.json();
  applyAboutInfo();
  return aboutInfo;
}

// About Ortoo...: label, value rows; empty until a fresh /api/about answers (the modem is live).
function aboutRows(a) {
  const commit = a.commit ? a.commit.slice(0, 12) : 'unknown';
  return [
    ['Ortoo', `${a.version} (commit ${commit}${a.dev ? ', dev' : ''})`],
    // (round 2) While the modem is off: "Modem off", not "not connected".
    ['Modem', a.modem || `${state && state.modemOff ? 'Modem off' : 'not connected'}${a.modemInstalled ? ` (installed: ${a.modemInstalled})` : ''}`],
    ['Node', a.node],
    ['Data folder', a.dataDir],
    ['Program folder', a.programDir],
    ['Windows', a.windows],
  ];
}
// Settings > Station Setup...: station.json's values beside what the modem was started with (run.json's
// station block; "unknown" without one), a row that differs marked; Change... (after a question) asks
// the server to run Station Setup, which stops Ortoo and the modem first. Kept up to date while open:
// on a change of the link / files / queue, and every 2 s (run.json, ortoo-setup.ps1).
const ST_ROWS = [['callsign', 'Call sign'], ['audioIn', 'Audio input'], ['audioOut', 'Audio output'], ['ptt', 'PTT'], ['txDelay', 'TX delay'], ['mode', 'Mode'], ['digi', 'Digipeater']];
let stationSeq = 0;
let stationLaunched = false; // Yes was answered (and not refused): Ortoo is about to stop
let stationGone = false;     // a load failed (Ortoo stopped or restarting): the next good one starts afresh
let stationTimer = null;
let stationKey = '';
// Plain texts (not errors): after Yes, and while Ortoo does not answer (stopped, or restarting).
const ST_OPEN = 'Station Setup is open in its own window (look in the taskbar). Ortoo and the modem stop now. Setup\'s Cancel starts them again; after Save, "Start Ortoo now?" does.';
const ST_DOWN = 'Ortoo is not running (stopped, or starting again). This updates when it is back.';
// Change...'s tooltip: what it does, or (disabled) why not.
const ST_TIP = 'Stops Ortoo and the modem, and opens Station Setup';
const ST_TIP_LOADING = 'Checking whether Station Setup can open...';
const ST_TIP_LAUNCHED = 'Station Setup is open in its own window: Ortoo and the modem are stopping.';
// Change... off, with why in its tooltip.
function stChangeOff(why) {
  $('st-change').disabled = true;
  $('st-change').title = why;
}
// The "Go on?" question: while it shows, No / Yes is the only button row (Change... / Close hidden).
function stConfirm(show) {
  $('st-confirm').hidden = !show;
  $('st-buttons').hidden = show;
}
const stText = (k, v) => (v === null || v === undefined || v === '' ? 'not set' : k === 'txDelay' ? `${v} s` : String(v));
function stMessage(text, error) {
  const m = $('st-message');
  m.textContent = text || '';
  m.className = error ? 'error' : '';
  m.hidden = !text;
}
function renderStation(info) {
  $('st-rows').replaceChildren(...ST_ROWS.flatMap(([k, label]) => {
    const tr = document.createElement('tr');
    tr.dataset.key = k;
    const own = k === 'callsign';
    const saved = own ? info.callsign : (info.saved || {})[k];
    // Digipeater: a run.json from a Start before it has no "digi" (null): unknown, not "not set".
    const sv = info.started ? info.started[k] : null;
    const unknown = !info.started || (k === 'digi' && (sv === null || sv === undefined));
    const started = own ? '(set by Ortoo)' : unknown ? 'unknown' : stText(k, sv);
    const changed = !own && !unknown && stText(k, saved) !== started;
    tr.append(Object.assign(document.createElement('th'), { scope: 'row', textContent: label }),
      Object.assign(document.createElement('td'), { textContent: stText(k, saved) }),
      Object.assign(document.createElement('td'), own
        ? { textContent: started, className: 'st-own', title: "The call sign is Ortoo's setting; the modem does not use it." }
        : { textContent: started }));
    if (!changed) return [tr];
    // The note on its own line, under both value columns.
    const note = document.createElement('tr');
    note.className = 'st-note';
    const cell = Object.assign(document.createElement('td'), { colSpan: 2 });
    cell.append(Object.assign(document.createElement('span'), { className: 'st-changed', textContent: 'changed: Stop and Start Ortoo to use it' }));
    note.append(document.createElement('td'), cell);
    return [tr, note];
  }));
  const c = info.change || { ok: false, why: '' };
  const b = $('st-change');
  b.disabled = stationLaunched || !c.ok;
  b.title = !c.ok ? c.why : stationLaunched ? ST_TIP_LAUNCHED : ST_TIP;
  $('st-why').textContent = c.ok || stationLaunched ? '' : c.why;
  $('st-why').hidden = c.ok || stationLaunched;
  if (!c.ok) stConfirm(false);
}
// Narrow or Wide in the status bar (p018 step 2): the running modem's mode, else the saved one;
// read once per (re)connect, from GET /api/station (Station Setup's own read; it changes nothing).
let stationMode = '';
function renderStationMode() {
  const m = stationMode === 'wide' ? 'Wide' : stationMode === 'narrow' ? 'Narrow' : '';
  $('st-mode').textContent = m;
  $('st-mode').hidden = !m;
}
async function loadStationMode() {
  const info = await api('/api/station');
  stationMode = String((info.started && info.started.mode) || (info.saved && info.saved.mode) || '');
  renderStationMode();
}

// The clock in the top bar (p018 step 2): "HH:MM UTC · HH:MM local".
// (p019 B) Two parts: a window under 1000 px shows the UTC one only (style.css .clock-local).
function renderClock(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  const part = (cls, text) => Object.assign(document.createElement('span'), { className: cls, textContent: text });
  $('clock').replaceChildren(part('clock-utc', `${p(d.getUTCHours())}:${p(d.getUTCMinutes())} UTC`), part('clock-local', ` · ${p(d.getHours())}:${p(d.getMinutes())} local`));
}
renderClock();
setInterval(() => renderClock(), 1000);

async function loadStation() {
  const seq = ++stationSeq;
  try {
    const info = await api('/api/station');
    if (seq !== stationSeq || !$('dlg-station').open) return;
    // Back after a failed load: Ortoo was restarted (e.g. Setup's "Start Ortoo now?"), or answers
    // again: the load error, or the "stops now" of a Change... that has run, is over.
    if (stationGone) { stationGone = false; stationLaunched = false; setupStopped = false; renderSetupStopped(); stMessage(''); }
    document.querySelector('#dlg-station .station-table').classList.remove('st-stale');
    renderStation(info);
  } catch (err) {
    if (seq !== stationSeq) return;
    // Nothing to change while Ortoo does not answer: Change... off, the rows greyed (they may be old).
    stationGone = true;
    stChangeOff(stationLaunched ? ST_TIP_LAUNCHED : err instanceof TypeError ? ST_DOWN : `Could not read the station: ${err.message}`);
    $('st-why').hidden = true;
    stConfirm(false);
    document.querySelector('#dlg-station .station-table').classList.add('st-stale');
    // No answer at all (a network error): Ortoo is down. An HTTP error from a running Ortoo: its reason.
    if (!stationLaunched) {
      if (err instanceof TypeError) stMessage(ST_DOWN, false);
      else stMessage(`Could not read the station: ${err.message}`, true);
    }
  }
}
function openStation() {
  stationLaunched = false;
  if (serverUp) setupStopped = false; // Ortoo still answers: an earlier Yes did not stop it
  stationGone = false;
  stMessage('');
  document.querySelector('#dlg-station .station-table').classList.remove('st-stale');
  stConfirm(false);
  stChangeOff(ST_TIP_LOADING); // until the first load says
  $('st-why').hidden = true;
  $('st-rows').replaceChildren();
  $('dlg-station').showModal();
  loadStation();
  clearInterval(stationTimer);
  stationTimer = setInterval(() => { if ($('dlg-station').open) loadStation(); else clearInterval(stationTimer); }, 2000);
}
// From the state event: refetch when what blocks Change... may have changed.
function stationStateChanged() {
  const key = [state.session, state.peer, (state.transfers || []).length, state.relayQueue].join('|');
  if (key === stationKey) return;
  stationKey = key;
  if ($('dlg-station').open) loadStation();
}
$('st-change').addEventListener('click', () => {
  stMessage('');
  stConfirm(true);
  $('st-no').focus();
});
$('st-no').addEventListener('click', () => { stConfirm(false); $('st-change').focus(); });
$('st-yes').addEventListener('click', () => {
  stConfirm(false);
  // Winlink (Pat) connected or dialing: asked first, as Stop (Change anyway / Wait).
  askIfPatBusy(stationChange, 'Change anyway').then((r) => {
    if (r === null && !$('st-change').disabled) $('st-change').focus(); // Wait: back on Change...
  }).catch(() => {});
});
async function stationChange(patForce) {
  stationLaunched = true; // before the answer: a poll meanwhile must not turn Change... back on
  setupStopped = true;
  setupAt = Date.now();
  setupDown = false;
  stChangeOff(ST_TIP_LAUNCHED);
  try {
    await api('/api/station-setup', patForce ? { patForce: true } : {});
    stMessage(ST_OPEN, false);
  } catch (err) {
    // No answer at all (a network error, not a refusal): Ortoo stopped before it answered, which
    // Station Setup does once it has started. Marked gone, so that if Ortoo does answer the next poll
    // (a one-off network error) the dialog is reset instead of staying stuck.
    if (err instanceof TypeError) { stationGone = true; stMessage(ST_OPEN, false); return; }
    stationLaunched = false;
    setupStopped = false;
    if (err.patBusy) { stMessage(''); loadStation(); throw err; } // askIfPatBusy asks
    stMessage(err.message, true);
    loadStation();
  }
}

async function openAbout() {
  $('about-rows').replaceChildren();
  $('about-error').hidden = true;
  $('about-copy').textContent = 'Copy';
  $('dlg-about').showModal();
  try {
    const a = await loadAbout();
    $('about-rows').replaceChildren(...aboutRows(a).map(([k, v]) => {
      const tr = document.createElement('tr');
      tr.append(Object.assign(document.createElement('th'), { scope: 'row', textContent: k }), Object.assign(document.createElement('td'), { textContent: v }));
      return tr;
    }));
  } catch (err) {
    applyAboutInfo(err.message);
    $('about-error').textContent = `Could not read the details: ${err.message}`;
    $('about-error').hidden = false;
  }
}
// Help > Check for updates... (the server's "Update check"). /api/update says whether this copy is
// offered releases (allowed, why) and what the last check found; opening the dialog checks GitHub
// (by hand) unless this copy is not offered releases. The Help item names a newer version once any
// check (the startup one too) has found one: state.update.newest.
// Install (the server's "update install"): [Install x.y.z], a confirm in the dialog, then the
// download's progress with [Cancel], its failure line, or the server's refusal under the button.
// Once Setup is started (state.update phase 'starting') the dialog closes and the updating banner
// shows; the page remembers it (sessionStorage), so while Ortoo is gone the status bar says
// "Updating to Ortoo x.y.z...", and after state.update.backMs (3 min) that Ortoo has not come back.
// An Ortoo that answers with no update starting clears it.
let updateInfo = null;
let updateSeq = 0; // the dialog's check now shown (a reopened dialog drops an older answer)
let updConfirm = false; // the dialog shows Install's confirm
let updRefused = '';    // the server's refusal of the last Install, shown under the button
let updShown = null;    // the state.update the dialog shows
const UPDATE_ITEM = 'Check for updates...';
const UPDATING_KEY = 'ortoo-updating';
const INSTALL_PHASES = ['downloading', 'starting', 'failed'];
function renderUpdateItem() {
  const u = state.update;
  const v = u ? u.newest : null; // kept through a failed or a running check
  $('mi-update').querySelector('.label').textContent = v ? `${UPDATE_ITEM} (${v})` : UPDATE_ITEM;
}
async function loadUpdateInfo() {
  const r = await netFetch('/api/update');
  if (!r.ok) throw new Error(`/api/update: ${r.status}`);
  updateInfo = await r.json();
  return updateInfo;
}
const mbText = (n) => (n / 1048576).toFixed(1);
// The dialog: a status line (checking, the why, the result), or an error line; for a result, the
// release page link; for a newer version, its Update line, the warnings and [Install x.y.z] (or its
// confirm); while downloading, the progress and [Cancel].
function renderUpdateDialog({ status = '', error = '', u = null } = {}) {
  updShown = u;
  const show = (id, text) => { const el = $(id); el.hidden = !text; if (text) el.textContent = text; };
  const ph = u ? u.phase : null;
  const l = ph === 'result' || ph === 'failed' ? u.latest : null; // a failed install keeps the result
  const newer = !!(l && l.newer);
  const going = ph === 'downloading';
  if (ph === 'error' || ph === 'failed') error = u.error || 'The check failed.';
  if (ph === 'checking') status = `Checking GitHub for a newer ${appName}...`;
  if (ph === 'starting' && u.latest) status = `Updating to ${appName} ${u.latest.version}: Setup runs now.`;
  if (l) {
    status = newer ? `${appName} ${l.version} is available. You have ${u.current}.`
      : l.version === u.current ? `${appName} ${u.current} is the latest version.` : `You have ${u.current}; the latest release is ${l.version}.`;
  }
  const stops = `${appName} stops for less than a minute, updates and starts again. Your settings and messages are kept.`;
  if (!newer) updConfirm = false;
  show('upd-status', error ? '' : status);
  show('upd-error', error);
  show('upd-line', newer ? l.line || '' : '');
  $('upd-warn-all').hidden = !(newer && l.line === 'Update: All stations together');
  $('upd-warn-digi').hidden = !(newer && state.digi);
  show('upd-how', newer && !updConfirm ? stops : '');
  $('upd-confirm').hidden = !(newer && updConfirm);
  $('upd-confirm-text').textContent = `${stops} Install now?`;
  $('upd-install').hidden = !newer || updConfirm;
  if (newer) $('upd-install').textContent = `Install ${l.version}`;
  show('upd-progress', going ? `Downloading ${appName} ${u.latest.version}... ${mbText(u.progress.done)} of ${mbText(u.progress.total)} MB` : '');
  $('upd-cancel').hidden = !going;
  show('upd-refused', newer ? updRefused : '');
  $('upd-link-p').hidden = !l;
  if (l) $('upd-link').href = l.url;
}
$('upd-install').addEventListener('click', () => {
  updConfirm = true;
  updRefused = '';
  renderUpdateDialog({ u: updShown });
  $('upd-no').focus();
});
$('upd-no').addEventListener('click', () => {
  updConfirm = false;
  renderUpdateDialog({ u: updShown });
  $('upd-install').focus();
});
$('upd-yes').addEventListener('click', async () => {
  const u = updShown;
  updConfirm = false;
  $('upd-yes').disabled = true;
  try {
    const install = (patForce) => netFetch('/api/update/install', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ version: u && u.latest ? u.latest.version : '', ...(patForce ? { patForce: true } : {}) }),
    });
    let r = await install(false);
    let j = await r.json().catch(() => ({}));
    // Winlink (Pat) in a session: asked first (askIfPatBusy's box); Wait: nothing sent, the dialog as it was.
    if (r.status === 409 && j.patBusy) {
      if (await repeatingBox(j.error, 'Install anyway', 'Winlink (Pat)') !== 'send') { renderUpdateDialog({ u }); return; }
      r = await install(true);
      j = await r.json().catch(() => ({}));
    }
    updRefused = r.ok ? '' : j.error || `Install failed (HTTP ${r.status}).`;
    const now = state.update && INSTALL_PHASES.includes(state.update.phase) ? state.update : null; // the state may be ahead
    // Refused because another tab started the install meanwhile: that install, not the click's view.
    if ($('dlg-update').open) renderUpdateDialog({ u: now || (r.ok ? j.update : u) });
  } catch (err) {
    updRefused = `Install failed: ${err.message}`;
    renderUpdateDialog({ u: (state.update && INSTALL_PHASES.includes(state.update.phase) ? state.update : null) || u });
  } finally {
    $('upd-yes').disabled = false;
  }
});
$('upd-cancel').addEventListener('click', () => {
  netFetch('/api/update/cancel', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }).catch(() => { /* the state shows it */ });
});
// A new state.update: the updating flag, the banner; the dialog follows an install's phases.
function onUpdateState() {
  const u = state.update;
  if (u && u.phase === 'starting' && u.latest) rememberUpdating(u);
  else if (serverUp) forgetUpdating();
  renderUpdating();
  const dlg = $('dlg-update');
  if (!dlg.open) return;
  if (u && u.phase === 'starting') { dlg.close(); return; }
  const install = (x) => !!x && INSTALL_PHASES.includes(x.phase);
  if (install(u) || install(updShown)) renderUpdateDialog({ u });
}
function readUpdating() {
  try { const x = JSON.parse(sessionStorage.getItem(UPDATING_KEY)); return x && x.version ? x : null; } catch { return null; }
}
function rememberUpdating(u) {
  const x = readUpdating();
  if (x && x.version === u.latest.version) return; // its clock runs from the first time seen
  try { sessionStorage.setItem(UPDATING_KEY, JSON.stringify({ version: u.latest.version, log: u.log, backMs: u.backMs, at: Date.now() })); } catch { /* no storage: no banner */ }
}
function forgetUpdating() {
  try { sessionStorage.removeItem(UPDATING_KEY); } catch { /* no storage */ }
}
const updatingLate = (x) => !serverUp && Date.now() - x.at >= x.backMs;
const notBackText = (x) => `${appName} has not come back. Start it from the Start menu (Start ${appName}). Setup's log: ${x.log}`;
let updBackTimer = null;
function renderUpdating() {
  const x = readUpdating();
  const b = $('updating-banner');
  clearTimeout(updBackTimer);
  if (!x) { b.hidden = true; return; }
  const late = updatingLate(x);
  b.textContent = late ? notBackText(x) : `Updating to ${appName} ${x.version}: ${appName} stops and starts again in less than a minute. Keep this page open.`;
  b.hidden = false;
  if (!late && !serverUp) updBackTimer = setTimeout(() => { renderUpdating(); renderState(); }, Math.max(0, x.at + x.backMs - Date.now()) + 50);
}
// The check's answer a, unless the events (b, state.update) already showed a later step of the same
// install: further downloaded, Setup starting, or (the same check: at) the install ended, failed or
// cancelled. (b older than a puts itself right: the next event re-renders an install's phases.)
const INSTALL_STEP = { downloading: 1, starting: 2 };
function laterInstall(a, b) {
  const x = INSTALL_STEP[a && a.phase];
  if (x && b && b.at === a.at && (b.phase === 'failed' || b.phase === 'result')) return b;
  const y = INSTALL_STEP[b && b.phase];
  if (!x || !y || y < x) return a;
  if (y > x) return b;
  return x === 1 && a.progress && b.progress && b.progress.done > a.progress.done ? b : a;
}
async function openUpdate() {
  const seq = ++updateSeq;
  updConfirm = false;
  updRefused = '';
  const checking = `Checking GitHub for a newer ${appName}...`;
  renderUpdateDialog(updateInfo && !updateInfo.allowed ? { status: updateInfo.why } : { status: checking });
  $('dlg-update').showModal();
  try {
    const info = await loadUpdateInfo();
    if (seq !== updateSeq) return;
    if (!info.allowed) {
      renderUpdateDialog({ status: info.why });
      // (0.1.10) Newer forms have their own rules (a test build with ORTOO_FORMS_API is asked): the
      // server checks them at this request too; its update answer here is the 409 with the same why.
      netFetch('/api/update/check', { method: 'POST' }).catch(() => {});
      return;
    }
    renderUpdateDialog({ status: checking });
    const r = await netFetch('/api/update/check', { method: 'POST' });
    const j = await r.json().catch(() => ({}));
    if (seq !== updateSeq) return;
    renderUpdateDialog(r.ok && j.update ? { u: laterInstall(j.update, state.update) } : { error: j.error || `The check failed (HTTP ${r.status}).` });
  } catch (err) {
    if (seq === updateSeq) renderUpdateDialog({ error: `The check failed: ${err.message}` });
  }
}

// Copy: "label: value" lines, for a problem report. If the browser refuses the clipboard (a policy, the
// page not focused), the table is selected instead, for Ctrl+C. (No execCommand('copy') fallback: it is
// deprecated, and the test keeps the real clipboard out of reach.)
let copiedTimer = null;
$('about-copy').addEventListener('click', async () => {
  const text = [...$('about-rows').querySelectorAll('tr')].map((tr) => `${tr.cells[0].textContent}: ${tr.cells[1].textContent}`).join('\r\n');
  if (!text) return;
  const btn = $('about-copy');
  clearTimeout(copiedTimer);
  try {
    await navigator.clipboard.writeText(text);
    btn.textContent = 'Copied';
    btn.title = '';
    copiedTimer = setTimeout(() => { btn.textContent = 'Copy'; }, 2000);
  } catch {
    const range = document.createRange();
    range.selectNodeContents($('about-rows'));
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
    btn.textContent = 'Copy failed: press Ctrl+C';
    btn.title = 'The browser did not allow the copy. The text is selected: press Ctrl+C.';
    copiedTimer = setTimeout(() => { btn.textContent = 'Copy'; btn.title = ''; }, 6000);
  }
});

// A click anywhere else, or leaving the window, closes the menu.
document.addEventListener('pointerdown', (e) => {
  if ((!settingsMenu.hidden || !helpMenu.hidden || !formsMenu.hidden) && !e.target.closest('.menu')) closeMenus();
});
window.addEventListener('blur', closeMenus);

// Ctrl+S → Chat Setup (as in VARA Chat).
document.addEventListener('keydown', (e) => {
  if (e.ctrlKey && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 's') {
    e.preventDefault();
    closeMenus();
    if (!document.querySelector('dialog[open]')) openChatSetup();
  }
});

// Colour → Custom...: two pickers with a live preview; Apply saves.
function previewCustomColour() {
  paintScreen($('cc-preview'), $('cc-bg').value, $('cc-text').value, currentFontSize());
}
function openCustomColour() {
  const { bg, text } = currentColours();
  $('cc-bg').value = bg;
  $('cc-text').value = text;
  $('cc-preview').querySelector('.line.tx .who').textContent = `${state.mycall || 'ME'}: `;
  previewCustomColour();
  $('dlg-colour').showModal();
}
$('cc-bg').addEventListener('input', previewCustomColour);
$('cc-text').addEventListener('input', previewCustomColour);
$('form-colour').addEventListener('submit', (e) => {
  e.preventDefault();
  saveDisplay({
    colorTheme: 'custom',
    customBg: $('cc-bg').value.toLowerCase(),
    customText: $('cc-text').value.toLowerCase(),
  });
  $('dlg-colour').close();
});

// ------------------------------------------------------------- events --

// The page's version from the first init (orange2 10). An init with another (Ortoo was updated while
// this page stayed open): reload, unless that would lose something (a dialog open, text typed); then
// the banner says to.
let pageId = null;
function pageUpdated() {
  if (!document.querySelector('dialog[open]') && !ui.message.value.trim()) { location.reload(); return true; }
  $('update-banner').hidden = false;
  return false;
}
$('update-reload').addEventListener('click', () => location.reload());

let events = null; // the page's one EventSource; null while the page is hidden
// (p018 step 1) Opened in Ortoo's own window (Start: /?window=app): the server writes its one line
// "Closing this window does not stop Ortoo..." after the first init; the address is made plain at
// once. The tab remembers it (sessionStorage) and tells every init after it ({ again: true }, no
// second line): after a reload, or Ortoo restarted under the window, it is still Ortoo's own window
// (the still running box).
const OWN_WINDOW_KEY = 'ortooOwnWindow';
let ownWindowPending = new URLSearchParams(location.search).get('window') === 'app';
if (ownWindowPending) {
  try { sessionStorage.setItem(OWN_WINDOW_KEY, '1'); } catch { /* not kept: this load only */ }
  history.replaceState(null, '', location.pathname);
}
const ownWindow = ownWindowPending || (() => { try { return sessionStorage.getItem(OWN_WINDOW_KEY) === '1'; } catch { return false; } })();
// After Change... + Yes, Ortoo gone (p014 d): the page cannot see Setup's answer, so the text covers
// both; the event stream keeps trying, and the next init clears it. Stop's own banner wins.
const setupStoppedText = () => `${appName} stopped (Station Setup). After Cancel, or Save and "Start ${appName} now?" Yes, this page comes back by itself. After No: Start ${appName} (Start menu or desktop).`;
// Change...'s Yes still stands: Ortoo went in time after it, or it is recent. Setup that refused, or
// never stopped Ortoo, lets it lapse after SETUP_STOP_MS: a later outage is then a plain one.
function setupActive() {
  if (!setupStopped) return false;
  if (setupDown || Date.now() - setupAt < SETUP_STOP_MS) return true;
  setupStopped = false;
  return false;
}
function renderSetupStopped() {
  if (stopPhase) return;
  stopBanner(!serverUp && setupActive() ? setupStoppedText() : '');
}
function connectEvents() {
  if (events) events.close(); // never two
  const es = new EventSource('/api/events');
  events = es;

  es.addEventListener('init', (e) => {
    const data = JSON.parse(e.data);
    if (data.pageId) {
      if (pageId === null) pageId = data.pageId;
      else if (data.pageId !== pageId && pageUpdated()) return;
    }
    serverUp = true;
    setupStopped = false; // Ortoo answers again (Setup's Cancel, or "Start Ortoo now?" Yes)
    setupDown = false;
    renderSetupStopped();
    state = data.state;
    settings = data.settings;
    loadPatInfo().catch(() => {});
    if (data.appName) { appName = data.appName; applyAppName(); }
    applyDisplay();
    ui.screen.replaceChildren();
    data.log.forEach(appendLine);
    deliveries = new Map((data.deliveries || []).map((d) => [d.id, d]));
    migrateDeliveriesWidth();
    applyDeliveriesLayout();
    renderDeliveries();
    renderState();
    ui.screen.scrollTop = ui.screen.scrollHeight;
    loadHeard(); // (re)sync after a reconnect: 'heard' events may have been missed
    loadMonitor(); // and 'monitor' ones (p018 round 2)
    loadForms(); // (p018 round 3) the Forms menu
    runDlSearch(); // the older days' count and the stations of the Deliveries search
    if (ownWindow) { const again = !ownWindowPending; ownWindowPending = false; api('/api/own-window', again ? { again: true } : {}).catch(() => { /* only the line and the box */ }); }
    loadAbout().catch((err) => applyAboutInfo(err.message)); // this server's copy of Ortoo (another may have started)
    loadStationMode().catch(() => { /* Narrow/Wide stays hidden */ });
    loadUpdateInfo().catch(() => { /* the dialog asks again */ });
    renderUpdateItem();
    onUpdateState();
    stopKey = null; // (re)connected: ask afresh
    stopStateChanged();
  });
  es.addEventListener('state', (e) => {
    const was = state.session;
    const wasPeer = state.peer;
    state = JSON.parse(e.data);
    renderState();
    renderUpdateItem();
    onUpdateState();
    stationStateChanged();
    stopStateChanged();
    if (was !== state.session || wasPeer !== state.peer) rerenderQueueRows(); // Cancel / Retry now follow the link
    // New link (incoming or outgoing): put the cursor in the message box.
    if (was !== 'connected' && state.session === 'connected' && !document.querySelector('dialog[open]')) {
      ui.message.focus();
    }
  });
  es.addEventListener('log', (e) => appendLine(JSON.parse(e.data)));
  es.addEventListener('logupdate', (e) => updateLine(JSON.parse(e.data)));
  es.addEventListener('settings', (e) => {
    settings = JSON.parse(e.data);
    applyDisplay();
    applyDeliveriesLayout();
    renderState();
    if (ui.dlgConnect.open) buildRecentPaths();
  });
  es.addEventListener('delivery', (e) => {
    const d = JSON.parse(e.data);
    deliveries.set(d.id, d);
    // (p018 round 3) While a search is on, its rows are shown: a row there changes in place, and the
    // search runs again (the change may bring a row in or take one out).
    if (!dlView) renderDelivery(d);
    else if (dlView.has(d.id)) { dlView.set(d.id, d); renderDelivery(d); }
    scheduleDlSearch(dlView ? 400 : 2000);
  });
  es.addEventListener('clear', () => ui.screen.replaceChildren());
  es.addEventListener('heard', (e) => { heard = JSON.parse(e.data); renderOnFreq(); });
  es.addEventListener('monitor', (e) => monitorIn(JSON.parse(e.data)));
  es.addEventListener('monitor-sn', (e) => monitorSn(JSON.parse(e.data)));
  es.addEventListener('monitor-update', (e) => monitorUpdate(JSON.parse(e.data))); // (round 2) a CALL line changed
  es.addEventListener('level', (e) => onLevel(JSON.parse(e.data)));
  es.addEventListener('rxpeak', (e) => onRxPeak(JSON.parse(e.data)));
  es.onerror = () => {
    if (stopPhase === 'stopping' || stopPhase === 'late') {
      // (p019 A) the own window, an update or Change... meanwhile (after a Stop that did not stop):
      // Ortoo comes back, so the window waits for it as for any update or Station Setup
      if (ownWindow && restarting()) { stopPhase = null; clearTimeout(stopTimer); stopBanner(''); }
      else { stopGone(); return; } // Stop Ortoo: gone for good, no reconnect
    }
    if (setupActive()) setupDown = true; // gone in time after Yes: Station Setup's doing, until Ortoo is back
    serverUp = false; renderState(); renderUpdating(); renderSetupStopped();
    // Nothing to stop while Ortoo does not answer (p014 g review): greyed, so a click cannot mark the
    // page stopped for good while an update or Station Setup brings Ortoo back. init asks again.
    if (!stopPhase) setStopItems(true, noAnswerText());
  };
}
// Leaving the page closes the EventSource, so the server drops this page at once
// (/api/pages): Edge may keep the page in its back/forward cache with the
// connection open for seconds. Back from that cache: connect again; its init
// event re-syncs the page as after a reconnect.
window.addEventListener('pagehide', () => {
  if (events) { events.close(); events = null; }
});
window.addEventListener('pageshow', (e) => {
  if (e.persisted && !events && stopPhase !== 'stopped') connectEvents();
});

// ---- Stop Ortoo: Settings > Stop Ortoo... (0.1.3 item 8), the top bar's button (p014 g) ----
// POST /api/stop runs Stop (bin\ortoo-stop.ps1) outside the server: Ortoo goes within seconds,
// then the modem. stopPhase: null; 'stopping' (asked; the banner and a watchdog: still connected
// waitMs later = "did not stop": 'late', and Ortoo going after all still counts as stopped);
// 'stopped' (Ortoo gone: the EventSource closed for good, no reconnect, also not back from the
// back/forward cache).
const STOP_TIP = 'Stops Ortoo and the modem, as Stop Ortoo in the Start menu';
// (p019 new26) Ortoo's own window closes by itself once Ortoo is gone: no "You can close" there
const stoppingText = () => (ownWindow ? `${appName} is stopping...` : `${appName} is stopping... You can close this tab.`);
const stoppedText = () => ownStopText || `${appName} stopped. You can close this tab. To start it again: Start ${appName} (Start menu or desktop).`;
// (p019 A) Ortoo's own window (ownWindow) whose Stop Ortoo + Yes was clicked: once Ortoo is gone (also
// when it went late, after "did not stop"), "Ortoo stopped." for STOP_CLOSE_MS, then window.close().
// Refused (Edge refuses a window with more than one history entry): CLOSE_CHECK_MS later the longer
// text. Never when an update or Change... is bringing Ortoo back (the window then waits for it, as
// before). A plain tab, another window and any other way of stopping: as before. Form windows stay.
const STOP_CLOSE_MS = 1500;
const CLOSE_CHECK_MS = 500;
let ownStopText = ''; // the own window's stopped text, while it has one
let stopAt = 0; // when this page's Stop started
// An update or Change... started after this page's Stop (review: one from before, Change... that never
// stopped Ortoo or an update still remembered, is not what took Ortoo away)
const restarting = () => { const u = readUpdating(); return (!!u && u.at >= stopAt) || (setupActive() && setupAt >= stopAt); };
function stopBanner(text) {
  const b = $('stop-banner');
  b.textContent = text || '';
  b.hidden = !text;
}
// The menu item and the top bar's button (p014 g): enabled unless the server says why not (their
// title then).
function setStopItems(disabled, title) {
  for (const id of ['mi-stop', 'm-stop-ortoo']) { const b = $(id); b.disabled = disabled; b.title = title; }
}
async function refreshStopItem() {
  if (stopPhase === 'stopping' || stopPhase === 'stopped') { setStopItems(true, stoppingText()); return; }
  try {
    const d = await api('/api/stop');
    if (stopPhase === 'stopping' || stopPhase === 'stopped') { setStopItems(true, stoppingText()); return; }
    setStopItems(!d.ok, d.ok ? STOP_TIP : d.why);
  } catch (err) {
    setStopItems(true, err instanceof TypeError ? `${appName} is not running.` : err.message);
  }
}
// Live (p014 g): the state fields that feed the server's stopBlock(); only a change in them asks
// GET /api/stop, once, never two at once (one more after the one out, if it changed meanwhile).
let stopKey = null;
let stopAsking = false;
let stopAgain = false;
function stopStateChanged() {
  const s = state || {};
  const key = JSON.stringify([s.session, s.peer, (s.transfers || []).map((t) => t.deliveryId), s.ping ? [s.ping.target, s.ping.phase] : null,
    !!s.levelTest, s.update ? s.update.phase : null, s.relayQueue, !!s.cancelPending, s.modemOff ? s.modemOff.phase : null]);
  if (key === stopKey) return;
  stopKey = key;
  refreshStopSoon();
}
async function refreshStopSoon() {
  if (stopAsking) { stopAgain = true; return; }
  stopAsking = true;
  try {
    do { stopAgain = false; await refreshStopItem(); } while (stopAgain);
  } finally {
    stopAsking = false;
  }
}
$('m-stop-ortoo').addEventListener('click', () => { closeMenus(); openStop(); });
// (Modem off V1) The box asks what to stop: Stop Ortoo (Ortoo and its modem; Ortoo's own window then
// closes by itself), Modem off only (frees the radio for another program; not shown while the modem is
// off), Cancel (the default).
function openStop() {
  $('stop-message').hidden = true;
  stopBoxText();
  $('dlg-stop').showModal();
  stopRxRow();
}
// (recording level) Under Stop Ortoo, once the other program's level is known: "Also set the recording
// level to 1 for VARA FM", ticked as rxLevel.autoOff ("without asking"). Its answer goes with Stop
// (rxOther); hidden, none goes (the server then follows autoOff).
async function stopRxRow() {
  $('stop-rx-row').hidden = true;
  let v;
  try { v = await api('/api/rxlevel'); } catch { return; }
  if (!v || !v.active || !Number.isInteger(v.other) || !$('dlg-stop').open) return;
  $('stop-rx-text').textContent = `Also set the recording level to ${v.other} for ${v.otherName}`;
  $('stop-rx').checked = v.autoOff === true;
  $('stop-rx-row').hidden = false;
}
// (round 2) The box's text for the modem's phase, also while the box is open (renderModemOff): on;
// turning off or off (Ortoo stops alone); starting (the modem will stop with it). Modem off only only
// while the modem is on.
function stopBoxText() {
  const p = state.modemOff ? state.modemOff.phase : null;
  const what = p === 'off' ? `${appName} stops (the modem is off already)`
    : p === 'stopping' ? `${appName} stops (the modem is turning off)`
      : p === 'starting' ? `${appName} and its modem stop (the modem is starting)` : `${appName} and its modem stop`;
  const ptt = p === null || p === 'starting' ? ' The modem releases PTT itself.' : '';
  $('stop-yes-hint').textContent = `${what}${ownWindow ? '; this window closes.' : '.'}${ptt} To use ${appName} again: Start ${appName} (Start menu or desktop).`;
  $('stop-off-choice').hidden = p !== null;
}
// Modem off only: POST /api/modem { on: false } (server.js modemPowerRequest); refused like Stop (the
// reason in the box), and while the station repeats for others it asks Wait / Turn off anyway.
$('stop-modem-off').addEventListener('click', async () => {
  const msg = $('stop-message');
  msg.hidden = true;
  let r;
  try {
    r = await askIfRepeating((force) => api('/api/modem', { on: false, ...(force ? { force: true } : {}) }), 'Turn off anyway');
  } catch (err) {
    msg.textContent = err instanceof TypeError ? noAnswerText() : err.message;
    msg.hidden = false;
    return;
  }
  if (r === null) return; // Wait: the box stays, nothing sent
  $('dlg-stop').close();
});
// Turn modem on (the link button while the modem is off): POST /api/modem { on: true }; VARA FM
// running: the server asks first (varaFm), Cancel (the default) sends nothing.
// (round 2) One at a time: a second press while the first is asking (a double click) does nothing.
let modemOnBusy = false;
async function turnModemOn() {
  if (modemOnBusy) return;
  modemOnBusy = true;
  try {
    await api('/api/modem', { on: true });
  } catch (err) {
    if (!err.varaFm) { toast(err.message); return; }
    if (await repeatingBox(err.message, 'Turn on anyway', 'VARA FM is running', 'Cancel') !== 'send') return;
    try { await api('/api/modem', { on: true, anyway: true }); } catch (e) { toast(e.message); }
  } finally {
    modemOnBusy = false;
  }
}
// (recording level) The question (state.rxLevel; server.js "Recording level"): Ortoo handed the radio
// over (dir 'off': the other program's level) or took it back (dir 'on': Ortoo's); the server writes
// its texts. Set / Keep: POST /api/rxlevel { action: 'answer' }; Esc is Keep. "Do this every time
// without asking" goes with Set: Keep is greyed while it is ticked. Answered elsewhere (another tab),
// or over (the radio handed over again): it closes here.
let rxShown = null;
function renderRxLevel() {
  const q = serverUp ? state.rxLevel : null;
  const d = $('dlg-rxlevel');
  if (!q) { rxShown = null; if (d.open) d.close(); return; }
  if (rxShown === q.id) return;
  rxShown = q.id;
  $('rx-text').textContent = q.text;
  $('rx-hint').textContent = q.hint || '';
  $('rx-hint').hidden = !q.hint;
  $('rx-set').textContent = q.setLabel;
  $('rx-keep').textContent = q.keepLabel;
  $('rx-always').checked = false;
  rxAlwaysChanged();
  if (!d.open) d.showModal();
  $('rx-set').focus();
}
function rxAlwaysChanged() {
  const on = $('rx-always').checked;
  $('rx-keep').disabled = on;
  $('rx-keep').title = on ? 'Untick "Do this every time without asking" to keep the level.' : '';
}
async function rxAnswer(set) {
  const id = rxShown;
  const always = set && $('rx-always').checked;
  $('dlg-rxlevel').close();
  try { await api('/api/rxlevel', { action: 'answer', id, set, ...(always ? { always: true } : {}) }); } catch (err) {
    // (review R10) Not answered (no answer from Ortoo): the question again, if it is still open.
    if (err instanceof TypeError || !/no longer open/.test(err.message)) { toast(err.message); rxShown = null; renderRxLevel(); }
  }
}
$('rx-set').addEventListener('click', () => rxAnswer(true));
$('rx-keep').addEventListener('click', () => rxAnswer(false));
$('rx-always').addEventListener('change', rxAlwaysChanged);
$('dlg-rxlevel').addEventListener('cancel', (e) => { e.preventDefault(); rxAnswer(false); });

// The amber bar, and Deliveries' note, while the modem is off (state.modemOff: its phase; note: the
// warning after Modem off, or why Turn modem on did not turn it on).
const MODEM_OFF_BAR = 'Modem off: your station is not on the air. The radio is free for another program.';
function renderModemOff() {
  if ($('dlg-stop').open) stopBoxText();
  const m = serverUp ? state.modemOff : null;
  $('modem-off-bar').hidden = !m;
  $('dl-held').hidden = !m;
  if (!m) return;
  $('modem-off-text').textContent = m.phase === 'stopping' ? 'Turning the modem off...' : m.phase === 'starting' ? 'Turning the modem on...' : MODEM_OFF_BAR;
  const note = m.phase === 'off' && m.note ? (/^WARNING:|Check the radio is NOT transmitting/.test(m.note) ? m.note : `Not turned on: ${m.note}`) : '';
  $('modem-off-note').textContent = note;
  $('modem-off-note').hidden = !note;
}
$('stop-yes').addEventListener('click', async () => {
  const msg = $('stop-message');
  msg.hidden = true;
  let r;
  try {
    const rx = $('stop-rx-row').hidden ? {} : { rxOther: $('stop-rx').checked }; // (recording level)
    r = await askIfPatBusy((patForce) => askIfRepeating((force) => api('/api/stop', { ...(force ? { force: true } : {}), ...(patForce ? { patForce: true } : {}), ...rx }), 'Stop anyway'), 'Stop anyway');
  } catch (err) {
    // No answer at all (not a refusal): Ortoo already gone, as Change...'s.
    if (err instanceof TypeError) { $('dlg-stop').close(); stopStarted(0, ''); return; }
    msg.textContent = err.message;
    msg.hidden = false;
    return;
  }
  if (r === null) return; // Wait: the box stays, nothing sent
  $('dlg-stop').close();
  stopStarted(r.waitMs, r.log);
});
function stopStarted(waitMs, log) {
  stopPhase = 'stopping';
  stopAt = Date.now();
  stopBanner(stoppingText());
  setStopItems(true, stoppingText());
  clearTimeout(stopTimer);
  stopTimer = setTimeout(() => {
    if (stopPhase !== 'stopping') return;
    stopPhase = 'late';
    stopBanner(`${appName} did not stop. Use Stop ${appName} in the Start menu.${log ? ` Details: ${log}` : ''}`);
  }, waitMs || 20000);
}
function stopGone() {
  stopPhase = 'stopped';
  clearTimeout(stopTimer);
  if (events) { events.close(); events = null; }
  serverUp = false;
  if (ownWindow) ownStopText = `${appName} stopped.`; // (p019 A) then it closes itself
  stopBanner(stoppedText());
  renderState();
  if (ownWindow) setTimeout(closeOwnWindow, STOP_CLOSE_MS);
}
function closeOwnWindow() {
  window.close();
  setTimeout(() => {
    if (window.closed) return;
    ownStopText = `${appName} stopped. You can close this window. To start it again: Start ${appName}.`;
    stopBanner(stoppedText());
    renderState();
  }, CLOSE_CHECK_MS);
}

// ---- Winlink (Pat), internet only (server.js "Winlink (Pat)") ----
// The menu bar's button: with pat.exe set, Pat's page in a new tab (Ortoo starts Pat if it isn't
// running); else, or when Pat does not start, the dialog (Get Pat for me and Pat's Releases page
// before pat.exe is set, Browse for pat.exe..., the reason). The tab is opened at the click, blank, and sent to Pat once it answers: a tab opened
// after waiting for Ortoo would be blocked as a pop-up.
// Settings > Winlink (Pat)... opens the dialog itself, with the current pat.exe. patNextStart: Pat runs
// from another pat.exe than the one chosen (server.js patNextStart): the note says when the new one is used.
let patNextStart = false;
// Get Pat for me (server.js "Get Pat for me"): while it runs, its progress and Cancel instead of
// Get, Browse and Open; patPoll follows GET /api/pat until it is done (pat.exe set) or failed.
let patGetBusy = false;
let patGetPhase = '';
let patPolling = false;
// "Pat 1.1.0 is downloaded and ready." (GET /api/pat ready) once this tab saw a Get complete; gone at
// Browse and when the dialog opens again (Get is offered only before pat.exe is set: no "ready" then).
let patReadyText = '';
// Pat's settings saved once (GET /api/pat saved; null: not known yet). Until then the menu button
// shows the dialog with the first-open text first, and Open goes to Pat's settings page. Asked again
// when the page loads, when this tab gets the focus back (from Pat's tab) and when the dialog opens.
let patSaved = null;
// The pat.exe set is no longer there (GET /api/pat gone; Windows security may delete it): the dialog
// as on first use (Get Pat for me, I already have it: Browse...), saying so. Pat's settings stay.
let patGone = false;
async function loadPatInfo() {
  const r = await api('/api/pat');
  settings = { ...settings, patPath: r.path || '' };
  patNextStart = r.nextStart === true;
  patGone = r.gone === true;
  patSaved = typeof r.saved === 'boolean' ? r.saved : null;
  return r;
}
window.addEventListener('focus', () => { if (serverUp) loadPatInfo().then(() => { if ($('dlg-pat').open && !patGetBusy) renderPatDialog($('pat-msg').textContent); }).catch(() => {}); });
const patMB = (n) => (n / 1e6).toFixed(1);
function openPatDialog(msg = '') {
  if (!$('dlg-pat').open) patReadyText = ''; // opened again: no "ready" from before
  renderPatDialog(msg);
  if (!$('dlg-pat').open) $('dlg-pat').showModal();
}
// The pat.exe set is gone (server.js PAT_GONE_TEXT says the same after a failed Open).
const PAT_GONE_TEXT = 'Pat is missing. Windows security may have removed it: see Windows Security > Protection history. Get Pat again, or choose another pat.exe. Your Pat settings and mail are safe.';
// One message at a time: a failed Get, Browse or Open (msg) hides the "gone", "ready", first-open
// and next-start lines; in a window too small for the box, the message is scrolled into view.
function renderPatDialog(msg = '') {
  const set = settings.patPath || '';
  const p = patGone ? '' : set; // a pat.exe gone: as none
  $('pat-path').textContent = p ? `pat.exe: ${p}` : '';
  $('pat-path').hidden = !p;
  $('pat-gone').textContent = set && patGone ? PAT_GONE_TEXT : '';
  $('pat-gone').hidden = !(set && patGone) || patGetBusy || !!msg;
  $('pat-about').hidden = !!p; // Get Pat for me's paragraph: not once pat.exe is set
  $('pat-ready').textContent = patReadyText;
  $('pat-ready').hidden = !patReadyText || patGetBusy || !!msg;
  $('pat-get').hidden = !!p || patGetBusy;
  $('pat-browse').hidden = patGetBusy;
  $('pat-browse').textContent = p ? 'Browse for pat.exe...' : 'I already have it: Browse...';
  $('pat-cancel').hidden = !patGetBusy || patGetPhase !== 'downloading'; // then Ortoo sets Pat up: no Cancel
  $('pat-progress').hidden = !patGetBusy;
  $('pat-open').hidden = !p || patGetBusy;
  $('pat-config').hidden = !p || patGetBusy;
  $('pat-first').hidden = !(p && patSaved === false) || patGetBusy || !!msg;
  $('pat-note').hidden = !(p && patNextStart) || !!msg;
  $('pat-msg').textContent = msg;
  $('pat-msg').hidden = !msg;
  if (msg) requestAnimationFrame(() => { if (!$('pat-msg').hidden) $('pat-msg').scrollIntoView({ block: 'nearest' }); }); // once shown
}
async function patPoll() {
  if (patPolling) return;
  patPolling = true;
  let misses = 0;
  try {
    for (;;) {
      let r;
      try { r = await api('/api/pat'); misses = 0; } catch {
        if (++misses >= 5) { patGetBusy = false; renderPatDialog('Ortoo does not answer.'); return; }
        await new Promise((ok) => { setTimeout(ok, 1000); });
        continue;
      }
      const g = r.get;
      if (g && g.phase !== 'failed') {
        patGetBusy = true;
        patGetPhase = g.phase;
        $('pat-progress').textContent = g.phase === 'unpacking' ? 'Unpacking Pat...' : g.phase === 'checking' ? 'Checking Pat...'
          : `Downloading Pat: ${patMB(g.done || 0)}${g.total ? ` of ${patMB(g.total)}` : ''} MB`;
        renderPatDialog('');
      } else {
        patGetBusy = false;
        settings = { ...settings, patPath: r.path || '' };
        patNextStart = r.nextStart === true;
        patGone = r.gone === true;
        patSaved = typeof r.saved === 'boolean' ? r.saved : null;
        patReadyText = !g && r.ready ? `Pat ${r.ready} is downloaded and ready.` : '';
        renderPatDialog(g ? g.error : '');
        return;
      }
      await new Promise((ok) => { setTimeout(ok, 300); });
    }
  } finally {
    patPolling = false;
  }
}
$('pat-get').addEventListener('click', async () => {
  patGetBusy = true;
  patGetPhase = 'downloading';
  $('pat-progress').textContent = 'Downloading Pat...';
  renderPatDialog('');
  try { await api('/api/pat/get', {}); } catch (err) {
    if (/^Pat is being downloaded already/.test(err.message)) { patPoll(); return; } // from another tab: its progress
    patGetBusy = false;
    renderPatDialog(err.message);
    return;
  }
  patPoll();
});
$('pat-cancel').addEventListener('click', () => { api('/api/pat/get/cancel', {}).catch(() => {}); });
let patOpening = false;
// config: Pat's settings page (/ui/config), from the dialog's "Pat's settings".
async function openPat(fromDialog = false, config = false) {
  if (!settings.patPath || (patSaved === false && !fromDialog)) { openPatDialog(); return; } // the first-open text first
  if (patOpening) return;
  patOpening = true;
  const tab = window.open('about:blank', '_blank');
  try {
    const r = await api('/api/pat/open', config ? { config: true } : {});
    if (tab && !tab.closed) { tab.opener = null; tab.location.href = r.url; } else window.open(r.url, '_blank', 'noopener');
    if ($('dlg-pat').open) $('dlg-pat').close();
  } catch (err) {
    if (tab) tab.close();
    patReadyText = ''; // the reason alone
    try { await loadPatInfo(); } catch { /* as it was */ }
    patNextStart = false; // Pat did not start (a running one would have answered): none runs
    openPatDialog(patGone ? '' : err.message); // gone: the dialog says so itself
  } finally {
    patOpening = false;
  }
}
$('m-pat').addEventListener('click', () => { closeMenus(); openPat(); });
$('mi-pat').addEventListener('click', async () => {
  closeMenus();
  try {
    const r = await loadPatInfo();
    if (r.get && r.get.phase !== 'failed') { patGetBusy = true; patPoll(); }
  } catch { patNextStart = false; }
  openPatDialog();
});
$('mi-pat').addEventListener('mouseenter', () => closeSubmenus());
$('pat-open').addEventListener('click', () => openPat(true));
$('pat-config').addEventListener('click', () => openPat(true, true));
$('pat-browse').addEventListener('click', async () => {
  const b = $('pat-browse');
  b.disabled = true;
  $('pat-msg').hidden = true;
  $('pat-msg').textContent = ''; // not brought back by a focus event while the picker is open
  patReadyText = '';
  try {
    const r = await api('/api/pat/browse', {});
    if (r.path) { settings = { ...settings, patPath: r.path }; patNextStart = r.nextStart === true; patGone = false; }
    openPatDialog(r.timedOut ? 'No file was chosen in time.' : '');
  } catch (err) {
    openPatDialog(err.message);
  } finally {
    b.disabled = false;
  }
});

// ------------------------------------------------------------ dialogs --

document.querySelectorAll('[data-close]').forEach((b) =>
  b.addEventListener('click', () => b.closest('dialog').close()));

// Connect / Disconnect
function syncConnectDialog() {
  const idle = state.session === 'idle';
  $('connect-idle').hidden = !idle;
  $('btn-connect').hidden = !idle;
  $('btn-ping').hidden = !idle; // with Connect (DECISIONS 2026-12-16, 1)
  $('btn-ping').disabled = !!state.ping || pingSending;
  $('btn-disconnect').hidden = idle;
  const busy = $('connect-busy');
  busy.hidden = idle;
  if (!idle) {
    busy.replaceChildren(
      document.createTextNode(state.session === 'connected' ? 'Connected to ' : 'Link in progress with '),
      Object.assign(document.createElement('strong'), { textContent: state.peer || 'peer' }),
      document.createTextNode('.'),
    );
  }
}

// Connect → Recent: settings.recentPaths (server saves each successful outgoing connect)
function recentPaths() {
  return Array.isArray(settings.recentPaths) ? settings.recentPaths : [];
}

// A Recent path's Vias are usable only where Connect has Via, and only if
// VardeFM connected through them (p.modem; untagged entries are VARA FM's,
// from before VardeFM had Via). Otherwise the entry fills the target only.
function recentViasUsable(p) {
  return !!p.vias.length && !!caps().nativeVia && p.modem === 'VardeFM';
}
function recentLabel(p) {
  if (!p.vias.length) return `${p.target} (direct)`;
  if (!recentViasUsable(p)) return `${p.target} (target only)`;
  // Digipeated by --digi modems, unlike Send File's (relay) entries.
  return `${p.target} via ${p.vias.join(', ')} (digipeated)`;
}

// A call sign field as the request takes it (trimmed, upper case).
function callField(id) { return $(id).value.trim().toUpperCase(); }

// What the last Recent pick filled in (p015 A): { target, via1, via2 }, or null. Recent shows the
// pick only while the three fields still say that; typing anything else blanks it. The call itself
// always uses the fields (form-connect's submit), never Recent.
let connectPick = null;
const recentFill = (p) => ({ target: String(p.target).toUpperCase(), via1: recentViasUsable(p) && caps().nativeVia ? String(p.vias[0] || '').toUpperCase() : '', via2: recentViasUsable(p) && caps().nativeVia ? String(p.vias[1] || '').toUpperCase() : '' });
const sameFill = (a, b) => !!a && !!b && a.target === b.target && a.via1 === b.via1 && a.via2 === b.via2;

function buildRecentPaths() {
  const list = recentPaths();
  const sel = $('recent-path');
  sel.replaceChildren(new Option('', ''), ...list.map((p, i) => new Option(recentLabel(p), String(i))));
  // Rebuilt while open (a settings event): the pick by what it filled, not by its old index.
  const at = connectPick ? list.findIndex((p) => sameFill(recentFill(p), connectPick)) : -1;
  sel.value = at >= 0 ? String(at) : '';
  if (at < 0) connectPick = null;
  $('recent-row').hidden = list.length === 0;
}

$('recent-path').addEventListener('change', () => {
  const p = recentPaths()[Number($('recent-path').value)];
  if (!$('recent-path').value || !p) return;
  $('target').value = p.target;
  if (recentViasUsable(p)) setConnectVias(p.vias[0] || '', p.vias[1] || '');
  else setConnectVias('', '');
  connectPick = { target: callField('target'), via1: callField('via1'), via2: callField('via2') };
  $('connect-error').hidden = true;
});

// Typing in Call station, Via 1 or Via 2: Recent goes blank once the fields stop matching the pick.
// Another call typed (p015 B1): the Vias the pick filled go too, unless edited by hand since (an
// edit of a Via already blanked Recent and forgot the pick, so those Vias are the operator's).
function connectFieldInput(e) {
  if (!connectPick) return;
  const now = { target: callField('target'), via1: callField('via1'), via2: callField('via2') };
  if (sameFill(now, connectPick)) return;
  if (e && e.target.id === 'target' && (connectPick.via1 || connectPick.via2) && now.via1 === connectPick.via1 && now.via2 === connectPick.via2) setConnectVias('', '');
  $('recent-path').value = '';
  connectPick = null;
}
for (const id of ['target', 'via1', 'via2']) $(id).addEventListener('input', connectFieldInput);

// The line under the Vias (p015 B2): the path this call takes, as typed. None without a call sign,
// or where this modem has no Via (the fields are disabled; applyViaCaps' note says why).
function updateConnectRoute() {
  const el = $('connect-route');
  const target = callField('target');
  const vias = [callField('via1'), callField('via2')].filter(Boolean);
  el.textContent = !target || $('via1').disabled ? '' : vias.length ? `Calls ${target} via ${vias.join(', ')} (digipeated).` : `Calls ${target} direct.`;
  el.hidden = !el.textContent;
}
for (const id of ['target', 'via1', 'via2']) $(id).addEventListener('input', updateConnectRoute);

// A Recent path or Heard entry with a Via fills the fields only where Via
// exists (applyViaCaps() has disabled them otherwise).
function setConnectVias(via1, via2) {
  const ok = !!caps().nativeVia;
  $('via1').value = ok ? via1 : '';
  $('via2').value = ok ? via2 : '';
  updateConnectRoute();
}

function openConnect({ callsign = '', via1 = '', via2 = '' } = {}) {
  connectPick = null;
  buildRecentPaths();
  $('recent-path').value = '';
  $('connect-error').hidden = true;
  $('target').value = callsign;
  applyViaCaps();
  setConnectVias(via1, via2);
  syncConnectDialog();
  ui.dlgConnect.showModal();
  if (state.session !== 'idle') return;
  if (callsign) $('btn-connect').focus(); // filled in from Heard: the operator just presses Connect
  else $('target').focus();
}

// The link button. Q2: a press within LINK_PRESS_GUARD_MS of the last one that
// sent something is ignored (a double click doesn't turn Disconnect into a force).
const LINK_PRESS_GUARD_MS = 1500;
let linkPressAt = 0;
const LINK_REQUESTS = { cancelCall: ['/api/call/cancel', {}], disconnect: ['/api/disconnect', {}], force: ['/api/disconnect', { force: true }] };
$('m-connect').addEventListener('click', () => {
  const lb = linkButton(state, { serverUp });
  if (lb.disabled || !lb.action) return;
  if (lb.action === 'connect') { openConnect(); return; }
  if (lb.action === 'modemOn') { turnModemOn(); return; }
  const now = Date.now();
  if (now - linkPressAt < LINK_PRESS_GUARD_MS) return;
  linkPressAt = now;
  api(...LINK_REQUESTS[lb.action]).catch((err) => toast(err.message));
});

// Send File → Recent (store-and-forward only, where To exists), newest first:
//   1. settings.recentSendTo: Send Files delivered before, with the relays
//      they used ("W6ABC (direct)", "W6DEF via W6ABC (relay)"); picking one
//      fills To and Via 1 / Via 2.
//   2. then stations from Connect → Recent (settings.recentPaths) not listed
//      yet, one entry each; picking one fills To only (a connect path's Vias
//      are digipeaters, not relays, so Via 1 / Via 2 are left as they are).
function sendFileRecent() {
  const sent = (Array.isArray(settings.recentSendTo) ? settings.recentSendTo : [])
    .map((p) => ({ to: p.to, vias: p.vias, label: p.vias.length ? `${p.to} via ${p.vias.join(', ')} (relay)` : `${p.to} (direct)` }));
  const listed = new Set(sent.map((p) => p.to));
  const called = [...new Set(recentPaths().map((p) => p.target))].filter((t) => !listed.has(t))
    .map((t) => ({ to: t, vias: null, label: t }));
  return [...sent, ...called];
}

let sfRecent = []; // as listed when Send File opened (settings may change while it is open)
// What the last pick filled in (p015 A): { to, vias: [Via 1, Via 2] } for a delivered entry, vias
// null for a station called before (it fills To only, so only To is compared). Typing anything
// else blanks Recent; Send always uses the fields.
let sfPick = null;
function buildSendFileRecent() {
  const list = sfRecent = sendFileRecent();
  $('sf-recent').replaceChildren(new Option('', ''), ...list.map((p, i) => new Option(p.label, String(i))));
  $('sf-recent').value = '';
  sfPick = null;
  $('sf-recent-row').hidden = list.length === 0;
}

$('sf-recent').addEventListener('change', () => {
  const p = sfRecent[Number($('sf-recent').value)];
  if (!$('sf-recent').value || !p) return;
  $('sf-to').value = p.to;
  if (p.vias) { // a delivered Send File: its relays too
    sfSavedVias = null; // they replace any saved while To was the linked peer
    $('sf-via1').value = p.vias[0] || '';
    $('sf-via2').value = p.vias[1] || '';
  }
  sfPick = { to: callField('sf-to'), vias: p.vias ? [callField('sf-via1'), callField('sf-via2')] : null };
  $('sf-error').hidden = true;
  updateRouteNote();
});

// Typing in To, Via 1 or Via 2: Recent goes blank once the fields stop matching the pick.
// Another To typed (p015 B1): a delivered entry's relays go too, unless edited by hand since.
function sfFieldInput(e) {
  if (!sfPick) return;
  // While To is the linked peer the Vias are held aside (setViasForLink): those count.
  const vias = sfSavedVias ? sfSavedVias.map((v) => v.trim().toUpperCase()) : [callField('sf-via1'), callField('sf-via2')];
  const viasAsPicked = !!sfPick.vias && vias[0] === sfPick.vias[0] && vias[1] === sfPick.vias[1];
  if (callField('sf-to') === sfPick.to && (!sfPick.vias || viasAsPicked)) return;
  if (e && e.target.id === 'sf-to' && viasAsPicked && (vias[0] || vias[1])) {
    if (sfSavedVias) sfSavedVias = ['', ''];
    else { $('sf-via1').value = ''; $('sf-via2').value = ''; }
  }
  $('sf-recent').value = '';
  sfPick = null;
}
for (const id of ['sf-to', 'sf-via1', 'sf-via2']) $(id).addEventListener('input', sfFieldInput);

// ------------------------------------------------- On frequency (p018 round 2) --
//
// The stations heard (server.js heardList, live through the 'heard' event; the Heard dialog before):
// those of the last OF_RECENT_MIN minutes, newest first; "Show older (n)" adds the rest. A row: the
// station, Last (HH:MM), Last heard on (h.lastOn), the path its frame came by ("Direct", or "W6ABC →
// N3LO-7 → N3LO"), both S/N (bars and number; the word and how long ago on hover), Ping (at once,
// direct), Connect and Send file (their dialogs, filled in). How often it was heard: on hover.
let heard = [];
let ofOlder = false; // "Show older" pressed
let ofKey = '';      // what the last render showed: redrawn by the clock only when that changes
const OF_RECENT_MIN = 30;
// The list comes again with every reading: while the mouse is down on a row's button the redraw
// waits until just after the click (a new button under the pointer would lose it; review).
let ofHold = false;
let ofPending = false;

function ago(iso) {
  const s = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000));
  if (s < 60) return 'just now';
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h} h ${m % 60} min ago`;
  const d = Math.floor(h / 24);
  return `${d} day${d === 1 ? '' : 's'} ago`;
}

// "[bars] 14.2 dB" (the word and how long ago on hover); never measured: dashed bars and "—", with
// noneTitle as its tooltip.
function ofSnrCell(r, title, noneTitle) {
  const cell = document.createElement('td');
  cell.className = 'snr';
  if (!r) {
    const v = snrView(null);
    v.lastChild.textContent = '—';
    cell.append(v);
    cell.title = noneTitle;
    return cell;
  }
  cell.append(snrView(r.db));
  cell.title = `${snrBand(r.db).word}, ${ago(r.at)}: ${title} (${new Date(r.at).toLocaleString()})`;
  return cell;
}

function ofButton(cls, text, aria, onClick) {
  const b = Object.assign(document.createElement('button'), { type: 'button', className: cls, textContent: text });
  b.setAttribute('aria-label', aria);
  b.addEventListener('click', onClick);
  return b;
}

const ofList = () => [...heard].sort((x, y) => Date.parse(y.lastHeard) - Date.parse(x.lastHeard));
const ofRecent = (list) => list.filter((h) => Date.parse(h.lastHeard) >= Date.now() - OF_RECENT_MIN * 60000);

function renderOnFreq() {
  if (ofHold) { ofPending = true; return; }
  const me = String(settings.callsign || '').toUpperCase();
  const list = ofList();
  const recent = ofRecent(list);
  const older = list.length - recent.length;
  const rows = ofOlder ? list : recent;
  ofKey = `${recent.length}/${older}`;
  // A redraw keeps the keyboard where it was (the list comes again with every S/N reading).
  const fa = document.activeElement;
  const keep = fa && fa.closest && fa.closest('#of-body tr') ? { call: fa.closest('tr').dataset.call, cls: fa.className } : null;
  const td = (text, className) => Object.assign(document.createElement('td'), { textContent: text, className });
  $('of-body').replaceChildren(...rows.map((h) => {
    const tr = document.createElement('tr');
    tr.dataset.call = h.callsign;
    tr.title = [h.count ? `Heard ${h.count} time${h.count === 1 ? '' : 's'}` : 'Heard only repeating other stations',
      `First heard ${new Date(h.firstHeard).toLocaleString()}`, h.lastInfo].filter(Boolean).join('\n');
    // h.path is the return path; shown in the order the frame came, from the station to us.
    const routed = Array.isArray(h.path) && h.path.length > 0;
    const path = routed ? [h.callsign, ...[...h.path].reverse(), me].join(' → ') : 'Direct';
    const last = td(fmtHM(Date.parse(h.lastHeard)), 'of-last');
    last.title = new Date(h.lastHeard).toLocaleString();
    tr.append(td(h.callsign, 'of-call'), last, td(h.lastOn || '', 'of-on'), td(path, `of-path${routed ? ' routed' : ''}`),
      ofSnrCell(h.snr, h.snr && (h.snr.repeatedFrom
        ? `Reading of ${h.callsign} repeating ${h.snr.repeatedFrom}'s ${h.snr.kind === 'session' ? 'session (digipeated, last hop)' : 'frame'}`
        : `Reading of ${h.callsign}'s ${h.snr.kind === 'session' ? 'session' : 'broadcast'} signal`),
      `No S/N reading of ${h.callsign} yet`),
      ofSnrCell(h.theyHearMe, h.theyHearMe && `${h.callsign} (Ortoo) reported hearing you at this S/N`,
        `${h.callsign} has not reported how well it hears you (only Ortoo stations report it, during a session)`));
    const act = td('', 'of-act');
    // Ping: at once, always direct (a path heard here is Ortoo relays, not digipeaters). syncOnFreqPing() enables it.
    const ping = ofButton('of-ping', 'Ping', `Ping ${h.callsign}`, async () => {
      if (pingSending) return;
      try { await startPing(h.callsign); } catch (err) { toast(err.message); }
    });
    ping.dataset.call = h.callsign;
    const conn = ofButton('of-connect', 'Connect', `Connect to ${h.callsign}`, () => openConnect({ callsign: h.callsign }));
    conn.dataset.tip = routed ? `Connect to ${h.callsign} (target only: paths heard here are Ortoo relays, not digipeaters)` : `Connect to ${h.callsign}`;
    conn.title = conn.dataset.tip; // syncOnFreqPing() greys it while linked or calling
    act.append(ping, conn);
    // Send file (only where Send File has a To field)
    if (storeForward()) {
      const sf = ofButton('of-sendfile', 'Send file', `Send file to ${h.callsign}`, () => openSendFile({ to: h.callsign }));
      sf.dataset.call = h.callsign;
      act.append(sf);
    }
    tr.append(act);
    return tr;
  }));
  const ob = $('of-older');
  ob.hidden = older === 0;
  ob.textContent = ofOlder ? `Show only the last ${OF_RECENT_MIN} min` : `Show older (${older})`;
  $('of-table').hidden = rows.length === 0;
  $('of-empty').hidden = rows.length > 0;
  // (fix2) nobody heard (in the rows shown): one line high, the size set kept; sized again (applyPanels)
  const of = $('onfreq');
  if (of.classList.contains('of-none') !== (rows.length === 0)) {
    of.classList.toggle('of-none', rows.length === 0);
    queueMicrotask(() => applyPanels());
  }
  syncOnFreqPing();
  if (keep) {
    const tr = [...$('of-body').children].find((r) => r.dataset.call === keep.call);
    const b = tr && [...tr.querySelectorAll('button')].find((x) => x.className === keep.cls);
    const to = b && !b.disabled ? b : tr && tr.querySelector('button:not(:disabled)'); // (Ping disabled by its own ping)
    if (to) to.focus();
  }
}
$('of-older').addEventListener('click', () => { ofOlder = !ofOlder; renderOnFreq(); });
$('of-body').addEventListener('pointerdown', (e) => { if (e.target.closest('button')) ofHold = true; });
function ofRelease() {
  if (!ofHold) return;
  setTimeout(() => { ofHold = false; if (ofPending) { ofPending = false; renderOnFreq(); } }, 0); // after the click
}
window.addEventListener('pointerup', ofRelease);
window.addEventListener('pointercancel', ofRelease);
// A station leaves the last 30 min as time passes: redrawn when what it shows would change.
setInterval(() => { const l = ofList(); const r = ofRecent(l); if (`${r.length}/${l.length - r.length}` !== ofKey) renderOnFreq(); }, 30000);

// On frequency's Ping buttons: only while idle and online, never during a ping (state.ping), a level
// test (the server refuses it) or while a Ping request is on its way (pingSending).
function syncOnFreqPing() {
  const online = serverUp && state.vara === 'online';
  const why = !online ? modemWhy()
    : state.ping ? `Not while pinging ${state.ping.target}`
      : state.levelTest ? 'Not during a level test'
        : state.session !== 'idle' ? 'Not while a link is up or being made'
          : pingSending ? 'A ping is on its way' : '';
  // Send file: not during a ping either (server.js refuses it, R1). (p019 new26) Nor with the modem not
  // connected: the toolbar's Send File rule and reason (the row exists only where it has a To field).
  const sendWhy = state.modemOff ? MODEM_OFF_WHY : state.ping ? `Not while pinging ${state.ping.target}` : !online ? modemWhy() : '';
  for (const b of document.querySelectorAll('#of-body .of-sendfile')) {
    b.disabled = !!sendWhy;
    b.title = sendWhy || `Send a file to ${b.dataset.call}`;
  }
  for (const b of document.querySelectorAll('#of-body .of-ping')) {
    b.disabled = !!why;
    b.title = why || `Ping ${b.dataset.call}: a short call that measures the S/N both ways, then hangs up (direct)`;
  }
  // (p018 round 3) Connect: greyed while linked or calling, as the server would refuse it. (p019 new26)
  // Also with Ortoo not answering or the modem not connected: the toolbar's Connect reasons (linkButton).
  const linkWhy = !serverUp ? `${appName} server not reachable` : state.vara !== 'online' ? modemWhy()
    : state.session === 'connecting' ? `Not while calling ${state.peer} (Cancel call first)`
    : state.session === 'connected' ? `Not while linked with ${state.peer} (Disconnect first)`
      : state.session === 'disconnecting' ? `Not while the link with ${state.peer} is closing` : '';
  for (const b of document.querySelectorAll('#of-body .of-connect')) {
    b.disabled = !!linkWhy;
    b.title = linkWhy || b.dataset.tip || '';
  }
}

function loadHeard() {
  return api('/api/heard').then((list) => { heard = list; renderOnFreq(); }).catch(() => {});
}

// ------------------------------------------------- Comms monitor (p018 round 2) --
//
// What goes over the air unconnected (server.js "Comms monitor": GET /api/monitor, the 'monitor' and
// 'monitor-sn' events), under the chat; the top bar's Comms Monitor or × shows / hides it
// (settings.showMonitor). A line: HH:MM:SS, the kind (BCST, CQ, TX), the S/N ("—" until it is known),
// the text as it came. The filter shows one kind; Copy copies the lines shown. The last MON_MAX.
// (round 2, part 2) CALL: a call between other stations as this station heard it (server.js "Calls
// (LINK lines)"), one line per call, changed in place ('monitor-update'); on hover the S/N heard here
// per station. The filter's "Calls" only while the modem reports them (state.modem.caps.links).
// (0.1.9 part 3, item 2) Another station's level test: one BCST line per run, changed in place,
// marked levelTest; the Audio Level Check shows the latest (lvHeardShow), hidden monitor or not.
const MON_MAX = 500;
let monLines = [];
let monFollow = true; // the newest line kept in view (false once scrolled back to read; review)
let monSeen = 0;      // lines received by event, for loadMonitor
const monFilter = () => $('mon-filter').value;
const monShows = (kind) => monFilter() === 'all' || monFilter() === kind;
const monSnrText = (db) => (db === null || db === undefined ? '—' : `${snrText(db)} dB`);
function monLineEl(l) {
  const el = document.createElement('div');
  el.className = 'mon-line';
  el.dataset.kind = l.kind;
  el.dataset.id = String(l.id);
  const s = (cls, text) => Object.assign(document.createElement('span'), { className: cls, textContent: text });
  el.append(s('mon-time', fmtTime(l.ts)), s('mon-kind', l.kind), s('mon-snr', monSnrText(l.db)), s('mon-text', l.text));
  el.title = monHeardTip(l);
  el.hidden = !monShows(l.kind);
  return el;
}
// A CALL line's hover: the S/N heard here per station whose burst named it ("" for the others).
const monHeardTip = (l) => (Array.isArray(l.sns) && l.sns.length ? `Heard here: ${l.sns.map((x) => `${x.call} ${monSnrText(x.db)}`).join(', ')}` : '');
// (round 2, part 2) A CALL line changed: in place (its time, S/N, text and hover), same id.
let monLate = null; // changes that came while loadMonitor's answer was on its way (only then; review R11)
function monitorUpdate(l) {
  if (monLate) monLate.set(l.id, l);
  lvHeardNote(l);
  const i = monLines.findIndex((x) => x.id === l.id);
  if (i === -1) return;
  monLines[i] = l;
  const el = $('mon-list').querySelector(`.mon-line[data-id="${l.id}"]`);
  if (!el) return;
  el.querySelector('.mon-time').textContent = fmtTime(l.ts);
  el.querySelector('.mon-snr').textContent = monSnrText(l.db);
  el.querySelector('.mon-text').textContent = l.text;
  el.title = monHeardTip(l);
}
// "Calls" offered only while the modem reports them; chosen and then gone: Everything.
function monCallsOffer() {
  const on = serverUp && state.vara === 'online' && !!(state.modem && state.modem.caps && state.modem.caps.links);
  const o = $('mon-filter').querySelector('option[value="CALL"]');
  if (o.hidden === !on) return;
  o.hidden = !on;
  if (!on && monFilter() === 'CALL') { $('mon-filter').value = 'all'; $('mon-filter').dispatchEvent(new Event('change')); }
}
const monAtEnd = (list) => list.scrollHeight - list.scrollTop - list.clientHeight < 8;
function monitorIn(l) {
  const list = $('mon-list');
  monSeen += 1;
  monLines.push(l);
  lvHeardNote(l);
  if (monLines.length > MON_MAX) monLines.splice(0, monLines.length - MON_MAX);
  list.append(monLineEl(l));
  while (list.childElementCount > monLines.length) list.firstElementChild.remove();
  $('mon-empty').hidden = true;
  if (monFollow) list.scrollTop = list.scrollHeight; // the newest in view, unless scrolled back to read
}
function monitorSn({ id, db }) {
  const l = monLines.find((x) => x.id === id);
  if (!l) return;
  l.db = db;
  const el = $('mon-list').querySelector(`.mon-line[data-id="${id}"] .mon-snr`);
  if (el) el.textContent = monSnrText(db);
}
// (0.1.9 part 3, item 2) The latest level test heard from another station (its line, newest received
// or changed), shown in the Audio Level Check.
let lvHeard = null;
function lvHeardNote(l) {
  if (!l || !l.levelTest) return;
  lvHeard = l;
  lvHeardShow();
}
function lvHeardShow() {
  const el = $('lv-heard');
  el.textContent = lvHeard ? lvHeard.text : '';
  el.title = lvHeard ? `Heard at ${fmtTime(lvHeard.at || lvHeard.ts)}` : '';
  el.hidden = !lvHeard;
}
function renderMonitor() {
  const list = $('mon-list');
  list.replaceChildren(...monLines.map(monLineEl));
  $('mon-empty').hidden = monLines.length > 0;
  monFollow = true;
  list.scrollTop = list.scrollHeight;
}
// Scrolled by the user: follow again once back at the end. (Not while hidden: nothing to measure.)
$('mon-list').addEventListener('scroll', () => { const l = $('mon-list'); if (l.clientHeight > 0) monFollow = monAtEnd(l); });
// A line that comes by event while the answer is on its way is kept (review).
function loadMonitor() {
  const seen0 = monSeen;
  monLate = new Map();
  return api('/api/monitor').then((l) => {
    const late = monLate;
    monLate = null;
    if (!Array.isArray(l)) return;
    const last = l.length ? l[l.length - 1].id : 0;
    const came = monLines.slice(monLines.length - Math.min(monLines.length, monSeen - seen0)).filter((x) => x.id > last);
    monLines = [...l, ...came].slice(-MON_MAX).map((x) => late.get(x.id) || x);
    // (review R2, R3) The newest by when it last changed (events may have been missed); none in the
    // list (a restarted server): none shown.
    const lt = monLines.filter((x) => x.levelTest);
    lvHeard = lt.reduce((a, x) => (!a || (x.at || x.ts) >= (a.at || a.ts) ? x : a), null);
    lvHeardShow();
    renderMonitor();
  }).catch(() => { monLate = null; });
}
$('mon-filter').addEventListener('change', () => {
  for (const el of $('mon-list').children) el.hidden = !monShows(el.dataset.kind);
  monFollow = true;
  $('mon-list').scrollTop = $('mon-list').scrollHeight;
});
$('mon-copy').addEventListener('click', async () => {
  const shown = monLines.filter((l) => monShows(l.kind));
  const text = shown.map((l) => `${fmtTime(l.ts)}  ${l.kind.padEnd(4)}  ${monSnrText(l.db).padStart(7)}  ${l.text}`).join('\n');
  try {
    await navigator.clipboard.writeText(text);
    toast(`Copied ${shown.length} line${shown.length === 1 ? '' : 's'}`);
  } catch { // (a page on plain http from another PC, or not focused) selected instead, for Ctrl+C (review)
    const r = document.createRange();
    r.selectNodeContents($('mon-list'));
    const s = getSelection();
    s.removeAllRanges();
    s.addRange(r);
    toast('Could not copy (the browser did not allow it): the lines are selected, press Ctrl+C');
  }
});
function setMonitorShown(show) {
  settings = { ...settings, showMonitor: show };
  applyDeliveriesLayout();
  api('/api/settings', { showMonitor: show }).catch((err) => toast(`Could not save: ${err.message}`));
}
$('m-monitor').addEventListener('click', () => setMonitorShown(!settings.showMonitor));
$('mon-close').addEventListener('click', () => setMonitorShown(false));
// (p019 B) On frequency shown / hidden: the top bar's On Frequency, or the × in its header (which goes
// with the panel: the focus moves to the button). settings.showOnFreq, missing = shown (ofShown).
function setOnFreqShown(show) {
  settings = { ...settings, showOnFreq: show };
  applyDeliveriesLayout();
  api('/api/settings', { showOnFreq: show }).catch((err) => toast(`Could not save: ${err.message}`));
}
$('m-onfreq').addEventListener('click', () => setOnFreqShown(!ofShown()));
$('of-close').addEventListener('click', () => { setOnFreqShown(false); $('m-onfreq').focus(); });

$('form-connect').addEventListener('submit', async (e) => {
  e.preventDefault();
  const callsign = $('target').value.trim().toUpperCase();
  if (!callsign) return $('target').focus();
  if (isOwnCall(callsign)) { // server.js refuses it too; nothing goes to the modem
    $('connect-error').textContent = ownCallText();
    $('connect-error').hidden = false;
    return $('target').focus();
  }
  // Disabled fields (no Via on this modem) are empty; the server refuses a Via there anyway.
  const via1 = $('via1').disabled ? '' : $('via1').value.trim().toUpperCase();
  const via2 = $('via2').disabled ? '' : $('via2').value.trim().toUpperCase();
  try {
    const r = await askIfRepeating((force) => api('/api/connect', { callsign, via1, via2, ...(force ? { force } : {}) }));
    if (r === null) return; // Wait: the dialog stays, as typed
    ui.dlgConnect.close();
    ui.message.focus();
  } catch (err) {
    $('connect-error').textContent = err.message;
    $('connect-error').hidden = false;
  }
});

// Ping (server.js "Ping"): a short call, the S/N both ways, a polite hang-up, one line in the
// messages. The repeating box as Connect's. Its answer, or null when the operator chose Wait.
// pingSending: a Ping request (and the repeating box) still open, the dialog's or Heard's: every
// Ping button disabled meanwhile, so a second press sends nothing.
let pingSending = false;
async function startPing(target, via1 = '', via2 = '') {
  pingSending = true;
  syncConnectDialog();
  syncOnFreqPing();
  try {
    return await askIfRepeating((force) => api('/api/ping', { target, via1, via2, ...(force ? { force } : {}) }));
  } finally {
    pingSending = false;
    syncConnectDialog();
    syncOnFreqPing();
  }
}
// The Connect dialog's Ping: its call sign and Vias, its errors in the dialog; it closes like Connect.
$('btn-ping').addEventListener('click', async () => {
  const target = $('target').value.trim().toUpperCase();
  if (!target) return $('target').focus();
  $('connect-error').hidden = true;
  if (isOwnCall(target)) { // server.js refuses it too; nothing goes to the modem
    $('connect-error').textContent = ownCallText();
    $('connect-error').hidden = false;
    return $('target').focus();
  }
  const via1 = $('via1').disabled ? '' : $('via1').value.trim().toUpperCase();
  const via2 = $('via2').disabled ? '' : $('via2').value.trim().toUpperCase();
  try {
    if (await startPing(target, via1, via2) === null) return; // Wait: the dialog stays, as typed
    ui.dlgConnect.close(); // no ui.message.focus(): the box is disabled until a chat link is up
  } catch (err) {
    $('connect-error').textContent = err.message;
    $('connect-error').hidden = false;
  }
  return undefined;
});

$('btn-disconnect').addEventListener('click', async () => {
  linkPressAt = Date.now(); // the link button's guard counts this press too
  try { await api('/api/disconnect', {}); ui.dlgConnect.close(); }
  catch (err) { $('connect-error').textContent = err.message; $('connect-error').hidden = false; }
});

// Folder the log file goes to (server: <downloadDir>\Logs), shown under "Save log file".
function updateLogPath() {
  const dir = $('form-settings').elements.downloadDir.value.trim().replace(/[\\/]+$/, '');
  $('log-path').textContent = dir ? `${dir}\\Logs` : '';
  $('log-path').title = $('log-path').textContent;
}
$('form-settings').elements.downloadDir.addEventListener('input', updateLogPath);

// Chat Setup's "Check for updates" box: greyed with the why on a copy that is not offered
// releases; greyed while that is not known yet (GET /api/update not answered, 0.1.3 item 5).
// failed: that GET failed: the box as before it was known (enabled, no tooltip).
const CHECKING_OFFER = 'Checking whether this copy is offered releases...';
function setCheckUpdatesBox(failed = false) {
  const why = failed ? '' : !updateInfo ? CHECKING_OFFER : !updateInfo.allowed ? updateInfo.why : '';
  $('form-settings').elements.checkUpdates.disabled = !!why;
  $('lbl-check-updates').title = why;
}

// Settings → Chat Setup...
function openChatSetup() {
  const f = $('form-settings').elements;
  f.callsign.value = settings.callsign || '';
  f.varaHost.value = settings.varaHost || '127.0.0.1';
  f.varaCmdPort.value = settings.varaCmdPort || 8300;
  f.varaDataPort.value = settings.varaDataPort || 8301;
  f.listen.checked = settings.listen !== false;
  f.downloadDir.value = settings.downloadDir || ''; // the server always has one (Documents\Ortoo\Received)
  f.autoDisconnectAfterFile.checked = !!settings.autoDisconnectAfterFile;
  f.kissHost.value = settings.kissHost || '127.0.0.1';
  f.kissPort.value = settings.kissPort || 8100;
  f.saveLog.checked = settings.saveLog !== false;
  f.relayFiles.checked = settings.relayFiles !== false;
  f.relayBroadcasts.checked = settings.relayBroadcasts !== false;
  f.checkUpdates.checked = settings.checkUpdates !== false; // missing = on
  // (p018 step 1) missing = its own window; missing = the box on
  f.openIn.value = settings.openIn === 'browser' ? 'browser' : 'window';
  f.stillRunningBox.checked = settings.stillRunningBox !== false;
  setCheckUpdatesBox();
  // GET /api/update not answered yet: ask it; its answer sets the box if the dialog is still open.
  if (!updateInfo) {
    loadUpdateInfo().then(() => { if (ui.dlgSettings.open) setCheckUpdatesBox(); })
      .catch(() => { if (ui.dlgSettings.open && !updateInfo) setCheckUpdatesBox(true); });
  }
  updateLogPath();
  $('settings-error').hidden = true;
  rxSettingsShow(null);
  api('/api/rxlevel').then((v) => { if (ui.dlgSettings.open) rxSettingsShow(v); }).catch(() => {});
  ui.dlgSettings.showModal();
}
// (recording level) Chat Setup's group: what was learned for station.json's recording device (null: not
// known yet, the group greyed), Forget (at once), and the switches (saved with Save).
let rxView = null;
function rxSettingsShow(v) {
  rxView = v;
  const f = $('form-settings').elements;
  for (const n of ['rxEnabled', 'rxAutoOff', 'rxAutoOn']) f[n].disabled = !v;
  f.rxEnabled.checked = !v || v.enabled;
  f.rxAutoOff.checked = !!(v && v.autoOff);
  f.rxAutoOn.checked = !!(v && v.autoOn);
  const learned = v && (Number.isInteger(v.ortoo) || Number.isInteger(v.other));
  $('rx-forget').disabled = !learned;
  const lv = (n) => (Number.isInteger(n) ? String(n) : 'not learned yet');
  $('rx-learned').textContent = !v ? '' : !v.device ? 'No recording device in Station Setup.'
    : learned ? `${v.device}: ${appName} ${lv(v.ortoo)}, ${v.otherName} ${lv(v.other)}.` : `${v.device}: nothing learned yet.`;
}
$('rx-forget').addEventListener('click', async () => {
  try { rxSettingsShow(await api('/api/rxlevel', { action: 'forget' })); } catch (err) { $('settings-error').textContent = err.message; $('settings-error').hidden = false; }
});

$('form-settings').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.target.elements;
  try {
    await api('/api/settings', {
      callsign: f.callsign.value,
      varaHost: f.varaHost.value,
      varaCmdPort: Number(f.varaCmdPort.value),
      varaDataPort: Number(f.varaDataPort.value),
      listen: f.listen.checked,
      downloadDir: f.downloadDir.value,
      autoDisconnectAfterFile: f.autoDisconnectAfterFile.checked,
      kissHost: f.kissHost.value,
      kissPort: Number(f.kissPort.value),
      saveLog: f.saveLog.checked,
      relayFiles: f.relayFiles.checked,
      relayBroadcasts: f.relayBroadcasts.checked,
      checkUpdates: f.checkUpdates.checked,
      openIn: f.openIn.value === 'browser' ? 'browser' : 'window',
      stillRunningBox: f.stillRunningBox.checked,
    });
    if (rxView) await api('/api/rxlevel', { action: 'options', enabled: f.rxEnabled.checked, autoOff: f.rxAutoOff.checked, autoOn: f.rxAutoOn.checked });
    ui.dlgSettings.close();
  } catch (err) {
    $('settings-error').textContent = err.message;
    $('settings-error').hidden = false;
  }
});

// "Change…" — native folder picker; fills the field only. The user still
// clicks Save to apply. The server opens a PowerShell one (topmost). Cancelled, or no answer in 2 minutes: the button
// comes back and the path stays as it was. The field can always be typed in.
const PICK_FOLDER_TIMEOUT_MS = 2 * 60 * 1000; // the server closes its picker then too
let pickSeq = 0;
$('btn-pick-folder').addEventListener('click', async () => {
  const btn = $('btn-pick-folder');
  const field = $('form-settings').elements.downloadDir;
  const seq = ++pickSeq;
  const showError = (text) => { $('settings-error').textContent = text; $('settings-error').hidden = false; };
  btn.disabled = true;
  btn.textContent = 'Choosing…';
  $('settings-error').hidden = true;
  const pick = api('/api/pick-folder', { current: field.value });
  let timer;
  // The server answers by itself at 2 min (it closes its picker); this is the
  // page's own limit, in case that answer never comes.
  const timeout = new Promise((resolve) => { timer = setTimeout(() => resolve({ type: 'folder-picked', path: null, timedOut: true }), PICK_FOLDER_TIMEOUT_MS + 5000); });
  try {
    const msg = await Promise.race([pick, timeout]);
    if (seq !== pickSeq) return; // a later click owns the button now
    if (msg.timedOut) showError('No folder chosen within 2 minutes; the folder was not changed. You can also type the path in the box.');
    else if (msg.type === 'folder-picked' && typeof msg.path === 'string' && msg.path) { field.value = msg.path; updateLogPath(); }
  } catch (err) {
    if (seq === pickSeq) showError(err.message);
  } finally {
    clearTimeout(timer);
    if (seq === pickSeq) {
      btn.disabled = false;
      btn.textContent = 'Change…';
    }
  }
});

// CQ. Linked: "CQ DE <call> K" to that station at once, nothing to route. No
// link: a small dialog first, so the path of a net's first CQ is in view:
// Via 1 / Via 2 from the saved Broadcast Vias (one path for both). Send CQ
// sends them as typed (empty = direct); the server saves them once the CQ has
// gone. Cancel, Esc, a refusal or Wait save nothing.
function cqViaValues() {
  return [$('cq-via1').value, $('cq-via2').value].map((v) => v.trim().toUpperCase());
}
function updateCqRoute() {
  const vias = cqViaValues().filter(Boolean);
  $('cq-route').textContent = !vias.length ? 'Goes direct (no Vias).'
    : vias.length === 1 ? `Goes via ${vias[0]}.` : `Goes via ${vias[0]}, then ${vias[1]}.`;
}
for (const id of ['cq-via1', 'cq-via2']) $(id).addEventListener('input', updateCqRoute);

$('m-cq').addEventListener('click', () => {
  if (state.session === 'connected') {
    askIfRepeating((force) => api('/api/cq', force ? { force } : {})).catch((err) => toast(err.message));
    return;
  }
  const saved = Array.isArray(settings.broadcastVias) ? settings.broadcastVias : [];
  $('cq-via1').value = saved[0] || '';
  $('cq-via2').value = saved[1] || '';
  $('cq-error').hidden = true;
  $('cq-send').disabled = false;
  applyViaCaps();
  updateCqRoute();
  $('dlg-cq').showModal();
  $('cq-send').focus();
});

// Send CQ is off while its request (and the repeating box) is open: a double
// click or Enter twice must not send two CQs (review 2).
$('form-cq').addEventListener('submit', async (e) => {
  e.preventDefault();
  const btn = $('cq-send');
  if (btn.disabled) return;
  btn.disabled = true;
  const [via1, via2] = cqViaValues();
  $('cq-error').hidden = true;
  try {
    const r = await askIfRepeating((force) => api('/api/cq', { via1, via2, ...(force ? { force } : {}) }));
    if (r === null) return; // Wait: the dialog stays, as typed
    $('dlg-cq').close();
  } catch (err) {
    $('cq-error').textContent = err.message;
    $('cq-error').hidden = false;
  } finally {
    btn.disabled = false;
  }
});

// Broadcast (page count mirrors the server's paginate(): ≤500 chars, break at a
// nearby space; a hard cut inside an emoji moves back to its start, as charCut())
function countPages(text) {
  let rest = text.replace(/\r\n?/g, '\n').trim();
  let pages = 0;
  while (rest.length > 500) {
    let cut = Math.max(rest.lastIndexOf(' ', 500), rest.lastIndexOf('\n', 500));
    if (cut < 400) {
      const hi = rest.charCodeAt(499);
      const lo = rest.charCodeAt(500);
      cut = hi >= 0xd800 && hi <= 0xdbff && lo >= 0xdc00 && lo <= 0xdfff ? 499 : 500;
    }
    rest = rest.slice(cut).trimStart();
    pages++;
  }
  return pages + (rest ? 1 : 0);
}

// Unconnected: ≤77 UTF-8 bytes per packet, split between words (mirrors the server's splitUtf8()).
const UI_MAX_INFO = 77;
const MAX_UI_PACKETS = 10;
function countPackets(text) {
  const bytes = (s) => new TextEncoder().encode(s).length;
  let n = 0;
  let cur = '';
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const cand = cur ? `${cur} ${word}` : word;
    if (bytes(cand) <= UI_MAX_INFO) { cur = cand; continue; }
    if (cur) n++;
    let w = word;
    while (bytes(w) > UI_MAX_INFO) {
      let piece = '';
      for (const ch of w) { if (bytes(piece + ch) > UI_MAX_INFO) break; piece += ch; }
      n++;
      w = w.slice(piece.length);
    }
    cur = w;
  }
  return n + (cur ? 1 : 0);
}

// Each non-empty line is one page (mirrors the server's /api/broadcast):
// unconnected → ≤77-byte packets per line; connected → ≤500-char messages per line.
function broadcastLines(text) {
  return text.split(/\r?\n/).map((l) => l.replace(/\s+/g, ' ').trim()).filter(Boolean);
}

function updateBroadcastCount() {
  const lines = broadcastLines($('bc-text').value);
  const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
  if (!lines.length) {
    $('bc-count').textContent = ''; // the top description already says "Each line is sent as its own packet."
    $('bc-send').disabled = true;
    return;
  }
  if (state.session === 'connected') {
    const msgs = lines.reduce((n, l) => n + countPages(l), 0);
    $('bc-count').textContent = `${plural(lines.length, 'line')} = ${plural(msgs, 'message')}`;
    $('bc-send').disabled = false;
  } else {
    const packets = lines.reduce((n, l) => n + countPackets(l), 0);
    const over = packets > MAX_UI_PACKETS;
    $('bc-count').textContent = `${plural(lines.length, 'line')} = ${plural(packets, 'packet')}`
      + (over ? ` (too long: max ${MAX_UI_PACKETS} packets)` : '');
    $('bc-send').disabled = over;
  }
}
$('bc-text').addEventListener('input', updateBroadcastCount);

$('m-broadcast').addEventListener('click', () => {
  $('bc-error').hidden = true;
  $('bc-mode').textContent = 'Each line is sent as its own packet. '
    + (state.session === 'connected'
      ? `Sends to ${state.peer} over the data link.`
      : `No connection: sends to ALL as unconnected broadcast packets that any listening station can decode `
        + `(lines over ${UI_MAX_INFO} bytes are split between words). There is no delivery confirmation.`);
  const saved = Array.isArray(settings.broadcastVias) ? settings.broadcastVias : [];
  $('bc-via1').value = saved[0] || '';
  $('bc-via2').value = saved[1] || '';
  applyViaCaps(); // clears and disables them if the modem has no Via support
  $('bc-via-row').hidden = state.session === 'connected';
  updateBroadcastCount();
  $('dlg-broadcast').showModal();
  $('bc-text').focus();
});

// Broadcast Vias are remembered (settings.broadcastVias, also CQ's digipeater
// path). Saved on change/blur and on send; an emptied field drops that hop,
// and the server keeps only valid callsigns.
function saveBroadcastVias() {
  const vias = [$('bc-via1').value, $('bc-via2').value]
    .map((v) => v.trim().toUpperCase())
    .filter(Boolean);
  const prev = Array.isArray(settings.broadcastVias) ? settings.broadcastVias : [];
  if (vias.length === prev.length && vias.every((v, i) => v === prev[i])) return;
  api('/api/settings', { broadcastVias: vias })
    .catch((err) => toast(`Could not save Broadcast Vias: ${err.message}`));
}
for (const id of ['bc-via1', 'bc-via2']) $(id).addEventListener('change', saveBroadcastVias);

$('form-broadcast').addEventListener('submit', async (e) => {
  e.preventDefault();
  const viaOk = broadcastViaOk();
  const via1 = viaOk ? $('bc-via1').value.trim().toUpperCase() : '';
  const via2 = viaOk ? $('bc-via2').value.trim().toUpperCase() : '';
  if (viaOk) saveBroadcastVias(); // disabled fields must not wipe the saved Vias (the server also saves the Vias it sends with)
  try {
    const r = await askIfRepeating((force) => api('/api/broadcast', { text: $('bc-text').value, via1, via2, ...(force ? { force } : {}) }));
    if (r === null) return; // Wait: the dialog stays, as typed
    $('bc-text').value = '';
    $('dlg-broadcast').close();
  } catch (err) {
    $('bc-error').textContent = err.message;
    $('bc-error').hidden = false;
  }
});

// Send File
const MAX_FILE = 1024 * 1024;
function fmtBytes(n) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(2)} MB`;
}

$('sf-file').addEventListener('change', () => {
  const file = $('sf-file').files[0];
  $('sf-error').hidden = true;
  if (!file) { $('sf-info').textContent = ''; $('sf-send').disabled = true; return; }
  const tooBig = file.size > MAX_FILE;
  // Rough on-air time: ≈ 1.5 KB/s at best, often much less.
  const mins = Math.max(1, Math.round(file.size / 1500 / 60));
  $('sf-info').textContent = tooBig
    ? `${fmtBytes(file.size)}: too large (max 1 MB)`
    : `${fmtBytes(file.size)}, at least ~${mins} min on air`;
  $('sf-send').disabled = tooBig || file.size === 0;
});

// To = the linked peer: the file goes on that link, so the Vias are cleared and
// greyed out. What was in them comes back when To stops matching, also in
// passing (typing N3LO-7 goes through N3LO) and when the link ends.
let sfSavedVias = null; // [Via 1, Via 2] while they are cleared
function setViasForLink(toPeer) {
  const fields = [$('sf-via1'), $('sf-via2')];
  if (toPeer) sfSavedVias ??= fields.map((f) => f.value);
  fields.forEach((f, i) => {
    if (toPeer) f.value = '';
    else if (sfSavedVias) f.value = sfSavedVias[i];
    f.disabled = toPeer;
  });
  if (!toPeer) sfSavedVias = null;
}
$('dlg-sendfile').addEventListener('close', () => { sfSavedVias = null; }); // cancelled or sent

// Store-and-forward: what the To / Via fields will do, under them. Runs on
// input and, while the dialog is open, on every state change (renderState).
function updateRouteNote() {
  const to = $('sf-to').value.trim().toUpperCase();
  const linked = state.session === 'connected';
  const peer = String(state.peer || '').toUpperCase(); // as sameCall in server.js: any case, SSID counts
  const toPeer = linked && !!to && to === peer;
  setViasForLink(toPeer);
  const vias = [$('sf-via1').value, $('sf-via2').value].map((v) => v.trim().toUpperCase()).filter(Boolean);
  const first = vias[0] || to;
  const path = state.route?.length ? ` via ${state.route.join(', ')}` : '';
  let note = '';
  if (!first || (linked && !to)) note = '';
  else if (toPeer) note = `Sent over the current link (${state.peer}${path}).`;
  // The same words as the 409 of POST /api/sendfile.
  else if (linked && first !== peer) note = `You're linked with ${state.peer}. To relay to ${to}, make ${state.peer} Via 1, or disconnect first.`;
  else if (linked) note = `Sent on the link with ${first}, which passes it on to ${to}; a receipt comes back.`;
  else if (!vias.length) note = `${appName} calls ${to}, sends the file and hangs up.`;
  else note = `${appName} calls ${first}, hands the file over and hangs up; the relays pass it on to ${to} and a receipt comes back.`;
  $('sf-route-note').textContent = note;
}
for (const id of ['sf-to', 'sf-via1', 'sf-via2']) $(id).addEventListener('input', updateRouteNote);

// to: from Heard → "Send file…"; otherwise the linked station, if any.
function openSendFile({ to = '' } = {}) {
  $('form-sendfile').reset();
  sfSavedVias = null; // the last close event may not have run yet
  $('sf-info').textContent = '';
  $('sf-error').hidden = true;
  $('sf-send').disabled = true;
  const sf = storeForward();
  $('sf-route').hidden = !sf;
  if (sf) {
    buildSendFileRecent();
    $('sf-to').value = to || (state.session === 'connected' ? state.peer : '');
    updateRouteNote();
  }
  $('dlg-sendfile').showModal();
}

$('m-sendfile').addEventListener('click', () => openSendFile());

$('form-sendfile').addEventListener('submit', async (e) => {
  e.preventDefault();
  const file = $('sf-file').files[0];
  if (!file) return;
  if (storeForward() && isOwnCall($('sf-to').value)) {
    $('sf-error').textContent = ownCallText();
    $('sf-error').hidden = false;
    return $('sf-to').focus();
  }
  $('sf-send').disabled = true;
  try {
    const r = await askIfRepeating(async (force) => {
      const res = await netFetch('/api/sendfile', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/octet-stream',
          'X-Filename': encodeURIComponent(file.name),
          ...(storeForward() ? {
            'X-To': encodeURIComponent($('sf-to').value.trim()),
            'X-Via1': encodeURIComponent($('sf-via1').value.trim()),
            'X-Via2': encodeURIComponent($('sf-via2').value.trim()),
          } : {}),
          ...(force ? { 'X-Force': '1' } : {}),
        },
        body: file,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw apiError(data, res.status);
      return data;
    });
    if (r === null) { $('sf-send').disabled = false; return; } // Wait: the dialog stays, as chosen
    $('dlg-sendfile').close();
  } catch (err) {
    $('sf-error').textContent = err.message;
    $('sf-error').hidden = false;
    $('sf-send').disabled = false;
  }
});

// Clear (Help: the help menu)
// Clear (p018 step 2), in the chat header: asks first; the text follows Save log file (Chat Setup).
function clearText() {
  const ask = `Clear the messages on screen, in every ${appName} window?`;
  const dir = String(settings.downloadDir || '').trim().replace(/[\\/]+$/, '');
  const kept = settings.saveLog !== false
    ? `They stay in today's log file (${dir}\\Logs).`
    : 'Save log file is off: they will be gone.';
  return `${ask} ${kept} Deliveries and files are not changed.`;
}
$('m-clear').addEventListener('click', () => {
  $('clear-text').textContent = clearText();
  $('dlg-clear').showModal();
  $('clear-no').focus();
});
$('clear-no').addEventListener('click', () => $('dlg-clear').close());
$('clear-yes').addEventListener('click', () => {
  $('dlg-clear').close();
  api('/api/clear', {}).catch((err) => toast(err.message));
});

// -------------------------------------------------------------- Forms --
//
// (p018 round 3, P4) The toolbar's Forms: the forms of /api/forms (forms.json), each opened blank in
// its own window or tab (GET /forms/new/<file>, with public/form-fill.js). A form's own Save JSON
// comes here as a message, taken only from a window this tab opened (or one such a window opened:
// ICS 214 opens other forms; also when this page was reloaded since: the form's opener is still this
// tab), as valid JSON of at most FORM_MAX; POST /api/forms/save writes it in
// Documents\Ortoo\Filled forms and the answer goes back to the form (its bar says where it went).
// Then #form-saved: "<form> saved: <file>", with Send... (Send File with the file in it) and Show
// folder. Anything else gets no answer. With this tab closed, the form downloads the file itself.
const FORM_MAX = 256 * 1024;
let formList = [];
const formWindows = new WeakMap(); // a window opened here → its forms.json entry (closed ones drop out)
let formSaved = null; // the last form saved: { name, text }
const formFiles = new WeakMap(); // (fix2) a form window → the file saved from it last ({ name, text }), for its bar's buttons

function buildFormsMenu() {
  // (0.1.10 B) a form a newer set left out: still in /api/forms for the viewer, not in the menu
  const items = formList.filter((f) => f.listed !== false).map((f) => {
    const b = Object.assign(document.createElement('button'), { type: 'button', className: 'mi-form', textContent: f.name });
    b.setAttribute('role', 'menuitem');
    b.dataset.file = f.file;
    b.dataset.form = f.form;
    // (0.1.10 A) the form's date too: V10 alone no longer tells two V10s apart
    const ver = [f.version, f.updated].filter((x) => typeof x === 'string' && x).join(', ');
    b.title = `${f.form}${ver ? ` (${ver})` : ''}: opens blank in its own window or tab`;
    b.addEventListener('click', () => { closeMenus(); openBlankForm(f); });
    return b;
  });
  if (!items.length) {
    const none = Object.assign(document.createElement('button'), { type: 'button', textContent: 'No forms installed', disabled: true });
    none.setAttribute('role', 'menuitem');
    items.push(none);
  }
  // (fix2) the folder the forms are saved in: made if it is not there yet (server.js)
  const folder = Object.assign(document.createElement('button'), { type: 'button', id: 'forms-folder', textContent: 'Open Filled forms folder', title: 'Documents\\Ortoo\\Filled forms (made if it is not there yet)' });
  folder.setAttribute('role', 'menuitem');
  folder.addEventListener('click', () => { closeMenus(); api('/api/forms/open-folder', {}).catch((err) => toast(err.message)); });
  // (0.1.10 A) no link here: Help, README and the Full Guide have his repo's
  const note = Object.assign(document.createElement('p'), { className: 'forms-note', textContent: 'Forms by Oliver K6OLI. Each form opens in its own window or tab.' });
  formsUpdItems = formsUpdateItems();
  const had = !formsMenu.hidden && formsMenu.contains(document.activeElement) ? document.activeElement.dataset.file || '' : null;
  formsMenu.replaceChildren(...formsUpdItems, ...items, document.createElement('hr'), folder, note);
  if (had !== null) { // (0.1.10 B) rebuilt while the keyboard is in it: the same form, or the first item
    const next = (had && items.find((b) => b.dataset.file === had)) || formsMenu.querySelector('button:not(:disabled), a');
    if (next) next.focus();
  }
}

// (0.1.10 B) Newer forms (state.formsUpdate; server.js "Forms update"): a dot on Forms until they
// are installed, and the line at the top of its menu, "Newer forms are available (K6OLI, <date>).
// Install now": one menu item, its click installs them (POST /api/forms/install). Greyed while
// something blocks it (state.formsUpdate.block, its tooltip); "Installing the newer forms..."; a
// failure's text under the line, which stays. Installed: no dot, no line, /api/forms again (every
// tab, from the state push: no reload).
let formsUpdKey = 'null'; // the state.formsUpdate shown
let formsUpdItems = [];   // the line's elements at the top of the menu
const formsUpdNote = (className, textContent) => Object.assign(document.createElement('p'), { className, textContent });
function formsUpdateItems() {
  const u = state.formsUpdate;
  if (!u) return [];
  const b = Object.assign(document.createElement('button'), { type: 'button', id: 'mi-forms-update' });
  b.setAttribute('role', 'menuitem');
  if (u.phase === 'installing') {
    b.textContent = 'Installing the newer forms...';
    b.disabled = true;
  } else {
    // "(K6OLI, <date>)." kept on one line: the date does not break at its hyphen
    b.append('Newer forms are available ', Object.assign(document.createElement('span'), { className: 'keep', textContent: `(K6OLI, ${u.date}).` }), ' ',
      Object.assign(document.createElement('span'), { className: 'link', textContent: 'Install now' }));
    b.disabled = !!u.block;
    b.title = u.block || `K6OLI's forms of ${u.date}, checked against ${appName}'s list. Nothing restarts.`;
  }
  b.addEventListener('click', installNewerForms);
  const els = [b];
  if (u.newForms && u.newForms.length) els.push(formsUpdNote('forms-update-more', `New: ${u.newForms.join(', ')}`));
  if (u.gone && u.gone.length) els.push(formsUpdNote('forms-update-more', `No longer listed: ${u.gone.join(', ')}`));
  if (u.phase === 'failed' && u.error) {
    const e = formsUpdNote('forms-update-error', u.error);
    e.setAttribute('role', 'alert');
    els.push(e);
  }
  els.push(document.createElement('hr'));
  return els;
}
function renderFormsUpdate() {
  const u = state.formsUpdate || null;
  const key = JSON.stringify(u);
  if (key === formsUpdKey) return;
  const was = formsUpdKey !== 'null';
  formsUpdKey = key;
  const btn = $('m-forms');
  btn.classList.toggle('has-news', !!u);
  if (u) btn.setAttribute('aria-label', 'Forms (newer forms are available)'); else btn.removeAttribute('aria-label');
  // The line goes or is redrawn; focus on it (keyboard in the open menu) moves to the line again,
  // or else to the menu's first item that can take it: never lost to the page.
  const focused = formsUpdItems.includes(document.activeElement);
  for (const el of formsUpdItems) el.remove();
  formsUpdItems = formsUpdateItems();
  formsMenu.prepend(...formsUpdItems);
  if (focused && !formsMenu.hidden) {
    const next = formsMenu.querySelector('button:not(:disabled), a');
    if (next) next.focus(); else $('m-forms').focus();
  }
  if (was && !u) loadForms(); // installed (or no longer offered): the forms in use now
}
async function installNewerForms() {
  const u = state.formsUpdate;
  if (!u || u.phase === 'installing' || u.block) return;
  try {
    const r = await api('/api/forms/install', { set: u.set });
    toast(r.text, 10000, true);
  } catch (err) {
    // A failed install shows under the line (state.formsUpdate.error); anything else here.
    if (!(state.formsUpdate && state.formsUpdate.phase === 'failed')) toast(err.message);
  }
}
function loadForms() {
  return api('/api/forms').then((l) => { formList = Array.isArray(l) ? l : []; buildFormsMenu(); }).catch(() => {});
}
function openFormsMenu() {
  closeMenus();
  formsMenu.hidden = false;
  $('m-forms').setAttribute('aria-expanded', 'true');
}
$('m-forms').addEventListener('click', () => (formsMenu.hidden ? openFormsMenu() : closeMenus()));
$('m-forms').addEventListener('keydown', (e) => {
  if (e.key === 'ArrowDown') { e.preventDefault(); openFormsMenu(); const b = formsMenu.querySelector('button:not(:disabled), a'); if (b) b.focus(); }
});
formsMenu.addEventListener('keydown', (e) => {
  const items = [...formsMenu.querySelectorAll('button:not(:disabled), a')];
  const i = items.indexOf(e.target);
  if (i < 0) return;
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    items[(i + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length].focus();
  } else if (e.key === 'Escape') {
    e.preventDefault();
    closeMenus();
    $('m-forms').focus();
  }
});
function openBlankForm(f) {
  const w = window.open(`/forms/new/${encodeURIComponent(f.file)}?form=${encodeURIComponent(f.form)}`, '_blank');
  if (!w) { toast(`The browser did not open ${f.name}: allow pop-ups for ${appName}.`); return; }
  formWindows.set(w, f);
}
// A form window of this tab: opened by it, or by a form it opened (up to 5 steps); its forms.json
// entry (the one this page opened, when known). Never this page itself (a message it posts to itself).
function formWindowEntry(w) {
  if (!w || w === window) return null;
  let first = null;
  try {
    for (let i = 0; w && i < 6; i++, w = w.opener) {
      if (!first && formWindows.has(w)) first = formWindows.get(w);
      if (w.opener === window) return first || formWindows.get(w) || { name: 'Form' };
    }
  } catch { /* gone */ }
  return null;
}
window.addEventListener('message', async (e) => {
  const d = e.data;
  // (review) only from a form's page: sandboxed, so an opaque origin ("null"); a page a form opened
  // out of its sandbox (Verify on Map), or a form tab gone to another page, has a real origin
  if (!d || (d.type !== 'ortoo-form-save' && d.type !== 'ortoo-form-action') || !e.source || e.origin !== 'null') return;
  const opened = formWindowEntry(e.source);
  if (!opened) return; // not a window of ours: no answer (a form downloads the file itself)
  const src = e.source;
  if (d.type === 'ortoo-form-action') { formAction(src, d); return; }
  const reply = (r) => { try { src.postMessage({ type: 'ortoo-form-saved', id: d.id, ...r }, '*'); } catch { /* closed */ } };
  const name = typeof d.name === 'string' ? d.name.slice(0, 200) : '';
  const text = typeof d.text === 'string' ? d.text : null;
  if (text === null || new Blob([text]).size > FORM_MAX) return reply({ ok: false, error: `the form is over ${FORM_MAX / 1024} kB` });
  try { JSON.parse(text); } catch { return reply({ ok: false, error: 'the form data is not JSON' }); }
  // (review) Ortoo has it: the form waits for the save now, however slow, so it does not download too
  try { src.postMessage({ type: 'ortoo-form-received', id: d.id }, '*'); } catch { /* closed */ }
  try {
    const r = await api('/api/forms/save', { name, text });
    formFiles.set(src, { name: r.name, text });
    reply({ ok: true, name: r.name });
    const own = formList.find((f) => f.file === d.file) || opened; // a form opened by a form: its own name
    showFormSaved(own.name, r.name, text, r.folder);
  } catch (err) {
    reply({ ok: false, error: err.message });
  }
});
function showFormSaved(label, name, text, folder) {
  formSaved = { name, text };
  $('fs-text').textContent = `${label} saved: ${name}`;
  $('fs-text').title = `${folder || 'Documents\\Ortoo\\Filled forms'}\\${name}`; // (review) where the server put it
  $('form-saved').hidden = false;
}
$('fs-close').addEventListener('click', () => { $('form-saved').hidden = true; });
$('fs-folder').addEventListener('click', () => {
  if (formSaved) api('/api/forms/show-folder', { name: formSaved.name }).catch((err) => toast(err.message));
});
// Send...: Send File with the saved file in it (the same bytes as on disk).
function sendFormFile(f) {
  openSendFile();
  const dt = new DataTransfer();
  dt.items.add(new File([f.text], f.name, { type: 'application/json' }));
  $('sf-file').files = dt.files;
  $('sf-file').dispatchEvent(new Event('change'));
}
$('fs-send').addEventListener('click', () => { if (formSaved) sendFormFile(formSaved); });
// (p018 fix2) The form's own bar (form-fill.js): Send... and Show folder, as the card's, for the file
// saved from that window only; Send... only when Send File may open (else its reason goes back).
async function formAction(src, d) {
  const reply = (r) => { try { src.postMessage({ type: 'ortoo-form-acted', id: d.id, ...r }, '*'); } catch { /* closed */ } };
  const f = formFiles.get(src);
  if (!f || d.name !== f.name) return reply({ ok: false, error: 'not the file saved from this form' });
  if (d.action === 'folder') {
    try { await api('/api/forms/show-folder', { name: f.name }); return reply({ ok: true }); } catch (err) { return reply({ ok: false, error: err.message }); }
  }
  if (d.action !== 'send') return reply({ ok: false, error: 'unknown action' });
  if ($('m-sendfile').disabled) return reply({ ok: false, error: $('m-sendfile').title || 'Send File is not available now' });
  try { window.focus(); } catch { /* the browser decides */ }
  sendFormFile(f);
  return reply({ ok: true });
}

// --------------------------------------------------------- Deliveries --
//
// Every file sent and received today with its confirmation status
// (server.js + deliveries.js). One row per entry, newest first; a 'delivery'
// event updates its row in place. Status text and tone come from the server.

let deliveries = new Map(); // id → entry
// (p018 round 3) The search's rows while a search is on (any of its fields not as Reset search
// leaves them), else null: today's list (deliveries) is shown.
let dlView = null;
const dlRows = () => dlView || deliveries;
const DL_FILTER = { q: '', station: '', dir: 'both', days: 'today' };
let dlFilter = { ...DL_FILTER }; // the search's fields (Deliveries search, below)
let dlOlder = 0; // files the days choice hides
const dlPanel = $('deliveries');
const dlSplitter = $('dl-splitter');
const dlBody = $('dl-body');

function fmtClock(ts) {
  const d = new Date(ts);
  return [d.getHours(), d.getMinutes(), d.getSeconds()].map((n) => String(n).padStart(2, '0')).join(':');
}

// A file name that opens the quick view (display lines and panel rows).
function fileLink(name, id) {
  const a = document.createElement('span');
  a.className = 'file-link';
  a.textContent = name;
  a.title = `${name}\nClick to view`;
  a.tabIndex = 0;
  a.setAttribute('role', 'link');
  a.addEventListener('click', () => openView(id));
  a.addEventListener('keydown', (e) => { if (e.key === 'Enter') openView(id); });
  return a;
}

// A log entry's action (server.js): what a click on its line opens, with the link's tooltip.
// The startup check's "Ortoo X is available ...: Help > Check for updates...": that dialog.
// Looked up as its own keys only (Object.hasOwn): "constructor" and the like are no action.
const LINE_ACTIONS = {
  update: { title: 'Open Check for updates', open: () => openUpdate() },
};
// The sentence of such a line as a link: upright, underlined, the file-name colour (.line-action),
// focusable; click or Enter opens it, but not a click that ends selecting text in it (copying).
function actionLink(text, { title, open }) {
  const a = document.createElement('span');
  a.className = 'line-action';
  a.textContent = text;
  a.title = title;
  a.tabIndex = 0;
  a.setAttribute('role', 'link');
  a.addEventListener('click', () => {
    const sel = window.getSelection();
    if (sel && !sel.isCollapsed && sel.rangeCount && sel.getRangeAt(0).intersectsNode(a)) return;
    open();
  });
  a.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); open(); } });
  return a;
}

// Our file names start with a timestamp ("$2026-10-31_$09_36_56_UTC_",
// "20261031_1554_UTC_", "20261031 "); when a name doesn't fit, that is
// what goes, so the distinctive part stays visible.
const NAME_TIMESTAMP_RE = /^\$?\d{4}-?\d{2}-?\d{2}(?:[_\s]+\$?\d{2}[_:]?\d{2}(?:[_:]?\d{2})?)?(?:[_\s]*UTC)?[_\s-]+/i;
function shortName(name) {
  const rest = name.replace(NAME_TIMESTAMP_RE, '');
  return rest && rest !== name && !/^\.[^.]*$/.test(rest) ? rest : name;
}
// Full name if it fits on its line, else without the timestamp (wrapping if
// even that is too long). Re-checked when the panel is resized.
function fitName(el) {
  const full = el.dataset.full;
  el.textContent = full;
  el.classList.remove('wrap');
  if (el.scrollWidth > el.clientWidth + 1) {
    const short = shortName(full);
    el.textContent = short;
    if (el.scrollWidth > el.clientWidth + 1) {
      // Wrap after _ - . or space (names have no other break points).
      const parts = short.split(/(?<=[_\-.\s])/);
      el.replaceChildren(...parts.flatMap((p, i) => (i ? [document.createElement('wbr'), p] : [p])));
      el.classList.add('wrap');
    }
  }
}

const DL_TONES = new Set(['ok', 'fail', 'warn']);
// Store-and-forward items waiting or being called for (deliveries.js): Cancel; waiting: Retry now.
const CANCELLABLE = new Set(['queued', 'rqueued', 'calling', 'rcalling']);
const RETRYABLE = new Set(['queued', 'rqueued']);
// Both off while a link with that station is up (the item goes on that link).
const linkedWithHop = (d) => state.session === 'connected' && !!d.hop && state.peer === d.hop;
// "… · next try at 15:12 (in 5 min)": the minutes as of now; dropped once due.
function rowText(d) {
  if (!d.nextAt || !RETRYABLE.has(d.status)) return d.text;
  if (d.nextAt <= Date.now() + 5000) return d.text.replace(/ · next try at .*$/, '');
  return d.text.replace(/\(in \d+ min\)/, `(in ${Math.max(1, Math.ceil((d.nextAt - Date.now()) / 60000))} min)`);
}
// Parked (VardeFM, server.js parkTxFile): "✗ Cancelled" by our Stop has Retry
// now; "Stopped by X" has Retry now and Cancel. Neither is ever on a link.
const retryableRow = (d) => RETRYABLE.has(d.status) || !!d.parked;
const cancellableRow = (d) => CANCELLABLE.has(d.status) || (!!d.parked && d.status === 'stopped');
function rerenderQueueRows() {
  for (const d of deliveries.values()) if (CANCELLABLE.has(d.status) || d.parked) renderDelivery(d);
}
setInterval(rerenderQueueRows, 30000);

function renderDelivery(d) {
  let li = dlBody.querySelector(`li[data-id="${CSS.escape(d.id)}"]`);
  if (!li) {
    li = document.createElement('li');
    li.className = 'dl-row';
    li.dataset.id = d.id;
    // Newest first: insert before the first row that is older.
    const next = [...dlBody.children].find((r) => (dlRows().get(r.dataset.id) || {}).ts < d.ts);
    dlBody.insertBefore(li, next || null);
  }
  const span = (cls, text) => Object.assign(document.createElement('span'), { className: cls, textContent: text ?? '' });

  // Line 1: time · direction · peer · status (status always shown, coloured).
  const l1 = Object.assign(document.createElement('div'), { className: 'dl-l1' });
  // Relayed for others: "from → to"; through relays: "peer via R1, R2".
  const via = Array.isArray(d.via) && d.via.length ? ` via ${d.via.join(', ')}` : '';
  const peer = span('peer', d.dir === 'relay' ? `${d.peer} → ${d.to}` : `${d.peer || ''}${via}`);
  peer.title = peer.textContent;
  // (p018 round 3) a row of another day (the search, or one still going from yesterday): its date too
  const past = !!d.day && d.day !== localDayOf(Date.now());
  const when = past ? `${new Date(d.ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })} ${fmtHM(d.ts)}` : fmtHM(d.ts);
  l1.append(
    Object.assign(span('time', when), { title: past ? new Date(d.ts).toLocaleString() : fmtClock(d.ts) }),
    span('dir', d.dir === 'tx' ? '↑ To' : d.dir === 'relay' ? '↔ Relaying' : '↓ From'),
    peer,
    Object.assign(span(`status tone-${DL_TONES.has(d.tone) ? d.tone : 'pending'}`, rowText(d)), { title: d.tip || '' }),
  );

  // Line 2: file name · size · actions.
  const l2 = Object.assign(document.createElement('div'), { className: 'dl-l2' });
  const name = d.path ? fileLink(d.name, d.id) : span('file-plain', d.name);
  name.classList.add('dl-name');
  name.dataset.full = d.name;
  name.title = d.path ? `${d.name}\n${d.path}\nClick to view`
    : d.dir === 'tx' ? `${d.name}\nNo saved copy (sent before this version)` : d.name;
  const act = span('act', '');
  const fs = !dlView || deliveries.has(d.id) ? fileStop(state, d, { pressed: fileStopPressed }) : null; // not on an older day's row
  if (fs) {
    const b = Object.assign(document.createElement('button'), { type: 'button', textContent: fs.label, className: 'dl-stop', disabled: fs.disabled, title: fs.title });
    b.addEventListener('click', () => stopFile(d.id));
    act.append(b);
    fileStopShown.set(d.id, JSON.stringify(fs));
  }
  if ((cancellableRow(d) || retryableRow(d)) && deliveries.has(d.id)) { // today's list only (an older day's row is history)
    const linked = !d.parked && linkedWithHop(d);
    const calling = !retryableRow(d);
    const retry = Object.assign(document.createElement('button'), {
      type: 'button', textContent: 'Retry now', className: 'dl-retry', disabled: linked || calling,
      title: linked ? `Connected to ${d.hop}: it goes on this link` : calling ? `Calling ${d.hop} now`
        : d.parked ? `Send it again: calls ${d.hop} at the next clear channel`
          : 'Call at the next clear channel (the attempt count stays as it is)',
    });
    retry.addEventListener('click', () => api('/api/relay/retry', { id: d.id }).catch((err) => toast(err.message)));
    act.append(retry);
    if (cancellableRow(d)) {
      const cancel = Object.assign(document.createElement('button'), {
        type: 'button', textContent: 'Cancel', className: 'dl-cancel', disabled: linked,
        title: linked ? `Connected to ${d.hop}: it goes on this link` : calling ? 'Stop the call and take this out of the queue' : 'Take this out of the queue',
      });
      cancel.addEventListener('click', () => api('/api/relay/cancel', { id: d.id }).catch((err) => toast(err.message)));
      act.append(cancel);
    }
  }
  // Open folder: last; shown on the row's hover or keyboard focus, over the size (style.css; p018 look)
  if (d.path) {
    const b = Object.assign(document.createElement('button'), { type: 'button', textContent: 'Open folder', title: d.path, className: 'dl-folder' });
    b.addEventListener('click', () => openFolder(d.id));
    act.append(b);
  }
  l2.append(name, span('size', d.size == null ? '' : fmtBytes(d.size)), act);

  li.replaceChildren(l1, l2);
  if (!dlPanel.hidden) fitName(name);
  renderDeliverySummary();
}

function fitAllNames() {
  if (!dlPanel.hidden) dlBody.querySelectorAll('.dl-name').forEach(fitName);
}
new ResizeObserver(fitAllNames).observe(dlPanel);

function renderDeliveries() {
  dlBody.replaceChildren();
  [...dlRows().values()].sort((a, b) => b.ts - a.ts).forEach(renderDelivery);
  renderDeliverySummary();
}

// "Sent 5 · ✓ 4 · ✗ 0 · ? 1 · Cancelled 1 · Stopped 1 · Received 3 · Relayed 2"
// Cancelled is the operator's choice and Stopped (by the receiving station, on
// VardeFM) the other operator's, not failures: each counted on its own (shown when any).
function renderDeliverySummary() {
  const all = [...dlRows().values()];
  const sent = all.filter((d) => d.dir === 'tx');
  const relayed = all.filter((d) => d.dir === 'relay').length;
  const cancelled = sent.filter((d) => d.status === 'cancelled').length;
  const stopped = sent.filter((d) => d.status === 'stopped').length;
  const n = (tone) => sent.filter((d) => d.tone === tone && d.status !== 'cancelled' && d.status !== 'stopped').length;
  $('dl-summary').textContent = `Sent ${sent.length} · ✓ ${n('ok')} · ✗ ${n('fail')} · ? ${n('warn')}`
    + (cancelled ? ` · Cancelled ${cancelled}` : '')
    + (stopped ? ` · Stopped ${stopped}` : '')
    + ` · Received ${all.filter((d) => d.dir === 'rx').length}`
    + (relayed ? ` · Relayed ${relayed}` : '');
  // (p018 look) "DELIVERIES  5 files"; the counts above on hover (and for a screen reader: #dl-summary)
  $('dl-count').textContent = `${all.length} file${all.length === 1 ? '' : 's'}`;
  $('dl-head').title = $('dl-summary').textContent;
  // (p018 round 3) nothing shown: why, and the older days' files when there are some
  const olderHint = !all.length && dlOlder > 0 && dlFilter.days !== 'all';
  $('dl-empty').textContent = all.length ? '' : olderHint
    ? (dlFilter.days === 'today' ? `None today, ${dlOlder} in older days` : `None in the last 7 days, ${dlOlder} in older days`)
    : dlSearching() ? 'Nothing found.' : 'No files sent or received today.';
  $('dl-empty').hidden = all.length > 0;
  $('dl-older').hidden = !olderHint;
}

// --------------------------------------------------------- Deliveries search --
// (p018 round 3, P6) The box, the station, Both ways / Received / Sent, Today / Last 7 days / All
// days, Reset search (server.js GET /api/deliveries/search, deliveries.js search). As Reset search
// leaves them, today's list shows as before (live); anything else shows the search's rows. The
// search also runs then, for the stations of every day and how many files older days have.
let dlStations = [];
let dlSeq = 0;
let dlTimer = 0;
const dlSearching = () => dlFilter.q.trim() !== '' || dlFilter.station !== '' || dlFilter.dir !== 'both' || dlFilter.days !== 'today';
const localDayOf = (ts) => { const d = new Date(ts); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
function scheduleDlSearch(ms = 250) {
  clearTimeout(dlTimer);
  dlTimer = setTimeout(runDlSearch, ms);
}
async function runDlSearch() {
  clearTimeout(dlTimer);
  const seq = ++dlSeq;
  const f = { ...dlFilter };
  let r;
  try { r = await api(`/api/deliveries/search?${new URLSearchParams(f)}`); } catch { return; }
  if (seq !== dlSeq) return; // a newer search is on its way
  dlStations = Array.isArray(r.stations) ? r.stations : [];
  buildStationPicker();
  dlOlder = Number(r.older) || 0;
  dlView = dlSearching() ? new Map((r.items || []).map((d) => [d.id, d])) : null;
  renderDeliveries();
}
function buildStationPicker() {
  const sel = $('dl-station');
  const keep = dlFilter.station;
  const list = [...new Set([...dlStations, ...(keep ? [keep] : [])])].sort();
  sel.replaceChildren(new Option('All stations', ''), ...list.map((c) => new Option(c, c)));
  sel.value = keep;
}
function readDlFilter() {
  dlFilter = { q: $('dl-q').value, station: $('dl-station').value, dir: $('dl-dir').value, days: $('dl-days').value };
}
$('dl-q').addEventListener('input', () => { readDlFilter(); scheduleDlSearch(250); });
for (const id of ['dl-station', 'dl-dir', 'dl-days']) $(id).addEventListener('change', () => { readDlFilter(); runDlSearch(); });
$('dl-reset').addEventListener('click', () => {
  dlFilter = { ...DL_FILTER };
  $('dl-q').value = '';
  $('dl-dir').value = 'both';
  $('dl-days').value = 'today';
  buildStationPicker();
  dlView = null;
  renderDeliveries();
  runDlSearch();
});
$('dl-older').addEventListener('click', () => { $('dl-days').value = 'all'; readDlFilter(); runDlSearch(); });

// Deliveries (p018 step 3): a panel beside the chat or, in a window under STACK_PX wide, under it.
// (p018 look) The toolbar's Deliveries shows or hides it (settings.showDeliveries; no strip). Its size is a
// % of the window, so it follows window resizes: deliveriesWidthPct beside the chat,
// deliveriesHeightPct under it; limited so that neither panel goes under its minimum (the chat: 360 px
// wide; under Deliveries, its header, 6 lines and the input row below it).
const DL_DEFAULT_PCT = 30; // (p018 look) as the mockup; 35 before
const DL_DEFAULT_HEIGHT_PCT = 30;
const STACK_PX = 900;      // (p018 look) on the right from 900 px up; 1100 before
const DL_MIN_W = 340;      // (p018 look) its rows' status fits; 240 before
const CHAT_MIN_W = 360;
const DL_MIN_H = 80;
// (p018 round 2) The work area holds On frequency, its splitter and .work-main (the chat column, with
// the Comms monitor under the chat, and Deliveries); Deliveries is sized inside .work-main.
const workOuter = document.querySelector('.workarea');
const workarea = document.querySelector('.work-main');
const dlButton = $('m-deliveries');
const dlStacked = () => window.innerWidth < STACK_PX;
// The chat's least height: its bar, `lines` message lines, the display's padding, the input row (in the
// chat panel since p018 look) and the panel's border. (p018 fix2) 6 lines for sizes never dragged; a
// dragged size may leave it 2.
const CHAT_LINES_AUTO = 6;
const CHAT_LINES_DRAG = 2;
function chatMinHeight(lines = CHAT_LINES_AUTO) {
  const cs = getComputedStyle(ui.screen);
  const lh = parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.4;
  return document.querySelector('.chat-head').offsetHeight + lines * lh + parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom)
    + document.querySelector('.inputbar').offsetHeight + 4;
}
// The work area's room inside its margin (p018 look: padding around the panels).
function workRoom() {
  const cs = getComputedStyle(workarea);
  return { w: workarea.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight),
    h: workarea.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom) };
}
// Deliveries' least and greatest size (px) along the splitter's axis: its own minimum and the chat's,
// and the server's 15-70 % of the window (else a saved size would come back changed: the panel would
// jump; review). The chat wins when both can't fit.
const DL_PCT = { min: 15, max: 70 }; // server.js DELIVERIES_WIDTH_PCT / DELIVERIES_HEIGHT_PCT
function dlLimits() {
  const win = dlWindowPx();
  const room = workRoom();
  const chat = document.querySelector('.chat'); // the messages keep CHAT_MIN_W inside the panel's border
  const chatRoom = dlStacked() // under the chat: of the whole work area (On frequency and the monitor give way, p018 round 2)
    ? outerRoom() - chatMinHeight() - dlSplitter.offsetHeight
    : room.w - CHAT_MIN_W - (chat.offsetWidth - chat.clientWidth) - dlSplitter.offsetWidth;
  const max = Math.max(0, Math.min(chatRoom, (DL_PCT.max / 100) * win));
  const min = Math.max(dlStacked() ? DL_MIN_H : DL_MIN_W, Math.ceil((DL_PCT.min / 100) * win));
  return [Math.min(min, max), max];
}
const dlPctKey = () => (dlStacked() ? 'deliveriesHeightPct' : 'deliveriesWidthPct');
const dlWindowPx = () => (dlStacked() ? window.innerHeight : window.innerWidth);
const dlSavedPct = () => Number(settings[dlPctKey()]) || (dlStacked() ? DL_DEFAULT_HEIGHT_PCT : DL_DEFAULT_PCT);
const dlSize = () => { const r = dlPanel.getBoundingClientRect(); return dlStacked() ? r.height : r.width; };
function setDlSize(px) {
  const [min, max] = dlLimits();
  const v = Math.round(Math.min(max, Math.max(min, px)));
  dlPanel.style.width = dlStacked() ? '' : `${v}px`;
  dlPanel.style.height = dlStacked() ? `${v}px` : '';
  // For a screen reader: Deliveries' % of the window, its reachable range, in words too (review).
  const pct = (px) => Math.round((px / dlWindowPx()) * 100);
  dlSplitter.setAttribute('aria-valuenow', String(pct(v)));
  dlSplitter.setAttribute('aria-valuemin', String(pct(min)));
  dlSplitter.setAttribute('aria-valuemax', String(pct(max)));
  dlSplitter.setAttribute('aria-valuetext', `Deliveries ${pct(v)} % of the window ${dlStacked() ? 'height' : 'width'}`);
}
// The whole layout (the name kept from p018 step 3): On frequency and the Comms monitor, then Deliveries.
function applyDeliveriesLayout() {
  const open = !!settings.showDeliveries;
  const stacked = dlStacked();
  workOuter.classList.toggle('stacked', stacked);
  dlPanel.hidden = !open;
  dlSplitter.hidden = !open;
  dlSplitter.setAttribute('aria-orientation', stacked ? 'horizontal' : 'vertical');
  dlButton.setAttribute('aria-pressed', String(open));
  dlButton.title = open ? 'Hide Deliveries' : 'Show Deliveries';
  // (not while a drag or a key press is still to be saved: the server's answer to an earlier one must
  // not put the panel back, review)
  if (!open) { dlPanel.style.width = ''; dlPanel.style.height = ''; } else if (!dlSplitter.classList.contains('dragging') && !dlSplitter.classList.contains('held')) setDlSize((dlSavedPct() / 100) * dlWindowPx());
  applyPanels(); // after Deliveries: under the chat, it is part of what they must leave
  fitAllNames();
}
window.addEventListener('resize', () => applyDeliveriesLayout());
// The work area can change without the window (a bar grows): size again (review).
let dlWorkSize = '';
new ResizeObserver(() => {
  const s = `${workOuter.clientWidth}x${workOuter.clientHeight}`;
  if (s !== dlWorkSize) { dlWorkSize = s; applyDeliveriesLayout(); }
}).observe(workOuter);

// (p018 round 2) On frequency (above) and the Comms monitor (under the chat): their heights are % of
// the window's (settings.onFreqHeightPct / monitorHeightPct; null: OF_DEFAULT_PCT / MON_DEFAULT_PCT),
// so they follow window resizes. (p018 fix2) The sizes set by a drag win: kept as they are, also when
// the chat then has under 6 lines; the 6-line rule is only for sizes never dragged (null): those give
// way first (the Comms monitor, then On frequency, down to their headers). A window too small for the
// sizes set makes them smaller on screen only, the chat down to 2 lines: the Comms monitor first, then
// On frequency; then Deliveries under the chat goes down to its least; a window smaller still folds the
// Comms monitor away, then On frequency. With nobody heard, On frequency is one line high (.of-none).
const OF_DEFAULT_PCT = 25;
const MON_DEFAULT_PCT = 22;
const PANEL_PCT = { min: 5, max: 90 }; // server.js PANEL_HEIGHT_PCT (fix2: 60 before)
const ofPanel = $('onfreq');
const ofSplitter = $('of-splitter');
const monPanel = $('monitor');
const monSplitter = $('mon-splitter');
const monShown = () => !!settings.showMonitor;
const ofShown = () => settings.showOnFreq !== false; // (p019 B) hidden only by the top bar's On Frequency or its ×
const ofNone = () => ofPanel.classList.contains('of-none'); // nobody heard (renderOnFreq)
const panelFloor = (p) => p.querySelector('.panel-head').offsetHeight + 2; // its header and border
// (fix2) The least a drag leaves: On frequency's header, its table's head and one row; the Comms
// monitor's header and one line (with their padding and border).
function ofDragFloor() {
  const th = ofPanel.querySelector('thead');
  const row = $('of-body').firstElementChild;
  return panelFloor(ofPanel) + (th ? th.offsetHeight : 0) + (row ? row.offsetHeight : 32) + 6;
}
function monDragFloor() {
  const cs = getComputedStyle($('mon-list'));
  return panelFloor(monPanel) + (parseFloat(cs.lineHeight) || 20) + parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom);
}
const panelWant = (pct, def) => ((Number(pct) || def) / 100) * window.innerHeight;
const splitBusy = (s) => s.classList.contains('dragging') || s.classList.contains('held');
function outerRoom() {
  const cs = getComputedStyle(workOuter);
  return workOuter.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
}
// (fix2) Room for On frequency and the Comms monitor together while the chat keeps 2 lines: a drag's limit.
function dragSpace() {
  const mon = monShown() && !monPanel.hidden;
  let n = outerRoom() - chatMinHeight(CHAT_LINES_DRAG) - ofSplitter.offsetHeight - (mon ? monSplitter.offsetHeight : 0);
  if (dlStacked() && !dlPanel.hidden) n -= dlPanel.offsetHeight + dlSplitter.offsetHeight;
  return n;
}
// For a screen reader: the panel's % of the window height, and the range it can reach now (review).
const ofMaxPx = () => Math.max(ofPanel.offsetHeight, dragSpace() - (monShown() && !monPanel.hidden ? Math.min(monPanel.offsetHeight, monDragFloor()) : 0));
const monMaxPx = () => Math.max(monPanel.offsetHeight, dragSpace() - (ofNone() ? ofPanel.offsetHeight : Math.min(ofPanel.offsetHeight, ofDragFloor())));
function panelAria(el, name, px, maxPx) {
  const pct = (v) => Math.round((v / window.innerHeight) * 100);
  el.setAttribute('aria-valuenow', String(pct(px)));
  el.setAttribute('aria-valuemin', String(PANEL_PCT.min));
  el.setAttribute('aria-valuemax', String(Math.min(PANEL_PCT.max, Math.max(pct(px), pct(maxPx)))));
  el.setAttribute('aria-valuetext', `${name} ${pct(px)} % of the window height`);
}
function applyPanels() {
  if (panelDrag) return; // a drag or arrow keys size them (dragPanel); folded ones stay folded (review)
  const mon = monShown();
  // (p019 B) hidden by the top bar's On Frequency: gone with its bar (the one line too), never sized or
  // folded here, its size set kept; a fold (a window too small) is another thing and never shows it
  const ofOn = ofShown();
  monPanel.hidden = !mon; // shown first (a fold below may hide them again): their sizes are needed
  monSplitter.hidden = !mon;
  ofPanel.hidden = !ofOn;
  ofSplitter.hidden = !ofOn;
  $('m-monitor').setAttribute('aria-pressed', String(mon));
  $('m-monitor').title = mon ? 'Hide the Comms Monitor' : 'Show the Comms Monitor';
  $('m-onfreq').setAttribute('aria-pressed', String(ofOn));
  $('m-onfreq').title = ofOn ? 'Hide On Frequency' : 'Show On Frequency';
  // (fix2) nobody heard: On frequency one line high, its bar not draggable (the size set is kept)
  const none = ofOn && ofNone();
  ofSplitter.classList.toggle('idle', none);
  ofSplitter.tabIndex = none ? -1 : 0;
  ofSplitter.setAttribute('aria-disabled', String(none));
  if (none) ofPanel.style.height = '';
  const room = outerRoom();
  const dl = dlStacked() && !dlPanel.hidden;
  let of = !ofOn ? 0 : none ? ofPanel.offsetHeight : panelWant(settings.onFreqHeightPct, OF_DEFAULT_PCT);
  let m = !mon ? 0 : panelWant(settings.monitorHeightPct, MON_DEFAULT_PCT);
  let dlH = dl ? dlPanel.offsetHeight : 0;
  const ofSet = ofOn && !none && settings.onFreqHeightPct != null;
  const monSet = mon && settings.monitorHeightPct != null;
  const splits = (ofOn ? ofSplitter.offsetHeight : 0) + (mon ? monSplitter.offsetHeight : 0) + (dl ? dlSplitter.offsetHeight : 0);
  const overFor = (lines) => of + m + dlH - (room - splits - chatMinHeight(lines));
  let over = 0;
  const take = (have, least) => { const cut = Math.min(over, Math.max(0, have - least)); over -= cut; return have - cut; };
  // sizes never dragged leave the chat 6 lines: the Comms monitor gives way first, then On frequency
  over = overFor(CHAT_LINES_AUTO);
  if (over > 0 && mon && !monSet) m = take(m, panelFloor(monPanel));
  if (over > 0 && ofOn && !none && !ofSet) of = take(of, panelFloor(ofPanel));
  // a window too small for them: smaller on screen only (the sizes set are kept), the chat 2 lines when a
  // size was dragged (else 6); then Deliveries under the chat; then the folds
  over = overFor(ofSet || monSet ? CHAT_LINES_DRAG : CHAT_LINES_AUTO);
  if (over > 0 && mon) m = take(m, panelFloor(monPanel));
  if (over > 0 && ofOn && !none) of = take(of, panelFloor(ofPanel));
  if (over > 0 && dl && !splitBusy(dlSplitter)) { dlH = take(dlH, dlLimits()[0]); setDlSize(dlH); }
  const monFold = over > 0 && mon;
  if (monFold) over -= m + monSplitter.offsetHeight;
  const ofFold = over > 0 && ofOn;
  monPanel.hidden = !mon || monFold;
  monSplitter.hidden = !mon || monFold;
  ofPanel.hidden = !ofOn || ofFold;
  ofSplitter.hidden = !ofOn || ofFold;
  ofPanel.style.height = !ofOn || none ? '' : `${Math.round(of)}px`;
  monPanel.style.height = mon ? `${Math.round(m)}px` : '';
  if (ofOn) panelAria(ofSplitter, 'On frequency', of, ofMaxPx());
  if (mon) panelAria(monSplitter, 'Comms Monitor', m, monMaxPx());
  if (!monPanel.hidden && monFollow) { const l = $('mon-list'); l.scrollTop = l.scrollHeight; } // shown again: the newest in view
}
// (p018 fix2) A drag or arrow key on On frequency's or the Comms monitor's bar: the panel takes room from
// the chat first, down to its 2 lines and the input row, then from the other panel, down to its header and
// one row (never below where it was); the other gets it back as the bar goes back. panelDrag: the two
// heights when it began, until it is saved.
let panelDrag = null;
const panelKey = (p) => (p === ofPanel ? 'onFreqHeightPct' : 'monitorHeightPct');
function dragOther(which) {
  if (which === 'of') return monShown() && !monPanel.hidden ? monPanel : null;
  return ofPanel.hidden ? null : ofPanel;
}
function dragPanel(which, px) {
  const self = which === 'of' ? ofPanel : monPanel;
  const other = dragOther(which);
  const fixed = other === ofPanel && ofNone(); // one line: not resized
  if (!panelDrag) {
    // (review) the other grows back up to its size set when a window too small had shrunk it on screen
    const set = other && settings[panelKey(other)] != null ? panelWant(settings[panelKey(other)], 0) : 0;
    panelDrag = { self0: self.offsetHeight, other0: other ? other.offsetHeight : 0, otherCap: other ? Math.max(other.offsetHeight, set) : 0 };
  }
  // (review) within PANEL_PCT of the window, as they are saved: no jump when let go (a very tall window);
  // never below where they were (a window too small had shrunk them on screen)
  const lo = (PANEL_PCT.min / 100) * window.innerHeight;
  const hi = (PANEL_PCT.max / 100) * window.innerHeight;
  const least = (p, h0) => Math.min(h0, Math.max(lo, p === ofPanel ? ofDragFloor() : monDragFloor()));
  const space = dragSpace();
  const selfLeast = least(self, panelDrag.self0);
  const otherLeast = !other ? 0 : fixed ? other.offsetHeight : least(other, panelDrag.other0);
  const v = Math.round(Math.min(hi, Math.max(selfLeast, Math.min(px, space - otherLeast))));
  self.style.height = `${v}px`;
  if (other && !fixed) other.style.height = `${Math.round(Math.min(hi, Math.max(otherLeast, Math.min(panelDrag.otherCap, space - v))))}px`;
  panelAria(ofSplitter, 'On frequency', ofPanel.offsetHeight, ofMaxPx());
  if (monShown()) panelAria(monSplitter, 'Comms Monitor', monPanel.offsetHeight, monMaxPx());
}
// Let go (or the keys' pause): the panel's size saved; the other's only when the drag took room from it or
// when the layout would not give it back as it is on screen (an automatic size the 6-line rule would
// shrink); a window too small shrinks it on screen only: the size set is kept (review). Two decimals: a
// restart gives the same pixels.
function savePanelDrag(which) {
  const d = panelDrag;
  panelDrag = null;
  if (!d) return;
  const pct = (px) => Math.min(PANEL_PCT.max, Math.max(PANEL_PCT.min, Math.round((px / window.innerHeight) * 10000) / 100));
  const key = panelKey;
  const self = which === 'of' ? ofPanel : monPanel;
  const other = dragOther(which);
  const patch = { [key(self)]: pct(self.offsetHeight) };
  const h = other ? other.offsetHeight : 0;
  settings = { ...settings, ...patch };
  applyDeliveriesLayout();
  if (other && !(other === ofPanel && ofNone())) {
    const keep = h < d.other0 - 0.5
      || Math.abs(other.offsetHeight - h) > 0.5;
    if (keep) {
      patch[key(other)] = pct(h);
      settings = { ...settings, [key(other)]: patch[key(other)] };
      applyDeliveriesLayout();
    }
  }
  api('/api/settings', patch).catch((err) => toast(`Could not save: ${err.message}`));
}
function savePanelPct(key, px) {
  const pct = px === null ? null : Math.min(PANEL_PCT.max, Math.max(PANEL_PCT.min, Math.round((px / window.innerHeight) * 1000) / 10));
  settings = { ...settings, [key]: pct };
  applyDeliveriesLayout();
  api('/api/settings', { [key]: pct }).catch((err) => toast(`Could not save: ${err.message}`));
}

// Once: no percentage saved yet. Older versions saved a pixel width; keep it
// if it is at least 30% of the window, else start at DL_DEFAULT_PCT (30%).
function migrateDeliveriesWidth() {
  if (settings.deliveriesWidthPct != null) return;
  const px = Number(settings.deliveriesWidth);
  const pct = px && px / window.innerWidth >= 0.30 ? Math.round((px / window.innerWidth) * 1000) / 10 : DL_DEFAULT_PCT;
  settings = { ...settings, deliveriesWidthPct: pct };
  api('/api/settings', { deliveriesWidthPct: pct }).catch((err) => toast(`Could not save: ${err.message}`));
}

function setDeliveriesShown(show) {
  settings = { ...settings, showDeliveries: show };
  applyDeliveriesLayout();
  api('/api/settings', { showDeliveries: show }).catch((err) => toast(`Could not save: ${err.message}`));
}
dlButton.addEventListener('click', () => setDeliveriesShown(!settings.showDeliveries));

// A splitter between two panels (p018 step 3), shared so later panels use it too: drag it with the
// mouse, or focus it (Tab) and use the arrow keys, 20 px a press; a double-click resets. The panel it
// sizes is after it (to its right, or below it): moving the splitter left or up makes the panel bigger;
// with before: true (p018 round 2: On frequency) the panel is before it, and down makes it bigger.
//   axis(): 'x' (a vertical splitter) or 'y'; size(): the panel's px; set(px): size it (limits are
//   set's job); save(): keep the size; reset(): the usual size.
// While dragging it has class "dragging", and "held" while key presses wait to be saved (one save,
// SPLIT_SAVE_MS after the last press): the panel's own layout leaves the size alone meanwhile.
const SPLIT_STEP = 20;
const SPLIT_SAVE_MS = 300;
function makeSplitter({ el, axis, size, set, save, reset, before = false }) {
  const sign = before ? -1 : 1;
  el.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    el.setPointerCapture(e.pointerId);
    el.classList.add('dragging');
    const x = axis() === 'x';
    const start = x ? e.clientX : e.clientY;
    const s0 = size();
    let moved = false;
    let done = false;
    const move = (ev) => {
      const d = start - (x ? ev.clientX : ev.clientY);
      if (!moved && Math.abs(d) < 3) return; // (review) a jitter, as between a double-click's clicks: no drag
      moved = true;
      set(s0 + sign * d);
    };
    // Released, or cancelled by the browser (a touch or pen pans): let go either way (review).
    const up = () => {
      if (done) return;
      done = true;
      el.removeEventListener('pointermove', move);
      el.classList.remove('dragging');
      if (moved) save();
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up, { once: true });
    el.addEventListener('pointercancel', up, { once: true });
    el.addEventListener('lostpointercapture', up, { once: true });
  });
  let keyTimer = null;
  el.addEventListener('keydown', (e) => {
    const step = axis() === 'x' ? { ArrowLeft: SPLIT_STEP, ArrowRight: -SPLIT_STEP }[e.key] : { ArrowUp: SPLIT_STEP, ArrowDown: -SPLIT_STEP }[e.key];
    if (!step) return;
    e.preventDefault();
    el.classList.add('held');
    set(size() + sign * step);
    clearTimeout(keyTimer);
    keyTimer = setTimeout(() => { keyTimer = null; el.classList.remove('held'); save(); }, SPLIT_SAVE_MS);
  });
  el.addEventListener('dblclick', () => reset());
}
// Deliveries' splitter: the size saved as % of the window (deliveriesWidthPct or deliveriesHeightPct).
function saveDlPct(pct) {
  const k = dlPctKey();
  settings = { ...settings, [k]: pct };
  applyDeliveriesLayout();
  api('/api/settings', { [k]: pct }).catch((err) => toast(`Could not save: ${err.message}`));
}
makeSplitter({
  el: ofSplitter,
  axis: () => 'y',
  before: true, // On frequency is above it: down makes it bigger
  size: () => ofPanel.offsetHeight,
  set: (px) => { if (!ofNone()) dragPanel('of', px); }, // (fix2) one line while nobody was heard: no drag
  save: () => savePanelDrag('of'),
  reset: () => savePanelPct('onFreqHeightPct', null),
});
makeSplitter({
  el: monSplitter,
  axis: () => 'y',
  size: () => monPanel.offsetHeight,
  set: (px) => dragPanel('mon', px),
  save: () => savePanelDrag('mon'),
  reset: () => savePanelPct('monitorHeightPct', null),
});
makeSplitter({
  el: dlSplitter,
  axis: () => (dlStacked() ? 'y' : 'x'),
  size: dlSize,
  set: (px) => { setDlSize(px); if (dlStacked()) applyPanels(); }, // under the chat: the panels above give way
  save: () => saveDlPct(Math.round((dlSize() / dlWindowPx()) * 1000) / 10),
  reset: () => saveDlPct(dlStacked() ? DL_DEFAULT_HEIGHT_PCT : DL_DEFAULT_PCT),
});

function openFolder(id) {
  api('/api/deliveries/open-folder', { id }).catch((err) => toast(err.message));
}

// ------------------------------------------------------- quick view --

// Pretty-printed JSON with keys, strings, numbers and true/false/null coloured.
function renderJson(pre, value) {
  const text = JSON.stringify(value, null, 2);
  const re = /("(?:\\.|[^"\\])*")(\s*:)?|\b(true|false|null)\b|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g;
  let last = 0;
  const span = (cls, t) => Object.assign(document.createElement('span'), { className: cls, textContent: t });
  for (let m; (m = re.exec(text));) {
    pre.append(text.slice(last, m.index));
    if (m[1]) {
      pre.append(span(m[2] ? 'j-key' : 'j-str', m[1]));
      if (m[2]) pre.append(m[2]);
    } else {
      pre.append(span(m[3] ? 'j-lit' : 'j-num', m[0]));
    }
    last = re.lastIndex;
  }
  pre.append(text.slice(last));
}

// A .json from a known form is shown inside that form (the data folder's or
// the app's forms\, served by server.js with form-loader.js); anything else as
// readable fields, or as text. With no forms installed at all, a file that
// names a form ("form" value) says so in a banner. "Raw JSON" switches to the
// coloured JSON.

const dlgView = $('dlg-view');
let view = null;     // { id, v, data, form, raw }
let viewFrame = null; // the form's sandboxed iframe while one is shown

// The form a JSON file belongs to: by its "form" value; only if it has none,
// by a registry token in the file name ("..._HAvBED_V08_...", "20261031 ICS214 ...").
// No "form" value: (0.1.10 A) a form whose JSON never has a "form" (DYFI) by the start of its
// "form_version" (formVersion in forms.json), so a renamed file still opens in it; this comes before
// the file name, which can hold another form's token (DYFI's holds the typed event id:
// "..._DYFI_HAvBED-drill_..."). Else the token as a word of the file name.
function matchForm(registry, data, fileName) {
  if (typeof data.form === 'string' && data.form.trim()) return registry.find((f) => f.form === data.form) || null;
  const byVersion = typeof data.form_version === 'string'
    && registry.find((f) => typeof f.formVersion === 'string' && f.formVersion && data.form_version.startsWith(f.formVersion));
  return byVersion || registry.find((f) => f.token
    && new RegExp(`(^|[_\\s.$-])${f.token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([_\\s.-]|$)`, 'i').test(fileName)) || null;
}

function addViewBanner(text) {
  const b = Object.assign(document.createElement('div'), { className: 'view-banner warn', textContent: text });
  $('view-banners').append(b);
}

// "operatorLocation" → "Operator location", "Adult_ICU" → "Adult ICU", "dateTimeUTC" → "Date time UTC"
function readableKey(k) {
  const words = String(k).replace(/_/g, ' ').replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .split(/\s+/).filter(Boolean)
    .map((w, i) => (i > 0 && /^[A-Z][a-z]+$/.test(w) ? w.toLowerCase() : w));
  const s = words.join(' ');
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function readableValue(v) {
  if (v === true) return 'Yes';
  if (v === false) return 'No';
  if (v === null || v === undefined || v === '') return '—';
  if (Array.isArray(v)) return v.map(readableValue).join(', ');
  if (typeof v === 'object') return Object.entries(v).map(([k, x]) => `${readableKey(k)}: ${readableValue(x)}`).join('; ');
  return String(v);
}

// Readable generic view: fields as label/value rows, nested objects as
// sub-sections, arrays of objects as tables. Built with textContent only.
function renderGeneric(el, data, depth = 0) {
  const isObj = (x) => x && typeof x === 'object' && !Array.isArray(x);
  if (!isObj(data)) {
    el.append(Object.assign(document.createElement('p'), { textContent: readableValue(data) }));
    return;
  }
  const dl = document.createElement('dl');
  const flushDl = () => { if (dl.children.length) el.append(dl.cloneNode(true)); dl.replaceChildren(); };
  for (const [k, v] of Object.entries(data)) {
    if (isObj(v)) {
      flushDl();
      const sec = document.createElement('section');
      sec.append(Object.assign(document.createElement(depth ? 'h4' : 'h3'), { textContent: readableKey(k) }));
      renderGeneric(sec, v, depth + 1);
      el.append(sec);
    } else if (Array.isArray(v) && v.length && v.every(isObj)) {
      flushDl();
      const sec = document.createElement('section');
      sec.append(Object.assign(document.createElement(depth ? 'h4' : 'h3'), { textContent: `${readableKey(k)} (${v.length})` }));
      const cols = [...new Set(v.flatMap((row) => Object.keys(row)))];
      const table = document.createElement('table');
      const head = table.createTHead().insertRow();
      cols.forEach((c) => head.append(Object.assign(document.createElement('th'), { textContent: readableKey(c) })));
      const body = table.createTBody();
      v.forEach((row) => { const tr = body.insertRow(); cols.forEach((c) => { tr.insertCell().textContent = readableValue(row[c]); }); });
      sec.append(table);
      el.append(sec);
    } else {
      dl.append(Object.assign(document.createElement('dt'), { textContent: readableKey(k) }),
        Object.assign(document.createElement('dd'), { textContent: readableValue(v) }));
    }
  }
  flushDl();
}

function showViewPart(which) {
  for (const p of ['view-form', 'view-generic', 'view-body']) $(p).hidden = p !== which;
}

function showForm(form, text, name) {
  const frame = document.createElement('iframe');
  // allow-scripts so the form's own import runs; NO allow-same-origin, so it
  // can't touch this page or Ortoo's API (server.js also sends a strict CSP).
  frame.setAttribute('sandbox', 'allow-scripts allow-modals');
  frame.title = `${form.name} ${form.version}`;
  frame.src = `/forms/view/${encodeURIComponent(form.file)}?form=${encodeURIComponent(form.form)}`;
  viewFrame = { el: frame, text, name };
  $('view-form').replaceChildren(frame);
}

// Messages from the form frame (form-loader.js). Only from our own frame;
// the content is untrusted (the frame shows a received file).
window.addEventListener('message', (e) => {
  if (!viewFrame || e.source !== viewFrame.el.contentWindow) return;
  const m = e.data;
  if (!m || typeof m !== 'object' || m.ortooForm !== 1) return;
  if (m.type === 'ready') {
    viewFrame.el.contentWindow.postMessage({ type: 'load', text: viewFrame.text, name: viewFrame.name }, '*');
  } else if (m.type === 'imported') {
    viewFrame.el.dataset.imported = '1';
  } else if (m.type === 'alert') {
    // Not shown: anyone on the air could put text here. Debug log only.
    api('/api/forms/alert', { text: String(m.text).slice(0, 300), file: viewFrame.name }).catch(() => {});
  }
});

function renderViewMain() {
  const { v, data, form, raw } = view;
  $('view-raw').setAttribute('aria-pressed', String(raw));
  $('view-raw').classList.toggle('pressed', raw);
  if (raw) {
    const pre = $('view-body');
    pre.replaceChildren();
    renderJson(pre, data);
    pre.scrollTop = 0;
    return showViewPart('view-body');
  }
  if (form) return showViewPart('view-form');
  if (data !== null) {
    const g = $('view-generic');
    g.replaceChildren();
    renderGeneric(g, data);
    g.scrollTop = 0;
    return showViewPart('view-generic');
  }
  const pre = $('view-body');
  pre.textContent = v.binary ? 'Binary file: no preview. Use Open folder to open it.' : v.text;
  pre.scrollTop = 0;
  return showViewPart('view-body');
}

async function openView(id) {
  let v;
  let registry;
  try {
    [v, registry] = await Promise.all([
      api(`/api/deliveries/view?id=${encodeURIComponent(id)}`),
      api('/api/forms').catch(() => null), // null: unknown (no "No forms installed" banner)
    ]);
  } catch (err) {
    return toast(err.message);
  }
  const d = deliveries.get(id);
  $('view-banners').replaceChildren();

  let data = null;
  if (!v.binary && !v.truncated && (/\.json$/i.test(v.name) || /^\s*[{[]/.test(v.text))) {
    try { data = JSON.parse(v.text); } catch (err) {
      addViewBanner(`Not valid JSON (${err.message}); shown as text.`);
    }
  }
  const isObject = data && typeof data === 'object' && !Array.isArray(data);
  const form = isObject ? matchForm(registry || [], data, v.name) : null;
  view = { id, v, data, form, raw: false };
  if (isObject && registry && !registry.length && typeof data.form === 'string' && data.form.trim()) {
    addViewBanner('No forms installed: shown as fields.');
  }

  $('view-title').textContent = form ? `${form.form} · ${form.version}` : v.name;
  $('view-meta').textContent = `${form ? `${v.name} · ` : ''}${v.path} · ${fmtBytes(v.size)}${v.truncated ? ' · first 2 MB shown' : ''}`;
  if (form && typeof data.version === 'string' && data.version && data.version !== form.version) {
    addViewBanner(`This file is ${form.name} ${data.version}; Ortoo has ${form.version}. Some fields may not display.`);
  }
  dlgView.classList.toggle('form-mode', !!form);
  $('view-print').hidden = !form;
  $('view-raw').hidden = data === null;
  $('view-folder').hidden = !d || !d.path;
  $('view-folder').onclick = () => openFolder(id);

  if (form) showForm(form, v.text, v.name); else { viewFrame = null; $('view-form').replaceChildren(); }
  renderViewMain();
  if (!dlgView.open) dlgView.showModal();
}

$('view-raw').addEventListener('click', () => { if (view) { view.raw = !view.raw; renderViewMain(); } });
$('view-print').addEventListener('click', () => {
  if (view && view.raw) { view.raw = false; renderViewMain(); }
  if (viewFrame) viewFrame.el.contentWindow.postMessage({ type: 'print' }, '*');
});
// Closing ends the form page (and anything a received file's script was doing).
// A close event that arrives after the viewer was opened again leaves the new view.
dlgView.addEventListener('close', () => {
  if (dlgView.open) return;
  viewFrame = null; $('view-form').replaceChildren(); view = null;
});

// --------------------------------------------------------------- send --

let sendPending = false; // one send at a time: a double click or Enter twice sends once (p018 look)
$('form-send').addEventListener('submit', async (e) => {
  e.preventDefault();
  const text = ui.message.value.trim();
  if (!text || sendPending) return;
  sendPending = true;
  try {
    await api('/api/send', { text });
    ui.message.value = '';
  } catch (err) {
    toast(err.message);
  } finally {
    sendPending = false;
  }
  ui.message.focus();
});

// ------------------------------------------------- audio level check --
//
// Settings → Audio Level Check... (VardeFM 0.3.2-ortoo.2: LEVELS). While open
// the page tells the server every 2 s (POST /api/levels { id, on: true }); the
// server keeps the modem's LEVEL / RXPEAK reports on and sends them as 'level'
// and 'rxpeak' events. Closing the dialog, or leaving the page, says on: false.
// One bar of 40 one-dB segments, -40 dBFS at the bottom to 0 at the top,
// following LEVEL's peak; an arrow beside it at the last decoded burst's peak.

const LV_MIN = -40;
const LV_SEGS = 40;
const LV_TARGET = [-10, -6];
const LV_CLIP_DB = -1;        // raw at or above: the sound card clips
const LV_CLIP_HOLD_MS = 3000; // the warning stays this long after the last such line
const LV_NEEDS = 'needs VardeFM 0.3.2-ortoo.2 or later';
const LV_SILENT_DB = -100;    // peak at or below: no audio at all (VardeFM's floor is -120.0); the readout says "silent"
const LV_SILENT_TIP = "No audio from the sound card (below -100 dBFS). Check the recording device in Windows and that it isn't muted.";
const dlgLevels = $('dlg-levels');
const lvTab = (window.crypto && crypto.randomUUID) ? crypto.randomUUID() : `tab-${Date.now()}-${Math.random().toString(36).slice(2)}`;
const lvPct = (db) => `${Math.round(((Math.min(0, Math.max(LV_MIN, db)) - LV_MIN) / -LV_MIN) * 1000) / 10}%`;
// Colour of the segment whose lower edge is db.
const lvZone = (db) => (db < -20 ? 'red' : db < -12 ? 'amber' : db < -5 ? 'green' : db < -2 ? 'amber' : 'red');
let lvPeak = null;      // LEVEL's last peak (dBFS), null: none yet on this opening
let lvLast = null;      // the last decoded burst: { peak, at (ms) }
let lvClipUntil = 0;
let lvTimers = [];

(function buildLevelBar() {
  const bar = $('lv-bar');
  for (let i = 0; i < LV_SEGS; i++) {
    const db = LV_MIN + i;
    const seg = document.createElement('div');
    seg.className = `lv-seg ${lvZone(db)}`;
    seg.dataset.db = String(db);
    seg.style.bottom = `${i * 2.5}%`;
    bar.insertBefore(seg, $('lv-target'));
  }
  const t = $('lv-target');
  t.style.bottom = lvPct(LV_TARGET[0]);
  t.style.height = `${((LV_TARGET[1] - LV_TARGET[0]) / -LV_MIN) * 100}%`;
  const scale = $('lv-scale');
  for (const db of [0, -6, -10, -12, -20, -30, -40]) {
    const s = document.createElement('span');
    s.textContent = String(db);
    s.style.bottom = lvPct(db);
    scale.append(s);
  }
}());

const lvOffline = () => !serverUp || state.vara !== 'online';

function lvSend(on) {
  api('/api/levels', { id: lvTab, on }).catch(() => { /* the server says no page is left anyway */ });
}

function openLevels() {
  closeMenus();
  $('lv-secs').value = ltSeconds();
  lvPeak = null;
  lvClipUntil = 0;
  lvTimers.forEach(clearInterval);
  lvTimers = [setInterval(() => lvSend(true), 2000), setInterval(lvRender, 1000)]; // keepalive; the arrow's age
  lvRender();
  if (!dlgLevels.open) {
    dlgLevels.showModal();
    api('/api/rxlevel', { action: 'lvOpen', id: lvTab }).catch(() => {}); // (recording level) the level now
  }
  lvSend(true);
}

dlgLevels.addEventListener('close', () => {
  lvTimers.forEach(clearInterval);
  lvTimers = [];
  lvSend(false);
  // (recording level) A level set here is learned for Ortoo (server.js rxRequest 'lvClose').
  api('/api/rxlevel', { action: 'lvClose', id: lvTab })
    .then((r) => { if (r && Number.isInteger(r.noted)) toast(`Recording level ${r.noted} noted for ${appName}.`); }).catch(() => {});
});
// Leaving the page with the dialog open: a beacon, as a fetch may not get out.
window.addEventListener('pagehide', () => {
  if (!dlgLevels.open) return;
  try { navigator.sendBeacon('/api/levels', JSON.stringify({ id: lvTab, on: false })); } catch { /* the SSE close covers it */ }
});

function onLevel(d) {
  if (!Number.isFinite(d.peak)) return;
  lvPeak = d.peak;
  if (Number.isFinite(d.raw) && d.raw >= LV_CLIP_DB) {
    lvClipUntil = Date.now() + LV_CLIP_HOLD_MS;
    setTimeout(() => { if (dlgLevels.open) lvRender(); }, LV_CLIP_HOLD_MS + 50);
  }
  if (dlgLevels.open) lvRender();
}

function onRxPeak(d) {
  const at = Date.parse(d.receivedAt);
  if (!Number.isFinite(d.peak) || !Number.isFinite(at)) return;
  lvLast = { peak: d.peak, at };
  if (dlgLevels.open) lvRender();
}

function lvAgo(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  return s < 120 ? `${s} s` : s < 7200 ? `${Math.floor(s / 60)} min` : `${Math.floor(s / 3600)} h`;
}

function lvRender() {
  const offline = lvOffline();
  const none = !offline && !caps().levels;
  const tx = !offline && !none && !!state.ptt;
  const bar = $('lv-bar');
  bar.classList.toggle('off', offline || none);
  bar.classList.toggle('tx', tx);
  if (offline || none) lvPeak = null;
  const lit = lvPeak === null ? 0 : Math.max(0, Math.min(LV_SEGS, Math.floor(lvPeak) - LV_MIN + 1));
  bar.querySelectorAll('.lv-seg').forEach((seg, i) => seg.classList.toggle('on', i < lit));
  const silent = lvPeak !== null && lvPeak <= LV_SILENT_DB;
  const readout = $('lv-readout');
  readout.textContent = lvPeak === null ? '—' : silent ? 'silent' : `${lvPeak.toFixed(1)} dBFS`;
  readout.title = silent ? LV_SILENT_TIP : '';
  const status = $('lv-status');
  const off = offline && serverUp && !!state.modemOff; // (round 2) the modem turned off: said so
  status.textContent = off ? MODEM_OFF_WHY : offline ? 'Modem offline' : none ? 'Not available' : tx ? 'Transmitting' : '';
  status.hidden = !status.textContent;
  const why = $('lv-why');
  why.textContent = off ? 'The level is shown again once the modem is on (Turn modem on).'
    : offline ? 'The level is shown again once the modem is connected.'
    : none ? `The receive level ${LV_NEEDS} (this modem: ${state.modem ? state.modem.label : 'unknown'}).`
      : tx ? 'No level is measured while the modem transmits.' : '';
  why.hidden = !why.textContent;
  $('lv-clip').hidden = offline || none || Date.now() >= lvClipUntil;
  const arrow = $('lv-arrow');
  arrow.hidden = offline || none || !lvLast;
  if (lvLast) arrow.style.bottom = lvPct(lvLast.peak);
  $('lv-last').textContent = lvLast && !none
    ? `Last decoded signal: ${lvLast.peak.toFixed(1)} dBFS, ${lvAgo(Date.now() - lvLast.at)} ago`
    : 'Last decoded signal: none yet';
  ltRender();
}

// Level test bursts (server.js "Level test bursts"): a short Broadcast at once, then every 10 s,
// for 15 s / 30 s / 1 min (the dropdown, remembered per browser), for the OTHER station's level
// check. Refused (button and dropdown disabled, the reason under them) while the modem is
// offline, a link is up or changing, or there is no KISS port. While it runs (from any tab):
// Stop, and the countdown from state.levelTest.
const LT_KEY = 'ortoo.levelTestSeconds';
const LT_IDLE_NOTE = "A short Broadcast at once, then every 10 s, for the OTHER station's level check.";
function ltSeconds() {
  let v = null;
  try { v = localStorage.getItem(LT_KEY); } catch { /* storage off: the default */ }
  return ['15', '30', '60'].includes(v) ? v : '30';
}
// The same reasons, in the same words, as the server's 409 (server.js levelTestRefusal).
function ltRefusal() {
  if (serverUp && state.modemOff) return 'The modem is off. Turn it on first (Turn modem on).'; // server.js MODEM_OFF_TEXT
  if (lvOffline()) return 'The modem is not connected.';
  if (state.session === 'connected') return `Not while linked to ${state.peer}. Disconnect first.`;
  if (state.session === 'connecting') return 'Link is connecting. Wait for it, or Cancel call.';
  if (state.session === 'disconnecting') return 'Link is disconnecting. Wait for it to finish, or use Force disconnect.';
  if (state.session !== 'idle') return `Link is ${state.session}. Wait for it to finish.`;
  if (state.kiss !== 'online') {
    const host = !settings.kissHost || settings.kissHost === 'localhost' ? '127.0.0.1' : settings.kissHost;
    return `${notAvailable()} (no KISS port answering at ${host}:${settings.kissPort || 8100})`;
  }
  return '';
}
function ltRender() {
  const b = $('lv-send');
  const s = $('lv-secs');
  const note = $('lv-test-note');
  const lt = serverUp ? state.levelTest : null;
  if (lt) {
    const left = Math.max(0, Math.ceil((lt.endsAt - Date.now()) / 1000));
    b.textContent = 'Stop';
    b.disabled = ltBusy;
    s.value = String(lt.seconds); // this run's length, whatever this browser stored (review 6)
    s.disabled = true;
    note.textContent = `Level test: ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')} left, ${lt.sent} of ${lt.total} sent`;
    return;
  }
  const no = ltRefusal();
  b.textContent = 'Send level test bursts';
  b.disabled = !!no || ltBusy;
  s.disabled = !!no;
  note.textContent = no || LT_IDLE_NOTE;
}
$('lv-secs').addEventListener('change', () => {
  try { localStorage.setItem(LT_KEY, $('lv-secs').value); } catch { /* storage off: not kept */ }
});
let ltBusy = false; // a start / stop on its way: no second click (review 8)
$('lv-send').addEventListener('click', async () => {
  ltBusy = true;
  ltRender();
  try {
    if (state.levelTest) await api('/api/leveltest', { id: lvTab, action: 'stop' });
    else await askIfRepeating((force) => api('/api/leveltest', { id: lvTab, action: 'start', seconds: Number($('lv-secs').value), ...(force ? { force } : {}) }));
  } catch (err) {
    toast(err.message);
  } finally {
    ltBusy = false;
    ltRender();
  }
});

// From renderState(): the menu item, and the open dialog when the link or PTT changes.
function lvRefresh() {
  const item = $('mi-levels');
  const offline = lvOffline();
  item.disabled = offline || !caps().levels;
  item.title = offline ? modemWhy() : caps().levels ? 'Check the receive audio level' : LV_NEEDS;
  if (dlgLevels.open) lvRender();
}

applyDisplay();
renderState();
connectEvents();
