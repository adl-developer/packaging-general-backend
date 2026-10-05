import { isArchived } from "../../../../utils/archive"

/**
 * The admin portal's Archived subtab (2026-10-05): every archived product,
 * plus archived variants of products that are still active. An archived
 * variant of an archived product is listed only under its product —
 * unarchiving the product is what brings it back into view.
 */

type Meta = Record<string, unknown> | null | undefined

export type RawArchiveVariant = {
  id: string
  sku?: string | null
  title?: string | null
  metadata?: Meta
  options?: { value?: string | null; option?: { title?: string | null } | null }[] | null
}

export type RawArchiveProduct = {
  id: string
  title?: string | null
  thumbnail?: string | null
  metadata?: Meta
  variants?: RawArchiveVariant[] | null
}

export type ArchivedProductRow = {
  id: string
  title: string
  thumbnail: string | null
  archivedAt: string | null
  archivedBy: string | null
  variantCount: number
}

export type ArchivedVariantRow = {
  id: string
  productId: string
  productTitle: string
  thumbnail: string | null
  /** The option values ("10\" / White"), else the variant title. */
  label: string
  sku: string | null
  archivedAt: string | null
  archivedBy: string | null
}

const str = (v: unknown): string | null =>
  typeof v === "string" && v ? v : null

const newestFirst = (a: { archivedAt: string | null }, b: { archivedAt: string | null }) =>
  (b.archivedAt ?? "").localeCompare(a.archivedAt ?? "")

export function buildArchiveList(products: RawArchiveProduct[]): {
  products: ArchivedProductRow[]
  variants: ArchivedVariantRow[]
} {
  const productRows: ArchivedProductRow[] = []
  const variantRows: ArchivedVariantRow[] = []

  for (const p of products) {
    const title = p.title ?? "Untitled product"
    if (isArchived(p.metadata)) {
      productRows.push({
        id: p.id,
        title,
        thumbnail: p.thumbnail ?? null,
        archivedAt: str(p.metadata?.pg_archived_at),
        archivedBy: str(p.metadata?.pg_archived_by),
        variantCount: p.variants?.length ?? 0,
      })
      continue
    }
    for (const v of p.variants ?? []) {
      if (!isArchived(v.metadata)) continue
      const values = (v.options ?? [])
        .map((o) => o.value?.trim())
        .filter((x): x is string => Boolean(x))
      variantRows.push({
        id: v.id,
        productId: p.id,
        productTitle: title,
        thumbnail: p.thumbnail ?? null,
        label: values.length ? values.join(" / ") : v.title ?? v.sku ?? v.id,
        sku: v.sku ?? null,
        archivedAt: str(v.metadata?.pg_archived_at),
        archivedBy: str(v.metadata?.pg_archived_by),
      })
    }
  }

  return {
    products: productRows.sort(newestFirst),
    variants: variantRows.sort(newestFirst),
  }
}
