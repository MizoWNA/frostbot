# Matchbox on the SMP server

The server is a normal SMP. Matchbox games run in their own map dimensions (`maps:classic`,
`maps:skeld`). When a game starts, everyone's survival state (inventory, armour, XP, health,
hunger, effects, position, game mode) is saved to disk. When the game ends it all comes back
and you're standing where you were. It's saved to disk, so it also survives a crash or restart
mid-game, and anyone who disconnects mid-game gets their stuff back when they rejoin.

## Requirements

- **Paper 26.3** (the plugin is built against Paper API 26.3, build 263). Other server types
  (Spigot, Fabric, Forge) won't work.
- Java 25 or newer, whatever the host uses for Paper 26.x.
- Optional: ViaVersion / ViaBackwards if people join with other client versions.

## Upload

The zip has two folders. Upload them to the server's root folder (where `server.properties` is):

| In the zip | Goes to | What it is |
|---|---|---|
| `plugins/Matchbox-0.9.8.jar` | `plugins/` | the plugin |
| `plugins/Matchbox/` | `plugins/Matchbox/` | settings, map list, map spawns and seats, Discord bridge login |
| `world/datapacks/matchbox_maps/` | `<world>/datapacks/` | defines the map dimensions |
| `world/dimensions/maps/` | `<world>/dimensions/maps/` | the maps themselves |

`<world>` is the world folder, named by `level-name` in `server.properties` (usually `world`).
If it's named something else, put the `world/...` contents into that folder instead.

Steps:

1. Stop the server.
2. Upload the files as above.
3. Start the server. Paper only loads new dimensions at startup, so restart again whenever you
   add a map.
4. Check from the console or in game with `/matchbox map`: both maps should show as loaded with
   their spawns and seats.

Works with a brand-new world or an existing SMP world. Nothing in the overworld, nether or
end is touched.

## Playing

- Make a game: `/matchbox create <name> [classic|skeld]` (admin), or `frst mc create` from Discord.
- Join: `/matchbox join <name>` (anyone).
- Start: `/matchbox start <name>` (admin) or from Discord.
- When it ends, or if you `/matchbox leave`, you're back in the SMP with everything.
- `/matchbox map preview <map>`: look around a map. Your stuff is put away while you do;
  `/matchbox back` brings you and it back.

Admin commands need the `matchbox.admin` permission (ops have it by default).

## Files to know about

- `plugins/Matchbox/backups/<uuid>.yml`: a player's saved survival state while they're in
  a game or preview. Deleted automatically once it's given back. If one is still there
  while nobody is playing, that player gets it back on their next join. **Don't delete
  these by hand.**
- `plugins/Matchbox/bridge.properties`: the database login for the Discord bot link.
  **Keep it private**: don't share the zip publicly. Without it, games still work but
  Discord muting and `frst mc` commands don't.
