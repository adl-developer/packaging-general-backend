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
}

export interface YangoItem {
  pickup_point: number
  dropoff_point: number
  title: string
  quantity: number
  /** Per-unit cost in minor units of `cost_currency` (e.g. GHS pesewas). */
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
  cargo_type?: "van" | "lcv_m" | "lcv_l"
  pro_courier?: boolean
  assign_robot?: boolean
}

export interface CheckPriceRequest {
  items: YangoItem[]
  route_points: RoutePoint[]
  requirements?: ClientRequirements
  client_requirements?: ClientRequirements
  /** Deferred pickup (ISO-8601). Yango supports scheduling Express + Cargo. */
  due?: string
  skip_door_to_door?: boolean
  payment_method?: { type: "agent" | "card"; id?: string }
}

export interface CheckPriceResponse {
  /** Quoted price in major units of `currency`. */
  price: string
  currency: string
  /** Some accounts return a no-VAT field too. */
  price_raw?: string
  currency_rules?: { code: string; sign: string; template: string }
}

export interface ClaimCreateRequest extends CheckPriceRequest {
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
  eta?: number
  performer_info?: {
    courier_name?: string
    car_model?: string
    car_number?: string
    legal_name?: string
  }
  /** ISO-8601 of last status change. */
  updated_ts?: string
  created_ts?: string
  /** Echo of the request. */
  items?: YangoItem[]
  route_points?: RoutePoint[]
}

export interface TrackingLinksResponse {
  /** Public sharable URL — customer tracking page hosted by Yango. */
  sharing_url?: string
  /** Map of route-point-id → tracking URL for that leg. */
  route_points?: Array<{ point_id: number; sharing_url: string }>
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

export interface PerformerPositionResponse {
  position: {
    lat: number
    lon: number
    timestamp: number
    speed?: number
    direction?: number
  }
}
