// Test bots for the Matchbox plugin.
//
// Joins N offline-mode bots (Bot1..BotN) to the local server as Minecraft 26.1
// (the server is 26.3; ViaVersion + ViaBackwards bridge the gap).
//
// Control them in game by whispering, which works mid-round because the plugin only
// blocks chat, not commands:
//   /msg Bot1 mark AveryWiles      one bot
//   /msg Bot1 all join test        every bot ("all" works through any bot)
// Or from a shell:  curl -s 127.0.0.1:8765 -d 'all join test'   /   -d 'Bot2 swap'
//
// Commands: help, join <session>, leave <session>, come, follow [player], stop, goto <player>,
//           mark <player>, swap, vote <player|skip>, shoot <player>, role, inv, status
//
// Usage: node bots.js [count]   (env: MC_HOST, MC_PORT, CONTROLLERS=AveryWiles,Other)

const mineflayer = require('mineflayer');
const { pathfinder, Movements, goals } = require('mineflayer-pathfinder');
const http = require('http');

const COUNT = Number(process.argv[2] || process.env.BOT_COUNT || 4);
const HOST = process.env.MC_HOST || '127.0.0.1';
const PORT = Number(process.env.MC_PORT || 25565);
const CONTROLLERS = (process.env.CONTROLLERS || 'AveryWiles').split(',').map((s) => s.trim().toLowerCase());
const CONTROL_PORT = Number(process.env.CONTROL_PORT || 8765);
const VERSION = '26.1';

const bots = new Map(); // name -> bot
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (who, ...a) => console.log(new Date().toISOString().slice(11, 19), `[${who}]`, ...a);

// ---------- helpers ----------

// All visible text on an item (name + lore), flattened. Works whatever shape the
// item's component data takes, since we only need substring matching.
function itemText(item) {
  if (!item) return '';
  let raw = '';
  try { raw += JSON.stringify(item.components ?? ''); } catch {}
  try { raw += JSON.stringify(item.nbt ?? ''); } catch {}
  try { raw += ' ' + (item.customName ?? ''); } catch {}
  try { raw += ' ' + JSON.stringify(item.customLore ?? ''); } catch {}
  return raw.replace(/§./g, '');
}

function hotbar(bot) {
  return Array.from({ length: 9 }, (_, i) => bot.inventory.slots[bot.inventory.hotbarStart + i]);
}

function findEntity(bot, name) {
  const p = Object.values(bot.players).find((pl) => pl.username.toLowerCase() === name.toLowerCase());
  return p && p.entity ? p.entity : null;
}

async function walkTo(bot, entity, range = 2, timeoutMs = 40000) {
  bot.pathfinder.setGoal(new goals.GoalFollow(entity, range), true);
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (!entity.isValid) break;
    if (bot.entity.position.distanceTo(entity.position) <= range + 0.8) break;
    await sleep(250);
  }
  bot.pathfinder.setGoal(null);
  return bot.entity.position.distanceTo(entity.position);
}

// ---------- commands ----------

const COMMANDS = {
  async help() {
    return 'join <s>, leave <s>, come, follow [p], stop, goto <p>, mark <p>, swap, vote <p|skip>, shoot <p>, role, inv, status';
  },

  async join(bot, [session]) {
    if (!session) return 'usage: join <session>';
    bot.chat(`/matchbox join ${session}`);
    return `joining ${session}`;
  },

  async leave(bot, [session]) {
    bot.chat(`/matchbox leave${session ? ' ' + session : ''}`);
    return 'leaving';
  },

  async come(bot, _args, from) {
    const target = findEntity(bot, from);
    if (!target) return `can't see ${from}`;
    const d = await walkTo(bot, target);
    return `arrived (${d.toFixed(1)} blocks away)`;
  },

  async follow(bot, [name], from) {
    const who = name || from;
    const target = findEntity(bot, who);
    if (!target) return `can't see ${who}`;
    bot.pathfinder.setGoal(new goals.GoalFollow(target, 2), true);
    return `following ${who}`;
  },

  async stop(bot) {
    bot.pathfinder.setGoal(null);
    bot.clearControlStates();
    return 'stopped';
  },

  async goto(bot, [name]) {
    const target = name && findEntity(bot, name);
    if (!target) return `can't see ${name}`;
    const d = await walkTo(bot, target);
    return `at ${name} (${d.toFixed(1)} blocks)`;
  },

  // Right-click a player with an empty main hand (Spark mark / Medic protect).
  async mark(bot, [name]) {
    const target = name && findEntity(bot, name);
    if (!target) return `can't see ${name}`;
    const empty = hotbar(bot).findIndex((it) => !it);
    if (empty < 0) return 'no empty hotbar slot';
    bot.setQuickBarSlot(empty);
    const d = await walkTo(bot, target, 1.5);
    if (d > 3) return `couldn't reach ${name} (${d.toFixed(1)} blocks)`;
    await bot.lookAt(target.position.offset(0, target.height * 0.8, 0), true);
    await bot.activateEntity(target);
    return `right-clicked ${name} empty-handed`;
  },

  // Swap-hand key (F): player_action status 6.
  async swap(bot) {
    bot._client.write('block_dig', { status: 6, location: { x: 0, y: 0, z: 0 }, face: 0, sequence: 0 });
    return 'pressed F';
  },

  async vote(bot, [choice]) {
    if (!choice) return 'usage: vote <player|skip>';
    const want = choice.toLowerCase();
    const slots = hotbar(bot);
    const idx = slots.findIndex((it) => it && it.name === 'paper' && /vote:/i.test(itemText(it))
      && itemText(it).toLowerCase().includes(want));
    if (idx < 0) {
      const have = slots.filter((it) => it && it.name === 'paper').length;
      return `no vote paper for "${choice}" (${have} papers in hotbar)`;
    }
    bot.setQuickBarSlot(idx);
    await sleep(150);
    bot.activateItem();
    await sleep(100);
    bot.deactivateItem();
    return `voted ${choice}`;
  },

  async shoot(bot, [name]) {
    const target = name && findEntity(bot, name);
    if (!target) return `can't see ${name}`;
    const idx = hotbar(bot).findIndex((it) => it && it.name === 'crossbow');
    if (idx < 0) return 'no crossbow';
    bot.setQuickBarSlot(idx);
    await sleep(150);
    bot.activateItem(); // start charging
    await sleep(1400);
    bot.deactivateItem(); // loaded
    await sleep(200);
    await bot.lookAt(target.position.offset(0, target.height * 0.7, 0), true);
    bot.activateItem(); // fire
    await sleep(100);
    bot.deactivateItem();
    return `fired at ${name}`;
  },

  async role(bot) {
    const all = bot.inventory.slots.filter(Boolean).map(itemText).join(' ');
    const m = all.match(/ROLE:\s*(SPARK|MEDIC|INNOCENT)/i);
    return m ? `role ${m[1].toUpperCase()}` : 'no role paper';
  },

  async inv(bot) {
    const items = hotbar(bot).map((it, i) => {
      if (!it) return null;
      const label = (itemText(it).match(/Vote:\s*([^"\\]+)/) || [])[1];
      return `${i}:${it.name}${label ? '(' + label.trim() + ')' : ''}`;
    }).filter(Boolean);
    return items.length ? items.join(' ') : 'hotbar empty';
  },

  async status(bot) {
    const p = bot.entity.position;
    return `${bot.game.gameMode} hp=${Math.round(bot.health)} at ${p.x.toFixed(0)},${p.y.toFixed(0)},${p.z.toFixed(0)}`;
  },
};

// Runs "cmd args" on one bot (or "all ..." on every bot); returns reply lines.
async function dispatch(targetBot, line, from) {
  const parts = line.trim().split(/\s+/);
  let targets = [targetBot];
  if (parts[0]?.toLowerCase() === 'all') {
    parts.shift();
    targets = [...bots.values()];
  }
  const [cmd, ...args] = parts;
  const fn = COMMANDS[cmd?.toLowerCase()];
  if (!fn) return [`${targetBot.username}: unknown command "${cmd}" (try help)`];
  const results = await Promise.all(targets.map(async (b, i) => {
    await sleep(i * 150); // stagger so the server's spam filter doesn't kick anyone
    try {
      return `${b.username}: ${await fn(b, args, from)}`;
    } catch (e) {
      return `${b.username}: error ${e.message}`;
    }
  }));
  results.forEach((r) => log('cmd', `${from}> ${line} => ${r}`));
  return results;
}

// ---------- bots ----------

// 26.3 servers kick a client whose second movement packet arrives before a
// client_tick_end. Real clients send tick_end every tick; mineflayer 4.39 never does
// (fixed upstream in PrismarineJS/mineflayer#4128, not yet released). Workaround from
// ViaBackwards#1362 / ViaVersion#5146: end the tick right after each movement packet.
const MOVEMENT_PACKETS = new Set(['position', 'position_look', 'look', 'flying']);
function endTicksAfterMovement(bot) {
  const write = bot._client.write.bind(bot._client);
  bot._client.write = (name, params) => {
    write(name, params);
    if (MOVEMENT_PACKETS.has(name)) write('tick_end', {});
  };
}

function startBot(name) {
  const bot = mineflayer.createBot({ host: HOST, port: PORT, username: name, version: VERSION, auth: 'offline' });
  endTicksAfterMovement(bot);
  bot.loadPlugin(pathfinder);
  bots.set(name, bot);

  bot.once('spawn', () => {
    const moves = new Movements(bot);
    moves.canDig = false;
    moves.allow1by1towers = false;
    moves.scafoldingBlocks = [];
    bot.pathfinder.setMovements(moves);
    log(name, 'spawned');
  });

  bot.on('whisper', async (from, message) => {
    if (!CONTROLLERS.includes(from.toLowerCase())) return;
    const replies = await dispatch(bot, message, from);
    for (const r of replies) {
      bot.chat(`/msg ${from} ${r}`);
      await sleep(250);
    }
  });

  // Everything the server tells the bot privately (mark/swap/vote feedback, titles
  // excluded) goes to the log, so a tester can see what each bot was told.
  bot.on('messagestr', (msg, position) => {
    if (position === 'game_info') return; // action bar spam
    log(name, 'msg:', msg);
  });

  bot.on('kicked', (reason) => log(name, 'kicked:', typeof reason === 'string' ? reason : JSON.stringify(reason)));
  bot.on('error', (err) => log(name, 'error:', err.message));
  bot.on('end', (reason) => {
    log(name, 'disconnected:', reason);
    bots.delete(name);
    setTimeout(() => startBot(name), 5000);
  });
  return bot;
}

for (let i = 1; i <= COUNT; i++) setTimeout(() => startBot(`Bot${i}`), (i - 1) * 1500);

// Local control endpoint: POST "Bot2 mark AveryWiles" or "all vote skip".
http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', async () => {
    const words = body.trim().split(/\s+/);
    const first = words[0] || '';
    let bot = bots.get(first);
    let line = body;
    if (bot) line = words.slice(1).join(' ');
    else bot = bots.values().next().value; // "all ..." or default to the first bot
    if (!bot) return res.end('no bots connected\n');
    const from = CONTROLLERS[0];
    res.end((await dispatch(bot, line, from)).join('\n') + '\n');
  });
}).listen(CONTROL_PORT, '127.0.0.1', () => log('control', `http://127.0.0.1:${CONTROL_PORT}`));
