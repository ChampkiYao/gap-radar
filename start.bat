@echo off
chcp 65001 >nul
cd /d "%~dp0"

echo Starting Gap Radar ...
echo Page: http://127.0.0.1:8788
echo Close this window to stop the server.
echo.

start "" cmd /c "timeout /t 3 >nul & start "" http://127.0.0.1:8788"
pnpm --filter @gap/server start
