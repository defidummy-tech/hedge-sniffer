@echo off
REM Opens the portfolio analysis page in your normal browser, starting the dev
REM server first if it is not already up.
REM
REM   portfolio-ui.cmd              the analysis page
REM   portfolio-ui.cmd portfolio    the holdings page instead
REM
REM Deliberately a sibling of widget.cmd rather than a flag on it: that one
REM opens a chromeless app window on a separate browser profile, this one opens
REM a normal tab in your normal session. Same server, different front door.
REM
REM The server runs in its own minimized window titled "hedge-sniffer server".
REM Closing that window stops it; closing the browser tab does not.

setlocal EnableDelayedExpansion
set "PROJ=%~dp0.."
cd /d "%PROJ%" || exit /b 1

REM Which page. Default is the analysis view.
set "PAGE=%~1"
if not defined PAGE set "PAGE=portfolio/analysis"
set "URL=http://localhost:3000/%PAGE%"

REM Node was installed on 2026-12-01, after this machine's Explorer session had
REM already started, so anything launched from the desktop can inherit a PATH
REM from before it existed. npm.cmd then runs but dies on `"node" is not
REM recognized`. Putting the directory on PATH here fixes both the npm lookup
REM and npm's own call to node, and costs nothing if PATH is already correct.
set "NPM=npm"
if exist "%ProgramFiles%\nodejs\node.exe" (
  set "PATH=%ProgramFiles%\nodejs;%PATH%"
  set "NPM=%ProgramFiles%\nodejs\npm.cmd"
)

REM --- is the server already up? ---
set "UP="
for /f %%R in ('powershell -NoProfile -Command "try{(Invoke-WebRequest -Uri 'http://localhost:3000/' -UseBasicParsing -TimeoutSec 3).StatusCode}catch{0}"') do set "UP=%%R"

if not "%UP%"=="200" (
  echo Starting the portfolio server...
  REM /d sets the new window's directory, so npm.cmd is launched directly
  REM rather than through a nested `cmd /c "..."` whose quotes get mangled when
  REM the path to npm contains a space.
  start "hedge-sniffer server" /min /d "%PROJ%" "%NPM%" run dev
  REM Wait for it rather than opening a window onto a dead port. A cold Next.js
  REM start compiles on first request, so allow up to two minutes.
  for /l %%i in (1,1,60) do (
    for /f %%R in ('powershell -NoProfile -Command "try{(Invoke-WebRequest -Uri 'http://localhost:3000/' -UseBasicParsing -TimeoutSec 2).StatusCode}catch{0}"') do set "UP=%%R"
    if "!UP!"=="200" goto :ready
    REM `ping` rather than `timeout`, which refuses to run without a console.
    ping -n 3 127.0.0.1 >nul
  )
  echo.
  echo Server did not come up in time. Run it by hand to see the error:
  echo   cd /d "%PROJ%"
  echo   npm run dev
  echo.
  pause
  exit /b 1
)
:ready

start "" "%URL%"
exit /b 0
