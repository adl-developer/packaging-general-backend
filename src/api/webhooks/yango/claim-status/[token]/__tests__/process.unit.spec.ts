import { processYangoCallback } from "../process"

function setup(rows: Record<string, unknown>[], freshOverride?: Record<string, unknown>) {
  const orderOps = {
    listOrderAssignments: jest.fn(async (filter: Record<string, unknown>) => {
      if ("yango_claim_id" in filter) return rows.filter((r) => r.yango_claim_id === filter.yango_claim_id)
      const r = rows.find((x) => x.id === filter.id)
      return r ? [{ ...r, ...(freshOverride ?? {}) }] : []
    }),
  }
  const container = { resolve: jest.fn(() => orderOps) } as never
  const client = { getClaim: jest.fn().mockResolvedValue({ id: "claim_1", status: "pickuped" }) }
  const deps = {
    resolveClient: jest.fn(() => client),
    apply: jest.fn().mockResolvedValue({ statusChanged: true, status: "pickuped", stageAdvancedTo: "in_transit" }),
    lock: jest.fn(async (_c: unknown, _orderId: string, job: () => Promise<unknown>) => job()),
  }
  return { container, orderOps, client, deps }
}

const ROW = { id: "asg_1", order_id: "order_1", stage: "scheduled", yango_claim_id: "claim_1", yango_status: "performer_found" }

describe("processYangoCallback (2026-09-25)", () => {
  it("re-reads the claim and applies it under the order's booking lock", async () => {
    const s = setup([ROW])
    await expect(processYangoCallback(s.container, "claim_1", s.deps as never)).resolves.toBe("updated")
    expect(s.deps.lock).toHaveBeenCalledWith(s.container, "order_1", expect.any(Function))
    expect(s.client.getClaim).toHaveBeenCalledWith("claim_1")
    expect(s.deps.apply).toHaveBeenCalledWith(
      expect.objectContaining({ assignment: expect.objectContaining({ id: "asg_1" }) })
    )
  })

  it("ignores claims we never booked (made in Yango's dashboard)", async () => {
    const s = setup([ROW])
    await expect(processYangoCallback(s.container, "claim_other", s.deps as never)).resolves.toBe("unknown_claim")
    expect(s.client.getClaim).not.toHaveBeenCalled()
  })

  it("ignores a ping for an old claim when the order was re-booked meanwhile", async () => {
    const s = setup([ROW], { yango_claim_id: "claim_2" })
    await expect(processYangoCallback(s.container, "claim_1", s.deps as never)).resolves.toBe("unknown_claim")
    expect(s.deps.apply).not.toHaveBeenCalled()
  })

  it("does nothing without a Yango client", async () => {
    const s = setup([ROW])
    s.deps.resolveClient.mockReturnValue(null as never)
    await expect(processYangoCallback(s.container, "claim_1", s.deps as never)).resolves.toBe("no_client")
  })

  it("reports an unchanged status", async () => {
    const s = setup([ROW])
    s.deps.apply.mockResolvedValue({ statusChanged: false, status: "performer_found", stageAdvancedTo: null })
    await expect(processYangoCallback(s.container, "claim_1", s.deps as never)).resolves.toBe("unchanged")
  })
})
