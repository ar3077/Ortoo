// docs-test.js - the guides (docs\HOW-TO-START-UP.md = the Full Guide, docs\QUICK-START.md = the
// Quick Start): what the 2e by-hand run on a clean PC asked them to say. No servers, no network,
// nothing written; about a second.
//
//   node tools/docs-test.js [--only name,name]
//
// ascii       every tracked file in bin\, installer\ and docs\ is ASCII (the build refuses a non-ASCII
//             guide; Windows PowerShell 5.1 reads bin\ without a BOM as ANSI). docs\vardefm-analysis.md
//             is exempt (not shipped).
// bytes       (p013 item 2) no raw control or invisible character in any tracked text file: C0/C1
//             controls but TAB/CR/LF, DEL, NBSP, soft hyphen, zero-width and bidi marks, U+FEFF;
//             written as escapes instead. Allowed: bundle\README.txt's leading BOM, U+200D between
//             two emoji (test data).
// uninstall   the Full Guide's Uninstall section: received files and chat logs are kept either way.
// test-yes    Station Setup's Test PTT and Test tone ask a Yes/No question: both guides say "then Yes",
//             never "then OK".
// power       Windows' power mode "Best performance" (2e: about 6 modem underruns a minute on
//             Recommended, under 1 on Best performance): the Quick Start's install step, the Full
//             Guide's install section, and its "buffer underrun or overrun now and then" entry (Power
//             mode on Windows 11, its "Plugged in" choice where there are two, Windows 10's slider and
//             what to do without one, the numbers; power saving "may be" the cause; no longer only the
//             High performance power plan).
// download    Edge's warning on the unsigned Setup.exe, as seen in 2e: "<file> isn't commonly downloaded.
//             Make sure you trust <file> before you open it." and the way past it ("..." > Keep >
//             Show more > Keep anyway), one sentence for other browsers (they may not ask); Windows SmartScreen "may"
//             appear (it did not in 2e). The Full Guide's sections 1 and 2, the Quick Start's install.
// finish      the Full Guide's install steps say what the last page offers after a reinstall that kept
//             the data folder ("Start Ortoo now", not Station Setup).
// ptt-names   (orange 6) Station Setup's PTT list shows each COM port's Windows name: the Quick
//             Start's PTT step and the Full Guide's PTT list name the Digirig's "Silicon Labs CP210x USB
//             to UART Bridge" and say what "not a radio interface" (Bluetooth) means; no bare
//             "rts:COMn (Digirig)" left.
// start-tab   (orange 2) the Full Guide's Start steps: Start opens no new tab when the page is already
//             open, and its box says "Its page is already open in your browser."
// reload-keys (orange2 11) a reload is written "Ctrl+R (or Ctrl+F5)" in docs\, bundle\, public\ and
//             bin\: F5 needs Fn on a Surface keyboard.
// orange4     (orange4 d) the Full Guide's SmartScreen step says why it may show only on some PCs or from
//             some day on; its section 10 says a stopped update puts the old program back and starts
//             Ortoo again (no "Ortoo will not start"); installer\README.md's unattended line
//             (/VERYSILENT /SUPPRESSMSGBOXES, exit 0 / 7 / 5; /VERYSILENT alone still shows a box).
// ten         (the Windows 10 pass, PC "Ten") both guides give the power mode for "Windows 11:" and
//             "Windows 10:" (the battery icon's slider; no battery icon: Control Panel > Power Options >
//             High performance), in the Quick Start, the Full Guide's install and its underrun entry;
//             "Other browsers may not ask; Windows may still show "Windows protected your PC"." (Brave
//             showed nothing); section 12's port "is in use" entry: close the program the box names,
//             no "Ctrl+C in its window"; neither guide quotes Start's old box.
// f1          (migrate dry run 12-09) the Full Guide's section 3: received files saved in the bundle
//             (C:\OrtooBundle\Received) stay there: keep that folder, or choose another one in
//             Settings > Chat Setup... and move them; after "The bundle stays as your fallback".
// desktop-stop the desktop "Stop Ortoo" shortcut: the Full Guide's install step names the one box
//             "Desktop shortcuts to start and stop Ortoo"; its Stop step and the Quick Start's 6. STOP
//             say Stop Ortoo is on the desktop too (as Start Ortoo)
// stucktx     the Full Guide's section 12 entry for the grey dot ("TX?" / "Audio?"): the radio
//             interface dropped out; check the radio is not transmitting; Stop, then Start
// leveltest   "Send level test bursts": the Full Guide's method A steps 1 and 3 (the S/N on the Level
//             test line, or in On frequency), section 5 step 2, the Quick Start's 4. and section 12's entry
// relayrow    the Full Guide's section 12 entry for a sent file's "Relaying via" row
// relay       (relay docs) the Full Guide's section 9 "Relays and digipeaters (Via)": in the contents
//             (and 10-12 after it); the two kinds of Via and their settings (the operator of a
//             digipeater needn't do anything; vox: Save asks, default No, as ortoo-setup.ps1 does;
//             while repeating, Ortoo asks before your own call or file); what the sender sees (the hand-off
//             line as server.js writes it, "Relaying via", the outcomes, "cancelled at"); the relay's
//             retries, its 6 h, "not counted: channel was busy", Retry now and Cancel, with the
//             numbers read from server.js; CQ/Broadcast Vias and "repeated by"; the links to it from
//             sections 4, 6 and 12 and from the Quick Start
// digiactive  (digi indicator) the Full Guide, 6: "Digipeater: repeating now" and the two message
//             lines, as server.js logs them; 9: Ortoo asks while repeating (Wait or Send anyway), queued
//             items wait until 30 s (server.js DIGI_QUIET_MS) after the last repeat; 12: the box.
// forms-migrate (forms ship 4) the Full Guide: section 3's copy list has no forms folder (Ortoo
//             ships the forms; -Migrate copies none); section 8 doesn't say the move copies them.
// forms-credit (forms ship 5) the Full Guide's section 8 names the forms Ortoo ships (each forms.json
//             "name": ICS 213, ICS 214, HAvBED, Resource Request, ED Capacity Poll, SitRep, Check-In /
//             Check-Out, DYFI), "by Oliver K6OLI", MIT and his repo's link; neither guide mentions
//             Check-In / Check-Out but as his form's name (0.1.10 A); README.md has a "## Forms"
//             section naming each form, with the credit and link, and its Licence section says "the
//             LAXNORTHEAST forms (MIT)".
// modem-off   (Modem off V1) the Full Guide's "Free the radio for another program (VARA FM)" in
//             section 6 (Modem off only, the bar as app.js has it, Turn modem on, the restart rule,
//             Ctrl+C in the modem window), its Stop texts (the box, "The modem was off.", the still box
//             as common.ps1 has it); the Quick Start's 6. STOP line; Help's Modem off entry and its
//             Settings sentence; no line of either guide over 79 columns.
// rxlevel     (recording level, 0.1.9) the Full Guide's "The recording level" in section 6 and its tip
//             in section 5, the Quick Start's line in 4., Help's Recording level entry and its Settings
//             sentence: the questions as server.js words them (rxAsk, with 1 and 65), Stop's checkbox
//             and the note as app.js words them, what is learned when, never another device
// independence (2h) README.md has the independence paragraph word for word (line breaks
//             aside): independent, not affiliated with or endorsed by the ARSF (Winlink) or
//             VARA's author, runs on VardeFM, not on VARA; it never says "Winlink replacement"
//             or "replacement for Winlink" (any case); (2h follow-up) it never says "not a Winlink
//             client" (any case) and has no "## Not affiliated" heading (the old section is gone).
// cq-via     (2h 0b) the Full Guide, 9, "CQ and Broadcast through a digipeater": Broadcast and CQ
//             (with no link) both show Via 1 and Via 2, one path, kept and shown in both; empty
//             fields = direct; check them at the start of a net; the old "The Broadcast dialog has
//             Via 1 and Via 2. ... CQ (with no link) uses them too." is gone.
// onefile    (2h) one file to download: no guide, README, release-notes template or Help tells
//             users to download a .sha256; README and the Full Guide, 1, point to the latest release
//             (https://github.com/ar3077/Ortoo/releases/latest: from 0.1.1 the releases are full
//             releases, set as the latest) and name only Ortoo-[version]-Setup.exe; older versions
//             (README, the Full Guide's roll back) at /releases; no README, guide or Help text says
//             "pre-release" or the old one-release "Under the release,"; both say the green Code button
//             (Download ZIP) and the "Source code" files are the source code, not the installer;
//             the optional SHA-256 check (GitHub shows it next to the file; Get-FileHash) is in the
//             Full Guide only (on the release page); section 10 downloads from the latest release; the
//             template asks (in HTML comments) to publish a full release (Set as the latest release)
//             and to upload only the Setup.exe, has no hand-filled <SHA256>, says GitHub
//             shows it, keeps the Get-FileHash line and links the Releases page. No bare <word>
//             outside code spans in either guide: GitHub's Markdown drops it ("Ortoo--Setup.exe"),
//             so placeholders are written [version], [your call], [file] ...
// relnotes   (2h 2) docs\RELEASE-NOTES-TEMPLATE.md: one version marker, <Version> (no <OrtooVersion>:
//             "Ortoo <Version>, the chat and file-transfer app."); (full release) generic, not the
//             0.1.0 copy: no C:\OrtooBundle step, no "first release", no "This copy is for"; both
//             first-line choices, "Update: Optional" and "Update: All stations together", each a line;
//             "## Start here" and "## What is new" sections; (follow-up) no stale "## Not included" / "No message forms are included." (Ortoo ships
//             the LAXNORTHEAST forms); the top comment says GitHub keeps line breaks in a release body.
//             (p015 D) the Digipeater line: ticked for a new station, untick it if this station must
//             not transmit for others; no "off by default" in README.md, the guides, the template or Help.
// gh-case    (2h 2 follow-up) every github.com/ar3077/Ortoo link users see or click says "Ortoo":
//             no lower-case github.com/ar3077/ortoo in docs\, README.md, public\, installer\ or
//             package.json (its bugs.url is Help's Report a problem).
// snr-help   (Ping stage 1) Help's Heard entry gives the one S/N rule (public/snr-band.js): bars, the
//             number and a word; good 16 dB or more (4 bars from 19), fair 8 to under 16 (review 8),
//             poor below 8, not
//             known with dashed bars; the old "green 10 dB or more, amber 5 to 10, red below 5" gone.
// onfreq-docs (p019 B) On Frequency in the top bar (or the x in the panel's header) shows or hides
//             On frequency: Help (On frequency) and the Full Guide (6)
// close-docs  (p019 A) after Stop Ortoo in Ortoo's own window: "Ortoo stopped.", the window closes by
//             itself, a browser tab stays: Help (Settings) and the Full Guide (6)
// ping-docs  (Ping stage 3) Help's Ping entry (after Connect), On frequency's Ping, Connect's ask-first list
//             with Ping; the Full Guide, 9: "Ping: check a path first" (the wait counted once linked;
//             last hop only: each end measures the hop next to it, Via 1 to Via 2 not measured; the
//             far station needs nothing new); the Quick Start's line under 5. MAKE A CONTACT.
// cancel-docs (pending cancel) Help's Connect entry and the Full Guide, 9: what Cancel call does
//             once the call is on the air (waits, closes at once if it answers; press again).
// via-follow-docs (p015 B) Help, Connect: a Recent path fills the Vias, another call clears them,
//             hand-typed ones stay, the line under them shows the path; Send File: a Recent entry's
//             relays go when another To is typed, hand-typed ones stay.
// update-docs (update stages 1 and 2) Help's "Check for updates" entry (after Settings): what it
//             shows, Install (download, SHA-256, Ortoo stops less than a minute; settings and messages
//             kept; nothing without your click), the startup option (Chat Setup, on by default),
//             nothing sent but the request and the download, only an installed release; the Full
//             Guide, 10: the same before "Update:", with the 20 s, the updates folder (the last
//             two Setup.exe, Setup's log) and "GitHub sees your internet address". (update line)
//             Both: the startup line is a link ("Click that line (or Tab to it and press Enter)").
// forms-update-docs (0.1.10 B) newer forms: Help's Forms entry (the dot, the line, the click, the
//             check against the list, nothing restarts, an open form, greyed, the same check and
//             setting, installed releases only, own forms still win) and the Full Guide, 8 (the
//             same, and forms-k6oli, not in the data backups).
// width      no line of either guide is over 80 columns, but a command line (indented 5 or more).
// stop-docs  (0.1.3 item 8) Settings > Stop Ortoo...: Help's Settings entry (as Stop Ortoo in the
//             Start menu; not while a call, a link, a file, a queued delivery, a ping, a level
//             test or an update is going; Wait / Stop anyway while repeating), the Quick Start's
//             6. STOP, the Full Guide, 6 after the Start menu steps (asks first, "Ortoo is
//             stopping... You can close this tab.", a box only when something did not stop,
//             stop.log, the Start menu if the page does not answer).
// pat-docs   (Winlink (Pat), internet only) Help's "Winlink (Pat)" entry (last): the Winlink button,
//             a separate program, Pat's Releases page and the windows_i386.zip, Browse for pat.exe...,
//             internet only (Ortoo keeps the radio), the call without the SSID, the grid square and
//             password on Pat's page, its own folder %LOCALAPPDATA%\Ortoo-Pat (never read, left by
//             backups and uninstall, apart from a Pat already there), Get Pat for me and I already
//             have it: Browse..., the first-open text and Save Changes, how to send (Compose,
//             Post, Action > Connect, telnet; notifications from Pat's page: Allow or Block;
//             mail to a regular address may land in spam; telnet under "(select alias)"; Windows
//             security may block pat.exe: Protection history, never an exclusion), Pat's settings, Stop Ortoo and updates ask
//             first, Station Setup's Change... too (Change anyway), Settings > Winlink (Pat)...
//             (another pat.exe, used at Pat's next start; Help's Settings entry names it); the
//             Full Guide: section 13 (in the contents), "Where things are", section 11
//             (never deleted, the box names it), 13 also: Change anyway, Settings > Winlink
//             (Pat)..., the next start, the Start menu's Stop and Setup do not ask; README.md's "## Winlink (Pat)": not included, the
//             Releases page, internet only, the Full Guide's section 13.

'use strict';

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const REPO = path.resolve(__dirname, '..');
const GUIDE = path.join(REPO, 'docs', 'HOW-TO-START-UP.md');
const QS = path.join(REPO, 'docs', 'QUICK-START.md');
const ASCII_EXEMPT = new Set(['docs/vardefm-analysis.md']);

const args = process.argv.slice(2);
const onlyArg = args.indexOf('--only');
const only = onlyArg !== -1 ? String(args[onlyArg + 1] || '').split(',').filter(Boolean) : null;

const results = [];
let checks = [];
const t0 = Date.now();
const out = (s) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1).padStart(5)} s] ${s}`);
function check(ok, what) { checks.push(!!ok); out(`   ${ok ? 'ok  ' : 'FAIL'} ${what}`); return !!ok; }
function scenario(name, title, fn) {
  if (only && !only.includes(name)) return;
  out(`--- ${name}: ${title}`);
  checks = [];
  try { fn(); } catch (err) { check(false, `error: ${err.stack || err.message}`); }
  results.push({ name, title, ok: checks.length > 0 && checks.every(Boolean) });
}

const readText = (f) => { try { return fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n'); } catch { return ''; } };
// One flowing line: line breaks and runs of spaces as one space (the guides wrap at about 76 columns).
const flat = (s) => s.replace(/\s+/g, ' ');
// The Full Guide's section "<n>. <TITLE>" (its heading is underlined with dashes), up to the next one.
function section(text, n) {
  const m = new RegExp(`^${n}\\. [A-Z][^\\n]*\\n-+\\n`, 'm').exec(text);
  if (!m) return '';
  const rest = text.slice(m.index + m[0].length);
  const next = /^\d+\. [A-Z][^\n]*\n-+\n/m.exec(rest);
  return next ? rest.slice(0, next.index) : rest;
}

scenario('ascii', 'every tracked file in bin\\, installer\\ and docs\\ is ASCII (docs\\vardefm-analysis.md exempt)', () => {
  const ls = spawnSync('git', ['--no-optional-locks', '-C', REPO, 'ls-files', '-z', 'bin', 'installer', 'docs'], { encoding: 'utf8' });
  const files = ls.stdout.split('\0').filter(Boolean);
  check(ls.status === 0 && files.length > 10, `git ls-files: ${files.length} files`);
  const bad = files.filter((f) => !ASCII_EXEMPT.has(f)).filter((f) => {
    try { return fs.readFileSync(path.join(REPO, f)).some((b) => b >= 0x80); } catch { return true; }
  });
  check(!bad.length, `all ASCII (${bad.join(', ') || 'none other'})`);
});

// Raw control and invisible characters (p013 item 2): written as escapes (\x01, \uFEFF) instead, so a
// reader sees them. Allowed: bundle/README.txt's leading BOM (exact bytes, for Notepad); U+200D (ZWJ)
// between two emoji (the multibyte test data, e.g. woman + ZWJ + laptop).
const BYTES_BAD = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F-\x9F\u00A0\u00AD\u200B-\u200F\u2028\u2029\u202A-\u202E\u2060\u2066-\u2069\uFEFF]/u;
const BYTES_BOM_OK = new Set(['bundle/README.txt']);
const BYTES_BINARY = /\.(png|jpe?g|gif|ico|exe|dll|zip|7z|pdf|wav|mp3|bin|woff2?)$/i;
const EMOJI = /\p{Extended_Pictographic}/u;
function bytesFindings(f, buf) {
  let s;
  // ignoreBOM: a leading BOM stays in the text (the default would drop it unseen).
  try { s = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(buf); } catch { return [`${f}: not UTF-8`]; }
  const found = [];
  const cps = [...s];
  let line = 1;
  for (let i = 0; i < cps.length; i++) {
    const c = cps[i];
    if (c === '\n') { line++; continue; }
    if (c === '\t' || c === '\r') continue;
    if (c === '\u200D') {
      let p = i - 1;
      while (p >= 0 && /[\uFE0F\u{1F3FB}-\u{1F3FF}]/u.test(cps[p])) p--;
      if (p >= 0 && EMOJI.test(cps[p]) && i + 1 < cps.length && EMOJI.test(cps[i + 1])) continue;
    } else if (c === '\uFEFF' && i === 0 && BYTES_BOM_OK.has(f)) continue;
    else if (!BYTES_BAD.test(c)) continue;
    found.push(`${f}:${line}: U+${c.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')}`);
  }
  return found;
}
scenario('bytes', 'no raw control or invisible character in any tracked text file (bundle\\README.txt\'s BOM and a ZWJ between two emoji allowed)', () => {
  const ls = spawnSync('git', ['--no-optional-locks', '-C', REPO, 'ls-files', '-z'], { encoding: 'utf8' });
  const files = ls.stdout.split('\0').filter(Boolean);
  check(ls.status === 0 && files.length > 100, `git ls-files: ${files.length} files`);
  const found = [];
  let text = 0;
  for (const f of files) {
    if (BYTES_BINARY.test(f)) continue;
    let buf;
    try { buf = fs.readFileSync(path.join(REPO, f)); } catch { continue; } // listed, not in the worktree
    if (buf.subarray(0, 8000).includes(0)) continue; // binary
    text++;
    found.push(...bytesFindings(f, buf));
  }
  check(!found.length, `${text} text files: none (${found.join(', ') || 'none'})`);
  // The allow-list is used: bundle\README.txt does start with a BOM, and it is accepted there only.
  const bundleReadme = (() => { try { return fs.readFileSync(path.join(REPO, 'bundle', 'README.txt')); } catch { return Buffer.alloc(0); } })();
  const bom = bundleReadme.subarray(0, 3).equals(Buffer.from([0xEF, 0xBB, 0xBF]));
  const there = bytesFindings('bundle/README.txt', bundleReadme);
  const elsewhere = bytesFindings('docs/QUICK-START.md', Buffer.concat([Buffer.from([0xEF, 0xBB, 0xBF]), Buffer.from('x\n')]));
  check(bom && !there.length && elsewhere.length === 1, `bundle\\README.txt starts with a BOM (${bom}) and is accepted (${JSON.stringify(there)}); a leading BOM elsewhere is not (${JSON.stringify(elsewhere)})`);
});

scenario('uninstall', 'the Full Guide, 11. Uninstall: received files and chat logs are kept either way', () => {
  const s = flat(section(readText(GUIDE), 11));
  check(s.length > 200, 'section 11 found');
  check(/Received files and chat logs\b[^.]*\bnever deleted\b/.test(s), `received files and chat logs are never deleted (${(s.match(/Received files[^.]*\./) || ['none'])[0]})`);
  check(/Documents\\Ortoo\\Received/.test(s), 'where they are: Documents\\Ortoo\\Received');
});

scenario('test-yes', 'Test PTT and Test tone: "then Yes" in both guides (the questions are Yes/No), no "then OK"', () => {
  const g = flat(readText(GUIDE));
  const q = flat(readText(QS));
  check(/Click Test PTT, then Yes\./.test(q), `Quick Start: "Click Test PTT, then Yes." (${(q.match(/Click Test PTT[^.]*\./) || ['none'])[0]})`);
  check(/Click Test PTT, then Yes\./.test(g), `Full Guide: "Click Test PTT, then Yes." (${(g.match(/Click Test PTT[^.]*\./) || ['none'])[0]})`);
  check(/Click Test tone, then Yes\./.test(g), `Full Guide, Station Setup: "Click Test tone, then Yes." (${(g.match(/Click Test tone[^.]*\./) || ['none'])[0]})`);
  check(!/then OK\b/.test(g) && !/then OK\b/.test(q), 'no "then OK" left in either guide');
});

scenario('power', 'Power mode "Best performance": the Quick Start, the Full Guide\'s install section and its underrun entry (with the numbers)', () => {
  const g = readText(GUIDE);
  const q = flat(readText(QS));
  const qInstall = flat((/^1\. INSTALL\n([\s\S]*?)^2\. /m.exec(readText(QS)) || ['', ''])[1]);
  check(/Best performance/.test(qInstall) && /Settings > System > Power & battery/.test(qInstall) && /charger/.test(qInstall),
    `Quick Start, 1. INSTALL: charger, Settings > System > Power & battery, Best performance (${(qInstall.match(/[^.]*Best performance[^.]*\./) || ['none'])[0].trim()})`);
  check(/Best performance/.test(q), 'Quick Start says "Best performance"');
  const install = flat(section(g, 2));
  check(/Best performance/.test(install) && /Power mode/.test(install), `Full Guide, 2. Install: Power mode, Best performance (${(install.match(/[^.]*Best performance[^.]*\./) || ['none'])[0].trim()})`);
  const trouble = section(g, 12);
  const entry = flat((/^"buffer underrun or overrun" now and then[^\n]*\n([\s\S]*?)(?=\n\S|\n*(?![\s\S]))/m.exec(trouble) || ['', ''])[1]);
  check(entry.length > 50, `section 12's "buffer underrun or overrun now and then" entry found (${entry.length} chars)`);
  check(/Settings > System > Power & battery > Power mode/.test(entry) && /Best performance/.test(entry), 'the entry: Windows 11, Settings > System > Power & battery > Power mode, Best performance');
  check(/Windows 10\b[^.]*battery icon[^.]*Best performance/.test(entry), 'the entry: Windows 10, the battery icon\'s slider to Best performance');
  check(/about 6 underruns a minute/.test(entry) && /less than 1 a minute/.test(entry), `the entry: the numbers measured (about 6 a minute on Recommended, less than 1 on Best performance)`);
  check(!/Set the Windows power plan to High performance/.test(flat(g)), 'no longer only "Set the Windows power plan to High performance"');
  check(/may be saving power/.test(entry) && !/Windows is saving power/.test(entry), 'the entry: Windows "may be" saving power (underruns have other causes too)');
  check(/Plugged in/.test(entry) && /Plugged in/.test(install), 'the entry and the install section: the "Plugged in" choice, where Power mode has two');
  check(/no slider/.test(entry) && /powercfg\.cpl/.test(entry), 'the entry: no slider (Windows 10) -> powercfg.cpl');
});

scenario('download', 'Edge\'s "isn\'t commonly downloaded" warning and Keep > Show more > Keep anyway; other browsers; SmartScreen "may" appear', () => {
  const g = readText(GUIDE);
  const s1 = flat(section(g, 1));
  check(/isn't commonly downloaded\. Make sure you trust [^ ]+ before you open it\./.test(s1),
    `Full Guide, 1: Edge's words "... isn't commonly downloaded. Make sure you trust ... before you open it." (${(s1.match(/[^.]*isn't commonly downloaded[^"]*/) || ['none'])[0].trim()})`);
  // Each searched after the one before (the first "Keep" alone could be in another sentence).
  const order = [];
  for (const w of ['"..."', 'Keep', 'Show more', 'Keep anyway']) order.push(s1.indexOf(w, order.length ? order[order.length - 1] + 1 : 0));
  const keepAlone = order[1] >= 0 && !s1.startsWith('Keep anyway', order[1]);
  check(order.every((i) => i >= 0) && keepAlone, `Full Guide, 1: "..." > Keep > Show more > Keep anyway, in that order (${JSON.stringify(order)})`);
  check(/Other browsers may not ask/.test(s1), `Full Guide, 1: one sentence for other browsers (${(s1.match(/Other browsers[^.]*\./) || ['none'])[0]})`);
  const s2 = flat(section(g, 2));
  check(/may show "Windows protected your PC"/.test(s2) && /may not (appear|show)/.test(s2),
    `Full Guide, 2: SmartScreen "may show", and it may not appear at all (${(s2.match(/[^.]*Windows protected your PC[^.]*\./) || ['none'])[0].trim()})`);
  const qInstall = flat((/^1\. INSTALL\n([\s\S]*?)^2\. /m.exec(readText(QS)) || ['', ''])[1]);
  check(/isn't commonly downloaded/.test(qInstall) && /Keep anyway/.test(qInstall), `Quick Start, 1. INSTALL: Edge's warning, Keep anyway (${(qInstall.match(/[^-]*Keep anyway[^-]*/) || ['none'])[0].trim()})`);
  check(/"Windows protected your PC"[^-]*\bmay\b|\bmay\b[^-]*"Windows protected your PC"/.test(qInstall), `Quick Start, 1. INSTALL: "Windows protected your PC" with "may" (${(qInstall.match(/[^-]*Windows protected your PC[^-]*/) || ['none'])[0].trim()})`);
});

scenario('finish', 'the Full Guide\'s install steps: a reinstall with the data kept offers "Start Ortoo now" on the last page', () => {
  const install = flat(section(readText(GUIDE), 2));
  check(/data folder kept[^.]*Start Ortoo now|Start Ortoo now[^.]*data folder kept/.test(install),
    `2. Install: after a reinstall that kept the data folder, the last page offers "Start Ortoo now" (${(install.match(/[^.(]*Start Ortoo now[^.]*\./) || ['none'])[0].trim()})`);
});

scenario('ptt-names', 'the guides\' PTT steps: the COM port\'s Windows name (Digirig: CP210x); "not a radio interface" = Bluetooth', () => {
  const qs = flat(readText(QS));
  const ptt = (qs.match(/- PTT:(.*?)- Click Test PTT/) || ['', ''])[1];
  check(/Silicon Labs CP210x USB to UART Bridge/.test(ptt) && /Digirig/.test(ptt) && !/rts:COMn \(Digirig\)/.test(qs), `Quick Start, PTT: the Digirig's port by its CP210x name (${JSON.stringify(ptt.trim())})`);
  const setup = flat(section(readText(GUIDE), 4));
  check(/Silicon Labs CP210x USB to UART Bridge/.test(setup) && /not a radio interface[^.]*Bluetooth|Bluetooth[^.]*not a radio interface/.test(setup) && /Windows name/.test(setup),
    `Full Guide, 4. Station Setup: the ports' Windows names, the CP210x, "not a radio interface" = Bluetooth (${(setup.match(/[^.]*not a radio interface[^.]*\./) || ['none'])[0].trim()})`);
  // review 11: what to do when the list shows no names (the lookup failed or was slow).
  check(/no names?[^.]*(plug|Refresh devices)/i.test(ptt) && /no names?[^.]*(plug|Refresh devices)/i.test(setup), `both: what to do when the ports show no names (${JSON.stringify([(ptt.match(/[^.]*no names?[^.]*\./i) || ['none'])[0], (setup.match(/[^.]*no names?[^.]*\./i) || ['none'])[0]])})`);
  check(!/Digirig and most serial interfaces/.test(readText(GUIDE)), 'Full Guide: no "Digirig and most serial interfaces" (the list no longer says it)');
});

scenario('start-tab', 'the Full Guide\'s Start steps: no second tab when Ortoo\'s page is already open; the box says so', () => {
  const s6 = flat(section(readText(GUIDE), 6));
  check(/already open[^.]*(no new tab|not open another|does not open)|(no new tab|not open another|does not open)[^.]*already open/i.test(s6) && /Its page is already open in your browser/.test(s6),
    `6. Start: a page already open gets no new tab, and the box's words (${(s6.match(/[^.]*already open[^.]*\./) || ['none'])[0].trim()})`);
  // review 7: the Quick Start's Start step too.
  const qs3 = (flat(readText(QS)).match(/3\. START(.*?)4\. /) || ['', ''])[1];
  check(/already open/i.test(qs3), `Quick Start, 3. START: the page already open (${JSON.stringify(qs3.trim())})`);
});

scenario('station-page', 'Station Setup from Ortoo\'s page (Settings > Station Setup..., Change...); Setup\'s "Start Ortoo now?" after Save (orange 1)', () => {
  const s4 = flat(section(readText(GUIDE), 4));
  check(/Settings > Station Setup\.\.\./.test(s4) && /Change\.\.\./.test(s4) && /started with/.test(s4),
    `Full Guide, 4: Settings > Station Setup... in Ortoo, what the modem was started with, Change... (${(s4.match(/[^.]*Settings > Station Setup[^.]*\.[^.]*\./) || ['none'])[0].trim()})`);
  // review 10: greyed out (not "waits"), receiving a file too.
  check(/greyed out/.test(s4) && /receives a file/.test(s4) && !/It waits while Ortoo calls/.test(s4), `Full Guide, 4: Change... greyed out while ... sends or receives a file (${(s4.match(/[^.]*greyed out[^.]*\./) || ['none'])[0].trim()})`);
  check(/Start Ortoo now\?/.test(s4), `Full Guide, 4: after Save, "Start Ortoo now?" (${(s4.match(/[^.]*Start Ortoo now[^.]*\./) || ['none'])[0].trim()})`);
  const qs2 = (flat(readText(QS)).match(/2\. STATION SETUP(.*?)3\. START/) || ['', ''])[1];
  check(/Start Ortoo now\?/.test(qs2) && /Settings > Station Setup/.test(qs2), `Quick Start, 2: "Start Ortoo now?", and Settings > Station Setup... for later changes (${JSON.stringify(qs2.trim().slice(-300))})`);
});

scenario('reload-keys', 'a reload is "Ctrl+R (or Ctrl+F5)": no bare Ctrl+F5 (F5 needs Fn on a Surface keyboard) (orange2 11)', () => {
  const ls = spawnSync('git', ['ls-files', 'docs', 'bundle', 'public', 'bin'], { cwd: REPO, encoding: 'utf8' });
  const files = ls.stdout.split('\n').filter(Boolean).filter((f) => !ASCII_EXEMPT.has(f));
  check(ls.status === 0 && files.length > 10, `git ls-files docs bundle public bin: ${files.length} files`);
  const bare = [];
  let seen = 0;
  for (const f of files) {
    readText(path.join(REPO, f)).split('\n').forEach((l, i) => {
      if (!/Ctrl\+F5/i.test(l)) return;
      seen++;
      if (!/Ctrl\+R \(or Ctrl\+F5\)/.test(l)) bare.push(`${f}:${i + 1}: ${l.trim()}`);
    });
  }
  check(!bare.length, `every Ctrl+F5 reads "Ctrl+R (or Ctrl+F5)" (${seen} found${bare.length ? `; bare: ${bare.join(' | ')}` : ''})`);
});

scenario('orange4', 'orange4 d: the SmartScreen sentence, section 10 after a stopped update, installer\\README.md\'s unattended install', () => {
  const g = readText(GUIDE);
  const s2 = flat(section(g, 2));
  check(/may show on one PC and not on another, or only from some day on: Windows decides by the file's download history\./.test(s2),
    `Full Guide, 2: SmartScreen may show on one PC and not another, or from some day on (download history) (${(s2.match(/[^.]*download history[^.]*\./) || ['none'])[0].trim()})`);
  const s10 = flat(section(g, 10));
  check(!/Ortoo will not start/.test(s10), 'Full Guide, 10: no "Ortoo will not start" (Setup starts it again since orange3 D)');
  check(/Setup puts the old program back, and if Setup had stopped Ortoo, it starts it again\./.test(s10) && /not every old file could be put back, run Setup again before you start Ortoo/.test(s10),
    `Full Guide, 10: a stopped update puts the old program back and starts Ortoo again; "not every old file" -> run Setup again first (${(s10.match(/If an update stops half-way[^]*?\.\s[^.]*\./) || ['none'])[0]})`);
  const rd = flat(readText(path.join(REPO, 'installer', 'README.md')));
  check(/\/VERYSILENT \/SUPPRESSMSGBOXES/.test(rd) && /\b0\b[^.]*installed/.test(rd) && /\b7\b[^.]*refused/.test(rd) && /\b5\b[^.]*undone/.test(rd) && /\/VERYSILENT`? alone/.test(rd),
    'installer\\README.md: unattended = /VERYSILENT /SUPPRESSMSGBOXES; exit 0 installed, 7 refused, 5 undone; /VERYSILENT alone still shows a box');
});

scenario('ten', 'Ten 1-3 (the Windows 10 pass): the power mode for Windows 11 and Windows 10 in both guides; other browsers may not ask; a port "is in use": close the program the box names (no Ctrl+C)', () => {
  const g = readText(GUIDE);
  const qInstall = flat((/^1\. INSTALL\n([\s\S]*?)^2\. /m.exec(readText(QS)) || ['', ''])[1]);
  const install = flat(section(g, 2));
  const trouble = section(g, 12);
  const entry = flat((/^"buffer underrun or overrun" now and then[^\n]*\n([\s\S]*?)(?=\n\S|\n*(?![\s\S]))/m.exec(trouble) || ['', ''])[1]);
  const W11 = /Windows 11: Settings > System > Power & battery > Power mode\b/;
  const W10 = 'Windows 10: click the battery icon on the taskbar and drag the slider to Best performance (no battery icon: Control Panel > Power Options > High performance).';
  for (const [name, t] of [['Quick Start, 1. INSTALL', qInstall], ['Full Guide, 2. Install', install], ['Full Guide, 12, the underrun entry', entry]]) {
    check(W11.test(t) && t.includes(W10), `${name}: "Windows 11: Settings > System > Power & battery > Power mode" and "${W10}"`);
  }
  const OB = 'Other browsers may not ask; Windows may still show "Windows protected your PC".';
  check(qInstall.includes(OB), `Quick Start, 1. INSTALL: "${OB}"`);
  check(flat(section(g, 1)).includes(OB), `Full Guide, 1: "${OB}"`);
  check(!/Other browsers show a similar warning/.test(flat(g)), 'Full Guide: no "Other browsers show a similar warning" (Brave showed none)');
  const portEntry = flat((/^Start says a port "is in use"[^\n]*\n([\s\S]*?)(?=\n\S|\n*(?![\s\S]))/m.exec(trouble) || ['', ''])[1]);
  check(/close the program the box names/i.test(portEntry) && !/Ctrl\+C in its window/.test(portEntry),
    `Full Guide, 12, 'Start says a port "is in use"': close the program the box names, no "Ctrl+C in its window" (${portEntry.trim()})`);
  check(![g, readText(QS)].some((t) => /did not start for this station|Stop it first \(Ctrl\+C in its window\)/.test(flat(t))), 'neither guide quotes the old box ("did not start for this station", "Stop it first (Ctrl+C in its window)")');
});

scenario('f1', 'F1 (migrate dry run 12-09): the Full Guide\'s section 3 says received files saved in the bundle stay there, after "The bundle stays as your fallback"', () => {
  const s3 = flat(section(readText(GUIDE), 3));
  const want = 'If your received files are saved in the bundle (C:\\OrtooBundle\\Received), they stay there: keep that folder, or choose another one in Settings > Chat Setup... and move them.';
  const at = s3.indexOf(want);
  const fb = s3.indexOf('The bundle stays as your fallback.');
  check(at >= 0, `Full Guide, 3: "${want}"`);
  check(fb >= 0 && at > fb, `Full Guide, 3: after "The bundle stays as your fallback." (${fb}, ${at})`);
});

scenario('digi', 'digi: the Full Guide has no "Not in this version" (its one item, --digi, is in now); Station Setup\'s Digipeater step (Via, not vox, the SSID rule); the bundle line; the modem window and the status bar; Start\'s two refusals; the Quick Start bullet', () => {
  const g = readText(GUIDE);
  check(!/--digi/.test(g) && !/NOT IN THIS VERSION/.test(g) && !/Not in this version/.test(g) && !/^\d+\. NOT IN THIS VERSION\n-+\n/m.test(g), 'Full Guide: no "--digi", no section "Not in this version", nor its line in the contents');
  const s4 = flat(section(g, 4));
  for (const want of ['Station Setup saves your call sign, sound devices, PTT, TX delay and whether the modem is a digipeater.',
    // (p014 a) on for a new station
    'Digipeater: "Digipeater: repeat for other stations" is ticked for a new station, so other stations can use this station as a Via (Connect ... Via [your call]).',
    'Ticked, the modem repeats their sessions for your call sign by itself. Untick it if this station must not transmit for others. Use a PTT line (rts:, dtr:, cm108), not vox. The call sign must have no SSID, or -1 to -15.']) {
    check(s4.includes(want), `Full Guide, 4: "${want}"`);
  }
  check(!s4.includes('leave "Digipeater: repeat for other stations" off'), 'Full Guide, 4: the old "leave ... off" is gone (p014 a)');
  // (p014 a review) section 9's station-in-the-middle line follows
  const s9d = flat(section(g, 9));
  const w9d = 'Station Setup, "Digipeater: repeat for other stations" (for Connect Via). On for a new station. Ticked, Start Ortoo runs the modem as a digipeater.';
  check(s9d.includes(w9d) && !/repeat for other stations" \(for Connect Via\)\. Off by default/.test(s9d), `Full Guide, 9: "${w9d}", no "Off by default"`);
  check(/\b7\. Click Test PTT\b/.test(s4) && /\b9\. Click Save\b/.test(s4), 'Full Guide, 4: the steps after it renumbered (7. Click Test PTT ... 9. Click Save)');
  const s3 = flat(section(g, 3));
  const w3 = 'Did the bundle run the modem as a digipeater (typed by hand)? Its start-modem.ps1 does not say so: tick "Digipeater: repeat for other stations" in Station Setup (section 4).';
  check(s3.includes(w3) && s3.indexOf(w3) > s3.indexOf('Station Setup then opens with the values from the bundle'), `Full Guide, 3: "${w3}", after "Station Setup then opens with the values from the bundle's start-modem.ps1"`);
  const s6 = flat(section(g, 6));
  const w6 = 'A digipeater (section 4): the modem window says "repeating for [your call]", and each repeat is an "rpt" line. Ortoo\'s status bar says "Digipeater: on" at its right end. TX lights while the modem repeats for other stations.';
  check(s6.includes(w6), `Full Guide, 6: "${w6}"`);
  const s12 = flat(section(g, 12));
  const w11 = 'Start says "the digipeater needs this station\'s call sign", or "the modem takes a digipeater\'s call sign with no SSID or with -1 to -15". Open Station Setup. Enter the call sign, or one with no SSID or -1 to -15. Or untick Digipeater. Then Start Ortoo again.';
  check(s12.includes(w11), `Full Guide, 12: "${w11}"`);
  const q = flat(readText(QS));
  const wq = '- Digipeater: ticked for a new station, so other stations can use you as a Via (Full Guide, section 9). Untick it if this station must not transmit for others.'; // (p014 a)
  const q2 = q.slice(q.indexOf('2. STATION SETUP'), q.indexOf('3. START'));
  check(q2.includes(wq) && q2.indexOf(wq) > q2.indexOf('Click Test PTT') && q2.indexOf(wq) < q2.indexOf('Click Save'), `Quick Start, 2: "${wq}", after Test PTT, before Save`);
  const wqb = 'Moving from the USB-stick bundle? The values are already filled in; Digipeater stays off. Check them and click Save.'; // (p014 a review)
  check(q2.includes(wqb), `Quick Start, 2: "${wqb}"`);
});

scenario('topbar-stop', '(p014 g; p018 step 2: Help no longer after it) the Stop Ortoo button on the top bar: one sentence in Help (Settings entry) and in the Full Guide\'s "From Ortoo\'s page" paragraph; the Quick Start unchanged', () => {
  const html = flat(readText(path.join(REPO, 'public', 'index.html')));
  const dd = (html.match(/<dt>Settings<\/dt><dd>(.*?)<\/dd>/) || [])[1] || '';
  const wh = 'The same <em>Stop Ortoo</em> button is at the right end of the top bar.';
  check(dd.includes(wh) && dd.indexOf(wh) > dd.indexOf('<em>Stop Ortoo...</em>'), `Help, Settings: "${wh}", after the Stop Ortoo... sentence`);
  const g = flat(readText(GUIDE));
  const wg = 'Or the Stop Ortoo button at the right end of the top bar: the same.';
  check(g.includes(wg) && g.indexOf(wg) > g.indexOf("From Ortoo's page: Settings > Stop Ortoo...") && g.indexOf(wg) - g.indexOf("From Ortoo's page: Settings > Stop Ortoo...") < 800, `Full Guide: "${wg}", in the "From Ortoo's page" paragraph`);
  check(!/top bar/.test(flat(readText(QS))), 'Quick Start: no top-bar sentence (unchanged)');
});

scenario('bars-docs', '(p018 step 2) the top bar, the toolbar, Clear in the chat header and the status bar: Help, the Full Guide (6) and the Quick Start', () => {
  const html = flat(readText(path.join(REPO, 'public', 'index.html')));
  const help = (html.match(/<dialog id="dlg-help">(.*?)<\/dialog>/) || [])[1] || '';
  for (const w of [
    'the first dot in the status bar, before the modem line, shows the link to the modem.',
    '<em>Top bar</em>: Settings, Help, <em>On Frequency</em>, <em>Comms Monitor</em>, the time (UTC and local; in a window under 1000 pixels wide, UTC only), your call sign and <em>Stop Ortoo</em>. <em>Toolbar</em>: Connect, CQ, Broadcast, Send File, Forms, Winlink and Deliveries.',
    // (p018 step 3) the Deliveries panel: beside the messages (under them in a narrow window), resized; (p018 look) the toolbar's button
    '<dt>Deliveries</dt><dd>The list of files sent and received today, newest first, with each one\'s progress and state. It sits beside the messages, or under them in a window under 900 pixels wide. Drag the border between them to resize it, or press Tab to reach the border and use the arrow keys; double-click the border for the usual size. The <em>Deliveries</em> button on the toolbar shows or hides it.',
    // (p018 look) the bar above the messages, Send
    '<dt>Messages</dt><dd>The bar above the messages shows the station you are linked with, how long, and the S/N both ways (<em>I hear them</em> / <em>They hear me</em>); otherwise <em>Not connected</em> or <em>Calling K1ABC…</em>. Type in the box under the messages and press Enter or click <em>Send</em>.</dd>',
    '<dt>Clear</dt><dd><em>Clear</em>, in the bar above the messages, empties the messages on screen in every <span data-app-name>Ortoo</span> window. It asks first. With <em>Save log file</em> on (Chat Setup), the lines stay in today\'s log file; with it off, they are gone. Deliveries and files are not changed.</dd>',
    'Status bar, from the left: a dot and the modem line (the dot is <span class="c-rx">green</span> when the modem is linked, <span class="c-warn">amber</span> while connecting and <span class="c-tx">red</span> when offline); <em>BUSY</em>, <span class="c-rx">green</span> while the channel is busy; <em>TX</em>, <span class="c-tx">red</span> while transmitting, grey (<em>TX?</em> or <em>Audio?</em>) when the modem seems stuck: its tooltip says what to do; <em>Narrow</em> or <em>Wide</em> (Station Setup). At the right end: <em>Digipeater</em>, <em>Relay files</em> and <em>Relay broadcasts</em>, on or off.',
  ]) check(help.includes(w), `Help: "${w}"`);
  check(!/menu bar|right dot|left dot/i.test(help), 'Help: no "menu bar", "right dot" or "left dot"');
  check(!/thin strip|folds Deliveries/i.test(help), 'Help: no "thin strip" (p018 look: no strip)');
  const s6 = flat(section(readText(GUIDE), 6));
  for (const w of [
    "Ortoo's window: the top bar has Settings, Help, On Frequency, Comms Monitor, the time (UTC and local; in a window under 1000 pixels wide, UTC only), your call sign and Stop Ortoo. The toolbar under it has Connect, CQ, Broadcast, Send File, Forms, Winlink and Deliveries.",
    'Deliveries, beside the messages (under them in a window under 900 pixels wide), lists the files sent and received today. Drag the border between them to resize it, or press Tab to reach the border and use the arrow keys; double-click the border for the usual size. The Deliveries button on the toolbar shows or hides it.',
    'The bar above the messages shows the station you are linked with, how long, and the S/N both ways ("I hear them", "They hear me"); otherwise "Not connected" or "Calling K1ABC...". Type in the box under the messages and press Enter or click Send.',
    'Clear, in the bar above the messages, empties the messages on screen in every Ortoo window. It asks first. With "Save log file" on (Settings > Chat Setup...), the lines stay in today\'s log file; with it off, they are gone. Deliveries and files are not changed.',
    'The status bar shows the modem line, BUSY, TX, Narrow or Wide, and at its right end Digipeater, Relay files and Relay broadcasts, on or off.',
  ]) check(s6.includes(w), `Full Guide, 6: "${w}"`);
  for (const [name, f] of [['Full Guide', GUIDE], ['Quick Start', QS]]) {
    check(!/menu bar|right dot|left dot/i.test(flat(readText(f))), `${name}: no "menu bar", "right dot" or "left dot"`);
  }
  const q = flat(readText(QS));
  const wq = 'greyed out until the modem is connected: the first dot in the status bar is green).';
  check(q.includes(wq), `Quick Start, 4: "${wq}"`);
});

scenario('desktop-stop', 'the desktop "Stop Ortoo": the install step\'s one box "Desktop shortcuts to start and stop Ortoo"; Stop Ortoo on the desktop too, in the Full Guide\'s Stop step and the Quick Start\'s 6. STOP', () => {
  const g = flat(readText(GUIDE));
  const w1 = '4. Leave "Desktop shortcuts to start and stop Ortoo" ticked if you want them. Click Next, then Install.';
  check(g.includes(w1) && !g.includes('Desktop shortcut "Start Ortoo"'), `Full Guide, install: "${w1}" (no old "Desktop shortcut "Start Ortoo"")`);
  const s6 = flat(section(readText(GUIDE), 6));
  const w2 = 'Stop: 1. Click Stop Ortoo (Start menu or desktop).';
  check(s6.includes(w2), `Full Guide, 6: "${w2}"`);
  const q = flat(readText(QS));
  const q6 = q.slice(q.indexOf('6. STOP'), q.indexOf('GOOD TO KNOW'));
  // (0.1.3 item 8) the page's Settings > Stop Ortoo... first; the desktop and the Start menu kept.
  const w3 = "- Stop Ortoo: in Ortoo's page, Settings > Stop Ortoo...; or double-click Stop Ortoo on the desktop, or click it in the Start menu.";
  check(q6.includes(w3) && !q6.includes('Start menu > Stop Ortoo.'), `Quick Start, 6. STOP: "${w3}"`);
});

scenario('stucktx', 'the Full Guide, 12: the grey dot ("TX?" or "Audio?") after the radio interface dropped out: check the radio is not transmitting, Stop, then Start', () => {
  const s12 = flat(section(readText(GUIDE), 12));
  const w = 'The TX dot in Ortoo\'s status bar is grey ("TX?" or "Audio?"). A message says the modem keyed PTT and has not released it, or that its sound card may have stopped. '
    + 'The radio interface (for example a Digirig) dropped out for a moment. Check the radio is not transmitting. Stop Ortoo, then Start Ortoo again. '
    + 'If it happens again, check the interface\'s USB cable and port.';
  check(s12.includes(w), `Full Guide, 12: "${w}"`);
});

scenario('leveltest', '"Send level test bursts": the Full Guide\'s method A (steps 1 and 3: where to read the S/N), section 5 step 2, the Quick Start\'s 4. SET THE RECEIVE LEVEL and section 12\'s greyed-out entry', () => {
  const g = readText(GUIDE);
  const s4 = flat(section(g, 4));
  const a1 = '1. Start Ortoo. Agree with another station. You open Settings > Audio Level Check..., choose 1 min and click "Send level test bursts": Ortoo sends a short Broadcast every 10 s. They read your S/N.';
  check(s4.includes(a1), `Full Guide, 4, method A step 1: "${a1}"`);
  // (0.1.9 part 3, item 2) another station's level test is no longer a line in the messages: its
  // Audio Level Check and Comms Monitor have it
  const a3 = '3. Raise your transmit level one step. Wait for your next burst. They read your S/N again: in their Audio Level Check ("Level test from N3LO: burst 3 of 7, S/N 24.1 dB"), in their Comms Monitor, or in On frequency. (After 1 minute, click the button again.)';
  check(s4.includes(a3), `Full Guide, 4, method A step 3: "${a3}"`);
  const gm = flat(g);
  const gmw = 'A level test from another station is one BCST line per run, changed as it goes on (Level test from N3LO: burst 3 of 4, S/N 24.1 dB), also while the monitor is hidden. It is not in the messages or the saved log file; the Audio Level Check shows the latest one.';
  check(gm.includes(gmw), `Full Guide, the Comms Monitor: "${gmw}"`);
  const h = readText(path.join(REPO, 'public', 'index.html'));
  const ha = 'or reads your S/N while you change your transmit level: in its Audio Level Check, which shows the latest level test heard (<em>Level test from N3LO-5: burst 3 of 4, S/N 24.1 dB</em>), in its Comms Monitor, or in On frequency. Level tests from other stations are not in the messages.';
  check(h.includes(ha), `Help, Audio Level Check: "${ha}"`);
  const hm = 'A level test from another station is one <em>BCST</em> line per run, changed as it goes on (<em>Level test from N3LO-5: burst 3 of 4, S/N 24.1 dB</em>), also while the monitor is hidden; it is not in the messages or the saved log file, and the Audio Level Check shows the latest one.';
  check(h.includes(hm), `Help, Comms Monitor: "${hm}"`);
  check(![g, readText(QS), h].some((t) => /Level test line/.test(t)), 'no guide or Help says "the Level test line" (it was in the messages)');
  check(!s4.includes('you send a Broadcast every 15-20 s'), 'Full Guide, 4: no "you send a Broadcast every 15-20 s" left');
  const s5 = flat(section(g, 5));
  const b2 = '2. Ask another station to click "Send level test bursts" in its Audio Level Check (or to send a Broadcast every 15 to 20 seconds).';
  check(s5.includes(b2), `Full Guide, 5, step 2: "${b2}"`);
  const q = flat(readText(QS));
  const q4 = q.slice(q.indexOf('4. SET THE RECEIVE LEVEL'), q.indexOf('5. MAKE A CONTACT'));
  const qb = '- Ask another station to send level test bursts (Settings > Audio Level Check... > Send level test bursts), or a Broadcast every 15-20 seconds.';
  check(q4.includes(qb), `Quick Start, 4.: "${qb}"`);
  const s12 = flat(section(g, 12));
  const e = '"Send level test bursts" is greyed out. A link is up, being set up or closing: the line under the button says which. Or the modem has no KISS port: Stop Ortoo, then Start Ortoo.';
  check(s12.includes(e), `Full Guide, 12: "${e}"`);
});

scenario('relayrow', 'the Full Guide, 12: a file sent through a relay shows "Relaying via ...": the relay delivers it, retries, tells you; Retry now and Cancel are there', () => {
  const s12 = flat(section(readText(GUIDE), 12));
  const w = 'A file you sent through a relay (Via) shows "Relaying via" that station in Deliveries. The relay has your file now. It delivers it, retries for up to 6 hours and tells you if it can\'t. Retry now and Cancel are at the relay station.';
  check(s12.includes(w), `Full Guide, 12: "${w}"`);
});

scenario('relay', 'the Full Guide, 9. Relays and digipeaters (Via): the two kinds, their settings, what the sender and the relay see, CQ/Broadcast Vias; the links to it', () => {
  const g = readText(GUIDE);
  const srv = fs.readFileSync(path.join(REPO, 'server.js'), 'utf8');
  const common = fs.readFileSync(path.join(REPO, 'bin', 'ortoo-common.ps1'), 'utf8');
  const setup = fs.readFileSync(path.join(REPO, 'bin', 'ortoo-setup.ps1'), 'utf8');
  const contents = flat((/^Contents\n([\s\S]*?)\n\n/m.exec(g) || ['', ''])[1]);
  check(contents.includes('8. Forms 9. Relays and digipeaters (Via) 10. Update and roll back 11. Uninstall 12. If something goes wrong'),
    `contents: 9. Relays and digipeaters (Via), then 10-12 (${contents})`);
  check(/^9\. RELAYS AND DIGIPEATERS \(VIA\)\n-+\n/m.test(g), 'the heading "9. RELAYS AND DIGIPEATERS (VIA)"');
  const s = flat(section(g, 9));
  const has = (w, what = w) => check(s.includes(w), `section 9: "${what}"`);
  // The two kinds.
  has('Connect ... Via: a live link through a digipeater.');
  has('The middle station\'s MODEM repeats your link as it happens. That station has "Digipeater: repeat for other stations" ticked in Station Setup (section 4). Its operator needn\'t do anything.');
  check(!/need not be open|needn't be open|not be watched/.test(s), 'section 9: no "need not be open or watched" (bundle era)');
  has('Send File ... Via: store and forward through another Ortoo station.');
  has('The relay has "Relay files for other stations" on (Settings > Chat Setup...). Its modem needs nothing special.');
  has('Each takes up to 2 Vias: Via 1 and Via 2.');
  check(/const MAX_VIAS = 2;/.test(srv), 'server.js: MAX_VIAS = 2');
  // Settings; vox as Station Setup does it (a Yes/No question ending "Save anyway?", No the default button).
  has('With vox, Save asks first ("Save anyway?", No is the default)');
  check(/function Get-OrtooDigiVoxQuestion[\s\S]*?Save anyway\?'/.test(common) && /Get-OrtooDigiVoxQuestion \$ptt[^\n]*\n[^\n]*'YesNo' 'Warning' 'Button2'\) -ne 'Yes'/.test(setup),
    'bin\\: Digipeater with vox asks "... Save anyway?", Button2 (No) the default, and only Yes saves');
  for (const box of ['"Relay files for other stations"', '"Accept incoming connections"', '"Relay broadcasts for other stations"', '"Digipeater: repeat for other stations"']) has(box);
  // (review) As Via 1 the sender's own FWD is refused (relayRefused); as Via 2, Via 1 gives up and the sender gets its notice.
  has('As Via 1 the sender sees "rejected by [your call]: RELAY DISABLED"; as Via 2, for example "[file] undeliverable: [Via 1]: RELAY DISABLED at [your call]".');
  check(/relayFail\(`\$\{what\} at \$\{e\.peer\}`, \{ final: true \}\)/.test(srv), 'server.js: a relayed file refused further on: "<what> at <peer>", final');
  // (review) LISTEN OFF: nobody can call in, so the far station and the sender (for the receipt) need it on too.
  has('The far station, and the sender for the receipt, need it on too.');
  check(!s.includes('don\'t start your own call or file'), 'section 9: no "don\'t start your own call or file" (Ortoo asks now)');
  // The sender.
  const handoff = /addLog\('sys', `\$\{item\.name\} handed to \$\{item\.nextHop\} for relay to \$\{item\.dest\}\. \$\{item\.nextHop\} now delivers it and will tell you if it can't\.`/.test(srv);
  check(handoff, 'server.js: the hand-off line as quoted');
  has('"[file] handed to N3LO-7 for relay to K1ABC. N3LO-7 now delivers it and will tell you if it can\'t."');
  has('"Handed to N3LO-7", then "Relaying via N3LO-7" once the link is closed.');
  has('Retry now and Cancel are at the relay station, not on your row.');
  has('"Delivered: [file] to K1ABC via N3LO-7 at 14:05"');
  has('"[file] undeliverable: N3LO-7: no answer (6 attempts)"');
  has('"[file] undeliverable: cancelled at N3LO-7"');
  check(/const r = `cancelled at \$\{myCall\(\)\}`;/.test(srv), 'server.js: "cancelled at <call>"');
  const receiptMin = Number((/const RECEIPT_TIMEOUT_MS = (\d+) \* MINUTE_MS;/.exec(srv) || [])[1]);
  has(`No word after ${receiptMin} minutes: "? No receipt yet". It is not final`);
  // The relay: the numbers from server.js.
  const delays = JSON.parse((/const RETRY_DELAYS_MS = (\[[\d, ]+\])\.map/.exec(srv) || [, 'null'])[1]);
  const said = `${delays.slice(0, -1).join(', ')} and ${delays[delays.length - 1]} minutes: ${delays.length + 1} attempts, about an hour.`;
  has(`A call that fails is tried again after ${said}`);
  const hold = (/const HOLDOFF_MS = \[(\d+), (\d+)\];/.exec(srv) || []).slice(1).map((n) => Number(n) / 1000);
  has(`after a random ${hold[0]} to ${hold[1]} seconds.`);
  check(/addLog\('sys', `[^`]*not counted: channel was busy/.test(srv), 'server.js: "not counted: channel was busy"');
  const busyS = Number((/const BUSY_LOOKBACK_MS = (\d+);/.exec(srv) || [])[1]) / 1000;
  // (review) A busy try waits RETRY_DELAYS_MS[attempts]: the wait a failed try would get, not the last wait again.
  has(`"not counted: channel was busy": the channel was busy at the call, or in the ${busyS} seconds before it. That try does not count: the attempt count stays, and the next try is planned as after a failed one.`);
  check(/const step = Math\.min\(item\.attempts \|\| 0, RETRY_DELAYS_MS\.length - 1\);/.test(srv), 'server.js: a busy try\'s wait is RETRY_DELAYS_MS[attempts]');
  const maxH = Number((/const QUEUE_MAX_AGE_MS = (\d+) \* 60 \* MINUTE_MS;/.exec(srv) || [])[1]);
  has(`A file still queued ${maxH} hours after it came in is undeliverable.`);
  has('Retry now: call at the next clear channel. If that call fails, it does not count, and the next try stays as it was.');
  has('Cancel: take it out of the queue. The sender is told "cancelled at [your call]".');
  // CQ / Broadcast.
  has('Broadcast and CQ (with no link) both show Via 1 and Via 2. They are one path: what you send with either is kept and shown in both next time.'); // (2h 0b) was the old sentence, now gone (cq-via)
  has('Its Ortoo does it, not its modem: it needs "Relay broadcasts for other stations" on, and its Digipeater setting doesn\'t matter.');
  const rd = (/const RELAY_DELAY_MS = \[(\d+), (\d+)\];/.exec(srv) || []).slice(1).map((n) => Number(n) / 1000);
  has(`It waits a random ${rd[0]} to ${rd[1]} seconds and for a quiet channel. It never repeats while it has a link.`);
  has('"Broadcast repeated by N3LO-7: 3 of 5 packets"');
  has('"CQ repeated by N3LO-7"');
  // The links to it.
  check(flat(section(g, 4)).includes('The call sign must have no SSID, or -1 to -15. See section 9.'), 'section 4, Digipeater step: "See section 9."');
  // (digi indicator) the pointer ends the paragraph, after the lines shown while repeating.
  check(flat(section(g, 6)).includes('"Repeating ended: [n] repeats over [time]". Section 9 says how other stations use it.'), 'section 6, the digipeater paragraph ends: "Section 9 says how other stations use it."');
  const s12 = flat(section(g, 12));
  check(s12.includes('Retry now and Cancel are at the relay station. See section 9.'), 'section 12, the "Relaying via" entry: "See section 9."');
  check(s12.includes('Or untick Digipeater. Then Start Ortoo again. See section 9.'), 'section 12, the digipeater call sign entry: "See section 9."');
  const q = flat(readText(QS));
  const qg = q.slice(q.indexOf('GOOD TO KNOW'));
  const wr = '- Relays: Send File can go through other Ortoo stations (Via). See the Full Guide, section 9.';
  check(qg.includes(wr), `Quick Start, GOOD TO KNOW: "${wr}"`);
  check(flat(g).includes('(On an update, Setup stops the installed Ortoo itself: section 10.)'), 'section 2: the update reference is now section 10');
  // (review) The install section's pointer to the underrun entry, now in section 12.
  check(flat(section(g, 2)).includes('Section 12, "buffer underrun or overrun now and then", says why.'), 'section 2: "Section 12, "buffer underrun or overrun now and then", says why."');
});

scenario('digiactive', 'digi indicator: the Full Guide, 6 (the status bar and the messages while repeating), 9 (Ortoo asks; queued items wait), 12 (the box)', () => {
  const g = readText(GUIDE);
  const srv = fs.readFileSync(path.join(REPO, 'server.js'), 'utf8');
  const app = fs.readFileSync(path.join(REPO, 'public', 'app.js'), 'utf8');
  const html = fs.readFileSync(path.join(REPO, 'public', 'index.html'), 'utf8');
  const quietS = Number((/const DIGI_QUIET_MS = envMs\('ORTOO_DIGI_QUIET_MS', (\d+) \* 1000\);/.exec(srv) || [])[1]);
  check(quietS === 30, `server.js: DIGI_QUIET_MS 30 s (${quietS})`);
  check(app.includes("state.digiActive ? 'repeating now' : 'on'") && app.includes('`Digipeater: ${digi} · '), 'app.js: the status bar says "Digipeater: repeating now" (at its right end, p018 round 2)');
  check(srv.includes("addLog('sys', 'Repeating for other stations (digipeater)')"), 'server.js: "Repeating for other stations (digipeater)"');
  check(/addLog\('sys', `Repeating ended: \$\{[^`]*repeat/.test(srv), 'server.js: "Repeating ended: <n> repeats over <time>"');
  check(srv.includes('Your station is repeating for other stations right now'), 'server.js: the refusal "Your station is repeating for other stations right now"');
  check(/id="rp-send">Send anyway<\/button>/.test(html) && /id="rp-wait"[^>]*>Wait<\/button>/.test(html), 'index.html: the box\'s buttons Send anyway and Wait');
  const s6 = flat(section(g, 6));
  const w6 = 'TX lights while the modem repeats for other stations. While it repeats, the status bar says "Digipeater: repeating now", and the messages say "Repeating for other stations (digipeater)" and, 30 seconds after the last repeat, "Repeating ended: [n] repeats over [time]".';
  check(s6.includes(w6), `Full Guide, 6: "${w6}"`);
  const s9 = flat(section(g, 9));
  const w9 = 'While your station is repeating ("Digipeater: repeating now" in the status bar), Ortoo asks before you call or ping, send a file, CQ, Broadcast or level test bursts: Wait, or Send anyway. Choose Wait. Queued files wait by themselves.';
  const mid = s9.slice(s9.indexOf('Settings at the station in the middle'), s9.indexOf('Send a file through a relay'));
  check(mid.includes(w9), `Full Guide, 9, Settings at the station in the middle: "${w9}"`);
  const w95 = '- While your station is repeating for others, queued items wait until 30 seconds after the last repeat.';
  const relay = s9.slice(s9.indexOf('At the relay station'), s9.indexOf('CQ and Broadcast through a digipeater'));
  check(relay.includes(w95), `Full Guide, 9, At the relay station: "${w95}"`);
  const s12 = flat(section(g, 12));
  const w12 = 'A box says "Your station is repeating for other stations right now". Your modem is a digipeater and is repeating another session. Click Wait, and send when "Digipeater: repeating now" has gone from the status bar.';
  check(s12.includes(w12), `Full Guide, 12: "${w12}"`);
});

scenario('forms-migrate', '(forms ship 4) the Full Guide: section 3\'s copy list has no forms folder; section 8 does not say the move from the bundle copies forms', () => {
  const text = readText(GUIDE);
  const s3 = section(text, 3);
  const list = (/COPIES \(never moves\) these into[^\n]*\n((?:  - [^\n]*\n)+)/.exec(s3) || [])[1] || '';
  check(list.length > 0, `Full Guide, 3: the copy list found (${list.split('\n').filter(Boolean).length} items)`);
  check(!/forms/i.test(list), `Full Guide, 3: the copy list has no forms folder (${JSON.stringify((list.match(/^.*forms.*$/im) || ['none'])[0])})`);
  const s8 = flat(section(text, 8));
  check(s8.length > 0 && !/(bundle|section 3)[^.]*cop(y|ies)|cop(y|ies)[^.]*(bundle|section 3)/i.test(s8),
    `Full Guide, 8: does not say the move from the bundle copies forms (${JSON.stringify((s8.match(/[^.]*(bundle|section 3)[^.]*\./i) || ['none'])[0])})`);
});

const HIS_CHECK = 'Check-In / Check-Out'; // (0.1.10 A) the forms.json name of K6OLI's CheckInOut
scenario('forms-credit', '(forms ship 5) the shipped forms credited: the Full Guide, 8 (names, by Oliver K6OLI, MIT, the link); no Check-In/Out in either guide; README\'s Forms section and Licence sentence', () => {
  const LINK = 'https://github.com/K6OLI/LAXNORTHEAST-FORMS';
  let names = [];
  try { names = JSON.parse(readText(path.join(REPO, 'forms', 'forms.json'))).forms.map((f) => f.name); } catch { /* below */ }
  check(names.length === 8, `forms.json: eight names (${names.join(', ')})`);
  const s8 = flat(section(readText(GUIDE), 8));
  const missing = names.filter((n) => !s8.includes(n));
  check(names.length && missing.length === 0, `Full Guide, 8: names every shipped form (missing: ${missing.join(', ') || 'none'})`);
  check(/LAXNORTHEAST forms/.test(s8) && /by Oliver K6OLI/.test(s8), 'Full Guide, 8: "LAXNORTHEAST forms" and "by Oliver K6OLI"');
  check(/\bMIT\b/.test(s8) && s8.includes(LINK), `Full Guide, 8: MIT and ${LINK}`);
  // (0.1.10 A) "Check-In / Check-Out" only as the name of his form (Ortoo's own old two are gone).
  const otherCheck = (t) => (flat(t).split(HIS_CHECK).join('').match(/[^\n]{0,40}check-?\s*(in|out)\b[^\n]{0,40}/i) || [null])[0];
  for (const [f, label] of [[GUIDE, 'the Full Guide'], [QS, 'the Quick Start']]) {
    const t = readText(f);
    check(t.length > 0 && !otherCheck(t), `${label}: Check-In / Check-Out only as his form's name (${JSON.stringify(otherCheck(t) || 'none other')})`);
  }
  const readme = readText(path.join(REPO, 'README.md'));
  const fm = /^## Forms\n([\s\S]*?)(?=^## |(?![\s\S]))/m.exec(readme);
  const fs_ = flat(fm ? fm[1] : '');
  check(!!fm && /by Oliver K6OLI/.test(fs_) && fs_.includes(LINK) && /\bMIT\b/.test(fs_), `README.md: a "## Forms" section with "by Oliver K6OLI", MIT and the link (${JSON.stringify(fs_.slice(0, 160))})`);
  const lic = flat((/^## Licence\n([\s\S]*?)(?=^## |(?![\s\S]))/m.exec(readme) || [])[1] || '');
  check(lic.includes('the LAXNORTHEAST forms (MIT)'), `README.md, Licence: "the LAXNORTHEAST forms (MIT)" (${JSON.stringify(lic.slice(-200))})`);
  const missingRm = names.filter((n) => !fs_.includes(n));
  check(names.length && !missingRm.length, `README.md, Forms: names every shipped form (missing: ${missingRm.join(', ') || 'none'})`);
  check(!/[^\x00-\x7F]/.test(readme) && !otherCheck(readme), `README.md: ASCII, Check-In / Check-Out only as his form's name (${JSON.stringify(otherCheck(readme) || 'none other')})`);
});

scenario('independence', '(2h) README.md: the independence paragraph word for word; never "Winlink replacement" / "replacement for Winlink"', () => {
  const P = 'Ortoo is an independent project. It is not affiliated with or endorsed by the Amateur Radio Safety Foundation (Winlink) or by the author of VARA. It runs on the open VardeFM modem, not on VARA.';
  const readme = readText(path.join(REPO, 'README.md'));
  const paras = readme.split(/\n\s*\n/).map((p) => flat(p).trim());
  check(paras.includes(P), `README.md: the independence paragraph, word for word, as a paragraph of its own (${paras.includes(P) ? 'there' : paras.some((p) => /independent project/.test(p)) ? 'a different "independent project" paragraph' : 'not there'})`);
  const bad = readme.match(/winlink\s+replacement|replacement\s+for\s+winlink/i);
  check(readme.length > 0 && !bad, `README.md: no "Winlink replacement" / "replacement for Winlink" (${bad ? JSON.stringify(bad[0]) : 'none'})`);
  const client = readme.match(/not\s+a\s+winlink\s+client/i);
  check(readme.length > 0 && !client, `README.md: no "not a Winlink client" (${client ? JSON.stringify(client[0]) : 'none'})`);
  const head = readme.match(/^##\s+not\s+affiliated\b.*$/im);
  check(readme.length > 0 && !head, `README.md: no "## Not affiliated" heading (${head ? JSON.stringify(head[0]) : 'none'})`);
});

scenario('cq-via', '(2h 0b) the Full Guide, 9: Broadcast and CQ both show Via 1 / Via 2, one path; empty = direct; the old sentence gone', () => {
  const s9 = flat(section(readText(GUIDE), 9));
  const want = 'Broadcast and CQ (with no link) both show Via 1 and Via 2. They are one path: what you send with either is kept and shown in both next time. Empty fields: no Vias, the CQ or broadcast goes direct. Check them at the start of a net. They need the modem\'s KISS port.';
  check(s9.includes(want), `section 9: "${want}" (${JSON.stringify((s9.match(/[^.]*Via 1 and Via 2[^]{0,300}/) || ['none'])[0])})`);
  const old = /The Broadcast dialog has Via 1 and Via 2|CQ \(with no link\) uses them too/;
  check(s9.length > 0 && !old.test(s9), `section 9: the old sentence gone (${JSON.stringify((s9.match(old) || ['none'])[0])})`);
});

scenario('onefile', '(2h, full release) one file to download: the latest release and only the Setup.exe; no .sha256; the Code button is the source; the optional check in the Full Guide only; the template; no bare <word> in the guides', () => {
  const REL = 'https://github.com/ar3077/Ortoo/releases';
  const REL_LATEST = 'https://github.com/ar3077/Ortoo/releases/latest';
  const g = readText(GUIDE);
  const q = readText(QS);
  const readme = readText(path.join(REPO, 'README.md'));
  const tpl = readText(path.join(REPO, 'docs', 'RELEASE-NOTES-TEMPLATE.md'));
  const html = readText(path.join(REPO, 'public', 'index.html'));
  const user = [['README.md', readme], ['Quick Start', q], ['Full Guide', g], ['release-notes template', tpl], ['Help (index.html)', html]];
  check(g.length && q.length && readme.length && tpl.length && html.length, 'README.md, both guides, the release-notes template and index.html read');
  const sha = user.filter(([, t]) => /\.sha256\b|both files/i.test(t)).map(([n]) => n);
  check(!sha.length, `no ".sha256" (nor "both files") in README.md, the guides, the template or Help (${sha.join(', ') || 'none'})`);
  const R1 = `Download: open the latest release, ${REL_LATEST}, and download only one file from its Assets: Ortoo-[version]-Setup.exe (for example Ortoo-0.1.10-Setup.exe). Run it.`;
  check(flat(readme).includes(R1), `README.md: "${R1}"`);
  const R2 = `Older versions: ${REL}`;
  check(flat(readme).includes(R2) && !flat(readme).includes(`${R2}/latest`), `README.md: "${R2}"`);
  const s1 = flat(section(g, 1));
  const G1 = `Open the latest release: ${REL_LATEST} In Assets, download only one file: Ortoo-[version]-Setup.exe (for example Ortoo-0.1.10-Setup.exe).`;
  check(s1.includes(G1), `Full Guide, 1: "${G1}" (${JSON.stringify(s1.slice(0, 160))})`);
  const CODE = 'The green Code button (Download ZIP) and the "Source code" files under Assets are the source code, not the installer.';
  check(flat(readme).includes(CODE), `README.md: "${CODE}"`);
  check(s1.includes(CODE), `Full Guide, 1: "${CODE}"`);
  const linkLatest = [['README.md', readme], ['Full Guide, 1', section(g, 1)]].filter(([, t]) => !t.includes(REL_LATEST)).map(([n]) => n);
  check(!linkLatest.length, `README.md and the Full Guide, 1 link ${REL_LATEST} (missing in: ${linkLatest.join(', ') || 'none'})`);
  const preRel = [['README.md', readme], ['Quick Start', q], ['Full Guide', g], ['Help (index.html)', html]]
    .filter(([, t]) => /pre-?release/i.test(t) || /Under the release,/.test(flat(t))).map(([n]) => n);
  check(!preRel.length, `no "pre-release" nor the old "Under the release," in README.md, the guides or Help (${preRel.join(', ') || 'none'})`);
  const G3 = 'Optional check: on the release page, GitHub shows the file\'s SHA-256 next to it.';
  check(s1.includes(G3) && s1.includes('Get-FileHash .\\Ortoo-0.1.10-Setup.exe -Algorithm SHA256') && s1.includes('Compare the Hash it prints with the SHA-256 on the release page.'),
    `Full Guide, 1: "${G3}", "Get-FileHash .\\Ortoo-0.1.10-Setup.exe -Algorithm SHA256", "Compare the Hash it prints with the SHA-256 on the release page."`);
  const elsewhere = [['README.md', readme], ['Quick Start', q]].filter(([, t]) => /Get-FileHash|SHA-?256/i.test(t)).map(([n]) => n);
  check(!elsewhere.length, `the hash check is in the Full Guide only: none in README.md or the Quick Start (${elsewhere.join(', ') || 'none'})`);
  const G10 = '1. Download the new Setup.exe from the latest release (section 1).';
  check(flat(section(g, 10)).includes(G10), `Full Guide, 10: "${G10}"`);
  const G10R = `Roll back: run the OLDER Setup.exe the same way. Keep the Setup.exe of each version you install, for this. Older versions are also on ${REL}`;
  const s10 = flat(section(g, 10));
  check(s10.includes(G10R) && !s10.includes(`${G10R}/latest`), `Full Guide, 10: "${G10R}"`);
  const comments = (tpl.match(/<!--[\s\S]*?-->/g) || []).map(flat).join(' ');
  check(/Upload only Ortoo-<Version>-Setup\.exe/.test(comments), `template: an HTML comment "Upload only Ortoo-<Version>-Setup.exe ..." (${JSON.stringify(comments.slice(-160))})`);
  check(/Publish as a full release \("Set as the latest release"\), not a pre-release/.test(comments),
    `template: an HTML comment "Publish as a full release ("Set as the latest release"), not a pre-release ..." (${JSON.stringify(comments.slice(0, 200))})`);
  const tplBody = tpl.replace(/<!--[\s\S]*?-->/g, '');
  check(tplBody.length && !/pre-?release/i.test(tplBody), `template: no "pre-release" outside its HTML comments (${(tplBody.match(/[^\n]*pre-?release[^\n]*/i) || ['none'])[0]})`);
  const T1 = 'GitHub shows the SHA-256 of Ortoo-<Version>-Setup.exe next to it, under Assets.';
  check(flat(tpl).includes(T1) && tpl.includes('`Get-FileHash .\\Ortoo-<Version>-Setup.exe -Algorithm SHA256`') && !/<SHA256>/.test(tpl),
    `template, Check the download: "${T1}", the Get-FileHash line kept, no hand-filled <SHA256>`);
  check(flat(tpl).includes(`Older releases: ${REL}`) && !/Older releases are on this page/.test(tpl), `template: "Older releases: ${REL}" (not "on this page")`);
  // GitHub's Markdown drops <version>, <your call>, <file>, <n>, <time> ... (an HTML tag to it).
  for (const [name, t] of [['Quick Start', q], ['Full Guide', g]]) {
    const bare = [];
    t.replace(/<!--[\s\S]*?-->/g, '').split('\n').forEach((l, i) => {
      for (const m of l.replace(/`[^`\n]*`/g, '').match(/<(?!https?:)[^<>\s][^<>\n]*>/g) || []) bare.push(`line ${i + 1} ${m}`);
    });
    check(t.length && !bare.length, `${name}: no bare <word> outside code spans (${bare.join(', ') || 'none'})`);
  }
});

scenario('relnotes', '(2h 2, full release) the release-notes template: one version marker <Version>; generic (no OrtooBundle step, no "first release"); both first lines; Start here and What is new', () => {
  const tpl = readText(path.join(REPO, 'docs', 'RELEASE-NOTES-TEMPLATE.md'));
  const vers = [...new Set((tpl.match(/<[A-Za-z]*Version[A-Za-z]*>/g) || []))];
  check(tpl.length && vers.length === 1 && vers[0] === '<Version>' && flat(tpl).includes('Ortoo <Version>, the chat and file-transfer app.'),
    `template: one version marker, <Version> (${vers.join(' ') || 'none'}), and "Ortoo <Version>, the chat and file-transfer app."`);
  const old = tpl.match(/OrtooBundle|first release|This copy is for/i);
  check(tpl.length && !old, `template: generic, not the 0.1.0 copy: no C:\\OrtooBundle step, no "first release", no "This copy is for" (${old ? JSON.stringify(old[0]) : 'none'})`);
  const lines = tpl.replace(/\r/g, '').split('\n');
  check(lines.includes('Update: Optional') && lines.includes('Update: All stations together'),
    `template: both first-line choices, each a line: "Update: Optional", "Update: All stations together" (${JSON.stringify(lines.filter((l) => /^Update:/.test(l)))})`);
  const heads = lines.filter((l) => /^## /.test(l));
  check(heads.includes('## Start here') && heads.includes('## What is new'), `template: "## Start here" and "## What is new" (${JSON.stringify(heads)})`);
  const stale = tpl.match(/^##\s*Not included\b.*$|No message forms/im);
  check(tpl.length && !stale, `template: no "## Not included" / "No message forms are included." (Ortoo ships the forms) (${stale ? JSON.stringify(stale[0]) : 'none'})`);
  const top = flat((tpl.match(/^<!--[\s\S]*?-->/) || [''])[0]);
  const LB = 'GitHub keeps line breaks in a release body: join each paragraph and list item into one line when pasting.';
  check(top.includes(LB), `template, top comment: "${LB}"`);
  // (p015 D) Digipeater is ticked for a new station since 0.1.4 (p014 a).
  const DG = '- Digipeater option: in Ortoo Station Setup, "Digipeater: repeat for other stations" lets other stations use you as a Via. It is ticked for a new station; untick it if this station must not transmit for others.';
  check(flat(tpl).includes(DG), `template: "${DG}"`);
  const docs = [['README.md', readText(path.join(REPO, 'README.md'))], ['Quick Start', readText(QS)], ['Full Guide', readText(GUIDE)], ['release-notes template', tpl], ['Help (index.html)', readText(path.join(REPO, 'public', 'index.html'))]];
  const off = docs.filter(([, t]) => /off by default/i.test(flat(t))).map(([n]) => n);
  check(docs.every(([, t]) => t.length) && !off.length, `no "off by default" in README.md, the guides, the template or Help (${off.join(', ') || 'none'})`);
});

scenario('gh-case', '(2h 2 follow-up) github.com/ar3077/Ortoo with a capital O everywhere users see or click it (docs\\, README.md, public\\, installer\\, package.json)', () => {
  const ls = spawnSync('git', ['--no-optional-locks', '-C', REPO, 'ls-files', '-z', 'docs', 'README.md', 'public', 'installer', 'package.json'], { encoding: 'utf8' });
  const files = ls.stdout.split('\0').filter(Boolean);
  check(ls.status === 0 && files.includes('package.json') && files.includes('installer/ortoo.iss') && files.includes('public/index.html'), `git ls-files: ${files.length} files (package.json, installer\\ortoo.iss, public\\index.html among them)`);
  const low = [];
  for (const f of files) {
    let t; try { t = fs.readFileSync(path.join(REPO, f), 'latin1'); } catch { continue; }
    t.split(/\r?\n/).forEach((l, i) => { if (/github\.com\/ar3077\/ortoo(?![A-Za-z0-9_-])/.test(l)) low.push(`${f}:${i + 1}`); });
  }
  check(!low.length, `no lower-case github.com/ar3077/ortoo (${low.join(', ') || 'none'})`);
});

scenario('snr-help', '(Ping stage 1; p018 round 2: On frequency) Help, On frequency: the one S/N rule (bars, number, word; 16 / 8 dB, 4 bars from 19); the old 10 / 5 gone', () => {
  const html = flat(readText(path.join(REPO, 'public', 'index.html')));
  const RULE = 'Each S/N shows signal bars, the number and a word (here, when you point at it): <em>good</em> (green, 16 dB or more: the fastest speeds; 3 bars, 4 from 19 dB), <em>fair</em> (yellow, 8 to under 16 dB: 2 bars), <em>poor</em> (red, below 8 dB: 1 bar), or <em>not known</em> (dashed bars) when there is no reading. The bar above the messages shows both while connected (<em>I hear them</em> / <em>They hear me</em>).';
  const heard = (html.match(/<dt>On frequency<\/dt><dd>(.*?)<\/dd>/) || [])[1] || '';
  check(heard.length > 0, `Help has its On frequency entry (${heard.length} chars)`);
  check(heard.endsWith(RULE), `Help, On frequency ends: "${RULE}"`);
  check(!/<dt>Heard<\/dt>/.test(html), 'Help: no Heard entry (the dialog is gone)');
  check(!/10 dB or more|amber 5 to 10|red below 5/.test(html), 'Help: no "10 dB or more" / "amber 5 to 10" / "red below 5"');
});

scenario('ping-docs', '(Ping stage 3) Help: the Ping entry, Heard\'s Ping, Connect\'s ask-first list; the Full Guide, 9: the Ping step (last hop only, the far station needs nothing new); the Quick Start line', () => {
  const html = flat(readText(path.join(REPO, 'public', 'index.html')));
  const ping = (html.match(/<dt>Ping<\/dt><dd>(.*?)<\/dd>/) || [])[1] || '';
  check(ping.length > 0, `Help has a Ping entry (${ping.length} chars)`);
  check(/<dt>Connect<\/dt><dd>(?:(?!<dt>).)*<\/dd>\s*<dt>Ping<\/dt>/.test(html), 'Help: Ping right after Connect');
  for (const w of ['a short call, an S/N report each way, a polite hang-up', '<em>Ping K1ABC: I hear them 18.2 dB good, they hear me 12.0 dB fair (direct)</em>',
    'in the Connect dialog (between Cancel and Connect, with <em>Via 1</em> / <em>Via 2</em>) or in an On frequency row (always direct, at once)',
    '<em>Pinging K1ABC…</em> while it runs. Once linked, it waits up to 10 s for their report, 8 s more for each Via.',
    'each end measures only the hop next to it (<em>last hop only</em>)', 'With two Vias, the hop from Via 1 to Via 2 is not measured.',
    'The far station needs nothing new', 'Disconnect stops a ping at once: the link closes on the next clear channel, and anything still going is cut', 'queued files wait until it is over']) {
    check(ping.includes(w), `Help, Ping: "${w}"`);
  }
  const heard = (html.match(/<dt>On frequency<\/dt><dd>(.*?)<\/dd>/) || [])[1] || '';
  check(heard.includes('<em>Ping</em> in its row pings it at once, direct.'), 'Help, On frequency: "<em>Ping</em> in its row pings it at once, direct."');
  check(html.includes('Connect, Ping, Send File, CQ, Broadcast and level test bursts ask first'), 'Help, Connect: "Connect, Ping, Send File, CQ, Broadcast and level test bursts ask first"');
  const g = readText(GUIDE);
  const s9 = flat(section(g, 9));
  const block = s9.slice(s9.indexOf('Ping: check a path first'), s9.indexOf('Settings at the station in the middle'));
  check(s9.indexOf('Ping: check a path first') > s9.indexOf('Which one?') && block.length > 0, 'Full Guide, 9: "Ping: check a path first", after "Which one?"');
  for (const w of ['Ping makes a short call, swaps S/N reports both ways, hangs up politely and writes one line, for example "Ping K1ABC: I hear them 18.2 dB good, they hear me 12.0 dB fair (direct)".',
    '1. Connect: Call station, and Via 1 / Via 2 if needed. Click Ping (between Cancel and Connect). Or click Ping in an On frequency row (always direct).',
    '2. The status bar says "Pinging K1ABC..." until it is done. Once linked, it waits up to 10 seconds for their report, 8 more for each Via.',
    'Through a Via, each end measures only the hop next to it: how well you hear Via 1, and how well the far station hears the last Via ("last hop only"). With two Vias, the hop from Via 1 to Via 2 is not measured.',
    'The far station needs nothing new: it sees a short link.', 'Disconnect stops a ping at once: the link closes on the next clear channel, and anything still going is cut. Queued files wait until it is over.']) {
    check(block.includes(w), `Full Guide, 9, Ping: "${w}"`);
  }
  const qs = readText(QS);
  const ql = '   - Ping (in Connect, or in an On frequency row): checks the S/N both ways.';
  const c5 = qs.slice(qs.indexOf('5. MAKE A CONTACT'), qs.indexOf('6. STOP'));
  check(c5.split(/\r?\n/).includes(ql), `Quick Start, 5. MAKE A CONTACT: "${ql}"`);
});

scenario('panels-docs', '(p018 round 2) On frequency, the Comms Monitor and the panel sizes: Help, the Full Guide (4, 6) and the Quick Start; no Heard dialog left', () => {
  const html = flat(readText(path.join(REPO, 'public', 'index.html')));
  const help = (html.match(/<dialog id="dlg-help">(.*?)<\/dialog>/) || [])[1] || '';
  for (const w of [
    '<dt>On frequency</dt><dd>The panel above the messages: the stations heard in the last 30 minutes, newest first; <em>Show older</em> lists the rest. Each row shows the station, when it was last heard, what on (<em>Connection</em>, <em>Ping</em>, <em>Broadcast</em>, <em>CQ</em>, <em>Digipeater</em> for a station heard repeating others, or <em>Other</em>), the path its signal came by (<em>Direct</em>, or the stations that relayed it), and both S/N (dashed bars and — when there is no reading). Point at a row to see how often it was heard. <em>Ping</em> in its row pings it at once, direct. <em>Connect</em> opens the Connect dialog with the station filled in (the station only: a path heard here is Ortoo relays, not digipeaters). <em>Send file</em> opens Send File with the station as <em>To</em>.',
    '<dt>Comms Monitor</dt><dd>What goes over the air unconnected, under the messages. <em>Comms Monitor</em> in the top bar shows or hides it; Ortoo remembers. Each line: the time with seconds, the kind (<em>BCST</em>: a broadcast heard; <em>CQ</em>: a CQ heard; <em>TX</em>: what your station sent, such as CQ, broadcasts, level test bursts and repeats for other stations), the S/N (— until it is known, and for your own) and the text as it came. Every copy heard is a line of its own (except another station\'s level test, see below), also a repeat by another path, each with its path; * marks the stations that had repeated that copy (the messages show it once). Link traffic itself is not listed.',
    // (round 2, part 2) the calls between other stations come between (the links scenario)
    'Choose <em>Everything</em>, <em>Broadcasts</em>, <em>CQ</em>, <em>Our TX</em> or <em>Calls</em> to show only those. <em>Copy</em> copies the lines shown. Ortoo keeps the last 500 lines while it runs. × hides the monitor.</dd>',
    // (fix2) a dragged size wins; automatic ones leave the messages 6 lines; On frequency one line when nobody was heard
    '<dt>Panel sizes</dt><dd>Drag the bar under On frequency, or above the Comms Monitor, to resize it, or press Tab to reach the bar and use the arrow keys. A bar you drag takes room from the messages first, down to 2 lines and the message box, then from the other panel, down to its header and one row. Ortoo keeps the sizes you set, also after a restart. Double-click the bar to size it automatically again: automatic sizes leave the messages 6 lines. In a window too small for the sizes, the Comms Monitor gets smaller first, then On frequency, only on screen: the sizes you set are kept. On frequency is one line high while nobody was heard. When the messages get smaller, they stay on the newest line, unless you scrolled back to read.</dd>',
  ]) check(help.includes(w), `Help: "${w.slice(0, 90)}..."`);
  check(!/Heard dialog|opens Heard|in Heard\b|a Heard row|<dt>Heard<\/dt>/.test(html), 'the page: no Heard dialog, nothing pointing to it');
  const g = readText(GUIDE);
  const s6 = flat(section(g, 6));
  for (const w of [
    'On frequency, above the messages, lists the stations heard in the last 30 minutes, newest first ("Show older" lists the rest): when each was last heard, on what (a connection, a ping, a broadcast, a CQ, or repeating for others as a digipeater), the path its signal came by, and the S/N both ways. Point at a row to see how often it was heard. Ping in a row pings that station at once, direct; Connect and Send file open their dialogs with the station filled in.',
    'The Comms Monitor, under the messages, lists what goes over the air unconnected: the time with seconds, the kind (BCST a broadcast heard, CQ a CQ heard, TX what your station sent), the S/N and the text as it came. Every copy heard is its own line (except another station\'s level test, see below), also a repeat by another path, each with its path (* marks the stations that had repeated it); the messages show it once. Link traffic itself is not listed.',
    'Comms Monitor in the top bar shows or hides it. The menu shows Everything, Broadcasts, CQ, Our TX or Calls; Copy copies the lines shown. Ortoo keeps the last 500 lines while it runs.',
    'Drag the bar under On frequency, or above the Comms Monitor, to resize it. A bar you drag takes room from the messages first, down to 2 lines and the message box, then from the other panel, down to its header and one row. Ortoo keeps the sizes you set, also after a restart. Double-click the bar to size it automatically again: automatic sizes leave the messages 6 lines. In a window too small for the sizes, the Comms Monitor gets smaller first, then On frequency, only on screen. On frequency is one line high while nobody was heard.',
  ]) check(s6.includes(w), `Full Guide, 6: "${w.slice(0, 90)}..."`);
  const s4 = flat(section(g, 4));
  const a2 = '2. The OTHER station looks at On frequency in Ortoo. Your S/N is in the "I hear them" column, on your call sign\'s line.';
  check(s4.includes(a2), `Full Guide, 4, method A step 2: "${a2}"`);
  for (const [name, f] of [['Full Guide', GUIDE], ['Quick Start', QS]]) check(!/\bHeard\b/.test(readText(f)), `${name}: no "Heard" left`);
});

scenario('round3-docs', '(p018 round 3) Forms, the Deliveries search, the Comms Monitor\'s copies, Connect greyed, the messages on the newest line: Help, the Full Guide (6, 8) and the Quick Start', () => {
  const html = flat(readText(path.join(REPO, 'public', 'index.html')));
  const help = (html.match(/<dialog id="dlg-help">(.*?)<\/dialog>/) || [])[1] || '';
  const forms = (help.match(/<dt>Forms<\/dt><dd>(.*?)<\/dd>/) || [])[1] || '';
  for (const w of [
    '<em>Forms</em> on the toolbar lists the forms that come with <span data-app-name>Ortoo</span>, the LAXNORTHEAST forms V10 by Oliver K6OLI (MIT licence): ICS 213, ICS 214, HAvBED, Resource Request, ED Capacity Poll, SitRep, Check-In / Check-Out and DYFI (<a href="https://github.com/K6OLI/LAXNORTHEAST-FORMS" target="_blank" rel="noopener">github.com/K6OLI/LAXNORTHEAST-FORMS</a>). Each opens blank in its own window or tab.',
    // (0.1.10 A) DYFI: what it is and what Ortoo does with it; the lookups offline
    "DYFI is USGS's earthquake report: <span data-app-name>Ortoo</span> sends it over the air like any form; it does not report to USGS.",
    "Fill it in and click the form's own <em>Save JSON</em>: <span data-app-name>Ortoo</span> saves the file in Documents\\Ortoo\\Filled forms and shows <em>saved</em>, with <em>Send...</em> (Send File with the file in it) and <em>Show folder</em>.",
    "If <span data-app-name>Ortoo</span>'s window was closed after the form opened, the browser downloads the file instead (to Downloads): send it with <em>Send File</em>. A reloaded <span data-app-name>Ortoo</span> page still saves it.",
    '<em>Send...</em> is greyed when Send File is (point at it to see why).',
    'Closing a form with entries not saved asks first. <em>Print Form</em> prints it. A form opened from <span data-app-name>Ortoo</span> cannot reach the internet, so its online lookups (<em>HamDB</em>, and DYFI\'s address and earthquake lookups) do not work there.',
    'A form file (.json) you send or receive opens in its form, read-only, when you click its name in Deliveries.',
  ]) check(forms.includes(w), `Help, Forms: "${w.slice(0, 100)}..."`);
  check(!/reloaded after the form opened/.test(forms + flat(readText(GUIDE))), 'Help and the Full Guide: no "closed or reloaded" (a reloaded page still saves the form)');
  const dl = (help.match(/<dt>Deliveries<\/dt><dd>(.*?)<\/dd>/) || [])[1] || '';
  const dw = 'The search at its top finds files of every day: type words in any order (part of a file name, a call sign, or a form\'s name such as <em>ics 213</em>; a form name a letter or two off is found too, a call sign only as typed or by its start), pick a station, <em>Both ways</em>, <em>Received</em> or <em>Sent</em>, and <em>Today</em>, <em>Last 7 days</em> or <em>All days</em>. <em>Reset search</em> goes back to today\'s list. With nothing today, it says how many files older days have, with a button to show them.';
  check(dl.includes(dw), `Help, Deliveries: "${dw.slice(0, 100)}..."`);
  const of = (help.match(/<dt>On frequency<\/dt><dd>(.*?)<\/dd>/) || [])[1] || '';
  const ow = '<em>Ping</em> and <em>Connect</em> are greyed while you are linked or calling; point at them to see why.';
  check(of.includes(ow), `Help, On frequency: "${ow}"`);
  const g = readText(GUIDE);
  const s6 = flat(section(g, 6));
  for (const w of [
    'Connect is greyed while you are linked or calling.',
    'The search at the top of Deliveries finds files of every day: words in any order (part of a file name, a call sign, or a form\'s name such as "ics 213"), a station, Both ways / Received / Sent, and Today / Last 7 days / All days. Reset search goes back to today\'s list.',
    'When the messages get smaller, they stay on the newest line, unless you scrolled back to read.',
  ]) check(s6.includes(w), `Full Guide, 6: "${w.slice(0, 100)}..."`);
  const s8 = flat(section(g, 8));
  for (const w of [
    'To fill in a form: Forms on the toolbar, then the form. It opens blank in its own window or tab. Fill it in and click the form\'s own Save JSON. Ortoo saves the file in Documents\\Ortoo\\Filled forms and shows "saved" with Send... (Send File with the file in it) and Show folder.',
    'If Ortoo\'s window was closed after the form opened, the file goes to Downloads instead: send it with Send File. A reloaded Ortoo page still saves it.',
    'Closing a form with entries not saved asks first. Print Form prints it. A form opened from Ortoo cannot reach the internet (no HamDB lookup, and no address or earthquake lookup in DYFI).',
    // (0.1.10 A)
    'DYFI is USGS\'s earthquake report: Ortoo sends it over the air like any form; it does not report to USGS.',
  ]) check(s8.includes(w), `Full Guide, 8: "${w.slice(0, 100)}..."`);
  const qs = flat(readText(QS));
  const qw = '- Forms: pick one, fill it in, click its Save JSON, then Send... in Ortoo.';
  check(qs.includes(qw), `Quick Start: "${qw}"`);
});

scenario('fix2-docs', '(p018 fix2) Forms: the form\'s own Send... and Show folder, Open Filled forms folder, ICS 214\'s Live File Autosave; the scheme; the Deliveries stations: Help and the Full Guide (6, 8)', () => {
  const html = flat(readText(path.join(REPO, 'public', 'index.html')));
  const help = (html.match(/<dialog id="dlg-help">(.*?)<\/dialog>/) || [])[1] || '';
  const forms = (help.match(/<dt>Forms<\/dt><dd>(.*?)<\/dd>/) || [])[1] || '';
  for (const w of [
    "After saving, the form's own bar has <em>Send...</em> and <em>Show folder</em> too. <em>Open Filled forms folder</em>, in the Forms menu, opens that folder (and makes it if it is not there yet).",
    "ICS 214's <em>Live File Autosave</em> does not work in <span data-app-name>Ortoo</span>: use <em>Save JSON</em>.",
  ]) check(forms.includes(w), `Help, Forms: "${w.slice(0, 100)}..."`);
  const set = (help.match(/<dt>Settings<\/dt><dd>(.*?)<\/dd>/) || [])[1] || '';
  const sw = '<em>Font Size</em> and <em>Colour</em>: how the message display looks; <em>Colour</em> also colours Deliveries and the Comms Monitor. A new install starts with Dark Blue.';
  check(set.includes(sw), `Help, Settings: "${sw}"`);
  const dl = (help.match(/<dt>Deliveries<\/dt><dd>(.*?)<\/dd>/) || [])[1] || '';
  const dw = 'The station list has only the stations with a file in the days chosen; a station you picked stays in it.';
  check(dl.includes(dw), `Help, Deliveries: "${dw}"`);
  const g = readText(GUIDE);
  const s6 = flat(section(g, 6));
  const g6 = 'The station list has only the stations with a file in the days chosen.';
  check(s6.includes(g6), `Full Guide, 6: "${g6}"`);
  const s8 = flat(section(g, 8));
  for (const w of [
    "After saving, the form's own bar has Send... and Show folder too. Open Filled forms folder, in the Forms menu, opens that folder (and makes it if it is not there yet).",
    "ICS 214's Live File Autosave does not work in Ortoo: use Save JSON.",
  ]) check(s8.includes(w), `Full Guide, 8: "${w.slice(0, 100)}..."`);
});

scenario('cancel-docs', '(pending cancel) Help, Connect, and the Full Guide, 9: one plain sentence on what Cancel call does now', () => {
  const html = flat(readText(path.join(REPO, 'public', 'index.html')));
  const conn = (html.match(/<dt>Connect<\/dt><dd>(.*?)<\/dd>/) || [])[1] || '';
  const hw = 'Once your call is on the air, <em>Cancel call</em> waits a few seconds (<em>Cancelling…</em>) and closes the link at once if the station answers, so it is not left waiting; press it again to stop at once.';
  check(conn.includes(hw), `Help, Connect: "${hw}"`);
  check(conn.includes('anything you typed still goes first. If the other station doesn\'t answer, it turns into <em>Force disconnect</em>'), 'Help, Connect: the Force disconnect sentence still follows Disconnect\'s (review: not after Cancel call\'s)');
  const s9 = flat(section(readText(GUIDE), 9));
  const gw = 'Cancel call: once your call is on the air, Ortoo waits a few seconds (Cancelling...) and closes the link at once if the station answers, so it is not left waiting. Press it again to stop at once.';
  check(s9.includes(gw), `Full Guide, 9: "${gw}"`);
});

scenario('via-follow-docs', '(p015 B) Help: Connect, a Recent path\'s Vias follow the call, the route line; Send File, a Recent entry\'s relays follow To', () => {
  const html = flat(readText(path.join(REPO, 'public', 'index.html')));
  const conn = (html.match(/<dt>Connect<\/dt><dd>(.*?)<\/dd>/) || [])[1] || '';
  const cw = 'Picking a <em>Recent</em> path fills the Vias (where the modem has Via); typing another call clears them again (Vias you typed yourself stay). The line under them shows the path the call takes.';
  check(conn.includes(cw), `Help, Connect: "${cw}"`);
  // After the Via sentences, not between them (help-ui pins those two together).
  const relay = 'To relay a file through Ortoo stations, use Send File \u2192 <em>Via</em>. ';
  check(conn.indexOf(relay) > 0 && conn.indexOf(cw) === conn.indexOf(relay) + relay.length, 'Help, Connect: right after the Via 1 / Via 2 and "To relay a file" sentences');
  const sf = (html.match(/<dt>Send File<\/dt><dd>(.*?)<\/dd>/) || [])[1] || '';
  const sw = 'A <em>Recent</em> entry\'s relays go again when you type another <em>To</em> (relays you typed yourself stay).';
  check(sf.includes(sw) && sf.indexOf(sw) === sf.indexOf('and a receipt comes back the same way.') + 'and a receipt comes back the same way. '.length, `Help, Send File: "${sw}", after the relay sentence`);
});

scenario('width','no line of either guide over 80 columns (command lines, indented 5 or more, excepted)', () => {
  for (const [name, f] of [['Full Guide', GUIDE], ['Quick Start', QS]]) {
    const wide = readText(f).split('\n').map((l, i) => [i + 1, l]).filter(([, l]) => l.length > 80 && !/^ {5,}\S/.test(l));
    check(!wide.length, `${name}: ${wide.length ? wide.map(([n, l]) => `line ${n} (${l.length})`).join(', ') : 'none over 80'}`);
  }
});

scenario('update-docs', '(update stages 1 and 2, the update line) Help: Check for updates (what it shows, Install, the startup option and its line as a link, what is sent, installed releases only); the Full Guide, 10: the same', () => {
  const html = flat(readText(path.join(REPO, 'public', 'index.html')));
  const dd = (html.match(/<dt>Check for updates<\/dt><dd>(.*?)<\/dd>/) || [])[1] || '';
  check(dd.length > 0, `Help has a "Check for updates" entry (${dd.length} chars)`);
  check(/<dt>Settings<\/dt><dd>(?:(?!<dt>).)*<\/dd>\s*<dt>Check for updates<\/dt>/.test(html), 'Help: Check for updates right after Settings');
  for (const w of ['Help &rarr; <em>Check for updates...</em> asks GitHub whether a newer <span data-app-name>Ortoo</span> is out:',
    'its version, the first line of its release notes (<em>Update: Optional</em> or <em>Update: All stations together</em>) and a link to the release page.',
    '<em>Install</em> downloads its Setup.exe, checks it against the SHA-256 GitHub gives for it, and runs it: <span data-app-name>Ortoo</span> stops for less than a minute, updates and starts again; your settings and messages are kept.',
    'Nothing is installed without your click.',
    // (0.1.3 item 1) and once a day while it runs; a line found during a call or a link waits.
    '<em>Check for updates when Ortoo starts</em> (Chat Setup, on by default) asks once at each start and once a day while it runs, and writes one line in the messages only when a newer version is out.',
    'to open this window. During a call, a link or a level test, that line waits until it ends.',
    // (0.1.10 B) the second request: newer forms
    'It sends GitHub nothing but two requests (one for a newer <span data-app-name>Ortoo</span>, one for newer forms: see <em>Forms</em>) and, for Install, the download: no call sign, no settings.', 'Only an installed release checks.']) {
    check(dd.includes(w), `Help, Check for updates: "${w}"`);
  }
  check(!dd.includes('Install it with its Setup.exe'), 'Help: the stage 1 hand-install sentence is gone');
  check(!dd.includes('asks once at each start and writes'), 'Help: the once-per-start-only wording is gone (0.1.3 item 1)');
  // (update line) that line is a link to this window.
  const hLink = 'writes one line in the messages only when a newer version is out. Click that line (or Tab to it and press Enter) to open this window.';
  check(dd.includes(hLink), `Help, Check for updates: "${hLink}"`);
  const s10 = flat(section(readText(GUIDE), 10));
  for (const w of ['Check for updates: in Ortoo, Help > Check for updates... asks GitHub whether a newer Ortoo is out.',
    'It shows the new version, the first line of its release notes (Update: Optional, or Update: All stations together) and a link to the release page.',
    'Install (in that window, then Install now) downloads its Setup.exe, checks it against the SHA-256 GitHub gives for it, and runs it: Ortoo stops for less than a minute, updates and starts again. Your settings and messages are kept.',
    'The downloaded Setup.exe files are kept in %LOCALAPPDATA%\\Ortoo\\updates (the last two, for a roll back), with Setup\'s log.',
    '"Check for updates when Ortoo starts" (Chat Setup, on by default) asks 20 seconds after each start and once a day while it runs, and writes one line in the messages only when a newer version is out.',
    'to open Check for updates. During a call, a link or a level test, that line waits until it ends.',
    'Ortoo sends GitHub nothing but two requests (a newer Ortoo, newer forms: section 8) and, for Install, the download: no call sign, no settings, nothing about your station. GitHub sees your internet address, as with any web page.',
    'Only an installed release checks; a test build does not.',
    'To install by hand instead, follow the steps below.']) {
    check(s10.includes(w), `Full Guide, 10: "${w}"`);
  }
  // (update line) that line is a link to Check for updates.
  const gLink = 'writes one line in the messages only when a newer version is out. Click that line (or Tab to it and press Enter) to open Check for updates.';
  check(s10.includes(gLink), `Full Guide, 10: "${gLink}"`);
  check(!s10.includes('Install it as below.'), 'Full Guide, 10: the stage 1 "Install it as below." is gone');
  check(!s10.includes('asks once, 20 seconds after each start, and writes'), 'Full Guide, 10: the once-per-start-only wording is gone (0.1.3 item 1)');
  check(s10.indexOf('Check for updates: in Ortoo') >= 0 && s10.indexOf('Check for updates: in Ortoo') < s10.indexOf('Update: 1. Download'), 'Full Guide, 10: before "Update: 1. Download ..."');
});

// (0.1.10 B) Newer forms: Help's Forms entry and the Full Guide, 8.
scenario('forms-update-docs', '(0.1.10 B) newer forms: Help, Forms and the Full Guide, 8 (the dot, the line, the click, the check against the list, nothing restarts, an open form, greyed, the same check and setting, installed releases only, own forms still win; the Full Guide: the folder, not in the backups)', () => {
  const html = flat(readText(path.join(REPO, 'public', 'index.html')));
  const dd = (html.match(/<dt>Forms<\/dt><dd>(.*?)<\/dd>/) || [])[1] || '';
  for (const w of ['When a newer version of his forms is out and <span data-app-name>Ortoo</span>\'s list on GitHub approves it, <em>Forms</em> has a dot and its menu starts with <em>Newer forms are available (K6OLI, <i>date</i>). Install now</em>.',
    'A click downloads them from GitHub, checks each file against the list (SHA-256) and uses them at once: nothing restarts, and nothing is installed without your click.',
    'A form open then keeps its old version until you open it again.',
    'The line is greyed during a call, a link or a file (point at it to see why).',
    '<span data-app-name>Ortoo</span> asks with <em>Check for updates</em> (the same setting); only an installed release asks.',
    'Your own forms (Full Guide, 8) still win.']) {
    check(dd.includes(w), `Help, Forms: "${w}"`);
  }
  const s8 = flat(section(readText(GUIDE), 8));
  for (const w of ['Newer forms: when Oliver\'s forms have a newer version and Ortoo\'s list on GitHub approves it, Forms on the toolbar has a dot and its menu starts with "Newer forms are available (K6OLI, [date]). Install now".',
    'Click it: Ortoo downloads them from GitHub, checks each file against its list (SHA-256) and uses them at once. Nothing restarts, and nothing is installed without your click.',
    'A form open then keeps its old version until you open it again.',
    'The line is greyed during a call, a link or a file (point at it to see why).',
    'Ortoo asks with Check for updates (section 10, the same setting); only an installed release asks.',
    'The newer forms go in %LOCALAPPDATA%\\Ortoo\\forms-k6oli, which is not in the data backups (they can be installed again).',
    'Your own forms (below) still win.']) {
    check(s8.includes(w), `Full Guide, 8: "${w}"`);
  }
});

// (0.1.3 item 8) Stop Ortoo from the page: Help, Quick Start 6, the Full Guide 6.
scenario('stop-docs', '(0.1.3 item 8) Settings > Stop Ortoo...: Help (Settings), Quick Start 6, the Full Guide 6 (asks first, the page\'s texts, a box only when something did not stop, what it waits for, the digipeater question, the Start menu as the fallback)', () => {
  const html = flat(readText(path.join(REPO, 'public', 'index.html')));
  const dd = (html.match(/<dt>Settings<\/dt><dd>(.*?)<\/dd>/) || [])[1] || '';
  // (Modem off V1) the box asks what to stop: Stop Ortoo, or Modem off only.
  for (const w of ['<em>Stop Ortoo...</em>: a box asks <em>What do you want to stop?</em>: <em>Stop Ortoo</em> stops <span data-app-name>Ortoo</span> and the modem, as <em>Stop Ortoo</em> in the Start menu does;',
    'Not while a call, a link, a file, a queued delivery, a ping, a level test or an update is going.',
    'While your station is repeating for other stations, it asks first: <em>Wait</em> or <em>Stop anyway</em>.',
    // (review 5) the refusal for an Ortoo run by hand.
    'Only for an <span data-app-name>Ortoo</span> started with <em>Start Ortoo</em>; one run by hand stops with Ctrl+C in its window.']) {
    check(dd.includes(w), `Help, Settings: "${w}"`);
  }
  const qs6 = (flat(readText(QS)).match(/6\. STOP(.*?)GOOD TO KNOW/) || ['', ''])[1];
  const q = "Stop Ortoo: in Ortoo's page, Settings > Stop Ortoo...; or double-click Stop Ortoo on the desktop, or click it in the Start menu.";
  check(qs6.includes(q), `Quick Start, 6: "${q}" (${JSON.stringify(qs6.trim())})`);
  const s6 = flat(section(readText(GUIDE), 6));
  // (Modem off V1) no "Ortoo asks first.": the box asks what to stop (docs modem-off).
  for (const w of ["From Ortoo's page: Settings > Stop Ortoo... Or the Stop Ortoo button",
    'The page then says "Ortoo is stopping... You can close this tab."; in Ortoo\'s own window just "Ortoo is stopping...", as it closes by itself.', // (p019 new26) the own window's shorter text
    'If all went well there is no box. If something did not stop, a box says so, as in step 3, and stop.log has it.',
    'Not while a call, a link, a file, a queued delivery, a ping, a level test or an update is going.',
    'While your station is repeating for other stations (digipeater), it asks first: Wait or Stop anyway.',
    'If the page does not answer, use Stop Ortoo in the Start menu.',
    'Only for an Ortoo started with Start Ortoo; one run by hand stops with Ctrl+C in its window.']) {
    check(s6.includes(w), `Full Guide, 6: "${w}"`);
  }
  const step4 = s6.indexOf("4. Ortoo's window (or browser tab) stays open. Close it.");
  check(step4 !== -1 && s6.indexOf("From Ortoo's page: Settings > Stop Ortoo") > step4, `Full Guide, 6: "4. Ortoo's window (or browser tab) stays open. Close it.", and after the Start menu steps`);
});

scenario('pat-docs', '(Winlink (Pat)) Help, the Full Guide (13, contents, Where things are, 11) and README.md', () => {
  const html = flat(readText(path.join(REPO, 'public', 'index.html')));
  const dd = (html.match(/<dt>Winlink \(Pat\)<\/dt><dd>(.*?)<\/dd>/) || [])[1] || '';
  check(/<dt>Winlink \(Pat\)<\/dt><dd>(?:(?!<dt>).)*<\/dd>\s*<\/dl>/.test(html), 'Help: Winlink (Pat) is the last entry');
  for (const w of ['<em>Winlink</em> in the toolbar opens Pat, a free Winlink email program, in a new tab.',
    'Pat is not part of <span data-app-name>Ortoo</span>: the first time, the button asks for it.',
    "<em>Get Pat for me</em> downloads Pat 1.1.0 for Windows from <em>Pat's Releases page</em> and sets it up in Pat's own folder; if you already have Pat, <em>I already have it: Browse...</em> and choose its pat.exe.",
    'Internet only: Pat reaches Winlink over the internet, and <span data-app-name>Ortoo</span> keeps the radio.',
    "Pat starts with your call sign (without the -SSID). Until you have saved Pat's settings once, the box says Pat needs your grid square and your Winlink password, and Pat's settings page opens: enter them and click <em>Save Changes</em>.",
    'To send mail in Pat: <em>Compose</em>, write the message, <em>Post</em> (it goes to the Outbox), then <em>Action</em> &gt; <em>Connect</em>, choose telnet under <em>(select alias)</em>, then <em>Connect</em>.',
    "If Windows security blocks pat.exe (it can take a new program for a threat by mistake), the box says so; the rest of <span data-app-name>Ortoo</span> works. To see what it did, look in <em>Windows Security</em> &gt; <em>Protection history</em>.",
    "<em>Pat's settings</em> there opens Pat's settings page again.",
    "The browser may ask whether Pat's page (127.0.0.1) may show notifications: <em>Allow</em> or <em>Block</em>, mail works either way.",
    "Winlink mail sent to a regular email address may land in that mailbox's spam folder.",
    'Pat keeps its settings, mail and password in its own folder, %LOCALAPPDATA%\\Ortoo-Pat,',
    "<em>Stop Ortoo</em>, an update and Station Setup's <em>Change...</em> end Pat too; while Pat is connected or dialing, they ask first: <em>Wait</em> or <em>Stop anyway</em> (<em>Install anyway</em>, <em>Change anyway</em>).",
    '<em>Winlink (Pat)...</em> in Settings shows the pat.exe in use and lets you choose another; while Pat runs, the new one is used at Pat\'s next start, after <span data-app-name>Ortoo</span> stops.']) {
    check(dd.includes(w), `Help, Winlink (Pat): "${w}"`);
  }
  const sd = (html.match(/<dt>Settings<\/dt><dd>(.*?)<\/dd>/) || [])[1] || '';
  check(sd.includes('<em>Winlink (Pat)...</em>: which pat.exe the Winlink button uses (see Winlink (Pat)).'), 'Help, Settings: names Winlink (Pat)...');
  check(/never reads them/.test(dd) && /backups and uninstall leave them alone/.test(dd) && /a Pat you may already have/.test(dd), 'Help: never read; backups and uninstall leave them alone; apart from your own Pat');
  const g = readText(GUIDE);
  check(/^  12\. If something goes wrong\n  13\. Winlink \(Pat\), internet only\n/m.test(g), 'Full Guide contents: 13. Winlink (Pat), internet only');
  check(/^  Winlink \(Pat\):  %LOCALAPPDATA%\\Ortoo-Pat \(only if you use Winlink\)$/m.test(g), 'Full Guide, Where things are: Winlink (Pat)');
  const s13 = flat(section(g, 13));
  for (const w of ['The Winlink button in Ortoo\'s toolbar opens Pat, a free Winlink email program, in a new browser tab.',
    'Pat is a separate program, not part of Ortoo; Ortoo can download it for you.',
    '2. Click "Get Pat for me". Ortoo downloads Pat 1.1.0 for Windows from Pat\'s Releases page on GitHub and sets it up in Pat\'s folder. The box shows how far it is; Cancel stops it.',
    'If you already have Pat, click "I already have it: Browse..." instead and choose its pat.exe.',
    '3. The box says "Pat needs your grid square and your Winlink password. Enter them on the next page and click Save Changes." Click "Open Winlink (Pat)". Pat\'s settings page opens in a new tab.',
    'Until you have saved once, Winlink shows the box again and opens Pat\'s settings page. Later, Settings > Winlink (Pat)... > "Pat\'s settings" opens it.',
    'If the download fails, the box says why (no internet connection, or not the expected file). Nothing is kept. Try again, or download Pat by hand from Pat\'s Releases page (the link in the box; the file ending in windows_i386.zip), unzip it and use Browse.',
    '4. Your call sign is there already (Ortoo fills it in, without the -SSID). Enter your grid square (Maidenhead locator) and your Winlink password. Click Save Changes.',
    'Sending mail:',
    '1. In Pat\'s page, click Compose. Fill in To, Subject and the message.',
    '2. Click Post. The message goes to Pat\'s Outbox.',
    '3. Click Action > Connect. Under "(select alias)", choose telnet, then click Connect. Pat sends what is in the Outbox and fetches new mail.',
    'If Windows security blocks pat.exe (it can take a new program for a threat by mistake), the box says so. The rest of Ortoo works. To see what it did, look in Windows Security > Protection history.',
    'The browser may ask whether Pat\'s page (127.0.0.1) may show notifications. Click Allow or Block: mail works either way.',
    'Winlink mail sent to a regular email address may land in that mailbox\'s spam folder: look there if it does not arrive.',
    'Get Pat for me puts Pat itself there too, in pat-1.1.0, with Pat\'s licence.',
    'Pat reaches Winlink over the internet, and Ortoo keeps the radio and the modem.',
    'Ortoo accepts only a file named pat.exe that answers as Pat.',
    '(Ortoo fills it in, without the -SSID)',
    '"Winlink (Pat) opened on 127.0.0.1:[port], internet only. Ortoo keeps the modem."',
    "Pat's folder: %LOCALAPPDATA%\\Ortoo-Pat. Pat keeps its settings, mail and password there. Ortoo never reads them, and Ortoo's backups and uninstall leave this folder alone.",
    'It is separate from any Pat you already use',
    'Pat talks to Winlink itself',
    "Stop Ortoo, updates and Station Setup's Change... end Pat too. While Pat is connected (or dialing), they ask first: Wait, or Stop anyway (Install anyway, Change anyway).",
    'Stop Ortoo and Station Setup from the Start menu do not ask: Pat stops with Ortoo, and Ortoo does not close its connection first.',
    'To use another pat.exe (a newer Pat, say): Settings > Winlink (Pat)... shows the one in use. Click "Browse for pat.exe..." and choose the new one. If Pat is running, it keeps running from the old one; the new one is used at Pat\'s next start, after Ortoo stops.']) {
    check(s13.includes(w), `Full Guide, 13: "${w}"`);
  }
  check(!/127\.0\.0\.1:1\b/.test(s13), 'Full Guide, 13: not the internal VARA FM address');
  check(!/Choose telnet \(over the internet\)/.test(s13) && !dd.includes('<em>Connect</em>, telnet.'), 'Help and 13: not the old "Action > Connect, telnet" alone');
  check(!/exclusion|turn(?:ing)? off|disable|allow (?:it|pat\.exe) (?:in|through)/i.test(dd) && !/exclusion|turn(?:ing)? off|disable|allow (?:it|pat\.exe) (?:in|through)/i.test(s13), 'Help and 13: never advise turning off Windows security or an exclusion');
  const s11 = flat(section(g, 11));
  const u = "Winlink (Pat)'s folder (%LOCALAPPDATA%\\Ortoo-Pat: Pat's settings, mail and password) is never deleted either; the uninstaller's question about your data folder names it. Delete it by hand if you want it gone.";
  check(s11.includes(u), `Full Guide, 11: "${u}"`);
  const readme = flat(readText(path.join(REPO, 'README.md')));
  const r = (readme.match(/## Winlink \(Pat\) (.*?)(?: ## |$)/) || ['', ''])[1];
  for (const w of ['https://github.com/la5nta/pat', 'over the internet only', 'Pat is not included', 'Full Guide, section 13']) check(r.includes(w), `README.md, ## Winlink (Pat): "${w}"`);
});

scenario('own-window-docs', '(p018 step 1) Ortoo in its own window: Quick Start 3 and 6, the Full Guide 6, Help (Settings): the window, Open Ortoo in, the closing sentence, the still running box', () => {
  const CLOSING = 'Closing this window does not stop Ortoo: the station stays on the air. Use Stop Ortoo.';
  const q = flat(readText(QS));
  const qs3 = (q.match(/3\. START(.*?)4\. SET THE RECEIVE LEVEL/) || ['', ''])[1];
  for (const w of ['Ortoo opens in its own window.', 'no second window opens.', 'To use your browser instead: Settings > Chat Setup..., Open Ortoo in: my browser.', CLOSING]) {
    check(qs3.includes(w), `Quick Start, 3: "${w}"`);
  }
  check(!/Ortoo opens in your browser\./.test(qs3), 'Quick Start, 3: not the old "Ortoo opens in your browser."');
  const qs6 = (q.match(/6\. STOP(.*?)GOOD TO KNOW/) || ['', ''])[1];
  const q6 = "Closed Ortoo's window? After a few seconds a box asks: Open Ortoo, Stop Ortoo or Leave it running.";
  check(qs6.includes(q6), `Quick Start, 6: "${q6}"`);
  const s6 = flat(section(readText(GUIDE), 6));
  for (const w of ['3. Ortoo opens in its own window (Microsoft Edge, without tabs or an address bar).',
    'If Ortoo\'s page is already open, Start does not open another one.',
    'To use your browser instead: Settings > Chat Setup..., "Open Ortoo in: my browser". It is used the next time Start opens Ortoo. Without Edge, Ortoo opens in your browser.',
    CLOSING,
    'If you close Ortoo\'s window while Ortoo keeps running, after about 5 seconds a box says "Ortoo is still running, and your station is still on the air."',
    'Click Open Ortoo (the window opens again), Stop Ortoo (it stops, with the same questions as the Stop Ortoo button) or Leave it running.',
    'Tick "Don\'t show this again" to stop the box; turn it back on in Settings > Chat Setup..., "When the last Ortoo window closes, ask what to do".',
    'No box when you reload the page, while Ortoo stops or updates, while Station Setup restarts it, when Windows shuts down, or with "Open Ortoo in: my browser".',
    'If you do not answer, Ortoo keeps running. The box closes by itself when Ortoo\'s window opens again.']) {
    check(s6.includes(w), `Full Guide, 6: "${w}"`);
  }
  check(!/Your browser opens Ortoo\./.test(s6), 'Full Guide, 6: not the old "Your browser opens Ortoo."');
  const html = flat(readText(path.join(REPO, 'public', 'index.html')));
  const dd = (html.match(/<dt>Settings<\/dt><dd>(.*?)<\/dd>/) || [])[1] || '';
  for (const w of ['whether <span data-app-name>Ortoo</span> opens in its own window or in your browser (<em>Open Ortoo in</em>, used the next time Start opens it)',
    'Closing <span data-app-name>Ortoo</span>\'s own window does not stop it: the station stays on the air.',
    'After about 5 seconds a box asks: <em>Open Ortoo</em>, <em>Stop Ortoo</em> (the same questions as the <em>Stop Ortoo</em> button) or <em>Leave it running</em>.',
    '<em>Don\'t show this again</em> turns it off; <em>Chat Setup</em> turns it back on (<em>When the last Ortoo window closes, ask what to do</em>).']) {
    check(dd.includes(w), `Help, Settings: "${w}"`);
  }
});

// (p019 B) "On Frequency" in the top bar: Help (On frequency) and the Full Guide (6) say what it does.
scenario('onfreq-docs', '(p019 B) On Frequency in the top bar, or the × in the panel\'s header, shows or hides On frequency: Help and the Full Guide (6)', () => {
  const html = flat(readText(path.join(REPO, 'public', 'index.html')));
  const dd = (html.match(/<dt>On frequency<\/dt><dd>(.*?)<\/dd>/) || [])[1] || '';
  const h = '<em>On Frequency</em> in the top bar, or the × in its header, shows or hides it; Ortoo remembers. While it is hidden, the messages get its room and Ortoo still notes the stations it hears.';
  check(dd.includes(h), `Help, On frequency: "${h}"`);
  const s6 = flat(section(readText(GUIDE), 6));
  const g = 'On Frequency in the top bar, or the x in its header, shows or hides it; Ortoo remembers. While it is hidden, the messages get its room and Ortoo still notes the stations it hears.';
  const at = s6.indexOf(g);
  check(at > s6.indexOf('Connect is greyed while you are linked or calling.') && at < s6.indexOf('The Comms Monitor, under the messages'), `Full Guide, 6, after the On frequency paragraph: "${g}"`);
});

// (p019 A) Ortoo's own window closes by itself after its own Stop: Help (Settings) and the Full Guide (6).
scenario('close-docs', '(p019 A) after Stop Ortoo in Ortoo\'s own window: "Ortoo stopped." and the window closes by itself; a browser tab stays: Help (Settings), the Full Guide (6)', () => {
  const html = flat(readText(path.join(REPO, 'public', 'index.html')));
  const dd = (html.match(/<dt>Settings<\/dt><dd>(.*?)<\/dd>/) || [])[1] || '';
  const h = 'In <span data-app-name>Ortoo</span>\'s own window, once <span data-app-name>Ortoo</span> has stopped, the window says <em><span data-app-name>Ortoo</span> stopped.</em> and closes by itself; a browser tab stays open.'; // (review) the name as the page shows it
  const at = dd.indexOf(h);
  check(at > dd.indexOf('one run by hand stops with Ctrl+C in its window.'), `Help, Settings, after the Stop Ortoo sentences: "${h}"`);
  const s6 = flat(section(readText(GUIDE), 6));
  const g = 'In Ortoo\'s own window, once Ortoo has stopped, it says "Ortoo stopped." and the window closes by itself; a browser tab stays open.';
  const gi = s6.indexOf(g);
  check(gi > s6.indexOf('The page then says "Ortoo is stopping... You can close this tab."; in Ortoo\'s own window just "Ortoo is stopping...", as it closes by itself.') && gi < s6.indexOf('If all went well there is no box.'), `Full Guide, 6, after "The page then says ...": "${g}"`);
  check(s6.includes("4. Ortoo's window (or browser tab) stays open. Close it."), 'Full Guide, 6: Stop from the Start menu still says the window stays open');
});

console.log('');
for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name.padEnd(12)} ${r.title}`);
// (Modem off V1) The Full Guide's "Free the radio for another program (VARA FM)" in section 6, Stop's
// box in the page, Stop's summary and the still box while off; the Quick Start's 6. STOP; Help's Modem
// off entry and its Settings sentence. The texts read from where Ortoo has them (app.js, common.ps1).
scenario('modem-off', '(Modem off V1) Free the radio for another program: the Full Guide (6), the Quick Start (6. STOP), Help (Modem off; Settings): Modem off only, the bar, Turn modem on, the restart rule, Stop\'s box and summary, the still box', () => {
  const app = readText(path.join(REPO, 'public', 'app.js'));
  const bar = (app.match(/const MODEM_OFF_BAR = '([^']+)';/) || [])[1] || '?';
  const common = readText(path.join(REPO, 'bin', 'ortoo-common.ps1'));
  const still = (common.match(/if \(\$ModemOff\) \{ '([^']+)' \}/) || [])[1] || '?';
  const g6 = section(readText(GUIDE), 6);
  const s6 = flat(g6);
  check(/^Free the radio for another program \(VARA FM\):$/m.test(g6), 'Full Guide, 6: the heading "Free the radio for another program (VARA FM):"');
  const want6 = [
    '1. Click Stop Ortoo (the top bar, or Settings > Stop Ortoo...), then Modem off only.',
    'The modem stops and releases PTT, as Stop does. Ortoo stays open.',
    `An amber bar at the top says "${bar}"`,
    'Connect becomes Turn modem on.',
    'CQ, Broadcast, Send File, Audio Level Check and the Ping, Connect and Send file buttons in On frequency are greyed ("Modem off").',
    'Forms, Winlink and Deliveries still work; queued deliveries wait.',
    'close the other program, then click Turn modem on.',
    'If VARA FM is still running, Ortoo asks first: Turn on anyway or Cancel.',
    'The modem stays off while Ortoo runs, also when an update or Station Setup restarts Ortoo.',
    'Start Ortoo while Ortoo runs only opens its window.',
    'After Stop Ortoo, a crash or a PC restart, Start Ortoo starts the modem again.',
    'If its Ctrl+C cannot be sent, the modem keeps running: press Ctrl+C in the modem window.',
    `the box says "${still}"`,
    'Stop Ortoo while the modem is off says "Ortoo stopped. The modem was off."',
    'Or the Stop Ortoo button at the right end of the top bar: the same. A box asks "What do you want to stop?": Stop Ortoo, Modem off only (see below) or Cancel. The page then says',
  ];
  for (const w of want6) check(s6.includes(w), `Full Guide, 6: "${w}"`);
  check(!s6.includes('From Ortoo\'s page: Settings > Stop Ortoo... Ortoo asks first.'), 'Full Guide, 6: no old "Ortoo asks first."');
  const q = flat(readText(QS));
  const q6 = q.slice(q.indexOf('6. STOP'), q.indexOf('GOOD TO KNOW'));
  const wq = '- Another program (VARA FM) needs the radio? Stop Ortoo > Modem off only. Ortoo stays open; Turn modem on brings the modem back.';
  check(q6.includes(wq), `Quick Start, 6. STOP: "${wq}"`);
  const html = flat(readText(path.join(REPO, 'public', 'index.html')));
  const dd = (html.match(/<dt>Modem off<\/dt><dd>(.*?)<\/dd>/) || [])[1] || '';
  const wantH = [
    '<em>Stop Ortoo</em> &rarr; <em>Modem off only</em>',
    `<em>${bar}</em>`,
    '<em>Connect</em> becomes <em>Turn modem on</em>',
    'greyed (<em>Modem off</em>)',
    'queued deliveries wait',
    'After <em>Stop Ortoo</em>, a crash or a PC restart, <em>Start Ortoo</em> starts the modem again.',
    // (review) as the Full Guide: the case Stop never ends by force.
    'If its Ctrl+C cannot be sent, it keeps running: press Ctrl+C in the modem window.',
  ];
  for (const w of wantH) check(dd.includes(w), `Help, Modem off: "${w}"`);
  const set = (html.match(/<dt>Settings<\/dt><dd>(.*?)<\/dd>/) || [])[1] || '';
  const ws = '<em>Stop Ortoo...</em>: a box asks <em>What do you want to stop?</em>: <em>Stop Ortoo</em> stops <span data-app-name>Ortoo</span> and the modem, as <em>Stop Ortoo</em> in the Start menu does; <em>Modem off only</em> frees the radio for another program (see Modem off).';
  check(set.includes(ws), `Help, Settings: "${ws}"`);
  const g = readText(GUIDE).split('\n').concat(readText(QS).split('\n'));
  check(g.every((l) => l.length <= 79 || /^ {5}/.test(l)), `both guides: no line over 79 columns (${JSON.stringify(g.filter((l) => l.length > 79 && !/^ {5}/.test(l)))})`);
});

scenario('rxlevel', '(recording level) the Full Guide (5, 6), the Quick Start (4.), Help (Recording level; Settings): the questions as server.js words them, Stop\'s checkbox, the note, what is learned when', () => {
  const srv = readText(path.join(REPO, 'server.js'));
  const app = readText(path.join(REPO, 'public', 'app.js'));
  // server.js rxAsk's two questions and app.js's two texts, with the guides' numbers and device.
  const fill = (t, level, target) => t.replace(/\$\{APP_NAME\}|\$\{appName\}/g, 'Ortoo').replace(/\$\{q\.level\}/g, level).replace(/\$\{q\.target\}/g, target)
    .replace(/\$\{v\.other\}/g, '1').replace(/\$\{q\.other\}|\$\{v\.otherName\}/g, 'VARA FM').replace(/\$\{q\.device\}/g, 'Microphone (USB Audio Device)').replace(/\$\{r\.noted\}/g, '58');
  const onT = fill((srv.match(/text = `(The recording level is \$\{q\.level\}\. Set it back to \$\{q\.target\} for \$\{APP_NAME\}\?)`;/) || [])[1] || '?', '1', '65');
  const offT = fill((srv.match(/text = `(\$\{APP_NAME\} noted the recording level of \$\{q\.device\}: \$\{q\.level\}\. Set it to \$\{q\.target\} for \$\{q\.other\} \(its level last time\)\?)`;/) || [])[1] || '?', '65', '1');
  const stopT = fill((app.match(/\$\('stop-rx-text'\)\.textContent = `([^`]+)`;/) || [])[1] || '?');
  const noteT = fill((app.match(/toast\(`(Recording level \$\{r\.noted\} noted for \$\{appName\}\.)`\)/) || [])[1] || '?');
  check(onT === 'The recording level is 1. Set it back to 65 for Ortoo?' && offT === 'Ortoo noted the recording level of Microphone (USB Audio Device): 65. Set it to 1 for VARA FM (its level last time)?', `server.js's questions found: "${onT}" / "${offT}"`);
  check(stopT === 'Also set the recording level to 1 for VARA FM' && noteT === 'Recording level 58 noted for Ortoo.', `app.js's texts found: "${stopT}" / "${noteT}"`);
  const g = readText(GUIDE);
  const s6 = flat(section(g, 6));
  check(/^The recording level \(VARA FM on the same radio interface\):$/m.test(section(g, 6)), 'Full Guide, 6: the heading "The recording level (VARA FM on the same radio interface):"');
  for (const w of [
    'Ortoo notes its own level at Modem off only, at Stop Ortoo from its window, and when you close the Audio Level Check.',
    'a level that is not Ortoo\'s is noted as the other program\'s. Not if Windows sees another device meanwhile (the radio interface moved to another USB port',
    `Then it asks: "${onT}" Set to 65, or Keep 1. A muted device: it offers to unmute it as well.`,
    `After Modem off only it asks: "${offT}" It says "the other program" until it has seen VARA FM running while the modem was off (or still running when it took the radio back).`,
    `The Stop Ortoo box has "${stopT}" under Stop Ortoo.`,
    '"Do this every time without asking" (with Set)',
    'Settings > Chat Setup..., Recording level: what was noted, Forget,',
    'The other program\'s level is never noted as Ortoo\'s at Modem off or Stop (for example after Keep); only a change made while the Audio Level Check is open does that.',
    'Only the recording device in Station Setup is changed: never another microphone, never a speaker; Microphone Boost and AGC are left alone.',
    'Stop Ortoo from the Start menu, a crash or a PC restart note nothing: Ortoo then asks at the next Start, but learns nothing from it.',
  ]) check(s6.includes(w), `Full Guide, 6: "${w}"`);
  check(flat(section(g, 5)).includes(`Ortoo notes the level you set here when you close the Audio Level Check ("${noteT}")`), 'Full Guide, 5: the tip with the note');
  const q = flat(readText(QS));
  check(q.includes('VARA FM on the same interface: Ortoo notes this level and offers to switch between it and VARA FM\'s (Full Guide, section 6).'), 'Quick Start, 4.: the line');
  const html = flat(readText(path.join(REPO, 'public', 'index.html')));
  const dd = (html.match(/<dt>Recording level<\/dt><dd>(.*?)<\/dd>/) || [])[1] || '';
  for (const w of [`<em>${onT}</em>`, '<em>Set it to 1 for VARA FM (its level last time)?</em>', `<em>${stopT}</em>`, '<em>Do this every time without asking</em>',
    'only a change you make while the Audio Level Check is open does that', 'never another microphone, never a speaker', 'Microphone Boost and AGC are left alone']) {
    check(dd.includes(w), `Help, Recording level: "${w}"`);
  }
  check(/and the recording level \(see Recording level\)\./.test(html), 'Help, Settings: Chat Setup has the recording level');
});

scenario('links', '(LINK lines) calls between other stations in the Comms Monitor: the Full Guide (6) and Help: kind CALL, the Calls choice, only what your station heard, the N3LO-8 example, unknown stations, own calls not listed, not in the messages or the log file', () => {
  const g = flat(section(readText(GUIDE), 6));
  const wantG = ['kind CALL', 'Calls', 'only what your station heard', 'N3LO-7 calling N3LO-1 via N3LO-8', 'call heard 3 times', 'no repeat by N3LO-8 heard here',
    'repeated by', 'answered', 'linked', 'traffic', 'disconnected', 'no longer heard', 'session 4A (stations unknown)', 'Calls with your own call sign are not listed',
    'not in the messages or the saved log file', 'Calls between other stations are listed too (this needs a VardeFM that reports them)'];
  for (const w of wantG) check(g.includes(w), `the Full Guide (6): "${w}"`);
  check(!g.includes('Link traffic is not listed.'), 'the Full Guide no longer says "Link traffic is not listed."');
  const html = readText(path.join(REPO, 'public', 'index.html'));
  const dd = flat((html.match(/<dt>Comms Monitor<\/dt><dd>(.*?)<\/dd>/s) || [])[1] || '');
  const wantH = ['<em>CALL</em>', '<em>Calls</em>', 'only what your station heard', 'N3LO-7 calling N3LO-1 via N3LO-8 · call heard 3 times · no repeat by N3LO-8 heard here',
    'session 4A (stations unknown)', 'Calls with your own call sign are not listed', 'not in the messages or the saved log file', 'Calls between other stations are listed too (this needs a VardeFM that reports them)'];
  for (const w of wantH) check(dd.includes(w), `Help, Comms Monitor: "${w}"`);
  check(!dd.includes('Link traffic is not listed.'), 'Help no longer says "Link traffic is not listed."');
});

const passed = results.filter((r) => r.ok).length;
const all = results.length && passed === results.length;
console.log(`\n${passed} passed, ${results.length - passed} failed (of ${results.length})${all ? ' - ALL PASS' : ''}`);
process.exit(all ? 0 : 1);
