/**
 * Rate limiter degradation: a Redis command that REJECTS (now including
 * ioredis's "Command timed out" from commandTimeout) must fall back to the
 * in-process window and let the request through — never stall it, never
 * fail shut.
 */
const getRedis = jest.fn()
jest.mock("../redis", () => ({
  getRedis: () => getRedis(),
}))

import { createRateLimiter } from "../rate-limit"

type Chain = {
  incr: jest.Mock
  pttl: jest.Mock
  exec: jest.Mock
}

function fakeRedis(exec: jest.Mock) {
  const chain: Chain = { incr: jest.fn(), pttl: jest.fn(), exec }
  chain.incr.mockReturnValue(chain)
  chain.pttl.mockReturnValue(chain)
  return { multi: () => chain, pexpire: jest.fn().mockResolvedValue(1) }
}

function makeReq(ip: string, orderNumber: string) {
  return {
    headers: { "x-forwarded-for": `1.1.1.1, ${ip}` },
    query: { order_number: orderNumber },
    body: {},
  } as never
}

function makeRes() {
  const res = {
    status: jest.fn(),
    json: jest.fn(),
    setHeader: jest.fn(),
  }
  res.status.mockReturnValue(res)
  return res
}

beforeEach(() => {
  jest.clearAllMocks()
})

describe("createRateLimiter", () => {
  it("lets the request through when the Redis command rejects (timeout)", async () => {
    const exec = jest.fn().mockRejectedValue(new Error("Command timed out"))
    getRedis.mockReturnValue(fakeRedis(exec))
    const limiter = createRateLimiter({
      name: `t-${Date.now()}-timeout`,
      windowMs: 60_000,
      max: 5,
    })

    const res = makeRes()
    const next = jest.fn()
    await limiter(makeReq("9.9.9.9", "PG-1"), res as never, next)

    expect(exec).toHaveBeenCalled()
    expect(next).toHaveBeenCalledTimes(1)
    expect(res.status).not.toHaveBeenCalled()
  })

  it("still enforces the cap through the in-process fallback while Redis is failing", async () => {
    const exec = jest.fn().mockRejectedValue(new Error("Command timed out"))
    getRedis.mockReturnValue(fakeRedis(exec))
    const limiter = createRateLimiter({
      name: `t-${Date.now()}-fallback-cap`,
      windowMs: 60_000,
      max: 2,
    })

    const next = jest.fn()
    for (let i = 0; i < 2; i++) {
      await limiter(makeReq("8.8.8.8", "PG-2"), makeRes() as never, next)
    }
    expect(next).toHaveBeenCalledTimes(2)

    const res = makeRes()
    await limiter(makeReq("8.8.8.8", "PG-2"), res as never, next)
    expect(next).toHaveBeenCalledTimes(2)
    expect(res.status).toHaveBeenCalledWith(429)
    expect(res.setHeader).toHaveBeenCalledWith("Retry-After", expect.any(String))
  })

  it("returns 429 from the Redis count when Redis answers over the cap", async () => {
    // [incr result, pttl result] — 6th hit of a 60 s window, 30 s left.
    const exec = jest.fn().mockResolvedValue([
      [null, 6],
      [null, 30_000],
    ])
    getRedis.mockReturnValue(fakeRedis(exec))
    const limiter = createRateLimiter({
      name: `t-${Date.now()}-redis-cap`,
      windowMs: 60_000,
      max: 5,
      maxPerTrusted: 500,
    })

    const res = makeRes()
    const next = jest.fn()
    await limiter(makeReq("7.7.7.7", "PG-3"), res as never, next)

    expect(next).not.toHaveBeenCalled()
    expect(res.status).toHaveBeenCalledWith(429)
    expect(res.setHeader).toHaveBeenCalledWith("Retry-After", "30")
  })
})
