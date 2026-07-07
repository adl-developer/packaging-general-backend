import type { AuthenticatedMedusaRequest } from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"

/**
 * Resolve the acting admin user (id + display name) from the request's auth
 * context, for attribution on claim/stage/note activity events.
 */
export async function resolveActor(
  req: AuthenticatedMedusaRequest
): Promise<{ id: string | null; name: string }> {
  const actorId = req.auth_context?.actor_id || null
  if (!actorId) {
    return { id: null, name: "Admin" }
  }

  const query = req.scope.resolve(ContainerRegistrationKeys.QUERY)
  const { data: users } = await query.graph({
    entity: "user",
    filters: { id: actorId },
    fields: ["id", "first_name", "last_name", "email"],
  })
  const user = users?.[0]
  const name =
    [user?.first_name, user?.last_name].filter(Boolean).join(" ") ||
    user?.email ||
    "Admin"

  return { id: actorId, name }
}
