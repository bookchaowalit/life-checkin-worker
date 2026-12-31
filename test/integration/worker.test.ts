import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { startWorker, until, yesterday } from './harness';

let w: Awaited<ReturnType<typeof startWorker>>;
beforeAll(async () => {
  // The time cell is down; the others accept.
  w = await startWorker({ cellStatus: (url) => (url.hostname === 'time.test' ? 500 : undefined) });
}, 60_000);
afterAll(() => w?.stop());
beforeEach(() => void w.sent.splice(0));

const apple = { authorization: 'Bearer apple-token' };

describe('the bundled Worker in the Workers runtime', () => {
  it('writes a check-in to each cell and tells the owner which write failed', async () => {
    const res = await w.telegram('นอน 7\nน้ำ 2\nงาน ERP 2\nบันทึก วันนี้ดี', 41);
    expect(res.status).toBe(200);
    const writes = w.sent.filter((s) => s.method === 'POST' && s.url.hostname.endsWith('.test'));
    expect(writes.map((s) => s.url.pathname).sort()).toEqual([
      '/v1/health-metrics', '/v1/health-metrics', '/v1/journal-entries', '/v1/time-logs',
    ]);
    expect(new Set(writes.map((s) => s.headers['idempotency-key'])).size).toBe(4);
    for (const s of writes) expect(s.headers.authorization).toBe('Bearer cell-token');
    expect(w.messages()).toHaveLength(1);
    expect(w.messages()[0]).toContain('✅ บันทึกแล้ว');
    expect(w.messages()[0]).toContain('ERP 2 ชม. (HTTP 500)');
  });

  it('stores an Apple Health day, reads it back into the summary and the dashboard the owner is linked to', async () => {
    const res = await w.post('/apple-health', { date: yesterday(), metrics: { steps: 4321, sleep_hours: 6.5 } }, apple);
    expect(res.status).toBe(200);
    await until(() => w.messages().length > 0 && w.to('monitor.test').length > 0);
    expect(w.messages()[0]).toContain('4,321');
    expect(w.to('monitor.test')[0].body).toEqual({ day: yesterday() });

    w.sent.splice(0);
    await w.telegram('/dashboard', 42);
    const link = w.messages()[0].match(/https:\/\/checkin\.test\/dashboard\?\S+/)![0];
    const page = await w.mf.dispatchFetch(link);
    expect(page.status).toBe(200);
    expect(await page.text()).toContain('4,321');
    expect((await w.mf.dispatchFetch(link.slice(0, -2))).status).toBe(403);
  });

  it('keeps a batch of raw samples in R2, and a resend lands on the same object', async () => {
    const batch = { batch: 'a'.repeat(64), kind: 'samples', type: 'HKQuantityTypeIdentifierStepCount', items: [{ uuid: 'u1', value: 3 }] };
    for (let i = 0; i < 2; i++) expect((await w.post('/apple-health/samples', batch, apple)).status).toBe(200);
    const bucket = await w.mf.getR2Bucket('HEALTH_RAW');
    const { objects } = await bucket.list();
    expect(objects.map((o) => o.key)).toEqual([`v1/samples/${batch.type}/${batch.batch}.json`]);
    const stored = (await (await bucket.get(objects[0].key))!.json()) as { items: unknown };
    expect(stored.items).toEqual(batch.items);
  });

  it('runs the evening cron: prompt, webhook check, heartbeat', async () => {
    const worker = await w.mf.getWorker();
    await worker.scheduled({ cron: '30 3,14 * * *', scheduledTime: new Date('2026-12-09T14:30:00Z') });
    await until(() => w.to('monitor.test').length > 0);
    expect(w.messages()[0]).toContain('เช็คอินตอนค่ำ');
    expect(w.to('monitor.test')[0].url.pathname).toBe('/heartbeat/checkin-daily');
    expect(w.to('monitor.test')[0].body).toEqual({ ok: true, failed: [] });
  });
});
