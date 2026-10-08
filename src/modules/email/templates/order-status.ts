import {
  BadgeTone,
  badgeValue,
  checklist,
  contactLine,
  ctaButtons,
  detailsCard,
  divider,
  escapeAttr,
  escapeHtml,
  eyebrow,
  formatMoney,
  heading,
  itemsTable,
  paragraph,
  progressTracker,
  PICKUP_ORDER_STAGES,
  renderBrandedEmail,
  renderPlainText,
  siteUrl,
  statusBadge,
  supportEmail,
  toInvoiceUrl,
  DetailRow,
  chargeTotalsLines,
} from "./base"
import { addressLine } from "../../../utils/pickup"
import type { ChargeBreakdown } from "../../../utils/charge-breakdown"
import {
  formatCourierPhone,
  type CustomerCourier,
} from "../../yango-delivery/courier-details"

/**
 * Order lifecycle status emails.
 * Figma: "Order Lifecycle" (3388:5289) — production / ready / delayed /
 * out-for-delivery / delivered / delivery-failed / cancelled frames.
 * "pickup" has copy only (no Figma frame) and follows the same layout.
 *
 * Statuses wired to Medusa events today (subscribers/order-status-email.ts):
 *   processing · shipped · delivered · canceled
 * The rest (ready / delayed / pickup / delivery_failed) are ready to be
 * triggered from admin order-ops stage changes or Yango delivery webhooks.
 */

export type OrderStatusEmailStatus =
  | "processing"
  | "ready"
  | "delayed"
  | "pickup"
  | "shipped"
  | "delivered"
  | "delivery_failed"
  | "canceled"
  | "refunded"

export type OrderStatusEmailOptions = {
  /** Storefront to link back to (the one the customer used); absent = primary. */
  site_url?: string | null
  status: OrderStatusEmailStatus
  /** Customer-facing number, e.g. "PG-2026-019". */
  order_number: string
  customer_name?: string | null
  /** Absolute tracking URL; falls back to the generic track page. */
  track_url?: string | null
  /** Absolute storefront one-click-reorder URL for THIS order (delivered
   *  email's "Reorder" button). Falls back to the products page. */
  reorder_url?: string | null
  /** All order products — multi-product orders get an itemized table. */
  products?: {
    name: string
    quantity?: number | null
    variant?: string | null
    thumbnail?: string | null
  }[]
  /** Fallback when `products` isn't provided: first product title. */
  product_name?: string | null
  /** e.g. "500 units" (single-product Quantity row). */
  quantity_label?: string | null
  /** Order total (delivered → "Total Paid", canceled → "Order Total"). */
  total?: number | null
  /** The charge ladder (utils/charge-breakdown.ts) — its lines render above
   *  the total row wherever the total is shown (delivered / cancelled). */
  breakdown?: ChargeBreakdown | null
  currency_code?: string | null
  /** Status-specific date row: Est. Completion / Estimated Arrival / New ETA / Attempt Date. */
  eta_label?: string | null
  /** "Fast – 48 Hours" etc. (ready-for-delivery only). */
  delivery_option?: string | null
  /** Refund amount: the cancellation's refunded total (canceled), or THIS
   *  refund (refunded — Issue Refund on a delivered order). */
  refund_amount?: number | null
  /** Customer self-pickup (2026-09-22). Absent = "delivery" — every email
   *  written before pickup existed renders exactly as it did. */
  fulfillment?: "delivery" | "pickup" | null
  /** Where to collect (pickup orders). Shown on the ready-for-pickup email. */
  pickup?: {
    address: string
    city?: string | null
    phone?: string | null
    maps_url?: string | null
    instructions?: string | null
  } | null
  /** The Yango courier (2026-09-24). Rendered on the SHIPPED email only, and
   *  only set once the courier has picked up (`customerCourier`). */
  courier?: CustomerCourier | null
}

type StatusConfig = {
  subject: string
  title: string
  /** Top pill under the heading (only where the design shows one). */
  banner?: { label: string; tone: BadgeTone }
  /** 1-based tracker step; null hides the tracker (cancelled). */
  step: number | null
  cardTitle: string
  /** Label for the eta_label row, when provided. */
  etaRowLabel?: string
  statusValue: { label: string; tone: BadgeTone }
  totalRowLabel?: string
  bodyHtml: (opts: OrderStatusEmailOptions) => string
  bodyText: (opts: OrderStatusEmailOptions) => string
  checklist: { title: string; items: string[] }
  primary: (urls: CtaUrls) => { label: string; url: string }
  secondary: (urls: CtaUrls) => { label: string; url: string }
}

type CtaUrls = {
  track: string
  /** Track link + `invoice=1` — opens the invoice dialog directly. */
  invoice: string
  products: string
  /** One-click reorder for this order; products page when unknown. */
  reorder: string
  support: string
  /** Map link to the pickup point; the track page when unknown. */
  directions: string
}

const CONFIG: Record<OrderStatusEmailStatus, StatusConfig> = {
  processing: {
    subject: "Your order is now in production",
    title: "Your order is now in production",
    step: 2,
    cardTitle: "Production Details",
    etaRowLabel: "Est. Completion",
    statusValue: { label: "In Production", tone: "lavender" },
    bodyHtml: () =>
      "Production has officially started on your order. Our team is now manufacturing your packaging according to your approved specifications. We&#39;ll notify you again as soon as your order is ready for delivery.",
    bodyText: () =>
      "Production has officially started on your order. Our team is now " +
      "manufacturing your packaging according to your approved specifications. " +
      "We'll notify you again as soon as your order is ready for delivery.",
    checklist: {
      title: "What's happening now",
      items: [
        "Your packaging is being manufactured",
        "Quality checks are completed before dispatch",
        "We'll notify you once it's ready for delivery",
      ],
    },
    primary: (u) => ({ label: "Track My Order", url: u.track }),
    secondary: (u) => ({ label: "View Order Details", url: u.track }),
  },
  ready: {
    subject: "Your order is ready for delivery!",
    title: "Your order is ready for delivery!",
    step: 3,
    cardTitle: "Delivery Details",
    etaRowLabel: "Estimated Arrival",
    statusValue: { label: "Ready", tone: "lavender" },
    bodyHtml: () =>
      "Great news! Your order has been completed, quality checked, and handed over to our delivery partner. You can expect delivery within the delivery option you selected at checkout.",
    bodyText: () =>
      "Great news! Your order has been completed, quality checked, and handed " +
      "over to our delivery partner. You can expect delivery within the " +
      "delivery option you selected at checkout.",
    checklist: {
      title: "What to expect",
      items: [
        "Our delivery partner will contact you before arriving",
        "Please ensure someone is available to receive your order",
        "Inspect your order upon delivery and report any issues",
      ],
    },
    primary: (u) => ({ label: "Track My Order", url: u.track }),
    secondary: (u) => ({ label: "View Receipt", url: u.invoice }),
  },
  delayed: {
    subject: "An update on your order",
    title: "An update on your order",
    banner: { label: "Delayed", tone: "rust" },
    step: 2,
    cardTitle: "Order Details",
    etaRowLabel: "New ETA",
    statusValue: { label: "Delayed", tone: "rust" },
    bodyHtml: (o) =>
      "We wanted to let you know that production of your order is taking a little longer than expected. We sincerely apologize for the delay and are working to complete it as quickly as possible without compromising quality." +
      (o.eta_label
        ? ` Your updated estimated completion date is <strong>${escapeHtml(o.eta_label)}</strong>.`
        : "") +
      " Thank you for your patience.",
    bodyText: (o) =>
      "We wanted to let you know that production of your order is taking a " +
      "little longer than expected. We sincerely apologize for the delay and " +
      "are working to complete it as quickly as possible without compromising " +
      "quality." +
      (o.eta_label
        ? ` Your updated estimated completion date is ${o.eta_label}.`
        : "") +
      " Thank you for your patience.",
    checklist: {
      title: "What we're doing",
      items: [
        "Our production team is working as fast as possible",
        "Quality checks remain thorough, and we won't rush your order",
        "We'll notify you the moment your order is back on track",
      ],
    },
    primary: (u) => ({ label: "Track My Order", url: u.track }),
    secondary: (u) => ({ label: "Contact Support", url: u.support }),
  },
  pickup: {
    subject: "Your order is ready for pickup!",
    title: "Your order is ready for pickup!",
    step: 3,
    cardTitle: "Pickup Details",
    statusValue: { label: "Ready for Pickup", tone: "lavender" },
    bodyHtml: () =>
      "Your order has been completed and is ready for collection. Please bring your order number when visiting our location during business hours. We look forward to seeing you soon.",
    bodyText: () =>
      "Your order has been completed and is ready for collection. Please bring " +
      "your order number when visiting our location during business hours. We " +
      "look forward to seeing you soon.",
    checklist: {
      title: "What to bring",
      items: [
        "Your order number (shown above)",
        "Call us before you come so we can have it ready",
        "Visit during our business hours",
      ],
    },
    primary: (u) => ({ label: "Get Directions", url: u.directions }),
    secondary: (u) => ({ label: "View Receipt", url: u.invoice }),
  },
  shipped: {
    subject: "Your order is on its way",
    title: "Your order is on its way",
    step: 4,
    cardTitle: "Delivery Details",
    etaRowLabel: "Estimated Arrival",
    statusValue: { label: "Out for Delivery", tone: "lavender" },
    // "No need to pay" mirrors the on-its-way SMS: riders were asking
    // customers to pay for delivery on arrival (client, 2026-10-08).
    bodyHtml: () =>
      "Your packaging is out for delivery and will arrive soon. Please ensure someone is available to receive the order at the delivery address provided during checkout. <strong>No need to pay for delivery again - it was included in your order total.</strong>",
    bodyText: () =>
      "Your packaging is out for delivery and will arrive soon. Please ensure " +
      "someone is available to receive the order at the delivery address " +
      "provided during checkout. No need to pay for delivery again - it was " +
      "included in your order total.",
    checklist: {
      title: "What to expect",
      items: [
        "Our driver will call you before arriving",
        "Please have someone available to receive the package",
        "Inspect your order upon delivery and note any issues",
      ],
    },
    primary: (u) => ({ label: "Track Delivery", url: u.track }),
    secondary: (u) => ({ label: "Contact Support", url: u.support }),
  },
  delivered: {
    subject: "Your order has been delivered",
    title: "Your order has been delivered",
    step: 5,
    cardTitle: "Order Summary",
    statusValue: { label: "Delivered", tone: "lavender" },
    totalRowLabel: "Total Paid",
    bodyHtml: () =>
      "Your order has been successfully delivered. Thank you for choosing Packaging General. We hope your packaging helps your business make a great impression. If you have any questions or concerns about your order, please let us know within <strong>48 hours</strong>.",
    bodyText: () =>
      "Your order has been successfully delivered. Thank you for choosing " +
      "Packaging General. We hope your packaging helps your business make a " +
      "great impression. If you have any questions or concerns about your " +
      "order, please let us know within 48 hours.",
    checklist: {
      title: "Need anything else?",
      items: [
        "Download your receipt anytime",
        "Reorder with one click",
        "Contact us if you need support",
      ],
    },
    primary: (u) => ({ label: "View Order", url: u.track }),
    secondary: (u) => ({ label: "Reorder", url: u.reorder }),
  },
  delivery_failed: {
    subject: "We couldn't deliver your order",
    title: "We couldn't deliver your order",
    banner: { label: "Delivery Attempted", tone: "rust" },
    step: 4,
    cardTitle: "Delivery Details",
    etaRowLabel: "Attempt Date",
    statusValue: { label: "Attempted", tone: "rust" },
    bodyHtml: () =>
      "We attempted to deliver your order but were unable to complete the delivery. This may have been because no one was available to receive the package or we couldn&#39;t access the delivery location. Please contact us or reschedule your delivery at your convenience.",
    bodyText: () =>
      "We attempted to deliver your order but were unable to complete the " +
      "delivery. This may have been because no one was available to receive " +
      "the package or we couldn't access the delivery location. Please contact " +
      "us or reschedule your delivery at your convenience.",
    checklist: {
      title: "What happens next",
      items: [
        "Our team will attempt redelivery within 24 hours",
        "You can also reschedule to a date that works better",
        "Contact us if you'd prefer to collect from our office",
      ],
    },
    primary: (u) => ({ label: "Reschedule Delivery", url: u.support }),
    secondary: (u) => ({ label: "Contact Support", url: u.support }),
  },
  canceled: {
    subject: "Your order has been cancelled",
    title: "Your order has been cancelled",
    banner: { label: "Cancelled", tone: "rust" },
    step: null,
    cardTitle: "Cancelled Order",
    statusValue: { label: "Cancelled", tone: "rust" },
    totalRowLabel: "Order Total",
    bodyHtml: () =>
      "We&#39;re sorry to let you know that your order has been cancelled. If you requested this cancellation, no further action is required. If this was unexpected, please contact our support team and we&#39;ll be happy to assist. Any applicable refunds will be processed according to your original payment method.",
    bodyText: () =>
      "We're sorry to let you know that your order has been cancelled. If you " +
      "requested this cancellation, no further action is required. If this was " +
      "unexpected, please contact our support team and we'll be happy to " +
      "assist. Any applicable refunds will be processed according to your " +
      "original payment method.",
    checklist: {
      title: "What happens next",
      items: [
        "Any payment made is refunded to your original payment method",
        "Refunds arrive within 5–7 business days",
        "Contact us if you have any questions about this cancellation",
      ],
    },
    primary: (u) => ({ label: "Place New Order", url: u.products }),
    secondary: (u) => ({ label: "Contact Support", url: u.support }),
  },
  // Issue Refund on a delivered order (2026-09-28). No Figma frame: follows
  // the cancelled layout. A cancel-with-refund never sends this; its refund
  // rides on the cancelled email.
  refunded: {
    subject: "Your refund has been issued",
    title: "Your refund has been issued",
    banner: { label: "Refunded", tone: "lavender" },
    step: null,
    cardTitle: "Refund Details",
    statusValue: { label: "Refunded", tone: "lavender" },
    totalRowLabel: "Total Paid",
    bodyHtml: () =>
      "We&#39;ve issued a refund for your order. The amount below has been sent back to the payment method you used at checkout. If you have any questions about this refund, please contact our support team and we&#39;ll be happy to help.",
    bodyText: () =>
      "We've issued a refund for your order. The amount below has been sent " +
      "back to the payment method you used at checkout. If you have any " +
      "questions about this refund, please contact our support team and " +
      "we'll be happy to help.",
    checklist: {
      title: "What happens next",
      items: [
        "The refund goes back to your original payment method",
        "Refunds arrive within 5–7 business days",
        "Contact us if it hasn't arrived after that",
      ],
    },
    primary: (u) => ({ label: "View Order", url: u.track }),
    secondary: (u) => ({ label: "Contact Support", url: u.support }),
  },
}

/**
 * Pickup orders (self-pickup, 2026-09-22) reuse the delivery configs with the
 * courier wording swapped out: production says "ready for pickup", and the
 * final `delivered` event means the customer COLLECTED it. The `pickup`
 * status is already pickup-shaped. Tracker steps follow the 4-step pickup
 * tracker (confirmed → production → ready for pickup → collected).
 */
function pickupVariant(
  cfg: StatusConfig,
  status: OrderStatusEmailStatus
): StatusConfig {
  switch (status) {
    case "processing":
      return {
        ...cfg,
        bodyHtml: () =>
          "Production has officially started on your order. Our team is now manufacturing your packaging according to your approved specifications. We&#39;ll let you know as soon as it&#39;s ready for pickup.",
        bodyText: () =>
          "Production has officially started on your order. Our team is now " +
          "manufacturing your packaging according to your approved specifications. " +
          "We'll let you know as soon as it's ready for pickup.",
        checklist: {
          title: "What's happening now",
          items: [
            "Your packaging is being manufactured",
            "Quality checks are completed before it's handed over",
            "We'll notify you once it's ready for pickup",
          ],
        },
      }
    case "delivered":
      return {
        ...cfg,
        subject: "Your order has been collected",
        title: "Your order has been collected",
        step: 4,
        statusValue: { label: "Collected", tone: "lavender" },
        bodyHtml: () =>
          "Your order has been collected. Thank you for choosing Packaging General. We hope your packaging helps your business make a great impression. If you have any questions or concerns about your order, please let us know within <strong>48 hours</strong>.",
        bodyText: () =>
          "Your order has been collected. Thank you for choosing Packaging " +
          "General. We hope your packaging helps your business make a great " +
          "impression. If you have any questions or concerns about your order, " +
          "please let us know within 48 hours.",
      }
    default:
      return cfg
  }
}

export function orderStatusEmail(opts: OrderStatusEmailOptions): {
  subject: string
  html: string
  text: string
} {
  const isPickup = opts.fulfillment === "pickup" || opts.status === "pickup"
  const cfg = isPickup
    ? pickupVariant(CONFIG[opts.status], opts.status)
    : CONFIG[opts.status]
  const stages = isPickup ? PICKUP_ORDER_STAGES : undefined
  const site = opts.site_url || siteUrl()
  const track = opts.track_url || `${site}/track-order`
  const urls: CtaUrls = {
    track,
    invoice: toInvoiceUrl(track),
    products: `${site}/products`,
    reorder: opts.reorder_url || `${site}/products`,
    support: `mailto:${supportEmail()}`,
    directions: opts.pickup?.maps_url || track,
  }

  const fmt = (n: number) => formatMoney(n, opts.currency_code)

  const rows: DetailRow[] = [
    { label: "Order Number", valueHtml: escapeHtml(opts.order_number) },
  ]
  const products =
    opts.products?.length
      ? opts.products
      : opts.product_name
        ? [{ name: opts.product_name, quantity: null }]
        : []
  const multiProduct = products.length > 1
  if (products.length === 1) {
    // Single product — exact Figma shape: Product + Quantity rows.
    rows.push({ label: "Product", valueHtml: escapeHtml(products[0].name) })
    if (opts.quantity_label) {
      rows.push({ label: "Quantity", valueHtml: escapeHtml(opts.quantity_label) })
    }
  }
  // Multiple products — itemized table (thumbnail + title + qty) below the card.
  rows.push({
    label: "Status",
    valueHtml: badgeValue(cfg.statusValue.label, cfg.statusValue.tone),
  })
  if (opts.delivery_option) {
    rows.push({
      label: isPickup ? "Collection" : "Delivery Option",
      valueHtml: escapeHtml(opts.delivery_option),
    })
  }
  // The ready-for-pickup email carries the whole "where and who to call".
  const p = opts.status === "pickup" ? opts.pickup : null
  if (p) {
    rows.push({
      label: "Pickup Address",
      valueHtml: escapeHtml(addressLine(p.address, p.city)),
    })
    if (p.phone) {
      rows.push({
        label: "Call Us",
        valueHtml: `<a href="tel:${escapeAttr(p.phone.replace(/[^0-9+]/g, ""))}" style="color:#6c4db5;text-decoration:none;">${escapeHtml(p.phone)}</a>`,
      })
    }
    if (p.maps_url) {
      rows.push({
        label: "Map",
        valueHtml: `<a href="${escapeAttr(p.maps_url)}" style="color:#6c4db5;text-decoration:none;">Open in Google Maps</a>`,
      })
    }
    if (p.instructions) {
      rows.push({ label: "Instructions", valueHtml: escapeHtml(p.instructions) })
    }
  }
  // Who is bringing it (Yango, after pickup). The phone is Yango's forwarded
  // line: `tel:` gets ",ext" so the dialler pauses, then keys the extension.
  const c = opts.status === "shipped" ? opts.courier : null
  if (c?.name) rows.push({ label: "Courier", valueHtml: escapeHtml(c.name) })
  if (c?.vehicle) rows.push({ label: "Vehicle", valueHtml: escapeHtml(c.vehicle) })
  if (c?.phone) {
    const dial = c.phone.replace(/[^0-9+]/g, "") + (c.ext ? `,${c.ext.replace(/[^0-9]/g, "")}` : "")
    rows.push({
      label: "Courier Phone",
      valueHtml: `<a href="tel:${escapeAttr(dial)}" style="color:#6c4db5;text-decoration:none;">${escapeHtml(formatCourierPhone(c.phone, c.ext))}</a>`,
    })
  }
  if (opts.eta_label && cfg.etaRowLabel) {
    rows.push({ label: cfg.etaRowLabel, valueHtml: escapeHtml(opts.eta_label) })
  }
  // Subtotal → Discount → Delivery → Platform Fee → VAT → NHIL → GETFund,
  // then the big total row — the same ladder as every other email.
  const chargeLines =
    cfg.totalRowLabel && opts.total != null && opts.breakdown
      ? chargeTotalsLines(opts.breakdown.rows, fmt).lines
      : []
  for (const l of chargeLines) {
    rows.push({ label: l.label, valueHtml: escapeHtml(l.value) })
  }
  if (cfg.totalRowLabel && opts.total != null) {
    rows.push({ label: cfg.totalRowLabel, valueHtml: escapeHtml(fmt(opts.total)), big: true })
  }
  const showRefund =
    (opts.status === "canceled" || opts.status === "refunded") &&
    opts.refund_amount != null
  if (showRefund) {
    rows.push({
      label: "Refund Amount",
      valueHtml: escapeHtml(fmt(opts.refund_amount as number)),
      big: true,
    })
  }

  const refundNote =
    showRefund
      ? `<p style="margin:8px 0 0 0;font-family:Arial,Helvetica,sans-serif;font-size:12px;line-height:18px;color:#7a7575;">Refunded to your original payment method within 5–7 business days.</p>`
      : ""

  const bodyHtml = `
    ${cfg.step ? progressTracker(cfg.step, stages) : ""}
    ${eyebrow(opts.customer_name ? `Hello, ${opts.customer_name}` : "Hello")}
    ${heading(cfg.title)}
    ${cfg.banner ? statusBadge(cfg.banner.label, cfg.banner.tone) : ""}
    ${divider(20)}
    ${paragraph(cfg.bodyHtml(opts))}
    ${detailsCard(cfg.cardTitle, rows)}
    ${
      multiProduct
        ? itemsTable({
            rows: products.map((p) => ({
              title: p.name,
              subtitle: p.variant,
              quantity: Number(p.quantity) || 0,
              thumbnail: p.thumbnail,
            })),
          })
        : ""
    }
    ${refundNote}
    ${checklist(cfg.checklist.title, cfg.checklist.items)}
    ${ctaButtons(cfg.primary(urls), cfg.secondary(urls))}
    ${contactLine()}`

  const text = renderPlainText({
    siteUrl: site,
    title: cfg.subject,
    body:
      (opts.customer_name ? `Hello, ${opts.customer_name}.\n\n` : "") +
      cfg.bodyText(opts) +
      `\n\nOrder Number: ${opts.order_number}` +
      products
        .map(
          (p) =>
            `\nProduct: ${p.name}${p.quantity != null ? `, ${p.quantity} units` : ""}`
        )
        .join("") +
      (products.length === 1 && opts.quantity_label && products[0].quantity == null
        ? `\nQuantity: ${opts.quantity_label}`
        : "") +
      chargeLines.map((l) => `\n${l.label}: ${l.value}`).join("") +
      (cfg.totalRowLabel && opts.total != null
        ? `\n${cfg.totalRowLabel}: ${fmt(opts.total)}`
        : "") +
      (showRefund ? `\nRefund Amount: ${fmt(opts.refund_amount as number)}` : "") +
      (p
        ? `\n\nPickup address: ${addressLine(p.address, p.city)}` +
          (p.phone ? `\nCall us: ${p.phone}` : "") +
          (p.maps_url ? `\nMap: ${p.maps_url}` : "") +
          (p.instructions ? `\nInstructions: ${p.instructions}` : "")
        : "") +
      (c
        ? (c.name || c.vehicle || c.phone ? "\n" : "") +
          (c.name ? `\nCourier: ${c.name}` : "") +
          (c.vehicle ? `\nVehicle: ${c.vehicle}` : "") +
          (c.phone ? `\nCourier phone: ${formatCourierPhone(c.phone, c.ext)}` : "")
        : ""),
    ctaLabel: cfg.primary(urls).label,
    ctaUrl: cfg.primary(urls).url,
    secondaryCtaLabel: cfg.secondary(urls).label,
    secondaryCtaUrl: cfg.secondary(urls).url,
  })

  return {
    subject: cfg.subject,
    html: renderBrandedEmail({
      siteUrl: site,
      preheader: `${cfg.subject} · ${opts.order_number}`,
      title: cfg.subject,
      bodyHtml,
    }),
    text,
  }
}
