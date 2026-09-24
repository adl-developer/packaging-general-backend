/**
 * Delivery-area configuration — Settings → Platform → "Deliver within
 * Greater Accra only" (client, 2026-09-24). The rule itself lives in
 * `utils/delivery-area.ts`; this is only the switch.
 *
 * Stored under `store.metadata.delivery_area` beside the platform fee and the
 * delivery-quote config — no migration, same admin-only Platform route.
 *
 * ⚠ Default is ON, and anything malformed reads as ON. The restriction is a
 * business decision already in force; a store that never saved the setting,
 * or a bad write, must not quietly reopen nationwide delivery.
 */

export const DELIVERY_AREA_KEY = "delivery_area"

export type DeliveryAreaConfig = {
  /** Home delivery only to pins inside Greater Accra. Pickup is unaffected. */
  accra_only: boolean
}

export const DEFAULT_DELIVERY_AREA: DeliveryAreaConfig = { accra_only: true }

export type DeliveryAreaError = { field: keyof DeliveryAreaConfig | "config"; message: string }

export function readDeliveryArea(
  metadata: Record<string, unknown> | null | undefined
): DeliveryAreaConfig {
  const raw = metadata?.[DELIVERY_AREA_KEY]
  if (!raw || typeof raw !== "object") return { ...DEFAULT_DELIVERY_AREA }
  const r = raw as Record<string, unknown>
  return {
    accra_only:
      typeof r.accra_only === "boolean" ? r.accra_only : DEFAULT_DELIVERY_AREA.accra_only,
  }
}

/** Field errors for a submitted config; empty when it can be saved. */
export function validateDeliveryArea(input: unknown): DeliveryAreaError[] {
  if (!input || typeof input !== "object") {
    return [{ field: "config", message: "Delivery area settings are missing." }]
  }
  if (typeof (input as Record<string, unknown>).accra_only !== "boolean") {
    return [
      { field: "accra_only", message: "Deliver within Greater Accra only must be on or off." },
    ]
  }
  return []
}
