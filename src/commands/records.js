// Written records: `sanction` (a ban or other action done outside the bot) and `partner` (proof that
// a partner server posted us). Pictures stay on the bot's own Discord message; the DB keeps the link.
import { sql } from '../db.js';
import { embed, reply, sanctionlog, truncate, resolveUser } from '../util.js';
import { proofFiles } from './warnings.js';

const ACTIONS = { ban: 'ban', banned: 'ban', kick: 'kick', kicked: 'kick', mute: 'mute', muted: 'mute', timeout: 'mute', warn: 'warning', warned: 'warning' };
const when = (d) => `<t:${Math.floor(d.getTime() / 1000)}:R>`;
const proofLink = (url) => (url ? ` [📎](${url})` : '');

/**
 * Who an argument means: a mention or id, else an exact username among members and bans.
 * A name that matches nobody is kept as written (no partial matches: that could blame the wrong person).
 */
async function subject(ctx, arg) {
  const user = await resolveUser(ctx.client, arg);
  if (user) return { id: user.id, tag: user.username };
  const name = arg.replace(/^@/, '').toLowerCase();
  const found = await ctx.guild.members.fetch({ query: name, limit: 20 }).catch(() => null);
  const member = found?.find((m) => m.user.username.toLowerCase() === name);
  if (member) return { id: member.id, tag: member.user.username };
  const banned = (await ctx.guild.bans.fetch({ limit: 1000 }).catch(() => null))?.find((b) => b.user.username.toLowerCase() === name);
  return banned ? { id: banned.user.id, tag: banned.user.username } : { id: null, tag: arg.replace(/^@/, '') };
}

/** Text after the first `n` words of the message, line breaks kept. */
const after = (ctx, n) => ctx.msg.content.trim().slice(ctx.prefix.length).trim().replace(new RegExp(`^(\\S+\\s*){${n}}`), '').trim();

async function sanction(ctx) {
  const usage = `Usage: \`${ctx.prefix} sanction @user|id|username [ban|kick|mute|warn] <reason>\` (attach the screenshots)`;
  if (!ctx.args[0]) return reply(ctx.msg, 'bad', usage);
  const who = await subject(ctx, ctx.args[0]);
  let action = ACTIONS[ctx.args[1]?.toLowerCase()];
  const reason = after(ctx, action ? 3 : 2).slice(0, 1000);
  if (!reason) return reply(ctx.msg, 'bad', `Give a reason.\n${usage}`);
  action ??= who.id && (await ctx.guild.bans.fetch({ user: who.id, force: true }).catch(() => null)) ? 'ban' : 'note';

  const proof = await proofFiles(ctx);
  const [{ id }] = await sql`insert into frostbot.sanctions (guild_id, user_id, user_tag, action, reason, mod_id)
    values (${ctx.guild.id}, ${who.id}, ${who.tag}, ${action}, ${reason}, ${ctx.member.id}) returning id`;
  const lines = [
    `**User:** ${who.id ? `<@${who.id}> \`${who.tag}\` (\`${who.id}\`)` : `\`${who.tag}\``}`,
    `**Result:** ${action}`,
    `**Reason:** ${reason}`,
    `**Mod:** ${ctx.member}`,
    proof.files.length && `**Proof:** ${proof.files.length} file(s) attached`,
  ].filter(Boolean).join('\n');
  const sent = await ctx.msg.reply({
    embeds: [embed('ok', `📝 Sanction #${id} recorded for **${who.tag}** (${action}). This only writes it down.${proof.note ? `\n${proof.note}` : ''}`)],
    files: proof.files,
    allowedMentions: { repliedUser: false },
  });
  const logged = await sanctionlog(ctx.guild, embed('bad', lines, `Sanction #${id}`), proof.files);
  await sql`update frostbot.sanctions set link = ${logged?.url ?? sent.url} where id = ${id}`;
}

async function sanctions(ctx) {
  const who = ctx.args[0] ? await subject(ctx, ctx.args[0]) : null;
  const rows = await sql`select * from frostbot.sanctions where guild_id = ${ctx.guild.id}
    ${who ? sql`and (user_id = ${who.id} or lower(user_tag) = ${who.tag.toLowerCase()})` : sql``} order by id desc limit 15`;
  if (!rows.length) return reply(ctx.msg, 'ok', who ? `Nothing recorded for **${who.tag}**.` : 'No sanctions recorded yet.');
  const lines = rows.map((r) => `**#${r.id}** \`${r.user_tag}\` · ${r.action} · ${when(r.created_at)} by <@${r.mod_id}>: ${truncate(r.reason, 120)}${proofLink(r.link)}`);
  await reply(ctx.msg, 'warn', lines.join('\n').slice(0, 4000), who ? `Sanctions: ${who.tag}` : 'Latest sanctions');
}

async function findPartners(ctx, query) {
  const id = query.match(/^<@!?(\d+)>$|^(\d{17,20})$/)?.slice(1).find(Boolean) ?? null;
  const like = `%${query.replace(/[\\%_]/g, '\\$&')}%`;
  const rows = await sql`select * from frostbot.partner_proofs where guild_id = ${ctx.guild.id}
    ${query ? sql`and (sender_id = ${id} or sender_tag ilike ${like} or server ilike ${like})` : sql``} order by id desc limit 15`;
  if (!rows.length) return reply(ctx.msg, 'warn', query ? 'No partner proof matches that.' : 'No partner proof saved yet.');
  const lines = rows.map((r) => `**#${r.id}** ${truncate(r.server, 80)} · from <@${r.sender_id}> \`${r.sender_tag ?? r.sender_id}\` · ${when(r.created_at)}${proofLink(r.link)}`);
  return reply(ctx.msg, 'frost', lines.join('\n').slice(0, 4000), 'Partner proof');
}

async function partner(ctx) {
  const usage = `Usage: \`${ctx.prefix} partner @whoSentIt <server name or invite>\` with the screenshot attached\n\`${ctx.prefix} partner find [who or server]\``;
  if (!ctx.args[0]) return reply(ctx.msg, 'bad', usage);
  if (['find', 'list', 'search', 'lookup'].includes(ctx.args[0].toLowerCase())) return findPartners(ctx, ctx.args.slice(1).join(' '));
  const who = await subject(ctx, ctx.args[0]);
  const server = ctx.args.slice(1).join(' ').slice(0, 200);
  if (!who.id) return reply(ctx.msg, 'bad', `Mention whoever sent it, or give their id.\n${usage}`);
  if (!server) return reply(ctx.msg, 'bad', `Which server is it?\n${usage}`);
  if (!ctx.msg.attachments.size) return reply(ctx.msg, 'bad', `Attach the screenshot.\n${usage}`);
  const proof = await proofFiles(ctx);
  if (!proof.files.length) return reply(ctx.msg, 'bad', proof.note || "Couldn't keep those files.");

  const sent = await ctx.msg.reply({
    embeds: [embed('ok', `🤝 Partner proof saved: **${server}**, sent by <@${who.id}>.\n${proof.note}`)],
    files: proof.files,
    allowedMentions: { parse: [], repliedUser: false },
  });
  await sql`insert into frostbot.partner_proofs (guild_id, sender_id, sender_tag, server, mod_id, link)
    values (${ctx.guild.id}, ${who.id}, ${who.tag}, ${server}, ${ctx.member.id}, ${sent.url})`;
}

export default [
  { name: 'sanction', perm: 'mod', usage: 'sanction @user|id|username [ban|kick|mute|warn] <reason>  (attach screenshots)', desc: 'Write down a ban or other action done without the bot (does not punish anyone)', run: sanction },
  { name: 'sanctions', perm: 'mod', usage: 'sanctions [@user|username]', desc: 'Recorded sanctions, newest first', run: sanctions },
  { name: 'partner', aliases: ['partners'], perm: 'mod', usage: 'partner @whoSentIt <server>  (attach screenshot)  ·  partner find [who or server]', desc: "Save and look up partners' proof that they posted us", run: partner },
];
