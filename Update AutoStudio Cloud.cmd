@echo off
setlocal
cd /d "%~dp0"
title Update AutoStudio Cloud
where git >nul 2>nul || (echo Git is not installed, so updates cannot be downloaded. & pause & exit /b 1)
echo Downloading the latest tested version...
git pull --ff-only || (echo The update could not be downloaded. Nothing was changed. & pause & exit /b 1)
call "%~dp0Stop AutoStudio Cloud.cmd" quiet
call "%~dp0windows\setup.cmd" || exit /b 1
echo Updated. Starting AutoStudio Cloud...
call "%~dp0Start AutoStudio Cloud.cmd"
