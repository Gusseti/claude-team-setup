@echo off
rem Moves the T3 Code and Claude session folders to TEAM_DATA_DIR (move-data.mjs). Double-click, outside T3 Code.
cd /d "%USERPROFILE%"
node "%~dp0move-data.mjs" %*
set "rc=%errorlevel%"
echo.
pause
exit /b %rc%
