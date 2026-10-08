import { countOrdersByPromotion } from "../count"

describe("countOrdersByPromotion", () => {
  it("counts each order once per promotion, skipping cancelled orders", () => {
    expect(
      countOrdersByPromotion([
        { id: "o1", status: "pending", promotions: [{ id: "p1" }] },
        { id: "o2", status: "completed", promotions: [{ id: "p1" }, { id: "p2" }] },
        { id: "o3", status: "canceled", promotions: [{ id: "p1" }] },
        { id: "o4", status: "pending", promotions: [{ id: "p1" }, { id: "p1" }] },
        { id: "o5", status: "pending", promotions: null },
        { id: "o6", status: "pending", promotions: [null, { id: null }] },
      ])
    ).toEqual({ p1: 3, p2: 1 })
  })
})
