import { existsSync, readFileSync } from "fs"
import path from "path"
import type { ExecArgs } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import {
  updateStoresWorkflow,
  uploadFilesWorkflow,
} from "@medusajs/medusa/core-flows"
import {
  ABOUT_KEY,
  aboutMediaOrigin,
  readAbout,
  withFounderPhoto,
} from "../api/admin/pg/settings/about"
import {
  STOREFRONT_CACHE_TAGS,
  notifyStorefrontRevalidate,
} from "../utils/storefront-revalidate"

/**
 * One-off: move the storefront's built-in founder photo
 * (`storefront/public/about/founder.jpg`) into R2 and store its URL as the
 * About page's `founder.photo_url`, so the admin's Settings → About Us card
 * shows the real photo (instead of "Built-in photo") and can replace it.
 *
 * Run (this is YOUR command per backend/CLAUDE.md — I don't run it):
 *   npx medusa exec ./src/scripts/seed-founder-photo.ts            # preview
 *   npx medusa exec ./src/scripts/seed-founder-photo.ts -- apply   # write
 *
 * Or from the RENDER SHELL, where no storefront checkout exists — fetch the
 * deployed storefront's copy instead (same bytes, served publicly):
 *   npx medusa exec ./src/scripts/seed-founder-photo.ts -- apply url=https://app.packaginggeneral.com/about/founder.jpg
 *
 * Flags (leading dashes optional):
 *   apply          actually upload and write. WITHOUT IT THIS IS A PREVIEW.
 *   force          replace a photo that is already stored on the media origin
 *   file=<path>    source image (default ../storefront/public/about/founder.jpg)
 *   url=<https>    fetch the source image instead of reading a file
 *
 * ⚠ Preview is the DEFAULT and writing is opt-in, and flags are read from raw
 * `process.argv` as well as `args` — `medusa exec` has swallowed a flag before
 * and turned a "dry run" into a live write (see backfill-product-images.ts).
 *
 * ⚠ The source image lives in the storefront repo, which isn't checked out on
 * the backend host — locally the file default works, on Render use `url=`.
 * It writes to whatever `DATABASE_URL` and `R2_*` point at; the target host is
 * logged up front — read it.
 *
 * Text edits an admin has already saved are KEPT (`withFounderPhoto` merges
 * into the stored content); only the photo URL changes. The storefront's own
 * static fallback stays as it is — it is only ever shown when the backend is
 * unreachable.
 */

const MIME_BY_EXT: Record<string, string> = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
  ".avif": "image/avif",
}

export default async function seedFounderPhoto({ container, args }: ExecArgs) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  const query = container.resolve(ContainerRegistrationKeys.QUERY)

  const flags = [...args, ...process.argv.slice(2)].map((a) =>
    a.replace(/^-+/, "")
  )
  const dryRun = !flags.includes("apply")
  const force = flags.includes("force")
  const fileArg = flags.find((a) => a.startsWith("file="))?.slice("file=".length)
  const urlArg = flags.find((a) => a.startsWith("url="))?.slice("url=".length)

  const log = (message: string) =>
    logger.info(`[seed-founder-photo]${dryRun ? " (PREVIEW)" : ""} ${message}`)

  let target = "unknown database"
  try {
    const db = new URL(process.env.DATABASE_URL ?? "")
    target = `${db.host}${db.pathname}` // host + db name only, never the password
  } catch {
    /* log line, not a gate */
  }
  log(
    dryRun
      ? `PREVIEW ONLY — nothing will be uploaded or written. Target would be ${target}. Re-run with \`-- apply\` to write.`
      : `APPLYING — uploading to R2 and writing to ${target}.`
  )

  const mediaOrigin = aboutMediaOrigin()
  if (!mediaOrigin) {
    throw new Error(
      "[seed-founder-photo] R2_PUBLIC_URL is not set — the stored URL would fail the About page's media-origin rule."
    )
  }

  // Two sources: a local file (default — the storefront checkout next door)
  // or `url=` for the Render shell, where no storefront checkout exists but
  // the deployed storefront serves the same file publicly.
  let source: string
  let bytes: Buffer
  if (urlArg) {
    let parsed: URL
    try {
      parsed = new URL(urlArg)
    } catch {
      throw new Error(`[seed-founder-photo] url= is not a valid URL: ${urlArg}`)
    }
    if (parsed.protocol !== "https:") {
      throw new Error(`[seed-founder-photo] url= must be https: ${urlArg}`)
    }
    const res = await fetch(parsed)
    if (!res.ok) {
      throw new Error(`[seed-founder-photo] ${urlArg} answered ${res.status}`)
    }
    const type = (res.headers.get("content-type") ?? "").split(";")[0].trim()
    if (!Object.values(MIME_BY_EXT).includes(type)) {
      throw new Error(
        `[seed-founder-photo] ${urlArg} is ${type || "an unknown type"}, not an image`
      )
    }
    bytes = Buffer.from(await res.arrayBuffer())
    source = parsed.pathname
  } else {
    source = path.resolve(
      fileArg ||
        path.join(process.cwd(), "..", "storefront", "public", "about", "founder.jpg")
    )
    if (!existsSync(source)) {
      throw new Error(
        `[seed-founder-photo] source image not found: ${source}\n` +
          `Pass file=<path> where the storefront repo is checked out, or ` +
          `url=https://<storefront>/about/founder.jpg to fetch the deployed copy ` +
          `(the only option in the Render shell).`
      )
    }
    bytes = readFileSync(source)
  }
  const ext = path.extname(source).toLowerCase()
  const mimeType = MIME_BY_EXT[ext]
  if (!mimeType) {
    throw new Error(`[seed-founder-photo] unsupported image type: ${ext || "(none)"}`)
  }
  if (!bytes.length) {
    throw new Error(`[seed-founder-photo] ${urlArg ?? source} is empty`)
  }
  log(`source ${urlArg ?? source} (${(bytes.length / 1024).toFixed(0)} KB, ${mimeType})`)

  const { data: stores } = await query.graph({
    entity: "store",
    fields: ["id", "metadata"],
  })
  const store = stores[0] as
    | { id: string; metadata: Record<string, unknown> | null }
    | undefined
  if (!store) {
    throw new Error("[seed-founder-photo] no store is configured — nothing to write to.")
  }

  const current = readAbout(store.metadata)
  const existing = current.founder.photo_url
  if (existing) {
    const onOrigin = existing.startsWith(`${mediaOrigin}/`)
    if (onOrigin && !force) {
      log(`skip — a founder photo is already stored on the media origin: ${existing}`)
      log("Re-run with `force` to replace it.")
      return
    }
    log(
      onOrigin
        ? `replacing the stored photo (force): ${existing}`
        : `⚠ the stored photo is NOT on ${mediaOrigin} (${existing}) — it will be replaced`
    )
  } else {
    log(
      current.customized
        ? "About text has admin edits (kept); founder photo is the built-in one — will be set"
        : "About content is the default; founder photo is the built-in one — will be set"
    )
  }

  if (dryRun) {
    log("STOPPING — preview only, nothing uploaded and nothing written.")
    log("To seed: npx medusa exec ./src/scripts/seed-founder-photo.ts -- apply")
    return
  }

  // Same workflow the admin's own uploader goes through, so a normal `file`
  // record exists and the key carries the provider's ULID.
  const { result: uploaded } = await uploadFilesWorkflow(container).run({
    input: {
      files: [
        {
          filename: path.basename(source),
          mimeType,
          content: bytes.toString("base64"),
          access: "public" as const,
        },
      ],
    },
  })
  const url = uploaded[0]?.url
  if (!url || !url.startsWith(`${mediaOrigin}/`)) {
    throw new Error(
      `[seed-founder-photo] upload returned an unexpected URL: ${url ?? "(none)"} — nothing written.`
    )
  }
  log(`uploaded → ${url}`)

  // Spread the existing metadata explicitly, same as the settings routes —
  // the platform fee and legal docs live in this same object.
  await updateStoresWorkflow(container).run({
    input: {
      selector: { id: store.id },
      update: {
        metadata: {
          ...(store.metadata ?? {}),
          [ABOUT_KEY]: withFounderPhoto(store.metadata, url),
        },
      },
    },
  })
  log(`wrote ${ABOUT_KEY}.founder.photo_url on store ${store.id}`)

  await notifyStorefrontRevalidate([STOREFRONT_CACHE_TAGS.siteContent])
  log("done — the admin's About card now shows this photo; /about serves it within a minute.")
}
