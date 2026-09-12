import { primaryFrontendUrl } from "../frontend-url"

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
