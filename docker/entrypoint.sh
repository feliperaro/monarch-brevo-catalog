#!/bin/sh
# Virtual display + VNC (container-local) + noVNC on 6080, then the app.
set -e
rm -f /tmp/.X99-lock
Xvfb :99 -screen 0 1366x900x24 -nolisten tcp &
sleep 1
fluxbox >/dev/null 2>&1 &
# A fresh VNC password per start. WebSockets are not bound by CORS, so without one any web page open in your browser
# could drive the signed-in browser through 127.0.0.1:6080. The app's own page gets it in VIEWER_URL (/api/status,
# which other sites cannot read). VNC passwords are at most 8 characters.
VNC_PW=$(head -c 64 /dev/urandom | base64 | tr -dc 'A-Za-z0-9' | cut -c1-8)
mkdir -p /tmp/vnc && x11vnc -storepasswd "$VNC_PW" /tmp/vnc/passwd >/dev/null 2>&1 && chmod 600 /tmp/vnc/passwd
export VIEWER_URL="${VIEWER_URL}&password=${VNC_PW}"
x11vnc -display :99 -forever -shared -rfbauth /tmp/vnc/passwd -localhost -rfbport 5900 -quiet &
websockify --web /usr/share/novnc 6080 localhost:5900 >/dev/null 2>&1 &
exec /app/node_modules/.bin/tsx server/index.ts
