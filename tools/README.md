# Test tools

Plain Node, no dependencies. None of these touch your own `settings.json`.

| Tool | What it is |
|---|---|
| `mock-net.js` | Mock VardeFM network of N stations with a "who can hear whom" table |
| `relay-test.js` | End-to-end store-and-forward test: mock-net + four Ortoo servers |
| `acknack-test.js` | In-session ACK/NACK, Deliveries list and Sent-copy scenarios against a fake two-station VardeFM (`acknack/`) |
| `stationB.js` | Plays the far station on VardeFM sim-pair station B (8310/8311). `/chat on` makes the modem report `SN`; `/hello` and `/snr <dB>` let it act as an Ortoo peer for the S/N exchange |
| `mock-race.js` | Fake modem for the receive-side DISCONNECTED race |
| `broadcast-test.js` | CQ / unconnected Broadcast over a VardeFM-fork-style KISS port: mock-net + Ortoo servers |
| `instances-test.js` | Two Ortoo instances side by side: every file each one writes stays in its own folders |
| `datadir-test.js` | The data folder (the folder of `ORTOO_SETTINGS`, the installer's `%LOCALAPPDATA%\Ortoo`): created at startup if missing, debug log and settings land in it (HTTP 3521; holds the default modem ports 8300 / 8301 / 8100 itself, so it never reaches a real modem) |
| `docs-test.js` | The guides (`docs\HOW-TO-START-UP.md`, `docs\QUICK-START.md`), no servers, about a second: every tracked file in `bin\`, `installer\`, `docs\` ASCII (`vardefm-analysis.md` exempt); received files and chat logs kept on uninstall; "Click Test PTT, then Yes." / "Click Test tone, then Yes."; Power mode Best performance (the 2e numbers, "Plugged in", no slider); a reinstall's "Start Ortoo now"; no line over 80 columns; Edge's "isn't commonly downloaded" warning (... > Keep > Show more > Keep anyway), other browsers, SmartScreen "may"; the PTT steps name the Digirig's COM port by its Windows name ("Silicon Labs CP210x USB to UART Bridge") and "not a radio interface" (Bluetooth) |
| `scripts-test.js` | The installed app's scripts in `bin\`. `ortoo-stop.ps1`: consoles opened as Start will (conhost, minimized, PowerShell running the program), run.json written as Start will; Stop sends a real Ctrl+C to Ortoo, then to the real modem (`vardeFM\target\dist\vardefm.exe` or `ORTOO_VARDEFM`, PTT through a fake rigctld that must see `T 0` after Stop began), kills a modem that ignores Ctrl+C only after 5 s, reports how long each took after its Ctrl+C in ms with the Ctrl+C's UTC time, leaves a reused pid alone, finds Ortoo / the modem by port.txt / station.json without run.json (and leaves another build's modem, or a port.txt pid not on its port, alone), works from the 32-bit PowerShell, never ends a modem the Ctrl+C can't reach, reports (exit 2) a scratch installed layout's own node.exe it didn't stop, reports the USB-stick bundle; its one-line "SUMMARY: ..." (`Get-OrtooStopSummary`: "released PTT" only after the modem's own exit), `<data>\stop.log` (dated blocks, last 200 lines kept) and, through `-ShowText`, its box (the summary alone on exit 0, else with the details and "Details: <data>\stop.log"). `ortoo-start.ps1` (`-NoBrowser -Answer yes|no`, no dialogs): the real modem on VB-Cable (skipped without it) and Ortoo, each in a minimized conhost console titled with the call, QuickEdit off; run.json, port.txt, linked; a second Start starts nothing; a new browser tab only if no page holds /api/events (`GET /api/pages` counts them; a 6 s wait for an old tab to reconnect, one that connects 2 s after Start began is found, one 8 s after is not; "Its page is already open in your browser."); one console gone: only that one started; Ortoo's port busy: the next one reported; a modem not in run.json on the command port or an Ortoo run by hand on the data folder: refused; a device not listed: refused; a PTT port not plugged in: refused, listing the COM ports there are now with their names; only Windows' "N- " prefix changed: refused, or the new name saved (every other byte of station.json kept); the modem's output in `logs\modem-<time>.txt` and its window, 30-day rotation, a selection in its window (Edit > Mark, which holds every write to the window) without stopping the modem (PTT still keyed for a KISS frame) or the file; Start (run with the "ignore Ctrl+C" flag set) then Stop round trip; two Starts at once: one of each; the bundle's Ortoo running: refused; a console slower than `-Timeout`: nothing left that run.json doesn't name; a bad txDelay: refused by name; Start / Stop from the 32-bit PowerShell; the modem window's X: T 0 and the last line logged. `ortoo-setup.ps1` (its dialog is checked by hand): `vardefm devices` outputs as recorded (duplicates once, CM108 paths) and the PTT choices; each COM port by its Windows name (a recorded Win32_PnPEntity list: "(Digirig and others)" beside a CP210x, a Bluetooth link last and "not a radio interface", no name = the bare label; a WMI query that fails or hangs past 3 s = no names); a partial device name resolved to the one full listed name it matches (several or none: empty, with the reason); the import from the stick bundle's start-modem.ps1; station.json and the call sign in settings.json saved through node (`bin\ortoo-json.js`), every other key kept (one-element / empty arrays, unicode, a BOM file), bad calls refused; the ports compared with settings.json and set to match; `-Check` exit 2 while a modem, this station's Ortoo or the bundle runs; Test PTT / Test tone (stopped by Ctrl+C) with the fake rigctld; the tone length 10 / 30 / 60 s (default 10, named in the question; a 60 s tone stopped early); Start without station.json offers Setup. The installer's steps (`ortoo-install.ps1`, run from a copy of `bin\` with no layout): `-Check`, `-Backup` (app and data backups, last 2 / 5 kept, a locked file = nothing half-made), `-Migrate` from a fake stick bundle (copied byte for byte, the bundle unchanged but MIGRATED.txt, downloadDir kept where it was). Station Setup's Test PTT and Test tone questions are Yes/No boxes (`setup-questions`, from the source). The update's launcher (`ortoo-update.ps1`, `update-launcher`): a stand-in Setup (exit 0 / 5 / 7 / 2, or missing) run silent with its `/LOG`, `result.json`, then Start only if no Ortoo runs on the data folder (port.txt's pid alive and node): never a second Ortoo after a failed update. run.json's station block (what the modem was started with: a new modem's from station.json, a kept modem's kept; `start`, `start-half-*`); `ortoo-setup.ps1 -Check -StopFirst` stops a running scratch station with no question (`setup-stopfirst`); after Save, "Start Ortoo now?" Yes/No runs `ortoo-start.ps1` hidden (`setup-start-now`, from the source); Change... (`-StopFirst`) stopped the station and Setup ends without Save (Cancel, the window's X; the dialog ended by `ORTOO_SETUP_TEST_CLOSE`): Ortoo and the modem run again at once, one of each, linked, the open page reconnects; nothing stopped (with or without `-StopFirst`): nothing started (`setup-cancel-*`). The modem log's lines start with the UTC time. The modem only ever opens VB-Cable (or `ORTOO_TEST_AUDIO_IN` / `_OUT`), never a possible radio interface. Scratch data folders, HTTP 3541 / 3542, modem 8341 / 8342, KISS 8143, rigctld 4541 |
| `installer-test.js` | The installer build (release step 2c, `installer\build-installer.ps1`; needs Inno Setup 6's ISCC.exe, SKIPPED without it, but `iss-text`; the run then exits 1, the installer untested): `iss-text` = the .iss texts a silent install never shows (the uninstaller deletes "backups and debug logs" and says "Received files and chat logs are kept either way."; one "Start Ortoo now" on the finish page, ticked with a station.json; Stop's four boxes show its SUMMARY line and "Details: <data>\stop.log" through `StopText`, an older Stop's whole output), read from the file; `build` = a `-Test` build of HEAD into its own work folder (the real `installer\ortoo.iss`; only the Node zip cache `installer\payload\cache` is shared): Setup.exe + .sha256, the payload (the pinned Node 24.23.0, the fork's vardefm 0.3.2-ortoo.7 (`ORTOO_VARDEFM` names the exe, else the fork's `target\dist\vardefm.exe`) with its licences (from the fork's tag v0.3.2-ortoo.7, or while there is none the pinned commit `$VardefmCommit`, said in build.log and THIRD-PARTY-NOTICES.txt; a release build refuses without the tag, or with a tag that is not the pinned commit) and cargo-about's THIRD-PARTY-LICENSES.html, the `app\` allowlist without LAXNORTHEAST forms, `bin\` ASCII), version.txt, THIRD-PARTY-NOTICES.txt, build.log with every SHA256; nothing written to the repo or the fork. `build-refused` (a minimal .iss of its own) = no such tag, a tag whose version differs, no .iss / ISCC, a vardefm of another version or with a DLL CRT, a bad cached Node zip, a commit without the notices template: refused, and no older Setup.exe left in the output. `build-tag` = a release build (`-Tag`) in a scratch clone of HEAD that gets the tag: refused without docs\HOW-TO-START-UP.md or docs\QUICK-START.md and with either not ASCII, built with both (README.txt, QUICK-START.txt, no /DOrtooTest): 5 release builds, internet needed (nodejs.org's SHASUMS256.txt each time), several minutes; SKIPPED unless the fork's worktree is at its tag and clean. `build` also checks QUICK-START.txt = HEAD's docs\QUICK-START.md. The installer itself (`installer\ortoo.iss`), TEST builds only ("Ortoo Test": own AppId, Start menu group and desktop shortcut; /DIR /DATADIR /BUNDLE under `<workdir>\inst-M<u-umlaut>ller`, a non-ASCII path, and these scenarios are SKIPPED unless the work folder is under %TEMP%; shortcuts set ORTOO_SETTINGS to the test data folder; a real Ortoo compared before and after and never touched; the test install removed at the end, after a failure too): `install` (files, shortcuts incl. "Ortoo Quick Start" -> QUICK-START.txt and "Ortoo Full Guide" -> README.txt, the .iss's finish-page "Read the Quick Start", uninstall entry, migration from a fake bundle), `run-installed` (the installed Start / Stop on VB-Cable + the fake rigctld, HTTP 3551, modem 8351 / 8352, KISS 8153, rigctld 4551), `update` (the old Stop stops the running station by Ctrl+C, backups, [InstallDelete] incl. the old "Ortoo README" shortcut, no Restart Manager), `update-refused` (Stop exit 2 = Setup exit 7, nothing changed), `update-check-refused` (the bundle runs: -Check exit 2, Setup exit 7), `update-forced` (Stop exit 1: the update goes on, the PTT warning logged, the summary in `<data>\stop.log`), `install-refused` (a -Migrate failure before its own checks: Setup exit 7, nothing installed), `uninstall-refused` (Stop exit 2 cancels it), `uninstall` (with the station running: Ctrl+C, T 0; data kept), `uninstall-forced` (Stop exit 1: said, then it goes on), `update-e2e` (update stage 3: Help > Check for updates..., Install in running build a, from the fake GitHub on 127.0.0.1:3561 serving build b's Setup.exe with its real SHA-256; the real launcher and Setup: b installed and started, "Updated to Ortoo 0.1.2.", one Ortoo), `update-e2e-held` (a held file: Setup undoes it, the old Ortoo back with its line, the launcher starts no second one). Opens two minimized consoles |
| `snrband-test.js` | The one S/N rule, `public/snr-band.js` (Ping stage 1), no servers: `snrBand()` band, word and bars at 7.9 / 8.0 / 15.9 / 16.0 / 18.9 / 19.0 and with no reading, `snrText()` the one formatter (15.95 shows "16.0"), shared by the page and server.js (PAGE_ID, the installer's app list) |
| `snrbars-ui-test.js` | Every S/N as 4 signal bars + number + word (headless Edge, HTTP 3356, CDP 9256): the chat bar's "I hear them" / "They hear me" and both On frequency S/N columns in the frame's colours, the message pane in each scheme's own (Black, White, Nord, Custom mid-grey); lit, faint and dashed bars |
| `ping-test.js` | Ping in the server (Ping stage 2): `POST /api/ping {target, via1, via2, force}`, `state.ping {target, vias, phase, startedAt}`. A scripted fake VardeFM N0PNG (7600, HTTP 3431; reply wait shortened to 3 s + 2 s per Via) and mock-net N3LO / N3LO-7 (digi) / W6ABC / K6DEF (7700-7730, HTTP 3432-3434). Refusals in Connect's order (incl. the level test; nothing sent), the short Connect, our S/N report before the polite DISCONNECT, one result line in place of "S/N with X" ("Ping K1PER: I hear them 18.2 dB good, they hear me 19.5 dB good (direct)"; via: the last hop's names), not in Recent; no report (10 s + 8 s per Via by default), no SN on the modem, no answer / channel busy / via, Cancel and Stop, the peer's hang-up, the link lost, another station first, the queue held during a ping (no item's next try moved), our report held in the modem's buffer, the modem's WRONG to the CONNECT, Disconnect while calling, Force or the modem lost while our DISCONNECT goes, a plain Connect unchanged |
| `ping-ui-test.js` | Ping in the page (Ping stage 3; headless Edge, CDP 9257, HTTP 3357, a fake VardeFM on 7660): the Connect dialog's Ping between Cancel and Connect (shown with Connect, its errors in the dialog, Via), "Pinging K1PER…" in the status bar while a ping runs, On frequency's Ping by Connect and Send file (disabled while a ping runs, always direct, a refusal in a toast), the repeating box (Wait / Send anyway), bars + coloured number + word on the Ping result and level test lines in the message pane, "not known" in its own lighter grey on the chat bar (--muted the mockup's #9aa7b4) |
| `snr-test.js` | S/N readings (VardeFM `CHAT ON` / `UNPROTO SN ON`): CRC matching of broadcast readings to KISS frames against a fake VardeFM, Heard and session S/N on mock-net, the Ortoo-to-Ortoo "they hear me" exchange, and a non-Ortoo peer that must never get it |
| `sendfile-ui-test.js` | Send File's Recent stations and On frequency's "Send file" in Ortoo's page (headless Edge, CDP 9211): mock-net N3LO / W6ABC / W6DEF (8770 / 8780 / 8740, HTTP 3201 / 3202 / 3204). Connect → Recent unchanged; Send File → Recent lists delivered Send Files first (direct, and relayed via W6ABC once the receipt is back; filling To and Vias), never a failed or cancelled one, then Connect's stations (To only); an On frequency row's Connect opening Connect, "Send file" filling To and the file arriving; while linked (VardeFM 0.3.2: K7LNK / N3LO-5 8750 / 8760, digipeaters N3LO-7 / W7DIG 9200 / 9204, HTTP 3205 / 3206) To = the peer greys out and clears the Vias and names the link's path, typed Vias come back when To stops matching or the link ends and are forgotten on close / send, To = another station says how to relay (note and 409 alike), the open dialog follows the link, and the file goes on it |
| `callsign-case-test.js` | Call signs in CAPS: mock-net N3LO / W6ABC (8900 / 8910, HTTP 3221 / 3222) plus K9RAW (8920), a raw client of the mock that sends lower-case FWD / DLV messages and KISS frames. A settings.json with a lower-case callsign and k1abc / K1ABC twins in recentPaths, recentSendTo, ortooPeers and Broadcast Vias (CAPS, one each after load; CAPS on disk once saved); lower case through the API (Settings, Connect, Send File, own call / twin Vias refused); lower-case received data matched regardless of case (relay "next Via is me", destination, receipt, Heard, CQ / ALL / our call); in headless Edge (CDP 9231) every `data-callsign` field: typing, a real Ctrl+V paste and ß in CAPS with the cursor / selection kept, free text left alone; the LAXNORTHEAST forms (opened as files, unchanged): their own uppercasing of the call-sign field |
| `forms-test.js` | Forms from the data folder and the app folder (a made-up form, always run: data folder wins, "No forms installed" banner); the viewer on the LAXNORTHEAST forms in `forms\` with made-up files (always run, headless Edge): hostile values in an ICS 213 shown as text, a HAvBED without a "form" value matched by its file name; `forms\` = K6OLI's eight LAXNORTHEAST forms V10 at aa0f57e unchanged (git blob ids = his, `forms\LAXNORTHEAST-SOURCE.txt`), his MIT licence, `forms.json` listing exactly them (DYFI with its `formVersion`), not Ortoo's old Check-In / Check-Out; a made-up EXERCISE file per form, written by the form's own buildJSON, opens read-only with every value shown, nothing to click, export or import, no editing aid, and his EXERCISE bar on screen and on paper; an ICS 213 REAL EVENT (no bar) and one from before aa0f57e (no red "Please select EXERCISE or REAL EVENT."); DYFI files by name ("DYFI.json"), by form_version when renamed, readable fields without either; the V08 banner; ED Capacity Poll by "MCI_EDC" or "EDC" in the name; the real samples in `test-files/forms` (git-ignored) each opened in its form, SKIPPED without them (or with `--skip-samples`; `--skip-lax` is the same) |
| `formfill-ui-test.js` | (p018 round 3, P4) Forms from the toolbar in Ortoo's page (headless Edge, CDP 9621, HTTP 3621, a fake VardeFM on 9622-9624; Documents is a workdir folder through `ORTOO_DOCUMENTS`, Explorer a script through `ORTOO_EXPLORER_CMD`): the Forms menu (the eight forms of `forms.json`, each tooltip with its version and date, the line about K6OLI's forms, no link); `GET /forms/new/<file>` (the form unchanged plus `public/form-fill.js`, sandboxed, no network); `POST /api/forms/save` / `show-folder`; for all eight forms: opened blank, EXERCISE picked (his EXERCISE bar on screen and on paper), typed in, its own Save JSON saved by Ortoo in `Documents\Ortoo\Filled forms`, "saved" with Send... (Send File with the file, then queued for W6ABC) and Show folder, the warning before closing with unsaved entries, Print (not blocked, Ortoo's bar not printed, a PDF; `ORTOO_FORM_PRINTS=<folder>` keeps them); a form opened by a form; Ortoo's page closed or reloaded: a normal download; messages from other windows ignored, over 256 kB refused; DYFI with no network (its four helpers end with their offline texts, no request leaves the PC, saved) |
| `dlsearch-test.js` | (p018 round 3, P6) The Deliveries search: `deliveries.js` search() over today's list and the older `deliveries-YYYY-MM-DD.json` files (words in any order, form names from `forms.json`, misspelled form names, call signs exact or by their start, station / direction / days, the older count), then `GET /api/deliveries/search` in an Ortoo (HTTP 3611, no modem, no Edge), an older day's row viewed and its folder shown (`ORTOO_EXPLORER_CMD`) |
| `detect-test.js` | The modem Ortoo works with is VardeFM only: fake modems (9940-9999), Ortoo HTTP 3470-3484, about 35 s. VARA FM, another VERSION reply, or none: refused with one line ("VARA FM isn't supported; use VardeFM. …" / "No modem identified at …; Ortoo needs VardeFM. …"), offline with that varaError, nothing sent but VERSION, both connections closed, no KISS; asked again every 30 s (`ORTOO_MODEM_REFUSED_RETRY_MS`) with no new line and the reason kept; VardeFM on the same ports goes online, and so does VardeFM on other ports saved in Settings, without the refusal's pending retry dropping it; an old settings.json Modem choice reads `auto`; with no modem detected the server works as for VardeFM (Send File with To queued, CQ / Broadcast "no KISS port", "Is the modem (VardeFM) running?"); a new install's received-files folder is Documents\Ortoo\Received (`ORTOO_DOCUMENTS` from the app, else under the user profile), also for a hand-edited empty or null `downloadDir` |
| `via-test.js` | Connect via other stations on VardeFM 0.3.2+ (`CONNECT … VIA`, middle stations running `vardefm modem --digi`): mock-net N3LO / N3LO-7 (digi) / N3LO-5 / W6DIG (digi) / K2OLD (0.3.1) / W6NOD / W6REL / K7MOK (9400-9470, HTTP 3261-3265), fake VardeFM modems (9500-9540, HTTP 3266-3270). nativeVia from VERSION (x.y.z as numbers, Auto and manual), the CONNECT text, a routed link both ways ("Connected to N3LO-5 via N3LO-7", Recent, no heard credit), ABORT at 24 / 47 / 71 s for 0 / 1 / 2 Vias, WRONG and no-answer wording, older VardeFM refused and disabled in the page (headless Edge, CDP 9251), Connect → Recent / On frequency filling on VardeFM (Vias only from VardeFM connects; On frequency: target only) and the Connect Via vs Send File Via notes, routed S/N labelled as the last hop (status bar, tooltips, "S/N with … via … (last hop)", Heard credit to the digipeater, the called side told the path by `\x01VIA`), our own call sign refused at once (Connect with or without Via, Send File To; page and API), Connect refusing a Via that is our own call or no call sign (400, a "connect: refused, Via ..." debug line, nothing on the air), and store-and-forward unchanged on 0.3.2 |
| `digiact-test.js` | A digipeater's repeats shown, and the station asks before sending on top of them: the running modem's log "rpt" lines (the 12-13 line as a fixture), "Repeating for other stations (digipeater)" / "Repeating ended: n repeats over t", our own "tx " lines and old lines ignored, the PTT cross-check debug lines; while repeating, Connect / CQ / Broadcast / level test / Send File answer 409 unless forced and the page asks (Wait or Send anyway); queued files and relay broadcasts wait, a level test stops; the status bar "Digipeater: repeating now" and its tooltip. mock-net 10300-10340, HTTP 3551-3555, headless Edge (CDP 9391) |
| `relay-air-test.js` | Multi-line Broadcast relayed by Ortoo stations on VardeFM, on mock-net with its air model on (sensing delay, busy hold, half duplex, collisions) and real air time, seeded (`--seed`, mock and each Ortoo via `seed-random.js`): mock-net ports 9600-9650, HTTP 3281-3284. Cases: one Via (10 rounds of 5 77-character lines), two Vias (5 rounds), `----` twice, a far station that also hears the originator faintly while the relay is held about 45 s by a session, and a session at the middle station while it holds lines (6 s: repeated after it; 35 s: lines held over 30 s dropped). Checks no overlapping bursts, no lines missing or shown twice (`----` twice is shown twice), each repeat starting at least 2 s after the previous station's last burst, and the originator's "Broadcast repeated by W6ABC: n of m packets" line (one line, updated in place; 3 of 5 when the middle dropped 2); prints the counts per case |
| `stop-test.js` | Stop (`POST /api/abort`, the old main-bar Stop, kept as it was) during a connected session: mock-net N3LO / W6ABC / K6DEF (9700 / 9710 / 9720, HTTP 3311 / 3312 / 3315) and a scripted fake VardeFM with the on-air timing of two stations, a Go Box that reports BUSY around its own PTT and a Beelink that doesn't (9760 / 9770, HTTP 3316 / 3317). On VardeFM: nothing queued (or a file only waiting for its ACK) → DISCONNECT, "Disconnecting from X…", ABORT after `STOP_DISCONNECT_MAX_MS` with no reply (after BUSY OFF, at most `STOP_ABORT_BUSY_WAIT_MS`), no late ABORT once DISCONNECTED came; a file going either way or data in the buffer → ABORT on the next `SN` line (a peer burst just decoded), so the Disc goes in the ACK slot; no `SN` within `STOP_SN_WAIT_MS` → DISCONNECT (nothing of ours queued) or ABORT after BUSY OFF; the BUSY waits ignore BUSY of our own transmission (ON up to 300 ms before our PTT ON, or starting up to 300 ms after PTT OFF unless still on 400 ms after); a second Stop, or Stop during the Disconnect button's or the queue's hang-up DISCONNECT → ABORT after BUSY OFF; Stop while calling unchanged; the 10 s / 3 s defaults; the waits scaled by the link's digipeater hops (N0HOP, 9740, HTTP 3313, `ORTOO_STOP_*_PER_HOP_MS`: our call's Vias, an incoming caller's `\x01VIA`, an incoming hello with no VIA = direct, nothing known = 2). N3LO / W6ABC run with `ORTOO_STOP_DISCONNECT_MAX_MS=4000`, `ORTOO_STOP_ABORT_BUSY_WAIT_MS=1500` |
| `levels-test.js` | Receive level reports (VardeFM fork 0.3.2-ortoo.2: `LEVELS ON/OFF`, `LEVEL`, `RXPEAK`): mock-net N3LO / W6ABC / K2OLD (0.3.1) / K3MID (0.3.2-ortoo.1) (9100-9130, HTTP 3331-3334), and a VardeFM that answers only `VERSION` (9190, HTTP 3337). The `LEVELS OFF` probe after `UNPROTO SN ON` with each `OK` / `WRONG` credited to its own command; `POST /api/levels`; `level` / `rxpeak` events (the replay after `LEVELS ON`, age 0 per burst) kept out of the debug log, log pane and `vara` event; `LEVELS OFF` after 6 s without a keepalive, on `{on:false}`, on an unload beacon, when the last SSE client goes; two tabs; `LEVELS ON` again after a modem reconnect only while the dialog is open; the reply queue cleared past 20 unanswered commands |
| `levels-ui-test.js` | Settings → Audio Level Check in Ortoo's page (headless Edge, CDP 9241): mock-net N3LO / W6ABC / K3MID (9150-9170, HTTP 3341-3343). The menu item disabled with its tooltip without `LEVELS`; the LED bar's colour at several levels, the target band, readout and clipping warning; the arrow and "Last decoded signal: … s ago" counting up; "Transmitting" between `PTT ON` and `PTT OFF`; `LEVELS` kept on by keepalives and off when the dialog closes or the page goes; "Not available" and "Modem offline" |
| `offline-ui-test.js` | Ortoo's page (headless Edge, CDP 9381) with no modem detected (HTTP 3491, nothing on 9930-9932) works as for VardeFM: `caps()` is VardeFM's with Connect's Via on; the offline line names VardeFM only; CQ / Broadcast "Not available on this modem: its KISS port is not connected"; Send File has To / Via; Broadcast's Via fields off, Connect's on; the after-file sentence is VardeFM's; a Recent path's Vias only if VardeFM's; Chat Setup has no Modem choice and saves; index.html never names VARA FM. A few seconds |
| `help-ui-test.js` | The Help menu in Ortoo's page (headless Edge, CDP 9281, HTTP 3371; a fake VardeFM on 7890 / 7891 in about-dev, KISS 7892 with no listener): Help at the right end after the own call, its items, keys and 900 px layout; About Ortoo (version, commit, live modem, Node, data and program folders, Windows) and Copy (recorded, never your clipboard); the Quick Start and Full Guide served by Ortoo (/help/quick-start, /help/guide) in the installed layout (a copy with version.txt, README.txt, QUICK-START.txt), a checkout (docs\; never a README.txt one folder up) and the bundle (greyed, 404); the commit read from .git (packed-refs, detached HEAD, a worktree); the Help topics' wording; GET-only fixed routes. Scratch copies of the app under the work folder; `--only name,name` |
| `update-test.js` | The update check and install in the server (no page): a fake GitHub (`update/fake-github.js`, 7995; Ortoo pointed at it with `ORTOO_UPDATE_API`, only `http://127.0.0.1` / `http://localhost` accepted, so nothing can reach another host), HTTP 3461, no modem (7993) but in `install-refuse` (a fake VardeFM on 7960 / 7961, KISS 7962). Check (stage 1): who is offered releases (an installed release only; `ORTOO_UPDATE_AS` to act as one), each answer and its one line, the startup check (20 s, quiet unless newer, its one message line, off with `checkUpdates` false), `state.update`, exactly what is sent (one GET, three headers, nothing about the station). Install (stage 2): `POST /api/update/install` / `cancel`, refused while calling, linked, a file going, a ping, a level test, a queued delivery in progress, Station Setup opening or an update starting; the release's Setup.exe asset (name, size, SHA-256 digest, link); the download (a redirect, progress, size and SHA-256; wrong / short / long bytes, reset, refused, 404, stalled, not writable), Cancel, a verified file used again; the launcher's arguments (`ORTOO_UPDATE_CMD` runs `update/fake-launcher.js`: no Setup runs); `result.json` read at startup (one line, 0 / 5 / 7 / other) and while running; `updates\` pruned to 2 Setup.exe and 3 logs. Scratch data folders; about a minute |
| `update-ui-test.js` | The update check and install in the page (headless Edge, CDP 9297, HTTP 3463, the fake GitHub on 7994): Help > Check for updates... and its "(x.y.z)", the dialog's texts (newer, latest, older, an error, not offered, the warnings), the startup line, Chat Setup's "Check for updates when Ortoo starts" (greyed, "Checking whether this copy is offered releases...", until GET /api/update answers); Install with its confirm, progress and Cancel, a bad download's line, a refusal under the button; the updating banner, the status bar's "Updating to Ortoo x.y.z..." while Ortoo is gone and, after `ORTOO_UPDATE_BACK_MS`, "Ortoo has not come back ...", cleared when Ortoo is back. About 20 s |
| `update/serve-fake.js` | The by-hand update check (one station, before a release): a stand-in for GitHub on `127.0.0.1` only (default 7999) serving one Setup.exe as one release, `node serve-fake.js --setup <Setup.exe> --version <X.Y.Z> [--port N]`: the release with the file's size and real SHA-256, the download's 302 to `/cdn/...`, the file; prints the file's SHA-256 and one line per request (`HH:MM:SS GET <path> -> <status>`). Node's own modules only. installer-test `update-hand` runs it |
| `update/hand-start.ps1` | The by-hand update check: starts the installed test build ("Ortoo Test", found through the test AppId's uninstall entry, or `-App` / `-Data`) with `ORTOO_UPDATE_API=http://127.0.0.1:7999` (`-Api`; this PC only), `ORTOO_UPDATE_AS=a=0.1.1,b=0.1.2` (`-As`), `ORTOO_UPDATE_REAL_SETUP=1`, its data folder's `ORTOO_SETTINGS`, `ORTOO_UPDATE_CMD` cleared; refuses a release or a copy with no version.txt. scripts-test `hand-start`, installer-test `update-hand` |
| `stationsetup-ui-test.js` | Settings > Station Setup... in Ortoo's page (headless Edge, CDP 9301, HTTP 3441; a scripted fake VardeFM on 7970 / 7971, KISS 7979 with no listener): the menu item; the dialog (the call sign, station.json's values, "The modem was started with" from run.json's station block, "unknown" without one, a differing row marked "changed"); Change... disabled with its reason, and `POST /api/station-setup` 409, while calling, linked, a file going, a queued delivery in progress, or with no ortoo-setup.ps1, the open dialog following; Yes after the question runs Station Setup with `-StopFirst` and this `ORTOO_SETTINGS`; a stale page gets the 409; a foreign Origin 403; the dev layout's `bin\ortoo-setup.ps1`. `ORTOO_SETUP_CMD` points at a node stub that only records its arguments: no real Setup or Stop runs. `--only name,name` |
| `stop-ui-test.js` | (0.1.3 item 8) Settings > Stop Ortoo... in Ortoo's page (headless Edge, CDP 9311, HTTP 3451; a scripted fake VardeFM on 7910 / 7911, a KISS listener on 7919; ORTOO_STOP_CMD a stub that only records its arguments, ORTOO_STOP_WAIT_MS 4000): the menu item after Station Setup...; the box (Cancel and Esc send nothing); Stop Ortoo: POST /api/stop 202, the stub run with -File <ps1> -BoxUnlessClean and this ORTOO_SETTINGS, the line, the banner, then "Ortoo stopped." and no reconnect (also after the back/forward cache); the watchdog's "did not stop"; no answer = stopping; the refusals (calling, linked, a file, a relay delivery, a ping, a level test, Station Setup opening, not started by Start, no ortoo-stop.ps1) in GET /api/stop, the item's title and the 409; the 60 s hold ("already"; Change..., Connect, Ping, CQ, Broadcast, Send File, a level test: "Ortoo is stopping."); a queued delivery due in the hold not called, Retry now refused, the same for Change...'s Station Setup hold; 403 / 415; a launch that fails: 500, the line, no hold; the default bin\ortoo-stop.ps1; repeating for other stations: 409 naming Stop, the page asks Wait / Stop anyway, { force: true } stops. About 70 s |
| `mycall-ui-test.js` | The own call in the browser tab title and the top bar (headless Edge, CDP 9261, HTTP 3361, no modem): no call, set in Settings, after a server restart; bold, larger and readable in every scheme; at 900 px one row, the other menu buttons where they are without the call, Help at the right end with or without it (hidden as the page hides it) and the call just left of Help |
| `afterfile-test.js` | Settings → "Disconnect after my file is delivered": a scripted fake VardeFM (7830, HTTP 3383), mock-net N3LO / W6ABC with files crossing (7800 / 7810, HTTP 3381 / 3382), a fresh server per scenario, about 9 minutes. On VardeFM a confirmed delivery of our file (by hand, or a direct queued file on a link we didn't place) starts one wait: a DISCONNECT once nothing of ours is uploading, sending, awaiting, buffered or due for the peer, nothing of the peer's is coming in, and chat and files have been quiet for 10 s (`ORTOO_AFTER_FILE_QUIET_MS`, 2000 here but for the default check); never for a received file, a hand-off to a relay or a failed file; ended by Stop (`/api/abort`), Disconnect, the link's end, the setting turned off or a later failed file; links the queue placed stay with its own hang-up. Also `modem-dropped-file`: a file cut by the modem connection closing says "modem connection closed" (log and Deliveries) |
| `linkctl-test.js` | The link controls' server side (stop-ui-proposal-v2 stage 1): a scripted fake VardeFM N0LNK (7900, HTTP 3411, short Stop timers), mock-net N3LO / W6ABC / K6DEF (7920-7940, HTTP 3414-3416), about 6 minutes. `POST /api/file/stop {id}` only for a file in flight either way (`state.transfers`, each with its row's `deliveryId`; else 409, nothing sent): today's gap path, ABORT in the ACK slot, "Cancelled" / a relayed item back in the queue. `POST /api/call/cancel`: ABORT at once, ours and the queue's call (the item stays queued). `POST /api/disconnect`: waits for a file going and its ACK (up to `CONFIRM_TIMEOUT_MS`, `state.closing` 'wait'), then DISCONNECT with the fallback ABORT (no cap while our BUFFER falls); a second one, or `{force:true}`: ABORT once clear, never during our PTT nor within `STOP_AFTER_OWN_TX_MS` of its PTT OFF. `state.closing` modes (wait, disconnect, gap, fallback, force, drain; timedOut). `/api/abort` as before. A file of ours cut: "cancelled (Force disconnect)" or "(Stop)" (its own Stop, `/api/abort`); the queue's call cancelled: "call cancelled (Cancel call)"; a received file cut by us: "Stopped by you". CQ / Broadcast while calling or disconnecting: 409 "… or Cancel call." / "… or use Force disconnect." Ping: Disconnect / Force disconnect during one ("Ping K1PER stopped; …"). |
| `framing-test.js` | Text received on the link, framed (`<count> <text>`) or plain, when a plain line starts with a number: each case on a fake VardeFM (7850, HTTP 3391), KISS 7859 with no listener (7865 with one for the `fwd-`, `hash-`, `split-` and `part-` cases, each on a fresh server), about 23 minutes. `--only name,prefix*` runs only the cases named (a trailing `*` takes every case whose name starts so, e.g. `--only split-*`). "73 for now", "599 here", "5 minutes out" shown whole; a hello or a file after such a line still handled; a frame cut short shown with its count (it can't be told from such a line); well-formed frames as before, also split anywhere, including the next header after its first digit. A relay FWD claims only the frame that starts at the very next byte (`fwd-`): anything else drops it, with one NACK (none for a refused FWD or after the link's end) ahead of what follows, which is never relayed; a second FWD replaces it; after a FWD every byte of the frame must be used by its DEFLATE stream. With no FWD before it, `<n>#` is a file only if it inflates to `name#` or has a byte that isn't text before a line break (`hash-`): "73# de W1AW" is shown whole with no row and no NACK, and the hello, FWD or file after its line break is handled; a corrupt frame is still NACKed. What can't be told yet ("73#" and a line break) is held like a file being received, with no timeout (one debug line after 30 s without data), until more data decides; at the link's end it is text if it has a line break and is all text, else incomplete. A header split across bursts still starts the file, however late the rest comes (`split-`): lone digits show as chat after 5 s and stay so, with one debug line if they turn out to be a file's start; whether digits and the `<n>#` after them are one header is told by where the DEFLATE stream ends ("73", then a file, is both). After a FWD (both modems), and on VardeFM from a peer that has sent a control message on this link, the digits wait unshown with no timeout and hold what a file being received holds; from any other peer they hold it for the 5 s only. A `<count> ` frame cut across bursts is rejoined (`part-`): a control message cut short (count up to 512) waits unshown with no timeout (one debug line after 30 s), holds what a file being received holds, and is joined only by bytes that end its count on a frame boundary as text (valid UTF-8, no control characters but a final CR), else dropped, as at the link's end (accepted: chat frames that fill its count exactly, on a frame boundary and as text, join as a wrong control message and that chat is lost); counted text already shown after 5 s ("24", "24 ", "5 hel") is joined with the next chunk when that makes a whole frame, which is then taken (what was shown stays, with one debug line), so a split FWD is relayed (no false ACK) and a file after a split chat frame is saved |
| `chatsend-test.js` | Control characters in outgoing chat (a pasted `\x01` must never reach the peer as the start of a control frame): a fake VardeFM (7870-7872: cmd, data, KISS; HTTP 3401), a fresh Ortoo per case, the peer K1PER calling in; headless Edge (CDP 9271) for the page cases, on VardeFM. `--only name,prefix*` runs only the cases named. `POST /api/send` and `POST /api/broadcast` (connected: chat frames; unconnected: the KISS UI frame's info), checked byte for byte on the data port and in the tx row: a typed `\x01ACK …` and a `5 \x01SNR 9` inside a line go as plain text; every C0 but TAB / LF / VT / FF / CR, DEL and C1 (U+0080-U+009F, code points, not the bytes inside UTF-8 characters) removed; TAB, VT and FF one space each, other spaces not collapsed; CR / LF as before (`/api/send`: each run one space; Broadcast: line breaks); a line that is only controls is 400 "Empty message" with nothing sent and no tx row (Broadcast: such a line dropped like a blank one, all of them 400); controls at the edges trimmed with the spaces; é € 👩‍💻 ü, Ā ą ƀ and 日本語 unchanged. In the page: a real Ctrl+V paste or typing of text with controls into `#message` and `#bc-text` is cleaned in the box with the cursor kept; a paste of only controls leaves `#message` empty and Enter makes no request at all (and does send what is typed next); Broadcast's count after such a paste matches what the server sends. Normal traffic (chat, Broadcast connected and unconnected, multi-packet and with Vias, CQ, empty lines, NBSP / U+2028 / U+2029 / U+3000 / BOM / ZWJ, hard cuts between characters) byte for byte against server.js at d86d3ab. Cuts never inside a character: a connected Broadcast's 500-character hard cut and Send File's 120-character name cut that fall inside an emoji move back to its start (no EF BF BD on the air, the pages joined equal the text, the page's count the same). About 85 s |
| `edge.js` | Headless Edge for every page test (`launchEdge({ cdp, profile })`): the msedge.exe processes running just before the launch are noted, and `close()` ends, by process ID, every msedge.exe that wasn't (`Stop-Process -Force`), then reports any still running. Never kills Edge by name, so an Edge you had open before the test is left alone; one you start during a test run would not be, so don't, and run the Edge tests one at a time |
| `seed-random.js` | Preload (`node -r tools/seed-random.js server.js`): with `ORTOO_RANDOM_SEED` set, Math.random is seeded so a test run repeats |
| `conpty-run.ps1` | Runs a console program attached to a pseudoconsole (ConPTY), its stdout/stderr on the caller's pipes; `ctrlc` on its stdin sends a real console Ctrl+C (what a person or Ortoo's Stop sends; `child.kill('SIGINT')` would terminate without any handler). Used by `logio-test.js` exit-flush |
| `runall.sh` | Every `tools/*-test.js`, one at a time (Git Bash): `bash tools/runall.sh <tag>` writes `<out>/<suite>-<tag>.txt` per suite and `<out>/<tag>-summary.txt` (one line per suite: exit code, seconds, total); `bash tools/runall.sh <tag> --sum` only rewrites the summary from the outputs already there. `<out>` is `ORTOO_TEST_OUT`, else `C:\temp`. Runs from any folder. The Edge page tests are among them, so don't use Edge meanwhile |
| `suite-total.js` | One suite's output file → one line, `P passed, F failed (of T)[ - ALL PASS]` and the failing scenario names, whatever format the suite prints (`node tools/suite-total.js C:\temp\snr-sf.txt`); `suite-total-test.js` tests it and `runall.sh --sum` |
| `baseline.js` | `baselineAt(rev, workdir)`: server.js at a git revision with what it loads (every top-level .js / .json, `public/`, `forms/`) in `<workdir>/baseline-<sha>/`, for tests that compare with an earlier build (`varde-same-test.js`, `snr-test.js` hello-old-*) |
| `varde-same-test.js` | VardeFM behaviour unchanged since the tag `vara-fm-last` (VARA FM support removed after it): each session runs on a fake VardeFM (9960 / 9961) and a fake KISS port (9962), HTTP 3460, once with server.js at the tag (`baseline.js`) and once with the working tree, and compares the command-port lines, data-port bytes, KISS frames, API answers, log lines, Deliveries rows and their statuses, the queue, the end state and the received files (times, ids and folders normalised). Sessions: startup, chat, a file each way, Stop / Cancel / Disconnect in each state, the queue (a counted failure, Cancel, a delivered file), KISS CQ / Broadcast / frames heard / a digipeat, Connect via (0.3.2) and refused (0.3.1), LEVELS, an incoming call (PENDING / CANCELPENDING first), disconnect after a file, a modem drop, and no modem (never detected, and gone after VardeFM). A difference passes only if `EXPECTED` in the test lists it with its reason. `--only a,b`, `--rev <rev>`. About 5 minutes |

No test server is ever pointed at KISS port 8100, where the real modem's
KISS port may be: a test server connected there could transmit.

## mock-net.js: N-station mock modem

```
node tools/mock-net.js
```

With no arguments it starts the four-station chain used for relay testing.
N3LO and N3LO-5 can't hear each other:

```
N3LO (8400) <-> W6ABC (8410) <-> W6DEF (8420) <-> N3LO-5 (8430)
```

Each station listens on 127.0.0.1 at three ports:

| Port | Use |
|---|---|
| `<port>` | command port, as VardeFM's (VARA-style) |
| `<port>+1` | data port: the ARQ link's bytes |
| `<port>+2` | KISS port, like the VardeFM fork's: frames go out as Unproto bursts (held during a session, batched within 0.3 s, 291/729-byte bursts, carrier sense) to every station that can hear the sender |

`airScale` in the config (or `--air-scale`) scales the bursts' air time, and
`seed` makes the clear-channel waits repeatable. `air` (off unless given)
turns on the air model: `{ "senseMs": 150, "holdMs": 150, "halfDuplex": true,
"collide": true, "captureDb": 10 }`. A burst is then sensed (and reported as
`BUSY ON` / `BUSY OFF`) only `senseMs` after it starts until `holdMs` after it
ends, a station transmitting during a burst doesn't get it, and bursts that
overlap at a station are lost there unless one is `captureDb` stronger. See
the comment at the top of mock-net.js. Two test switches, off unless used:
`ignoreDisconnect` (config list, or `setIgnoreDisconnect(call, on)`) makes a
station's `DISCONNECT` get `OK` and nothing else, and `setForcedBusy(call, on)`
holds `BUSY ON` at a station even in a link. A
second station with the same callsign gets its own name with a `~` suffix,
e.g. `"W6ABC~2": 8440`, and its Ortoo uses callsign W6ABC.

The mock behaves like VardeFM:

- It answers `VERSION` with `VERSION VardeFM mock-net`, or the station's entry in
  `versions` (`{"N3LO": "VardeFM 0.3.2-ortoo.1"}`).
- It answers `WRONG` to `LISTEN CQ` and `CQFRAME`, and to `CONNECT … VIA` on a
  station older than 0.3.2 (x.y.z as numbers; `mock-net` counts as older).
- `CONNECT <me> <call> VIA <d1> [<d2>]` (0.3.2+) goes through the stations listed in
  `digi` (like `vardefm modem --digi`, no command client needed), each hop hearing the
  next. `CONNECTED` names no path, at either end, as VardeFM. The routed link runs at
  rate / (1 + hops), `SN` is the last hop's, `BUSY` reaches everyone who hears any
  station on the path, and cutting any hop drops it. A failed one takes
  2.5 s × (1 + hops). Digi stations never repeat KISS frames.
- A call connects only if the target is listening, can hear the caller and is
  free. Otherwise the caller gets `DISCONNECTED` after 2.5 s.
- Data flows at 4000 B/s (`--rate`), with `BUFFER` reports to the sender.
- `DISCONNECT` lets queued data through first.
- Every other station that hears either end of a link gets `BUSY ON`/`BUSY OFF`.
- `CHAT ON`: a station in a session gets `SN <dB>` once a second while data
  reaches it, and every 3 s on an idle link (a poll, 3 dB lower, like
  VardeFM's short control bursts), plus one such reading at link setup.
- `UNPROTO SN ON`: each received Unproto burst is followed by
  `UNPROTO SN <dB> <crc32> …`, one CRC per frame (vardeFM PROTOCOL.md §4.5).
  Stations listed in `noUnprotoSn` answer `WRONG`, like an older VardeFM.
  `setUnprotoSnOrder('before')` sends the line before the frames instead.
- `LEVELS ON`: `LEVEL <rms> <peak> <raw>` every 0.25 s except between `PTT ON`
  and `PTT OFF` (`setPtt(call, on)` sends those), from `setLevel(call, { rms,
  peak, raw })`; `RXPEAK <peak> <rms> 0` for every burst the station decodes
  (Unproto bursts, and on a link each second data reached it), before its
  `SN` / `UNPROTO SN` line; after every `OK` to `LEVELS ON`, one `RXPEAK` for
  the last burst decoded, with its age. Burst peaks per pair: `rxPeak`
  (`{"N3LO|W6ABC": -8.2}`), else -10. Stations listed in `noLevels` answer
  `WRONG`, like VardeFM before 0.3.2-ortoo.2. `LEVEL` lines are not printed.
- The S/N of each pair is `snr` in the config (`{"N3LO|W6ABC": 14.2}`), else
  `defaultSnr` (15). `/snr` or `setSnr()` changes it while running.
- `setBufferLag(call, ms)` delays that station's `BUFFER 0` (as when a modem
  reports it only after the peer's reply).
- Every data-port write is also an `events` `'data'` event (`{ from, to, chunk }`).

Other networks, from the command line or a file:

```
node tools/mock-net.js --station N3LO=8400 --station W6ABC=8410 --station K1XYZ=8420 ^
     --hear N3LO,W6ABC --hear W6ABC,K1XYZ [--control 8499] [--rate 4000]

node tools/mock-net.js --config net.json
```

```json
{ "control": 8499, "rate": 4000,
  "stations": { "N3LO": 8400, "W6ABC": 8410, "W6DEF": 8420, "N3LO-5": 8430 },
  "hear": [["N3LO", "W6ABC"], ["W6ABC", "W6DEF"], ["W6DEF", "N3LO-5"]] }
```

### Running Ortoo instances against it

Start the mock first. Then start one Ortoo per station, each with its own
settings file in its own folder. Ortoo's debug log, Deliveries list and relay
queue are written next to that settings file. For example,
`C:\ortoo-test\W6ABC\settings.json` contains:

```json
{ "callsign": "W6ABC", "modem": "auto",
  "varaCmdPort": 8410, "varaDataPort": 8411, "httpPort": 3002,
  "downloadDir": "C:\\ortoo-test\\W6ABC\\files", "saveLog": false }
```

Start it with:

```
set ORTOO_SETTINGS=C:\ortoo-test\W6ABC\settings.json
node server.js
```

Then open http://127.0.0.1:3002. Repeat for each station with its own ports.
`set ORTOO_TIME_SCALE=0.0167` runs the relay timers 60 times faster: retries
after 2, 5, 10, 20 and 20 s, and "No receipt yet" after 30 s.

### Where an instance's files go

Everything a server writes is under the settings file's folder or its
`downloadDir` (the server prints both at startup, in a `files:` line):

| File | Folder |
|---|---|
| `settings.json` (incl. `lastModem`, Recent paths, Broadcast Vias) | the `ORTOO_SETTINGS` file itself |
| `ortoo-debug.log` (and `.old` after 2 MB) | next to the settings file |
| `deliveries-YYYY-MM-DD.json` (Deliveries panel) | next to the settings file |
| `relay-queue.json` and `relay-queue\<id>.dat` (store-and-forward) | next to the settings file |
| received files | `downloadDir` |
| `Sent\` copies of files sent | `downloadDir\Sent` |
| `Logs\Ortoo-YYYY-MM-DD.log` (Save Log File) | `downloadDir\Logs` |

The app folder is only read (`public\`, `forms\`, `settings.default.json`).
If `ORTOO_SETTINGS` names a file that doesn't exist, the server warns and
uses the built-in defaults, whose `downloadDir` is `Documents\Ortoo\Received`: give every
instance its own `downloadDir`. `tools/instances-test.js` checks all of this.

### Control port (default 8499)

Test scripts can change the network while it runs:

```
curl http://127.0.0.1:8499/status
curl -X POST http://127.0.0.1:8499/hear -d "{\"a\":\"W6ABC\",\"b\":\"W6DEF\",\"up\":false}"
curl -X POST http://127.0.0.1:8499/drop -d "{\"from\":\"W6ABC\",\"to\":\"N3LO\",\"match\":\"\\u0001ACK\",\"count\":1}"
curl -X POST http://127.0.0.1:8499/snr -d "{\"a\":\"N3LO\",\"b\":\"W6ABC\",\"db\":8.5}"
```

- `/hear` cuts or restores a path. A link in progress over a cut path drops
  after 1 s.
- `/drop` loses the next data write(s) from one station to another that
  contain `match`.

`require('./mock-net').startMockNet(config)` gives the same controls
in-process.

## relay-test.js: store-and-forward scenarios

```
node tools/relay-test.js [workdir] [--only direct,relay1,...]
```

This starts mock-net and four `node server.js` instances with time scale
1/60 (`nack-ack` adds a fifth, W6SND on HTTP 3175, with a fake VardeFM on
8450), then runs these scenarios through Ortoo's HTTP API:

| Scenario | What it tests |
|---|---|
| `direct` | Direct send while not connected: Ortoo calls, sends, gets the ACK and hangs up |
| `relay1` | One relay: N3LO → W6DEF via W6ABC |
| `relay2` | Two relays: N3LO → N3LO-5 via W6ABC, W6DEF |
| `connected` | Already linked with the first hop: the file goes over that link |
| `disabled` | Relaying is turned off at W6ABC: the sender gets a red RELAY DISABLED |
| `unreachable` | W6DEF can't be reached: 6 attempts, then UNDELIVERABLE back at N3LO |
| `duplicate` | W6ABC's ACK is lost and N3LO resends: confirmed again, delivered once |
| `nack-ack` | The next hop NACKs, then ACKs a file of the same name and bytes (after sending, and while sending): still queued, handed over only by the retry's ACK |
| `restart` | W6ABC is killed with the file in its queue, then restarted: still delivered |
| `late` | The receipt arrives after the (shortened) 30-minute timeout: amber turns green |

It prints PASS or FAIL for each scenario and exits 0 only if all of them
pass. Each station's logs stay in `workdir` (default: a new temp folder).
The whole run takes about 5 minutes.

## snr-test.js: S/N readings

```
node tools/snr-test.js [workdir] [--only crc-match,enable,...]
```

Scenarios:

| Scenario | What it tests |
|---|---|
| `crc-match` | Fake VardeFM (8650-8652): `UNPROTO SN` line after its frame, before its frames, a burst of 3 frames with FEND/FESC bytes, the same CQ twice (oldest reading first), digipeated frames credited to the last digipeater with the H bit, readings that match nothing within 2 s |
| `hello-sn-wait` | Fake VardeFM: our call to a remembered Ortoo peer. `CONNECTED`, then `SN` 40 ms later: one write, the hello then `\x01SNR` with that reading, at the SN line, and no separate first report. No `SN` line: the hello alone after `HELLO_SN_WAIT_MS` (500 ms), the report at the next `SN` line (under 150 ms, between two 1 s ticks). The first `SN` line with the peer's file starting right behind it: the hello alone, our report with our ACK. A whole file right behind the first `SN` line, while the hello still waits: hello, report and ACK in one write, one report only. A routed call (Via): the `VIA` at `CONNECTED` (our held hello ahead of it), the report at the SN line |
| `reply-slot` | Fake VardeFM, a remembered Ortoo calls us: our hello and report in one write at once (under 150 ms) when its hello and report are in; a periodic report answered at once; one under 3 s after our own not answered; with `BUFFER 120` the reply waits and goes the moment `BUFFER 0` comes; no SN line yet: hello and report at the SN line; the hello with the start of a file: ACK, hello and report in the ACK's write; a later report with the start of a file: ACK and reply in one write; no SN line within 500 ms: our hello alone, the report at the next SN line; a held reply, `BUFFER 0` and right behind it a file's start: the reply in the ACK's write; a caller not remembered yet, hello with a file's start: ACK, hello and report in one write; an `SN` line with a file's start right behind it (our hello waiting for a reading, or the report after a lone hello): nothing until the file's ACK |
| `no-sn-modem` | Fake VardeFM that sends no SN lines (stock builds): our call's hello at `CONNECTED`, and our hello at once to a caller's; no 500 ms wait for an SN line that never comes |
| `enable` | mock-net: every Ortoo sends `CHAT ON` and `UNPROTO SN ON`; K2OLD's modem answers `WRONG`, which is noted only in the debug log |
| `broadcast` | Heard readings for CQs and broadcasts, a digipeated copy credited to the digipeater, our own frame repeated back, K2OLD gets none |
| `chat-first` | First contact, chat only: the caller's hello (`9 \x01ORTOO 1\r`) right at connect, the called side's hello after it, reports both ways, TX on both status bars and disconnect lines, both remember each other, no control text shown as chat |
| `session-known` | Remembered peers: hello at connect, reports without any file, none while a 40 KB file is in flight, one with the ACK |
| `hello-with-report` | Remembered peers, both directions: the caller's first data write is the hello and its first report, at connect, and it sends no other SNR in the first 7 s; the answerer gets the report in the hello's burst and answers once, at once; Send File to a remembered peer while idle: the hello still goes before the file |
| `non-ortoo` | K1NON, a raw client like VARA Chat on VardeFM. We call it: exactly one `\x01` message (the hello, CR-terminated so our next chat line starts on its own line), then nothing. It calls us: not one `\x01` byte. Also session RX smoothing: highest of the last 10 s |
| `ends` | The "S/N with …" line on every session end: Stop with nothing queued ("Disconnected from …"), Stop with data queued ("Link aborted"), the modem link lost (right after the problem line), DISCONNECTED on the other side |
| `first-quick` | First contact with a file and "Disconnect after my file is delivered" (`ORTOO_AFTER_FILE_QUIET_MS=2000`): the caller's hello at connect, before the file; the peer's SNR by its ACK; the hang-up only after the quiet time, with its log line and after both reports (it waits at most 3 s for the peer's); TX known on both summary lines |
| `relay-call` | Send File while not connected (the relay engine calls and hangs up): the peer gets our `\x01SNR` before our DISCONNECT on every run, also when the modem's `BUFFER 0` comes 4 s late and only the flush at the hang-up can send it |

Mock-net stations are on 8600-8640, Ortoo servers on HTTP 3191-3197. The
whole run takes about 3 minutes.

## acknack-test.js: in-session ACK/NACK scenarios

```
node tools/acknack-test.js [--workdir DIR] [scenario ...]
```

It starts `acknack/mock-pair.js`, a fake two-station VardeFM (side A on
8330/8331, side B on 8340/8341). Ortoo A runs on HTTP 3030 against side A.
Side B is played by a copy of `stationB.js`, or by a second Ortoo on 3040 in
`ortoo-to-ortoo`. Scenarios:

- `sentcopy`, `sentcopy-fail`, `links`, `deliveries`
- `send-ack`, `send-nack`, `send-mismatch`, `send-timeout`, `send-linklost`,
  `send-two-queued`, `send-ack-before-buffer0`, `send-nack-unnamed`
- `tones`, `sb-guard`
- `recv-ack`, `recv-decode-error`, `recv-save-failed`
- `ortoo-to-ortoo`

`sentcopy` and `links` also drive headless Edge (`acknack/panelcheck.js`,
`acknack/themeshots.js`; DevTools ports 9334/9335). `sentcopy` reads an ICS213
and a HAvBED form from `tools/test-files/forms`, which is git-ignored and
local only (`ACKNACK_FORMS_DIR` points it elsewhere). Without them `sentcopy`
is reported as SKIP, not FAIL, so the suite also runs on a fresh clone. Runs, generated files and screenshots go in the work dir (default:
a new temp folder). It prints PASS, FAIL or SKIP for each scenario and exits 0
unless one fails. The whole run takes about 5 minutes.
