import type {
  MedusaNextFunction,
  MedusaRequest,
  MedusaResponse,
  MiddlewareRoute,
} from "@medusajs/framework/http"
import {
  STOREFRONT_CACHE_TAGS,
  notifyStorefrontRevalidate,
} from "../../utils/storefront-revalidate"

/**
 * The storefront's promo bar and cart promo box are read through a shared
 * Data Cache (`pg-promotions`, 5 min). Two admin writes change what they
 * show, and BOTH go through Medusa's own routes, not an `admin/pg/*` route
 * that could notify the storefront itself:
 *
 *  - the Promotional Banner → `POST /admin/stores/:id` (store metadata)
 *  - promo codes / campaigns → `/admin/promotions*`, `/admin/campaigns*`
 *
 * Medusa emits no workflow event for either, so a subscriber can't see them.
 * This middleware waits for the response to FINISH and, on a 2xx, tells the
 * storefronts to drop the tag. Before it existed a banner edit or a paused
 * banner (Live off) stayed on the site for up to five minutes, which read as
 * "the save didn't work" (2026-09-23).
 *
 * Fire-and-forget: the notifier never throws and the response has already
 * been sent, so a slow storefront can't delay or fail the admin save.
 */
export function revalidatePromotionsAfterWrite(
  notify: typeof notifyStorefrontRevalidate = notifyStorefrontRevalidate
) {
  return function revalidatePromotions(
    req: MedusaRequest,
    res: MedusaResponse,
    next: MedusaNextFunction
  ) {
    if (req.method !== "GET" && req.method !== "HEAD") {
      res.once("finish", () => {
        if (res.statusCode >= 200 && res.statusCode < 300) {
          void notify([STOREFRONT_CACHE_TAGS.promotions]).catch(() => {})
        }
      })
    }
    next()
  }
}

const middleware = revalidatePromotionsAfterWrite()

export const revalidatePromotionsMiddlewares: MiddlewareRoute[] = [
  "/admin/stores/*",
  "/admin/promotions",
  "/admin/promotions/*",
  "/admin/campaigns",
  "/admin/campaigns/*",
].map((matcher) => ({ matcher, middlewares: [middleware] }))
