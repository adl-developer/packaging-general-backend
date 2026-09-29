/**
 * Every active admin-portal user's email — the audience for staff alerts
 * (low stock, new orders).
 *
 * Deliberately NOT filtered by portal role (user decision 2026-09-29 for the
 * new-order alert, matching the stock-alert job before it): Order Managers are
 * the people who act on both, and an invited teammate starts receiving alerts
 * without anyone remembering to opt them in.
 *
 * Kept out of `src/subscribers/` and `src/jobs/` (both Medusa RESOURCE dirs)
 * so the stock-alert job and the order subscriber can share it.
 */

import {
  parseSuperAdminEmails,
  resolveRole,
  roleAtLeast,
} from "../api/admin/pg/roles"

type GraphQuery = { graph: (cfg: Record<string, unknown>) => Promise<{ data: unknown[] }> }

export type AdminUserRow = { email?: string | null; deleted_at?: string | Date | null }

/** Pure half: drop deleted/emailless users, de-duplicate case-insensitively. */
export function adminEmailsFrom(users: AdminUserRow[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const u of users) {
    const email = u.email?.trim()
    if (!email || u.deleted_at) continue
    const key = email.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(email)
  }
  return out
}

export async function activeAdminEmails(query: GraphQuery): Promise<string[]> {
  const { data: users } = await query.graph({
    entity: "user",
    fields: ["id", "email", "deleted_at"],
  })
  return adminEmailsFrom(users as AdminUserRow[])
}

export type RoledUserRow = AdminUserRow & { metadata?: Record<string, unknown> | null }

/**
 * Pure half of `adminAndSuperAdminEmails`: active users whose EFFECTIVE role
 * (metadata or the SUPER_ADMIN_EMAILS bootstrap) is Admin or above. Order
 * Managers are left out on purpose — restock requests are a stock/purchasing
 * decision (user, 2026-09-29: "all super admins and admins").
 */
export function adminRoleEmailsFrom(
  users: RoledUserRow[],
  superAdminEmails: string[]
): string[] {
  return adminEmailsFrom(
    users.filter((u) =>
      roleAtLeast(
        resolveRole(u.email ?? null, (u.metadata ?? null) as Record<string, unknown> | null, superAdminEmails),
        "admin"
      )
    )
  )
}

export async function adminAndSuperAdminEmails(query: GraphQuery): Promise<string[]> {
  const { data: users } = await query.graph({
    entity: "user",
    fields: ["id", "email", "deleted_at", "metadata"],
  })
  return adminRoleEmailsFrom(
    users as RoledUserRow[],
    parseSuperAdminEmails(process.env.SUPER_ADMIN_EMAILS)
  )
}
