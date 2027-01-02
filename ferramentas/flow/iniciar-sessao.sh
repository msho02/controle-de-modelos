#!/bin/bash
set -euo pipefail
export DISPLAY=:91
export XAUTHORITY="$HOME/.Xauthority"
umask 027
touch "$XAUTHORITY"
xauth -f "$XAUTHORITY" add "$DISPLAY" . "$(mcookie)"
Xvfb "$DISPLAY" -screen 0 1440x900x24 -nolisten tcp -auth "$XAUTHORITY" &
for tentativa in {1..50}; do
  if xdpyinfo -display "$DISPLAY" >/dev/null 2>&1; then break; fi
  sleep 0.2
done
xdpyinfo -display "$DISPLAY" >/dev/null
openbox >/dev/null 2>&1 &
x11vnc -display "$DISPLAY" -auth "$XAUTHORITY" -localhost -rfbport 5909 \
  -rfbauth "$HOME/.vnc/passwd" -forever -shared -repeat -noxdamage >/dev/null 2>&1 &
websockify --web /usr/share/novnc 127.0.0.1:6080 127.0.0.1:5909 >/dev/null 2>&1 &
google-chrome --user-data-dir="$HOME/chrome" --no-first-run --no-default-browser-check \
  --disable-dev-shm-usage --start-maximized https://labs.google/fx/tools/flow &
# O systemd reinicia a sessão inteira se qualquer componente terminar.
wait -n
exit 1
