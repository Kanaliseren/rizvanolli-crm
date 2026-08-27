import { PassThrough, Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import {
  DeleteObjectCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  GetBucketVersioningCommand,
  ListObjectVersionsCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { Upload } from "@aws-sdk/lib-storage";
import { ProviderError } from "./retry.js";
import { WavValidationError, WavValidator, type ValidatedWav } from "./wav.js";

export interface StoredAudio {
  key: string;
  versionId: string;
  wav: ValidatedWav;
}

export interface AudioStorageOptions {
  accessKeyId: string;
  bucket: string;
  endpoint?: string;
  prefix: string;
  region: string;
  secretAccessKey: string;
  s3Client?: S3Client;
}

const ABSOLUTE_SWEEP_AGE_MS = (6 * 24 + 12) * 60 * 60_000;

function toBodyInit(body: unknown): BodyInit {
  if (body instanceof Readable) return Readable.toWeb(body) as ReadableStream<Uint8Array>;
  if (
    typeof body === "object" &&
    body !== null &&
    "transformToWebStream" in body &&
    typeof body.transformToWebStream === "function"
  ) {
    return body.transformToWebStream();
  }
  throw new ProviderError("s3_invalid_body", true);
}

export class AudioStorage {
  private readonly client: S3Client;

  constructor(private readonly options: AudioStorageOptions) {
    this.client = options.s3Client ?? new S3Client({
      region: options.region,
      credentials: {
        accessKeyId: options.accessKeyId,
        secretAccessKey: options.secretAccessKey,
      },
      ...(options.endpoint ? { endpoint: options.endpoint, forcePathStyle: true } : {}),
    });
  }

  async upload(keySuffix: string, source: Readable): Promise<StoredAudio> {
    const key = `${this.options.prefix}${keySuffix}.wav`;
    const validator = new WavValidator();
    const sink = new PassThrough({ highWaterMark: 8 * 1024 * 1024 });
    const upload = new Upload({
      client: this.client,
      params: {
        Bucket: this.options.bucket,
        Key: key,
        Body: sink,
        ContentType: "audio/wav",
        ServerSideEncryption: "AES256",
      },
      leavePartsOnError: false,
      queueSize: 1,
      partSize: 8 * 1024 * 1024,
    });

    try {
      const [, result] = await Promise.all([
        pipeline(source, validator, sink),
        upload.done(),
      ]);
      if (!result.VersionId) {
        throw new ProviderError("s3_version_id_missing", false);
      }
      return { key, versionId: result.VersionId, wav: validator.result };
    } catch (error) {
      await upload.abort().catch(() => undefined);
      if (error instanceof ProviderError || error instanceof WavValidationError) {
        throw error;
      }
      throw new ProviderError("s3_upload_failed", true);
    }
  }

  async getBody(key: string, versionId: string): Promise<BodyInit> {
    try {
      const result = await this.client.send(new GetObjectCommand({
        Bucket: this.options.bucket,
        Key: key,
        VersionId: versionId,
      }));
      if (!result.Body) throw new ProviderError("s3_missing_body", true);
      return toBodyInit(result.Body);
    } catch (error) {
      if (error instanceof ProviderError) throw error;
      throw new ProviderError("s3_get_failed", true);
    }
  }

  async deleteExact(key: string, versionId: string): Promise<void> {
    try {
      await this.client.send(new DeleteObjectCommand({
        Bucket: this.options.bucket,
        Key: key,
        VersionId: versionId,
      }));
    } catch {
      throw new ProviderError("s3_delete_failed", true);
    }
  }

  async assertVersioningEnabled(): Promise<void> {
    try {
      const result = await this.client.send(new GetBucketVersioningCommand({ Bucket: this.options.bucket }));
      if (result.Status !== "Enabled") throw new ProviderError("s3_versioning_required", false);
    } catch (error) {
      if (error instanceof ProviderError) throw error;
      throw new ProviderError("s3_versioning_check_failed", true);
    }
  }

  async sweepExpired(now = Date.now()): Promise<number> {
    const cutoff = now - ABSOLUTE_SWEEP_AGE_MS;
    let keyMarker: string | undefined;
    let versionIdMarker: string | undefined;
    let deleted = 0;
    do {
      let page;
      try {
        page = await this.client.send(new ListObjectVersionsCommand({
          Bucket: this.options.bucket,
          Prefix: this.options.prefix,
          ...(keyMarker ? { KeyMarker: keyMarker } : {}),
          ...(versionIdMarker ? { VersionIdMarker: versionIdMarker } : {}),
        }));
      } catch {
        throw new ProviderError("s3_sweep_list_failed", true);
      }
      const expired = [...(page.Versions ?? []), ...(page.DeleteMarkers ?? [])]
        .filter((item) =>
          item.Key?.startsWith(this.options.prefix) === true &&
          item.VersionId !== undefined &&
          item.LastModified !== undefined &&
          item.LastModified.getTime() <= cutoff
        )
        .map((item) => ({ Key: item.Key!, VersionId: item.VersionId! }));
      if (expired.length > 0) {
        try {
          const result = await this.client.send(new DeleteObjectsCommand({
            Bucket: this.options.bucket,
            Delete: { Objects: expired, Quiet: true },
          }));
          if ((result.Errors?.length ?? 0) > 0) throw new Error("partial_delete");
          deleted += expired.length;
        } catch {
          throw new ProviderError("s3_sweep_delete_failed", true);
        }
      }
      keyMarker = page.IsTruncated ? page.NextKeyMarker : undefined;
      versionIdMarker = page.IsTruncated ? page.NextVersionIdMarker : undefined;
      if (page.IsTruncated && !keyMarker) throw new ProviderError("s3_sweep_invalid_pagination", false);
    } while (keyMarker);
    return deleted;
  }
}
