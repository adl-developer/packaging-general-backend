import { MedusaContainer } from "@medusajs/framework"
import {
  ContainerRegistrationKeys,
  ModuleRegistrationName,
  Modules,
  ProductStatus,
} from "@medusajs/framework/utils"
import {
  createApiKeysWorkflow,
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
 * a Ghana region with Paystack enabled, a Ghana tax region (VAT + levies ≈ 21.9%),
 * an Accra stock location + manual fulfillment + a standard delivery option, and
 * 4 sample packaging products (from design-reference/browse.md).
 *
 * NOTE on the tax rate: Ghana levies (VAT 15% + NHIL 2.5% + GETFund 2.5% +
 * COVID 1%) cascade to an effective ~21.9%. We seed a single flat default rate
 * as an approximation — refine with your accountant / split into rates later.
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

  // ── Tax region: Ghana (VAT + levies ≈ 21.9%) ─────────────────────────────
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
            rate: 21.9,
          },
        },
      ],
    })
    logger.info("Created Ghana tax region (default rate 21.9%).")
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

    await createShippingOptionsWorkflow(container).run({
      input: [
        {
          name: "Standard Delivery",
          price_type: "flat",
          provider_id: "manual_manual",
          service_zone_id: fulfillmentSet.service_zones[0].id,
          shipping_profile_id: shippingProfile.id,
          type: {
            label: "Standard",
            description: "Delivery within Ghana, 2–4 business days.",
            code: "standard",
          },
          prices: [
            { currency_code: CURRENCY, amount: 30 },
            { region_id: region.id, amount: 30 },
          ],
          rules: [
            { attribute: "enabled_in_store", value: "true", operator: "eq" },
            { attribute: "is_return", value: "false", operator: "eq" },
          ],
        },
      ],
    })
    logger.info("Created Ghana delivery + standard shipping option (GH₵30).")
  } else {
    logger.info("Fulfillment set already exists (or no shipping profile) — skipped.")
  }

  await linkSalesChannelsToStockLocationWorkflow(container).run({
    input: { id: stockLocation.id, add: [salesChannel.id] },
  })

  // ── Sample packaging products (from design-reference/browse.md) ──────────
  // MOQ + print options live in product metadata (Medusa has no native MOQ).
  // Prices in GHS major units. Sizes modeled as a real option; "starts at" =
  // the smallest variant price. Per-variant dimensions (mm) drive the detail
  // page's box diagram. Products 3 & 4 prices are inferred (below-fold in the
  // Figma) — adjust to real values.

  /** Shared size dimensions (mm) — same across all current products. */
  const SIZE_DIMS: Record<string, { length: number; width: number; height: number }> = {
    Small: { length: 300, width: 200, height: 150 },
    Medium: { length: 400, width: 300, height: 200 },
    Large: { length: 500, width: 400, height: 300 },
  }
  const PRODUCTS = [
    {
      title: "Standard Shipping Carton",
      handle: "shipping-carton",
      category: "Shipping Cartons",
      description: "Durable single-wall carton for general shipping needs.",
      sizes: [
        ["Small", 3.5],
        ["Medium", 4.2],
        ["Large", 5.1],
      ] as [string, number][],
      metadata: {
        moq: 50,
        starts_at: 3.5,
        print_options: 3,
        features: ["3 sizes available", "3 print options", "Durable single-wall"],
      },
    },
    {
      title: "Premium Mailer Box",
      handle: "mailer-box",
      category: "Mailer Boxes",
      description: "Custom-designed mailer box for e-commerce brands.",
      sizes: [
        ["Small", 4.2],
        ["Medium", 5.0],
        ["Large", 6.4],
      ] as [string, number][],
      metadata: {
        moq: 50,
        starts_at: 4.2,
        print_options: 2,
        features: ["3 sizes available", "2 print options", "E-commerce ready"],
      },
    },
    {
      title: "Folding Carton (FMCG)",
      handle: "folding-carton",
      category: "Folding Cartons",
      description: "Retail-ready folding carton for fast-moving consumer goods.",
      sizes: [
        ["Small", 2.8],
        ["Medium", 3.4],
        ["Large", 4.1],
      ] as [string, number][],
      metadata: {
        moq: 100,
        starts_at: 2.8,
        print_options: 4,
        features: ["3 sizes available", "4 print options", "Retail-ready finish"],
      },
    },
    {
      title: "Export / Agro Box",
      handle: "export-agro-box",
      category: "Export & Agro",
      description: "Heavy-duty box built for export and agricultural produce.",
      sizes: [
        ["Small", 6.5],
        ["Medium", 7.8],
        ["Large", 9.2],
      ] as [string, number][],
      metadata: {
        moq: 50,
        starts_at: 6.5,
        print_options: 2,
        features: ["3 sizes available", "2 print options", "Heavy-duty export grade"],
      },
    },
  ]

  const { data: existingProducts } = await query.graph({
    entity: "product",
    fields: ["id", "handle"],
    filters: { handle: PRODUCTS.map((p) => p.handle) },
  })

  if (existingProducts.length) {
    logger.info(
      `Sample products already seeded (${existingProducts.length} found) — skipping product seed.`
    )
  } else {
    const categoryNames = [...new Set(PRODUCTS.map((p) => p.category))]
    const { result: categories } = await createProductCategoriesWorkflow(
      container
    ).run({
      input: {
        product_categories: categoryNames.map((name) => ({
          name,
          is_active: true,
        })),
      },
    })
    const categoryByName = new Map(categories.map((c) => [c.name, c.id]))

    await createProductsWorkflow(container).run({
      input: {
        products: PRODUCTS.map((p) => ({
          title: p.title,
          handle: p.handle,
          description: p.description,
          status: ProductStatus.PUBLISHED,
          category_ids: [categoryByName.get(p.category)!],
          shipping_profile_id: shippingProfile?.id,
          weight: 400,
          metadata: p.metadata,
          options: [{ title: "Size", values: p.sizes.map(([s]) => s) }],
          variants: p.sizes.map(([size, price]) => {
            const dims = SIZE_DIMS[size as string]
            return {
              title: size,
              sku: `${p.handle}-${String(size).toLowerCase()}`,
              options: { Size: size },
              prices: [{ currency_code: CURRENCY, amount: price }],
              ...(dims && {
                length: dims.length,
                width: dims.width,
                height: dims.height,
              }),
            }
          }),
          sales_channels: [{ id: salesChannel.id }],
        })),
      },
    })
    logger.info(`Created ${PRODUCTS.length} sample packaging products.`)

    // Inventory levels for all newly-created inventory items.
    const { data: inventoryItems } = await query.graph({
      entity: "inventory_item",
      fields: ["id"],
    })
    if (inventoryItems.length) {
      await createInventoryLevelsWorkflow(container).run({
        input: {
          inventory_levels: inventoryItems.map((item) => ({
            location_id: stockLocation.id,
            inventory_item_id: item.id,
            stocked_quantity: 1000000,
          })),
        },
      })
      logger.info("Seeded inventory levels.")
    }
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
  const { data: existingPromos } = await query.graph({
    entity: "promotion",
    fields: ["id", "code"],
    filters: { code: PROMO_CODE },
  })
  if (existingPromos.length) {
    logger.info(`Promotion ${PROMO_CODE} already exists — skipping.`)
  } else {
    await createPromotionsWorkflow(container).run({
      input: {
        promotionsData: [
          {
            code: PROMO_CODE,
            type: "standard",
            status: "active",
            is_automatic: false,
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
    logger.info(`Created promotion ${PROMO_CODE} (10% off order, active).`)
  }

  logger.info("✅ Ghana seed complete.")
  if (publishableKeyToken) {
    logger.info(
      `Storefront publishable key: ${publishableKeyToken}\n` +
        "  → set this as NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY in the storefront."
    )
  }
}
