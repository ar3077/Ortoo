<!-- Release-notes template for a GitHub release. Fill in every <...>, then paste from
"Update:" down into the release body. The first line is one of the two fixed lines
defined in README.md ("Updates"). This copy is for 0.1.0 (pre-release).
GitHub keeps line breaks in a release body: join each paragraph and list item
into one line when pasting. -->
<!-- Upload only Ortoo-<Version>-Setup.exe to the release, nothing else: GitHub
shows its SHA-256 next to it. -->

Update: Optional (first release)

## Start here

Open "Ortoo Quick Start" from the Start menu after the install. You need a radio
with a data port and a sound card interface (for example a Digirig).

## What is in it

- Ortoo <Version>, the chat and file-transfer app. You use it in your web
  browser.
- The modem: VardeFM 0.3.2 with this project's fork additions (0.3.2-ortoo.6, see
  its [CHANGELOG](https://github.com/ar3077/vardeFM/blob/v0.3.2-ortoo.6/CHANGELOG.md)).
  A sync with VardeFM 0.3.3 will follow in a later release.
- Digipeater option: in Ortoo Station Setup, tick "Digipeater: repeat for other
  stations" only if other stations use you as a Via. It is off by default.

## Please note

- On air, Ortoo is NOT compatible with VARA FM. Both stations need Ortoo and
  VardeFM.
- The CQ / Broadcast format will change when the upstream VardeFM Datagram work
  ([notepid/vardeFM#26](https://github.com/notepid/vardeFM/issues/26)) lands. That
  release will say "Update: All stations together".

## System

Windows 10 or 11. Linux (including Raspberry Pi) and macOS are planned.

## Install

1. Download Ortoo-<Version>-Setup.exe below and run it.
2. The installer is not signed, so Windows warns about it:
   - Edge: choose "...", then "Keep", "Show more", "Keep anyway".
   - SmartScreen ("Windows protected your PC"): choose "More info", then "Run anyway".
3. It installs for your Windows user only; no administrator rights are needed.
   Your settings and messages are kept in %LOCALAPPDATA%\Ortoo.
4. Coming from the old C:\OrtooBundle test setup? Setup copies its settings the
   first time; check them in Ortoo Station Setup.
   <!-- 0.1.0 only: this step is for the stations that ran the USB-stick bundle.
   Leave it out of later releases. -->

## Update and rollback

- Update: run the new Setup.exe. It stops Ortoo first and keeps your data.
- Rollback: run the older Setup.exe again. Older releases: https://github.com/ar3077/Ortoo/releases

## Check the download

GitHub shows the SHA-256 of Ortoo-<Version>-Setup.exe next to it, under Assets.
To compare it, in PowerShell: `Get-FileHash .\Ortoo-<Version>-Setup.exe -Algorithm SHA256`

## Licence

Ortoo is GPL-3.0-or-later. The other parts (Node.js, VardeFM and its libraries)
keep their own licences: see THIRD-PARTY-NOTICES.txt in the install folder
(%LOCALAPPDATA%\Programs\Ortoo), and modem\THIRD-PARTY-LICENSES.html there for
the Rust libraries in the modem.

## Problems and questions

GitHub issues only: https://github.com/ar3077/Ortoo/issues
