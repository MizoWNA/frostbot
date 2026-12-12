// `frst hof` / `frst hos`: reply to a message (or give its link) and it goes to the hall of fame
// or hall of shame as a quote card. Each message can only go into each hall once.
import { AttachmentBuilder, EmbedBuilder } from 'discord.js';
import { sql } from '../db.js';
import { reply } from '../util.js';
import { getSetting } from '../settings.js';
import { renderQuote, cleanText } from '../features/quotecard.js';

const HALLS = {
  fame: { key: 'hof_channel', names: ['halloffame', 'hof'], label: 'HALL OF FAME', title: '🏆 Hall of Fame', accent: '#f5c542', color: 0xf5c542 },
  shame: { key: 'hos_channel', names: ['hallofshame', 'hos'], label: 'HALL OF SHAME', title: '🤡 Hall of Shame', accent: '#ed4245', color: 0xed4245 },
};
const COOLDOWN_MS = 20_000;
const lastUse = new Map(); // user id → time

/** The hall's channel: the `hof_channel` / `hos_channel` setting, else a channel named like "hall-of-fame" or "hof". */
function hallChannel(guild, h) {
  const set = getSetting(guild.id, h.key);
  if (set) return guild.channels.cache.get(set) ?? null;
  const norm = (n) => n.toLowerCase().normalize('NFKD').replace(/[^a-z]/g, '');
  const text = guild.channels.cache.filter((c) => c.isTextBased() && !c.isThread() && !c.isVoiceBased());
  const words = (n) => n.toLowerCase().split(/[^a-z]+/);
  return text.find((c) => norm(c.name).includes(h.names[0])) ?? text.find((c) => words(c.name).includes(h.names[1])) ?? null;
}

/** The message being quoted: the one replied to, a message link, or a message id in this channel. */
async function target(ctx) {
  const { msg } = ctx;
  if (msg.reference?.messageId) {
    const ch = msg.reference.channelId === msg.channel.id ? msg.channel : await msg.client.channels.fetch(msg.reference.channelId).catch(() => null);
    return ch?.messages.fetch(msg.reference.messageId).catch(() => null);
  }
  const arg = ctx.args[0] ?? '';
  const link = arg.match(/channels\/(\d+)\/(\d+)\/(\d+)/);
  if (link) {
    if (link[1] !== ctx.guild.id) return null;
    const ch = await msg.client.channels.fetch(link[2]).catch(() => null);
    if (!ch?.isTextBased() || !ch.permissionsFor(ctx.member)?.has('ViewChannel')) return null;
    return ch.messages.fetch(link[3]).catch(() => null);
  }
  if (/^\d{17,20}$/.test(arg)) return msg.channel.messages.fetch(arg).catch(() => null);
  return undefined;
}

async function post(ctx, hall) {
  const h = HALLS[hall];
  const p = ctx.prefix;
  const name = hall === 'fame' ? 'hof' : 'hos';
  const dest = hallChannel(ctx.guild, h);
  if (!dest) return reply(ctx.msg, 'warn', `I can't find the ${h.title} channel. An admin can point me at it with \`${p} set ${h.key} #channel\`.`);

  const m = await target(ctx);
  if (m === undefined) return reply(ctx.msg, 'warn', `Reply to a message with \`${p} ${name}\` (or \`${p} ${name} <message link>\`).`);
  if (!m) return reply(ctx.msg, 'warn', 'I couldn\'t find that message.');
  if (m.author.id === m.client.user.id) return reply(ctx.msg, 'warn', 'I\'m not quoting myself.');
  const text = cleanText(m);
  const image = m.attachments.find((a) => a.contentType?.startsWith('image/'));
  if (!text && !image) return reply(ctx.msg, 'warn', 'That message has nothing I can quote.');

  const wait = (lastUse.get(ctx.msg.author.id) ?? 0) + COOLDOWN_MS - Date.now();
  if (wait > 0) return reply(ctx.msg, 'warn', `Slow down, try again in ${Math.ceil(wait / 1000)}s.`);

  const [claimed] = await sql`insert into frostbot.hall_posts (hall, message_id, guild_id, channel_id, author_id, quoted_by)
    values (${hall}, ${m.id}, ${ctx.guild.id}, ${m.channel.id}, ${m.author.id}, ${ctx.msg.author.id})
    on conflict do nothing returning message_id`;
  if (!claimed) {
    const [prev] = await sql`select post_id from frostbot.hall_posts where hall = ${hall} and message_id = ${m.id}`;
    const where = prev?.post_id ? `: https://discord.com/channels/${ctx.guild.id}/${dest.id}/${prev.post_id}` : '.';
    return reply(ctx.msg, 'warn', `That message is already in the ${h.title}${where}`);
  }
  lastUse.set(ctx.msg.author.id, Date.now());

  try {
    const member = m.member ?? await ctx.guild.members.fetch(m.author.id).catch(() => null);
    const png = await renderQuote({
      text: text || '📷',
      name: member?.displayName ?? m.author.globalName ?? m.author.username,
      username: m.author.username,
      avatarURL: (member ?? m.author).displayAvatarURL({ extension: 'png', size: 512, forceStatic: true }),
      label: h.label,
      accent: h.accent,
      footer: `#${m.channel.name ?? 'dm'} · ${m.createdAt.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}`,
    });
    const embeds = [new EmbedBuilder()
      .setColor(h.color)
      .setImage('attachment://quote.png')
      .setDescription(`${m.author} · [Jump to message](${m.url})\n-# Added by ${ctx.msg.author}`)];
    if (image) embeds.push(new EmbedBuilder().setColor(h.color).setImage(image.url));
    const sent = await dest.send({ embeds, files: [new AttachmentBuilder(png, { name: 'quote.png' })], allowedMentions: { parse: [] } });
    await sql`update frostbot.hall_posts set post_id = ${sent.id} where hall = ${hall} and message_id = ${m.id}`;
    await m.react(hall === 'fame' ? '🏆' : '🤡').catch(() => {});
    if (dest.id !== ctx.msg.channel.id) await reply(ctx.msg, 'ok', `Added to the ${h.title}: ${sent.url}`);
  } catch (e) {
    await sql`delete from frostbot.hall_posts where hall = ${hall} and message_id = ${m.id}`;
    lastUse.delete(ctx.msg.author.id);
    console.error('[hall]', e);
    return reply(ctx.msg, 'bad', `Couldn't post it: ${e.message}`);
  }
}

export default [
  {
    name: 'hof',
    aliases: ['halloffame', 'fame'],
    perm: null,
    desc: 'Reply to a message to put it in the hall of fame',
    usage: 'hof [message link]',
    run: (ctx) => post(ctx, 'fame'),
  },
  {
    name: 'hos',
    aliases: ['hallofshame', 'shame'],
    perm: null,
    desc: 'Reply to a message to put it in the hall of shame',
    usage: 'hos [message link]',
    run: (ctx) => post(ctx, 'shame'),
  },
];
