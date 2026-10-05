import { buildArchiveList } from "../archive-list"

const archived = (at: string, by = "Ama") => ({
  pg_archived: true,
  pg_archived_at: at,
  pg_archived_by: by,
})

describe("buildArchiveList", () => {
  const products = [
    {
      id: "p_live",
      title: "Pizza Box",
      thumbnail: "https://media/p.webp",
      metadata: null,
      variants: [
        {
          id: "v_10w",
          sku: "PB-10-W",
          title: "10 / White",
          metadata: archived("2026-10-04T09:00:00.000Z"),
          options: [
            { value: "10\"", option: { title: "Size" } },
            { value: "White", option: { title: "Colour" } },
          ],
        },
        { id: "v_12b", sku: "PB-12-B", title: "12 / Brown", metadata: null, options: [] },
      ],
    },
    {
      id: "p_old",
      title: "Old Carton",
      thumbnail: null,
      metadata: archived("2026-10-05T08:00:00.000Z", "Kofi"),
      variants: [
        // An archived variant of an ARCHIVED product is listed only under the
        // product — unarchiving the product is what brings it back.
        { id: "v_old", sku: "OC-1", title: "One", metadata: archived("2026-10-01T00:00:00.000Z"), options: [] },
        { id: "v_old2", sku: "OC-2", title: "Two", metadata: null, options: [] },
      ],
    },
    { id: "p_plain", title: "Tape", thumbnail: null, metadata: { pg_archived: false }, variants: [] },
  ]

  it("lists archived products with who/when and their variant count", () => {
    expect(buildArchiveList(products).products).toEqual([
      {
        id: "p_old",
        title: "Old Carton",
        thumbnail: null,
        archivedAt: "2026-10-05T08:00:00.000Z",
        archivedBy: "Kofi",
        variantCount: 2,
      },
    ])
  })

  it("lists archived variants only of products that are still active", () => {
    expect(buildArchiveList(products).variants).toEqual([
      {
        id: "v_10w",
        productId: "p_live",
        productTitle: "Pizza Box",
        thumbnail: "https://media/p.webp",
        label: "10\" / White",
        sku: "PB-10-W",
        archivedAt: "2026-10-04T09:00:00.000Z",
        archivedBy: "Ama",
      },
    ])
  })

  it("sorts newest first and falls back to the variant title for a label", () => {
    const list = buildArchiveList([
      {
        id: "p",
        title: "P",
        thumbnail: null,
        metadata: null,
        variants: [
          { id: "a", sku: "A", title: "Alpha", metadata: archived("2026-10-01T00:00:00.000Z"), options: [] },
          { id: "b", sku: null, title: "Beta", metadata: archived("2026-10-03T00:00:00.000Z"), options: [] },
          { id: "c", sku: "C", title: "Live", metadata: null, options: [] },
        ],
      },
    ])
    expect(list.variants.map((v) => [v.id, v.label, v.sku])).toEqual([
      ["b", "Beta", null],
      ["a", "Alpha", "A"],
    ])
  })
})
