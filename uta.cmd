@echo off
REM Windows shortcut. Examples:
REM   uta console / uta console-down / uta console-logs   (web test console on http://localhost:3000)
REM   uta env:list
REM   uta auth:setup -- --env uat --all
REM   uta login --env sit --role primary      (manual-sso, opens noVNC on :6081)
REM   uta build                               (rebuild the image after package.json changes)
REM   uta cleanup-old                         (one-time: remove the old Claude Code mode's files and containers)
setlocal
if "%~1"=="" (docker compose run --rm uta npm run env:list & goto :eof)
if /I "%~1"=="build" (docker compose --profile console build & goto :eof)
if /I "%~1"=="console" (
  docker compose --profile console up -d --build --force-recreate --remove-orphans console
  echo Opening the test console: http://localhost:3000
  timeout /t 4 /nobreak >nul
  start "" http://localhost:3000
  goto :eof
)
if /I "%~1"=="console-down" (docker compose --profile console stop console & goto :eof)
if /I "%~1"=="console-logs" (docker compose --profile console logs --tail 100 console & goto :eof)
if /I "%~1"=="cleanup-old" (
  docker compose --profile console up -d --remove-orphans console
  docker image rm ui-test-agent-mcp:local >nul 2>&1
  if exist "claude-config" rmdir /S /Q "claude-config"
  for %%F in ("docker\mcp.Dockerfile" "docker\mcp-entrypoint.sh" "src\run\mcp-check.ts" "src\run\mcp-secrets.ts" ".mcp.json" ".auth\mcp-secrets.env" ".claude\commands\run-cases.md" ".claude\commands\new-case.md" ".claude\commands\add-env.md" ".claude\agents\ui-test-executor.md") do if exist %%F del /Q %%F
  echo Old Claude Code mode removed. The test console is the way to run tests: uta console
  goto :eof
)
if /I "%~1"=="shell" (docker compose run --rm uta bash & goto :eof)
if /I "%~1"=="login" (
  docker compose --profile login run --rm --service-ports login %2 %3 %4 %5 %6 %7 %8 %9
  goto :eof
)
docker compose run --rm uta npm run %*
