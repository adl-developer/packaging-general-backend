import { existsSync, readFileSync } from "fs"
import path from "path"
import type { ExecArgs } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import {
  updateProductsWorkflow,
  uploadFilesWorkflow,
} from "@medusajs/medusa/core-flows"

/**
 * One-off: move the storefront's static product photos into R2 and attach them
 * to the catalog, so images become admin-managed data instead of files baked
 * into the storefront bundle.
 *
 * Run (this is YOUR command per backend/CLAUDE.md — I don't run it):
 *   npx medusa exec ./src/scripts/backfill-product-images.ts            # preview
 *   npx medusa exec ./src/scripts/backfill-product-images.ts -- apply   # write
 *
 * Flags (leading dashes optional — `apply` and `--apply` are the same):
 *   apply              actually upload and write. WITHOUT IT THIS IS A PREVIEW.
 *   force              replace images on products that already have some
 *   only=a,b           restrict to these handles (use with `force` to redo one
 *                      product without re-uploading the whole catalogue)
 *   dir=<path>         source directory (default ../storefront/public/products)
 *
 * ⚠ Preview is the DEFAULT and writing is opt-in, deliberately — see the long
 * note at the flag-parsing site. Medusa's CLI has already eaten a flag once
 * and turned a "dry run" into a live backfill; this way that failure mode
 * costs you a no-op rather than an unintended write.
 *
 * ⚠ MUST RUN LOCALLY, NOT IN THE RENDER SHELL — the source images live in the
 * storefront repo, which isn't checked out on the backend host. It writes to
 * whatever `DATABASE_URL` and `R2_*` point at, so confirm which environment
 * your `.env` is aimed at before running without --dry-run.
 *
 * Idempotent: a product that already has images is skipped unless --force.
 * Re-running with --force uploads fresh objects and leaves the previous ones
 * in the bucket — they're orphaned, not overwritten, because every key carries
 * a ULID. Clean those up in the Cloudflare dashboard if it matters.
 */

/** handle → filenames, in display order.
 *
 *  ⚠ TRANSCRIBED from `storefront/src/lib/product-images.ts`'s PRODUCT_GALLERY.
 *  It can't be imported — separate repo — so if that manifest has changed
 *  since 2026-08-06, re-check it before running. The keys are the catalog
 *  handles from `catalog-data.ts`; the storefront reaches the same values
 *  through `slug: p.handle ?? p.id`.
 *
 *  A filename may appear under more than one handle. Each distinct file is
 *  uploaded ONCE and its URL shared, so a shared photo doesn't become two
 *  objects that later drift apart. */
const PRODUCT_GALLERY: Record<string, string[]> = {
  "rsc-carton": [
    "box-shipping-spec.jpg",
    "box-shipping-open.jpg",
    "box-shipping-angle.jpg",
  ],
  "archive-box": ["box-archive-closed.jpg", "box-archive-open.jpg"],
  "pizza-box": ["box-pizza-spec.jpg", "box-pizza-open.jpg"],
  "food-box": ["box-food-fit.jpg"],
  "packaging-tray": ["item-pulp-tray.jpg"],
  "vegetable-carton": ["item-veg-carton.png"],
  "yam-box": ["item-export-cartons.jpg"],
  "mango-box": ["item-tray-carton.jpg"],
  "packaging-tape": ["prod-accessories.jpg"],
  wrap: ["item-stretch-film.jpg", "item-bubble-wrap-roll.jpg"],
  "shredded-paper": ["item-shredded-paper.jpg"],
}

const MIME_BY_EXT: Record<string, string> = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
  ".avif": "image/avif",
}

export default async function backfillProductImages({
  container,
  args,
}: ExecArgs) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  const query = container.resolve(ContainerRegistrationKeys.QUERY)

  // ⚠⚠ FLAGS ARE READ FROM BOTH `args` AND RAW `process.argv`, AND THE WRITE
  // IS OPT-IN. Both of those are scars from 2026-08-06.
  //
  // `npx medusa exec ./…/backfill-product-images.ts -- --dry-run` performed a
  // REAL backfill: Medusa's CLI never forwarded the flag into `args` (its
  // yargs swallowed it as an option even after the bare `--`), `args` arrived
  // empty, `dryRun` computed false, and 16 objects went to R2 for real. It was
  // harmless that day because the target was local and the result was wanted
  // anyway — pointed at production it would have been a silent live write by
  // someone who believed they were previewing.
  //
  // So: `process.argv` is consulted too, because it carries the token whatever
  // the CLI decides to do with it; and writing now requires an explicit
  // `apply`, so ANY future flag-parsing breakage fails to a no-op instead of
  // to a mutation.
  const flags = [...args, ...process.argv.slice(2)].map((a) =>
    a.replace(/^-+/, ""),
  )
  const dryRun = !flags.includes("apply")
  const force = flags.includes("force")
  const dirArg = flags.find((a) => a.startsWith("dir="))?.slice("dir=".length)
  const only = (flags.find((a) => a.startsWith("only="))?.slice("only=".length) ?? "")
    .split(",")
    .map((h) => h.trim())
    .filter(Boolean)

  // Same env var the file provider serves URLs from, so "is this ours?" here
  // and the allowlist on /admin/pg/products can never disagree.
  const mediaOrigin = (() => {
    try {
      return new URL(process.env.R2_PUBLIC_URL ?? "").origin
    } catch {
      return ""
    }
  })()

  const sourceDir = path.resolve(
    dirArg || path.join(process.cwd(), "..", "storefront", "public", "products"),
  )
  const log = (message: string) =>
    logger.info(`[backfill-product-images]${dryRun ? " (PREVIEW)" : ""} ${message}`)

  // States the mode and the target up front, because the failure that made
  // `apply` opt-in was invisible in the log until you noticed a MISSING prefix.
  // An absent marker is not something anyone reads; a present one is.
  let target = "unknown database"
  try {
    const db = new URL(process.env.DATABASE_URL ?? "")
    target = `${db.host}${db.pathname}` // host + db name only, never the password
  } catch {
    /* leave as unknown — this is a log line, not a gate */
  }
  log(
    dryRun
      ? `PREVIEW ONLY — nothing will be uploaded or written. Target would be ${target}. Re-run with \`-- apply\` to write.`
      : `APPLYING — uploading to R2 and writing to ${target}.`,
  )

  if (!existsSync(sourceDir)) {
    throw new Error(
      `[backfill-product-images] source directory not found: ${sourceDir}\n` +
        `Pass --dir=<path> — this script must run where the storefront repo is checked out.`,
    )
  }
  log(`reading images from ${sourceDir}`)

  // ── Verify every file exists BEFORE uploading anything ───────────────────
  // A half-applied backfill is worse than none: some products would carry R2
  // URLs while others still fall back to static files, and the operator would
  // have to work out which. Fail the whole run instead.
  const handles = Object.keys(PRODUCT_GALLERY)
  const filenames = [...new Set(handles.flatMap((h) => PRODUCT_GALLERY[h]))]
  const missingFiles = filenames.filter(
    (name) => !existsSync(path.join(sourceDir, name)),
  )
  if (missingFiles.length) {
    throw new Error(
      `[backfill-product-images] missing from ${sourceDir}: ${missingFiles.join(", ")}`,
    )
  }
  const unknownTypes = filenames.filter(
    (name) => !MIME_BY_EXT[path.extname(name).toLowerCase()],
  )
  if (unknownTypes.length) {
    throw new Error(
      `[backfill-product-images] unsupported image type: ${unknownTypes.join(", ")}`,
    )
  }

  // ── Work out which products actually need it ─────────────────────────────
  const { data: products } = await query.graph({
    entity: "product",
    fields: ["id", "handle", "title", "thumbnail", "images.url"],
    filters: { handle: handles },
  })

  const byHandle = new Map(products.map((p) => [p.handle as string, p]))
  const absent = handles.filter((h) => !byHandle.has(h))
  if (absent.length) {
    // Not fatal — the rest still get their images. But it usually means the
    // catalog import hasn't run against this database.
    log(`⚠ no product found for: ${absent.join(", ")} — run import-catalog first?`)
  }

  // Whole-catalogue media health check, reported in BOTH modes and never acted
  // on. This is deliberately wider than the manifest: the `localhost:9000`
  // screenshot that broke production's packaging-tape could just as easily have
  // landed on a product this script has no opinion about, and nothing else in
  // the codebase would ever have mentioned it. Anything listed here is broken
  // for visitors AND unsaveable in the admin.
  if (mediaOrigin) {
    const { data: everyProduct } = await query.graph({
      entity: "product",
      fields: ["handle", "thumbnail", "images.url"],
      pagination: { take: 1000 },
    })
    const suspect = (everyProduct ?? []).flatMap((p) => {
      const urls = [
        ...(p.images ?? []).map((i: { url?: string | null }) => i.url ?? ""),
        p.thumbnail ?? "",
      ].filter(Boolean)
      return urls
        .filter((u: string) => !u.startsWith(`${mediaOrigin}/`))
        .map((u: string) => `${p.handle}: ${u}`)
    })
    if (suspect.length) {
      log(`⚠⚠ ${suspect.length} media URL(s) in this database are NOT on ${mediaOrigin}:`)
      for (const s of suspect.slice(0, 20)) log(`   ${s}`)
      if (suspect.length > 20) log(`   …and ${suspect.length - 20} more`)
    } else {
      log(`media check: every product image in this database is on ${mediaOrigin}`)
    }
  }

  // ⚠ "Has images" is NOT the same as "is done". On 2026-08-06 this skipped
  // production's `packaging-tape` because it already carried one image — which
  // turned out to be
  //   http://localhost:9000/static/…Screenshot 2026-07-25….png
  // a screenshot uploaded through the admin months earlier, while the backend
  // still used Medusa's default local-disk provider. Broken for every visitor,
  // and unsaveable in the admin now that /admin/pg/products enforces the media
  // origin. The skip line said "already has 1 image(s)" and read like success.
  // So an image that isn't on our own media origin is reported LOUDLY and, if
  // it can't be replaced in this run, named as an action.
  const stale: string[] = []
  const targets = handles
    .filter((h) => byHandle.has(h))
    .filter((h) => {
      if (only.length && !only.includes(h)) return false

      const urls = (byHandle.get(h)!.images ?? []).map(
        (i: { url?: string | null }) => i.url ?? "",
      )
      const offOrigin = urls.filter((u) => !mediaOrigin || !u.startsWith(`${mediaOrigin}/`))

      if (!urls.length) return true
      if (force) return true

      if (offOrigin.length) {
        stale.push(h)
        log(
          `⚠ ${h} has ${offOrigin.length} image(s) NOT on ${mediaOrigin || "the media origin"} — ` +
            `first is ${offOrigin[0]} — SKIPPED; re-run with \`force only=${h}\` to replace`,
        )
      } else {
        log(`skip ${h} — already has ${urls.length} image(s) on the media origin`)
      }
      return false
    })

  if (only.length) {
    const unknown = only.filter((h) => !PRODUCT_GALLERY[h])
    if (unknown.length) {
      throw new Error(
        `[backfill-product-images] \`only=\` names handles that aren't in the manifest: ${unknown.join(", ")}`,
      )
    }
  }

  if (stale.length) {
    log(
      `⚠⚠ ${stale.length} product(s) carry unusable media and were left alone: ${stale.join(", ")}`,
    )
  }

  if (!targets.length) {
    log("nothing to do")
    return
  }

  const needed = [...new Set(targets.flatMap((h) => PRODUCT_GALLERY[h]))]
  log(
    `${targets.length} product(s) to update, ${needed.length} file(s) to upload: ${targets.join(", ")}`,
  )

  if (dryRun) {
    log("STOPPING — preview only, nothing uploaded and nothing written.")
    log("To perform the backfill: npx medusa exec ./src/scripts/backfill-product-images.ts -- apply")
    return
  }

  // ── Upload, then attach ──────────────────────────────────────────────────
  // One workflow run for all files: the provider gives each its own ULID key,
  // and a partial failure here aborts before any product is touched.
  const { result: uploaded } = await uploadFilesWorkflow(container).run({
    input: {
      files: needed.map((name) => ({
        filename: name,
        mimeType: MIME_BY_EXT[path.extname(name).toLowerCase()],
        content: readFileSync(path.join(sourceDir, name)).toString("base64"),
        // "public" is what the admin's own uploader sends; it is what makes
        // these appear as normal catalogue media rather than protected files.
        access: "public" as const,
      })),
    },
  })

  if (uploaded.length !== needed.length) {
    throw new Error(
      `[backfill-product-images] expected ${needed.length} uploads, got ${uploaded.length}`,
    )
  }

  // The workflow preserves input order (`Promise.all` over the input array),
  // which is the only link back to the filename — the returned key has a ULID
  // appended and can't be matched by name alone. Order is verified rather than
  // trusted: if it ever changed, every product would silently get the wrong
  // photos, and nothing downstream would notice.
  const urlByFilename = new Map(
    needed.map((name, index) => {
      const { url } = uploaded[index]
      const stem = encodeURIComponent(path.parse(name).name)
      if (!url.includes(`/${stem}-`)) {
        throw new Error(
          `[backfill-product-images] upload order mismatch: expected "${name}" at index ${index}, got ${url}`,
        )
      }
      return [name, url]
    }),
  )
  for (const [name, url] of urlByFilename) log(`uploaded ${name} → ${url}`)

  await updateProductsWorkflow(container).run({
    input: {
      products: targets.map((handle) => {
        const urls = PRODUCT_GALLERY[handle].map((n) => urlByFilename.get(n)!)
        return {
          id: byHandle.get(handle)!.id as string,
          images: urls.map((url) => ({ url })),
          // First image is the cover, matching the storefront's existing
          // fallback (`getProductImages(...)[0]`) so nothing visibly moves.
          thumbnail: urls[0],
        }
      }),
    },
  })

  for (const handle of targets) {
    log(`${handle} ← ${PRODUCT_GALLERY[handle].length} image(s)`)
  }
  log(`done — ${targets.length} product(s) updated`)
  log(
    "storefront needs no deploy: product-card and product-customizer already " +
      "prefer Medusa media and fall back to the static files only when it's absent",
  )
}
