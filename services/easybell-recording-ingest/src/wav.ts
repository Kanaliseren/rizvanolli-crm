import { createHash, type Hash } from "node:crypto";
import { Transform, type TransformCallback } from "node:stream";

export const MAX_AUDIO_SECONDS = 3_600;
export const MAX_UPLOAD_BYTES = 240_000_000;
const MAX_HEADER_BYTES = 1_048_576;

export interface ValidatedWav {
  byteLength: number;
  channels: 2;
  durationSeconds: number;
  sampleRate: 16_000;
  sha256: string;
}

export class WavValidationError extends Error {
  constructor(readonly category: string) {
    super(category);
  }
}

interface ParsedHeader {
  dataBytes: number;
  dataEnd: number;
  durationSeconds: number;
  fileBytes: number;
}

function ascii(buffer: Buffer, offset: number, length: number): string {
  return buffer.subarray(offset, offset + length).toString("ascii");
}

export function parsePcm16StereoWavHeader(buffer: Buffer): ParsedHeader | null {
  if (buffer.length < 12) return null;
  if (ascii(buffer, 0, 4) !== "RIFF" || ascii(buffer, 8, 4) !== "WAVE") {
    throw new WavValidationError("invalid_container");
  }
  const fileBytes = buffer.readUInt32LE(4) + 8;
  if (fileBytes > MAX_UPLOAD_BYTES || fileBytes < 44) {
    throw new WavValidationError("invalid_declared_size");
  }

  let offset = 12;
  let formatSeen = false;
  while (offset + 8 <= buffer.length) {
    const id = ascii(buffer, offset, 4);
    const chunkBytes = buffer.readUInt32LE(offset + 4);
    const bodyStart = offset + 8;
    const paddedBytes = chunkBytes + (chunkBytes % 2);
    const next = bodyStart + paddedBytes;
    if (next > fileBytes) throw new WavValidationError("invalid_chunk_size");

    if (id === "fmt ") {
      if (formatSeen || chunkBytes < 16) throw new WavValidationError("invalid_format_chunk");
      if (bodyStart + 16 > buffer.length) return null;
      const audioFormat = buffer.readUInt16LE(bodyStart);
      const channels = buffer.readUInt16LE(bodyStart + 2);
      const sampleRate = buffer.readUInt32LE(bodyStart + 4);
      const byteRate = buffer.readUInt32LE(bodyStart + 8);
      const blockAlign = buffer.readUInt16LE(bodyStart + 12);
      const bitsPerSample = buffer.readUInt16LE(bodyStart + 14);
      if (
        audioFormat !== 1 ||
        channels !== 2 ||
        sampleRate !== 16_000 ||
        bitsPerSample !== 16 ||
        blockAlign !== 4 ||
        byteRate !== 64_000
      ) {
        throw new WavValidationError("unsupported_audio_format");
      }
      if (next > buffer.length) return null;
      formatSeen = true;
    } else if (id === "data") {
      if (!formatSeen) throw new WavValidationError("data_before_format");
      // Distinct categories: an empty data chunk means the app recorded nothing, which an
      // operator must be able to tell apart from a malformed file.
      if (chunkBytes === 0) throw new WavValidationError("empty_audio_data");
      if (chunkBytes < 4) throw new WavValidationError("invalid_audio_data");
      const dataEnd = bodyStart + paddedBytes;
      // Easybell emits a conventional PCM file with audio as its final chunk.
      // Rejecting trailing chunks keeps duration and byte validation exact.
      if (dataEnd !== fileBytes) throw new WavValidationError("trailing_chunks");
      // A trailing partial frame (data not a multiple of the 4-byte block) is tolerated: the
      // decoder drops it and the duration counts whole frames only.
      const durationSeconds = Math.floor(chunkBytes / 4) / 16_000;
      if (durationSeconds > MAX_AUDIO_SECONDS) throw new WavValidationError("duration_limit");
      return { dataBytes: chunkBytes, dataEnd, durationSeconds, fileBytes };
    } else if (next > buffer.length) {
      return null;
    }

    offset = next;
    if (offset > MAX_HEADER_BYTES) throw new WavValidationError("header_too_large");
  }
  if (buffer.length >= MAX_HEADER_BYTES) throw new WavValidationError("header_too_large");
  return null;
}

export class WavValidator extends Transform {
  private readonly hash: Hash = createHash("sha256");
  private header = Buffer.alloc(0);
  private parsed: ParsedHeader | null = null;
  private totalBytes = 0;
  private resultValue: ValidatedWav | null = null;

  get result(): ValidatedWav {
    if (!this.resultValue) throw new WavValidationError("upload_incomplete");
    return this.resultValue;
  }

  override _transform(chunk: Buffer, _encoding: BufferEncoding, callback: TransformCallback): void {
    try {
      this.totalBytes += chunk.length;
      if (this.totalBytes > MAX_UPLOAD_BYTES) throw new WavValidationError("byte_limit");
      this.hash.update(chunk);
      if (!this.parsed) {
        this.header = Buffer.concat([this.header, chunk]);
        this.parsed = parsePcm16StereoWavHeader(this.header);
        if (this.header.length > MAX_HEADER_BYTES && !this.parsed) {
          throw new WavValidationError("header_too_large");
        }
        if (this.parsed) this.header = Buffer.alloc(0);
      }
      callback(null, chunk);
    } catch (error) {
      callback(error instanceof Error ? error : new WavValidationError("invalid_upload"));
    }
  }

  override _flush(callback: TransformCallback): void {
    try {
      if (!this.parsed) throw new WavValidationError("missing_audio_data");
      if (this.totalBytes !== this.parsed.fileBytes || this.totalBytes !== this.parsed.dataEnd) {
        throw new WavValidationError("size_mismatch");
      }
      this.resultValue = {
        byteLength: this.totalBytes,
        channels: 2,
        durationSeconds: this.parsed.durationSeconds,
        sampleRate: 16_000,
        sha256: this.hash.digest("hex"),
      };
      callback();
    } catch (error) {
      callback(error instanceof Error ? error : new WavValidationError("invalid_upload"));
    }
  }
}
