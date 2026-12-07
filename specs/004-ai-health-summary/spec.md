---
title: SPEC-004 — AI health summary (health cell → AI → Telegram)
tags: [spec, sdd, tdd, health, apple-health, ai, telegram]
created: 2026-12-08
updated: 2026-12-08
status: approved
---

# SPEC-004 — AI health summary

Standard: ADR-0004 — TDD + SDD (architecture-docs `docs/architecture/decisions/ADR-0004-tdd-sdd-standard.md`).

## Document control

| Field | Value |
|---|---|
| Spec ID / version | SPEC-004 / 1.0 |
| Status | **approved** by the owner 2026-12-08 ("Yes, deploy"); asked for on 2026-12-07 ("อยากมี AI ช่วยสรุปอ่านค่าละเอียด"), provider OpenAI with a new key in Infisical /openai |
| Repository / path | bookchaowalit/life-checkin-worker / `specs/004-ai-health-summary/spec.md` |
| Owner (maker) | Claude Code |
| Approver | Owner (bookchaowalit) |
| Builds on | SPEC-003 (Apple Health rows, `source = "apple-health"`), SPEC-001 (check-in rows, `source = "telegram-checkin"`) |

## 1. Problem and intent

- **Problem:** Since SPEC-003 the health cell gets yesterday's Apple Health totals every morning, but the owner sees only "✅ บันทึก 7 ค่า". Nothing explains what the numbers mean or how they compare with the owner's normal.
- **Outcome:** After each stored Apple Health day, and on `/health`, the bot sends a Thai reading of the day: an overview, each value against the owner's own 7- and 30-day baseline, links between values (sleep ↔ HRV ↔ resting heart rate), and 2–3 things to do today. No diagnosis.

## 2. Scope

| In scope | Out of scope |
|---|---|
| Read the last 1000 health-metric rows (≈ 30 days) with the existing `EMPIRE_CHECKIN_TOKEN` (`health.health-metric:read`) | A new cell, table or stored summary |
| A per-metric digest computed in the Worker (§4); the AI sees only the digest, never raw rows | Sending raw rows, diary text or time logs to the AI |
| An OpenAI-compatible chat API: `AI_BASE_URL` (default `https://api.openai.com/v1`), `AI_MODEL` (default `gpt-5-mini`), secret `AI_API_KEY` | Streaming, tool use, conversation memory |
| A plain-number fallback when the AI is not set up or fails | Retrying the AI call |
| Optional `AI_REASONING_EFFORT` (sent as `reasoning_effort`; `minimal` in production so gpt-5-mini answers in ~9 s) | |
| Telegram `/health [YYYY-MM-DD]` | A web page or chart |

## 3. Flow

1. `POST /apple-health` stores at least one value → the Worker answers the Shortcut, then (`ctx.waitUntil`) runs the summary for that date.
2. `/health` in the owner's chat → the Worker answers the webhook, then runs the summary for yesterday (Bangkok) or the date given.
3. The summary reads `GET {HEALTH_ORIGIN}/v1/health-metrics?order=desc&limit=1000`, builds the digest, calls `POST {AI_BASE_URL}/chat/completions`, and sends `🩺 สรุปสุขภาพ · <Thai date>` + the text to the owner.

## 4. Digest

- A row's day is `metadata.date` (Apple Health) or `metadata.checkin_date` (check-in), else the Bangkok date of `recorded_at`.
- Metrics read: sleep_hours, hrv, resting_heart_rate, heart_rate_avg, steps, walking_distance, active_energy, exercise_minutes, weight, water. Others are ignored. A value ≤ 0 or not a number is ignored (0 means "no sample").
- One value per metric per day: `apple-health` beats `telegram-checkin`; within a source the newer `updated_at` wins.
- Per metric: `value` (the day), `avg7` (mean of the 7 days before), `mean30` and `sd30` (sample SD, needs ≥ 3 days) of the 30 days before, `days30`, `last7` (oldest first, null for a missing day). A metric with no value on the day and none in the 30 days is left out.

## 5. Acceptance criteria

| ID | Criterion | Test |
|---|---|---|
| AC-40 | A row's day comes from its metadata, else Bangkok time; "yesterday" is the Bangkok calendar | `health-summary.test.ts` |
| AC-41 | The digest follows §4 (baselines, source preference, exclusions) | same |
| AC-42 | The fallback lists each value with its 7-day average and % change | same |
| AC-43 | The cell read uses the check-in token; the AI request carries the system prompt, the model and the digest only; Markdown bold is stripped | same |
| AC-44 | No key, an HTTP error, an empty answer or a network error → plain fallback with a note; defaults are OpenAI + `gpt-5-mini` | same |
| AC-45 | A failed cell read or a day with no values says so and does not call the AI | same |
| AC-46 | A stored Apple Health day sends the summary after the answer; nothing stored, no summary | same |
| AC-47 | `/health` sends yesterday or the date given; a bad argument means yesterday | same |
| AC-48 | The `health_summary` log line holds the trigger, row and metric counts, the AI status, whether the AI text was used and whether Telegram accepted it; no values, dates or secrets | same, and `apple-health.test.ts` AC-34 |

## 6. Decisions

| ID | Decision | Default |
|---|---|---|
| D-1 | Provider | OpenAI (owner's choice 2026-12-07). The three OpenAI keys in Infisical (`/openai`, `/solo-empire`, `/meeting-minutes`) answered 401 on 2026-12-07, so a new key is needed; any OpenAI-compatible API (for example Groq) works by setting `AI_BASE_URL` and `AI_MODEL` |
| D-2 | When to send | After every stored Apple Health day (a resend the same day sends again) and on `/health` |
| D-3 | Privacy | The provider receives the daily numbers of the listed metrics only, with no name, no diary text and no ids |

## 7. Known effects

- KE-1: the `evening-checkin` automation's description in platform-empire `automations.json` says its read scopes exist for replay only. This feature reads for the summary, so that description needs an update (platform-empire change, separate PR).
- KE-2: `ctx.waitUntil` work must end about 30 s after the answer, so the cell read has 7 s, the AI 17 s and Telegram 5 s. A slow AI gives the plain fallback; a cell that does not wake in 7 s gives the "cannot read" message, and `/health` tries again.
