@echo off
chcp 65001 >nul
cd /d "%~dp0"

echo 启动 Gap Radar ...
echo 页面：http://127.0.0.1:8788
echo 关闭此窗口即停止服务。
echo.

start "" cmd /c "timeout /t 3 >nul & start "" http://127.0.0.1:8788"
pnpm --filter @gap/server start
