import type {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { updateStoresWorkflow } from "@medusajs/medusa/core-flows"
import {
  STOREFRONT_CACHE_TAGS,
  notifyStorefrontRevalidate,
} from "../../../../../utils/storefront-revalidate"
import { emailBusinessHours } from "../../../../../modules/email/business-hours-source"
import { resolveActorRole } from "../../helpers"
import { roleAtLeast } from "../../roles"
import {
  BUSINESS_HOURS_KEY,
  LEGAL_METADATA_KEY,
  readBusinessHours,
  readLegalDoc,
  validateBusinessHours,
  validateLegalDoc,
  type BusinessHours,
  type LegalDoc,
} from "../site-content"
import {
  ABOUT_KEY,
  aboutMediaOrigin,
  normalizeAbout,
  readAbout,
  validateAbout,
  type AboutContent,
} from "../about"

/**
 * Site content — Settings → Terms & Conditions / Privacy Policy / Business
 * Hours in the admin portal.
 *
 * Everything here lives in **`store.metadata`** (the promo banner and platform
 * fee's no-migration home) and none of it is money — see `../site-content.ts`
 * for the rules, the defaults, and why legal documents come back prefilled
 * with the canonical text even before anyone has saved one.
 *
 * POST is PARTIAL on purpose: the screen has three independent save buttons
 * (Save Settings excluded — that's the platform route), so a body carries only
 * the section being saved and absence means "leave it alone". Same contract as
 * the platform route's optional `platform_fee`.
 */
export async function GET(
  req: AuthenticatedMedusaRequest,
  res: MedusaResponse
) {
  const query = req.scope.resolve(ContainerRegistrationKeys.QUERY)
  const { data: stores } = await query.graph({
    entity: "store",
    fields: ["id", "metadata"],
  })
  const metadata =
    (stores[0]?.metadata as Record<string, unknown> | null) ?? null

  res.json({
    terms: readLegalDoc(metadata, "terms"),
    privacy: readLegalDoc(metadata, "privacy"),
    business_hours: readBusinessHours(metadata),
    about: readAbout(metadata),
  })
}

type PostBody = {
  terms?: Partial<LegalDoc>
  privacy?: Partial<LegalDoc>
  business_hours?: BusinessHours
  about?: AboutContent
}

export async function POST(
  req: AuthenticatedMedusaRequest,
  res: MedusaResponse
) {
  const { role } = await resolveActorRole(req)
  if (!roleAtLeast(role, "admin")) {
    res
      .status(403)
      .json({ message: "Only an admin can change site content." })
    return
  }

  const body = (req.body ?? {}) as PostBody
  const update: Record<string, unknown> = {}

  for (const key of ["terms", "privacy"] as const) {
    const doc = body[key]
    if (doc === undefined) continue
    const errors = validateLegalDoc(doc)
    if (errors.length) {
      res.status(400).json({ message: errors[0].message, errors })
      return
    }
    update[LEGAL_METADATA_KEY[key]] = {
      effective_date: doc.effective_date,
      body: doc.body,
    }
  }

  if (body.business_hours !== undefined) {
    const errors = validateBusinessHours(body.business_hours)
    if (errors.length) {
      res.status(400).json({ message: errors[0].message, errors })
      return
    }
    update[BUSINESS_HOURS_KEY] = body.business_hours
  }

  if (body.about !== undefined) {
    // The founder-photo host rule fires on writes only — see validateAbout.
    const errors = validateAbout(body.about, { mediaOrigin: aboutMediaOrigin() })
    if (errors.length) {
      res.status(400).json({ message: errors[0].message, errors })
      return
    }
    update[ABOUT_KEY] = normalizeAbout(body.about)
  }

  if (Object.keys(update).length === 0) {
    res.status(400).json({ message: "Nothing to save." })
    return
  }

  const query = req.scope.resolve(ContainerRegistrationKeys.QUERY)
  const { data: stores } = await query.graph({
    entity: "store",
    fields: ["id", "metadata"],
  })
  const store = stores[0]
  if (!store) {
    res.status(503).json({
      message: "No store is configured, so site content has nowhere to be saved.",
    })
    return
  }

  // Spread the existing metadata explicitly, same as the platform route —
  // don't lean on merge behaviour for keys as load-bearing as the platform
  // fee sitting in this same object.
  await updateStoresWorkflow(req.scope).run({
    input: {
      selector: { id: store.id },
      update: {
        metadata: {
          ...((store.metadata as Record<string, unknown> | null) ?? {}),
          ...update,
        },
      },
    },
  })

  // Emails read the hours through a 60 s cache — the next one sent should
  // already show the week the admin just saved.
  if (body.business_hours !== undefined) {
    emailBusinessHours.prime(body.business_hours)
  }

  // The storefronts cache this content for an hour — tell them it changed so
  // the edit shows on the next load. Never throws, never blocks the save.
  await notifyStorefrontRevalidate([
    STOREFRONT_CACHE_TAGS.siteContent,
    STOREFRONT_CACHE_TAGS.promotions,
  ])

  // Re-read through the same readers the GET uses so the caller sees exactly
  // what will now be served, `customized` flags included.
  const { data: after } = await query.graph({
    entity: "store",
    fields: ["id", "metadata"],
  })
  const metadata =
    (after[0]?.metadata as Record<string, unknown> | null) ?? null
  res.json({
    terms: readLegalDoc(metadata, "terms"),
    privacy: readLegalDoc(metadata, "privacy"),
    business_hours: readBusinessHours(metadata),
    about: readAbout(metadata),
  })
}
