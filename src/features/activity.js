// Who is actually around. Activity is counted per member, day and UTC hour: messages (Discord and
// Minecraft chat), reactions, and time in voice. Counts only, never content. Days also come from
// msg_counts, which goes back much further than the hourly rows.
import { sql } from '../db.js';
import { MAIN_GUILD_ID } from '../config.js';

const pending = new Map(); // "id|day|hour" → { discord_id, day, hour, msgs, reacts, voice }
const VOICE_EVERY_MIN = 5;
export const WINDOW = 30;

/** field: 'msgs' | 'reacts' | 'voice' (minutes). */
export function markActive(discordId, field, n = 1, at = new Date()) {
  const day = at.toISOString().slice(0, 10);
  const hour = at.getUTCHours();
  const key = `${discordId}|${day}|${hour}`;
  const row = pending.get(key) ?? { discord_id: discordId, day, hour, msgs: 0, reacts: 0, voice: 0 };
  row[field] += n;
  pending.set(key, row);
}

export async function flushActivity() {
  if (!pending.size) return;
  const rows = [...pending.values()];
  pending.clear();
  try {
    await sql`
      insert into frostbot.activity_hours (discord_id, day, hour, msgs, reacts, voice)
      select discord_id, day::date, hour, msgs, reacts, voice
      from jsonb_to_recordset(${sql.json(rows)}) as t(discord_id text, day text, hour smallint, msgs int, reacts int, voice int)
      on conflict (discord_id, day, hour) do update set msgs = activity_hours.msgs + excluded.msgs,
        reacts = activity_hours.reacts + excluded.reacts, voice = activity_hours.voice + excluded.voice`;
  } catch (e) {
    console.error('[activity] flush', e.message);
    for (const r of rows) for (const f of ['msgs', 'reacts', 'voice']) { // keep them for the next try
      if (r[f]) markActive(r.discord_id, f, r[f], new Date(`${r.day}T${String(r.hour).padStart(2, '0')}:00:00Z`));
    }
  }
}

export function onReaction(reaction, user) {
  if (reaction.message.guildId === MAIN_GUILD_ID && !user.bot) markActive(user.id, 'reacts');
}

/** People sitting in voice. Deafened members and the AFK channel don't count. */
function sampleVoice(client) {
  const guild = client.guilds.cache.get(MAIN_GUILD_ID);
  for (const v of guild?.voiceStates.cache.values() ?? []) {
    if (v.channelId && v.channelId !== guild.afkChannelId && !v.deaf && v.member && !v.member.user.bot) markActive(v.id, 'voice', VOICE_EVERY_MIN);
  }
}

export function initActivity(client) {
  setInterval(() => sampleVoice(client), VOICE_EVERY_MIN * 60_000).unref();
  setInterval(() => flushActivity(), 30_000).unref();
}

/** Status from days around in the last 30. Newer members are judged on the days they've had. */
export function statusOf(days, joinedAt) {
  const had = joinedAt ? Math.max(1, Math.ceil((Date.now() - joinedAt) / 86_400_000)) : WINDOW;
  if (had < 7) return 'New';
  if (!days) return 'Inactive';
  const scaled = (days * WINDOW) / Math.min(WINDOW, had);
  return scaled >= 12 ? 'Active' : scaled >= 4 ? 'Casual' : 'Quiet';
}

const since = () => sql`(now() at time zone 'utc')::date - ${WINDOW - 1}::int`;

/** discord_id → { days (in the window), last (Date, to the day or hour) } for everyone ever counted. */
export async function everyone() {
  const rows = await sql`
    with d as (
      select discord_id, day, null::smallint as hour from frostbot.msg_counts where discord + mc > 0
      union all select discord_id, day, hour from frostbot.activity_hours
    )
    select discord_id, count(distinct day) filter (where day >= ${since()})::int as days,
           max(day + make_interval(hours => coalesce(hour, 0)))::text as last
    from d group by discord_id`;
  return new Map(rows.map((r) => [r.discord_id, { days: r.days, last: new Date(r.last.replace(' ', 'T') + 'Z') }]));
}

export async function memberActivity(discordId) {
  const perDay = await sql`
    select day::text as day, max(n)::int as n from (
      select day, discord + mc as n from frostbot.msg_counts where discord_id = ${discordId} and day >= ${since()} and discord + mc > 0
      union all select day, sum(msgs)::int from frostbot.activity_hours where discord_id = ${discordId} and day >= ${since()} group by day
    ) x group by day`;
  const hours = await sql`
    select hour, count(distinct day)::int as days from frostbot.activity_hours
    where discord_id = ${discordId} and day >= ${since()} group by hour`;
  const [sums] = await sql`
    select coalesce(sum(reacts), 0)::int as reacts, coalesce(sum(voice), 0)::int as voice
    from frostbot.activity_hours where discord_id = ${discordId} and day >= ${since()}`;
  const [last] = await sql`
    select max(t)::text as t from (
      select max(day)::timestamp as t from frostbot.msg_counts where discord_id = ${discordId} and discord + mc > 0
      union all select max(day + make_interval(hours => hour)) from frostbot.activity_hours where discord_id = ${discordId}
    ) x`;
  const byDay = new Map(perDay.map((r) => [r.day, r.n]));
  const calendar = Array.from({ length: WINDOW }, (_, i) => {
    const date = new Date(Date.now() - (WINDOW - 1 - i) * 86_400_000);
    const day = date.toISOString().slice(0, 10);
    return { date, around: byDay.has(day), msgs: byDay.get(day) ?? 0 };
  });
  return {
    calendar,
    days: calendar.filter((d) => d.around).length,
    msgs: calendar.reduce((a, d) => a + d.msgs, 0),
    hours: Array.from({ length: 24 }, (_, h) => hours.find((r) => r.hour === h)?.days ?? 0),
    ...sums,
    last: last.t ? new Date(last.t.replace(' ', 'T') + 'Z') : null,
  };
}
