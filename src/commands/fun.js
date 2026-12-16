// Fun commands. `asialock`: like an uwulock, but everything the person says comes out the way
// asia types (see features/asiafy.js), at an adjustable typo intensity.
import { reply, resolveMember, parseDuration, fmtDuration } from '../util.js';
import { lock, unlock, getLock, listLocks } from '../features/speechlock.js';
import { asiafy, MAX_LEVEL } from '../features/asiafy.js';
import { getSetting, setSetting } from '../settings.js';

/** The server's default level (`asialock default <n>`), else 2 = how asia actually types. */
const defaultLevel = (guildId) => Number(getSetting(guildId, 'asialock_level')) || 2;

/** Mods can lock people below them (or themselves); nobody can lock the owner or a bot. */
function lockError(ctx, target) {
  const g = ctx.guild;
  if (target.user.bot) return 'Bots already type perfectly.';
  if (target.id === ctx.member.id) return null;
  if (target.id === g.ownerId) return 'The owner is immune.';
  if (ctx.member.id !== g.ownerId && target.roles.highest.position >= ctx.member.roles.highest.position) return `${target} is at or above your role.`;
  return null;
}

const usage = (p, g) => [
  `Default level here: **${defaultLevel(g)}**`,
  `\`${p} asialock @user [1-${MAX_LEVEL}] [duration]\` · lock someone (level = how many typos; 2 is how asia actually types)`,
  `\`${p} asialock default <1-${MAX_LEVEL}>\` · the level used when you don't give one`,
  `\`${p} asialock level @user <1-${MAX_LEVEL}>\` · change how intense it is`,
  `\`${p} asialock remove @user\` (or \`${p} unasialock @user\`) · \`${p} asialock list\` · \`${p} asialock try <text>\``,
].join('\n');

async function run(ctx) {
  const p = ctx.prefix;
  const [first, ...rest] = ctx.args;
  const sub = first?.toLowerCase();
  if (!first || sub === 'help') return reply(ctx.msg, 'frost', usage(p, ctx.guild.id), '🎭 asialock');

  if (sub === 'default' || sub === 'rate') {
    if (!rest[0]) return reply(ctx.msg, 'frost', `Default level: **${defaultLevel(ctx.guild.id)}**. Change it with \`${p} asialock default <1-${MAX_LEVEL}>\`.`, '🎭 asialock');
    const n = Number(rest[0]);
    if (!Number.isInteger(n) || n < 1 || n > MAX_LEVEL) return reply(ctx.msg, 'bad', `The default has to be 1 to ${MAX_LEVEL}.`);
    await setSetting(ctx.guild.id, 'asialock_level', String(n));
    return reply(ctx.msg, 'ok', `New asialocks start at level **${n}** now. ${asiafy('like this', n)}\n-# Existing locks keep theirs; \`${p} asialock level @user <n>\` changes one.`);
  }

  if (sub === 'list') {
    const all = listLocks(ctx.guild.id);
    if (!all.length) return reply(ctx.msg, 'frost', 'Nobody is asialocked right now.', '🎭 asialock');
    return reply(ctx.msg, 'frost', all.map((l) => `<@${l.user_id}> · level ${l.level}${l.expires_at ? ` · ends <t:${Math.floor(new Date(l.expires_at) / 1000)}:R>` : ''}`).join('\n'), `🎭 asialocked (${all.length})`);
  }
  if (sub === 'try' || sub === 'test') {
    const lvl = /^[1-9]$/.test(rest[0] ?? '') ? Number(rest.shift()) : defaultLevel(ctx.guild.id);
    const text = rest.join(' ');
    if (!text) return reply(ctx.msg, 'warn', `\`${p} asialock try [level] <text>\``);
    return ctx.msg.reply({ content: asiafy(text, lvl).slice(0, 2000), allowedMentions: { parse: [], repliedUser: false } });
  }
  if (sub === 'remove' || sub === 'off' || sub === 'unlock') return remove(ctx, rest[0]);

  const levelOnly = sub === 'level' || sub === 'intensity';
  const args = levelOnly ? rest : ctx.args;
  const target = await resolveMember(ctx.guild, args[0]);
  if (!target) return reply(ctx.msg, 'bad', `Couldn't find that member.\n${usage(p, ctx.guild.id)}`);
  const err = lockError(ctx, target);
  if (err) return reply(ctx.msg, 'bad', err);

  let level = null;
  let ms = null;
  for (const a of args.slice(1)) {
    if (/^\d+$/.test(a) && Number(a) >= 1 && Number(a) <= MAX_LEVEL) level = Number(a);
    else if (parseDuration(a)) ms = parseDuration(a);
    else return reply(ctx.msg, 'bad', `\`${a}\` isn't a level (1-${MAX_LEVEL}) or a duration (like 30m, 2h).`);
  }
  const existing = getLock(ctx.guild.id, target.id);
  if (levelOnly) {
    if (!existing) return reply(ctx.msg, 'warn', `${target} isn't asialocked.`);
    if (!level) return reply(ctx.msg, 'bad', `Give a level from 1 to ${MAX_LEVEL}.`);
    await lock(ctx.guild.id, target.id, level, ctx.member.id, existing.expires_at);
    return reply(ctx.msg, 'ok', `${target} is now at level **${level}**. ${asiafy('good luck typing', level)}`);
  }
  level ??= existing?.level ?? defaultLevel(ctx.guild.id);
  const until = ms ? new Date(Date.now() + ms) : null;
  await lock(ctx.guild.id, target.id, level, ctx.member.id, until);
  return reply(ctx.msg, 'ok', `🎭 ${target} is ${existing ? 'still' : 'now'} asialocked at level **${level}**${ms ? ` for ${fmtDuration(ms)}` : ''}. ${asiafy('have fun typing', level)}\n-# \`${p} unasialock @user\` undoes it`);
}

async function remove(ctx, arg) {
  const target = await resolveMember(ctx.guild, arg);
  if (!target) return reply(ctx.msg, 'bad', `Usage: \`${ctx.prefix} unasialock @user\``);
  const err = lockError(ctx, target);
  if (err && target.id !== ctx.member.id) return reply(ctx.msg, 'bad', err);
  if (target.id === ctx.member.id && ctx.member.id !== ctx.guild.ownerId && getLock(ctx.guild.id, target.id)?.locked_by !== ctx.member.id) {
    return reply(ctx.msg, 'bad', 'Nice try. Someone else has to unlock you.');
  }
  const was = await unlock(ctx.guild.id, target.id);
  return reply(ctx.msg, was ? 'ok' : 'warn', was ? `${target} can type normally again.` : `${target} wasn't asialocked.`);
}

export default [
  {
    name: 'asialock',
    aliases: ['alock', 'asia'],
    perm: 'mod',
    usage: 'asialock @user [1-5] [duration] | level | default | remove | list | try',
    desc: 'Everything they say comes out the way asia types (adjustable typo level)',
    run,
  },
  {
    name: 'unasialock',
    aliases: ['unalock'],
    perm: 'mod',
    usage: 'unasialock @user',
    desc: 'Undo an asialock',
    run: (ctx) => remove(ctx, ctx.args[0]),
  },
];
