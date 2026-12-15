// Math: `calc`, `integrate`, `derive`, `identify`, `plot` and `tex`. Answers come back as typeset
// images (MathJax), with the plain number underneath to copy.
import { AttachmentBuilder } from 'discord.js';
import { reply } from '../util.js';
import { startBudget, tick, clean, getMath, parseExpr, normalise, integrate, identify, typedDigits, fmt, fmtTex } from '../features/mathcore.js';
import { renderTex, THEME } from '../features/mathrender.js';
import { looksLikeTex, texToTask, texExpr } from '../features/latex.js';
import { renderPlot } from '../features/plot.js';
import { extractDefs, defsToTex, expandMacros, userMacros, saveMacros, dropMacros } from '../features/texmacros.js';

const COOLDOWN_MS = 3000;
const lastUse = new Map();

/** Everything after the command name, exactly as typed. */
const rawArgs = (ctx) => ctx.msg.content.trim().slice(ctx.prefix.length).trim().replace(/^\S+\s*/, '').trim();

/** Splits on commas/semicolons that aren't inside brackets. */
function splitTop(s, seps = ',;') {
  const out = [];
  let depth = 0;
  let cur = '';
  for (const ch of s) {
    if ('([{'.includes(ch)) depth++;
    else if (')]}'.includes(ch)) depth--;
    if (depth === 0 && seps.includes(ch)) { out.push(cur.trim()); cur = ''; } else cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

/** Free variables of an expression (not functions, not constants like pi). */
function freeVars(math, node) {
  const vars = new Set();
  const bound = new Set();
  node.traverse((n) => {
    if (n.type === 'FunctionNode' && /^(sum|prod|int)range$/.test(n.fn?.name) && n.args[1]?.name) bound.add(n.args[1].name);
  });
  node.traverse((n, path) => {
    if (n.type === 'SymbolNode' && path !== 'fn' && !(n.name in math && typeof math[n.name] !== 'function')) vars.add(n.name);
  });
  return [...vars].filter((v) => !bound.has(v));
}

async function num(src) {
  const v = clean((await parseExpr(src)).evaluate());
  if (typeof v !== 'number') throw new Error(`\`${src}\` isn't a real number.`);
  return v;
}

const texOf = async (src) => (await parseExpr(src)).toTex({ parenthesis: 'auto', implicit: 'hide' });

async function send(ctx, png, text) {
  return ctx.msg.reply({
    content: text || undefined,
    files: [new AttachmentBuilder(png, { name: 'math.png' })],
    allowedMentions: { repliedUser: false, parse: [] },
  });
}

/** Common wrapper: cooldown, typing, friendly errors. */
const wrap = (usage, fn) => async (ctx) => {
  let input = rawArgs(ctx);
  if (!input || /^help$/i.test(input)) return reply(ctx.msg, 'frost', usage(ctx.prefix), '🧮 Math');
  const wait = (lastUse.get(ctx.msg.author.id) ?? 0) + COOLDOWN_MS - Date.now();
  if (wait > 0) return reply(ctx.msg, 'warn', `One sec, try again in ${Math.ceil(wait / 1000)}s.`);
  lastUse.set(ctx.msg.author.id, Date.now());
  startBudget(6);
  ctx.msg.channel.sendTyping().catch(() => {});
  try {
    // Saved LaTeX macros (\pder…) work in calc & co. too: expanded before parsing.
    if (ctx.cmdName !== 'tex' && /\\[a-zA-Z]/.test(input)) input = expandMacros(input, await userMacros(ctx.msg.author.id));
    return await fn(ctx, input);
  } catch (e) {
    const msg = String(e?.message ?? e).replace(/\(char \d+\)/, '').slice(0, 300);
    return reply(ctx.msg, 'warn', `${msg}\n-# \`${ctx.prefix} ${ctx.cmdName ?? ''} help\` for examples`.replace(/ {2,}/g, ' '));
  }
};

/** `=` when the value is surely exact (short decimal, all digits good), otherwise `≈`. */
const eq = (v, digits) => (digits >= 12 && /^-?\d{1,7}(\.\d{1,5})?$/.test(fmt(v, digits)) ? '=' : '\\approx');

/** Real-valued wrapper around a compiled expression (for integrals, sums, limits). */
const realFn = (f, v) => (x) => {
  tick();
  const y = clean(f.evaluate({ [v]: x }));
  if (typeof y !== 'number') throw new Error(typeof y === 'object' ? 'This only works for real values, and the expression went complex.' : 'The expression has to give numbers.');
  return y;
};

const FLOAT_MAX = '1.8 \\times 10^{308}';

/** A "looks like √π" line for a computed value, if there's a convincing closed form. */
function closedFormLine(v, digits = 13) {
  if (!Number.isFinite(v) || Number.isInteger(v) || Math.abs(v) > 1e6 || Math.abs(v) < 1e-6 || digits < 8) return null;
  if (eq(v, digits) === '=') return null; // already exact, like 0.5 or 67
  const [best] = identify(v, digits);
  return best && best.cost < 4.5 ? { tex: `\\textstyle\\approx\\;${best.tex}`, color: THEME.muted, scale: 0.85 } : null;
}

// ---------------------------------------------------------------- calc

async function calc(ctx, input) {
  const lower = input.toLowerCase();
  if (/^(integrate|integral|int)\b/.test(lower)) return integ(ctx, input.replace(/^\S+\s*/, ''));
  if (/^(derive|derivative|diff|d\/d\w)\b/.test(lower)) return derive(ctx, input.replace(/^(derive|derivative|diff)\s*/i, ''));
  if (/^tree\s*\(\s*[3-9]/i.test(input)) throw new Error('TREE(3) is finite, but so big that no number I could write down even describes how many digits it has.');
  let m = input.match(/^lim(?:it)?\s+([a-zA-Z]\w*)\s*(?:->|→|to)\s*(\S+?)([+-]?)\s+(.+)$/i)
    ?? input.match(/^lim(?:it)?\s+(?<b>.+?)\s+as\s+(?<v>[a-zA-Z]\w*)\s*(?:->|→|to)\s*(?<a>\S+?)(?<sd>[+-]?)$/i);
  if (m) {
    const [v, at, sd, body] = m.groups ? [m.groups.v, m.groups.a, m.groups.sd, m.groups.b] : [m[1], m[2], m[3], m[4]];
    return limCore(ctx, { v, at, side: sd === '+' ? 1 : sd === '-' ? -1 : 0, body, tex: null });
  }
  if (looksLikeTex(input)) {
    const task = texToTask(input);
    if (task.kind === 'limit') return limCore(ctx, task);
    if (task.kind === 'integral') return integCore(ctx, task);
    if (task.kind === 'derivative') return deriveCore(ctx, task);
    if (task.kind === 'sum' || task.kind === 'prod') return sumCore(ctx, task);
    return evalCore(ctx, task.expr, task.tex);
  }
  return evalCore(ctx, input, null);
}

/** Evaluates `expr`; shows `tex` (the user's own LaTeX) or the parsed expression. */
async function evalCore(ctx, expr, tex) {
  // A single = is a question ("is ⌊π⌋ = ⌈e⌉?"), not an assignment.
  const node = await parseExpr(String(expr).replace(/(?<![<>=!:])=(?!=)/g, '=='));
  const { math } = await getMath();
  const vars = freeVars(math, node);
  if (vars.length) throw new Error(`I don't know ${vars.map((n) => `\`${n}\``).join(', ')}. (Use \`${ctx.prefix} plot\` for functions of x.)`);
  const v = clean(node.evaluate());
  if (typeof v === 'function') throw new Error('That\'s a function, give it an argument.');
  const left = tex ?? node.toTex({ parenthesis: 'auto', implicit: 'hide' });
  if (typeof v === 'boolean') {
    const lines = [left, { tex: v ? '\\checkmark\\ \\text{true}' : '\\times\\ \\text{false}', color: v ? THEME.curves[1] : THEME.curves[4] }];
    return send(ctx, await renderTex(lines), `\`${v}\``);
  }
  const lines = [];
  if (typeof v === 'number' && Number.isNaN(v)) {
    lines.push(`${left} \\text{ is undefined}`);
  } else if (typeof v === 'number' && !Number.isFinite(v) && !/Infinity/.test(node.toString())) {
    // Float overflow (or a pole): don't claim it equals ∞.
    lines.push(`${left} \\;\\text{is too ${v > 0 ? 'big' : 'negative'} for me}`);
    lines.push({ tex: `\\text{it's past } ${v > 0 ? '' : '-'}${FLOAT_MAX}\\text{, the limit of a float}`, color: THEME.muted, scale: 0.7 });
  } else {
    const shown = typeof v === 'number' || v?.isComplex ? fmtTex(v) : `\\text{${String(v).replace(/[{}\\]/g, '')}}`;
    lines.push(`${left} = ${shown}`);
    const cf = typeof v === 'number' ? closedFormLine(v) : null;
    if (cf) lines.push(cf);
  }
  const text = typeof v === 'number' && !Number.isFinite(v) && lines.length > 1 ? `overflow, ${v > 0 ? '>' : '<'} ${v > 0 ? '' : '-'}1.8e308` : typeof v === 'number' || v?.isComplex ? fmt(v) : String(v);
  return send(ctx, await renderTex(lines), `\`${text}\``);
}

// ---------------------------------------------------------------- limits

async function limCore(ctx, { v, at, side, body, tex }) {
  const node = await parseExpr(body);
  const { math } = await getMath();
  const extra = freeVars(math, node).filter((n) => n !== v);
  if (extra.length) throw new Error(`I don't know ${extra.map((n) => `\`${n}\``).join(', ')}.`);
  const F = realFn(node.compile(), v);
  const a = await num(at);
  const safeF = (x) => { try { const y = F(x); return Number.isFinite(y) ? y : NaN; } catch (e) { if (/stopped it/.test(e.message)) throw e; return NaN; } };
  /** One-sided limit by Richardson extrapolation on h = h0/2^k (x → ±∞: x = ±1/h). */
  const oneSide = (dir) => {
    const h0 = Number.isFinite(a) ? 0.125 * Math.max(1, Math.abs(a)) : 0.125;
    const xAt = (h) => (Number.isFinite(a) ? a + dir * h : Math.sign(a) / h);
    const raw = [];
    for (let k = 0; k <= 40; k++) raw.push(safeF(xAt(h0 / 2 ** k)));
    const tail = raw.slice(20).filter(Number.isFinite);
    // Blowing up: the values keep growing in size with one sign.
    if (tail.length >= 15 && Math.abs(tail.at(-1)) > 1e8 && tail.slice(1).every((y, k) => Math.abs(y) >= Math.abs(tail[k]) && Math.sign(y) === Math.sign(tail[k]))) {
      return { value: Math.sign(tail.at(-1)) * Infinity, digits: 14 };
    }
    // Error in powers of h (smooth), or of √h / ∛h (like √x at 0): try each, keep the steadiest.
    let best = null;
    for (const p of [1, 1 / 2, 1 / 3]) {
      const T = [];
      for (let k = 0; k <= 16; k++) {
        T.push([raw[k]]);
        for (let j = 1; j <= k; j++) T[k][j] = T[k][j - 1] + (T[k][j - 1] - T[k - 1][j - 1]) / (2 ** (p * j) - 1);
        for (let j = 1; j <= k; j++) {
          const d = Math.abs(T[k][j] - T[k - 1][j - 1]) * (p === 1 ? 1 : 1.5);
          if (Number.isFinite(d) && (!best || d < best.err)) best = { value: T[k][j], err: d };
        }
      }
    }
    // Late samples all ~0 (x ln x at 0⁺, sin x / x at ∞): the limit is 0, to about 8 digits.
    const late = raw.slice(30).filter(Number.isFinite);
    const early = Math.max(1e-300, ...raw.slice(0, 8).filter(Number.isFinite).map(Math.abs));
    if (late.length >= 8 && late.every((y) => Math.abs(y) < 1e-8 * Math.max(1, early))) return { value: 0, digits: 9 };
    if (!best || !Number.isFinite(best.value)) return null;
    // Rounding noise around 0 (√x at 0 lands on 1e-18): it's 0.
    const scale = Math.max(1, ...raw.slice(0, 17).filter(Number.isFinite).map(Math.abs));
    if (Math.abs(best.value) <= 1e-9 * scale && best.err <= 1e-6 * scale) return { value: 0, digits: 13 };
    const rel = best.err / Math.max(1e-300, Math.abs(best.value), 1e-8);
    if (rel > 1e-5) {
      const last = raw.slice(28, 36).filter(Number.isFinite);
      const spread = last.length ? Math.max(...last) - Math.min(...last) : Infinity;
      if (last.length >= 6 && spread <= 1e-9 * Math.max(1, Math.abs(last.at(-1)))) return { value: last.at(-1), digits: 8 };
      return null;
    }
    return { value: best.value, digits: Math.max(3, Math.min(13, Math.floor(-Math.log10(rel || 1e-15)))) };
  };
  const sides = !Number.isFinite(a) ? [oneSide(-1)] : side ? [oneSide(side)] : [oneSide(1), oneSide(-1)];
  const V = v === 'theta' ? '\\theta' : v;
  const left = tex ?? `\\lim_{${V} \\to ${await texOf(at)}${side ? `^${side > 0 ? '+' : '-'}` : ''}} ${node.toTex({ parenthesis: 'auto', implicit: 'hide' })}`;
  let res;
  if (sides.length === 2) {
    const [r, l] = sides;
    if (r && l) {
      const close = r.value === l.value || Math.abs(r.value - l.value) <= 10 ** -Math.min(r.digits, l.digits) * Math.max(1, Math.abs(r.value));
      if (!close) {
        const lines = [`${left} \\text{ doesn't exist}`, { tex: `\\text{from the right } ${fmtTex(r.value, r.digits)}\\text{, from the left } ${fmtTex(l.value, l.digits)}`, color: THEME.muted, scale: 0.75 }];
        return send(ctx, await renderTex(lines));
      }
      res = r.digits >= l.digits ? r : l;
    } else res = r ?? l; // only one side exists (√x at 0 from the left is complex)
  } else res = sides[0];
  if (!res) throw new Error('I couldn\'t pin that limit down: it oscillates, or converges too slowly for me.');
  const lines = [`${left} ${Number.isFinite(res.value) ? eq(res.value, res.digits) : '='} ${fmtTex(res.value, res.digits)}`];
  const cf = closedFormLine(res.value, res.digits);
  if (cf) lines.push(cf);
  if (sides.length === 2 && !(sides[0] && sides[1])) lines.push({ tex: `\\text{(only from the ${sides[0] ? 'right' : 'left'}; the other side isn't real)}`, color: THEME.muted, scale: 0.7 });
  if (res.digits < 8) lines.push({ tex: `\\text{(only about ${res.digits} digits are reliable)}`, color: THEME.muted, scale: 0.7 });
  return send(ctx, await renderTex(lines), `\`${fmt(res.value, res.digits)}\``);
}

// ---------------------------------------------------------------- integrate

async function integ(ctx, input) {
  if (/^\$?\\int/.test(input.trim())) return integCore(ctx, texToTask(input));
  let body = input;
  let lo;
  let hi;
  const fromTo = body.match(/\s+(?:from|between)\s+(.+?)\s+(?:to|and)\s+(.+)$/i);
  if (fromTo) {
    [lo, hi] = [fromTo[1], fromTo[2]];
    body = body.slice(0, fromTo.index);
  } else {
    const parts = splitTop(body);
    if (parts.length === 3) [body, lo, hi] = parts;
  }
  if (lo == null) throw new Error('I need limits, e.g. `integrate t^-0.5 * e^-t dt from 0 to inf`. (Numeric integrals only.)');
  const dv = body.match(/\s*\\?,?\s*\bd([a-zA-Z]|theta)\s*$/);
  if (dv) body = body.slice(0, dv.index);
  const tex = (x) => (looksLikeTex(x) ? texExpr(x) : x);
  return integCore(ctx, { body: tex(body), lo: tex(lo), hi: tex(hi), v: dv?.[1] ?? null, tex: null });
}

async function integCore(ctx, { body, lo, hi, v, tex }) {
  const { math } = await getMath();
  const node = await parseExpr(body);
  const vars = freeVars(math, node);
  if (!v) {
    if (vars.length > 1) throw new Error(`Which variable? Add it at the end, e.g. \`… d${vars[0]} from 0 to 1\`.`);
    v = vars[0] ?? 'x';
  } else if (vars.some((n) => n !== v)) {
    throw new Error(`Unknown symbol${vars.length > 2 ? 's' : ''}: ${vars.filter((n) => n !== v).join(', ')}.`);
  }
  const [a, b] = [await num(lo), await num(hi)];
  const fn = realFn(node.compile(), v);
  const nested = /intrange/.test(body);
  const { value, error } = integrate(fn, a, b, nested ? { tol: 1e-10 } : {});
  if (!Number.isFinite(value)) throw new Error('That integral doesn\'t converge (or blew up numerically).');
  // A divergent integral keeps growing as samples get closer to the ends: compare with a coarser cut-off.
  const coarse = nested ? value : integrate(fn, a, b, { T: 4.5 }).value;
  const drift = Math.abs(value - coarse) / Math.max(1e-300, Math.abs(value), 1e-12);
  if (drift > 1e-4) throw new Error('That integral diverges (it doesn\'t settle to a value).');
  const rel = Math.max(error / Math.max(1e-300, Math.abs(value)), drift);
  const digits = Math.max(2, Math.min(14, Math.floor(-Math.log10(rel || 1e-16))));
  const left = tex ?? `\\int_{${await texOf(lo)}}^{${await texOf(hi)}} ${node.toTex({ parenthesis: 'auto', implicit: 'hide' })} \\,\\mathrm{d}${v === 'theta' ? '\\theta' : v}`;
  const lines = [`${left} ${eq(value, digits)} ${fmtTex(value, digits)}`];
  const cf = closedFormLine(value, digits);
  if (cf) lines.push(cf);
  if (digits < 8) lines.push({ tex: `\\text{(only about ${digits} digits are reliable)}`, color: THEME.muted, scale: 0.7 });
  return send(ctx, await renderTex(lines), `\`${fmt(value, digits)}\``);
}

// ---------------------------------------------------------------- sums & products (from LaTeX)

async function sumCore(ctx, { kind, v, lo, hi, body, tex }) {
  const node = await parseExpr(body);
  const { math } = await getMath();
  const f = node.compile();
  const a = await num(lo);
  const b = await num(hi);
  if (b === Infinity && !/Infinity/.test(hi)) throw new Error(`The upper limit is past ${'1.8×10^308'}, the largest float, so it's ∞ for me.`);
  if (!Number.isInteger(a) || !(Number.isInteger(b) || b === Infinity)) throw new Error('Sum limits have to be whole numbers (or ∞).');
  const term = b === Infinity ? realFn(f, v) : (n) => { tick(); return f.evaluate({ [v]: n }); };
  let value;
  let digits = 14;
  if (b !== Infinity) {
    if (b - a > 3e6) throw new Error(`That's ${fmt(b - a + 1)} terms, more than the 3 million I'll do.`);
    value = kind === 'sum' ? 0 : 1;
    for (let n = a; n <= b; n++) {
      const t = term(n);
      if (typeof t === 'number' && typeof value === 'number') value = kind === 'sum' ? value + t : value * t;
      else value = kind === 'sum' ? math.add(value, t) : math.multiply(value, t);
    }
    value = clean(value);
  } else {
    if (kind === 'prod') throw new Error('Infinite products aren\'t supported, only finite ones.');
    // Add terms directly, then estimate the tail with ∫_{N+½}^∞ (very accurate for smooth terms);
    // compare two cut-offs to see how many digits hold.
    const partial = (N) => { let s2 = 0; for (let n = a; n <= N; n++) s2 += term(n); return s2; };
    const tail = (N) => integrate(term, N + 0.5, Infinity).value;
    const est = (N) => partial(N) + tail(N);
    const first = Array.from({ length: 40 }, (_, k) => term(a + k));
    if (first.some((t) => typeof t !== 'number' || Number.isNaN(t))) throw new Error('The terms have to be real numbers.');
    const flips = first.slice(1).filter((t, k) => Math.sign(t) !== Math.sign(first[k]) && t !== 0).length;
    let v1;
    let v2;
    if (flips >= 30) {
      // Alternating: average consecutive partial sums over and over (an Euler-style transform).
      const accel = (N) => {
        let row = [];
        let s2 = partial(N);
        for (let k = 0; k <= 24; k++) { row.push(s2); s2 += term(N + 1 + k); }
        for (let lvl = 0; lvl < 20; lvl++) row = row.slice(1).map((x, k) => (x + row[k]) / 2);
        return row[row.length - 1];
      };
      v1 = accel(a + 500);
      v2 = accel(a + 1000);
    } else if (first.every((t) => t >= 0) || first.every((t) => t <= 0)) {
      v1 = est(a + 2000);
      v2 = est(a + 4000);
    } else {
      throw new Error('I can only do infinite sums whose terms keep one sign or alternate.');
    }
    value = v2;
    const diff = Math.abs(v1 - v2) / Math.max(1e-300, Math.abs(v2));
    digits = Math.max(2, Math.min(13, Math.floor(-Math.log10(diff || 1e-15))));
    if (!Number.isFinite(value)) throw new Error('That sum doesn\'t converge.');
  }
  const lines = [`${tex} ${b === Infinity ? eq(value, digits) : '='} ${fmtTex(value, digits)}`];
  const cf = closedFormLine(value, digits);
  if (cf) lines.push(cf);
  if (digits < 8) lines.push({ tex: `\\text{(only about ${digits} digits are reliable)}`, color: THEME.muted, scale: 0.7 });
  return send(ctx, await renderTex(lines), `\`${fmt(value, digits)}\``);
}

// ---------------------------------------------------------------- derive

async function derive(ctx, input) {
  if (/^\$?\\[dt]?frac\s*\{\s*(\\mathrm\{d\}|d)/.test(input.trim())) return deriveCore(ctx, texToTask(input));
  let body = input;
  let v = null;
  let m = body.match(/^d\/d([a-zA-Z]|theta)\s+/i);
  if (m) { v = m[1]; body = body.slice(m[0].length); }
  m = body.match(/\s+(?:wrt|with respect to|by|d)\s*([a-zA-Z]|theta)\s*$/i);
  if (m) { v = m[1]; body = body.slice(0, m.index); }
  return deriveCore(ctx, { body: looksLikeTex(body) ? texExpr(body) : body, v, tex: null });
}

async function deriveCore(ctx, { body, v, tex }) {
  const { math, derivative, simplify } = await getMath();
  const node = await parseExpr(body);
  if (!v) {
    const vars = freeVars(math, node);
    if (vars.length > 1) throw new Error(`Which variable? e.g. \`${ctx.prefix} derive ${body} wrt ${vars[0]}\`.`);
    v = vars[0] ?? 'x';
  }
  let d = derivative(node, v);
  try { d = simplify(d); } catch { /* keep the unsimplified one */ }
  const V = v === 'theta' ? '\\theta' : v;
  const left = tex ?? `\\frac{\\mathrm d}{\\mathrm d${V}}\\left[${node.toTex({ parenthesis: 'auto', implicit: 'hide' })}\\right]`;
  return send(ctx, await renderTex([`${left} = ${d.toTex({ parenthesis: 'auto', implicit: 'hide' })}`]), `\`${d.toString()}\``);
}

// ---------------------------------------------------------------- identify

async function ident(ctx, input) {
  let v;
  let digits;
  let shown = normalise(input);
  if (/^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i.test(shown)) {
    v = Number(shown);
    digits = typedDigits(shown);
    if (digits < 6) throw new Error('Give me at least 6 significant digits, or every number looks like something.');
  } else {
    v = await num(input);
    digits = 13;
    shown = fmt(v);
  }
  const found = identify(v, digits);
  if (!found.length) {
    return send(ctx, await renderTex([`${fmtTex(Number(shown))}`, { tex: '\\text{no simple closed form found}', color: THEME.muted, scale: 0.8 }]));
  }
  const lines = [`${fmtTex(Number(shown), digits)} \\approx ${found[0].tex}`];
  for (const alt of found.slice(1)) lines.push({ tex: `\\text{or }\\; ${alt.tex}`, color: THEME.muted, scale: 0.8 });
  return send(ctx, await renderTex(lines));
}

// ---------------------------------------------------------------- plot

async function plot(ctx, input) {
  const { math } = await getMath();
  let rest = input;
  const ranges = {};
  const take = (re, key) => {
    rest = rest.replace(re, (_, k, a, b) => { ranges[key ?? k.toLowerCase()] = [a, b]; return ' '; });
  };
  take(/(?:^|\s)(x|y|t|theta|θ)\s*(?:=|in|∈)\s*\[?\s*(-?[\w.*/^()]+?)\s*(?:\.\.|…|to|,)\s*(-?[\w.*/^()]+?)\s*\]?(?=\s|$)/gi);
  take(/\s+(?:from|between)\s+(-?\S+)\s+(?:to|and)\s+(-?\S+)/gi, 'x');
  if (ranges['θ']) ranges.theta = ranges['θ'];
  const range = async (k) => (ranges[k] ? [await num(ranges[k][0]), await num(ranges[k][1])] : null);
  const xr = await range('x');
  const yr = await range('y');
  const tr = (await range('t')) ?? (await range('theta'));
  for (const r of [xr, yr, tr]) if (r && !(r[0] < r[1] && Number.isFinite(r[0]) && Number.isFinite(r[1]))) throw new Error('Ranges go low to high, e.g. `x=-5..5`.');

  const pieces = splitTop(rest.trim(), ';').flatMap((p) => (/^\(.*\)$/.test(p.trim()) ? [p] : splitTop(p, ',')));
  if (!pieces.length) throw new Error('What should I plot?');
  if (pieces.length > 6) throw new Error('Six curves at most.');
  const curves = [];
  for (let p of pieces) {
    p = p.trim();
    const polar = p.match(/^r\s*=\s*(.+)$/i);
    const param = p.match(/^\((.+)\)$/);
    if (polar) {
      const node = await parseExpr(polar[1]);
      const f = node.compile();
      curves.push({ kind: 'polar', r: (t) => f.evaluate({ theta: t, t }), tRange: tr ?? [0, 2 * Math.PI], tex: `r = ${node.toTex({ implicit: 'hide' })}` });
    } else if (param && splitTop(param[1]).length === 2) {
      const [a, b] = splitTop(param[1]);
      const [na, nb] = [await parseExpr(a), await parseExpr(b)];
      const [fa, fb] = [na.compile(), nb.compile()];
      curves.push({ kind: 'param', fx: (t) => fa.evaluate({ t }), fy: (t) => fb.evaluate({ t }), tRange: tr ?? [0, 2 * Math.PI], tex: `\\left(${na.toTex({ implicit: 'hide' })},\\ ${nb.toTex({ implicit: 'hide' })}\\right)` });
    } else {
      const fx = p.replace(/^(y|f\(x\))\s*=\s*/i, '');
      const node = await parseExpr(looksLikeTex(fx) ? texExpr(fx) : fx);
      const vars = freeVars(math, node).filter((n) => n !== 'x');
      if (vars.length) throw new Error(`Plot uses \`x\` as the variable; I don't know ${vars.map((n) => `\`${n}\``).join(', ')}. For a curve in t write \`(x(t), y(t))\`, for polar \`r = …\`.`);
      const f = node.compile();
      curves.push({ kind: 'fx', f: (x) => f.evaluate({ x }), tex: `y = ${node.toTex({ implicit: 'hide' })}` });
    }
  }
  return send(ctx, await renderPlot(curves, { x: xr, y: yr }));
}

// ---------------------------------------------------------------- tex

const TEXT_CMDS = { textcircled: 1, raisebox: 2, LaTeX: 0, TeX: 0 };

/**
 * Text-mode LaTeX → MathJax: \textcircled, \raisebox, \LaTeX only exist as math macros here, so
 * each one is put in $…$ itself, with its text arguments processed the same way (inside out).
 */
function textMode(s) {
  let out = '';
  let i = 0;
  while (i < s.length) {
    const m = s.slice(i).match(/^\\([a-zA-Z]+)/);
    if (!m || !(m[1] in TEXT_CMDS)) { out += s[i]; i++; continue; }
    i += m[0].length;
    const args = [];
    for (let k = 0; k < TEXT_CMDS[m[1]]; k++) {
      while (s[i] === ' ') i++;
      if (s[i] !== '{') throw new Error(`\\${m[1]} needs ${TEXT_CMDS[m[1]]} {argument}${TEXT_CMDS[m[1]] > 1 ? 's' : ''}.`);
      let d = 0;
      let j = i;
      for (; j < s.length; j++) {
        if (s[j] === '{') d++;
        else if (s[j] === '}' && --d === 0) break;
      }
      if (d) throw new Error('Unbalanced { } in the LaTeX.');
      const inner = s.slice(i + 1, j);
      // \raisebox's first argument is a length, not text
      args.push(m[1] === 'raisebox' && k === 0 ? inner : textMode(inner));
      i = j + 1;
    }
    out += `$\\${m[1]}${args.map((a) => `{${a}}`).join('')}$`;
  }
  return out;
}

// Commands that only make sense in text: their presence (or plain prose, or emoji) means text mode.
const TEXT_ONLY = /\\(Huge|huge|LARGE|Large|large|normalsize|small|footnotesize|scriptsize|tiny|textbf|textit|textsc|textsf|texttt|textmd|textup|emph|par|newline)(?![a-zA-Z])/;
const EMOJI = /(\p{Extended_Pictographic}(\uFE0F|\u200D\p{Extended_Pictographic})*)/gu;

async function macroCmd(ctx, sub, rest) {
  const me = ctx.msg.author.id;
  const p = ctx.prefix;
  if (/^macros?$/i.test(sub) && !rest) {
    const defs = await userMacros(me);
    if (!defs.length) return reply(ctx.msg, 'frost', `No saved macros yet. Save one with\n\`${p} tex def \\pder[2]{\\frac{\\partial #1}{\\partial #2}}\``, '🧮 Your macros');
    const list = defs.map((d) => `\`\\${d.name}${d.n ? `[${d.n}]` : ''}${d.opt != null ? `[${d.opt}]` : ''}{${d.body}}\``).join('\n');
    return reply(ctx.msg, 'frost', `${list.slice(0, 3800)}\n-# Used in \`${p} tex\` and \`${p} calc\` · \`${p} tex undef \\name\` removes one`, `🧮 Your macros (${defs.length})`);
  }
  if (/^undef$/i.test(sub)) {
    const names = /^(all|\*)$/i.test(rest) ? ['*'] : rest.split(/[\s,]+/).map((n) => n.replace(/^\\/, '')).filter((n) => /^[a-zA-Z]+$/.test(n));
    if (!names.length) throw new Error(`Which one? \`${p} tex undef \\pder\` (or \`undef all\`).`);
    const n = await dropMacros(me, names);
    return reply(ctx.msg, n ? 'ok' : 'warn', n ? `Removed ${n} macro${n === 1 ? '' : 's'}.` : 'You have no macro by that name.');
  }
  // def: `\pder[2]{…}` or a full \newcommand / \def / \DeclareMathOperator
  const src = /^\\(newcommand|renewcommand|providecommand|def|DeclareMathOperator)(?![a-zA-Z])/.test(rest) ? rest : `\\newcommand${rest}`;
  const { defs, rest: left } = extractDefs(src);
  if (!defs.length || left.trim()) throw new Error(`Write it like \`${p} tex def \\pder[2]{\\frac{\\partial #1}{\\partial #2}}\`.`);
  // Make sure it typesets before keeping it.
  const sample = defs.map((d) => `\\${d.name}${'{x}'.repeat(d.n - (d.opt != null ? 1 : 0))}`).join(',\\ ');
  const png = await renderTex([`${defsToTex(defs)}${sample}`]);
  await saveMacros(me, defs);
  return send(ctx, png, `Saved ${defs.map((d) => `\`\\${d.name}\``).join(', ')}. ${defs.length === 1 ? 'It works' : 'They work'} in \`${p} tex\` and \`${p} calc\`.`);
}

async function tex(ctx, input) {
  const sub = input.match(/^(def|define|undef|macros?)\b\s*/i);
  if (sub) return macroCmd(ctx, sub[1].toLowerCase().replace('define', 'def'), input.slice(sub[0].length).trim());
  const src = input
    .replace(/^```(?:latex|tex)?\s*|\s*```$/g, '')
    .replace(/^\$\$([\s\S]*)\$\$$/, '$1').replace(/^\$([\s\S]*)\$$/, '$1')
    .replace(/^\\\[([\s\S]*)\\\]$/, '$1').replace(/^\\\(([\s\S]*)\\\)$/, '$1')
    .trim();
  if (src.length > 1500) throw new Error('Keep it under 1500 characters.');
  // MathML (<math>…</math>) and AsciiMath (sum_(i=1)^n …) go to their own input readers.
  if (/^<math[\s>]/i.test(src)) return send(ctx, await renderTex([{ tex: src, format: 'mathml' }]));
  const ascii = src.match(/^(?:am|ascii|asciimath)\s+([\s\S]+)$/i);
  if (ascii || (!/\\/.test(src) && /[_^]\(/.test(src))) return send(ctx, await renderTex([{ tex: ascii ? ascii[1] : src, format: 'asciimath' }]));

  // Definitions (saved + typed here) go in front of every line; they're forgotten after each render.
  const inline = extractDefs(src);
  const defs = defsToTex([...(await userMacros(ctx.msg.author.id)), ...inline.defs]);
  const body = inline.rest.replace(/^\s*(\\\\\s*)+/, '').trim();
  if (!body) throw new Error('Defined, but there\'s nothing to draw. (`tex def …` saves macros for later.)');

  // Text mode, like a LaTeX document: `$` inside the input, text-only commands, emoji or plain words.
  let text = body.replace(/\\begin\{math\}|\\\(/g, '$').replace(/\\end\{math\}|\\\)/g, '$');
  let dollars = (text.match(/(?<!\\)\$/g) ?? []).length;
  if (dollars % 2 && text.startsWith('$')) { text = text.slice(1); dollars--; } // a stray opening $
  const prose = !/[\\^_{}=+*/<>|]/.test(text) && /[a-zA-Z]{3,}\s+\S/.test(text);
  if (dollars || TEXT_ONLY.test(text) || prose || EMOJI.test(text)) {
    EMOJI.lastIndex = 0;
    const rows = text.split(/\\\\|\n{2,}/).map((l) => l.trim()).filter(Boolean).slice(0, 12);
    // Emoji are wider than MathJax thinks: give each some room so the next word doesn't overlap it.
    const lines = rows.map((r) => `${defs}\\text{${textMode(r.replace(/\n/g, ' ')).replace(EMOJI, '$1$\\mkern12mu$')}}`);
    return send(ctx, await renderTex(lines));
  }
  const lines = body.split(/\\\\\s*\n|\n{2,}/).map((l) => l.trim()).filter(Boolean).slice(0, 12);
  return send(ctx, await renderTex((lines.length > 1 && !/\\begin\{/.test(body) ? lines : [body]).map((l) => defs + l)));
}

// ---------------------------------------------------------------- registry

const U = {
  calc: (p) => [
    `\`${p} calc gamma(0.5)^2\` · \`${p} calc 2^64\` · \`${p} calc sqrt(2) * e^(i*pi)\``,
    'Functions: sin cos tan asin… log (natural) log10 sqrt cbrt exp gamma factorial nCr… Constants: pi e tau phi',
    `LaTeX works: \`${p} calc \\lim_{x\\to 0} \\frac{\\sin x}{x}\` · \`${p} calc \\int_0^1 \\int_0^x xy\\,dy\\,dx\` · \`${p} calc \\zeta(\\tfrac12 + 14.1347i)\` · \`${p} calc \\lfloor\\pi\\rfloor = \\lceil e\\rceil\``,
    `Complex numbers (i), comparisons (= < ≤), limits, sums/products and double integrals. Stops after ${6} seconds. Also \`${p} calc integrate …\` and \`${p} calc derive …\`.`,
  ].join('\n'),
  integrate: (p) => [
    `\`${p} integrate t^-0.5 * e^-t dt from 0 to inf\` → √π`,
    `\`${p} integrate e^(-x^2) from -inf to inf\` · \`${p} integrate sin(x)/x, 0, pi\``,
    'Numeric (tanh-sinh, ~14 digits), handles infinite limits and endpoint singularities.',
  ].join('\n'),
  derive: (p) => `\`${p} derive x^2 sin(x)\` · \`${p} derive d/dt e^(-t^2)\` · \`${p} derive x^y wrt y\``,
  identify: (p) => [
    `\`${p} identify 1.7724538\` → √π · \`${p} identify 2.4142135624\` → 1 + √2`,
    'Guesses a closed form for a decimal (π, e, √n, φ, ln 2, γ, ζ(3), Catalan…). Give at least 6 digits.',
  ].join('\n'),
  plot: (p) => [
    `\`${p} plot sin(x), cos(x)/2 x=-2pi..2pi\``,
    `\`${p} plot tan(x) x=-5..5 y=-5..5\` · \`${p} plot r = 1 + cos(theta)\` · \`${p} plot (cos(3t), sin(2t))\``,
    'Up to 6 curves, separated by commas. Default window x=-10..10, y fits the curves.',
  ].join('\n'),
  tex: (p) => [
    `\`${p} tex \\Gamma(\\tfrac12) = \\int_0^\\infty t^{-1/2} e^{-t}\\,dt\` · \`${p} tex banana for scale \\Huge meow\``,
    'Math by default; text when there\'s `$…$`, \\textbf/\\Huge-style commands or just words. Blank lines start a new row. MathML (`<math>…`) and AsciiMath (`am sum_(i=1)^n i`) work too.',
    `Macros: \`${p} tex def \\pder[2]{\\frac{\\partial #1}{\\partial #2}}\` saves one for you (works in calc too) · \`${p} tex macros\` · \`${p} tex undef \\pder\``,
  ].join('\n'),
};

const cmd = (name, aliases, desc, usage, fn) => ({
  name, aliases, perm: null, fromMirror: true, desc, usage,
  run: (ctx) => wrap(U[name], fn)({ ...ctx, cmdName: name }),
});

export default [
  cmd('calc', ['math', 'eval', 'calculate'], 'Calculator with typeset answers (and closed-form guesses)', 'calc <expression>', calc),
  cmd('integrate', ['int', 'integral'], 'Numeric definite integrals, infinite limits included', 'integrate <f> [dx] from <a> to <b>', integ),
  cmd('derive', ['diff', 'derivative', 'ddx'], 'Symbolic derivatives', 'derive <f> [wrt <var>]', derive),
  cmd('identify', ['closedform', 'ries', 'whatis'], 'Guess what a decimal is (1.7724538 → √π)', 'identify <number>', ident),
  cmd('plot', ['graph'], 'Plot functions, parametric and polar curves', 'plot <f>, <g>… [x=a..b] [y=c..d]', plot),
  cmd('tex', ['latex'], 'Render LaTeX', 'tex <latex>', tex),
];
