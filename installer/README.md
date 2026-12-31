# installer\ - Ortoo's per-user Windows installer

`build-installer.ps1` builds `Ortoo-<version>-Setup.exe`, an Inno Setup 6 installer that installs
for the current user only (`%LOCALAPPDATA%\Programs\Ortoo`), with the station's data in
`%LOCALAPPDATA%\Ortoo`.

| file | what it is |
|------|------------|
| `build-installer.ps1` | the build (below) |
| `THIRD-PARTY-NOTICES.txt` | the template for the notices file shipped in `{app}`; the build fills in the `{{...}}` values |
| `ortoo.iss` | the Inno script (below); compiled only by the build, which passes its defines |
| `payload\` | git-ignored. `files\` = what goes into `{app}`; `cache\` = the Node zip, kept between builds |
| `output\` | git-ignored. `Ortoo-<version>-Setup.exe`, its `.sha256`, `build.log` |

## What you need

- Inno Setup 6.3 or later (6.7.3 here). The build looks for `ISCC.exe` in
  `%LOCALAPPDATA%\Programs\Inno Setup 6`, then Program Files, then PATH; or pass `-Iscc <path>`.
- The VardeFM fork next to this repo (`..\vardeFM`, or `-VardeFMRepo <dir>`) with its tag
  `v<modem version>` and a static-CRT `target\dist\vardefm.exe` built from it (or `-Vardefm <exe>`).
  The build only reads the fork: it exports the tag with `git archive` into `payload\` and runs
  cargo-about there.
- Rust's `cargo` with cargo-about (`cargo install cargo-about`; 0.9.3 here), for the crates' licences.
- Internet access for nodejs.org: the Node zip the first time (then it is cached), and
  `SHASUMS256.txt` on every build.

## Building

A release, from its tag (`package.json`'s version must equal the tag without the `v`):

    powershell -NoProfile -ExecutionPolicy Bypass -File installer\build-installer.ps1 -Tag v0.1.10

Publish on GitHub as a full release (Set as the latest release); upload only the Setup.exe.

A test build of a commit (default `HEAD`), version `<version>-dev+<12-hex commit>[.<label>]`, passed to the
Inno script with `/DOrtooTest=1` (an `Ortoo Test` install, below; `-TestLabel <a-z0-9>` tells two test
builds of one commit apart):

    powershell -NoProfile -ExecutionPolicy Bypass -File installer\build-installer.ps1 -Test [-Commit <rev>] [-TestLabel <label>]

Other options: `-Iss <file>` (default `installer\ortoo.iss`), `-WorkDir <dir>` (where `payload\` and
`output\` go; default `installer\`), `-Cache <dir>` (default `installer\payload\cache`).

The payload is always the commit's files (`git archive`), never the worktree's, and so is the
notices template; only the build script itself is the worktree's. Every run first removes the
`Ortoo-*-Setup.exe` files (and their `.sha256`) already in `output\`, so a stopped build never leaves
an older Setup.exe next to its log.

## What the build checks (it stops, exit 1, with the reason in `build.log`)

1. The tag exists by its exact name (case too) and `package.json` at the tag says the same version;
   `installer\THIRD-PARTY-NOTICES.txt` exists at the commit.
2. `.gitignore` ignores `installer/payload/` and `installer/output/`; the `.iss` and `ISCC.exe` exist.
   The fork has the tag `v<modem version>`, and its worktree is at that tag with no changes (the
   licences come from the tag, so `vardefm.exe` must be built from it): a release refuses otherwise,
   a test build writes a WARNING.
3. The modem: `vardefm --version` says the pinned version, and the exe names no `VCRUNTIME140` /
   `api-ms-win-crt` (a static CRT, so no Visual C++ runtime is needed). It is run as its copy in the
   payload, with stdin closed and at most 30 s (so does `node --version`).
4. Node: the zip's SHA256 equals the hash pinned in the script AND the line in nodejs.org's
   `SHASUMS256.txt`. A cached zip that does not match is not replaced: delete it and build again.
   Only `node.exe` and `LICENSE` are taken; `node --version` must say the pinned version.
5. Ortoo: `bin\` whole and ASCII only; `app\` = the allowlist (`server.js`, `console-writer.js`,
   `deliveries.js`, `form-loader.js`, `relay-store.js`, `package.json`, `settings.default.json`,
   `LICENSE`, `public\`, `forms\`). `forms\` ships whole: Oliver K6OLI's LAXNORTHEAST forms (MIT),
   unchanged, with `LICENSE-LAXNORTHEAST.txt` and `LAXNORTHEAST-SOURCE.txt`; the build is refused if
   a file `forms.json` lists, or either of those two, is missing.
   `docs\HOW-TO-START-UP.md` becomes `README.txt` (the Full Guide) and `docs\QUICK-START.md`
   `QUICK-START.txt`: a release without either is refused, a test build only warns; both must be
   ASCII (refused otherwise).
6. The fork at the modem's tag: `LICENSE-MIT`, `LICENSE-APACHE`, and cargo-about's
   `THIRD-PARTY-LICENSES.html`; then `THIRD-PARTY-NOTICES.txt` (every placeholder filled, ASCII) and
   `version.txt`: `Ortoo <version> (<commit>), VardeFM <version>, Node <version>, built <UTC>`.
   Then the text files a user may open in Notepad (`QUICK-START.txt`, `README.txt`, `LICENSE` and
   `app\LICENSE`, `THIRD-PARTY-NOTICES.txt`, `modem\LICENSE-MIT` / `-APACHE`, `node\LICENSE`,
   `version.txt`) get CRLF line ends, whatever git's `core.autocrlf` gave; the build stops if one is
   not pure CRLF. `.html`, `.js`, `.json` and `.ps1` files are left as they are.
7. ISCC compiles into `output\.building`; the Setup.exe is moved into `output\` only when it is
   complete, with its `.sha256` (`<sha256>  <file name>`). ISCC must be Inno Setup 6.3 or later.

`build.log` lists every input (the commit, the fork tag's commit, `vardefm.exe`, the Node zip, the
ISCC and cargo-about versions) and every payload file with its SHA256.

Pinned in `build-installer.ps1`: Node 24.23.0 (and its zip's SHA256) and VardeFM 0.3.2-ortoo.7
(and its fork commit, `$VardefmCommit`). A release needs the fork's tag `v0.3.2-ortoo.7` at that
commit. Until the tag exists, a `-Test` build takes the licences from the pinned commit and says so
in build.log and THIRD-PARTY-NOTICES.txt.
Each bump is on purpose, with a release-note line.

## Tests

`node tools/installer-test.js [workdir] [--only name,...]` (needs ISCC; SKIPPED without it). `build`,
`build-refused` and `build-tag` check the build (into the test's own work folder; only the Node cache
is shared; nothing written into the repo or the fork). `install`, `run-installed`, `update`,
`update-refused` and `uninstall` install, run, update and remove TEST builds (below) under the temp
folder, and check that a real Ortoo is never touched. `run-installed` and the running station in
`update` need VB-Cable. They open two minimized consoles (the test station).

## The installer (`ortoo.iss`)

Per user, no folder page: `{app}` = `%LOCALAPPDATA%\Programs\Ortoo`, the data folder
`%LOCALAPPDATA%\Ortoo`. The build passes `/DAppVersion`, `/DAppVersionNumeric` (X.Y.Z, for the exe's
file version), `/DNodeVersion`, `/DVardefmVersion`, `/DPayloadDir` and, for a test build,
`/DOrtooTest=1`; the script refuses to compile without them. The licence page is the payload's
`LICENSE` (GPL-3.0), the Setup icon the payload's `ortoo.ico`.

Before anything is copied (`PrepareToInstall`; a refusal stops Setup on that page with the reason,
exit code 7 in a silent install, and the Setup log has a `Refused:` line):

1. An update (`{app}\bin\ortoo-stop.ps1` exists): the OLD install's `ortoo-stop.ps1 -Quiet`.
   0 = go on; 1 = something had to be ended by force: Stop's one-line summary (with the PTT warning
   if it was the modem) and "Details: <data>\stop.log", then "Continue with the update?" (default Yes);
   2 or anything else = refused, with Stop's summary: "Stop it with Ctrl+C in its window". (An older
   Stop, with no summary line: its whole report.) Stop's report is in the Setup log either way.
2. `ortoo-install.ps1 -Check -Data <data> -Bundle <bundle> [-App {app}]` (`-App` whenever `{app}` exists, a
   broken install too), run from `{tmp}`: refused while this data folder's Ortoo, any modem, the stick
   bundle or a program run from `{app}` runs.
3. An update: `-Backup` (`<data>\backups\app-<old>` and `data-<time>-before-<new>`); a failed backup
   = refused. A first install with no `<data>\settings.json` and a `C:\OrtooBundle\Ortoo\settings.json`:
   `-Migrate` (copies the bundle's data; node from `{tmp}`); any exit but 0 = refused, nothing installed (1 too: the .iss has checked both conditions, so a 1 means the script failed before its own checks).

Unattended (a script, many PCs): `Setup.exe /VERYSILENT /SUPPRESSMSGBOXES` (add `/LOG=<file>` for the
Setup log). Exit codes: 0 installed; 7 refused before anything was copied (Ortoo or the modem could
not be stopped, something still running, the backup failed); 5 the update was undone (a failed swap,
a stop during the copy; rarely not every old file could be put back: the next Setup does that first).
With `/VERYSILENT` alone a refusal or Setup's own message still shows a box and waits for OK (Inno
shows those unless they are suppressed). `/SUPPRESSMSGBOXES` answers "Continue with the update?"
(after Stop had to end something by force) with Yes. If Setup stopped Ortoo and the update does not
finish, it starts it again with no page and no box (not when not every old file could be put back,
and not when Ortoo itself was still running).

Paths go to PowerShell quoted and never with a trailing backslash. Every PowerShell runs as the real
64-bit `powershell.exe` (x64 install mode), hidden, its output in the Setup log (Stop and
`ortoo-install.ps1` write UTF-8 when their output is redirected, so a non-ASCII path reads right). Setup's own
environment has `ORTOO_SETTINGS=<data>\settings.json`, so Stop, and the Station Setup / Start run at
the end, act on this data folder.

The installer never closes or kills a program: `CloseApplications=no` (Inno's Restart Manager would
close programs using `{app}`'s exe files; a modem ended that way can leave the radio transmitting).

Then the payload is copied by stage and swap: into `{app}\.new`, the old install untouched while it
copies (Cancel, "Exit Setup?" or a failed copy leave it as it was: Inno removes `.new`); `version.txt` last,
and after it `ortoo-install.ps1 -Swap` moves every old file of Ortoo's (never a user's own file there) to
`{app}\.old` and every new file into its
place, file by file (a file held without delete sharing is retried for about 2 s), then removes `.new`
and `.old` (nothing removed upstream lingers). If a file can't be moved, every move is undone, and
Setup shows its own message, which names the file and the reason (`-Swap` prints "Failed file:" and
"Reason:" lines; the reason by the Windows error code, so the same in every Windows language:
`in-use`, `access-denied`, else `other: <text>`): "Ortoo was not updated: the file <F> in <app> is
open in another program. The update was undone: the installed Ortoo is as it was. ... Close what holds
it, then run Setup again." (access denied: "... could not be replaced: access was denied (a security
program, or the file's permissions) ... Allow it, then run Setup again."; else "... could not be
replaced (<text>) ... Run Setup again."). If -Swap failed before moving any file, the message is its
own line ("... The old install is back as it was.") and ends "Run Setup again."
Then Setup rolls back with no further box (no Inno "Abort/Retry/Ignore", no Skip, no finish page; a
silent Setup exits 5). If not every old file could be put back, the message says so: the next Setup
does that first.

If Setup stopped Ortoo (Stop ended something) and the install does not finish (Cancel, a refusal
after the stop such as a failed backup or a still-running program, a failed swap), Setup starts the
old Ortoo again by itself, once, with the old install's `ortoo-start.ps1` (`-NoBrowser -NoPageBox
-Answer no` when silent; `-NoPageBox` only if that Start knows it), logs "Starting the old Ortoo again",
and says "Ortoo was started again." or "Ortoo could not be started again: start it from the Start
menu." When Stop stopped Ortoo but not the modem, the line says so: "Ortoo itself was started again;
the modem was still running." (or "... could not be started again; ... Start Ortoo from the Start menu
once the modem is stopped."); after an "Ortoo is still running" refusal: "... what is named above was
still running."; and if Ortoo itself was still running (Stop could not even end it), nothing is
started: "Ortoo itself was still running; Setup started nothing again." A finished install writes `<data>\ortoo-data.txt`, which marks the data folder as Ortoo's (see
the uninstall below). A `.new` / `.old` left by an update that broke off (a power cut) is
cleaned up at the start of the next Setup (`-Clean`: the old install put back exactly). The
uninstaller removes what the swap put in place (`[UninstallDelete]`). Shortcuts (Start menu folder "Ortoo"): Start Ortoo, Stop Ortoo, Ortoo Station
Setup (each `powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File
"{app}\bin\..."`, minimized), Ortoo data folder, Ortoo Quick Start and Ortoo Full Guide (when the
payload has `QUICK-START.txt` / `README.txt`; an update removes the old "Ortoo README"); the desktop "Start
Ortoo" and "Stop Ortoo" (one task, "Desktop shortcuts to start and stop Ortoo", ticked; an update with it
unticked removes both). Windows sorts the Start menu folder by name, so the Quick Start cannot be put
first. At the end: "Read the Quick Start" and "Open Ortoo Station Setup now" (both ticked) when the data
folder has no `station.json`, else "Start Ortoo now" (ticked: an update, or a first install whose data folder, with its `station.json`, an uninstall kept; a migration writes no `station.json`). A silent install runs none of them.

The data folder is kept in the uninstall entry (`Inno Setup CodeFile: DataDir`). The uninstaller first
asks "Uninstall Ortoo? Ortoo and its modem are stopped first ..." (not when silent; Inno's own
confirmation follows, so nothing is stopped for an uninstall that is cancelled at the first question),
then runs the installed `ortoo-stop.ps1 -Quiet` (1 = something was ended by force: shown with Stop's summary, PTT warning included, and "Details: <data>\stop.log", and the uninstall goes on; 2 or worse = the uninstall is cancelled, with the
summary), removes `{app}` and the shortcuts (an `{app}` left EMPTY because a program still has it as
its current folder is retried for 2 s, then named: "<app> could not be removed: a program still uses
it ... Ortoo is uninstalled. Delete that empty folder later."; an `{app}` with files of the user's in it
is kept and not mentioned), and asks whether to delete the data folder too (default No; a
silent uninstall keeps it). It is deleted only if it looks like one: `ortoo-data.txt` (written by a
finished install), `settings.json`, `station.json` or `backups\` in it, and not a drive root, the profile, AppData or Documents. Received files and the chat logs (`<downloadDir>\Logs`)
are not in it (unless settings.json's `downloadDir` was set inside it by hand), and the question says
so: "Received files and chat logs are kept either way."

A test build (`/DOrtooTest=1`) is a separate program: its own AppId, "Ortoo Test" in Apps & Features and
the Start menu, the desktop shortcuts "Start Ortoo Test" and "Stop Ortoo Test", `{autopf}\Ortoo Test`; its data folder comes
from `/DATADIR=` (else `%LOCALAPPDATA%\Ortoo Test`) and its bundle from `/BUNDLE=` (else none). Its
shortcuts run `-Command "$env:ORTOO_SETTINGS='<data>\settings.json'; & '{app}\bin\...'"`, so they act
on its own data folder too (a release's use `-File`: the scripts' default is `%LOCALAPPDATA%\Ortoo`).