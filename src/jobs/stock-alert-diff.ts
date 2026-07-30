/**
 * Which variants have JUST crossed their low-stock threshold, and which have
 * JUST recovered.
 *
 * Pure so the state machine is testable without a container. The `alertedAt`
 * stamp is what makes this a diff rather than a repeat: without it an hourly
 * job would email the same low variant 24 times a day. Clearing the stamp on
 * recovery is what lets a later dip alert again.
 */
export type AlertRow = {
  inventoryItemId: string
  productTitle: string
  variantTitle: string
  sku: string | null
  available: number
  threshold: number
  /** ISO timestamp of the last alert sent, or null if none outstanding. */
  alertedAt: string | null
}

export function diffAlerts(rows: AlertRow[]): {
  crossed: AlertRow[]
  recovered: AlertRow[]
} {
  const crossed: AlertRow[] = []
  const recovered: AlertRow[] = []

  for (const row of rows) {
    const inAlert = row.available <= row.threshold
    if (inAlert && !row.alertedAt) {
      crossed.push(row)
    } else if (!inAlert && row.alertedAt) {
      recovered.push(row)
    }
  }

  return { crossed, recovered }
}
