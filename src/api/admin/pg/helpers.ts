import type { AuthenticatedMedusaRequest } from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { parseSuperAdminEmails, resolveRole, type PortalRole } from "./roles"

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

/**
 * Resolve the acting admin's portal role — the actor id/name plus its
 * email+metadata-derived role. Shared by every route that gates a write on
 * `roleAtLeast(role, "super-admin")` (the role-change and invite routes) so
 * the actor→role lookup lives in exactly one place instead of being
 * duplicated per route.
 */
export async function resolveActorRole(
  req: AuthenticatedMedusaRequest
): Promise<{ actor: { id: string | null; name: string }; role: PortalRole }> {
  const actor = await resolveActor(req)

  const query = req.scope.resolve(ContainerRegistrationKeys.QUERY)
  const { data: actorUsers } = await query.graph({
    entity: "user",
    filters: { id: actor.id ?? "" },
    fields: ["id", "email", "metadata"],
  })
  const actorUser = actorUsers?.[0]
  const superAdminEmails = parseSuperAdminEmails(process.env.SUPER_ADMIN_EMAILS)
  const role = resolveRole(
    actorUser?.email ?? null,
    (actorUser?.metadata as Record<string, unknown> | null) ?? null,
    superAdminEmails
  )

  return { actor, role }
}
