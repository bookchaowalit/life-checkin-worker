// SPEC-006: the owner's private health dashboard, served by the Worker at GET /dashboard.
// The bot hands out a signed link that lasts 24 h (/dashboard, and under each SPEC-004 summary). The page reads
// the health cell and draws one chart per metric against the owner's own normal range. Values never reach a log line.

import { addDays, dailyValues, fetchRows, METRICS, type SummaryEnv } from './health-summary';

export interface DashboardEnv extends SummaryEnv {
  DASHBOARD_SECRET?: string;
}

export const LINK_TTL_S = 24 * 3600;
export const RANGES = [30, 90] as const;
const DEFAULT_RANGE = 30;
const BANGKOK_MS = 7 * 3_600_000;
const THAI_MONTHS = ['ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.'];

// ---- signed link -------------------------------------------------------------------------------

const enc = new TextEncoder();

function b64url(bytes: ArrayBuffer): string {
  let s = '';
  for (const b of new Uint8Array(bytes)) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function sign(secret: string, exp: number): Promise<string> {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return b64url(await crypto.subtle.sign('HMAC', key, enc.encode(`dashboard:${exp}`)));
}

function sameText(a: string, b: string): boolean {
  let diff = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return diff === 0;
}

/** `<expiry seconds>.<HMAC-SHA256 of "dashboard:<expiry>">`, valid for LINK_TTL_S. */
export async function dashboardToken(secret: string, nowMs: number): Promise<string> {
  const exp = Math.floor(nowMs / 1000) + LINK_TTL_S;
  return `${exp}.${await sign(secret, exp)}`;
}

export async function verifyToken(secret: string | undefined, token: string | null, nowMs: number): Promise<boolean> {
  if (!secret || !token) return false;
  const m = /^(\d{10})\.([A-Za-z0-9_-]{43})$/.exec(token);
  if (!m) return false;
  const exp = Number(m[1]);
  if (exp * 1000 <= nowMs || exp * 1000 > nowMs + (LINK_TTL_S + 60) * 1000) return false;
  return sameText(m[2], await sign(secret, exp));
}

export async function dashboardLink(origin: string, secret: string, nowMs: number): Promise<string> {
  return `${origin.replace(/\/+$/, '')}/dashboard?t=${await dashboardToken(secret, nowMs)}`;
}

// ---- data --------------------------------------------------------------------------------------

export interface Series {
  metric: string;
  label: string;
  unit: string;
  digits: number;
  points: { date: string; value: number | null }[]; // oldest first, one per day of the range
  latest: { date: string; value: number } | null;
  mean: number | null; // the owner's normal: every value in the range before the latest one
  sd: number | null;
  n: number; // values behind mean and sd
}

const round = (n: number, digits: number) => Math.round(n * 10 ** digits) / 10 ** digits;

export const bangkokToday = (now: Date) => new Date(now.getTime() + BANGKOK_MS).toISOString().slice(0, 10);

/** The `days` days ending on `end` (a Bangkok date), one series per metric that has a value in them. */
export function buildSeries(rows: Parameters<typeof dailyValues>[0], end: string, days: number): Series[] {
  const from = addDays(end, 1 - days);
  const values = dailyValues(rows, from, end);
  const out: Series[] = [];
  for (const [metric, info] of Object.entries(METRICS)) {
    const byDay = values.get(metric);
    if (!byDay?.size) continue;
    const points = Array.from({ length: days }, (_, i) => {
      const date = addDays(from, i);
      return { date, value: byDay.get(date) ?? null };
    });
    const present = points.filter((p): p is { date: string; value: number } => p.value !== null);
    const latest = present[present.length - 1] ?? null;
    const before = present.slice(0, -1).map((p) => p.value);
    const mean = before.length ? before.reduce((a, b) => a + b, 0) / before.length : null;
    const sd = mean !== null && before.length >= 3
      ? Math.sqrt(before.reduce((a, b) => a + (b - mean) ** 2, 0) / (before.length - 1))
      : null;
    out.push({
      metric, label: info.label, unit: info.unit, digits: info.digits, points, latest,
      mean: mean === null ? null : round(mean, info.digits + 1),
      sd: sd === null ? null : round(sd, info.digits + 1),
      n: before.length,
    });
  }
  return out;
}

// ---- page --------------------------------------------------------------------------------------

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const fmt = (n: number, digits: number) => round(n, digits).toLocaleString('en-US', { maximumFractionDigits: digits });
const shortDate = (iso: string) => {
  const d = new Date(`${iso}T00:00:00Z`);
  return `${d.getUTCDate()} ${THAI_MONTHS[d.getUTCMonth()]}`;
};

const W = 640;
const H = 180;
const PAD = { l: 48, r: 14, t: 12, b: 26 };

function chart(s: Series): string {
  const n = s.points.length;
  const vals = s.points.flatMap((p) => (p.value === null ? [] : [p.value]));
  const band = s.mean !== null && s.sd !== null && s.sd > 0 ? [s.mean - s.sd, s.mean + s.sd] : null;
  let lo = Math.min(...vals, ...(band ?? []));
  let hi = Math.max(...vals, ...(band ?? []));
  if (hi === lo) { const pad = Math.abs(hi) * 0.1 || 1; lo -= pad; hi += pad; }
  const span = hi - lo;
  lo -= span * 0.12;
  hi += span * 0.12;
  if (lo < 0 && Math.min(...vals) >= 0) lo = 0;
  const x = (i: number) => PAD.l + (n === 1 ? (W - PAD.l - PAD.r) / 2 : (i * (W - PAD.l - PAD.r)) / (n - 1));
  const y = (v: number) => PAD.t + ((hi - v) * (H - PAD.t - PAD.b)) / (hi - lo);
  const f1 = (v: number) => v.toFixed(1);

  const parts: string[] = [];
  // Recessive grid with three value labels.
  for (const v of [lo + (hi - lo) * 0.1, (lo + hi) / 2, hi - (hi - lo) * 0.1]) {
    parts.push(`<line class="grid" x1="${PAD.l}" x2="${W - PAD.r}" y1="${f1(y(v))}" y2="${f1(y(v))}"/>`);
    parts.push(`<text class="tick" x="${PAD.l - 6}" y="${f1(y(v) + 4)}" text-anchor="end">${esc(fmt(v, s.digits))}</text>`);
  }
  if (band) {
    parts.push(`<rect class="band" x="${PAD.l}" width="${W - PAD.l - PAD.r}" y="${f1(y(band[1]))}" height="${f1(y(band[0]) - y(band[1]))}" rx="2"/>`);
  }
  if (s.mean !== null) parts.push(`<line class="mean" x1="${PAD.l}" x2="${W - PAD.r}" y1="${f1(y(s.mean))}" y2="${f1(y(s.mean))}"/>`);
  // Date labels: first, middle, last.
  for (const i of [...new Set([0, Math.floor((n - 1) / 2), n - 1])]) {
    const anchor = i === 0 ? 'start' : i === n - 1 ? 'end' : 'middle';
    parts.push(`<text class="tick" x="${f1(x(i))}" y="${H - 6}" text-anchor="${anchor}">${esc(shortDate(s.points[i].date))}</text>`);
  }
  // The line breaks where a day has no value.
  let d = '';
  let run = 0;
  s.points.forEach((p, i) => {
    if (p.value === null) { run = 0; return; }
    d += `${run ? 'L' : 'M'}${f1(x(i))} ${f1(y(p.value))}`;
    run++;
  });
  if (d) parts.push(`<path class="line" d="${d}"/>`);
  const dots = n <= 31;
  s.points.forEach((p, i) => {
    if (p.value === null) return;
    const alone = (s.points[i - 1]?.value ?? null) === null && (s.points[i + 1]?.value ?? null) === null;
    const last = s.latest?.date === p.date;
    if (dots || alone || last) parts.push(`<circle class="dot" cx="${f1(x(i))}" cy="${f1(y(p.value))}" r="${last ? 5 : 4}"/>`);
  });
  parts.push(`<line class="cross" x1="0" x2="0" y1="${PAD.t}" y2="${H - PAD.b}" visibility="hidden"/>`);
  parts.push(`<rect class="hit" x="0" y="0" width="${W}" height="${H}"/>`);

  const pts = s.points.map((p, i) => [Number(f1(x(i))), shortDate(p.date), p.value === null ? null : fmt(p.value, s.digits)]);
  return `<div class="plot" data-unit="${esc(s.unit)}" data-pts="${esc(JSON.stringify(pts))}">`
    + `<svg viewBox="0 0 ${W} ${H}" role="img" tabindex="0" aria-label="${esc(`กราฟ${s.label} ${s.points.length} วัน`)}">${parts.join('')}</svg>`
    + '<div class="tip" hidden></div></div>';
}

function card(s: Series): string {
  const head = s.latest
    ? `<span class="big">${esc(fmt(s.latest.value, s.digits))}</span> <span class="unit">${esc(s.unit)}</span>`
    : '<span class="big">–</span>';
  let note: string;
  if (!s.latest) note = 'ไม่มีค่าในช่วงนี้';
  else if (s.mean === null || s.n < 3) note = `${esc(shortDate(s.latest.date))} · ข้อมูลยังน้อย (${s.n + 1} วัน) ยังบอกค่าปกติไม่ได้`;
  else {
    const pct = s.mean ? Math.round(((s.latest.value - s.mean) / s.mean) * 100) : 0;
    const word = pct > 0 ? `สูงกว่าปกติ ${pct}%` : pct < 0 ? `ต่ำกว่าปกติ ${-pct}%` : 'เท่ากับค่าปกติ';
    const outside = s.sd !== null && s.sd > 0 && Math.abs(s.latest.value - s.mean) > s.sd ? ' · นอกช่วงปกติ' : '';
    note = `${esc(shortDate(s.latest.date))} · ${word}${outside} (ปกติ ${esc(fmt(s.mean, s.digits))} ${esc(s.unit)} จาก ${s.n} วัน)`;
  }
  return `<section class="card"><h2>${esc(s.label)}</h2><p class="head">${head}</p><p class="note">${note}</p>${chart(s)}</section>`;
}

function table(series: Series[]): string {
  if (!series.length) return '';
  const dates = series[0].points.map((p) => p.date).reverse();
  const rows = dates
    .map((date) => ({ date, cells: series.map((s) => s.points.find((p) => p.date === date)?.value ?? null) }))
    .filter((r) => r.cells.some((v) => v !== null));
  const head = series.map((s) => `<th scope="col">${esc(s.label)}<br><span class="unit">${esc(s.unit)}</span></th>`).join('');
  const body = rows.map((r) => `<tr><th scope="row">${esc(shortDate(r.date))}</th>${r.cells
    .map((v, i) => `<td>${v === null ? '' : esc(fmt(v, series[i].digits))}</td>`).join('')}</tr>`).join('');
  return `<details><summary>ตารางตัวเลข</summary><div class="scroll"><table><thead><tr><th scope="col">วันที่</th>${head}</tr></thead><tbody>${body}</tbody></table></div></details>`;
}

const STYLE = `
:root{color-scheme:light;--surface:#ffffff;--page:#f6f6f6;--text:#191919;--text2:#666666;--series:#257de0;--band:#efefef;--grid:#e6e6e6;--line2:#bdbdbd}
@media (prefers-color-scheme:dark){:root{color-scheme:dark;--surface:#191919;--page:#111111;--text:#efefef;--text2:#9c9c9c;--series:#338ced;--band:#383838;--grid:#2c2c2c;--line2:#5c5c5c}}
*{box-sizing:border-box}body{margin:0;background:var(--page);color:var(--text);font:15px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI","Noto Sans Thai",sans-serif}
main{max-width:760px;margin:0 auto;padding:20px 14px 40px}h1{font-size:22px;margin:0 0 2px}.sub{color:var(--text2);margin:0 0 14px}
.range a,.range strong{display:inline-block;padding:4px 12px;border-radius:999px;margin-right:6px;text-decoration:none;color:var(--text);border:1px solid var(--grid)}
.range strong{background:var(--text);color:var(--surface);border-color:var(--text)}
.legend{color:var(--text2);font-size:13px;margin:12px 0 16px}.legend i{display:inline-block;width:22px;height:10px;background:var(--band);vertical-align:middle;margin-right:6px;border-radius:2px}
.card{background:var(--surface);border-radius:12px;padding:14px 14px 8px;margin:0 0 12px}h2{font-size:15px;margin:0;color:var(--text2);font-weight:600}
.head{margin:2px 0 0}.big{font-size:28px;font-weight:700}.unit{color:var(--text2);font-size:13px;font-weight:400}.note{color:var(--text2);font-size:13px;margin:0 0 6px}
.plot{position:relative}svg{display:block;width:100%;height:auto;overflow:visible;outline:none}svg:focus-visible{outline:2px solid var(--series);outline-offset:2px;border-radius:4px}
.grid{stroke:var(--grid);stroke-width:1}.tick{fill:var(--text2);font-size:11px}.band{fill:var(--band)}.mean{stroke:var(--line2);stroke-width:1;stroke-dasharray:4 4}
.line{fill:none;stroke:var(--series);stroke-width:2;stroke-linejoin:round;stroke-linecap:round}.dot{fill:var(--series);stroke:var(--surface);stroke-width:2}
.cross{stroke:var(--text2);stroke-width:1}.hit{fill:transparent;cursor:crosshair}
.tip{position:absolute;top:0;transform:translateX(-50%);background:var(--surface);color:var(--text);border:1px solid var(--grid);border-radius:8px;padding:4px 8px;font-size:12px;white-space:nowrap;pointer-events:none;box-shadow:0 2px 8px rgba(0,0,0,.15)}
.tip b{font-size:14px}details{background:var(--surface);border-radius:12px;padding:12px 14px;margin-top:12px}summary{cursor:pointer;font-weight:600}
.scroll{overflow-x:auto}table{border-collapse:collapse;font-size:13px;margin-top:8px;width:100%}th,td{padding:4px 8px;text-align:right;border-bottom:1px solid var(--grid);white-space:nowrap}th[scope=row],thead th:first-child{text-align:left}
.empty{background:var(--surface);border-radius:12px;padding:20px}footer{color:var(--text2);font-size:12px;margin-top:18px}
`;

// Crosshair and tooltip: snaps to the nearest day that has a value; arrow keys move it. Text goes in with textContent.
const SCRIPT = `
document.querySelectorAll('.plot').forEach(function(plot){
  var pts=JSON.parse(plot.dataset.pts),unit=plot.dataset.unit,svg=plot.querySelector('svg'),cross=svg.querySelector('.cross'),tip=plot.querySelector('.tip'),at=-1;
  var have=pts.map(function(p,i){return p[2]===null?-1:i}).filter(function(i){return i>=0});
  function show(i){if(i<0)return;at=i;var p=pts[i],vb=svg.viewBox.baseVal,r=svg.getBoundingClientRect(),px=p[0]*r.width/vb.width;
    cross.setAttribute('x1',p[0]);cross.setAttribute('x2',p[0]);cross.setAttribute('visibility','visible');
    tip.textContent='';var b=document.createElement('b');b.textContent=p[2]+' '+unit;tip.appendChild(b);tip.appendChild(document.createTextNode(' · '+p[1]));
    tip.hidden=false;var w=tip.offsetWidth;tip.style.left=Math.min(Math.max(px,w/2),r.width-w/2)+'px';}
  function hide(){cross.setAttribute('visibility','hidden');tip.hidden=true;}
  function nearest(vx){var best=-1,dist=1e9;have.forEach(function(i){var d=Math.abs(pts[i][0]-vx);if(d<dist){dist=d;best=i}});return best;}
  svg.addEventListener('pointermove',function(e){var r=svg.getBoundingClientRect();show(nearest((e.clientX-r.left)*svg.viewBox.baseVal.width/r.width));});
  svg.addEventListener('pointerleave',hide);svg.addEventListener('blur',hide);
  svg.addEventListener('focus',function(){show(have[have.length-1]);});
  svg.addEventListener('keydown',function(e){var k=have.indexOf(at);if(e.key==='ArrowLeft'&&k>0){show(have[k-1]);e.preventDefault()}if(e.key==='ArrowRight'&&k<have.length-1){show(have[k+1]);e.preventDefault()}});
});`;

function page(body: string, nonce: string, script: boolean): string {
  return `<!DOCTYPE html><html lang="th"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">`
    + `<meta name="robots" content="noindex,nofollow"><meta name="referrer" content="no-referrer"><title>สุขภาพของฉัน</title><style>${STYLE}</style></head>`
    + `<body><main>${body}</main>${script ? `<script nonce="${nonce}">${SCRIPT}</script>` : ''}</body></html>`;
}

function headers(nonce: string): HeadersInit {
  return {
    'content-type': 'text/html; charset=utf-8',
    'cache-control': 'no-store, private',
    'referrer-policy': 'no-referrer',
    'x-robots-tag': 'noindex, nofollow',
    'x-content-type-options': 'nosniff',
    'content-security-policy': `default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
  };
}

export interface DashboardResult { response: Response; status: 'ok' | 'denied' | 'unreadable'; rows: number; metrics: number }

/** Never throws. The status and counts are for a log line. */
export async function dashboard(env: DashboardEnv, url: URL, now: Date): Promise<DashboardResult> {
  const nonce = crypto.randomUUID().replace(/-/g, '');
  const token = url.searchParams.get('t');
  if (!(await verifyToken(env.DASHBOARD_SECRET, token, now.getTime()))) {
    const body = '<h1>ลิงก์ใช้ไม่ได้</h1><p class="sub">ลิงก์หมดอายุหรือไม่ถูกต้อง ส่ง /dashboard ในแชทกับบอทเพื่อขอลิงก์ใหม่</p>';
    return { response: new Response(page(body, nonce, false), { status: 403, headers: headers(nonce) }), status: 'denied', rows: 0, metrics: 0 };
  }
  const asked = Number(url.searchParams.get('d'));
  const days = (RANGES as readonly number[]).includes(asked) ? asked : DEFAULT_RANGE;
  const rows = await fetchRows(env);
  if (rows === null) {
    const body = '<h1>สุขภาพของฉัน</h1><div class="empty">อ่านข้อมูลจาก health cell ไม่ได้ตอนนี้ ลองรีเฟรชอีกครั้งในอีกสักครู่</div>';
    return { response: new Response(page(body, nonce, false), { status: 502, headers: headers(nonce) }), status: 'unreadable', rows: -1, metrics: 0 };
  }
  const end = bangkokToday(now);
  const series = buildSeries(rows, end, days);
  const range = RANGES.map((r) => (r === days ? `<strong>${r} วัน</strong>` : `<a href="?t=${esc(token!)}&amp;d=${r}">${r} วัน</a>`)).join('');
  const exp = new Date(Number(token!.split('.')[0]) * 1000 + BANGKOK_MS);
  const expText = `${exp.toISOString().slice(11, 16)} น. ${shortDate(exp.toISOString().slice(0, 10))}`;
  const body = [
    '<h1>สุขภาพของฉัน</h1>',
    `<p class="sub">${esc(shortDate(addDays(end, 1 - days)))} – ${esc(shortDate(end))}</p>`,
    `<nav class="range" aria-label="ช่วงเวลา">${range}</nav>`,
    series.length
      ? '<p class="legend"><i></i>แถบเทาคือช่วงปกติของคุณ (ค่าเฉลี่ย ± 1 SD ของวันก่อนหน้าในช่วงนี้) เส้นประคือค่าเฉลี่ย</p>'
        + series.map(card).join('') + table(series)
      : '<div class="empty">ยังไม่มีข้อมูลในช่วงนี้</div>',
    `<footer>ลิงก์นี้ใช้ได้ถึง ${esc(expText)} · อย่าส่งต่อ ใครมีลิงก์ก็เปิดดูได้</footer>`,
  ].join('');
  return { response: new Response(page(body, nonce, series.length > 0), { status: 200, headers: headers(nonce) }), status: 'ok', rows: rows.length, metrics: series.length };
}
