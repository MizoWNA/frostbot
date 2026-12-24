import './env.js';
export const PREFIX = (process.env.PREFIX ?? 'frst').toLowerCase();
export const TOKEN = process.env.DISCORD_TOKEN;
/** The server being protected. */
export const MAIN_GUILD_ID = process.env.MAIN_GUILD_ID;
/** The sister server that holds the 1:1 message mirror (text + media). */
export const MIRROR_GUILD_ID = process.env.MIRROR_GUILD_ID;

/**
 * Per-guild settings (stored in SQLite). These are the defaults;
 * change them in Discord with `frst set <key> <value>`.
 */
export const DEFAULTS = {
  modlog: null,               // channel id for mod/anti-nuke logs
  sanctionlog: null,          // channel for warns, bans and other sanctions (unset = modlog)
  invite: null,               // invite link `vanity` posts while the server has no custom one
  warnboard_channel: null,
  warnboard_message: null,
  warn_flag: '3',             // members with this many warnings (or more) get flagged
  newacct: 'on',              // kick brand-new accounts
  min_age_days: '2',          // accounts younger than this get kicked
  antinuke: 'on',
  antinuke_window: '15',      // seconds
  antinuke_limit: '3',        // destructive actions per window before we punish
  antinuke_punish: 'strip',   // strip (remove all roles) | kick | ban
  mirror: 'on',               // copy messages (incl. media) into the mirror server
  mirror_map_days: '30',
  mirror_mod_role: null,      // main-server role that counts as "mod" (null = role named Moderators); also the mirror's staff-only line
  admin_role: null,           // role that counts as "admin" (null = role named Admins)
  rolepersist: 'off',         // give saved roles back when someone rejoins
  mc_chat_channel: null,      // Minecraft chat bridge channel, #dcmc (set with `frst mc chat #channel`)
  mc_channel: null,           // Matchbox gamemaster voice channel (set with `frst mc here`)
  hof_channel: null,          // Hall of fame channel (`frst set hof_channel #channel`)
  hos_channel: null,          // Hall of shame channel
  trap_channel: null,         // posting here (below mod) gets you timed out
  hackguard: 'on',            // same link/file across several channels at once → timeout
  changelog_channel: null,    // bot updates (unset = the channel named mod-chat)
  mc_playtime_roles: null,    // "10:roleId,50:roleId": roles for hours played (set with `frst mc playroles`)
};

export const SETTING_HELP = {
  modlog: 'log channel, every command and event (#channel / off)',
  sanctionlog: 'warns, kicks, bans and timeouts (#channel / off = modlog)',
  invite: 'the invite `vanity` posts while the server has no custom link (link or code / off)',
  hof_channel: 'hall of fame channel for `hof` (off = find the channel named hall-of-fame or hof)',
  hos_channel: 'hall of shame channel for `hos` (off = find the channel named hall-of-shame or hos)',
  trap_channel: 'a channel nobody should post in; posting there is a 24h timeout (#channel / off)',
  hackguard: 'time out accounts that blast one link or file across channels (on/off)',
  changelog_channel: 'where bot updates are posted (#channel / off = #mod-chat)',
  warn_flag: 'flag members once they reach N warnings',
  newacct: 'kick new accounts (on/off)',
  min_age_days: 'minimum account age in days',
  antinuke: 'anti-nuke detection (on/off)',
  antinuke_window: 'detection window in seconds',
  antinuke_limit: 'destructive actions allowed per window',
  antinuke_punish: 'strip / kick / ban',
  mirror: 'mirror messages to the sister server (on/off)',
  mirror_map_days: 'days to keep message id links for edit/delete sync',
  mirror_mod_role: 'main role that counts as mod (@role); staff-only channels above it are hidden in the mirror',
  rolepersist: 'give saved roles back when members rejoin (on/off)',
  admin_role: 'role that counts as admin (@role); it and anything above can use admin commands like botnick',
};
