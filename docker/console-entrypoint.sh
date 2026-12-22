#!/usr/bin/env bash
# Test console: virtual screen + live view (noVNC) + web page on :3000.
set -euo pipefail
export DISPLAY=:99
Xvfb :99 -screen 0 1366x800x24 -nolisten tcp >/tmp/xvfb.log 2>&1 &
sleep 1
fluxbox >/tmp/fluxbox.log 2>&1 &
# x11vnc restarts itself (-loop) if it exits; websockify serves the noVNC page on 6080.
x11vnc -display :99 -rfbport 5900 -forever -shared -nopw -localhost -noxdamage -loop500 -o /tmp/x11vnc.log >/dev/null 2>&1 &
websockify --web /usr/share/novnc 6080 localhost:5900 >/tmp/novnc.log 2>&1 &
exec npx tsx src/console/server.ts
