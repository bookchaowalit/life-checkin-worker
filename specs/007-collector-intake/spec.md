---
title: SPEC-007 — Health collector app intake (raw records to R2, daily totals with catch-up)
tags: [spec, sdd, tdd, health, apple-health, r2, ios]
created: 2026-12-09
updated: 2026-12-09
status: approved
---

# SPEC-007 — Health collector app intake

Standard: ADR-0004 — TDD + SDD (architecture-docs `docs/architecture/decisions/ADR-0004-tdd-sdd-standard.md`).

## Document control

| Field | Value |
|---|---|
| Spec ID / version | SPEC-007 / 1.0 |
| Status | **approved** by the owner 2026-12-09 ("Yes, start the app"; R2 archive, every type, free Apple ID) |
| Repository / path | bookchaowalit/life-checkin-worker / `specs/007-collector-intake/spec.md` |
| Owner (maker) | Claude Code |
| Approver | Owner (bookchaowalit) |
| Builds on | SPEC-003 (`/apple-health`, `APPLE_HEALTH_TOKEN`), SPEC-004 (summary) |
| Client | the owner's iOS app Health Collector (`~/code/life-health-collector` on the Mac mini) |

## 1. Problem and intent

- **Problem:** The Shortcut sends 7 daily totals for yesterday only. Records (every heart-rate reading, sleep stage, workout), older history and missed days are never collected.
- **Outcome:** The collector app sends every Health record it may read, once, with deletions, into a private archive, and the daily totals for every day it has not sent yet. The data is kept for later use; nothing is drawn.

## 2. Scope

| In scope | Out of scope |
|---|---|
| `POST /apple-health/samples` (bearer `APPLE_HEALTH_TOKEN`): one batch per request, stored as sent in R2 bucket `health-raw` | Reading the archive back, analysis, dashboards |
| `/apple-health` takes `water` and `via: "ios-app"` | Clinical records, ECG voltage, workout routes, heartbeat series |
| The SPEC-004 reading only for yesterday, so catch-up days stay quiet | Changing a day already written (the cell's idempotency keys keep the first) |

## 3. Behaviour

1. Batch envelope: `batch` (64 hex, the app's SHA-256 over type, kind and record UUIDs), `kind` (`samples` or `deleted`), `type` (HealthKit identifier), `items` (1–10 000; samples are objects with `uuid`, deletions are UUID strings). Body at most 8 MiB.
2. Stored at `v1/<kind>/<type>/<batch>.json` with `received_at`; a resend of the same records overwrites the same object.
3. Wrong token 401; bad envelope 400; too large 413; no bucket binding 503; nothing stored. Answer `{ok, stored}`.
4. Log `apple_samples` {kind, items}: counts only, no values or types.
5. `/apple-health`: `water` (L, 0–10) joins the allowlist; `metadata.via` is `ios-app` or `ios-shortcut`; the summary is sent only when the date is yesterday in Bangkok.

## 4. Acceptance criteria

| ID | Criterion | Test |
|---|---|---|
| AC-70 | The envelope checks hold (batch, kind, type, items, size of list) and the key is `v1/<kind>/<type>/<batch>.json` | `apple-samples.test.ts` |
| AC-71 | A good batch → one R2 object, `{ok, stored}`, no cell or Telegram call, a counts-only log line | same |
| AC-72 | 401 / 400 / 413 / 503 as above, nothing stored | same |
| AC-73 | The app's day: water kept, `via: ios-app`, a reading only for yesterday | same |

## 5. Known effects

- KE-1: the first sync sends the whole history on the phone (possibly millions of records, many R2 writes); it runs while the app is open and carries on over later runs.
- KE-2: a day written early (before the watch synced) keeps its first values (SPEC-003 idempotency).
- KE-3: iOS keeps Health locked while the phone is locked; background runs then send nothing and wait for the next run.
- KE-4: with a free Apple ID the app must be reinstalled from the Mac every 7 days.
