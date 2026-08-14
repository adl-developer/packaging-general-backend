import type {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { updateProductCategoriesWorkflow } from "@medusajs/medusa/core-flows"
import { resolveActorRole } from "../../../helpers"
import { roleAtLeast } from "../../../roles"
import { planMove } from "../../category-form"

/**
 * Move a category one place up or down in the display order.
 *
 * `planMove` renumbers every category 0..n-1 (with the target swapped) rather
 * than swapping two ranks, because the imported categories are ALL rank 0 —
 * swapping two zeros would change nothing. The renumber also converts the
 * legacy tie into distinct ranks on first use, after which the canonical-order
 * tiebreak stops mattering.
 *
 * The rank updates are one workflow run per row, not a transaction — an
 * interruption can leave a partial renumber. That is cosmetic (a different
 * display order, never lost data) and the next successful move renumbers
 * everything again.
 */
export async function POST(
  req: AuthenticatedMedusaRequest,
  res: MedusaResponse
) {
  const { role } = await resolveActorRole(req)
  if (!roleAtLeast(role, "admin")) {
    res.status(403).json({ message: "Only an admin can reorder categories." })
    return
  }

  const { direction } = req.body as { direction?: string }
  if (direction !== "up" && direction !== "down") {
    res.status(400).json({ message: 'direction must be "up" or "down".' })
    return
  }

  const query = req.scope.resolve(ContainerRegistrationKeys.QUERY)
  const { data } = await query.graph({
    entity: "product_category",
    fields: ["id", "name", "handle", "rank"],
  })

  const updates = planMove(
    data.map((c) => ({
      id: c.id,
      name: c.name,
      handle: c.handle,
      rank: c.rank ?? 0,
    })),
    req.params.id,
    direction
  )

  // Edge moves (already first/last) are a no-op, not an error — the portal
  // disables those arrows, but a stale screen shouldn't earn a red toast.
  if (!updates) {
    res.json({ changed: false })
    return
  }

  for (const update of updates) {
    await updateProductCategoriesWorkflow(req.scope).run({
      input: {
        selector: { id: update.id },
        update: { rank: update.rank },
      },
    })
  }

  res.json({ changed: true })
}
