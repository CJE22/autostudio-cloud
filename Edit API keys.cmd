@echo off
setlocal
cd /d "%~dp0"
if not exist ".env.local" copy ".env.example" ".env.local" >nul
echo Opening your private settings file. Paste each key after the = sign, save, and close Notepad.
echo This file stays on this computer. It is never uploaded to GitHub.
start /wait notepad ".env.local"
echo Restarting AutoStudio Cloud so the new keys are used...
call "%~dp0Stop AutoStudio Cloud.cmd" quiet
call "%~dp0Start AutoStudio Cloud.cmd"
