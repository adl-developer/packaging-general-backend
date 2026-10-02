/**
 * Wiring test for POST /store/carts/:id/sync — tiers first, fee second, then
 * the cart with the caller's requested fields, in ONE request. The two sync
 * helpers and the cart refetch are mocked at the module boundary.
 */
const syncMoqTiersForCart = jest.fn()
const syncPlatformFeeForCart = jest.fn()
jest.mock("../../../../../../utils/cart-charges", () => ({
  syncMoqTiersForCart: (...args: unknown[]) => syncMoqTiersForCart(...args),
  syncPlatformFeeForCart: (...args: unknown[]) => syncPlatformFeeForCart(...args),
}))

const refreshCartIfChanged = jest.fn()
jest.mock("../../../../../../utils/cart-changes", () => ({
  refreshCartIfChanged: (...args: unknown[]) => refreshCartIfChanged(...args),
}))

const refetchCart = jest.fn()
jest.mock("@medusajs/medusa/api/store/carts/helpers", () => ({
  refetchCart: (...args: unknown[]) => refetchCart(...args),
}))

import { POST } from "../route"

function makeReq() {
  return {
    params: { id: "cart_1" },
    scope: { resolve: jest.fn() },
    queryConfig: { fields: ["id", "total", "items.metadata"] },
  } as never
}

function makeRes() {
  const res: { status: jest.Mock; json: jest.Mock } = { status: jest.fn(), json: jest.fn() }
  res.status.mockReturnValue(res)
  return res
}

beforeEach(() => {
  jest.clearAllMocks()
  refetchCart.mockResolvedValue({ id: "cart_1", total: 130 })
  refreshCartIfChanged.mockResolvedValue({ changed: false })
})

describe("POST /store/carts/:id/sync", () => {
  it("runs the tier sync before the fee sync and returns the refetched cart", async () => {
    syncMoqTiersForCart.mockResolvedValue({ changed: false })
    syncPlatformFeeForCart.mockResolvedValue({ percent: 5, fixed: 0, amount: 6.5, changed: true })
    const res = makeRes()

    await POST(makeReq(), res as never)

    expect(syncMoqTiersForCart).toHaveBeenCalledWith(expect.anything(), "cart_1")
    expect(syncPlatformFeeForCart).toHaveBeenCalledWith(expect.anything(), "cart_1")
    expect(syncMoqTiersForCart.mock.invocationCallOrder[0]).toBeLessThan(
      syncPlatformFeeForCart.mock.invocationCallOrder[0],
    )
    // The refetch happens AFTER both syncs, with the caller's fields.
    expect(refetchCart.mock.invocationCallOrder[0]).toBeGreaterThan(
      syncPlatformFeeForCart.mock.invocationCallOrder[0],
    )
    expect(refetchCart).toHaveBeenCalledWith("cart_1", expect.anything(), ["id", "total", "items.metadata"])
    expect(res.json).toHaveBeenCalledWith({
      cart: { id: "cart_1", total: 130 },
      sync: {
        changed: true,
        items_changed: false,
        moq_tiers: { changed: false },
        platform_fee: { percent: 5, fixed: 0, amount: 6.5, changed: true },
      },
    })
  })

  // 2026-10-02: Medusa keeps a line's add-time price, so the payment step
  // brings stale lines up to date BEFORE the charges, and says so.
  it("checks for changed products first and reports items_changed", async () => {
    refreshCartIfChanged.mockResolvedValue({ changed: true })
    syncMoqTiersForCart.mockResolvedValue({ changed: false })
    syncPlatformFeeForCart.mockResolvedValue({ percent: 0, fixed: 0, amount: 0, changed: false })
    const res = makeRes()

    await POST(makeReq(), res as never)

    expect(refreshCartIfChanged.mock.invocationCallOrder[0]).toBeLessThan(
      syncMoqTiersForCart.mock.invocationCallOrder[0],
    )
    expect(res.json.mock.calls[0][0].sync.items_changed).toBe(true)
    expect(res.json.mock.calls[0][0].sync.changed).toBe(true)
  })

  it("still syncs the charges when the change check fails", async () => {
    jest.spyOn(console, "error").mockImplementation(() => {})
    refreshCartIfChanged.mockRejectedValue(new Error("lock busy"))
    syncMoqTiersForCart.mockResolvedValue({ changed: false })
    syncPlatformFeeForCart.mockResolvedValue({ percent: 0, fixed: 0, amount: 0, changed: false })
    const res = makeRes()

    await POST(makeReq(), res as never)

    expect(syncPlatformFeeForCart).toHaveBeenCalled()
    expect(res.json.mock.calls[0][0].sync.items_changed).toBe(false)
  })

  it("reports changed=false when neither sync moved a line", async () => {
    syncMoqTiersForCart.mockResolvedValue({ changed: false })
    syncPlatformFeeForCart.mockResolvedValue({ percent: 0, fixed: 0, amount: 0, changed: false })
    const res = makeRes()

    await POST(makeReq(), res as never)

    expect(res.json.mock.calls[0][0].sync.changed).toBe(false)
  })

  it("answers 404 when the cart does not exist", async () => {
    syncMoqTiersForCart.mockResolvedValue(null)
    const res = makeRes()

    await POST(makeReq(), res as never)

    expect(syncPlatformFeeForCart).not.toHaveBeenCalled()
    expect(res.status).toHaveBeenCalledWith(404)
    expect(res.json).toHaveBeenCalledWith({ message: "Cart not found." })
  })
})
