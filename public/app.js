'use strict';

const $ = (id) => document.getElementById(id);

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
  mStop: $('m-stop'),
  dlgConnect: $('dlg-connect'),
  dlgSettings: $('dlg-settings'),
  dlgHelp: $('dlg-help'),
  toast: $('toast'),
};

let state = {};
let settings = {};
let serverUp = false;

// ------------------------------------------------------------------ api --

async function api(path, body) {
  const res = await fetch(path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

let toastTimer;
function toast(text) {
  ui.toast.textContent = text;
  ui.toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { ui.toast.hidden = true; }, 3500);
}

// ------------------------------------------------------------- render --

function statusText() {
  if (!serverUp) return `Lost connection to ${appName} server. Reconnecting…`;
  if (state.vara === 'connecting') return 'Connecting to modem…';
  if (state.vara !== 'online') return state.varaError
    ? `Modem offline: ${state.varaError}`
    : 'Modem offline. Is VARA FM (or VardeFM) running? Retrying every 5 s.';
  const me = state.mycall || '';
  switch (state.session) {
    case 'connecting': return `${me} calling ${state.peer}…`;
    case 'connected': return `Connected  ${me} ⇄ ${state.peer}`;
    case 'disconnecting': return `Disconnecting from ${state.peer}…`;
    default: return `${state.modem && state.modem.name !== 'VARA FM' ? state.modem.name : settings.varaMode || 'VARA FM'}`
      + `  ·  ${me}  ·  Listening${settings.listen === false ? ' off' : ''}`;
  }
}

// Connected modem's capabilities (server: MODEM_CAPS). Until it is known,
// assume everything is available; most controls are disabled offline anyway.
function caps() {
  return (state.modem && state.modem.caps) || { kiss: true, listenCq: true, cqframe: true, via: true };
}
function notAvailable() {
  return `Not available on ${state.modem ? state.modem.name : 'this modem'}`;
}

// Via 1 / Via 2 in the Connect and Broadcast dialogs follow caps().via.
function applyViaCaps() {
  const ok = caps().via;
  for (const id of ['via1', 'via2', 'bc-via1', 'bc-via2']) {
    const input = $(id);
    input.disabled = !ok;
    if (!ok) input.value = '';
    // Title on the label too: a disabled input may not show its own tooltip.
    input.title = input.closest('label').title = ok ? '' : notAvailable();
  }
}

function renderState() {
  const online = serverUp && state.vara === 'online';
  const idle = state.session === 'idle';
  const connected = online && state.session === 'connected';

  // RX/TX dot: red while transmitting, green while the channel is busy (receiving)
  const tx = online && state.ptt;
  const rx = online && !tx && state.busy;
  ui.dotRxTx.className = 'dot' + (tx ? ' tx' : rx ? ' rx' : '');
  ui.lblRxTx.textContent = tx ? 'TX' : 'RX';
  ui.dotRxTx.title = tx ? 'Transmitting' : rx ? 'Receiving / channel busy' : 'Idle';

  // TCP dot: modem link health
  const tcp = !serverUp ? 'bad' : state.vara === 'online' ? 'ok' : state.vara === 'connecting' ? 'warn' : 'bad';
  ui.dotTcp.className = `dot ${tcp}`;
  ui.dotTcp.title = `Modem TCP: ${serverUp ? state.vara : 'server unreachable'}`
    + (state.modem ? ` (${state.modem.label})` : '');

  ui.status.textContent = statusText();
  ui.status.title = ui.status.textContent; // full text on hover when it's cut off
  ui.buffer.textContent = connected && state.buffer > 0 && !state.transfer ? `${state.buffer} B queued` : '';

  ui.mConnect.disabled = !online;
  ui.mConnect.classList.toggle('active', connected);
  ui.mStop.disabled = !online || idle;
  const sending = !!(state.transfer && state.transfer.direction === 'tx');
  const needLink = connected ? '' : ' (connect to a station first)';
  const transitional = state.session === 'connecting' || state.session === 'disconnecting';
  const kissUp = state.kiss === 'online';
  // CQ: link → data port; idle → KISS "CQ" frame, or CQFRAME if KISS is down.
  const how = connected ? `to ${state.peer}`
    : kissUp ? 'to all stations (via KISS, with your callsign)'
      : 'to all stations (CQFRAME on the command port; KISS port not connected)';
  const c = caps();
  const cqCap = c.kiss || c.cqframe;
  $('m-cq').disabled = !cqCap || transitional || !(connected || kissUp || online);
  $('m-cq').title = cqCap ? `Send CQ ${how}` : notAvailable();
  $('m-broadcast').disabled = !(connected || (state.session === 'idle' && kissUp && c.kiss));
  $('m-broadcast').title = connected
    ? `Send a long message to ${state.peer}`
    : !c.kiss
      ? notAvailable()
      : kissUp
        ? 'Send an unconnected broadcast to ALL (via the VARA KISS port)'
        : 'Broadcast unavailable: no connected station and the VARA KISS port is not connected';
  applyViaCaps();
  $('m-sendfile').disabled = !connected || sending;
  $('m-sendfile').title = sending ? 'A file is already being sent' : 'Send a file to the connected station' + needLink;

  // file transfer progress
  const t = state.transfer;
  $('transfer').hidden = !t;
  if (t) {
    const pct = t.size ? Math.round((t.done / t.size) * 100) : 100;
    $('transfer-label').textContent = `${t.direction === 'tx' ? '↑' : '↓'} ${t.name} ${pct}%`;
    $('transfer-fill').style.width = `${pct}%`;
  }

  ui.message.disabled = !connected;
  ui.message.placeholder = connected ? `Message to ${state.peer}, then Enter` : '';

  document.title = connected ? `${appName} · ${state.peer}` : appName;

  if (ui.dlgConnect.open) syncConnectDialog();
}

function pad(n) { return String(n).padStart(2, '0'); }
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

  // A marker that arrived as a message/packet of its own (KISS broadcast or
  // data link): just the divider, no timestamp or callsign.
  if (entry.kind !== 'sys' && PAGE_MARK_RE.test(entry.text.trim())) {
    ui.screen.appendChild(pageBreak());
    if (nearBottom) ui.screen.scrollTop = ui.screen.scrollHeight;
    return;
  }

  const p = document.createElement('div');
  p.className = `line ${entry.kind}`;
  // Delivery results (server.js): ok = ✓ Delivered, fail = ✗ …, warn = ? no confirmation
  if (['ok', 'fail', 'warn'].includes(entry.tone)) p.classList.add(`tone-${entry.tone}`);

  const ts = document.createElement('span');
  ts.className = 'ts';
  ts.textContent = `[${fmtTime(entry.ts)}] `;
  p.appendChild(ts);

  if (entry.kind === 'sys') {
    // A received file's line carries its delivery id and file name (server.js
    // finishRxFile): the name becomes a link to the quick view.
    const at = entry.delivery && entry.fileName ? entry.text.indexOf(entry.fileName) : -1;
    if (at === -1) {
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
    // Pages inside one message ("page1\n---\npage2"): divider between them;
    // the line breaks around the marker are dropped, since the divider replaces them.
    entry.text.split(/\r?\n?^(?:---|\[PAGE\])$\r?\n?/m).forEach((part, i) => {
      if (i > 0) p.appendChild(pageBreak());
      if (part) p.appendChild(document.createTextNode(part));
    });
  }

  ui.screen.appendChild(p);
  while (ui.screen.children.length > 1000) ui.screen.firstChild.remove();
  if (nearBottom || entry.kind === 'tx') ui.screen.scrollTop = ui.screen.scrollHeight;
}

// ----------------------------------------------- message display look --
// Settings → Font Size / Colour. Applies to the message display only and is
// saved to settings.json (fontSize, colorTheme, customBg, customText).
// FONT_SIZES and the theme ids must match the lists in server.js.

const FONT_SIZES = [10, 11, 12, 14, 16, 18, 20];
const THEMES = [
  { id: 'black', name: 'Black', bg: '#000000', text: '#ffffff' },
  { id: 'white', name: 'White', bg: '#ffffff', text: '#000000' },
  { id: 'dark-green', name: 'Dark Green', bg: '#0d1a0d', text: '#00ff00' },
  { id: 'dark-blue', name: 'Dark Blue', bg: '#0a0a2e', text: '#00cfff' },
  { id: 'solarized-dark', name: 'Solarized Dark', bg: '#002b36', text: '#839496' },
  { id: 'monokai', name: 'Monokai', bg: '#272822', text: '#f8f8f2' },
  { id: 'dracula', name: 'Dracula', bg: '#282a36', text: '#f8f8f2' },
  { id: 'nord', name: 'Nord', bg: '#2e3440', text: '#d8dee9' },
  { id: 'gruvbox-dark', name: 'Gruvbox Dark', bg: '#282828', text: '#ebdbb2' },
];

function currentFontSize() {
  return FONT_SIZES.includes(Number(settings.fontSize)) ? Number(settings.fontSize) : 14;
}
function activeTheme() {
  if (settings.colorTheme === 'custom') return 'custom';
  return THEMES.some((t) => t.id === settings.colorTheme) ? settings.colorTheme : 'black';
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
function paintScreen(el, bg, text, size) {
  const light = luminance(bg) > 0.45;
  el.style.setProperty('--scr-bg', bg);
  el.style.setProperty('--scr-text', text);
  el.style.setProperty('--scr-tx', light ? '#c62828' : '#ff5c5c');
  el.style.setProperty('--scr-rx', light ? '#1b7a3d' : '#45d483');
  // Delivery-line colours: of a bright and a dark variant, whichever contrasts
  // more with this background (all built-in themes get at least 4.5:1).
  for (const [tone, bright, dark] of TONE_COLOURS) {
    el.style.setProperty(`--scr-${tone}`, contrast(bright, bg) >= contrast(dark, bg) ? bright : dark);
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
  const { bg, text } = currentColours();
  paintScreen(ui.screen, bg, text, currentFontSize());
  // Deliveries panel: same theme and status colours as the display, own (smaller) font size.
  paintScreen($('deliveries'), bg, text, 12);
  buildFontMenu();
  buildColourMenu();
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
  settingsMenu.hidden = false;
  $('m-settings').setAttribute('aria-expanded', 'true');
}
function closeMenus() {
  closeSubmenus();
  settingsMenu.hidden = true;
  $('m-settings').setAttribute('aria-expanded', 'false');
}

$('m-settings').addEventListener('click', () => (settingsMenu.hidden ? openMenu() : closeMenus()));
$('m-settings').addEventListener('keydown', (e) => {
  if (e.key === 'ArrowDown') { e.preventDefault(); openMenu(); settingsMenu.querySelector('button').focus(); }
});
$('mi-chat-setup').addEventListener('click', () => { closeMenus(); openChatSetup(); });
$('mi-chat-setup').addEventListener('mouseenter', () => closeSubmenus());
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
    .filter(Boolean);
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

// A click anywhere else, or leaving the window, closes the menu.
document.addEventListener('pointerdown', (e) => {
  if (!settingsMenu.hidden && !e.target.closest('.menu')) closeMenus();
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

function connectEvents() {
  const es = new EventSource('/api/events');

  es.addEventListener('init', (e) => {
    const data = JSON.parse(e.data);
    serverUp = true;
    state = data.state;
    settings = data.settings;
    if (data.appName) { appName = data.appName; applyAppName(); }
    applyDisplay();
    ui.screen.replaceChildren();
    data.log.forEach(appendLine);
    deliveries = new Map((data.deliveries || []).map((d) => [d.id, d]));
    renderDeliveries();
    applyDeliveriesLayout();
    renderState();
    ui.screen.scrollTop = ui.screen.scrollHeight;
    loadHeard(); // (re)sync after a reconnect: 'heard' events may have been missed
  });
  es.addEventListener('state', (e) => {
    const was = state.session;
    state = JSON.parse(e.data);
    renderState();
    // New link (incoming or outgoing): put the cursor in the message box.
    if (was !== 'connected' && state.session === 'connected' && !document.querySelector('dialog[open]')) {
      ui.message.focus();
    }
  });
  es.addEventListener('log', (e) => appendLine(JSON.parse(e.data)));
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
    renderDelivery(d);
  });
  es.addEventListener('clear', () => ui.screen.replaceChildren());
  es.addEventListener('heard', (e) => { heard = JSON.parse(e.data); if (dlgHeard.open) renderHeard(); });
  es.onerror = () => { serverUp = false; renderState(); };
}

// ------------------------------------------------------------ dialogs --

document.querySelectorAll('[data-close]').forEach((b) =>
  b.addEventListener('click', () => b.closest('dialog').close()));

// Connect / Disconnect
function syncConnectDialog() {
  const idle = state.session === 'idle';
  $('connect-idle').hidden = !idle;
  $('btn-connect').hidden = !idle;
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

function buildRecentPaths() {
  const list = recentPaths();
  const sel = $('recent-path');
  const keep = sel.value;
  sel.replaceChildren(
    new Option('', ''),
    ...list.map((p, i) => new Option(
      p.vias.length ? `${p.target} via ${p.vias.join(', ')}` : `${p.target} (direct)`, String(i))),
  );
  sel.value = keep && Number(keep) < list.length ? keep : '';
  $('recent-row').hidden = list.length === 0;
}

$('recent-path').addEventListener('change', () => {
  const p = recentPaths()[Number($('recent-path').value)];
  if (!$('recent-path').value || !p) return;
  $('target').value = p.target;
  setConnectVias(p.vias[0] || '', p.vias[1] || '');
  $('connect-error').hidden = true;
});

// Fills Via 1 / Via 2. If the modem can't connect via digipeaters, the path is
// dropped (the call goes direct) and a one-line note says so.
function setConnectVias(via1, via2) {
  const vias = [via1, via2].filter(Boolean);
  const drop = vias.length > 0 && !caps().via;
  $('via1').value = drop ? '' : via1;
  $('via2').value = drop ? '' : via2;
  $('connect-note').textContent = drop ? `Via ${vias.join(', ')} dropped: ${notAvailable()}` : '';
  $('connect-note').hidden = !drop;
}

function openConnect({ callsign = '', via1 = '', via2 = '' } = {}) {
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

$('m-connect').addEventListener('click', () => openConnect());

// Heard stations (server keeps the list; live updates via the 'heard' event)
let heard = [];
let heardTimer = null;
const dlgHeard = $('dlg-heard');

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

function renderHeard() {
  const td = (text, className) => Object.assign(document.createElement('td'), { textContent: text, className });
  $('heard-body').replaceChildren(...heard.map((h) => {
    const tr = document.createElement('tr');
    tr.tabIndex = 0;
    tr.title = [h.lastInfo, `First heard ${new Date(h.firstHeard).toLocaleString()}`].filter(Boolean).join('\n');
    tr.append(
      td(h.callsign, 'call'),
      td(ago(h.lastHeard), 'when'),
      // h.path is the return path; show it in the order the frame arrived.
      td(h.path.length ? [...h.path].reverse().join(' → ') : 'direct', 'via'),
      td(String(h.count), 'num'),
    );
    const pick = () => {
      dlgHeard.close();
      openConnect({ callsign: h.callsign, via1: h.path[0] || '', via2: h.path[1] || '' });
    };
    tr.addEventListener('click', pick);
    tr.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(); } });
    return tr;
  }));
  $('heard-empty').hidden = heard.length > 0;
  $('heard-hint').hidden = heard.length === 0;
  $('heard-body').closest('table').hidden = heard.length === 0;
}

function loadHeard() {
  return api('/api/heard').then((list) => { heard = list; renderHeard(); }).catch(() => {});
}

$('m-heard').addEventListener('click', () => {
  renderHeard();
  loadHeard();
  dlgHeard.showModal();
  clearInterval(heardTimer);
  heardTimer = setInterval(renderHeard, 30000); // keep "x min ago" current
});
dlgHeard.addEventListener('close', () => { clearInterval(heardTimer); heardTimer = null; });

$('form-connect').addEventListener('submit', async (e) => {
  e.preventDefault();
  const callsign = $('target').value.trim().toUpperCase();
  if (!callsign) return $('target').focus();
  const via = caps().via;
  const via1 = via ? $('via1').value.trim().toUpperCase() : '';
  const via2 = via ? $('via2').value.trim().toUpperCase() : '';
  try {
    await api('/api/connect', { callsign, via1, via2 });
    ui.dlgConnect.close();
    ui.message.focus();
  } catch (err) {
    $('connect-error').textContent = err.message;
    $('connect-error').hidden = false;
  }
});

$('btn-disconnect').addEventListener('click', async () => {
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

// Settings → Chat Setup...
function openChatSetup() {
  const f = $('form-settings').elements;
  f.callsign.value = settings.callsign || '';
  f.varaHost.value = settings.varaHost || '127.0.0.1';
  f.varaCmdPort.value = settings.varaCmdPort || 8300;
  f.varaDataPort.value = settings.varaDataPort || 8301;
  f.listen.checked = settings.listen !== false;
  f.downloadDir.value = settings.downloadDir || 'C:\\VARA FM';
  f.autoDisconnectAfterFile.checked = !!settings.autoDisconnectAfterFile;
  f.varaMode.value = settings.varaMode || 'VARA FM';
  f.modem.value = settings.modem || 'auto';
  f.kissHost.value = settings.kissHost || 'localhost';
  f.kissPort.value = settings.kissPort || 8100;
  f.saveLog.checked = settings.saveLog !== false;
  updateLogPath();
  $('settings-error').hidden = true;
  ui.dlgSettings.showModal();
}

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
      varaMode: f.varaMode.value,
      modem: f.modem.value,
      kissHost: f.kissHost.value,
      kissPort: Number(f.kissPort.value),
      saveLog: f.saveLog.checked,
    });
    ui.dlgSettings.close();
  } catch (err) {
    $('settings-error').textContent = err.message;
    $('settings-error').hidden = false;
  }
});

// "Change…" — native Windows folder picker (opened by the server); fills the
// field only. The user still clicks Save to apply.
$('btn-pick-folder').addEventListener('click', async () => {
  const btn = $('btn-pick-folder');
  const field = $('form-settings').elements.downloadDir;
  btn.disabled = true;
  btn.textContent = 'Choosing…';
  $('settings-error').hidden = true;
  try {
    const msg = await api('/api/pick-folder', { current: field.value });
    if (msg.type === 'folder-picked' && msg.path) { field.value = msg.path; updateLogPath(); }
  } catch (err) {
    $('settings-error').textContent = err.message;
    $('settings-error').hidden = false;
  } finally {
    btn.disabled = false;
    btn.textContent = 'Change…';
  }
});

// CQ
$('m-cq').addEventListener('click', () => api('/api/cq', {}).catch((err) => toast(err.message)));

// Broadcast (page count mirrors the server's paginate(): ≤500 chars, break at a nearby space)
function countPages(text) {
  let rest = text.replace(/\r\n?/g, '\n').trim();
  let pages = 0;
  while (rest.length > 500) {
    let cut = Math.max(rest.lastIndexOf(' ', 500), rest.lastIndexOf('\n', 500));
    if (cut < 400) cut = 500;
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
    $('bc-count').textContent = 'Each line is sent as its own packet.';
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
  const via1 = $('bc-via1').value.trim().toUpperCase();
  const via2 = $('bc-via2').value.trim().toUpperCase();
  if (caps().via) saveBroadcastVias(); // disabled (emptied) fields must not wipe the saved Vias
  try {
    await api('/api/broadcast', { text: $('bc-text').value, via1, via2 });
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
  // Rough on-air time: VARA FM narrow ≈ 1.5 KB/s at best, often much less.
  const mins = Math.max(1, Math.round(file.size / 1500 / 60));
  $('sf-info').textContent = tooBig
    ? `${fmtBytes(file.size)}: too large (max 1 MB)`
    : `${fmtBytes(file.size)}, at least ~${mins} min on air`;
  $('sf-send').disabled = tooBig || file.size === 0;
});

$('m-sendfile').addEventListener('click', () => {
  $('form-sendfile').reset();
  $('sf-info').textContent = '';
  $('sf-error').hidden = true;
  $('sf-send').disabled = true;
  $('dlg-sendfile').showModal();
});

$('form-sendfile').addEventListener('submit', async (e) => {
  e.preventDefault();
  const file = $('sf-file').files[0];
  if (!file) return;
  $('sf-send').disabled = true;
  try {
    // Under Electron the preload reveals the file's path, so the Deliveries
    // panel can show the sent copy; in a browser it stays unknown.
    const localPath = (window.ortooHost && window.ortooHost.pathForFile(file)) || '';
    const res = await fetch('/api/sendfile', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/octet-stream',
        'X-Filename': encodeURIComponent(file.name),
        'X-Filepath': encodeURIComponent(localPath),
      },
      body: file,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    $('dlg-sendfile').close();
  } catch (err) {
    $('sf-error').textContent = err.message;
    $('sf-error').hidden = false;
    $('sf-send').disabled = false;
  }
});

// Stop / Clear / Help
$('m-stop').addEventListener('click', () => api('/api/abort', {}).catch((err) => toast(err.message)));
$('m-clear').addEventListener('click', () => api('/api/clear', {}).catch((err) => toast(err.message)));
$('m-help').addEventListener('click', () => ui.dlgHelp.showModal());

// --------------------------------------------------------- Deliveries --
//
// Every file sent and received today with its confirmation status
// (server.js + deliveries.js). One row per entry, newest first; a 'delivery'
// event updates its row in place. Status text and tone come from the server.

let deliveries = new Map(); // id → entry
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

function renderDelivery(d) {
  let tr = dlBody.querySelector(`tr[data-id="${CSS.escape(d.id)}"]`);
  if (!tr) {
    tr = document.createElement('tr');
    tr.dataset.id = d.id;
    // Newest first: insert before the first row that is older.
    const next = [...dlBody.children].find((r) => (deliveries.get(r.dataset.id) || {}).ts < d.ts);
    dlBody.insertBefore(tr, next || null);
  }
  const cell = (cls, content) => {
    const td = document.createElement('td');
    td.className = cls;
    if (content instanceof Node) td.append(content); else td.textContent = content ?? '';
    return td;
  };
  const file = cell('file', d.path ? fileLink(d.name, d.id) : d.name);
  file.title = d.path ? `${d.name}\n${d.path}` : d.name;
  const act = cell('act', '');
  if (d.dir === 'rx' && d.path) {
    const b = Object.assign(document.createElement('button'), { type: 'button', textContent: 'Open folder', title: d.path });
    b.addEventListener('click', () => openFolder(d.id));
    act.append(b);
  }
  tr.replaceChildren(
    cell('time', fmtClock(d.ts)),
    cell(`dir ${d.dir}`, d.dir === 'tx' ? '↑ Sent' : '↓ Received'),
    cell('peer', d.peer || ''),
    file,
    cell('num', d.size == null ? '' : fmtBytes(d.size)),
    cell(`status tone-${d.tone || 'pending'}`, d.text),
    act,
  );
  renderDeliverySummary();
}

function renderDeliveries() {
  dlBody.replaceChildren();
  [...deliveries.values()].sort((a, b) => b.ts - a.ts).forEach(renderDelivery);
  renderDeliverySummary();
}

// "Sent 5 · ✓ 4 · ✗ 0 · ? 1 · Received 3"
function renderDeliverySummary() {
  const all = [...deliveries.values()];
  const sent = all.filter((d) => d.dir === 'tx');
  const n = (tone) => sent.filter((d) => d.tone === tone).length;
  $('dl-summary').textContent = `Sent ${sent.length} · ✓ ${n('ok')} · ✗ ${n('fail')} · ? ${n('warn')} · Received ${all.length - sent.length}`;
  $('dl-empty').hidden = all.length > 0;
}

// Shown/hidden and width come from settings.json (showDeliveries, deliveriesWidth).
function applyDeliveriesLayout() {
  const show = !!settings.showDeliveries;
  dlPanel.hidden = !show;
  dlSplitter.hidden = !show;
  $('m-deliveries').classList.toggle('active', show);
  $('m-deliveries').setAttribute('aria-pressed', String(show));
  if (settings.deliveriesWidth && !dlSplitter.classList.contains('dragging')) dlPanel.style.width = `${settings.deliveriesWidth}px`;
}

function setDeliveriesShown(show) {
  settings = { ...settings, showDeliveries: show };
  applyDeliveriesLayout();
  api('/api/settings', { showDeliveries: show }).catch((err) => toast(`Could not save: ${err.message}`));
}

$('m-deliveries').addEventListener('click', () => setDeliveriesShown(!settings.showDeliveries));
$('dl-close').addEventListener('click', () => setDeliveriesShown(false));

// Drag the splitter to resize; the width is saved when the drag ends.
dlSplitter.addEventListener('pointerdown', (e) => {
  e.preventDefault();
  dlSplitter.setPointerCapture(e.pointerId);
  dlSplitter.classList.add('dragging');
  const startX = e.clientX;
  const startW = dlPanel.getBoundingClientRect().width;
  const move = (ev) => { dlPanel.style.width = `${Math.max(240, startW + (startX - ev.clientX))}px`; };
  const up = () => {
    dlSplitter.removeEventListener('pointermove', move);
    dlSplitter.classList.remove('dragging');
    const w = Math.round(dlPanel.getBoundingClientRect().width);
    settings = { ...settings, deliveriesWidth: w };
    api('/api/settings', { deliveriesWidth: w }).catch((err) => toast(`Could not save: ${err.message}`));
  };
  dlSplitter.addEventListener('pointermove', move);
  dlSplitter.addEventListener('pointerup', up, { once: true });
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

async function openView(id) {
  let v;
  try {
    v = await api(`/api/deliveries/view?id=${encodeURIComponent(id)}`);
  } catch (err) {
    return toast(err.message);
  }
  const d = deliveries.get(id);
  $('view-title').textContent = v.name;
  $('view-meta').textContent = `${v.path} · ${fmtBytes(v.size)}${v.truncated ? ' · first 2 MB shown' : ''}`;
  const pre = $('view-body');
  pre.replaceChildren();
  if (v.binary) {
    pre.textContent = 'Binary file: no preview. Use Open folder to open it.';
  } else if (/\.json$/i.test(v.name) && !v.truncated) {
    try { renderJson(pre, JSON.parse(v.text)); } catch (err) {
      pre.textContent = `(Not valid JSON: ${err.message})\n\n${v.text}`;
    }
  } else {
    pre.textContent = v.text;
  }
  pre.scrollTop = 0;
  const folder = $('view-folder');
  folder.hidden = !d || d.dir !== 'rx';
  folder.onclick = () => openFolder(id);
  $('dlg-view').showModal();
}

// --------------------------------------------------------------- send --

$('form-send').addEventListener('submit', async (e) => {
  e.preventDefault();
  const text = ui.message.value.trim();
  if (!text) return;
  try {
    await api('/api/send', { text });
    ui.message.value = '';
  } catch (err) {
    toast(err.message);
  }
  ui.message.focus();
});

applyDisplay();
renderState();
connectEvents();
