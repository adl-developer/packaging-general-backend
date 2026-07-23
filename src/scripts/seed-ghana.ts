import { MedusaContainer } from "@medusajs/framework"
import {
  ContainerRegistrationKeys,
  ModuleRegistrationName,
  Modules,
  ProductStatus,
} from "@medusajs/framework/utils"
import {
  addOrRemoveCampaignPromotionsWorkflow,
  createApiKeysWorkflow,
  createCampaignsWorkflow,
  createProductsWorkflow,
  createPromotionsWorkflow,
  createRegionsWorkflow,
  createSalesChannelsWorkflow,
  createShippingOptionsWorkflow,
  createStockLocationsWorkflow,
  createStoresWorkflow,
  createTaxRegionsWorkflow,
  linkSalesChannelsToApiKeyWorkflow,
  linkSalesChannelsToStockLocationWorkflow,
  updateStoresWorkflow,
} from "@medusajs/medusa/core-flows"

/**
 * Packaging General — Ghana commerce setup.
 *
 * Run with:  npx medusa exec ./src/scripts/seed-ghana.ts
 *
 * Idempotent-ish: re-running skips entities that already exist (sales channel,
 * store currency, region, tax region, publishable key, products by handle).
 *
 * Sets up: GHS currency, a sales channel + publishable API key (storefront key),
 * a Ghana region with Paystack enabled, a Ghana tax region (VAT + levies = 20%),
 * an Accra stock location + manual fulfillment + a standard delivery option,
 * and the hidden print-setup service product. The product catalog itself is
 * seeded separately by import-catalog.ts — run it after this script.
 *
 * NOTE on the tax rate: per the VAT Act 2025 (Act 1151), effective 1 Jan 2026,
 * VAT 15% + NHIL 2.5% + GETFund 2.5% are charged on the SAME base (no
 * cascading; COVID levy abolished) → a flat effective 20%. Seeded as a single
 * default rate. Registration threshold is GH¢750k — confirm the client is
 * VAT-registered before launch.
 */
export default async function seedGhana({
  container,
}: {
  container: MedusaContainer
}) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  const query = container.resolve(ContainerRegistrationKeys.QUERY)
  const link = container.resolve(ContainerRegistrationKeys.LINK)
  const fulfillmentModuleService = container.resolve(
    ModuleRegistrationName.FULFILLMENT
  )

  const SALES_CHANNEL_NAME = "Packaging General"
  const REGION_NAME = "Ghana"
  const COUNTRY = "gh"
  const CURRENCY = "ghs"
  const PAYSTACK_PROVIDER_ID = "pp_paystack"

  // ── Sales channel ────────────────────────────────────────────────────────
  let salesChannel: { id: string }
  const { data: existingChannels } = await query.graph({
    entity: "sales_channel",
    fields: ["id", "name"],
    filters: { name: SALES_CHANNEL_NAME },
  })
  if (existingChannels.length) {
    salesChannel = existingChannels[0]
    logger.info(`Sales channel "${SALES_CHANNEL_NAME}" already exists.`)
  } else {
    const { result } = await createSalesChannelsWorkflow(container).run({
      input: {
        salesChannelsData: [
          { name: SALES_CHANNEL_NAME, description: "Packaging General storefront" },
        ],
      },
    })
    salesChannel = result[0]
    logger.info(`Created sales channel "${SALES_CHANNEL_NAME}".`)
  }

  // ── Publishable API key (storefront uses this) ───────────────────────────
  // The key MUST be linked to our sales channel or the storefront sees no
  // products. Reuse a key already linked to our channel; otherwise reuse any
  // publishable key (or create one) and ensure the link.
  let publishableKeyId: string
  let publishableKeyToken: string | undefined
  const { data: existingKeys } = await query.graph({
    entity: "api_key",
    fields: ["id", "token", "type", "sales_channels.id"],
    filters: { type: "publishable" },
  })
  const keyLinkedToChannel = existingKeys.find((k) =>
    (k.sales_channels || []).some((sc) => sc?.id === salesChannel.id)
  )
  if (keyLinkedToChannel) {
    publishableKeyId = keyLinkedToChannel.id
    publishableKeyToken = keyLinkedToChannel.token
    logger.info("Publishable API key already linked to sales channel.")
  } else if (existingKeys.length) {
    publishableKeyId = existingKeys[0].id
    publishableKeyToken = existingKeys[0].token
    await linkSalesChannelsToApiKeyWorkflow(container).run({
      input: { id: publishableKeyId, add: [salesChannel.id] },
    })
    logger.info("Linked existing publishable API key → sales channel.")
  } else {
    const { result } = await createApiKeysWorkflow(container).run({
      input: {
        api_keys: [
          { title: "Storefront", type: "publishable", created_by: "seed-ghana" },
        ],
      },
    })
    publishableKeyId = result[0].id
    publishableKeyToken = result[0].token
    await linkSalesChannelsToApiKeyWorkflow(container).run({
      input: { id: publishableKeyId, add: [salesChannel.id] },
    })
    logger.info("Created publishable API key + linked to sales channel.")
  }

  // Ensure the key is linked ONLY to Packaging General. If it's also linked to
  // any other channel (e.g. Medusa's auto-created "Default Sales Channel"),
  // Medusa refuses `POST /store/carts` without an explicit sales_channel_id.
  const { data: keysForCleanup } = await query.graph({
    entity: "api_key",
    fields: ["id", "sales_channels.id"],
    filters: { id: publishableKeyId },
  })
  const extraChannelIds = (keysForCleanup[0]?.sales_channels ?? [])
    .map((sc) => sc?.id)
    .filter((id): id is string => !!id && id !== salesChannel.id)
  if (extraChannelIds.length) {
    await linkSalesChannelsToApiKeyWorkflow(container).run({
      input: { id: publishableKeyId, remove: extraChannelIds },
    })
    logger.info(
      `Unlinked ${extraChannelIds.length} extra sales channel(s) from publishable API key.`,
    )
  }

  // ── Store: GHS as default currency + default sales channel ───────────────
  const { data: stores } = await query.graph({
    entity: "store",
    fields: ["id"],
  })
  const supported_currencies = [{ currency_code: CURRENCY, is_default: true }]
  if (stores.length) {
    await updateStoresWorkflow(container).run({
      input: {
        selector: { id: stores[0].id },
        update: {
          supported_currencies,
          default_sales_channel_id: salesChannel.id,
        },
      },
    })
    logger.info("Updated store: GHS default currency + default sales channel.")
  } else {
    await createStoresWorkflow(container).run({
      input: {
        stores: [
          {
            name: "Packaging General",
            supported_currencies,
            default_sales_channel_id: salesChannel.id,
          },
        ],
      },
    })
    logger.info("Created store with GHS default currency.")
  }

  // ── Region: Ghana (GHS) with Paystack enabled ────────────────────────────
  let region: { id: string }
  const { data: existingRegions } = await query.graph({
    entity: "region",
    fields: ["id", "name"],
    filters: { name: REGION_NAME },
  })
  if (existingRegions.length) {
    region = existingRegions[0]
    logger.info(`Region "${REGION_NAME}" already exists.`)
  } else {
    const { result } = await createRegionsWorkflow(container).run({
      input: {
        regions: [
          {
            name: REGION_NAME,
            currency_code: CURRENCY,
            countries: [COUNTRY],
            payment_providers: [PAYSTACK_PROVIDER_ID],
          },
        ],
      },
    })
    region = result[0]
    logger.info(`Created region "${REGION_NAME}" with ${PAYSTACK_PROVIDER_ID}.`)
  }

  // ── Tax region: Ghana (VAT 15% + NHIL 2.5% + GETFund 2.5% = 20% flat) ────
  // Act 1151, effective 2026-01-01: same-base, no cascading, COVID levy gone.
  const { data: existingTaxRegions } = await query.graph({
    entity: "tax_region",
    fields: ["id", "country_code"],
    filters: { country_code: COUNTRY },
  })
  if (existingTaxRegions.length) {
    logger.info("Ghana tax region already exists.")
  } else {
    await createTaxRegionsWorkflow(container).run({
      input: [
        {
          country_code: COUNTRY,
          provider_id: "tp_system",
          default_tax_rate: {
            name: "Ghana VAT + Levies",
            code: "GH-VAT-LEVIES",
            rate: 20,
          },
        },
      ],
    })
    logger.info("Created Ghana tax region (default rate 20% — Act 1151).")
  }

  // ── Stock location: Accra ────────────────────────────────────────────────
  let stockLocation: { id: string }
  const { data: existingLocations } = await query.graph({
    entity: "stock_location",
    fields: ["id", "name"],
    filters: { name: "Accra Warehouse" },
  })
  if (existingLocations.length) {
    stockLocation = existingLocations[0]
    logger.info("Stock location already exists.")
  } else {
    const { result } = await createStockLocationsWorkflow(container).run({
      input: {
        locations: [
          {
            name: "Accra Warehouse",
            address: { city: "Accra", country_code: "GH", address_1: "" },
          },
        ],
      },
    })
    stockLocation = result[0]
    await link.create({
      [Modules.STOCK_LOCATION]: { stock_location_id: stockLocation.id },
      [Modules.FULFILLMENT]: { fulfillment_provider_id: "manual_manual" },
    })
    logger.info("Created Accra stock location + linked manual fulfillment.")
  }

  // ── Fulfillment set + service zone + shipping option ─────────────────────
  const { data: shippingProfiles } = await query.graph({
    entity: "shipping_profile",
    fields: ["id"],
  })
  const shippingProfile = shippingProfiles[0]

  const { data: existingFulfillmentSets } = await query.graph({
    entity: "fulfillment_set",
    fields: ["id", "name"],
    filters: { name: "Ghana Delivery" },
  })

  if (!existingFulfillmentSets.length && shippingProfile) {
    const fulfillmentSet = await fulfillmentModuleService.createFulfillmentSets({
      name: "Ghana Delivery",
      type: "shipping",
      service_zones: [
        {
          name: "Ghana",
          geo_zones: [{ country_code: COUNTRY, type: "country" }],
        },
      ],
    })

    await link.create({
      [Modules.STOCK_LOCATION]: { stock_location_id: stockLocation.id },
      [Modules.FULFILLMENT]: { fulfillment_set_id: fulfillmentSet.id },
    })

    // Two shipping options:
    //   1. Yango Delivery (calculated) — primary; quote comes from
    //      check-price live + markup, customers see "2–3 business days".
    //   2. Store Pickup (flat, GH₵0) — fallback / merchant-controlled.
    await createShippingOptionsWorkflow(container).run({
      input: [
        {
          name: "Yango Delivery",
          price_type: "calculated",
          provider_id: "yango_yango",
          service_zone_id: fulfillmentSet.service_zones[0].id,
          shipping_profile_id: shippingProfile.id,
          type: {
            label: "Scheduled",
            description: "Delivered by Yango within 2–3 business days.",
            code: "yango-scheduled",
          },
          data: { id: "yango-scheduled", service_code: "scheduled" },
          rules: [
            { attribute: "enabled_in_store", value: "true", operator: "eq" },
            { attribute: "is_return", value: "false", operator: "eq" },
          ],
        },
        {
          name: "Store Pickup",
          price_type: "flat",
          provider_id: "manual_manual",
          service_zone_id: fulfillmentSet.service_zones[0].id,
          shipping_profile_id: shippingProfile.id,
          type: {
            label: "Pickup",
            description: "Collect from our Accra warehouse.",
            code: "pickup",
          },
          prices: [
            { currency_code: CURRENCY, amount: 0 },
            { region_id: region.id, amount: 0 },
          ],
          rules: [
            { attribute: "enabled_in_store", value: "true", operator: "eq" },
            { attribute: "is_return", value: "false", operator: "eq" },
          ],
        },
      ],
    })
    logger.info("Created Ghana delivery + Yango (calculated) + Store Pickup (flat).")
  } else {
    logger.info("Fulfillment set already exists (or no shipping profile) — skipped.")
  }

  await linkSalesChannelsToStockLocationWorkflow(container).run({
    input: { id: stockLocation.id, add: [salesChannel.id] },
  })

  // ── Products ─────────────────────────────────────────────────────────────
  // The real catalog lives in import-catalog.ts (client product sheet) — run
  // it AFTER this script: npx medusa exec ./src/scripts/import-catalog.ts
  // This seed only keeps the hidden print-setup service product below.

  const MODEL_VERSION = 2

  const PRINTING = [
    {
      value: "No Printing",
      description: "Plain packaging",
      per_unit: 0,
      setup_fee: 0,
      sku: "np",
    },
    {
      value: "1-Color Print",
      description: "Single color logo/text",
      per_unit: 0.5,
      setup_fee: 500,
      sku: "1c",
    },
    {
      value: "2-Color Print",
      description: "Two color printing",
      per_unit: 0.8,
      setup_fee: 750,
      sku: "2c",
    },
  ]

  /* Removed 2026-07-21: sample Figma products (Standard Shipping Carton,
     Premium Mailer Box, Folding Carton, Export/Agro Box) and the cross-sell
     accessories are no longer seeded here — import-catalog.ts owns the
     catalog (and deletes any lingering samples). */
  // ── Printing setup fee (hidden service product) ──────────────────────────
  // One-time plate/setup charge for printed orders. The storefront adds the
  // matching variant as a separate qty-1 line when a printed option is chosen.
  // metadata.service hides it from browse; discountable:false keeps promo
  // codes off the fee; manage_inventory:false — it's a service, not stock.
  const SETUP_HANDLE = "print-setup"
  const { data: existingSetup } = await query.graph({
    entity: "product",
    fields: ["id", "handle"],
    filters: { handle: SETUP_HANDLE },
  })
  if (existingSetup.length) {
    logger.info("Printing setup fee product already exists — skipping.")
  } else {
    const printedOptions = PRINTING.filter((pr) => pr.setup_fee > 0)
    await createProductsWorkflow(container).run({
      input: {
        products: [
          {
            title: "Printing Setup Fee",
            handle: SETUP_HANDLE,
            description:
              "One-time plate/setup charge for printed packaging orders. Added automatically when you choose a printed option.",
            status: ProductStatus.PUBLISHED,
            discountable: false,
            shipping_profile_id: shippingProfile?.id,
            weight: 0,
            metadata: { service: true, model_version: MODEL_VERSION },
            options: [
              { title: "Printing", values: printedOptions.map((pr) => pr.value) },
            ],
            variants: printedOptions.map((pr) => ({
              title: `${pr.value} Setup`,
              sku: `${SETUP_HANDLE}-${pr.sku}`,
              options: { Printing: pr.value },
              manage_inventory: false,
              prices: [{ currency_code: CURRENCY, amount: pr.setup_fee }],
            })),
            sales_channels: [{ id: salesChannel.id }],
          },
        ],
      },
    })
    logger.info(
      `Created hidden "${SETUP_HANDLE}" service product (${printedOptions
        .map((pr) => `${pr.value} GH₵${pr.setup_fee}`)
        .join(", ")}).`
    )
  }

  // ── Promotion: PGEASTER10 (10% off the order) ────────────────────────────
  // Backs the storefront promo bar, the cart promo box, and the checkout
  // discount field. Code-triggered (not automatic).
  const PROMO_CODE = "PGEASTER10"
  const CAMPAIGN_NAME = "Easter"
  const CAMPAIGN_IDENTIFIER = "easter"

  // Ensure the "Easter" campaign exists. It is a PURE LABEL — no budget and no
  // start/end dates — so it never caps usage or expires the promo. Its name is
  // surfaced by GET /store/active-promotion so the storefront promo bar can read
  // "…for all Easter orders" instead of a generic line.
  const { data: existingCampaigns } = await query.graph({
    entity: "campaign",
    fields: ["id", "campaign_identifier"],
    filters: { campaign_identifier: CAMPAIGN_IDENTIFIER },
  })
  let campaignId = existingCampaigns[0]?.id
  if (!campaignId) {
    const { result } = await createCampaignsWorkflow(container).run({
      input: {
        campaignsData: [
          {
            name: CAMPAIGN_NAME,
            campaign_identifier: CAMPAIGN_IDENTIFIER,
            description: "Easter season promotion",
          },
        ],
      },
    })
    campaignId = result[0].id
    logger.info(`Created campaign "${CAMPAIGN_NAME}".`)
  }

  const { data: existingPromos } = await query.graph({
    entity: "promotion",
    fields: ["id", "code", "campaign_id"],
    filters: { code: PROMO_CODE },
  })
  if (existingPromos.length) {
    // Promo already exists — just make sure it's linked to the Easter campaign.
    const promo = existingPromos[0]
    if (promo.campaign_id === campaignId) {
      logger.info(`Promotion ${PROMO_CODE} already linked to "${CAMPAIGN_NAME}" — skipping.`)
    } else {
      await addOrRemoveCampaignPromotionsWorkflow(container).run({
        input: { id: campaignId, add: [promo.id] },
      })
      logger.info(`Linked existing promotion ${PROMO_CODE} to campaign "${CAMPAIGN_NAME}".`)
    }
  } else {
    await createPromotionsWorkflow(container).run({
      input: {
        promotionsData: [
          {
            code: PROMO_CODE,
            type: "standard",
            status: "active",
            is_automatic: false,
            campaign_id: campaignId,
            application_method: {
              type: "percentage",
              target_type: "order",
              allocation: "across",
              value: 10,
              currency_code: CURRENCY,
            },
          },
        ],
      },
    })
    logger.info(`Created promotion ${PROMO_CODE} (10% off order, active) in campaign "${CAMPAIGN_NAME}".`)
  }

  logger.info("✅ Ghana seed complete.")
  if (publishableKeyToken) {
    logger.info(
      `Storefront publishable key: ${publishableKeyToken}\n` +
        "  → set this as NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY in the storefront."
    )
  }
}
