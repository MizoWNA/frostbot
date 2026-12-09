# Matchbox: game spec (draft)

Sources: `reference/Matchbox Rules.transcript.txt` (rules video) and the full
`reference/Solving the M4TCHB0X Mystery.transcript.txt` (round-by-round footage).
Items marked **[?]** are guesses or gaps to confirm.

## Goal
Social deduction in Minecraft for friends on Discord. **Java only for now**; Bedrock (Geyser/Floodgate) is postponed
(touch controls make silent marking and the swap trigger uncertain, see git history of this file for the notes).
7 players split $1000 (stakes are flavour, no money is handled). One is the **Spark**, one is the **Medic**,
the rest are **Innocents**. Roles are secret.

## Win conditions
- **Players win:** the Spark is voted out.
- **Spark wins:** the Spark is one of the last 2 players alive (Among Us style). With 3 alive, one kill ends the game.
- Number of rounds is not fixed. The game runs until one side wins, so the maximum is about (players - 2) kills plus any wrong votes.

## Round structure
1. **Play phase.** 10 minutes (configurable). Players spawn at random spawn points each round.
   Adventure mode, no block breaking.
2. **Round end.** Everyone gets blindness and is frozen. The player marked by the Spark dies instantly, unless the Medic marked them too.
3. **Meeting.** Alive players discuss (Discord voice). Names are revealed here. Timer is **10 minutes, except the first meeting which is 3**
   (both configurable). The meeting ends when the timer runs out, or earlier if every alive player has already voted.
4. **Vote.** Voting is open for the whole meeting and must be done before the timer ends. **Skip** is a valid vote if you're unsure,
   and anyone who hasn't voted when time runs out counts as skip.
   Most votes wins and that player is eliminated (a wrong vote costs a life). A tie, or skip finishing on top, ejects nobody.
   The timer also covers AFK players, so no separate failsafe is needed.

## Mechanics
- **Mark:** right-click another player with an **empty hand**. Silent, no visible feedback for anyone. One mark per round per role.
  - Nobody dies during play. Everything resolves at **round end**.
  - Spark mark = dies at round end, unless the Medic also marked them at **any** point that round (order doesn't matter).
  - The protected player is told only in the meeting, and only if the Spark actually marked them.
    Nobody else learns whether a save happened or whether the Spark simply didn't mark.
  - No rule against the Medic marking the same person twice running.
- **Swap (Spark only):** **F** (swap-hand) swaps positions with a random other alive player. 2-minute cooldown. The hand swap itself is
  cancelled, so nothing visibly changes. Swapped player gets no notification beyond the teleport.
- **Anonymity:** everyone has the same skin, name tags hidden in play, names shown only in the meeting.
- **No nicknames.** Meetings happen in Discord voice, so everyone knows who's talking anyway. The arrow reveal and the
  meeting show real Minecraft names. Upstream's nick system gets removed.
- **Communication in play:** signs only, no chat. Signs can be broken by others. Limited sign stack (the footage mentions "a whole stack").
- **Hotbar:** axe (players flash it as a greeting/"I'm not marking" signal), crossbow with **1 arrow per round**, signs.
  Arrow reveals the target's name tag. Glove shot himself to reveal his own tag to a Spark, so the reveal is visible to others.
  **[?]** duration of the reveal, arrow damage (assume none), who sees it.
- **Dead players:** spectate. They stay muted on Discord so they can't leak info **[?] confirm**.

## Map (10 rooms)
Volcano (lava room), viewing lobby, library, scrapyard, lounge, maze (furnace + crafting room inside), dining hall, storage room,
graveyard, atrium (big tree with a hidden path). Pot room off the dining hall. Layout is in the rules video (frames, not transcript).

## Discord (Frostbot, `~/frostbot`)
- **Gamemaster channel:** an admin runs `frst mc here` from a voice channel; the bot joins it (no audio, self-deafened)
  and that channel is the Matchbox channel until `frst mc leave`. The bot only touches people *in that channel*.
- **No game running: nobody is muted.** During a game: rounds mute everyone in the channel; meetings unmute alive
  linked players only. Dead players and watchers (in the channel but not playing, or not linked) stay muted for the
  whole game. Leaving the channel unmutes you at once (a server mute would otherwise follow you everywhere).
- The bot only unmutes people it muted itself (a moderator's own server mute is left alone). `frst mc unmute` releases all.
- **Linking:** `/matchbox link` in game shows a code (10 min); `frst mc link CODE` in Discord.
- **Admin commands from Discord:** `frst mc create|start|forcestart|stop|skip <name>`, run as console by the plugin.
  `frst mc timer [play|meeting|first-meeting|swap|blind] [time]` (same as `/matchbox timer`) shows or changes the
  timers live (saved to config.yml, applies from the next phase). Play is set to 5 min (2026-11-27).
- The bot only ever server-mutes, never deafens (the Discord audit log confirms it): muted people still hear the call.
- **Transport:** Frostbot's Supabase Postgres (tables `frostbot.mc_*`, LISTEN/NOTIFY). The plugin logs in as the
  restricted role `matchbox_plugin` (Frostbot `scripts/mc-role.js` writes `server/plugins/Matchbox/bridge.properties`).
  Game state is re-sent every 30 s; a game silent for 90 s (server crashed) is treated as over, so nobody stays muted.
- **Admin control goes through the bot, not in-game op.** The server runs in offline mode (players use offline/Ely.by/other
  launchers), so names aren't verified and anyone could join under an op's name. Decision (2026-11-27): no login plugin;
  nobody is op in game, and only Discord admins can create/start/stop games, via the bot running console commands (RCON).
  Players still `/matchbox join` themselves. Accepted risk: someone could join under a friend's name; with everyone on voice
  and adventure mode with no PvP, that's noticeable and harmless.
  - Needed: `create`, `start`, `forcestart`, `stop`, `skip` must work from the console (today they require a player sender).
  - AveryWiles stays op (small friends list; accepted 2026-11-27). Everyone else is non-op.

## Lobby (2026-11-28)
- The spawn/lobby is a separate map (`Lobby - Upload.zip`, a 1.21.11 void world) loaded as the custom dimension
  `matchbox:lobby` inside the m4tchbox world (datapack `matchbox_lobby`, files under
  `m4tchbox/dimensions/matchbox/lobby`). World spawn 93 54 -84 in that dimension. Games still run on the PMC map
  (`minecraft:overworld`); spawn points and seats are unchanged.
- Joining while not in a game teleports you to the lobby (config `lobby.world/x/y/z/yaw/pitch`, default above).
  After a game, players are restored to where they stood before it (the lobby). Installed by `server/add-lobby.sh`.

## Maps (2026-11-28)
- Maps are shared by every minigame: `plugins/Matchbox/maps.yml` lists id, name, dimension, allowed games, preview
  point, and the default map per game. `classic` = the PMC map (`minecraft:overworld`), `skeld` = The Skeld
  (`maps:skeld`, datapack `matchbox_maps`, from `amongus-skeld.zip`). Add more with `server/add-map.sh`.
- Game data per map: `plugins/Matchbox/maps/<id>.yml` (Matchbox spawn points + meeting seats), set while standing
  in the map with `/matchbox setup setspawn` / `setseat <n>`. A map never falls back to another map's spawns.
- Commands: `/matchbox map` (list + readiness), `/matchbox map preview <map>` and `/matchbox lobby` (anyone, not
  mid-game), `/matchbox create <lobby> [map]`, `/matchbox map <lobby> <map>` (admin; also `frst mc ...`).
- Lobby perks (elytra, rockets, resistance) are stripped in every dimension but the lobby.

## Server settings (applied in the world, not just server.properties)
- Offline mode, no whitelist. Peaceful difficulty (the map's level data overrides server.properties), `spawn_mobs false`,
  `show_advancement_messages false` (the Take Aim advancement announced every crossbow shot), `respawn_radius 0`,
  world spawn at -177 -24 219 (the map's default spawn was inside a block).
- No player-vs-player damage outside games and no hunger anywhere (plugin). ViaVersion + ViaBackwards so the test bots
  (mineflayer, 26.1) can join; bots live in `tools/testbots/`.

## Build decisions
- **Server:** Paper 26.3 (latest stable; Geyser supports it if Bedrock comes back). The PMC map (`map/m4tchbox`, saved in 26.1.2) is upgraded on first load.
- **Plugin:** our own fork of OhACD/MatchboxPlugin (MIT) in `plugin/`, rules rewritten to this spec. Pristine upstream kept in `upstream/` for reference.
  Upstream already has: sessions, roles, spark mark ("swipe") + medic save ("cure") resolved at round end, random swap, 1-arrow name reveal,
  sign mode (axe + signs), identical skins, hidden name tags, pre-meeting blindness, win check (spark + 1 left), events API (for the Discord bridge).
  To change: empty-hand marking (no ability papers), medic protects pre-emptively, swap on F with 2-min cooldown, drop Hunter Vision / Delusion /
  Healing Sight / nicknames, merge discussion + voting into one timed meeting with plurality + skip, spectate on death, 10/10/3 timers.
