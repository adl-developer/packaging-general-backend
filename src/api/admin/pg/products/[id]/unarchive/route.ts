import type {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { updateProductsWorkflow } from "@medusajs/medusa/core-flows"
import { resolveActorRole } from "../../../helpers"
import { roleAtLeast } from "../../../roles"
import {
  isArchived,
  restoredStatus,
  unarchiveMetadata,
} from "../../../../../../utils/archive"

/**
 * Restore an archived product to the status it had before it was archived
 * (draft when unknown — never republish by guesswork). Carts it was removed
 * from are not refilled; customers add it again if they still want it.
 */
export async function POST(
  req: AuthenticatedMedusaRequest,
  res: MedusaResponse
) {
  const { role } = await resolveActorRole(req)
  if (!roleAtLeast(role, "admin")) {
    res.status(403).json({ message: "Only an admin can unarchive products." })
    return
  }

  const query = req.scope.resolve(ContainerRegistrationKeys.QUERY)
  const { data } = await query.graph({
    entity: "product",
    fields: ["id", "metadata"],
    filters: { id: req.params.id },
  })
  const product = data[0]
  if (!product) {
    res.status(404).json({ message: "That product no longer exists." })
    return
  }
  const metadata = product.metadata as Record<string, unknown> | null
  if (!isArchived(metadata)) {
    res.json({ id: product.id, archived: false })
    return
  }

  const status = restoredStatus(metadata)
  await updateProductsWorkflow(req.scope).run({
    input: {
      selector: { id: product.id },
      update: { status, metadata: unarchiveMetadata(metadata) },
    },
  })

  res.json({ id: product.id, archived: false, status })
}
