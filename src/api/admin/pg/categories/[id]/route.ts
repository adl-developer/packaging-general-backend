import type {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import {
  deleteProductCategoriesWorkflow,
  updateProductCategoriesWorkflow,
} from "@medusajs/medusa/core-flows"
import { resolveActorRole } from "../../helpers"
import { roleAtLeast } from "../../roles"
import {
  categoryMetadata,
  deleteBlockedReason,
  duplicateNameError,
  validateCategoryForm,
  type CategoryFormPayload,
} from "../category-form"

/**
 * Update / delete one category.
 *
 * Renaming is SAFE for existing products (they reference the category by id)
 * but customer-facing within ~5 minutes: the storefront's browse reads names
 * and descriptions live off the catalog cache. The duplicate-name check
 * matters because the product form matches categories BY NAME at save time.
 *
 * Deleting REFUSES while products remain — Medusa itself would happily strand
 * them as Uncategorized, which on this storefront means invisible to browse.
 */

export async function POST(
  req: AuthenticatedMedusaRequest,
  res: MedusaResponse
) {
  const { role } = await resolveActorRole(req)
  if (!roleAtLeast(role, "admin")) {
    res.status(403).json({ message: "Only an admin can edit categories." })
    return
  }

  const form = req.body as CategoryFormPayload
  const errors = validateCategoryForm(form)
  if (errors.length) {
    res.status(400).json({ message: errors[0].message, errors })
    return
  }

  const query = req.scope.resolve(ContainerRegistrationKeys.QUERY)
  const { data: all } = await query.graph({
    entity: "product_category",
    fields: ["id", "name", "metadata"],
  })
  const current = all.find((c) => c.id === req.params.id)
  if (!current) {
    res.status(404).json({ message: "This category no longer exists." })
    return
  }

  const dup = duplicateNameError(form.name, all, req.params.id)
  if (dup) {
    res.status(400).json({ message: dup.message, errors: [dup] })
    return
  }

  const metadata = categoryMetadata(
    current.metadata as Record<string, unknown> | null,
    form
  )

  await updateProductCategoriesWorkflow(req.scope).run({
    input: {
      selector: { id: req.params.id },
      update: {
        name: form.name.trim(),
        description: form.description?.trim() ?? "",
        ...(form.visible !== undefined ? { is_active: form.visible } : {}),
        // Spread over the stored metadata (icon and/or image) — see
        // `categoryMetadata`: replacing the object wholesale would strip keys
        // this form doesn't own, and an omitted `image` keeps the stored one.
        ...(metadata ? { metadata } : {}),
      },
    },
  })

  res.json({ id: req.params.id })
}

export async function DELETE(
  req: AuthenticatedMedusaRequest,
  res: MedusaResponse
) {
  const { role } = await resolveActorRole(req)
  if (!roleAtLeast(role, "admin")) {
    res.status(403).json({ message: "Only an admin can delete categories." })
    return
  }

  const query = req.scope.resolve(ContainerRegistrationKeys.QUERY)
  const { data } = await query.graph({
    entity: "product_category",
    fields: ["id", "products.id"],
    filters: { id: req.params.id },
  })
  const category = data[0]
  if (!category) {
    res.status(404).json({ message: "This category no longer exists." })
    return
  }

  // Re-checked server-side regardless of what the client showed — same rule
  // as the product update route's destructive pre-check.
  const blocked = deleteBlockedReason(category.products?.length ?? 0)
  if (blocked) {
    res.status(409).json({ message: blocked })
    return
  }

  await deleteProductCategoriesWorkflow(req.scope).run({
    input: [req.params.id],
  })

  res.json({ id: req.params.id, deleted: true })
}
