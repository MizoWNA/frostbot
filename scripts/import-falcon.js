// One-off: pre-nuke message counts from Falcon's leaderboard pages, captured from the embed
// (`.claude-scratch/falcon-pages.jsonl`, one JSON line per page). Usage: node scripts/import-falcon.js [file]
import '../src/env.js';
import fs from 'node:fs';
import { importTotals } from '../src/features/frostboard.js';

const file = process.argv.slice(2).find((a) => !a.startsWith('--')) ?? '.claude-scratch/falcon-pages.jsonl';
const counts = new Map();
const pages = new Set();
for (const line of fs.readFileSync(file, 'utf8').split('\n').filter(Boolean)) {
  const e = JSON.parse(line).embed;
  const page = e.footer?.text?.match(/Page (\d+)\/(\d+)/)?.[1];
  if (page) pages.add(Number(page));
  for (const m of (e.description ?? '').matchAll(/<@!?(\d{17,20})>\D*?\*\*(\d+)\*\*\s*messages/g)) {
    counts.set(m[1], Math.max(counts.get(m[1]) ?? 0, Number(m[2])));
  }
}
const sorted = [...pages].sort((a, b) => a - b);
const gaps = sorted.length ? Array.from({ length: sorted.at(-1) }, (_, i) => i + 1).filter((p) => !pages.has(p)) : [];
console.log(`${pages.size} pages (up to ${sorted.at(-1)}), ${counts.size} members${gaps.length ? `, missing pages: ${gaps.join(',')}` : ''}`);
if (process.argv.includes('--dry')) process.exit(0);
const r = await importTotals(counts);
console.log(`Imported ${r.members} members: Falcon total ${r.engauge.toLocaleString()}, before the nuke ${r.prenuke.toLocaleString()}.`);
process.exit(0);
