import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { bangkokYesterday, buildDigest, healthSummary, plainSummary, rowDate, SYSTEM_PROMPT, type Row } from '../src/health-summary';
import worker, { type Env } from '../src/worker';

const env: Env = {
  TELEGRAM_BOT_TOKEN: 'bot-token',
  TELEGRAM_CHAT_ID: '1001',
  TELEGRAM_WEBHOOK_SECRET: 'hook-secret',
  EMPIRE_CHECKIN_TOKEN: 'cell-token',
  APPLE_HEALTH_TOKEN: 'phone-secret',
  HEALTH_ORIGIN: 'https://health.test',
  TIME_ORIGIN: 'https://time.test',
  DIARY_ORIGIN: 'https://diary.test',
  AI_API_KEY: 'ai-key',
  AI_BASE_URL: 'https://ai.test/v1/',
  AI_MODEL: 'test-model',
};

const DATE = '2026-12-06';
const apple = (metric: string, value: number | string, date: string, extra: Partial<Row> = {}): Row => ({
  metric_type: metric, value, source: 'apple-health', recorded_at: `${date}T23:59:00+07:00`,
  metadata: JSON.stringify({ date, via: 'ios-shortcut' }), ...extra,
});

/** 30 days before DATE: hrv 50 on even days, 40 on odd days; sleep 7 h every day. */
function history(): Row[] {
  const rows: Row[] = [];
  for (let i = 1; i <= 30; i++) {
    const d = new Date(`${DATE}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() - i);
    const day = d.toISOString().slice(0, 10);
    rows.push(apple('hrv', i % 2 ? 40 : 50, day), apple('sleep_hours', 7, day));
  }
  rows.push(apple('hrv', 30, DATE), apple('sleep_hours', '5.5', DATE), apple('steps', 3264, DATE));
  return rows;
}

describe('digest', () => {
  it('AC-40 finds the day of a row from its metadata, else Bangkok time', () => {
    expect(rowDate(apple('steps', 1, '2026-12-01'))).toBe('2026-12-01');
    expect(rowDate({ metric_type: 'weight', value: 70, recorded_at: '2026-12-01T14:00:00Z', metadata: { checkin_date: '2026-11-30' } })).toBe('2026-11-30');
    // 18:00 UTC is 01:00 the next day in Bangkok.
    expect(rowDate({ metric_type: 'weight', value: 70, recorded_at: '2026-12-01T18:00:00Z', metadata: 'not json' })).toBe('2026-12-02');
    expect(rowDate({ metric_type: 'weight', value: 70, recorded_at: 'nonsense' })).toBeNull();
    expect(bangkokYesterday(new Date('2026-12-07T01:00:00Z'))).toBe('2026-12-06'); // 08:00 Bangkok
    expect(bangkokYesterday(new Date('2026-12-06T17:30:00Z'))).toBe('2026-12-06'); // 00:30 Bangkok on 12-07
  });

  it('AC-41 compares the day with the 7 and 30 days before it', () => {
    const d = buildDigest(history(), DATE);
    expect(d.date).toBe(DATE);
    expect(d.metrics.map((m) => m.metric)).toEqual(['sleep_hours', 'hrv', 'steps']);
    const hrv = d.metrics[1];
    expect(hrv).toMatchObject({ value: 30, mean30: 45, days30: 30, label: 'HRV', unit: 'ms' });
    // The 7 days before 12-06 are 11-29 (i=7, odd: 40) … 12-05 (i=1, odd: 40).
    expect(hrv.last7).toEqual([40, 50, 40, 50, 40, 50, 40]);
    expect(hrv.avg7).toBe(44.3);
    expect(hrv.sd30).toBeCloseTo(5.09, 2);
    expect(d.metrics[0]).toMatchObject({ value: 5.5, avg7: 7, mean30: 7, sd30: 0 });
    expect(d.metrics[2]).toMatchObject({ value: 3264, avg7: null, mean30: null, sd30: null, days30: 0 });
  });

  it('AC-41 prefers the device over the typed check-in and the newer row within a source', () => {
    const rows: Row[] = [
      { metric_type: 'sleep_hours', value: 8, source: 'telegram-checkin', recorded_at: `${DATE}T21:30:00+07:00`, metadata: JSON.stringify({ checkin_date: DATE }) },
      apple('sleep_hours', 6.5, DATE, { updated_at: '2026-12-07T01:00:00Z' }),
      apple('sleep_hours', 6.9, DATE, { updated_at: '2026-12-07T02:00:00Z' }),
      { metric_type: 'weight', value: 71, source: 'telegram-checkin', recorded_at: `${DATE}T21:30:00+07:00`, metadata: JSON.stringify({ checkin_date: DATE }) },
    ];
    const d = buildDigest(rows, DATE);
    expect(d.metrics.map((m) => [m.metric, m.value])).toEqual([['sleep_hours', 6.9], ['weight', 71]]);
  });

  it('AC-41 skips zeros, unknown metrics, rows after the day and rows older than 30 days', () => {
    const rows = [
      apple('steps', 0, DATE), apple('mood', 4, DATE), apple('hrv', 'x', DATE),
      apple('hrv', 55, '2026-12-07'), apple('hrv', 60, '2026-11-05'), apple('hrv', 44, '2026-11-06'),
    ];
    const d = buildDigest(rows, DATE);
    expect(d.metrics).toHaveLength(1);
    expect(d.metrics[0]).toMatchObject({ metric: 'hrv', value: null, mean30: 44, days30: 1 });
  });

  it('AC-42 the plain reading shows each value against its 7-day average', () => {
    expect(plainSummary(buildDigest(history(), DATE))).toBe([
      '• การนอน 5.5 ชม. (เฉลี่ย 7 วัน 7, -21%)',
      '• HRV 30 ms (เฉลี่ย 7 วัน 44.3, -32%)',
      '• ก้าวเดิน 3,264 ก้าว',
    ].join('\n'));
  });
});

type Call = { url: string; init: RequestInit };
let calls: Call[];
let cell: () => Response;
let ai: () => Response;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-07T01:00:00Z')); // 08:00 Bangkok
  calls = [];
  cell = () => new Response(JSON.stringify({ items: history() }), { status: 200 });
  ai = () => new Response(JSON.stringify({ choices: [{ message: { content: '**ภาพรวม** นอนน้อย HRV ต่ำ' } }] }), { status: 200 });
  vi.stubGlobal('fetch', vi.fn(async (input: string | URL, init: RequestInit = {}) => {
    const url = String(input);
    calls.push({ url, init });
    if (url.startsWith('https://health.test/v1/health-metrics?')) return cell();
    if (url.startsWith('https://ai.test/')) return ai();
    if (url.startsWith('https://api.telegram.org')) return new Response('{"ok":true}', { status: 200 });
    return new Response('{"id":1}', { status: 201 });
  }));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const at = (prefix: string) => calls.filter((c) => c.url.startsWith(prefix));
const telegramTexts = () => at('https://api.telegram.org').map((c) => String(JSON.parse(String(c.init.body)).text));

describe('summary', () => {
  it('AC-43 reads the cell with the check-in token and asks the AI with the digest', async () => {
    const r = await healthSummary(env, DATE, 'H');
    const [read] = at('https://health.test/');
    expect(read.url).toBe('https://health.test/v1/health-metrics?order=desc&limit=1000');
    expect((read.init.headers as Record<string, string>).Authorization).toBe('Bearer cell-token');
    const [call] = at('https://ai.test/');
    expect(call.url).toBe('https://ai.test/v1/chat/completions');
    expect((call.init.headers as Record<string, string>).Authorization).toBe('Bearer ai-key');
    const body = JSON.parse(String(call.init.body));
    expect(body.model).toBe('test-model');
    expect(body).not.toHaveProperty('reasoning_effort');
    expect(body.messages[0]).toEqual({ role: 'system', content: SYSTEM_PROMPT });
    expect(JSON.parse(body.messages[1].content)).toEqual(buildDigest(history(), DATE));
    // Markdown bold is removed: Telegram gets plain text.
    expect(r).toEqual({ text: 'H\n\nภาพรวม นอนน้อย HRV ต่ำ', rows: 63, metrics: 3, ai: 200, aiUsed: true });
  });

  it('AC-44 falls back to the plain reading when the AI is missing or fails', async () => {
    const plain = plainSummary(buildDigest(history(), DATE));
    const noKey = await healthSummary({ ...env, AI_API_KEY: undefined }, DATE, 'H');
    expect(noKey).toMatchObject({ ai: -1, aiUsed: false });
    expect(noKey.text).toBe(`H\n\n${plain}\n\n(AI สรุปไม่ได้ครั้งนี้ จึงส่งตัวเลขอย่างเดียว)`);
    expect(at('https://ai.test/')).toHaveLength(0);

    ai = () => new Response('{"error":"bad key"}', { status: 401 });
    expect(await healthSummary(env, DATE, 'H')).toMatchObject({ ai: 401, aiUsed: false });
    ai = () => new Response('{"choices":[]}', { status: 200 });
    expect(await healthSummary(env, DATE, 'H')).toMatchObject({ ai: 0, aiUsed: false });
    ai = () => { throw new TypeError('network'); };
    const down = await healthSummary(env, DATE, 'H');
    expect(down).toMatchObject({ ai: 0, aiUsed: false });
    expect(down.text).toContain(plain);
  });

  it('AC-43 sends reasoning_effort only when it is set', async () => {
    await healthSummary({ ...env, AI_REASONING_EFFORT: 'minimal' }, DATE, 'H');
    expect(JSON.parse(String(at('https://ai.test/')[0].init.body)).reasoning_effort).toBe('minimal');
  });

  it('AC-44 uses the OpenAI defaults when only the key is set', async () => {
    await healthSummary({ ...env, AI_BASE_URL: undefined, AI_MODEL: undefined }, DATE, 'H');
    const [call] = at('https://api.openai.com/');
    expect(call.url).toBe('https://api.openai.com/v1/chat/completions');
    expect(JSON.parse(String(call.init.body)).model).toBe('gpt-5-mini');
  });

  it('AC-45 says so when the cell cannot be read or the day has no values', async () => {
    cell = () => new Response('{}', { status: 503 });
    const down = await healthSummary(env, DATE, 'H');
    expect(down).toMatchObject({ rows: -1, metrics: 0, aiUsed: false });
    expect(down.text).toContain('อ่านข้อมูลจาก health cell ไม่ได้');
    cell = () => new Response(JSON.stringify({ items: [apple('hrv', 40, '2026-12-01')] }), { status: 200 });
    expect((await healthSummary(env, DATE, 'H')).text).toBe('H\n\nยังไม่มีค่าของวันนี้ในระบบ');
    expect(at('https://ai.test/')).toHaveLength(0);
  });
});

describe('worker', () => {
  let pending: Promise<unknown>[];
  const ctx = () => ({ waitUntil: (p: Promise<unknown>) => { pending.push(p); }, passThroughOnException: () => {} }) as unknown as ExecutionContext;
  beforeEach(() => { pending = []; });

  const shortcut = (metrics: Record<string, unknown>) => new Request('https://checkin.test/apple-health', {
    method: 'POST',
    headers: { Authorization: 'Bearer phone-secret', 'content-type': 'application/json' },
    body: JSON.stringify({ date: DATE, metrics }),
  });
  const telegram = (text: string) => new Request('https://checkin.test/telegram', {
    method: 'POST',
    headers: { 'X-Telegram-Bot-Api-Secret-Token': 'hook-secret', 'content-type': 'application/json' },
    body: JSON.stringify({ update_id: 1, message: { message_id: 5, date: Date.parse('2026-12-07T01:00:00Z') / 1000, text, chat: { id: 1001, type: 'private' }, from: { id: 1001 } } }),
  });

  it('AC-46 a stored Apple Health day sends the summary to Telegram after the answer', async () => {
    const res = await worker.fetch(shortcut({ steps: 3264, hrv: 30 }), env, ctx());
    expect(res.status).toBe(200);
    expect(pending).toHaveLength(1);
    await Promise.all(pending);
    expect(telegramTexts()).toEqual(['🩺 สรุปสุขภาพ · อาทิตย์ 6 ธ.ค.\n\nภาพรวม นอนน้อย HRV ต่ำ']);
  });

  it('AC-46 nothing stored, no summary', async () => {
    const res = await worker.fetch(shortcut({ mood: 3 }), env, ctx());
    expect(res.status).toBe(422);
    expect(pending).toHaveLength(0);
  });

  it('AC-47 /health sends yesterday, or the date given', async () => {
    await worker.fetch(telegram('/health'), env, ctx());
    await worker.fetch(telegram('/health@book_noti_bot 2026-12-05'), env, ctx());
    await worker.fetch(telegram('/health bogus'), env, ctx());
    await Promise.all(pending);
    const texts = telegramTexts();
    expect(texts.map((t) => t.split('\n')[0])).toEqual([
      '🩺 สรุปสุขภาพ · อาทิตย์ 6 ธ.ค.',
      '🩺 สรุปสุขภาพ · เสาร์ 5 ธ.ค.',
      '🩺 สรุปสุขภาพ · อาทิตย์ 6 ธ.ค.',
    ]);
  });

  it('AC-48 logs counts and status codes only', async () => {
    const lines: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => { lines.push(a.map(String).join(' ')); });
    await worker.fetch(telegram('/health'), env, ctx());
    await Promise.all(pending);
    expect(lines.map((l) => JSON.parse(l))).toEqual([
      { event: 'health_summary', trigger: 'command', rows: 63, metrics: 3, ai: 200, ai_used: true, sent: true, version: 'unknown' },
    ]);
    for (const s of ['3264', '5.5', 'HRV', 'ai-key', 'cell-token', DATE]) expect(lines.join('\n')).not.toContain(s);
  });
});
