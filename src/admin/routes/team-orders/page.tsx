import { defineRouteConfig } from "@medusajs/admin-sdk"
import { Users } from "@medusajs/icons"
import {
  Badge,
  Button,
  Container,
  Heading,
  Input,
  Select,
  Table,
  Text,
  toast,
} from "@medusajs/ui"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useEffect, useState } from "react"
import { Link } from "react-router-dom"
import { formatAmount, formatDate, pgApi } from "../../lib/api"
import {
  ORDER_STAGES,
  STAGE_COLORS,
  STAGE_LABELS,
  type OrderStage,
} from "../../lib/order-stage"

type TeamOrderRow = {
  id: string
  order_number: string
  created_at: string
  total: number
  currency_code: string
  stage: OrderStage
  assigned_to_id: string | null
  assigned_to_name: string | null
  first_item_title: string | null
  first_item_variant: string | null
  items_count: number
  total_quantity: number
}

/**
 * ⚠ Mirrors the ACTUAL shape of `GET /admin/pg/orders-ops` — see
 * `src/api/admin/pg/orders-ops/route.ts`. `orders` is ONE PAGE; `count` is the
 * whole filtered total across every page. It previously declared
 * `total_orders` and `truncated`, which that route no longer sends: this page
 * was silently rendering the first 20 of N rows with no pager and a
 * "showing the newest 500" notice that could never fire again.
 */
type TeamOrdersResponse = {
  orders: TeamOrderRow[]
  count: number
  limit: number
  offset: number
  has_more: boolean
  stage_counts: Record<OrderStage, number>
}

type AdminUsersResponse = {
  users: { id: string; first_name: string | null; last_name: string | null; email: string }[]
}

const ALL = "all"

/** Rows per page. Must stay ≤ the route's MAX_LIMIT (100). Sent explicitly
 *  rather than inheriting the backend's default, so the pager's arithmetic is
 *  computed against the size actually used. */
const PAGE_SIZE = 20

const TeamOrdersPage = () => {
  const queryClient = useQueryClient()
  const [stage, setStage] = useState<string>(ALL)
  const [worker, setWorker] = useState<string>(ALL)
  const [search, setSearch] = useState("")
  const [q, setQ] = useState("")
  const [page, setPage] = useState(1)

  // Light debounce so we don't refetch per keystroke.
  useEffect(() => {
    const t = setTimeout(() => setQ(search.trim()), 300)
    return () => clearTimeout(t)
  }, [search])

  // Any FILTER change goes back to page 1 — landing on page 5 of a two-page
  // result is the classic pagination bug.
  useEffect(() => {
    setPage(1)
  }, [stage, worker, q])

  const params = new URLSearchParams()
  if (stage !== ALL) params.set("stage", stage)
  if (worker !== ALL) params.set("worker", worker)
  if (q) params.set("q", q)
  params.set("limit", String(PAGE_SIZE))
  params.set("offset", String((page - 1) * PAGE_SIZE))
  const queryKey = ["pg-team-orders", stage, worker, q, page]

  const { data, isLoading, error } = useQuery({
    queryKey,
    queryFn: () =>
      pgApi<TeamOrdersResponse>(`/admin/pg/orders-ops?${params.toString()}`),
  })

  const totalPages = Math.max(1, Math.ceil((data?.count ?? 0) / PAGE_SIZE))

  // The result can shrink underneath a page you are already on (someone else
  // advances the last "new" order while you sit on page 3 of ?stage=new). Pull
  // back to the last real page rather than showing an empty table, which is
  // indistinguishable from "nothing matches". Terminates: the target is always
  // ≤ the last page, and page 1 always exists.
  useEffect(() => {
    if (data && page > totalPages) {
      setPage(totalPages)
    }
  }, [data, page, totalPages])

  const from = data && data.orders.length ? data.offset + 1 : 0
  const to = data ? data.offset + data.orders.length : 0

  const { data: usersData } = useQuery({
    queryKey: ["pg-admin-users"],
    queryFn: () => pgApi<AdminUsersResponse>("/admin/users?limit=100"),
  })

  const claim = useMutation({
    mutationFn: (orderId: string) =>
      pgApi(`/admin/pg/orders/${orderId}/claim`, { method: "POST" }),
    onSuccess: (_res, orderId) => {
      const row = data?.orders.find((o) => o.id === orderId)
      toast.success(`Order ${row?.order_number ?? ""} claimed successfully`)
      queryClient.invalidateQueries({ queryKey: ["pg-team-orders"] })
      queryClient.invalidateQueries({ queryKey: ["pg-order-ops", orderId] })
    },
    onError: (e: Error) => toast.error(e.message),
  })

  const workerName = (u: AdminUsersResponse["users"][number]) =>
    [u.first_name, u.last_name].filter(Boolean).join(" ") || u.email

  return (
    <Container className="divide-y p-0">
      <div className="px-6 py-4">
        <Heading level="h1">Order Management</Heading>
        <Text size="small" className="text-ui-fg-subtle">
          Track orders through stages and manage assignments
        </Text>
      </div>

      <div className="flex flex-col gap-x-2 gap-y-2 px-6 py-4 md:flex-row md:items-center">
        <div className="flex-1">
          <Input
            size="small"
            type="search"
            placeholder="Search by order number or product…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
        <div className="w-full md:w-44">
          <Select size="small" value={stage} onValueChange={setStage}>
            <Select.Trigger>
              <Select.Value placeholder="All Statuses" />
            </Select.Trigger>
            <Select.Content>
              <Select.Item value={ALL}>All Statuses</Select.Item>
              {ORDER_STAGES.map((s) => (
                <Select.Item key={s} value={s}>
                  {STAGE_LABELS[s]}
                </Select.Item>
              ))}
            </Select.Content>
          </Select>
        </div>
        <div className="w-full md:w-44">
          <Select size="small" value={worker} onValueChange={setWorker}>
            <Select.Trigger>
              <Select.Value placeholder="All Employees" />
            </Select.Trigger>
            <Select.Content>
              <Select.Item value={ALL}>All Employees</Select.Item>
              <Select.Item value="unassigned">Unassigned</Select.Item>
              {(usersData?.users ?? []).map((u) => (
                <Select.Item key={u.id} value={u.id}>
                  {workerName(u)}
                </Select.Item>
              ))}
            </Select.Content>
          </Select>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3 px-6 py-4 sm:grid-cols-5">
        {ORDER_STAGES.map((s) => (
          <button
            key={s}
            type="button"
            onClick={() => setStage(stage === s ? ALL : s)}
            className={`rounded-lg border px-4 py-3 text-left transition-colors ${
              stage === s
                ? "border-ui-border-interactive bg-ui-bg-base-hover"
                : "border-ui-border-base hover:bg-ui-bg-base-hover"
            }`}
          >
            <Text size="xlarge" weight="plus" className="leading-none">
              {data?.stage_counts?.[s] ?? "–"}
            </Text>
            <Text size="xsmall" className="text-ui-fg-subtle">
              {STAGE_LABELS[s]}
            </Text>
          </button>
        ))}
      </div>

      <div className="px-6 py-4">
        <Heading level="h2" className="mb-3">
          All Orders ({data?.count ?? 0})
        </Heading>

        {error ? (
          <Text className="text-ui-fg-error">
            Failed to load orders: {(error as Error).message}
          </Text>
        ) : isLoading ? (
          <Text className="text-ui-fg-subtle">Loading orders…</Text>
        ) : (data?.orders.length ?? 0) === 0 ? (
          <Text className="text-ui-fg-subtle">
            No orders match the current filters.
          </Text>
        ) : (
          <div className="overflow-x-auto">
            <Table>
              <Table.Header>
                <Table.Row>
                  <Table.HeaderCell>Order #</Table.HeaderCell>
                  <Table.HeaderCell>Product</Table.HeaderCell>
                  <Table.HeaderCell className="text-right">Qty</Table.HeaderCell>
                  <Table.HeaderCell className="text-right">Total</Table.HeaderCell>
                  <Table.HeaderCell>Status</Table.HeaderCell>
                  <Table.HeaderCell>Assigned To</Table.HeaderCell>
                  <Table.HeaderCell>Date</Table.HeaderCell>
                  <Table.HeaderCell>Actions</Table.HeaderCell>
                </Table.Row>
              </Table.Header>
              <Table.Body>
                {data!.orders.map((o) => (
                  <Table.Row key={o.id}>
                    <Table.Cell>
                      <Text size="small" weight="plus">
                        {o.order_number}
                      </Text>
                    </Table.Cell>
                    <Table.Cell>
                      <div className="flex flex-col">
                        <Text size="small">
                          {o.first_item_title ?? "—"}
                          {o.items_count > 1 ? ` +${o.items_count - 1} more` : ""}
                        </Text>
                        {o.first_item_variant ? (
                          <Text size="xsmall" className="text-ui-fg-subtle">
                            {o.first_item_variant}
                          </Text>
                        ) : null}
                      </div>
                    </Table.Cell>
                    <Table.Cell className="text-right">
                      {o.total_quantity.toLocaleString("en-GH")}
                    </Table.Cell>
                    <Table.Cell className="text-right">
                      {formatAmount(o.total, o.currency_code)}
                    </Table.Cell>
                    <Table.Cell>
                      <Badge size="2xsmall" color={STAGE_COLORS[o.stage]}>
                        {STAGE_LABELS[o.stage]}
                      </Badge>
                    </Table.Cell>
                    <Table.Cell>
                      {o.assigned_to_name ? (
                        <Text size="small">{o.assigned_to_name}</Text>
                      ) : (
                        <Text size="small" className="text-ui-fg-muted">
                          Unassigned
                        </Text>
                      )}
                    </Table.Cell>
                    <Table.Cell>
                      <Text size="small" className="text-ui-fg-subtle">
                        {formatDate(o.created_at)}
                      </Text>
                    </Table.Cell>
                    <Table.Cell>
                      <div className="flex items-center gap-x-2">
                        {!o.assigned_to_id && o.stage === "new" ? (
                          <Button
                            size="small"
                            variant="secondary"
                            isLoading={
                              claim.isPending && claim.variables === o.id
                            }
                            onClick={() => claim.mutate(o.id)}
                          >
                            Claim
                          </Button>
                        ) : null}
                        <Link to={`/orders/${o.id}`}>
                          <Button size="small" variant="transparent">
                            View
                          </Button>
                        </Link>
                      </div>
                    </Table.Cell>
                  </Table.Row>
                ))}
              </Table.Body>
            </Table>
          </div>
        )}

        {/* Pager. `count` is the whole filtered total, so "Showing 21–40 of
            137" describes the RESULT, not the page — the operator always knows
            where they are and that more exists. This replaces a "showing the
            newest 500 orders" notice that was gated on a `truncated` flag the
            backend stopped sending, i.e. one that could never appear again.
            Rendered whenever anything matched, including single-page results
            (the position line is the useful half); the buttons only appear
            once there is somewhere to go. */}
        {!error && !isLoading && (data?.count ?? 0) > 0 ? (
          <div className="mt-4 flex flex-col items-center justify-between gap-2 md:flex-row">
            <Text size="small" className="text-ui-fg-subtle">
              Showing {from.toLocaleString("en-GH")}–{to.toLocaleString("en-GH")}{" "}
              of {(data?.count ?? 0).toLocaleString("en-GH")}
            </Text>
            {totalPages > 1 ? (
              <div className="flex items-center gap-x-3">
                <Button
                  size="small"
                  variant="secondary"
                  disabled={page <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                >
                  Previous
                </Button>
                <Text size="small" className="text-ui-fg-subtle" aria-live="polite">
                  Page {page} of {totalPages}
                </Text>
                <Button
                  size="small"
                  variant="secondary"
                  disabled={!data?.has_more}
                  onClick={() => setPage((p) => p + 1)}
                >
                  Next
                </Button>
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    </Container>
  )
}

export const config = defineRouteConfig({
  label: "Team Orders",
  icon: Users,
})

export default TeamOrdersPage
