import { MedusaContainer } from "@medusajs/framework"
import {
  ContainerRegistrationKeys,
  ProductStatus,
} from "@medusajs/framework/utils"
import {
  createInventoryLevelsWorkflow,
  createProductCategoriesWorkflow,
  createProductsWorkflow,
  deleteProductCategoriesWorkflow,
  deleteProductsWorkflow,
  updateProductsWorkflow,
} from "@medusajs/medusa/core-flows"
import {
  BOX_TIERS,
  CATALOG_PRODUCTS,
  CATALOG_PRODUCT_UPDATES,
  CATALOG_VERSION,
  CATEGORIES,
  OBSOLETE_CATEGORY_NAMES,
  SAMPLE_PRODUCT_HANDLES,
} from "./catalog-data"

/**
 * Packaging General — real catalog import (from the client's product sheet;
 * see catalog-data.ts for curation notes and the placeholder-pricing caveat).
 *
 * Run with:  npx medusa exec ./src/scripts/import-catalog.ts
 *
 * Requires seed-ghana.ts to have run first (sales channel, region, tax,
 * Accra stock location, shipping). Idempotent:
 *  - products at metadata.catalog_version >= CATALOG_VERSION are skipped;
 *  - lower versions are deleted + recreated;
 *  - the 3 pre-existing accessories (cross-sell handles) are UPDATED in
 *    place — never deleted — so cart lines / CROSS_SELL_HANDLES stay valid;
 *  - the 4 sample Figma products and their categories are removed.
 */
export default async function importCatalog({
  container,
}: {
  container: MedusaContainer
}) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  const query = container.resolve(ContainerRegistrationKeys.QUERY)

  const CURRENCY = "ghs"
  const round2 = (n: number) => Math.round(n * 100) / 100

  // ── Prerequisites from seed-ghana ────────────────────────────────────────
  const { data: channels } = await query.graph({
    entity: "sales_channel",
    fields: ["id", "name"],
    filters: { name: "Packaging General" },
  })
  const salesChannel = channels[0]
  const { data: shippingProfiles } = await query.graph({
    entity: "shipping_profile",
    fields: ["id"],
  })
  const shippingProfile = shippingProfiles[0]
  const { data: locations } = await query.graph({
    entity: "stock_location",
    fields: ["id", "name"],
    filters: { name: "Accra Warehouse" },
  })
  const stockLocation = locations[0]
  if (!salesChannel || !shippingProfile || !stockLocation) {
    throw new Error(
      "Missing sales channel / shipping profile / Accra Warehouse — run seed-ghana.ts first."
    )
  }

  // ── Categories ───────────────────────────────────────────────────────────
  const categoryByName = new Map<string, string>()
  for (const name of CATEGORIES) {
    const { data: existing } = await query.graph({
      entity: "product_category",
      fields: ["id", "name"],
      filters: { name },
    })
    if (existing.length) {
      categoryByName.set(name, existing[0].id)
      continue
    }
    const { result } = await createProductCategoriesWorkflow(container).run({
      input: { product_categories: [{ name, is_active: true }] },
    })
    categoryByName.set(name, result[0].id)
    logger.info(`Created category "${name}".`)
  }

  // ── Create / recreate catalog products ───────────────────────────────────
  const handles = CATALOG_PRODUCTS.map((p) => p.handle)
  const { data: existingProducts } = await query.graph({
    entity: "product",
    fields: ["id", "handle", "metadata"],
    filters: { handle: handles },
  })
  const versionOf = (p: { metadata?: Record<string, unknown> | null }) =>
    Number(p.metadata?.catalog_version ?? 0)

  const outdated = existingProducts.filter((p) => versionOf(p) < CATALOG_VERSION)
  if (outdated.length) {
    await deleteProductsWorkflow(container).run({
      input: { ids: outdated.map((p) => p.id) },
    })
    logger.info(
      `Deleted ${outdated.length} outdated catalog product(s) (catalog_version < ${CATALOG_VERSION}).`
    )
  }
  const upToDate = new Set(
    existingProducts.filter((p) => versionOf(p) >= CATALOG_VERSION).map((p) => p.handle)
  )
  const toCreate = CATALOG_PRODUCTS.filter((p) => !upToDate.has(p.handle))

  if (!toCreate.length) {
    logger.info("Catalog products already at current version — skipping create.")
  } else {
    const newSkus: string[] = []
    await createProductsWorkflow(container).run({
      input: {
        products: toCreate.map((p) => ({
          title: p.title,
          handle: p.handle,
          description: p.description,
          status: ProductStatus.PUBLISHED,
          category_ids: [categoryByName.get(p.category)!],
          shipping_profile_id: shippingProfile.id,
          weight: p.weight,
          metadata: {
            catalog_version: CATALOG_VERSION,
            // ⚠ Placeholder prices — client sheet arrived without pricing.
            pricing_placeholder: true,
            moq: p.moq,
            starts_at: Math.min(...p.variants.map((v) => v.basePrice)),
            features: p.features,
            materials: p.materialsMeta ?? [],
            printing: [],
            tiers: p.tiered
              ? [
                  { min_quantity: p.moq, label: "Base pricing", discount_pct: 0 },
                  ...BOX_TIERS,
                ]
              : [],
            ...(p.extraMetadata ?? {}),
          },
          options: p.options,
          variants: p.variants.map((v) => {
            newSkus.push(v.sku)
            return {
              title: v.title,
              sku: v.sku,
              options: v.options,
              prices: [
                { currency_code: CURRENCY, amount: v.basePrice },
                ...(p.tiered
                  ? BOX_TIERS.map((t) => ({
                      currency_code: CURRENCY,
                      amount: round2(v.basePrice * (1 - t.discount_pct / 100)),
                      min_quantity: t.min_quantity,
                    }))
                  : []),
              ],
              ...(v.length && v.width && v.height
                ? { length: v.length, width: v.width, height: v.height }
                : {}),
            }
          }),
          sales_channels: [{ id: salesChannel.id }],
        })),
      },
    })
    logger.info(`Created ${toCreate.length} catalog product(s).`)

    // Inventory for the new variants (placeholder quantity until the client
    // provides real stock data).
    const { data: items } = await query.graph({
      entity: "inventory_item",
      fields: ["id", "sku"],
      filters: { sku: newSkus },
    })
    if (items.length) {
      await createInventoryLevelsWorkflow(container).run({
        input: {
          inventory_levels: items.map((item) => ({
            location_id: stockLocation.id,
            inventory_item_id: item.id,
            stocked_quantity: 1000000,
          })),
        },
      })
      logger.info(`Seeded inventory for ${items.length} new variant(s).`)
    }
  }

  // ── Update the 3 pre-existing accessories in place ───────────────────────
  const updateHandles = CATALOG_PRODUCT_UPDATES.map((u) => u.handle)
  const { data: updateTargets } = await query.graph({
    entity: "product",
    fields: ["id", "handle", "metadata"],
    filters: { handle: updateHandles },
  })
  for (const u of CATALOG_PRODUCT_UPDATES) {
    const target = updateTargets.find((p) => p.handle === u.handle)
    if (!target) {
      logger.warn(`Accessory "${u.handle}" not found — skipped (run seed-ghana first?).`)
      continue
    }
    if (versionOf(target) >= CATALOG_VERSION) {
      logger.info(`Accessory "${u.handle}" already updated — skipping.`)
      continue
    }
    await updateProductsWorkflow(container).run({
      input: {
        selector: { id: target.id },
        update: {
          title: u.title,
          description: u.description,
          category_ids: [categoryByName.get(u.category)!],
          metadata: {
            ...(target.metadata ?? {}),
            catalog_version: CATALOG_VERSION,
            pricing_placeholder: true,
            features: u.features,
            ...(u.extraMetadata ?? {}),
          },
        },
      },
    })
    logger.info(`Updated accessory "${u.handle}" (title/category/metadata).`)
  }

  // ── Remove the sample Figma products + their categories ──────────────────
  const { data: samples } = await query.graph({
    entity: "product",
    fields: ["id", "handle"],
    filters: { handle: SAMPLE_PRODUCT_HANDLES },
  })
  if (samples.length) {
    await deleteProductsWorkflow(container).run({
      input: { ids: samples.map((p) => p.id) },
    })
    logger.info(`Deleted ${samples.length} sample product(s): ${samples.map((p) => p.handle).join(", ")}.`)
  } else {
    logger.info("No sample products to delete.")
  }

  const { data: obsoleteCategories } = await query.graph({
    entity: "product_category",
    fields: ["id", "name", "products.id"],
    filters: { name: OBSOLETE_CATEGORY_NAMES },
  })
  const emptyObsolete = obsoleteCategories.filter(
    (c) => !(c.products ?? []).filter(Boolean).length
  )
  if (emptyObsolete.length) {
    await deleteProductCategoriesWorkflow(container).run({
      input: emptyObsolete.map((c) => c.id),
    })
    logger.info(
      `Deleted ${emptyObsolete.length} obsolete empty categor(ies): ${emptyObsolete.map((c) => c.name).join(", ")}.`
    )
  }
  const nonEmpty = obsoleteCategories.filter((c) => (c.products ?? []).filter(Boolean).length)
  for (const c of nonEmpty) {
    logger.warn(`Obsolete category "${c.name}" still has products — NOT deleted.`)
  }

  logger.info(
    `✅ Catalog import complete (version ${CATALOG_VERSION}). ` +
      "⚠ All prices are placeholders (metadata.pricing_placeholder) — replace when the client returns the completed sheet."
  )
}
