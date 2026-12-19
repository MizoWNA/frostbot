import { AttachmentBuilder } from 'discord.js';
import { embed, reply, parseIntStrict, truncate } from '../util.js';
import { findRaids, describe, where, renderRaidMap } from '../features/grief.js';

export default [
  {
    name: 'raids',
    aliases: ['grief', 'raidmap'],
    perm: 'mod',
    usage: 'raids [days] [player] [--nether] [--text]',
    desc: 'Who is breaking, looting or killing in chunks other players built (a map plus the worst cases)',
    async run(ctx) {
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
