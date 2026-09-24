import type {
  MedusaNextFunction,
  MedusaRequest,
  MedusaResponse,
  MiddlewareRoute,
} from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"

/**
 * ⚠⚠ Medusa's `POST /admin/stores/:id` REPLACES `store.metadata` wholesale.
 *
 * Medusa 2.15's store module saves through `upsertWithReplace`, which skips
 * the `mergeMetadata` step every other module's update runs. A body carrying
 * `{ metadata: { promo_banner_live, promo_banner_message } }` (exactly what
 * the admin portal's banner save sends) therefore wiped every other key on
 * the store: the business location (courier + pickup phones), the platform
 * fee, the delivery quote + area config, legal docs, hours, About. On prod the
 * 2026-09-23 01:17 banner save left the platform fee at 0 until 09-24 16:47,
 * and orders #32 to #36 went through without it.
 *
 * This middleware reads the stored metadata and spreads the incoming keys on
 * top, so the route behaves as a merge for EVERY caller (our banner, Medusa's
 * own /app dashboard, scripts). Our `/admin/pg/settings/*` routes don't come
 * through here; they already spread the stored object themselves.
 *
 * It patches BOTH `req.body` and `req.validatedBody` so it is correct whether
 * Medusa's `validateAndTransformBody` runs before or after it (the handler
 * reads `validatedBody`). `""` stays a value, not a delete: the banner clears
 * its message by writing `""`, and every reader treats `""` as empty.
 *
 * A failed read goes to `next(err)`: saving blind is the very bug this fixes.
 */

type LoadMetadata = (
  req: MedusaRequest,
  storeId: string
) => Promise<Record<string, unknown> | null>

const loadStoreMetadata: LoadMetadata = async (req, storeId) => {
  const query = req.scope.resolve(ContainerRegistrationKeys.QUERY)
  const { data } = await query.graph({
    entity: "store",
    fields: ["id", "metadata"],
    filters: { id: storeId },
  })
  return (data[0]?.metadata as Record<string, unknown> | null) ?? null
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v)
}

export function mergeStoreMetadataBeforeUpdate(
  load: LoadMetadata = loadStoreMetadata
) {
  return async function mergeStoreMetadata(
    req: MedusaRequest,
    _res: MedusaResponse,
    next: MedusaNextFunction
  ) {
    const body = req.body as Record<string, unknown> | undefined
    // Absent → nothing to protect. null → a deliberate full clear; leave it.
    if (!body || !isPlainObject(body.metadata)) return next()

    let stored: Record<string, unknown> | null
    try {
      stored = await load(req, req.params.id)
    } catch (err) {
      return next(err)
    }

    const merged = { ...(stored ?? {}), ...body.metadata }
    body.metadata = merged
    const validated = (req as { validatedBody?: Record<string, unknown> })
      .validatedBody
    if (validated && isPlainObject(validated.metadata)) {
      validated.metadata = { ...merged }
    }
    next()
  }
}

export const mergeStoreMetadataMiddlewares: MiddlewareRoute[] = [
  {
    matcher: "/admin/stores/:id",
    method: ["POST"],
    middlewares: [mergeStoreMetadataBeforeUpdate()],
  },
]
