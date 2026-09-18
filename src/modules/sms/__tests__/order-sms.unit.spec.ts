/**
 * Every SMS body must be GSM-7 and fit its segment budget. Seen on
 * PG-2026-024 (2026-09-17): "GH₵563.12 … — Packaging General" plus a 140-char
 * link sent as 4 UCS-2 segments; the same words in GSM-7 with the short link
 * are 1.
 */
import { isGsm7 } from "../../../utils/gsm7"
import { formatAmount, orderPlacedSms, orderStatusSms } from "../templates/order-sms"

const TRACK = "https://app.packaginggeneral.com/t/24.iG3oqsoDWx"

describe("formatAmount", () => {
  it("writes the ISO code, never the cedi sign", () => {
    expect(formatAmount(563.12)).toBe("GHS 563.12")
    expect(formatAmount(563.12, "ghs")).toBe("GHS 563.12")
    expect(formatAmount(40, "GHS")).toBe("GHS 40.00")
    expect(isGsm7(formatAmount(1234.5))).toBe(true)
  })
})

describe("orderPlacedSms", () => {
  it("is GSM-7 and one segment with the short link", () => {
    const body = orderPlacedSms({
      orderNumber: "PG-2026-024",
      name: "Steve",
      total: 563.12,
      currencyCode: "ghs",
      trackUrl: TRACK,
    })
    expect(body).toBe(
      "Hi Steve, thanks for your order! PG-2026-024 received. Total GHS 563.12. Track: https://app.packaginggeneral.com/t/24.iG3oqsoDWx - Packaging General"
    )
    expect(isGsm7(body)).toBe(true)
    expect(body.length).toBeLessThanOrEqual(160)
  })

  it("sanitises a name that would otherwise flip the encoding", () => {
    const body = orderPlacedSms({ orderNumber: "PG-1", name: "Ọlá — “A”" })
    expect(isGsm7(body)).toBe(true)
    expect(body.startsWith('Hi Ola - "A", ')).toBe(true)
  })
})

describe("orderStatusSms", () => {
  it.each(["processing", "shipped", "delivered", "canceled"] as const)(
    "%s is GSM-7 and fits one segment",
    (status) => {
      const body = orderStatusSms(status, { orderNumber: "PG-2026-024", trackUrl: TRACK })
      expect(body).not.toBeNull()
      expect(isGsm7(body!)).toBe(true)
      expect(body!.length).toBeLessThanOrEqual(160)
      expect(body).not.toContain("—")
    }
  )
})
