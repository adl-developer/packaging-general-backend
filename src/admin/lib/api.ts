/**
 * Minimal fetch helper for the custom /admin/pg/* endpoints. The admin app is
 * served by the backend itself, so relative URLs + the session cookie are all
 * we need (no SDK dependency).
 */
export async function pgApi<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    credentials: "include",
    ...init,
    headers: {
      accept: "application/json",
      ...(init?.body ? { "content-type": "application/json" } : {}),
      ...(init?.headers || {}),
    },
  })

  if (!res.ok) {
    const body = await res.json().catch(() => null)
    throw new Error(
      (body as { message?: string } | null)?.message ||
        `Request failed (${res.status})`
    )
  }

  return res.json() as Promise<T>
}

export function formatAmount(amount: number, currencyCode: string): string {
  return new Intl.NumberFormat("en-GH", {
    style: "currency",
    currency: (currencyCode || "GHS").toUpperCase(),
  }).format(amount)
}

export function formatDate(value: string | Date): string {
  return new Date(value).toLocaleDateString("en-GH", {
    day: "numeric",
    month: "short",
    year: "numeric",
  })
}
