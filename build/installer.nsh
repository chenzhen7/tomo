# 覆盖 electron-builder NSIS 模板的 customCheckAppRunning（electron-userland/electron-builder#10454）：
# 模板用 PowerShell 统计匹配进程数，Windows PowerShell 5.1 下只匹配到一个进程时
# (...).Count 为 $null，被误判为「应用未运行」；残留的 tomo.exe 锁着安装目录，
# 旧卸载器重命名文件失败后 Abort（退出码 2），安装器报
# "Failed to uninstall old application files. Please try running the installer again.: 2"。
# 这里改用 tasklist + findstr 按映像名检测，与 PowerShell 策略、进程数量无关。

!macro tomoFindRunning _RESULT
  !ifdef INSTALL_MODE_PER_ALL_USERS
    nsExec::Exec `"$SYSDIR\cmd.exe" /C tasklist /FI "IMAGENAME eq ${APP_EXECUTABLE_FILENAME}" /FO CSV /NH | "$SYSDIR\findstr.exe" /B /I /C:"\"${APP_EXECUTABLE_FILENAME}\""`
  !else
    nsExec::Exec `"$SYSDIR\cmd.exe" /C tasklist /FI "USERNAME eq %USERNAME%" /FI "IMAGENAME eq ${APP_EXECUTABLE_FILENAME}" /FO CSV /NH | "$SYSDIR\findstr.exe" /B /I /C:"\"${APP_EXECUTABLE_FILENAME}\""`
  !endif
  Pop ${_RESULT}
!macroend

!macro tomoStopRunning _FORCE
  Push $0
  StrCpy $R2 ""
  ${if} ${_FORCE} == 1
    StrCpy $R2 "/F"
  ${endif}
  !ifdef INSTALL_MODE_PER_ALL_USERS
    nsExec::Exec `taskkill /IM "${APP_EXECUTABLE_FILENAME}" $R2`
  !else
    nsExec::Exec `"$SYSDIR\cmd.exe" /C taskkill $R2 /IM "${APP_EXECUTABLE_FILENAME}" /FI "USERNAME eq %USERNAME%"`
  !endif
  Pop $0
  Pop $0
!macroend

!macro customCheckAppRunning
  Push $R0
  Push $R1
  Push $R2

  ${if} ${isUpdated}
    # 应用内触发的更新：安装器由 tomo 拉起，先等应用自然退出
    Sleep 1000
  ${endif}

  !insertmacro tomoFindRunning $R0
  ${if} $R0 != 0
    Goto tomoCheckAppRunningDone
  ${endif}

  ${ifNot} ${isUpdated}
    MessageBox MB_OKCANCEL|MB_ICONEXCLAMATION "$(appRunning)" /SD IDOK IDOK tomoCheckAppRunningStop
    Quit
    tomoCheckAppRunningStop:
  ${endif}

  DetailPrint "$(appClosing)"
  !insertmacro tomoStopRunning 0
  Sleep 500
  !insertmacro tomoFindRunning $R0
  ${if} $R0 != 0
    Goto tomoCheckAppRunningDone
  ${endif}

  StrCpy $R1 0
  tomoCheckAppRunningLoop:
    IntOp $R1 $R1 + 1
    !insertmacro tomoStopRunning 1
    Sleep 1000
    !insertmacro tomoFindRunning $R0
    ${if} $R0 != 0
      Goto tomoCheckAppRunningDone
    ${endif}
    ${if} $R1 >= 5
      MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "$(appCannotBeClosed)" /SD IDCANCEL IDRETRY tomoCheckAppRunningRetry
      Quit
      tomoCheckAppRunningRetry:
      StrCpy $R1 0
    ${endif}
    Goto tomoCheckAppRunningLoop

  tomoCheckAppRunningDone:
  Pop $R2
  Pop $R1
  Pop $R0
!macroend
