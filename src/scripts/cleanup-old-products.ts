import { MedusaContainer } from "@medusajs/framework"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { deleteProductsWorkflow } from "@medusajs/medusa/core-flows"
import { CATALOG_PRODUCTS } from "./catalog-data"

/*
 * Deletes every product whose handle is NOT part of the current catalog:
 *  - the CATALOG_PRODUCTS families from import-catalog.ts (v2: accessories
 *    are full catalog products now — no in-place-updated stragglers)
 *  - the hidden "print-setup" service product from seed-ghana.ts
 *
 * DRY RUN by default — it only lists what it would delete.
 * Run with:  npx medusa exec ./src/scripts/cleanup-old-products.ts
 * Then, to actually delete:
 *            CLEANUP_CONFIRM=yes npx medusa exec ./src/scripts/cleanup-old-products.ts
 */
export default async function cleanupOldProducts({
  container,
}: {
  container: MedusaContainer
}) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  const query = container.resolve(ContainerRegistrationKeys.QUERY)

  const keep = new Set<string>([
    ...CATALOG_PRODUCTS.map((p) => p.handle),
    "print-setup",
  ])

  const { data: products } = await query.graph({
    entity: "product",
    fields: ["id", "handle", "title", "status"],
  })

  const stale = products.filter((p) => !keep.has(p.handle))
  if (!stale.length) {
    logger.info("Nothing to clean up — all products belong to the current catalog.")
    return
  }

  for (const p of stale) {
    logger.info(`stale: ${p.handle}  (${p.title}, ${p.status})`)
  }

  if (process.env.CLEANUP_CONFIRM !== "yes") {
    logger.warn(
      `DRY RUN — would delete ${stale.length} product(s) listed above. ` +
        "Re-run with CLEANUP_CONFIRM=yes to delete them."
    )
    return
  }

  await deleteProductsWorkflow(container).run({
    input: { ids: stale.map((p) => p.id) },
  })
  logger.info(`✅ Deleted ${stale.length} old product(s). Kept ${keep.size} catalog handles.`)
}
