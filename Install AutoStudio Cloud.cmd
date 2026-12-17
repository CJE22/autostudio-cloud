@echo off
setlocal
title Install AutoStudio Cloud
set "TARGET=%USERPROFILE%\Documents\AutoStudioCloud"
if exist "%TARGET%\package.json" (
  call "%TARGET%\Start AutoStudio Cloud.cmd"
  exit /b
)
where git >nul 2>nul || (echo Git is needed to download AutoStudio Cloud. & pause & exit /b 1)
where node >nul 2>nul || (echo Node.js is needed. Install the "LTS" version from https://nodejs.org and run this again. & pause & exit /b 1)
echo Downloading AutoStudio Cloud from your private GitHub repository.
echo If GitHub asks you to sign in, sign in with your own account in the window that opens.
git clone https://github.com/CJE22/autostudio-cloud "%TARGET%" || (echo Download failed. Nothing was installed. & pause & exit /b 1)
call "%TARGET%\Start AutoStudio Cloud.cmd"
