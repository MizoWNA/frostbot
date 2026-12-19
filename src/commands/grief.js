import { AttachmentBuilder } from 'discord.js';
import { embed, reply, parseIntStrict, truncate } from '../util.js';
import { findRaids, describe, where, renderRaidMap, renderMap, loadBase, loadHomes, loadGroups, resolveNames, groupTogether, ungroup } from '../features/grief.js';

export default [
  {
    name: 'map',
    aliases: ['worldmap'],
    perm: 'mod',
    usage: 'map [raids]',
    desc: 'The world map with everyone\'s home on it (add "raids" for recent raids too). Mods only: it shows where people live.',
    async run(ctx) {
      const withRaids = ctx.args[0]?.toLowerCase() === 'raids';
      const [base, homes, raids] = await Promise.all([loadBase(), loadHomes(), withRaids ? findRaids(7) : []]);
      const sub = `${homes.length} home(s)${withRaids ? ` · ${raids.length} raid case(s), last 7 days` : ''}${base ? ` · terrain from ${base.at.toISOString().slice(0, 10)}` : ''}`;
      const png = await renderMap({ raids, homes, base, title: 'Frostonia', subtitle: sub });
      await ctx.msg.reply({ files: [new AttachmentBuilder(png, { name: 'map.png' })], allowedMentions: { repliedUser: false } });
    },
  },
  {
    name: 'raids',
    aliases: ['grief', 'raidmap'],
    perm: 'mod',
    usage: 'raids [days] [player] [--nether] [--text]  ·  raids together <name> <name>…  ·  raids apart <name>  ·  raids groups',
    desc: 'Who is breaking, looting or killing in chunks other players built (a map plus the worst cases)',
    async run(ctx) {
      const sub = ctx.args[0]?.toLowerCase();
      if (sub === 'together' || sub === 'group') {
        const { found, missing } = await resolveNames(ctx.args.slice(1));
        if (missing.length) return reply(ctx.msg, 'bad', `I don't know the Minecraft name(s): ${missing.map((m) => `**${m}**`).join(', ')}.`);
        if (found.length < 2) return reply(ctx.msg, 'bad', `Give two or more names.\nUsage: \`${ctx.prefix} raids together <name> <name>\``);
        const all = await groupTogether(found.map((f) => f.uuid));
        return reply(ctx.msg, 'ok', `🏠 **${found.map((f) => f.name).join(', ')}** live together now (${all.length} in the household). They won't show up as raiding each other.`);
      }
      if (sub === 'apart' || sub === 'ungroup') {
        const { found, missing } = await resolveNames(ctx.args.slice(1, 2));
        if (!found.length) return reply(ctx.msg, 'bad', `I don't know **${missing[0] ?? 'that name'}**.`);
        const was = await ungroup(found[0].uuid);
        return reply(ctx.msg, was ? 'ok' : 'warn', was ? `**${found[0].name}** is no longer in a household.` : `**${found[0].name}** wasn't in a household.`);
      }
      if (sub === 'groups') {
        const groups = loadGroups();
        if (!groups.length) return reply(ctx.msg, 'info', `No households yet. Add one with \`${ctx.prefix} raids together <name> <name>\`.`);
        const { sql } = await import('../db.js');
        const names = new Map((await sql`select mc_uuid, mc_name from frostbot.mc_stats`).map((r) => [r.mc_uuid, r.mc_name]));
        return reply(ctx.msg, 'info', groups.map((g) => '🏠 ' + g.map((u) => names.get(u) ?? u.slice(0, 8)).join(', ')).join('\n'), 'Households');
      }
      const args = ctx.args.filter((a) => !a.startsWith('--'));
      const flag = (f) => ctx.args.includes(f);
      const days = Math.min(90, parseIntStrict(args.find((a) => /^\d{1,2}$/.test(a))) ?? 7);
      const who = args.find((a) => !/^\d{1,2}$/.test(a));
      const dim = flag('--nether') ? 'world_nether' : 'world';
      const raids = await findRaids(days, { who, dim });
      if (!raids.length) return reply(ctx.msg, 'ok', `No raids recorded in the last ${days} day(s)${who ? ` for **${who}**` : ''}.\n-# Tracking started when the plugin was updated; older activity isn't in it.`);
      const lines = raids.slice(0, 12).map((r, i) =>
        `**${i + 1}. ${r.player}** in **${r.owner}'s** area (${where(r)}): ${describe(r.what)} · <t:${Math.floor(r.last.getTime() / 1000)}:R>`);
      const text = embed('warn', truncate(lines.join('\n'), 3900), `🗺️ Raids, last ${days} day(s)${who ? ` · ${who}` : ''}`);
      const files = flag('--text') ? [] : [new AttachmentBuilder(await renderRaidMap(raids, 'Raid map', `last ${days} day(s) · ${raids.length} case(s) · dots are chunks, bigger = more`), { name: 'raids.png' })];
      if (files.length) text.setImage('attachment://raids.png');
      text.setFooter({ text: 'A player breaking in a chunk someone else built. Friends building together show up too, so check before you act.' });
      await ctx.msg.reply({ embeds: [text], files, allowedMentions: { repliedUser: false } });
    },
  },
];
