import { PutObjectCommand, S3Client } from "@aws-sdk/client-s3"
import { Upload } from "@aws-sdk/lib-storage"
import R2FileProviderService, { decodeContent } from "../service"

jest.mock("@aws-sdk/client-s3", () => {
  const send = jest.fn().mockResolvedValue({})
  return {
    S3Client: jest.fn().mockImplementation((config: unknown) => ({ send, config })),
    PutObjectCommand: jest.fn().mockImplementation((input: unknown) => ({ input })),
    DeleteObjectCommand: jest.fn().mockImplementation((input: unknown) => ({ input })),
    DeleteObjectsCommand: jest.fn().mockImplementation((input: unknown) => ({ input })),
    GetObjectCommand: jest.fn().mockImplementation((input: unknown) => ({ input })),
  }
})

jest.mock("@aws-sdk/lib-storage", () => ({
  Upload: jest
    .fn()
    .mockImplementation((args: unknown) => ({ args, done: () => Promise.resolve({}) })),
}))

jest.mock("@aws-sdk/s3-request-presigner", () => ({
  getSignedUrl: jest.fn().mockResolvedValue("https://signed.example/object"),
}))

const logger = {
  error: jest.fn(),
  warn: jest.fn(),
  info: jest.fn(),
  debug: jest.fn(),
}

const options = {
  file_url: "https://media.packaginggeneral.com",
  access_key_id: "key",
  secret_access_key: "secret",
  bucket: "packaging-general-media-prod",
  endpoint: "https://account.r2.cloudflarestorage.com",
  prefix: "products/",
  cache_control: "public, max-age=31536000, immutable",
}

const build = (over: Partial<typeof options> = {}) =>
  new R2FileProviderService({ logger } as never, { ...options, ...over })

const lastPutObjectInput = () =>
  (PutObjectCommand as unknown as jest.Mock).mock.calls.at(-1)![0]

beforeEach(() => jest.clearAllMocks())

describe("validateOptions", () => {
  it.each([
    "file_url",
    "access_key_id",
    "secret_access_key",
    "bucket",
    "endpoint",
  ])("refuses a config missing %s, naming the field", (missing) => {
    const partial: Record<string, unknown> = { ...options }
    delete partial[missing]
    expect(() => R2FileProviderService.validateOptions(partial)).toThrow(missing)
  })

  it("accepts a complete config", () => {
    expect(() => R2FileProviderService.validateOptions({ ...options })).not.toThrow()
  })
})

describe("S3 client configuration", () => {
  it("defaults region to auto and disables the checksums R2 rejects", () => {
    build()
    const config = (S3Client as unknown as jest.Mock).mock.calls[0][0]
    expect(config.region).toBe("auto")
    expect(config.endpoint).toBe(options.endpoint)
    // ⚠ These two are why uploads work at all on SDK >= 3.729 — see service.ts.
    expect(config.requestChecksumCalculation).toBe("WHEN_REQUIRED")
    expect(config.responseChecksumValidation).toBe("WHEN_REQUIRED")
  })

  it("lets additional_client_config win", () => {
    build({ ...options, additional_client_config: { forcePathStyle: true } } as never)
    const config = (S3Client as unknown as jest.Mock).mock.calls[0][0]
    expect(config.forcePathStyle).toBe(true)
  })
})

describe("upload", () => {
  it("NEVER sends an ACL — R2 answers x-amz-acl with a 501", async () => {
    await build().upload({
      filename: "box-pizza.jpg",
      mimeType: "image/jpeg",
      content: Buffer.from("bytes").toString("base64"),
      access: "public",
    } as never)

    expect(lastPutObjectInput()).not.toHaveProperty("ACL")
  })

  it("keys the object under the prefix, keeping the extension", async () => {
    const result = await build().upload({
      filename: "box-pizza.jpg",
      mimeType: "image/jpeg",
      content: "",
      access: "public",
    } as never)

    expect(result.key).toMatch(/^products\/box-pizza-[0-9A-HJKMNP-TV-Z]{26}\.jpg$/)
    expect(lastPutObjectInput().Key).toBe(result.key)
  })

  it("gives every upload a distinct key so `immutable` can never serve stale bytes", async () => {
    const service = build()
    const file = {
      filename: "box-pizza.jpg",
      mimeType: "image/jpeg",
      content: "",
      access: "public",
    } as never
    const first = await service.upload(file)
    const second = await service.upload(file)

    expect(first.key).not.toBe(second.key)
  })

  it("returns the public URL, not the S3 endpoint", async () => {
    const result = await build().upload({
      filename: "box-pizza.jpg",
      mimeType: "image/jpeg",
      content: "",
      access: "public",
    } as never)

    expect(result.url).toBe(`https://media.packaginggeneral.com/${result.key}`)
    expect(result.url).not.toContain("r2.cloudflarestorage.com")
  })

  it("keeps the prefix separator a path separator, not %2F", async () => {
    const result = await build().upload({
      filename: "a b&c.jpg",
      mimeType: "image/jpeg",
      content: "",
      access: "public",
    } as never)

    expect(result.url).toContain("/products/")
    expect(result.url).toContain("%20")
  })

  it("does not double the slash when file_url is configured with one", async () => {
    const result = await build({
      file_url: "https://media.packaginggeneral.com/",
    }).upload({
      filename: "box.jpg",
      mimeType: "image/jpeg",
      content: "",
      access: "public",
    } as never)

    expect(result.url).not.toContain("com//")
  })

  it("carries the configured cache-control and the original filename", async () => {
    await build().upload({
      filename: "böx.jpg",
      mimeType: "image/jpeg",
      content: "",
      access: "public",
    } as never)

    const input = lastPutObjectInput()
    expect(input.CacheControl).toBe(options.cache_control)
    expect(input.ContentType).toBe("image/jpeg")
    expect(decodeURIComponent(input.Metadata["original-filename"])).toBe("böx.jpg")
  })

  it("rejects a file with no filename rather than writing a bare ULID", async () => {
    await expect(
      build().upload({ mimeType: "image/jpeg", content: "" } as never),
    ).rejects.toThrow()
  })
})

describe("getUploadStream", () => {
  it("also omits the ACL — multipart UploadPart rejects it identically", async () => {
    await build().getUploadStream({
      filename: "box.jpg",
      mimeType: "image/jpeg",
      access: "public",
    } as never)

    const params = (Upload as unknown as jest.Mock).mock.calls[0][0].params
    expect(params).not.toHaveProperty("ACL")
    expect(params.Key).toMatch(/^products\//)
  })
})

describe("delete", () => {
  it("swallows a provider failure so a stranded object can't block an edit", async () => {
    const service = build()
    const client = (S3Client as unknown as jest.Mock).mock.results[0].value
    client.send.mockRejectedValueOnce(new Error("gone"))

    await expect(service.delete({ fileKey: "products/x.jpg" } as never)).resolves.toBeUndefined()
    expect(logger.error).toHaveBeenCalled()
  })

  it("is a no-op for an empty batch rather than an empty DeleteObjects call", async () => {
    const service = build()
    const client = (S3Client as unknown as jest.Mock).mock.results[0].value
    client.send.mockClear()

    await service.delete([])
    expect(client.send).not.toHaveBeenCalled()
  })
})

describe("decodeContent", () => {
  it("round-trips base64 binary", () => {
    const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47])
    expect(decodeContent(bytes.toString("base64")).equals(bytes)).toBe(true)
  })

  it("treats non-base64 text as UTF-8 so CSV imports survive the provider swap", () => {
    expect(decodeContent("sku,price\nPG-1,10").toString("utf8")).toBe("sku,price\nPG-1,10")
  })
})
