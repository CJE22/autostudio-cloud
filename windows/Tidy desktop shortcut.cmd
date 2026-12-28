@echo off
title Tidy AutoStudio desktop shortcut
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0desktop-shortcut.ps1"
exit /b %errorlevel%
