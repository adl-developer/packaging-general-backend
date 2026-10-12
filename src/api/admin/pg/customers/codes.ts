import type OrderOpsModuleService from "../../../../modules/order-ops/service"
import type { CustomerCodeInput } from "../../../../utils/customer-code"

/**
 * Customer IDs ("C-TLRA-1Y8H", admin-only, 2026-10-06) for the portal's
 * customer and order screens. Assigned on first sight, so every customer the
 * portal shows has one (no separate backfill), and never changed afterwards
 * (see modules/order-ops/models/customer-reference.ts).
 *
 * Where the letters come from, in order of preference:
 *   company  the customer record's company, else the company typed at
 *            checkout on their EARLIEST order (checkout asks for a company on
 *            every order; sign-up only optionally)
 *   name     the customer record's name, else that order's contact person
 */

export type CheckoutDetails = {
  company?: string | null
  contact_person?: string | null
}

const text = (v: unknown): string | null =>
  typeof v === "string" && v.trim() ? v.trim() : null

/** The checkout company / contact person stored on an order's metadata. */
export function checkoutDetailsOf(metadata: unknown): CheckoutDetails {
  const m = (metadata ?? {}) as Record<string, unknown>
  return {
    company: text(m.company_name),
    contact_person: text(m.contact_person),
  }
}

/** An order or cart, as far as the checkout contact fallbacks need it. */
export type CheckoutSource = {
  metadata?: unknown
  shipping_address?: {
    first_name?: string | null
    last_name?: string | null
    phone?: string | null
  } | null
}

/** The phone a customer gave at checkout: the contact phone, else the
 *  delivery address's phone. Fallback for the customer record's own `phone`,
 *  which a guest checkout never fills (client asked for the phone on the
 *  Customers table, 2026-10-12). */
export function orderPhoneOf(order: CheckoutSource): string | null {
  const m = (order.metadata ?? {}) as Record<string, unknown>
  return text(m.contact_phone) ?? text(order.shipping_address?.phone)
}

/** The name a customer gave at checkout: the delivery page's name, else the
 *  contact person. Fallback for guest records, whose customer row has no name
 *  and so showed their email (client, 2026-10-12).
 *
 *  The delivery form splits one "name" box, and a single word is stored as
 *  BOTH first and last name ("Tina" → "Tina" / "Tina"), so an equal pair is
 *  one name, not two. "Customer" is that form's placeholder for a blank. */
export function checkoutNameOf(source: CheckoutSource): string | null {
  const first = text(source.shipping_address?.first_name)
  const last = text(source.shipping_address?.last_name)
  const parts =
    first && last && first.toLowerCase() === last.toLowerCase()
      ? [first]
      : [first, last].filter((p): p is string => Boolean(p))
  const delivery = parts.join(" ")
  if (delivery && delivery.toLowerCase() !== "customer") return delivery
  return checkoutDetailsOf(source.metadata).contact_person ?? null
}

/** First phone / name found across `sources`, newest first. */
export function checkoutContactOf(sources: CheckoutSource[]): {
  name: string | null
  phone: string | null
} {
  let name: string | null = null
  let phone: string | null = null
  for (const s of sources) {
    name ??= checkoutNameOf(s)
    phone ??= orderPhoneOf(s)
    if (name && phone) break
  }
  return { name, phone }
}

/** Order / cart fields the fallbacks above read. */
export const CHECKOUT_CONTACT_FIELDS = [
  "metadata",
  "shipping_address.first_name",
  "shipping_address.last_name",
  "shipping_address.phone",
]

export function codeInput(
  customer: {
    email: string
    first_name?: string | null
    last_name?: string | null
    full_name?: string | null
    company?: string | null
  },
  checkout?: CheckoutDetails
): CustomerCodeInput & { email: string } {
  const hasName = Boolean(
    text(customer.first_name) || text(customer.last_name) || text(customer.full_name)
  )
  return {
    email: customer.email,
    company: text(customer.company) ?? checkout?.company ?? null,
    first_name: customer.first_name ?? null,
    last_name: customer.last_name ?? null,
    full_name: hasName ? customer.full_name ?? null : checkout?.contact_person ?? null,
  }
}

/**
 * Codes for many customers at once: one read for the ones that have an ID,
 * then a create for each that doesn't (only on their first appearance).
 * Keyed by lower-cased email.
 */
export async function ensureCustomerCodes(
  orderOps: OrderOpsModuleService,
  inputs: (CustomerCodeInput & { email: string })[]
): Promise<Map<string, string>> {
  const codes = await orderOps.customerCodesByEmail(inputs.map((i) => i.email))
  for (const input of inputs) {
    const key = input.email.trim().toLowerCase()
    if (!key || codes.has(key)) continue
    const code = await orderOps.ensureCustomerCode(input)
    if (code) codes.set(key, code)
  }
  return codes
}
