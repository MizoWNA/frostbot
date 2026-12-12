// `frst todo`: a personal to-do list. Every query is scoped to the author's own user id, so
// nobody can see, tick off or delete anyone else's tasks. Tasks keep their number (#1, #2…).
import { EmbedBuilder } from 'discord.js';
import { sql } from '../db.js';
import { reply, COLORS } from '../util.js';
import { sendPaged } from './helpui.js';

const MAX_OPEN = 200;
const MAX_LEN = 300;
const PER_PAGE = 15;

const nums = (args) => [...new Set(args.join(' ').split(/[\s,]+/).map((a) => a.replace(/^#/, '')).filter((a) => /^\d{1,6}$/.test(a)).map(Number))];

async function list(ctx, showDone) {
  const me = ctx.msg.author;
  const rows = showDone
    ? await sql`select num, text, done, created_at from frostbot.todos where user_id = ${me.id} order by done, num`
    : await sql`select num, text, done, created_at from frostbot.todos where user_id = ${me.id} and not done order by num`;
  const [{ done }] = await sql`select count(*) filter (where done)::int as done from frostbot.todos where user_id = ${me.id}`;
  const p = ctx.prefix;
  const head = (e) => e.setColor(COLORS.frost).setAuthor({ name: `${me.displayName ?? me.username}'s to-do list`, iconURL: me.displayAvatarURL() });
  if (!rows.length) {
    return ctx.msg.reply({
      embeds: [head(new EmbedBuilder()).setDescription(`${showDone ? 'Nothing here yet.' : 'All done! ✨'}\nAdd one with \`${p} todo add <task>\`.`)
        .setFooter({ text: done && !showDone ? `${done} finished · ${p} todo all shows them` : 'Only you can see and change your list' })],
      allowedMentions: { repliedUser: false },
    });
  }
  const open = rows.filter((r) => !r.done).length;
  const pages = [];
  for (let i = 0; i < rows.length; i += PER_PAGE) {
    const lines = rows.slice(i, i + PER_PAGE).map((r) => (r.done ? `☑️ ~~**#${r.num}** ${r.text}~~` : `⬜ **#${r.num}** ${r.text}`));
    pages.push(head(new EmbedBuilder())
      .setDescription(lines.join('\n').slice(0, 4096))
      .setFooter({ text: `${open} open${done ? ` · ${done} done` : ''} · ${p} todo done <#> · ${p} todo help` }));
  }
  const menu = pages.map((_, i) => ({ label: `Tasks ${i * PER_PAGE + 1}–${Math.min(rows.length, (i + 1) * PER_PAGE)}`, emoji: '📝' }));
  return sendPaged(ctx.msg, pages, menu);
}

async function run(ctx) {
  const me = ctx.msg.author.id;
  const p = ctx.prefix;
  const [sub = '', ...rest] = ctx.args;
  const action = sub.toLowerCase();
  // Everything after the subcommand, as typed (keeps capitals and spacing).
  const raw = ctx.msg.content.trim().slice(ctx.prefix.length).trim().replace(/^\S+\s+\S+\s*/, '').trim();

  if (!action || action === 'list') return list(ctx, false);
  if (action === 'all') return list(ctx, true);

  if (action === 'add' || action === 'new') {
    if (!raw) return reply(ctx.msg, 'warn', `Usage: \`${p} todo add <task>\``);
    if (raw.length > MAX_LEN) return reply(ctx.msg, 'warn', `Keep it under ${MAX_LEN} characters.`);
    const [{ open }] = await sql`select count(*)::int as open from frostbot.todos where user_id = ${me} and not done`;
    if (open >= MAX_OPEN) return reply(ctx.msg, 'warn', `You have ${open} open tasks. Finish or remove some first.`);
    const [row] = await sql`insert into frostbot.todos (user_id, num, text)
      values (${me}, (select coalesce(max(num), 0) + 1 from frostbot.todos where user_id = ${me}), ${raw}) returning num`;
    return reply(ctx.msg, 'ok', `Added **#${row.num}**: ${raw}`);
  }

  if (['done', 'check', 'finish', 'undo', 'uncheck', 'remove', 'delete', 'rm', 'del'].includes(action)) {
    const which = nums(rest);
    if (!which.length) return reply(ctx.msg, 'warn', `Which task? e.g. \`${p} todo ${action} 3\` (or several: \`${p} todo ${action} 3 5\`).`);
    const remove = ['remove', 'delete', 'rm', 'del'].includes(action);
    const undo = action === 'undo' || action === 'uncheck';
    const rows = remove
      ? await sql`delete from frostbot.todos where user_id = ${me} and num = any(${which}) returning num`
      : await sql`update frostbot.todos set done = ${!undo}, done_at = ${undo ? null : sql`now()`}
                  where user_id = ${me} and num = any(${which}) returning num`;
    const hit = rows.map((r) => `#${r.num}`).join(', ');
    const miss = which.filter((n) => !rows.some((r) => r.num === n)).map((n) => `#${n}`);
    if (!rows.length) return reply(ctx.msg, 'warn', `You don't have task ${miss.join(', ')}.`);
    const verb = remove ? 'Removed' : undo ? 'Reopened' : 'Done';
    return reply(ctx.msg, 'ok', `${verb}: ${hit}${miss.length ? ` (you don't have ${miss.join(', ')})` : ''}${!remove && !undo ? ' ✅' : ''}`);
  }

  if (action === 'edit') {
    const [n] = nums(rest.slice(0, 1));
    const text = raw.replace(/^#?\d+\s*/, '').trim();
    if (!n || !text) return reply(ctx.msg, 'warn', `Usage: \`${p} todo edit <#> <new text>\``);
    if (text.length > MAX_LEN) return reply(ctx.msg, 'warn', `Keep it under ${MAX_LEN} characters.`);
    const rows = await sql`update frostbot.todos set text = ${text} where user_id = ${me} and num = ${n} returning num`;
    return rows.length ? reply(ctx.msg, 'ok', `Updated **#${n}**: ${text}`) : reply(ctx.msg, 'warn', `You don't have task #${n}.`);
  }

  if (action === 'clear') {
    const rows = await sql`delete from frostbot.todos where user_id = ${me} and done returning num`;
    return reply(ctx.msg, 'ok', rows.length ? `Cleared ${rows.length} finished task${rows.length === 1 ? '' : 's'}.` : 'No finished tasks to clear.');
  }

  return reply(ctx.msg, 'frost', [
    `\`${p} todo\` your open tasks · \`${p} todo all\` including finished ones`,
    `\`${p} todo add <task>\` · \`${p} todo edit <#> <text>\``,
    `\`${p} todo done <#>\` (several: \`done 2 5 7\`) · \`${p} todo undo <#>\``,
    `\`${p} todo remove <#>\` · \`${p} todo clear\` removes finished ones`,
    '',
    'Your list is yours alone: nobody else can see it or change it.',
  ].join('\n'), '📝 To-do list');
}

export default [
  {
    name: 'todo',
    aliases: ['todos', 'task', 'tasks'],
    perm: null,
    fromMirror: true,
    desc: 'Your own private to-do list (add, done, edit, remove)',
    usage: 'todo [add <task> | done <#> | undo <#> | edit <#> <text> | remove <#> | all | clear]',
    run,
  },
];
