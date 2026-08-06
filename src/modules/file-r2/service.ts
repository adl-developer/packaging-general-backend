import {
  DeleteObjectCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
  type S3ClientConfig,
} from "@aws-sdk/client-s3"
import { Upload } from "@aws-sdk/lib-storage"
import { getSignedUrl } from "@aws-sdk/s3-request-presigner"
import { AbstractFileProviderService, MedusaError } from "@medusajs/framework/utils"
import type { FileTypes, Logger } from "@medusajs/framework/types"
import path from "path"
import { PassThrough, type Readable } from "stream"
import { ulid } from "ulid"

/**
 * Cloudflare R2 file provider.
 *
 * ⚠⚠ WHY THIS EXISTS INSTEAD OF `@medusajs/medusa/file-s3`.
 *
 * The stock S3 provider sends `ACL: "public-read"` on every PutObject, driven
 * by the `access` flag — and Medusa's `POST /admin/uploads` hard-codes
 * `access: "public"`, so EVERY product-image upload carries it. R2 does not
 * implement `x-amz-acl` and answers `501 Header 'x-amz-acl' with value
 * 'public-read' not implemented`. The provider exposes no option to suppress
 * it, so the only fix is to own the PutObject call. This file is that stock
 * provider with the ACL parameter removed and R2's quirks pinned down; keep
 * the rest in step with it if you ever upgrade Medusa.
 *
 * Two more R2 differences are handled here rather than in `medusa-config.ts`,
 * because they are properties of R2 and not of this deployment:
 *
 *  - **Checksums.** `@aws-sdk/client-s3` >= 3.729 attaches
 *    `x-amz-checksum-crc32` to PutObject/UploadPart by default; R2 lists those
 *    headers as not implemented. `WHEN_REQUIRED` restores the older behaviour
 *    without pinning the SDK version.
 *  - **Object visibility is NOT an ACL.** Nothing here can make an object
 *    publicly readable — that is the bucket's Custom Domain / r2.dev setting
 *    in the Cloudflare dashboard. `file_url` must point at that domain.
 */

export type R2FileProviderOptions = {
  /** Public base URL objects are served from, e.g. the R2 custom domain. */
  file_url: string
  access_key_id: string
  secret_access_key: string
  bucket: string
  /** Account-level S3 endpoint, `https://<account-id>.r2.cloudflarestorage.com`. */
  endpoint: string
  /** R2 has no regions; the SDK still requires the field. Defaults to "auto". */
  region?: string
  /**
   * Key prefix. ⚠ INCLUDE THE TRAILING SLASH to get a folder — keys are built
   * as `${prefix}${name}-${ulid}${ext}` with no separator of our own, so
   * "products" yields `productsbox-01J….jpg` rather than `products/box-01J….jpg`.
   */
  prefix?: string
  cache_control?: string
  /** Lifetime of presigned download URLs, in seconds. */
  download_file_duration?: number
  /** Escape hatch merged last into the S3 client config. */
  additional_client_config?: Partial<S3ClientConfig>
}

type InjectedDependencies = { logger: Logger }

const DEFAULT_UPLOAD_EXPIRATION_SECONDS = 60 * 60

class R2FileProviderService extends AbstractFileProviderService {
  static identifier = "r2"

  protected readonly logger_: Logger
  protected readonly options_: Required<
    Pick<
      R2FileProviderOptions,
      | "file_url"
      | "bucket"
      | "endpoint"
      | "prefix"
      | "cache_control"
      | "download_file_duration"
    >
  >
  protected readonly client_: S3Client

  /** Fails the boot rather than the first upload. Medusa instantiates
   *  providers during bootstrap, so a missing credential is a startup error
   *  with a message naming the variable, not a 500 an operator has to decode. */
  static validateOptions(options: Record<string, unknown>): void {
    for (const key of [
      "file_url",
      "access_key_id",
      "secret_access_key",
      "bucket",
      "endpoint",
    ] as const) {
      if (!options[key]) {
        throw new MedusaError(
          MedusaError.Types.INVALID_DATA,
          `file-r2: \`${key}\` is required (set the matching R2_* environment variable).`,
        )
      }
    }
  }

  constructor({ logger }: InjectedDependencies, options: R2FileProviderOptions) {
    super()

    this.logger_ = logger
    this.options_ = {
      // A configured trailing slash would produce `https://host//products/…`,
      // which R2 serves as a DIFFERENT (missing) key rather than normalising.
      file_url: options.file_url.replace(/\/+$/, ""),
      bucket: options.bucket,
      endpoint: options.endpoint,
      prefix: options.prefix ?? "",
      cache_control: options.cache_control ?? "public, max-age=31536000",
      download_file_duration: options.download_file_duration ?? 60 * 60,
    }

    this.client_ = new S3Client({
      credentials: {
        accessKeyId: options.access_key_id,
        secretAccessKey: options.secret_access_key,
      },
      region: options.region ?? "auto",
      endpoint: options.endpoint,
      requestChecksumCalculation: "WHEN_REQUIRED",
      responseChecksumValidation: "WHEN_REQUIRED",
      ...options.additional_client_config,
    })
  }

  /** `products/` + `box-pizza` + ULID + `.jpg`. The ULID is what makes the
   *  `immutable` cache-control safe: a re-uploaded photo is a new URL, so no
   *  CDN or browser can serve the previous bytes for it. */
  protected buildKey(filename: string): string {
    const parsed = path.parse(filename)
    return `${this.options_.prefix}${parsed.name}-${ulid()}${parsed.ext}`
  }

  /** Each segment is encoded separately so the `/` between prefix and filename
   *  stays a path separator instead of becoming `%2F`. */
  protected buildUrl(fileKey: string): string {
    const encoded = fileKey.split("/").map(encodeURIComponent).join("/")
    return `${this.options_.file_url}/${encoded}`
  }

  async upload(
    file: FileTypes.ProviderUploadFileDTO,
  ): Promise<FileTypes.ProviderFileResultDTO> {
    if (!file) {
      throw new MedusaError(MedusaError.Types.INVALID_DATA, `No file provided`)
    }
    if (!file.filename) {
      throw new MedusaError(MedusaError.Types.INVALID_DATA, `No filename provided`)
    }

    const fileKey = this.buildKey(file.filename)

    try {
      await this.client_.send(
        new PutObjectCommand({
          // ⚠ NO `ACL` — see the header comment. Adding it back breaks every
          // upload against R2 with a 501.
          Bucket: this.options_.bucket,
          Key: fileKey,
          Body: decodeContent(file.content),
          ContentType: file.mimeType,
          CacheControl: this.options_.cache_control,
          Metadata: { "original-filename": encodeURIComponent(file.filename) },
        }),
      )
    } catch (e) {
      this.logger_.error(`file-r2: upload of ${file.filename} failed`)
      throw e
    }

    return { url: this.buildUrl(fileKey), key: fileKey }
  }

  async getUploadStream(
    fileData: FileTypes.ProviderUploadStreamDTO,
  ): Promise<{
    writeStream: PassThrough
    promise: Promise<FileTypes.ProviderFileResultDTO>
    url: string
    fileKey: string
  }> {
    if (!fileData.filename) {
      throw new MedusaError(MedusaError.Types.INVALID_DATA, `No filename provided`)
    }

    const fileKey = this.buildKey(fileData.filename)
    const url = this.buildUrl(fileKey)
    const pass = new PassThrough()

    const upload = new Upload({
      client: this.client_,
      params: {
        // ⚠ NO `ACL` here either — multipart UploadPart rejects it the same way.
        Bucket: this.options_.bucket,
        Key: fileKey,
        Body: pass,
        ContentType: fileData.mimeType,
        CacheControl: this.options_.cache_control,
        Metadata: { "original-filename": encodeURIComponent(fileData.filename) },
      },
    })

    return {
      writeStream: pass,
      promise: upload.done().then(() => ({ url, key: fileKey })),
      url,
      fileKey,
    }
  }

  async delete(
    files: FileTypes.ProviderDeleteFileDTO | FileTypes.ProviderDeleteFileDTO[],
  ): Promise<void> {
    // Swallowed deliberately, matching the stock provider: a delete is called
    // while removing a product image, and failing the whole mutation because
    // the object was already gone would strand the operator. The orphan costs
    // fractions of a cent; the blocked edit costs a sale.
    try {
      if (Array.isArray(files)) {
        if (!files.length) return
        await this.client_.send(
          new DeleteObjectsCommand({
            Bucket: this.options_.bucket,
            Delete: {
              Objects: files.map((file) => ({ Key: file.fileKey })),
              Quiet: true,
            },
          }),
        )
      } else {
        await this.client_.send(
          new DeleteObjectCommand({
            Bucket: this.options_.bucket,
            Key: files.fileKey,
          }),
        )
      }
    } catch (e) {
      this.logger_.error(`file-r2: delete failed — ${(e as Error).message}`)
    }
  }

  async getPresignedDownloadUrl(
    fileData: FileTypes.ProviderGetFileDTO,
  ): Promise<string> {
    return await getSignedUrl(
      this.client_,
      new GetObjectCommand({
        Bucket: this.options_.bucket,
        Key: fileData.fileKey,
      }),
      { expiresIn: this.options_.download_file_duration },
    )
  }

  /** Unused today — the admin uploads through the backend so no R2 credential
   *  reaches the browser. Kept for parity, and because switching to direct
   *  browser uploads would otherwise fail with "provider does not support
   *  presigned upload URLs". ⚠ That switch also needs CORS on the bucket. */
  async getPresignedUploadUrl(
    fileData: FileTypes.ProviderGetPresignedUploadUrlDTO,
  ): Promise<FileTypes.ProviderFileResultDTO> {
    if (!fileData?.filename) {
      throw new MedusaError(MedusaError.Types.INVALID_DATA, `No filename provided`)
    }

    const fileKey = `${this.options_.prefix}${fileData.filename}`
    const url = await getSignedUrl(
      this.client_,
      new PutObjectCommand({
        Bucket: this.options_.bucket,
        Key: fileKey,
        ContentType: fileData.mimeType,
      }),
      { expiresIn: fileData.expiresIn ?? DEFAULT_UPLOAD_EXPIRATION_SECONDS },
    )

    return { url, key: fileKey }
  }

  async getDownloadStream(
    fileData: FileTypes.ProviderGetFileDTO,
  ): Promise<Readable> {
    if (!fileData?.fileKey) {
      throw new MedusaError(MedusaError.Types.INVALID_DATA, `No fileKey provided`)
    }

    const response = await this.client_.send(
      new GetObjectCommand({
        Bucket: this.options_.bucket,
        Key: fileData.fileKey,
      }),
    )

    return response.Body as Readable
  }

  async getAsBuffer(fileData: FileTypes.ProviderGetFileDTO): Promise<Buffer> {
    if (!fileData?.fileKey) {
      throw new MedusaError(MedusaError.Types.INVALID_DATA, `No fileKey provided`)
    }

    const response = await this.client_.send(
      new GetObjectCommand({
        Bucket: this.options_.bucket,
        Key: fileData.fileKey,
      }),
    )

    return Buffer.from(await response.Body!.transformToByteArray())
  }
}

/** Medusa hands binary uploads over as base64 but text imports (CSV) as plain
 *  UTF-8, with nothing on the DTO to tell them apart. The round-trip test is
 *  the stock provider's — kept verbatim so a CSV import behaves identically
 *  before and after this provider swap. */
export function decodeContent(content: string): Buffer {
  try {
    const decoded = Buffer.from(content, "base64")
    return decoded.toString("base64") === content
      ? decoded
      : Buffer.from(content, "utf8")
  } catch {
    return Buffer.from(content, "binary")
  }
}

export default R2FileProviderService
