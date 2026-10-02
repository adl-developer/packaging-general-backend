/**
 * POST /admin/pg/products/:id/delete refuses a product whose variants have
 * been ordered or sit in an open cart (client rule 2026-10-02), before it
 * touches reservations or deletes anything.
 */
const inUseVariantIds = jest.fn()
const runDelete = jest.fn()
const deleteReservationItems = jest.fn()

jest.mock("../variant-impact", () => ({
  ...jest.requireActual("../variant-impact"),
  inUseVariantIds: (...args: unknown[]) => inUseVariantIds(...args),
}))
jest.mock("@medusajs/medusa/core-flows", () => ({
  deleteProductsWorkflow: () => ({ run: runDelete }),
}))
jest.mock("../../../helpers", () => ({
  resolveActorRole: jest.fn(async () => ({ actor: { id: "u", name: "Admin" }, role: "admin" })),
}))

import { POST } from "../delete/route"
import { VARIANT_IN_USE_MESSAGE } from "../variant-impact"

function call() {
  const graph = jest.fn(async ({ entity }: { entity: string }) => {
    if (entity === "product") return { data: [{ id: "prod_1", title: "Mega Box" }] }
    if (entity === "product_variant") return { data: [{ id: "v1", sku: "A" }, { id: "v2", sku: "B" }] }
    return { data: [] }
  })
  const req = {
    params: { id: "prod_1" },
    scope: {
      resolve: (key: string) => (key === "query" ? { graph } : { deleteReservationItems }),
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
  inUseVariantIds.mockReset()
  runDelete.mockReset()
  deleteReservationItems.mockReset()
})

it("refuses with the client's message when any variant is in use", async () => {
  inUseVariantIds.mockResolvedValue(["v2"])
  const { req, res } = call()
  await POST(req as never, res as never)
  expect(res.statusCode).toBe(409)
  expect(res.body).toEqual({ message: VARIANT_IN_USE_MESSAGE, code: "variant_in_use" })
  expect(inUseVariantIds).toHaveBeenCalledWith(req.scope, ["v1", "v2"])
  expect(runDelete).not.toHaveBeenCalled()
  expect(deleteReservationItems).not.toHaveBeenCalled()
})

it("deletes a product nobody has ordered or carted", async () => {
  inUseVariantIds.mockResolvedValue([])
  runDelete.mockResolvedValue({})
  const { req, res } = call()
  await POST(req as never, res as never)
  expect(res.statusCode).toBe(200)
  expect(res.body).toEqual({ id: "prod_1", deleted: true })
  expect(runDelete).toHaveBeenCalledWith({ input: { ids: ["prod_1"] } })
})
