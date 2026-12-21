// A small `\chemfig{…}` drawer (MathJax has no chemfig). Covers atoms, - = ~ and wedge bonds,
// [:angle] / [n] / [::turn], (branches), *n(rings), **n(aromatic rings) and fused rings. Angles are
// in degrees, anticlockwise, like chemfig.
import { createCanvas } from '@napi-rs/canvas';

const BOND = 95; // bond length in px (atom letters are about 40 px)
const MAX_ITEMS = 300;
const BOND_RE = /^(<\||\|>|<:|>:|<|>|-|=|~)(\[[^\]]*\])?/;

/** Index of the bracket closing the one at i. */
function closing(s, i) {
  let d = 0;
  for (let j = i; j < s.length; j++) {
    if (s[j] === '(') d++;
    else if (s[j] === ')' && --d === 0) return j;
  }
  throw new Error('Unbalanced ( ) in `\\chemfig`.');
}

function angleOf(opt, previous, fallback) {
  const o = opt?.slice(1, -1).split(',')[0].trim();
  if (!o) return fallback;
  const n = Number(o.replace(/^::?/, ''));
  if (!Number.isFinite(n)) throw new Error(`I don't understand the bond angle \`${o}\` in \`\\chemfig\`.`);
  return o.startsWith('::') ? previous + n : o.startsWith(':') ? n : n * 45;
}

/** chemfig code → { atoms: [{x, y, text}], bonds: [{a, b, type}], circles: [{x, y, r}] } */
function parse(code, sizeOf) {
  const atoms = [];
  const bonds = [];
  const circles = [];
  let items = 0;
  const atom = (x, y, text = '') => atoms.push({ x, y, text, ...sizeOf(text) }) - 1;
  /** How far an atom's label reaches in a direction (bonds stop there). */
  const reach = (a, rad) => (a.w ? Math.min(a.w / 2 / (Math.abs(Math.cos(rad)) || 1e-9), a.h / 2 / (Math.abs(Math.sin(rad)) || 1e-9)) : 0);
  const label = (s, i) => {
    let d = 0;
    let j = i;
    for (; j < s.length; j++) {
      if (s[j] === '{') d++;
      else if (s[j] === '}') d--;
      else if (!d && (BOND_RE.test(s.slice(j)) && !(j > i && s[j - 1] === '^') || '()*'.includes(s[j]))) break;
    }
    return [s.slice(i, j).trim(), j];
  };
  const setText = (n, text) => Object.assign(atoms[n], { text, ...sizeOf(text) });

  /** A chain from atom `from`; `dir` is the angle for bonds that don't give one. */
  function chain(s, from, dir, heading) {
    let cur = from;
    let i = 0;
    while (i < s.length) {
      if (++items > MAX_ITEMS) throw new Error('That molecule is too big.');
      if (s[i] === ' ') { i++; continue; }
      if (s[i] === '(') {
        const end = closing(s, i);
        let inner = s.slice(i + 1, end);
        let d = dir;
        const opt = inner.match(/^\s*\[[^\]]*\]/);
        if (opt) { d = angleOf(opt[0].trim(), heading, dir); inner = inner.slice(opt[0].length); }
        chain(inner, cur, d, heading);
        i = end + 1;
        continue;
      }
      if (s[i] === '*') { i = ring(s, i, cur, heading ?? null); continue; }
      const m = s.slice(i).match(BOND_RE);
      if (!m) throw new Error(`\`\\chemfig\` here doesn't support \`${s.slice(i, i + 8)}\`.`);
      i += m[0].length;
      const angle = angleOf(m[2], heading ?? 0, dir);
      const rad = (angle * Math.PI) / 180;
      const [text, j] = label(s, i);
      i = j;
      const a = atoms[cur];
      const size = sizeOf(text);
      const length = BOND + reach(a, rad) + reach(size, rad);
      const next = atom(a.x + Math.cos(rad) * length, a.y - Math.sin(rad) * length, text);
      bonds.push({ a: cur, b: next, type: m[1] });
      cur = next;
      heading = angle;
    }
  }

  /** `*n(…)` starting at atom `from`. Returns the index after it. */
  function ring(s, i, from, heading, mirror = null) {
    const m = s.slice(i).match(/^(\*\*?)\s*(\d+)\s*\(/);
    if (!m) throw new Error('Write rings like `*6(-=-=-=)`.');
    const n = Number(m[2]);
    if (n < 3 || n > 12) throw new Error('Rings need 3 to 12 sides.');
    const open = i + m[0].length - 1;
    const end = closing(s, open);
    const body = s.slice(open + 1, end);
    const step = 360 / n;
    // The bond leading in points at the ring's centre.
    const first = mirror ?? (heading == null ? 0 : heading - 90 + 180 / n);
    const ids = [from];
    let { x, y } = atoms[from];
    for (let k = 1; k < n; k++) {
      const rad = ((first + (k - 1) * step) * Math.PI) / 180;
      x += Math.cos(rad) * BOND;
      y -= Math.sin(rad) * BOND;
      const same = atoms.findIndex((a) => Math.hypot(a.x - x, a.y - y) < 4); // shared with a fused ring
      ids.push(same >= 0 ? same : atom(x, y));
    }
    const cx = ids.reduce((t, k) => t + atoms[k].x, 0) / n;
    const cy = ids.reduce((t, k) => t + atoms[k].y, 0) / n;
    if (m[1] === '**') circles.push({ x: cx, y: cy, r: (BOND / (2 * Math.tan(Math.PI / n))) * 0.68 });
    const outward = (k) => (Math.atan2(cy - atoms[k].y, atoms[k].x - cx) * 180) / Math.PI;

    let j = 0;
    let at = 0; // vertex we're on
    while (j < body.length) {
      if (++items > MAX_ITEMS) throw new Error('That molecule is too big.');
      if (body[j] === ' ') { j++; continue; }
      const here = ids[at % n];
      if (body[j] === '(') {
        const e = closing(body, j);
        let inner = body.slice(j + 1, e);
        let d = outward(here);
        const opt = inner.match(/^\s*\[[^\]]*\]/);
        if (opt) { d = angleOf(opt[0].trim(), d, d); inner = inner.slice(opt[0].length); }
        chain(inner, here, d, d);
        j = e + 1;
        continue;
      }
      if (body[j] === '*') { // fused: the new ring shares the outer ring's next side
        const size = Number(body.slice(j).match(/^\*\*?\s*(\d+)/)?.[1]);
        const nx = atoms[ids[(at + 1) % n]];
        const side = (Math.atan2(atoms[here].y - nx.y, nx.x - atoms[here].x) * 180) / Math.PI;
        // Its last side runs back along the shared one.
        j = ring(body, j, here, null, side + 180 + 360 / size);
        continue;
      }
      const b = body.slice(j).match(BOND_RE);
      if (!b) throw new Error(`\`\\chemfig\` here doesn't support \`${body.slice(j, j + 8)}\`.`);
      j += b[0].length;
      const next = ids[(at + 1) % n];
      if (!bonds.some((o) => (o.a === here && o.b === next) || (o.a === next && o.b === here))) bonds.push({ a: here, b: next, type: b[1], inward: { x: cx, y: cy } });
      const [text, k] = label(body, j);
      j = k;
      if (text) setText(next, text);
      at++;
    }
    return end + 1;
  }

  const [text, start] = label(code, 0);
  chain(code.slice(start), atom(0, 0, text), 0, null);
  return { atoms, bonds, circles };
}

/**
 * Draws chemfig code. `labelImage(text)` → { img, w, h } for an atom's label.
 * Returns a canvas.
 */
export async function drawChem(code, color, labelImage) {
  if (/[?@!]/.test(code)) throw new Error("`\\chemfig` here doesn't do ring closures (?), named points (@) or submolecules (!).");
  // Labels are typeset first, since bond lengths depend on their size.
  const labels = new Map();
  for (const t of new Set(code.match(/(?:[A-Za-z0-9]|\\[A-Za-z]+|[_^](?:\{[^}]*\}|.)|\{[^}]*\})+/g) ?? [])) {
    labels.set(t, await labelImage(t));
    if (labels.size > 60) throw new Error('That molecule has too many different labels.');
  }
  const sizeOf = (t) => (t && labels.has(t) ? { w: labels.get(t).w + 8, h: labels.get(t).h + 8 } : { w: 0, h: 0 });
  for (const t of code.match(/[^-=~<>|()*[\]\s]+/g) ?? []) if (!labels.has(t) && !/^[:\d.,]+$/.test(t)) labels.set(t, await labelImage(t));
  const { atoms, bonds, circles } = parse(code, sizeOf);

  const pad = 14;
  const minX = Math.min(...atoms.map((a) => a.x - a.w / 2)) - pad;
  const maxX = Math.max(...atoms.map((a) => a.x + a.w / 2)) + pad;
  const minY = Math.min(...atoms.map((a) => a.y - a.h / 2)) - pad;
  const maxY = Math.max(...atoms.map((a) => a.y + a.h / 2)) + pad;
  if (maxX - minX > 3000 || maxY - minY > 3000) throw new Error('That molecule is too big to draw.');
  const canvas = createCanvas(Math.ceil(maxX - minX), Math.ceil(maxY - minY));
  const ctx = canvas.getContext('2d');
  ctx.translate(-minX, -minY);
  ctx.strokeStyle = ctx.fillStyle = color;
  ctx.lineWidth = 4;
  ctx.lineCap = 'round';
  const line = (x1, y1, x2, y2) => { ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke(); };

  for (const bond of bonds) {
    const a = atoms[bond.a];
    const b = atoms[bond.b];
    const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    const ux = (b.x - a.x) / len;
    const uy = (b.y - a.y) / len;
    const cut = (t) => (t.w ? Math.min(t.w / 2 / (Math.abs(ux) || 1e-9), t.h / 2 / (Math.abs(uy) || 1e-9)) : 0);
    const x1 = a.x + ux * cut(a);
    const y1 = a.y + uy * cut(a);
    const x2 = b.x - ux * cut(b);
    const y2 = b.y - uy * cut(b);
    let nx = -uy;
    let ny = ux;
    const shifted = (o, shrink) => line(x1 + nx * o + ux * shrink, y1 + ny * o + uy * shrink, x2 + nx * o - ux * shrink, y2 + ny * o - uy * shrink);
    if (bond.type === '-') line(x1, y1, x2, y2);
    else if (bond.type === '=' && bond.inward) { // second line inside the ring
      if ((bond.inward.x - a.x) * nx + (bond.inward.y - a.y) * ny < 0) { nx = -nx; ny = -ny; }
      shifted(0, 0);
      shifted(13, 12);
    } else if (bond.type === '=') { shifted(6, 0); shifted(-6, 0); } else if (bond.type === '~') { shifted(0, 0); shifted(10, 0); shifted(-10, 0); } else {
      // Wedges: the narrow end is at the atom the bond starts from for `<`, at the other for `>`.
      const out = bond.type.startsWith('<');
      const [sx, sy, ex, ey] = out ? [x1, y1, x2, y2] : [x2, y2, x1, y1];
      if (bond.type.includes(':')) {
        for (let k = 1; k <= 7; k++) {
          const t = k / 7;
          const px = sx + (ex - sx) * t;
          const py = sy + (ey - sy) * t;
          line(px - nx * 9 * t, py - ny * 9 * t, px + nx * 9 * t, py + ny * 9 * t);
        }
      } else {
        ctx.beginPath();
        ctx.moveTo(sx, sy);
        ctx.lineTo(ex + nx * 9, ey + ny * 9);
        ctx.lineTo(ex - nx * 9, ey - ny * 9);
        ctx.closePath();
        if (bond.type.includes('|')) ctx.fill();
        else ctx.stroke();
      }
    }
  }
  for (const c of circles) { ctx.beginPath(); ctx.arc(c.x, c.y, c.r, 0, Math.PI * 2); ctx.stroke(); }
  for (const a of atoms) {
    const l = a.text && labels.get(a.text);
    if (l) ctx.drawImage(l.img, a.x - l.w / 2, a.y - l.h / 2, l.w, l.h);
  }
  return canvas;
}
