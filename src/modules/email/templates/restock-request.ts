import {
  adminUrl,
  ctaButtons,
  detailsCard,
  escapeAttr,
  escapeHtml,
  eyebrow,
  heading,
  paragraph,
  renderBrandedEmail,
  renderPlainText,
  type DetailRow,
} from "./base"

/**
 * Internal "a customer wants more than we have" notice for PG's admins and
 * super admins (2026-09-29) — NOT a customer email. Sent when a customer
 * submits the storefront's Request restock form (product page, or the cart
 * after an add failed for stock).
 *
 * The staff email shows the real number in stock; the customer-facing copy
 * deliberately never does (user decision 2026-09-29).
 */
export type RestockRequestEmailInput = {
  customer: { name: string; email: string; phone: string }
  productTitle: string
  /** "Size: Large / Material: Kraft" or the variant title; null when none. */
  variantLabel: string | null
  sku: string | null
  requested: number
  /** Units available right now; null when the item isn't stock-tracked. */
  available: number | null
  /** The storefront page the customer was on, if known. */
  pageUrl?: string | null
}

const n = (v: number) => new Intl.NumberFormat("en-GH").format(v)

export function productLine(input: Pick<RestockRequestEmailInput, "productTitle" | "variantLabel">): string {
  return input.variantLabel ? `${input.productTitle} (${input.variantLabel})` : input.productTitle
}

/** mailto: for the "Contact Customer" button, pre-addressed and pre-filled. */
export function contactCustomerMailto(input: RestockRequestEmailInput): string {
  const product = productLine(input)
  const subject = `Your request for ${n(input.requested)} × ${input.productTitle}`
  const body =
    `Hi ${input.customer.name},\n\n` +
    `Thanks for your interest in ${n(input.requested)} units of ${product}. ` +
    `We don't have that many in stock right now, and we're following up on your restock request.\n\n` +
    `Packaging General`
  return `mailto:${encodeURIComponent(input.customer.email)}?subject=${encodeURIComponent(
    subject
  )}&body=${encodeURIComponent(body)}`
}

export function renderRestockRequestEmail(input: RestockRequestEmailInput): {
  subject: string
  html: string
  text: string
} {
  const product = productLine(input)
  const subject = `Restock request: ${n(input.requested)} × ${input.productTitle}`
  const stockText =
    input.available === null ? "Not stock-tracked" : `${n(input.available)} available`
  const { name, email, phone } = input.customer
  const telHref = phone.replace(/[^0-9+]/g, "")

  const customerRows: DetailRow[] = [
    { label: "Name", valueHtml: escapeHtml(name) },
    {
      label: "Email",
      valueHtml: `<a href="mailto:${escapeAttr(email)}" style="color:#6c4db5;text-decoration:none;">${escapeHtml(email)}</a>`,
    },
    {
      label: "Phone",
      valueHtml: telHref
        ? `<a href="tel:${escapeAttr(telHref)}" style="color:#6c4db5;text-decoration:none;">${escapeHtml(phone)}</a>`
        : escapeHtml(phone),
    },
  ]
  const requestRows: DetailRow[] = [
    { label: "Product", valueHtml: escapeHtml(input.productTitle) },
    ...(input.variantLabel ? [{ label: "Options", valueHtml: escapeHtml(input.variantLabel) }] : []),
    ...(input.sku ? [{ label: "SKU", valueHtml: escapeHtml(input.sku) }] : []),
    { label: "Units requested", valueHtml: escapeHtml(n(input.requested)), big: true },
    { label: "In stock now", valueHtml: escapeHtml(stockText) },
  ]

  const admin = adminUrl()
  const contact = { label: "Contact Customer", url: contactCustomerMailto(input) }
  const buttons = admin
    ? ctaButtons({ label: "Update Inventory", url: `${admin}/inventory` }, contact)
    : ctaButtons(contact)

  const bodyHtml = [
    eyebrow("Restock Request"),
    heading(`${name} wants ${n(input.requested)} × ${input.productTitle}`),
    paragraph(
      `${escapeHtml(name)} wants <strong>${escapeHtml(n(input.requested))} units</strong> of ` +
        `<strong>${escapeHtml(product)}</strong>, but there isn't enough inventory to fill the order.`
    ),
    detailsCard("Customer", customerRows),
    detailsCard("Request", requestRows),
    buttons,
    ...(input.pageUrl
      ? [paragraph(`Requested from ${escapeHtml(input.pageUrl)}`, { muted: true, marginTop: 16 })]
      : []),
  ].join("")

  const bodyText = [
    `${name} wants ${n(input.requested)} units of ${product}, but there isn't enough inventory to fill the order.`,
    "",
    "CUSTOMER",
    `Name: ${name}`,
    `Email: ${email}`,
    `Phone: ${phone}`,
    "",
    "REQUEST",
    `Product: ${input.productTitle}`,
    ...(input.variantLabel ? [`Options: ${input.variantLabel}`] : []),
    ...(input.sku ? [`SKU: ${input.sku}`] : []),
    `Units requested: ${n(input.requested)}`,
    `In stock now: ${stockText}`,
    ...(input.pageUrl ? ["", `Requested from ${input.pageUrl}`] : []),
  ].join("\n")

  return {
    subject,
    html: renderBrandedEmail({
      title: subject,
      preheader: `${name} wants ${n(input.requested)} units; ${stockText.toLowerCase()}`,
      bodyHtml,
    }),
    text: renderPlainText({
      title: subject,
      body: bodyText,
      ...(admin ? { ctaLabel: "Update Inventory", ctaUrl: `${admin}/inventory` } : {}),
      secondaryCtaLabel: "Contact Customer",
      secondaryCtaUrl: `mailto:${email}`,
    }),
  }
}
