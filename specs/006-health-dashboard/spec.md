---
title: SPEC-006 — Private health dashboard (charts behind a 24 h link)
tags: [spec, sdd, tdd, health, dashboard, telegram]
created: 2026-12-09
updated: 2026-12-09
status: approved
---

# SPEC-006 — Private health dashboard

Standard: ADR-0004 — TDD + SDD (architecture-docs `docs/architecture/decisions/ADR-0004-tdd-sdd-standard.md`).

## Document control

| Field | Value |
|---|---|
| Spec ID / version | SPEC-006 / 1.0 |
| Status | **approved** by the owner 2026-12-09 ("ทำ dashboard ก่อน") |
| Repository / path | bookchaowalit/life-checkin-worker / `specs/006-health-dashboard/spec.md` |
| Owner (maker) | Claude Code |
| Approver | Owner (bookchaowalit) |
| Builds on | SPEC-004 (`fetchRows`, `rowDate`, metric list, device-over-check-in rule) |

## 1. Problem and intent

- **Problem:** The owner sees one day at a time (the SPEC-004 summary). Trends over weeks are not visible anywhere.
- **Outcome:** A page that draws each health metric over 30 or 90 days against the owner's own normal range, opened from a link the bot sends.

## 2. Scope

| In scope | Out of scope |
|---|---|
| `GET /dashboard?t=<token>[&d=30 or 90]` on the Worker: HTML with inline SVG, no outside assets | Accounts, sign-in, sharing with others |
| A signed link that lasts 24 h: `/dashboard` in the chat, and a line under each SPEC-004 summary | Editing data from the page |
| One read of the last 1000 health-metric rows with `EMPIRE_CHECKIN_TOKEN` per page view | Scores (strain, recovery) and minute-level data (needs the iOS app) |

## 3. Behaviour

1. Token = `<expiry unix seconds>.<base64url HMAC-SHA256(DASHBOARD_SECRET, "dashboard:<expiry>")>`, expiry = now + 24 h. A missing, altered or expired token, or no `DASHBOARD_SECRET`, gets 403 and no cell read.
2. The range ends today (Bangkok) and covers 30 days, or 90 when `d=90`. One value per metric and day, by the SPEC-004 rules (device beats check-in, newest row wins, 0 is no value).
3. Per metric with a value in the range: the latest value, its difference from the owner's normal (mean of the earlier values in the range; a ± 1 SD band when there are at least 3), a line chart with gaps on missing days, a crosshair tooltip, and one table of every value.
4. The page is private: `Cache-Control: no-store`, `noindex`, `no-referrer`, a CSP with `default-src 'none'` and a per-response script nonce. Telegram messages carrying the link disable the link preview, so Telegram never fetches it.
5. Log line `dashboard` {status: ok | denied | unreadable, rows, metrics}. No values, tokens or dates.

## 4. Acceptance criteria

| ID | Criterion | Test |
|---|---|---|
| AC-60 | A token verifies for 24 h; a wrong secret, a changed expiry or signature, junk or no secret fail | `dashboard.test.ts` |
| AC-61 | Series: one per metric over the range, device beats check-in, zeros and days outside the range dropped, normal = earlier values | same |
| AC-62 | A bad or missing link → 403 and no cell read | same |
| AC-63 | A good link → 200 with every metric drawn, the check-in token used, private headers and the script nonce | same |
| AC-64 | `d` is 30 or 90; anything else is 30 | same |
| AC-65 | An unreadable cell → 502; the log line holds status and counts only | same |
| AC-66 | `/dashboard` answers with a working link (no preview); without the secret it says so; the SPEC-004 summary ends with a link | same |

## 5. Known effects

- KE-1: anyone holding a link sees the data until it expires; the page says not to forward it. Rotating `DASHBOARD_SECRET` ends every open link.
- KE-2: each page view wakes the health cell once.
- KE-3: `DASHBOARD_SECRET` is a random value set with `wrangler secret put`; it is not stored elsewhere, since a new one only ends open links.
