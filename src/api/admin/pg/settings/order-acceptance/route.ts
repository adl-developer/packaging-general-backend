import type {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { updateStoresWorkflow } from "@medusajs/medusa/core-flows"
import {
  STOREFRONT_CACHE_TAGS,
  notifyStorefrontRevalidate,
} from "../../../../../utils/storefront-revalidate"
import { resolveActorRole } from "../../helpers"
import { roleAtLeast } from "../../roles"
import {
  FULFILLMENT_METHODS_KEY,
  readFulfillmentMethods,
} from "../fulfillment-methods"
import {
  ORDER_ACCEPTANCE_KEY,
  normalizeOrderAcceptance,
  planOrderAcceptance,
  readOrderAcceptance,
  validateOrderAcceptance,
} from "../order-acceptance"

/**
 * GET|POST /admin/pg/settings/order-acceptance — Settings → "Order
 * Acceptance" card. See `../order-acceptance.ts` for the rules.
 *
 * The response always carries `fulfillment_methods` too: a save can switch
 * both pickup and delivery, and the Platform card shows those switches.
 */

async function loadStore(req: AuthenticatedMedusaRequest) {
  const query = req.scope.resolve(ContainerRegistrationKeys.QUERY)
  const {
    data: [store],
  } = await query.graph({ entity: "store", fields: ["id", "metadata"] })
  return store as { id: string; metadata: Record<string, unknown> | null } | undefined
}

export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const store = await loadStore(req)
  res.json({
    ...readOrderAcceptance(store?.metadata),
    fulfillment_methods: readFulfillmentMethods(store?.metadata),
  })
}

export async function POST(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  // Same gate as the Platform switches it drives.
  const { role } = await resolveActorRole(req)
  if (!roleAtLeast(role, "admin")) {
    res.status(403).json({ message: "Only an admin can pause or reopen orders." })
    return
  }

  const errors = validateOrderAcceptance(req.body)
  if (errors.length) {
    res.status(400).json({ message: errors[0].message, errors })
    return
  }
  const input = normalizeOrderAcceptance(req.body as Record<string, unknown>)

  const store = await loadStore(req)
  if (!store) {
    res.status(503).json({ message: "No store is configured." })
    return
  }
  const metadata = store.metadata ?? {}
  const plan = planOrderAcceptance(readFulfillmentMethods(metadata), input)

  // Methods and message land in ONE update: the closed page must never show
  // without its message, or the message without the pause.
  await updateStoresWorkflow(req.scope).run({
    input: {
      selector: { id: store.id },
      update: {
        metadata: {
          ...metadata,
          [FULFILLMENT_METHODS_KEY]: plan.methods,
          [ORDER_ACCEPTANCE_KEY]: plan.stored,
        },
      },
    },
  })

  // The storefronts cache site content for an hour; drop it now so the pause
  // (or reopening) shows at once. Never throws, never blocks the save.
  await notifyStorefrontRevalidate([STOREFRONT_CACHE_TAGS.siteContent])

  res.json({
    open: plan.methods.pickup || plan.methods.delivery,
    ...plan.stored,
    fulfillment_methods: plan.methods,
  })
}
