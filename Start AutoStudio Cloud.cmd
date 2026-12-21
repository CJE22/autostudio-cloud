@echo off
setlocal
cd /d "%~dp0"
title AutoStudio Cloud
where node >nul 2>nul || (
  echo Node.js is not installed. Install the "LTS" version from https://nodejs.org and then double-click this file again.
  pause
  exit /b 1
)
rem Already running? Just open it.
curl -sf -o nul -m 2 http://127.0.0.1:3000/api/health && (start "" http://127.0.0.1:3000 & exit /b 0)
rem First run (or after an update): install and build.
if not exist "node_modules\next\package.json" call "%~dp0windows\setup.cmd" || exit /b 1
if not exist ".next\BUILD_ID" call "%~dp0windows\setup.cmd" || exit /b 1
echo Starting AutoStudio Cloud...
start "AutoStudio Cloud - server (minimize; closing this window stops the app)" /min cmd /c "npm start"
for /l %%i in (1,1,90) do (
  curl -sf -o nul -m 2 http://127.0.0.1:3000/api/health && goto open
  timeout /t 1 /nobreak >nul
)
echo AutoStudio Cloud did not start within 90 seconds. Look at the minimized server window for the reason.
pause
exit /b 1
:open
start "" http://127.0.0.1:3000
exit /b 0
