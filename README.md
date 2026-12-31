# Ortoo

New station? Start with the [Quick Start](docs/QUICK-START.md): one page, from
the install to the first contact.

Ortoo is peer-to-peer chat and file transfer for amateur radio stations, over
FM. It runs on a Windows PC at each station. You use it in your web browser.

Ortoo is an independent project. It is not affiliated with or endorsed by the
Amateur Radio Safety Foundation (Winlink) or by the author of VARA. It runs on
the open VardeFM modem, not on VARA.

Windows 10 or 11 for now; Linux (incl. Raspberry Pi) and macOS are planned.

Ortoo works with the [VardeFM](https://github.com/notepid/vardeFM) modem, an
open-source sound-card data modem for FM radios. The installer includes a
VardeFM build from [this fork](https://github.com/ar3077/vardeFM).

Ortoo was made for ARES and emergency communications nets. Both stations need
Ortoo and VardeFM.

## Install and use

Download: open the latest release,
https://github.com/ar3077/Ortoo/releases/latest, and download only one file
from its Assets: Ortoo-[version]-Setup.exe (for example
Ortoo-0.1.10-Setup.exe). Run it. The green Code button (Download ZIP) and the
"Source code" files under Assets are the source code, not the installer.
Older versions: https://github.com/ar3077/Ortoo/releases

Everything else: [How to install and start up](docs/HOW-TO-START-UP.md) (the
Full Guide). It covers the download, the install, Station Setup, audio levels,
Start / Stop, updates and troubleshooting. The installer puts both in the Start
menu, as "Ortoo Quick Start" and "Ortoo Full Guide".

## Forms

Ortoo comes with the LAXNORTHEAST forms (ICS 213, ICS 214, HAvBED, Resource
Request, ED Capacity Poll, SitRep, Check-In / Check-Out, DYFI), by Oliver
K6OLI, under the MIT licence:
https://github.com/K6OLI/LAXNORTHEAST-FORMS. A form file (.json) you send or
receive opens in its form, read-only. Forms on the toolbar opens each one
blank to fill in; its own Save JSON saves the file in Documents\Ortoo\Filled
forms, ready for Send File. More in the Full Guide, section 8.

## Winlink (Pat)

The Winlink button opens Pat, a free Winlink email program
(https://github.com/la5nta/pat), in a new tab, over the internet only. Ortoo
keeps the radio. Pat is not included: download it from Pat's Releases page,
then choose pat.exe. Pat keeps its own settings, mail and password, apart
from Ortoo's. More in the Full Guide, section 13.

## Updates

The release notes of each version start with one of two lines:

- Update: Optional - stations on different versions still work with each other
  on air. Update when it suits you.
- Update: All stations together - this version changes what goes over the air,
  so stations on different versions will not understand each other. Agree on a
  time and update every station before the next net.

## Licence

Ortoo is free software under the GNU General Public License, version 3 or (at
your option) any later version (GPL-3.0-or-later). See [LICENSE](LICENSE).
The installer's other parts (Node.js, VardeFM and its libraries) and the
LAXNORTHEAST forms (MIT) keep their own licences. They are listed in
THIRD-PARTY-NOTICES.txt in the install folder.
