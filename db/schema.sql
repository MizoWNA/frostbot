-- Frostbot schema. Lives in its own schema (not `public`) so Supabase's auto REST API
-- never exposes it. Message CONTENT is never stored here, only id mappings.

create schema if not exists frostbot;
revoke all on schema frostbot from anon, authenticated;

create table if not exists frostbot.settings (
  guild_id text not null,
  key      text not null,
  value    text,
  primary key (guild_id, key)
);

create table if not exists frostbot.warnings (
  id         bigserial primary key,
  guild_id   text not null,
  user_id    text not null,
  user_tag   text,
  mod_id     text not null,
  reason     text,
  created_at timestamptz not null default now(),
  active     boolean not null default true
);
create index if not exists warnings_user_idx on frostbot.warnings (guild_id, user_id) where active;
-- links to the bot's own messages holding the proof pictures (space-separated); files live on Discord
alter table frostbot.warnings add column if not exists proof text;

-- main channel <-> mirror channel, plus the webhook that posts into the mirror channel
create table if not exists frostbot.mirror_channels (
  main_channel_id   text primary key,
  mirror_channel_id text not null,
  webhook_id        text,
  webhook_token     text
);

-- Temporary channels made by other bots (Ticket Tool tickets, Astro temp voice): never mirrored,
-- and their mirror copy (if one exists from before) is deleted when they go.
create table if not exists frostbot.mirror_skip (
  main_channel_id text primary key,
  reason          text not null,
  created_at      timestamptz not null default now()
);

-- main message id <-> mirror message id. Temporary: only kept so edits/deletes can be
-- synced to the mirror; rows older than `mirror_map_days` are pruned.
create table if not exists frostbot.mirror_messages (
  main_id         text primary key,
  mirror_id       text not null,
  main_channel_id text not null,
  created_at      timestamptz not null default now()
);
create index if not exists mirror_messages_age_idx on frostbot.mirror_messages (created_at);

-- live record of each member's roles (restore + role persistence + dumps include people who left)
create table if not exists frostbot.member_roles (
  guild_id   text not null,
  user_id    text not null,
  user_tag   text,
  roles      jsonb not null,
  updated_at timestamptz not null default now(),
  primary key (guild_id, user_id)
);

create table if not exists frostbot.age_bypass (
  guild_id text not null,
  user_id  text not null,
  primary key (guild_id, user_id)
);

create table if not exists frostbot.trusted (
  guild_id text not null,
  user_id  text not null,
  primary key (guild_id, user_id)
);

-- webhooks the bot made in the MAIN server while replaying a restore (never re-mirror those)
create table if not exists frostbot.restore_webhooks (
  webhook_id text primary key
);

-- only the most recently generated structure dump, one row per guild
create table if not exists frostbot.latest_dump (
  guild_id  text primary key,
  taken_at  timestamptz not null,
  source    text,
  data      jsonb not null
);

-- main role <-> mirror role (mirror roles are cosmetic copies: same name/color/order, no permissions)
create table if not exists frostbot.mirror_roles (
  main_role_id   text primary key,
  mirror_role_id text not null
);

-- full-history backfill progress per main channel (resumable)
create table if not exists frostbot.history_state (
  main_channel_id text primary key,
  cursor          text not null default '0',   -- last main message id copied, in order
  count           integer not null default 0,
  done            boolean not null default false,
  updated_at      timestamptz not null default now()
);
-- messages looked at (copied + skipped bot posts), for the progress/ETA panel
alter table frostbot.history_state add column if not exists seen integer not null default 0;
-- channel size from Discord's search (refreshed every 30 min while the copy runs)
alter table frostbot.history_state add column if not exists total integer;

-- only one bot instance at a time (e.g. local machine vs Bot-Hosting)
create table if not exists frostbot.instance_lock (
  name      text primary key,
  holder    text not null,
  heartbeat timestamptz not null
);

-- ===================== Matchbox (Minecraft) bridge =====================
-- The Minecraft plugins (minecraft/ in this repo, running on the game server) and the bot talk
-- through these tables; neither needs an inbound port. The plugin logs in as the
-- restricted role `matchbox_plugin` (scripts/mc-role.js), which can only touch mc_*.

-- Minecraft account <-> Discord account
create table if not exists frostbot.mc_links (
  mc_uuid    text primary key,
  mc_name    text not null,
  discord_id text not null unique,
  linked_at  timestamptz not null default now()
);

-- short-lived codes shown in game by `/link` (Frostonia plugin), redeemed with `frst mc link <code>`
create table if not exists frostbot.mc_link_codes (
  code       text primary key,
  mc_uuid    text not null,
  mc_name    text not null,
  expires_at timestamptz not null
);

-- current state of each game, written by the plugin; the bot mutes/unmutes from it.
-- phase: 'play' (everyone muted), 'meeting' (alive unmuted, dead muted), 'ended'.
create table if not exists frostbot.mc_games (
  session    text primary key,
  phase      text not null,
  alive      text[] not null default '{}',
  dead       text[] not null default '{}',
  updated_at timestamptz not null default now()
);

-- admin commands from Discord (`frst mc start test`), run by the plugin as console
create table if not exists frostbot.mc_commands (
  id           bigserial primary key,
  command      text not null,
  requested_by text,
  created_at   timestamptz not null default now(),
  done_at      timestamptz,
  ok           boolean,
  result       text
);
create index if not exists mc_commands_pending_idx on frostbot.mc_commands (id) where done_at is null;

-- members the bot server-muted for a game, so it only ever unmutes its own mutes
create table if not exists frostbot.mc_muted (
  discord_id text primary key,
  muted_at   timestamptz not null default now()
);

-- instant wake-ups: the bot LISTENs on mc_games, the plugin on mc_commands
create or replace function frostbot.mc_games_notify() returns trigger language plpgsql as $$
begin
  perform pg_notify('mc_games', new.session);
  return new;
end $$;
drop trigger if exists mc_games_notify on frostbot.mc_games;
create trigger mc_games_notify after insert or update on frostbot.mc_games
  for each row execute function frostbot.mc_games_notify();

create or replace function frostbot.mc_commands_notify() returns trigger language plpgsql as $$
begin
  perform pg_notify(case when new.done_at is null then 'mc_commands' else 'mc_results' end, new.id::text);
  return new;
end $$;
drop trigger if exists mc_commands_notify on frostbot.mc_commands;
create trigger mc_commands_notify after insert or update on frostbot.mc_commands
  for each row execute function frostbot.mc_commands_notify();

-- `frst mc run <command>`: any console command, for members whose linked Minecraft account is
-- op. The bot checks the link; the Frostonia plugin looks the link up again itself and checks
-- op against the server's own ops list before running anything.
create table if not exists frostbot.mc_console (
  id         bigserial primary key,
  command    text not null,
  discord_id text not null,
  mc_name    text,          -- filled in by the plugin: who it ran as
  created_at timestamptz not null default now(),
  done_at    timestamptz,
  ok         boolean,
  result     text
);
create index if not exists mc_console_pending_idx on frostbot.mc_console (id) where done_at is null;

-- `frst mc news`: announcements shown in game as boss bars at the top of the screen.
-- <t:unix> / <t:unix:R> in the text become live countdowns. Shown until cleared or expires_at.
create table if not exists frostbot.mc_news (
  id         bigserial primary key,
  text       text not null,
  created_by text,
  created_at timestamptz not null default now(),
  expires_at timestamptz,   -- null = until cleared; the bot sets 1 hour after the last countdown
  cleared_at timestamptz
);

-- Minecraft stats per player, kept current by the Frostonia plugin (on join/quit, every few
-- minutes for online players, and a full sweep at startup). For `frst mc profile` and the
-- playtime roles. play_ticks: 20 per second.
create table if not exists frostbot.mc_stats (
  mc_uuid      text primary key,
  mc_name      text,
  skin         text,          -- skin texture id (face picture), null = by name
  play_ticks   bigint not null default 0,
  deaths       integer not null default 0,
  player_kills integer not null default 0,
  mob_kills    integer not null default 0,
  last_seen    timestamptz,
  updated_at   timestamptz not null default now()
);

-- `frst todo`: personal to-do lists. Every query is scoped to the person's own user_id, so
-- nobody can see or change anyone else's. num = their own task number (1, 2, 3…), stable.
create table if not exists frostbot.todos (
  id         bigserial primary key,
  user_id    text not null,
  num        integer not null,
  text       text not null,
  done       boolean not null default false,
  created_at timestamptz not null default now(),
  done_at    timestamptz,
  unique (user_id, num)
);

-- Hall of fame / shame: which messages were quoted where (ids only, no message text),
-- so the same message can't be posted to the same hall twice.
create table if not exists frostbot.hall_posts (
  hall        text not null check (hall in ('fame', 'shame')),
  message_id  text not null,
  guild_id    text not null,
  channel_id  text not null,
  author_id   text not null,
  quoted_by   text not null,
  post_id     text,
  created_at  timestamptz not null default now(),
  primary key (hall, message_id)
);

-- Frost leaderboard: how many messages each member sent per day (UTC), in Discord and in
-- Minecraft chat (by their linked account). Counts only, never message content.
create table if not exists frostbot.msg_counts (
  discord_id text not null,
  day        date not null,
  discord    integer not null default 0,
  mc         integer not null default 0,
  primary key (discord_id, day)
);
create index if not exists msg_counts_day_idx on frostbot.msg_counts (day);
-- Backfill of msg_counts from old messages (before live counting started, setting
-- msgcount_since): per channel, how far back it has counted. Resumable.
create table if not exists frostbot.msg_backfill (
  channel_id text primary key,
  name       text,
  before_id  text,            -- next page starts before this message id
  counted    integer not null default 0,
  done       boolean not null default false,
  updated_at timestamptz not null default now()
);

-- Discord bans → Minecraft bans. The bot queues a row when a linked member is banned or
-- unbanned; the plugin applies it (ban by UUID, kick if online) and sets done_at. Rows wait
-- while the server is down. The UUID is stored here because leaving Discord unlinks them.
create table if not exists frostbot.mc_bans (
  id         bigserial primary key,
  action     text not null check (action in ('ban', 'unban')),
  mc_uuid    text not null,
  mc_name    text,
  discord_id text not null,
  reason     text,
  created_at timestamptz not null default now(),
  done_at    timestamptz
);
create index if not exists mc_bans_pending_idx on frostbot.mc_bans (id) where done_at is null;

-- ===================== Frostonia chat bridge (replaces DiscordSRV) =====================
-- The Frostonia plugin (same server, same restricted login) and the bot relay #dcmc <-> game chat.

-- game -> Discord: chat, join/leave/first join, deaths, advancements, server start/stop.
-- The bot posts them through a webhook (player name + face) and marks them posted.
create table if not exists frostbot.mc_events (
  id         bigserial primary key,
  kind       text not null,          -- chat|join|first_join|leave|death|advancement|start|stop
  mc_uuid    text,
  mc_name    text,
  skin       text,                   -- skin texture id (face picture), null = by name
  text       text not null default '',
  created_at timestamptz not null default now(),
  posted_at  timestamptz
);
create index if not exists mc_events_pending_idx on frostbot.mc_events (id) where posted_at is null;

-- Discord -> game: messages from #dcmc, shown in game chat by the plugin
create table if not exists frostbot.mc_inbox (
  id           bigserial primary key,
  author       text not null,        -- display name
  role_name    text,                 -- top coloured role, if any
  role_color   text,                 -- '#rrggbb'
  reply_to     text,                 -- name of the person replied to
  text         text not null,
  created_at   timestamptz not null default now(),
  delivered_at timestamptz
);
create index if not exists mc_inbox_pending_idx on frostbot.mc_inbox (id) where delivered_at is null;

-- who is online, refreshed by the plugin every 15 s (a stale row = server down)
create table if not exists frostbot.mc_server (
  id         int primary key default 1 check (id = 1),
  online     text[] not null default '{}',
  max_players int,
  started_at timestamptz,
  updated_at timestamptz not null default now()
);

create or replace function frostbot.mc_bridge_notify() returns trigger language plpgsql as $$
begin
  perform pg_notify(tg_argv[0], new.id::text);
  return new;
end $$;
drop trigger if exists mc_events_notify on frostbot.mc_events;
create trigger mc_events_notify after insert on frostbot.mc_events
  for each row execute function frostbot.mc_bridge_notify('mc_events');
drop trigger if exists mc_inbox_notify on frostbot.mc_inbox;
create trigger mc_inbox_notify after insert on frostbot.mc_inbox
  for each row execute function frostbot.mc_bridge_notify('mc_inbox');
drop trigger if exists mc_console_notify on frostbot.mc_console;
create trigger mc_console_notify after insert on frostbot.mc_console
  for each row execute function frostbot.mc_bridge_notify('mc_console');
drop trigger if exists mc_bans_notify on frostbot.mc_bans;
create trigger mc_bans_notify after insert on frostbot.mc_bans
  for each row execute function frostbot.mc_bridge_notify('mc_bans');
drop trigger if exists mc_news_notify on frostbot.mc_news;
create trigger mc_news_notify after insert or update on frostbot.mc_news
  for each row execute function frostbot.mc_bridge_notify('mc_news');

-- links changed (new link, unlink, member left): the Frostonia plugin re-reads mc_links and
-- frees or locks players right away. Name refreshes on join don't count.
create or replace function frostbot.mc_links_notify() returns trigger language plpgsql as $$
begin
  perform pg_notify('mc_links', coalesce(new.mc_uuid, old.mc_uuid));
  return null;
end $$;
drop trigger if exists mc_links_notify on frostbot.mc_links;
create trigger mc_links_notify after insert or delete or update of mc_uuid, discord_id on frostbot.mc_links
  for each row execute function frostbot.mc_links_notify();

-- the plugin's restricted login (created with a password by scripts/mc-role.js)
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'matchbox_plugin') then
    grant usage on schema frostbot to matchbox_plugin;
    grant select on frostbot.mc_links to matchbox_plugin;
    grant select, insert, delete on frostbot.mc_link_codes to matchbox_plugin;
    grant select, insert, update, delete on frostbot.mc_games to matchbox_plugin;
    grant select, update on frostbot.mc_commands to matchbox_plugin;
    grant update (mc_name) on frostbot.mc_links to matchbox_plugin;   -- keep names current on join
    grant insert on frostbot.mc_events to matchbox_plugin;
    grant select, update (mc_name, done_at, ok, result) on frostbot.mc_console to matchbox_plugin;
    grant usage on sequence frostbot.mc_events_id_seq to matchbox_plugin;
    grant select, update on frostbot.mc_inbox to matchbox_plugin;
    grant select, insert, update on frostbot.mc_server to matchbox_plugin;
    grant select on frostbot.mc_news to matchbox_plugin;
    grant select, insert, update on frostbot.mc_stats to matchbox_plugin;
    grant select, update (done_at) on frostbot.mc_bans to matchbox_plugin;
  end if;
end $$;

-- LaTeX macros people save for `frst tex` / `frst calc` (`frst tex def \pder[2]{…}`), per user.
create table if not exists frostbot.tex_macros (
  user_id    text not null,
  name       text not null,
  nargs      integer not null default 0,
  opt        text,
  body       text not null,
  updated_at timestamptz not null default now(),
  primary key (user_id, name)
);

-- `frst asialock`: members whose messages get re-posted rewritten (style + typo level), until removed / expiry.
create table if not exists frostbot.speech_locks (
  guild_id   text not null,
  user_id    text not null,
  style      text not null default 'asia',
  level      integer not null default 2,
  locked_by  text,
  expires_at timestamptz,
  created_at timestamptz not null default now(),
  primary key (guild_id, user_id)
);

-- Messages from before the nuke, imported from Engauge (`scripts/import-engauge.js`):
-- prenuke = Engauge's total − what FrostBot had counted at import time (Engauge kept counting after).
create table if not exists frostbot.msg_prenuke (
  discord_id     text primary key,
  prenuke        integer not null default 0,
  engauge_total  integer not null,
  ours_at_import integer not null,
  imported_at    timestamptz not null default now()
);
-- People an admin took off the message leaderboard (`frst lb hide @user`). Their counts keep going.
create table if not exists frostbot.lb_hidden (
  discord_id text primary key,
  hidden_by  text,
  created_at timestamptz not null default now()
);

-- `frst sanction`: actions done outside the bot, written down with their proof. The pictures stay on
-- the bot's Discord message (`link`), not here.
create table if not exists frostbot.sanctions (
  id         bigserial primary key,
  guild_id   text not null,
  user_id    text,                -- null when only a username is known
  user_tag   text not null,
  action     text not null,
  reason     text not null,
  mod_id     text not null,
  link       text,
  created_at timestamptz not null default now()
);

-- `frst partner`: screenshots partners send of them posting us, for looking up later.
create table if not exists frostbot.partner_proofs (
  id         bigserial primary key,
  guild_id   text not null,
  sender_id  text not null,
  sender_tag text,
  server     text not null,
  mod_id     text not null,
  link       text,
  created_at timestamptz not null default now()
);

-- Activity per member, day and UTC hour (`frst activity`). Counts only, never message content.
create table if not exists frostbot.activity_hours (
  discord_id text not null,
  day        date not null,
  hour       smallint not null,
  msgs       integer not null default 0,
  reacts     integer not null default 0,
  voice      integer not null default 0,  -- minutes
  primary key (discord_id, day, hour)
);
create index if not exists activity_hours_day_idx on frostbot.activity_hours (day);

-- `frst nova`: the watchlist. `listed` = on the list; `chill` = known to be fine, never alert.
create table if not exists frostbot.watchlist (
  guild_id   text not null,
  user_id    text not null,
  listed     boolean not null default false,
  chill      boolean not null default false,
  note       text,
  added_by   text not null,
  added_at   timestamptz not null default now(),
  alerted_at timestamptz,
  primary key (guild_id, user_id)
);
