import type { Claim, ClaimRoutePoint, ClaimStatus } from "./types"
import { vehicleLine } from "./courier-details"

/**
 * What the portal shows about a booked courier, distilled from claims/info.
 *
 * Yango's claim carries `performer_info` from `performer_found` onward, an
 * `eta` in minutes, and per-stop visit progress on `route_points`. This
 * snapshot is stored on `order_assignment.yango_progress` by the poller
 * (every 5 min) and by the dialog's Refresh status button, and the dialog
 * renders it through `describeProgress`. Pure, so both the poller and the
 * route share one reading of the contract and the tests need no container.
 *
 * ⚠ `performer_info` was never captured live (our only real booking was
 * cancelled during `performer_lookup`); the field names follow the published
 * reference. Anything missing renders as absent, never as "undefined".
 */

export type StopProgress = {
  status: "pending" | "arrived" | "visited" | "skipped" | null
  expected: string | null
  actual: string | null
}

export type ClaimProgress = {
  courier_name: string | null
  legal_name: string | null
  transport_type: string | null
  car_model: string | null
  car_number: string | null
  eta_minutes: number | null
  pickup: StopProgress
  dropoff: StopProgress
  /** When this snapshot was taken (ours, not Yango's). */
  updated_at: string
  /** Yango's TEMPORARY forwarded courier number (driver-voiceforwarding),
   *  fetched once the courier has picked up — never by `summarizeClaim`.
   *  See `courier-details.ts`. */
  courier_phone?: string | null
  courier_phone_ext?: string | null
  courier_phone_expires_at?: string | null
}

const EMPTY_STOP: StopProgress = { status: null, expected: null, actual: null }

function str(v: unknown): string | null {
  return typeof v === "string" && v.trim() ? v.trim() : null
}

function stop(point: ClaimRoutePoint | undefined): StopProgress {
  if (!point) return { ...EMPTY_STOP }
  return {
    status: point.visit_status ?? null,
    expected: str(point.visited_at?.expected),
    actual: str(point.visited_at?.actual),
  }
}

export function summarizeClaim(claim: Claim, now: Date = new Date()): ClaimProgress {
  const points = claim.route_points ?? []
  const pickup = points.find((p) => p.type === "source") ?? points[0]
  const dropoff = points.find((p) => p.type === "destination") ?? points[1]
  const eta = Number(claim.eta)
  return {
    courier_name: str(claim.performer_info?.courier_name),
    legal_name: str(claim.performer_info?.legal_name),
    transport_type: str(claim.performer_info?.transport_type),
    car_model: str(claim.performer_info?.car_model),
    car_number: str(claim.performer_info?.car_number),
    eta_minutes: Number.isFinite(eta) && eta >= 0 ? Math.round(eta) : null,
    pickup: stop(pickup),
    dropoff: stop(dropoff),
    updated_at: now.toISOString(),
  }
}

/** Where the courier is, in the operator's words, by claim status. */
const STAGE_TEXT: Partial<Record<ClaimStatus, string>> = {
  accepted: "Booked: Yango will assign a courier close to the pickup time",
  performer_lookup: "Searching for a courier",
  performer_draft: "Searching for a courier",
  performer_found: "heading to your pickup",
  pickup_arrived: "at your pickup point",
  ready_for_pickup_confirmation: "at your pickup point, confirming the handover",
  pickuped: "items collected, on the way to the customer",
  delivery_arrived: "arrived at the customer",
  ready_for_delivery_confirmation: "arrived at the customer, confirming the handover",
  pay_waiting: "arrived at the customer, awaiting payment",
  delivered: "delivered",
  delivered_finish: "delivered",
  returning: "returning the items to you",
  return_arrived: "back at your pickup point with the items",
  returned: "items returned",
  returned_finish: "items returned",
}

/** Statuses where no courier line makes sense even if one was once set. */
const NO_COURIER_YET = new Set<string>(["accepted", "performer_lookup", "performer_draft", "new", "estimating", "ready_for_approval"])

/** ETA only matters while the courier is still moving towards a stop. */
const ETA_STATUSES = new Set<string>(["performer_found", "pickuped", "returning"])

/**
 * One line for the booked banner, e.g.
 * "Kwame A. · motorcycle GR 1234-24 · heading to your pickup, ETA 25 min".
 * Courier and vehicle parts drop out cleanly when unknown.
 */
export function describeProgress(status: string, progress: ClaimProgress | null): string {
  const stage = STAGE_TEXT[status as ClaimStatus] ?? status.replace(/_/g, " ")
  if (NO_COURIER_YET.has(status) || !progress?.courier_name) return stage

  // Same wording as the customer SMS/email: model + plate ("Royal Star Bike,
  // M26GC1487"), Cyrillic lookalikes made Latin; the transport type only when
  // Yango sent neither. (Yango's "car" type came with a bike, 2026-09-25.)
  const vehicle = vehicleLine(progress)
  const eta =
    ETA_STATUSES.has(status) && progress.eta_minutes != null ? `, ETA ${progress.eta_minutes} min` : ""
  return [progress.courier_name, vehicle || null, `${stage}${eta}`].filter(Boolean).join(" · ")
}
