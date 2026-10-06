import { createClashMessage } from "../create-clash"

describe("createClashMessage", () => {
  it("is null when nothing clashes", () => {
    expect(createClashMessage({ handleOwnerTitle: null, takenSkus: [] })).toBeNull()
  })

  it("names the product holding the name", () => {
    expect(
      createClashMessage({ handleOwnerTitle: "RSC Cartons (Copy)", takenSkus: [] })
    ).toBe('A product named "RSC Cartons (Copy)" already exists. Change the name.')
  })

  it("names one SKU", () => {
    expect(createClashMessage({ handleOwnerTitle: null, takenSkus: ["A"] })).toBe(
      "SKU A is already in use. Change it."
    )
  })

  // The portal falls back to a generic message above 200 characters.
  it("stays under 200 characters with a long name and many SKUs", () => {
    const message = createClashMessage({
      handleOwnerTitle: "X".repeat(150),
      takenSkus: Array.from({ length: 11 }, (_, i) => `PG-RSC-${i}-BR-COPY`),
    })!
    expect(message).toMatch(/SKUs PG-RSC-0-BR-COPY, PG-RSC-1-BR-COPY and 9 more are already in use\. Change them\.$/)
    expect(message.length).toBeLessThanOrEqual(200)
  })
})
