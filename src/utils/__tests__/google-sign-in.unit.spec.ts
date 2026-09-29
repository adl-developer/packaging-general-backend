import { googleProfileOf, planGoogleSignIn } from "../google-sign-in"

const google = (meta: Record<string, unknown>, app: Record<string, unknown> = {}) => ({
  app_metadata: app,
  provider_identities: [{ provider: "google", user_metadata: meta }],
})

describe("googleProfileOf", () => {
  it("reads and lower-cases the email and the given/family names", () => {
    expect(
      googleProfileOf(google({ email: " Ama@Shop.GH ", given_name: "Ama", family_name: "Mensah" }))
    ).toEqual({ email: "ama@shop.gh", firstName: "Ama", lastName: "Mensah" })
  })

  it("falls back to splitting the full name", () => {
    expect(googleProfileOf(google({ email: "k@x.gh", name: "Kwame Osei Bonsu" }))).toEqual({
      email: "k@x.gh",
      firstName: "Kwame",
      lastName: "Osei Bonsu",
    })
  })

  it("is null without a google identity or a usable email", () => {
    expect(googleProfileOf({ provider_identities: [{ provider: "emailpass", user_metadata: { email: "a@b.c" } }] })).toBeNull()
    expect(googleProfileOf(google({ email: "" }))).toBeNull()
    expect(googleProfileOf(google({ email: "not-an-email" }))).toBeNull()
    expect(googleProfileOf(null)).toBeNull()
  })
})

describe("planGoogleSignIn", () => {
  it("refuses an identity with no google provider", () => {
    expect(
      planGoogleSignIn({ provider_identities: [{ provider: "emailpass" }] }, null)
    ).toEqual({ action: "not_google" })
  })

  it("returns the attached customer on later sign-ins, before any lookup matters", () => {
    expect(
      planGoogleSignIn(google({ email: "a@b.gh" }, { customer_id: "cus_1" }), {
        id: "cus_other",
        metadata: { email_verified: false },
      })
    ).toEqual({ action: "existing", customerId: "cus_1" })
  })

  it("refuses an attached account whose email is unconfirmed", () => {
    expect(
      planGoogleSignIn(google({ email: "a@b.gh" }, { customer_id: "cus_1" }), null, {
        id: "cus_1",
        metadata: { email_verified: false },
      })
    ).toEqual({ action: "unverified_account" })
  })

  it("refuses when google gave no email", () => {
    expect(planGoogleSignIn(google({}), null)).toEqual({ action: "no_email" })
  })

  it("creates an account when none has the email", () => {
    expect(planGoogleSignIn(google({ email: "a@b.gh", given_name: "A" }), null)).toEqual({
      action: "create",
      profile: { email: "a@b.gh", firstName: "A", lastName: null },
    })
  })

  it("links to a verified account", () => {
    expect(
      planGoogleSignIn(google({ email: "a@b.gh" }), { id: "cus_1", metadata: { email_verified: true } })
    ).toEqual({ action: "link", customerId: "cus_1" })
  })

  it("links to a grandfathered account (no verification flag)", () => {
    expect(planGoogleSignIn(google({ email: "a@b.gh" }), { id: "cus_1", metadata: null })).toEqual({
      action: "link",
      customerId: "cus_1",
    })
  })

  it("never links to an account whose email was never confirmed", () => {
    expect(
      planGoogleSignIn(google({ email: "a@b.gh" }), { id: "cus_1", metadata: { email_verified: false } })
    ).toEqual({ action: "unverified_account" })
  })
})
