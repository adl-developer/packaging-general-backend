import {
  attributeValueLabel,
  normalizeVariant,
  variantComboKeyV2,
  type AttributeDef,
} from "../attributes";

describe("attributeValueLabel", () => {
  it("number → value + metric", () => {
    expect(
      attributeValueLabel(
        { section: "size", name: "Weight", kind: "number", metrics: ["kg"] },
        { value: "", number: 250 },
      ),
    ).toBe("250 kg");
  });
  it("dimensions → joined with × and metric", () => {
    expect(
      attributeValueLabel(
        { section: "size", name: "Dimensions", kind: "dimensions", metrics: ["mm", "cm"] },
        { value: "", length: 48, width: 30, height: 30, metric: "mm" },
      ),
    ).toBe("48 × 30 × 30 mm");
  });
  it("boolean → matching label", () => {
    const def: AttributeDef = { section: "type", name: "Window", kind: "boolean", booleanLabels: ["Window", "No window"] };
    expect(attributeValueLabel(def, { value: "", bool: true })).toBe("Window");
    expect(attributeValueLabel(def, { value: "", bool: false })).toBe("No window");
  });
  it("composite → non-empty fields joined with /", () => {
    expect(
      attributeValueLabel(
        {
          section: "custom", name: "Texture", kind: "composite",
          fields: [{ name: "paper type", type: "text" }, { name: "density", type: "number" }, { name: "feel", type: "text" }],
        },
        { value: "", fields: { "paper type": "Kraft", density: 120, feel: "" } },
      ),
    ).toBe("Kraft / 120");
  });
  it("text kinds → the authored value, trimmed", () => {
    expect(
      attributeValueLabel({ section: "material", name: "Board grade", kind: "text_options" }, { value: " Single wall " }),
    ).toBe("Single wall");
  });
  it("incomplete typed values → empty string (caller drops them)", () => {
    expect(attributeValueLabel({ section: "size", name: "Weight", kind: "number", metrics: ["kg"] }, { value: "", number: null })).toBe("");
    expect(attributeValueLabel({ section: "size", name: "Dimensions", kind: "dimensions" }, { value: "", length: 48, width: null, height: null })).toBe("");
  });
});

describe("variantComboKeyV2", () => {
  it("is order-insensitive and trim-normalized", () => {
    expect(variantComboKeyV2({ Material: " Clear ", Size: "24mm" })).toBe(
      variantComboKeyV2({ Size: "24mm", Material: "Clear" }),
    );
  });
  it("drops empty axes so sparse variants key stably", () => {
    expect(variantComboKeyV2({ Size: "24mm", Printing: "" })).toBe(variantComboKeyV2({ Size: "24mm" }));
  });
  it("matches the legacy 3-tuple identity through normalizeVariant", () => {
    const legacy = normalizeVariant({ size: "24mm", material: "Clear", printing: null, sku: "S1", price: 5 });
    expect(legacy.options).toEqual({ Size: "24mm", Material: "Clear" });
    expect(variantComboKeyV2(legacy.options)).toBe(variantComboKeyV2({ Size: "24mm", Material: "Clear" }));
  });
});
