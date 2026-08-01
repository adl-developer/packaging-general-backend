import type {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { parseSuperAdminEmails, resolveRole } from "../roles"

/**
 * Medusa has no role column, so a portal role is metadata on the user (and
 * on the invite, so a pending invite already carries the role it will
 * grant). The list is role-resolved here rather than in the portal so both
 * sides can never disagree about what a blank metadata value means.
 */

// Staff/invite counts are small; this is a defensive ceiling, not a UI
// concern — see `customers/route.ts` for the same reasoning at 10x the size.
const SCAN_CAP = 500

export async function GET(
  req: AuthenticatedMedusaRequest,
  res: MedusaResponse
) {
  const query = req.scope.resolve(ContainerRegistrationKeys.QUERY)
  const superAdminEmails = parseSuperAdminEmails(process.env.SUPER_ADMIN_EMAILS)

  const { data: users } = await query.graph({
    entity: "user",
    fields: ["id", "first_name", "last_name", "email", "metadata", "created_at"],
    pagination: { skip: 0, take: SCAN_CAP, order: { created_at: "DESC" } },
  })

  const { data: invites } = await query.graph({
    entity: "invite",
    fields: ["id", "email", "metadata", "accepted", "expires_at", "created_at"],
    pagination: { skip: 0, take: SCAN_CAP, order: { created_at: "DESC" } },
  })

  const userRows = users.map((u) => {
    const name =
      [u.first_name, u.last_name].filter(Boolean).join(" ") ||
      u.email ||
      "Unnamed user"
    return {
      id: u.id,
      name,
      email: u.email ?? null,
      role: resolveRole(
        u.email ?? null,
        (u.metadata as Record<string, unknown> | null) ?? null,
        superAdminEmails
      ),
      status: "active" as const,
      joined_at: u.created_at,
    }
  })

  const inviteRows = invites
    .filter((i) => i.accepted !== true)
    .map((i) => {
      const metadata = (i.metadata as Record<string, unknown> | null) ?? null
      return {
        id: i.id,
        email: i.email,
        // Deliberately no email/super-admin-bootstrap promotion for invites
        // — `email: null` routes resolveRole straight to metadata.role with
        // the same validity/fallback rules used for real users, so a blank
        // or corrupted invite role can't silently disagree with the portal.
        role: resolveRole(null, metadata, []),
        status: "pending" as const,
        joined_at: i.created_at,
      }
    })

  res.json({ users: userRows, invites: inviteRows })
}
