import type {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { createProductsWorkflow } from "@medusajs/medusa/core-flows"
import { resolveActorRole } from "../helpers"
import { roleAtLeast } from "../roles"
import { createClashMessage } from "./create-clash"
import {
  buildProduct,
  slugify,
  stockBySku,
  validateProductForm,
  type ProductFormPayload,
} from "./product-form"
import { seedStockLevels } from "./stock-levels"

/**
 * Create a catalog product from the admin portal's product form.
 *
 * Why a custom route rather than Medusa's own `POST /admin/products`: the
 * storefront reads a product through a metadata contract (option titles,
 * `option_labels`, `moq`, `starts_at`, `materials`, `printing`, …) that the
 * native endpoint knows nothing about. A product created without it renders a
 * broken customizer, silently. `product-form.ts` owns that contract for both
 * this route and the update one, and is unit-tested; this file is only the
 * I/O around it.
 *
 * ⚠ The role check below is CONVENIENCE, NOT ACCESS CONTROL. Anyone holding
 * an admin token can still call Medusa's native product routes directly, so
 * this stops an order-manager tripping over the portal's own UI, nothing more.
 * Real enforcement would have to sit on the native routes as well — the same
 * rule as `admin/CLAUDE.md`'s "hiding UI is never security".
 */
export async function POST(
  req: AuthenticatedMedusaRequest,
  res: MedusaResponse
) {
  const { actor, role } = await resolveActorRole(req)
  if (!roleAtLeast(role, "admin")) {
    res.status(403).json({ message: "Only an admin can create products." })
    return
  }

  const form = req.body as ProductFormPayload
  const errors = validateProductForm(form)
  if (errors.length) {
    res.status(400).json({ message: errors[0].message, errors })
    return
  }

  const query = req.scope.resolve(ContainerRegistrationKeys.QUERY)

  // Sales channel + shipping profile are what make a product actually
  // sellable. `import-catalog.ts` sets both; a product created without them
  // is invisible to the storefront and cannot be fulfilled, which looks like
  // "the product didn't save" long after it did.
  const { data: channels } = await query.graph({
    entity: "sales_channel",
    fields: ["id"],
    filters: { name: "Packaging General" },
  })
  const { data: profiles } = await query.graph({
    entity: "shipping_profile",
    fields: ["id"],
  })
  if (!channels[0] || !profiles[0]) {
    res.status(503).json({
      message:
        "The store is missing its sales channel or shipping profile. Run the Ghana seed before creating products.",
    })
    return
  }

  const { data: categories } = await query.graph({
    entity: "product_category",
    fields: ["id", "name"],
    filters: { name: form.category },
  })
  if (!categories[0]) {
    res.status(400).json({
      message: `Category "${form.category}" no longer exists. Reload and pick another.`,
    })
    return
  }

  // Name / SKU clashes in plain English (2026-10-06), see create-clash.ts.
  // Medusa's unique indexes stay the real guard; this only words the refusal.
  const handle = form.handle?.trim() || slugify(form.title)
  const skus = form.variants.map((v) => v.sku.trim()).filter(Boolean)
  const [{ data: sameHandle }, { data: sameSku }] = await Promise.all([
    query.graph({
      entity: "product",
      fields: ["id", "title"],
      filters: { handle },
    }),
    query.graph({
      entity: "product_variant",
      fields: ["id", "sku"],
      filters: { sku: skus },
    }),
  ])
  const clash = createClashMessage({
    handleOwnerTitle: sameHandle[0] ? sameHandle[0].title ?? handle : null,
    takenSkus: sameSku.map((v) => v.sku ?? "").filter(Boolean),
  })
  if (clash) {
    res.status(400).json({ message: clash })
    return
  }

  const built = buildProduct(form)

  const { result: created } = await createProductsWorkflow(req.scope).run({
    input: {
      products: [
        {
          ...built,
          category_ids: [categories[0].id],
          shipping_profile_id: profiles[0].id,
          sales_channels: [{ id: channels[0].id }],
        },
      ],
    },
  })

  const product = created[0]

  // Each variant's level is seeded at the stock the form gave it, 0 when it
  // gave none — never the catalog's 1,000,000 placeholder. The storefront
  // hard-blocks add-to-cart at 0, so a product nobody stocked is correctly
  // unbuyable until someone enters a real figure here or on Inventory.
  await seedStockLevels(req.scope, product?.variants ?? [], stockBySku(form.variants), actor)

  res.status(201).json({ id: product?.id, handle: product?.handle })
}
