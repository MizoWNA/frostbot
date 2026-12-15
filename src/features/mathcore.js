// Math engine for `calc`, `integrate`, `derive`, `identify` and `plot`: a locked-down mathjs
// (number-only build, loaded on first use), tanh-sinh numeric integration, and a small
// closed-form finder ("1.7724538509 ≈ √π").

let M = null;
/** Work and time limits, reset per command (`startBudget`). Loops call `tick()`. */
export const budget = { used: 0, max: 3_000_000, ops: 0, deadline: Infinity, seconds: 6 };
export function startBudget(seconds = 6) {
  Object.assign(budget, { used: 0, ops: 0, seconds, deadline: Date.now() + seconds * 1000 });
}
export function tick() {
  if ((++budget.ops & 127) === 0 && Date.now() > budget.deadline) {
    throw new Error(`That took more than ${budget.seconds} seconds, so I stopped it.`);
  }
}

const isC = (x) => x != null && typeof x === 'object' && typeof x.re === 'number' && typeof x.im === 'number';

/** Complex results with a rounding-noise part (e^{iπ} = -1 + 1.2e-16i) → the clean value. */
export function clean(x) {
  if (!isC(x)) return x;
  const s = Math.max(Math.abs(x.re), Math.abs(x.im));
  const re = Math.abs(x.re) < 1e-14 * s ? 0 : x.re;
  const im = Math.abs(x.im) < 1e-14 * s ? 0 : x.im;
  return im === 0 ? re : { re, im, isComplex: true };
}

// ζ(s) by Euler–Maclaurin (mathjs's own gives NaN off the real line and hangs for large Im s).
const B2K = [1 / 6, -1 / 30, 1 / 42, -1 / 30, 5 / 66, -691 / 2730, 7 / 6, -3617 / 510, 43867 / 798, -174611 / 330,
  854513 / 138, -236364091 / 2730, 8553103 / 6, -23749461029 / 870, 8615841276005 / 14322];
const cmul = (a, b) => [a[0] * b[0] - a[1] * b[1], a[0] * b[1] + a[1] * b[0]];
const cdiv = (a, b) => { const d = b[0] * b[0] + b[1] * b[1]; return [(a[0] * b[0] + a[1] * b[1]) / d, (a[1] * b[0] - a[0] * b[1]) / d]; };
/** n^{-s} for real n > 0. */
const npow = (n, s) => { const l = Math.log(n); const m = Math.exp(-s[0] * l); return [m * Math.cos(s[1] * l), -m * Math.sin(s[1] * l)]; };
function zetaEM(s) {
  const t = Math.abs(s[1]);
  const N = 30 + Math.ceil(t / 2);
  let acc = [0, 0];
  for (let n = 1; n < N; n++) { const p = npow(n, s); acc[0] += p[0]; acc[1] += p[1]; if ((n & 1023) === 0) tick(); }
  const nS = npow(N, s); // N^{-s}
  const tail = cdiv(cmul(nS, [N, 0]), [s[0] - 1, s[1]]); // N^{1-s}/(s-1)
  acc = [acc[0] + tail[0] + nS[0] / 2, acc[1] + tail[1] + nS[1] / 2];
  // Σ B_{2k}/(2k)! · s(s+1)…(s+2k-2) · N^{-s-2k+1}
  let poch = [s[0], s[1]]; // s(s+1)…(s+2k-2)
  let fact = 2; // (2k)!
  let pw = cdiv(nS, [N, 0]); // N^{-s-1}
  for (let k = 1; k <= B2K.length; k++) {
    const term = cmul(poch, pw);
    acc[0] += (B2K[k - 1] / fact) * term[0];
    acc[1] += (B2K[k - 1] / fact) * term[1];
    poch = cmul(cmul(poch, [s[0] + 2 * k - 1, s[1]]), [s[0] + 2 * k, s[1]]);
    fact *= (2 * k + 1) * (2 * k + 2);
    pw = [pw[0] / (N * N), pw[1] / (N * N)];
  }
  return acc;
}
function zeta(math, x) {
  const s = isC(x) ? [x.re, x.im] : typeof x === 'number' ? [x, 0] : null;
  if (!s) throw new Error('ζ takes a number.');
  if (s[0] === 1 && s[1] === 0) throw new Error('ζ(1) is a pole: the harmonic series diverges.');
  if (Math.abs(s[1]) > 1e5) throw new Error('ζ only goes up to |Im s| = 100000 here.');
  let r;
  if (s[0] >= 0) {
    r = zetaEM(s);
  } else { // reflection: ζ(s) = 2^s π^{s-1} sin(πs/2) Γ(1-s) ζ(1-s)
    if (s[1] === 0 && s[0] % 2 === 0) return 0; // trivial zeros
    const S = math.complex(s[0], s[1]);
    const z1 = zetaEM([1 - s[0], -s[1]]);
    const f = math.multiply(math.multiply(math.pow(2, S), math.pow(Math.PI, math.subtract(S, 1))),
      math.multiply(math.sin(math.multiply(S, Math.PI / 2)), math.gamma(math.subtract(1, S))));
    const v = math.multiply(f, math.complex(z1[0], z1[1]));
    r = isC(v) ? [v.re, v.im] : [v, 0];
  }
  // At a zero (like ½ + 14.1347…i) the sum cancels to rounding noise: call it 0.
  if (Math.hypot(r[0], r[1]) < 1e-12) return 0;
  return s[1] === 0 && typeof x === 'number' ? r[0] : clean(math.complex(r[0], r[1]));
}

/** mathjs with everything that could load code, define things, loop forever or eat memory switched off. */
export async function getMath() {
  if (M) return M;
  const { create, all } = await import('mathjs');
  const math = create(all);
  const parse = math.parse;
  const derivative = math.derivative;
  const simplify = math.simplify;
  const add = (a, b) => (typeof a === 'number' && typeof b === 'number' ? a + b : math.add(a, b));
  const mul = (a, b) => (typeof a === 'number' && typeof b === 'number' ? a * b : math.multiply(a, b));
  /** The scope mathjs passes to rawArgs functions, as a plain object. */
  const plain = (scope) => {
    const base = {};
    if (scope && typeof scope.keys === 'function' && typeof scope.get === 'function') {
      const it = scope.keys();
      for (let r = it.next(); !r.done; r = it.next()) base[r.value] = scope.get(r.value);
    } else Object.assign(base, scope);
    return base;
  };
  // Σ / Π over a range, usable anywhere in an expression (LaTeX \sum/\prod inside other terms).
  // rawArgs: the body arrives unevaluated and is evaluated once per index.
  const bigop = (kind) => {
    const f = (args, _m, scope) => {
      const [body, varNode, loN, hiN] = args;
      const base = plain(scope);
      const lo = loN.compile().evaluate(base);
      const hi = hiN.compile().evaluate(base);
      if (!Number.isInteger(lo) || !Number.isInteger(hi)) throw new Error('Sum/product limits have to be whole numbers (infinite ones only work on the outermost sum).');
      budget.used += Math.max(0, hi - lo + 1);
      if (budget.used > budget.max) throw new Error(`That's more than ${budget.max.toLocaleString('en-US')} terms in total, too much work for me.`);
      const code = body.compile();
      let acc = kind === 'sum' ? 0 : 1;
      for (let n = lo; n <= hi; n++) {
        tick();
        const t = code.evaluate({ ...base, [varNode.name]: n });
        acc = kind === 'sum' ? add(acc, t) : mul(acc, t);
      }
      return acc;
    };
    f.rawArgs = true;
    return f;
  };
  // ∫ inside an expression (inner integrals of \int\int …): integrated numerically per call.
  const intrange = (args, _m, scope) => {
    const [body, varNode, loN, hiN] = args;
    const base = plain(scope);
    const lo = loN.compile().evaluate(base);
    const hi = hiN.compile().evaluate(base);
    if (typeof lo !== 'number' || typeof hi !== 'number') throw new Error('Integral limits have to be real numbers.');
    const code = body.compile();
    return integrate((x) => clean(code.evaluate({ ...base, [varNode.name]: x })), lo, hi, { T: 4, tol: 1e-10 }).value;
  };
  intrange.rawArgs = true;
  const zetaFn = (x) => zeta(math, x);
  zetaFn.toTex = '\\zeta\\left(${args[0]}\\right)';
  math.import({ sumrange: bigop('sum'), prodrange: bigop('prod'), intrange, zeta: zetaFn }, { override: true });
  // Combinatorics that loop over their arguments: cap the sizes.
  const capped = {};
  for (const [name, cap] of Object.entries({
    bernoulli: 2e4, stirlingS2: 2e3, bellNumbers: 2e3, composition: 2e3, catalan: 1e5,
    permutations: 1e7, combinations: 1e7, combinationsWithRep: 1e7, isPrime: 1e16, factorial: 1e7,
  })) {
    const orig = math[name];
    capped[name] = (...a) => {
      if (a.some((v) => typeof v === 'number' && Math.abs(v) > cap)) throw new Error(`${name} only goes up to ${cap.toLocaleString('en-US')} here.`);
      return orig(...a);
    };
  }
  math.import(capped, { override: true });
  const blocked = () => { throw new Error('That function is turned off here.'); };
  const off = ['import', 'createUnit', 'evaluate', 'parse', 'simplify', 'derivative', 'compile', 'resolve', 'reviver',
    'rationalize', 'config', 'parser', 'chain', 'zeros', 'ones', 'identity', 'range', 'sparse',
    'resize', 'reshape', 'random', 'randomInt', 'pickRandom', 'diag', 'kron', 'concat', 'bignumber', 'fraction',
    'map', 'forEach', 'filter', 'apply', 'matrixFromRows', 'matrixFromColumns', 'matrixFromFunction', 'bigint', 'leafCount'];
  math.import(Object.fromEntries(off.filter((n) => n in math).map((n) => [n, blocked])), { override: true });
  M = { math, parse, derivative, simplify };
  return M;
}

const MAX_LEN = 400;

/** Parses user input and rejects assignments / function definitions (no recursion tricks). */
export async function parseExpr(src) {
  const { parse } = await getMath();
  const s = normalise(src);
  if (!s) throw new Error('Give me something to work with.');
  if (s.length > MAX_LEN) throw new Error(`Keep it under ${MAX_LEN} characters.`);
  const node = parse(s);
  node.traverse((n) => {
    if (n.type === 'AssignmentNode' || n.type === 'FunctionAssignmentNode') throw new Error('No assignments or function definitions, sorry.');
    if (n.type === 'RangeNode') throw new Error('Ranges like `1:10` are turned off here.');
  });
  return node;
}

/** Unicode and Discord-isms → mathjs syntax. */
export function normalise(src) {
  return String(src ?? '')
    .replace(/^```\w*\n?|```$/g, '').replace(/^`|`$/g, '')
    .replace(/[×·]/g, '*').replace(/÷/g, '/').replace(/−/g, '-')
    .replace(/π/g, 'pi').replace(/τ/g, 'tau').replace(/φ/g, 'phi').replace(/θ/g, 'theta').replace(/∞/g, 'Infinity')
    .replace(/√\s*\(/g, 'sqrt(').replace(/√\s*([\w.]+)/g, 'sqrt($1)')
    .replace(/²/g, '^2').replace(/³/g, '^3')
    .replace(/\binf(inity)?\b/gi, 'Infinity')
    .replace(/\bTrue\b/g, 'true').replace(/\bFalse\b/g, 'false')
    .replace(/\bln\s*\(/g, 'log(')
    .replace(/(\d)j\b/g, '$1i') // Python's 1j
    .trim();
}

// ---------------------------------------------------------------- formatting

/** A number for display: up to `sig` significant digits, no float noise. Complex: a + bi. */
export function fmt(x, sig = 14) {
  x = clean(x);
  if (isC(x)) {
    const im = Math.abs(x.im) === 1 ? 'i' : `${fmt(Math.abs(x.im), sig)}i`;
    if (x.re === 0) return `${x.im < 0 ? '-' : ''}${im}`;
    return `${fmt(x.re, sig)} ${x.im < 0 ? '-' : '+'} ${im}`;
  }
  if (typeof x !== 'number') return String(x);
  if (Number.isNaN(x)) return 'undefined';
  if (!Number.isFinite(x)) return x > 0 ? '∞' : '-∞';
  if (Object.is(x, -0) || x === 0) return '0';
  const s = Math.abs(x) >= 1e15 ? Number(x.toPrecision(sig)).toExponential() : Number(x.toPrecision(sig)).toString();
  return s.replace(/e\+?/, 'e');
}

/** Same number as TeX (scientific notation as ×10^n). */
export function fmtTex(x, sig = 14) {
  x = clean(x);
  if (isC(x)) {
    const im = Math.abs(x.im) === 1 ? 'i' : `${fmtTex(Math.abs(x.im), sig)}\\,i`;
    if (x.re === 0) return `${x.im < 0 ? '-' : ''}${im}`;
    return `${fmtTex(x.re, sig)} ${x.im < 0 ? '-' : '+'} ${im}`;
  }
  const s = fmt(x, sig);
  if (s === '∞') return '\\infty';
  if (s === '-∞') return '-\\infty';
  if (s === 'undefined') return '\\text{undefined}';
  const m = s.match(/^(-?[\d.]+)e(-?\d+)$/);
  return m ? `${m[1]} \\times 10^{${m[2]}}` : s;
}

// ---------------------------------------------------------------- integration (tanh-sinh)

/**
 * ∫_a^b f. Handles infinite limits and integrable endpoint singularities (like t^-½).
 * Returns { value, error } where error is the change between the last two refinements.
 */
export function integrate(f, a, b, opts = {}) {
  if (a === b) return { value: 0, error: 0 };
  if (a > b) {
    const r = integrate(f, b, a, opts);
    return { value: -r.value, error: r.error };
  }
  // g(u, dLo, dHi): the integrand on [lo, hi], given u and its exact distances to both ends
  // (so 1 - u never loses precision next to an infinite limit).
  let g = (u) => f(u);
  let lo = a;
  let hi = b;
  if (a === -Infinity && b === Infinity) { // x = u / (1 - u²)
    g = (u, dLo, dHi) => { const d = dLo * dHi; return f(u / d) * (1 + u * u) / (d * d); };
    lo = -1; hi = 1;
  } else if (b === Infinity) { // split at a+1 so a singularity at a and the tail get their own rule
    const head = Number.isFinite(a) ? integrate(f, a, a + 1, opts) : { value: 0, error: 0 };
    const tail = integrate((x) => f(x), a + 1, 'inf', opts);
    return { value: head.value + tail.value, error: head.error + tail.error };
  } else if (b === 'inf') { // x = a + u / (1 - u), u ∈ [0, 1)
    g = (u, dLo, dHi) => f(a + u / dHi) / (dHi * dHi);
    lo = 0; hi = 1;
  } else if (a === -Infinity) {
    const r = integrate((x) => f(-x), -b, Infinity, opts);
    return r;
  }
  const half = (hi - lo) / 2;
  const width = hi - lo;
  const safe = (x, dLo, dHi) => {
    tick();
    const y = g(x, dLo, dHi);
    if (typeof y !== 'number') throw new Error('The integrand has to give real numbers.');
    return Number.isFinite(y) ? y : 0; // an endpoint singularity sampled exactly: its weight is ~0 anyway
  };
  // Weights written with E = e^{-2|q|} so nothing overflows: samples reach ~1e-300 from the ends,
  // which is what algebraic endpoint singularities like t^-½ need.
  const term = (t) => {
    const q = Math.abs((Math.PI / 2) * Math.sinh(t));
    const E = Math.exp(-2 * q);
    if (E === 0) return 0;
    const w = half * (Math.PI / 2) * Math.cosh(t) * 4 * E / ((1 + E) * (1 + E));
    const dist = width * E / (1 + E); // distance to the nearer end, without cancellation
    if (!(dist > 0)) return 0;
    return t >= 0 ? w * safe(hi - dist, width - dist, dist) : w * safe(lo + dist, dist, width - dist);
  };
  const T = opts.T ?? 6.2;
  let h = 0.5;
  let sum = term(0);
  for (let t = h; t <= T; t += h) sum += term(t) + term(-t);
  let prev = sum * h;
  let err = Infinity;
  for (let level = 0; level < 9; level++) {
    h /= 2;
    for (let t = h; t <= T; t += 2 * h) sum += term(t) + term(-t);
    const est = sum * h;
    err = Math.abs(est - prev);
    prev = est;
    if (level >= 2 && err <= (opts.tol ?? 1e-13) * Math.max(1, Math.abs(est))) break;
  }
  return { value: prev, error: err };
}

// ---------------------------------------------------------------- closed forms

const CONSTS = [
  [1, ''],
  [Math.PI, '\\pi'],
  [Math.E, 'e'],
  [Math.SQRT2, '\\sqrt{2}'],
  [Math.sqrt(3), '\\sqrt{3}'],
  [Math.sqrt(5), '\\sqrt{5}'],
  [(1 + Math.sqrt(5)) / 2, '\\varphi'],
  [Math.LN2, '\\ln 2'],
  [Math.log(3), '\\ln 3'],
  [Math.log(10), '\\ln 10'],
  [0.5772156649015329, '\\gamma'],
  [1.2020569031595942, '\\zeta(3)'],
  [0.915965594177219, 'G'],
  [Math.PI * Math.PI, '\\pi^2'],
  [Math.PI * Math.E, '\\pi e'],
];
const CONST_COST = (c) => (c === '' ? 0 : /\\sqrt|\\pi$|^e$/.test(c) ? 1 : 1.6);

// y = T(v): try to recognise y as (p/q)·c or p/q ± c, then undo T.
const TRANSFORMS = [
  { f: (v) => v, cost: 0, wrap: (s) => s },
  { f: (v) => v * v, cost: 1.2, ok: (v) => v > 0, wrap: (s) => `\\sqrt{${s}}` },
  { f: (v) => v * v, cost: 1.4, ok: (v) => v < 0, wrap: (s) => `-\\sqrt{${s}}` },
  { f: (v) => 1 / v, cost: 0.8, wrap: (s) => `\\frac{1}{${s}}` },
  { f: (v) => Math.sqrt(v), cost: 1.3, ok: (v) => v > 0, wrap: (s) => `\\left(${s}\\right)^2` },
  { f: (v) => Math.log(v), cost: 1.5, ok: (v) => v > 0, wrap: (s) => `e^{${s}}` },
  { f: (v) => Math.exp(v), cost: 1.5, ok: (v) => Math.abs(v) < 40, wrap: (s) => `\\ln\\left(${s}\\right)` },
  { f: (v) => v * v * v, cost: 1.6, wrap: (s) => `\\sqrt[3]{${s}}` },
];

/** Best rational p/q (q ≤ maxQ) for x by continued fractions. */
function rational(x, maxQ = 64) {
  let [h0, h1, k0, k1] = [0, 1, 1, 0];
  let y = x;
  let best = null;
  for (let i = 0; i < 20; i++) {
    const a = Math.floor(y);
    [h0, h1] = [h1, a * h1 + h0];
    [k0, k1] = [k1, a * k1 + k0];
    if (k1 > maxQ) break;
    best = [h1, k1];
    const frac = y - a;
    if (frac < 1e-15) break;
    y = 1 / frac;
  }
  return best;
}

function fracTex(p, q, c) {
  const sign = p < 0 ? '-' : '';
  const P = Math.abs(p);
  if (!c) return q === 1 ? `${p}` : `${sign}\\frac{${P}}{${q}}`;
  if (q === 1) return `${sign}${P === 1 ? '' : P}${c}`;
  return `${sign}\\frac{${P === 1 ? '' : P}${c}}{${q}}`;
}

/**
 * Closed forms for `v`, best first. `digits` = significant digits the input is good to
 * (from how it was typed, or ~12 for computed values).
 * @returns {Array<{tex:string, value:number, cost:number}>}
 */
export function identify(v, digits = 12) {
  if (!Number.isFinite(v) || v === 0) return [];
  const tol = Math.max(1e-14, 10 ** -(digits - 1) * 0.6);
  const out = [];
  const seen = new Set();
  const add = (tex, value, cost) => {
    if (seen.has(tex)) return;
    seen.add(tex);
    out.push({ tex, value, cost });
  };
  for (const T of TRANSFORMS) {
    if (T.ok && !T.ok(v)) continue;
    const y = T.f(v);
    if (!Number.isFinite(y) || y === 0) continue;
    for (const [c, ctex] of CONSTS) {
      // y = (p/q)·c
      const r = y / c;
      const pq = rational(Math.abs(r), ctex === '' && T.cost === 0 ? 1000 : 64);
      if (pq) {
        const [P, q] = pq;
        const p = Math.sign(r) * P;
        if (P > 0 && P <= 1000 && Math.abs(p / q - r) <= tol * Math.abs(r)) {
          const inner = fracTex(p, q, ctex);
          const cost = T.cost + CONST_COST(ctex) + Math.log10(q + 1) + Math.log10(P + 1) * 0.8;
          add(T.wrap(inner), v, cost);
        }
      }
      // y = p/q ± c
      if (ctex) {
        for (const s of [1, -1]) {
          const rest = y - s * c;
          const pq2 = rational(Math.abs(rest), 12);
          if (!pq2) continue;
          const [P2, q2] = pq2;
          const p2 = Math.sign(rest) * P2;
          if (P2 > 0 && P2 <= 100 && Math.abs(p2 / q2 - rest) <= tol * Math.max(1, Math.abs(y))) {
            const inner = `${fracTex(p2, q2, '')} ${s > 0 ? '+' : '-'} ${ctex}`;
            add(T.wrap(inner), v, T.cost + CONST_COST(ctex) + 0.8 + Math.log10(q2 + 1) + Math.log10(P2 + 1) * 0.8);
          }
        }
      }
    }
  }
  out.sort((a, b) => a.cost - b.cost);
  // Alternatives only if they're about as simple as the best one (skips e^{1}, 1/(√2/2)…).
  const silly = (r) => /\^\{-?1\}|\\frac\{1\}\{-?\\frac|\\sqrt\{1\}|\\ln\\left\(1\\right\)/.test(r.tex); // e^{1}, 1/(96/5)…
  const good = out.filter((r) => !silly(r));
  return good.filter((r, i) => i === 0 || r.cost <= good[0].cost + 0.75).slice(0, 3);
}

/** Significant digits in a typed number ("1.7724538" → 8). */
export function typedDigits(s) {
  const m = String(s).trim().replace(/^[-+]/, '').match(/^0*\.?0*([\d.]+?)(?:e[-+]?\d+)?$/i);
  return m ? m[1].replace('.', '').length : 12;
}
