# WhatsApp-first delivery with SMS fallback (Twilio) — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Send order notifications over WhatsApp first and let Twilio fall back to SMS, by sending approved Content Templates through a fallback-configured Twilio Messaging Service — gated off by default so behavior is unchanged until WhatsApp is provisioned.

**Architecture:** Extend the existing `SmsModuleService` (no new module). Add a templated send path (`sendTemplated`) plus an `isWhatsappEnabled()` gate. The two high-level helpers (`sendOrderConfirmation`, `sendOrderStatusUpdate`) branch: when WhatsApp is enabled AND a Content SID exists for that message type, send the template; otherwise use today's free-text SMS path. Twilio's Messaging Service channel fallback handles the actual WhatsApp→SMS delivery decision, so no status webhook is needed.

**Tech Stack:** TypeScript, Medusa v2 module, Twilio Programmable Messaging REST API (via global `fetch`, no SDK), Jest + `@swc/jest` for unit tests.

**Design doc:** `backend/docs/superpowers/specs/2026-06-19-whatsapp-first-sms-fallback-design.md`

## Global Constraints

- **Never throws on send.** Every send path returns `SendSmsResult` (`{ sent, skipped?, id?, error? }`) and logs on failure — matches the existing module contract.
- **Disabled-by-default.** With `WHATSAPP_ENABLED` unset/`false`, behavior must be byte-identical to the current SMS-only flow.
- **No new runtime dependencies.** Use global `fetch` and `Buffer` exactly like the existing `dispatch_` Twilio path.
- **No new module, no changes to non-Twilio gateways** (arkesel/hubtel/mnotify/log) and **no subscriber changes** — `order-placed-sms.ts` / `order-status-sms.ts` keep calling the same helpers.
- **All file paths are relative to** `backend/` (the Medusa repo root where `medusa-config.ts` lives).
- Unit tests live at `src/**/__tests__/**/*.unit.spec.ts` and run with `npm run test:unit`.

---

### Task 1: WhatsApp templated send path on `SmsModuleService`

Adds the `isWhatsappEnabled()` gate and the `sendTemplated()` method, plus the test-runner bootstrap file so the unit suite can boot.

**Files:**
- Create: `integration-tests/setup.js` (test-runner bootstrap — referenced by `jest.config.js` `setupFiles`, currently missing)
- Create: `src/modules/sms/__tests__/whatsapp-fallback.unit.spec.ts`
- Modify: `src/modules/sms/service.ts` (add `SendTemplatedInput` type, `isWhatsappEnabled()`, `sendTemplated()`)

**Interfaces:**
- Consumes: existing `SmsModuleService` constructor `({ logger })`, `SendSmsResult` type, `normalizeGhanaMsisdn` static.
- Produces:
  - `isWhatsappEnabled(): boolean`
  - `sendTemplated(input: { to: string; contentSid: string; variables?: Record<string, string>; tag?: string }): Promise<SendSmsResult>`
  - exported type `SendTemplatedInput`

- [ ] **Step 1: Create the Jest bootstrap file so the runner can start**

`integration-tests/setup.js`:

```js
// Jest bootstrap. Referenced by jest.config.js `setupFiles`.
// Unit tests for the pure SMS module need no DB or global fixtures —
// this file exists so the runner can boot. Test env is loaded by
// loadEnv("test", ...) in jest.config.js.
module.exports = {}
```

- [ ] **Step 2: Write the failing test**

`src/modules/sms/__tests__/whatsapp-fallback.unit.spec.ts`:

```ts
import SmsModuleService, { SendTemplatedInput } from "../service"

const ORIGINAL_ENV = process.env

function makeService() {
  const logger = { info() {}, warn() {}, error() {} } as any
  return new SmsModuleService({ logger })
}

function okFetch(payload: any = { sid: "SM123" }, status = 201) {
  return jest.fn(async () => ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => payload,
  }))
}

function lastBody(fetchMock: jest.Mock): string {
  const call = fetchMock.mock.calls[fetchMock.mock.calls.length - 1]
  return call[1].body as string
}

describe("SmsModuleService — WhatsApp templated send", () => {
  beforeEach(() => {
    process.env = { ...ORIGINAL_ENV }
    process.env.SMS_ENABLED = "true"
    process.env.SMS_PROVIDER = "twilio"
    process.env.TWILIO_ACCOUNT_SID = "AC123"
    process.env.TWILIO_AUTH_TOKEN = "tok"
    process.env.TWILIO_MESSAGING_SERVICE_SID = "MG123"
    process.env.WHATSAPP_ENABLED = "true"
  })
  afterEach(() => {
    process.env = ORIGINAL_ENV
    jest.restoreAllMocks()
  })

  it("posts MessagingServiceSid + ContentSid + ContentVariables", async () => {
    const fetchMock = okFetch()
    ;(global as any).fetch = fetchMock
    const svc = makeService()

    const input: SendTemplatedInput = {
      to: "0240000000",
      contentSid: "HX123",
      variables: { "1": "PG-1", "2": "GH₵40.78" },
      tag: "order-confirmation",
    }
    const res = await svc.sendTemplated(input)

    expect(res).toEqual({ sent: true, id: "SM123" })
    const body = lastBody(fetchMock)
    expect(body).toContain("MessagingServiceSid=MG123")
    expect(body).toContain("ContentSid=HX123")
    expect(body).toContain("ContentVariables=")
    expect(body).toContain("To=%2B233240000000") // +233…
  })

  it("skips when WhatsApp is not enabled", async () => {
    process.env.WHATSAPP_ENABLED = "false"
    const fetchMock = okFetch()
    ;(global as any).fetch = fetchMock
    const svc = makeService()

    const res = await svc.sendTemplated({ to: "0240000000", contentSid: "HX123" })
    expect(res.sent).toBe(false)
    expect(res.skipped).toBe(true)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("skips when contentSid is missing", async () => {
    const fetchMock = okFetch()
    ;(global as any).fetch = fetchMock
    const svc = makeService()

    const res = await svc.sendTemplated({ to: "0240000000", contentSid: "" })
    expect(res.sent).toBe(false)
    expect(res.skipped).toBe(true)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("returns {sent:false,error} on Twilio error without throwing", async () => {
    const fetchMock = okFetch({ message: "bad template" }, 400)
    ;(global as any).fetch = fetchMock
    const svc = makeService()

    const res = await svc.sendTemplated({ to: "0240000000", contentSid: "HX123" })
    expect(res.sent).toBe(false)
    expect(res.error).toContain("bad template")
  })

  it("skips an unparseable recipient number", async () => {
    const fetchMock = okFetch()
    ;(global as any).fetch = fetchMock
    const svc = makeService()

    const res = await svc.sendTemplated({ to: "not-a-number", contentSid: "HX123" })
    expect(res.sent).toBe(false)
    expect(res.skipped).toBe(true)
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
```

- [ ] **Step 3: Run the test to verify it fails**

Run: `npm run test:unit`
Expected: FAIL — `svc.sendTemplated is not a function` (and `isWhatsappEnabled` undefined). NOT a setup/bootstrap error (Step 1 fixed that).

- [ ] **Step 4: Add the type, gate, and method to `service.ts`**

Add the input type next to the existing `SendSmsInput` (after the `SendSmsResult` type, around line 26):

```ts
export type SendTemplatedInput = {
  /** Recipient phone number in any common Ghana form; normalized internally. */
  to: string
  /** Twilio Content Template SID (HX…) — an approved WhatsApp template. */
  contentSid: string
  /** Numbered Content Variables for the template, e.g. { "1": "PG-1042" }. */
  variables?: Record<string, string>
  /** Tag for logging/telemetry only. */
  tag?: string
}
```

Add these two methods inside the class, immediately after `isEnabled()` (after line 105):

```ts
  /**
   * WhatsApp-first is enabled only when explicitly switched on AND the Twilio
   * account + a Messaging Service SID are present. The Messaging Service must be
   * configured in the Twilio console with a WhatsApp sender + an SMS sender and
   * channel fallback enabled — Twilio then performs WhatsApp→SMS fallback.
   * Independent of SMS_ENABLED (that gate covers our own free-text SMS path).
   */
  isWhatsappEnabled(): boolean {
    return (
      process.env.WHATSAPP_ENABLED === "true" &&
      !!process.env.TWILIO_ACCOUNT_SID &&
      !!process.env.TWILIO_AUTH_TOKEN &&
      !!process.env.TWILIO_MESSAGING_SERVICE_SID
    )
  }

  /**
   * Send an approved WhatsApp Content Template through the fallback-configured
   * Messaging Service. Twilio attempts WhatsApp and auto-falls-back to SMS on
   * undelivered, so there is no status webhook here. Never throws — same
   * success/skipped/error contract as `send`.
   */
  async sendTemplated(input: SendTemplatedInput): Promise<SendSmsResult> {
    if (!input.contentSid) {
      return { sent: false, skipped: true, error: "missing contentSid" }
    }
    if (!this.isWhatsappEnabled()) {
      this.logger_?.info?.(
        `[sms] whatsapp not enabled — skipped ${input.tag || "whatsapp"}`
      )
      return { sent: false, skipped: true, error: "whatsapp not enabled" }
    }

    const msisdn = SmsModuleService.normalizeGhanaMsisdn(input.to)
    if (!msisdn) {
      const error = `invalid recipient number "${input.to}"`
      this.logger_?.warn?.(`[sms] ${error} — skipped ${input.tag || "whatsapp"}`)
      return { sent: false, skipped: true, error }
    }

    try {
      const accountSid = process.env.TWILIO_ACCOUNT_SID as string
      // Channel fallback: send the plain E.164 number (no `whatsapp:` prefix) and
      // let the Messaging Service pick the channel. VERIFY this `To` shape and the
      // ContentSid/ContentVariables params against current Twilio docs before relying
      // on it in production (Twilio has revised the Content API + fallback params).
      const params = new URLSearchParams({
        To: `+${msisdn}`,
        MessagingServiceSid: process.env.TWILIO_MESSAGING_SERVICE_SID as string,
        ContentSid: input.contentSid,
      })
      if (input.variables && Object.keys(input.variables).length) {
        params.set("ContentVariables", JSON.stringify(input.variables))
      }
      const auth = Buffer.from(
        `${accountSid}:${process.env.TWILIO_AUTH_TOKEN}`
      ).toString("base64")
      const res = await fetch(
        `https://api.twilio.com/2010-04-01/Accounts/${accountSid}/Messages.json`,
        {
          method: "POST",
          headers: {
            Authorization: `Basic ${auth}`,
            "Content-Type": "application/x-www-form-urlencoded",
          },
          body: params.toString(),
        }
      )
      const json: any = await res.json().catch(() => ({}))
      if (!res.ok || json?.status === "failed" || json?.error_code) {
        throw new Error(
          json?.message || json?.error_message || `Twilio HTTP ${res.status}`
        )
      }
      this.logger_?.info?.(
        `[sms] sent ${input.tag || "whatsapp"} → ${msisdn} via whatsapp/messaging-service${json?.sid ? ` (${json.sid})` : ""}`
      )
      return { sent: true, id: json?.sid }
    } catch (err: any) {
      const msg = err?.message || String(err)
      this.logger_?.error?.(
        `[sms] templated send failed (${input.tag || "whatsapp"}): ${msg}`
      )
      return { sent: false, error: msg }
    }
  }
```

- [ ] **Step 5: Run the test to verify it passes**

Run: `npm run test:unit`
Expected: PASS — all 5 tests in `whatsapp-fallback.unit.spec.ts` green.

- [ ] **Step 6: Commit**

```bash
git add integration-tests/setup.js src/modules/sms/__tests__/whatsapp-fallback.unit.spec.ts src/modules/sms/service.ts
git commit -m "feat(sms): add WhatsApp templated send path via Twilio Messaging Service"
```

---

### Task 2: Branch the order helpers to WhatsApp-first, fall back to SMS

Routes `sendOrderConfirmation` / `sendOrderStatusUpdate` through `sendTemplated` when WhatsApp is enabled and a Content SID exists for the message type; otherwise keeps today's free-text SMS path.

**Files:**
- Modify: `src/modules/sms/templates/order-sms.ts` (export `formatAmount` so the helper can build the total variable)
- Modify: `src/modules/sms/service.ts` (import `formatAmount`; add `contentSidForStatus`; branch the two helpers)
- Modify: `src/modules/sms/__tests__/whatsapp-fallback.unit.spec.ts` (add helper-routing tests)

**Interfaces:**
- Consumes: `isWhatsappEnabled()`, `sendTemplated()` from Task 1; `orderPlacedSms`, `orderStatusSms`, `OrderSmsContext`, `OrderSmsStatus` from `templates/order-sms`.
- Produces:
  - exported `formatAmount(amount: number, currencyCode?: string): string` from `templates/order-sms.ts`
  - private static `contentSidForStatus(status: OrderSmsStatus): string | undefined`
  - unchanged public signatures `sendOrderConfirmation(to, ctx)` / `sendOrderStatusUpdate(to, status, ctx)`

- [ ] **Step 1: Write the failing helper-routing tests**

Append to `src/modules/sms/__tests__/whatsapp-fallback.unit.spec.ts` (inside the same top-level `describe`, or a new sibling `describe`):

```ts
describe("SmsModuleService — order helpers route WhatsApp-first", () => {
  beforeEach(() => {
    process.env = { ...ORIGINAL_ENV }
    process.env.SMS_ENABLED = "true"
    process.env.SMS_PROVIDER = "twilio"
    process.env.TWILIO_ACCOUNT_SID = "AC123"
    process.env.TWILIO_AUTH_TOKEN = "tok"
    process.env.TWILIO_MESSAGING_SERVICE_SID = "MG123"
    process.env.WHATSAPP_ENABLED = "true"
  })
  afterEach(() => {
    process.env = ORIGINAL_ENV
    jest.restoreAllMocks()
  })

  it("order confirmation uses the template when enabled + SID present", async () => {
    process.env.TWILIO_CONTENT_SID_ORDER_CONFIRMATION = "HXconf"
    const fetchMock = okFetch()
    ;(global as any).fetch = fetchMock
    const svc = makeService()

    await svc.sendOrderConfirmation("0240000000", {
      orderNumber: "PG-1",
      total: 40.78,
      currencyCode: "ghs",
      trackUrl: "https://x/track",
    })

    const body = lastBody(fetchMock)
    expect(body).toContain("ContentSid=HXconf")
    expect(body).toContain("ContentVariables=")
    expect(body).not.toContain("Body=") // not the free-text path
  })

  it("order confirmation falls back to free-text SMS when no Content SID", async () => {
    delete process.env.TWILIO_CONTENT_SID_ORDER_CONFIRMATION
    const fetchMock = okFetch()
    ;(global as any).fetch = fetchMock
    const svc = makeService()

    await svc.sendOrderConfirmation("0240000000", { orderNumber: "PG-1" })

    const body = lastBody(fetchMock)
    expect(body).toContain("Body=") // free-text SMS
    expect(body).not.toContain("ContentSid")
  })

  it("WHATSAPP_ENABLED unset → free-text SMS (unchanged behavior)", async () => {
    delete process.env.WHATSAPP_ENABLED
    process.env.TWILIO_CONTENT_SID_ORDER_CONFIRMATION = "HXconf"
    const fetchMock = okFetch()
    ;(global as any).fetch = fetchMock
    const svc = makeService()

    await svc.sendOrderConfirmation("0240000000", { orderNumber: "PG-1" })

    const body = lastBody(fetchMock)
    expect(body).toContain("Body=")
    expect(body).not.toContain("ContentSid")
  })

  it("status update maps shipped → its Content SID", async () => {
    process.env.TWILIO_CONTENT_SID_ORDER_SHIPPED = "HXship"
    const fetchMock = okFetch()
    ;(global as any).fetch = fetchMock
    const svc = makeService()

    await svc.sendOrderStatusUpdate("0240000000", "shipped", {
      orderNumber: "PG-1",
      trackUrl: "https://x/track",
    })

    const body = lastBody(fetchMock)
    expect(body).toContain("ContentSid=HXship")
  })

  it("status 'processing' has no template → free-text SMS even when enabled", async () => {
    const fetchMock = okFetch()
    ;(global as any).fetch = fetchMock
    const svc = makeService()

    await svc.sendOrderStatusUpdate("0240000000", "processing", { orderNumber: "PG-1" })

    const body = lastBody(fetchMock)
    expect(body).toContain("Body=")
    expect(body).not.toContain("ContentSid")
  })
})
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npm run test:unit`
Expected: FAIL — confirmation/status still post `Body=` (free text) because the helpers don't yet branch; `ContentSid` assertions fail.

- [ ] **Step 3: Export `formatAmount` from the templates file**

In `src/modules/sms/templates/order-sms.ts`, change the function declaration (line 10) to export it:

```ts
/** Ghana-friendly currency string (GH₵) for the small totals shown in SMS. */
export function formatAmount(amount: number, currencyCode = "ghs"): string {
```

- [ ] **Step 4: Branch the helpers in `service.ts`**

Update the import at the top of `src/modules/sms/service.ts` to include `formatAmount`:

```ts
import {
  orderPlacedSms,
  orderStatusSms,
  formatAmount,
  OrderSmsContext,
  OrderSmsStatus,
} from "./templates/order-sms"
```

Add this private static helper inside the class (next to `normalizeGhanaMsisdn`):

```ts
  /** Map an order status to its WhatsApp Content Template SID env var.
   *  "processing" has no WhatsApp template (SMS-only), so returns undefined. */
  private static contentSidForStatus(status: OrderSmsStatus): string | undefined {
    switch (status) {
      case "shipped":
        return process.env.TWILIO_CONTENT_SID_ORDER_SHIPPED
      case "delivered":
        return process.env.TWILIO_CONTENT_SID_ORDER_DELIVERED
      case "canceled":
        return process.env.TWILIO_CONTENT_SID_ORDER_CANCELED
      default:
        return undefined
    }
  }
```

Replace the existing `sendOrderConfirmation` (lines 262-267) with:

```ts
  async sendOrderConfirmation(
    to: string,
    ctx: OrderSmsContext & { total?: number; currencyCode?: string }
  ) {
    const contentSid = process.env.TWILIO_CONTENT_SID_ORDER_CONFIRMATION
    if (this.isWhatsappEnabled() && contentSid) {
      const variables: Record<string, string> = { "1": ctx.orderNumber }
      if (typeof ctx.total === "number") {
        variables["2"] = formatAmount(ctx.total, ctx.currencyCode)
      }
      if (ctx.trackUrl) variables["3"] = ctx.trackUrl
      return this.sendTemplated({ to, contentSid, variables, tag: "order-confirmation" })
    }
    return this.send({ to, body: orderPlacedSms(ctx), tag: "order-confirmation" })
  }
```

Replace the existing `sendOrderStatusUpdate` (lines 269-277) with:

```ts
  async sendOrderStatusUpdate(
    to: string,
    status: OrderSmsStatus,
    ctx: OrderSmsContext
  ) {
    const contentSid = SmsModuleService.contentSidForStatus(status)
    if (this.isWhatsappEnabled() && contentSid) {
      const variables: Record<string, string> = { "1": ctx.orderNumber }
      if (ctx.trackUrl) variables["2"] = ctx.trackUrl
      return this.sendTemplated({ to, contentSid, variables, tag: `order-${status}` })
    }
    const body = orderStatusSms(status, ctx)
    if (!body) return { sent: false, skipped: true, error: `no template for "${status}"` }
    return this.send({ to, body, tag: `order-${status}` })
  }
```

- [ ] **Step 5: Run the tests to verify they pass**

Run: `npm run test:unit`
Expected: PASS — all tests in `whatsapp-fallback.unit.spec.ts` green (Task 1 + Task 2 blocks).

- [ ] **Step 6: Commit**

```bash
git add src/modules/sms/templates/order-sms.ts src/modules/sms/service.ts src/modules/sms/__tests__/whatsapp-fallback.unit.spec.ts
git commit -m "feat(sms): route order notifications WhatsApp-first with SMS fallback"
```

---

### Task 3: Document env vars, prerequisites, and update memory

No code/tests — documents the new switches and the Twilio console prerequisites so the feature can be turned on, and records the change in project memory.

**Files:**
- Modify: `.env.template` (add the WhatsApp section)
- Modify: `backend/CLAUDE.md` (Notifications section)
- Modify: `C:\Users\Steve😎\.claude\projects\c--Users-Steve---Documents-Personal-projects-Packaging-General\memory\twilio-notifications.md`
- Modify: `C:\Users\Steve😎\.claude\projects\c--Users-Steve---Documents-Personal-projects-Packaging-General\memory\progress-log.md`

- [ ] **Step 1: Add the WhatsApp block to `.env.template`**

Insert immediately after the SMS block (after the `SMS_CLIENT_SECRET=` line, before the `FRONTEND_URL` line):

```bash

# ── WhatsApp-first delivery (Twilio Messaging Service channel fallback) ───
# When WHATSAPP_ENABLED=true, order notifications are sent as approved WhatsApp
# Content Templates through TWILIO_MESSAGING_SERVICE_SID, and Twilio falls back
# to SMS automatically if WhatsApp is undelivered. Requires (one-time, in the
# Twilio console): a WhatsApp sender, Meta-approved Content Templates, and a
# Messaging Service that has BOTH a WhatsApp sender and an SMS sender with
# channel fallback enabled. Leave WHATSAPP_ENABLED unset/false to keep pure SMS.
# If a per-type Content SID is unset, that message type falls back to plain SMS.
WHATSAPP_ENABLED=false
TWILIO_CONTENT_SID_ORDER_CONFIRMATION=
TWILIO_CONTENT_SID_ORDER_SHIPPED=
TWILIO_CONTENT_SID_ORDER_DELIVERED=
TWILIO_CONTENT_SID_ORDER_CANCELED=
```

- [ ] **Step 2: Update the Notifications section of `backend/CLAUDE.md`**

Under "## Notifications (Twilio + SendGrid)", add a bullet after the **SMS** bullet:

```markdown
- **WhatsApp-first** (optional, `modules/sms`): `WHATSAPP_ENABLED=true` + `TWILIO_MESSAGING_SERVICE_SID` (a Messaging Service with a WhatsApp **and** SMS sender + channel fallback enabled) + `TWILIO_CONTENT_SID_ORDER_{CONFIRMATION,SHIPPED,DELIVERED,CANCELED}` (Meta-approved Content Templates). Helpers send the template via `sendTemplated`; Twilio does WhatsApp→SMS fallback. Disabled-by-default: unset → pure SMS. Missing per-type Content SID → that message falls back to free-text SMS.
```

- [ ] **Step 3: Update the `twilio-notifications` memory**

In `twilio-notifications.md`, under "## SMS — custom `backend/src/modules/sms/`", append:

```markdown

**WhatsApp-first (2026-06-19):** `SmsModuleService.sendTemplated({to,contentSid,variables,tag})` + `isWhatsappEnabled()`. Helpers branch WhatsApp-first→SMS fallback via Twilio Messaging Service **channel fallback** (Twilio owns the fallback; no status webhook). Env: `WHATSAPP_ENABLED`, `TWILIO_MESSAGING_SERVICE_SID` (WhatsApp+SMS senders, fallback on), `TWILIO_CONTENT_SID_ORDER_{CONFIRMATION,SHIPPED,DELIVERED,CANCELED}`. Disabled-by-default; missing per-type SID → free-text SMS. Prereqs are Twilio-console: WhatsApp sender + Meta-approved Content Templates. ⚠ verify the `To`/Content params against live Twilio docs before prod.
```

- [ ] **Step 4: Add a `progress-log.md` entry**

Add a dated entry (2026-06-19) noting: WhatsApp-first delivery with SMS fallback implemented in the SMS module (Twilio Messaging Service channel fallback), shipped disabled-by-default; remaining work is client-side Twilio onboarding (WhatsApp sender + approved Content Templates + fallback-configured Messaging Service) and setting the env vars on Render, then a live test.

- [ ] **Step 5: Commit (code repo only)**

```bash
git add .env.template CLAUDE.md
git commit -m "docs(sms): document WhatsApp-first env vars and Twilio prerequisites"
```

Note: the two memory files live outside the git repo (`~/.claude/...`) — they are saved, not committed.

---

## Verification (after all tasks)

- `npm run test:unit` → all green.
- Grep check: `WHATSAPP_ENABLED` appears in `service.ts`, `.env.template`, and `backend/CLAUDE.md`.
- Manual sanity (optional, requires real Twilio WhatsApp setup): set the env vars on a dev box and run a test order through `order.placed` → confirm a WhatsApp message arrives and an off-WhatsApp number receives SMS instead.

## Out of scope (per design — do NOT add)

- Delivery-status webhook / app-level resend (that is Approach B).
- Any "is-on-WhatsApp" lookup (does not exist in Twilio).
- New module; changes to arkesel/hubtel/mnotify/log; subscriber changes.
- Authoring/approving the WhatsApp templates (Twilio console / Meta task).
