// Raid tracking: reads the per-chunk counts the Frostonia plugin writes to frostbot.mc_grief,
// works out whose territory each break/chest/kill happened in, and draws a map of it.
import { createCanvas } from '@napi-rs/canvas';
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

/** A top-down map of the incidents (one dot per chunk), coloured by who did it. */
export async function renderRaidMap(raids, title, subtitle) {
  const W = 1000, H = 1000, M = 80;
  const pts = raids.flatMap((r) => [...r.chunks].map(([k, n]) => ({ r, x: Number(k.split(',')[0]) * 16 + 8, z: Number(k.split(',')[1]) * 16 + 8, n })));
  let minX = Math.min(...pts.map((p) => p.x)), maxX = Math.max(...pts.map((p) => p.x));
  let minZ = Math.min(...pts.map((p) => p.z)), maxZ = Math.max(...pts.map((p) => p.z));
  const span = Math.max(maxX - minX, maxZ - minZ, 600) * 1.2;
  const cx = (minX + maxX) / 2, cz = (minZ + maxZ) / 2;
  const sc = (W - 2 * M) / span;
  const px = (x) => W / 2 + (x - cx) * sc, pz = (z) => H / 2 + 20 + (z - cz) * sc;

  const c = createCanvas(W, H + 40);
  const g = c.getContext('2d');
  g.fillStyle = '#1e1f22'; g.fillRect(0, 0, W, H + 40);
  g.fillStyle = '#26282c'; g.fillRect(M / 2, 110, W - M, H - 110 - M / 2 + 40);

  // Grid every "nice" step, labelled in blocks.
  const step = [250, 500, 1000, 2000, 5000, 10000].find((s) => span / s <= 8) ?? 10000;
  g.font = font(500, 16); g.strokeStyle = '#34363b'; g.fillStyle = '#6b7280'; g.lineWidth = 1;
  for (let x = Math.ceil((cx - span / 2) / step) * step; x <= cx + span / 2; x += step) {
    if (px(x) < M / 2 || px(x) > W - M / 2) continue;
    g.beginPath(); g.moveTo(px(x), 110); g.lineTo(px(x), H + 40 - M / 2 + 0); g.stroke();
    g.fillText(String(x), px(x) + 4, 128);
  }
  for (let z = Math.ceil((cz - span / 2) / step) * step; z <= cz + span / 2; z += step) {
    if (pz(z) < 120 || pz(z) > H + 40 - M / 2) continue;
    g.beginPath(); g.moveTo(M / 2, pz(z)); g.lineTo(W - M / 2, pz(z)); g.stroke();
    g.fillText(String(z), M / 2 + 4, pz(z) - 4);
  }
  if (px(0) > M / 2 && px(0) < W - M / 2 && pz(0) > 110) { // spawn
    g.strokeStyle = '#7dd3fc'; g.lineWidth = 2;
    g.beginPath(); g.moveTo(px(0) - 10, pz(0)); g.lineTo(px(0) + 10, pz(0)); g.moveTo(px(0), pz(0) - 10); g.lineTo(px(0), pz(0) + 10); g.stroke();
    g.fillStyle = '#7dd3fc'; g.fillText('spawn', px(0) + 12, pz(0) - 8);
  }

  const who = [...new Set(raids.map((r) => r.player))];
  const color = (name) => COLORS[who.indexOf(name) % COLORS.length];
  for (const p of pts.sort((a, b) => a.n - b.n)) {
    const rad = Math.min(26, 7 + Math.sqrt(p.n) * 1.6);
    g.fillStyle = color(p.r.player) + 'aa'; g.strokeStyle = color(p.r.player); g.lineWidth = 2;
    g.beginPath(); g.arc(px(p.x), pz(p.z), rad, 0, Math.PI * 2); g.fill(); g.stroke();
  }

  g.fillStyle = '#fff'; g.font = font(800, 40); g.fillText(title, 40, 58);
  g.fillStyle = '#949ba4'; g.font = font(500, 22); g.fillText(subtitle, 42, 92);
  g.font = font(600, 18);
  let lx = 40;
  g.textBaseline = 'alphabetic';
  who.slice(0, 8).forEach((n) => { g.fillStyle = color(n); g.beginPath(); g.arc(lx + 8, H + 24, 7, 0, 7); g.fill(); g.fillStyle = '#dbdee1'; g.fillText(n, lx + 22, H + 30); lx += 40 + g.measureText(n).width; });
  return c.toBuffer('image/png');
}
