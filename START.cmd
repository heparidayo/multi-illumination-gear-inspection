@echo off
setlocal
rem Starts the local CodeVision app. Needs only Windows PowerShell 5.1.
rem ASCII only: Korean messages are printed by tools\serve.ps1.
set "PSModulePath="
set "PS51=%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe"
if not exist "%~dp0tools\serve.ps1" goto missing
"%PS51%" -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0tools\serve.ps1" %*
if errorlevel 1 goto failed
exit /b 0

:missing
echo.
echo   tools\serve.ps1 was not found.
echo   If you opened this from a ZIP file, extract the whole ZIP first,
echo   then run START.cmd from the extracted folder.
:failed
echo.
pause
exit /b 1
