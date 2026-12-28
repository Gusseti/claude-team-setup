@echo off
rem Returns the folders that move-data.cmd moved (move-data.mjs back). Double-click, outside T3 Code.
cd /d "%USERPROFILE%"
node "%~dp0move-data.mjs" back %*
set "rc=%errorlevel%"
echo.
pause
exit /b %rc%
