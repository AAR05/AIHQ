; NSIS additions.
;
; Updates install over the running app, so make sure the folder it uses is
; created fresh and the per-user data (in %APPDATA%) is left alone.

!macro customInstall
  ; Nothing to do: the data folder lives in %APPDATA%\AI Command Centre\data
  ; and is never touched by the installer or an update.
!macroend

!macro customUnInstall
  ; Keep sessions and keys on uninstall so a reinstall picks up where you left off.
!macroend
