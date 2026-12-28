; ortoo.iss - Ortoo's per-user installer (release step 2c). Built by build-installer.ps1, never by hand:
; it passes /DAppVersion /DAppVersionNumeric /DNodeVersion /DVardefmVersion /DPayloadDir and, for a test
; build, /DOrtooTest=1.
;
; Installs for the current user only: {app} = %LOCALAPPDATA%\Programs\Ortoo (no folder page), the data
; folder %LOCALAPPDATA%\Ortoo (never removed by an update; the uninstaller asks, default No).
; The logic is in bin\ortoo-install.ps1 (tested in scripts-test), run from {tmp} before anything is
; copied, and in the installed bin\ortoo-stop.ps1:
;   PrepareToInstall  an update: the OLD install's Stop (-Quiet): 0 go on; 1 something was ended by
;                     force: Stop's summary (StopText) and "Continue?" (default Yes); 2 or anything
;                     else: refused.
;                     Then ortoo-install.ps1 -Check (this data folder's Ortoo, any modem, the stick
;                     bundle, a program run from {app}): refused while something runs. Then an update
;                     makes its backups (-Backup), a first install migrates from the stick bundle
;                     (-Migrate) when the data folder has no settings.json and the bundle has one.
;                     Before all that, a leftover {app}\.new / .old of an update that broke off is
;                     cleaned up (-Clean: the old install put back exactly).
;   The copy          stage and swap: the payload goes into {app}\.new, the old install untouched (a
;                     Cancel or a failed copy leaves it as it was: Inno removes .new); version.txt last,
;                     and after it SwapIn (ortoo-install.ps1 -Swap) puts the new files in place file by
;                     file. If a file can't be moved it puts everything back; Setup says so in a box of
;                     its own (the file, "Close what holds it, then run Setup again."), and the guard
;                     entry after version.txt calls Abort (silent: exit 5): Inno rolls the copy back with
;                     no box of its own (no Try again / Skip), and the old install is as it was. Inno's uninstall log names the .new paths:
;                     [UninstallDelete] lists what the swap put in place.
;   An update whose Stop stopped something (its report) and that then does not finish (a refusal after
;                     Stop, a failed swap, Cancel or a failure during the copy) starts the OLD Ortoo again
;                     (RestartOld; silent: -NoBrowser -NoPageBox -Answer no), and its message says so.
;   The installer never closes or kills a program: CloseApplications=no (Inno's Restart Manager would
;   close a modem, and a modem ended that way can leave the radio transmitting).
;   InitializeUninstall  the installed Stop (-Quiet) first; exit 2 (or worse) cancels the uninstall; exit 1
;                        (something ended by force) is shown, with Stop's summary, and the uninstall goes on.
;   usPostUninstall      asks whether to delete the data folder too (default No; a silent uninstall
;                        keeps it).
; Everything run with an environment where ORTOO_SETTINGS names <data>\settings.json, so Stop and the
; Setup run at the end act on this data folder.
; The guides (when the payload has them): "Ortoo Quick Start" (QUICK-START.txt) and "Ortoo Full Guide"
; (README.txt; "Ortoo README" before, removed by an update); a first install's finish page offers
; "Read the Quick Start" (ticked). Windows sorts the Start menu folder by name: no order can be set.
;
; A test build (/DOrtooTest=1): its own AppId, "Ortoo Test" (Apps & Features, Start menu group,
; {autopf}\Ortoo Test), the desktop shortcuts "Start Ortoo Test" / "Stop Ortoo Test"; the data folder from /DATADIR= (else
; %LOCALAPPDATA%\Ortoo Test) and the bundle from /BUNDLE= (else none), so it never touches a real Ortoo.

#ifndef AppVersion
  #error AppVersion not passed: build with installer\build-installer.ps1
#endif
#ifndef AppVersionNumeric
  #error AppVersionNumeric not passed: build with installer\build-installer.ps1
#endif
#ifndef PayloadDir
  #error PayloadDir not passed: build with installer\build-installer.ps1
#endif
#ifndef NodeVersion
  #error NodeVersion not passed: build with installer\build-installer.ps1
#endif
#ifndef VardefmVersion
  #error VardefmVersion not passed: build with installer\build-installer.ps1
#endif

#ifdef OrtooTest
  #define MyAppId "8B79FD9B-CCD9-4BE4-9E1A-453C86CACD01"
  #define MyAppName "Ortoo Test"
  #define MyDesktopName "Start Ortoo Test"
  #define MyDesktopStopName "Stop Ortoo Test"
#else
  ; One GUID, generated once (DECISIONS 2c #6): never change it, or updates become second installs.
  #define MyAppId "A068DDBA-5DC6-4E60-B0E1-BF25A089BDA4"
  #define MyAppName "Ortoo"
  #define MyDesktopName "Start Ortoo"
  #define MyDesktopStopName "Stop Ortoo"
#endif

; Every PowerShell shortcut: the real 64-bit Windows PowerShell 5.1 (x64 install mode makes {sys} the real
; System32), no profile, Bypass (no Mark of the Web on installed files), no window of its own (PsArgs).
#define PS "{sys}\WindowsPowerShell\v1.0\powershell.exe"

[Setup]
AppId={{{#MyAppId}}
AppName={#MyAppName}
AppVersion={#AppVersion}
AppVerName={#MyAppName} {#AppVersion}
AppPublisher=John N3LO
AppPublisherURL=https://github.com/ar3077/Ortoo
VersionInfoVersion={#AppVersionNumeric}
VersionInfoProductVersion={#AppVersionNumeric}
VersionInfoTextVersion={#AppVersion}
VersionInfoProductTextVersion={#AppVersion}
VersionInfoDescription={#MyAppName} Setup
PrivilegesRequired=lowest
DefaultDirName={autopf}\{#MyAppName}
DisableDirPage=yes
UsePreviousAppDir=yes
DefaultGroupName={#MyAppName}
DisableProgramGroupPage=yes
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0
CloseApplications=no
RestartApplications=no
LicenseFile={#PayloadDir}\LICENSE
SetupIconFile={#PayloadDir}\ortoo.ico
UninstallDisplayIcon={app}\ortoo.ico
UninstallDisplayName={#MyAppName}
OutputBaseFilename=Ortoo-{#AppVersion}-Setup
Compression=lzma2/max
SolidCompression=yes
WizardStyle=modern
SetupLogging=yes

[Tasks]
; One box for both desktop shortcuts, Start and Stop (ticked by default; Inno remembers the choice).
Name: desktopicon; Description: "Desktop shortcuts to start and stop Ortoo"; GroupDescription: "Shortcuts:"

[InstallDelete]
; (Files removed upstream do not linger in {app}: the swap moves every old file out.)
; The Full Guide's shortcut had another name before: Inno never removes an icon it no longer lists.
Type: files; Name: "{group}\Ortoo README.lnk"
; The desktop box unticked in an update: Inno never removes an icon whose task is not chosen, so
; both desktop shortcuts go here (kept in step with the box).
Type: files; Name: "{userdesktop}\{#MyDesktopName}.lnk"; Tasks: not desktopicon
Type: files; Name: "{userdesktop}\{#MyDesktopStopName}.lnk"; Tasks: not desktopicon

[UninstallDelete]
; What the swap put in place (Inno's log names the {app}\.new paths it copied to).
Type: filesandordirs; Name: "{app}\app"
Type: filesandordirs; Name: "{app}\bin"
Type: filesandordirs; Name: "{app}\modem"
Type: filesandordirs; Name: "{app}\node"
Type: filesandordirs; Name: "{app}\.new"
Type: filesandordirs; Name: "{app}\.old"
Type: files; Name: "{app}\LICENSE"
Type: files; Name: "{app}\QUICK-START.txt"
Type: files; Name: "{app}\README.txt"
Type: files; Name: "{app}\THIRD-PARTY-NOTICES.txt"
Type: files; Name: "{app}\ortoo.ico"
Type: files; Name: "{app}\version.txt"

[Messages]
ExitSetupMessage=Setup is not complete. If you exit now, Ortoo is not installed or updated: an Ortoo that was installed stays as it was, and if Setup stopped it, Setup starts it again.%n%nYou can run Setup again later to finish.%n%nExit Setup?

[Dirs]
Name: "{code:GetDataDir}"; Flags: uninsneveruninstall

[Files]
; For [Code] before anything is installed: extracted to {tmp} (listed first, so ExtractTemporaryFile
; finds these, not the payload's copies).
Source: "{#PayloadDir}\bin\ortoo-install.ps1"; Flags: dontcopy
Source: "{#PayloadDir}\bin\ortoo-common.ps1"; Flags: dontcopy
Source: "{#PayloadDir}\bin\ortoo-json.js"; Flags: dontcopy
Source: "{#PayloadDir}\node\node.exe"; Flags: dontcopy
; The payload into {app}\.new; version.txt last, then the swap (SwapIn).
Source: "{#PayloadDir}\*"; DestDir: "{app}\.new"; Excludes: "\version.txt"; Flags: recursesubdirs createallsubdirs ignoreversion
; A failed entry is the one way [Code] can stop the copy with Inno's rollback (an exception in AfterInstall
; is only shown, and Setup goes on): each guard below fails (its DestDir raises) only when its Check is true.
#ifdef OrtooTest
; Tests only: ORTOO_TEST_FAIL_COPY=1 stops the copy here, after the payload (as a Cancel there would).
Source: "{#PayloadDir}\version.txt"; DestDir: "{code:TestFaultDir}"; Flags: ignoreversion; Check: TestFaultWanted
#endif
Source: "{#PayloadDir}\version.txt"; DestDir: "{app}\.new"; Flags: ignoreversion; AfterInstall: SwapIn
Source: "{#PayloadDir}\version.txt"; DestDir: "{code:SwapFailedDir}"; Flags: ignoreversion; Check: SwapFailed

[Icons]
Name: "{group}\Start Ortoo"; Filename: "{#PS}"; Parameters: "{code:PsArgs|ortoo-start.ps1}"; WorkingDir: "{app}"; IconFilename: "{app}\ortoo.ico"; Flags: runminimized
Name: "{group}\Stop Ortoo"; Filename: "{#PS}"; Parameters: "{code:PsArgs|ortoo-stop.ps1}"; WorkingDir: "{app}"; IconFilename: "{app}\ortoo.ico"; Flags: runminimized
Name: "{group}\Ortoo Station Setup"; Filename: "{#PS}"; Parameters: "{code:PsArgs|ortoo-setup.ps1}"; WorkingDir: "{app}"; IconFilename: "{app}\ortoo.ico"; Flags: runminimized
Name: "{group}\Ortoo data folder"; Filename: "{win}\explorer.exe"; Parameters: """{code:GetDataDir}"""
#if FileExists(PayloadDir + "\QUICK-START.txt")
Name: "{group}\Ortoo Quick Start"; Filename: "{app}\QUICK-START.txt"
#endif
#if FileExists(PayloadDir + "\README.txt")
Name: "{group}\Ortoo Full Guide"; Filename: "{app}\README.txt"
#endif
Name: "{userdesktop}\{#MyDesktopName}"; Filename: "{#PS}"; Parameters: "{code:PsArgs|ortoo-start.ps1}"; WorkingDir: "{app}"; IconFilename: "{app}\ortoo.ico"; Flags: runminimized; Tasks: desktopicon
Name: "{userdesktop}\{#MyDesktopStopName}"; Filename: "{#PS}"; Parameters: "{code:PsArgs|ortoo-stop.ps1}"; WorkingDir: "{app}"; IconFilename: "{app}\ortoo.ico"; Flags: runminimized; Tasks: desktopicon

[Run]
#if FileExists(PayloadDir + "\QUICK-START.txt")
Filename: "{app}\QUICK-START.txt"; Description: "Read the Quick Start"; Flags: postinstall shellexec nowait skipifsilent; Check: NoStation
#endif
Filename: "{#PS}"; Parameters: "{code:PsArgs|ortoo-setup.ps1}"; WorkingDir: "{app}"; Description: "Open Ortoo Station Setup now"; Flags: postinstall nowait skipifsilent runminimized; Check: NoStation
; With a station.json (an update, or a first install whose data folder an uninstall kept): ticked. A migration
; writes none (Station Setup imports the bundle's values), so it gets "Open Ortoo Station Setup now".
Filename: "{#PS}"; Parameters: "{code:PsArgs|ortoo-start.ps1} -NoPageBox{code:KeepModemOffArg}"; WorkingDir: "{app}"; Description: "Start Ortoo now"; Flags: postinstall nowait skipifsilent runminimized; Check: HasStation

[Code]
const
  UninstKey = 'Software\Microsoft\Windows\CurrentVersion\Uninstall\{' + '{#MyAppId}' + '}_is1';

var
  DataDirValue: String;
  BundleDirValue: String;
  IsUpdateInstall: Boolean;
  AppDirValue: String;
  StoppedOrtoo: Boolean;
  Restarted: Boolean;
  InstallDone: Boolean;
  SwapFailedValue: Boolean;
  CopyStarted: Boolean;
  SwapText: String;

// The installer's children (Stop, ortoo-install.ps1, the Setup / Start run at the end) inherit it.
function SetEnvironmentVariable(lpName, lpValue: String): Integer;
  external 'SetEnvironmentVariableW@kernel32.dll stdcall';

// A path for a command line: quoted, never with a trailing backslash (a \" would escape the quote).
function Q(const S: String): String;
begin
  Result := '"' + RemoveBackslash(S) + '"';
end;

procedure SetDataDir(const Dir: String);
begin
  DataDirValue := RemoveBackslash(Dir);
  SetEnvironmentVariable('ORTOO_SETTINGS', DataDirValue + '\settings.json');
end;

procedure InitDirs;
var
  S: String;
begin
  if DataDirValue <> '' then exit;
#ifdef OrtooTest
  S := ExpandConstant('{param:DATADIR|}');
  if S = '' then S := ExpandConstant('{localappdata}\Ortoo Test');
  SetDataDir(S);
  S := ExpandConstant('{param:BUNDLE|}');
  if S = '' then S := ExpandConstant('{tmp}\no-bundle');
  BundleDirValue := RemoveBackslash(S);
#else
  SetDataDir(ExpandConstant('{localappdata}\Ortoo'));
  BundleDirValue := 'C:\OrtooBundle';
#endif
  Log('Data folder: ' + DataDirValue + '; stick bundle: ' + BundleDirValue);
end;

function GetDataDir(Param: String): String;
begin
  InitDirs;
  Result := DataDirValue;
end;

// The finish page offers nothing after a failed swap (Ignore in the guard's box): it would run the OLD
// scripts (an older ortoo-start.ps1 has no -NoPageBox).
function NoStation: Boolean;
begin
  Result := (not SwapFailedValue) and not FileExists(GetDataDir('') + '\station.json');
end;

function HasStation: Boolean;
begin
  Result := (not SwapFailedValue) and FileExists(GetDataDir('') + '\station.json');
end;

// Modem off V1: the finish page's Start keeps a modem that was off off (ortoo-start.ps1
// -KeepModemOff) only when this Setup stopped Ortoo; otherwise Start turns it on, as always.
function KeepModemOffArg(Param: String): String;
begin
  if StoppedOrtoo then Result := ' -KeepModemOff' else Result := '';
end;

// A string for PowerShell, in single quotes.
function PsQ(const S: String): String;
var
  T: String;
begin
  T := S;
  StringChangeEx(T, '''', '''''', True);
  Result := '''' + T + '''';
end;

// A shortcut's (and a finish-page entry's) arguments for a script in {app}\bin. A test build's set
// ORTOO_SETTINGS to its own data folder: the installed scripts use %LOCALAPPDATA%\Ortoo otherwise.
function PsArgs(Script: String): String;
begin
#ifdef OrtooTest
  Result := '-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -Command "$env:ORTOO_SETTINGS=' + PsQ(GetDataDir('') + '\settings.json') +
    '; & ' + PsQ(ExpandConstant('{app}\bin\') + Script) + '"';
#else
  Result := '-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "' + ExpandConstant('{app}\bin\') + Script + '"';
#endif
end;

// A PowerShell script, hidden, its output captured (and logged line by line); the exit code, or -1.
function RunPs(const Script, Args: String; var Text: String): Integer;
var
  Code, I: Integer;
  Output: TExecOutput;
begin
  Text := '';
  Log('Running ' + ExtractFileName(Script) + ' ' + Args);
  if not ExecAndCaptureOutput(ExpandConstant('{#PS}'), '-NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File ' + Q(Script) + ' ' + Args,
      '', SW_HIDE, ewWaitUntilTerminated, Code, Output) then
  begin
    Text := 'PowerShell could not be run: ' + SysErrorMessage(Code);
    Log(Text);
    Result := -1;
    exit;
  end;
  for I := 0 to GetArrayLength(Output.StdOut) - 1 do
  begin
    Text := Text + Output.StdOut[I] + #13#10;
    Log('  | ' + Output.StdOut[I]);
  end;
  for I := 0 to GetArrayLength(Output.StdErr) - 1 do
  begin
    Text := Text + Output.StdErr[I] + #13#10;
    Log('  | ' + Output.StdErr[I]);
  end;
  Log(ExtractFileName(Script) + ' ' + Args + ': exit ' + IntToStr(Code));
  Result := Code;
end;

// What a box says of Stop: its "SUMMARY: " line and where its report is (<data>\stop.log, if there). From a
// Stop without that line (an older install's, updated now): its whole output.
function StopText(const Text: String): String;
var
  I: Integer;
  T: String;
begin
  Result := Text;
  T := #10 + Text;
  I := Pos(#10 + 'SUMMARY: ', T);
  if I = 0 then exit;
  T := Copy(T, I + 1 + Length('SUMMARY: '), MaxInt);
  I := Pos(#13, T);
  if I = 0 then I := Pos(#10, T);
  if I > 0 then T := Copy(T, 1, I - 1);
  Result := T + #13#10;
  // Stop writes it only once it found the data folder.
  if FileExists(DataDirValue + '\stop.log') then
    Result := Result + #13#10 + 'Details: ' + DataDirValue + '\stop.log' + #13#10;
end;

// (0.1.9 part 3, item 3) The heading of the box after Stop's exit 1. Exit 1 is also run.json not readable
// with no modem found (one may still run): nothing was ended by force then, so it is not said.
function StopHeading(const Output: String): String;
var
  T: String;
begin
  T := StopText(Output);
  if (Pos('run.json could not be read, so Stop cannot tell', T) > 0) and (Pos('ended by force', T) = 0) then
    Result := 'Stop Ortoo could not tell whether the modem still runs'
  else
    Result := 'Stop Ortoo had to end something by force';
end;

function Refuse(const Why: String): String;
begin
  Log('Refused: ' + Why);
  Result := Why;
end;

// Whether Stop's report says it stopped something: a line "ortoo pid N (...): ...; exited ..." or
// "...: killed" (the same words in every Stop since orange 1; "left running" stops nothing).
function StopStoppedSomething(const Text: String): Boolean;
var
  T, L: String;
  I: Integer;
begin
  Result := False;
  T := Text;
  StringChangeEx(T, #13#10, #10, True);
  T := T + #10;
  while T <> '' do
  begin
    I := Pos(#10, T);
    L := Copy(T, 1, I - 1);
    T := Copy(T, I + 1, MaxInt);
    if ((Pos('ortoo pid ', L) = 1) or (Pos('modem pid ', L) = 1)) and ((Pos('; exited', L) > 0) or (Pos(': killed', L) > 0)) then
    begin
      Result := True;
      exit;
    end;
  end;
end;

// orange3 D: an update that stopped Ortoo and then did not finish starts the OLD one again (its own
// ortoo-start.ps1: the old install is as it was), once: silent with -NoBrowser -NoPageBox -Answer no
// (no browser, no box, no question), else with -NoPageBox (the page reconnects by itself). -NoPageBox
// only if that Start has it. Returns what to tell the user, or '' when Setup stopped nothing.
function RestartOld: String;
var
  StartPs, Args, Text: String;
  Script: AnsiString;
begin
  Result := '';
  if (not StoppedOrtoo) or Restarted then exit;
  Restarted := True;
  StartPs := AppDirValue + '\bin\ortoo-start.ps1';
  Log('Starting the old Ortoo again (Setup stopped it, and the update did not finish).');
  if not LoadStringFromFile(StartPs, Script) then Script := '';
  Args := '';
  if WizardSilent then Args := Args + ' -NoBrowser';
  if Pos('NoPageBox', Script) > 0 then Args := Args + ' -NoPageBox';
  if WizardSilent then Args := Args + ' -Answer no';
  // Modem off V1: a modem that was off stays off, if the old Start knows -KeepModemOff.
  if Pos('KeepModemOff', Script) > 0 then Args := Args + ' -KeepModemOff';
  if RunPs(StartPs, Trim(Args), Text) = 0 then
    Result := 'Ortoo was started again.'
  else
    Result := 'Ortoo could not be started again: start it from the Start menu.';
  Log(Result);
end;

// A refusal after Stop: Ortoo started again first, and the text says so.
function RefuseAfterStop(const Why: String): String;
var
  S: String;
begin
  S := RestartOld;
  if S <> '' then
    Result := Refuse(Why + #13#10#13#10 + S)
  else
    Result := Refuse(Why);
end;

// Whether Stop's report says a "<Role> pid N ..." was left running (orange4 b): "...; left running."
// (a modem Ctrl+C could not reach) or "...: could NOT be ended". Not "...; left alone" (a stale run.json
// entry: not running, or its pid is another process now) (orange4 review 1).
function StopLeftRunning(const Text, Role: String): Boolean;
var
  T, L: String;
  I: Integer;
begin
  Result := False;
  T := Text;
  StringChangeEx(T, #13#10, #10, True);
  T := T + #10;
  while T <> '' do
  begin
    I := Pos(#10, T);
    L := Copy(T, 1, I - 1);
    T := Copy(T, I + 1, MaxInt);
    if (Pos(Role + ' pid ', L) = 1) and ((Pos('left running', L) > 0) or (Pos('could NOT be ended', L) > 0)) then
    begin
      Result := True;
      exit;
    end;
  end;
end;

// A refusal after Stop stopped one part and not the other (orange4 b, R2): the restart's line says
// what was left running. Kind 'modem': Stop could not stop the modem; 'named': -Check named what runs.
function RefuseAfterStopLeft(const Why, Kind: String): String;
var
  S: String;
  Started: Boolean;
begin
  S := RestartOld;
  if S = '' then
  begin
    Result := Refuse(Why);
    exit;
  end;
  Started := S = 'Ortoo was started again.';
  if (Kind = 'modem') and Started then
    S := 'Ortoo itself was started again; the modem was still running.'
  else if Kind = 'modem' then
    S := 'Ortoo itself could not be started again; the modem was still running. Start Ortoo from the Start menu once the modem is stopped.'
  else if Started then
    S := 'Ortoo itself was started again; what is named above was still running.'
  else
    S := 'Ortoo itself could not be started again; what is named above was still running. Start Ortoo from the Start menu once it is stopped.';
  Result := Refuse(Why + #13#10#13#10 + S);
end;

function InitializeSetup: Boolean;
begin
  InitDirs;
  Result := True;
end;

// orange4 a (2C): Inno 6's check lists (Select Additional Tasks, the finish page) place the box by the
// size of a legacy bitmap, which can be stale (scaling changed without a sign-out) or another monitor's.
// At 250 % the themed box is wider than that and was cut off at the left. A larger Offset by DPI keeps
// it inside: 4 at 100 % (as before), 13 at 150 %, 30 at 250 %. (Inno 7.2 fixes this itself.)
procedure InitializeWizard;
begin
  WizardForm.TasksList.Offset := ScaleX(4) + (ScaleX(13) - 13);
  WizardForm.RunList.Offset := ScaleX(4) + (ScaleX(13) - 13);
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  AppDir, StopPs, InstallPs, Args, Text, S: String;
  Code: Integer;
begin
  Result := '';
  InitDirs;
  AppDir := RemoveBackslash(ExpandConstant('{app}'));
  ExtractTemporaryFile('ortoo-install.ps1');
  ExtractTemporaryFile('ortoo-common.ps1');
  ExtractTemporaryFile('ortoo-json.js');
  ExtractTemporaryFile('node.exe');
  InstallPs := ExpandConstant('{tmp}\ortoo-install.ps1');

  // What an update that broke off left ({app}\.new, .old) cleaned up first: the old files put back.
  if DirExists(AppDir + '\.new') or DirExists(AppDir + '\.old') or FileExists(AppDir + '\.swap-in.txt') or FileExists(AppDir + '\.swap-done') then
  begin
    Code := RunPs(InstallPs, '-Clean -App ' + Q(AppDir), Text);
    if Code <> 0 then
    begin
      Result := Refuse('What an earlier update left could not be cleaned up:' + #13#10#13#10 + Text + #13#10 + 'Nothing was changed.');
      exit;
    end;
  end;
  AppDirValue := AppDir;
  StopPs := AppDir + '\bin\ortoo-stop.ps1';
  IsUpdateInstall := FileExists(StopPs);

  // An update: the installed Stop first (the OLD one: it knows how what it started runs).
  if IsUpdateInstall then
  begin
    Code := RunPs(StopPs, '-Quiet', Text);
    StoppedOrtoo := StopStoppedSomething(Text);
    Restarted := False;   // Back after a refusal, then Install: what THIS Stop stopped is started again (review 3)
    if Code = 1 then
    begin
      if SuppressibleMsgBox(StopHeading(Text) + ':' + #13#10#13#10 + StopText(Text) + #13#10 + 'Continue with the update?',
          mbConfirmation, MB_YESNO, IDYES) <> IDYES then
      begin
        Result := RefuseAfterStop('Update cancelled. Nothing was changed.');
        exit;
      end;
    end
    else if Code <> 0 then
    begin
      S := 'Ortoo could not be stopped:' + #13#10#13#10 + StopText(Text) + #13#10 + 'Stop it with Ctrl+C in its window, then run Setup again. Nothing was changed.';
      if StoppedOrtoo and StopLeftRunning(Text, 'ortoo') then
      begin
        // Ortoo itself still runs (Stop could not even end it): nothing is started again (orange4 Q4).
        Restarted := True;
        Result := Refuse(S + #13#10#13#10 + 'Ortoo itself was still running; Setup started nothing again.');
      end
      else if StoppedOrtoo and StopLeftRunning(Text, 'modem') then
        Result := RefuseAfterStopLeft(S, 'modem')
      else
        Result := RefuseAfterStop(S);
      exit;
    end;
  end;

  // Nothing of Ortoo may run: this data folder's Ortoo, any modem, the stick bundle, a program run from {app}.
  Args := '-Check -Data ' + Q(DataDirValue) + ' -Bundle ' + Q(BundleDirValue);
  // -App whenever {app} exists: a broken install (no bin\) can still have a program running from it.
  if DirExists(AppDir) then Args := Args + ' -App ' + Q(AppDir);
  Code := RunPs(InstallPs, Args, Text);
  if Code <> 0 then
  begin
    Result := RefuseAfterStopLeft('Ortoo is still running:' + #13#10#13#10 + Text + #13#10 +
      'Stop it with Ctrl+C in its window (the USB-stick bundle: in both of its windows), then run Setup again. Nothing was changed.', 'named');
    exit;
  end;

  if IsUpdateInstall then
  begin
    Code := RunPs(InstallPs, '-Backup -App ' + Q(AppDir) + ' -Data ' + Q(DataDirValue) + ' -NewVersion "{#AppVersion}"', Text);
    if Code <> 0 then
    begin
      // The script's own line says it ("The backup failed, so the update did not go on: <why>"): once (orange3 C).
      Result := RefuseAfterStop(TrimRight(Text));
      exit;
    end;
  end
  else if (not FileExists(DataDirValue + '\settings.json')) and FileExists(BundleDirValue + '\Ortoo\settings.json') then
  begin
    // A first install on a station that ran the USB-stick bundle: its data COPIED (the bundle stays as it is).
    Code := RunPs(InstallPs, '-Migrate -Bundle ' + Q(BundleDirValue) + ' -Data ' + Q(DataDirValue) + ' -Node ' + Q(ExpandConstant('{tmp}\node.exe')) + ' -NewVersion "{#AppVersion}"', Text);
    // Any exit but 0 (1 = "nothing to migrate" too): both conditions were checked just above, so a 1 here is a
    // script that failed before its own checks (PowerShell exits 1 on a load or parse error).
    if Code <> 0 then
    begin
      Result := Refuse('Your data could not be copied from the USB-stick bundle, so nothing was installed:' + #13#10#13#10 + Text);
      exit;
    end;
  end;
end;

// The rest of the line of Text that starts with Prefix, or ''.
function LineValue(const Text, Prefix: String): String;
var
  I: Integer;
  T: String;
begin
  Result := '';
  T := #10 + Text;
  I := Pos(#10 + Prefix, T);
  if I = 0 then exit;
  T := Copy(T, I + 1 + Length(Prefix), MaxInt);
  I := Pos(#13, T);
  if I = 0 then I := Pos(#10, T);
  if I > 0 then T := Copy(T, 1, I - 1);
  Result := Trim(T);
end;

// The last line of Text that is not empty.
function LastLine(const Text: String): String;
var
  T: String;
  I: Integer;
begin
  T := TrimRight(Text);
  StringChangeEx(T, #13#10, #10, True);
  I := Length(T);
  while (I > 0) and (T[I] <> #10) do I := I - 1;
  Result := Trim(Copy(T, I + 1, MaxInt));
end;

// After the last file (version.txt) went into {app}\.new: the new files put in place. A failure
// (everything put back by -Swap): Setup's own message (the file -Swap names; not its retry lines),
// then the guard entry after it calls Abort, so Setup stops with Inno's rollback (silent: exit 5)
// and no box of Inno's (orange3 G/E/F).
procedure SwapIn;
var
  Code: Integer;
  Msg, FailedFile, Reason, Where, Last, S: String;
begin
  Code := RunPs(ExpandConstant('{tmp}\ortoo-install.ps1'), '-Swap -App ' + Q(ExpandConstant('{app}')), SwapText);
  SwapFailedValue := Code <> 0;
  if not SwapFailedValue then exit;
  FailedFile := LineValue(SwapText, 'Failed file: ');
  // -Swap's reason by the Windows error code (orange4 c): in-use, access-denied, or "other: <text>".
  Reason := LineValue(SwapText, 'Reason: ');
  Where := FailedFile + ' in ' + RemoveBackslash(ExpandConstant('{app}'));
  Last := 'Run Setup again.';
  if FailedFile = '' then
  begin
    // No file named (-Swap failed before a move, or not on a move): its own line, which says whether
    // the old install is back. Not all put back (exit 3): that line ends "Run Setup again." too, said
    // once at the end (small item 1).
    S := LastLine(SwapText);
    if (Code = 3) and (Copy(S, Length(S) - 16, 17) = ' Run Setup again.') then S := Copy(S, 1, Length(S) - 17);
    Msg := 'Ortoo was not updated. ' + S;
  end
  else if Reason = 'in-use' then
  begin
    Msg := 'Ortoo was not updated: the file ' + Where + ' is open in another program.';
    Last := 'Close what holds it, then run Setup again.';
  end
  else if Reason = 'access-denied' then
  begin
    Msg := 'Ortoo was not updated: the file ' + Where + ' could not be replaced: access was denied (a security program, or the file''s permissions).';
    Last := 'Allow it, then run Setup again.';
  end
  else
  begin
    if Pos('other: ', Reason) = 1 then Reason := Copy(Reason, 8, MaxInt);
    Msg := 'Ortoo was not updated: the file ' + Where + ' could not be replaced (' + Reason + ').';
  end;
  if Code = 3 then
  begin
    Msg := Msg + #13#10#13#10 + 'Not every old file could be put back: the next Setup does that first.';
    if StoppedOrtoo then Msg := Msg + ' Setup stopped Ortoo: start it from the Start menu after that.';
    // Half old, half new: never started, not even when Setup ends (orange3 review 1).
    Restarted := True;
  end
  else
  begin
    // (No file named: -Swap's own line says it when its undo ran; not its outer catch's "failed: ..." line.)
    if (FailedFile <> '') or ((Pos('back as it was', SwapText) = 0) and (Pos('nothing was moved', SwapText) = 0)) then
      Msg := Msg + #13#10#13#10 + 'The update was undone: the installed Ortoo is as it was.';
    S := RestartOld;
    if S <> '' then Msg := Msg + ' ' + S;
  end;
  Msg := Msg + #13#10#13#10 + Last;
  SuppressibleMsgBox(Msg, mbError, MB_OK, IDOK);
end;

function SwapFailed: Boolean;
begin
  Result := SwapFailedValue;
end;

// The guard's DestDir: Abort stops Setup with Inno's rollback and no box (an exception would show
// Inno's Try again / Skip this file / Cancel installation box; Skip went on to a finish page).
function SwapFailedDir(Param: String): String;
begin
  Result := '';
  Log('The swap failed: the copy is undone.');
  Abort;
end;

#ifdef OrtooTest
// Only once the copy runs: Inno calls a [Files] Check at startup too.
function TestFaultWanted: Boolean;
begin
  Result := CopyStarted and (GetEnv('ORTOO_TEST_FAIL_COPY') = '1');
end;

function TestFaultDir(Param: String): String;
begin
  Result := ''; // never used (the exception below stops the copy); set so that ISCC gives no hint
  Log('test fault: the copy stopped');
  RaiseException('test fault: the copy stopped');
end;
#endif

// ssPostInstall: the install finished (orange3 D), and the data folder is marked as Ortoo's, so the
// uninstaller may delete it even before Ortoo ever wrote to it (orange3 K: only stop.log then).
// A failed swap there (no longer reachable: the guard aborts) is said plainly.
procedure CurStepChanged(CurStep: TSetupStep);
begin
  if CurStep = ssInstall then CopyStarted := True;
  if (CurStep = ssPostInstall) and not SwapFailedValue then
  begin
    InstallDone := True;
    if not SaveStringToFile(DataDirValue + '\ortoo-data.txt', 'This folder holds Ortoo''s data: settings, station setup, Deliveries, relay queue, backups and logs.' + #13#10 +
        'Ortoo''s uninstaller deletes it only if you say so.' + #13#10, False) then
      Log('The data folder''s mark could not be written: ' + DataDirValue + '\ortoo-data.txt');
  end;
  if (CurStep = ssPostInstall) and SwapFailedValue then
    SuppressibleMsgBox('Setup did not finish: the new files were not put in place, and the installed Ortoo is as it was.' + #13#10#13#10 +
      'Run Setup again.', mbError, MB_OK, IDOK);
end;

// Setup ends: an update that stopped Ortoo and did not finish (Cancel or a failure during the copy;
// a refusal and a failed swap have done it already; a swap not all put back: never) starts the old
// one again (orange3 D).
procedure DeinitializeSetup;
begin
  if StoppedOrtoo and not InstallDone then RestartOld;
end;

procedure RegisterPreviousData(PreviousDataKey: Integer);
begin
  SetPreviousData(PreviousDataKey, 'DataDir', DataDirValue);
end;

// ---- the uninstaller ----

function InitializeUninstall: Boolean;
var
  S, StopPs, Text: String;
  Code: Integer;
begin
  Result := True;
  // Inno asks its own question only after this: ask first, so nothing is stopped for an uninstall the
  // user then cancels.
  if not UninstallSilent then
    if MsgBox('Uninstall {#MyAppName}?' + #13#10#13#10 + 'Ortoo and its modem are stopped first if they run, each with Ctrl+C (as Stop Ortoo does).',
        mbConfirmation, MB_YESNO) <> IDYES then
    begin
      Result := False;
      exit;
    end;
  if not RegQueryStringValue(HKCU, UninstKey, 'Inno Setup CodeFile: DataDir', S) or (S = '') then
#ifdef OrtooTest
    S := ExpandConstant('{localappdata}\Ortoo Test');
#else
    S := ExpandConstant('{localappdata}\Ortoo');
#endif
  SetDataDir(S);
  Log('Data folder: ' + DataDirValue);
  StopPs := ExpandConstant('{app}\bin\ortoo-stop.ps1');
  if FileExists(StopPs) then
  begin
    Code := RunPs(StopPs, '-Quiet', Text);
    if Code = 1 then
    begin
      // Something was ended by force (for the modem: PTT may still be keyed), or run.json could not be
      // read and a modem may still run (StopHeading): say so, then go on.
      Log(StopHeading(Text) + '; the uninstall goes on.');
      SuppressibleMsgBox(StopHeading(Text) + ':' + #13#10#13#10 + StopText(Text) + #13#10 + 'The uninstall goes on.', mbError, MB_OK, IDOK);
    end
    else if Code <> 0 then
    begin
      Log('Uninstall cancelled: Ortoo could not be stopped.');
      SuppressibleMsgBox('Ortoo could not be stopped, so it was not uninstalled:' + #13#10#13#10 + StopText(Text) + #13#10 +
        'Stop it with Ctrl+C in its window, then uninstall again.', mbError, MB_OK, IDOK);
      Result := False;
    end;
  end;
end;

// The data folder may be deleted only if it is one: Ortoo's files in it (Setup's mark ortoo-data.txt, or
// what Ortoo writes), not a drive root or a profile folder.
function DataDirDeletable(const Dir: String): Boolean;
var
  D: String;
begin
  D := Lowercase(RemoveBackslash(Dir));
  Result := (Length(D) > 3) and (Pos('\', Copy(D, 4, Length(D))) > 0) and
    (D <> Lowercase(RemoveBackslash(ExpandConstant('{localappdata}')))) and
    (D <> Lowercase(RemoveBackslash(ExpandConstant('{userappdata}')))) and
    (D <> Lowercase(RemoveBackslash(ExpandConstant('{%USERPROFILE}')))) and
    (D <> Lowercase(RemoveBackslash(ExpandConstant('{userdocs}')))) and
    (FileExists(Dir + '\ortoo-data.txt') or FileExists(Dir + '\settings.json') or FileExists(Dir + '\station.json') or DirExists(Dir + '\backups'));
end;

// Whether a folder has nothing in it.
function DirIsEmpty(const Dir: String): Boolean;
var
  F: TFindRec;
begin
  Result := True;
  if FindFirst(Dir + '\*', F) then
  begin
    try
      repeat
        if (F.Name <> '.') and (F.Name <> '..') then
        begin
          Result := False;
          exit;
        end;
      until not FindNext(F);
    finally
      FindClose(F);
    end;
  end;
end;

// orange3 I: {app} left EMPTY after the uninstall: a program still has it as its current folder (a
// window open in it). Retried for 2 s; then the folder is named. A {app} with files of the user's in it
// (Setup /DIR= into a folder of theirs) is kept on purpose and not mentioned.
procedure AppDirLeft;
var
  AppDir: String;
  I: Integer;
begin
  AppDir := RemoveBackslash(ExpandConstant('{app}'));
  if not DirExists(AppDir) or not DirIsEmpty(AppDir) then exit;
  for I := 1 to 8 do
  begin
    if RemoveDir(AppDir) then exit;
    Sleep(250);
  end;
  Log(AppDir + ' could not be removed: a program still uses it (a window open in it, for example). Delete the empty folder later.');
  SuppressibleMsgBox(AppDir + ' could not be removed: a program still uses it (a window open in it, for example).' + #13#10#13#10 +
    'Ortoo is uninstalled. Delete that empty folder later.', mbInformation, MB_OK, IDOK);
end;

// Winlink (Pat)'s profile (its mail, settings and password) is <data folder>-Pat (server.js PAT_HOME),
// outside the data folder: never deleted here; the question says it is kept, and where.
procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
var
  PatNote: String;
begin
  if CurUninstallStep = usPostUninstall then AppDirLeft;
  if (CurUninstallStep = usPostUninstall) and (not UninstallSilent) and DirExists(DataDirValue) then
  begin
    PatNote := '';
    if DirExists(DataDirValue + '-Pat') then
      PatNote := #13#10#13#10 + 'Winlink (Pat) mail, settings and password are kept either way, in ' + DataDirValue + '-Pat.';
    if MsgBox('Also delete your Ortoo settings, station setup, Deliveries, relay queue, backups and debug logs?' + #13#10#13#10 +
        DataDirValue + #13#10#13#10 + 'Received files and chat logs are kept either way.' + PatNote, mbConfirmation, MB_YESNO or MB_DEFBUTTON2) = IDYES then
    begin
      if DataDirDeletable(DataDirValue) then
      begin
        Log('Deleting the data folder ' + DataDirValue);
        DelTree(DataDirValue, True, True, True);
      end
      else
      begin
        Log('Not deleted (it does not look like an Ortoo data folder): ' + DataDirValue);
        MsgBox('Not deleted: ' + DataDirValue + ' does not look like an Ortoo data folder. Delete it by hand if you are sure.', mbInformation, MB_OK);
      end;
    end;
  end;
end;
