// LaTeX → math for `calc` & co: `\int_0^1 x\,dx`, `\frac{d}{dx} x^2`, `\sum_{n=1}^\infty 1/n^2`,
// or plain LaTeX expressions (\frac, \sqrt, \binom, \cdot, \left|…\right|, \sin^2 x, Greek…).

const FUNCS = new Set(['sin', 'cos', 'tan', 'sec', 'csc', 'cot', 'arcsin', 'arccos', 'arctan', 'sinh', 'cosh', 'tanh', 'exp', 'ln', 'log', 'Gamma', 'zeta', 'Re', 'Im', 'arg', 'erf', 'sgn', 'max', 'min', 'gcd', 'lcm']);
const RENAME = { ln: 'log', arcsin: 'asin', arccos: 'acos', arctan: 'atan', Gamma: 'gamma', sgn: 'sign', Re: 're', Im: 'im' };
const WORDS = {
  cdot: '*', times: '*', div: '/', pi: 'pi', infty: 'Infinity', infin: 'Infinity', tau: 'tau', varphi: 'phi', phi: 'phi',
  e: 'e', mathrm: '', mathit: '', text: '', operatorname: '', displaystyle: ' ', textstyle: ' ', ',': ' ', ';': ' ', '!': '',
  ':': ' ', quad: ' ', qquad: ' ', ' ': ' ', left: '', right: '', big: '', Big: '', bigg: '', Bigg: '', lfloor: 'floor(', rfloor: ')',
  lceil: 'ceil(', rceil: ')', '{': '(', '}': ')', lbrace: '(', rbrace: ')', dots: '', ldots: '', cdots: '',
  gamma: '(0.5772156649015329)', // Euler–Mascheroni (\Gamma is the function)
  imath: 'i', jmath: 'i', leq: '<=', le: '<=', geq: '>=', ge: '>=', neq: '!=', ne: '!=', lt: '<', gt: '>', approx: '==', equiv: '==',
};

// Letter runs mathjs should see as one name; anything else is split (`xy` = x·y, like LaTeX).
const KNOWN = new Set(['sin', 'cos', 'tan', 'sec', 'csc', 'cot', 'asin', 'acos', 'atan', 'sinh', 'cosh', 'tanh', 'exp', 'log',
  'log10', 'log2', 'sqrt', 'cbrt', 'abs', 'floor', 'ceil', 'round', 'sign', 'gamma', 'zeta', 'erf', 'max', 'min', 'gcd', 'lcm',
  'mod', 'pi', 'tau', 'phi', 'Infinity', 'inf', 'true', 'false', 'factorial', 'nthRoot', 'combinations', 'permutations', 're',
  'im', 'arg', 'conj', 'sumrange', 'prodrange', 'intrange', 'theta', 'and', 'or', 'not', 'xor', 'lgamma', 'isPrime']);

/** Looks like LaTeX rather than calculator syntax. */
export const looksLikeTex = (s) => /\\[a-zA-Z]|^\$|[_^]\{/.test(String(s).trim());

const strip = (s) => String(s).trim().replace(/^\$+|\$+$/g, '').replace(/^\\\[|\\\]$/g, '').replace(/^\\\(|\\\)$/g, '').trim();

/** Reads a {group}, a \command or one character at i. */
function atom(s, i) {
  while (s[i] === ' ') i++;
  if (s[i] === '{') {
    let d = 0;
    for (let j = i; j < s.length; j++) {
      if (s[j] === '{') d++;
      else if (s[j] === '}' && --d === 0) return [s.slice(i + 1, j), j + 1];
    }
    throw new Error('Unbalanced { } in the LaTeX.');
  }
  if (s[i] === '\\') {
    const m = s.slice(i).match(/^\\([a-zA-Z]+|.)/);
    return [m[0], i + m[0].length];
  }
  return [s[i] ?? '', i + 1];
}

/** A function's argument when written without brackets: `\sin x`, `\sin 2x`, `\ln n!`. */
function bareArg(s, i) {
  while (s[i] === ' ') i++;
  if (s[i] === '(' || s[i] === '{' || s[i] === '\\') {
    if (s[i] === '(') { // up to the matching )
      let d = 0;
      for (let j = i; j < s.length; j++) {
        if (s[j] === '(') d++;
        else if (s[j] === ')' && --d === 0) return [s.slice(i + 1, j), j + 1];
      }
    }
    return atom(s, i);
  }
  const m = s.slice(i).match(/^[\d.]*[a-zA-Z]?(\^(\{[^}]*\}|\w))?!?/);
  return [m[0], i + m[0].length];
}

/** Plain LaTeX expression → mathjs syntax. */
export function texExpr(src) {
  let s = strip(src)
    .replace(/\\left\s*\||\\lvert/g, ' abs(').replace(/\\right\s*\||\\rvert/g, ') ')
    .replace(/\\(?:left|right|big|Big|bigg|Bigg)\s*([()[\]])/g, '$1')
    .replace(/\\(?:left|right)\s*\./g, '');
  // bare |x| pairs
  s = s.replace(/\|([^|]+)\|/g, ' abs($1) ');
  let out = '';
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    if (c === '\\') {
      const [cmd, j] = atom(s, i);
      const name = cmd.slice(1);
      i = j;
      if (['frac', 'dfrac', 'tfrac', 'cfrac'].includes(name)) {
        const [a, k] = atom(s, i);
        const [b, l] = atom(s, k);
        out += `((${texExpr(a)})/(${texExpr(b)}))`;
        i = l;
      } else if (name === 'sqrt') {
        let n = null;
        if (s[i] === '[') { const e = s.indexOf(']', i); n = s.slice(i + 1, e); i = e + 1; }
        const [a, k] = atom(s, i);
        out += n ? `nthRoot(${texExpr(a)}, ${texExpr(n)})` : `sqrt(${texExpr(a)})`;
        i = k;
      } else if (name === 'binom') {
        const [a, k] = atom(s, i);
        const [b, l] = atom(s, k);
        out += `combinations(${texExpr(a)}, ${texExpr(b)})`;
        i = l;
      } else if (['mathrm', 'mathit', 'text', 'operatorname', 'mathbf'].includes(name)) {
        const [a, k] = atom(s, i);
        i = k;
        const w = a.trim();
        if (FUNCS.has(w)) { const r = fn(w, s, i); out += (/[\w)]$/.test(out) ? ' ' : '') + r[0]; i = r[1]; } else out += ` ${w === 'd' ? 'd' : texExpr(w)} `;
      } else if (name === 'int') { // ∫ inside an expression (the inner ones of \int\int … dy dx)
        const { lo, hi, i: k } = limits(s, i);
        if (lo == null || hi == null) throw new Error('Inner integrals need limits too, e.g. `\\int_0^x`.');
        const [seg, l] = toClose(s, k);
        const { body, vars } = differentials(seg);
        const v = vars.pop();
        if (!v) throw new Error('Each integral needs its own d-variable at the end, e.g. `\\int_0^1 \\int_0^x xy\\,dy\\,dx`.');
        out += ` intrange(${texExpr(body + vars.map((d) => ` d${d}`).join('')) || '1'}, ${v}, ${texExpr(lo)}, ${texExpr(hi)}) `;
        i = l;
      } else if (name === 'sum' || name === 'prod') { // Σ/Π inside an expression
        const { lo, hi, i: k } = limits(s, i, true);
        const m = lo?.match(/^\s*\\?([a-zA-Z]+)\s*=\s*(.+)$/);
        if (!m || hi == null) throw new Error(`Write it like \`\\${name}_{n=1}^{10} …\`.`);
        const [body, l] = term(s, k);
        out += ` ${name}range(${texExpr(body)}, ${m[1]}, ${texExpr(m[2])}, ${texExpr(hi)}) `;
        i = l;
      } else if (FUNCS.has(name)) {
        const r = fn(name, s, i);
        out += (/[\w)]$/.test(out) ? ' ' : '') + r[0];
        i = r[1];
      } else if (name in WORDS) {
        out += WORDS[name] && /^\w+$/.test(WORDS[name]) ? ` ${WORDS[name]} ` : WORDS[name];
      } else if (/^[a-zA-Z]+$/.test(name)) {
        out += ` ${name} `; // Greek letters and other names become symbols (alpha, theta…)
      }
    } else if (c === '^') {
      const [a, k] = atom(s, i + 1);
      if (/^\d$/.test(a) && /^\d/.test(s.slice(k))) {
        const digits = a + s.slice(k).match(/^\d+/)[0];
        throw new Error(`In LaTeX \`^${digits}\` only raises to the ${a} (it's ^${a} followed by ${digits.slice(1)}). Write \`^{${digits}}\`.`);
      }
      out += `^(${texExpr(a)})`;
      i = k;
    } else if (c === '_') { // x_1 → x_1, x_{12} → x_12
      const [a, k] = atom(s, i + 1);
      out += `_${a.replace(/\W/g, '')}`;
      i = k;
    } else if (c === '{') {
      out += '(';
      i++;
    } else if (c === '}') {
      out += ')';
      i++;
    } else if (/[a-zA-Z]/.test(c)) {
      const run = s.slice(i).match(/^[a-zA-Z]+\d*/)[0];
      const word = run.match(/^[a-zA-Z]+/)[0];
      const call = /^\s*\(/.test(s.slice(i + word.length));
      if (KNOWN.has(word) || (call && word.length > 1)) out += (/[\w)]$/.test(out) ? ' ' : '') + run;
      else out += (/[a-zA-Z_)]$/.test(out) ? ' ' : '') + word.split('').join(' ') + run.slice(word.length);
      i += run.length;
    } else {
      out += c;
      i++;
    }
  }
  // `x(1+x)` would be a call to a function x: one-letter names before ( are products.
  return out.replace(/(^|[^\w.])([a-zA-Z](?:_\w+)?)\s*\(/g, (m, pre, v) => (v === 'e' || v === 'i' || /^[a-zA-Z]$/.test(v) ? `${pre}${v}*(` : m))
    .replace(/\s+/g, ' ').trim();
}

/** `\sin^2 x` → (sin(x))^(2); `\sin(x)`; `\log_2 x` → log(x, 2). */
function fn(name, s, i) {
  let pow = null;
  let base = null;
  for (;;) {
    while (s[i] === ' ') i++;
    if (s[i] === '^') { const [a, k] = atom(s, i + 1); pow = a; i = k; } else if (s[i] === '_' && name === 'log') { const [a, k] = atom(s, i + 1); base = a; i = k; } else break;
  }
  const [arg, j] = bareArg(s, i);
  const f = RENAME[name] ?? name;
  let call = base ? `log(${texExpr(arg)}, ${texExpr(base)})` : `${f}(${texExpr(arg)})`;
  if (pow != null) call = pow.trim() === '-1' && ['sin', 'cos', 'tan'].includes(f) ? `a${f}(${texExpr(arg)})` : `(${call})^(${texExpr(pow)})`;
  return [call, j];
}

/** The body of a Σ/Π: a bracketed group, or everything up to the next + / - / closing bracket. */
function term(s, i) {
  while (s[i] === ' ') i++;
  const left = s.slice(i).match(/^\\left\s*([(\[])/);
  if (left || s[i] === '(' || s[i] === '{') {
    const open = left ? left[1] : s[i];
    const close = { '(': ')', '[': ']', '{': '}' }[open];
    let d = 0;
    for (let j = i; j < s.length; j++) {
      if (s[j] === open) d++;
      else if (s[j] === close && --d === 0) {
        const end = s.slice(0, j).match(/\\right\s*$/) ? j - s.slice(0, j).match(/\\right\s*$/)[0].length : j;
        const start = left ? i + left[0].length : i + 1;
        return [s.slice(start, end), j + 1];
      }
    }
  }
  let d = 0;
  let j = i;
  for (; j < s.length; j++) {
    const c = s[j];
    if ('({['.includes(c)) d++;
    else if (')}]'.includes(c)) { if (d === 0) break; d--; } else if (d === 0 && (c === '+' || c === '-') && j > i && !/[\^_{(]\s*$/.test(s.slice(i, j))) break;
    else if (d === 0 && s.slice(j).startsWith('\\right')) break;
  }
  return [s.slice(i, j), j];
}

/** Reads `_x^y` / `^y_x` limits after \int, \sum, \prod (`bare`: also `\prod{i=1}^n`). */
function limits(s, i, bare = false) {
  let lo = null;
  let hi = null;
  while (s[i] === ' ') i++;
  if (bare && s[i] === '{') {
    const [a, k] = atom(s, i);
    if (/=/.test(a)) { lo = a; i = k; }
  }
  for (;;) {
    while (s[i] === ' ') i++;
    if (s[i] === '_') { const [a, k] = atom(s, i + 1); lo = a; i = k; } else if (s[i] === '^') { const [a, k] = atom(s, i + 1); hi = a; i = k; } else break;
  }
  return { lo, hi, i };
}

/** From i to the closing bracket of the group we're in (or the end). */
function toClose(s, i) {
  let d = 0;
  let j = i;
  for (; j < s.length; j++) {
    if ('({['.includes(s[j])) d++;
    else if (')}]'.includes(s[j])) { if (d === 0) break; d--; } else if (d === 0 && s.slice(j).startsWith('\\right')) break;
  }
  return [s.slice(i, j), j];
}

const DIFF = /(?:\\[,;!:]|\s|\\cdot)*(?:\\mathrm\s*\{\s*d\s*\}|\\mathrm\s+d|\\operatorname\{d\}|d)\s*(\\[a-zA-Z]+|[a-zA-Z])\s*$/;
/** Trailing differentials: `xy\,dy\,dx` → { body: 'xy', vars: ['y', 'x'] } (dydx works too). */
function differentials(seg) {
  let body = seg.trimEnd();
  const vars = [];
  for (let m = body.match(DIFF); m; m = body.match(DIFF)) {
    vars.unshift(m[1].replace(/^\\/, ''));
    body = body.slice(0, m.index).trimEnd();
  }
  return { body, vars };
}

/**
 * Whole LaTeX input → what to do with it.
 * { kind: 'expr', expr } | { kind: 'integral', lo, hi, body, v } | { kind: 'derivative', body, v }
 * | { kind: 'sum'|'prod', v, lo, hi, body }
 */
export function texToTask(src) {
  const s = strip(src);
  if (/^\\int(?![a-zA-Z])/.test(s)) {
    const { lo, hi, i } = limits(s, s.match(/^\\int/)[0].length);
    if (lo == null || hi == null) throw new Error('Give the integral limits, e.g. `\\int_0^1 x\\,dx`.');
    const { body, vars } = differentials(s.slice(i));
    const v = vars.pop();
    if (!v) throw new Error('End the integral with the variable, e.g. `\\,dx`.');
    // \int_0^1 \frac{dx}{1+x^2}: the dx sits inside the fraction
    const inner = body + vars.map((d) => ` d${d}`).join('');
    return { kind: 'integral', lo: texExpr(lo), hi: texExpr(hi), body: texExpr(inner.trim() || '1'), v, tex: s };
  }
  const lim = s.match(/^\\lim(?![a-zA-Z])/);
  if (lim) {
    const { lo, i } = limits(s, lim[0].length);
    const m = lo?.match(/^\s*\\?([a-zA-Z]+)\s*(?:\\to|\\rightarrow|->|\\longrightarrow)\s*(.+?)\s*$/);
    if (!m) throw new Error('Write it like `\\lim_{x \\to 0} \\frac{\\sin x}{x}`.');
    let at = m[2];
    let side = 0;
    const sm = at.match(/\^\s*\{?\s*([+-])\s*\}?$/);
    if (sm) { side = sm[1] === '+' ? 1 : -1; at = at.slice(0, sm.index); }
    return { kind: 'limit', v: m[1], at: texExpr(at), side, body: texExpr(s.slice(i)), tex: s };
  }
  const der = s.match(/^\\[dt]?frac\s*\{\s*(?:\\mathrm\{d\}|d)\s*\}\s*\{\s*(?:\\mathrm\{d\}|d)\s*\\?([a-zA-Z]+)\s*\}\s*(.*)$/);
  if (der) return { kind: 'derivative', v: der[1], body: texExpr(der[2].replace(/^\\left\s*[[(]|\\right\s*[\])]$/g, '')), tex: s };
  const big = s.match(/^\\(sum|prod)(?![a-zA-Z])/);
  if (big) {
    const { lo, hi, i } = limits(s, big[0].length, true);
    const m = lo?.match(/^\s*\\?([a-zA-Z]+)\s*=\s*(.+)$/);
    if (!m || hi == null) throw new Error(`Write it like \`\\${big[1]}_{n=1}^{10} …\`.`);
    return { kind: big[1], v: m[1], lo: texExpr(m[2]), hi: texExpr(hi), body: texExpr(s.slice(i)), tex: s };
  }
  return { kind: 'expr', expr: texExpr(s), tex: s };
}
