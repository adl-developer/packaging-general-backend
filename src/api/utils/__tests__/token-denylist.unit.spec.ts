/**
 * Password-change session invalidation: after `markPasswordChanged`, every
 * JWT for that auth identity issued BEFORE the marker is rejected by the
 * global guard, while a token minted at/after it (the changer's own fresh
 * session) still passes. Redis is absent here → in-memory path.
 */
const getRedis = jest.fn()
jest.mock("../redis", () => ({
  getRedis: () => getRedis(),
}))

import {
  customerMarkerKey,
  isIssuedBeforePasswordChange,
  markPasswordChanged,
  rejectRevokedTokens,
} from "../token-denylist"

function fakeJwt(payload: Record<string, unknown>): string {
  const b64 = (s: string) => Buffer.from(s).toString("base64url")
  return `${b64(JSON.stringify({ alg: "HS256", typ: "JWT" }))}.${b64(
    JSON.stringify(payload),
  )}.sig`
}

function makeReq(token?: string) {
  return {
    headers: token ? { authorization: `Bearer ${token}` } : {},
  } as never
}

function makeRes() {
  const res = { status: jest.fn(), json: jest.fn() }
  res.status.mockReturnValue(res)
  return res
}

const NOW_S = 1_800_000_000

beforeEach(() => {
  jest.clearAllMocks()
  getRedis.mockReturnValue(null)
})

describe("markPasswordChanged / isIssuedBeforePasswordChange", () => {
  it("rejects a token issued before the marker and keeps one issued after", async () => {
    const id = `authid_${Date.now()}_a`
    const older = fakeJwt({ auth_identity_id: id, iat: NOW_S - 60, exp: NOW_S + 3600 })
    const newer = fakeJwt({ auth_identity_id: id, iat: NOW_S + 1, exp: NOW_S + 3600 })

    expect(await isIssuedBeforePasswordChange(older)).toBe(false)

    await markPasswordChanged(id, NOW_S)

    expect(await isIssuedBeforePasswordChange(older)).toBe(true)
    expect(await isIssuedBeforePasswordChange(newer)).toBe(false)
  })

  it("allows a token issued in the SAME second as the marker (the fresh session)", async () => {
    const id = `authid_${Date.now()}_b`
    const sameSecond = fakeJwt({ auth_identity_id: id, iat: NOW_S, exp: NOW_S + 3600 })
    await markPasswordChanged(id, NOW_S)
    expect(await isIssuedBeforePasswordChange(sameSecond)).toBe(false)
  })

  it("the account marker ends sessions from EVERY login on the customer (password + Google)", async () => {
    const cus = `cus_${Date.now()}_g`
    const googleSession = fakeJwt({
      auth_identity_id: "authid_google",
      actor_id: cus,
      actor_type: "customer",
      iat: NOW_S - 60,
    })
    const otherCustomer = fakeJwt({
      auth_identity_id: "authid_google_2",
      actor_id: "cus_someone_else",
      actor_type: "customer",
      iat: NOW_S - 60,
    })
    const staffSameId = fakeJwt({
      auth_identity_id: "authid_staff",
      actor_id: cus,
      actor_type: "user",
      iat: NOW_S - 60,
    })
    await markPasswordChanged(customerMarkerKey(cus), NOW_S)
    expect(await isIssuedBeforePasswordChange(googleSession)).toBe(true)
    expect(await isIssuedBeforePasswordChange(otherCustomer)).toBe(false)
    expect(await isIssuedBeforePasswordChange(staffSameId)).toBe(false)
  })

  it("ignores other identities and unparseable tokens", async () => {
    const id = `authid_${Date.now()}_c`
    await markPasswordChanged(id, NOW_S)
    const other = fakeJwt({ auth_identity_id: "someone-else", iat: NOW_S - 60 })
    expect(await isIssuedBeforePasswordChange(other)).toBe(false)
    expect(await isIssuedBeforePasswordChange("not-a-jwt")).toBe(false)
  })

  it("writes the marker to Redis with the JWT lifetime as TTL", async () => {
    const redis = { set: jest.fn().mockResolvedValue("OK"), get: jest.fn() }
    getRedis.mockReturnValue(redis)
    const id = `authid_${Date.now()}_d`

    await markPasswordChanged(id, NOW_S)

    expect(redis.set).toHaveBeenCalledWith(
      `auth:pwchange:${id}`,
      String(NOW_S),
      "PX",
      24 * 60 * 60 * 1000,
    )
  })

  it("reads a marker written by another instance from Redis", async () => {
    const id = `authid_${Date.now()}_e`
    const redis = {
      set: jest.fn(),
      get: jest.fn().mockResolvedValue(String(NOW_S)),
      exists: jest.fn().mockResolvedValue(0),
    }
    getRedis.mockReturnValue(redis)
    const older = fakeJwt({ auth_identity_id: id, iat: NOW_S - 5 })

    expect(await isIssuedBeforePasswordChange(older)).toBe(true)
    expect(redis.get).toHaveBeenCalledWith(`auth:pwchange:${id}`)
  })
})

describe("rejectRevokedTokens (password-change path)", () => {
  it("answers 401 for a pre-change token and calls next() for a fresh one", async () => {
    const id = `authid_${Date.now()}_f`
    await markPasswordChanged(id, NOW_S)
    const older = fakeJwt({ auth_identity_id: id, iat: NOW_S - 60, exp: NOW_S + 3600 })
    const newer = fakeJwt({ auth_identity_id: id, iat: NOW_S + 5, exp: NOW_S + 3600 })

    const res1 = makeRes()
    const next1 = jest.fn()
    await rejectRevokedTokens(makeReq(older), res1 as never, next1)
    expect(res1.status).toHaveBeenCalledWith(401)
    expect(next1).not.toHaveBeenCalled()

    const res2 = makeRes()
    const next2 = jest.fn()
    await rejectRevokedTokens(makeReq(newer), res2 as never, next2)
    expect(res2.status).not.toHaveBeenCalled()
    expect(next2).toHaveBeenCalled()
  })
})
