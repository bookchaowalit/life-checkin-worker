# ADR-0001 — ใช้ Worker ตัวเดียว เขียนผ่าน API ของบริการเจ้าของข้อมูล

- Status: accepted (บันทึกย้อนหลัง 2026-12-31 จากโค้ดที่ใช้อยู่)
- Date of decision: 2026-10-21 (commit แรก `4e84b3c`)

## Context

ต้องเก็บข้อมูลทุกเย็นโดยไม่เปิดแอปเพิ่ม และบัญชี Cloudflare แบบฟรีมี cron ได้ 5 ตัว

## Decision

- ใช้บอต Telegram ที่มีอยู่แล้วเป็นหน้าจอ
- ใช้ cron ตัวเดียวสำหรับสองงาน
- เขียนผ่าน API ด้วย token ที่มีสิทธิ์แค่สามเรื่อง ไม่ต่อฐานข้อมูลตรง

## Consequences

- ไม่มีการลองใหม่เอง ถ้าเขียนไม่เข้าเจ้าของต้องส่งซ้ำ
- บริการปลายทางต้องตื่นทันใน 12 วินาที

## Alternatives considered

[ต้องยืนยัน] ไม่พบบันทึกทางเลือกอื่นใน repo นี้

## Evidence

`wrangler.toml`, `README.md`, `src/worker.ts`, `parse.ts`, `apple-health.ts`, `health-summary.ts`, `health-watch.ts`, `specs/`
