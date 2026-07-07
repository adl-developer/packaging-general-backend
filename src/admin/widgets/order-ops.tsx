import { defineWidgetConfig } from "@medusajs/admin-sdk"
import type { AdminOrder, DetailWidgetProps } from "@medusajs/framework/types"
import { Badge, Button, Container, Heading, Text, toast } from "@medusajs/ui"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { formatDate, pgApi } from "../lib/api"
import {
  NEXT_STAGE,
  STAGE_COLORS,
  STAGE_LABELS,
  type OrderOpsResponse,
} from "../lib/order-stage"

/**
 * Order fulfilment panel (CMS Admin designs, Figma 2246:3894): advisory
 * 5-stage status, worker assignment with a "Claim" action, and the
 * move-to-next-stage button.
 */
const OrderOpsWidget = ({ data: order }: DetailWidgetProps<AdminOrder>) => {
  const queryClient = useQueryClient()
  const queryKey = ["pg-order-ops", order.id]

  const { data, isLoading } = useQuery({
    queryKey,
    queryFn: () => pgApi<OrderOpsResponse>(`/admin/pg/orders/${order.id}/ops`),
  })

  const claim = useMutation({
    mutationFn: () =>
      pgApi(`/admin/pg/orders/${order.id}/claim`, { method: "POST" }),
    onSuccess: () => {
      toast.success("Order claimed")
      queryClient.invalidateQueries({ queryKey })
    },
    onError: (e: Error) => toast.error(e.message),
  })

  const moveStage = useMutation({
    mutationFn: (stage: string) =>
      pgApi(`/admin/pg/orders/${order.id}/stage`, {
        method: "POST",
        body: JSON.stringify({ stage }),
      }),
    onSuccess: () => {
      toast.success("Stage updated")
      queryClient.invalidateQueries({ queryKey })
    },
    onError: (e: Error) => toast.error(e.message),
  })

  const assignment = data?.assignment
  const nextStage = assignment ? NEXT_STAGE[assignment.stage] : undefined

  return (
    <Container className="divide-y p-0">
      <div className="flex items-center justify-between px-6 py-4">
        <Heading level="h2">Fulfilment</Heading>
        {assignment ? (
          <Badge size="2xsmall" color={STAGE_COLORS[assignment.stage]}>
            {STAGE_LABELS[assignment.stage]}
          </Badge>
        ) : null}
      </div>

      <div className="flex flex-col gap-y-3 px-6 py-4">
        {isLoading || !assignment ? (
          <Text size="small" className="text-ui-fg-subtle">
            Loading…
          </Text>
        ) : (
          <>
            <div className="flex flex-col gap-y-0.5">
              <Text size="xsmall" className="text-ui-fg-subtle">
                Assigned to
              </Text>
              {assignment.assigned_to_name ? (
                <>
                  <Text size="small" weight="plus">
                    {assignment.assigned_to_name}
                  </Text>
                  {assignment.claimed_at ? (
                    <Text size="xsmall" className="text-ui-fg-muted">
                      Claimed {formatDate(assignment.claimed_at)}
                    </Text>
                  ) : null}
                </>
              ) : (
                <Text size="small" className="text-ui-fg-muted">
                  Unassigned
                </Text>
              )}
            </div>

            <div className="flex flex-col gap-y-2">
              {!assignment.assigned_to_id ? (
                <Button
                  size="small"
                  variant="secondary"
                  isLoading={claim.isPending}
                  onClick={() => claim.mutate()}
                >
                  Claim this order
                </Button>
              ) : null}

              {nextStage ? (
                <Button
                  size="small"
                  variant="primary"
                  isLoading={moveStage.isPending}
                  onClick={() => moveStage.mutate(nextStage)}
                >
                  Move to {STAGE_LABELS[nextStage]}
                </Button>
              ) : null}
            </div>
          </>
        )}
      </div>
    </Container>
  )
}

export const config = defineWidgetConfig({
  zone: "order.details.side.after",
})

export default OrderOpsWidget
