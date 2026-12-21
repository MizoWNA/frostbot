// Lyrics lookup via LRCLIB (https://lrclib.net, free, no key) and VocaDB (vocaloid and other
// Japanese songs, with romanized/translated versions). Keeps syncedLyrics on LRCLIB results so a
// karaoke mode can use the timestamps later. Also understands YouTube and Spotify links.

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
async function searchLrclib(query, limit = 10) {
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
      source: 'LRCLIB',
    }));
}

// ---------- VocaDB ----------

const VOCADB = 'https://vocadb.net/api';
const VOCA_FIELDS = 'Lyrics,Artists';
const CJK = /[\u3040-\u30FF\u3400-\u9FFF\uAC00-\uD7AF]/;

async function vocaGet(path) {
  const res = await fetch(`${VOCADB}${path}`, { headers: { 'User-Agent': UA, Accept: 'application/json' }, signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new Error(`VocaDB ${res.status}`);
  return res.json();
}

const LYRIC_LABEL = { Original: '', Romanized: ' (romanized)', Translation: ' (translation)' };

/** One VocaDB song → one entry per lyrics version (original, romanized, translations). */
function vocaEntries(song) {
  const artist = song.artistString || 'Unknown artist';
  return (song.lyrics ?? []).filter((l) => l.value?.trim()).map((l) => ({
    id: `voca-${song.id}-${l.id}`,
    track: `${song.name}${LYRIC_LABEL[l.translationType] ?? ''}${l.translationType === 'Translation' && l.cultureCodes?.[0] ? ` [${l.cultureCodes[0]}]` : ''}`,
    artist,
    album: null,
    duration: song.lengthSeconds || null,
    instrumental: false,
    plain: l.value,
    synced: null,
    source: 'VocaDB',
    url: `https://vocadb.net/S/${song.id}`,
    songId: song.id,
    // Readable first: English originals and romanized text, then an English translation, then the
    // original script (Japanese etc. shows as boxes on devices without the font), then other languages.
    rank: l.translationType === 'Romanized' ? 0
      : l.translationType === 'Original' ? (!l.cultureCodes?.length || l.cultureCodes.includes('en') ? 0 : 2)
      : l.cultureCodes?.includes('en') ? 1 : 3,
  }));
}

async function searchVocaDb(query, { ytId } = {}) {
  let songs = [];
  if (ytId) {
    const one = await vocaGet(`/songs/byPv?pvService=Youtube&pvId=${encodeURIComponent(ytId)}&fields=${VOCA_FIELDS}&lang=English`).catch(() => null);
    if (one?.id) songs = [one];
  }
  if (!songs.length) {
    // A Japanese or Chinese query gets original titles (so you can see the match) and more of them,
    // since part of a title can fit many songs.
    const cjk = CJK.test(query);
    const r = await vocaGet(`/songs?query=${encodeURIComponent(query)}&fields=${VOCA_FIELDS}&lang=${cjk ? 'Default' : 'English'}&maxResults=${cjk ? 12 : 6}&sort=RatingScore&nameMatchMode=Auto`);
    songs = r.items ?? [];
  }
  return songs.flatMap((song) => vocaEntries(song).sort((a, b) => a.rank - b.rank));
}

// ---------- YouTube / Spotify links ----------

const clean = (t) => t
  .replace(/\s*[\[(【][^\])】]*(official|video|audio|lyric|mv|music video|visuali[sz]er|hd|4k|remaster)[^\])】]*[\])】]/gi, '')
  .replace(/\s*\b(ft|feat)\.?\s.*$/i, '')
  .replace(/\s+/g, ' ').trim();

/**
 * If the text is a YouTube or Spotify link, work out what song it is.
 * Returns { query, ytId } (query is "song - artist" when known), or null if it isn't a link.
 */
export async function resolveLink(text) {
  const url = text.match(/https?:\/\/\S+/)?.[0];
  if (!url) return null;
  let u;
  try { u = new URL(url); } catch { return null; }
  const host = u.hostname.replace(/^(www|m|music)\./, '');

  if (host === 'youtu.be' || host === 'youtube.com') {
    const ytId = host === 'youtu.be' ? u.pathname.slice(1, 12) : u.searchParams.get('v') ?? u.pathname.split('/').pop();
    const info = await fetch(`https://www.youtube.com/oembed?url=${encodeURIComponent(`https://www.youtube.com/watch?v=${ytId}`)}&format=json`, { signal: AbortSignal.timeout(10_000) })
      .then((r) => (r.ok ? r.json() : null)).catch(() => null);
    if (!info) return { error: "Couldn't read that YouTube link (private, deleted or not a video)." };
    const channel = info.author_name.replace(/\s*-\s*Topic$/i, '').replace(/\s*VEVO$/i, '').replace(/\s*Official$/i, '').trim();
    const title = clean(info.title);
    // "Artist - Song" titles carry both; otherwise the channel is the artist.
    const m = title.match(/^(.+?)\s+[-–—]\s+(.+)$/);
    return { ytId, query: m ? `${m[2]} - ${m[1]}` : `${title} - ${channel}`, label: info.title };
  }

  if (host === 'open.spotify.com' || host === 'spotify.link') {
    const html = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0 (compatible; FrostBot)' }, redirect: 'follow', signal: AbortSignal.timeout(10_000) })
      .then((r) => (r.ok ? r.text() : '')).catch(() => '');
    const og = (p) => html.match(new RegExp(`<meta[^>]+property="og:${p}"[^>]+content="([^"]*)"`, 'i'))?.[1]?.replace(/&amp;/g, '&').replace(/&#x27;|&#39;/g, "'").replace(/&quot;/g, '"');
    const title = og('title');
    if (!title) return { error: "Couldn't read that Spotify link (it has to be a song link)." };
    // The description starts with the artist: "Artist · Song · 2019" or "Artist · Album · Song".
    const artist = og('description')?.split('·')[0]?.trim();
    return { query: artist ? `${clean(title)} - ${artist}` : clean(title), label: title };
  }
  return null;
}

/**
 * Best matches for a query or a YouTube/Spotify link, from LRCLIB and VocaDB, best first.
 * Returns { songs, via } where `via` says what a link turned out to be (null for plain searches).
 */
export async function searchLyrics(input, limit = 10) {
  const link = await resolveLink(input);
  if (link?.error) throw Object.assign(new Error(link.error), { friendly: true });
  const query = link?.query ?? input;
  const [lrc, voca] = await Promise.all([
    searchLrclib(query, limit).catch(() => []),
    searchVocaDb(link?.ytId ? link.label : query, { ytId: link?.ytId }).catch(() => []),
  ]);
  // Japanese and Chinese have no spaces, so LRCLIB only finds whole titles; VocaDB matches parts of
  // them. Its songs go first then, one version of each before the other versions.
  if (CJK.test(query) && voca.length) {
    const first = voca.filter((v, i) => voca.findIndex((o) => o.songId === v.songId) === i);
    const songs = [...first, ...lrc.slice(0, limit - Math.min(first.length, limit)), ...voca.filter((v) => !first.includes(v))];
    return { songs: songs.slice(0, limit), via: link?.label ?? null };
  }
  // VocaDB first when the video is a known VocaDB song or the name matches its title exactly.
  const top = voca[0];
  const exact = top && (link?.ytId || norm(top.track.replace(/ \(.*\)$| \[.*\]$/, '')) === norm(query.replace(/\s+[-–—]\s+.*$/, '')));
  const songs = exact ? [...voca.slice(0, 5), ...lrc] : [...lrc.slice(0, 7), ...voca];
  return { songs: songs.slice(0, limit), via: link?.label ?? null };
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
