import type {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { createInvitesWorkflow } from "@medusajs/medusa/core-flows"
import { z } from "zod"
import { resolveActor } from "../../helpers"
import {
  PORTAL_ROLES,
  parseSuperAdminEmails,
  resolveRole,
  roleAtLeast,
} from "../../roles"

const bodySchema = z.object({
  email: z.string().trim().email(),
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
  const actor = await resolveActor(req)

  const { data: actorUsers } = await query.graph({
    entity: "user",
    filters: { id: actor.id ?? "" },
    fields: ["id", "email", "metadata"],
  })
  const actorUser = actorUsers?.[0]
  const superAdminEmails = parseSuperAdminEmails(process.env.SUPER_ADMIN_EMAILS)
  const actorRole = resolveRole(
    actorUser?.email ?? null,
    (actorUser?.metadata as Record<string, unknown> | null) ?? null,
    superAdminEmails
  )

  if (!roleAtLeast(actorRole, "super-admin")) {
    res.status(403).json({ message: "Only a super admin can invite users." })
    return
  }

  // Friendly duplicate checks up front — the invite table's unique index on
  // email (`invite.js`'s model definition) would otherwise surface as a raw
  // Postgres constraint error instead of an actionable message.
  const [{ data: existingUsers }, { data: existingInvites }] = await Promise.all([
    query.graph({
      entity: "user",
      filters: { email },
      fields: ["id"],
    }),
    query.graph({
      entity: "invite",
      filters: { email },
      fields: ["id", "accepted"],
    }),
  ])
  if (existingUsers.length > 0) {
    res.status(409).json({ message: "A user with this email already exists." })
    return
  }
  if (existingInvites.some((i) => i.accepted !== true)) {
    res.status(409).json({ message: "An invite for this email is already pending." })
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
