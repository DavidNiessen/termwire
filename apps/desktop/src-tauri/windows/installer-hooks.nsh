; SPDX-License-Identifier: GPL-3.0-or-later
; NSIS installer hooks (bundle.windows.nsis.installerHooks in tauri.conf.json).

; Removes what Settings -> Terminal -> Default terminal registered (all per user, HKCU), so
; Explorer and ssh:// links do not point at the removed app. Updates run the uninstaller with
; /UPDATE and keep the registration. Mirrors src/launch/integration/windows.rs.
!macro NSIS_HOOK_POSTUNINSTALL
  ${If} $UpdateMode <> 1
    DeleteRegKey HKCU "Software\Classes\Directory\shell\Vaultport"
    DeleteRegKey HKCU "Software\Classes\Directory\Background\shell\Vaultport"
    DeleteRegKey HKCU "Software\Classes\Drive\shell\Vaultport"
    DeleteRegKey HKCU "Software\Classes\Vaultport.ssh"
    DeleteRegKey HKCU "Software\Vaultport\Capabilities"
    DeleteRegKey /ifempty HKCU "Software\Vaultport"
    DeleteRegValue HKCU "Software\RegisteredApplications" "Vaultport"
    DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\App Paths\vaultport.exe"
    ; The ssh scheme itself only if it still opens this installation.
    ReadRegStr $0 HKCU "Software\Classes\ssh\shell\open\command" ""
    ${If} $0 == '"$INSTDIR\vaultport.exe" "%1"'
      DeleteRegKey HKCU "Software\Classes\ssh"
    ${EndIf}
  ${EndIf}
!macroend
