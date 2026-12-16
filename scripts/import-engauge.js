// One-off: pull message counts from Engauge into frostbot.msg_prenuke (messages from before the nuke).
// Needs ENGAUGE_TOKEN in .env (server dashboard on engau.ge → Developer → create a token).
// Usage: node scripts/import-engauge.js
import '../src/env.js';
import { MAIN_GUILD_ID } from '../src/config.js';
import { importEngauge } from '../src/features/frostboard.js';

if (!process.env.ENGAUGE_TOKEN) {
  console.error('Set ENGAUGE_TOKEN in .env first.');
  process.exit(1);
}
const r = await importEngauge(MAIN_GUILD_ID, process.env.ENGAUGE_TOKEN, (m) => process.stdout.write(`\r${m}   `));
console.log(`\nImported ${r.members} members: Engauge total ${r.engauge.toLocaleString()}, before the nuke ${r.prenuke.toLocaleString()}.`);
process.exit(0);
