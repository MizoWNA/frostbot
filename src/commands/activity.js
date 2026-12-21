// `activity`: is someone really around? Anyone can check themselves; mods can check others and
// list who has gone quiet.
import { reply, resolveUser } from '../util.js';
import { isMod } from '../perms.js';
import { everyone, memberActivity, statusOf, flushActivity, WINDOW } from '../features/activity.js';

const DOT = { Active: '🟢', Casual: '🟡', Quiet: '🟠', Inactive: '🔴', New: '🔵' };
const WEEKDAYS = ['Sundays', 'Mondays', 'Tuesdays', 'Wednesdays', 'Thursdays', 'Fridays', 'Saturdays'];
const ts = (d, style) => `<t:${Math.floor(d.getTime() / 1000)}:${style}>`;
const bars = (values) => {
  const max = Math.max(...values, 1);
  return values.map((v) => (v ? '▁▂▃▄▅▆▇█'[Math.ceil((v / max) * 8) - 1] : '·')).join('');
};

/** The busiest 3-hour stretch of the day, shown in the reader's own time zone. */
function window3(hours) {
  const sums = hours.map((_, h) => hours[h] + hours[(h + 1) % 24] + hours[(h + 2) % 24]);
  if (!Math.max(...sums)) return null;
  const start = sums.indexOf(Math.max(...sums));
  const at = (h) => ts(new Date(new Date().setUTCHours(h, 0, 0, 0)), 't');
  return `${at(start)} to ${at((start + 3) % 24)}`;
}

async function one(ctx, member) {
  const a = await memberActivity(member.id);
  const status = statusOf(a.days, member.joinedTimestamp);
  const perWeekday = WEEKDAYS.map((_, w) => a.calendar.filter((d) => d.date.getUTCDay() === w && d.around).length);
  const best = Math.max(...perWeekday);
  const top = WEEKDAYS.filter((_, w) => best > 1 && perWeekday[w] === best);
  const hours = window3(a.hours);
  const lines = [
    `${DOT[status]} **${status}** · around **${a.days}** of the last ${WINDOW} days`,
    `\`${bars(a.calendar.map((d) => (d.around ? Math.max(1, d.msgs) : 0)))}\` oldest → today`,
    `**Last seen:** ${a.last ? ts(a.last, 'R') : 'never'}`,
    `**Messages:** ${a.msgs.toLocaleString('en-US')} · **Reactions:** ${a.reacts} · **Voice:** ${(a.voice / 60).toFixed(1)} h`,
    hours && `**Usually around:** ${hours}`,
    top.length && top.length < 3 && `**Busiest days:** ${top.join(' and ')}`,
  ].filter(Boolean);
  return reply(ctx.msg, 'frost', lines.join('\n'), `Activity: ${member.user.username}`);
}

async function quiet(ctx) {
  const seen = await everyone();
  const members = [...ctx.guild.members.cache.values()].filter((m) => !m.user.bot);
  const rows = members.map((m) => {
    const a = seen.get(m.id);
    return { m, days: a?.days ?? 0, last: a?.last ?? null, status: statusOf(a?.days ?? 0, m.joinedTimestamp) };
  });
  const count = (s) => rows.filter((r) => r.status === s).length;
  const gone = rows.filter((r) => r.status === 'Inactive' || r.status === 'Quiet').sort((a, b) => (a.last?.getTime() ?? 0) - (b.last?.getTime() ?? 0));
  const summary = Object.keys(DOT).map((s) => `${DOT[s]} ${s} **${count(s)}**`).join(' · ');
  const list = gone.map((r) => `${r.status.padEnd(8)}  ${r.last ? r.last.toISOString().slice(0, 10) : 'never     '}  ${r.m.user.username} (${r.m.id})`);
  return ctx.msg.reply({
    content: `${summary}\nQuiet and inactive members, longest gone first (status, last seen, name):`,
    files: [{ attachment: Buffer.from(list.join('\n') || 'Nobody.'), name: 'quiet-members.txt' }],
    allowedMentions: { parse: [], repliedUser: false },
  });
}

async function activity(ctx) {
  const arg = ctx.args[0]?.toLowerCase();
  await flushActivity();
  if (arg === 'quiet' || arg === 'inactive') {
    if (!isMod(ctx.member)) return reply(ctx.msg, 'bad', 'Only mods can see that list.');
    return quiet(ctx);
  }
  if (!arg || arg === 'me') return one(ctx, ctx.member);
  let id = (await resolveUser(ctx.client, ctx.args[0]))?.id;
  if (!id) {
    const found = await ctx.guild.members.fetch({ query: arg.replace(/^@/, ''), limit: 10 }).catch(() => null);
    id = found?.find((m) => m.user.username.toLowerCase() === arg.replace(/^@/, ''))?.id;
  }
  const member = id && (await ctx.guild.members.fetch(id).catch(() => null));
  if (!member) return reply(ctx.msg, 'bad', `Nobody here matches that. Try \`${ctx.prefix} activity @someone\`.`);
  if (member.id !== ctx.member.id && !isMod(ctx.member)) return reply(ctx.msg, 'bad', 'You can only check your own activity.');
  return one(ctx, member);
}

export default [
  { name: 'activity', aliases: ['active'], perm: null, usage: 'activity [@user]  ·  activity quiet (mods)', desc: 'How often someone is really around; mods can check others and list quiet members', run: activity },
];
