#!/bin/sh
# Builds upload/ (and upload/matchbox-upload.zip): everything to drop onto the SMP host.
# Re-run after plugin or map changes.
set -e
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
SRV="$ROOT/server"
OUT="$ROOT/upload"
gradle -p "$ROOT/plugin" --no-daemon -q jar
RCON="python3 -I $ROOT/.claude-scratch/rcon.py"
# If the local server is running, flush and pause saving so region files are copied consistently.
$RCON save-all flush >/dev/null 2>&1 && $RCON save-off >/dev/null 2>&1 && trap '$RCON save-on >/dev/null 2>&1' EXIT || true
rm -rf "$OUT"
mkdir -p "$OUT/plugins/Matchbox/maps" "$OUT/world/datapacks" "$OUT/world/dimensions/maps"

cp "$ROOT/plugin/build/libs/Matchbox-0.9.9.jar" "$OUT/plugins/"
cp "$SRV/plugins/Matchbox/maps/"*.yml "$OUT/plugins/Matchbox/maps/"
cp "$SRV/plugins/Matchbox/bridge.properties" "$OUT/plugins/Matchbox/"
# Classic used to be the overworld; on the SMP it gets its own dimension.
sed 's#world: minecraft:overworld#world: maps:classic#' "$SRV/plugins/Matchbox/maps.yml" > "$OUT/plugins/Matchbox/maps.yml"
# Drop the old global spawn/seat lists from config.yml: they name the old world and every map
# has its own in maps/<id>.yml.
python3 -I - "$SRV/plugins/Matchbox/config.yml" "$OUT/plugins/Matchbox/config.yml" <<'PY'
import sys
lines = open(sys.argv[1]).read().split("\n"); out = []; skip = False
for l in lines:
    if l in ("  spawn-locations:", "  seat-locations:"):
        skip = True; continue
    if skip and (l.startswith("  -") or l.startswith("   ") or l.strip() == ""):
        continue
    skip = False; out.append(l)
open(sys.argv[2], "w").write("\n".join(out))
PY

# Datapack defining the map dimensions (void, so nothing generates around the maps).
PACK="$OUT/world/datapacks/matchbox_maps"
cp -r "$SRV/m4tchbox/datapacks/matchbox_maps" "$PACK"
cp "$PACK/data/maps/dimension/skeld.json" "$PACK/data/maps/dimension/classic.json"

# Skeld: whole dimension. Classic: only the regions around the map (the rest of the old
# overworld is terrain people explored, not map).
mkdir -p "$OUT/world/dimensions/maps/skeld" "$OUT/world/dimensions/maps/classic"
for d in region entities poi; do
  [ -d "$SRV/m4tchbox/dimensions/maps/skeld/$d" ] && cp -r "$SRV/m4tchbox/dimensions/maps/skeld/$d" "$OUT/world/dimensions/maps/skeld/"
  mkdir -p "$OUT/world/dimensions/maps/classic/$d"
  for x in -2 -1 0 1; do for z in -1 0 1; do
    f="$SRV/m4tchbox/dimensions/minecraft/overworld/$d/r.$x.$z.mca"
    [ -f "$f" ] && cp "$f" "$OUT/world/dimensions/maps/classic/$d/"
  done; done
done
# Paper 26 needs each dimension's data/minecraft (world-gen settings, gamerules, border...).
# Classic gets Skeld's: same void generator. Paper's own data/paper (world ids) is left out
# so it's generated fresh on the host.
for m in skeld classic; do
  mkdir -p "$OUT/world/dimensions/maps/$m/data/minecraft"
  for f in world_gen_settings game_rules world_border world_clocks weather; do
    cp "$SRV/m4tchbox/dimensions/maps/skeld/data/minecraft/$f.dat" "$OUT/world/dimensions/maps/$m/data/minecraft/"
  done
done
cp "$ROOT/tools/package/README.md" "$OUT/README.md"
(cd "$OUT" && zip -qr matchbox-upload.zip README.md plugins world)
du -sh "$OUT" "$OUT/matchbox-upload.zip"
