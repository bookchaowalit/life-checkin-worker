---
title: SPEC-008 — Optional Sentry error reporting (off unless SENTRY_DSN is set)
tags: [spec, sdd, tdd, observability, sentry, privacy]
created: 2026-12-18
updated: 2026-12-18
status: proposed
---

# SPEC-008 — Optional Sentry error reporting

Standard: ADR-0004 — TDD + SDD (architecture-docs `docs/architecture/decisions/ADR-0004-tdd-sdd-standard.md`).

## Document control

| Field | Value |
|---|---|
| Spec ID / version | SPEC-008 / 0.2 |
| Status | **proposed**: written with the change at the owner's request (2026-12-18). Merging the pull request is the approval; Sentry stays off until the `SENTRY_DSN` secret is set after the merge |
| Repository / path | bookchaowalit/life-checkin-worker / `specs/008-optional-sentry/spec.md` |
| Owner (maker) | Claude Code |
| Approver | Owner (bookchaowalit) |
| Builds on | SPEC-002 (the "later spec" for Sentry in its scope table, decision D-1 option c) |
| Reference | platform-uptime-worker `src/sentry.ts` (same SDK version and options; this repo owns its copy) |

## 1. Problem and intent

- **Problem:** SPEC-002 keeps errors as log lines `{event:"error", where, name}` plus a chat notice. Nothing groups them or alerts on a new kind of error; TD-006's Sentry part is still open.
- **Outcome:** With a `SENTRY_DSN` Worker secret, each exception the Worker catches (`telegram`, `fetch`, `scheduled`, `health_summary`, `health_watch`) goes to the Sentry project `life-checkin-worker` (org `personal-yu0`) as the exception type and stack only. Without the secret nothing changes.

## 2. Scope

| In scope | Out of scope |
|---|---|
| `@sentry/cloudflare` 11.8.0 (the version platform-uptime-worker uses), `compatibility_flags = ["nodejs_als"]` | Tracing, spans, trace headers, breadcrumbs, Sentry logs |
| `withOptionalSentry(handler)`: the SDK is set up only when `SENTRY_DSN` is set | Alert rules (configured in Sentry, not in this repo) |
| `reportError(error, where)` in the five existing catch blocks, next to the existing `error` log line | Any change to what the Worker answers, logs or sends to the chat |
| A `beforeSend` scrub that keeps the SPEC-002 AC-28 rule (no message text, chat id, body, header or token) | Setting the secret (after the merge, `wrangler secret put SENTRY_DSN`) |

## 3. Behaviour — scenarios

### AC-74 — Off without a DSN

- **Given** `SENTRY_DSN` unset, empty or only spaces
- **When** `fetch` or `scheduled` runs
- **Then** the plain handler gets the same request, env and context, and the Sentry SDK is never set up
- **Test:** `test/sentry.test.ts > "never touches Sentry without a DSN"` · level: unit

### AC-75 — With a DSN, errors only

- **Given** `SENTRY_DSN` set
- **Then** the SDK is set up once with `tracesSampleRate: 0`, no trace propagation, `maxBreadcrumbs: 0`, `dataCollection` all off and `beforeSend` = the scrub
- **Test:** `test/sentry.test.ts > "reports errors only"`, `"wraps once with a DSN"` · level: unit

### AC-76 — Nothing from the webhook reaches Sentry

- **Given** an event that holds the secret header, the update body, message text, a chat id and a bot token in its request, user, breadcrumbs, extra, message, logentry, fingerprint, tags, contexts, exception value and stack frames
- **When** the scrub runs
- **Then** only the transaction path, the exception type (an identifier, else `Error`), the stack frames (file and function; no variables, source lines or query) and platform contexts remain, and none of the sentinel strings appears in the event
- **Test:** `test/sentry.test.ts > "drops the Telegram webhook: secret header, body, message text, chat id and bot token"` · level: unit

### AC-77 — Reporting never breaks the Worker

- **Given** the SDK throws, or no client is set up
- **When** `reportError` runs
- **Then** it returns without throwing, and the log line, chat notice and heartbeat behave as before
- **Test:** `test/sentry.test.ts > "never throws"`, `"is a no-op without a Sentry client"`; the SPEC-002 tests stay green · level: unit

## 4. Interfaces and data

| Interface | Change |
|---|---|
| Worker secret | new, optional: `SENTRY_DSN` (Sentry project `life-checkin-worker`, org `personal-yu0`) |
| `wrangler.toml` | `compatibility_flags = ["nodejs_als"]` (the SDK imports `node:async_hooks`) |
| Outbound | with a DSN only: one request per caught error to Sentry's ingest host |

## 5. Change log

| Version | Date | Change |
|---|---|---|
| 0.1 | 2026-12-18 | Proposed with the implementation (optional SDK, off unless `SENTRY_DSN` is set) |
| 0.2 | 2026-12-18 | Codex review: a `SENTRY_DSN` that is not a well-formed DSN string (number, object, empty, malformed) means off and never throws; incoming `sentry-trace`, `baggage`, `traceparent` and `tracestate` headers are removed before the SDK sees the request, and the scrub drops the dynamic sampling context (envelope `trace` header). Tests in `test/sentry.test.ts` |
