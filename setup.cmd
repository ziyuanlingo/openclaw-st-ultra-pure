@echo off
setlocal
chcp 65001 >nul
title OpenClaw x SillyTavern (Google AI Ultra) - One-Click Setup
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\bootstrap.ps1" %*
set "EXIT_CODE=%ERRORLEVEL%"
if "%EXIT_CODE%"=="0" goto :quit
if defined CI goto :quit
if defined OPENCLAW_NO_PAUSE goto :quit
echo.
pause
:quit
endlocal & exit /b %EXIT_CODE%
