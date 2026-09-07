import type { ExecArgs } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"

/**
 * Copy each product's weight onto the variants that have none.
 *
 * Unit weight became REQUIRED per variant on 2026-09-07 (the checkout sums
 * `variant.weight × quantity` to choose the Yango vehicle class). Every
 * product the catalog import created carries a PRODUCT weight and no variant
 * weights; the edit form pre-fills from the product weight, but a product
 * nobody re-saves would keep quoting off the provider's 0.5 kg fallback.
 * This makes the stored data match what the form would have saved.
 *
 *   npx medusa exec ./src/scripts/backfill-variant-weights.ts             # preview
 *   npx medusa exec ./src/scripts/backfill-variant-weights.ts -- apply    # write
 *
 * ⚠ `medusa exec` does not reliably forward flags (its yargs has eaten a
 * bare `--` before — see backfill-product-images.ts), so `apply` is read
 * from BOTH `args` and `process.argv`, and the destructive path is opt-in:
 * a swallowed flag degrades to a preview, never to a write.
 */
export default async function backfillVariantWeights({ container, args }: ExecArgs) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  const query = container.resolve(ContainerRegistrationKeys.QUERY)
  const productModule = container.resolve(Modules.PRODUCT)

  const wanted = [...(args ?? []), ...process.argv]
    .map((a) => String(a).replace(/^--/, "").toLowerCase())
  const apply = wanted.includes("apply")

  const { data: products } = await query.graph({
    entity: "product",
    fields: ["id", "title", "weight", "variants.id", "variants.sku", "variants.weight"],
  })

  const updates: { id: string; weight: number }[] = []
  const skipped: string[] = []
  for (const p of products) {
    const productWeight = Number(p.weight)
    const missing = (p.variants ?? []).filter(
      (v) => v && (v.weight == null || Number(v.weight) <= 0)
    )
    if (!missing.length) continue
    if (!Number.isInteger(productWeight) || productWeight <= 0) {
      skipped.push(`${p.title} (${missing.length} variant(s), product has no weight)`)
      continue
    }
    for (const v of missing) updates.push({ id: v!.id, weight: productWeight })
    logger.info(
      `${apply ? "Writing" : "Would write"} ${productWeight} g onto ${missing.length} variant(s) of "${p.title}": ${missing
        .map((v) => v!.sku ?? v!.id)
        .join(", ")}`
    )
  }

  for (const line of skipped) logger.warn(`Skipped — ${line}; set weights in the portal.`)

  if (!updates.length) {
    logger.info("Nothing to backfill — every variant already has a weight.")
    return
  }
  if (!apply) {
    logger.info(
      `PREVIEW: ${updates.length} variant(s) would be updated. Re-run with \`-- apply\` to write.`
    )
    return
  }
  await productModule.upsertProductVariants(updates)
  logger.info(`Backfilled weight on ${updates.length} variant(s).`)
}
