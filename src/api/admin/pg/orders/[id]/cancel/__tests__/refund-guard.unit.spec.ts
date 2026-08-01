import { planRefund } from "../refund-guard"

const base = {
  captured: 100,
  alreadyRefunded: 0,
  alreadyCanceled: false,
}

describe("planRefund", () => {
  it("refunds the full remaining amount in full mode", () => {
    expect(planRefund({ ...base, mode: "full" })).toEqual({
      ok: true,
      amount: 100,
    })
  })

  it("refunds only what is left when part was already refunded", () => {
    expect(
      planRefund({ ...base, mode: "full", alreadyRefunded: 40 })
    ).toEqual({ ok: true, amount: 60 })
  })

  it("accepts a partial amount within the ceiling", () => {
    expect(
      planRefund({ ...base, mode: "partial", requested: 25 })
    ).toEqual({ ok: true, amount: 25 })
  })

  it("accepts a partial amount exactly at the ceiling", () => {
    expect(
      planRefund({ ...base, mode: "partial", requested: 100 })
    ).toEqual({ ok: true, amount: 100 })
  })

  it("rejects a partial amount above the ceiling", () => {
    const result = planRefund({ ...base, mode: "partial", requested: 100.01 })
    expect(result.ok).toBe(false)
  })

  it("rejects a second full refund once fully refunded", () => {
    // This is what makes a double-clicked refund fail SAFELY.
    const result = planRefund({
      ...base,
      mode: "full",
      alreadyRefunded: 100,
    })
    expect(result.ok).toBe(false)
  })

  it("rejects zero and negative partial amounts", () => {
    expect(planRefund({ ...base, mode: "partial", requested: 0 }).ok).toBe(false)
    expect(planRefund({ ...base, mode: "partial", requested: -5 }).ok).toBe(
      false
    )
  })

  it("rejects a non-finite partial amount", () => {
    expect(planRefund({ ...base, mode: "partial", requested: NaN }).ok).toBe(
      false
    )
  })

  it("rejects a partial with no amount supplied", () => {
    expect(planRefund({ ...base, mode: "partial" }).ok).toBe(false)
  })

  it("allows cancelling with no refund even when nothing was captured", () => {
    expect(planRefund({ ...base, mode: "none", captured: 0 })).toEqual({
      ok: true,
      amount: null,
    })
  })

  it("rejects any refund when nothing was captured", () => {
    expect(planRefund({ ...base, mode: "full", captured: 0 }).ok).toBe(false)
  })

  it("rejects everything on an already-cancelled order", () => {
    expect(planRefund({ ...base, mode: "none", alreadyCanceled: true }).ok).toBe(
      false
    )
  })

  it("tolerates floating point noise at the ceiling", () => {
    const result = planRefund({
      mode: "partial",
      requested: 0.3,
      captured: 0.3,
      alreadyRefunded: 0.1 + 0.2 - 0.3,
      alreadyCanceled: false,
    })
    expect(result.ok).toBe(true)
  })
})
