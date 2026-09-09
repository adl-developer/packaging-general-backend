import {
  notifyStorefrontRevalidate,
  revalidateTargets,
} from "../storefront-revalidate"

describe("revalidateTargets", () => {
  it("turns the comma-separated FRONTEND_URL list into one endpoint per site", () => {
    expect(
      revalidateTargets(
        "https://packaging-general-frontend-final.vercel.app, https://app.packaginggeneral.com/"
      )
    ).toEqual([
      "https://packaging-general-frontend-final.vercel.app/api/revalidate",
      "https://app.packaginggeneral.com/api/revalidate",
    ])
  })

  it("drops blanks and duplicates and is empty when unset", () => {
    expect(revalidateTargets("https://a.example,,https://a.example/")).toEqual([
      "https://a.example/api/revalidate",
    ])
    expect(revalidateTargets(undefined)).toEqual([])
    expect(revalidateTargets("")).toEqual([])
  })
})

describe("notifyStorefrontRevalidate", () => {
  const fetchMock = jest.fn()
  const logger = { warn: jest.fn(), error: jest.fn(), info: jest.fn() }

  beforeEach(() => {
    jest.clearAllMocks()
    fetchMock.mockResolvedValue({ ok: true, status: 200 })
  })

  it("posts the tags with the shared secret to every storefront", async () => {
    await notifyStorefrontRevalidate(["pg-catalog", "pg-categories"], {
      frontendUrl: "https://a.example,https://b.example",
      secret: "shh",
      fetch: fetchMock as unknown as typeof fetch,
      logger,
    })

    expect(fetchMock).toHaveBeenCalledTimes(2)
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe("https://a.example/api/revalidate")
    expect(init.method).toBe("POST")
    expect(init.headers["x-revalidate-secret"]).toBe("shh")
    expect(JSON.parse(init.body)).toEqual({ tags: ["pg-catalog", "pg-categories"] })
    expect(fetchMock.mock.calls[1][0]).toBe("https://b.example/api/revalidate")
  })

  it("does nothing, and says why once, when the secret is not configured", async () => {
    await notifyStorefrontRevalidate(["pg-catalog"], {
      frontendUrl: "https://a.example",
      secret: undefined,
      fetch: fetchMock as unknown as typeof fetch,
      logger,
    })
    expect(fetchMock).not.toHaveBeenCalled()
    expect(logger.warn).toHaveBeenCalledTimes(1)
  })

  it("never throws: a failing storefront is logged and the others still get notified", async () => {
    fetchMock
      .mockRejectedValueOnce(new Error("ECONNRESET"))
      .mockResolvedValueOnce({ ok: false, status: 401 })

    await expect(
      notifyStorefrontRevalidate(["pg-catalog"], {
        frontendUrl: "https://a.example,https://b.example",
        secret: "shh",
        fetch: fetchMock as unknown as typeof fetch,
        logger,
      })
    ).resolves.toBeUndefined()

    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(logger.warn).toHaveBeenCalledTimes(2)
  })
})
