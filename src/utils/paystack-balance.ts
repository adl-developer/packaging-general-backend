/**
 * The Paystack account's available balance, in MAJOR units (GH₵), or null
 * when it can't be read.
 *
 * Paystack pays refunds out of this balance, so a refund larger than it is
 * refused (2026-10-28: PG-ORD-P32FZH failed six times against a GH₵0.00
 * balance, and the portal could only say "could not be completed"). Read
 * ONLY after a refund has failed, to explain why. Never throws: a failed
 * lookup just leaves the generic message in place.
 */
export async function paystackAvailableBalance(
  currency = "GHS",
  secretKey = process.env.PAYSTACK_SECRET_KEY,
  fetchImpl: typeof fetch = fetch
): Promise<number | null> {
  if (!secretKey) return null
  try {
    const res = await fetchImpl("https://api.paystack.co/balance", {
      headers: { Authorization: `Bearer ${secretKey}` },
      signal: AbortSignal.timeout(5000),
    })
    if (!res.ok) return null
    const body = (await res.json()) as {
      data?: { currency?: string; balance?: number }[]
    }
    const row = body.data?.find(
      (b) => b.currency?.toUpperCase() === currency.toUpperCase()
    )
    if (typeof row?.balance !== "number") return null
    // Paystack reports balances in minor units (pesewas).
    return row.balance / 100
  } catch {
    return null
  }
}
