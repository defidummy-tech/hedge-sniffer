@echo off
REM Daily portfolio snapshot, run by Windows Task Scheduler.
REM
REM Running the collector writes portfolio/snapshots/<date>.json as a side effect;
REM that file is what the dashboard's "recorded" line is drawn from. A day with no
REM run is a permanent hole in that history, since nobody can say later what was
REM held — which is why this is scheduled rather than left to whenever the
REM dashboard happens to be opened.

setlocal
set "PROJ=%~dp0.."
cd /d "%PROJ%" || exit /b 1

if not exist "portfolio\snapshots" mkdir "portfolio\snapshots"

REM Keep a rolling log; useful when a run fails silently at 6am.
set "LOG=portfolio\snapshots\_run.log"

echo. >> "%LOG%"
echo ===== %DATE% %TIME% ===== >> "%LOG%"

"C:\Program Files\nodejs\node.exe" "scripts\portfolio.mjs" >> "%LOG%" 2>&1
set "RC=%ERRORLEVEL%"

if %RC% NEQ 0 (
  echo FAILED with exit code %RC% >> "%LOG%"
) else (
  echo OK >> "%LOG%"
)

REM Trim the log so it cannot grow without bound.
for %%A in ("%LOG%") do if %%~zA GTR 262144 (
  powershell -NoProfile -Command "Get-Content '%LOG%' -Tail 400 | Set-Content '%LOG%.tmp'; Move-Item -Force '%LOG%.tmp' '%LOG%'"
)

exit /b %RC%
