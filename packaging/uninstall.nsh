!macro customUnInstall
  # Preserve data on upgrades, unattended uninstall, and all-users installs.
  # The latter may run under another user's credentials.
  ${ifNot} ${isUpdated}
    ${ifNot} ${Silent}
      ${if} $installMode != "all"
        ClearErrors
        ExecWait '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" --pluma-uninstall-cleanup' $0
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
!macroend
