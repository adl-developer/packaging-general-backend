/**
 * The L2 (Redis) client of the stacked cache must carry the liveness options
 * and treat a timed-out command as an L2 miss, not a stalled read.
 */
const ctorCalls: unknown[][] = []
const redisGet = jest.fn()
jest.mock("ioredis", () => ({
  __esModule: true,
  default: jest.fn().mockImplementation((...args: unknown[]) => {
    ctorCalls.push(args)
    return { on: jest.fn(), get: redisGet, set: jest.fn(), del: jest.fn() }
  }),
}))

import { StackedCacheService } from "../service"
import { REDIS_LIVENESS_OPTIONS } from "../../../utils/redis-options"

const logger = {
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
  debug: jest.fn(),
} as never

beforeEach(() => {
  jest.clearAllMocks()
  ctorCalls.length = 0
})

describe("StackedCacheService L2 client", () => {
  it("constructs the Redis client with liveness options (+ TLS for rediss://)", () => {
    const url = `rediss://u:p@liveness-${Date.now()}.upstash.io:6379`
    new StackedCacheService({ logger }, { redisUrl: url })

    expect(ctorCalls).toHaveLength(1)
    const [passedUrl, opts] = ctorCalls[0] as [string, Record<string, unknown>]
    expect(passedUrl).toBe(url)
    expect(opts).toMatchObject(REDIS_LIVENESS_OPTIONS)
    expect(opts.tls).toBeDefined()
  })

  it("treats a timed-out L2 read as a miss and logs it", async () => {
    const url = `redis://miss-${Date.now()}.local:6379`
    const cache = new StackedCacheService({ logger }, { redisUrl: url })
    redisGet.mockRejectedValue(new Error("Command timed out"))

    await expect(cache.get("k")).resolves.toBeNull()
    expect((logger as { warn: jest.Mock }).warn).toHaveBeenCalledWith(
      expect.stringContaining("Command timed out")
    )
  })
})
