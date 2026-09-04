import { AbstractFulfillmentProviderService } from "@medusajs/framework/utils"
import type { Logger } from "@medusajs/framework/types"
import type {
  CalculatedShippingOptionPrice,
  CalculateShippingOptionPriceDTO,
  CreateFulfillmentResult,
  CreateShippingOptionDTO,
  FulfillmentDTO,
  FulfillmentItemDTO,
  FulfillmentOption,
  FulfillmentOrderDTO,
  ValidateFulfillmentDataContext,
} from "@medusajs/types"

import { YangoClient } from "./client"
import { quoteCurrency } from "./types"
import type { CheckPriceRequest, LatLng, YangoItem } from "./types"

/**
 * Yango Delivery fulfillment provider for Packaging General.
 *
 * Scope (narrowed 2026-09-04): this provider QUOTES ONLY.
 *   - Storefront lists shipping options → `calculatePrice()` calls Yango
 *     `check-price` with the cart contents + a scheduled `due` time (today +
 *     `YANGO_PICKUP_LEAD_HOURS`), applies the configured markup, returns it.
 *   - Booking, acceptance, tracking and cancellation are owned by the
 *     ORDER-OPS delivery route (`api/admin/pg/orders/[id]/delivery`) and the
 *     status poller (`jobs/yango-poll-status.ts`), which persist on
 *     `order_assignment`. `createFulfillment` / `cancelFulfillment` here are
 *     deliberate no-ops — see the comment above them for why a second
 *     booking path was dangerous.
 *
 * Pricing model: live Yango quote + configurable markup percentage. Quote is
 * cached for `QUOTE_CACHE_TTL_MS` per (origin, dest, weight) to absorb the
 * common case of multiple cart refreshes during one checkout session.
 *
 * Address coords: the storefront's delivery-form persists `lat`/`lng` onto
 * `cart.shipping_address.metadata` (geocoded via Google Places). We read them
 * from there; without coords the option is unavailable for that cart (we
 * log + return a no-op).
 */

export interface YangoModuleOptions {
  oauthToken: string
  baseUrl?: string
  warehouse: {
    name: string
    phone: string
    address: string
    city?: string
    country?: string
    lat: number
    lng: number
  }
  /** Markup applied to the Yango quote before showing to the customer. Default 15. */
  markupPercent?: number
  /** Yango taxi class. "express" is the default; "courier" / "cargo" supported. */
  defaultTaxiClass?: string
  /** Hours to add to `now` for the scheduled pickup `due`. Default 24. */
  pickupLeadHours?: number
  /** Soft fallback weight in kg when a product has no weight set. Default 0.5. */
  defaultItemWeightKg?: number
  /** Currency used for item costs reported to Yango. Default "GHS". */
  itemCostCurrency?: string
}

interface InjectedDependencies {
  logger?: Logger
}

interface QuoteCacheEntry {
  expiresAt: number
  price: number
  currency: string
}

const QUOTE_CACHE_TTL_MS = 30_000
/** Entry count at which `calculatePrice` sweeps the quote cache. */
const QUOTE_CACHE_SWEEP_AT = 500

class YangoFulfillmentProviderService extends AbstractFulfillmentProviderService {
  static identifier = "yango"

  protected readonly logger_?: Logger
  protected readonly options_: Required<YangoModuleOptions>
  protected readonly client_: YangoClient | null
  protected readonly configError_: string | null
  private readonly quoteCache_ = new Map<string, QuoteCacheEntry>()

  constructor({ logger }: InjectedDependencies, rawOptions: YangoModuleOptions) {
    super()
    this.logger_ = logger
    const { options, error } = normalizeOptions(rawOptions)
    this.options_ = options
    this.configError_ = error
    if (error) {
      // Boot-safe: log and disable rather than crash the whole backend. The
      // Yango shipping option becomes a no-op (calculatePrice → 0) until
      // creds are configured.
      logger?.warn?.(`[yango] disabled — ${error}`)
      this.client_ = null
    } else {
      this.client_ = new YangoClient({
        oauthToken: options.oauthToken,
        baseUrl: options.baseUrl,
        logger,
      })
    }
  }

  isEnabled(): boolean {
    return this.client_ !== null
  }

  // ── Shipping option metadata ───────────────────────────────────────────────

  async getFulfillmentOptions(): Promise<FulfillmentOption[]> {
    return [
      {
        id: "yango-scheduled",
        name: "Yango Delivery (scheduled, 2–3 business days)",
        // Persisted on shipping_option.data; drives our service.ts branches.
        service_code: "scheduled",
        taxi_class: this.options_.defaultTaxiClass,
      },
    ]
  }

  async validateOption(data: Record<string, unknown>): Promise<boolean> {
    return data?.service_code === "scheduled" || data?.id === "yango-scheduled"
  }

  async validateFulfillmentData(
    _optionData: Record<string, unknown>,
    data: Record<string, unknown>,
    _context: ValidateFulfillmentDataContext
  ): Promise<Record<string, unknown>> {
    return data ?? {}
  }

  async canCalculate(_data: CreateShippingOptionDTO): Promise<boolean> {
    return true
  }

  // ── Live quote ─────────────────────────────────────────────────────────────

  async calculatePrice(
    _optionData: CalculateShippingOptionPriceDTO["optionData"],
    _data: CalculateShippingOptionPriceDTO["data"],
    context: CalculateShippingOptionPriceDTO["context"]
  ): Promise<CalculatedShippingOptionPrice> {
    if (!this.client_) {
      return { calculated_amount: 0, is_calculated_price_tax_inclusive: false }
    }
    const dest = extractDestination(context)
    if (!dest) {
      this.logger_?.warn?.(
        "[yango] cart shipping address missing lat/lng — returning fallback price; the storefront should geocode before checkout."
      )
      return {
        calculated_amount: 0,
        is_calculated_price_tax_inclusive: false,
      }
    }

    const items = extractItems(context, this.options_)
    const cacheKey = quoteCacheKey(dest, items)
    const cached = this.quoteCache_.get(cacheKey)
    if (cached && cached.expiresAt > Date.now()) {
      return {
        calculated_amount: cached.price,
        is_calculated_price_tax_inclusive: false,
      }
    }

    const payload: CheckPriceRequest = this.buildCheckPricePayload(dest, items)

    try {
      const res = await this.client_.checkPrice(payload)
      const raw = Number(res.price)
      if (!Number.isFinite(raw)) {
        throw new Error(`Yango returned a non-numeric price: ${res.price}`)
      }
      const withMarkup = round2(raw * (1 + this.options_.markupPercent / 100))
      // The cache only ever grew (every distinct pin+weight key stayed for
      // the life of the process). Sweep expired entries once it is large —
      // a bounded, cheap pass, not a timer.
      if (this.quoteCache_.size >= QUOTE_CACHE_SWEEP_AT) {
        const now = Date.now()
        for (const [k, v] of this.quoteCache_) {
          if (v.expiresAt <= now) this.quoteCache_.delete(k)
        }
        if (this.quoteCache_.size >= QUOTE_CACHE_SWEEP_AT) {
          // Still full of LIVE entries (a burst of distinct carts): drop the
          // oldest-inserted half rather than let it grow without bound.
          let drop = Math.ceil(this.quoteCache_.size / 2)
          for (const k of this.quoteCache_.keys()) {
            if (drop-- <= 0) break
            this.quoteCache_.delete(k)
          }
        }
      }
      this.quoteCache_.set(cacheKey, {
        expiresAt: Date.now() + QUOTE_CACHE_TTL_MS,
        price: withMarkup,
        currency: quoteCurrency(res),
      })
      return {
        calculated_amount: withMarkup,
        is_calculated_price_tax_inclusive: false,
      }
    } catch (err) {
      this.logger_?.error?.(
        `[yango] check-price failed: ${(err as Error).message} — returning 0 so checkout still works with another option`
      )
      return {
        calculated_amount: 0,
        is_calculated_price_tax_inclusive: false,
      }
    }
  }

  // ── Fulfillment hooks: deliberately NO-OP ─────────────────────────────
  //
  // Since 2026-08-19 the ORDER-OPS delivery route owns Yango booking
  // (quote → confirm → claims/create → accept, with an idempotency key and a
  // per-order lock, persisted on order_assignment and driven by the status
  // poller). This provider used to book too — createFulfillment called
  // claims/create + accept with a RANDOM request_id, invoked implicitly by
  // Medusa whenever a fulfillment was created for an order whose shipping
  // option uses this provider. That was a second, independent booking path
  // for the same order: with the provider enabled it dispatched a second
  // courier; with it disabled it threw and blocked every stage move
  // (review 2026-09-04, H3). Not live in prod (no Yango shipping option
  // there), but it must not be waiting for the day one is added.
  //
  // The provider now only quotes (calculatePrice) — fulfillment creation and
  // cancellation succeed as no-ops carrying a marker so nothing downstream
  // mistakes them for a booking.

  async createFulfillment(
    _data: Record<string, unknown>,
    _items: Partial<Omit<FulfillmentItemDTO, "fulfillment">>[],
    order: Partial<FulfillmentOrderDTO> | undefined,
    fulfillment: Partial<Omit<FulfillmentDTO, "provider_id" | "data" | "items">>
  ): Promise<CreateFulfillmentResult> {
    this.logger_?.info?.(
      `[yango] createFulfillment no-op for ${order?.id ?? fulfillment.id ?? "order"} — booking is owned by the delivery route`
    )
    return {
      data: { provider: "yango", booked_via: "order-ops" },
      labels: [],
    }
  }

  async cancelFulfillment(_data: Record<string, unknown>): Promise<unknown> {
    // Cancelling a Medusa fulfillment never cancels a Yango claim — that is
    // the delivery route's cancel_booking, which surfaces the fee first.
    return { skipped: true, reason: "booking owned by order-ops" }
  }

  async createReturnFulfillment(): Promise<CreateFulfillmentResult> {
    // Returns are out of scope for MVP — see the plan.
    return { data: {}, labels: [] }
  }

  // ── helpers ───────────────────────────────────────────────────────────────

  /**
   * check-price payload — the FLAT shape the live API accepts (validated
   * 2026-08-19; the nested claims shape 400s here). Items are slimmed to
   * quantity/weight/size, which is all pricing reads.
   */
  private buildCheckPricePayload(
    dest: DestinationContact,
    items: YangoItem[]
  ): CheckPriceRequest {
    return {
      items: items.map((i) => ({
        quantity: i.quantity,
        weight: i.weight,
        ...(i.size ? { size: i.size } : {}),
      })),
      route_points: [
        {
          id: 1,
          coordinates: [this.options_.warehouse.lng, this.options_.warehouse.lat],
          fullname: this.options_.warehouse.address || "Accra",
        },
        {
          id: 2,
          coordinates: [dest.coords[0], dest.coords[1]],
          fullname: dest.address,
        },
      ],
      requirements: { taxi_class: this.options_.defaultTaxiClass },
      due: computeScheduledPickup(this.options_.pickupLeadHours),
    }
  }

}

// ── helpers (module-private) ─────────────────────────────────────────────────

function normalizeOptions(
  raw: YangoModuleOptions
): { options: Required<YangoModuleOptions>; error: string | null } {
  const missing: string[] = []
  if (!raw?.oauthToken) missing.push("YANGO_OAUTH_TOKEN")
  if (!raw?.warehouse || !Number.isFinite(raw.warehouse.lat))
    missing.push("YANGO_WAREHOUSE_LAT")
  if (!raw?.warehouse || !Number.isFinite(raw.warehouse.lng))
    missing.push("YANGO_WAREHOUSE_LNG")

  const options: Required<YangoModuleOptions> = {
    oauthToken: raw?.oauthToken ?? "",
    baseUrl: raw?.baseUrl ?? "https://b2b.delivery.yango.tech",
    warehouse: {
      name: raw?.warehouse?.name ?? "Packaging General — Accra",
      phone: raw?.warehouse?.phone ?? "",
      address: raw?.warehouse?.address ?? "",
      city: raw?.warehouse?.city ?? "Accra",
      country: raw?.warehouse?.country ?? "Ghana",
      lat: Number(raw?.warehouse?.lat),
      lng: Number(raw?.warehouse?.lng),
    },
    markupPercent: raw?.markupPercent ?? 15,
    defaultTaxiClass: raw?.defaultTaxiClass ?? "express",
    pickupLeadHours: raw?.pickupLeadHours ?? 24,
    defaultItemWeightKg: raw?.defaultItemWeightKg ?? 0.5,
    itemCostCurrency: raw?.itemCostCurrency ?? "GHS",
  }

  const error = missing.length
    ? `missing required configuration: ${missing.join(", ")}`
    : null
  return { options, error }
}

interface DestinationContact {
  name: string
  phone: string
  email?: string
  address: string
  city?: string
  country?: string
  instructions?: string
  /** [lng, lat] — Yango requires lon-first. */
  coords: LatLng
}

function extractDestination(
  context: CalculateShippingOptionPriceDTO["context"]
): DestinationContact | null {
  const addr = (context as { shipping_address?: Record<string, unknown> })?.shipping_address
  if (!addr) return null
  return addressToDestination(addr)
}

function addressToDestination(addr: Record<string, unknown>): DestinationContact | null {
  const meta = (addr.metadata as Record<string, unknown> | undefined) ?? {}
  const lat = Number((meta.lat ?? addr.lat ?? meta.latitude) as number | string)
  const lng = Number((meta.lng ?? addr.lng ?? meta.longitude ?? meta.lon) as number | string)
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null
  const firstName = String(addr.first_name ?? "")
  const lastName = String(addr.last_name ?? "")
  const fullName = `${firstName} ${lastName}`.trim() || "Customer"
  const street = [addr.address_1, addr.address_2].filter(Boolean).join(", ")
  const address = street || String(meta.address ?? "") || "Accra"
  return {
    name: fullName,
    phone: String(addr.phone ?? ""),
    email: addr.metadata && typeof addr.metadata === "object"
      ? (addr.metadata as Record<string, unknown>).email as string | undefined
      : undefined,
    address,
    city: (addr.city as string | undefined) ?? "Accra",
    country: (addr.country_code as string | undefined)?.toUpperCase() ?? "GH",
    instructions: (meta.instructions ?? meta.delivery_instructions) as string | undefined,
    // Yango uses [longitude, latitude] order in coordinates.
    coords: [lng, lat],
  }
}

function extractItems(
  context: CalculateShippingOptionPriceDTO["context"],
  options: Required<YangoModuleOptions>
): YangoItem[] {
  const items =
    (context as unknown as { items?: Array<Record<string, unknown>> })?.items ?? []
  if (!items.length) {
    return [
      defaultYangoItem({
        title: "Order",
        quantity: 1,
        unitPrice: 0,
        weightKg: options.defaultItemWeightKg,
        options,
      }),
    ]
  }
  return items.map((it) => {
    const variant = (it.variant as Record<string, unknown> | undefined) ?? {}
    const product = (it.product as Record<string, unknown> | undefined) ?? {}
    const weight = numberOr(variant.weight ?? product.weight, options.defaultItemWeightKg * 1000) // grams
    const length = numberOr(variant.length ?? product.length, undefined)
    const width = numberOr(variant.width ?? product.width, undefined)
    const height = numberOr(variant.height ?? product.height, undefined)
    return defaultYangoItem({
      title: String(it.title ?? it.product_title ?? "Item"),
      quantity: Number(it.quantity ?? 1),
      unitPrice: Number(it.unit_price ?? 0),
      weightKg: weight / 1000,
      sizeMm: length && width && height ? { length, width, height } : undefined,
      options,
    })
  })
}

function defaultYangoItem(args: {
  title: string
  quantity: number
  unitPrice: number
  weightKg: number
  sizeMm?: { length: number; width: number; height: number }
  options: Required<YangoModuleOptions>
}): YangoItem {
  return {
    pickup_point: 1,
    dropoff_point: 2,
    title: args.title.slice(0, 100),
    quantity: Math.max(1, Math.floor(args.quantity)),
    cost_value: String(Math.max(0, Math.round(args.unitPrice))),
    cost_currency: args.options.itemCostCurrency,
    weight: round3(Math.max(0.01, args.weightKg)),
    size: args.sizeMm
      ? {
          length: args.sizeMm.length / 1000,
          width: args.sizeMm.width / 1000,
          height: args.sizeMm.height / 1000,
        }
      : undefined,
  }
}

function computeScheduledPickup(leadHours: number): string {
  const ms = Date.now() + leadHours * 3600 * 1000
  return new Date(ms).toISOString()
}

function quoteCacheKey(dest: DestinationContact, items: YangoItem[]): string {
  const weight = items.reduce((s, i) => s + i.weight * i.quantity, 0)
  return `${dest.coords.join(",")}|w:${weight.toFixed(2)}|n:${items.length}`
}

function numberOr<T extends number | undefined>(v: unknown, fallback: T): number | T {
  const n = Number(v)
  return Number.isFinite(n) && n > 0 ? n : fallback
}

function round2(n: number): number {
  return Math.round(n * 100) / 100
}
function round3(n: number): number {
  return Math.round(n * 1000) / 1000
}

export default YangoFulfillmentProviderService
