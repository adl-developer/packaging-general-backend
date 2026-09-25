/**
 * Compose Yango's `due` instant (UTC ISO-8601) from the wall-clock pickup
 * fields the Delivery Setup dialog stores ("YYYY-MM-DD" + "HH:MM", Accra
 * time — see the order-assignment model header for why they are TEXT).
 *
 * Ghana is UTC+0 year-round with NO daylight saving — has been since 1942 —
 * so Accra wall-clock IS UTC and the composition is string assembly, not
 * timezone arithmetic. This constant-offset fact is the entire reason no tz
 * library appears here; if the business ever operates outside Ghana this
 * function is the thing to revisit.
 *
 * Returns null (never throws) when either field is missing or malformed —
 * callers treat that as "not schedulable yet", the same judgement
 * `missingForSchedule` makes.
 */

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/
const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/

export function composeDue(
  pickupDate: string | null | undefined,
  pickupTime: string | null | undefined
): string | null {
  if (!pickupDate || !pickupTime) return null
  // Pickup "now": no due at all, so Yango searches for a courier straight
  // away (delivery-details.ts PICKUP_NOW). Also caught by TIME_RE below; this
  // line says it on purpose.
  if (pickupTime === "now") return null
  const d = pickupDate.match(DATE_RE)
  const t = pickupTime.match(TIME_RE)
  if (!d || !t) return null
  // Validate the calendar date the cheap way: round-trip through Date and
  // require the fields to survive (rejects 2026-02-30, month 13, etc.).
  const iso = `${pickupDate}T${pickupTime}:00Z`
  const parsed = new Date(iso)
  if (Number.isNaN(parsed.getTime())) return null
  if (parsed.toISOString() !== `${pickupDate}T${pickupTime}:00.000Z`) return null
  return iso
}
