// framing-test.js — framed ("<count> <text>") and plain text received on the link
//
//   node tools/framing-test.js [workdir] [--only name,prefix*,...] [--modem varde|vara]
//
// --only runs the cases named (a trailing * matches every name that starts so),
// --modem those on one fake modem only.
//
// Ortoo, VaraLink and VARA Chat send "<count> <text>", with no line break in
// the text and none after it. Other programs send plain lines, and one may
// start with a number ("73 for now", "599 here"). For data that starts
// "<count><space>":
//   1. \x01 next: a control frame.
//   2. Count 0, or a CR / LF within the count: plain text. The whole line is
//      shown at once and parsing starts again after the break.
//   3. Count reached, but more text or a line break follows: plain text.
//   4. Count reached, followed by nothing or another header: a frame. Only
//      digits so far ("1", no space yet) is a header on its way: wait for more.
//   5. "<digits><space>\x01" later in the text starts a control frame; what
//      comes before it is plain text.
//   6. Count not reached: wait 5 s (or the link's end), then show the text
//      with its number.
//
// A relay envelope (\x01FWD) claims only the frame that starts at the very next
// byte ('fwd-' cases): the sender writes the two back to back.
//   F1. "<n>#" next: a file, never judged as text. Not decodable, or DEFLATE
//       that ends before the n bytes do: NACK DECODE ERROR.
//   F2. Only digits so far: wait.
//   F3. Anything else: the FWD is dropped, with NACK DECODE ERROR before what
//       follows is handled; that is then ordinary traffic, never relayed.
//   F4. A refused FWD is dropped with no second NACK.
//   F5. Another FWD replaces it, with no NACK.
//   F6. The link's end drops it, with no NACK.
//   F7. VARA FM: dropped, and nothing sent.
//
// A plain line can look like a file header too ("73# de W1AW"), so after
// "<n>#" with no FWD before it ('hash-' cases):
//   H1. The bytes inflate to a name and "#": a file.
//   H2. A byte that isn't text before any line break (or control frame): a
//       file, so a corrupt frame still gets its NACK.
//   H3. They can't be "name#..." (or n < 4, or n is too large for a file) and
//       are text: a plain line. No row, nothing sent.
//   H4. Text so far that could still be either: held, with no row or log line,
//       until H1-H3 decide. No timeout (one debug line after 30 s with no new
//       data); it holds what a file being received holds. At the link's end:
//       text if it has a line break and all of it is text, else incomplete.
//
// A burst can end inside a header, the rest coming any time later ('split-'
// cases; the digits are 1-8, no leading 0, no more than a file may be long):
//   S1. They still show as chat after 5 s and stay so, but are remembered,
//       with where each chunk began, until the next data or the link's end.
//   S2. "#" next: joined, then H1-H4. Plain: the digits stay their own line.
//       A file: received, and one debug line for digits already shown.
//   S3. Digits and "#" next: joined or standing alone, whichever the end of
//       the DEFLATE stream says.
//   S4. A FWD pending: they wait, unshown, with no timeout, drop or NACK.
//   S5. VardeFM, a FWD pending or a peer that sent a control message on this
//       link: unshown, and they hold what a file being received holds. Any
//       other peer: they hold for the 5 s only.
//
// A "<count> " frame can be cut the same way ('part-' cases):
//   P1. \x01 next, count (up to 512) not reached: it waits, unshown, with no
//       timeout (one debug line after 30 s). At the link's end: dropped.
//   P2. Text shown after 5 s that starts with a count ("24", "24 ", "5 hel")
//       is remembered as in S1. The next chunk: joined, and rules 1-6 decide;
//       a frame is taken, with one debug line, and what was shown stays.
//       Else (a line break within the count, more text after it) not joined.
//   P3. While P1 waits it holds what a file being received holds.
//
// Every case runs on a fake VardeFM (7850, HTTP 3391) and a fake VARA FM (7860,
// HTTP 3392), each on a link of its own with the peer (K1PER) calling. Then
// 'vara-same': well-formed traffic both ways on VARA FM, against server.js at
// fc7b0a0. KISS 7859 has no listener; the fwd-, hash-, split- and part- cases each get a
// new Ortoo (the relay queue empty) and a KISS listener on 7865. Scratch ports and settings only.

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const net = require('net');
const zlib = require('zlib');
const { spawn, execFileSync } = require('child_process');
const { fakeVara, fakeVarde, sleep } = require('./fake-modems');

const REPO = path.join(__dirname, '..');
const SERVER_JS = path.join(REPO, 'server.js');
const BASELINE_REV = 'fc7b0a0'; // server.js before this change (VARA FM reference)
const DEAD_KISS = 7859;
const AT_ONCE = [0, 1000];        // ms from the chunk that completes it
const AFTER_WAIT = [4500, 7000];  // the 5 s wait for the rest of a frame
const AT_LINK_END = [0, 3000];    // the drain after DISCONNECTED
const LONGEST_WAIT = 6500;        // a failing case is watched this long, to report what did come

const args = process.argv.slice(2);
const onlyArg = args.indexOf('--only');
const only = onlyArg !== -1 ? args[onlyArg + 1].split(',') : null;
const modemArg = args.indexOf('--modem');
const MODEM_NAMES = { varde: 'VardeFM', vara: 'VARA FM' };
const onlyModem = modemArg !== -1 ? MODEM_NAMES[args[modemArg + 1]] : null;
if (modemArg !== -1 && !onlyModem) {
  console.error(`--modem takes varde or vara, not ${JSON.stringify(args[modemArg + 1])}`);
  process.exit(2);
}
const onModem = (modem) => !onlyModem || onlyModem === modem;
const workdir = args.find((a, i) => !a.startsWith('--') && args[i - 1] !== '--only' && args[i - 1] !== '--modem')
  || fs.mkdtempSync(path.join(os.tmpdir(), 'ortoo-framing-test-'));

const t0 = Date.now();
const out = (...p) => console.log(`[${String(((Date.now() - t0) / 1000).toFixed(1)).padStart(6)} s]`, ...p);

async function waitFor(fn, ms, what) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out after ${ms} ms waiting for ${what}`);
    await sleep(40);
  }
}

// ------------------------------------------------------------------ cases --

const frame = (text) => `${text.length} ${text}`; // as sendLine() writes it
const bytes = (x) => (Buffer.isBuffer(x) ? x : Buffer.from(x, 'utf8'));
const join = (...parts) => Buffer.concat(parts.map(bytes));
function fileFrame(name, data) {
  const payload = zlib.deflateRawSync(join(`${name}#`, data));
  return join(`${payload.length}#`, payload);
}

// steps: a string or Buffer is one chunk from the modem, a number a pause in ms,
//   END the link's end. at: counts chunks and END from 0 (default: the last).
// chat: every line wanted, in order, and nothing else.
const END = Symbol('link end');
const line = (text, at = null, within = AT_ONCE) => ({ text, at, within });
const HELLO = '\x01ORTOO 1\r';
const FILE_DATA = Buffer.from('a small file, sent after a line of text\r\n');
const LONG = `${'word '.repeat(100).slice(0, 499)}.`;
const EMOJI = bytes(frame('copy 😀 73'));
const EMOJI_CUT = EMOJI.indexOf(0xf0) + 2; // inside the emoji's four bytes

const CASES = [];
const test = (name, title, steps, want) => CASES.push({ name, title, steps, chat: [], controls: [], file: null, ...want });

for (const [id, text] of [['73', '73 for now'], ['599', '599 here']]) {
  for (const [endId, brk] of [['cr', '\r'], ['crlf', '\r\n'], ['lf', '\n']]) {
    test(`${id}-${endId}`, `"${text}" + ${endId.toUpperCase()}: whole, at once`, [`${text}${brk}`], { chat: [line(text)] });
  }
  test(`${id}-noend`, `"${text}", no line end: whole, after the 5 s wait`, [text], { chat: [line(text, 0, AFTER_WAIT)] });
}

for (const [name, text, why] of [
  ['small-5', '5 minutes out', 'more text follows the count'],
  ['small-0', '0 problems', 'a count of 0'],
  ['small-7', '7 minutes', 'a line break follows the count'],
  ['small-8', '8 minutes', 'the line break is the last one counted'],
]) test(name, `"${text}" + CR (${why}): one line, whole`, [`${text}\r`], { chat: [line(text)] });
test('small-5-noend', '"5 minutes out", no line end (plain already): whole after the 1 s for plain text, not 5 s',
  ['5 minutes out'], { chat: [line('5 minutes out', 0, [800, 2000])] });

test('hello-same', '"73 for now" + CR and a hello in one chunk: the line, and the hello as a control message',
  [`73 for now\r${frame(HELLO)}`], { chat: [line('73 for now')], controls: ['ORTOO 1'] });
test('hello-next', 'the same, the hello in the next chunk',
  ['73 for now\r', 300, frame(HELLO)], { chat: [line('73 for now', 0)], controls: ['ORTOO 1'] });
test('hello-noend', '"73 for now", no line end, then a hello: the same',
  ['73 for now', 500, frame(HELLO)], { chat: [line('73 for now', 1)], controls: ['ORTOO 1'] });
test('file-same', '"73 for now" + CR and a file in one chunk: the line, and the file saved',
  [join('73 for now\r', fileFrame('same.txt', FILE_DATA))], { chat: [line('73 for now')], file: 'same.txt' });
test('file-next', 'the same, the file in the next chunk',
  ['73 for now\r', 300, fileFrame('next.txt', FILE_DATA)], { chat: [line('73 for now', 0)], file: 'next.txt' });

test('short-wait', 'a frame cut short, after the 5 s wait: shown with its count',
  ['20 hello'], { chat: [line('20 hello', 0, AFTER_WAIT)] });
test('short-end', 'a frame cut short by the link\'s end: shown with its count',
  ['20 hello', 300, END], { chat: [line('20 hello', 1, AT_LINK_END)] });

// What must stay as it is.
test('framed-73', '"10 73 for now": the count removed, the number kept', [frame('73 for now')], { chat: [line('73 for now')] });
test('framed-599', '"8 599 here": the same', [frame('599 here')], { chat: [line('599 here')] });
test('framed-captured', 'as captured from VARA Chat: "4 test", "4 copy", "4 10-4"',
  ['4 test', 300, '4 copy', 300, '4 10-4'], { chat: [line('test', 0), line('copy', 1), line('10-4', 2)] });
test('framed-back-to-back', 'frames, a control message and a frame in one chunk',
  [`${frame('test')}${frame('599 here')}${frame(HELLO)}${frame('see you')}`],
  { chat: [line('test'), line('599 here'), line('see you')], controls: ['ORTOO 1'] });
test('framed-then-file', 'a frame and a file in one chunk',
  [join(frame('file coming'), fileFrame('framed.txt', FILE_DATA))], { chat: [line('file coming')], file: 'framed.txt' });
test('framed-hash', 'a frame whose text holds "12#"', [frame('unit 12# en route')], { chat: [line('unit 12# en route')] });
test('framed-split', 'a frame in two chunks, 2 s apart',
  ['20 hello', 2000, ', how copy now?'], { chat: [line('hello, how copy now?')] });
test('framed-split-count', 'a frame split inside its count',
  ['1', 2000, '0 73 for now'], { chat: [line('73 for now')] });
test('framed-emoji', 'an emoji counts 2, split inside its bytes',
  [EMOJI.subarray(0, EMOJI_CUT), 500, EMOJI.subarray(EMOJI_CUT)], { chat: [line('copy 😀 73')] });
test('framed-500', '500 characters in three chunks',
  [frame(LONG).slice(0, 180), 1500, frame(LONG).slice(180, 360), 1500, frame(LONG).slice(360)], { chat: [line(LONG)] });

// (b): count reached, and what follows is so far only digits.
test('next-digit-same', '(b) a frame and the next header\'s first digit in one chunk, the rest 3 s later',
  [`${frame('test')}1`, 3000, '0 73 for now'], { chat: [line('test', 0), line('73 for now', 1)] });
test('next-digit-chunk', '(b) a frame, then the next header\'s first digit alone, the rest 3 s later',
  [frame('test'), 300, '1', 3000, '0 73 for now'], { chat: [line('test', 0), line('73 for now', 2)] });
const splitFile = fileFrame('split.txt', FILE_DATA);
test('next-digit-file', '(b) a frame and a file header\'s first digit, the rest 3 s later',
  [join(frame('test'), splitFile.subarray(0, 1)), 3000, splitFile.subarray(1)], { chat: [line('test', 0)], file: 'split.txt' });
test('next-digit-control', '(b) a frame and a control header\'s digit, the rest 3 s later',
  [`${frame('test')}9`, 3000, frame(HELLO).slice(1)], { chat: [line('test', 0)], controls: ['ORTOO 1'] });

test('hello', 'the hello with its CR', [frame(HELLO)], { controls: ['ORTOO 1'] });
test('controls', 'other control messages, one split after its space',
  [`${frame('\x01SNR 12.0')}${frame('\x01ACK c8713136 600 73 notes.txt')}`, 300, '9 ', 1500, '\x01SNR 12.5'],
  { controls: ['SNR 12.0', 'ACK c8713136 600 73 notes.txt', 'SNR 12.5'] });
// (controls: the "CTRL < " lines of the debug log; the drop is logged as one.)
test('control-short', 'a control message cut short: dropped, never shown',
  ['20 \x01SNR', 5600], { controls: ['incomplete control message dropped: "\\u0001SNR"'] });
test('plain', 'plain lines with no number in front',
  ['bye for now\r', 300, 'see you'], { chat: [line('bye for now', 0), line('see you', 1, [800, 2000])] });

// ------------------------------------------------------------- FWD cases --

// steps as above, plus LINK (a new link) and DOWN (DISCONNECTED, the drain not
// waited for). What is wanted, in order:
//   chat     the lines shown
//   answers  what Ortoo sends: { text } as a control message on both modems,
//            { text, varde } on VardeFM only, { text, kiss } as a control
//            message on VardeFM and as a KISS NACK broadcast on VARA FM
//   saved    { name: bytes } saved here as ordinary files, and no others
//   stored   [msgid, name, bytes] queued for relaying, and no others
const LINK = Symbol('a new link');
const DOWN = Symbol('disconnected, draining');
const RELAY_CALL = 'R0LAY';
const FWD_KISS = 7865; // not 7861: the fake VARA FM's data port
const OTHER_DATA = Buffer.from('another file, for this station itself\r\n');
const fwdText = (id, { dest = 'K9DST', route = RELAY_CALL } = {}) => `\x01FWD ${id} N3LO ${dest} ${route}`;
const FWD1 = frame(fwdText('m1'));
const FWD2 = frame(fwdText('m2'));
const ANN = fileFrame('report.txt', FILE_DATA);
const OTHER = fileFrame('other.txt', OTHER_DATA);
const ackText = (name, data) => `ACK ${zlib.crc32(data).toString(16).padStart(8, '0')} ${data.length} ${name}`;
const DROPPED = { text: 'NACK DECODE ERROR incoming file', varde: true };
const undecodable = (name = 'incoming file') => ({ text: `NACK DECODE ERROR ${name}`, kiss: true });
const savedAck = (name = 'other.txt', data = OTHER_DATA) => ({ text: ackText(name, data), varde: true }); // VARA FM confirms .json only
const relayAck = (name = 'report.txt', data = FILE_DATA) => ({ text: ackText(name, data) });
const STORED = ['m1', 'report.txt', FILE_DATA];
function spareFrame(name, data, spare) {
  const payload = zlib.deflateRawSync(join(`${name}#`, data));
  return join(`${payload.length + spare}#`, payload, Buffer.alloc(spare, 0xaa));
}

const FWD_CASES = [];
const fwdTest = (name, title, steps, want) => FWD_CASES.push({ name, title, steps, chat: [], answers: [], saved: {}, stored: [], settings: {}, ...want });
const droppedThenOther = (chat = []) => ({ chat, answers: [DROPPED, savedAck()], saved: { 'other.txt': OTHER_DATA } });

// T5b: anything but the frame after a FWD.
for (const [id, what, between, chat] of [
  ['chat', 'a chat frame', frame('hello'), ['hello']],
  ['plain', 'a plain line', 'see you\r', ['see you']],
  ['73', '"73 for now"', '73 for now\r', ['73 for now']],
  ['hello', 'a hello', frame(HELLO), []],
  ['snr', 'an S/N report', frame('\x01SNR 12.0'), []],
  ['blank', 'a blank line', '\r', []],
  ['badfwd', 'a FWD that does not parse', frame('\x01FWD m2 N3LO'), []],
]) {
  fwdTest(`fwd-${id}`, `T5b FWD, ${what}, another file, in one chunk: one NACK, then that file's ACK; saved here, not relayed`,
    [join(FWD1, between, OTHER)], droppedThenOther(chat));
  fwdTest(`fwd-${id}-next`, `T5b the same (${what}), each in its own chunk`,
    [FWD1, 300, between, 300, OTHER], droppedThenOther(chat));
}
fwdTest('fwd-noend', 'T5b FWD, a plain line with no line end, 1.3 s, another file',
  [FWD1, 300, 'see you', 1300, OTHER], droppedThenOther(['see you']));
fwdTest('fwd-cutfwd', 'T5b FWD, a second FWD cut short, 5.6 s, another file',
  [FWD1, FWD2.slice(0, FWD2.length - 4), 5600, OTHER], droppedThenOther());
fwdTest('fwd-same', 'T5b FWD, chat, then a file with the announced name and bytes: NACK before its ACK, not relayed',
  [join(FWD1, frame('hello'), ANN)],
  { chat: ['hello'], answers: [DROPPED, savedAck('report.txt', FILE_DATA)], saved: { 'report.txt': FILE_DATA } });
fwdTest('fwd-dest', 'T5b FWD to this station, chat, another file: the same',
  [join(frame(fwdText('m1', { dest: RELAY_CALL, route: 'W9OTH*' })), frame('hello'), OTHER)], droppedThenOther(['hello']));

// T5c: the sender's retry.
fwdTest('fwd-retry', 'T5c FWD, chat, another file, then the retry (FWD and the file): relayed once',
  [join(FWD1, frame('hello'), OTHER), 500, join(FWD1, ANN)],
  { chat: ['hello'], answers: [DROPPED, savedAck(), relayAck()], saved: { 'other.txt': OTHER_DATA }, stored: [STORED] });

// T5d, T5e
fwdTest('fwd-too-large', 'T5d FWD, a too-large header, another file (H3: the header is a plain line)',
  [join(FWD1, '99999999#x\r', OTHER)], droppedThenOther(['99999999#x']));
// S4: the digits wait, so what follows is the announced frame. Its length here
// takes in exactly the file behind it, a sequence Ortoo can't send.
fwdTest('fwd-flushed', 'T5e FWD, digits, 5.6 s, "#" and other bytes: read as the announced frame, NACK, not relayed',
  [FWD1, String(3 + OTHER.length), 5600, '#xx\r', 300, OTHER], { answers: [undecodable()] });

// T5f: refused.
for (const [id, text, settings, refusal] of [
  ['misrouted', fwdText('m1', { route: 'W9OTH' }), {}, 'NACK MISROUTED'],
  ['disabled', fwdText('m1'), { relayFiles: false }, 'NACK RELAY DISABLED'],
]) {
  fwdTest(`fwd-${id}`, `T5f refused FWD (${refusal}), chat, another file: no second NACK, the file saved here`,
    [join(frame(text), frame('hello'), OTHER)],
    { settings, chat: ['hello'], answers: [{ text: refusal }, savedAck()], saved: { 'other.txt': OTHER_DATA } });
  fwdTest(`fwd-${id}-frame`, `T5f refused FWD (${refusal}) and its frame: read and dropped, as before`,
    [join(frame(text), ANN, OTHER)],
    { settings, answers: [{ text: refusal }, savedAck()], saved: { 'other.txt': OTHER_DATA } });
}

// T5g: the announced frame, however it is split.
const relayed = { answers: [relayAck()], stored: [STORED] };
fwdTest('fwd-whole', 'T5g FWD and frame in one chunk: relayed, one ACK', [join(FWD1, ANN)], relayed);
for (let cut = 0; cut <= ANN.indexOf('#') + 2; cut++) {
  fwdTest(`fwd-split-${cut}`, `T5g FWD and frame split ${cut} bytes into the frame: relayed`,
    [join(FWD1, ANN.subarray(0, cut)), 300, ANN.subarray(cut)], relayed);
}
fwdTest('fwd-split-self', 'T5g the FWD itself split, then the frame',
  [FWD1.slice(0, 5), 300, FWD1.slice(5), 300, ANN], relayed);
fwdTest('fwd-pause', 'T5g the frame 6 s after its FWD (no limit on the wait): relayed', [FWD1, 6000, ANN], relayed);
const BIG = Buffer.concat([Buffer.alloc(200000, 'a line of text 73\r\n'), require('crypto').randomBytes(70000)]);
fwdTest('fwd-big', 'T5g a 270 KB frame: relayed',
  [join(FWD1, fileFrame('big.bin', BIG))], { answers: [relayAck('big.bin', BIG)], stored: [['m1', 'big.bin', BIG]] });
fwdTest('fwd-dest-frame', 'T5g FWD to this station and its frame: saved here',
  [join(frame(fwdText('m1', { dest: RELAY_CALL, route: 'W9OTH*' })), ANN)],
  { answers: [savedAck('report.txt', FILE_DATA)], saved: { 'report.txt': FILE_DATA } });

// T5h: "<n>#" after a FWD is a file, whatever it holds.
for (const [id, payload] of [
  ['garbage', Buffer.alloc(40, 0xff)],
  ['textlike', bytes('73 de W1AW, see you\r')],
  ['empty', Buffer.alloc(0)],
]) {
  fwdTest(`fwd-${id}`, `T5h FWD, "<n>#" and n bytes (${id}), another file: one NACK, no text shown, the file saved here`,
    [join(FWD1, `${payload.length}#`, payload, OTHER)],
    { answers: [undecodable(), savedAck()], saved: { 'other.txt': OTHER_DATA } });
}

// T5i: a second FWD.
const replaced = { answers: [relayAck()], stored: [['m2', 'report.txt', FILE_DATA]] };
fwdTest('fwd-twice', 'T5i two FWDs and a frame: the second\'s msgid, no NACK', [join(FWD1, FWD2, ANN)], replaced);
for (const [id, cut] of [['count', 1], ['space', FWD2.indexOf(' ') + 1], ['type', FWD2.indexOf(' ') + 3]]) {
  fwdTest(`fwd-twice-${id}`, `T5i the same, the second FWD split after ${cut} bytes`,
    [FWD1, FWD2.slice(0, cut), 1500, join(FWD2.slice(cut), ANN)], replaced);
}

// T5j: the link's end.
const afterEndWanted = (chat = []) => ({ chat, answers: [savedAck()], saved: { 'other.txt': OTHER_DATA } });
fwdTest('fwd-end', 'T5j FWD, the link\'s end, a file on a new link: no NACK, not relayed',
  [FWD1, 300, END, LINK, OTHER], afterEndWanted());
fwdTest('fwd-end-digits', 'T5j the same, only digits held at the end (F2 still waiting): no NACK',
  [FWD1, 300, '56', 200, END, LINK, OTHER], afterEndWanted(['56']));
fwdTest('fwd-end-drain', 'T5j the same, text arriving after DISCONNECTED: no NACK',
  [FWD1, 300, DOWN, 100, 'see you\r', END, LINK, OTHER], afterEndWanted(['see you']));
fwdTest('fwd-text-end', 'F3 before F6: text after the FWD, then the link\'s end: one NACK, sent while it was up',
  [FWD1, 300, 'see you', 200, END, LINK, OTHER], droppedThenOther(['see you']));

// Decision 2: all n bytes used, FWD frames only.
for (const spare of [1, 20]) {
  fwdTest(`fwd-spare-${spare}`, `DEFLATE ending ${spare} bytes before the frame does, after a FWD: NACK, not relayed`,
    [join(FWD1, spareFrame('report.txt', FILE_DATA, spare))], { answers: [undecodable('report.txt')] });
}
fwdTest('fwd-spare-dest', 'the same, the FWD to this station: NACK, not saved',
  [join(frame(fwdText('m1', { dest: RELAY_CALL, route: 'W9OTH*' })), spareFrame('report.txt', FILE_DATA, 20))],
  { answers: [undecodable('report.txt')] });
fwdTest('fwd-spare-ordinary', 'the same frame with no FWD: saved, as before',
  [spareFrame('report.txt', FILE_DATA, 20)], { answers: [savedAck('report.txt', FILE_DATA)], saved: { 'report.txt': FILE_DATA } });

// --------------------------------------------------------- "<n>#" cases --

// Steps and wants as for the fwd- cases, plus a function step (a check on the
// way) and:
//   rows       the Deliveries rows, "<dir> <name> <status>"; as many
//              "Receiving a file" lines, and no KISS frame but the NACKs wanted
//   controls   the control messages taken
// So where rows is empty there was no row and nothing sent (T6).
const HASH_CASES = [];
const hashTest = (name, title, steps, want) => HASH_CASES.push({
  name: `hash-${name}`, title, steps, chat: [], answers: [], saved: {}, stored: [], settings: {}, rows: [], controls: [], ...want,
});
const LINE73 = '73# de W1AW';
const HELLO_IN = { controls: ['ORTOO 1'] };
const AFTER = fileFrame('after.txt', FILE_DATA);
const SAVED = { varde: 'saved', vara: 'savedplain' }; // the row's status
const savedRow = (name) => ({ varde: `rx ${name} ${SAVED.varde}`, vara: `rx ${name} ${SAVED.vara}` });
const NACKED = { text: 'NACK INCOMPLETE', vara: true }; // a KISS broadcast only
const AFTER_SAVED = { answers: [savedAck('after.txt', FILE_DATA)], saved: { 'after.txt': FILE_DATA }, rows: [savedRow('after.txt')] };
const INCOMPLETE = { answers: [NACKED], rows: ['rx incoming file incomplete'] };

const shown = (texts, [from, to] = AT_ONCE) => async (h) => {
  const chat = () => h.st.logs.filter((l) => l.kind === 'rx');
  const same = () => JSON.stringify(chat().map((l) => l.text)) === JSON.stringify(texts);
  while (!same() && Date.now() < h.at + to + 500) await sleep(40);
  const ms = same() ? chat()[texts.length - 1].at - h.at : null;
  h.check(ms !== null && ms >= from && ms <= to, `${JSON.stringify(texts)} shown ${ms === null ? 'never' : `${ms} ms after its chunk`} (wanted ${from}-${to})`);
};
const heldFor = (ms) => async (h) => {
  await sleep(ms);
  const seen = h.st.logs.filter((l) => l.kind === 'rx' || l.text.startsWith('Receiving a file')).map((l) => l.text);
  h.check(!seen.length && !h.st.rows.size && !controlsSent(h.f).length, `held ${ms} ms: ${JSON.stringify(seen)}, ${h.st.rows.size} row(s), nothing sent`);
};
const HELD_LOG = /\] held 30 s with no new data, could be the start of a file \(nothing decided\): (.*)/g;
const heldLogged = (n, text) => async (h) => {
  const lines = [...fs.readFileSync(h.st.debugLog, 'utf8').matchAll(HELD_LOG)].map((m) => m[1].replace(/\r$/, ''));
  h.check(lines.length === n && (!text || lines[0] === JSON.stringify(text)), `debug line for held data: ${JSON.stringify(lines)} (wanted ${n}${text ? ` with ${JSON.stringify(text)}` : ''})`);
};

// T1
hashTest('one', 'T1 "73# de W1AW" + CR, a hello and a file in one chunk: line whole, hello taken, file saved',
  [join(`${LINE73}\r`, frame(HELLO), AFTER), shown([LINE73])], { chat: [LINE73], ...HELLO_IN, ...AFTER_SAVED });
hashTest('three', 'T1 the same in three chunks',
  [`${LINE73}\r`, shown([LINE73]), frame(HELLO), 300, AFTER], { chat: [LINE73], ...HELLO_IN, ...AFTER_SAVED });
hashTest('bare-then', 'T1 "73#" + CR, held until a hello and a file decide it',
  ['73#\r', heldFor(1500), join(frame(HELLO), AFTER), shown(['73#'])], { chat: ['73#'], ...HELLO_IN, ...AFTER_SAVED });
hashTest('bare-then-chat', 'T1 "73#" + CR, held until a chat frame decides it',
  ['73#\r', 300, '4 test'], { chat: ['73#', 'test'] });
hashTest('after-frame', 'T1 a chat frame and the line in one chunk',
  [`${frame('test')}${LINE73}\r`], { chat: ['test', LINE73] });

// T2
for (const [id, text] of [
  ['nospace', '73#de W1AW'], ['599', '599# copy'], ['1', '1# priority'], ['0', '0# none'],
  ['2', '2# at the gate'], ['huge', '99999999# is too many'], ['utf8', '73# de café'],
]) hashTest(id, `T2 "${text}" + CR: the line, whole, at once`, [`${text}\r`, shown([text])], { chat: [text] });
for (const [id, brk] of [['lf', '\n'], ['crlf', '\r\n']]) {
  hashTest(id, `T2 "${LINE73}" + ${id.toUpperCase()}: the same`, [`${LINE73}${brk}`, shown([LINE73])], { chat: [LINE73] });
}
hashTest('split-head', 'T2 the line split inside its number and its text',
  ['7', 300, '3# de', 300, ' W1AW\r', shown([LINE73])], { chat: [LINE73] });

// T3
hashTest('noend', 'T3 "73# de W1AW", no line end: whole after 1 s', [LINE73, shown([LINE73], [800, 2000])], { chat: [LINE73] });
hashTest('noend-hello', 'T3 no line end, a hello in the next chunk: line whole, hello taken',
  [LINE73, 300, frame(HELLO), shown([LINE73])], { chat: [LINE73], ...HELLO_IN });
hashTest('noend-hello-same', 'T3 no line end, a hello in the same chunk',
  [`${LINE73}${frame(HELLO)}`, shown([LINE73])], { chat: [LINE73], ...HELLO_IN });
hashTest('bare-hello', 'T3 "73#" and a hello, no line end between',
  [`73#${frame(HELLO)}`], { chat: ['73#'], ...HELLO_IN });

// T4, decision 3: at the link's end, text only for a whole line, and only if
// everything held is text.
for (const [id, text, lines] of [
  ['cr', '73#\r', ['73#']], ['crlf', '73#\r\n', ['73#']], ['short', '12# ok\r', ['12# ok']],
  ['more', '73#\rok', ['73#', 'ok']], ['two', '99#\r73#\r', ['99#', '73#']],
]) hashTest(`end-${id}`, `T4 ${JSON.stringify(text)}, then the link's end: shown as text`, [text, heldFor(1500), END], { chat: lines });
hashTest('end-none', 'T4 "73#" with no line end, then the link\'s end: incomplete, as a cut file is',
  ['73#', heldFor(1500), END], INCOMPLETE);
hashTest('end-drain', 'T4 "73#" + CR arriving after DISCONNECTED: shown as text', [DOWN, 100, '73#\r', END], { chat: ['73#'] });
hashTest('end-decided', 'T4 "73#" + CR, decided by a chat frame during the drain',
  ['73#\r', 300, DOWN, 100, '4 test', END], { chat: ['73#', 'test'] });
hashTest('end-modem', 'T4 "73#" + CR, then the modem connection drops: shown as text',
  ['73#\r', 300, (h) => { h.f.sock.destroy(); }], { chat: ['73#'] });

// T5a
const RELAYED = { answers: [relayAck()], stored: [STORED], rows: ['relay report.txt rqueued'], controls: [fwdText('m1').slice(1)] };
hashTest('fwd', 'T5a the line, then FWD and file in one chunk: line whole, file relayed',
  [join(`${LINE73}\r`, FWD1, ANN)], { chat: [LINE73], ...RELAYED });
hashTest('fwd-three', 'T5a the same in three chunks',
  [`${LINE73}\r`, 300, FWD1, 300, ANN], { chat: [LINE73], ...RELAYED });
hashTest('fwd-bare', 'T5a a held "73#" + CR, then FWD and file',
  ['73#\r', 300, join(FWD1, ANN)], { chat: ['73#'], ...RELAYED });

// T7: as VARA Chat sent it (varalink-debug.log 887 / 892).
const CAPTURE = Buffer.from('333423f34b2d570849ad285170c94f2ecd4dcd2bd12ba928517ebf7b7f496a7189212f1700', 'hex');
const CAPTURE_OUT = zlib.inflateRawSync(CAPTURE.subarray(3));
const CAPTURE_DATA = CAPTURE_OUT.subarray(CAPTURE_OUT.indexOf('#') + 1);
const CAPTURE_NAME = 'New Text Document.txt';
const CAPTURE_SAVED = { answers: [savedAck(CAPTURE_NAME, CAPTURE_DATA)], saved: { [CAPTURE_NAME]: CAPTURE_DATA }, rows: [savedRow(CAPTURE_NAME)] };
hashTest('capture', 'T7 the VARA Chat capture, split as captured (11 bytes, 2.5 s, 26)',
  [CAPTURE.subarray(0, 11), 2500, CAPTURE.subarray(11)], CAPTURE_SAVED);

// T8: a real payload that starts with text and a line break (53 0a), its name
// readable only near the end.
const HELD_DATA = Buffer.from('x');
const HELD = fileFrame('"R-report of the net.txt', HELD_DATA);
const HELD_AT = HELD.indexOf('#') + 1; // its payload
const HELD_NAME = '_R-report of the net.txt'; // as saved
const HELD_SAVED = { answers: [savedAck(HELD_NAME, HELD_DATA)], saved: { [HELD_NAME]: HELD_DATA }, rows: [savedRow(HELD_NAME)] };
const payloadAsMeant = (h) => {
  h.check(HELD.subarray(HELD_AT, HELD_AT + 2).toString('hex') === '530a', 'the payload starts with text and a line break (zlib still packs it so)');
};
hashTest('text-start', 'T8 a real payload starting with text and a line break, whole: saved', [payloadAsMeant, HELD], HELD_SAVED);
hashTest('text-start-split', 'T8 the same, split after that break, 2.5 s',
  [HELD.subarray(0, HELD_AT + 2), 2500, HELD.subarray(HELD_AT + 2)], HELD_SAVED);
hashTest('text-start-30', 'T8 the same, split there, 32 s: held with no row, one debug line at 30 s, then saved',
  [HELD.subarray(0, HELD_AT + 2), heldFor(28500), heldLogged(0), 3500, heldLogged(1), HELD.subarray(HELD_AT + 2)], HELD_SAVED);

// T9: split at each of the first bytes.
function eachSplit(whole, name, data, upTo) {
  const ext = path.extname(name);
  const w = { answers: [], saved: {}, rows: [] };
  const steps = [];
  for (let cut = 1; cut <= upTo; cut++) {
    steps.push(whole.subarray(0, cut), 300, whole.subarray(cut), 300);
    w.saved[cut === 1 ? name : `${name.slice(0, -ext.length)} (${cut - 1})${ext}`] = data;
    w.answers.push(savedAck(name, data));
    w.rows.push(savedRow(name));
  }
  return [steps, w];
}
hashTest('each', 'T9 a file split at each of its first bytes: saved each time',
  ...eachSplit(AFTER, 'after.txt', FILE_DATA, AFTER.indexOf('#') + 12));
hashTest('each-text-start', 'T9 the text-and-break payload split at every byte',
  ...eachSplit(HELD, HELD_NAME, HELD_DATA, HELD.length - 1));
hashTest('bytewise', 'T9 the text-and-break payload a byte at a time',
  [...HELD].flatMap((b) => [Buffer.from([b]), 60]), HELD_SAVED);

// T10
const corrupt = (name = 'incoming file') => ({ answers: [undecodable(name)], rows: [`rx ${name} nacked`] });
const JUNK = Buffer.alloc(40, 0xff);
const LATIN1 = Buffer.from(' de caf\xe9, 73', 'latin1');
const SHORT = AFTER.subarray(AFTER.indexOf('#') + 1, AFTER.length - 4); // its stream cut short
hashTest('corrupt', 'T10 a corrupt frame: NACK', [join('40#', JUNK)], corrupt());
hashTest('corrupt-split', 'T10 the same, its header alone first, 2.5 s', ['40#', 2500, JUNK], corrupt());
hashTest('corrupt-text', 'T10 text, then a non-text byte, no line break: NACK',
  [join('42#', 'AB', JUNK)], corrupt());
hashTest('corrupt-latin1', 'T10 decision 2: a Latin-1 line is still taken for a file: NACK',
  [join(`${LATIN1.length}#`, LATIN1)], corrupt());
hashTest('corrupt-named', 'T10 a frame that names its file, its stream cut short: NACK',
  [join(`${SHORT.length}#`, SHORT)], corrupt('after.txt'));
hashTest('cut', 'T10 a frame cut by the link\'s end: incomplete',
  [AFTER.subarray(0, AFTER.indexOf('#') + 4), 1500, END], INCOMPLETE);
hashTest('cut-held', 'T10 a held frame cut with binary after its line break: incomplete',
  [HELD.subarray(0, HELD_AT + 4), 1500, END], INCOMPLETE);
hashTest('cut-all-text', 'decision 3: a held frame cut after a line break, all of it text: shown as text',
  [HELD.subarray(0, HELD_AT + 2), 1500, END], { chat: [`${HELD.length - HELD_AT}#S`] });

// Decision 1: no timeout, one debug line after 30 s with no new data.
hashTest('wait', 'decision 1: held past 30 s from the last data, one debug line, nothing decided',
  ['73#\r', 5000, 'ok', heldFor(28500), heldLogged(0), heldFor(3000), heldLogged(1, '73#\rok'), heldFor(3000), heldLogged(1), END],
  { chat: ['73#', 'ok'] });

// Rule 4: held data holds what a file being received holds.
const HELD_LINE = '73#\r';
hashTest('stop', 'rule 4: Stop while held (VardeFM: ABORT on the next SN; VARA FM: at once): shown as text',
  [HELD_LINE, 400, async (h) => {
    await api(h.st, '/api/abort');
    await sleep(500);
    if (!h.vara) {
      h.check(!h.f.count(/^(ABORT|DISCONNECT)$/), 'waiting for the SN: no ABORT or DISCONNECT yet');
      h.f.say('SN 15.0');
    }
    await waitFor(() => h.f.count(/^ABORT$/), 3000, 'ABORT');
    await waitFor(() => idle(h.st), 8000, 'idle');
  }], { chat: ['73#'] });

const OURS = Buffer.from('our file\n');
const oursAck = frame(`\x01${ackText('ours.txt', OURS)}`);
async function sendOurs(h, headers = {}) {
  const r = await api(h.st, '/api/sendfile', OURS, { 'X-Filename': 'ours.txt', ...headers });
  if (r.status !== 200) throw new Error(`sendfile: ${r.status} ${r.txt}`);
}
const wrote = (h, re) => re.test(Buffer.concat(h.f.data).toString('latin1'));
// A hang-up that waits: none in `ms` while held, one once a hello decides it.
const hangUpWaits = (ms) => async (h) => {
  h.f.sendData(join(oursAck, HELD_LINE));
  await sleep(ms);
  h.check(!h.f.count(/^DISCONNECT$/), `no hang-up in ${ms} ms while held`);
  h.f.sendData(bytes(frame(HELLO)));
  await waitFor(() => h.f.count(/^DISCONNECT$/), 10000, 'the hang-up, once decided').finally(() => { h.f.data.length = 0; });
};
const VARDE_ONLY = { modems: ['VardeFM'], rows: null, controls: null, chat: ['73#'] };
hashTest('hold-afterfile', 'rule 4: "disconnect after my file is delivered" waits while held',
  [async (h) => {
    await sendOurs(h);
    await waitFor(() => wrote(h, /\d#/), 5000, 'our file out');
    await sleep(500);
  }, hangUpWaits(7000)],
  { ...VARDE_ONLY, settings: { autoDisconnectAfterFile: true }, env: { ORTOO_AFTER_FILE_QUIET_MS: '1000' } });
hashTest('hold-hangup', 'rule 4: the queue\'s hang-up waits while held',
  [async (h) => {
    h.f.autoAnswer = new Set(['K1PER']);
    await sendOurs(h, { 'X-To': 'K1PER' });
    await waitFor(() => wrote(h, /\d#/), 15000, 'called, our file out');
    await sleep(500);
  }, hangUpWaits(4500)],
  { ...VARDE_ONLY, noLink: true });
hashTest('hold-queue', 'rule 4: the queue does not send on the link while held',
  [HELD_LINE, 300, async (h) => {
    await sendOurs(h, { 'X-To': 'K9DST', 'X-Via1': 'K1PER' });
    await sleep(3000);
    h.check(!wrote(h, /\x01FWD /), 'no FWD while held');
    h.f.sendData(bytes(frame(HELLO)));
    await waitFor(() => wrote(h, /\x01FWD /), 12000, 'the FWD, once decided').finally(() => { h.f.data.length = 0; });
  }],
  { ...VARDE_ONLY, stored: null });
hashTest('hold-snr', 'rule 4: no S/N report while held',
  [async (h) => {
    h.f.say('SN 15.0');
    await sleep(300);
    h.f.sendData(bytes(frame(HELLO)));
    await waitFor(() => wrote(h, /\x01SNR /), 6000, 'the first report');
    const firstAt = Date.now();
    // R0LAY is the answerer: it reports only in reply to the caller's reports.
    // K1PER's report over SNR_REPLY_FRESH_MS (3 s) after R0LAY's first, so the
    // freshness rule doesn't skip the reply; the held line in the same chunk
    // (R0LAY replies once the chunk is read, so the hold must be in it; a
    // control frame after the line would decide it: no hold).
    await sleep(3500);
    h.f.say('SN 15.0');
    h.f.sendData(join(frame('\x01SNR 12.0'), HELD_LINE));
    const gap = Date.now() - firstAt;
    h.check(gap > 3000, `K1PER's report ${gap} ms after R0LAY's first (over 3000 ms)`);
    await sleep(200);
    h.f.data.length = 0;
    await sleep(12500);
    h.check(!wrote(h, /\x01SNR /), 'no report in 12.5 s while held, though K1PER reported');
    h.f.say('SN 15.0');
    h.f.sendData(bytes('4 test'));
    await waitFor(() => wrote(h, /\x01SNR /), 5000, "the reply to K1PER's report, once decided");
  }],
  { ...VARDE_ONLY, chat: ['73#', 'test'] });

// ------------------------------------------------------ split headers --

// A header cut by a burst's end, the rest any time later. Wants as for the
// hash- cases, plus:
//   joined   the debug lines '"56" was the start of a file': digits already
//            shown as chat stay so; the file is received all the same
//   chat     null: not looked at
const splitTest = (name, title, steps, want = {}) => {
  hashTest(name, title, steps, { joined: [], ...want });
  HASH_CASES[HASH_CASES.length - 1].name = `split-${name}`;
};
function noiseBytes(n) {
  const b = Buffer.alloc(n);
  for (let i = 0, s = 7; i < n; i++) { s = (s * 16807) % 2147483647; b[i] = (s >>> 8) & 255; }
  return b;
}
const DATA3 = noiseBytes(700);
const FILE3 = fileFrame('after.txt', DATA3);
const RELAY3 = fileFrame('report.txt', DATA3);
const DATA7 = noiseBytes(1234567); // a header of 7 digits
const FILE7 = fileFrame('after.txt', DATA7);
const WAIT5 = [4500, 6500];
const asMeant = (whole, n) => (h) => { h.check(whole.indexOf('#') === n, `a header of ${n} digits (zlib still packs it so)`); };
const SAVED3 = { answers: [savedAck('after.txt', DATA3)], saved: { 'after.txt': DATA3 }, rows: [savedRow('after.txt')] };
const SAVED7 = { answers: [savedAck('after.txt', DATA7)], saved: { 'after.txt': DATA7 }, rows: [savedRow('after.txt')] };
const head3 = (n) => FILE3.subarray(0, n).toString();

// T1, T3: S1-S3, decision 3.
for (let cut = 1; cut <= 3; cut++) {
  for (const gap of [6, 35]) {
    const d = head3(cut);
    splitTest(`cut${cut}-${gap}`, `T1 "715#" split after "${d}", ${gap} s: the digits stay as chat, the file saved`,
      [asMeant(FILE3, 3), d, shown([d], WAIT5), (gap - 5) * 1000, FILE3.subarray(cut)], { chat: [d], joined: [d], ...SAVED3 });
  }
}
splitTest('each-digit', 'T2 every digit and the "#" in chunks of their own, 6 s apart: saved',
  ['7', 6000, '1', 6000, '5', 6000, '#', 6000, FILE3.subarray(4)], { chat: ['7', '1', '5'], joined: ['715'], ...SAVED3 });
for (let cut = 1; cut <= 7; cut++) {
  const d = FILE7.subarray(0, cut).toString();
  splitTest(`seven${cut}`, `T3 a 7-digit header split after ${cut}, 6 s: saved`,
    [asMeant(FILE7, 7), d, shown([d], WAIT5), 1000, FILE7.subarray(cut), 1500], { chat: [d], joined: [d], ...SAVED7 });
}

// T4: S4.
const RELAYED3 = {
  answers: [relayAck('report.txt', DATA3)], stored: [['m1', 'report.txt', DATA3]],
  rows: ['relay report.txt rqueued'], controls: [fwdText('m1').slice(1)],
};
for (let cut = 1; cut <= 3; cut++) {
  for (const gap of [6, 35]) {
    const d = RELAY3.subarray(0, cut).toString();
    const steps = [asMeant(RELAY3, 3), join(FWD1, d), heldFor(gap * 1000)];
    if (gap > 30) steps.push(heldLogged(1, d));
    splitTest(`fwd${cut}-${gap}`, `T4 FWD, its header split after ${cut}, ${gap} s: nothing shown, relayed`,
      [...steps, RELAY3.subarray(cut)], RELAYED3);
  }
}

// T5: a plain number, then a frame within the 5 s.
splitTest('73-file-2', 'T5 "73", a file 2 s later: both', ['73', 2000, AFTER], { chat: ['73'], ...AFTER_SAVED });
splitTest('73-hello-2', 'T5 "73", a hello 2 s later: both', ['73', 2000, frame(HELLO)], { chat: ['73'], ...HELLO_IN });
splitTest('73-split-2', 'T5 "73", then a file whose header is split, 2 s apart: both',
  ['73', 2000, '7', 2000, FILE3.subarray(1)], { chat: ['73'], ...SAVED3 });

// T6
const BAD3 = Buffer.from(FILE3);
BAD3[4 + 3] ^= 0xff; // the stored block's length check
for (let cut = 1; cut <= 3; cut++) {
  const d = head3(cut);
  splitTest(`corrupt${cut}`, `T6 a corrupt file split after "${d}", 6 s: exactly one NACK`,
    [d, 6000, BAD3.subarray(cut)],
    { chat: [d], joined: [d], answers: [undecodable()], rows: ['rx incoming file nacked'] });
}

// T7
for (const cut of [1, 3]) {
  const d = head3(cut);
  splitTest(`drain${cut}`, `T7 split after "${d}", the rest in the drain after DISCONNECTED: saved`,
    [d, 6000, DOWN, 100, FILE3.subarray(cut), END], { chat: [d], joined: [d], ...SAVED3 });
}

// T8: S5, VardeFM.
const VARDE = { modems: ['VardeFM'], rows: null, controls: null };
const OURS_VIA = { 'X-To': 'K9DST', 'X-Via1': 'K1PER' };
splitTest('proven', 'T8 a proven Ortoo peer: the digits wait unshown, one debug line at 30 s, then the file',
  [frame(HELLO), 300, '715', heldFor(6000), heldLogged(0), heldFor(25500), heldLogged(1, '715'), FILE3.subarray(3)],
  { modems: ['VardeFM'], ...HELLO_IN, ...SAVED3 });
splitTest('proven-end', 'T8 a proven peer\'s digits at the link\'s end: shown as text',
  [frame(HELLO), 300, '56', heldFor(6000), END], { modems: ['VardeFM'], ...HELLO_IN, chat: ['56'] });
const splitHangUp = (ms) => async (h) => {
  h.f.sendData(join(oursAck, FILE3.subarray(0, 3)));
  await sleep(ms);
  h.check(!h.f.count(/^DISCONNECT$/), `no hang-up in ${ms} ms with the header's digits in`);
  h.f.sendData(FILE3.subarray(3));
  await waitFor(() => h.f.count(/^DISCONNECT$/), 10000, 'the hang-up, once the file is in').finally(() => { h.f.data.length = 0; });
};
splitTest('hold-hangup', 'T8 the queue\'s hang-up waits', [async (h) => {
  h.f.autoAnswer = new Set(['K1PER']);
  await sendOurs(h, { 'X-To': 'K1PER' });
  await waitFor(() => wrote(h, /\d#/), 15000, 'called, our file out');
  await sleep(500);
}, splitHangUp(7000)], { ...VARDE, noLink: true, saved: { 'after.txt': DATA3 } });
splitTest('hold-afterfile', 'T8 "disconnect after my file is delivered" waits', [async (h) => {
  await sendOurs(h);
  await waitFor(() => wrote(h, /\d#/), 5000, 'our file out');
  await sleep(500);
}, splitHangUp(12000)], { // past the 5 s, the quiet second and the 3 s wait for a first S/N report
  ...VARDE, saved: { 'after.txt': DATA3 }, settings: { autoDisconnectAfterFile: true }, env: { ORTOO_AFTER_FILE_QUIET_MS: '1000' },
});
for (const [id, what, first] of [['queue', 'a proven peer', frame(HELLO)], ['queue-fwd', 'a FWD pending', FWD1]]) {
  const whole = id === 'queue' ? FILE3 : RELAY3;
  splitTest(`hold-${id}`, `T8 the queue does not send on the link (${what})`,
    [first, 300, whole.subarray(0, 3), 300, async (h) => {
      await sendOurs(h, OURS_VIA);
      await sleep(8000);
      h.check(!wrote(h, /\x01FWD /), 'no FWD of ours in 8 s with the header\'s digits in');
      h.f.sendData(whole.subarray(3));
      await waitFor(() => wrote(h, /\x01FWD /), 12000, 'our FWD, once the file is in').finally(() => { h.f.data.length = 0; });
    }], { ...VARDE, stored: null, saved: id === 'queue' ? { 'after.txt': DATA3 } : {} });
}
splitTest('hold-5', 'T8 any other peer: the queue waits the 5 s, no longer', ['73', 300, async (h) => {
  await sendOurs(h, OURS_VIA);
  await sleep(3000);
  h.check(!wrote(h, /\x01FWD /), 'no FWD of ours within the 5 s');
  await waitFor(() => wrote(h, /\x01FWD /), 9000, 'our FWD, once "73" is shown').finally(() => { h.f.data.length = 0; });
}], { ...VARDE, stored: null, chat: ['73'] });
splitTest('hold-snr', 'T8 no S/N report', [async (h) => {
  h.f.say('SN 15.0');
  await sleep(300);
  h.f.sendData(bytes(frame(HELLO)));
  await waitFor(() => wrote(h, /\x01SNR /), 6000, 'the first report');
  h.f.sendData(FILE3.subarray(0, 3));
  await sleep(200);
  h.f.data.length = 0;
  await sleep(12500);
  h.check(!wrote(h, /\x01SNR /), 'no report in 12.5 s with the header\'s digits in');
  h.f.say('SN 15.0');
  h.f.sendData(FILE3.subarray(3));
  await waitFor(() => wrote(h, /\x01SNR /), 5000, 'the report, with the ACK');
}], { ...VARDE, answers: SAVED3.answers, saved: SAVED3.saved });
splitTest('hold-stop', 'T8 Stop waits for the next SN, then the digits are shown as text',
  [frame(HELLO), 300, '715', 6500, async (h) => {
    await api(h.st, '/api/abort');
    await sleep(500);
    h.check(!h.f.count(/^(ABORT|DISCONNECT)$/), 'waiting for the SN: no ABORT or DISCONNECT yet');
    h.f.say('SN 15.0');
    await waitFor(() => h.f.count(/^ABORT$/), 3000, 'ABORT');
    await waitFor(() => idle(h.st), 8000, 'idle');
  }], { ...VARDE, chat: ['715'] });
splitTest('proven-vara', 'S5 is VardeFM only: on VARA FM the digits show after 5 s',
  [frame(HELLO), 300, '73', shown(['73'], WAIT5)], { modems: ['VARA FM'], ...HELLO_IN, chat: ['73'] });
splitTest('proven-newlink', 'S5 is for that link only: on the next the digits show after 5 s',
  [frame(HELLO), 300, END, LINK, '73', shown(['73'], WAIT5)], { ...HELLO_IN, chat: ['73'] });

// T9-T13: what must stay.
splitTest('73-alone', 'T9 plain "73", no line end: shown at 5 s, one line at 35 s, nothing sent',
  ['73', shown(['73'], WAIT5), 30000], { chat: ['73'] });
for (const gap of [6, 35]) {
  splitTest(`73-file-${gap}`, `T10 "73", a file ${gap} s later: both`, ['73', gap * 1000, AFTER], { chat: ['73'], ...AFTER_SAVED });
  splitTest(`73-hello-${gap}`, `T10 "73", a hello ${gap} s later: both`, ['73', gap * 1000, frame(HELLO)], { chat: ['73'], ...HELLO_IN });
}
for (const [id, next] of [['text', ' for now'], ['tag', '#hashtag'], ['88', '88']]) {
  splitTest(`73-${id}`, `T11 "73", then "${next}" 6 s later: two lines`, ['73', 6000, next, 5500], { chat: ['73', next] });
}
for (const [id, wait] of [['early', 300], ['shown', 6000]]) {
  splitTest(`newlink-${id}`, `T12 "51", the link's end (${wait} ms), "#..." on a new link: shown, never joined`,
    ['51', wait, END, shown(['51'], [0, 12000]), LINK, AFTER.subarray(AFTER.indexOf('#'))], { chat: null });
}
for (let cut = 1; cut <= 3; cut++) {
  splitTest(`gap2-${cut}`, `T13 split after "${head3(cut)}", 2 s: saved, nothing shown`,
    [head3(cut), 2000, FILE3.subarray(cut)], SAVED3);
}

// -------------------------------------------- frames split across bursts --

// A "<count> " frame cut by a burst's end, the rest any time later (P1-P3).
// Wants as for the split- cases, plus:
//   rejoined  the debug lines '"24" was the start of a control message' (or
//             "chat message"): text already shown as chat stays so, and the
//             frame is taken all the same
const partTest = (name, title, steps, want = {}) => {
  hashTest(name, title, steps, { joined: [], rejoined: [], ...want });
  HASH_CASES[HASH_CASES.length - 1].name = `part-${name}`;
};
const P_FWD = bytes(FWD1);
const P_SP = P_FWD.indexOf(' ');
const P_COUNT = P_FWD.subarray(0, P_SP).toString(); // "24"
const P_BODY = P_SP + 8;                             // inside "\x01FWD m1 N3LO..."
const P_SNR = bytes(frame('\x01SNR +5'));
const P_SNR_CUT = 6;                                 // "7 \x01SNR" | " +5"
const P_FWD_IN = { ...RELAYED, controls: [fwdText('m1').slice(1)] };
const P_PROVEN = { ...RELAYED, controls: ['ORTOO 1', fwdText('m1').slice(1)] };
const P_DROPPED = (text) => `incomplete control message dropped: ${JSON.stringify(text)}`;
const P_WAIT_LOG = /\] control message waiting 30 s for the rest: (.*)/g;
const waitLogged = (n) => async (h) => {
  const lines = [...fs.readFileSync(h.st.debugLog, 'utf8').matchAll(P_WAIT_LOG)].map((m) => m[1]);
  h.check(lines.length === n, `debug line for a waiting control message: ${JSON.stringify(lines)} (wanted ${n})`);
};

// T1-T9: a FWD split.
partTest('fwd-count', 'T1 FWD split after its count, the rest and the file 6 s later: relayed',
  [P_COUNT, shown([P_COUNT], WAIT5), 1000, join(P_FWD.subarray(P_SP), ANN)], { ...P_FWD_IN, chat: [P_COUNT], rejoined: [P_COUNT] });
partTest('fwd-count-later', 'T2 the same, the file 2 s after the rest: relayed, no false ACK',
  [P_COUNT, 6000, P_FWD.subarray(P_SP), 2000, ANN], { ...P_FWD_IN, chat: [P_COUNT], rejoined: [P_COUNT] });
partTest('fwd-space', 'T3 FWD split after "24 ": relayed',
  [`${P_COUNT} `, 6000, join(P_FWD.subarray(P_SP + 1), ANN)], { ...P_FWD_IN, chat: [`${P_COUNT} `], rejoined: [`${P_COUNT} `] });
partTest('fwd-body', 'T4 FWD split inside its body, 6 s: waits unshown, relayed',
  [P_FWD.subarray(0, P_BODY), heldFor(6000), join(P_FWD.subarray(P_BODY), ANN)], P_FWD_IN);
partTest('fwd-body-later', 'T5 the same, the file 2 s after the rest: relayed, no false ACK',
  [P_FWD.subarray(0, P_BODY), heldFor(6000), P_FWD.subarray(P_BODY), 2000, ANN], P_FWD_IN);
partTest('fwd-body-35', 'T6 FWD split inside its body, 35 s: waits unshown, relayed',
  [P_FWD.subarray(0, P_BODY), heldFor(35000), join(P_FWD.subarray(P_BODY), ANN)], P_FWD_IN);
partTest('fwd-body-2', 'T7 FWD split inside its body, 2 s: relayed (as before)',
  [P_FWD.subarray(0, P_BODY), 2000, join(P_FWD.subarray(P_BODY), ANN)], P_FWD_IN);
partTest('fwd-proven-count', 'T8 a proven peer (VardeFM): the count waits unshown (S5), relayed',
  [frame(HELLO), 1000, P_COUNT, 6000, join(P_FWD.subarray(P_SP), ANN)], { modems: ['VardeFM'], ...P_PROVEN });
partTest('fwd-proven-count-vara', 'T8 after a hello on VARA FM: the count shows at 5 s, relayed all the same',
  [frame(HELLO), 1000, P_COUNT, 6000, join(P_FWD.subarray(P_SP), ANN)], { modems: ['VARA FM'], ...P_PROVEN, chat: [P_COUNT], rejoined: [P_COUNT] });
partTest('fwd-proven-body', 'T9 a proven peer, FWD split inside its body: relayed',
  [frame(HELLO), 1000, P_FWD.subarray(0, P_BODY), 6000, join(P_FWD.subarray(P_BODY), ANN)], P_PROVEN);

// T10-T13: other control messages.
partTest('hello-count', 'T10 hello split after its count: taken as the hello',
  ['9', 6000, ' \x01ORTOO 1\r'], { ...HELLO_IN, chat: ['9'], rejoined: ['9'] });
partTest('hello-body', 'T11 hello split inside its body: waits unshown, taken',
  ['9 \x01ORT', heldFor(6000), 'OO 1\r'], HELLO_IN);
partTest('snr-body', 'T12 an S/N report split inside its body: waits unshown, taken',
  [P_SNR.subarray(0, P_SNR_CUT), heldFor(6000), P_SNR.subarray(P_SNR_CUT)], { controls: ['SNR +5'] });
partTest('ack-body', 'T13 the ACK for our file split inside its body: our file delivered', [async (h) => {
  await sendOurs(h);
  await waitFor(() => wrote(h, /\d#/), 5000, 'our file out');
  await sleep(500);
  h.f.sendData(bytes(oursAck).subarray(0, 12));
  await sleep(6000);
  h.f.sendData(bytes(oursAck).subarray(12));
  await waitFor(() => [...h.st.rows.values()].some((e) => e.name === 'ours.txt' && e.status === 'delivered'), 5000, 'ours.txt delivered')
    .finally(() => { h.f.data.length = 0; }); // our own file frame and hello: not answers
}], { ...VARDE });
// T13b: cut before a number, the rest starts like a header ("600 73 notes.txt").
const P_NOTES = Buffer.alloc(600, 'notes 73\n');
const ackSplitAtSize = (name) => async (h) => {
  const ack = bytes(frame(`\x01${ackText(name, P_NOTES)}`));
  const r = await api(h.st, '/api/sendfile', P_NOTES, { 'X-Filename': encodeURIComponent(name) });
  if (r.status !== 200) throw new Error(`sendfile: ${r.status} ${r.txt}`);
  await waitFor(() => wrote(h, /\d#/), 5000, 'our file out');
  await sleep(500);
  const cut = ack.indexOf(' 600 ') + 1; // "...\x01ACK c8713136 " | "600 73 notes.txt"
  h.f.sendData(ack.subarray(0, cut));
  await sleep(6000);
  h.f.sendData(ack.subarray(cut));
  await waitFor(() => [...h.st.rows.values()].some((e) => e.name === name && e.status === 'delivered'), 5000, `${name} delivered`)
    .finally(() => { h.f.data.length = 0; }); // our own file frame and hello: not answers
};
partTest('ack-size', 'T13b the ACK for our file split before its size, 6 s: our file delivered',
  [ackSplitAtSize('73 notes.txt')], { ...VARDE });
partTest('ack-utf8', 'T13d the same for "café notes.txt": UTF-8 in a control message joins',
  [ackSplitAtSize('café notes.txt')], { ...VARDE });
// T13c: the bytes that fill a cut control's count are the start of a chat frame:
// not on a frame boundary, so the control is dropped and the chat read alone.
partTest('ctl-binary', 'T13c a control message cut, then chat frames that fill its count: chat shown, control dropped',
  [P_SNR.subarray(0, P_SNR_CUT), heldFor(6000), join(frame('hello'), frame('see you'))],
  { chat: ['hello', 'see you'], controls: [P_DROPPED('\x01SNR')] });

// T14-T17: chat frames, and plain lines that must stay as they are.
partTest('chat-count', 'T14 "5", then " hello" and a file 6 s later: "5", "hello", the file saved',
  ['5', shown(['5'], WAIT5), 1000, join(' hello', AFTER)], { chat: ['5', 'hello'], rejoined: ['5'], ...AFTER_SAVED });
partTest('chat-body', 'T15 "5 hel", then "lo" and a file 6 s later: "5 hel", "lo", the file saved',
  ['5 hel', shown(['5 hel'], WAIT5), 1000, join('lo', AFTER)], { chat: ['5 hel', 'lo'], rejoined: ['5 hel'], ...AFTER_SAVED });
partTest('chat-2', 'T16 "5", then " hello" and a file 2 s later: "hello", the file saved (as before)',
  ['5', 2000, join(' hello', AFTER)], { chat: ['hello'], ...AFTER_SAVED });
partTest('min', 'T17 "5 min", then "utes" + CR 6 s later: two lines (as before)',
  ['5 min', 6000, 'utes\r'], { chat: ['5 min', 'utes'] });
partTest('73de', 'T17 "73", then " de W1AW" + CR 6 s later: two lines (as before)',
  ['73', 6000, ' de W1AW\r'], { chat: ['73', ' de W1AW'] });

// T18-T22: limits and holds.
partTest('ctl-end', 'T18 a control message cut, then the link\'s end: dropped, nothing shown',
  [P_SNR.subarray(0, P_SNR_CUT), 1000, END], { controls: [P_DROPPED('\x01SNR')] });
partTest('ctl-long', 'T19 a count over 512 after \\x01: dropped after 5 s (as before)',
  ['999 \x01SNR', 6000], { controls: [P_DROPPED('\x01SNR')] });
partTest('hold-hangup', 'T20 the queue\'s hang-up waits for a control message cut short', [async (h) => {
  h.f.autoAnswer = new Set(['K1PER']);
  await sendOurs(h, { 'X-To': 'K1PER' });
  await waitFor(() => wrote(h, /\d#/), 15000, 'called, our file out');
  await sleep(500);
  h.f.sendData(join(oursAck, P_SNR.subarray(0, P_SNR_CUT)));
  await sleep(7000);
  h.check(!h.f.count(/^DISCONNECT$/), 'no hang-up in 7 s with a control message cut short');
  h.f.sendData(P_SNR.subarray(P_SNR_CUT));
  await waitFor(() => h.f.count(/^DISCONNECT$/), 10000, 'the hang-up, once it is in').finally(() => { h.f.data.length = 0; });
}], { ...VARDE, noLink: true });
partTest('fwd-then-ctl', 'T21 a FWD, then a control message cut short: the FWD dropped (F3, as before)',
  [FWD1, 300, P_SNR.subarray(0, P_SNR_CUT), 6000, P_SNR.subarray(P_SNR_CUT)], { answers: [DROPPED], controls: null, chat: null });
partTest('ctl-30s', 'T22 a control message waiting 30 s: one debug line, then taken',
  [P_SNR.subarray(0, P_SNR_CUT), heldFor(28500), waitLogged(0), 3500, waitLogged(1), P_SNR.subarray(P_SNR_CUT)], { controls: ['SNR +5'] });

// ----------------------------------------------------------------- Ortoo --

const stations = new Set();
let runs = 0;

function startOrtoo({ call, port, http: httpPort, serverJs = SERVER_JS, kiss = DEAD_KISS, extra = {}, env = {} }) {
  const st = { call, http: httpPort, logs: [], rows: new Map(), state: null };
  st.dir = path.join(workdir, `${String(++runs).padStart(2, '0')}-${call}`);
  st.files = path.join(st.dir, 'files');
  st.debugLog = path.join(st.dir, 'ortoo-debug.log');
  fs.mkdirSync(st.files, { recursive: true });
  const file = path.join(st.dir, 'settings.json');
  fs.writeFileSync(file, JSON.stringify({
    callsign: call, varaHost: '127.0.0.1', varaCmdPort: port, varaDataPort: port + 1,
    httpPort, listen: true, modem: 'auto', saveLog: false, autoDisconnectAfterFile: false, downloadDir: st.files,
    kissHost: '127.0.0.1', kissPort: kiss, // never 8100
    ...extra,
  }, null, 2));
  const o = fs.openSync(path.join(st.dir, 'server.out'), 'a');
  st.proc = spawn(process.execPath, [serverJs], {
    env: { ...process.env, ...env, ORTOO_SETTINGS: file, PORT: String(httpPort) }, stdio: ['ignore', o, o], windowsHide: true,
  });
  fs.closeSync(o);
  stations.add(st);
  watch(st);
  return st;
}

function watch(st) {
  const retry = () => { if (!st.stopped) setTimeout(() => watch(st), 200); };
  const req = http.get({ host: '127.0.0.1', port: st.http, path: '/api/events' }, (res) => {
    let buf = '';
    res.setEncoding('utf8');
    res.on('data', (chunk) => {
      buf += chunk;
      let i;
      while ((i = buf.indexOf('\n\n')) !== -1) {
        const block = buf.slice(0, i);
        buf = buf.slice(i + 2);
        const ev = /^event: (.*)$/m.exec(block);
        const data = /^data: (.*)$/m.exec(block);
        if (!ev || !data) continue;
        const d = JSON.parse(data[1]);
        if (ev[1] === 'init') { st.state = d.state; for (const e of d.deliveries || []) st.rows.set(e.id, e); }
        if (ev[1] === 'delivery') st.rows.set(d.id, d);
        if (ev[1] === 'state') st.state = d;
        if (ev[1] === 'log') st.logs.push({ ...d, at: Date.now() });
      }
    });
    res.on('error', () => {});
    res.on('close', retry);
  });
  req.on('error', retry);
  st.sse = req;
}

async function stopOrtoo(st) {
  if (st.stopped) return;
  st.stopped = true;
  stations.delete(st);
  if (st.sse) st.sse.destroy();
  if (st.proc.exitCode !== null || st.proc.signalCode !== null) return;
  await new Promise((resolve) => { st.proc.once('exit', resolve); st.proc.kill(); });
}

function api(st, p, body, headers = {}) {
  const raw = Buffer.isBuffer(body);
  const data = raw ? body : Buffer.from(JSON.stringify(body || {}));
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1', port: st.http, path: p, method: 'POST',
      headers: { 'Content-Length': data.length, 'Content-Type': raw ? 'application/octet-stream' : 'application/json', ...headers },
    }, (res) => {
      let txt = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { txt += c; });
      res.on('end', () => resolve({ status: res.statusCode, txt }));
    });
    req.on('error', reject);
    req.end(data);
  });
}

const online = (st) => !!st.state && st.state.vara === 'online' && !!st.state.modem;
const idle = (st) => !!st.state && st.state.session === 'idle';
const connected = (st) => !!st.state && st.state.session === 'connected';

async function linkUp(st, f, { outgoing = false } = {}) {
  await waitFor(() => idle(st), 10000, 'idle');
  if (outgoing) {
    await api(st, '/api/connect', { callsign: 'K1PER' });
    await waitFor(() => f.calling, 3000, 'CONNECT');
  }
  f.calling = false;
  f.linked = true;
  f.say(outgoing ? `CONNECTED ${st.call} K1PER NARROW` : `CONNECTED K1PER ${st.call} NARROW`);
  await waitFor(() => connected(st), 5000, 'connected');
  await sleep(200);
}

function linkDown(f) {
  if (!f.linked) return;
  f.linked = false;
  f.say('DISCONNECTED');
}

// ------------------------------------------------------------- scenarios --

const results = [];
const wanted = (name) => !only || only.some((o) => (o.endsWith('*') ? name.startsWith(o.slice(0, -1)) : o === name));

async function result(name, title, modem, fn) {
  out(`--- ${name} [${modem}]: ${title}`);
  const r = { name, title, modem, fails: [], checks: 0, began: Date.now() };
  const check = (ok, what) => {
    r.checks++;
    if (!ok) r.fails.push(what);
    out(`   ${ok ? 'ok  ' : 'FAIL'} ${what}`);
  };
  try { await fn(check); } catch (err) { check(false, `error: ${err.message}`); }
  r.ok = r.checks > 0 && !r.fails.length;
  r.secs = Math.round((Date.now() - r.began) / 1000);
  results.push(r);
}

async function runCase(st, f, c, check) {
  await linkUp(st, f);
  const logFrom = st.logs.length;
  const debugFrom = fs.statSync(st.debugLog).size;
  const chat = () => st.logs.slice(logFrom).filter((l) => l.kind === 'rx');
  const controls = () => fs.readFileSync(st.debugLog).subarray(debugFrom).toString('utf8')
    .split(/\r?\n/).map((l) => /\] CTRL < (.*)$/.exec(l)).filter(Boolean).map((m) => m[1]);
  const saved = () => {
    const p = c.file && path.join(st.files, c.file);
    return !!p && fs.existsSync(p) && fs.readFileSync(p).equals(FILE_DATA);
  };

  const sentAt = [];
  for (const step of c.steps) {
    if (typeof step === 'number') { await sleep(step); continue; }
    sentAt.push(Date.now());
    if (step === END) linkDown(f); else f.sendData(bytes(step));
  }
  const last = sentAt.length - 1;
  const texts = c.chat.map((w) => w.text);
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const done = () => same(chat().map((l) => l.text), texts) && same(controls(), c.controls) && (!c.file || saved());
  const deadline = sentAt[last] + LONGEST_WAIT;
  while (!done() && Date.now() < deadline) await sleep(40);
  await sleep(150);

  // The link's end shows whatever was still held, so nothing extra can hide.
  linkDown(f);
  await waitFor(() => idle(st), 10000, 'idle after the case');
  await sleep(150);

  const got = chat();
  const textOk = same(got.map((l) => l.text), texts);
  const shown = got.map((l) => `${JSON.stringify(l.text.length > 90 ? `${l.text.slice(0, 90)}…` : l.text)} +${l.at - sentAt[0]} ms`).join(', ');
  check(textOk, `chat: ${shown || 'none'}${textOk ? '' : ` (wanted ${JSON.stringify(texts)})`}`);
  if (textOk) {
    c.chat.forEach((w, i) => {
      const ms = got[i].at - sentAt[w.at ?? last];
      check(ms >= w.within[0] && ms <= w.within[1], `line ${i + 1} ${ms} ms after its chunk (wanted ${w.within[0]}-${w.within[1]})`);
      check(got[i].peer === 'K1PER', `line ${i + 1} from ${got[i].peer}`);
    });
  }
  const ctl = controls();
  check(same(ctl, c.controls), `control messages: ${JSON.stringify(ctl)} (wanted ${JSON.stringify(c.controls)})`);
  const received = st.logs.slice(logFrom).filter((l) => /^(Received file |Incoming file|File .* incomplete)/.test(l.text));
  if (c.file) check(saved(), `${c.file} saved whole`);
  else check(received.length === 0, `no file: ${JSON.stringify(received.map((l) => l.text))}`);
}

async function runModem(modem, make, port, httpPort) {
  const cases = CASES.filter((c) => wanted(c.name));
  if (!cases.length || !onModem(modem)) return;
  const f = make(port);
  const st = startOrtoo({ call: modem === 'VardeFM' ? 'N0FAK' : 'V0ARA', port, http: httpPort });
  try {
    await waitFor(() => online(st) && st.state.modem.name === modem && f.dataSock, 20000, `online on ${modem}`);
    await sleep(500);
    for (const c of cases) await result(c.name, c.title, modem, (check) => runCase(st, f, c, check));
  } finally {
    await stopOrtoo(st);
    f.stop();
    await sleep(300);
  }
}

function kissListener(port) {
  const k = { sock: null, data: [] };
  const srv = net.createServer((sock) => {
    k.sock = sock;
    sock.on('error', () => {});
    sock.on('data', (d) => k.data.push(Buffer.from(d)));
  });
  srv.on('error', (err) => { k.error = err; });
  srv.listen(port, '127.0.0.1');
  k.frames = () => Buffer.concat(k.data).toString('latin1').split('\xc0').filter(Boolean);
  k.stop = () => { if (k.sock) k.sock.destroy(); srv.close(); };
  return k;
}

// The control messages Ortoo wrote to the data port, less those that go by
// themselves (hello, S/N reports).
function controlsSent(f) {
  let rest = Buffer.concat(f.data).toString('latin1');
  const list = [];
  for (let m; (m = /^(\d{1,6}) /.exec(rest));) {
    const end = m[0].length + Number(m[1]);
    const text = rest.slice(m[0].length, end);
    rest = rest.slice(end);
    if (!/^\x01(ORTOO|SNR) /.test(text)) list.push(text.replace(/^\x01/, ''));
  }
  if (rest) list.push(`not a message: ${JSON.stringify(rest.slice(0, 40))}`);
  return list;
}

const fileId = (name, data) => `${name} ${data.length} ${zlib.crc32(data).toString(16)}`;

function savedHere(st) {
  return fs.readdirSync(st.files, { withFileTypes: true }).filter((e) => e.isFile())
    .map((e) => fileId(e.name, fs.readFileSync(path.join(st.files, e.name)))).sort();
}

function storedForRelay(st) {
  try {
    return JSON.parse(fs.readFileSync(path.join(st.dir, 'relay-queue.json'), 'utf8')).items
      .filter((i) => i.kind === 'file')
      .map((i) => `${i.msgid} for ${i.dest}: ${fileId(i.name, fs.readFileSync(path.join(st.dir, 'relay-queue', `${i.id}.dat`)))}`);
  } catch (err) {
    return [`relay queue not readable: ${err.code || err.message}`];
  }
}

// A split megabyte can show as thousands of lines.
const clip = (text) => (text.length > 700 ? `${text.slice(0, 700)}… (${text.length} characters)` : text);

async function runFreshCase({ modem, make, port, httpPort }, c, check) {
  const vara = modem === 'VARA FM';
  const f = make(port);
  const kiss = kissListener(FWD_KISS);
  const st = startOrtoo({ call: RELAY_CALL, port, http: httpPort, kiss: FWD_KISS, extra: { relayFiles: true, ...c.settings }, env: c.env });
  try {
    await sleep(100);
    if (kiss.error) throw kiss.error;
    await waitFor(() => online(st) && st.state.modem.name === modem && f.dataSock && (!vara || (kiss.sock && st.state.kiss === 'online')),
      20000, `online on ${modem}`);
    if (!c.noLink) await linkUp(st, f);
    f.data.length = 0;

    const h = { st, f, vara, check, at: 0 };
    for (const step of c.steps) {
      if (typeof step === 'number') await sleep(step);
      else if (typeof step === 'function') await step(h);
      else if (step === DOWN) linkDown(f);
      else if (step === END) { linkDown(f); await waitFor(() => idle(st), 8000, 'idle'); } else if (step === LINK) await linkUp(st, f);
      else { h.at = Date.now(); f.sendData(bytes(step)); }
    }

    const want = {
      chat: c.chat,
      sent: c.answers.filter((a) => !a.vara && (!vara || !(a.varde || a.kiss))).map((a) => a.text),
      broadcast: vara ? c.answers.filter((a) => a.kiss || a.vara).length : 0,
      saved: Object.entries(c.saved).map(([name, data]) => fileId(name, data)).sort(),
      stored: c.stored && c.stored.map(([id, name, data]) => `${id} for K9DST: ${fileId(name, data)}`),
    };
    if (!c.stored) delete want.stored;
    if (c.rows) {
      want.rows = c.rows.map((r) => (typeof r === 'string' ? r : r[vara ? 'vara' : 'varde']));
      want.receiving = c.rows.length;
      want.frames = want.broadcast;
    }
    if (c.controls) want.controls = c.controls;
    if (c.joined) want.joined = c.joined;
    if (c.rejoined) want.rejoined = c.rejoined;
    if (!c.chat) delete want.chat;
    const got = () => {
      const all = observed();
      return Object.fromEntries(Object.keys(want).map((k) => [k, all[k]()]));
    };
    const observed = () => ({
      chat: () => st.logs.filter((l) => l.kind === 'rx').map((l) => l.text),
      sent: () => controlsSent(f),
      broadcast: () => kiss.frames().filter((x) => x.includes('NACK')).length,
      saved: () => savedHere(st),
      stored: () => storedForRelay(st),
      rows: () => [...st.rows.values()].map((e) => `${e.dir} ${e.name} ${e.status}`),
      receiving: () => st.logs.filter((l) => l.text.startsWith('Receiving a file')).length,
      frames: () => kiss.frames().length,
      controls: () => debugFound(/\] CTRL < (.*)$/),
      joined: () => debugFound(/\] "(\d+)" was the start of a file$/),
      rejoined: () => debugFound(/\] "(.*)" was the start of a (?:control|chat) message$/),
    });
    const debugFound = (re) => fs.readFileSync(st.debugLog, 'utf8').split(/\r?\n/)
      .map((l) => re.exec(l)).filter(Boolean).map((m) => m[1]);
    const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
    const deadline = Date.now() + 3000;
    while (!same(got(), want) && Date.now() < deadline) await sleep(100);
    await sleep(600); // and nothing more
    const g = got();
    for (const k of Object.keys(want)) {
      const ok = same(g[k], want[k]);
      check(ok, `${k}: ${clip(JSON.stringify(g[k]))}${ok ? '' : ` (wanted ${clip(JSON.stringify(want[k]))})`}`);
    }
  } finally {
    await stopOrtoo(st); // before its queue calls the next hop
    f.stop();
    kiss.stop();
    await sleep(200);
  }
}

async function runFresh(cases, modem, make, port, httpPort) {
  if (!onModem(modem)) return;
  for (const c of cases.filter((x) => wanted(x.name) && (!x.modems || x.modems.includes(modem)))) {
    await result(c.name, c.title, modem, (check) => runFreshCase({ modem, make, port, httpPort }, c, check));
  }
}

// Well-formed traffic both ways on VARA FM: the same at fc7b0a0 and now.
async function varaSame(check) {
  const base = path.join(workdir, `baseline-${BASELINE_REV}`);
  const git = (...a) => execFileSync('git', a, { cwd: REPO, maxBuffer: 1 << 26 });
  for (const f of git('ls-tree', '-r', '--name-only', BASELINE_REV).toString().split('\n').filter(Boolean)) {
    if (!/^(server\.js|deliveries\.js|relay-store\.js|form-loader\.js|package\.json|settings\.default\.json|public\/|forms\/)/.test(f)) continue;
    const to = path.join(base, f);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.writeFileSync(to, git('show', `${BASELINE_REV}:${f}`));
  }

  const f = fakeVara(7860);
  const runOnce = async (serverJs) => {
    f.reset();
    const st = startOrtoo({ call: 'V0ARA', port: 7860, http: 3392, serverJs });
    await waitFor(() => online(st) && f.dataSock, 20000, 'V0ARA online');
    await sleep(800);
    const answers = [];
    const post = async (p, body, headers) => { const r = await api(st, p, body, headers); answers.push(`${p} ${r.status} ${r.txt}`); };
    for (const outgoing of [false, true]) {
      await linkUp(st, f, { outgoing });
      const incoming = fileFrame(outgoing ? 'in2.txt' : 'in1.txt', FILE_DATA);
      for (const chunk of [
        '4 test', '4 copy', '4 10-4', frame('73 for now'), `${frame('599 here')}${frame('see you')}`,
        '20 hello', ', how copy now?', `${frame('test')}1`, '0 73 for now',
        frame(HELLO), frame('\x01SNR 12.0'), EMOJI.subarray(0, EMOJI_CUT), EMOJI.subarray(EMOJI_CUT), frame(LONG),
        join(frame('file coming'), incoming.subarray(0, 1)), incoming.subarray(1), 'bye for now\r',
      ]) {
        f.sendData(bytes(chunk));
        await sleep(200);
      }
      await post('/api/send', { text: '73 for now' });
      await post('/api/cq');
      await post('/api/broadcast', { text: `599 here\n${LONG} and more` });
      await sleep(200);
      await post('/api/sendfile', Buffer.from('our file\n'), { 'X-Filename': outgoing ? 'out2.txt' : 'out1.txt' });
      f.say('BUFFER 20');
      await sleep(200);
      f.say('BUFFER 0');
      await sleep(400);
      linkDown(f);
      await waitFor(() => idle(st), 5000, 'idle');
    }
    await sleep(300);
    const rec = {
      cmd: f.lines.map((x) => x.l),
      data: Buffer.concat(f.data).toString('hex'),
      log: st.logs.map((l) => `${l.kind}: ${l.text.split(st.files).join('<files>')}`).filter((l) => !/KISS/.test(l)),
      answers,
    };
    await stopOrtoo(st);
    f.kick();
    await sleep(400);
    return rec;
  };
  try {
    const before = await runOnce(path.join(base, 'server.js'));
    const now = await runOnce(SERVER_JS);
    check(before.log.filter((l) => l.startsWith('rx: ')).length >= 20 && before.data.length > 0, 'the reference run carried the traffic');
    for (const k of ['cmd', 'data', 'log', 'answers']) {
      const same = JSON.stringify(before[k]) === JSON.stringify(now[k]);
      check(same, `${k}: ${same ? `identical (${before[k].length})` : `differ\n      before: ${JSON.stringify(before[k])}\n      now:    ${JSON.stringify(now[k])}`}`);
    }
  } finally {
    f.stop();
  }
}

async function main() {
  out(`workdir ${workdir}`);
  let fatal = null;
  try {
    await runModem('VardeFM', (p) => fakeVarde(p, { goBox: false }), 7850, 3391);
    await runModem('VARA FM', fakeVara, 7860, 3392);
    for (const cases of [FWD_CASES, HASH_CASES]) {
      await runFresh(cases, 'VardeFM', (p) => fakeVarde(p, { goBox: false }), 7850, 3391);
      await runFresh(cases, 'VARA FM', fakeVara, 7860, 3392);
    }
    if (wanted('vara-same') && onModem('VARA FM')) await result('vara-same', `well-formed traffic both ways: as at ${BASELINE_REV}`, 'VARA FM', varaSame);
  } catch (err) {
    fatal = err;
  }
  for (const st of [...stations]) await stopOrtoo(st);
  console.log('');
  for (const r of results) {
    console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name.padEnd(20)} [${r.modem}] ${r.title}  (${r.secs} s)`);
    for (const what of r.fails) console.log(`        FAIL ${what}`);
  }
  if (fatal) console.log(`ERROR ${fatal.stack}`);
  const passed = results.filter((r) => r.ok).length;
  const allPass = !fatal && results.length > 0 && passed === results.length;
  console.log(`\n${passed} passed, ${results.length - passed} failed (of ${results.length})${allPass ? ' - ALL PASS' : ''}`);
  console.log(`logs: ${workdir}`);
  process.exit(allPass ? 0 : 1);
}

main();
