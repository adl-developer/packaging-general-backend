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
  })
  .strict()

export type DeliveryBodyType = z.infer<typeof DeliveryBody>
