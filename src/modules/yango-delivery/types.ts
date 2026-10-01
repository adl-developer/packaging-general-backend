/**
 * Type definitions for Yango Delivery's B2B Cargo API v2.
 *
 * Reference docs (auth-gated for full schemas):
 *   http://delivery.yango.com/docs/
 *   https://yandex.com/support/delivery-profile/en/api/express/overview
 *
 * Yango and Yandex Delivery share the same B2B Cargo API surface
 * (`/b2b/cargo/integration/v2/...`). Field names below follow the published
 * Yandex Delivery reference and the Yango docs index. The exact `due` field
 * name used to defer a pickup will be verified against the auth-gated reference
 * on first live call — adjust here if it differs.
 */

export type LatLng = [number, number]

export interface RoutePointAddress {
  fullname: string
  coordinates: LatLng
  country?: string
  city?: string
  street?: string
  building?: string
  porch?: string
  floor?: number
  flat?: number
  door_code?: string
  comment?: string
}

export interface RoutePointContact {
  name: string
  phone: string
  email?: string
}

export interface RoutePoint {
  point_id: number
  visit_order: number
  type: "source" | "destination" | "return"
  address: RoutePointAddress
  contact: RoutePointContact
  /** Same-day delivery time window (UTC ISO-8601). */
  time_intervals?: Array<{
    type: "perform_after" | "perform_before"
    values: { from: string; to: string }
  }>
  external_order_id?: string
  /** Skip the rider's SMS confirmation code at this stop (Yango default
   *  false = code required). */
  skip_confirmation?: boolean
}

export interface YangoItem {
  pickup_point: number
  /** Accepted live (every booking since 2026-09-03), but not the spelling
   *  the claims/create reference documents; sent alongside it. */
  dropoff_point: number
  /** Yango's documented (misspelt) REQUIRED field. claims/info echoes both. */
  droppof_point: number
  title: string
  quantity: number
  /** Per-unit declared value as a decimal string in MAJOR units of
   *  `cost_currency` ("12.50" = GHS 12.50). Every price on this API is major
   *  units (validated live 2026-09-03) — never pesewas. */
  cost_value: string
  cost_currency: string
  /** Weight in kg. */
  weight: number
  size?: { length: number; width: number; height: number }
  fiscalization?: {
    vat_code: number
    item_type: "good" | "service" | "marked_good"
  }
}

export interface ClientRequirements {
  /** "express" | "courier" | "cargo" (and same-day variants per region). */
  taxi_class: string
  cargo_loaders?: number
  /** Body size for the cargo rate — van(S)/lcv_m(M)/lcv_l(L)/lcv_xl(XL).
   *  ⚠ Accra offers only van + lcv_m as of 2026-08-19 (live tariffs). */
  cargo_type?: "van" | "lcv_m" | "lcv_l" | "lcv_xl"
  pro_courier?: boolean
  assign_robot?: boolean
}

/**
 * ⚠ VALIDATED LIVE 2026-08-19 — check-price does NOT take the claims/create
 * shape. Sending nested `route_points[].address`/`contact` returns an opaque
 * 400 "Unknown error". The accepted shape (bisected against the real API):
 * flat points `{id, coordinates, fullname}`, slim items, `requirements`.
 * Coordinates are [lon, lat] — [lat, lon] resolves to the ocean and returns
 * `no_zone_id`.
 */
export interface CheckPricePoint {
  id: number
  /** [longitude, latitude] — lon FIRST. */
  coordinates: LatLng
  fullname: string
}

export interface CheckPriceItem {
  quantity: number
  /** kg */
  weight?: number
  /** metres */
  size?: { length: number; width: number; height: number }
}

export interface CheckPriceRequest {
  items?: CheckPriceItem[]
  route_points: CheckPricePoint[]
  requirements?: ClientRequirements
  /** Deferred pickup (ISO-8601). Accepted by the live API (validated). */
  due?: string
  skip_door_to_door?: boolean
  payment_method?: { type: "agent" | "card"; id?: string }
}

/**
 * ⚠ VALIDATED LIVE 2026-09-03 (account funded): the price is a decimal
 * string in MAJOR units ("43.200000" = GHS 43.20 — an 18 km courier run;
 * pesewas would read 4320), and the currency arrives as
 * `currency_rules.code`, NOT a top-level `currency` field. Read it via
 * `quoteCurrency()` below, never `res.currency`.
 */
export interface CheckPriceResponse {
  /** Quoted price, decimal string, MAJOR units. */
  price: string
  /** Not sent by the live API — kept optional for forward-compat only. */
  currency?: string
  price_raw?: string
  currency_rules?: { code: string; sign?: string; template?: string; text?: string }
  distance_meters?: number
  /** Minutes. */
  eta?: number
  zone_id?: string
}

/** The quote's currency code, wherever the account surfaces it. */
export function quoteCurrency(res: CheckPriceResponse): string {
  return res.currency_rules?.code ?? res.currency ?? "GHS"
}

/** claims/create keeps the FULL nested shape (route points with address +
 *  contact, items with pickup/dropoff points) — unlike check-price above.
 *  Still doc-derived: unvalidated until the first real booking (needs the
 *  account's offer engine active, see yango-validate.mjs). */
export interface ClaimCreateRequest {
  items: YangoItem[]
  route_points: RoutePoint[]
  client_requirements?: ClientRequirements
  requirements?: ClientRequirements
  due?: string
  skip_door_to_door?: boolean
  payment_method?: { type: "agent" | "card"; id?: string }
  /** Free-form merchant comment shown to the courier. */
  comment?: string
  shipping_document?: string
  /** Optional callback URL for status changes (newer API versions). Documented in some Yango regions; we ALSO poll. */
  callback_properties?: { callback_url: string }
  emergency_contact?: { name: string; phone: string }
  c2c_data?: Record<string, unknown>
  optional_return?: boolean
  /** External order reference (we store the Medusa order id). */
  referral_source?: string
}

export type ClaimStatus =
  | "new"
  | "estimating"
  | "estimating_failed"
  | "ready_for_approval"
  | "accepted"
  | "performer_lookup"
  | "performer_draft"
  | "performer_found"
  | "performer_not_found"
  | "pickup_arrived"
  | "ready_for_pickup_confirmation"
  | "pickuped"
  | "delivery_arrived"
  | "ready_for_delivery_confirmation"
  | "pay_waiting"
  | "delivered"
  | "delivered_finish"
  | "returning"
  | "return_arrived"
  | "ready_for_return_confirmation"
  | "returned"
  | "returned_finish"
  | "failed"
  | "cancelled"
  | "cancelled_by_taxi"
  | "cancelled_with_payment"
  | "cancelled_with_items_on_hands"

/** Statuses past which the claim is settled and we can stop polling. */
export const TERMINAL_STATUSES: ReadonlySet<ClaimStatus> = new Set<ClaimStatus>([
  "delivered_finish",
  "returned_finish",
  "failed",
  "cancelled",
  "cancelled_by_taxi",
  "cancelled_with_payment",
  "cancelled_with_items_on_hands",
  "performer_not_found",
  "estimating_failed",
])

export interface Claim {
  id: string
  status: ClaimStatus
  version: number
  user_request_revision?: string
  /** Yango's deep link to the courier-facing tracking page. */
  pricing?: {
    offer?: { price?: string; price_raw?: string }
    currency: string
    final_price?: string
  }
  /** Estimated minutes to complete the claim (documented: int64 minutes). */
  eta?: number
  /** Present from `performer_found` onward. */
  performer_info?: {
    courier_name?: string
    car_model?: string
    car_number?: string
    legal_name?: string
    /** e.g. "motorcycle", "car", "pedestrian" — Yango's vocabulary. */
    transport_type?: string
  }
  /** ISO-8601 of last status change. */
  updated_ts?: string
  created_ts?: string
  /** Echo of the request, plus the courier's progress per stop. */
  items?: YangoItem[]
  route_points?: ClaimRoutePoint[]
}

/** A route point as claims/info returns it: the request echo plus visit
 *  progress. `id` is what the response carries; `point_id` is our request
 *  field — either may be present depending on the account's API revision. */
export type ClaimRoutePoint = Partial<RoutePoint> & {
  id?: number
  type?: "source" | "destination" | "return"
  visit_status?: "pending" | "arrived" | "visited" | "skipped"
  visited_at?: { expected?: string; actual?: string }
}

export interface TrackingLinksResponse {
  /** Public sharable URL — customer tracking page hosted by Yango. */
  sharing_url?: string
  /** Map of route-point-id → tracking URL for that leg. */
  route_points?: Array<{ point_id: number; sharing_url: string }>
}

/** `POST /v2/driver-voiceforwarding` — a TEMPORARY forwarded number for the
 *  assigned courier (never their own). 404 = no claim/courier, 409 = claim
 *  already finished. */
export interface CourierPhoneResponse {
  phone: string
  /** Extension to dial after the number connects. */
  ext: string
  /** How long this number keeps working. */
  ttl_seconds: number
}

/** `POST /v2/claims/confirmation_code` — the handover code for the stop the
 *  courier is at NOW (pickup before the parcel is collected, delivery after).
 *  ⚠ LIVE-VALIDATED 2026-09-29: unlike the other claim-scoped endpoints,
 *  `claim_id` goes in the BODY (query-only → 400 "missing required field
 *  'claim_id'"). 404 = no code for the current stop (or the account may not
 *  issue codes over the API). */
export interface ConfirmationCodeResponse {
  code: string
  /** Wrong entries the courier has left before Yango locks the code. */
  attempts?: number
}

export interface CancelInfoResponse {
  cancel_state: "free" | "paid" | "unavailable"
  /** Paid-cancel fee in major units. */
  price?: string
  currency?: string
  message?: string
}

export interface CancelRequest {
  id: string
  version: number
  cancel_state: "free" | "paid"
}

/**
 * `POST /v2/tariffs` — what delivery classes and cargo body sizes exist at a
 * geographic point. Shape follows the published reference loosely; treated as
 * advisory data and always logged raw by the validation script, because
 * discovering the true Accra shape is the point of calling it.
 */
export interface TariffsResponse {
  available_tariffs?: Array<{
    /** e.g. "express" | "courier" | "cargo" */
    name?: string
    title?: string
    minimal_price?: number | string
    supported_requirements?: Array<Record<string, unknown>>
    [k: string]: unknown
  }>
  [k: string]: unknown
}

export interface PerformerPositionResponse {
  position: {
    lat: number
    lon: number
    timestamp: number
    speed?: number
    direction?: number
  }
}
