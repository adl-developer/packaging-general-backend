import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { ContainerRegistrationKeys, MedusaError } from "@medusajs/framework/utils"
import { EMAIL_MODULE } from "../../../modules/email"
import type EmailModuleService from "../../../modules/email/service"
import { renderRestockRequestEmail } from "../../../modules/email/templates/restock-request"
import { adminAndSuperAdminEmails } from "../../../utils/admin-recipients"
import type { RestockRequestBody } from "./validators"

/**
 * POST /store/restock-request  { variant_id, quantity, name, email, phone, page_url? }
 *
 * The storefront's "Request restock" form (2026-09-29): a customer wanted
 * more units than PG has in stock. Emails every Admin and Super Admin with
 * the customer's details, the product, the quantity wanted and the stock on
 * hand, plus "Update Inventory" and "Contact Customer" buttons. Reply-To is
 * the customer, so replying from the inbox reaches them.
 *
 * Public (guests can ask), rate-limited in middlewares.ts. Nothing is stored:
 * the email IS the record. The customer only ever sees a thank-you; the
 * stock number stays internal.
 *
 * 200 { sent: true } — or 503 when the email couldn't be delivered, so the
 * storefront never shows a confirmation that is a lie.
 */
export async function POST(
  req: MedusaRequest<RestockRequestBody>,
  res: MedusaResponse
) {
  const { variant_id, quantity, name, email, phone, page_url } = req.validatedBody
  const logger = req.scope.resolve(ContainerRegistrationKeys.LOGGER)
  const query = req.scope.resolve(ContainerRegistrationKeys.QUERY)

  const { data } = await query.graph({
    entity: "product_variant",
    filters: { id: variant_id },
    fields: [
      "id",
      "title",
      "sku",
      "manage_inventory",
      "product.title",
      "product.status",
      "options.value",
      "options.option.title",
      "inventory.location_levels.stocked_quantity",
      "inventory.reservation_items.quantity",
    ],
  })
  const variant = data?.[0] as RawVariant | undefined
  if (!variant || variant.product?.status !== "published") {
    throw new MedusaError(MedusaError.Types.NOT_FOUND, "That product is no longer available.")
  }

  const rendered = renderRestockRequestEmail({
    customer: { name, email, phone },
    productTitle: variant.product?.title ?? "Product",
    variantLabel: variantLabel(variant),
    sku: variant.sku ?? null,
    requested: quantity,
    available: availableUnits(variant),
    pageUrl: page_url ?? null,
  })

  const to = await adminAndSuperAdminEmails(query)
  const emailSvc = req.scope.resolve<EmailModuleService>(EMAIL_MODULE)
  const outcome =
    to.length > 0 && emailSvc.isEnabled()
      ? await emailSvc.send({
          to,
          subject: rendered.subject,
          html: rendered.html,
          text: rendered.text,
          replyTo: email,
          tag: "restock-request",
        })
      : { sent: false, error: to.length ? "transport not configured" : "no admin recipients" }

  if (!outcome.sent) {
    logger.error?.(
      `[restock-request] NOT delivered (${outcome.error}): ${quantity} × ${variant_id} for ${email}`
    )
    return res.status(503).json({
      sent: false,
      message: "We couldn't send your request right now. Please try again, or contact us directly.",
    })
  }
  logger.info?.(`[restock-request] sent: ${quantity} × ${variant_id} → ${to.length} staff`)
  res.json({ sent: true })
}

type RawVariant = {
  id: string
  title?: string | null
  sku?: string | null
  manage_inventory?: boolean | null
  product?: { title?: string | null; status?: string | null } | null
  options?: { value?: string | null; option?: { title?: string | null } | null }[] | null
  inventory?:
    | {
        location_levels?: { stocked_quantity?: number | null }[] | null
        reservation_items?: { quantity?: number | null }[] | null
      }[]
    | null
}

/** "Size: Large / Material: Kraft", else the variant title (null for the
 *  single "Default" variant). */
export function variantLabel(v: RawVariant): string | null {
  const opts = (v.options ?? [])
    .filter((o) => o.value)
    .map((o) => (o.option?.title ? `${o.option.title}: ${o.value}` : String(o.value)))
  if (opts.length) return opts.join(" / ")
  const title = v.title?.trim()
  return title && !/^default/i.test(title) ? title : null
}

/** Stocked minus reserved across locations; null when not stock-tracked.
 *  Same arithmetic as the stock-alert job. */
export function availableUnits(v: RawVariant): number | null {
  if (v.manage_inventory === false) return null
  const item = v.inventory?.[0]
  if (!item) return null
  const stocked = (item.location_levels ?? []).reduce((s, l) => s + Number(l.stocked_quantity ?? 0), 0)
  const reserved = (item.reservation_items ?? []).reduce((s, r) => s + Number(r.quantity ?? 0), 0)
  return Math.max(0, stocked - reserved)
}
