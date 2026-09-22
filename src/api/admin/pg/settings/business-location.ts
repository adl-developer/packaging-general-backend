import { z } from "zod"

/**
 * Business Location — Settings → Business Location in the admin portal.
 *
 * The company's physical pickup point: address + map-pin coordinates. Stored
 * in `store.metadata` (the no-migration home shared with the platform fee and
 * site content).
 *
 * ⚠ THIS IS THE INTENDED SOURCE for Yango's warehouse `route_points[0]` when
 * delivery booking goes live: Yango has no geocoder, so the pickup point
 * needs exact coordinates, and the client should own them from Settings
 * rather than asking a developer to edit `YANGO_WAREHOUSE_*` env vars on
 * Render. `readBusinessLocation` below falls back to those env vars so a
 * deployment configured the old way keeps working until the first save.
 * The Yango fulfillment provider itself still boots off env (module options
 * are static); the booking code path runs in API routes, which must read
 * THIS. Ghana bounds on lat/lng (~4.5–11.5°N, −3.5–1.5°E) catch swapped or
 * hemisphere-flipped coordinates at the door — a pin in the sea books a
 * courier to nowhere.
 */

export const BUSINESS_LOCATION_KEY = "business_location"

export const businessLocationSchema = z.object({
  address: z.string().trim().min(1, "Address is required").max(300),
  city: z.string().trim().min(1, "City is required").max(100),
  phone: z.string().trim().max(30).nullable().optional(),
  /**
   * Customer self-pickup (2026-09-22). `phone` above is the Yango COURIER's
   * contact at the warehouse; this is the number a pickup CUSTOMER is told
   * to call (ready-for-pickup SMS/email, checkout pickup card). Empty → the
   * courier phone is used instead (see `utils/pickup.ts` pickupPointFrom).
   */
  pickup_phone: z.string().trim().max(30).nullable().optional(),
  /** Optional directions shown to pickup customers ("Gate 2, ask for …"). */
  pickup_instructions: z.string().trim().max(500).nullable().optional(),
  lat: z
    .number()
    .min(4.5, "Latitude is outside Ghana")
    .max(11.5, "Latitude is outside Ghana"),
  lng: z
    .number()
    .min(-3.5, "Longitude is outside Ghana")
    .max(1.5, "Longitude is outside Ghana"),
})

export type BusinessLocation = z.infer<typeof businessLocationSchema>

/** Stored location, or the YANGO_WAREHOUSE_* env fallback, or null. The
 *  `source` lets the settings UI say where the current value comes from. */
export function readBusinessLocation(
  metadata: Record<string, unknown> | null | undefined
): { location: BusinessLocation | null; source: "settings" | "env" | null } {
  const raw = metadata?.[BUSINESS_LOCATION_KEY]
  if (raw && typeof raw === "object") {
    const parsed = businessLocationSchema.safeParse(raw)
    if (parsed.success) return { location: parsed.data, source: "settings" }
  }
  const envLat = Number(process.env.YANGO_WAREHOUSE_LAT)
  const envLng = Number(process.env.YANGO_WAREHOUSE_LNG)
  if (Number.isFinite(envLat) && Number.isFinite(envLng)) {
    return {
      location: {
        address: process.env.YANGO_WAREHOUSE_ADDRESS || "",
        city: process.env.YANGO_WAREHOUSE_CITY || "Accra",
        phone: process.env.YANGO_WAREHOUSE_PHONE || null,
        lat: envLat,
        lng: envLng,
      },
      source: "env",
    }
  }
  return { location: null, source: null }
}
