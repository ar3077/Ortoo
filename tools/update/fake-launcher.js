// fake-launcher.js — run by Ortoo in place of PowerShell and bin\ortoo-update.ps1 when
// ORTOO_UPDATE_CMD names it (update-test.js, update-ui-test.js): it gets the same arguments
//
//   node fake-launcher.js -File <data>\updates\ortoo-update.ps1 -Setup <exe> -Version <v>
//        -Data <data> -App <app> -From <v>
//
// and records them, with ORTOO_SETTINGS, in <data>\updates\launcher-args.json (and one line per
// run in launcher-runs.txt). It runs no
// Setup and starts nothing. With ORTOO_FAKE_SETUP_EXIT set (in Ortoo's environment, which it
// inherits) it then writes <data>\updates\result.json as the real launcher does after Setup:
// { version, from, exit, at, log }, ORTOO_FAKE_SETUP_DELAY_MS (default 300) later.

'use strict';

const fs = require('fs');
const path = require('path');

const argv = process.argv.slice(2);
const arg = (name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };
const data = arg('-Data');
const updates = path.join(data, 'updates');
fs.mkdirSync(updates, { recursive: true });
fs.writeFileSync(path.join(updates, 'launcher-args.json'), JSON.stringify({ argv, settings: process.env.ORTOO_SETTINGS || null, at: Date.now() }, null, 2));
fs.appendFileSync(path.join(updates, 'launcher-runs.txt'), `${Date.now()}\n`); // one line per run

const exit = process.env.ORTOO_FAKE_SETUP_EXIT;
if (exit !== undefined && exit !== '') {
  setTimeout(() => {
    const version = arg('-Version');
    fs.writeFileSync(path.join(updates, 'result.json'), JSON.stringify({
      version, from: arg('-From'), exit: Number(exit), at: new Date().toISOString(), log: path.join(updates, `setup-${version}.log`),
    }));
  }, Number(process.env.ORTOO_FAKE_SETUP_DELAY_MS || 300));
}
