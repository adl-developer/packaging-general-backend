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
  createInventoryLevelsWorkflow,
  createProductCategoriesWorkflow,
  createProductsWorkflow,
  createPromotionsWorkflow,
  createRegionsWorkflow,
  createSalesChannelsWorkflow,
  createShippingOptionsWorkflow,
  createStockLocationsWorkflow,
  createStoresWorkflow,
  createTaxRegionsWorkflow,
  deleteProductsWorkflow,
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
 * an Accra stock location + manual fulfillment + a standard delivery option, and
 * 4 sample packaging products (from design-reference/browse.md).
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

  // ── Packaging products — ENRICHED model (model_version 2) ────────────────
  // Variants = Size × Material × Printing (18 per carton). Per-unit price =
  // sizeBase × materialMultiplier + printingPerUnit. Quantity-tier discounts
  // are NATIVE Medusa prices (min_quantity); the pricing module picks the
  // LOWEST matching amount, so open-ended min-only tiers give correct volume
  // pricing and quantity-less contexts (browse) see the base price.
  // One-time printing SETUP fees can't live on a unit price — they're a hidden
  // service product (`print-setup`, metadata.service) the storefront adds as
  // its own line item. Materials/printing/tier descriptors are mirrored into
  // product metadata so the customizer can render them without admin access.
  //
  // ⚠ PLACEHOLDER PRICING: size bases were inferred from the Figma; the Double
  // Wall ×1.25 multiplier and tier discounts (-5/-10/-15%) are placeholders —
  // adjust to real price-list values before launch. Printing fees are from the
  // Figma (GH₵500 + 0.50/unit, GH₵750 + 0.80/unit).
  //
  // Migration: products whose metadata.model_version < 2 (the original
  // size-only seed) are DELETED and recreated. Order lines snapshot their
  // data so history is unaffected; open TEST carts referencing old variants
  // become stale — clear them.

  const MODEL_VERSION = 2
  const round2 = (n: number) => Math.round(n * 100) / 100

  /** Shared size dimensions (mm) — same across all current products. */
  const SIZE_DIMS: Record<string, { length: number; width: number; height: number }> = {
    Small: { length: 300, width: 200, height: 150 },
    Medium: { length: 400, width: 300, height: 200 },
    Large: { length: 500, width: 400, height: 300 },
  }

  const MATERIALS = [
    {
      value: "Kraft Single Wall",
      description: "Standard brown kraft paper, 125gsm",
      multiplier: 1,
      sku: "sw",
    },
    {
      value: "Kraft Double Wall",
      description: "Extra strength for heavy goods, 200gsm",
      multiplier: 1.25,
      sku: "dw",
    },
  ]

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

  /** Volume tiers — applied per variant as native min_quantity prices. */
  const TIERS = [
    { min_quantity: 200, label: "Bulk discount", discount_pct: 5 },
    { min_quantity: 500, label: "Volume discount", discount_pct: 10 },
    { min_quantity: 1000, label: "Best pricing", discount_pct: 15 },
  ]

  const PRODUCTS = [
    {
      title: "Standard Shipping Carton",
      handle: "shipping-carton",
      category: "Shipping Cartons",
      description: "Durable single-wall carton for general shipping needs.",
      moq: 50,
      sizes: [
        ["Small", 3.5],
        ["Medium", 4.2],
        ["Large", 5.1],
      ] as [string, number][],
      features: ["3 sizes available", "3 print options", "Durable single-wall"],
    },
    {
      title: "Premium Mailer Box",
      handle: "mailer-box",
      category: "Mailer Boxes",
      description: "Custom-designed mailer box for e-commerce brands.",
      moq: 50,
      sizes: [
        ["Small", 4.2],
        ["Medium", 5.0],
        ["Large", 6.4],
      ] as [string, number][],
      features: ["3 sizes available", "3 print options", "E-commerce ready"],
    },
    {
      title: "Folding Carton (FMCG)",
      handle: "folding-carton",
      category: "Folding Cartons",
      description: "Retail-ready folding carton for fast-moving consumer goods.",
      moq: 100,
      sizes: [
        ["Small", 2.8],
        ["Medium", 3.4],
        ["Large", 4.1],
      ] as [string, number][],
      features: ["3 sizes available", "3 print options", "Retail-ready finish"],
    },
    {
      title: "Export / Agro Box",
      handle: "export-agro-box",
      category: "Export & Agro",
      description: "Heavy-duty box built for export and agricultural produce.",
      moq: 50,
      sizes: [
        ["Small", 6.5],
        ["Medium", 7.8],
        ["Large", 9.2],
      ] as [string, number][],
      features: ["3 sizes available", "3 print options", "Heavy-duty export grade"],
    },
  ]

  // Idempotent category resolution (works on partially-seeded DBs too).
  const ensureCategory = async (name: string): Promise<string> => {
    const { data: existing } = await query.graph({
      entity: "product_category",
      fields: ["id", "name"],
      filters: { name },
    })
    if (existing.length) return existing[0].id
    const { result } = await createProductCategoriesWorkflow(container).run({
      input: { product_categories: [{ name, is_active: true }] },
    })
    return result[0].id
  }

  const { data: existingProducts } = await query.graph({
    entity: "product",
    fields: ["id", "handle", "metadata"],
    filters: { handle: PRODUCTS.map((p) => p.handle) },
  })

  // Delete products built on the old size-only model so they're recreated.
  const outdated = existingProducts.filter(
    (p) =>
      Number((p.metadata as Record<string, unknown> | null)?.model_version ?? 1) <
      MODEL_VERSION
  )
  if (outdated.length) {
    await deleteProductsWorkflow(container).run({
      input: { ids: outdated.map((p) => p.id) },
    })
    logger.info(
      `Deleted ${outdated.length} outdated product(s) (model_version < ${MODEL_VERSION}) — recreating with Size × Material × Printing variants.`
    )
  }
  const upToDate = new Set(
    existingProducts
      .filter((p) => !outdated.some((o) => o.id === p.id))
      .map((p) => p.handle)
  )
  const productsToCreate = PRODUCTS.filter((p) => !upToDate.has(p.handle))

  if (!productsToCreate.length) {
    logger.info("Packaging products already on the enriched model — skipping.")
  } else {
    const categoryByName = new Map<string, string>()
    for (const name of new Set(productsToCreate.map((p) => p.category))) {
      categoryByName.set(name, await ensureCategory(name))
    }

    const cartonSkus: string[] = []

    await createProductsWorkflow(container).run({
      input: {
        products: productsToCreate.map((p) => ({
          title: p.title,
          handle: p.handle,
          description: p.description,
          status: ProductStatus.PUBLISHED,
          category_ids: [categoryByName.get(p.category)!],
          shipping_profile_id: shippingProfile?.id,
          weight: 400,
          metadata: {
            moq: p.moq,
            starts_at: p.sizes[0][1],
            print_options: PRINTING.length,
            features: p.features,
            model_version: MODEL_VERSION,
            materials: MATERIALS.map(({ value, description }) => ({
              value,
              description,
            })),
            printing: PRINTING.map(({ value, description, per_unit, setup_fee }) => ({
              value,
              description,
              per_unit,
              setup_fee,
            })),
            tiers: [
              { min_quantity: p.moq, label: "Base pricing", discount_pct: 0 },
              ...TIERS,
            ],
          },
          options: [
            { title: "Size", values: p.sizes.map(([s]) => s) },
            { title: "Material", values: MATERIALS.map((m) => m.value) },
            { title: "Printing", values: PRINTING.map((pr) => pr.value) },
          ],
          variants: p.sizes.flatMap(([size, sizeBase]) =>
            MATERIALS.flatMap((mat) =>
              PRINTING.map((print) => {
                const dims = SIZE_DIMS[size]
                const unit = round2(sizeBase * mat.multiplier + print.per_unit)
                const sku = `${p.handle}-${size.toLowerCase()}-${mat.sku}-${print.sku}`
                cartonSkus.push(sku)
                return {
                  title: `${size} / ${mat.value} / ${print.value}`,
                  sku,
                  options: { Size: size, Material: mat.value, Printing: print.value },
                  prices: [
                    { currency_code: CURRENCY, amount: unit },
                    ...TIERS.map((t) => ({
                      currency_code: CURRENCY,
                      amount: round2(unit * (1 - t.discount_pct / 100)),
                      min_quantity: t.min_quantity,
                    })),
                  ],
                  ...(dims && {
                    length: dims.length,
                    width: dims.width,
                    height: dims.height,
                  }),
                }
              })
            )
          ),
          sales_channels: [{ id: salesChannel.id }],
        })),
      },
    })
    logger.info(
      `Created ${productsToCreate.length} packaging product(s) — ${
        PRODUCTS[0].sizes.length * MATERIALS.length * PRINTING.length
      } variants each, with native quantity-tier prices.`
    )

    // Inventory levels for just the new carton variants (by SKU).
    const { data: cartonItems } = await query.graph({
      entity: "inventory_item",
      fields: ["id", "sku"],
      filters: { sku: cartonSkus },
    })
    if (cartonItems.length) {
      await createInventoryLevelsWorkflow(container).run({
        input: {
          inventory_levels: cartonItems.map((item) => ({
            location_id: stockLocation.id,
            inventory_item_id: item.id,
            stocked_quantity: 1000000,
          })),
        },
      })
      logger.info(`Seeded inventory for ${cartonItems.length} carton variants.`)
    }
  }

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

  // ── Cross-sell accessories (cart "people also order" items) ──────────────
  // Separate idempotent block: the carton block above is skipped on re-runs
  // against an already-seeded DB, so accessories get their own existence check.
  // Prices/copy match the storefront cart cross-sell cards.
  const ACCESSORIES = [
    {
      title: "Packaging Tape - Brown",
      handle: "packaging-tape-brown",
      description: "Heavy-duty 48mm × 66m brown packaging tape",
      price: 12.5,
    },
    {
      title: "Packaging Tape - Clear",
      handle: "packaging-tape-clear",
      description: "Heavy-duty 48mm × 66m clear packaging tape",
      price: 15.0,
    },
    {
      title: "Bubble Wrap",
      handle: "bubble-wrap",
      description: "Protective bubble wrap, 50cm × 10m roll",
      price: 22.0,
    },
  ]

  const { data: existingAccessories } = await query.graph({
    entity: "product",
    fields: ["id", "handle"],
    filters: { handle: ACCESSORIES.map((a) => a.handle) },
  })
  const missingAccessories = ACCESSORIES.filter(
    (a) => !existingAccessories.some((p) => p.handle === a.handle)
  )

  if (!missingAccessories.length) {
    logger.info("Cross-sell accessories already seeded — skipping.")
  } else {
    // Idempotent "Accessories" category.
    let accessoriesCategoryId: string
    const { data: existingCategories } = await query.graph({
      entity: "product_category",
      fields: ["id", "name"],
      filters: { name: "Accessories" },
    })
    if (existingCategories.length) {
      accessoriesCategoryId = existingCategories[0].id
    } else {
      const { result: cats } = await createProductCategoriesWorkflow(
        container
      ).run({
        input: {
          product_categories: [{ name: "Accessories", is_active: true }],
        },
      })
      accessoriesCategoryId = cats[0].id
    }

    await createProductsWorkflow(container).run({
      input: {
        products: missingAccessories.map((a) => ({
          title: a.title,
          handle: a.handle,
          description: a.description,
          status: ProductStatus.PUBLISHED,
          category_ids: [accessoriesCategoryId],
          shipping_profile_id: shippingProfile?.id,
          weight: 200,
          metadata: {
            cross_sell: true,
            unit_label: "per roll",
            moq: 1,
            starts_at: a.price,
            features: ["Sold per roll", "Ships with your order"],
          },
          options: [{ title: "Unit", values: ["Roll"] }],
          variants: [
            {
              title: "Roll",
              sku: a.handle,
              options: { Unit: "Roll" },
              prices: [{ currency_code: CURRENCY, amount: a.price }],
            },
          ],
          sales_channels: [{ id: salesChannel.id }],
        })),
      },
    })

    // Inventory levels for just the new accessory items (by SKU).
    const { data: accessoryItems } = await query.graph({
      entity: "inventory_item",
      fields: ["id", "sku"],
      filters: { sku: missingAccessories.map((a) => a.handle) },
    })
    if (accessoryItems.length) {
      await createInventoryLevelsWorkflow(container).run({
        input: {
          inventory_levels: accessoryItems.map((item) => ({
            location_id: stockLocation.id,
            inventory_item_id: item.id,
            stocked_quantity: 1000000,
          })),
        },
      })
    }
    logger.info(
      `Created ${missingAccessories.length} cross-sell accessory product(s) + inventory.`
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
