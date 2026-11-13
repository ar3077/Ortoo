; Ortoo: custom NSIS include for electron-builder (package.json → build.nsis.include).
;
; Shortcuts are named "<productName> <version>" (e.g. "Ortoo 0.1.0"). electron-builder's own upgrade only
; renames the one shortcut whose name it recorded at the last install, so any
; other Ortoo*.lnk (an older versioned one, or one the user renamed) would be
; left behind, and if the recorded one is missing no new shortcut is made.
; After electron-builder has done its part, this removes every other
; Ortoo*.lnk (${PRODUCT_NAME}*.lnk) from the desktop and the Start Menu and makes sure the
; current-version shortcut exists.

!macro appTidyShortcuts DIR
  Push $R8
  Push $R9
  ClearErrors
  FindFirst $R8 $R9 "${DIR}\${PRODUCT_NAME}*.lnk"
  ${DoUntil} ${Errors}
    ${If} $R9 != "${SHORTCUT_NAME}.lnk"
      WinShell::UninstShortcut "${DIR}\$R9"
      Delete "${DIR}\$R9"
    ${EndIf}
    ClearErrors
    FindNext $R8 $R9
  ${Loop}
  FindClose $R8
  ClearErrors
  Pop $R9
  Pop $R8
!macroend

!macro customInstall
  !insertmacro appTidyShortcuts "$DESKTOP"
  !insertmacro appTidyShortcuts "$SMPROGRAMS"

  ${ifNot} ${isNoDesktopShortcut}
  ${AndIfNot} ${FileExists} "$DESKTOP\${SHORTCUT_NAME}.lnk"
    CreateShortCut "$DESKTOP\${SHORTCUT_NAME}.lnk" "$appExe" "" "$appExe" 0 "" "" "${APP_DESCRIPTION}"
    ClearErrors
    WinShell::SetLnkAUMI "$DESKTOP\${SHORTCUT_NAME}.lnk" "${APP_ID}"
  ${EndIf}

  ${IfNot} ${FileExists} "$SMPROGRAMS\${SHORTCUT_NAME}.lnk"
    CreateShortCut "$SMPROGRAMS\${SHORTCUT_NAME}.lnk" "$appExe" "" "$appExe" 0 "" "" "${APP_DESCRIPTION}"
    ClearErrors
    WinShell::SetLnkAUMI "$SMPROGRAMS\${SHORTCUT_NAME}.lnk" "${APP_ID}"
  ${EndIf}

  System::Call 'Shell32::SHChangeNotify(i 0x8000000, i 0, i 0, i 0)'
!macroend
