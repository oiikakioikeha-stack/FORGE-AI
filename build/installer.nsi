; Instalador do Forge AI (NSIS). Compilado com: makensis -DVERSION=x.y.z -DAPPDIR=... -DOUTFILE=... -DICON=... -DSIZE_KB=... installer.nsi
Unicode true
!ifndef VERSION
  !error "Defina -DVERSION"
!endif

!define APP_NAME "Forge AI"
!define APP_EXE "Forge AI.exe"
!define UNINST_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\ForgeAI"
!define APP_KEY "Software\ForgeAI"

Name "${APP_NAME}"
OutFile "${OUTFILE}"
InstallDir "$LOCALAPPDATA\Programs\Forge AI"
InstallDirRegKey HKCU "${APP_KEY}" "InstallDir"
RequestExecutionLevel user
SetCompressor /SOLID lzma
SetCompressorDictSize 128
BrandingText "Forge AI ${VERSION}"
ShowInstDetails nevershow
ShowUninstDetails nevershow

!include MUI2.nsh
!define MUI_ICON "${ICON}"
!define MUI_UNICON "${ICON}"
!define MUI_ABORTWARNING
!define MUI_FINISHPAGE_RUN "$INSTDIR\${APP_EXE}"
!define MUI_FINISHPAGE_RUN_TEXT "Abrir o Forge AI agora"
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "PortugueseBR"

VIProductVersion "${VERSION}.0"
VIAddVersionKey /LANG=1046 "ProductName" "${APP_NAME}"
VIAddVersionKey /LANG=1046 "FileDescription" "Instalador do ${APP_NAME}"
VIAddVersionKey /LANG=1046 "FileVersion" "${VERSION}"
VIAddVersionKey /LANG=1046 "ProductVersion" "${VERSION}"
VIAddVersionKey /LANG=1046 "LegalCopyright" "Forge AI"

Section "Forge AI" SecMain
  ; A pasta de instalação sempre termina em "Forge AI": a desinstalação só apaga uma pasta que é só do aplicativo.
  StrCpy $0 $INSTDIR 8 -8
  StrCmp $0 "Forge AI" +2
    StrCpy $INSTDIR "$INSTDIR\Forge AI"

  SetOutPath "$INSTDIR"

  ; Atualização por cima: o aplicativo precisa estar fechado.
  retry_close:
  ClearErrors
  IfFileExists "$INSTDIR\${APP_EXE}" 0 not_installed
    Delete "$INSTDIR\${APP_EXE}"
    IfErrors 0 not_installed
      MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "O Forge AI está aberto. Feche-o e clique em Repetir." /SD IDCANCEL IDRETRY retry_close
      Abort
  not_installed:

  ; Remove arquivos da versão anterior (dados do usuário ficam em %APPDATA%, não aqui).
  RMDir /r "$INSTDIR\resources"
  RMDir /r "$INSTDIR\locales"

  File /r "${APPDIR}/*.*"

  WriteUninstaller "$INSTDIR\Desinstalar.exe"
  CreateShortCut "$SMPROGRAMS\Forge AI.lnk" "$INSTDIR\${APP_EXE}" "" "$INSTDIR\${APP_EXE}" 0
  CreateShortCut "$DESKTOP\Forge AI.lnk" "$INSTDIR\${APP_EXE}" "" "$INSTDIR\${APP_EXE}" 0

  WriteRegStr HKCU "${APP_KEY}" "InstallDir" "$INSTDIR"
  WriteRegStr HKCU "${UNINST_KEY}" "DisplayName" "${APP_NAME}"
  WriteRegStr HKCU "${UNINST_KEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${UNINST_KEY}" "Publisher" "Forge AI"
  WriteRegStr HKCU "${UNINST_KEY}" "DisplayIcon" "$INSTDIR\${APP_EXE}"
  WriteRegStr HKCU "${UNINST_KEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${UNINST_KEY}" "UninstallString" '"$INSTDIR\Desinstalar.exe"'
  WriteRegStr HKCU "${UNINST_KEY}" "QuietUninstallString" '"$INSTDIR\Desinstalar.exe" /S'
  WriteRegDWORD HKCU "${UNINST_KEY}" "EstimatedSize" ${SIZE_KB}
  WriteRegDWORD HKCU "${UNINST_KEY}" "NoModify" 1
  WriteRegDWORD HKCU "${UNINST_KEY}" "NoRepair" 1
SectionEnd

Section "Uninstall"
  ClearErrors
  Delete "$INSTDIR\${APP_EXE}"
  IfErrors 0 +3
    MessageBox MB_OK|MB_ICONEXCLAMATION "O Forge AI está aberto. Feche-o e execute a desinstalação novamente." /SD IDOK
    Abort

  Delete "$SMPROGRAMS\Forge AI.lnk"
  Delete "$DESKTOP\Forge AI.lnk"
  DeleteRegKey HKCU "${UNINST_KEY}"
  DeleteRegKey HKCU "${APP_KEY}"

  ; Dados do usuário (conversas, configurações, chaves criptografadas) só são apagados se você pedir.
  ; Em desinstalação silenciosa (/S) a resposta padrão é NÃO apagar.
  MessageBox MB_YESNO|MB_ICONQUESTION|MB_DEFBUTTON2 "Apagar também suas conversas e configurações do Forge AI?" /SD IDNO IDNO keep_data
    RMDir /r "$APPDATA\Forge AI"
  keep_data:

  ; A IA baixada (motor + modelos) ocupa vários GB e fica em %LOCALAPPDATA%\Forge AI\engine.
  ; Arquivos .gguf que você escolheu por conta própria nunca ficam ali dentro e não são tocados.
  IfFileExists "$LOCALAPPDATA\Forge AI\engine\*.*" 0 keep_ai
    MessageBox MB_YESNO|MB_ICONQUESTION|MB_DEFBUTTON2 "Apagar também a IA baixada (motor e modelos, vários GB)?$\r$\n$\r$\nSe você reinstalar o Forge AI depois, ela precisará ser baixada de novo." /SD IDNO IDNO keep_ai
      RMDir /r "$LOCALAPPDATA\Forge AI\engine"
      RMDir "$LOCALAPPDATA\Forge AI"
  keep_ai:

  ; $INSTDIR sempre termina em "Forge AI" (garantido na instalação).
  RMDir /r "$INSTDIR"
SectionEnd
