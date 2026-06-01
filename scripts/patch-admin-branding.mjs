/**
 * Re-applies Packaging General branding to the compiled Medusa admin.
 *
 * The admin login/invite heading ("Welcome to Medusa") ships inside the
 * pre-compiled @medusajs/dashboard package and has no official override. This
 * runs as a `postinstall` hook so the rename survives every `npm ci`
 * (local dev AND the Render/Docker production build).
 *
 * Idempotent: if the phrase isn't present (already patched, or a dashboard
 * version that changed the wording), it simply no-ops. Never fails the install.
 */
import { readdirSync, readFileSync, writeFileSync, existsSync, statSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const FROM = "Welcome to Medusa"
const TO = "Welcome to Packaging General"
const EXTS = [".mjs", ".js", ".json"]

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const distDir = join(root, "node_modules", "@medusajs", "dashboard", "dist")

function walk(dir) {
  const out = []
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    const s = statSync(p)
    if (s.isDirectory()) out.push(...walk(p))
    else if (EXTS.some((e) => name.endsWith(e))) out.push(p)
  }
  return out
}

try {
  if (!existsSync(distDir)) {
    console.log("[admin-branding] @medusajs/dashboard not found — skipping.")
    process.exit(0)
  }
  let patched = 0
  for (const file of walk(distDir)) {
    const src = readFileSync(file, "utf8")
    if (!src.includes(FROM)) continue
    writeFileSync(file, src.split(FROM).join(TO))
    patched++
  }
  console.log(`[admin-branding] patched ${patched} file(s) → "${TO}".`)
} catch (err) {
  // Never break the install over branding.
  console.warn(`[admin-branding] skipped: ${err?.message || err}`)
  process.exit(0)
}
