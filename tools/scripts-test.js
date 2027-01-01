// scripts-test.js — the installed app's scripts in bin\ (release step 2b):
// ortoo-stop.ps1, ortoo-start.ps1 with run-modem.ps1 / run-ortoo.ps1, and the
// parts of ortoo-common.ps1 they use.
//
//   node tools/scripts-test.js [workdir] [--only name,name]
//
// Everything is scratch: each scenario has its own data folder (ORTOO_SETTINGS
// points into the workdir), its own ports (HTTP 3541, modem 8341 / 8342, KISS
// 8143, a fake rigctld on 4541), and Stop only acts on what that folder's
// run.json / port.txt / station.json name. %LOCALAPPDATA%\Ortoo and any Ortoo or
// modem already running are never touched; if one of the scratch ports is in use,
// the test stops and says so.
//
// The test starts the consoles itself as ortoo-start.ps1 will: Start-Process
// conhost.exe, minimized, running a PowerShell that runs the program (so the
// console holds the wrapper and the program, as the stick bundle's start scripts
// do today), with the inherited "ignore Ctrl+C" flag cleared first; and it
// writes run.json as Start will: {"ortoo"|"modem": {pid, started, exe}}, started
// = the process's StartTime in UTC, round-trip format ("o").
//
// modem-retry   the test station's modem start (startModem: bin\run-modem.ps1, as Start runs it, with
//               the VB-Cable devices; its output kept in <data>\logs\modem-*.txt): a stand-in modem
//               (a .cmd running node) whose first start fails comes up on the second, and the run
//               says "modem start retried once" with the first start's output; one that always fails
//               is reported not up, both starts' output quoted. Nothing left running.
// stop          the real modem (C:\apps\vardeFM\target\dist\vardefm.exe, or
//               ORTOO_VARDEFM), started through bin\run-modem.ps1 on the VB-Cable devices
//               (startModem: SKIPPED without VB-Cable), keyed through --ptt rigctld to a fake rigctld
//               that logs every line, and Ortoo connected to it. Stop -Quiet:
//               Ortoo first ("shutdown (SIGINT)" in its debug log, gone before the
//               modem's Ctrl+C), then the modem (exit code 0, and a "T 0" after
//               Stop began as rigctld's last line: PTT released by vardefm itself),
//               nothing killed, exit 0, run.json and port.txt gone, consoles gone.
// stop-hung     a stand-in modem that ignores Ctrl+C (it notes when one arrives):
//               killed 5 s after the Ctrl+C, not before; exit 1; the stuck-PTT
//               warning.
// stop-timing   stand-ins that end 0 ms / 700 ms after their Ctrl+C: the report says
//               "after N ms" (N as measured) and "(Ctrl+C at HH:mm:ss.fffZ)", the UTC time
//               the Ctrl+C arrived, so it can be matched against ortoo-debug.log / the modem log.
//               (stop-timing-nosend: no Ctrl+C sent = no "Ctrl+C at" time.)
// stop-stale   run.json names a live process whose start time differs (its pid
//               was reused) and a pid that is gone: neither is touched, exit 0,
//               run.json removed.
// stop-nothing  an empty data folder: exit 0, "not running".
// stop-unreadable (0.1.9 part 2) an unreadable run.json, nothing found: exit 1, "Stop cannot tell
//               whether the modem still runs: press Ctrl+C in the modem window"; run.json left as
//               it is (a second Stop warns again).
// (stop, stop-hung, stop-nothing, stop-noconsole also: Stop's one-line "SUMMARY: ..." (orange 3),
//               <data>\stop.log (a dated block: the summary and the detail lines; its last 200
//               lines kept) and, through -ShowText, the box: the summary alone on exit 0; on 1 / 2
//               the summary, the detail lines and "Details: <data>\stop.log".)
// stop-summary  Get-OrtooStopSummary / Get-OrtooStopBoxText directly: each case's one line.
// stop-fallback no run.json: Ortoo found by port.txt (its pid, running this
//               checkout's server.js), the modem by station.json's cmdPort (the
//               vardefm.exe listening there); both stopped by Ctrl+C, exit 0.
// (stop-fallback-strict, stop-32bit, stop-hung-ortoo, stop-noconsole,
// stop-installed, stop-bundle: see each scenario's title.)
// rxlevel-real  (recording level, 0.1.9) the one check on a real sound device: bin\ortoo-rxlevel.ps1
//               on VB-Cable's CABLE Output only: read, -Set, read back, put back exactly (scalar,
//               mute); CABLE Input (playback) is not found
// stop-page     (0.1.3 item 8) Settings > Stop Ortoo... in Ortoo's page: POST /api/stop (the page's
//               Origin, JSON) to the real station (run.json as Start writes it): 202; the server's
//               real launcher runs the real ortoo-stop.ps1 -BoxUnlessClean outside it: Ortoo
//               ("shutdown (SIGINT)") then the modem by Ctrl+C, PTT released ("T 0" last), stop.log
//               "exit 0", both gone. (A Stop that did not go cleanly would show its box: any such
//               PowerShell left is ended at the end of the scenario.)
// stop-boxunlessclean  -BoxUnlessClean (with -Quiet -ShowText): exit 0 prints no "BOX:" line; a
//               modem that ignores Ctrl+C (exit 1) prints the box as without it.
//
// Start (ortoo-start.ps1 -NoBrowser -Answer yes|no: no dialogs, questions
// answered by -Answer): the real modem on VB-Cable (the scenarios are SKIPPED
// without it), PTT through the fake rigctld, scratch ports in station.json.
// start            both started, each in its own minimized conhost console (titled
//                  "Ortoo - <call>" / "Ortoo modem - <call>"), run.json right,
//                  port.txt, Ortoo linked to the modem, the modem's command line
//                  from station.json (no --tx-gain without txGain).
// start-again      a second Start starts nothing; the same pids; the URL.
// page-wait        Wait-OrtooPage: "no-answer" apart from no page; the wait about its Seconds.
// start-page-box   (orange3 J) a page connected: two Starts without -Answer, 1.5 s apart (their real boxes
//                  show on the desktop; ORTOO_START_BOX_SECONDS=4 for the test): the first's box closes by
//                  itself ("(the box closed by itself after 4 s)"), the second shows none ("(another
//                  Start's box is open: no second box)"); the box's own time is 15 s.
// start-page       (orange 2) a new tab only if no page holds /api/events: GET /api/pages counts
//                  them (connect, disconnect); no page: Start waits 6 s for an old tab to reconnect,
//                  then "would open" the browser (-NoBrowser); a page connected (before, or 2 s after
//                  Start began): "A page is already open: no new tab." and the box text "Ortoo is
//                  running. Its page is already open in your browser."; one that connects 8 s after:
//                  too late, the browser would open.
//                  -NoPageBox (orange2 7+12: Setup's "Start Ortoo now?", the installer's finish page):
//                  a page connected: no new tab and no box ("(-NoPageBox: no box)").
// start-half-modem / start-half-ortoo   one console gone: only that one started.
// port-busy        Ortoo's port held: Start reports the next one (from port.txt).
// refuse-other     a modem not in run.json on the station's command port, any program
//                  on its kissPort, or an Ortoo started another way on the data folder:
//                  refused, nothing started, the other left running. A held modem port
//                  (Ten 3): the box names the port, "which the modem needs", the program
//                  and its file, "Close that program, then start Ortoo again." (no pid,
//                  no Ctrl+C, no cmdPort / kissPort / station.json); the output keeps them.
// device-missing   station.json names a device that is not listed: refused. (0.1.9 part 3) The
//                  box: "Open Station Setup" (opens Ortoo Station Setup at once) and "Cancel".
// device-renumbered  only Windows' "N- " prefix changed: -Answer no = refused,
//                  station.json untouched; -Answer yes = the new name saved (every
//                  other byte kept), the modem started with it.
// quickedit-off    both consoles' input mode has QuickEdit off (and extended flags
//                  on) while the programs run.
// modem-log        the modem's output in <data>\logs\modem-<yyyyMMdd-HHmmss>.txt
//                  (each line starting with the UTC time, "HH:mm:ss.fffZ ")
//                  AND in its window; modem-*.txt older than 30 days deleted, others
//                  kept; neither output ever makes the modem wait: during a selection
//                  in its window (Edit > Mark: conhost holds every write to the window
//                  until it ends) the modem still keys PTT for a KISS frame and the
//                  file still grows; afterwards the window shows those lines;
//                  after Stop the file ends with "Stopped; PTT released.".
// start-stop       Start (run with the "ignore Ctrl+C" flag set, which it must clear for
//                  its consoles), then Stop: exit 0, both by Ctrl+C, "T 0" after Stop,
//                  run.json / port.txt gone, both consoles gone.
// start-twice      two Starts at once: one modem, one Ortoo, both Starts exit 0; only one decides about
//                  the tab ("No page is open ... opening the browser" or "A page is already open"), the
//                  other says "Another Start is opening the page: no new tab." and no box (p014 f: a
//                  double click opened two tabs). Both run with ORTOO_START_PAGE_LOCK_TEST=1: as Starts that
//                  would open the browser (the test's own Starts pass -NoBrowser).
// start-hidden-page (p014 f review) a hidden -NoBrowser Start (Station Setup without Save, the updater,
//                  the installer) in its page wait, and then the operator's Start: the operator's still
//                  decides about the tab ("No page is open ... opening the browser"), it does not skip.
// open-window      (p018 step 1) no "Open Ortoo in" setting, Edge found (ORTOO_TEST_EDGE, a stand-in
//                  path; ORTOO_TEST_OPEN_LOG: Start writes what it would open, nothing opens): Ortoo
//                  opens in its own window: msedge --app=http://localhost:<port>/?window=app, the
//                  normal profile (no --user-data-dir). A page open: nothing opened. -NoBrowser:
//                  nothing opened.
// open-noedge      (p018 step 1) own window, but no Edge: the default browser, and Start says why.
// open-browser     (p018 step 1) settings.json "openIn": "browser": the default browser, as before.
// still-helper     (p018 step 1) bin\ortoo-still-running.ps1, the box Ortoo shows when its last page
//                  closes, with -Answer (tests: no window): "answer=<a> dontshow=<0|1>"; Open Ortoo
//                  opens it as Start does (Edge --app); a wrong answer for the box: exit 2; Windows
//                  shutting down (ORTOO_TEST_SHUTTING_DOWN=1): "answer=shutdown", nothing opened;
//                  Ortoo (-ParentPid) gone: "answer=close" at once, no window. (Modem off V1)
//                  The ask box's words (ORTOO_TEST_TEXT_ONLY=1): "...your station is still on the
//                  air.", with -ModemOff "...The modem is off: your station is not on the air."
// refuse-bundle    the USB-stick bundle's Ortoo running: refused, left alone.
// start-timeout    -Timeout 0 (Start gives up on the console at once): no program left
//                  running that run.json does not name.
// bad-station      txDelay "abc": refused at once, naming it.
// start-digi       (digi) station.json "digi": true: the modem's command line has "--digi <call sign>"
//                  (settings.json's), its log "digi     : repeating for <call>", run.json's station
//                  block "digi": true, "digiCall"; then Stop: exit 0, "T 0".
// start-digi-refused  "digi": true with no call sign (N0CALL), or one the modem does not take for a
//                  digipeater (-20): refused at once, naming why; "digi": "yes": refused, naming digi;
//                  nothing started.
// digi-args        (digi) Test-OrtooDigiCall (host.rs valid_call: no SSID, or -1..-15 without a leading
//                  0), Get-OrtooModemArgs (--digi <call> after --kiss-port / --tx-gain, before extraArgs;
//                  none when extraArgs has its own --digi; the call never from station.json),
//                  Read-OrtooStation's digi check, Get-OrtooRunStation's digi / digiCall.
// start-32bit      Start and Stop from the 32-bit Windows PowerShell.
// modem-close      the modem's window closed (X): T 0, "Stopped; PTT released." logged.
// renamed-logic    Find-OrtooRenamedDevice and Read-OrtooStation's checks, directly.
// Audio: only VB-Cable (or ORTOO_TEST_AUDIO_IN / _OUT) is ever opened for the modem, and
// device-renumbered never picks a possible radio interface (USB Audio, CODEC, AIOC, ...).
//
// Station Setup (ortoo-setup.ps1; its dialog is checked by hand): ortoo-common.ps1's functions
// called directly, and Setup's -Check. setup-cancel-*: the dialog ended once shown, as Cancel or
// the window's X (ORTOO_SETUP_TEST_CLOSE), after Change...'s -StopFirst or with nothing running.
// setup-devices    "vardefm devices" outputs as recorded (this PC's triple "VX2257 ..." duplicate,
//                  "none found", CM108 lines with paths, "cannot list HID devices"): the lists
//                  (each name once, order kept) and the PTT choices (rts / dtr per serial port,
//                  plain cm108 or cm108@<path> per device, vox); a choice's text back to its value;
//                  a PTT refusal's examples from the PC's own devices ("e.g. rts:COM1, ...").
// setup-vox-hint   Get-OrtooPttHint: the vox hint at most once per dialog (vox -> rts -> vox ...).
// setup-port-names (orange 6) Windows' own COM port names: Win32_PnPEntity lines as recorded (a
//                  fixture: "<Name (COMn)>|<PNPDeviceID>") to COMn -> name, Bluetooth (the name, or
//                  BTHENUM); the PTT choices labelled with them ("Digirig and others" beside a CP210x
//                  only, RTS; a Bluetooth port "- not a radio interface", listed last; no name: the bare
//                  "RTS on COMn"); the values unchanged; Get-OrtooSerialNames' fallback (a query that
//                  throws or hangs past its timeout: no names, at once); this PC's query runs; the
//                  ports' text for Start ("COM5 (<name>), COM7" / "none").
// ptt-port-missing station.json's PTT port is not plugged in: Start refuses, naming it, and lists the
//                  COM ports there are now, with their Windows names; the same box as
//                  device-missing.
// start-setup-box  (0.1.9 part 3) Start run hidden as its shortcut does, a device not plugged in:
//                  the box is on screen (UI Automation), Open Station Setup / Cancel; a click on
//                  Open Station Setup opens Ortoo Station Setup (ORTOO_TEST_SETUP_LOG). Shows a box.
// setup-resolve    a partial device name to the ONE full listed name it matches (vardefm's rule:
//                  exact, any case, else a unique part); several or none: empty, with the reason.
// setup-import     the stick bundle's start-modem.ps1 settings ($AudioIn ... $KissPort), names
//                  resolved, CHANGE_ME / rts:COMx empty; what Setup opens with: station.json, else
//                  the import, else blanks; the call sign from settings.json (N0CALL = empty).
// setup-values-bt  (orange2 2) the bundle's $Ptt on a port Windows names Bluetooth is not taken (PTT
//                  empty, a note); a wired one is; no names (WMI failed): kept; Setup passes the names.
// devices-usb-serial (Go Box new7 A) "vardefm devices" lists a USB serial port as "COM3  USB 10c4:ea60
//                  <product>": Serial holds "COM3" only; the PTT choice "rts:COM3" with its Windows name and
//                  "(Digirig and others)"; Start's "COM ports now" with the Windows names.
// start-ptt-present (Go Box new7 A) Test-OrtooStationDevices, Start's device check: a PTT port listed as a
//                  USB port (any case, rts / dtr / inverted) is not missing; COM77 is; audio and cm108 as
//                  before; ortoo-start.ps1 uses it.
// setup-import-usb (Go Box new7 B) the Go Box's start-modem.ps1 with COM3 a USB port: PTT rts:COM3, no
//                  "not listed now" note; Setup's PTT box finds the one choice.
// setup-import-digi (Go Box new7 C) Setup opened from that file: Values.digi there and false; blanks (a
//                  new station, p014 a): true.
// setup-save-bt    (orange2 2) Get-OrtooPttBluetoothQuestion: "PTT: <label>. This port is not a radio
//                  interface. Save anyway?" for rts / dtr / inverted on a Bluetooth port, '' else; Save
//                  asks it (Yes/No, default No) after checking the PTT; Show-Box's default button.
// setup-digi       (digi) the "Digipeater: repeat for other stations" checkbox: Setup opens with station.json's
//                  digi (true / false kept; a station.json without "digi" off: an existing station never
//                  becomes a digipeater by itself); no station.json (a new station): on (p014 a); Get-OrtooSetupDigiProblem: a call sign the modem does not take for
//                  a digipeater refused at Save ("Change the call sign, or untick Digipeater."); with vox
//                  Get-OrtooDigiVoxQuestion asks (Yes/No, default No), none for a PTT line; Save writes
//                  "digi" (true / false); its info line names the call.
// setup-digi-note  (p015 C) Set-OrtooDigiInfoLine: the note once while ticked, rewritten in its place for
//                  another call, gone when unticked, the other lines kept; the real dialog
//                  (ORTOO_SETUP_TEST_DIGI: off, on, on, call=, off, call=, on) shows it so.
// setup-wheel      (orange2 2) Set-OrtooNoWheel on a real (off-screen) form: the wheel, sent to the control
//                  and its children as Windows does, changes nothing on a closed list or a NumericUpDown
//                  (it does without); the Up arrow still works; an open list still gets it; Setup uses it
//                  on its five boxes. (Orange: a touchpad scroll over the PTT box had picked rts:COM10.)
// setup-dropdown-width (orange2 3) the lists open as wide as their longest item (text + scrollbar), the
//                  box's width at least, the screen's at most; Fill-Devices sets it on PTT and audio.
// setup-station    station.json saved through node: the page's four values set, every other key
//                  kept (one-element extraArgs, "off", unicode); a new file complete; no BOM; a
//                  file that is not JSON is not overwritten.
// setup-settings   the call sign saved into settings.json through node: only "callsign" changes
//                  (one-element and empty arrays, null, unicode, a BOM file); bad calls refused
//                  with the file untouched; a missing file becomes {"callsign": ...}.
// setup-ports      station.json's ports against settings.json's (varaCmdPort, varaDataPort =
//                  cmdPort + 1, kissPort); set to match through node.
// setup-check      ortoo-setup.ps1 -Check: exit 0 with nothing running; exit 2 naming a vardefm.exe
//                  (any), this station's Ortoo (port.txt) or the stick bundle's Ortoo; nothing
//                  stopped. ortoo-setup.ps1 parses.
// setup-tests      Test PTT (ptt-test 2 s: T 1, T 0 about 2 s later; vox refused by vardefm) and
//                  Test tone (VB-Cable, 10 s, stopped after 2.5 s by Ctrl+C from a caller with the
//                  "ignore Ctrl+C" flag set: exit 0, T 0 last) with the fake rigctld.
// setup-tone-length Test tone's length choice: Get-OrtooToneLengths 10 / 30 / 60 (10 first, the
//                  default); Get-OrtooToneQuestion names the chosen length; ortoo-setup.ps1 has the
//                  drop-down (default 10) and uses the chosen length for the question, the log line
//                  and Start-OrtooTone (no fixed 10).
// setup-questions  ortoo-setup.ps1's Test PTT and Test tone questions ("Is the radio on a dummy load or a
//                  clear frequency?") are Yes/No boxes, Yes to go on; no OK/Cancel box is left.
// setup-tone-60    a 60 s Test tone (VB-Cable + the fake rigctld): vardefm runs with --seconds 60,
//                  Stop ends it early by Ctrl+C (within 5 s, exit 0, T 0 last).
// start-nosetup   Start with no station.json: exit 1, it offers to open Station Setup.
// setup-review     review findings: a data folder not there yet (first install) is created; a
//                  hand-set txDelay (0-5 s) kept; a station.json that is not an object not taken;
//                  bad station.json ports and a modem on another PC (varaHost) in the ports check;
//                  non-ASCII digits in a call sign refused.
// setup-ptt-stop   Test PTT stopped early from a caller with "ignore Ctrl+C" set: T 0, exit 0.
// start-badstation a station.json that is not JSON: Start does not offer Setup (it can't fix it).
//
// The installer's steps (bin\ortoo-install.ps1, release step 2c stage 1), run from a copy of bin\ in a
// folder with no Ortoo layout (as from the installer's {tmp}), never with ORTOO_SETTINGS:
// install-check    -Check -Data: exit 0 with nothing running; exit 2 naming a modem, this data folder's
//                  Ortoo or the stick bundle; nothing stopped; no -Data = refused.
// install-swap     (orange2 9) -Swap puts the staged {app}.new in place file by file (old files to
//                  .old, then removed; Inno's unins000.* stay); a file held without delete sharing:
//                  retried, then all moved back (old install and .new as before), exit 2; held with
//                  delete sharing (node): no obstacle; -Clean puts back what a broken swap left in .old
//                  and removes .new / .old; -Swap with nothing staged refused.
// install-swap-denied  (orange4 c) an old file whose delete is denied to this user (icacls /deny, and delete-
//                  child on its folder, so the folder's own rights do not allow it after all; a rename probe
//                  first says if the deny did not take): -Swap exit 2, "Reason: access-denied", {app} as before;
//                  the denies removed again.
// install-backup   -Backup: backups\app-<old version> (no node\), backups\data-<time>-before-<new>
//                  (no logs); the last 2 / last 5 kept; a locked file = exit 2, nothing half-made.
// install-migrate  -Migrate from a fake stick bundle: settings (downloadDir kept where it was; one
//                  inside the bundle folder: a "Received files and chat logs stay in ..." line in
//                  MIGRATED.txt and the output, settings.json byte for byte; outside: no line),
//                  deliveries, relay queue, debug logs copied byte for byte; the bundle's forms\
//                  NOT copied (forms ship 4: Ortoo ships them), not in MIGRATED.txt, and a data
//                  folder that has forms\ is no clash; the bundle unchanged except MIGRATED.txt; a data folder with settings.json = nothing done;
//                  a locked file or the bundle running = exit 2, nothing half-migrated.
// install-review   review findings: a failed move into an existing data folder rolled back
//                  (ORTOO_INSTALL_FAULT=move:<item>, a test-only fault); -Migrate needs -Node first;
//                  the bundle check (exit 1 before it, its programs only, not our own parents; -Check
//                  too); prune / same-version failures are warnings; a leftover debug log is no clash;
//                  MIGRATED.txt nowhere still exit 0; -Check -App sees programs run from the install.
//
// The update's launcher (bin\ortoo-update.ps1, update stage 2: Help > Check for updates..., Install;
// Ortoo copies it to <data>\updates and starts it outside its job):
// update-launcher  a stand-in Setup (a .cmd in a folder with spaces, exiting 0, 5, 7 or 2) run as
//                  /VERYSILENT /SUPPRESSMSGBOXES /NORESTART /LOG="<data>\updates\setup-<v>.log";
//                  <data>\updates\result.json { version, from, exit, at, log } (UTF-8, no BOM); then
//                  <app>\bin\ortoo-start.ps1 (a stand-in) -NoBrowser -NoPageBox -Answer no, but only
//                  if no Ortoo runs on the data folder (port.txt's pid alive and node): never a second
//                  Ortoo after a failed update (Q8); a pid gone or not node: started; Setup missing:
//                  exit -1 with the reason, Ortoo started.
//                  Review: result.json not writable or port.txt not readable: Ortoo started all the
//                  same; Setup in a [bracket] folder runs; <data>\updates\pending.json { version,
//                  from } is there while Setup runs and gone after result.json.
//                  Stage 3: Setup also gets /DATADIR="<data>" (a test build's data folder; a release
//                  ignores it); two launchers at once: Setup and Start run once.
// hand-start       tools\update\hand-start.ps1 (the by-hand update check) with -App / -Data (a stand-in
//                  install): an installed test build started with ORTOO_UPDATE_API (http://127.0.0.1:7999
//                  unless -Api), ORTOO_UPDATE_AS a=0.1.1,b=0.1.2 (unless -As), ORTOO_UPDATE_REAL_SETUP=1,
//                  ORTOO_SETTINGS <data>\settings.json, ORTOO_UPDATE_CMD cleared; a release, no
//                  version.txt, an -Api not on this PC: exit 1, Start not run.
// forms-hand-start (0.1.10 B) tools\update\forms-hand-start.ps1 (the by-hand forms update), the
//                  same way: a test build (with or without a -TestLabel) started with ORTOO_FORMS_API
//                  (http://127.0.0.1:7998 unless -Api), ORTOO_UPDATE_START_MS 5000, ORTOO_SETTINGS
//                  <data>\settings.json, ORTOO_UPDATE_API / _AS / _CMD / _REAL_SETUP cleared; a release
//                  build, no version.txt, an -Api not on this PC: exit 1, Start not run. That copy's
//                  Ortoo running (its node.exe running <app>\app\server.js): exit 1; (0.1.10) its
//                  node.exe running something else (serve-forms-fake.js, as the kit does): started.

'use strict';

const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');
const http = require('http');
const { spawn, spawnSync } = require('child_process');
// (recording level, 0.1.9) Off for every Ortoo this test starts (a missing script: none): the Ortoo
// here names a real device (VB-Cable), and nothing but the scenario rxlevel-real may touch one.
process.env.ORTOO_RXLEVEL_PS1 = path.join(os.tmpdir(), 'ortoo-no-rxlevel-script.ps1');

const REPO = path.join(__dirname, '..');
const SERVER_JS = path.join(REPO, 'server.js');
const STOP_PS1 = path.join(REPO, 'bin', 'ortoo-stop.ps1');
const VARDEFM = process.env.ORTOO_VARDEFM || path.join(REPO, '..', 'vardeFM', 'target', 'dist', 'vardefm.exe');
const args = process.argv.slice(2);
const onlyAt = args.indexOf('--only');
const only = onlyAt >= 0 ? args.splice(onlyAt, 2)[1].split(',') : null;
const workdir = args[0] || fs.mkdtempSync(path.join(os.tmpdir(), 'ortoo-scripts-test-'));
const HTTP = 3541;
const CMD = 8341;
const KISS = 8143;
const RIG = 4541;
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
const t0 = Date.now();
const out = (...p) => console.log(`[${String(((Date.now() - t0) / 1000).toFixed(1)).padStart(5)} s]`, ...p);

const results = [];
let checks;
const check = (ok, what) => { checks.push(!!ok); out(`   ${ok ? 'ok  ' : 'FAIL'} ${what}`); };
const cleanups = [];
class Skip extends Error {}
async function scenario(name, title, fn) {
  if (only && !only.includes(name)) return;
  out(`--- ${name}: ${title}`);
  checks = [];
  let skipped = null;
  try { await fn(); } catch (err) { if (err instanceof Skip) { skipped = err.message; out(`   SKIP ${skipped}`); } else check(false, `error: ${err.message}`); }
  while (cleanups.length) { try { await cleanups.pop()(); } catch { /* best effort */ } }
  results.push({ name, title, skipped, ok: !skipped && checks.length > 0 && checks.every(Boolean) });
}

const readText = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return null; } };
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (err) { return err.code === 'EPERM'; } };
async function waitFor(fn, ms) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v || Date.now() > end) return v;
    await sleep(100);
  }
}

// Runs a PowerShell script (Windows PowerShell 5.1, as on a station); env extra.
// -EncodedCommand: "-Command -" would read stdin line by line and break blocks.
function ps(script, env = {}) {
  return new Promise((resolve) => {
    const enc = Buffer.from(script, 'utf16le').toString('base64');
    const p = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', enc],
      { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let so = '';
    let se = '';
    p.stdout.on('data', (d) => { so += d; });
    p.stderr.on('data', (d) => { se += d; });
    p.on('exit', (code) => resolve({ code, out: so, err: se }));
  });
}

// A console as Start will open it: conhost.exe, minimized, running PowerShell,
// which runs the program. Returns { conhost, wrapper, pid, exe, started } of the
// program (want = its exe name).
const LAUNCH = `
$ErrorActionPreference = 'Stop'
Add-Type -Name H -Namespace OrtooTest -MemberDefinition '[DllImport("kernel32.dll")] public static extern bool SetConsoleCtrlHandler(System.IntPtr h, bool add);'
[OrtooTest.H]::SetConsoleCtrlHandler([IntPtr]::Zero, $false) | Out-Null  # children: Ctrl+C on
$c = Start-Process conhost.exe -ArgumentList $env:OT_CMD -WindowStyle Minimized -PassThru
for ($i = 0; $i -lt 150; $i++) {
  $all = @(Get-CimInstance Win32_Process -Property ProcessId, ParentProcessId, Name, ExecutablePath)
  $wrap = $all | Where-Object { $_.ParentProcessId -eq $c.Id -and $_.Name -eq 'powershell.exe' } | Select-Object -First 1
  if ($wrap) {
    $prog = $all | Where-Object { $_.ParentProcessId -eq $wrap.ProcessId -and $_.Name -eq $env:OT_WANT } | Select-Object -First 1
    if ($prog) {
      $gp = Get-Process -Id $prog.ProcessId
      [pscustomobject]@{ conhost = $c.Id; wrapper = $wrap.ProcessId; pid = $prog.ProcessId; exe = $gp.Path;
        started = $gp.StartTime.ToUniversalTime().ToString('o') } | ConvertTo-Json -Compress
      exit 0
    }
  }
  Start-Sleep -Milliseconds 100
}
$w = @(Get-CimInstance Win32_Process -Filter "ParentProcessId=$($c.Id)" | Where-Object { $_.Name -eq 'powershell.exe' } | Select-Object -First 1)
[pscustomobject]@{ conhost = $c.Id; wrapper = $(if ($w) { $w[0].ProcessId } else { $null }); pid = $null } | ConvertTo-Json -Compress
Write-Error "no $env:OT_WANT under conhost $($c.Id)"
`;
async function launchConsole(programArgs, want, env) {
  const q = (s) => `'${String(s).replace(/'/g, "''")}'`;
  const cmd = `powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "& ${programArgs.map(q).join(' ')}"`;
  const r = await ps(LAUNCH, { ...env, OT_CMD: cmd, OT_WANT: want });
  let info = null;
  try { info = JSON.parse(r.out.trim()); } catch { /* below */ }
  // Given up on: the whole console, a program its wrapper started late included (review 4).
  if (info && !info.pid) {
    if (info.wrapper) spawnSync('taskkill', ['/PID', String(info.wrapper), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    try { if (info.conhost) process.kill(info.conhost); } catch { /* gone */ }
    info = null;
  }
  if (!info) throw new Error(`console for ${want} not started: ${(r.err || r.out).trim().slice(0, 300)}`);
  cleanups.push(async () => { for (const p of [info.pid, info.wrapper, info.conhost]) { try { process.kill(p); } catch { /* gone */ } } });
  return info;
}

// The process's start time as run.json holds it (same expression as Start).
async function startedOf(pid) {
  const r = await ps(`(Get-Process -Id ${Number(pid)}).StartTime.ToUniversalTime().ToString('o')`);
  return r.out.trim();
}

// <data>\stop.log after a Stop: its last block is "=== <date time> exit <code> ===", the SUMMARY
// line, then the detail lines (each of want matched in that block).
function checkStopLog(dir, r, want) {
  const t = readText(path.join(dir, 'stop.log')) || '';
  const blocks = t.split(/^(?==== )/m);
  const b = blocks[blocks.length - 1] || '';
  const head = new RegExp(`^=== \\d{4}-\\d\\d-\\d\\d \\d\\d:\\d\\d:\\d\\d exit ${r.code} ===\\r?\\n`).test(b);
  check(head && b.includes(`SUMMARY: ${r.summary}`) && r.summary && want.every((x) => x.test(b)),
    `stop.log: a dated block with "exit ${r.code}", the summary and the detail lines (${JSON.stringify(b.slice(0, 300))})`);
}
// The box after a Stop that did not exit 0: the summary, a blank line, the detail lines (detail
// matched), a blank line, "Details: <data>\stop.log".
function checkStopBox(dir, r, detail) {
  const b = r.box;
  check(r.code !== 0 && b[0] === r.summary && b[1] === '' && b.slice(2, -2).some((l) => detail.test(l)) && b[b.length - 2] === '' &&
    b[b.length - 1] === `Details: ${path.join(dir, 'stop.log')}`, `the box (exit ${r.code}): the summary, the details, "Details: ...\\stop.log" (${JSON.stringify(b)})`);
}

// ps32: the 32-bit Windows PowerShell (what a 32-bit program such as the Inno Setup installer
// starts as "powershell.exe"); ps1: another copy of ortoo-stop.ps1 (a scratch installed layout).
const PS32 = path.join(process.env.SystemRoot || 'C:\\Windows', 'SysWOW64', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
// showText: -ShowText, the box's text printed as "BOX: " lines (r.box: those lines, prefix removed).
// r.summary: the text of the "SUMMARY: " line ('' without one).
// extra: more of Stop's switches (-BoxUnlessClean).
function runStop(dataDir, { ps32 = false, ps1 = STOP_PS1, showText = false, extra = [] } = {}) {
  return new Promise((resolve) => {
    const at = Date.now();
    const p = spawn(ps32 ? PS32 : 'powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', ps1, '-Quiet', ...(showText ? ['-ShowText'] : []), ...extra], {
      env: { ...process.env, ORTOO_SETTINGS: path.join(dataDir, 'settings.json') }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
    });
    let text = '';
    p.stdout.on('data', (d) => { text += d; });
    p.stderr.on('data', (d) => { text += d; });
    p.on('exit', (code) => {
      fs.writeFileSync(path.join(dataDir, 'stop-output.txt'), text);
      out(`   stop: exit ${code} in ${((Date.now() - at) / 1000).toFixed(1)} s`);
      text.trim().split(/\r?\n/).filter(Boolean).forEach((l) => out(`     | ${l}`));
      const lines = text.split(/\r?\n/);
      const sum = lines.find((l) => l.startsWith('SUMMARY: '));
      resolve({ code, text, at, ms: Date.now() - at, summary: sum ? sum.slice(9) : '', box: lines.filter((l) => l.startsWith('BOX:')).map((l) => l.replace(/^BOX: ?/, '')) });
    });
  });
}

// Notes the moment each pid is gone (polled every 50 ms).
function watchExits(pids) {
  const gone = {};
  const timer = setInterval(() => { for (const p of pids) if (!gone[p] && !alive(p)) gone[p] = Date.now(); }, 50);
  cleanups.push(async () => clearInterval(timer));
  return gone;
}

// Fake rigctld: logs "<ms> <line>" for each line, answers RPRT 0.
function fakeRigctld(port) {
  const lines = [];
  const srv = net.createServer((sock) => {
    lines.push({ at: Date.now(), line: '(connect)' });
    let buf = '';
    sock.on('data', (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        lines.push({ at: Date.now(), line });
        sock.write('RPRT 0\n');
      }
    });
    sock.on('close', () => lines.push({ at: Date.now(), line: '(close)' }));
    sock.on('error', () => {});
  });
  srv.listen(port, '127.0.0.1');
  cleanups.push(async () => srv.close());
  return { lines, cmds: () => lines.filter((l) => !l.line.startsWith('(')) };
}

function getJson(port, p) {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port, path: p, timeout: 2000 }, (res) => {
      let t = '';
      res.on('data', (c) => { t += c; });
      res.on('end', () => { try { resolve(JSON.parse(t)); } catch { resolve(null); } });
    });
    req.on('timeout', () => req.destroy());
    req.on('error', () => resolve(null));
  });
}

function portFreeOn(port, host) {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.once('error', () => resolve(false));
    s.listen(port, host, () => s.close(() => resolve(true)));
  });
}
// Free on 127.0.0.1 and on all addresses (a modem listening on 0.0.0.0 counts too).
const portFree = async (port) => (await portFreeOn(port, '127.0.0.1')) && portFreeOn(port, '0.0.0.0');

// A hard link (same volume) or else a copy of an exe, so a test can run it from another folder.
function linkExe(src, dest) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  try { fs.linkSync(src, dest); } catch { fs.copyFileSync(src, dest); }
  return dest;
}

// A stand-in program: notes a Ctrl+C in mark (and ignores it), runs until ended.
function standInJs(dir, mark) {
  const js = path.join(dir, 'stand-in.js');
  fs.writeFileSync(js, `process.on('SIGINT', () => require('fs').writeFileSync(${JSON.stringify(mark)}, String(Date.now())));\nsetInterval(() => {}, 1000);\n`);
  return js;
}

// A stand-in that ends by itself: notes when its Ctrl+C arrives (ms), exits with code 0 delay ms later.
function standInExitJs(dir, name, mark, delay, code = 0) {
  const js = path.join(dir, `stand-in-${name}.js`);
  fs.writeFileSync(js, `process.on('SIGINT', () => { require('fs').writeFileSync(${JSON.stringify(mark)}, String(Date.now())); setTimeout(() => process.exit(${Number(code)}), ${Number(delay)}); });\nsetInterval(() => {}, 1000);\n`);
  return js;
}

function freshDataDir(name) {
  const dir = path.join(workdir, name);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(path.join(dir, 'files'), { recursive: true });
  return dir;
}

// Ortoo's settings for a scratch station on the scratch ports.
function writeSettings(dir) {
  fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({
    callsign: 'N0STP', varaHost: '127.0.0.1', varaCmdPort: CMD, varaDataPort: CMD + 1, kissHost: '127.0.0.1', kissPort: KISS,
    httpPort: HTTP, listen: false, saveLog: false, downloadDir: path.join(dir, 'files'),
  }, null, 2));
}

const RUN_MODEM_PS1 = path.join(REPO, 'bin', 'run-modem.ps1');
const modemLogsOf = (dir) => { try { return fs.readdirSync(path.join(dir, 'logs')).filter((f) => /^modem-\d{8}-\d{6}\.txt$/.test(f)).sort(); } catch { return []; } };

// The modem in its own console as Start runs it: bin\run-modem.ps1 with the data folder's station.json
// (written here: station, else the VB-Cable devices through stationFor) and ORTOO_VARDEFM = modemExe, so
// its output is kept in <data>\logs\modem-*.txt. Up = isUp() within upMs. A start that does not come up
// is ended and tried once more, 2 s later; the first start's output (its log's last lines) is returned for
// the run to show. Returns { modem (launchConsole's info), up, retried, outputs: ['start n: ...' per
// failed start] }.
async function startModem(dir, { modemExe = VARDEFM, want = path.basename(modemExe), station = null, isUp, upMs = 15000 } = {}) {
  fs.writeFileSync(path.join(dir, 'station.json'), JSON.stringify(station || stationFor(), null, 2));
  const env = { ORTOO_SETTINGS: path.join(dir, 'settings.json'), ORTOO_VARDEFM: modemExe };
  const outputs = [];
  for (let n = 1; n <= 2; n++) {
    const before = new Set(modemLogsOf(dir));
    let modem = null;
    let why = '';
    try { modem = await launchConsole([RUN_MODEM_PS1], want, env); } catch (err) { why = err.message; }
    const up = !!modem && await waitFor(isUp, upMs);
    if (up) return { modem, up: true, retried: n > 1, outputs };
    const log = modemLogsOf(dir).filter((f) => !before.has(f)).pop();
    const lines = log ? (readText(path.join(dir, 'logs', log)) || '').split(/\r?\n/).filter((l) => l.trim() && !/--- Ortoo modem log/.test(l)) : [];
    outputs.push(`start ${n}: ${lines.slice(-20).join(' / ') || why || '(no output)'}`);
    // The whole console: run-modem.ps1 and whatever it started (a stand-in .cmd's own child too).
    if (modem) {
      spawnSync('taskkill', ['/PID', String(modem.wrapper), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
      try { process.kill(modem.conhost); } catch { /* gone */ }
    }
    if (n === 1) await sleep(2000);
  }
  return { modem: null, up: false, retried: true, outputs };
}
// What the run says about a start that needed its retry; the check's text for one that never came up.
const modemStartNote = (m) => `modem start retried once (first output: ${m.outputs[0] || '-'})`;
const modemUpText = (m) => (m.up ? `modem up: listening on ${CMD}, PTT connected to the fake rigctld (pid ${m.modem.pid})`
  : `modem not up after 2 starts: ${m.outputs.join(' | ')}`);

// The modem and Ortoo, each in its own console, as Start opens them (the modem through run-modem.ps1,
// on the VB-Cable devices).
async function startStation(dir, { modemExe = VARDEFM } = {}) {
  const rig = fakeRigctld(RIG);
  writeSettings(dir);
  const env = { ORTOO_SETTINGS: path.join(dir, 'settings.json') };
  const m = await startModem(dir, { modemExe, isUp: async () => !(await portFree(CMD)) && rig.lines.length > 0 });
  if (m.up && m.retried) out(`   ${modemStartNote(m)}`);
  check(m.up, modemUpText(m));
  if (!m.up) throw new Error('the test modem did not start (above)');
  const modem = m.modem;
  const ortoo = await launchConsole([process.execPath, SERVER_JS], 'node.exe', env);
  const st = await waitFor(async () => { const s = await getJson(HTTP, '/api/state'); return s && s.state && s.state.modem ? s : null; }, 20000);
  check(st && st.state.modem.name === 'VardeFM', `Ortoo up on ${HTTP} and linked to the modem (${st ? st.state.modem.name : 'no answer / no modem'})`);
  const pf = readText(path.join(dir, 'port.txt'));
  check(pf === `${HTTP} ${ortoo.pid}\r\n`, `port.txt names Ortoo (${JSON.stringify(pf)})`);
  return { rig, modem, ortoo };
}

// ------------------------------------------------------------------ Start --

const START_PS1 = path.join(REPO, 'bin', 'ortoo-start.ps1');

// This PC's devices as "vardefm devices" lists them.
let devicesCache = null;
function thisPcDevices() {
  if (devicesCache) return devicesCache;
  const r = require('child_process').spawnSync(VARDEFM, ['devices'], { encoding: 'utf8', timeout: 30000, windowsHide: true });
  const d = { in: [], out: [], serial: [] };
  let sec = null;
  for (const line of String(r.stdout || '').split(/\r?\n/)) {
    if (/^Audio input devices/.test(line)) sec = 'in';
    else if (/^Audio output devices/.test(line)) sec = 'out';
    else if (/^Serial ports/.test(line)) sec = 'serial';
    else if (/^\S/.test(line)) sec = null;
    // A USB serial port is listed as "COM3  USB 10c4:ea60 <product>": its name is the first word (as ConvertFrom-OrtooDeviceList).
    else if (sec && /^ {2}\S/.test(line) && !/^ {2}(none found|cannot list)/.test(line)) d[sec].push(sec === 'serial' ? line.slice(2).trim().split(/\s+/)[0] : line.slice(2).trimEnd());
  }
  devicesCache = d;
  return d;
}

// station.json for the scratch station (this PC's devices, the scratch ports, PTT via the fake rigctld).
// The modem plays audio when it transmits (modem-log sends a KISS frame): only ever on a virtual
// cable (VB-Cable), or on the devices ORTOO_TEST_AUDIO_IN / ORTOO_TEST_AUDIO_OUT name; never on a
// real sound card, which on a station PC may be the radio interface (VOX would put it on the air).
function testDevices() {
  const d = thisPcDevices();
  const audioIn = process.env.ORTOO_TEST_AUDIO_IN || d.in.find((n) => /^CABLE Output \(VB-Audio/.test(n));
  const audioOut = process.env.ORTOO_TEST_AUDIO_OUT || d.out.find((n) => /^CABLE Input \(VB-Audio/.test(n));
  if (!audioIn || !audioOut) throw new Skip('no VB-Cable listed (set ORTOO_TEST_AUDIO_IN / ORTOO_TEST_AUDIO_OUT to virtual devices)');
  return { audioIn, audioOut };
}
// Names that may be a radio interface: never opened by a test.
const RADIO_LIKE = /USB Audio|USB PnP|CODEC|AIOC|Digirig|CM10[89]|SignaLink/i;

function stationFor(over = {}) {
  const { audioIn, audioOut } = testDevices();
  return {
    version: 1, audioIn, audioOut,
    ptt: `rigctld:127.0.0.1:${RIG}`, txDelay: 0.25, mode: 'narrow', cmdPort: CMD, kissPort: KISS, extraArgs: [], ...over,
  };
}
function writeStation(dir, over) {
  const st = stationFor(over);
  fs.writeFileSync(path.join(dir, 'station.json'), JSON.stringify(st, null, 2));
  return st;
}

// What Start reported starting, per data folder: its consoles (conhost pids), for the cleanup.
const startedConsoles = new Map();
async function endStarted(dir) {
  const list = await procList();
  const kill = new Set(startedConsoles.get(dir) || []);
  let grew = true;
  while (grew) {   // the consoles and everything under them
    grew = false;
    for (const p of list) if (kill.has(p.ParentProcessId) && !kill.has(p.ProcessId)) { kill.add(p.ProcessId); grew = true; }
  }
  let run = null;
  try { run = JSON.parse(readText(path.join(dir, 'run.json'))); } catch { /* none */ }
  for (const e of Object.values(run || {})) {
    const p = list.find((x) => x.ProcessId === e.pid);
    if (p && p.ExecutablePath && [VARDEFM, process.execPath].some((x) => x.toLowerCase() === p.ExecutablePath.toLowerCase())) kill.add(e.pid);
  }
  for (const pid of [...kill].reverse()) { try { process.kill(pid); } catch { /* gone */ } }
}

// Start -NoBrowser -Answer <answer>; the scratch station's settings, node and vardefm.
// ps32: the 32-bit Windows PowerShell (as a 32-bit installer starts it); ignoreCtrlC: Start
// inherits the "ignore Ctrl+C" flag (a helper sets it, then runs Start), as from a script or an
// installer that has it set, so Start must clear it for its consoles.
// onRunning: called once, the moment Start prints "Ortoo is running:" (its page wait starts there);
// r.runningAt is that time.
// answer: null runs it without -Answer (its real boxes); env: more environment; killAfterMs: ended then (a box that never closes).
// noBrowser false: without -NoBrowser (only with ORTOO_TEST_OPEN_LOG in env: nothing really opens).
function runStart(dir, { answer = 'no', timeout = 30, ps32 = false, ignoreCtrlC = false, onRunning = null, extra = [], env = {}, killAfterMs = 0, noBrowser = true } = {}) {
  if (!startedConsoles.has(dir)) {
    startedConsoles.set(dir, new Set());
    cleanups.push(() => endStarted(dir));
  }
  return new Promise((resolve) => {
    const at = Date.now();
    const exe = ps32 ? PS32 : 'powershell.exe';
    let argv = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', START_PS1,
      ...(noBrowser ? ['-NoBrowser'] : []), ...(answer === null ? [] : ['-Answer', answer]), '-Timeout', String(timeout), ...extra];
    if (!noBrowser && !env.ORTOO_TEST_OPEN_LOG) throw new Error('runStart without -NoBrowser needs ORTOO_TEST_OPEN_LOG');
    // A launcher without the switch would open a real browser (as the failing-tests run of p018 step 1
    // did once): not run then.
    if (!noBrowser && !/ORTOO_TEST_OPEN_LOG/.test(fs.readFileSync(COMMON_PS1, 'utf8'))) throw new Error('bin\\ortoo-common.ps1 has no ORTOO_TEST_OPEN_LOG: Start without -NoBrowser would open a real browser, not run');
    if (ignoreCtrlC) {
      const q = (s) => `'${String(s).replace(/'/g, "''")}'`;
      const script = `Add-Type -Name H -Namespace OrtooTestIgn -MemberDefinition '[DllImport("kernel32.dll")] public static extern bool SetConsoleCtrlHandler(System.IntPtr h, bool add);'
$null = [OrtooTestIgn.H]::SetConsoleCtrlHandler([IntPtr]::Zero, $true)
& ${q(exe)} ${argv.map(q).join(' ')}
exit $LASTEXITCODE`;
      argv = ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')];
    }
    const p = spawn(ignoreCtrlC ? 'powershell.exe' : exe, argv, {
      env: { ...process.env, ORTOO_SETTINGS: path.join(dir, 'settings.json'), ORTOO_VARDEFM: VARDEFM, ORTOO_NODE: process.execPath, ...env },
      stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
    });
    let killed = false;
    const killer = killAfterMs ? setTimeout(() => { killed = true; try { p.kill(); } catch { /* gone */ } }, killAfterMs) : null;
    let text = '';
    let runningAt = null;
    p.stdout.on('data', (d) => {
      text += d;
      if (runningAt === null && /Ortoo is running: /.test(text)) { runningAt = Date.now(); if (onRunning) onRunning(); }
    });
    p.stderr.on('data', (d) => { text += d; });
    p.on('exit', (code) => {
      if (killer) clearTimeout(killer);
      if (killed) text += `\r\n(ended by the test after ${killAfterMs} ms)`;
      fs.appendFileSync(path.join(dir, 'start-output.txt'), `${text}\r\n(exit ${code})\r\n\r\n`);
      for (const m of text.matchAll(/console (\d+)\)/g)) startedConsoles.get(dir).add(Number(m[1]));
      out(`   start: exit ${code} in ${((Date.now() - at) / 1000).toFixed(1)} s`);
      text.trim().split(/\r?\n/).filter(Boolean).forEach((l) => out(`     | ${l}`));
      resolve({ code, text, at, ms: Date.now() - at, runningAt, waitMs: runningAt === null ? null : Date.now() - runningAt });
    });
  });
}
const startedLine = (text, who) => { const m = new RegExp(`^${who} pid (\\d+): started \\(console (\\d+)\\)`, 'm').exec(text); return m ? { pid: Number(m[1]), conhost: Number(m[2]) } : null; };
// A page as far as Ortoo can tell: a client holding GET /api/events open. close() ends it.
function sseClient(port) {
  const req = http.get({ host: '127.0.0.1', port, path: '/api/events' }, (res) => res.resume());
  req.on('error', () => { /* closed */ });
  return { close: () => req.destroy() };
}
function httpGet(url) {
  return new Promise((resolve, reject) => {
    http.get(url, (res) => { let b = ''; res.on('data', (d) => { b += d; }); res.on('end', () => resolve(b)); }).on('error', reject);
  });
}
const urlOf = (text) => { const m = /Ortoo is running: (http:\/\/localhost:\d+\/)/.exec(text); return m ? m[1] : null; };
const readRun = (dir) => { try { return JSON.parse(readText(path.join(dir, 'run.json'))); } catch { return null; } };

// Every process: ProcessId, ParentProcessId, Name, ExecutablePath, CommandLine.
async function procList() {
  const r = await ps('@(Get-CimInstance Win32_Process | Select-Object ProcessId, ParentProcessId, Name, ExecutablePath, CommandLine) | ConvertTo-Json -Compress');
  try { return [].concat(JSON.parse(r.out)); } catch { return []; }
}
// The console a program runs in: its wrapper PowerShell and that one's conhost.exe.
function consoleOf(pid, list) {
  const prog = list.find((p) => p.ProcessId === pid);
  const wrap = prog && list.find((p) => p.ProcessId === prog.ParentProcessId);
  const con = wrap && list.find((p) => p.ProcessId === wrap.ParentProcessId);
  return { prog, wrap, con };
}
// The pids of programs from this test's exes (the scratch station's modem and any node server.js).
const ourPrograms = (list) => list.filter((p) => p.ExecutablePath && (p.ExecutablePath.toLowerCase() === VARDEFM.toLowerCase()
  || (p.Name === 'node.exe' && (p.CommandLine || '').toLowerCase().includes(SERVER_JS.toLowerCase())))).map((p) => p.ProcessId).sort();

// A console seen from inside (a helper attaches to it): input mode, title, minimized, screen text.
const CONSOLE_INFO = `
Add-Type -TypeDefinition @'
using System; using System.Text; using System.Runtime.InteropServices;
public static class OrtooTestConInfo {
  [DllImport("kernel32.dll")] static extern bool FreeConsole();
  [DllImport("kernel32.dll")] static extern bool AttachConsole(uint pid);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern IntPtr CreateFileW(string n, uint a, uint s, IntPtr sa, uint d, uint f, IntPtr t);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
  [DllImport("kernel32.dll")] static extern bool GetConsoleMode(IntPtr h, out uint m);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern uint GetConsoleTitleW(StringBuilder b, uint n);
  [DllImport("kernel32.dll")] static extern IntPtr GetConsoleWindow();
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
  [StructLayout(LayoutKind.Sequential)] public struct COORD { public short X, Y; }
  [StructLayout(LayoutKind.Sequential)] public struct RECT16 { public short L, T, R, B; }
  [StructLayout(LayoutKind.Sequential)] public struct CSBI { public COORD Size, Cursor; public ushort Attr; public RECT16 Win; public COORD Max; }
  [DllImport("kernel32.dll")] static extern bool GetConsoleScreenBufferInfo(IntPtr h, out CSBI i);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool ReadConsoleOutputCharacterW(IntPtr h, StringBuilder b, uint n, COORD at, out uint read);
  public static string Get(uint pid) {
    FreeConsole();
    if (!AttachConsole(pid)) return "attach failed";
    IntPtr i = CreateFileW("CONIN$", 0xC0000000, 3, IntPtr.Zero, 3, 0, IntPtr.Zero);
    IntPtr o = CreateFileW("CONOUT$", 0xC0000000, 3, IntPtr.Zero, 3, 0, IntPtr.Zero);
    uint mode; GetConsoleMode(i, out mode);
    StringBuilder t = new StringBuilder(1024); GetConsoleTitleW(t, 1024);
    bool iconic = IsIconic(GetConsoleWindow());
    CSBI b; GetConsoleScreenBufferInfo(o, out b);
    StringBuilder sb = new StringBuilder();
    for (short y = 0; y <= b.Cursor.Y; y++) {
      StringBuilder line = new StringBuilder(b.Size.X + 1); uint r; COORD at; at.X = 0; at.Y = y;
      ReadConsoleOutputCharacterW(o, line, (uint)b.Size.X, at, out r);
      sb.Append(line.ToString(0, (int)Math.Min(r, (uint)line.Length)).TrimEnd()).Append('\\n');
    }
    CloseHandle(i); CloseHandle(o); FreeConsole();
    return mode + "\\t" + (iconic ? 1 : 0) + "\\t" + t + "\\n" + sb;
  }
}
'@
[OrtooTestConInfo]::Get($env:OT_PID)
`;
async function consoleInfo(pid) {
  const r = await ps(CONSOLE_INFO, { OT_PID: String(pid) });
  const m = /^(\d+)\t([01])\t(.*)\r?\n([\s\S]*)$/.exec(r.out);
  if (!m) return { mode: null, iconic: null, title: null, text: '', raw: (r.out + r.err).slice(0, 300) };
  return { mode: Number(m[1]), iconic: m[2] === '1', title: m[3].trim(), text: m[4] };
}
const QUICK_EDIT = 0x40;
const EXTENDED_FLAGS = 0x80;

// A selection in a console window, as an operator makes one (the window menu's Edit > Mark, or a
// click with QuickEdit on): conhost then holds every write to the window until the selection ends.
// what: 'mark' starts it (WM_SYSCOMMAND 0xFFF2), 'esc' ends it (Esc); 'close' closes the window (its X). Returns the window title
// ("Mark <title>" while selecting).
const SELECTION = `
Add-Type -TypeDefinition @'
using System; using System.Text; using System.Runtime.InteropServices;
public static class OrtooTestMark {
  [DllImport("kernel32.dll")] static extern bool FreeConsole();
  [DllImport("kernel32.dll")] static extern bool AttachConsole(uint pid);
  [DllImport("kernel32.dll")] static extern IntPtr GetConsoleWindow();
  [DllImport("user32.dll")] static extern bool PostMessageW(IntPtr w, uint m, IntPtr wp, IntPtr lp);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowTextW(IntPtr w, StringBuilder b, int n);
  public static string Do(uint pid, string what) {
    FreeConsole();
    if (!AttachConsole(pid)) return "(attach failed)";
    IntPtr w = GetConsoleWindow();
    FreeConsole();
    if (what == "mark") PostMessageW(w, 0x112, new IntPtr(0xFFF2), IntPtr.Zero);   // WM_SYSCOMMAND, Mark
    else if (what == "close") PostMessageW(w, 0x10, IntPtr.Zero, IntPtr.Zero);   // WM_CLOSE: the window's X
    else { PostMessageW(w, 0x100, new IntPtr(0x1B), new IntPtr(0x00010001)); PostMessageW(w, 0x101, new IntPtr(0x1B), new IntPtr(unchecked((int)0xC0010001))); }   // Esc
    System.Threading.Thread.Sleep(300);
    StringBuilder b = new StringBuilder(512); GetWindowTextW(w, b, 512); return b.ToString();
  }
}
'@
[OrtooTestMark]::Do($env:OT_PID, $env:OT_WHAT)
`;
async function selection(pid, what) {
  const r = await ps(SELECTION, { OT_PID: String(pid), OT_WHAT: what });
  return r.out.trim();
}

// AX.25 UI frame as a KISS data frame on the wire.
function kissUi(text) {
  const addr = (call, last) => { const b = Buffer.alloc(7); const c = call.padEnd(6, ' '); for (let i = 0; i < 6; i++) b[i] = c.charCodeAt(i) << 1; b[6] = 0x60 | (last ? 1 : 0); return b; };
  const frame = Buffer.concat([Buffer.from([0]), addr('CQ', false), addr('N0STP', true), Buffer.from([0x03, 0xf0]), Buffer.from(text)]);
  const o = [0xc0];
  for (const b of frame) { if (b === 0xc0) o.push(0xdb, 0xdc); else if (b === 0xdb) o.push(0xdb, 0xdd); else o.push(b); }
  o.push(0xc0);
  return Buffer.from(o);
}
function sendKiss(port, buf) {
  return new Promise((resolve) => {
    const s = net.connect(port, '127.0.0.1', () => { s.write(buf, () => setTimeout(() => { s.destroy(); resolve(true); }, 300)); });
    s.on('error', () => resolve(false));
  });
}

function holdPort(port) {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(port, '127.0.0.1', () => { cleanups.push(async () => s.close()); resolve(s); });
  });
}

// Start's refusal for a modem port held by a program it did not start (Ten 3): the box (Tell's line)
// says the port, "which the modem needs", the program and its file, and "Close that program, then start
// Ortoo again." (no pid, no Ctrl+C: the program may be a normal window like VARA FM's; no cmdPort /
// kissPort / station.json); the output (the log) keeps the port's role and the pid.
function checkPortBox(text, port, exe, file, pid, what) {
  const lines = text.split(/\r?\n/);
  const box = lines.find((l) => l.startsWith(`Not started: port ${port}`)) || '';
  const head = `Not started: port ${port}, which the modem needs, is in use by ${exe} (`;
  const tail = '). Close that program, then start Ortoo again.';
  const mid = box.startsWith(head) && box.endsWith(tail) ? box.slice(head.length, box.length - tail.length) : null;
  check(mid !== null && mid.toLowerCase() === path.resolve(file).toLowerCase(),
    `port ${port}: the box says "${head}<its file>${tail}" (${JSON.stringify(box)})`);
  check(box !== '' && !/pid|Ctrl\+C|cmdPort|kissPort|station\.json/.test(box), `port ${port}: the box has no pid, no Ctrl+C, no cmdPort / kissPort / station.json`);
  const log = lines.find((l) => l.startsWith(`Port ${port}, `)) || '';
  const lhead = `Port ${port}, ${what}, is in use by ${exe}, pid ${pid} (`;
  const ltail = '), which Start Ortoo did not start for this station.';
  const lmid = log.startsWith(lhead) && log.endsWith(ltail) ? log.slice(lhead.length, log.length - ltail.length) : null;
  check(lmid !== null && lmid.toLowerCase() === path.resolve(file).toLowerCase(), `port ${port}: the output (log) keeps "${what}" and the pid (${JSON.stringify(log)})`);
}

// A fresh scratch station: data folder, settings.json, station.json (over), the fake rigctld.
function scratchStation(name, over) {
  const dir = freshDataDir(name);
  const st = writeStation(dir, over);
  writeSettings(dir);
  const rig = fakeRigctld(RIG);
  return { dir, st, rig };
}

// Start's processes as run.json names them, with their consoles.
async function started(dir) {
  const run = readRun(dir) || {};
  const list = await procList();
  return { run, list, modem: run.modem ? consoleOf(run.modem.pid, list) : {}, ortoo: run.ortoo ? consoleOf(run.ortoo.pid, list) : {} };
}

const runJson = (o, m) => JSON.stringify({
  ...(o ? { ortoo: { pid: o.pid, started: o.started, exe: o.exe } } : {}),
  ...(m ? { modem: { pid: m.pid, started: m.started, exe: m.exe } } : {}),
}, null, 2);

// ---------------------------------------------------------- Station Setup --

const COMMON_PS1 = path.join(REPO, 'bin', 'ortoo-common.ps1');
const psq = (s) => `'${String(s).replace(/'/g, "''")}'`;
const arr = (x) => (x == null ? [] : [].concat(x));

// Runs ortoo-common.ps1's functions: the body fills $o; returns $o (from JSON, non-ASCII escaped so
// the console's code page can't change it).
async function common(body, env = {}) {
  const r = await ps(`$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
. ${psq(COMMON_PS1)}
$o = [ordered]@{}
${body}
$j = $o | ConvertTo-Json -Depth 6 -Compress
'JSON=' + [regex]::Replace($j, '[^\\x00-\\x7F]', { param($m) '\\u{0:x4}' -f [int][char]$m.Value })`, env);
  const line = r.out.split(/\r?\n/).find((l) => l.startsWith('JSON='));
  let o = null;
  try { o = JSON.parse(line.slice(5)); } catch { /* below */ }
  if (!o) out(`   PowerShell: ${(r.err || r.out).trim().slice(0, 600)}`);
  return o || {};
}

// "vardefm devices" as recorded: this PC (VX2257 listed three times), two CM108 devices and no
// serial port, one CM108, and a HID error.
const DEV_PC = `Audio input devices (--audio-in, any unique part of the name):
  Microphone (C922 Pro Stream Webcam)
  CABLE Output (VB-Audio Virtual Cable)
Audio output devices (--audio-out):
  CABLE In 16ch (VB-Audio Virtual Cable)
  VX2257 (4- NVIDIA High Definition Audio)
  Realtek Digital Output (2- Realtek(R) Audio)
  VX2257 (4- NVIDIA High Definition Audio)
  CABLE Input (VB-Audio Virtual Cable)
  VX2257 (4- NVIDIA High Definition Audio)
  Speakers (2- Realtek(R) Audio)
CM108/CM119-type PTT devices (--ptt cm108[:<gpio>][@<path>]):
  none found
Serial ports (--ptt rts:<port> or dtr:<port>):
  COM1
`;
const DEV_TWO_CM108 = `Audio input devices (--audio-in, any unique part of the name):
  Microphone (2- USB Audio Device)
Audio output devices (--audio-out):
  Speakers (2- USB Audio Device)
  Speakers (3- AIOC Audio)
CM108/CM119-type PTT devices (--ptt cm108[:<gpio>][@<path>]):
  0d8c:0012 C-Media Electronics Inc. USB PnP Sound Device CM108 Audio Controller  path: \\\\?\\hid#vid_0d8c&pid_0012&mi_03#7&1a2b3c&0&0000#{4d1e55b2-f16f-11cf-88cb-001111000030}
  1209:7388 AIOC All-In-One-Cable  path: \\\\?\\hid#vid_1209&pid_7388&mi_04#8&2b3c4d&0&0000#{4d1e55b2-f16f-11cf-88cb-001111000030}
Serial ports (--ptt rts:<port> or dtr:<port>):
  none found
`;
const DEV_ONE_CM108 = `Audio input devices (--audio-in, any unique part of the name):
  Microphone (USB PnP Sound Device)
Audio output devices (--audio-out):
  Speakers (USB PnP Sound Device)
CM108/CM119-type PTT devices (--ptt cm108[:<gpio>][@<path>]):
  0d8c:013c C-Media Electronics Inc. USB PnP Sound Device  path: \\\\?\\hid#vid_0d8c&pid_013c&mi_03#9&3c4d5e&0&0000#{4d1e55b2-f16f-11cf-88cb-001111000030}
Serial ports (--ptt rts:<port> or dtr:<port>):
  none found
`;
const DEV_HID_ERROR = `Audio input devices (--audio-in, any unique part of the name):
Audio output devices (--audio-out):
CM108/CM119-type PTT devices (--ptt cm108[:<gpio>][@<path>]):
  cannot list HID devices: Access is denied. (os error 5)
Serial ports (--ptt rts:<port> or dtr:<port>):
  COM3
`;
// The Go Box (new7, 12-10): vardefm prints a USB serial port with its USB id and product after two
// spaces (vardefm-ptt serial_ports: "{port}  USB {vid}:{pid} {product}"), a non-USB port bare (COM1,
// as on this PC). Its COM ports' Windows names (Win32_PnPEntity, as SERIAL_NAMES).
const DEV_GOBOX = `Audio input devices (--audio-in, any unique part of the name):
  Microphone (USB Audio Device)
Audio output devices (--audio-out):
  Speakers (USB Audio Device)
CM108/CM119-type PTT devices (--ptt cm108[:<gpio>][@<path>]):
  none found
Serial ports (--ptt rts:<port> or dtr:<port>):
  COM3  USB 10c4:ea60 Silicon Labs CP210x USB to UART Bridge (COM3)
  COM6  USB 303a:1001 USB Serial Device (COM6)
  COM1
`;
const GOBOX_NAMES = [
  'Silicon Labs CP210x USB to UART Bridge (COM3)|USB\\VID_10C4&PID_EA60\\0001',
  'USB Serial Device (COM6)|USB\\VID_303A&PID_1001\\5&1',
  'Communications Port (COM1)|ACPI\\PNP0501\\0',
].join('\n');
// The Go Box's start-modem.ps1 as it ran: the shipped template (BUNDLE_TEMPLATE) with its three
// settings, $AudioIn / $AudioOut 'USB Audio' and $Ptt 'rts:COM3' (no --digi; the rest as shipped).
// Written into the scenario's folder: the copy in tools\test-files is not in git (.gitignore).
function goboxBundle(dir) {
  const set = (t, name, v) => t.replace(new RegExp(`^(\\$${name}\\s*=\\s*)\\S+`, 'm'), (m, a) => `${a}${v}`);
  const f = path.join(dir, 'gobox-start-modem.ps1');
  fs.writeFileSync(f, set(set(set(BUNDLE_TEMPLATE, 'AudioIn', "'USB Audio'"), 'AudioOut', "'USB Audio'"), 'Ptt', "'rts:COM3'"));
  return f;
}

// Win32_PnPEntity's "Name|PNPDeviceID" for COM ports, as Get-OrtooSerialNames' query prints them
// (from the 2e Orange PC and this one; one line without a COM port; COM10 is not COM1; a "(COM3)"
// in the middle of a name is not a port, only the last "(COMn)" is).
const SERIAL_NAMES = [
  'Silicon Labs CP210x USB to UART Bridge (COM5)|USB\\VID_10C4&PID_EA60\\0001',
  'Standard Serial over Bluetooth link (COM9)|BTHENUM\\{00001101-0000-1000-8000-00805F9B34FB}_LOCALMFG&0002\\7&2A1B&0&000000000000_00000000',
  'Serial Port Link (COM8)|BTHENUM\\{00001101-0000-1000-8000-00805F9B34FB}_VID&0001005D_PID&223B\\8&1',
  'USB Serial Device (COM12)|USB\\VID_2341&PID_0043\\75735',
  'Communications Port (COM1)|ACPI\\PNP0501\\0',
  'Prolific USB-to-Serial Comm Port (COM10)|USB\\VID_067B&PID_2303\\5&1',
  'Foo (COM3) Adapter (COM14)|USB\\VID_1234&PID_0001\\1',
  'Intel(R) Wireless Bluetooth(R)|USB\\VID_8087&PID_0026\\5&2',
].join('\n');

// The stick bundle's start-modem.ps1 as shipped (its settings block; CHANGE_ME / rts:COMx unset).
const BUNDLE_TEMPLATE = `# start-modem.ps1 - runs the VardeFM modem on the radio for Ortoo.
# Edit the settings below once (see README.txt), then start it with
# start-modem.cmd (double-click), right-click > Run with PowerShell, or from a
# prompt:  powershell -ExecutionPolicy Bypass -File .\\start-modem.ps1
# Stop it with Ctrl+C (PTT is released on exit).

# ---------------------------------------------------------------- settings --
$AudioIn  = 'CHANGE_ME'    # input sound card: any unique part of its name from "vardefm devices", e.g. 'USB Audio'
$AudioOut = 'CHANGE_ME'    # output sound card (usually the same interface as $AudioIn)
$Ptt      = 'rts:COMx'     # PTT method: rts:COM5 / dtr:COM5 (Digirig etc.), cm108 (AIOC, CM108 interfaces), vox
$TxDelay  = '0.25'         # seconds of leader before each burst (radio key-up time plus margin)
$Mode     = 'narrow'       # narrow = mic/speaker audio; wide only with the 9600 data port on BOTH stations
$CmdPort  = 8300           # command port for Ortoo (data port is this + 1 = 8301); Ortoo's default
$KissPort = 8100           # KISS port for CQ / unconnected broadcasts; Ortoo's default
# ---------------------------------------------------------------------------

$ErrorActionPreference = 'Stop'                    # stop on any script error
$exe = Join-Path $PSScriptRoot 'vardefm.exe'        # the modem sits next to this script
$modemArgs = @(
  'modem'
  '--mode', $Mode             # narrow or wide
  '--audio-in', $AudioIn      # receive audio from the radio
)
`;

// A stand-in modem for run-modem.ps1 (ORTOO_VARDEFM): a .cmd that runs node. It counts its starts in
// <dir>\stand-in-starts.txt. A start that fails prints why, waits 3 s (long enough to be seen running)
// and exits 1; one that works listens on the modem's command port until it is ended. failFirst: how many
// starts fail (Infinity: all).
function standInModem(dir, failFirst) {
  const js = path.join(dir, 'stand-in-modem.js');
  const count = path.join(dir, 'stand-in-starts.txt');
  fs.writeFileSync(js, `const fs = require('fs');
const n = (Number(fs.existsSync(${JSON.stringify(count)}) ? fs.readFileSync(${JSON.stringify(count)}, 'utf8') : 0) || 0) + 1;
fs.writeFileSync(${JSON.stringify(count)}, String(n));
if (n <= ${failFirst === Infinity ? 'Infinity' : Number(failFirst)}) {
  console.log('stand-in modem: start ' + n + ': audio input could not be opened (simulated)');
  setTimeout(() => process.exit(1), 3000);
} else {
  require('net').createServer(() => {}).listen(${CMD}, '127.0.0.1', () => { fs.writeFileSync(${JSON.stringify(path.join(dir, 'stand-in-pid.txt'))}, String(process.pid)); console.log('stand-in modem: start ' + n + ': listening on ${CMD}'); });
}
`);
  const cmd = path.join(dir, 'stand-in-modem.cmd');
  fs.writeFileSync(cmd, `@"${process.execPath}" "${js}" %*\r\n`);
  return cmd;
}

async function run() {
  // (recording level, 0.1.9) The ONE check on a real sound device: VB-Cable's recording endpoint
  // (CABLE Output), never a microphone or a radio interface: read, set, read back, then put back
  // exactly as it was (the scalar Windows had, and mute), also when a check fails.
  await scenario('rxlevel-real', 'bin\\ortoo-rxlevel.ps1 on Core Audio, on VB-Cable\'s CABLE Output only: read, -Set, read back, put back exactly; CABLE Input (a playback device) is not found', async () => {
    const d = thisPcDevices();
    const name = d.in.find((n) => /^CABLE Output \(VB-Audio Virtual Cable\)$/.test(n));
    if (!name) throw new Skip('no "CABLE Output (VB-Audio Virtual Cable)" listed');
    if (RADIO_LIKE.test(name)) throw new Error(`refused: ${name} looks like a radio interface`);
    const rxPs1 = path.join(REPO, 'bin', 'ortoo-rxlevel.ps1');
    const run1 = (argv) => {
      const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', rxPs1, '-Name', name, ...argv], { encoding: 'utf8', windowsHide: true, timeout: 30000 });
      let j = null;
      try { j = JSON.parse(String(r.stdout).trim().split(/\r?\n/).pop()); } catch { j = null; }
      return { code: r.status, j, text: String(r.stdout).trim() };
    };
    const t0r = Date.now();
    const before = run1([]);
    check(before.code === 0 && before.j && before.j.ok && before.j.name === name && /^\{0\.0\.1\./.test(before.j.id), `read: ${before.text} (${Date.now() - t0r} ms; a recording endpoint, id {0.0.1.*})`);
    if (!before.j || !before.j.ok) return;
    const orig = before.j;
    cleanups.push(async () => {
      const back = run1(['-SetScalar', orig.scalar]);
      out(`   (put back: ${back.text})`);
    });
    const target = orig.level === 37 ? 38 : 37;
    const set = run1(['-Set', String(target)]);
    check(set.code === 0 && set.j && Math.abs(set.j.level - target) <= 1 && set.j.was === orig.level, `-Set ${target}: ${set.text}`);
    const again = run1([]);
    check(again.j && again.j.level === set.j.level && again.j.muted === orig.muted, `read back: ${again.text}`);
    const back = run1(['-SetScalar', orig.scalar]);
    check(back.code === 0 && back.j && back.j.scalar === orig.scalar && back.j.muted === orig.muted, `put back exactly: scalar ${back.j && back.j.scalar} = ${orig.scalar}, muted ${back.j && back.j.muted} (${back.text})`);
    cleanups.pop();
    const out1 = d.out.find((n) => /^CABLE Input \(VB-Audio Virtual Cable\)$/.test(n));
    if (out1) {
      const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', rxPs1, '-Name', out1, '-Set', '5'], { encoding: 'utf8', windowsHide: true, timeout: 30000 });
      check(r.status === 1 && /no recording device named/.test(r.stdout), `-Name "${out1}" (a playback device) -Set 5: "no recording device named ...", nothing set (${String(r.stdout).trim()})`);
    }
  });
  await scenario('modem-retry', 'the test station\'s modem start: run-modem.ps1, its output kept; a failed first start retried once, visibly; two failures reported with both outputs', async () => {
    const station = { version: 1, audioIn: 'stand-in input', audioOut: 'stand-in output', ptt: `rigctld:127.0.0.1:${RIG}`, txDelay: 0.25, mode: 'narrow', cmdPort: CMD, kissPort: KISS, extraArgs: [] };
    const isUp = async () => !(await portFree(CMD));
    // Fails once, then works.
    let dir = freshDataDir('modem-retry-once');
    writeSettings(dir);
    let m = await startModem(dir, { modemExe: standInModem(dir, 1), want: 'cmd.exe', station, isUp, upMs: 8000 });
    check(m.up && m.retried, `fails once: up on the second start (up ${m.up}, retried ${m.retried})`);
    check(m.outputs.length === 1 && /start 1: audio input could not be opened \(simulated\)/.test(m.outputs[0]), `the first start's output kept (${JSON.stringify(m.outputs)})`);
    const note = modemStartNote(m);
    check(/^modem start retried once \(first output: .*audio input could not be opened/.test(note), `the run says so: ${note}`);
    check(fs.readdirSync(path.join(dir, 'logs')).filter((f) => /^modem-\d{8}-\d{6}\.txt$/.test(f)).length === 2, 'run-modem.ps1 wrote a modem log for each start (<data>\\logs\\modem-*.txt)');
    try { process.kill(Number(readText(path.join(dir, 'stand-in-pid.txt')))); } catch { /* gone */ } // the .cmd's node child
    while (cleanups.length) { try { await cleanups.pop()(); } catch { /* best effort */ } }
    check(await waitFor(async () => portFree(CMD), 5000), `the stand-in that came up is ended (${CMD} free again)`);
    // Always fails.
    dir = freshDataDir('modem-retry-never');
    writeSettings(dir);
    m = await startModem(dir, { modemExe: standInModem(dir, Infinity), want: 'cmd.exe', station, isUp, upMs: 8000 });
    check(!m.up && m.retried && m.outputs.length === 2 && m.outputs.every((o, i) => new RegExp(`start ${i + 1}: audio input could not be opened`).test(o)),
      `fails twice: not up, both starts' output (${JSON.stringify(m.outputs)})`);
    const text = modemUpText(m);
    check(/not up after 2 starts/.test(text) && /start 1:/.test(text) && /start 2:/.test(text), `the failed check quotes both outputs: ${text}`);
    check(Number(readText(path.join(dir, 'stand-in-starts.txt'))) === 2, 'started exactly twice');
  });

  await scenario('stop', 'Stop: Ctrl+C to Ortoo, then to the real modem (PTT released by vardefm), nothing killed', async () => {
    const dir = freshDataDir('stop');
    const { rig, modem, ortoo } = await startStation(dir);
    fs.writeFileSync(path.join(dir, 'run.json'), runJson(ortoo, modem));
    const gone = watchExits([ortoo.pid, modem.pid, ortoo.wrapper, modem.wrapper, ortoo.conhost, modem.conhost]);
    const r = await runStop(dir, { showText: true });
    check(r.code === 0, `exit code 0 (${r.code})`);
    check(!/kill/i.test(r.text), 'nothing killed (no "kill" in the report)');
    check(r.summary === 'Ortoo stopped. The modem stopped and released PTT.', `SUMMARY: "Ortoo stopped. The modem stopped and released PTT." (${JSON.stringify(r.summary)})`);
    check(JSON.stringify(r.box) === JSON.stringify([r.summary]), `the box (exit 0): the summary alone (${JSON.stringify(r.box)})`);
    checkStopLog(dir, r, [/ortoo pid \d+ .*Ctrl\+C sent; exited/i, /modem pid \d+ .*Ctrl\+C sent; exited \(code 0\)/i]);
    const log = readText(path.join(dir, 'ortoo-debug.log')) || '';
    check(/shutdown \(SIGINT\)/.test(log), 'Ortoo\'s debug log: "shutdown (SIGINT)"');
    check(/ortoo pid \d+ .*Ctrl\+C sent; exited/i.test(r.text), 'the report: Ortoo got the Ctrl+C and exited');
    check(/modem pid \d+ .*Ctrl\+C sent; exited \(code 0\)/i.test(r.text), 'the report: the modem got the Ctrl+C and exited with code 0');
    const last = rig.cmds().slice(-1)[0];
    check(last && last.line === 'T 0' && last.at >= r.at, `rigctld's last line is a "T 0" sent after Stop began (${last ? `${last.line}, ${last.at - r.at} ms after` : 'none'})`);
    check(gone[ortoo.pid] && last && gone[ortoo.pid] <= last.at, 'Ortoo was gone before the modem released PTT (Ortoo first)');
    check(!fs.existsSync(path.join(dir, 'run.json')), 'run.json removed');
    check(!fs.existsSync(path.join(dir, 'port.txt')), 'port.txt removed (by Ortoo, or by Stop after a kill; datadir-test proves Ortoo does)');
    const allGone = await waitFor(() => [ortoo, modem].every((x) => !alive(x.pid) && !alive(x.wrapper) && !alive(x.conhost)), 5000);
    check(allGone, 'both consoles gone (conhost, wrapper, program)');
  });

  await scenario('stop-hung', 'a modem that ignores Ctrl+C is killed 5 s after the Ctrl+C, not before; exit 1', async () => {
    const dir = freshDataDir('stop-hung');
    const mark = path.join(dir, 'got-ctrlc.txt');
    const standIn = await launchConsole([process.execPath, standInJs(dir, mark)], 'node.exe', {});
    fs.writeFileSync(path.join(dir, 'run.json'), runJson(null, standIn));
    const gone = watchExits([standIn.pid]);
    const r = await runStop(dir, { showText: true });
    const got = Number(readText(mark));
    check(got > 0, 'the stand-in got the Ctrl+C (and ignored it)');
    check(/^The modem had to be ended by force\. Check the radio is NOT transmitting\. .*unplug/.test(r.summary) && !/released PTT/.test(r.summary),
      `SUMMARY: the modem ended by force, check the radio, unplug a CM108 / AIOC; no "released PTT" (${JSON.stringify(r.summary)})`);
    checkStopBox(dir, r, /modem pid \d+ .*killed/i);
    checkStopLog(dir, r, [/modem pid \d+ .*killed/i, /WARNING: the modem did not stop by itself/]);
    const after = gone[standIn.pid] && got ? gone[standIn.pid] - got : null;
    check(after !== null && after >= 4900 && after < 6500, `killed ${after === null ? '(not at all)' : `${(after / 1000).toFixed(1)} s`} after its Ctrl+C (5 s wanted)`);
    check(r.code === 1, `exit code 1 (${r.code})`);
    check(/killed/i.test(r.text) && /PTT/.test(r.text), 'the report says it was killed, with the PTT warning');
    check(!fs.existsSync(path.join(dir, 'run.json')), 'run.json removed');
  });

  await scenario('stop-timing', 'the report says how long each took after its Ctrl+C, in ms, and when the Ctrl+C went out (UTC, to match against the logs)', async () => {
    const dir = freshDataDir('stop-timing');
    const marks = { ortoo: path.join(dir, 'ortoo-ctrlc.txt'), modem: path.join(dir, 'modem-ctrlc.txt') };
    const delays = { ortoo: 0, modem: 700 };
    const o = await launchConsole([process.execPath, standInExitJs(dir, 'ortoo', marks.ortoo, delays.ortoo)], 'node.exe', {});
    const m = await launchConsole([process.execPath, standInExitJs(dir, 'modem', marks.modem, delays.modem)], 'node.exe', {});
    fs.writeFileSync(path.join(dir, 'run.json'), runJson(o, m));
    const r = await runStop(dir);
    check(r.code === 0, `exit code 0 (${r.code})`);
    for (const role of ['ortoo', 'modem']) {
      const got = Number(readText(marks[role]));
      const x = new RegExp(`${role} pid \\d+ \\(run\\.json\\): Ctrl\\+C sent; exited \\(code 0\\) after (\\d+) ms \\(Ctrl\\+C at (\\d\\d):(\\d\\d):(\\d\\d)\\.(\\d{3})Z\\)`, 'i').exec(r.text);
      check(got > 0, `${role}: the stand-in got the Ctrl+C`);
      check(x && Number(x[1]) >= delays[role] - 50 && Number(x[1]) <= delays[role] + 500, `${role}: "after N ms", N about ${delays[role]} (-50 / +500 ms: a loaded PC) (${x ? x[1] : 'no "after N ms (Ctrl+C at ...Z)" in the report'})`);
      if (x && got) {
        const d = new Date(got);
        const said = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), Number(x[2]), Number(x[3]), Number(x[4]), Number(x[5]));
        check(Math.abs(said - got) <= 400, `${role}: the Ctrl+C time in the report is when the Ctrl+C arrived (${said - got} ms off)`);
      } else check(false, `${role}: no Ctrl+C time to compare`);
    }
    check(/ortoo pid \d+ .*Ctrl\+C sent; exited/i.test(r.text) && /modem pid \d+ .*Ctrl\+C sent; exited \(code 0\)/i.test(r.text), 'the existing "Ctrl+C sent; exited (code N)" texts still match');
  });

  await scenario('stop-timing-nosend', 'an Ortoo the Ctrl+C cannot reach (no console): the report gives no "Ctrl+C at" time, since no Ctrl+C went out (review finding)', async () => {
    const dir = freshDataDir('stop-timing-nosend');
    const mark = path.join(dir, 'got-ctrlc.txt');
    // detached: DETACHED_PROCESS, no console for the Ctrl+C helper to attach to
    const p = spawn(process.execPath, [standInJs(dir, mark)], { detached: true, stdio: 'ignore', windowsHide: true });
    p.unref();
    cleanups.push(async () => { try { process.kill(p.pid); } catch { /* gone */ } });
    await sleep(300);
    fs.writeFileSync(path.join(dir, 'run.json'), runJson({ pid: p.pid, started: await startedOf(p.pid), exe: process.execPath }, null));
    const r = await runStop(dir);
    const line = r.text.split(/\r?\n/).find((l) => /^ortoo pid/i.test(l)) || '';
    check(/could not be sent/i.test(line), `the report says the Ctrl+C could not be sent (${JSON.stringify(line)})`);
    check(line && !/Ctrl\+C at/i.test(line), 'no "(Ctrl+C at ...)" time on that line: no Ctrl+C went out');
  });

  await scenario('stop-exit-error', 'a modem that exits with an error code after its Ctrl+C: exit 0 as before, but the summary does not say "released PTT" (review 2)', async () => {
    const dir = freshDataDir('stop-exit-error');
    const mark = path.join(dir, 'modem-ctrlc.txt');
    const m = await launchConsole([process.execPath, standInExitJs(dir, 'modem', mark, 0, 3)], 'node.exe', {});
    fs.writeFileSync(path.join(dir, 'run.json'), runJson(null, m));
    const r = await runStop(dir, { showText: true });
    check(r.code === 0 && /modem pid \d+ .*Ctrl\+C sent; exited \(code 3\)/.test(r.text), `exit 0, the report line as before ("exited (code 3)") (${r.code})`);
    check(/The modem ended with an error after its Ctrl\+C\. Check the radio is NOT transmitting/.test(r.summary) && !/released PTT/.test(r.summary), `SUMMARY: no "released PTT" (${JSON.stringify(r.summary)})`);
  });

  await scenario('stop-stale', 'run.json with a reused pid (other start time) and a gone pid: nothing touched, exit 0', async () => {
    const dir = freshDataDir('stop-stale');
    // In a console of its own: a broken check would send Ctrl+C to that one, not to the test's.
    const mark = path.join(dir, 'got-ctrlc.txt');
    const sleeper = await launchConsole([process.execPath, standInJs(dir, mark)], 'node.exe', {});
    const gonePid = await new Promise((resolve) => { const g = spawn(process.execPath, ['-e', '0'], { stdio: 'ignore' }); g.on('exit', () => resolve(g.pid)); });
    const started = await startedOf(sleeper.pid);
    check(/^\d{4}-/.test(started), `the sleeper runs (pid ${sleeper.pid}, started ${started})`);
    fs.writeFileSync(path.join(dir, 'run.json'), JSON.stringify({
      ortoo: { pid: sleeper.pid, started: '2020-01-01T00:00:00.0000000Z', exe: process.execPath },
      modem: { pid: gonePid, started: '2020-01-01T00:00:00.0000000Z', exe: VARDEFM },
    }, null, 2));
    const r = await runStop(dir);
    await sleep(500);
    check(alive(sleeper.pid) && !fs.existsSync(mark), 'the process with the reused pid still runs, no Ctrl+C reached it');
    check(r.code === 0, `exit code 0 (${r.code})`);
    check(!/kill|ctrl\+c sent/i.test(r.text), 'no Ctrl+C sent, nothing killed');
    check(!fs.existsSync(path.join(dir, 'run.json')), 'run.json removed');
  });

  await scenario('stop-nothing', 'an empty data folder: exit 0, "not running"', async () => {
    const dir = freshDataDir('stop-nothing');
    // A stop.log of 300 lines: Stop keeps the last 200.
    fs.writeFileSync(path.join(dir, 'stop.log'), Array.from({ length: 300 }, (_, i) => `old line ${i + 1}`).join('\r\n') + '\r\n');
    const r = await runStop(dir, { showText: true });
    check(r.code === 0, `exit code 0 (${r.code})`);
    check(/not running/i.test(r.text), 'the report says Ortoo is not running');
    check(r.summary === 'Ortoo was not running.', `SUMMARY: "Ortoo was not running." (${JSON.stringify(r.summary)})`);
    check(JSON.stringify(r.box) === JSON.stringify(['Ortoo was not running.']), `the box: that line alone (${JSON.stringify(r.box)})`);
    checkStopLog(dir, r, []);
    const sl = (readText(path.join(dir, 'stop.log')) || '').split(/\r?\n/).filter((l) => l !== '');
    check(sl.length === 200 && sl.includes('old line 300') && !sl.includes('old line 100') && sl.slice(-3).includes('SUMMARY: Ortoo was not running.'),
      `stop.log kept to its last 200 lines, this run's block at the end (${sl.length} lines, first ${JSON.stringify(sl[0])}, last ${JSON.stringify(sl[sl.length - 1])})`);
  });

  await scenario('stop-unreadable', '(0.1.9 part 2, item 1) an unreadable run.json and no modem found: exit 1, "Stop cannot tell whether the modem still runs: press Ctrl+C in the modem window", never "not started with Start Ortoo"; run.json left as it is', async () => {
    const dir = freshDataDir('stop-unreadable');
    fs.writeFileSync(path.join(dir, 'run.json'), '{ broken');
    const r = await runStop(dir, { showText: true });
    const want = 'Ortoo was not running. run.json could not be read, so Stop cannot tell whether the modem still runs: press Ctrl+C in the modem window.';
    check(r.code === 1, `exit code 1 (a warning: an update goes on, the box shows it) (${r.code})`);
    check(r.summary === want, `SUMMARY: "${want}" (${JSON.stringify(r.summary)})`);
    check(r.box[0] === want && r.box.some((l) => /^run\.json could not be read: /.test(l)), `the box: the summary, then "run.json could not be read: ..." (${JSON.stringify(r.box)})`);
    check(!/not started with Start/i.test(r.text), 'never "not started with Start Ortoo"');
    check(readText(path.join(dir, 'run.json')) === '{ broken' && /^run\.json left as it is \(it could not be read\)$/m.test(r.text),
      `(review P2) run.json left as it is, and said (a second Stop warns again; the next Start writes a new one) (${JSON.stringify(readText(path.join(dir, 'run.json')))})`);
    const r2 = await runStop(dir, { showText: true });
    check(r2.code === 1 && r2.summary === want, `a second Stop: the same warning, exit 1 (${r2.code} ${JSON.stringify(r2.summary)})`);
  });

  await scenario('stop-fallback', 'no run.json: Ortoo found by port.txt, the modem by station.json\'s cmdPort; both stopped by Ctrl+C', async () => {
    const dir = freshDataDir('stop-fallback');
    const { rig, modem, ortoo } = await startStation(dir);
    fs.writeFileSync(path.join(dir, 'station.json'), JSON.stringify({ version: 1, cmdPort: CMD, kissPort: KISS }, null, 2));
    const gone = watchExits([ortoo.pid, modem.pid]);
    const r = await runStop(dir);
    check(r.code === 0, `exit code 0 (${r.code})`);
    check(!/kill/i.test(r.text), 'nothing killed');
    check(/ortoo pid \d+ \(port\.txt\): Ctrl\+C sent; exited/.test(r.text) && /modem pid \d+ \(station\.json cmdPort\): Ctrl\+C sent; exited \(code 0\)/.test(r.text),
      'the report: each found as expected, got the Ctrl+C and exited');
    check(/shutdown \(SIGINT\)/.test(readText(path.join(dir, 'ortoo-debug.log')) || ''), 'Ortoo: "shutdown (SIGINT)"');
    const last = rig.cmds().slice(-1)[0];
    check(last && last.line === 'T 0' && last.at >= r.at, `the modem released PTT after Stop began (${last ? last.line : 'none'})`);
    check(gone[ortoo.pid] && last && gone[ortoo.pid] <= last.at, 'Ortoo was gone before the modem released PTT (Ortoo first)');
    check(await waitFor(() => !alive(ortoo.pid) && !alive(modem.pid), 3000), 'both gone');
  });

  await scenario('stop-fallback-strict', 'no run.json: a modem from another folder on cmdPort and a port.txt whose pid is not on that port are left alone', async () => {
    const dir = freshDataDir('stop-fallback-strict');
    const otherExe = linkExe(VARDEFM, path.join(workdir, 'other-build', 'vardefm.exe'));
    const { modem, ortoo } = await startStation(dir, { modemExe: otherExe });
    fs.writeFileSync(path.join(dir, 'station.json'), JSON.stringify({ version: 1, cmdPort: CMD, kissPort: KISS }, null, 2));
    fs.writeFileSync(path.join(dir, 'port.txt'), `${HTTP + 5} ${ortoo.pid}\r\n`); // the right pid, a port it does not hold
    const r = await runStop(dir);
    await sleep(500);
    check(alive(modem.pid), `the modem from ${otherExe} (not this checkout's vardefm.exe) still runs`);
    check(alive(ortoo.pid), 'the Ortoo named by a port.txt it does not match (port) still runs');
    check(r.code === 0 && !/ctrl\+c sent|kill/i.test(r.text), `exit 0, no Ctrl+C, nothing killed (${r.code})`);
  });

  await scenario('stop-32bit', 'Stop run by the 32-bit Windows PowerShell (as a 32-bit installer starts it): the same Ctrl+C stop, not "left alone"', async () => {
    const dir = freshDataDir('stop-32bit');
    if (!fs.existsSync(PS32)) { check(false, `no 32-bit PowerShell at ${PS32}`); return; }
    const { rig, modem, ortoo } = await startStation(dir);
    fs.writeFileSync(path.join(dir, 'run.json'), runJson(ortoo, modem));
    const r = await runStop(dir, { ps32: true });
    check(r.code === 0, `exit code 0 (${r.code})`);
    check(/ortoo pid \d+ .*Ctrl\+C sent; exited/i.test(r.text) && /modem pid \d+ .*Ctrl\+C sent; exited \(code 0\)/i.test(r.text), 'both got the Ctrl+C and exited');
    const last = rig.cmds().slice(-1)[0];
    check(last && last.line === 'T 0' && last.at >= r.at, `the modem released PTT after Stop began (${last ? last.line : 'none'})`);
    check(await waitFor(() => !alive(ortoo.pid) && !alive(modem.pid), 3000), 'both gone');
  });

  await scenario('stop-page', '(0.1.3 item 8) Stop Ortoo from the page: POST /api/stop runs the real ortoo-stop.ps1 -BoxUnlessClean through the server\'s launcher: Ortoo, then the modem, by Ctrl+C; PTT released; stop.log exit 0', async () => {
    const dir = freshDataDir('stop-page');
    const { rig, modem, ortoo } = await startStation(dir);
    fs.writeFileSync(path.join(dir, 'run.json'), runJson(ortoo, modem));
    const gone = watchExits([ortoo.pid, modem.pid]);
    try {
      const at = Date.now();
      const r = await fetch(`http://127.0.0.1:${HTTP}/api/stop`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: `http://127.0.0.1:${HTTP}` }, body: '{}' });
      const txt = await r.text();
      check(r.status === 202, `POST /api/stop: 202 (${r.status} ${txt})`);
      // The exit times as watchExits notes them (every 50 ms), not only "not alive" now.
      const both = await waitFor(() => gone[ortoo.pid] && gone[modem.pid], 25000);
      check(both, `Ortoo and the modem gone (Ortoo ${gone[ortoo.pid] ? `${gone[ortoo.pid] - at} ms` : 'running'}, modem ${gone[modem.pid] ? `${gone[modem.pid] - at} ms` : 'running'})`);
      check(gone[ortoo.pid] && gone[modem.pid] && gone[ortoo.pid] <= gone[modem.pid], 'Ortoo first');
      const log = readText(path.join(dir, 'ortoo-debug.log')) || '';
      check(/shutdown \(SIGINT\)/.test(log), 'Ortoo\'s debug log: "shutdown (SIGINT)" (a real Ctrl+C)');
      const last = rig.cmds().slice(-1)[0];
      check(last && last.line === 'T 0' && last.at >= at, `rigctld's last line is a "T 0" after the POST (${last ? `${last.line}, ${last.at - at} ms after` : 'none'})`);
      const logged = await waitFor(() => /exit 0 ===/.test(readText(path.join(dir, 'stop.log')) || ''), 10000);
      const t = readText(path.join(dir, 'stop.log')) || '';
      check(logged && /SUMMARY: Ortoo stopped\. The modem stopped and released PTT\./.test(t) && /ortoo pid \d+ .*Ctrl\+C sent; exited/i.test(t) && /modem pid \d+ .*Ctrl\+C sent; exited \(code 0\)/i.test(t),
        `stop.log: exit 0, both by Ctrl+C (${JSON.stringify(t.slice(-400))})`);
    } finally {
      // A Stop that did not go cleanly waits on its box: end it (only ours passes -BoxUnlessClean).
      const left = await ps("@(Get-CimInstance Win32_Process -Filter \"Name='powershell.exe'\" | Where-Object { $_.CommandLine -match 'ortoo-stop\\.ps1' -and $_.CommandLine -match '-BoxUnlessClean' } | ForEach-Object ProcessId) -join ','");
      const pids = left.out.trim().split(',').filter(Boolean).map(Number);
      check(!pids.length, `no Stop left waiting on a box (${pids.join(', ') || 'none'})`);
      for (const p of pids) { try { process.kill(p); } catch { /* gone */ } }
    }
  });

  await scenario('stop-boxunlessclean', '-BoxUnlessClean: no box on exit 0; the box as before on exit 1', async () => {
    const dir0 = freshDataDir('stop-boxunlessclean-0');
    const r0 = await runStop(dir0, { showText: true, extra: ['-BoxUnlessClean'] });
    check(r0.code === 0 && r0.summary && r0.box.length === 0, `exit 0: no BOX line (exit ${r0.code}, ${JSON.stringify(r0.box)}, SUMMARY ${JSON.stringify(r0.summary)})`);
    const dir = freshDataDir('stop-boxunlessclean-1');
    const mark = path.join(dir, 'got-ctrlc.txt');
    const standIn = await launchConsole([process.execPath, standInJs(dir, mark)], 'node.exe', {});
    fs.writeFileSync(path.join(dir, 'run.json'), runJson(null, standIn));
    const r = await runStop(dir, { showText: true, extra: ['-BoxUnlessClean'] });
    check(r.code === 1, `the modem ignoring Ctrl+C: exit 1 (${r.code})`);
    checkStopBox(dir, r, /modem pid \d+ .*killed/i);
  });

  await scenario('stop-hung-ortoo', 'an Ortoo that ignores Ctrl+C is ended after 5 s; exit 1, no PTT warning (that is for the modem)', async () => {
    const dir = freshDataDir('stop-hung-ortoo');
    const mark = path.join(dir, 'got-ctrlc.txt');
    const standIn = await launchConsole([process.execPath, standInJs(dir, mark)], 'node.exe', {});
    fs.writeFileSync(path.join(dir, 'run.json'), runJson(standIn, null));
    const gone = watchExits([standIn.pid]);
    const r = await runStop(dir);
    const got = Number(readText(mark));
    const after = gone[standIn.pid] && got ? gone[standIn.pid] - got : null;
    check(after !== null && after >= 4900 && after < 6500, `killed ${after === null ? '(not at all)' : `${(after / 1000).toFixed(1)} s`} after its Ctrl+C`);
    check(r.code === 1, `exit code 1 (${r.code})`);
    check(/ortoo pid .*killed/i.test(r.text) && !/PTT/.test(r.text), 'killed, without the PTT warning');
  });

  await scenario('stop-noconsole', 'a modem the Ctrl+C cannot reach (no console) is NOT ended by force: exit 2, the operator told to press Ctrl+C in its window', async () => {
    const dir = freshDataDir('stop-noconsole');
    const mark = path.join(dir, 'got-ctrlc.txt');
    // detached: DETACHED_PROCESS, so it has no console to attach to
    const p = spawn(process.execPath, [standInJs(dir, mark)], { detached: true, stdio: 'ignore', windowsHide: true });
    p.unref();
    cleanups.push(async () => { try { process.kill(p.pid); } catch { /* gone */ } });
    await sleep(300);
    fs.writeFileSync(path.join(dir, 'run.json'), runJson(null, { pid: p.pid, started: await startedOf(p.pid), exe: process.execPath }));
    const r = await runStop(dir, { showText: true });
    await sleep(300);
    check(alive(p.pid), 'still running (not ended by force)');
    check(/^Ortoo could not be stopped: .*Press Ctrl\+C in the modem window/.test(r.summary) && !/released PTT/.test(r.summary),
      `SUMMARY: could not be stopped, press Ctrl+C in the modem window (${JSON.stringify(r.summary)})`);
    checkStopBox(dir, r, /could not be sent/i);
    checkStopLog(dir, r, [/could not be sent/i]);
    check(r.code === 2, `exit code 2 (${r.code})`);
    check(/could not be sent/i.test(r.text) && /Ctrl\+C in (its|the modem) window/i.test(r.text), 'the report: Ctrl+C could not be sent, press Ctrl+C in its window');
    check(fs.existsSync(path.join(dir, 'run.json')), 'run.json kept (the modem still runs)');
  });

  await scenario('stop-installed', 'installed layout: a node.exe from {app}\\node that Stop did not find is reported and NOT stopped; exit 2, never 0', async () => {
    const dir = freshDataDir('stop-installed');
    const app = path.join(workdir, 'installed');
    fs.rmSync(app, { recursive: true, force: true });
    fs.mkdirSync(path.join(app, 'app'), { recursive: true });
    fs.cpSync(path.join(REPO, 'bin'), path.join(app, 'bin'), { recursive: true });
    fs.copyFileSync(SERVER_JS, path.join(app, 'app', 'server.js'));
    const node = linkExe(process.execPath, path.join(app, 'node', 'node.exe'));
    linkExe(VARDEFM, path.join(app, 'modem', 'vardefm.exe'));
    const mark = path.join(dir, 'got-ctrlc.txt');
    const stray = await launchConsole([node, standInJs(dir, mark)], 'node.exe', {});
    const r = await runStop(dir, { ps1: path.join(app, 'bin', 'ortoo-stop.ps1') });
    await sleep(300);
    check(alive(stray.pid) && !fs.existsSync(mark), 'it still runs, no Ctrl+C reached it');
    check(r.code === 2, `exit code 2 (${r.code})`);
    check(new RegExp(`still running.*pid ${stray.pid}|pid ${stray.pid}.*still running`, 'i').test(r.text), 'the report names it as still running');
  });

  await scenario('stop-bundle', 'the USB-stick bundle\'s Ortoo running: reported, not stopped', async () => {
    const dir = freshDataDir('stop-bundle');
    const node = linkExe(process.execPath, path.join(workdir, 'OrtooBundle', 'node.exe'));
    const mark = path.join(dir, 'got-ctrlc.txt');
    const b = await launchConsole([node, standInJs(dir, mark)], 'node.exe', {});
    const r = await runStop(dir);
    await sleep(300);
    check(alive(b.pid) && !fs.existsSync(mark), 'it still runs, no Ctrl+C reached it');
    check(r.code === 0 && new RegExp(`bundle's Ortoo \\(pid ${b.pid}\\)`).test(r.text), `exit 0, reported (${r.code})`);
  });

  // ---------------------------------------------------------------- Start --

  // Both started and up: run.json right, each in a conhost console under its run-*.ps1, port.txt, linked.
  async function checkStarted(dir, st, r, { port = HTTP } = {}) {
    check(r.code === 0, `Start: exit code 0 (${r.code})`);
    const s = await started(dir);
    for (const [role, exe, runPs1, name] of [['modem', VARDEFM, 'run-modem.ps1', 'vardefm.exe'], ['ortoo', process.execPath, 'run-ortoo.ps1', 'node.exe']]) {
      const e = s.run[role];
      const c = s[role];
      check(e && c.prog && c.prog.Name === name && e.exe && e.exe.toLowerCase() === exe.toLowerCase() && e.started === await startedOf(e.pid),
        `run.json ${role}: pid ${e && e.pid} is ${name} (${exe}), start time right`);
      check(c.wrap && /powershell\.exe/i.test(c.wrap.Name) && (c.wrap.CommandLine || '').toLowerCase().includes(path.join(REPO, 'bin', runPs1).toLowerCase())
        && c.con && c.con.Name === 'conhost.exe', `${role} runs under ${runPs1} in its own conhost console (${c.con ? c.con.ProcessId : 'none'})`);
    }
    const pf = readText(path.join(dir, 'port.txt'));
    check(s.run.ortoo && pf === `${port} ${s.run.ortoo.pid}\r\n`, `port.txt "${port} <Ortoo's pid>" (${JSON.stringify(pf)})`);
    check(urlOf(r.text) === `http://localhost:${port}/`, `Start reports http://localhost:${port}/ (${urlOf(r.text)})`);
    const linked = await waitFor(async () => { const x = await getJson(port, '/api/state'); return x && x.state && x.state.modem && x.state.modem.name === 'VardeFM'; }, 20000);
    check(linked, 'Ortoo answers /api/state and is linked to the modem (VardeFM)');
    return s;
  }

  await scenario('start', 'Start: the modem and Ortoo, each in a minimized conhost console with its title; run.json, port.txt, linked; the modem\'s options from station.json', async () => {
    const { dir, st } = scratchStation('start');
    const r = await runStart(dir);
    const s = await checkStarted(dir, st, r);
    const cmd = s.modem.prog ? s.modem.prog.CommandLine : '';
    const has = (flag, v) => cmd.includes(`${flag} "${v}"`) || cmd.includes(`${flag} ${v}`);
    check(has('--audio-in', st.audioIn) && has('--audio-out', st.audioOut) && has('--ptt', st.ptt) && has('--txdelay', '0.25')
      && has('--port', CMD) && has('--kiss-port', KISS) && has('--mode', 'narrow') && !cmd.includes('--tx-gain') && !cmd.includes('--digi'),
    `the modem's command line from station.json, no --tx-gain, no --digi (${cmd})`);
    check((readText(path.join(dir, 'ortoo-debug.log')) || '').includes(`settings: ${path.join(dir, 'settings.json')}`), 'Ortoo uses the data folder\'s settings.json (debug log)');
    // orange 1: what the modem was started with, for Settings > Station Setup... in Ortoo's page.
    const rs = s.run.station || {};
    check(rs.audioIn === st.audioIn && rs.audioOut === st.audioOut && rs.ptt === st.ptt && rs.txDelay === 0.25 && rs.mode === 'narrow' && rs.digi === false
      && JSON.stringify(Object.keys(rs)) === JSON.stringify(['audioIn', 'audioOut', 'ptt', 'txDelay', 'mode', 'digi']), `run.json's station block: what the modem was started with, "digi": false (${JSON.stringify(s.run.station)})`);
    for (const [role, title] of [['modem', 'Ortoo modem - N0STP'], ['ortoo', 'Ortoo - N0STP']]) {
      const ci = s.run[role] ? await consoleInfo(s.run[role].pid) : {};
      check(ci.iconic === true && ci.title === title, `${role}'s console minimized, titled "${title}" (${ci.iconic}, "${ci.title}")`);
    }
  });

  await scenario('start-page', 'Start opens a new tab only if no page is connected (GET /api/pages; a 6 s wait for an old tab to reconnect)', async () => {
    const { dir, st } = scratchStation('start-page');
    // A fresh start, no page anywhere: the wait, then the browser.
    const r0 = await runStart(dir);
    await checkStarted(dir, st, r0);
    check(/No page is open \(waited 6 s\): opening the browser\./.test(r0.text) && !/A page is already open/.test(r0.text) && r0.waitMs >= 5800 && r0.waitMs < 7500,
      `no page: waited 6 s (5.8-7.5 s after "Ortoo is running:": ${r0.waitMs} ms), then the browser`);
    const pages = async () => { try { return JSON.parse(await httpGet(`http://127.0.0.1:${HTTP}/api/pages`)).pages; } catch (e) { return `error: ${e.message}`; } };
    check(await pages() === 0, `GET /api/pages: 0 with no page (${await pages()})`);
    // A page (an /api/events client) connected before Start.
    let c = sseClient(HTTP);
    check(await waitFor(async () => (await pages()) === 1, 3000), `GET /api/pages: 1 with one page connected (${await pages()})`);
    const c2 = sseClient(HTTP);
    check(await waitFor(async () => (await pages()) === 2, 3000), `GET /api/pages: 2 with two (${await pages()})`);
    c2.close();
    check(await waitFor(async () => (await pages()) === 1, 3000), `GET /api/pages: back to 1 when one goes (${await pages()})`);
    let r = await runStart(dir);
    check(r.code === 0 && /A page is already open: no new tab\./.test(r.text) && /Ortoo is running\. Its page is already open in your browser\./.test(r.text) && !/opening the browser/.test(r.text),
      'a page connected: no new tab, and the box says the page is already open');
    check(r.ms < 6000, `no wait when a page is there (${(r.ms / 1000).toFixed(1)} s)`);
    // orange2 7+12: -NoPageBox (Station Setup's "Start Ortoo now?", the installer's finish page): no box.
    const rq = await runStart(dir, { extra: ['-NoPageBox'] });
    check(rq.code === 0 && /A page is already open: no new tab\./.test(rq.text) && !/Its page is already open in your browser/.test(rq.text) && /\(-NoPageBox: no box\)/.test(rq.text) && !/opening the browser/.test(rq.text),
      'a page connected, -NoPageBox: no new tab and no box ("(-NoPageBox: no box)") (orange2 7+12)');
    c.close();
    check(await waitFor(async () => (await pages()) === 0, 3000), `GET /api/pages: 0 when it goes (${await pages()})`);
    // An old tab that reconnects 2 s into Start's wait (after "Ortoo is running:"): found.
    let late = null;
    r = await runStart(dir, { onRunning: () => setTimeout(() => { late = sseClient(HTTP); }, 2000) });
    check(r.code === 0 && /A page is already open: no new tab\./.test(r.text) && !/opening the browser/.test(r.text) && r.waitMs >= 1800 && r.waitMs < 4500,
      `a page that connects 2 s into the wait: no new tab (Start ended ${r.waitMs} ms after "Ortoo is running:")`);
    if (late) late.close();
    await waitFor(async () => (await pages()) === 0, 3000);
    // One that connects 7.5 s into it: too late, and it really connected (after Start ended).
    late = null;
    r = await runStart(dir, { onRunning: () => setTimeout(() => { late = sseClient(HTTP); }, 7500) });
    check(r.code === 0 && /No page is open \(waited 6 s\): opening the browser\./.test(r.text) && r.waitMs < 7500, `a page 7.5 s into the wait: too late, the browser opens (Start ended after ${r.waitMs} ms)`);
    check(await waitFor(async () => (await pages()) === 1, 4000), 'that late page did connect (afterwards)');
    if (late) late.close();
    await waitFor(async () => (await pages()) === 0, 3000);
    // Review 1: a Start in its page wait does not hold the station's lock: a second one at once is not delayed by it.
    const [a, b] = await Promise.all([runStart(dir), sleep(1000).then(() => runStart(dir))]);
    check(a.code === 0 && b.code === 0 && b.ms < 9500, `two Starts 1 s apart, no page: the second is not kept waiting by the first's page wait (${(a.ms / 1000).toFixed(1)} s, ${(b.ms / 1000).toFixed(1)} s)`);
  });

  await scenario('start-page-box', 'orange3 J: Start\'s "page already open" box: one at a time (a second Start shows none) and it closes by itself (15 s; 4 s here)', async () => {
    const { dir, st } = scratchStation('start-page-box');
    const r0 = await runStart(dir);
    await checkStarted(dir, st, r0);
    const pages = async () => { try { return JSON.parse(await httpGet(`http://127.0.0.1:${HTTP}/api/pages`)).pages; } catch (e) { return `error: ${e.message}`; } };
    const c = sseClient(HTTP);
    check(await waitFor(async () => (await pages()) === 1, 3000), 'a page connected');
    // Two Starts with their real boxes (no -Answer), 1.5 s apart; the box's time 4 s (a test-only setting).
    const opt = { answer: null, env: { ORTOO_START_BOX_SECONDS: '4' }, killAfterMs: 25000 };
    const [a, b] = await Promise.all([runStart(dir, opt), sleep(1500).then(() => runStart(dir, opt))]);
    c.close();
    check(a.code === 0 && /Its page is already open in your browser\./.test(a.text) && /\(the box closed by itself after 4 s\)/.test(a.text) && a.ms < 15000,
      `the first Start's box closed by itself after 4 s (exit ${a.code}, ${(a.ms / 1000).toFixed(1)} s)`);
    check(b.code === 0 && /\(another Start's box is open: no second box\)/.test(b.text) && !/closed by itself/.test(b.text) && b.ms < 15000,
      `the second Start, while that box is open: no second box (exit ${b.code}, ${(b.ms / 1000).toFixed(1)} s)`);
    check(/\$seconds = 15\b/.test(readText(START_PS1) || ''), 'the box\'s own time: 15 s');
  });

  await scenario('page-wait', 'Wait-OrtooPage: no answer from /api/pages is told apart from "no page"; the wait is about its Seconds, a slow answer included (review 5, 6)', async () => {
    // A port that accepts and never answers (each request would block its 3 s) and one that is closed.
    const silent = net.createServer((s) => { s.on('error', () => {}); }).listen(0, '127.0.0.1');
    await new Promise((r) => silent.once('listening', r));
    cleanups.push(async () => silent.close());
    const r = await common(`
$w = [Diagnostics.Stopwatch]::StartNew()
$o.silent = Wait-OrtooPage ${silent.address().port} 2
$o.silentMs = $w.ElapsedMilliseconds
$w.Restart()
$o.closed = Wait-OrtooPage 1 1
$o.closedMs = $w.ElapsedMilliseconds
`);
    check(r.silent === 'no-answer' && r.silentMs < 2600, `a port that never answers: "no-answer", after about 2 s, not 2 s + a 3 s request (${r.silent}, ${r.silentMs} ms)`);
    check(r.closed === 'no-answer' && r.closedMs < 2500, `a closed port: "no-answer" (${r.closed}, ${r.closedMs} ms)`);
    const src = (readText(START_PS1) || '').replace(/\r/g, '');
    check(/did not answer/.test(src) && /'no-answer'/.test(src), 'Start says when Ortoo did not answer /api/pages (not "No page is open")');
  });

  await scenario('start-again', 'a second Start starts nothing: the same processes, the URL', async () => {
    const { dir, st } = scratchStation('start-again');
    await checkStarted(dir, st, await runStart(dir));
    const before = { run: readText(path.join(dir, 'run.json')), progs: ourPrograms(await procList()) };
    const r = await runStart(dir);
    check(r.code === 0, `exit code 0 (${r.code})`);
    check(!/started \(console/.test(r.text) && /modem pid \d+: already running/.test(r.text) && /Ortoo pid \d+: already running/.test(r.text), 'both "already running", nothing started');
    check(readText(path.join(dir, 'run.json')) === before.run, 'run.json unchanged');
    check(JSON.stringify(ourPrograms(await procList())) === JSON.stringify(before.progs), 'no new modem or Ortoo process');
    check(urlOf(r.text) === `http://localhost:${HTTP}/`, `the URL (${urlOf(r.text)})`);
  });

  for (const [gone, kept] of [['modem', 'ortoo'], ['ortoo', 'modem']]) {
    await scenario(`start-half-${gone}`, `the ${gone}'s console gone, the ${kept} still running: Start starts only the ${gone}`, async () => {
      const { dir, st } = scratchStation(`start-half-${gone}`);
      const s0 = await checkStarted(dir, st, await runStart(dir));
      const c = s0[gone];
      for (const p of [c.prog, c.wrap, c.con]) { try { process.kill(p.ProcessId); } catch { /* gone */ } }
      check(await waitFor(() => !alive(c.prog.ProcessId), 5000), `the ${gone} (pid ${c.prog.ProcessId}) and its console ended by the test`);
      // station.json changed meanwhile (txDelay 0.5): only a modem started now is started with it.
      const sj = JSON.parse(readText(path.join(dir, 'station.json')));
      sj.txDelay = 0.5;
      fs.writeFileSync(path.join(dir, 'station.json'), JSON.stringify(sj, null, 2));
      const r = await runStart(dir);
      const s = await checkStarted(dir, st, r);
      const who = gone === 'modem' ? 'modem' : 'Ortoo';
      const keptWho = kept === 'modem' ? 'modem' : 'Ortoo';
      check(startedLine(r.text, who) && !startedLine(r.text, keptWho) && new RegExp(`${keptWho} pid ${s0.run[kept].pid}: already running`).test(r.text),
        `only the ${gone} started; the ${kept} "already running"`);
      check(s.run[kept] && s.run[kept].pid === s0.run[kept].pid && s.run[kept].started === s0.run[kept].started, `run.json keeps the ${kept}'s entry`);
      check(s.run[gone] && s.run[gone].pid !== s0.run[gone].pid, `run.json has the new ${gone}`);
      const want = gone === 'modem' ? 0.5 : 0.25;
      check(s.run.station && s.run.station.txDelay === want && s.run.station.ptt === st.ptt,
        `run.json's station block: ${gone === 'modem' ? 'the new modem\'s (txDelay 0.5, station.json now)' : 'the running modem\'s, kept (txDelay 0.25, not station.json\'s new 0.5)'} (${JSON.stringify(s.run.station)})`);
    });
  }

  await scenario('port-busy', 'Ortoo\'s port is in use: Ortoo takes the next one, Start reports it (port.txt); txGain passed as --tx-gain', async () => {
    const { dir, st } = scratchStation('port-busy', { txGain: 0.5 });
    await holdPort(HTTP);
    const r = await runStart(dir);
    const s = await checkStarted(dir, st, r, { port: HTTP + 1 });
    const cmd = s.modem.prog ? s.modem.prog.CommandLine : '';
    check(/--tx-gain "?0\.5"?/.test(cmd), `--tx-gain 0.5 (${cmd})`);
  });

  await scenario('refuse-other', 'a modem not in run.json on the command port, then an Ortoo started another way on the data folder: refused, nothing started, the other left running', async () => {
    const { dir } = scratchStation('refuse-other');
    const other = await launchConsole([VARDEFM, 'modem', '--ptt', 'none', '--port', CMD, '--kiss-port', KISS], 'vardefm.exe', {});
    check(await waitFor(async () => !(await portFree(CMD)), 15000), `a modem not started by Start listens on ${CMD} (pid ${other.pid})`);
    const progs = ourPrograms(await procList());
    let r = await runStart(dir);
    check(r.code === 1, `exit code 1 (${r.code})`);
    checkPortBox(r.text, CMD, 'vardefm.exe', VARDEFM, other.pid, "the modem's command port (cmdPort in station.json)");
    check(!/started \(console/.test(r.text) && !fs.existsSync(path.join(dir, 'run.json')), 'nothing started, no run.json');
    check(alive(other.pid) && JSON.stringify(ourPrograms(await procList())) === JSON.stringify(progs), 'the other modem still runs; no new process');
    try { process.kill(other.pid); } catch { /* gone */ }
    await waitFor(async () => portFree(CMD), 5000);
    // Any of the modem's ports (here kissPort) held by any program (here this test's node.exe): the same box.
    const holder = await holdPort(KISS);
    r = await runStart(dir);
    check(r.code === 1, `kissPort held: exit code 1 (${r.code})`);
    checkPortBox(r.text, KISS, 'node.exe', process.execPath, process.pid, "the modem's KISS port (kissPort in station.json)");
    check(!/started \(console/.test(r.text) && !fs.existsSync(path.join(dir, 'run.json')), 'kissPort held: nothing started, no run.json');
    await new Promise((res) => holder.close(() => res()));
    // An Ortoo run by hand on this data folder (its port.txt names it).
    const hand = await launchConsole([process.execPath, SERVER_JS], 'node.exe', { ORTOO_SETTINGS: path.join(dir, 'settings.json') });
    check(await waitFor(() => readText(path.join(dir, 'port.txt')) === `${HTTP} ${hand.pid}\r\n`, 15000), `an Ortoo run by hand on this data folder (pid ${hand.pid}, port.txt)`);
    r = await runStart(dir);
    check(r.code === 1 && new RegExp(`pid ${hand.pid}`).test(r.text), `exit code 1, the reason names Ortoo's pid (${r.code})`);
    check(!/started \(console/.test(r.text) && !fs.existsSync(path.join(dir, 'run.json')), 'nothing started, no run.json');
    check(alive(hand.pid), 'that Ortoo still runs');
  });

  // (0.1.9 part 3, item 1) The "not plugged in" box: Open Station Setup (the default) and Cancel.
  // r: Start answered Cancel (-Answer no). Then Open Station Setup (-Answer yes): Ortoo Station Setup
  // is opened at once (ORTOO_TEST_SETUP_LOG gets what would be opened), nothing else started.
  async function setupBoxChecks(dir, r) {
    const setupLog = path.join(dir, 'setup-opened.txt');
    check(/\(buttons: Open Station Setup \| Cancel; answer: Cancel\)/.test(r.text) && !fs.existsSync(setupLog),
      `the box has the buttons "Open Station Setup" and "Cancel"; Cancel: Station Setup not opened (${JSON.stringify(r.text.split(/\r?\n/).filter((l) => /buttons|Station Setup/.test(l)))})`);
    const r2 = await runStart(dir, { answer: 'yes', env: { ORTOO_TEST_SETUP_LOG: setupLog } });
    const opened = (readText(setupLog) || '').trim();
    check(r2.code === 1 && /answer: Open Station Setup\)/.test(r2.text) && opened.toLowerCase() === `setup: ${path.join(REPO, 'bin', 'ortoo-setup.ps1')}`.toLowerCase(),
      `Open Station Setup: Ortoo Station Setup opened directly, Start exits 1 (${r2.code}, ${JSON.stringify(opened)})`);
    check(!/started \(console/.test(r2.text) && !fs.existsSync(path.join(dir, 'run.json')), 'then nothing else started, no run.json');
  }

  // (review R1) Run as the installed shortcut runs it: a .lnk (in the scenario's folder, not the Start
  // menu) with PsArgs' "-WindowStyle Hidden" AND Inno's runminimized (ShowCmd 7, SW_SHOWMINNOACTIVE),
  // opened by the shell; Open Station Setup clicked. Then run hidden by Start-Process (SW_HIDE); Esc
  // pressed. Both times the box must be on screen: visible and not minimized.
  const startBox = (dir, how, press) => {
    const q = (x) => `'${String(x).replace(/'/g, "''")}'`;
    const launch = how === 'lnk' ? `
$lnk = Join-Path ${q(dir)} 'Start Ortoo (test).lnk'
$sc = (New-Object -ComObject WScript.Shell).CreateShortcut($lnk)
$sc.TargetPath = (Get-Command powershell.exe).Source
$sc.Arguments = '-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "' + ${q(START_PS1)} + '" -NoBrowser'
$sc.WindowStyle = 7
$sc.Save()
Start-Process -FilePath $lnk
$p = $null
for ($i = 0; $i -lt 50 -and -not $p; $i++) {
    Start-Sleep -Milliseconds 100
    $c = Get-CimInstance Win32_Process -Filter "ParentProcessId=$PID AND Name='powershell.exe'" | Select-Object -First 1
    if ($c) { $p = Get-Process -Id $c.ProcessId -ErrorAction SilentlyContinue }
}` : `
$p = Start-Process powershell.exe -ArgumentList @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', ${q(START_PS1)}, '-NoBrowser') -WindowStyle Hidden -PassThru`;
    const act = press === 'esc'
      ? "$f = $bs | Where-Object { $_.Current.Name -eq 'Open Station Setup' } | Select-Object -First 1\nif ($f) { [void][OrtooTestBox.V]::PostMessage([IntPtr]$f.Current.NativeWindowHandle, 0x0100, [IntPtr]0x1B, [IntPtr]0x00010001) }"
      : "$open = $bs | Where-Object { $_.Current.Name -eq 'Open Station Setup' } | Select-Object -First 1\nif ($open) { [void][OrtooTestBox.V]::PostMessage([IntPtr]$open.Current.NativeWindowHandle, 0x00F5, [IntPtr]::Zero, [IntPtr]::Zero) }";
    return ps(`
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
Add-Type -Name V -Namespace OrtooTestBox -MemberDefinition '[DllImport("user32.dll")] public static extern bool IsWindowVisible(System.IntPtr h); [DllImport("user32.dll")] public static extern bool IsIconic(System.IntPtr h); [DllImport("user32.dll")] public static extern bool PostMessage(System.IntPtr h, uint m, System.IntPtr w, System.IntPtr l);'
$o = [ordered]@{ found = $false; visible = $null; minimized = $null; buttons = @(); exit = $null }
${launch}
if (-not $p) { $o | ConvertTo-Json -Compress; exit }
$null = $p.Handle   # held now, so its exit code can be read later
$cond = New-Object Windows.Automation.AndCondition((New-Object Windows.Automation.PropertyCondition([Windows.Automation.AutomationElement]::NameProperty, 'Start Ortoo')), (New-Object Windows.Automation.PropertyCondition([Windows.Automation.AutomationElement]::ControlTypeProperty, [Windows.Automation.ControlType]::Window)))
$win = $null
# Start's own top-level windows, and the box among them or under them (an owned window is listed under its owner).
$mine = New-Object Windows.Automation.PropertyCondition([Windows.Automation.AutomationElement]::ProcessIdProperty, $p.Id)
for ($i = 0; $i -lt 100 -and -not $win; $i++) {
    Start-Sleep -Milliseconds 200
    foreach ($t in [Windows.Automation.AutomationElement]::RootElement.FindAll('Children', $mine)) { if (-not $win) { $win = $t.FindFirst('Subtree', $cond) } }
}
if ($win) {
    $o.found = $true
    Start-Sleep -Milliseconds 300
    $h = [IntPtr]$win.Current.NativeWindowHandle
    $o.visible = [OrtooTestBox.V]::IsWindowVisible($h)
    $o.minimized = [OrtooTestBox.V]::IsIconic($h)
    # WinForms buttons in a PowerShell host show in UI Automation as panes: found by name, clicked
    # by BM_CLICK on their own window; Esc as a key press to the focused one.
    $bs = @($win.FindAll('Descendants', [Windows.Automation.Condition]::TrueCondition) | Where-Object { $_.Current.NativeWindowHandle -and $_.Current.Name -in 'Open Station Setup', 'Cancel', 'OK' })
    $o.buttons = @($bs | ForEach-Object { $_.Current.Name })
    ${act}
}
if ($p.WaitForExit(15000)) { $o.exit = $p.ExitCode } else { & taskkill.exe /PID $p.Id /T /F | Out-Null; $o.exit = 'killed' }
$o | ConvertTo-Json -Compress`, { ORTOO_SETTINGS: path.join(dir, 'settings.json'), ORTOO_VARDEFM: VARDEFM, ORTOO_NODE: process.execPath, ORTOO_TEST_SETUP_LOG: path.join(dir, 'setup-opened.txt') });
  };
  const boxOut = (r) => { try { return JSON.parse(r.out.trim().split(/\r?\n/).pop()); } catch { return { raw: r.out + r.err }; } };
  await scenario('start-setup-box', '(0.1.9 part 3, item 1) Start run as its shortcut runs it (hidden, and the shortcut minimized), with a device not plugged in: the box shows (on screen, not minimized; UI Automation) with "Open Station Setup" and "Cancel"; clicking Open Station Setup opens Ortoo Station Setup; run hidden by Start-Process, Esc cancels', async () => {
    const { dir } = scratchStation('start-setup-box', { audioOut: 'Speakers (No Such Device 99)' });
    const setupLog = path.join(dir, 'setup-opened.txt');
    let o = boxOut(await startBox(dir, 'lnk', 'open'));
    check(o.found === true && o.visible === true && o.minimized === false, `from the shortcut: the box is on screen (visible, not minimized) (${JSON.stringify(o)})`);
    check(JSON.stringify(arr(o.buttons).filter((b) => /Station Setup|Cancel/.test(b)).sort()) === JSON.stringify(['Cancel', 'Open Station Setup']), `its buttons: Open Station Setup, Cancel (${JSON.stringify(o.buttons)})`);
    const opened = (readText(setupLog) || '').trim();
    check(o.exit === 1 && /^setup: .*\\bin\\ortoo-setup\.ps1$/i.test(opened), `clicked Open Station Setup: Ortoo Station Setup opened, Start exit 1 (${o.exit}, ${JSON.stringify(opened)})`);
    check(!fs.existsSync(path.join(dir, 'run.json')), 'nothing started, no run.json');
    fs.rmSync(setupLog, { force: true });
    o = boxOut(await startBox(dir, 'hidden', 'esc'));
    check(o.found === true && o.visible === true && o.minimized === false, `run hidden: the box is on screen (visible, not minimized) (${JSON.stringify(o)})`);
    check(o.exit === 1 && !fs.existsSync(setupLog) && !fs.existsSync(path.join(dir, 'run.json')), `Esc: Cancel, Station Setup not opened, nothing started, Start exit 1 (${o.exit}, ${JSON.stringify((readText(setupLog) || '').trim())})`);
  });

  await scenario('device-missing', 'station.json names an audio device that is not listed: refused, nothing started', async () => {
    const { dir } = scratchStation('device-missing', { audioOut: 'Speakers (No Such Device 99)' });
    const r = await runStart(dir);
    check(r.code === 1, `exit code 1 (${r.code})`);
    check(/Speakers \(No Such Device 99\)/.test(r.text) && /not plugged in/i.test(r.text), 'the message names the device: not plugged in');
    check(!/started \(console/.test(r.text) && !fs.existsSync(path.join(dir, 'run.json')), 'nothing started, no run.json');
    await setupBoxChecks(dir, r);
  });

  await scenario('ptt-port-missing', 'station.json\'s PTT port is not plugged in: refused, naming it, with the COM ports there are now and their Windows names', async () => {
    const { dir } = scratchStation('ptt-port-missing', { ptt: 'rts:COM77' });
    const r = await runStart(dir);
    check(r.code === 1, `exit code 1 (${r.code})`);
    check(/PTT port COM77/.test(r.text) && /not plugged in/i.test(r.text), 'the message names the port: not plugged in');
    const line = (r.text.split(/\r?\n/).find((l) => /^COM ports now: /.test(l)) || '');
    const ports = thisPcDevices().serial;
    const pc = await common('$n = Get-OrtooSerialNames; $o.names = @(foreach ($k in $n.Keys) { [pscustomobject]@{ Port = $k; Name = $n[$k].Name } })');
    const named = arr(pc.names).filter((n) => ports.includes(n.Port));
    check(line && (ports.length ? ports.every((p) => line.includes(p)) : /: none$/.test(line)) && named.every((n) => line.includes(`${n.Port} (${n.Name}`)),
      `"COM ports now: ..." lists this PC's ports (${JSON.stringify(ports)}) with their names (${JSON.stringify(line)})`);
    check(!/started \(console/.test(r.text) && !fs.existsSync(path.join(dir, 'run.json')), 'nothing started, no run.json');
    await setupBoxChecks(dir, r);
  });

  await scenario('device-renumbered', 'only Windows\' "N- " prefix changed: -Answer no refuses and keeps station.json; -Answer yes saves the new name (all else kept) and starts', async () => {
    const d = thisPcDevices();
    // A device with Windows' "N- " prefix that is not a possible radio interface (the modem opens it; nothing is sent).
    const ok = (n) => /\(\d+- /.test(n) && !RADIO_LIKE.test(n);
    const role = d.out.some(ok) ? 'audioOut' : d.in.some(ok) ? 'audioIn' : null;
    if (!role) throw new Skip('no listed audio device with a Windows "N- " prefix (other than a possible radio interface)');
    const list = role === 'audioOut' ? d.out : d.in;
    const now = list.find(ok);
    const was = now.replace(/\((\d+)- /, (m, n) => `(${Number(n) + 3}- `);
    const { dir, st } = scratchStation('device-renumbered');
    st[role] = was;
    const J = JSON.stringify;
    const text = `{\r\n    "version": 1,\r\n    "audioIn": ${J(st.audioIn)},\r\n    "audioOut": ${J(st.audioOut)},\r\n    "ptt": ${J(st.ptt)},\r\n`
      + `    "txDelay": 0.25,\r\n    "mode": "narrow",\r\n    "cmdPort": ${CMD},\r\n    "kissPort": ${KISS},\r\n    "note": "hand edit, kept: café",\r\n    "extraArgs": [ ]\r\n}\r\n`;
    fs.writeFileSync(path.join(dir, 'station.json'), text);
    let r = await runStart(dir, { answer: 'no' });
    check(r.code === 1, `-Answer no: exit code 1 (${r.code})`);
    check(r.text.includes(was) && r.text.includes(now) && /Audio Level Check/.test(r.text), 'the question names the old and the new name and the Audio Level Check');
    check(readText(path.join(dir, 'station.json')) === text, 'station.json untouched');
    check(!/started \(console/.test(r.text) && !fs.existsSync(path.join(dir, 'run.json')), 'nothing started');
    r = await runStart(dir, { answer: 'yes' });
    check(r.code === 0, `-Answer yes: exit code 0 (${r.code})`);
    check(readText(path.join(dir, 'station.json')) === text.replace(J(was), J(now)), 'station.json: only the name changed, every other byte kept');
    const s = await started(dir);
    const cmd = s.modem.prog ? s.modem.prog.CommandLine : '';
    check(cmd.includes(`"${now}"`), `the modem started with the new name (${cmd})`);
  });

  await scenario('quickedit-off', 'both consoles run with QuickEdit off (a plain conhost console has it on)', async () => {
    const { dir } = scratchStation('quickedit-off');
    const plain = await launchConsole([process.execPath, standInJs(dir, path.join(dir, 'mark.txt'))], 'node.exe', {});
    const pc = await consoleInfo(plain.pid);
    out(`   (a plain conhost console here: mode 0x${(pc.mode || 0).toString(16)}, QuickEdit ${pc.mode & QUICK_EDIT ? 'on' : 'off'}${pc.mode & QUICK_EDIT ? '' : ': this PC has QuickEdit off by default, so this proves less'})`);
    const r = await runStart(dir);
    check(r.code === 0, `Start: exit code 0 (${r.code})`);
    await sleep(1000);
    const s = await started(dir);
    for (const role of ['modem', 'ortoo']) {
      const ci = s.run[role] ? await consoleInfo(s.run[role].pid) : { mode: null };
      check(ci.mode !== null && !(ci.mode & QUICK_EDIT) && (ci.mode & EXTENDED_FLAGS), `${role}'s console: QuickEdit off, extended flags on (mode ${ci.mode === null ? ci.raw : `0x${ci.mode.toString(16)}`})`);
    }
  });

  await scenario('modem-log', 'the modem\'s output in logs\\modem-<time>.txt and in its window; 30-day rotation; a selection in its window never stops the modem or the file', async () => {
    const { dir, rig } = scratchStation('modem-log', { extraArgs: ['--levels'] });
    const logs = path.join(dir, 'logs');
    fs.mkdirSync(logs, { recursive: true });
    const old = (name, days) => { const f = path.join(logs, name); fs.writeFileSync(f, 'old\r\n'); const t = new Date(Date.now() - days * 864e5); fs.utimesSync(f, t, t); return f; };
    const old40 = old('modem-20201001-000000.txt', 40);
    const new10 = old('modem-20261101-000000.txt', 10);
    const other = old('notes.txt', 40);
    const r = await runStart(dir);
    check(r.code === 0, `Start: exit code 0 (${r.code})`);
    check(!fs.existsSync(old40) && fs.existsSync(new10) && fs.existsSync(other), 'rotation: a modem log 40 days old deleted; 10 days old and another file kept');
    const mine = () => (fs.existsSync(logs) ? fs.readdirSync(logs) : []).filter((n) => /^modem-\d{8}-\d{6}\.txt$/.test(n) && n !== path.basename(new10));
    const names = mine();
    const stamp = (n) => { const m = /^modem-(\d{4})(\d\d)(\d\d)-(\d\d)(\d\d)(\d\d)/.exec(n); return new Date(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime(); };
    check(names.length === 1 && Math.abs(stamp(names[0]) - r.at) < 60000, `one new log, named with the start time (${names.join(', ') || 'none'})`);
    const logFile = names.length ? path.join(logs, names[0]) : null;
    const logText = () => (logFile && readText(logFile)) || '';
    const levelLines = () => logText().split(/\r?\n/).filter((l) => /dBFS/.test(l));
    check(await waitFor(() => /VardeFM narrow mode/.test(logText()) && levelLines().length > 0, 10000), 'the file has the modem\'s lines ("VardeFM narrow mode", a --levels line)');
    // Each line starts with the time of day in UTC, "HH:mm:ss.fffZ", as ortoo-debug.log's times are UTC.
    const fileLines = logText().split(/\r?\n/).filter(Boolean);
    const utcNow = new Date().toISOString().slice(11, 16);
    const recent = [0, 1, 2].map((m) => new Date(Date.now() - m * 60000).toISOString().slice(11, 16));   // HH:mm of the last 2 minutes, UTC
    check(fileLines.length > 0 && fileLines.every((l) => /^\d\d:\d\d:\d\d\.\d{3}Z /.test(l)) && recent.includes(fileLines.slice(-1)[0].slice(0, 5)),
      `every line starts with the UTC time "HH:mm:ss.fffZ " (last: "${(fileLines.slice(-1)[0] || '').slice(0, 14)}", UTC now ${utcNow})`);
    const s = await started(dir);
    const win = s.run.modem ? await consoleInfo(s.run.modem.pid) : { text: '' };
    check(/VardeFM narrow mode/.test(win.text) && /dBFS/.test(win.text), 'the window shows them too');
    // A selection in the modem's window (Edit > Mark): conhost holds every write to the window
    // until it ends. The modem must keep working (PTT keyed for a KISS frame) and the file keep growing.
    if (!s.run.modem) { check(false, 'no modem in run.json'); return; }
    const from = Date.now();
    const title = await selection(s.run.modem.pid, 'mark');
    check(/^(Mark|Select)\b/.test(title), `a selection started in the modem's window ("${title}")`);
    const linesAtMark = levelLines().length;
    await sleep(3500);   // a --levels line was due meanwhile (every 2 s): a modem writing to its window would be stuck now
    const sentAt = Date.now();
    check(await sendKiss(KISS, kissUi('scripts-test modem-log')), 'a KISS frame sent to the modem during the selection');
    const keyed = await waitFor(() => rig.cmds().some((c) => c.line === 'T 1' && c.at >= sentAt), 3500);
    // The modem writes no --levels line while it transmits (~2 s here), so the lines are counted
    // from its T 0: the selection stays open until 2 more reached the file after it (one per 2 s;
    // 10 s at most), and at least as long as before (7.5 s).
    const unkeyed = keyed && await waitFor(() => rig.cmds().some((c) => c.line === 'T 0' && c.at >= sentAt), 8000);
    const linesAtT0 = levelLines().length;
    if (unkeyed) await waitFor(() => levelLines().length - linesAtT0 >= 2, 10000);
    await sleep(Math.max(0, from + 7500 - Date.now()));
    const linesAfterT0 = unkeyed ? levelLines().length - linesAtT0 : 0;
    const linesInMark = levelLines().length - linesAtMark;
    const lastInFile = levelLines().slice(-1)[0] || '';
    const endAt = Date.now();
    const after = await selection(s.run.modem.pid, 'esc');
    out(`   (selection ${endAt - from} ms; KISS frame at +${sentAt - from} ms; rigctld: ${rig.cmds().filter((c) => c.at >= from).map((c) => `${c.line} at +${c.at - from} ms`).join(', ') || 'nothing'}; title after Esc "${after}")`);
    check(keyed && rig.cmds().find((c) => c.line === 'T 1' && c.at >= sentAt).at < endAt, `the modem keyed PTT (T 1) during the selection${keyed ? '' : ': it did NOT'}`);
    check(linesAfterT0 >= 2, `the file kept growing during the selection: ${unkeyed ? `${linesAfterT0} new --levels lines after the modem's T 0 (2 wanted; ${linesInMark} in all)` : 'no T 0 from the modem to count from'}`);
    // its start ("4.00s level ... dBFS peak"): unique, and short enough not to wrap in the window
    const key = (/\d+\.\d\ds level .*?dBFS peak/.exec(lastInFile) || [''])[0];
    const shown = key && await waitFor(async () => (await consoleInfo(s.run.modem.pid)).text.includes(key), 5000);
    check(lastInFile && !/^(Mark|Select)\b/.test(after) && shown, `after the selection the window shows the lines written meanwhile (${lastInFile ? lastInFile.trim() : 'no line in the file'})`);
    // Stop: the last lines reach the file.
    const st = await runStop(dir);
    check(st.code === 0, `Stop: exit code 0 (${st.code})`);
    check(await waitFor(() => /Stopped; PTT released\./.test(logText()), 3000), 'the file has the modem\'s last line, "Stopped; PTT released."');
  });

  await scenario('start-stop', 'Start (itself run with the "ignore Ctrl+C" flag set), then Stop: both by Ctrl+C, PTT released by the modem, nothing left', async () => {
    const { dir, st, rig } = scratchStation('start-stop');
    const s0 = await checkStarted(dir, st, await runStart(dir, { ignoreCtrlC: true }));
    const procs = ['modem', 'ortoo'].flatMap((k) => [s0[k].prog, s0[k].wrap, s0[k].con]).filter(Boolean).map((p) => p.ProcessId);
    const r = await runStop(dir);
    check(r.code === 0, `Stop: exit code 0 (${r.code})`);
    check(/ortoo pid \d+ \(run\.json\): Ctrl\+C sent; exited/i.test(r.text) && /modem pid \d+ \(run\.json\): Ctrl\+C sent; exited \(code 0\)/i.test(r.text), 'both got the Ctrl+C and exited (the modem with code 0)');
    const last = rig.cmds().slice(-1)[0];
    check(last && last.line === 'T 0' && last.at >= r.at, `rigctld's last line a "T 0" after Stop began (${last ? last.line : 'none'})`);
    check(!fs.existsSync(path.join(dir, 'run.json')) && !fs.existsSync(path.join(dir, 'port.txt')), 'run.json and port.txt gone');
    check(procs.length === 6 && await waitFor(() => procs.every((p) => !alive(p)), 5000), 'both consoles gone (conhost, run-*.ps1, program)');
  });

  // Programs running in the consoles Start reported for this data folder.
  const programsUnder = (dir, list) => {
    const cons = [...(startedConsoles.get(dir) || [])];
    return list.filter((p) => ['vardefm.exe', 'node.exe'].includes(p.Name) && (() => {
      const w = list.find((x) => x.ProcessId === p.ParentProcessId);
      return w && cons.includes(w.ParentProcessId);
    })());
  };

  await scenario('start-twice', 'two Starts at once (a double click): one modem and one Ortoo; the other Start finds them running', async () => {
    const { dir, st } = scratchStation('start-twice');
    const lock = { env: { ORTOO_START_PAGE_LOCK_TEST: '1' } };   // as two Starts that open the browser
    const [a, b] = await Promise.all([runStart(dir, lock), runStart(dir, lock)]);
    const both = `${a.text}\n${b.text}`;
    const n = (re) => (both.match(re) || []).length;
    check(a.code === 0 && b.code === 0, `both Starts exit 0 (${a.code}, ${b.code})`);
    check(n(/^modem pid \d+: started/gm) === 1 && n(/^Ortoo pid \d+: started/gm) === 1,
      `one modem and one Ortoo started in all (modem ${n(/^modem pid \d+: started/gm)}, Ortoo ${n(/^Ortoo pid \d+: started/gm)})`);
    // (p014 f) one tab: only one Start opens the browser (or finds a page); the other leaves it to that one.
    const decide = /^(No page is open \(waited 6 s\): opening the browser\.|A page is already open: no new tab\.|Ortoo did not answer .*: opening the browser\.)$/gm;
    const other = /^Another Start is opening the page: no new tab\.$/gm;
    check(n(decide) === 1 && n(other) === 1 && !/Its page is already open in your browser/.test(both),
      `one Start decides about the tab, the other says "Another Start is opening the page: no new tab." (decide ${n(decide)}, other ${n(other)})`);
    await checkStarted(dir, st, startedLine(a.text, 'modem') ? a : b);
    const list = await procList();
    const progs = programsUnder(dir, list);
    const run = readRun(dir) || {};
    check(progs.length === 2 && progs.every((p) => Object.values(run).some((e) => e.pid === p.ProcessId)),
      `exactly the two programs run.json names are running (${progs.map((p) => `${p.Name} ${p.ProcessId}`).join(', ')})`);
  });

  await scenario('start-hidden-page', '(p014 f review) a hidden -NoBrowser Start in its page wait does not make the operator\'s Start skip the tab', async () => {
    const { dir } = scratchStation('start-hidden-page');
    let op = null;
    const hidden = await runStart(dir, { onRunning: () => { op = runStart(dir, { env: { ORTOO_START_PAGE_LOCK_TEST: '1' } }); } });
    const mine = await op;
    check(hidden.code === 0 && /\(-NoBrowser: the browser was not opened\)/.test(hidden.text), `the hidden Start: exit 0, no browser (exit ${hidden.code})`);
    check(mine && mine.code === 0 && /^(No page is open \(waited 6 s\): opening the browser\.|A page is already open: no new tab\.)$/m.test(mine.text) && !/Another Start is opening the page/.test(mine.text),
      `the operator's Start, while the hidden one waits for a page: it decides about the tab itself, no skip (exit ${mine && mine.code})`);
  });

  // (p018 step 1) What Start opens: ORTOO_TEST_OPEN_LOG gets one line per open, "edge|<exe>|<args>" or
  // "browser|<url>"; nothing really opens. ORTOO_TEST_EDGE names the Edge Start finds (a stand-in file;
  // a missing path: no Edge).
  const openLines = (f) => { try { return fs.readFileSync(f, 'utf8').split(/\r?\n/).filter(Boolean); } catch { return []; } };
  const portOf = (dir) => Number(String(readText(path.join(dir, 'port.txt'))).trim().split(/\s+/)[0]); // "<port> <pid>"
  function openEnv(dir, edge) {
    const log = path.join(dir, 'open.log');
    return { log, env: { ORTOO_TEST_OPEN_LOG: log, ORTOO_TEST_EDGE: edge } };
  }

  await scenario('open-window', '(p018 step 1) no Open Ortoo in setting, Edge found: its own window (Edge --app, normal profile); a page open or -NoBrowser: nothing opened', async () => {
    const { dir } = scratchStation('open-window');
    const edge = path.join(dir, 'Edge', 'msedge.exe');
    fs.mkdirSync(path.dirname(edge), { recursive: true });
    fs.writeFileSync(edge, '');
    const { log, env } = openEnv(dir, edge);
    const r = await runStart(dir, { noBrowser: false, env });
    const port = portOf(dir);
    const lines = openLines(log);
    check(r.code === 0 && /^Opening Ortoo in its own window \(Edge\)\.$/m.test(r.text), `exit 0, "Opening Ortoo in its own window (Edge)." (exit ${r.code})`);
    check(lines.length === 1 && lines[0] === `edge|${edge}|--app=http://localhost:${port}/?window=app`, `Edge --app, this port, ?window=app (${JSON.stringify(lines)})`);
    check(lines.length === 1 && !/user-data-dir|profile-directory/i.test(lines[0]), 'the normal profile: no --user-data-dir, no --profile-directory');
    const page = sseClient(port);
    try {
      const again = await runStart(dir, { noBrowser: false, env });
      check(again.code === 0 && /A page is already open: no new tab\./.test(again.text) && openLines(log).length === 1, `a page open: nothing opened (exit ${again.code}, ${openLines(log).length} line(s))`);
    } finally { page.close(); }
    const hidden = await runStart(dir, { env });
    check(hidden.code === 0 && /\(-NoBrowser: the browser was not opened\)/.test(hidden.text) && openLines(log).length === 1, `-NoBrowser: nothing opened (exit ${hidden.code}, ${openLines(log).length} line(s))`);
  });

  await scenario('open-noedge', '(p018 step 1) own window, no Edge found: the default browser, and Start says why', async () => {
    const { dir } = scratchStation('open-noedge');
    const { log, env } = openEnv(dir, path.join(dir, 'no-such-edge', 'msedge.exe'));
    const r = await runStart(dir, { noBrowser: false, env });
    const lines = openLines(log);
    check(r.code === 0 && /^Edge was not found: opening Ortoo in the browser\.$/m.test(r.text), `exit 0, "Edge was not found: opening Ortoo in the browser." (exit ${r.code})`);
    check(lines.length === 1 && lines[0] === `browser|http://localhost:${portOf(dir)}/`, `the default browser, the plain address (${JSON.stringify(lines)})`);
  });

  await scenario('open-browser', '(p018 step 1) "openIn": "browser" in settings.json: the default browser, as before', async () => {
    const { dir } = scratchStation('open-browser');
    const sp = path.join(dir, 'settings.json');
    fs.writeFileSync(sp, JSON.stringify({ ...JSON.parse(readText(sp)), openIn: 'browser' }, null, 2));
    const edge = path.join(dir, 'Edge', 'msedge.exe');
    fs.mkdirSync(path.dirname(edge), { recursive: true });
    fs.writeFileSync(edge, '');
    const { log, env } = openEnv(dir, edge);
    const r = await runStart(dir, { noBrowser: false, env });
    const lines = openLines(log);
    check(r.code === 0 && /^Opening Ortoo in the browser \(Settings: my browser\)\.$/m.test(r.text), `exit 0, "Opening Ortoo in the browser (Settings: my browser)." (exit ${r.code})`);
    check(lines.length === 1 && lines[0] === `browser|http://localhost:${portOf(dir)}/`, `the default browser, not Edge (${JSON.stringify(lines)})`);
  });

  await scenario('still-helper', '(p018 step 1) the still running box helper: answers, Open Ortoo as Start opens it, a wrong answer, Windows shutting down, Ortoo gone', async () => {
    const dir = freshDataDir('still-helper');
    writeSettings(dir);
    const edge = path.join(dir, 'Edge', 'msedge.exe');
    fs.mkdirSync(path.dirname(edge), { recursive: true });
    fs.writeFileSync(edge, '');
    const log = path.join(dir, 'open.log');
    const HELPER = path.join(REPO, 'bin', 'ortoo-still-running.ps1');
    const helper = (argv, env = {}) => new Promise((resolve) => {
      const p = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', HELPER, ...argv], {
        env: { ...process.env, ORTOO_SETTINGS: path.join(dir, 'settings.json'), ORTOO_TEST_OPEN_LOG: log, ORTOO_TEST_EDGE: edge, ...env },
        stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
      });
      let text = '';
      p.stdout.on('data', (x) => { text += x; });
      p.stderr.on('data', (x) => { text += x; });
      const killer = setTimeout(() => { try { p.kill(); } catch { /* gone */ } }, 30000);
      p.on('exit', (code) => { clearTimeout(killer); resolve({ code, text, last: text.trim().split(/\r?\n/).pop() }); });
    });
    const me = String(process.pid);
    let r = await helper(['-Mode', 'ask', '-Port', '3541', '-ParentPid', me, '-Answer', 'open']);
    check(r.code === 0 && r.last === 'answer=open dontshow=0', `ask, Open Ortoo: "${r.last}" (exit ${r.code})`);
    check(JSON.stringify(openLines(log)) === JSON.stringify([`edge|${edge}|--app=http://localhost:3541/?window=app`]), `Open Ortoo opens it as Start does: Edge --app, ?window=app (${JSON.stringify(openLines(log))})`);
    r = await helper(['-Mode', 'ask', '-Port', '3541', '-ParentPid', me, '-Answer', 'leave', '-DontShow']);
    check(r.code === 0 && r.last === 'answer=leave dontshow=1' && openLines(log).length === 1, `ask, Leave it running + Don't show this again: "${r.last}", nothing opened`);
    r = await helper(['-Mode', 'ask', '-Port', '3541', '-ParentPid', me, '-Answer', 'stop']);
    check(r.code === 0 && r.last === 'answer=stop dontshow=0' && openLines(log).length === 1, `ask, Stop Ortoo: "${r.last}" (the server stops it), nothing opened`);
    r = await helper(['-Mode', 'question', '-Port', '3541', '-ParentPid', me, '-Text', 'Your station is repeating.', '-Answer', 'force']);
    check(r.code === 0 && r.last === 'answer=force dontshow=0', `question, Stop anyway: "${r.last}"`);
    r = await helper(['-Mode', 'question', '-Port', '3541', '-ParentPid', me, '-Text', 'Your station is repeating.', '-Answer', 'wait']);
    check(r.code === 0 && r.last === 'answer=wait dontshow=0', `question, Wait: "${r.last}"`);
    r = await helper(['-Mode', 'message', '-Port', '3541', '-ParentPid', me, '-Text', 'Ortoo is calling W1AW: Cancel call first.', '-Answer', 'ok']);
    check(r.code === 0 && r.last === 'answer=ok dontshow=0', `message, OK: "${r.last}"`);
    r = await helper(['-Mode', 'ask', '-Port', '3541', '-ParentPid', me, '-Answer', 'force']);
    check(r.code === 2 && !/answer=/.test(r.text), `a wrong answer for the box: exit 2, no answer (exit ${r.code})`);
    r = await helper(['-Mode', 'ask', '-Port', '3541', '-ParentPid', me, '-Answer', 'open'], { ORTOO_TEST_SHUTTING_DOWN: '1' });
    check(r.code === 0 && r.last === 'answer=shutdown dontshow=0' && openLines(log).length === 1, `Windows shutting down: "${r.last}", nothing opened`);
    const gone = spawn(process.execPath, ['-e', '0']);
    await new Promise((res) => gone.on('exit', res));
    const t = Date.now();
    r = await helper(['-Mode', 'ask', '-Port', '3541', '-ParentPid', String(gone.pid)]);
    check(r.code === 0 && r.last === 'answer=close dontshow=0' && Date.now() - t < 15000 && !/box: shown/.test(r.text), `Ortoo gone (no -Answer): "${r.last}" in ${Date.now() - t} ms, no window (no "box: shown")`);
    // (review 5) Ortoo's pid now another program's (its start time differs): gone too, no window.
    r = await helper(['-Mode', 'ask', '-Port', '3541', '-ParentPid', me, '-ParentStart', '1000']);
    check(r.code === 0 && r.last === 'answer=close dontshow=0' && !/box: shown/.test(r.text), `the pid now another program's (-ParentStart differs): "${r.last}", no window`);
    // (review 2, risk 2) -ParentStart is Node's (a little after Windows started the process): a start
    // up to seconds EARLIER is still Ortoo; only a later one is another program. ORTOO_TEST_PARENT_ONLY:
    // the parent check alone, no box.
    const mine = Math.round(Date.now() - process.uptime() * 1000);
    r = await helper(['-Mode', 'ask', '-Port', '3541', '-ParentPid', me, '-ParentStart', String(mine + 3000)], { ORTOO_TEST_PARENT_ONLY: '1' });
    check(r.code === 0 && r.last === 'parent=alive' && !/box: shown/.test(r.text), `Node's start 3 s after Windows': still Ortoo ("${r.last}")`);
    r = await helper(['-Mode', 'ask', '-Port', '3541', '-ParentPid', me, '-ParentStart', String(mine - 5000)], { ORTOO_TEST_PARENT_ONLY: '1' });
    check(r.code === 0 && r.last === 'parent=gone' && !/box: shown/.test(r.text), `the process started 5 s after Ortoo's start: another program ("${r.last}")`);
    // (Modem off V1) The ask box's words: on the air, or (-ModemOff, the server passes it while the
    // modem is off) not. ORTOO_TEST_TEXT_ONLY: the words alone, no box. A question's words are its -Text.
    const words = (argv) => helper(['-Port', '3541', '-ParentPid', me, ...argv], { ORTOO_TEST_TEXT_ONLY: '1' });
    r = await words(['-Mode', 'ask']);
    check(r.code === 0 && r.last === 'text=Ortoo is still running, and your station is still on the air.' && !/box: shown/.test(r.text), `ask: "${r.last}" (exit ${r.code})`);
    r = await words(['-Mode', 'ask', '-ModemOff']);
    check(r.code === 0 && r.last === 'text=Ortoo is still running. The modem is off: your station is not on the air.' && !/box: shown/.test(r.text), `ask -ModemOff: "${r.last}" (exit ${r.code})`);
    r = await words(['-Mode', 'question', '-Text', 'Your station is repeating.', '-ModemOff']);
    check(r.code === 0 && r.last === 'text=Your station is repeating.', `question -ModemOff: its -Text ("${r.last}")`);
    r = await helper(['-Mode', 'ask', '-Port', '3541', '-ParentPid', me, '-ModemOff', '-Answer', 'leave']);
    check(r.code === 0 && r.last === 'answer=leave dontshow=0', `ask -ModemOff, Leave it running: "${r.last}" (the same buttons)`);
    const t2 = await common(`$o.on = Get-OrtooStillText; $o.off = Get-OrtooStillText -ModemOff`);
    check(t2.on === 'Ortoo is still running, and your station is still on the air.' && t2.off === 'Ortoo is still running. The modem is off: your station is not on the air.',
      `Get-OrtooStillText (common): ${JSON.stringify(t2)}`);
  });

  await scenario('refuse-bundle', 'the USB-stick bundle\'s Ortoo running (its own data folder, no port of this station): refused, nothing started, it left alone', async () => {
    const { dir } = scratchStation('refuse-bundle');
    const node = linkExe(process.execPath, path.join(workdir, 'OrtooBundle', 'node.exe'));
    const mark = path.join(dir, 'got-ctrlc.txt');
    const b = await launchConsole([node, standInJs(dir, mark)], 'node.exe', {});
    const r = await runStart(dir);
    check(r.code === 1 && /bundle/i.test(r.text) && new RegExp(`pid ${b.pid}`).test(r.text), `exit 1, the reason names the bundle's Ortoo (pid ${b.pid}) (${r.code})`);
    check(!/started \(console/.test(r.text) && !fs.existsSync(path.join(dir, 'run.json')), 'nothing started, no run.json');
    await sleep(300);
    check(alive(b.pid) && !fs.existsSync(mark), 'the bundle\'s Ortoo still runs, no Ctrl+C reached it');
  });

  await scenario('start-timeout', 'a console that starts slower than -Timeout: Start ends it; nothing runs that run.json does not name', async () => {
    const { dir } = scratchStation('start-timeout');
    const r = await runStart(dir, { timeout: 0 });   // Start gives up on the console at once: the program comes later
    check(r.code === 0 || r.code === 1, `Start: exit 0 or 1 (${r.code})`);
    check((startedConsoles.get(dir) || new Set()).size > 0, `Start named the console(s) it opened (${[...(startedConsoles.get(dir) || [])].join(', ')})`);
    await sleep(8000);   // a late program would be up by now
    const progs = programsUnder(dir, await procList());
    const named = Object.values(readRun(dir) || {}).map((e) => e.pid);
    check(progs.every((p) => named.includes(p.ProcessId)),
      `every program in Start's consoles is in run.json (running: ${progs.map((p) => `${p.Name} ${p.ProcessId}`).join(', ') || 'none'}; run.json: ${named.join(', ') || 'none'})`);
  });

  await scenario('bad-station', 'station.json with a txDelay that is not a number: refused at once, naming it; nothing started', async () => {
    const { dir } = scratchStation('bad-station', { txDelay: 'abc' });
    const r = await runStart(dir);
    check(r.code === 1 && /txDelay/.test(r.text) && r.ms < 10000, `exit 1 within 10 s, the reason names txDelay (${r.code}, ${(r.ms / 1000).toFixed(1)} s)`);
    check(!/started \(console/.test(r.text) && !fs.existsSync(path.join(dir, 'run.json')), 'nothing started, no run.json');
  });

  await scenario('start-digi', 'station.json "digi": true: the modem runs with --digi <settings.json\'s call sign>, says so in its log; run.json\'s station block "digi": true; Stop as usual', async () => {
    const { dir, st, rig } = scratchStation('start-digi', { digi: true });
    const s = await checkStarted(dir, st, await runStart(dir));
    const cmd = s.modem.prog ? s.modem.prog.CommandLine : '';
    check(/ --kiss-port 8143 --digi N0STP(\s|$)/.test(cmd) && (cmd.match(/--digi/g) || []).length === 1, `the modem's command line: "--digi N0STP" after --kiss-port, once (${cmd})`);
    const logs = path.join(dir, 'logs');
    const logText = () => { const f = modemLogsOf(dir).slice(-1)[0]; return f ? readText(path.join(logs, f)) || '' : ''; };
    check(await waitFor(() => /digi {5}: repeating for N0STP/.test(logText()), 10000), `the modem's log: "digi     : repeating for N0STP" (${logText().split(/\r?\n/).filter((l) => /digi/.test(l)).join(' | ') || 'no such line'})`);
    const rs = s.run.station || {};
    check(rs.digi === true && rs.digiCall === 'N0STP', `run.json's station block: "digi": true, "digiCall": "N0STP" (${JSON.stringify(rs)})`);
    const r = await runStop(dir);
    check(r.code === 0 && /modem pid \d+ \(run\.json\): Ctrl\+C sent; exited \(code 0\)/.test(r.text), `Stop: exit 0, the modem by Ctrl+C (${r.code})`);
    const last = rig.cmds().slice(-1)[0];
    check(last && last.line === 'T 0' && last.at >= r.at, `rigctld's last line a "T 0" after Stop began (${last ? last.line : 'none'})`);
  });

  await scenario('start-digi-refused', '"digi": true with no call sign, or with an SSID the modem does not take for a digipeater; "digi": "yes": refused at once, naming why; nothing started', async () => {
    const cases = [
      ['nocall', { digi: true }, 'N0CALL', /^Not started: the digipeater needs this station's call sign\. Open Ortoo Station Setup and enter it\.$/m],
      ['ssid', { digi: true }, 'N0STP-20', /^Not started: the modem takes a digipeater's call sign with no SSID or with -1 to -15, not N0STP-20\. Change the call sign in Ortoo Station Setup, or turn Digipeater off there\.$/m],
      ['notbool', { digi: 'yes' }, 'N0STP', /bad digi \(yes\): true or false/],
    ];
    for (const [name, over, call, re] of cases) {
      // No fake rigctld: Start refuses before the PTT is used (one per case would hold its port twice).
      const dir = freshDataDir(`start-digi-refused-${name}`);
      writeStation(dir, over);
      writeSettings(dir);
      const sp = path.join(dir, 'settings.json');
      fs.writeFileSync(sp, JSON.stringify({ ...JSON.parse(readText(sp)), callsign: call }, null, 2));
      const r = await runStart(dir);
      check(r.code === 1 && re.test(r.text) && r.ms < 10000, `${name}: exit 1 within 10 s, ${re} (${r.code}, ${(r.ms / 1000).toFixed(1)} s)`);
      check(!/started \(console/.test(r.text) && !fs.existsSync(path.join(dir, 'run.json')), `${name}: nothing started, no run.json`);
    }
  });

  await scenario('digi-args', 'Test-OrtooDigiCall (vardefm\'s rule); Get-OrtooModemArgs adds --digi <call> (before extraArgs; not with extraArgs\' own); Read-OrtooStation checks digi; Get-OrtooRunStation has digi / digiCall', async () => {
    const r = await common(`
$o.calls = [ordered]@{}
foreach ($c in 'N3LO-7', 'N3LO', 'n3lo-15', 'N3LO-1', 'N3LO-0', 'N3LO-16', 'N3LO-07', 'N3LO-99', '', 'N0CALL') { $o.calls[$c] = Test-OrtooDigiCall $c }
$S = { param($j) $j | ConvertFrom-Json }
$base = '"audioIn": "In", "audioOut": "Out", "ptt": "vox", "cmdPort": 8300, "kissPort": 8100'
$o.on = Get-OrtooModemArgs (& $S "{$base, \`"digi\`": true}") 'N3LO-7'
$o.off = Get-OrtooModemArgs (& $S "{$base, \`"digi\`": false}") 'N3LO-7'
$o.absent = Get-OrtooModemArgs (& $S "{$base}") 'N3LO-7'
$o.gain = Get-OrtooModemArgs (& $S "{$base, \`"digi\`": true, \`"txGain\`": 0.8, \`"extraArgs\`": [\`"--hop-margin\`", \`"1\`"]}") 'N3LO-7'
$o.extra = Get-OrtooModemArgs (& $S "{$base, \`"digi\`": true, \`"extraArgs\`": [\`"--digi\`", \`"K1ABC\`"]}") 'N3LO-7'
$o.extraEq = Get-OrtooModemArgs (& $S "{$base, \`"digi\`": true, \`"extraArgs\`": [\`"--digi=K1ABC\`"]}") 'N3LO-7'
$o.stale = Get-OrtooModemArgs (& $S "{$base, \`"digi\`": true, \`"digiCall\`": \`"K1ABC\`"}") 'N3LO-7'
try { $null = Get-OrtooModemArgs (& $S "{$base, \`"digi\`": true}") ''; $o.nocall = 'no error' } catch { $o.nocall = $_.Exception.Message }
try { $null = Get-OrtooModemArgs (& $S "{$base, \`"digi\`": true}") 'N3LO-20'; $o.badcall = 'no error' } catch { $o.badcall = $_.Exception.Message }
$o.run = Get-OrtooRunStation (& $S "{$base, \`"digi\`": true}") 'N3LO-7'
$o.runOff = Get-OrtooRunStation (& $S "{$base}") 'N3LO-7'
$o.runExtra = Get-OrtooRunStation (& $S "{$base, \`"extraArgs\`": [\`"--digi\`", \`"K1ABC\`"]}") 'N3LO-7'
$p = [pscustomobject]@{ DataDir = $env:OT_DIR }
$o.read = [ordered]@{}
foreach ($x in @(@('true', 'true'), @('false', 'false'), @('null', 'null'), @('yes', '"yes"'), @('one', '1'))) {
  [IO.File]::WriteAllText((Join-Path $env:OT_DIR 'station.json'), "{$base, \`"digi\`": $($x[1])}")
  $o.read[$x[0]] = (Read-OrtooStation $p).Error
}
`, { OT_DIR: freshDataDir('digi-args') });
    const c = r.calls || {};
    check(['N3LO-7', 'N3LO', 'n3lo-15', 'N3LO-1'].every((k) => c[k] === ''), `no SSID and -1..-15 taken (${JSON.stringify(c)})`);
    check(['N3LO-0', 'N3LO-16', 'N3LO-07', 'N3LO-99'].every((k) => /no SSID or with -1 to -15/.test(c[k] || '')), 'SSID -0, -16, -07, -99: refused by the SSID rule');
    check(/needs this station's call sign/.test(c[''] || '') && /needs this station's call sign/.test(c.N0CALL || ''), 'no call sign / N0CALL: "needs this station\'s call sign"');
    const tail = (a) => arr(a).slice(arr(a).indexOf('--kiss-port'));
    check(JSON.stringify(tail(r.on)) === JSON.stringify(['--kiss-port', '8100', '--digi', 'N3LO-7']), `digi true: "--digi N3LO-7" after --kiss-port (${JSON.stringify(tail(r.on))})`);
    check(!arr(r.off).includes('--digi') && !arr(r.absent).includes('--digi'), 'digi false / absent: no --digi');
    check(JSON.stringify(tail(r.gain)) === JSON.stringify(['--kiss-port', '8100', '--tx-gain', '0.8', '--digi', 'N3LO-7', '--hop-margin', '1']), `with txGain and extraArgs: --tx-gain, --digi, then extraArgs (${JSON.stringify(tail(r.gain))})`);
    check(JSON.stringify(tail(r.extra)) === JSON.stringify(['--kiss-port', '8100', '--digi', 'K1ABC']) && JSON.stringify(tail(r.extraEq)) === JSON.stringify(['--kiss-port', '8100', '--digi=K1ABC']),
      `extraArgs with its own --digi (or --digi=): only that one (${JSON.stringify([tail(r.extra), tail(r.extraEq)])})`);
    check(JSON.stringify(tail(r.stale)) === JSON.stringify(['--kiss-port', '8100', '--digi', 'N3LO-7']), `the call from settings.json, never a "digiCall" in station.json (${JSON.stringify(tail(r.stale))})`);
    check(/needs this station's call sign/.test(r.nocall || '') && /not N3LO-20/.test(r.badcall || ''), `no call / -20 with digi: Get-OrtooModemArgs throws the reason (${r.nocall}; ${r.badcall})`);
    check(r.run && r.run.digi === true && r.run.digiCall === 'N3LO-7' && JSON.stringify(Object.keys(r.run)) === JSON.stringify(['audioIn', 'audioOut', 'ptt', 'txDelay', 'mode', 'digi', 'digiCall']),
      `Get-OrtooRunStation: digi true, digiCall (${JSON.stringify(r.run)})`);
    check(r.runOff && r.runOff.digi === false && !('digiCall' in r.runOff) && r.runExtra && r.runExtra.digi === true && r.runExtra.digiCall === 'K1ABC',
      `off: digi false, no digiCall; extraArgs' --digi K1ABC: digi true, digiCall K1ABC (${JSON.stringify([r.runOff, r.runExtra])})`);
    const rd = r.read || {};
    check(rd.true === null && rd.false === null && rd.null === null, `digi true / false / null: no error (${JSON.stringify(rd)})`);
    check(/bad digi \(yes\): true or false/.test(rd.yes || '') && /bad digi \(1\)/.test(rd.one || ''), `digi "yes" / 1: refused by name (${rd.yes}; ${rd.one})`);
  });

  await scenario('start-32bit', 'Start from the 32-bit Windows PowerShell (as a 32-bit installer starts it), then Stop from it', async () => {
    if (!fs.existsSync(PS32)) throw new Skip(`no 32-bit PowerShell at ${PS32}`);
    const { dir, st, rig } = scratchStation('start-32bit');
    await checkStarted(dir, st, await runStart(dir, { ps32: true }));
    const s = await started(dir);
    const ci = s.run.modem ? await consoleInfo(s.run.modem.pid) : { mode: null };
    check(ci.mode !== null && !(ci.mode & QUICK_EDIT), `the modem's console: QuickEdit off (0x${(ci.mode || 0).toString(16)})`);
    const r = await runStop(dir, { ps32: true });
    check(r.code === 0 && /modem pid \d+ \(run\.json\): Ctrl\+C sent; exited \(code 0\)/.test(r.text), `Stop: exit 0, the modem by Ctrl+C (${r.code})`);
    const last = rig.cmds().slice(-1)[0];
    check(last && last.line === 'T 0' && last.at >= r.at, `rigctld's last line a "T 0" after Stop began (${last ? last.line : 'none'})`);
  });

  await scenario('modem-close', 'the modem\'s window closed with its X: the modem releases PTT itself (T 0) and its last lines reach the log', async () => {
    const { dir, st, rig } = scratchStation('modem-close');
    const s = await checkStarted(dir, st, await runStart(dir));
    const at = Date.now();
    await selection(s.run.modem.pid, 'close');
    check(await waitFor(() => !alive(s.run.modem.pid), 8000), `the modem ended (pid ${s.run.modem.pid})`);
    const last = rig.cmds().slice(-1)[0];
    check(last && last.line === 'T 0' && last.at >= at, `rigctld's last line a "T 0" after the window was closed (${last ? `${last.line}, ${last.at - at} ms after` : 'none'})`);
    const logs = path.join(dir, 'logs');
    const f = (fs.existsSync(logs) ? fs.readdirSync(logs) : []).find((x) => /^modem-\d{8}-\d{6}\.txt$/.test(x));
    const t = (f && readText(path.join(logs, f))) || '';
    check(/Stopped; PTT released\./.test(t), `the log has the modem's last line, "Stopped; PTT released." (${f || 'no log'})`);
  });

  await scenario('renamed-logic', 'Find-OrtooRenamedDevice: exactly one listed name that differs only in "N- "; Read-OrtooStation: the numbers and the mode checked', async () => {
    const dir = freshDataDir('renamed-logic');
    const J = (o) => JSON.stringify(o).replace(/'/g, "''");
    const base = { version: 1, audioIn: 'Mic', audioOut: 'Speakers', ptt: 'vox' };
    const script = `
. '${path.join(REPO, 'bin', 'ortoo-common.ps1').replace(/'/g, "''")}'
$l = @('Speakers (2- USB Audio Device)', 'Mic (2- USB Audio Device)', 'Speakers (Realtek(R) Audio)')
'a=' + (Find-OrtooRenamedDevice 'Speakers (3- USB Audio Device)' $l)
'b=' + (Find-OrtooRenamedDevice 'Speakers (USB Audio Device)' $l)
'c=' + (Find-OrtooRenamedDevice 'Speakers (3- USB Audio Device)' ($l + 'Speakers (4- USB Audio Device)'))
'd=' + (Find-OrtooRenamedDevice 'Speakers (3- Other Device)' $l)
'e=' + (Find-OrtooRenamedDevice 'Speakers (2- Realtek(R) Audio)' $l)
$p = [pscustomobject]@{ DataDir = $env:OT_DIR }
foreach ($x in @(@('ok', '${J(base)}'), @('ok2', '${J({ ...base, txGain: null, txDelay: 0.3, mode: 'wide', kissPort: 'off' })}'),
    @('txDelay', '${J({ ...base, txDelay: 'abc' })}'), @('txGain', '${J({ ...base, txGain: 'loud' })}'), @('mode', '${J({ ...base, mode: 'fast' })}'))) {
  [IO.File]::WriteAllText((Join-Path $env:OT_DIR 'station.json'), $x[1])
  $x[0] + '=' + (Read-OrtooStation $p).Error
}
`;
    const r = await ps(script, { OT_DIR: dir });
    const got = Object.fromEntries(r.out.split(/\r?\n/).filter((l) => /^\w+=/.test(l)).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
    out(`   ${JSON.stringify(got)}${r.err.trim() ? ` stderr: ${r.err.trim().slice(0, 200)}` : ''}`);
    check(got.a === 'Speakers (2- USB Audio Device)', 'renumbered "3-" -> "2-": the one match');
    check(got.b === 'Speakers (2- USB Audio Device)', 'the prefix added: the one match');
    check(got.c === '', 'two listed matches ("2-" and "4-"): none (not guessed)');
    check(got.d === '', 'another device: none');
    check(got.e === 'Speakers (Realtek(R) Audio)', 'the prefix dropped: the one match');
    check(got.ok === '' && got.ok2 === '', `a complete station.json, and one with txGain null / wide / kissPort off: no error ("${got.ok}", "${got.ok2}")`);
    check(/txDelay/.test(got.txDelay || '') && /txGain/.test(got.txGain || '') && /mode/.test(got.mode || ''), `txDelay "abc", txGain "loud", mode "fast": each refused by name (${got.txDelay}; ${got.txGain}; ${got.mode})`);
  });
  await scenario('stop-summary', 'Get-OrtooStopSummary: one plain line per case ("released PTT" only after the modem\'s own exit); Get-OrtooStopBoxText: the summary alone on exit 0, else the details and the stop.log path', async () => {
    const r = await common(`
$o.both = Get-OrtooStopSummary -Ortoo ctrlc -Modem ctrlc
$o.ortoo = Get-OrtooStopSummary -Ortoo ctrlc -Modem none
$o.modem = Get-OrtooStopSummary -Ortoo none -Modem ctrlc
$o.nothing = Get-OrtooStopSummary -Ortoo none -Modem none
$o.modemForced = Get-OrtooStopSummary -Ortoo ctrlc -Modem killed
$o.ortooForced = Get-OrtooStopSummary -Ortoo killed -Modem ctrlc
$o.ortooForcedOnly = Get-OrtooStopSummary -Ortoo killed -Modem none
$o.unreachable = Get-OrtooStopSummary -Ortoo ctrlc -Modem unreachable
$o.stuck = Get-OrtooStopSummary -Ortoo failed -Modem none
$o.leftover = Get-OrtooStopSummary -Ortoo ctrlc -Modem ctrlc -Leftover
$o.failed = Get-OrtooStopSummary -Ortoo none -Modem none -Failed 'Access is denied.'
$o.bundle = Get-OrtooStopSummary -Ortoo ctrlc -Modem ctrlc -Bundle
$o.bundleNothing = Get-OrtooStopSummary -Ortoo none -Modem none -Bundle
$o.leftoverKilled = Get-OrtooStopSummary -Ortoo ctrlc -Modem killed -Leftover
$o.stuckKilled = Get-OrtooStopSummary -Ortoo failed -Modem killed
$o.failedKilled = Get-OrtooStopSummary -Ortoo ctrlc -Modem killed -Failed 'Access is denied.'
$o.exited = Get-OrtooStopSummary -Ortoo ctrlc -Modem exited
$o.failedAfter = Get-OrtooStopSummary -Ortoo ctrlc -Modem ctrlc -Failed 'The file is in use.'
$o.multiline = Get-OrtooStopSummary -Ortoo none -Modem none -Failed "first line\`r\`n   second line"
$o.wasOff = Get-OrtooStopSummary -Ortoo ctrlc -Modem none -ModemWasOff
$o.wasOffForced = Get-OrtooStopSummary -Ortoo killed -Modem none -ModemWasOff
$o.wasOffNothing = Get-OrtooStopSummary -Ortoo none -Modem none -ModemWasOff
$o.wasOffRunning = Get-OrtooStopSummary -Ortoo ctrlc -Modem ctrlc -ModemWasOff
$o.unreadOrtoo = Get-OrtooStopSummary -Ortoo ctrlc -Modem none -RunUnreadable
$o.unreadNothing = Get-OrtooStopSummary -Ortoo none -Modem none -RunUnreadable
$o.unreadWasOff = Get-OrtooStopSummary -Ortoo ctrlc -Modem none -ModemWasOff -RunUnreadable
$o.unreadBoth = Get-OrtooStopSummary -Ortoo ctrlc -Modem ctrlc -RunUnreadable
$o.box0 = Get-OrtooStopBoxText -Summary 'S.' -Code 0 -Details @('a', 'b') -LogPath 'C:\\d\\stop.log'
$o.box1 = Get-OrtooStopBoxText -Summary 'S.' -Code 1 -Details @('a', 'b') -LogPath 'C:\\d\\stop.log'
$o.box2 = Get-OrtooStopBoxText -Summary 'S.' -Code 2 -Details @('a') -LogPath ''
`);
    const all = ['both', 'ortoo', 'modem', 'nothing', 'modemForced', 'ortooForced', 'ortooForcedOnly', 'unreachable', 'stuck', 'leftover', 'failed', 'bundle', 'bundleNothing',
      'leftoverKilled', 'stuckKilled', 'failedKilled', 'exited', 'failedAfter', 'multiline'];
    // review 1: a modem ended by force is always said, whatever else went wrong (the installer's boxes show only this line).
    check(['leftoverKilled', 'stuckKilled', 'failedKilled'].every((k) => /^Ortoo could not be stopped: /.test(r[k] || '') && /modem had to be ended by force\. Check the radio is NOT transmitting\. .*unplug/.test(r[k] || '')),
      `a forced modem with another problem: both said, the PTT warning kept (${JSON.stringify([r.leftoverKilled, r.stuckKilled, r.failedKilled])})`);
    // review 2: a modem that exited after its Ctrl+C with an error code: no "released PTT".
    check(/^Ortoo stopped\. The modem ended with an error after its Ctrl\+C\. Check the radio is NOT transmitting\./.test(r.exited || '') && !/released PTT/.test(r.exited || ''),
      `the modem exited with an error code: no "released PTT", the check (${JSON.stringify(r.exited)})`);
    // review 8: Stop failing after both stopped: what happened is still said.
    check(/^Ortoo stopped\. The modem stopped and released PTT\. Stop then failed \(The file is in use\.\)\.$/.test(r.failedAfter || ''), `Stop failed after both stopped (${JSON.stringify(r.failedAfter)})`);
    // review 7: a multi-line error message still gives one line.
    check(r.multiline === 'Ortoo could not be stopped: Stop failed (first line second line).', `a multi-line error: one line (${JSON.stringify(r.multiline)})`);
    check(all.every((k) => typeof r[k] === 'string' && r[k] && !/[\r\n]/.test(r[k]) && /^[\x20-\x7e]+$/.test(r[k])), `each a single plain ASCII line (${JSON.stringify(all.map((k) => r[k]))})`);
    check(r.both === 'Ortoo stopped. The modem stopped and released PTT.', `both by Ctrl+C (${JSON.stringify(r.both)})`);
    // (0.1.9 part 2, item 1) run.json unreadable and no modem found: Stop cannot tell whether one still runs.
    const UNREAD = 'run.json could not be read, so Stop cannot tell whether the modem still runs: press Ctrl+C in the modem window.';
    check(r.unreadOrtoo === `Ortoo stopped. ${UNREAD}` && r.unreadWasOff === r.unreadOrtoo && r.unreadNothing === `Ortoo was not running. ${UNREAD}`,
      `run.json unreadable, no modem found: "... ${UNREAD}" (also with the modem-off mark) (${JSON.stringify([r.unreadOrtoo, r.unreadWasOff, r.unreadNothing])})`);
    check(r.unreadBoth === r.both, `run.json unreadable but the modem found and stopped: as usual (${JSON.stringify(r.unreadBoth)})`);
    check(r.ortoo === 'Ortoo stopped.', `only Ortoo running (${JSON.stringify(r.ortoo)})`);
    check(/^Ortoo was not running\. The modem stopped and released PTT\.$/.test(r.modem || ''), `only the modem running (${JSON.stringify(r.modem)})`);
    check(r.nothing === 'Ortoo was not running.', `nothing running (${JSON.stringify(r.nothing)})`);
    check(/^Ortoo stopped, but the modem had to be ended by force\. Check the radio is NOT transmitting\. CM108 \/ AIOC interface: unplug its USB plug to release PTT\.$/.test(r.modemForced || ''),
      `the modem forced: check the radio, unplug (${JSON.stringify(r.modemForced)})`);
    check(/^Ortoo had to be ended by force\b.*\. The modem stopped and released PTT\.$/.test(r.ortooForced || '') && /^Ortoo had to be ended by force\b[^]*\.$/.test(r.ortooForcedOnly || '') && !/PTT|radio/.test(r.ortooForcedOnly || ''),
      `Ortoo forced: said; the modem's own release still said; no PTT text without the modem (${JSON.stringify([r.ortooForced, r.ortooForcedOnly])})`);
    check(/^Ortoo could not be stopped: .*\. Press Ctrl\+C in the modem window\b/.test(r.unreachable || '') && !/released PTT/.test(r.unreachable || ''), `the modem unreachable (${JSON.stringify(r.unreachable)})`);
    check(/^Ortoo could not be stopped: .*\. Press Ctrl\+C in its window\./.test(r.stuck || ''), `Ortoo still running after the force (${JSON.stringify(r.stuck)})`);
    check(/^Ortoo could not be stopped: .*still running.*Press Ctrl\+C in its window\./.test(r.leftover || ''), `one of this install still running (${JSON.stringify(r.leftover)})`);
    check(/^Ortoo could not be stopped: Stop failed \(Access is denied\.\)\./.test(r.failed || ''), `Stop itself failed (${JSON.stringify(r.failed)})`);
    check((r.bundle || '').startsWith(`${r.both} `) && /USB-stick bundle's Ortoo .*not stopped/.test(r.bundle || '') && /USB-stick bundle/.test(r.bundleNothing || ''),
      `the bundle: a note after the headline (${JSON.stringify([r.bundle, r.bundleNothing])})`);
    // (Modem off V1) Ortoo stopped while the modem was off (settings.json "modemOff", no modem found).
    check(r.wasOff === 'Ortoo stopped. The modem was off.', `the modem was off (${JSON.stringify(r.wasOff)})`);
    check(/^Ortoo had to be ended by force\b.*\. The modem was off\.$/.test(r.wasOffForced || ''), `Ortoo forced, the modem was off (${JSON.stringify(r.wasOffForced)})`);
    check(r.wasOffNothing === 'Ortoo was not running.' && r.wasOffRunning === r.both, `nothing stopped, or a modem found and stopped after all: as without the mark (${JSON.stringify([r.wasOffNothing, r.wasOffRunning])})`);
    check(r.box0 === 'S.', `the box, exit 0: the summary alone (${JSON.stringify(r.box0)})`);
    check(r.box1 === 'S.\r\n\r\na\r\nb\r\n\r\nDetails: C:\\d\\stop.log', `the box, exit 1: summary, blank, details, blank, "Details: <log>" (${JSON.stringify(r.box1)})`);
    check(r.box2 === 'S.\r\n\r\na', `the box without a log path: no "Details:" line (${JSON.stringify(r.box2)})`);
  });

  // ------------------------------------------------------------ Station Setup --

  await scenario('setup-devices', '"vardefm devices" parsed: this PC\'s triple duplicate once, order kept; CM108 lines with paths; "none found" / "cannot list" are not items; the PTT choices', async () => {
    const r = await common(`
$o.pc = ConvertFrom-OrtooDeviceList $env:OT_PC
$o.two = ConvertFrom-OrtooDeviceList $env:OT_TWO
$o.one = ConvertFrom-OrtooDeviceList $env:OT_ONE
$o.err = ConvertFrom-OrtooDeviceList $env:OT_ERR
$o.pcPtt = @(Get-OrtooPttChoices $o.pc)
$o.twoPtt = @(Get-OrtooPttChoices $o.two)
$o.onePtt = @(Get-OrtooPttChoices $o.one)
$o.text = @(foreach ($t in @($o.pcPtt[0].Text, $o.twoPtt[0].Text, 'vox  (the interface keys on audio)', '  rigctld:127.0.0.1:4532 ', 'cm108:3@\\\\?\\hid#vid_0d8c&pid_0012#7&1')) { ConvertFrom-OrtooPttText $t })
$o.pttOk = @(foreach ($p in 'rts:COM5', 'dtr:COM12', '-rts:COM5', 'vox', 'none', 'cm108', 'cm108:3', 'cm108@\\\\?\\hid#x', 'rigctld', 'rigctld:127.0.0.1:4532') { Test-OrtooPtt $p })
$o.pttBad = @(foreach ($p in '', 'COM5', 'rts:', 'cm108:x', 'push to talk') { Test-OrtooPtt $p })
$o.whyPc = Test-OrtooPtt 'foo' $o.pc
$o.whyOne = Test-OrtooPtt 'foo' $o.one
$o.whyTwo = Test-OrtooPtt 'foo' $o.two
$o.whyNone = Test-OrtooPtt 'foo'
$o.pttOkDev = @(foreach ($p in 'rts:COM5', 'vox', 'rigctld:127.0.0.1:4532') { Test-OrtooPtt $p $o.pc })
$bf = Join-Path $env:TEMP ('ot-bundle-' + $PID + '.ps1')
[IO.File]::WriteAllText($bf, ($env:OT_BUNDLE -replace "'rts:COMx'", "'foo'"))
$o.importNote = @((Import-OrtooBundleStation $bf $o.pc).Notes) -join ' | '
Remove-Item -LiteralPath $bf
`, { OT_PC: DEV_PC, OT_TWO: DEV_TWO_CM108, OT_ONE: DEV_ONE_CM108, OT_ERR: DEV_HID_ERROR, OT_BUNDLE: BUNDLE_TEMPLATE });
    // 2b-hand F2: the examples in a PTT refusal come from this PC's devices (COM1 here, not COM5).
    check(/e\.g\./.test(r.whyPc || '') && /rts:COM1/.test(r.whyPc || '') && /dtr:COM1/.test(r.whyPc || '') && !/COM5/.test(r.whyPc || '') && /vox/.test(r.whyPc || ''),
      `a PTT refusal on this PC gives its own examples, "e.g." kept: rts:COM1, dtr:COM1, vox; no COM5 (${JSON.stringify(r.whyPc)})`);
    check(/rts:<COM port>/.test(r.whyOne || '') && /\bcm108\b/.test(r.whyOne || '') && !/COM5/.test(r.whyOne || ''), `no serial port, one CM108: the form "rts:<COM port>" and "cm108"; no COM5 (${JSON.stringify(r.whyOne)})`);
    check(/cm108@<path>/.test(r.whyTwo || '') && !/hid#/.test(r.whyTwo || '') && !/COM5/.test(r.whyTwo || ''), `two CM108: the form "cm108@<path>", not the long paths (${JSON.stringify(r.whyTwo)})`);
    check(/e\.g\./.test(r.whyNone || '') && /rts:<COM port>/.test(r.whyNone || '') && !/COM5/.test(r.whyNone || ''), `without the devices: the forms only, "e.g." kept, no COM5 (${JSON.stringify(r.whyNone)})`);
    check(arr(r.pttOkDev).every((x) => x === ''), `with the devices given, the same values are accepted (rts:COM5 too: unplugged now is not invalid) (${JSON.stringify(r.pttOkDev)})`);
    check(/PTT from start-modem\.ps1: .*rts:COM1/.test(r.importNote || '') && !/COM5/.test(r.importNote || ''), `the import's PTT note gives this PC's examples (${JSON.stringify(r.importNote)})`);
    const pc = r.pc || {};
    check(JSON.stringify(arr(pc.In)) === JSON.stringify(['Microphone (C922 Pro Stream Webcam)', 'CABLE Output (VB-Audio Virtual Cable)']), `this PC: inputs as listed (${JSON.stringify(pc.In)})`);
    check(JSON.stringify(arr(pc.Out)) === JSON.stringify(['CABLE In 16ch (VB-Audio Virtual Cable)', 'VX2257 (4- NVIDIA High Definition Audio)', 'Realtek Digital Output (2- Realtek(R) Audio)',
      'CABLE Input (VB-Audio Virtual Cable)', 'Speakers (2- Realtek(R) Audio)']), `this PC: outputs once each, order kept ("VX2257" listed 3 times) (${JSON.stringify(pc.Out)})`);
    check(arr(pc.Cm108).length === 0 && JSON.stringify(arr(pc.Serial)) === '["COM1"]', `this PC: no CM108 ("none found" is not one), serial COM1 (${JSON.stringify(pc.Cm108)}, ${JSON.stringify(pc.Serial)})`);
    const two = r.two || {};
    check(JSON.stringify(arr(two.Cm108)) === JSON.stringify(['\\\\?\\hid#vid_0d8c&pid_0012&mi_03#7&1a2b3c&0&0000#{4d1e55b2-f16f-11cf-88cb-001111000030}', '\\\\?\\hid#vid_1209&pid_7388&mi_04#8&2b3c4d&0&0000#{4d1e55b2-f16f-11cf-88cb-001111000030}']),
      `two CM108 devices: their paths (${JSON.stringify(two.Cm108)})`);
    check(arr(two.Serial).length === 0 && arr(two.In).length === 1, `serial "none found": none; one input (${JSON.stringify(two.Serial)}, ${JSON.stringify(two.In)})`);
    check(arr((r.err || {}).Cm108).length === 0 && JSON.stringify(arr((r.err || {}).Serial)) === '["COM3"]', '"cannot list HID devices: ..." is not a device; the serial port after it is read');
    const vals = (l) => arr(l).map((c) => c.Value);
    check(JSON.stringify(vals(r.pcPtt)) === '["rts:COM1","dtr:COM1","vox"]', `this PC's PTT choices: rts / dtr per serial port, vox (${JSON.stringify(vals(r.pcPtt))})`);
    check(JSON.stringify(vals(r.onePtt)) === '["cm108","vox"]', `one CM108: plain "cm108" (${JSON.stringify(vals(r.onePtt))})`);
    const tw = arr(r.twoPtt);
    check(tw.length === 3 && tw[0].Value === `cm108@${arr(two.Cm108)[0]}` && tw[1].Value === `cm108@${arr(two.Cm108)[1]}` && /CM108 Audio Controller/.test(tw[0].Label) && /AIOC/.test(tw[1].Label) && tw[2].Value === 'vox',
      `two CM108: "cm108@<path>" each, labelled with the product (${JSON.stringify(tw.map((c) => c.Text))})`);
    check(/vox/.test((arr(r.pcPtt)[2] || {}).Label || '') && /audio/.test((arr(r.pcPtt)[2] || {}).Label || ''), 'vox labelled "the interface keys on audio"');
    check(JSON.stringify(arr(r.text)) === JSON.stringify(['rts:COM1', tw[0] && tw[0].Value, 'vox', 'rigctld:127.0.0.1:4532', 'cm108:3@\\\\?\\hid#vid_0d8c&pid_0012#7&1']), `a choice's text back to its value (${JSON.stringify(r.text)})`);
    check(arr(r.pttOk).every((x) => x === ''), `good PTT values accepted (${JSON.stringify(r.pttOk)})`);
    check(arr(r.pttBad).length === 5 && arr(r.pttBad).every((x) => x), `bad PTT values refused with a reason (${JSON.stringify(r.pttBad)})`);
  });

  await scenario('setup-port-names', 'Station Setup\'s PTT list names each COM port as Windows does: CP210x "Digirig and others", Bluetooth last "not a radio interface", no name = the bare label; a failed or hung query = no names, at once', async () => {
    const r = await common(`
$names = ConvertFrom-OrtooSerialNames ($env:OT_NAMES -split "\`n")
$o.names = @(foreach ($k in ($names.Keys | Sort-Object)) { [pscustomobject]@{ Port = $k; Name = $names[$k].Name; Bluetooth = $names[$k].Bluetooth } })
$dev = [pscustomobject]@{ In = @(); Out = @(); Cm108 = @(); Cm108Info = @(); Serial = @('COM9', 'COM5', 'COM12', 'COM7', 'COM8'); Error = $null }
$o.choices = @(Get-OrtooPttChoices $dev $names)
$o.bare = @(Get-OrtooPttChoices $dev)
$o.text = Get-OrtooSerialPortsText @('COM5', 'COM9', 'COM7') $names
$o.none = Get-OrtooSerialPortsText @() $names
$w = [Diagnostics.Stopwatch]::StartNew()
$o.thrown = @((Get-OrtooSerialNames -Query { throw 'WMI is broken' }).Keys).Count
$o.thrownMs = $w.ElapsedMilliseconds
$w.Restart()
$o.hung = @((Get-OrtooSerialNames -Query { Start-Sleep -Seconds 20; 'X (COM5)|USB' } -TimeoutMs 500).Keys).Count
$o.hungMs = $w.ElapsedMilliseconds
$o.given = (Get-OrtooSerialNames -Query { 'Silicon Labs CP210x USB to UART Bridge (COM5)|USB\\VID_10C4' })['COM5'].Name
$w.Restart()
$pc = Get-OrtooSerialNames
$o.pcMs = $w.ElapsedMilliseconds
$o.pc = @(foreach ($k in $pc.Keys) { "$k=$($pc[$k].Name)" })
`, { OT_NAMES: SERIAL_NAMES });
    const names = arr(r.names);
    const by = Object.fromEntries(names.map((n) => [n.Port, n]));
    check(JSON.stringify(names.map((n) => n.Port)) === JSON.stringify(['COM1', 'COM10', 'COM12', 'COM14', 'COM5', 'COM8', 'COM9']), `the fixture's COM ports, the line without one skipped (${JSON.stringify(names.map((n) => n.Port))})`);
    check(by.COM5 && by.COM5.Name === 'Silicon Labs CP210x USB to UART Bridge' && by.COM5.Bluetooth === false, `COM5: its name without " (COM5)", not Bluetooth (${JSON.stringify(by.COM5)})`);
    check(by.COM9 && by.COM9.Bluetooth === true && by.COM8 && by.COM8.Bluetooth === true && by.COM12 && by.COM12.Bluetooth === false,
      `Bluetooth: by its name (COM9) or by BTHENUM (COM8, "Serial Port Link"); a USB serial device is not (${JSON.stringify([by.COM9, by.COM8, by.COM12])})`);
    const ch = arr(r.choices);
    const lab = Object.fromEntries(ch.map((c) => [c.Value, c.Label]));
    check(JSON.stringify(ch.map((c) => c.Value)) === JSON.stringify(['rts:COM5', 'dtr:COM5', 'rts:COM12', 'dtr:COM12', 'rts:COM7', 'dtr:COM7', 'vox', 'rts:COM9', 'dtr:COM9', 'rts:COM8', 'dtr:COM8']),
      `the values as before, the Bluetooth ports last, after vox (${JSON.stringify(ch.map((c) => c.Value))})`);
    check(lab['rts:COM5'] === 'RTS on COM5: Silicon Labs CP210x USB to UART Bridge (Digirig and others)' && lab['dtr:COM5'] === 'DTR on COM5: Silicon Labs CP210x USB to UART Bridge',
      `a CP210x: its name, "(Digirig and others)" on RTS (${JSON.stringify([lab['rts:COM5'], lab['dtr:COM5']])})`);
    check(lab['rts:COM12'] === 'RTS on COM12: USB Serial Device' && !/Digirig/.test(lab['rts:COM12'] || ''), `another chip: its name only (${JSON.stringify(lab['rts:COM12'])})`);
    check(lab['rts:COM7'] === 'RTS on COM7' && lab['dtr:COM7'] === 'DTR on COM7', `no name: the bare label (${JSON.stringify([lab['rts:COM7'], lab['dtr:COM7']])})`);
    check(lab['rts:COM9'] === 'RTS on COM9: Standard Serial over Bluetooth link - not a radio interface' && /^DTR on COM8: Serial Port Link - not a radio interface$/.test(lab['dtr:COM8'] || ''),
      `Bluetooth: "- not a radio interface" (${JSON.stringify([lab['rts:COM9'], lab['dtr:COM8']])})`);
    check(ch.every((c) => c.Text === `${c.Value}   (${c.Label})`), 'each choice\'s text: the value, then the label in brackets (ConvertFrom-OrtooPttText reads the value back)');
    check(arr(r.bare).every((c) => !/Digirig|:\s/.test(c.Label) || c.Value === 'vox') && JSON.stringify(arr(r.bare).map((c) => c.Value)) === JSON.stringify(['rts:COM9', 'dtr:COM9', 'rts:COM5', 'dtr:COM5', 'rts:COM12', 'dtr:COM12', 'rts:COM7', 'dtr:COM7', 'rts:COM8', 'dtr:COM8', 'vox']),
      `without names: the bare labels, the order as listed (${JSON.stringify(arr(r.bare).map((c) => c.Label))})`);
    check(r.text === 'COM5 (Silicon Labs CP210x USB to UART Bridge), COM9 (Standard Serial over Bluetooth link - not a radio interface), COM7' && r.none === 'none',
      `the ports for Start's message (${JSON.stringify([r.text, r.none])})`);
    check(r.thrown === 0 && r.thrownMs < 3000, `a query that throws: no names (${r.thrown}, ${r.thrownMs} ms)`);
    check(r.hung === 0 && r.hungMs >= 400 && r.hungMs < 2500, `a query that hangs: no names after its timeout (500 ms: ${r.hungMs} ms)`);
    check(r.given === 'Silicon Labs CP210x USB to UART Bridge', `a query's lines parsed (${JSON.stringify(r.given)})`);
    check(typeof r.pcMs === 'number' && r.pcMs < 2900, `this PC's query (Win32_PnPEntity) answered before its 3 s timeout (${r.pcMs} ms: ${JSON.stringify(arr(r.pc))})`);
    const serial = thisPcDevices().serial;
    check(!serial.length || serial.some((p) => arr(r.pc).some((x) => x.startsWith(`${p}=`))), `a name for this PC's COM port(s) ${JSON.stringify(serial)} (review 3: a query that never answers would pass otherwise)`);
  });

  await scenario('setup-vox-hint', 'the vox hint ("Test PTT is off; use Test tone") at most once per dialog, however often PTT goes back to vox (2b-hand F3)', async () => {
    const r = await common(`
function Get-Hints([string[]]$Seq) {
  $shown = $false
  foreach ($p in $Seq) { $h = Get-OrtooPttHint $p $shown; if ($h) { $shown = $true }; [string]$h }
}
$o.a = @(Get-Hints @('vox', 'rts:COM1', 'vox', 'rts:COM1', 'vox', 'none', 'vox'))
$o.b = @(Get-Hints @('', 'rts:COM1', 'rts:COM', 'vox', 'rts:COM1', 'vox'))
$o.c = @(Get-Hints @('none', 'vox'))
$o.d = @(Get-Hints @('rts:COM1', 'cm108', 'rigctld:127.0.0.1:4532', ''))
$o.after = [string](Get-OrtooPttHint 'vox' $true)
`);
    const idx = (l) => arr(l).map((h, i) => (h ? i : -1)).filter((i) => i >= 0);
    check(JSON.stringify(idx(r.a)) === '[0]' && /Test PTT is off/.test(arr(r.a)[0] || '') && /Test tone/.test(arr(r.a)[0] || ''),
      `opened with vox, then rts / vox twice more and none: the hint once, at the start (${JSON.stringify(r.a)})`);
    check(JSON.stringify(idx(r.b)) === '[3]', `typed rts:COM1, then vox chosen: the hint once, at the first vox (${JSON.stringify(idx(r.b))})`);
    check(JSON.stringify(idx(r.c)) === '[0]', `none counts as vox: once (${JSON.stringify(idx(r.c))})`);
    check(idx(r.d).length === 0, `never vox / none: no hint (${JSON.stringify(r.d)})`);
    check(r.after === '', `already shown: no hint (${JSON.stringify(r.after)})`);
    const setup = readText(path.join(REPO, 'bin', 'ortoo-setup.ps1')) || '';
    check(/Get-OrtooPttHint/.test(setup) && /voxHintShown/.test(setup) && !/wasVox/.test(setup), 'ortoo-setup.ps1 uses Get-OrtooPttHint with $script:voxHintShown (wasVox gone)');
  });

  await scenario('setup-resolve','a partial device name resolved to the ONE full listed name it matches (vardefm\'s rule: exact, else a unique part); ambiguous or none: empty, with the reason', async () => {
    const r = await common(`
$d = ConvertFrom-OrtooDeviceList $env:OT_PC
$o.r = @(
  (Resolve-OrtooDeviceName 'microphone (c922 pro stream webcam)' $d.In),
  (Resolve-OrtooDeviceName 'C922' $d.In),
  (Resolve-OrtooDeviceName 'VX2257' $d.Out),
  (Resolve-OrtooDeviceName 'CABLE In' $d.Out),
  (Resolve-OrtooDeviceName 'USB Audio' $d.In),
  (Resolve-OrtooDeviceName '' $d.In),
  (Resolve-OrtooDeviceName 'Speakers (3- Realtek(R) Audio)' $d.Out),
  (Resolve-OrtooDeviceName 'CABLE' @('CABLE Output (VB-Audio Virtual Cable)', 'Microphone (2- USB Audio Device)')))
`, { OT_PC: DEV_PC });
    const g = arr(r.r);
    out(`   ${JSON.stringify(g)}`);
    const is = (i, name, why) => g[i] && g[i].Name === name && (why ? why.test(g[i].Why || '') : !g[i].Why);
    check(is(0, 'Microphone (C922 Pro Stream Webcam)'), 'the full name in another case: the listed name');
    check(is(1, 'Microphone (C922 Pro Stream Webcam)'), '"C922": the one listed name containing it');
    check(is(2, 'VX2257 (4- NVIDIA High Definition Audio)'), '"VX2257" (listed 3 times, one name): that name');
    check(is(3, '', /CABLE In 16ch[\s\S]*CABLE Input|CABLE Input[\s\S]*CABLE In 16ch/), '"CABLE In": two names match: empty, the reason names both');
    check(is(4, '', /USB Audio/), '"USB Audio": no listed match: empty, the reason names it');
    check(is(5, ''), 'empty: empty, no reason');
    check(is(6, '', /Speakers \(2- Realtek\(R\) Audio\)/), 'a full name now listed with another "N- ": empty (not chosen for the operator), the reason names the new name');
    check(is(7, 'CABLE Output (VB-Audio Virtual Cable)'), 'a unique part in a short list: that name');
  });

  await scenario('setup-import', 'the import from the stick bundle\'s start-modem.ps1: its settings, partial names resolved; CHANGE_ME / COMx left empty; and what Setup opens with (station.json first)', async () => {
    const dir = freshDataDir('setup-import');
    const bundle = path.join(dir, 'OrtooBundle', 'start-modem.ps1');
    fs.mkdirSync(path.dirname(bundle), { recursive: true });
    const template = BUNDLE_TEMPLATE;
    const set = (t, name, v) => t.replace(new RegExp(`^(\\$${name}\\s*=\\s*)\\S+`, 'm'), (m, a) => `${a}${v}`);
    let edited = set(template, 'AudioIn', "'C922'");
    edited = set(edited, 'AudioOut', "'CABLE'");
    edited = set(edited, 'Ptt', "'rts:COM1'");
    edited = set(edited, 'TxDelay', "'0.3'");
    edited = set(edited, 'Mode', "'narrow'");
    edited = set(edited, 'CmdPort', '8302');
    edited = set(edited, 'KissPort', '8102');
    fs.writeFileSync(bundle, edited);
    const blank = path.join(dir, 'blank-start-modem.ps1');
    fs.writeFileSync(blank, template);
    const r = await common(`
$d = ConvertFrom-OrtooDeviceList $env:OT_PC
$o.edited = Import-OrtooBundleStation $env:OT_BUNDLE $d
$o.blank = Import-OrtooBundleStation $env:OT_BLANK $d
$o.none = $null -eq (Import-OrtooBundleStation (Join-Path $env:OT_DIR 'none.ps1') $d)
$p = Get-OrtooPaths
$o.fromBundle = Get-OrtooSetupValues $p $d $env:OT_BUNDLE
[IO.File]::WriteAllText($p.Settings, '{"callsign": "n3lo-7", "httpPort": 3541}')
[IO.File]::WriteAllText((Join-Path $p.DataDir 'station.json'), '{"version": 1, "audioIn": "c922", "audioOut": "CABLE Input (VB-Audio Virtual Cable)", "ptt": "dtr:COM1", "txDelay": 0.4}')
$o.fromStation = Get-OrtooSetupValues $p $d $env:OT_BUNDLE
[IO.File]::WriteAllText($p.Settings, '{"callsign": "N0CALL"}')
Remove-Item (Join-Path $p.DataDir 'station.json')
$o.nothing = Get-OrtooSetupValues $p $d (Join-Path $env:OT_DIR 'none.ps1')
`, { OT_PC: DEV_PC, OT_BUNDLE: bundle, OT_BLANK: blank, OT_DIR: dir, ORTOO_SETTINGS: path.join(dir, 'settings.json'), ORTOO_NODE: process.execPath });
    const e = (r.edited || {}).Values || {};
    out(`   edited: ${JSON.stringify(r.edited)}`);
    check(e.audioIn === 'Microphone (C922 Pro Stream Webcam)', `$AudioIn 'C922' -> the full listed name (${e.audioIn})`);
    check(e.audioOut === '' && arr(r.edited && r.edited.Notes).some((n) => /CABLE/.test(n) && /several|more than one/i.test(n)), `$AudioOut 'CABLE' (two outputs match): empty, the reason in Notes (${JSON.stringify(r.edited && r.edited.Notes)})`);
    check(e.ptt === 'rts:COM1' && Number(e.txDelay) === 0.3 && e.mode === 'narrow' && Number(e.cmdPort) === 8302 && Number(e.kissPort) === 8102, 'ptt, txDelay, mode, cmdPort, kissPort read');
    const b = (r.blank || {}).Values || {};
    out(`   blank: ${JSON.stringify(r.blank)}`);
    check(b.audioIn === '' && b.audioOut === '' && b.ptt === '' && arr(r.blank && r.blank.Notes).length >= 1, 'the unedited template (CHANGE_ME, rts:COMx): audio and PTT empty, said in Notes');
    check(r.none === true, 'no start-modem.ps1: nothing imported ($null)');
    const fb = r.fromBundle || {};
    check(fb.Source === 'bundle' && (fb.Values || {}).audioIn === 'Microphone (C922 Pro Stream Webcam)' && fb.Callsign === '', `no station.json: Setup opens with the bundle's values, call sign empty (no settings.json) (${fb.Source}, "${fb.Callsign}")`);
    const fs2 = r.fromStation || {};
    out(`   fromStation: ${JSON.stringify(fs2)}`);
    check(fs2.Source === 'station.json' && (fs2.Values || {}).audioIn === 'Microphone (C922 Pro Stream Webcam)' && (fs2.Values || {}).ptt === 'dtr:COM1' && Number((fs2.Values || {}).txDelay) === 0.4,
      'station.json there: Setup opens with ITS values (a partial name in it resolved too), not the bundle\'s');
    check(fs2.Callsign === 'N3LO-7', `call sign from settings.json, upper case (${fs2.Callsign})`);
    const nt = r.nothing || {};
    check(nt.Source === 'none' && nt.Callsign === '' && (nt.Values || {}).audioIn === '' && Number((nt.Values || {}).txDelay) === 0.25, `neither: blanks, txDelay 0.25, N0CALL shown empty (${nt.Source}, "${nt.Callsign}")`);
  });

  await scenario('setup-values-bt', 'the bundle\'s $Ptt on a port Windows names Bluetooth ("not a radio interface") is not taken: PTT empty, a note; a wired port is; Setup passes the port names (orange2 2)', async () => {
    const dir = freshDataDir('setup-values-bt');
    const set = (t, name, v) => t.replace(new RegExp(`^(\\$${name}\\s*=\\s*)\\S+`, 'm'), (m, a) => `${a}${v}`);
    const bt = path.join(dir, 'bt-start-modem.ps1');
    const wired = path.join(dir, 'wired-start-modem.ps1');
    fs.writeFileSync(bt, set(BUNDLE_TEMPLATE, 'Ptt', "'rts:COM9'"));
    fs.writeFileSync(wired, set(BUNDLE_TEMPLATE, 'Ptt', "'rts:COM1'"));
    const r = await common(`
$d = ConvertFrom-OrtooDeviceList $env:OT_PC
$d.Serial = @('COM1', 'COM9')
$names = ConvertFrom-OrtooSerialNames ($env:OT_NAMES -split "\`n")
$o.bt = Import-OrtooBundleStation $env:OT_BT $d $names
$o.wired = Import-OrtooBundleStation $env:OT_WIRED $d $names
$o.unnamed = Import-OrtooBundleStation $env:OT_BT $d
$p = Get-OrtooPaths
$o.setup = Get-OrtooSetupValues $p $d $env:OT_BT -Names $names
`, { OT_PC: DEV_PC, OT_BT: bt, OT_WIRED: wired, OT_NAMES: SERIAL_NAMES, ORTOO_SETTINGS: path.join(dir, 'settings.json'), ORTOO_NODE: process.execPath });
    const notes = (x) => arr(x && x.Notes).join(' | ');
    check(r.bt && r.bt.Values && r.bt.Values.ptt === '' && /COM9/.test(notes(r.bt)) && /Bluetooth/.test(notes(r.bt)) && /not a radio interface/.test(notes(r.bt)),
      `$Ptt rts:COM9, a Bluetooth port: not taken, the note says why (${JSON.stringify(r.bt && r.bt.Values && r.bt.Values.ptt)}; ${notes(r.bt)})`);
    check(r.wired && r.wired.Values && r.wired.Values.ptt === 'rts:COM1' && !/Bluetooth/.test(notes(r.wired)), `$Ptt rts:COM1 (a wired port): taken (${JSON.stringify(r.wired && r.wired.Values)})`);
    check(r.unnamed && r.unnamed.Values && r.unnamed.Values.ptt === 'rts:COM9', `no port names (WMI failed): kept, as before (${JSON.stringify(r.unnamed && r.unnamed.Values && r.unnamed.Values.ptt)})`);
    check(r.setup && r.setup.Source === 'bundle' && r.setup.Values.ptt === '' && /not a radio interface/.test(notes(r.setup)), `Get-OrtooSetupValues -Names: the same (${JSON.stringify(r.setup && r.setup.Values)})`);
    const src = (readText(path.join(REPO, 'bin', 'ortoo-setup.ps1')) || '').replace(/\r/g, '');
    check(/\$init = Get-OrtooSetupValues \$paths \$dev -Names \$names/.test(src), 'Setup passes the port names to Get-OrtooSetupValues');
  });

  await scenario('devices-usb-serial', 'a USB serial port as vardefm lists it ("COM3  USB 10c4:ea60 <product>"): the port name only, in Serial, the PTT choices and Start\'s port list (Go Box new7 A)', async () => {
    const r = await common(`
$d = ConvertFrom-OrtooDeviceList $env:OT_GOBOX
$names = ConvertFrom-OrtooSerialNames ($env:OT_NAMES -split "\`n")
$o.serial = @($d.Serial)
$o.choices = @(Get-OrtooPttChoices $d $names | ForEach-Object { [pscustomobject]@{ Value = $_.Value; Label = $_.Label } })
$o.text = Get-OrtooSerialPortsText @($d.Serial) $names
`, { OT_GOBOX: DEV_GOBOX, OT_NAMES: GOBOX_NAMES });
    check(JSON.stringify(arr(r.serial)) === '["COM3","COM6","COM1"]', `Serial: the port names, in the order listed (${JSON.stringify(r.serial)})`);
    const ch = arr(r.choices);
    const c3 = ch.find((c) => c.Value === 'rts:COM3');
    check(!!c3 && c3.Label === 'RTS on COM3: Silicon Labs CP210x USB to UART Bridge (Digirig and others)', `a PTT choice "rts:COM3", labelled with its Windows name and "(Digirig and others)" (${JSON.stringify(c3 || ch.map((c) => c.Value))})`);
    check(ch.length > 0 && ch.every((c) => !/\s/.test(c.Value)), `every choice's value is one word, as --ptt takes it (${JSON.stringify(ch.map((c) => c.Value))})`);
    check(r.text === 'COM3 (Silicon Labs CP210x USB to UART Bridge), COM6 (USB Serial Device), COM1 (Communications Port)', `Start's "COM ports now": each port with its Windows name (${JSON.stringify(r.text)})`);
  });

  await scenario('start-ptt-present', 'Test-OrtooStationDevices (Start\'s check, moved from ortoo-start.ps1): a PTT port that IS listed, also as a USB port, is not missing; one that is not, is (Go Box new7 A)', async () => {
    const r = await common(`
$g = ConvertFrom-OrtooDeviceList $env:OT_GOBOX
$pc = ConvertFrom-OrtooDeviceList $env:OT_PC
$st = [pscustomobject]@{ audioIn = 'Microphone (USB Audio Device)'; audioOut = 'Speakers (USB Audio Device)'; ptt = 'rts:COM3' }
$o.rts3 = Test-OrtooStationDevices $st $g
$st.ptt = 'RTS:com3'; $o.cased = Test-OrtooStationDevices $st $g
$st.ptt = 'dtr:COM6'; $o.dtr6 = Test-OrtooStationDevices $st $g
$st.ptt = '-rts:COM1'; $o.inv1 = Test-OrtooStationDevices $st $g
$st.ptt = 'rts:COM77'; $o.absent = Test-OrtooStationDevices $st $g
$st.ptt = 'vox'; $st.audioIn = 'Microphone (2- USB Audio Device)'; $st.audioOut = 'Speakers (Gone)'; $o.audio = Test-OrtooStationDevices $st $g
$o.pc = Test-OrtooStationDevices ([pscustomobject]@{ audioIn = 'CABLE Output (VB-Audio Virtual Cable)'; audioOut = 'CABLE Input (VB-Audio Virtual Cable)'; ptt = 'rts:COM1' }) $pc
$o.cm = Test-OrtooStationDevices ([pscustomobject]@{ audioIn = 'Microphone (USB Audio Device)'; audioOut = 'Speakers (USB Audio Device)'; ptt = 'cm108' }) $g
`, { OT_GOBOX: DEV_GOBOX, OT_PC: DEV_PC });
    const none = (x) => !!x && arr(x.Missing).length === 0 && arr(x.Renamed).length === 0 && x.PortMissing === false;
    check(none(r.rts3), `rts:COM3 with COM3 listed as a USB port: nothing missing (${JSON.stringify(r.rts3)})`);
    check(none(r.cased) && none(r.dtr6) && none(r.inv1), `"RTS:com3", dtr:COM6 (USB), -rts:COM1 (bare): nothing missing (${JSON.stringify([r.cased, r.dtr6, r.inv1])})`);
    check(!!r.absent && JSON.stringify(arr(r.absent.Missing)) === '["PTT port COM77"]' && r.absent.PortMissing === true, `rts:COM77: "PTT port COM77" missing, PortMissing (${JSON.stringify(r.absent)})`);
    const ren = r.audio && arr(r.audio.Renamed)[0];
    check(!!r.audio && JSON.stringify(arr(r.audio.Missing)) === '["audio output \'Speakers (Gone)\'"]' && !!ren && ren.Key === 'audioIn' && ren.Now === 'Microphone (USB Audio Device)' && r.audio.PortMissing === false,
      `audio as before: a gone output missing, an input renamed ("2- " prefix) (${JSON.stringify(r.audio)})`);
    check(none(r.pc), `a bare port list (this PC's COM1): rts:COM1 found as before (${JSON.stringify(r.pc)})`);
    check(!!r.cm && JSON.stringify(arr(r.cm.Missing)) === '["PTT interface (CM108)"]', `cm108 with none listed: missing as before (${JSON.stringify(r.cm)})`);
    const start = readText(START_PS1) || '';
    check(/Test-OrtooStationDevices \$Read\.Station \$dev/.test(start) && !/\$dev\.Serial \| Where-Object/.test(start), 'ortoo-start.ps1 checks the devices with Test-OrtooStationDevices (no comparison of its own)');
  });

  await scenario('setup-import-usb', 'the Go Box\'s start-modem.ps1 ($Ptt rts:COM3) with COM3 listed as a USB port: PTT taken, no "not listed now" note; Setup\'s PTT box preselects that one choice (Go Box new7 B)', async () => {
    const bundle = goboxBundle(freshDataDir('setup-import-usb'));
    const r = await common(`
$d = ConvertFrom-OrtooDeviceList $env:OT_GOBOX
$names = ConvertFrom-OrtooSerialNames ($env:OT_NAMES -split "\`n")
$imp = Import-OrtooBundleStation $env:OT_BUNDLE $d $names
$o.ptt = $imp.Values.ptt
$o.notes = @($imp.Notes)
$o.match = @(@(Get-OrtooPttChoices $d $names) | Where-Object { $_.Value -ieq [string]$imp.Values.ptt } | ForEach-Object { $_.Text })
`, { OT_GOBOX: DEV_GOBOX, OT_NAMES: GOBOX_NAMES, OT_BUNDLE: bundle });
    check(r.ptt === 'rts:COM3', `PTT from start-modem.ps1: rts:COM3 (${JSON.stringify(r.ptt)})`);
    check(!arr(r.notes).some((n) => /not listed now/.test(n)), `no "COM3 is not listed now" note (${JSON.stringify(r.notes)})`);
    check(arr(r.match).length === 1 && /^rts:COM3 /.test(arr(r.match)[0]), `Setup's PTT box (ortoo-setup.ps1: the choice whose Value is the PTT) finds exactly one (${JSON.stringify(r.match)})`);
  });

  await scenario('setup-import-digi', 'Station Setup opened from the Go Box\'s start-modem.ps1 (no station.json): Values has digi, and it is false, as from station.json and from blanks (Go Box new7 C)', async () => {
    const dir = freshDataDir('setup-import-digi');
    const r = await common(`
$d = ConvertFrom-OrtooDeviceList $env:OT_GOBOX
$names = ConvertFrom-OrtooSerialNames ($env:OT_NAMES -split "\`n")
$p = Get-OrtooPaths
$v = Get-OrtooSetupValues $p $d $env:OT_BUNDLE -Names $names
$o.source = $v.Source
$o.first = @($v.Notes)[0]
$o.hasDigi = $v.Values.Contains('digi')
$o.digi = $v.Values['digi']
$b = Get-OrtooSetupValues $p $d (Join-Path $env:OT_DIR 'none.ps1')
$o.blankDigi = $b.Values.Contains('digi') -and $b.Values['digi'] -eq $true
`, { OT_GOBOX: DEV_GOBOX, OT_NAMES: GOBOX_NAMES, OT_BUNDLE: goboxBundle(dir), OT_DIR: dir, ORTOO_SETTINGS: path.join(dir, 'settings.json'), ORTOO_NODE: process.execPath });
    check(r.source === 'bundle' && /^Read from .*start-modem\.ps1/.test(r.first || ''), `opened from the import, as on the Go Box ("Read from ..."; ${JSON.stringify([r.source, r.first])})`);
    check(r.hasDigi === true && r.digi === false, `Values.digi is there and false (${JSON.stringify([r.hasDigi, r.digi])})`);
    check(r.blankDigi === true, 'blanks (no bundle either: a new station): digi true (p014 a)');
  });

  await scenario('setup-save-bt', 'Save with the PTT on a Bluetooth port asks "PTT: <label>. This port is not a radio interface. Save anyway?", default No (orange2 2)', async () => {
    const r = await common(`
$names = ConvertFrom-OrtooSerialNames ($env:OT_NAMES -split "\`n")
$o.rts = Get-OrtooPttBluetoothQuestion 'rts:COM9' $names 'RTS on COM9: Standard Serial over Bluetooth link - not a radio interface'
$o.dtr = Get-OrtooPttBluetoothQuestion 'dtr:COM8' $names 'DTR on COM8'
$o.inv = Get-OrtooPttBluetoothQuestion '-rts:com9' $names '-rts:com9'
$o.wired = Get-OrtooPttBluetoothQuestion 'rts:COM5' $names 'RTS on COM5'
$o.vox = Get-OrtooPttBluetoothQuestion 'vox' $names 'vox'
$o.cm = Get-OrtooPttBluetoothQuestion 'cm108' $names 'cm108'
$o.none = Get-OrtooPttBluetoothQuestion 'rts:COM9' @{} 'rts:COM9'
$o.nul = Get-OrtooPttBluetoothQuestion 'rts:COM9' $null 'rts:COM9'
`, { OT_NAMES: SERIAL_NAMES });
    check(r.rts === 'PTT: RTS on COM9: Standard Serial over Bluetooth link - not a radio interface. This port is not a radio interface. Save anyway?', `rts on a Bluetooth port: the question (${JSON.stringify(r.rts)})`);
    check(r.dtr === 'PTT: DTR on COM8. This port is not a radio interface. Save anyway?' && /^PTT: -rts:com9\. This port/.test(r.inv || ''), `dtr, and an inverted lower-case one, too (${JSON.stringify([r.dtr, r.inv])})`);
    check([r.wired, r.vox, r.cm, r.none, r.nul].every((x) => x === ''), `a wired port, vox, cm108, no names: no question (${JSON.stringify([r.wired, r.vox, r.cm, r.none, r.nul])})`);
    const src = (readText(path.join(REPO, 'bin', 'ortoo-setup.ps1')) || '').replace(/\r/g, '');
    const save = (src.match(/function Save-Station \{[\s\S]*?\n    \}/) || [''])[0];
    const q = save.split('\n').find((l) => /Get-OrtooPttBluetoothQuestion/.test(l)) || '';
    check(/Get-OrtooPttBluetoothQuestion \$ptt \$script:names \$pttBox\.Text/.test(q), `Save-Station asks it (${q.trim() || 'not found'})`);
    const ask = save.split('\n').find((l) => /Show-Box \$btq/.test(l)) || '';
    check(/Show-Box \$btq 'YesNo' 'Warning' 'Button2'\) -ne 'Yes'\) \{ \$pttBox\.Focus\(\); return \}/.test(ask), `Yes/No, No by default (Button2), anything but Yes returns to the PTT box (${ask.trim() || 'not found'})`);
    check(save.indexOf('Get-OrtooPttBluetoothQuestion') > save.indexOf('Test-OrtooPtt') && save.indexOf('Get-OrtooPttBluetoothQuestion') < save.indexOf('$values.ptt = $ptt'), 'asked after the PTT is checked, before it is taken');
    const sb = (src.match(/function Show-Box[\s\S]*?\n\}/) || [''])[0];
    check(/\[string\]\$Default = 'Button1'/.test(sb) && (sb.match(/\$Icon, \$Default\)/g) || []).length === 2, `Show-Box takes the default button and passes it to both MessageBox.Show calls (${sb ? 'found' : 'not found'})`);
  });

  await scenario('setup-digi', 'the Digipeater checkbox: opened from station.json, saved as "digi"; a call sign the modem does not take refused; with vox a question, default No', async () => {
    const dir = freshDataDir('setup-digi');
    const r = await common(`
$o.vox = Get-OrtooDigiVoxQuestion 'vox'
$o.lines = @('rts:COM5', '-dtr:COM3', 'cm108', 'rigctld:127.0.0.1:4532' | ForEach-Object { Get-OrtooDigiVoxQuestion $_ })
$o.bad = Get-OrtooSetupDigiProblem 'n3lo-20'
$o.good = @('N3LO-7', 'N3LO', 'N3LO-15' | ForEach-Object { Get-OrtooSetupDigiProblem $_ })
$o.info = Get-OrtooDigiInfo 'n3lo-7'
$p = Get-OrtooPaths
$d = ConvertFrom-OrtooDeviceList $env:OT_PC
$base = '"version": 1, "audioIn": "CABLE Output (VB-Audio Virtual Cable)", "audioOut": "CABLE Input (VB-Audio Virtual Cable)", "ptt": "vox"'
[IO.File]::WriteAllText((Join-Path $p.DataDir 'station.json'), "{$base, \`"digi\`": true}")
$o.on = (Get-OrtooSetupValues $p $d (Join-Path $env:OT_DIR 'none.ps1')).Values.digi
[IO.File]::WriteAllText((Join-Path $p.DataDir 'station.json'), "{$base, \`"digi\`": false}")
$o.off = (Get-OrtooSetupValues $p $d (Join-Path $env:OT_DIR 'none.ps1')).Values.digi
[IO.File]::WriteAllText((Join-Path $p.DataDir 'station.json'), "{$base}")
$o.absent = (Get-OrtooSetupValues $p $d (Join-Path $env:OT_DIR 'none.ps1')).Values.digi
# (p014 a review) a station.json that is there but not readable as an object: an existing station, off
[IO.File]::WriteAllText((Join-Path $p.DataDir 'station.json'), '[]')
$o.notObject = (Get-OrtooSetupValues $p $d (Join-Path $env:OT_DIR 'none.ps1')).Values.digi
[IO.File]::WriteAllText((Join-Path $p.DataDir 'station.json'), '')
$o.empty = (Get-OrtooSetupValues $p $d (Join-Path $env:OT_DIR 'none.ps1')).Values.digi
Remove-Item (Join-Path $p.DataDir 'station.json')
$o.blank = (Get-OrtooSetupValues $p $d (Join-Path $env:OT_DIR 'none.ps1')).Values.digi
`, { OT_PC: DEV_PC, OT_DIR: dir, ORTOO_SETTINGS: path.join(dir, 'settings.json'), ORTOO_NODE: process.execPath });
    check(r.vox === 'Digipeater with VOX: the modem repeats 0.2 s after each burst ends, and a VOX that is slow to key up, or still keyed from the last burst (its hang time), spoils the repeats. A PTT line (RTS, DTR or CM108) is better for a digipeater. Save anyway?',
      `vox: the question (${JSON.stringify(r.vox)})`);
    check(arr(r.lines).length === 4 && arr(r.lines).every((x) => x === ''), `a PTT line (rts, -dtr, cm108, rigctld): no question (${JSON.stringify(r.lines)})`);
    check(r.bad === "Digipeater: the modem takes a digipeater's call sign with no SSID or with -1 to -15, not N3LO-20. Change the call sign, or untick Digipeater.", `-20: refused (${JSON.stringify(r.bad)})`);
    check(arr(r.good).length === 3 && arr(r.good).every((x) => x === ''), `N3LO-7, N3LO, N3LO-15: taken (${JSON.stringify(r.good)})`);
    check(r.info === 'Digipeater: the modem repeats the sessions other stations route through N3LO-7 (Connect ... Via N3LO-7). Ortoo works as before. Use a PTT line, not VOX.', `the info line (${JSON.stringify(r.info)})`);
    check(r.on === true && r.off === false, `Setup opens with station.json's digi, true or false (${JSON.stringify([r.on, r.off])})`);
    check(r.absent === false, `a station.json without "digi" (an existing station): off, not turned into a digipeater (${JSON.stringify(r.absent)})`);
    check(r.blank === true, `no station.json (a new station): on (p014 a) (${JSON.stringify(r.blank)})`);
    check(r.notObject === false && r.empty === false, `a station.json that is there but not an object ([], empty): off, it is an existing station (${JSON.stringify([r.notObject, r.empty])})`);
    const src = (readText(path.join(REPO, 'bin', 'ortoo-setup.ps1')) || '').replace(/\r/g, '');
    check(/\$digiBox = New-Object Windows\.Forms\.CheckBox\n/.test(src) && /\$digiBox\.Text = 'Digipeater: repeat for other stations'\n/.test(src) && /\$digiBox\.Checked = \[bool\]\$init\.Values\.digi\n/.test(src),
      'the checkbox: "Digipeater: repeat for other stations", checked from what Setup opens with');
    // (p015 C) ticked, unticked and the call typed: Update-DigiInfo (Set-OrtooDigiInfoLine), not Add-Info.
    check(/\$digiBox\.Add_CheckedChanged\(\{ Update-DigiInfo \}\)/.test(src) && /\$call\.Add_TextChanged\(\{ if \(\$digiBox\.Checked\) \{ Update-DigiInfo \} \}\)/.test(src)
      && /Set-OrtooDigiInfoLine \$info\.Text \$call\.Text \$digiBox\.Checked/.test(src) && !/Add-Info \(Get-OrtooDigiInfo/.test(src), 'the info line: Update-DigiInfo on a tick, an untick and the call typed (one line, the call in the box)');
    // (p014 a review) a new station opens ticked: the info line shows at once, after the notes
    const iNotes = src.indexOf('foreach ($n in @($init.Notes)) { Add-Info $n }');
    const iOpen = src.indexOf('    Update-DigiInfo\n');
    check(iNotes > 0 && iOpen > iNotes && iOpen - iNotes < 400, `opened ticked: the info line at once, after the notes (${iNotes}, ${iOpen})`);
    const save = (src.match(/function Save-Station \{[\s\S]*?\n    \}/) || [''])[0];
    const lines = save.split('\n');
    const at = (re) => lines.findIndex((l) => re.test(l));
    const iBad = at(/\$bad = if \(\$digiBox\.Checked\) \{ Get-OrtooSetupDigiProblem \$call\.Text \} else \{ '' \}/);
    const iBadBox = iBad > 0 && /if \(\$bad\) \{ \$null = Show-Box \$bad; \$call\.Focus\(\); return \}/.test(lines[iBad + 1]) ? iBad + 1 : -1;
    const iVox = at(/\$dvq = if \(\$digiBox\.Checked\) \{ Get-OrtooDigiVoxQuestion \$ptt \} else \{ '' \}/);
    const iVoxBox = at(/if \(\$dvq -and \(Show-Box \$dvq 'YesNo' 'Warning' 'Button2'\) -ne 'Yes'\) \{ \$pttBox\.Focus\(\); return \}/);
    const iSet = at(/\$values\.digi = \[bool\]\$digiBox\.Checked/);
    const iPtt = at(/\$bad = Test-OrtooPtt \$ptt/);
    const iSave = at(/\$e = Save-OrtooStation \$paths \$values/);
    out(`   Save-Station lines: bad ${iBad}/${iBadBox}, vox ${iVox}/${iVoxBox}, set ${iSet}, ptt ${iPtt}, save ${iSave}`);
    check(iBad > 0 && iBadBox === iBad + 1, 'Save refuses a call sign the modem does not take while Digipeater is ticked (back to the call sign)');
    check(iVox > iPtt && iVoxBox === iVox + 1, 'Save asks the vox question after the PTT is checked: Yes/No, No by default, anything but Yes back to the PTT');
    check(iSet > 0 && iSet < iSave, 'Save writes "digi" with the other values');
  });

  await scenario('setup-wheel', 'the mouse wheel over a closed list or the TX delay box does nothing (Set-OrtooNoWheel); keys still work, an open list still scrolls; Setup uses it on its five boxes (orange2 2)', async () => {
    // A real form (off screen); the wheel sent as Windows does, to the control under the pointer and its children.
    const r = await common(`
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
Add-Type @'
using System; using System.Collections.Generic; using System.Runtime.InteropServices;
public static class OtW {
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumChildWindows(IntPtr p, EnumProc f, IntPtr l);
  [DllImport("user32.dll")] public static extern IntPtr SendMessage(IntPtr h, int m, IntPtr w, IntPtr l);
  public static List<IntPtr> All(IntPtr h) { var l = new List<IntPtr>(); l.Add(h); EnumChildWindows(h, (c, x) => { l.Add(c); return true; }, IntPtr.Zero); return l; }
}
'@
$f = New-Object Windows.Forms.Form
$f.ShowInTaskbar = $false; $f.StartPosition = 'Manual'; $f.Location = New-Object Drawing.Point -3000, -3000
$mk = {
    param($style)
    $b = New-Object Windows.Forms.ComboBox; $b.DropDownStyle = $style
    foreach ($i in 'RTS on COM10: Standard Serial over Bluetooth link - not a radio interface', 'DTR on COM10', 'vox') { [void]$b.Items.Add($i) }
    $f.Controls.Add($b); $b
}
$cb = & $mk 'DropDown'; $cb.Text = ''
$cl = & $mk 'DropDownList'; $cl.SelectedIndex = 1
$nud = New-Object Windows.Forms.NumericUpDown; $nud.DecimalPlaces = 2; $nud.Increment = [decimal]0.05; $nud.Maximum = [decimal]5; $nud.Value = [decimal]0.25; $f.Controls.Add($nud)
$cbFree = & $mk 'DropDown'; $cbFree.Text = ''
$nudFree = New-Object Windows.Forms.NumericUpDown; $nudFree.DecimalPlaces = 2; $nudFree.Increment = [decimal]0.05; $nudFree.Maximum = [decimal]5; $nudFree.Value = [decimal]0.25; $f.Controls.Add($nudFree)
Set-OrtooNoWheel @($cb, $cl, $nud)
$f.Show(); [Windows.Forms.Application]::DoEvents()
$wheel = {
    param($c, [int]$delta)
    $w = [IntPtr]([int64](($delta -band 0xFFFF) -shl 16))
    foreach ($h in [OtW]::All($c.Handle)) { [void][OtW]::SendMessage($h, 0x020A, $w, [IntPtr]::Zero); [Windows.Forms.Application]::DoEvents() }
}
foreach ($c in $cb, $cl, $nud, $cbFree, $nudFree) { & $wheel $c -120; & $wheel $c -120 }
$o.cb = @($cb.Text, $cb.SelectedIndex)
$o.cl = $cl.SelectedIndex
$o.nud = [string]$nud.Value
$o.cbFree = @($cbFree.Text, $cbFree.SelectedIndex)
$o.nudFree = [string]$nudFree.Value
# Keys: the Up arrow in the TX delay box's text part.
$edit = @($nud.Controls | Where-Object { $_ -is [Windows.Forms.TextBox] })[0]
[void][OtW]::SendMessage($edit.Handle, 0x0100, [IntPtr]0x26, [IntPtr]::Zero); [Windows.Forms.Application]::DoEvents()
$o.nudUp = [string]$nud.Value
# An open list: the wheel goes through.
$before = [OrtooNoWheel]::Passed
$cb.DroppedDown = $true; [Windows.Forms.Application]::DoEvents()
& $wheel $cb -120
$o.passedOpen = [OrtooNoWheel]::Passed - $before
$cb.DroppedDown = $false
$f.Close(); $f.Dispose()
`);
    out(`   wheel: ${JSON.stringify(r)}`);
    check(arr(r.cbFree)[1] >= 0 && r.nudFree !== '0.25', `without it the wheel changes a list and the TX delay box (the test sends it as Windows does) (${JSON.stringify([r.cbFree, r.nudFree])})`);
    check(arr(r.cb)[0] === '' && arr(r.cb)[1] === -1, `a closed list (DropDown, empty): still empty, nothing selected (${JSON.stringify(r.cb)})`);
    check(r.cl === 1, `a DropDownList: still its item (${r.cl})`);
    check(r.nud === '0.25', `TX delay: still 0.25 (${r.nud})`);
    check(r.nudUp === '0.30', `the Up arrow still changes TX delay (${r.nudUp})`);
    check(r.passedOpen > 0, `an open list gets the wheel (${r.passedOpen} passed)`);
    const src = (readText(path.join(REPO, 'bin', 'ortoo-setup.ps1')) || '').replace(/\r/g, '');
    check(/Set-OrtooNoWheel @\(\$inBox, \$outBox, \$pttBox, \$delay, \$toneLen\)/.test(src), 'Setup: Set-OrtooNoWheel on PTT, both audio boxes, TX delay and the tone length');
  });

  await scenario('setup-dropdown-width', 'Station Setup\'s lists open as wide as their longest item (the box\'s width at least, the screen at most): Get-OrtooDropDownWidth, Set-OrtooDropDownWidth on the PTT and audio boxes (orange2 3)', async () => {
    const r = await common(`
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
$font = New-Object Drawing.Font 'Segoe UI', 9
$long = 'RTS on COM10: Standard Serial over Bluetooth link - not a radio interface'
$o.textW = [Windows.Forms.TextRenderer]::MeasureText($long, $font).Width
$o.sb = [Windows.Forms.SystemInformation]::VerticalScrollBarWidth
$o.long = Get-OrtooDropDownWidth @('vox', $long) $font 200 2000
$o.short = Get-OrtooDropDownWidth @('vox', 'cm108') $font 200 2000
$o.capped = Get-OrtooDropDownWidth @($long) $font 200 300
$o.empty = Get-OrtooDropDownWidth @() $font 200 2000
$b = New-Object Windows.Forms.ComboBox
$b.Font = $font; $b.Width = 220
foreach ($i in 'vox', $long) { [void]$b.Items.Add($i) }
Set-OrtooDropDownWidth $b
$o.box = @($b.Width, $b.DropDownWidth)
$o.screen = [Windows.Forms.Screen]::PrimaryScreen.WorkingArea.Width
`);
    out(`   widths: ${JSON.stringify(r)}`);
    check(r.long >= r.textW + r.sb && r.long < r.textW + r.sb + 40, `a long item: its text width + the scrollbar (${r.long} for text ${r.textW} + ${r.sb})`);
    check(r.short === 200 && r.empty === 200, `short items, none: the box's width (${r.short}, ${r.empty})`);
    check(r.capped === 300, `capped at the most (${r.capped})`);
    const box = arr(r.box);
    check(box[1] > box[0] && box[1] >= r.textW && box[1] <= r.screen, `Set-OrtooDropDownWidth: the list wider than the box, within the screen (${JSON.stringify(box)})`);
    const src = (readText(path.join(REPO, 'bin', 'ortoo-setup.ps1')) || '').replace(/\r/g, '');
    const fill = (src.match(/function Fill-Devices \{[\s\S]*?\n    \}/) || [''])[0];
    check(/foreach \(\$b in \$inBox, \$outBox, \$pttBox\) \{ Set-OrtooDropDownWidth \$b \}/.test(fill), `Fill-Devices (and so Refresh devices) sets it on the PTT and both audio boxes (${fill ? 'found' : 'not found'})`);
  });

  await scenario('setup-station', 'station.json saved by Setup (through node): the page\'s four values set, every hand-edited key kept; a new file complete; unicode names; no BOM', async () => {
    const dir = freshDataDir('setup-station');
    const file = path.join(dir, 'station.json');
    const hand = {
      version: 1, audioIn: 'old in', audioOut: 'old out', ptt: 'vox', txDelay: 0.25, mode: 'wide', cmdPort: 8302, kissPort: 'off',
      txGain: 0.8, extraArgs: ['--digi', 'N3LO-7'], note: 'käsin lisätty – ääni', extra: { list: [1], empty: [] },
    };
    fs.writeFileSync(file, `\uFEFF${JSON.stringify(hand, null, 4)}`);
    const page = { audioIn: 'Mikrofoni (USB-äänilaite)', audioOut: 'Kaiuttimet (2- USB-äänilaite) "x" \\', ptt: 'cm108@\\\\?\\hid#vid_0d8c', txDelay: 0.35 };
    const r = await common(`
$p = Get-OrtooPaths
$v = [ordered]@{ audioIn = $env:OT_IN; audioOut = $env:OT_OUT; ptt = $env:OT_PTT; txDelay = 0.35 }
$o.saved = Save-OrtooStation $p $v
$o.read = (Read-OrtooStation $p).Error
Remove-Item (Join-Path $p.DataDir 'station.json')
$o.fresh = Save-OrtooStation $p ([ordered]@{ audioIn = 'a'; audioOut = 'b'; ptt = 'rts:COM1'; txDelay = 0.3; mode = 'narrow'; cmdPort = 8302; kissPort = 8102 })
$o.freshText = [IO.File]::ReadAllText((Join-Path $p.DataDir 'station.json'))
$o.freshRead = (Read-OrtooStation $p).Error
[IO.File]::WriteAllText((Join-Path $p.DataDir 'station.json'), '{"audioIn": ')
$o.broken = Save-OrtooStation $p $v
$o.brokenText = [IO.File]::ReadAllText((Join-Path $p.DataDir 'station.json'))
`, { OT_IN: page.audioIn, OT_OUT: page.audioOut, OT_PTT: page.ptt, ORTOO_SETTINGS: path.join(dir, 'settings.json'), ORTOO_NODE: process.execPath });
    check(r.saved === '', `saved (${JSON.stringify(r.saved)})`);
    // The saved file is gone by now (the script went on): check the first save through the fresh run below.
    check(r.read === null, `Read-OrtooStation accepts the saved file (${JSON.stringify(r.read)})`);
    const fresh = (() => { try { return JSON.parse(r.freshText); } catch { return null; } })();
    check(fresh && JSON.stringify(Object.keys(fresh)) === JSON.stringify(['version', 'audioIn', 'audioOut', 'ptt', 'txDelay', 'mode', 'cmdPort', 'kissPort', 'digi', 'txGain', 'extraArgs']),
      `a new station.json: every key, in order (${fresh ? Object.keys(fresh).join(', ') : r.freshText})`);
    check(fresh && fresh.version === 1 && fresh.cmdPort === 8302 && fresh.kissPort === 8102 && fresh.digi === false && fresh.txGain === null && Array.isArray(fresh.extraArgs) && fresh.extraArgs.length === 0 && fresh.txDelay === 0.3,
      'its values: the given ones, digi false, txGain null, extraArgs []');
    check(r.freshRead === null, `Read-OrtooStation accepts it (${JSON.stringify(r.freshRead)})`);
    check(r.broken && /station\.json/.test(r.broken) && r.brokenText === '{"audioIn": ', `a station.json that is not JSON: not overwritten, the reason given (${JSON.stringify(r.broken)})`);
    // The round trip itself, on its own file (kept this time).
    fs.writeFileSync(file, `\uFEFF${JSON.stringify(hand, null, 4)}`);
    const r2 = await common(`
$o.saved = Save-OrtooStation (Get-OrtooPaths) ([ordered]@{ audioIn = $env:OT_IN; audioOut = $env:OT_OUT; ptt = $env:OT_PTT; txDelay = 0.35 })
`, { OT_IN: page.audioIn, OT_OUT: page.audioOut, OT_PTT: page.ptt, ORTOO_SETTINGS: path.join(dir, 'settings.json'), ORTOO_NODE: process.execPath });
    const bytes = fs.readFileSync(file);
    let got = null;
    try { got = JSON.parse(bytes.toString('utf8')); } catch { /* below */ }
    check(r2.saved === '' && got, `saved again (${JSON.stringify(r2.saved)})`);
    check(bytes[0] !== 0xEF && bytes.toString('utf8').endsWith('\n'), 'UTF-8 without a BOM, ending in a newline');
    check(got && JSON.stringify(got) === JSON.stringify({ ...hand, ...page }), `the four set (unicode, quotes and backslashes intact), every other key as it was, order kept (${JSON.stringify(got)})`);
  });

  await scenario('setup-settings', 'the call sign saved into settings.json through node: only "callsign" changes (one-element and empty arrays, unicode kept; a BOM file read); a bad call refused, the file untouched', async () => {
    const dir = freshDataDir('setup-settings');
    const file = path.join(dir, 'settings.json');
    const s = {
      callsign: 'N0CALL', httpPort: 3541, recentPaths: [{ target: 'K1ABC', vias: ['W1AW-7'] }], recentSendTo: [], broadcastVias: [], ortooPeers: ['N3LO'],
      downloadDir: 'C:\\Users\\Jösse\\Vastaanotetut – ääni', fontSize: 16, deliveriesWidthPct: null, nested: { a: [[]], b: {} }, quote: 'say "hi"\\',
    };
    const original = `\uFEFF${JSON.stringify(s, null, 2)}\r\n`;
    fs.writeFileSync(file, original);
    const env = { ORTOO_SETTINGS: file, ORTOO_NODE: process.execPath };
    const r = await common(`
$p = Get-OrtooPaths
$o.bad = @(foreach ($c in 'N0CALL', 'n0call', 'K1', 'K1ABC/P', 'K1ABCDEFG', '', 'K1ABC-123') { Set-OrtooCallsign $p $c })
$o.checks = @(foreach ($c in 'k1abc', ' N3LO-7 ', 'AB1CD-15') { Test-OrtooCallsign $c })
`, env);
    check(arr(r.bad).length === 7 && arr(r.bad).every((x) => x), `N0CALL, K1, K1ABC/P, too long, empty, -123: each refused with a reason (${JSON.stringify(r.bad)})`);
    check(fs.readFileSync(file, 'utf8') === original, 'after the refusals the file is byte for byte as it was');
    check(arr(r.checks).length === 3 && arr(r.checks).every((x) => x === ''), `k1abc, " N3LO-7 ", AB1CD-15 accepted (${JSON.stringify(r.checks)})`);
    const r2 = await common('$o.set = Set-OrtooCallsign (Get-OrtooPaths) \' k1abc-7 \'', env);
    const bytes = fs.readFileSync(file);
    let got = null;
    try { got = JSON.parse(bytes.toString('utf8')); } catch { /* below */ }
    check(r2.set === '' && got && got.callsign === 'K1ABC-7', `saved, upper case, trimmed (${JSON.stringify(r2.set)}, ${got && got.callsign})`);
    check(got && JSON.stringify(got) === JSON.stringify({ ...s, callsign: 'K1ABC-7' }), `every other key as it was (one-element arrays, [], {}, null, unicode, quotes) (${JSON.stringify(got)})`);
    check(bytes[0] !== 0xEF && bytes.toString('utf8') === `${JSON.stringify({ ...s, callsign: 'K1ABC-7' }, null, 2)}\n`, 'written as Ortoo writes it (JSON, 2 spaces, a newline; no BOM)');
    fs.rmSync(file);
    const r3 = await common('$o.set = Set-OrtooCallsign (Get-OrtooPaths) \'K1ABC\'', env);
    check(r3.set === '' && readText(file) === '{\n  "callsign": "K1ABC"\n}\n', `no settings.json: {"callsign": "K1ABC"} (the defaults merge in) (${JSON.stringify(readText(file))})`);
    fs.writeFileSync(file, '{"callsign": "K1ABC",');
    const r4 = await common('$o.set = Set-OrtooCallsign (Get-OrtooPaths) \'N3LO\'', env);
    check(r4.set && /settings\.json/.test(r4.set) && readText(file) === '{"callsign": "K1ABC",', `a settings.json that is not JSON: not overwritten, the reason given (${JSON.stringify(r4.set)})`);
    check(!fs.readdirSync(dir).some((f) => /\.tmp$/.test(f)), 'no .tmp file left');
  });

  await scenario('setup-ports', 'station.json\'s cmdPort / kissPort against settings.json\'s varaCmdPort / varaDataPort / kissPort: the differences named; set to match through node, all else kept', async () => {
    const dir = freshDataDir('setup-ports');
    const file = path.join(dir, 'settings.json');
    const s = { callsign: 'N3LO', varaCmdPort: 8300, varaDataPort: 8301, kissPort: 8100, recentPaths: [{ target: 'K1ABC', vias: [] }] };
    fs.writeFileSync(file, JSON.stringify(s, null, 2));
    const env = { ORTOO_SETTINGS: file, ORTOO_NODE: process.execPath };
    const r = await common(`
$p = Get-OrtooPaths
$o.diff = @(Compare-OrtooPorts $p ([pscustomobject]@{ cmdPort = 8302; kissPort = 8102 }))
$o.same = @(Compare-OrtooPorts $p ([pscustomobject]@{ cmdPort = 8300; kissPort = 8100 }))
$o.dflt = @(Compare-OrtooPorts $p ([pscustomobject]@{ }))
$o.off = @(Compare-OrtooPorts $p ([pscustomobject]@{ cmdPort = 8300; kissPort = 'off' }))
$o.set = Set-OrtooSettingsPorts $p ([pscustomobject]@{ cmdPort = 8302; kissPort = 8102 })
$o.after = @(Compare-OrtooPorts $p ([pscustomobject]@{ cmdPort = 8302; kissPort = 8102 }))
Remove-Item $p.Settings
$o.missing = @(Compare-OrtooPorts $p ([pscustomobject]@{ cmdPort = 8300; kissPort = 8100 }))
$o.missing2 = @(Compare-OrtooPorts $p ([pscustomobject]@{ cmdPort = 8302 }))
`, env);
    const keys = (l) => arr(l).map((d) => `${d.Key}:${d.Settings}->${d.Station}`).join(' ');
    out(`   diff ${keys(r.diff)} | same ${keys(r.same)} | dflt ${keys(r.dflt)} | off ${keys(r.off)} | after ${keys(r.after)} | missing ${keys(r.missing)} | missing2 ${keys(r.missing2)}`);
    check(keys(r.diff) === 'varaCmdPort:8300->8302 varaDataPort:8301->8303 kissPort:8100->8102', 'cmdPort 8302 / kissPort 8102 against 8300 / 8301 / 8100: all three named, with both values');
    check(Array.isArray(r.same) && Array.isArray(r.dflt) && Array.isArray(r.off) && keys(r.same) === '' && keys(r.dflt) === '' && keys(r.off) === '', 'the same ports, station.json\'s defaults, kissPort "off": no difference');
    check(r.set === '' && keys(r.after) === '', `set to match: then no difference (${JSON.stringify(r.set)})`);
    check(keys(r.missing) === '' && keys(r.missing2) === 'varaCmdPort:8300->8302 varaDataPort:8301->8303', 'no settings.json: Ortoo\'s defaults (8300 / 8301 / 8100) compared');
    // The file after the set (it was removed afterwards in the script: set it again on a copy).
    fs.writeFileSync(file, JSON.stringify(s, null, 2));
    await common('$o.set = Set-OrtooSettingsPorts (Get-OrtooPaths) ([pscustomobject]@{ cmdPort = 8302; kissPort = 8102 })', env);
    let got = null;
    try { got = JSON.parse(readText(file)); } catch { /* below */ }
    check(got && JSON.stringify(got) === JSON.stringify({ ...s, varaCmdPort: 8302, varaDataPort: 8303, kissPort: 8102 }), `settings.json: only the three ports changed (${JSON.stringify(got)})`);
  });

  await scenario('setup-check', 'ortoo-setup.ps1 -Check (no dialog): exit 0 with nothing running; exit 2 naming it while a modem (any vardefm.exe), this station\'s Ortoo or the stick bundle runs; nothing stopped', async () => {
    const dir = freshDataDir('setup-check');
    writeSettings(dir);
    const setupPs1 = path.join(REPO, 'bin', 'ortoo-setup.ps1');
    const parsed = await ps(`$e = $null; $null = [Management.Automation.Language.Parser]::ParseFile(${psq(setupPs1)}, [ref]$null, [ref]$e); if (-not (Test-Path ${psq(setupPs1)})) { 'missing' } else { @($e).Count }`);
    check(parsed.out.trim() === '0', `ortoo-setup.ps1 parses without errors (${parsed.out.trim()})`);
    const runCheck = () => new Promise((resolve) => {
      const p = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', setupPs1, '-Check'], {
        env: { ...process.env, ORTOO_SETTINGS: path.join(dir, 'settings.json'), ORTOO_VARDEFM: VARDEFM, ORTOO_NODE: process.execPath }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
      });
      let text = '';
      p.stdout.on('data', (d) => { text += d; });
      p.stderr.on('data', (d) => { text += d; });
      p.on('exit', (code) => { out(`   -Check: exit ${code}`); text.trim().split(/\r?\n/).filter(Boolean).forEach((l) => out(`     | ${l}`)); resolve({ code, text }); });
    });
    const others = (await procList()).filter((p) => /^vardefm\.exe$/i.test(p.Name) || (/^node\.exe$/i.test(p.Name) && /\\OrtooBundle\\/i.test(`${p.ExecutablePath} ${p.CommandLine}`)));
    if (others.length) out(`   (a modem or the bundle already runs on this PC: ${others.map((p) => `${p.Name} ${p.ProcessId}`).join(', ')}; the "nothing running" check is skipped)`);
    else {
      const r0 = await runCheck();
      check(r0.code === 0, `nothing running: exit 0 (${r0.code})`);
    }
    // A modem: any vardefm.exe at all (it holds the sound card / COM port). A stand-in named vardefm.exe.
    const mark = path.join(dir, 'got-ctrlc.txt');
    const fake = linkExe(process.execPath, path.join(dir, 'modem', 'vardefm.exe'));
    const m = await launchConsole([fake, standInJs(dir, mark)], 'vardefm.exe', {});
    const r1 = await runCheck();
    check(r1.code === 2 && new RegExp(`pid ${m.pid}`).test(r1.text), `a vardefm.exe running (pid ${m.pid}, not this station's): exit 2, named (${r1.code})`);
    check(alive(m.pid) && !fs.existsSync(mark), 'it still runs, no Ctrl+C reached it');
    for (const p of [m.pid, m.wrapper, m.conhost]) { try { process.kill(p); } catch { /* gone */ } }
    await waitFor(() => !alive(m.pid), 5000);
    // This station's Ortoo (port.txt names it).
    const o = await launchConsole([process.execPath, SERVER_JS], 'node.exe', { ORTOO_SETTINGS: path.join(dir, 'settings.json') });
    await waitFor(() => readText(path.join(dir, 'port.txt')), 15000);
    const r2 = await runCheck();
    check(r2.code === 2 && new RegExp(`pid ${o.pid}`).test(r2.text), `this station's Ortoo running (pid ${o.pid}, port.txt): exit 2, named (${r2.code})`);
    check(alive(o.pid), 'it still runs');
    for (const p of [o.pid, o.wrapper, o.conhost]) { try { process.kill(p); } catch { /* gone */ } }
    await waitFor(() => !alive(o.pid), 5000);
    try { fs.rmSync(path.join(dir, 'port.txt')); } catch { /* gone */ }
    // The stick bundle's Ortoo.
    const node = linkExe(process.execPath, path.join(workdir, 'OrtooBundle', 'node.exe'));
    const b = await launchConsole([node, standInJs(dir, mark)], 'node.exe', {});
    const r3 = await runCheck();
    check(r3.code === 2 && /bundle/i.test(r3.text) && new RegExp(`pid ${b.pid}`).test(r3.text), `the stick bundle's Ortoo running (pid ${b.pid}): exit 2, named as the bundle's (${r3.code})`);
    check(alive(b.pid) && !fs.existsSync(mark), 'it still runs, no Ctrl+C reached it');
  });

  await scenario('setup-stopfirst', 'ortoo-setup.ps1 -StopFirst (what Ortoo\'s Settings > Station Setup... > Change... runs), tried with -Check: stops this station\'s Ortoo and modem with no question, then says Setup can open (exit 0)', async () => {
    const { dir, st } = scratchStation('setup-stopfirst');
    const s0 = await checkStarted(dir, st, await runStart(dir));
    const setupPs1 = path.join(REPO, 'bin', 'ortoo-setup.ps1');
    const r = await new Promise((resolve) => {
      const p = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', setupPs1, '-Check', '-StopFirst'], {
        env: { ...process.env, ORTOO_SETTINGS: path.join(dir, 'settings.json'), ORTOO_VARDEFM: VARDEFM, ORTOO_NODE: process.execPath }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
      });
      let text = '';
      p.stdout.on('data', (d) => { text += d; });
      p.stderr.on('data', (d) => { text += d; });
      p.on('exit', (code) => { out(`   -Check -StopFirst: exit ${code}`); text.trim().split(/\r?\n/).filter(Boolean).forEach((l) => out(`     | ${l}`)); resolve({ code, text }); });
    });
    check(r.code === 0 && /^Stop Ortoo: /m.test(r.text) && /Nothing is running: Station Setup can open\./.test(r.text), `exit 0: Stop ran ("Stop Ortoo: ..."), then nothing runs (${r.code})`);
    check(!/Stop Ortoo now\?/.test(r.text), 'no "Stop Ortoo now?" question');
    check(!alive(s0.run.ortoo.pid) && !alive(s0.run.modem.pid) && !fs.existsSync(path.join(dir, 'run.json')), `this station's Ortoo (pid ${s0.run.ortoo.pid}) and modem (pid ${s0.run.modem.pid}) stopped, run.json gone`);
    const src = (readText(setupPs1) || '').replace(/\r/g, '');
    const q = src.split('\n').find((l) => /Show-Box .*Stop Ortoo now\?/.test(l)) || '';
    check(/if \(-not \$StopFirst -and \(Show-Box /.test(q), `without -Check, -StopFirst skips the "Stop Ortoo now?" box (${q.trim() || 'not found'})`);
  });

  await scenario('setup-stopfirst-foreign', 'ortoo-setup.ps1 -Check -StopFirst with something Stop will not stop also running (another vardefm.exe): exit 2 naming it, and this station NOT stopped (review 4)', async () => {
    const { dir, st } = scratchStation('setup-stopfirst-foreign');
    const s0 = await checkStarted(dir, st, await runStart(dir));
    const mark = path.join(dir, 'got-ctrlc.txt');
    const fake = linkExe(process.execPath, path.join(dir, 'other', 'vardefm.exe'));
    const m = await launchConsole([fake, standInJs(dir, mark)], 'vardefm.exe', {});
    cleanups.push(async () => { for (const p of [m.pid, m.wrapper, m.conhost]) { try { process.kill(p); } catch { /* gone */ } } });
    const setupPs1 = path.join(REPO, 'bin', 'ortoo-setup.ps1');
    const r = await new Promise((resolve) => {
      const p = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', setupPs1, '-Check', '-StopFirst'], {
        env: { ...process.env, ORTOO_SETTINGS: path.join(dir, 'settings.json'), ORTOO_VARDEFM: VARDEFM, ORTOO_NODE: process.execPath }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
      });
      let text = '';
      p.stdout.on('data', (d) => { text += d; });
      p.stderr.on('data', (d) => { text += d; });
      p.on('exit', (code) => { out(`   -Check -StopFirst: exit ${code}`); text.trim().split(/\r?\n/).filter(Boolean).forEach((l) => out(`     | ${l}`)); resolve({ code, text }); });
    });
    check(r.code === 2 && new RegExp(`pid ${m.pid}`).test(r.text) && !/^Stop Ortoo: /m.test(r.text), `exit 2, the other vardefm.exe (pid ${m.pid}) named, Stop not run (${r.code})`);
    check(alive(s0.run.ortoo.pid) && alive(s0.run.modem.pid) && fs.existsSync(path.join(dir, 'run.json')) && !fs.existsSync(mark), 'this station\'s Ortoo and modem still run; nothing got a Ctrl+C');
  });

  // Item 9: Change... (-StopFirst) stopped this station, then Setup ended without Save (Cancel, the
  // window's X): Start runs again at once, no question (-NoBrowser -NoPageBox, hidden), so the open
  // tab reconnects. Nothing stopped: nothing started. ORTOO_SETUP_TEST_CLOSE closes the dialog
  // (cancel: its Cancel button; x: the form's Close, as the X) once it is shown.
  const setupPs1 = path.join(REPO, 'bin', 'ortoo-setup.ps1');
  const runSetup = (dir, close, stopFirst, more = {}) => new Promise((resolve) => {
    const p = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', setupPs1, ...(stopFirst ? ['-StopFirst'] : [])], {
      env: { ...process.env, ORTOO_SETTINGS: path.join(dir, 'settings.json'), ORTOO_VARDEFM: VARDEFM, ORTOO_NODE: process.execPath, ORTOO_SETUP_TEST_CLOSE: close, ...more },
      stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
    });
    let text = '';
    p.stdout.on('data', (d) => { text += d; });
    p.stderr.on('data', (d) => { text += d; });
    const killer = setTimeout(() => { try { p.kill(); } catch { /* gone */ } }, 90000);
    p.on('exit', (code) => { clearTimeout(killer); out(`   Setup${stopFirst ? ' -StopFirst' : ''} (${close}): exit ${code}`); text.trim().split(/\r?\n/).filter(Boolean).forEach((l) => out(`     | ${l}`)); resolve({ code, text }); });
  });
  // A page's EventSource: it connects again after the server went away (every 500 ms).
  const reconnectingPage = (port) => {
    const pg = { connects: 0, closed: false, req: null };
    const go = () => {
      if (pg.closed) return;
      pg.req = http.get({ host: '127.0.0.1', port, path: '/api/events' }, (res) => {
        if (res.statusCode === 200) pg.connects += 1;
        res.on('data', () => { /* events */ });
        res.on('end', () => setTimeout(go, 500));
        res.on('close', () => { /* end or error */ });
      });
      pg.req.on('error', () => setTimeout(go, 500));
    };
    go();
    pg.close = () => { pg.closed = true; try { pg.req.destroy(); } catch { /* gone */ } };
    cleanups.push(() => pg.close());
    return pg;
  };
  // What Setup's restart started (run.json then names it) ends with its consoles: they are not
  // Start's of this test (startedConsoles). Pushed after runStart: it runs first (LIFO).
  const endRestarted = (dir) => cleanups.push(async () => {
    const s = await started(dir);
    for (const role of ['ortoo', 'modem']) for (const p of [s[role].con, s[role].wrap, s[role].prog]) { if (p) { try { process.kill(p.ProcessId); } catch { /* gone */ } } }
  });
  const pagesNow = async () => { try { return JSON.parse(await httpGet(`http://127.0.0.1:${HTTP}/api/pages`)).pages; } catch { return null; } };
  // 9b: the same from the Start menu shortcut (no -StopFirst), "Stop Ortoo now?" answered Yes
  // (ORTOO_SETUP_TEST_STOP answers it, the question still printed).
  for (const [name, close, stopFirst] of [['setup-cancel-restart-cancel', 'cancel', true], ['setup-cancel-restart-x', 'x', true],
    ['setup-shortcut-restart-cancel', 'cancel', false], ['setup-shortcut-restart-x', 'x', false]]) {
    const how = stopFirst ? 'Change... (ortoo-setup.ps1 -StopFirst) stops this station' : 'the Start menu\'s Station Setup (no -StopFirst), "Stop Ortoo now?" Yes, stops this station';
    await scenario(name, `${how}, then ${close === 'x' ? 'the window\'s X' : 'Cancel'}: Ortoo and the modem run again at once (one of each, linked), no question; the open page reconnects (item 9${stopFirst ? '' : 'b'})`, async () => {
      const { dir, st } = scratchStation(name.replace('-restart', ''));
      const s0 = await checkStarted(dir, st, await runStart(dir));
      endRestarted(dir);
      const pg = reconnectingPage(HTTP);
      check(await waitFor(async () => pg.connects === 1 && await pagesNow() === 1, 5000), `a page is connected before Setup (${pg.connects}, ${await pagesNow()})`);
      const r = await runSetup(dir, close, stopFirst, { ORTOO_SETUP_TEST_STOP: 'yes' });
      check(r.code === 1, `Setup ended without Save: exit 1 (${r.code})`);
      check(/Stop Ortoo now\?/.test(r.text) === !stopFirst, `"Stop Ortoo now?" ${stopFirst ? 'not asked' : 'asked (answered Yes)'}`);
      check(!alive(s0.run.ortoo.pid) && !alive(s0.run.modem.pid), `the first Ortoo (pid ${s0.run.ortoo.pid}) and modem (pid ${s0.run.modem.pid}) were stopped`);
      check(!/Start Ortoo now\?/.test(r.text), 'no "Start Ortoo now?" question');
      const up = await waitFor(async () => { const run = readRun(dir); return run && run.ortoo && run.modem && run.ortoo.pid !== s0.run.ortoo.pid && alive(run.ortoo.pid) && alive(run.modem.pid); }, 45000);
      const run = readRun(dir) || {};
      check(up, `Ortoo and the modem run again (run.json: ortoo ${run.ortoo && run.ortoo.pid}, modem ${run.modem && run.modem.pid})`);
      const linked = up && await waitFor(async () => { const x = await getJson(HTTP, '/api/state'); return x && x.state && x.state.modem && x.state.modem.name === 'VardeFM'; }, 20000);
      check(linked, 'the new Ortoo answers /api/state, linked to the modem');
      const list = await procList();
      const ours = ourPrograms(list);
      const nodes = list.filter((p) => p.Name === 'node.exe' && (p.CommandLine || '').toLowerCase().includes(SERVER_JS.toLowerCase()));
      const modems = list.filter((p) => p.ExecutablePath && p.ExecutablePath.toLowerCase() === VARDEFM.toLowerCase());
      check(nodes.length === 1 && modems.length === 1, `one Ortoo and one modem (${nodes.map((p) => p.ProcessId).join(',')} / ${modems.map((p) => p.ProcessId).join(',')}; ours ${ours.join(',')})`);
      // Start has ended by now: its command line from the source (Exit-Setup).
      const fn = ((readText(setupPs1) || '').replace(/\r/g, '').match(/function Exit-Setup[\s\S]*?\n\}/) || [''])[0];
      const sl = fn.split('\n').find((l) => /'ortoo-start\.ps1'/.test(l)) || '';
      check(/Start-Process .*-WindowStyle Hidden .*-WindowStyle Hidden .*'ortoo-start\.ps1'\)\) \+ ' -NoBrowser -NoPageBox -KeepModemOff'\)/.test(sl) && /\$env:ORTOO_SETTINGS = \$paths\.Settings/.test(fn),
        `the restart: ortoo-start.ps1 -NoBrowser -NoPageBox -KeepModemOff (Modem off V1: a modem that was off stays off), hidden, this ORTOO_SETTINGS (${sl.trim() || 'not found'})`);
      check(await waitFor(async () => pg.connects >= 2 && await pagesNow() === 1, 15000), `the open page reconnected (connects ${pg.connects}, /api/pages ${await pagesNow()})`);
      pg.close();
    });
  }

  await scenario('setup-shortcut-no', 'the Start menu\'s Station Setup with Ortoo running, "Stop Ortoo now?" No: exit 2, nothing stopped, nothing more started (item 9b)', async () => {
    const { dir, st } = scratchStation('setup-shortcut-no');
    const s0 = await checkStarted(dir, st, await runStart(dir));
    endRestarted(dir);
    const r = await runSetup(dir, 'cancel', false, { ORTOO_SETUP_TEST_STOP: 'no' });
    check(r.code === 2 && /Stop Ortoo now\?/.test(r.text) && !/started again|starts again/.test(r.text), `asked, No: exit 2, no restart line (${r.code})`);
    await sleep(8000);
    const run = readRun(dir) || {};
    const ours = ourPrograms(await procList());
    check(alive(s0.run.ortoo.pid) && alive(s0.run.modem.pid) && run.ortoo && run.ortoo.pid === s0.run.ortoo.pid && run.modem.pid === s0.run.modem.pid
      && JSON.stringify(ours) === JSON.stringify([s0.run.ortoo.pid, s0.run.modem.pid].sort()), `the first Ortoo and modem still run, nothing else (${ours.join(',')})`);
  });

  for (const [name, stopFirst] of [['setup-cancel-nothing', false], ['setup-cancel-nothing-stopfirst', true]]) {
    await scenario(name, `Setup${stopFirst ? ' -StopFirst' : ''} with nothing running, then Cancel: nothing started (exit 1, no run.json, no Ortoo or modem) (item 9)`, async () => {
      const { dir } = scratchStation(name);
      endRestarted(dir);
      const before = ourPrograms(await procList());
      check(!before.length, `nothing of this test runs before (${before.join(',')})`);
      const r = await runSetup(dir, 'cancel', stopFirst);
      check(r.code === 1 && !/^Stop Ortoo: /m.test(r.text), `exit 1, no Stop (${r.code})`);
      await sleep(8000);
      const after = ourPrograms(await procList());
      check(!after.length && !fs.existsSync(path.join(dir, 'run.json')), `nothing started 8 s later (${after.join(',') || 'none'}; run.json ${fs.existsSync(path.join(dir, 'run.json'))})`);
      check(!(await procList()).some((p) => /ortoo-start\.ps1/i.test(p.CommandLine || '')), 'no ortoo-start.ps1 running');
    });
  }

  // (p015 C) The Digipeater note in Setup's notes box: one line while ticked, following the call sign,
  // gone when unticked; every other line kept, in its order. Set-OrtooInfoLine on its own, then the real
  // dialog (ORTOO_SETUP_TEST_DIGI ticks, unticks and types; each step prints the box).
  await scenario('setup-digi-note', 'Station Setup: the Digipeater note once while ticked, following the call sign, gone when unticked; the other notes kept (p015 C)', async () => {
    const d7 = 'Digipeater: the modem repeats the sessions other stations route through N3LO-7 (Connect ... Via N3LO-7). Ortoo works as before. Use a PTT line, not VOX.';
    const d9 = d7.replace(/N3LO-7/g, 'N3LO-9');
    const r = await common(`
$d7 = Get-OrtooDigiInfo 'N3LO-7'
$o.off = Set-OrtooDigiInfoLine "A\`r\`n$d7\`r\`nB" 'N3LO-7' $false
$o.follow = Set-OrtooDigiInfoLine "A\`r\`n$d7\`r\`nB" 'N3LO-9' $true
$o.twice = Set-OrtooDigiInfoLine (Set-OrtooDigiInfoLine 'A' 'N3LO-7' $true) 'N3LO-7' $true
$o.dups = Set-OrtooDigiInfoLine "A\`r\`n$d7\`r\`nB\`r\`n$d7" 'N3LO-9' $true
$o.emptyOn = Set-OrtooDigiInfoLine '' 'N3LO-7' $true
$o.emptyOff = Set-OrtooDigiInfoLine '' 'N3LO-7' $false
$o.others = Set-OrtooDigiInfoLine "--- Test tone: vardefm tone\`r\`n$d7\`r\`n(test done)\`r\`nDevices read again: 2 input(s)" 'N3LO-7' $false
`);
    check(r.off === 'A\r\nB', `unticked: the note gone, the rest kept (${JSON.stringify(r.off)})`);
    check(r.follow === `A\r\n${d9}\r\nB`, `ticked with another call: the note rewritten in its place (${JSON.stringify(r.follow)})`);
    check(r.twice === `A\r\n${d7}`, `ticked twice: one note, at the end (${JSON.stringify(r.twice)})`);
    check(r.dups === `A\r\n${d9}\r\nB`, `two old notes (one with an older call): one left, the first, rewritten (${JSON.stringify(r.dups)})`);
    check(r.emptyOn === d7 && r.emptyOff === '', `an empty box: the note alone when ticked, empty when not (${JSON.stringify([r.emptyOn, r.emptyOff])})`);
    check(r.others === '--- Test tone: vardefm tone\r\n(test done)\r\nDevices read again: 2 input(s)', `other lines (a test's output, a device note) kept, in order (${JSON.stringify(r.others)})`);
    // The real dialog, opened ticked from a station.json with "digi": true (not from no station.json:
    // Setup would read C:\OrtooBundle\start-modem.ps1 where there is one), N3LO-7 from settings.json.
    const dir = freshDataDir('setup-digi-note');
    fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ callsign: 'N3LO-7' }));
    fs.writeFileSync(path.join(dir, 'station.json'), JSON.stringify({ version: 1, audioIn: 'CABLE Output (VB-Audio Virtual Cable)', audioOut: 'CABLE Input (VB-Audio Virtual Cable)', ptt: 'vox', digi: true }));
    const steps = ['open', 'off', 'on', 'on', 'call=N3LO-9', 'off', 'call=W1AW', 'on'];
    const run = await runSetup(dir, 'cancel', false, { ORTOO_SETUP_TEST_DIGI: steps.slice(1).join(';') });
    const got = run.text.split(/\r?\n/).filter((l) => l.startsWith('TESTDIGI ')).map((l) => {
      const m = l.match(/^TESTDIGI ([^:]*): (.*)$/);
      return m ? { step: m[1], lines: m[2] ? m[2].split(' | ') : [] } : { step: '?', lines: [] };
    });
    check(got.length === steps.length && got.every((g, i) => g.step === steps[i]), `every step reported (${got.map((g) => g.step).join(', ')})`);
    const digi = (g) => (g ? g.lines.filter((l) => l.startsWith('Digipeater: the modem repeats the sessions ')) : []);
    const rest = (g) => (g ? g.lines.filter((l) => !l.startsWith('Digipeater: the modem repeats the sessions ')).join(' | ') : null);
    const want = [d7, null, d7, d7, d9, null, null, d7.replace(/N3LO-7/g, 'W1AW')];
    want.forEach((w, i) => {
      const n = digi(got[i]);
      check(w ? n.length === 1 && n[0] === w : n.length === 0, `${steps[i]}: ${w ? `the note once (${w.match(/through (\S+)/)[1]})` : 'no note'} (${JSON.stringify(n)})`);
    });
    check(got.length === steps.length && got.every((g) => rest(g) === rest(got[0])) && /^Values from /.test(rest(got[0]) || ''), `the other notes the same in every step (${JSON.stringify(rest(got[0]))})`);
    const iNote = got[4] ? got[4].lines.indexOf(d9) : -1;
    check(iNote >= 0 && iNote === got[3].lines.indexOf(d7), `the call typed: the note stays where it was (line ${iNote})`);
  });

  await scenario('setup-start-now', 'Station Setup\'s last box after Save asks "Start Ortoo now?" (Yes/No); Yes runs ortoo-start.ps1, hidden, with this ORTOO_SETTINGS', async () => {
    const src = (readText(path.join(REPO, 'bin', 'ortoo-setup.ps1')) || '').replace(/\r/g, '');
    check(/'Start Ortoo now\?'/.test(src) && !/'Start Ortoo to go on air\.'/.test(src), 'the last line is "Start Ortoo now?" (no "Start Ortoo to go on air.")');
    const box = src.split('\n').find((l) => /Show-Box \(\$done -join /.test(l)) || '';
    check(/'YesNo' 'Question'\) -eq 'Yes'/.test(box), `the saved box is Yes/No, Yes starts (${box.trim() || 'not found'})`);
    check(/if \(\$startNow\) \{ Start-OrtooFromSetup \}/.test(src), 'Start-OrtooFromSetup only on Yes (review 8)');
    const fn = (src.match(/function Start-OrtooFromSetup \{[\s\S]*?\n    \}/) || [''])[0];
    check(/\$env:ORTOO_SETTINGS = \$paths\.Settings[\s\S]*Start-Process/.test(fn), `it sets ORTOO_SETTINGS before Start-Process (review 8) (${fn ? 'found' : 'not found'})`);
    // review 2: started by Ortoo's server (a background process), Setup's window and boxes must come to the front.
    check(/TopMost = \$true/.test((src.match(/function Show-Box[\s\S]*?\n\}/) || [''])[0]), 'Show-Box: a TopMost owner, so a box is not behind the browser (review 2)');
    check(/Add_Shown\(\{[^\n]*TopMost = \$true[^\n]*Activate\(\)[^\n]*TopMost = \$false/.test(src), 'the form comes to the front when shown (TopMost on, Activate, off) (review 2)');
    const sl = fn.split('\n').find((l) => /Join-Path \$OrtooBin 'ortoo-start\.ps1'/.test(l)) || '';
    check(/Start-Process/.test(sl) && /-WindowStyle Hidden.*-WindowStyle Hidden/.test(sl), `Yes runs bin\\ortoo-start.ps1, hidden (${sl.trim() || 'not found'})`);
    check(/'ortoo-start\.ps1'\)\) \+ ' -NoPageBox' \+ \$keep/.test(sl), `... with -NoPageBox: no "already open" box behind other windows (orange2 7+12) (${sl.trim() || 'not found'})`);
    // Modem off V1: -KeepModemOff only when this Setup stopped Ortoo (a modem that was off stays off).
    check(/\$keep = if \(\$script:stoppedForSetup\) \{ ' -KeepModemOff' \} else \{ '' \}/.test(fn), `"Start Ortoo now?" passes -KeepModemOff only if Setup stopped Ortoo (${fn ? 'found' : 'not found'})`);
  });

  await scenario('setup-tests', 'Test PTT (vardefm ptt-test, 2 s) and Test tone (vardefm tone, stopped early by Ctrl+C even from a caller that ignores Ctrl+C) on VB-Cable + the fake rigctld; vox refused by ptt-test', async () => {
    const { audioOut } = testDevices();
    const dir = freshDataDir('setup-tests');
    const rig = fakeRigctld(RIG);
    const ptt = `rigctld:127.0.0.1:${RIG}`;
    const r = await common(`
$t0 = Get-Date
$o.ptt = Invoke-OrtooPttTest $env:OT_VARDEFM $env:OT_PTT 2
$o.pttMs = [int]((Get-Date) - $t0).TotalMilliseconds
$o.vox = Invoke-OrtooPttTest $env:OT_VARDEFM 'vox' 2
`, { OT_VARDEFM: VARDEFM, OT_PTT: ptt });
    out(`   ptt: ${JSON.stringify(r.ptt)} in ${r.pttMs} ms; vox: ${JSON.stringify(r.vox)}`);
    const cmds = rig.cmds();
    const t1 = cmds.find((l) => l.line === 'T 1');
    const tOff = [...cmds].reverse().find((l) => l.line === 'T 0');
    check(r.ptt && r.ptt.Code === 0 && /Released/.test(r.ptt.Output || ''), `ptt-test: exit 0, its output kept ("Released.") (${r.ptt && r.ptt.Code})`);
    check(t1 && tOff && tOff.at - t1.at >= 1800 && tOff.at - t1.at < 4000, `the fake rigctld: T 1, then T 0 about 2 s later (${t1 && tOff ? tOff.at - t1.at : '-'} ms)`);
    check(r.vox && r.vox.Code !== 0 && /tone/i.test(r.vox.Output || ''), `ptt-test with vox: refused by vardefm, its reason kept (it says to use the tone) (${r.vox && r.vox.Code})`);
    // The tone, from a caller that has the "ignore Ctrl+C" flag set (as from an installer).
    rig.lines.length = 0;
    const r2 = await common(`
Add-Type -Name H -Namespace OrtooTestIgn2 -MemberDefinition '[DllImport("kernel32.dll")] public static extern bool SetConsoleCtrlHandler(System.IntPtr h, bool add);'
$null = [OrtooTestIgn2.H]::SetConsoleCtrlHandler([IntPtr]::Zero, $true)
$tone = Start-OrtooTone $env:OT_VARDEFM $env:OT_OUT $env:OT_PTT 10
$o.pid = $tone.Process.Id
Start-Sleep -Milliseconds 2500
$o.runningAfter2s = -not $tone.Process.HasExited
$t0 = Get-Date
$o.stop = Stop-OrtooTone $tone
$o.stopMs = [int]((Get-Date) - $t0).TotalMilliseconds
$o.code = $tone.Process.ExitCode
$o.output = Get-OrtooToneOutput $tone
`, { OT_VARDEFM: VARDEFM, OT_PTT: ptt, OT_OUT: audioOut });
    out(`   tone: ${JSON.stringify(r2)}`);
    const c2 = rig.cmds();
    const on = c2.find((l) => l.line === 'T 1');
    const off = [...c2].reverse().find((l) => l.line === 'T 0');
    check(r2.runningAfter2s === true, 'the tone still runs after 2.5 s (10 s asked)');
    check(r2.stop === '' && r2.stopMs < 5000 && r2.code === 0, `Stop: Ctrl+C, the tone ended by itself within 5 s, exit 0 (${JSON.stringify(r2.stop)}, ${r2.stopMs} ms, exit ${r2.code})`);
    check(on && off && off.at > on.at && off.at - on.at < 6000 && c2[c2.length - 1].line === 'T 0', `PTT keyed, then released by vardefm (rigctld's last line T 0, ${on && off ? off.at - on.at : '-'} ms after T 1)`);
    check(!alive(r2.pid), 'no tone left running');
  });

  await scenario('setup-tone-length', 'Test tone\'s length: 10 / 30 / 60 s (default 10); the "this transmits" question names the chosen length; ortoo-setup.ps1 uses the choice for the question, the log line and the tone', async () => {
    const r = await common(`
$o.lens = @(Get-OrtooToneLengths)
$o.q10 = Get-OrtooToneQuestion 'USB Audio' 'rts:COM5' 10
$o.q30 = Get-OrtooToneQuestion 'USB Audio' 'rts:COM5' 30
$o.q60 = Get-OrtooToneQuestion 'USB Audio' 'rts:COM5' 60
`);
    check(JSON.stringify(arr(r.lens)) === '[10,30,60]', `the lengths: 10, 30, 60 s, 10 first (${JSON.stringify(r.lens)})`);
    for (const [k, s] of [['q10', 10], ['q30', 30], ['q60', 60]]) {
      const q = r[k] || '';
      const others = [10, 30, 60].filter((x) => x !== s);
      check(new RegExp(`for ${s} seconds`).test(q) && others.every((x) => !new RegExp(`\\b${x} seconds`).test(q)) &&
        /1000 Hz/.test(q) && /'USB Audio'/.test(q) && /rts:COM5/.test(q) && /Stop ends it early/.test(q) && /dummy load or a clear frequency/.test(q),
        `the question for ${s} s names ${s} seconds only, the output, the PTT, Stop, the dummy load (${JSON.stringify(q)})`);
    }
    const setup = readText(path.join(REPO, 'bin', 'ortoo-setup.ps1')) || '';
    check(/Get-OrtooToneLengths/.test(setup) && /DropDownStyle\s*=\s*'DropDownList'/.test(setup) && /\$toneLen\.SelectedIndex\s*=\s*0/.test(setup),
      'ortoo-setup.ps1: a drop-down list ($toneLen) of Get-OrtooToneLengths, the first (10 s) selected');
    check(/Get-OrtooToneQuestion \$out \$ptt \$sec\b/.test(setup) && /Start-OrtooTone \$paths\.Vardefm \$out \$ptt \$sec\b/.test(setup) && /--seconds \$sec\b/.test(setup),
      'ortoo-setup.ps1: the chosen length ($sec) in the question, Start-OrtooTone and the log line');
    check(!/for 10 seconds/.test(setup) && !/Start-OrtooTone [^\r\n]* 10\b/.test(setup), 'ortoo-setup.ps1: no fixed 10 s left for the tone');
    check(/\$sec = @\(Get-OrtooToneLengths\)\[\$toneLen\.SelectedIndex\]/.test(setup), 'ortoo-setup.ps1: the length in seconds is the chosen item of Get-OrtooToneLengths, not its index');
    check(/\$toneLen\.Enabled = -not \$busy/.test(setup), 'ortoo-setup.ps1: the length is greyed out while a test runs');
  });

  await scenario('setup-stop-text', 'Station Setup\'s own "Stop Ortoo" boxes show what Stop\'s box would (its -ShowText lines), not its raw output with the SUMMARY line (review 6)', async () => {
    const setup = (readText(path.join(REPO, 'bin', 'ortoo-setup.ps1')) || '').replace(/\r/g, '');
    check(/ortoo-stop\.ps1'\)\) \+ ' -Quiet -ShowText'\)/.test(setup), 'Setup runs Stop with -Quiet -ShowText');
    check(/\^BOX: \?/.test(setup) && /\$report = /.test(setup), 'its report is the BOX: lines (prefix removed)');
  });

  await scenario('setup-questions', 'Station Setup\'s Test PTT and Test tone questions are Yes/No (Yes goes on); no OK/Cancel box left', async () => {
    const setup = (readText(path.join(REPO, 'bin', 'ortoo-setup.ps1')) || '').replace(/\r/g, '');
    const ptt = setup.split('\n').find((l) => /Show-Box "Test PTT keys the transmitter/.test(l)) || '';
    const tone = setup.split('\n').find((l) => /Show-Box \(Get-OrtooToneQuestion /.test(l)) || '';
    check(/'YesNo' 'Question'\) -ne 'Yes'\) \{ return \}/.test(ptt), `Test PTT: a Yes/No question, Yes keys (${ptt.trim() || 'not found'})`);
    check(/'YesNo' 'Question'\) -ne 'Yes'\) \{ return \}/.test(tone), `Test tone: a Yes/No question, Yes starts it (${tone.trim() || 'not found'})`);
    check(!/OKCancel/.test(setup), 'no OKCancel box left in ortoo-setup.ps1');
  });

  await scenario('setup-tone-60', 'a 60 s Test tone on VB-Cable + the fake rigctld: vardefm runs with --seconds 60; Stop ends it early by Ctrl+C (within 5 s, exit 0, T 0 last)', async () => {
    const { audioOut } = testDevices();
    freshDataDir('setup-tone-60');
    const rig = fakeRigctld(RIG);
    const ptt = `rigctld:127.0.0.1:${RIG}`;
    const r = await common(`
$tone = Start-OrtooTone $env:OT_VARDEFM $env:OT_OUT $env:OT_PTT 60
$o.pid = $tone.Process.Id
Start-Sleep -Milliseconds 2500
$o.cmd = [string](Get-CimInstance Win32_Process -Filter "ProcessId=$($tone.Process.Id)").CommandLine
$o.running = -not $tone.Process.HasExited
$t0 = Get-Date
$o.stop = Stop-OrtooTone $tone
$o.stopMs = [int]((Get-Date) - $t0).TotalMilliseconds
$o.code = $tone.Process.ExitCode
`, { OT_VARDEFM: VARDEFM, OT_PTT: ptt, OT_OUT: audioOut });
    out(`   tone: ${JSON.stringify(r)}`);
    const c = rig.cmds();
    check(/\btone\b/.test(r.cmd || '') && /--seconds 60\b/.test(r.cmd || '') && r.running === true, `vardefm tone --seconds 60, still running after 2.5 s (${r.cmd})`);
    check(r.stop === '' && r.stopMs < 5000 && r.code === 0, `Stop: Ctrl+C, ended by itself within 5 s, exit 0 (${JSON.stringify(r.stop)}, ${r.stopMs} ms, exit ${r.code})`);
    check(c.some((l) => l.line === 'T 1') && c.length && c[c.length - 1].line === 'T 0', 'PTT keyed, then released by vardefm (T 0 last)');
    check(!alive(r.pid), 'no tone left running');
  });

  await scenario('start-nosetup', 'Start with no station.json: not started, and it offers to open Ortoo Station Setup (-Answer no: not opened)', async () => {
    const dir = freshDataDir('start-nosetup');
    writeSettings(dir);
    const before = (await procList()).filter((p) => /ortoo-setup\.ps1/i.test(p.CommandLine || '')).map((p) => p.ProcessId);
    const r = await runStart(dir);
    check(r.code === 1 && /Station Setup/.test(r.text) && /open it now\?/i.test(r.text) && /\(answer: no\)/.test(r.text), `exit 1, asks to open Ortoo Station Setup, answered no (${r.code})`);
    const after = (await procList()).filter((p) => /ortoo-setup\.ps1/i.test(p.CommandLine || '') && !before.includes(p.ProcessId));
    check(after.length === 0, 'no Setup opened');
    check(!/started \(console/.test(r.text) && !fs.existsSync(path.join(dir, 'run.json')), 'nothing started');
  });

  await scenario('setup-review', 'review findings on Setup\'s logic: a data folder not there yet (first install), a hand-set txDelay kept, a station.json that is not an object, bad ports and a modem on another PC in the ports check, a call sign with non-ASCII digits', async () => {
    const dir = freshDataDir('setup-review');
    const missing = path.join(dir, 'not-yet', 'settings.json');   // %LOCALAPPDATA%\Ortoo before Ortoo's first run
    const r = await common(`
$p = Get-OrtooPaths
$o.call = Set-OrtooCallsign $p 'K1ABC'
$o.station = Save-OrtooStation $p ([ordered]@{ audioIn = 'a'; audioOut = 'b'; ptt = 'vox'; txDelay = 0.3 })
`, { ORTOO_SETTINGS: missing, ORTOO_NODE: process.execPath });
    check(r.call === '' && r.station === '' && readText(missing) === '{\n  "callsign": "K1ABC"\n}\n' && fs.existsSync(path.join(path.dirname(missing), 'station.json')),
      `a data folder that does not exist yet: created, both files written (${JSON.stringify(r.call)}, ${JSON.stringify(r.station)})`);
    const st = path.join(dir, 'station.json');
    const env = { ORTOO_SETTINGS: path.join(dir, 'settings.json'), ORTOO_NODE: process.execPath, OT_PC: DEV_PC };
    fs.writeFileSync(st, JSON.stringify({ version: 1, audioIn: 'C922', audioOut: 'CABLE Input', ptt: 'vox', txDelay: 3 }));
    const r1 = await common('$o.v = Get-OrtooSetupValues (Get-OrtooPaths) (ConvertFrom-OrtooDeviceList $env:OT_PC) (Join-Path $env:TEMP "none.ps1")', env);
    check(r1.v && r1.v.Values && Number(r1.v.Values.txDelay) === 3, `station.json's txDelay 3 (Start takes 0-5 s): Setup opens with 3, not 0.25 (${r1.v && r1.v.Values && r1.v.Values.txDelay})`);
    for (const bad of ['5', '""', '[1]', 'null']) {
      fs.writeFileSync(st, bad);
      const r2 = await common('$o.v = Get-OrtooSetupValues (Get-OrtooPaths) (ConvertFrom-OrtooDeviceList $env:OT_PC) (Join-Path $env:TEMP "none.ps1")', env);
      check(r2.v && r2.v.Source !== 'station.json' && arr(r2.v.Notes).some((n) => /station\.json/.test(n)), `station.json holding ${bad}: not taken as the station's values, said in Notes (${r2.v && r2.v.Source})`);
    }
    fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ varaHost: '192.168.1.20', varaCmdPort: 8300, varaDataPort: 8301, kissHost: '192.168.1.20', kissPort: 8100 }));
    const r3 = await common(`
$p = Get-OrtooPaths
$o.remote = @(Compare-OrtooPorts $p ([pscustomobject]@{ cmdPort = 8302; kissPort = 8102 }))
[IO.File]::WriteAllText($p.Settings, '{"varaCmdPort": 8300}')
$o.badCmd = @(Compare-OrtooPorts $p ([pscustomobject]@{ cmdPort = 'abc'; kissPort = 8100 }))
$o.badKiss = @(Compare-OrtooPorts $p ([pscustomobject]@{ cmdPort = 8300; kissPort = 'x' }))
$o.digits = Test-OrtooCallsign ('K1ABC-' + [char]0x0661)
$o.digits2 = Test-OrtooCallsign ('K1' + [char]0xFF10 + 'AB')
`, env);
    check(Array.isArray(r3.remote) && r3.remote.length === 0, `settings.json's modem on another PC (varaHost / kissHost 192.168.1.20): this station.json's ports not compared (${JSON.stringify(r3.remote)})`);
    check(Array.isArray(r3.badCmd) && Array.isArray(r3.badKiss), `a station.json port that is not a number: no error (${JSON.stringify(r3.badCmd)}, ${JSON.stringify(r3.badKiss)})`);
    check(r3.digits && r3.digits2, `call signs with non-ASCII digits refused (server.js's \\d is ASCII only) (${JSON.stringify(r3.digits)}, ${JSON.stringify(r3.digits2)})`);
  });

  await scenario('setup-ptt-stop', 'Test PTT stopped early from a caller that ignores Ctrl+C (Setup started by an installer): the Ctrl+C reaches ptt-test, it releases PTT itself (T 0 last), exit 0 within 5 s', async () => {
    freshDataDir('setup-ptt-stop');
    const rig = fakeRigctld(RIG);
    const r = await common(`
Add-Type -Name H -Namespace OrtooTestIgn3 -MemberDefinition '[DllImport("kernel32.dll")] public static extern bool SetConsoleCtrlHandler(System.IntPtr h, bool add);'
$null = [OrtooTestIgn3.H]::SetConsoleCtrlHandler([IntPtr]::Zero, $true)
$t = Start-OrtooHidden $env:OT_VARDEFM @('ptt-test', '--ptt', $env:OT_PTT, '--seconds', '20')
$o.pid = $t.Process.Id
Start-Sleep -Milliseconds 2000
$o.running = -not $t.Process.HasExited
$t0 = Get-Date
$o.stop = Stop-OrtooTone $t
$o.stopMs = [int]((Get-Date) - $t0).TotalMilliseconds
$o.code = $t.Process.ExitCode
`, { OT_VARDEFM: VARDEFM, OT_PTT: `rigctld:127.0.0.1:${RIG}` });
    out(`   ${JSON.stringify(r)}`);
    const c = rig.cmds();
    check(r.running === true && r.stop === '' && r.stopMs < 5000 && r.code === 0, `stopped by its Ctrl+C within 5 s, exit 0 (${JSON.stringify(r.stop)}, ${r.stopMs} ms, exit ${r.code})`);
    check(c.some((l) => l.line === 'T 1') && c.length > 0 && c[c.length - 1].line === 'T 0', `T 1, then T 0 last (${c.map((l) => l.line).join(', ')})`);
    check(!alive(r.pid), 'no ptt-test left running');
  });

  await scenario('start-badstation', 'Start with a station.json that is not JSON: refused, and Setup is NOT offered (it would refuse to overwrite the file); the fix named', async () => {
    const dir = freshDataDir('start-badstation');
    writeSettings(dir);
    fs.writeFileSync(path.join(dir, 'station.json'), '{"audioIn": ');
    const r = await runStart(dir, { answer: 'yes' });
    check(r.code === 1 && !/open it now\?/i.test(r.text) && /station\.json/.test(r.text) && /fix it or delete it/i.test(r.text), `exit 1, no "Open it now?", says to fix or delete station.json (${r.code})`);
    check(!/started \(console/.test(r.text), 'nothing started');
  });

  // ------------------------------------------------- the installer's steps --
  // bin\ortoo-install.ps1 (release step 2c, stage 1): run as the installer will, from a copy of bin\
  // in a folder with no Ortoo layout ({tmp}\bin), with explicit -Data / -App / -Bundle; never with
  // ORTOO_SETTINGS (it must not need it, and must never fall back to %LOCALAPPDATA%\Ortoo).

  await scenario('install-check', 'ortoo-install.ps1 -Check from {tmp} (no layout): exit 0 with nothing running; exit 2 naming a modem, this data folder\'s Ortoo or the stick bundle; nothing stopped; no -Data = refused', async () => {
    const dir = freshDataDir('install-check');
    const data = path.join(dir, 'data');
    fs.mkdirSync(data, { recursive: true });
    writeSettings(data);
    const bin = tmpInstallBin(dir);
    const r0 = await runInstall(bin, ['-Check']);
    check(r0.code === 2 && /-Data/.test(r0.text), `no -Data: exit 2, says -Data is needed (${r0.code})`);
    const others = (await procList()).filter((p) => /^vardefm\.exe$/i.test(p.Name) || /\\OrtooBundle\\/i.test(`${p.ExecutablePath} ${p.CommandLine}`));
    if (others.length) out(`   (a modem or the bundle already runs on this PC: ${others.map((p) => `${p.Name} ${p.ProcessId}`).join(', ')}; the "nothing running" check is skipped)`);
    else {
      const r1 = await runInstall(bin, ['-Check', '-Data', data]);
      check(r1.code === 0 && /nothing/i.test(r1.text), `nothing running: exit 0 (${r1.code})`);
    }
    const mark = path.join(dir, 'got-ctrlc.txt');
    const fake = linkExe(process.execPath, path.join(dir, 'modem', 'vardefm.exe'));
    const m = await launchConsole([fake, standInJs(dir, mark)], 'vardefm.exe', {});
    const r2 = await runInstall(bin, ['-Check', '-Data', data]);
    check(r2.code === 2 && new RegExp(`pid ${m.pid}`).test(r2.text), `a vardefm.exe running: exit 2, named (${r2.code})`);
    check(alive(m.pid) && !fs.existsSync(mark), 'it still runs, no Ctrl+C reached it');
    for (const p of [m.pid, m.wrapper, m.conhost]) { try { process.kill(p); } catch { /* gone */ } }
    await waitFor(() => !alive(m.pid), 5000);
    const o = await launchConsole([process.execPath, SERVER_JS], 'node.exe', { ORTOO_SETTINGS: path.join(data, 'settings.json') });
    await waitFor(() => readText(path.join(data, 'port.txt')), 15000);
    const r3 = await runInstall(bin, ['-Check', '-Data', data]);
    check(r3.code === 2 && new RegExp(`pid ${o.pid}`).test(r3.text), `this data folder's Ortoo (port.txt): exit 2, named (${r3.code})`);
    check(alive(o.pid), 'it still runs');
    for (const p of [o.pid, o.wrapper, o.conhost]) { try { process.kill(p); } catch { /* gone */ } }
    await waitFor(() => !alive(o.pid), 5000);
    try { fs.rmSync(path.join(data, 'port.txt')); } catch { /* gone */ }
    const bnode = linkExe(process.execPath, path.join(dir, 'OrtooBundle', 'node.exe'));
    const b = await launchConsole([bnode, standInJs(dir, mark)], 'node.exe', {});
    const r4 = await runInstall(bin, ['-Check', '-Data', data]);
    check(r4.code === 2 && /bundle/i.test(r4.text) && new RegExp(`pid ${b.pid}`).test(r4.text), `the stick bundle's Ortoo: exit 2, named as the bundle's (${r4.code})`);
    check(alive(b.pid) && !fs.existsSync(mark), 'it still runs, no Ctrl+C reached it');
  });

  await scenario('install-swap', 'ortoo-install.ps1 -Swap: the staged {app}\\.new put in place file by file (the old files to .old, then gone); a file held without delete sharing: retried, then everything moved back; one held WITH it (node, a scanner) does not block; -Clean puts back what a broken swap left in .old and removes .new / .old (orange2 9)', async () => {
    const dir = freshDataDir('install-swap');
    const bin = tmpInstallBin(dir);
    const app = path.join(dir, 'app');
    const put = (rel, text) => { const f = path.join(app, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); };
    const OLD = { 'app/server.js': 'old server', 'app/gone.js': 'removed upstream', 'app/old-only/x.js': 'old folder', 'bin/ortoo-start.ps1': 'old start', 'modem/vardefm.exe': 'old modem', 'node/node.exe': 'old node', 'version.txt': 'Ortoo 1.0.0 (aaa)', 'ortoo.ico': 'icon 1', 'unins000.exe': 'inno', 'unins000.dat': 'inno log', 'is-1A2B3.tmp': 'inno new uninstaller', 'my-notes.txt': 'a user file', 'Tools/tool.exe': 'a user folder' };
    const NEW = { 'app/server.js': 'new server', 'app/public/app.js': 'new page', 'bin/ortoo-start.ps1': 'new start', 'modem/vardefm.exe': 'new modem', 'node/node.exe': 'new node', 'version.txt': 'Ortoo 2.0.0 (bbb)', 'ortoo.ico': 'icon 2', 'README.txt': 'guide' };
    const fresh = () => {
      fs.rmSync(app, { recursive: true, force: true });
      for (const [k, v] of Object.entries(OLD)) put(k, v);
      for (const [k, v] of Object.entries(NEW)) put(`.new/${k}`, v);
    };
    const texts = () => { const o = {}; for (const k of Object.keys(treeHashes(app))) o[k] = fs.readFileSync(path.join(app, k), 'utf8'); return o; };
    const want = { ...NEW, 'unins000.exe': 'inno', 'unins000.dat': 'inno log', 'is-1A2B3.tmp': 'inno new uninstaller', 'my-notes.txt': 'a user file', 'Tools/tool.exe': 'a user folder' };
    // (my-notes.txt, Tools: not Ortoo's: the swap leaves them where they are (review 1).)
    // (is-*.tmp: Inno writes its new uninstaller into {app} under such a name before the copy and renames it at the end.)
    const same = (a, b) => JSON.stringify(Object.entries(a).sort()) === JSON.stringify(Object.entries(b).sort());

    // 1. A plain swap.
    fresh();
    let r = await runInstall(bin, ['-Swap', '-App', app]);
    check(r.code === 0 && same(texts(), want), `exit 0; {app} = the new files and Inno's unins000.* only (${r.code}; ${JSON.stringify(Object.keys(texts()))})`);
    check(!fs.existsSync(path.join(app, '.new')) && !fs.existsSync(path.join(app, '.old')), 'no .new or .old left');
    check(!fs.existsSync(path.join(app, 'app', 'old-only')), 'a folder only the old install had is gone (no empty folders left)');
    // A .old already there (a broken update not cleaned up): refused, nothing moved.
    fresh();
    put('.old/bin/only-in-old.ps1', 'left by a broken update');
    const before0 = treeHashes(app);
    r = await runInstall(bin, ['-Swap', '-App', app]);
    check(r.code === 2 && JSON.stringify(treeHashes(app)) === JSON.stringify(before0), `-Swap with a .old already there: exit 2, nothing moved (${r.code})`);

    // 2. An old file held without delete sharing for 0.8 s (a scanner): retried, then done.
    fresh();
    let lock = await lockFile(path.join(app, 'bin', 'ortoo-start.ps1'));
    const released = sleep(800).then(() => lock.release());
    r = await runInstall(bin, ['-Swap', '-App', app]);
    await released;
    check(r.code === 0 && same(texts(), want) && /retr/i.test(r.text), `a file held for 0.8 s: retried, then exit 0 with the new files (${r.code})`);

    // 3. Held all along: everything moved back, the old install as it was, .new as it was (Inno removes it).
    fresh();
    const before = treeHashes(app);
    lock = await lockFile(path.join(app, 'bin', 'ortoo-start.ps1'));
    r = await runInstall(bin, ['-Swap', '-App', app]);
    await lock.release();
    check(r.code === 2 && /ortoo-start\.ps1/.test(r.text) && /old install is back/i.test(r.text), `held all along: exit 2, the file named, "the old install is back" (${r.code})`);
    // orange3 F: for Setup's own message: the file and the reason on lines of their own; no "..".
    // orange4 c: the reason by its Windows error code (32/33: in-use), not by its text (Windows' language).
    check(/^Failed file: bin\\ortoo-start\.ps1\r?$/m.test(r.text) && /^Reason: in-use\r?$/m.test(r.text) && !/\.\./.test(r.text),
      `held all along: "Failed file: bin\\ortoo-start.ps1" and "Reason: in-use", no ".." anywhere (orange3 F, orange4 c) (${(r.text.match(/^(Failed file|Reason): .*$/gm) || ['none']).join(' | ')})`);
    check(JSON.stringify(treeHashes(app)) === JSON.stringify(before), '{app} exactly as before the swap (old files, and .new as staged)');
    // a new file held: the same
    const before2 = treeHashes(app);
    lock = await lockFile(path.join(app, '.new', 'modem', 'vardefm.exe'));
    r = await runInstall(bin, ['-Swap', '-App', app]);
    await lock.release();
    check(r.code === 2 && JSON.stringify(treeHashes(app)) === JSON.stringify(before2), `a staged (new) file held: exit 2, {app} as before (${r.code})`);

    // 4. A file held WITH delete sharing (as node and most scanners open files): no obstacle.
    fresh();
    const holder = spawn(process.execPath, ['-e', "require('fs').openSync(process.env.OT_HOLD,'r');console.log('open');setInterval(()=>{},1000)"], { env: { ...process.env, OT_HOLD: path.join(app, 'modem', 'vardefm.exe') }, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
    cleanups.push(async () => { try { holder.kill(); } catch { /* gone */ } });
    await new Promise((res) => { holder.stdout.once('data', res); setTimeout(res, 3000); });
    r = await runInstall(bin, ['-Swap', '-App', app]);
    try { holder.kill(); } catch { /* gone */ }
    await sleep(300);
    check(r.code === 0 && fs.readFileSync(path.join(app, 'modem', 'vardefm.exe'), 'utf8') === 'new modem', `an old file open with delete sharing (node): exit 0, the new one in place (${r.code})`);
    fs.rmSync(path.join(app, '.old'), { recursive: true, force: true });

    // 5. -Clean after a broken swap (power cut). Phase 1 (old files going to .old): the old install back.
    const OLDTREE = () => { fs.rmSync(app, { recursive: true, force: true }); for (const [k, v] of Object.entries(OLD)) put(k, v); return texts(); };
    const oldTexts = OLDTREE();
    fresh();
    fs.mkdirSync(path.join(app, '.old', 'bin'), { recursive: true });
    fs.renameSync(path.join(app, 'bin', 'ortoo-start.ps1'), path.join(app, '.old', 'bin', 'ortoo-start.ps1'));
    r = await runInstall(bin, ['-Clean', '-App', app]);
    check(r.code === 0 && same(texts(), oldTexts), `-Clean after phase 1: exactly the old install (${r.code}; ${JSON.stringify(texts())})`);
    check(!fs.existsSync(path.join(app, '.new')) && !fs.existsSync(path.join(app, '.old')), '-Clean: .new and .old removed');
    r = await runInstall(bin, ['-Clean', '-App', app]);
    check(r.code === 0 && same(texts(), oldTexts), `-Clean with nothing to clean: exit 0, nothing changed (${r.code})`);
    // Phase 2 (new files going in): every old file in .old, some new ones in {app} (one the old install
    // did not have), the rest still in .new, the list of new files written first (.swap-in.txt).
    fresh();
    for (const k of Object.keys(OLD).filter((k) => !/^(unins|is-|my-notes|Tools)/.test(k))) {
      fs.mkdirSync(path.dirname(path.join(app, '.old', k)), { recursive: true });
      fs.renameSync(path.join(app, k), path.join(app, '.old', k));
    }
    fs.writeFileSync(path.join(app, '.swap-in.txt'), Object.keys(NEW).map((k) => k.replace(/\//g, '\\')).join('\r\n') + '\r\n');
    for (const k of ['app/server.js', 'app/public/app.js']) { fs.mkdirSync(path.dirname(path.join(app, k)), { recursive: true }); fs.renameSync(path.join(app, '.new', k), path.join(app, k)); }
    r = await runInstall(bin, ['-Clean', '-App', app]);
    check(r.code === 0 && same(texts(), oldTexts), `-Clean after phase 2: exactly the old install, no new file left (${r.code}; ${JSON.stringify(texts())}) (review 2)`);
    check(!fs.existsSync(path.join(app, '.swap-in.txt')) && !fs.existsSync(path.join(app, '.old')) && !fs.existsSync(path.join(app, '.new')), '-Clean: .swap-in.txt, .old and .new removed');
    // A swap that had finished (.swap-done, outside .old) but whose .old could not be removed: nothing put back.
    put('.old/app/only-in-old.js', 'removed upstream');
    put('.swap-done', '');
    r = await runInstall(bin, ['-Clean', '-App', app]);
    check(r.code === 0 && !fs.existsSync(path.join(app, 'app', 'only-in-old.js')) && !fs.existsSync(path.join(app, '.old')) && !fs.existsSync(path.join(app, '.swap-done')),
      `-Clean after a finished swap (.swap-done): nothing put back, .old and the mark removed (${r.code}) (review 3)`);
    // A real power cut in phase 2 (a test-only fault: -Swap exits, no undo, after 7 of the 8 new files went in):
    // its own .swap-in.txt lets -Clean give back exactly the old install.
    fresh();
    r = await runInstallEnv(bin, ['-Swap', '-App', app], { ORTOO_INSTALL_FAULT: 'swap-cut:7' });
    check(r.code === 9 && fs.existsSync(path.join(app, '.swap-in.txt')) && (fs.existsSync(path.join(app, 'app', 'public', 'app.js')) || fs.existsSync(path.join(app, 'README.txt'))), `the cut swap: exit 9, .swap-in.txt there, a new-only file already in place (${r.code})`);
    r = await runInstall(bin, ['-Clean', '-App', app]);
    check(r.code === 0 && same(texts(), oldTexts) && !fs.existsSync(path.join(app, '.swap-in.txt')), `-Clean after the cut swap: exactly the old install (${r.code}; ${JSON.stringify(texts())}) (review 2)`);
    // A plain swap leaves no mark or list behind.
    fresh();
    r = await runInstall(bin, ['-Swap', '-App', app]);
    check(r.code === 0 && !fs.existsSync(path.join(app, '.swap-done')) && !fs.existsSync(path.join(app, '.swap-in.txt')), `a swap leaves no .swap-done / .swap-in.txt (${r.code})`);
    fs.rmSync(path.join(app, '.new'), { recursive: true, force: true });
    // -Swap with nothing staged: refused, nothing moved
    const before3 = treeHashes(app);
    r = await runInstall(bin, ['-Swap', '-App', app]);
    check(r.code === 2 && JSON.stringify(treeHashes(app)) === JSON.stringify(before3), `-Swap with no .new: exit 2, nothing moved (${r.code})`);
  });

  await scenario('install-swap-denied', 'orange4 c: an old file of {app} whose delete is denied to this user (a security program, the file\'s permissions): -Swap exit 2, "Reason: access-denied" (by the Windows error code, not its text), {app} as before', async () => {
    const dir = freshDataDir('install-swap-denied');
    const bin = tmpInstallBin(dir);
    const app = path.join(dir, 'app');
    const put = (rel, text) => { const f = path.join(app, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); };
    put('bin/ortoo-start.ps1', 'old start'); put('version.txt', 'Ortoo 1.0.0 (aaa)');
    put('.new/bin/ortoo-start.ps1', 'new start'); put('.new/version.txt', 'Ortoo 2.0.0 (bbb)');
    const held = path.join(app, 'bin', 'ortoo-start.ps1');
    // (Windows' own tools: under Git Bash, whoami on PATH is another program.)
    const SYS32 = (n) => path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', n);
    const sid = (/S-1-[0-9-]+/.exec(spawnSync(SYS32('whoami.exe'), ['/user'], { encoding: 'utf8' }).stdout || '') || [''])[0];
    if (!sid) throw new Error('no SID from whoami /user');
    // Delete is allowed by the file's DELETE or by its folder's FILE_DELETE_CHILD: both denied (small item 4).
    const heldDir = path.dirname(held);
    const undeny = () => { for (const f of [held, heldDir]) spawnSync(SYS32('icacls.exe'), [f, '/remove:d', `*${sid}`], { encoding: 'utf8', windowsHide: true }); };
    cleanups.push(async () => { undeny(); });
    const before = treeHashes(app);   // (before the deny: the file cannot be read while it holds)
    const d = spawnSync(SYS32('icacls.exe'), [held, '/deny', `*${sid}:(D)`], { encoding: 'utf8', windowsHide: true });
    const dc = spawnSync(SYS32('icacls.exe'), [heldDir, '/deny', `*${sid}:(DC)`], { encoding: 'utf8', windowsHide: true });
    check(d.status === 0 && dc.status === 0, `icacls /deny delete on bin\\ortoo-start.ps1, delete-child on bin (${d.status}, ${dc.status})`);
    // The probe: a rename must be refused now, else the deny did not take on this PC (not -Swap's fault).
    let probe = 'refused';
    try { fs.renameSync(held, `${held}.probe`); probe = 'allowed'; fs.renameSync(`${held}.probe`, held); } catch (err) { if (probe === 'refused') probe = `refused (${err.code})`; }
    check(/^refused \((EPERM|EACCES)\)$/.test(probe), `setup: a rename of the denied file is refused (${probe}${/^allowed/.test(probe) ? ': the deny did not take (ACL), not a -Swap result' : ''})`);
    let r;
    try { r = await runInstall(bin, ['-Swap', '-App', app]); } finally { undeny(); }
    check(r.code === 2 && /^Failed file: bin\\ortoo-start\.ps1\r?$/m.test(r.text) && /^Reason: access-denied\r?$/m.test(r.text),
      `exit 2, "Failed file: bin\\ortoo-start.ps1", "Reason: access-denied" (${r.code}; ${(r.text.match(/^(Failed file|Reason): .*$/gm) || ['none']).join(' | ')})`);
    check(JSON.stringify(treeHashes(app)) === JSON.stringify(before), '{app} exactly as before (old files, .new as staged)');
  });

  await scenario('install-backup', 'ortoo-install.ps1 -Backup: app-<old version> (app, bin, modem, version.txt; no node\\) and data-<time>-before-<new> (settings, station, deliveries, relay queue, forms; no logs); last 2 / last 5 kept; a locked file = exit 2, nothing half-made', async () => {
    const dir = freshDataDir('install-backup');
    const bin = tmpInstallBin(dir);
    const app = path.join(dir, 'Programs', 'Ortoo');
    const files = {
      'app/server.js': 'server', 'app/public/index.html': '<html>', 'bin/ortoo-start.ps1': 'start', 'modem/vardefm.exe': 'vardefm 0.3.2-ortoo.6',
      'node/node.exe': 'node', 'version.txt': 'Ortoo 0.1.0 (abc1234), VardeFM 0.3.2-ortoo.6, Node 24.23.0, built 2026-12-05\r\n',
    };
    for (const [f, t] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(app, f)), { recursive: true }); fs.writeFileSync(path.join(app, f), t); }
    const data = path.join(dir, 'data');
    const dfiles = {
      'settings.json': '{"callsign": "K1ABC", "ortooPeers": ["W1AW"]}\n', 'station.json': '{"version": 1}\n', 'deliveries-2026-12.json': '[]',
      'relay-queue.json': '{"items": []}', 'relay-queue/item1.bin': Buffer.from([0, 255, 1, 2]), 'forms/forms.json': '{}', 'forms/A.html': '<p>',
      'ortoo-debug.log': 'log', 'ortoo-debug.log.old': 'old', 'logs/modem-20261205-120000.txt': 'modem log', 'port.txt': '3000 1\r\n', 'run.json': '{}',
    };
    for (const [f, t] of Object.entries(dfiles)) { fs.mkdirSync(path.dirname(path.join(data, f)), { recursive: true }); fs.writeFileSync(path.join(data, f), t); }
    const bk = path.join(data, 'backups');
    for (const v of ['0.0.8', '0.0.9']) { fs.mkdirSync(path.join(bk, `app-${v}`, 'app'), { recursive: true }); await sleep(1100); }
    for (const d of ['20200101-000000', '20200102-000000', '20200103-000000', '20200104-000000', '20200105-000000']) fs.mkdirSync(path.join(bk, `data-${d}-before-0.0.9`), { recursive: true });
    const r = await runInstall(bin, ['-Backup', '-App', app, '-Data', data, '-NewVersion', '0.1.1']);
    check(r.code === 0, `exit 0 (${r.code})`);
    const ab = path.join(bk, 'app-0.1.0');
    const appOk = ['app/server.js', 'app/public/index.html', 'bin/ortoo-start.ps1', 'modem/vardefm.exe', 'version.txt'].every((f) => readText(path.join(ab, f)) === files[f]);
    check(appOk && !fs.existsSync(path.join(ab, 'node')), `backups\\app-0.1.0: app, bin, modem, version.txt, no node\\ (${fs.existsSync(ab) ? fs.readdirSync(ab).join(', ') : 'missing'})`);
    const dbs = fs.existsSync(bk) ? fs.readdirSync(bk).filter((n) => /^data-\d{8}-\d{6}-before-0\.1\.1$/.test(n)) : [];
    const db = dbs.length === 1 ? path.join(bk, dbs[0]) : null;
    const want = ['settings.json', 'station.json', 'deliveries-2026-12.json', 'relay-queue.json', 'relay-queue/item1.bin', 'forms/forms.json', 'forms/A.html'];
    check(db && want.every((f) => fs.existsSync(path.join(db, f)) && Buffer.compare(fs.readFileSync(path.join(db, f)), fs.readFileSync(path.join(data, f))) === 0),
      `backups\\data-<time>-before-0.1.1: settings, station, deliveries, relay queue (incl. relay-queue\\), forms, byte for byte (${dbs.join(', ') || 'none'})`);
    check(db && ['ortoo-debug.log', 'ortoo-debug.log.old', 'logs', 'port.txt', 'run.json', 'backups'].every((f) => !fs.existsSync(path.join(db, f))), 'no logs, port.txt, run.json or backups\\ in the data backup');
    const names = fs.existsSync(bk) ? fs.readdirSync(bk).sort() : [];
    check(JSON.stringify(names.filter((n) => n.startsWith('app-'))) === '["app-0.0.9","app-0.1.0"]', `the last 2 app backups kept (${JSON.stringify(names.filter((n) => n.startsWith('app-')))})`);
    const dn = names.filter((n) => n.startsWith('data-'));
    check(dn.length === 5 && !dn.includes('data-20200101-000000-before-0.0.9') && dn.includes(dbs[0]), `the last 5 data backups kept (${JSON.stringify(dn)})`);
    check(!names.some((n) => /partial|tmp/i.test(n)), 'nothing half-made left');
    // A locked data file: refused, nothing made.
    const before = fs.readdirSync(bk).sort();
    const lock = await lockFile(path.join(data, 'relay-queue.json'));
    const r2 = await runInstall(bin, ['-Backup', '-App', app, '-Data', data, '-NewVersion', '0.1.2']);
    await lock.release();
    check(r2.code === 2 && /relay-queue\.json/.test(r2.text), `a locked relay-queue.json: exit 2, named (${r2.code})`);
    check(JSON.stringify(fs.readdirSync(bk).sort()) === JSON.stringify(before), `backups\\ unchanged: nothing half-made, nothing pruned (${JSON.stringify(fs.readdirSync(bk).sort())})`);
    // No data folder yet: the app backup only.
    const data2 = path.join(dir, 'data2');
    const r3 = await runInstall(bin, ['-Backup', '-App', app, '-Data', data2, '-NewVersion', '0.1.1']);
    check(r3.code === 0 && fs.existsSync(path.join(data2, 'backups', 'app-0.1.0', 'version.txt')) && !fs.readdirSync(path.join(data2, 'backups')).some((n) => n.startsWith('data-')),
      `no data folder yet: exit 0, the app backup only (${r3.code})`);
  });

  await scenario('install-migrate', 'ortoo-install.ps1 -Migrate from the stick bundle: settings, deliveries, relay queue, logs COPIED, the bundle\'s forms not (the bundle unchanged but MIGRATED.txt), downloadDir kept where it was; refused or skipped safely', async () => {
    const dir = freshDataDir('install-migrate');
    const bin = tmpInstallBin(dir);
    const received = path.join(dir, 'profile', 'Documents', 'Ortoo', 'Received');
    fs.mkdirSync(received, { recursive: true });
    const mkBundle = (name, settings) => {
      const b = path.join(dir, name, 'OrtooBundle');
      const files = {
        'Ortoo/settings.json': settings, 'Ortoo/deliveries-2026-11.json': '[{"id": 1}]', 'Ortoo/deliveries-2026-12.json': '[]',
        'Ortoo/relay-queue.json': '{"items": [{"id": "q1"}]}', 'Ortoo/relay-queue/q1.bin': Buffer.from([0, 255, 13, 10, 7]),
        'Ortoo/ortoo-debug.log': 'debug \u00e9\n', 'Ortoo/ortoo-debug.log.old': 'older\n', 'Ortoo/forms/forms.json': '{"forms": []}', 'Ortoo/forms/LAXNORTHEAST_ICS213.html': '<form>',
        'Ortoo/server.js': '// program', 'Ortoo/node_modules/x/index.js': '// dep', 'Ortoo/public/app.js': '// ui',
        'start-modem.ps1': BUNDLE_TEMPLATE.replace("'CHANGE_ME'    # input", "'CABLE Output'    # input").replace("'CHANGE_ME'    # output", "'CABLE Input'    # output").replace("'rts:COMx'", "'vox'"),
        'vardefm.exe': 'vardefm 0.3.2-ortoo.5',
      };
      for (const [f, t] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(b, f)), { recursive: true }); fs.writeFileSync(path.join(b, f), t); }
      return b;
    };
    const settingsNoDir = '{\n  "callsign": "K1ABC",\n  "recentPaths": ["C:\\\\x"],\n  "ortooPeers": [],\n  "note": "h\u00e9llo \u2713"\n}\n';
    const b = mkBundle('b1', settingsNoDir);
    const before = treeHashes(b);
    const data = path.join(dir, 'd1', 'Ortoo');
    const r = await runInstall(bin, ['-Migrate', '-Bundle', b, '-Data', data, '-OldReceived', received, '-Node', process.execPath]);
    check(r.code === 0, `exit 0 (${r.code})`);
    const copied = ['deliveries-2026-11.json', 'deliveries-2026-12.json', 'relay-queue.json', 'relay-queue/q1.bin', 'ortoo-debug.log', 'ortoo-debug.log.old'];
    check(copied.every((f) => fs.existsSync(path.join(data, f)) && Buffer.compare(fs.readFileSync(path.join(data, f)), fs.readFileSync(path.join(b, 'Ortoo', f))) === 0),
      'deliveries, relay queue (incl. relay-queue\\), both debug logs copied byte for byte');
    // (forms ship 4) Ortoo ships the forms: the bundle's forms\ is not copied.
    check(!fs.existsSync(path.join(data, 'forms')), 'the bundle\'s forms\\ not copied (Ortoo ships them)');
    let st = null;
    try { st = JSON.parse(readText(path.join(data, 'settings.json'))); } catch { /* below */ }
    check(st && st.callsign === 'K1ABC' && JSON.stringify(st.recentPaths) === '["C:\\\\x"]' && Array.isArray(st.ortooPeers) && st.ortooPeers.length === 0 && st.note === 'h\u00e9llo \u2713',
      `settings.json copied, every key kept (one-element and empty arrays, unicode) (${JSON.stringify(st)})`);
    check(st && st.downloadDir === received, `downloadDir was missing: set to the bundle's Received folder, ${received} (${st && st.downloadDir})`);
    check(['server.js', 'node_modules', 'public', 'start-modem.ps1', 'vardefm.exe'].every((f) => !fs.existsSync(path.join(data, f))), 'no program files copied');
    check(!fs.existsSync(`${data}.migrating`) && !(fs.existsSync(path.dirname(data)) && fs.readdirSync(path.dirname(data)).some((n) => /migrating/i.test(n))), 'no staging folder left');
    const after = treeHashes(b);
    const mig = readText(path.join(b, 'MIGRATED.txt')) || '';
    delete after['MIGRATED.txt'];
    check(JSON.stringify(after) === JSON.stringify(before), 'the bundle unchanged, byte for byte (only MIGRATED.txt added)');
    check(!/^\s*forms\\/m.test(mig), `MIGRATED.txt does not list forms\\ (${JSON.stringify((mig.match(/^\s*forms[^\r\n]*/m) || ['none'])[0])})`);
    check(mig && !/[^\x00-\x7F]/.test(mig) && mig.includes(data) && /twice/i.test(mig) && /relay-queue\.json/.test(mig), `MIGRATED.txt: ASCII, names the data folder, what was copied, and why not to run both (${mig.length} bytes)`);
    const F1_RE = /Received files and chat logs stay in/;
    check(!F1_RE.test(mig) && !F1_RE.test(r.text), 'F1: downloadDir set to the old Received folder (outside the bundle): no "Received files and chat logs stay in" line (MIGRATED.txt, output)');
    // Again: the data folder has settings.json now: nothing done.
    const d1 = treeHashes(data);
    const r2 = await runInstall(bin, ['-Migrate', '-Bundle', b, '-Data', data, '-OldReceived', received, '-Node', process.execPath]);
    check(r2.code === 1 && /settings\.json/.test(r2.text) && JSON.stringify(treeHashes(data)) === JSON.stringify(d1) && readText(path.join(b, 'MIGRATED.txt')) === mig,
      `a data folder with settings.json: exit 1 (nothing done), data and MIGRATED.txt untouched (${r2.code})`);
    // A bundle whose settings.json has its downloadDir: kept as it is; no old Received folder: none added.
    const b2 = mkBundle('b2', '{"callsign": "K1ABC", "downloadDir": "D:\\\\Radio\\\\Received"}');
    const data2 = path.join(dir, 'd2', 'Ortoo');
    const r3 = await runInstall(bin, ['-Migrate', '-Bundle', b2, '-Data', data2, '-OldReceived', received, '-Node', process.execPath]);
    let st2 = null;
    try { st2 = JSON.parse(readText(path.join(data2, 'settings.json'))); } catch { /* below */ }
    check(r3.code === 0 && st2 && st2.downloadDir === 'D:\\Radio\\Received', `its own downloadDir kept (${r3.code}, ${st2 && st2.downloadDir})`);
    check(!F1_RE.test(readText(path.join(b2, 'MIGRATED.txt')) || '') && !F1_RE.test(r3.text), 'F1: its own downloadDir outside the bundle: no "Received files and chat logs stay in" line');
    // F1 (migrate dry run 12-09): a downloadDir inside the bundle folder (here in other letter case): received
    // files and chat logs stay there; MIGRATED.txt and the output say so; settings.json byte for byte.
    const b8p = path.join(dir, 'b8', 'OrtooBundle');
    const inside = `${b8p.toUpperCase()}\\Received`;
    const s8 = `{\n  "callsign": "K1ABC",\n  "downloadDir": ${JSON.stringify(inside)}\n}\n`;
    const b8 = mkBundle('b8', s8);
    const data8 = path.join(dir, 'd8', 'Ortoo');
    const r10 = await runInstall(bin, ['-Migrate', '-Bundle', b8, '-Data', data8, '-OldReceived', received, '-Node', process.execPath]);
    const line8 = `Received files and chat logs stay in ${inside} (Settings > Chat Setup..., "Save received files to"). Keep that folder when you retire the bundle, or choose another folder there and move the files.`;
    const mig8 = readText(path.join(b8, 'MIGRATED.txt')) || '';
    check(r10.code === 0 && mig8.split(/\r?\n/).includes(line8) && r10.text.split(/\r?\n/).includes(line8),
      `F1: a downloadDir inside the bundle: MIGRATED.txt and the output have "${line8}" (${r10.code}; ${JSON.stringify((mig8.match(/^Received files[^\r\n]*/m) || ['none'])[0])})`);
    check(fs.existsSync(path.join(data8, 'settings.json')) && fs.readFileSync(path.join(data8, 'settings.json')).equals(Buffer.from(s8)), 'F1: settings.json byte for byte (no data moved, downloadDir unchanged)');
    // A sibling whose name only starts with the bundle folder's name is outside it.
    const b9p = path.join(dir, 'b9', 'OrtooBundle');
    const b9 = mkBundle('b9', JSON.stringify({ callsign: 'K1ABC', downloadDir: `${b9p}-old\\Received` }));
    const r11 = await runInstall(bin, ['-Migrate', '-Bundle', b9, '-Data', path.join(dir, 'd9', 'Ortoo'), '-OldReceived', received, '-Node', process.execPath]);
    check(r11.code === 0 && !F1_RE.test(r11.text) && !F1_RE.test(readText(path.join(b9, 'MIGRATED.txt')) || ''), `F1: <bundle>-old\\Received is outside the bundle: no such line (${r11.code})`);
    const b3 = mkBundle('b3', '{"callsign": "K1ABC"}');
    const data3 = path.join(dir, 'd3', 'Ortoo');
    const r4 = await runInstall(bin, ['-Migrate', '-Bundle', b3, '-Data', data3, '-OldReceived', path.join(dir, 'no-such-folder'), '-Node', process.execPath]);
    check(r4.code === 0 && readText(path.join(data3, 'settings.json')) === '{"callsign": "K1ABC"}', `no old Received folder: settings.json copied unchanged, no downloadDir added (${r4.code})`);
    // A data folder that exists without settings.json (logs from an earlier run): migrated into it, its files kept.
    const data4 = path.join(dir, 'd4', 'Ortoo');
    fs.mkdirSync(path.join(data4, 'logs'), { recursive: true });
    fs.writeFileSync(path.join(data4, 'logs', 'keep.txt'), 'keep');
    fs.mkdirSync(path.join(data4, 'forms'), { recursive: true });
    fs.writeFileSync(path.join(data4, 'forms', 'mine.html'), '<p>mine');
    const r5 = await runInstall(bin, ['-Migrate', '-Bundle', b3, '-Data', data4, '-OldReceived', received, '-Node', process.execPath]);
    check(r5.code === 0 && readText(path.join(data4, 'logs', 'keep.txt')) === 'keep' && fs.existsSync(path.join(data4, 'relay-queue', 'q1.bin')), `an existing data folder without settings.json: migrated into it, its files kept (${r5.code})`);
    check(r5.code === 0 && readText(path.join(data4, 'forms', 'mine.html')) === '<p>mine' && fs.readdirSync(path.join(data4, 'forms')).join() === 'mine.html',
      `(forms ship 4) a data folder that has forms\\: no clash, its forms\\ kept as it was (${r5.code}${/already has/.test(r5.text) ? ', ' + JSON.stringify((r5.text.match(/Not migrated[^\r\n]*/) || [''])[0]) : ''})`);
    // Nothing to migrate.
    const b5 = path.join(dir, 'b5', 'OrtooBundle');
    fs.mkdirSync(path.join(b5, 'Ortoo'), { recursive: true });
    const data5 = path.join(dir, 'd5', 'Ortoo');
    const r6 = await runInstall(bin, ['-Migrate', '-Bundle', b5, '-Data', data5, '-Node', process.execPath]);
    check(r6.code === 1 && !fs.existsSync(data5) && !fs.existsSync(path.join(b5, 'MIGRATED.txt')), `a bundle without settings.json: exit 1, nothing made (${r6.code})`);
    // A copy that fails (a locked file): nothing half-migrated.
    const b6 = mkBundle('b6', '{"callsign": "K1ABC"}');
    const data6 = path.join(dir, 'd6', 'Ortoo');
    const lock = await lockFile(path.join(b6, 'Ortoo', 'relay-queue.json'));
    const r7 = await runInstall(bin, ['-Migrate', '-Bundle', b6, '-Data', data6, '-OldReceived', received, '-Node', process.execPath]);
    await lock.release();
    check(r7.code === 2 && /relay-queue\.json/.test(r7.text) && !fs.existsSync(data6) && !fs.existsSync(path.join(b6, 'MIGRATED.txt'))
      && !(fs.existsSync(path.dirname(data6)) && fs.readdirSync(path.dirname(data6)).some((n) => /migrating/i.test(n))), `a locked relay-queue.json: exit 2, named; no data folder, no staging left, no MIGRATED.txt (${r7.code})`);
    // The bundle running: refused.
    const b7 = mkBundle('b7', '{"callsign": "K1ABC"}');
    const data7 = path.join(dir, 'd7', 'Ortoo');
    const mark = path.join(dir, 'got-ctrlc.txt');
    const bnode = linkExe(process.execPath, path.join(b7, 'node.exe'));
    const run = await launchConsole([bnode, standInJs(dir, mark)], 'node.exe', {});
    const r8 = await runInstall(bin, ['-Migrate', '-Bundle', b7, '-Data', data7, '-OldReceived', received, '-Node', process.execPath]);
    check(r8.code === 2 && new RegExp(`pid ${run.pid}`).test(r8.text) && !fs.existsSync(data7), `the bundle running: exit 2, named, nothing copied (${r8.code})`);
    check(alive(run.pid) && !fs.existsSync(mark), 'it still runs, no Ctrl+C reached it');
    // No -Data / -Bundle: refused (never a default data folder).
    const r9 = await runInstall(bin, ['-Migrate', '-Bundle', b3]);
    check(r9.code === 2 && /-Data/.test(r9.text), `no -Data: exit 2 (${r9.code})`);
    // What Station Setup then opens with: the bundle's start-modem.ps1 (the import).
    const v = await common(`$p = [pscustomobject]@{ DataDir = $env:OT_DATA; Settings = (Join-Path $env:OT_DATA 'settings.json') }
$o.v = Get-OrtooSetupValues $p (ConvertFrom-OrtooDeviceList $env:OT_PC) (Join-Path $env:OT_B 'start-modem.ps1')`, { OT_DATA: data, OT_B: b, OT_PC: DEV_PC });
    check(v.v && v.v.Source === 'bundle' && v.v.Callsign === 'K1ABC' && v.v.Values.audioIn === 'CABLE Output (VB-Audio Virtual Cable)' && v.v.Values.ptt === 'vox',
      `Station Setup then opens with the bundle's start-modem.ps1 values and the migrated call sign (${JSON.stringify(v.v && v.v.Values)})`);
  });

  await scenario('install-review', 'review findings on ortoo-install.ps1: a failed move into an existing data folder rolled back; -Migrate needs node first; the bundle check (order, only its programs, not our own parents; -Check too); prune / same-version failures are warnings; a leftover debug log is no clash; MIGRATED.txt nowhere = still migrated; -Check sees programs run from -App', async () => {
    const dir = freshDataDir('install-review');
    const bin = tmpInstallBin(dir);
    const received = path.join(dir, 'Received');
    fs.mkdirSync(received, { recursive: true });
    const mkB = (name) => {
      const b = path.join(dir, name, 'OrtooBundle');
      for (const [f, t] of Object.entries({ 'Ortoo/settings.json': '{"callsign": "K1ABC"}', 'Ortoo/relay-queue.json': '{"items": []}', 'Ortoo/relay-queue/q1.bin': 'q',
        'Ortoo/forms/forms.json': '{}', 'Ortoo/deliveries-2026-12.json': '[]', 'Ortoo/ortoo-debug.log': 'bundle log', 'README.txt': 'readme' })) {
        fs.mkdirSync(path.dirname(path.join(b, f)), { recursive: true });
        fs.writeFileSync(path.join(b, f), t);
      }
      return b;
    };
    const mig = (b, data, extra = [], env = {}) => runInstallEnv(bin, ['-Migrate', '-Bundle', b, '-Data', data, '-OldReceived', received, '-Node', process.execPath, ...extra], env);
    // 1. A move into an existing data folder that fails half-way: what was moved goes back; a rerun migrates.
    const b1 = mkB('b1');
    const d1 = path.join(dir, 'd1', 'Ortoo');
    fs.mkdirSync(path.join(d1, 'backups'), { recursive: true });
    const r1 = await mig(b1, d1, [], { ORTOO_INSTALL_FAULT: 'move:relay-queue' });
    const left = fs.readdirSync(d1).sort();
    check(r1.code === 2 && JSON.stringify(left) === '["backups"]', `a move failing half-way: exit 2, the data folder as before (${r1.code}, ${JSON.stringify(left)})`);
    check(!fs.existsSync(path.join(b1, 'MIGRATED.txt')) && !fs.readdirSync(path.dirname(d1)).some((n) => /migrating/i.test(n)), 'no MIGRATED.txt, no staging left');
    const r1b = await mig(b1, d1);
    check(r1b.code === 0 && fs.existsSync(path.join(d1, 'settings.json')) && fs.existsSync(path.join(d1, 'relay-queue', 'q1.bin')), `then migrated by a rerun (${r1b.code})`);
    // 2. No -Node (and no -App): refused before anything is made.
    const b2 = mkB('b2');
    const d2 = path.join(dir, 'd2', 'Ortoo');
    const r2 = await runInstallEnv(bin, ['-Migrate', '-Bundle', b2, '-Data', d2, '-OldReceived', received]);
    check(r2.code === 2 && /-Node/.test(r2.text) && !fs.existsSync(d2) && !fs.existsSync(`${d2}.migrating`), `no -Node: exit 2 saying so, nothing made (${r2.code})`);
    // 3a. A program that only names a bundle file (an editor on README.txt): not "the bundle running".
    const b3 = mkB('b3');
    const viewer = linkExe(process.execPath, path.join(dir, 'tools', 'viewer.exe'));
    const v = spawn(viewer, ['-e', 'setInterval(() => {}, 1000)', path.join(b3, 'README.txt')], { stdio: 'ignore', windowsHide: true });
    cleanups.push(async () => { try { v.kill(); } catch { /* gone */ } });
    await sleep(500);
    const r3 = await mig(b3, path.join(dir, 'd3', 'Ortoo'));
    check(r3.code === 0, `an editor-like program naming a bundle file (viewer.exe ...\\README.txt): migrated, exit 0 (${r3.code})`);
    try { v.kill(); } catch { /* gone */ }
    // 3b. Run by a parent whose command line names the bundle (Setup.exe run from C:\OrtooBundle): not refused.
    const b4 = mkB('b4');
    const d4 = path.join(dir, 'd4', 'Ortoo');
    // (-Command in plain text, so the parent's command line holds "<bundle>\setup.exe"; the script runs in a child.)
    const r4 = await new Promise((resolve) => {
      const env = { ...process.env };
      delete env.ORTOO_SETTINGS;
      const cmd = `$null = ${psq(path.join(b4, 'setup.exe'))}; & powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File ${psq(path.join(bin, 'ortoo-install.ps1'))} -Migrate -Bundle ${psq(b4)} -Data ${psq(d4)} -OldReceived ${psq(received)} -Node ${psq(process.execPath)}; 'EXIT=' + $LASTEXITCODE`;
      const p = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', cmd], { env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
      let so = '';
      p.stdout.on('data', (d) => { so += d; });
      p.stderr.on('data', (d) => { so += d; });
      p.on('exit', () => resolve({ out: so }));
    });
    check(/EXIT=0/.test(r4.out), `run by a PowerShell whose command line names the bundle: not refused (${(r4.out.match(/EXIT=\d+/) || ['none'])[0]})`);
    // 3c. Already migrated, the bundle running: exit 1 (nothing to do), not 2.
    const bnode = linkExe(process.execPath, path.join(b4, 'node.exe'));
    const mark = path.join(dir, 'got-ctrlc.txt');
    const run = await launchConsole([bnode, standInJs(dir, mark)], 'node.exe', {});
    const r5 = await mig(b4, d4);
    check(r5.code === 1, `already migrated while the bundle runs: exit 1 (${r5.code})`);
    for (const p of [run.pid, run.wrapper, run.conhost]) { try { process.kill(p); } catch { /* gone */ } }
    await waitFor(() => !alive(run.pid), 5000);
    // 3d. -Check -Bundle: the bundle's start-modem.ps1 running in its PowerShell counts (as -Migrate counts it).
    const b6 = mkB('b6');
    fs.writeFileSync(path.join(b6, 'start-modem.ps1'), 'Start-Sleep -Seconds 60\n');
    const pm = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(b6, 'start-modem.ps1')], { stdio: 'ignore', windowsHide: true });
    cleanups.push(async () => { try { pm.kill(); } catch { /* gone */ } });
    await sleep(1500);
    const dc = path.join(dir, 'dc');
    fs.mkdirSync(dc, { recursive: true });
    const r6 = await runInstallEnv(bin, ['-Check', '-Data', dc, '-Bundle', b6]);
    check(r6.code === 2 && new RegExp(`pid ${pm.pid}`).test(r6.text), `-Check -Bundle: the bundle's start-modem.ps1 running (powershell pid ${pm.pid}): exit 2, named (${r6.code})`);
    const r6b = await mig(b6, path.join(dir, 'd6', 'Ortoo'));
    check(r6b.code === 2 && new RegExp(`pid ${pm.pid}`).test(r6b.text), `-Migrate: the same, refused (${r6b.code})`);
    try { pm.kill(); } catch { /* gone */ }
    // 4. Backup: an old backup that can't be pruned, and the same version again over a locked copy: warnings, exit 0.
    const app = path.join(dir, 'Programs', 'Ortoo');
    for (const [f, t] of Object.entries({ 'app/server.js': 'new', 'version.txt': 'Ortoo 0.1.0 (def5678)\r\n' })) { fs.mkdirSync(path.dirname(path.join(app, f)), { recursive: true }); fs.writeFileSync(path.join(app, f), t); }
    const db = path.join(dir, 'db');
    const bk = path.join(db, 'backups');
    for (const vv of ['0.0.7', '0.0.8', '0.1.0']) { fs.mkdirSync(path.join(bk, `app-${vv}`, 'app'), { recursive: true }); fs.writeFileSync(path.join(bk, `app-${vv}`, 'app', 'server.js'), `old ${vv}`); await sleep(1100); }
    const l1 = await lockFile(path.join(bk, 'app-0.0.7', 'app', 'server.js'));
    const l2 = await lockFile(path.join(bk, 'app-0.1.0', 'app', 'server.js'));
    const r7 = await runInstallEnv(bin, ['-Backup', '-App', app, '-Data', db, '-NewVersion', '0.1.1']);
    await l1.release();
    await l2.release();
    // (Windows can't rename a folder with a file open in it: the new copy then gets a time stamp.)
    const newCopy = fs.readdirSync(bk).filter((n) => /^app-0\.1\.0(-\d{8}-\d{6})?$/.test(n)).find((n) => readText(path.join(bk, n, 'app', 'server.js')) === 'new');
    check(r7.code === 0 && newCopy && readText(path.join(bk, newCopy, 'version.txt')) === 'Ortoo 0.1.0 (def5678)\r\n',
      `the same version again over a locked old copy, and an old backup that can't be removed: exit 0, the new copy complete as app-0.1.0 or app-0.1.0-<time> (${r7.code}, ${newCopy}; ${JSON.stringify(fs.readdirSync(bk).sort())})`);
    check(/could not|warning/i.test(r7.text) && !fs.readdirSync(bk).some((n) => /\.partial$/.test(n)), 'the failures said as warnings; no .partial left');
    // 5. A data folder with only a leftover debug log: migrated, that log kept.
    const b8 = mkB('b8');
    const d8 = path.join(dir, 'd8', 'Ortoo');
    fs.mkdirSync(d8, { recursive: true });
    fs.writeFileSync(path.join(d8, 'ortoo-debug.log'), 'installed log');
    const r8 = await mig(b8, d8);
    check(r8.code === 0 && readText(path.join(d8, 'ortoo-debug.log')) === 'installed log' && fs.existsSync(path.join(d8, 'settings.json')), `a leftover ortoo-debug.log: migrated, that log kept (${r8.code})`);
    // 6. MIGRATED.txt can be written nowhere: still exit 0 (the data was migrated), said.
    const b9 = mkB('b9');
    fs.mkdirSync(path.join(b9, 'MIGRATED.txt'));
    const d9 = path.join(dir, 'd9', 'Ortoo');
    fs.mkdirSync(path.join(d9, 'MIGRATED.txt'), { recursive: true });
    const r9 = await mig(b9, d9);
    check(r9.code === 0 && fs.existsSync(path.join(d9, 'settings.json')) && /MIGRATED\.txt/.test(r9.text), `MIGRATED.txt can't be written anywhere: exit 0, said (${r9.code})`);
    // 7. -Check -App: a program run from the install folder (no port.txt, no run.json) counts.
    const anode = linkExe(process.execPath, path.join(app, 'node', 'node.exe'));
    const a = await launchConsole([anode, standInJs(dir, mark)], 'node.exe', {});
    const r10 = await runInstallEnv(bin, ['-Check', '-Data', dc, '-App', app, '-Bundle', path.join(dir, 'no-bundle')]);
    check(r10.code === 2 && new RegExp(`pid ${a.pid}`).test(r10.text), `-Check -App: a node.exe from <app>\\node running: exit 2, named (${r10.code})`);
  });

  await scenario('update-launcher', 'ortoo-update.ps1 (Help > Check for updates..., Install): Setup silent with its log, result.json, Ortoo started only when none runs on the data folder; never a second one (exit 0 / 5 / 7 / 2)', async () => {
    // Paths with spaces: the program folder, the download folder, each data folder.
    const root = path.join(workdir, 'update launcher');
    const app = path.join(root, 'Program Files', 'Ortoo');
    fs.mkdirSync(path.join(app, 'bin'), { recursive: true });
    // Start's stand-in: one line per run, with what it was given.
    fs.writeFileSync(path.join(app, 'bin', 'ortoo-start.ps1'), [
      '# ortoo-start.ps1 stand-in (scripts-test update-launcher): records its run.',
      'param([switch]$NoBrowser, [int]$Timeout = 20, [string]$Answer, [switch]$NoPageBox, [switch]$KeepModemOff)',
      '$line = "NoBrowser=$NoBrowser NoPageBox=$NoPageBox Answer=$Answer KeepModemOff=$KeepModemOff Settings=$env:ORTOO_SETTINGS"',
      "Add-Content -LiteralPath (Join-Path $PSScriptRoot 'started.txt') -Value $line",
      '',
    ].join('\r\n'));
    // Setup's stand-in: records its arguments, exits with FAKE_SETUP_EXIT.
    const dl = path.join(root, 'down loads');
    fs.mkdirSync(dl, { recursive: true });
    const setup = path.join(dl, 'Ortoo-0.1.2-Setup.cmd');
    fs.writeFileSync(setup, '@echo off\r\n>>"%~dp0args.txt" echo %*\r\nexit /b %FAKE_SETUP_EXIT%\r\n');
    const upd = path.join(REPO, 'bin', 'ortoo-update.ps1');
    check(fs.existsSync(upd), `${upd} is there`);
    // A pid that is gone, and one that runs but is not node.
    const gonePid = await new Promise((r) => { const p = spawn(process.execPath, ['-e', '0']); p.on('exit', () => r(p.pid)); });
    const other = spawn('ping.exe', ['-n', '60', '127.0.0.1'], { stdio: 'ignore', windowsHide: true });
    cleanups.push(async () => { try { other.kill(); } catch { /* gone */ } });
    const q = (s) => `'${String(s).replace(/'/g, "''")}'`;
    let n = 0;
    for (const [exit, running, wantStart, what] of [
      [0, null, true, 'exit 0, nothing running: the new Ortoo started'],
      [0, process.pid, false, 'exit 0, an Ortoo running (node): none started'],
      [5, process.pid, false, 'exit 5, the old Ortoo restarted by Setup (node): none started'],
      [5, null, true, 'exit 5, nothing running: Ortoo started'],
      [7, process.pid, false, 'exit 7, the old Ortoo still running (node): none started'],
      [2, gonePid, true, 'exit 2, port.txt naming a pid that is gone: Ortoo started'],
      [5, other.pid, true, 'exit 5, port.txt naming a pid that is not node: Ortoo started'],
      ['missing', null, true, 'Setup missing: exit -1 with the reason, Ortoo started'],
    ]) {
      const data = path.join(root, `data ${++n}`);
      fs.mkdirSync(path.join(data, 'updates'), { recursive: true });
      if (running) fs.writeFileSync(path.join(data, 'port.txt'), `${HTTP} ${running}`);
      for (const f of [path.join(dl, 'args.txt'), path.join(app, 'bin', 'started.txt')]) fs.rmSync(f, { force: true });
      const exe = exit === 'missing' ? path.join(dl, 'no-such-Setup.exe') : setup;
      const r = await ps(`$ErrorActionPreference = 'Stop'; & ${q(upd)} -Setup ${q(exe)} -Version '0.1.2' -Data ${q(data)} -App ${q(app)} -From '0.1.1'; exit $LASTEXITCODE`,
        { ORTOO_SETTINGS: path.join(data, 'settings.json'), FAKE_SETUP_EXIT: String(exit) });
      const log = path.join(data, 'updates', 'setup-0.1.2.log');
      const args = readText(path.join(dl, 'args.txt'));
      if (exit === 'missing') check(args === null, `${what}: no Setup run`);
      else check(args !== null && args.trim() === `/VERYSILENT /SUPPRESSMSGBOXES /NORESTART /LOG="${log}" /DATADIR="${data}"`, `${what}: Setup's arguments ${JSON.stringify(args && args.trim())}`);
      const raw = fs.existsSync(path.join(data, 'updates', 'result.json')) ? fs.readFileSync(path.join(data, 'updates', 'result.json')) : null;
      let res = null;
      try { res = JSON.parse(raw.toString('utf8')); } catch { /* none, or not JSON */ }
      const wantExit = exit === 'missing' ? -1 : exit;
      check(raw && raw[0] !== 0xEF && res && res.version === '0.1.2' && res.from === '0.1.1' && res.exit === wantExit && res.log === log
        && Math.abs(Date.parse(res.at) - Date.now()) < 120000 && (exit === 'missing' ? typeof res.error === 'string' && res.error.length > 0 : res.error === undefined),
      `${what}: result.json (UTF-8, no BOM) ${raw ? raw.toString('utf8').replace(/\s+/g, ' ') : 'missing'}`);
      const started = readText(path.join(app, 'bin', 'started.txt'));
      const startLines = started ? started.trim().split(/\r?\n/) : [];
      if (wantStart) check(startLines.length === 1 && startLines[0] === `NoBrowser=True NoPageBox=True Answer=no KeepModemOff=True Settings=${path.join(data, 'settings.json')}`, `${what}: Start run once, -NoBrowser -NoPageBox -Answer no -KeepModemOff (Modem off V1: an update keeps the modem off), ORTOO_SETTINGS (${JSON.stringify(startLines)})`);
      else check(startLines.length === 0, `${what}: Start not run (${JSON.stringify(startLines)})`);
      // Stage 3: <data>\updates\update.log says what it did (Setup's exit; started, or why not).
      const ul = (readText(path.join(data, 'updates', 'update.log')) || '').trim().split(/\r?\n/).map((l) => l.replace(/^\S+ /, ''));
      const setupLine = `update to 0.1.2: Setup exit ${wantExit}${exit === 'missing' && res && res.error ? ` (${res.error})` : ''}`;
      const startLine = wantStart ? (running ? `update to 0.1.2: pid ${running} is not an Ortoo running: Ortoo started` : 'update to 0.1.2: no Ortoo running: Ortoo started')
        : `update to 0.1.2: Ortoo runs on this data folder (pid ${running}): not started`;
      check(ul.length === 2 && ul[0] === setupLine && ul[1] === startLine, `${what}: update.log "${setupLine}", "${startLine}" (${JSON.stringify(ul)})`);
      check(r.code === 0, `${what}: exit 0 (${r.code}${r.err.trim() ? `; ${r.err.trim().split(/\r?\n/)[0]}` : ''})`);
    }
    // Stage 2 review: what goes wrong around Setup never keeps Ortoo from being started.
    const bdl = path.join(root, '[x] down loads');
    fs.mkdirSync(bdl, { recursive: true });
    const bsetup = path.join(bdl, 'Ortoo-0.1.2-Setup.cmd');
    fs.writeFileSync(bsetup, '@echo off\r\n>>"%~dp0args.txt" echo %*\r\nif exist "%OT_PENDING%" copy /y "%OT_PENDING%" "%~dp0pending-seen.txt" >nul\r\nexit /b %FAKE_SETUP_EXIT%\r\n');
    for (const [kind, what] of [
      ['result-dir', 'result.json cannot be written (a folder of that name): Ortoo started all the same'],
      ['port-dir', 'port.txt cannot be read (a folder of that name): Ortoo started'],
      ['brackets', 'Setup in a folder with [brackets]: Setup run, its exit in result.json'],
      ['pending', 'pending.json written before Setup ({ version, from }), deleted after result.json'],
    ]) {
      const data = path.join(root, `data ${++n}`);
      const updates = path.join(data, 'updates');
      fs.mkdirSync(updates, { recursive: true });
      // Folders by both names: the .tmp it is written to first, and the file it then replaces.
      if (kind === 'result-dir') for (const f of ['result.json', 'result.json.tmp']) fs.mkdirSync(path.join(updates, f));
      if (kind === 'port-dir') fs.mkdirSync(path.join(data, 'port.txt'));
      for (const f of [path.join(bdl, 'args.txt'), path.join(bdl, 'pending-seen.txt'), path.join(app, 'bin', 'started.txt')]) fs.rmSync(f, { force: true });
      const r = await ps(`$ErrorActionPreference = 'Stop'; & ${q(upd)} -Setup ${q(bsetup)} -Version '0.1.2' -Data ${q(data)} -App ${q(app)} -From '0.1.1'; exit $LASTEXITCODE`,
        { ORTOO_SETTINGS: path.join(data, 'settings.json'), FAKE_SETUP_EXIT: '0', OT_PENDING: path.join(updates, 'pending.json') });
      const started = readText(path.join(app, 'bin', 'started.txt'));
      const startLines = started ? started.trim().split(/\r?\n/) : [];
      check(startLines.length === 1, `${what}: Start run once (${JSON.stringify(startLines)})`);
      check(r.code === 0, `${what}: exit 0 (${r.code}${r.err.trim() ? `; ${r.err.trim().split(/\r?\n/)[0]}` : ''})`);
      if (kind === 'brackets' || kind === 'pending') {
        let res = null;
        try { res = JSON.parse(fs.readFileSync(path.join(updates, 'result.json'), 'utf8')); } catch { /* none */ }
        check(readText(path.join(bdl, 'args.txt')) !== null && res && res.exit === 0, `${what}: Setup run, result.json exit 0 (${JSON.stringify(res)})`);
      }
      if (kind === 'pending') {
        let seen = null;
        try { seen = JSON.parse(readText(path.join(bdl, 'pending-seen.txt'))); } catch { /* none */ }
        check(seen && seen.version === '0.1.2' && seen.from === '0.1.1', `${what}: Setup saw pending.json ${JSON.stringify(seen)}`);
        check(!fs.existsSync(path.join(updates, 'pending.json')), `${what}: pending.json gone afterwards (${fs.readdirSync(updates).join(', ')})`);
      }
    }
    // Modem off V1: a failed update leaves the old install, whose Start may not know -KeepModemOff:
    // then it is started without it (today's Starts would only ignore it; an advanced one would refuse it).
    {
      const what = 'an old Start without -KeepModemOff';
      const oldApp = path.join(root, 'Program Files', 'Ortoo old');
      fs.mkdirSync(path.join(oldApp, 'bin'), { recursive: true });
      fs.writeFileSync(path.join(oldApp, 'bin', 'ortoo-start.ps1'), [
        '# ortoo-start.ps1 stand-in, an older one (scripts-test update-launcher): records its run.',
        'param([switch]$NoBrowser, [int]$Timeout = 20, [string]$Answer, [switch]$NoPageBox)',
        '$line = "NoBrowser=$NoBrowser NoPageBox=$NoPageBox Answer=$Answer Settings=$env:ORTOO_SETTINGS"',
        "Add-Content -LiteralPath (Join-Path $PSScriptRoot 'started.txt') -Value $line",
        '',
      ].join('\r\n'));
      const data = path.join(root, `data ${++n}`);
      fs.mkdirSync(path.join(data, 'updates'), { recursive: true });
      const r = await ps(`$ErrorActionPreference = 'Stop'; & ${q(upd)} -Setup ${q(bsetup)} -Version '0.1.2' -Data ${q(data)} -App ${q(oldApp)} -From '0.1.1'; exit $LASTEXITCODE`,
        { ORTOO_SETTINGS: path.join(data, 'settings.json'), FAKE_SETUP_EXIT: '5' });
      const started = readText(path.join(oldApp, 'bin', 'started.txt'));
      const lines = started ? started.trim().split(/\r?\n/) : [];
      check(r.code === 0 && lines.length === 1 && lines[0] === `NoBrowser=True NoPageBox=True Answer=no Settings=${path.join(data, 'settings.json')}`,
        `${what}: Start run once, without -KeepModemOff (exit ${r.code}; ${JSON.stringify(lines)})`);
    }
    // Stage 3: two launchers at once (a late start after Ortoo gave up waiting, then Install again):
    // Setup runs once; the second leaves result.json to the first.
    const sdl = path.join(root, 'slow down loads');
    fs.mkdirSync(sdl, { recursive: true });
    const ssetup = path.join(sdl, 'Ortoo-0.1.2-Setup.cmd');
    fs.writeFileSync(ssetup, '@echo off\r\n>>"%~dp0args.txt" echo %*\r\nping -n 4 127.0.0.1 >nul\r\nexit /b 0\r\n');
    {
      const what = 'two launchers at once';
      const data = path.join(root, `data ${++n}`);
      fs.mkdirSync(path.join(data, 'updates'), { recursive: true });
      for (const f of [path.join(sdl, 'args.txt'), path.join(app, 'bin', 'started.txt')]) fs.rmSync(f, { force: true });
      const cmd = `$ErrorActionPreference = 'Stop'; & ${q(upd)} -Setup ${q(ssetup)} -Version '0.1.2' -Data ${q(data)} -App ${q(app)} -From '0.1.1'; exit $LASTEXITCODE`;
      const env = { ORTOO_SETTINGS: path.join(data, 'settings.json') };
      const rs = await Promise.all([ps(cmd, env), sleep(300).then(() => ps(cmd, env))]);
      const args = readText(path.join(sdl, 'args.txt'));
      const lines = args ? args.trim().split(/\r?\n/) : [];
      check(lines.length === 1, `${what}: Setup run once (${JSON.stringify(lines)})`);
      const started = readText(path.join(app, 'bin', 'started.txt'));
      check(started && started.trim().split(/\r?\n/).length === 1, `${what}: Start run once (${JSON.stringify(started)})`);
      let res = null;
      try { res = JSON.parse(fs.readFileSync(path.join(data, 'updates', 'result.json'), 'utf8')); } catch { /* none */ }
      check(res && res.exit === 0 && rs.every((r) => r.code === 0), `${what}: result.json exit 0 (the first's), both exit 0 (${JSON.stringify(res)}; ${rs.map((r) => r.code).join(', ')})`);
      // (stage 3 review 4) the second says so in update.log.
      const ul = (readText(path.join(data, 'updates', 'update.log')) || '').trim().split(/\r?\n/).map((l) => l.replace(/^\S+ /, ''));
      check(ul.filter((l) => l === 'update to 0.1.2: another launcher runs (update.lock): left to it').length === 1 && ul.filter((l) => /: Setup exit 0$/.test(l)).length === 1,
        `${what}: update.log, once each: "another launcher runs (update.lock): left to it", "Setup exit 0" (${JSON.stringify(ul)})`);
    }
    // (stage 3 review 6) an update.lock file left by a launcher that crashed: no hold on it, Setup runs.
    // (stage 3 review 4) the version already installed (a launcher started late, after the update it
    // was for went through another one): no Setup, result.json exit 0, Ortoo started.
    for (const [kind, what] of [['stale-lock', 'an update.lock left over'], ['installed', '<app>\\version.txt already names 0.1.2']]) {
      const data = path.join(root, `data ${++n}`);
      fs.mkdirSync(path.join(data, 'updates'), { recursive: true });
      for (const f of [path.join(dl, 'args.txt'), path.join(app, 'bin', 'started.txt')]) fs.rmSync(f, { force: true });
      const vt = path.join(app, 'version.txt');
      if (kind === 'stale-lock') fs.writeFileSync(path.join(data, 'updates', 'update.lock'), '');
      if (kind === 'installed') fs.writeFileSync(vt, 'Ortoo 0.1.2 (abcdef1234567890abcdef1234567890abcdef12), VardeFM 0.3.2-ortoo.6, Node 24.23.0, built 2026-12-18T00:00:00Z\r\n');
      const r = await ps(`$ErrorActionPreference = 'Stop'; & ${q(upd)} -Setup ${q(setup)} -Version '0.1.2' -Data ${q(data)} -App ${q(app)} -From '0.1.1'; exit $LASTEXITCODE`,
        { ORTOO_SETTINGS: path.join(data, 'settings.json'), FAKE_SETUP_EXIT: '0' });
      fs.rmSync(vt, { force: true });
      let res = null;
      try { res = JSON.parse(fs.readFileSync(path.join(data, 'updates', 'result.json'), 'utf8')); } catch { /* none */ }
      const ran = readText(path.join(dl, 'args.txt')) !== null;
      const started = (readText(path.join(app, 'bin', 'started.txt')) || '').trim().split(/\r?\n/).filter(Boolean).length;
      const ul = (readText(path.join(data, 'updates', 'update.log')) || '').trim().split(/\r?\n/).map((l) => l.replace(/^\S+ /, ''));
      if (kind === 'stale-lock') check(ran && res && res.exit === 0 && started === 1 && r.code === 0, `${what}: Setup run, result.json exit 0, Start run, exit 0 (${ran}, ${JSON.stringify(res)}, ${started}, ${r.code})`);
      else check(!ran && res && res.exit === 0 && started === 1 && r.code === 0 && ul[0] === 'update to 0.1.2: Ortoo 0.1.2 is installed already: Setup not run',
        `${what}: no Setup, result.json exit 0, Start run, update.log says why (${ran}, ${JSON.stringify(res)}, ${started}, ${JSON.stringify(ul)})`);
    }
  });

  await scenario('hand-start', 'tools\\update\\hand-start.ps1 (the by-hand update check): starts an installed test build ("Ortoo Test") with ORTOO_UPDATE_API (local only), ORTOO_UPDATE_AS a=0.1.1,b=0.1.2, ORTOO_UPDATE_REAL_SETUP=1 and its data folder\'s ORTOO_SETTINGS; refuses a release, a copy with no version.txt, an address not on this PC', async () => {
    const root = path.join(workdir, 'hand start');
    const hs = path.join(REPO, 'tools', 'update', 'hand-start.ps1');
    const J = JSON.stringify;
    check(fs.existsSync(hs), `${hs} is there`);
    const q = (s) => `'${String(s).replace(/'/g, "''")}'`;
    // An installed copy's stand-in: its version.txt, and a Start that records what it was given.
    const app = (name, version) => {
      const a = path.join(root, name);
      fs.mkdirSync(path.join(a, 'bin'), { recursive: true });
      if (version) fs.writeFileSync(path.join(a, 'version.txt'), `Ortoo ${version} (abcdef1234567890abcdef1234567890abcdef12), VardeFM 0.3.2-ortoo.6, Node 24.23.0, built 2026-12-18T00:00:00Z\r\n`);
      fs.writeFileSync(path.join(a, 'bin', 'ortoo-start.ps1'), [
        '# ortoo-start.ps1 stand-in (scripts-test hand-start): records its run.',
        'param([switch]$NoBrowser, [int]$Timeout = 20, [string]$Answer, [switch]$NoPageBox)',
        '$line = "NoBrowser=$NoBrowser Api=$env:ORTOO_UPDATE_API As=$env:ORTOO_UPDATE_AS Real=$env:ORTOO_UPDATE_REAL_SETUP Cmd=$env:ORTOO_UPDATE_CMD Settings=$env:ORTOO_SETTINGS"',
        "Add-Content -LiteralPath (Join-Path $PSScriptRoot 'started.txt') -Value $line",
        '',
      ].join('\r\n'));
      return a;
    };
    const data = path.join(root, "data o'test");
    fs.mkdirSync(data, { recursive: true });
    const run = (a, extra = '') => ps(`$ErrorActionPreference = 'Stop'; & ${q(hs)} -App ${q(a)} -Data ${q(data)} ${extra}; exit $LASTEXITCODE`, { ORTOO_UPDATE_CMD: 'C:\\not-used.js' });
    const started = (a) => (readText(path.join(a, 'bin', 'started.txt')) || '').trim().split(/\r?\n/).filter(Boolean);
    const settings = path.join(data, 'settings.json');

    const a1 = app('test a', '0.1.1-dev+0123456789ab.a');
    let r = await run(a1, '-NoBrowser');
    check(r.code === 0 && J(started(a1)) === J([`NoBrowser=True Api=http://127.0.0.1:7999 As=a=0.1.1,b=0.1.2 Real=1 Cmd= Settings=${settings}`]),
      `a test build: Start run once with the defaults, -NoBrowser, ORTOO_UPDATE_CMD cleared (exit ${r.code}; ${J(started(a1))})`);
    const a2 = app('test b', '0.1.1-dev+0123456789ab.b');
    r = await run(a2, "-Api 'http://127.0.0.1:3561' -As 'b=0.1.2'");
    check(r.code === 0 && J(started(a2)) === J([`NoBrowser=False Api=http://127.0.0.1:3561 As=b=0.1.2 Real=1 Cmd= Settings=${settings}`]), `-Api and -As given, the browser left to Start (exit ${r.code}; ${J(started(a2))})`);
    for (const [name, version, extra, re, what] of [
      ['release', '0.1.1', '', /not a test build/, 'a release (version.txt "Ortoo 0.1.1")'],
      ['no version', null, '', /no version\.txt/, 'no version.txt'],
      ['far api', '0.1.1-dev+0123456789ab.a', "-Api 'http://example.com:7999'", /127\.0\.0\.1/, 'an -Api not on this PC'],
    ]) {
      const a = app(name, version);
      r = await run(a, extra);
      const text = `${r.out}\n${r.err}`;
      check(r.code === 1 && started(a).length === 0 && re.test(text), `${what}: exit 1, Start not run, says why (exit ${r.code}; ${JSON.stringify(text.trim().split(/\r?\n/)[0])})`);
    }
  });

  // (0.1.10 B) The by-hand forms update: a release build never uses ORTOO_FORMS_API.
  await scenario('forms-hand-start', 'tools\\update\\forms-hand-start.ps1 (the by-hand forms update): starts an installed test build with ORTOO_FORMS_API (local only), ORTOO_UPDATE_START_MS 5000 and its data folder\'s ORTOO_SETTINGS, the update test variables cleared; refuses a release build, a copy with no version.txt, an address not on this PC', async () => {
    const root = path.join(workdir, 'forms hand start');
    const hs = path.join(REPO, 'tools', 'update', 'forms-hand-start.ps1');
    const J = JSON.stringify;
    check(fs.existsSync(hs), `${hs} is there`);
    const raw = fs.readFileSync(hs);
    check(![...raw].some((b) => b > 127) && raw.includes('\r\n') && !/[^\r]\n/.test(raw.toString('latin1')), 'ASCII, CRLF');
    const q = (s) => `'${String(s).replace(/'/g, "''")}'`;
    const app = (name, version) => {
      const a = path.join(root, name);
      fs.mkdirSync(path.join(a, 'bin'), { recursive: true });
      if (version) fs.writeFileSync(path.join(a, 'version.txt'), `Ortoo ${version} (abcdef1234567890abcdef1234567890abcdef12), VardeFM 0.3.2-ortoo.7, Node 24.23.0, built 2026-12-31T00:00:00Z\r\n`);
      fs.writeFileSync(path.join(a, 'bin', 'ortoo-start.ps1'), [
        '# ortoo-start.ps1 stand-in (scripts-test forms-hand-start): records its run.',
        'param([switch]$NoBrowser, [int]$Timeout = 20, [string]$Answer, [switch]$NoPageBox)',
        '$line = "NoBrowser=$NoBrowser Forms=$env:ORTOO_FORMS_API Start=$env:ORTOO_UPDATE_START_MS Api=$env:ORTOO_UPDATE_API As=$env:ORTOO_UPDATE_AS Real=$env:ORTOO_UPDATE_REAL_SETUP Cmd=$env:ORTOO_UPDATE_CMD Settings=$env:ORTOO_SETTINGS"',
        "Add-Content -LiteralPath (Join-Path $PSScriptRoot 'started.txt') -Value $line",
        '',
      ].join('\r\n'));
      return a;
    };
    const data = path.join(root, "data o'test");
    fs.mkdirSync(data, { recursive: true });
    const run = (a, extra = '') => ps(`$ErrorActionPreference = 'Stop'; & ${q(hs)} -App ${q(a)} -Data ${q(data)} ${extra}; exit $LASTEXITCODE`,
      { ORTOO_UPDATE_CMD: 'C:\\not-used.js', ORTOO_UPDATE_API: 'http://127.0.0.1:1', ORTOO_UPDATE_AS: '0.1.1', ORTOO_UPDATE_REAL_SETUP: '1' });
    const started = (a) => (readText(path.join(a, 'bin', 'started.txt')) || '').trim().split(/\r?\n/).filter(Boolean);
    const settings = path.join(data, 'settings.json');
    const a1 = app('test a', '0.1.10-dev+0123456789ab.a');
    let r = await run(a1, '-NoBrowser');
    check(r.code === 0 && J(started(a1)) === J([`NoBrowser=True Forms=http://127.0.0.1:7998 Start=5000 Api= As= Real= Cmd= Settings=${settings}`]),
      `a test build: Start run once, ORTOO_FORMS_API the default, the update variables cleared (exit ${r.code}; ${J(started(a1))})`);
    const a2 = app('test no label', '0.1.10-dev+0123456789ab');
    r = await run(a2, "-Api 'http://localhost:3561'");
    check(r.code === 0 && J(started(a2)) === J([`NoBrowser=False Forms=http://localhost:3561 Start=5000 Api= As= Real= Cmd= Settings=${settings}`]), `a test build without a label, -Api given (exit ${r.code}; ${J(started(a2))})`);
    for (const [name, version, extra, re, what] of [
      ['release', '0.1.10', '', /not a test build/, 'a release build (version.txt "Ortoo 0.1.10")'],
      ['no version', null, '', /no version\.txt/, 'no version.txt'],
      ['far api', '0.1.10-dev+0123456789ab.a', "-Api 'http://example.com:7998'", /127\.0\.0\.1/, 'an -Api not on this PC'],
    ]) {
      const a = app(name, version);
      r = await run(a, extra);
      const text = `${r.out}\n${r.err}`;
      check(r.code === 1 && started(a).length === 0 && re.test(text), `${what}: exit 1, Start not run, says why (exit ${r.code}; ${JSON.stringify(text.trim().split(/\r?\n/)[0])})`);
    }
    // That copy's node.exe: running its app\server.js (Ortoo): refused, Start not run; (0.1.10) running
    // another script (the fake GitHub, serve-forms-fake.js, as the by-hand kit runs it): started.
    const idle = 'setTimeout(() => {}, 60000);\n';
    for (const [name, script, refused] of [
      ['test running', (a) => path.join(a, 'app', 'server.js'), true],
      ['test fake', () => path.join(root, 'gobox', 'serve-forms-fake.js'), false],
    ]) {
      const a = app(name, '0.1.10-dev+0123456789ab.a');
      fs.mkdirSync(path.join(a, 'node'), { recursive: true });
      fs.copyFileSync(process.execPath, path.join(a, 'node', 'node.exe'));
      fs.mkdirSync(path.dirname(script(a)), { recursive: true });
      fs.writeFileSync(script(a), idle);
      const live = spawn(path.join(a, 'node', 'node.exe'), [script(a)], { stdio: 'ignore', windowsHide: true });
      try {
        await new Promise((res) => setTimeout(res, 500));
        r = await run(a, '-NoBrowser');
        const text = `${r.out}\n${r.err}`;
        const first = JSON.stringify(text.trim().split(/\r?\n/)[0]);
        if (refused) {
          check(r.code === 1 && started(a).length === 0 && /is running/.test(text) && text.includes(String(live.pid)),
            `that copy's Ortoo running (node.exe ${live.pid}, app\\server.js): exit 1, Start not run, says so (exit ${r.code}; ${first})`);
        } else {
          check(r.code === 0 && started(a).length === 1,
            `that copy's node.exe running serve-forms-fake.js (${live.pid}), not Ortoo: Start run once (exit ${r.code}; ${first})`);
        }
      } finally { live.kill(); await new Promise((res) => { if (live.exitCode !== null) res(); else live.once('exit', res); }); }
    }
  });

  await modemScenarios({ checkStarted });
}

// ------------------------------------------------------------- Modem off --
// bin\ortoo-modem.ps1 (Modem off V1): -Off / -On -Id <id>, run by Ortoo's server (POST /api/modem)
// outside its job; its result in <data>\modem-power.json { id, op, code, summary, details, at }.

const MODEM_PS1 = path.join(REPO, 'bin', 'ortoo-modem.ps1');
const powerOf = (dir) => { try { return JSON.parse(readText(path.join(dir, 'modem-power.json'))); } catch { return null; } };
const settingsOf = (dir) => { try { return JSON.parse(readText(path.join(dir, 'settings.json'))); } catch { return {}; } };
function setMark(dir, on) {
  const s = settingsOf(dir);
  s.modemOff = on;
  fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify(s, null, 2));
}
// ortoo-modem.ps1 -Off|-On -Id <id> run directly, as the server's launcher runs it (ORTOO_SETTINGS,
// the dev layout's ORTOO_VARDEFM / ORTOO_NODE). The consoles it reports are ended at the scenario's end.
function runModem(dir, op, id, { env = {}, timeout = 30, args = [] } = {}) {
  if (!startedConsoles.has(dir)) {
    startedConsoles.set(dir, new Set());
    cleanups.push(() => endStarted(dir));
  }
  return new Promise((resolve) => {
    const at = Date.now();
    const p = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', MODEM_PS1, op === 'on' ? '-On' : '-Off', '-Id', id, '-Timeout', String(timeout), ...args], {
      env: { ...process.env, ORTOO_SETTINGS: path.join(dir, 'settings.json'), ORTOO_VARDEFM: VARDEFM, ORTOO_NODE: process.execPath, ...env },
      stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
    });
    let text = '';
    p.stdout.on('data', (d) => { text += d; });
    p.stderr.on('data', (d) => { text += d; });
    p.on('exit', (code) => {
      for (const m of text.matchAll(/console (\d+)\)/g)) startedConsoles.get(dir).add(Number(m[1]));
      out(`   modem ${op}: exit ${code} in ${((Date.now() - at) / 1000).toFixed(1)} s`);
      text.trim().split(/\r?\n/).filter(Boolean).forEach((l) => out(`     | ${l}`));
      resolve({ code, text, at, ms: Date.now() - at, power: powerOf(dir) });
    });
  });
}
async function postModem(on) {
  try {
    const r = await fetch(`http://127.0.0.1:${HTTP}/api/modem`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: `http://127.0.0.1:${HTTP}` }, body: JSON.stringify({ on }) });
    return { status: r.status, text: await r.text() };
  } catch (err) { return { status: 0, text: err.message }; }
}
const stateOf = async () => { const x = await getJson(HTTP, '/api/state'); return x && x.state ? x.state : null; };
// The last stop.log block's head and SUMMARY line.
function lastStopBlock(dir) {
  const t = readText(path.join(dir, 'stop.log')) || '';
  const blocks = t.split(/^(?==== )/m);
  return blocks[blocks.length - 1] || '';
}
// A stand-in Ortoo (node, its own console) for run.json's "ortoo": -Off / -On must keep it.
async function standInOrtoo(dir) {
  const mark = path.join(dir, 'ortoo-got-ctrlc.txt');
  const js = path.join(dir, 'stand-in-ortoo.js');
  fs.writeFileSync(js, `process.on('SIGINT', () => require('fs').writeFileSync(${JSON.stringify(mark)}, String(Date.now())));\nsetInterval(() => {}, 1000);\n`);
  const info = await launchConsole([process.execPath, js], 'node.exe', {});
  return { ...info, mark };
}

async function modemScenarios({ checkStarted }) {
  await scenario('modem-off-on', 'Modem off V1 through the page: POST /api/modem off runs the real ortoo-modem.ps1 -Off (Ctrl+C, PTT released, run.json keeps Ortoo), then on (-On: run-modem.ps1 in its own console, run.json, linked again)', async () => {
    const { dir, st, rig } = scratchStation('modem-off-on');
    const s0 = await checkStarted(dir, st, await runStart(dir));
    const ortooPid = s0.run.ortoo.pid;
    const modemPid = s0.run.modem.pid;
    const gone = watchExits([modemPid]);
    let at = Date.now();
    let r = await postModem(false);
    check(r.status === 202, `POST /api/modem {on: false}: 202 (${r.status} ${r.text})`);
    let x = await waitFor(async () => { const s = await stateOf(); return s && s.modemOff && s.modemOff.phase === 'off' ? s : null; }, 30000);
    check(x, `state.modemOff.phase "off" (${JSON.stringify(x ? x.modemOff : (await stateOf() || {}).modemOff)})`);
    check(gone[modemPid] && alive(ortooPid), `the modem (pid ${modemPid}) gone, Ortoo (pid ${ortooPid}) still runs`);
    const last = rig.cmds().slice(-1)[0];
    check(last && last.line === 'T 0' && last.at >= at, `rigctld's last line is a "T 0" after the POST: PTT released by the modem (${last ? `${last.line}, ${last.at - at} ms after` : 'none'})`);
    let p = powerOf(dir);
    check(p && p.op === 'off' && p.code === 0 && p.summary === 'The modem stopped and released PTT.' && Array.isArray(p.details) && p.details.some((l) => /^modem pid \d+ .*Ctrl\+C sent; exited \(code 0\)/.test(l)),
      `modem-power.json: off, code 0, "The modem stopped and released PTT.", the Ctrl+C line (${JSON.stringify(p)})`);
    let run = readRun(dir) || {};
    check(run.ortoo && run.ortoo.pid === ortooPid && run.ortoo.started === s0.run.ortoo.started && !run.modem && !run.station,
      `run.json keeps Ortoo's entry, no modem, no station block (${JSON.stringify(run)})`);
    const b = lastStopBlock(dir);
    check(/^=== \d{4}-\d\d-\d\d \d\d:\d\d:\d\d exit 0 ===\r?\n/.test(b) && b.includes('SUMMARY: Modem off: The modem stopped and released PTT.'), `stop.log: "exit 0", "SUMMARY: Modem off: ..." (${JSON.stringify(b.slice(0, 200))})`);
    check(settingsOf(dir).modemOff === true, `settings.json "modemOff": true (${settingsOf(dir).modemOff})`);
    check(await portFree(CMD) && await portFree(KISS), 'the modem\'s ports are free (for another program)');
    // On again.
    at = Date.now();
    r = await postModem(true);
    check(r.status === 202, `POST /api/modem {on: true}: 202 (${r.status} ${r.text})`);
    x = await waitFor(async () => { const s = await stateOf(); return s && s.modemOff === null && s.modem && s.modem.name === 'VardeFM' ? s : null; }, 60000);
    check(x, `state.modemOff null and linked to the modem again (${JSON.stringify(x ? x.modem : await stateOf())})`);
    p = powerOf(dir);
    check(p && p.op === 'on' && p.code === 0 && p.summary === 'The modem is on.', `modem-power.json: on, code 0, "The modem is on." (${JSON.stringify(p)})`);
    run = readRun(dir) || {};
    const list = await procList();
    const c = run.modem ? consoleOf(run.modem.pid, list) : {};
    if (c.con) startedConsoles.get(dir).add(c.con.ProcessId);
    check(run.ortoo && run.ortoo.pid === ortooPid && run.modem && run.modem.pid !== modemPid && c.prog && c.prog.ExecutablePath && c.prog.ExecutablePath.toLowerCase() === VARDEFM.toLowerCase()
      && c.wrap && (c.wrap.CommandLine || '').toLowerCase().includes(RUN_MODEM_PS1.toLowerCase()) && c.con && c.con.Name === 'conhost.exe',
    `run.json: Ortoo kept, the new modem under run-modem.ps1 in its own conhost console (${JSON.stringify(run)})`);
    check(run.station && run.station.ptt === st.ptt && run.station.audioIn === st.audioIn, `run.json's station block again (${JSON.stringify(run.station)})`);
    check(settingsOf(dir).modemOff === false, `settings.json "modemOff": false (${settingsOf(dir).modemOff})`);
    check(rig.lines.some((l) => l.at >= at && l.line === '(connect)'), 'the new modem connected to the fake rigctld (its PTT)');
    // Stop Ortoo stops both as always.
    const rs = await runStop(dir);
    check(rs.code === 0 && rs.summary === 'Ortoo stopped. The modem stopped and released PTT.', `Stop afterwards: exit 0, both by Ctrl+C (${rs.code}, ${JSON.stringify(rs.summary)})`);
  });

  await scenario('stop-modem-off', 'Stop Ortoo while the modem is off (Modem off through the page): Ortoo stopped, "The modem was off."; the mark stays (the next Start turns the modem on)', async () => {
    const { dir, st } = scratchStation('stop-modem-off');
    const s0 = await checkStarted(dir, st, await runStart(dir));
    const r = await postModem(false);
    check(r.status === 202, `POST /api/modem {on: false}: 202 (${r.status} ${r.text})`);
    const x = await waitFor(async () => { const s = await stateOf(); return s && s.modemOff && s.modemOff.phase === 'off' ? s : null; }, 30000);
    check(x && !alive(s0.run.modem.pid), `the modem off (${JSON.stringify(x ? x.modemOff : null)})`);
    const rs = await runStop(dir);
    check(rs.code === 0 && rs.summary === 'Ortoo stopped. The modem was off.', `Stop: exit 0, "Ortoo stopped. The modem was off." (${rs.code}, ${JSON.stringify(rs.summary)})`);
    check(!alive(s0.run.ortoo.pid) && settingsOf(dir).modemOff === true, `Ortoo gone; settings.json "modemOff" still true (${settingsOf(dir).modemOff})`);
  });

  await scenario('modem-busy', '(review F2) Start\'s mutex held: -Off gives up after 10 s (inside the server\'s 30 s wait): exit 2, "busy", the modem untouched', async () => {
    const dir = freshDataDir('modem-busy');
    writeSettings(dir);
    const flag = path.join(dir, 'held.txt');
    const holder = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command',
      `. ${psq(COMMON_PS1)}; $m = Get-OrtooStartMutex (Get-OrtooPaths); $null = $m.WaitOne(); Set-Content -LiteralPath ${psq(flag)} 'held'; Start-Sleep -Seconds 60`], {
      env: { ...process.env, ORTOO_SETTINGS: path.join(dir, 'settings.json') }, stdio: 'ignore', windowsHide: true,
    });
    cleanups.push(() => { try { process.kill(holder.pid); } catch { /* gone */ } });
    try {
      check(await waitFor(() => fs.existsSync(flag), 20000), 'another holds Start\'s mutex');
      const r = await runModem(dir, 'off', 'busy-1');
      check(r.code === 2 && r.power && r.power.summary === 'Start Ortoo for this station is busy: try again in a moment.' && r.ms >= 9000 && r.ms < 20000,
        `exit 2 "busy" after about 10 s (${r.code}, ${(r.ms / 1000).toFixed(1)} s, ${JSON.stringify(r.power && r.power.summary)})`);
    } finally { try { process.kill(holder.pid); } catch { /* gone */ } }
  });

  await scenario('modem-on-ortoo-gone', '(review F3) Ortoo ends while Turn modem on starts the modem (a Stop from the Start menu): the modem stopped again, exit 1, run.json without it', async () => {
    const { dir } = scratchStation('modem-on-ortoo-gone');
    // A stand-in Ortoo that ends the moment the modem's command port answers.
    const js = path.join(dir, 'stand-in-ortoo-leaves.js');
    fs.writeFileSync(js, `const net = require('net');\nsetInterval(() => { const c = net.connect(${CMD}, '127.0.0.1', () => { c.destroy(); process.exit(0); }); c.on('error', () => {}); }, 100);\n`);
    const ortoo = await launchConsole([process.execPath, js], 'node.exe', {});
    fs.writeFileSync(path.join(dir, 'run.json'), runJson(ortoo, null));
    const r = await runModem(dir, 'on', 'gone-1', { timeout: 20 });
    check(!alive(ortoo.pid), `the stand-in Ortoo ended when the modem listened (pid ${ortoo.pid})`);
    check(r.code === 1 && r.power && r.power.summary === 'Ortoo stopped while the modem started, so the modem was stopped again.',
      `exit 1, "Ortoo stopped while the modem started, so the modem was stopped again." (${r.code}, ${JSON.stringify(r.power && r.power.summary)})`);
    const m = /modem pid (\d+): started/.exec(r.text);
    check(m && !alive(Number(m[1])), `the modem it started (pid ${m && m[1]}) is gone`);
    const run = readRun(dir);
    check(!run || !run.modem, `run.json names no modem (${JSON.stringify(run)})`);
  });

  const R1_SUMMARY = 'run.json could not be read, so the modem could not be found: it may still be running. Press Ctrl+C in the modem window.';
  await scenario('modem-off-keeprun', '(round 2, review F6) run.json is never removed while Ortoo may run: Ortoo\'s entry that does not resolve (another start time) is kept as it is; an unreadable run.json is left alone, and (0.1.9 R1) Modem off then says so and exits 2, never "not running"', async () => {
    const dir = freshDataDir('modem-off-keeprun');
    writeSettings(dir);
    const ortoo = await standInOrtoo(dir);
    const mark = path.join(dir, 'modem-got-ctrlc.txt');
    const modem = await launchConsole([process.execPath, standInExitJs(dir, 'modem', mark, 100)], 'node.exe', {});
    const entry = { pid: ortoo.pid, started: '2001-01-01T00:00:00.0000000Z', exe: ortoo.exe };
    fs.writeFileSync(path.join(dir, 'run.json'), JSON.stringify({ ortoo: entry, modem: { pid: modem.pid, started: modem.started, exe: modem.exe } }, null, 2));
    let r = await runModem(dir, 'off', 'keep-1');
    check(r.code === 0 && fs.existsSync(mark), `the modem stopped by its Ctrl+C (exit ${r.code})`);
    const run = readRun(dir);
    check(run && run.ortoo && JSON.stringify(run.ortoo) === JSON.stringify(entry) && !run.modem && !run.station, `run.json keeps Ortoo's entry as it was, no modem (${JSON.stringify(run)})`);
    fs.writeFileSync(path.join(dir, 'run.json'), '{ broken');
    r = await runModem(dir, 'off', 'keep-2');
    check(readText(path.join(dir, 'run.json')) === '{ broken', `an unreadable run.json: left as it is (${JSON.stringify(readText(path.join(dir, 'run.json')))})`);
    // (0.1.9, review R1) Never "The modem was not running": it cannot tell. Exit 2: the modem counts as still on.
    const p = r.power || {};
    check(r.code === 2 && p.code === 2 && p.summary === R1_SUMMARY, `exit 2, "${R1_SUMMARY}" (exit ${r.code}, ${JSON.stringify(p.summary)})`);
    check(Array.isArray(p.details) && p.details.some((l) => /^run\.json could not be read: /.test(l)) && !/not running/i.test(`${p.summary} ${(p.details || []).join(' ')}`),
      `the reason in the details, no "not running" (${JSON.stringify(p.details)})`);
  });

  await scenario('modem-off-hung', 'Modem off with a modem that ignores Ctrl+C: as Stop does, ended by force 5 s after the Ctrl+C with the WARNING; exit 1 (off); Ortoo\'s entry kept, Ortoo not touched', async () => {
    const dir = freshDataDir('modem-off-hung');
    writeSettings(dir);
    const ortoo = await standInOrtoo(dir);
    const mark = path.join(dir, 'got-ctrlc.txt');
    const modem = await launchConsole([process.execPath, standInJs(dir, mark)], 'node.exe', {});
    fs.writeFileSync(path.join(dir, 'run.json'), runJson(ortoo, modem));
    const gone = watchExits([modem.pid]);
    const r = await runModem(dir, 'off', 'hung-1');
    const got = Number(readText(mark));
    const after = gone[modem.pid] && got ? gone[modem.pid] - got : null;
    check(got > 0 && after !== null && after >= 4900 && after < 6500, `the stand-in got the Ctrl+C and was ended ${after === null ? '(not at all)' : `${(after / 1000).toFixed(1)} s`} after it (5 s wanted)`);
    check(r.code === 1, `exit code 1 (${r.code})`);
    const p = r.power;
    check(p && p.id === 'hung-1' && p.op === 'off' && p.code === 1 && /^The modem had to be ended by force\. Check the radio is NOT transmitting\. .*unplug/.test(p.summary)
      && p.details.some((l) => /^WARNING: the modem did not stop by itself and was ended by force\./.test(l)) && p.details.some((l) => /^modem pid \d+ .*killed/.test(l)),
    `modem-power.json: id, off, code 1, "had to be ended by force", the WARNING and "killed" lines (${JSON.stringify(p)})`);
    check(typeof p.at === 'string' && Math.abs(Date.parse(p.at) - Date.now()) < 60000, `modem-power.json "at": now (${p && p.at})`);
    const run = readRun(dir) || {};
    check(run.ortoo && run.ortoo.pid === ortoo.pid && !run.modem, `run.json keeps Ortoo, no modem (${JSON.stringify(run)})`);
    check(alive(ortoo.pid) && !fs.existsSync(ortoo.mark), 'Ortoo (its stand-in) still runs and got no Ctrl+C');
    check(/exit 1 ===/.test(lastStopBlock(dir)) && /SUMMARY: Modem off: The modem had to be ended by force/.test(lastStopBlock(dir)), `stop.log: exit 1, "Modem off: ..." (${JSON.stringify(lastStopBlock(dir).slice(0, 200))})`);
  });

  await scenario('modem-off-noconsole', 'Modem off with a modem the Ctrl+C cannot reach: never ended by force; exit 2, "Press Ctrl+C in the modem window", the modem counts as still on, run.json keeps it', async () => {
    const dir = freshDataDir('modem-off-noconsole');
    writeSettings(dir);
    const ortoo = await standInOrtoo(dir);
    const mark = path.join(dir, 'got-ctrlc.txt');
    const m = spawn(process.execPath, [standInJs(dir, mark)], { detached: true, stdio: 'ignore', windowsHide: true });
    m.unref();
    cleanups.push(async () => { try { process.kill(m.pid); } catch { /* gone */ } });
    await sleep(300);
    const modem = { pid: m.pid, started: await startedOf(m.pid), exe: process.execPath };
    fs.writeFileSync(path.join(dir, 'run.json'), runJson(ortoo, modem));
    const before = readText(path.join(dir, 'run.json'));
    const r = await runModem(dir, 'off', 'nc-1');
    await sleep(300);
    check(alive(m.pid), 'the modem still runs (not ended by force)');
    check(r.code === 2, `exit code 2 (${r.code})`);
    const p = r.power;
    check(p && p.code === 2 && /^The modem could not be sent its Ctrl\+C\. Press Ctrl\+C in the modem window \(ending it by force could leave the radio transmitting\)\.$/.test(p.summary),
      `modem-power.json: code 2, "could not be sent its Ctrl+C. Press Ctrl+C in the modem window (...)" (${JSON.stringify(p)})`);
    check(readText(path.join(dir, 'run.json')) === before, 'run.json unchanged (the modem still runs)');
  });

  await scenario('modem-off-none', 'Modem off with no modem running (run.json names Ortoo only, or a modem pid that is gone): exit 0, "The modem was not running.", run.json keeps Ortoo', async () => {
    const dir = freshDataDir('modem-off-none');
    writeSettings(dir);
    const ortoo = await standInOrtoo(dir);
    fs.writeFileSync(path.join(dir, 'run.json'), JSON.stringify({ ...JSON.parse(runJson(ortoo, null)), modem: { pid: 999999, started: '2026-01-01T00:00:00.0000000Z', exe: VARDEFM } }, null, 2));
    const r = await runModem(dir, 'off', 'none-1');
    check(r.code === 0 && r.power && r.power.code === 0 && r.power.summary === 'The modem was not running.', `exit 0, "The modem was not running." (${r.code}, ${JSON.stringify(r.power)})`);
    const run = readRun(dir) || {};
    check(run.ortoo && run.ortoo.pid === ortoo.pid && !run.modem, `run.json keeps Ortoo, no modem (${JSON.stringify(run)})`);
  });

  await scenario('modem-on-refused', 'Turn modem on refused before anything starts: a port held by another program (named, as VARA FM would be), a sound device not listed, no Ortoo in run.json; nothing started, run.json unchanged', async () => {
    const { dir } = scratchStation('modem-on-refused');
    const ortoo = await standInOrtoo(dir);
    fs.writeFileSync(path.join(dir, 'run.json'), runJson(ortoo, null));
    const before = readText(path.join(dir, 'run.json'));
    const progs = ourPrograms(await procList());
    const holder = await holdPort(CMD + 1);
    let r = await runModem(dir, 'on', 'port-1');
    const want = `port ${CMD + 1}, which the modem needs, is in use by node.exe (${process.execPath}). Close that program, then turn the modem on again.`;
    check(r.code === 1 && r.power && r.power.op === 'on' && r.power.code === 1 && r.power.summary.toLowerCase() === want.toLowerCase(), `port held: exit 1, "${want}" (${r.code}, ${JSON.stringify(r.power)})`);
    check(!/started \(console/.test(r.text) && readText(path.join(dir, 'run.json')) === before && JSON.stringify(ourPrograms(await procList())) === JSON.stringify(progs), 'nothing started, run.json unchanged');
    await new Promise((res) => holder.close(() => res()));
    writeStation(dir, { audioOut: 'Speakers (No Such Device 99)' });
    r = await runModem(dir, 'on', 'dev-1');
    check(r.code === 1 && r.power && /^the radio interface is not plugged in, or Windows gave it a new name\. Not found: .*No Such Device 99.*Plug it into the same USB port as before, or run Ortoo Station Setup to choose it again\.$/.test(r.power.summary),
      `a device not listed: exit 1, "the radio interface is not plugged in ... Not found: ..." (${r.code}, ${JSON.stringify(r.power)})`);
    check(!/started \(console/.test(r.text) && readText(path.join(dir, 'run.json')) === before, 'nothing started, run.json unchanged');
    writeStation(dir);
    // (review F2) The script keeps inside the server's wait (60 s for Turn modem on): past -StartBy
    // (35 s by default) it starts no modem.
    r = await runModem(dir, 'on', 'late-1', { args: ['-StartBy', '0'] });
    check(r.code === 1 && r.power && r.power.summary === 'Turn modem on took too long before the modem could start (more than 0 s): try again.' && !/started \(console/.test(r.text) && readText(path.join(dir, 'run.json')) === before,
      `past -StartBy: exit 1, "Turn modem on took too long ...", nothing started, run.json unchanged (${r.code}, ${JSON.stringify(r.power && r.power.summary)})`);
    fs.writeFileSync(path.join(dir, 'run.json'), runJson(null, null));
    r = await runModem(dir, 'on', 'no-ortoo-1');
    check(r.code === 1 && r.power && /^Ortoo is not running from Start Ortoo/.test(r.power.summary) && !/started \(console/.test(r.text), `no Ortoo in run.json: exit 1, "Ortoo is not running from Start Ortoo ..." (${r.code}, ${JSON.stringify(r.power)})`);
  });

  await scenario('modem-on-stops', 'Turn modem on, the modem stops at once (its PTT cannot be opened): exit 1, the reason from its log (logs\\modem-*.txt) quoted; run.json without it; the log reason of a COM port in use names VARA FM', async () => {
    const { dir } = scratchStation('modem-on-stops', { ptt: `rigctld:127.0.0.1:${RIG + 7}` });
    const ortoo = await standInOrtoo(dir);
    fs.writeFileSync(path.join(dir, 'run.json'), runJson(ortoo, null));
    const r = await runModem(dir, 'on', 'stops-1', { timeout: 20 });
    check(r.code === 1 && r.power && r.power.code === 1 && /^the modem stopped at once \(exit code \d+\): .*cannot reach rigctld at 127\.0\.0\.1:4548.*Its window says why\.$/.test(r.power.summary),
      `exit 1, "the modem stopped at once (exit code N): ... cannot reach rigctld at 127.0.0.1:4548 ... Its window says why." (${r.code}, ${JSON.stringify(r.power)})`);
    const run = readRun(dir) || {};
    check(run.ortoo && run.ortoo.pid === ortoo.pid && !run.modem, `run.json keeps Ortoo, no modem (${JSON.stringify(run)})`);
    // The reason as taken from a modem log: the last error line, without its time; a COM port in use named.
    const o = await common(`
$o.com = Get-OrtooModemLogReason @('--- Ortoo modem log 2026-12-27 ---', '10:00:00.000Z vardefm 0.3.2', '10:00:00.100Z Error: cannot open serial port COM5: Access is denied. (os error 5)', '10:00:00.200Z ')
$o.rig = Get-OrtooModemLogReason @('10:00:00.100Z Error: cannot reach rigctld at 127.0.0.1:4532: refused')
$o.plain = Get-OrtooModemLogReason @('10:00:00.000Z starting', '10:00:00.100Z something odd')
$o.none = Get-OrtooModemLogReason @()
`);
    check(o.com === 'Error: cannot open serial port COM5: Access is denied. (os error 5) COM5 is in use by another program, such as VARA FM: close it, then turn the modem on again.',
      `a COM port in use: the line, then "COM5 is in use by another program, such as VARA FM ..." (${JSON.stringify(o.com)})`);
    check(o.rig === 'Error: cannot reach rigctld at 127.0.0.1:4532: refused' && o.plain === 'something odd' && o.none === '', `other lines: the error line, else the last line, else '' (${JSON.stringify([o.rig, o.plain, o.none])})`);
  });

  await scenario('start-keep-off', 'Start and the modem-off mark: -KeepModemOff starts Ortoo only (no modem, no port check: VARA FM may hold them); a Start while Ortoo runs with the mark only opens the page; after a full Stop, a plain Start turns the modem on (mark cleared)', async () => {
    const { dir, st } = scratchStation('start-keep-off');
    setMark(dir, true);
    const holder = await holdPort(CMD);   // another program on the modem's port, as VARA FM on 8300
    let r = await runStart(dir, { extra: ['-KeepModemOff'] });
    check(r.code === 0 && /Ortoo pid \d+: started/.test(r.text) && !/modem pid \d+: started/.test(r.text) && !/Not started/.test(r.text), `-KeepModemOff: exit 0, Ortoo started, no modem, no refusal (${r.code})`);
    check(/the modem stays off/i.test(r.text), 'Start says the modem stays off');
    let run = readRun(dir) || {};
    check(run.ortoo && !run.modem && !run.station, `run.json: Ortoo only (${JSON.stringify(run)})`);
    check(settingsOf(dir).modemOff === true, 'the mark kept');
    const x = await waitFor(async () => { const s = await stateOf(); return s && s.modemOff ? s : null; }, 15000);
    check(x && x.modemOff.phase === 'off' && x.vara === 'offline', `Ortoo is up with the modem off (${JSON.stringify(x && x.modemOff)})`);
    // A second Start (the Start menu) while Ortoo runs with the mark: only the page.
    const ortooPid = run.ortoo.pid;
    r = await runStart(dir);
    check(r.code === 0 && !/started \(console/.test(r.text) && /Ortoo pid \d+: already running/.test(r.text) && /The modem is off \(Modem off in Ortoo\): only the page is opened\./.test(r.text) && !/Not started/.test(r.text),
      `Start while Ortoo runs with the modem off: exit 0, nothing started, "The modem is off (Modem off in Ortoo): only the page is opened." (${r.code})`);
    run = readRun(dir) || {};
    check(run.ortoo && run.ortoo.pid === ortooPid && !run.modem && settingsOf(dir).modemOff === true, 'run.json and the mark unchanged');
    // A full Stop: the mark stays; the next plain Start turns the modem on.
    const rs = await runStop(dir);
    check(rs.code === 0, `Stop: exit 0 (${rs.code}, ${JSON.stringify(rs.summary)})`);
    check(settingsOf(dir).modemOff === true, 'after Stop the mark is still there (Stop does not change it)');
    await new Promise((res) => holder.close(() => res()));
    r = await runStart(dir);
    await checkStarted(dir, st, r);
    check(/The modem was off: Start turns it on/.test(r.text) && settingsOf(dir).modemOff === false, `a plain Start: "The modem was off: Start turns it on", the mark cleared (${settingsOf(dir).modemOff})`);
    const y = await stateOf();
    check(y && y.modemOff === null, `Ortoo up with the modem on (state.modemOff ${JSON.stringify(y && y.modemOff)})`);
  });
}

// runInstall with extra environment variables.
function runInstallEnv(bin, argv, env = {}) {
  const saved = {};
  for (const k of Object.keys(env)) { saved[k] = process.env[k]; process.env[k] = env[k]; }
  const p = runInstall(bin, argv);
  for (const k of Object.keys(env)) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  return p;
}

// bin\ortoo-install.ps1 and what it dot-sources, copied to <dir>\tmp\bin (as the installer's {tmp}).
function tmpInstallBin(dir) {
  const bin = path.join(dir, 'tmp', 'bin');
  fs.mkdirSync(bin, { recursive: true });
  for (const f of ['ortoo-install.ps1', 'ortoo-common.ps1', 'ortoo-json.js']) {
    const src = path.join(REPO, 'bin', f);
    if (fs.existsSync(src)) fs.copyFileSync(src, path.join(bin, f));
  }
  return bin;
}

// ortoo-install.ps1 with these arguments; ORTOO_SETTINGS removed from its environment.
function runInstall(bin, argv) {
  return new Promise((resolve) => {
    const env = { ...process.env };
    delete env.ORTOO_SETTINGS;
    const p = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(bin, 'ortoo-install.ps1'), ...argv], { env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let text = '';
    p.stdout.on('data', (d) => { text += d; });
    p.stderr.on('data', (d) => { text += d; });
    p.on('exit', (code) => {
      out(`   install ${argv[0]}: exit ${code}`);
      text.trim().split(/\r?\n/).filter(Boolean).slice(0, 12).forEach((l) => out(`     | ${l}`));
      resolve({ code, text });
    });
  });
}

// A file held open with no sharing by another process (as an antivirus or a running program can).
// The path goes in the environment, not the command line: a command line naming a path under an
// OrtooBundle folder counts as the bundle running.
function lockFile(file) {
  return new Promise((resolve) => {
    const p = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      "$f = [IO.File]::Open($env:OT_LOCK, 'Open', 'ReadWrite', 'None'); 'locked'; [Console]::In.ReadLine() | Out-Null; $f.Close()"],
    { env: { ...process.env, OT_LOCK: file }, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
    let t = '';
    const release = () => new Promise((r) => { p.on('exit', r); try { p.stdin.end('\n'); } catch { r(); } setTimeout(() => { try { p.kill(); } catch { /* gone */ } r(); }, 3000); });
    cleanups.push(async () => { try { p.kill(); } catch { /* gone */ } });
    p.stdout.on('data', (d) => { t += d; if (/locked/.test(t)) resolve({ release }); });
    p.on('exit', () => resolve({ release: async () => {} }));
  });
}

// Every file under a folder: relative path -> SHA-256.
function treeHashes(root) {
  const outp = {};
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else outp[path.relative(root, p).replace(/\\/g, '/')] = require('crypto').createHash('sha256').update(fs.readFileSync(p)).digest('hex');
    }
  };
  if (fs.existsSync(root)) walk(root);
  return outp;
}

// Interrupted (Ctrl+C on the test): end what it started (consoles, the modem) before going.
process.on('SIGINT', async () => {
  while (cleanups.length) { try { await cleanups.pop()(); } catch { /* best effort */ } }
  process.exit(130);
});

async function main() {
  fs.mkdirSync(workdir, { recursive: true });
  let fatal = null;
  try {
    for (const p of [HTTP, HTTP + 1, CMD, CMD + 1, KISS, RIG]) {
      if (!(await portFree(p))) throw new Error(`port ${p} is in use: stop what uses it, then run this again`);
    }
    if (!fs.existsSync(VARDEFM)) throw new Error(`vardefm.exe not found at ${VARDEFM} (set ORTOO_VARDEFM)`);
    await run();
  } catch (err) { fatal = err; }
  while (cleanups.length) { try { await cleanups.pop()(); } catch { /* best effort */ } }
  console.log('');
  for (const r of results) console.log(`${r.skipped ? 'SKIP' : r.ok ? 'PASS' : 'FAIL'}  ${r.name.padEnd(18)} ${r.title}${r.skipped ? ` (${r.skipped})` : ''}`);
  if (fatal) console.log(`ERROR ${fatal.message}`);
  const passed = results.filter((r) => r.ok).length;
  const skipped = results.filter((r) => r.skipped).length;
  const failed = results.length - passed - skipped;
  const allOk = !fatal && passed > 0 && failed === 0;
  console.log(`\n${passed} passed, ${failed} failed, ${skipped} skipped (of ${results.length})${allOk ? (skipped ? ' - ALL RUN PASS' : ' - ALL PASS') : ''}`);
  console.log(`logs: ${workdir}`);
  process.exit(allOk ? 0 : 1);
}
main();
