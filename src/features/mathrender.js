// TeX → PNG for the math commands: MathJax typesets to SVG, @napi-rs/canvas rasterises it onto a
// dark Discord-coloured panel. MathJax is loaded on first use (it's big and most boots never need it).
import { createCanvas, loadImage } from '@napi-rs/canvas';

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
        LaTeX: '\mathrm{L\kern-.3em{\small A}\kern-.1em T\kern-.15em E\kern-.1em X}',
        TeX: '\mathrm{T\kern-.15em E\kern-.1em X}',
      },
    }),
    OutputJax: new SVG({ fontCache: 'none' }),
  });
  mj = { doc, adaptor };
  return mj;
}

/** TeX → standalone SVG string (white-ish ink), plus its size in px at `px` per ex. */
async function texToSvg(tex, { display = true, color = THEME.text, exPx = 9 } = {}) {
  const { doc, adaptor } = await mathjax();
  const node = doc.convert(tex, { display, em: exPx * 2, ex: exPx, containerWidth: 2000 });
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
  return { svg, w, h };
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
    const { svg, w, h } = await texToSvg(o.tex, { color: o.color ?? THEME.text, exPx: 9 * (o.scale ?? 1) * 2 });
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
