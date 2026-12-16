@echo off
rem Package Lab command line (spike S2 draft). Runs the CLI inside the app beside this file.
setlocal
set ELECTRON_RUN_AS_NODE=1
"%~dp0Package Lab.exe" "%~dp0resources\app\bin\package-lab.js" %*
exit /b %ERRORLEVEL%
