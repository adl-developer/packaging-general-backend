import {
  adminUrl,
  ctaButtons,
  detailsCard,
  escapeHtml,
  eyebrow,
  formatMoney,
  heading,
  itemsTable,
  paragraph,
  renderBrandedEmail,
  renderPlainText,
  type DetailRow,
} from "./base"
import type { OrderAddress, OrderItemLine } from "./order-confirmation"

export type NewOrderAlertOptions = {
  /** Formatted customer-facing number, e.g. "PG-2026-037". */
  order_number: string
  order_date?: string | Date | null
  customer_name?: string | null
  customer_email?: string | null
  customer_phone?: string | null
  /** GOODS only — the platform fee line is filtered out by the caller. */
  items: OrderItemLine[]
  /** What the customer paid, VAT and delivery included. */
  total: number
  currency_code: string
  fulfillment?: "delivery" | "pickup" | null
  /** Shipping method name, e.g. "Yango Delivery". */
  delivery_method?: string | null
  /** Shown for delivery only — on a pickup order it is the store's own address. */
  shipping_address?: OrderAddress | null
}

/**
 * Internal "a new order came in" notice for the admin team — NOT a customer
 * email (that is order-confirmation.ts). One email per order, sent on
 * `order.placed`, i.e. after Paystack has taken the money.
 *
 * Built to be triaged from a phone notification: the subject carries the order
 * number and total, the body leads with who ordered and how to reach them, and
 * the button opens the order in the admin portal. No charge ladder — staff
 * read the breakdown in the portal; this only has to say "act on this".
 */
export function newOrderAlertEmail(opts: NewOrderAlertOptions): {
  subject: string
  html: string
  text: string
} {
  const fmt = (n: number) => formatMoney(n, opts.currency_code)
  const isPickup = opts.fulfillment === "pickup"
  const total = fmt(opts.total)
  // " | " rather than a dash in titles — no em dashes in user-visible copy.
  const subject = `New order ${opts.order_number} | ${total}`

  const placedAt = new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "Africa/Accra",
  }).format(opts.order_date ? new Date(opts.order_date) : new Date())

  const itemCount = opts.items.reduce((n, i) => n + (i.quantity || 0), 0)
  const address = isPickup ? "" : addressLine(opts.shipping_address)
  const method = isPickup
    ? "Customer pickup"
    : opts.delivery_method || "Delivery"

  const details: { label: string; value: string; big?: boolean }[] = [
    { label: "Order", value: opts.order_number },
    { label: "Placed", value: placedAt },
    { label: "Customer", value: opts.customer_name || "-" },
    { label: "Email", value: opts.customer_email || "-" },
    { label: "Phone", value: opts.customer_phone || "-" },
    { label: isPickup ? "Pickup" : "Delivery", value: method },
    ...(address ? [{ label: "Deliver to", value: address }] : []),
    { label: "Order Total", value: total, big: true },
  ]

  // Links into the ADMIN portal, never the storefront; plain text when
  // ADMIN_URL is unset (see adminUrl() in ./base.ts). `range=all` so the
  // orders screen doesn't redirect to its default 7-day window first.
  const admin = adminUrl()
  const orderUrl = admin
    ? `${admin}/orders?q=${encodeURIComponent(opts.order_number)}&range=all`
    : null

  const detailRows: DetailRow[] = details.map((d) => ({
    label: d.label,
    valueHtml: escapeHtml(d.value),
    big: d.big,
  }))

  const bodyHtml = [
    eyebrow("New Order"),
    heading(`${opts.order_number} | ${total}`),
    paragraph(
      `${escapeHtml(opts.customer_name || "A customer")} placed an order for ` +
        `<strong>${itemCount} item${itemCount === 1 ? "" : "s"}</strong>. ` +
        (isPickup
          ? "They will collect it from the store."
          : "It needs to be scheduled for delivery."),
      { marginTop: 16 }
    ),
    detailsCard("Order Details", detailRows),
    itemsTable({
      rows: opts.items.map((i) => ({
        title: i.title,
        subtitle: i.variant,
        quantity: i.quantity,
        unit_price: i.unit_price,
        thumbnail: i.thumbnail,
      })),
      fmt,
    }),
    orderUrl
      ? ctaButtons({ label: "Open in Admin", url: orderUrl })
      : paragraph("Open the Orders screen in the admin portal to process it."),
  ].join("")

  const bodyText =
    `${opts.customer_name || "A customer"} placed an order.\n\n` +
    details.map((d) => `${d.label}: ${d.value}`).join("\n") +
    "\n\nItems:\n" +
    opts.items
      .map(
        (i) =>
          `  - ${i.title}${i.variant ? ` (${i.variant})` : ""}, Qty ${i.quantity}: ${fmt(i.unit_price * i.quantity)}`
      )
      .join("\n") +
    (orderUrl ? "" : "\n\nOpen the Orders screen in the admin portal to process it.")

  return {
    subject,
    html: renderBrandedEmail({
      title: subject,
      preheader: `${opts.customer_name || "New customer"} | ${itemCount} item${itemCount === 1 ? "" : "s"} | ${method}`,
      bodyHtml,
    }),
    text: renderPlainText({
      title: subject,
      body: bodyText,
      ...(orderUrl ? { ctaLabel: "Open in Admin", ctaUrl: orderUrl } : {}),
    }),
  }
}

function addressLine(addr?: OrderAddress | null): string {
  if (!addr) return ""
  return [addr.address_1, addr.address_2, addr.city, addr.province]
    .map((s) => s?.trim())
    .filter(Boolean)
    .join(", ")
}
