/**
 * One person, one row on the admin Customers screen.
 *
 * Why (2026-09-17): Medusa keeps a guest-checkout placeholder record beside
 * the registered record for the same email, so the screen listed
 * "Rachael Tee · Registered · 1" AND "rachtm+septee@gmail.com · Guest · 0".
 */
import { foldCustomersByEmail, normalizeEmail } from "../fold"

const registered = {
  id: "cus_reg",
  email: "rachtm+septee@gmail.com",
  first_name: "Rachael",
  last_name: "Tee",
  phone: null,
  company_name: "Test RTM Co.",
  has_account: true,
}
const guest = {
  id: "cus_guest",
  email: "RachTM+septee@gmail.com ",
  first_name: null,
  last_name: null,
  phone: "+233534529665",
  company_name: null,
  has_account: false,
}
const other = {
  id: "cus_other",
  email: "ama@example.com",
  first_name: "Ama",
  last_name: "Mensah",
  phone: null,
  company_name: null,
  has_account: false,
}

describe("normalizeEmail", () => {
  it("trims and lower-cases; empty → null", () => {
    expect(normalizeEmail("  A@B.com ")).toBe("a@b.com")
    expect(normalizeEmail("")).toBeNull()
    expect(normalizeEmail(null)).toBeNull()
  })
})

describe("foldCustomersByEmail", () => {
  it("folds the guest placeholder into the registered record (case/space-insensitive)", () => {
    const counts = new Map([
      ["cus_reg", 1],
      ["cus_guest", 2],
    ])
    const rows = foldCustomersByEmail([registered, guest, other], counts)

    expect(rows).toHaveLength(2)
    expect(rows[0]).toEqual({
      id: "cus_reg",
      name: "Rachael Tee",
      email: "rachtm+septee@gmail.com",
      // The registered record had no phone — the guest's fills it in.
      phone: "+233534529665",
      company: "Test RTM Co.",
      has_account: true,
      // Orders on BOTH records count: a signed-out checkout after
      // registering lands on the placeholder.
      orders: 3,
      customer_ids: ["cus_reg", "cus_guest"],
    })
    expect(rows[1]).toMatchObject({ id: "cus_other", orders: 0, customer_ids: ["cus_other"] })
  })

  it("makes the registered record the identity even when the guest was scanned first", () => {
    const rows = foldCustomersByEmail([guest, registered], new Map())
    expect(rows).toHaveLength(1)
    expect(rows[0].id).toBe("cus_reg")
    expect(rows[0].has_account).toBe(true)
    // Group position follows the FIRST member seen, so newest-first stays.
    const withOther = foldCustomersByEmail([other, guest, registered], new Map())
    expect(withOther.map((r) => r.id)).toEqual(["cus_other", "cus_reg"])
  })

  it("keeps a guest-only email as one Guest row named after the email", () => {
    const rows = foldCustomersByEmail([guest], new Map([["cus_guest", 1]]))
    expect(rows).toEqual([
      {
        id: "cus_guest",
        name: "RachTM+septee@gmail.com ",
        email: "RachTM+septee@gmail.com ",
        phone: "+233534529665",
        company: null,
        has_account: false,
        orders: 1,
        customer_ids: ["cus_guest"],
      },
    ])
  })

  it("never folds records without an email", () => {
    const a = { id: "cus_a", email: null, first_name: "A", has_account: false }
    const b = { id: "cus_b", email: "", first_name: "B", has_account: false }
    const rows = foldCustomersByEmail([a, b], new Map())
    expect(rows.map((r) => r.id)).toEqual(["cus_a", "cus_b"])
    expect(rows[0].name).toBe("A")
  })
})
