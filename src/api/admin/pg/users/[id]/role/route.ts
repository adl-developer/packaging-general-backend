import type {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { z } from "zod"
import { resolveActorRole } from "../../../helpers"
import {
  PORTAL_ROLES,
  isSelfDemotion,
  resolveRole,
  roleAtLeast,
  wouldRemoveLastSuperAdmin,
} from "../../../roles"

const bodySchema = z.object({ role: z.enum(PORTAL_ROLES) })

// Defensive ceiling for the "how many OTHER metadata super-admins remain"
// scan below — staff counts are small; see `users/route.ts`'s SCAN_CAP for
// the same reasoning.
const STAFF_SCAN_CAP = 500

/**
 * Change a user's portal role.
 *
 * PATCH, not POST: the framework's route loader (`@medusajs/framework/http`)
 * accepts any of GET/POST/PUT/PATCH/DELETE/OPTIONS/HEAD as a named export —
 * confirmed both from `HTTP_METHODS` in its `types.d.ts` and from two PATCH
 * routes already live in this codebase
 * (`inventory/[variantId]/threshold/route.ts`,
 * `inventory/product/[productId]/threshold/route.ts`). PATCH is the correct
 * verb for a partial update of one field on an existing resource.
 *
 * ⚠ Medusa's mergeMetadata PRESERVES keys absent from the merge object and
 * removes a key only when its value is exactly "". So an explicit role string
 * is always written here — never a `delete`, which is a silent no-op. Same
 * trap that made clearing an inventory threshold appear to work and do nothing.
 */
export async function PATCH(
  req: AuthenticatedMedusaRequest,
  res: MedusaResponse
) {
  const parsed = bodySchema.safeParse(req.body)
  if (!parsed.success) {
    res.status(400).json({
      message: `role must be one of: ${PORTAL_ROLES.join(", ")}`,
    })
    return
  }
  const { role: nextRole } = parsed.data

  const query = req.scope.resolve(ContainerRegistrationKeys.QUERY)
  const { actor, role: actorRole } = await resolveActorRole(req)

  if (!roleAtLeast(actorRole, "super-admin")) {
    res.status(403).json({ message: "Only a super admin can change roles." })
    return
  }

  // Without this the last super admin can demote themselves and lock everyone
  // out of role management, with no way back except editing the database.
  if (isSelfDemotion(actor.id, req.params.id, nextRole)) {
    res.status(400).json({
      message: "You cannot remove your own super-admin role.",
    })
    return
  }

  // A change AWAY from super-admin needs to know whether it would zero out
  // the metadata super-admin pool — `isSelfDemotion` only catches demoting
  // YOURSELF; this also catches demoting a DIFFERENT super-admin who happens
  // to be the last one (including the mutual-demotion race — see
  // `wouldRemoveLastSuperAdmin`'s doc comment in roles.ts). Skipped entirely
  // for promotions/no-ops (nextRole === "super-admin"), so the extra scan
  // only runs on an actual attempted demotion.
  if (nextRole !== "super-admin") {
    const { data: targetUsers } = await query.graph({
      entity: "user",
      filters: { id: req.params.id },
      fields: ["id", "metadata"],
    })
    const targetUser = targetUsers?.[0]
    const targetIsSuperAdmin =
      resolveRole(
        null,
        (targetUser?.metadata as Record<string, unknown> | null) ?? null,
        []
      ) === "super-admin"

    if (targetIsSuperAdmin) {
      const { data: allUsers } = await query.graph({
        entity: "user",
        fields: ["id", "metadata"],
        pagination: { skip: 0, take: STAFF_SCAN_CAP },
      })
      const otherSuperAdminCount = allUsers.filter(
        (u) =>
          u.id !== req.params.id &&
          resolveRole(
            null,
            (u.metadata as Record<string, unknown> | null) ?? null,
            []
          ) === "super-admin"
      ).length

      if (
        wouldRemoveLastSuperAdmin(targetIsSuperAdmin, nextRole, otherSuperAdminCount)
      ) {
        res.status(400).json({
          message:
            "This is the last super-admin — changing this role would leave none. Promote another user to super-admin first.",
        })
        return
      }
    }
  }

  const userModule = req.scope.resolve(Modules.USER)
  await userModule.updateUsers({
    id: req.params.id,
    metadata: { role: nextRole },
  })

  res.json({ id: req.params.id, role: nextRole })
}
