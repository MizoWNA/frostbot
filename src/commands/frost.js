// `frst lb` (the Frost leaderboard), `frst mc profile` and `frst mc playroles`.
import { ActionRowBuilder, AttachmentBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder } from 'discord.js';
import { renderLeaderboard } from '../features/imagecards.js';
import { embed, reply, resolveMember, resolveRole, COLORS, takeFlag } from '../util.js';
import { setSetting } from '../settings.js';
import { MAIN_GUILD_ID } from '../config.js';
import { isAdmin } from '../perms.js';
import { mcServerState } from '../features/mcchat.js';
import {
  messageBoard, playtimeBoard, profile, playtimeRoles, encodePlaytimeRoles, syncPlaytimeRoles, startBackfill, backfillStatus,
  hideFromBoard, unhideFromBoard, hiddenFromBoard,
} from '../features/frostboard.js';

const TICKS_PER_HOUR = 72_000;
const hours = (ticks) => {
  const h = Number(ticks ?? 0) / TICKS_PER_HOUR;
  return h >= 10 ? `${Math.round(h)}h` : `${Math.floor(h)}h ${Math.round((h % 1) * 60)}m`;
};
const face = (name, skin) => `https://mc-heads.net/avatar/${encodeURIComponent(skin || name || 'MHF_Steve')}/128`;
const MEDALS = ['🥇', '🥈', '🥉'];
const PERIODS = { today: 'today', day: 'today', daily: 'today', week: 'week', weekly: 'week', all: 'all', alltime: 'all' };

/**
 * Keeps the first `n` rows whose member is still in the server (unless `everyone`): people who
 * left or were banned drop off the board but keep their counts.
 */
async function inServer(guild, rows, everyone, n = Infinity) {
  if (everyone) return rows.slice(0, n);
  const missing = rows.map((r) => r.discord_id).filter((id) => !guild.members.cache.has(id));
  for (let i = 0; i < missing.length; i += 100) {
    await guild.members.fetch({ user: missing.slice(i, i + 100) }).catch(() => null);
  }
  return rows.filter((r) => guild.members.cache.has(r.discord_id)).slice(0, n);
}

const PER_PAGE = 10;
const BOARD_ROWS = 500;
const n = (x) => Number(x ?? 0).toLocaleString('en-US');
const compactN = (x) => (x >= 1e4 ? `${(x / 1e3).toFixed(1).replace(/\.0$/, '')}k` : n(x));

/**
 * Sends a ranked list `PER_PAGE` rows at a time with ◀ ▶ buttons (only the asker can flip; goes
 * quiet after 5 min). `view(page, pages)` returns the message payload for a page.
 */
async function sendBoard(ctx, count, view, start = 0) {
  const pages = Math.max(1, Math.ceil(count / PER_PAGE));
  let page = Math.min(Math.max(start, 0), pages - 1);
  const rows = (off = false) => (pages < 2 ? [] : [new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('first').setEmoji('⏮️').setStyle(ButtonStyle.Secondary).setDisabled(off || page === 0),
    new ButtonBuilder().setCustomId('prev').setEmoji('◀️').setStyle(ButtonStyle.Secondary).setDisabled(off || page === 0),
    new ButtonBuilder().setCustomId('pos').setLabel(`${page + 1} / ${pages}`).setStyle(ButtonStyle.Secondary).setDisabled(true),
    new ButtonBuilder().setCustomId('next').setEmoji('▶️').setStyle(ButtonStyle.Secondary).setDisabled(off || page === pages - 1),
    new ButtonBuilder().setCustomId('last').setEmoji('⏭️').setStyle(ButtonStyle.Secondary).setDisabled(off || page === pages - 1),
  )]);
  ctx.msg.channel.sendTyping().catch(() => {});
  const sent = await ctx.msg.reply({ ...(await view(page, pages)), components: rows(), allowedMentions: { repliedUser: false, parse: [] } });
  if (pages < 2) return sent;
  let busy = false;
  const collector = sent.createMessageComponentCollector({ idle: 5 * 60_000 });
  collector.on('collect', async (i) => {
    if (i.user.id !== ctx.msg.author.id) {
      return i.reply({ content: `Run \`${ctx.prefix} lb\` yourself to flip through your own.`, ephemeral: true }).catch(() => {});
    }
    if (busy) return i.deferUpdate().catch(() => {});
    busy = true;
    await i.deferUpdate().catch(() => {});
    page = { first: 0, prev: page - 1, next: page + 1, last: pages - 1 }[i.customId] ?? page;
    page = Math.min(Math.max(page, 0), pages - 1);
    await sent.edit({ ...(await view(page, pages)), components: rows(), attachments: [] }).catch(() => {});
    busy = false;
  });
  collector.on('end', () => sent.edit({ components: rows(true) }).catch(() => {}));
  return sent;
}

/** Name, avatar and colour for a leaderboard row (left/banned people are looked up as users). */
async function whoIs(ctx, id) {
  const m = ctx.guild.members.cache.get(id);
  if (m) return { name: m.displayName, username: m.user.username, avatarURL: m.displayAvatarURL({ extension: 'png', size: 128 }), color: m.displayHexColor };
  const u = await ctx.msg.client.users.fetch(id).catch(() => null);
  return u
    ? { name: u.displayName ?? u.username, username: u.username, avatarURL: u.displayAvatarURL({ extension: 'png', size: 128 }), color: null }
    : { name: 'Unknown user', username: null, avatarURL: null, color: null };
}

/** A page as an image (default) or an embed (`--text`). */
async function boardPage(ctx, { asText, title, rows, page, pages, line, value, label, detail, footer }) {
  const slice = rows.slice(page * PER_PAGE, (page + 1) * PER_PAGE);
  const foot = footer(page, pages);
  if (asText) {
    const lines = slice.map((r, j) => line(r, page * PER_PAGE + j));
    return { embeds: [embed('frost', `${lines.join('\n')}\n\n-# ${foot}`, title)], files: [], content: '' };
  }
  const people = await Promise.all(slice.map((r) => whoIs(ctx, r.discord_id)));
  const png = await renderLeaderboard({
    title: title.split(' · ')[0],
    subtitle: [title.split(' · ').slice(1).join(' · '), pages > 1 ? `page ${page + 1} of ${pages}` : null].filter(Boolean).join(' · '),
    top: value(rows[0]),
    rows: slice.map((r, j) => ({
      ...people[j],
      rank: page * PER_PAGE + j + 1,
      value: value(r),
      label: label(r),
      detail: detail?.(r) ?? null,
      me: r.discord_id === ctx.msg.author.id,
    })),
  });
  return { embeds: [], files: [new AttachmentBuilder(png, { name: 'leaderboard.png' })], content: `-# ${foot}` };
}

/** Page number from the args (`lb 2`, `lb week 3`), 0-based; removes it from args. */
function takePage(args) {
  const i = args.findIndex((a) => /^\d{1,4}$/.test(a));
  if (i === -1) return 0;
  return Number(args.splice(i, 1)[0]) - 1;
}

/** `lb [today|week|all|playtime] [page] [--all] [--new] [--verbose] [--text]` */
async function leaderboard(ctx) {
  const everyone = takeFlag(ctx.args, '--all') || takeFlag(ctx.args, '-a') || takeFlag(ctx.args, '--everyone');
  const noNuke = takeFlag(ctx.args, '--new') || takeFlag(ctx.args, '--nonuke') || takeFlag(ctx.args, '--no-nuke');
  const verbose = takeFlag(ctx.args, '--verbose') || takeFlag(ctx.args, '-v') || takeFlag(ctx.args, '--full');
  const asText = takeFlag(ctx.args, '--text') || takeFlag(ctx.args, '-t');
  const who = everyone ? ' · everyone, incl. left & banned' : '';
  const arg = ctx.args[0]?.toLowerCase();
  const isSub = ['backfill', 'hide', 'unhide', 'hidden'].includes(arg);
  const start = isSub ? 0 : takePage(ctx.args);
  const sub = ctx.args[0]?.toLowerCase();
  if (arg === 'backfill') {
    if (!isAdmin(ctx.member)) return reply(ctx.msg, 'bad', 'Only admins can do that.');
    if (ctx.args[1]?.toLowerCase() === 'start') await startBackfill(ctx.guild);
    const b = await backfillStatus();
    return reply(ctx.msg, 'frost', [
      `**Old messages:** ${b.state === 'done' ? 'all counted ✅' : b.running ? 'counting now…' : `paused (\`${ctx.prefix} lb backfill start\` resumes)`}`,
      `${b.counted.toLocaleString()} messages looked at · ${b.done}/${b.channels} channels done so far`,
    ].join('\n'), '❄️ Frost leaderboard backfill');
  }
  if (arg === 'hide' || arg === 'unhide' || arg === 'hidden') {
    if (!isAdmin(ctx.member)) return reply(ctx.msg, 'bad', 'Only admins can hide people from the leaderboard.');
    if (arg === 'hidden') {
      const rows = await hiddenFromBoard();
      return reply(ctx.msg, 'frost', rows.length ? rows.map((r) => `<@${r.discord_id}>${r.hidden_by ? ` · by <@${r.hidden_by}>` : ''}`).join('\n') : 'Nobody is hidden.', '🙈 Hidden from the leaderboard');
    }
    const m = await resolveMember(ctx.guild, ctx.args[1]);
    const id = m?.id ?? (/^\d{17,20}$/.test(ctx.args[1] ?? '') ? ctx.args[1] : null);
    if (!id) return reply(ctx.msg, 'warn', `Usage: \`${ctx.prefix} lb ${arg} @user\``);
    const [done] = arg === 'hide' ? await hideFromBoard(id, ctx.member.id) : await unhideFromBoard(id);
    return reply(ctx.msg, done ? 'ok' : 'warn', arg === 'hide'
      ? (done ? `<@${id}> is hidden from the leaderboard (their messages still count).` : `<@${id}> was already hidden.`)
      : (done ? `<@${id}> is back on the leaderboard.` : `<@${id}> wasn't hidden.`));
  }
  const rank = (i) => MEDALS[i] ?? `**${i + 1}.**`;
  const you = (rows, value) => {
    const i = rows.findIndex((r) => r.discord_id === ctx.msg.author.id);
    return i >= 0 ? `you: #${i + 1} · ${value(rows[i])}` : null;
  };
  const tips = (extra) => extra.join(' · ');

  if (sub === 'playtime' || sub === 'time' || sub === 'pt') {
    const rows = await inServer(ctx.guild, await playtimeBoard(BOARD_ROWS), everyone);
    const title = `⏱️ Playtime leaderboard${who}`;
    if (!rows.length) return reply(ctx.msg, 'frost', 'No playtime yet.', title);
    const me = you(rows, (r) => hours(r.play_ticks));
    const footer = () => [me, tips([asText ? '`--verbose` shows MC names' : '`--text` for plain text', everyone ? null : '`--all` adds people who left'].filter(Boolean))].filter(Boolean).join('\n-# ');
    return sendBoard(ctx, rows.length, (page, pages) => boardPage(ctx, {
      asText, title, rows, page, pages, footer,
      line: (r, i) => `${rank(i)} <@${r.discord_id}> · **${hours(r.play_ticks)}**${verbose ? ` · ${r.mc_name}` : ''}`,
      value: (r) => Number(r.play_ticks),
      label: (r) => hours(r.play_ticks),
      detail: (r) => (verbose ? r.mc_name : null),
    }), start);
  }
  const period = PERIODS[sub] ?? 'all';
  const rows = await inServer(ctx.guild, await messageBoard(period, BOARD_ROWS, { prenuke: !noNuke }), everyone);
  const title = `❄️ Frost leaderboard · ${period === 'today' ? 'today' : period === 'week' ? 'last 7 days' : noNuke ? 'since the nuke' : 'all time'}${who}`;
  if (!rows.length) return reply(ctx.msg, 'frost', 'No messages counted yet.', title);
  const b = await backfillStatus();
  const me = you(rows, (r) => n(r.total));
  const footer = () => {
    const lead = [me, b.state === 'done' ? null : 'old messages are still being counted'].filter(Boolean).join(' · ');
    const more = verbose
      ? [
        'Discord messages + Minecraft chat',
        period === 'all' && !noNuke ? 'includes messages from before the nuke (`--new` leaves them out)' : null,
        everyone ? null : '`--all` adds people who left or were banned',
        `\`${ctx.prefix} lb today|week|playtime\``,
      ].filter(Boolean).join(' · ')
      : tips(['`--verbose` for the breakdown', asText ? null : '`--text` for plain text', `\`${ctx.prefix} lb ${['today', 'week', 'all', 'playtime'].filter((x) => x !== period).join('|')}\``].filter(Boolean));
    return [lead, more].filter(Boolean).join('\n-# ');
  };
  const breakdown = (r) => [`${compactN(r.discord)} Discord`, r.mc ? `${compactN(r.mc)} MC` : null, r.prenuke ? `${compactN(r.prenuke)} pre-nuke` : null].filter(Boolean).join(' · ');
  return sendBoard(ctx, rows.length, (page, pages) => boardPage(ctx, {
    asText, title, rows, page, pages, footer,
    line: (r, i) => {
      const base = `${rank(i)} <@${r.discord_id}> · **${n(r.total)}**`;
      return verbose ? `${base}\n-# ${n(r.discord)} Discord · ${n(r.mc)} Minecraft${r.prenuke ? ` · ${n(r.prenuke)} before the nuke` : ''}` : base;
    },
    value: (r) => r.total,
    label: (r) => n(r.total),
    detail: verbose ? breakdown : null,
  }), start);
}

/** `mc profile [@member | minecraft name]` */
export async function profileCmd(ctx) {
  const arg = ctx.args.slice(1).join(' ').trim();
  let p;
  let member = null;
  if (!arg) {
    member = ctx.member;
    p = await profile({ discordId: member.id });
  } else {
    member = await resolveMember(ctx.guild, arg);
    p = member ? await profile({ discordId: member.id }) : null;
    if (!p && /^[A-Za-z0-9_.]{2,20}$/.test(arg)) p = await profile({ mcName: arg });
  }
  if (!p) {
    return reply(ctx.msg, 'warn', !arg ? 'You aren\'t linked yet: type `/link` in Minecraft.' : `I couldn't find a linked Minecraft player for **${arg}**.`);
  }
  if (!member && p.discord_id) member = await ctx.guild.members.fetch(p.discord_id).catch(() => null);
  const state = await mcServerState().catch(() => null);
  const online = state?.online?.some((n) => n.toLowerCase() === p.mc_name?.toLowerCase());
  const seen = online ? '🟢 Online now' : p.last_seen ? `<t:${Math.floor(new Date(p.last_seen).getTime() / 1000)}:R>` : 'Never';
  const tier = playtimeRoles().filter((t) => Number(p.play_ticks ?? 0) / TICKS_PER_HOUR >= t.hours).pop();
  const e = new EmbedBuilder()
    .setColor(COLORS.frost)
    .setAuthor({ name: p.mc_name ?? 'Unknown player', iconURL: face(p.mc_name, p.skin) })
    .setThumbnail(`https://mc-heads.net/body/${encodeURIComponent(p.skin || p.mc_name || 'MHF_Steve')}/128`)
    .addFields(
      { name: 'Playtime', value: p.play_ticks == null ? 'No stats yet' : hours(p.play_ticks), inline: true },
      { name: 'Deaths', value: String(p.deaths ?? 0), inline: true },
      { name: 'Kills', value: `${p.player_kills ?? 0} players · ${p.mob_kills ?? 0} mobs`, inline: true },
      { name: 'Last seen', value: seen, inline: true },
      { name: 'Messages', value: p.msgs_discord == null ? '—' : `${p.msgs_discord + p.msgs_mc + p.msgs_prenuke} (${p.msgs_discord} Discord · ${p.msgs_mc} Minecraft${p.msgs_prenuke ? ` · ${p.msgs_prenuke} before the nuke` : ''})`, inline: true },
      { name: 'Discord', value: p.discord_id ? `<@${p.discord_id}>${tier ? ` · <@&${tier.roleId}>` : ''}` : 'Not linked', inline: true },
    );
  return ctx.msg.reply({ embeds: [e], allowedMentions: { repliedUser: false } });
}

/** `mc playroles` · `mc playroles add <hours> @role` · `mc playroles remove <hours>` · `mc playroles sync` */
export async function playrolesCmd(ctx) {
  if (!isAdmin(ctx.member)) return reply(ctx.msg, 'bad', 'Only admins can change playtime roles.');
  const [, action, h, ...rest] = ctx.args;
  const list = playtimeRoles();
  const p = ctx.prefix;
  if (!action) {
    return reply(ctx.msg, 'frost', [
      list.length ? list.map((t) => `**${t.hours}h** → <@&${t.roleId}>`).join('\n') : 'No playtime roles yet.',
      '',
      `\`${p} mc playroles add 10 @role\` gives that role at 10 hours played · \`${p} mc playroles remove 10\` · \`${p} mc playroles sync\` hands them out now (it also runs every 10 minutes). Roles are never taken away.`,
    ].join('\n'), '⏱️ Playtime roles');
  }
  const hrs = Number(String(h ?? '').replace(/h$/i, ''));
  if (action === 'add') {
    const role = resolveRole(ctx.guild, rest.join(' '));
    if (!(hrs > 0 && hrs <= 100_000) || !role) return reply(ctx.msg, 'warn', `Usage: \`${p} mc playroles add <hours> @role\`, e.g. \`${p} mc playroles add 10 @Regular\`.`);
    const me = ctx.guild.members.me;
    if (role.managed || role.position >= me.roles.highest.position) return reply(ctx.msg, 'bad', `I can't give ${role}: it has to be below my highest role.`);
    await setSetting(MAIN_GUILD_ID, 'mc_playtime_roles', encodePlaytimeRoles([...list.filter((t) => t.hours !== hrs), { hours: hrs, roleId: role.id }]));
    const given = await syncPlaytimeRoles(ctx.guild);
    return reply(ctx.msg, 'ok', `Players with **${hrs}h** played get ${role}.${given ? ` Gave out ${given} role${given === 1 ? '' : 's'} just now.` : ''}`);
  }
  if (action === 'remove') {
    if (!list.some((t) => t.hours === hrs)) return reply(ctx.msg, 'warn', `There's no playtime role at ${h}h.`);
    await setSetting(MAIN_GUILD_ID, 'mc_playtime_roles', encodePlaytimeRoles(list.filter((t) => t.hours !== hrs)));
    return reply(ctx.msg, 'ok', `Removed the ${hrs}h playtime role (members keep it if they already have it).`);
  }
  if (action === 'sync') {
    const given = await syncPlaytimeRoles(ctx.guild);
    return reply(ctx.msg, 'ok', given ? `Gave out ${given} role${given === 1 ? '' : 's'}.` : 'Everyone already has the roles they earned.');
  }
  return reply(ctx.msg, 'warn', `Usage: \`${p} mc playroles [add <hours> @role | remove <hours> | sync]\`.`);
}

export default [
  {
    name: 'leaderboard',
    aliases: ['lb', 'top'],
    perm: null,
    desc: 'The Frost leaderboard: Discord messages + Minecraft chat (or playtime)',
    usage: 'lb [today|week|all|playtime] [page] [--verbose] [--text] [--all] [--new] · admins: lb hide|unhide @user, lb hidden',
    run: leaderboard,
  },
];
