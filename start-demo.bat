@echo off
chcp 65001 >nul
cd /d "%~dp0"

if not exist data\demo\app.db (
  echo Demo database not found. Run first: pnpm demo:seed
  exit /b 1
)

set DB_PATH=./data/demo/app.db
set PORT=8790
echo Demo mode: http://127.0.0.1:8790  (does not touch data/app.db)
call pnpm --filter @gap/server start
