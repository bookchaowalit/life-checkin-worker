# Specs

| Spec | Status | Summary |
|---|---|---|
| [SPEC-001](001-evening-checkin/spec.md) | implemented | 21:30 Telegram check-in → health, time and diary cells |
| [SPEC-002](002-checkin-observability/spec.md) | approved (in progress) | Daily heartbeat with webhook check, version on log lines, error log and chat notice |
| [SPEC-003](003-apple-health-ingest/spec.md) | approved (in progress) | `POST /apple-health`: iOS Shortcut sends daily Apple Health totals → health cell |
| [SPEC-004](004-ai-health-summary/spec.md) | approved | AI reading of the day vs the owner's own baseline → Telegram, after Apple Health and on `/health` |
| [SPEC-005](005-health-data-watch/spec.md) | approved | 10:30 check: Telegram alert when yesterday's Apple Health rows did not arrive |
| [SPEC-006](006-health-dashboard/spec.md) | approved | Private dashboard: 30/90-day charts per metric behind a 24 h link from the bot |
| [SPEC-007](007-collector-intake/spec.md) | approved | Collector app intake: raw Health records to R2 `health-raw`, daily totals with catch-up, water |
| [SPEC-008](008-optional-sentry/spec.md) | proposed | Optional Sentry error reporting: off unless `SENTRY_DSN` is set; exception type and stack only |
