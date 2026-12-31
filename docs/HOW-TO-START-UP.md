ORTOO - HOW TO INSTALL AND START UP
===================================

Ortoo is chat and file transfer between stations, over FM radio. It uses the
VardeFM modem. This guide is for the operator at the station PC.

Short version: the Quick Start (Start menu > Ortoo Quick Start, or
QUICK-START.txt in the program folder). This is the Full Guide.

You need
  - Windows 10 or 11, 64-bit.
  - A radio interface (for example Digirig, SignaLink, AIOC), or a radio with
    built-in USB audio.
  - An FM radio with a data or mic input.

Contents
  1. Download the file
  2. Install
  3. Moving from the USB-stick bundle (C:\OrtooBundle)
  4. Station Setup
  5. Set the receive level (Audio Level Check)
  6. Start and stop Ortoo
  7. Antivirus messages
  8. Forms
  9. Relays and digipeaters (Via)
  10. Update and roll back
  11. Uninstall
  12. If something goes wrong
  13. Winlink (Pat), internet only

Where things are
  Program:        %LOCALAPPDATA%\Programs\Ortoo
  Your data:      %LOCALAPPDATA%\Ortoo
                  (settings, station, history, forms, backups)
  Received files: Documents\Ortoo\Received, unless you chose another folder
  Winlink (Pat):  %LOCALAPPDATA%\Ortoo-Pat (only if you use Winlink)
  Start menu:     Ortoo (Start Ortoo, Stop Ortoo, Ortoo Station Setup,
                  Ortoo data folder, Ortoo Quick Start, Ortoo Full Guide)

To open a folder like %LOCALAPPDATA%\Ortoo: press Win+R, paste the path,
press Enter. Or use the "Ortoo data folder" shortcut.


1. DOWNLOAD THE FILE
--------------------
1. Open the latest release:
     https://github.com/ar3077/Ortoo/releases/latest
   In Assets, download only one file:
   Ortoo-[version]-Setup.exe (for example Ortoo-0.1.10-Setup.exe).
   The green Code button (Download ZIP) and the "Source code" files under
   Assets are the source code, not the installer.
   Save the file, for example in Downloads.
   Edge may say: "Ortoo-[version]-Setup.exe isn't commonly downloaded.
   Make sure you trust Ortoo-[version]-Setup.exe before you open it."
   This is normal: the file is not signed. In Edge's downloads list, click
   "..." next to the file, then Keep. Then click Show more, then Keep
   anyway. Other browsers may not ask; Windows may still show "Windows
   protected your PC".
2. Optional check: on the release page, GitHub shows the file's SHA-256
   next to it. Open the folder with the file. Click the address bar, type
   powershell, press Enter. Type this line (use your version number), then
   press Enter:

     Get-FileHash .\Ortoo-0.1.10-Setup.exe -Algorithm SHA256

   Compare the Hash it prints with the SHA-256 on the release page. If they
   differ, do not run the file. Download it again.


2. INSTALL
----------
You do not need an administrator account. Ortoo installs for your Windows
user only.

Before you start: stop the USB-stick bundle if it runs (Ctrl+C in both of its
windows). Setup refuses while the bundle or any modem runs. (On an update,
Setup stops the installed Ortoo itself: section 10.)

1. Double-click Ortoo-[version]-Setup.exe.
2. Windows may show "Windows protected your PC". This is normal: the file is
   not signed. Click "More info", then "Run anyway". (It may not appear at
   all, for example after Edge's Keep anyway.) It may show on one PC and not
   on another, or only from some day on: Windows decides by the file's
   download history.
3. Read the licence (GNU GPL). Choose "I accept the agreement", then Next.
4. Leave "Desktop shortcuts to start and stop Ortoo" ticked if you want them.
   Click Next, then Install.
5. On the last page, leave "Open Ortoo Station Setup now" ticked. Click
   Finish. Then go on with section 4. ("Read the Quick Start" opens the
   short version of this guide.)
   Reinstalled with your data folder kept? Then the last page offers
   "Start Ortoo now" (ticked) instead: your station is already set up.

Setup does not ask for a folder. It always installs into
%LOCALAPPDATA%\Programs\Ortoo.

Power: the modem needs the PC at full speed. Plug in the charger, then set
the Power mode to Best performance:
  Windows 11: Settings > System > Power & battery > Power mode (the
  "Plugged in" one, if there are two).
  Windows 10: click the battery icon on the taskbar and drag the slider to
  Best performance (no battery icon: Control Panel > Power Options > High
  performance).
Section 12, "buffer underrun or overrun now and then", says why.


3. MOVING FROM THE USB-STICK BUNDLE (C:\OrtooBundle)
----------------------------------------------------
Skip this section if this PC never ran the bundle.

On the FIRST install, Setup looks for C:\OrtooBundle\Ortoo\settings.json. If
it finds it, Setup COPIES (never moves) these into %LOCALAPPDATA%\Ortoo:
  - settings.json (your call sign, ports and other settings)
  - deliveries-*.json (the Deliveries history)
  - relay-queue.json and the relay-queue folder (items waiting to be relayed)
  - ortoo-debug.log and ortoo-debug.log.old

The bundle's forms folder is not copied: Ortoo comes with its forms (section
8).

Then it writes C:\OrtooBundle\MIGRATED.txt. That file lists what was copied.
Nothing else in C:\OrtooBundle is changed. The bundle stays as your fallback.
If your received files are saved in the bundle (C:\OrtooBundle\Received),
they stay there: keep that folder, or choose another one in Settings > Chat
Setup... and move them.

Station Setup then opens with the values from the bundle's start-modem.ps1.
Check them and click Save (section 4).
Did the bundle run the modem as a digipeater (typed by hand)? Its
start-modem.ps1 does not say so: tick "Digipeater: repeat for other stations"
in Station Setup (section 4).

NEVER RUN BOTH. Do not start the bundle (start-modem / start-ortoo) while you
use the installed Ortoo:
  - The relay queue was copied. Both would send the same queued items.
  - Both use the same ports, the same sound card and the same PTT.

To go back to the bundle: Stop Ortoo. Do not start it again. Start the bundle
as before. Items queued after the move are only in %LOCALAPPDATA%\Ortoo.

Bundle in another folder (for example D:\OrtooBundle)? Setup only looks in
C:\OrtooBundle. Copy by hand BEFORE you install:
1. Create the folder %LOCALAPPDATA%\Ortoo.
2. From D:\OrtooBundle\Ortoo, copy the files and folders listed above into it.
3. Install. Station Setup opens empty: enter the values from
   D:\OrtooBundle\start-modem.ps1.
4. Start Ortoo. Check Settings > Chat Setup..., "Save received files to".


4. STATION SETUP
----------------
Station Setup saves your call sign, sound devices, PTT, TX delay and whether
the modem is a digipeater. Open it from the Start menu: Ortoo Station Setup.
It does not open while Ortoo runs. It offers to stop Ortoo first; Cancel
then starts Ortoo again.

Ortoo running? In Ortoo, Settings > Station Setup... shows what is saved,
and what the modem was started with. A row that differs says "changed":
Stop and Start Ortoo to use it. Change... stops Ortoo and the modem, and
opens Station Setup. Cancel there starts them again; Save asks "Start Ortoo
now?". Change... is greyed out while Ortoo calls, is linked, sends or
receives a file, or delivers a queued file; it says why.

Before you start:
  - Plug in the radio interface. Use the SAME USB port every time. Windows
    treats another port as a new device, with other sound levels.
  - Turn off Microphone Boost, AGC and audio "enhancements" for the radio
    interface. (Win+R, mmsys.cpl, Recording tab, the device, Properties.)
  - Put the radio on a dummy load, or on a clear frequency.

Steps:
1. Call sign: your call sign.
2. Audio input: the radio interface. Its name, for example:
     "USB Audio Device" or "USB PnP Sound Device"   (Digirig)
     "USB Audio CODEC"   (SignaLink, or a radio's built-in USB audio)
3. Audio output: the radio interface (the same name).
4. PTT: pick from the list. Each COM port shows its Windows name.
     rts:COMn   RTS on a COM port. Digirig: the port named "Silicon Labs
                CP210x USB to UART Bridge" (Digirig and others).
     dtr:COMn   DTR on a COM port
     cm108      an AIOC or CM108-type interface
     vox        the interface keys the radio when it hears audio
               (Test PTT is off then; use Test tone)
   A port marked "not a radio interface" is a Bluetooth link (listed last).
   No names shown (Windows was slow to answer)? Unplug the interface and
   click Refresh devices: the COM port that went away is the interface.
   Plug it in again and click Refresh devices.
5. TX delay: leave 0.25 seconds, unless your radio is slow to key up.
6. Digipeater: "Digipeater: repeat for other stations" is ticked for a new
   station, so other stations can use this station as a Via (Connect ...
   Via [your call]). Ticked, the modem repeats their sessions for your call
   sign by itself. Untick it if this station must not transmit for others.
   Use a PTT line (rts:, dtr:, cm108), not vox. The call sign must have no
   SSID, or -1 to -15. See section 9.
7. Click Test PTT, then Yes. The radio transmits for 2 seconds. Check that
   it keyed.
8. Leave "Test tone length" at 10 s. Click Test tone, then Yes. The radio
   sends a 1000 Hz tone. Check that the radio keys and that the tone goes
   out. Click Stop to end the tone early.
9. Click Save. Station Setup asks "Start Ortoo now?". Click Yes to start it.

Device not in the list? Plug it in, then click "Refresh devices".

Set the transmit level
  Do this once the station works. You set the level with the Windows output
  level (Win+R, mmsys.cpl, Playback tab, the radio interface, Properties,
  Levels) and the radio's data or mic gain.

  Method A (no equipment needed):
  1. Start Ortoo. Agree with another station. You open Settings > Audio Level
     Check..., choose 1 min and click "Send level test bursts": Ortoo sends a
     short Broadcast every 10 s. They read your S/N.
  2. The OTHER station looks at On frequency in Ortoo. Your S/N is in the
     "I hear them" column, on your call sign's line.
  3. Raise your transmit level one step. Wait for your next burst. They read
     your S/N again: in their Audio Level Check ("Level test from N3LO:
     burst 3 of 7, S/N 24.1 dB"), in their Comms Monitor, or in On
     frequency. (After 1 minute, click the button again.)
  4. Repeat. The S/N rises, then stops rising.
  5. Set the level at the START of that flat part. Going higher only
     over-deviates: the S/N drops and decodes fail.

  Method B (optional, with an RTL-SDR receiver):
  1. Use the radio's data port if it has one. It passes flat audio.
  2. In Station Setup, set "Test tone length" to 60 s. The tone is exactly
     1000 Hz.
  3. Watch your signal on the SDR's spectrum, with a narrow FFT (a fine
     frequency resolution). Zoom in until you see separate lines 1 kHz
     apart around the carrier.
  4. Click Test tone, then Yes. Raise the level slowly. Stop at the point
     where the carrier line FIRST disappears. That is about 2.4 kHz
     deviation.
  5. The tone ends after 60 s. Need more time? Click Test tone again.


5. SET THE RECEIVE LEVEL (AUDIO LEVEL CHECK)
--------------------------------------------
Do this after the first setup, and after the radio interface was plugged into
another USB port.

1. Start Ortoo (section 6).
2. Ask another station to click "Send level test bursts" in its Audio Level
   Check (or to send a Broadcast every 15 to 20 seconds).
3. In Ortoo: Settings > Audio Level Check...
4. The bar shows what the sound card hears now. The ARROW marks the last
   signal the modem decoded ("Last decoded signal: -8.2 dBFS, 12 s ago").
5. Set the Windows recording level (Win+R, mmsys.cpl, Recording tab, the
   radio interface, Properties, Levels). Move it until the ARROW sits in the
   green band, -10 to -6 dBFS.
6. Wait for the next burst. Check again.

Tips:
  - Trust the arrow, not the bar. With open squelch, the hiss is as loud as
    the data. The bar may not move during a burst. That is normal.
  - "Clipping" means too loud. Turn the level down.
  - "silent" means no audio reaches the sound card. Check the recording
    device in Windows. Check that it is not muted.
  - Windows slider steps are not dB. Move a few steps at a time.
  - Ortoo notes the level you set here when you close the Audio Level
    Check ("Recording level 58 noted for Ortoo."). See "The recording level"
    in section 6.


6. START AND STOP ORTOO
-----------------------
Start:
1. Click Start Ortoo (Start menu or desktop).
2. Two small windows open, minimized: the modem and Ortoo. Leave them open.
3. Ortoo opens in its own window (Microsoft Edge, without tabs or an
   address bar). If Ortoo's page is already open, Start does not open
   another one. A box says "Ortoo is running. Its page is already open in
   your browser." (Start waits up to 6 seconds for an open page to
   reconnect, so the window may take that long to open.)
   To use your browser instead: Settings > Chat Setup..., "Open Ortoo in:
   my browser". It is used the next time Start opens Ortoo. Without Edge,
   Ortoo opens in your browser.
   Closing this window does not stop Ortoo: the station stays on the air.
   Use Stop Ortoo.

If you close Ortoo's window while Ortoo keeps running, after about 5
seconds a box says "Ortoo is still running, and your station is still on
the air." Click Open Ortoo (the window opens again), Stop Ortoo (it stops,
with the same questions as the Stop Ortoo button) or Leave it running.
Tick "Don't show this again" to stop the box; turn it back on in Settings >
Chat Setup..., "When the last Ortoo window closes, ask what to do". No box
when you reload the page, while Ortoo stops or updates, while Station Setup
restarts it, when Windows shuts down, or with "Open Ortoo in: my browser".
If you do not answer, Ortoo keeps running. The box closes by itself when
Ortoo's window opens again. While the modem is off (Modem off only, below),
the box says "Ortoo is still running. The modem is off: your station is not
on the air."

Ortoo's window: the top bar has Settings, Help, On Frequency, Comms
Monitor, the time (UTC and local; in a window under 1000 pixels wide, UTC
only), your call sign and Stop Ortoo. The toolbar under it has Connect, CQ,
Broadcast, Send File, Forms, Winlink and Deliveries.
On frequency, above the messages, lists the stations heard in the last 30
minutes, newest first ("Show older" lists the rest): when each was last
heard, on what (a connection, a ping, a broadcast, a CQ, or repeating for
others as a digipeater), the path its signal came by, and the S/N both
ways. Point at a row to see how often it was heard. Ping in a row pings
that station at once, direct; Connect and Send file open their dialogs with
the station filled in. Connect is greyed while you are linked or calling.
On Frequency in the top bar, or the x in its header, shows or hides it;
Ortoo remembers. While it is hidden, the messages get its room and Ortoo
still notes the stations it hears.
The Comms Monitor, under the messages, lists what goes over the air
unconnected: the time with seconds, the kind (BCST a broadcast heard, CQ a
CQ heard, TX what your station sent), the S/N and the text as it came. Every
copy heard is its own line (except another station's level test, see below),
also a repeat by another path, each with its path (* marks the stations that
had repeated it); the messages show it once.
Link traffic itself is not listed. Calls between other stations are listed
too (this needs a VardeFM that reports them): lines of kind CALL, one per
call, changed as it goes on. They say only what your station heard: who
calls whom and via which stations, call heard n times, repeated by a Via
station or no repeat by it heard here, answered, linked, traffic, closing,
disconnected, or no longer heard after a minute with nothing. For example,
N3LO-7 calls N3LO-1 via N3LO-8; your station hears the call 3 times but not
N3LO-8 repeating it. The line reads N3LO-7 calling N3LO-1 via N3LO-8, call
heard 3 times, no repeat by N3LO-8 heard here (on screen with a dot between
the parts). That does not mean N3LO-8 did not hear the call, only that your
station did not hear it repeat. The S/N is the last burst's, as heard here;
point at the line for the S/N of each station heard. Stations not known:
session 4A (stations unknown). Calls with your own call sign are not listed.
CALL lines are not in the messages or the saved log file. A level test from
another station is one BCST line per run, changed as it goes on (Level test
from N3LO: burst 3 of 4, S/N 24.1 dB), also while the monitor is hidden. It
is not in the messages or the saved log file; the Audio Level Check shows
the latest one. Comms Monitor in the top bar shows or hides it.
The menu shows Everything, Broadcasts, CQ,
Our TX or Calls; Copy copies the lines shown. Ortoo keeps the last 500 lines
while it runs.
Drag the bar under On frequency, or above the Comms Monitor, to resize it.
A bar you drag takes room from the messages first, down to 2 lines and the
message box, then from the other panel, down to its header and one row.
Ortoo keeps the sizes you set, also after a restart. Double-click the bar
to size it automatically again: automatic sizes leave the messages 6 lines.
In a window too small for the sizes, the Comms Monitor gets smaller first,
then On frequency, only on screen. On frequency is one line high while
nobody was heard. When the messages get smaller, they stay on the newest
line, unless you scrolled back to read.
Deliveries, beside the messages (under them in a window under 900 pixels
wide), lists the files sent and received today. Drag the border between
them to resize it, or press Tab to reach the border and use the arrow keys;
double-click the border for the usual size. The Deliveries button on the
toolbar shows or hides it.
The search at the top of Deliveries finds files of every day: words in any
order (part of a file name, a call sign, or a form's name such as "ics
213"), a station, Both ways / Received / Sent, and Today / Last 7 days / All
days. Reset search goes back to today's list. The station list has only
the stations with a file in the days chosen.
The bar above the messages shows the station you are linked with, how
long, and the S/N both ways ("I hear them", "They hear me"); otherwise "Not
connected" or "Calling K1ABC...". Type in the box under the messages and
press Enter or click Send.
Clear, in the bar above the messages, empties the messages on screen in
every Ortoo window. It asks first. With "Save log file" on (Settings > Chat
Setup...), the lines stay in today's log file; with it off, they are gone.
Deliveries and files are not changed.
The status bar shows the modem line, BUSY, TX, Narrow or Wide, and at its
right end Digipeater, Relay files and Relay broadcasts, on or off.

A digipeater (section 4): the modem window says "repeating for [your call]",
and each repeat is an "rpt" line. Ortoo's status bar says "Digipeater: on"
at its right end. TX lights while the modem repeats for other stations.
While it repeats, the status bar says "Digipeater: repeating now", and the
messages say "Repeating for other stations (digipeater)" and, 30 seconds
after the last repeat, "Repeating ended: [n] repeats over [time]". Section 9
says how other stations use it.

Stop:
1. Click Stop Ortoo (Start menu or desktop).
2. It stops Ortoo and the modem. The modem releases PTT itself.
3. A box says what happened, e.g. "Ortoo stopped. The modem stopped and
   released PTT." Stop Ortoo while the modem is off says "Ortoo stopped.
   The modem was off." If something went wrong, the box also shows the
   details.
   Each Stop is written to %LOCALAPPDATA%\Ortoo\stop.log.
4. Ortoo's window (or browser tab) stays open. Close it.

From Ortoo's page: Settings > Stop Ortoo... Or the Stop Ortoo button at
the right end of the top bar: the same. A box asks "What do you want to
stop?": Stop Ortoo, Modem off only (see below) or Cancel. The page
then says "Ortoo is stopping... You can close this tab."; in Ortoo's own
window just "Ortoo is stopping...", as it closes by itself. In Ortoo's own
window, once Ortoo has stopped, it says "Ortoo stopped." and the window
closes by itself; a browser tab stays open. If all went well
there is no box. If something did not stop, a box says so, as in step 3, and
stop.log has it. Not while a call, a link, a file, a queued delivery, a ping,
a level test or an update is going. While your station is repeating for other
stations (digipeater), it asks first: Wait or Stop anyway. If the page does
not answer, use Stop Ortoo in the Start menu. Only for an Ortoo started with
Start Ortoo; one run by hand stops with Ctrl+C in its window.

ALWAYS use Stop Ortoo. NEVER close the modem window with its X, and never end
vardefm.exe in Task Manager. If the modem is cut off while it transmits, the
radio can stay keyed.

Last safety net: turn on your radio's time-out timer (TOT), in the radio's
menu. It unkeys the radio if PTT ever stays on. Set it to about 3 minutes:
longer than the 60 s Test tone.

If the modem window opens and shows red text, the modem stopped with an error.
Read the text. Then press Enter to close the window.

Free the radio for another program (VARA FM):
1. Click Stop Ortoo (the top bar, or Settings > Stop Ortoo...), then Modem
   off only. Not while a call, a link, a file, a queued delivery, a ping or
   a level test is going. While your station is repeating for other
   stations, it asks first: Wait or Turn off anyway.
2. The modem stops and releases PTT, as Stop does. Ortoo stays open. An
   amber bar at the top says "Modem off: your station is not on the air.
   The radio is free for another program." Connect becomes Turn modem on.
   CQ, Broadcast, Send File, Audio Level Check and the Ping, Connect and
   Send file buttons in On frequency are greyed ("Modem off"). Forms,
   Winlink and Deliveries still work; queued deliveries wait.
3. Start the other program (for example VARA FM) and use the radio.
4. When you are done: close the other program, then click Turn modem on.
   If VARA FM is still running, Ortoo asks first: Turn on anyway or Cancel.
   If the modem cannot start (for example the other program still holds
   the radio's COM port), the bar says why: "Not turned on: ...".
The modem stays off while Ortoo runs, also when an update or Station Setup
restarts Ortoo. Start Ortoo while Ortoo runs only opens its window. After
Stop Ortoo, a crash or a PC restart, Start Ortoo starts the modem again.
If the modem does not stop within 5 seconds, it is ended by force, as Stop
does: check the radio is NOT transmitting (CM108 / AIOC interface: unplug
its USB plug). If its Ctrl+C cannot be sent, the modem keeps running: press
Ctrl+C in the modem window.

The recording level (VARA FM on the same radio interface):
Often only the Windows recording level differs between Ortoo and VARA FM
(for example Ortoo 65, VARA FM 1). Ortoo switches it for you, and asks
first.
1. Ortoo notes its own level at Modem off only, at Stop Ortoo from its
   window, and when you close the Audio Level Check.
2. When Ortoo takes the radio back after that (Turn modem on, or Start
   Ortoo after Stop Ortoo), a level that is not Ortoo's is noted as the
   other program's. Not if Windows sees another device meanwhile (the
   radio interface moved to another USB port: Windows then gives it a
   default level).
3. Then it asks: "The recording level is 1. Set it back to 65 for Ortoo?"
   Set to 65, or Keep 1. A muted device: it offers to unmute it as well.
4. After Modem off only it asks: "Ortoo noted the recording level of
   Microphone (USB Audio Device): 65. Set it to 1 for VARA FM (its level
   last time)?" It says "the other program" until it has seen VARA FM
   running while the modem was off (or still running when it took the
   radio back).
5. The Stop Ortoo box has "Also set the recording level to 1 for VARA FM"
   under Stop Ortoo.
"Do this every time without asking" (with Set): no more questions that
way. Settings > Chat Setup..., Recording level: what was noted, Forget, a
switch to turn it all off, and both "without asking". Each change is a
line in the messages. The other program's level is never noted as Ortoo's
at Modem off or Stop (for example after Keep); only a change made while
the Audio Level Check is open does that. Only the recording device in
Station Setup is changed: never another microphone, never a speaker;
Microphone Boost and AGC are left alone. Stop Ortoo from the Start menu, a
crash or a PC restart note nothing: Ortoo then asks at the next Start, but
learns nothing from it.


7. ANTIVIRUS MESSAGES
---------------------
ESET may show a "Microphone Monitor" message about vardefm.exe. This is
expected. The modem listens to the radio through the sound card, and Windows
counts that as a microphone.
  - Do NOT click "End process accessing the microphone". That cuts off the
    modem, maybe while it transmits.
  - To stop the message: choose "Do not notify for this application".

Windows SmartScreen on Setup.exe: see section 2, step 2.


8. FORMS
--------
Ortoo comes with the LAXNORTHEAST forms V10, by Oliver K6OLI (MIT licence):
ICS 213, ICS 214, HAvBED, Resource Request, ED Capacity Poll, SitRep,
Check-In / Check-Out and DYFI.
Source: https://github.com/K6OLI/LAXNORTHEAST-FORMS
DYFI is USGS's earthquake report: Ortoo sends it over the air like any form;
it does not report to USGS.

Newer forms: when Oliver's forms have a newer version and Ortoo's list on
GitHub approves it, Forms on the toolbar has a dot and its menu starts with
"Newer forms are available (K6OLI, [date]). Install now". Click it: Ortoo
downloads them from GitHub, checks each file against its list (SHA-256) and
uses them at once. Nothing restarts, and nothing is installed without your
click. A form open then keeps its old version until you open it again. The
line is greyed during a call, a link or a file (point at it to see why).
Ortoo asks with Check for updates (section 10, the same setting); only an
installed release asks. The newer forms go in
%LOCALAPPDATA%\Ortoo\forms-k6oli, which is not in the data backups (they can
be installed again). Your own forms (below) still win.

To fill in a form: Forms on the toolbar, then the form. It opens blank in
its own window or tab. Fill it in and click the form's own Save JSON. Ortoo
saves the file in Documents\Ortoo\Filled forms and shows "saved" with
Send... (Send File with the file in it) and Show folder. Send... is greyed
when Send File is.
After saving, the form's own bar has Send... and Show folder too. Open
Filled forms folder, in the Forms menu, opens that folder (and makes it if
it is not there yet).
If Ortoo's window was closed after the form opened, the file goes to
Downloads instead: send it with Send File. A reloaded Ortoo page still saves
it.
Closing a form with entries not saved asks first. Print Form prints it. A
form opened from Ortoo cannot reach the internet (no HamDB lookup, and no
address or earthquake lookup in DYFI).
ICS 214's Live File Autosave does not work in Ortoo: use Save JSON.

A form file (.json) you send or receive opens in its form, read-only: click its
name in Deliveries.

Put your own form files (.html, with their forms.json) in:

  %LOCALAPPDATA%\Ortoo\forms

This folder is kept on updates. A form there wins over a form with the same
name that came with Ortoo.


9. RELAYS AND DIGIPEATERS (VIA)
-------------------------------
A Via is a station between you and the station you want to reach. Ortoo
has two kinds of Via. They work differently, and each needs its own
setting at the station in the middle.

Connect ... Via: a live link through a digipeater.
  The middle station's MODEM repeats your link as it happens. That station
  has "Digipeater: repeat for other stations" ticked in Station Setup
  (section 4). Its operator needn't do anything. You chat with the far
  station live, as on a direct link.

Send File ... Via: store and forward through another Ortoo station.
  Ortoo calls the relay, hands the file over and hangs up. The relay's
  Ortoo stores the file and calls the next station when the channel is
  clear. A receipt comes back the same way. The relay has "Relay files for
  other stations" on (Settings > Chat Setup...). Its modem needs nothing
  special.

Which one?
  - Connect Via: the far station is on the air now, you want to chat, and
    a station between you is a digipeater.
  - Send File Via: a file that should get there even if the far station is
    not listening now. The relay keeps trying (see "At the relay station").
  Each takes up to 2 Vias: Via 1 and Via 2.

Ping: check a path first
  Ping makes a short call, swaps S/N reports both ways, hangs up politely
  and writes one line, for example "Ping K1ABC: I hear them 18.2 dB good,
  they hear me 12.0 dB fair (direct)". Good (16 dB or more) gives the
  fastest speeds, fair (8 to under 16) works, poor (below 8) is slow.
  1. Connect: Call station, and Via 1 / Via 2 if needed. Click Ping
     (between Cancel and Connect). Or click Ping in an On frequency row
     (always direct).
  2. The status bar says "Pinging K1ABC..." until it is done. Once
     linked, it waits up to 10 seconds for their report, 8 more for each
     Via.
  3. Read the Ping line in the messages.
  Through a Via, each end measures only the hop next to it: how well you
  hear Via 1, and how well the far station hears the last Via ("last hop
  only"). With two Vias, the hop from Via 1 to Via 2 is not measured.
  The far station needs nothing new: it sees a short link. "They hear me"
  needs Ortoo there; without it the line says "not known".
  Disconnect stops a ping at once: the link closes on the next clear
  channel, and anything still going is cut. Queued files wait until it
  is over.

Cancel call: once your call is on the air, Ortoo waits a few seconds
  (Cancelling...) and closes the link at once if the station answers, so
  it is not left waiting. Press it again to stop at once.

Settings at the station in the middle
  - Station Setup, "Digipeater: repeat for other stations" (for Connect
    Via). On for a new station. Ticked, Start Ortoo runs the modem as a
    digipeater. Use a PTT line (rts:, dtr:, cm108). With vox, Save asks
    first ("Save anyway?", No is the default): a vox that is slow to key
    up, or still keyed from the last burst, spoils the repeats. The call
    sign must have no SSID, or -1 to -15.
  - Settings > Chat Setup..., "Relay files for other stations" (for Send
    File Via). On by default. Off, the file is refused. As Via 1 the
    sender sees "rejected by [your call]: RELAY DISABLED"; as Via 2, for
    example "[file] undeliverable: [Via 1]: RELAY DISABLED at [your call]".
  - Settings > Chat Setup..., "Accept incoming connections". On by
    default. The sender calls the relay: leave it on. The far station,
    and the sender for the receipt, need it on too.
  - Settings > Chat Setup..., "Relay broadcasts for other stations" (for
    CQ and Broadcast Vias, below). On by default.
  While your station is repeating ("Digipeater: repeating now" in the status
  bar), Ortoo asks before you call or ping, send a file, CQ, Broadcast or
  level test bursts: Wait, or Send anyway. Choose Wait. Queued files wait by
  themselves.

Send a file through a relay
  1. Send File: choose the file (max 1 MB). To: the far station. Via 1:
     the relay. Via 2: a second relay, only if needed.
  2. The line under the fields says what happens, for example "Ortoo calls
     N3LO-7, hands the file over and hangs up; the relays pass it on to
     K1ABC and a receipt comes back."
  3. Click Send.
  Linked with another station? Make it Via 1, or disconnect first.

What the sender sees
  - In the chat: "[file] handed to N3LO-7 for relay to K1ABC. N3LO-7 now
    delivers it and will tell you if it can't."
  - In Deliveries: "Handed to N3LO-7", then "Relaying via N3LO-7" once the
    link is closed. Its tooltip: the relay now delivers it, retries for up
    to 6 hours and tells you if it can't.
  - Retry now and Cancel are at the relay station, not on your row.
  - Then the outcome comes back, for example:
      "Delivered: [file] to K1ABC via N3LO-7 at 14:05"
      "[file] undeliverable: N3LO-7: no answer (6 attempts)"
      "[file] undeliverable: N3LO-7: not delivered in 6 h"
      "[file] undeliverable: cancelled at N3LO-7"
  - No word after 30 minutes: "? No receipt yet". It is not final: the
    receipt can still come.
  - Via 1 did not answer? Your own row says "Queued for N3LO-7" and the
    next try. It has Retry now and Cancel, and is retried as below.

At the relay station
  Each file you relay has a row in Deliveries: "Queued for K1ABC" and the
  next try, "Calling K1ABC...", "Forwarding to K1ABC...", then "Forwarded
  to K1ABC". The receipt passes back through your station too.
  - Ortoo calls when the channel is clear (no link, no other station
    sending), after a random 1 to 3 seconds.
  - While your station is repeating for others, queued items wait until 30
    seconds after the last repeat.
  - A call that fails is tried again after 2, 5, 10, 20 and 20 minutes:
    6 attempts, about an hour. After the 6th, the file is undeliverable and
    the sender is told.
  - "not counted: channel was busy": the channel was busy at the call, or
    in the 35 seconds before it. That try does not count: the attempt
    count stays, and the next try is planned as after a failed one.
  - A file still queued 6 hours after it came in is undeliverable.
  - Retry now: call at the next clear channel. If that call fails, it does
    not count, and the next try stays as it was.
  - Cancel: take it out of the queue. The sender is told "cancelled at
    [your call]".
  - Stop and Start keep the queue: it is tried again after Start.

CQ and Broadcast through a digipeater
  Broadcast and CQ (with no link) both show Via 1 and Via 2. They are one
  path: what you send with either is kept and shown in both next time.
  Empty fields: no Vias, the CQ or broadcast goes direct. Check them at the
  start of a net. They need the modem's KISS port.
  The station you name repeats each line once. Its Ortoo does it, not its
  modem: it needs "Relay broadcasts for other stations" on, and its
  Digipeater setting doesn't matter. Its call sign must match exactly: a
  line sent via N3LO-5 is not repeated by N3LO.
  - It waits a random 1 to 3 seconds and for a quiet channel. It never
    repeats while it has a link.
  - You see "Broadcast repeated by N3LO-7: 3 of 5 packets" (one line per
    station, counting up), or "CQ repeated by N3LO-7". With 2 Vias you
    usually hear only the first one.
  - A broadcast has no receipt.

10. UPDATE AND ROLL BACK
------------------------
Check for updates: in Ortoo, Help > Check for updates... asks GitHub whether
a newer Ortoo is out. It shows the new version, the first line of its
release notes (Update: Optional, or Update: All stations together) and a
link to the release page. Install (in that window, then Install now)
downloads its Setup.exe, checks it against the SHA-256 GitHub gives for it,
and runs it: Ortoo stops for less than a minute, updates and starts again.
Your settings and messages are kept. The downloaded Setup.exe files are kept
in %LOCALAPPDATA%\Ortoo\updates (the last two, for a roll back), with Setup's
log. "Check for updates when Ortoo starts" (Chat Setup, on by default) asks
20 seconds after each start and once a day while it runs, and writes one
line in the messages only when a newer version is out. Click that line (or
Tab to it and press Enter) to open Check for updates. During a call, a link
or a level test, that line waits until it ends. Ortoo sends GitHub nothing
but two requests (a newer Ortoo, newer forms: section 8) and, for Install,
the download: no call sign, no settings, nothing about your station. GitHub
sees your internet address, as with any web page.
Only an installed release checks; a test build does not. To install by hand
instead, follow the steps below.

Update:
1. Download the new Setup.exe from the latest release (section 1).
2. Run it. You do not have to uninstall first.
3. If Ortoo runs, Setup stops it first, with Stop Ortoo. If Stop had to end
   something by force, Setup says what and asks "Continue with the update?".
   The details are in %LOCALAPPDATA%\Ortoo\stop.log.
4. Setup saves backups in %LOCALAPPDATA%\Ortoo\backups: the old program
   (app-[version]) and your data (data-[time]-before-[version]). It keeps the
   last 2 program and the last 5 data backups.
5. Your settings, station, history and forms are kept.

Roll back: run the OLDER Setup.exe the same way. Keep the Setup.exe of each
version you install, for this. Older versions are also on
     https://github.com/ar3077/Ortoo/releases

If an update stops half-way (you cancel it, or a file is held by another
program), Setup puts the old program back, and if Setup had stopped Ortoo, it
starts it again. Run Setup again later. If Setup says not every old file could
be put back, run Setup again before you start Ortoo: it puts them back first.
Your data is kept. The old program is also in %LOCALAPPDATA%\Ortoo\backups.


11. UNINSTALL
-------------
1. Windows 11: Settings > Apps > Installed apps > Ortoo > Uninstall.
   Windows 10: Settings > Apps > Apps & features > Ortoo > Uninstall.
2. Answer Yes to "Uninstall Ortoo?". Ortoo and the modem are stopped now.
3. Answer Yes to "Are you sure you want to completely remove Ortoo ...?".
   (If you answer No here, Ortoo stays installed but stopped. Start it
   again with Start Ortoo.)
   If Stop had to end something by force, a box says so first. Check the
   radio is NOT transmitting.
4. At the end it asks whether to delete your data folder
   (%LOCALAPPDATA%\Ortoo). The default is No: your data is kept. Answer Yes
   only if you want your settings, history, forms and backups gone.

Received files and chat logs (Documents\Ortoo\Received, the chat logs in
its Logs folder) and C:\OrtooBundle are never deleted.
Winlink (Pat)'s folder (%LOCALAPPDATA%\Ortoo-Pat: Pat's settings, mail and
password) is never deleted either; the uninstaller's question about your
data folder names it. Delete it by hand if you want it gone.


12. IF SOMETHING GOES WRONG
---------------------------
Start says "This station is not set up yet ... Run Ortoo Station Setup first."
  Click Yes to open Station Setup. Fill it in and click Save (section 4).
  Then click Start Ortoo again.

A box says "Your station is repeating for other stations right now".
  Your modem is a digipeater and is repeating another session. Click Wait,
  and send when "Digipeater: repeating now" has gone from the status bar.

No COM port in Station Setup's PTT list.
  Many interfaces (for example Digirig) use a Silicon Labs CP210x USB chip.
  Install the "CP210x USB to UART Bridge VCP" driver from silabs.com. Plug
  the interface in again. Click "Refresh devices".

After the modem was restarted, its window fills nonstop with "audio input
error: buffer underrun or overrun". Nothing decodes. Calls get "No answer".
  Restart Windows. (Unplugging and replugging the interface may not help.)
  Then Start Ortoo again.

"buffer underrun or overrun" now and then in the modem window.
  Windows may be saving power. Plug in the charger (not battery). Then set
  the power mode to Best performance:
    Windows 11: Settings > System > Power & battery > Power mode (the
    "Plugged in" one, if there are two).
    Windows 10: click the battery icon on the taskbar and drag the slider
    to Best performance (no battery icon: Control Panel > Power Options >
    High performance). If there is no slider: Win+R, powercfg.cpl, High
    performance.
  On a test PC (a Surface), Recommended gave about 6 underruns a minute,
  Best performance less than 1 a minute.

Start says "the radio interface is not plugged in, or Windows gave it a new
name".
  Plug it into the same USB port as before. Or open Station Setup and choose
  it again. Then do the Audio Level Check.

Start says a port "is in use", or "the USB-stick bundle's ... is running".
  Something else uses the radio or the ports. A port: close the program the
  box names. The USB-stick bundle: Ctrl+C in both of its windows. Then Start
  Ortoo again.

Start says port 8300 "is in use", or Ortoo can't reach the modem.
  Another radio program uses the port or the radio. Close VARA Chat, VarAC
  and Winlink Express. Keep them from starting with Windows: Task Manager,
  the Startup apps tab (Windows 10: Startup), select each one, Disable.
  Then Start Ortoo again.

The Windows playback level makes no difference to your transmit level.
  Some USB sound cards ignore it. Ask for help: the TX gain is not in
  Station Setup in this version.

Setup says "Ortoo could not be stopped" or "Ortoo is still running".
  Something of Ortoo still runs: Ortoo, a modem, or the USB-stick bundle.
  The box lists it. Stop it (Stop Ortoo, or Ctrl+C in its window). Run
  Setup again. Nothing was changed.

Setup says "The backup before the update failed".
  Nothing was changed. Read the reason in the box (often a file that is
  open in another program). Close that program. Run Setup again.

Setup says "Your data could not be copied from the USB-stick bundle".
  Nothing was installed, and the bundle was not changed. Read the reason in
  the box. Ask for help before you try again.

Audio Level Check is greyed out.
  The modem is not running. Stop Ortoo, then Start Ortoo.

A file you sent through a relay (Via) shows "Relaying via" that station in
Deliveries.
  The relay has your file now. It delivers it, retries for up to 6 hours and
  tells you if it can't. Retry now and Cancel are at the relay station.
  See section 9.

"Send level test bursts" is greyed out.
  A link is up, being set up or closing: the line under the button says
  which. Or the modem has no KISS port: Stop Ortoo, then Start Ortoo.

The TX dot in Ortoo's status bar is grey ("TX?" or "Audio?"). A message
says the modem keyed PTT and has not released it, or that its sound card may
have stopped.
  The radio interface (for example a Digirig) dropped out for a moment.
  Check the radio is not transmitting. Stop Ortoo, then Start Ortoo again.
  If it happens again, check the interface's USB cable and port.

Start says "the digipeater needs this station's call sign", or "the modem
takes a digipeater's call sign with no SSID or with -1 to -15".
  Open Station Setup. Enter the call sign, or one with no SSID or -1 to -15.
  Or untick Digipeater. Then Start Ortoo again. See section 9.


13. WINLINK (PAT), INTERNET ONLY
--------------------------------
The Winlink button in Ortoo's toolbar opens Pat, a free Winlink email
program, in a new browser tab. Pat is a separate program, not part of
Ortoo; Ortoo can download it for you. This first version is internet only:
Pat reaches Winlink over the internet, and Ortoo keeps the radio and the
modem. Pat cannot use VardeFM from Ortoo yet.

First time:
1. Click Winlink in the toolbar. A box opens.
2. Click "Get Pat for me". Ortoo downloads Pat 1.1.0 for Windows from Pat's
   Releases page on GitHub and sets it up in Pat's folder. The box shows
   how far it is; Cancel stops it.
   If you already have Pat, click "I already have it: Browse..." instead
   and choose its pat.exe. Ortoo accepts only a file named pat.exe that
   answers as Pat.
3. The box says "Pat needs your grid square and your Winlink password.
   Enter them on the next page and click Save Changes." Click "Open
   Winlink (Pat)". Pat's settings page opens in a new tab.
4. Your call sign is there already (Ortoo fills it in, without the -SSID).
   Enter your grid square (Maidenhead locator) and your Winlink password.
   Click Save Changes.

Until you have saved once, Winlink shows the box again and opens Pat's
settings page. Later, Settings > Winlink (Pat)... > "Pat's settings" opens
it.

After that, Winlink opens Pat's page at once. Ortoo starts Pat when it is
not running, and the messages say "Winlink (Pat) opened on
127.0.0.1:[port], internet only. Ortoo keeps the modem." If Pat does not
start, the box shows Pat's last line. If you moved pat.exe, choose it again
there.

If the download fails, the box says why (no internet connection, or not
the expected file). Nothing is kept. Try again, or download Pat by hand
from Pat's Releases page (the link in the box; the file ending in
windows_i386.zip), unzip it and use Browse.

Sending mail:
1. In Pat's page, click Compose. Fill in To, Subject and the message.
2. Click Post. The message goes to Pat's Outbox.
3. Click Action > Connect. Under "(select alias)", choose telnet, then
   click Connect. Pat sends what is in the Outbox and fetches new mail.

The browser may ask whether Pat's page (127.0.0.1) may show
notifications. Click Allow or Block: mail works either way.

Winlink mail sent to a regular email address may land in that mailbox's
spam folder: look there if it does not arrive.

If Windows security blocks pat.exe (it can take a new program for a threat
by mistake), the box says so. The rest of Ortoo works. To see what it did,
look in Windows Security > Protection history.

Pat's folder: %LOCALAPPDATA%\Ortoo-Pat. Pat keeps its settings, mail and
password there. Ortoo never reads them, and Ortoo's backups and uninstall
leave this folder alone. Get Pat for me puts Pat itself there too, in
pat-1.1.0, with Pat's licence. It is separate from any Pat you already
use: that one is not touched, and keeps its own settings and mail.

Pat talks to Winlink itself (to check your call sign and password, and to
send and receive mail). Ortoo sends Winlink nothing.

Stop Ortoo, updates and Station Setup's Change... end Pat too. While Pat
is connected (or dialing), they ask first: Wait, or Stop anyway (Install
anyway, Change anyway). Pat's connection is closed before Pat ends. Closing
Pat's tab does not stop Pat; Stop Ortoo does. Stop Ortoo and Station Setup
from the Start menu do not ask: Pat stops with Ortoo, and Ortoo does not
close its connection first.

To use another pat.exe (a newer Pat, say): Settings > Winlink (Pat)...
shows the one in use. Click "Browse for pat.exe..." and choose the new one.
If Pat is running, it keeps running from the old one; the new one is used
at Pat's next start, after Ortoo stops.
