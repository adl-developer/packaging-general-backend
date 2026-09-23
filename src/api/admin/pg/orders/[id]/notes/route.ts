import type {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { z } from "zod"
import { ORDER_OPS_MODULE } from "../../../../../../modules/order-ops"
import type OrderOpsModuleService from "../../../../../../modules/order-ops/service"
import { resolveActor } from "../../../helpers"

/** Also enforced client-side (`order-detail-dialog.tsx`'s Textarea maxLength)
 *  so a long note is stopped at the keyboard rather than at submit. */
export const NOTE_MAX_LENGTH = 2000

const bodySchema = z.object({
  note: z.string().trim().min(1).max(NOTE_MAX_LENGTH),
})

/** Append a free-text note to the order's activity timeline. */
export async function POST(
  req: AuthenticatedMedusaRequest,
  res: MedusaResponse
) {
  const parsed = bodySchema.safeParse(req.body)
  if (!parsed.success) {
    // "Empty" and "too long" are opposite mistakes — one message covering
    // both told an operator who wrote 2,500 characters that the field was
    // required, which reads as if their text never arrived.
    const raw = (req.body as { note?: unknown } | null)?.note
    const tooLong =
      typeof raw === "string" && raw.trim().length > NOTE_MAX_LENGTH
    res.status(400).json({
      message: tooLong
        ? `This note is ${raw.trim().length.toLocaleString()} characters, but the limit is ${NOTE_MAX_LENGTH.toLocaleString()}. Shorten it and try again.`
        : "A note is required. Enter some text before saving.",
    })
    return
  }

  const orderOps = req.scope.resolve<OrderOpsModuleService>(ORDER_OPS_MODULE)
  const actor = await resolveActor(req)

  // Make sure the assignment row exists so the order shows up in stage counts.
  await orderOps.ensureAssignment(req.params.id)

  const activity = await orderOps.createOrderActivities({
    order_id: req.params.id,
    type: "note",
    actor_id: actor.id,
    actor_name: actor.name,
    detail: parsed.data.note,
  })

  res.json({ activity })
}
