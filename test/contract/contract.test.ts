// What callers and the services this Worker writes to rely on, written down in contracts.json.
// A changed, missing or extra field fails here.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ORIGIN, startWorker, until, yesterday } from '../integration/harness';
import contracts from './contracts.json';

/** The part of JSON Schema that contracts.json uses. */
function errors(schema: any, value: unknown, path = '$'): string[] {
  const kind = value === null ? 'null' : Array.isArray(value) ? 'array' : Number.isInteger(value) ? 'integer' : typeof value;
  const types: string[] | undefined = schema.type && [schema.type].flat();
  if (types && !types.includes(kind) && !(kind === 'integer' && types.includes('number'))) return [`${path} is ${kind}`];
  if ('const' in schema && value !== schema.const) return [`${path} is not ${schema.const}`];
  if (schema.enum && !schema.enum.includes(value)) return [`${path} is not one of ${schema.enum}`];
  if (schema.pattern && !new RegExp(schema.pattern).test(String(value))) return [`${path} does not match ${schema.pattern}`];
  if (kind === 'array') return (value as unknown[]).flatMap((v, i) => errors(schema.items ?? {}, v, `${path}[${i}]`));
  if (kind !== 'object') return [];
  const object = value as Record<string, unknown>;
  return [
    ...(schema.required ?? []).filter((k: string) => !(k in object)).map((k: string) => `${path}.${k} is missing`),
    ...Object.entries(object).flatMap(([k, v]) =>
      schema.properties?.[k] ? errors(schema.properties[k], v, `${path}.${k}`)
        : schema.additionalProperties === false ? [`${path}.${k} is not in the contract`] : []),
  ];
}
const check = (name: keyof typeof contracts, value: unknown) => expect(errors(contracts[name], value), name).toEqual([]);

let w: Awaited<ReturnType<typeof startWorker>>;
beforeAll(async () => {
  w = await startWorker();
}, 60_000);
afterAll(() => w?.stop());

const apple = { authorization: 'Bearer apple-token' };

describe('contract', () => {
  it('GET /health, read by the uptime monitor', async () => {
    check('health', await (await w.mf.dispatchFetch(`${ORIGIN}/health`)).json());
  });

  it('the answers the iOS Shortcut and the collector app read', async () => {
    const day = await w.post('/apple-health', { date: yesterday(), metrics: { steps: 10, hrv: -1, other: 1 } }, apple);
    check('apple-health-answer', await day.json());
    const samples = await w.post('/apple-health/samples', { batch: 'b'.repeat(64), kind: 'deleted', type: 'HKSample', items: ['u1'] }, apple);
    check('samples-answer', await samples.json());
    await until(() => w.messages().length > 0);
  });

  it('the records written to the health, time and diary cells', async () => {
    w.sent.splice(0);
    await w.telegram('นอน 7\nออกกำลัง 30 วิ่ง\nงาน ERP 2\nอารมณ์ 4\nบันทึก ดี', 7);
    for (const [path, name, count] of [
      ['/v1/health-metrics', 'health-metric-write', 2],
      ['/v1/time-logs', 'time-log-write', 1],
      ['/v1/journal-entries', 'journal-entry-write', 1],
    ] as const) {
      const bodies = w.sent.filter((s) => s.method === 'POST' && s.url.pathname === path).map((s) => s.body);
      expect(bodies, path).toHaveLength(count);
      for (const body of bodies) check(name, body);
    }
  });

  it('the heartbeat sent to the monitor', async () => {
    w.sent.splice(0);
    await (await w.mf.getWorker()).scheduled({ cron: '30 3,14 * * *', scheduledTime: new Date('2026-12-09T14:30:00Z') });
    await until(() => w.to('monitor.test').length > 0);
    check('heartbeat', w.to('monitor.test')[0].body);
  });
});
