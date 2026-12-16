// "Asia-speak" for `frst asialock`: rewrites a message the way asia types, from ~1,600 of her
// messages. About a third of her messages are ALL CAPS, half start lowercase, almost none end
// with a full stop; typos are mostly neighbouring keys and swapped letters (CRYJNG, facg, confrim),
// and get worse in caps; words stretch (HIIIIII, LMAOOOOO), laughs are keyboard mashes
// (BAHAHAHHAHAHA), and 😭 ends a lot of things.

const NEAR = {
  q: 'wa', w: 'qes', e: 'wrd', r: 'etf', t: 'ryg', y: 'tuh', u: 'yij', i: 'uoj', o: 'ipk', p: 'ol',
  a: 'qsz', s: 'adw', d: 'sfe', f: 'dgr', g: 'fht', h: 'gjy', j: 'hku', k: 'jli', l: 'kp',
  z: 'xa', x: 'zc', c: 'xv', v: 'cb', b: 'vn', n: 'bm', m: 'n',
};

// Her shorthand (whole words/phrases, case-insensitive). [replacement, chance]
const SLANG = [
  [/\bwhat do you mean\b/gi, 'wdym', 0.9],
  [/\bwhat the fuck do you mean\b/gi, 'tfym', 0.9],
  [/\bwhat the fuck\b/gi, 'wtf', 0.5],
  [/\boh my god\b/gi, 'omg', 0.95],
  [/\bi don'?t\b/gi, 'ion', 0.35],
  [/\bfor real\b/gi, 'fr', 0.9],
  [/\bright now\b/gi, 'rn', 0.9],
  [/\bi love you\b/gi, 'ily', 0.6],
  [/\blow ?key\b/gi, 'lowk', 0.9],
  [/\bso much\b/gi, 'sm', 0.6],
  [/\bpeople\b/gi, 'ppl', 0.5],
  [/\bsomething\b/gi, 'smth', 0.5],
  [/\bwhatever\b/gi, 'wtvr', 0.5],
  [/\btomorrow\b/gi, 'tmrw', 0.8],
  [/\bjust\b/gi, 'js', 0.45],
  [/\byou'?re\b/gi, 'ur', 0.5],
  [/\byour\b/gi, 'ur', 0.6],
  [/\byou\b/gi, 'u', 0.65],
  [/\bbrother\b/gi, 'bro', 0.5],
  [/\bokay\b/gi, 'ok', 0.4],
  [/\bplease\b/gi, 'plesse', 0.3],
  [/\bwhat's up\b/gi, 'wsg', 0.6],
  [/\bi know right\b/gi, 'IKRR', 0.9],
  [/\b(haha|hehe)\w*\b/gi, () => laugh(), 0.9],
  [/\b(lol|lmao|lmfao|rofl)\b/gi, () => lmao(), 0.8],
];
// Apostrophes she drops (thats, cant, doesnt, im).
const NO_APOS = /\b(that|can|doesn|didn|wasn|isn|won|don|it|i)'(s|t|m)\b/gi;
// Words she stretches.
const STRETCH = /\b(no|yes|hi|hey|hello|help|bye|omg|stop|cute|cutie|what|why|right|please|okay|ok|wait|girl|boi|ily|aww|yay|hell|so|yeah)\b/gi;
const STRETCH_ONE = new RegExp(STRETCH.source, 'i');
const TAILS = ['😭', '😭', '😭😭', '😭😭😭', '😂😂', '💔', '🥹', '✋', '😂', '🫩', '💜'];
const OPENERS = ['erm ', 'bro ', 'girl ', 'vro ', 'wait ', 'omg '];
const CLOSERS = [' fr', ' deadass', ' type shit', ' lowk', ' smh', ' rn'];

const pick = (a) => a[Math.floor(Math.random() * a.length)];
const chance = (p) => Math.random() < p;

/** BAHAHAHHAHAHAHA with her slips (doubled H's, an A in the wrong place). */
function laugh() {
  let s = chance(0.6) ? 'BA' : 'HA';
  const n = 5 + Math.floor(Math.random() * 9);
  for (let i = 0; i < n; i++) s += chance(0.15) ? 'HHA' : chance(0.1) ? 'AH' : 'HA';
  return s;
}
const lmao = () => (chance(0.5) ? 'LMAO' : 'LMFAO') + 'O'.repeat(2 + Math.floor(Math.random() * 9));

/** One keyboard slip in a word: neighbouring key, swapped letters, a doubled or dropped letter. */
function typo(w) {
  const letters = [...w];
  const idx = letters.map((c, i) => (/[a-z]/i.test(c) ? i : -1)).filter((i) => i >= 0);
  if (idx.length < 3) return w;
  const i = idx[1 + Math.floor(Math.random() * (idx.length - 1))];
  const c = letters[i];
  const up = c === c.toUpperCase();
  const r = Math.random();
  if (r < 0.45 && NEAR[c.toLowerCase()]) {
    const n = pick(NEAR[c.toLowerCase()]);
    letters[i] = up ? n.toUpperCase() : n;
  } else if (r < 0.75 && i > idx[0]) {
    [letters[i - 1], letters[i]] = [letters[i], letters[i - 1]];
  } else if (r < 0.88) {
    letters.splice(i, 0, c);
  } else {
    letters.splice(i, 1);
  }
  return letters.join('');
}

const stretch = (w) => {
  const last = w.at(-1);
  return w + last.repeat(2 + Math.floor(Math.random() * 6));
};

/** How hard each level hits (typos, stretching, caps, emoji). 2 is how she actually types. */
const LEVELS = [0, 0.5, 1, 1.8, 3, 5];
export const MAX_LEVEL = LEVELS.length - 1;

/**
 * Rewrites `text` in asia's style. Mentions, emoji, links and code are left alone.
 * @param {number} level 1 (mild) … 5 (unreadable); 2 = her real typo rate
 */
export function asiafy(text, level = 2) {
  const k = LEVELS[Math.max(1, Math.min(MAX_LEVEL, Math.round(level)))];
  const p = (base) => Math.min(0.95, base * k);
  const keep = [];
  // Protect things that must not change: <@id>, <:emoji:id>, links, `code`.
  let s = String(text).replace(/<[@#:a][^>]*>|https?:\/\/\S+|`[^`]*`/g, (m) => `\u0000${keep.push(m) - 1}\u0000`);

  for (const [re, rep, p] of SLANG) s = s.replace(re, (m) => (chance(p) ? (typeof rep === 'function' ? rep() : rep) : m));
  s = s.replace(NO_APOS, (m, a, b) => (chance(0.6) ? a + b : m));

  // Full stops: she basically never ends with one; sometimes a sentence trails off into "-".
  s = s.replace(/\.(\s|$)/g, (m, sp) => (chance(0.85) ? sp : m)).trim();
  if (chance(0.05) && /\w$/.test(s)) s += '-';

  const caps = chance(Math.min(0.85, (/!|\?{2,}/.test(s) ? 0.6 : 0.3) * (k > 1 ? 1 + (k - 1) * 0.2 : k)));
  const words = s.split(/(\s+)/);
  const out = words.map((w) => {
    if (/\u0000/.test(w) || !/[a-z]/i.test(w)) return w;
    let x = w;
    if (STRETCH_ONE.test(x) && chance(p(caps ? 0.45 : 0.2))) x = x.replace(STRETCH, stretch);
    if (/^(yes|yeah|okay|sorry|right|yess)$/i.test(x) && chance(p(0.25))) x += x.at(-1);
    // Higher levels: several slips per word, and shorter words too.
    for (let t = 0; t < Math.ceil(k); t++) if (x.length >= (k > 2 ? 3 : 4) && chance(p(caps ? 0.16 : 0.07))) x = typo(x);
    return x;
  });
  s = out.join('');
  // Level 4+: spaces start going missing (oushilowkcantarguewthat).
  if (k >= 3) s = s.replace(/(\w) (\w)/g, (m, a, b) => (chance((k - 2) * 0.06) ? a + b : m));

  if (chance(0.08)) s = pick(OPENERS) + s;
  else if (chance(0.07)) s += pick(CLOSERS);

  if (caps) s = s.toUpperCase(); // placeholders are digits, so they survive
  else if (chance(0.55)) s = s.replace(/^(\W*)([A-Z])(?![A-Z])/, (m, a, b) => a + b.toLowerCase());
  s = s.replace(/\bI\b/g, (m) => (caps ? m : chance(0.4) ? 'i' : m));

  if (chance(p(caps ? 0.35 : 0.22))) s += (chance(0.3) ? '' : ' ') + pick(TAILS);

  return s.replace(/\u0000(\d+)\u0000/g, (_, i) => keep[i]).slice(0, 2000);
}
