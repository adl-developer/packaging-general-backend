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

  const { data: users, metadata: userMeta } = await query.graph({
    entity: "user",
    fields: ["id", "first_name", "last_name", "email", "metadata", "created_at"],
    pagination: { skip: 0, take: SCAN_CAP, order: { created_at: "DESC" } },
  })

  // Filtered to `accepted: false` IN THE QUERY (not client-side after a
  // scan of all invites) — this makes `inviteMeta.count` the true total of
  // PENDING invites, decoupled from the cap, so `invites_truncated` can't
  // be thrown off by old accepted invites crowding a newest-N scan.
  const { data: invites, metadata: inviteMeta } = await query.graph({
    entity: "invite",
    fields: ["id", "email", "metadata", "expires_at", "created_at"],
    filters: { accepted: false },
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
      // The parts as well as the joined form: the edit dialog has to prefill
      // two fields, and splitting `name` back apart guesses wrong on anyone
      // with a two-word first name or no surname.
      first_name: u.first_name ?? null,
      last_name: u.last_name ?? null,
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

  const inviteRows = invites.map((i) => {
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
      // Surfaced so the portal can mark an invite that has lapsed. Without
      // it, an expired invite is indistinguishable from a live one and staff
      // wait on somebody whose link stopped working. ⚠ `invite.token` is
      // NEVER included here — it is a credential; only the invitation email
      // may carry it.
      expires_at: i.expires_at ?? null,
    }
  })

  const totalUsers = userMeta?.count ?? users.length
  const totalInvites = inviteMeta?.count ?? invites.length

  res.json({
    users: userRows,
    invites: inviteRows,
    total_users: totalUsers,
    // Older accounts/invites would silently vanish off the roster past the
    // cap with no signal — on a screen whose whole purpose is auditing who
    // has access, that's the one failure mode that can't be allowed to be
    // silent. The two lists truncate independently (there is no reason the
    // user count and the pending-invite count would hit the cap together).
    users_truncated: totalUsers > SCAN_CAP,
    total_invites: totalInvites,
    invites_truncated: totalInvites > SCAN_CAP,
  })
}
