import type {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { updateTaxRatesWorkflow } from "@medusajs/medusa/core-flows"
import { resolveActorRole } from "../../helpers"
import { roleAtLeast } from "../../roles"
import {
  effectiveRate,
  readLevies,
  reconcile,
  validateLevies,
  type Levies,
} from "../levies"

const COUNTRY = "gh"

/** A tax region's rates come back as `Maybe<TaxRate>[]` (nullable members), so
 *  they are narrowed once here rather than cast at each call site. The default
 *  rate is the one Medusa applies with no rule match — that is the rate every
 *  Ghana order is charged. */
type RegionTaxRate = {
  id: string
  name?: string | null
  code?: string | null
  rate?: number | null
  is_default?: boolean | null
  metadata?: Record<string, unknown> | null
}

function pickDefaultRate(rates: unknown): RegionTaxRate | undefined {
  const list = (Array.isArray(rates) ? rates : []).filter(
    (r): r is RegionTaxRate => !!r && typeof r === "object" && "id" in r
  )
  return list.find((r) => r.is_default) ?? list[0]
}

/**
 * Platform Settings — the Ghana tax configuration behind Settings → Platform.
 *
 * ⚠ Only the LEVIES are writable here, and they write to ONE place: the
 * default tax rate of the Ghana tax region. See `../levies.ts` for why three
 * configurable levies map onto a single Medusa rate.
 *
 * Currency and delivery fees are returned READ-ONLY on purpose:
 *   - Currency is a property of the region and of every stored price. Changing
 *     it here would relabel prices without converting them.
 *   - Shipping option prices carry region and currency rules that deserve
 *     Medusa's own editor. The existing dashboard extension
 *     (`src/admin/routes/settings/platform/page.tsx`) made the same call.
 */
export async function GET(
  req: AuthenticatedMedusaRequest,
  res: MedusaResponse
) {
  const query = req.scope.resolve(ContainerRegistrationKeys.QUERY)

  const { data: regions } = await query.graph({
    entity: "tax_region",
    fields: [
      "id",
      "country_code",
      "tax_rates.id",
      "tax_rates.name",
      "tax_rates.code",
      "tax_rates.rate",
      "tax_rates.is_default",
      "tax_rates.metadata",
    ],
    filters: { country_code: COUNTRY },
  })

  const region = regions[0]
  const rate = pickDefaultRate(region?.tax_rates)

  if (!region || !rate) {
    res.status(503).json({
      message:
        "No Ghana tax region is configured — run the Ghana seed before editing tax settings.",
    })
    return
  }

  const levies = readLevies(
    (rate.metadata as Record<string, unknown> | null) ?? null
  )
  const chargedRate = Number(rate.rate ?? 0)

  const { data: shippingOptions } = await query.graph({
    entity: "shipping_option",
    fields: ["id", "name", "price_type"],
  })

  res.json({
    currency_code: "GHS",
    tax_rate: {
      id: rate.id,
      name: rate.name ?? null,
      code: rate.code ?? null,
      /** What Medusa actually charges today. */
      charged_rate: chargedRate,
    },
    levies,
    effective_rate: effectiveRate(levies),
    /** `{ ok: false }` when the split would itemise to something other than
     *  the rate being charged — see `reconcile`. */
    reconciliation: reconcile(chargedRate, levies),
    shipping_options: shippingOptions.map(
      (o: { id: string; name?: string; price_type?: string }) => ({
        id: o.id,
        name: o.name ?? "",
        price_type: o.price_type ?? "flat",
      })
    ),
  })
}

/** Write the three levies: their SUM becomes the charged rate, and the split
 *  is stored beside it so invoices itemise exactly what was charged. */
export async function POST(
  req: AuthenticatedMedusaRequest,
  res: MedusaResponse
) {
  const { role } = await resolveActorRole(req)
  if (!roleAtLeast(role, "admin")) {
    res
      .status(403)
      .json({ message: "Only an admin can change tax settings." })
    return
  }

  const body = req.body as Partial<Levies>
  const errors = validateLevies(body)
  if (errors.length) {
    res.status(400).json({ message: errors[0].message, errors })
    return
  }
  const levies: Levies = {
    vat: body.vat as number,
    nhil: body.nhil as number,
    getfund: body.getfund as number,
  }

  const query = req.scope.resolve(ContainerRegistrationKeys.QUERY)
  const { data: regions } = await query.graph({
    entity: "tax_region",
    fields: ["id", "tax_rates.id", "tax_rates.is_default", "tax_rates.metadata"],
    filters: { country_code: COUNTRY },
  })
  const rate = pickDefaultRate(regions[0]?.tax_rates)
  if (!rate) {
    res.status(503).json({
      message:
        "No Ghana tax region is configured — run the Ghana seed before editing tax settings.",
    })
    return
  }

  // ⚠ The rate and the split are written in ONE update. They are two halves of
  // the same fact — the amount charged and how it is itemised — and a write
  // that landed one without the other would produce invoices that don't foot
  // to the charge.
  await updateTaxRatesWorkflow(req.scope).run({
    input: {
      selector: { id: rate.id },
      update: {
        rate: effectiveRate(levies),
        metadata: {
          ...((rate.metadata as Record<string, unknown> | null) ?? {}),
          levies,
        },
      },
    },
  })

  res.json({ levies, effective_rate: effectiveRate(levies) })
}
