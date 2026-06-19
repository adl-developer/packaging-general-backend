# Task 2 Report — WhatsApp-first order helper routing

**Date:** 2026-06-19
**Branch:** feat/whatsapp-first-sms-fallback
**Commit:** f86a920

## What was done

Implemented Task 2 of the WhatsApp-first SMS fallback plan: branching the two order-notification helpers (`sendOrderConfirmation` / `sendOrderStatusUpdate`) to use WhatsApp Content Templates when enabled, falling back to the existing free-text SMS path otherwise.

### Step-by-step

1. **Appended failing helper-routing tests** to `src/modules/sms/__tests__/whatsapp-fallback.unit.spec.ts` — a new sibling `describe` block with 5 tests covering: template path used when enabled + SID present, free-text fallback when SID missing, disabled-by-default gate, status-to-SID mapping (shipped), and `processing` status (no WhatsApp template → always free-text SMS).

2. **Ran tests to confirm failure baseline** — 2 of the 5 new tests failed (the ones asserting `ContentSid=` was in the request body), while the 8 previously passing tests (5 Task 1 + 3 Task 2 fallback paths) all passed.

3. **Exported `formatAmount`** from `src/modules/sms/templates/order-sms.ts` by adding `export` to the function declaration (line 10).

4. **Updated `src/modules/sms/service.ts`:**
   - Added `formatAmount` to the existing import from `./templates/order-sms`.
   - Added `private static contentSidForStatus(status: OrderSmsStatus): string | undefined` — maps `shipped/delivered/canceled` to their respective `TWILIO_CONTENT_SID_ORDER_*` env vars; `processing` (and `default`) returns `undefined` (no WhatsApp template for that status).
   - Replaced `sendOrderConfirmation` with the branching version: reads `TWILIO_CONTENT_SID_ORDER_CONFIRMATION`, calls `sendTemplated` if WhatsApp is enabled and SID is set, otherwise falls through to `send` with the existing free-text body.
   - Replaced `sendOrderStatusUpdate` with the branching version: uses `contentSidForStatus`, calls `sendTemplated` if enabled and SID is set, otherwise falls through to the existing `orderStatusSms` + `send` path.

5. **Ran tests to confirm all pass** — 10/10 green.

6. **Committed** the 3 modified files.

## Test command and output

```
$env:TEST_TYPE="unit"; $env:NODE_OPTIONS="--experimental-vm-modules"; npx jest --silent --runInBand --forceExit
```

```
PASS src/modules/sms/__tests__/whatsapp-fallback.unit.spec.ts

Test Suites: 1 passed, 1 total
Tests:       10 passed, 10 total
Snapshots:   0 total
Time:        1.571 s
```

## Files changed

| File | Change |
|------|--------|
| `src/modules/sms/__tests__/whatsapp-fallback.unit.spec.ts` | Appended 5 Task 2 tests in a new `describe` block |
| `src/modules/sms/service.ts` | Added `formatAmount` to import; added `contentSidForStatus` static; replaced two helper methods |
| `src/modules/sms/templates/order-sms.ts` | Added `export` to `formatAmount` function declaration |

## Self-review checklist

- **Disabled-by-default**: `WHATSAPP_ENABLED` unset → `isWhatsappEnabled()` returns false → both helpers fall through to `send()` with free-text body. Byte-identical to pre-Task-2 behavior. Verified by "WHATSAPP_ENABLED unset" test.
- **Never-throws contract preserved**: both helpers delegate to `sendTemplated` (which catches internally) or `send` (which catches internally). No new throw paths introduced.
- **Subscribers not touched**: `order-placed-sms.ts` / `order-status-sms.ts` were not modified. They call the same helper signatures.
- **Non-Twilio gateways not touched**: `dispatch_` and all provider cases (arkesel/hubtel/mnotify/log) unchanged.
- **Only Task 2 files changed**: 3 files, exactly as the plan specifies. No env, docs, or memory files touched (those are Task 3).

## Concerns / deviations

None. Implementation is verbatim from the plan. The plan's note ("VERIFY this `To` shape and the ContentSid/ContentVariables params against current Twilio docs before relying on it in production") carries forward — this is a pre-existing caveat from Task 1's `sendTemplated` implementation, not introduced by Task 2.
