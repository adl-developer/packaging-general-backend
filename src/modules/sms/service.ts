import { Logger } from "@medusajs/framework/types"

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
}

/** Supported SMS gateways. All are plain HTTPS REST — no SDK needed.
 *  `twilio` is the project default. Arkesel/Hubtel/mNotify are Ghana-local
 *  alternatives kept behind the same interface. `log` writes the message to
 *  the logger instead of sending (dev/CI). */
type SmsProvider = "twilio" | "arkesel" | "hubtel" | "mnotify" | "log"

/**
 * Shared SMS service. Wraps an SMS gateway so subscribers/routes can send
 * transactional text messages without knowing the provider. Mirrors the email
 * module: provider-agnostic, disabled-by-default, and NEVER throws on send.
 *
 * Twilio is the project default (set by the client). Config (all from env):
 *   SMS_ENABLED                 ("false" disables sending — logs only; default off until creds set)
 *   SMS_PROVIDER                twilio | arkesel | hubtel | mnotify | log   (default: twilio)
 *   SMS_SENDER_ID               Alphanumeric sender ID for the Ghana-local gateways, <=11 chars (default "PackGen")
 *
 *   ── Twilio (default) ──
 *   TWILIO_ACCOUNT_SID          Account SID (ACxx…) — always required; identifies the account in the request URL
 *   TWILIO_API_KEY_SID          API Key SID (SKxx…)   ┐ PREFERRED auth. Scoped + rotatable;
 *   TWILIO_API_KEY_SECRET       API Key secret         ┘ used as Basic-auth user:pass when both set.
 *   TWILIO_AUTH_TOKEN           Account auth token — fallback auth, used only if no API key is set
 *   TWILIO_FROM                 Sending number in E.164 (+1…) or an approved alphanumeric sender ID
 *   TWILIO_MESSAGING_SERVICE_SID Optional Messaging Service SID (MGxx…) used instead of TWILIO_FROM
 *
 *   ── Ghana-local alternatives ──
 *   SMS_API_KEY                 Arkesel / mNotify api key
 *   SMS_CLIENT_ID               Hubtel client id
 *   SMS_CLIENT_SECRET           Hubtel client secret
 *
 *   FRONTEND_URL                Storefront base URL (used for the track-order link)
 *
 * For Twilio in Ghana an approved sender (number or alphanumeric ID) is
 * required; until creds are set keep SMS_ENABLED unset/false so the rest of
 * the flow runs cleanly.
 */
class SmsModuleService {
  protected readonly logger_?: Logger
  protected readonly provider_: SmsProvider
  protected readonly senderId_: string
  protected configError_: string | null = null

  constructor({ logger }: Deps) {
    this.logger_ = logger
    this.provider_ = (process.env.SMS_PROVIDER || "twilio") as SmsProvider
    this.senderId_ = (process.env.SMS_SENDER_ID || "PackGen").slice(0, 11)

    if (this.provider_ !== "log") {
      const missing = this.missingCreds_()
      if (missing) {
        this.configError_ = `SMS provider "${this.provider_}" is missing ${missing} — messages will be skipped.`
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
   * Independent of SMS_ENABLED (that gate covers our own free-text SMS path).
   * Requires the Twilio provider: the templated path is a direct Twilio call,
   * so a non-twilio SMS_PROVIDER must not silently route order messages here.
   */
  isWhatsappEnabled(): boolean {
    return (
      process.env.WHATSAPP_ENABLED === "true" &&
      this.provider_ === "twilio" &&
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
      return { sent: true, id }
    } catch (err: any) {
      const msg = err?.message || String(err)
      this.logger_?.error?.(`[sms] send failed (${input.tag || "sms"}): ${msg}`)
      return { sent: false, error: msg }
    }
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
        const res = await fetch("https://sms.arkesel.com/api/v2/sms/send", {
          method: "POST",
          headers: {
            "api-key": process.env.SMS_API_KEY as string,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            sender: this.senderId_,
            message: body,
            recipients: [msisdn],
          }),
        })
        const json: any = await res.json().catch(() => ({}))
        if (!res.ok || (json?.status && json.status !== "success")) {
          throw new Error(json?.message || `Arkesel HTTP ${res.status}`)
        }
        return json?.data?.[0]?.id || json?.data?.id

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
}

export default SmsModuleService
