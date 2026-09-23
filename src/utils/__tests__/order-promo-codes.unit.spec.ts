import { loadOrderPromoCodes, promoCodesOf } from "../order-promo-codes"

describe("promoCodesOf", () => {
  it("returns distinct codes in first-seen order", () => {
    expect(
      promoCodesOf([
        { adjustments: [{ code: "LAUNCH10" }] },
        { adjustments: [{ code: "LAUNCH10" }, { code: "VIP5" }] },
      ])
    ).toBe("LAUNCH10, VIP5")
  })

  it("is null with no codes", () => {
    expect(promoCodesOf([{ adjustments: [] }, { adjustments: null }])).toBeNull()
    expect(promoCodesOf(null)).toBeNull()
  })
})

describe("loadOrderPromoCodes", () => {
  it("never throws — a missing label must not break a document", async () => {
    const query = { graph: async () => { throw new Error("db down") } }
    await expect(loadOrderPromoCodes(query as any, "order_1")).resolves.toBeNull()
  })
})
