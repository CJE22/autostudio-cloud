@echo off
setlocal EnableDelayedExpansion
cd /d "%~dp0.."
rem Safe update: the running app keeps running until the new version is ready. A failed update changes nothing.
rem 1) Use the build made and tested in the cloud for this exact version (no build on this PC, little memory).
rem 2) Only if none exists, build here into a separate folder, with low-memory settings.
rem 3) Swap folders, start, and go back to the previous version if the new one does not answer.
for /f %%c in ('git rev-parse HEAD') do set "HEAD=%%c"
if exist ".next-new" rmdir /s /q ".next-new"
mkdir ".next-new"
set "PREBUILT="
git fetch -q origin prebuilt 2>nul && for /f %%c in ('git cat-file blob origin/prebuilt:BUILD_COMMIT 2^>nul') do if /i "%%c"=="!HEAD!" set "PREBUILT=1"
rem dependencies: reinstall only when package-lock.json changed (the app must be stopped for that)
for /f "delims=" %%h in ('certutil -hashfile package-lock.json SHA256 ^| findstr /v ":"') do if not defined NEWDEPS set "NEWDEPS=%%h"
set "OLDDEPS="
if exist ".deps-hash" set /p OLDDEPS=<".deps-hash"
if not exist "node_modules\next\package.json" set "OLDDEPS="
if /i not "!NEWDEPS!"=="!OLDDEPS!" (
  echo New or changed components: stopping the app to install them...
  call "%~dp0..\Stop AutoStudio Cloud.cmd" quiet
  call npm ci --no-audit --no-fund || (echo Installation failed. The previous build is kept. & pause & exit /b 1)
  > ".deps-hash" echo !NEWDEPS!
)
if defined PREBUILT (
  echo Using the tested build for version !HEAD:~0,7!...
  git cat-file blob origin/prebuilt:next-build.tgz > "%TEMP%\autostudio-next.tgz" || set "PREBUILT="
)
if defined PREBUILT (
  tar -xzf "%TEMP%\autostudio-next.tgz" -C ".next-new" --strip-components=1 || set "PREBUILT="
  del "%TEMP%\autostudio-next.tgz" >nul 2>&1
)
if not exist ".next-new\BUILD_ID" (
  echo No tested build for this version: building here with low-memory settings ^(the app keeps running^)...
  set "AUTOSTUDIO_DIST_DIR=.next-new"
  set "NEXT_TELEMETRY_DISABLED=1"
  set "NODE_OPTIONS=--max-old-space-size=1536"
  call npx next build --webpack || (echo Build failed. The app keeps running the previous version. & rmdir /s /q ".next-new" 2>nul & pause & exit /b 1)
  set "AUTOSTUDIO_DIST_DIR="
)
if not exist ".next-new\BUILD_ID" (echo The new version is incomplete. The app keeps running the previous version. & pause & exit /b 1)
if not exist ".env.local" copy ".env.example" ".env.local" >nul
echo Switching to the new version...
call "%~dp0..\Stop AutoStudio Cloud.cmd" quiet
if exist ".next-old" rmdir /s /q ".next-old"
if exist ".next" move ".next" ".next-old" >nul
move ".next-new" ".next" >nul
call "%~dp0..\Start AutoStudio Cloud.cmd" && (echo Updated to version !HEAD:~0,7!. & exit /b 0)
echo The new version did not start. Going back to the previous version...
call "%~dp0..\Stop AutoStudio Cloud.cmd" quiet
if exist ".next-old" (rmdir /s /q ".next" & move ".next-old" ".next" >nul & call "%~dp0..\Start AutoStudio Cloud.cmd")
pause
exit /b 1
