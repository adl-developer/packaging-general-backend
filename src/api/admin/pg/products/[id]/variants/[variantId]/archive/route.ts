import type {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { updateProductVariantsWorkflow } from "@medusajs/medusa/core-flows"
import { resolveActorRole } from "../../../../../helpers"
import { roleAtLeast } from "../../../../../roles"
import {
  archiveMetadata,
  isArchived,
  lastActiveVariantError,
  removeFromOpenCarts,
} from "../../../../../../../../utils/archive"

/**
 * Archive ONE variant of a product that stays on sale (2026-10-05). Variants
 * have no status, so the flag alone hides it: the storefront filters it out
 * and `api/store/carts/archived-variant-guard.ts` refuses it at add-to-cart.
 * Flag FIRST, then clear open carts, so nothing is re-added in between.
 * Stock and the inventory item are untouched (unlike deleting).
 */
export async function POST(
  req: AuthenticatedMedusaRequest,
  res: MedusaResponse
) {
  const { actor, role } = await resolveActorRole(req)
  if (!roleAtLeast(role, "admin")) {
    res.status(403).json({ message: "Only an admin can archive variants." })
    return
  }

  const query = req.scope.resolve(ContainerRegistrationKeys.QUERY)
  const { data } = await query.graph({
    entity: "product_variant",
    fields: ["id", "metadata"],
    filters: { product_id: req.params.id },
  })
  const variants = data.map((v) => ({
    id: v.id as string,
    metadata: v.metadata as Record<string, unknown> | null,
  }))
  const variant = variants.find((v) => v.id === req.params.variantId)
  if (!variant) {
    res.status(404).json({ message: "That variant no longer exists." })
    return
  }
  if (isArchived(variant.metadata)) {
    res.json({ id: variant.id, archived: true })
    return
  }

  const blocked = lastActiveVariantError(variants, variant.id)
  if (blocked) {
    res.status(409).json({ message: blocked, code: "last_active_variant" })
    return
  }

  await updateProductVariantsWorkflow(req.scope).run({
    input: {
      selector: { id: variant.id },
      update: { metadata: archiveMetadata(variant.metadata, actor, new Date()) },
    },
  })

  const removed = await removeFromOpenCarts(
    req.scope,
    [variant.id],
    req.scope.resolve(ContainerRegistrationKeys.LOGGER)
  )

  res.json({ id: variant.id, archived: true, removed_from_carts: removed })
}
