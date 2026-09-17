/**
 * One person, one row.
 *
 * Medusa keeps SEPARATE customer records for the same email address: a guest
 * checkout creates a `has_account: false` placeholder, and registering with
 * that email creates a second, `has_account: true` record — the placeholder is
 * never merged or removed (`findOrCreateCustomersStep` looks up guests by
 * `email + has_account: false`, so it is reused by every later signed-out
 * checkout too). Order adoption on verify / claim moves the ORDERS across, but
 * the empty guest row stays, and the admin Customers screen showed the same
 * person twice: "Rachael Tee · Registered · 1 order" and "rachtm+… · Guest ·
 * 0 orders" (2026-09-17).
 *
 * This folds every record sharing an email (case-insensitive, trimmed) into
 * one row. The registered record is the identity — its id is what the detail
 * dialog opens — and the guest siblings only contribute what it lacks: order
 * counts are SUMMED (an order placed signed-out after registering lands on the
 * guest record), and name / phone / company fall back to a sibling's value
 * when the primary's is empty. Rows with no email cannot be matched and are
 * left alone.
 *
 * Pure: the list route feeds it the scanned rows and the per-id order counts.
 */
export type FoldableCustomer = {
  id: string
  email?: string | null
  first_name?: string | null
  last_name?: string | null
  phone?: string | null
  company_name?: string | null
  has_account?: boolean | null
}

export type FoldedCustomerRow = {
  id: string
  name: string
  email: string | null
  phone: string | null
  company: string | null
  has_account: boolean
  orders: number
  /** Every customer record folded into this row, primary first. Length 1 when
   *  nothing was folded. */
  customer_ids: string[]
}

export function normalizeEmail(email: string | null | undefined): string | null {
  const e = (email ?? "").trim().toLowerCase()
  return e || null
}

function firstNonEmpty(values: (string | null | undefined)[]): string | null {
  for (const v of values) {
    if (typeof v === "string" && v.trim()) return v
  }
  return null
}

/**
 * Fold `customers` (in the order they should appear) by email.
 *
 * Group order = position of the group's FIRST member in the input, so a list
 * scanned newest-first stays newest-first. Within a group the primary is the
 * first `has_account` record, else the first record.
 */
export function foldCustomersByEmail(
  customers: FoldableCustomer[],
  orderCounts: ReadonlyMap<string, number>
): FoldedCustomerRow[] {
  const groups = new Map<string, FoldableCustomer[]>()
  const order: string[] = []

  for (const c of customers) {
    // No email → its own group, keyed by id so it can never merge.
    const key = normalizeEmail(c.email) ?? `id:${c.id}`
    const group = groups.get(key)
    if (group) {
      group.push(c)
    } else {
      groups.set(key, [c])
      order.push(key)
    }
  }

  return order.map((key) => {
    const group = groups.get(key)!
    const primary = group.find((c) => Boolean(c.has_account)) ?? group[0]
    const others = group.filter((c) => c !== primary)
    const all = [primary, ...others]

    const firstName = firstNonEmpty(all.map((c) => c.first_name))
    const lastName = firstNonEmpty(all.map((c) => c.last_name))
    const email = firstNonEmpty(all.map((c) => c.email))
    const name =
      [firstName, lastName].filter(Boolean).join(" ") ||
      email ||
      "Unnamed customer"

    return {
      id: primary.id,
      name,
      email,
      phone: firstNonEmpty(all.map((c) => c.phone)),
      company: firstNonEmpty(all.map((c) => c.company_name)),
      has_account: all.some((c) => Boolean(c.has_account)),
      orders: all.reduce((sum, c) => sum + (orderCounts.get(c.id) ?? 0), 0),
      customer_ids: all.map((c) => c.id),
    }
  })
}
