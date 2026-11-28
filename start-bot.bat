@echo off
REM Keeps the Relay bot running: builds once, then restarts it if it ever stops.
REM Make sure Ollama is running first. Close this window to stop the bot.
cd /d "%~dp0"
echo Building...
call npm run build
if errorlevel 1 (
  echo Build failed. Fix the error above, then run this again.
  pause
  exit /b 1
)
:loop
echo [%date% %time%] Starting Relay bot...
call npm start
echo [%date% %time%] Bot stopped. Restarting in 10 seconds. Close this window to stop.
timeout /t 10 /nobreak >nul
goto loop
