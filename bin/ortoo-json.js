// ortoo-json.js - sets keys of a JSON file for the bin\ scripts (Ortoo Station Setup), with the
// install's own node.exe: Windows PowerShell 5.1's ConvertFrom-Json / ConvertTo-Json would change
// what they don't understand (one-element arrays, empty arrays, escapes), and settings.json holds
// recentPaths, ortooPeers and more that must stay exactly as they are.
//
//   node ortoo-json.js <file>      ORTOO_JSON_SET = {"key": value, ...}   the keys to set
//                                  ORTOO_JSON_NEW = {...}                  a missing file starts as this
//
// Reads the file (a BOM is skipped), sets the keys (a key already there keeps its place, a new one
// goes last), writes it as Ortoo writes settings.json (JSON, 2 spaces, a newline; UTF-8, no BOM)
// through <file>.tmp and a rename; the file's folder is created if it is not there yet (the data
// folder before Ortoo's first run). A file that is not a JSON object is left as it is: exit 1, the
// reason on stderr. Exit 0 when written.
'use strict';

const fs = require('fs');
const path = require('path');

const BOM = String.fromCharCode(0xfeff);
const file = process.argv[2];
try {
  if (!file) throw new Error('no file given');
  const set = JSON.parse(process.env.ORTOO_JSON_SET || '{}');
  let obj;
  let text = null;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (err) {
    if (err.code !== 'ENOENT') throw new Error(`${file} could not be read (${err.message})`);
  }
  if (text === null) obj = JSON.parse(process.env.ORTOO_JSON_NEW || '{}');
  else {
    try {
      obj = JSON.parse(text.startsWith(BOM) ? text.slice(1) : text);
    } catch (err) {
      throw new Error(`${file} is not valid JSON (${err.message}): fix it or delete it, then save again`);
    }
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) throw new Error(`${file} does not hold a JSON object: fix it or delete it, then save again`);
  Object.assign(obj, set);
  fs.mkdirSync(path.dirname(file), { recursive: true });   // the data folder before Ortoo's first run
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(obj, null, 2)}\n`);
  fs.renameSync(tmp, file);
} catch (err) {
  process.stderr.write(`${err.message}\n`);
  process.exit(1);
}
