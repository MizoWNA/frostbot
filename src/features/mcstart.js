// `frst mc start`: wakes the Minecraft server on Nodecraft. Nodecraft has no API for this, so the
// Cloudflare Worker in workers/mc-start opens the server's share page in a real browser and
// presses "Start Server". Env: MC_START_URL (the Worker's URL) and MC_START_SECRET.
import { mcServerState } from './mcchat.js';

const START_URL = process.env.MC_START_URL?.replace(/\/+$/, '');
const SECRET = process.env.MC_START_SECRET;

export const mcStartConfigured = () => Boolean(START_URL && SECRET);

/** Asks the Worker to press Start. { started, status, reason } or { error }. */
export async function pressStart() {
  try {
    const res = await fetch(`${START_URL}/start`, {
      method: 'POST',
      headers: { authorization: `Bearer ${SECRET}` },
      signal: AbortSignal.timeout(90_000),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) return { error: body.error ?? `the starter answered ${res.status}` };
    return body;
  } catch (e) {
    return { error: e.name === 'TimeoutError' ? 'the starter took too long' : e.message };
  }
}

/** Resolves true once the Frostonia plugin reports the server online, false after `ms`. */
export async function waitForOnline(ms = 6 * 60_000) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (await mcServerState().catch(() => null)) return true;
    await new Promise((r) => setTimeout(r, 10_000));
  }
  return false;
}
