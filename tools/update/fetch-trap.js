// fetch-trap.js - tests only (tools/forms-update-ui-test.js "help-check"). Loaded into an Ortoo
// with NODE_OPTIONS=--require <this file>: a fetch to anything but 127.0.0.1 or localhost is not
// sent. Its URL is added to the file named by ORTOO_TEST_FETCH_TRAP (one a line) and the fetch
// fails as with no network. A release build's checks (it never uses a test address) can then be
// seen without a request leaving the computer. Ortoo itself never reads ORTOO_TEST_FETCH_TRAP.
'use strict';
const fs = require('fs');
const trap = process.env.ORTOO_TEST_FETCH_TRAP || '';
const realFetch = globalThis.fetch;
const LOCAL_RE = /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$)/i;
globalThis.fetch = async (input, init) => {
  const url = String(input && typeof input === 'object' && 'url' in input ? input.url : input);
  if (LOCAL_RE.test(url)) return realFetch(input, init);
  if (trap) fs.appendFileSync(trap, `${url}\n`);
  throw new TypeError(`fetch failed (fetch-trap: ${url} not sent)`);
};
