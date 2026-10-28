import { paystackAvailableBalance } from "../paystack-balance"

const reply = (status: number, body: unknown) =>
  (jest.fn(async () => ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  })) as unknown) as typeof fetch

describe("paystackAvailableBalance", () => {
  it("returns the matching currency's balance in major units", async () => {
    const fetchImpl = reply(200, {
      status: true,
      data: [
        { currency: "NGN", balance: 999 },
        { currency: "GHS", balance: 36020 },
      ],
    })
    await expect(paystackAvailableBalance("GHS", "sk_test_x", fetchImpl)).resolves.toBe(360.2)
  })

  it("reads lower-case order currency codes", async () => {
    const fetchImpl = reply(200, { data: [{ currency: "GHS", balance: 0 }] })
    await expect(paystackAvailableBalance("ghs", "sk_test_x", fetchImpl)).resolves.toBe(0)
  })

  it("returns null without a key, on an HTTP error, a missing currency or a network failure", async () => {
    await expect(paystackAvailableBalance("GHS", "", reply(200, {}))).resolves.toBeNull()
    await expect(
      paystackAvailableBalance("GHS", "sk_test_x", reply(401, { message: "Invalid key" }))
    ).resolves.toBeNull()
    await expect(
      paystackAvailableBalance("GHS", "sk_test_x", reply(200, { data: [{ currency: "NGN", balance: 5 }] }))
    ).resolves.toBeNull()
    const broken = (jest.fn(async () => {
      throw new Error("ECONNRESET")
    }) as unknown) as typeof fetch
    await expect(paystackAvailableBalance("GHS", "sk_test_x", broken)).resolves.toBeNull()
  })
})
