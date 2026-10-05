import { variantIdsIn } from "../archived-variant-guard"

describe("variantIdsIn", () => {
  it("reads the add-line-item body", () => {
    expect(variantIdsIn({ variant_id: "variant_1", quantity: 2 })).toEqual(["variant_1"])
  })

  it("reads every item of a create-cart body, de-duplicated", () => {
    expect(
      variantIdsIn({
        region_id: "reg_1",
        items: [
          { variant_id: "v1", quantity: 1 },
          { variant_id: "v2", quantity: 1 },
          { variant_id: "v1", quantity: 3 },
        ],
      })
    ).toEqual(["v1", "v2"])
  })

  it("ignores bodies with no variants and malformed values", () => {
    for (const body of [undefined, null, {}, { region_id: "r" }, { variant_id: 7 }, { items: "x" }, { items: [null, {}] }]) {
      expect(variantIdsIn(body)).toEqual([])
    }
  })
})
