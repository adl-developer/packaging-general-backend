import { ORDER_STATUS_EVENTS, READY_FOR_PICKUP_EVENT, resolveStatusEvent, resolveOrderId } from "../order-status-events"

describe("resolveStatusEvent — maps Medusa order/fulfillment events to a status + order lookup", () => {
  it("order.fulfillment_created → processing, looked up by order id", () => {
    expect(resolveStatusEvent("order.fulfillment_created", { order_id: "order_1" })).toEqual({
      status: "processing",
      lookup: { kind: "order", id: "order_1" },
    })
  })

  it("shipment.created → shipped, looked up via the FULFILLMENT (event carries the fulfillment id)", () => {
    expect(resolveStatusEvent("shipment.created", { id: "ful_1" })).toEqual({
      status: "shipped",
      lookup: { kind: "fulfillment", id: "ful_1" },
    })
  })

  it("delivery.created → delivered, looked up via the fulfillment", () => {
    expect(resolveStatusEvent("delivery.created", { id: "ful_1" })).toEqual({
      status: "delivered",
      lookup: { kind: "fulfillment", id: "ful_1" },
    })
  })

  it("order.canceled → canceled, looked up by order id", () => {
    expect(resolveStatusEvent("order.canceled", { id: "order_1" })).toEqual({
      status: "canceled",
      lookup: { kind: "order", id: "order_1" },
    })
  })

  it("pg.order.ready_for_pickup → ready_for_pickup, looked up by order id (self-pickup)", () => {
    expect(resolveStatusEvent(READY_FOR_PICKUP_EVENT, { id: "order_1" })).toEqual({
      status: "ready_for_pickup",
      lookup: { kind: "order", id: "order_1" },
    })
    expect(resolveStatusEvent(READY_FOR_PICKUP_EVENT, {})).toBeNull()
  })

  it("both status subscribers listen for the ready-for-pickup event", () => {
    expect(ORDER_STATUS_EVENTS).toContain(READY_FOR_PICKUP_EVENT)
  })

  it("returns null for unknown events or a missing id", () => {
    expect(resolveStatusEvent("order.updated", { id: "x" })).toBeNull()
    expect(resolveStatusEvent("shipment.created", {})).toBeNull()
    expect(resolveStatusEvent("order.fulfillment_created", { id: "ful_1" })).toBeNull()
  })
})

describe("resolveOrderId — turns a lookup into an order id", () => {
  it("returns the order id directly without querying", async () => {
    const graph = jest.fn()
    const id = await resolveOrderId({ graph } as any, { kind: "order", id: "order_1" })
    expect(id).toBe("order_1")
    expect(graph).not.toHaveBeenCalled()
  })

  it("resolves a fulfillment to its linked order (never filters Order by fulfillments — Medusa rejects that)", async () => {
    const graph = jest.fn(async () => ({ data: [{ id: "ful_1", order: { id: "order_9" } }] }))
    const id = await resolveOrderId({ graph } as any, { kind: "fulfillment", id: "ful_1" })
    expect(id).toBe("order_9")
    expect(graph).toHaveBeenCalledWith({
      entity: "fulfillment",
      filters: { id: "ful_1" },
      fields: ["id", "order.id"],
    })
  })

  it("returns null when the fulfillment has no linked order", async () => {
    const graph = jest.fn(async () => ({ data: [{ id: "ful_1" }] }))
    expect(await resolveOrderId({ graph } as any, { kind: "fulfillment", id: "ful_1" })).toBeNull()
  })
})
