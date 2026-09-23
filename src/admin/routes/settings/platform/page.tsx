import { defineRouteConfig } from "@medusajs/admin-sdk"
import {
  Badge,
  Button,
  Container,
  Heading,
  Input,
  Text,
  toast,
} from "@medusajs/ui"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useState } from "react"
import { Link } from "react-router-dom"
import { formatAmount, pgApi } from "../../../lib/api"

/**
 * Platform Settings (CMS Admin designs, Figma 2246:2557): tax rate + delivery
 * fee in one place. Tax edits write to the live Ghana tax region through the
 * stock admin API. Delivery fees are shown read-only (edit under Settings →
 * Locations & Shipping — option prices carry region/currency rules that
 * deserve the full native editor). "Platform Fee" from the design is NOT a
 * Medusa concept and is pending a client definition — deliberately omitted.
 */

type TaxRate = {
  id: string
  name: string | null
  code: string | null
  rate: number | null
  is_default: boolean
}

type TaxRegionsResponse = {
  tax_regions: { id: string; country_code: string; tax_rates: TaxRate[] }[]
}

type ShippingOptionsResponse = {
  shipping_options: {
    id: string
    name: string
    price_type: string
    prices?: { amount: number; currency_code: string }[]
  }[]
}

/** Act 1151 (effective 1 Jan 2026): same-base VAT 15% + NHIL 2.5% + GETFund
 *  2.5% = 20% flat. Shown as guidance next to whatever rate is configured. */
const REFORM_RATE = 20

const PlatformSettingsPage = () => {
  const queryClient = useQueryClient()
  const [rateInput, setRateInput] = useState<string | null>(null)

  const { data: taxData, isLoading: taxLoading } = useQuery({
    queryKey: ["pg-tax-region-gh"],
    queryFn: () =>
      pgApi<TaxRegionsResponse>(
        "/admin/tax-regions?country_code=gh&fields=id,country_code,*tax_rates"
      ),
  })

  const { data: shippingData } = useQuery({
    queryKey: ["pg-shipping-options"],
    queryFn: () =>
      pgApi<ShippingOptionsResponse>(
        "/admin/shipping-options?fields=id,name,price_type,*prices"
      ),
  })

  const defaultRate = taxData?.tax_regions?.[0]?.tax_rates?.find(
    (r) => r.is_default
  )

  const saveRate = useMutation({
    mutationFn: (rate: number) =>
      pgApi(`/admin/tax-rates/${defaultRate!.id}`, {
        method: "POST",
        body: JSON.stringify({ rate }),
      }),
    onSuccess: () => {
      toast.success("Tax rate updated")
      setRateInput(null)
      queryClient.invalidateQueries({ queryKey: ["pg-tax-region-gh"] })
    },
    onError: (e: Error) => toast.error(e.message),
  })

  const pendingRate = rateInput !== null ? Number(rateInput) : null
  const canSave =
    defaultRate &&
    pendingRate !== null &&
    Number.isFinite(pendingRate) &&
    pendingRate >= 0 &&
    pendingRate <= 100 &&
    pendingRate !== defaultRate.rate

  const ghsPrice = (opt: ShippingOptionsResponse["shipping_options"][number]) =>
    opt.prices?.find((p) => p.currency_code?.toLowerCase() === "ghs")

  return (
    <div className="flex flex-col gap-y-3">
      <Container className="divide-y p-0">
        <div className="px-6 py-4">
          <Heading level="h2">Platform Settings</Heading>
          <Text size="small" className="text-ui-fg-subtle">
            Configure tax rates and review delivery fees
          </Text>
        </div>

        <div className="flex flex-col gap-y-3 px-6 py-4">
          <div className="flex items-center justify-between">
            <div>
              <Text size="small" weight="plus">
                VAT & Levies (Ghana)
              </Text>
              <Text size="xsmall" className="text-ui-fg-subtle">
                Act 1151 (from 1 Jan 2026): VAT 15% + NHIL 2.5% + GETFund 2.5%
                on the same base = {REFORM_RATE}% flat
              </Text>
            </div>
            {taxLoading ? (
              <Text size="small" className="text-ui-fg-subtle">
                Loading…
              </Text>
            ) : defaultRate ? (
              <div className="flex items-center gap-x-2">
                <Input
                  size="small"
                  type="number"
                  step="0.1"
                  min={0}
                  max={100}
                  className="w-24"
                  value={rateInput ?? String(defaultRate.rate ?? "")}
                  onChange={(e) => setRateInput(e.target.value)}
                />
                <Text size="small" className="text-ui-fg-subtle">
                  %
                </Text>
                <Button
                  size="small"
                  variant="secondary"
                  disabled={!canSave}
                  isLoading={saveRate.isPending}
                  onClick={() => saveRate.mutate(pendingRate!)}
                >
                  Save
                </Button>
              </div>
            ) : (
              <Text size="small" className="text-ui-fg-error">
                No Ghana tax region found. Run the seed first.
              </Text>
            )}
          </div>
          {defaultRate && defaultRate.rate !== REFORM_RATE ? (
            <Badge size="2xsmall" color="orange" className="self-start">
              Configured rate ({defaultRate.rate}%) differs from the 2026 reform
              rate ({REFORM_RATE}%)
            </Badge>
          ) : null}
        </div>

        <div className="flex flex-col gap-y-2 px-6 py-4">
          <div className="flex items-center justify-between">
            <Text size="small" weight="plus">
              Delivery fees
            </Text>
            <Link
              to="/settings/locations"
              className="text-ui-fg-interactive txt-compact-small-plus hover:text-ui-fg-interactive-hover"
            >
              Edit in Locations & Shipping
            </Link>
          </div>
          {(shippingData?.shipping_options ?? []).map((opt) => (
            <div key={opt.id} className="flex items-center justify-between">
              <Text size="small" className="text-ui-fg-subtle">
                {opt.name}
              </Text>
              <Text size="small">
                {opt.price_type === "flat"
                  ? ghsPrice(opt)
                    ? formatAmount(Number(ghsPrice(opt)!.amount), "ghs")
                    : "-"
                  : "Calculated at checkout"}
              </Text>
            </div>
          ))}
          {shippingData && !shippingData.shipping_options.length ? (
            <Text size="small" className="text-ui-fg-subtle">
              No shipping options configured yet.
            </Text>
          ) : null}
        </div>

        <div className="flex items-center justify-between px-6 py-4">
          <div>
            <Text size="small" weight="plus">
              Platform Fee
            </Text>
            <Text size="xsmall" className="text-ui-fg-subtle">
              Shown in the designs as 5%, but not charged anywhere yet; needs a
              business definition before it can be wired into checkout.
            </Text>
          </div>
          <Text size="small" className="text-ui-fg-muted">
            -
          </Text>
        </div>
      </Container>
    </div>
  )
}

export const config = defineRouteConfig({
  label: "Platform",
})

export default PlatformSettingsPage
