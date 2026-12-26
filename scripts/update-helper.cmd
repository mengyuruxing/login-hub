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
  echo Fetching latest update script from GitHub Release...
  powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "[Net.ServicePointManager]::SecurityProtocol=[Net.SecurityProtocolType]::Tls12; $r=Invoke-RestMethod -Uri 'https://api.github.com/repos/mengyuruxing/login-hub/releases/latest' -Headers @{'User-Agent'='login-hub-updater'} -TimeoutSec 30; $a=@($r.assets | Where-Object { $_.name -eq 'Update-LoginHub.ps1' }) | Select-Object -First 1; if (-not $a) { Write-Error 'Update-LoginHub.ps1 not found in latest Release'; exit 1 }; Invoke-WebRequest -Uri $a.browser_download_url -OutFile '%WORK%\Update-LoginHub.ps1' -UseBasicParsing -TimeoutSec 60"
  if errorlevel 1 (
    echo.
    echo Failed to download update script. Please check your network connection to GitHub.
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
