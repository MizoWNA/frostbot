// Animated GIFs for the picture commands: every frame is composed, painted by the caller and
// re-encoded. One frame is held at a time, so memory stays low on the small host.
import v8 from 'node:v8';
import vm from 'node:vm';
import { createCanvas, ImageData } from '@napi-rs/canvas';
import omggif from 'omggif';
import gifenc from 'gifenc';

const { GifReader } = omggif;
const { GIFEncoder, quantize, applyPalette } = gifenc;

const MAX_FRAMES = 120; // longer gifs drop frames (the timing is kept)
const MAX_BYTES = 9.5 * 1024 * 1024; // Discord's upload limit for bots is 10 MB
const MAX_SIDE = 320;

// Frames leave a lot of native memory behind that V8 doesn't notice; without collecting as we go
// the process grows by 100+ MB per gif and the host kills it.
v8.setFlagsFromString('--expose-gc');
const gc = vm.runInNewContext('gc');

/** A GifReader for an animated gif, or null for anything else (stills go the PNG way). */
export function animatedGif(buf) {
  if (buf.length < 6 || buf.toString('latin1', 0, 3) !== 'GIF') return null;
  try {
    const r = new GifReader(buf);
    return r.numFrames() > 1 && r.width * r.height <= 4_000_000 ? r : null;
  } catch {
    return null;
  }
}

async function encode(reader, side, layout) {
  const { width: sw, height: sh } = reader;
  const k = Math.min(1, side / Math.max(sw, sh));
  const w = Math.max(1, Math.round(sw * k));
  const h = Math.max(1, Math.round(sh * k));
  const { width, height, paint } = layout(w, h);

  const source = createCanvas(sw, sh);
  const sctx = source.getContext('2d');
  const out = createCanvas(width, height);
  const ctx = out.getContext('2d');
  const gif = GIFEncoder();

  const pixels = new Uint8Array(sw * sh * 4);
  const count = reader.numFrames();
  const step = Math.ceil(count / MAX_FRAMES);
  let delay = 0;
  let written = 0;
  for (let i = 0; i < count; i++) {
    const f = reader.frameInfo(i);
    const previous = f.disposal === 3 ? pixels.slice() : null;
    reader.decodeAndBlitFrameRGBA(i, pixels);
    delay += (f.delay || 10) * 10;
    if ((i + 1) % step === 0 || i === count - 1) {
      sctx.putImageData(new ImageData(new Uint8ClampedArray(pixels.buffer), sw, sh), 0, 0);
      ctx.clearRect(0, 0, width, height);
      paint(ctx, source);
      const { data } = ctx.getImageData(0, 0, width, height);
      let clear = false;
      for (let p = 3; p < data.length; p += 4) if (data[p] < 128) { clear = true; break; }
      const format = clear ? 'rgba4444' : 'rgb565';
      const palette = quantize(data, 256, { format, oneBitAlpha: clear });
      const index = applyPalette(data, palette, format);
      const transparentIndex = clear ? palette.findIndex((c) => c[3] === 0) : -1;
      gif.writeFrame(index, width, height, { palette, delay, transparent: transparentIndex >= 0, transparentIndex: Math.max(0, transparentIndex), dispose: clear ? 2 : 1 });
      delay = 0;
      if (++written % 3 === 0) gc();
      await new Promise((r) => setImmediate(r)); // let the bot answer other things in between
    }
    // What the next frame is drawn over.
    if (f.disposal === 2) {
      for (let y = f.y; y < f.y + f.height; y++) pixels.fill(0, (y * sw + f.x) * 4, (y * sw + f.x + f.width) * 4);
    } else if (previous) pixels.set(previous);
  }
  gif.finish();
  gc();
  return Buffer.from(gif.bytes());
}

/** `layout(w, h)` → { width, height, paint(ctx, picture) } for a picture drawn at w×h. */
export function renderGif(reader, layout) {
  const job = queue.then(() => render(reader, layout));
  queue = job.catch(() => {});
  return job;
}

let queue = Promise.resolve(); // one gif at a time: two at once would double the memory

async function render(reader, layout) {
  gc();
  // On a 256 MB host: if the bot is already using a lot, work smaller.
  const sides = process.memoryUsage().rss > 190e6 ? [220, 180] : [MAX_SIDE, 250, 200];
  for (const side of sides) {
    const data = await encode(reader, side, layout);
    if (data.length <= MAX_BYTES) return data;
  }
  throw new Error('That gif is too big to redo.');
}
