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
import { CHECKOUT_CLASS_KEY, recordCheckoutClass } from "./checkout-class"
import { applyMarkup, planCheckoutQuote, type QuoteContext } from "./quote-plan"

/**
 * Yango Delivery fulfillment provider for Packaging General.
 *
 * Scope: this provider QUOTES ONLY — it is what prices the "Yango Delivery"
 * shipping option at checkout. Booking, acceptance, tracking and
 * cancellation are owned by the ORDER-OPS delivery route
 * (`api/admin/pg/orders/[id]/delivery`) and the status poller
 * (`jobs/yango-poll-status.ts`). `createFulfillment` / `cancelFulfillment`
 * here are deliberate no-ops (see the comment above them).
 *
 * How a quote is priced (2026-09-08, "sub-project B"):
 *   1. Medusa calls `calculatePrice(optionData, data, context)` with the
 *      shipping option's `data` and the cart (items with variant weights,
 *      shipping address with the checkout map pin).
 *   2. `planCheckoutQuote` (pure, tested) reads `optionData.pg_quote` — the
 *      Delivery-quote settings plus the Business Location warehouse, copied
 *      there by `utils/yango-option-sync.ts` on every settings save — sums
 *      the order weight, picks the Yango class from the weight ladder and
 *      builds the flat check-price payload for the next pickup morning.
 *   3. A live check-price × (1 + markup) is the customer's delivery line
 *      (VAT applies on top, as for any shipping amount).
 *   4. Anything that cannot be priced — quotes switched off, no warehouse,
 *      no pin, an unweighed line, over the ladder, out of zone, a Yango
 *      error or timeout — returns the configured FALLBACK FEE. This method
 *      never throws: Medusa re-prices attached methods on every cart change,
 *      and a throwing provider would break add-to-cart during an outage.
 *
 * Why the config travels on the option's `data`: a fulfillment provider
 * lives in the fulfillment module's container and cannot query the store,
 * but Medusa hands it the option `data` on every quote — the one channel
 * that reaches every workflow that prices shipping (list, calculate, attach,
 * refresh). The env only carries the token now; warehouse, markup and the
 * ladder are edited in Settings and never need a deploy.
 *
 * Quotes are cached for `QUOTE_CACHE_TTL_MS` per (class, pin ~110 m, 500 g
 * weight bucket, pickup day) — see `quoteCacheKey` — to absorb the repeated
 * re-pricing one checkout session triggers, and the checkout call gets a
 * short timeout with no retry (`CHECKOUT_QUOTE_TIMEOUT_MS`).
 */

export interface YangoModuleOptions {
  oauthToken?: string
  baseUrl?: string
}

interface InjectedDependencies {
  logger?: Logger
}

interface QuoteCacheEntry {
  expiresAt: number
  price: number
}

/**
 * Quote cache tuning (2026-09-09, backend performance plan).
 *
 * Medusa invokes `calculatePrice` three times across the checkout delivery
 * step (the storefront prices the option, then `addShippingMethodToCart`
 * attaches and refreshes it) and again on every later cart mutation while
 * the method is attached — a quantity change, a promo code, the platform-fee
 * sync. Every miss is a 0.5–1 s Yango round trip INSIDE the cart lock, so a
 * hit has to survive a slow customer and a quantity edit: entries live ten
 * minutes and are keyed coarsely (`quoteCacheKey` in quote-plan.ts). Ten
 * minutes is short enough that a Yango tariff change reaches new carts
 * within minutes; the pickup day is part of the key, so no entry outlives
 * the morning it was priced for.
 */
export const QUOTE_CACHE_TTL_MS = 10 * 60_000
/** Hard cap on cached entries: `remember_` sweeps once it is reached, so
 *  memory stays bounded whatever the mix of pins and weights. */
export const QUOTE_CACHE_MAX_ENTRIES = 500
/**
 * Timeout for the CHECKOUT check-price call, with NO retry. The fallback fee
 * already covers an outage, and a stall inside the cart lock freezes
 * add-to-cart for everyone touching that cart — a retry there is worse than
 * the fallback. The booking path (claims/create, accept, cancel, info) keeps
 * the client's defaults (15 s, one 5xx retry): see `YangoRequestOptions`.
 */
export const CHECKOUT_QUOTE_TIMEOUT_MS = 5_000

class YangoFulfillmentProviderService extends AbstractFulfillmentProviderService {
  static identifier = "yango"

  protected readonly logger_?: Logger
  protected readonly client_: YangoClient | null
  private readonly quoteCache_ = new Map<string, QuoteCacheEntry>()

  constructor({ logger }: InjectedDependencies, options: YangoModuleOptions) {
    super()
    this.logger_ = logger
    if (!options?.oauthToken) {
      // Boot-safe: log and disable rather than crash the whole backend. The
      // Yango shipping option then prices every cart at the fallback fee
      // until the token is configured.
      logger?.warn?.("[yango] disabled — YANGO_OAUTH_TOKEN is not set; checkout charges the fallback delivery fee")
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
        // Persisted on shipping_option.data; `pg_quote` is added beside it
        // by the option sync.
        service_code: "scheduled",
      },
    ]
  }

  async validateOption(data: Record<string, unknown>): Promise<boolean> {
    return data?.service_code === "scheduled" || data?.id === "yango-scheduled"
  }

  /**
   * Runs when the option is attached to a cart, right after Medusa priced it
   * (same workflow). Records the class that price came from on the method's
   * `data` (→ order shipping method) for the admin's Delivery Setup hint.
   * Always overwrites the key, so a client-supplied value never survives,
   * and never throws: an attach must not fail over a hint.
   */
  async validateFulfillmentData(
    optionData: Record<string, unknown>,
    data: Record<string, unknown>,
    context: ValidateFulfillmentDataContext
  ): Promise<Record<string, unknown>> {
    const out: Record<string, unknown> = { ...(data ?? {}) }
    delete out[CHECKOUT_CLASS_KEY]
    try {
      const plan = planCheckoutQuote(optionData, context as unknown as QuoteContext)
      // calculatePrice caches only a live Yango price, so a fresh entry for
      // this plan means the attached amount was the quote, not the fallback.
      const livePriced =
        plan.kind === "quote" &&
        !!this.client_ &&
        (this.quoteCache_.get(plan.cacheKey)?.expiresAt ?? 0) > Date.now()
      out[CHECKOUT_CLASS_KEY] = recordCheckoutClass(plan, livePriced)
    } catch (err) {
      this.logger_?.warn?.(`[yango] could not record the checkout class: ${(err as Error).message}`)
    }
    return out
  }

  async canCalculate(_data: CreateShippingOptionDTO): Promise<boolean> {
    return true
  }

  // ── Live quote ─────────────────────────────────────────────────────────────

  async calculatePrice(
    optionData: CalculateShippingOptionPriceDTO["optionData"],
    _data: CalculateShippingOptionPriceDTO["data"],
    context: CalculateShippingOptionPriceDTO["context"]
  ): Promise<CalculatedShippingOptionPrice> {
    const plan = planCheckoutQuote(
      optionData as Record<string, unknown> | null | undefined,
      context as unknown as QuoteContext
    )
    if (plan.kind === "fallback") {
      return this.fallback_(plan.reason, plan.fee)
    }
    if (!this.client_) {
      return this.fallback_("no_token", plan.fee)
    }

    const cached = this.quoteCache_.get(plan.cacheKey)
    if (cached && cached.expiresAt > Date.now()) {
      return { calculated_amount: cached.price, is_calculated_price_tax_inclusive: false }
    }

    try {
      const res = await this.client_.checkPrice(plan.payload, {
        timeoutMs: CHECKOUT_QUOTE_TIMEOUT_MS,
        retry: false,
      })
      const raw = Number(res.price)
      if (!Number.isFinite(raw)) {
        return this.fallback_(`yango_error: non-numeric price ${JSON.stringify(res.price)}`, plan.fee)
      }
      const amount = applyMarkup(raw, plan.markupPercent)
      this.remember_(plan.cacheKey, amount)
      this.logger_?.info?.(
        `[yango] checkout quote ${plan.deliveryClass.taxi_class}${
          "cargo_type" in plan.deliveryClass ? `/${plan.deliveryClass.cargo_type}` : ""
        } ${(plan.totalGrams / 1000).toFixed(1)} kg: GHS ${raw} → GHS ${amount} (+${plan.markupPercent}%)`
      )
      return { calculated_amount: amount, is_calculated_price_tax_inclusive: false }
    } catch (err) {
      return this.fallback_(`yango_error: ${(err as Error).message}`, plan.fee)
    }
  }

  private fallback_(reason: string, fee: number): CalculatedShippingOptionPrice {
    // info, not warn: most reasons (no pin yet, quotes switched off) are
    // ordinary states of a checkout, not faults. The reason still lands in
    // the log so a run of fallbacks can be diagnosed.
    this.logger_?.info?.(`[yango] checkout quote fallback (${reason}) → GHS ${fee}`)
    return { calculated_amount: fee, is_calculated_price_tax_inclusive: false }
  }

  private remember_(key: string, price: number) {
    // The cache only ever grew (every distinct pin+weight key stayed for the
    // life of the process). Sweep expired entries once it is large — a
    // bounded, cheap pass, not a timer.
    if (this.quoteCache_.size >= QUOTE_CACHE_MAX_ENTRIES) {
      const now = Date.now()
      for (const [k, v] of this.quoteCache_) {
        if (v.expiresAt <= now) this.quoteCache_.delete(k)
      }
      if (this.quoteCache_.size >= QUOTE_CACHE_MAX_ENTRIES) {
        // Still full of LIVE entries (a burst of distinct carts): drop the
        // oldest-inserted half rather than let it grow without bound.
        let drop = Math.ceil(this.quoteCache_.size / 2)
        for (const k of this.quoteCache_.keys()) {
          if (drop-- <= 0) break
          this.quoteCache_.delete(k)
        }
      }
    }
    this.quoteCache_.set(key, { expiresAt: Date.now() + QUOTE_CACHE_TTL_MS, price })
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
  // (review 2026-09-04, H3). Now that the Yango option IS the checkout
  // option, every order's fulfillment goes through here — it must succeed
  // and must not book.
  //
  // Fulfillment creation and cancellation succeed as no-ops carrying a
  // marker so nothing downstream mistakes them for a booking.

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
    return { skipped: true, reason: "booking owned by order-ops" }
  }

  async createReturnFulfillment(): Promise<CreateFulfillmentResult> {
    // Returns are out of scope for MVP — see the plan.
    return { data: {}, labels: [] }
  }
}

export default YangoFulfillmentProviderService
