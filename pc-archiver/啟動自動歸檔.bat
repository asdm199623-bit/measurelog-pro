@echo off
chcp 65001 >nul
set PYTHONUTF8=1
title MeasureLog Pro - PC Auto Archiver

cd /d "%~dp0"
echo ====================================================
echo   MeasureLog Pro - PC Auto Archiver (Plan A)
echo   Press Ctrl+C to stop watching at any time.
echo ====================================================
echo.

py -3 -c "import sys; raise SystemExit(0 if sys.version_info >= (3,8) else 1)" >nul 2>&1
if %errorlevel%==0 (
    echo [Mode] Starting Python Auto Archiver...
    py -3 "%~dp0auto_archiver.py"
    goto :done
)

python -c "import sys; raise SystemExit(0 if sys.version_info >= (3,8) else 1)" >nul 2>&1
if %errorlevel%==0 (
    echo [Mode] Starting Python Auto Archiver...
    python "%~dp0auto_archiver.py"
    goto :done
)

echo [Mode] Python 3 not found. Falling back to built-in PowerShell Auto Archiver...
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0AutoArchiver_PurePS.ps1"

:done
echo.
pause
