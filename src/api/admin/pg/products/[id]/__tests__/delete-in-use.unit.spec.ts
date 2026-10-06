/**
 * POST /admin/pg/products/:id/delete.
 *
 * Refuses a product whose variants have ever been ORDERED (client rule
 * 2026-10-02, narrowed 2026-10-06: being in someone's cart no longer blocks
 * a delete). A product that is only in open carts IS deleted — after it is
 * unpublished and taken out of those carts, so no cart is left holding a
 * variant that no longer exists.
 */
const orderedVariantIds = jest.fn()
const runDelete = jest.fn()
const runUpdate = jest.fn()
const removeFromOpenCarts = jest.fn()
const deleteReservationItems = jest.fn()
const calls: string[] = []

jest.mock("../variant-impact", () => ({
  ...jest.requireActual("../variant-impact"),
  orderedVariantIds: (...args: unknown[]) => orderedVariantIds(...args),
}))
jest.mock("../../../../../../utils/archive", () => ({
  removeFromOpenCarts: (...args: unknown[]) => {
    calls.push("removeFromOpenCarts")
    return removeFromOpenCarts(...args)
  },
}))
jest.mock("@medusajs/medusa/core-flows", () => ({
  deleteProductsWorkflow: () => ({
    run: (...args: unknown[]) => {
      calls.push("delete")
      return runDelete(...args)
    },
  }),
  updateProductsWorkflow: () => ({
    run: (...args: unknown[]) => {
      calls.push("unpublish")
      return runUpdate(...args)
    },
  }),
}))
jest.mock("../../../helpers", () => ({
  resolveActorRole: jest.fn(async () => ({ actor: { id: "u", name: "Admin" }, role: "admin" })),
}))

import { POST } from "../delete/route"
import { PRODUCT_ORDERED_MESSAGE } from "../variant-impact"

function call() {
  const graph = jest.fn(async ({ entity }: { entity: string }) => {
    if (entity === "product") return { data: [{ id: "prod_1", title: "Mega Box" }] }
    if (entity === "product_variant") return { data: [{ id: "v1", sku: "A" }, { id: "v2", sku: "B" }] }
    return { data: [] }
  })
  const logger = { info: jest.fn(), warn: jest.fn() }
  const req = {
    params: { id: "prod_1" },
    scope: {
      resolve: (key: string) =>
        key === "query" ? { graph } : key === "logger" ? logger : { deleteReservationItems },
    },
  }
  const res = {
    statusCode: 200,
    body: undefined as unknown,
    status(code: number) {
      this.statusCode = code
      return this
    },
    json(body: unknown) {
      this.body = body
      return this
    },
  }
  return { req, res }
}

beforeEach(() => {
  calls.length = 0
  orderedVariantIds.mockReset()
  runDelete.mockReset().mockResolvedValue({})
  runUpdate.mockReset().mockResolvedValue({})
  removeFromOpenCarts.mockReset().mockResolvedValue({ carts: 0, lines: 0, failedCarts: 0 })
  deleteReservationItems.mockReset()
})

it("refuses when any variant has been ordered, touching nothing", async () => {
  orderedVariantIds.mockResolvedValue(["v2"])
  const { req, res } = call()
  await POST(req as never, res as never)
  expect(res.statusCode).toBe(409)
  // Code kept as `variant_in_use`: the portal keys its "Archive instead?"
  // offer on it.
  expect(res.body).toEqual({ message: PRODUCT_ORDERED_MESSAGE, code: "variant_in_use" })
  expect(orderedVariantIds).toHaveBeenCalledWith(req.scope, ["v1", "v2"])
  expect(calls).toEqual([])
  expect(deleteReservationItems).not.toHaveBeenCalled()
})

it("deletes a product that is only in carts: unpublish, clear carts, then delete", async () => {
  orderedVariantIds.mockResolvedValue([])
  removeFromOpenCarts.mockResolvedValue({ carts: 2, lines: 3, failedCarts: 0 })
  const { req, res } = call()
  await POST(req as never, res as never)
  expect(res.statusCode).toBe(200)
  expect(calls).toEqual(["unpublish", "removeFromOpenCarts", "delete"])
  expect(runUpdate).toHaveBeenCalledWith({
    input: { selector: { id: "prod_1" }, update: { status: "draft" } },
  })
  expect(removeFromOpenCarts.mock.calls[0][1]).toEqual(["v1", "v2"])
  expect(runDelete).toHaveBeenCalledWith({ input: { ids: ["prod_1"] } })
  expect(res.body).toEqual({
    id: "prod_1",
    deleted: true,
    removed_from_carts: { carts: 2, lines: 3, failedCarts: 0 },
  })
})

it("deletes a product nobody has ordered or carted", async () => {
  orderedVariantIds.mockResolvedValue([])
  const { req, res } = call()
  await POST(req as never, res as never)
  expect(res.statusCode).toBe(200)
  expect(runDelete).toHaveBeenCalledWith({ input: { ids: ["prod_1"] } })
})
