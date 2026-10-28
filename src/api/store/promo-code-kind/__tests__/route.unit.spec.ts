import { GET } from "../route"

const graph = jest.fn()

function makeReq(code: unknown) {
  return {
    query: { code },
    scope: { resolve: () => ({ graph }) },
  } as never
}

function makeRes() {
  return { json: jest.fn() }
}

beforeEach(() => graph.mockReset())

describe("GET /store/promo-code-kind", () => {
  it("answers free_delivery for an active free-shipping code", async () => {
    graph.mockResolvedValue({
      data: [{ code: "TEST10", status: "active", is_automatic: false, application_method: { target_type: "shipping_methods" } }],
    })
    const res = makeRes()

    await GET(makeReq(" TEST10 "), res as never)

    expect(graph).toHaveBeenCalledWith(expect.objectContaining({ entity: "promotion", filters: { code: "TEST10" } }))
    expect(res.json).toHaveBeenCalledWith({ kind: "free_delivery" })
  })

  it("answers null for an unknown code", async () => {
    graph.mockResolvedValue({ data: [] })
    const res = makeRes()

    await GET(makeReq("NOPE"), res as never)

    expect(res.json).toHaveBeenCalledWith({ kind: null })
  })

  it("answers null without a query for a missing, non-string or oversized code", async () => {
    for (const code of [undefined, "", ["A", "B"], "X".repeat(65)]) {
      const res = makeRes()
      await GET(makeReq(code), res as never)
      expect(res.json).toHaveBeenCalledWith({ kind: null })
    }
    expect(graph).not.toHaveBeenCalled()
  })
})
