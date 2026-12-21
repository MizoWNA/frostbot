// TeX → PNG for the math commands: MathJax typesets to SVG, @napi-rs/canvas rasterises it onto a
// dark Discord-coloured panel. MathJax is loaded on first use (it's big and most boots never need it).
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { font } from './quotecard.js';
import { drawChem } from './chemfig.js';

export const THEME = {
  bg: '#2b2d31',
  panel: '#313338',
  grid: '#3f4147',
  axis: '#80848e',
  text: '#dbdee1',
  muted: '#949ba4',
  curves: ['#5865f2', '#57f287', '#fee75c', '#eb459e', '#ed4245', '#00a8fc'],
};

let mj = null;
async function mathjax() {
  if (mj) return mj;
  const [{ mathjax: MJ }, { TeX }, { SVG }, { liteAdaptor }, { RegisterHTMLHandler }, { AllPackages }] = await Promise.all([
    import('mathjax-full/js/mathjax.js'),
    import('mathjax-full/js/input/tex.js'),
    import('mathjax-full/js/output/svg.js'),
    import('mathjax-full/js/adaptors/liteAdaptor.js'),
    import('mathjax-full/js/handlers/html.js'),
    import('mathjax-full/js/input/tex/AllPackages.js'),
  ]);
  const adaptor = liteAdaptor();
  RegisterHTMLHandler(adaptor);
  // No \require, \href or HTML-ish packages: nothing that loads files or makes links.
  const packages = AllPackages.filter((p) => !['require', 'autoload', 'html', 'bussproofs'].includes(p));
  const doc = MJ.document('', {
    InputJax: new TeX({
      packages,
      formatError: (_jax, err) => { throw new Error(err.message); },
      // A few text-mode LaTeX commands people reach for that MathJax doesn't have.
      macros: {
        textcircled: ['\\enclose{circle}{\\kern2mu\\text{#1}\\kern2mu}', 1],
        raisebox: ['\\raise{#1}{\\text{#2}}', 2],
        // (String.raw: in a plain string '\\k' is just 'k', which is what squished the old logos)
        TeX: String.raw`\mathrm{T\kern-.1667em\lower.5ex{E}\kern-.125em X}`,
        LaTeX: String.raw`\mathrm{L\kern-.36em\raise.21em{\scriptstyle A}\kern-.15em T\kern-.1667em\lower.5ex{E}\kern-.125em X}`,
      },
    }),
    OutputJax: new SVG({ fontCache: 'none' }),
  });
  // \newcommand & co. land in global maps that outlive a render: empty them before each one, so
  // nobody's definitions (or a \renewcommand\frac) leak into the next person's formula.
  const handlers = (Array.isArray(doc.inputJax) ? doc.inputJax[0] : doc.inputJax).parseOptions.handlers;
  const userMaps = ['new-Command', 'new-Environment', 'new-Delimiter'].map((n) => handlers.retrieve(n)).filter(Boolean);
  const reset = () => { for (const m of userMaps) m.map?.clear?.(); };
  // MathML and AsciiMath input, made on first use.
  const other = {};
  const docFor = async (format) => {
    if (format === 'tex') return doc;
    if (other[format]) return other[format];
    const InputJax = format === 'mathml'
      ? new (await import('mathjax-full/js/input/mathml.js')).MathML()
      : new (await import('mathjax-full/js/input/asciimath.js')).AsciiMath({});
    other[format] = MJ.document('', { InputJax, OutputJax: new SVG({ fontCache: 'none' }) });
    return other[format];
  };
  mj = { doc, adaptor, reset, docFor };
  return mj;
}

// MathJax can't typeset Arabic, Japanese, Chinese or Korean (boxes, or letters pulled apart and in
// the wrong order). Each run of them becomes a marked box, which is then filled with the text as the
// canvas draws it.
const SCRIPT = String.raw`\u0600-\u06FF\u0750-\u077F\u3000-\u30FF\u3400-\u9FFF\uAC00-\uD7AF\uFF00-\uFFEF`;
const RUNS = new RegExp(`[${SCRIPT}](?:[${SCRIPT} ]*[${SCRIPT}])?`, 'g');
const PX = 100;
const UNITS = 884 / PX; // canvas pixels → MathJax units, at MathJax's own text size

const CHEM = /\\chemfig\s*(?:\[[^\]]*\])?\s*\{/g;

/** A box of w×h canvas pixels in the formula, `depth` units below the baseline, to be filled with `canvas`. */
function box(boxes, canvas, depth) {
  boxes.push(canvas);
  const id = boxes.length.toString(16).padStart(4, '0');
  const em = (units) => (units / 1000).toFixed(3);
  return `{\\color{#01${id}}{\\rule[${em(-depth)}em]{${em(canvas.width * UNITS)}em}{${em(canvas.height * UNITS)}em}}}`;
}

/** `\chemfig{…}` → drawn molecules, centred on the line. */
async function markMolecules(tex, boxes, color) {
  const labelImage = async (t) => {
    const l = await texImage(`\\mathrm{${t}}`, { color, exPx: 20 });
    return { img: l.img, w: l.w, h: l.h };
  };
  let out = '';
  let last = 0;
  for (const m of tex.matchAll(CHEM)) {
    if (m.index < last) continue;
    let d = 1;
    let j = m.index + m[0].length;
    for (; j < tex.length && d; j++) d += tex[j] === '{' ? 1 : tex[j] === '}' ? -1 : 0;
    if (d) throw new Error('Unbalanced { } in `\\chemfig`.');
    const canvas = await drawChem(tex.slice(m.index + m[0].length, j - 1), color, labelImage);
    out += tex.slice(last, m.index) + box(boxes, canvas, (canvas.height * UNITS) / 2 - 250);
    last = j;
  }
  return out + tex.slice(last);
}

function markRuns(tex, boxes, color) {
  return tex.replace(RUNS, (text) => {
    const measure = createCanvas(10, 10).getContext('2d');
    measure.font = font(500, PX);
    const c = createCanvas(Math.ceil(measure.measureText(text).width), PX * 1.3);
    const ctx = c.getContext('2d');
    ctx.font = font(500, PX);
    ctx.fillStyle = color;
    ctx.fillText(text, 0, PX * 0.9);
    return box(boxes, c, PX * 0.4 * UNITS);
  });
}

function fillBoxes(svg, boxes) {
  return svg.replace(/<rect fill="#01([0-9a-f]{4})"[^>]*><\/rect>/g, (all, id) => {
    const c = boxes[parseInt(id, 16) - 1];
    if (!c) return all;
    const [w, h] = [c.width * UNITS, c.height * UNITS];
    return `<image transform="scale(1,-1)" x="0" y="${-h}" width="${w}" height="${h}" href="data:image/png;base64,${c.toBuffer('image/png').toString('base64')}"/>`;
  });
}

/** TeX → standalone SVG string (white-ish ink), plus its size in px at `px` per ex. */
async function texToSvg(tex, { display = true, color = THEME.text, exPx = 9, format = 'tex' } = {}) {
  const { adaptor, reset, docFor } = await mathjax();
  const doc = await docFor(format);
  const boxes = [];
  // Molecules first: their labels are typeset by this same MathJax, which resets its macros.
  const source = format === 'tex' ? markRuns(await markMolecules(tex, boxes, color), boxes, color) : tex;
  reset();
  let node;
  try {
    node = doc.convert(source, { display, em: exPx * 2, ex: exPx, containerWidth: 2000 });
  } finally {
    reset();
  }
  let svg = adaptor.innerHTML(node);
  if (/data-mjx-error|merror/.test(svg)) {
    const msg = svg.match(/data-mjx-error="([^"]+)"/)?.[1] ?? 'TeX error';
    throw new Error(msg);
  }
  const ex = (v) => Number(v) * exPx;
  const w = ex(svg.match(/width="([\d.]+)ex"/)?.[1] ?? 10);
  const h = ex(svg.match(/height="([\d.]+)ex"/)?.[1] ?? 3);
  svg = svg
    .replace(/width="[\d.]+ex"/, `width="${w}px"`)
    .replace(/height="[\d.]+ex"/, `height="${h}px"`)
    .replace(/style="[^"]*"/, '')
    .replace(/currentColor/g, color);
  if (!/xmlns="http:\/\/www.w3.org\/2000\/svg"/.test(svg)) svg = svg.replace('<svg', '<svg xmlns="http://www.w3.org/2000/svg"');
  return { svg: fillBoxes(svg, boxes), w, h };
}

/**
 * Renders one or more TeX lines, stacked, on a rounded dark card.
 * @param {Array<string|{tex:string, color?:string, scale?:number}>} lines
 * @returns {Promise<Buffer>} PNG
 */
export async function renderTex(lines, { pad = 36, gap = 18, minWidth = 0 } = {}) {
  const items = [];
  for (const l of lines) {
    const o = typeof l === 'string' ? { tex: l } : l;
    const { svg, w, h } = await texToSvg(o.tex, { color: o.color ?? THEME.text, exPx: 9 * (o.scale ?? 1) * 2, format: o.format });
    items.push({ img: await loadImage(Buffer.from(svg)), w, h });
  }
  const maxW = Math.min(4000, Math.max(minWidth, ...items.map((i) => i.w)));
  const W = Math.ceil(maxW + pad * 2);
  const H = Math.ceil(items.reduce((s, i) => s + i.h, 0) + gap * (items.length - 1) + pad * 2);
  if (W * H > 24e6) throw new Error('That formula is too big to draw.');
  const canvas = createCanvas(W, H);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = THEME.bg;
  ctx.beginPath();
  ctx.roundRect(0, 0, W, H, 18);
  ctx.fill();
  let y = pad;
  for (const i of items) {
    const scale = i.w > maxW ? maxW / i.w : 1;
    ctx.drawImage(i.img, pad + (maxW - i.w * scale) / 2, y, i.w * scale, i.h * scale);
    y += i.h * scale + gap;
  }
  return canvas.encode('png');
}

/** One TeX snippet as a drawable image (for plot legends). `exPx` ≈ x-height in px. */
export async function texImage(tex, { color = THEME.text, exPx = 9, display = false } = {}) {
  const { svg, w, h } = await texToSvg(tex, { color, exPx, display });
  return { img: await loadImage(Buffer.from(svg)), w, h };
}
