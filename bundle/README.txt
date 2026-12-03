ORTOO + VARDEFM ON-AIR TEST BUNDLE
==================================

What is in this folder
  vardefm.exe        the VardeFM 0.3.2-ortoo.5
  vcruntime140.dll   Microsoft C runtime that vardefm.exe needs (in case this PC lacks it)
  start-modem.ps1    starts the modem on the radio - edit its settings first (step 6)
  start-modem.cmd    double-click this to run start-modem.ps1
  start-ortoo.ps1    starts Ortoo
  start-ortoo.cmd    double-click this to run start-ortoo.ps1
  Ortoo\             the Ortoo program (no settings, no logs, no history)

All commands below are typed in a PowerShell window opened in C:\OrtooBundle:
  Start menu > type "PowerShell" > Windows PowerShell, then:
  cd C:\OrtooBundle


1. INSTALL NODE.JS
------------------
Download the "LTS" Windows installer from https://nodejs.org and run it with
the default options. Close and reopen PowerShell afterwards, then check:

  node --version


2. COPY THIS FOLDER
-------------------
Copy the whole OrtooBundle folder to C:\OrtooBundle (the path matters only for
these instructions). If it came from a download or a zip file, unblock it once:

  Get-ChildItem C:\OrtooBundle -Recurse | Unblock-File


3. FIND THE SOUND CARD AND PTT PORT
-----------------------------------
Plug in the radio interface, then:

  .\vardefm devices

Note the radio interface's input and output names (any unique part of the
name is enough, e.g. "USB Audio") and its COM port (e.g. COM5) or CM108 entry.

Plug the radio interface into the SAME USB port every time. Windows treats a
different port as a new device, with its own default recording level.

Turn off Microphone Boost, AGC and audio "enhancements" for that device
(Win+R, mmsys.cpl, Recording tab, the device > Properties).


4. CHECK PTT (the radio transmits for 2 seconds - use a dummy load or a clear frequency)
---------------------------------------------------------------------------------------
Serial interface keying on RTS (e.g. Digirig), replace COM5 with yours:

  .\vardefm ptt-test --ptt rts:COM5

AIOC or CM108-type interface instead:

  .\vardefm ptt-test --ptt cm108


5. SET THE TRANSMIT LEVEL
-------------------------
Send a 10-second tone and adjust the Windows output level, the radio's
mic/data gain (or --tx-gain in start-modem.ps1) for about 2.5 kHz deviation.
Without a deviation meter, start low and raise it until the other station's
Audio Level Check (step 11) shows your bursts in the target band without
clipping.

  .\vardefm tone --audio-out "USB Audio" --ptt rts:COM5 --seconds 10

Squelch: just high enough to close when nobody is transmitting.
(More detail: VardeFM docs\RADIO.md, section 2.)

The receive level is set in step 11, once Ortoo is running.


6. EDIT start-modem.ps1
-----------------------
Right-click start-modem.ps1 > Edit (or open it in Notepad) and set, at the top:

  $AudioIn  = 'USB Audio'      your input name from step 3
  $AudioOut = 'USB Audio'      your output name from step 3
  $Ptt      = 'rts:COM5'       what worked in step 4 (rts:COMn, dtr:COMn or cm108)
  $TxDelay  = '0.25'           leave as is unless the radio is slow to key up

Leave $Mode = 'narrow' and the ports 8300 / 8100 as they are. Save.


7. START THE MODEM
------------------
Double-click start-modem.cmd, or:

  powershell -ExecutionPolicy Bypass -File .\start-modem.ps1

Leave that window open. Stop it with Ctrl+C.


8. START ORTOO
--------------
Double-click start-ortoo.cmd, or in a second PowerShell window:

  cd C:\OrtooBundle
  powershell -ExecutionPolicy Bypass -File .\start-ortoo.ps1

Leave that window open too. Stop it with Ctrl+C.


9. OPEN ORTOO
-------------
In a browser:

  http://localhost:3000

The status bar should show the modem as VardeFM (found from its VERSION reply).


10. SET YOUR CALLSIGN (and the received-files folder)
-----------------------------------------------------
Settings > Chat Setup... (Ctrl+S):

  My callsign              your callsign (it starts as N0CALL - must be changed)
  Save received files to   e.g. C:\OrtooBundle\Received (it starts as Documents\Ortoo\Received)

Leave Host 127.0.0.1, Command port 8300, Data port 8301,
KISS Host 127.0.0.1, KISS Port 8100. Click Save.

Your settings are kept in C:\OrtooBundle\Ortoo\settings.json; the debug log,
Deliveries and relay queue are written next to it.


11. SET THE RECEIVE LEVEL (Audio Level Check)
---------------------------------------------
Ask another station to send a Broadcast every 15-20 seconds. In Ortoo:

  Settings > Audio Level Check...

The bar shows what the sound card hears right now. The arrow marks the peak of
the last burst the modem decoded ("Last decoded signal: -8.2 dBFS, 12 s ago").

Adjust the Windows recording level (Win+R, mmsys.cpl, Recording tab, the
radio interface > Properties > Levels) until the ARROW sits in the outlined
target band, -10 to -6 dBFS. Then wait for the next burst and check again.

- Trust the arrow, not the bar. On a radio with open squelch on its data jack,
  the hiss is about as loud as the data, so the bar may not move during a
  burst. That's normal.
- "Clipping" means too loud: turn the level down.
- "silent" means no audio reaches the sound card: check the recording device
  in Windows and that it isn't muted.
- Windows slider steps are not dB. Move a few steps at a time.
- After any re-plug of the radio interface, open the Audio Level Check again.

Cross-check without Ortoo (modem stopped first): monitor prints the level and
advice (ok / loud / quiet) while the other station transmits. Stop it with
Ctrl+C.

  .\vardefm monitor --audio-in "USB Audio"


Stopping
--------
Ctrl+C in the Ortoo window, then Ctrl+C in the modem window (PTT is released).


If something goes wrong
-----------------------
"VCRUNTIME140.dll was not found": keep vcruntime140.dll next to vardefm.exe,
  or install the Microsoft Visual C++ Redistributable (x64).
"node is not recognized": Node.js isn't installed, or PowerShell was opened
  before installing it - reopen it.
Ortoo says connection refused at 127.0.0.1:8300: the modem isn't running.
Port 3000 already in use: another Ortoo is running. To use another port, stop
  Ortoo, put "httpPort": 3002 in Ortoo\settings.json, start it again and open
  http://localhost:3002 (this one is not on the Settings page).
Audio Level Check is greyed out: the modem isn't running, or it is older than
  VardeFM 0.3.2-ortoo.2.
