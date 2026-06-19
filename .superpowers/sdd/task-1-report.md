# Task 1 Report — WhatsApp templated send path on SmsModuleService

## What was done

Implemented Task 1 of the `2026-06-19-whatsapp-first-sms-fallback` plan exactly as specified, using TDD:

### Step 1 — Jest bootstrap
Created `integration-tests/setup.js` (a minimal `module.exports = {}` file) so Jest can boot when `setupFiles` references it. This was previously missing, which would cause a runner-level failure before any test logic ran.

### Step 2 — Failing test
Created `src/modules/sms/__tests__/whatsapp-fallback.unit.spec.ts` with the 5 unit tests verbatim from the plan.

### Step 3 — Confirmed failure
Ran `npm run test:unit` (via PowerShell with `TEST_TYPE=unit NODE_OPTIONS=--experimental-vm-modules`). All 5 tests failed with `TypeError: svc.sendTemplated is not a function` — the expected failure, NOT a bootstrap error.

### Step 4 — Implementation
Modified `src/modules/sms/service.ts`:
- Added exported type `SendTemplatedInput` (after `SendSmsResult`, around line 26).
- Added `isWhatsappEnabled(): boolean` method immediately after `isEnabled()`.
- Added `async sendTemplated(input: SendTemplatedInput): Promise<SendSmsResult>` method immediately after `isWhatsappEnabled()`.

Both methods match the plan's code verbatim. The `sendTemplated` method:
- Returns `{ sent: false, skipped: true }` if `contentSid` is empty.
- Returns `{ sent: false, skipped: true }` if `isWhatsappEnabled()` is false.
- Normalizes the recipient via `SmsModuleService.normalizeGhanaMsisdn()`, returns `{ sent: false, skipped: true }` if invalid.
- Posts to Twilio with `MessagingServiceSid`, `ContentSid`, and optionally `ContentVariables` (URL-encoded JSON).
- Never throws — catches all errors and returns `{ sent: false, error: msg }`.

### Step 5 — All tests pass

**Test command:** `TEST_TYPE=unit NODE_OPTIONS=--experimental-vm-modules npx jest --runInBand --forceExit`

**Final output:**
```
PASS src/modules/sms/__tests__/whatsapp-fallback.unit.spec.ts
  SmsModuleService — WhatsApp templated send
    √ posts MessagingServiceSid + ContentSid + ContentVariables (11 ms)
    √ skips when WhatsApp is not enabled (1 ms)
    √ skips when contentSid is missing (2 ms)
    √ returns {sent:false,error} on Twilio error without throwing (1 ms)
    √ skips an unparseable recipient number (1 ms)

Test Suites: 1 passed, 1 total
Tests:       5 passed, 5 total
```

### Step 6 — Commit

**Commit hash:** `51708b71e732995abb91c8b6e5db169c0b90f340`
**Message:** `feat(sms): add WhatsApp templated send path via Twilio Messaging Service`

## Files changed

| File | Action |
|------|--------|
| `integration-tests/setup.js` | Created |
| `src/modules/sms/__tests__/whatsapp-fallback.unit.spec.ts` | Created |
| `src/modules/sms/service.ts` | Modified (added type + 2 methods) |

No other files were touched.

## Self-review findings

- Diff is clean: exactly 3 files, 205 insertions, 0 deletions outside these files.
- Never-throws contract: `sendTemplated` wraps the Twilio call in try/catch and returns `{ sent: false, error }` on any failure.
- Disabled-by-default: with `WHATSAPP_ENABLED` unset/false, `isWhatsappEnabled()` returns false and `sendTemplated` skips immediately — no change to existing SMS behavior.
- No new dependencies introduced. Uses global `fetch` and `Buffer` matching the existing Twilio dispatch path.
- No Task 2 or Task 3 items were touched (order helpers, templates, env docs, memory files).

## Concerns

One note (non-blocking, flagged by the plan itself in a code comment): The `To` field uses a plain E.164 number (no `whatsapp:` prefix), relying on the Twilio Messaging Service's channel fallback to pick WhatsApp vs SMS. The plan includes a `VERIFY this To shape` comment. This is correct per the plan's architecture — verification against live Twilio docs is called out as a pre-production step, not a task-1 concern.
