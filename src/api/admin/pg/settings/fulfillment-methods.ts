/**
 * Which fulfilment methods checkout offers — Settings → Platform → "Customer
 * pickup" and "Home delivery" switches (client, 2026-10-12).
 *
 * Stored under `store.metadata.fulfillment_methods` beside the delivery-area
 * switch — no migration, same admin-only Platform route.
 *
 * Decisions (user, 2026-10-12):
 *  - BOTH may be off. That pauses checkout: the delivery step shows a "not
 *    taking orders" notice with the contact options and nothing can be paid.
 *  - A switched-off method is still SHOWN at checkout, greyed out as
 *    "Currently unavailable", not hidden.
 *
 * ⚠ Default is ON for both, and anything malformed reads as ON: a store that
 * never saved the switches must keep the checkout it has today. (Pickup still
 * also needs a pickup point + option to be offered at all; this switch can
 * only take it away, never conjure it.)
 */

export const FULFILLMENT_METHODS_KEY = "fulfillment_methods"

export type FulfillmentMethodsConfig = {
  pickup: boolean
  delivery: boolean
}

export const DEFAULT_FULFILLMENT_METHODS: FulfillmentMethodsConfig = {
  pickup: true,
  delivery: true,
}

export type FulfillmentMethodsError = {
  field: keyof FulfillmentMethodsConfig | "config"
  message: string
}

/** Customer-facing refusals. The storefront matches these BY TEXT (its SDK
 *  drops the `code`), so keep them verbatim with `lib/fulfillment-methods.ts`. */
export const PICKUP_OFF_MESSAGE =
  "Pickup is currently unavailable. Please choose delivery or contact us."
export const DELIVERY_OFF_MESSAGE =
  "Delivery is currently unavailable. Please choose pickup or contact us."
export const CHECKOUT_PAUSED_MESSAGE =
  "We're not taking orders online right now. Please contact us to place your order."

export function readFulfillmentMethods(
  metadata: Record<string, unknown> | null | undefined
): FulfillmentMethodsConfig {
  const raw = metadata?.[FULFILLMENT_METHODS_KEY]
  if (!raw || typeof raw !== "object") return { ...DEFAULT_FULFILLMENT_METHODS }
  const r = raw as Record<string, unknown>
  return {
    pickup: typeof r.pickup === "boolean" ? r.pickup : DEFAULT_FULFILLMENT_METHODS.pickup,
    delivery:
      typeof r.delivery === "boolean" ? r.delivery : DEFAULT_FULFILLMENT_METHODS.delivery,
  }
}

/** Field errors for a submitted config; empty when it can be saved. Both off
 *  is VALID (it pauses checkout, by decision). */
export function validateFulfillmentMethods(input: unknown): FulfillmentMethodsError[] {
  if (!input || typeof input !== "object") {
    return [{ field: "config", message: "Pickup and delivery settings are missing." }]
  }
  const r = input as Record<string, unknown>
  if (typeof r.pickup !== "boolean") {
    return [{ field: "pickup", message: "Customer pickup must be on or off." }]
  }
  if (typeof r.delivery !== "boolean") {
    return [{ field: "delivery", message: "Home delivery must be on or off." }]
  }
  return []
}

/** The refusal for a checkout that asks for `method`, or null when allowed. */
export function fulfillmentRefusal(
  config: FulfillmentMethodsConfig,
  method: "pickup" | "delivery"
): { message: string; code: string } | null {
  if (!config.pickup && !config.delivery) {
    return { message: CHECKOUT_PAUSED_MESSAGE, code: "checkout_paused" }
  }
  if (method === "pickup" && !config.pickup) {
    return { message: PICKUP_OFF_MESSAGE, code: "pickup_off" }
  }
  if (method === "delivery" && !config.delivery) {
    return { message: DELIVERY_OFF_MESSAGE, code: "delivery_off" }
  }
  return null
}
