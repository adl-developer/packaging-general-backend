import type { ILockingModule, MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { randomUUID } from "node:crypto"
import { YangoClient } from "../../../../../../modules/yango-delivery/client"
import {
  TERMINAL_STATUSES,
  type CancelInfoResponse,
  type CheckPriceRequest,
  type ClaimCreateRequest,
  type ClaimStatus,
  type YangoItem,
} from "../../../../../../modules/yango-delivery/types"
import {
  orderItemQuantity,
  orderItemUnitPrice,
  orderItemUnitWeightGrams,
} from "../../../../../../utils/order-items"
import { isPlatformFeeLine } from "../../../../../../utils/platform-fee-config"
import {
  readBusinessLocation,
  type BusinessLocation,
} from "../../../settings/business-location"
import { supportEmail } from "../../../../../../modules/email/templates/base"
import { composeDue } from "./compose-due"
import {
  buildRequirements,
  type BookingDetails,
} from "../../../../../../modules/yango-delivery/requirements"

/**
 * Yango booking support for the delivery route — the pieces between "the
 * operator clicked" and "the claim exists".
 *
 * Follows the quickstart flow (delivery.yango.com/docs/en/api/express/
 * quickstart): claims/create → poll claims/info until the claim carries an
 * offer (`ready_for_approval`) → claims/accept starts the courier search.
 * `check-price` (the flat-shape estimator, validated live 2026-08-19) backs
 * the non-committal quote shown BEFORE the operator confirms; the claim's own
 * offer at accept time is the authoritative price and is what gets persisted.
 *
 * Payload builders are pure and unit-tested; everything touching the
 * container lives in small resolvers the route composes.
 */

/**
 * A refusal whose message is written FOR the operator and safe to show
 * verbatim. Everything else that escapes the booking route (a DB error, a
 * TypeError, an infrastructure message) is logged and replaced by a generic
 * sentence — those texts are for logs, not the dialog (review 2026-09-04).
 */
export class BookingRefusedError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "BookingRefusedError"
  }
}

// ── container resolvers ─────────────────────────────────────────────────────

type YangoProviderShape = {
  isEnabled?: () => boolean
  client_?: YangoClient | null
}

/**
 * A usable Yango client, or null when no token is configured.
 *
 * Prefers the provider's own client (since 2026-09-08 the provider is
 * enabled by the token alone, so this is the normal path); falls back to
 * constructing a client from the env token when the provider is not
 * registered (a test container) so booking never depends on module wiring.
 */
let fallbackClient: YangoClient | null = null
export function resolveYangoClient(container: MedusaContainer): YangoClient | null {
  try {
    const svc = container.resolve<YangoProviderShape>("fp_yango_yango")
    if (svc?.isEnabled?.() && svc.client_) return svc.client_
  } catch {
    /* provider not registered */
  }
  const token = process.env.YANGO_OAUTH_TOKEN
  if (!token) return null
  if (!fallbackClient) {
    fallbackClient = new YangoClient({
      oauthToken: token,
      baseUrl: process.env.YANGO_BASE_URL || undefined,
    })
  }
  return fallbackClient
}

/** Business Location from Settings, falling back to YANGO_WAREHOUSE_* env —
 *  see settings/business-location.ts for why Settings owns this. */
export async function resolveWarehouse(
  container: MedusaContainer
): Promise<BusinessLocation | null> {
  const query = container.resolve(ContainerRegistrationKeys.QUERY)
  const {
    data: [store],
  } = await query.graph({ entity: "store", fields: ["id", "metadata"] })
  return readBusinessLocation(
    (store?.metadata as Record<string, unknown> | null) ?? null
  ).location
}

// ── order-side extraction (pure) ────────────────────────────────────────────

export type BookingDestination = {
  name: string
  phone: string
  address: string
  /** [lng, lat] — lon FIRST (validated live: [lat, lon] → no_zone_id). */
  coords: [number, number]
}

/** The customer stop, from the order's shipping address. Coordinates come
 *  from the checkout map pin (metadata lat/lng) — Yango has no geocoder, so
 *  no pin means no booking, full stop. */
export function bookingDestination(order: {
  shipping_address?: {
    first_name?: string | null
    last_name?: string | null
    phone?: string | null
    address_1?: string | null
    city?: string | null
    metadata?: Record<string, unknown> | null
  } | null
}): BookingDestination | null {
  const addr = order.shipping_address
  if (!addr) return null
  const meta = addr.metadata ?? {}
  const lat = Number(meta.lat ?? meta.latitude)
  const lng = Number(meta.lng ?? meta.longitude ?? meta.lon)
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null
  return {
    name:
      [addr.first_name, addr.last_name].filter(Boolean).join(" ") || "Customer",
    phone: addr.phone ?? "",
    address:
      [addr.address_1, addr.city].filter(Boolean).join(", ") || "Accra",
    coords: [lng, lat],
  }
}

export type BookingLine = {
  title: string
  quantity: number
  unit_price: number
  /** Unit weight in grams (variant, else product); null = unweighed row. */
  weight_grams: number | null
}

/** What Yango is told a unit weighs when the catalogue has no figure. Only
 *  pre-2026-09-07 rows (or deleted variants) can still hit this — every
 *  variant saved since then carries a weight. Kept at the historical 0.5 kg
 *  so an unweighed line is never booked LIGHTER than it used to be. */
export const UNWEIGHED_UNIT_KG = 0.5

/** Unit weight in kg for the Yango payloads (3 dp, like the checkout quote). */
export function unitWeightKg(line: Pick<BookingLine, "weight_grams">): number {
  return line.weight_grams != null && line.weight_grams > 0
    ? Math.round(line.weight_grams) / 1000
    : UNWEIGHED_UNIT_KG
}

/** Which stops an item travels between. The drop-off is named in BOTH
 *  spellings: the claims/create reference requires Yango's `droppof_point`,
 *  while our `dropoff_point` is what every booking until 2026-10-01 sent and
 *  Yango accepted. */
const ITEM_STOPS = { pickup_point: 1, dropoff_point: 2, droppof_point: 2 } as const

/** Items for the claim — real catalogue weights since 2026-09-18 (before
 *  that every unit was sent as 0.5 kg, whatever it weighed). */
export function bookingItems(lines: BookingLine[]): YangoItem[] {
  if (!lines.length) {
    return [
      {
        ...ITEM_STOPS,
        title: "Order",
        quantity: 1,
        cost_value: "0",
        cost_currency: "GHS",
        weight: UNWEIGHED_UNIT_KG,
      },
    ]
  }
  return lines.map((l) => ({
    ...ITEM_STOPS,
    title: l.title.slice(0, 100),
    quantity: Math.max(1, Math.floor(l.quantity)),
    cost_value: String(Math.max(0, Math.round(l.unit_price))),
    cost_currency: "GHS",
    weight: unitWeightKg(l),
  }))
}

// ── payload builders (pure) ─────────────────────────────────────────────────

// Class/vehicle vocabulary → Yango `requirements` now lives in the module
// (`modules/yango-delivery/requirements.ts`) so the checkout quote planner
// and this booking path send the same shape. Re-exported for the tests and
// the route, which import from here.
export {
  buildRequirements,
  type BookingDetails,
} from "../../../../../../modules/yango-delivery/requirements"

/** The FLAT estimator payload (shape validated live 2026-08-19). Items are
 *  one entry per goods line with the real unit weight — the same shape the
 *  checkout planner sends — so the admin's quote prices the load the
 *  customer's quote did. (Until 2026-09-18 it sent ONE parcel of
 *  `order.items.length` × 0.5 kg.) */
export function buildQuotePayload(
  warehouse: BusinessLocation,
  dest: BookingDestination,
  details: BookingDetails,
  lines: BookingLine[]
): CheckPriceRequest {
  const items = lines.length
    ? lines.map((l) => ({
        quantity: Math.max(1, Math.floor(l.quantity)),
        weight: unitWeightKg(l),
      }))
    : [{ quantity: 1, weight: UNWEIGHED_UNIT_KG }]
  return {
    items,
    route_points: [
      {
        id: 1,
        coordinates: [warehouse.lng, warehouse.lat],
        fullname: `${warehouse.address}, ${warehouse.city}`,
      },
      { id: 2, coordinates: dest.coords, fullname: dest.address },
    ],
    requirements: buildRequirements(details),
    ...(composeDue(details.pickup_date, details.pickup_time)
      ? { due: composeDue(details.pickup_date, details.pickup_time)! }
      : {}),
  }
}

/**
 * Yango validates every contact phone against `[0-9 ()\-+]+` (first live
 * booking, 2026-09-03: an EMPTY warehouse phone was rejected as
 * "value doesn't match pattern"). Strip anything else; return null when
 * nothing usable remains so the caller can refuse with a real reason
 * instead of relaying an opaque 400.
 */
export function yangoPhone(raw: string | null | undefined): string | null {
  const cleaned = (raw ?? "").replace(/[^0-9 ()\-+]/g, "").trim()
  return /\d/.test(cleaned) ? cleaned : null
}

/**
 * Why a booking cannot be sent yet — the operator-facing precondition
 * checks that a bare payload build would otherwise surface as a Yango 400.
 */
export function bookingBlocker(
  warehouse: BusinessLocation,
  dest: BookingDestination
): string | null {
  if (!yangoPhone(warehouse.phone))
    return "Yango needs a pickup contact phone. Set the pickup phone in Settings → Business Location first."
  if (!yangoPhone(dest.phone))
    return "The customer's phone number is missing or unusable. Yango requires one for the delivery contact."
  return null
}

/** The NESTED claims/create payload (quickstart shape). Live-validated
 *  2026-09-03 up to the phone rule above; the account's offer engine must
 *  be active (funded) for the create to succeed. */
export function buildClaimPayload(
  warehouse: BusinessLocation,
  dest: BookingDestination,
  details: BookingDetails,
  items: YangoItem[],
  orderRef: { id: string; display: string },
  /** Our status webhook (utils/yango-callback.ts); null = poll only. */
  callbackUrl: string | null = null
): ClaimCreateRequest {
  const due = composeDue(details.pickup_date, details.pickup_time)
  // Per-order switch (2026-09-30), default OFF (user). Sent explicitly on
  // both stops either way: true is how Yango's own portal books, false is
  // Yango's API default (the rider needs the SMS code). Only an explicit
  // true from the order turns codes on.
  const skip_confirmation = details.confirmation_codes !== true
  return {
    ...(callbackUrl ? { callback_properties: { callback_url: callbackUrl } } : {}),
    items,
    route_points: [
      {
        point_id: 1,
        visit_order: 1,
        type: "source",
        address: {
          fullname: `${warehouse.address}, ${warehouse.city}`,
          coordinates: [warehouse.lng, warehouse.lat],
          country: "Ghana",
          city: warehouse.city,
        },
        contact: {
          name: "Packaging General",
          phone: yangoPhone(warehouse.phone) ?? "",
          // The claims/create reference marks email "mandatory for source
          // and return points" (doc audit 2026-09-30); Yango builds the
          // return point from this one.
          email: supportEmail(),
        },
        skip_confirmation,
      },
      {
        point_id: 2,
        visit_order: 2,
        type: "destination",
        address: {
          fullname: dest.address,
          coordinates: dest.coords,
          country: "Ghana",
          city: "Accra",
          ...(details.driver_note ? { comment: details.driver_note } : {}),
        },
        contact: { name: dest.name, phone: yangoPhone(dest.phone) ?? "" },
        external_order_id: orderRef.display,
        skip_confirmation,
      },
    ],
    client_requirements: {
      ...buildRequirements(details),
      // Every claim carried "The \"Courier Pro\" option is not available"
      // while this was unset; the reference scopes it to Express and Courier.
      // Claims only: check-price accepts it but prices identically (probed
      // 2026-09-30), so the quote and checkout payloads stay as they were.
      ...(details.delivery_class === "cargo" ? {} : { pro_courier: false }),
    },
    ...(due ? { due } : {}),
    comment: details.driver_note || `Order ${orderRef.display}`,
    referral_source: orderRef.id,
  }
}

// ── claim polling ───────────────────────────────────────────────────────────

/** Poll claims/info until the claim carries an offer (quickstart step 2).
 *  `ready_for_approval` = offer ready; estimating_failed/failed = no offer.
 *  ~10s cap: longer means the API is misbehaving and the operator should
 *  retry rather than hold an open request. */
export async function pollUntilOffer(client: YangoClient, claimId: string) {
  const deadline = Date.now() + 10_000
  for (;;) {
    const claim = await client.getClaim(claimId)
    if (claim.status === "ready_for_approval" || claim.status === "accepted") {
      return claim
    }
    if (claim.status === "estimating_failed" || claim.status === "failed") {
      throw new BookingRefusedError(
        `Yango could not price this delivery (status=${claim.status}). ` +
          "Check the pickup and delivery pins are correct and try again."
      )
    }
    if (Date.now() >= deadline) {
      throw new BookingRefusedError(
        `Yango is still estimating claim ${claimId}. Try again in a moment.`
      )
    }
    await new Promise((r) => setTimeout(r, 1_000))
  }
}

// ── booking start decision (pure) ───────────────────────────────────────────

export type BookingStart =
  | { mode: "booked"; claimId: string }
  | { mode: "resume"; claimId: string }
  | { mode: "create"; requestId: string }

/**
 * What a Book click should do given the FRESH assignment row (re-read under
 * the lock, never the one loaded at the top of the request):
 *
 *   booked  → a live, ACCEPTED claim exists — refuse, cancel it first.
 *   resume  → a claim exists that is neither terminal nor accepted (a
 *             previous attempt died between create and accept). Skip
 *             create; poll + accept the claim we already have. This is the
 *             partial-failure recovery the review found missing.
 *   create  → no usable claim. Reuse the stored request_id ONLY when no
 *             claim ever came back for it (create itself failed); once a
 *             claim id is stored — even a failed one — the next attempt is
 *             a NEW intent and gets a new id, otherwise Yango keeps handing
 *             back the same dead claim forever.
 */
export function decideBookingStart(fresh: {
  yango_claim_id?: string | null
  yango_status?: string | null
  yango_request_id?: string | null
  booked_at?: Date | string | null
}, newId: () => string): BookingStart {
  const status = (fresh.yango_status ?? "") as ClaimStatus
  const live = Boolean(fresh.yango_claim_id) && !TERMINAL_STATUSES.has(status)
  if (live && (fresh.booked_at || status === "accepted")) {
    return { mode: "booked", claimId: fresh.yango_claim_id! }
  }
  if (live) {
    return { mode: "resume", claimId: fresh.yango_claim_id! }
  }
  const reuse = fresh.yango_request_id && !fresh.yango_claim_id
  return { mode: "create", requestId: reuse ? fresh.yango_request_id! : newId() }
}

// ── manifest from a raw graph order (pure) ──────────────────────────────────

/**
 * Order lines → booking lines. Two project rules the first cut missed
 * (review 2026-09-04): quantity lives on `items.detail` (`items.quantity` is
 * undefined via query.graph — the 800-unit test order booked as 1 carton),
 * and the platform fee is a CHARGE, never a deliverable — it must not be
 * handed to a courier as a box.
 */
export function manifestLines(
  items: Array<Record<string, unknown> | null | undefined> | null | undefined
): BookingLine[] {
  return (items ?? [])
    .filter((i): i is Record<string, unknown> => !!i && !isPlatformFeeLine(i))
    .map((i) => ({
      title: String(i.product_title || i.title || "Item"),
      quantity: orderItemQuantity(i as Parameters<typeof orderItemQuantity>[0]),
      unit_price: orderItemUnitPrice(i as Parameters<typeof orderItemUnitPrice>[0]),
      weight_grams: orderItemUnitWeightGrams(
        i as Parameters<typeof orderItemUnitWeightGrams>[0]
      ),
    }))
    .filter((l) => l.quantity > 0)
}

// ── single-writer lock ──────────────────────────────────────────────────────

/** How long the per-order lock may outlive a crashed holder (seconds). The
 *  worst honest booking is ~1 min of Yango round trips; a crashed request
 *  frees the order within two. */
export const BOOKING_LOCK_EXPIRE_S = 120
/** How long a second caller waits for the lock before being refused (ms). */
export const BOOKING_LOCK_WAIT_MS = 5_000
const BOOKING_LOCK_RETRY_MS = 400

/**
 * Serialise Book / cancel per order. Two operators (or a double-click that
 * beats the dialog's disabled state, or a browser retry of a slow POST) must
 * not both mint request_ids and dispatch two couriers — the idempotency key
 * only protects ONE caller's retries.
 *
 * ⚠ Deliberately NOT `locking.execute(keys, job, { timeout })`: in both of
 * Medusa's providers that `timeout` is ALSO the lock's expiry, so the first
 * cut (`{ timeout: 5 }`) held the lock for five seconds while the job it
 * guarded — create → poll up to 10 s → accept — ran on unlocked for the rest
 * (found reading `redis-lock.js`, 2026-09-04). This acquires with an explicit
 * `expire`, polls for it for a bounded wait, and releases by owner so a
 * timed-out request can never delete a lock someone else now holds.
 *
 * Without a locking module (local dev without Redis) the job runs unlocked
 * with a warning — never silently.
 */
export async function withBookingLock<T>(
  container: MedusaContainer,
  orderId: string,
  job: () => Promise<T>
): Promise<T> {
  let locking: ILockingModule | null = null
  try {
    locking = container.resolve(Modules.LOCKING) as ILockingModule
  } catch {
    /* no locking module registered */
  }
  if (!locking) {
    container
      .resolve(ContainerRegistrationKeys.LOGGER)
      .warn?.("[yango] no locking module — booking runs WITHOUT a per-order lock")
    return job()
  }
  const key = `yango-book:${orderId}`
  const ownerId = randomUUID()
  const deadline = Date.now() + BOOKING_LOCK_WAIT_MS
  for (;;) {
    try {
      await locking.acquire(key, { ownerId, expire: BOOKING_LOCK_EXPIRE_S })
      break
    } catch {
      if (Date.now() >= deadline) {
        throw new BookingRefusedError(
          "Someone else is booking or cancelling a courier for this order right now. Try again in a moment."
        )
      }
      await new Promise((r) => setTimeout(r, BOOKING_LOCK_RETRY_MS))
    }
  }
  try {
    return await job()
  } finally {
    await locking.release(key, { ownerId }).catch(() => undefined)
  }
}

// ── cancellation fee binding (pure) ─────────────────────────────────────────

export type FeeAcknowledgement = { amount: string | null; currency: string }

export type CancelFeeDecision =
  | { kind: "proceed"; state: "free" | "paid"; fee: FeeAcknowledgement | null }
  | { kind: "unavailable" }
  | { kind: "acknowledge"; fee: FeeAcknowledgement; changed: boolean }

/**
 * Whether a cancel may go ahead given Yango's CURRENT cancel-info and what
 * the operator acknowledged. The fee is re-read on every call and can grow
 * between the prompt and the confirm (a courier reaching the pickup point
 * moves it from free → paid, or paid → a higher paid), so a bare `true` is
 * not consent — the acknowledgement carries the amount the operator saw and
 * is only honoured for that amount or less (review 2026-09-04).
 *
 *   free        → proceed, nothing to acknowledge.
 *   unavailable → the courier has the items; support-only.
 *   paid        → proceed only when the acknowledged fee is at least what
 *                 Yango charges now, in the same currency. Otherwise ask
 *                 again with the new fee; `changed` tells the caller the
 *                 operator HAD acknowledged something (so the dialog can say
 *                 the fee moved rather than just showing a fee).
 *
 * An unknown current fee (paid state without a price — never seen live, but
 * the field is optional in the contract) is bindable only by an explicit
 * `amount: null` acknowledgement: the operator accepted an unknown fee.
 */
export function cancelFeeDecision(
  info: Pick<CancelInfoResponse, "cancel_state" | "price" | "currency">,
  ack: FeeAcknowledgement | null | undefined
): CancelFeeDecision {
  if (info.cancel_state === "unavailable") return { kind: "unavailable" }
  if (info.cancel_state === "free") {
    return { kind: "proceed", state: "free", fee: null }
  }
  const fee: FeeAcknowledgement = {
    amount: info.price ?? null,
    currency: info.currency ?? "GHS",
  }
  if (!ack) return { kind: "acknowledge", fee, changed: false }
  const sameCurrency =
    ack.currency.trim().toUpperCase() === fee.currency.trim().toUpperCase()
  let covered: boolean
  if (fee.amount == null) {
    covered = ack.amount == null
  } else if (ack.amount == null) {
    covered = false
  } else {
    const now = Number(fee.amount)
    const seen = Number(ack.amount)
    covered =
      Number.isFinite(now) && Number.isFinite(seen) && now <= seen + 1e-9
  }
  if (sameCurrency && covered) {
    return { kind: "proceed", state: "paid", fee }
  }
  return { kind: "acknowledge", fee, changed: true }
}

/** "GHS 12.00" for people — never the API's "12.0000 GHS". */
export function formatFee(fee: FeeAcknowledgement | null | undefined): string {
  if (!fee || fee.amount == null) return "an unknown amount"
  const n = Number(fee.amount)
  return Number.isFinite(n)
    ? `${fee.currency} ${n.toFixed(2)}`
    : `${fee.amount} ${fee.currency}`
}

/** The claim's own price, wherever this account surfaces it. */
export function claimPrice(claim: {
  pricing?: {
    offer?: { price?: string }
    final_price?: string
    currency?: string
  }
}): { price: string | null; currency: string | null } {
  return {
    price:
      claim.pricing?.offer?.price ?? claim.pricing?.final_price ?? null,
    currency: claim.pricing?.currency ?? null,
  }
}
