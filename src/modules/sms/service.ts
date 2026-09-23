import { Logger } from "@medusajs/framework/types"
import { MedusaService } from "@medusajs/framework/utils"

import SmsMessage from "./models/sms-message"
import {
  orderPlacedSms,
  orderStatusSms,
  formatAmount,
  OrderSmsContext,
  OrderSmsStatus,
} from "./templates/order-sms"

type Deps = { logger?: Logger }

export type SendSmsInput = {
  /** Recipient phone number in any common Ghana form; normalized internally. */
  to: string
  /** Message body (plain text). */
  body: string
  /** Tag for logging/telemetry only. */
  tag?: string
  /** Owning order, recorded on the sms_message row for the admin. */
  orderId?: string
}

export type SendSmsResult = {
  sent: boolean
  skipped?: boolean
  id?: string
  error?: string
}

export type SendTemplatedInput = {
  /** Recipient phone number in any common Ghana form; normalized internally. */
  to: string
  /** Twilio Content Template SID (HX…) — an approved WhatsApp template. */
  contentSid: string
  /** Numbered Content Variables for the template, e.g. { "1": "PG-1042" }. */
  variables?: Record<string, string>
  /** Tag for logging/telemetry only. */
  tag?: string
  /** Owning order, recorded on the sms_message row for the admin. */
  orderId?: string
}

export type DeliveryStatusInput = {
  provider: SmsProvider
  /** The gateway's message id (Arkesel UUID / Twilio SM… sid). */
  providerId: string
  /** Provider status string, any case (stored lower-cased). */
  status: string
}

/** Supported SMS gateways. All are plain HTTPS REST — no SDK needed.
 *  `twilio` is the historical default; `arkesel` is the Ghana gateway the
 *  project moved to on 2026-09-03. Hubtel/mNotify are kept behind the same
 *  interface. `log` writes the message to the logger instead of sending
 *  (dev/CI). */
export type SmsProvider = "twilio" | "arkesel" | "hubtel" | "mnotify" | "log"

/** WhatsApp channel providers. Only Twilio (Messaging Service + Content
 *  Templates) is implemented; `off` disables the channel. An Arkesel/KOVA IQ
 *  adapter is the planned phase 2. */
type WhatsappProvider = "twilio" | "off"

/** Human reason for the bodiless HTTP errors Arkesel's v2 API documents. */
const ARKESEL_HTTP_REASONS: Record<number, string> = {
  401: "authentication failed",
  402: "insufficient balance",
  403: "inactive gateway",
  422: "validation error",
}

/** Arkesel legacy v1 status codes (developers.arkesel.com → SMS V1). v1 answers
 *  HTTP 200 with `{ code: "ok" | "<code>", message? }`. */
const ARKESEL_V1_CODES: Record<string, string> = {
  "100": "bad gateway request",
  "101": "wrong action",
  "102": "authentication failed",
  "103": "invalid phone number",
  "104": "phone coverage not active",
  "105": "insufficient balance",
  "106": "invalid sender ID",
  "109": "invalid schedule time",
  "111": "SMS contains a spam word, held for approval",
}

/**
 * Shared SMS service. Wraps an SMS gateway so subscribers/routes can send
 * transactional text messages without knowing the provider. Mirrors the email
 * module: provider-agnostic, disabled-by-default, and NEVER throws on send.
 *
 * Every accepted message is recorded as an `sms_message` row (provider id,
 * order, tag, status) so a provider delivery callback can update it later
 * and the admin can show per-order notification status. Recording never
 * blocks a send — a DB failure is logged and the message still counts as sent.
 *
 * Config (all from env):
 *   SMS_ENABLED                 ("false" disables sending — logs only; default off until creds set)
 *   SMS_PROVIDER                twilio | arkesel | hubtel | mnotify | log   (default: twilio)
 *   SMS_SENDER_ID               Alphanumeric sender ID for the Ghana-local gateways, <=11 chars (default "PackGen")
 *
 *   ── Arkesel (current production gateway) ──
 *   SMS_API_KEY                 Arkesel API key (dashboard → SMS API)
 *   SMS_ARKESEL_API             v2 (default) | v1 — v1 = legacy GET /sms/api?action=send-sms; no message
 *                               id, no delivery callback. See `arkeselV1_` for why it exists.
 *   SMS_SANDBOX                 "true" → Arkesel sandbox: accepted + visible in the SMS history, never
 *                               forwarded to the networks, never billed. Use on staging / first deploy.
 *   SMS_CALLBACK_SECRET         Unguessable token; with MEDUSA_BACKEND_URL set, every send registers
 *                               <MEDUSA_BACKEND_URL>/webhooks/arkesel/sms-status/<secret> as the
 *                               delivery-report callback. Unset → no callback, rows stay "sent".
 *
 *   ── Twilio (SMS fallback provider + WhatsApp channel) ──
 *   TWILIO_ACCOUNT_SID          Account SID (ACxx…) — always required; identifies the account in the request URL
 *   TWILIO_API_KEY_SID          API Key SID (SKxx…)   ┐ PREFERRED auth. Scoped + rotatable;
 *   TWILIO_API_KEY_SECRET       API Key secret         ┘ used as Basic-auth user:pass when both set.
 *   TWILIO_AUTH_TOKEN           Account auth token — fallback auth, used only if no API key is set
 *   TWILIO_FROM                 Sending number in E.164 (+1…) or an approved alphanumeric sender ID
 *   TWILIO_MESSAGING_SERVICE_SID Optional Messaging Service SID (MGxx…) used instead of TWILIO_FROM
 *
 *   ── WhatsApp channel (independent of SMS_PROVIDER) ──
 *   WHATSAPP_ENABLED            "true" switches the WhatsApp-first path on
 *   WHATSAPP_PROVIDER           twilio | off (default: twilio)
 *
 *   ── Other Ghana-local alternatives ──
 *   SMS_API_KEY                 also used by mNotify
 *   SMS_CLIENT_ID               Hubtel client id
 *   SMS_CLIENT_SECRET           Hubtel client secret
 *
 *   FRONTEND_URL                Storefront base URL (used for the track-order link)
 */
class SmsModuleService extends MedusaService({ SmsMessage }) {
  protected readonly logger_?: Logger
  protected readonly provider_: SmsProvider
  protected readonly whatsappProvider_: WhatsappProvider
  protected readonly senderId_: string
  protected configError_: string | null = null

  constructor(container: Deps & Record<string, unknown>) {
    // eslint-disable-next-line prefer-rest-params
    super(...arguments)
    this.logger_ = container.logger
    this.provider_ = (process.env.SMS_PROVIDER || "twilio") as SmsProvider
    this.whatsappProvider_ = (process.env.WHATSAPP_PROVIDER || "twilio") as WhatsappProvider
    this.senderId_ = (process.env.SMS_SENDER_ID || "PackGen").slice(0, 11)

    if (this.provider_ !== "log") {
      const missing = this.missingCreds_()
      if (missing) {
        this.configError_ = `SMS provider "${this.provider_}" is missing ${missing}, so messages will be skipped.`
        this.logger_?.warn?.(`[sms] ${this.configError_}`)
      }
    }
  }

  private missingCreds_(): string | null {
    switch (this.provider_) {
      case "twilio": {
        const missing: string[] = []
        if (!process.env.TWILIO_ACCOUNT_SID) missing.push("TWILIO_ACCOUNT_SID")
        if (!SmsModuleService.hasTwilioAuth_())
          missing.push("TWILIO_API_KEY_SID+TWILIO_API_KEY_SECRET or TWILIO_AUTH_TOKEN")
        if (!process.env.TWILIO_FROM && !process.env.TWILIO_MESSAGING_SERVICE_SID)
          missing.push("TWILIO_FROM or TWILIO_MESSAGING_SERVICE_SID")
        return missing.length ? missing.join(", ") : null
      }
      case "arkesel":
      case "mnotify":
        return process.env.SMS_API_KEY ? null : "SMS_API_KEY"
      case "hubtel":
        return process.env.SMS_CLIENT_ID && process.env.SMS_CLIENT_SECRET
          ? null
          : "SMS_CLIENT_ID/SMS_CLIENT_SECRET"
      default:
        return null
    }
  }

  isEnabled(): boolean {
    return process.env.SMS_ENABLED !== "false" && this.configError_ == null
  }

  /**
   * WhatsApp-first is enabled only when explicitly switched on AND the Twilio
   * account + a Messaging Service SID are present. The Messaging Service must be
   * configured in the Twilio console with a WhatsApp sender + an SMS sender and
   * channel fallback enabled — Twilio then performs WhatsApp→SMS fallback.
   * Independent of SMS_ENABLED and of SMS_PROVIDER: the WhatsApp channel has
   * its own provider switch (WHATSAPP_PROVIDER) so SMS can run on Arkesel while
   * WhatsApp stays on Twilio.
   */
  isWhatsappEnabled(): boolean {
    return (
      process.env.WHATSAPP_ENABLED === "true" &&
      this.whatsappProvider_ === "twilio" &&
      !!process.env.TWILIO_ACCOUNT_SID &&
      SmsModuleService.hasTwilioAuth_() &&
      !!process.env.TWILIO_MESSAGING_SERVICE_SID
    )
  }

  /** True when Twilio Basic-auth credentials are present: either an API key
   *  (SID + secret) or the account auth token. */
  private static hasTwilioAuth_(): boolean {
    return (
      (!!process.env.TWILIO_API_KEY_SID && !!process.env.TWILIO_API_KEY_SECRET) ||
      !!process.env.TWILIO_AUTH_TOKEN
    )
  }

  /** Base64 Basic-auth header value for Twilio. Prefers an API key (SK… SID +
   *  secret) over the account auth token — API keys are scoped and can be rotated
   *  or revoked without touching the account. The Account SID still identifies the
   *  account in the request URL regardless of which credential authenticates. */
  private static twilioBasicAuth_(): string {
    const keySid = process.env.TWILIO_API_KEY_SID
    const keySecret = process.env.TWILIO_API_KEY_SECRET
    const useApiKey = !!keySid && !!keySecret
    const user = useApiKey ? keySid : process.env.TWILIO_ACCOUNT_SID
    const pass = useApiKey ? keySecret : process.env.TWILIO_AUTH_TOKEN
    return Buffer.from(`${user}:${pass}`).toString("base64")
  }

  /** Delivery-report URL registered with Arkesel per send, or null when the
   *  callback is not configured. The secret is the only guard on that route. */
  private static arkeselCallbackUrl_(): string | null {
    const base = process.env.MEDUSA_BACKEND_URL
    const secret = process.env.SMS_CALLBACK_SECRET
    if (!base || !secret) return null
    return `${base.replace(/\/+$/, "")}/webhooks/arkesel/sms-status/${encodeURIComponent(secret)}`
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
      // Channel fallback (verified vs Twilio docs 2026-07-07): WhatsApp senders are
      // selected ONLY when `To` has the `whatsapp:` prefix — a plain E.164 routes
      // straight to an SMS sender and never attempts WhatsApp. With the Messaging
      // Service's "WhatsApp fallback to SMS" toggle on, a failed WhatsApp template
      // message is re-sent as SMS from the pool automatically.
      const params = new URLSearchParams({
        To: `whatsapp:+${msisdn}`,
        MessagingServiceSid: process.env.TWILIO_MESSAGING_SERVICE_SID as string,
        ContentSid: input.contentSid,
      })
      if (input.variables && Object.keys(input.variables).length) {
        params.set("ContentVariables", JSON.stringify(input.variables))
      }
      const auth = SmsModuleService.twilioBasicAuth_()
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
      await this.record_({
        provider: "twilio",
        provider_id: json?.sid ?? null,
        order_id: input.orderId ?? null,
        tag: input.tag ?? null,
        recipient: msisdn,
        status: "sent",
      })
      return { sent: true, id: json?.sid }
    } catch (err: any) {
      const msg = err?.message || String(err)
      this.logger_?.error?.(
        `[sms] templated send failed (${input.tag || "whatsapp"}): ${msg}`
      )
      return { sent: false, error: msg }
    }
  }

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

  /**
   * Normalize a Ghana phone number to MSISDN (`233XXXXXXXXX`, 12 digits) which
   * every Ghana gateway accepts. Handles `+233…`, `0244…`, `233…`, and bare
   * 9-digit subscriber numbers. Returns null if it can't form a plausible number.
   */
  static normalizeGhanaMsisdn(raw?: string | null): string | null {
    if (!raw) return null
    let d = String(raw).replace(/\D/g, "")
    if (!d) return null
    if (d.startsWith("233") && d.length === 12) return d
    if (d.startsWith("00233")) d = d.slice(2)
    if (d.startsWith("233") && d.length === 12) return d
    if (d.startsWith("0") && d.length === 10) return "233" + d.slice(1)
    if (d.length === 9) return "233" + d // subscriber number, missing leading 0
    if (d.startsWith("233") && d.length > 12) return d.slice(0, 12)
    return null
  }

  /** Low-level send. Never throws — returns success/skipped + reason. */
  async send(input: SendSmsInput): Promise<SendSmsResult> {
    if (process.env.SMS_ENABLED === "false") {
      this.logger_?.info?.(`[sms] SMS_ENABLED=false — skipped ${input.tag || "sms"}`)
      return { sent: false, skipped: true, error: "SMS_ENABLED=false" }
    }
    if (this.configError_) {
      this.logger_?.warn?.(`[sms] not configured — skipped ${input.tag || "sms"}`)
      return { sent: false, skipped: true, error: this.configError_ }
    }

    const msisdn = SmsModuleService.normalizeGhanaMsisdn(input.to)
    if (!msisdn) {
      const error = `invalid recipient number "${input.to}"`
      this.logger_?.warn?.(`[sms] ${error} — skipped ${input.tag || "sms"}`)
      return { sent: false, skipped: true, error }
    }

    try {
      const id = await this.dispatch_(msisdn, input.body)
      this.logger_?.info?.(
        `[sms] sent ${input.tag || "sms"} → ${msisdn} via ${this.provider_}${id ? ` (${id})` : ""}`
      )
      if (this.provider_ !== "log") {
        await this.record_({
          provider: this.provider_,
          provider_id: id ?? null,
          order_id: input.orderId ?? null,
          tag: input.tag ?? null,
          recipient: msisdn,
          status: "sent",
        })
      }
      return { sent: true, id }
    } catch (err: any) {
      const msg = err?.message || String(err)
      this.logger_?.error?.(`[sms] send failed (${input.tag || "sms"}): ${msg}`)
      return { sent: false, error: msg }
    }
  }

  /** Persist an accepted message. Never throws — the send already happened. */
  private async record_(row: {
    provider: SmsProvider
    provider_id: string | null
    order_id: string | null
    tag: string | null
    recipient: string
    status: string
  }): Promise<void> {
    try {
      await this.createSmsMessages(row)
    } catch (err: any) {
      this.logger_?.warn?.(
        `[sms] could not record ${row.tag || "message"} (${row.provider_id || "no id"}): ${err?.message || err}`
      )
    }
  }

  /**
   * Apply a provider delivery report to the recorded message. Returns
   * "updated" when a row matched, "unknown" otherwise (the route answers 200
   * either way so the provider stops retrying). Throws on DB failure — the
   * route's error handler turns that into a 500, which IS what we want the
   * provider to retry.
   */
  async recordDeliveryStatus(input: DeliveryStatusInput): Promise<"updated" | "unknown"> {
    const [row] = await this.listSmsMessages({
      provider: input.provider,
      provider_id: input.providerId,
    })
    if (!row) return "unknown"
    const status = input.status.toLowerCase()
    await this.updateSmsMessages({
      id: row.id,
      status,
      delivered_at: status === "delivered" ? new Date() : null,
    })
    return "updated"
  }

  /**
   * Arkesel legacy v1 send. Kept because, on 2026-09-11, the v2 endpoint
   * accepted + BILLED three real messages on this account that then never
   * appeared in SMS history, never reached the network and never fired the
   * callback, while the same message via v1 was DELIVERED in seconds. v1 is
   * a GET with the key in the query string, returns no message id and has no
   * delivery callback, so rows recorded from this path keep `provider_id`
   * null and stay at "sent". Selected with SMS_ARKESEL_API=v1; flip back to
   * v2 (the default) once Arkesel resolves the v2 behaviour.
   */
  private async arkeselV1_(msisdn: string, body: string): Promise<undefined> {
    const params = new URLSearchParams({
      action: "send-sms",
      api_key: process.env.SMS_API_KEY as string,
      to: msisdn,
      from: this.senderId_,
      sms: body,
    })
    const res = await fetch(`https://sms.arkesel.com/sms/api?${params.toString()}`)
    const json: any = await res.json().catch(() => ({}))
    const code = json?.code != null ? String(json.code) : ""
    if (!res.ok || code !== "ok") {
      const reason = ARKESEL_V1_CODES[code]
      throw new Error(
        json?.message ||
          (code
            ? `Arkesel v1 code ${code}${reason ? ` (${reason})` : ""}`
            : `Arkesel v1 HTTP ${res.status}`)
      )
    }
    return undefined
  }

  /** Provider dispatch. Throws on transport/API failure so `send` can log it. */
  private async dispatch_(msisdn: string, body: string): Promise<string | undefined> {
    switch (this.provider_) {
      case "log":
        this.logger_?.info?.(`[sms:log] to=${msisdn} from=${this.senderId_} body="${body}"`)
        return "log"

      case "twilio": {
        // Twilio wants E.164 with the leading "+"; normalizeGhanaMsisdn drops it.
        const accountSid = process.env.TWILIO_ACCOUNT_SID as string
        const params = new URLSearchParams({ To: `+${msisdn}`, Body: body })
        if (process.env.TWILIO_MESSAGING_SERVICE_SID) {
          params.set("MessagingServiceSid", process.env.TWILIO_MESSAGING_SERVICE_SID)
        } else {
          params.set("From", process.env.TWILIO_FROM as string)
        }
        const auth = SmsModuleService.twilioBasicAuth_()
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
        // Twilio returns the message resource with `sid`; failures carry
        // `message`/`code` and a non-2xx status.
        if (!res.ok || json?.status === "failed" || json?.error_code) {
          throw new Error(
            json?.message || json?.error_message || `Twilio HTTP ${res.status}`
          )
        }
        return json?.sid
      }

      case "arkesel": {
        if (process.env.SMS_ARKESEL_API === "v1") {
          return this.arkeselV1_(msisdn, body)
        }
        // Arkesel SMS v2 (developers.arkesel.com, verified 2026-09-03):
        //   POST https://sms.arkesel.com/api/v2/sms/send, header `api-key`,
        //   body { sender (<=11 chars), message, recipients: ["233…"],
        //         sandbox?: true, callback_url?: string }
        //   200 → { status: "success", data: [ { recipient, id }, …,
        //                                       { "invalid numbers": [...] } ] }
        //   401/402/403/422/500 → { status: "error", message } (body may be empty)
        const payload: Record<string, unknown> = {
          sender: this.senderId_,
          message: body,
          recipients: [msisdn],
        }
        if (process.env.SMS_SANDBOX === "true") payload.sandbox = true
        const callbackUrl = SmsModuleService.arkeselCallbackUrl_()
        if (callbackUrl) payload.callback_url = callbackUrl

        const res = await fetch("https://sms.arkesel.com/api/v2/sms/send", {
          method: "POST",
          headers: {
            "api-key": process.env.SMS_API_KEY as string,
            "Content-Type": "application/json",
          },
          body: JSON.stringify(payload),
        })
        const json: any = await res.json().catch(() => ({}))
        if (!res.ok || (json?.status && json.status !== "success")) {
          const reason = ARKESEL_HTTP_REASONS[res.status]
          throw new Error(
            json?.message || `Arkesel HTTP ${res.status}${reason ? ` (${reason})` : ""}`
          )
        }

        // A 200 is per-request, not per-recipient: a bad number comes back as
        // an "invalid numbers" entry in `data` with no id. Never treat that as
        // sent — the customer would silently get nothing.
        const rows: any[] = Array.isArray(json?.data) ? json.data : []
        const accepted = rows.filter((r) => r && typeof r.id === "string" && r.id)
        const hit =
          accepted.find((r) => r.recipient === msisdn) ??
          (accepted.length === 1 ? accepted[0] : undefined)
        if (hit) return hit.id
        const invalid: string[] = rows.flatMap((r) => r?.["invalid numbers"] ?? [])
        if (invalid.includes(msisdn)) {
          throw new Error(`Arkesel rejected ${msisdn} as an invalid number`)
        }
        throw new Error("Arkesel returned no message id for the recipient")
      }

      case "mnotify": {
        const url = `https://api.mnotify.com/api/sms/quick?key=${encodeURIComponent(
          process.env.SMS_API_KEY as string
        )}`
        const res = await fetch(url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            recipient: [msisdn],
            sender: this.senderId_,
            message: body,
          }),
        })
        const json: any = await res.json().catch(() => ({}))
        if (!res.ok || (json?.code && String(json.code) !== "2000")) {
          throw new Error(json?.message || `mNotify HTTP ${res.status}`)
        }
        return json?.summary?._id || json?.message_id
      }

      case "hubtel": {
        const params = new URLSearchParams({
          clientid: process.env.SMS_CLIENT_ID as string,
          clientsecret: process.env.SMS_CLIENT_SECRET as string,
          from: this.senderId_,
          to: msisdn,
          content: body,
        })
        const res = await fetch(`https://smsc.hubtel.com/v1/messages/send?${params}`)
        const json: any = await res.json().catch(() => ({}))
        // Hubtel returns status 0 on success.
        if (!res.ok || (json?.status != null && Number(json.status) !== 0)) {
          throw new Error(json?.statusDescription || `Hubtel HTTP ${res.status}`)
        }
        return json?.messageId
      }

      default:
        throw new Error(`unknown SMS_PROVIDER "${this.provider_}"`)
    }
  }

  /* ─── High-level helpers ─── */

  async sendOrderConfirmation(
    to: string,
    ctx: OrderSmsContext & { total?: number; currencyCode?: string; orderId?: string }
  ) {
    const contentSid = process.env.TWILIO_CONTENT_SID_ORDER_CONFIRMATION
    if (this.isWhatsappEnabled() && contentSid) {
      const variables: Record<string, string> = { "1": ctx.orderNumber }
      if (typeof ctx.total === "number") {
        variables["2"] = formatAmount(ctx.total, ctx.currencyCode)
      }
      if (ctx.trackUrl) variables["3"] = ctx.trackUrl
      return this.sendTemplated({
        to,
        contentSid,
        variables,
        tag: "order-confirmation",
        orderId: ctx.orderId,
      })
    }
    return this.send({
      to,
      body: orderPlacedSms(ctx),
      tag: "order-confirmation",
      orderId: ctx.orderId,
    })
  }

  async sendOrderStatusUpdate(
    to: string,
    status: OrderSmsStatus,
    ctx: OrderSmsContext & { orderId?: string }
  ) {
    // Pickup orders always go by SMS: the approved WhatsApp templates are
    // delivery-worded ("prepared for delivery", "has been delivered") and
    // there is none for ready-for-pickup.
    const contentSid =
      ctx.method === "pickup"
        ? undefined
        : SmsModuleService.contentSidForStatus(status)
    if (this.isWhatsappEnabled() && contentSid) {
      const variables: Record<string, string> = { "1": ctx.orderNumber }
      if (ctx.trackUrl) variables["2"] = ctx.trackUrl
      return this.sendTemplated({
        to,
        contentSid,
        variables,
        tag: `order-${status}`,
        orderId: ctx.orderId,
      })
    }
    const body = orderStatusSms(status, ctx)
    if (!body) return { sent: false, skipped: true, error: `no template for "${status}"` }
    return this.send({ to, body, tag: `order-${status}`, orderId: ctx.orderId })
  }
}

export default SmsModuleService
