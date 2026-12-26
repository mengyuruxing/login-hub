@echo off
setlocal
rem Login Hub one-click update launcher (pure ASCII so any Windows codepage runs it).
set "WORK=%TEMP%\login-hub-update-launcher-%RANDOM%"
mkdir "%WORK%" >nul 2>&1

if exist "%~dp0Update-LoginHub.ps1" (
  copy /y "%~dp0Update-LoginHub.ps1" "%WORK%\Update-LoginHub.ps1" >nul
) else if exist "%~dp0update-helper.ps1" (
  copy /y "%~dp0update-helper.ps1" "%WORK%\Update-LoginHub.ps1" >nul
) else (
  echo Fetching latest update script from GitHub or mirrors...
  powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "[Net.ServicePointManager]::SecurityProtocol=[Net.SecurityProtocolType]::Tls12; $urls=@('https://gh-proxy.com/https://github.com/mengyuruxing/login-hub/releases/latest/download/Update-LoginHub.ps1','https://ghproxy.net/https://github.com/mengyuruxing/login-hub/releases/latest/download/Update-LoginHub.ps1','https://github.com/mengyuruxing/login-hub/releases/latest/download/Update-LoginHub.ps1'); foreach($u in $urls){ try { Invoke-WebRequest -Uri $u -OutFile '%WORK%\Update-LoginHub.ps1' -UseBasicParsing -TimeoutSec 45 -Headers @{'User-Agent'='login-hub-updater'}; if ((Get-Item '%WORK%\Update-LoginHub.ps1').Length -gt 1000) { break } } catch {} }; if (-not (Test-Path '%WORK%\Update-LoginHub.ps1') -or (Get-Item '%WORK%\Update-LoginHub.ps1').Length -lt 1000) { exit 1 }"
  if errorlevel 1 (
    echo.
    echo Failed to download update script from GitHub and mirrors. Please check your network connection.
    pause
    exit /b 1
  )
)

powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%WORK%\Update-LoginHub.ps1" %*
set "RC=%ERRORLEVEL%"
echo.
if "%RC%"=="0" (
  echo Update finished successfully. You can close this window.
) else (
  echo Update did not complete (exit code %RC%). Please copy the message above to report it.
)
pause
endlocal
