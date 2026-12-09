#!/bin/sh
# One-time switch: adds the lobby map as its own dimension (matchbox:lobby) inside the
# m4tchbox world and makes it the spawn. The gameplay map (minecraft:overworld) is untouched.
# Restarts the server once (Paper only loads new dimensions at startup; the first start after
# this waits ~30s for Paper's world-folder migration).
set -e
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SRV="$ROOT/server"
LOBBY="$ROOT/.claude-scratch/lobbyzip/Lobby - Upload"
PACK="$ROOT/.claude-scratch/lobbypack/matchbox_lobby"
DIM="$SRV/m4tchbox/dimensions/matchbox/lobby"
RCON="python3 -I $ROOT/.claude-scratch/rcon.py"
PID_FILE=/tmp/m4tchbox-server.pid

[ -d "$LOBBY/region" ] || { echo "lobby map not extracted at $LOBBY"; exit 1; }
[ -e "$DIM" ] && { echo "lobby already installed at $DIM"; exit 1; }
gradle -p "$ROOT/plugin" --no-daemon -q jar

if [ -f "$PID_FILE" ] && kill -0 "$(cat "$PID_FILE")" 2>/dev/null; then
  $RCON say "Server restarting to add the new lobby, rejoin in ~1 minute" || true
  $RCON stop || kill "$(cat "$PID_FILE")"
  while kill -0 "$(cat "$PID_FILE")" 2>/dev/null; do sleep 1; done
fi

BACKUP="$ROOT/.claude-scratch/world-backup-$(date +%Y%m%d-%H%M%S)"
cp -r "$SRV/m4tchbox" "$BACKUP"
echo "world backed up to $BACKUP"

cp -r "$PACK" "$SRV/m4tchbox/datapacks/"
mkdir -p "$DIM"
cp -r "$LOBBY/region" "$LOBBY/entities" "$LOBBY/poi" "$DIM/"
cp "$ROOT/plugin/build/libs/Matchbox-0.9.9.jar" "$SRV/plugins/"

"$SRV/start.sh"
for i in $(seq 1 120); do grep -q "Done (" /tmp/m4tchbox-server.log && break; sleep 1; done
$RCON execute in matchbox:lobby run setworldspawn 93 54 -84
echo
echo "lobby is live"
