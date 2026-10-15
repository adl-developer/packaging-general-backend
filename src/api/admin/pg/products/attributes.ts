import type { VariantInput } from "./product-form"

/** Represents a storefront customizer section (e.g. size, material, type) */
export type StorefrontSection = "size" | "material" | "printing_colour" | "type" | "custom"

/** Kind of attribute (how the value is stored and rendered) */
export type AttributeKind = "text" | "text_options" | "number" | "dimensions" | "boolean" | "composite"

/** A field within a composite attribute */
export type CompositeField = {
  name: string
  type: "text" | "number" | "boolean"
}

/** Definition of an attribute (storefront-facing specs) */
export type AttributeDef = {
  section: StorefrontSection
  name: string
  kind: AttributeKind
  metrics?: string[]
  booleanLabels?: [string, string]
  fields?: CompositeField[]
  /** Display heading; name stays the Medusa option title / combo identity. */
  label?: string
}

/**
 * The stored value of an attribute (variant-specific).
 *
 * `description`/`setupFee`/`perUnit` exist so a "Printing" attribute value
 * can carry what the ALREADY-SHIPPED storefront parser reads off
 * `pg_attributes` values — dropping them silently breaks fee/description
 * display downstream. Every other kind simply leaves them undefined.
 */
export type AttributeValue = {
  value: string
  number?: number | null
  metric?: string
  length?: number | null
  width?: number | null
  height?: number | null
  bool?: boolean
  fields?: Record<string, string | number | boolean>
  description?: string
  setupFee?: number
  perUnit?: number
}

/** An attribute as the form submits it: the definition plus its set of
 *  values. `values[].value` is ADVISORY — consumers recompute the label via
 *  `attributeValueLabel` rather than trusting what the client sent. */
export type AttributeInput = AttributeDef & { values: AttributeValue[] }

/** Conversion factors from length units to mm */
export const TO_MM = { mm: 1, cm: 10, m: 1000, inches: 25.4, feet: 304.8 } as const

/**
 * Renders an attribute value as a human-readable string based on its definition.
 * Returns empty string for incomplete typed values so the caller can drop them.
 */
export function attributeValueLabel(def: AttributeDef, v: AttributeValue): string {
  switch (def.kind) {
    case "number": {
      if (v.number === null || v.number === undefined) return "";
      const metric = v.metric ?? def.metrics?.[0] ?? "";
      return `${v.number}${metric ? ` ${metric}` : ""}`;
    }
    case "dimensions": {
      const dims = [v.length, v.width, v.height];
      if (dims.some((d) => typeof d !== "number" || d <= 0)) return "";
      return `${dims.join(" × ")} ${v.metric ?? def.metrics?.[0] ?? "mm"}`;
    }
    case "boolean":
      return v.bool === undefined ? "" : (v.bool ? def.booleanLabels?.[0] ?? "Yes" : def.booleanLabels?.[1] ?? "No");
    case "composite": {
      const parts = (def.fields ?? [])
        .map((f) => v.fields?.[f.name])
        .filter((x) => x !== undefined && x !== null && `${x}`.trim() !== "");
      return parts.join(" / ");
    }
    default:
      return (v.value ?? "").trim();
  }
}

export type VariantOptions = Record<string, string>;

/**
 * Generates a stable, order-insensitive key for a variant's option combination.
 * Trims keys and values, drops empty axes, and sorts to ensure consistent identity.
 */
export function variantComboKeyV2(options: VariantOptions): string {
  return JSON.stringify(
    Object.entries(options)
      .map(([k, val]) => [k.trim(), (val ?? "").trim()] as const)
      .filter(([, val]) => val !== "")
      .sort((a, b) => a[0].localeCompare(b[0])),
  );
}

export type VariantInputV2 = {
  options: VariantOptions;
  sku: string;
  price: number;
  /** Unit weight in GRAMS (Medusa's unit; what `import-catalog` wrote).
   *  Required to save — order weight at checkout is the sum of
   *  `weight × quantity`, and from it the Yango vehicle class. */
  weight?: number;
  /** OPENING stock, whole units ≥ 0, for a variant being CREATED (0 when
   *  omitted). On an existing variant it is never written (2026-10-15): typing
   *  a total there replaced stock that sales had already reduced. */
  stock?: number;
  /** Existing variants only: signed whole-unit change to apply (+ add,
   *  − remove). Recorded in the stock history. */
  stock_adjustment?: number;
  /** Existing variants only: the stock figure the page SHOWED. The save is
   *  refused if the level has moved since (a sale was dispatched meanwhile). */
  stock_seen?: number;
};

/**
 * Converts legacy VariantInput format (size/material/printing) to the new V2 format (options map).
 * Capitalizes legacy keys and trims values, dropping empty ones.
 */
export function normalizeVariant(v: VariantInput | VariantInputV2): VariantInputV2 {
  if ("options" in v) return { ...v, options: { ...v.options } };
  const options: VariantOptions = {};
  if (v.size?.trim()) options.Size = v.size.trim();
  if (v.material?.trim()) options.Material = v.material.trim();
  if (v.printing?.trim()) options.Printing = v.printing.trim();
  return {
    options,
    sku: v.sku,
    price: v.price,
    ...(v.weight !== undefined ? { weight: v.weight } : {}),
    ...(v.stock !== undefined ? { stock: v.stock } : {}),
    ...(v.stock_adjustment !== undefined ? { stock_adjustment: v.stock_adjustment } : {}),
    ...(v.stock_seen !== undefined ? { stock_seen: v.stock_seen } : {}),
  };
}
