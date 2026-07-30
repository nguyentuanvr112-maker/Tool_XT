@echo off
setlocal
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
    echo [LOI] Chua cai Node.js. Hay cai Node.js LTS truoc.
    pause
    exit /b 1
)

if not exist node_modules (
    echo Dang cai thu vien...
    call npm ci
    if errorlevel 1 goto :error
)

call npm start
exit /b %errorlevel%

:error
echo.
echo Khong the khoi dong ung dung.
pause
exit /b 1
