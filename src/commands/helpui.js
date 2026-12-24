// The `help` panel (categories, command cards) and the `guide` for mods. Both are paged embeds
// with a menu and ◀ ▶ buttons that only the person who asked can use; they go quiet after 5 min.
import {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, PermissionsBitField, StringSelectMenuBuilder,
} from 'discord.js';
import { COLORS } from '../util.js';

const IDLE_MS = 5 * 60_000;

// ---------------------------------------------------------------- shared paging

/**
 * Sends `pages` (EmbedBuilders) with a jump menu (labels from `menu`) and ◀ ▶ buttons.
 * `menu`: [{ label, emoji, description }] one per page.
 */
export async function sendPaged(msg, pages, menu, start = 0) {
  let page = Math.min(Math.max(start, 0), pages.length - 1);
  const rows = (disabled = false) => {
    const select = new StringSelectMenuBuilder()
      .setCustomId('page')
      .setPlaceholder('Jump to a page…')
      .setDisabled(disabled)
      .addOptions(menu.map((m, i) => ({ label: m.label, value: String(i), emoji: m.emoji, description: m.description?.slice(0, 100), default: i === page })));
    const nav = new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('prev').setEmoji('◀️').setStyle(ButtonStyle.Secondary).setDisabled(disabled || page === 0),
      new ButtonBuilder().setCustomId('pos').setLabel(`${page + 1} / ${pages.length}`).setStyle(ButtonStyle.Secondary).setDisabled(true),
      new ButtonBuilder().setCustomId('next').setEmoji('▶️').setStyle(ButtonStyle.Secondary).setDisabled(disabled || page === pages.length - 1),
    );
    return pages.length > 1 ? [new ActionRowBuilder().addComponents(select), nav] : [];
  };
  const sent = await msg.reply({ embeds: [pages[page]], components: rows(), allowedMentions: { repliedUser: false } });
  if (pages.length < 2) return sent;
  const collector = sent.createMessageComponentCollector({ idle: IDLE_MS });
  collector.on('collect', async (i) => {
    if (i.user.id !== msg.author.id) {
      return i.reply({ content: `This panel belongs to ${msg.author}. Run the command yourself to get your own.`, ephemeral: true }).catch(() => {});
    }
    if (i.customId === 'prev') page = Math.max(0, page - 1);
    else if (i.customId === 'next') page = Math.min(pages.length - 1, page + 1);
    else if (i.customId === 'page') page = Number(i.values[0]);
    await i.update({ embeds: [pages[page]], components: rows() }).catch(() => {});
  });
  collector.on('end', () => sent.edit({ components: rows(true) }).catch(() => {}));
  return sent;
}

// ---------------------------------------------------------------- who can use what

const PERM_NAMES = {
  KickMembers: 'Kick Members', BanMembers: 'Ban Members', ModerateMembers: 'Timeout Members', ManageMessages: 'Manage Messages',
  ManageChannels: 'Manage Channels', Administrator: 'Administrator', ManageNicknames: 'Manage Nicknames',
  ManageRoles: 'Manage Roles', ManageWebhooks: 'Manage Webhooks', ManageGuild: 'Manage Server',
};

/** Short badge: "Everyone", "Mods", "Admins", "Owner", "Trusted" or the Discord permission. */
export function whoBadge(perm) {
  if (!perm) return 'Everyone';
  if (perm === 'mod') return 'Mods';
  if (perm === 'admin') return 'Admins';
  if (perm === 'owner') return 'Owner';
  if (perm === 'trusted') return 'Trusted';
  const name = new PermissionsBitField(perm).toArray()[0];
  return PERM_NAMES[name] ?? name;
}

// ---------------------------------------------------------------- categories & extra detail

export const CATEGORY_INFO = {
  '🔨 Moderation': { emoji: '🔨', color: 0xed4245, blurb: 'Kick, ban, timeouts, cleaning up chat and locking channels.' },
  '⚠️ Warnings': { emoji: '⚠️', color: 0xfee75c, blurb: 'Warnings with proof pictures, and the warning board.' },
  '📝 Records': { emoji: '📝', color: 0xfee75c, blurb: 'Sanctions done outside the bot, and partner proof.' },
  '📄 Info': { emoji: '📄', color: 0x5865f2, blurb: 'Readable .txt reports about the server, roles, members and permissions.' },
  '⛏️ Minecraft': { emoji: '⛏️', color: 0x57f287, blurb: 'The Minecraft server: linking, profiles, news, console and Matchbox games.' },
  '❄️ Frost leaderboard': { emoji: '❄️', color: 0x7dd3fc, blurb: 'Messages (Discord + Minecraft chat) and playtime rankings.' },
  '🏆 Halls': { emoji: '🏆', color: 0xf5c542, blurb: 'Reply to a message to quote it into the hall of fame or hall of shame.' },
  '🧮 Math': { emoji: '🧮', color: 0x5865f2, blurb: 'Calculator, integrals, derivatives, graphs and LaTeX, answered as typeset images.' },
  '📝 To-do': { emoji: '📝', color: 0x57f287, blurb: 'Your own private to-do list. Nobody else can see or change it.' },
  '👤 Profiles & pictures': { emoji: '👤', color: 0x00a8fc, blurb: 'Full-size avatars and banners, profile cards, meme captions and speech bubbles.' },
  '🎭 Fun': { emoji: '🎭', color: 0xeb459e, blurb: 'asialock: make someone type exactly like asia (typos included).' },
  '🎵 Music': { emoji: '🎵', color: 0x1db954, blurb: 'Song lyrics (karaoke coming later).' },
  '🛡️ Protection, backups & settings': { emoji: '🛡️', color: 0xa78bfa, blurb: 'Anti-nuke, new-account checks, backups, restore, the mirror and settings.' },
};

const EXAMPLES = {
  avatar: ['avatar', 'avatar @Steve', 'avatar @Steve global'],
  banner: ['banner @Steve'],
  card: ['card', 'card @Steve'],
  caption: ['caption when the build finally works (with a picture attached)', 'caption me fr (replying to a picture)'],
  bubble: ['bubble (replying to a picture)', 'bubble white flip'],
  asialock: ['asialock @Steve', 'asialock @Steve 4 30m', 'asialock default 3', 'asialock try 5 hello everyone'],
  unasialock: ['unasialock @Steve'],
  lyrics: ['lyrics mr brightside', 'lyrics blinding lights - the weeknd'],
  kick: ['kick @Steve spamming in #general'],
  ban: ['ban @Steve 1d raiding', 'ban 123456789012345678 alt account'],
  timeout: ['timeout @Steve 1h arguing after a warning', 'to @Steve 10m'],
  purge: ['purge 50', 'purge 20 @Steve'],
  slowmode: ['slowmode 10s', 'slowmode off #general'],
  lock: ['lock #general cooling off'],
  lockdown: ['lockdown on raid', 'lockdown off'],
  role: ['role @Steve @Builder'],
  nick: ['nick @Steve Steve', 'nick @Steve reset'],
  warn: ['warn @Steve NSFW in #general  (attach the screenshot)'],
  unwarn: ['unwarn 12'],
  info: ['info member @Steve', 'info role @Builder', 'info channelperms'],
  set: ['set modlog #mod-log', 'set min_age_days 3'],
  leaderboard: ['lb', 'lb week', 'lb playtime --all'],
  backup: ['backup', 'backup txt'],
  hof: ['hof  (as a reply to the message)', 'hof https://discord.com/channels/…'],
  hos: ['hos  (as a reply to the message)'],
  calc: ['calc gamma(0.5)', 'calc \\lim_{x\\to 0} \\frac{\\sin x}{x}', 'calc \\sqrt{-1}'],
  integrate: ['integrate t^-0.5 * e^-t dt from 0 to inf', 'integrate sin(x)/x, 0, pi'],
  derive: ['derive x^2 sin(x)', 'derive x^y wrt y'],
  identify: ['identify 1.7724538'],
  plot: ['plot sin(x), cos(x) x=-2pi..2pi', 'plot r = 1 + cos(theta)', 'plot (cos(3t), sin(2t))'],
  tex: ['tex \\int_0^1 x^2\\,dx = \\tfrac13', 'tex def \\pder[2]{\\frac{\\partial #1}{\\partial #2}}'],
  todo: ['todo add add /sethome cooldown to help', 'todo done 3', 'todo done 2 5 7', 'todo edit 4 fix the news bar colours'],
};

/** The `mc` subcommands, grouped, for its help card and the Minecraft help page. */
export const MC_HELP = [
  ['👥 Everyone', false, [
    ['link <code>', 'Link your Minecraft account (get the code with /link in game)'],
    ['unlink', 'Unlink your account'],
    ['profile [@member|player]', 'Playtime, deaths, kills, messages, last seen'],
    ['status', 'The server, chat bridge and who\'s online'],
    ['start', 'Wake the server up (only on hosts that sleep)'],
  ]],
  ['🔒 Admins · server', true, [
    ['run <command>', 'Console command (you must be op in game)'],
    ['news <text>', 'Boss bar news in game · `news` lists · `news clear [id]`'],
    ['playroles add <hours> @role', 'Roles for hours played · `remove` · `sync`'],
    ['chat #channel', 'Set the chat bridge channel · `chat off`'],
    ['links', 'Every linked player'],
  ]],
  ['🎮 Admins · Matchbox games', true, [
    ['here · leave', 'Use your voice channel for Matchbox'],
    ['create <name> [map]', 'New lobby · `start|stop|skip <name>`'],
    ['map [<lobby> <map>]', 'List maps or change a lobby\'s map'],
    ['timer [<name> <time>]', 'Show or change timers'],
    ['unmute', 'Unmute everyone the bot muted'],
  ]],
];

/** One compact line: `usage` — what it does. */
const line = (usage, text) => `\`${usage}\` — ${text}`;

// ---------------------------------------------------------------- help pages

/** Home page + one page per category with commands the member can use. */
export function helpPages(ctx, groups, canUse) {
  const p = ctx.prefix;
  const avatar = ctx.client.user.displayAvatarURL();
  const visible = groups.map(([title, list]) => [title, list.filter((c) => canUse(ctx, c))]).filter(([, l]) => l.length);
  const home = new EmbedBuilder()
    .setColor(COLORS.frost)
    .setAuthor({ name: 'FrostBot help', iconURL: avatar })
    .setTitle('❄️ What can I do?')
    .setDescription([
      `Every command starts with **\`${p}\`**, e.g. \`${p} whois @someone\`.`,
      `Pick a page below, or \`${p} help <command>\` for one command with examples.`,
      canUse(ctx, { perm: 'mod' }) ? `New to modding here? \`${p} guide\` is a quick tour.` : '',
    ].filter(Boolean).join('\n'))
    .addFields(visible.map(([title, list]) => ({
      name: title,
      value: `${CATEGORY_INFO[title]?.blurb ?? ''}\n${list.map((c) => `\`${c.name}\``).join(' · ')}`,
    })))
    .setFooter({ text: 'Only commands you can use are shown' });
  const pages = [home];
  const menu = [{ label: 'Overview', emoji: '🏠', description: 'All categories' }];
  for (const [title, list] of visible) {
    const info = CATEGORY_INFO[title] ?? { emoji: '📁', color: COLORS.frost, blurb: '' };
    const e = new EmbedBuilder()
      .setColor(info.color)
      .setAuthor({ name: 'FrostBot help', iconURL: avatar })
      .setTitle(title)
      .setFooter({ text: `${p} help <command> for examples · <required> [optional]` });
    const lines = [];
    for (const c of list) {
      if (c.name === 'mc') {
        for (const [section, admin, subs] of MC_HELP) {
          if (admin && !canUse(ctx, { perm: 'admin' })) continue;
          lines.push('', `**${section}**`, ...subs.map(([u, t]) => line(`mc ${u}`, t)));
        }
        lines.push('');
      } else {
        lines.push(line(c.usage, c.perm ? `${c.desc} · 🔒 *${whoBadge(c.perm)}*` : c.desc));
      }
    }
    e.setDescription(`-# ${info.blurb} Every command starts with \`${p}\`.\n${lines.join('\n').replace(/\n{3,}/g, '\n\n')}`.trim().slice(0, 4096));
    pages.push(e);
    menu.push({ label: title.replace(/^\S+\s/, ''), emoji: info.emoji, description: info.blurb });
  }
  return { pages, menu };
}

/** One command in detail. */
export function commandCard(ctx, c, permLabel) {
  const p = ctx.prefix;
  const e = new EmbedBuilder()
    .setColor(COLORS.frost)
    .setAuthor({ name: 'FrostBot help', iconURL: ctx.client.user.displayAvatarURL() })
    .setTitle(`${p} ${c.name}`);
  if (c.name === 'mc') {
    e.setDescription(`${c.desc ?? ''}\n-# Type \`${p} mc\` and then one of these.`);
    for (const [section, , subs] of MC_HELP) {
      e.addFields({ name: section, value: subs.map(([u, t]) => line(u, t)).join('\n').slice(0, 1024) });
    }
    e.addFields({ name: 'Also works as', value: (c.aliases ?? []).map((a) => `\`${p} ${a}\``).join(', ') || '—' });
  } else {
    e.setDescription(c.desc ?? '');
    e.addFields({ name: 'Usage', value: `\`${p} ${c.usage}\`` });
    if (EXAMPLES[c.name]) e.addFields({ name: 'Examples', value: EXAMPLES[c.name].map((x) => `\`${p} ${x}\``).join('\n') });
    e.addFields(
      { name: 'Who can use it', value: c.perm ? permLabel(c.perm, ctx.guild) : 'Everyone', inline: true },
      ...(c.aliases?.length ? [{ name: 'Also works as', value: c.aliases.map((a) => `\`${p} ${a}\``).join(', '), inline: true }] : []),
    );
  }
  e.setFooter({ text: '<required>  [optional]  ·  @user can also be a user id' });
  return e;
}

// ---------------------------------------------------------------- the mod guide

export function guidePages(ctx) {
  const p = ctx.prefix;
  const avatar = ctx.client.user.displayAvatarURL();
  const page = (color, title, lines) => new EmbedBuilder()
    .setColor(color)
    .setAuthor({ name: 'Mod guide', iconURL: avatar })
    .setTitle(title)
    .setDescription(lines.join('\n'));
  const pages = [
    page(COLORS.frost, '👋 Welcome to the team', [
      `FrostBot is the server's own bot. Every command starts with \`${p}\`.`,
      '',
      '**The short version**',
      `• Someone breaks a rule → \`${p} warn\` them (with a screenshot)`,
      `• It keeps happening → \`${p} timeout\`, then \`kick\` / \`ban\``,
      `• Chat is a mess → \`${p} purge\`, \`slowmode\`, \`lock\``,
      `• Raid → \`${p} lockdown on\`; anti-nuke already stops mass deletes`,
      '',
      'Everything you do is posted in the **mod log**, so there\'s always a record.',
      `Use the menu or ▶️ to read on. \`${p} help\` lists every command.`,
    ]),
    page(0xfee75c, '⚠️ Warnings: the first step', [
      `**\`${p} warn @user <reason>\`** and attach screenshots as proof.`,
      'The member gets the warning, it lands on the **warning board**, and members with too many warnings are flagged there.',
      '',
      `• \`${p} warns @user\` their history (with proof)`,
      `• \`${p} proof <#>\` add pictures to a warning later`,
      `• \`${p} unwarn <#>\` remove a wrong warning · \`clearwarns @user\` all of them`,
      '',
      '**Tip:** write the reason for the next mod reading it ("spam in #general after 2 reminders"), not just "spam".',
    ]),
    page(0xed4245, '🔨 Timeouts, kicks and bans', [
      `• **\`${p} timeout @user 1h <reason>\`** mutes them (10m, 2h, 1d… max 28d). \`untimeout\` lifts it.`,
      `• **\`${p} kick @user <reason>\`** removes them; they can rejoin.`,
      `• **\`${p} ban @user [1d] <reason>\`** bans; \`1d\` also deletes their last day of messages (up to 7d). Works with a user id for people not in the server.`,
      `• \`${p} unban <id>\` undoes it.`,
      '',
      '**Banning also bans their Minecraft account** (if linked), and unbanning lifts it.',
      'You can only act on members below your highest role.',
    ]),
    page(0x5865f2, '🧹 Cleaning up & raids', [
      `• \`${p} purge 50\` deletes the last 50 messages · \`purge 20 @user\` only theirs`,
      `• \`${p} slowmode 10s\` · \`slowmode off\``,
      `• \`${p} lock [#channel]\` stops @everyone talking there · \`unlock\``,
      `• **\`${p} lockdown on <reason>\`** locks every channel at once · \`lockdown off\``,
      '',
      '**Already automatic:** anti-nuke strips anyone who mass-deletes channels/roles or mass-bans, and brand-new accounts are kicked on join (an admin can let one in with `allow <id>`).',
    ]),
    page(0xa78bfa, '🔎 Looking people up', [
      `• **\`${p} whois @user\`** account age, join date, roles, warnings`,
      `• \`${p} info member @user\` a .txt with everything about them`,
      `• \`${p} info role @role\` · \`info channelperms\` who can see/do what`,
      `• \`${p} mc profile @user\` their Minecraft account, playtime and last seen`,
      `• \`${p} lb\` the most active members (Discord + Minecraft chat)`,
    ]),
    page(0x57f287, '⛏️ The Minecraft server', [
      `Players must link their account to play: \`/link\` in game, then \`${p} mc link <code>\` here.`,
      'Game chat and Discord are bridged in the Minecraft chat channel.',
      '',
      `• \`${p} mc profile [@user]\` · \`${p} mc status\` who's online`,
      `• Bans carry over to the game automatically`,
      `• **Admins:** \`${p} mc run <command>\` console (needs op in game) · \`mc news <text>\` boss bar news`,
      '',
      'In game, ops have `/setspawn`, `/spawnprotect`, `/homecooldown`, `/spawncooldown`.',
    ]),
    page(COLORS.frost, '💡 Good to know', [
      `• \`${p} help <command>\` shows examples for any command`,
      '• If the main server is ever nuked, commands still work from the mirror server',
      '• The bot keeps a full backup of channels, roles and messages; the owner can restore it',
      '• When in doubt, ask an admin before banning. A timeout is easy to undo; a ban with deleted messages isn\'t.',
    ]),
  ];
  pages.forEach((e, i) => e.setFooter({ text: `Page ${i + 1} of ${pages.length} · ${p} help for every command` }));
  const menu = [
    { label: 'Welcome', emoji: '👋', description: 'The short version' },
    { label: 'Warnings', emoji: '⚠️', description: 'The first step' },
    { label: 'Timeouts, kicks and bans', emoji: '🔨' },
    { label: 'Cleaning up & raids', emoji: '🧹' },
    { label: 'Looking people up', emoji: '🔎' },
    { label: 'The Minecraft server', emoji: '⛏️' },
    { label: 'Good to know', emoji: '💡' },
  ];
  return { pages, menu };
}
