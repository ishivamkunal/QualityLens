@echo off
setlocal enabledelayedexpansion

title QualityLens

:: ── Check Node.js ──────────────────────────────────────────────────────────
where node >nul 2>nul
if %ERRORLEVEL% neq 0 (
    echo [QA] Node.js is not installed or not in PATH.
    echo [QA] Download it from https://nodejs.org/ (LTS version recommended^)
    pause
    exit /b 1
)

:: ── Check the Node.js version (Lighthouse 13.6 needs 22.19+) ───────────────
for /f "tokens=1 delims=." %%v in ('node -p "process.versions.node"') do set NODE_MAJOR=%%v
if !NODE_MAJOR! LSS 22 (
    echo [QA] Node.js 22.19 or later is required. Installed:
    node -v
    pause
    exit /b 1
)

:: ── Change to script directory ────────────────────────────────────────────
cd /d "%~dp0"

:: ── Check/Create node_modules ─────────────────────────────────────────────
if not exist "node_modules" (
    echo [QA] First-time setup — installing dependencies...
    call npm install --no-audit --no-fund
    if !ERRORLEVEL! neq 0 (
        echo [QA] npm install failed. Check your internet connection.
        pause
        exit /b 1
    )
)

:: ── Ensure the browser Playwright drives is present (idempotent) ──────────
echo [QA] Checking the Playwright browser...
call npx playwright install chromium
if !ERRORLEVEL! neq 0 (
    echo [QA] Could not install the Playwright browser. Check your internet connection.
    pause
    exit /b 1
)

:: ── Conservative defaults (override through environment variables) ─────────
set VQA_CAPTURE_CONCURRENCY=2
set VQA_NAV_TIMEOUT_MS=45000
set VQA_CHUNK_SIZE=20
set STUDIO_PORT=7891

:: The studio opens a browser only after it successfully starts listening.
set VQA_SKIP_OPEN=

:: ── Start Studio (foreground — keeps this window alive) ───────────────────
echo.
echo   =============================================
echo     QualityLens
echo.
echo     Dashboard: http://127.0.0.1:7891
echo     Close this window or press Ctrl+C to stop.
echo   =============================================
echo.

node cli.js studio

:: If node exits unexpectedly, show the error and wait
echo.
echo [QA] Server stopped unexpectedly.
pause
