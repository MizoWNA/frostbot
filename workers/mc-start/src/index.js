// FrostBot → Nodecraft: start the Minecraft server, or check it, through its share page.
// Nodecraft has no API for this, so a real (Cloudflare-hosted) browser opens the share link and
// presses "Start Server", exactly like a person with the link would.
//
//   GET  /status  → { status, jit_status, address }
//   POST /start   → { started: true } or { started: false, status, reason }
// Both need "Authorization: Bearer <BOT_SECRET>". The share link stays a Worker secret.
import puppeteer from '@cloudflare/puppeteer';

const STATUS = /\/shared\/[^/]+\/status$/;
const START = /\/shared\/[^/]+\/start$/;
const RUNNING = new Set(['online', 'starting', 'restarting']);

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (!env.BOT_SECRET || request.headers.get('authorization') !== `Bearer ${env.BOT_SECRET}`) {
      return Response.json({ error: 'unauthorized' }, { status: 401 });
    }
    const start = url.pathname === '/start' && request.method === 'POST';
    if (!start && url.pathname !== '/status') return Response.json({ error: 'not found' }, { status: 404 });

    let browser;
    try {
      browser = await puppeteer.launch(env.BROWSER);
    } catch (e) {
      // Usually Cloudflare's limit on new browsers per minute: worth a retry shortly.
      return Response.json({ error: `couldn't open a browser (${String(e?.message ?? e).slice(0, 120)}), try again in a minute` }, { status: 503 });
    }
    try {
      const page = await browser.newPage();
      const statusResponse = page.waitForResponse((r) => STATUS.test(new URL(r.url()).pathname), { timeout: 30_000 });
      await page.goto(env.SHARE_URL, { waitUntil: 'domcontentloaded', timeout: 30_000 });
      const data = (await (await statusResponse).json())?.data ?? {};
      const info = { status: data.status ?? 'unknown', jit_status: data.jit_status ?? null, address: data.network ? `${data.network.hostname}.${data.network.domain}` : null };
      if (!start) return Response.json(info);
      if (RUNNING.has(info.status)) return Response.json({ started: false, reason: 'already running', ...info });

      // The button shows once the page has rendered the status.
      const button = await page.waitForFunction(() => [...document.querySelectorAll('button')]
        .find((b) => /start server/i.test(b.innerText) && !b.disabled), { timeout: 20_000 });
      const startResponse = page.waitForResponse((r) => START.test(new URL(r.url()).pathname) && r.request().method() === 'POST', { timeout: 30_000 });
      await button.asElement().click();
      const res = await startResponse;
      const body = await res.json().catch(() => ({}));
      if (!res.ok()) return Response.json({ started: false, reason: body.message ?? `Nodecraft said ${res.status()}`, ...info });
      return Response.json({ started: true, ...info });
    } catch (e) {
      return Response.json({ error: String(e?.message ?? e).slice(0, 300) }, { status: 502 });
    } finally {
      await browser.close().catch(() => {});
    }
  },
};
