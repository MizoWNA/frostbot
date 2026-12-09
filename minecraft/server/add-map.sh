#!/bin/sh
# Adds a game map (an extracted Minecraft world save) as the dimension maps:<id>, then restarts.
#   sh server/add-map.sh <id> "<world save folder>" "<Display Name>" [games, default: matchbox]
# Afterwards set it up in game: /matchbox map preview <id>, then /matchbox setup setspawn (each
# spawn spot) and /matchbox setup setseat <n> (each meeting seat). /matchbox map shows readiness.
# Also deploys the current plugin jar and the lobby datapack (one restart for everything).
set -e
ID="$1"; SAVE="$2"; NAME="${3:-$1}"; GAMES="${4:-matchbox}"
[ -n "$ID" ] && [ -d "$SAVE/region" ] || { echo "usage: add-map.sh <id> <world save folder with region/> [name] [games]"; exit 1; }
echo "$ID" | grep -Eq '^[a-z0-9_-]{1,32}$' || { echo "id must be lowercase letters, digits, _ or -"; exit 1; }
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SRV="$ROOT/server"
PACK="$SRV/m4tchbox/datapacks/matchbox_maps"
DIM="$SRV/m4tchbox/dimensions/maps/$ID"
MAPS_YML="$SRV/plugins/Matchbox/maps.yml"
RCON="python3 -I $ROOT/.claude-scratch/rcon.py"
PID_FILE=/tmp/m4tchbox-server.pid
[ -e "$DIM" ] && { echo "map $ID already installed at $DIM"; exit 1; }

gradle -p "$ROOT/plugin" --no-daemon -q jar

if [ -f "$PID_FILE" ] && kill -0 "$(cat "$PID_FILE")" 2>/dev/null; then
  $RCON say "Server restarting to add a new map, rejoin in ~1 minute" || true
  $RCON stop || kill "$(cat "$PID_FILE")"
  while kill -0 "$(cat "$PID_FILE")" 2>/dev/null; do sleep 1; done
fi

BACKUP="$ROOT/.claude-scratch/world-backup-$(date +%Y%m%d-%H%M%S)"
cp -r "$SRV/m4tchbox" "$BACKUP"
echo "world backed up to $BACKUP"

# Dimension definition (void, like the source maps) in the shared maps datapack.
[ -d "$PACK" ] || cp -r "$ROOT/.claude-scratch/mapspack/matchbox_maps" "$PACK"
mkdir -p "$PACK/data/maps/dimension"
cp "$ROOT/.claude-scratch/mapspack/matchbox_maps/data/maps/dimension/skeld.json" "$PACK/data/maps/dimension/$ID.json"

mkdir -p "$DIM"
for d in region entities poi; do [ -d "$SAVE/$d" ] && cp -r "$SAVE/$d" "$DIM/"; done

# Register it for the plugin (maps.yml is created with classic + skeld on the plugin's first start).
if [ -f "$MAPS_YML" ] && ! grep -q "^  $ID:" "$MAPS_YML"; then
  python3 -I - "$MAPS_YML" "$ID" "$NAME" "$GAMES" <<'EOF'
import sys
path, mid, name, games = sys.argv[1:]
s = open(path).read()
entry = f"  {mid}:\n    name: {name}\n    world: maps:{mid}\n    games:\n" + "".join(f"    - {g}\n" for g in games.split(","))
s = s.replace("default-map:", entry + "default-map:", 1) if "default-map:" in s else s + entry
open(path, "w").write(s)
EOF
fi

cp -r "$ROOT/.claude-scratch/lobbypack/matchbox_lobby/." "$SRV/m4tchbox/datapacks/matchbox_lobby/"
cp "$ROOT/plugin/build/libs/Matchbox-0.9.9.jar" "$SRV/plugins/"

"$SRV/start.sh"
for i in $(seq 1 120); do grep -q "Done (" /tmp/m4tchbox-server.log && break; sleep 1; done
echo
echo "map $ID is live: /matchbox map preview $ID"
