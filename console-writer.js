// console-writer.js — the server's console output (console.log / info / warn /
// error) written by a worker thread, so a blocked console never stops the
// server. On Windows a console write blocks while the console is in Select mode
// (a click in a conhost window) and a pipe write blocks while nobody reads the
// pipe (a parent that stopped reading); Node makes both blocking for stdout and stderr.
//
// The worker opens its own handle on fd 1 / fd 2: a console gets the text via
// tty.WriteStream (WriteConsoleW: "→ … é" shown right, checked in conhost and
// Windows Terminal), a pipe or file via fs.writeSync. Only the worker waits.
//
// The lines wait in the main thread, in order, one batch at a time with the
// worker. Above maxLines / maxBytes waiting, the oldest are dropped and the next
// batch starts with "[console: N lines not shown – see <note>]". The console
// is best effort: the log files (written by the server itself) have every line.
// flushSync() at exit waits (at most timeoutMs) until the worker has written
// everything handed over. If the worker can't start, the console is written
// directly, as before.

'use strict';

const util = require('util');
const { Worker } = require('worker_threads');

const WORKER_SRC = `
'use strict';
const { parentPort, workerData } = require('worker_threads');
const fs = require('fs');
const tty = require('tty');
const written = new Int32Array(workerData.sab);
const ttys = {};
function ttyFor(fd) {
  if (ttys[fd] !== undefined) return ttys[fd];
  let s = null;
  try { if (tty.isatty(fd)) { s = new tty.WriteStream(fd); s.on('error', () => {}); } } catch { s = null; }
  ttys[fd] = s;
  return s;
}
const writeText = (fd, text) => new Promise((resolve) => {
  const s = ttyFor(fd);
  if (s) { s.write(text, () => resolve()); return; }
  try { fs.writeSync(fd, text); } catch { /* closed or gone: best effort */ }
  resolve();
});
// One batch after another: a batch posted while one is being written (at exit)
// must not start in its gaps.
let chain = Promise.resolve();
parentPort.on('message', (batch) => { chain = chain.then(() => writeBatch(batch)); });
async function writeBatch(batch) {
  // Consecutive lines for the same fd in one write.
  for (let i = 0; i < batch.length;) {
    const fd = batch[i][0];
    let text = '';
    let j = i;
    for (; j < batch.length && batch[j][0] === fd; j++) text += batch[j][1];
    await writeText(fd, text);
    Atomics.add(written, 0, j - i);
    Atomics.notify(written, 0);
    i = j;
  }
  parentPort.postMessage(batch.length);
}
`;

function createConsoleWriter({ maxLines = 5000, maxBytes = 2 * 1024 * 1024, batchLines = 200 } = {}) {
  const direct = { log: console.log, info: console.info, warn: console.warn, error: console.error };
  const queue = []; // [fd, text]
  let queueBytes = 0;
  let dropped = 0;
  let inFlight = 0;
  let posted = 0;
  let note = 'the debug log';
  let worker = null;
  let written = null;

  try {
    const sab = new SharedArrayBuffer(4);
    written = new Int32Array(sab);
    worker = new Worker(WORKER_SRC, { eval: true, workerData: { sab } });
    worker.unref();
    worker.on('message', (n) => { inFlight -= n; pump(); });
    worker.on('error', (err) => goDirect(`console writer stopped: ${err.message}`));
  } catch (err) {
    worker = null;
    direct.error(`[console] no console writer thread (${err.message}): writing directly`);
  }

  function marker() {
    const n = dropped;
    dropped = 0;
    return [1, `[console: ${n} line${n === 1 ? '' : 's'} not shown – see ${note}]\n`];
  }

  function take(max) {
    const batch = [];
    if (dropped) batch.push(marker());
    while (queue.length && batch.length < max) {
      const it = queue.shift();
      queueBytes -= it[1].length;
      batch.push(it);
    }
    return batch;
  }

  function pump() {
    if (!worker || inFlight || (!queue.length && !dropped)) return;
    const batch = take(batchLines);
    inFlight = batch.length;
    posted += batch.length;
    worker.postMessage(batch);
  }

  // The worker is gone: what is still waiting goes out directly.
  function goDirect(why) {
    if (!worker) return;
    worker = null;
    const rest = take(Infinity);
    for (const [fd, text] of rest) { try { (fd === 2 ? process.stderr : process.stdout).write(text); } catch { /* no console */ } }
    direct.error(`[console] ${why}: writing directly`);
  }

  function write(fd, text) {
    if (!worker) { try { (fd === 2 ? process.stderr : process.stdout).write(text); } catch { /* no console */ } return; }
    queue.push([fd, text]);
    queueBytes += text.length;
    while (queue.length > maxLines || queueBytes > maxBytes) {
      const it = queue.shift();
      queueBytes -= it[1].length;
      dropped++;
    }
    pump();
  }

  // At exit: hand over everything and wait until it is written (at most timeoutMs).
  function flushSync(timeoutMs = 1000) {
    if (!worker) return true;
    if (queue.length || dropped) {
      const batch = take(Infinity);
      inFlight += batch.length;
      posted += batch.length;
      worker.postMessage(batch);
    }
    const end = Date.now() + timeoutMs;
    for (;;) {
      const done = Atomics.load(written, 0);
      if (done >= posted) return true;
      const left = end - Date.now();
      if (left <= 0) return false;
      Atomics.wait(written, 0, done, left);
    }
  }

  const line = (...a) => `${util.format(...a)}\n`;
  console.log = (...a) => write(1, line(...a));
  console.info = (...a) => write(1, line(...a));
  console.warn = (...a) => write(2, line(...a));
  console.error = (...a) => write(2, line(...a));

  return {
    write,
    flushSync,
    setNote: (n) => { note = n; },
    threaded: () => !!worker,
  };
}

module.exports = { createConsoleWriter };
