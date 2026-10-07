import {
  DEFAULT_DELIVERY_QUOTE,
  readDeliveryQuote,
  type DeliveryQuoteConfig,
} from "../../api/admin/pg/settings/delivery-quote"
import {
  COURIER_LIMITS,
  flatPack,
  nextPickupMorning,
  pickDeliveryClass,
  type DeliveryClass,
} from "./delivery-class"
import { buildRequirements } from "./requirements"
import type { CheckPriceItem, CheckPriceRequest } from "./types"

/**
 * The checkout quote, decided without touching the network.
 *
 * `calculatePrice` on the provider is a thin caller of this: everything that
 * can be reasoned about from the shipping option's `data` and the cart
 * context — config, warehouse, pin, order weight, class, payload — is decided
 * here and unit-tested; the caller only performs the HTTP call and applies
 * the markup. Every way the order can NOT be priced comes back as a
 * `fallback` with the configured fee and a reason for the log, so the
 * provider never has to throw (a throwing provider fails Medusa's cart
 * refresh, i.e. breaks add-to-cart during a Yango outage).
 *
 * Where the config comes from: `utils/yango-option-sync.ts` writes
 * `pg_quote` (Settings → Platform → Delivery quotes, plus the Business
 * Location warehouse) onto the Yango shipping option's `data`, and Medusa
 * hands that `data` to the provider as `optionData` on every quote. A
 * provider cannot query the store itself, which is why the config travels
 * this way.
 */

export type QuoteWarehouse = { lat: number; lng: number; address: string; city: string }

export type YangoOptionQuoteData = DeliveryQuoteConfig & {
  warehouse: QuoteWarehouse | null
  synced_at?: string
}

export type FallbackReason =
  | "no_config"
  | "disabled"
  | "no_warehouse"
  | "no_pin"
  | "no_items"
  | "unweighed_line"
  | "over_ladder"

export type QuotePlan =
  | { kind: "fallback"; reason: FallbackReason; fee: number }
  | {
      kind: "quote"
      payload: CheckPriceRequest
      markupPercent: number
      /** The fee to charge if the live call fails. */
      fee: number
      /** Provider-side quote cache key — see `quoteCacheKey`. */
      cacheKey: string
      totalGrams: number
      deliveryClass: DeliveryClass
    }

/** The slice of Medusa's cart context the planner reads (see
 *  `cartFieldsForCalculateShippingOptionsPrices` in core-flows). */
export type QuoteContext = {
  items?: Array<{
    quantity?: number | null
    metadata?: Record<string, unknown> | null
    variant?: {
      weight?: number | null
      length?: number | null
      width?: number | null
      height?: number | null
    } | null
    product?: { weight?: number | null } | null
  } | null> | null
  shipping_address?: { metadata?: Record<string, unknown> | null } | null
}

const PLATFORM_FEE_FLAG = "pg_platform_fee"

function readQuoteData(optionData: Record<string, unknown> | null | undefined): YangoOptionQuoteData | null {
  const raw = optionData?.pg_quote
  if (!raw || typeof raw !== "object") return null
  const r = raw as Record<string, unknown>
  // Same per-field tolerance as the settings reader — the option data is a
  // copy of that config, and a partial copy must not disable quoting.
  const config = readDeliveryQuote({ delivery_quote: r })
  const w = r.warehouse as Record<string, unknown> | null | undefined
  const lat = Number(w?.lat)
  const lng = Number(w?.lng)
  const warehouse: QuoteWarehouse | null =
    w && Number.isFinite(lat) && Number.isFinite(lng)
      ? {
          lat,
          lng,
          address: String(w.address ?? ""),
          city: String(w.city ?? "Accra"),
        }
      : null
  return { ...config, warehouse, ...(typeof r.synced_at === "string" ? { synced_at: r.synced_at } : {}) }
}

function readPin(address: QuoteContext["shipping_address"]): [number, number] | null {
  const meta = address?.metadata ?? {}
  const lat = Number(meta.lat ?? meta.latitude)
  const lng = Number(meta.lng ?? meta.longitude ?? meta.lon)
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null
  return [lng, lat]
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000
}

/** Yango's quote plus the markup, in pesewa-exact major units. */
export function applyMarkup(price: number, markupPercent: number): number {
  return Math.round(price * (1 + markupPercent / 100) * 100) / 100
}

/**
 * Quote cache key granularity (2026-09-09, backend performance plan).
 *
 * Medusa re-prices the Yango option three times across the delivery step and
 * again on every cart mutation while it is attached, so the provider caches
 * quotes. Yango prices by DISTANCE and vehicle class, not by exact address
 * or exact weight, which is why the key is deliberately coarse:
 *   - the pin rounded to 3 decimals (~110 m) — the same street corner;
 *   - the order weight rounded UP to the next 500 g bucket — a quantity edit
 *     inside the bucket reuses the quote (any price step is at the CLASS
 *     boundary, and the class is part of the key);
 *   - the pickup DAY the quote is for (`due`), so an entry never crosses
 *     into a different pickup morning;
 *   - no line count — two lines of 700 g price exactly like one of 1.4 kg.
 */
export const QUOTE_CACHE_PIN_DECIMALS = 3
export const QUOTE_CACHE_WEIGHT_BUCKET_GRAMS = 500

/** Order weight rounded UP to the next 500 g bucket (1,200 g → 1,500). */
export function bucketGrams(totalGrams: number): number {
  return Math.ceil(totalGrams / QUOTE_CACHE_WEIGHT_BUCKET_GRAMS) * QUOTE_CACHE_WEIGHT_BUCKET_GRAMS
}

function roundCoordinate(n: number): string {
  const f = 10 ** QUOTE_CACHE_PIN_DECIMALS
  // round first so a tiny negative never prints as "-0.000"
  return (Math.round(n * f) / f).toFixed(QUOTE_CACHE_PIN_DECIMALS)
}

/** `class|lng,lat|w:<500 g bucket>|d:<due day>`, e.g. `courier|-0.187,5.604|w:1500|d:2026-09-09`. */
export function quoteCacheKey(input: {
  deliveryClass: DeliveryClass
  /** [lng, lat] — same order as the payload's coordinates. */
  pin: [number, number]
  totalGrams: number
  /** ISO-8601 `due` of the quote; only its date part is keyed. */
  due: string
}): string {
  const { deliveryClass, pin, totalGrams, due } = input
  const classKey = deliveryClass.taxi_class === "cargo" ? `cargo:${deliveryClass.cargo_type}` : "courier"
  return `${classKey}|${roundCoordinate(pin[0])},${roundCoordinate(pin[1])}|w:${bucketGrams(totalGrams)}|d:${due.slice(0, 10)}`
}

export function planCheckoutQuote(
  optionData: Record<string, unknown> | null | undefined,
  context: QuoteContext,
  now: Date = new Date()
): QuotePlan {
  const config = readQuoteData(optionData)
  if (!config) {
    return { kind: "fallback", reason: "no_config", fee: DEFAULT_DELIVERY_QUOTE.fallback_fee }
  }
  const fee = config.fallback_fee
  if (!config.enabled) return { kind: "fallback", reason: "disabled", fee }
  if (!config.warehouse) return { kind: "fallback", reason: "no_warehouse", fee }

  const pin = readPin(context.shipping_address)
  if (!pin) return { kind: "fallback", reason: "no_pin", fee }

  const lines = (context.items ?? []).filter(
    (i): i is NonNullable<typeof i> => !!i && !i.metadata?.[PLATFORM_FEE_FLAG]
  )
  if (!lines.length) return { kind: "fallback", reason: "no_items", fee }

  let totalGrams = 0
  const load = { litres: 0, oversize_units: 0 }
  const items: CheckPriceItem[] = []
  for (const l of lines) {
    const quantity = Math.max(1, Math.floor(Number(l.quantity) || 0))
    const grams = Number(l.variant?.weight ?? l.product?.weight)
    if (!Number.isFinite(grams) || grams <= 0) {
      return { kind: "fallback", reason: "unweighed_line", fee }
    }
    totalGrams += grams * quantity
    // Variant dimensions are the ASSEMBLED box in mm; it travels flat.
    const flat = flatPack(l.variant)
    if (flat) {
      load.litres += flat.litres * quantity
      if (flat.long_mm > COURIER_LIMITS.max_side_mm) load.oversize_units += quantity
    }
    const dims = flat
      ? {
          size: {
            length: round3(flat.long_mm / 1000),
            width: round3(flat.short_mm / 1000),
            height: round3(flat.thickness_mm / 1000),
          },
        }
      : {}
    items.push({ quantity, weight: round3(grams / 1000), ...dims })
  }

  const deliveryClass = pickDeliveryClass(totalGrams, config, load)
  if (!deliveryClass) return { kind: "fallback", reason: "over_ladder", fee }

  // Cargo is priced WITHOUT a cargo_type: check-price answers every value we
  // can send (van / lcv_m) with 409 suitable_offer_not_found, which used to
  // drop every cargo cart to the flat fallback fee (re-probed 2026-10-07).
  // Without one Yango prices its smallest cargo body — the floor of the real
  // cost for a Small or Medium load, but the right order of magnitude.
  const requirements = buildRequirements({
    delivery_class: deliveryClass.taxi_class,
    vehicle_type: null,
    loaders: null,
  })

  const due = nextPickupMorning(now)
  const payload: CheckPriceRequest = {
    items,
    route_points: [
      {
        id: 1,
        coordinates: [config.warehouse.lng, config.warehouse.lat],
        fullname: [config.warehouse.address, config.warehouse.city].filter(Boolean).join(", "),
      },
      { id: 2, coordinates: pin, fullname: "Delivery address" },
    ],
    requirements,
    due,
  }

  return {
    kind: "quote",
    payload,
    markupPercent: config.markup_percent,
    fee,
    cacheKey: quoteCacheKey({ deliveryClass, pin, totalGrams, due }),
    totalGrams,
    deliveryClass,
  }
}
