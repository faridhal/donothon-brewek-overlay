@echo off
title Donothon Brewek
cd /d "%~dp0"

rem Jalankan Donothon Brewek dengan Node.js (alternatif dari DonothonBrewek.exe).
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js belum terinstall. Download di https://nodejs.org lalu jalankan file ini lagi.
  pause
  exit /b 1
)

if not exist node_modules (
  echo Menginstall dependency pertama kali...
  call npm install --omit=dev
  if errorlevel 1 (
    pause
    exit /b 1
  )
)

if not exist .env copy .env.example .env >nul

set OPEN_BROWSER=1
node server.js
echo.
echo Server berhenti.
pause
