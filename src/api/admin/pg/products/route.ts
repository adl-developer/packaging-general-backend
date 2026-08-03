import type {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import {
  createProductsWorkflow,
  createInventoryLevelsWorkflow,
} from "@medusajs/medusa/core-flows"
import { resolveActorRole } from "../helpers"
import { roleAtLeast } from "../roles"
import {
  buildProduct,
  validateProductForm,
  type ProductFormPayload,
} from "./product-form"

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
  const { role } = await resolveActorRole(req)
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
        "The store is missing its sales channel or shipping profile — run the Ghana seed before creating products.",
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

  // Stock starts at ZERO, not at the catalog's 1,000,000 placeholder. The
  // storefront hard-blocks add-to-cart at 0 (see the storefront-out-of-stock
  // work), so a new product is correctly unbuyable until someone sets real
  // stock on the Inventory screen. Inventing stock here would put a product
  // on sale that does not physically exist.
  await createStockLevels(req, product?.variants ?? [])

  res.status(201).json({ id: product?.id, handle: product?.handle })
}

/** Zero-quantity levels at the Accra warehouse so each new variant SHOWS UP
 *  on the Inventory screen. Without a level row the variant has no inventory
 *  record at all and the screen simply omits it — indistinguishable from the
 *  product having failed to save. Best-effort: a product that exists with no
 *  levels is recoverable, a 500 after the product was created is not. */
async function createStockLevels(
  req: AuthenticatedMedusaRequest,
  variants: { id?: string; sku?: string | null }[]
) {
  try {
    const query = req.scope.resolve(ContainerRegistrationKeys.QUERY)
    const { data: locations } = await query.graph({
      entity: "stock_location",
      fields: ["id", "name"],
      filters: { name: "Accra Warehouse" },
    })
    const location = locations[0]
    const skus = variants.map((v) => v.sku).filter((s): s is string => !!s)
    if (!location || !skus.length) return

    const { data: items } = await query.graph({
      entity: "inventory_item",
      fields: ["id", "sku"],
      filters: { sku: skus },
    })
    if (!items.length) return

    await createInventoryLevelsWorkflow(req.scope).run({
      input: {
        inventory_levels: items.map((i) => ({
          inventory_item_id: i.id,
          location_id: location.id,
          stocked_quantity: 0,
        })),
      },
    })
  } catch (e) {
    const logger = req.scope.resolve(ContainerRegistrationKeys.LOGGER)
    logger.warn(
      `Product created but inventory levels were not: ${
        e instanceof Error ? e.message : String(e)
      }`
    )
  }
}
