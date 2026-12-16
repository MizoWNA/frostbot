// Speech locks (`frst asialock`): while someone is locked, each message they send is deleted and
// re-posted through a webhook under their own name and avatar, rewritten in asia's style
// (features/asiafy.js) at the lock's intensity. Kept in memory, written through to Postgres.
import { ChannelType } from 'discord.js';
import { sql } from '../db.js';
import { asiafy } from './asiafy.js';
import { chatChannelId } from './mcchat.js';

const HOOK_NAME = 'FrostBot Lock';
const locks = new Map(); // `${guildId}:${userId}` → { guild_id, user_id, level, locked_by, expires_at }
const hooks = new Map(); // channel id → webhook
const key = (g, u) => `${g}:${u}`;

export async function initSpeechLocks() {
  locks.clear();
  for (const r of await sql`select * from frostbot.speech_locks`) locks.set(key(r.guild_id, r.user_id), r);
}

export const getLock = (guildId, userId) => {
  const l = locks.get(key(guildId, userId));
  if (l?.expires_at && new Date(l.expires_at) < new Date()) {
    unlock(guildId, userId).catch(() => {});
    return null;
  }
  return l ?? null;
};
export const listLocks = (guildId) => [...locks.values()].filter((l) => l.guild_id === guildId && getLock(guildId, l.user_id));

export async function lock(guildId, userId, level, by, expiresAt) {
  const row = { guild_id: guildId, user_id: userId, style: 'asia', level, locked_by: by, expires_at: expiresAt };
  await sql`insert into frostbot.speech_locks ${sql(row)}
    on conflict (guild_id, user_id) do update set level = excluded.level, locked_by = excluded.locked_by, expires_at = excluded.expires_at`;
  locks.set(key(guildId, userId), row);
}

export async function unlock(guildId, userId) {
  locks.delete(key(guildId, userId));
  const rows = await sql`delete from frostbot.speech_locks where guild_id = ${guildId} and user_id = ${userId} returning user_id`;
  return rows.length > 0;
}

/** Our webhook in a channel (threads post through their parent's). */
async function hookFor(channel) {
  const parent = channel.isThread() ? channel.parent : channel;
  if (!parent?.fetchWebhooks) return null;
  if (hooks.has(parent.id)) return hooks.get(parent.id);
  const list = await parent.fetchWebhooks();
  const wh = list.find((h) => h.owner?.id === channel.client.user.id && h.name === HOOK_NAME && h.token)
    ?? (await parent.createWebhook({ name: HOOK_NAME, reason: 'asialock' }));
  hooks.set(parent.id, wh);
  return wh;
}

// Discord refuses webhook names containing "discord" or "clyde".
const hookName = (n) => (n || 'someone').replace(/discord/gi, 'Dc').replace(/clyde/gi, 'Clyd3').slice(0, 80);
const SKIP_TYPES = new Set([ChannelType.GuildForum, ChannelType.GuildMedia]);

/** Message hook: rewrites a locked member's message. Returns true if it took the message. */
export async function onLockedMessage(msg, prefix) {
  if (!msg.guild || msg.author.bot || msg.webhookId || msg.system) return false;
  const l = getLock(msg.guild.id, msg.author.id);
  if (!l || !msg.content) return false;
  // Commands still work, and stickers/polls can't be re-posted.
  if (msg.content.toLowerCase().startsWith(prefix.toLowerCase()) || msg.stickers.size || msg.poll) return false;
  if (msg.channelId === chatChannelId() || SKIP_TYPES.has(msg.channel.type)) return false;
  try {
    const wh = await hookFor(msg.channel);
    if (!wh) return false;
    let head = '';
    if (msg.reference?.messageId) {
      const ref = await msg.fetchReference().catch(() => null);
      if (ref) head = `-# ↪ [replying to ${ref.member?.displayName ?? ref.author.displayName ?? ref.author.username}](${ref.url})\n`;
    }
    const files = msg.attachments.size && [...msg.attachments.values()].reduce((s, a) => s + a.size, 0) < 8 * 1024 * 1024
      ? [...msg.attachments.values()].map((a) => ({ attachment: a.url, name: a.name }))
      : [];
    await wh.send({
      content: (head + asiafy(msg.content, l.level)).slice(0, 2000),
      username: hookName(msg.member?.displayName ?? msg.author.displayName),
      avatarURL: (msg.member ?? msg.author).displayAvatarURL({ size: 256 }),
      files,
      threadId: msg.channel.isThread() ? msg.channel.id : undefined,
      allowedMentions: { users: [...msg.mentions.users.keys()].slice(0, 10), roles: [], parse: [] },
    });
    await msg.delete().catch(() => {});
    return true;
  } catch (e) {
    if (e.code === 10015) hooks.delete((msg.channel.isThread() ? msg.channel.parentId : msg.channelId)); // webhook deleted
    console.error('[asialock]', e.message);
    return false;
  }
}
