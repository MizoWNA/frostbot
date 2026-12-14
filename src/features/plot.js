// Function plots for `frst plot`: y = f(x), parametric (x(t), y(t)) and polar r(θ) curves on a
// dark Discord-style grid, with typeset legend labels.
import { createCanvas } from '@napi-rs/canvas';
import { THEME, texImage } from './mathrender.js';
import './quotecard.js'; // registers the Figtree/Noto fonts

const W = 1200;
const H = 760;
const M = { l: 78, r: 34, t: 34, b: 58 };
const SAMPLES = 2400;

/** "Nice" tick step for a range (1, 2, 5 × 10^n), aiming for about `target` ticks. */
function niceStep(span, target = 8) {
  const raw = span / target;
  const p = 10 ** Math.floor(Math.log10(raw));
  const m = raw / p;
  return (m < 1.5 ? 1 : m < 3.5 ? 2 : m < 7.5 ? 5 : 10) * p;
}

const tickLabel = (v, step) => {
  if (Math.abs(v) < step * 1e-9) return '0';
  const dec = Math.max(0, -Math.floor(Math.log10(step)));
  const s = Math.abs(v) >= 1e6 || Math.abs(v) < 1e-4 ? v.toExponential(1) : v.toFixed(Math.min(dec, 6));
  return s.replace(/\.0+$|(\.\d*?)0+$/, '$1');
};

/** Samples every curve into polylines of [x, y] (NaN breaks a line). */
function sample(curves, xr) {
  return curves.map((c) => {
    const pts = [];
    if (c.kind === 'fx') {
      for (let i = 0; i <= SAMPLES; i++) {
        const x = xr[0] + ((xr[1] - xr[0]) * i) / SAMPLES;
        let y;
        try { y = c.f(x); } catch { y = NaN; }
        pts.push([x, typeof y === 'number' ? y : NaN]);
      }
    } else {
      const [t0, t1] = c.tRange;
      for (let i = 0; i <= SAMPLES; i++) {
        const t = t0 + ((t1 - t0) * i) / SAMPLES;
        let x;
        let y;
        try {
          if (c.kind === 'polar') {
            const r = c.r(t);
            x = r * Math.cos(t);
            y = r * Math.sin(t);
          } else {
            x = c.fx(t);
            y = c.fy(t);
          }
        } catch { x = NaN; y = NaN; }
        pts.push([typeof x === 'number' ? x : NaN, typeof y === 'number' ? y : NaN]);
      }
    }
    return pts;
  });
}

/** A y (or x) window that ignores asymptote spikes: robust percentiles, padded. */
function autoRange(values) {
  const v = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!v.length) return [-10, 10];
  const lo = v[0];
  const hi = v[v.length - 1];
  const p = (q) => v[Math.min(v.length - 1, Math.max(0, Math.round(q * (v.length - 1))))];
  let [a, b] = [lo, hi];
  const core = p(0.97) - p(0.03);
  if (core > 0 && hi - lo > 12 * core) [a, b] = [p(0.03), p(0.97)];
  if (a === b) [a, b] = [a - 1, b + 1];
  const pad = (b - a) * 0.08;
  return [a - pad, b + pad];
}

/**
 * @param {Array} curves [{kind:'fx', f, tex} | {kind:'param', fx, fy, tRange, tex} | {kind:'polar', r, tRange, tex}]
 * @param {object} o { x: [a,b] | null, y: [c,d] | null }
 * @returns {Promise<Buffer>} PNG
 */
export async function renderPlot(curves, { x = null, y = null } = {}) {
  const onlyFx = curves.every((c) => c.kind === 'fx');
  let xr = x ?? (onlyFx ? [-10, 10] : null);
  let lines = sample(curves, xr ?? [-10, 10]);
  if (!xr) xr = autoRange(lines.flat().map((p) => p[0]));
  let yr = y ?? autoRange(lines.flat().filter((p) => p[0] >= xr[0] && p[0] <= xr[1]).map((p) => p[1]));
  if (!onlyFx && !x && !y) { // parametric / polar: same scale on both axes so circles look round
    const pw = W - M.l - M.r;
    const ph = H - M.t - M.b;
    const sx = (xr[1] - xr[0]) / pw;
    const sy = (yr[1] - yr[0]) / ph;
    const s = Math.max(sx, sy);
    const cx = (xr[0] + xr[1]) / 2;
    const cy = (yr[0] + yr[1]) / 2;
    xr = [cx - (s * pw) / 2, cx + (s * pw) / 2];
    yr = [cy - (s * ph) / 2, cy + (s * ph) / 2];
  }
  if (onlyFx && x == null) lines = sample(curves, xr);

  const canvas = createCanvas(W, H);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = THEME.bg;
  ctx.beginPath();
  ctx.roundRect(0, 0, W, H, 18);
  ctx.fill();

  const px = (vx) => M.l + ((vx - xr[0]) / (xr[1] - xr[0])) * (W - M.l - M.r);
  const py = (vy) => H - M.b - ((vy - yr[0]) / (yr[1] - yr[0])) * (H - M.t - M.b);

  // Grid + tick labels.
  ctx.font = '600 18px Figtree, "Noto Sans"';
  ctx.lineWidth = 1;
  const xs = niceStep(xr[1] - xr[0], 10);
  const ys = niceStep(yr[1] - yr[0], 8);
  ctx.strokeStyle = THEME.grid;
  ctx.fillStyle = THEME.muted;
  ctx.textAlign = 'center';
  for (let v = Math.ceil(xr[0] / xs) * xs; v <= xr[1] + xs * 1e-9; v += xs) {
    const X = Math.round(px(v)) + 0.5;
    ctx.beginPath(); ctx.moveTo(X, M.t); ctx.lineTo(X, H - M.b); ctx.stroke();
    ctx.fillText(tickLabel(v, xs), X, H - M.b + 30);
  }
  ctx.textAlign = 'right';
  for (let v = Math.ceil(yr[0] / ys) * ys; v <= yr[1] + ys * 1e-9; v += ys) {
    const Y = Math.round(py(v)) + 0.5;
    ctx.beginPath(); ctx.moveTo(M.l, Y); ctx.lineTo(W - M.r, Y); ctx.stroke();
    ctx.fillText(tickLabel(v, ys), M.l - 12, Y + 6);
  }

  // Axes through 0 when visible.
  ctx.strokeStyle = THEME.axis;
  ctx.lineWidth = 2;
  if (yr[0] <= 0 && yr[1] >= 0) { const Y = py(0); ctx.beginPath(); ctx.moveTo(M.l, Y); ctx.lineTo(W - M.r, Y); ctx.stroke(); }
  if (xr[0] <= 0 && xr[1] >= 0) { const X = px(0); ctx.beginPath(); ctx.moveTo(X, M.t); ctx.lineTo(X, H - M.b); ctx.stroke(); }

  // Curves, clipped to the plot area; a jump of more than a screen (an asymptote) breaks the line.
  ctx.save();
  ctx.beginPath();
  ctx.rect(M.l, M.t, W - M.l - M.r, H - M.t - M.b);
  ctx.clip();
  ctx.lineWidth = 3.5;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  const span = H - M.t - M.b;
  lines.forEach((pts, i) => {
    ctx.strokeStyle = THEME.curves[i % THEME.curves.length];
    ctx.beginPath();
    let pen = false;
    let lastY = null;
    for (const [vx, vy] of pts) {
      if (!Number.isFinite(vx) || !Number.isFinite(vy)) { pen = false; continue; }
      const X = px(vx);
      const Y = py(vy);
      if (Math.abs(Y) > 1e6 || Math.abs(X) > 1e6) { pen = false; continue; }
      if (pen && lastY != null && Math.abs(Y - lastY) > span * 1.2 && curves[i].kind === 'fx') pen = false;
      if (pen) ctx.lineTo(X, Y); else ctx.moveTo(X, Y);
      pen = true;
      lastY = Y;
    }
    ctx.stroke();
  });
  ctx.restore();

  // Legend: a chip per curve with its typeset formula.
  const labels = [];
  for (const [i, c] of curves.entries()) {
    const t = await texImage(c.tex, { exPx: 10 }).catch(() => null);
    if (t) labels.push({ ...t, color: THEME.curves[i % THEME.curves.length] });
  }
  if (labels.length) {
    const maxW = Math.min(520, Math.max(...labels.map((l) => l.w)));
    const rowH = Math.max(34, ...labels.map((l) => Math.min(l.h, 60) + 10));
    const boxW = maxW + 64;
    const boxH = rowH * labels.length + 16;
    const bx = M.l + 14;
    const by = M.t + 14;
    ctx.fillStyle = 'rgba(30,31,34,0.88)';
    ctx.beginPath();
    ctx.roundRect(bx, by, boxW, boxH, 12);
    ctx.fill();
    labels.forEach((l, i) => {
      const cy = by + 8 + rowH * i + rowH / 2;
      ctx.strokeStyle = l.color;
      ctx.lineWidth = 4;
      ctx.beginPath(); ctx.moveTo(bx + 14, cy); ctx.lineTo(bx + 40, cy); ctx.stroke();
      const s = Math.min(1, maxW / l.w, 60 / l.h);
      ctx.drawImage(l.img, bx + 52, cy - (l.h * s) / 2, l.w * s, l.h * s);
    });
  }
  return canvas.encode('png');
}
