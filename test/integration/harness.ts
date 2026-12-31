/// <reference types="node" />
// The bundled Worker in Miniflare (real Workers runtime, local R2), with every outbound call answered here.
// Nothing leaves the machine: Telegram, the cells and the monitor are stand-ins that keep what they were sent.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { convertV4MiniflareOptions, Miniflare, Response } from 'miniflare';

export const OWNER = 1001;
export const ORIGIN = 'https://checkin.test';

export interface Sent { method: string; url: URL; headers: Record<string, string>; body: any }

export async function startWorker(options: { cellStatus?: (url: URL) => number | undefined } = {}) {
  const out = mkdtempSync(join(tmpdir(), 'checkin-bundle-'));
  execFileSync('npx', ['wrangler', 'deploy', '--dry-run', '--outdir', out], {
    stdio: 'pipe',
    env: { ...process.env, WRANGLER_SEND_METRICS: 'false' },
  });
  const sent: Sent[] = [];
  const rows: unknown[] = [];
  const mf = new Miniflare(convertV4MiniflareOptions({
    modules: true,
    script: readFileSync(join(out, 'worker.js'), 'utf8'),
    compatibilityDate: '2026-10-01',
    compatibilityFlags: ['nodejs_als'],
    r2Buckets: ['HEALTH_RAW'],
    bindings: {
      TELEGRAM_BOT_TOKEN: 'bot-token',
      TELEGRAM_CHAT_ID: String(OWNER),
      TELEGRAM_WEBHOOK_SECRET: 'hook-secret',
      EMPIRE_CHECKIN_TOKEN: 'cell-token',
      APPLE_HEALTH_TOKEN: 'apple-token',
      APPLE_HEALTH_RECEIPT_TOKEN: 'receipt-token',
      HEARTBEAT_TOKEN: 'heartbeat-token',
      DASHBOARD_SECRET: 'dash-secret',
      HEALTH_ORIGIN: 'https://health.test',
      TIME_ORIGIN: 'https://time.test',
      DIARY_ORIGIN: 'https://diary.test',
      MONITOR_ORIGIN: 'https://monitor.test',
      PUBLIC_ORIGIN: ORIGIN,
    },
    outboundService: async (request) => {
      const url = new URL(request.url);
      const text = await request.text();
      const body = text ? JSON.parse(text) : null;
      sent.push({ method: request.method, url, headers: Object.fromEntries(request.headers), body });
      if (url.hostname === 'api.telegram.org') {
        const info = { url: `${ORIGIN}/telegram`, pending_update_count: 0 };
        return Response.json({ ok: true, result: url.pathname.endsWith('/getWebhookInfo') ? info : {} });
      }
      if (url.hostname === 'monitor.test') return Response.json({ recorded: true });
      const status = options.cellStatus?.(url) ?? (request.method === 'POST' ? 201 : 200);
      if (status >= 300) return new Response('no', { status });
      if (url.pathname === '/v1/health-metrics') {
        if (request.method === 'GET') return Response.json({ items: rows });
        rows.push(body);
      }
      return Response.json({}, { status });
    },
  }));
  await mf.ready;
  const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
    mf.dispatchFetch(`${ORIGIN}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
    });
  return {
    mf,
    sent,
    post,
    to: (host: string) => sent.filter((s) => s.url.hostname === host),
    messages: () => sent.filter((s) => s.url.pathname.endsWith('/sendMessage')).map((s) => s.body.text as string),
    telegram(text: string, messageId: number) {
      const message = {
        message_id: messageId,
        date: Math.floor(Date.now() / 1000),
        text,
        chat: { id: OWNER, type: 'private' },
        from: { id: OWNER },
      };
      return post('/telegram', { update_id: messageId, message }, { 'x-telegram-bot-api-secret-token': 'hook-secret' });
    },
    async stop() {
      await mf.dispose();
      rmSync(out, { recursive: true, force: true });
    },
  };
}

/** Yesterday in Bangkok, the day the iOS Shortcut sends. */
export const yesterday = () => new Date(Date.now() + 7 * 3_600_000 - 86_400_000).toISOString().slice(0, 10);

/** Waits for the work the Worker does after it has answered (ctx.waitUntil). */
export async function until(done: () => boolean, ms = 5_000) {
  const end = Date.now() + ms;
  while (!done()) {
    if (Date.now() > end) throw new Error('the Worker did not finish in time');
    await new Promise((r) => setTimeout(r, 20));
  }
}
