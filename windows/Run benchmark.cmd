@echo off
title AutoStudio benchmark (read-only)
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0benchmark.ps1" -Label run
exit /b %errorlevel%
