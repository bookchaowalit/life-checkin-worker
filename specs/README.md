# Specs

| Spec | Status | Summary |
|---|---|---|
| [SPEC-001](001-evening-checkin/spec.md) | implemented | 21:30 Telegram check-in → health, time and diary cells |
| [SPEC-002](002-checkin-observability/spec.md) | approved (in progress) | Daily heartbeat with webhook check, version on log lines, error log and chat notice |
| [SPEC-003](003-apple-health-ingest/spec.md) | approved (in progress) | `POST /apple-health`: iOS Shortcut sends daily Apple Health totals → health cell |
| [SPEC-004](004-ai-health-summary/spec.md) | approved | AI reading of the day vs the owner's own baseline → Telegram, after Apple Health and on `/health` |
| [SPEC-005](005-health-data-watch/spec.md) | approved | 10:00 check: Telegram alert when yesterday's Apple Health rows did not arrive |
