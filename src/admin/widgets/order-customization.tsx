import { defineWidgetConfig } from "@medusajs/admin-sdk"
import type { AdminOrder, DetailWidgetProps } from "@medusajs/framework/types"
import { Container, Heading, Text } from "@medusajs/ui"
import { useQuery } from "@tanstack/react-query"
import { pgApi } from "../lib/api"

/**
 * Customization Details (CMS Admin designs, Figma 2246:3894): the storefront
 * customizer resolves Size / Material / Printing to a real variant and stores
 * free-text notes on line-item metadata — this widget surfaces both per item.
 */

type ItemOption = {
  value?: string | null
  option?: { title?: string | null } | null
}

type OrderItem = {
  id: string
  product_title?: string | null
  title?: string | null
  quantity?: number
  metadata?: Record<string, unknown> | null
  variant?: { options?: ItemOption[] | null } | null
}

const FIELDS = [
  "items.id",
  "items.product_title",
  "items.title",
  "items.quantity",
  "items.metadata",
  "items.variant.options.value",
  "items.variant.options.option.title",
].join(",")

const OrderCustomizationWidget = ({
  data: order,
}: DetailWidgetProps<AdminOrder>) => {
  const { data } = useQuery({
    queryKey: ["pg-order-customization", order.id],
    queryFn: () =>
      pgApi<{ order: { items: OrderItem[] } }>(
        `/admin/orders/${order.id}?fields=${encodeURIComponent(FIELDS)}`
      ),
  })

  const items = (data?.order.items ?? []).filter((item) => {
    const hasOptions = (item.variant?.options ?? []).some(
      (o) => o.option?.title && o.value
    )
    const hasNotes = typeof item.metadata?.notes === "string" && item.metadata.notes
    return hasOptions || hasNotes
  })

  if (!items.length) {
    return null
  }

  return (
    <Container className="divide-y p-0">
      <div className="px-6 py-4">
        <Heading level="h2">Customization Details</Heading>
      </div>
      {items.map((item) => (
        <div key={item.id} className="flex flex-col gap-y-2 px-6 py-4">
          <Text size="small" weight="plus">
            {item.product_title || item.title || "Item"}
            {item.quantity ? (
              <span className="text-ui-fg-subtle font-normal">
                {" "}
                × {item.quantity.toLocaleString("en-GH")}
              </span>
            ) : null}
          </Text>
          <div className="grid grid-cols-1 gap-x-6 gap-y-1 sm:grid-cols-2">
            {(item.variant?.options ?? [])
              .filter((o) => o.option?.title && o.value)
              .map((o) => (
                <div
                  key={`${item.id}-${o.option!.title}`}
                  className="flex items-baseline justify-between gap-x-2 sm:justify-start"
                >
                  <Text size="small" className="text-ui-fg-subtle">
                    {o.option!.title}:
                  </Text>
                  <Text size="small">{o.value}</Text>
                </div>
              ))}
          </div>
          {typeof item.metadata?.notes === "string" && item.metadata.notes ? (
            <div className="flex flex-col gap-y-0.5">
              <Text size="small" className="text-ui-fg-subtle">
                Notes:
              </Text>
              <Text size="small">“{item.metadata.notes}”</Text>
            </div>
          ) : null}
        </div>
      ))}
    </Container>
  )
}

export const config = defineWidgetConfig({
  zone: "order.details.after",
})

export default OrderCustomizationWidget
