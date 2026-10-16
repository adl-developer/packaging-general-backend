/**
 * GET|POST /admin/pg/settings/order-acceptance — the master switch writes the
 * pickup/delivery switches and the closed page's text in ONE metadata update,
 * and drops the storefront's site-content cache.
 */
const runUpdate = jest.fn()
const notify = jest.fn()
const resolveActorRole = jest.fn()

jest.mock("@medusajs/medusa/core-flows", () => ({
  updateStoresWorkflow: () => ({ run: (...args: unknown[]) => runUpdate(...args) }),
}))
jest.mock("../../../../../utils/storefront-revalidate", () => ({
  STOREFRONT_CACHE_TAGS: { siteContent: "site-content" },
  notifyStorefrontRevalidate: (...args: unknown[]) => notify(...args),
}))
jest.mock("../../helpers", () => ({
  resolveActorRole: (...args: unknown[]) => resolveActorRole(...args),
}))

import { GET, POST } from "../order-acceptance/route"

function call(metadata: Record<string, unknown> | null, body?: unknown) {
  const graph = jest.fn(async () => ({ data: [{ id: "store_1", metadata }] }))
  const req = { body, scope: { resolve: () => ({ graph }) } }
  const res = {
    statusCode: 200,
    body: undefined as any,
    status(code: number) {
      this.statusCode = code
      return this
    },
    json(b: unknown) {
      this.body = b
      return this
    },
  }
  return { req: req as any, res: res as any }
}

function writtenMetadata() {
  return runUpdate.mock.calls[0][0].input.update.metadata
}

beforeEach(() => {
  runUpdate.mockReset().mockResolvedValue({})
  notify.mockReset().mockResolvedValue(undefined)
  resolveActorRole.mockReset().mockResolvedValue({ role: "admin" })
})

describe("GET", () => {
  it("returns the derived state with the methods", async () => {
    const { req, res } = call({
      fulfillment_methods: { pickup: false, delivery: false },
      order_acceptance: { message: "Restocking", reopen_date: "2026-10-19" },
    })
    await GET(req, res)
    expect(res.body).toEqual({
      open: false,
      message: "Restocking",
      reopen_date: "2026-10-19",
      fulfillment_methods: { pickup: false, delivery: false },
    })
  })
})

describe("POST", () => {
  it("pauses: both methods off + message, other metadata kept, cache dropped", async () => {
    const { req, res } = call(
      { platform_fee: { percent: 5, fixed: 0 } },
      { open: false, message: " Back soon ", reopen_date: "2099-01-01" }
    )
    await POST(req, res)
    expect(res.statusCode).toBe(200)
    expect(writtenMetadata()).toEqual({
      platform_fee: { percent: 5, fixed: 0 },
      fulfillment_methods: { pickup: false, delivery: false },
      order_acceptance: { message: "Back soon", reopen_date: "2099-01-01" },
    })
    expect(notify).toHaveBeenCalledWith(["site-content"])
    expect(res.body.open).toBe(false)
  })

  it("reopens a paused store with both methods on", async () => {
    const { req, res } = call(
      { fulfillment_methods: { pickup: false, delivery: false } },
      { open: true, message: "", reopen_date: "" }
    )
    await POST(req, res)
    expect(writtenMetadata().fulfillment_methods).toEqual({ pickup: true, delivery: true })
    expect(res.body.fulfillment_methods).toEqual({ pickup: true, delivery: true })
  })

  it("keep-open leaves a single switched-off method alone", async () => {
    const { req, res } = call(
      { fulfillment_methods: { pickup: false, delivery: true } },
      { open: true }
    )
    await POST(req, res)
    expect(writtenMetadata().fulfillment_methods).toEqual({ pickup: false, delivery: true })
  })

  it("refuses non-admins without writing", async () => {
    resolveActorRole.mockResolvedValue({ role: "order-manager" })
    const { req, res } = call(null, { open: false })
    await POST(req, res)
    expect(res.statusCode).toBe(403)
    expect(runUpdate).not.toHaveBeenCalled()
  })

  it("refuses an invalid body without writing", async () => {
    const { req, res } = call(null, { open: false, reopen_date: "2020-01-01" })
    await POST(req, res)
    expect(res.statusCode).toBe(400)
    expect(res.body.message).toBe("The reopen date can't be in the past.")
    expect(runUpdate).not.toHaveBeenCalled()
  })
})
