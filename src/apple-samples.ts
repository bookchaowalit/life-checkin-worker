// SPEC-007: raw Apple Health records from the owner's collector app, archived as they are in the private
// R2 bucket `health-raw`. The Worker checks the envelope only; the records are kept for later use.

export interface SampleBatch {
  batch: string; // 64 hex: the app's SHA-256 over the record UUIDs, so a resend lands on the same object
  kind: 'samples' | 'deleted';
  type: string; // HealthKit type identifier
  items: unknown[];
}

export const MAX_SAMPLE_BYTES = 8 * 1024 * 1024;
export const MAX_ITEMS = 10_000;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

export function parseSampleBatch(body: unknown): SampleBatch | { error: string } {
  if (!isObject(body)) return { error: 'invalid-body' };
  const { batch, kind, type, items } = body;
  if (typeof batch !== 'string' || !/^[a-f0-9]{64}$/.test(batch)) return { error: 'invalid-batch' };
  if (kind !== 'samples' && kind !== 'deleted') return { error: 'invalid-kind' };
  if (typeof type !== 'string' || !/^[A-Za-z][A-Za-z0-9_.]{0,99}$/.test(type)) return { error: 'invalid-type' };
  if (!Array.isArray(items) || !items.length || items.length > MAX_ITEMS) return { error: 'invalid-items' };
  if (kind === 'samples' && !items.every((i) => isObject(i) && typeof i.uuid === 'string')) return { error: 'invalid-items' };
  if (kind === 'deleted' && !items.every((i) => typeof i === 'string')) return { error: 'invalid-items' };
  return { batch, kind, type, items };
}

/** `v1/<kind>/<type>/<batch>.json`: one object per batch, the same key for the same records. */
export const sampleKey = (b: SampleBatch) => `v1/${b.kind}/${b.type}/${b.batch}.json`;
