ORTOO QUICK START
=================
You need: Windows 10 or 11 (64-bit), your radio with its interface (e.g.
Digirig) plugged into the USB port you will always use, and another Ortoo
station on the air to test with.

Moving from the USB-stick bundle? Stop it first (Ctrl+C in both of its
windows). Setup refuses while it runs.

1. INSTALL
   - Edge says the file "isn't commonly downloaded"? Click "..." next to
     it, Keep, Show more, Keep anyway. (The file is not signed.)
     Other browsers may not ask; Windows may still show "Windows
     protected your PC".
   - Double-click Ortoo-[version]-Setup.exe.
   - Windows may show "Windows protected your PC": click More info, then
     Run anyway.
   - Choose "I accept the agreement", then Next, Next, Install.
   - Leave "Read the Quick Start" and "Open Ortoo Station Setup now"
     ticked. Click Finish.
   - Plug in the charger. Set the power mode to Best performance (saving
     power makes the modem miss audio):
     Windows 11: Settings > System > Power & battery > Power mode.
     Windows 10: click the battery icon on the taskbar and drag the slider
     to Best performance (no battery icon: Control Panel > Power Options >
     High performance).

2. STATION SETUP (opens by itself)
   - Call sign: yours.
   - Audio input and Audio output: your interface
     (Digirig: "USB Audio Device" or "USB PnP Sound Device").
   - PTT: Digirig: the rts: line of the COM port named "Silicon Labs
     CP210x USB to UART Bridge". No names shown? Unplug the Digirig,
     click Refresh devices; the COM port that went away is the Digirig.
     Plug it in again and click Refresh devices.
   - Click Test PTT, then Yes. The radio keys for 2 seconds.
   - Digipeater: ticked for a new station, so other stations can use
     you as a Via (Full Guide, section 9). Untick it if this station
     must not transmit for others.
   - Click Save. "Start Ortoo now?": click Yes (step 3 is then done).
   Moving from the USB-stick bundle? The values are already filled in;
   Digipeater stays off. Check them and click Save.
   To change them later: in Ortoo, Settings > Station Setup..., Change...

3. START
   - Start Ortoo: double-click it on the desktop, or click it in the
     Start menu.
   - Two small windows open minimized. Leave them alone.
   - Ortoo opens in its own window. (Its page already open? Then a box
     says so, and no second window opens.) To use your browser instead:
     Settings > Chat Setup..., Open Ortoo in: my browser.
   - Closing this window does not stop Ortoo: the station stays on the
     air. Use Stop Ortoo.

4. SET THE RECEIVE LEVEL (once)
   - Ask another station to send level test bursts (Settings > Audio Level
     Check... > Send level test bursts), or a Broadcast every 15-20 seconds.
   - In Ortoo: Settings > Audio Level Check... (greyed out until the
     modem is connected: the first dot in the status bar is green).
   - Change the Windows recording level (Win+R, mmsys.cpl, Recording,
     your interface, Properties, Levels) until the ARROW sits in the
     green band (-10 to -6 dBFS).
   - VARA FM on the same interface: Ortoo notes this level and offers to
     switch between it and VARA FM's (Full Guide, section 6).

5. MAKE A CONTACT
   - Connect > Call station: their call sign > Connect.
   - Ping (in Connect, or in an On frequency row): checks the S/N both ways.
   - Type in the box under the messages; press Enter or click Send.
   - Send File: choose the file (max 1 MB), check To, click Send.
   - Forms: pick one, fill it in, click its Save JSON, then Send... in Ortoo.

6. STOP
   - Stop Ortoo: in Ortoo's page, Settings > Stop Ortoo...; or
     double-click Stop Ortoo on the desktop, or click it in the Start
     menu.
   - Never close the modem window with its X.
   - Closed Ortoo's window? After a few seconds a box asks: Open Ortoo,
     Stop Ortoo or Leave it running.
   - Another program (VARA FM) needs the radio? Stop Ortoo > Modem off
     only. Ortoo stays open; Turn modem on brings the modem back.

GOOD TO KNOW
   - Turn on your radio's time-out timer (about 3 minutes).
   - Security software may say vardefm.exe uses the microphone. That is
     expected: don't end it.
   - If the other station hears you weakly or can't decode you:
     Full Guide, section 4, "Set the transmit level".
   - Relays: Send File can go through other Ortoo stations (Via). See the
     Full Guide, section 9.

Problem, or something not covered here? Start menu > Ortoo Full Guide,
or Help > Full Guide in Ortoo.
