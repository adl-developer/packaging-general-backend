/**
 * Real product catalog — hand-curated from the client's
 * PG_Product_Input_Template.xlsx (received 2026-07-21).
 *
 * In-scope tabs: RSC Cartons, Die Cut Boxes, Food Packaging, Packaging
 * Accessories. The sheet arrived WITHOUT prices, stock data, or die-cut
 * dimensions — every price below is a PLACEHOLDER (volume-scaled, plausible
 * only) and every product carries `pricing_placeholder: true` so real prices
 * are easy to sweep in when the client returns the completed sheet.
 *
 * Curation decisions (don't re-derive from the sheet blindly):
 *  - RSC rows 4–7 are duplicated in rows 8–17 → deduped to 11 unique specs,
 *    grouped by board/colour into 3 products with a Size option each.
 *  - Yam 20kg/25kg and Archive Small/Large are size options of one product.
 *  - Pizza Box colour maps to the `Material` option — the storefront
 *    customizer only understands option titles Size / Material / Printing.
 *  - SKUs extend the client's own scheme from the MOQ Pricing Summary tab
 *    (PG-RSC-001-BR = 600³ single wall brown, PG-RSC-002-BR/WH = 400³,
 *    PG-RSC-003-BR = 600³ double wall).
 *  - MOQ tiers follow the client's 25 / 50 / 100 / 250-unit scheme; the
 *    discount percentages are placeholders like the prices.
 *
 * Bump CATALOG_VERSION when editing product/variant shapes — import-catalog
 * deletes + recreates products whose metadata.catalog_version is lower.
 */

export const CATALOG_VERSION = 1

/** Client MOQ tier scheme (base tier = MOQ itself, added per product). */
export const BOX_TIERS = [
  { min_quantity: 50, label: "Bulk discount", discount_pct: 5 },
  { min_quantity: 100, label: "Volume discount", discount_pct: 10 },
  { min_quantity: 250, label: "Best pricing", discount_pct: 15 },
]

export const BOX_MOQ = 25

export interface CatalogVariant {
  title: string
  sku: string
  /** Option values keyed by option title (Size / Material). */
  options: Record<string, string>
  /** Placeholder base GHS unit price (tier discounts applied on top). */
  basePrice: number
  /** Outer dimensions in mm (storefront renders size labels from these). */
  length?: number
  width?: number
  height?: number
}

export interface CatalogProduct {
  title: string
  handle: string
  category: string
  description: string
  moq: number
  weight: number
  features: string[]
  /** Mirrored into metadata.materials for the customizer (Pizza Box only). */
  materialsMeta?: { value: string; description: string }[]
  /** Extra metadata merged in (e.g. cross_sell, unit_label). */
  extraMetadata?: Record<string, unknown>
  /** true → box MOQ tiers apply; false → single flat price (accessories). */
  tiered: boolean
  options: { title: string; values: string[] }[]
  variants: CatalogVariant[]
}

/** Existing seeded products updated in place (handle must already exist) —
 *  product-level fields only; their single variant/SKU/price is left alone so
 *  cart lines and the storefront CROSS_SELL_HANDLES keep working. */
export interface CatalogProductUpdate {
  handle: string
  title: string
  category: string
  description: string
  features: string[]
  extraMetadata?: Record<string, unknown>
}

export const CATEGORIES = [
  "RSC Cartons",
  "Die Cut Boxes",
  "Food Packaging",
  "Packaging Accessories",
]

/** Old sample/seed entities removed once the real catalog is in. */
export const SAMPLE_PRODUCT_HANDLES = [
  "shipping-carton",
  "mailer-box",
  "folding-carton",
  "export-agro-box",
]
export const OBSOLETE_CATEGORY_NAMES = [
  "Shipping Cartons",
  "Mailer Boxes",
  "Folding Cartons",
  "Export & Agro",
  "Accessories",
]

const mm = (l: number, w: number, h: number) => ({
  length: l,
  width: w,
  height: h,
})

const sizeLabel = (l: number, w: number, h: number) => `${l}×${w}×${h} mm`

/** RSC size spec: dims + SKU + placeholder price. */
const rsc = (
  l: number,
  w: number,
  h: number,
  sku: string,
  basePrice: number
): CatalogVariant => ({
  title: sizeLabel(l, w, h),
  sku,
  options: { Size: sizeLabel(l, w, h) },
  basePrice,
  ...mm(l, w, h),
})

export const CATALOG_PRODUCTS: CatalogProduct[] = [
  // ── RSC Cartons ──────────────────────────────────────────────────────────
  {
    title: "RSC Carton — Brown (Single Wall)",
    handle: "rsc-carton-brown",
    category: "RSC Cartons",
    description:
      "Regular Slotted Container in kraft brown, single wall C-flute board. " +
      "The workhorse shipping carton for storage, e-commerce and general " +
      "dispatch — available in 8 stock sizes.",
    moq: BOX_MOQ,
    weight: 400,
    features: ["8 sizes available", "Single wall C-flute", "Kraft brown"],
    tiered: true,
    options: [
      {
        title: "Size",
        values: [
          sizeLabel(360, 240, 230),
          sizeLabel(378, 287, 272),
          sizeLabel(410, 300, 250),
          sizeLabel(370, 280, 310),
          sizeLabel(400, 400, 400),
          sizeLabel(445, 425, 520),
          sizeLabel(540, 460, 460),
          sizeLabel(600, 600, 600),
        ],
      },
    ],
    variants: [
      rsc(360, 240, 230, "PG-RSC-008-BR", 9.5),
      rsc(378, 287, 272, "PG-RSC-005-BR", 11),
      rsc(410, 300, 250, "PG-RSC-006-BR", 11.5),
      rsc(370, 280, 310, "PG-RSC-009-BR", 12),
      rsc(400, 400, 400, "PG-RSC-002-BR", 15),
      rsc(445, 425, 520, "PG-RSC-007-BR", 20),
      rsc(540, 460, 460, "PG-RSC-010-BR", 22),
      rsc(600, 600, 600, "PG-RSC-001-BR", 30),
    ],
  },
  {
    title: "RSC Carton — White (Single Wall)",
    handle: "rsc-carton-white",
    category: "RSC Cartons",
    description:
      "Regular Slotted Container with a clean white finish, single wall " +
      "C-flute board. A premium look for retail-facing shipments.",
    moq: BOX_MOQ,
    weight: 400,
    features: ["White finish", "Single wall C-flute", "Retail-ready look"],
    tiered: true,
    options: [{ title: "Size", values: [sizeLabel(400, 400, 400)] }],
    variants: [rsc(400, 400, 400, "PG-RSC-002-WH", 16.5)],
  },
  {
    title: "RSC Carton — Heavy Duty (Double Wall)",
    handle: "rsc-carton-heavy-duty",
    category: "RSC Cartons",
    description:
      "Double wall BC-flute Regular Slotted Container in kraft brown. Extra " +
      "crush strength for heavy goods, stacking and export loads.",
    moq: BOX_MOQ,
    weight: 600,
    features: ["Double wall BC-flute", "Extra strength for heavy loads", "Kraft brown"],
    tiered: true,
    options: [
      {
        title: "Size",
        values: [sizeLabel(400, 400, 400), sizeLabel(600, 600, 600)],
      },
    ],
    variants: [
      rsc(400, 400, 400, "PG-RSC-004-BR", 19),
      rsc(600, 600, 600, "PG-RSC-003-BR", 38),
    ],
  },

  // ── Die Cut Boxes (client provided names only — no dims yet) ─────────────
  {
    title: "Yam Box",
    handle: "yam-box",
    category: "Die Cut Boxes",
    description:
      "Die cut carton sized for yam export and bulk produce handling, in " +
      "20kg and 25kg capacities.",
    moq: BOX_MOQ,
    weight: 700,
    features: ["20kg and 25kg capacities", "Die cut ventilated design", "Export grade"],
    tiered: true,
    options: [{ title: "Size", values: ["20kg", "25kg"] }],
    variants: [
      { title: "20kg", sku: "PG-DCB-001", options: { Size: "20kg" }, basePrice: 25 },
      { title: "25kg", sku: "PG-DCB-002", options: { Size: "25kg" }, basePrice: 28 },
    ],
  },
  {
    title: "Vegetable Carton",
    handle: "vegetable-carton",
    category: "Die Cut Boxes",
    description:
      "Ventilated die cut carton for fresh vegetables and produce — keeps " +
      "airflow moving from farm to market.",
    moq: BOX_MOQ,
    weight: 500,
    features: ["Ventilated die cut design", "Fresh produce grade"],
    tiered: true,
    options: [{ title: "Size", values: ["Standard"] }],
    variants: [
      { title: "Standard", sku: "PG-DCB-003", options: { Size: "Standard" }, basePrice: 18 },
    ],
  },
  {
    title: "Mango Box",
    handle: "mango-box",
    category: "Die Cut Boxes",
    description:
      "Die cut tray-style carton for mango packing and export, designed for " +
      "safe stacking of delicate fruit.",
    moq: BOX_MOQ,
    weight: 450,
    features: ["Fruit export design", "Stackable die cut tray"],
    tiered: true,
    options: [{ title: "Size", values: ["Standard"] }],
    variants: [
      { title: "Standard", sku: "PG-DCB-004", options: { Size: "Standard" }, basePrice: 15 },
    ],
  },
  {
    title: "Archive Box",
    handle: "archive-box",
    category: "Die Cut Boxes",
    description:
      "Die cut archive/document storage box with lift-off access — ideal for " +
      "offices, records rooms and storage facilities.",
    moq: BOX_MOQ,
    weight: 500,
    features: ["Small and Large sizes", "Document storage design"],
    tiered: true,
    options: [{ title: "Size", values: ["Small", "Large"] }],
    variants: [
      { title: "Small", sku: "PG-DCB-006", options: { Size: "Small" }, basePrice: 18 },
      { title: "Large", sku: "PG-DCB-005", options: { Size: "Large" }, basePrice: 22 },
    ],
  },
  {
    title: "Packaging Tray",
    handle: "packaging-tray",
    category: "Die Cut Boxes",
    description:
      "Open die cut tray for display, sorting and light produce handling.",
    moq: BOX_MOQ,
    weight: 250,
    features: ["Open tray format", "Display and handling"],
    tiered: true,
    options: [{ title: "Size", values: ["Standard"] }],
    variants: [
      { title: "Standard", sku: "PG-DCB-007", options: { Size: "Standard" }, basePrice: 8 },
    ],
  },

  // ── Food Packaging ───────────────────────────────────────────────────────
  {
    title: "Pizza Box",
    handle: "pizza-box",
    category: "Food Packaging",
    description:
      "Corrugated pizza box in 10\" to 16\" sizes, kraft brown or white. " +
      "10–12\" in E-flute, 14–16\" in sturdier B-flute.",
    moq: BOX_MOQ,
    weight: 200,
    features: ['Sizes 10" to 16"', "Brown kraft or white", "Food-safe corrugated board"],
    materialsMeta: [
      { value: "Brown Kraft", description: "Kraft brown corrugated finish" },
      { value: "White", description: "White coated corrugated finish" },
    ],
    tiered: true,
    options: [
      { title: "Size", values: ['10"', '12"', '14"', '16"'] },
      { title: "Material", values: ["Brown Kraft", "White"] },
    ],
    variants: [
      { title: '10" / Brown Kraft', sku: "PG-FPK-001-BR", options: { Size: '10"', Material: "Brown Kraft" }, basePrice: 5.5 },
      { title: '10" / White', sku: "PG-FPK-001-WH", options: { Size: '10"', Material: "White" }, basePrice: 6 },
      { title: '12" / Brown Kraft', sku: "PG-FPK-002-BR", options: { Size: '12"', Material: "Brown Kraft" }, basePrice: 6.5 },
      { title: '12" / White', sku: "PG-FPK-002-WH", options: { Size: '12"', Material: "White" }, basePrice: 7 },
      { title: '14" / Brown Kraft', sku: "PG-FPK-003-BR", options: { Size: '14"', Material: "Brown Kraft" }, basePrice: 7.5 },
      { title: '14" / White', sku: "PG-FPK-003-WH", options: { Size: '14"', Material: "White" }, basePrice: 8 },
      { title: '16" / Brown Kraft', sku: "PG-FPK-004-BR", options: { Size: '16"', Material: "Brown Kraft" }, basePrice: 8.5 },
      { title: '16" / White', sku: "PG-FPK-004-WH", options: { Size: '16"', Material: "White" }, basePrice: 9 },
    ],
  },
  {
    title: "Food Box — No Window",
    handle: "food-box",
    category: "Food Packaging",
    description:
      "Kraft brown takeaway food box (no window) in 800ml to 2000ml sizes — " +
      "for rice dishes, meals and hot food service.",
    moq: BOX_MOQ,
    weight: 100,
    features: ["800ml to 2000ml", "Kraft brown", "Grease-resistant food board"],
    tiered: true,
    options: [
      { title: "Size", values: ["800ml", "1000ml", "1400ml", "2000ml"] },
    ],
    variants: [
      { title: "800ml", sku: "PG-FPK-005", options: { Size: "800ml" }, basePrice: 4 },
      { title: "1000ml", sku: "PG-FPK-006", options: { Size: "1000ml" }, basePrice: 4.5 },
      { title: "1400ml", sku: "PG-FPK-007", options: { Size: "1400ml" }, basePrice: 5 },
      { title: "2000ml", sku: "PG-FPK-008", options: { Size: "2000ml" }, basePrice: 6 },
    ],
  },
  {
    title: "Food Box — Window",
    handle: "food-box-window",
    category: "Food Packaging",
    description:
      "Kraft brown takeaway food box with a clear display window, in 900ml " +
      "to 1600ml sizes — lets the food sell itself.",
    moq: BOX_MOQ,
    weight: 110,
    features: ["900ml to 1600ml", "Clear display window", "Kraft brown"],
    tiered: true,
    options: [{ title: "Size", values: ["900ml", "1200ml", "1600ml"] }],
    variants: [
      { title: "900ml", sku: "PG-FPK-009", options: { Size: "900ml" }, basePrice: 5 },
      { title: "1200ml", sku: "PG-FPK-010", options: { Size: "1200ml" }, basePrice: 5.5 },
      { title: "1600ml", sku: "PG-FPK-011", options: { Size: "1600ml" }, basePrice: 6.5 },
    ],
  },

  // ── Packaging Accessories (new items — 3 existing ones updated below) ────
  {
    title: "Packaging Tape — Brown 24mm",
    handle: "packaging-tape-brown-24mm",
    category: "Packaging Accessories",
    description: "Brown BOPP packaging tape, 24mm width.",
    moq: 1,
    weight: 100,
    features: ["24mm width", "Sold per roll"],
    extraMetadata: { unit_label: "per roll" },
    tiered: false,
    options: [{ title: "Unit", values: ["Roll"] }],
    variants: [
      { title: "Roll", sku: "PG-ACC-003", options: { Unit: "Roll" }, basePrice: 8 },
    ],
  },
  {
    title: "Packaging Tape — Clear 24mm",
    handle: "packaging-tape-clear-24mm",
    category: "Packaging Accessories",
    description: "Clear BOPP packaging tape, 24mm width.",
    moq: 1,
    weight: 100,
    features: ["24mm width", "Sold per roll"],
    extraMetadata: { unit_label: "per roll" },
    tiered: false,
    options: [{ title: "Unit", values: ["Roll"] }],
    variants: [
      { title: "Roll", sku: "PG-ACC-004", options: { Unit: "Roll" }, basePrice: 9 },
    ],
  },
  {
    title: "Stretch Wrap",
    handle: "stretch-wrap",
    category: "Packaging Accessories",
    description:
      "Stretch/shrink film for pallet wrapping and load securing.",
    moq: 1,
    weight: 1500,
    features: ["Pallet wrapping", "Sold per roll"],
    extraMetadata: { unit_label: "per roll" },
    tiered: false,
    options: [{ title: "Unit", values: ["Roll"] }],
    variants: [
      { title: "Roll", sku: "PG-ACC-005", options: { Unit: "Roll" }, basePrice: 45 },
    ],
  },
  {
    title: "Shredded Paper",
    handle: "shredded-paper",
    category: "Packaging Accessories",
    description:
      "Shredded paper void fill for protective and presentation packaging.",
    moq: 1,
    weight: 500,
    features: ["Void fill and presentation", "Sold per pack"],
    extraMetadata: { unit_label: "per pack" },
    tiered: false,
    options: [{ title: "Unit", values: ["Pack"] }],
    variants: [
      { title: "Pack", sku: "PG-ACC-007", options: { Unit: "Pack" }, basePrice: 30 },
    ],
  },
]

/** Existing seeded accessories, matched by handle — recategorized + re-described
 *  in place. Variant, SKU and price untouched (cross-sell + cart safety). */
export const CATALOG_PRODUCT_UPDATES: CatalogProductUpdate[] = [
  {
    handle: "packaging-tape-brown",
    title: "Packaging Tape — Brown 48mm",
    category: "Packaging Accessories",
    description: "Brown BOPP packaging tape, 48mm width — heavy-duty carton sealing.",
    features: ["48mm width", "Sold per roll"],
    extraMetadata: { cross_sell: true, unit_label: "per roll" },
  },
  {
    handle: "packaging-tape-clear",
    title: "Packaging Tape — Clear 48mm",
    category: "Packaging Accessories",
    description: "Clear BOPP packaging tape, 48mm width — heavy-duty carton sealing.",
    features: ["48mm width", "Sold per roll"],
    extraMetadata: { cross_sell: true, unit_label: "per roll" },
  },
  {
    handle: "bubble-wrap",
    title: "Bubble Wrap",
    category: "Packaging Accessories",
    description: "Protective bubble wrap for fragile goods and void fill.",
    features: ["Protective cushioning", "Sold per roll"],
    extraMetadata: { cross_sell: true, unit_label: "per roll" },
  },
]
