import {
  countOtherSuperAdmins,
  demotionWouldStripSuperAdmin,
  isSelfDemotion,
  parseSuperAdminEmails,
  resolveRole,
  roleAtLeast,
  wouldRemoveLastSuperAdmin,
} from "../roles"

describe("parseSuperAdminEmails", () => {
  it("splits, trims, lowercases and drops blanks", () => {
    expect(parseSuperAdminEmails(" A@x.com , b@Y.com ,, ")).toEqual([
      "a@x.com",
      "b@y.com",
    ])
  })

  it("returns an empty list when unset", () => {
    expect(parseSuperAdminEmails(undefined)).toEqual([])
  })
})

describe("resolveRole", () => {
  it("honours a valid role in metadata", () => {
    expect(resolveRole("a@x.com", { role: "admin" }, [])).toBe("admin")
  })

  it("defaults missing metadata to the LOWEST privilege", () => {
    expect(resolveRole("a@x.com", null, [])).toBe("order-manager")
  })

  it("defaults an unrecognised role to the lowest privilege", () => {
    expect(resolveRole("a@x.com", { role: "wizard" }, [])).toBe("order-manager")
  })

  it("treats a blank/whitespace role as unset", () => {
    expect(resolveRole("a@x.com", { role: "  " }, [])).toBe("order-manager")
  })

  it("promotes a bootstrap email to super-admin regardless of metadata", () => {
    expect(
      resolveRole("boss@x.com", { role: "order-manager" }, ["boss@x.com"])
    ).toBe("super-admin")
  })

  it("matches bootstrap emails case-insensitively", () => {
    expect(resolveRole("BOSS@x.com", null, ["boss@x.com"])).toBe("super-admin")
  })

  it("does not promote when the email is null", () => {
    expect(resolveRole(null, null, ["boss@x.com"])).toBe("order-manager")
  })
})

describe("roleAtLeast", () => {
  it("ranks super-admin above admin above order-manager", () => {
    expect(roleAtLeast("super-admin", "admin")).toBe(true)
    expect(roleAtLeast("admin", "admin")).toBe(true)
    expect(roleAtLeast("order-manager", "admin")).toBe(false)
  })
})

describe("isSelfDemotion", () => {
  it("blocks a super-admin changing their own role to anything but super-admin", () => {
    expect(isSelfDemotion("user_1", "user_1", "admin")).toBe(true)
    expect(isSelfDemotion("user_1", "user_1", "order-manager")).toBe(true)
  })

  it("allows re-affirming your own super-admin role", () => {
    expect(isSelfDemotion("user_1", "user_1", "super-admin")).toBe(false)
  })

  it("allows changing someone else's role", () => {
    expect(isSelfDemotion("user_1", "user_2", "order-manager")).toBe(false)
  })

  it("does not treat a null actor id as matching a target id", () => {
    expect(isSelfDemotion(null, "user_1", "admin")).toBe(false)
  })
})

describe("demotionWouldStripSuperAdmin", () => {
  it("is true for a super-admin held by metadata alone", () => {
    expect(
      demotionWouldStripSuperAdmin("a@x.com", { role: "super-admin" }, [])
    ).toBe(true)
  })

  it("is FALSE for an env-listed account — the write can't take it away", () => {
    // The bug this closes: an env-listed super admin's metadata says nothing
    // (or says "admin"), yet `resolveRole` promotes them on every request. A
    // metadata write to them is not a demotion and must not trip the
    // last-super-admin guard.
    expect(
      demotionWouldStripSuperAdmin("boss@x.com", { role: "super-admin" }, [
        "boss@x.com",
      ])
    ).toBe(false)
    expect(demotionWouldStripSuperAdmin("BOSS@x.com", null, ["boss@x.com"])).toBe(
      false
    )
  })

  it("is false for someone who was never a super admin", () => {
    expect(demotionWouldStripSuperAdmin("a@x.com", { role: "admin" }, [])).toBe(
      false
    )
    expect(demotionWouldStripSuperAdmin(null, null, [])).toBe(false)
  })
})

describe("wouldRemoveLastSuperAdmin", () => {
  it("blocks demoting the last super-admin (the mutual-demotion race)", () => {
    expect(wouldRemoveLastSuperAdmin(true, "admin", 0)).toBe(true)
  })

  it("allows demoting a super-admin when another super-admin remains", () => {
    expect(wouldRemoveLastSuperAdmin(true, "admin", 1)).toBe(false)
  })

  it("allows demoting a portal-promoted super-admin while env-listed ones remain", () => {
    // The reported regression, end to end through the two pure helpers: the
    // only METADATA super-admin is demoted while two SUPER_ADMIN_EMAILS
    // accounts are still on the roster. Counting effective role sees them.
    const roster = [
      { id: "user_stephen", email: "stephen@x.com", metadata: { role: "super-admin" } },
      { id: "user_steve", email: "boss@x.com", metadata: null },
      { id: "user_emmanuel", email: "chief@x.com", metadata: null },
    ]
    const env = ["boss@x.com", "chief@x.com"]
    const target = roster[0]

    const strips = demotionWouldStripSuperAdmin(target.email, target.metadata, env)
    const others = countOtherSuperAdmins(roster, target.id, env)

    expect(strips).toBe(true)
    expect(others).toBe(2)
    expect(wouldRemoveLastSuperAdmin(strips, "order-manager", others)).toBe(false)
  })

  it("allows changing a non-super-admin's role even with zero other super-admins", () => {
    expect(wouldRemoveLastSuperAdmin(false, "admin", 0)).toBe(false)
  })

  it("allows re-affirming super-admin regardless of the other-admin count", () => {
    expect(wouldRemoveLastSuperAdmin(true, "super-admin", 0)).toBe(false)
  })
})

describe("countOtherSuperAdmins", () => {
  const metaSuper = { role: "super-admin" }

  it("excludes the user being removed", () => {
    const users = [
      { id: "user_1", email: "a@x.com", metadata: metaSuper },
      { id: "user_2", email: "b@x.com", metadata: metaSuper },
    ]
    expect(countOtherSuperAdmins(users, "user_1", [])).toBe(1)
  })

  it("returns 0 when the target is the only super admin", () => {
    const users = [
      { id: "user_1", email: "a@x.com", metadata: metaSuper },
      { id: "user_2", email: "b@x.com", metadata: { role: "admin" } },
    ]
    expect(countOtherSuperAdmins(users, "user_1", [])).toBe(0)
  })

  it("counts an env-listed account as a super admin even with no metadata", () => {
    // Load-bearing on both routes now. For DELETE: removing an env-listed
    // super admin is not recoverable the way demoting one is. For the role
    // change: an env-listed account is a real remaining super admin, so
    // missing it refuses demotions that would leave the pool full.
    const users = [
      { id: "user_1", email: "a@x.com", metadata: metaSuper },
      { id: "user_2", email: "boss@x.com", metadata: null },
    ]
    expect(countOtherSuperAdmins(users, "user_1", ["boss@x.com"])).toBe(1)
    expect(countOtherSuperAdmins(users, "user_1", [])).toBe(0)
  })

  it("matches env-listed emails case-insensitively", () => {
    const users = [{ id: "user_2", email: "BOSS@x.com", metadata: null }]
    expect(countOtherSuperAdmins(users, "user_1", ["boss@x.com"])).toBe(1)
  })

  it("treats a blank or unknown metadata role as not a super admin", () => {
    const users = [
      { id: "user_2", email: "b@x.com", metadata: { role: "   " } },
      { id: "user_3", email: "c@x.com", metadata: { role: "owner" } },
      { id: "user_4", email: null, metadata: null },
    ]
    expect(countOtherSuperAdmins(users, "user_1", [])).toBe(0)
  })
})
