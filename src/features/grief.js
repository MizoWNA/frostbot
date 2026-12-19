// Raid tracking: reads the per-chunk counts the Frostonia plugin writes to frostbot.mc_grief,
// works out whose territory each break/chest/kill happened in, and draws a map of it.
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { sql } from '../db.js';
import { font } from './quotecard.js';
import { getSetting, setSetting } from '../settings.js';
import { MAIN_GUILD_ID } from '../config.js';

// What counts as an incident: this many of a thing in someone else's chunk.
const LIMITS = { break: 15, open: 3, kill_villager: 1, kill_pet: 1, tnt: 1, fire: 1, lava: 1 };
const LABEL = { break: 'blocks broken', open: 'containers opened', kill_villager: 'villagers killed', kill_pet: 'pets killed', tnt: 'TNT placed', fire: 'fires lit', lava: 'lava poured' };
const MIN_BUILD = 20; // places in a chunk before it counts as someone's build

// ---------- housemates: people who live together aren't raiding each other ----------

/** Groups as arrays of Minecraft uuids (setting raid_groups). */
export const loadGroups = () => JSON.parse(getSetting(MAIN_GUILD_ID, 'raid_groups') ?? '[]');
const saveGroups = (g) => setSetting(MAIN_GUILD_ID, 'raid_groups', JSON.stringify(g.filter((x) => x.length > 1)));

/** Minecraft names → { uuid, name }; names not found come back in `missing`. */
export async function resolveNames(names) {
  const rows = await sql`select mc_uuid, mc_name from frostbot.mc_stats where lower(mc_name) in ${sql(names.map((n) => n.toLowerCase()))}`;
  const found = names.map((n) => rows.find((r) => r.mc_name.toLowerCase() === n.toLowerCase())).filter(Boolean);
  return { found: found.map((r) => ({ uuid: r.mc_uuid, name: r.mc_name })), missing: names.filter((n) => !rows.some((r) => r.mc_name.toLowerCase() === n.toLowerCase())) };
}

/** Put these players in one household (joins any household one of them is already in). */
export async function groupTogether(uuids) {
  const groups = loadGroups();
  const merged = new Set(uuids);
  const rest = groups.filter((g) => (g.some((u) => merged.has(u)) ? (g.forEach((u) => merged.add(u)), false) : true));
  await saveGroups([...rest, [...merged]]);
  return [...merged];
}

/** Take one player out of their household. Returns false if they weren't in one. */
export async function ungroup(uuid) {
  const groups = loadGroups();
  if (!groups.some((g) => g.includes(uuid))) return false;
  await saveGroups(groups.map((g) => g.filter((u) => u !== uuid)));
  return true;
}

/** Incidents in the last `days` days: a player acting in a chunk another player built. */
export async function findRaids(days, { who, dim = 'world' } = {}) {
  const home = new Map(); // uuid → household id (the first member's uuid)
  for (const g of loadGroups()) for (const u of g) home.set(u, g[0]);
  const hid = (u) => home.get(u) ?? u;
  const builds = await sql`
    select cx, cz, mc_uuid, max(mc_name) name, sum(n)::int places from frostbot.mc_grief
    where kind = 'place' and dim = ${dim} group by cx, cz, mc_uuid having sum(n) >= 5`;
  const byChunk = new Map();
  for (const b of builds) {
    const k = `${b.cx},${b.cz}`;
    if (!byChunk.has(k)) byChunk.set(k, []);
    const list = byChunk.get(k);
    const have = list.find((x) => x.mc_uuid === hid(b.mc_uuid));
    if (have) have.places += b.places; // same household: one builder
    else list.push({ ...b, mc_uuid: hid(b.mc_uuid) });
  }
  const acts = await sql`
    select cx, cz, mc_uuid, max(mc_name) name, kind, sum(n)::int n, max(bucket) last from frostbot.mc_grief
    where kind <> 'place' and dim = ${dim} and bucket > now() - make_interval(days => ${days})
    group by cx, cz, mc_uuid, kind`;
  const out = new Map(); // `${player}>${owner}` → summary
  for (const a of acts) {
    if (a.n < (LIMITS[a.kind] ?? Infinity)) continue;
    if (who && a.name.toLowerCase() !== who.toLowerCase()) continue;
    const here = byChunk.get(`${a.cx},${a.cz}`);
    if (!here) continue; // nobody built here: wild land
    const total = here.reduce((s, b) => s + b.places, 0);
    const mine = here.find((b) => b.mc_uuid === hid(a.mc_uuid))?.places ?? 0;
    if (mine >= 50 || mine / total >= 0.2) continue; // their own build (or shared)
    const owner = here.filter((b) => b.mc_uuid !== hid(a.mc_uuid)).sort((x, y) => y.places - x.places)[0];
    if (!owner || owner.places < MIN_BUILD) continue;
    const key = `${a.mc_uuid}>${owner.mc_uuid}`;
    const r = out.get(key) ?? { player: a.name, uuid: a.mc_uuid, owner: owner.name, ownerUuid: owner.mc_uuid, chunks: new Map(), what: {}, last: a.last };
    r.what[a.kind] = (r.what[a.kind] ?? 0) + a.n;
    r.chunks.set(`${a.cx},${a.cz}`, (r.chunks.get(`${a.cx},${a.cz}`) ?? 0) + a.n);
    if (a.last > r.last) r.last = a.last;
    out.set(key, r);
  }
  return [...out.values()].map((r) => {
    const cs = [...r.chunks.keys()].map((k) => k.split(',').map(Number));
    r.cx = Math.round(cs.reduce((s, c) => s + c[0], 0) / cs.length);
    r.cz = Math.round(cs.reduce((s, c) => s + c[1], 0) / cs.length);
    r.score = Object.entries(r.what).reduce((s, [k, n]) => s + n * ({ break: 1, open: 4, kill_villager: 10, kill_pet: 10, tnt: 20, fire: 10, lava: 20 }[k] ?? 1), 0);
    return r;
  }).sort((a, b) => b.score - a.score);
}

export const describe = (what) => Object.entries(what).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${n} ${LABEL[k] ?? k}`).join(', ');
export const where = (r) => `x ${r.cx * 16 + 8}, z ${r.cz * 16 + 8}`;

const COLORS = ['#f87171', '#fbbf24', '#34d399', '#60a5fa', '#c084fc', '#f472b6', '#fb923c', '#a3e635'];

// ---------- the terrain picture the plugin saves (/frostmap) and everyone's homes ----------

let baseCache = null; // { at, value }
/** The saved terrain picture, or null if /frostmap hasn't been run. Cached for 30 minutes. */
export async function loadBase(world = 'world') {
  if (baseCache && Date.now() - baseCache.at < 30 * 60_000) return baseCache.value;
  const [row] = await sql`select cx, cz, size, png, updated_at from frostbot.mc_worldmap where id = ${world}`;
  const value = row ? { img: await loadImage(row.png), cx: row.cx, cz: row.cz, size: row.size, at: row.updated_at } : null;
  baseCache = { at: Date.now(), value };
  return value;
}

export const loadHomes = (world = 'world') => sql`select mc_uuid, mc_name name, x, z from frostbot.mc_homes where world = ${world} order by mc_name`;

/**
 * The whole world, top-down: the terrain picture (or a plain grid if there isn't one), then
 * raid dots and/or homes on top. One view for everything, so the coordinates always line up.
 */
export async function renderMap({ raids = [], homes = [], title, subtitle, base }) {
  const S = 1000, TOP = 110, BOT = 50;
  const cx = base?.cx ?? 0, cz = base?.cz ?? 0, size = base?.size ?? 30000;
  const left = 30, side = S - 60;
  const px = (x) => left + ((x - (cx - size / 2)) / size) * side;
  const pz = (z) => TOP + ((z - (cz - size / 2)) / size) * side;

  const c = createCanvas(S, TOP + side + BOT);
  const g = c.getContext('2d');
  g.fillStyle = '#1e1f22'; g.fillRect(0, 0, c.width, c.height);
  g.fillStyle = '#15161a'; g.fillRect(left, TOP, side, side);
  if (base) {
    g.imageSmoothingEnabled = true;
    g.drawImage(base.img, left, TOP, side, side);
  }

  // Grid every 5000 blocks, labelled.
  g.font = font(600, 15); g.lineWidth = 1;
  for (let v = Math.ceil((cx - size / 2) / 5000) * 5000; v <= cx + size / 2; v += 5000) {
    g.strokeStyle = v === 0 ? 'rgba(125,211,252,0.55)' : 'rgba(255,255,255,0.14)';
    g.beginPath(); g.moveTo(px(v), TOP); g.lineTo(px(v), TOP + side); g.stroke();
    g.fillStyle = 'rgba(255,255,255,0.75)'; g.fillText(String(v), px(v) + 4, TOP + 16);
  }
  for (let v = Math.ceil((cz - size / 2) / 5000) * 5000; v <= cz + size / 2; v += 5000) {
    g.strokeStyle = v === 0 ? 'rgba(125,211,252,0.55)' : 'rgba(255,255,255,0.14)';
    g.beginPath(); g.moveTo(left, pz(v)); g.lineTo(left + side, pz(v)); g.stroke();
    if (pz(v) > TOP + 18) { g.fillStyle = 'rgba(255,255,255,0.75)'; g.fillText(String(v), left + 4, pz(v) - 4); }
  }
  g.strokeStyle = 'rgba(255,255,255,0.5)'; g.lineWidth = 2; g.strokeRect(left, TOP, side, side);

  // Raid dots: one per chunk, coloured by who did it.
  const who = [...new Set(raids.map((r) => r.player))];
  const color = (name) => COLORS[who.indexOf(name) % COLORS.length];
  const pts = raids.flatMap((r) => [...r.chunks].map(([k, n]) => ({ r, x: Number(k.split(',')[0]) * 16 + 8, z: Number(k.split(',')[1]) * 16 + 8, n })));
  for (const p of pts.sort((a, b) => a.n - b.n)) {
    const rad = Math.min(30, 10 + Math.sqrt(p.n) * 1.8);
    g.fillStyle = color(p.r.player) + 'bb'; g.strokeStyle = '#fff'; g.lineWidth = 2;
    g.beginPath(); g.arc(px(p.x), pz(p.z), rad, 0, Math.PI * 2); g.fill(); g.stroke();
  }

  // Homes: a white house marker with the name beside it (labels that would overlap are skipped).
  const placed = [];
  g.font = font(700, 15);
  for (const h of homes) {
    const x = px(h.x), z = pz(h.z);
    if (x < left || x > left + side || z < TOP || z > TOP + side) continue;
    g.fillStyle = '#fff'; g.strokeStyle = '#111'; g.lineWidth = 2.5;
    g.beginPath(); g.moveTo(x, z - 8); g.lineTo(x + 8, z); g.lineTo(x + 6, z) ; g.lineTo(x + 6, z + 7); g.lineTo(x - 6, z + 7); g.lineTo(x - 6, z); g.lineTo(x - 8, z); g.closePath(); g.stroke(); g.fill();
    const w = g.measureText(h.name).width;
    const box = { x: x + 11, z: z - 9, w, h: 18 };
    if (placed.some((b) => box.x < b.x + b.w + 4 && b.x < box.x + box.w + 4 && box.z < b.z + b.h && b.z < box.z + box.h)) continue;
    if (box.x + w > left + side) box.x = x - 11 - w;
    placed.push(box);
    g.lineWidth = 4; g.strokeStyle = 'rgba(0,0,0,0.85)'; g.strokeText(h.name, box.x, z + 5);
    g.fillStyle = '#fff'; g.fillText(h.name, box.x, z + 5);
  }

  g.fillStyle = '#fff'; g.font = font(800, 40); g.fillText(title, 40, 58);
  g.fillStyle = '#949ba4'; g.font = font(500, 22); g.fillText(subtitle, 42, 92);
  let lx = 40;
  g.font = font(600, 18);
  for (const n of who.slice(0, 8)) { g.fillStyle = color(n); g.beginPath(); g.arc(lx + 8, TOP + side + 28, 7, 0, 7); g.fill(); g.fillStyle = '#dbdee1'; g.fillText(n, lx + 22, TOP + side + 34); lx += 40 + g.measureText(n).width; }
  if (!base) { g.fillStyle = '#f59e0b'; g.font = font(600, 17); g.fillText('No terrain yet: run /frostmap in game (op) to draw it.', 40, TOP + side + 34); }
  return c.toBuffer('image/png');
}

/** Kept for older callers: the raid map. */
export const renderRaidMap = async (raids, title, subtitle) => renderMap({ raids, title, subtitle, base: await loadBase() });
