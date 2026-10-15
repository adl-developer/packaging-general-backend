import {
  OPTION_TITLE,
  buildProduct,
  comboLabel,
  isReservedHandle,
  matchVariants,
  planArchivedVariants,
  retainArchivedValues,
  skusHeldByArchived,
  slugify,
  stockBySku,
  toProductForm,
  validateProductForm,
  type ProductFormPayload,
  type RawProduct,
  type VariantInput,
} from "../product-form"
import { variantComboKeyV2, type AttributeInput, type VariantInputV2 } from "../attributes"

// Packaging Tape as it exists in the live catalog: Size (24mm/48mm) ×
// Material (Brown/Clear), NO `metadata.pg_attributes` yet — the shape every
// product saved before this task has. Reused by both the round-trip test and
// the loss-free-conversion tests below.
function legacyRawProduct(): RawProduct {
  return {
    id: "prod_tape",
    title: "Packaging Tape",
    handle: "packaging-tape",
    description: "Tape",
    status: "published",
    metadata: {
      moq: 1,
      materials: [
        { value: "Brown", description: "Brown tape" },
        { value: "Clear", description: "Clear tape" },
      ],
      option_labels: { Size: "Size", Material: "Material" },
    },
    categories: [{ name: "Packaging Accessories" }],
    options: [
      { title: "Size", values: [{ value: "24mm" }, { value: "48mm" }] },
      { title: "Material", values: [{ value: "Brown" }, { value: "Clear" }] },
    ],
    variants: [
      {
        id: "var_1",
        sku: "PG-ACC-003",
        length: 24,
        width: 30,
        height: 30,
        options: [
          { option: { title: "Size" }, value: "24mm" },
          { option: { title: "Material" }, value: "Brown" },
        ],
        price_set: { prices: [{ currency_code: "ghs", amount: 8 }] },
      },
      {
        id: "var_4",
        sku: "PG-ACC-004",
        length: 24,
        width: 30,
        height: 30,
        options: [
          { option: { title: "Size" }, value: "24mm" },
          { option: { title: "Material" }, value: "Clear" },
        ],
        price_set: { prices: [{ currency_code: "ghs", amount: 9 }] },
      },
      {
        id: "var_2",
        sku: "PG-ACC-002",
        length: 48,
        width: 60,
        height: 60,
        options: [
          { option: { title: "Size" }, value: "48mm" },
          { option: { title: "Material" }, value: "Clear" },
        ],
        price_set: { prices: [{ currency_code: "ghs", amount: 15 }] },
      },
    ],
  }
}

const base = (over: Partial<ProductFormPayload> = {}): ProductFormPayload => ({
  title: "Test Carton",
  category: "Die Cut Boxes",
  sizes: [{ value: "Small", length: 30, width: 20, height: 15, unit: "cm" }],
  variants: [{ size: "Small", sku: "PG-T-001", price: 12.5, weight: 400 }],
  ...over,
})

describe("slugify", () => {
  it("derives a handle from a product name", () => {
    expect(slugify("Standard Shipping Carton")).toBe("standard-shipping-carton")
  })

  it("strips punctuation and collapses separators", () => {
    expect(slugify('  16" Pizza — Box!  ')).toBe("16-pizza-box")
  })
})

describe("validateProductForm", () => {
  it("accepts a minimal valid product", () => {
    expect(validateProductForm(base())).toEqual([])
  })

  // ⚠ Regression guard. Shredded Paper is a real catalog product with NO
  // options at all (sold per pack); Wrap has Material with no Size. Requiring
  // a size made both uneditable — the form loaded them and then refused to
  // save. `storefront/src/lib/products.ts` explicitly supports option-less
  // products, so the portal must too.
  it("accepts a product with NO options at all", () => {
    expect(
      validateProductForm({
        title: "Test Void Fill",
        category: "Packaging Accessories",
        sizes: [],
        variants: [{ size: "", sku: "PG-ACC-010", price: 30, weight: 400 }],
      })
    ).toEqual([])
  })

  it("accepts a product with Material but no Size", () => {
    expect(
      validateProductForm({
        title: "Test Wrap Roll",
        category: "Packaging Accessories",
        sizes: [],
        materials: [{ value: "Bubble" }],
        variants: [{ size: "", material: "Bubble", sku: "PG-ACC-011", price: 35, weight: 400 }],
      })
    ).toEqual([])
  })

  it("still rejects a variant with no size when the product HAS sizes", () => {
    const errors = validateProductForm(
      base({ variants: [{ size: "", sku: "A", price: 5 }] })
    )
    expect(errors.map((e) => e.field)).toContain("variants")
  })

  it("requires a name, a category and a variant", () => {
    const errors = validateProductForm({
      title: "",
      category: "",
      sizes: [],
      variants: [],
    })
    const fields = errors.map((e) => e.field)
    expect(fields).toEqual(
      expect.arrayContaining(["title", "category", "variants"])
    )
  })

  it("returns EVERY failure, not just the first", () => {
    const errors = validateProductForm({
      title: "",
      category: "",
      sizes: [],
      variants: [],
    })
    expect(errors.length).toBeGreaterThan(3)
  })

  // The data-loss guard: a portal product on a catalog handle would be
  // deleted by the next `import-catalog` run.
  it("refuses a handle owned by the imported catalog on CREATE", () => {
    const errors = validateProductForm(base({ handle: "pizza-box" }))
    expect(errors.map((e) => e.field)).toContain("handle")
  })

  it("refuses a catalog handle derived from the NAME, not just typed", () => {
    // Guards the derive-then-check order: an operator who types "Pizza Box"
    // and leaves the slug blank must hit the same wall.
    const derived = slugify("Pizza Box")
    expect(isReservedHandle(derived)).toBe(true)
    expect(
      validateProductForm(base({ title: "Pizza Box", handle: "" })).map(
        (e) => e.field
      )
    ).toContain("handle")
  })

  // …but the real Pizza Box must stay editable, or all 11 imported products
  // become read-only.
  it("ALLOWS a catalog handle on UPDATE", () => {
    const errors = validateProductForm(
      base({ handle: "pizza-box", title: "Pizza Box" }),
      "update"
    )
    expect(errors).toEqual([])
  })

  it("rejects duplicate SKUs", () => {
    const errors = validateProductForm(
      base({
        sizes: [{ value: "S" }, { value: "M" }],
        variants: [
          { size: "S", sku: "DUP", price: 1 },
          { size: "M", sku: "dup", price: 2 },
        ],
      })
    )
    expect(errors.map((e) => e.message)).toContain("Two variants have the same SKU.")
  })

  it("rejects duplicate size labels", () => {
    const errors = validateProductForm(
      base({
        sizes: [{ value: "Small" }, { value: " small " }],
        variants: [{ size: "Small", sku: "A", price: 1 }],
      })
    )
    expect(errors.map((e) => e.message)).toContain("Two sizes have the same label.")
  })

  it.each([0, -1, NaN])("rejects a price of %p", (price) => {
    const errors = validateProductForm(
      base({ variants: [{ size: "Small", sku: "A", price }] })
    )
    expect(errors.map((e) => e.field)).toContain("variants")
  })

  // A variant naming a value that isn't on the axis produces a variant the
  // storefront's combo lookup can never match — invisible and unbuyable.
  it("rejects a variant naming an option value that isn't listed", () => {
    const errors = validateProductForm(
      base({ variants: [{ size: "Enormous", sku: "A", price: 5 }] })
    )
    expect(errors.map((e) => e.message)).toContain(
      'Variant "A" names a size that isn\'t listed.'
    )
  })

  it("rejects a fractional MOQ", () => {
    expect(validateProductForm(base({ moq: 2.5 })).map((e) => e.field)).toContain(
      "moq"
    )
  })

  describe("MOQ tiers", () => {
    it("accepts a well-formed tier ladder", () => {
      const errors = validateProductForm(
        base({
          tiers: [
            { minQuantity: 50, maxQuantity: 199, priceMultiplier: 1.2 },
            { minQuantity: 200, maxQuantity: 499, priceMultiplier: 1 },
            { minQuantity: 500, priceMultiplier: 0.9 },
          ],
        })
      )
      expect(errors).toEqual([])
    })

    it("accepts an absent or empty tier list — tiers are optional", () => {
      expect(validateProductForm(base({ tiers: [] }))).toEqual([])
      expect(validateProductForm(base())).toEqual([])
    })

    it.each([0, -5, 2.5, NaN])("rejects a min quantity of %p", (minQuantity) => {
      const errors = validateProductForm(
        base({ tiers: [{ minQuantity, priceMultiplier: 0.9 }] })
      )
      expect(errors.map((e) => e.field)).toContain("tiers")
    })

    it("rejects a max quantity below the min", () => {
      const errors = validateProductForm(
        base({ tiers: [{ minQuantity: 100, maxQuantity: 50, priceMultiplier: 0.9 }] })
      )
      expect(errors.map((e) => e.field)).toContain("tiers")
    })

    it.each([0, -1, NaN, 11])("rejects a price multiplier of %p", (priceMultiplier) => {
      const errors = validateProductForm(
        base({ tiers: [{ minQuantity: 50, priceMultiplier }] })
      )
      expect(errors.map((e) => e.field)).toContain("tiers")
    })

    // Overlapping brackets would make the charged price depend on tier ORDER,
    // which the operator never sees. Refused outright.
    it("rejects overlapping tiers", () => {
      const errors = validateProductForm(
        base({
          tiers: [
            { minQuantity: 50, maxQuantity: 250, priceMultiplier: 1.1 },
            { minQuantity: 200, maxQuantity: 499, priceMultiplier: 1 },
          ],
        })
      )
      expect(errors.map((e) => e.field)).toContain("tiers")
    })

    it("rejects a tier after an open-ended one — nothing can follow 'no maximum'", () => {
      const errors = validateProductForm(
        base({
          tiers: [
            { minQuantity: 50, priceMultiplier: 1.1 },
            { minQuantity: 500, maxQuantity: 999, priceMultiplier: 0.9 },
          ],
        })
      )
      expect(errors.map((e) => e.field)).toContain("tiers")
    })

    it("rejects two tiers starting at the same quantity", () => {
      const errors = validateProductForm(
        base({
          tiers: [
            { minQuantity: 50, maxQuantity: 99, priceMultiplier: 1.1 },
            { minQuantity: 50, maxQuantity: 199, priceMultiplier: 1 },
          ],
        })
      )
      expect(errors.map((e) => e.field)).toContain("tiers")
    })
  })

  it("rejects a thumbnail that is not one of the product images", () => {
    const errors = validateProductForm(
      base({
        images: ["https://media.packaginggeneral.com/products/carton.jpg"],
        thumbnail: "https://untrusted.example/carton.jpg",
      })
    )
    expect(errors.map((e) => e.field)).toContain("thumbnail")
  })
})

describe("product media host allowlist", () => {
  const PUBLIC_URL = "https://media.packaginggeneral.com"
  const previous = process.env.R2_PUBLIC_URL

  beforeEach(() => {
    process.env.R2_PUBLIC_URL = PUBLIC_URL
  })
  afterAll(() => {
    if (previous === undefined) delete process.env.R2_PUBLIC_URL
    else process.env.R2_PUBLIC_URL = previous
  })

  it("accepts media served from our own R2 domain", () => {
    const errors = validateProductForm(
      base({ images: [`${PUBLIC_URL}/products/carton-01J.jpg`] })
    )
    expect(errors.map((e) => e.field)).not.toContain("images")
  })

  it("rejects an image hosted anywhere else", () => {
    const errors = validateProductForm(
      base({ images: ["https://untrusted.example/products/carton.jpg"] })
    )
    expect(errors.map((e) => e.field)).toContain("images")
  })

  it("rejects a lookalike host that merely starts with ours", () => {
    const errors = validateProductForm(
      base({ images: ["https://media.packaginggeneral.com.evil.test/x.jpg"] })
    )
    expect(errors.map((e) => e.field)).toContain("images")
  })

  it("rejects a plain-HTTP variant of our own host", () => {
    const errors = validateProductForm(
      base({ images: ["http://media.packaginggeneral.com/products/x.jpg"] })
    )
    expect(errors.map((e) => e.field)).toContain("images")
  })

  it("rejects a value that is not a URL at all", () => {
    const errors = validateProductForm(base({ images: ["/products/x.jpg"] }))
    expect(errors.map((e) => e.field)).toContain("images")
  })

  it("reports every bad image, not just the first", () => {
    const errors = validateProductForm(
      base({
        images: [
          `${PUBLIC_URL}/products/ok.jpg`,
          "https://a.example/x.jpg",
          "https://b.example/y.jpg",
        ],
      })
    )
    expect(errors.filter((e) => e.field === "images")).toHaveLength(2)
  })

  it("does not fire when R2_PUBLIC_URL is unset — see mediaOrigin's note", () => {
    delete process.env.R2_PUBLIC_URL
    const errors = validateProductForm(
      base({ images: ["https://untrusted.example/x.jpg"] })
    )
    expect(errors.map((e) => e.field)).not.toContain("images")
  })
})

describe("buildProduct", () => {
  it("carries ordered public media and its selected thumbnail into the Medusa product", () => {
    const built = buildProduct(
      base({
        images: [
          "https://media.packaginggeneral.com/products/carton-front.jpg",
          "https://media.packaginggeneral.com/products/carton-side.jpg",
        ],
        thumbnail: "https://media.packaginggeneral.com/products/carton-side.jpg",
      })
    )

    expect(built.images).toEqual([
      { url: "https://media.packaginggeneral.com/products/carton-front.jpg" },
      { url: "https://media.packaginggeneral.com/products/carton-side.jpg" },
    ])
    expect(built.thumbnail).toBe(
      "https://media.packaginggeneral.com/products/carton-side.jpg"
    )
  })

  it("derives the handle when none is given", () => {
    expect(buildProduct(base()).handle).toBe("test-carton")
  })

  it("defaults to DRAFT, so nothing reaches the storefront unintentionally", () => {
    expect(buildProduct(base()).status).toBe("draft")
  })

  it("only creates option axes that have values", () => {
    const built = buildProduct(base())
    expect(built.options.map((o) => o.title)).toEqual([OPTION_TITLE.size])
  })

  it("adds Material and Printing axes when those are used", () => {
    const built = buildProduct(
      base({
        materials: [{ value: "Kraft" }],
        prints: [{ value: "None" }],
        variants: [
          { size: "Small", material: "Kraft", printing: "None", sku: "A", price: 3 },
        ],
      })
    )
    expect(built.options.map((o) => o.title)).toEqual([
      OPTION_TITLE.size,
      OPTION_TITLE.material,
      OPTION_TITLE.printing,
    ])
    expect(built.variants[0].options).toEqual({
      Size: "Small",
      Material: "Kraft",
      Printing: "None",
    })
  })

  it("converts dimensions to millimetres", () => {
    // 30cm → 300mm. A round trip that rescaled by 10 would silently resize
    // every box in the storefront.
    const built = buildProduct(base())
    expect(built.variants[0]).toMatchObject({ length: 300, width: 200, height: 150 })
  })

  it("omits dimensions entirely when a size has none", () => {
    const built = buildProduct(base({ sizes: [{ value: "Small" }] }))
    expect(built.variants[0]).not.toHaveProperty("length")
  })

  it("prices in GHS major units", () => {
    expect(buildProduct(base()).variants[0].prices).toEqual([
      { currency_code: "ghs", amount: 12.5 },
    ])
  })

  describe("metadata contract", () => {
    it("derives starts_at as the MINIMUM variant price", () => {
      const built = buildProduct(
        base({
          sizes: [{ value: "S" }, { value: "M" }],
          variants: [
            { size: "S", sku: "A", price: 40 },
            { size: "M", sku: "B", price: 12 },
          ],
        })
      )
      expect(built.metadata.starts_at).toBe(12)
    })

    // The trap this file exists for: claiming catalog ownership would put the
    // product in `import-catalog`'s deletion sweep.
    it("NEVER writes catalog_version", () => {
      expect(buildProduct(base()).metadata).not.toHaveProperty("catalog_version")
    })

    it("marks prices as real, not placeholders", () => {
      expect(buildProduct(base()).metadata.pricing_placeholder).toBe(false)
    })

    it("writes tiers as an empty array when the form has none", () => {
      expect(buildProduct(base()).metadata.tiers).toEqual([])
    })

    // Tiers came BACK on 2026-08-14 (client-approved this time; the empty-only
    // era was 2026-07-24 → 2026-08-14). What the operator typed must land in
    // metadata normalized: sorted, maxQuantity null for open-ended, labels
    // auto-filled.
    it("writes normalized MOQ tiers into metadata", () => {
      const built = buildProduct(
        base({
          tiers: [
            { minQuantity: 1000, priceMultiplier: 0.8 },
            { minQuantity: 50, maxQuantity: 199, priceMultiplier: 1.2, label: "Starter" },
          ],
        })
      )
      expect(built.metadata.tiers).toEqual([
        { minQuantity: 50, maxQuantity: 199, priceMultiplier: 1.2, label: "Starter" },
        { minQuantity: 1000, maxQuantity: null, priceMultiplier: 0.8, label: "1000+ units" },
      ])
    })

    // ⚠ CAPITALISED keys — `storefront/src/lib/products.ts` reads
    // `metaLabels.Size`/`.Material`. Lowercase keys are silently ignored, so
    // this assertion is the whole point of the test.
    it("falls back to the option titles when no display labels are given", () => {
      expect(buildProduct(base()).metadata.option_labels).toEqual({
        Size: "Size",
        Material: "Material",
      })
    })

    it("writes the operator's display labels under the keys the storefront reads", () => {
      const built = buildProduct(
        base({ optionLabels: { size: "Width", material: "Colour" } })
      )
      expect(built.metadata.option_labels).toEqual({
        Size: "Width",
        Material: "Colour",
      })
    })

    it("mirrors print setup fees and per-unit charges", () => {
      const built = buildProduct(
        base({
          prints: [{ value: "1-Colour", setupFee: 150, perUnit: 0.4 }],
          variants: [{ size: "Small", printing: "1-Colour", sku: "A", price: 5 }],
        })
      )
      expect(built.metadata.printing).toEqual([
        { value: "1-Colour", description: "", setupFee: 150, perUnit: 0.4 },
      ])
    })
  })
})

describe("toProductForm", () => {
  const raw = {
    id: "prod_1",
    title: "Pizza Box",
    handle: "pizza-box",
    description: "A box",
    status: "published",
    metadata: {
      moq: 100,
      features: ["Food-grade"],
      materials: [{ value: "Kraft", description: "Brown board" }],
      option_labels: { Size: "Diameter", Material: "Finish" },
    },
    categories: [{ name: "Food Packaging" }],
    options: [
      { title: "Size", values: [{ value: '10"' }, { value: '16"' }] },
      { title: "Material", values: [{ value: "Kraft" }] },
    ],
    variants: [
      {
        id: "var_1",
        sku: "PG-FPK-001",
        length: 250,
        width: 250,
        height: 40,
        options: [
          { option: { title: "Size" }, value: '10"' },
          { option: { title: "Material" }, value: "Kraft" },
        ],
        price_set: { prices: [{ currency_code: "ghs", amount: 5.5 }] },
      },
    ],
  }

  it("round-trips the basics", () => {
    const form = toProductForm(raw)
    expect(form).toMatchObject({
      id: "prod_1",
      title: "Pizza Box",
      category: "Food Packaging",
      status: "published",
      moq: 100,
    })
    expect(form.optionLabels).toEqual({ size: "Diameter", material: "Finish" })
  })

  // The subtle one: a size with no variant must survive, or opening and
  // saving the form would silently delete it.
  it("reads option values from the PRODUCT, not from the variants", () => {
    const form = toProductForm(raw)
    expect(form.sizes.map((s) => s.value)).toEqual(['10"', '16"'])
  })

  it("recovers lowercase labels written before the casing was fixed", () => {
    const form = toProductForm({
      ...raw,
      metadata: { ...raw.metadata, option_labels: { size: "Legacy" } },
    })
    expect(form.optionLabels?.size).toBe("Legacy")
  })

  it("re-joins material descriptions from metadata by value", () => {
    expect(toProductForm(raw).materials).toEqual([
      { value: "Kraft", description: "Brown board" },
    ])
  })

  it("reads prices out of price_set and reports them in mm", () => {
    const form = toProductForm(raw)
    expect(form.variants[0].price).toBe(5.5)
    expect(form.sizes[0]).toMatchObject({ length: 250, unit: "mm" })
  })

  // v2 contract: variantIds is keyed by the combo key of the variant's real
  // option values, not by sku — a variant with no sku would otherwise have no
  // entry at all.
  it("maps variant combo → variant id so the update route can match rows", () => {
    const form = toProductForm(raw)
    const key = variantComboKeyV2((form.variants[0] as { options: Record<string, string> }).options)
    expect(form.variantIds).toEqual({ [key]: "var_1" })
  })

  it("treats any non-published status as draft", () => {
    expect(toProductForm({ ...raw, status: "proposed" }).status).toBe("draft")
  })

  it("survives a product with no metadata at all", () => {
    const form = toProductForm({ id: "p", title: "Bare", metadata: null })
    expect(form.moq).toBe(1)
    expect(form.features).toEqual([])
    expect(form.sizes).toEqual([])
    expect(form.tiers).toEqual([])
  })

  // Round-trip guard: a product saved with tiers must open with them, or the
  // next unrelated edit silently wipes the pricing (the metadata merge in
  // [id]/route.ts is shallow and buildMetadata owns the `tiers` key).
  it("reads MOQ tiers back out of metadata", () => {
    const form = toProductForm({
      ...raw,
      metadata: {
        ...raw.metadata,
        tiers: [
          { minQuantity: 50, maxQuantity: 199, priceMultiplier: 1.2, label: "50-199 units" },
          { minQuantity: 200, maxQuantity: null, priceMultiplier: 0.9, label: "200+ units" },
        ],
      },
    })
    expect(form.tiers).toEqual([
      { minQuantity: 50, maxQuantity: 199, priceMultiplier: 1.2, label: "50-199 units" },
      { minQuantity: 200, maxQuantity: null, priceMultiplier: 0.9, label: "200+ units" },
    ])
  })

  it("converts a legacy product to attributes without changing combo identity", () => {
    const form = toProductForm(legacyRawProduct())
    const size = form.attributes!.find((a) => a.section === "size")!
    expect(size.kind).toBe("text_options")
    expect(size.values.map((v) => v.value)).toEqual(["24mm", "48mm"])
    expect(size.values[0]).toMatchObject({ length: 24, width: 30, height: 30 })
    const keys = Object.keys(form.variantIds)
    expect(keys[0]).toBe(
      variantComboKeyV2((form.variants[0] as { options: Record<string, string> }).options)
    )
  })

  // CRITICAL: legacy conversion must keep the REAL Medusa option title as the
  // converted attribute's `name` (identity), carrying any custom heading on
  // `label` instead — naming it after the heading broke every save for a
  // custom-labelled product (admin echoes stored options keyed by the real
  // titles, and validateVariantsV2 400s the mismatch).
  it("converts a legacy product with custom option_labels to attributes named after the real option titles, with the heading on `label`", () => {
    const raw = legacyRawProduct()
    raw.metadata = { ...raw.metadata, option_labels: { Size: "Width", Material: "Colour" } }
    const form = toProductForm(raw)

    const sizeAttr = form.attributes!.find((a) => a.section === "size")!
    const materialAttr = form.attributes!.find((a) => a.section === "material")!
    expect(sizeAttr.name).toBe("Size")
    expect(sizeAttr.label).toBe("Width")
    expect(materialAttr.name).toBe("Material")
    expect(materialAttr.label).toBe("Colour")

    // Simulate the admin echo: it submits back exactly the variants
    // `toProductForm` produced. A save must be a no-op on identity.
    const match = matchVariants(form.variants as VariantInputV2[], {
      variants: form.variants as VariantInputV2[],
      variantIds: form.variantIds,
    })
    expect(match.added).toEqual([])
    expect(match.removed).toEqual([])

    const built = buildProduct(form as never)
    expect(built.metadata.option_labels).toEqual({ Size: "Width", Material: "Colour" })
  })

  it("prefers stored pg_attributes and re-reads values from product.options", () => {
    const raw = legacyRawProduct()
    raw.metadata = {
      ...raw.metadata,
      pg_attributes: [
        {
          section: "type",
          name: "Window",
          kind: "boolean",
          booleanLabels: ["Window", "No window"],
          values: [
            { value: "Window", bool: true },
            { value: "No window", bool: false },
          ],
        },
      ],
    }
    raw.options = [
      { id: "opt_1", title: "Window", values: [{ value: "Window" }, { value: "No window" }] },
    ]
    const form = toProductForm(raw)
    expect(form.attributes).toHaveLength(1)
    expect(form.attributes![0].values.map((v) => v.value)).toEqual(["Window", "No window"])
  })

  // Sold-out/unlinked values must survive: a label present on the option but
  // with no typed entry in pg_attributes becomes a bare `{ value }`, mirroring
  // the legacy sizes/materials/prints rule.
  it("keeps an option value with no typed pg_attributes entry as a bare value", () => {
    const raw = legacyRawProduct()
    raw.metadata = {
      ...raw.metadata,
      pg_attributes: [
        {
          section: "type",
          name: "Window",
          kind: "boolean",
          booleanLabels: ["Window", "No window"],
          values: [{ value: "Window", bool: true }],
        },
      ],
    }
    raw.options = [
      { id: "opt_1", title: "Window", values: [{ value: "Window" }, { value: "No window" }] },
    ]
    const form = toProductForm(raw)
    const values = form.attributes![0].values
    expect(values).toHaveLength(2)
    expect(values.find((v) => v.value === "No window")).toEqual({ value: "No window" })
  })
})

describe("attributes payload", () => {
  const v2form = () => ({
    title: "Test Carton", category: "Boxes", sizes: [],
    attributes: [
      { section: "size", name: "Dimensions", kind: "dimensions", metrics: ["mm"],
        values: [{ value: "", length: 48, width: 30, height: 30, metric: "mm" }] },
      { section: "material", name: "Board grade", kind: "text_options",
        values: [{ value: "Single wall" }, { value: "Double wall" }] },
    ],
    variants: [
      { options: { Dimensions: "48 × 30 × 30 mm", "Board grade": "Single wall" }, sku: "TC-1", price: 12.5 },
      { options: { Dimensions: "48 × 30 × 30 mm", "Board grade": "Double wall" }, sku: "TC-2", price: 16 },
    ],
  })

  it("builds one Medusa option per attribute with derived value labels", () => {
    const built = buildProduct(v2form() as never)
    expect(built.options).toEqual([
      { title: "Dimensions", values: ["48 × 30 × 30 mm"] },
      { title: "Board grade", values: ["Single wall", "Double wall"] },
    ])
  })

  it("writes variant dims in mm from the dimensions attribute value", () => {
    const built = buildProduct(v2form() as never)
    expect(built.variants[0]).toMatchObject({ length: 48, width: 30, height: 30 })
  })

  // A converted legacy Size is `text_options`, not `kind: "dimensions"` — its
  // selected value still carries length/width/height and must reach the
  // variant, the same as a native dimensions-kind attribute.
  it("writes variant dims in mm from a text_options attribute value that carries all three dims", () => {
    const form = {
      title: "Test Carton", category: "Boxes", sizes: [],
      attributes: [
        {
          section: "size", name: "Size", kind: "text_options",
          values: [{ value: "24mm", length: 24, width: 30, height: 30, metric: "mm" }],
        },
      ],
      variants: [{ options: { Size: "24mm" }, sku: "TC-3", price: 8 }],
    }
    const built = buildProduct(form as never)
    expect(built.variants[0]).toMatchObject({ length: 24, width: 30, height: 30 })
  })

  it("writes pg_attributes and derived legacy keys to metadata", () => {
    const built = buildProduct(v2form() as never)
    expect(built.metadata.pg_attributes).toHaveLength(2)
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect((built.metadata.pg_attributes as any)[0].values[0].value).toBe("48 × 30 × 30 mm")
    expect(built.metadata.materials).toEqual([]) // no attribute titled exactly "Material"
  })

  // The storefront's ALREADY-SHIPPED parser reads description/setupFee/perUnit
  // off each pg_attributes value — a Printing attribute value must carry them
  // through to BOTH the derived legacy `printing` key and `pg_attributes`
  // itself, not just the recomputed label.
  it("carries description/setupFee/perUnit through a Printing attribute to metadata.printing and pg_attributes", () => {
    const form = v2form()
    form.attributes.push({
      section: "printing_colour",
      name: "Printing",
      kind: "text_options",
      values: [
        { value: "1-Colour", description: "One colour", setupFee: 250, perUnit: 1.5 },
      ],
    } as never)
    ;(form.variants[0].options as Record<string, string>).Printing = "1-Colour"

    const built = buildProduct(form as never)

    expect(built.metadata.printing).toEqual([
      { value: "1-Colour", description: "One colour", setupFee: 250, perUnit: 1.5 },
    ])
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const pgPrinting = (built.metadata.pg_attributes as any).find(
      (a: { name: string }) => a.name === "Printing"
    )
    expect(pgPrinting.values[0]).toMatchObject({
      value: "1-Colour",
      description: "One colour",
      setupFee: 250,
      perUnit: 1.5,
    })
  })

  it("rejects a variant referencing an unknown attribute value", () => {
    const form = v2form()
    form.variants[0].options["Board grade"] = "Triple wall"
    const errors = validateProductForm(form as never, "create")
    expect(errors.some((e) => e.field === "variants" && /Triple wall/.test(e.message))).toBe(true)
  })

  it("rejects duplicate value labels within one attribute", () => {
    const form = v2form()
    form.attributes[1].values = [{ value: "Single wall" }, { value: "single wall " }]
    const errors = validateProductForm(form as never, "create")
    expect(errors.some((e) => e.field === "attributes")).toBe(true)
  })

  it("rejects a composite attribute with no fields", () => {
    const form = v2form()
    form.attributes.push({ section: "custom", name: "Texture", kind: "composite", fields: [], values: [] } as never)
    expect(validateProductForm(form as never, "create").some((e) => e.field === "attributes")).toBe(true)
  })

  it("accepts a printing_colour attribute without unrecognised section error", () => {
    const form = v2form()
    form.attributes.push({
      section: "printing_colour",
      name: "Colour",
      kind: "text",
      values: [{ value: "Kraft brown" }],
    } as never)
    ;(form.variants[0].options as Record<string, string>).Colour = "Kraft brown"
    const errors = validateProductForm(form as never, "create")
    expect(errors.some((e) => e.message.includes("unrecognised section"))).toBe(false)
  })
})

describe("matchVariants", () => {
  // Packaging Tape, exactly as it exists: the portal renders one row per
  // option COMBINATION (size outer, material inner) while `query.graph`
  // returns the variants in database order — here the exact reverse. Pairing
  // by array index wrote PG-ACC-004's SKU onto PG-ACC-001's row, and Postgres
  // rejected it with "Product variant with sku: PG-ACC-004, already exists."
  //
  // Legacy-shaped `VariantInput` rows on both sides of `matchVariants` —
  // `normalizeVariant` converts them to `{ Size, Material }` options maps
  // internally, and `variantIds` is keyed by `variantComboKeyV2` of THOSE
  // normalized options (what `toProductForm` now writes), not by SKU.
  const key = (size: string, material: string) =>
    variantComboKeyV2({ Size: size, Material: material })

  const stored = {
    variants: [
      { size: "48mm", material: "Brown", printing: null, sku: "PG-ACC-001", price: 12.5 },
      { size: "48mm", material: "Clear", printing: null, sku: "PG-ACC-002", price: 15 },
      { size: "24mm", material: "Brown", printing: null, sku: "PG-ACC-003", price: 8 },
      { size: "24mm", material: "Clear", printing: null, sku: "PG-ACC-004", price: 9 },
    ] as VariantInput[],
    variantIds: {
      [key("48mm", "Brown")]: "var_1",
      [key("48mm", "Clear")]: "var_2",
      [key("24mm", "Brown")]: "var_3",
      [key("24mm", "Clear")]: "var_4",
    },
  }

  const submitted: VariantInput[] = [
    { size: "24mm", material: "Clear", printing: null, sku: "PG-ACC-004", price: 9 },
    { size: "24mm", material: "Brown", printing: null, sku: "PG-ACC-003", price: 8 },
    { size: "48mm", material: "Clear", printing: null, sku: "PG-ACC-002", price: 15 },
    { size: "48mm", material: "Brown", printing: null, sku: "PG-ACC-001", price: 12.5 },
  ]

  it("pairs on the option combination, not the row order", () => {
    const match = matchVariants(submitted, stored)
    expect(match.updates).toEqual([
      { id: "var_4", sku: "PG-ACC-004", price: 9 },
      { id: "var_3", sku: "PG-ACC-003", price: 8 },
      { id: "var_2", sku: "PG-ACC-002", price: 15 },
      { id: "var_1", sku: "PG-ACC-001", price: 12.5 },
    ])
    expect(match.added).toEqual([])
    expect(match.removed).toEqual([])
  })

  // The whole point of matching on the combination: a corrected typo must
  // still land on the variant the operator was looking at.
  it("follows an edited SKU onto its own variant", () => {
    const [first, ...rest] = submitted
    const match = matchVariants([{ ...first, sku: "PG-ACC-404" }, ...rest], stored)
    expect(match.updates[0]).toEqual({ id: "var_4", sku: "PG-ACC-404", price: 9 })
  })

  // RSC Cartons is 8 sizes × 3 materials with only 11 variants. A form that
  // submitted the full 24-cell grid would be asking for 13 new variants.
  //
  // `comboLabel` joins in ATTRIBUTE-NAME sorted order ("Material" before
  // "Size"), so a Size+Material combo now labels as "value / value" in that
  // order rather than the old fixed size-then-material order.
  it("reports combinations the product does not have", () => {
    const match = matchVariants(
      [...submitted, { size: "72mm", material: "Clear", printing: null, sku: "PG-ACC-009", price: 20 }],
      stored
    )
    expect(match.added).toEqual(["Clear / 72mm"])
    expect(match.updates).toHaveLength(4)
  })

  it("reports stored variants the form left out", () => {
    const match = matchVariants(submitted.slice(0, 2), stored)
    expect(match.removed.sort()).toEqual(["Brown / 48mm", "Clear / 48mm"])
  })

  it("does not let two submitted rows consume the same variant", () => {
    const match = matchVariants([submitted[0], { ...submitted[0], sku: "PG-ACC-999" }], stored)
    expect(match.updates).toHaveLength(1)
    expect(match.added).toEqual(["Clear / 24mm"])
  })

  // Shredded Paper: no Size and no Material, one sellable variant.
  it("matches an option-less product's single variant", () => {
    const bare = {
      variants: [{ size: "", material: null, printing: null, sku: "PG-ACC-007", price: 30 }] as VariantInput[],
      variantIds: { [variantComboKeyV2({})]: "var_9" },
    }
    const match = matchVariants(
      [{ size: "", material: null, printing: null, sku: "PG-ACC-007", price: 32 }],
      bare
    )
    expect(match.updates).toEqual([{ id: "var_9", sku: "PG-ACC-007", price: 32 }])
  })

  // A stored variant with no SKU has no entry in `variantIds`, so its id
  // cannot be resolved. Reported rather than skipped — the route refuses the
  // save instead of writing some rows and not others.
  it("reports a stored variant whose id cannot be resolved", () => {
    const match = matchVariants(
      [{ size: "24mm", material: "Clear", printing: null, sku: "PG-ACC-004", price: 9 }],
      {
        variants: [{ size: "24mm", material: "Clear", printing: null, sku: "", price: 9 }] as VariantInput[],
        variantIds: {},
      }
    )
    expect(match.updates).toEqual([])
    expect(match.unresolved).toEqual(["Clear / 24mm"])
  })

  // The N-axis case: pairing must work on the full combination, not just a
  // fixed size/material/printing trio, and the surviving stored variant's
  // label must still come out attribute-name-sorted.
  it("pairs on the full N-axis combination", () => {
    const stored = {
      variants: [
        { options: { Size: "24mm", Window: "Window" }, sku: "A", price: 5 },
        { options: { Size: "24mm", Window: "No window" }, sku: "B", price: 5 },
      ],
      variantIds: {
        [variantComboKeyV2({ Size: "24mm", Window: "Window" })]: "v_a",
        [variantComboKeyV2({ Size: "24mm", Window: "No window" })]: "v_b",
      },
    }
    const match = matchVariants(
      [{ options: { Window: "No window", Size: "24mm" }, sku: "B2", price: 6 }],
      stored,
    )
    expect(match.updates).toEqual([{ id: "v_b", sku: "B2", price: 6 }])
    expect(match.removedVariants.map((r) => r.label)).toEqual(["24mm / Window"])
  })
})

describe("comboLabel", () => {
  it("joins non-empty values in attribute-name sorted order", () => {
    expect(comboLabel({ Size: "24mm", Material: "Brown" })).toBe("Brown / 24mm")
  })

  it("falls back to 'the single variant' when there are no axes", () => {
    expect(comboLabel({})).toBe("the single variant")
  })

  it("drops blank values", () => {
    expect(comboLabel({ Size: "24mm", Material: "" })).toBe("24mm")
  })
})

// ── Unit weight (required per variant, 2026-09-07) ──────────────────────────
//
// Order weight at checkout — and from it the Yango vehicle class — is the
// sum of `variant.weight × quantity`. A variant without a weight makes that
// sum a guess, so the form refuses it. Grams, Medusa's own unit and what
// `import-catalog` wrote.

describe("validateProductForm — unit weight", () => {
  const withWeight = (weight: unknown) =>
    base({
      variants: [{ size: "Small", sku: "PG-T-001", price: 12.5, weight } as VariantInput],
    })

  it("accepts a whole number of grams above zero", () => {
    expect(validateProductForm(withWeight(400))).toEqual([])
  })

  it("names the variant that has no weight", () => {
    const errors = validateProductForm(withWeight(undefined))
    expect(errors).toContainEqual({
      field: "variants",
      message:
        'Variant "PG-T-001" needs a unit weight in grams (a whole number above zero).',
    })
  })

  it.each([0, -5, 12.5, "400", NaN])("rejects %p as a weight", (weight) => {
    expect(validateProductForm(withWeight(weight)).map((e) => e.field)).toContain(
      "variants"
    )
  })

  it("applies the same rule to v2 (attributes) payloads", () => {
    const errors = validateProductForm({
      title: "Wrap",
      category: "Packaging Accessories",
      sizes: [],
      attributes: [],
      variants: [{ options: {}, sku: "PG-W-001", price: 3 } as VariantInputV2],
    })
    expect(errors.map((e) => e.message)).toContain(
      'Variant "PG-W-001" needs a unit weight in grams (a whole number above zero).'
    )
  })
})

describe("buildProduct — unit weight", () => {
  it("puts each variant's weight on the variant", () => {
    const built = buildProduct(
      base({
        sizes: [{ value: "Small" }, { value: "Large" }],
        variants: [
          { size: "Small", sku: "S", price: 1, weight: 400 },
          { size: "Large", sku: "L", price: 2, weight: 900 },
        ],
      })
    )
    expect(built.variants.map((v) => v.weight)).toEqual([400, 900])
  })

  it("writes the HEAVIEST variant as the product weight for legacy readers", () => {
    const built = buildProduct(
      base({
        sizes: [{ value: "Small" }, { value: "Large" }],
        variants: [
          { size: "Small", sku: "S", price: 1, weight: 400 },
          { size: "Large", sku: "L", price: 2, weight: 900 },
        ],
      })
    )
    expect(built.weight).toBe(900)
  })

  it("does the same for v2 payloads", () => {
    const built = buildProduct({
      title: "Wrap",
      category: "Packaging Accessories",
      sizes: [],
      attributes: [],
      variants: [{ options: {}, sku: "PG-W-001", price: 3, weight: 250 } as VariantInputV2],
    })
    expect(built.variants[0].weight).toBe(250)
    expect(built.weight).toBe(250)
  })
})

describe("toProductForm — unit weight", () => {
  it("reads each variant's own weight", () => {
    const raw = legacyRawProduct()
    raw.weight = 100
    raw.variants![0].weight = 120
    raw.variants![1].weight = 130
    raw.variants![2].weight = 250
    const form = toProductForm(raw)
    expect(form.variants.map((v) => (v as VariantInputV2).weight)).toEqual([120, 130, 250])
  })

  // Every product imported before this rule has a product weight and no
  // variant weights: the editor must open pre-filled, not empty, so the
  // first save is a confirmation rather than fresh data entry.
  it("falls back to the product weight for a variant that has none", () => {
    const raw = legacyRawProduct()
    raw.weight = 100
    raw.variants![2].weight = 250
    const form = toProductForm(raw)
    expect(form.variants.map((v) => (v as VariantInputV2).weight)).toEqual([100, 100, 250])
  })

  it("leaves the weight undefined when neither exists", () => {
    const form = toProductForm(legacyRawProduct())
    expect((form.variants[0] as VariantInputV2).weight).toBeUndefined()
  })
})

describe("matchVariants — unit weight", () => {
  it("carries the submitted weight onto the update", () => {
    const key = variantComboKeyV2({ Size: "24mm" })
    const match = matchVariants(
      [{ options: { Size: "24mm" }, sku: "A", price: 9, weight: 120 }],
      {
        variants: [{ options: { Size: "24mm" }, sku: "A", price: 8 }],
        variantIds: { [key]: "var_1" },
      }
    )
    expect(match.updates).toEqual([{ id: "var_1", sku: "A", price: 9, weight: 120 }])
  })
})

// ── Stock (stocked quantity per variant, 2026-09-22) ───────────────────────

describe("validateProductForm — stock", () => {
  const withStock = (stock: unknown) =>
    base({
      variants: [
        { size: "Small", sku: "PG-T-001", price: 12.5, weight: 400, stock } as VariantInput,
      ],
    })

  it("accepts an omitted stock (the field is optional)", () => {
    expect(validateProductForm(withStock(undefined))).toEqual([])
  })

  it.each([0, 25, 1_000_000])("accepts %p units", (stock) => {
    expect(validateProductForm(withStock(stock))).toEqual([])
  })

  it.each([-1, 2.5, "25", NaN, null])("rejects %p as a stock, naming the variant", (stock) => {
    expect(validateProductForm(withStock(stock))).toContainEqual({
      field: "variants",
      message: 'Variant "PG-T-001" stock must be a whole number of 0 or more.',
    })
  })
})

describe("validateProductForm — stock change (existing variants, 2026-10-15)", () => {
  const withChange = (extra: Record<string, unknown>) =>
    base({
      variants: [
        { size: "Small", sku: "PG-T-001", price: 12.5, weight: 400, ...extra } as VariantInput,
      ],
    })

  it("accepts a signed change with the figure it was based on", () => {
    expect(validateProductForm(withChange({ stock_adjustment: -20, stock_seen: 1890 }))).toEqual([])
    expect(validateProductForm(withChange({ stock_adjustment: 15, stock_seen: 0 }))).toEqual([])
  })

  it("accepts a zero change without a base figure (nothing to apply)", () => {
    expect(validateProductForm(withChange({ stock_adjustment: 0 }))).toEqual([])
  })

  it.each([2.5, "5", NaN])("rejects %p as a stock change", (adj) => {
    expect(validateProductForm(withChange({ stock_adjustment: adj, stock_seen: 10 }))).toContainEqual({
      field: "variants",
      message: 'Variant "PG-T-001" stock change must be a whole number (use - to remove).',
    })
  })

  it("rejects a change missing the figure the page showed", () => {
    expect(validateProductForm(withChange({ stock_adjustment: 5 }))).toContainEqual({
      field: "variants",
      message:
        'Variant "PG-T-001" stock change is missing the stock it was based on. Reload the page and try again.',
    })
  })
})

describe("toProductForm — stock", () => {
  it("prefills each variant with its stocked quantity at the warehouse", () => {
    const raw = legacyRawProduct()
    raw.variants![0].inventory = [{ id: "ii_1", location_levels: [{ stocked_quantity: 120 }] }]
    raw.variants![1].inventory = [{ id: "ii_2", location_levels: [{ stocked_quantity: 0 }] }]
    raw.variants![2].inventory = [{ id: "ii_3", location_levels: [] }]
    const form = toProductForm(raw)
    expect(form.variants.map((v) => (v as VariantInputV2).stock)).toEqual([120, 0, 0])
  })

  it("leaves stock undefined on a variant with no inventory item (not stock-managed)", () => {
    const form = toProductForm(legacyRawProduct())
    expect((form.variants[0] as VariantInputV2).stock).toBeUndefined()
  })
})

describe("matchVariants — stock", () => {
  const key = variantComboKeyV2({ Size: "24mm" })
  const stored = {
    variants: [{ options: { Size: "24mm" }, sku: "A", price: 8, weight: 100, stock: 50 }],
    variantIds: { [key]: "var_1" },
  }

  // 2026-10-15: an existing variant's stock only ever CHANGES BY an amount.
  // Typing a total replaced stock that sales had already reduced.
  it("plans a relative adjustment carrying the figure the page showed", () => {
    const match = matchVariants(
      [{ options: { Size: "24mm" }, sku: "A", price: 8, weight: 100, stock_adjustment: -5, stock_seen: 50 }],
      stored
    )
    expect(match.stockAdjustments).toEqual([{ id: "var_1", label: "24mm", delta: -5, seen: 50 }])
    expect(match.staleStock).toEqual([])
  })

  it("flags a stale page: the adjustment was typed against a figure that has since moved", () => {
    const match = matchVariants(
      [{ options: { Size: "24mm" }, sku: "A", price: 8, weight: 100, stock_adjustment: 10, stock_seen: 60 }],
      stored
    )
    expect(match.staleStock).toEqual([{ label: "24mm", seen: 60, current: 50 }])
  })

  it("never turns an absolute `stock` on an existing variant into a write", () => {
    const changed = matchVariants(
      [{ options: { Size: "24mm" }, sku: "A", price: 8, weight: 100, stock: 75 }],
      stored
    )
    expect(changed.stockAdjustments).toEqual([])
    // An older page sending a total that no longer matches is refused as stale,
    // not applied: this is exactly the overwrite that erased sales.
    expect(changed.staleStock).toEqual([{ label: "24mm", seen: 75, current: 50 }])
  })

  it("plans nothing when stock is untouched (omitted, zero adjustment, or the same total)", () => {
    for (const extra of [{}, { stock_adjustment: 0, stock_seen: 50 }, { stock: 50 }]) {
      const match = matchVariants(
        [{ options: { Size: "24mm" }, sku: "A", price: 8, weight: 100, ...extra }],
        stored
      )
      expect(match.stockAdjustments).toEqual([])
      expect(match.staleStock).toEqual([])
    }
  })

  it("keeps `stock` off the variant update itself (it is not a Medusa variant field)", () => {
    const match = matchVariants(
      [{ options: { Size: "24mm" }, sku: "A", price: 8, weight: 100, stock: 75 }],
      stored
    )
    expect(match.updates).toEqual([{ id: "var_1", sku: "A", price: 8, weight: 100 }])
  })

  it("carries the submitted stock on an added variant so the route can seed its level", () => {
    const match = matchVariants(
      [
        { options: { Size: "24mm" }, sku: "A", price: 8, weight: 100 },
        { options: { Size: "48mm" }, sku: "B", price: 9, weight: 100, stock: 30 },
      ],
      stored
    )
    expect(match.addedVariants[0].stock).toBe(30)
  })
})

describe("stockBySku", () => {
  it("maps each submitted SKU to its stock, defaulting an omitted one to 0", () => {
    const map = stockBySku([
      { options: { Size: "S" }, sku: " PG-1 ", price: 1, weight: 1, stock: 40 },
      { options: { Size: "M" }, sku: "PG-2", price: 1, weight: 1 },
      { size: "L", sku: "PG-3", price: 1, weight: 1, stock: 0 },
    ])
    expect(map.get("PG-1")).toBe(40)
    expect(map.get("PG-2")).toBe(0)
    expect(map.get("PG-3")).toBe(0)
  })
})

describe("retainArchivedValues", () => {
  const dims = (name: string, values: AttributeInput["values"]): AttributeInput => ({
    section: "size",
    name,
    kind: "dimensions",
    metrics: ["mm"],
    values,
  })
  const box26 = { value: "50 × 18 × 26 mm", length: 50, width: 18, height: 26, metric: "mm" }
  const box30 = { value: "50 × 18 × 30 mm", length: 50, width: 18, height: 30, metric: "mm" }

  it("puts back an archived variant's value, typed, from the stored attribute", () => {
    const { attributes, missingAxes } = retainArchivedValues(
      [dims("Dimensions", [box30])],
      [dims("Dimensions", [box26])],
      [{ Dimensions: "50 × 18 × 26 mm" }]
    )
    expect(missingAxes).toEqual([])
    expect(attributes[0].values).toEqual([box30, box26])
  })

  it("leaves a value the form still lists alone (no duplicate)", () => {
    const { attributes } = retainArchivedValues(
      [dims("Dimensions", [box26])],
      [dims("Dimensions", [box26])],
      [{ Dimensions: "50 × 18 × 26 mm" }]
    )
    expect(attributes[0].values).toHaveLength(1)
  })

  it("reports an attribute the form removed that a retained variant uses", () => {
    const { missingAxes } = retainArchivedValues(
      [dims("Dimensions", [box26])],
      [dims("Dimensions", [box26]), { section: "material", name: "Material", kind: "text_options", values: [{ value: "Brown" }] }],
      [{ Dimensions: "50 × 18 × 26 mm", Material: "Brown" }]
    )
    expect(missingAxes).toEqual(["Material"])
  })

  it("reports a value it cannot reproduce rather than dropping it", () => {
    // No stored typed entry → a bare value labels "" for dimensions.
    const { missingAxes } = retainArchivedValues(
      [dims("Dimensions", [box30])],
      [dims("Dimensions", [])],
      [{ Dimensions: "50 × 18 × 26 mm" }]
    )
    expect(missingAxes).toEqual(["Dimensions"])
  })

  it("keeps text values without a stored entry", () => {
    const text: AttributeInput = { section: "material", name: "Material", kind: "text_options", values: [{ value: "White" }] }
    const { attributes, missingAxes } = retainArchivedValues([text], [], [{ Material: "Brown" }])
    expect(missingAxes).toEqual([])
    expect(attributes[0].values.map((v) => v.value)).toEqual(["White", "Brown"])
  })

  it("does not mutate the submitted attributes", () => {
    const submitted = [dims("Dimensions", [box30])]
    retainArchivedValues(submitted, [dims("Dimensions", [box26])], [{ Dimensions: "50 × 18 × 26 mm" }])
    expect(submitted[0].values).toHaveLength(1)
  })
})

describe("skusHeldByArchived", () => {
  it("flags a new variant reusing an archived variant's SKU, case-insensitively", () => {
    expect(
      skusHeldByArchived([{ sku: "pg-box-001" }, { sku: "PG-BOX-002" }], [
        { sku: "PG-BOX-001", label: "50 × 18 × 26 mm" },
      ])
    ).toEqual([["pg-box-001", "50 × 18 × 26 mm"]])
  })

  it("ignores archived variants without a SKU", () => {
    expect(skusHeldByArchived([{ sku: "X" }], [{ sku: null, label: "A" }])).toEqual([])
  })
})

describe("planArchivedVariants", () => {
  const stored = {
    variants: [
      { options: { Size: "24mm" }, sku: "A", price: 1 },
      { options: { Size: "48mm" }, sku: "B", price: 1 },
      { options: { Size: "72mm" }, sku: "C", price: 1 },
    ] as VariantInputV2[],
    variantIds: {
      [variantComboKeyV2({ Size: "24mm" })]: "v24",
      [variantComboKeyV2({ Size: "48mm" })]: "v48",
      [variantComboKeyV2({ Size: "72mm" })]: "v72",
    },
  }

  it("keeps an archived variant the form left out instead of removing it", () => {
    const submitted = [{ options: { Size: "24mm" }, sku: "A", price: 1 }]
    const plan = planArchivedVariants(matchVariants(submitted, stored), stored, new Set(["v48"]))
    expect(plan.kept).toEqual([{ id: "v48", label: "48mm", options: { Size: "48mm" } }])
    expect(plan.removals).toEqual([{ id: "v72", label: "72mm" }])
  })

  it("freezes archived variants the form submitted; nothing is written to them", () => {
    const submitted = [
      { options: { Size: "24mm" }, sku: "A", price: 9 },
      { options: { Size: "48mm" }, sku: "B-EDITED", price: 9 },
      { options: { Size: "72mm" }, sku: "C", price: 9 },
    ]
    const plan = planArchivedVariants(matchVariants(submitted, stored), stored, new Set(["v48"]))
    expect(plan.frozenIds).toEqual(["v48"])
    expect(plan.removals).toEqual([])
    expect(plan.kept).toEqual([])
  })

  it("leaves everything to the impact check when nothing is archived", () => {
    const submitted = [{ options: { Size: "24mm" }, sku: "A", price: 1 }]
    const plan = planArchivedVariants(matchVariants(submitted, stored), stored, new Set())
    expect(plan.removals.map((r) => r.id)).toEqual(["v48", "v72"])
    expect(plan.frozenIds).toEqual([])
  })
})

describe("value order (2026-10-06)", () => {
  it("orders values by pg_attributes, not by the option's (unordered) values", () => {
    const form = toProductForm({
      id: "p",
      title: "Pizza Box",
      metadata: {
        pg_attributes: [
          { section: "size", name: "Size", kind: "text_options", values: [{ value: "10\"" }, { value: "12\"" }, { value: "14\"" }] },
        ],
      },
      options: [{ id: "o", title: "Size", values: [{ value: "14\"" }, { value: "9\"" }, { value: "10\"" }, { value: "12\"" }] }],
      variants: [],
    } as unknown as RawProduct)
    expect(form.attributes![0].values.map((v) => v.value)).toEqual(["10\"", "12\"", "14\"", "9\""])
  })

  it("puts a retained value back in its stored position", () => {
    const text = (values: string[]): AttributeInput => ({
      section: "size",
      name: "Size",
      kind: "text_options",
      values: values.map((value) => ({ value })),
    })
    const { attributes } = retainArchivedValues(
      [text(["12\"", "14\"", "11\""])],
      [text(["10\"", "12\"", "14\""])],
      [{ Size: "10\"" }]
    )
    expect(attributes[0].values.map((v) => v.value)).toEqual(["10\"", "12\"", "14\"", "11\""])
  })
})
