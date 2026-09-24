import {
  STOREFRONT_URL_HEADER,
  STOREFRONT_URL_KEY,
  primaryFrontendUrl,
  requestStorefrontUrl,
  resolveStorefrontUrl,
  storefrontUrlFrom,
} from "../frontend-url"

describe("primaryFrontendUrl — the single customer-facing origin for links", () => {
  const ORIGINAL = process.env.FRONTEND_URL
  afterEach(() => {
    if (ORIGINAL === undefined) delete process.env.FRONTEND_URL
    else process.env.FRONTEND_URL = ORIGINAL
  })

  it("takes the FIRST entry of a comma-separated list (FRONTEND_URL feeds multi-origin revalidation)", () => {
    process.env.FRONTEND_URL =
      "https://app.packaginggeneral.com,https://packaging-general-frontend-final.vercel.app"
    expect(primaryFrontendUrl()).toBe("https://app.packaginggeneral.com")
  })

  it("trims whitespace and a trailing slash", () => {
    process.env.FRONTEND_URL = " https://app.packaginggeneral.com/ , https://other.example "
    expect(primaryFrontendUrl()).toBe("https://app.packaginggeneral.com")
  })

  it("skips empty entries", () => {
    process.env.FRONTEND_URL = ", ,https://app.packaginggeneral.com"
    expect(primaryFrontendUrl()).toBe("https://app.packaginggeneral.com")
  })

  it("returns a single value unchanged", () => {
    process.env.FRONTEND_URL = "http://localhost:3000"
    expect(primaryFrontendUrl()).toBe("http://localhost:3000")
  })

  it("falls back to the public site when unset or blank", () => {
    delete process.env.FRONTEND_URL
    expect(primaryFrontendUrl()).toBe("https://www.packaginggeneral.com")
    process.env.FRONTEND_URL = "  "
    expect(primaryFrontendUrl()).toBe("https://www.packaginggeneral.com")
  })
})

describe("resolveStorefrontUrl — links follow the storefront the customer used", () => {
  const ORIGINAL = process.env.FRONTEND_URL
  beforeEach(() => {
    process.env.FRONTEND_URL =
      "https://www.packaginggeneral.com,https://app.packaginggeneral.com"
  })
  afterEach(() => {
    if (ORIGINAL === undefined) delete process.env.FRONTEND_URL
    else process.env.FRONTEND_URL = ORIGINAL
  })

  it("keeps an allowed storefront (staging stays staging)", () => {
    expect(resolveStorefrontUrl("https://app.packaginggeneral.com")).toBe(
      "https://app.packaginggeneral.com"
    )
    expect(resolveStorefrontUrl("https://www.packaginggeneral.com")).toBe(
      "https://www.packaginggeneral.com"
    )
  })

  it("normalises paths, trailing slashes and case to the listed origin", () => {
    expect(resolveStorefrontUrl("https://APP.packaginggeneral.com/checkout/")).toBe(
      "https://app.packaginggeneral.com"
    )
  })

  it("treats the apex and www as the same storefront", () => {
    expect(resolveStorefrontUrl("https://packaginggeneral.com")).toBe(
      "https://www.packaginggeneral.com"
    )
  })

  it("falls back to production for anything not on FRONTEND_URL (no link injection)", () => {
    for (const bad of [
      "https://evil.example",
      "https://app.packaginggeneral.com.evil.example",
      "http://app.packaginggeneral.com", // wrong scheme
      "javascript:alert(1)",
      "not a url",
      "",
      null,
      undefined,
      42,
    ]) {
      expect(resolveStorefrontUrl(bad)).toBe("https://www.packaginggeneral.com")
    }
  })

  it("reads the recorded storefront off order/cart/customer metadata", () => {
    expect(storefrontUrlFrom({ [STOREFRONT_URL_KEY]: "https://app.packaginggeneral.com" })).toBe(
      "https://app.packaginggeneral.com"
    )
    expect(storefrontUrlFrom({})).toBe("https://www.packaginggeneral.com")
    expect(storefrontUrlFrom(null)).toBe("https://www.packaginggeneral.com")
    expect(STOREFRONT_URL_KEY).toBe("storefront_url")
  })
})

describe("requestStorefrontUrl — the storefront a request came from", () => {
  const ORIGINAL = process.env.FRONTEND_URL
  beforeEach(() => {
    process.env.FRONTEND_URL =
      "https://www.packaginggeneral.com,https://app.packaginggeneral.com"
  })
  afterEach(() => {
    if (ORIGINAL === undefined) delete process.env.FRONTEND_URL
    else process.env.FRONTEND_URL = ORIGINAL
  })
  const req = (value?: string | string[]) => ({
    headers: value === undefined ? {} : { [STOREFRONT_URL_HEADER]: value },
  })

  it("uses the storefront's header when it is an allowed storefront", () => {
    expect(requestStorefrontUrl(req("https://app.packaginggeneral.com"))).toBe(
      "https://app.packaginggeneral.com"
    )
  })

  it("falls back to the recorded storefront, then the primary, when the header is absent or foreign", () => {
    const recorded = { [STOREFRONT_URL_KEY]: "https://app.packaginggeneral.com" }
    expect(requestStorefrontUrl(req(), recorded)).toBe("https://app.packaginggeneral.com")
    expect(requestStorefrontUrl(req("https://evil.example"), recorded)).toBe(
      "https://app.packaginggeneral.com"
    )
    expect(requestStorefrontUrl(req("https://evil.example"))).toBe(
      "https://www.packaginggeneral.com"
    )
    expect(requestStorefrontUrl(req())).toBe("https://www.packaginggeneral.com")
  })

  it("reads the first value of a repeated header", () => {
    expect(
      requestStorefrontUrl(req(["https://app.packaginggeneral.com", "https://x.example"]))
    ).toBe("https://app.packaginggeneral.com")
  })
})
