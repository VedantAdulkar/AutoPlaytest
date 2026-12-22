#!/usr/bin/env bash
# Starts a virtual screen + noVNC, then runs the manual login.
# Open http://localhost:6081/vnc.html on your computer to see the browser.
set -euo pipefail
export DISPLAY=:99
Xvfb :99 -screen 0 1366x850x24 -nolisten tcp >/tmp/xvfb.log 2>&1 &
sleep 1
fluxbox >/tmp/fluxbox.log 2>&1 &
x11vnc -display :99 -forever -shared -nopw -localhost -quiet >/tmp/x11vnc.log 2>&1 &
websockify --web /usr/share/novnc 6080 localhost:5900 >/tmp/novnc.log 2>&1 &
sleep 1
echo
echo "==> Open http://localhost:6081/vnc.html in your browser and click Connect."
echo
exec npx tsx src/auth/setup.ts "$@"
