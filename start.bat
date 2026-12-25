@echo off
cd /d "%~dp0"

if not exist .venv (
    python -m venv .venv
)

call .venv\Scripts\activate.bat
python -m pip install -q -r requirements.txt

REM Start the server in a separate window
start "Server" cmd /c "python server\app.py"

REM Give the server a moment to start, then open the URL
timeout /t 2 /nobreak >nul
start "" "http://127.0.0.1:5000"

pause
