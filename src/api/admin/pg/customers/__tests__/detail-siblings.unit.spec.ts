/**
 * The customer detail reads orders across EVERY customer record sharing the
 * opened record's email — Medusa's guest placeholder for the same person is a
 * separate record that collects signed-out orders (see `../fold.ts`).
 */
import { GET } from "../[id]/route"

function makeReqRes(graph: jest.Mock) {
  const orderOps = {
    listOrderAssignments: jest.fn().mockResolvedValue([]),
    customerCodesByEmail: jest.fn().mockResolvedValue(new Map()),
    ensureCustomerCode: jest.fn().mockResolvedValue("C-INXX-0000"),
  }
  const req = {
    params: { id: "cus_reg" },
    scope: {
      resolve: (key: string) => {
        if (key === "query") return { graph }
        if (key === "orderOps" || key === "order_ops" || key === "orderOpsModuleService")
          return orderOps
        return orderOps
      },
    },
  } as never
  const res: { status: jest.Mock; json: jest.Mock } = { status: jest.fn(), json: jest.fn() }
  res.status.mockReturnValue(res)
  return { req, res }
}

describe("GET /admin/pg/customers/:id — same-email siblings", () => {
  it("filters orders by the opened id AND its same-email guest record", async () => {
    const graph = jest.fn(async (cfg: { entity: string; filters?: Record<string, unknown> }) => {
      if (cfg.entity === "customer" && (cfg.filters as { id?: string })?.id === "cus_reg") {
        return {
          data: [
            {
              id: "cus_reg",
              email: "Rachtm+septee@gmail.com",
              first_name: "Rachael",
              last_name: "Tee",
              has_account: true,
              addresses: [],
            },
          ],
        }
      }
      if (cfg.entity === "customer") {
        // The sibling lookup — returns both spellings' matches, including a
        // stray record whose email differs only after trimming and case.
        return {
          data: [
            { id: "cus_reg", email: "Rachtm+septee@gmail.com" },
            { id: "cus_guest", email: "rachtm+septee@gmail.com" },
            { id: "cus_unrelated", email: "someone-else@gmail.com" },
          ],
        }
      }
      if (cfg.entity === "order") {
        return {
          data: [
            { id: "o1", display_id: 27, created_at: "2026-09-16T03:32:45.927Z", status: "pending", currency_code: "ghs", total: 837.36, items: [] },
            { id: "o2", display_id: 28, created_at: "2026-09-17T03:32:45.927Z", status: "pending", currency_code: "ghs", total: 100, items: [] },
          ],
          metadata: { count: 2 },
        }
      }
      // No phone on the record or orders → the cart fallback is read.
      if (cfg.entity === "cart") return { data: [] }
      throw new Error(`unexpected entity ${cfg.entity}`)
    })

    const { req, res } = makeReqRes(graph)
    await GET(req, res as never)

    const orderCall = graph.mock.calls.find((c) => c[0].entity === "order")![0]
    expect(orderCall.filters).toEqual({ customer_id: ["cus_reg", "cus_guest"] })

    const siblingCall = graph.mock.calls.find(
      (c) => c[0].entity === "customer" && Array.isArray((c[0].filters as { email?: unknown }).email)
    )![0]
    expect((siblingCall.filters as { email: string[] }).email).toEqual([
      "Rachtm+septee@gmail.com",
      "rachtm+septee@gmail.com",
    ])

    const payload = res.json.mock.calls[0][0]
    expect(payload.stats.orders).toBe(2)
    expect(payload.stats.lifetime_spend).toBeCloseTo(937.36, 2)
    expect(payload.customer.name).toBe("Rachael Tee")
  })

  it("does not look for siblings when the record has no email", async () => {
    const graph = jest.fn(async (cfg: { entity: string; filters?: Record<string, unknown> }) => {
      if (cfg.entity === "customer") {
        return { data: [{ id: "cus_reg", email: null, has_account: false, addresses: [] }] }
      }
      return { data: [], metadata: { count: 0 } }
    })
    const { req, res } = makeReqRes(graph)
    await GET(req, res as never)

    expect(graph.mock.calls.filter((c) => c[0].entity === "customer")).toHaveLength(1)
    const orderCall = graph.mock.calls.find((c) => c[0].entity === "order")![0]
    expect(orderCall.filters).toEqual({ customer_id: ["cus_reg"] })
  })
})
