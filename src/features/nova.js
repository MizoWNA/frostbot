// The watchlist behind `frst nova`: user ids collected by hand, matched against who joins.
// Nothing here reads other servers.
import { sql } from '../db.js';
import { getSetting } from '../settings.js';
import { embed, modlog, truncate } from '../util.js';
import { PREFIX } from '../config.js';

export const entry = async (g, u) => (await sql`select * from frostbot.watchlist where guild_id = ${g} and user_id = ${u}`)[0] ?? null;
export const listed = (g) => sql`select * from frostbot.watchlist where guild_id = ${g} and listed order by added_at desc`;
export const chilled = (g) => sql`select * from frostbot.watchlist where guild_id = ${g} and chill order by added_at desc`;

export const add = (g, u, note, by) => sql`
  insert into frostbot.watchlist (guild_id, user_id, listed, note, added_by) values (${g}, ${u}, true, ${note}, ${by})
  on conflict (guild_id, user_id) do update set listed = true, note = coalesce(excluded.note, frostbot.watchlist.note)`;

export async function remove(g, u) {
  const { count } = await sql`update frostbot.watchlist set listed = false, alerted_at = null where guild_id = ${g} and user_id = ${u} and listed`;
  await sql`delete from frostbot.watchlist where guild_id = ${g} and user_id = ${u} and not listed and not chill`;
  return count > 0;
}

export async function setChill(g, u, on, by) {
  if (on) {
    await sql`insert into frostbot.watchlist (guild_id, user_id, chill, added_by) values (${g}, ${u}, true, ${by})
      on conflict (guild_id, user_id) do update set chill = true`;
    return true;
  }
  const { count } = await sql`update frostbot.watchlist set chill = false, alerted_at = null where guild_id = ${g} and user_id = ${u} and chill`;
  await sql`delete from frostbot.watchlist where guild_id = ${g} and user_id = ${u} and not listed and not chill`;
  return count > 0;
}

/** Post in the nova channel (`nova channel`), else the mod log. Returns the message, or null. */
async function post(guild, e) {
  const ch = guild.channels.cache.get(getSetting(guild.id, 'nova_channel'));
  if (!ch?.isTextBased()) return modlog(guild, e);
  return ch.send({ embeds: [e], allowedMentions: { parse: [] } }).catch(() => null);
}

export async function alert(member, row, how) {
  const g = member.guild;
  const sent = await post(g, embed('bad', [
    `${member} \`${member.user.tag}\` (\`${member.id}\`) ${how}.`,
    row.note && `**Note:** ${truncate(row.note, 500)}`,
    `-# Known to be fine? \`${PREFIX} nova chill ${member.id}\``,
  ].filter(Boolean).join('\n'), '👁️ On the watchlist'));
  // Only counts as alerted if it was really posted, so a missing channel doesn't swallow it.
  if (sent) await sql`update frostbot.watchlist set alerted_at = now() where guild_id = ${g.id} and user_id = ${member.id}`;
}

export async function onJoin(member) {
  const row = await entry(member.guild.id, member.id);
  if (row?.listed && !row.chill) await alert(member, row, 'just joined');
}

/** At startup: flag listed members nobody has been told about (joined while the bot was off). */
export async function sweep(guild) {
  for (const row of await listed(guild.id)) {
    const member = guild.members.cache.get(row.user_id);
    if (member?.user.bot) await remove(guild.id, row.user_id);
    else if (member && !row.chill && !row.alerted_at) await alert(member, row, 'is in the server');
  }
}
