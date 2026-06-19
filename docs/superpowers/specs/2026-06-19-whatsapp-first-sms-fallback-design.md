# WhatsApp-first delivery with SMS fallback (Twilio) — Design

**Date:** 2026-06-19
**Status:** Approved (design) — pending implementation plan
**Area:** `backend/src/modules/sms/`
**Approach:** A — Twilio Messaging Service channel fallback (Twilio performs WhatsApp→SMS fallback)

## Goal

For order notifications, attempt delivery over **WhatsApp first** and fall back to
**SMS** when WhatsApp does not deliver. Use Twilio's native Messaging Service
channel fallback so Twilio owns the fallback decision, rather than building our own
delivery-status webhook + resend logic.

## Background / constraints (why the design looks like this)

1. **There is no reliable pre-send "is this number on WhatsApp?" lookup in Twilio.**
   So the design is *try WhatsApp, fall back to SMS*, not *check then choose*.
2. **WhatsApp delivery failures are asynchronous** (queued → undelivered via webhook),
   so a synchronous try/catch cannot detect "not on WhatsApp." Twilio's Messaging
   Service channel fallback handles this for us.
3. **Business-initiated WhatsApp messages require pre-approved Content Templates**
   (Meta-approved). Order confirmations/status updates are business-initiated, so
   each message type must map to an approved Twilio **Content Template** referenced by
   **Content SID** + numbered **Content Variables** — free text is not allowed over
   WhatsApp.

## Prerequisites (Twilio console / Meta — NOT code)

These are one-time, done in the Twilio console before WhatsApp can be switched on.
The code ships disabled-by-default and stays dormant (pure SMS) until these exist.

1. **WhatsApp sender** registered against the Twilio account (Meta WhatsApp Business
   Account). Console: Messaging → Senders → WhatsApp senders.
2. **Approved Content Templates** for each order message type. Console: Content
   Template Builder. Each template's variable order must match the mapping in this doc.
3. **Messaging Service** configured with **both** a WhatsApp sender and an SMS sender,
   with **channel fallback enabled** (WhatsApp → SMS). Its SID becomes
   `TWILIO_MESSAGING_SERVICE_SID`.

## Architecture

Extend the existing `SmsModuleService` (`backend/src/modules/sms/service.ts`) — **no
new module**. The current free-text Twilio/Arkesel/Hubtel/mnotify/log paths are
untouched. We add a *templated* send path alongside them and branch in the
high-level helpers.

### Config (env, disabled-by-default)

| Env var | Purpose |
|---|---|
| `WHATSAPP_ENABLED` | Master switch. Unset/`false` → behavior is byte-identical to today (pure SMS). |
| `TWILIO_MESSAGING_SERVICE_SID` | Must be the Messaging Service configured with WhatsApp + SMS senders **and channel fallback enabled**. (Already referenced for SMS; for WhatsApp it must be the fallback-configured one.) |
| `TWILIO_CONTENT_SID_ORDER_CONFIRMATION` | Content SID for the order-placed message. |
| `TWILIO_CONTENT_SID_ORDER_SHIPPED` | Content SID for the shipped/fulfilled message. |
| `TWILIO_CONTENT_SID_ORDER_DELIVERED` | Content SID for the delivered message. |
| `TWILIO_CONTENT_SID_ORDER_CANCELED` | Content SID for the canceled message. |

`isWhatsappEnabled()` returns true only when `WHATSAPP_ENABLED === "true"`,
`TWILIO_ACCOUNT_SID` + `TWILIO_AUTH_TOKEN` are present, and
`TWILIO_MESSAGING_SERVICE_SID` is set. A *missing per-type Content SID* does not
disable WhatsApp globally — it makes that one message type fall back to free-text SMS
(see branch below). Never throws; mirrors the module's existing philosophy.

### New method: `sendTemplated({ to, contentSid, variables, tag })`

- Normalizes `to` via `normalizeGhanaMsisdn` (unchanged).
- POSTs to `https://api.twilio.com/2010-04-01/Accounts/{sid}/Messages.json` with
  `MessagingServiceSid`, `ContentSid`, and `ContentVariables` (JSON string of
  `{ "1": "...", "2": "..." }`).
- Returns the same `SendSmsResult` contract (`sent` / `skipped` / `id` / `error`).
- **Never throws.** On non-2xx / Twilio error payload → logs + returns `{ sent: false, error }`.
- No status webhook — Twilio's channel fallback handles WhatsApp→SMS delivery.

### Branch in the high-level helpers

```
sendOrderConfirmation(to, ctx):
  if isWhatsappEnabled() and TWILIO_CONTENT_SID_ORDER_CONFIRMATION set:
     -> sendTemplated({ contentSid, variables: fromCtx(ctx), tag: "order-confirmation" })
  else:
     -> send({ body: orderPlacedSms(ctx), tag: "order-confirmation" })   # today's path

sendOrderStatusUpdate(to, status, ctx):
  contentSid = contentSidForStatus(status)   # shipped/delivered/canceled
  if isWhatsappEnabled() and contentSid set:
     -> sendTemplated({ contentSid, variables: fromCtx(ctx), tag: "order-"+status })
  else:
     -> send({ body: orderStatusSms(status, ctx), tag: "order-"+status })  # today's path
```

Subscribers (`order-placed-sms.ts`, `order-status-sms.ts`) **do not change** — they
keep calling the same two helpers.

### Content Variables mapping

The free-text templates (`orderPlacedSms` / `orderStatusSms` in
`templates/order-sms.ts`) continue to drive **pure-SMS mode** and the
not-configured fallback. For WhatsApp, `OrderSmsContext` fields map to numbered
`ContentVariables`. Exact variable order per template is documented during
implementation against the actual approved templates (each Twilio Content Template
fixes its own `{{1}}`, `{{2}}`… order). Placeholder mapping to confirm at build time:

| Variable | Source field |
|---|---|
| `1` | order display id |
| `2` | order total (formatted, e.g. `GH₵40.78`) |
| `3` | track-order URL (`FRONTEND_URL` + order ref) |

(Final set/order is fixed when the templates are authored; the code's `fromCtx`
mapping is written to match them.)

## Error handling

- Same contract as the existing `send()`: never throws; returns
  `{ sent, skipped?, id?, error? }`.
- `WHATSAPP_ENABLED` unset/false → never enters the templated path.
- WhatsApp enabled but a per-type Content SID missing → that message type falls back
  to today's free-text SMS (logged at warn).
- Twilio API error on a templated send → logged at error, `{ sent: false, error }`.

## Testing

Unit tests with `fetch` mocked:
- WhatsApp enabled + Content SID present → routes to `sendTemplated`, posts
  `MessagingServiceSid` + `ContentSid` + `ContentVariables`.
- WhatsApp enabled but Content SID missing for that type → falls back to free-text SMS.
- `WHATSAPP_ENABLED` unset → output is identical to current behavior (no templated call).
- `normalizeGhanaMsisdn` behavior unchanged.
- Templated send Twilio error → `{ sent: false, error }`, does not throw.

## Implementation notes to verify against current Twilio docs (at build time, not now)

- Exact `To` format for channel fallback (plain E.164 vs `whatsapp:` prefix).
- Precise channel-fallback send parameters — Twilio has revised the Content API +
  Messaging Service fallback shape; confirm via live Twilio docs (or context7) rather
  than memory before writing the `sendTemplated` request body.

## Scope guardrails (YAGNI — explicitly OUT)

- No delivery-status webhook / resend logic (that is Approach B).
- No "is-on-WhatsApp" lookup (does not exist).
- No new module; no changes to non-Twilio gateways (arkesel/hubtel/mnotify/log).
- No automation for authoring/approving WhatsApp templates.
- No status-change email templates (out of scope; unrelated).
```
