/**
 * Plain-English refusals for a new product whose web address (handle) or
 * SKUs are already taken (2026-10-06).
 *
 * Medusa's unique indexes catch both anyway, but their wording ("Product with
 * handle: rsc-cartons-copy, already exists.") reached the operator raw. The
 * portal's Duplicate button makes a clash an everyday event: duplicating the
 * same product twice gives the same "(Copy)" name and "-COPY" SKUs.
 *
 * ⚠ Kept SHORT: the portal shows a backend message only up to 200 characters
 * (`MAX_DETAIL_LENGTH` in admin `lib/medusa-admin.ts`), else a generic one.
 * So at most two SKUs are named.
 *
 * Pure so it is unit-testable; the create route does the two lookups.
 */
const SKUS_NAMED = 2

export function createClashMessage(input: {
  /** Title of the product already holding the handle, or null if it's free. */
  handleOwnerTitle: string | null
  /** Submitted SKUs that another variant already uses. */
  takenSkus: string[]
}): string | null {
  const parts: string[] = []
  if (input.handleOwnerTitle !== null) {
    const owner =
      input.handleOwnerTitle.length > 60
        ? `${input.handleOwnerTitle.slice(0, 57)}...`
        : input.handleOwnerTitle
    parts.push(`A product named "${owner}" already exists. Change the name.`)
  }
  const skus = [...new Set(input.takenSkus)]
  if (skus.length === 1) {
    parts.push(`SKU ${skus[0]} is already in use. Change it.`)
  } else if (skus.length > 1) {
    const named = skus.slice(0, SKUS_NAMED).join(", ")
    const more = skus.length - SKUS_NAMED
    parts.push(
      `SKUs ${named}${more > 0 ? ` and ${more} more` : ""} are already in use. Change them.`
    )
  }
  return parts.length ? parts.join(" ") : null
}
