import { GREATER_ACCRA_RING } from "./greater-accra-boundary"

/**
 * Where home DELIVERY is offered (client, 2026-09-24): Greater Accra only,
 * while Settings → Platform → "Deliver within Greater Accra only" is on.
 * Pickup is never limited — a customer from anywhere may collect in Accra.
 *
 * The test is the customer's MAP PIN (the lat/lng the delivery form stores on
 * `shipping_address.metadata` for Yango), not the address text: every order is
 * saved with `city: "Accra"` regardless, and Google's formatted address is
 * free text. The pin is also what Yango drives to.
 *
 * Pure (no Medusa imports). The storefront carries a twin
 * (`src/lib/delivery-area.ts`) for the instant in-form alert; this one is the
 * rule that actually refuses the order.
 */

/** A pin this close OUTSIDE the line still counts as inside. Covers the
 *  outline's simplification (≤ ~55 m) and phone-GPS jitter on the border.
 *  ⚠ Kept well under Kasoa's 448 m (Central Region, centre just across the
 *  western border) so the tolerance never turns into "Kasoa is Accra". */
export const BORDER_TOLERANCE_M = 200

export const OUTSIDE_DELIVERY_AREA_MESSAGE =
  "Our delivery service area is restricted to Greater Accra Region at this time. For exceptions to be considered, kindly contact us."

export const MISSING_PIN_MESSAGE =
  "Please set your delivery location on the map so we can confirm we deliver there."

const EARTH_RADIUS_M = 6_371_000
const RAD = Math.PI / 180

/** Even-odd ray cast. The ring is [lat, lng]; x = lng, y = lat. */
function insideRing(
  ring: ReadonlyArray<readonly [number, number]>,
  lat: number,
  lng: number
): boolean {
  let inside = false
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [yi, xi] = ring[i]
    const [yj, xj] = ring[j]
    if (yi > lat !== yj > lat && lng < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) {
      inside = !inside
    }
  }
  return inside
}

/** Metres from the point to the ring's nearest edge. Equirectangular
 *  projection around the point: exact to well under a metre at this scale. */
export function distanceToRingM(
  ring: ReadonlyArray<readonly [number, number]>,
  lat: number,
  lng: number
): number {
  const kx = Math.cos(lat * RAD) * EARTH_RADIUS_M * RAD
  const ky = EARTH_RADIUS_M * RAD
  let best = Infinity
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const ax = (ring[j][1] - lng) * kx
    const ay = (ring[j][0] - lat) * ky
    const bx = (ring[i][1] - lng) * kx
    const by = (ring[i][0] - lat) * ky
    const dx = bx - ax
    const dy = by - ay
    const len2 = dx * dx + dy * dy
    let t = len2 ? -(ax * dx + ay * dy) / len2 : 0
    t = Math.max(0, Math.min(1, t))
    best = Math.min(best, Math.hypot(ax + t * dx, ay + t * dy))
  }
  return best
}

function isCoordinate(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v)
}

/** True when the pin is inside Greater Accra or within the border tolerance. */
export function isWithinGreaterAccra(lat: number, lng: number): boolean {
  if (!isCoordinate(lat) || !isCoordinate(lng)) return false
  if (insideRing(GREATER_ACCRA_RING, lat, lng)) return true
  return distanceToRingM(GREATER_ACCRA_RING, lat, lng) <= BORDER_TOLERANCE_M
}

export type DeliveryAreaVerdict =
  | { ok: true }
  | { ok: false; reason: "missing_pin" | "outside"; message: string }

/**
 * The delivery-step rule. `accraOnly` off → always ok. On → the pin must be
 * present and inside. A missing pin is refused rather than waved through: the
 * whole point is that nothing reaches payment unless we know it is in the area.
 */
export function checkDeliveryArea(input: {
  accraOnly: boolean
  lat: unknown
  lng: unknown
}): DeliveryAreaVerdict {
  if (!input.accraOnly) return { ok: true }
  if (!isCoordinate(input.lat) || !isCoordinate(input.lng)) {
    return { ok: false, reason: "missing_pin", message: MISSING_PIN_MESSAGE }
  }
  return isWithinGreaterAccra(input.lat, input.lng)
    ? { ok: true }
    : { ok: false, reason: "outside", message: OUTSIDE_DELIVERY_AREA_MESSAGE }
}

/** The pin a delivery address carries (`metadata.lat/lng`), numbers only. */
export function pinOf(address: unknown): { lat: unknown; lng: unknown } {
  const metadata =
    address && typeof address === "object"
      ? ((address as { metadata?: unknown }).metadata as Record<string, unknown> | null | undefined)
      : null
  return { lat: metadata?.lat, lng: metadata?.lng }
}
