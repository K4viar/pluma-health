!include FileFunc.nsh

# Electron Builder saves a full copy for differential auto-updates, which Pluma
# does not use. Remove only that file, and only remove its directory if empty.
!macro plumaRemoveInstallerCache cacheFile
  Push $0
  Push $1
  Push $2
  StrCpy $0 "${cacheFile}"
  ${GetParent} "$0" $2
  System::Call 'kernel32::GetFileAttributesW(w r2) i .r1'
  ${if} $1 != -1
    IntOp $1 $1 & 0x400 ; FILE_ATTRIBUTE_REPARSE_POINT
    ${if} $1 == 0
      Delete "$0"
      RMDir "$2"
    ${endif}
  ${endif}
  Pop $2
  Pop $1
  Pop $0
  ClearErrors
!macroend

!macro customInstall
  !ifdef UNINSTALL_REGISTRY_KEY
    WriteRegStr SHCTX "${UNINSTALL_REGISTRY_KEY}" "InstallLocation" "$INSTDIR"
  !endif
  !ifdef APP_INSTALLER_STORE_FILE
    # Match Electron Builder's shell context when it creates the cache.
    ${if} $installMode == "all"
      SetShellVarContext current
    ${endif}
    !insertmacro plumaRemoveInstallerCache "$LOCALAPPDATA\${APP_INSTALLER_STORE_FILE}"
    ${if} $installMode == "all"
      SetShellVarContext all
    ${endif}
  !endif
!macroend

!macro customUnInstall
  # Preserve data on upgrades, unattended uninstall, and all-users installs.
  # The latter may run under another user's credentials.
  ${ifNot} ${isUpdated}
    ${ifNot} ${Silent}
      ${if} $installMode != "all"
        InitPluginsDir
        ClearErrors
        ExecWait '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" --pluma-uninstall-cleanup --pluma-cleanup-parent="$PLUGINSDIR"' $0
        ${if} ${Errors}
          MessageBox MB_OK|MB_ICONSTOP "Não foi possível abrir as opções de limpeza. Seus dados foram preservados."
          Abort
        ${endif}
        ${if} $0 != 0
          Abort
        ${endif}
      ${endif}
    ${endif}
  ${endif}
  # Also clean old installer copies on ordinary per-user uninstall, even when
  # the user chooses to retain clinical data or runs the uninstaller silently.
  !ifdef APP_INSTALLER_STORE_FILE
    ${ifNot} ${isUpdated}
      ${if} $installMode != "all"
        !insertmacro plumaRemoveInstallerCache "$LOCALAPPDATA\${APP_INSTALLER_STORE_FILE}"
      ${endif}
    ${endif}
  !endif
!macroend
