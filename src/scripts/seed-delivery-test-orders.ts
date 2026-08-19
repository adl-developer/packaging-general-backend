import type { ExecArgs } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { createOrderWorkflow } from "@medusajs/medusa/core-flows"
import { ORDER_OPS_MODULE } from "../modules/order-ops"
import type OrderOpsModuleService from "../modules/order-ops/service"

/**
 * Seed test orders for the DELIVERY FLOW (user request 2026-08-19) — one per
 * scenario the Scheduling work has to handle:
 *
 *   1. "Ready + pin"      → ready_for_delivery, WITH map coordinates
 *                           (the happy path: Set Up Delivery → quote → book)
 *   2. "Ready, no pin"    → ready_for_delivery, NO coordinates
 *                           (the pin-repair rail: unbookable until ops drops a pin)
 *   3. "Fresh order"      → stage new
 *                           (walk the whole ladder: New → In Progress → Ready → …)
 *   4. "Bulk cargo"       → ready_for_delivery, WITH pin, large quantity
 *                           (cargo class + vehicle picker)
 *
 * Run it yourself (project rule — Medusa commands are the user's):
 *
 *   npx medusa exec ./src/scripts/seed-delivery-test-orders.ts
 *
 * LOCAL-ONLY GUARD: refuses to run when DATABASE_URL points anywhere but
 * localhost — test orders in the production DB are exactly the mess the
 * medusa-exec flag gotcha almost caused once already. (Deliberately no
 * `--force` override: prod test orders have no legitimate use.)
 *
 * Uses the QA mailbox (developer+qa@packaginggeneral.com, user-sanctioned
 * test data 2026-07-31) — order-placed emails, if enabled locally, land
 * there and nowhere else. Orders ride the "Packaging General" sales channel
 * (⚠ the Default channel has no stock location — see the 2026-07-31 memory).
 */
export default async function seedDeliveryTestOrders({ container }: ExecArgs) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)

  const dbUrl = process.env.DATABASE_URL ?? ""
  if (!/localhost|127\.0\.0\.1/.test(dbUrl)) {
    logger.error(
      `[seed-delivery-test] REFUSING: DATABASE_URL host is not localhost (${dbUrl.replace(/:[^:@/]+@/, ":***@")}). Test orders never belong in a remote DB.`
    )
    return
  }

  const query = container.resolve(ContainerRegistrationKeys.QUERY)
  const orderOps = container.resolve<OrderOpsModuleService>(ORDER_OPS_MODULE)

  // Region, channel, and a few real purchasable variants.
  const {
    data: [region],
  } = await query.graph({
    entity: "region",
    fields: ["id", "currency_code"],
    filters: { currency_code: "ghs" },
  })
  const { data: channels } = await query.graph({
    entity: "sales_channel",
    fields: ["id", "name"],
  })
  const channel =
    channels.find((c: any) => c.name === "Packaging General") ?? channels[0]
  const { data: variants } = await query.graph({
    entity: "product_variant",
    fields: ["id", "title", "product.title", "prices.amount", "prices.currency_code"],
  })
  const priced = (variants as any[])
    .map((v) => ({
      id: v.id,
      title: `${v.product?.title ?? "Product"} (${v.title})`,
      price:
        v.prices?.find((p: any) => p.currency_code === "ghs")?.amount ?? null,
    }))
    .filter((v) => v.price != null)
  if (!region || !channel || priced.length < 2) {
    logger.error(
      "[seed-delivery-test] need a GHS region, a sales channel and ≥2 priced variants — run the catalog import first."
    )
    return
  }

  const BASE_ADDRESS = {
    first_name: "QA",
    last_name: "Delivery",
    address_1: "12 Independence Ave",
    city: "Accra",
    country_code: "gh",
    phone: "+233200000001",
  }
  // Osu, Accra — a real serviceable pin for booking tests.
  const PIN = { lat: 5.55602, lng: -0.1969 }

  const scenarios = [
    {
      label: "Ready + pin (happy path)",
      stage: "ready_for_delivery" as const,
      metadata: { ...PIN },
      lines: [{ v: priced[0], quantity: 25 }],
    },
    {
      label: "Ready, NO pin (repair rail)",
      stage: "ready_for_delivery" as const,
      metadata: {},
      lines: [{ v: priced[1 % priced.length], quantity: 10 }],
    },
    {
      label: "Fresh order (full ladder)",
      stage: "new" as const,
      metadata: { lat: 5.6205, lng: -0.1731 },
      lines: [{ v: priced[2 % priced.length], quantity: 5 }],
    },
    {
      label: "Bulk cargo (vehicle picker)",
      stage: "ready_for_delivery" as const,
      metadata: { lat: 5.5913, lng: -0.2087 },
      lines: [
        { v: priced[0], quantity: 500 },
        { v: priced[1 % priced.length], quantity: 300 },
      ],
    },
  ]

  for (const s of scenarios) {
    const { result: order } = await createOrderWorkflow(container).run({
      input: {
        region_id: region.id,
        sales_channel_id: channel.id,
        email: "developer+qa@packaginggeneral.com",
        currency_code: "ghs",
        shipping_address: { ...BASE_ADDRESS, metadata: s.metadata },
        items: s.lines.map((l) => ({
          variant_id: l.v.id,
          quantity: l.quantity,
          unit_price: Number(l.v.price),
          title: l.v.title,
        })),
        metadata: { pg_delivery_test: true },
      },
    })

    const assignment = await orderOps.ensureAssignment(order.id)
    if (s.stage !== "new") {
      await orderOps.updateOrderAssignments({
        id: assignment.id,
        stage: s.stage,
      })
      await orderOps.createOrderActivities({
        order_id: order.id,
        type: "stage_changed",
        actor_id: null,
        actor_name: "Delivery test seed",
        detail: `new → ${s.stage}`,
      })
    }
    logger.info(
      `[seed-delivery-test] ${s.label} → order ${order.id} (display #${(order as any).display_id})`
    )
  }

  logger.info(
    "[seed-delivery-test] Done — 4 orders flagged metadata.pg_delivery_test. Open the portal's Orders tab (All time window)."
  )
}
