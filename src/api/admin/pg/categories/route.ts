import type {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { createProductCategoriesWorkflow } from "@medusajs/medusa/core-flows"
import { resolveActorRole } from "../helpers"
import { roleAtLeast } from "../roles"
import {
  CATEGORY_ICONS,
  categoryMetadata,
  duplicateNameError,
  orderedCategories,
  toAdminCategory,
  validateCategoryForm,
  type CategoryFormPayload,
} from "./category-form"

/**
 * The Categories subtab's read + create routes. Everything the screen needs in
 * one response: every category (including hidden ones — this is the admin
 * view), display-ordered, with product counts, plus the icon keys the picker
 * may offer so the two repos can't quietly drift on the icon set.
 *
 * ⚠ Same caveat as `../products/route.ts`: the role check is convenience, not
 * access control — Medusa's native category routes remain callable by any
 * admin token.
 */

const CATEGORY_FIELDS = [
  "id",
  "name",
  "handle",
  "description",
  "is_active",
  "rank",
  "metadata",
  "products.id",
  "products.status",
]

export async function GET(
  req: AuthenticatedMedusaRequest,
  res: MedusaResponse
) {
  const query = req.scope.resolve(ContainerRegistrationKeys.QUERY)
  const { data } = await query.graph({
    entity: "product_category",
    fields: CATEGORY_FIELDS,
  })

  res.json({
    categories: orderedCategories(data.map(toAdminCategory)),
    icons: CATEGORY_ICONS,
  })
}

export async function POST(
  req: AuthenticatedMedusaRequest,
  res: MedusaResponse
) {
  const { role } = await resolveActorRole(req)
  if (!roleAtLeast(role, "admin")) {
    res.status(403).json({ message: "Only an admin can create categories." })
    return
  }

  const form = req.body as CategoryFormPayload
  const errors = validateCategoryForm(form)
  if (errors.length) {
    res.status(400).json({ message: errors[0].message, errors })
    return
  }

  const query = req.scope.resolve(ContainerRegistrationKeys.QUERY)
  const { data: existing } = await query.graph({
    entity: "product_category",
    fields: ["id", "name", "rank"],
  })

  const dup = duplicateNameError(form.name, existing)
  if (dup) {
    res.status(400).json({ message: dup.message, errors: [dup] })
    return
  }

  // New categories go last. Ranks may still be the import's all-zero tie —
  // max+1 keeps this one after every existing row either way.
  const rank = existing.length
    ? Math.max(...existing.map((c) => c.rank ?? 0)) + 1
    : 0
  const metadata = categoryMetadata(null, form)

  const { result } = await createProductCategoriesWorkflow(req.scope).run({
    input: {
      product_categories: [
        {
          name: form.name.trim(),
          description: form.description?.trim() ?? "",
          // Hidden until the operator says otherwise? No — a category with no
          // products is invisible on the storefront regardless (the browse
          // hides empty categories), so defaulting to visible saves the
          // "why isn't it showing" support round-trip once products arrive.
          is_active: form.visible ?? true,
          rank,
          ...(metadata ? { metadata } : {}),
        },
      ],
    },
  })

  res.status(201).json({ id: result[0]?.id })
}
