// SPEC-005: at 10:30 Bangkok, check that the iOS Shortcut's Apple Health rows for yesterday reached the
// health cell. If none did, tell the owner in Telegram so they can run the Shortcut by hand.
import { bangkokYesterday, fetchRows, rowDate, type SummaryEnv } from './health-summary';

// The Workers Free plan allows 5 cron triggers per account, all in use, so the watch shares the
// evening trigger `30 3,14 * * *`: the 03:30 UTC run (10:30 Bangkok) is the watch, 14:30 UTC the evening work.
export const isWatchRun = (scheduledTime: number): boolean => new Date(scheduledTime).getUTCHours() === 3;
const APPLE_SOURCE = 'apple-health';

export type WatchStatus = 'ok' | 'missing' | 'unreadable';

export interface WatchResult { date: string; status: WatchStatus; rows: number }

/** Never throws. The cell may be asleep, so a failed read gets one retry. */
export async function checkAppleHealth(env: SummaryEnv, now: Date): Promise<WatchResult> {
  const date = bangkokYesterday(now);
  const rows = (await fetchRows(env)) ?? (await fetchRows(env));
  if (rows === null) return { date, status: 'unreadable', rows: 0 };
  const found = rows.filter((r) => r.source === APPLE_SOURCE && rowDate(r) === date).length;
  return { date, status: found > 0 ? 'ok' : 'missing', rows: found };
}

export function watchText(status: Exclude<WatchStatus, 'ok'>, dayLabel: string): string {
  if (status === 'missing') {
    return [
      `⚠️ ยังไม่ได้รับข้อมูล Apple Health ของ${dayLabel}`,
      'Shortcut ตอน 08:00 อาจไม่ได้รัน (มือถือล็อกอยู่ หรือมีกล่องถามสิทธิ์ค้าง)',
      'เปิดแอป Shortcuts แล้วกด "ส่ง Apple Health" ได้เลย ส่งซ้ำไม่เป็นไร',
    ].join('\n');
  }
  return `⚠️ ตรวจไม่ได้ว่าข้อมูล Apple Health ของ${dayLabel}มาถึงหรือยัง (health cell ไม่ตอบ) ลองพิมพ์ /health ภายหลัง`;
}
