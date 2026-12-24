// `frst nova …`: hidden from the help panel; `frst help nova` is the only listing.
import { AttachmentBuilder } from 'discord.js';
import * as nova from '../features/nova.js';
import { setSetting } from '../settings.js';
import { reply, resolveChannel, resolveMember, truncate } from '../util.js';

const ID = /^<@!?(\d{17,20})>$|^(\d{17,20})$/;
const idOf = (s) => s?.match(ID)?.slice(1).find(Boolean) ?? null;
const MAX_FILE = 1_000_000;

export const SUBCOMMANDS = [
  ['add <@user|id…> [note]', 'Add people. Or attach a .txt of ids'],
  ['remove <@user|id>', 'Take someone off the list'],
  ['check <@user|id>', 'Is this person on the list?'],
  ['scan', 'Listed people who are in the server now'],
  ['list', 'The whole list'],
  ['chill <@user|id>', "Known to be fine: never alert about them"],
  ['unchill <@user|id>', 'Alert about them again'],
  ['chilled', 'Everyone marked chill'],
  ['channel #channel|off', 'Where alerts go (off = mod log)'],
];

/** An id or mention, else an exact username of someone in the server. */
async function who(ctx, arg) {
  if (!arg) return null;
  if (idOf(arg)) return idOf(arg);
  const member = await resolveMember(ctx.guild, arg);
  return member?.user.username.toLowerCase() === arg.toLowerCase() ? member.id : null;
}

/** Long lists go out as a file. */
function sendList(ctx, title, rows) {
  if (!rows.length) return reply(ctx.msg, 'ok', 'Nobody.', title);
  const line = (r) => {
    const m = ctx.guild.members.cache.get(r.user_id);
    return `${r.user_id}${m ? ` ${m.user.username} (in server)` : ''}${r.chill ? ' [chill]' : ''}${r.note ? ` - ${r.note}` : ''}`;
  };
  const text = rows.map(line).join('\n');
  if (text.length <= 3500) return reply(ctx.msg, 'frost', text, `${title} (${rows.length})`);
  return ctx.msg.reply({
    content: `${title}: ${rows.length}`,
    files: [new AttachmentBuilder(Buffer.from(text), { name: 'nova.txt' })],
    allowedMentions: { parse: [], repliedUser: false },
  });
}

async function add(ctx, args) {
  const ids = [];
  while (args.length && idOf(args[0].replace(/,$/, ''))) ids.push(idOf(args.shift().replace(/,$/, '')));
  if (!ids.length && args.length) {
    const id = await who(ctx, args[0]);
    if (id) ids.push(id), args.shift();
  }
  const note = truncate(args.join(' '), 500) || null;
  const file = ctx.msg.attachments.first();
  if (file) {
    if (file.size > MAX_FILE) return reply(ctx.msg, 'bad', 'That file is over 1 MB.');
    const res = await fetch(file.url);
    if (!res.ok) return reply(ctx.msg, 'bad', "Couldn't read that file.");
    ids.push(...((await res.text()).match(/(?<!\d)\d{17,20}(?!\d)/g) ?? []));
  }
  // Bots (ones we share with that server) are never worth listing.
  const found = [...new Set(ids)];
  const unique = found.filter((id) => !ctx.guild.members.cache.get(id)?.user.bot);
  const bots = found.length - unique.length;
  const skipped = bots ? ` Skipped ${bots} bot(s).` : '';
  if (!unique.length && bots) return reply(ctx.msg, 'ok', `Nothing added.${skipped}`);
  if (!unique.length) return reply(ctx.msg, 'bad', `No user ids found. \`${ctx.prefix} help nova\``);
  for (const id of unique) await nova.add(ctx.guild.id, id, note, ctx.member.id);

  const here = [];
  for (const id of unique) {
    const member = ctx.guild.members.cache.get(id);
    if (!member) continue;
    const row = await nova.entry(ctx.guild.id, id);
    if (row.chill) continue;
    here.push(member);
    await nova.alert(member, row, 'was just added and is already in the server');
  }
  const inServer = here.length ? `\n⚠️ Already in the server: ${truncate(here.join(' '), 1500)}` : '';
  return reply(ctx.msg, here.length ? 'warn' : 'ok', `Added **${unique.length}** to the list.${skipped}${inServer}`);
}

async function run(ctx) {
  const [sub = '', ...args] = ctx.args;
  const g = ctx.guild.id;
  const usage = `\`${ctx.prefix} help nova\` lists the commands.`;
  switch (sub.toLowerCase()) {
    case 'add':
      return add(ctx, args);
    case 'remove': case 'check': case 'chill': case 'unchill': {
      const id = await who(ctx, args[0]);
      if (!id) return reply(ctx.msg, 'bad', `Mention them or give their user id. ${usage}`);
      const s = sub.toLowerCase();
      if (s === 'remove') return reply(ctx.msg, ...((await nova.remove(g, id)) ? ['ok', `<@${id}> is off the list.`] : ['warn', `<@${id}> wasn't on the list.`]));
      if (s === 'chill') return await nova.setChill(g, id, true, ctx.member.id), reply(ctx.msg, 'ok', `<@${id}> is marked chill. No alerts about them.`);
      if (s === 'unchill') return reply(ctx.msg, ...((await nova.setChill(g, id, false)) ? ['ok', `<@${id}> is no longer marked chill.`] : ['warn', `<@${id}> wasn't marked chill.`]));
      const row = await nova.entry(g, id);
      const here = ctx.guild.members.cache.has(id) ? 'They are in the server.' : 'They are not in the server.';
      const state = !row?.listed ? (row?.chill ? 'Not on the list (marked chill).' : 'Not on the list.')
        : `**On the list**${row.chill ? ', marked chill' : ''}.${row.note ? `\nNote: ${row.note}` : ''}\nAdded by <@${row.added_by}>.`;
      return reply(ctx.msg, row?.listed && !row.chill ? 'bad' : 'ok', `<@${id}> \`${id}\`\n${state}\n${here}`);
    }
    case 'scan':
      return sendList(ctx, 'Listed and in the server', (await nova.listed(g)).filter((r) => !r.chill && ctx.guild.members.cache.has(r.user_id)));
    case 'list':
      return sendList(ctx, 'Watchlist', await nova.listed(g));
    case 'chilled':
      return sendList(ctx, 'Marked chill', await nova.chilled(g));
    case 'channel': {
      const off = args[0]?.toLowerCase() === 'off';
      const ch = off ? null : resolveChannel(ctx.guild, args[0]);
      if (!off && !ch?.isTextBased()) return reply(ctx.msg, 'bad', 'Mention a text channel, or `off`.');
      await setSetting(g, 'nova_channel', ch?.id ?? null);
      return reply(ctx.msg, 'ok', ch ? `Alerts go to ${ch}.` : 'Alerts go to the mod log.');
    }
    default:
      return reply(ctx.msg, 'frost', usage);
  }
}

export default { name: 'nova', perm: 'mod', hidden: true, usage: 'nova <add|remove|check|scan|list|chill|unchill|chilled|channel>', desc: 'The watchlist', run };
