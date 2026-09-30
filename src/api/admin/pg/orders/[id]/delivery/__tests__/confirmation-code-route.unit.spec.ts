/**
 * The `confirmation_code` action of POST /admin/pg/orders/:id/delivery:
 * the courier's handover code for the claim's current stop (2026-09-29).
 * Yango is mocked; the rest of the route's collaborators are stubbed just
 * far enough to reach the branch.
 */
import { YangoApiError } from "../../../../../../../modules/yango-delivery/client"

const getClaim = jest.fn()
const getConfirmationCode = jest.fn()

jest.mock("../yango-booking", () => ({
  ...jest.requireActual("../yango-booking"),
  resolveYangoClient: jest.fn(() => ({ getClaim, getConfirmationCode })),
}))
jest.mock("../../../../../../../utils/pickup-options", () => ({
  loadOrderFulfillmentMethod: jest.fn(async () => "delivery"),
}))
jest.mock("../../../../helpers", () => ({
  resolveActor: jest.fn(async () => ({ id: "user_1", name: "Ops" })),
}))

import { POST } from "../route"

function call(assignment: Record<string, unknown>) {
  const logger = { error: jest.fn(), warn: jest.fn(), info: jest.fn() }
  const orderOps = {
    ensureAssignment: jest.fn(async () => ({ id: "asg_1", stage: "scheduled", ...assignment })),
  }
  const req = {
    body: { action: "confirmation_code" },
    params: { id: "order_1" },
    scope: {
      resolve: (key: string) =>
        key === "logger" ? logger : key === "query" ? { graph: jest.fn() } : orderOps,
    },
  }
  const res = {
    statusCode: 200,
    body: undefined as unknown,
    headers: {} as Record<string, string>,
    status(code: number) {
      this.statusCode = code
      return this
    },
    json(body: unknown) {
      this.body = body
      return this
    },
    setHeader(k: string, v: string) {
      this.headers[k] = v
    },
  }
  return { req, res, logger }
}

beforeEach(() => {
  getClaim.mockReset()
  getConfirmationCode.mockReset()
})

it("returns the pickup code once a courier is assigned, uncached", async () => {
  getClaim.mockResolvedValue({ id: "c1", status: "performer_found" })
  getConfirmationCode.mockResolvedValue({ code: "482913", attempts: 3 })
  const { req, res, logger } = call({ yango_claim_id: "c1", yango_status: "performer_found", confirmation_codes: true })
  await POST(req as never, res as never)
  expect(res.statusCode).toBe(200)
  expect(res.body).toEqual({ stop: "pickup", code: "482913", attempts: 3, status: "performer_found" })
  expect(res.headers["Cache-Control"]).toBe("no-store")
  expect(getConfirmationCode).toHaveBeenCalledWith("c1")
  // A proof-of-handover secret: never written to the logs.
  expect(JSON.stringify(logger.error.mock.calls)).not.toContain("482913")
})

it("uses the LIVE status to pick the stop, not the stored one", async () => {
  getClaim.mockResolvedValue({ id: "c1", status: "pickuped" })
  getConfirmationCode.mockResolvedValue({ code: "1234" })
  const { req, res } = call({ yango_claim_id: "c1", yango_status: "performer_found", confirmation_codes: true })
  await POST(req as never, res as never)
  expect(res.body).toMatchObject({ stop: "delivery", code: "1234" })
})

it("answers code:null when Yango has no code for the stop (404)", async () => {
  getClaim.mockResolvedValue({ id: "c1", status: "pickup_arrived" })
  getConfirmationCode.mockRejectedValue(new YangoApiError("u", 404, { code: "not_found" }))
  const { req, res } = call({ yango_claim_id: "c1", confirmation_codes: true })
  await POST(req as never, res as never)
  expect(res.statusCode).toBe(200)
  expect(res.body).toEqual({ stop: "pickup", code: null, status: "pickup_arrived" })
})

it("does not ask for a code while Yango is still searching for a courier", async () => {
  getClaim.mockResolvedValue({ id: "c1", status: "performer_lookup" })
  const { req, res } = call({ yango_claim_id: "c1", confirmation_codes: true })
  await POST(req as never, res as never)
  expect(res.body).toEqual({ stop: null, code: null, status: "performer_lookup" })
  expect(getConfirmationCode).not.toHaveBeenCalled()
})

it("answers codes_off without asking Yango when the order was booked without codes (the default)", async () => {
  const { req, res } = call({ yango_claim_id: "c1" })
  await POST(req as never, res as never)
  expect(res.statusCode).toBe(200)
  expect(res.body).toEqual({ stop: null, code: null, codes_off: true })
  expect(getClaim).not.toHaveBeenCalled()
  expect(getConfirmationCode).not.toHaveBeenCalled()
})

it("refuses when the order has no booking", async () => {
  const { req, res } = call({ yango_claim_id: null })
  await POST(req as never, res as never)
  expect(res.statusCode).toBe(400)
  expect(getClaim).not.toHaveBeenCalled()
})

it("turns other Yango failures into a 409 with an operator sentence", async () => {
  getClaim.mockRejectedValue(new YangoApiError("u", 500, { code: "boom" }))
  const { req, res } = call({ yango_claim_id: "c1", confirmation_codes: true })
  await POST(req as never, res as never)
  expect(res.statusCode).toBe(409)
  expect((res.body as { message: string }).message).toMatch(/Yango refused the request \(500/)
})
