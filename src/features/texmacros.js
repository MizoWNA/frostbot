// LaTeX macros: `\newcommand` / `\def` definitions typed inline, and each user's saved ones
// (`frst tex def \pder[2]{\frac{\partial #1}{\partial #2}}`). `tex` hands them to MathJax;
// `calc` & co. expand them as text first, since they read LaTeX themselves.
import { sql } from '../db.js';

const MAX_MACROS = 40;
const MAX_BODY = 600;

/** A {group} at i (or one token), as [content, next index]. */
function group(s, i) {
  while (s[i] === ' ' || s[i] === '\n') i++;
  if (s[i] === '{') {
    let d = 0;
    for (let j = i; j < s.length; j++) {
      if (s[j] === '\\') { j++; continue; }
      if (s[j] === '{') d++;
      else if (s[j] === '}' && --d === 0) return [s.slice(i + 1, j), j + 1];
    }
    throw new Error('Unbalanced { } in a macro definition.');
  }
  if (s[i] === '\\') {
    const m = s.slice(i).match(/^\\([a-zA-Z]+|.)/);
    return [m[0], i + m[0].length];
  }
  return [s[i] ?? '', i + 1];
}

/**
 * Pulls definitions out of `src`.
 * @returns {{ defs: Array<{name:string, n:number, opt:string|null, body:string}>, rest: string }}
 */
export function extractDefs(src) {
  const defs = [];
  let rest = '';
  let i = 0;
  const s = String(src);
  while (i < s.length) {
    const m = s.slice(i).match(/^\\(newcommand|renewcommand|providecommand|def|DeclareMathOperator)(\*?)(?![a-zA-Z])/);
    if (!m) { rest += s[i]; i++; continue; }
    i += m[0].length;
    let [name, k] = group(s, i);
    name = name.trim();
    if (!/^\\[a-zA-Z]+$/.test(name)) throw new Error(`Macro names look like \`\\name\` (got \`${name}\`).`);
    i = k;
    let n = 0;
    let opt = null;
    let body;
    if (m[1] === 'def') { // \def\name#1#2{…}
      const p = s.slice(i).match(/^\s*((?:#\d)*)/);
      n = p[1].length / 2;
      i += p[0].length;
      [body, i] = group(s, i);
    } else if (m[1] === 'DeclareMathOperator') {
      [body, i] = group(s, i);
      body = `\\operatorname${m[2]}{${body}}`;
    } else {
      const a = s.slice(i).match(/^\s*\[\s*(\d)\s*\]/);
      if (a) { n = Number(a[1]); i += a[0].length; }
      const o = s.slice(i).match(/^\s*\[([^\]]*)\]/);
      if (o) { opt = o[1]; i += o[0].length; }
      [body, i] = group(s, i);
    }
    if (body.length > MAX_BODY) throw new Error(`Keep macro bodies under ${MAX_BODY} characters.`);
    defs.push({ name: name.slice(1), n, opt, body });
    rest += ' ';
  }
  return { defs, rest };
}

/** Definitions back as TeX for MathJax. */
export const defsToTex = (defs) => defs.map((d) => `\\newcommand{\\${d.name}}${d.n ? `[${d.n}]` : ''}${d.opt != null ? `[${d.opt}]` : ''}{${d.body}}`).join('');

/** Expands macros as text (for calc). Bounded, so self-referencing macros can't run away. */
export function expandMacros(src, defs) {
  if (!defs.length) return src;
  const by = new Map(defs.map((d) => [d.name, d]));
  let s = String(src);
  for (let pass = 0; pass < 25; pass++) {
    let out = '';
    let i = 0;
    let changed = false;
    while (i < s.length) {
      const m = s.slice(i).match(/^\\([a-zA-Z]+)/);
      if (s[i] === '\\' && !m) { out += s.slice(i, i + 2); i += 2; continue; }
      const d = m && by.get(m[1]);
      if (!d) { out += m ? m[0] : s[i]; i += m ? m[0].length : 1; continue; }
      i += m[0].length;
      const args = [];
      for (let k = 0; k < d.n; k++) {
        if (k === 0 && d.opt != null) {
          const o = s.slice(i).match(/^\s*\[([^\]]*)\]/);
          if (o) { args.push(o[1]); i += o[0].length; } else args.push(d.opt);
          continue;
        }
        const [a, j] = group(s, i);
        args.push(a);
        i = j;
      }
      out += `{${d.body.replace(/#(\d)/g, (_, k) => args[k - 1] ?? '')}}`;
      changed = true;
      if (out.length > 5000) throw new Error('Those macros expand to something huge.');
    }
    s = out;
    if (!changed) return s;
  }
  throw new Error('Your macros keep expanding into each other.');
}

// ---------------------------------------------------------------- saved per user

const cache = new Map(); // user id → defs

export async function userMacros(userId) {
  if (cache.has(userId)) return cache.get(userId);
  const rows = await sql`select name, nargs, opt, body from frostbot.tex_macros where user_id = ${userId} order by name`;
  const defs = rows.map((r) => ({ name: r.name, n: r.nargs, opt: r.opt, body: r.body }));
  cache.set(userId, defs);
  return defs;
}

export async function saveMacros(userId, defs) {
  const have = await userMacros(userId);
  const fresh = defs.filter((d) => !have.some((h) => h.name === d.name)).length;
  if (have.length + fresh > MAX_MACROS) throw new Error(`You can keep up to ${MAX_MACROS} macros. Remove some with \`tex undef \\name\`.`);
  for (const d of defs) {
    await sql`insert into frostbot.tex_macros (user_id, name, nargs, opt, body) values (${userId}, ${d.name}, ${d.n}, ${d.opt}, ${d.body})
      on conflict (user_id, name) do update set nargs = excluded.nargs, opt = excluded.opt, body = excluded.body, updated_at = now()`;
  }
  cache.delete(userId);
}

/** Removes the named macros (or all with ['*']); returns how many went. */
export async function dropMacros(userId, names) {
  const rows = names[0] === '*'
    ? await sql`delete from frostbot.tex_macros where user_id = ${userId} returning name`
    : await sql`delete from frostbot.tex_macros where user_id = ${userId} and name = any(${names}) returning name`;
  cache.delete(userId);
  return rows.length;
}
