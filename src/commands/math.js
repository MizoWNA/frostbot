// Math: `calc`, `integrate`, `derive`, `identify`, `plot` and `tex`. Answers come back as typeset
// images (MathJax), with the plain number underneath to copy.
import { AttachmentBuilder } from 'discord.js';
import { reply } from '../util.js';
import { getMath, parseExpr, normalise, integrate, identify, typedDigits, fmt, fmtTex } from '../features/mathcore.js';
import { renderTex, THEME } from '../features/mathrender.js';
import { renderPlot } from '../features/plot.js';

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
  node.traverse((n, path) => {
    if (n.type === 'SymbolNode' && path !== 'fn' && !(n.name in math && typeof math[n.name] !== 'function')) vars.add(n.name);
  });
  return [...vars];
}

async function num(src) {
  const v = (await parseExpr(src)).evaluate();
  if (typeof v !== 'number') throw new Error(`\`${src}\` isn't a number.`);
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
  const input = rawArgs(ctx);
  if (!input || /^help$/i.test(input)) return reply(ctx.msg, 'frost', usage(ctx.prefix), '🧮 Math');
  const wait = (lastUse.get(ctx.msg.author.id) ?? 0) + COOLDOWN_MS - Date.now();
  if (wait > 0) return reply(ctx.msg, 'warn', `One sec, try again in ${Math.ceil(wait / 1000)}s.`);
  lastUse.set(ctx.msg.author.id, Date.now());
  ctx.msg.channel.sendTyping().catch(() => {});
  try {
    return await fn(ctx, input);
  } catch (e) {
    const msg = String(e?.message ?? e).replace(/\(char \d+\)/, '').slice(0, 300);
    return reply(ctx.msg, 'warn', `${msg}\n-# \`${ctx.prefix} ${ctx.cmdName ?? ''} help\` for examples`.replace(/ {2,}/g, ' '));
  }
};

/** A "looks like √π" line for a computed value, if there's a convincing closed form. */
function closedFormLine(v, digits = 13) {
  if (!Number.isFinite(v) || Number.isInteger(v) || Math.abs(v) > 1e6 || Math.abs(v) < 1e-6 || digits < 8) return null;
  const [best] = identify(v, digits);
  return best && best.cost < 4.5 ? { tex: `\\textstyle\\approx\\;${best.tex}`, color: THEME.muted, scale: 0.85 } : null;
}

// ---------------------------------------------------------------- calc

async function calc(ctx, input) {
  const lower = input.toLowerCase();
  if (/^(integrate|integral|int)\b/.test(lower)) return integ(ctx, input.replace(/^\S+\s*/, ''));
  if (/^(derive|derivative|diff|d\/d\w)\b/.test(lower)) return derive(ctx, input.replace(/^(derive|derivative|diff)\s*/i, ''));
  const node = await parseExpr(input);
  const v = node.evaluate();
  if (typeof v === 'function') throw new Error('That\'s a function, give it an argument.');
  const shown = typeof v === 'number' ? fmtTex(v) : `\\text{${String(v).replace(/[{}\\]/g, '')}}`;
  const lines = [`${node.toTex({ parenthesis: 'auto', implicit: 'hide' })} = ${shown}`];
  const cf = typeof v === 'number' ? closedFormLine(v) : null;
  if (cf) lines.push(cf);
  return send(ctx, await renderTex(lines), `\`${typeof v === 'number' ? fmt(v) : String(v)}\``);
}

// ---------------------------------------------------------------- integrate

async function integ(ctx, input) {
  const { math } = await getMath();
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
  let v = body.match(/\s*\bd([a-zA-Z]|theta)\s*$/)?.[1];
  if (v) body = body.slice(0, body.length - body.match(/\s*\bd([a-zA-Z]|theta)\s*$/)[0].length);
  const node = await parseExpr(body);
  const vars = freeVars(math, node);
  if (!v) {
    if (vars.length > 1) throw new Error(`Which variable? Add it at the end, e.g. \`… d${vars[0]} from 0 to 1\`.`);
    v = vars[0] ?? 'x';
  } else if (vars.some((n) => n !== v)) {
    throw new Error(`Unknown symbol${vars.length > 2 ? 's' : ''}: ${vars.filter((n) => n !== v).join(', ')}.`);
  }
  const [a, b] = [await num(lo), await num(hi)];
  const f = node.compile();
  const fn = (x) => f.evaluate({ [v]: x });
  const probe = fn(Number.isFinite(a) && Number.isFinite(b) ? (a + b) / 2 + 1e-3 : (Number.isFinite(a) ? a + 1.3 : Number.isFinite(b) ? b - 1.3 : 0.7));
  if (typeof probe !== 'number') throw new Error('The integrand has to give a real number.');
  const { value, error } = integrate(fn, a, b);
  if (!Number.isFinite(value)) throw new Error('That integral doesn\'t converge (or blew up numerically).');
  const rel = error / Math.max(1e-300, Math.abs(value));
  const digits = Math.max(2, Math.min(14, Math.floor(-Math.log10(rel || 1e-16))));
  const lines = [`\\int_{${await texOf(lo)}}^{${await texOf(hi)}} ${node.toTex({ parenthesis: 'auto', implicit: 'hide' })} \\,\\mathrm{d}${v === 'theta' ? '\\theta' : v} \\approx ${fmtTex(value, digits)}`];
  const cf = closedFormLine(value, digits);
  if (cf) lines.push(cf);
  if (digits < 8) lines.push({ tex: `\\text{(only about ${digits} digits are reliable)}`, color: THEME.muted, scale: 0.7 });
  return send(ctx, await renderTex(lines), `\`${fmt(value, digits)}\``);
}

// ---------------------------------------------------------------- derive

async function derive(ctx, input) {
  const { math, derivative, simplify } = await getMath();
  let body = input;
  let v = null;
  let m = body.match(/^d\/d([a-zA-Z]|theta)\s+/i);
  if (m) { v = m[1]; body = body.slice(m[0].length); }
  m = body.match(/\s+(?:wrt|with respect to|by|d)\s*([a-zA-Z]|theta)\s*$/i);
  if (m) { v = m[1]; body = body.slice(0, m.index); }
  const node = await parseExpr(body);
  if (!v) {
    const vars = freeVars(math, node);
    if (vars.length > 1) throw new Error(`Which variable? e.g. \`${ctx.prefix} derive ${body} wrt ${vars[0]}\`.`);
    v = vars[0] ?? 'x';
  }
  let d = derivative(node, v);
  try { d = simplify(d); } catch { /* keep the unsimplified one */ }
  const V = v === 'theta' ? '\\theta' : v;
  const lines = [`\\frac{\\mathrm d}{\\mathrm d${V}}\\left[${node.toTex({ parenthesis: 'auto', implicit: 'hide' })}\\right] = ${d.toTex({ parenthesis: 'auto', implicit: 'hide' })}`];
  return send(ctx, await renderTex(lines), `\`${d.toString()}\``);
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
      const node = await parseExpr(p.replace(/^(y|f\(x\))\s*=\s*/i, ''));
      const vars = freeVars(math, node).filter((n) => n !== 'x');
      if (vars.length) throw new Error(`Plot uses \`x\` as the variable; I don't know ${vars.map((n) => `\`${n}\``).join(', ')}. For a curve in t write \`(x(t), y(t))\`, for polar \`r = …\`.`);
      const f = node.compile();
      curves.push({ kind: 'fx', f: (x) => f.evaluate({ x }), tex: `y = ${node.toTex({ implicit: 'hide' })}` });
    }
  }
  return send(ctx, await renderPlot(curves, { x: xr, y: yr }));
}

// ---------------------------------------------------------------- tex

async function tex(ctx, input) {
  const src = input
    .replace(/^```(?:latex|tex)?\s*|\s*```$/g, '')
    .replace(/^\$\$([\s\S]*)\$\$$/, '$1').replace(/^\$([\s\S]*)\$$/, '$1')
    .replace(/^\\\[([\s\S]*)\\\]$/, '$1').replace(/^\\\(([\s\S]*)\\\)$/, '$1')
    .trim();
  if (src.length > 1500) throw new Error('Keep it under 1500 characters.');
  const lines = src.split(/\\\\\s*\n|\n{2,}/).map((l) => l.trim()).filter(Boolean).slice(0, 12);
  return send(ctx, await renderTex(lines.length > 1 && !/\\begin\{/.test(src) ? lines : [src]));
}

// ---------------------------------------------------------------- registry

const U = {
  calc: (p) => [
    `\`${p} calc gamma(0.5)^2\` · \`${p} calc 2^64\` · \`${p} calc sqrt(2) * e^(i*pi)\``,
    'Functions: sin cos tan asin… log (natural) log10 sqrt cbrt exp gamma factorial nCr… Constants: pi e tau phi',
    `Also \`${p} calc integrate …\` and \`${p} calc derive …\`. If the answer looks like a known constant it says so.`,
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
  tex: (p) => `\`${p} tex \\Gamma(\\tfrac12) = \\int_0^\\infty t^{-1/2} e^{-t}\\,dt\`\nPlain TeX, \`$…$\` or a \`\`\`latex block. Blank lines start a new row.`,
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
