import type {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { updateProductsWorkflow } from "@medusajs/medusa/core-flows"
import { resolveActorRole } from "../../../helpers"
import { roleAtLeast } from "../../../roles"
import {
  archiveMetadata,
  isArchived,
  removeFromOpenCarts,
} from "../../../../../../utils/archive"

/**
 * Archive a product (2026-10-05): hidden from the storefront and the admin's
 * main list, restorable from the Archived subtab. Allowed even when it has
 * been ordered or sits in open carts — see `utils/archive.ts` for what
 * happens to those carts and why the order of the two steps below matters.
 *
 * POST under `.../[id]/archive` (same reason as `[id]/delete`): `[id]/route.ts`
 * already owns GET and POST for the product itself.
 */
export async function POST(
  req: AuthenticatedMedusaRequest,
  res: MedusaResponse
) {
  const { actor, role } = await resolveActorRole(req)
  if (!roleAtLeast(role, "admin")) {
    res.status(403).json({ message: "Only an admin can archive products." })
    return
  }

  const query = req.scope.resolve(ContainerRegistrationKeys.QUERY)
  const { data } = await query.graph({
    entity: "product",
    fields: ["id", "status", "metadata", "variants.id"],
    filters: { id: req.params.id },
  })
  const product = data[0]
  if (!product) {
    res.status(404).json({ message: "That product no longer exists." })
    return
  }
  if (isArchived(product.metadata as Record<string, unknown> | null)) {
    res.json({ id: product.id, archived: true })
    return
  }

  // 1. Unpublish + flag. From here Medusa refuses to add it to any cart.
  await updateProductsWorkflow(req.scope).run({
    input: {
      selector: { id: product.id },
      update: {
        status: "draft",
        metadata: archiveMetadata(
          product.metadata as Record<string, unknown> | null,
          actor,
          new Date(),
          product.status ?? "draft"
        ),
      },
    },
  })

  // 2. Take it out of every open cart (never throws).
  const variantIds = (product.variants ?? [])
    .map((v) => v?.id)
    .filter((id): id is string => Boolean(id))
  const removed = await removeFromOpenCarts(
    req.scope,
    variantIds,
    req.scope.resolve(ContainerRegistrationKeys.LOGGER)
  )

  res.json({ id: product.id, archived: true, removed_from_carts: removed })
}
