import { model } from "@medusajs/framework/utils"

/**
 * The fulfilment flow from the CMS Admin designs (Figma page 2246:1359,
 * extended by the delivery-scheduling frames 4242:3040 / 4242:7174).
 * Advisory — it does not drive Medusa's native order/fulfillment state
 * machine directly; `medusa-sync.ts` maps each stage onto native workflows,
 * and native cancellation is mirrored into `cancelled` by the
 * order-ops-canceled subscriber.
 *
 * `scheduled` and `in_transit` (2026-08-18) sit between ready_for_delivery
 * and delivered: an order becomes `scheduled` when the operator completes the
 * Delivery Setup dialog, and `in_transit` when the courier actually leaves —
 * which is where the customer-facing "shipped" notification now fires (it
 * used to fire on ready_for_delivery, when nothing had moved yet).
 *
 * `ready_for_pickup` (2026-09-22, customer self-pickup) replaces the whole
 * ready_for_delivery → scheduled → in_transit leg for orders whose shipping
 * method is the pickup option: new → in_progress → ready_for_pickup →
 * delivered (shown as "Collected"). Moving there sends the customer the
 * ready-for-pickup SMS + email. The stage route refuses delivery stages on
 * pickup orders and vice versa (`stage/pickup-guard.ts`).
 */
export const ORDER_STAGES = [
  "new",
  "in_progress",
  "ready_for_delivery",
  "ready_for_pickup",
  "scheduled",
  "in_transit",
  "delivered",
  "cancelled",
] as const

export type OrderStage = (typeof ORDER_STAGES)[number]

/** Delivery service level — mirrors Yango's `taxi_class` values so the
 *  eventual claims/create payload is a straight copy, no mapping layer. */
export const DELIVERY_CLASSES = ["express", "courier", "cargo"] as const
export type DeliveryClass = (typeof DELIVERY_CLASSES)[number]

/** Vehicle body size. All but one mirror Yango's `cargo_type` values (van /
 *  lcv_m / lcv_l / lcv_xl per the claims/create reference). `van_xs` is OURS:
 *  Accra's tariff displays an XS class (170×110) but the pricing API parses
 *  only the classic enum (probed live 2026-08-19: `lcv_xs`/`lcv_xs_global`
 *  → 400 parse error, `van` → parsed), so XS books as `van` — the mapping
 *  lives in `buildRequirements`, and this distinct stored value keeps the
 *  operator's actual choice faithful in the UI and timeline. Only meaningful
 *  when delivery_class is "cargo", but stored unconditionally: the choice
 *  survives a class change instead of being silently wiped. */
export const VEHICLE_TYPES = [
  "van_xs",
  "van",
  "lcv_m",
  "lcv_l",
  "lcv_xl",
] as const
export type VehicleType = (typeof VEHICLE_TYPES)[number]

/**
 * One row per order: who touched it, which fulfilment stage it is in, and —
 * once the operator has opened Delivery Setup — the scheduling details that
 * will eventually feed Yango's claims/create.
 *
 * pickup_date / pickup_time / delivery_time are TEXT ("2026-08-20", "14:30"),
 * not timestamps: they are wall-clock times in Accra as the operator typed
 * them. Composing them into a UTC `due` instant is deliberately deferred to
 * the Yango booking step, so no timezone arithmetic is baked into storage.
 */
const OrderAssignment = model
  .define("order_assignment", {
    id: model.id({ prefix: "ordasg" }).primaryKey(),
    order_id: model.text(),
    assigned_to_id: model.text().nullable(),
    assigned_to_name: model.text().nullable(),
    claimed_at: model.dateTime().nullable(),
    stage: model.enum([...ORDER_STAGES]).default("new"),
    delivery_class: model.enum([...DELIVERY_CLASSES]).nullable(),
    vehicle_type: model.enum([...VEHICLE_TYPES]).nullable(),
    /** Yango caps loaders at 2 (values 0 | 1 | 2) — enforced in validation. */
    loaders: model.number().nullable(),
    pickup_date: model.text().nullable(),
    pickup_time: model.text().nullable(),
    /** Optional same-day delivery window, free-text time ("16:00"). */
    delivery_time: model.text().nullable(),
    driver_note: model.text().nullable(),
    /** Rider confirmation codes for this order's booking (2026-09-30, per
     *  order). Default false (user decision) = booked with
     *  `skip_confirmation: true`, the way Yango's own portal books; true =
     *  Yango asks the rider for a code at pickup and delivery. Migration
     *  20260930120000 (live bookings made before it are true). */
    confirmation_codes: model.boolean().default(false),
    /** Set when the operator clicks Mark Scheduled; null for saved drafts. */
    scheduled_at: model.dateTime().nullable(),
    /**
     * Yango booking state (2026-08-19). Lives HERE, not on fulfillment.data,
     * because query.graph cannot filter Medusa's JSONB `data` — the status
     * poller needs an indexed "which orders have live claims" read, and this
     * module owns that query. The fulfillment provider's own data-blob path
     * was never used in production.
     */
    yango_claim_id: model.text().nullable(),
    /** Idempotency key sent as claims/create?request_id= — persisted BEFORE
     *  the call so a retry after a network failure reuses it and can never
     *  dispatch a second courier. */
    yango_request_id: model.text().nullable(),
    yango_status: model.text().nullable(),
    yango_tracking_url: model.text().nullable(),
    /** Courier / vehicle / ETA / stop-visit snapshot from claims/info
     *  (modules/yango-delivery/claim-progress.ts). Migration 20260914120000. */
    yango_progress: model.json().nullable(),
    /** The claim's own offer price at accept time (quickstart: the claim is
     *  the authoritative quote), major units as returned. */
    yango_price: model.text().nullable(),
    yango_currency: model.text().nullable(),
    booked_at: model.dateTime().nullable(),
  })
  .indexes([{ on: ["order_id"], unique: true }, { on: ["yango_claim_id"] }])

export default OrderAssignment
