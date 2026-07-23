import { MedusaContainer } from "@medusajs/framework"
import {
  ContainerRegistrationKeys,
  Modules,
  ProductStatus,
} from "@medusajs/framework/utils"
import {
  createInventoryLevelsWorkflow,
  createProductCategoriesWorkflow,
  createProductsWorkflow,
  deleteProductCategoriesWorkflow,
  deleteProductsWorkflow,
} from "@medusajs/medusa/core-flows"
import {
  BOX_TIERS,
  CATALOG_PRODUCTS,
  CATALOG_VERSION,
  CATEGORIES,
  OBSOLETE_CATEGORY_NAMES,
  OBSOLETE_PRODUCT_HANDLES,
} from "./catalog-data"

/**
 * Packaging General — real catalog import (from the client's product sheets;
 * see catalog-data.ts for curation notes and the placeholder-pricing caveat).
 *
 * Run with:  npx medusa exec ./src/scripts/import-catalog.ts
 *
 * Requires seed-ghana.ts to have run first (sales channel, region, tax,
 * Accra stock location, shipping). Idempotent:
 *  - products at metadata.catalog_version >= CATALOG_VERSION are skipped;
 *  - lower versions are deleted + recreated;
 *  - obsolete handles (samples, v1 split products, seed-era accessory
 *    singles) are deleted if present — order history is unaffected (order
 *    lines snapshot), open TEST carts referencing them go stale.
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
  const inventoryService = container.resolve(Modules.INVENTORY)

  /** Delete products, clearing inventory reservations first — old TEST
   *  orders (pre-launch) hold reservations against these variants' inventory
   *  items, and deleteProductsWorkflow refuses to remove reserved items
   *  ("Cannot remove following inventory item(s) since they have
   *  reservations"). Order lines snapshot their data, so the orders
   *  themselves keep rendering; only their (test) fulfillment link is cut. */
  const deleteProductsClearingReservations = async (
    ids: string[],
    label: string
  ) => {
    const { data: variants } = await query.graph({
      entity: "product_variant",
      fields: ["id", "sku"],
      filters: { product_id: ids },
    })
    const skus = variants.map((v) => v.sku).filter((s): s is string => !!s)
    if (skus.length) {
      const { data: invItems } = await query.graph({
        entity: "inventory_item",
        fields: ["id", "sku"],
        filters: { sku: skus },
      })
      if (invItems.length) {
        const { data: reservations } = await query.graph({
          entity: "reservation",
          fields: ["id", "inventory_item_id"],
          filters: { inventory_item_id: invItems.map((i) => i.id) },
        })
        if (reservations.length) {
          await inventoryService.deleteReservationItems(
            reservations.map((r) => r.id)
          )
          logger.warn(
            `Cleared ${reservations.length} inventory reservation(s) held by old TEST orders before deleting ${label}.`
          )
        }
      }
    }
    await deleteProductsWorkflow(container).run({ input: { ids } })
  }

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

  // ── Remove obsolete products FIRST (frees handles like bubble-wrap) ──────
  const { data: obsolete } = await query.graph({
    entity: "product",
    fields: ["id", "handle"],
    filters: { handle: OBSOLETE_PRODUCT_HANDLES },
  })
  if (obsolete.length) {
    await deleteProductsClearingReservations(
      obsolete.map((p) => p.id),
      "obsolete products"
    )
    logger.info(
      `Deleted ${obsolete.length} obsolete product(s): ${obsolete.map((p) => p.handle).join(", ")}.`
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
    await deleteProductsClearingReservations(
      outdated.map((p) => p.id),
      "outdated catalog products"
    )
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
            // ⚠ Placeholder prices — client sheets arrived without pricing.
            pricing_placeholder: true,
            moq: p.moq,
            starts_at: Math.min(...p.variants.map((v) => v.basePrice)),
            features: p.features,
            materials: p.materialsMeta ?? [],
            printing: [],
            option_labels: p.optionLabels ?? {},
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

  // ── Remove obsolete empty categories ─────────────────────────────────────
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
