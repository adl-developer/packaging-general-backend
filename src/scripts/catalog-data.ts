/**
 * Real product catalog — hand-curated from the client's
 * PG_Product_Input_Template.xlsx + [Internal] PG Universal Product List.xlsx.
 *
 * STRUCTURE (per founder feedback 2026-07-23): the browse page shows one card
 * per PRODUCT FAMILY (Pizza Box, Packaging Tape, Yam Box, …) and every
 * variation — colour, width, window, board grade, size — is an OPTION inside
 * that product, never a separate product. "Packaging tape clear" must not be
 * a separate product from "packaging tape brown".
 *
 * The sheets arrived WITHOUT prices, stock data, or die-cut dimensions —
 * every price below is a PLACEHOLDER (volume-scaled, plausible only) and every
 * product carries `pricing_placeholder: true` so real prices are easy to sweep
 * in when the client returns the completed sheet.
 *
 * Curation decisions (don't re-derive from the sheets blindly):
 *  - RSC sheet rows are duplicated (3 pairs) → deduped to 11 unique specs,
 *    ONE product: Size × Spec (board/colour). Sparse: White and Double Wall
 *    exist only for some sizes — the storefront disables unavailable combos.
 *  - The 800ml Food Box has NO window (user-confirmed 2026-07-22; the
 *    universal list's "Yes" cell is a client error). Food Box is ONE product:
 *    Size × Window. No size exists in both window states (also sparse).
 *  - Second-axis options reuse the Medusa option title "Material" (the
 *    storefront customizer's combo lookup understands Size/Material/Printing);
 *    `metadata.option_labels` carries the human label ("Colour", "Window", …).
 *  - SKUs extend the client's own scheme from the MOQ Pricing Summary tab
 *    (PG-RSC-001-BR = 600³ single wall brown, PG-RSC-002-BR/WH = 400³,
 *    PG-RSC-003-BR = 600³ double wall).
 *  - MOQs follow the client's 25 / 50 / 100-unit scheme per product.
 *
 * Bump CATALOG_VERSION when editing product/variant shapes — import-catalog
 * deletes + recreates products whose metadata.catalog_version is lower.
 * v2 (2026-07-23): family consolidation — merged RSC (3→1), Food Box (2→1),
 * Tape (4→1 incl. the old seed cross-sell tapes); bubble-wrap recreated here.
 * v3 (2026-07-24): manager's Sheet2 flow — merged stretch-wrap + bubble-wrap
 * into ONE `wrap` product with a Type choice (option title Material).
 * v4 (2026-07-24): material FACETS — the Medusa Material option still holds
 * the real manufactured spec ("Single Wall — Brown"), but metadata
 * `material_facets` + per-material `facets` let the storefront render it as
 * SEPARATE sections (Board Grade / Colour / Flute Type) per the manager's
 * flow, without ever offering a combination that doesn't exist.
 * v5 (2026-07-24): removed bulk-discount tiers (never client-approved) —
 * single flat price per variant. If tiers return, thresholds/discounts must
 * be client-provided and seeded here (backend-driven), not invented.
 */

export const CATALOG_VERSION = 7

export const BOX_MOQ = 25

export interface CatalogVariant {
  title: string
  sku: string
  /** Option values keyed by option title (Size / Material). */
  options: Record<string, string>
  /** Placeholder GHS unit price (flat — no quantity tiers). */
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
  /** Human labels for option sections, e.g. { Size: "Width", Material:
   *  "Colour" }. Mirrored to metadata.option_labels for the customizer. */
  optionLabels?: Record<string, string>
  /** Mirrored into metadata.materials — descriptions for the second axis.
   *  `facets` decomposes a composite Material value into per-facet values
   *  (keys match materialFacets[].key). */
  materialsMeta?: {
    value: string
    description: string
    facets?: Record<string, string>
  }[]
  /** Mirrored into metadata.material_facets — when present, the storefront
   *  renders one customizer section PER FACET (e.g. Board Grade / Colour /
   *  Flute Type) instead of a single combined Material section. Only facet
   *  combinations that map to a real material value are selectable. */
  materialFacets?: {
    key: string
    label: string
    values: { value: string; description: string }[]
  }[]
  /** Extra metadata merged in (e.g. cross_sell, unit_label). */
  extraMetadata?: Record<string, unknown>
  options: { title: string; values: string[] }[]
  variants: CatalogVariant[]
}

export const CATEGORIES = [
  "RSC Cartons",
  "Die Cut Boxes",
  "Food Packaging",
  "Packaging Accessories",
]

/** Handles that must NOT exist after import — old sample products, the v1
 *  split-by-variant products, and the seed-era accessory singles that are now
 *  variants of merged families. Deleted if present (order lines snapshot their
 *  data, so history is safe; open TEST carts referencing them go stale). */
export const OBSOLETE_PRODUCT_HANDLES = [
  // Figma-era samples (seed-ghana ≤ model_version 2)
  "shipping-carton",
  "mailer-box",
  "folding-carton",
  "export-agro-box",
  // catalog v1 split products
  "rsc-carton-brown",
  "rsc-carton-white",
  "rsc-carton-heavy-duty",
  "food-box-window",
  "packaging-tape-brown-24mm",
  "packaging-tape-clear-24mm",
  // seed-era cross-sell singles → now variants of packaging-tape
  "packaging-tape-brown",
  "packaging-tape-clear",
  // catalog v2 singles → now variants of the merged wrap product (v3)
  "stretch-wrap",
  "bubble-wrap",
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

/** RSC variant: dims + spec + SKU + placeholder price. */
const rsc = (
  l: number,
  w: number,
  h: number,
  spec: string,
  sku: string,
  basePrice: number
): CatalogVariant => ({
  title: `${sizeLabel(l, w, h)} / ${spec}`,
  sku,
  options: { Size: sizeLabel(l, w, h), Material: spec },
  basePrice,
  ...mm(l, w, h),
})

const RSC_SPECS = {
  swBrown: "Single Wall — Brown",
  swWhite: "Single Wall — White",
  dwBrown: "Double Wall — Brown",
}

export const CATALOG_PRODUCTS: CatalogProduct[] = [
  // ── RSC Cartons — ONE family, Size × Spec ────────────────────────────────
  {
    title: "RSC Cartons",
    handle: "rsc-carton",
    category: "RSC Cartons",
    description:
      "Regular Slotted Container — the workhorse shipping carton for storage, " +
      "e-commerce and general dispatch. 8 stock sizes in kraft brown single " +
      "wall C-flute; selected sizes in white or heavy-duty double wall BC-flute.",
    moq: BOX_MOQ,
    weight: 400,
    features: ["8 stock sizes", "Single or double wall", "Brown or white"],
    optionLabels: { Size: "Dimensions", Material: "Board & Colour" },
    materialsMeta: [
      {
        value: RSC_SPECS.swBrown,
        description: "Kraft brown, single wall C-flute",
        facets: { board: "Single Wall", colour: "Brown", flute: "C-Flute" },
      },
      {
        value: RSC_SPECS.swWhite,
        description: "White finish, single wall C-flute",
        facets: { board: "Single Wall", colour: "White", flute: "C-Flute" },
      },
      {
        value: RSC_SPECS.dwBrown,
        description: "Kraft brown, double wall BC-flute — extra strength",
        facets: { board: "Double Wall", colour: "Brown", flute: "BC-Flute" },
      },
    ],
    materialFacets: [
      {
        key: "board",
        label: "Board Grade",
        values: [
          { value: "Single Wall", description: "Standard strength — most sizes" },
          { value: "Double Wall", description: "Heavy duty — extra strength" },
        ],
      },
      {
        key: "colour",
        label: "Colour",
        values: [
          { value: "Brown", description: "Kraft brown finish" },
          { value: "White", description: "White outer finish" },
        ],
      },
      {
        key: "flute",
        label: "Flute Type",
        values: [
          { value: "C-Flute", description: "Standard flute — single wall boards" },
          { value: "BC-Flute", description: "Double flute — double wall boards" },
        ],
      },
    ],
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
      {
        title: "Material",
        values: [RSC_SPECS.swBrown, RSC_SPECS.swWhite, RSC_SPECS.dwBrown],
      },
    ],
    variants: [
      rsc(360, 240, 230, RSC_SPECS.swBrown, "PG-RSC-008-BR", 9.5),
      rsc(378, 287, 272, RSC_SPECS.swBrown, "PG-RSC-005-BR", 11),
      rsc(410, 300, 250, RSC_SPECS.swBrown, "PG-RSC-006-BR", 11.5),
      rsc(370, 280, 310, RSC_SPECS.swBrown, "PG-RSC-009-BR", 12),
      rsc(400, 400, 400, RSC_SPECS.swBrown, "PG-RSC-002-BR", 15),
      rsc(445, 425, 520, RSC_SPECS.swBrown, "PG-RSC-007-BR", 20),
      rsc(540, 460, 460, RSC_SPECS.swBrown, "PG-RSC-010-BR", 22),
      rsc(600, 600, 600, RSC_SPECS.swBrown, "PG-RSC-001-BR", 30),
      rsc(400, 400, 400, RSC_SPECS.swWhite, "PG-RSC-002-WH", 16.5),
      rsc(400, 400, 400, RSC_SPECS.dwBrown, "PG-RSC-004-BR", 19),
      rsc(600, 600, 600, RSC_SPECS.dwBrown, "PG-RSC-003-BR", 38),
    ],
  },

  // ── Die Cut Boxes (distinct families; client gave names only — no dims) ──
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
    optionLabels: { Size: "Capacity" },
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
    optionLabels: { Size: "Size", Material: "Colour" },
    materialsMeta: [
      { value: "Brown Kraft", description: "Kraft brown corrugated finish" },
      { value: "White", description: "White coated corrugated finish" },
    ],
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
    title: "Food Box",
    handle: "food-box",
    category: "Food Packaging",
    description:
      "Kraft brown takeaway food box for rice dishes, meals and hot food " +
      "service — 800ml to 2000ml plain, or 900ml to 1600ml with a clear " +
      "display window.",
    moq: BOX_MOQ,
    weight: 100,
    features: ["800ml to 2000ml", "With or without window", "Grease-resistant food board"],
    optionLabels: { Size: "Volume", Material: "Window" },
    materialsMeta: [
      { value: "No Window", description: "Solid kraft lid" },
      { value: "Window", description: "Clear display window in the lid" },
    ],
    options: [
      {
        title: "Size",
        values: ["800ml", "900ml", "1000ml", "1200ml", "1400ml", "1600ml", "2000ml"],
      },
      { title: "Material", values: ["No Window", "Window"] },
    ],
    variants: [
      { title: "800ml / No Window", sku: "PG-FPK-005", options: { Size: "800ml", Material: "No Window" }, basePrice: 4 },
      { title: "1000ml / No Window", sku: "PG-FPK-006", options: { Size: "1000ml", Material: "No Window" }, basePrice: 4.5 },
      { title: "1400ml / No Window", sku: "PG-FPK-007", options: { Size: "1400ml", Material: "No Window" }, basePrice: 5 },
      { title: "2000ml / No Window", sku: "PG-FPK-008", options: { Size: "2000ml", Material: "No Window" }, basePrice: 6 },
      { title: "900ml / Window", sku: "PG-FPK-009", options: { Size: "900ml", Material: "Window" }, basePrice: 5 },
      { title: "1200ml / Window", sku: "PG-FPK-010", options: { Size: "1200ml", Material: "Window" }, basePrice: 5.5 },
      { title: "1600ml / Window", sku: "PG-FPK-011", options: { Size: "1600ml", Material: "Window" }, basePrice: 6.5 },
    ],
  },

  // ── Packaging Accessories ────────────────────────────────────────────────
  {
    title: "Packaging Tape",
    handle: "packaging-tape",
    category: "Packaging Accessories",
    description:
      "BOPP packaging tape for carton sealing — 48mm heavy-duty or 24mm " +
      "standard width, in brown or clear.",
    moq: 1,
    weight: 100,
    features: ["48mm or 24mm width", "Brown or clear", "Sold per roll"],
    optionLabels: { Size: "Width", Material: "Colour" },
    materialsMeta: [
      { value: "Brown", description: "Kraft brown finish" },
      { value: "Clear", description: "Transparent finish" },
    ],
    extraMetadata: { cross_sell: true, unit_label: "per roll" },
    options: [
      { title: "Size", values: ["48mm", "24mm"] },
      { title: "Material", values: ["Brown", "Clear"] },
    ],
    variants: [
      { title: "48mm / Brown", sku: "PG-ACC-001", options: { Size: "48mm", Material: "Brown" }, basePrice: 12.5 },
      { title: "48mm / Clear", sku: "PG-ACC-002", options: { Size: "48mm", Material: "Clear" }, basePrice: 15 },
      { title: "24mm / Brown", sku: "PG-ACC-003", options: { Size: "24mm", Material: "Brown" }, basePrice: 8 },
      { title: "24mm / Clear", sku: "PG-ACC-004", options: { Size: "24mm", Material: "Clear" }, basePrice: 9 },
    ],
  },
  {
    title: "Wrap",
    handle: "wrap",
    category: "Packaging Accessories",
    description:
      "Protective wrap sold per roll — stretch/shrink film for pallet " +
      "wrapping and load securing, or bubble wrap for fragile goods and " +
      "void fill.",
    moq: 1,
    weight: 900,
    features: ["Stretch/shrink film or bubble wrap", "Sold per roll"],
    optionLabels: { Material: "Type" },
    materialsMeta: [
      {
        value: "Stretch Wrap / Shrink Film",
        description: "Pallet wrapping and load securing",
      },
      {
        value: "Bubble Wrap",
        description: "Protective cushioning and void fill",
      },
    ],
    extraMetadata: { cross_sell: true, unit_label: "per roll" },
    options: [
      {
        title: "Material",
        values: ["Stretch Wrap / Shrink Film", "Bubble Wrap"],
      },
    ],
    variants: [
      {
        title: "Stretch Wrap / Shrink Film",
        sku: "PG-ACC-005",
        options: { Material: "Stretch Wrap / Shrink Film" },
        basePrice: 45,
      },
      {
        title: "Bubble Wrap",
        sku: "PG-ACC-006",
        options: { Material: "Bubble Wrap" },
        basePrice: 22,
      },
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
    options: [{ title: "Unit", values: ["Pack"] }],
    variants: [
      { title: "Pack", sku: "PG-ACC-007", options: { Unit: "Pack" }, basePrice: 30 },
    ],
  },
]
