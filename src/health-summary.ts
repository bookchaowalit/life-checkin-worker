// SPEC-004: an AI reading of the owner's health metrics, sent to Telegram after the Apple Health ingest
// and on /health. Reads ~30 days from the health cell, compares the day with the owner's own baseline,
// and asks an OpenAI-compatible chat API for a Thai summary. Values never reach a log line.

export interface SummaryEnv {
  EMPIRE_CHECKIN_TOKEN: string;
  HEALTH_ORIGIN: string;
  AI_API_KEY?: string;
  AI_BASE_URL?: string;
  AI_MODEL?: string;
  // Sent as reasoning_effort when set. gpt-5-mini at its default effort took ~16 s, past the waitUntil budget; minimal ~9 s.
  AI_REASONING_EFFORT?: string;
}

export interface Row { metric_type: string; value: number | string; unit?: string; source?: string; recorded_at: string; metadata?: string | Record<string, unknown> | null; updated_at?: string }

export interface MetricDigest {
  metric: string;
  label: string;
  unit: string;
  value: number | null; // the target day
  avg7: number | null; // the 7 days before it
  mean30: number | null; // the 30 days before it
  sd30: number | null;
  days30: number; // days with a value in those 30
  last7: (number | null)[]; // oldest first, the 7 days before the target day
}

export interface Digest { date: string; metrics: MetricDigest[] }

export const DEFAULT_AI_BASE_URL = 'https://api.openai.com/v1';
export const DEFAULT_AI_MODEL = 'gpt-5-mini';
// ctx.waitUntil work ends ~30 s after the answer: cell 7 s + AI 17 s + Telegram 5 s stays inside it.
// A slow AI gives the plain fallback instead of nothing.
const CELL_TIMEOUT_MS = 7_000;
const AI_TIMEOUT_MS = 17_000;
const ROW_LIMIT = 1000;
const BASELINE_DAYS = 30;

// Order of the reading; anything else in the cell is ignored.
export const METRICS: Record<string, { label: string; unit: string; digits: number }> = {
  sleep_hours: { label: 'การนอน', unit: 'ชม.', digits: 2 },
  hrv: { label: 'HRV', unit: 'ms', digits: 1 },
  resting_heart_rate: { label: 'ชีพจรขณะพัก', unit: 'bpm', digits: 0 },
  heart_rate_avg: { label: 'ชีพจรเฉลี่ยทั้งวัน', unit: 'bpm', digits: 0 },
  steps: { label: 'ก้าวเดิน', unit: 'ก้าว', digits: 0 },
  walking_distance: { label: 'ระยะเดิน/วิ่ง', unit: 'km', digits: 2 },
  active_energy: { label: 'พลังงานจากการเคลื่อนไหว', unit: 'kcal', digits: 0 },
  exercise_minutes: { label: 'ออกกำลังกาย', unit: 'นาที', digits: 0 },
  weight: { label: 'น้ำหนัก', unit: 'kg', digits: 1 },
  water: { label: 'น้ำดื่ม', unit: 'ลิตร', digits: 1 },
};
// When both sources have a value for the same day, the device wins over the typed check-in.
const SOURCE_RANK: Record<string, number> = { 'apple-health': 2, 'telegram-checkin': 1 };

const round = (n: number, digits: number) => Math.round(n * 10 ** digits) / 10 ** digits;

export function addDays(isoDate: string, days: number): string {
  const d = new Date(`${isoDate}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** Yesterday in Bangkok (UTC+7, no daylight saving). */
export function bangkokYesterday(now: Date): string {
  return addDays(new Date(now.getTime() + 7 * 3_600_000).toISOString().slice(0, 10), -1);
}

/** The day a row belongs to: the date the writer stored, else the Bangkok date of recorded_at. */
export function rowDate(row: Row): string | null {
  let meta: Record<string, unknown> = {};
  if (typeof row.metadata === 'string') {
    try { meta = JSON.parse(row.metadata) ?? {}; } catch { meta = {}; }
  } else if (row.metadata && typeof row.metadata === 'object') meta = row.metadata;
  for (const key of ['date', 'checkin_date']) {
    const v = meta[key];
    if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)) return v;
  }
  const t = Date.parse(row.recorded_at);
  return Number.isNaN(t) ? null : new Date(t + 7 * 3_600_000).toISOString().slice(0, 10);
}

/** One value per metric and day from `from` to `to` (inclusive): the device beats the check-in, then the newest row wins. */
export function dailyValues(rows: Row[], from: string, to: string): Map<string, Map<string, number>> {
  const days = new Map<string, Map<string, { value: number; rank: number; updated: string }>>();
  for (const row of rows) {
    if (!METRICS[row.metric_type]) continue;
    const value = Number(row.value);
    if (!Number.isFinite(value) || value <= 0) continue; // a 0 means "no sample" for every metric here
    const day = rowDate(row);
    if (!day || day < from || day > to) continue;
    const rank = SOURCE_RANK[row.source ?? ''] ?? 0;
    const updated = row.updated_at ?? row.recorded_at;
    const byDay = days.get(row.metric_type) ?? new Map();
    const prev = byDay.get(day);
    if (!prev || rank > prev.rank || (rank === prev.rank && updated > prev.updated)) byDay.set(day, { value, rank, updated });
    days.set(row.metric_type, byDay);
  }
  return new Map([...days].map(([metric, byDay]) => [metric, new Map([...byDay].map(([day, v]) => [day, v.value]))]));
}

/** Per metric: the target day's value against the owner's own last 7 and 30 days. */
export function buildDigest(rows: Row[], date: string): Digest {
  const days = dailyValues(rows, addDays(date, -BASELINE_DAYS), date);

  const metrics: MetricDigest[] = [];
  for (const [metric, info] of Object.entries(METRICS)) {
    const byDay = days.get(metric);
    if (!byDay) continue;
    const at = (d: string) => byDay.get(d) ?? null;
    const prior30 = Array.from({ length: BASELINE_DAYS }, (_, i) => at(addDays(date, i - BASELINE_DAYS))).filter((v): v is number => v !== null);
    const last7 = Array.from({ length: 7 }, (_, i) => at(addDays(date, i - 7)));
    const prior7 = last7.filter((v): v is number => v !== null);
    const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
    const mean30 = mean(prior30);
    const sd30 = mean30 !== null && prior30.length >= 3
      ? Math.sqrt(prior30.reduce((a, b) => a + (b - mean30) ** 2, 0) / (prior30.length - 1))
      : null;
    const r = (n: number | null) => (n === null ? null : round(n, info.digits));
    const value = at(date);
    if (value === null && !prior30.length) continue;
    metrics.push({
      metric,
      label: info.label,
      unit: info.unit,
      value: r(value),
      avg7: r(mean(prior7)),
      mean30: r(mean30),
      sd30: sd30 === null ? null : round(sd30, info.digits + 1),
      days30: prior30.length,
      last7: last7.map(r),
    });
  }
  return { date, metrics };
}

const fmt = (n: number) => n.toLocaleString('en-US', { maximumFractionDigits: 2 });

/** Used when the AI is not set up or fails: the numbers alone, still compared with the 7-day average. */
export function plainSummary(d: Digest): string {
  const lines: string[] = [];
  for (const m of d.metrics) {
    if (m.value === null) continue;
    let line = `• ${m.label} ${fmt(m.value)} ${m.unit}`;
    if (m.avg7 !== null && m.avg7 !== 0) {
      const pct = Math.round(((m.value - m.avg7) / m.avg7) * 100);
      line += ` (เฉลี่ย 7 วัน ${fmt(m.avg7)}, ${pct >= 0 ? '+' : ''}${pct}%)`;
    }
    lines.push(line);
  }
  return lines.length ? lines.join('\n') : 'ยังไม่มีค่าของวันนี้ในระบบ';
}

export const SYSTEM_PROMPT = [
  'คุณเป็นผู้ช่วยอ่านข้อมูลสุขภาพจาก Apple Health ของเจ้าของคนเดียว ตอบเป็นภาษาไทย ใช้คำง่าย ๆ เป็นกันเอง',
  'ข้อมูลที่ได้เป็น JSON: date คือวันที่อ่าน, แต่ละค่ามี value (ค่าวันนั้น), avg7 (เฉลี่ย 7 วันก่อนหน้า), mean30 และ sd30 (ค่าเฉลี่ยและส่วนเบี่ยงเบน 30 วันก่อนหน้า), days30 (จำนวนวันที่มีข้อมูล), last7 (7 วันก่อนหน้า เก่าไปใหม่, null = ไม่มีข้อมูล)',
  '',
  'เขียนตามลำดับนี้ เป็นข้อความธรรมดา ห้ามใช้ Markdown (ไม่มี ** # ตาราง) ใช้ • นำบรรทัดได้:',
  '1) ภาพรวม 1–2 ประโยค: เมื่อวานร่างกายเป็นอย่างไร ฟื้นตัวดีหรือไม่',
  '2) อ่านทีละค่าที่มีค่าในวันนั้น: บอกตัวเลข เทียบกับค่าเฉลี่ยของตัวเอง (สูงกว่า/ต่ำกว่า/ใกล้เคียง กี่ %) แนวโน้มใน 7 วัน และความหมายสั้น ๆ',
  '   เช่น HRV ต่ำกว่าปกติพร้อมชีพจรขณะพักสูงขึ้น = ร่างกายยังฟื้นตัวไม่เต็มที่ (นอนน้อย เครียด ดื่มแอลกอฮอล์ หรือเริ่มป่วย)',
  '3) ความเชื่อมโยงระหว่างค่า เช่น การนอนกับ HRV และชีพจร, กิจกรรมกับการนอน',
  '4) สิ่งที่ควรทำวันนี้ 2–3 ข้อ ทำได้จริงและเจาะจง',
  '',
  'กติกา:',
  '• ใช้เฉพาะตัวเลขที่ให้มา ห้ามแต่งตัวเลขหรือค่าที่ไม่มี',
  '• ถ้า days30 น้อยกว่า 7 ให้บอกว่าฐานเทียบยังน้อย การเทียบยังไม่แม่นยำ',
  '• ห้ามวินิจฉัยโรค ถ้าค่าผิดปกติมากหรือผิดปกติต่อเนื่องหลายวัน ให้แนะนำอย่างนุ่มนวลว่าควรปรึกษาแพทย์',
  '• ยาวไม่เกินประมาณ 1,800 ตัวอักษร',
].join('\n');

export async function fetchRows(env: SummaryEnv): Promise<Row[] | null> {
  try {
    const res = await fetch(`${env.HEALTH_ORIGIN}/v1/health-metrics?order=desc&limit=${ROW_LIMIT}`, {
      headers: { Accept: 'application/json', Authorization: `Bearer ${env.EMPIRE_CHECKIN_TOKEN}`, 'X-Empire-Channel': 'workflow' },
      redirect: 'manual',
      signal: AbortSignal.timeout(CELL_TIMEOUT_MS),
    });
    if (!res.ok) {
      await res.body?.cancel();
      return null;
    }
    const body = (await res.json()) as { items?: Row[] } | Row[];
    return Array.isArray(body) ? body : body.items ?? [];
  } catch {
    return null;
  }
}

async function askAI(env: SummaryEnv, digest: Digest): Promise<{ text: string | null; status: number }> {
  if (!env.AI_API_KEY) return { text: null, status: -1 };
  const base = (env.AI_BASE_URL || DEFAULT_AI_BASE_URL).replace(/\/+$/, '');
  try {
    const res = await fetch(`${base}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${env.AI_API_KEY}` },
      body: JSON.stringify({
        model: env.AI_MODEL || DEFAULT_AI_MODEL,
        messages: [
          { role: 'system', content: SYSTEM_PROMPT },
          { role: 'user', content: JSON.stringify(digest) },
        ],
        ...(env.AI_REASONING_EFFORT ? { reasoning_effort: env.AI_REASONING_EFFORT } : {}),
      }),
      signal: AbortSignal.timeout(AI_TIMEOUT_MS),
    });
    if (!res.ok) {
      await res.body?.cancel();
      return { text: null, status: res.status };
    }
    const body = (await res.json()) as { choices?: { message?: { content?: string } }[] };
    const text = body.choices?.[0]?.message?.content?.trim();
    return text ? { text: text.replace(/\*\*/g, ''), status: res.status } : { text: null, status: 0 };
  } catch {
    return { text: null, status: 0 };
  }
}

export interface SummaryResult { text: string; rows: number; metrics: number; ai: number; aiUsed: boolean }

/** Never throws. The text is ready for Telegram; the rest is for a log line (counts and status codes only). */
export async function healthSummary(env: SummaryEnv, date: string, heading: string): Promise<SummaryResult> {
  const rows = await fetchRows(env);
  if (rows === null) return { text: `${heading}\n\n⚠️ อ่านข้อมูลจาก health cell ไม่ได้ ลองส่ง /health อีกครั้งภายหลัง`, rows: -1, metrics: 0, ai: -2, aiUsed: false };
  const digest = buildDigest(rows, date);
  const today = digest.metrics.filter((m) => m.value !== null).length;
  if (!today) return { text: `${heading}\n\nยังไม่มีค่าของวันนี้ในระบบ`, rows: rows.length, metrics: 0, ai: -2, aiUsed: false };
  const ai = await askAI(env, digest);
  const body = ai.text ?? `${plainSummary(digest)}\n\n(AI สรุปไม่ได้ครั้งนี้ จึงส่งตัวเลขอย่างเดียว)`;
  return { text: `${heading}\n\n${body}`, rows: rows.length, metrics: today, ai: ai.status, aiUsed: ai.text !== null };
}
