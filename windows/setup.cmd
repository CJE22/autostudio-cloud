@echo off
setlocal
cd /d "%~dp0.."
node -e "const [a,b]=process.versions.node.split('.').map(Number);process.exit(a>20||(a===20&&b>=9)?0:1)" || (
  echo Node.js 20.9 or newer is required. Install the "LTS" version from https://nodejs.org and try again.
  pause
  exit /b 1
)
echo Installing AutoStudio Cloud (first time or after an update: a few minutes)...
call npm ci --no-audit --no-fund || (echo Installation failed. & pause & exit /b 1)
call npm run build || (echo Build failed. & pause & exit /b 1)
if not exist ".env.local" copy ".env.example" ".env.local" >nul
set "DESK=%USERPROFILE%\Desktop"
if not exist "%DESK%" set "DESK=%USERPROFILE%\OneDrive\Desktop"
if exist "%DESK%" (
  > "%DESK%\AutoStudio Cloud.cmd" echo @call "%CD%\Start AutoStudio Cloud.cmd"
  echo A Desktop shortcut "AutoStudio Cloud" was created.
)
exit /b 0
