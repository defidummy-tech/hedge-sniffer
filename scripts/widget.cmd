@echo off
REM Opens the portfolio widget as a small chromeless desktop window.
REM
REM   widget.cmd          open the widget
REM   widget.cmd /top     ...and pin it above other windows
REM
REM Uses the browser's app mode rather than bundling Electron: the page is already
REM served locally, so a 200MB runtime would buy nothing but a frame. A dedicated
REM user-data-dir keeps it out of your normal browsing session and lets Windows
REM remember its size and position separately.

setlocal EnableDelayedExpansion
set "PROJ=%~dp0.."
cd /d "%PROJ%" || exit /b 1

set "URL=http://localhost:3000/portfolio/widget"
set "PROFILE=%LOCALAPPDATA%\HedgeSnifferWidget"
set "PINTOP="
if /I "%~1"=="/top" set "PINTOP=1"

REM --- is the server already up? ---
set "UP="
for /f %%R in ('powershell -NoProfile -Command "try{(Invoke-WebRequest -Uri '%URL%' -UseBasicParsing -TimeoutSec 3).StatusCode}catch{0}"') do set "UP=%%R"

if not "%UP%"=="200" (
  echo Starting the portfolio server...
  start "hedge-sniffer server" /min cmd /c "npm run dev"
  REM Wait for it rather than opening a window onto a dead port.
  for /l %%i in (1,1,60) do (
    for /f %%R in ('powershell -NoProfile -Command "try{(Invoke-WebRequest -Uri '%URL%' -UseBasicParsing -TimeoutSec 2).StatusCode}catch{0}"') do set "UP=%%R"
    if "!UP!"=="200" goto :ready
    timeout /t 2 /nobreak >nul
  )
  echo Server did not come up in time. Try: npm run dev
  exit /b 1
)
:ready

REM --- find a browser: Edge is always present on Windows 11, Chrome is a fallback ---
set "BROWSER="
for %%P in (
  "%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe"
  "%ProgramFiles%\Microsoft\Edge\Application\msedge.exe"
  "%ProgramFiles%\Google\Chrome\Application\chrome.exe"
  "%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe"
  "%LOCALAPPDATA%\Google\Chrome\Application\chrome.exe"
) do if not defined BROWSER if exist %%P set "BROWSER=%%~P"

if not defined BROWSER (
  echo No Edge or Chrome found - opening in your default browser instead.
  start "" "%URL%"
  exit /b 0
)

start "" "%BROWSER%" --app="%URL%" --window-size=400,660 --user-data-dir="%PROFILE%" --no-first-run --no-default-browser-check

if defined PINTOP (
  powershell -NoProfile -ExecutionPolicy Bypass -File "%PROJ%\scripts\pin-window.ps1" -TitleLike "Portfolio Widget"
)

exit /b 0
