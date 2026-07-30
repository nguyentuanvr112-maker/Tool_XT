@echo off
setlocal
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
    echo [LOI] Chua cai Node.js. Hay cai Node.js LTS truoc.
    pause
    exit /b 1
)

echo [1/3] Cai thu vien...
call npm ci
if errorlevel 1 goto :error

echo [2/3] Chay kiem thu...
call npm test
if errorlevel 1 goto :error

echo [3/3] Dong goi Windows...
call npm run dist:win
if errorlevel 1 goto :error

echo.
echo Hoan thanh. File cai dat va portable nam trong thu muc dist.
pause
exit /b 0

:error
echo.
echo Dong goi that bai. Xem loi phia tren.
pause
exit /b 1
