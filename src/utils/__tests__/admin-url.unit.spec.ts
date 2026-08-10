import { adminLink, inviteAcceptUrl, staffPasswordResetUrl } from "../admin-url"

describe("adminLink", () => {
  it("builds a path with no query when there are no params", () => {
    expect(adminLink("https://admin.example.com", "/inventory")).toBe(
      "https://admin.example.com/inventory"
    )
  })

  it("accepts a path with or without its leading slash", () => {
    expect(adminLink("https://admin.example.com", "inventory")).toBe(
      "https://admin.example.com/inventory"
    )
  })

  it("encodes params", () => {
    expect(
      adminLink("https://admin.example.com", "/x", { a: "b c", d: "e/f" })
    ).toBe("https://admin.example.com/x?a=b+c&d=e%2Ff")
  })

  // ⚠ The branch that decides whether a staff email is sent at all. Callers
  // MUST skip on null — never fall back to MEDUSA_BACKEND_URL or FRONTEND_URL.
  it("returns null when ADMIN_URL is unset, blank or whitespace", () => {
    expect(adminLink(undefined, "/x")).toBeNull()
    expect(adminLink(null, "/x")).toBeNull()
    expect(adminLink("", "/x")).toBeNull()
    expect(adminLink("   ", "/x")).toBeNull()
  })
})

describe("staffPasswordResetUrl", () => {
  it("points at the portal's /reset-password screen", () => {
    expect(
      staffPasswordResetUrl("https://admin.packaginggeneral.com", "tok_123")
    ).toBe("https://admin.packaginggeneral.com/reset-password?token=tok_123")
  })

  // ⚠ The storefront's equivalent link carries &email=; this one must not.
  // The token's entity_id IS the address, so it never belongs in the URL.
  it("carries the token and NOTHING else — no email parameter", () => {
    const url = staffPasswordResetUrl("https://admin.example.com", "tok_123")
    expect(url).not.toContain("email")
    expect(new URL(url!).searchParams.size).toBe(1)
  })

  it("returns null with no ADMIN_URL or no token", () => {
    expect(staffPasswordResetUrl(undefined, "tok_123")).toBeNull()
    expect(staffPasswordResetUrl("https://admin.example.com", "")).toBeNull()
  })
})

describe("inviteAcceptUrl", () => {
  it("points at the admin portal's /invite screen, not Medusa's /app", () => {
    expect(inviteAcceptUrl("https://admin.packaginggeneral.com", "tok_123")).toBe(
      "https://admin.packaginggeneral.com/invite?token=tok_123"
    )
  })

  it("tolerates a trailing slash on ADMIN_URL", () => {
    expect(inviteAcceptUrl("https://admin.example.com///", "tok_123")).toBe(
      "https://admin.example.com/invite?token=tok_123"
    )
  })

  it("percent-encodes the token so a JWT's separators survive the query string", () => {
    const jwt = "header.payload+with/chars=.signature"
    const url = inviteAcceptUrl("https://admin.example.com", jwt)
    expect(url).toBe(
      `https://admin.example.com/invite?token=${encodeURIComponent(jwt)}`
    )
    expect(url).toContain("%2B")
    expect(url).toContain("%2F")
  })

  // ⚠ These are the branch that decides whether an invitation is sent at all.
  // The caller must SKIP the send on null — never fall back to a backend URL.
  it("returns null when ADMIN_URL is unset", () => {
    expect(inviteAcceptUrl(undefined, "tok_123")).toBeNull()
    expect(inviteAcceptUrl(null, "tok_123")).toBeNull()
  })

  it("returns null when ADMIN_URL is blank or whitespace", () => {
    expect(inviteAcceptUrl("", "tok_123")).toBeNull()
    expect(inviteAcceptUrl("   ", "tok_123")).toBeNull()
  })

  it("returns null when there is no token, rather than a linkable bare URL", () => {
    expect(inviteAcceptUrl("https://admin.example.com", "")).toBeNull()
  })
})
