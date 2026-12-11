import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseSampleBatch, sampleKey } from '../src/apple-samples';
import worker, { type Env } from '../src/worker';

const BATCH = 'a'.repeat(64);
const sample = { uuid: 'U1', start: '2026-12-08T10:00:00+07:00', end: '2026-12-08T10:01:00+07:00', value: 72, unit: 'count/min' };

type Put = { key: string; value: string; opts: R2PutOptions };
let puts: Put[];
let calls: string[];
const bucket = { put: async (key: string, value: string, opts: R2PutOptions) => { puts.push({ key, value, opts }); return null; } } as unknown as R2Bucket;
const env: Env = {
  TELEGRAM_BOT_TOKEN: 'bot-token', TELEGRAM_CHAT_ID: '1001', TELEGRAM_WEBHOOK_SECRET: 'hook-secret',
  EMPIRE_CHECKIN_TOKEN: 'cell-token', APPLE_HEALTH_TOKEN: 'phone-secret',
  HEALTH_ORIGIN: 'https://health.test', TIME_ORIGIN: 'https://time.test', DIARY_ORIGIN: 'https://diary.test',
  HEALTH_RAW: bucket,
};
const ctx = { waitUntil: () => {}, passThroughOnException: () => {} } as unknown as ExecutionContext;
const post = (body: unknown, token = 'phone-secret', path = '/apple-health/samples') => new Request(`https://checkin.test${path}`, {
  method: 'POST', headers: { 'content-type': 'application/json', Authorization: `Bearer ${token}` },
  body: typeof body === 'string' ? body : JSON.stringify(body),
});

beforeEach(() => {
  puts = [];
  calls = [];
  vi.stubGlobal('fetch', vi.fn(async (input: string | URL) => { calls.push(String(input)); return new Response('{"id":1}', { status: 201 }); }));
});
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

describe('SPEC-007 raw records', () => {
  it('AC-70 checks the envelope: batch hash, kind, type, items', () => {
    const ok = { batch: BATCH, kind: 'samples', type: 'HKQuantityTypeIdentifierHeartRate', items: [sample] };
    expect(parseSampleBatch(ok)).toEqual(ok);
    expect(parseSampleBatch({ ...ok, kind: 'deleted', items: ['U1', 'U2'] })).toMatchObject({ kind: 'deleted' });
    expect(parseSampleBatch({ ...ok, batch: 'xyz' })).toEqual({ error: 'invalid-batch' });
    expect(parseSampleBatch({ ...ok, kind: 'other' })).toEqual({ error: 'invalid-kind' });
    expect(parseSampleBatch({ ...ok, type: '../etc' })).toEqual({ error: 'invalid-type' });
    expect(parseSampleBatch({ ...ok, items: [] })).toEqual({ error: 'invalid-items' });
    expect(parseSampleBatch({ ...ok, items: [{ value: 1 }] })).toEqual({ error: 'invalid-items' });
    expect(parseSampleBatch({ ...ok, kind: 'deleted', items: [1] })).toEqual({ error: 'invalid-items' });
    expect(parseSampleBatch({ ...ok, items: Array(10_001).fill(sample) })).toEqual({ error: 'invalid-items' });
    expect(parseSampleBatch([])).toEqual({ error: 'invalid-body' });
    expect(sampleKey(ok as never)).toBe(`v1/samples/HKQuantityTypeIdentifierHeartRate/${BATCH}.json`);
  });

  it('AC-71 a good batch is stored once per batch key and answered with the count; the log holds counts only', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const body = { batch: BATCH, kind: 'samples', type: 'HKQuantityTypeIdentifierHeartRate', items: [sample, { ...sample, uuid: 'U2' }] };
    const res = await worker.fetch(post(body), env, ctx);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, stored: 2 });
    expect(puts).toHaveLength(1);
    expect(puts[0].key).toBe(`v1/samples/HKQuantityTypeIdentifierHeartRate/${BATCH}.json`);
    const stored = JSON.parse(puts[0].value);
    expect(stored.items).toEqual(body.items);
    expect(typeof stored.received_at).toBe('string');
    expect(puts[0].opts.customMetadata).toEqual({ count: '2' });
    expect(calls).toHaveLength(0); // no cell write, no Telegram
    const line = JSON.parse(String(log.mock.calls[0][0]));
    expect(line).toEqual({ event: 'apple_samples', kind: 'samples', items: 2, version: 'unknown' });
    log.mockRestore();
  });

  it('AC-72 wrong token 401, bad body 400, too large 413, no bucket 503; nothing stored', async () => {
    const body = { batch: BATCH, kind: 'samples', type: 'HKQuantityTypeIdentifierHeartRate', items: [sample] };
    expect((await worker.fetch(post(body, 'nope'), env, ctx)).status).toBe(401);
    expect((await worker.fetch(post('{', 'phone-secret'), env, ctx)).status).toBe(400);
    expect((await worker.fetch(post({ ...body, batch: 'x' }), env, ctx)).status).toBe(400);
    const big = { ...body, items: [{ uuid: 'U', pad: 'x'.repeat(8 * 1024 * 1024) }] };
    expect((await worker.fetch(post(big), env, ctx)).status).toBe(413);
    expect((await worker.fetch(post(body), { ...env, HEALTH_RAW: undefined }, ctx)).status).toBe(503);
    expect(puts).toHaveLength(0);
  });

  it("AC-73 the app's daily totals: water kept, via ios-app, a reading only for yesterday", async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-09T05:00:00Z')); // 12:00 Bangkok, yesterday = 12-08
    const waits: Promise<unknown>[] = [];
    const c = { ...ctx, waitUntil: (p: Promise<unknown>) => waits.push(p) } as unknown as ExecutionContext;
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});

    const old = await worker.fetch(post({ date: '2026-12-01', via: 'ios-app', metrics: { steps: 100, water: 1.5 } }, 'phone-secret', '/apple-health'), env, c);
    expect(old.status).toBe(200);
    expect(((await old.json()) as { written: string[] }).written).toEqual(['steps', 'water']);
    const writes = (vi.mocked(fetch).mock.calls as [string, RequestInit][]).filter(([u]) => u.startsWith('https://health.test'));
    const water = writes.map(([, i]) => JSON.parse(String(i.body))).find((b) => b.metric_type === 'water');
    expect(water).toMatchObject({ value: 1.5, unit: 'L' });
    expect(JSON.parse(water.metadata)).toEqual({ date: '2026-12-01', via: 'ios-app' });
    expect(waits).toHaveLength(0);

    await worker.fetch(post({ date: '2026-12-08', via: 'ios-app', metrics: { steps: 100 } }, 'phone-secret', '/apple-health'), env, c);
    expect(waits).toHaveLength(1);
    await Promise.allSettled(waits);
    log.mockRestore();
  });
});
