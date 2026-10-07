/**
 * Our stored delivery vocabulary → Yango's `requirements` object. Shared by
 * the admin booking route (operator-chosen class + vehicle) and the checkout
 * quote planner (class picked by weight), so both send the same shape.
 */

export type BookingDetails = {
  delivery_class: string
  vehicle_type?: "van_xs" | "van" | "lcv_m" | "lcv_l" | "lcv_xl" | null
  loaders?: number | null
  pickup_date: string
  pickup_time: string
  driver_note?: string | null
  /** Rider confirmation codes; off unless explicitly true (2026-09-30). */
  confirmation_codes?: boolean | null
}

/** Our stored vocabulary → the API's `CargoType` enum. `van_xs` is Accra's
 *  XS tariff, which the API has no enum value for (every XS spelling → 400
 *  parse error, and `van` → 409 no offer). It sends NO cargo_type: Yango
 *  then prices and books its XS body (live claim 2026-10-07 matched
 *  `lcv_xs_global`, the same vehicle the portal books). The other sizes
 *  keep their values even though Yango refuses them today — omitting them
 *  would silently book XS for a load the operator sized bigger. */
export const API_CARGO_TYPE: Record<
  NonNullable<BookingDetails["vehicle_type"]>,
  "van" | "lcv_m" | "lcv_l" | "lcv_xl" | null
> = {
  van_xs: null,
  van: "van",
  lcv_m: "lcv_m",
  lcv_l: "lcv_l",
  lcv_xl: "lcv_xl",
}

export type YangoRequirements = {
  taxi_class: string
  cargo_type?: "van" | "lcv_m" | "lcv_l" | "lcv_xl"
  cargo_loaders?: number
}

/** cargo_type/cargo_loaders ride ONLY on the cargo class — Yango's pricing
 *  parser rejects/ignores them elsewhere (validated live: they are
 *  cargo-rate parameters). */
export function buildRequirements(
  details: Pick<BookingDetails, "delivery_class" | "vehicle_type" | "loaders">
): YangoRequirements {
  return {
    taxi_class: details.delivery_class,
    ...(details.delivery_class === "cargo" &&
    details.vehicle_type &&
    API_CARGO_TYPE[details.vehicle_type]
      ? { cargo_type: API_CARGO_TYPE[details.vehicle_type]! }
      : {}),
    ...(details.delivery_class === "cargo" &&
    details.loaders != null &&
    details.loaders > 0
      ? { cargo_loaders: details.loaders }
      : {}),
  }
}
