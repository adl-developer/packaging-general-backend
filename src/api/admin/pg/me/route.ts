import type {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { parseSuperAdminEmails, resolveRole } from "../roles"

/**
 * The signed-in admin user plus their RESOLVED portal role.
 *
 * The portal needs the resolved role (metadata + SUPER_ADMIN_EMAILS bootstrap),
 * which Medusa's own user endpoints do not compute — hence a custom route.
 */
export async function GET(
  req: AuthenticatedMedusaRequest,
  res: MedusaResponse
) {
  const actorId = req.auth_context?.actor_id
  if (!actorId) {
    res.status(401).json({ message: "Not authenticated" })
    return
  }

  const query = req.scope.resolve(ContainerRegistrationKeys.QUERY)
  const { data: users } = await query.graph({
    entity: "user",
    filters: { id: actorId },
    fields: ["id", "first_name", "last_name", "email", "metadata"],
  })
  const user = users?.[0]
  if (!user) {
    res.status(401).json({ message: "Not authenticated" })
    return
  }

  const role = resolveRole(
    user.email ?? null,
    (user.metadata as Record<string, unknown> | null) ?? null,
    parseSuperAdminEmails(process.env.SUPER_ADMIN_EMAILS)
  )

  res.json({
    id: user.id,
    name:
      [user.first_name, user.last_name].filter(Boolean).join(" ") ||
      user.email ||
      "Admin",
    email: user.email ?? null,
    role,
  })
}
