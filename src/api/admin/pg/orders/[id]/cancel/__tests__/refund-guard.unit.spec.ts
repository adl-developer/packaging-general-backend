import { planRefund } from "../refund-guard"

const base = {
  captured: 100,
  alreadyRefunded: 0,
  alreadyCanceled: false,
}

/**
 * Asserts the core invariant: if refund was approved with a numeric amount,
 * that amount must not exceed the truly available ceiling.
 */
function assertInvariant(
  result: ReturnType<typeof planRefund>,
  captured: number,
  alreadyRefunded: number
) {
  if (result.ok && typeof result.amount === "number") {
    // Amount must be finite, positive, and not exceed the ceiling.
    expect(Number.isFinite(result.amount)).toBe(true)
    expect(result.amount).toBeGreaterThan(0)
    expect(result.amount).toBeLessThanOrEqual(captured - alreadyRefunded)
  }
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
    assertInvariant(result, 0.3, 0.1 + 0.2 - 0.3)
  })

  it("clamps partial amount at the boundary (requested === remaining + EPSILON)", () => {
    // This tests the clamping fix: requested can be accepted within epsilon tolerance,
    // but the actual amount returned must not exceed remaining.
    const captured = 100
    const alreadyRefunded = 0
    const remaining = captured - alreadyRefunded // 100
    const requested = remaining + 0.005 // Exactly at epsilon boundary
    const result = planRefund({
      ...base,
      mode: "partial",
      requested,
      captured,
      alreadyRefunded,
    })
    expect(result.ok).toBe(true)
    if (result.ok && typeof result.amount === "number") {
      // The invariant: returned amount must never exceed remaining.
      expect(result.amount).toBeLessThanOrEqual(remaining)
    }
    assertInvariant(result, captured, alreadyRefunded)
  })

  it("rejects negative alreadyRefunded", () => {
    const result = planRefund({
      ...base,
      mode: "full",
      alreadyRefunded: -10,
    })
    expect(result.ok).toBe(false)
  })

  it("rejects alreadyRefunded > captured (over-refunded corruption)", () => {
    const result = planRefund({
      ...base,
      mode: "full",
      captured: 100,
      alreadyRefunded: 150, // More refunded than captured — data corruption
    })
    expect(result.ok).toBe(false)
    // Must NOT report the generic "fully refunded" message; should be distinct.
    if (!result.ok) {
      expect(result.reason).not.toContain("fully refunded")
    }
  })

  it("rejects NaN captured", () => {
    const result = planRefund({
      ...base,
      mode: "full",
      captured: NaN,
    })
    expect(result.ok).toBe(false)
  })

  it("rejects Infinity captured", () => {
    const result = planRefund({
      ...base,
      mode: "full",
      captured: Infinity,
    })
    expect(result.ok).toBe(false)
  })

  it("rejects NaN alreadyRefunded", () => {
    const result = planRefund({
      ...base,
      mode: "full",
      alreadyRefunded: NaN,
    })
    expect(result.ok).toBe(false)
  })

  it("rejects Infinity alreadyRefunded", () => {
    const result = planRefund({
      ...base,
      mode: "full",
      alreadyRefunded: Infinity,
    })
    expect(result.ok).toBe(false)
  })

  it("rejects negative requested in partial mode", () => {
    const result = planRefund({
      ...base,
      mode: "partial",
      requested: -1,
    })
    expect(result.ok).toBe(false)
  })

  it("allows mode: 'none' with NaN captured (mode never uses payment data)", () => {
    const result = planRefund({
      ...base,
      mode: "none",
      captured: NaN,
    })
    expect(result).toEqual({ ok: true, amount: null })
  })

  it("allows mode: 'none' with undefined captured (treated as non-finite)", () => {
    const result = planRefund({
      ...base,
      mode: "none",
      captured: undefined as any,
    })
    expect(result).toEqual({ ok: true, amount: null })
  })

  it("rejects mode: 'none' when already cancelled", () => {
    const result = planRefund({
      ...base,
      mode: "none",
      alreadyCanceled: true,
    })
    expect(result.ok).toBe(false)
  })
})
