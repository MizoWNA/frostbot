// `npm run mc:deploy`: build Frostonia, upload it to the live server and reload it with PlugManX.
// The reload goes through the same queue as `frst mc run`, as whoever last reloaded a plugin
// (or MC_DEPLOY_DISCORD_ID): the plugin only runs it if their linked account is op.
import { execFileSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import { sql } from '../src/db.js';
import { runConsoleCommand } from '../src/features/matchbox.js';

const dir = 'minecraft/frostonia';
const version = readFileSync(`${dir}/build.gradle`, 'utf8').match(/^version = '(.+)'/m)[1];
const jar = `${dir}/build/libs/Frostonia-${version}.jar`;
const sftp = (commands) => execFileSync('.claude-scratch/mcsftp.sh', { input: commands.join('\n') + '\n', encoding: 'utf8', timeout: 90_000 });

execFileSync('gradle', ['--no-daemon', '-q', 'jar'], { cwd: dir, stdio: 'inherit' });

// Upload beside the live jar, and only swap once the whole file is there.
const listing = sftp([`put ${jar} plugins/Frostonia.jar.up`, 'ls -l plugins/Frostonia.jar.up']);
const size = statSync(jar).size;
if (!new RegExp(`\\s${size}\\s.*Frostonia\\.jar\\.up$`, 'm').test(listing)) {
  throw new Error(`Upload incomplete, the live jar was left alone:\n${listing}`);
}
sftp(['rm plugins/Frostonia.jar', 'rename plugins/Frostonia.jar.up plugins/Frostonia.jar']);
console.log(`uploaded Frostonia ${version}`);

// The plugin refreshes this row every 15 seconds while the server is up.
const [up] = await sql`select 1 from frostbot.mc_server where updated_at > now() - interval '1 minute'`;
if (!up) {
  console.log('The server is off: the new jar loads when it next starts.');
  await sql.end();
  process.exit(0);
}

const discordId = process.env.MC_DEPLOY_DISCORD_ID ?? (await sql`
  select discord_id from frostbot.mc_console where ok and command ilike 'plugman reload %' order by id desc limit 1`)[0]?.discord_id;
const res = discordId && await runConsoleCommand('plugman reload Frostonia', discordId, 20_000);
console.log(res ? res.result.replace(/§./g, '').trim() : 'No reply from the server: run /plugman reload Frostonia yourself.');
await sql.end();
process.exit(res?.ok ? 0 : 1);
