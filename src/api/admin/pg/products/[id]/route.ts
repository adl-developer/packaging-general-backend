import type {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import {
  updateProductsWorkflow,
  updateProductVariantsWorkflow,
} from "@medusajs/medusa/core-flows"
import { resolveActorRole } from "../../helpers"
import { roleAtLeast } from "../../roles"
import {
  buildProduct,
  matchVariants,
  toProductForm,
  validateProductForm,
  type ProductFormPayload,
  type RawProduct,
} from "../product-form"

const PRODUCT_FIELDS = [
  "id",
  "title",
  "handle",
  "description",
  "status",
  "weight",
  "thumbnail",
  "images.url",
  "metadata",
  "categories.name",
  "options.title",
  "options.values.value",
  "variants.id",
  "variants.title",
  "variants.sku",
  "variants.length",
  "variants.width",
  "variants.height",
  "variants.options.value",
  "variants.options.option.title",
  "variants.price_set.prices.amount",
  "variants.price_set.prices.currency_code",
]

/** Load one product in the shape the portal's product form edits. */
export async function GET(
  req: AuthenticatedMedusaRequest,
  res: MedusaResponse
) {
  const query = req.scope.resolve(ContainerRegistrationKeys.QUERY)
  const { data } = await query.graph({
    entity: "product",
    fields: PRODUCT_FIELDS,
    filters: { id: req.params.id },
  })

  const product = data[0] as RawProduct | undefined
  if (!product) {
    res.status(404).json({ message: "That product no longer exists." })
    return
  }

  res.json(toProductForm(product))
}

/**
 * Update a product from the form.
 *
 * ⚠ SCOPE: product fields, plus the SKU and price of variants that already
 * exist. This route deliberately does NOT add, remove or re-key option values
 * or variants.
 *
 * That is not laziness — removing a variant is destructive in a way the form
 * cannot make safe. Order lines snapshot their data so history survives, but
 * live carts holding the variant break, its inventory item (with real stocked
 * quantity and any staff holds) is destroyed, and a mistyped size label would
 * silently take a variant's stock with it. Restructuring the option axes of a
 * product that has already sold belongs in Medusa's own dashboard, which
 * shows the consequences. The portal's form disables those controls when
 * editing and says why.
 */
export async function POST(
  req: AuthenticatedMedusaRequest,
  res: MedusaResponse
) {
  const { role } = await resolveActorRole(req)
  if (!roleAtLeast(role, "admin")) {
    res.status(403).json({ message: "Only an admin can edit products." })
    return
  }

  const form = req.body as ProductFormPayload
  const errors = validateProductForm(form, "update")
  if (errors.length) {
    res.status(400).json({ message: errors[0].message, errors })
    return
  }

  const query = req.scope.resolve(ContainerRegistrationKeys.QUERY)
  const { data } = await query.graph({
    entity: "product",
    fields: PRODUCT_FIELDS,
    filters: { id: req.params.id },
  })
  const existing = data[0] as RawProduct | undefined
  if (!existing) {
    res.status(404).json({ message: "That product no longer exists." })
    return
  }

  // Variants are matched on their OPTION COMBINATION, not on position and not
  // on the submitted SKU — see `variantComboKey`. Position is not an identity
  // (the portal orders rows by combination, this query by database order), and
  // matching on the SKU would lose the row the moment someone corrected a
  // typo. A combination on one side and not the other means the axes were
  // restructured, which this route does not do: refuse rather than write half
  // of it.
  const current = toProductForm(existing)
  const match = matchVariants(form.variants, current)
  if (match.added.length || match.removed.length) {
    const detail = match.added.length
      ? `This product has no "${match.added[0]}" variant.`
      : `"${match.removed[0]}" is missing from the form.`
    res.status(400).json({
      message: `${detail} Adding or removing variants isn't supported here — do it in the Medusa dashboard, where the effect on stock and open carts is visible.`,
    })
    return
  }
  if (match.unresolved.length) {
    res.status(409).json({
      message:
        "This product changed since the form was opened. Reload and try again.",
    })
    return
  }

  let categoryId: string | undefined
  if (form.category && form.category !== current.category) {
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
    categoryId = categories[0].id
  }

  // Metadata is rebuilt through the SAME builder the create path uses, so
  // `starts_at` tracks the prices being saved in this request and the contract
  // is written in exactly one place. Spread over the EXISTING metadata so keys
  // this form knows nothing about (cross_sell, unit_label, catalog_version on
  // imported products) survive — a plain replace would quietly strip them.
  const { metadata: rebuilt } = buildProduct(form)

  // ⚠⚠ THE METADATA MERGE BELOW IS SHALLOW, so any key `rebuilt` contains
  // REPLACES the stored one wholesale. Every key the form does not actually
  // control must therefore be stripped from `rebuilt` first, or editing a
  // product silently destroys data no control on that form can restore.
  //
  // Learned the hard way: an early save wiped Pizza Box's `option_labels`
  // (`{ Size, Material: "Colour" }` → the form's own defaults) because the
  // whole object was replaced.
  const owned = rebuilt as Record<string, unknown>

  // The create path writes `false` — a portal-created product's prices were
  // typed by someone who meant them. The 11 imported products carry `true`
  // because the client's sheets arrived without pricing, and saving a
  // description typo would otherwise reclassify every one of their prices as
  // final. That is a client decision, not a side effect of opening a form.
  delete owned.pricing_placeholder

  // `material_facets` splits ONE Material axis into several customizer
  // sections — RSC Cartons renders Board Grade / Colour / Flute Type from it.
  // `buildProduct` always writes `[]` because the form has no facet editor, so
  // saving RSC through this route would collapse three sections into one and
  // lose the mapping. Keep whatever is stored.
  delete owned.material_facets

  // Same trap one level down: a facetted product's `materials` entries carry a
  // per-material `facets` map that resolves a facet selection back to a real
  // material value. The form only edits value + description, so re-attach the
  // stored facets by value rather than dropping them.
  const storedMaterials = Array.isArray(existing.metadata?.materials)
    ? (existing.metadata.materials as { value?: string; facets?: unknown }[])
    : []
  if (storedMaterials.length && Array.isArray(owned.materials)) {
    owned.materials = (owned.materials as { value: string }[]).map((m) => {
      const facets = storedMaterials.find((s) => s.value === m.value)?.facets
      return facets ? { ...m, facets } : m
    })
  }

  await updateProductsWorkflow(req.scope).run({
    input: {
      selector: { id: req.params.id },
      update: {
        title: form.title.trim(),
        description: form.description?.trim() ?? "",
        status: form.status ?? "draft",
        ...(form.weight ? { weight: form.weight } : {}),
        images: (form.images ?? []).map((url) => ({ url })),
        thumbnail: form.thumbnail ?? null,
        ...(categoryId ? { category_ids: [categoryId] } : {}),
        metadata: { ...(existing.metadata ?? {}), ...rebuilt },
      },
    },
  })

  // ONE workflow run for all variants, not one per variant: a loop of runs
  // is a loop of independent transactions, so a failure partway through
  // leaves some variants repriced and others not, with no way to tell which
  // from the error the operator sees.
  await updateProductVariantsWorkflow(req.scope).run({
    input: {
      product_variants: match.updates.map((u) => ({
        id: u.id,
        sku: u.sku,
        prices: [{ currency_code: "ghs", amount: u.price }],
      })),
    },
  })

  res.json({ id: req.params.id })
}
