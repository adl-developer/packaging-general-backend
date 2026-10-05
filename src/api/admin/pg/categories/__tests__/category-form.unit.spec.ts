import {
  CATEGORY_ICONS,
  categoryMetadata,
  deleteBlockedReason,
  duplicateNameError,
  orderedCategories,
  planMove,
  toAdminCategory,
  validateCategoryForm,
} from "../category-form"

describe("validateCategoryForm", () => {
  it("accepts a minimal valid category", () => {
    expect(validateCategoryForm({ name: "Gift Boxes" })).toEqual([])
  })

  it("accepts every advertised icon key", () => {
    for (const icon of CATEGORY_ICONS) {
      expect(validateCategoryForm({ name: "Gift Boxes", icon })).toEqual([])
    }
  })

  it("rejects a blank name", () => {
    const errors = validateCategoryForm({ name: "   " })
    expect(errors.map((e) => e.field)).toContain("name")
  })

  it("rejects a name over 80 characters", () => {
    const errors = validateCategoryForm({ name: "x".repeat(81) })
    expect(errors.map((e) => e.field)).toContain("name")
  })

  it("rejects an unknown icon key", () => {
    const errors = validateCategoryForm({ name: "Gift Boxes", icon: "rocket" })
    expect(errors.map((e) => e.field)).toContain("icon")
  })

  it("rejects a description over 500 characters", () => {
    const errors = validateCategoryForm({
      name: "Gift Boxes",
      description: "x".repeat(501),
    })
    expect(errors.map((e) => e.field)).toContain("description")
  })

  it("returns EVERY failure, not just the first", () => {
    const errors = validateCategoryForm({
      name: "",
      icon: "rocket",
      description: "x".repeat(501),
    })
    expect(errors.length).toBe(3)
  })
})

describe("duplicateNameError", () => {
  const existing = [
    { id: "cat_1", name: "Food Packaging" },
    { id: "cat_2", name: "RSC Cartons" },
  ]

  it("flags a duplicate name case-insensitively and trimmed", () => {
    expect(duplicateNameError("  food packaging ", existing)).not.toBeNull()
  })

  it("allows a category to keep its own name on update", () => {
    expect(duplicateNameError("Food Packaging", existing, "cat_1")).toBeNull()
  })

  it("returns null for a unique name", () => {
    expect(duplicateNameError("Gift Boxes", existing)).toBeNull()
  })
})

describe("orderedCategories", () => {
  it("orders by rank when ranks are distinct", () => {
    const rows = [
      { id: "b", name: "B", handle: "b", rank: 2 },
      { id: "a", name: "A", handle: "a", rank: 1 },
    ]
    expect(orderedCategories(rows).map((c) => c.id)).toEqual(["a", "b"])
  })

  // The 4 imported categories were created with NO rank (all 0). Alphabetical
  // order would put Die Cut Boxes first, changing the homepage — the curated
  // order (RSC, Die Cut, Food, Accessories) must survive until someone
  // deliberately reorders.
  it("breaks rank ties with the canonical catalog order", () => {
    const rows = [
      { id: "d", name: "Die Cut Boxes", handle: "die-cut-boxes", rank: 0 },
      { id: "p", name: "Packaging Accessories", handle: "packaging-accessories", rank: 0 },
      { id: "r", name: "RSC Cartons", handle: "rsc-cartons", rank: 0 },
      { id: "f", name: "Food Packaging", handle: "food-packaging", rank: 0 },
    ]
    expect(orderedCategories(rows).map((c) => c.id)).toEqual([
      "r",
      "d",
      "f",
      "p",
    ])
  })

  it("puts unknown handles after known ones at equal rank, by name", () => {
    const rows = [
      { id: "z", name: "Zip Bags", handle: "zip-bags", rank: 0 },
      { id: "g", name: "Gift Boxes", handle: "gift-boxes", rank: 0 },
      { id: "r", name: "RSC Cartons", handle: "rsc-cartons", rank: 0 },
    ]
    expect(orderedCategories(rows).map((c) => c.id)).toEqual(["r", "g", "z"])
  })
})

describe("planMove", () => {
  const rows = [
    { id: "a", name: "A", handle: "a", rank: 0 },
    { id: "b", name: "B", handle: "b", rank: 0 },
    { id: "c", name: "C", handle: "c", rank: 0 },
  ]

  it("moving up swaps with the previous category and renumbers 0..n-1", () => {
    const updates = planMove(rows, "b", "up")
    // Renumbering resolves the all-zero ranks the import left behind. "b"
    // lands on rank 0, which it already stores, so no update row for it.
    expect(updates).toEqual([
      { id: "a", rank: 1 },
      { id: "c", rank: 2 },
    ])
  })

  it("moving down swaps with the next category", () => {
    const updates = planMove(rows, "b", "down")
    // "a" keeps its stored rank 0; only the rows that actually change move.
    expect(updates).toEqual([
      { id: "c", rank: 1 },
      { id: "b", rank: 2 },
    ])
  })

  it("only returns rows whose rank actually changes", () => {
    const distinct = [
      { id: "a", name: "A", handle: "a", rank: 0 },
      { id: "b", name: "B", handle: "b", rank: 1 },
      { id: "c", name: "C", handle: "c", rank: 2 },
    ]
    expect(planMove(distinct, "c", "up")).toEqual([
      { id: "c", rank: 1 },
      { id: "b", rank: 2 },
    ])
  })

  it("returns null at the top edge", () => {
    const distinct = [
      { id: "a", name: "A", handle: "a", rank: 0 },
      { id: "b", name: "B", handle: "b", rank: 1 },
    ]
    expect(planMove(distinct, "a", "up")).toBeNull()
  })

  it("returns null at the bottom edge", () => {
    const distinct = [
      { id: "a", name: "A", handle: "a", rank: 0 },
      { id: "b", name: "B", handle: "b", rank: 1 },
    ]
    expect(planMove(distinct, "b", "down")).toBeNull()
  })

  it("returns null for an unknown id", () => {
    expect(planMove(rows, "nope", "up")).toBeNull()
  })
})

describe("deleteBlockedReason", () => {
  it("refuses while products remain, naming the count", () => {
    expect(deleteBlockedReason(3)).toContain("3 products")
    expect(deleteBlockedReason(1)).toContain("1 product")
  })

  it("allows deleting an empty category", () => {
    expect(deleteBlockedReason(0)).toBeNull()
  })
})

describe("toAdminCategory", () => {
  const raw = {
    id: "cat_1",
    name: "Food Packaging",
    handle: "food-packaging",
    description: "Food-safe boxes.",
    is_active: true,
    rank: 2,
    metadata: { icon: "utensils" },
    products: [
      { id: "p1", status: "published" },
      { id: "p2", status: "draft" },
    ],
  }

  it("maps a graph row to the portal shape", () => {
    expect(toAdminCategory(raw)).toEqual({
      id: "cat_1",
      name: "Food Packaging",
      handle: "food-packaging",
      description: "Food-safe boxes.",
      icon: "utensils",
      image: null,
      visible: true,
      rank: 2,
      productCount: 2,
      publishedCount: 1,
    })
  })

  it("drops an unknown stored icon rather than passing it through", () => {
    const mapped = toAdminCategory({
      ...raw,
      metadata: { icon: "rocket" },
    })
    expect(mapped.icon).toBeNull()
  })

  it("tolerates null metadata, description and products", () => {
    const mapped = toAdminCategory({
      id: "cat_2",
      name: "Bare",
      handle: "bare",
      description: null,
      is_active: false,
      rank: 0,
      metadata: null,
      products: null,
    })
    expect(mapped).toEqual({
      id: "cat_2",
      name: "Bare",
      handle: "bare",
      description: "",
      icon: null,
      image: null,
      visible: false,
      rank: 0,
      productCount: 0,
      publishedCount: 0,
    })
  })
})

describe("category image", () => {
  const MEDIA = "https://media.packaginggeneral.com"
  const previous = process.env.R2_PUBLIC_URL
  beforeEach(() => {
    process.env.R2_PUBLIC_URL = MEDIA
  })
  afterEach(() => {
    if (previous === undefined) delete process.env.R2_PUBLIC_URL
    else process.env.R2_PUBLIC_URL = previous
  })

  describe("validateCategoryForm", () => {
    it("accepts an image on the store's own media domain", () => {
      expect(
        validateCategoryForm({
          name: "Gift Boxes",
          image: `${MEDIA}/categories/gift-01J9ZX.webp`,
        })
      ).toEqual([])
    })

    it("accepts null and empty string as 'remove the image'", () => {
      expect(validateCategoryForm({ name: "Gift Boxes", image: null })).toEqual([])
      expect(validateCategoryForm({ name: "Gift Boxes", image: "" })).toEqual([])
    })

    it("rejects an image hosted anywhere else", () => {
      const errors = validateCategoryForm({
        name: "Gift Boxes",
        image: "https://evil.example.com/x.webp",
      })
      expect(errors.map((e) => e.field)).toContain("image")
    })

    it("rejects a non-http(s) URL even when no media domain is configured", () => {
      delete process.env.R2_PUBLIC_URL
      for (const image of ["javascript:alert(1)", "data:image/png;base64,AAAA", "not a url"]) {
        const errors = validateCategoryForm({ name: "Gift Boxes", image })
        expect(errors.map((e) => e.field)).toContain("image")
      }
    })

    it("rejects a URL over 2048 characters", () => {
      const errors = validateCategoryForm({
        name: "Gift Boxes",
        image: `${MEDIA}/${"a".repeat(2050)}.webp`,
      })
      expect(errors.map((e) => e.field)).toContain("image")
    })

    it("rejects a non-string image", () => {
      const errors = validateCategoryForm({
        name: "Gift Boxes",
        image: 42 as unknown as string,
      })
      expect(errors.map((e) => e.field)).toContain("image")
    })
  })

  describe("categoryMetadata", () => {
    const stored = { icon: "box", pg_other: "keep me" }

    it("returns undefined when the form touches neither icon nor image", () => {
      expect(categoryMetadata(stored, { name: "X" })).toBeUndefined()
    })

    it("merges a new image over stored keys without dropping them", () => {
      expect(
        categoryMetadata(stored, { name: "X", image: `${MEDIA}/a.webp` })
      ).toEqual({ icon: "box", pg_other: "keep me", image: `${MEDIA}/a.webp` })
    })

    it("clears the image with an empty string (metadata keys can't be deleted by merge)", () => {
      expect(
        categoryMetadata({ ...stored, image: `${MEDIA}/a.webp` }, { name: "X", image: null })
      ).toEqual({ icon: "box", pg_other: "keep me", image: "" })
    })

    it("leaves a stored image alone when the form omits the field (older portal)", () => {
      expect(
        categoryMetadata({ image: `${MEDIA}/a.webp` }, { name: "X", icon: "tag" })
      ).toEqual({ image: `${MEDIA}/a.webp`, icon: "tag" })
    })

    it("starts from nothing for a new category", () => {
      expect(
        categoryMetadata(null, { name: "X", icon: "tag", image: `${MEDIA}/a.webp` })
      ).toEqual({ icon: "tag", image: `${MEDIA}/a.webp` })
    })
  })

  describe("toAdminCategory", () => {
    const base = {
      id: "cat_1",
      name: "Gift Boxes",
      handle: "gift-boxes",
      is_active: true,
      rank: 0,
      products: [],
    }

    it("reads the stored image", () => {
      expect(
        toAdminCategory({ ...base, metadata: { image: `${MEDIA}/a.webp` } }).image
      ).toBe(`${MEDIA}/a.webp`)
    })

    it("treats a cleared or non-string image as none", () => {
      expect(toAdminCategory({ ...base, metadata: { image: "" } }).image).toBeNull()
      expect(toAdminCategory({ ...base, metadata: { image: 7 } }).image).toBeNull()
    })
  })
})
