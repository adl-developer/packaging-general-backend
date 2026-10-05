import {
  ARCHIVE_ONLY_ACTIVE_VARIANT_MESSAGE,
  archiveMetadata,
  isArchived,
  lastActiveVariantError,
  planOpenCartRemovals,
  restoredStatus,
  unarchiveMetadata,
  withoutArchivedVariants,
} from "../archive"

const NOW = new Date("2026-10-05T10:00:00.000Z")

describe("isArchived", () => {
  it("is true only for the literal true flag", () => {
    expect(isArchived({ pg_archived: true })).toBe(true)
    for (const metadata of [null, undefined, {}, { pg_archived: false }, { pg_archived: "true" }]) {
      expect(isArchived(metadata as Record<string, unknown> | null)).toBe(false)
    }
  })
})

describe("archiveMetadata", () => {
  it("stamps who/when and keeps every other key", () => {
    expect(
      archiveMetadata({ tiers: [], pg_attributes: [1] }, { name: "Ama" }, NOW, "published")
    ).toEqual({
      tiers: [],
      pg_attributes: [1],
      pg_archived: true,
      pg_archived_at: "2026-10-05T10:00:00.000Z",
      pg_archived_by: "Ama",
      pg_status_before_archive: "published",
    })
  })

  it("omits the status for variants (they have none)", () => {
    const meta = archiveMetadata(null, { name: "Ama" }, NOW)
    expect(meta).not.toHaveProperty("pg_status_before_archive")
    expect(meta.pg_archived).toBe(true)
  })
})

describe("unarchiveMetadata", () => {
  it("clears the flags with falsy values (a shallow merge can't delete keys)", () => {
    expect(
      unarchiveMetadata({
        tiers: [],
        pg_archived: true,
        pg_archived_at: "x",
        pg_archived_by: "Ama",
        pg_status_before_archive: "published",
      })
    ).toEqual({
      tiers: [],
      pg_archived: false,
      pg_archived_at: "",
      pg_archived_by: "",
      pg_status_before_archive: "",
    })
  })
})

describe("restoredStatus", () => {
  it("returns the status the product had before it was archived", () => {
    expect(restoredStatus({ pg_status_before_archive: "published" })).toBe("published")
    expect(restoredStatus({ pg_status_before_archive: "draft" })).toBe("draft")
  })

  it("falls back to draft when the stored value is missing or odd", () => {
    expect(restoredStatus(null)).toBe("draft")
    expect(restoredStatus({ pg_status_before_archive: "" })).toBe("draft")
    expect(restoredStatus({ pg_status_before_archive: "deleted" })).toBe("draft")
  })
})

describe("planOpenCartRemovals", () => {
  const lines = [
    { id: "li_1", cart_id: "cart_a", variant_id: "v1" },
    { id: "li_2", cart_id: "cart_a", variant_id: "v2" },
    { id: "li_3", cart_id: "cart_b", variant_id: "v1" },
    { id: "li_4", cart_id: "cart_done", variant_id: "v1" },
    { id: "li_5", cart_id: null, variant_id: "v1" },
  ]

  it("groups line ids by OPEN cart and ignores completed carts", () => {
    const plan = planOpenCartRemovals(lines, new Set(["cart_a", "cart_b"]))
    expect(plan).toEqual(
      new Map([
        ["cart_a", ["li_1", "li_2"]],
        ["cart_b", ["li_3"]],
      ])
    )
  })

  it("is empty when no open cart holds the items", () => {
    expect(planOpenCartRemovals(lines, new Set()).size).toBe(0)
  })
})

describe("lastActiveVariantError", () => {
  const variants = [
    { id: "v1", metadata: null },
    { id: "v2", metadata: { pg_archived: true } },
    { id: "v3", metadata: {} },
  ]

  it("allows archiving while another active variant remains", () => {
    expect(lastActiveVariantError(variants, "v1")).toBeNull()
  })

  it("refuses to archive the product's only remaining active variant", () => {
    const one = [
      { id: "v1", metadata: null },
      { id: "v2", metadata: { pg_archived: true } },
    ]
    expect(lastActiveVariantError(one, "v1")).toBe(ARCHIVE_ONLY_ACTIVE_VARIANT_MESSAGE)
  })
})

describe("withoutArchivedVariants", () => {
  it("drops archived variants and keeps everything else", () => {
    const out = withoutArchivedVariants([
      {
        id: "p1",
        title: "Pizza Box",
        variants: [
          { id: "v1", metadata: { pg_archived: true } },
          { id: "v2", metadata: null },
          { id: "v3", metadata: { pg_archived: false } },
        ],
      },
      { id: "p2", title: "Tape", variants: null },
    ])
    expect(out).toEqual([
      {
        id: "p1",
        title: "Pizza Box",
        variants: [
          { id: "v2", metadata: null },
          { id: "v3", metadata: { pg_archived: false } },
        ],
      },
      { id: "p2", title: "Tape", variants: [] },
    ])
  })
})
