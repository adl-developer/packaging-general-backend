import type {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { createInvitesWorkflow } from "@medusajs/medusa/core-flows"
import { z } from "zod"
import { resolveActorRole } from "../../helpers"
import { PORTAL_ROLES, roleAtLeast } from "../../roles"
import { resolveInviteConflict } from "./invite-conflict"

// Normalized to lowercase here (and only here) so the value used for the
// duplicate check, the conflict decision, and the created invite is always
// the same string — `New@x.com` and `new@x.com` must not be treated as two
// different emails by either this route or the DB's unique index.
const bodySchema = z.object({
  email: z.string().trim().toLowerCase().email(),
  role: z.enum(PORTAL_ROLES),
})

/**
 * Invite a new portal user.
 *
 * The role is written into `invite.metadata.role` at creation time — not
 * assigned later at signup — so the invite already carries the role it will
 * grant the moment it exists (see `users/route.ts`'s resolution comment).
 *
 * Confirmed against source (not assumed): `createInvitesWorkflow` is exported
 * from `@medusajs/core-flows/dist/invite/workflows/create-invites.js` (the
 * brief's suggested name was correct — there is no matching workflow under
 * `user/workflows/`, only under `invite/workflows/`). Its step ultimately
 * calls `UserModuleService.createInvites`, which generates the invite's
 * `token` and `expires_at` internally — this route never touches either.
 */
export async function POST(
  req: AuthenticatedMedusaRequest,
  res: MedusaResponse
) {
  const parsed = bodySchema.safeParse(req.body)
  if (!parsed.success) {
    res.status(400).json({
      message: `A valid email and a role (one of: ${PORTAL_ROLES.join(", ")}) are required.`,
    })
    return
  }
  const { email, role } = parsed.data

  const query = req.scope.resolve(ContainerRegistrationKeys.QUERY)
  const { role: actorRole } = await resolveActorRole(req)

  if (!roleAtLeast(actorRole, "super-admin")) {
    res.status(403).json({ message: "Only a super admin can invite users." })
    return
  }

  // Friendly duplicate/conflict checks up front — the invite table's
  // unique index on email (`invite.js`'s model definition, scoped only by
  // `deleted_at IS NULL`, NOT by `accepted`) would otherwise surface as a
  // raw Postgres constraint error for ANY existing invite row, accepted or
  // not. `existingInvites[0]` is the one live (non-soft-deleted) row for
  // this email, if any — the unique index guarantees there is at most one.
  const [{ data: existingUsers }, { data: existingInvites }] = await Promise.all([
    query.graph({
      entity: "user",
      filters: { email },
      fields: ["id"],
    }),
    query.graph({
      entity: "invite",
      filters: { email },
      fields: ["id", "accepted", "expires_at"],
    }),
  ])
  if (existingUsers.length > 0) {
    res.status(409).json({ message: "A user with this email already exists." })
    return
  }

  const conflict = resolveInviteConflict(existingInvites[0] ?? null, new Date())
  if (!conflict.ok) {
    res.status(409).json({ message: conflict.reason })
    return
  }

  const { result: invites } = await createInvitesWorkflow(req.scope).run({
    input: { invites: [{ email, metadata: { role } }] },
  })
  const invite = invites[0]

  // ⚠ `token` is a credential — anyone holding it can create an admin
  // account. It is deliberately never included in this response.
  res.status(201).json({
    id: invite.id,
    email: invite.email,
    role,
    status: "pending",
    joined_at: invite.created_at,
  })
}
