import {
  yangoCallbackToken,
  yangoCallbackTokenMatches,
  yangoCallbackUrl,
} from "../yango-callback"

const ENV = { ...process.env }
afterEach(() => {
  process.env = { ...ENV }
})

describe("yango callback URL (2026-09-25)", () => {
  it("derives a stable, unguessable token from JWT_SECRET", () => {
    process.env.JWT_SECRET = "secret-a"
    const a = yangoCallbackToken()
    expect(a).toMatch(/^[0-9a-f]{32}$/)
    expect(yangoCallbackToken()).toBe(a)
    process.env.JWT_SECRET = "secret-b"
    expect(yangoCallbackToken()).not.toBe(a)
  })

  it("has no token (and so no URL) without JWT_SECRET", () => {
    delete process.env.JWT_SECRET
    process.env.MEDUSA_BACKEND_URL = "https://api.example.com"
    expect(yangoCallbackToken()).toBeNull()
    expect(yangoCallbackUrl()).toBeNull()
  })

  it("builds the webhook URL ending in ? so Yango can append its params", () => {
    process.env.JWT_SECRET = "secret-a"
    process.env.MEDUSA_BACKEND_URL = "https://api.example.com/"
    expect(yangoCallbackUrl()).toBe(
      `https://api.example.com/webhooks/yango/claim-status/${yangoCallbackToken()}?`
    )
  })

  it("is off without a public backend URL, or when it is plain http", () => {
    process.env.JWT_SECRET = "secret-a"
    delete process.env.MEDUSA_BACKEND_URL
    expect(yangoCallbackUrl()).toBeNull()
    process.env.MEDUSA_BACKEND_URL = "http://localhost:9000"
    expect(yangoCallbackUrl()).toBeNull()
  })

  it("accepts only the exact token", () => {
    process.env.JWT_SECRET = "secret-a"
    const t = yangoCallbackToken()!
    expect(yangoCallbackTokenMatches(t)).toBe(true)
    expect(yangoCallbackTokenMatches(t.slice(1))).toBe(false)
    expect(yangoCallbackTokenMatches("nope")).toBe(false)
    expect(yangoCallbackTokenMatches(undefined)).toBe(false)
  })
})
