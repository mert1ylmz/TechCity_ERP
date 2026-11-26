@echo off
title TechCity ERP - Direkt USB Yazici Koprusu (Port 9191)
cd /d "%~dp0"
where node >nul 2>nul
if %errorlevel% neq 0 (
  echo [HATA] Node.js kurulu degil. Lutfen https://nodejs.org adresinden Node.js LTS kurun.
  pause
  exit /b 1
)
echo TechCity Direkt USB Yazici Koprusu baslatiliyor...
echo Bu pencere acik kaldigi surece Google Print ekranini gormeden direkt USB baski alabilirsiniz.
node server.mjs
pause
