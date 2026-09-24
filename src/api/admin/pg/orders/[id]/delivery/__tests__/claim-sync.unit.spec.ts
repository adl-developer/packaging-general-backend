const syncMedusaToStage = jest.fn()
jest.mock("../../stage/medusa-sync", () => ({
  syncMedusaToStage: (...args: unknown[]) => syncMedusaToStage(...args),
}))

import { applyClaimUpdate } from "../claim-sync"

const NOW = new Date("2026-09-24T10:00:00Z")

const claim = (status: string, name = "Kwame A.") =>
  ({
    id: "claim_1",
    version: 4,
    status,
    performer_info: { courier_name: name, car_model: "Toyota Corolla", car_number: "GR 1234-24" },
    route_points: [
      { id: 101, type: "source", visit_status: "visited" },
      { id: 102, type: "destination", visit_status: "pending" },
    ],
  }) as never

function setup(opts: { stage?: string; progress?: unknown; phone?: jest.Mock } = {}) {
  const calls: string[] = []
  const orderOps = {
    updateOrderAssignments: jest.fn(async () => {
      calls.push("update")
    }),
    listOrderAssignments: jest.fn(async () => [{ stage: opts.stage ?? "scheduled" }]),
    createOrderActivities: jest.fn(),
  }
  syncMedusaToStage.mockImplementation(async () => {
    calls.push("stage")
  })
  const client = {
    getTrackingLinks: jest.fn().mockResolvedValue({ sharing_url: "https://yango/t/1" }),
    getCourierPhone:
      opts.phone ?? jest.fn().mockResolvedValue({ phone: "+233302000000", ext: "0163", ttl_seconds: 3600 }),
  }
  const assignment = {
    id: "asg_1",
    order_id: "order_1",
    stage: opts.stage ?? "scheduled",
    yango_status: "performer_found",
    yango_tracking_url: null,
    yango_progress: opts.progress ?? null,
  }
  return { orderOps, client, assignment, calls }
}

function run(s: ReturnType<typeof setup>, c: unknown) {
  return applyClaimUpdate({
    container: {} as never,
    orderOps: s.orderOps as never,
    assignment: s.assignment,
    claim: c as never,
    client: s.client as never,
    now: NOW,
  })
}

const savedProgress = (s: ReturnType<typeof setup>) =>
  (s.orderOps.updateOrderAssignments.mock.calls[0] as unknown[])[0] as { yango_progress: Record<string, unknown> }

beforeEach(() => jest.clearAllMocks())

describe("applyClaimUpdate: courier phone", () => {
  it("fetches the customer's forwarded number at pickup and saves it BEFORE the stage moves", async () => {
    const s = setup()
    const result = await run(s, claim("pickuped"))
    expect(s.client.getCourierPhone).toHaveBeenCalledWith("claim_1", 102)
    expect(savedProgress(s).yango_progress).toMatchObject({
      courier_name: "Kwame A.",
      courier_phone: "+233302000000",
      courier_phone_ext: "0163",
      courier_phone_expires_at: "2026-09-24T11:00:00.000Z",
    })
    // The "on its way" SMS/email fire from the stage move — they must see the number.
    expect(s.calls.slice(0, 2)).toEqual(["update", "stage"])
    expect(result.stageAdvancedTo).toBe("in_transit")
  })

  it("never asks before pickup", async () => {
    const s = setup()
    await run(s, claim("performer_found"))
    expect(s.client.getCourierPhone).not.toHaveBeenCalled()
    expect(savedProgress(s).yango_progress.courier_phone).toBeUndefined()
  })

  it("a failed phone lookup never blocks the stage move", async () => {
    const s = setup({ phone: jest.fn().mockRejectedValue(new Error("404 not_found")) })
    const result = await run(s, claim("pickuped"))
    expect(savedProgress(s).yango_progress.courier_phone).toBeUndefined()
    expect(result.stageAdvancedTo).toBe("in_transit")
  })

  it("keeps a still-fresh number for the same courier without calling Yango", async () => {
    const s = setup({
      stage: "in_transit",
      progress: {
        courier_name: "Kwame A.",
        courier_phone: "+233302000000",
        courier_phone_ext: "0163",
        courier_phone_expires_at: "2026-09-24T10:45:00.000Z",
      },
    })
    await run(s, claim("pickuped"))
    expect(s.client.getCourierPhone).not.toHaveBeenCalled()
    expect(savedProgress(s).yango_progress).toMatchObject({
      courier_phone: "+233302000000",
      courier_phone_expires_at: "2026-09-24T10:45:00.000Z",
    })
  })

  it("renews a number that is about to expire", async () => {
    const s = setup({
      stage: "in_transit",
      progress: {
        courier_name: "Kwame A.",
        courier_phone: "+233300000001",
        courier_phone_ext: "1",
        courier_phone_expires_at: "2026-09-24T10:05:00.000Z",
      },
    })
    await run(s, claim("delivery_arrived"))
    expect(s.client.getCourierPhone).toHaveBeenCalledTimes(1)
    expect(savedProgress(s).yango_progress.courier_phone).toBe("+233302000000")
  })
})
