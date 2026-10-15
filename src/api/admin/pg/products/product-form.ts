import { CATALOG_PRODUCTS } from "../../../../scripts/catalog-data"
import { parseMoqTiers, type MoqTier } from "../../../../utils/moq-tiers"
import {
  TO_MM,
  attributeValueLabel,
  normalizeVariant,
  variantComboKeyV2,
  type AttributeInput,
  type AttributeValue,
  type StorefrontSection,
  type AttributeKind,
  type VariantInputV2,
  type VariantOptions,
} from "./attributes"

const KNOWN_SECTIONS: StorefrontSection[] = ["size", "material", "printing_colour", "type", "custom"]
const KNOWN_KINDS: AttributeKind[] = [
  "text",
  "text_options",
  "number",
  "dimensions",
  "boolean",
  "composite",
]

/**
 * Pure mapping between the admin portal's product form and Medusa's product
 * shape. No container, no query.graph — every rule here is unit-testable, same
 * pattern as `inventory/aggregate.ts` and `roles.ts`.
 *
 * ⚠ THE POINT OF THIS FILE is the metadata contract. The storefront does not
 * read a Medusa product directly — `storefront/src/lib/products.ts` builds its
 * `Product` from a specific set of metadata keys, and a product missing them
 * renders a broken customizer rather than an error. `import-catalog.ts` writes
 * that contract for the 11 client products; this writes the identical contract
 * for anything staff create in the portal, so the two cannot drift.
 *
 * The contract (see `storefront/src/lib/products.ts`):
 *   - Option TITLES are fixed as "Size" / "Material" / "Printing". The
 *     storefront's combo lookup matches on those literal titles; display names
 *     live in `metadata.option_labels`. Renaming an option title breaks the
 *     customizer silently.
 *   - `metadata.moq`, `.features`, `.materials`, `.material_facets`,
 *     `.printing`, `.option_labels`, `.starts_at`, `.tiers`.
 *   - `starts_at` is the MINIMUM variant price and is what the Settings list
 *     and storefront browse cards show. It is DERIVED here, never sent by the
 *     client — a hand-supplied one drifts the moment a price changes.
 */

/** Fixed Medusa option titles. See the contract note above. */
export const OPTION_TITLE = {
  size: "Size",
  material: "Material",
  printing: "Printing",
} as const

export type LengthUnit = "mm" | "cm" | "m" | "inches" | "feet"

export type SizeInput = {
  value: string
  length?: number | null
  width?: number | null
  height?: number | null
  unit?: LengthUnit
}

export type MaterialInput = { value: string; description?: string }

export type PrintInput = {
  value: string
  description?: string
  setupFee?: number
  perUnit?: number
}

export type VariantInput = {
  size: string
  material?: string | null
  printing?: string | null
  sku: string
  /** GHS, major units — what the operator typed. */
  price: number
  /** Unit weight in grams — see `VariantInputV2.weight`. */
  weight?: number
  /** Stocked units — see `VariantInputV2.stock`. */
  stock?: number
  /** Edit only — see `VariantInputV2.stock_adjustment`. */
  stock_adjustment?: number
  /** Edit only — see `VariantInputV2.stock_seen`. */
  stock_seen?: number
}

/** A tier as the form submits it — `label` and `maxQuantity` may be blank;
 *  `buildMetadata` normalizes through `parseMoqTiers` (sorts, auto-labels,
 *  `null`s the open end). See `utils/moq-tiers.ts` for the stored shape. */
export type MoqTierInput = {
  minQuantity: number
  maxQuantity?: number | null
  priceMultiplier: number
  label?: string
}

/**
 * ⚠ `confirm_destructive` is permission to WRITE OFF STOCK on variants this
 * save would delete, and nothing else. It can never authorise emptying a
 * customer's cart or voiding a staff reservation — `resolveVariantImpact`
 * re-checks those server-side and refuses regardless of this flag.
 */
export type ProductFormPayload = {
  confirm_destructive?: boolean
  title: string
  handle?: string
  description?: string
  category: string
  status?: "draft" | "published"
  moq?: number
  /** Quantity-bracket price multipliers. Optional; [] = flat pricing. */
  tiers?: MoqTierInput[]
  weight?: number
  features?: string[]
  optionLabels?: { size?: string; material?: string }
  sizes: SizeInput[]
  materials?: MaterialInput[]
  prints?: PrintInput[]
  /**
   * Presence of this field selects the v2 payload shape: `sizes`/`materials`/
   * `prints`/`optionLabels` are then IGNORED (not validated, not built) in
   * favour of a fully typed attribute list. See `AttributeInput`.
   */
  attributes?: AttributeInput[]
  /** Ordered public media URLs returned by Medusa's file provider. */
  images?: string[]
  /** One of \`images\`, used by cards and transactional-email thumbnails. */
  thumbnail?: string | null
  variants: (VariantInput | VariantInputV2)[]
}

/** True when the form uses the v2 typed-attributes shape. */
function isV2(form: ProductFormPayload): form is ProductFormPayload & { attributes: AttributeInput[] } {
  return form.attributes !== undefined
}


/** `Pizza Box` → `pizza-box`. Medusa requires a unique handle; a blank one
 *  here is derived rather than rejected so the operator isn't asked for a
 *  slug they have no opinion about. */
export function slugify(input: string): string {
  return input
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
}

/** Handles owned by `import-catalog.ts`.
 *
 *  ⚠ Reusing one is a DATA-LOSS trap, not a naming quibble. That script
 *  deletes every product whose handle is in its list and whose
 *  `metadata.catalog_version` is below the current one — so a portal-created
 *  "pizza-box" would be silently destroyed on the next catalog import, taking
 *  its variants and inventory with it. Rejected up front instead. */
export function isReservedHandle(handle: string): boolean {
  return CATALOG_PRODUCTS.some((p) => p.handle === handle)
}

export type ValidationError = { field: string; message: string }

/**
 * Everything that must hold before we touch the database. Returns ALL
 * failures rather than the first, so an operator fixes the form once instead
 * of submitting five times.
 *
 * ⚠ `mode` exists for exactly one rule: the reserved-handle check. It must
 * fire on CREATE (a new "pizza-box" would be destroyed by the next catalog
 * import) and must NOT fire on UPDATE (the real Pizza Box legitimately has
 * that handle — applying the create rule there would make all 11 imported
 * client products uneditable).
 */
export function validateProductForm(
  form: ProductFormPayload,
  mode: "create" | "update" = "create"
): ValidationError[] {
  const errors: ValidationError[] = []
  const push = (field: string, message: string) =>
    errors.push({ field, message })

  if (!form.title?.trim()) push("title", "Product name is required.")
  if (!form.category?.trim()) push("category", "Category is required.")

  const handle = form.handle?.trim() || slugify(form.title ?? "")
  if (!handle) {
    push("handle", "Could not derive a URL slug from this name. Enter one.")
  } else if (mode === "create" && isReservedHandle(handle)) {
    push(
      "handle",
      `"${handle}" belongs to the imported client catalog. Choose a different name or slug.`
    )
  }

  const variants = form.variants ?? []
  if (!variants.length) {
    push("variants", "At least one variant is required.")
  }
  if (variants.some((v) => !v.sku?.trim())) {
    push("variants", "Every variant needs a SKU.")
  }
  if (hasDuplicate(variants.map((v) => v.sku?.trim().toLowerCase()))) {
    push("variants", "Two variants have the same SKU.")
  }
  // A price of 0 is refused, not accepted as free: every price in this
  // catalog is a real charge, so a 0 here is an empty field the operator
  // never filled in. `import-catalog` has no zero prices either.
  if (variants.some((v) => !Number.isFinite(v.price) || v.price <= 0)) {
    push("variants", "Every variant needs a price greater than zero.")
  }
  // Unit weight is REQUIRED (2026-09-07): checkout sums `weight × quantity`
  // to pick the Yango vehicle class, and a missing weight turns that into a
  // guess. Whole grams, above zero — the unit Medusa stores and the catalog
  // import wrote. Named per variant so a 30-row matrix tells the operator
  // which one is blank.
  for (const v of variants) {
    if (!isValidWeightGrams(v.weight)) {
      push(
        "variants",
        `Variant "${v.sku ?? ""}" needs a unit weight in grams (a whole number above zero).`
      )
    }
    // Stock is OPTIONAL (an edit that omits it leaves the warehouse figure
    // alone), but when sent it is a whole unit count, 0 included — the
    // Inventory screen's stocked quantity, nothing else.
    if (v.stock !== undefined && !isValidStockUnits(v.stock)) {
      push(
        "variants",
        `Variant "${v.sku ?? ""}" stock must be a whole number of 0 or more.`
      )
    }
    // A stock CHANGE (existing variants, 2026-10-15) is a signed whole number
    // and must carry the figure the page showed, so a stale page is caught.
    const adj = v.stock_adjustment
    if (adj !== undefined) {
      if (typeof adj !== "number" || !Number.isInteger(adj)) {
        push(
          "variants",
          `Variant "${v.sku ?? ""}" stock change must be a whole number (use - to remove).`
        )
      } else if (adj !== 0 && !isValidStockUnits(v.stock_seen)) {
        push(
          "variants",
          `Variant "${v.sku ?? ""}" stock change is missing the stock it was based on. Reload the page and try again.`
        )
      }
    }
  }

  if (isV2(form)) {
    validateAttributes(form.attributes, push)
    validateVariantsV2(variants, form.attributes, push)
  } else {
    const sizes = form.sizes ?? []
    // ⚠ NO axis is mandatory. The catalog contains products with none at all —
    // Shredded Paper is a unit-only accessory with neither Size nor Material,
    // and Wrap has Material without Size. `storefront/src/lib/products.ts`
    // handles exactly that ("Unit-only accessories … fall back to one
    // pseudo-size per variant"). Requiring a size made every such product
    // uneditable: the form loaded it fine and then refused to save it. What IS
    // required is at least one variant — a product with nothing to sell.
    if (sizes.some((s) => !s.value?.trim())) {
      push("sizes", "Every size needs a label.")
    }
    if (hasDuplicate(sizes.map((s) => s.value?.trim().toLowerCase()))) {
      push("sizes", "Two sizes have the same label.")
    }
    if (hasDuplicate((form.materials ?? []).map((m) => m.value?.trim().toLowerCase()))) {
      push("materials", "Two materials have the same label.")
    }
    if (hasDuplicate((form.prints ?? []).map((p) => p.value?.trim().toLowerCase()))) {
      push("prints", "Two print options have the same label.")
    }

    // A variant must name option values that actually exist, or Medusa creates
    // it with a dangling option and the storefront's combo lookup never matches
    // it — the variant is then invisible and unbuyable, with no error anywhere.
    const sizeValues = new Set(sizes.map((s) => s.value?.trim()))
    const materialValues = new Set((form.materials ?? []).map((m) => m.value?.trim()))
    const printValues = new Set((form.prints ?? []).map((p) => p.value?.trim()))
    for (const v of variants as VariantInput[]) {
      // An empty size is legitimate when the product has no Size axis; it is
      // only an error to name a size that ISN'T on the list, or to omit one
      // when the product does have sizes.
      if (v.size?.trim() && !sizeValues.has(v.size.trim())) {
        push("variants", `Variant "${v.sku}" names a size that isn't listed.`)
      }
      if (!v.size?.trim() && sizes.length) {
        push("variants", `Variant "${v.sku}" needs a size.`)
      }
      if (v.material && !materialValues.has(v.material.trim())) {
        push("variants", `Variant "${v.sku}" names a material that isn't listed.`)
      }
      if (v.printing && !printValues.has(v.printing.trim())) {
        push("variants", `Variant "${v.sku}" names a print option that isn't listed.`)
      }
    }
  }

  if (form.moq !== undefined && (!Number.isInteger(form.moq) || form.moq < 1)) {
    push("moq", "Minimum order quantity must be a whole number of 1 or more.")
  }

  validateTiers(form.tiers ?? [], push)

  // Media must live on our own R2 domain. The portal only ever submits URLs
  // the file provider just returned, but this route is a plain authenticated
  // endpoint — without the check, anything holding an admin session could
  // point the catalog at a third-party host, and those URLs are then rendered
  // by the storefront AND embedded in outgoing invoice/confirmation emails.
  // A hostile host would get a hit-by-hit read on customer opens.
  const origin = mediaOrigin()
  if (origin) {
    for (const url of form.images ?? []) {
      if (!isAllowedMediaUrl(url, origin)) {
        push("images", `"${url}" is not a Packaging General media URL.`)
      }
    }
  }

  // The thumbnail must be one of this product's uploaded media URLs. Letting
  // a client supply an unrelated URL would make cards and receipt emails
  // render unreviewed third-party content.
  if (form.thumbnail && !(form.images ?? []).includes(form.thumbnail)) {
    push("thumbnail", "Choose a thumbnail from this product's images.")
  }

  return errors
}

/** Origin of the public media domain, taken from the same env var the file
 *  provider serves URLs from so the two can never disagree.
 *
 *  ⚠ Returns null — and the host rule then does not fire — when
 *  `R2_PUBLIC_URL` is unset. That is unreachable in a running backend: the
 *  file provider's `validateOptions` refuses to boot without it. It exists so
 *  the validator stays a pure function that unit tests can call without
 *  standing up the module. Do NOT "harden" this into a hard-coded domain;
 *  staging and production serve media from different hosts. */
export function mediaOrigin(): string | null {
  const raw = process.env.R2_PUBLIC_URL
  if (!raw) return null
  try {
    return new URL(raw).origin
  } catch {
    return null
  }
}

/** Exact-origin match. ⚠ A `startsWith` on the base URL would accept
 *  `https://media.packaginggeneral.com.evil.test/x.jpg`. */
export function isAllowedMediaUrl(url: string, origin: string): boolean {
  try {
    return new URL(url).origin === origin
  } catch {
    return false
  }
}

/**
 * MOQ tier rules. Every tier: integer min ≥ 1, max ≥ min (or open-ended),
 * multiplier in (0, 10] — above 10× is taken for a fat-fingered quantity, not
 * a price. Across tiers: brackets must not overlap (an overlap would make the
 * charged price depend on tier order, which the operator never sees) and
 * nothing may follow an open-ended tier.
 */
function validateTiers(
  tiers: MoqTierInput[],
  push: (field: string, message: string) => void
): void {
  tiers.forEach((t, i) => {
    const n = i + 1
    if (!Number.isInteger(t.minQuantity) || t.minQuantity < 1) {
      push("tiers", `Tier ${n}: min quantity must be a whole number of 1 or more.`)
    }
    if (t.maxQuantity !== undefined && t.maxQuantity !== null) {
      if (!Number.isInteger(t.maxQuantity) || t.maxQuantity < t.minQuantity) {
        push("tiers", `Tier ${n}: max quantity must be a whole number at or above the min.`)
      }
    }
    if (
      !Number.isFinite(t.priceMultiplier) ||
      t.priceMultiplier <= 0 ||
      t.priceMultiplier > 10
    ) {
      push(
        "tiers",
        `Tier ${n}: price multiplier must be above 0 and at most 10 (1.0 = base price).`
      )
    }
  })

  // Bracket rules only make sense on individually valid tiers.
  const valid = tiers.filter(
    (t) => Number.isInteger(t.minQuantity) && t.minQuantity >= 1
  )
  const sorted = [...valid].sort((a, b) => a.minQuantity - b.minQuantity)
  for (let i = 1; i < sorted.length; i++) {
    const prev = sorted[i - 1]
    const next = sorted[i]
    if (prev.minQuantity === next.minQuantity) {
      push("tiers", `Two tiers both start at ${prev.minQuantity}.`)
    } else if (prev.maxQuantity === undefined || prev.maxQuantity === null) {
      push(
        "tiers",
        `The tier starting at ${prev.minQuantity} has no maximum, so no tier can start above it.`
      )
    } else if (next.minQuantity <= prev.maxQuantity) {
      push(
        "tiers",
        `Tiers overlap: ${prev.minQuantity}-${prev.maxQuantity} and one starting at ${next.minQuantity}.`
      )
    }
  }
}

/**
 * v2 validation for `form.attributes`. Mirrors the wording style of the
 * legacy sizes/materials/prints checks: every failure is reported, not just
 * the first, and labels are recomputed via `attributeValueLabel` rather than
 * trusting the client-sent `value`.
 */
function validateAttributes(
  attributes: AttributeInput[],
  push: (field: string, message: string) => void
): void {
  const namesSeen = new Set<string>()
  attributes.forEach((attr, i) => {
    const name = attr.name?.trim()
    const label = name || `Attribute ${i + 1}`
    if (!name) {
      push("attributes", `Attribute ${i + 1} needs a name.`)
    } else {
      const key = name.toLowerCase()
      if (namesSeen.has(key)) {
        push("attributes", `Two attributes are both named "${name}".`)
      }
      namesSeen.add(key)
    }

    if (!KNOWN_SECTIONS.includes(attr.section)) {
      push("attributes", `"${label}" has an unrecognised section.`)
    }
    if (!KNOWN_KINDS.includes(attr.kind)) {
      push("attributes", `"${label}" has an unrecognised kind.`)
    }
    if (attr.kind === "composite" && !(attr.fields ?? []).length) {
      push("attributes", `"${label}" is a composite attribute and needs at least one field.`)
    }

    const labelsSeen = new Set<string>()
    for (const v of attr.values ?? []) {
      const valueLabel = attributeValueLabel(attr, v)
      if (!valueLabel) continue
      const key = valueLabel.trim().toLowerCase()
      if (labelsSeen.has(key)) {
        push("attributes", `"${label}" has two values labelled "${valueLabel}".`)
      }
      labelsSeen.add(key)
    }
  })
}

/**
 * v2 sibling of the legacy "dangling option value" check: every normalized
 * variant's option keys must name an existing attribute, and every value
 * must be one of that attribute's recomputed labels — or Medusa creates a
 * variant the storefront's combo lookup can never match.
 */
function validateVariantsV2(
  variants: (VariantInput | VariantInputV2)[],
  attributes: AttributeInput[],
  push: (field: string, message: string) => void
): void {
  const attrByName = new Map(
    attributes
      .filter((a) => a.name?.trim())
      .map((a) => [a.name.trim(), a] as const)
  )

  for (const raw of variants) {
    const v = normalizeVariant(raw)
    for (const [optName, optValue] of Object.entries(v.options)) {
      const attr = attrByName.get(optName.trim())
      if (!attr) {
        push("variants", `Variant "${v.sku}" names an attribute ("${optName}") that isn't listed.`)
        continue
      }
      const labels = (attr.values ?? [])
        .map((val) => attributeValueLabel(attr, val))
        .filter((l) => l !== "")
      if (!labels.includes(optValue)) {
        push(
          "variants",
          `Variant "${v.sku}" names a value ("${optValue}") for "${optName}" that isn't listed.`
        )
      }
    }
  }
}

function hasDuplicate(values: (string | undefined)[]): boolean {
  const seen = new Set<string>()
  for (const v of values) {
    if (!v) continue
    if (seen.has(v)) return true
    seen.add(v)
  }
  return false
}

export type BuiltProduct = {
  title: string
  handle: string
  description: string
  status: "draft" | "published"
  weight?: number
  images: { url: string }[]
  thumbnail?: string
  metadata: Record<string, unknown>
  options: { title: string; values: string[] }[]
  variants: {
    title: string
    sku: string
    options: Record<string, string>
    prices: { currency_code: string; amount: number }[]
    /** Grams. Always present after validation; optional in the type only so
     *  a legacy fixture without one still type-checks. */
    weight?: number
    length?: number
    width?: number
    height?: number
  }[]
}

/**
 * Form → the product shape `createProductsWorkflow` takes (minus the ids the
 * route resolves: category, shipping profile, sales channel).
 *
 * Currency is hard-coded "ghs" to match `import-catalog.ts`. This is a
 * single-region Ghana store; a second currency is a pricing decision, not a
 * form field.
 */
export function buildProduct(
  form: ProductFormPayload,
  currencyCode = "ghs"
): BuiltProduct {
  const handle = form.handle?.trim() || slugify(form.title)

  if (isV2(form)) {
    return buildProductV2(form, handle, currencyCode)
  }

  const sizes = form.sizes ?? []
  const materials = form.materials ?? []
  const prints = form.prints ?? []

  // Only axes that actually have values become options. A product with one
  // material and no printing must NOT carry empty option arrays — Medusa
  // would demand a value for them on every variant.
  const options: { title: string; values: string[] }[] = [
    { title: OPTION_TITLE.size, values: sizes.map((s) => s.value.trim()) },
  ]
  if (materials.length) {
    options.push({
      title: OPTION_TITLE.material,
      values: materials.map((m) => m.value.trim()),
    })
  }
  if (prints.length) {
    options.push({
      title: OPTION_TITLE.printing,
      values: prints.map((p) => p.value.trim()),
    })
  }

  const dimsBySize = new Map(sizes.map((s) => [s.value.trim(), s]))

  const variants = ((form.variants ?? []) as VariantInput[]).map((v) => {
    const size = v.size.trim()
    const opts: Record<string, string> = { [OPTION_TITLE.size]: size }
    if (materials.length && v.material) {
      opts[OPTION_TITLE.material] = v.material.trim()
    }
    if (prints.length && v.printing) {
      opts[OPTION_TITLE.printing] = v.printing.trim()
    }

    const dims = toMillimetres(dimsBySize.get(size))

    return {
      // Matches import-catalog's variant titles: the option values joined,
      // which is what the Orders screen and emails show for a line item.
      title: Object.values(opts).join(" / "),
      sku: v.sku.trim(),
      options: opts,
      prices: [{ currency_code: currencyCode, amount: v.price }],
      ...(isValidWeightGrams(v.weight) ? { weight: v.weight } : {}),
      ...dims,
    }
  })

  return {
    title: form.title.trim(),
    handle,
    description: form.description?.trim() ?? "",
    status: form.status ?? "draft",
    ...productWeight(variants, form.weight),
    images: (form.images ?? []).map((url) => ({ url })),
    ...(form.thumbnail ? { thumbnail: form.thumbnail } : {}),
    options,
    variants,
    metadata: buildMetadata(form, variants),
  }
}

/**
 * v2 attribute-payload build. Value labels are RECOMPUTED here via
 * `attributeValueLabel` — the client-sent `value` on each `AttributeInput` is
 * advisory only — and attributes with zero labelled values are dropped
 * entirely rather than becoming an option Medusa would reject.
 */
function buildProductV2(
  form: ProductFormPayload & { attributes: AttributeInput[] },
  handle: string,
  currencyCode: string
): BuiltProduct {
  // Recompute every value's label server-side and drop the empties, once,
  // so validation, options and metadata all agree on the same labels.
  const attributesWithLabels = form.attributes.map((attr) => ({
    ...attr,
    values: (attr.values ?? [])
      .map((v) => ({ ...v, value: attributeValueLabel(attr, v) }))
      .filter((v) => v.value !== ""),
  }))

  const options = attributesWithLabels
    .filter((attr) => attr.values.length > 0)
    .map((attr) => ({ title: attr.name.trim(), values: attr.values.map((v) => v.value) }))

  // Any attribute's selected value can carry dims, not just `kind ===
  // "dimensions"` ones — a converted legacy Size is `text_options` but its
  // values still carry length/width/height. Same all-three-or-none rule.
  const variants = (form.variants ?? []).map((raw) => {
    const v = normalizeVariant(raw)
    const opts: Record<string, string> = { ...v.options }

    // Variant dims come from whichever selected value carries them — the
    // first attribute whose selected value has all three measurements.
    let dims: Partial<{ length: number; width: number; height: number }> = {}
    for (const attr of attributesWithLabels) {
      const selectedLabel = opts[attr.name.trim()]
      if (!selectedLabel) continue
      const value = attr.values.find((val) => val.value === selectedLabel)
      if (!value) continue
      const factor = TO_MM[(value.metric as keyof typeof TO_MM) ?? "mm"]
      const l = value.length ? Math.round(value.length * factor) : 0
      const w = value.width ? Math.round(value.width * factor) : 0
      const h = value.height ? Math.round(value.height * factor) : 0
      if (l && w && h) {
        dims = { length: l, width: w, height: h }
        break
      }
    }

    return {
      title: Object.values(opts).join(" / "),
      sku: v.sku.trim(),
      options: opts,
      prices: [{ currency_code: currencyCode, amount: v.price }],
      ...(isValidWeightGrams(v.weight) ? { weight: v.weight } : {}),
      ...dims,
    }
  })

  return {
    title: form.title.trim(),
    handle,
    description: form.description?.trim() ?? "",
    status: form.status ?? "draft",
    ...productWeight(variants, form.weight),
    images: (form.images ?? []).map((url) => ({ url })),
    ...(form.thumbnail ? { thumbnail: form.thumbnail } : {}),
    options,
    variants,
    metadata: buildMetadata(form, variants, attributesWithLabels),
  }
}

// ── Medusa → form (the edit path) ─────────────────────────────────────────

export type RawProductVariant = {
  id: string
  title?: string | null
  sku?: string | null
  weight?: number | null
  length?: number | null
  width?: number | null
  height?: number | null
  options?: { option?: { title?: string | null } | null; value?: string | null }[] | null
  prices?: { currency_code?: string | null; amount?: number | null }[] | null
  /** Read for the archive flag (`utils/archive.ts`); never written here. */
  metadata?: Record<string, unknown> | null
  /** The variant's inventory item(s) with their per-location levels — a LIST
   *  even for one item, as `query.graph` returns `variants.inventory`. Absent
   *  when the caller did not select it, or when the variant is not
   *  stock-managed. */
  inventory?:
    | {
        id?: string | null
        location_levels?: { stocked_quantity?: number | null }[] | null
      }[]
    | null
}

export type RawProduct = {
  id: string
  title?: string | null
  handle?: string | null
  description?: string | null
  status?: string | null
  weight?: number | null
  thumbnail?: string | null
  images?: { url?: string | null }[] | null
  metadata?: Record<string, unknown> | null
  categories?: { name?: string | null }[] | null
  /** `id` is selected only by the UPDATE path, which needs it to target an
   *  individual option with `updateProductOptionsWorkflow`. */
  options?:
    | {
        id?: string | null
        title?: string | null
        values?: { value?: string | null }[] | null
      }[]
    | null
  variants?: RawVariantWithPrices[] | null
}

/** A variant as `query.graph` returns it, where prices arrive under
 *  `price_set.prices` rather than a flat `prices` array. */
export type RawVariantWithPrices = RawProductVariant & {
  price_set?: { prices?: { currency_code?: string | null; amount?: number | null }[] | null } | null
}

/**
 * Live product → the shape the form edits.
 *
 * ⚠ Option VALUES are read back from `product.options`, not from the distinct
 * values present on variants. A product can legitimately carry an option value
 * no variant uses (a size that sold out and was unlinked), and deriving the
 * list from variants would silently drop it — the operator would then save the
 * form and destroy a value they never chose to remove.
 *
 * Descriptions, setup fees and per-unit charges live only in metadata (Medusa
 * option values are bare strings), so they are re-joined here by value. A
 * value with no metadata entry comes back with empty descriptors rather than
 * being dropped.
 */
export function toProductForm(product: RawProduct): ProductFormPayload & {
  id: string
  variantIds: Record<string, string>
} {
  const metadata = product.metadata ?? {}
  const optionValues = (title: string): string[] => {
    const opt = (product.options ?? []).find((o) => o.title === title)
    return (opt?.values ?? [])
      .map((v) => v?.value)
      .filter((v): v is string => !!v)
  }

  const materialsMeta = asRecordArray(metadata.materials)
  const printingMeta = asRecordArray(metadata.printing)
  const labels = (metadata.option_labels ?? {}) as Record<string, unknown>

  // Dimensions live on VARIANTS in Medusa but belong to the Size axis in this
  // form. The first variant carrying dimensions for a given size defines them;
  // variants of the same size always share dimensions by construction
  // (`buildProduct` writes them from the size).
  const dimsBySize = new Map<string, { length: number; width: number; height: number }>()
  for (const v of product.variants ?? []) {
    const size = optionValueOf(v, OPTION_TITLE.size)
    if (!size || dimsBySize.has(size)) continue
    if (v.length && v.width && v.height) {
      dimsBySize.set(size, { length: v.length, width: v.width, height: v.height })
    }
  }

  const optionLabels = {
    // Capitalised first — that is what the catalog and the storefront use.
    // The lowercase fallback recovers labels written by the brief window in
    // which this file had the casing wrong.
    size: pickLabel(labels, "Size", "size") ?? OPTION_TITLE.size,
    material: pickLabel(labels, "Material", "material") ?? OPTION_TITLE.material,
  }

  const sizes: SizeInput[] = optionValues(OPTION_TITLE.size).map((value) => ({
    value,
    // Stored in mm (see `toMillimetres`), so the form opens in mm and a
    // round trip cannot rescale a dimension by 10×.
    unit: "mm" as LengthUnit,
    ...(dimsBySize.get(value) ?? {}),
  }))
  const materials: MaterialInput[] = optionValues(OPTION_TITLE.material).map((value) => ({
    value,
    description: String(
      materialsMeta.find((m) => m.value === value)?.description ?? ""
    ),
  }))
  const prints: PrintInput[] = optionValues(OPTION_TITLE.printing).map((value) => {
    const meta = printingMeta.find((p) => p.value === value)
    return {
      value,
      description: String(meta?.description ?? ""),
      setupFee: Number(meta?.setupFee ?? 0) || 0,
      perUnit: Number(meta?.perUnit ?? 0) || 0,
    }
  })

  // v2 variant shape: each variant's REAL option values, whatever axes the
  // product actually has (not just Size/Material/Printing) — a legacy
  // product's variants carry exactly those three, so this subsumes the old
  // shape without a separate code path.
  const variantsV2: VariantInputV2[] = (product.variants ?? []).map((v) => {
    const options: VariantOptions = {}
    for (const o of v.options ?? []) {
      const title = o?.option?.title?.trim()
      const value = o?.value?.trim()
      if (title && value) options[title] = value
    }
    // A variant saved before weights were required has none of its own;
    // the product weight (which every imported product has) pre-fills it so
    // the editor opens confirmable rather than blank.
    const weight = v.weight ?? product.weight ?? undefined
    const stock = stockedQuantityOf(v)
    return {
      options,
      sku: v.sku ?? "",
      price: priceOf(v),
      ...(weight != null ? { weight } : {}),
      ...(stock !== undefined ? { stock } : {}),
    }
  })

  // ⚠ Keyed by combo, not sku — mirrors `matchVariants`' reasoning: this is
  // the identity later tasks (variant matching) key off, and it must survive
  // a variant with no SKU (which a sku-keyed map silently drops).
  const variantIds: Record<string, string> = {}
  ;(product.variants ?? []).forEach((v, i) => {
    variantIds[variantComboKeyV2(variantsV2[i].options)] = v.id
  })

  const attributesMeta = metadata.pg_attributes

  const attributes: AttributeInput[] = Array.isArray(attributesMeta)
    ? joinAttributesToOptions(attributesMeta as AttributeInput[], optionValues)
    : legacyAttributesFrom(sizes, materials, prints, optionLabels)

  return {
    id: product.id,
    title: product.title ?? "",
    handle: product.handle ?? "",
    description: product.description ?? "",
    category: product.categories?.[0]?.name ?? "",
    status: product.status === "published" ? "published" : "draft",
    moq: Number(metadata.moq ?? 1) || 1,
    tiers: parseMoqTiers(metadata.tiers),
    weight: product.weight ?? undefined,
    images: (product.images ?? [])
      .map((image) => image.url)
      .filter((url): url is string => !!url),
    thumbnail: product.thumbnail ?? null,
    features: (Array.isArray(metadata.features) ? metadata.features : []).map(String),
    optionLabels,
    // Legacy fields — kept populated exactly as before so nothing downstream
    // of the (still-live) legacy admin UI breaks during the deploy window.
    sizes,
    materials,
    prints,
    // `attributes` is ALWAYS populated: re-joined from `pg_attributes` when
    // present, else converted loss-free from the legacy fields above.
    attributes,
    variants: variantsV2,
    variantIds,
  }
}

/**
 * `pg_attributes`-present path. `product.options` stays the source of truth
 * for WHICH value labels exist on each axis — a label present on the option
 * but missing a typed entry in `pg_attributes` (an unlinked/sold-out value)
 * becomes a bare `{ value }` rather than vanishing, mirroring the legacy
 * `sizes`/`materials`/`prints` rule above.
 *
 * An attribute with no matching option (nothing selected it, or it carried
 * zero values when last saved) has nothing to re-join against and is
 * returned unchanged.
 */
function joinAttributesToOptions(
  attrs: AttributeInput[],
  optionValues: (title: string) => string[]
): AttributeInput[] {
  return attrs.map((attr) => {
    const optionLabels = optionValues(attr.name?.trim() ?? "")
    if (!optionLabels.length) return attr

    // ⚠ ORDER comes from `pg_attributes`, never from the option. `query.graph`
    // returns option values in no fixed order, and every save writes this
    // list back as `pg_attributes` — which orders the storefront's choices.
    // Taking the option's order shuffled a product's sizes a little more on
    // each save (seen 2026-10-06: 10/12/14/16 → 14/16/11/12/10 in two saves).
    // Labels with no typed entry keep their option order, after the rest.
    const rank = (label: string) => {
      const i = (attr.values ?? []).findIndex(
        (v) => attributeValueLabel(attr, v) === label
      )
      return i === -1 ? Number.MAX_SAFE_INTEGER : i
    }
    const labels = optionLabels
      .map((label, i) => ({ label, i }))
      .sort((a, b) => rank(a.label) - rank(b.label) || a.i - b.i)
      .map((x) => x.label)

    const values: AttributeValue[] = labels.map((label) => {
      const match = (attr.values ?? []).find(
        (v) => attributeValueLabel(attr, v) === label
      )
      return match ?? { value: label }
    })
    return { ...attr, values }
  })
}

/**
 * No `pg_attributes` → convert the legacy metadata this same function already
 * derives into typed attributes, loss-free. Reuses the already-computed
 * `sizes`/`materials`/`prints` (authored value strings, not re-derived) so
 * `attributeValueLabel`'s text_options branch — which returns the trimmed
 * authored `value` verbatim — reproduces the exact same combo identity
 * (`variantComboKeyV2`) the live variants already carry. The first save off
 * this conversion must therefore be a no-op on identity, never a rename.
 */
function legacyAttributesFrom(
  sizes: SizeInput[],
  materials: MaterialInput[],
  prints: PrintInput[],
  optionLabels: { size?: string; material?: string }
): AttributeInput[] {
  const attributes: AttributeInput[] = []

  if (sizes.length) {
    const customLabel = optionLabels.size?.trim()
    attributes.push({
      section: "size",
      // Identity stays the REAL Medusa option title — stored variants' option
      // maps are keyed by "Size", not by whatever heading the operator chose.
      // The customised heading (if any) goes on `label`, never on `name`.
      name: OPTION_TITLE.size,
      kind: "text_options",
      ...(customLabel && customLabel !== OPTION_TITLE.size ? { label: customLabel } : {}),
      values: sizes.map((s) => ({
        value: s.value,
        length: s.length ?? null,
        width: s.width ?? null,
        height: s.height ?? null,
        metric: "mm",
      })),
    })
  }

  if (materials.length) {
    const customLabel = optionLabels.material?.trim()
    attributes.push({
      section: "material",
      name: OPTION_TITLE.material,
      kind: "text_options",
      ...(customLabel && customLabel !== OPTION_TITLE.material ? { label: customLabel } : {}),
      values: materials.map((m) => ({ value: m.value, description: m.description })),
    })
  }

  if (prints.length) {
    attributes.push({
      // Fee editors only render for `printing_colour`, and the storefront
      // heading is wrong on `type` — the legacy conversion must land on the
      // same section a native v2 Printing attribute would use.
      section: "printing_colour",
      name: OPTION_TITLE.printing,
      kind: "text_options",
      values: prints.map((p) => ({
        value: p.value,
        description: p.description,
        setupFee: p.setupFee,
        perUnit: p.perUnit,
      })),
    })
  }

  return attributes
}

// ── Matching a submitted form back onto stored variants ───────────────────

/**
 * "24mm / Window" — how the portal labels a row, so an error names what the
 * operator is looking at. Non-empty values are joined in ATTRIBUTE-NAME
 * sorted order — the same order `variantComboKeyV2` sorts by — so the label
 * is deterministic for any number of axes without needing to know which axis
 * is "first" for a given product. An option-less product has no label to
 * give: `"the single variant"`.
 */
export function comboLabel(options: VariantOptions): string {
  const parts = Object.entries(options)
    .map(([name, value]) => [name.trim(), (value ?? "").trim()] as const)
    .filter(([, value]) => value !== "")
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([, value]) => value)
  return parts.length ? parts.join(" / ") : "the single variant"
}

export type VariantUpdate = { id: string; sku: string; price: number; weight?: number }

export type VariantMatch = {
  /** Submitted rows paired with the stored variant they belong to. */
  updates: VariantUpdate[]
  /** Submitted combinations no stored variant has — an ADD. Labels only. */
  added: string[]
  /** Stored combinations the form didn't submit — a REMOVE. Labels only. */
  removed: string[]
  /** Stored combinations whose variant id couldn't be resolved. */
  unresolved: string[]
  /**
   * The same ADDs, carrying the submitted row so the caller can actually
   * create them. Parallel to `added` — same order, same length.
   */
  addedVariants: VariantInputV2[]
  /**
   * The same REMOVEs, carrying the stored variant id so the caller can look up
   * what destroying it would cost (stock, reservations, live carts) and then
   * delete it. Parallel to `removed`.
   *
   * ⚠ `id` is optional for the same reason `unresolved` exists: a stored
   * variant with no SKU cannot be resolved to an id. A removal with no id must
   * never be treated as "nothing to delete" — it is a removal that CANNOT be
   * performed safely, and the route refuses the save.
   */
  removedVariants: { id?: string; label: string }[]
  /**
   * Stock CHANGES for matched rows (2026-10-15): a signed delta plus the
   * figure the page showed. Applied relatively and recorded in the stock
   * history. An existing variant's stock is never SET to a total any more —
   * typing a total replaced stock that sales had already reduced.
   */
  stockAdjustments: { id: string; label: string; delta: number; seen: number }[]
  /**
   * Rows where the page's figure no longer matches the stock now: a change
   * typed against a moved level, or an older page still sending an absolute
   * `stock` that differs. The route refuses the whole save before writing.
   */
  staleStock: { label: string; seen: number; current: number }[]
}

/**
 * Pair every submitted variant with the stored variant that carries the same
 * option values.
 *
 * ⚠ THIS EXISTS BECAUSE POSITION IS NOT AN IDENTITY. The update route used to
 * pair `form.variants[i]` with `stored.variants[i]`, which assumed the portal
 * submits rows in the order `query.graph` returns them. It does not — and
 * neither order is guaranteed in the first place. The portal renders one row
 * per option COMBINATION (each axis in the order its values come back on
 * `product.options`), while the query returns variants in database order,
 * which an UPDATE can move.
 *
 * For Packaging Tape the two used to be exact reverses, so saving the form
 * wrote PG-ACC-004's SKU onto PG-ACC-001's row and Postgres rejected the
 * whole update with "Product variant with sku: PG-ACC-004, already exists."
 * The unique index was the only thing standing between a reordered read and
 * four silently swapped prices.
 *
 * The combination is stable for as long as the form is open: option values
 * cannot be added, removed or renamed while editing (the portal locks them,
 * and this route refuses a submission that changes the set anyway).
 *
 * Both `submitted` and `stored.variants` accept either the legacy
 * size/material/printing shape or the v2 options-map shape —
 * `normalizeVariant` converts either to `VariantInputV2` before this
 * function keys anything, and `stored.variantIds` is always keyed by
 * `variantComboKeyV2` of the NORMALIZED options (that's what `toProductForm`
 * writes — see its note there).
 *
 * Reports rather than decides: adds, removals and unresolvable rows come back
 * for the route to refuse with its own wording. Nothing is silently dropped —
 * a row this cannot place must fail the save, not write some variants and
 * leave others behind.
 */
export function matchVariants(
  submitted: (VariantInput | VariantInputV2)[],
  stored: { variants: (VariantInput | VariantInputV2)[]; variantIds: Record<string, string> }
): VariantMatch {
  // Consumed as it matches, so what's left at the end is exactly the set the
  // form dropped — and two rows on the same combination can't both claim it.
  const pending = new Map<string, { id?: string; label: string; stock?: number }>()
  for (const raw of stored.variants) {
    const v = normalizeVariant(raw)
    const key = variantComboKeyV2(v.options)
    if (pending.has(key)) continue
    pending.set(key, {
      id: stored.variantIds[key],
      label: comboLabel(v.options),
      ...(v.stock !== undefined ? { stock: v.stock } : {}),
    })
  }

  const updates: VariantUpdate[] = []
  const added: string[] = []
  const addedVariants: VariantInputV2[] = []
  const unresolved: string[] = []
  const stockAdjustments: VariantMatch["stockAdjustments"] = []
  const staleStock: VariantMatch["staleStock"] = []

  for (const raw of submitted) {
    const v = normalizeVariant(raw)
    const key = variantComboKeyV2(v.options)
    const match = pending.get(key)
    if (!match) {
      added.push(comboLabel(v.options))
      addedVariants.push(v)
      continue
    }
    pending.delete(key)
    if (!match.id) {
      unresolved.push(match.label)
      continue
    }
    updates.push({
      id: match.id,
      sku: v.sku.trim(),
      price: v.price,
      ...(v.weight !== undefined ? { weight: v.weight } : {}),
    })
    // `match.stock` is the level NOW (toProductForm reads it at save time).
    const current = match.stock
    if (current !== undefined) {
      if (v.stock_adjustment !== undefined && v.stock_adjustment !== 0) {
        const seen = v.stock_seen as number // validated present when non-zero
        if (seen !== current) {
          staleStock.push({ label: match.label, seen, current })
        } else {
          stockAdjustments.push({ id: match.id, label: match.label, delta: v.stock_adjustment, seen })
        }
      } else if (v.stock !== undefined && v.stock !== current) {
        // An older page sending a total: never written, refused as stale.
        staleStock.push({ label: match.label, seen: v.stock, current })
      }
    }
  }

  const removedVariants = [...pending.values()].map((p) => ({
    id: p.id,
    label: p.label,
  }))

  return {
    updates,
    added,
    addedVariants,
    unresolved,
    removed: removedVariants.map((p) => p.label),
    removedVariants,
    stockAdjustments,
    staleStock,
  }
}

/**
 * Archive-and-replace (2026-10-06, client): a variant customers have ordered
 * is ARCHIVED rather than deleted when the form drops it, so its option
 * values must stay on the product — Medusa's option update REPLACES the value
 * list, and a value missing from it is deleted with the archived variant left
 * holding nothing (silent corruption; see the route's step-order note).
 *
 * Adds back, per attribute, every value a `retained` variant still uses that
 * the form no longer lists, reusing the STORED typed value (dimensions etc.
 * derive their label from typed fields, so a bare `{ value }` would label as
 * "" and be dropped by `buildProduct`).
 *
 * `missingAxes`: titles a retained variant uses that the form removed
 * entirely, or whose value can't be reproduced. Medusa requires every new
 * variant to carry a value for EVERY product option, so an ordered variant
 * can't keep an attribute its replacements don't have. The route refuses.
 */
export function retainArchivedValues(
  formAttributes: AttributeInput[],
  storedAttributes: AttributeInput[],
  retained: VariantOptions[]
): { attributes: AttributeInput[]; missingAxes: string[] } {
  const attributes = formAttributes.map((a) => ({ ...a, values: [...(a.values ?? [])] }))
  const missing = new Set<string>()
  const byName = (list: AttributeInput[], name: string) =>
    list.find((a) => (a.name ?? "").trim() === name)

  for (const options of retained) {
    for (const [rawTitle, rawValue] of Object.entries(options)) {
      const title = rawTitle.trim()
      const label = (rawValue ?? "").trim()
      if (!title || !label) continue
      const attr = byName(attributes, title)
      if (!attr) {
        missing.add(title)
        continue
      }
      if (attr.values.some((v) => attributeValueLabel(attr, v) === label)) continue
      const stored = byName(storedAttributes, title)
      const typed = stored?.values?.find((v) => attributeValueLabel(stored, v) === label)
      const candidate: AttributeValue = typed ? { ...typed } : { value: label }
      if (attributeValueLabel(attr, candidate) !== label) {
        missing.add(title)
        continue
      }
      // Back in its stored place (before the next stored value the form still
      // lists), so an Unarchive later doesn't move it to the end of the list.
      const storedLabels = (stored?.values ?? []).map((v) => attributeValueLabel(stored!, v))
      const after = storedLabels.slice(storedLabels.indexOf(label) + 1)
      const at = attr.values.findIndex((v) => after.includes(attributeValueLabel(attr, v)))
      if (at === -1 || storedLabels.indexOf(label) === -1) attr.values.push(candidate)
      else attr.values.splice(at, 0, candidate)
    }
  }
  return { attributes, missingAxes: [...missing] }
}

/** New variants whose SKU an ARCHIVED variant already holds. An archived
 *  variant keeps its SKU (past orders and reports carry it), so the
 *  replacement needs its own (client, 2026-10-06). Case-insensitive, like the
 *  form's duplicate check. Returns `[newSku, archivedLabel]` pairs. */
export function skusHeldByArchived(
  added: { sku: string }[],
  archived: { sku?: string | null; label: string }[]
): [string, string][] {
  const held = new Map<string, string>()
  for (const a of archived) {
    const sku = (a.sku ?? "").trim().toLowerCase()
    if (sku) held.set(sku, a.label)
  }
  return added
    .map((v) => v.sku.trim())
    .filter((sku) => held.has(sku.toLowerCase()))
    .map((sku) => [sku, held.get(sku.toLowerCase())!] as [string, string])
}

export type ArchivedVariantPlan = {
  /** Removals that still need the impact check (archive or delete). */
  removals: { id?: string; label: string }[]
  /** Already-archived variants the form left out. Kept as they are: leaving
   *  one out is never a request to delete it. Their values stay on the
   *  product. */
  kept: { id: string; label: string; options: VariantOptions }[]
  /** Archived variants the form submitted. Nothing is written to them
   *  (price, weight, SKU, stock), whatever the row carried: the portal shows
   *  them read-only, and restoring one is the variant Unarchive route. */
  frozenIds: string[]
}

/**
 * Sorts a matched save's ARCHIVED variants out of the ordinary flow
 * (archive-and-replace, 2026-10-06). Pure; the route acts on the result.
 */
export function planArchivedVariants(
  match: Pick<VariantMatch, "updates" | "removedVariants">,
  stored: { variants: (VariantInput | VariantInputV2)[]; variantIds: Record<string, string> },
  archivedIds: ReadonlySet<string>
): ArchivedVariantPlan {
  const optionsById = new Map<string, VariantOptions>()
  for (const raw of stored.variants) {
    const v = normalizeVariant(raw)
    const id = stored.variantIds[variantComboKeyV2(v.options)]
    if (id) optionsById.set(id, v.options)
  }

  const removals: ArchivedVariantPlan["removals"] = []
  const kept: ArchivedVariantPlan["kept"] = []
  for (const r of match.removedVariants) {
    if (r.id && archivedIds.has(r.id)) {
      kept.push({ id: r.id, label: r.label, options: optionsById.get(r.id) ?? {} })
    } else {
      removals.push(r)
    }
  }
  const frozenIds = match.updates.map((u) => u.id).filter((id) => archivedIds.has(id))
  return { removals, kept, frozenIds }
}

function pickLabel(
  labels: Record<string, unknown>,
  ...keys: string[]
): string | null {
  for (const k of keys) {
    const v = labels[k]
    if (typeof v === "string" && v.trim()) return v
  }
  return null
}

function optionValueOf(v: RawProductVariant, title: string): string | null {
  return (
    (v.options ?? []).find((o) => o.option?.title === title)?.value ?? null
  )
}

/** GHS price in major units. `query.graph` nests prices under `price_set`;
 *  the REST admin API returns a flat `prices` array. Both are accepted so the
 *  mapper works whichever the caller used. */
function priceOf(v: RawVariantWithPrices): number {
  const list = v.price_set?.prices ?? v.prices ?? []
  const ghs = list.find((p) => p?.currency_code === "ghs") ?? list[0]
  return Number(ghs?.amount ?? 0) || 0
}

function asRecordArray(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value)
    ? value.filter((v): v is Record<string, unknown> => !!v && typeof v === "object")
    : []
}

/** Whole grams above zero. */
export function isValidWeightGrams(weight: unknown): weight is number {
  return typeof weight === "number" && Number.isInteger(weight) && weight > 0
}

/** Submitted SKU → stocked units to seed, for variants being CREATED. An
 *  omitted stock is 0: a new variant nobody stocked is correctly unbuyable
 *  (the storefront hard-blocks at 0) rather than invented into existence.
 *  Keyed by trimmed SKU because that is the only handle a just-created
 *  variant's inventory item carries back. */
export function stockBySku(
  variants: (VariantInput | VariantInputV2)[]
): Map<string, number> {
  const map = new Map<string, number>()
  for (const v of variants) {
    const sku = v.sku?.trim()
    if (!sku) continue
    map.set(sku, isValidStockUnits(v.stock) ? v.stock : 0)
  }
  return map
}

/** Whole units, zero included — a product can legitimately be out of stock. */
export function isValidStockUnits(stock: unknown): stock is number {
  return typeof stock === "number" && Number.isInteger(stock) && stock >= 0
}

/** The variant's stocked quantity, summed over its inventory items' levels
 *  (one item, one warehouse in practice). `undefined` when the variant has no
 *  inventory item at all — it is not stock-managed and the form must not
 *  offer to stock it. An item with no level yet is simply 0. */
function stockedQuantityOf(v: RawProductVariant): number | undefined {
  const items = v.inventory
  if (!items || !items.length) return undefined
  let total = 0
  for (const item of items) {
    for (const level of item?.location_levels ?? []) {
      total += Number(level?.stocked_quantity ?? 0) || 0
    }
  }
  return total
}

/** Product-level weight = the HEAVIEST variant. Medusa's product weight is
 *  informational, but two readers still fall back to it (the Yango
 *  provider's item weight, and the edit-form pre-fill above), so it must be
 *  a conservative real number, never stale. Falls back to the form's own
 *  product weight only when no variant carries one (legacy payloads). */
function productWeight(
  variants: BuiltProduct["variants"],
  formWeight: number | undefined
): { weight?: number } {
  const weights = variants
    .map((v) => v.weight)
    .filter((w): w is number => isValidWeightGrams(w))
  if (weights.length) return { weight: Math.max(...weights) }
  return formWeight ? { weight: formWeight } : {}
}

/** cm/m converted to mm — the unit `import-catalog` stores and the storefront
 *  renders ("300 × 200 × 150 mm"). A size with no dimensions (tape, stuffing)
 *  contributes nothing rather than three zeroes, which would render as
 *  "0 × 0 × 0 mm". */
function toMillimetres(size: SizeInput | undefined) {
  if (!size) return {}
  const factor = TO_MM[size.unit ?? "mm"]
  const l = size.length ? Math.round(size.length * factor) : 0
  const w = size.width ? Math.round(size.width * factor) : 0
  const h = size.height ? Math.round(size.height * factor) : 0
  return l && w && h ? { length: l, width: w, height: h } : {}
}

function buildMetadata(
  form: ProductFormPayload,
  variants: BuiltProduct["variants"],
  attributesWithLabels?: AttributeInput[]
): Record<string, unknown> {
  const prices = variants.map((v) => v.prices[0]?.amount ?? 0).filter((n) => n > 0)

  // Attributes titled EXACTLY "Material" / "Printing" derive the legacy keys
  // the ALREADY-SHIPPED storefront parser still reads off each `pg_attributes`
  // value — `description`/`setupFee`/`perUnit` are real `AttributeValue`
  // fields now, so they're read straight off the value rather than defaulted.
  const materialAttr = attributesWithLabels?.find((a) => a.name.trim() === "Material")
  const printingAttr = attributesWithLabels?.find((a) => a.name.trim() === "Printing")

  const materials = attributesWithLabels
    ? (materialAttr?.values ?? []).map((v) => ({
        value: v.value,
        description: v.description?.trim() ?? "",
      }))
    : (form.materials ?? []).map((m) => ({
        value: m.value.trim(),
        description: m.description?.trim() ?? "",
      }))

  const printing = attributesWithLabels
    ? (printingAttr?.values ?? []).map((v) => ({
        value: v.value,
        description: v.description?.trim() ?? "",
        setupFee: v.setupFee ?? 0,
        perUnit: v.perUnit ?? 0,
      }))
    : (form.prints ?? []).map((p) => ({
        value: p.value.trim(),
        description: p.description?.trim() ?? "",
        setupFee: p.setupFee ?? 0,
        perUnit: p.perUnit ?? 0,
      }))

  return {
    // ⚠ NO `catalog_version`. That key marks a product as owned by
    // `import-catalog.ts`, which DELETES anything carrying a version below
    // the current one. A portal-created product must never claim to be part
    // of that managed set — `isReservedHandle` keeps it out of the script's
    // handle filter, and omitting this keeps it out of the version sweep too.
    //
    // Not a placeholder either: unlike the imported catalog (whose prices
    // arrived without client sheets), these numbers were typed by a person
    // who meant them, so the Settings list shows no "not final" badge.
    pricing_placeholder: false,
    moq: form.moq ?? 1,
    starts_at: prices.length ? Math.min(...prices) : 0,
    features: form.features?.filter((f) => f.trim()) ?? [],
    materials,
    // Facets split ONE Material axis into several customizer sections (RSC's
    // Board Grade / Colour / Flute Type). That is a per-product editorial
    // decision with no form control, so portal products always use the plain
    // single-section Material rendering.
    material_facets: [],
    printing,
    // ⚠ CAPITALISED keys. `storefront/src/lib/products.ts` reads
    // `metaLabels.Size` / `metaLabels.Material`, and `import-catalog.ts`
    // writes `{ Size: "Capacity", Material: "Colour" }`. Lowercase keys are
    // accepted by nothing and ignored silently — the label simply never
    // reaches the storefront, with no error to notice.
    //
    // v2: derived from each attribute's own `label` (display heading), never
    // from `form.optionLabels` — the v2 payload shape ignores that field
    // entirely (see the type comment above). Falling back to hardcoded
    // defaults here is what reset a custom heading on the first v2 save.
    option_labels: attributesWithLabels
      ? {
          Size:
            attributesWithLabels.find((a) => a.name.trim() === OPTION_TITLE.size)?.label ??
            OPTION_TITLE.size,
          Material:
            attributesWithLabels.find((a) => a.name.trim() === OPTION_TITLE.material)?.label ??
            OPTION_TITLE.material,
        }
      : {
          Size: form.optionLabels?.size?.trim() || OPTION_TITLE.size,
          Material: form.optionLabels?.material?.trim() || OPTION_TITLE.material,
        },
    // Live again since 2026-08-14 (client-approved; empty-only between
    // 2026-07-24 and then). Normalized through `parseMoqTiers` so metadata
    // only ever holds the canonical shape: sorted, camelCase,
    // `maxQuantity: null` for open-ended, labels auto-filled. The storefront
    // reads this key (`storefront/src/lib/moq-tiers.ts`) and
    // `/store/carts/:id/moq-tiers` CHARGES from it — validation has already
    // run by the time this executes.
    tiers: parseMoqTiers(form.tiers ?? []) satisfies MoqTier[],
    // v2 only: the typed attribute payload itself, values carrying the
    // server-recomputed labels (never the client-sent advisory `value`).
    ...(attributesWithLabels ? { pg_attributes: attributesWithLabels } : {}),
  }
}
