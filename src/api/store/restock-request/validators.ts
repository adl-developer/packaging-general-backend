import { z } from "zod"

/**
 * POST /store/restock-request — a customer asks PG to restock an item they
 * couldn't order in the quantity they wanted (2026-09-29). All three contact
 * fields are REQUIRED: the whole point is that the team can get back to them.
 */
export const RestockRequestSchema = z.object({
  variant_id: z.string().trim().min(1).max(100),
  quantity: z.coerce.number().int().min(1).max(10_000_000),
  name: z.string().trim().min(1, "Please enter your name.").max(120),
  email: z.string().trim().toLowerCase().email("Please enter a valid email address.").max(200),
  phone: z
    .string()
    .trim()
    .max(40)
    .regex(/^\+?\(?[0-9][0-9\s()-]{5,}$/, "Please enter a valid phone number."),
  /** The storefront page they were on, for the staff email. */
  page_url: z.string().trim().url().max(500).optional(),
})
export type RestockRequestBody = z.infer<typeof RestockRequestSchema>
