import { YangoApiError, YangoClient } from "../client"
import type { CheckPriceRequest } from "../types"

const PAYLOAD: CheckPriceRequest = { route_points: [] }

function jsonResponse(status: number, body: unknown) {
  return { ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(body) }
}

/** A `fetch` that never answers but honours the abort signal. */
function stalledFetch() {
  return jest.fn(
    (_url: string, init: { signal: AbortSignal }) =>
      new Promise((_resolve, reject) => {
        init.signal.addEventListener("abort", () => {
          const err = new Error("This operation was aborted")
          err.name = "AbortError"
          reject(err)
        })
      })
  )
}

describe("YangoClient.checkPrice — per-call timeout / retry options", () => {
  const realFetch = global.fetch
  beforeEach(() => {
    jest.useFakeTimers()
  })
  afterEach(() => {
    global.fetch = realFetch
    jest.useRealTimers()
  })

  it("default: one retry on 5xx (what the booking path relies on)", async () => {
    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce(jsonResponse(502, "bad gateway"))
      .mockResolvedValueOnce(jsonResponse(200, { price: "40.80" }))
    global.fetch = fetchMock as unknown as typeof fetch
    const client = new YangoClient({ oauthToken: "t" })
    const pending = client.checkPrice(PAYLOAD)
    await jest.advanceTimersByTimeAsync(1_000) // jittered back-off is 200–500 ms
    await expect(pending).resolves.toEqual({ price: "40.80" })
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it("default: a stall is abandoned only after the client's 15 s", async () => {
    const fetchMock = stalledFetch()
    global.fetch = fetchMock as unknown as typeof fetch
    const client = new YangoClient({ oauthToken: "t" })
    let settled = false
    const pending = client.checkPrice(PAYLOAD).catch((err: unknown) => {
      settled = true
      return err
    })
    await jest.advanceTimersByTimeAsync(14_999)
    expect(settled).toBe(false)
    await jest.advanceTimersByTimeAsync(1)
    const err = (await pending) as YangoApiError
    expect(err).toBeInstanceOf(YangoApiError)
    expect(err.message).toContain("timed out after 15000ms")
  })

  it("{ timeoutMs: 5000, retry: false } aborts at 5 s and never re-sends", async () => {
    const fetchMock = stalledFetch()
    global.fetch = fetchMock as unknown as typeof fetch
    const client = new YangoClient({ oauthToken: "t" })
    let settled = false
    const pending = client.checkPrice(PAYLOAD, { timeoutMs: 5_000, retry: false }).catch((err: unknown) => {
      settled = true
      return err
    })
    await jest.advanceTimersByTimeAsync(4_999)
    expect(settled).toBe(false)
    await jest.advanceTimersByTimeAsync(1)
    const err = (await pending) as YangoApiError
    expect(err).toBeInstanceOf(YangoApiError)
    expect(err.message).toContain("timed out after 5000ms")
    await jest.advanceTimersByTimeAsync(2_000) // past any back-off window
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it("{ retry: false } surfaces a 5xx after a single attempt", async () => {
    const fetchMock = jest.fn().mockResolvedValue(jsonResponse(503, { message: "unavailable" }))
    global.fetch = fetchMock as unknown as typeof fetch
    const client = new YangoClient({ oauthToken: "t" })
    const pending = client.checkPrice(PAYLOAD, { retry: false }).catch((err: unknown) => err)
    await jest.advanceTimersByTimeAsync(1_000)
    const err = (await pending) as YangoApiError
    expect(err).toBeInstanceOf(YangoApiError)
    expect(err.status).toBe(503)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it("a per-call timeout does not change the client's default for later calls", async () => {
    const fetchMock = stalledFetch()
    global.fetch = fetchMock as unknown as typeof fetch
    const client = new YangoClient({ oauthToken: "t" })
    await expect(
      (async () => {
        const p = client.checkPrice(PAYLOAD, { timeoutMs: 1_000, retry: false }).catch((e: unknown) => e)
        await jest.advanceTimersByTimeAsync(1_000)
        return p
      })()
    ).resolves.toBeInstanceOf(YangoApiError)

    let settled = false
    const later = client.checkPrice(PAYLOAD, { retry: false }).catch((err: unknown) => {
      settled = true
      return err
    })
    await jest.advanceTimersByTimeAsync(5_000)
    expect(settled).toBe(false)
    await jest.advanceTimersByTimeAsync(10_000)
    const err = (await later) as YangoApiError
    expect(err.message).toContain("timed out after 15000ms")
  })
})
