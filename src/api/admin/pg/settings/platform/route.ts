import type {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import {
  updateStoresWorkflow,
  updateTaxRatesWorkflow,
} from "@medusajs/medusa/core-flows"
import {
  STOREFRONT_CACHE_TAGS,
  notifyStorefrontRevalidate,
} from "../../../../../utils/storefront-revalidate"
import { resolveActorRole } from "../../helpers"
import { roleAtLeast } from "../../roles"
import {
  effectiveRate,
  readLevies,
  reconcile,
  validateLevies,
  type Levies,
} from "../levies"
import {
  PLATFORM_FEE_KEY,
  readPlatformFee,
  validatePlatformFee,
  type PlatformFee,
} from "../platform-fee"
import {
  DELIVERY_QUOTE_KEY,
  readDeliveryQuote,
  validateDeliveryQuote,
  type DeliveryQuoteConfig,
} from "../delivery-quote"
import {
  DELIVERY_AREA_KEY,
  readDeliveryArea,
  validateDeliveryArea,
  type DeliveryAreaConfig,
} from "../delivery-area"
import {
  FULFILLMENT_METHODS_KEY,
  readFulfillmentMethods,
  validateFulfillmentMethods,
  type FulfillmentMethodsConfig,
} from "../fulfillment-methods"
import { syncYangoShippingOptionDataSafely } from "../../../../../utils/yango-option-sync"

const COUNTRY = "gh"

/** A tax region's rates come back as `Maybe<TaxRate>[]` (nullable members), so
 *  they are narrowed once here rather than cast at each call site. The default
 *  rate is the one Medusa applies with no rule match — that is the rate every
 *  Ghana order is charged. */
type RegionTaxRate = {
  id: string
  name?: string | null
  code?: string | null
  rate?: number | null
  is_default?: boolean | null
  metadata?: Record<string, unknown> | null
}

function pickDefaultRate(rates: unknown): RegionTaxRate | undefined {
  const list = (Array.isArray(rates) ? rates : []).filter(
    (r): r is RegionTaxRate => !!r && typeof r === "object" && "id" in r
  )
  return list.find((r) => r.is_default) ?? list[0]
}

/**
 * Platform Settings — the Ghana tax configuration behind Settings → Platform.
 *
 * ⚠ Only the LEVIES are writable here, and they write to ONE place: the
 * default tax rate of the Ghana tax region. See `../levies.ts` for why three
 * configurable levies map onto a single Medusa rate.
 *
 * ⚠ The PLATFORM FEE is also writable here, and it lives somewhere completely
 * different: `store.metadata`, not the tax rate. That is not an inconsistency
 * to tidy up — a tax rate is a rate Medusa charges, and the platform fee is
 * not a rate at all, it is a line item we add to the cart. See
 * `../platform-fee.ts`. The two are saved by the same request because they are
 * the same screen and an operator thinks of them as one settings form.
 *
 * Currency and delivery fees are still returned READ-ONLY, and the portal no
 * longer renders them (client, 2026-08-10) — but they stay in the response
 * because they are what makes the read-only-ness verifiable:
 *   - Currency is a property of the region and of every stored price. Changing
 *     it here would relabel prices without converting them.
 *   - Shipping option prices carry region and currency rules that deserve
 *     Medusa's own editor. The existing dashboard extension
 *     (`src/admin/routes/settings/platform/page.tsx`) made the same call.
 */
export async function GET(
  req: AuthenticatedMedusaRequest,
  res: MedusaResponse
) {
  const query = req.scope.resolve(ContainerRegistrationKeys.QUERY)

  const { data: regions } = await query.graph({
    entity: "tax_region",
    fields: [
      "id",
      "country_code",
      "tax_rates.id",
      "tax_rates.name",
      "tax_rates.code",
      "tax_rates.rate",
      "tax_rates.is_default",
      "tax_rates.metadata",
    ],
    filters: { country_code: COUNTRY },
  })

  const region = regions[0]
  const rate = pickDefaultRate(region?.tax_rates)

  if (!region || !rate) {
    res.status(503).json({
      message:
        "No Ghana tax region is configured. Run the Ghana seed before editing tax settings.",
    })
    return
  }

  const levies = readLevies(
    (rate.metadata as Record<string, unknown> | null) ?? null
  )
  const chargedRate = Number(rate.rate ?? 0)

  const [{ data: shippingOptions }, { data: stores }] = await Promise.all([
    query.graph({
      entity: "shipping_option",
      fields: ["id", "name", "price_type"],
    }),
    query.graph({ entity: "store", fields: ["id", "metadata"] }),
  ])

  res.json({
    currency_code: "GHS",
    tax_rate: {
      id: rate.id,
      name: rate.name ?? null,
      code: rate.code ?? null,
      /** What Medusa actually charges today. */
      charged_rate: chargedRate,
    },
    levies,
    effective_rate: effectiveRate(levies),
    /** `{ ok: false }` when the split would itemise to something other than
     *  the rate being charged — see `reconcile`. */
    reconciliation: reconcile(chargedRate, levies),
    /** Percentage + flat amount added to every cart as a line item. Zero on a
     *  store that has never set one, which is also "charge nothing". */
    platform_fee: readPlatformFee(
      (stores[0]?.metadata as Record<string, unknown> | null) ?? null
    ),
    /** What checkout charges for delivery: Yango's live quote + markup, or
     *  the fallback fee. Copied onto the Yango shipping option on save. */
    delivery_quote: readDeliveryQuote(
      (stores[0]?.metadata as Record<string, unknown> | null) ?? null
    ),
    /** Home delivery limited to Greater Accra (ON unless saved off). */
    delivery_area: readDeliveryArea(
      (stores[0]?.metadata as Record<string, unknown> | null) ?? null
    ),
    /** Checkout's pickup / delivery switches (both ON unless saved off). */
    fulfillment_methods: readFulfillmentMethods(
      (stores[0]?.metadata as Record<string, unknown> | null) ?? null
    ),
    shipping_options: shippingOptions.map(
      (o: { id: string; name?: string; price_type?: string }) => ({
        id: o.id,
        name: o.name ?? "",
        price_type: o.price_type ?? "flat",
      })
    ),
  })
}

/** Write the three levies (their SUM becomes the charged rate, and the split is
 *  stored beside it so invoices itemise exactly what was charged) and, if the
 *  body carries one, the platform fee.
 *
 *  ⚠ `platform_fee` is OPTIONAL and absence means "leave it alone", not "set it
 *  to zero". A caller that only knows about levies — an older admin build, or
 *  this route's own history — must not silently switch the fee off. */
export async function POST(
  req: AuthenticatedMedusaRequest,
  res: MedusaResponse
) {
  const { role } = await resolveActorRole(req)
  if (!roleAtLeast(role, "admin")) {
    res
      .status(403)
      .json({ message: "Only an admin can change tax settings." })
    return
  }

  const body = req.body as Partial<Levies> & {
    platform_fee?: Partial<PlatformFee>
    delivery_quote?: Partial<DeliveryQuoteConfig>
    delivery_area?: Partial<DeliveryAreaConfig>
    fulfillment_methods?: Partial<FulfillmentMethodsConfig>
  }
  const errors = validateLevies(body)
  if (errors.length) {
    res.status(400).json({ message: errors[0].message, errors })
    return
  }
  const levies: Levies = {
    vat: body.vat as number,
    nhil: body.nhil as number,
    getfund: body.getfund as number,
  }

  const wantsFeeWrite = body.platform_fee !== undefined
  let platformFee: PlatformFee | null = null
  if (wantsFeeWrite) {
    const feeErrors = validatePlatformFee(body.platform_fee ?? {})
    if (feeErrors.length) {
      res.status(400).json({ message: feeErrors[0].message, errors: feeErrors })
      return
    }
    platformFee = {
      percent: body.platform_fee!.percent as number,
      fixed: body.platform_fee!.fixed as number,
    }
  }

  // Same optional-means-untouched rule as the fee: an older portal build
  // that sends no delivery_quote leaves the stored one alone.
  const wantsQuoteWrite = body.delivery_quote !== undefined
  let deliveryQuote: DeliveryQuoteConfig | null = null
  if (wantsQuoteWrite) {
    const quoteErrors = validateDeliveryQuote(body.delivery_quote)
    if (quoteErrors.length) {
      res.status(400).json({ message: quoteErrors[0].message, errors: quoteErrors })
      return
    }
    const q = body.delivery_quote as DeliveryQuoteConfig
    deliveryQuote = {
      enabled: q.enabled,
      markup_percent: q.markup_percent,
      fallback_fee: q.fallback_fee,
      courier_max_kg: q.courier_max_kg,
      cargo_s_max_kg: q.cargo_s_max_kg,
      cargo_m_max_kg: q.cargo_m_max_kg,
    }
  }

  // Same optional-means-untouched rule again.
  let deliveryArea: DeliveryAreaConfig | null = null
  if (body.delivery_area !== undefined) {
    const areaErrors = validateDeliveryArea(body.delivery_area)
    if (areaErrors.length) {
      res.status(400).json({ message: areaErrors[0].message, errors: areaErrors })
      return
    }
    deliveryArea = { accra_only: body.delivery_area!.accra_only as boolean }
  }

  // And again. Both off is allowed: it pauses checkout (client, 2026-10-12).
  let fulfillmentMethods: FulfillmentMethodsConfig | null = null
  if (body.fulfillment_methods !== undefined) {
    const methodErrors = validateFulfillmentMethods(body.fulfillment_methods)
    if (methodErrors.length) {
      res.status(400).json({ message: methodErrors[0].message, errors: methodErrors })
      return
    }
    fulfillmentMethods = {
      pickup: body.fulfillment_methods!.pickup as boolean,
      delivery: body.fulfillment_methods!.delivery as boolean,
    }
  }

  const query = req.scope.resolve(ContainerRegistrationKeys.QUERY)
  const { data: regions } = await query.graph({
    entity: "tax_region",
    fields: ["id", "tax_rates.id", "tax_rates.is_default", "tax_rates.metadata"],
    filters: { country_code: COUNTRY },
  })
  const rate = pickDefaultRate(regions[0]?.tax_rates)
  if (!rate) {
    res.status(503).json({
      message:
        "No Ghana tax region is configured. Run the Ghana seed before editing tax settings.",
    })
    return
  }

  // ⚠ The rate and the split are written in ONE update. They are two halves of
  // the same fact — the amount charged and how it is itemised — and a write
  // that landed one without the other would produce invoices that don't foot
  // to the charge.
  await updateTaxRatesWorkflow(req.scope).run({
    input: {
      selector: { id: rate.id },
      update: {
        rate: effectiveRate(levies),
        metadata: {
          ...((rate.metadata as Record<string, unknown> | null) ?? {}),
          levies,
        },
      },
    },
  })

  // The fee is a SEPARATE write to a separate entity, and deliberately runs
  // second. The two are not one transaction and cannot be made one — they are
  // different modules — so the order decides which half survives a failure
  // between them. Levies first: they are what customers are charged today, and
  // a fee that failed to save leaves the store charging LESS than intended,
  // never more.
  if (platformFee || deliveryQuote || deliveryArea || fulfillmentMethods) {
    const { data: stores } = await query.graph({
      entity: "store",
      fields: ["id", "metadata"],
    })
    const store = stores[0]
    if (!store) {
      res.status(503).json({
        message:
          "No store is configured, so the platform fee has nowhere to be saved.",
      })
      return
    }
    // The fee and the delivery-quote config are both store metadata, so they
    // land in ONE update — the screen saves them with one button.
    await updateStoresWorkflow(req.scope).run({
      input: {
        selector: { id: store.id },
        update: {
          metadata: {
            ...((store.metadata as Record<string, unknown> | null) ?? {}),
            ...(platformFee ? { [PLATFORM_FEE_KEY]: platformFee } : {}),
            ...(deliveryQuote ? { [DELIVERY_QUOTE_KEY]: deliveryQuote } : {}),
            ...(deliveryArea ? { [DELIVERY_AREA_KEY]: deliveryArea } : {}),
            ...(fulfillmentMethods
              ? { [FULFILLMENT_METHODS_KEY]: fulfillmentMethods }
              : {}),
          },
        },
      },
    })
    // The provider reads the Yango shipping option's data, not the store —
    // copy the new config there. Never fails the save (logged instead).
    if (deliveryQuote) await syncYangoShippingOptionDataSafely(req.scope)
  }

  // The promo banner and site content the storefronts cache may have moved —
  // never throws, never blocks the save.
  await notifyStorefrontRevalidate([
    STOREFRONT_CACHE_TAGS.promotions,
    STOREFRONT_CACHE_TAGS.siteContent,
  ])

  res.json({
    levies,
    effective_rate: effectiveRate(levies),
    ...(platformFee ? { platform_fee: platformFee } : {}),
    ...(deliveryQuote ? { delivery_quote: deliveryQuote } : {}),
    ...(deliveryArea ? { delivery_area: deliveryArea } : {}),
    ...(fulfillmentMethods ? { fulfillment_methods: fulfillmentMethods } : {}),
  })
}
