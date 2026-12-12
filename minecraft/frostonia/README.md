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
- **Players must link to play.** Someone without a link is locked: adventure mode, stuck on their
  spot, can't hurt or be hurt, use, break, pick up, chat or run commands except `/link` and
  `/discord`. A title tells them to link and their code is shown in chat right away. Linking in
  Discord frees them within a second and gives their normal game mode back. Unlinking (or
  leaving the Discord, which unlinks) locks them again. `frostonia.link.bypass` skips the
  check (ops don't get it automatically).
- `/discord` shows the invite.
- `/sethome` saves your home (one per player), `/home` takes you there. `/home` has a cooldown,
  1 hour by default, counted from your last `/home`. Neither works during a Matchbox game.
  Admins (`frostonia.home.admin`, ops by default) use `/homecooldown` to see it,
  `/homecooldown 30m` (or `2h`, `1h30m`, `off`) to change it for everyone at once, and
  `/homecooldown reset <player>` to clear one online player's cooldown. The setting is
  `home-cooldown-seconds` in `plugins/Frostonia/config.yml`.
- `frst mc run <command>` in Discord runs any console command, but only for Discord admins whose
  linked account is op on this server (checked against the server's ops list each time, so `/deop`
  takes it away at once). The output comes back in Discord; every attempt is logged in the
  server console and the bot's mod log. A test server with `chat-bridge=false` never runs them.
- **News bar:** `frst mc news <text>` (Discord admins) puts a boss bar at the top of everyone's
  screen. Discord timestamps (`<t:1797112800:R>`) count down live and the bar fills up as the
  time gets closer; it goes away an hour after the countdown, or with `frst mc news clear [id]`.
  `frst mc news` lists what's up. Players see a hint on join; `/news hide` hides the current news
  (anything newer still shows) and `/news` brings it back. Up to 3 bars at once, none during
  Matchbox games.
- Players in a Matchbox game are left out both ways, so game chat can't leak.
- Players hidden by a vanish plugin aren't announced.

## Install (on the SMP server)

1. Stop the server.
2. Put `build/libs/Frostonia-1.3.0.jar (replace any older Frostonia jar)` in `plugins/`.
3. Remove `DiscordSRV-*.jar` from `plugins/`. Keep the `plugins/DiscordSRV/` folder as a backup.
4. Start the server. The log should say `Connected to FrostBot; the Discord chat bridge is on.`
   It reuses `plugins/Matchbox/bridge.properties`. If Matchbox isn't installed, copy that file to
   `plugins/Frostonia/bridge.properties` instead.
5. In Discord, an admin runs `frst mc chat #dcmc` once.
6. Kari's "Minecraft Bridge" bot can then be kicked from the server.

Optional settings in `bridge.properties`:
- `discord-invite=` (default https://discord.gg/frostonia) and `discord-prefix=` (default `frst`).
- `require-link=false` turns the link check off (and frees anyone it locked).
- `chat-bridge=false` for a test server on the same database: only `/link` and the link check run,
  so nothing is posted to #dcmc and Discord messages stay with the real server. Put it in
  `plugins/Frostonia/bridge.properties` (a copy of Matchbox's) so Matchbox's file stays untouched.

## Build

`gradle build` in this folder. It needs `../plugin/build/libs/Matchbox-0.9.9.jar`, which is only
used to check whether a player is in a game.
