/**
 * Weight → Yango class, and the pickup slot a checkout quote is priced for.
 *
 * Pure: shared by the checkout quote planner (provider) and, later, the
 * admin's Delivery Setup dialog. The ladder's caps come from Settings →
 * Platform → Delivery quotes (`delivery-quote.ts`); the class vocabulary is
 * Yango's Accra tariff (validated 2026-08-19): `courier` for parcels, `cargo`
 * with `cargo_type` `van` (Small, 300 kg) or `lcv_m` (Medium, 700 kg). XS is
 * not on the ladder — Yango has no API value for it.
 *
 * Weight alone undersold bulky orders: boxes weigh grams, so 200 Mega Boxes
 * (2.4 kg) were priced as one motorbike (PG-ORD-K5XN3V, 2026-10-07). The
 * courier step therefore also checks the FLAT-PACKED load (boxes are
 * delivered folded flat, user 2026-10-07) against Yango's courier box.
 */

export type DeliveryLadder = {
  courier_max_kg: number
  cargo_s_max_kg: number
  cargo_m_max_kg: number
}

export type DeliveryClass =
  | { taxi_class: "courier" }
  | { taxi_class: "cargo"; cargo_type: "van" | "lcv_m" }

/**
 * What a motorbike courier carries. `volume_litres` and `max_side_mm` are
 * Yango's courier box (0.8 × 0.5 × 0.5 m, claims/create reference). Yango's
 * pricing ignores item sizes (probed 2026-10-07: a 2 m item still priced as
 * courier), so these are enforced here. `oversize_units` is the user's
 * allowance (2026-10-07): up to five boxes longer than 80 cm flat, counted
 * across every product in the order, may still go by motorbike.
 */
export const COURIER_LIMITS = {
  volume_litres: 200,
  max_side_mm: 800,
  oversize_units: 5,
} as const

/** A folded corrugated box is two board layers; C-flute is ~4 mm each. */
export const FLAT_THICKNESS_MM = 8

export type FlatPack = {
  long_mm: number
  short_mm: number
  thickness_mm: number
  litres: number
}

/**
 * One box folded flat, from its assembled size in mm. A glued slotted box
 * folds to (L + W) × (W + H) — a 600 mm cube is a 1.2 m square sheet. null
 * without all three dimensions (the line then adds no volume).
 */
export function flatPack(
  dims: { length?: number | null; width?: number | null; height?: number | null } | null | undefined
): FlatPack | null {
  const l = Number(dims?.length)
  const w = Number(dims?.width)
  const h = Number(dims?.height)
  if (![l, w, h].every((n) => Number.isFinite(n) && n > 0)) return null
  const a = l + w
  const b = w + h
  return {
    long_mm: Math.max(a, b),
    short_mm: Math.min(a, b),
    thickness_mm: FLAT_THICKNESS_MM,
    litres: (a * b * FLAT_THICKNESS_MM) / 1_000_000,
  }
}

/** The order's flat-packed load, as the courier check reads it. */
export type CourierLoad = {
  litres: number
  /** Units whose flat long side exceeds `COURIER_LIMITS.max_side_mm`. */
  oversize_units: number
}

export function fitsCourier(load: CourierLoad): boolean {
  return (
    load.litres <= COURIER_LIMITS.volume_litres &&
    load.oversize_units <= COURIER_LIMITS.oversize_units
  )
}

/** Caps are INCLUSIVE; above the last cap there is no class (→ fallback).
 *  A load that does not fit the courier box starts at the Small van. */
export function pickDeliveryClass(
  totalGrams: number,
  ladder: DeliveryLadder,
  load?: CourierLoad
): DeliveryClass | null {
  if (!Number.isFinite(totalGrams) || totalGrams < 0) return null
  const kg = totalGrams / 1000
  if (kg <= ladder.courier_max_kg && (!load || fitsCourier(load))) return { taxi_class: "courier" }
  if (kg <= ladder.cargo_s_max_kg) return { taxi_class: "cargo", cargo_type: "van" }
  if (kg <= ladder.cargo_m_max_kg) return { taxi_class: "cargo", cargo_type: "lcv_m" }
  return null
}

/**
 * The pickup the checkout price is quoted for: 09:00 Accra the next day,
 * Sunday rolling to Monday — the storefront promises "pickup the next
 * business morning". Ghana is UTC+0, so this is string assembly on the UTC
 * date, never timezone maths (same rule as `compose-due.ts`).
 */
export function nextPickupMorning(now: Date): string {
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1))
  if (d.getUTCDay() === 0) d.setUTCDate(d.getUTCDate() + 1)
  return `${d.toISOString().slice(0, 10)}T09:00:00Z`
}

export function deliveryClassLabel(cls: DeliveryClass | null): string {
  if (!cls) return "Not quotable"
  if (cls.taxi_class === "courier") return "Courier"
  return cls.cargo_type === "van" ? "Cargo, Small van" : "Cargo, Medium van"
}
