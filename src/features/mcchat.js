// Frostonia chat bridge: #dcmc <-> Minecraft chat (replaces DiscordSRV, so one bot does it all).
//
// The Frostonia plugin writes game events to frostbot.mc_events and NOTIFYs; the bot posts them
// in the chat channel (setting `mc_chat_channel`) through a webhook, so chat shows under the
// player's name and face. Discord messages there go into frostbot.mc_inbox for the plugin to
// show in game. `playerlist` in the channel answers from frostbot.mc_server, which the plugin
// refreshes every 15 s (a stale row means the server is down).

import { EmbedBuilder } from 'discord.js';
import { sql } from '../db.js';
import { MAIN_GUILD_ID, PREFIX } from '../config.js';
import { getSetting } from '../settings.js';
import { countMcChat } from './frostboard.js';

const HOOK_NAME = 'Frostonia';
const STALE_SECONDS = 45; // mc_server older than this = server offline
const MAX_AGE_MINUTES = 30; // events the bot only sees later than this are dropped, not posted
const MAX_TO_GAME = 256;

let client = null;
let hook = null; // { channelId, webhook }
let queue = Promise.resolve();
let serverUp = null; // last known state, null until the first check

const serial = (fn) => (queue = queue.then(fn).catch((e) => console.error('[mcchat]', e.message)));
export const chatChannelId = () => getSetting(MAIN_GUILD_ID, 'mc_chat_channel');
// The player's real skin when the plugin sent its texture id (right even in offline mode), else by name.
const face = (name, skin) => `https://mc-heads.net/avatar/${encodeURIComponent(skin || name || 'MHF_Steve')}/128`;
// Discord refuses webhook names containing "discord" or "clyde".
// "[MC]" marks it as said in game.
const hookUser = (name) => `${(name || 'Minecraft').replace(/discord/gi, 'Dc').replace(/clyde/gi, 'Clyd3').slice(0, 70)} [MC]`;

async function webhook() {
  const id = chatChannelId();
  if (!id) return null;
  if (hook?.channelId === id) return hook.webhook;
  const ch = client.channels.cache.get(id);
  if (!ch?.isTextBased() || !ch.fetchWebhooks) return null;
  const hooks = await ch.fetchWebhooks();
  const wh = hooks.find((h) => h.owner?.id === client.user.id && h.name === HOOK_NAME && h.token) ?? (await ch.createWebhook({ name: HOOK_NAME, avatar: client.user.displayAvatarURL() }));
  hook = { channelId: id, webhook: wh };
  return wh;
}

/** "@name" in game chat pings that member (like DiscordSRV); nothing else can ping. */
function pings(text) {
  const guild = client.guilds.cache.get(MAIN_GUILD_ID);
  const users = [];
  const content = text.replace(/@([\w.]{2,32})/g, (all, name) => {
    const n = name.toLowerCase();
    const hits = guild?.members.cache.filter((m) => m.user.username.toLowerCase() === n || m.displayName.toLowerCase() === n);
    if (hits?.size !== 1) return all;
    users.push(hits.first().id);
    return `<@${hits.first().id}>`;
  });
  return { content: content.slice(0, 2000), allowedMentions: { users: users.slice(0, 5) } };
}

const NOTICE = {
  join: [0x57f287, (n) => `${n} joined the server`],
  first_join: [0xfee75c, (n) => `${n} joined the server for the first time`],
  leave: [0xed4245, (n) => `${n} left the server`],
  death: [0x2b2d31, (_n, t) => t],
  advancement: [0xfee75c, (n, t) => `${n} has made the advancement ${t}`],
};

async function post(e) {
  const wh = await webhook();
  if (!wh) return;
  const quiet = { allowedMentions: { parse: [] } };
  if (e.kind === 'chat') {
    return wh.send({ ...quiet, username: hookUser(e.mc_name), avatarURL: face(e.mc_name, e.skin), ...pings(e.text) });
  }
  if (e.kind === 'start' || e.kind === 'stop') {
    serverUp = e.kind === 'start';
    return wh.send({ ...quiet, content: e.kind === 'start' ? '✅ **Server has started**' : '🛑 **Server has stopped**' });
  }
  const n = NOTICE[e.kind];
  if (!n) return;
  const embed = new EmbedBuilder().setColor(n[0]).setAuthor({ name: n[1](e.mc_name, e.text).slice(0, 256), iconURL: face(e.mc_name, e.skin) });
  return wh.send({ ...quiet, embeds: [embed] });
}

/** Post every waiting event, oldest first. */
function drain() {
  return serial(async () => {
    if (!chatChannelId()) return;
    for (;;) {
      const rows = await sql`select * from frostbot.mc_events where posted_at is null order by id limit 25`;
      if (!rows.length) return;
      for (const e of rows) {
        const fresh = Date.now() - e.created_at.getTime() < MAX_AGE_MINUTES * 60_000;
        if (fresh) await post(e).catch((err) => console.error(`[mcchat] post #${e.id}:`, err.message));
        if (e.kind === 'chat') await countMcChat(e.mc_uuid).catch(() => {});
        await sql`update frostbot.mc_events set posted_at = now() where id = ${e.id}`;
      }
    }
  });
}

async function serverState() {
  const [row] = await sql`select online, max_players, extract(epoch from now() - updated_at) as age from frostbot.mc_server where id = 1`;
  return row && row.age < STALE_SECONDS ? { online: row.online, max: row.max_players } : null;
}

/** The plugin posts start/stop itself; this catches a crash (heartbeat stops without a "stop"). */
async function watchServer() {
  const up = Boolean(await serverState());
  if (serverUp === true && !up) {
    const wh = await webhook();
    await wh?.send({ content: '🛑 **Server has stopped** (lost contact)', allowedMentions: { parse: [] } });
  }
  serverUp = up;
}

export async function initMcChat(c) {
  client = c;
  await sql.listen('mc_events', () => drain(), () => drain()); // also runs once on (re)connect
  serverUp = Boolean(await serverState().catch(() => null));
  setInterval(() => serial(watchServer), 30_000).unref();
}

/** Messages in the chat channel go to the game; `playerlist` answers with who's on. */
export async function onMcChatMessage(msg) {
  if (!client || msg.author.bot || msg.webhookId || msg.channelId !== chatChannelId()) return;
  if (msg.content.trim().toLowerCase().startsWith(PREFIX.toLowerCase())) return; // bot commands

  if (msg.content.trim().toLowerCase() === 'playerlist') {
    const s = await serverState();
    const text = !s ? '🔴 **The server is offline**' : s.online.length ? `**Online players (${s.online.length}${s.max ? `/${s.max}` : ''}):**\n${s.online.map((n) => n.replace(/[_*~`|]/g, '\\$&')).join(', ')}` : '**No online players**';
    const r = await msg.reply({ content: text, allowedMentions: { parse: [], repliedUser: false } });
    setTimeout(() => {
      r.delete().catch(() => {});
      msg.delete().catch(() => {});
    }, 10_000);
    return;
  }

  const files = [...msg.attachments.values()].map((a) => `[${a.contentType?.startsWith('image/') ? 'image' : 'file'}]`);
  const stickers = [...msg.stickers.values()].map((s) => `[sticker: ${s.name}]`);
  const text = [msg.cleanContent.replace(/<a?:(\w+):\d+>/g, ':$1:'), ...files, ...stickers].filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
  if (!text) return;
  let replyTo = null;
  if (msg.reference?.messageId) {
    const ref = await msg.fetchReference().catch(() => null);
    replyTo = ref ? (ref.webhookId ? ref.author.username : (ref.member?.displayName ?? ref.author.displayName)) : null;
  }
  const role = msg.member?.roles.color;
  await sql`insert into frostbot.mc_inbox (author, role_name, role_color, reply_to, text)
            values (${msg.member?.displayName ?? msg.author.displayName}, ${role?.name ?? null}, ${role ? role.hexColor : null},
                    ${replyTo}, ${text.length > MAX_TO_GAME ? `${text.slice(0, MAX_TO_GAME - 1)}…` : text})`;
}

export const mcServerState = serverState;
