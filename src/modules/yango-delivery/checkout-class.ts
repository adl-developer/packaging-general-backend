import type { QuotePlan } from "./quote-plan"

/**
 * Which Yango class checkout priced an order's delivery with (2026-10-07).
 *
 * The admin's Delivery Setup shows it as a hint so the operator books the
 * same type and the cost lands near what the customer paid. It cannot be
 * worked out later from the order: the class rule changes (it did on
 * 2026-10-07, when flat-packed volume joined weight), so the provider
 * records it on the shipping method's `data` at the moment the method is
 * attached, and Medusa copies that onto the order's shipping method.
 */

export const CHECKOUT_CLASS_KEY = "pg_checkout_class"

export type CheckoutClassRecord = {
  /** null when checkout charged the flat fallback fee. */
  delivery_class: "courier" | "cargo" | null
  /** Cargo is always XS: checkout prices cargo without a cargo_type,
   *  which Yango prices as its XS body (quote-plan.ts). */
  vehicle_type: "van_xs" | null
  basis: "quote" | "fallback"
}

export type CheckoutDelivery = CheckoutClassRecord & {
  /** The delivery fee on the order (ex-VAT), as charged. */
  amount: number
}

const FALLBACK: CheckoutClassRecord = { delivery_class: null, vehicle_type: null, basis: "fallback" }

/** `livePriced` = the price attached came from Yango, not the fallback fee. */
export function recordCheckoutClass(plan: QuotePlan, livePriced: boolean): CheckoutClassRecord {
  if (plan.kind !== "quote" || !livePriced) return { ...FALLBACK }
  return plan.deliveryClass.taxi_class === "cargo"
    ? { delivery_class: "cargo", vehicle_type: "van_xs", basis: "quote" }
    : { delivery_class: "courier", vehicle_type: null, basis: "quote" }
}

function parseRecord(raw: unknown): CheckoutClassRecord | null {
  if (!raw || typeof raw !== "object") return null
  const r = raw as Record<string, unknown>
  if (r.basis === "fallback") return { ...FALLBACK }
  if (r.basis !== "quote") return null
  if (r.delivery_class === "courier" && r.vehicle_type == null) {
    return { delivery_class: "courier", vehicle_type: null, basis: "quote" }
  }
  if (r.delivery_class === "cargo" && r.vehicle_type === "van_xs") {
    return { delivery_class: "cargo", vehicle_type: "van_xs", basis: "quote" }
  }
  return null
}

/** The recorded class off an order's shipping methods; null for orders
 *  placed before it was recorded (or not delivered by Yango). */
export function readCheckoutDelivery(
  methods: Array<{ amount?: unknown; data?: Record<string, unknown> | null } | null> | null | undefined
): CheckoutDelivery | null {
  for (const m of methods ?? []) {
    const rec = parseRecord(m?.data?.[CHECKOUT_CLASS_KEY])
    if (rec) return { ...rec, amount: Number(m?.amount ?? 0) }
  }
  return null
}
