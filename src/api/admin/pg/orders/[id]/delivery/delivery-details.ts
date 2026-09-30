import { z } from "zod"
import {
  DELIVERY_CLASSES,
  VEHICLE_TYPES,
} from "../../../../../../modules/order-ops/models/order-assignment"
import { addressEditSchema } from "./delivery-address"

/**
 * Pure validation for the Delivery Setup dialog (Figma 4242:7174) — kept free
 * of Medusa imports so it unit-tests without a container.
 *
 * Two strictness levels, matching the dialog's two buttons:
 *   Save           → any subset of fields, all nullable (a draft).
 *   Mark Scheduled → the four fields the design stars as required must be
 *                    present: pickup date, pickup time, delivery class,
 *                    vehicle type.
 *
 * Formats follow the native inputs that produce them: <input type="date"> →
 * "YYYY-MM-DD", <input type="time"> → "HH:MM". They are stored as text —
 * wall-clock Accra values, no timezone arithmetic (see the model header).
 *
 * `loaders` is capped at 2 because Yango's API only accepts 0 | 1 | 2 —
 * validating here means the future claims/create call can't be handed an
 * out-of-range value that Yango would reject at booking time.
 */

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/

/**
 * The "Now" pickup time (2026-09-25, user request). Stored as the word "now"
 * instead of a clock slot; the booking then sends Yango NO `due`, so it
 * searches for a courier straight away (a slot in the future makes Yango wait,
 * which is why earlier bookings sat in "courier search"). Shown everywhere as
 * "now" plus the time the booking actually went through, never as "ASAP"
 * (user: it doesn't look professional).
 */
export const PICKUP_NOW = "now"

/** A Now booking's pickup date is the day it went through, not the day the
 *  setup was saved. Clock slots are returned untouched. */
export function withNowPickup<T extends { pickup_date?: string | null; pickup_time?: string | null }>(
  details: T,
  bookedAt: Date
): T {
  if (details.pickup_time !== PICKUP_NOW) return details
  return { ...details, pickup_date: bookedAt.toISOString().slice(0, 10) }
}

export const deliveryDetailsSchema = z.object({
  delivery_class: z.enum(DELIVERY_CLASSES).nullable().optional(),
  vehicle_type: z.enum(VEHICLE_TYPES).nullable().optional(),
  loaders: z.coerce
    .number()
    .int()
    .min(0, "Loaders must be 0, 1 or 2")
    .max(2, "Loaders must be 0, 1 or 2. Yango does not accept more")
    .nullable()
    .optional(),
  pickup_date: z
    .string()
    .regex(DATE_RE, "Pick-up date must be YYYY-MM-DD")
    .nullable()
    .optional(),
  pickup_time: z
    .string()
    .refine((v) => v === PICKUP_NOW || TIME_RE.test(v), "Pick-up time must be HH:MM (24h) or now")
    .nullable()
    .optional(),
  delivery_time: z
    .string()
    .regex(TIME_RE, "Delivery time must be HH:MM (24h)")
    .nullable()
    .optional(),
  driver_note: z.string().max(500, "Driver note is capped at 500 characters")
    .nullable()
    .optional(),
  /** Rider confirmation codes on or off (default) for this order. Not
   *  nullable: the column is NOT NULL, and absent means "leave it". */
  confirmation_codes: z.boolean().optional(),
})

export type DeliveryDetails = z.infer<typeof deliveryDetailsSchema>

export const deliveryBodySchema = z.object({
  action: z.enum([
    "save",
    "schedule",
    "quote",
    "book",
    "cancel_booking",
    "set_pin",
    "refresh_status",
    "confirmation_code",
    "update_address",
  ]),
  /** Optional for quote/book/cancel_booking/set_pin — they read the STORED
   *  state, optionally overlaid by whatever the dialog sends. */
  delivery: deliveryDetailsSchema.optional().default({}),
  /** cancel_booking only: the fee the operator SAW and accepted. Bound to the
   *  amount — Yango re-prices on every call and the fee can grow between the
   *  prompt and the confirm, so a bare boolean was never consent to the
   *  charge actually taken (review 2026-09-04). `amount: null` = the operator
   *  accepted a fee Yango reported without a figure. Ignored elsewhere. */
  acknowledged_fee: z
    .object({
      amount: z.string().max(32).nullable(),
      currency: z.string().min(1).max(8),
    })
    .optional(),
  /** set_pin only: the customer's delivery coordinates, fixed by ops when
   *  checkout captured none. Ghana bounds — a sea pin books a courier to
   *  nowhere. */
  pin: z
    .object({
      lat: z.number().min(4.5, "Latitude outside Ghana").max(11.5, "Latitude outside Ghana"),
      lng: z.number().min(-3.5, "Longitude outside Ghana").max(1.5, "Longitude outside Ghana"),
    })
    .optional(),
  /** update_address only: the edited destination (see delivery-address.ts). */
  address: addressEditSchema.optional(),
})

export type DeliveryBody = z.infer<typeof deliveryBodySchema>

/**
 * The fields Mark Scheduled requires, checked against the MERGED state (what
 * is already stored + what this request changes) so an operator can Save a
 * partial draft and schedule later without retyping.
 * Returns null when schedulable, else a human-readable reason.
 */
export function missingForSchedule(merged: {
  delivery_class?: string | null
  vehicle_type?: string | null
  pickup_date?: string | null
  pickup_time?: string | null
}): string | null {
  const missing: string[] = []
  if (!merged.pickup_date) missing.push("pick-up date")
  if (!merged.pickup_time) missing.push("pick-up time")
  if (!merged.delivery_class) missing.push("delivery class")
  // Vehicle size is a CARGO-rate parameter in Yango's API (`cargo_type` —
  // ignored for express/courier), so it is only required when the class is
  // cargo. Same for loaders, which stay optional even then.
  if (merged.delivery_class === "cargo" && !merged.vehicle_type)
    missing.push("vehicle type")
  if (!missing.length) return null
  return `Cannot mark scheduled: missing ${missing.join(", ")}.`
}

const CLASS_LABEL: Record<string, string> = {
  express: "Express",
  courier: "Courier",
  cargo: "Cargo",
}

const VEHICLE_LABEL: Record<string, string> = {
  van_xs: "Extra Small (XS)",
  van: "Small (S)",
  lcv_m: "Medium (M)",
  lcv_l: "LCV Large Body",
  lcv_xl: "LCV Extra Large Body",
}

/** Human summary for the Activity History row, e.g.
 *  "Courier · Van – Small Body · pickup 2026-08-20 14:30". Written in the
 *  operator's vocabulary, not API codes — the timeline is read by people
 *  (Medusa-native-style feed, user request 2026-08-18), and an unknown code
 *  falls back to itself rather than vanishing. */
export function describeDelivery(merged: {
  delivery_class?: string | null
  vehicle_type?: string | null
  loaders?: number | null
  pickup_date?: string | null
  pickup_time?: string | null
  confirmation_codes?: boolean | null
}, opts: { bookedAt?: Date | null } = {}): string {
  const parts: string[] = []
  if (merged.delivery_class)
    parts.push(CLASS_LABEL[merged.delivery_class] ?? merged.delivery_class)
  if (merged.vehicle_type)
    parts.push(VEHICLE_LABEL[merged.vehicle_type] ?? merged.vehicle_type)
  if (merged.loaders != null && merged.loaders > 0)
    parts.push(`${merged.loaders} loader${merged.loaders === 1 ? "" : "s"}`)
  if (merged.pickup_date) {
    // "now" gains the time the booking went through (Accra = UTC): "now (11:32)".
    const time =
      merged.pickup_time === PICKUP_NOW && opts.bookedAt
        ? `now (${opts.bookedAt.toISOString().slice(11, 16)})`
        : merged.pickup_time
    parts.push(`pickup ${merged.pickup_date}${time ? ` ${time}` : ""}`)
  }
  // Only the exception is worth a word on the timeline: codes are OFF by
  // default (2026-09-30), so a booking that asks for them says so.
  if (merged.confirmation_codes === true) parts.push("confirmation codes on")
  return parts.join(" · ") || "details saved"
}
