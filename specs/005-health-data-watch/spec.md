---
title: SPEC-005 — Apple Health data watch (10:30 alert when yesterday is missing)
tags: [spec, sdd, tdd, health, apple-health, telegram, cron]
created: 2026-12-08
updated: 2026-12-08
status: approved
---

# SPEC-005 — Apple Health data watch

Standard: ADR-0004 — TDD + SDD (architecture-docs `docs/architecture/decisions/ADR-0004-tdd-sdd-standard.md`).

## Document control

| Field | Value |
|---|---|
| Spec ID / version | SPEC-005 / 1.1 (1.1: shared trigger, 10:30; owner 2026-12-08) |
| Status | **approved** by the owner 2026-12-08 ("Yes, add the alert") |
| Repository / path | bookchaowalit/life-checkin-worker / `specs/005-health-data-watch/spec.md` |
| Owner (maker) | Claude Code |
| Approver | Owner (bookchaowalit) |
| Builds on | SPEC-003 (Apple Health rows), SPEC-004 (`fetchRows`, `rowDate`, `bangkokYesterday`) |

## 1. Problem and intent

- **Problem:** On 2026-12-08 the 08:00 iOS automation did not send 2026-12-07. The Shortcut was waiting on a notification-permission prompt and nothing told the owner; the gap was found only by asking.
- **Outcome:** At 10:30 Bangkok the Worker checks the health cell for yesterday's `apple-health` rows. None → one Telegram message telling the owner to run the Shortcut by hand. Present → nothing is sent.

## 2. Scope

| In scope | Out of scope |
|---|---|
| The evening trigger becomes `30 3,14 * * *`: the 03:30 UTC run (10:30 Asia/Bangkok) is the watch, the 14:30 UTC run the evening work | Retrying the Shortcut from the server (it runs only on the phone) |
| One read of the last 1000 health-metric rows with `EMPIRE_CHECKIN_TOKEN`, one retry if it fails | A heartbeat to the monitor for this check (the evening cron keeps `checkin-daily`) |
| One Telegram message when rows are missing or cannot be read | Reminders after the first one; checking each metric |

## 3. Behaviour

1. The run at 03:30 UTC runs the watch; the run at 14:30 UTC runs the SPEC-001/002 evening work only. The Worker picks by the UTC hour of the scheduled time.
2. Yesterday = the Bangkok calendar day before the run. A row counts when `source = "apple-health"` and its day (SPEC-004 §4) is yesterday.
3. At least one row → no message. No row → "⚠️ ยังไม่ได้รับข้อมูล Apple Health ของ<Thai date>" plus how to run the Shortcut. Two failed reads → "⚠️ ตรวจไม่ได้ว่าข้อมูล Apple Health ของ<Thai date>มาถึงหรือยัง …".
4. Log line `health_watch` {status: ok | missing | unreadable, rows, sent}. No values, dates or secrets.

## 4. Acceptance criteria

| ID | Criterion | Test |
|---|---|---|
| AC-50 | `wrangler.toml` holds the one shared cron `30 3,14 * * *` | `health-watch.test.ts` |
| AC-51 | Yesterday's Apple Health rows present → no message; the read uses the check-in token | same |
| AC-52 | No Apple Health row for yesterday (check-in rows and other days do not count) → the "not received" message with the Thai date | same |
| AC-53 | A failed read is retried once; two failures → the "could not check" message | same |
| AC-54 | The watch sends no prompt and no heartbeat; the evening cron does not read the cell | same |
| AC-55 | The log line holds status, row count and whether Telegram accepted the message only | same |

## 5. Known effects

- KE-1: a late manual send after 10:30 still gets the SPEC-004 summary; the 10:30 message is not withdrawn.
- KE-2: the watch makes one more cell read a day (one more wake of the health cell).
- KE-3: the Workers Free plan allows 5 cron triggers per account and all 5 are in use (checkin 1, jobs 1, monitor 3). A second trigger at 10:00 was refused on 2026-12-08 (code 10072), so the owner chose the shared trigger and 10:30 (v1.1). Workers Paid would allow a separate trigger.
