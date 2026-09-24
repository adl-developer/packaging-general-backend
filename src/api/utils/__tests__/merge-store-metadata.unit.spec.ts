import {
  mergeStoreMetadataBeforeUpdate,
  mergeStoreMetadataMiddlewares,
} from "../merge-store-metadata"

const STORED = {
  business_location: { address: "Spintex", phone: "+233201234567" },
  platform_fee: { percent: 5, fixed: 0 },
  promo_banner_live: true,
  promo_banner_message: "old",
}

async function run(
  body: Record<string, unknown> | undefined,
  opts: {
    stored?: Record<string, unknown> | null
    validatedBody?: Record<string, unknown>
    load?: jest.Mock
  } = {}
) {
  const load =
    opts.load ??
    jest.fn().mockResolvedValue(opts.stored === undefined ? STORED : opts.stored)
  const req: any = {
    method: "POST",
    params: { id: "store_1" },
    body,
    scope: {},
  }
  if (opts.validatedBody) req.validatedBody = opts.validatedBody
  const next = jest.fn()
  await mergeStoreMetadataBeforeUpdate(load)(req, {} as any, next)
  return { req, next, load }
}

describe("mergeStoreMetadataBeforeUpdate", () => {
  it("keeps every stored key when a caller sends only some (the banner save)", async () => {
    const { req, next } = await run({
      metadata: { promo_banner_live: false, promo_banner_message: "Sale" },
    })
    expect(req.body.metadata).toEqual({
      business_location: STORED.business_location,
      platform_fee: STORED.platform_fee,
      promo_banner_live: false,
      promo_banner_message: "Sale",
    })
    expect(next).toHaveBeenCalledWith()
  })

  it("also patches validatedBody when Medusa's validation already ran", async () => {
    const { req } = await run(
      { metadata: { promo_banner_message: "x" } },
      { validatedBody: { metadata: { promo_banner_message: "x" } } }
    )
    expect(req.validatedBody.metadata).toEqual({
      ...STORED,
      promo_banner_message: "x",
    })
  })

  it("keeps empty-string values as values (the banner clears its message with \"\")", async () => {
    const { req } = await run({ metadata: { promo_banner_message: "" } })
    expect(req.body.metadata.promo_banner_message).toBe("")
    expect(req.body.metadata.business_location).toEqual(STORED.business_location)
  })

  it("leaves bodies without metadata alone and never reads the store", async () => {
    const { req, load, next } = await run({ name: "Packaging General" })
    expect(load).not.toHaveBeenCalled()
    expect(req.body).toEqual({ name: "Packaging General" })
    expect(next).toHaveBeenCalledWith()
  })

  it("passes an explicit null through (a deliberate full clear)", async () => {
    const { req, load } = await run({ metadata: null })
    expect(load).not.toHaveBeenCalled()
    expect(req.body.metadata).toBeNull()
  })

  it("handles a store with no metadata yet", async () => {
    const { req } = await run({ metadata: { a: 1 } }, { stored: null })
    expect(req.body.metadata).toEqual({ a: 1 })
  })

  it("hands a failed read to Medusa's error handler instead of saving blind", async () => {
    const err = new Error("db down")
    const { next, req } = await run(
      { metadata: { a: 1 } },
      { load: jest.fn().mockRejectedValue(err) }
    )
    expect(next).toHaveBeenCalledWith(err)
    expect(req.body.metadata).toEqual({ a: 1 })
  })

  it("is mounted on POST /admin/stores/:id only", () => {
    expect(mergeStoreMetadataMiddlewares).toHaveLength(1)
    expect(mergeStoreMetadataMiddlewares[0]).toMatchObject({
      matcher: "/admin/stores/:id",
      method: ["POST"],
    })
  })
})
