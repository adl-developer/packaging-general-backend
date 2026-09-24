/**
 * Tracking links: the SHORT `/t/<display_id>.<sig>` form every new email,
 * SMS and receipt QR uses (2026-09-17 — an SMS is billed per 160-char
 * segment and the old link alone was ~140 chars), and the LEGACY
 * `/track-order?t=<base64 id>.<sig>` form that links already in customers'
 * hands still carry. Both must verify; neither must be forgeable.
 */
import {
  buildInvoiceUrl,
  buildTrackUrl,
  orderTrackingToken,
  shortOrderTrackingToken,
  verifyOrderTrackingToken,
  verifyTrackingToken,
} from "../order-tracking-token"

const ORDER_ID = "order_01M29SF9951XB9SDZHJ7YN1E7N"
const ORIGINAL_ENV = process.env

beforeEach(() => {
  process.env = {
    ...ORIGINAL_ENV,
    ORDER_TRACKING_SECRET: "test-secret",
    FRONTEND_URL: "https://app.packaginggeneral.com, https://other.example",
  }
})
afterAll(() => {
  process.env = ORIGINAL_ENV
})

describe("short tokens", () => {
  it("are `<display_id>.<10 chars>` and round-trip", () => {
    const t = shortOrderTrackingToken(24)
    expect(t).toMatch(/^24\.[A-Za-z0-9_-]{10}$/)
    expect(verifyTrackingToken(t)).toEqual({ kind: "display_id", displayId: 24 })
  })

  it("reject tampering with either half", () => {
    const t = shortOrderTrackingToken(24)
    const [, sig] = t.split(".")
    expect(verifyTrackingToken(`25.${sig}`)).toBeNull()
    expect(verifyTrackingToken(`24.${sig.slice(0, 9)}A`)).toBeNull()
    expect(verifyTrackingToken(`24.${sig.slice(0, 9)}`)).toBeNull()
    expect(verifyTrackingToken(`024.${sig}`)).toBeNull() // no alias spellings
    expect(verifyTrackingToken("24.")).toBeNull()
    expect(verifyTrackingToken(".abc")).toBeNull()
    expect(verifyTrackingToken("garbage")).toBeNull()
  })

  it("refuse to mint for a non-positive or non-integer display id", () => {
    expect(() => shortOrderTrackingToken(0)).toThrow()
    expect(() => shortOrderTrackingToken(1.5)).toThrow()
    expect(() => shortOrderTrackingToken(NaN)).toThrow()
  })

  it("change with the secret", () => {
    const a = shortOrderTrackingToken(24)
    process.env.ORDER_TRACKING_SECRET = "other-secret"
    expect(verifyTrackingToken(a)).toBeNull()
  })
})

describe("legacy tokens", () => {
  it("still verify, through both verifier shapes", () => {
    const t = orderTrackingToken(ORDER_ID)
    expect(verifyTrackingToken(t)).toEqual({ kind: "id", orderId: ORDER_ID })
    expect(verifyOrderTrackingToken(t)).toBe(ORDER_ID)
  })

  it("cannot be mistaken for a short token", () => {
    // base64url of "order_…" always contains letters, so the numeric branch
    // never fires; and a short token yields no order id.
    expect(orderTrackingToken(ORDER_ID).split(".")[0]).not.toMatch(/^\d+$/)
    expect(verifyOrderTrackingToken(shortOrderTrackingToken(24))).toBeNull()
  })

  it("reject a forged signature", () => {
    const t = orderTrackingToken(ORDER_ID)
    expect(verifyTrackingToken(t.slice(0, -1) + "x")).toBeNull()
  })
})

describe("buildTrackUrl / buildInvoiceUrl", () => {
  it("mint the short path on the PRIMARY storefront when a display id is known", () => {
    const url = buildTrackUrl(ORDER_ID, 24)
    expect(url).toMatch(/^https:\/\/app\.packaginggeneral\.com\/t\/24\.[A-Za-z0-9_-]{10}$/)
    expect(url.length).toBeLessThan(50)
    expect(buildInvoiceUrl(ORDER_ID, 24)).toBe(`${url}?invoice=1`)
    // A numeric string (how some rows carry display_id) works too.
    expect(buildTrackUrl(ORDER_ID, "24")).toBe(url)
  })

  it("fall back to the legacy query form without a display id", () => {
    const url = buildTrackUrl(ORDER_ID)
    expect(url.startsWith("https://app.packaginggeneral.com/track-order?t=")).toBe(true)
    expect(buildInvoiceUrl(ORDER_ID)).toBe(`${url}&invoice=1`)
    expect(buildTrackUrl(ORDER_ID, null)).toBe(url)
    expect(buildTrackUrl(ORDER_ID, 0)).toBe(url)
  })
})

describe("site override (links follow the order's storefront, 2026-09-24)", () => {
  it("builds the short link on the given storefront", () => {
    expect(
      buildTrackUrl(ORDER_ID, 24, "https://other.example").startsWith(
        "https://other.example/t/24."
      )
    ).toBe(true)
  })

  it("carries the site through the invoice link", () => {
    const url = buildInvoiceUrl(ORDER_ID, 24, "https://other.example")
    expect(url.startsWith("https://other.example/t/24.")).toBe(true)
    expect(url.endsWith("?invoice=1")).toBe(true)
  })

  it("still defaults to the primary storefront", () => {
    expect(buildTrackUrl(ORDER_ID, 24).startsWith("https://app.packaginggeneral.com/t/")).toBe(true)
  })
})
