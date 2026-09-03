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

import { YangoApiError, YangoClient } from "./client"
import { quoteCurrency } from "./types"
import type {
  CheckPriceRequest,
  ClaimCreateRequest,
  ClientRequirements,
  LatLng,
  RoutePoint,
  YangoItem,
} from "./types"

/**
 * Yango Delivery fulfillment provider for Packaging General.
 *
 * Lifecycle:
 *   1. Storefront lists shipping options → `calculatePrice()` calls Yango
 *      `check-price` with the cart contents + a scheduled `due` time (today +
 *      `YANGO_PICKUP_LEAD_HOURS`), applies the configured markup, returns it.
 *   2. Order is placed (Paystack) → Medusa creates a fulfillment →
 *      `createFulfillment()` calls Yango `claims/create` + `claims/accept` +
 *      `claims/tracking-links` and persists `{ yango_claim_id, version,
 *      tracking_url, last_status, scheduled_for }` on `fulfillment.data`.
 *   3. The scheduled poller (`jobs/yango-poll-status.ts`) drives status sync
 *      by calling `claims/info` and emitting the standard Medusa events
 *      (`shipment.created`, `delivery.created`, `order.canceled`) so the
 *      existing SMS subscriber picks them up — no parallel notification code.
 *   4. Admin cancel → `cancelFulfillment()` calls `cancel-info` first; if a
 *      fee applies and the caller hasn't acknowledged it via
 *      `data.acknowledged_cancel_fee === true`, throws a typed error so the
 *      admin UI can surface the fee and retry.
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

/** Thrown when an admin attempts a cancel that would incur a Yango fee and
 *  hasn't yet acknowledged it. The admin UI should re-prompt and pass
 *  `data.acknowledged_cancel_fee = true` on retry. */
export class CancelRequiresAcknowledgmentError extends Error {
  readonly fee: { amount: string; currency: string }
  readonly raw: unknown
  constructor(fee: { amount: string; currency: string }, raw: unknown) {
    super(
      `Yango cancel incurs a fee of ${fee.amount} ${fee.currency}. ` +
        "Acknowledge by passing acknowledged_cancel_fee=true on retry."
    )
    this.name = "CancelRequiresAcknowledgmentError"
    this.fee = fee
    this.raw = raw
  }
}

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
      // Yango shipping option becomes a no-op (calculatePrice → 0,
      // createFulfillment → throws) until creds are configured.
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

  // ── Create the actual claim ───────────────────────────────────────────────

  async createFulfillment(
    _data: Record<string, unknown>,
    items: Partial<Omit<FulfillmentItemDTO, "fulfillment">>[],
    order: Partial<FulfillmentOrderDTO> | undefined,
    fulfillment: Partial<Omit<FulfillmentDTO, "provider_id" | "data" | "items">>
  ): Promise<CreateFulfillmentResult> {
    if (!this.client_) {
      throw new Error(
        `[yango] cannot create claim — provider is not configured (${this.configError_})`
      )
    }
    const client = this.client_
    const dest = extractDestinationFromOrder(order, fulfillment)
    if (!dest) {
      throw new Error(
        "[yango] cannot create claim — shipping address missing lat/lng. " +
          "Geocode the address on the storefront before placing the order."
      )
    }

    const yangoItems = itemsFromFulfillment(items, this.options_)
    const payload: ClaimCreateRequest = {
      ...this.buildPricingPayload(dest, yangoItems),
      comment: buildComment(order, fulfillment),
      referral_source: String(order?.id ?? fulfillment.id ?? "packaging-general"),
    }

    let claim
    try {
      claim = await client.createClaim(payload)
    } catch (err) {
      this.logger_?.error?.(`[yango] claims/create failed: ${(err as Error).message}`)
      throw err
    }

    // Yango may return `new` or `estimating` — poll briefly until we have a
    // version we can accept. We cap at ~8 seconds; longer means the API is
    // misbehaving and we surface that to the caller.
    const ready = await this.pollUntilAcceptable(claim.id)
    if (!ready) {
      throw new Error(
        `[yango] claim ${claim.id} did not become ready_for_approval in time — aborting`
      )
    }

    try {
      await client.acceptClaim(ready.id, ready.version)
    } catch (err) {
      this.logger_?.error?.(
        `[yango] claims/accept failed for ${ready.id}: ${(err as Error).message}`
      )
      throw err
    }

    let trackingUrl: string | undefined
    try {
      const links = await client.getTrackingLinks(ready.id)
      trackingUrl = links.sharing_url
    } catch (err) {
      this.logger_?.warn?.(
        `[yango] could not fetch tracking links for ${ready.id} (non-fatal): ${(err as Error).message}`
      )
    }

    return {
      data: {
        yango_claim_id: ready.id,
        yango_version: ready.version,
        last_status: ready.status,
        scheduled_for: payload.due,
        tracking_url: trackingUrl ?? null,
        provider: "yango",
      },
      labels: [],
    }
  }

  // ── Cancel ────────────────────────────────────────────────────────────────

  async cancelFulfillment(data: Record<string, unknown>): Promise<unknown> {
    if (!this.client_) {
      this.logger_?.warn?.("[yango] cancelFulfillment called but provider is disabled — skipping")
      return { skipped: true }
    }
    const client = this.client_
    const claimId = data?.yango_claim_id as string | undefined
    if (!claimId) {
      this.logger_?.warn?.("[yango] cancelFulfillment called with no yango_claim_id — nothing to do")
      return { skipped: true }
    }

    const info = await client.getCancelInfo(claimId)
    if (info.cancel_state === "unavailable") {
      throw new Error(
        `[yango] claim ${claimId} cannot be cancelled (state=unavailable). ` +
          `Contact Yango support — items may already be with the courier.`
      )
    }

    if (
      info.cancel_state === "paid" &&
      data?.acknowledged_cancel_fee !== true
    ) {
      throw new CancelRequiresAcknowledgmentError(
        { amount: info.price ?? "?", currency: info.currency ?? "GHS" },
        info
      )
    }

    // We need the latest version for the cancel call.
    const claim = await client.getClaim(claimId)
    await client.cancelClaim({
      id: claimId,
      version: claim.version,
      cancel_state: info.cancel_state as "free" | "paid",
    })
    return { cancelled: true, cancel_state: info.cancel_state }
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

  private buildPricingPayload(dest: DestinationContact, items: YangoItem[]): ClaimCreateRequest {
    const due = computeScheduledPickup(this.options_.pickupLeadHours)
    const requirements: ClientRequirements = {
      taxi_class: this.options_.defaultTaxiClass,
    }
    const route_points: RoutePoint[] = [
      {
        point_id: 1,
        visit_order: 1,
        type: "source",
        address: {
          fullname: this.options_.warehouse.address,
          coordinates: [this.options_.warehouse.lng, this.options_.warehouse.lat],
          country: this.options_.warehouse.country,
          city: this.options_.warehouse.city,
        },
        contact: {
          name: this.options_.warehouse.name,
          phone: this.options_.warehouse.phone,
        },
      },
      {
        point_id: 2,
        visit_order: 2,
        type: "destination",
        address: {
          fullname: dest.address,
          coordinates: [dest.coords[0], dest.coords[1]],
          city: dest.city,
          country: dest.country,
          comment: dest.instructions,
        },
        contact: {
          name: dest.name,
          phone: dest.phone,
          email: dest.email,
        },
      },
    ]
    return {
      items,
      route_points,
      client_requirements: requirements,
      requirements,
      due,
    }
  }

  private async pollUntilAcceptable(claimId: string) {
    if (!this.client_) return null
    const client = this.client_
    const deadline = Date.now() + 8_000
    let attempts = 0
    while (Date.now() < deadline) {
      attempts++
      try {
        const claim = await client.getClaim(claimId)
        if (claim.status === "ready_for_approval" || claim.status === "accepted") {
          return claim
        }
        if (claim.status === "estimating_failed" || claim.status === "failed") {
          throw new Error(`Yango estimation failed for claim ${claimId} (status=${claim.status})`)
        }
      } catch (err) {
        if (err instanceof YangoApiError && err.status >= 500 && attempts < 4) {
          // transient, retry
        } else {
          throw err
        }
      }
      await new Promise((r) => setTimeout(r, 1_000))
    }
    return null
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

function extractDestinationFromOrder(
  order: Partial<FulfillmentOrderDTO> | undefined,
  fulfillment: Partial<Omit<FulfillmentDTO, "provider_id" | "data" | "items">>
): DestinationContact | null {
  const fAddr = (fulfillment as { delivery_address?: Record<string, unknown> })
    ?.delivery_address
  if (fAddr) {
    const d = addressToDestination(fAddr)
    if (d) return d
  }
  const oAddr = (order as { shipping_address?: Record<string, unknown> })?.shipping_address
  if (oAddr) return addressToDestination(oAddr)
  return null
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

function itemsFromFulfillment(
  items: Partial<Omit<FulfillmentItemDTO, "fulfillment">>[],
  options: Required<YangoModuleOptions>
): YangoItem[] {
  if (!items?.length) {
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
  return items.map((it) =>
    defaultYangoItem({
      title: String(it.title ?? "Item"),
      quantity: Number((it as Record<string, unknown>).quantity ?? 1),
      unitPrice: 0,
      weightKg: options.defaultItemWeightKg,
      options,
    })
  )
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

function buildComment(
  order: Partial<FulfillmentOrderDTO> | undefined,
  fulfillment: Partial<Omit<FulfillmentDTO, "provider_id" | "data" | "items">>
): string {
  const orderId = order?.id ? `Order ${order.id}` : "Order"
  const fId = fulfillment?.id ? `Fulfillment ${fulfillment.id}` : ""
  return [orderId, fId].filter(Boolean).join(" · ")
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
