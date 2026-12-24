// Two spam checks. Trap channel: anyone below mod who posts in it gets timed out.
// Hacked-account detector: one person sending the same link or file to several channels within seconds.
import { getBool, getSetting } from '../settings.js';
import { isMod } from '../perms.js';
import { embed, modlog } from '../util.js';
import { MAIN_GUILD_ID } from '../config.js';

export const WINDOW_MS = 30_000;
export const CHANNELS = 3;
const TIMEOUT_MS = 24 * 3_600_000;

const recent = new Map(); // userId → [{ t, key, msg }]
const caught = new Map(); // userId → when (later messages of the same burst get deleted too)

/** What makes two messages "the same spam": their links and files. Plain text returns null. */
export function fingerprint(msg) {
  const links = msg.content.match(/https?:\/\/[^\s<>]+/gi) ?? [];
  const files = [...msg.attachments.values()].map((a) => `${a.name}:${a.size}`);
  return links.length || files.length ? [...links, ...files].sort().join('|') : null;
}

async function act(member, msgs, why) {
  caught.set(member.id, Date.now());
  const timedOut = await member.timeout(TIMEOUT_MS, why).then(() => true, () => false);
  let deleted = 0;
  for (const m of msgs) await m.delete().then(() => deleted++, () => {});
  if (timedOut) await member.send(`You were timed out in **${member.guild.name}**: ${why}. If your account was hacked, change your password, then message a mod.`).catch(() => {});
  await modlog(member.guild, embed('bad', [
    `${member} (\`${member.id}\`): ${why}.`,
    timedOut ? 'Timed out for 24h.' : "**Couldn't time them out** (is my role below theirs?). Deal with them by hand.",
    `Deleted ${deleted} of ${msgs.length} message(s).`,
  ].join('\n'), '🪤 Spam caught'));
}

export async function guardMessage(msg) {
  if (msg.guild?.id !== MAIN_GUILD_ID || msg.author.bot || msg.webhookId || msg.system) return;
  const trapped = getSetting(msg.guild.id, 'trap_channel') === msg.channelId;
  const key = getBool(msg.guild.id, 'hackguard') ? fingerprint(msg) : null;
  if (!trapped && !key) return;
  const member = msg.member ?? (await msg.guild.members.fetch(msg.author.id).catch(() => null));
  if (!member || isMod(member)) return;

  const now = Date.now();
  if (now - (caught.get(member.id) ?? 0) < WINDOW_MS) return void (await msg.delete().catch(() => {}));
  if (trapped) return act(member, [msg], 'posted in the trap channel');

  for (const [id, list] of recent) if (now - list.at(-1).t >= WINDOW_MS) recent.delete(id);
  const list = [...(recent.get(member.id) ?? []).filter((e) => now - e.t < WINDOW_MS), { t: now, key, msg }];
  recent.set(member.id, list);
  const same = list.filter((e) => e.key === key);
  if (new Set(same.map((e) => e.msg.channelId)).size < CHANNELS) return;
  recent.delete(member.id);
  await act(member, same.map((e) => e.msg), 'sent the same link or file to several channels at once');
}
