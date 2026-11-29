; SPDX-License-Identifier: GPL-3.0-or-later
; NSIS installer hooks (bundle.windows.nsis.installerHooks in tauri.conf.json).

; Removes what Settings -> Terminal -> Default terminal registered (all per user, HKCU), so
; Explorer and ssh:// links do not point at the removed app. Updates run the uninstaller with
; /UPDATE and keep the registration. Mirrors src/launch/integration/windows.rs.
!macro NSIS_HOOK_POSTUNINSTALL
  ${If} $UpdateMode <> 1
    DeleteRegKey HKCU "Software\Classes\Directory\shell\Termwire"
    DeleteRegKey HKCU "Software\Classes\Directory\Background\shell\Termwire"
    DeleteRegKey HKCU "Software\Classes\Drive\shell\Termwire"
    DeleteRegKey HKCU "Software\Classes\Termwire.ssh"
    DeleteRegKey HKCU "Software\Termwire\Capabilities"
    DeleteRegKey /ifempty HKCU "Software\Termwire"
    DeleteRegValue HKCU "Software\RegisteredApplications" "Termwire"
    DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\App Paths\termwire.exe"
    ; The ssh scheme itself only if it still opens this installation.
    ReadRegStr $0 HKCU "Software\Classes\ssh\shell\open\command" ""
    ${If} $0 == '"$INSTDIR\termwire.exe" --ssh-url "%1"'
    ${OrIf} $0 == '"$INSTDIR\termwire.exe" "%1"'
      DeleteRegKey HKCU "Software\Classes\ssh"
    ${EndIf}
  ${EndIf}
!macroend
