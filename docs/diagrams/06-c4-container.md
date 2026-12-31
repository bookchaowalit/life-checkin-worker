# 06 — C4 Container

ถามเช็กอินตอนเย็นทาง Telegram แล้วเขียนคำตอบลงบริการสุขภาพ เวลา และไดอารี่ และรับข้อมูล Apple Health จาก iPhone ขั้นตอนธุรกิจอยู่ใน [01](01-business-process.md)

อ่านจาก commit `5134ea50b3` เมื่อ 2026-12-31

```mermaid
flowchart TB
  OWNER["เจ้าของ: Telegram"]
  PHONE["iPhone Shortcut: Apple Health"]
  APP["แอปเก็บข้อมูลสุขภาพ: ข้อมูลดิบ"]
  subgraph CF["Cloudflare Workers"]
    W["solo-empire-checkin: cron 30 3,14 * * * UTC, /telegram, /apple-health, /apple-health/samples, /dashboard, /health"]
    R2[("R2 health-raw: ข้อมูลดิบ Apple Health")]
  end
  GW["edge gateway"]
  H["life-health-api"]
  T["life-time-api"]
  J["life-diary-api"]
  AI["API ที่เข้ากันได้กับ OpenAI: สรุปสุขภาพ"]
  MON["platform-uptime-worker"]
  OWNER <-->|webhook พร้อมค่าลับใน header| W
  PHONE -->|Bearer token| W
  APP -->|/apple-health/samples| W
  W -->|token evening-checkin| GW
  GW --> H
  GW --> T
  GW --> J
  W -->|ตัวเลขที่สรุปแล้ว เมื่อมีกุญแจ| AI
  W -->|heartbeat checkin-daily และ apple-health-ingest| MON
  W --> R2
```

## ส่วนประกอบ

| ส่วน | รันที่ไหน | ทำอะไร |
|---|---|---|
| `solo-empire-checkin` | Cloudflare Workers | ส่งคำถาม อ่านคำตอบ เขียนลงบริการปลายทาง แล้วบอกว่าอะไรเก็บได้หรือไม่ได้ |
| cron 14:30 UTC (21:30 เวลาไทย) | Cloudflare | ถามเช็กอิน ตรวจ webhook ส่ง heartbeat |
| cron 03:30 UTC (10:30 เวลาไทย) | Cloudflare | เตือนถ้าข้อมูล Apple Health ของเมื่อวานไม่มา |

## ข้อมูล

- ค่าสุขภาพ เวลา และไดอารี่อยู่ที่บริการปลายทาง
- ข้อมูลดิบ Apple Health จากแอปเก็บข้อมูลอยู่ใน R2 bucket ส่วนตัว `health-raw` (SPEC-007)
- log มีแต่จำนวนและสถานะ HTTP ไม่มีค่าสุขภาพ

## เมื่อบางส่วนล่ม

| ล่ม | ผล |
|---|---|
| บริการปลายทางตัวเดียว | อีกสองตัวยังถูกเขียน และข้อความตอบบอกว่าอะไรไม่เข้า เจ้าของต้องส่งใหม่เอง เช็กอินทาง Telegram ที่ส่งซ้ำจะเก็บซ้ำ ส่วน Apple Health มีกุญแจกันซ้ำตามวันและชนิดค่า |
| API สรุป | ส่งตัวเลขธรรมดาแทนข้อความสรุป |
| Worker หยุด | heartbeat ขาด ตัวเฝ้าเตือนหลังราว 25 ชั่วโมง |

## ปล่อยและย้อนกลับ

การรวมเข้า `main` ไม่ปล่อยเอง ต้องสั่ง `npx wrangler deploy` ผ่าน Infisical ตาม README ย้อนกลับด้วย `npx wrangler rollback` ซึ่งเป็นคำสั่งของ Wrangler

Sources: `wrangler.toml`, `README.md`, `src/worker.ts`, `parse.ts`, `apple-health.ts`, `health-summary.ts`, `health-watch.ts`, `specs/`
