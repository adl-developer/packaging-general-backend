/**
 * Weight → Yango class, and the pickup slot a checkout quote is priced for.
 *
 * Pure: shared by the checkout quote planner (provider) and, later, the
 * admin's Delivery Setup dialog. The ladder's caps come from Settings →
 * Platform → Delivery quotes (`delivery-quote.ts`); the class vocabulary is
 * Yango's Accra tariff (validated 2026-08-19): `courier` for parcels, `cargo`
 * with `cargo_type` `van` (Small, 300 kg) or `lcv_m` (Medium, 700 kg). XS is
 * not on the ladder — Yango has no API value for it, and the caps are by
 * weight, not volume.
 */

export type DeliveryLadder = {
  courier_max_kg: number
  cargo_s_max_kg: number
  cargo_m_max_kg: number
}

export type DeliveryClass =
  | { taxi_class: "courier" }
  | { taxi_class: "cargo"; cargo_type: "van" | "lcv_m" }

/** Caps are INCLUSIVE; above the last cap there is no class (→ fallback). */
export function pickDeliveryClass(
  totalGrams: number,
  ladder: DeliveryLadder
): DeliveryClass | null {
  if (!Number.isFinite(totalGrams) || totalGrams < 0) return null
  const kg = totalGrams / 1000
  if (kg <= ladder.courier_max_kg) return { taxi_class: "courier" }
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
