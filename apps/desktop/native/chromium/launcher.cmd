@echo off
setlocal DisableDelayedExpansion
"%~dp0..\..\..\bin\bun.exe" --no-env-file "%~dp0relay.mjs"
exit /b %errorlevel%