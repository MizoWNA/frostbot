#!/bin/sh
# Rebuilds the plugin and swaps it into the server safely: stop -> copy jar -> start.
# Never copy the jar while the server runs: Paper loads plugin classes lazily from the
# jar file, so replacing it mid-run breaks any class not loaded yet (NoClassDefFoundError).
set -e
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
gradle -p "$ROOT/plugin" --no-daemon -q jar
PID_FILE=/tmp/m4tchbox-server.pid
if [ -f "$PID_FILE" ] && kill -0 "$(cat "$PID_FILE")" 2>/dev/null; then
  python3 -I "$ROOT/.claude-scratch/rcon.py" say "Server restarting for a plugin update, rejoin in ~15s" || true
  python3 -I "$ROOT/.claude-scratch/rcon.py" stop || kill "$(cat "$PID_FILE")"
  while kill -0 "$(cat "$PID_FILE")" 2>/dev/null; do sleep 1; done
fi
cp "$ROOT/plugin/build/libs/Matchbox-0.9.9.jar" "$ROOT/server/plugins/"
"$ROOT/server/start.sh"
