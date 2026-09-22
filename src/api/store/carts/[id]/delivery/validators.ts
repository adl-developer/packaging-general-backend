import { z } from "@medusajs/framework/zod"
import { AddressPayload } from "@medusajs/medusa/api/utils/common-validators/index"

/**
 * Body of POST /store/carts/:id/delivery — the subset of Medusa's own
 * `StoreUpdateCart` that the delivery step writes. Same address shape and the
 * same `.strict()` posture, so a typo fails loudly instead of being ignored.
 */
export const DeliveryBody = z
  .object({
    email: z.string().email().nullish(),
    shipping_address: z.union([AddressPayload, z.string()]).optional(),
    billing_address: z.union([AddressPayload, z.string()]).optional(),
    /**
     * Customer self-pickup (2026-09-22). Absent = "delivery", so a storefront
     * that predates pickup keeps working unchanged. For "pickup" the address
     * fields of `shipping_address` are IGNORED — the route substitutes the
     * store's pickup point and keeps only the collector's name/phone/company.
     */
    method: z.enum(["delivery", "pickup"]).optional(),
  })
  .strict()

export type DeliveryBodyType = z.infer<typeof DeliveryBody>
