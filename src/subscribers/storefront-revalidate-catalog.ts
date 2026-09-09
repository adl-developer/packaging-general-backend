import type { SubscriberArgs, SubscriberConfig } from "@medusajs/framework"
import { ContainerRegistrationKeys, ProductEvents } from "@medusajs/framework/utils"
import {
  STOREFRONT_CACHE_TAGS,
  notifyStorefrontRevalidate,
} from "../utils/storefront-revalidate"

/**
 * Any change to products, variants or categories → tell the storefronts to
 * drop their cached catalogue and category cards. Stock is NOT cached on the
 * storefront (it is read live), so inventory events are deliberately absent.
 *
 * Runs after the admin save has already succeeded; never throws (see the
 * notifier). One notification per event is fine — the storefront's
 * revalidation is idempotent and cheap.
 */
export default async function storefrontRevalidateCatalogHandler({
  event,
  container,
}: SubscriberArgs<{ id?: string }>) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  await notifyStorefrontRevalidate(
    [STOREFRONT_CACHE_TAGS.catalog, STOREFRONT_CACHE_TAGS.categories],
    { logger }
  )
  logger.info?.(`[storefront-revalidate] catalogue tags refreshed after ${event.name}`)
}

export const config: SubscriberConfig = {
  event: [
    ProductEvents.PRODUCT_CREATED,
    ProductEvents.PRODUCT_UPDATED,
    ProductEvents.PRODUCT_DELETED,
    ProductEvents.PRODUCT_VARIANT_CREATED,
    ProductEvents.PRODUCT_VARIANT_UPDATED,
    ProductEvents.PRODUCT_VARIANT_DELETED,
    ProductEvents.PRODUCT_CATEGORY_CREATED,
    ProductEvents.PRODUCT_CATEGORY_UPDATED,
    ProductEvents.PRODUCT_CATEGORY_DELETED,
  ],
}
