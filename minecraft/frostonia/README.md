# Frostonia plugin (replaces DiscordSRV)

The Minecraft half of FrostBot's #dcmc chat bridge. It talks to FrostBot through the same
database login as Matchbox, so no bot token goes on the server.

## What it does

- In-game chat goes to #dcmc under the player's name and face. `@name` pings that Discord member.
- #dcmc messages show in game as `[Discord | Role] Name » message`.
- Joins, first joins, leaves, deaths and advancements (only the ones vanilla announces) go to #dcmc.
  So do "Server has started" and "Server has stopped", plus "lost contact" if the server crashes.
- `playerlist` in #dcmc shows who's online. The reply deletes itself after 10 seconds.
- `/link` gives a code; typing `frst mc link CODE` in Discord links the account. This is the
  same link Matchbox uses, and everyone linked through DiscordSRV is already carried over.
- `/discord` shows the invite.
- Players in a Matchbox game are left out both ways, so game chat can't leak.
- Players hidden by a vanish plugin aren't announced.

## Install (on the SMP server)

1. Stop the server.
2. Put `build/libs/Frostonia-1.0.0.jar` in `plugins/`.
3. Remove `DiscordSRV-*.jar` from `plugins/`. Keep the `plugins/DiscordSRV/` folder as a backup.
4. Start the server. The log should say `Connected to FrostBot; the Discord chat bridge is on.`
   It reuses `plugins/Matchbox/bridge.properties`. If Matchbox isn't installed, copy that file to
   `plugins/Frostonia/bridge.properties` instead.
5. In Discord, an admin runs `frst mc chat #dcmc` once.
6. Kari's "Minecraft Bridge" bot can then be kicked from the server.

Optional settings in `bridge.properties`: `discord-invite=` (default https://discord.gg/frostonia)
and `discord-prefix=` (default `frst`).

## Build

`gradle build` in this folder. It needs `../plugin/build/libs/Matchbox-0.9.9.jar`, which is only
used to check whether a player is in a game.
