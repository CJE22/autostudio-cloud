@echo off
setlocal
rem Ask the app to close its database and stop; force it only if it does not stop by itself.
curl -s -o nul -m 5 -X POST -H "x-autostudio: stop" http://127.0.0.1:3000/api/system/shutdown
timeout /t 3 /nobreak >nul
for /f "tokens=5" %%p in ('netstat -ano ^| findstr /r /c:"127.0.0.1:3000 .*LISTENING"') do taskkill /PID %%p /T /F >nul 2>&1
if /i not "%~1"=="quiet" (echo AutoStudio Cloud is stopped. & timeout /t 3 >nul)
exit /b 0
