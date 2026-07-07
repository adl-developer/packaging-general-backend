import { defineRouteConfig } from "@medusajs/admin-sdk"
import { ChartBar } from "@medusajs/icons"
import { Badge, Container, Heading, Text } from "@medusajs/ui"
import { useQuery } from "@tanstack/react-query"
import { Link } from "react-router-dom"
import { formatAmount, formatDate, pgApi } from "../../lib/api"
import {
  STAGE_COLORS,
  STAGE_LABELS,
  type OrderStage,
} from "../../lib/order-stage"

type DashboardResponse = {
  stats: {
    total_orders: number
    new_orders: number
    in_progress: number
    active_products: number
    product_categories: number
    total_revenue: number
    currency_code: string
    sampled: boolean
  }
  stages: Record<OrderStage, number>
  recent_orders: {
    id: string
    order_number: string
    created_at: string
    total: number
    currency_code: string
    stage: OrderStage
    first_item_title: string | null
    total_quantity: number
  }[]
}

const StatCard = ({
  label,
  value,
  hint,
}: {
  label: string
  value: string
  hint?: string
}) => (
  <Container className="flex flex-col gap-y-1 p-6">
    <Text size="small" className="text-ui-fg-subtle">
      {label}
    </Text>
    <Heading level="h1">{value}</Heading>
    {hint ? (
      <Text size="xsmall" className="text-ui-fg-muted">
        {hint}
      </Text>
    ) : null}
  </Container>
)

const DashboardPage = () => {
  const { data, isLoading, error } = useQuery({
    queryKey: ["pg-dashboard"],
    queryFn: () => pgApi<DashboardResponse>("/admin/pg/dashboard"),
  })

  if (isLoading) {
    return (
      <Container className="p-6">
        <Text className="text-ui-fg-subtle">Loading dashboard…</Text>
      </Container>
    )
  }

  if (error || !data) {
    return (
      <Container className="p-6">
        <Text className="text-ui-fg-error">
          Failed to load dashboard{error ? `: ${(error as Error).message}` : ""}
        </Text>
      </Container>
    )
  }

  const { stats, recent_orders } = data

  return (
    <div className="flex flex-col gap-y-3">
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-4">
        <StatCard
          label="Total Orders"
          value={String(stats.total_orders)}
          hint={`${stats.new_orders} new`}
        />
        <StatCard
          label="In Progress"
          value={String(stats.in_progress)}
          hint="Active orders"
        />
        <StatCard
          label="Active Products"
          value={String(stats.active_products)}
          hint={`${stats.product_categories} categories`}
        />
        <StatCard
          label="Total Revenue"
          value={formatAmount(stats.total_revenue, stats.currency_code)}
          hint={stats.sampled ? "Newest 1000 orders" : "All orders"}
        />
      </div>

      <Container className="divide-y p-0">
        <div className="flex items-center justify-between px-6 py-4">
          <div>
            <Heading level="h2">Recent Orders</Heading>
            <Text size="small" className="text-ui-fg-subtle">
              Latest orders in the system
            </Text>
          </div>
          <Link
            to="/orders"
            className="text-ui-fg-interactive txt-compact-small-plus hover:text-ui-fg-interactive-hover"
          >
            View All
          </Link>
        </div>

        {recent_orders.length === 0 ? (
          <div className="px-6 py-8">
            <Text className="text-ui-fg-subtle">No orders yet.</Text>
          </div>
        ) : (
          recent_orders.map((o) => (
            <Link
              key={o.id}
              to={`/orders/${o.id}`}
              className="hover:bg-ui-bg-base-hover flex items-center justify-between px-6 py-4 transition-colors"
            >
              <div className="flex flex-col">
                <Text size="small" weight="plus">
                  {o.first_item_title || o.order_number}
                </Text>
                <Text size="xsmall" className="text-ui-fg-subtle">
                  {o.order_number} • {o.total_quantity} units •{" "}
                  {formatDate(o.created_at)}
                </Text>
              </div>
              <div className="flex flex-col items-end gap-y-1">
                <Text size="small" weight="plus">
                  {formatAmount(o.total, o.currency_code)}
                </Text>
                <Badge size="2xsmall" color={STAGE_COLORS[o.stage]}>
                  {STAGE_LABELS[o.stage]}
                </Badge>
              </div>
            </Link>
          ))
        )}
      </Container>
    </div>
  )
}

export const config = defineRouteConfig({
  label: "Dashboard",
  icon: ChartBar,
})

export default DashboardPage
