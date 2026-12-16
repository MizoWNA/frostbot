// Lyrics lookup via LRCLIB (https://lrclib.net, free, no key). Keeps syncedLyrics on each result
// so a karaoke mode can use the timestamps later.

const API = 'https://lrclib.net/api';
const UA = 'FrostBot (Discord bot)';

const norm = (s) => (s ?? '').toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

async function get(path) {
  const res = await fetch(`${API}${path}`, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new Error(`LRCLIB ${res.status}`);
  return res.json();
}

/** "song - artist" / "song by artist" → { track, artist }, otherwise null. */
function split(query) {
  const m = query.match(/^(.+?)\s+(?:-|–|—|by)\s+(.+)$/i);
  return m ? { track: m[1].trim(), artist: m[2].trim() } : null;
}

/**
 * Up to `limit` distinct songs for a query, best first. LRCLIB has several uploads of popular
 * versions, so songs with more copies rank higher (that puts the original above covers).
 */
export async function searchLyrics(query, limit = 10) {
  const parts = split(query);
  let rows = [];
  if (parts) rows = await get(`/search?track_name=${encodeURIComponent(parts.track)}&artist_name=${encodeURIComponent(parts.artist)}`).catch(() => []);
  if (!rows.length) rows = await get(`/search?q=${encodeURIComponent(query)}`);
  const groups = new Map();
  rows.forEach((r, i) => {
    if (!r.plainLyrics && !r.instrumental) return;
    const key = `${norm(r.trackName)}|${norm(r.artistName)}`;
    const g = groups.get(key) ?? { first: i, count: 0, best: null };
    g.count++;
    // Prefer an upload that has synced lyrics (for karaoke later), then the longer text.
    const score = (x) => (x.syncedLyrics ? 1e6 : 0) + (x.plainLyrics?.length ?? 0);
    if (!g.best || score(r) > score(g.best)) g.best = r;
    groups.set(key, g);
  });
  return [...groups.values()]
    .sort((a, b) => b.count - a.count || a.first - b.first)
    .slice(0, limit)
    .map(({ best: r }) => ({
      id: r.id,
      track: r.trackName,
      artist: r.artistName,
      album: r.albumName,
      duration: r.duration,
      instrumental: r.instrumental,
      plain: r.plainLyrics ?? '',
      synced: r.syncedLyrics ?? null,
    }));
}

/** Splits lyrics into pages of at most `max` chars, breaking between stanzas where possible. */
export function pageLyrics(text, max = 1800) {
  const pages = [];
  let cur = '';
  const push = () => { if (cur.trim()) pages.push(cur.trim()); cur = ''; };
  for (const stanza of text.split(/\n\s*\n/)) {
    if (cur && cur.length + stanza.length + 2 > max) push();
    if (stanza.length > max) {
      for (const line of stanza.split('\n')) {
        if (cur.length + line.length + 1 > max) push();
        cur += `${line}\n`;
      }
      cur += '\n';
    } else cur += `${stanza}\n\n`;
  }
  push();
  return pages.length ? pages : [''];
}
