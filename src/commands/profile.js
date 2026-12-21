// Profile & picture commands: `avatar`, `banner`, `card`, `caption`, `bubble`.
import { AttachmentBuilder, EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle } from 'discord.js';
import { reply, resolveMember, resolveUser, COLORS } from '../util.js';
import { memberStats, profile } from '../features/frostboard.js';
import { renderProfileCard, renderCaption, renderBubble } from '../features/imagecards.js';

const COOLDOWN_MS = 4000;
const lastUse = new Map();
const cooldown = (ctx) => {
  const wait = (lastUse.get(ctx.msg.author.id) ?? 0) + COOLDOWN_MS - Date.now();
  if (wait > 0) return Math.ceil(wait / 1000);
  lastUse.set(ctx.msg.author.id, Date.now());
  return 0;
};

/** The member (or just user) an argument points at, defaulting to the author. */
async function who(ctx, arg) {
  if (!arg) return { member: ctx.member, user: ctx.member.user };
  const member = await resolveMember(ctx.guild, arg);
  if (member) return { member, user: member.user };
  const user = await resolveUser(ctx.client ?? ctx.msg.client, arg);
  return user ? { member: null, user } : null;
}

const links = (url) => {
  const base = url.replace(/\?.*$/, '').replace(/\.(png|jpg|jpeg|webp|gif)$/i, '');
  const formats = /\/a_[^/]+$/.test(base) ? ['gif', 'png', 'webp'] : ['png', 'jpg', 'webp'];
  return new ActionRowBuilder().addComponents(formats.map((f) => new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel(f.toUpperCase()).setURL(`${base}.${f}?size=4096`)));
};

// ---------------------------------------------------------------- avatar & banner

async function avatar(ctx) {
  const t = await who(ctx, ctx.args[0]);
  if (!t) return reply(ctx.msg, 'bad', 'Couldn\'t find that user.');
  const global = t.user.displayAvatarURL({ size: 4096, extension: 'png', forceStatic: false });
  const server = t.member?.avatar ? t.member.avatarURL({ size: 4096, extension: 'png', forceStatic: false }) : null;
  const want = ctx.args.slice(1).join(' ').toLowerCase();
  const show = server && !/global|main|user/.test(want) ? server : global;
  const e = new EmbedBuilder()
    .setColor(t.member?.displayColor || COLORS.frost)
    .setAuthor({ name: `${t.member?.displayName ?? t.user.displayName ?? t.user.username}'s ${show === server ? 'server ' : ''}avatar`, iconURL: t.user.displayAvatarURL() })
    .setImage(show);
  if (server) e.setFooter({ text: show === server ? `They have a different main avatar: ${ctx.prefix} avatar @user global` : `They have a server avatar too: ${ctx.prefix} avatar @user` });
  return ctx.msg.reply({ embeds: [e], components: [links(show)], allowedMentions: { repliedUser: false } });
}

async function banner(ctx) {
  const t = await who(ctx, ctx.args[0]);
  if (!t) return reply(ctx.msg, 'bad', 'Couldn\'t find that user.');
  const user = await t.user.fetch(true).catch(() => t.user);
  const server = t.member?.banner ? t.member.bannerURL({ size: 4096, extension: 'png', forceStatic: false }) : null;
  const url = server ?? user.bannerURL({ size: 4096, extension: 'png', forceStatic: false });
  if (!url) {
    const color = user.hexAccentColor;
    return reply(ctx.msg, 'frost', `${user} doesn't have a banner${color ? `, just the colour **${color}**` : ''}.`);
  }
  const e = new EmbedBuilder()
    .setColor(user.accentColor ?? COLORS.frost)
    .setAuthor({ name: `${t.member?.displayName ?? user.displayName ?? user.username}'s ${server ? 'server ' : ''}banner`, iconURL: user.displayAvatarURL() })
    .setImage(url);
  return ctx.msg.reply({ embeds: [e], components: [links(url)], allowedMentions: { repliedUser: false } });
}

// ---------------------------------------------------------------- profile card

async function card(ctx) {
  const wait = cooldown(ctx);
  if (wait) return reply(ctx.msg, 'warn', `One sec, try again in ${wait}s.`);
  const t = await who(ctx, ctx.args[0]);
  if (!t?.member) return reply(ctx.msg, 'bad', 'Couldn\'t find that member here.');
  const m = t.member;
  ctx.msg.channel.sendTyping().catch(() => {});
  const user = await m.user.fetch(true).catch(() => m.user);
  const [stats, mc] = await Promise.all([memberStats(m.id, ctx.guild), profile({ discordId: m.id }).catch(() => null)]);
  const top = m.roles.cache.filter((r) => r.id !== ctx.guild.id && !r.managed && !/^-+.*-+$/.test(r.name.trim())).sort((a, b) => b.position - a.position).first();
  const png = await renderProfileCard({
    name: m.displayName,
    username: user.username,
    avatarURL: m.displayAvatarURL({ size: 256, extension: 'png' }),
    bannerURL: (m.banner ? m.bannerURL({ size: 1024, extension: 'png' }) : null) ?? user.bannerURL({ size: 1024, extension: 'png' }),
    accent: m.displayColor || user.accentColor || 0x7dd3fc,
    role: top?.name ?? null,
    joined: m.joinedAt ?? new Date(),
    created: user.createdAt,
    stats,
    mc: mc?.play_ticks != null ? { name: mc.mc_name, hours: Number(mc.play_ticks) / 72_000 } : null,
  });
  return ctx.msg.reply({ files: [new AttachmentBuilder(png, { name: 'card.png' })], allowedMentions: { repliedUser: false } });
}

// ---------------------------------------------------------------- pictures to edit

const imageOf = (m) => m.attachments.find((a) => a.contentType?.startsWith('image/') || /\.(png|jpe?g|webp|gif)$/i.test(a.name ?? ''))?.url
  ?? m.embeds.map((e) => (e.data?.type === 'gifv' ? e.url : e.image?.url ?? e.thumbnail?.url)).find(Boolean)
  ?? m.stickers.find((s) => s.format !== 3)?.url;

/** A Klipy or Tenor page → the gif on it (their embeds only carry a still and a video). */
async function direct(url) {
  if (!/^https:\/\/(www\.)?(klipy\.com|tenor\.com)\//i.test(url)) return url;
  const html = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0 (compatible; Discordbot/2.0)' }, signal: AbortSignal.timeout(8000) })
    .then((r) => (r.ok ? r.text() : '')).catch(() => '');
  return html.match(/<meta[^>]+content="(https:[^"]+\.gif(\?[^"]*)?)"/i)?.[1].replace(/&amp;/g, '&') ?? url;
}

const avatarOf = (who) => {
  const animated = who.displayAvatarURL({ size: 512 }).includes('/a_');
  return who.displayAvatarURL({ size: animated ? 512 : 1024, extension: animated ? 'gif' : 'png', forceStatic: !animated });
};

/**
 * The picture to work on: attached, a link, in the message replied to, someone's avatar
 * (mention), or the last picture in the channel. Removes what it used from `args`.
 */
async function findImage(ctx, args) {
  if (ctx.msg.attachments.size) {
    const own = imageOf(ctx.msg);
    if (own) return own;
  }
  const link = args.findIndex((a) => /^<?https?:\/\/\S+$/i.test(a));
  if (link >= 0) return direct(args.splice(link, 1)[0].replace(/^<|>$/g, ''));
  const own = imageOf(ctx.msg);
  if (own) return direct(own);
  if (ctx.msg.reference?.messageId) {
    const ref = await ctx.msg.fetchReference().catch(() => null);
    const u = ref && (imageOf(ref) ?? ref.content.match(/https:\/\/(www\.)?(klipy|tenor)\.com\/\S+/i)?.[0]);
    if (u) return direct(u);
  }
  const mention = args.findIndex((a) => /^<@!?\d+>$/.test(a));
  if (mention >= 0) {
    const t = await who(ctx, args.splice(mention, 1)[0]);
    if (t) return avatarOf(t.member ?? t.user);
  }
  const recent = await ctx.msg.channel.messages.fetch({ limit: 20, before: ctx.msg.id }).catch(() => null);
  for (const m of recent?.values() ?? []) {
    const u = imageOf(m);
    if (u) return direct(u);
  }
  return null;
}

async function caption(ctx) {
  const wait = cooldown(ctx);
  if (wait) return reply(ctx.msg, 'warn', `One sec, try again in ${wait}s.`);
  const args = [...ctx.args];
  const url = await findImage(ctx, args);
  const text = args.join(' ').trim();
  if (!text) return reply(ctx.msg, 'warn', `What should it say? \`${ctx.prefix} caption <text>\` with a picture attached, or reply to one.`);
  if (!url) return reply(ctx.msg, 'warn', 'Attach a picture, reply to one, or mention someone to use their avatar.');
  ctx.msg.channel.sendTyping().catch(() => {});
  const { data, ext } = await renderCaption(url, text.slice(0, 300));
  return ctx.msg.reply({ files: [new AttachmentBuilder(data, { name: `caption.${ext}` })], allowedMentions: { repliedUser: false } });
}

async function bubble(ctx) {
  const wait = cooldown(ctx);
  if (wait) return reply(ctx.msg, 'warn', `One sec, try again in ${wait}s.`);
  const args = ctx.args.map((a) => a.toLowerCase());
  const url = await findImage(ctx, [...ctx.args]);
  if (!url) return reply(ctx.msg, 'warn', 'Attach a picture, reply to one, or mention someone to use their avatar.');
  ctx.msg.channel.sendTyping().catch(() => {});
  const { data, ext } = await renderBubble(url, { cut: !args.includes('white'), flip: args.includes('flip') || args.includes('right') });
  return ctx.msg.reply({ files: [new AttachmentBuilder(data, { name: `bubble.${ext}` })], allowedMentions: { repliedUser: false } });
}

export default [
  { name: 'avatar', aliases: ['av', 'pfp'], perm: null, usage: 'avatar [@user] [global]', desc: 'Someone\'s avatar in full size (server avatar first if they have one)', run: avatar },
  { name: 'banner', aliases: [], perm: null, usage: 'banner [@user]', desc: 'Someone\'s profile banner in full size', run: banner },
  { name: 'card', aliases: ['profile', 'profilecard', 'rank'], perm: null, usage: 'card [@user]', desc: 'A profile card: messages, rank, last 30 days, playtime', run: card },
  { name: 'caption', aliases: ['cap'], perm: null, usage: 'caption <text> (attach or reply to a picture)', desc: 'Meme caption: white bar with bold text over a picture', run: caption },
  { name: 'bubble', aliases: ['speechbubble', 'sb'], perm: null, usage: 'bubble [white] [flip] (attach or reply to a picture)', desc: 'Speech-bubble meme cutout on a picture', run: bubble },
];
