// What changed, newest LAST. Add an entry with every update; the bot posts new ones on start.
// `id` must be unique and never change. This file is in the repo: keep private details out.
export const CHANGELOG = [
  {
    id: '2026-12-24',
    title: 'Spam traps and a changelog',
    changes: [
      'Trap channel: anyone below mod who posts in it is timed out (`set trap_channel #channel`).',
      'Hacked-account detector: the same link or file sent to 3 channels in 30s means a timeout and cleanup (`set hackguard on/off`).',
      'Fixed `help` not opening for mods.',
      'Fixed `mirror sync` failing with a rate limit error.',
      'Updates to the bot are now posted here.',
    ],
  },
  {
    id: '2026-12-24-bots',
    title: 'Watchlist cleanup',
    changes: ['The watchlist now skips bots, and drops any already on it.'],
  },
];
