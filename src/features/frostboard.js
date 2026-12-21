// The Frost leaderboard (Discord messages + Minecraft chat), `mc profile` data, playtime roles
// and Discord → Minecraft ban sync. Message counts are buffered in memory and written every
// 30 s; only per-day counts are stored, never message content.
import { ChannelType, PermissionFlagsBits, SnowflakeUtil } from 'discord.js';
import { sql } from '../db.js';
import { MAIN_GUILD_ID } from '../config.js';
import { getSetting, setSetting } from '../settings.js';
import { markActive } from './activity.js';

// ---------------------------------------------------------------- message counting

const pending = new Map(); // discord_id → { discord, mc }

function bump(discordId, field) {
  const row = pending.get(discordId) ?? { discord: 0, mc: 0 };
  row[field]++;
  pending.set(discordId, row);
}

/** Every real member message in the main server counts (not bots or webhooks). */
export function countDiscordMessage(msg) {
  if (msg.guild?.id !== MAIN_GUILD_ID || msg.author.bot || msg.webhookId || msg.system) return;
  bump(msg.author.id, 'discord');
  markActive(msg.author.id, 'msgs');
}

let linkByUuid = new Map();
let linksAt = 0;

/** A Minecraft chat line from `mcUuid` counts for their linked Discord account. */
export async function countMcChat(mcUuid) {
  if (!mcUuid) return;
  if (Date.now() - linksAt > 60_000) {
    const rows = await sql`select mc_uuid, discord_id from frostbot.mc_links`;
    linkByUuid = new Map(rows.map((r) => [r.mc_uuid.toLowerCase(), r.discord_id]));
    linksAt = Date.now();
  }
  const id = linkByUuid.get(mcUuid.toLowerCase());
  if (id) {
    bump(id, 'mc');
    markActive(id, 'msgs');
  }
}

async function flushCounts() {
  if (!pending.size) return;
  const rows = [...pending].map(([discord_id, c]) => ({ discord_id, discord: c.discord, mc: c.mc }));
  pending.clear();
  try {
    await sql`
      insert into frostbot.msg_counts (discord_id, day, discord, mc)
      select discord_id, (now() at time zone 'utc')::date, discord, mc
      from jsonb_to_recordset(${sql.json(rows)}) as t(discord_id text, discord int, mc int)
      on conflict (discord_id, day) do update set discord = msg_counts.discord + excluded.discord, mc = msg_counts.mc + excluded.mc`;
  } catch (e) {
    console.error('[frostboard] flush', e.message);
    for (const r of rows) { // keep them for the next try
      const p = pending.get(r.discord_id) ?? { discord: 0, mc: 0 };
      pending.set(r.discord_id, { discord: p.discord + r.discord, mc: p.mc + r.mc });
    }
  }
}

// ---------------------------------------------------------------- leaderboard & profile

const SINCE = {
  today: sql`(now() at time zone 'utc')::date`,
  week: sql`(now() at time zone 'utc')::date - 6`,
  all: sql`'-infinity'::date`,
};

/**
 * Top members by messages (Discord + Minecraft) for 'today' | 'week' | 'all'. All-time also adds
 * the messages from before the nuke (imported from Engauge). Hidden members are left out.
 */
export const messageBoard = (period = 'all', limit = 10, { prenuke = true } = {}) => sql`
  with c as (
    select discord_id, sum(discord)::int as discord, sum(mc)::int as mc
    from frostbot.msg_counts where day >= ${SINCE[period] ?? SINCE.all} group by discord_id
  ), p as (
    select discord_id, prenuke from frostbot.msg_prenuke where ${period === 'all' && prenuke} and prenuke > 0
  )
  select coalesce(c.discord_id, p.discord_id) as discord_id, coalesce(c.discord, 0) as discord, coalesce(c.mc, 0) as mc,
         coalesce(p.prenuke, 0) as prenuke, (coalesce(c.discord, 0) + coalesce(c.mc, 0) + coalesce(p.prenuke, 0))::int as total
  from c full join p on p.discord_id = c.discord_id
  where coalesce(c.discord_id, p.discord_id) not in (select discord_id from frostbot.lb_hidden)
  order by total desc limit ${limit}`;

// ---------------------------------------------------------------- hiding people from the board

export const hideFromBoard = (id, by) => sql`insert into frostbot.lb_hidden (discord_id, hidden_by) values (${id}, ${by}) on conflict do nothing returning discord_id`;
export const unhideFromBoard = (id) => sql`delete from frostbot.lb_hidden where discord_id = ${id} returning discord_id`;
export const hiddenFromBoard = () => sql`select discord_id, hidden_by, created_at from frostbot.lb_hidden order by created_at`;

// ---------------------------------------------------------------- messages from before the nuke (Engauge)

/**
 * Imports Engauge's message counts. Engauge stayed in the server through the nuke and kept
 * counting, so what it has on top of what we counted is what the nuke wiped:
 * prenuke = Engauge total − our Discord count now (never below 0), fixed at import time.
 */
export async function importEngauge(guildId, token, log = () => {}) {
  const base = 'https://engau.ge/api/v1';
  const get = async (path) => {
    for (const auth of [`Bearer ${token}`, token]) {
      for (;;) {
        const r = await fetch(`${base}${path}`, { headers: { Authorization: auth, Accept: 'application/json' } });
        if (r.status === 429) { await new Promise((s) => setTimeout(s, Number(r.headers.get('retry-after') ?? 2) * 1000)); continue; }
        if (r.status === 401 || r.status === 403) break; // try the other auth style
        if (!r.ok) throw new Error(`Engauge ${r.status}: ${(await r.text()).slice(0, 200)}`);
        return r.json();
      }
    }
    throw new Error('Engauge refused the token (401/403). Make a new one on the Developer page of the server dashboard.');
  };
  const counts = new Map();
  for (let start = 0; ; start += 50) {
    const page = await get(`/servers/${guildId}/members?order=messages&direction=desc&start=${start}&limit=50`);
    const list = Array.isArray(page) ? page : page.members ?? page.data ?? [];
    for (const m of list) {
      const id = String(m.id ?? m.userId ?? m.user?.id ?? '');
      const n = Number(m.messages ?? m.messageCount ?? 0);
      if (/^\d{17,20}$/.test(id) && n > 0) counts.set(id, n);
    }
    log(`${counts.size} members read`);
    if (list.length < 50 || list.every((m) => !Number(m.messages ?? m.messageCount ?? 0))) break;
  }
  if (!counts.size) throw new Error('Engauge returned no message counts.');
  return importTotals(counts);
}

/**
 * Stores pre-nuke counts from another bot's all-time totals (Map user id → total). That bot kept
 * counting after the nuke, so prenuke = its total − what we counted (never below 0), fixed now.
 */
export async function importTotals(counts) {
  const ours = new Map((await sql`select discord_id, sum(discord)::int as n from frostbot.msg_counts group by discord_id`).map((r) => [r.discord_id, r.n]));
  const rows = [...counts].map(([discord_id, total]) => ({
    discord_id, engauge_total: total, ours_at_import: ours.get(discord_id) ?? 0, prenuke: Math.max(0, total - (ours.get(discord_id) ?? 0)),
  }));
  await sql`insert into frostbot.msg_prenuke ${sql(rows, 'discord_id', 'engauge_total', 'ours_at_import', 'prenuke')}
    on conflict (discord_id) do update set engauge_total = excluded.engauge_total, ours_at_import = excluded.ours_at_import,
      prenuke = excluded.prenuke, imported_at = now()`;
  return { members: rows.length, prenuke: rows.reduce((s, r) => s + r.prenuke, 0), engauge: rows.reduce((s, r) => s + r.engauge_total, 0) };
}

/** Top linked players by playtime. */
export const playtimeBoard = (limit = 10) => sql`
  select l.discord_id, s.mc_name, s.play_ticks from frostbot.mc_stats s
  join frostbot.mc_links l on lower(l.mc_uuid) = lower(s.mc_uuid)
  order by s.play_ticks desc limit ${limit}`;

/** Everything `mc profile` shows, by Discord id or Minecraft name. Null if not found. */
export async function profile({ discordId, mcName }) {
  const [p] = discordId
    ? await sql`select l.discord_id, l.mc_uuid, coalesce(s.mc_name, l.mc_name) as mc_name, s.skin, s.play_ticks, s.deaths,
                       s.player_kills, s.mob_kills, s.last_seen
                from frostbot.mc_links l left join frostbot.mc_stats s on lower(s.mc_uuid) = lower(l.mc_uuid)
                where l.discord_id = ${discordId}`
    : await sql`select l.discord_id, s.mc_uuid, s.mc_name, s.skin, s.play_ticks, s.deaths, s.player_kills, s.mob_kills, s.last_seen
                from frostbot.mc_stats s left join frostbot.mc_links l on lower(l.mc_uuid) = lower(s.mc_uuid)
                where lower(s.mc_name) = lower(${mcName}) limit 1`;
  if (!p) return null;
  if (p.discord_id) {
    const [m] = await sql`select coalesce(sum(discord), 0)::int as discord, coalesce(sum(mc), 0)::int as mc,
                            (select coalesce(max(prenuke), 0)::int from frostbot.msg_prenuke where discord_id = ${p.discord_id}) as prenuke
                          from frostbot.msg_counts where discord_id = ${p.discord_id}`;
    Object.assign(p, { msgs_discord: m.discord, msgs_mc: m.mc, msgs_prenuke: m.prenuke });
  }
  return p;
}

// ---------------------------------------------------------------- playtime roles

/** [{ hours, roleId }] from the `mc_playtime_roles` setting ("10:roleId,50:roleId"), lowest first. */
export function playtimeRoles() {
  return (getSetting(MAIN_GUILD_ID, 'mc_playtime_roles') ?? '')
    .split(',').map((p) => p.split(':')).filter(([h, id]) => Number(h) > 0 && /^\d+$/.test(id ?? ''))
    .map(([h, id]) => ({ hours: Number(h), roleId: id })).sort((a, b) => a.hours - b.hours);
}

export const encodePlaytimeRoles = (list) => list.map((r) => `${r.hours}:${r.roleId}`).join(',') || null;

/** Gives every linked member the playtime roles they've reached (never takes any away). */
export async function syncPlaytimeRoles(guild) {
  const tiers = playtimeRoles().filter((t) => guild.roles.cache.has(t.roleId));
  if (!tiers.length) return 0;
  const rows = await sql`select l.discord_id, s.play_ticks from frostbot.mc_links l
                         join frostbot.mc_stats s on lower(s.mc_uuid) = lower(l.mc_uuid)
                         where s.play_ticks >= ${tiers[0].hours * 72_000}`;
  let given = 0;
  for (const r of rows) {
    const hours = Number(r.play_ticks) / 72_000;
    const want = tiers.filter((t) => hours >= t.hours).map((t) => t.roleId);
    const member = guild.members.cache.get(r.discord_id) ?? (await guild.members.fetch(r.discord_id).catch(() => null));
    if (!member) continue;
    const missing = want.filter((id) => !member.roles.cache.has(id));
    if (!missing.length) continue;
    await member.roles.add(missing, 'Minecraft playtime').then(() => (given += missing.length)).catch((e) => console.error('[playtime roles]', e.message));
  }
  return given;
}

// ---------------------------------------------------------------- ban sync

/** Queues a Minecraft ban for a member's linked account (if any). Returns the player name or null. */
export async function queueMcBan(discordId, reason) {
  const [l] = await sql`select mc_uuid, mc_name from frostbot.mc_links where discord_id = ${discordId}`;
  if (!l) return null;
  const [dup] = await sql`select 1 from frostbot.mc_bans where discord_id = ${discordId} and action = 'ban'
                          and created_at > now() - interval '1 minute'`;
  if (!dup) {
    await sql`insert into frostbot.mc_bans (action, mc_uuid, mc_name, discord_id, reason)
              values ('ban', ${l.mc_uuid}, ${l.mc_name}, ${discordId}, ${reason?.slice(0, 200) ?? null})`;
  }
  return l.mc_name;
}

/** Lifts the Minecraft ban that came from a Discord ban. Returns the player name or null. */
export async function queueMcUnban(discordId) {
  const [b] = await sql`select mc_uuid, mc_name from frostbot.mc_bans where discord_id = ${discordId} and action = 'ban'
                        order by id desc limit 1`;
  if (!b) return null;
  await sql`insert into frostbot.mc_bans (action, mc_uuid, mc_name, discord_id) values ('unban', ${b.mc_uuid}, ${b.mc_name}, ${discordId})`;
  return b.mc_name;
}

// ---------------------------------------------------------------- backfill of old messages

// Counts every message older than `msgcount_since` (when live counting started), channel by
// channel, newest page first. Each page's counts and the channel's cursor are saved in one
// transaction, so a restart resumes without counting anything twice. Minecraft chat from the
// past is counted from the bridge's webhook posts in #dcmc (ours "Name [MC]", DiscordSRV's
// "Name"), matched to linked accounts by player name.

const backfill = { running: false, stop: false, startedAt: 0 };
const BACKFILL_CONCURRENCY = 2;
const READABLE = [ChannelType.GuildText, ChannelType.GuildAnnouncement, ChannelType.GuildVoice, ChannelType.GuildStageVoice,
  ChannelType.PublicThread, ChannelType.AnnouncementThread];

const since = () => getSetting(MAIN_GUILD_ID, 'msgcount_since');

async function backfillTargets(guild) {
  const me = guild.members.me;
  const canRead = (ch) => ch.permissionsFor(me)?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ReadMessageHistory]);
  const out = new Map();
  for (const ch of guild.channels.cache.values()) if (READABLE.includes(ch.type) && canRead(ch)) out.set(ch.id, ch);
  const active = await guild.channels.fetchActiveThreads().catch(() => null);
  for (const t of active?.threads.values() ?? []) if (canRead(t)) out.set(t.id, t);
  for (const ch of guild.channels.cache.values()) {
    if (![ChannelType.GuildText, ChannelType.GuildAnnouncement, ChannelType.GuildForum].includes(ch.type) || !canRead(ch)) continue;
    let before;
    for (let i = 0; i < 50; i++) { // archived public threads, 100 at a time
      const page = await ch.threads.fetchArchived({ type: 'public', before, limit: 100 }).catch(() => null);
      if (!page?.threads.size) break;
      for (const t of page.threads.values()) out.set(t.id, t);
      if (!page.hasMore) break;
      before = page.threads.last().id;
    }
  }
  return [...out.values()];
}

async function mcNameMap() {
  const rows = await sql`select l.discord_id, l.mc_name, s.mc_name as stats_name from frostbot.mc_links l
                         left join frostbot.mc_stats s on lower(s.mc_uuid) = lower(l.mc_uuid)`;
  const map = new Map();
  for (const r of rows) for (const n of [r.mc_name, r.stats_name]) if (n) map.set(n.toLowerCase(), r.discord_id);
  return map;
}

async function backfillChannel(ch, cutoff, names, mcChannelId) {
  const [state] = await sql`select before_id, done from frostbot.msg_backfill where channel_id = ${ch.id}`;
  if (state?.done) return;
  let before = state?.before_id ?? cutoff;
  for (;;) {
    if (backfill.stop) return;
    const page = await ch.messages.fetch({ limit: 100, before, cache: false }).catch((e) => (e.status === 403 || e.status === 404 ? null : Promise.reject(e)));
    if (!page) break; // no access any more
    const counts = new Map(); // `${id}|${day}` → { discord_id, day, discord, mc }
    for (const m of page.values()) {
      let id = null;
      let field = 'discord';
      if (!m.author.bot && !m.webhookId && !m.system) {
        id = m.author.id;
      } else if (m.webhookId && ch.id === mcChannelId && m.content && !m.embeds.length) {
        id = names.get(m.author.username.replace(/ \[MC\]$/, '').trim().toLowerCase()) ?? null;
        field = 'mc';
      }
      if (!id) continue;
      const day = new Date(m.createdTimestamp).toISOString().slice(0, 10);
      const k = `${id}|${day}`;
      const c = counts.get(k) ?? { discord_id: id, day, discord: 0, mc: 0 };
      c[field]++;
      counts.set(k, c);
    }
    const last = page.size ? page.last().id : before;
    const done = page.size < 100;
    await sql.begin(async (tx) => {
      if (counts.size) {
        await tx`insert into frostbot.msg_counts (discord_id, day, discord, mc)
                 select discord_id, day::date, discord, mc
                 from jsonb_to_recordset(${tx.json([...counts.values()])}) as t(discord_id text, day text, discord int, mc int)
                 on conflict (discord_id, day) do update set discord = msg_counts.discord + excluded.discord, mc = msg_counts.mc + excluded.mc`;
      }
      await tx`insert into frostbot.msg_backfill (channel_id, name, before_id, counted, done, updated_at)
               values (${ch.id}, ${ch.name}, ${last}, ${page.size}, ${done}, now())
               on conflict (channel_id) do update set name = excluded.name, before_id = excluded.before_id,
                 counted = msg_backfill.counted + excluded.counted, done = excluded.done, updated_at = now()`;
    });
    if (done) return;
    before = last;
  }
  await sql`insert into frostbot.msg_backfill (channel_id, name, done) values (${ch.id}, ${ch.name}, true)
            on conflict (channel_id) do update set done = true, updated_at = now()`;
}

/** Starts (or resumes) counting old messages. Returns false if it's already running. */
export async function startBackfill(guild) {
  if (backfill.running) return false;
  backfill.running = true;
  backfill.stop = false;
  backfill.startedAt = Date.now();
  await setSetting(MAIN_GUILD_ID, 'msgcount_backfill', 'running');
  (async () => {
    const cutoff = since();
    if (!cutoff) throw new Error('msgcount_since is not set yet');
    const names = await mcNameMap();
    const mcChannelId = getSetting(MAIN_GUILD_ID, 'mc_chat_channel');
    const queue = await backfillTargets(guild);
    const worker = async () => {
      while (queue.length && !backfill.stop) {
        const ch = queue.shift();
        await backfillChannel(ch, cutoff, names, mcChannelId).catch((e) => console.error(`[backfill] #${ch.name}:`, e.message));
      }
    };
    await Promise.all(Array.from({ length: BACKFILL_CONCURRENCY }, worker));
    if (!backfill.stop) {
      await setSetting(MAIN_GUILD_ID, 'msgcount_backfill', 'done');
      console.log('[backfill] old messages counted');
    }
  })().catch((e) => console.error('[backfill]', e.message)).finally(() => { backfill.running = false; });
  return true;
}

export async function backfillStatus() {
  const [t] = await sql`select count(*)::int as channels, count(*) filter (where done)::int as done, coalesce(sum(counted), 0)::int as counted
                        from frostbot.msg_backfill`;
  return { ...t, running: backfill.running, state: getSetting(MAIN_GUILD_ID, 'msgcount_backfill') };
}

export function stopBackfill() {
  backfill.stop = true;
}

// ---------------------------------------------------------------- startup

export function initFrostboard(client) {
  // Live counting starts now; the backfill only counts messages from before this moment.
  if (!since()) setSetting(MAIN_GUILD_ID, 'msgcount_since', SnowflakeUtil.generate({ timestamp: Date.now() }).toString()).catch(() => {});
  setTimeout(() => {
    const guild = client.guilds.cache.get(MAIN_GUILD_ID);
    const state = getSetting(MAIN_GUILD_ID, 'msgcount_backfill');
    // First run: start counting old messages by itself; after a restart, pick up where it left off.
    if (guild && state !== 'done') startBackfill(guild).catch((e) => console.error('[backfill]', e.message));
  }, 30_000).unref();

  setInterval(() => flushCounts(), 30_000).unref();
  const roles = async () => {
    const guild = client.guilds.cache.get(MAIN_GUILD_ID);
    if (guild) await syncPlaytimeRoles(guild).catch((e) => console.error('[playtime roles]', e.message));
  };
  setTimeout(roles, 60_000).unref();
  setInterval(roles, 10 * 60_000).unref();
}

export const flushMessageCounts = flushCounts;

/**
 * Keeps the first `n` rows whose member is still in the server (unless `everyone`): people who
 * left or were banned drop off the board but keep their counts.
 */
export async function inServer(guild, rows, everyone, n = Infinity) {
  if (everyone) return rows.slice(0, n);
  const missing = rows.map((r) => r.discord_id).filter((id) => !guild.members.cache.has(id));
  for (let i = 0; i < missing.length; i += 100) {
    await guild.members.fetch({ user: missing.slice(i, i + 100) }).catch(() => null);
  }
  return rows.filter((r) => guild.members.cache.has(r.discord_id)).slice(0, n);
}

/** One member's message stats for the profile card: totals, all-time rank and the last 30 days. The rank counts the same people as `frst lb` (current members only). */
export async function memberStats(discordId, guild) {
  const all = await messageBoard('all', 100_000);
  const board = guild ? await inServer(guild, all, false) : all;
  const idx = board.findIndex((r) => r.discord_id === discordId);
  const mine = idx >= 0 ? board[idx] : null;
  const [w] = await sql`select coalesce(sum(discord + mc) filter (where day >= (now() at time zone 'utc')::date - 6), 0)::int as week,
                               coalesce(sum(discord + mc) filter (where day = (now() at time zone 'utc')::date), 0)::int as today
                        from frostbot.msg_counts where discord_id = ${discordId}`;
  const days = await sql`select day::text as day, (discord + mc)::int as n from frostbot.msg_counts
                         where discord_id = ${discordId} and day >= (now() at time zone 'utc')::date - 29 order by day`;
  const byDay = new Map(days.map((d) => [d.day, d.n]));
  const last30 = Array.from({ length: 30 }, (_, i) => {
    const d = new Date(Date.now() - (29 - i) * 86_400_000).toISOString().slice(0, 10);
    return byDay.get(d) ?? 0;
  });
  return {
    total: mine?.total ?? 0, prenuke: mine?.prenuke ?? 0, rank: idx >= 0 ? idx + 1 : null, ranked: board.length,
    week: w.week, today: w.today, last30,
  };
}
