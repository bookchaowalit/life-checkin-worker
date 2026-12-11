import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildSeries, dashboard, dashboardToken, LINK_TTL_S, verifyToken } from '../src/dashboard';
import type { Row } from '../src/health-summary';
import worker, { type Env } from '../src/worker';

const SECRET = 'dash-secret';
const env: Env = {
  TELEGRAM_BOT_TOKEN: 'bot-token',
  TELEGRAM_CHAT_ID: '1001',
  TELEGRAM_WEBHOOK_SECRET: 'hook-secret',
  EMPIRE_CHECKIN_TOKEN: 'cell-token',
  HEALTH_ORIGIN: 'https://health.test',
  TIME_ORIGIN: 'https://time.test',
  DIARY_ORIGIN: 'https://diary.test',
  PUBLIC_ORIGIN: 'https://checkin.test',
  DASHBOARD_SECRET: SECRET,
};

// 2026-12-09 12:00 Bangkok
const NOW = new Date('2026-12-09T05:00:00Z');
const row = (metric: string, value: number, date: string, source = 'apple-health'): Row => ({
  metric_type: metric, value, source, recorded_at: `${date}T23:59:00+07:00`, metadata: JSON.stringify({ date }),
});
const ROWS: Row[] = [
  row('hrv', 40, '2026-12-05'), row('hrv', 50, '2026-12-06'), row('hrv', 44, '2026-12-07'), row('hrv', 30, '2026-12-08'),
  row('sleep_hours', 7, '2026-12-08'), row('sleep_hours', 5, '2026-12-08', 'telegram-checkin'),
  row('steps', 0, '2026-12-08'), row('hrv', 99, '2026-10-01'), row('unknown_metric', 5, '2026-12-08'),
];

type Call = { url: string; init: RequestInit };
let calls: Call[];
let respond: (url: string) => Response;
beforeEach(() => {
  calls = [];
  respond = (url) => url.startsWith('https://health.test')
    ? new Response(JSON.stringify({ items: ROWS }), { headers: { 'content-type': 'application/json' } })
    : new Response('{"ok":true}');
  vi.stubGlobal('fetch', vi.fn(async (input: string | URL, init: RequestInit = {}) => {
    calls.push({ url: String(input), init });
    return respond(String(input));
  }));
});
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

const ctx = { waitUntil: () => {}, passThroughOnException: () => {} } as unknown as ExecutionContext;

describe('SPEC-006 dashboard', () => {
  it('AC-60 a link is signed, lasts 24 h and cannot be altered', async () => {
    const t = await dashboardToken(SECRET, NOW.getTime());
    expect(await verifyToken(SECRET, t, NOW.getTime())).toBe(true);
    expect(await verifyToken(SECRET, t, NOW.getTime() + (LINK_TTL_S - 1) * 1000)).toBe(true);
    expect(await verifyToken(SECRET, t, NOW.getTime() + LINK_TTL_S * 1000)).toBe(false); // expired
    expect(await verifyToken('other-secret', t, NOW.getTime())).toBe(false);
    const [exp, sig] = t.split('.');
    expect(await verifyToken(SECRET, `${Number(exp) + 3600}.${sig}`, NOW.getTime())).toBe(false); // later expiry
    expect(await verifyToken(SECRET, `${exp}.${sig.slice(0, -2)}${sig.at(-2) === 'A' ? 'B' : 'A'}${sig.at(-1)}`, NOW.getTime())).toBe(false);
    expect(await verifyToken(undefined, t, NOW.getTime())).toBe(false);
    expect(await verifyToken(SECRET, null, NOW.getTime())).toBe(false);
    expect(await verifyToken(SECRET, 'junk', NOW.getTime())).toBe(false);
  });

  it('AC-61 one series per metric over the range; device beats check-in; zeros and old days dropped', () => {
    const s = buildSeries(ROWS, '2026-12-09', 30);
    expect(s.map((x) => x.metric)).toEqual(['sleep_hours', 'hrv']);
    const hrv = s[1];
    expect(hrv.points).toHaveLength(30);
    expect(hrv.points[0].date).toBe('2026-11-10');
    expect(hrv.points[29]).toEqual({ date: '2026-12-09', value: null });
    expect(hrv.latest).toEqual({ date: '2026-12-08', value: 30 });
    // Normal = the values before the latest one: 40, 50, 44.
    expect(hrv.mean).toBeCloseTo(44.67, 2);
    expect(hrv.sd).toBeCloseTo(5.03, 2);
    expect(hrv.n).toBe(3);
    expect(s[0].latest).toEqual({ date: '2026-12-08', value: 7 });
    expect(s[0].mean).toBeNull();
  });

  it('AC-62 a bad or missing link gets 403 and no cell read', async () => {
    for (const q of ['', '?t=junk', `?t=${await dashboardToken('other', NOW.getTime())}`]) {
      const res = await worker.fetch(new Request(`https://checkin.test/dashboard${q}`), env, ctx);
      expect(res.status).toBe(403);
      expect(await res.text()).toContain('/dashboard');
    }
    expect(calls).toHaveLength(0);
    const off = await worker.fetch(new Request(`https://checkin.test/dashboard?t=${await dashboardToken(SECRET, Date.now())}`), { ...env, DASHBOARD_SECRET: undefined }, ctx);
    expect(off.status).toBe(403);
  });

  it('AC-63 a good link reads the cell with the check-in token and draws every metric, private and uncached', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const url = new URL(`https://checkin.test/dashboard?t=${await dashboardToken(SECRET, NOW.getTime())}`);
    const result = await dashboard(env, url, NOW);
    expect(result.status).toBe('ok');
    expect(result.metrics).toBe(2);
    const res = result.response;
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toContain('no-store');
    expect(res.headers.get('x-robots-tag')).toContain('noindex');
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');
    const csp = res.headers.get('content-security-policy') ?? '';
    expect(csp).toContain("default-src 'none'");
    const html = await res.text();
    const nonce = /script-src 'nonce-([a-f0-9]+)'/.exec(csp)?.[1];
    expect(html).toContain(`<script nonce="${nonce}">`);
    expect(html).toContain('HRV');
    expect(html).toContain('การนอน');
    expect(html).toContain('ต่ำกว่าปกติ 33%');
    expect(html).toContain('ตารางตัวเลข');
    expect(html.match(/<svg /g)).toHaveLength(2);
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toContain('/v1/health-metrics');
    expect((calls[0].init.headers as Record<string, string>).Authorization).toBe('Bearer cell-token');
    log.mockRestore();
  });

  it('AC-64 the range is 30 or 90 days; anything else is 30', async () => {
    const t = await dashboardToken(SECRET, NOW.getTime());
    const points = async (d: string) => {
      const html = await (await dashboard(env, new URL(`https://checkin.test/dashboard?t=${t}&d=${d}`), NOW)).response.text();
      return JSON.parse(/data-pts="([^"]*)"/.exec(html)![1].replace(/&#34;/g, '"').replace(/&#39;/g, "'")).length;
    };
    expect(await points('90')).toBe(90);
    expect(await points('30')).toBe(30);
    expect(await points('365')).toBe(30);
  });

  it('AC-65 an unreadable cell gives 502; the log line has no values', async () => {
    respond = () => new Response('no', { status: 503 });
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const res = await worker.fetch(new Request(`https://checkin.test/dashboard?t=${await dashboardToken(SECRET, Date.now())}`), env, ctx);
    expect(res.status).toBe(502);
    respond = (url) => url.startsWith('https://health.test') ? new Response(JSON.stringify({ items: ROWS })) : new Response('{}');
    await worker.fetch(new Request(`https://checkin.test/dashboard?t=${await dashboardToken(SECRET, Date.now())}`), env, ctx);
    const lines = log.mock.calls.map((c) => JSON.parse(String(c[0])));
    expect(lines.map((l) => [l.event, l.status])).toEqual([['dashboard', 'unreadable'], ['dashboard', 'ok']]);
    expect(Object.keys(lines[1]).sort()).toEqual(['event', 'metrics', 'rows', 'status', 'version']);
    log.mockRestore();
  });

  it('AC-66 /dashboard in the chat answers with a working link; the AI summary carries one too', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const msg = (text: string) => new Request('https://checkin.test/telegram', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'X-Telegram-Bot-Api-Secret-Token': 'hook-secret' },
      body: JSON.stringify({ update_id: 1, message: { message_id: 5, date: 1796792400, text, chat: { id: 1001, type: 'private' }, from: { id: 1001 } } }),
    });
    await worker.fetch(msg('/dashboard'), env, ctx);
    const sent = JSON.parse(String(calls.at(-1)!.init.body));
    expect(sent.disable_web_page_preview).toBe(true);
    const link = /https:\/\/checkin\.test\/dashboard\?t=\S+/.exec(sent.text)![0];
    expect((await worker.fetch(new Request(link), env, ctx)).status).toBe(200);

    calls = [];
    await worker.fetch(msg('/dashboard'), { ...env, DASHBOARD_SECRET: undefined }, ctx);
    expect(JSON.parse(String(calls.at(-1)!.init.body)).text).toBe('ยังไม่ได้ตั้งค่า dashboard');

    calls = [];
    const waits: Promise<unknown>[] = [];
    await worker.fetch(msg('/health'), env, { ...ctx, waitUntil: (p: Promise<unknown>) => waits.push(p) } as unknown as ExecutionContext);
    await Promise.all(waits);
    const summary = JSON.parse(String(calls.filter((c) => c.url.startsWith('https://api.telegram.org')).at(-1)!.init.body)).text as string;
    expect(summary).toMatch(/📊 กราฟย้อนหลัง \(ใช้ได้ 24 ชม\.\):\nhttps:\/\/checkin\.test\/dashboard\?t=\S+$/);
    log.mockRestore();
  });
});
