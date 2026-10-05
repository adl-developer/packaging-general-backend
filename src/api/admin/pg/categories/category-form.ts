/**
 * Pure validation + mapping for the admin portal's Categories screen
 * (`/admin/pg/categories`). Same role as `../products/product-form.ts`: the
 * routes are I/O around this module, and this module is unit-tested.
 *
 * The storefront renders these categories directly (browse cards, category
 * pages), so two rules here are customer-facing:
 *  - `icon` is a KEY from `CATEGORY_ICONS`, not free text — the storefront
 *    maps keys to its lucide icons and an unknown key would render nothing.
 *  - `orderedCategories` is the display order everywhere (admin list, browse
 *    cards). Rank ties fall back to the canonical catalog order because the
 *    imported categories all carry rank 0 — alphabetical would silently
 *    reshuffle the homepage.
 */

import { isAllowedMediaUrl, mediaOrigin } from "../products/product-form"

export const CATEGORY_ICONS = [
  "package",
  "box",
  "layers",
  "scissors",
  "utensils",
  "tag",
] as const

export type CategoryIcon = (typeof CATEGORY_ICONS)[number]

const NAME_MAX = 80
const DESCRIPTION_MAX = 500

/** The pre-admin-portal storefront card order (`storefront/src/lib/categories.ts`
 *  as of 2026-08-14). Only consulted to break rank TIES — one deliberate
 *  reorder in the portal renumbers every rank distinctly and this stops
 *  mattering. Mirrored by the storefront's fallback module; keep in step. */
const KNOWN_HANDLE_ORDER = [
  "rsc-cartons",
  "die-cut-boxes",
  "food-packaging",
  "packaging-accessories",
]

export type CategoryFormPayload = {
  name: string
  description?: string
  /** Key from CATEGORY_ICONS; anything else is a validation error. */
  icon?: string
  /**
   * Card photo (2026-10-05) — stored as `metadata.image`, rendered as the
   * banner on the storefront's browse cards. A URL on the store's own media
   * domain (the portal uploads it, already compressed to WebP), `null`/""
   * to remove it, or OMITTED to leave the stored one alone (an older portal
   * that doesn't send the field must not wipe it).
   */
  image?: string | null
  /** Maps to Medusa's `is_active` — false hides the category from the store API. */
  visible?: boolean
}

const IMAGE_URL_MAX = 2048

export type FieldError = { field: string; message: string }

export function validateCategoryForm(form: CategoryFormPayload): FieldError[] {
  const errors: FieldError[] = []
  const push = (field: string, message: string) => errors.push({ field, message })

  const name = form.name?.trim() ?? ""
  if (!name) push("name", "Category name is required.")
  else if (name.length > NAME_MAX)
    push("name", `Category name must be ${NAME_MAX} characters or fewer.`)

  if ((form.description ?? "").length > DESCRIPTION_MAX)
    push(
      "description",
      `Description must be ${DESCRIPTION_MAX} characters or fewer.`
    )

  if (
    form.icon !== undefined &&
    !CATEGORY_ICONS.includes(form.icon as CategoryIcon)
  )
    push("icon", "Pick an icon from the list.")

  const imageError = categoryImageError(form.image)
  if (imageError) push("image", imageError)

  return errors
}

/**
 * The storefront renders this URL on every browse card (and Next's image
 * optimizer fetches it), so it must be an http(s) URL on our own media
 * domain — never a `javascript:`/`data:` URL or someone else's host. Same
 * origin rule as product images (`isAllowedMediaUrl`), including its
 * posture when R2_PUBLIC_URL is unset (scheme still checked, origin not).
 */
function categoryImageError(image: unknown): string | null {
  if (image === undefined || image === null || image === "") return null
  if (typeof image !== "string") return "The category image must be a URL."
  if (image.length > IMAGE_URL_MAX) return "The category image URL is too long."

  let url: URL
  try {
    url = new URL(image)
  } catch {
    return "The category image must be a valid URL."
  }
  if (url.protocol !== "https:" && url.protocol !== "http:")
    return "The category image must be an http(s) URL."

  const origin = mediaOrigin()
  if (origin && !isAllowedMediaUrl(image, origin))
    return "The category image must be uploaded through the portal."
  return null
}

/**
 * The metadata object to write, or undefined when the form changes neither
 * `icon` nor `image`. Spreads over the STORED metadata (replacing it
 * wholesale would strip keys this form doesn't own — same rule as the product
 * update route). A removed image is written as "" because a shallow merge
 * can't delete a key; every reader treats "" as no image.
 */
export function categoryMetadata(
  stored: Record<string, unknown> | null | undefined,
  form: CategoryFormPayload
): Record<string, unknown> | undefined {
  const touchesIcon = Boolean(form.icon)
  const touchesImage = form.image !== undefined
  if (!touchesIcon && !touchesImage) return undefined
  return {
    ...(stored ?? {}),
    ...(touchesIcon ? { icon: form.icon } : {}),
    ...(touchesImage ? { image: form.image?.trim() || "" } : {}),
  }
}

/**
 * Case-insensitive, trimmed duplicate check. Products are matched to their
 * category BY NAME at save time (`products/route.ts`), so two categories
 * differing only in case would make that match ambiguous.
 */
export function duplicateNameError(
  name: string,
  existing: { id: string; name: string }[],
  selfId?: string
): FieldError | null {
  const needle = name.trim().toLowerCase()
  const clash = existing.find(
    (c) => c.id !== selfId && c.name.trim().toLowerCase() === needle
  )
  return clash
    ? {
        field: "name",
        message: `A category named "${clash.name}" already exists.`,
      }
    : null
}

type OrderableCategory = {
  id: string
  name: string
  handle: string
  rank: number
}

/** Display order: rank, then canonical catalog order, then name. */
export function orderedCategories<T extends OrderableCategory>(rows: T[]): T[] {
  const knownIndex = (handle: string) => {
    const i = KNOWN_HANDLE_ORDER.indexOf(handle)
    return i === -1 ? KNOWN_HANDLE_ORDER.length : i
  }
  return [...rows].sort(
    (a, b) =>
      a.rank - b.rank ||
      knownIndex(a.handle) - knownIndex(b.handle) ||
      a.name.localeCompare(b.name)
  )
}

/**
 * Plan an up/down move as a full renumber to 0..n-1 with the target swapped.
 * Renumbering (rather than swapping two ranks) is what makes the move correct
 * when ranks are tied — the imported categories are ALL rank 0, and swapping
 * two zeros would change nothing. Returns only the rows whose stored rank
 * differs from the final one; null when the move is impossible (edge or
 * unknown id).
 */
export function planMove(
  rows: OrderableCategory[],
  id: string,
  direction: "up" | "down"
): { id: string; rank: number }[] | null {
  const ordered = orderedCategories(rows)
  const index = ordered.findIndex((c) => c.id === id)
  if (index === -1) return null
  const target = direction === "up" ? index - 1 : index + 1
  if (target < 0 || target >= ordered.length) return null

  const next = [...ordered]
  ;[next[index], next[target]] = [next[target], next[index]]

  return next
    .map((c, rank) => ({ id: c.id, storedRank: c.rank, rank }))
    .filter((c) => c.storedRank !== c.rank)
    .map(({ id: cid, rank }) => ({ id: cid, rank }))
}

/** Non-null while the category still has products — deleting then would
 *  strand them as Uncategorized, invisible to the storefront's browse. */
export function deleteBlockedReason(productCount: number): string | null {
  if (productCount === 0) return null
  const noun = productCount === 1 ? "1 product" : `${productCount} products`
  return `This category still has ${noun}. Move or delete them first. Deleting the category would leave them uncategorized and hidden from the storefront.`
}

export type AdminCategory = {
  id: string
  name: string
  handle: string
  description: string
  icon: CategoryIcon | null
  /** Card photo URL, or null when the category has none. */
  image: string | null
  visible: boolean
  rank: number
  productCount: number
  publishedCount: number
}

type RawCategory = {
  id: string
  name: string
  handle: string
  description?: string | null
  is_active?: boolean | null
  rank?: number | null
  metadata?: Record<string, unknown> | null
  products?: { id: string; status?: string | null }[] | null
}

export function toAdminCategory(raw: RawCategory): AdminCategory {
  const storedIcon = raw.metadata?.icon
  const icon = CATEGORY_ICONS.includes(storedIcon as CategoryIcon)
    ? (storedIcon as CategoryIcon)
    : null
  const storedImage = raw.metadata?.image
  const products = raw.products ?? []
  return {
    id: raw.id,
    name: raw.name,
    handle: raw.handle,
    description: raw.description ?? "",
    icon,
    image: typeof storedImage === "string" && storedImage ? storedImage : null,
    visible: raw.is_active ?? false,
    rank: raw.rank ?? 0,
    productCount: products.length,
    publishedCount: products.filter((p) => p.status === "published").length,
  }
}
