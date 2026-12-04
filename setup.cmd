@echo off
setlocal
chcp 65001 >nul 2>&1
title OpenClaw x SillyTavern (Google AI Ultra) - One-Click Setup
if exist "%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" goto :sysps
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\bootstrap.ps1" %*
set "EXIT_CODE=%ERRORLEVEL%"
goto :after
:sysps
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\bootstrap.ps1" %*
set "EXIT_CODE=%ERRORLEVEL%"
:after
if "%EXIT_CODE%"=="0" goto :done
echo.
pause
:done
exit /b %EXIT_CODE%
