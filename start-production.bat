@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"
where node >nul 2>&1
if errorlevel 1 (
  echo.
  echo يرجى تثبيت Node.js 22.13 أو أحدث ثم إعادة تشغيل هذا الملف.
  echo https://nodejs.org/
  echo.
  pause
  exit /b 1
)
node "%~dp0scripts\launch-production.mjs"
set "RASD_EXIT=%ERRORLEVEL%"
if not "%RASD_EXIT%"=="0" pause
exit /b %RASD_EXIT%
