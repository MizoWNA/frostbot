// Picture commands: the profile card (`frst card`), meme captions (`frst caption`) and the
// speech-bubble cutout (`frst bubble`). Same fonts and emoji handling as the quote cards.
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { font, fetchImage, prepareEmoji, draw, measure, wrap } from './quotecard.js';
import { animatedGif, renderGif } from './gif.js';

const MAX_SIDE = 2048; // inputs are scaled down to this, so huge uploads stay cheap
const MAX_DOWNLOAD = 15 * 1024 * 1024;

/**
 * Runs a picture through `layout(w, h)` → { width, height, paint(ctx, picture) }.
 * Animated gifs stay animated; everything else comes out as a PNG. Returns { data, ext }.
 */
async function edit(url, layout) {
  const res = await fetch(url, { signal: AbortSignal.timeout(10_000) }).catch(() => null);
  if (!res?.ok || Number(res.headers.get('content-length')) > MAX_DOWNLOAD) throw new Error('I couldn\'t load that image (or it\'s over 15 MB).');
  const buf = Buffer.from(await res.arrayBuffer());
  const gif = animatedGif(buf);
  if (gif) return { data: await renderGif(gif, layout), ext: 'gif' };
  const img = await loadImage(buf).catch(() => null);
  if (!img) throw new Error('I couldn\'t load that image.');
  const k = Math.min(1, MAX_SIDE / Math.max(img.width, img.height));
  const { width, height, paint } = layout(Math.max(1, Math.round(img.width * k)), Math.max(1, Math.round(img.height * k)));
  const c = createCanvas(width, height);
  paint(c.getContext('2d'), img);
  return { data: await c.encode('png'), ext: 'png' };
}

// ---------------------------------------------------------------- caption

/** Classic meme caption: a white bar above the picture with big bold black text. */
export async function renderCaption(url, text) {
  const { out: [t], em } = await prepareEmoji([text]);
  return edit(url, (w, h) => {
    const scratch = createCanvas(10, 10).getContext('2d');
    // Font size: ~1/10 of the width, smaller for long captions, never tiny.
    let size = Math.max(18, Math.round(w / 10));
    let lines;
    for (;;) {
      scratch.font = font(800, size);
      lines = wrap(scratch, t, w * 0.9, em);
      if (lines.length <= 4 || size <= 18) break;
      size = Math.round(size * 0.88);
    }
    const lineH = size * 1.18;
    const pad = size * 0.55;
    const barH = Math.round(lines.length * lineH + pad * 2);
    return {
      width: w,
      height: h + barH,
      paint(ctx, img) {
        ctx.fillStyle = '#fff';
        ctx.fillRect(0, 0, w, barH);
        ctx.drawImage(img, 0, barH, w, h);
        ctx.fillStyle = '#000';
        ctx.font = font(800, size);
        lines.forEach((l, i) => {
          const lw = measure(ctx, l, em);
          draw(ctx, l, (w - lw) / 2, pad + size * 0.95 + i * lineH, em);
        });
      },
    };
  });
}

// ---------------------------------------------------------------- speech bubble

/**
 * The speech-bubble meme: a bubble at the top with its tail pointing down-left. `cut` (default)
 * makes it transparent so Discord's background shows through; otherwise it's white.
 */
export function renderBubble(url, { cut = true, flip = false } = {}) {
  return edit(url, (w, h) => ({
    width: w,
    height: h,
    paint(ctx, img) {
      ctx.drawImage(img, 0, 0, w, h);
      const bh = Math.max(40, h * 0.2); // bubble height
      ctx.beginPath();
      ctx.ellipse(w / 2, -bh * 0.35, w * 0.75, bh * 1.2, 0, 0, Math.PI * 2);
      const tx = flip ? w * 0.68 : w * 0.32; // where the tail leaves the bubble
      ctx.moveTo(tx - w * 0.07, bh * 0.6);
      ctx.quadraticCurveTo(tx + (flip ? w * 0.06 : -w * 0.06), bh * 1.25, tx + (flip ? w * 0.12 : -w * 0.12), bh * 1.65);
      ctx.quadraticCurveTo(tx + (flip ? -w * 0.02 : w * 0.02), bh * 1.2, tx + w * 0.07, bh * 0.6);
      ctx.closePath();
      ctx.globalCompositeOperation = cut ? 'destination-out' : 'source-over';
      ctx.fillStyle = '#fff';
      ctx.fill();
      ctx.globalCompositeOperation = 'source-over';
    },
  }));
}

// ---------------------------------------------------------------- profile card

const W = 1200;
const H = 600;
const ago = (d) => {
  const days = Math.floor((Date.now() - d.getTime()) / 86_400_000);
  if (days < 1) return 'today';
  if (days < 31) return `${days}d ago`;
  const mo = Math.floor(days / 30.44);
  return mo < 12 ? `${mo}mo ago` : `${Math.floor(mo / 12)}y ${mo % 12 ? `${mo % 12}mo ` : ''}ago`;
};
const fmtDate = (d) => d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
const hex = (n) => `#${(n || 0x7dd3fc).toString(16).padStart(6, '0')}`;
const compact = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e4 ? `${(n / 1e3).toFixed(1)}k` : n.toLocaleString('en-US'));

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
}

/**
 * @param {object} o
 * @param {string} o.name display name · @param {string} o.username
 * @param {string} o.avatarURL · @param {string|null} o.bannerURL
 * @param {number} o.accent role/profile colour · @param {string|null} o.role top role name
 * @param {Date} o.joined · @param {Date} o.created
 * @param {{total:number, prenuke:number, rank:number|null, ranked:number, week:number, today:number, last30:number[]}} o.stats
 * @param {{name:string, hours:number}|null} o.mc
 */
export async function renderProfileCard(o) {
  const c = createCanvas(W, H);
  const ctx = c.getContext('2d');
  const accent = hex(o.accent);

  // Background: their banner, blurred and darkened, else a gradient in their colour.
  ctx.fillStyle = '#1e1f22';
  ctx.fillRect(0, 0, W, H);
  const banner = o.bannerURL ? await fetchImage(o.bannerURL) : null;
  if (banner) {
    const k = Math.max(W / banner.width, H / banner.height);
    ctx.filter = 'blur(14px)';
    ctx.drawImage(banner, (W - banner.width * k) / 2, (H - banner.height * k) / 2, banner.width * k, banner.height * k);
    ctx.filter = 'none';
  } else {
    const g = ctx.createLinearGradient(0, 0, W, H);
    g.addColorStop(0, accent);
    g.addColorStop(1, '#1e1f22');
    ctx.globalAlpha = 0.55;
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);
    ctx.globalAlpha = 1;
  }
  ctx.fillStyle = 'rgba(17,18,20,0.62)';
  ctx.fillRect(0, 0, W, H);

  // Avatar with a ring in their colour.
  const av = await fetchImage(o.avatarURL);
  const AX = 70;
  const AY = 60;
  const AR = 100;
  ctx.fillStyle = accent;
  ctx.beginPath();
  ctx.arc(AX + AR, AY + AR, AR + 8, 0, Math.PI * 2);
  ctx.fill();
  if (av) {
    ctx.save();
    ctx.beginPath();
    ctx.arc(AX + AR, AY + AR, AR, 0, Math.PI * 2);
    ctx.clip();
    ctx.drawImage(av, AX, AY, AR * 2, AR * 2);
    ctx.restore();
  }

  // Name, @username, top role.
  const { out: [name], em } = await prepareEmoji([o.name]);
  const TX = AX + AR * 2 + 50;
  let size = 60;
  ctx.font = font(800, size);
  while (measure(ctx, name, em) > W - TX - 60 && size > 30) ctx.font = font(800, (size -= 4));
  ctx.fillStyle = '#fff';
  draw(ctx, name, TX, AY + 78, em);
  ctx.font = font(500, 28);
  ctx.fillStyle = '#b5bac1';
  ctx.fillText(`@${o.username}`, TX, AY + 122);
  if (o.role) {
    ctx.font = font(700, 22);
    const rw = ctx.measureText(o.role).width + 50;
    ctx.fillStyle = 'rgba(255,255,255,0.08)';
    roundRect(ctx, TX, AY + 145, rw, 40, 20);
    ctx.fill();
    ctx.fillStyle = accent;
    ctx.beginPath();
    ctx.arc(TX + 20, AY + 165, 7, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#e3e5e8';
    ctx.fillText(o.role, TX + 36, AY + 173);
  }

  // Stat tiles.
  const s = o.stats;
  const tiles = [
    ['MESSAGES', compact(s.total), s.rank ? `#${s.rank} of ${s.ranked.toLocaleString('en-US')}` : 'not ranked yet'],
    ['THIS WEEK', compact(s.week), `${compact(s.today)} today`],
    ['JOINED', ago(o.joined), fmtDate(o.joined)],
    o.mc ? ['PLAYTIME', `${o.mc.hours >= 10 ? Math.round(o.mc.hours) : o.mc.hours.toFixed(1)}h`, o.mc.name] : ['ACCOUNT', ago(o.created), fmtDate(o.created)],
  ];
  const TY = 300;
  const TW = (W - 140 - 3 * 20) / 4;
  tiles.forEach(([label, big, small], i) => {
    const x = 70 + i * (TW + 20);
    ctx.fillStyle = 'rgba(255,255,255,0.06)';
    roundRect(ctx, x, TY, TW, 130, 18);
    ctx.fill();
    ctx.fillStyle = '#949ba4';
    ctx.font = font(700, 18);
    ctx.fillText(label, x + 22, TY + 34);
    ctx.fillStyle = '#fff';
    let bs = 44;
    ctx.font = font(800, bs);
    while (ctx.measureText(big).width > TW - 44 && bs > 24) ctx.font = font(800, (bs -= 2));
    ctx.fillText(big, x + 22, TY + 84);
    ctx.fillStyle = '#b5bac1';
    ctx.font = font(500, 20);
    let sm = small;
    while (ctx.measureText(sm).width > TW - 44 && sm.length > 4) sm = `${sm.slice(0, -2)}…`;
    ctx.fillText(sm, x + 22, TY + 114);
  });

  // Last 30 days of messages.
  const CX = 70;
  const CY = 470;
  const CW = W - 140;
  const CH = 90;
  ctx.fillStyle = '#949ba4';
  ctx.font = font(700, 18);
  ctx.fillText('LAST 30 DAYS', CX, CY - 8);
  if (s.prenuke) {
    ctx.textAlign = 'right';
    ctx.font = font(500, 18);
    ctx.fillText(`incl. ${compact(s.prenuke)} from before the nuke`, CX + CW, CY - 8);
    ctx.textAlign = 'left';
  }
  const max = Math.max(1, ...s.last30);
  const bw = CW / 30;
  s.last30.forEach((n, i) => {
    const bh = n ? Math.max(4, (n / max) * (CH - 10)) : 3;
    ctx.fillStyle = n ? accent : 'rgba(255,255,255,0.1)';
    ctx.globalAlpha = n ? 0.55 + 0.45 * (n / max) : 1;
    roundRect(ctx, CX + i * bw + 3, CY + 10 + (CH - 10 - bh), bw - 6, bh, 4);
    ctx.fill();
  });
  ctx.globalAlpha = 1;
  return c.encode('png');
}

// ---------------------------------------------------------------- leaderboard (`frst lb`)

const LB_W = 1000;
const LB_ROW = 84;
const LB_HEAD = 130;
const MEDAL_COLORS = ['#f5c542', '#c9d1d9', '#d4894a'];

/** Shortens `s` with … until it fits `width` at the current font (plain text only). */
const clip = (ctx, s, width) => {
  if (ctx.measureText(s).width <= width) return s;
  while (s.length > 1 && ctx.measureText(`${s}…`).width > width) s = s.slice(0, -1);
  return `${s}…`;
};

/**
 * One leaderboard page as a PNG.
 * o: { title, subtitle, top (the #1 value, for the bars), rows: [{ rank, name, username, avatarURL,
 *      color, value (number), label (big text), detail? (small text under it), me? }] }
 */
export async function renderLeaderboard(o) {
  const H = LB_HEAD + o.rows.length * LB_ROW + 30;
  const c = createCanvas(LB_W, H);
  const ctx = c.getContext('2d');

  ctx.fillStyle = '#1e1f22';
  ctx.fillRect(0, 0, LB_W, H);
  const g = ctx.createLinearGradient(0, 0, LB_W, H);
  g.addColorStop(0, 'rgba(125,211,252,0.22)');
  g.addColorStop(0.6, 'rgba(30,31,34,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, LB_W, H);

  // Header.
  const { out: [title], em: headEm } = await prepareEmoji([o.title]);
  ctx.font = font(800, 46);
  ctx.fillStyle = '#fff';
  draw(ctx, title, 50, 72, headEm);
  ctx.font = font(500, 24);
  ctx.fillStyle = '#949ba4';
  ctx.fillText(o.subtitle, 52, 108);

  const names = await prepareEmoji(o.rows.map((r) => r.name));
  const avatars = await Promise.all(o.rows.map((r) => (r.avatarURL ? fetchImage(r.avatarURL) : null)));
  const top = Math.max(1, o.top);

  o.rows.forEach((r, i) => {
    const y = LB_HEAD + i * LB_ROW;
    const accent = r.color && r.color !== '#000000' ? r.color : '#7dd3fc';

    // Row card (yours gets an outline).
    ctx.fillStyle = r.me ? 'rgba(125,211,252,0.14)' : 'rgba(255,255,255,0.05)';
    roundRect(ctx, 40, y + 6, LB_W - 80, LB_ROW - 12, 16);
    ctx.fill();
    if (r.me) {
      ctx.strokeStyle = 'rgba(125,211,252,0.7)';
      ctx.lineWidth = 2;
      ctx.stroke();
    }

    // Rank: medal circle for the top 3, plain number after.
    const cy = y + LB_ROW / 2;
    if (r.rank <= 3) {
      ctx.fillStyle = MEDAL_COLORS[r.rank - 1];
      ctx.beginPath();
      ctx.arc(88, cy, 22, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#1e1f22';
    } else ctx.fillStyle = '#b5bac1';
    ctx.textAlign = 'center';
    ctx.font = font(800, r.rank >= 100 ? 22 : 26);
    ctx.fillText(String(r.rank), 88, cy + 9);
    ctx.textAlign = 'left';

    // Avatar.
    const AX = 128;
    const AR = 26;
    ctx.save();
    ctx.beginPath();
    ctx.arc(AX + AR, cy, AR, 0, Math.PI * 2);
    ctx.clip();
    if (avatars[i]) ctx.drawImage(avatars[i], AX, cy - AR, AR * 2, AR * 2);
    else { ctx.fillStyle = '#4e5058'; ctx.fillRect(AX, cy - AR, AR * 2, AR * 2); }
    ctx.restore();

    // Value on the right (sets how much room the name gets).
    const RX = LB_W - 64;
    ctx.textAlign = 'right';
    ctx.font = font(800, 32);
    ctx.fillStyle = '#fff';
    ctx.fillText(r.label, RX, r.detail ? cy + 2 : cy + 11);
    let rightW = ctx.measureText(r.label).width;
    if (r.detail) {
      ctx.font = font(500, 17);
      ctx.fillStyle = '#949ba4';
      ctx.fillText(r.detail, RX, cy + 26);
      rightW = Math.max(rightW, ctx.measureText(r.detail).width);
    }
    ctx.textAlign = 'left';

    // Name, @username and a bar for how close they are to #1.
    const NX = AX + AR * 2 + 22;
    const NW = RX - rightW - 30 - NX;
    let name = names.out[i];
    ctx.font = font(700, 28);
    while (measure(ctx, name, names.em) > NW && name.length > 2) name = `${[...name].slice(0, -2).join('')}…`;
    ctx.fillStyle = '#fff';
    draw(ctx, name, NX, cy - 2, names.em);
    const nameW = measure(ctx, name, names.em);
    if (r.username && nameW + 20 < NW) {
      ctx.font = font(500, 20);
      ctx.fillStyle = '#80848e';
      ctx.fillText(clip(ctx, `@${r.username}`, NW - nameW - 14), NX + nameW + 14, cy - 3);
    }
    const BW = Math.max(60, NW);
    ctx.fillStyle = 'rgba(255,255,255,0.08)';
    roundRect(ctx, NX, cy + 12, BW, 8, 4);
    ctx.fill();
    ctx.fillStyle = accent;
    roundRect(ctx, NX, cy + 12, Math.max(8, BW * Math.min(1, r.value / top)), 8, 4);
    ctx.fill();
  });

  return c.encode('png');
}
