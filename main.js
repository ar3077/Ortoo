// Ortoo — Electron entry point.
// Starts server.js as a child process, opens a window on http://localhost:<port>,
// and shuts the server down when the app quits.

'use strict';

const { app, BrowserWindow, Tray, Menu, nativeImage, dialog, shell, ipcMain } = require('electron');
const { fork } = require('child_process');
const http = require('http');
const path = require('path');
const fs = require('fs');

const pkg = require('./package.json');
// The app's display name lives in ONE place: productName in package.json.
const APP_NAME = pkg.productName;
const APP_TITLE = `${APP_NAME} v${pkg.version}`;
const ICON_PATH = path.join(__dirname, 'assets', process.platform === 'win32' ? 'icon.ico' : 'icon.png');
const SERVER_READY_TIMEOUT_MS = 15000;
const HTTP_CHECK_TIMEOUT_MS = 5000;
const PAGE_LOAD_RETRIES = 3;

let mainWindow = null;
let tray = null;
let serverProc = null;
let serverPort = 3000;
let quitting = false;
let relayQueued = 0; // store-and-forward items not yet delivered (server's 'relayQueue' messages)

// ------------------------------------------------------------ safety nets --

// IPC to a server process that has already exited fails *asynchronously*
// (EPIPE / ERR_IPC_CHANNEL_CLOSED) — try/catch around send() can't catch it.
const isIpcGone = (err) => err && ['EPIPE', 'ERR_IPC_CHANNEL_CLOSED', 'ECONNRESET'].includes(err.code);

// A packaged GUI app on Windows may have no usable stdout/stderr.
for (const s of [process.stdout, process.stderr]) s.on('error', () => {});
function log(line) { try { process.stdout.write(line); } catch { /* no console */ } }

// Last resort: never show Electron's raw "JavaScript error in the main process".
process.on('uncaughtException', (err) => {
  if (isIpcGone(err)) { log(`[main] ignored: ${err.code} talking to server process\n`); return; }
  log(`[main] unexpected error: ${err && err.stack}\n`);
  fatal(`${APP_NAME} ran into an unexpected problem`, String((err && err.message) || err));
});
process.on('unhandledRejection', (err) => {
  log(`[main] unhandled rejection: ${err && err.stack}\n`);
});

let fatalShown = false;
function fatal(title, message) {
  if (fatalShown) return;
  fatalShown = true;
  quitting = true;
  try { dialog.showErrorBox(title, `${message}\n\n${APP_NAME} will now close.`); } catch { /* app not ready */ }
  quitApp(1);
}

// Only one copy of the app may run — a second launch focuses the first.
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', showWindow);
  app.whenReady().then(start);
}

// ---------------------------------------------------------------- settings --

// In development, use the project's settings.json (your working settings,
// shared with `node server.js`).
// When installed, the app folder is read-only, so settings live in
// %APPDATA%\<productName>\settings.json (e.g. %APPDATA%\Ortoo), seeded on first run from the bundled
// settings.default.json (clean N0CALL defaults — the personal settings.json is
// never packaged).
function resolveSettingsPath() {
  if (!app.isPackaged) return path.join(__dirname, 'settings.json');

  const userFile = path.join(app.getPath('userData'), 'settings.json');
  if (!fs.existsSync(userFile)) {
    fs.mkdirSync(path.dirname(userFile), { recursive: true });
    try { fs.copyFileSync(path.join(__dirname, 'settings.default.json'), userFile); } catch { /* server falls back to defaults */ }
  }
  return userFile;
}

// The port to *try first*; server.js moves up (3001, 3002, …) if it's taken
// and reports the port it actually got.
function readPort(settingsPath) {
  try {
    const n = Number(JSON.parse(fs.readFileSync(settingsPath, 'utf8')).httpPort);
    return Number.isInteger(n) && n > 0 ? n : 3000;
  } catch {
    return 3000;
  }
}

// ------------------------------------------------------------------ server --

// Windows' Documents folder (wherever it has been moved, e.g. OneDrive), for
// server.js's default received-files folder; '' lets server.js use the one
// under the user profile.
function documentsDir() {
  try { return app.getPath('documents'); } catch { return ''; }
}

// Starts server.js and resolves once it is listening AND answering HTTP.
// server.js picks the port itself (3000, then 3001, 3002, … if busy) and
// reports it in its "ready" message.
function startServer() {
  const settingsPath = resolveSettingsPath();
  const firstPort = readPort(settingsPath);

  return new Promise((resolve, reject) => {
    let settled = false;
    const done = (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err) reject(err); else resolve();
    };
    const timer = setTimeout(() => done(new Error(`The ${APP_NAME} server did not start in time.`)), SERVER_READY_TIMEOUT_MS);

    let proc;
    try {
      // fork() runs the script with Electron's bundled Node runtime, so
      // the installed app does not need Node.js on the user's machine.
      proc = fork(path.join(__dirname, 'server.js'), [], {
        env: { ...process.env, ORTOO_SETTINGS: settingsPath, PORT: String(firstPort), ORTOO_DOCUMENTS: documentsDir() },
        stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      });
    } catch (err) {
      return done(new Error(`Could not start the ${APP_NAME} server: ${err.message}`));
    }
    serverProc = proc;

    let lastServerError = '';
    proc.stdout.on('data', (d) => log(`[server] ${d}`));
    proc.stderr.on('data', (d) => { lastServerError = String(d).trim(); log(`[server] ${d}`); });

    // Async IPC failures and spawn failures arrive here, not as exceptions.
    proc.on('error', (err) => {
      log(`[main] server process error: ${err.code || ''} ${err.message}\n`);
      if (!isIpcGone(err)) done(new Error(`The ${APP_NAME} server failed: ${err.message}`));
    });

    proc.on('message', (msg) => {
      if (!msg) return;
      if (msg.type === 'ready') {
        serverPort = msg.port; // the free port the server actually found
        // "ready" means listening; also confirm it answers before loading the page.
        waitForHttp(serverPort, HTTP_CHECK_TIMEOUT_MS)
          .then(() => done())
          .catch(() => done(new Error(`The ${APP_NAME} server started on port ${serverPort} but is not responding.`)));
      }
      if (msg.type === 'error') done(new Error(msg.message));
      if (msg.type === 'relayQueue') relayQueued = Number(msg.n) || 0;
    });

    proc.on('exit', (code, signal) => {
      if (serverProc === proc) serverProc = null;
      if (quitting) return;
      const why = `The ${APP_NAME} server stopped unexpectedly (${signal || `code ${code}`}).`
        + (lastServerError ? `\n\n${lastServerError}` : '');
      if (!settled) done(new Error(why));   // during startup: start() shows the error
      else fatal(APP_NAME, why);          // after startup: tell the user and close
    });
  });
}

// Poll GET /api/state until the server answers 200 or the time runs out.
function waitForHttp(port, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    const attempt = () => {
      const req = http.get({ host: '127.0.0.1', port, path: '/api/state', timeout: 1000 }, (res) => {
        res.resume();
        if (res.statusCode === 200) return resolve();
        retry();
      });
      req.on('timeout', () => req.destroy());
      req.on('error', retry);
    };
    const retry = () => (Date.now() > deadline ? reject(new Error('timeout')) : setTimeout(attempt, 200));
    attempt();
  });
}

// Ask the server to shut down; never throws, even if it has already exited.
function stopServer() {
  return new Promise((resolve) => {
    const proc = serverProc;
    if (!proc || proc.exitCode !== null || proc.signalCode !== null) { serverProc = null; return resolve(); }
    const finish = () => { clearTimeout(killTimer); resolve(); };
    const killTimer = setTimeout(() => { try { proc.kill(); } catch { /* gone */ } resolve(); }, 2000);
    proc.once('exit', finish);
    if (!proc.connected) { try { proc.kill(); } catch { /* gone */ } return; }
    try {
      // The callback receives async IPC errors (EPIPE) instead of them being thrown.
      proc.send({ type: 'shutdown' }, (err) => { if (err) { try { proc.kill(); } catch { /* gone */ } } });
    } catch {
      try { proc.kill(); } catch { /* gone */ }
    }
  });
}

// ------------------------------------------------------------------ window --

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 940,
    height: 700,
    center: true,
    title: APP_TITLE,
    show: false,
    autoHideMenuBar: true,
    icon: ICON_PATH,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      preload: path.join(__dirname, 'preload.js'), // path of a file picked in Send File
    },
  });

  // Keep "<productName> v<version>" (from package.json) instead of the page's <title>.
  mainWindow.on('page-title-updated', (e) => e.preventDefault());

  // Open any external links in the default browser, not inside the app.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: 'deny' };
  });

  mainWindow.once('ready-to-show', () => mainWindow.show());
  mainWindow.on('close', (e) => {
    if (!quitStarted && !confirmCloseWithQueue()) { e.preventDefault(); return; }
    quitting = true;
  });
  mainWindow.on('closed', () => { mainWindow = null; quitApp(); });

  // 127.0.0.1, not "localhost": the server listens on IPv4 only, and on some
  // PCs "localhost" resolves to IPv6 (::1) first.
  const url = `http://127.0.0.1:${serverPort}`;
  let tries = 0;
  mainWindow.webContents.on('did-fail-load', (_e, code, desc, failedUrl, isMainFrame) => {
    if (!isMainFrame || quitting) return;
    if (++tries <= PAGE_LOAD_RETRIES) {
      log(`[main] page load failed (${desc}), retry ${tries}/${PAGE_LOAD_RETRIES}\n`);
      setTimeout(() => mainWindow && mainWindow.loadURL(url), 1000);
    } else {
      fatal(`${APP_NAME} could not open`, `The ${APP_NAME} window could not load ${failedUrl} (${desc}).`);
    }
  });
  mainWindow.loadURL(url).catch(() => { /* reported via did-fail-load */ });
}

// Relayed files still queued (store-and-forward): ask before closing. They
// are kept on disk and resume at the next start. true = go ahead and close.
function confirmCloseWithQueue() {
  if (relayQueued <= 0) return true;
  const options = {
    type: 'warning',
    title: APP_NAME,
    message: `${relayQueued} relayed file(s) not yet delivered. Close anyway? They will resume next time ${APP_NAME} starts.`,
    buttons: ['Close anyway', 'Cancel'],
    defaultId: 1,
    cancelId: 1,
    noLink: true,
  };
  const choice = mainWindow && !mainWindow.isDestroyed()
    ? dialog.showMessageBoxSync(mainWindow, options)
    : dialog.showMessageBoxSync(options);
  return choice === 0;
}

function showWindow() {
  if (!mainWindow) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

// ------------------------------------------------------------ folder picker --

// Settings > "Save received files to" > Change…: Electron's own folder dialog,
// modal to the main window, so it always opens in front of it (the server's
// PowerShell picker is for the browser / `node server.js` only). Resolves the
// chosen folder, or null if cancelled. Only the main window may ask.
ipcMain.handle('pick-folder', async (event, current) => {
  if (!mainWindow || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents) return null;
  const start = typeof current === 'string' && current && fs.existsSync(current) ? current : undefined;
  showWindow();
  const r = await dialog.showOpenDialog(mainWindow, {
    title: `Choose where ${APP_NAME} saves received files`,
    defaultPath: start,
    properties: ['openDirectory', 'createDirectory'],
  });
  return r.canceled || !r.filePaths.length ? null : r.filePaths[0];
});

// -------------------------------------------------------------------- tray --

async function createTray() {
  // The app icon (assets/icon.ico); fall back to the executable's own icon.
  let icon = nativeImage.createFromPath(ICON_PATH);
  if (icon.isEmpty()) {
    try { icon = await app.getFileIcon(process.execPath, { size: 'small' }); } catch { icon = nativeImage.createEmpty(); }
  }

  tray = new Tray(icon);
  tray.setToolTip(APP_TITLE);
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Show', click: showWindow },
    { type: 'separator' },
    { label: 'Quit', click: () => { if (confirmCloseWithQueue()) quitApp(); } },
  ]));
  tray.on('click', showWindow);
}

// --------------------------------------------------------------- lifecycle --

async function start() {
  try {
    await startServer(); // resolves only once the server answers HTTP
  } catch (err) {
    fatal(`${APP_NAME} could not start`, err.message);
    return;
  }
  createWindow();
  try { await createTray(); } catch (err) { log(`[main] tray unavailable: ${err.message}\n`); }
}

let quitStarted = false;
async function quitApp(exitCode = 0) {
  if (quitStarted) return;
  quitStarted = true;
  quitting = true;
  try { if (tray) { tray.destroy(); tray = null; } } catch { /* already gone */ }
  try { if (mainWindow) mainWindow.destroy(); } catch { /* already gone */ }
  await stopServer();
  app.exit(typeof exitCode === 'number' ? exitCode : 0);
}

app.on('window-all-closed', quitApp);
app.on('before-quit', (e) => {
  if (!quitStarted) { e.preventDefault(); quitApp(); }
});
