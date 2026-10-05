import type {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { updateProductVariantsWorkflow } from "@medusajs/medusa/core-flows"
import { resolveActorRole } from "../../../../../helpers"
import { roleAtLeast } from "../../../../../roles"
import { isArchived, unarchiveMetadata } from "../../../../../../../../utils/archive"

/** Put an archived variant back on sale (its product's status is unchanged). */
export async function POST(
  req: AuthenticatedMedusaRequest,
  res: MedusaResponse
) {
  const { role } = await resolveActorRole(req)
  if (!roleAtLeast(role, "admin")) {
    res.status(403).json({ message: "Only an admin can unarchive variants." })
    return
  }

  const query = req.scope.resolve(ContainerRegistrationKeys.QUERY)
  const { data } = await query.graph({
    entity: "product_variant",
    fields: ["id", "metadata"],
    filters: { id: req.params.variantId, product_id: req.params.id },
  })
  const variant = data[0]
  if (!variant) {
    res.status(404).json({ message: "That variant no longer exists." })
    return
  }
  const metadata = variant.metadata as Record<string, unknown> | null
  if (!isArchived(metadata)) {
    res.json({ id: variant.id, archived: false })
    return
  }

  await updateProductVariantsWorkflow(req.scope).run({
    input: {
      selector: { id: variant.id },
      update: { metadata: unarchiveMetadata(metadata) },
    },
  })

  res.json({ id: variant.id, archived: false })
}
