@echo off
chcp 65001 >nul
title MeasureLog Pro - 電腦端自動歸檔監控

cd /d "%~dp0"
echo ====================================================
echo   MeasureLog Pro 電腦端自動歸檔監控（方案 A）
echo   免安裝額外套件，按 Ctrl+C 可隨時停止
echo ====================================================
echo.

where py >nul 2>nul
if %errorlevel%==0 (
    py -3 "%~dp0auto_archiver.py"
    goto :end
)

where python >nul 2>nul
if %errorlevel%==0 (
    python "%~dp0auto_archiver.py"
    goto :end
)

echo [錯誤] 找不到 Python 3。
echo 請安裝 Python 3，或改用同資料夾內的免 Python 腳本：AutoArchiver_PurePS.ps1
pause

:end
