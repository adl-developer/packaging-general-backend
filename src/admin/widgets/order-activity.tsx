import { defineWidgetConfig } from "@medusajs/admin-sdk"
import type { AdminOrder, DetailWidgetProps } from "@medusajs/framework/types"
import {
  Button,
  Container,
  Heading,
  Text,
  Textarea,
  toast,
} from "@medusajs/ui"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useState } from "react"
import { pgApi } from "../lib/api"
import {
  STAGE_LABELS,
  type OrderActivityDTO,
  type OrderOpsResponse,
  type OrderStage,
} from "../lib/order-stage"

function describe(activity: OrderActivityDTO): string {
  switch (activity.type) {
    case "created":
      return "created the order"
    case "claimed":
      return "claimed the order"
    case "stage_changed": {
      // detail is "from → to"; render with human stage labels when possible
      const [from, to] = (activity.detail || "").split(" → ")
      const label = (s: string) =>
        STAGE_LABELS[s.split(" ")[0] as OrderStage] ?? s
      return from && to
        ? `moved the order from ${label(from)} to ${label(to)}`
        : "changed the stage"
    }
    case "note":
      return "added a note"
  }
}

function formatWhen(value: string): string {
  return new Date(value).toLocaleString("en-GH", {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  })
}

/**
 * Per-order activity timeline + notes (CMS Admin designs, Figma 2246:4642):
 * who created/claimed/moved the order and free-text staff notes.
 */
const OrderActivityWidget = ({
  data: order,
}: DetailWidgetProps<AdminOrder>) => {
  const queryClient = useQueryClient()
  const queryKey = ["pg-order-ops", order.id]
  const [note, setNote] = useState("")

  const { data, isLoading } = useQuery({
    queryKey,
    queryFn: () => pgApi<OrderOpsResponse>(`/admin/pg/orders/${order.id}/ops`),
  })

  const addNote = useMutation({
    mutationFn: (body: string) =>
      pgApi(`/admin/pg/orders/${order.id}/notes`, {
        method: "POST",
        body: JSON.stringify({ note: body }),
      }),
    onSuccess: () => {
      toast.success("Note added")
      setNote("")
      queryClient.invalidateQueries({ queryKey })
    },
    onError: (e: Error) => toast.error(e.message),
  })

  const activities = data?.activities ?? []

  return (
    <Container className="divide-y p-0">
      <div className="px-6 py-4">
        <Heading level="h2">Activity History</Heading>
      </div>

      <div className="flex flex-col gap-y-4 px-6 py-4">
        {isLoading ? (
          <Text size="small" className="text-ui-fg-subtle">
            Loading…
          </Text>
        ) : activities.length === 0 ? (
          <Text size="small" className="text-ui-fg-subtle">
            No activity recorded for this order yet.
          </Text>
        ) : (
          activities.map((a) => (
            <div key={a.id} className="flex items-start gap-x-3">
              <div className="bg-ui-bg-switch-off mt-1.5 h-2 w-2 shrink-0 rounded-full" />
              <div className="flex flex-col">
                <Text size="small">
                  <span className="font-medium">
                    {a.actor_name || "Someone"}
                  </span>{" "}
                  {describe(a)}
                </Text>
                {a.type === "note" && a.detail ? (
                  <Text size="small" className="text-ui-fg-subtle">
                    “{a.detail}”
                  </Text>
                ) : null}
                <Text size="xsmall" className="text-ui-fg-muted">
                  {formatWhen(a.created_at)}
                </Text>
              </div>
            </div>
          ))
        )}
      </div>

      <div className="flex flex-col gap-y-2 px-6 py-4">
        <Textarea
          placeholder="Add a note for the team…"
          value={note}
          rows={2}
          onChange={(e) => setNote(e.target.value)}
        />
        <div>
          <Button
            size="small"
            variant="secondary"
            disabled={!note.trim()}
            isLoading={addNote.isPending}
            onClick={() => addNote.mutate(note.trim())}
          >
            Add Note
          </Button>
        </div>
      </div>
    </Container>
  )
}

export const config = defineWidgetConfig({
  zone: "order.details.after",
})

export default OrderActivityWidget
