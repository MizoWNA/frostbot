// `frst mc ...`: Matchbox (Minecraft) linking, gamemaster channel and game control.
import { ChannelType } from 'discord.js';
import { reply, resolveChannel, embed, modlog } from '../util.js';
import { setSetting } from '../settings.js';
import { chatChannelId, mcServerState } from '../features/mcchat.js';
import { isAdmin, isMod } from '../perms.js';
import grief from './grief.js';
import { mcStartConfigured, pressStart, waitForOnline } from '../features/mcstart.js';
import { profileCmd, playrolesCmd } from './frost.js';
import { commandCard } from './helpui.js';
import {
  claimChannel, releaseChannel, gameChannelId, currentGame, releaseAll,
  redeemLinkCode, unlink, listLinks, runServerCommand, linkOf, runConsoleCommand,
  newsText, addNews, currentNews, clearNews,
} from '../features/matchbox.js';

const NAME = /^[A-Za-z0-9_-]{1,32}$/;
const MAP = /^[A-Za-z0-9_-]{1,32}$/;
// Game control commands, forwarded to the Minecraft server's console as "matchbox <verb> <name>".
const SERVER_VERBS = new Set(['create', 'start', 'forcestart', 'stop', 'skip']);
const stripColors = (s) => s.replace(/§./g, '');


const MC_COMMAND = { name: 'mc', desc: 'The Minecraft server: linking, profiles, news, console and Matchbox games', aliases: ['matchbox'], perm: null };
const mcPermLabel = () => 'Everyone (admin parts need the admin role)';

async function run(ctx) {
  const [sub = 'status', arg] = ctx.args.map((a, i) => (i === 0 ? a.toLowerCase() : a));
  const admin = isAdmin(ctx.member);
  const needAdmin = () => reply(ctx.msg, 'bad', 'Only admins can do that.');

  // `mc map` / `mc raids` are the world map and raid map; Matchbox's maps are under `mc matchbox map`.
  // (`matchbox map`, using the alias, still means Matchbox's.)
  const viaAlias = ctx.msg.content.trim().slice(ctx.prefix.length).trim().toLowerCase().startsWith('matchbox');
  if (sub === 'matchbox') return run({ ...ctx, args: ctx.args.slice(1), matchbox: true });
  if (!viaAlias && !ctx.matchbox && (sub === 'map' || sub === 'raids')) {
    if (!isMod(ctx.member)) return reply(ctx.msg, 'bad', 'Only mods can see that: it shows where people live.');
    return grief.find((c) => c.name === sub).run({ ...ctx, args: ctx.args.slice(1) });
  }

  if (sub === 'link') {
    if (!arg) return reply(ctx.msg, 'warn', 'Type `/link` in Minecraft first, then use the code it gives you here.');
    const name = await redeemLinkCode(arg, ctx.member.id);
    return name
      ? reply(ctx.msg, 'ok', `Linked to **${name}** in Minecraft. You can play now!`)
      : reply(ctx.msg, 'bad', "That code is wrong or expired (they last 10 minutes). Get a new one with `/link` in game.");
  }
  if (sub === 'run') return runConsole(ctx);
  if (sub === 'start' && !arg) return startServer(ctx); // `mc start <lobby>` is Matchbox's game start
  if (sub === 'profile' || sub === 'p' || sub === 'stats') return profileCmd(ctx);
  if (sub === 'playroles') return playrolesCmd(ctx);
  if (sub === 'unlink') {
    const name = await unlink(ctx.member.id);
    return reply(ctx.msg, name ? 'ok' : 'warn', name ? `Unlinked from **${name}**. You can't play on the server until you link again.` : "You weren't linked.");
  }
  if (sub === 'status') {
    const ch = gameChannelId();
    const g = currentGame();
    const s = await mcServerState().catch(() => null);
    return reply(ctx.msg, 'frost', [
      `**Matchbox channel:** ${ch ? `<#${ch}>` : 'none (an admin runs `mc here` from a voice channel)'}`,
      `**Game:** ${g ? `\`${g.session}\`, ${g.phase === 'play' ? 'round in progress (muted)' : 'meeting'}` : 'none running'}`,
      `**Chat bridge:** ${chatChannelId() ? `<#${chatChannelId()}>` : 'off'} · server ${s ? `online (${s.online.length} playing)` : 'offline'}`,
    ].join('\n'), 'Minecraft');
  }

  if (!admin) return sub === 'help' ? ctx.msg.reply({ embeds: [commandCard(ctx, MC_COMMAND, mcPermLabel)], allowedMentions: { repliedUser: false } }) : needAdmin();

  if (sub === 'news') return news(ctx);
  if (sub === 'here') {
    const channel = ctx.member.voice?.channel;
    if (!channel || channel.guild.id !== ctx.guild.id || channel.type !== ChannelType.GuildVoice) {
      return reply(ctx.msg, 'warn', 'Join the voice channel you want to use first, then run this.');
    }
    await claimChannel(channel);
    return reply(ctx.msg, 'ok', `${channel} is now the Matchbox channel. I'll control mutes there while a game runs.`);
  }
  if (sub === 'leave') {
    await releaseChannel();
    return reply(ctx.msg, 'ok', "Left the Matchbox channel and unmuted everyone I'd muted.");
  }
  if (sub === 'unmute') {
    await releaseAll();
    return reply(ctx.msg, 'ok', "Unmuted everyone I'd muted and forgot any running game state.");
  }
  if (sub === 'chat') {
    if (arg?.toLowerCase() === 'off') {
      await setSetting(ctx.guild.id, 'mc_chat_channel', null);
      return reply(ctx.msg, 'ok', 'Minecraft chat bridge is off.');
    }
    const ch = resolveChannel(ctx.guild, arg) ?? ctx.msg.channel;
    if (!ch.isTextBased() || ch.isThread()) return reply(ctx.msg, 'warn', 'Pick a text channel.');
    await setSetting(ctx.guild.id, 'mc_chat_channel', ch.id);
    return reply(ctx.msg, 'ok', `${ch} is now the Minecraft chat channel: game chat shows up there and messages there go to the game.`);
  }
  if (sub === 'links') {
    const rows = await listLinks();
    return reply(ctx.msg, 'frost', rows.length ? rows.map((r) => `**${r.mc_name}** → <@${r.discord_id}>`).join('\n').slice(0, 4000) : 'Nobody is linked yet.', 'Minecraft links');
  }
  if (sub === 'map' || sub === 'maps') {
    const [, lobby, map] = ctx.args;
    if (!lobby) return serverReply(ctx, 'matchbox map');
    if (!map || !NAME.test(lobby) || !MAP.test(map)) {
      return reply(ctx.msg, 'warn', `Usage: \`${ctx.prefix} mc matchbox map <lobby> <map>\` (\`${ctx.prefix} mc matchbox map\` lists maps).`);
    }
    return serverReply(ctx, `matchbox map ${lobby} ${map.toLowerCase()}`);
  }
  if (sub === 'create' && ctx.args[2]) {
    const map = ctx.args[2];
    if (!arg || !NAME.test(arg) || !MAP.test(map)) return reply(ctx.msg, 'warn', `Usage: \`${ctx.prefix} mc create <name> [map]\`.`);
    return serverReply(ctx, `matchbox create ${arg} ${map.toLowerCase()}`);
  }
  if (sub === 'timer' || sub === 'timers') {
    const [, name, time] = ctx.args;
    let command = 'matchbox timer';
    if (name || time) {
      if (!name || !time || !/^[a-z-]{1,16}$/i.test(name) || !/^[0-9ms]{1,8}$/i.test(time)) {
        return reply(ctx.msg, 'warn', `Usage: \`${ctx.prefix} mc timer <name> <time>\`, e.g. \`${ctx.prefix} mc timer play 5m\` (\`${ctx.prefix} mc timer\` lists them).`);
      }
      command += ` ${name.toLowerCase()} ${time.toLowerCase()}`;
    }
    return serverReply(ctx, command);
  }
  if (SERVER_VERBS.has(sub)) {
    if (!arg || !NAME.test(arg)) return reply(ctx.msg, 'warn', `Usage: \`${ctx.prefix} mc ${sub} <name>\` (letters, numbers, - and _).`);
    return serverReply(ctx, `matchbox ${sub} ${arg}`);
  }
  return ctx.msg.reply({ embeds: [commandCard(ctx, MC_COMMAND, mcPermLabel)], allowedMentions: { repliedUser: false } });
}

/**
 * `mc run <command>`: Discord admins only, and the Frostonia plugin then only runs it when the
 * member's linked account is op on the server. Every attempt goes to the mod log.
 */
async function runConsole(ctx) {
  if (!isAdmin(ctx.member)) return reply(ctx.msg, 'bad', 'Only admins can run server commands (and their linked Minecraft account must be op).');
  const command = ctx.msg.content.trim().slice(ctx.prefix.length).trim()
    .replace(/^\S+\s+\S+/, '') // "mc run"
    .trim()
    .replace(/^(["'`“”‘’])([\s\S]*)\1$/, '$2') // optional quotes around it
    .replace(/^["“](.*)["”]$/s, '$1')
    .trim()
    .replace(/^\//, '');
  if (!command) return reply(ctx.msg, 'warn', `Usage: \`${ctx.prefix} mc run <command>\`, e.g. \`${ctx.prefix} mc run time set day\`.`);
  if (command.length > 1000) return reply(ctx.msg, 'warn', 'That command is too long.');
  if (!(await linkOf(ctx.member.id))) return reply(ctx.msg, 'bad', 'Link your Minecraft account first: type `/link` in game. Only ops can run server commands.');
  if (!(await mcServerState())) return reply(ctx.msg, 'warn', 'The Minecraft server is offline.');

  const res = await runConsoleCommand(command, ctx.member.id);
  const shown = command.length > 300 ? `${command.slice(0, 300)}…` : command;
  modlog(ctx.guild, embed(res?.ok ? 'info' : 'warn',
    `🖥️ ${ctx.member} ran \`/${shown.replace(/`/g, "'")}\` on Minecraft${res?.mc_name ? ` as **${res.mc_name}**` : ''}: ${!res ? 'no answer' : res.ok ? 'done' : 'failed or refused'}`)).catch(() => {});
  if (!res) return reply(ctx.msg, 'warn', "The Minecraft server didn't answer in time, so the command was cancelled.");
  const text = stripColors(res.result ?? '').trim().replace(/```/g, "'''") || 'Done (no output).';
  return reply(ctx.msg, res.ok ? 'ok' : 'bad', '```\n' + text.slice(0, 1900) + '\n```');
}

let starting = null; // the start in progress (one at a time)
let lastStart = 0;
const START_COOLDOWN_MS = 2 * 60_000;

/**
 * `mc start`: wakes the server (Nodecraft), for anyone with a linked Minecraft account or an
 * admin. One start at a time, then a 2 minute pause; replies again once the server is online.
 */
async function startServer(ctx) {
  if (!mcStartConfigured()) return reply(ctx.msg, 'warn', "Starting the server from Discord isn't set up yet.");
  const admin = isAdmin(ctx.member);
  if (!admin && !(await linkOf(ctx.member.id))) return reply(ctx.msg, 'bad', 'Link your Minecraft account first (`/link` in game), then you can start the server from here.');
  if (await mcServerState().catch(() => null)) return reply(ctx.msg, 'ok', 'The server is already online. Join at **frost.nodecraft.gg**.');
  if (starting) return reply(ctx.msg, 'frost', 'Already starting it, hang on.');
  const wait = lastStart + START_COOLDOWN_MS - Date.now();
  if (!admin && wait > 0) return reply(ctx.msg, 'warn', `Someone just tried to start it. Try again in ${Math.ceil(wait / 1000)}s.`);

  lastStart = Date.now();
  const note = await reply(ctx.msg, 'frost', '⏳ Pressing start on Nodecraft…');
  const edit = (color, text) => note.edit({ embeds: [embed(color, text)] }).catch(() => {});
  starting = (async () => {
    const res = await pressStart();
    modlog(ctx.guild, embed('info', `▶️ ${ctx.member} ran \`mc start\`: ${res.error ? `failed (${res.error})` : res.started ? 'started' : res.reason}`)).catch(() => {});
    if (res.error) return edit('bad', `Couldn't start the server: ${res.error}.`);
    if (!res.started && res.reason !== 'already running') return edit('bad', `Nodecraft didn't start it: ${res.reason}.`);
    await edit('frost', `⏳ The server is ${res.started ? 'starting' : 'already starting'}. This takes a minute or two; I'll say when it's up.`);
    const up = await waitForOnline();
    return up
      ? edit('ok', '✅ The server is online! Join at **frost.nodecraft.gg**.')
      : edit('warn', "The server still isn't online after 6 minutes. Check `mc status`, or ask an admin to look at the Nodecraft panel.");
  })().finally(() => { starting = null; });
  return starting;
}

/** `mc news [text | clear [id]]`: the boss bar news in game (Frostonia plugin). */
async function news(ctx) {
  const raw = ctx.msg.content.trim().slice(ctx.prefix.length).trim().replace(/^\S+\s+\S+/, '').trim();
  const p = ctx.prefix;
  if (!raw) {
    const rows = await currentNews();
    if (!rows.length) return reply(ctx.msg, 'frost', `No news in game right now. Post some with \`${p} mc news <text>\`.`, 'Minecraft news');
    return reply(ctx.msg, 'frost', rows.map((r) => `\`#${r.id}\` ${r.text}${r.expires_at ? ` (until <t:${Math.floor(r.expires_at / 1000)}:R>)` : ''}`).join('\n').slice(0, 4000)
      + `\n\nRemove one with \`${p} mc news clear <id>\`, or all with \`${p} mc news clear\`.`, 'Minecraft news');
  }
  const clear = raw.match(/^clear(?:\s+#?(\d+))?$/i);
  if (clear) {
    const n = await clearNews(clear[1] ? Number(clear[1]) : null);
    return reply(ctx.msg, n ? 'ok' : 'warn', n ? `Removed ${n === 1 ? 'that news' : `${n} news items`} from the game.` : 'Nothing to remove.');
  }
  const text = newsText(raw, ctx.guild);
  if (!text) return reply(ctx.msg, 'warn', 'That has nothing Minecraft can show (only emoji?).');
  if (text.replace(/<t:[^>]+>/g, 'in 00h 00m').length > 120) {
    return reply(ctx.msg, 'warn', 'Too long for the bar (120 characters max). Keep it to one short line.');
  }
  const row = await addNews(text, ctx.member.id);
  modlog(ctx.guild, embed('info', `📰 ${ctx.member} posted Minecraft news \`#${row.id}\`: ${text}`)).catch(() => {});
  return reply(ctx.msg, 'ok', [
    `News \`#${row.id}\` is now at the top of everyone's screen in game:`,
    `> ${text}`,
    row.expires_at ? `It goes away by itself <t:${Math.floor(row.expires_at / 1000)}:R> (1 hour after the countdown).` : `It stays until you run \`${p} mc news clear ${row.id}\`.`,
    'Players can hide it with `/news hide`.',
  ].join('\n'));
}

/** Runs a console command on the Minecraft server and posts its output. */
async function serverReply(ctx, command) {
  const res = await runServerCommand(command, ctx.member.id);
  if (!res) return reply(ctx.msg, 'warn', "The Minecraft server didn't answer within 10 seconds. Is it running? (The command was dropped.)");
  const text = stripColors(res.result).trim() || 'Done.';
  return reply(ctx.msg, res.ok ? 'ok' : 'bad', '```\n' + text.slice(0, 1900) + '\n```');
}

export default [
  {
    name: 'mc',
    aliases: ['matchbox'],
    perm: null, // linking is for everyone; admin subcommands check inside
    desc: 'The Minecraft server: linking, profiles, news, console and Matchbox games',
    usage: 'mc <link|unlink|profile|start|run|news|map|raids|matchbox map|playroles|status|here|leave|create|stop|skip|timer|links|unmute> [args]',
    run,
  },
];
