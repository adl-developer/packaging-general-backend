import { isGsm7, toGsm7Safe } from "../gsm7"

describe("isGsm7", () => {
  it("accepts the basic alphabet and the extension table", () => {
    expect(isGsm7("Hi Steve, thanks for your order! PG-2026-024. Total GHS 563.12. Track: https://a.b/t/24.x_Y-")).toBe(true)
    expect(isGsm7("café à la ñ ü ö ä Ø £ ¤")).toBe(true)
    expect(isGsm7("[brackets] {braces} ~ ^ | \\ €")).toBe(true)
  })

  it("rejects the characters that flip an SMS to UCS-2", () => {
    for (const ch of ["₵", "—", "–", "’", "“", "…", " ", "Ọ"]) {
      expect(isGsm7(ch)).toBe(false)
    }
  })
})

describe("toGsm7Safe", () => {
  it("rewrites the usual offenders and leaves the rest untouched", () => {
    expect(toGsm7Safe("Total GH₵563.12 — “done”… it’s here")).toBe(
      'Total GHS 563.12 - "done"... it\'s here'
    )
    expect(toGsm7Safe("₵40 and GH₵ 50")).toBe("GHS 40 and GHS 50")
  })

  it("strips accents it can't keep and drops lone unknown symbols", () => {
    expect(toGsm7Safe("Kofi Ọwusu")).toBe("Kofi Owusu")
    expect(toGsm7Safe("Ama 🎉!")).toBe("Ama !")
  })

  it("always yields GSM-7 text", () => {
    const messy = "Hi Ọlá — “GH₵1,000.00”… ✓ done ★"
    expect(isGsm7(toGsm7Safe(messy))).toBe(true)
  })
})
