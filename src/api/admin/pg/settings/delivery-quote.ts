/**
 * Delivery-quote configuration — Settings → Platform → "Delivery quotes".
 *
 * What the CHECKOUT pays for delivery: Yango's live check-price for the
 * order's weight class, plus `markup_percent`, or `fallback_fee` whenever
 * Yango cannot price the order (quotes off, no map pin, unweighed line, over
 * the ladder, out of zone, outage). The weight ladder picks the Yango class:
 * up to `courier_max_kg` → courier; up to `cargo_s_max_kg` → cargo, Small van
 * (`van`); up to `cargo_m_max_kg` → cargo, Medium (`lcv_m`); above → fallback.
 *
 * Stored under `store.metadata.delivery_quote` like the platform fee — no
 * migration, same admin-only route. ⚠ THE PROVIDER DOES NOT READ THIS
 * DIRECTLY: a fulfillment provider cannot query the store, so
 * `utils/yango-option-sync.ts` copies it (plus the Business Location
 * warehouse) onto the Yango shipping option's `data`, which Medusa hands the
 * provider on every quote. Every save here re-syncs. This module stays pure
 * (no Medusa imports) so both the route and the provider's planner can
 * share it and the unit tests need no container.
 *
 * Fail-safe direction: a malformed stored value falls back PER FIELD to the
 * defaults below, and the defaults are the user-approved launch values
 * (2026-09-07), so a bad write can never switch quotes off or zero the fee.
 */

export const DELIVERY_QUOTE_KEY = "delivery_quote"

export type DeliveryQuoteConfig = {
  /** Live Yango quotes on/off. Off = every order pays `fallback_fee`. */
  enabled: boolean
  /** Percentage added to Yango's quote before VAT. 0..200. */
  markup_percent: number
  /** GHS, major units — charged whenever Yango cannot price the order. */
  fallback_fee: number
  /** Inclusive caps of the weight ladder, kg. Must strictly ascend. */
  courier_max_kg: number
  cargo_s_max_kg: number
  cargo_m_max_kg: number
}

export const DEFAULT_DELIVERY_QUOTE: DeliveryQuoteConfig = {
  enabled: true,
  markup_percent: 15,
  fallback_fee: 30,
  courier_max_kg: 20,
  cargo_s_max_kg: 300,
  cargo_m_max_kg: 700,
}

export type DeliveryQuoteError = { field: keyof DeliveryQuoteConfig | "config"; message: string }

const MAX_MARKUP = 200
const MAX_FALLBACK_FEE = 10_000
const MAX_CAP_KG = 10_000

const LABEL: Record<keyof DeliveryQuoteConfig, string> = {
  enabled: "Live quotes",
  markup_percent: "Markup",
  fallback_fee: "Fallback delivery fee",
  courier_max_kg: "Courier weight cap",
  cargo_s_max_kg: "Small van weight cap",
  cargo_m_max_kg: "Medium van weight cap",
}

function isFiniteNumber(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v)
}

function inRange(v: unknown, min: number, max: number): v is number {
  return isFiniteNumber(v) && v >= min && v <= max
}

function ladderAscends(c: number, s: number, m: number): boolean {
  return c > 0 && s > c && m > s
}

/** The stored config, or the defaults — per field, so one bad value does not
 *  discard the rest. A ladder that does not ascend is replaced as a whole
 *  (its three caps only mean something together). */
export function readDeliveryQuote(
  metadata: Record<string, unknown> | null | undefined
): DeliveryQuoteConfig {
  const raw = metadata?.[DELIVERY_QUOTE_KEY]
  if (!raw || typeof raw !== "object") return { ...DEFAULT_DELIVERY_QUOTE }
  const r = raw as Record<string, unknown>
  const d = DEFAULT_DELIVERY_QUOTE

  const courier = inRange(r.courier_max_kg, 0, MAX_CAP_KG) ? r.courier_max_kg : d.courier_max_kg
  const small = inRange(r.cargo_s_max_kg, 0, MAX_CAP_KG) ? r.cargo_s_max_kg : d.cargo_s_max_kg
  const medium = inRange(r.cargo_m_max_kg, 0, MAX_CAP_KG) ? r.cargo_m_max_kg : d.cargo_m_max_kg
  const ladder = ladderAscends(courier, small, medium)
    ? { courier_max_kg: courier, cargo_s_max_kg: small, cargo_m_max_kg: medium }
    : { courier_max_kg: d.courier_max_kg, cargo_s_max_kg: d.cargo_s_max_kg, cargo_m_max_kg: d.cargo_m_max_kg }

  return {
    enabled: typeof r.enabled === "boolean" ? r.enabled : d.enabled,
    markup_percent: inRange(r.markup_percent, 0, MAX_MARKUP) ? r.markup_percent : d.markup_percent,
    fallback_fee: inRange(r.fallback_fee, 0, MAX_FALLBACK_FEE) ? r.fallback_fee : d.fallback_fee,
    ...ladder,
  }
}

/** Field errors for a submitted config; empty when it can be saved. */
export function validateDeliveryQuote(input: unknown): DeliveryQuoteError[] {
  if (!input || typeof input !== "object") {
    return [{ field: "config", message: "Delivery quote settings are missing." }]
  }
  const r = input as Record<string, unknown>
  const errors: DeliveryQuoteError[] = []

  if (typeof r.enabled !== "boolean") {
    errors.push({ field: "enabled", message: `${LABEL.enabled} must be on or off.` })
  }
  if (!inRange(r.markup_percent, 0, MAX_MARKUP)) {
    errors.push({
      field: "markup_percent",
      message: `${LABEL.markup_percent} must be a number between 0 and ${MAX_MARKUP}%.`,
    })
  }
  if (!inRange(r.fallback_fee, 0, MAX_FALLBACK_FEE)) {
    errors.push({
      field: "fallback_fee",
      message: `${LABEL.fallback_fee} must be between 0 and ${MAX_FALLBACK_FEE.toLocaleString("en-GH")}.`,
    })
  }
  const caps: (keyof DeliveryQuoteConfig)[] = ["courier_max_kg", "cargo_s_max_kg", "cargo_m_max_kg"]
  for (const f of caps) {
    if (!inRange(r[f], 0, MAX_CAP_KG) || (r[f] as number) <= 0) {
      errors.push({ field: f, message: `${LABEL[f]} must be a number above 0 kg.` })
    }
  }
  if (errors.length) return errors

  const c = r.courier_max_kg as number
  const s = r.cargo_s_max_kg as number
  const m = r.cargo_m_max_kg as number
  if (s <= c) {
    errors.push({
      field: "cargo_s_max_kg",
      message: `${LABEL.cargo_s_max_kg} must be above the ${LABEL.courier_max_kg.toLowerCase()} (${c} kg).`,
    })
  }
  if (m <= s) {
    errors.push({
      field: "cargo_m_max_kg",
      message: `${LABEL.cargo_m_max_kg} must be above the ${LABEL.cargo_s_max_kg.toLowerCase()} (${s} kg).`,
    })
  }
  return errors
}
