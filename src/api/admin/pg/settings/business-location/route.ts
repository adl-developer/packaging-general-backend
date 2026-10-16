import type {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { updateStoresWorkflow } from "@medusajs/medusa/core-flows"
import { resolveActorRole } from "../../helpers"
import { roleAtLeast } from "../../roles"
import {
  BUSINESS_LOCATION_KEY,
  businessLocationSchema,
  readBusinessLocation,
} from "../business-location"
import { syncYangoShippingOptionDataSafely } from "../../../../../utils/yango-option-sync"
import {
  STOREFRONT_CACHE_TAGS,
  notifyStorefrontRevalidate,
} from "../../../../../utils/storefront-revalidate"

/** See `../business-location.ts` for what this is and why it exists. */

async function loadStore(req: AuthenticatedMedusaRequest) {
  const query = req.scope.resolve(ContainerRegistrationKeys.QUERY)
  const {
    data: [store],
  } = await query.graph({ entity: "store", fields: ["id", "metadata"] })
  return store as { id: string; metadata: Record<string, unknown> | null }
}

export async function GET(
  req: AuthenticatedMedusaRequest,
  res: MedusaResponse
) {
  const store = await loadStore(req)
  res.json(readBusinessLocation(store?.metadata))
}

export async function POST(
  req: AuthenticatedMedusaRequest,
  res: MedusaResponse
) {
  // Same gate as the other settings writes: configuration, not daily ops.
  const { role } = await resolveActorRole(req)
  if (!roleAtLeast(role, "admin")) {
    res.status(403).json({
      message: "Changing the business location requires an admin role.",
    })
    return
  }

  const parsed = businessLocationSchema.safeParse(req.body)
  if (!parsed.success) {
    res
      .status(400)
      .json({ message: parsed.error.issues[0]?.message ?? "Invalid location." })
    return
  }

  const store = await loadStore(req)
  await updateStoresWorkflow(req.scope).run({
    input: {
      selector: { id: store.id },
      update: {
        metadata: {
          ...((store.metadata as Record<string, unknown> | null) ?? {}),
          [BUSINESS_LOCATION_KEY]: parsed.data,
        },
      },
    },
  })

  // The checkout provider reads the warehouse pin off the Yango shipping
  // option's data — keep it in step with what was just saved.
  await syncYangoShippingOptionDataSafely(req.scope)

  // The storefront's cached site content carries this phone + address (the
  // "Orders paused" contact strip). Never throws, never blocks the save.
  await notifyStorefrontRevalidate([STOREFRONT_CACHE_TAGS.siteContent])

  res.json({ location: parsed.data, source: "settings" })
}
