// Yango API contract validation — STEP 1 of the go-live sequence.
//
// READ-ONLY by construction: this script only ever calls `tariffs` and
// `check-price`. Neither creates, books, or cancels anything. It exists to
// answer the questions the docs could not:
//
//   1. Does our token authenticate at all (and against which base URL)?
//   2. What delivery classes / vehicle sizes ACTUALLY exist in Accra?
//   3. Does our check-price payload shape get accepted (incl. the `due`
//      field the types.ts header flags as unverified)?
//   4. What units does the quote come back in (GHS vs pesewas — this
//      project has been burned by major/minor unit bugs twice)?
//
// Deliberately plain Node + fetch, no Medusa boot and no TS build: what is
// being validated is the RAW HTTP contract, and this must be runnable the
// moment a token exists with zero compile friction:
//
//   node src/scripts/yango-validate.mjs
//   node src/scripts/yango-validate.mjs --lat 5.6037 --lng -0.187 --to-lat 5.55 --to-lng -0.20
//
// Token comes from YANGO_OAUTH_TOKEN in the environment or backend/.env.
// Default coordinates: Accra centre → Kotoka area (both well inside the
// service area), overridable via flags.

import { readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const BASE = process.env.YANGO_BASE_URL || "https://b2b.delivery.yango.tech"

// ── env / args ──────────────────────────────────────────────────────────────

function loadDotEnvToken() {
  if (process.env.YANGO_OAUTH_TOKEN) return process.env.YANGO_OAUTH_TOKEN
  try {
    const envPath = join(dirname(fileURLToPath(import.meta.url)), "../../.env")
    const line = readFileSync(envPath, "utf8")
      .split(/\r?\n/)
      .find((l) => l.startsWith("YANGO_OAUTH_TOKEN="))
    return line?.slice("YANGO_OAUTH_TOKEN=".length).trim() || null
  } catch {
    return null
  }
}

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`)
  return i > -1 && process.argv[i + 1] ? Number(process.argv[i + 1]) : fallback
}

const TOKEN = loadDotEnvToken()
if (!TOKEN) {
  console.error(
    "✗ No YANGO_OAUTH_TOKEN in the environment or backend/.env — set it and rerun."
  )
  process.exit(1)
}

const from = { lat: arg("lat", 5.6037), lng: arg("lng", -0.187) }
const to = { lat: arg("to-lat", 5.6057), lng: arg("to-lng", -0.1681) }

// ── plumbing ────────────────────────────────────────────────────────────────

async function call(name, path, body) {
  const url = `${BASE}${path}`
  console.log(`\n━━ ${name} ━━ POST ${url}`)
  console.log("→", JSON.stringify(body))
  const started = Date.now()
  let res
  try {
    res = await fetch(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${TOKEN}`,
        "Content-Type": "application/json",
        "Accept-Language": "en",
      },
      body: JSON.stringify(body),
    })
  } catch (err) {
    console.error(`✗ network error after ${Date.now() - started}ms:`, err.message)
    return { ok: false, status: 0, json: null }
  }
  const text = await res.text()
  let json = null
  try {
    json = JSON.parse(text)
  } catch {
    /* leave raw */
  }
  console.log(`← HTTP ${res.status} in ${Date.now() - started}ms`)
  // Yango support asks for these to find a request in their logs — print on
  // every call so any run of this script can be quoted in a ticket verbatim.
  const trace = res.headers.get("x-yatraceid")
  const reqId = res.headers.get("x-yarequestid")
  if (trace || reqId)
    console.log(`  x-yatraceid: ${trace ?? "—"} · x-yarequestid: ${reqId ?? "—"}`)
  console.log(json ? JSON.stringify(json, null, 2) : text.slice(0, 2000))
  return { ok: res.ok, status: res.status, json }
}

// ── the two read-only probes ────────────────────────────────────────────────

// Yango uses [longitude, latitude] — lon FIRST (types.ts:481).
const tariffs = await call("TARIFFS (what exists in Accra)", "/b2b/cargo/integration/v2/tariffs", {
  start_point: [from.lng, from.lat],
})

// ⚠ FLAT shape — validated 2026-08-19. check-price rejects the nested
// claims/create shape with an opaque 400; it wants {id, coordinates,
// fullname} points and slim items. Coordinates are [lon, lat].
const due = new Date(Date.now() + 24 * 3600 * 1000).toISOString().replace(/\.\d{3}Z$/, "Z")
const price = await call("CHECK-PRICE (offer + units)", "/b2b/cargo/integration/v2/check-price", {
  items: [{ quantity: 10, weight: 0.5, size: { length: 0.3, width: 0.2, height: 0.2 } }],
  route_points: [
    { id: 1, coordinates: [from.lng, from.lat], fullname: "Accra central (validation)" },
    { id: 2, coordinates: [to.lng, to.lat], fullname: "Airport area, Accra (validation)" },
  ],
  requirements: { taxi_class: "courier" },
  due,
})

// ── verdict ─────────────────────────────────────────────────────────────────

console.log("\n════════ VERDICT ════════")
const fail = (msg) => console.log(`✗ ${msg}`)
const pass = (msg) => console.log(`✓ ${msg}`)

if (tariffs.status === 401 || price.status === 401) {
  fail("Token REJECTED (401) — wrong token, or the account isn't API-enabled yet.")
} else {
  pass("Token authenticates.")
}

if (tariffs.ok && tariffs.json?.available_tariffs) {
  const names = tariffs.json.available_tariffs.map((t) => t.name ?? t.title)
  pass(`Accra tariffs: ${names.join(", ") || "(see raw output)"}`)
  console.log(
    "  → The Delivery Setup dialog's class cards and vehicle list must match this."
  )
} else if (tariffs.ok) {
  pass("Tariffs endpoint answered — but in an unexpected shape; read the raw output above.")
} else {
  fail(`Tariffs call failed (HTTP ${tariffs.status}) — endpoint path or payload shape differs from the docs.`)
}

if (price.ok && price.json?.price != null) {
  // Currency is `currency_rules.code` on the live API (validated 2026-09-03).
  const cur = price.json.currency_rules?.code ?? price.json.currency ?? "?"
  pass(`Quote: ${price.json.price} ${cur}` +
    (price.json.eta != null ? ` · ~${Math.round(price.json.eta)} min` : "") +
    (price.json.distance_meters != null ? ` · ${(price.json.distance_meters / 1000).toFixed(1)} km` : ""))
  console.log(
    "  UNITS: confirmed MAJOR (2026-09-03: GHS 43.20 for an 18 km courier run)." +
      "\n    A number in the thousands here would mean the API changed to minor units."
  )
  pass("check-price accepted our payload shape, including `due`.")
} else if (
  price.status === 409 &&
  price.json?.code === "errors.suitable_offer_not_found"
) {
  fail(
    "Payload ACCEPTED but no offer generated (suitable_offer_not_found)." +
      "\n  Known state as of 2026-08-19: parsing, zoning and tariffs are all fine —" +
      "\n  this is the ACCOUNT side (offer engine / contract not active)." +
      "\n  → Ask Yango support why the corporate account returns no offers." +
      "\n  Rerun this script after they fix it; a ✓ quote here is the green light for booking."
  )
} else if (price.status === 400 && price.json) {
  fail("check-price REJECTED the payload (400) — the contract changed again; read the error above.")
} else if (!price.ok) {
  fail(`check-price failed (HTTP ${price.status}).`)
}

console.log(
  "\nNothing was created or booked. Next (step 2): wire Mark Scheduled → quote → confirm → claims/create + accept."
)
