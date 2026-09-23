import type { BusinessLocation } from "../api/admin/pg/settings/business-location"

/**
 * Customer self-pickup (2026-09-22) — the pure half. The DB-touching loaders
 * live in `pickup-options.ts`.
 *
 * The pickup option is an ordinary FLAT shipping option (GH₵0, manual
 * provider) whose shipping-option TYPE has code `pickup` — the shape
 * `seed-ghana.ts` has always created ("Store Pickup") and the one
 * `scripts/ensure-pickup-shipping-option.ts` creates on stores seeded without
 * it. It is identified by that type code, NEVER by name: an admin renaming it
 * must not turn pickup orders into delivery orders.
 *
 * ⚠⚠ Why the delivery path must exclude it: `chooseDeliveryOption` and
 * `flatFallbackFor` take "the first flat option" as the delivery fallback. On
 * a store that has Store Pickup, that fallback WAS free pickup — a Yango
 * outage would have silently attached a GH₵0 "delivery". `partitionOptions`
 * is the single place that split happens.
 *
 * An order's method is read from the shipping method it was actually charged
 * for (`fulfillmentMethodOf`), not from cart metadata: metadata is writable by
 * anyone holding the cart id through the public cart API, the attached option
 * is not.
 */

export const PICKUP_TYPE_CODE = "pickup"

export type FulfillmentMethod = "delivery" | "pickup"

export const FULFILLMENT_METHODS: readonly FulfillmentMethod[] = [
  "delivery",
  "pickup",
]

export type PickupOptionLike = {
  id: string
  type?: { code?: string | null } | null
  data?: Record<string, unknown> | null
}

export function isPickupOption(
  option: PickupOptionLike | null | undefined
): boolean {
  if (!option) return false
  if (option.type?.code === PICKUP_TYPE_CODE) return true
  return option.data?.pg_pickup === true
}

/** Split a cart's shipping options into the pickup option (first one found)
 *  and everything that is a real delivery. */
export function partitionOptions<T extends PickupOptionLike>(
  options: readonly T[] | null | undefined
): { pickup: T | null; delivery: T[] } {
  const list = options ?? []
  return {
    pickup: list.find((o) => isPickupOption(o)) ?? null,
    delivery: list.filter((o) => !isPickupOption(o)),
  }
}

/** The place a pickup customer collects from, as shown to customers. */
export type PickupPoint = {
  address: string
  city: string
  lat: number
  lng: number
  /** Customer-facing number to call — the dedicated pickup phone, else the
   *  Business Location phone. Null when neither is set. */
  phone: string | null
  instructions: string | null
  /** Plain Google Maps link to the pin. Short on purpose: it rides in an SMS. */
  maps_url: string
  /** One-line "address, city" for customers, without repeating the city when
   *  the saved address already names it (Places addresses usually do). */
  display: string
}

/**
 * "12 Spintex Rd, Accra" — but "…Spintex Road, Accra, Ghana" stays as it is:
 * Google Places addresses already end in the city, and appending it again
 * read "…Accra, Ghana, Accra" in the first live test (2026-09-23).
 */
export function addressLine(
  address: string,
  city: string | null | undefined
): string {
  const a = address.trim()
  const c = (city ?? "").trim()
  if (!c) return a
  const words = a.toLowerCase().split(/[^a-z0-9]+/)
  return words.includes(c.toLowerCase()) ? a : `${a}, ${c}`
}

export function mapsUrl(lat: number, lng: number): string {
  return `https://maps.google.com/?q=${lat},${lng}`
}

const clean = (v: string | null | undefined): string | null => {
  const t = (v ?? "").trim()
  return t ? t : null
}

/** Business Location → pickup point, or null when there is no usable
 *  address to send a customer to. */
export function pickupPointFrom(
  location: BusinessLocation | null | undefined
): PickupPoint | null {
  if (!location) return null
  const address = clean(location.address)
  if (!address) return null
  const city = clean(location.city) ?? "Accra"
  return {
    address,
    city,
    display: addressLine(address, city),
    lat: location.lat,
    lng: location.lng,
    phone: clean(location.pickup_phone) ?? clean(location.phone),
    instructions: clean(location.pickup_instructions),
    maps_url: mapsUrl(location.lat, location.lng),
  }
}

/**
 * Pickup is offered only when there is somewhere to send the customer AND a
 * number for them to call — the ready-for-pickup SMS promises one — AND the
 * store actually has a pickup shipping option to attach.
 */
export function isPickupAvailable(
  point: PickupPoint | null,
  hasPickupOption: boolean
): boolean {
  return !!point && !!point.phone && hasPickupOption
}

type MethodLike = { shipping_option_id?: string | null } | null | undefined

/**
 * "pickup" when any shipping method on the order/cart was the pickup option.
 * `metadataHint` (order.metadata.fulfillment_method) is consulted ONLY when no
 * method carries an option id at all — e.g. the option was hard-deleted — so
 * a tampered cart metadata value can never override a real attached method.
 */
export function fulfillmentMethodOf(
  methods: readonly MethodLike[] | null | undefined,
  pickupOptionIds: ReadonlySet<string>,
  metadataHint?: unknown
): FulfillmentMethod {
  const withIds = (methods ?? []).filter(
    (m): m is { shipping_option_id: string } => !!m?.shipping_option_id
  )
  if (withIds.length) {
    return withIds.some((m) => pickupOptionIds.has(m.shipping_option_id))
      ? "pickup"
      : "delivery"
  }
  return metadataHint === "pickup" ? "pickup" : "delivery"
}

/** Split "Ama K. Mensah" → first "Ama K.", last "Mensah" (Medusa wants both). */
function splitName(full: string): { first_name: string; last_name: string } {
  const parts = full.trim().split(/\s+/).filter(Boolean)
  if (parts.length <= 1) return { first_name: parts[0] ?? "", last_name: "" }
  return {
    first_name: parts.slice(0, -1).join(" "),
    last_name: parts[parts.length - 1],
  }
}

export type CollectorInput = {
  first_name?: string | null
  last_name?: string | null
  phone?: string | null
  company?: string | null
}

/**
 * The cart's shipping address for a pickup order: the COLLECTOR's name and
 * phone at the PICKUP POINT's address. Using the warehouse as the address
 * keeps every existing "has an address" gate (payment page, Paystack start,
 * Ghana tax region) working untouched, and every screen that prints the
 * address prints where the goods actually are.
 *
 * The address fields are always taken from the server's pickup point — a
 * client-supplied street is ignored, so a pickup order can never carry a
 * made-up address.
 */
export function pickupShippingAddress(
  point: PickupPoint,
  collector: CollectorInput
) {
  let first = clean(collector.first_name) ?? ""
  let last = clean(collector.last_name) ?? ""
  if (first && !last && first.includes(" ")) {
    ;({ first_name: first, last_name: last } = splitName(first))
  }
  return {
    first_name: first,
    last_name: last,
    phone: clean(collector.phone) ?? "",
    company: clean(collector.company) ?? undefined,
    address_1: point.address,
    city: point.city,
    country_code: "gh",
    metadata: {
      pickup: true,
      lat: point.lat,
      lng: point.lng,
    },
  }
}
