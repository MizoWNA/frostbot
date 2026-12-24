// Posts changelog entries the mods haven't seen yet (`set changelog_channel`, else #mod-chat).
import { CHANGELOG } from '../changelog.js';
import { getSetting, setSetting } from '../settings.js';
import { embed } from '../util.js';

export async function postChangelog(guild, entries = CHANGELOG) {
  const ch = guild.channels.cache.get(getSetting(guild.id, 'changelog_channel'))
    ?? guild.channels.cache.find((c) => c.isTextBased() && /(^|[^a-z])mod-chat$/i.test(c.name));
  if (!ch?.isTextBased()) return 0;
  const seen = entries.findIndex((e) => e.id === getSetting(guild.id, 'changelog_seen'));
  // Never posted before (or the marker is gone): only the newest, not the whole history.
  const fresh = seen === -1 ? entries.slice(-1) : entries.slice(seen + 1);
  let sent = 0;
  for (const e of fresh) {
    await ch.send({ embeds: [embed('frost', e.changes.map((c) => `• ${c}`).join('\n'), `🛠️ ${e.title}`)], allowedMentions: { parse: [] } });
    await setSetting(guild.id, 'changelog_seen', e.id);
    sent++;
  }
  return sent;
}
