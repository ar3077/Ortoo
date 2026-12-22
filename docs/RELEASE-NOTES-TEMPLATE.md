<!-- Release-notes template for a GitHub release. Fill in every <...>, then
paste from "Update:" down into the release body. The first line is one of
the two fixed lines defined in README.md ("Updates"): keep one, delete the
other.
GitHub keeps line breaks in a release body: join each paragraph and list item
into one line when pasting. -->
<!-- Publish as a full release ("Set as the latest release"), not a
pre-release: README and the Full Guide link /releases/latest. Upload only
Ortoo-<Version>-Setup.exe to the release, nothing else: GitHub shows its
SHA-256 next to it. -->

Update: Optional
Update: All stations together

## Start here

New to Ortoo? Open "Ortoo Quick Start" from the Start menu after the install.
You need a radio with a data port and a sound card interface (for example a
Digirig).

## What is new

- <one line per user-facing change>

## Fixed

- <one line per fix; leave the section out if none>

## What is in it

- Ortoo <Version>, the chat and file-transfer app. You use it in your web
  browser.
- The modem: VardeFM <modem version, e.g. 0.3.2 with this project's fork
  additions (0.3.2-ortoo.6)>, see its [CHANGELOG](<fork CHANGELOG link at
  its tag>). <"Unchanged since <previous>." or what changed>
- Digipeater option: in Ortoo Station Setup, "Digipeater: repeat for other
  stations" lets other stations use you as a Via. It is ticked for a new
  station; untick it if this station must not transmit for others.

## Please note

- On air, Ortoo is NOT compatible with VARA FM. Both stations need Ortoo and
  VardeFM.
- <which older versions work with this one on air>

## System

Windows 10 or 11. Linux (including Raspberry Pi) and macOS are planned.

## Install

1. Download Ortoo-<Version>-Setup.exe below and run it.
2. The installer is not signed, so Windows warns about it:
   - Edge: choose "...", then "Keep", "Show more", "Keep anyway".
   - SmartScreen ("Windows protected your PC"): choose "More info", then "Run anyway".
3. It installs for your Windows user only; no administrator rights are needed.
   Your settings and messages are kept in %LOCALAPPDATA%\Ortoo.

## Update and rollback

- Update: run the new Setup.exe over your installed version; no need to
  uninstall. It stops Ortoo first and keeps your settings and messages.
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
