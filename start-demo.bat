@echo off
chcp 65001 >nul
cd /d %~dp0

if not exist data\demo\app.db (
  echo 没有演示库，先运行：pnpm demo:seed
  exit /b 1
)

set DB_PATH=./data/demo/app.db
set PORT=8790
echo 演示模式：http://127.0.0.1:8790  （不会读写 data/app.db）
call pnpm --filter @gap/server start
