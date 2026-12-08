// SPEC-005: the 10:30 Apple Health watch (AC-50 to AC-55).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import worker, { type Env } from '../src/worker';
import toml from '../wrangler.toml?raw';

const env: Env = {
  TELEGRAM_BOT_TOKEN: 'bot-token-SENTINEL',
  TELEGRAM_CHAT_ID: '1001',
  TELEGRAM_WEBHOOK_SECRET: 'hook-secret',
  EMPIRE_CHECKIN_TOKEN: 'cell-token',
  HEALTH_ORIGIN: 'https://health.test',
  TIME_ORIGIN: 'https://time.test',
  DIARY_ORIGIN: 'https://diary.test',
  MONITOR_ORIGIN: 'https://monitor.test',
  HEARTBEAT_TOKEN: 'hb-token',
  CF_VERSION_METADATA: { id: 'v-123' },
};

// 10:30 Bangkok on Tuesday 2026-12-08, so "yesterday" is Monday 2026-12-07.
const RUN = Date.parse('2026-12-08T03:30:00Z');
const row = (source: string, date: string, value = 8412) => ({
  metric_type: 'steps', value, unit: 'count', source, recorded_at: `${date}T23:59:00+07:00`,
  metadata: JSON.stringify({ date }), updated_at: `${date}T23:59:00Z`,
});

type Call = { url: string; init: RequestInit };
let calls: Call[];
let logs: Record<string, unknown>[];
let cell: () => Response | Promise<Response>;

beforeEach(() => {
  calls = [];
  logs = [];
  cell = () => Response.json({ items: [row('apple-health', '2026-12-07')] });
  vi.stubGlobal('fetch', vi.fn(async (input: string | URL, init: RequestInit = {}) => {
    const url = String(input);
    calls.push({ url, init });
    if (url.startsWith('https://health.test')) return cell();
    if (url.endsWith('/sendMessage')) return new Response('{"ok":true}', { status: 200 });
    return new Response('{}', { status: 200 });
  }));
  vi.spyOn(console, 'log').mockImplementation((line: unknown) => { logs.push(JSON.parse(String(line)) as Record<string, unknown>); });
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const ctx = { waitUntil: () => {}, passThroughOnException: () => {} } as unknown as ExecutionContext;
const CRON = '30 3,14 * * *';
const watch = (cron = CRON, at = RUN) => worker.scheduled({ cron, scheduledTime: at } as ScheduledController, env, ctx);
const sent = () => calls.filter((c) => c.url.endsWith('/sendMessage')).map((c) => String(JSON.parse(String(c.init.body)).text));

describe('apple health watch', () => {
  it('AC-50 wrangler.toml has one shared cron: the watch at 10:30 and the evening prompt at 21:30 Bangkok', () => {
    expect(toml).toMatch(/crons = \["30 3,14 \* \* \*"\]/);
  });

  it('AC-51 sends nothing when yesterday has Apple Health rows', async () => {
    await watch();
    expect(sent()).toEqual([]);
    const read = calls.filter((c) => c.url.startsWith('https://health.test'));
    expect(read).toHaveLength(1);
    expect(read[0].url).toBe('https://health.test/v1/health-metrics?order=desc&limit=1000');
    expect((read[0].init.headers as Record<string, string>).Authorization).toBe('Bearer cell-token');
  });

  it('AC-52 tells the owner when yesterday has no Apple Health row', async () => {
    // Check-in rows and older Apple Health days do not count.
    cell = () => Response.json({ items: [row('telegram-checkin', '2026-12-07'), row('apple-health', '2026-12-06')] });
    await watch();
    expect(sent()).toHaveLength(1);
    expect(sent()[0]).toContain('ยังไม่ได้รับข้อมูล Apple Health ของจันทร์ 7 ธ.ค.');
    expect(sent()[0]).toContain('ส่ง Apple Health');
  });

  it('AC-53 retries a failed read once, then says it could not check', async () => {
    let n = 0;
    cell = () => { n += 1; return new Response('{}', { status: 503 }); };
    await watch();
    expect(n).toBe(2);
    expect(sent()).toHaveLength(1);
    expect(sent()[0]).toContain('ตรวจไม่ได้');

    n = 0;
    calls = [];
    cell = () => { n += 1; return n === 1 ? Promise.reject(new TypeError('network')) : Response.json({ items: [row('apple-health', '2026-12-07')] }); };
    await watch();
    expect(n).toBe(2);
    expect(sent()).toEqual([]);
  });

  it('AC-54 the watch neither sends the evening prompt nor reports a heartbeat; the evening cron does not read the cell', async () => {
    await watch();
    expect(calls.some((c) => c.url.includes('getWebhookInfo') || c.url.startsWith('https://monitor.test'))).toBe(false);
    calls = [];
    await watch(CRON, Date.parse('2026-12-08T14:30:00Z'));
    expect(calls.some((c) => c.url.startsWith('https://health.test'))).toBe(false);
  });

  it('AC-55 logs the status and row count only', async () => {
    cell = () => Response.json({ items: [row('apple-health', '2026-12-07', 98765)] });
    await watch();
    cell = () => Response.json({ items: [] });
    await watch();
    expect(logs).toEqual([
      { event: 'health_watch', status: 'ok', rows: 1, sent: false, version: 'v-123' },
      { event: 'health_watch', status: 'missing', rows: 0, sent: true, version: 'v-123' },
    ]);
    const out = JSON.stringify(logs);
    for (const s of ['98765', '2026-12-07', 'cell-token', 'bot-token-SENTINEL']) expect(out).not.toContain(s);
  });
});
