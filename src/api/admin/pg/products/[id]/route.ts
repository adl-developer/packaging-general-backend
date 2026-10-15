import type {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import {
  createProductOptionsWorkflow,
  createProductVariantsWorkflow,
  deleteProductOptionsWorkflow,
  deleteProductVariantsWorkflow,
  updateProductOptionsWorkflow,
  updateProductsWorkflow,
  updateProductVariantsWorkflow,
} from "@medusajs/medusa/core-flows"
import { resolveActorRole } from "../../helpers"
import { roleAtLeast } from "../../roles"
import {
  buildProduct,
  comboLabel,
  matchVariants,
  planArchivedVariants,
  retainArchivedValues,
  skusHeldByArchived,
  stockBySku,
  toProductForm,
  validateProductForm,
  type ProductFormPayload,
  type RawProduct,
} from "../product-form"
import { variantComboKeyV2, type VariantOptions } from "../attributes"
import {
  confirmationMessage,
  orderedVariantIds,
  resolveVariantImpact,
  skuChangedIds,
  VARIANT_IN_USE_MESSAGE,
  type ImpactReport,
} from "./variant-impact"
import { StaleStockError } from "../../../../../utils/stock-ledger"
import { adjustVariantStock, seedStockLevels } from "../stock-levels"
import {
  ARCHIVE_ONLY_ACTIVE_VARIANT_MESSAGE,
  ARCHIVED_PRODUCT_EDIT_MESSAGE,
  archiveMetadata,
  isArchived,
  removeFromOpenCarts,
} from "../../../../../utils/archive"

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
  // `options.id` is what lets the UPDATE path target one axis with
  // `updateProductOptionsWorkflow` instead of replacing the whole set.
  "options.id",
  "options.title",
  "options.values.value",
  "variants.id",
  "variants.title",
  "variants.sku",
  "variants.weight",
  "variants.length",
  "variants.width",
  "variants.height",
  "variants.options.value",
  "variants.options.option.title",
  "variants.price_set.prices.amount",
  "variants.price_set.prices.currency_code",
  // Stocked quantity per variant, so the form opens prefilled with the same
  // figure the Inventory screen shows. `inventory` is a list even for the
  // one item a variant has (module link shape — see `inventory/resolve.ts`).
  "variants.inventory.id",
  "variants.inventory.location_levels.stocked_quantity",
  // Archive flags (`utils/archive.ts`) — the form shows archived variants as
  // read-only rows, and refuses to edit an archived product.
  "variants.metadata",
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

  // Archive state for the form (2026-10-05): the whole product (opens
  // read-only), and which variants are archived — by their variant id, which
  // the form maps through `variantIds` to its combination rows. Archived
  // variants stay IN `variants` on purpose: a payload that left them out
  // would be read by the update route as a request to delete them.
  res.json({
    ...toProductForm(product),
    archived: isArchived(product.metadata),
    archivedVariantIds: (product.variants ?? [])
      .filter((v) => isArchived(v.metadata))
      .map((v) => v.id),
  })
}

/**
 * Update a product from the form.
 *
 * SCOPE: product fields, variant SKU/price, AND the option axes themselves —
 * values and whole axes can be added or removed, which creates and deletes
 * variants.
 *
 * ⚠ Removing is genuinely destructive: `deleteProductVariantsWorkflow` takes
 * the variant's inventory item and its stocked quantity with it. Order lines
 * snapshot their data so history survives, but nothing else does. The rules
 * that make that safe enough to expose live in `./variant-impact.ts`:
 *
 *   - ARCHIVE-AND-REPLACE (client, 2026-10-06): a removed variant that has
 *     EVER BEEN ORDERED is archived, never deleted. It keeps its stock, SKU,
 *     inventory item and option values, leaves the storefront and open carts,
 *     and the new variant beside it must carry its own SKU. Changing an
 *     ordered variant's SKU in place is still refused (`VARIANT_IN_USE_MESSAGE`).
 *   - a never-ordered variant under an open RESERVATION is refused.
 *   - otherwise a removal is allowed only when the request carries
 *     `confirm_destructive` — the portal shows the stock written off and the
 *     variants archived first.
 *
 * Archived variants are never written by a save: see `planArchivedVariants`.
 * Restoring one is the variant Unarchive route.
 *
 * ⚠ The pre-check runs SERVER-SIDE on every save. Never trust a client-side
 * one: the figures the dialog rendered are already old by the time it posts.
 *
 * ⚠⚠ RENAMING AN OPTION VALUE IS A REMOVE PLUS AN ADD, not an edit. Variants
 * are identified by their option COMBINATION (`variantComboKeyV2`), so changing
 * "24mm" to "24 mm" does not rename anything — it deletes every variant built
 * on "24mm", stock included, and creates fresh ones on "24 mm" with zero
 * stock. That is unavoidable without a value-level identity the form does not
 * carry, and it is precisely why the confirmation dialog lists the affected
 * variants by name and their unit counts rather than just asking "are you
 * sure": an operator fixing a typo has to be shown that it is not a typo fix.
 */
export async function POST(
  req: AuthenticatedMedusaRequest,
  res: MedusaResponse
) {
  const { actor, role } = await resolveActorRole(req)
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
  // Archived products are view-only (client decision 2026-10-05) — enforced
  // here, not just by the portal's read-only form.
  if (isArchived(existing.metadata)) {
    res.status(409).json({ message: ARCHIVED_PRODUCT_EDIT_MESSAGE, code: "product_archived" })
    return
  }

  // Variants are matched on their OPTION COMBINATION, not on position and not
  // on the submitted SKU — see `matchVariants`. Position is not an identity
  // (the portal orders rows by combination, this query by database order), and
  // matching on the SKU would lose the row the moment someone corrected a
  // typo.
  const current = toProductForm(existing)
  const match = matchVariants(form.variants, current)
  if (match.unresolved.length) {
    res.status(409).json({
      message:
        "This product changed since the form was opened. Reload and try again.",
    })
    return
  }
  // A stock change typed against a figure that has since moved (an order was
  // dispatched while the page was open) is refused BEFORE anything is written,
  // so prices/SKUs never save half-way. 2026-10-15.
  if (match.staleStock.length) {
    const s = match.staleStock[0]
    const n = new Intl.NumberFormat("en-GH")
    res.status(409).json({
      code: "stock_changed",
      message: `Stock for ${s.label} is now ${n.format(s.current)}, not ${n.format(s.seen)} as this page shows (an order may have been dispatched). Nothing was saved. Reload the page and enter your change again.`,
      stale: match.staleStock,
    })
    return
  }

  // ── The destructive pre-check ──────────────────────────────────────────
  // ⚠ ALWAYS RUN SERVER-SIDE, even when the client says it already confirmed.
  // `confirm_destructive` is permission to write off STOCK; it is not, and can
  // never be, permission to empty a customer's cart or void a staff hold —
  // those are re-checked here and refused regardless of what was sent. The
  // client's copy of this report is for showing the operator, nothing more.
  //
  // Re-read immediately before applying, for the same reason the refund path
  // re-reads captured amounts: the figures the dialog rendered are already old.
  // Archived variants sit outside the ordinary flow: left out = kept, sent =
  // frozen (nothing written). Only the other removals get the impact check.
  const archivedIds = new Set(
    (existing.variants ?? []).filter((v) => isArchived(v.metadata)).map((v) => v.id)
  )
  const plan = planArchivedVariants(match, current, archivedIds)
  const frozen = new Set(plan.frozenIds)
  const updates = match.updates.filter((u) => !frozen.has(u.id))

  let impact: ImpactReport | null = null
  if (plan.removals.length) {
    impact = await resolveVariantImpact(req.scope, plan.removals)

    if (impact.blockers.length) {
      res.status(409).json({
        message: impact.blockers[0],
        code: "variant_removal_blocked",
        impact,
      })
      return
    }
  }
  const archiving = impact?.archived ?? []
  const deleting = impact?.deleted ?? []

  // ── Variants that stay on the product without being submitted ──────────
  // The ones archived by this save plus archived ones the form left out.
  // Their option values must survive the option rewrite below, or Medusa
  // deletes the value and the variant is left holding nothing.
  const optionsById = new Map<string, VariantOptions>()
  for (const v of current.variants) {
    const options = "options" in v ? v.options : {}
    const id = current.variantIds[variantComboKeyV2(options)]
    if (id) optionsById.set(id, options)
  }
  const retained = [
    ...archiving.map((i) => optionsById.get(i.variant_id as string) ?? {}),
    ...plan.kept.map((k) => k.options),
  ]
  let attributes = form.attributes
  if (retained.length) {
    // A payload from an admin build without typed attributes can't say which
    // values to keep. Refuse rather than guess (deploy skew only).
    if (!form.attributes) {
      res.status(409).json({ message: VARIANT_IN_USE_MESSAGE, code: "variant_in_use" })
      return
    }
    const kept = retainArchivedValues(form.attributes, current.attributes ?? [], retained)
    if (kept.missingAxes.length) {
      const names = kept.missingAxes.map((n) => `"${n}"`).join(", ")
      res.status(409).json({
        message: `${names} can't be removed: customers have ordered variants that use it. Duplicate the product to change its attributes.`,
        code: "attribute_in_use",
      })
      return
    }
    attributes = kept.attributes
  }

  // An archived variant keeps its SKU (past orders, invoices and reports
  // carry it), so a replacement needs its own (client, 2026-10-06).
  const storedSkuById: Record<string, string | null | undefined> = {}
  for (const v of (existing.variants ?? []) as { id?: string; sku?: string | null }[]) {
    if (v.id) storedSkuById[v.id] = v.sku
  }
  const held = skusHeldByArchived(match.addedVariants, [
    ...archiving.map((i) => ({ sku: i.sku, label: i.label })),
    ...plan.kept.map((k) => ({ sku: storedSkuById[k.id], label: k.label })),
    ...plan.frozenIds.map((id) => ({
      sku: storedSkuById[id],
      label: comboLabel(optionsById.get(id) ?? {}),
    })),
  ])
  if (held.length) {
    const [sku, label] = held[0]
    res.status(409).json({
      message: `SKU "${sku}" still belongs to the archived variant "${label}". Give the new variant its own SKU.`,
      code: "sku_held_by_archived",
    })
    return
  }

  // A save that archives or deletes every live variant would leave the
  // product listed with nothing to buy — same rule as archiving one variant.
  const activeAfter = updates.length + match.addedVariants.length
  if (activeAfter === 0) {
    res.status(409).json({ message: ARCHIVE_ONLY_ACTIVE_VARIANT_MESSAGE, code: "last_active_variant" })
    return
  }

  // ── SKU edits on ORDERED variants (client rule 2026-10-02, narrowed
  // 2026-10-06) ─ An ordered variant that changes shape is archived above;
  // its SKU is the other structural field, and is refused in place. A
  // variant that is only in carts may change SKU: the cart line keeps working
  // (it points at the variant id). Price, weight and stock stay editable.
  const skuEdits = skuChangedIds(updates, storedSkuById)
  if (skuEdits.length && (await orderedVariantIds(req.scope, skuEdits)).length) {
    res.status(409).json({
      message: VARIANT_IN_USE_MESSAGE,
      code: "variant_in_use",
    })
    return
  }

  // Last, so an operator is never asked to confirm a save that would then be
  // refused for another reason.
  if (impact?.requires_confirmation && form.confirm_destructive !== true) {
    res.status(409).json({
      message: confirmationMessage(impact),
      code: "variant_removal_needs_confirmation",
      impact,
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
  // `attributes` carries the retained archived values back in, so the
  // options, `pg_attributes` and the value labels all still know them.
  const built = buildProduct({ ...form, attributes })
  const { metadata: rebuilt } = built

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

  // `tiers` is owned by the form since 2026-08-14 — but only when the request
  // actually carried the field. A payload from an admin build that predates
  // tiers (deploy skew) has `form.tiers === undefined`, which `buildProduct`
  // renders as `[]`; letting that through would wipe a product's tier pricing
  // on an unrelated description edit.
  if (form.tiers === undefined) {
    delete owned.tiers
  }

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
        // The heaviest variant, derived by the builder — never a stale
        // product-level number the form no longer edits.
        ...(built.weight ? { weight: built.weight } : {}),
        images: (form.images ?? []).map((url) => ({ url })),
        thumbnail: form.thumbnail ?? null,
        ...(categoryId ? { category_ids: [categoryId] } : {}),
        metadata: { ...(existing.metadata ?? {}), ...rebuilt },
      },
    },
  })

  // ── Restructure the option axes ────────────────────────────────────────
  //
  // ⚠⚠ THE ORDER OF THE NEXT FOUR BLOCKS IS LOAD-BEARING. Do not reorder them
  // for tidiness.
  //
  // Medusa's `updateProductOptions` runs `upsertWithReplace(..., {relations:
  // ["values"]})`, so a value missing from the submitted list is DELETED —
  // and any variant still referencing it is left behind WITHOUT that axis
  // rather than being deleted with it. Medusa's own admin ships that
  // behaviour; here it is silent corruption, because the storefront reads
  // option values off each variant by the axis's literal title and a variant
  // missing one collapses the customizer with no error.
  //
  // So: delete the doomed variants FIRST, then drop their values. And ADD new
  // values BEFORE creating variants that reference them, or the create fails
  // on an option value that doesn't exist yet.
  //
  // This diffs the product's REAL option titles (N of them — Size/Material/
  // Printing for a legacy product, whatever `form.attributes` names for a v2
  // one) against what's stored, generically, by title. Nothing here is
  // hard-coded to a fixed trio of axes.
  const { options: desiredOptions, variants: builtVariants } = built
  const storedOptions = existing.options ?? []
  const optionIdByTitle = new Map(
    storedOptions
      .filter((o) => o?.id && o?.title)
      .map((o) => [o.title as string, o.id as string])
  )

  // 1a ─ Archive ORDERED variants the form dropped (archive-and-replace). Flag
  //      FIRST, then clear open carts, so nothing is re-added in between — the
  //      same order as the single-variant archive route. Their values are in
  //      `desiredOptions` (retained above), so step 2 leaves them intact.
  const metadataById = new Map(
    (existing.variants ?? []).map((v) => [v.id, v.metadata as Record<string, unknown> | null])
  )
  const archiveIds = archiving.map((i) => i.variant_id as string)
  if (archiveIds.length) {
    const now = new Date()
    await updateProductVariantsWorkflow(req.scope).run({
      input: {
        product_variants: archiveIds.map((id) => ({
          id,
          metadata: archiveMetadata(metadataById.get(id), actor, now),
        })),
      },
    })
    await removeFromOpenCarts(
      req.scope,
      archiveIds,
      req.scope.resolve(ContainerRegistrationKeys.LOGGER)
    )
  }

  // 1b ─ Delete never-ordered variants the form dropped. Pre-checked above;
  //      by here nothing else is holding them and the operator accepted the
  //      stock loss. `deleteProductVariantsWorkflow` also deletes each
  //      variant's inventory item, which is why the pre-check ran before it.
  const removedIds = deleting
    .map((i) => i.variant_id)
    .filter((id): id is string => Boolean(id))
  if (removedIds.length) {
    // Variants only in customers' carts may go since 2026-10-06 — take them
    // out of every open cart FIRST (customers get the "cart has changed"
    // notice), or those carts would break: Medusa refuses to refresh a cart
    // line whose variant no longer exists. Never throws.
    await removeFromOpenCarts(
      req.scope,
      removedIds,
      req.scope.resolve(ContainerRegistrationKeys.LOGGER)
    )
    await deleteProductVariantsWorkflow(req.scope).run({
      input: { ids: removedIds },
    })
  }

  // 2 ── Bring each surviving axis to its final value set. Values that remain
  //      keep their ids (the module matches on `value`), so untouched variants
  //      keep their links.
  for (const option of desiredOptions) {
    const optionId = optionIdByTitle.get(option.title)
    if (!optionId) continue // new axis — created in step 3
    await updateProductOptionsWorkflow(req.scope).run({
      input: {
        selector: { id: optionId },
        update: { title: option.title, values: option.values },
      },
    })
  }

  // 3 ── Whole axes that didn't exist before (a product that gains Printing).
  const newAxes = desiredOptions.filter((o) => !optionIdByTitle.has(o.title))
  if (newAxes.length) {
    await createProductOptionsWorkflow(req.scope).run({
      input: {
        product_options: newAxes.map((o) => ({
          product_id: req.params.id,
          title: o.title,
          values: o.values,
        })),
      },
    })
  }

  // 4 ── Whole axes the form dropped. Their variants are already gone (step 1
  //      removed every combination that used them), so this only clears the
  //      now-unreferenced option row.
  const desiredTitles = new Set(desiredOptions.map((o) => o.title))
  const droppedAxisIds = storedOptions
    .filter((o) => o?.id && o?.title && !desiredTitles.has(o.title as string))
    .map((o) => o.id as string)
  if (droppedAxisIds.length) {
    await deleteProductOptionsWorkflow(req.scope).run({
      input: { ids: droppedAxisIds },
    })
  }

  // ── Variants ───────────────────────────────────────────────────────────
  // ONE workflow run for all variants, not one per variant: a loop of runs
  // is a loop of independent transactions, so a failure partway through
  // leaves some variants repriced and others not, with no way to tell which
  // from the error the operator sees.
  // Frozen archived rows are already out of `updates`.
  if (updates.length) {
    await updateProductVariantsWorkflow(req.scope).run({
      input: {
        product_variants: updates.map((u) => ({
          id: u.id,
          sku: u.sku,
          ...(u.weight !== undefined ? { weight: u.weight } : {}),
          prices: [{ currency_code: "ghs", amount: u.price }],
        })),
      },
    })
  }

  // Created LAST, once every option value they reference exists. `buildProduct`
  // is re-used rather than hand-rolling the shape, so a variant created here is
  // identical to one created by the create route — same title convention, same
  // dimension mapping, same currency.
  if (match.addedVariants.length) {
    const addedKeys = new Set(
      match.addedVariants.map((v) => variantComboKeyV2(v.options))
    )
    const toCreate = builtVariants.filter((v) =>
      addedKeys.has(variantComboKeyV2(v.options))
    )
    if (toCreate.length) {
      const { result: createdVariants } = await createProductVariantsWorkflow(
        req.scope
      ).run({
        input: {
          product_variants: toCreate.map((v) => ({
            ...v,
            product_id: req.params.id,
          })),
        },
      })
      // Same seeding as the create route: a level at the submitted stock (0
      // when omitted) so the new variant shows up on Inventory at once.
      await seedStockLevels(
        req.scope,
        createdVariants ?? [],
        stockBySku(match.addedVariants),
        actor
      )
    }
  }

  // ── Stock changes on surviving variants (2026-10-15) ───────────────────
  // RELATIVE only, never a total: typing a total replaced stock that sales
  // had already reduced. Each change re-checks the figure the page showed at
  // write time and lands in the stock history with who made it.
  for (const adj of match.stockAdjustments) {
    if (frozen.has(adj.id)) continue
    try {
      await adjustVariantStock(req.scope, adj.id, adj.delta, adj.seen, actor)
    } catch (e) {
      if (e instanceof StaleStockError) {
        res.status(409).json({
          code: "stock_changed",
          message: `Saved, but stock for ${adj.label} was not changed: it became ${new Intl.NumberFormat("en-GH").format(e.current)} while saving. Reload the page and enter the stock change again.`,
        })
        return
      }
      throw e
    }
  }

  res.json({
    id: req.params.id,
    variants_created: match.addedVariants.length,
    variants_deleted: removedIds.length,
    variants_archived: archiveIds.length,
    stock_written_off: impact?.stock_at_risk ?? 0,
  })
}
