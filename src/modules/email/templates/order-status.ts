import { escapeHtml, renderBrandedEmail, renderPlainText } from "./base"

/**
 * Status-change emails. Same transitions the SMS templates cover
 * (templates/order-sms.ts) — keep the copy in the same voice.
 */

export type OrderStatusEmailStatus =
  | "processing"
  | "shipped"
  | "delivered"
  | "canceled"

export type OrderStatusEmailOptions = {
  status: OrderStatusEmailStatus
  /** Customer-facing number, e.g. "PG-2026-019". */
  order_number: string
  customer_name?: string | null
  /** Absolute tracking URL; omit to render without a CTA. */
  track_url?: string | null
}

const COPY: Record<
  OrderStatusEmailStatus,
  {
    subject: (n: string) => string
    title: string
    body: (n: string, hi: string) => string
    ctaLabel: string | null
  }
> = {
  processing: {
    subject: (n) => `Your order ${n} is in production — Packaging General`,
    title: "Your order is in production",
    body: (n, hi) =>
      `${hi}good news! We've started preparing your order <strong>${n}</strong> for delivery. We'll let you know the moment it's on its way.`,
    ctaLabel: "Track your order",
  },
  shipped: {
    subject: (n) => `Your order ${n} is on its way — Packaging General`,
    title: "Your order is on its way",
    body: (n, hi) =>
      `${hi}your order <strong>${n}</strong> has left our warehouse and is out for delivery.`,
    ctaLabel: "Track your order",
  },
  delivered: {
    subject: (n) => `Your order ${n} has been delivered — Packaging General`,
    title: "Delivered!",
    body: (n, hi) =>
      `${hi}your order <strong>${n}</strong> has been delivered. Thank you for choosing Packaging General — we'd love to serve you again.`,
    ctaLabel: "View your order",
  },
  canceled: {
    subject: (n) => `Your order ${n} has been cancelled — Packaging General`,
    title: "Your order has been cancelled",
    body: (n, hi) =>
      `${hi}your order <strong>${n}</strong> has been cancelled. If this wasn't expected, just reply to this email and we'll sort it out.`,
    ctaLabel: null,
  },
}

export function orderStatusEmail(opts: OrderStatusEmailOptions): {
  subject: string
  html: string
  text: string
} {
  const copy = COPY[opts.status]
  const number = escapeHtml(opts.order_number)
  const hi = opts.customer_name ? `Hi ${escapeHtml(opts.customer_name)}, ` : ""

  const subject = copy.subject(opts.order_number)
  const bodyHtml = `<p style="margin:0 0 16px 0;">${copy.body(number, hi)}</p>`

  const cta =
    copy.ctaLabel && opts.track_url
      ? { ctaLabel: copy.ctaLabel, ctaUrl: opts.track_url }
      : {}

  const html = renderBrandedEmail({
    preheader: subject,
    title: copy.title,
    bodyHtml,
    ...cta,
  })

  const text = renderPlainText({
    title: copy.title,
    body: copy
      .body(opts.order_number, opts.customer_name ? `Hi ${opts.customer_name}, ` : "")
      .replace(/<[^>]+>/g, ""),
    ...(copy.ctaLabel && opts.track_url
      ? { ctaLabel: copy.ctaLabel, ctaUrl: opts.track_url }
      : {}),
  })

  return { subject, html, text }
}
