// Renders a quote card (avatar fading into a dark panel, the quote, the author) for the halls.
import { createCanvas, loadImage, GlobalFonts } from '@napi-rs/canvas';
import { fileURLToPath } from 'node:url';

const FONT_DIR = fileURLToPath(new URL('../../assets/fonts/', import.meta.url));
// Figtree (close to Discord's gg sans) for text; Noto only as a fallback for symbols and other scripts.
// Emoji are drawn as images: Twemoji (what Discord uses) and the server's own custom emoji.
for (const f of ['Figtree-Medium', 'Figtree-SemiBold', 'Figtree-Bold', 'Figtree-ExtraBold']) GlobalFonts.registerFromPath(`${FONT_DIR}${f}.ttf`, 'Figtree');
for (const f of ['NotoSans-Regular', 'NotoSansSymbols-Regular', 'NotoSansSymbols2-Regular', 'NotoSansMath-Regular']) {
  GlobalFonts.registerFromPath(`${FONT_DIR}${f}.ttf`);
}
// Arabic and Japanese (the CJK one covers most Chinese too).
for (const f of ['NotoSansArabic-Regular.ttf', 'NotoSansArabic-Bold.ttf', 'NotoSansJP-Regular.otf']) GlobalFonts.registerFromPath(`${FONT_DIR}${f}`);
export const FAMILY = 'Figtree, "Noto Sans", "Noto Sans Arabic", "Noto Sans Symbols", "Noto Sans Symbols 2", "Noto Sans Math", "Noto Sans JP"';
export const font = (weight, size, style = '') => `${style} ${weight} ${size}px ${FAMILY}`.trim();

const W = 1200;
const H = 600;
const TEXT_X = 640;
const TEXT_W = W - TEXT_X - 70;

/** Discord markup → plain text for the card. */
export function cleanText(msg) {
  const g = msg.guild;
  return (msg.content ?? '')
    .replace(/<@!?(\d+)>/g, (_, id) => `@${g?.members.cache.get(id)?.displayName ?? msg.client.users.cache.get(id)?.username ?? 'someone'}`)
    .replace(/<@&(\d+)>/g, (_, id) => `@${g?.roles.cache.get(id)?.name ?? 'role'}`)
    .replace(/<#(\d+)>/g, (_, id) => `#${g?.channels.cache.get(id)?.name ?? 'channel'}`)
    .replace(/<t:(\d+)(?::\w)?>/g, (_, t) => new Date(Number(t) * 1000).toUTCString().slice(5, 16))
    .replace(/\|\|(.+?)\|\|/gs, (_, s) => '█'.repeat(Math.min(s.length, 12)))
    .replace(/(\*\*|__|~~|`{1,3})/g, '')
    .replace(/^#{1,3}\s+|^-#\s+|^>\s?/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// ---------------------------------------------------------------- emoji as images

const EMOJI_RE = /<a?:\w+:(\d+)>|\p{RI}\p{RI}|[#*0-9]\uFE0F?\u20E3|\p{Extended_Pictographic}(?:\uFE0F|\p{EMod})?(?:\u200D\p{Extended_Pictographic}(?:\uFE0F|\p{EMod})?)*/gu;
const emojiCache = new Map(); // url → Image | null

/** Downloads and decodes a picture, giving up after 5 s (null on any failure). */
export async function fetchImage(url) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(5000) });
    if (!res.ok) return null;
    return await loadImage(Buffer.from(await res.arrayBuffer()));
  } catch {
    return null;
  }
}
const twemoji = (e) => {
  const cps = [...e].map((c) => c.codePointAt(0).toString(16));
  const code = (e.includes('\u200D') ? cps : cps.filter((c) => c !== 'fe0f')).join('-');
  return `https://cdn.jsdelivr.net/gh/jdecked/twemoji@latest/assets/72x72/${code}.png`;
};
async function emojiImage(url) {
  if (!emojiCache.has(url)) {
    emojiCache.set(url, await fetchImage(url));
    if (emojiCache.size > 500) emojiCache.delete(emojiCache.keys().next().value);
  }
  return emojiCache.get(url);
}

/**
 * Swaps every emoji in `strs` for a private-use character and loads its picture.
 * Returns the swapped strings and a map placeholder → Image (null if it couldn't load).
 */
export async function prepareEmoji(strs) {
  const em = new Map();
  const byKey = new Map();
  let next = 0xE000;
  const out = strs.map((s) => s.replace(EMOJI_RE, (m, customId) => {
    if (!byKey.has(m)) {
      const ph = String.fromCharCode(next++);
      byKey.set(m, ph);
      em.set(ph, customId ? `https://cdn.discordapp.com/emojis/${customId}.png?size=96` : twemoji(m));
    }
    return byKey.get(m);
  }));
  await Promise.all([...em].map(async ([ph, url]) => em.set(ph, await emojiImage(url))));
  return { out, em };
}

const fontPx = (ctx) => Number(ctx.font.match(/(\d+)px/)?.[1] ?? 16);
const PH = /[\uE000-\uF8FF]/;

/** Width of `s` in the current font, counting emoji placeholders as square images. */
export function measure(ctx, s, em) {
  const size = fontPx(ctx);
  let w = 0;
  for (const part of s.split(/([\uE000-\uF8FF])/)) {
    if (!part) continue;
    w += PH.test(part) ? (em.get(part) ? size * 1.2 : 0) : ctx.measureText(part).width;
  }
  return w;
}

/** fillText that draws emoji placeholders as their pictures. */
export function draw(ctx, s, x, y, em, align = 'left') {
  const size = fontPx(ctx);
  const saved = ctx.textAlign;
  ctx.textAlign = 'left';
  let cx = align === 'right' ? x - measure(ctx, s, em) : x;
  for (const part of s.split(/([\uE000-\uF8FF])/)) {
    if (!part) continue;
    if (PH.test(part)) {
      const img = em.get(part);
      if (img) { ctx.drawImage(img, cx + size * 0.08, y - size * 0.9, size * 1.04, size * 1.04); cx += size * 1.2; }
    } else {
      ctx.fillText(part, cx, y);
      cx += ctx.measureText(part).width;
    }
  }
  ctx.textAlign = saved;
}

// ---------------------------------------------------------------- layout

/** Word-wraps `text` to `width`, honouring line breaks and splitting over-long words. */
export function wrap(ctx, text, width, em) {
  const m = (t) => measure(ctx, t, em);
  const lines = [];
  for (const para of text.split('\n')) {
    let line = '';
    for (const word of para.split(/\s+/)) {
      if (!word) continue;
      let w = word;
      while (m(w) > width) { // a single huge word: hard-split it
        let cut = w.length - 1;
        while (cut > 1 && m(w.slice(0, cut)) > width) cut--;
        if (line) { lines.push(line); line = ''; }
        lines.push(w.slice(0, cut));
        w = w.slice(cut);
      }
      const next = line ? `${line} ${w}` : w;
      if (m(next) > width && line) { lines.push(line); line = w; } else line = next;
    }
    lines.push(line);
  }
  return lines;
}

function fitText(ctx, text, maxH, em) {
  for (let size = 48; size >= 24; size -= 2) {
    ctx.font = font(600, size);
    const lh = size * 1.3;
    const lines = wrap(ctx, text, TEXT_W, em);
    if (lines.length * lh <= maxH) return { size, lh, lines };
  }
  ctx.font = font(600, 24);
  const lh = 24 * 1.3;
  const lines = wrap(ctx, text, TEXT_W, em).slice(0, Math.floor(maxH / lh));
  let last = lines[lines.length - 1] ?? '';
  while (last && measure(ctx, `${last}…`, em) > TEXT_W) last = last.slice(0, -1);
  lines[lines.length - 1] = `${last}…`;
  return { size: 24, lh, lines };
}

const fit = (ctx, s, width, em) => {
  let t = s;
  while (t.length > 1 && measure(ctx, t, em) > width) t = t.slice(0, -1);
  return t === s ? s : `${t.trimEnd()}…`;
};

/**
 * @param {object} o
 * @param {string} o.text        the quote (already cleaned)
 * @param {string} o.name        display name
 * @param {string} o.username    @handle
 * @param {string} o.avatarURL   png url
 * @param {string} o.label       e.g. "HALL OF FAME"
 * @param {string} o.accent      css colour for the label and quote mark
 * @param {string} o.footer      small line at the bottom right (channel · date)
 * @returns {Promise<Buffer>} PNG
 */
export async function renderQuote({ text, name, username, avatarURL, label, accent, footer }) {
  const { out: [qText, qName, qFooter], em } = await prepareEmoji([text || '…', name, footer]);
  const canvas = createCanvas(W, H);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#0b0b0e';
  ctx.fillRect(0, 0, W, H);

  // Avatar on the left in black and white, fading into the panel.
  const avatar = await fetchImage(avatarURL);
  if (avatar) {
    ctx.filter = 'grayscale(1) brightness(0.9)';
    ctx.drawImage(avatar, 0, 0, H, H);
    ctx.filter = 'none';
  }
  const fade = ctx.createLinearGradient(0, 0, H, 0);
  fade.addColorStop(0, 'rgba(11,11,14,0)');
  fade.addColorStop(0.4, 'rgba(11,11,14,0.1)');
  fade.addColorStop(0.75, 'rgba(11,11,14,0.75)');
  fade.addColorStop(0.95, 'rgba(11,11,14,1)');
  ctx.fillStyle = fade;
  ctx.fillRect(0, 0, H + 2, H);
  const vignette = ctx.createLinearGradient(0, 0, 0, H);
  vignette.addColorStop(0, 'rgba(11,11,14,0.35)');
  vignette.addColorStop(0.2, 'rgba(11,11,14,0)');
  vignette.addColorStop(0.8, 'rgba(11,11,14,0)');
  vignette.addColorStop(1, 'rgba(11,11,14,0.45)');
  ctx.fillStyle = vignette;
  ctx.fillRect(0, 0, H, H);

  // A faint glow of the hall's colour behind the text.
  const glow = ctx.createRadialGradient(W - 80, 60, 0, W - 80, 60, 520);
  glow.addColorStop(0, `${accent}26`);
  glow.addColorStop(1, `${accent}00`);
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, W, H);

  // Label, top right.
  ctx.font = font(700, 18);
  ctx.letterSpacing = '4px';
  ctx.fillStyle = accent;
  ctx.textAlign = 'right';
  ctx.fillText(label, W - 60, 62);
  ctx.letterSpacing = '0px';
  ctx.textAlign = 'left';

  // Quote mark.
  ctx.font = font(800, 120);
  ctx.fillStyle = accent;
  ctx.globalAlpha = 0.85;
  ctx.fillText('“', TEXT_X - 6, 175);
  ctx.globalAlpha = 1;

  // The quote, vertically centred in its box.
  const top = 190;
  const box = 250;
  const { lh, lines } = fitText(ctx, qText, box, em);
  ctx.fillStyle = '#f2f3f5';
  let y = top + (box - lines.length * lh) / 2 + lh * 0.8;
  for (const l of lines) { draw(ctx, l, TEXT_X, y, em); y += lh; }

  // Author.
  const ay = Math.max(y + 34, 490);
  ctx.fillStyle = accent;
  ctx.fillRect(TEXT_X, ay - 9, 28, 3);
  ctx.font = font(700, 28);
  ctx.fillStyle = '#ffffff';
  draw(ctx, fit(ctx, qName, TEXT_W - 44, em), TEXT_X + 42, ay, em);
  ctx.font = font(500, 20);
  ctx.fillStyle = '#8e9297';
  ctx.fillText(fit(ctx, `@${username}`, TEXT_W - 44, em), TEXT_X + 42, ay + 30);

  // Footer.
  ctx.font = font(500, 16);
  ctx.fillStyle = '#5c6066';
  draw(ctx, fit(ctx, qFooter, TEXT_W, em), W - 60, H - 30, em, 'right');

  return canvas.encode('png');
}
