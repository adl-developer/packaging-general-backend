/**
 * The API-layer Redis client must carry the socket-liveness options
 * (utils/redis-options.ts). Regression guard for the 2026-09-16 incident:
 * without commandTimeout, a half-open Upstash socket hung every rate-limited
 * route for ~15 minutes.
 */
const ctorCalls: unknown[][] = []
jest.mock("ioredis", () => {
  return {
    __esModule: true,
    default: jest.fn().mockImplementation((...args: unknown[]) => {
      ctorCalls.push(args)
      return { on: jest.fn() }
    }),
  }
})

import { REDIS_LIVENESS_OPTIONS } from "../../../utils/redis-options"

type RedisModule = typeof import("../redis")

/** Fresh module instance per test — getRedis memoises the client. */
function loadGetRedis(): RedisModule["getRedis"] {
  let mod: RedisModule | undefined
  jest.isolateModules(() => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    mod = require("../redis") as RedisModule
  })
  return mod!.getRedis
}

const ORIGINAL_ENV = process.env

beforeEach(() => {
  ctorCalls.length = 0
  process.env = { ...ORIGINAL_ENV }
})

afterAll(() => {
  process.env = ORIGINAL_ENV
})

describe("getRedis", () => {
  it("returns null (and constructs nothing) without REDIS_URL", () => {
    delete process.env.REDIS_URL
    const getRedis = loadGetRedis()
    expect(getRedis()).toBeNull()
    expect(ctorCalls).toHaveLength(0)
  })

  it("builds ONE client with liveness + fail-fast options", () => {
    process.env.REDIS_URL = "rediss://user:pw@example.upstash.io:6379"
    const getRedis = loadGetRedis()

    const a = getRedis()
    const b = getRedis()
    expect(a).toBe(b)
    expect(ctorCalls).toHaveLength(1)

    const [url, opts] = ctorCalls[0] as [string, Record<string, unknown>]
    expect(url).toBe(process.env.REDIS_URL)
    expect(opts).toMatchObject({
      ...REDIS_LIVENESS_OPTIONS,
      lazyConnect: true,
      enableOfflineQueue: false,
      maxRetriesPerRequest: 1,
    })
    // The values themselves are the contract — a stall must cost seconds.
    expect(opts.commandTimeout).toBeGreaterThan(0)
    expect(opts.commandTimeout).toBeLessThanOrEqual(5_000)
    expect(opts.keepAlive).toBeGreaterThan(0)
    expect(opts.connectTimeout).toBeGreaterThan(0)
  })
})
