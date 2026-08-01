import { resolveInviteConflict } from "../invite-conflict"

const NOW = new Date("2026-08-01T00:00:00.000Z")

describe("resolveInviteConflict", () => {
  it("allows a fresh invite when no invite row exists for the email", () => {
    expect(resolveInviteConflict(null, NOW)).toEqual({ ok: true })
  })

  it("blocks re-inviting an email whose invite was already accepted", () => {
    const result = resolveInviteConflict(
      { accepted: true, expires_at: new Date("2020-01-01") },
      NOW
    )
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.reason).toMatch(/already accepted/)
    }
  })

  it("blocks re-inviting an email with a still-live pending invite", () => {
    const result = resolveInviteConflict(
      { accepted: false, expires_at: new Date("2026-08-02") },
      NOW
    )
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.reason).toMatch(/already pending/)
    }
  })

  it("blocks (with actionable guidance, not a crash) re-inviting an email whose invite is expired and unaccepted", () => {
    const result = resolveInviteConflict(
      { accepted: false, expires_at: new Date("2020-01-01") },
      NOW
    )
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.reason).toMatch(/expired/)
      expect(result.reason).toMatch(/Medusa admin/)
    }
  })

  it("treats an invite expiring exactly at `now` as expired, not live", () => {
    const result = resolveInviteConflict({ accepted: false, expires_at: NOW }, NOW)
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.reason).toMatch(/expired/)
    }
  })

  it("accepts a string expires_at the same as a Date instance", () => {
    const result = resolveInviteConflict(
      { accepted: false, expires_at: "2020-01-01T00:00:00.000Z" },
      NOW
    )
    expect(result.ok).toBe(false)
  })
})
