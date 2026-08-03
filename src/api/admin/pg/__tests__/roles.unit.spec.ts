import {
  countOtherSuperAdmins,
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

describe("wouldRemoveLastSuperAdmin", () => {
  it("blocks demoting the last metadata super-admin (the mutual-demotion race)", () => {
    expect(wouldRemoveLastSuperAdmin(true, "admin", 0)).toBe(true)
  })

  it("allows demoting a super-admin when another metadata super-admin remains", () => {
    expect(wouldRemoveLastSuperAdmin(true, "admin", 1)).toBe(false)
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
    // The whole reason this helper exists rather than reusing the role
    // route's metadata-only check: deleting an env-listed super admin is
    // NOT recoverable the way demoting one is.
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
