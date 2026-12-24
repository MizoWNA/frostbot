// Prefix command router: "frst <command> [args]".
import { PermissionsBitField } from 'discord.js';
import { PREFIX, MAIN_GUILD_ID, MIRROR_GUILD_ID } from '../config.js';
import { embed, reply, modlog, truncate } from '../util.js';
import { isTrusted } from '../features/antinuke.js';
import { modRoleOf } from '../features/mirror.js';
import { isMod, isAdmin, adminRoleOf } from '../perms.js';
import moderation from './moderation.js';
import warnings from './warnings.js';
import grief from './grief.js';
import admin from './admin.js';
import info from './info.js';
import matchbox from './matchbox.js';
import frost from './frost.js';
import todo from './todo.js';
import hall from './hall.js';
import mathCmds from './math.js';
import fun from './fun.js';
import profileCmds from './profile.js';
import music from './music.js';
import records from './records.js';
import activity from './activity.js';
import nova, { SUBCOMMANDS as NOVA_HELP } from './nova.js';
import { sendPaged, helpPages, commandCard, guidePages } from './helpui.js';

const GROUPS = [
  ['🔨 Moderation', moderation],
  ['⚠️ Warnings', warnings],
  ['📝 Records', records],
  ['📄 Info', info],
  ['⛏️ Minecraft', [...matchbox, ...grief]],
  ['❄️ Frost leaderboard', [...frost, ...activity]],
  ['🏆 Halls', hall],
  ['🧮 Math', mathCmds],
  ['📝 To-do', todo],
  ['👤 Profiles & pictures', profileCmds],
  ['🎭 Fun', fun],
  ['🎵 Music', music],
  ['🛡️ Protection, backups & settings', admin],
];

const commands = new Map();
for (const [, list] of GROUPS) {
  for (const c of list) {
    commands.set(c.name, c);
    for (const a of c.aliases ?? []) commands.set(a, c);
  }
}

const help = {
  name: 'help',
  aliases: ['commands', 'h'],
  perm: null,
  fromMirror: true,
  usage: 'help [command | category]',
  desc: 'This menu, or one command in detail with examples',
  async run(ctx) {
    const q = ctx.args.join(' ').toLowerCase();
    const c = q && commands.get(q.split(' ')[0]);
    // Hidden commands don't exist for people who can't use them.
    if (c === nova && canUse(ctx, c)) return reply(ctx.msg, 'frost', NOVA_HELP.map(([u, t]) => `\`${ctx.prefix} nova ${u}\` — ${t}`).join('\n'), 'nova');
    if (c && !c.hidden) return ctx.msg.reply({ embeds: [commandCard(ctx, c, permLabel)], allowedMentions: { repliedUser: false } });
    const { pages, menu } = helpPages(ctx, GROUPS, canUse);
    // `help minecraft`, `help warnings`… opens that page.
    const start = q ? Math.max(0, menu.findIndex((m) => m.label.toLowerCase().includes(q))) : 0;
    return sendPaged(ctx.msg, pages, menu, start);
  },
};
const guide = {
  name: 'guide',
  aliases: ['modguide'],
  perm: 'mod',
  fromMirror: true,
  usage: 'guide',
  desc: 'A quick tour of FrostBot for mods',
  async run(ctx) {
    const { pages, menu } = guidePages(ctx);
    return sendPaged(ctx.msg, pages, menu);
  },
};
commands.set('guide', guide);
commands.set('modguide', guide);
commands.set('help', help);
commands.set('nova', nova); // not in GROUPS on purpose: it stays out of the help panel
for (const a of help.aliases) commands.set(a, help);

function canUse(ctx, cmd) {
  const m = ctx.member;
  if (!cmd.perm) return true;
  if (m.id === ctx.guild.ownerId) return true;
  if (cmd.perm === 'owner') return false;
  if (cmd.perm === 'trusted') return isTrusted(ctx.guild, m.id);
  if (cmd.perm === 'mod') return isMod(m);
  if (cmd.perm === 'admin') return isAdmin(m);
  return m.permissions.has(cmd.perm);
}

const permLabel = (perm, guild) =>
  perm === 'owner' ? 'the server owner'
  : perm === 'trusted' ? 'the owner or a trusted user'
  : perm === 'mod' ? `the **${modRoleOf(guild)?.name ?? 'Moderators'}** role or higher`
  : perm === 'admin' ? `the **${adminRoleOf(guild)?.name ?? 'Admins'}** role or higher`
  : `the **${new PermissionsBitField(perm).toArray()[0]}** permission`;

export async function handleCommand(msg) {
  if (msg.author.bot || !msg.guild) return;
  const lower = msg.content.toLowerCase();
  if (lower !== PREFIX && !lower.startsWith(PREFIX + ' ')) return;

  const inMain = msg.guild.id === MAIN_GUILD_ID;
  const inMirror = msg.guild.id === MIRROR_GUILD_ID;
  if (!inMain && !inMirror) return;

  const args = msg.content.slice(PREFIX.length).trim().split(/\s+/).filter(Boolean);
  const name = (args.shift() ?? 'help').toLowerCase();
  const cmd = commands.get(name);
  if (!cmd) return;
  if (inMirror && !cmd.fromMirror) return reply(msg, 'warn', `\`${name}\` only works in the main server.`);

  // Commands always act on the MAIN server; from the mirror server we check the
  // caller's permissions in the main server (useful when main is nuked).
  const guild = inMain ? msg.guild : msg.client.guilds.cache.get(MAIN_GUILD_ID);
  if (!guild) return reply(msg, 'bad', "I'm not in the main server.");
  const member = inMain ? msg.member : await guild.members.fetch(msg.author.id).catch(() => null);
  if (!member) return reply(msg, 'bad', "You're not in the main server.");

  const ctx = { msg, args, guild, member, client: msg.client, prefix: PREFIX, usage: `${PREFIX} ${cmd.usage}` };
  if (!canUse(ctx, cmd)) return cmd.hidden ? undefined : reply(msg, 'bad', `You need ${permLabel(cmd.perm, ctx.guild)} to use \`${name}\`.`);

  // Every command leaves a line in the mod log.
  const said = msg.content.replace(/\s+/g, ' ').replace(/`/g, "'");
  modlog(guild, embed('info', `${member} in ${msg.channel}: \`${truncate(said, 300)}\`${msg.attachments.size ? ` 📎 ${msg.attachments.size}` : ''}`)).catch(() => {});

  try {
    await cmd.run(ctx);
  } catch (e) {
    console.error(`[cmd ${name}]`, e);
    const hint = e.code === 50013 ? "I'm missing permissions for that (or my role is too low)." : e.message;
    await reply(msg, 'bad', `Something went wrong: ${hint}`).catch(() => {});
  }
}
