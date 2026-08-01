import { decideInviteRole } from "../invite-role"

describe("decideInviteRole", () => {
  it("writes a valid invited role onto a user that has none", () => {
    expect(decideInviteRole({ role: "admin" }, null)).toEqual({
      write: true,
      role: "admin",
    })
  })

  it("accepts every portal role", () => {
    for (const role of ["super-admin", "admin", "order-manager"]) {
      expect(decideInviteRole({ role }, {})).toEqual({ write: true, role })
    }
  })

  it("trims whitespace around an otherwise valid role", () => {
    expect(decideInviteRole({ role: "  admin  " }, null)).toEqual({
      write: true,
      role: "admin",
    })
  })

  it("preserves unrelated user metadata by reporting only the role", () => {
    // The subscriber spreads existing metadata; this asserts the decision
    // itself never carries anything but the role.
    expect(decideInviteRole({ role: "admin" }, { locale: "en-GH" })).toEqual({
      write: true,
      role: "admin",
    })
  })

  it.each([null, undefined, {}, { role: "" }, { role: "   " }, { role: 7 }])(
    "writes nothing when the invite carries no role (%p)",
    (metadata) => {
      expect(
        decideInviteRole(metadata as Record<string, unknown> | null, null)
      ).toEqual({ write: false, reason: "no-role-on-invite" })
    }
  )

  it.each(["Admin", "ADMIN", "superadmin", "owner", "root"])(
    "refuses to write the unvalidated role %p",
    (role) => {
      expect(decideInviteRole({ role }, null)).toEqual({
        write: false,
        reason: "invalid-role",
      })
    }
  )

  it("does not clobber a role the user already has", () => {
    expect(
      decideInviteRole({ role: "order-manager" }, { role: "super-admin" })
    ).toEqual({ write: false, reason: "already-set" })
  })

  it("treats a blank existing role as unset and writes", () => {
    expect(decideInviteRole({ role: "admin" }, { role: "  " })).toEqual({
      write: true,
      role: "admin",
    })
  })

  it("treats an unknown existing role as unset and writes", () => {
    expect(decideInviteRole({ role: "admin" }, { role: "wizard" })).toEqual({
      write: true,
      role: "admin",
    })
  })
})
