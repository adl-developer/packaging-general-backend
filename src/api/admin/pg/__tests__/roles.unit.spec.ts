import {
  parseSuperAdminEmails,
  resolveRole,
  roleAtLeast,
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
