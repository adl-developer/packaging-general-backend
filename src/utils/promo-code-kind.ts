/**
 * What kind of discount a promotion code gives, for checkout's error copy.
 *
 * Medusa keeps a code on a cart ONLY while it produces an adjustment. A
 * "Free shipping" code (100% off the shipping methods) produces none when
 * there is no delivery charge to discount: GH₵0 delivery (Settings →
 * Platform → fallback fee 0), a pickup order, or no delivery chosen yet. The
 * code is then dropped silently and the storefront used to answer "Invalid
 * discount code" for a perfectly valid code (2026-10-28). Knowing the kind
 * lets it say why instead.
 *
 * Pure, so the route stays a thin query and this is unit-tested.
 */
export type PromoCodeKind = "free_delivery" | "discount"

export type PromotionLike = {
  code?: string | null
  status?: string | null
  is_automatic?: boolean | null
  application_method?: { target_type?: string | null } | null
} | null | undefined

/** null = no ACTIVE code-triggered promotion by that code. */
export function promoCodeKind(promo: PromotionLike): PromoCodeKind | null {
  if (!promo || !promo.code || promo.is_automatic || promo.status !== "active") return null
  return promo.application_method?.target_type === "shipping_methods" ? "free_delivery" : "discount"
}
