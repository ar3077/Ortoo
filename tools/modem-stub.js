// modem-stub.js - stands in for bin\ortoo-modem.ps1 in modemoff-test.js (ORTOO_MODEM_CMD): run as
//   node modem-stub.js -File <ps1> -Off|-On -Id <id>
// It records its arguments (one JSON line in ORTOO_MODEM_STUB_LOG) and, as the script does, writes
// <data>\modem-power.json { id, op, code, summary, details, at } (the data folder: ORTOO_SETTINGS's).
// What it answers: ORTOO_MODEM_STUB_PLAN, a JSON file { off: { code, summary, details, delayMs,
// silent }, on: { ... } } read at each run (silent: writes nothing, as a script that hangs).
'use strict';

const fs = require('fs');
const path = require('path');

const argv = process.argv.slice(2);
const op = argv.includes('-Off') ? 'off' : argv.includes('-On') ? 'on' : '';
const id = argv[argv.indexOf('-Id') + 1] || '';
if (process.env.ORTOO_MODEM_STUB_LOG) fs.appendFileSync(process.env.ORTOO_MODEM_STUB_LOG, JSON.stringify({ at: Date.now(), argv }) + '\n');
let plan = {};
try { plan = JSON.parse(fs.readFileSync(process.env.ORTOO_MODEM_STUB_PLAN, 'utf8'))[op] || {}; } catch { /* no plan: success */ }
if (plan.silent) process.exit(0);
setTimeout(() => {
  const out = path.join(path.dirname(process.env.ORTOO_SETTINGS), 'modem-power.json');
  const body = { id, op, code: plan.code || 0, summary: plan.summary || (op === 'off' ? 'modem: Ctrl+C sent; exited, released PTT.' : 'modem: started.'), details: plan.details || [], at: new Date().toISOString() };
  fs.writeFileSync(out, JSON.stringify(body));
}, plan.delayMs || 200);
