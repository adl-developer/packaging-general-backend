import { Logger } from "@medusajs/framework/types"
import nodemailer, { Transporter, TransportOptions } from "nodemailer"

import type { AlertRow } from "../../utils/stock-alert-diff"
import { emailBusinessHours } from "./business-hours-source"
import { withBusinessHours } from "./templates/base"
import { accountNoticeEmail } from "./templates/account-notice"
import { accountWelcomeEmail } from "./templates/account-welcome"
import { orderConfirmationEmail, OrderItemLine, OrderAddress } from "./templates/order-confirmation"
import {
  cancelFailedAfterRefundEmail,
  CancelFailedAfterRefundOptions,
} from "./templates/cancel-failed-after-refund"
import {
  orderCompletionFailedEmail,
  ShortLineItem,
} from "./templates/order-completion-failed"
import {
  INVOICE_QR_CID,
  orderInvoiceEmail,
  OrderInvoiceEmailOptions,
} from "./templates/order-invoice"
import { newOrderAlertEmail, NewOrderAlertOptions } from "./templates/new-order-alert"
import { orderStatusEmail, OrderStatusEmailOptions } from "./templates/order-status"
import { passwordResetEmail } from "./templates/password-reset"
import { staffPasswordResetEmail } from "./templates/staff-password-reset"
import { renderStockAlertEmail } from "./templates/stock-alert"
import { userInviteEmail } from "./templates/user-invite"
import { verifyEmailEmail } from "./templates/verify-email"
import type { ChargeBreakdown } from "../../utils/charge-breakdown"

type Deps = { logger?: Logger }

/** Inline (Content-ID) or plain file attachment. Reference an inline one from
 *  the HTML as `<img src="cid:the-cid">`. */
export type EmailAttachment = {
  filename: string
  content: Buffer
  contentType?: string
  /** Set to embed the file in the body rather than list it as a download. */
  cid?: string
}

export type SendEmailInput = {
  to: string | string[]
  subject: string
  html: string
  text: string
  replyTo?: string
  cc?: string | string[]
  bcc?: string | string[]
  attachments?: EmailAttachment[]
  /** Tag for logging/telemetry only. */
  tag?: string
}

/**
 * Shared email service. Wraps a nodemailer SMTP transport so every other
 * module/route/subscriber can send branded transactional email without
 * knowing about the underlying provider.
 *
 * Config (all from env):
 *   EMAIL_SMTP_HOST          (default: smtp.maileroo.com)
 *   EMAIL_SMTP_PORT          (default: 587 — STARTTLS)
 *   EMAIL_SMTP_SECURE        ("true" forces SSL on 465; otherwise STARTTLS upgrade)
 *   EMAIL_SMTP_USER          (SMTP username)
 *   EMAIL_SMTP_PASS          (SMTP password)
 *   EMAIL_FROM               ("Packaging General <info@packaginggeneral.com>")
 *   EMAIL_REPLY_TO           (optional default reply-to)
 *   EMAIL_ADMIN_RECIPIENT    (where internal notifications go)
 *   EMAIL_ENABLED            ("false" disables sending — logs only, useful for CI)
 *   FRONTEND_URL             (used for links in emails)
 */
class EmailModuleService {
  protected readonly logger_?: Logger
  protected transporter_: Transporter | null = null
  protected transportError_: string | null = null
  protected verified_ = false

  constructor({ logger }: Deps) {
    this.logger_ = logger
    this.initTransport_()
  }

  private initTransport_() {
    const host = process.env.EMAIL_SMTP_HOST || "smtp.maileroo.com"
    const port = Number(process.env.EMAIL_SMTP_PORT || 587)
    const user = process.env.EMAIL_SMTP_USER
    const pass = process.env.EMAIL_SMTP_PASS

    // Implicit TLS ("secure") is only valid on the SSL port (465). On 587 the
    // connection MUST start as plaintext and upgrade via STARTTLS. A `secure`
    // value that contradicts the port produces OpenSSL
    // "wrong version number" errors, so the port is the source of truth here —
    // an explicit EMAIL_SMTP_SECURE that disagrees is ignored (with a warning).
    const secure = port === 465
    const secureEnv = process.env.EMAIL_SMTP_SECURE
    if (secureEnv != null && (secureEnv === "true") !== secure) {
      this.logger_?.warn?.(
        `[email] EMAIL_SMTP_SECURE=${secureEnv} contradicts port ${port} — ` +
          `forcing secure=${secure} (465=implicit TLS, otherwise STARTTLS).`
      )
    }

    if (!user || !pass) {
      this.transportError_ =
        "EMAIL_SMTP_USER and EMAIL_SMTP_PASS are not set, so emails will be skipped."
      this.logger_?.warn?.(`[email] ${this.transportError_}`)
      return
    }

    this.transporter_ = nodemailer.createTransport({
      host,
      port,
      secure,
      auth: { user, pass },
      requireTLS: !secure,
      tls: { minVersion: "TLSv1.2", servername: host },
      // Render (and many PaaS) have no IPv6 egress. smtp.maileroo.com resolves
      // to both A and AAAA records; without this, ~half of connections pick
      // the IPv6 address and die with `connect ENETUNREACH ...:587`.
      // `family` is a valid nodemailer/net option but missing from the stale
      // @types/nodemailer, hence the TransportOptions cast.
      family: 4,
      pool: true,
      maxConnections: 3,
      maxMessages: 50,
    } as TransportOptions)

    // Verify in background — failures are logged but don't crash boot.
    this.transporter_
      .verify()
      .then(() => {
        this.verified_ = true
        this.logger_?.info?.(`[email] SMTP verified (${host}:${port} secure=${secure})`)
      })
      .catch((err) => {
        this.transportError_ = err?.message || String(err)
        this.logger_?.error?.(`[email] SMTP verify failed: ${this.transportError_}`)
      })
  }

  isEnabled(): boolean {
    return (
      process.env.EMAIL_ENABLED !== "false" &&
      this.transporter_ != null
    )
  }

  /** Low-level send. Never throws — returns success/skipped + reason. */
  async send(input: SendEmailInput): Promise<{
    sent: boolean
    skipped?: boolean
    messageId?: string
    error?: string
  }> {
    if (process.env.EMAIL_ENABLED === "false") {
      this.logger_?.info?.(`[email] EMAIL_ENABLED=false — skipped ${input.tag || input.subject}`)
      return { sent: false, skipped: true, error: "EMAIL_ENABLED=false" }
    }

    if (!this.transporter_) {
      this.logger_?.warn?.(
        `[email] Transporter not configured — skipped ${input.tag || input.subject}`
      )
      return { sent: false, skipped: true, error: this.transportError_ || "no transport" }
    }

    const from =
      process.env.EMAIL_FROM || "Packaging General <info@packaginggeneral.com>"
    const replyTo = input.replyTo || process.env.EMAIL_REPLY_TO
    // Footer hours come from Settings → Business Hours; null keeps the default.
    const hoursLines = await emailBusinessHours.lines()
    const html = hoursLines ? withBusinessHours(input.html, hoursLines) : input.html

    try {
      const info = await this.transporter_.sendMail({
        from,
        to: input.to,
        cc: input.cc,
        bcc: input.bcc,
        replyTo,
        subject: input.subject,
        html,
        text: input.text,
        // `cid` attachments are embedded in the body (multipart/related);
        // nodemailer sets Content-Disposition: inline automatically.
        attachments: input.attachments?.length ? input.attachments : undefined,
        headers: {
          "X-Entity-Ref-ID": `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          ...(input.tag ? { "X-Mailer-Tag": input.tag } : {}),
        },
      })
      this.logger_?.info?.(
        `[email] sent ${input.tag || input.subject} → ${Array.isArray(input.to) ? input.to.join(",") : input.to} (${info.messageId})`
      )
      return { sent: true, messageId: info.messageId }
    } catch (err: any) {
      const msg = err?.message || String(err)
      this.logger_?.error?.(`[email] send failed (${input.tag || input.subject}): ${msg}`)
      return { sent: false, error: msg }
    }
  }

  /* ─── High-level helpers ─── */

  async sendAccountWelcome(
    email: string,
    firstName?: string | null,
    /** Storefront the customer used; absent = primary. */
    siteUrl?: string | null
  ) {
    const { subject, html, text } = accountWelcomeEmail({
      email,
      firstName,
      site_url: siteUrl,
    })
    return this.send({
      to: email,
      subject,
      html,
      text,
      tag: "account-welcome",
    })
  }

  /** Account-activation email. No auth flow emits this yet — call it from
   *  the email-verification flow once that lands. */
  async sendEmailVerification(opts: {
    email: string
    verifyUrl: string
    firstName?: string | null
    site_url?: string | null
  }) {
    const { subject, html, text } = verifyEmailEmail(opts)
    return this.send({
      to: opts.email,
      subject,
      html,
      text,
      tag: "verify-email",
    })
  }

  async sendPasswordChanged(opts: {
    email: string
    firstName?: string | null
    site_url?: string | null
  }) {
    const { subject, html, text } = accountNoticeEmail({
      type: "password_changed",
      ...opts,
    })
    return this.send({ to: opts.email, subject, html, text, tag: "password-changed" })
  }

  /** Sent to the NEW address after an email change. */
  async sendEmailChanged(opts: {
    email: string
    newEmail: string
    firstName?: string | null
    site_url?: string | null
  }) {
    const { subject, html, text } = accountNoticeEmail({
      type: "email_changed",
      ...opts,
    })
    return this.send({ to: opts.email, subject, html, text, tag: "email-changed" })
  }

  async sendAccountDeleted(opts: {
    email: string
    firstName?: string | null
    site_url?: string | null
  }) {
    const { subject, html, text } = accountNoticeEmail({
      type: "account_deleted",
      ...opts,
    })
    return this.send({ to: opts.email, subject, html, text, tag: "account-deleted" })
  }

  async sendPasswordReset(opts: {
    email: string
    resetUrl: string
    firstName?: string | null
    site_url?: string | null
  }) {
    const { subject, html, text } = passwordResetEmail(opts)
    return this.send({
      to: opts.email,
      subject,
      html,
      text,
      tag: "password-reset",
    })
  }

  /**
   * Staff (admin user) password reset. ⚠ `resetUrl` carries the reset TOKEN —
   * whoever holds it can set this admin account's password for the next 15
   * minutes. It is passed straight to the template and nowhere else; never log
   * it.
   *
   * Tagged separately from the customer reset so the two are distinguishable
   * in delivery logs — an admin-credential email is worth being able to find.
   */
  async sendStaffPasswordReset(opts: {
    email: string
    resetUrl: string
    firstName?: string | null
  }) {
    const { subject, html, text } = staffPasswordResetEmail(opts)
    return this.send({
      to: opts.email,
      subject,
      html,
      text,
      tag: "staff-password-reset",
    })
  }

  /**
   * Admin-portal invitation. ⚠ `acceptUrl` carries the invite TOKEN — anyone
   * holding it can create an admin account. Never log it (this method passes
   * it straight to the template and nowhere else) and never return it from an
   * API route.
   */
  async sendUserInvite(opts: {
    email: string
    acceptUrl: string
    roleLabel: string
    expiresLabel?: string | null
    resent?: boolean
  }) {
    const { subject, html, text } = userInviteEmail(opts)
    return this.send({
      to: opts.email,
      subject,
      html,
      text,
      tag: opts.resent ? "user-invite-resent" : "user-invite",
    })
  }

  async sendOrderConfirmation(opts: {
    customer_email: string
    customer_name: string
    /** Formatted customer-facing number, e.g. "PG-2026-019". */
    order_number: string
    order_date?: string | Date | null
    /** Shipping method name, e.g. "Standard · 5–7 days". */
    delivery_method?: string | null
    /** GOODS only — the platform fee is passed separately, not as an item. */
    items: OrderItemLine[]
    /** Goods subtotal, with the platform fee already taken out. */
    subtotal: number
    /** The store's platform fee (0 or omitted when none was charged). */
    platform_fee?: number
    shipping_total?: number
    tax_total?: number
    discount_total?: number
    total: number
    /** The charge ladder; derived from the fields above when absent. */
    breakdown?: ChargeBreakdown | null
    currency_code: string
    shipping_address?: OrderAddress | null
    /** Opaque tracking link — no email/order number in the URL. */
    track_url?: string | null
    /** Customer self-pickup (2026-09-22); absent = delivery. */
    fulfillment?: "delivery" | "pickup" | null
    /** Storefront the order was placed on; absent = primary. */
    site_url?: string | null
  }) {
    const { subject, html, text } = orderConfirmationEmail(opts)
    return this.send({
      to: opts.customer_email,
      subject,
      html,
      text,
      tag: "order-confirmation",
    })
  }

  /**
   * The receipt as a tax document — mirrors the storefront's receipt dialog
   * (Bill To, itemized lines, Ghana levy breakdown, E-VAT block, QR).
   * The QR PNG is embedded inline via Content-ID; generating it is the
   * caller's job (see api/store/order-lookup/email/route.ts and
   * api/admin/pg/orders/[id]/receipt/email/route.ts).
   *
   * ⚠ The method name, its options and the `order-invoice` tag still say
   * invoice; only the customer-facing copy was renamed (2026-08-11).
   */
  async sendOrderInvoice(
    opts: OrderInvoiceEmailOptions & { to: string; qr_png?: Buffer | null }
  ) {
    const qrCid = opts.qr_png ? INVOICE_QR_CID : null
    const { subject, html, text } = orderInvoiceEmail({ ...opts, qr_cid: qrCid })
    return this.send({
      to: opts.to,
      subject,
      html,
      text,
      attachments:
        opts.qr_png && qrCid
          ? [
              {
                filename: `receipt-${opts.order_number}-qr.png`,
                content: opts.qr_png,
                contentType: "image/png",
                cid: qrCid,
              },
            ]
          : undefined,
      tag: "order-invoice",
    })
  }

  /** Status-change email (processing / shipped / delivered / canceled). */
  async sendOrderStatusUpdate(opts: OrderStatusEmailOptions & { to: string }) {
    const { subject, html, text } = orderStatusEmail(opts)
    return this.send({
      to: opts.to,
      subject,
      html,
      text,
      tag: `order-status-${opts.status}`,
    })
  }

  /** Internal low-stock notice. `to` is the admin team, not a customer. */
  async sendStockAlert(opts: { to: string[]; rows: AlertRow[] }) {
    if (!opts.to.length || !opts.rows.length) {
      return { sent: false, skipped: true, error: "no recipients or no rows" }
    }
    const { subject, html, text } = renderStockAlertEmail(opts.rows)
    return this.send({ to: opts.to, subject, html, text, tag: "stock-alert" })
  }

  /** Internal new-order notice. `to` is the admin team; Reply-To is the
   *  customer, so answering the alert reaches them directly. */
  async sendNewOrderAlert(opts: NewOrderAlertOptions & { to: string[] }) {
    if (!opts.to.length) {
      return { sent: false, skipped: true, error: "no recipients" }
    }
    const { subject, html, text } = newOrderAlertEmail(opts)
    return this.send({
      to: opts.to,
      subject,
      html,
      text,
      replyTo: opts.customer_email || undefined,
      tag: "new-order-alert",
    })
  }

  /**
   * Staff alert for the "Paystack succeeded but cart.complete() failed" gap
   * (see templates/order-completion-failed.ts) — money taken, no order
   * created, a human must refund or fulfil manually. Sent to
   * EMAIL_ADMIN_RECIPIENT plus `also_to`: the caller passes every Admin and
   * Super Admin (user, 2026-10-08: "set that to the admins too"), so the PG
   * team hears about a charged customer with no order, not only the
   * developer. No recipients at all just drops the alert (logged) — never
   * throws, matching this module's contract.
   */
  async sendOrderCompletionFailedAlert(opts: {
    /** Extra recipients (the portal's Admins); merged + de-duplicated. */
    also_to?: string[]
    reference: string
    cart_id: string
    customer_email?: string | null
    short_items?: ShortLineItem[] | null
    reason?: string | null
  }) {
    const to = this.adminRecipients_(opts.also_to)
    if (!to.length) {
      this.logger_?.warn?.(
        "[email] no admin recipients — order-completion-failed alert " +
          `dropped (reference=${opts.reference}, cart=${opts.cart_id})`
      )
      return { sent: false, skipped: true, error: "no admin recipient configured" }
    }
    const { subject, html, text } = orderCompletionFailedEmail(opts)
    return this.send({ to, subject, html, text, tag: "order-completion-failed" })
  }

  /**
   * Staff alert for the cancel/refund route's worst-case branch: the
   * Paystack refund succeeded but the follow-up order cancellation then
   * failed (see templates/cancel-failed-after-refund.ts) — a live order now
   * sits under a refunded payment and nothing else will notice on its own.
   * Same contract as sendOrderCompletionFailedAlert: EMAIL_ADMIN_RECIPIENT
   * plus `also_to` (the portal's Admins), never throws, no recipients just
   * drops the alert (logged).
   * The route additionally wraps this call in its own try/catch, so a mail
   * failure here can never mask the original cancellation error.
   */
  async sendCancelFailedAfterRefundAlert(
    opts: CancelFailedAfterRefundOptions & { also_to?: string[] }
  ) {
    const to = this.adminRecipients_(opts.also_to)
    if (!to.length) {
      this.logger_?.warn?.(
        "[email] no admin recipients — cancel-failed-after-refund " +
          `alert dropped (order=${opts.order_id}, refunded=${opts.refunded_amount})`
      )
      return { sent: false, skipped: true, error: "no admin recipient configured" }
    }
    const { subject, html, text } = cancelFailedAfterRefundEmail(opts)
    return this.send({ to, subject, html, text, tag: "cancel-failed-after-refund" })
  }

  /** EMAIL_ADMIN_RECIPIENT (comma/semicolon separated) plus `extra`,
   *  trimmed, empties dropped, de-duplicated case-insensitively. */
  private adminRecipients_(extra: string[] = []): string[] {
    const fromEnv = (process.env.EMAIL_ADMIN_RECIPIENT ?? "").split(/[,;]/)
    const seen = new Set<string>()
    const out: string[] = []
    for (const raw of [...fromEnv, ...extra]) {
      const email = raw.trim()
      if (!email || seen.has(email.toLowerCase())) continue
      seen.add(email.toLowerCase())
      out.push(email)
    }
    return out
  }
}

export default EmailModuleService
